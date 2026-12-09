"""Bounded analytics queries. No ingestion credentials or writes are used."""

import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from functools import partial
from pathlib import Path
from typing import Literal

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from psycopg import sql
from starlette.concurrency import run_in_threadpool

from data_platform.dashboard import schemas
from data_platform.dashboard.cache import ResponseCache
from data_platform.dashboard.features import FEATURE_BY_NAME, FEATURES, FUELS, WEATHER
from data_platform.dashboard.research_signals import (
    SIGNAL_BY_NAME,
    SIGNALS,
    input_columns,
    signal_history,
    with_comparison_lag,
    with_observation_lag,
)
from data_platform.dashboard.warmup import CacheWarmer

logger = logging.getLogger(__name__)
STATIC = Path(__file__).with_name("static") / "analytics"
RESPONDENTS = json.loads((STATIC / "respondents.json").read_text())
RESPONDENT_BY_CODE = {area["code"]: area for area in RESPONDENTS}
REGIONS = [area["code"] for area in RESPONDENTS if area["type"] == "region"]
CITIES = ("nyc", "albany", "buffalo", "rochester", "syracuse")


class Window:
    def __init__(self, start: datetime | None = None, end: datetime | None = None):
        now = datetime.now(timezone.utc)
        if (start is None) != (end is None):
            raise HTTPException(422, "Supply both start and end, or neither.")
        self.end = end or now.replace(minute=0, second=0, microsecond=0)
        self.start = start or self.end - timedelta(hours=24)
        if self.start.tzinfo is None or self.end.tzinfo is None:
            raise HTTPException(422, "Dates must include a UTC offset.")
        if not timedelta(0) < self.end - self.start <= timedelta(days=90):
            raise HTTPException(422, "Choose a nonempty interval of at most 90 days.")
        if self.end > now + timedelta(minutes=1):
            raise HTTPException(422, "Historical intervals cannot end in the future.")
        self.now = now


def relation(name):
    return sql.Identifier(schemas()[-1], name)


def read(connection, table, fields, where, params):
    """Allow individual panels to report missing models without hiding other data."""
    try:
        with connection.transaction():
            query = sql.SQL("SELECT {} FROM {} WHERE ").format(
                sql.SQL(fields), relation(table)
            ) + sql.SQL(where)
            return connection.execute(query, params, prepare=False).fetchall()
    except (psycopg.errors.UndefinedTable, psycopg.errors.UndefinedColumn):
        logger.warning("Analytics model unavailable: %s", table)
        return None


def market_data(connection, window):
    fields = (
        "delivery_hour, label_real_time_usd_per_mwh, label_day_ahead_usd_per_mwh, "
        "label_spread_usd_per_mwh"
    )
    rows = read(
        connection,
        "energy_research_features_hourly",
        fields,
        "delivery_hour >= %s AND delivery_hour < %s "
        "AND delivery_hour + interval '1 hour' <= %s ORDER BY delivery_hour",
        (window.start, window.end, window.now),
    )
    latest = read(
        connection,
        "energy_research_features_hourly",
        fields,
        "delivery_hour + interval '1 hour' <= %s "
        "AND label_spread_usd_per_mwh IS NOT NULL ORDER BY delivery_hour DESC LIMIT 1",
        (window.now,),
    )
    signal_fields = {
        "delivery_hour",
        "forecast_as_of",
        "temperature_forecast_c",
        "temperature_forecast_day_ahead_c",
        "temperature_forecast_revision_c",
        "demand_forecast_at_cutoff_mwh",
        "demand_forecast_day_ahead_mwh",
        "demand_forecast_revision_mwh",
        "weather_temperature_lag_1_c",
        "weather_temperature_lag_1_forecast_error_c",
        "weather_lag_1_hour",
        "weather_lag_1_forecast_available_at",
        "demand_lag_1_mwh",
        "demand_lag_1_forecast_error_mwh",
        "demand_lag_1_hour_ending",
        "demand_lag_1_forecast_available_at",
    }
    signals = read(
        connection,
        "energy_research_features_hourly",
        ", ".join(sorted(signal_fields)),
        "forecast_as_of <= %s ORDER BY delivery_hour DESC LIMIT 1",
        (window.now,),
    )
    spreads = [
        row["label_spread_usd_per_mwh"]
        for row in rows or []
        if row["label_spread_usd_per_mwh"] is not None
    ]
    return dict(
        rows=rows or [],
        available=rows is not None,
        latest=latest[0] if latest else None,
        snapshot=signals[0] if signals else None,
        summary=dict(
            hours=len(rows or []),
            labels=len(spreads),
            mean_absolute_spread=sum(map(abs, spreads)) / len(spreads)
            if spreads
            else None,
            positive_share=Decimal(sum(value > 0 for value in spreads)) / len(spreads)
            if spreads
            else None,
            max_absolute_spread=max(map(abs, spreads)) if spreads else None,
        ),
    )


