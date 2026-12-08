# NYC electricity price spread research

**Thirty minutes before delivery, can we predict how far NYC’s real-time
electricity price will deviate from its day-ahead price?** The study combines
NYISO zonal prices, NYISO system data from EIA-930, and NWS weather at JFK.

Each row has **256 columns**. That includes **3 label columns**,
**157 feature columns**, **95 audit columns**, and the `delivery_hour` key.

## Prediction timeline

Example for a **1:00–2:00 p.m. delivery hour** with a **12:30 p.m. prediction
cutoff**. All times are in New York.

```mermaid
block-beta
    columns 5

    time["Research<br/>timeline"]
    reference["Prior day<br/>11 a.m."]
    cutoff["Prediction cutoff<br/>12:30 p.m."]
    delivery["Delivery<br/>1–2 p.m."]
    evaluation["After delivery"]

    data["Data we<br/>extract"]
    baseline["• Baseline weather forecast<br/>• Baseline demand forecast"]
    features["• Updated weather forecast<br/>• Updated demand forecast<br/>• Day-ahead price at cutoff<br/>• Recent real-time prices<br/>• Recent grid data<br/>• Recent weather observations"]
    hour["• Target hour for both prices"]
    outcome["• Latest real-time price<br/>• Latest day-ahead price<br/>• Evaluation spread"]

    reference --> cutoff
    cutoff --> delivery
    delivery --> evaluation

    classDef rowLabel fill:#F8FAFC,stroke-width:0px,color:#0F172A,font-weight:bold
    classDef baselineStage fill:#DBEAFE,stroke:#2563EB,color:#172554
    classDef predictionStage fill:#FEF3C7,stroke:#B45309,color:#451A03
    classDef deliveryStage fill:#E2E8F0,stroke:#64748B,color:#1E293B
    classDef evaluationStage fill:#DCFCE7,stroke:#15803D,color:#052E16
    class time,data rowLabel
    class reference,baseline baselineStage
    class cutoff,features predictionStage
    class delivery,hour deliveryStage
    class evaluation,outcome evaluationStage
```

The **11 a.m. reference** uses NYISO’s scheduled day-ahead posting deadline.
At **12:30 p.m.**, we use the latest eligible day-ahead price for the target
hour and feature versions the platform has collected and stored by then. The
**evaluation label** is the latest collected real-time price minus the latest
collected day-ahead price for that same hour. Later price corrections can
update the label. The features still reflect the 12:30 p.m. cutoff.

## Research hypotheses

| Hypothesis | What we measure |
| --- | --- |
| Changes in expected weather and demand after the day-ahead market may move prices. | **Forecast revisions.** For the target hour, subtract the forecast available at the day-ahead reference from the forecast available at the prediction cutoff. |
| Surprises in weather or demand relative to day-ahead expectations may move the real-time price away from the day-ahead price. | **Historical forecast errors.** For completed hours, subtract the forecast available 30 minutes before each hour from the matching actual available by 12:30 p.m. These past errors test whether recent misses help predict the next spread. The target hour’s own error becomes known after prediction. |
| Recent weather and grid conditions may help explain the next hour’s price. | **Weather and grid lags.** Use JFK observations and recent NYISO-system demand, generation, fuel mix, and interchange available at 12:30 p.m. |
| Recent prices and price changes may carry into the next hour. | **Price lags.** Use recent completed-hour NYC real-time prices and their hourly changes available at 12:30 p.m. |

For example, the **11:00 a.m.–noon** JFK forecast error uses the forecast
available at **10:30 a.m.** and the matching observation available by
**12:30 p.m.** For forecast revisions, both forecasts describe the **1:00–2:00
p.m.** target hour.

## Scope and sources

`gold.energy_research_features_hourly` contains one row per UTC delivery hour.
The range spans the earliest through latest NYC hour found in either price feed
and includes intervening hours with missing prices. After the delivery hour
and price labels, the feature groups follow the order of the dictionary below.
Each series groups its lags from most recent to oldest. The dataset also
includes source identifiers, timestamps, and ingestion run IDs for auditability.

| Data | Scope | Feed and warehouse source |
| --- | --- | --- |
| Electricity prices | NYC zone, NYISO pricing location ID (PTID) `61761` | NYISO P-2A day-ahead and P-4A integrated real-time zonal prices → `gold.nyiso_price_hourly_history`. [NYISO feed guide](nyiso.md) |
| Grid demand, generation, interchange and fuel mix | `NYIS`, the NYISO balancing authority. These are system-wide values used as context for the NYC price zone. | EIA-930 hourly grid monitor → `gold.electricity_{demand,demand_forecast,net_generation,total_interchange}_hourly_history` and `gold.generation_by_fuel_hourly_history`. [EIA-930 feed guide](eia930.md) |
| Weather | `KJFK`, John F. Kennedy International Airport. Observations come from the station. Forecasts come from the NWS grid point for its coordinates. | NWS API → `gold.weather_observation_history` and `gold.weather_forecast_hourly_history`. [NWS feed guide](weather.md) |

