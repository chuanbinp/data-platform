"""Integration checks for dbt; requires TEST_DATABASE_URL and the dbt group."""

import os
import subprocess
import sys
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path
from uuid import uuid4

import httpx
import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

from data_platform.ingestor import PostgresIngestor
from data_platform.downloader import Downloader
from data_platform.sources import eia930, nws, nyiso, prepare_sources
from data_platform.sources.eia930 import DATASETS

PROJECT = Path(__file__).resolve().parents[1] / "dbt"
DBT = Path(sys.executable).with_name("dbt")
pytestmark = pytest.mark.integration


@pytest.fixture
def warehouse(tmp_path):
    dsn = os.getenv("TEST_DATABASE_URL")
    if not dsn or not DBT.exists():
        pytest.skip("Set TEST_DATABASE_URL and install the dbt dependency group")
    source, target = f"test_bronze_{uuid4().hex}", f"test_silver_{uuid4().hex}"
    options = conninfo_to_dict(dsn)
    env = {
        **os.environ,
        "POSTGRES_HOST": options.get("host", "127.0.0.1"),
        "POSTGRES_PORT": options.get("port", "5432"),
        "POSTGRES_DB": options["dbname"],
        "POSTGRES_USER": options["user"],
        "DBT_ENV_SECRET_POSTGRES_PASSWORD": options.get("password", ""),
        "DBT_BRONZE_SCHEMA": source,
        "DBT_SILVER_SCHEMA": target,
        "DBT_GOLD_SCHEMA": f"{target}_gold",
        "DBT_TARGET_PATH": str(tmp_path / "target"),
        "DBT_LOG_PATH": str(tmp_path / "logs"),
        "PGTZ": "America/New_York",
    }

    def run(command="build", select=None, exclude=None, full_refresh=False):
        args = [str(DBT), command, "--project-dir", str(PROJECT), "--profiles-dir", str(PROJECT)]
        if select:
            args += ["--select", select]
        if exclude:
            args += ["--exclude", *exclude.split()]
        if full_refresh:
            args += ["--full-refresh"]
        return subprocess.run(
            args,
            env=env, capture_output=True, text=True, timeout=120,
        )

    try:
        loader = PostgresIngestor(dsn)
        values = ["10.1234567890123456789", "20", "10.1234567890123456789", None, " "]
        for dataset, settings in DATASETS.items():
            category, table = settings["category_column"], settings["table"]
            for index, value in enumerate(values):
                record = {
                    "period": "2026-11-01T00",
                    "respondent": "NYIS",
                    category: "D" if category == "type" else "SUN",
                    "respondent_name": "New York ISO", "type_name": "Example",
                    "value": value, "value_units": "megawatthours",
                    "observed_at": datetime(2026, 11, 2, index, tzinfo=timezone.utc),
                }
                loader.ingest(
                    [record], schema=source, table=table,
                    key_columns=["period", "respondent", category],
                    ingestion_run_id=f"run-{index}",
                    setup_sql=eia930.source_table_sql(source, dataset),
                )
        with psycopg.connect(dsn) as connection:
            prepare_sources(connection, source)
        yield dsn, source, target, run
    finally:
        with psycopg.connect(dsn) as connection:
            for schema in (f"{target}_gold", target, source):
                connection.execute(sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(
                    sql.Identifier(schema),
                ))


def test_staging_preserves_vintages_and_types(warehouse):
    dsn, source, target, run = warehouse
    for command in ("debug", "build", "build"):
        result = run(command)
        assert result.returncode == 0, result.stdout + result.stderr
    for source_table, view in (
        ("eia930_region_hourly_vintages", "electricity_metrics_hourly_vintages"),
        ("eia930_fuel_type_hourly_vintages", "generation_by_fuel_hourly_vintages"),
    ):
        with psycopg.connect(dsn) as connection:
            rows = connection.execute(sql.SQL("""
                SELECT period, value, observed_at, inserted_at, ingestion_run_id
                FROM {} ORDER BY observed_at
            """).format(sql.Identifier(target, view))).fetchall()
            original = connection.execute(sql.SQL("""
                SELECT observed_at, inserted_at, ingestion_run_id FROM {} ORDER BY observed_at
            """).format(sql.Identifier(source, source_table))).fetchall()
        assert len(rows) == 5
        assert [row[0] for row in rows] == [datetime(2026, 11, 1, tzinfo=timezone.utc)] * 5
        assert [row[1] for row in rows] == [
            Decimal("10.1234567890123456789"), Decimal("20"),
            Decimal("10.1234567890123456789"), None, None,
        ]
        assert [row[2:] for row in rows] == original
    with psycopg.connect(dsn) as connection:
        # Current NULLs remain NULL rather than falling back to an older value.
        for view, value_column in (
            ("electricity_demand_hourly_history", "value"),
            ("generation_by_fuel_hourly_history", "generation"),
        ):
            assert connection.execute(sql.SQL("SELECT {} FROM {} WHERE known_until IS NULL").format(
                sql.Identifier(value_column), sql.Identifier(f"{target}_gold", view),
            )).fetchall() == [(None,)]


@pytest.mark.parametrize("dataset,mart", [
    ("region-data", "electricity_demand_hourly_history"),
    ("region-data", "electricity_demand_forecast_hourly_history"),
    ("region-data", "electricity_net_generation_hourly_history"),
    ("region-data", "electricity_total_interchange_hourly_history"),
    ("fuel-type-data", "generation_by_fuel_hourly_history"),
])
def test_silver_and_gold_build_separately(warehouse, dataset, mart):
    dsn, _, target, run = warehouse
    model = f"stg_{DATASETS[dataset]['table']}"
    relation = f"{target}_gold.{mart}"
    result = run(select=f"+{model}")
    assert result.returncode == 0, result.stdout + result.stderr
    with psycopg.connect(dsn) as connection:
        assert connection.execute("SELECT to_regclass(%s)", (relation,)).fetchone() == (None,)
    result = run(select=f"{model}+", exclude=f"{model} tag:research")
    assert result.returncode == 0, result.stdout + result.stderr
    with psycopg.connect(dsn) as connection:
        assert connection.execute("SELECT to_regclass(%s) IS NOT NULL", (relation,)).fetchone() == (True,)