def grid_overview(connection, window, metric="demand", hours_ago=0):
    table = (
        "electricity_total_interchange_hourly_history"
        if metric == "interchange"
        else "electricity_demand_hourly_history"
    )
    # Read only a bounded recent window; future demand forecasts cannot set the anchor.
    rows = read(
        connection,
        table,
        "period, respondent, value, value_units, known_from",
        "known_until IS NULL AND respondent = ANY(%s) AND period > %s "
        "AND period <= %s ORDER BY period",
        (REGIONS + ["US48", "NYIS"], window.now - timedelta(hours=72), window.now),
    )
    rows = rows or []
    regional = [
        row for row in rows if row["respondent"] in REGIONS and row["value"] is not None
    ]
    latest_period = max((row["period"] for row in regional), default=None)
    anchor = latest_period - timedelta(hours=hours_ago) if latest_period else None
    lookup = {(row["respondent"], row["period"]): row for row in rows}
    areas = []
    for code in REGIONS:
        item = lookup.get((code, anchor), {})
        value = item.get("value")
        units = item.get("value_units")
        if metric == "change" and anchor:
            previous = lookup.get((code, anchor - timedelta(hours=24)), {}).get("value")
            value = (
                (value - previous) / abs(previous) * 100
                if value is not None and previous
                else None
            )
            units = "%"
        areas.append(
            dict(
                **RESPONDENT_BY_CODE[code],
                value=value,
                units=units,
                period=anchor,
                collected_at=item.get("known_from"),
            )
        )
    latest = {}
    for row in rows:
        if row["respondent"] in ("US48", "NYIS") and row["value"] is not None:
            latest[row["respondent"]] = row
    national_demand = latest.get("US48")
    if metric == "interchange":
        # The national context stays demand regardless of the regional map metric.
        demand_rows = read(
            connection,
            "electricity_demand_hourly_history",
            "period, respondent, value, value_units, known_from",
            "known_until IS NULL AND respondent = 'US48' AND value IS NOT NULL "
            "AND period > %s AND period <= %s ORDER BY period DESC LIMIT 1",
            (window.now - timedelta(hours=72), window.now),
        )
        national_demand = demand_rows[0] if demand_rows else None
    return dict(
        national_demand=national_demand,
        period=anchor,
        latest_period=latest_period,
        hours_ago=hours_ago,
        metric=metric,
        areas=areas,
        latest=latest,
    )