## Key terms

| Term | Meaning |
| --- | --- |
| `delivery_hour` | UTC start of the target delivery interval. Joins to NYISO `delivery_hour`. |
| `ptid` | The NYISO pricing location ID. This view emits `61761` for every row. |
| `forecast_as_of` | The prediction time, 30 elapsed minutes before `delivery_hour`. Features for the current decision use versions available by this time. |
| `day_ahead_reference_at` | 11 a.m. New York time on the local calendar day before delivery, stored in UTC. This is the fixed earlier cutoff for forecast comparisons. NYISO generally requires bids by 5 a.m. and day-ahead schedules to be posted by 11 a.m. The reference uses the scheduled deadline. File publication and warehouse collection have their own timestamps. [NYISO tariff §4.2.1.1 and §4.2.5](https://nyisoviewer.etariff.biz/ViewerDocLibrary/MasterTariffs/9FullTariffNYISOMST.pdf#page=123) |
| `day_ahead_at_cutoff_usd_per_mwh` | The target hour's day-ahead clearing **price** available at `forecast_as_of`. It is the price benchmark available when making the prediction. |
| Vintage | A version of a source record. A feature snapshot selects the latest eligible vintage at its specified cutoff. |
| Forecast revision | Later forecast minus earlier forecast for the same delivery hour. Positive means the forecast rose. |
| Forecast error | Actual minus forecast for a completed historical hour. Positive means the forecast was too low. |

The model calculates the day-ahead reference in `America/New_York` and uses UTC
for joins and elapsed-hour lags. The two repeated hours when clocks fall back
remain distinct UTC delivery hours.

## How feature versions are selected

Use the latest version collected and inserted by the relevant cutoff. For NWS
forecasts, the source update must also be at or before that cutoff. A missing
measurement in the selected version stays null. Insertion time is recorded before
the batch commits, so a batch that commits after the cutoff can look available
earlier when reconstructing features later.

Recent actuals must represent completed intervals. For market and EIA series,
lag 1 means the most recent eligible reported hour, lag 2 the next most recent,
and so on. The periods can be nonconsecutive. EIA reports **hour ending**.
Join a UTC hour start to the EIA record ending one hour later. Demand typically
arrives about an hour after its operating hour. Generation, interchange, and
fuel data typically arrive the next day. Weather lags use fixed completed UTC
slots. A station reading collected after the prediction cutoff leaves that slot
blank.
[EIA-930 reporting and availability](https://www.eia.gov/electricity/930-content/about.html)

## Feature dictionary

In the patterns below, `{n}` runs from 1 to 5 unless stated otherwise.

### Market prices

All fields are for NYC PTID `61761` from `nyiso_price_hourly_history`.

| Column | Source and calculation | Research rationale |
| --- | --- | --- |
| `day_ahead_at_cutoff_usd_per_mwh` | Day-ahead `lbmp_usd_per_mwh` for the target hour as of `forecast_as_of`. | The published price benchmark available before delivery. |
| `rt_price_lag_{n}_usd_per_mwh` | Integrated real-time `lbmp_usd_per_mwh` for the five most recent eligible completed delivery hours. | Capture recent market price levels. |
| `rt_price_lag_{n}_change_usd_per_mwh` | Lag `n` price minus lag `n+1` price, for `n=1..4`. Calculate only when their hours are exactly one hour apart. | Capture hourly price momentum, including moves through zero. |

### Grid conditions and demand

All fields use `NYIS` and MWh. The demand, generation, and interchange views
supply their respective `value` and `period` columns. The fuel history supplies
`generation`, `period`, and `fueltype`.

| Column | Calculation | Research rationale |
| --- | --- | --- |
| `demand_lag_{n}_mwh` | Five most recent eligible reported demand hours. | Capture recent changes in grid load. |
| `demand_lag_24h_mwh` | Demand for the interval starting 24 elapsed hours before delivery. The source interval ends 23 elapsed hours before delivery. | Compare load with the same UTC hour one day earlier. |
| `net_generation_lag_{n}_mwh` | Five most recent eligible reported net generation hours. | Describe available generation context. |
| `total_interchange_lag_{n}_mwh` | Five most recent eligible total net interchange hours. EIA's sign is retained. Negative means net inflow, positive means net outflow. | Describe reliance on power flowing between balancing authorities. |
| `fuel_{fuel}_lag_{n}_mwh` | Generation by fuel for five shared reporting periods. An unreported fuel for a period stays null. For example, `fuel_natural_gas_lag_1_mwh`. | Describe which energy sources supplied the grid at each period. |

The fuel suffixes follow dbt's configured EIA codes: `BAT` battery, `COL` coal,
`GEO` geothermal, `NG` natural_gas, `NUC` nuclear, `OES` other_energy_storage,
`OIL` petroleum, `OTH` other, `PS` pumped_storage, `SNB` solar_with_battery,
`SUN` solar, `UES` unknown_energy_storage, `UNK` unknown, `WAT` hydro,
`WNB` wind_with_battery, and `WND` wind.

### Recent observed weather

For each completed hour slot, select the latest eligible observation time at
`KJFK` within that slot. Values come from `weather_observation_history`.

| Column | Source field and units | Research rationale |
| --- | --- | --- |
| `weather_temperature_lag_{n}_c` | `temperature_c`, °C. | Capture local heating and cooling conditions. |
| `weather_dewpoint_lag_{n}_c` | `dewpoint_c`, °C. | Track recent moisture conditions. |
| `weather_relative_humidity_lag_{n}_pct` | `relative_humidity_pct`, percent. | Describe how humid the air was. |
| `weather_wind_speed_lag_{n}_ms` | `wind_speed_ms`, m/s. | Capture local wind conditions. |

### Forecasts and revisions for the target hour

A JFK forecast must start at the target hour and cover the full interval. EIA
load forecasts use the target interval's hour end. Compare snapshots for the
same target, and return a null revision if either value is missing.

| Column | Source and calculation | Research rationale |
| --- | --- | --- |
| `temperature_forecast_c`, `temperature_forecast_day_ahead_c` | JFK `temperature_c` from `weather_forecast_hourly_history` as of the prediction cutoff and day-ahead reference, respectively. | Capture expected temperature at delivery and its earlier forecast level. |
| `temperature_forecast_revision_c` | Cutoff forecast minus day-ahead forecast in °C. | Test whether the predicted hour got warmer or cooler after the reference. |
| `demand_forecast_at_cutoff_mwh`, `demand_forecast_day_ahead_mwh` | `value` from `electricity_demand_forecast_hourly_history` as of the two cutoffs, respectively. | Capture expected system load and its earlier forecast level. |
| `demand_forecast_revision_mwh` | Cutoff forecast minus day-ahead forecast in MWh. | Test whether expected load changed after the reference. |

EIA usually makes the demand forecast for a delivery date available by 11 a.m.
Eastern on the **delivery date**. The prior-day snapshot can be sparse or empty
in this feed. Early hours can also lack a forecast at the 30-minute cutoff.
Keep these gaps visible in coverage results. [EIA-930 data availability](https://www.eia.gov/electricity/930-content/about.html#dataavailability)

### Forecast errors for completed hours

Pair each lagged actual available by the current prediction cutoff with the
forecast available **30 minutes before the start of that lagged hour**. A JFK
forecast must cover the full historical slot. Match the NYIS demand forecast
and actual on the same EIA hour-ending timestamp. An absent input leaves the
error null at its original lag.

| Column | Calculation |
| --- | --- |
| `weather_temperature_lag_{n}_forecast_error_c` | Observed minus forecast temperature in °C. |
| `weather_dewpoint_lag_{n}_forecast_error_c` | Observed minus forecast dew point in °C. |
| `weather_relative_humidity_lag_{n}_forecast_error_pp` | Observed minus forecast humidity in percentage points. |
| `weather_wind_speed_lag_{n}_forecast_error_ms` | Observed minus forecast wind speed in m/s. |
| `demand_lag_{n}_forecast_error_mwh` | Reported minus forecast system demand in MWh. |

The four weather errors and one demand error per lag capture the direction and
size of recent forecast misses. For example, humidity of 64% against a 50%
forecast is a **+14 percentage point** error.

## Dashboard feature engineering

The Engineered features panel covers every input family using changes, revisions,
forecast errors and comparisons. It uses the raw fields above; audit metadata and
realized target-hour outcomes remain in Point in time data.

| Candidate family | Calculation |
| --- | --- |
| Demand change (%) | `100 × (lag 1 − selected lag) / selected lag`; positive baseline required. |
| Generation and net-import changes (GWh) | Generation: `(lag 1 − selected lag) / 1000`; imports reverse the stored interchange sign. |
| Every generation fuel (GWh) | Generation change for all 16 fuel categories, including storage, hydro, nuclear and coal. Unreported categories remain null. |
| Observed weather changes | Temperature and dew point in °C, humidity in percentage points, and wind in m/s; lag 1 minus selected lag. |
| Weather actual − forecast | Historical temperature, dew point, humidity and wind errors, with source lag 1–5 selectable. |
| Demand actual − forecast | Historical demand errors in GWh and as a percentage of the reconstructed forecast, with source lag 1–5 selectable. |
| Forecast revisions | Cutoff minus day-ahead-reference temperature (°C), and percentage demand revision using a positive reference forecast. |
| Expected demand vs previous day (%) | Target-hour cutoff forecast versus actual demand for the same UTC interval 24 elapsed hours earlier. |
| Price change and volatility ($/MWh) | Lag 1 minus selected lag; sample standard deviation of four consecutive hourly price changes. |
| Recent RT vs target day-ahead ($/MWh) | Latest eligible completed-hour RT price minus the target hour’s day-ahead benchmark known at cutoff. These describe different hours; this is not a realized spread. |

Changes compare source lag 1 with lag 2–5, requiring timestamps 1–4 elapsed
hours apart. Forecast errors pair actuals and forecasts for the same historical
hour. All inputs must be available by the prediction cutoff. Missing inputs,
timestamp gaps and nonpositive demand denominators produce null signals.

## Evaluation label and baselines

| Column | Source or calculation |
| --- | --- |
| `label_day_ahead_usd_per_mwh` | Latest collected NYC day-ahead `lbmp_usd_per_mwh` for the delivery hour. |
| `label_real_time_usd_per_mwh` | Latest collected NYC integrated real-time `lbmp_usd_per_mwh` for the delivery hour. |
| `label_spread_usd_per_mwh` | Real-time label minus day-ahead label, in USD/MWh. Positive means real time was higher. Either component missing leaves the spread null. |

If the day-ahead price was $42/MWh at prediction time and was later corrected
to $43/MWh, the feature remains $42. With a $50/MWh real-time price, the label
spread is $7/MWh. Use the label columns for scoring and use prediction-time
versions for inputs. Start with a zero-spread baseline and the latest prior
spread available by the prediction cutoff. Compare market-only inputs with
grid and weather features on a later, held-out period.

Historical backfills use actual collection and insertion times. Use the
two-week NYISO backfill to validate price joins and label coverage. Use
live-collected vintages to measure which features were available at prediction
time and to evaluate the study.

## Build, inspect, and measure coverage

The NYISO DAG refreshes the indexed materialized view after rebuilding price
history. The explorer reads the last completed snapshot during a refresh.

To refresh manually, run from the repository root:

```sh
docker compose run --rm dbt build --select +energy_research_features_hourly
```

Add `--full-refresh` when changing the model SQL so dbt installs the new
definition.

Open **Research-ready → Gold → energy_research_features_hourly** in the data explorer,
or select a few fields for one hour.

```sql
select delivery_hour, day_ahead_at_cutoff_usd_per_mwh,
       rt_price_lag_1_usd_per_mwh, demand_lag_1_mwh,
       weather_temperature_lag_1_forecast_error_c,
       temperature_forecast_revision_c, label_spread_usd_per_mwh
from gold.energy_research_features_hourly
where delivery_hour = timestamptz '2026-11-28 13:00:00+00';
```

Use an inclusive start and exclusive end when counting coverage. The lag-1
counts below measure a usable most recent value per group. To assess complete
five-lag coverage, repeat the counts for each lag and fuel.

```sql
select count(*) as delivery_hours,
       count(label_spread_usd_per_mwh) as labels,
       count(day_ahead_at_cutoff_usd_per_mwh) as day_ahead_features,
       count(rt_price_lag_1_usd_per_mwh) as recent_prices,
       count(demand_lag_1_mwh) as recent_demand,
       count(net_generation_lag_1_mwh) as recent_generation,
       count(total_interchange_lag_1_mwh) as recent_interchange,
       count(fuel_natural_gas_lag_1_mwh) as recent_natural_gas_generation,
       count(weather_temperature_lag_1_c) as recent_temperatures,
       count(temperature_forecast_revision_c) as temperature_revisions,
       count(demand_forecast_at_cutoff_mwh) as cutoff_demand_forecasts,
       count(demand_forecast_revision_mwh) as demand_revisions,
       count(weather_temperature_lag_1_forecast_error_c) as temperature_errors,
       count(weather_dewpoint_lag_1_forecast_error_c) as dewpoint_errors,
       count(weather_relative_humidity_lag_1_forecast_error_pp) as humidity_errors,
       count(weather_wind_speed_lag_1_forecast_error_ms) as wind_errors,
       count(demand_lag_1_forecast_error_mwh) as demand_errors
from gold.energy_research_features_hourly
where delivery_hour >= timestamptz '2026-11-14 05:00:00+00'
  and delivery_hour <  timestamptz '2026-11-28 05:00:00+00';
```
