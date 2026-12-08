import {
  renderResearchGuide,
  renderPointInTimeData,
} from "./research-pages.js";
import { renderSeasonality } from "./seasonality.js";
import {
  timeAxes,
  fitAxis,
  zoomable,
  deviationOptions,
  relationshipOptions,
} from "./research-charts.js";
import {
  correlation,
  marketMetrics,
  outcomeBins,
  tailThreshold,
  targetValue,
} from "./research-math.js";

import {
  mount,
  setResearchPage,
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
  select,
  updateQuery,
  api,
  rangeParams,
} from "./common.js";

// The main card exposes engineered signals; the inspector retains all raw inputs.
const TOPICS = [
  {
    group: "Grid",
    label: "Demand & supply changes",
  },
  {
    group: "Fuel",
    label: "Generation mix changes",
  },
  {
    group: "Weather",
    label: "Weather changes",
  },
  {
    group: "Forecasts",
    label: "Forecast revisions",
  },
  {
    group: "Forecast errors",
    label: "Recent surprises",
  },
  {
    group: "Market",
    label: "Price dynamics",
  },
];
const LEGACY_SIGNALS = {
  demand_lag_1_mwh: "demand_change_pct",
  net_generation_lag_1_mwh: "generation_change_gwh",
  total_interchange_lag_1_mwh: "net_import_change_gwh",
  fuel_natural_gas_lag_1_mwh: "gas_generation_change_gwh",
  fuel_wind_lag_1_mwh: "wind_generation_change_gwh",
  fuel_solar_lag_1_mwh: "solar_generation_change_gwh",
  temperature_forecast_revision_c: "temperature_revision_c",
  demand_lag_1_forecast_error_mwh: "demand_forecast_error_pct",
  rt_price_lag_1_change_usd_per_mwh: "price_change_usd_per_mwh",
};
function topicSignals(topic, catalog) {
  return catalog
    .filter((feature) => feature.group === topic.group)
    .map((feature) => [feature.name, feature.label]);
}
function selectedSignal(catalog, requested) {
  const name = LEGACY_SIGNALS[requested] || requested;
  const feature = catalog.find((item) => item.name === name) || catalog[0];
  const topic = TOPICS.find((item) => item.group === feature.group);
  return {
    topic,
    signals: topicSignals(topic, catalog),
    feature,
  };
}
function lagControl({ id, label, lags, selected, param, format }) {
  if (!lags.length) return null;
  const input = select(
    id,
    lags.map((lag) => [String(lag), format(lag)]),
    String(selected),
  );
  input.addEventListener("change", () => updateQuery({ [param]: input.value }));
  const field = control(label, input, "research-visual");
  field.classList.add("compact-chart-control");
  return field;
}
function tabBar(label, choices, selected, key, controls) {
  const bar = el("div", {
    class: "market-tabs",
    role: "tablist",
    "aria-label": label,
  });
  for (const [value, text] of choices) {
    const button = el("button", {
      type: "button",
      role: "tab",
      id: `${key}-${value}`,
      text,
      "aria-selected": String(selected === value),
      "aria-controls": controls,
      tabindex: selected === value ? "0" : "-1",
    });
    button.addEventListener("click", () => updateQuery({ [key]: value }));
    button.addEventListener("keydown", (event) => {
      const index = choices.findIndex(([item]) => item === value);
      const next = {
        ArrowRight: (index + 1) % choices.length,
        ArrowLeft: (index + choices.length - 1) % choices.length,
        Home: 0,
        End: choices.length - 1,
      }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      bar.children[next].focus();
      bar.children[next].click();
    });
    bar.append(button);
  }
  return bar;
}

