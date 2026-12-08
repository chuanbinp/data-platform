import {
  mount,
  control,
  el,
  panel,
  chartElement,
  draw,
  lineOptions,
  points,
  fmt,
  time,
  timing,
  number,
  temp,
  tempUnit,
  select,
  table,
  updateQuery,
} from "./common.js";
import { weatherMap } from "./maps.js";

const CITIES = {
  nyc: "New York City",
  albany: "Albany",
  buffalo: "Buffalo",
  rochester: "Rochester",
  syracuse: "Syracuse",
};
const METRICS = {
  temperature_c: ["Temperature", tempUnit],
  relative_humidity_pct: ["Humidity", () => "%"],
  wind_speed_ms: ["Wind", () => "m/s"],
};
const FORECASTS = {
  wind_speed_ms: ["Wind", "m/s"],
  relative_humidity_pct: ["Humidity", "%"],
  precipitation_probability_pct: ["Rain chance", "%"],
};
function metric(label, value, unit, description) {
  return el(
    "div",
    { class: "dashboard-metric" },
    el("span", { text: label }),
    el("strong", {}, value, el("small", { text: unit })),
    el("small", { text: description }),
  );
}
export function renderWeather(data) {
  const query = new URLSearchParams(location.search);
  const city = Object.hasOwn(CITIES, query.get("city"))
    ? query.get("city")
    : "nyc";
  const selectedMetric = Object.hasOwn(METRICS, query.get("metric"))
    ? query.get("metric")
    : "temperature_c";
  const forecastMetric = Object.hasOwn(FORECASTS, query.get("forecast_metric"))
    ? query.get("forecast_metric")
    : "wind_speed_ms";
  const unit = METRICS[selectedMetric][1]();
  const convert = selectedMetric === "temperature_c" ? temp : number;
  const observations = data.observations.filter((row) => row.location === city);
  const forecasts = data.forecasts.filter((row) => row.location === city);
  const latest = data.latest.find((row) => row.location === city);
  const now = Date.now();
  const nextDay = forecasts.filter(
    (row) =>
      Date.parse(row.period) >= now &&
      Date.parse(row.period) < now + 24 * 3600000,
  );
  const temperatures = nextDay
    .map((row) => temp(row.temperature_c))
    .filter((value) => value !== null);
  const range = temperatures.length
    ? `${fmt(Math.min(...temperatures), 0)}–${fmt(Math.max(...temperatures), 0)}`
    : "—";
  const root = el("div", {
    class: "detail-layout weather-dashboard",
  });
  const citySelect = select("weather-city", Object.entries(CITIES), city);
  citySelect.addEventListener("change", () =>
    updateQuery({ city: citySelect.value }),
  );
  const cityChoice = control(
    "City detail",
    citySelect,
    "weather-temperature weather-conditions",
  );
  cityChoice.classList.add("dashboard-area");
  const context = el(
    "section",
    { class: "dashboard-context", "aria-label": "Selected city weather" },
    cityChoice,
    metric(
      "Temperature",
      fmt(temp(latest?.temperature_c), 0),
      tempUnit(),
      "Latest observation",
    ),
    metric(
      "Humidity",
      fmt(latest?.relative_humidity_pct, 0),
      "%",
      "Latest observation",
    ),
    metric("Wind", fmt(latest?.wind_speed_ms), "m/s", "Latest observation"),
    metric(
      "Next 24h",
      range,
      tempUnit(),
      temperatures.length === 24
        ? "Forecast low / high"
        : temperatures.length
          ? "Partial forecast"
          : "Forecast unavailable",
    ),
  );

  const geographic = panel(
    `${METRICS[selectedMetric][0]} by station`,
    "Latest observations",
  );
  geographic.id = "weather-map";
  const info = el("button", {
    type: "button",
    class: "chart-info-button",
    popovertarget: "weather-notes",
    text: "ⓘ",
    "aria-label": "Station readings and data notes",
    title: "Station readings and data notes",
  });
  const map = chartElement(
    "New York State station observations; station readings are available in data notes",
  );
  geographic.append(
    map,
    el("p", {
      class: "panel-note grid-map-caption",
      text: "Select a city for its forecast",
    }),
  );
  const comparison = panel(
    `${METRICS[selectedMetric][0]} history`,
    "All five cities · selected history period",
  );
  comparison.id = "weather-comparison";
  const metricSelect = select(
    "weather-metric",
    Object.entries(METRICS).map(([key, [label]]) => [key, label]),
    selectedMetric,
  );
  metricSelect.addEventListener("change", () =>
    updateQuery({ metric: metricSelect.value }),
  );
  const comparisonControl = control(
    "Map & history metric",
    metricSelect,
    "weather-map weather-comparison",
  );
  comparisonControl.classList.add("compact-chart-control");
  const statewide = el(
    "section",
    {
      class: "weather-section",
      "aria-labelledby": "weather-statewide-heading",
    },
    el(
      "div",
      { class: "weather-section-toolbar" },
      el(
        "div",
        {},
        el("h2", { id: "weather-statewide-heading", text: "Across New York" }),
        el("p", { text: "Compare all five cities" }),
      ),
      el("div", { class: "weather-section-actions" }, comparisonControl, info),
    ),
    el("div", { class: "weather-chart-pair" }, geographic, comparison),
  );
  const comparisonChart = chartElement(
    "Observed weather across all five cities",
  );
  comparison.append(comparisonChart);
  const forecast = panel(`${CITIES[city]} temperature`, "Observed + next 48h");
  forecast.id = "weather-temperature";
  const temperatureChart = chartElement(
    "Selected city observed and forecast temperature",
  );
  forecast.append(temperatureChart);
  const hasObservations = forecastMetric !== "precipitation_probability_pct";
  const conditions = panel(
    `${CITIES[city]} ${FORECASTS[forecastMetric][0].toLowerCase()}`,
    hasObservations ? "Observed + next 48h" : "Forecast · next 48h",
  );
  conditions.id = "weather-conditions";
  const forecastSelect = select(
    "weather-forecast-metric",
    Object.entries(FORECASTS).map(([key, [label]]) => [key, label]),
    forecastMetric,
  );
  forecastSelect.addEventListener("change", () =>
    updateQuery({ forecast_metric: forecastSelect.value }),
  );
  const forecastControl = control(
    "Weather metric",
    forecastSelect,
    "weather-conditions",
  );
  forecastControl.classList.add("compact-chart-control");
  conditions.querySelector(".panel-heading").append(forecastControl);
  const conditionsChart = chartElement(
    `${CITIES[city]} ${FORECASTS[forecastMetric][0].toLowerCase()} ${hasObservations ? "observations and forecast" : "forecast"}`,
  );
  conditions.append(conditionsChart);

  const close = el("button", {
    type: "button",
    popovertarget: "weather-notes",
    popovertargetaction: "hide",
    text: "Close",
  });
  const notes = el(
    "div",
    {
      id: "weather-notes",
      popover: "auto",
      class: "data-notes",
      role: "dialog",
      "aria-label": "Weather data notes",
    },
    el(
      "div",
      { class: "panel-heading" },
      el("h2", { text: "Station readings" }),
      close,
    ),
    el("p", {
      text: "Map: latest station readings · history: hourly readings · gaps: missing data",
    }),
    el("p", {
      text: `${timing("Observed", latest?.period)} · ${timing("Forecast updated", forecasts[0]?.source_updated_at)}`,
    }),
    table(
      ["City", "Station", "Temperature", "Humidity", "Wind", "Observed"],
      Object.entries(CITIES).map(([code, name]) => {
        const row = data.latest.find((item) => item.location === code) || {};
        return [
          name,
          row.station_id,
          `${fmt(temp(row.temperature_c))}${tempUnit()}`,
          `${fmt(row.relative_humidity_pct)}%`,
          `${fmt(row.wind_speed_ms)} m/s`,
          time(row.period, true),
        ];
      }),
    ),
  );
  const cityDetail = el(
    "section",
    {
      class: "weather-section weather-city-section",
      "aria-label": `${CITIES[city]} detail`,
    },
    el(
      "div",
      { class: "weather-city-context" },
      context,
      el("p", {
        class: "weather-source-time",
        text: `${latest?.station_id || "Station unavailable"} · ${timing("Observed", latest?.period)}`,
      }),
    ),
    el("div", { class: "weather-chart-pair" }, forecast, conditions),
  );
  root.append(statewide, cityDetail, notes);
  mount(root);
  weatherMap(map, data.latest, selectedMetric, (code) =>
    updateQuery({ city: code }),
  );
  const comparisonOptions = lineOptions(
    Object.entries(CITIES).map(([code, name]) => ({
      name,
      data: points(
        data.observations.filter((row) => row.location === code),
        selectedMetric,
        "period",
        convert,
      ),
    })),
    unit,
  );
  if (selectedMetric === "relative_humidity_pct")
    Object.assign(comparisonOptions.yAxis, { min: 0, max: 100, scale: false });
  else if (selectedMetric === "wind_speed_ms") comparisonOptions.yAxis.min = 0;
  draw(comparisonChart, comparisonOptions);
  draw(
    temperatureChart,
    lineOptions(
      [
        {
          name: "Observed",
          data: points(observations, "temperature_c", "period", temp),
        },
        {
          name: "Forecast",
          dashed: true,
          data: points(forecasts, "temperature_c", "period", temp),
        },
      ],
      tempUnit(),
    ),
  );
  const conditionsOptions = lineOptions(
    [
      ...(hasObservations
        ? [
            {
              name: "Observed",
              data: points(observations, forecastMetric, "period"),
            },
          ]
        : []),
      {
        name: "Forecast",
        dashed: true,
        data: points(forecasts, forecastMetric, "period"),
      },
    ],
    FORECASTS[forecastMetric][1],
  );
  conditionsOptions.yAxis.min = 0;
  if (FORECASTS[forecastMetric][1] === "%")
    Object.assign(conditionsOptions.yAxis, { max: 100, scale: false });
  draw(conditionsChart, conditionsOptions);
}