def demand_context(connection, window):
    """Demand trends and exact-hour comparisons; never sum overlapping regions."""
    rows = (
        read(
            connection,
            "electricity_demand_hourly_history",
            "period, respondent, value, value_units",
            "known_until IS NULL AND respondent = ANY(%s) "
            "AND period >= %s AND period <= %s ORDER BY period",
            (["US48", "NYIS"], window.now - timedelta(hours=72), window.now),
        )
        or []
    )
    units = {
        "MWh": Decimal("0.001"),
        "megawatthours": Decimal("0.001"),
        "megawatthour": Decimal("0.001"),
        "GWh": Decimal(1),
    }
    values = {}
    for row in rows:
        value = row["value"]
        multiplier = units.get(row["value_units"])
        values[(row["respondent"], row["period"])] = (
            value * multiplier
            if value is not None
            and value.is_finite()
            and multiplier is not None
            and value >= 0
            else None
        )

    def share_at(period):
        national = values.get(("US48", period))
        nyiso = values.get(("NYIS", period))
        return (
            nyiso / national * 100
            if national is not None and national > 0 and nyiso is not None
            else None
        )

    latest = {}
    for code in ("US48", "NYIS"):
        periods = [
            period
            for (respondent, period), value in values.items()
            if respondent == code and value is not None
        ]
        period = max(periods, default=None)
        value = values.get((code, period))
        previous = values.get((code, period - timedelta(hours=24))) if period else None
        latest[code] = dict(
            period=period,
            value=value,
            change_pct=(value / previous - 1) * 100
            if previous is not None and previous > 0
            else None,
        )
    common = [
        period
        for code, period in values
        if code == "US48" and share_at(period) is not None
    ]
    period = max(common, default=None)
    share = share_at(period) if period else None
    previous = share_at(period - timedelta(hours=24)) if period else None
    latest["share"] = dict(
        period=period,
        value=share,
        change_pp=share - previous
        if share is not None and previous is not None
        else None,
    )

    trend_end = window.now.replace(minute=0, second=0, microsecond=0)
    trend = []
    for hours_ago in range(24, 0, -1):
        period = trend_end - timedelta(hours=hours_ago)
        trend.append(
            dict(
                period=period,
                US48=values.get(("US48", period)),
                NYIS=values.get(("NYIS", period)),
                share=share_at(period),
            )
        )
    # Keep the previous response key for browser tabs opened before deployment.
    return dict(latest=latest, trend=trend, history=trend)


def weather_data(connection, window):
    fields = (
        "location, location_name, station_id, latitude, longitude, period, "
        "temperature_c, dewpoint_c, relative_humidity_pct, wind_speed_ms, known_from"
    )
    # One station report per UTC hour; select the report first, preserving its nulls.
    observations = read(
        connection,
        "weather_observation_history",
        fields,
        "known_until IS NULL AND location = ANY(%s) AND period >= %s "
        "AND period < %s ORDER BY period",
        (list(CITIES), window.start, window.end),
    )
    latest = read(
        connection,
        "weather_observation_history",
        "DISTINCT ON (location) " + fields,
        "known_until IS NULL AND location = ANY(%s) AND period <= %s "
        "ORDER BY location, period DESC",
        (list(CITIES), window.now),
    )
    forecasts = read(
        connection,
        "weather_forecast_hourly_history",
        fields + ", period_end, precipitation_probability_pct, source_updated_at",
        "known_until IS NULL AND location = ANY(%s) AND period >= %s "
        "AND period < %s ORDER BY period",
        (
            list(CITIES),
            window.now.replace(minute=0, second=0, microsecond=0),
            window.now + timedelta(hours=48),
        ),
    )
    hourly = {}
    for row in observations or []:
        key = (
            row["location"],
            row["period"].replace(minute=0, second=0, microsecond=0),
        )
        hourly[key] = row
    return dict(
        observations=list(hourly.values()),
        latest=latest or [],
        forecasts=forecasts or [],
        available=observations is not None,
    )


def snapshot_errors(row):
    pairs = []
    for feature in FEATURES:
        if not feature["actual"]:
            continue
        actual, error = row.get(feature["actual"]), row.get(feature["error"])
        pairs.append(
            dict(
                feature=feature["name"],
                actual=actual,
                forecast=actual - error
                if actual is not None and error is not None
                else None,
                error=error,
                source_hour=row.get(feature["source_hour"]),
                forecast_available_at=row.get(feature["available_at"]),
                unit=feature["unit"],
            )
        )
    return pairs


