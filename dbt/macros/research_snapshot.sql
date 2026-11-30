{% materialization research_snapshot, adapter='postgres' %}
    {% set existing = load_cached_relation(this) %}
    {% set target = this.incorporate(type=this.MaterializedView) %}
    {% set rebuild = existing is none or not existing.is_materialized_view or should_full_refresh() %}

    {% if existing is not none and not (existing.is_view or existing.is_materialized_view) %}
        {{ exceptions.raise_compiler_error('Expected a view or materialized view at ' ~ this) }}
    {% endif %}

    {% call statement('main') %}
        -- Limit per-operation memory and run the snapshot on one backend.
        set local work_mem = '2MB';
        set local hash_mem_multiplier = 1;
        set local max_parallel_workers_per_gather = 0;
        set local jit = off;
        {% if rebuild %}
            {# Populate the new snapshot before replacing the old relation. #}
            {% set replacement = target if existing is none else make_intermediate_relation(target) %}
            set local maintenance_work_mem = '16MB';
            set local max_parallel_maintenance_workers = 0;
            {{ get_create_materialized_view_as_sql(replacement, sql) }};
            {% if existing is not none %}
                drop {{ 'materialized view' if existing.is_materialized_view else 'view' }} {{ existing }} restrict;
                alter materialized view {{ replacement }} rename to {{ adapter.quote(target.identifier) }};
            {% endif %}
        {% else %}
            refresh materialized view concurrently {{ target }};
        {% endif %}
    {% endcall %}

    {% do apply_grants(target, config.get('grants'), should_revoke=not rebuild) %}
    {% do adapter.commit() %}
    {{ return({'relations': [target]}) }}
{% endmaterialization %}
