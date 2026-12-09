"""Analytics calculations, boundaries, and real viewer-role SQL execution."""

import json
import os
from collections import Counter
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import psycopg
import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient
from psycopg import sql
from test_dashboard import explorer as explorer

from data_platform.dashboard.analytics import Window, snapshot_errors
from data_platform.dashboard.app import app
from data_platform.dashboard.features import FEATURES


def test_documented_feature_registry():
    assert len(FEATURES) == len({feature["name"] for feature in FEATURES}) == 157
    assert Counter(feature["group"] for feature in FEATURES) == {
        "Market": 10,
        "Grid": 16,
        "Fuel": 80,
        "Weather": 20,
        "Forecasts": 6,
        "Forecast errors": 25,
    }
    geometry = json.loads(
        (
            Path(__file__).parents[1]
            / "src/data_platform/dashboard/static/analytics/states.json"
        ).read_text()
    )
    assert len(geometry["features"]) == 49  # Lower 48 plus DC.
    assert all(
        int(feature["id"]) < 60 and feature["id"] not in ("02", "15")
        for feature in geometry["features"]
    )


@pytest.mark.parametrize(
    "start,end",
    [
        ("2026-11-01", "2026-11-02"),
        ("2026-11-02T00:00:00Z", "2026-11-01T00:00:00Z"),
        ("2026-01-01T00:00:00Z", "2026-11-01T00:00:00Z"),
        (None, "2026-11-01T00:00:00Z"),
    ],
)
def test_invalid_window(start, end):
    def parse(value):
        return datetime.fromisoformat(value) if value else None

    with pytest.raises(HTTPException):
        Window(parse(start), parse(end))


def test_error_reconstruction_is_exact_and_keeps_missing_lags():
    pairs = snapshot_errors(
        {
            "demand_lag_1_mwh": Decimal("123.123456789123456789"),
            "demand_lag_1_forecast_error_mwh": Decimal("-0.000000000000000001"),
            "demand_lag_2_mwh": Decimal("20"),
        }
    )
    demand = {
        row["feature"]: row for row in pairs if row["feature"].startswith("demand")
    }
    assert demand["demand_lag_1_forecast_error_mwh"]["forecast"] == Decimal(
        "123.123456789123456790"
    )
    assert demand["demand_lag_2_forecast_error_mwh"]["forecast"] is None
    assert demand["demand_lag_3_forecast_error_mwh"]["actual"] is None


def test_routes_and_validation_without_database():
    client = TestClient(app)
    for path in (
        "/",
        "/analytics/market",
        "/analytics/grid",
        "/analytics/weather",
        "/explorer",
    ):
        response = client.get(path)
        assert response.status_code == 200
        assert "script-src 'self'" in response.headers["content-security-policy"]
    for path in (
        "/api/analytics/overview?start=2026-11-01&end=2026-11-02",
        "/api/analytics/research/history?feature=bad",
        "/api/analytics/research/observed?feature=temperature_forecast_revision_c",
        "/api/analytics/grid/detail?respondent=INVALID",
        "/api/analytics/grid/detail?" + "&".join("respondent=NYIS" for _ in range(6)),
        "/api/analytics/research/snapshot?delivery_hour=2099-01-01T00:00:00Z",
    ):
        assert client.get(path).status_code == 422


