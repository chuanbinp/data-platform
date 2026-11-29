"""Public API boundaries and real PostgreSQL viewer permissions."""

import json
import os
import secrets
from datetime import datetime, timezone
from decimal import Decimal
from uuid import uuid4

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict

pytest.importorskip("fastapi")
pytest.importorskip("psycopg_pool")
from fastapi.testclient import TestClient

from data_platform.dashboard import relation_source
from data_platform.dashboard.app import app, encode
from data_platform.dashboard.provision import provision


@pytest.mark.parametrize("name", [
    "eia930_region_hourly_vintages", "eia930_fuel_type_hourly_vintages",
    "electricity_metrics_hourly_vintages", "generation_by_fuel_hourly_vintages",
    "electricity_demand_hourly_history", "electricity_demand_forecast_hourly_history",
    "electricity_net_generation_hourly_history", "electricity_total_interchange_hourly_history",
    "generation_by_fuel_hourly_history",
])
def test_electricity_relation_source(name):
    assert relation_source(name) == "eia930"


@pytest.mark.parametrize("name", [
    "nyiso_day_ahead_hourly_vintages", "nyiso_real_time_hourly_vintages",
    "nyiso_price_hourly_history",
])
def test_nyiso_relation_source(name):
    assert relation_source(name) == "nyiso"


@pytest.mark.parametrize("name", [
    "nws_locations", "nws_observation_vintages", "nws_forecast_hourly_vintages",
    "weather_observation_vintages", "weather_forecast_hourly_vintages",
    "weather_observation_history", "weather_forecast_hourly_history",
])
def test_weather_relation_source(name):
    assert relation_source(name) == "nws"


@pytest.mark.parametrize("name", ["readings", "typed", "weathered_data", "electricity"])
def test_unrecognized_relation_source(name):
    assert relation_source(name) == "other"


def test_exact_values_and_utc():
    value = {
        "number": Decimal("123456789.123456789123456789"),
        "bigint": 2**63 - 1,
        "null": None,
        "empty": "",
        "time": datetime(2026, 11, 24, tzinfo=timezone.utc),
        "array": [Decimal("0.1")],
    }
    assert encode(value) == {
        "number": "123456789.123456789123456789",
        "bigint": "9223372036854775807",
        "null": None,
        "empty": "",
        "time": "2026-11-24T00:00:00Z",
        "array": ["0.1"],
    }


@pytest.fixture
def explorer(monkeypatch):
    dsn = os.getenv("TEST_DATABASE_URL")
    if not dsn:
        pytest.skip("Set TEST_DATABASE_URL for viewer integration tests")
    suffix = uuid4().hex
    namespaces = [f"test_{layer}_{suffix}" for layer in ("bronze", "silver", "gold")]
    outsider = f"test_private_{suffix}"
    user, password = f"test_viewer_{suffix}", secrets.token_urlsafe(20)
    options = conninfo_to_dict(dsn)
    for key, value in {
        "POSTGRES_HOST": options.get("host", "127.0.0.1"),
        "POSTGRES_PORT": options.get("port", "5432"),
        "POSTGRES_DB": options["dbname"],
        "VIEWER_USER": user,
        "VIEWER_PASSWORD": password,
    }.items():
        monkeypatch.setenv(key, value)
    for layer, namespace in zip(("BRONZE", "SILVER", "GOLD"), namespaces):
        monkeypatch.setenv(f"DBT_{layer}_SCHEMA", namespace)
    try:
        with psycopg.connect(dsn) as admin:
            provision(admin, user, password, namespaces)
            admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(outsider)))
            admin.execute(
                sql.SQL("CREATE TABLE {} (secret text)").format(
                    sql.Identifier(outsider, "hidden")
                )
            )
            # Created after provisioning: verifies default grants, including views.
            admin.execute(
                sql.SQL("""
                CREATE TABLE {} (id integer PRIMARY KEY, period text, respondent text,
                                 value numeric, note text, observed_at timestamptz)
            """).format(sql.Identifier(namespaces[0], "readings"))
            )
            admin.execute(
                sql.SQL("""
                INSERT INTO {} SELECT i, '2026-11-24T00', 'NYIS',
                    10.123456789123456789, CASE WHEN i=1 THEN NULL WHEN i=2 THEN ''
                    ELSE '<script>alert(1)</script>' END, '2026-11-24T01:00:00Z'
                FROM generate_series(1, 205) i
            """).format(sql.Identifier(namespaces[0], "readings"))
            )
            admin.execute(
                sql.SQL(
                    "CREATE VIEW {} AS SELECT *, (period || ':00:00Z')::timestamptz AS typed_period FROM {}"
                ).format(
                    sql.Identifier(namespaces[1], "typed"),
                    sql.Identifier(namespaces[0], "readings"),
                )
            )
        with TestClient(app) as client:
            yield client, namespaces, user, password, options, outsider
    finally:
        with psycopg.connect(dsn) as admin:
            for namespace in [*namespaces, outsider]:
                admin.execute(
                    sql.SQL("DROP SCHEMA IF EXISTS {} CASCADE").format(
                        sql.Identifier(namespace)
                    )
                )
            admin.execute(sql.SQL("DROP OWNED BY {}").format(sql.Identifier(user)))
            admin.execute(
                sql.SQL("DROP ROLE IF EXISTS {}").format(sql.Identifier(user))
            )


