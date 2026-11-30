{{ config(
    materialized='research_snapshot',
    tags=['research'],
    indexes=[{'columns': ['delivery_hour'], 'unique': true}]
) }}

{% set lag_count = 5 %}
{% set lags = range(1, lag_count + 1) %}
{% set weather_metrics = {
    'temperature': 'c', 'dewpoint': 'c', 'relative_humidity': 'pct', 'wind_speed': 'ms'
} %}
{% set eia_series = ['demand', 'net_generation', 'total_interchange'] %}

with nyc_prices as not materialized (
    select *
    from {{ ref('nyiso_price_hourly_history') }}
    where ptid = 61761
),
price_bounds as (
    select min(delivery_hour) as first_hour, max(delivery_hour) as last_hour
    from nyc_prices
),
delivery_hours as (
    select
        hour as delivery_hour,
        hour - interval '30 minutes' as forecast_as_of,
        (((hour at time zone 'America/New_York')::date - 1) + time '11:00')
            at time zone 'America/New_York' as day_ahead_reference_at
    from price_bounds
    cross join lateral generate_series(first_hour, last_hour, interval '1 hour') as hours(hour)
),
current_prices as (
    select * from nyc_prices where known_until is null
),
-- Reuse the typed NYIS history across delivery hours and historical forecast lookups.
{% for name in eia_series + ['demand_forecast'] %}
{{ name }}_vintages as materialized (
    select period, value, known_from, inserted_at, ingestion_run_id
    from {{ ref('electricity_' ~ name ~ '_hourly_history') }}
    where respondent = 'NYIS'
),
{% endfor %}
fuel_vintages as materialized (
    select period, fueltype, generation, known_from, inserted_at, ingestion_run_id
    from {{ ref('generation_by_fuel_hourly_history') }}
    where respondent = 'NYIS'
)