@pytest.mark.parametrize("column,value", [("value", "invalid"), ("period", "invalid")])
@pytest.mark.parametrize("dataset", ["region-data", "fuel-type-data"])
def test_each_build_validates_only_its_source(warehouse, column, value, dataset):
    dsn, source, _, run = warehouse
    table = DATASETS[dataset]["table"]
    other = "eia930_fuel_type_hourly_vintages" if dataset == "region-data" else "eia930_region_hourly_vintages"
    with psycopg.connect(dsn) as connection:
        connection.execute(sql.SQL("UPDATE {} SET {} = %s WHERE ingestion_run_id = 'run-0'").format(
            sql.Identifier(source, table), sql.Identifier(column),
        ), (value,))
    result = run(select=f"+stg_{other}+", exclude="tag:research")
    assert result.returncode == 0, result.stdout + result.stderr
    result = run(select=f"+stg_{table}+", exclude="tag:research")
    assert result.returncode != 0
    test_name = "region_valid_inputs" if dataset == "region-data" else "fuel_valid_inputs"
    assert test_name in result.stdout


def test_gold_as_of_history_and_metric_split(warehouse):
    dsn, source, target, run = warehouse
    gold = f"{target}_gold"
    with psycopg.connect(dsn) as connection:
        for settings in DATASETS.values():
            # Keep A -> B -> A, removing the later NULL/blank fixture versions.
            connection.execute(sql.SQL("DELETE FROM {} WHERE ingestion_run_id IN ('run-3', 'run-4')").format(
                sql.Identifier(source, settings["table"]),
            ))
        with connection.cursor() as cursor:
            cursor.executemany(sql.SQL("""
                INSERT INTO {} (period, respondent, type, value, value_units, observed_at, ingestion_run_id)
                VALUES ('2026-11-01T00', 'NYIS', %s, %s, 'megawatthours', %s, %s)
            """).format(sql.Identifier(source, "eia930_region_hourly_vintages")), [
                ("DF", "12", datetime(2026, 11, 2, tzinfo=timezone.utc), "forecast-first"),
                ("DF", "13", datetime(2026, 11, 2, 3, tzinfo=timezone.utc), "forecast-revised"),
                ("NG", "8", datetime(2026, 11, 2, tzinfo=timezone.utc), "generation"),
                ("TI", "-2", datetime(2026, 11, 2, tzinfo=timezone.utc), "interchange"),
            ])
        connection.execute(sql.SQL("""
            INSERT INTO {} (period, respondent, fueltype, value, value_units, observed_at, ingestion_run_id)
            VALUES ('2026-11-01T00', 'NYIS', 'WND', '80', 'megawatthours', %s, 'wind')
        """).format(sql.Identifier(source, "eia930_fuel_type_hourly_vintages")), (
            datetime(2026, 11, 2, tzinfo=timezone.utc),
        ))
        connection.execute(sql.SQL("""
            INSERT INTO {} (period, respondent, fueltype, value, value_units, observed_at, ingestion_run_id)
            VALUES ('2026-11-01T00', 'NYIS', 'BAT', '-7', 'megawatthours', %s, 'battery')
        """).format(sql.Identifier(source, "eia930_fuel_type_hourly_vintages")), (
            datetime(2026, 11, 2, tzinfo=timezone.utc),
        ))

    result = run()
    assert result.returncode == 0, result.stdout + result.stderr
    expected = Decimal("10.1234567890123456789")
    with psycopg.connect(dsn) as connection:
        for history, category, value_column in (
            ("electricity_demand_hourly_history", "true", "value"),
            ("generation_by_fuel_hourly_history", "fueltype = 'SUN'", "generation"),
        ):
            relation = sql.Identifier(gold, history)
            versions = connection.execute(sql.SQL("""
                SELECT {}, known_from, known_until, ingestion_run_id, observed_at
                FROM {} WHERE {} ORDER BY known_from
            """).format(sql.Identifier(value_column), relation, sql.SQL(category))).fetchall()
            assert [row[0] for row in versions] == [expected, Decimal("20"), expected]
            assert [row[3] for row in versions] == ["run-0", "run-1", "run-2"]
            assert all(row[1] == row[4] for row in versions)
            assert [row[2] for row in versions] == [versions[1][1], versions[2][1], None]
            for cutoff, value in (
                (datetime(2026, 11, 1, tzinfo=timezone.utc), None),
                (versions[0][1], expected),
                (versions[1][1], Decimal("20")),
                (versions[2][1], expected),
            ):
                rows = connection.execute(sql.SQL("""
                    SELECT {} FROM {} WHERE {} AND known_from <= %s
                    AND (known_until > %s OR known_until IS NULL)
                """).format(sql.Identifier(value_column), relation, sql.SQL(category)), (cutoff, cutoff)).fetchall()
                assert rows == ([] if value is None else [(value,)])

        for metric, expected_rows in (
            ("demand", [(expected, "megawatthours")]),
            ("demand_forecast", [(Decimal("13"), "megawatthours")]),
            ("net_generation", [(Decimal("8"), "megawatthours")]),
            ("total_interchange", [(Decimal("-2"), "megawatthours")]),
        ):
            assert connection.execute(sql.SQL("""
                SELECT value, value_units FROM {} WHERE known_until IS NULL
            """).format(sql.Identifier(gold, f"electricity_{metric}_hourly_history"))).fetchall() == expected_rows
        assert connection.execute(sql.SQL("""
            SELECT fueltype, generation FROM {} WHERE known_until IS NULL ORDER BY fueltype
        """).format(sql.Identifier(gold, "generation_by_fuel_hourly_history"))).fetchall() == [
            ("BAT", Decimal("-7")), ("SUN", expected), ("WND", Decimal("80")),
        ]