export async function renderMarket(
  market,
  catalog,
  snapshotData,
  signal,
  signalCatalog,
) {
  const query = new URLSearchParams(location.search);
  const requestedSection =
    query.get("section") === "method" ? "data" : query.get("section");
  const section = ["research", "seasonality", "data", "guide"].includes(
    requestedSection,
  )
    ? requestedSection
    : query.has("delivery_hour") ||
        (catalog.some((item) => item.name === query.get("feature")) &&
          !LEGACY_SIGNALS[query.get("feature")])
      ? "data"
      : "research";
  const root = el("div", {
    class: `detail-layout simple-market market-${section}`,
  });
  setResearchPage(section);
  const content = el("div", {
    id: "market-content",
    class: "market-content",
    role: "region",
    "aria-labelledby": `section-${section}`,
  });
  root.append(content);
  if (section === "seasonality") {
    renderSeasonality(market, root, content);
    return;
  }
  if (section === "guide") {
    renderResearchGuide(root, content);
    return;
  }
  if (section === "data") {
    renderPointInTimeData(snapshotData, catalog, market, root, content);
    return;
  }
  const {
    topic,
    signals,
    feature: catalogFeature,
  } = selectedSignal(signalCatalog, query.get("feature"));
  const params = rangeParams();
  params.set("feature", catalogFeature.name);
  const selectedLag = (key, choices, fallback) => {
    const requested = Number(query.get(key));
    return choices.includes(requested) ? requested : fallback;
  };
  const comparisonLag = selectedLag(
    "comparison_lag",
    catalogFeature.comparison_lags,
    2,
  );
  const observationLag = selectedLag(
    "observation_lag",
    catalogFeature.observation_lags,
    1,
  );
  if (catalogFeature.comparison_lags.length)
    params.set("comparison_lag", comparisonLag);
  if (catalogFeature.observation_lags.length)
    params.set("observation_lag", observationLag);
  const history = await api("research/history", params, signal);
  const feature = history.feature;
  const label = feature.label;
  const rows = history.rows;
  const target = ["spread", "direction", "large_deviations"].includes(
    query.get("target"),
  )
    ? query.get("target")
    : "spread";
  const historyView = query.get("research_view") === "history";
  const eventRateView =
    target === "large_deviations" && query.get("deviation_view") === "rate";
  const threshold = tailThreshold(
    market.rows.map((row) => row.label_spread_usd_per_mwh),
  );
  const expected =
    (Date.parse(params.get("end")) - Date.parse(params.get("start"))) / 3600000;
  const labels = market.rows.filter(
    (row) => number(row.label_spread_usd_per_mwh) !== null,
  );
  const outcomes = labels
    .map((row) => targetValue(row.label_spread_usd_per_mwh, target, threshold))
    .filter((value) => value !== null);
  const usable = rows.filter((row) => number(row[feature.name]) !== null);
  const pairs = usable
    .filter(
      (row) =>
        targetValue(row.label_spread_usd_per_mwh, target, threshold) !== null,
    )
    .map((row) => [
      Number(row[feature.name]),
      targetValue(row.label_spread_usd_per_mwh, target, threshold),
    ]);
  const questions = {
    spread: "How far does NYC real-time price deviate from day-ahead?",
    direction: "Is NYC real-time price higher than day-ahead?",
    large_deviations: "Which hours have the largest absolute price deviations?",
  };
  const targetTabs = tabBar(
    "Research targets",
    [
      ["spread", "Spread"],
      ["direction", "Direction"],
      ["large_deviations", "Large deviations"],
    ],
    target,
    "target",
    "target-evidence",
  );
  const question = el(
    "section",
    { class: "market-question" },
    targetTabs,
    el("h2", { text: questions[target] }),
  );
  const summary =
    target === "spread"
      ? market.summary.mean_absolute_spread
      : outcomes.length
        ? (outcomes.reduce((sum, value) => sum + value, 0) / outcomes.length) *
          100
        : null;
  const metrics = marketMetrics(market.rows);
  const signedMean =
    metrics.mean === null
      ? "—"
      : `${metrics.mean > 0 ? "+" : metrics.mean < 0 ? "−" : ""}${fmt(Math.abs(metrics.mean))}`;
  const stats = el("div", { class: "market-summary-strip" });
  for (const [title, value, unit, description] of [
    [
      "Average absolute spread",
      fmt(metrics.meanAbsolute),
      "$/MWh",
      "Average size of the real-time minus day-ahead price difference.",
    ],
    [
      "Average spread",
      signedMean,
      "$/MWh",
      "Signed real-time minus day-ahead price difference; positive means real-time prices were higher on average.",
    ],
    [
      "Hours RT > DA",
      fmt(metrics.positiveShare),
      "%",
      "Share of paired-price hours with real-time prices strictly above day-ahead. Zero-spread hours remain in the denominator.",
    ],
    [
      "90th-percentile absolute spread",
      fmt(metrics.p90Absolute),
      "$/MWh",
      metrics.count < 30
        ? "Requires at least 30 completed hours with both prices."
        : "90% of absolute spreads were at or below this value, using linear interpolation.",
    ],
  ])
    stats.append(
      el(
        "div",
        { title: description },
        el("span", { text: title }),
        el("strong", {}, value, el("small", { text: unit })),
      ),
    );
  const evidence = el("div", {
    id: "target-evidence",
    class: "market-evidence",
    role: "tabpanel",
    "aria-labelledby": `target-${target}`,
  });
  const prices = panel(
    "NYC market outcome",
    "RT and DA prices · completed hours",
  );
  const priceChart = chartElement(
    "NYC day-ahead and real-time prices",
    "market-price-lines",
  );
  const spreadChart = chartElement(
    "Real-time minus day-ahead spread",
    "market-spread-bars",
  );
  prices.append(priceChart, spreadChart);
  const missingPrices = Math.max(0, expected - metrics.count);
  prices.append(
    el("p", {
      class: "panel-note market-sample-note",
      text: `${metrics.count} completed hours with both prices${missingPrices ? ` · ${missingPrices} hours missing paired prices` : ""}${metrics.count < 30 ? " · 90th percentile requires 30 hours" : ""}.`,
    }),
  );
  if (target === "large_deviations")
    prices.append(
      el("p", {
        class: "panel-note tail-definition",
        text:
          threshold === null
            ? "Requires 30 completed-hour labels and variation in absolute spread."
            : `Absolute spread ≥ $${fmt(threshold, 2)}/MWh · 90th percentile of this window. Ties included; the share can exceed 10%.`,
      }),
    );

  const research = panel(
    "Engineered features",
    "Inputs known 30 minutes before delivery",
  );
  research.id = "research-explorer";
  const groupSelect = select(
    "research-group",
    TOPICS.map((item) => [item.group, item.label]),
    topic.group,
  );
  groupSelect.addEventListener("change", () =>
    updateQuery({
      feature: topicSignals(
        TOPICS.find((item) => item.group === groupSelect.value),
        signalCatalog,
      )[0][0],
    }),
  );
  const selection = select("research-feature", signals, feature.name);
  selection.addEventListener("change", () =>
    updateQuery({ feature: selection.value, mode: null }),
  );
  const featureChart = chartElement(
    `${label} known before delivery`,
    "signal-history-chart",
  );
  featureChart.id = "research-history";
  const latest = usable.at(-1);
  const changeControl = lagControl({
    id: "research-comparison-lag",
    label: "Compare lag 1 with",
    lags: catalogFeature.comparison_lags,
    selected: comparisonLag,
    param: "comparison_lag",
    format: (lag) => `Lag ${lag} (${lag - 1}h)`,
  });
  const observationControl = lagControl({
    id: "research-observation-lag",
    label: "Historical source lag",
    lags: catalogFeature.observation_lags,
    selected: observationLag,
    param: "observation_lag",
    format: (lag) => `Lag ${lag}`,
  });
  const comparisonControl = observationControl || changeControl;
  const chartActions = el(
    "div",
    { class: "research-chart-actions" },
    comparisonControl,
  );
  const scatterChart = chartElement(`${label} versus selected outcome`);
  scatterChart.id = "research-relationship";
  const signalPanel = el(
    "div",
    {
      id: "research-signal-panel",
      role: "tabpanel",
      "aria-label": "Selected engineered feature",
    },

    el(
      "div",
      { class: "research-selection" },
      control("Feature group", groupSelect, "research-signal-panel"),
      control("Signal", selection, "research-visual"),
    ),
    el("p", {
      class: "research-question",
      text: feature.definition,
    }),
    el(
      "div",
      { class: "research-view-controls" },
      tabBar(
        "Engineered feature views",
        [
          ["relationship", "Relationship"],
          ["history", "History"],
        ],
        historyView ? "history" : "relationship",
        "research_view",
        "research-visual",
      ),
      chartActions,
    ),
  );
  const visual = el("div", {
    id: "research-visual",
    class: "research-visual",
    role: "tabpanel",
    "aria-labelledby": `research_view-${historyView ? "history" : "relationship"}`,
  });
  if (!historyView && target === "large_deviations") {
    const choice = select(
      "deviation-view",
      [
        ["hours", "Individual hours"],
        ["rate", "Event rate"],
      ],
      eventRateView ? "rate" : "hours",
    );
    choice.addEventListener("change", () =>
      updateQuery({ deviation_view: choice.value }),
    );
    const choiceControl = control("Chart", choice, "research-relationship");
    choiceControl.classList.add("compact-chart-control");
    chartActions.append(choiceControl);
  }
  const resetZoom = el("button", {
    type: "button",
    id: "research-reset-zoom",
    text: "Reset zoom",
    "aria-label": "Reset engineered feature chart zoom",
  });
  resetZoom.addEventListener("click", () => {
    const chart = echarts.getInstanceByDom(
      historyView ? featureChart : scatterChart,
    );
    chart?.dispatchAction({
      type: "dataZoom",
      batch: [0, 1].map((dataZoomIndex) => ({
        dataZoomIndex,
        start: 0,
        end: 100,
      })),
    });
  });
  chartActions.append(resetZoom);
  visual.append(historyView ? featureChart : scatterChart);
  signalPanel.append(visual);
  const r = correlation(pairs);
  const bins = outcomeBins(pairs);
  const ageLabel =
    feature.operation === "revision" ? "Forecast age" : "Source age";
  const age = latest
    ? `${ageLabel}: ${fmt(latest.source_age_hours)}h at cutoff.`
    : "";
  const excluded = Object.entries(history.unavailable_reasons || {}).sort(
    (a, b) => b[1] - a[1],
  );
  const missing = usable.length
    ? ""
    : excluded.length
      ? ` ${excluded[0][0]} (${excluded[0][1]} hours).`
      : " No usable input values.";
  let evidenceSummary;
  if (historyView) evidenceSummary = "Hover for inputs and source times.";
  else if (target === "large_deviations" && !eventRateView) {
    evidenceSummary =
      threshold === null
        ? "Individual hours · deviation threshold unavailable."
        : "Highlighted: top 10% by absolute spread in this window · ties included.";
  } else if (target === "spread") {
    evidenceSummary = `Pearson r: ${r === null ? "requires 30 pairs and variation" : fmt(r, 3)}. Descriptive only.`;
  } else {
    evidenceSummary = `Dots at group medians · overall: ${fmt(summary)}% / ${outcomes.length} hours. 30+ pairs required · bins need 5+ pairs.${bins.length === 1 ? " Only one usable group." : ""}`;
  }
  signalPanel.append(
    el("p", {
      class: "panel-note evidence-note",
      text: `${usable.length} usable input hours · ${pairs.length} paired hours · ${evidenceSummary} ${age}${missing}`,
    }),
  );
  research.append(signalPanel);
  evidence.append(prices, research);
  content.append(question, stats, evidence);
  mount(root);
  if (!historyView)
    draw(
      scatterChart,
      zoomable(
        target === "large_deviations" && !eventRateView
          ? deviationOptions(rows, feature, threshold, market.rows)
          : relationshipOptions(
              pairs,
              bins,
              target,
              feature.unit,
              label,
              target === "spread" ? null : summary,
              outcomes.length,
            ),
      ),
    );

  const priceInstance = draw(
    priceChart,
    timeAxes(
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
      "Electricity price ($/MWh)",
    ),
  );
  const spreadOptions = lineOptions(
    [
      {
        name: "RT − DA",
        data: points(market.rows, "label_spread_usd_per_mwh"),
      },
    ],
    "$/MWh",
    { bars: true, compact: true },
  );
  if (target === "large_deviations") {
    spreadOptions.series[0].itemStyle.opacity = 1;
    spreadOptions.series[0].itemStyle.color = (point) =>
      threshold !== null && Math.abs(point.value[1]) >= threshold
        ? point.value[1] < 0
          ? "#bd604d"
          : "#087f70"
        : "#ccd8df";
    if (threshold !== null)
      spreadOptions.series[0].markLine = {
        silent: true,
        symbol: "none",
        label: { show: false },
        lineStyle: { color: "#9979a8", type: "dashed" },
        data: [{ yAxis: threshold }, { yAxis: -threshold }],
      };
  }
  const spreadInstance = draw(
    spreadChart,
    timeAxes(spreadOptions, "RT − DA spread ($/MWh)"),
  );
  priceInstance.group = spreadInstance.group = "research-prices";
  echarts.connect("research-prices");
  if (historyView) {
    const options = timeAxes(
      lineOptions(
        [{ name: label, data: points(rows, feature.name) }],
        feature.unit,
        { bars: feature.operation !== "volatility" },
      ),
      `${label} (${feature.unit})`,
    );
    Object.assign(
      options.yAxis,
      fitAxis(rows.map((row) => number(row[feature.name]))),
    );
    if (target === "large_deviations" && threshold !== null) {
      options.series[0].itemStyle = {
        color: (point) => {
          const spread = number(
            rows[point.dataIndex]?.label_spread_usd_per_mwh,
          );
          return spread !== null && Math.abs(spread) >= threshold
            ? spread < 0
              ? "#bd604d"
              : "#087f70"
            : "#aab6c3";
        },
      };
      options.series[0].markPoint = {
        symbol: "circle",
        symbolSize: 7,
        label: { show: false },
        data: rows
          .filter(
            (row) =>
              number(row[feature.name]) !== null &&
              number(row.label_spread_usd_per_mwh) !== null &&
              Math.abs(Number(row.label_spread_usd_per_mwh)) >= threshold,
          )
          .map((row) => ({
            coord: [Date.parse(row.delivery_hour), Number(row[feature.name])],
            value: [Date.parse(row.delivery_hour), Number(row[feature.name])],
            itemStyle: {
              color:
                Number(row.label_spread_usd_per_mwh) < 0
                  ? "#bd604d"
                  : "#087f70",
            },
          })),
      };
    }
    options.series[0].markLine = {
      silent: true,
      symbol: "none",
      label: { show: false },
      lineStyle: { type: "solid", color: "#64748b", width: 1.3 },
      data: [{ yAxis: 0 }],
    };
    const byHour = new Map(
      rows.map((row) => [Date.parse(row.delivery_hour), row]),
    );
    options.tooltip.formatter = (items) => {
      const item = Array.isArray(items) ? items[0] : items;
      const row = byHour.get(item.value[0]);
      return [
        timing("Delivery", row?.delivery_hour ?? item.value[0]),
        `${label}: ${fmt(row?.[feature.name], 3)} ${feature.unit}`,
        ...(row?.signal_inputs || []).map(
          (input) =>
            `${input.label}: ${fmt(input.value, 3)} ${input.unit} · ${time(input.source_hour, true)}`,
        ),
        `${ageLabel} at cutoff: ${fmt(row?.source_age_hours)}h`,
        ...(row?.signal_reason ? [row.signal_reason] : []),
      ].join("\n");
    };
    draw(featureChart, zoomable(options));
  }
}