select
    hours.delivery_hour,
    rt.lbmp_usd_per_mwh - da.lbmp_usd_per_mwh as label_spread_usd_per_mwh,
    rt.lbmp_usd_per_mwh as label_real_time_usd_per_mwh,
    da.lbmp_usd_per_mwh as label_day_ahead_usd_per_mwh,

    -- Market prices and price changes.
    da_at_cutoff.lbmp_usd_per_mwh as day_ahead_at_cutoff_usd_per_mwh,
    {% for n in lags %}
    recent_prices.rt_price_lag_{{ n }}_usd_per_mwh,
    {% endfor %}
    {% for n in range(1, lag_count) %}
    recent_prices.rt_price_lag_{{ n }}_change_usd_per_mwh,
    {% endfor %}

    -- Grid conditions, with consecutive lags for each measure and fuel.
    {% for name in eia_series %}
    {% for n in lags %}
    {{ name }}_history.{{ name }}_lag_{{ n }}_mwh,
    {% endfor %}
    {% if name == 'demand' %}
    prior_day_demand.value as demand_lag_24h_mwh,
    {% endif %}
    {% endfor %}
    {% for fuel in var('fuel_columns').values() %}
    {% for n in lags %}
    fuel_history.fuel_{{ fuel }}_lag_{{ n }}_mwh,
    {% endfor %}
    {% endfor %}

    -- Observed weather.
    {% for metric, unit in weather_metrics.items() %}
    {% for n in lags %}
    observed_weather.weather_{{ metric }}_lag_{{ n }}_{{ unit }},
    {% endfor %}
    {% endfor %}

    -- Target-hour forecast levels and revisions.
    weather_day_ahead.temperature_c as temperature_forecast_day_ahead_c,
    weather_at_cutoff.temperature_c as temperature_forecast_c,
    weather_at_cutoff.temperature_c - weather_day_ahead.temperature_c as temperature_forecast_revision_c,
    load_day_ahead.value as demand_forecast_day_ahead_mwh,
    load_at_cutoff.value as demand_forecast_at_cutoff_mwh,
    load_at_cutoff.value - load_day_ahead.value as demand_forecast_revision_mwh,

    -- Forecast errors for completed hours.
    {% for metric, unit in weather_metrics.items() %}
    {% for n in lags %}
    observed_weather.weather_{{ metric }}_lag_{{ n }}_forecast_error_{{ 'pp' if unit == 'pct' else unit }},
    {% endfor %}
    {% endfor %}
    {% for n in lags %}
    demand_history.demand_lag_{{ n }}_forecast_error_mwh,
    {% endfor %}

    -- Keep audit fields after the prices, features, and label values.
    hours.forecast_as_of,
    61761 as ptid,
    da_at_cutoff.known_from as day_ahead_collected_at,
    da_at_cutoff.inserted_at as day_ahead_inserted_at,
    da_at_cutoff.ingestion_run_id as day_ahead_run_id,
    prior_day_demand.period as demand_hour_ending,
    prior_day_demand.known_from as demand_collected_at,
    prior_day_demand.inserted_at as demand_inserted_at,
    prior_day_demand.ingestion_run_id as demand_run_id,
    weather_at_cutoff.station_id as weather_station_id,
    weather_at_cutoff.source_updated_at as weather_source_updated_at,
    weather_at_cutoff.known_from as weather_collected_at,
    weather_at_cutoff.inserted_at as weather_inserted_at,
    weather_at_cutoff.ingestion_run_id as weather_run_id,

    da.ingestion_run_id as label_day_ahead_run_id,
    rt.ingestion_run_id as label_real_time_run_id,

    hours.day_ahead_reference_at,
    greatest(weather_day_ahead.known_from, weather_day_ahead.inserted_at, weather_day_ahead.source_updated_at)
        as temperature_forecast_day_ahead_available_at,
    greatest(load_at_cutoff.known_from, load_at_cutoff.inserted_at) as demand_forecast_at_cutoff_available_at,
    greatest(load_day_ahead.known_from, load_day_ahead.inserted_at) as demand_forecast_day_ahead_available_at,
    {% for n in lags %}
    recent_prices.rt_price_lag_{{ n }}_hour,
    recent_prices.rt_price_lag_{{ n }}_available_at,
    {% endfor %}
    {% for name in eia_series %}
    {% for n in lags %}
    {{ name }}_history.{{ name }}_lag_{{ n }}_hour_ending,
    {{ name }}_history.{{ name }}_lag_{{ n }}_available_at,
    {% if name == 'demand' %}
    demand_history.demand_lag_{{ n }}_forecast_available_at,
    {% endif %}
    {% endfor %}
    {% endfor %}
    {% for n in lags %}
    fuel_history.fuel_lag_{{ n }}_hour_ending,
    fuel_history.fuel_lag_{{ n }}_available_at,
    {% endfor %}
    {% for n in lags %}
    observed_weather.weather_lag_{{ n }}_hour,
    observed_weather.weather_lag_{{ n }}_observed_at,
    observed_weather.weather_lag_{{ n }}_available_at,
    observed_weather.weather_lag_{{ n }}_forecast_available_at{{ ',' if not loop.last }}
    {% endfor %}

from delivery_hours as hours
left join current_prices as da
    on da.delivery_hour = hours.delivery_hour and da.market = 'day_ahead'
left join current_prices as rt
    on rt.delivery_hour = hours.delivery_hour and rt.market = 'real_time'

left join lateral (
    select vintage.lbmp_usd_per_mwh, vintage.known_from, vintage.inserted_at, vintage.ingestion_run_id
    from nyc_prices as vintage
    where vintage.market = 'day_ahead'
        and vintage.delivery_hour = hours.delivery_hour
        and {{ research_latest_before('hours.forecast_as_of') }}
    order by {{ research_newest() }}
    limit 1
) as da_at_cutoff on true

left join lateral (
    select vintage.period, vintage.value, vintage.known_from, vintage.inserted_at, vintage.ingestion_run_id
    from demand_vintages as vintage
    -- EIA reports the end of the interval that starts 24 elapsed hours before delivery.
    where vintage.period = hours.delivery_hour - interval '23 hours'
        and {{ research_latest_before('hours.forecast_as_of') }}
    order by {{ research_newest() }}
    limit 1
) as prior_day_demand on true

