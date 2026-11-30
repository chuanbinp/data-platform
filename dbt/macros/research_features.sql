{% macro research_latest_before(cutoff, weather_forecast=false) -%}
    vintage.known_from <= {{ cutoff }}
    and vintage.inserted_at <= {{ cutoff }}
    {% if weather_forecast %}and vintage.source_updated_at <= {{ cutoff }}{% endif %}
{%- endmacro %}

{% macro research_newest() -%}
    vintage.known_from desc, vintage.inserted_at desc, vintage.ingestion_run_id desc
{%- endmacro %}

{% macro research_lag_value(field, lag, name) -%}
    max({{ field }}) filter (where lag = {{ lag }}) as {{ name }}
{%- endmacro %}
