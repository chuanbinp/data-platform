# Energy analytics

Understand NYC electricity prices in the context of US power demand and New York
weather. Start with the latest market picture, explore changes, and inspect the
data behind each research signal.

[Open the dashboard locally](http://localhost:8080/) after starting the platform.
Screenshots below show collected data from a local run; values change as sources update.

## Read the market at a glance

**Overview** brings prices, grid conditions and weather onto one screen. See the
real-time price, its difference from day-ahead, and the typical size of that
spread. Compare NYISO demand with Lower 48 demand—and see New York’s share of
the total rather than two isolated numbers.

Small 24-hour trends and demand changes put each headline in context. From there,
open the market, grid or weather view to investigate further.

![Overview with six headline metrics, price history, New York weather, a US grid map and forecast changes.](screenshots/analytics-overview.png)

## Find where grid conditions differ

**USA Grid** maps demand, 24-hour demand changes and net interchange. Rankings
surface the largest positive and negative regional values; the hour control lets
you step back through the latest six reported hours.

Select an area to compare demand with its forecast and the prior day, examine its
generation mix, and track imports or exports. Add other areas for side-by-side
demand comparisons. Lower 48 demand stays visible as a national reference.

![USA Grid with a separate Lower 48 demand summary, regional interchange rankings, demand comparisons, fuel mix and supply flows.](screenshots/analytics-usa-grid.png)

## Put weather in context

**NY Weather** compares New York City, Albany, Buffalo, Rochester and Syracuse.
Use the station map and history to see differences across the state, then select
a city for observed temperature, wind and humidity alongside the next 48 hours of
forecasts. Rain chance is available as a forecast.

![NY Weather showing five stations, statewide history, city readings and observed-versus-forecast charts.](screenshots/analytics-weather.png)

## Turn price movements into research questions

**Research → Spread** connects market outcomes with engineered signals:

- **Spread:** how far did real-time price move above or below day-ahead?
- **Direction:** when was real-time price higher than day-ahead?
- **Large deviations:** what accompanied the largest absolute spreads in this window?

Explore demand and generation changes, fuel mix, weather changes, forecast
revisions and misses, and recent price dynamics. Compare source lags, switch
between relationships and history, and zoom into a cluster or an unusual hour.
Large deviations highlights positive and negative extremes separately; an optional
**Event rate** view shows how frequently they occurred across feature values.

![Research showing market prices and spreads beside individual-hour engineered-feature relationships, with large deviations highlighted.](screenshots/analytics-spread.png)

**Follow a signal back to its inputs.** History tooltips show the values used in
each calculation. **Point in time data** exposes the stored snapshot, forecast
errors and audit timestamps for a selected delivery hour, with a link to its rows
in **Data Explorer**.

Research inputs must be known 30 minutes before delivery, so you can inspect the
evidence available at that decision time. These charts support hypothesis
exploration; association alone does not establish predictive value.
See the [research data definitions](data/energy-research.md) for calculation rules.

## See when patterns repeat

**Research → Seasonality** shows spread by date and hour, hour of day, and weekday.
The hourly and weekday profiles include the median and middle 50% of observations,
so you can distinguish a typical pattern from a wide range of outcomes. Hover for
exact values and sample counts to judge how much history supports a pattern.

![Seasonality with a date-by-hour spread heatmap, an hourly median and distribution ribbon, and weekday medians with distribution whiskers.](screenshots/analytics-seasonality.png)

## Keep exploration simple

Choose **24 hours, 7 days, 30 days or 90 days** for historical charts and period
statistics. Headline mini trends always show the last 24 hours; maps, latest values
and forecasts use their own source times. Missing reports remain gaps.

The dashboard refreshes every 60 seconds. Pause it while investigating, refresh
on demand, or change the timezone and temperature units. On mobile, the same views
stack vertically and preferences sit under **Settings**. All data access is read-only.

<details>
<summary>See the mobile overview</summary>

<img src="screenshots/analytics-mobile.png" alt="Mobile overview with compact refresh controls, history settings and six headline tiles with 24-hour trends." width="320" />

</details>

For API endpoints and local checks, see the [developer reference](analytics-development.md).
