"""The documented research inputs, with their source-time associations."""

FUELS = {
    "BAT": "battery",
    "COL": "coal",
    "GEO": "geothermal",
    "NG": "natural_gas",
    "NUC": "nuclear",
    "OES": "other_energy_storage",
    "OIL": "petroleum",
    "OTH": "other",
    "PS": "pumped_storage",
    "SNB": "solar_with_battery",
    "SUN": "solar",
    "UES": "unknown_energy_storage",
    "UNK": "unknown",
    "WAT": "hydro",
    "WNB": "wind_with_battery",
    "WND": "wind",
}
WEATHER = {
    "temperature": "c",
    "dewpoint": "c",
    "relative_humidity": "pct",
    "wind_speed": "ms",
}
UNITS = {"c": "°C", "pct": "%", "pp": "pp", "ms": "m/s", "mwh": "MWh"}


def feature_catalog():
    features = []

    def add(
        name,
        group,
        unit,
        source_hour="delivery_hour",
        available_at=None,
        lag=None,
        actual=None,
        error=None,
    ):
        features.append(
            dict(
                name=name,
                label=name.replace("_", " "),
                group=group,
                unit=unit,
                source_hour=source_hour,
                available_at=available_at,
                lag=lag,
                actual=actual,
                error=error,
            )
        )

    add(
        "day_ahead_at_cutoff_usd_per_mwh",
        "Market",
        "$/MWh",
        available_at="day_ahead_collected_at",
    )
    for lag in range(1, 6):
        add(
            f"rt_price_lag_{lag}_usd_per_mwh",
            "Market",
            "$/MWh",
            f"rt_price_lag_{lag}_hour",
            f"rt_price_lag_{lag}_available_at",
            lag,
        )
        if lag < 5:
            add(
                f"rt_price_lag_{lag}_change_usd_per_mwh",
                "Market",
                "$/MWh",
                f"rt_price_lag_{lag}_hour",
                f"rt_price_lag_{lag}_available_at",
                lag,
            )
    for metric in ("demand", "net_generation", "total_interchange"):
        for lag in range(1, 6):
            add(
                f"{metric}_lag_{lag}_mwh",
                "Grid",
                "MWh",
                f"{metric}_lag_{lag}_hour_ending",
                f"{metric}_lag_{lag}_available_at",
                lag,
            )
    add(
        "demand_lag_24h_mwh", "Grid", "MWh", "demand_hour_ending", "demand_collected_at"
    )
    for fuel in FUELS.values():
        for lag in range(1, 6):
            add(
                f"fuel_{fuel}_lag_{lag}_mwh",
                "Fuel",
                "MWh",
                f"fuel_lag_{lag}_hour_ending",
                f"fuel_lag_{lag}_available_at",
                lag,
            )
    for metric, unit in WEATHER.items():
        for lag in range(1, 6):
            add(
                f"weather_{metric}_lag_{lag}_{unit}",
                "Weather",
                UNITS[unit],
                f"weather_lag_{lag}_hour",
                f"weather_lag_{lag}_available_at",
                lag,
            )
    for name, unit, available in (
        ("temperature_forecast_c", "°C", "weather_collected_at"),
        (
            "temperature_forecast_day_ahead_c",
            "°C",
            "temperature_forecast_day_ahead_available_at",
        ),
        ("temperature_forecast_revision_c", "°C", "weather_collected_at"),
        (
            "demand_forecast_at_cutoff_mwh",
            "MWh",
            "demand_forecast_at_cutoff_available_at",
        ),
        (
            "demand_forecast_day_ahead_mwh",
            "MWh",
            "demand_forecast_day_ahead_available_at",
        ),
        (
            "demand_forecast_revision_mwh",
            "MWh",
            "demand_forecast_at_cutoff_available_at",
        ),
    ):
        add(name, "Forecasts", unit, available_at=available)
    for metric, unit in WEATHER.items():
        for lag in range(1, 6):
            error_unit = "pp" if unit == "pct" else unit
            name = f"weather_{metric}_lag_{lag}_forecast_error_{error_unit}"
            add(
                name,
                "Forecast errors",
                UNITS[error_unit],
                f"weather_lag_{lag}_hour",
                f"weather_lag_{lag}_forecast_available_at",
                lag,
                actual=f"weather_{metric}_lag_{lag}_{unit}",
                error=name,
            )
    for lag in range(1, 6):
        name = f"demand_lag_{lag}_forecast_error_mwh"
        add(
            name,
            "Forecast errors",
            "MWh",
            f"demand_lag_{lag}_hour_ending",
            f"demand_lag_{lag}_forecast_available_at",
            lag,
            actual=f"demand_lag_{lag}_mwh",
            error=name,
        )
    return features


FEATURES = feature_catalog()
FEATURE_BY_NAME = {feature["name"]: feature for feature in FEATURES}
