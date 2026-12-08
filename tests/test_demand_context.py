"""Exact-hour demand comparisons for overview cards."""

from datetime import datetime, timedelta, timezone
from decimal import Decimal
from types import SimpleNamespace

from data_platform.dashboard import analytics


def test_demand_context_matches_hours_units_and_previous_day(monkeypatch):
    now = datetime(2026, 12, 8, 15, tzinfo=timezone.utc)
    rows = []

    def add(code, offset, value, unit="MWh"):
        rows.append(
            dict(
                respondent=code,
                period=now - timedelta(hours=offset),
                value=Decimal(value) if value is not None else None,
                value_units=unit,
            )
        )

    add("US48", 26, "500000")
    add("NYIS", 26, "15000")
    add("US48", 25, "400000")
    add("US48", 2, "600000")
    add("NYIS", 2, "24", "GWh")
    add("US48", 1, "500000")  # Newer national hour has no NYISO partner.
    add("NYIS", 1, None)

    def read(connection, table, fields, where, params):
        assert table == "electricity_demand_hourly_history"
        assert "known_until IS NULL" in where
        assert params[0] == ["US48", "NYIS"]
        assert params[1] == now - timedelta(hours=72)
        assert params[2] == now
        return rows

    monkeypatch.setattr(analytics, "read", read)
    data = analytics.demand_context(
        None, SimpleNamespace(start=now - timedelta(hours=4), end=now, now=now)
    )
    assert data["latest"]["US48"]["value"] == Decimal(500)
    assert data["latest"]["US48"]["change_pct"] == Decimal(25)
    assert data["latest"]["NYIS"]["change_pct"] == Decimal(60)
    assert data["latest"]["share"] == dict(
        period=now - timedelta(hours=2), value=Decimal(4), change_pp=Decimal(1)
    )
    assert len(data["trend"]) == 24
    assert data["history"] == data["trend"]  # Previous frontend response key.
    assert [row["share"] for row in data["trend"][-4:]] == [
        None,
        None,
        Decimal(4),
        None,
    ]
    assert data["trend"][-1]["NYIS"] is None
    # Tile trends remain recent even when the main charts select an older window.
    older = analytics.demand_context(
        None,
        SimpleNamespace(
            start=now - timedelta(days=90), end=now - timedelta(days=60), now=now
        ),
    )
    assert older == data


def test_demand_context_does_not_invent_ratios_or_changes(monkeypatch):
    now = datetime(2026, 12, 8, 15, tzinfo=timezone.utc)
    rows = [
        dict(
            respondent=code,
            period=now - timedelta(hours=offset),
            value=Decimal(value),
            value_units=unit,
        )
        for code, offset, value, unit in [
            ("US48", 1, "0", "MWh"),
            ("NYIS", 1, "20000", "MWh"),
            ("US48", 2, "500000", "unknown"),
            ("NYIS", 2, "15000", "MWh"),
        ]
    ]
    monkeypatch.setattr(analytics, "read", lambda *args: rows)
    data = analytics.demand_context(
        None, SimpleNamespace(start=now - timedelta(hours=3), end=now, now=now)
    )
    assert data["latest"]["share"]["value"] is None
    assert data["latest"]["share"]["change_pp"] is None
    assert data["latest"]["NYIS"]["change_pct"] is None
    assert all(row["share"] is None for row in data["trend"])


def test_grid_national_demand_does_not_follow_interchange_or_map_hour(monkeypatch):
    now = datetime(2026, 12, 8, 15, tzinfo=timezone.utc)

    def read(connection, table, fields, where, params):
        return [
            dict(
                period=now - timedelta(hours=1),
                respondent="US48",
                value=Decimal("500000")
                if table == "electricity_demand_hourly_history"
                else Decimal("-900"),
                value_units="MWh",
                known_from=now,
            ),
            dict(
                period=now - timedelta(hours=1),
                respondent="NY",
                value=Decimal("5000"),
                value_units="MWh",
                known_from=now,
            ),
        ]

    monkeypatch.setattr(analytics, "read", read)
    window = SimpleNamespace(now=now)
    demand = analytics.grid_overview(None, window, metric="demand", hours_ago=5)
    interchange = analytics.grid_overview(
        None, window, metric="interchange", hours_ago=5
    )
    assert demand["period"] == now - timedelta(hours=6)
    assert demand["national_demand"]["period"] == now - timedelta(hours=1)
    assert demand["national_demand"]["value"] == Decimal("500000")
    assert interchange["national_demand"] == demand["national_demand"]
    assert interchange["latest"]["US48"]["value"] == Decimal("-900")
