# Analytics developer reference

For a dashboard walkthrough, see [Energy analytics](analytics.md).

## API

All paths below are under `/api/analytics`:

| Endpoint                                                         | Purpose                                                                                                |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `/overview`                                                      | Headline cards, prices, geographic snapshots, weather, key signals                                     |
| `/energy`                                                        | Completed-hour price history and period statistics                                                     |
| `/research/catalog`                                              | 157 raw features and engineered signals, including definitions and input dependencies                  |
| `/research/snapshot?delivery_hour=…`                             | All inputs and error pairs for one delivery hour; latest eligible cutoff by default                    |
| `/research/history?feature=…&comparison_lag=2&observation_lag=1` | Raw history or engineered history with underlying inputs, source age and exclusion counts              |
| `/research/observed?feature=…`                                   | Observed-history source series for measured levels                                                     |
| `/grid/catalog`                                                  | Verified EIA area codes, names, types, representative coordinates                                      |
| `/grid/overview?metric=demand&hours_ago=0`                       | Regional demand, change, or interchange snapshot                                                       |
| `/grid/detail?respondent=NYIS`                                   | Demand, forecast, prior day, generation, interchange, fuels; up to five repeated respondent parameters |
| `/weather`                                                       | Five-city hourly observations, latest reports, next 48 forecast hours                                  |

Historical endpoints accept paired offset-aware `start` and `end` parameters:
inclusive start, exclusive end, no future end, maximum 90 elapsed days. Default:
trailing 24 hours. Decimal values remain strings in JSON. Browser conversions are
for chart display; the inspector and API preserve exact values.

Map geometry and ECharts are vendored. No map keys, tile servers, or third-party
browser requests are required. Asset provenance is in
`src/data_platform/dashboard/static/analytics/ATTRIBUTION.md`.

## Response cache

Active dashboard pages check the API every 60 seconds. A valid cached response returns
immediately; a missing or expired response waits for a fresh database query.

After a configured Airflow Gold build succeeds:

1. It sends a PostgreSQL notification for its Gold schema.
2. The dashboard clears **all** cached responses, including custom selections.
3. After a ten-second delay to combine nearby events, one worker preloads the
   default seven-day Overview, Research, USA Grid (NYIS), and Weather responses.

Custom selections rebuild on their next request. If an update arrives during a
query, it retries before returning its result. The worker also clears and
warms the cache on startup, reconnection, every 15 minutes, and UTC hour changes.
Notification failures do not fail Airflow builds; periodic warming is the fallback.
A visitor arriving before warming finishes may still wait for queries.

| Setting | Default | Meaning |
| --- | --- | --- |
| `ANALYTICS_WARM_CACHE` | `true` in Compose | Set in `.env`. `false` disables the listener and proactive warming; on-demand caching remains. Outside Compose, warming is off unless explicitly enabled. |
| `ResponseCache.ttl` | 900 seconds | Cached responses expire after 15 minutes. |
| `ResponseCache.max_bytes` / `max_entries` | 16 MiB / 128 | Per-process storage limits; least recently used responses are evicted first. |
| `ResponseCache.max_entry_bytes` | 2 MiB | Larger responses are served without caching. |

Only `ANALYTICS_WARM_CACHE` is an environment setting; other values are code
defaults. Builds run one at a time; identical requests share a build. The 16 MiB
budget covers cached response bodies, excluding query memory and Python overhead.
The dashboard container retains its 256 MiB limit.

## Code organization

The API and bounded read-only queries live in `dashboard/analytics.py`. Raw column
metadata and cutoff-safe engineered signals live in `features.py` and
`research_signals.py`. Each frontend page has its own renderer, with shared DOM,
formatting, and chart lifecycle helpers in `common.js`. Research chart options are
in `research-charts.js`; statistics and grouping stay in `research-math.js`.

## Verification

Use a disposable PostgreSQL database; integration tests create temporary schemas
and roles and clean them up afterward.

```sh
TEST_DATABASE_URL=postgresql://user:password@localhost/test_database \
  uv run --no-sync pytest tests/test_analytics.py tests/test_research_signals.py \
  tests/test_demand_context.py tests/test_dashboard.py \
  tests/test_dashboard_security.py tests/test_database.py tests/test_analytics_cache.py \
  tests/test_analytics_warmup.py -q
```

Without `TEST_DATABASE_URL`, database integration checks are skipped.

Browser checks use Playwright and Chrome, with intercepted synthetic responses:

```sh
npm install --prefix /tmp/energy-ui-check playwright@1.58.2
uv run --no-sync uvicorn data_platform.dashboard.app:app --host 127.0.0.1 --port 8098 --lifespan off
```

In another terminal:

```sh
node tests/browser/check_research_math.cjs
NODE_PATH=/tmp/energy-ui-check/node_modules node tests/browser/check_analytics.cjs
```

`--lifespan off` is only for the intercepted browser check. Normal startup requires
viewer credentials. The checks cover responsive layouts, navigation, controls,
research calculations, snapshot columns, pause/resume, and failure retention.
Test screenshots go to `/tmp` and are marked as synthetic; they are separate from
the live screenshots in the user guide. Override `CHROME_PATH` or `ANALYTICS_URL`
when needed.