@pytest.mark.integration
def test_rows_refresh_after_a_view_changes_column_order(explorer):
    client, namespaces, *_ = explorer
    view = sql.Identifier(namespaces[2], "research")
    endpoint = f"/api/relations/{namespaces[2]}/research/rows?sort=feature"
    with psycopg.connect(os.environ["TEST_DATABASE_URL"], autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE VIEW {} AS SELECT 1 AS feature, 'label' AS outcome").format(view))
        with app.state.pool.connection() as connection:
            connection.prepare_threshold = 0

        first = client.get(endpoint)
        assert first.status_code == 200
        assert list(first.json()["rows"][0]) == ["feature", "outcome"]

        with admin.transaction():
            admin.execute(sql.SQL("DROP VIEW {}").format(view))
            admin.execute(sql.SQL("CREATE VIEW {} AS SELECT 'label' AS outcome, 1 AS feature").format(view))

        refreshed = client.get(endpoint)
        assert refreshed.status_code == 200
        assert list(refreshed.json()["rows"][0]) == ["outcome", "feature"]


@pytest.mark.integration
def test_browsing_pagination_filters_and_precision(explorer):
    client, namespaces, *_ = explorer
    response = client.get("/api/relations")
    assert response.status_code == 200
    assert {(r["schema"], r["name"]) for r in response.json()["relations"]} == {
        (namespaces[0], "readings"),
        (namespaces[1], "typed"),
    }
    assert response.json()["sources"] == [
        {"id": "research", "label": "Research-ready"},
        {"id": "eia930", "label": "Electricity (EIA930)"},
        {"id": "nws", "label": "Weather (NWS)"},
        {"id": "nyiso", "label": "Power prices (NYISO)"},
        {"id": "other", "label": "Other"},
    ]
    assert all(r["source"] == "other" for r in response.json()["relations"])
    base = f"/api/relations/{namespaces[0]}/readings"
    columns = client.get(f"{base}/columns").json()["columns"]
    assert {c["name"] for c in columns} == {
        "id",
        "period",
        "respondent",
        "value",
        "note",
        "observed_at",
    }
    first = client.get(f"{base}/rows", params={"sort": "id", "direction": "asc"}).json()
    assert len(first["rows"]) == 100 and first["has_more"]
    assert first["rows"][0]["note"] is None and first["rows"][1]["note"] == ""
    assert first["rows"][0]["value"] == "10.123456789123456789"
    assert first["rows"][0]["observed_at"].endswith("Z")
    second = client.get(
        f"{base}/rows", params={"sort": "id", "direction": "asc", "page": 2}
    ).json()
    assert second["rows"][0]["id"] == 101
    third = client.get(
        f"{base}/rows", params={"sort": "id", "direction": "asc", "page": 3}
    ).json()
    assert len(third["rows"]) == 5 and not third["has_more"]
    assert client.get("/api/health").status_code == 200


@pytest.mark.integration
def test_source_discovery_across_configured_schemas(explorer):
    client, namespaces, *_ = explorer
    relations = (
        (("eia930_region_hourly_vintages", "eia930"), ("nws_locations", "nws")),
        (("electricity_metrics_hourly_vintages", "eia930"), ("weather_observation_vintages", "nws")),
        (
            ("generation_by_fuel_hourly_history", "eia930"),
            ("weather_forecast_hourly_history", "nws"),
            ("energy_research_features_hourly", "research"),
        ),
    )
    expected = {}
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        for index, (schema, entries) in enumerate(zip(namespaces, relations)):
            for name, source in entries:
                statement = (
                    "CREATE TABLE {} (value integer)" if index == 0
                    else "CREATE VIEW {} AS SELECT 1 AS value"
                )
                admin.execute(sql.SQL(statement).format(sql.Identifier(schema, name)))
                expected[schema, name] = (source, "table" if index == 0 else "view")
    found = {
        (row["schema"], row["name"]): (row["source"], row["kind"])
        for row in client.get("/api/relations").json()["relations"]
    }
    assert expected.items() <= found.items()
    assert found[namespaces[0], "readings"] == ("other", "table")


@pytest.mark.integration
def test_api_rejects_identifiers_injection_and_writes(explorer):
    client, namespaces, *_, outsider = explorer
    base = f"/api/relations/{namespaces[0]}/readings/rows"
    for params in (
        {"sort": "id; DROP TABLE readings"},
        {"match_column": "secret", "match_value": json.dumps("x")},
        {"direction": "desc; select 1"},
        {"page_size": 101},
        {"page": 0},
        {"page": 102, "page_size": 100},
    ):
        assert client.get(base, params=params).status_code == 422
    injection = "' OR 1=1; DROP TABLE readings; --"
    assert (
        client.get(
            base,
            params={"match_column": "respondent", "match_value": json.dumps(injection)},
        ).json()["rows"]
        == []
    )
    for namespace in (outsider, "pg_catalog", "information_schema", "public"):
        assert client.get(f"/api/relations/{namespace}/hidden/rows").status_code == 404
    assert (
        client.get(f"/api/relations/{namespaces[0]}/missing/columns").status_code == 404
    )
    assert client.post(base, json={"sql": "DROP TABLE readings"}).status_code == 405
    assert client.get("/docs").status_code == 404
    response = client.get("/")
    assert response.status_code == 200
    assert "script-src 'self'" in response.headers["content-security-policy"]
    assert client.get(base).headers["cache-control"] == "no-store"


@pytest.mark.integration
def test_default_observation_sort(explorer):
    client, namespaces, *_ = explorer
    base = f"/api/relations/{namespaces[0]}/readings/rows"
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        admin.execute(
            sql.SQL(
                "UPDATE {} SET observed_at = observed_at + id * INTERVAL '1 minute'"
            ).format(sql.Identifier(namespaces[0], "readings"))
        )
        admin.execute(
            sql.SQL(
                "CREATE VIEW {} AS SELECT id, observed_at AS last_observed_at FROM {}"
            ).format(
                sql.Identifier(namespaces[2], "latest"),
                sql.Identifier(namespaces[0], "readings"),
            )
        )
    default = client.get(base).json()
    assert default["rows"][0]["id"] == 205
    assert default["sort"] == {
        "column": "observed_at",
        "columns": ["observed_at"],
        "direction": "desc",
        "default": True,
    }
    assert client.get(base, params={"direction": "asc"}).json()["rows"][0]["id"] == 205
    ascending = client.get(
        base, params={"sort": "observed_at", "direction": "asc"}
    ).json()
    assert ascending["rows"][0]["id"] == 1
    assert ascending["sort"]["default"] is False
    assert (
        client.get(base, params={"sort": "observed_at", "direction": "desc"}).json()[
            "rows"
        ][0]["id"]
        == 205
    )
    latest = client.get(f"/api/relations/{namespaces[2]}/latest/rows").json()
    assert latest["sort"]["column"] == "last_observed_at"
    assert latest["rows"][0]["id"] == 205


@pytest.mark.integration
def test_layer_sort_defaults_and_manual_override(explorer):
    client, namespaces, *_ = explorer
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        raw = sql.Identifier(namespaces[0], "sort_examples")
        admin.execute(sql.SQL("""
            CREATE TABLE {} (id integer, period timestamptz, observed_at timestamptz);
        """).format(raw))
        admin.execute(sql.SQL("""
            INSERT INTO {} VALUES
                (1, '2026-11-25T00:00:00Z', '2026-11-25T01:00:00Z'),
                (2, '2026-11-24T00:00:00Z', '2026-11-26T03:00:00Z'),
                (3, '2026-11-25T00:00:00Z', '2026-11-25T02:00:00Z'),
                (4, NULL, NULL)
        """).format(raw))
        for namespace in namespaces[1:]:
            admin.execute(sql.SQL("""
                CREATE VIEW {} AS SELECT *, observed_at AS known_from FROM {}
            """).format(sql.Identifier(namespace, "sort_examples"), raw))

    for namespace, columns, expected in zip(namespaces, (
        ["observed_at"], ["period", "observed_at"], ["period", "known_from"],
    ), ([2, 3, 1, 4], [3, 1, 2, 4], [3, 1, 2, 4])):
        url = f"/api/relations/{namespace}/sort_examples/rows"
        response = client.get(url).json()
        assert [row["id"] for row in response["rows"]] == expected
        assert response["sort"] == {
            "column": columns[0], "columns": columns,
            "direction": "desc", "default": True,
        }
        # Pagination keeps both revisions in order, with no implicit date filter.
        pages = [client.get(url, params={"page_size": 1, "page": page}).json()
                 for page in (1, 2)]
        assert [result["rows"][0]["id"] for result in pages] == expected[:2]
        manual = client.get(url, params={"sort": "id", "direction": "asc"}).json()
        assert [row["id"] for row in manual["rows"]] == [1, 2, 3, 4]
        assert manual["sort"] == {
            "column": "id", "columns": ["id"], "direction": "asc", "default": False,
        }


@pytest.mark.integration
def test_header_value_lookup_and_exact_filters(explorer):
    client, namespaces, *_ = explorer
    base = f"/api/relations/{namespaces[0]}/readings"
    # A unique value on a later page must still be offered in the header.
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        admin.execute(
            sql.SQL("UPDATE {} SET respondent='LATE_PAGE' WHERE id=205").format(
                sql.Identifier(namespaces[0], "readings")
            )
        )
        admin.execute(
            sql.SQL("UPDATE {} SET note='null' WHERE id=3").format(
                sql.Identifier(namespaces[0], "readings")
            )
        )
    options = client.get(f"{base}/values", params={"column": "respondent"}).json()
    assert options["values"] == ["LATE_PAGE", "NYIS"] and not options["has_more"]
    assert client.get(
        f"{base}/values", params={"column": "respondent", "search": "late"}
    ).json()["values"] == ["LATE_PAGE"]
    options = client.get(f"{base}/values", params={"column": "id"}).json()
    assert len(options["values"]) == 100 and options["has_more"]
    assert (
        "205"
        in client.get(
            f"{base}/values", params={"column": "id", "search": "205"}
        ).json()["values"]
    )
    options = client.get(f"{base}/values", params={"column": "note"}).json()["values"]
    assert None in options and "" in options and "null" in options
    for value, expected in ((None, 1), ("", 2), ("null", 3)):
        data = client.get(
            f"{base}/rows",
            params={"match_column": "note", "match_value": json.dumps(value)},
        ).json()
        assert [row["id"] for row in data["rows"]] == [expected]
    exact = [
        ("match_column", "respondent"),
        ("match_value", json.dumps("NYIS")),
        ("match_column", "id"),
        ("match_value", json.dumps("20")),
    ]
    assert [
        r["id"] for r in client.get(f"{base}/rows", params=exact).json()["rows"]
    ] == [20]
    # Multiple values in one column use OR; another column still uses AND.
    multiple = [*exact, ("match_column", "id"), ("match_value", json.dumps("21"))]
    assert {
        r["id"] for r in client.get(f"{base}/rows", params=multiple).json()["rows"]
    } == {20, 21}
    narrowed = [
        *multiple,
        ("match_column", "note"),
        ("match_value", json.dumps("does not exist")),
    ]
    assert client.get(f"{base}/rows", params=narrowed).json()["rows"] == []
    # NULL and an empty string can be selected together, without matching literal 'null'.
    nullable = [
        ("match_column", "note"),
        ("match_value", "null"),
        ("match_column", "note"),
        ("match_value", json.dumps("")),
    ]
    assert {
        r["id"] for r in client.get(f"{base}/rows", params=nullable).json()["rows"]
    } == {1, 2}
    # With no selections the column is unrestricted again.
    assert len(client.get(f"{base}/rows").json()["rows"]) == 100
    for invalid in (
        {"match_column": "note"},
        {"match_value": '"x"'},
        {"match_column": "secret", "match_value": '"x"'},
        {"match_column": "note", "match_value": "not-json"},
        {"match_column": "note", "match_value": "42"},
        {"match_column": "note", "match_value": '"' + "x" * 10_001 + '"'},
    ):
        assert client.get(f"{base}/rows", params=invalid).status_code == 422
    injection = "' OR 1=1 --"
    assert (
        client.get(
            f"{base}/rows",
            params={"match_column": "note", "match_value": json.dumps(injection)},
        ).json()["rows"]
        == []
    )
    assert (
        client.get(
            f"{base}/values", params={"column": "id; DROP TABLE readings"}
        ).status_code
        == 422
    )
    assert (
        client.get(
            "/api/relations/pg_catalog/pg_class/values", params={"column": "relname"}
        ).status_code
        == 404
    )


@pytest.mark.integration
def test_database_permissions_survive_view_recreation(explorer):
    client, namespaces, user, password, options, outsider = explorer
    viewer_options = {**options, "user": user, "password": password}
    with psycopg.connect(**viewer_options, autocommit=True) as viewer:
        assert (
            viewer.execute("SHOW default_transaction_read_only").fetchone()[0] == "on"
        )
        assert viewer.execute("SHOW statement_timeout").fetchone()[0] == "5s"
        # Turn off the default as an attacker might: ACLs must still reject writes.
        viewer.execute("SET default_transaction_read_only = off")
        for statement in (
            sql.SQL("INSERT INTO {} (id) VALUES (999)").format(
                sql.Identifier(namespaces[0], "readings")
            ),
            sql.SQL("UPDATE {} SET value=0").format(
                sql.Identifier(namespaces[0], "readings")
            ),
            sql.SQL("DELETE FROM {}").format(sql.Identifier(namespaces[0], "readings")),
            sql.SQL("DROP TABLE {}").format(sql.Identifier(namespaces[0], "readings")),
            sql.SQL("CREATE TABLE {} (id int)").format(
                sql.Identifier(namespaces[0], "forbidden")
            ),
            sql.SQL("SELECT * FROM {}").format(sql.Identifier(outsider, "hidden")),
        ):
            with pytest.raises(psycopg.errors.InsufficientPrivilege):
                viewer.execute(statement)
        assert (
            viewer.execute(
                "SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname=current_user"
            ).fetchone()
            == (False,) * 4
        )
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        provision(admin, user, password, namespaces)  # idempotent, existing volume
        admin.execute(
            sql.SQL("DROP VIEW {}").format(sql.Identifier(namespaces[1], "typed"))
        )
        admin.execute(
            sql.SQL("CREATE VIEW {} AS SELECT * FROM {}").format(
                sql.Identifier(namespaces[1], "typed"),
                sql.Identifier(namespaces[0], "readings"),
            )
        )
    assert client.get(f"/api/relations/{namespaces[1]}/typed/rows").status_code == 200
    # The same cluster also hosts Airflow, whose private tables must be unreadable.
    with psycopg.connect(os.environ["TEST_DATABASE_URL"], autocommit=True) as admin:
        exists = admin.execute(
            "SELECT 1 FROM pg_database WHERE datname='airflow'"
        ).fetchone()
    if exists:
        with psycopg.connect(**{**viewer_options, "dbname": "airflow"}) as viewer:
            assert not viewer.execute("""
                SELECT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
                WHERE n.nspname='public' AND c.relkind='r' AND has_table_privilege(c.oid,'SELECT'))
            """).fetchone()[0]


@pytest.mark.integration
def test_refresh_discovers_relations_and_returns_sanitized_errors(
    explorer, monkeypatch
):
    client, namespaces, *_ = explorer
    with psycopg.connect(os.environ["TEST_DATABASE_URL"]) as admin:
        admin.execute(
            sql.SQL("CREATE TABLE {} (value int)").format(
                sql.Identifier(namespaces[2], "new_data")
            )
        )
    assert any(
        r["name"] == "new_data"
        for r in client.get("/api/relations").json()["relations"]
    )
    assert (
        client.get(f"/api/relations/{namespaces[2]}/new_data/rows").json()["rows"] == []
    )

    def unavailable(*args, **kwargs):
        raise psycopg.OperationalError("internal error with secret-password and SQL")

    monkeypatch.setattr(app.state.pool, "connection", unavailable)
    response = client.get("/api/relations")
    assert response.status_code == 503
    assert "secret-password" not in response.text and "SQL" not in response.text