def test_unmapped_fuel_code_fails_build(warehouse):
    dsn, source, _, run = warehouse
    with psycopg.connect(dsn) as connection:
        connection.execute(sql.SQL("""
            UPDATE {} SET fueltype = 'NEW' WHERE ingestion_run_id = 'run-0'
        """).format(sql.Identifier(source, "eia930_fuel_type_hourly_vintages")))
    result = run(select="+stg_eia930_fuel_type_hourly_vintages+")
    assert result.returncode != 0
    assert "FAIL" in result.stdout
    assert "accepted_values" in result.stdout


def test_metric_histories_preserve_provenance_and_independent_intervals(warehouse):
    dsn, source, target, run = warehouse
    expected = {}
    start = datetime(2026, 11, 2, tzinfo=timezone.utc)
    with psycopg.connect(dsn) as connection:
        table = sql.Identifier(source, "eia930_region_hourly_vintages")
        connection.execute(sql.SQL("DELETE FROM {}").format(table))
        for metric, code in (
            ("demand", "D"), ("demand_forecast", "DF"),
            ("net_generation", "NG"), ("total_interchange", "TI"),
        ):
            expected[metric] = []
            for respondent in ("NYIS", "CISO"):
                for hour in (0, 1):
                    period = datetime(2026, 11, 1, hour, tzinfo=timezone.utc)
                    for version, value in enumerate(("10.1234567890123456789", "20", None)):
                        observed = start + timedelta(hours=version)
                        inserted = observed + timedelta(seconds=1)
                        run_id = f"{code}-{respondent}-{hour}-{version}"
                        connection.execute(sql.SQL("""
                            INSERT INTO {} (period, respondent, respondent_name, type,
                                value, value_units, observed_at, inserted_at, ingestion_run_id)
                            VALUES (%s, %s, %s, %s, %s, 'megawatthours', %s, %s, %s)
                        """).format(table), (
                            f"2026-11-01T{hour:02}", respondent, respondent, code,
                            value, observed, inserted, run_id,
                        ))
                        expected[metric].append((
                            period, respondent, respondent, Decimal(value) if value else None,
                            "megawatthours", observed, inserted, run_id, observed,
                            observed + timedelta(hours=1) if version < 2 else None,
                        ))
    result = run()
    assert result.returncode == 0, result.stdout + result.stderr
    with psycopg.connect(dsn) as connection:
        for metric, rows in expected.items():
            result = connection.execute(sql.SQL("""
                SELECT * FROM {} ORDER BY respondent, period, observed_at
            """).format(sql.Identifier(f"{target}_gold", f"electricity_{metric}_hourly_history")))
            assert [column.name for column in result.description] == [
                "period", "respondent", "respondent_name", "value", "value_units",
                "observed_at", "inserted_at", "ingestion_run_id", "known_from", "known_until",
            ]
            assert result.fetchall() == sorted(rows, key=lambda row: (row[1], row[0], row[5]))


def test_gold_tied_timestamps_have_one_current_version(warehouse):
    dsn, source, target, run = warehouse
    with psycopg.connect(dsn) as connection:
        for settings in DATASETS.values():
            connection.execute(sql.SQL("""
                INSERT INTO {table} (period, respondent, {category}, value, observed_at, ingestion_run_id)
                SELECT period, respondent, {category}, '77', observed_at, 'tied'
                FROM {table} WHERE ingestion_run_id = 'run-4'
            """).format(
                table=sql.Identifier(source, settings["table"]),
                category=sql.Identifier(settings["category_column"]),
            ))
    result = run()
    assert result.returncode == 0, result.stdout + result.stderr
    with psycopg.connect(dsn) as connection:
        for history, value_column in (
            ("electricity_demand_hourly_history", "value"),
            ("generation_by_fuel_hourly_history", "generation"),
        ):
            assert connection.execute(sql.SQL("""
                SELECT {}, ingestion_run_id FROM {} WHERE known_from <= %s
                AND (known_until > %s OR known_until IS NULL)
            """).format(sql.Identifier(value_column), sql.Identifier(f"{target}_gold", history)), (
                datetime(2026, 11, 2, 4, tzinfo=timezone.utc),
                datetime(2026, 11, 2, 4, tzinfo=timezone.utc),
            )).fetchall() == [(Decimal("77"), "tied")]


def test_first_deployment_builds_empty_history_views(warehouse):
    dsn, source, target, run = warehouse
    with psycopg.connect(dsn) as connection:
        connection.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(source)))
        prepare_sources(connection, source)
        prepare_sources(connection, source)
    result = run()
    assert result.returncode == 0, result.stdout + result.stderr
    with psycopg.connect(dsn) as connection:
        names = connection.execute(
            """SELECT c.relname FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
               WHERE n.nspname = %s AND c.relkind IN ('v', 'm')""", (f"{target}_gold",),
        ).fetchall()
        assert len(names) == 9
        for (name,) in names:
            assert connection.execute(sql.SQL("SELECT count(*) FROM {}").format(
                sql.Identifier(f"{target}_gold", name),
            )).fetchone() == (0,)


