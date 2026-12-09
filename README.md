# Alternative Data Platform for Energy Market Research

A point-in-time data platform for quantitative energy research, deployed on
Google Cloud. Automated pipelines collect grid data, weather forecasts, and
wholesale power prices, preserving captured revisions. Researchers can query
the versions collected by a historical cutoff and reproduce their inputs even
after providers revise the data.

A read-only analytics dashboard connects NYC prices with US grid conditions,
New York weather, and engineered research signals. Follow a market move from its
headline number to the inputs available at the historical decision time.

The platform follows data engineering best practices, including transactional
loads that are safe to retry, dbt data quality checks, PostgreSQL integration
tests, and automated backups with tested restores.

![Point-in-time](https://img.shields.io/badge/Point--in--time-1D4ED8?style=flat-square)
![Vintage-aware](https://img.shields.io/badge/Vintage--aware-0F766E?style=flat-square)
![Extensible](https://img.shields.io/badge/Extensible-334155?style=flat-square)
![Production-grade](https://img.shields.io/badge/Production--grade-334155?style=flat-square)
![Research-driven](https://img.shields.io/badge/Research--driven-334155?style=flat-square)

Deployed at: [https://dataplatform.chuanbinphoe.site/](https://dataplatform.chuanbinphoe.site/)   

[![Open analytics dashboard](docs/assets/buttons/analytics-dashboard.svg)](https://dataplatform.chuanbinphoe.site/)
[![Data Explorer](docs/assets/buttons/data-explorer.svg)](https://dataplatform.chuanbinphoe.site/explorer)
[![Dashboard walkthrough](docs/assets/buttons/dashboard-walkthrough.svg)](docs/analytics.md)


<a href="https://dataplatform.chuanbinphoe.site/">
  <img src="docs/screenshots/analytics-overview.png" width="1200" alt="Energy overview with NYC prices, 24-hour metric trends, regional grid demand, New York weather and forecast changes.">
</a>

*Dashboard screenshots are from the deployed application. Values change as sources update.*

## Contents

- [Key Features](#key-features)
- [Analytics dashboard](#analytics-dashboard)
- [Architecture](#architecture)
  - [Tech stack](#tech-stack)
  - [Production topology, Docker networks, and storage](#production-topology-docker-networks-and-storage)
- [Point-in-time reconstruction and vintage tracking](#point-in-time-reconstruction-and-vintage-tracking)
- [Data sources](#data-sources)
- [Engineering decisions](#engineering-decisions)
- [Local setup](#local-setup)
- [Development setup and tests](#development-setup-and-tests)
- [Deployment](#deployment)
  - [CI/CD](#cicd)
  - [Private Service Access](#private-service-access)
- [Backups and Recovery](#backups-and-recovery)
- [Research roadmap](#research-roadmap)
- [Reference guides](#reference-guides)

## Key Features

| Feature | What it does |
| --- | --- |
| **Point-in-Time&nbsp;Data&nbsp;Access** | Query collected versions as of a cutoff to avoid look-ahead bias from later revisions. |
| **Vintage&nbsp;Tracking** | Store changes only, including A → B → A reversions. |
| **Extensible&nbsp;Ingestion&nbsp;Framework** | Reuse download and load code across providers. Each source defines its API handling and field mappings. |
| **Reliable&nbsp;Data&nbsp;Ingestion** | Run scheduled, transactional, idempotent loads with incremental updates and source-specific backfills. |
| **Research-Ready&nbsp;Data&nbsp;Models** | PostgreSQL and dbt organize grid data, weather, and wholesale prices across Bronze, Silver, and Gold. |
| **Production-Grade&nbsp;Infrastructure** | CI/CD, PostgreSQL integration tests, and tested recovery support a private Google Cloud deployment with isolated networks and automated backups. |
| **Energy&nbsp;Analytics&nbsp;Dashboard** | Explore NYC price spreads, regional electricity and weather, investigate engineered signals, and inspect the evidence available at each cutoff. |
| **Interactive&nbsp;Data&nbsp;Explorer** | Browse, filter, and sort all three warehouse layers through a live, read-only interface. |

## Analytics dashboard

Start with the market picture, then follow the question that interests you:

| View | What you can learn |
| --- | --- |
| **Overview** | How NYC prices and spreads are moving, how demand is changing, and NYISO’s share of Lower 48 demand. |
| **USA Grid** | Where regional demand and interchange differ, and how an area’s demand compares with its forecast, prior day and generation mix. |
| **NY Weather** | How conditions differ across five New York cities, with observations and the next 48 hours of forecasts. |
| **Research** | How engineered changes and forecast surprises relate to spread, direction and large deviations; when hourly and weekday patterns appear. |
| **Point in time data** | Which inputs and forecasts were available before delivery, with a path to the underlying warehouse records. |

Research inputs must be known **30 minutes before delivery**. Explore individual
hours, highlight extreme spreads, compare source lags, and zoom into relationships.
These are exploratory analyses; predictive performance remains a research question.

![Research view with NYC market outcomes, engineered price changes and highlighted large positive and negative spreads.](docs/screenshots/analytics-spread.png)

| USA Grid | NY Weather |
| --- | --- |
| ![Regional interchange map and rankings alongside demand, fuel mix and supply-flow charts.](docs/screenshots/analytics-usa-grid.png) | ![Five-city station map, weather history and city observations alongside forecasts.](docs/screenshots/analytics-weather.png) |

The views adapt to mobile and refresh every 60 seconds. Historical charts support
24-hour, 7-day, 30-day and 90-day windows; headline mini trends stay fixed at 24 hours.
Source timestamps and missing values remain visible, and all access is read-only.

[See the dashboard walkthrough and more screenshots →](docs/analytics.md)

### Data Explorer

[Open Data Explorer](https://dataplatform.chuanbinphoe.site/explorer) to browse,
filter and sort the warehouse records behind the analytics.

![Data Explorer showing warehouse tables, filters and collected records in a read-only interface.](docs/screenshots/live-data-explorer.png)

## Architecture

```mermaid
flowchart LR
    eia["EIA-930 electricity"]
    nws["NWS weather"]
    nyiso["NYISO wholesale power prices"]
    subgraph gcp["GCP private VM · Docker Compose"]
        clients["Python source clients"]
        airflow["Airflow · 15-minute schedules"] -. orchestrates .-> clients
        airflow -. runs validation / builds .-> dbt["dbt"]
        clients --> ingest["Shared downloader + transactional ingestor"]
        ingest --> bronze[("Postgres · Bronze revisions")]
        bronze --> silver["Silver · typed views"]
        silver --> gold["Gold · history + research snapshot"]
        dbt -. defines / tests .-> silver
        dbt -. defines / tests .-> gold
        bronze --> explorer["FastAPI · analytics + explorer"]
        silver --> explorer
        gold --> explorer
    end
    eia --> clients
    nws --> clients
    nyiso --> clients
    explorer --> edge["Cloudflare · Public HTTPS"]
    edge --> visitor["Visitors"]
```

Bronze stores source revisions. Silver normalizes types and units. Gold exposes
version history for as-of queries and a research snapshot joining eligible inputs
with market outcomes.

Cloudflare Tunnel serves the public analytics dashboard and Data Explorer.
Administrators reach Airflow and PostgreSQL through Google Cloud Identity-Aware
Proxy (IAP).

### Tech stack

![Python](https://img.shields.io/badge/Python-3776AB?style=flat-square&logo=python&logoColor=white)
![Apache Airflow](https://img.shields.io/badge/Apache_Airflow-017CEE?style=flat-square&logo=apacheairflow&logoColor=white)
![dbt](https://img.shields.io/badge/dbt-FF694B?style=flat-square&logo=dbt&logoColor=white)
![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL_17-4169E1?style=flat-square&logo=postgresql&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-009688?style=flat-square&logo=fastapi&logoColor=white)
![ECharts](https://img.shields.io/badge/ECharts-AA344D?style=flat-square)
![Tabulator](https://img.shields.io/badge/Tabulator-2563EB?style=flat-square)
![Docker Compose](https://img.shields.io/badge/Docker_Compose-2496ED?style=flat-square&logo=docker&logoColor=white)
![Cloudflare Tunnel](https://img.shields.io/badge/Cloudflare_Tunnel-F38020?style=flat-square&logo=cloudflare&logoColor=white)
![Google Cloud](https://img.shields.io/badge/Google_Cloud-4285F4?style=flat-square&logo=googlecloud&logoColor=white)

| Role | Tools |
| --- | --- |
| Collect and load data | Python, HTTPX, psycopg |
| Schedule and transform | Apache Airflow with LocalExecutor, dbt |
| Store records and revision history | PostgreSQL 17 |
| Serve analytics and data exploration | FastAPI, ECharts, Tabulator, Cloudflare Tunnel |
| Build, test, and deploy | Docker Compose, GitHub Actions, Google Cloud |

### Production topology, Docker networks, and storage

```mermaid
flowchart TB
    visitor["PUBLIC ACCESS<br/>Dashboard visitors"]
    edge["Cloudflare edge<br/>HTTPS · dataplatform.chuanbinphoe.site"]
    admin["PRIVATE ACCESS<br/>Administrator · laptop"]
    iap["Google Cloud IAP<br/>Authenticated SSH tunnel"]
    sources["Source APIs<br/>Electricity and weather"]
    backups[("PRIVATE GCS BUCKET<br/>data-platform-pg-backups<br/>Last 7 full backups")]

    subgraph vm["GOOGLE CLOUD VM · Private IP only"]
        subgraph services["DOCKER COMPOSE · Application services"]
            connector["cloudflared<br/>Outbound tunnel connector"]
            dashboard["ANALYTICS + DATA EXPLORER<br/>FastAPI · ECharts · Tabulator · :8080"]
            api["AIRFLOW UI / API<br/>Container :8080 · host 127.0.0.1:8000"]
            scheduler["AIRFLOW SCHEDULER<br/>LocalExecutor · Python + dbt tasks"]
            processor["AIRFLOW DAG PROCESSOR<br/>Discover and serialize DAGs"]
        end
        subgraph database["POSTGRESQL 17 · One container · :5432"]
            warehouse[("WAREHOUSE<br/>Bronze → Silver → Gold")]
            metadata[("AIRFLOW METADATA<br/>DAGs · runs · task state")]
        end
        storage["PERSISTENT DOCKER VOLUMES<br/>warehouse_pgdata · airflow_logs"]
        backup["HOST BACKUP JOB · systemd<br/>Daily at 3 a.m. New York"]
    end

    visitor -->|HTTPS · 443| edge
    connector <-->|Encrypted tunnel · initiated from VM| edge
    connector -->|Internal HTTP · 8080| dashboard
    admin --> iap
    iap -->|SSH forwarding · host port 8000| api
    iap -->|SSH forwarding · host port 5000| warehouse
    dashboard -->|Read-only viewer| warehouse
    api --> metadata
    processor -->|DAG definitions| metadata
    scheduler -->|Scheduling state| metadata
    scheduler -->|HTTPS · download| sources
    scheduler -->|Ingest + transform · writer| warehouse
    database --- storage
    database -->|pg_dumpall output via docker exec| backup
    backup -->|HTTPS · compressed SQL| backups
    scheduler -. Task logs .-> storage

    classDef external fill:#f1f5f9,stroke:#94a3b8,color:#0f172a
    classDef access fill:#e0f2fe,stroke:#0284c7,color:#0c4a6e
    classDef app fill:#dbeafe,stroke:#3b82f6,color:#1e3a8a
    classDef data fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef disk fill:#fef3c7,stroke:#d97706,color:#78350f
    class visitor,admin,sources external
    class edge,iap,connector access
    class dashboard,api,scheduler,processor,backup app
    class warehouse,metadata data
    class storage,backups disk
    style vm fill:#0f172a,stroke:#475569,color:#f8fafc
    style services fill:#1e293b,stroke:#64748b,color:#f8fafc
    style database fill:#1e293b,stroke:#16a34a,color:#f8fafc
```

Airflow uses LocalExecutor. The optional `dbt` service reuses the Airflow image
and exits after each manual command.

<details>
<summary>Networks and ports</summary>

| Network | Members | Purpose |
| --- | --- | --- |
| `explorer` | Dashboard locally; cloudflared in production | Local port publication or outbound tunnel connection |
| `tunnel` | cloudflared, dashboard (production only) | Internal HTTP; only the connector may supply visitor IPs |
| `warehouse` | Dashboard, Postgres | Internal read-only database connection |
| `pipeline` | Airflow, dbt, database initialization, Postgres | Warehouse writes, metadata, and outbound source API calls |

In production, the dashboard uses `warehouse` and `tunnel`, both internal
networks. Airflow uses `pipeline`. Cloudflared reaches the dashboard through
`tunnel`. Containers connect by service name, such as `dashboard:8080`.

| Host endpoint | Local | Production |
| --- | --- | --- |
| `127.0.0.1:8080` | Dashboard | Unpublished; use the Cloudflare hostname |
| `127.0.0.1:8000` | Airflow | Airflow through an IAP SSH tunnel |
| `127.0.0.1:5000` | Postgres | Postgres through an IAP SSH tunnel |

</details>

<details>
<summary>Images, startup, and storage</summary>

Custom images package Airflow/dbt and the dashboard. PostgreSQL and cloudflared
use pinned official images. Local Compose mounts `src/`, `dags/`, and `dbt/`.
Production images include those files and receive configuration at runtime.

One PostgreSQL service hosts the warehouse and a separate Airflow metadata
database. `database-init` sets up roles and viewer grants. `airflow-init` sets up
metadata and the UI account. Both exit before the application services start.

| Named volume | Container path | Persists |
| --- | --- | --- |
| `warehouse_pgdata` | `/var/lib/postgresql/data` | Warehouse and Airflow databases |
| `airflow_logs` | `/opt/airflow/logs` | Task logs |

Volumes survive container recreation and `docker compose down`. `down -v`
deletes them.

</details>

## Point-in-time reconstruction and vintage tracking

**Illustrative example.** One demand hour and balancing authority, with three
collected versions (**A → B → A**).

| Collected at (UTC) | Stored demand (MWh) | As-of cutoff (UTC) | Returned demand (MWh) |
| --- | ---: | --- | ---: |
| 09:00 | 1,000 | 09:30 | 1,000 |
| 10:00 | 1,040 | 10:30 | 1,040 |
| 11:00 | 1,000 | 11:30 | 1,000 |

The ingestor compares against the latest version, so the return to 1,000 is
stored. Identical follow-up polls add nothing.

`period` marks the observation or forecast target. The Gold views use
`observed_at` (collection time) for inclusive `known_from` and exclusive
`known_until`. They also retain `inserted_at` and `ingestion_run_id` for provenance.

Query electricity demand as of a UTC cutoff using the default `gold` schema.

```sql
SELECT period, respondent, value, value_units
FROM gold.electricity_demand_hourly_history
WHERE known_from <= TIMESTAMPTZ '2026-11-24 00:00:00+00'
  AND (known_until > TIMESTAMPTZ '2026-11-24 00:00:00+00'
       OR known_until IS NULL);
```

`known_until IS NULL` selects the current version, including missing values.
The explorer shows all revisions by default. A backfill enters the history at
collection time. Provider publication and database commit are separate events.

## Data sources

| Provider | Collected data | Airflow DAG |
| --- | --- | --- |
| [EIA-930 electricity](docs/data/eia930.md) | Hourly demand, demand forecasts, net generation, generation by fuel, and total interchange. Supports respondent filters and historical loads. | `eia930_ingestion` |
| [National Weather Service](docs/data/weather.md) | Station observations and hourly forecasts from five New York airport locations. | `nws_ingestion` |
| [NYISO](docs/data/nyiso.md) | Hourly day-ahead and integrated real-time zonal prices. Supports manual backfill from monthly archives. | `nyiso_ingestion` |

History keys pair a time period with identifiers such as respondent, metric, or
station. Weather stations provide local samples. Freshness depends on provider updates.

![Airflow showing schedules and run history for the EIA-930, NWS, and NYISO ingestion DAGs](docs/screenshots/airflow-task-groups.png)

*Airflow’s DAG list shows the schedule and recent run status for each source.*

## Engineering decisions

| Decision | How it works | Evidence |
| --- | --- | --- |
| Share ingestion code | Clients handle provider authentication, pagination, and mapping. Shared code handles backoff, loading, and dbt tasks. | [Downloader](src/data_platform/downloader.py) · [Ingestor](src/data_platform/ingestor.py) |
| Protect writes | Setup and inserts roll back together. Per-table advisory locks serialize competing loads. | [Rollback tests](tests/test_ingestor.py) · [Concurrency tests](tests/test_download_eia930.py) |
| Isolate pipeline branches | Each dataset gets a Bronze → Silver → Gold chain. DAGs use bounded retries, task timeouts, and one active run. | [EIA DAG](dags/eia930_ingestion.py) |
| Validate warehouse data | dbt checks parsing, fuel codes, and unique revision and current rows. Integration tests exercise as-of queries, rollback, and viewer grants in PostgreSQL. | [dbt integration tests](tests/test_dbt.py) |
| Bound public access | A viewer role, parameterized filters, timeouts, and request and page limits constrain queries. Docker networks isolate the tunnel from Airflow and Postgres. | [Production config](compose.production.yaml) · [API security tests](tests/test_dashboard_security.py) |

![Airflow DAG showing independent EIA-930 ingestion and dbt branches](docs/screenshots/airflow-dag.png)

*EIA-930 runs region and fuel data in independent branches.*

<details>
<summary>Add a new data source</summary>

1. **Define and load the source.** Add a module in `src/data_platform/sources/`.
   Set the Bronze table and observation keys in `DATASETS`, and define its schema
   in `source_table_sql()`. Map fetched rows and include their `observed_at`
   collection timestamp. The loader returns the number of versions inserted.
   [EIA-930 source client](src/data_platform/sources/eia930.py)

   ```python
   settings = DATASETS[dataset]
   count = loader.ingest(
       rows,
       schema=schema,
       table=settings["table"],
       key_columns=settings["key_columns"],
       ingestion_run_id=run_id,
       setup_sql=source_table_sql(schema, dataset),
   )
   ```

2. **Register the source.** Add it to `prepare_sources()` to create Bronze
   tables before dbt runs. [Source registry](src/data_platform/sources/__init__.py)
3. **Add dbt models.** Declare Bronze tables in `sources.yml`, then add Silver
   validation and Gold history views.
   [EIA staging models](dbt/models/staging/eia930) · [Demand history model](dbt/models/marts/electricity_demand_hourly_history.sql)
4. **Schedule and verify the pipeline.** Add an Airflow DAG that runs ingestion,
   then Silver and Gold builds. Replay identical data to verify zero new revisions.
   Add the DAG to `dag_ids` in `docker/deploy.sh` for production pause and resume.

</details>

## Local setup

Use Docker Compose to run the platform and collect data. Run these commands
from the repository root.

1. **Configure `.env`.** If you already have one, edit it in place. For a
   fresh checkout, copy the template:

   ```sh
   cp .env.example .env
   chmod 600 .env
   ```

   Fill in the five password fields and `AIRFLOW_JWT_SECRET`. Run
   `openssl rand -hex 32` once for each value to generate them individually.
   Set `EIA_API_KEY` for electricity data. NWS works without an API key.
   [Provider setup](#data-sources)

2. **Start the services.**

   ```sh
   docker compose up -d --build --wait
   ```

3. **Collect your first data.** Open [Airflow](http://localhost:8000) and sign in
   with `AIRFLOW_ADMIN_USERNAME` and `AIRFLOW_ADMIN_PASSWORD` from `.env`.
   Enable and trigger `nyiso_ingestion` and `nws_ingestion`. Enable
   `eia930_ingestion` if you set an EIA key.
4. **Explore the results.** Open [energy analytics](http://localhost:8080) for
   prices, grid conditions, weather and research. Use the
   [Data Explorer](http://localhost:8080/explorer) to inspect tables and history
   views. Airflow task logs show what happened during each run.

<details>
<summary>Local ports, troubleshooting, and manual dbt commands</summary>

| Service | Default local access |
| --- | --- |
| Airflow | `localhost:8000` |
| PostgreSQL | `127.0.0.1:5000`, database `warehouse`, credentials from `.env` |
| Analytics dashboard | `localhost:8080` |
| Data Explorer | `localhost:8080/explorer` |

Use `docker compose ps` to check service status and
`docker compose logs --tail=50` to see startup errors. Ports and schemas are
configurable in `.env`. Existing account passwords are managed in PostgreSQL
and Airflow.

The DAGs run dbt automatically. To check the connection or rebuild the views
after ingestion, run:

```sh
docker compose run --rm dbt debug
docker compose run --rm dbt build
```

</details>

## Development setup and tests

Install [uv](https://docs.astral.sh/uv/) and run these commands from the
repository root. Start here when changing Python code.

```sh
uv sync --locked --extra dev --extra dashboard --no-default-groups --python 3.12
uv run --no-sync pytest -m 'not integration and not backup_docker'
```

This runs the fast suite. Docker Compose checks run when Docker is available.
Use the optional checks below for database, dbt, and Airflow changes.

<details>
<summary>Database and dbt integration tests</summary>

Install dbt and start a disposable PostgreSQL container separate from the
platform database:

```sh
uv sync --locked --extra dev --extra dashboard --group dbt --python 3.12
docker run --rm -d --name data-platform-tests \
  -e POSTGRES_DB=warehouse -e POSTGRES_USER=test_admin \
  -e POSTGRES_PASSWORD=test-only-password -p 127.0.0.1:55432:5432 postgres:17
```

Once `docker exec data-platform-tests pg_isready -h 127.0.0.1 -U test_admin -d warehouse`
reports that PostgreSQL is accepting connections, run the tests and stop the
container:

```sh
TEST_DATABASE_URL='postgresql://test_admin:test-only-password@127.0.0.1:55432/warehouse' \
  uv run --no-sync pytest -m integration
docker stop data-platform-tests
```

</details>

<details>
<summary>Airflow DAG tests</summary>

Run after the local setup has built the Airflow image.

```sh
docker compose run --rm --no-deps \
  --volume ./tests:/opt/data-platform/tests:ro \
  --volume ./dags:/opt/data-platform/dags:ro \
  airflow-scheduler python -m unittest discover \
  -s /opt/data-platform/tests -p test_airflow_dag.py
```

</details>

Rebuild the images after dependency or Dockerfile changes with
`docker compose up -d --build --wait`. Container dbt artifacts live under
`/tmp/dbt`. Git ignores local `dbt/target/` and `dbt/logs/`.

## Deployment

### CI/CD

| Trigger | Jobs |
| --- | --- |
| Pull request targeting `master` or manual run from another ref | Test |
| Push to `master`, including merges, or manual run from `master` | Test → Deploy if tests pass |

#### Test

The Test job runs on the GitHub Actions runner. Its database integration tests
connect to a disposable PostgreSQL 17 service container.
[Test job configuration](.github/workflows/deploy.yml#L14)

```mermaid
flowchart LR
    setup["1. Set up the runner<br/>Check out code and install<br/>locked Python 3.12 dependencies with uv"]
    pytest["2. Run the pytest suite<br/>Check Docker Compose first"]
    syntax["3. Check shell syntax<br/>bash -n on docker scripts"]
    restore["4. Verify backup and restore<br/>Dump, restore, and verify data"]
    setup --> pytest --> syntax --> restore
```

**Step 2 coverage**

| Category | What CI checks |
| --- | --- |
| HTTP and source clients | Retries, backoff, configuration, pagination, NYISO CSV and ZIP parsing, timestamp handling, and invalid responses |
| Ingestion unit and integration tests | CLI configuration, schema creation, transactional rollback, retry idempotency, concurrent loads, and revision history |
| dbt integration | Silver and Gold builds, source validation, types and units, and point-in-time revision queries |
| Analytics | Cutoff-safe engineered signals, lag alignment, bounded history windows, matched-hour demand shares, and snapshot inspection |
| Explorer and API security | Browsing, filtering, pagination, numeric precision, read-only grants, rate limits, request bounds, and trusted proxy headers |
| Docker Compose configuration | Network isolation, local port bindings, baked images, volume overrides, and health probes |
| Backup, recovery, and deploy scripts | With mocked services, check retention, failure handling, volume swap and undo, and deployment safeguards |

[Browse the test suite](tests)

Step 4 runs a separate pytest command for the real PostgreSQL backup round trip.
It uses its own Docker containers, restores into a fresh volume, and mocks
cloud storage. [Restore test](tests/test_backup.py#L382)

#### Deploy

GitHub Actions uses Workload Identity Federation to publish images to Google
Cloud Artifact Registry. It sends a separate release bundle through IAP with
Compose files, scripts, and image digests. The VM uses those digests to pull
the images directly from Artifact Registry. Application secrets stay on the VM.

```mermaid
flowchart LR
    subgraph actions["GitHub Actions"]
        images["Build Airflow/dbt image<br/>Test DAGs in the published image<br/>Build dashboard image"]
    end
    registry[("Google Cloud<br/>Artifact Registry")]
    subgraph vm["Private GCP VM"]
        prepare["Check GCS access<br/>Pull images"]
        drain["Pause ingestion<br/>Drain tasks and stop Airflow"]
        backup["Back up PostgreSQL<br/>Initialize roles and metadata<br/>Run dbt build"]
        check["Start services<br/>Check tunnel, public health,<br/>and DAG discovery"]
        activate["Restore scheduling<br/>Update release pointers<br/>Enable backup timer"]
        prepare --> drain --> backup --> check --> activate
    end
    images -->|"Release bundle via IAP"| prepare
    images -. Push images .-> registry
    registry -. Image layers .-> prepare
```

The VM lock serializes releases. Service replacement can briefly interrupt
access. New ingestion DAGs start enabled, and existing DAGs keep their previous
pause state.

The DAG tests run inside the exact Airflow/dbt image published in this job.
The dashboard gets a public health check on the VM. Its API test suite runs
in Test step 2. [Deploy job](.github/workflows/deploy.yml#L50)

### Private Service Access

An IAP SSH tunnel forwards these ports to your laptop.

| Service | Laptop endpoint | Credentials from the VM's `.env` |
| --- | --- | --- |
| Airflow | <http://localhost:8888> | `AIRFLOW_ADMIN_USERNAME` / `AIRFLOW_ADMIN_PASSWORD` |
| PostgreSQL | `127.0.0.1:5433`, database `warehouse` | `VIEWER_USER` / `VIEWER_PASSWORD` (read-only) |

<details>
<summary>IAP tunnel and psql commands</summary>

Open the tunnel using the [gcloud CLI](https://cloud.google.com/sdk/docs/install).

```sh
gcloud auth login
gcloud compute ssh data-platform \
  --project=hpml-cp3541 \
  --zone=us-east1-c \
  --tunnel-through-iap \
  -- -N -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
  -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:8888:127.0.0.1:8000 \
  -L 127.0.0.1:5433:127.0.0.1:5000
```

`-N` opens the tunnel without a remote shell. Keep it running while using the
services and press **Ctrl+C** to close it. Run `psql` in a second terminal.

```sh
psql -h 127.0.0.1 -p 5433 -U warehouse_viewer -d warehouse -W
```

Replace `warehouse_viewer` if you changed `VIEWER_USER`.

</details>

## Backups and Recovery

Private Google Cloud Storage retains the **7 most recent successful PostgreSQL
backups**, counting scheduled and manual runs together. Once all seven slots are
full, the next successful backup replaces the oldest.

| Scenario | What happens |
| --- | --- |
| Before a release | Store the PostgreSQL dump locally in `/opt/data-platform/backups`. |
| Daily backup | Write a full PostgreSQL dump to Google Cloud Storage at 3 a.m. New York time. |
| Release failure | Keep the volumes and previous release files for manual rollback. |
| Database recovery | Restore into a fresh volume, swap and verify, then undo the swap or finalize it. Review Airflow task state before resuming ingestion. |

## Research roadmap

The study asks whether recent prices, grid conditions, and forecast changes
improve predictions of NYC's hourly real-time minus day-ahead electricity price
spread 30 minutes before delivery. The [NYC research mart](docs/data/energy-research.md)
defines the prediction timeline, lagged forecast errors, and the source vintages
used for each feature and evaluation label.

1. Compare zero-spread and recent-spread baselines with market, grid, and weather
   features on held-out dates. Use backfilled prices to verify labels and live
   vintages to evaluate point-in-time features.
2. Extend revision analysis across longer histories and market conditions.
3. Simulate hypothetical spread exposure with held-out predictions and stated assumptions.

Benchmark changed-only storage against full snapshots using the same poll
window. Report rows, disk size, ingestion throughput, p50/p95 as-of query
latency, coverage dates, and scheduled-run success rate.

## Reference guides

- [Energy analytics](docs/analytics.md) for a user walkthrough and screenshots.
- [Analytics developer reference](docs/analytics-development.md) for APIs and local checks.
- [Platform guide](docs/platform-guide.md) for the standalone technical reference.
- [GCP deployment](docs/deployment.md) for setup and rollback.
- [Backups and recovery](docs/backups.md) for retention, restore, and volume swaps.
