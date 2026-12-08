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
  tests/test_dashboard_security.py tests/test_database.py -q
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