def test_nws_revisions_units_and_prediction_cutoff(warehouse):
    dsn, source, target, run = warehouse
    loader = PostgresIngestor(dsn)
    period = datetime(2026, 11, 1, 6, 30, tzinfo=timezone.utc)
    first = datetime(2026, 11, 1, 5, tzinfo=timezone.utc)
    common = dict(location="nyc", location_name="New York City", station_id="KJFK",
                  latitude=40.64, longitude=-73.78, period=period)
    for dataset in ("observations", "forecasts"):
        settings = nws.DATASETS[dataset]
        table = settings["table"]
        # Bronze stores source values as text, like EIA-930; dbt owns conversion.
        row = dict(common,
                   temperature_value="50", temperature_units="wmoUnit:degF", temperature_quality_code="V",
                   wind_speed_value="36", wind_speed_units="wmoUnit:km_h-1")
        if dataset == "observations":
            row.update(precipitation_last_hour_value="0.001", precipitation_last_hour_units="wmoUnit:m",
                       wind_direction_value="315", wind_direction_units="wmoUnit:degree_(angle)")
        else:
            row.update(period_end="2026-11-01T07:30:00Z", wind_direction="NW",
                       source_updated_at="2026-11-01T04:00:00Z")
        received = first + (timedelta(hours=2) if dataset == "observations" else timedelta())
        row["observed_at"] = received

        def load(record, run_id):
            return loader.ingest(
                [record], schema=source, table=table,
                key_columns=settings["key_columns"], ingestion_run_id=run_id,
                setup_sql=nws.source_table_sql(source, dataset),
            )

        assert load(row, "first") == 1
        assert load(dict(row, observed_at=received+timedelta(minutes=5)), "unchanged") == 0
        corrected = dict(row, temperature_value="68", observed_at=received+timedelta(minutes=15))
        assert load(corrected, "correction") == 1
        assert load(corrected, "correction") == 0
        assert load(dict(row, temperature_value=None, observed_at=received+timedelta(minutes=30)), "missing") == 1
    result = run()
    assert result.returncode == 0, result.stdout + result.stderr
    with psycopg.connect(dsn) as connection:
        for name in ("weather_observation_history", "weather_forecast_hourly_history"):
            relation = sql.Identifier(f"{target}_gold", name)
            rows = connection.execute(sql.SQL("""
                SELECT temperature_c, wind_speed_ms, temperature_quality_code,
                       known_from, known_until FROM {} ORDER BY known_from
            """).format(relation)).fetchall()
            assert [row[0] for row in rows] == [Decimal(10), Decimal(20), None]
            assert all(row[1] == Decimal(10) for row in rows)
            assert all(row[2] == "V" for row in rows)
            cutoff = rows[0][3] + timedelta(minutes=10)
            assert rows[0][4] == rows[1][3] and rows[-1][4] is None
            assert connection.execute(sql.SQL("""
                SELECT temperature_c FROM {} WHERE known_from <= %s
                  AND (known_until IS NULL OR %s < known_until)
            """).format(relation), (cutoff, cutoff)).fetchall() == [(Decimal(10),)]
            assert connection.execute(sql.SQL("SELECT count(*) FROM {} WHERE known_from <= %s").format(relation),
                                      (rows[0][3]-timedelta(seconds=1),)).fetchone() == (0,)
        for dataset in ("observations", "forecasts"):
            bronze = nws.DATASETS[dataset]["table"]
            silver = "weather_observation_vintages" if dataset == "observations" else "weather_forecast_hourly_vintages"
            gold = "weather_observation_history" if dataset == "observations" else "weather_forecast_hourly_history"

            def columns(schema, table):
                return dict(connection.execute("""
                    SELECT column_name, data_type FROM information_schema.columns
                    WHERE table_schema = %s AND table_name = %s
                """, (schema, table)).fetchall())

            raw_columns = columns(source, bronze)
            typed_columns = columns(target, silver)
            history_columns = columns(f"{target}_gold", gold)
            assert raw_columns["temperature_value"] == "text"
            assert typed_columns["temperature_c"] == "numeric"
            assert set(history_columns) - set(typed_columns) == {"known_from", "known_until"}
            all_columns = set(raw_columns) | set(typed_columns) | set(history_columns)
            assert not {"payload", "source_data"}.intersection(all_columns)
            if dataset == "forecasts":
                assert raw_columns["source_updated_at"] == "text"
                assert typed_columns["source_updated_at"] == "timestamp with time zone"
            else:
                assert "source_updated_at" not in raw_columns
        assert connection.execute(sql.SQL("SELECT source_updated_at, period_end FROM {} LIMIT 1").format(
            sql.Identifier(f"{target}_gold", "weather_forecast_hourly_history"))).fetchone() == (
                datetime(2026, 11, 1, 4, tzinfo=timezone.utc),
                datetime(2026, 11, 1, 7, 30, tzinfo=timezone.utc),
            )
        assert connection.execute(sql.SQL("SELECT precipitation_last_hour_mm FROM {} LIMIT 1").format(
            sql.Identifier(f"{target}_gold", "weather_observation_history"))).fetchone() == (Decimal(1),)
        connection.execute(sql.SQL("UPDATE {} SET temperature_units = 'unknown'").format(
            sql.Identifier(source, "nws_observation_vintages")))
    result = run(select="+stg_nws_observation_vintages+")
    assert result.returncode != 0
    assert "nws_observations_valid_inputs" in result.stdout
    with psycopg.connect(dsn) as connection:
        connection.execute(sql.SQL("UPDATE {} SET temperature_units = 'wmoUnit:degF'").format(
            sql.Identifier(source, "nws_observation_vintages")))
    for table, column, bad_value, restore_value in (
        ("nws_observation_vintages", "temperature_value", "not-a-number", None),
        ("nws_forecast_hourly_vintages", "source_updated_at", "not-a-time", "2026-11-01T04:00:00Z"),
        ("nws_forecast_hourly_vintages", "period_end", "not-a-time", "2026-11-01T07:30:00Z"),
    ):
        query = sql.SQL("UPDATE {} SET {} = %s").format(sql.Identifier(source, table), sql.Identifier(column))
        with psycopg.connect(dsn) as connection:
            connection.execute(query, (bad_value,))
        result = run(select="source:nws")
        assert result.returncode != 0, result.stdout + result.stderr
        assert "valid_inputs" in result.stdout
        with psycopg.connect(dsn) as connection:
            connection.execute(query, (restore_value,))


