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

{% macro migrate_research_view_column_order(relation) %}
    {# Recreate either earlier layout once. PostgreSQL keeps column positions on replace. #}
    do $$
    begin
        if exists (
            select 1
            from pg_attribute
            where attrelid = to_regclass({{ dbt.string_literal(relation.render() | replace("'", "''")) }})
                and not attisdropped
                and (
                    (attnum = 2 and attname = 'forecast_as_of')
                    or (attnum = 7 and attname = 'demand_lag_1_mwh')
                )
        ) then
            drop view {{ relation }} restrict;
        end if;
    end
    $$;
{% endmacro %}
