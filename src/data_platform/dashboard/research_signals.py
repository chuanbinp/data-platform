"""Curated changes and surprises calculated within one cutoff-time snapshot."""

import re
from collections import Counter
from datetime import timedelta
from decimal import Decimal, localcontext

from data_platform.dashboard.features import FEATURE_BY_NAME, FUELS, UNITS, WEATHER


def signal(name, label, group, unit, operation, inputs, definition):
    return dict(
        name=name,
        label=label,
        group=group,
        unit=unit,
        operation=operation,
        inputs=inputs,
        definition=definition,
        source_hour="signal_source_hour",
        available_at="signal_available_at",
    )


SIGNALS = [
    signal(
        "demand_change_pct",
        "Demand change",
        "Grid",
        "%",
        "percent_change",
        ["demand_lag_1_mwh", "demand_lag_2_mwh"],
        "100 × (latest demand − previous demand) / previous demand. Source hours must be consecutive.",
    ),
    signal(
        "generation_change_gwh",
        "Generation change",
        "Grid",
        "GWh",
        "change",
        ["net_generation_lag_1_mwh", "net_generation_lag_2_mwh"],
        "Latest minus previous generation, in GWh, for consecutive source hours.",
    ),
    signal(
        "net_import_change_gwh",
        "Net-import change",
        "Grid",
        "GWh",
        "imports_change",
        ["total_interchange_lag_1_mwh", "total_interchange_lag_2_mwh"],
        "Previous minus latest interchange, in GWh. Positive means net imports increased; source hours must be consecutive.",
    ),
    *[
        signal(
            f"{name}_generation_change_gwh",
            f"{label.capitalize()} generation change",
            "Fuel",
            "GWh",
            "change",
            [f"fuel_{fuel}_lag_1_mwh", f"fuel_{fuel}_lag_2_mwh"],
            f"Latest minus previous {label} generation, in GWh, for consecutive source hours.",
        )
        for name, label, fuel in (
            ("gas", "gas", "natural_gas"),
            ("wind", "wind", "wind"),
            ("solar", "solar", "solar"),
        )
    ],
    signal(
        "demand_forecast_error_pct",
        "Recent demand forecast miss",
        "Forecast errors",
        "%",
        "forecast_error",
        ["demand_lag_1_mwh", "demand_lag_1_forecast_error_mwh"],
        "100 × (actual − forecast) / forecast for the most recent eligible demand hour. The historical forecast is reconstructed as actual minus stored error.",
    ),
    signal(
        "temperature_revision_c",
        "Temperature forecast revision",
        "Forecasts",
        "°C",
        "revision",
        ["temperature_forecast_c", "temperature_forecast_day_ahead_c"],
        "Cutoff temperature forecast minus day-ahead reference forecast for the same target delivery hour.",
    ),
    signal(
        "price_change_usd_per_mwh",
        "Recent price change",
        "Market",
        "$/MWh",
        "price_change",
        ["rt_price_lag_1_usd_per_mwh", "rt_price_lag_2_usd_per_mwh"],
        "Latest minus previous real-time price for consecutive completed source hours. Percentage returns are avoided because prices can be zero or negative.",
    ),
    signal(
        "price_change_volatility_usd_per_mwh",
        "Recent price-change volatility",
        "Market",
        "$/MWh",
        "volatility",
        [f"rt_price_lag_{lag}_usd_per_mwh" for lag in range(1, 6)],
        "Sample standard deviation of four hourly price changes across five consecutive completed source hours; no annualization.",
    ),
]
# Each family is represented by changes or forecast surprises, rather than a
# second menu of raw levels. Selectors expose all five stored source lags.
SIGNALS.extend(
    signal(
        f"{fuel}_generation_change_gwh",
        f"{fuel.replace('_', ' ').capitalize()} generation change",
        "Fuel",
        "GWh",
        "change",
        [f"fuel_{fuel}_lag_1_mwh", f"fuel_{fuel}_lag_2_mwh"],
        "Latest minus older generation, in GWh; source timestamps must match the selected comparison.",
    )
    for fuel in FUELS.values()
    if fuel not in ("natural_gas", "wind", "solar")
)
for metric, suffix in WEATHER.items():
    label = metric.replace("_", " ").capitalize()
    unit = "pp" if suffix == "pct" else UNITS[suffix]
    SIGNALS.append(
        signal(
            f"weather_{metric}_change_{'pp' if suffix == 'pct' else suffix}",
            f"{label} change",
            "Weather",
            unit,
            "difference",
            [f"weather_{metric}_lag_1_{suffix}", f"weather_{metric}_lag_2_{suffix}"],
            f"Latest minus older observed {label.lower()}; source timestamps must match the selected comparison.",
        )
    )
    error_suffix = "pp" if suffix == "pct" else suffix
    SIGNALS.append(
        signal(
            f"weather_{metric}_forecast_error_{error_suffix}",
            f"{label} actual − forecast",
            "Forecast errors",
            unit,
            "error",
            [
                f"weather_{metric}_lag_1_{suffix}",
                f"weather_{metric}_lag_1_forecast_error_{error_suffix}",
            ],
            f"Observed minus forecast {label.lower()} for the selected completed source hour. The forecast was available 30 minutes before that hour; both inputs must be known by the current prediction cutoff.",
        )
    )