def test_nyiso_load_and_history_preserve_market_and_revisions(warehouse):
    dsn, source, target, run = warehouse
    loader = PostgresIngestor(dsn)
    start, end = date(2026, 11, 27), date(2026, 11, 28)
    collected = datetime(2026, 11, 28, 13, tzinfo=timezone.utc)
    header = "Time Stamp,Name,PTID," + ",".join(nyiso.PRICE_COLUMNS.values()) + "\n"
    price, duplicate = "34.31", False

    def response(request):
        value = "-0.51" if "/rtlbmp/" in request.url.path else price
        row = f"11/27/2026 01:00,N.Y.C.,61761,{value},0.90,0.00\n"
        return httpx.Response(200, text=header + f"11/27/2026 00:00,N.Y.C.,61761,{value},0.90,0.00\n"
                              + (row * 2 if duplicate else ""))

    with httpx.Client(transport=httpx.MockTransport(response)) as http:
        client = nyiso.NYISOClient(downloader=Downloader(client=http), now=lambda: collected)
        options = dict(start_date=start, end_date=end, schema=source, ingestor=loader)
        assert client.ingest("day_ahead", **options) == 1
        assert client.ingest("day_ahead", **options) == 0
        assert client.ingest("real_time", **options) == 1
        collected += timedelta(hours=1)
        price, duplicate = "37.35", True
        with pytest.raises(nyiso.NYISOError, match="ambiguous delivery hour"):
            client.ingest("day_ahead", **options)
        duplicate = False
        assert client.ingest("day_ahead", **options) == 1
        correction_cutoff = collected
        collected += timedelta(hours=1)
        price = "34.31"
        assert client.ingest("day_ahead", **options) == 1
        assert client.ingest("day_ahead", **options) == 0

    result = run(select="+nyiso_price_hourly_history")
    assert result.returncode == 0, result.stdout + result.stderr
    with psycopg.connect(dsn) as connection:
        history = sql.Identifier(f"{target}_gold", "nyiso_price_hourly_history")
        assert connection.execute(sql.SQL("""
            select market, lbmp_usd_per_mwh from {}
            order by market, known_from
        """).format(history)).fetchall() == [
            ("day_ahead", Decimal("34.31")), ("day_ahead", Decimal("37.35")),
            ("day_ahead", Decimal("34.31")), ("real_time", Decimal("-0.51")),
        ]
        assert connection.execute(sql.SQL("""
            select market, lbmp_usd_per_mwh from {}
            where ptid = 61761 and delivery_hour = '2026-11-27 05:00:00+00'
              and known_from <= %s and (known_until > %s or known_until is null)
            order by market
        """).format(history), (correction_cutoff, correction_cutoff)).fetchall() == [
            ("day_ahead", Decimal("37.35")), ("real_time", Decimal("-0.51")),
        ]


