with prices as (
    select * from {{ ref('stg_nyiso_day_ahead_hourly_vintages') }}
    union all
    select * from {{ ref('stg_nyiso_real_time_hourly_vintages') }}
)

select
    prices.*,
    observed_at as known_from,
    lead(observed_at) over (
        partition by market, ptid, delivery_hour
        order by observed_at, inserted_at, ingestion_run_id
    ) as known_until
from prices
