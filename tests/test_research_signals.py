"""Cutoff-safe engineered features, including gaps and invalid baselines."""

import re
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from math import isclose, sqrt

import pytest

from data_platform.dashboard.features import FEATURE_BY_NAME, FUELS, WEATHER
from data_platform.dashboard.research_signals import (
    SIGNAL_BY_NAME,
    SIGNALS,
    derive_signal,
    input_columns,
    signal_history,
    with_comparison_lag,
    with_observation_lag,
)

CUTOFF = datetime(2026, 12, 7, 12, 30, tzinfo=timezone.utc)


def snapshot(name, values, metadata=None):
    metadata = metadata or SIGNAL_BY_NAME[name]
    row = {"delivery_hour": CUTOFF + timedelta(minutes=30), "forecast_as_of": CUTOFF}
    for field, value in zip(metadata["inputs"], values):
        feature = FEATURE_BY_NAME[field]
        lag = re.search(r"lag_(\d+)", field)
        hour = CUTOFF.replace(minute=0) - timedelta(
            hours=int(lag.group(1)) if lag else 0
        )
        if feature["group"] == "Market":
            hour -= timedelta(hours=1)
        row.update(
            {
                field: Decimal(str(value)),
                feature["source_hour"]: hour,
                feature["available_at"]: CUTOFF - timedelta(minutes=5),
            }
        )
    return row


@pytest.mark.parametrize(
    "name,values,expected",
    [
        ("demand_change_pct", [110, 100], "10"),
        ("generation_change_gwh", [1000, 1500], "-0.5"),
        ("net_import_change_gwh", [-3000, -2000], "1"),
        ("gas_generation_change_gwh", [2000, 1000], "1"),
        ("wind_generation_change_gwh", [0, 1000], "-1"),
        ("solar_generation_change_gwh", [0, 0], "0"),
        ("demand_forecast_error_pct", [105, 5], "5"),
        ("demand_forecast_error_pct", [95, -5], "-5"),
        ("temperature_revision_c", [12, 10], "2"),
        ("price_change_usd_per_mwh", [-5, -10], "5"),
        ("price_change_usd_per_mwh", [0, 0], "0"),
    ],
)
def test_signal_formulas(name, values, expected):
    row = snapshot(name, values)
    result = derive_signal(row, SIGNAL_BY_NAME[name])
    assert result[name] == Decimal(expected)
    assert result["signal_reason"] is None
    assert result["source_age_hours"] >= 0
    assert result["signal_inputs"][0]["value"] == row[SIGNAL_BY_NAME[name]["inputs"][0]]
    assert name not in row  # Derivation must not mutate its source snapshot.


def test_registry_and_volatility():
    assert len(SIGNALS) == len(SIGNAL_BY_NAME)
    assert {s["group"] for s in SIGNALS} == {
        "Grid",
        "Fuel",
        "Weather",
        "Market",
        "Forecasts",
        "Forecast errors",
    }
    for metadata in SIGNALS:
        assert set(metadata["inputs"]) <= FEATURE_BY_NAME.keys()
        assert set(metadata["inputs"]) <= input_columns(metadata)
    name = "price_change_volatility_usd_per_mwh"
    result = derive_signal(snapshot(name, [100, 96, 93, 91, 90]), SIGNAL_BY_NAME[name])
    assert isclose(float(result[name]), sqrt(5 / 3))
    assert (
        derive_signal(snapshot(name, [5, 4, 3, 2, 1]), SIGNAL_BY_NAME[name])[name] == 0
    )


@pytest.mark.parametrize(
    "name,values",
    [
        ("demand_change_pct", [100, 0]),
        ("demand_change_pct", [100, -1]),
        ("demand_forecast_error_pct", [0, 0]),
        ("demand_forecast_error_pct", [1, 2]),
    ],
)
def test_nonpositive_denominators(name, values):
    result = derive_signal(snapshot(name, values), SIGNAL_BY_NAME[name])
    assert result[name] is None
    assert result["signal_reason"].startswith("Nonpositive")


