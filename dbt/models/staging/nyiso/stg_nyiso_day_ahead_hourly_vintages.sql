{{ config(alias='nyiso_day_ahead_hourly_vintages') }}

select
    'day_ahead'::text as market,
    delivery_hour,
    ptid,
    zone_name,
    source_timestamp,
    lbmp_usd_per_mwh,
    losses_usd_per_mwh,
    congestion_usd_per_mwh,
    observed_at,
    inserted_at,
    ingestion_run_id
from {{ source('nyiso', 'nyiso_day_ahead_hourly_vintages') }}
