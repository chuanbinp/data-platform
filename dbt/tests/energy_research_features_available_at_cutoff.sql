{% set historical_series = ['demand', 'net_generation', 'total_interchange', 'fuel'] %}

select delivery_hour
from {{ ref('energy_research_features_hourly') }}
where forecast_as_of <> delivery_hour - interval '30 minutes'
    or day_ahead_reference_at >= forecast_as_of
    or greatest(
        day_ahead_collected_at, day_ahead_inserted_at,
        demand_collected_at, demand_inserted_at,
        weather_collected_at, weather_inserted_at, weather_source_updated_at,
        demand_forecast_at_cutoff_available_at
        {% for n in range(1, 6) %},
        rt_price_lag_{{ n }}_available_at, weather_lag_{{ n }}_available_at
        {% for name in historical_series %}, {{ name }}_lag_{{ n }}_available_at{% endfor %}
        {% endfor %}
    ) > forecast_as_of
    or greatest(
        temperature_forecast_day_ahead_available_at, demand_forecast_day_ahead_available_at
    ) > day_ahead_reference_at
    {% for n in range(1, 6) %}
    or greatest(
        rt_price_lag_{{ n }}_hour + interval '1 hour',
        weather_lag_{{ n }}_hour + interval '1 hour',
        weather_lag_{{ n }}_observed_at
        {% for name in historical_series %}, {{ name }}_lag_{{ n }}_hour_ending{% endfor %}
    ) > forecast_as_of
    or demand_lag_{{ n }}_forecast_available_at > demand_lag_{{ n }}_hour_ending - interval '90 minutes'
    or weather_lag_{{ n }}_forecast_available_at > weather_lag_{{ n }}_hour - interval '30 minutes'
    {% endfor %}