@pytest.fixture
def analytics_db(explorer):
    client, namespaces, *_ = explorer
    gold = namespaces[-1]
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    fields = {
        "delivery_hour": "timestamptz",
        "forecast_as_of": "timestamptz",
        "label_spread_usd_per_mwh": "numeric",
        "label_real_time_usd_per_mwh": "numeric",
        "label_day_ahead_usd_per_mwh": "numeric",
    }
    for feature in FEATURES:
        fields[feature["name"]] = "numeric"
        fields[feature["source_hour"]] = "timestamptz"
        if feature["available_at"]:
            fields[feature["available_at"]] = "timestamptz"
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        admin.execute(
            sql.SQL("CREATE TABLE {} ({})").format(
                sql.Identifier(gold, "energy_research_features_hourly"),
                sql.SQL(", ").join(
                    sql.SQL("{} {}").format(sql.Identifier(name), sql.SQL(kind))
                    for name, kind in fields.items()
                ),
            )
        )
        # A later incomplete price hour must not replace the latest matched pair.
        for offset, rt, da, spread in (
            (3, -10, 20, -30),
            (2, 50, 40, 10),
            (1, None, 45, None),
        ):
            admin.execute(
                sql.SQL(
                    "INSERT INTO {} (delivery_hour, forecast_as_of, label_real_time_usd_per_mwh, label_day_ahead_usd_per_mwh, label_spread_usd_per_mwh, demand_lag_1_mwh, demand_lag_1_forecast_error_mwh, demand_lag_1_hour_ending) VALUES (%s,%s,%s,%s,%s,100,-5,%s)"
                ).format(sql.Identifier(gold, "energy_research_features_hourly")),
                (
                    now - timedelta(hours=offset),
                    now - timedelta(hours=offset, minutes=30),
                    rt,
                    da,
                    spread,
                    now - timedelta(hours=offset + 2),
                ),
            )
        admin.execute(
            sql.SQL("CREATE INDEX ON {} (delivery_hour)").format(
                sql.Identifier(gold, "energy_research_features_hourly")
            )
        )
        for metric in (
            "demand",
            "demand_forecast",
            "net_generation",
            "total_interchange",
        ):
            identifier = sql.Identifier(gold, f"electricity_{metric}_hourly_history")
            admin.execute(
                sql.SQL(
                    "CREATE TABLE {} (period timestamptz, respondent text, respondent_name text, value numeric, value_units text, known_from timestamptz, known_until timestamptz)"
                ).format(identifier)
            )
            # National, regional, and authority rows overlap intentionally.
            for code, value in (
                ("US48", 1000),
                ("NY", 200),
                ("NE", 150),
                ("NYIS", 200),
            ):
                for offset, amount in ((1, value), (25, value / 2)):
                    admin.execute(
                        sql.SQL(
                            "INSERT INTO {} VALUES (%s,%s,%s,%s,'MWh',%s,NULL)"
                        ).format(identifier),
                        (now - timedelta(hours=offset), code, code, amount, now),
                    )
            # Superseded revisions and old regional values cannot contaminate map totals.
            admin.execute(
                sql.SQL("INSERT INTO {} VALUES (%s,'NY','NY',9999,'MWh',%s,%s)").format(
                    identifier
                ),
                (now - timedelta(hours=1), now - timedelta(hours=1), now),
            )
        fuel = sql.Identifier(gold, "generation_by_fuel_hourly_history")
        admin.execute(
            sql.SQL(
                "CREATE TABLE {} (period timestamptz, respondent text, fueltype text, fuel_name text, generation numeric, generation_units text, known_until timestamptz)"
            ).format(fuel)
        )
        admin.execute(
            sql.SQL(
                "INSERT INTO {} VALUES (%s,'NYIS','BAT','Battery',-10,'MWh',NULL)"
            ).format(fuel),
            (now - timedelta(hours=1),),
        )
        for name in ("weather_observation_history", "weather_forecast_hourly_history"):
            identifier = sql.Identifier(gold, name)
            admin.execute(
                sql.SQL(
                    "CREATE TABLE {} (location text, location_name text, station_id text, latitude numeric, longitude numeric, period timestamptz, temperature_c numeric, dewpoint_c numeric, relative_humidity_pct numeric, wind_speed_ms numeric, known_from timestamptz, known_until timestamptz, period_end timestamptz, precipitation_probability_pct numeric, source_updated_at timestamptz)"
                ).format(identifier)
            )
            # Latest report has a missing temperature: never backfill from older reports.
            for minutes, value in ((50, 10), (10, None)):
                period = now - timedelta(minutes=minutes)
                admin.execute(
                    sql.SQL(
                        "INSERT INTO {} VALUES ('nyc','New York City','KJFK',40.64,-73.78,%s,%s,4,65,3,%s,NULL,%s,20,%s)"
                    ).format(identifier),
                    (period, value, now, period + timedelta(hours=1), now),
                )
    yield client, now, gold