def test_missing_gaps_and_future_information():
    name = "demand_change_pct"
    metadata = SIGNAL_BY_NAME[name]
    base = snapshot(name, [110, 100])
    for changes, reason in [
        ({"demand_lag_1_mwh": None}, "Missing inputs"),
        ({"demand_lag_1_mwh": Decimal("NaN")}, "Missing inputs"),
        ({"demand_lag_1_available_at": None}, "Missing source timestamps"),
        (
            {"demand_lag_1_available_at": CUTOFF + timedelta(seconds=1)},
            "Input unavailable at prediction cutoff",
        ),
        (
            {
                "demand_lag_2_hour_ending": base["demand_lag_2_hour_ending"]
                - timedelta(hours=1)
            },
            "Source hours are not consecutive",
        ),
    ]:
        result = derive_signal({**base, **changes}, metadata)
        assert result[name] is None
        assert result["signal_reason"] == reason
    output = signal_history([{**base, "demand_lag_1_mwh": None}, base], metadata)
    assert output["unavailable_reasons"] == {"Missing inputs": 1}
    assert output["rows"][1][name] == 10
    # Adjacent prediction rows may repeat the same observations; no cross-row differences.
    output = signal_history([base, base], metadata)
    assert [row[name] for row in output["rows"]] == [10, 10]


def test_source_age_uses_interval_end_and_forecast_update():
    name = "price_change_usd_per_mwh"
    row = snapshot(name, [10, 5])
    result = derive_signal(row, SIGNAL_BY_NAME[name])
    assert result["source_age_hours"] == Decimal("1.5")
    row["rt_price_lag_1_hour"] = CUTOFF.replace(minute=0)
    row["rt_price_lag_2_hour"] = CUTOFF.replace(minute=0) - timedelta(hours=1)
    assert (
        derive_signal(row, SIGNAL_BY_NAME[name])["signal_reason"]
        == "Source interval not completed at prediction cutoff"
    )
    name = "temperature_revision_c"
    row = snapshot(name, [12, 10])
    row["delivery_hour"] = CUTOFF + timedelta(minutes=30)
    result = derive_signal(row, SIGNAL_BY_NAME[name])
    assert (
        result[name] == 2
    )  # Target-hour forecasts are allowed to describe a future hour.
    assert isclose(float(result["source_age_hours"]), 5 / 60)


@pytest.mark.parametrize("lag", [2, 3, 4, 5])
@pytest.mark.parametrize(
    "name,expected",
    [
        ("demand_change_pct", Decimal("10")),
        ("generation_change_gwh", Decimal("0.01")),
        ("net_import_change_gwh", Decimal("-0.01")),
        ("gas_generation_change_gwh", Decimal("0.01")),
        ("wind_generation_change_gwh", Decimal("0.01")),
        ("solar_generation_change_gwh", Decimal("0.01")),
        ("price_change_usd_per_mwh", Decimal("10")),
    ],
)
def test_selected_comparison_lag(lag, name, expected):
    base = SIGNAL_BY_NAME[name]
    metadata = with_comparison_lag(base, lag)
    row = snapshot(name, [110, 100])
    older = FEATURE_BY_NAME[metadata["inputs"][1]]
    latest = FEATURE_BY_NAME[metadata["inputs"][0]]
    row[older["name"]] = Decimal("100")
    row[older["source_hour"]] = row[latest["source_hour"]] - timedelta(hours=lag - 1)
    row[older["available_at"]] = CUTOFF - timedelta(minutes=5)
    result = derive_signal(row, metadata)
    assert result[name] == expected
    assert result["signal_reason"] is None
    assert result["signal_inputs"][1]["name"] == older["name"]
    assert input_columns(metadata) >= {
        older["name"],
        older["source_hour"],
        older["available_at"],
    }
    assert base["inputs"][1] != older["name"] or lag == 2
    assert name not in row
    row[older["source_hour"]] -= timedelta(hours=1)
    assert derive_signal(row, metadata)[name] is None


def test_comparison_validation_and_fixed_features():
    for lag in (1, 6):
        with pytest.raises(ValueError):
            with_comparison_lag(SIGNAL_BY_NAME["demand_change_pct"], lag)
    for name in (
        "temperature_revision_c",
        "demand_forecast_error_pct",
        "price_change_volatility_usd_per_mwh",
    ):
        assert with_comparison_lag(SIGNAL_BY_NAME[name], 5) is SIGNAL_BY_NAME[name]