def test_nyc_research_mart_keeps_cutoff_features_and_reports_price_gaps(warehouse):
    dsn, source, target, run = warehouse
    hour = datetime(2026, 11, 28, 13, tzinfo=timezone.utc)
    cutoff = hour - timedelta(minutes=30)
    before = cutoff - timedelta(minutes=15)
    after = cutoff + timedelta(minutes=15)
    reference = datetime(2026, 11, 27, 16, tzinfo=timezone.utc)

    with psycopg.connect(dsn) as connection:
        def insert(table, run_id, observed_at=before, inserted_at=before, **fields):
            row = dict(fields, ingestion_run_id=run_id, observed_at=observed_at, inserted_at=inserted_at)
            connection.execute(sql.SQL("insert into {} ({}) values ({})").format(
                sql.Identifier(source, table),
                sql.SQL(", ").join(map(sql.Identifier, row)),
                sql.SQL(", ").join(sql.Placeholder() for _ in row),
            ), tuple(row.values()))

        def price(market, price, run_id, *, delivery_hour=hour, ptid=61761, **vintage):
            insert(nyiso.table_name(market), run_id, delivery_hour=delivery_hour, ptid=ptid,
                   zone_name="N.Y.C." if ptid == 61761 else "WEST",
                   source_timestamp=delivery_hour.astimezone(nyiso.NEW_YORK).strftime("%m/%d/%Y %H:%M"),
                   lbmp_usd_per_mwh=price, losses_usd_per_mwh=0, congestion_usd_per_mwh=0,
                   **vintage)

        price("day_ahead", 40, "da-at-cutoff", observed_at=cutoff, inserted_at=cutoff)
        price("real_time", 44, "rt", observed_at=hour + timedelta(hours=1),
              inserted_at=hour + timedelta(hours=1))
        # This creates one interior gap in both markets and one day-ahead-only hour.
        price("day_ahead", 41, "da-only", delivery_hour=hour + timedelta(hours=2))
        price("real_time", 99, "wrong-zone", delivery_hour=hour + timedelta(hours=2), ptid=61752)
        for age, value in ((2, -4), (3, -7), (5, 12), (6, 13), (7, 15), (8, 16)):
            price("real_time", value, f"rt-{age}", delivery_hour=hour - timedelta(hours=age))
        price("real_time", 100, "incomplete-hour", delivery_hour=hour - timedelta(hours=1))
        price("real_time", 100, "late-rt-correction", delivery_hour=hour - timedelta(hours=2),
              observed_at=cutoff, inserted_at=after)

        demand_fields = dict(respondent="NYIS", respondent_name="New York ISO",
                             type="D", type_name="Demand", value_units="megawatthours")
        demand_table = eia930.DATASETS["region-data"]["table"]
        lag_ending = (hour - timedelta(hours=23)).strftime("%Y-%m-%dT%H")
        insert(demand_table, "hour-ending", period=lag_ending, value="17000", **demand_fields)
        insert(demand_table, "wrong-hour", period=(hour - timedelta(hours=24)).strftime("%Y-%m-%dT%H"),
               value="999", **demand_fields)

        def eia(kind, period, value, run_id, **vintage):
            insert(demand_table, run_id, period=period.strftime("%Y-%m-%dT%H"),
                   value=value, **(demand_fields | {"type": kind, "type_name": kind}), **vintage)

        lagged_period = hour - timedelta(hours=1)
        old_forecast_cutoff = lagged_period - timedelta(minutes=90)
        for lag in range(1, 7):
            eia("D", hour - timedelta(hours=lag), 18000 - 100 * lag, f"demand-{lag}")
        eia("D", hour, 50000, "incomplete-demand")
        eia("DF", lagged_period, 18000, "demand-forecast-original",
            observed_at=old_forecast_cutoff, inserted_at=old_forecast_cutoff)
        eia("DF", lagged_period, 30000, "demand-forecast-revised",
            observed_at=old_forecast_cutoff, inserted_at=before)
        eia("DF", hour + timedelta(hours=1), 17500, "early-target-load",
            observed_at=reference, inserted_at=reference)
        eia("DF", hour + timedelta(hours=1), 17900, "updated-target-load")
        eia("DF", hour, 90000, "target-load-wrong-hour")
        eia("NG", hour - timedelta(hours=7), 10000, "generation")
        eia("TI", hour - timedelta(hours=8), -1000, "interchange")

        fuel_table = eia930.DATASETS["fuel-type-data"]["table"]
        for code, lag, value in (("SUN", 9, 5), ("NG", 9, 10000), ("SUN", 10, 15)):
            insert(fuel_table, f"fuel-{code}-{lag}", respondent="NYIS",
                   period=(hour - timedelta(hours=lag)).strftime("%Y-%m-%dT%H"),
                   fueltype=code, value=value, value_units="megawatthours")

        weather_table = nws.DATASETS["forecasts"]["table"]
        weather_fields = dict(location="nyc", location_name="New York City", station_id="KJFK",
                              latitude=40.64, longitude=-73.78, period=hour,
                              period_end=(hour + timedelta(hours=1)).isoformat(),
                              temperature_units="wmoUnit:degC")
        insert(weather_table, "forecast", source_updated_at=before.isoformat(),
               temperature_value="10", **weather_fields)
        insert(weather_table, "future-issue", observed_at=cutoff, inserted_at=cutoff,
               source_updated_at=after.isoformat(), temperature_value="99", **weather_fields)
        insert(weather_table, "early-target-weather", observed_at=reference, inserted_at=reference,
               source_updated_at=reference.isoformat(), temperature_value="7", **weather_fields)

        weather_hour = hour - timedelta(hours=2)
        old_weather_cutoff = weather_hour - timedelta(minutes=30)
        weather_values = {
            "dewpoint_value": "4", "dewpoint_units": "wmoUnit:degC",
            "relative_humidity_value": "50", "relative_humidity_units": "wmoUnit:percent",
            "wind_speed_value": "5", "wind_speed_units": "wmoUnit:m_s-1",
        }
        lagged_forecast = weather_fields | weather_values | {
            "period": weather_hour, "period_end": (weather_hour + timedelta(hours=1)).isoformat(),
        }
        insert(weather_table, "lagged-weather-forecast", observed_at=old_weather_cutoff,
               inserted_at=old_weather_cutoff, source_updated_at=old_weather_cutoff.isoformat(),
               temperature_value="8", **lagged_forecast)
        insert(weather_table, "later-lagged-weather-forecast", source_updated_at=before.isoformat(),
               temperature_value="50", **lagged_forecast)

        observations = nws.DATASETS["observations"]["table"]
        observation_time = weather_hour + timedelta(minutes=51)
        weather_actual = {key: weather_fields[key] for key in (
            "location", "location_name", "station_id", "latitude", "longitude", "temperature_units",
        )} | weather_values | {
            "period": observation_time, "dewpoint_value": "3",
            "relative_humidity_value": "64", "wind_speed_value": "7",
        }
        insert(observations, "lagged-weather-actual", temperature_value="10", **weather_actual)
        insert(observations, "wrong-station", temperature_value="90",
               **(weather_actual | {"station_id": "KALB"}))
        insert(observations, "incomplete-weather", temperature_value="90",
               **(weather_actual | {"period": before}))

        connection.commit()
        result = run(select="+energy_research_features_hourly")
        assert result.returncode == 0, result.stdout + result.stderr

        mart = sql.Identifier(f"{target}_gold", "energy_research_features_hourly")
        query = sql.SQL("""
            select delivery_hour, forecast_as_of, day_ahead_at_cutoff_usd_per_mwh,
                   demand_lag_24h_mwh, temperature_forecast_c, day_ahead_run_id,
                   demand_run_id, weather_run_id, label_spread_usd_per_mwh
            from {} where delivery_hour >= %s order by delivery_hour
        """).format(mart)
        original = connection.execute(query, (hour,)).fetchall()
        assert original == [
            (hour, cutoff, 40, 17000, 10, "da-at-cutoff", "hour-ending", "forecast", 4),
            (hour + timedelta(hours=1), cutoff + timedelta(hours=1), None, None, None, None, None, None, None),
            (hour + timedelta(hours=2), cutoff + timedelta(hours=2),
             41, None, None, "da-only", None, None, None),
        ]

        def features(*columns):
            return connection.execute(sql.SQL("select {} from {} where delivery_hour = %s").format(
                sql.SQL(", ").join(map(sql.Identifier, columns)), mart,
            ), (hour,)).fetchone()

        assert features("day_ahead_reference_at", "temperature_forecast_day_ahead_c",
                        "temperature_forecast_revision_c", "demand_forecast_at_cutoff_mwh",
                        "demand_forecast_day_ahead_mwh", "demand_forecast_revision_mwh") == (
            reference, 7, 3, 17900, 17500, 400,
        )
        assert features("rt_price_lag_1_hour", "rt_price_lag_1_usd_per_mwh",
                        "rt_price_lag_1_change_usd_per_mwh", "rt_price_lag_2_change_usd_per_mwh",
                        "rt_price_lag_5_usd_per_mwh") == (weather_hour, -4, 3, None, 15)
        assert features("demand_lag_1_hour_ending", "demand_lag_1_mwh", "demand_lag_1_forecast_error_mwh",
                        "demand_lag_2_forecast_error_mwh", "demand_lag_5_mwh") == (
            lagged_period, 17900, -100, None, 17500,
        )
        assert features("net_generation_lag_1_mwh", "total_interchange_lag_1_mwh",
                        "fuel_solar_lag_1_mwh", "fuel_natural_gas_lag_1_mwh",
                        "fuel_solar_lag_2_mwh", "fuel_natural_gas_lag_2_mwh") == (
            10000, -1000, 5, 10000, 15, None,
        )
        assert features("weather_lag_1_hour", "weather_lag_1_observed_at",
                        "weather_temperature_lag_1_forecast_error_c", "weather_dewpoint_lag_1_forecast_error_c",
                        "weather_relative_humidity_lag_1_forecast_error_pp",
                        "weather_wind_speed_lag_1_forecast_error_ms", "weather_temperature_lag_2_c") == (
            weather_hour, observation_time, 2, -1, 14, 2, None,
        )

        # Past collection time alone does not make a late insert eligible.
        price("day_ahead", 43, "da-late", observed_at=cutoff, inserted_at=after)
        insert(demand_table, "late-demand", period=lag_ending, value="20000",
               observed_at=cutoff, inserted_at=after, **demand_fields)
        insert(weather_table, "late-forecast", observed_at=after, inserted_at=after,
               source_updated_at=after.isoformat(), temperature_value="20", **weather_fields)
        insert(observations, "late-weather-actual", observed_at=cutoff, inserted_at=after,
               temperature_value="30", **weather_actual)
        connection.commit()
        assert connection.execute(query, (hour,)).fetchall() == original
        result = run(select="energy_research_features_hourly")
        assert result.returncode == 0, result.stdout + result.stderr
        revised = connection.execute(query, (hour,)).fetchall()
        assert revised[0][:-1] == original[0][:-1]
        assert revised[0][-1] == 1
        assert features("weather_temperature_lag_1_forecast_error_c") == (2,)

        # An eligible null revision must supersede the old value.
        insert(demand_table, "missing-demand", period=lag_ending, value=None,
               observed_at=cutoff, inserted_at=cutoff, **demand_fields)
        connection.commit()
        result = run(select="energy_research_features_hourly")
        assert result.returncode == 0, result.stdout + result.stderr
        revised = connection.execute(query, (hour,)).fetchall()
        assert revised[0][3] is None
        assert revised[0][6] == "missing-demand"