@pytest.mark.integration
def test_analytics_readonly_queries_and_revision_semantics(analytics_db):
    client, now, _ = analytics_db
    params = {"start": (now - timedelta(hours=24)).isoformat(), "end": now.isoformat()}
    response = client.get("/api/analytics/overview", params=params)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["market"]["summary"]["mean_absolute_spread"] == "20"
    assert data["market"]["summary"]["positive_share"] == "0.5"
    assert data["market"]["summary"]["labels"] == 2
    assert data["market"]["latest"]["label_real_time_usd_per_mwh"] == "50"
    assert data["grid"]["latest"]["US48"]["value"] == "1000"
    ny = next(area for area in data["grid"]["areas"] if area["code"] == "NY")
    assert ny["value"] == "200"  # No duplicate revision or cross-level aggregation.
    assert (
        next(area for area in data["grid"]["areas"] if area["code"] == "CAL")["value"]
        is None
    )
    assert data["weather"]["latest"][0]["temperature_c"] is None
    assert len(data["weather"]["observations"]) == 1
    assert data["weather"]["observations"][0]["temperature_c"] is None
    change = client.get(
        "/api/analytics/grid/overview", params={**params, "metric": "change"}
    ).json()
    assert (
        Decimal(next(area for area in change["areas"] if area["code"] == "NY")["value"])
        == 100
    )
    snapshot = client.get("/api/analytics/research/snapshot").json()
    assert (
        next(
            row
            for row in snapshot["errors"]
            if row["feature"] == "demand_lag_1_forecast_error_mwh"
        )["forecast"]
        == "105"
    )
    history = client.get(
        "/api/analytics/research/history",
        params={**params, "feature": "demand_lag_1_forecast_error_mwh"},
    )
    assert history.status_code == 200, history.text
    assert len(history.json()["rows"]) == 3
    observed = client.get(
        "/api/analytics/research/observed",
        params={**params, "feature": "demand_lag_1_mwh"},
    )
    assert observed.status_code == 200, observed.text
    assert [row["value"] for row in observed.json()["rows"]] == ["200"]
    detail = client.get(
        "/api/analytics/grid/detail", params={**params, "respondent": "NYIS"}
    )
    assert detail.status_code == 200, detail.text
    assert detail.json()["fuel"][0]["generation"] == "-10"
    assert client.get("/api/analytics/weather", params=params).status_code == 200


@pytest.mark.integration
def test_missing_models_do_not_hide_other_panels(explorer):
    client, *_ = explorer
    response = client.get("/api/analytics/overview")
    assert response.status_code == 200
    assert response.json()["market"]["available"] is False
    assert response.json()["weather"]["available"] is False
    assert response.json()["grid"]["areas"]


@pytest.mark.integration
def test_forecast_revision_history_returns_both_forecasts(analytics_db):
    client, now, gold = analytics_db
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        admin.execute(
            sql.SQL(
                "UPDATE {} SET temperature_forecast_day_ahead_c=10, temperature_forecast_c=12, temperature_forecast_revision_c=2, demand_forecast_day_ahead_mwh=100, demand_forecast_at_cutoff_mwh=110, demand_forecast_revision_mwh=10"
            ).format(sql.Identifier(gold, "energy_research_features_hourly"))
        )
    params = {"start": (now - timedelta(hours=24)).isoformat(), "end": now.isoformat()}
    for feature, before, after, expected in (
        (
            "temperature_forecast_revision_c",
            "temperature_forecast_day_ahead_c",
            "temperature_forecast_c",
            ("10", "12", "2"),
        ),
        (
            "demand_forecast_revision_mwh",
            "demand_forecast_day_ahead_mwh",
            "demand_forecast_at_cutoff_mwh",
            ("100", "110", "10"),
        ),
    ):
        response = client.get(
            "/api/analytics/research/history", params={**params, "feature": feature}
        )
        assert response.status_code == 200, response.text
        assert response.json()["rows"]
        for row in response.json()["rows"]:
            assert (row[before], row[after], row[feature]) == expected


@pytest.mark.integration
def test_engineered_signal_history_reads_existing_cutoff_inputs(analytics_db):
    client, now, gold = analytics_db
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        admin.execute(
            sql.SQL("""
            UPDATE {} SET demand_lag_1_mwh=110, demand_lag_2_mwh=100,
                demand_lag_1_hour_ending=forecast_as_of-interval '90 minutes',
                demand_lag_2_hour_ending=forecast_as_of-interval '150 minutes',
                demand_lag_1_available_at=forecast_as_of-interval '5 minutes',
                demand_lag_2_available_at=forecast_as_of-interval '5 minutes'
        """).format(sql.Identifier(gold, "energy_research_features_hourly"))
        )
    response = client.get(
        "/api/analytics/research/history",
        params={
            "feature": "demand_change_pct",
            "start": (now - timedelta(hours=24)).isoformat(),
            "end": now.isoformat(),
        },
    )
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["feature"]["name"] == "demand_change_pct"
    assert data["unavailable_reasons"] == {}
    assert data["rows"]
    for row in data["rows"]:
        assert row["demand_change_pct"] == "10.0"
        assert len(row["signal_inputs"]) == 2
        assert row["source_age_hours"] == "1.5"
        assert "rt_price_lag_1_usd_per_mwh" not in row