@pytest.mark.parametrize("metric,suffix", WEATHER.items())
@pytest.mark.parametrize("lag", [1, 2, 3, 4, 5])
def test_weather_forecast_errors_all_lags(metric, suffix, lag):
    unit = "pp" if suffix == "pct" else suffix
    name = f"weather_{metric}_forecast_error_{unit}"
    metadata = with_observation_lag(SIGNAL_BY_NAME[name], lag)
    row = snapshot(name, [12, -3], metadata)
    result = derive_signal(row, metadata)
    assert result[name] == -3  # Stored actual minus the matching historical forecast.
    assert result["signal_reason"] is None
    assert metadata["inputs"][1] == f"weather_{metric}_lag_{lag}_forecast_error_{unit}"
    assert result["source_age_hours"] == Decimal(str(lag - 0.5))
    row[FEATURE_BY_NAME[metadata["inputs"][0]]["available_at"]] = CUTOFF + timedelta(
        seconds=1
    )
    assert derive_signal(row, metadata)[name] is None
    assert (
        derive_signal(row, metadata)["signal_reason"]
        == "Input unavailable at prediction cutoff"
    )


@pytest.mark.parametrize("metric,suffix", WEATHER.items())
@pytest.mark.parametrize("lag", [2, 3, 4, 5])
def test_weather_changes_all_lags(metric, suffix, lag):
    name = f"weather_{metric}_change_{'pp' if suffix == 'pct' else suffix}"
    metadata = with_comparison_lag(SIGNAL_BY_NAME[name], lag)
    row = snapshot(name, [12, 10], metadata)
    assert derive_signal(row, metadata)[name] == 2
    row[FEATURE_BY_NAME[metadata["inputs"][1]]["source_hour"]] -= timedelta(hours=1)
    assert derive_signal(row, metadata)[name] is None


@pytest.mark.parametrize(
    "metadata", [s for s in SIGNALS if s["group"] == "Fuel"], ids=lambda s: s["name"]
)
def test_every_fuel_has_change_signal(metadata):
    assert derive_signal(snapshot(metadata["name"], [1500, 1000]), metadata)[
        metadata["name"]
    ] == Decimal("0.5")


@pytest.mark.parametrize("lag", [1, 2, 3, 4, 5])
def test_demand_forecast_errors_all_lags(lag):
    for name, expected in (
        ("demand_forecast_error_pct", 5),
        ("demand_forecast_error_gwh", Decimal("0.005")),
    ):
        metadata = with_observation_lag(SIGNAL_BY_NAME[name], lag)
        result = derive_signal(snapshot(name, [105, 5], metadata), metadata)
        assert result[name] == expected
        assert f"demand_lag_{lag}_forecast_error_mwh" in input_columns(metadata)


def test_forecast_and_benchmark_signals():
    name = "demand_revision_pct"
    metadata = SIGNAL_BY_NAME[name]
    row = snapshot(name, [110, 100])
    row["delivery_hour"] = CUTOFF + timedelta(minutes=30)
    assert derive_signal(row, metadata)[name] == 10
    row[metadata["inputs"][1]] = 0
    assert (
        derive_signal(row, metadata)["signal_reason"] == "Nonpositive reference demand"
    )
    name = "demand_forecast_vs_previous_day_pct"
    metadata = SIGNAL_BY_NAME[name]
    row = snapshot(name, [110, 100])
    row["delivery_hour"] = CUTOFF + timedelta(minutes=30)
    row["demand_hour_ending"] = row["delivery_hour"] - timedelta(hours=23)
    assert derive_signal(row, metadata)[name] == 10
    row["demand_hour_ending"] -= timedelta(hours=1)
    assert (
        derive_signal(row, metadata)["signal_reason"]
        == "Previous-day demand does not match target interval"
    )
    name = "recent_price_vs_day_ahead_usd_per_mwh"
    row = snapshot(name, [-5, 10])
    row["delivery_hour"] = CUTOFF + timedelta(minutes=30)
    result = derive_signal(row, SIGNAL_BY_NAME[name])
    assert result[name] == -15
    assert result["source_age_hours"] == Decimal("1.5")


def test_all_data_families_have_engineered_inputs():
    covered = set()
    for signal in SIGNALS:
        for lag in signal["comparison_lags"] or [2]:
            for observation in signal["observation_lags"] or [1]:
                covered.update(
                    with_observation_lag(with_comparison_lag(signal, lag), observation)[
                        "inputs"
                    ]
                )
    # Stored price-change and forecast-revision columns duplicate differences
    # recomputed from their covered source inputs.
    raw = {
        name
        for name in FEATURE_BY_NAME
        if not re.match(r"rt_price_lag_\d_change_", name)
        and name
        not in {"temperature_forecast_revision_c", "demand_forecast_revision_mwh"}
    }
    assert covered == raw
    assert len([s for s in SIGNALS if s["group"] == "Fuel"]) == len(FUELS)
    with pytest.raises(ValueError):
        with_observation_lag(SIGNAL_BY_NAME["demand_forecast_error_pct"], 6)