def test_research_mart_survives_routine_source_rebuilds(warehouse):
    dsn, _, target, run = warehouse
    gold = f"{target}_gold"
    research = f"{gold}.energy_research_features_hourly"
    result = run(select="+energy_research_features_hourly")
    assert result.returncode == 0, result.stdout + result.stderr

    with psycopg.connect(dsn, autocommit=True) as connection:
        original = connection.execute("select to_regclass(%s)::oid", (research,)).fetchone()[0]
        assert original is not None
        for staging in ("stg_eia930_region_hourly_vintages", "stg_eia930_fuel_type_hourly_vintages",
                        "stg_nws_forecast_hourly_vintages", "stg_nws_observation_vintages",
                        "stg_nyiso_day_ahead_hourly_vintages", "stg_nyiso_real_time_hourly_vintages"):
            result = run(select=f"+{staging}")
            assert result.returncode == 0, result.stdout + result.stderr
            assert connection.execute("select to_regclass(%s)::oid", (research,)).fetchone() == (original,)

            if "nyiso" not in staging:
                result = run(select=f"{staging}+", exclude=f"{staging} tag:research")
                assert result.returncode == 0, result.stdout + result.stderr
                assert connection.execute("select to_regclass(%s)::oid", (research,)).fetchone() == (original,)

        result = run(select="nyiso_price_hourly_history")
        assert result.returncode == 0, result.stdout + result.stderr
        assert connection.execute("select to_regclass(%s)::oid", (research,)).fetchone() == (original,)
        assert connection.execute(sql.SQL("select count(*) from {}").format(
            sql.Identifier(gold, "energy_research_features_hourly"),
        )).fetchone() == (0,)