@pytest.mark.parametrize("lag", [2, 3, 4, 5])
def test_engineered_comparison_api(analytics_db, lag):
    client, now, gold = analytics_db
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        admin.execute(
            sql.SQL("""
            UPDATE {} SET demand_lag_1_mwh=110, {}=100,
                demand_lag_1_hour_ending=forecast_as_of-interval '90 minutes',
                {}=forecast_as_of-interval '90 minutes' - %s * interval '1 hour',
                demand_lag_1_available_at=forecast_as_of-interval '5 minutes',
                {}=forecast_as_of-interval '5 minutes'
        """).format(
                sql.Identifier(gold, "energy_research_features_hourly"),
                sql.Identifier(f"demand_lag_{lag}_mwh"),
                sql.Identifier(f"demand_lag_{lag}_hour_ending"),
                sql.Identifier(f"demand_lag_{lag}_available_at"),
            ),
            (lag - 1,),
        )
    params = {
        "feature": "demand_change_pct",
        "comparison_lag": lag,
        "start": (now - timedelta(hours=24)).isoformat(),
        "end": now.isoformat(),
    }
    response = client.get("/api/analytics/research/history", params=params)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["feature"]["comparison_hours"] == lag - 1
    assert data["rows"]
    assert all(Decimal(row["demand_change_pct"]) == 10 for row in data["rows"])
    assert all(
        row["signal_inputs"][1]["name"] == f"demand_lag_{lag}_mwh"
        for row in data["rows"]
    )
    if lag > 2:
        other = client.get(
            "/api/analytics/research/history", params={**params, "comparison_lag": 2}
        )
        assert other.json()["feature"]["comparison_lag"] == 2
    invalid = client.get(
        "/api/analytics/research/history", params={**params, "comparison_lag": 6}
    )
    assert invalid.status_code == 422


@pytest.mark.parametrize("lag", [1, 5])
def test_weather_error_history_selects_historical_pair(analytics_db, lag):
    client, now, gold = analytics_db
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        admin.execute(
            sql.SQL("""
            UPDATE {} SET {}=12, {}=-3,
                {}=forecast_as_of-interval '2 hours',
                {}=forecast_as_of-interval '5 minutes',
                {}=forecast_as_of-interval '3 hours'
        """).format(
                sql.Identifier(gold, "energy_research_features_hourly"),
                sql.Identifier(f"weather_temperature_lag_{lag}_c"),
                sql.Identifier(f"weather_temperature_lag_{lag}_forecast_error_c"),
                sql.Identifier(f"weather_lag_{lag}_hour"),
                sql.Identifier(f"weather_lag_{lag}_available_at"),
                sql.Identifier(f"weather_lag_{lag}_forecast_available_at"),
            )
        )
    params = {
        "feature": "weather_temperature_forecast_error_c",
        "observation_lag": lag,
        "start": (now - timedelta(hours=24)).isoformat(),
        "end": now.isoformat(),
    }
    response = client.get("/api/analytics/research/history", params=params)
    assert response.status_code == 200, response.text
    data = response.json()
    assert data["feature"]["observation_lag"] == lag
    assert data["unavailable_reasons"] == {}
    assert data["rows"]
    assert all(
        Decimal(row["weather_temperature_forecast_error_c"]) == -3
        for row in data["rows"]
    )
    assert all(
        row["signal_inputs"][1]["name"]
        == f"weather_temperature_lag_{lag}_forecast_error_c"
        for row in data["rows"]
    )
    other = client.get(
        "/api/analytics/research/history", params={**params, "observation_lag": 3}
    )
    assert other.json()["feature"]["observation_lag"] == 3
    assert all(
        row["weather_temperature_forecast_error_c"] is None
        for row in other.json()["rows"]
    )
    assert (
        client.get(
            "/api/analytics/research/history", params={**params, "observation_lag": 6}
        ).status_code
        == 422
    )