def make_router(encode):
    cache = ResponseCache()

    @asynccontextmanager
    async def lifespan(app):
        warmer = None
        if os.getenv("ANALYTICS_WARM_CACHE", "false").lower() == "true":
            warmer = CacheWarmer(
                connect=lambda: psycopg.connect(
                    **app.state.pool.kwargs, autocommit=True
                ),
                schema=schemas()[-1],
                jobs=lambda: warm_jobs(app),
                invalidate=cache.invalidate,
            )
            warmer.start()
        try:
            yield
        finally:
            if warmer is not None:
                await run_in_threadpool(warmer.close)
            cache.invalidate()

    router = APIRouter(prefix="/api/analytics", lifespan=lifespan)

    def cached(request, key, build):
        # Include pool and configured schema so tests and reconfiguration cannot leak snapshots.
        pool = request.app.state.pool
        key = (id(pool), schemas()[-1], *key)

        def render():
            with pool.connection() as connection:
                with connection.transaction():
                    connection.execute(
                        "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"
                    )
                    payload = build(connection)
            payload["fetched_at"] = datetime.now(timezone.utc).isoformat()
            return JSONResponse(encode(payload)).body

        return cache.get(key, render)

    @router.get("/overview")
    def overview(request: Request, window: Window = Depends()):
        def build(connection):
            market = market_data(connection, window)
            snapshot = market.get("snapshot")
            if snapshot:
                market["errors"] = [
                    row
                    for row in snapshot_errors(snapshot)
                    if row["feature"]
                    in (
                        "weather_temperature_lag_1_forecast_error_c",
                        "demand_lag_1_forecast_error_mwh",
                    )
                ]
            trend_end = window.now.replace(minute=0, second=0, microsecond=0)
            market_trend = read(
                connection,
                "energy_research_features_hourly",
                "delivery_hour, label_real_time_usd_per_mwh, label_spread_usd_per_mwh",
                "delivery_hour >= %s AND delivery_hour < %s "
                "AND delivery_hour + interval '1 hour' <= %s ORDER BY delivery_hour",
                (trend_end - timedelta(hours=24), trend_end, window.now),
            )
            return dict(
                market=market,
                market_trend=market_trend or [],
                grid=grid_overview(connection, window),
                demand=demand_context(connection, window),
                weather=weather_data(connection, window),
            )

        return cached(request, ("overview", window.start, window.end), build)

    @router.get("/energy")
    def energy(request: Request, window: Window = Depends()):
        return cached(
            request,
            ("energy", window.start, window.end),
            lambda connection: market_data(connection, window),
        )

    @router.get("/research/catalog")
    def catalog():
        return {"features": FEATURES, "signals": SIGNALS}

    @router.get("/research/snapshot")
    def snapshot(request: Request, delivery_hour: datetime | None = None):
        if delivery_hour and (
            delivery_hour.tzinfo is None
            or delivery_hour > datetime.now(timezone.utc) + timedelta(minutes=30)
        ):
            raise HTTPException(
                422, "Choose a delivery hour whose prediction cutoff has passed."
            )

        def build(connection):
            where, params = (
                ("delivery_hour = %s", (delivery_hour,))
                if delivery_hour
                else (
                    "forecast_as_of <= %s ORDER BY delivery_hour DESC LIMIT 1",
                    (datetime.now(timezone.utc),),
                )
            )
            rows = read(
                connection, "energy_research_features_hourly", "*", where, params
            )
            row = rows[0] if rows else {}
            return dict(
                snapshot=row, errors=snapshot_errors(row), available=rows is not None
            )

        return cached(request, ("snapshot", delivery_hour), build)

    @router.get("/research/history")
    def history(
        request: Request,
        feature: str = Query(max_length=100),
        comparison_lag: int = Query(2, ge=2, le=5),
        observation_lag: int = Query(1, ge=1, le=5),
        window: Window = Depends(),
    ):
        engineered = SIGNAL_BY_NAME.get(feature)
        if engineered:
            engineered = with_observation_lag(
                with_comparison_lag(engineered, comparison_lag), observation_lag
            )
        metadata = engineered or FEATURE_BY_NAME.get(feature)
        if not metadata:
            raise HTTPException(422, "Unknown research feature.")

        def build(connection):
            if engineered:
                columns = {
                    "delivery_hour",
                    "forecast_as_of",
                    "label_spread_usd_per_mwh",
                } | input_columns(engineered)
            else:
                columns = {
                    "delivery_hour",
                    "forecast_as_of",
                    "label_spread_usd_per_mwh",
                    feature,
                    metadata["source_hour"],
                }
                if metadata["available_at"]:
                    columns.add(metadata["available_at"])
                if metadata["actual"]:
                    columns.add(metadata["actual"])
                # Revisions compare two forecasts for the same delivery hour.
                if feature == "temperature_forecast_revision_c":
                    columns.update(
                        ("temperature_forecast_day_ahead_c", "temperature_forecast_c")
                    )
                elif feature == "demand_forecast_revision_mwh":
                    columns.update(
                        (
                            "demand_forecast_day_ahead_mwh",
                            "demand_forecast_at_cutoff_mwh",
                        )
                    )
            fields = (
                sql.SQL(", ")
                .join(sql.Identifier(column) for column in sorted(columns))
                .as_string(connection)
            )
            rows = read(
                connection,
                "energy_research_features_hourly",
                fields,
                "delivery_hour >= %s AND delivery_hour < %s AND forecast_as_of <= %s "
                "ORDER BY delivery_hour",
                (window.start, window.end, window.now),
            )
            if engineered:
                return dict(
                    **signal_history(rows or [], engineered), available=rows is not None
                )
            return dict(rows=rows or [], feature=metadata, available=rows is not None)

        return cached(
            request,
            (
                "history",
                feature,
                comparison_lag,
                observation_lag,
                window.start,
                window.end,
            ),
            build,
        )

    @router.get("/grid/catalog")
    def grid_catalog():
        return {"respondents": RESPONDENTS}

    @router.get("/research/observed")
    def observed(
        request: Request,
        feature: str = Query(max_length=100),
        window: Window = Depends(),
    ):
        metadata = FEATURE_BY_NAME.get(feature)
        if not metadata:
            raise HTTPException(422, "Unknown research feature.")
        # Only measured levels have an observed-history mode. Forecast revisions and
        # errors retain the mart's historical forecast pairing and cutoff semantics.
        name = metadata["name"]
        params = []
        if metadata["group"] == "Market" and "_change_" not in name:
            table, value = "nyiso_price_hourly_history", "lbmp_usd_per_mwh"
            period = "delivery_hour"
            condition = "ptid = 61761 AND market = %s"
            params = ["day_ahead" if name.startswith("day_ahead") else "real_time"]
        elif metadata["group"] == "Grid":
            metric = name.split("_lag_")[0]
            table, value, period = (
                f"electricity_{metric}_hourly_history",
                "value",
                "period",
            )
            condition = "respondent = 'NYIS'"
        elif metadata["group"] == "Fuel":
            fuel = name.removeprefix("fuel_").split("_lag_")[0]
            code = next(code for code, suffix in FUELS.items() if suffix == fuel)
            table, value, period = (
                "generation_by_fuel_hourly_history",
                "generation",
                "period",
            )
            condition, params = "respondent = 'NYIS' AND fueltype = %s", [code]
        elif metadata["group"] == "Weather":
            metric = name.removeprefix("weather_").split("_lag_")[0]
            table, value, period = (
                "weather_observation_history",
                f"{metric}_{WEATHER[metric]}",
                "period",
            )
            condition = "location = 'nyc' AND station_id = 'KJFK'"
        else:
            raise HTTPException(
                422,
                "This signal is defined at a prediction cutoff; use its cutoff history.",
            )

        def build(connection):
            fields = (
                sql.SQL("{} AS period, {} AS value, known_from")
                .format(sql.Identifier(period), sql.Identifier(value))
                .as_string(connection)
            )
            where = sql.SQL(
                "known_until IS NULL AND {} AND {} >= %s AND {} < %s ORDER BY {}"
            ).format(
                sql.SQL(condition),
                sql.Identifier(period),
                sql.Identifier(period),
                sql.Identifier(period),
            )
            rows = read(
                connection,
                table,
                fields,
                where.as_string(connection),
                (*params, window.start, window.end),
            )
            return dict(rows=rows or [], feature=metadata, available=rows is not None)

        return cached(request, ("observed", feature, window.start, window.end), build)

    @router.get("/grid/overview")
    def grid(
        request: Request,
        metric: Literal["demand", "change", "interchange"] = "demand",
        hours_ago: int = Query(0, ge=0, le=5),
        window: Window = Depends(),
    ):
        return cached(
            request,
            ("grid", metric, hours_ago, window.start, window.end),
            lambda connection: grid_overview(connection, window, metric, hours_ago),
        )

    @router.get("/grid/detail")
    def grid_detail(
        request: Request,
        respondent: list[str] = Query(default=["NYIS"], max_length=5),
        window: Window = Depends(),
    ):
        if (
            not respondent
            or len(set(respondent)) != len(respondent)
            or any(code not in RESPONDENT_BY_CODE for code in respondent)
        ):
            raise HTTPException(
                422, "Choose one to five distinct reporting areas from the catalog."
            )

        def build(connection):
            result = {}
            for metric in (
                "demand",
                "demand_forecast",
                "net_generation",
                "total_interchange",
            ):
                rows = read(
                    connection,
                    f"electricity_{metric}_hourly_history",
                    "period, respondent, value, value_units, known_from",
                    "known_until IS NULL AND respondent = ANY(%s) AND period >= %s "
                    "AND period < %s ORDER BY period",
                    (respondent, window.start, window.end),
                )
                result[metric] = rows or []
            result["prior_day_demand"] = (
                read(
                    connection,
                    "electricity_demand_hourly_history",
                    "period, respondent, value, value_units, known_from",
                    "known_until IS NULL AND respondent = ANY(%s) AND period >= %s AND period < %s ORDER BY period",
                    (
                        respondent,
                        window.start - timedelta(hours=24),
                        window.end - timedelta(hours=24),
                    ),
                )
                or []
            )
            result["fuel"] = (
                read(
                    connection,
                    "generation_by_fuel_hourly_history",
                    "period, respondent, fueltype, fuel_name, generation, generation_units",
                    "known_until IS NULL AND respondent = ANY(%s) AND period >= %s "
                    "AND period < %s ORDER BY period",
                    (respondent, window.start, window.end),
                )
                or []
            )
            return result

        return cached(
            request, ("grid-detail", tuple(respondent), window.start, window.end), build
        )

    @router.get("/weather")
    def weather(request: Request, window: Window = Depends()):
        return cached(
            request,
            ("weather", window.start, window.end),
            lambda connection: weather_data(connection, window),
        )

    def warm_jobs(app):
        # Match the browser's default seven-day, whole-UTC-hour window exactly.
        # Construct a new window each run: it must not retain startup's date range.
        end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        window = Window(start=end - timedelta(days=7), end=end)
        request = Request({"type": "http", "app": app})
        return [
            ("overview", partial(overview, request, window)),
            ("energy", partial(energy, request, window)),
            ("snapshot", partial(snapshot, request, delivery_hour=None)),
            (
                "history",
                partial(
                    history,
                    request,
                    feature=SIGNALS[0]["name"],
                    comparison_lag=2,
                    observation_lag=1,
                    window=window,
                ),
            ),
            (
                "grid",
                partial(grid, request, metric="demand", hours_ago=0, window=window),
            ),
            (
                "grid-detail",
                partial(grid_detail, request, respondent=["NYIS"], window=window),
            ),
            ("weather", partial(weather, request, window)),
        ]

    return router