def test_research_snapshot_replaces_plain_view_and_keeps_viewer_access(warehouse):
    dsn, _, target, run = warehouse
    gold = f"{target}_gold"
    name = "energy_research_features_hourly"
    view = sql.Identifier(gold, name)
    dependent = sql.Identifier(gold, "research_dependent")
    qualified_name = f"{gold}.{name}"
    with psycopg.connect(dsn, autocommit=True) as connection:
        connection.execute(sql.SQL("create schema {}").format(sql.Identifier(gold)))
        connection.execute(sql.SQL("""
            alter default privileges in schema {} grant select on tables to public
        """).format(sql.Identifier(gold)))
        connection.execute(sql.SQL(
            "create view {} as select null::timestamptz as delivery_hour"
        ).format(view))
        original_oid = connection.execute("select to_regclass(%s)::oid", (qualified_name,)).fetchone()[0]
        connection.execute(sql.SQL("create view {} as select delivery_hour from {}").format(dependent, view))

        result = run(command="run", select="+energy_research_features_hourly")
        assert result.returncode != 0
        assert "other objects depend on it" in result.stdout + result.stderr
        assert connection.execute("select to_regclass(%s)::oid", (qualified_name,)).fetchone() == (original_oid,)

        connection.execute(sql.SQL("drop view {}").format(dependent))
        result = run(select="+energy_research_features_hourly")
        assert result.returncode == 0, result.stdout + result.stderr
        oid, kind, viewer_can_select = connection.execute("""
            select c.oid, c.relkind, exists (
                select 1 from aclexplode(c.relacl) as acl
                where acl.grantee = 0 and acl.privilege_type = 'SELECT'
            )
            from pg_class as c where c.oid = to_regclass(%s)
        """, (qualified_name,)).fetchone()
        assert oid != original_oid and kind == "m" and viewer_can_select

        columns = connection.execute("""
            select attname, format_type(atttypid, atttypmod)
            from pg_attribute where attrelid = to_regclass(%s) and attnum > 0 and not attisdropped
            order by attnum
        """, (qualified_name,)).fetchall()
        names = [column for column, _ in columns]
        assert names[:14] == [
            "delivery_hour", "label_spread_usd_per_mwh", "label_real_time_usd_per_mwh",
            "label_day_ahead_usd_per_mwh", "day_ahead_at_cutoff_usd_per_mwh",
            *(f"rt_price_lag_{lag}_usd_per_mwh" for lag in range(1, 6)),
            *(f"rt_price_lag_{lag}_change_usd_per_mwh" for lag in range(1, 5)),
        ]
        group_starts = [
            "demand_lag_1_mwh", "net_generation_lag_1_mwh", "total_interchange_lag_1_mwh",
            "fuel_natural_gas_lag_1_mwh", "weather_temperature_lag_1_c",
            "temperature_forecast_day_ahead_c", "weather_temperature_lag_1_forecast_error_c",
            "demand_lag_1_forecast_error_mwh", "forecast_as_of",
        ]
        assert sorted(group_starts, key=names.index) == group_starts
        for pattern in ("fuel_natural_gas_lag_{}_mwh", "weather_temperature_lag_{}_c",
                        "weather_temperature_lag_{}_forecast_error_c"):
            start = names.index(pattern.format(1))
            assert names[start:start + 5] == [pattern.format(lag) for lag in range(1, 6)]
        metadata = [i for i, (column, data_type) in enumerate(columns[1:], start=1)
                    if data_type.startswith("timestamp") or column.endswith("_id") or column == "ptid"]
        assert metadata == list(range(metadata[0], len(columns)))

        result = run(command="run", select=name)
        assert result.returncode == 0, result.stdout + result.stderr
        assert connection.execute("select to_regclass(%s)::oid", (qualified_name,)).fetchone() == (oid,)

        result = run(command="run", select=name, full_refresh=True)
        assert result.returncode == 0, result.stdout + result.stderr
        assert connection.execute("select to_regclass(%s)::oid <> %s", (qualified_name, oid)).fetchone() == (True,)


def test_research_cutoffs_follow_new_york_calendar_across_fall_back(warehouse):
    dsn, source, target, run = warehouse
    hours = [
        datetime(2026, 11, 1, 5, tzinfo=timezone.utc),  # 01:00 EDT
        datetime(2026, 11, 1, 6, tzinfo=timezone.utc),  # 01:00 EST
        datetime(2026, 11, 2, 5, tzinfo=timezone.utc),  # 00:00 EST
    ]
    with psycopg.connect(dsn) as connection:
        connection.execute(sql.SQL("""
            insert into {} (delivery_hour, ptid, zone_name, source_timestamp,
                lbmp_usd_per_mwh, losses_usd_per_mwh, congestion_usd_per_mwh,
                observed_at, inserted_at, ingestion_run_id)
            select hour, 61761, 'N.Y.C.', to_char(hour at time zone 'America/New_York', 'MM/DD/YYYY HH24:MI'),
                40, 0, 0, hour - interval '1 day', hour - interval '1 day', 'dst-prices'
            from unnest(%s::timestamptz[]) as delivery(hour)
        """).format(sql.Identifier(source, nyiso.table_name("day_ahead"))), (hours,))

    result = run(select="+energy_research_features_hourly")
    assert result.returncode == 0, result.stdout + result.stderr
    with psycopg.connect(dsn) as connection:
        assert connection.execute(sql.SQL("""
            select delivery_hour, forecast_as_of, day_ahead_reference_at
            from {} where delivery_hour = any(%s) order by delivery_hour
        """).format(sql.Identifier(f"{target}_gold", "energy_research_features_hourly")),
            (hours,)).fetchall() == [
            (hours[0], hours[0] - timedelta(minutes=30), datetime(2026, 10, 31, 15, tzinfo=timezone.utc)),
            (hours[1], hours[1] - timedelta(minutes=30), datetime(2026, 10, 31, 15, tzinfo=timezone.utc)),
            (hours[2], hours[2] - timedelta(minutes=30), datetime(2026, 11, 1, 16, tzinfo=timezone.utc)),
        ]
