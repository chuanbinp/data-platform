"""Read-only browser for warehouse tables and views."""

import os

SOURCES = (
    {
        "id": "research",
        "label": "Research-ready",
        "names": ("energy_research_features_hourly",),
    },
    {
        "id": "eia930",
        "label": "Electricity (EIA930)",
        "prefixes": ("eia930_", "electricity_", "generation_by_fuel_"),
    },
    {"id": "nws", "label": "Weather (NWS)", "prefixes": ("nws_", "weather_")},
    {"id": "nyiso", "label": "Power prices (NYISO)", "prefixes": ("nyiso_",)},
    {"id": "other", "label": "Other", "prefixes": ()},
)


def relation_source(name):
    """Classify discovered relations without hiding unfamiliar datasets."""
    for source in SOURCES:
        if name in source.get("names", ()) or name.startswith(source.get("prefixes", ())):
            return source["id"]
    return "other"


def schemas():
    """Return configured warehouse schemas in Bronze, Silver, Gold order."""
    return tuple(
        dict.fromkeys(
            os.getenv(f"DBT_{layer}_SCHEMA", layer.lower())
            for layer in ("BRONZE", "SILVER", "GOLD")
        )
    )
