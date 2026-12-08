import {
  el,
  panel,
  control,
  select,
  table,
  mount,
  time,
  timing,
  navigate,
  updateQuery,
} from "./common.js";

export function renderResearchGuide(root, content) {
  const guide = panel(
    "Reading the research",
    "NYC electricity prices · real-time minus day-ahead",
  );
  guide.append(
    el("p", {
      text: "Can changes known 30 minutes before delivery help explain the difference between real-time and day-ahead prices?",
    }),
    el("h3", { text: "Three questions" }),
    el(
      "ul",
      {},
      el(
        "li",
        {},
        el("strong", { text: "Spread: " }),
        "How large is the price difference?",
      ),
      el(
        "li",
        {},
        el("strong", { text: "Direction: " }),
        "Is real-time price higher than day-ahead?",
      ),
      el(
        "li",
        {},
        el("strong", { text: "Large deviations: " }),
        "Which hours fall in the window’s largest 10% of absolute spreads? Ties can increase that share.",
      ),
    ),
    el("h3", { text: "What we test" }),
    el("p", {
      text: "Engineered signals describe demand, supply and weather changes, forecast revisions and misses, and price momentum and variability. Inputs must be available by the prediction cutoff; missing inputs stay unavailable.",
    }),
    el("h3", { text: "How to read the charts" }),
    el("p", {
      text: "Spread compares individual hours in a scatterplot. Direction and large deviations show group event rates at median feature values; the solid line is the overall rate. History shows each signal over time—hover to inspect its inputs. Coverage and sample counts show how much evidence is available.",
    }),
    el("p", {
      class: "research-guide-status",
      text: "Exploratory research",
    }),
  );
  content.append(guide);
  mount(root);
}

function columnTable(headers, rows) {
  const wrapper = table(headers, rows);
  wrapper
    .querySelectorAll("tbody tr")
    .forEach((row, index) => (row.dataset.column = rows[index][0]));
  return wrapper;
}

export function renderPointInTimeData(
  snapshotData,
  catalog,
  market,
  root,
  content,
) {
  const snapshot = snapshotData.snapshot || {};
  const hours = select(
    "snapshot-hour",
    market.rows
      .slice()
      .reverse()
      .map((row) => [row.delivery_hour, time(row.delivery_hour)]),
    snapshot.delivery_hour,
  );
  if (
    snapshot.delivery_hour &&
    ![...hours.options].some(
      (option) => option.value === snapshot.delivery_hour,
    )
  ) {
    hours.prepend(
      el("option", {
        value: snapshot.delivery_hour,
        text: `${time(snapshot.delivery_hour)} · latest cutoff`,
      }),
    );
    hours.value = snapshot.delivery_hour;
  }
  if (!hours.options.length)
    hours.append(el("option", { text: "No delivery hours" }));
  hours.addEventListener("change", () =>
    updateQuery({ delivery_hour: hours.value, section: "data" }),
  );
  const header = panel(
    "Point-in-time snapshot",
    snapshot.delivery_hour
      ? `${Object.keys(snapshot).length} columns · all fields shown below`
      : "Snapshot unavailable · choose another delivery hour",
  );
  header.append(
    control("Delivery hour", hours, "snapshot-columns"),
    el("p", {
      class: "panel-note",
      text: `${timing("Delivery", snapshot.delivery_hour)} · ${timing("Prediction cutoff", snapshot.forecast_as_of)}`,
    }),
  );
  if (snapshot.delivery_hour)
    header.append(
      el("a", {
        class: "panel-link",
        href: navigate("/explorer", {
          table: "energy_research_features_hourly",
          delivery_hour: snapshot.delivery_hour,
        }),
        text: "Open this snapshot in Data Explorer ↗",
      }),
    );
  const columns = el("div", {
    id: "snapshot-columns",
    class: "snapshot-columns",
  });
  const groups = [
    ["Market", "Market prices"],
    ["Grid", "Demand & grid"],
    ["Fuel", "Generation mix"],
    ["Weather", "Weather observations"],
    ["Forecasts", "Forecasts & revisions"],
  ];
  for (const [group, title] of groups) {
    const features = catalog.filter((feature) => feature.group === group);
    const section = panel(title, `${features.length} columns`);
    section.append(
      columnTable(
        ["Column", "Value", "Unit", "Available at"],
        features.map((feature) => [
          feature.name,
          snapshot[feature.name],
          feature.unit,
          time(snapshot[feature.available_at], true),
        ]),
      ),
    );
    columns.append(section);
  }
  const errors = new Map(
    (snapshotData.errors || []).map((row) => [row.feature, row]),
  );
  const errorFeatures = catalog.filter(
    (feature) => feature.group === "Forecast errors",
  );
  const comparisons = panel(
    "Actual vs forecast",
    `${errorFeatures.length} error columns · historical forecasts reconstructed as actual minus error`,
  );
  comparisons.append(
    columnTable(
      [
        "Column",
        "Error (actual − forecast)",
        "Error unit",
        "Actual",
        "Forecast (reconstructed)",
        "Reading unit",
        "Forecast available at",
      ],
      errorFeatures.map((feature) => {
        const pair = errors.get(feature.name);
        return [
          feature.name,
          snapshot[feature.name],
          feature.unit,
          pair?.actual,
          pair?.forecast,
          catalog.find((item) => item.name === feature.actual)?.unit,
          time(snapshot[feature.available_at], true),
        ];
      }),
    ),
  );
  columns.append(comparisons);
  const featureNames = new Set(catalog.map((feature) => feature.name));
  const metadata = Object.entries(snapshot).filter(
    ([name]) => !featureNames.has(name),
  );
  const audit = panel(
    "Labels & audit metadata",
    `${metadata.length} columns · exact stored values, including timestamps and identifiers`,
  );
  audit.append(columnTable(["Column", "Value"], metadata));
  columns.append(audit);
  content.append(
    header,
    columns,
    el("p", {
      class: "panel-note",
      text: "Grid timestamps are hour ending · lag hours may have gaps",
    }),
  );
  mount(root);
}