{% for window in ['at_cutoff', 'day_ahead'] %}
{% set cutoff = 'hours.forecast_as_of' if window == 'at_cutoff' else 'hours.day_ahead_reference_at' %}
left join lateral (
    select
        case when vintage.period_end >= hours.delivery_hour + interval '1 hour'
            then vintage.temperature_c
        end as temperature_c,
        vintage.station_id, vintage.source_updated_at, vintage.known_from, vintage.inserted_at,
        vintage.ingestion_run_id
    from {{ ref('weather_forecast_hourly_history') }} as vintage
    where vintage.location = 'nyc' and vintage.station_id = 'KJFK'
        and vintage.period = hours.delivery_hour
        and {{ research_latest_before(cutoff, weather_forecast=true) }}
    order by {{ research_newest() }}
    limit 1
) as weather_{{ window }} on true

left join lateral (
    select vintage.value, vintage.known_from, vintage.inserted_at
    from demand_forecast_vintages as vintage
    where vintage.period = hours.delivery_hour + interval '1 hour'
        and {{ research_latest_before(cutoff) }}
    order by {{ research_newest() }}
    limit 1
) as load_{{ window }} on true
{% endfor %}

left join lateral (
    with latest_prices as (
        select distinct on (vintage.delivery_hour)
            vintage.delivery_hour, vintage.lbmp_usd_per_mwh,
            greatest(vintage.known_from, vintage.inserted_at) as available_at
        from nyc_prices as vintage
        where vintage.market = 'real_time'
            and vintage.delivery_hour <= hours.forecast_as_of - interval '1 hour'
            and {{ research_latest_before('hours.forecast_as_of') }}
        order by vintage.delivery_hour desc, {{ research_newest() }}
        limit {{ lag_count }}
    ), ranked as (
        select *,
            row_number() over (order by delivery_hour desc) as lag,
            case when lead(delivery_hour) over (order by delivery_hour desc) = delivery_hour - interval '1 hour'
                then lbmp_usd_per_mwh - lead(lbmp_usd_per_mwh) over (order by delivery_hour desc)
            end as price_change
        from latest_prices
    )
    select
    {% for n in lags %}
        {{ research_lag_value('delivery_hour', n, 'rt_price_lag_' ~ n ~ '_hour') }},
        {{ research_lag_value('available_at', n, 'rt_price_lag_' ~ n ~ '_available_at') }},
        {{ research_lag_value('lbmp_usd_per_mwh', n, 'rt_price_lag_' ~ n ~ '_usd_per_mwh') }}{% if not loop.last %},
        {{ research_lag_value('price_change', n, 'rt_price_lag_' ~ n ~ '_change_usd_per_mwh') }},{% endif %}
    {% endfor %}
    from ranked
) as recent_prices on true

{% for name in eia_series %}
left join lateral (
    with latest_periods as (
        select distinct on (vintage.period)
            vintage.period, vintage.value, greatest(vintage.known_from, vintage.inserted_at) as available_at
        from {{ name }}_vintages as vintage
        where vintage.period <= hours.forecast_as_of
            and {{ research_latest_before('hours.forecast_as_of') }}
        order by vintage.period desc, {{ research_newest() }}
        limit {{ lag_count }}
    ), ranked as (
        select *, row_number() over (order by period desc) as lag
        from latest_periods
    )
    select
    {% for n in lags %}
        {{ research_lag_value('actual.period', n, name ~ '_lag_' ~ n ~ '_hour_ending') }},
        {{ research_lag_value('actual.available_at', n, name ~ '_lag_' ~ n ~ '_available_at') }},
        {{ research_lag_value('actual.value', n, name ~ '_lag_' ~ n ~ '_mwh') }}
        {% if name == 'demand' %},
        {{ research_lag_value('actual.value - forecast.value', n, 'demand_lag_' ~ n ~ '_forecast_error_mwh') }},
        {{ research_lag_value('forecast.available_at', n, 'demand_lag_' ~ n ~ '_forecast_available_at') }}
        {% endif %}{{ ',' if not loop.last }}
    {% endfor %}
    from ranked as actual
    {% if name == 'demand' %}
    left join lateral (
        select vintage.value, greatest(vintage.known_from, vintage.inserted_at) as available_at
        from demand_forecast_vintages as vintage
        where vintage.period = actual.period
            and {{ research_latest_before("actual.period - interval '90 minutes'") }}
        order by {{ research_newest() }}
        limit 1
    ) as forecast on true
    {% endif %}
) as {{ name }}_history on true
{% endfor %}