@pytest.mark.parametrize(
    "metric,table",
    [("demand", "demand"), ("change", "demand"), ("interchange", "total_interchange")],
)
def test_grid_map_hour_selection(analytics_db, metric, table):
    client, now, gold = analytics_db
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        relation = sql.Identifier(gold, f"electricity_{table}_hourly_history")
        for period, code, value in [
            (now, "CAL", 6200),
            (now - timedelta(hours=5), "NY", 0 if metric != "interchange" else -1200),
            (now - timedelta(hours=29), "NY", 50),
        ]:
            admin.execute(
                sql.SQL("INSERT INTO {} VALUES (%s,%s,%s,%s,'MWh',%s,NULL)").format(
                    relation
                ),
                (period, code, code, value, now),
            )
    latest = client.get(
        "/api/analytics/grid/overview", params={"metric": metric}
    ).json()
    assert datetime.fromisoformat(latest["latest_period"]) == now
    assert latest["hours_ago"] == 0
    assert next(a for a in latest["areas"] if a["code"] == "NY")["value"] is None
    for offset in range(1, 6):
        response = client.get(
            "/api/analytics/grid/overview",
            params={"metric": metric, "hours_ago": offset},
        )
        assert response.status_code == 200, response.text
        selected = response.json()
        assert selected["latest_period"] == latest["latest_period"]
        assert selected["hours_ago"] == offset
        assert datetime.fromisoformat(selected["period"]) == now - timedelta(
            hours=offset
        )
        assert all(a["period"] == selected["period"] for a in selected["areas"])
        if offset == 5:
            assert (
                Decimal(
                    next(a for a in selected["areas"] if a["code"] == "NY")["value"]
                )
                == {"demand": 0, "change": -100, "interchange": -1200}[metric]
            )
            assert (
                next(a for a in selected["areas"] if a["code"] == "NE")["value"] is None
            )
    for invalid in (-1, 6, 1.5):
        assert (
            client.get(
                "/api/analytics/grid/overview", params={"hours_ago": invalid}
            ).status_code
            == 422
        )


@pytest.mark.integration
def test_default_views_warm_without_visitors_and_refresh_after_notification(
    analytics_db, monkeypatch
):
    from queue import Queue

    from fastapi import FastAPI

    from data_platform.dashboard import analytics
    from data_platform.dashboard.app import encode
    from data_platform.dashboard.warmup import CacheWarmer

    original, now, gold = analytics_db
    completed = Queue()

    class ObservedWarmer(CacheWarmer):
        def warm(self):
            super().warm()
            completed.put(1)

    def make_warmer(**kwargs):
        return ObservedWarmer(**kwargs, debounce=0)

    monkeypatch.setenv("ANALYTICS_WARM_CACHE", "true")
    monkeypatch.setattr(analytics, "CacheWarmer", make_warmer)
    isolated = FastAPI()
    isolated.state.pool = original.app.state.pool
    isolated.include_router(analytics.make_router(encode))
    params = {"start": (now - timedelta(days=7)).isoformat(), "end": now.isoformat()}
    paths = [
        "overview",
        "energy",
        "research/snapshot",
        "grid/overview",
        "grid/detail",
        "weather",
        "research/history",
    ]
    with TestClient(isolated) as client:
        completed.get(timeout=10)  # No HTTP requests have happened yet.
        for path in paths:
            request_params = (
                {**params, "feature": "demand_change_pct"}
                if path == "research/history"
                else params
            )
            response = client.get("/api/analytics/" + path, params=request_params)
            assert response.status_code == 200, response.text
            assert response.headers["X-Analytics-Cache"] == "hit", path
        first = client.get("/api/analytics/energy", params=params).json()
        custom_params = {**params, "start": (now - timedelta(hours=24)).isoformat()}
        custom = client.get("/api/analytics/energy", params=custom_params)
        assert custom.headers["X-Analytics-Cache"] == "miss"
        assert custom.json()["latest"]["label_real_time_usd_per_mwh"] == "50"
        repeat = client.get("/api/analytics/energy", params=custom_params)
        assert repeat.headers["X-Analytics-Cache"] == "hit"
        with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as writer:
            writer.execute(
                sql.SQL(
                    "UPDATE {} SET label_real_time_usd_per_mwh=75 WHERE label_real_time_usd_per_mwh=50"
                ).format(sql.Identifier(gold, "energy_research_features_hourly"))
            )
            writer.execute("SELECT pg_notify('analytics_refresh', %s)", (gold,))
        completed.get(timeout=10)
        refreshed = client.get("/api/analytics/energy", params=params)
        assert refreshed.headers["X-Analytics-Cache"] == "hit"
        assert refreshed.json()["fetched_at"] != first["fetched_at"]
        assert refreshed.json()["latest"]["label_real_time_usd_per_mwh"] == "75"
        custom = client.get("/api/analytics/energy", params=custom_params)
        assert custom.headers["X-Analytics-Cache"] == "miss"
        assert custom.json()["latest"]["label_real_time_usd_per_mwh"] == "75"
