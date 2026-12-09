"""Collect both NYISO hourly price feeds and build their shared history."""

import os
from datetime import date, datetime, timedelta, timezone

from airflow.providers.standard.operators.python import PythonOperator
from airflow.sdk import DAG, Param

from data_platform.orchestration import dbt_build
from data_platform.sources.nyiso import DATASETS, NEW_YORK, NYISOClient


def ingest_nyiso(dataset, params, dag_run, run_id, ti):
    start, end = params["start_date"], params["end_date"]
    with NYISOClient() as client:
        return client.ingest(
            dataset,
            start_date=date.fromisoformat(start) if start else None,
            end_date=date.fromisoformat(end) if end else None,
            today=dag_run.run_after.astimezone(NEW_YORK).date(),
            schema=os.getenv("DBT_BRONZE_SCHEMA", "bronze"),
            ingestion_run_id=f"{dag_run.dag_id}/{run_id}/attempt-{ti.try_number}",
        )


with DAG(
    dag_id="nyiso_ingestion",
    schedule="*/15 * * * *",
    start_date=datetime(2026, 1, 1, tzinfo=timezone.utc),
    catchup=False,
    max_active_runs=1,
    default_args={
        "retries": 2,
        "retry_delay": timedelta(minutes=2),
        "execution_timeout": timedelta(minutes=20),
    },
    params={
        "start_date": Param(None, type=["null", "string"], format="date", title="First New York delivery date"),
        "end_date": Param(None, type=["null", "string"], format="date", title="Exclusive end date"),
    },
    tags=["nyiso", "bronze", "silver", "gold"],
) as nyiso_dag:
    silver_tasks = []
    for dataset in DATASETS:
        bronze = PythonOperator(
            task_id=f"bronze_nyiso_{dataset}",
            python_callable=ingest_nyiso,
            op_kwargs={"dataset": dataset},
        )
        silver = dbt_build(f"silver_nyiso_{dataset}", select=f"+stg_nyiso_{dataset}_hourly_vintages")
        bronze >> silver
        silver_tasks.append(silver)

    gold = dbt_build("gold_nyiso_prices", select="nyiso_price_hourly_history")
    silver_tasks >> gold
    gold >> dbt_build(
        "refresh_research_snapshot",
        select="energy_research_features_hourly",
        notify_analytics=True,
    )