SIGNALS.extend(
    [
        signal(
            "demand_forecast_error_gwh",
            "Demand actual − forecast",
            "Forecast errors",
            "GWh",
            "energy_error",
            ["demand_lag_1_mwh", "demand_lag_1_forecast_error_mwh"],
            "Actual minus forecast demand for the selected completed source hour, converted to GWh. Both inputs must be known by the current prediction cutoff.",
        ),
        signal(
            "demand_revision_pct",
            "Demand forecast revision",
            "Forecasts",
            "%",
            "revision_pct",
            ["demand_forecast_at_cutoff_mwh", "demand_forecast_day_ahead_mwh"],
            "100 × (cutoff forecast − day-ahead reference forecast) / day-ahead reference forecast for the same delivery hour. The reference forecast must be positive.",
        ),
        signal(
            "demand_forecast_vs_previous_day_pct",
            "Expected demand vs previous day",
            "Forecasts",
            "%",
            "daily_forecast_change_pct",
            ["demand_forecast_at_cutoff_mwh", "demand_lag_24h_mwh"],
            "100 × (target-hour demand forecast − actual demand 24 elapsed hours earlier) / earlier actual demand. Compares the same UTC delivery interval one day apart; the earlier actual must be positive.",
        ),
        signal(
            "recent_price_vs_day_ahead_usd_per_mwh",
            "Recent RT vs target day-ahead",
            "Market",
            "$/MWh",
            "benchmark_gap",
            ["rt_price_lag_1_usd_per_mwh", "day_ahead_at_cutoff_usd_per_mwh"],
            "Most recent completed-hour real-time price minus the target hour’s day-ahead price available at cutoff. These describe different delivery hours; this is a benchmark gap, not a realized spread.",
        ),
    ]
)
COMPARISON_OPERATIONS = {
    "percent_change",
    "change",
    "imports_change",
    "price_change",
    "difference",
}
ERROR_OPERATIONS = {"forecast_error", "error", "energy_error"}
REVISION_OPERATIONS = {"revision", "revision_pct"}
for item in SIGNALS:
    item["comparison_lags"] = (
        [2, 3, 4, 5] if item["operation"] in COMPARISON_OPERATIONS else []
    )
    item["observation_lags"] = (
        [1, 2, 3, 4, 5] if item["operation"] in ERROR_OPERATIONS else []
    )
SIGNAL_BY_NAME = {item["name"]: item for item in SIGNALS}


def with_comparison_lag(metadata, lag):
    """Compare the latest eligible observation with the chosen older source lag."""
    if not metadata["comparison_lags"]:
        return metadata
    if lag not in metadata["comparison_lags"]:
        raise ValueError("Comparison lag must be 2, 3, 4 or 5")
    hours = lag - 1
    inputs = [
        metadata["inputs"][0],
        re.sub(r"_lag_2_", f"_lag_{lag}_", metadata["inputs"][1]),
    ]
    operation = metadata["operation"]
    if operation == "percent_change":
        formula = f"100 × (demand lag 1 − lag {lag}) / lag {lag}. The baseline must be positive."
    elif operation == "imports_change":
        formula = f"(Interchange lag {lag} − lag 1) / 1000, in GWh. Positive means net imports increased."
    elif operation == "price_change":
        formula = f"Real-time price lag 1 minus lag {lag}, in $/MWh."
    elif operation == "difference":
        formula = f"{metadata['label'].removesuffix(' change')} lag 1 minus lag {lag}, in {metadata['unit']}."
    else:
        formula = f"(Generation lag 1 − lag {lag}) / 1000, in GWh."
    definition = f"{formula} Source timestamps must be {hours} hour{'s' if hours != 1 else ''} apart; these are source lags, not hours before delivery."
    return dict(
        metadata,
        inputs=inputs,
        comparison_lag=lag,
        comparison_hours=hours,
        label=f"{metadata['label']} · {hours}h",
        definition=definition,
    )


def with_observation_lag(metadata, lag):
    """Select the historical actual/forecast pair without changing its cutoff."""
    if not metadata["observation_lags"]:
        return metadata
    if lag not in metadata["observation_lags"]:
        raise ValueError("Observation lag must be between 1 and 5")
    return dict(
        metadata,
        inputs=[name.replace("_lag_1_", f"_lag_{lag}_") for name in metadata["inputs"]],
        observation_lag=lag,
        label=f"{metadata['label']} · lag {lag}",
    )