left join lateral (
    with periods as (
        select vintage.period
        from fuel_vintages as vintage
        where vintage.period <= hours.forecast_as_of
            and {{ research_latest_before('hours.forecast_as_of') }}
        group by vintage.period
        order by vintage.period desc
        limit {{ lag_count }}
    ), ranked as (
        select period, row_number() over (order by period desc) as lag
        from periods
    )
    select
    {% for n in lags %}
        {{ research_lag_value('ranked.period', n, 'fuel_lag_' ~ n ~ '_hour_ending') }},
        {{ research_lag_value('fuel.available_at', n, 'fuel_lag_' ~ n ~ '_available_at') }},
        {% for code, fuel in var('fuel_columns').items() %}
        max(fuel.generation) filter (where lag = {{ n }} and fuel.fueltype = '{{ code }}')
            as fuel_{{ fuel }}_lag_{{ n }}_mwh{{ ',' if not (loop.last and n == lag_count) }}
        {% endfor %}
    {% endfor %}
    from ranked
    cross join lateral (
        select distinct on (vintage.fueltype)
            vintage.fueltype, vintage.generation, greatest(vintage.known_from, vintage.inserted_at) as available_at
        from fuel_vintages as vintage
        where vintage.period = ranked.period
            and {{ research_latest_before('hours.forecast_as_of') }}
        order by vintage.fueltype, {{ research_newest() }}
    ) as fuel
) as fuel_history on true

left join lateral (
    with slots as (
        select lag,
            date_trunc('hour', hours.forecast_as_of, 'UTC') - lag * interval '1 hour' as slot_start
        from generate_series(1, {{ lag_count }}) as lags(lag)
    )
    select
    {% for n in lags %}
        {{ research_lag_value('slots.slot_start', n, 'weather_lag_' ~ n ~ '_hour') }},
        {{ research_lag_value('actual.period', n, 'weather_lag_' ~ n ~ '_observed_at') }},
        {{ research_lag_value('actual.available_at', n, 'weather_lag_' ~ n ~ '_available_at') }},
        {{ research_lag_value('forecast.available_at', n, 'weather_lag_' ~ n ~ '_forecast_available_at') }},
        {% for metric, unit in weather_metrics.items() %}
        {{ research_lag_value('actual.' ~ metric ~ '_' ~ unit, n, 'weather_' ~ metric ~ '_lag_' ~ n ~ '_' ~ unit) }},
        max(actual.{{ metric }}_{{ unit }} - forecast.{{ metric }}_{{ unit }})
            filter (where lag = {{ n }} and forecast.period_end >= slots.slot_start + interval '1 hour')
            as weather_{{ metric }}_lag_{{ n }}_forecast_error_{{ 'pp' if unit == 'pct' else unit }}
            {{ ',' if not (loop.last and n == lag_count) }}
        {% endfor %}
    {% endfor %}
    from slots
    left join lateral (
        select vintage.period, vintage.temperature_c, vintage.dewpoint_c, vintage.relative_humidity_pct,
            vintage.wind_speed_ms, greatest(vintage.known_from, vintage.inserted_at) as available_at
        from {{ ref('weather_observation_history') }} as vintage
        where vintage.location = 'nyc' and vintage.station_id = 'KJFK'
            and vintage.period >= slots.slot_start
            and vintage.period < slots.slot_start + interval '1 hour'
            and {{ research_latest_before('hours.forecast_as_of') }}
        order by vintage.period desc, {{ research_newest() }}
        limit 1
    ) as actual on true
    left join lateral (
        select vintage.period_end, vintage.temperature_c, vintage.dewpoint_c, vintage.relative_humidity_pct,
            vintage.wind_speed_ms,
            greatest(vintage.known_from, vintage.inserted_at, vintage.source_updated_at) as available_at
        from {{ ref('weather_forecast_hourly_history') }} as vintage
        where vintage.location = 'nyc' and vintage.station_id = 'KJFK'
            and vintage.period = slots.slot_start
            and {{ research_latest_before("slots.slot_start - interval '30 minutes'", weather_forecast=true) }}
        order by {{ research_newest() }}
        limit 1
    ) as forecast on true
) as observed_weather on true
