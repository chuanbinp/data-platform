import {
  mount,
  control,
  $,
  el,
  panel,
  chartElement,
  draw,
  lineOptions,
  points,
  fmt,
  signed,
  timing,
  temp,
  tempUnit,
  number,
  navigate,
} from "./common.js";
import { gridMap, weatherMap, gridLink, cityLink } from "./maps.js";
import {
  GRID_TITLE,
  GRID_DESCRIPTION,
  GRID_METRICS,
  gridHourControl,
  gridRankings,
} from "./grid-controls.js";

const cities = [
  ["nyc", "New York City", "KJFK"],
  ["albany", "Albany", "KALB"],
  ["buffalo", "Buffalo", "KBUF"],
  ["rochester", "Rochester", "KROC"],
  ["syracuse", "Syracuse", "KSYR"],
];
function sparkRange() {
  const end = new Date();
  end.setUTCMinutes(0, 0, 0);
  return { start: end.getTime() - 24 * 3600000, end: end.getTime() };
}
function sparkOptions(trend, color, zero = false) {
  const range = sparkRange();
  return {
    animation: false,
    tooltip: { show: false },
    grid: { left: 2, right: 2, top: 3, bottom: 3 },
    xAxis: {
      type: "time",
      show: false,
      min: range.start,
      max: range.end,
    },
    yAxis: { type: "value", show: false, scale: !zero },
    series: [
      {
        name: trend.name,
        silent: true,
        emphasis: { disabled: true },
        type: zero ? "bar" : "line",
        ...(zero ? { barMaxWidth: 2 } : {}),
        data: trend.data,
        connectNulls: false,
        showSymbol: false,
        symbolSize: 4,
        lineStyle: { width: 1.5, color },
        itemStyle: {
          color: zero
            ? (point) => (point.value[1] < 0 ? "#bd604d" : color)
            : color,
        },
        ...(zero
          ? {
              markLine: {
                silent: true,
                symbol: "none",
                label: { show: false },
                lineStyle: { color: "#aab6c3", width: 1 },
                data: [{ yAxis: 0 }],
              },
            }
          : {}),
      },
    ],
  };
}
// Retain missing hours as gaps in every sparkline.
function hourlySeries(rows, field, periodField = "period", absolute = false) {
  const range = sparkRange();
  const byHour = new Map(
    (rows || []).map((row) => [
      Date.parse(row[periodField]),
      number(row[field]),
    ]),
  );
  const result = [];
  for (let hour = range.start; hour < range.end; hour += 3600000) {
    const value = byHour.get(hour) ?? null;
    result.push([hour, absolute && value !== null ? Math.abs(value) : value]);
  }
  return result;
}
function card({
  label,
  value,
  unit,
  supporting,
  description,
  group,
  trend,
  zero = false,
}) {
  const node = chartElement(
    `${label} trend over the last 24 hours`,
    "metric-sparkline",
  );
  const item = el(
    "article",
    { class: `metric-card metric-${group}` },
    el("div", { class: "metric-label", text: label }),
    el(
      "div",
      { class: "metric-card-body" },
      el(
        "strong",
        { class: "metric-value" },
        fmt(value, unit === "%" ? 2 : 1),
        el("small", { text: unit }),
      ),
      node,
    ),
    el("div", { class: "metric-support", text: supporting }),
    el("footer", { text: description }),
  );
  const color = {
    market: "#087f70",
    variability: "#886ba1",
    demand: "#6587ac",
  }[group];
  return { item, node, options: sparkOptions(trend, color, zero) };
}
export function renderOverview(data, onGridMetric) {
  const root = el("div", { class: "overview-layout" });
  const market = data.market;
  const latest = market.latest || {};
  const cards = el("div", { class: "metric-cards" });
  const priceTime = latest.delivery_hour
    ? timing("Delivery", latest.delivery_hour)
    : "No matched completed hour";
  const periodLabel = `Selected ${$("period").selectedOptions[0].textContent.toLowerCase()}`;
  const metricCards = [
    card({
      label: "NYC real-time price",
      value: latest.label_real_time_usd_per_mwh,
      unit: "$/MWh",
      supporting: `Day-ahead: $${fmt(latest.label_day_ahead_usd_per_mwh)}/MWh`,
      description: priceTime,
      group: "market",
      trend: {
        name: "Real-time",
        data: hourlySeries(
          data.market_trend,
          "label_real_time_usd_per_mwh",
          "delivery_hour",
        ),
      },
    }),
    card({
      label: "NYC price spread",
      value: latest.label_spread_usd_per_mwh,
      unit: "$/MWh",
      supporting: "RT − DA",
      description: priceTime,
      group: "market",
      trend: {
        name: "Price spread",
        data: hourlySeries(
          data.market_trend,
          "label_spread_usd_per_mwh",
          "delivery_hour",
        ),
      },
      zero: true,
    }),
    card({
      label: "Average absolute spread",
      value: market.summary.mean_absolute_spread,
      unit: "$/MWh",
      supporting: periodLabel,
      description: "24h absolute spread trend",
      group: "variability",
      trend: {
        name: "Absolute spread",
        data: hourlySeries(
          data.market_trend,
          "label_spread_usd_per_mwh",
          "delivery_hour",
          true,
        ),
      },
    }),
  ];
  const demand = data.demand || { latest: {}, trend: [] };
  for (const [code, label] of [
    ["US48", "Lower 48 demand"],
    ["NYIS", "NYISO demand"],
    ["share", "NYISO / Lower 48 demand"],
  ]) {
    const row = demand.latest[code] || {};
    const share = code === "share";
    const change = number(share ? row.change_pp : row.change_pct);
    metricCards.push(
      card({
        label,
        value: row.value,
        unit: share ? "%" : "GWh",
        supporting:
          change === null
            ? "24h change unavailable"
            : `${signed(change, share ? 2 : 1)}${share ? " pp" : "%"} vs 24h ago`,
        description: timing("Hour ending", row.period),
        group: "demand",
        trend: { name: label, data: hourlySeries(demand.trend, code) },
      }),
    );
  }
  for (const { item } of metricCards) cards.append(item);
  root.append(cards);
  const prices = panel(
    "NYC electricity market",
    "Latest collected prices · USD/MWh",
    navigate("/analytics/market"),
  );
  prices.classList.add("overview-market");
  const priceChart = chartElement(
    "NYC real-time and day-ahead price history",
    "price-chart",
  );
  const spreadChart = chartElement(
    "NYC real-time minus day-ahead spread history",
    "spread-chart",
  );
  prices.append(
    priceChart,
    spreadChart,
    el("p", {
      class: "panel-note",
      text: "Positive spread = RT > DA · gaps = missing prices",
    }),
  );
  root.append(prices);

  const grid = panel(GRID_TITLE, GRID_DESCRIPTION, navigate("/analytics/grid"));
  grid.classList.add("overview-grid");
  const selector = el(
    "select",
    { "aria-label": "Map metric" },
    ...GRID_METRICS.map(([value, text]) => el("option", { value, text })),
  );
  selector.value = data.grid.metric;
  selector.addEventListener("change", () => onGridMetric(selector.value));
  selector.setAttribute(
    "aria-controls",
    "overview-grid-map overview-grid-ranking",
  );
  grid.append(
    el(
      "div",
      { class: "overview-grid-controls" },
      control(
        "Map metric",
        selector,
        "overview-grid-map overview-grid-ranking",
      ),
      gridHourControl(data.grid, "overview-grid-map overview-grid-ranking"),
    ),
  );
  const map = chartElement(
    "USA regional electricity map; equivalent values listed below",
  );
  map.id = "overview-grid-map";
  const rankings = gridRankings(data.grid, "overview-grid-ranking");
  grid.append(
    el("div", { class: "overview-grid-body" }, map, rankings),
    el("p", {
      class: "panel-note",
      text: timing("Hour ending", data.grid.period),
    }),
  );

  const weather = panel(
    "New York weather",
    "Five airport stations · observations and latest forecasts",
    navigate("/analytics/weather"),
  );
  weather.classList.add("overview-weather");
  const weatherBody = el("div", { class: "weather-body" });
  const stateMap = chartElement(
    "New York State weather map; city observations listed alongside",
  );
  const list = el("div", { class: "city-list" });
  const sparklines = [];
  const forecastEnd = Date.now() + 24 * 3600000;
  for (const [city, name, station] of cities) {
    const row = data.weather.latest.find((item) => item.location === city);
    const forecasts = data.weather.forecasts.filter(
      (item) => item.location === city && Date.parse(item.period) < forecastEnd,
    );
    const temperatures = forecasts
      .map((item) => temp(item.temperature_c))
      .filter((value) => value !== null);
    const range = temperatures.length
      ? `L ${fmt(Math.min(...temperatures), 0)}° / H ${fmt(Math.max(...temperatures), 0)}°${temperatures.length < 24 ? " · partial" : ""}`
      : "Forecast unavailable";
    const sparkline = chartElement(
      `${name}: recent and forecast temperature`,
      "city-sparkline",
    );
    sparklines.push({ node: sparkline, city });
    const conditions = `${range} · RH ${fmt(row?.relative_humidity_pct, 0)}% · wind ${fmt(number(row?.wind_speed_ms) === null ? null : Number(row.wind_speed_ms) * 2.23694)} mph`;
    const observedAt = `${station} · ${timing("Observed", row?.period)}`;
    list.append(
      el(
        "a",
        { class: "city-summary", href: cityLink(city) },
        el("strong", { text: name, title: name }),
        sparkline,
        el("span", {
          class: "city-temp",
          text: `${fmt(temp(row?.temperature_c), 0)}${tempUnit()}`,
        }),
        el("small", {
          class: "city-conditions",
          text: conditions,
          title: conditions,
        }),
        el("small", {
          class: "city-observed-at",
          text: observedAt,
          title: observedAt,
        }),
      ),
    );
  }
  const threshold = `${fmt(temp(15), 0)}${tempUnit()}`;
  const legend = el(
    "div",
    { class: "weather-legend", "aria-label": "Observed temperature colors" },
    el("span", { class: "weather-key cool", text: `Below ${threshold}` }),
    el("span", { class: "weather-key warm", text: `${threshold} and above` }),
    el("span", { class: "weather-key missing", text: "Unavailable" }),
  );
  weatherBody.append(
    el("div", { class: "weather-map-column" }, stateMap, legend),
    list,
  );
  weather.append(weatherBody);
  root.append(weather, grid);

  const signals = panel(
    "Forecast changes & surprises",
    "Revisions: cutoff − day-ahead · errors: actual − forecast",
    navigate("/analytics/market"),
  );
  const snapshot = market.snapshot || {};
  const signalList = el("div", { class: "signal-list" });
  for (const [title, value, before, after, unit, source] of [
    [
      "Temperature revision",
      snapshot.temperature_forecast_revision_c,
      snapshot.temperature_forecast_day_ahead_c,
      snapshot.temperature_forecast_c,
      "°C",
      snapshot.delivery_hour,
    ],
    [
      "Demand revision",
      snapshot.demand_forecast_revision_mwh,
      snapshot.demand_forecast_day_ahead_mwh,
      snapshot.demand_forecast_at_cutoff_mwh,
      "MWh",
      snapshot.delivery_hour,
    ],
    ...[
      "weather_temperature_lag_1_forecast_error_c",
      "demand_lag_1_forecast_error_mwh",
    ].map((name, index) => {
      const row = market.errors?.find((item) => item.feature === name) || {};
      return [
        index ? "Demand actual − forecast" : "Temperature actual − forecast",
        row.error,
        row.forecast,
        row.actual,
        row.unit || (index ? "MWh" : "°C"),
        row.source_hour,
      ];
    }),
  ]) {
    signalList.append(
      el(
        "div",
        { class: "signal-row" },
        el("strong", { text: title }),
        el("span", {
          class: `signal-value ${number(value) === null ? "" : Number(value) < 0 ? "negative" : "positive"}`,
          text: `${signed(value)} ${unit}`,
        }),
        el("small", {
          text: `${fmt(before)} → ${fmt(after)} ${unit} · ${timing(title.endsWith("revision") ? "Delivery" : title.startsWith("Demand") ? "Hour ending" : "Observed", source)}`,
        }),
      ),
    );
  }
  signals.append(
    signalList,
    el("p", {
      class: "panel-note",
      text: timing("Prediction cutoff", snapshot.forecast_as_of),
    }),
  );
  root.append(signals);
  mount(root);
  for (const { node, options } of metricCards) draw(node, options);
  const priceInstance = draw(
    priceChart,
    lineOptions(
      [
        {
          name: "Real-time",
          data: points(market.rows, "label_real_time_usd_per_mwh"),
        },
        {
          name: "Day-ahead",
          data: points(market.rows, "label_day_ahead_usd_per_mwh"),
        },
      ],
      "$/MWh",
    ),
  );
  const spreadInstance = draw(
    spreadChart,
    lineOptions(
      [
        {
          name: "RT − DA spread",
          data: points(market.rows, "label_spread_usd_per_mwh"),
        },
      ],
      "$/MWh",
      { bars: true, compact: true },
    ),
  );
  priceInstance.group = spreadInstance.group = "overview-prices";
  echarts.connect("overview-prices");
  const sparkValues = [...data.weather.observations, ...data.weather.forecasts]
    .filter(
      (row) => Math.abs(Date.parse(row.period) - Date.now()) <= 12 * 3600000,
    )
    .map((row) => temp(row.temperature_c))
    .filter((value) => value !== null);
  const sparkMin = sparkValues.length ? Math.min(...sparkValues) - 1 : 0;
  const sparkMax = sparkValues.length ? Math.max(...sparkValues) + 1 : 1;
  for (const { node, city } of sparklines) {
    const observed = data.weather.observations.filter(
      (row) =>
        row.location === city &&
        Date.parse(row.period) >= Date.now() - 12 * 3600000,
    );
    const forecast = data.weather.forecasts.filter(
      (row) =>
        row.location === city &&
        Date.parse(row.period) < Date.now() + 12 * 3600000,
    );
    draw(node, {
      silent: true,
      grid: { left: 1, right: 1, top: 2, bottom: 2 },
      xAxis: { type: "time", show: false },
      yAxis: { type: "value", show: false, min: sparkMin, max: sparkMax },
      series: [
        {
          type: "line",
          data: observed.map((row) => [
            Date.parse(row.period),
            temp(row.temperature_c),
          ]),
          showSymbol: false,
          lineStyle: { width: 1.5 },
        },
        {
          type: "line",
          data: forecast.map((row) => [
            Date.parse(row.period),
            temp(row.temperature_c),
          ]),
          showSymbol: false,
          lineStyle: { width: 1.5, type: "dashed" },
        },
      ],
    });
  }
  gridMap(
    map,
    data.grid,
    (code) => {
      location.href = gridLink(code);
    },
    true,
  );
  weatherMap(stateMap, data.weather.latest, "temperature_c", (city) => {
    location.href = cityLink(city);
  });
}