def source_reason(row, features, hours, metadata):
    """Keep interval alignment separate from arithmetic and availability checks."""
    operation = metadata["operation"]
    if operation in COMPARISON_OPERATIONS or operation == "volatility":
        if any(
            recent - previous != timedelta(hours=metadata.get("comparison_hours", 1))
            for recent, previous in zip(hours, hours[1:])
        ):
            return (
                "Source hours do not match selected comparison"
                if metadata.get("comparison_hours", 1) > 1
                else "Source hours are not consecutive"
            )
    elif operation in ERROR_OPERATIONS and len(set(hours)) != 1:
        return "Actual and forecast source hours differ"
    elif operation == "daily_forecast_change_pct" and hours[1] != row[
        "delivery_hour"
    ] - timedelta(hours=23):
        return "Previous-day demand does not match target interval"
    # Forecasts may describe the future target; observations must be completed.
    for index, (feature, hour) in enumerate(zip(features, hours)):
        if (
            operation in REVISION_OPERATIONS
            or (operation == "benchmark_gap" and index == 1)
            or (operation == "daily_forecast_change_pct" and index == 0)
        ):
            continue
        end = hour + (
            timedelta(hours=1)
            if feature["group"] in ("Market", "Weather")
            else timedelta()
        )
        if end > row["forecast_as_of"]:
            return "Source interval not completed at prediction cutoff"
    return None


def input_columns(metadata):
    columns = set(metadata["inputs"])
    for name in metadata["inputs"]:
        feature = FEATURE_BY_NAME[name]
        columns.add(feature["source_hour"])
        if feature["available_at"]:
            columns.add(feature["available_at"])
    return columns


def decimal(value):
    if value is None:
        return None
    number = Decimal(str(value))
    return number if number.is_finite() else None


def derive_signal(row, metadata):
    """Retain inputs and a clear exclusion reason rather than filling gaps."""
    result = dict(row)
    features = [FEATURE_BY_NAME[name] for name in metadata["inputs"]]
    values = [decimal(row.get(feature["name"])) for feature in features]
    hours = [row.get(feature["source_hour"]) for feature in features]
    availability = [row.get(feature["available_at"]) for feature in features]
    cutoff = row.get("forecast_as_of")
    operation = metadata["operation"]
    result["signal_inputs"] = [
        dict(
            name=feature["name"],
            label=feature["label"],
            value=value,
            unit=feature["unit"],
            source_hour=hour,
            available_at=available,
        )
        for feature, value, hour, available in zip(
            features, values, hours, availability
        )
    ]
    result.update(
        {
            metadata["name"]: None,
            "signal_reason": None,
            "signal_source_hour": None,
            "signal_available_at": None,
            "source_age_hours": None,
        }
    )
    reason = None
    if any(value is None for value in values):
        reason = "Missing inputs"
    elif (
        not cutoff
        or any(hour is None for hour in hours)
        or any(value is None for value in availability)
    ):
        reason = "Missing source timestamps"
    elif any(value > cutoff for value in availability):
        reason = "Input unavailable at prediction cutoff"
    elif issue := source_reason(row, features, hours, metadata):
        reason = issue
    elif operation == "percent_change" and values[1] <= 0:
        reason = "Nonpositive previous demand"
    elif operation in ("revision_pct", "daily_forecast_change_pct") and values[1] <= 0:
        reason = "Nonpositive reference demand"
    elif operation == "forecast_error" and values[0] - values[1] <= 0:
        reason = "Nonpositive forecast demand"
    if reason:
        result["signal_reason"] = reason
        return result

    with localcontext() as context:
        context.prec = 60
        if operation in ("percent_change", "revision_pct", "daily_forecast_change_pct"):
            value = (values[0] - values[1]) / values[1] * 100
        elif operation == "forecast_error":
            value = values[1] / (values[0] - values[1]) * 100
        elif operation == "error":
            value = values[1]
        elif operation == "energy_error":
            value = values[1] / 1000
        elif operation == "imports_change":
            value = (values[1] - values[0]) / 1000
        elif operation == "change":
            value = (values[0] - values[1]) / 1000
        elif operation == "volatility":
            changes = [
                recent - previous for recent, previous in zip(values, values[1:])
            ]
            mean = sum(changes) / len(changes)
            value = (
                sum((change - mean) ** 2 for change in changes) / (len(changes) - 1)
            ).sqrt()
        else:
            value = values[0] - values[1]
    source_end = max(hours)
    if operation == "benchmark_gap":
        source_end = hours[0]
    if features[0]["group"] in ("Market", "Weather"):
        source_end += timedelta(hours=1)
    available = max(availability)
    age_reference = (
        available
        if operation in REVISION_OPERATIONS or operation == "daily_forecast_change_pct"
        else source_end
    )
    result.update(
        {
            metadata["name"]: value,
            "signal_source_hour": hours[0]
            if operation == "benchmark_gap"
            else max(hours),
            "signal_available_at": available,
            "source_age_hours": Decimal(str((cutoff - age_reference).total_seconds()))
            / 3600,
        }
    )
    return result


def signal_history(rows, metadata):
    derived = [derive_signal(row, metadata) for row in rows]
    return dict(
        rows=derived,
        feature=metadata,
        unavailable_reasons=dict(
            Counter(row["signal_reason"] for row in derived if row["signal_reason"])
        ),
    )
