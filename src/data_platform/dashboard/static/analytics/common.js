// DOM, formatting, and chart primitives shared by the four analytics views.
export const $ = (id) => document.getElementById(id);
export const palette = [
  "#087f70",
  "#7a91b1",
  "#d08a5b",
  "#9979a8",
  "#72a89b",
  "#b6a46a",
  "#55768c",
  "#ce8e9f",
];
export const settings = { timezone: "America/New_York", temperature: "f" };
const charts = new Map();

export function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value);
  }
  node.append(
    ...children.filter((child) => child !== null && child !== undefined),
  );
  return node;
}
export const number = (value) =>
  value === null || value === undefined || value === "" ? null : Number(value);
export function fmt(value, digits = 1) {
  const n = number(value);
  return n === null || !Number.isFinite(n)
    ? "—"
    : n.toLocaleString("en-US", { maximumFractionDigits: digits });
}
export function signed(value, digits = 1) {
  const n = number(value);
  return n === null ? "—" : `${n > 0 ? "+" : ""}${fmt(n, digits)}`;
}
export function time(value, full = false) {
  if (!value) return "Unavailable";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: settings.timezone,
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: full ? "2-digit" : undefined,
    timeZoneName: "short",
  }).format(new Date(value));
}
export function timing(label, value) {
  return value
    ? `${label} ${time(value, new Date(value).getUTCMinutes() !== 0)}`
    : `${label} unavailable`;
}
export const temp = (value) => {
  const n = number(value);
  return n === null
    ? null
    : settings.temperature === "f"
      ? (n * 9) / 5 + 32
      : n;
};
export const tempUnit = () => (settings.temperature === "f" ? "°F" : "°C");
export function energy(value, units = "MWh") {
  if (!["MWh", "megawatthours", "megawatthour"].includes(units))
    return { value: number(value), unit: units || "Unknown unit" };
  return {
    value: number(value) === null ? null : Number(value) / 1000,
    unit: "GWh",
  };
}
export function rangeParams() {
  const end = new Date();
  end.setUTCMinutes(0, 0, 0);
  const start = new Date(end.getTime() - Number($("period").value) * 3600000);
  return new URLSearchParams({
    start: start.toISOString(),
    end: end.toISOString(),
  });
}
export async function api(path, params, signal) {
  const response = await fetch(
    `/api/analytics/${path}${params ? `?${params}` : ""}`,
    { signal },
  );
  if (!response.ok) {
    let detail = "Data is temporarily unavailable. Please retry.";
    try {
      detail = (await response.json()).detail || detail;
    } catch {
      /* Retain safe fallback. */
    }
    throw new Error(
      typeof detail === "string"
        ? detail
        : "Invalid request. Please adjust your selection.",
    );
  }
  return response.json();
}
export function panel(title, description, link) {
  const heading = el(
    "div",
    { class: "panel-heading" },
    el("div", {}, el("h2", { text: title }), el("p", { text: description })),
  );
  if (link)
    heading.append(
      el("a", { class: "panel-link", href: link, text: "Explore ↗" }),
    );
  return el("section", { class: "analytics-panel" }, heading);
}
export function chartElement(label, className = "") {
  return el("div", {
    class: `chart ${className}`,
    role: "img",
    "aria-label": label,
  });
}
export function draw(node, options) {
  if (!charts.has(node))
    charts.set(node, echarts.init(node, null, { renderer: "svg" }));
  charts.get(node).setOption(
    {
      animation: false,
      color: palette,
      textStyle: {
        fontFamily: "Inter, ui-sans-serif, system-ui",
        fontSize: 12,
      },
      ...options,
    },
    true,
  );
  return charts.get(node);
}
export function clearCharts() {
  for (const chart of charts.values()) chart.dispose();
  charts.clear();
}
const resize = new ResizeObserver(() => {
  for (const chart of charts.values()) chart.resize();
});
resize.observe(document.querySelector(".analytics-main"));
window.addEventListener("resize", () => {
  for (const chart of charts.values()) chart.resize();
});

export function lineOptions(
  series,
  unit,
  { bars = false, compact = false } = {},
) {
  // Explicit nulls prevent lines from bridging missing hourly records.
  const withGaps = (points) => {
    const result = [];
    for (const point of points) {
      const previous = result.at(-1);
      if (previous && point[0] - previous[0] > 5400000)
        result.push([previous[0] + 3600000, null]);
      result.push(point);
    }
    return result;
  };
  const hasData = series.some((item) =>
    item.data.some((point) => number(point[1]) !== null),
  );
  return {
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      confine: true,
      formatter: (items) => {
        const rows = Array.isArray(items) ? items : [items];
        return [
          time(rows[0]?.value?.[0], true),
          ...rows.map(
            (row) => `${row.seriesName}: ${fmt(row.value?.[1], 2)} ${unit}`,
          ),
        ].join("\n");
      },
    },
    legend: compact
      ? undefined
      : {
          top: 2,
          textStyle: { fontSize: 11, color: "#64748b" },
          type: "scroll",
        },
    grid: { left: 58, right: 16, top: compact ? 16 : 42, bottom: 28 },
    xAxis: {
      type: "time",
      axisLabel: {
        fontSize: 12,
        color: "#64748b",
        hideOverlap: true,
        formatter: (value) =>
          new Intl.DateTimeFormat("en-US", {
            timeZone: settings.timezone,
            month: "short",
            day: "numeric",
            hour: "numeric",
          }).format(value),
      },
      axisLine: { lineStyle: { color: "#e3e8ef" } },
      splitLine: { show: false },
    },
    yAxis: {
      type: "value",
      name: compact ? "" : unit,
      splitNumber: compact ? 2 : 5,
      nameTextStyle: { color: "#64748b", fontSize: 10 },
      axisLabel: { fontSize: 12, color: "#64748b" },
      splitLine: { lineStyle: { color: "#eef1f5" } },
      scale: !bars,
    },
    graphic: hasData
      ? []
      : [
          {
            type: "text",
            left: "center",
            top: "middle",
            style: {
              text: "No available observations",
              fill: "#64748b",
              fontSize: 12,
            },
          },
        ],
    series: series.map((item, index) => ({
      name: item.name,
      type: bars ? "bar" : "line",
      showSymbol: false,
      connectNulls: false,
      lineStyle: { width: 2, type: item.dashed ? "dashed" : "solid" },
      itemStyle: bars
        ? { color: (point) => (point.value[1] < 0 ? "#bd604d" : "#087f70") }
        : { color: item.color || palette[index % palette.length] },
      ...item,
      data: withGaps(item.data).map(([date, value]) => [
        Number(date),
        number(value),
      ]),
    })),
  };
}
export function table(headers, rows) {
  return el(
    "div",
    { class: "data-table-wrap" },
    el(
      "table",
      { class: "analytics-table" },
      el(
        "thead",
        {},
        el(
          "tr",
          {},
          ...headers.map((header) => el("th", { scope: "col", text: header })),
        ),
      ),
      el(
        "tbody",
        {},
        ...rows.map((row) =>
          el("tr", {}, ...row.map((value) => el("td", { text: value ?? "—" }))),
        ),
      ),
    ),
  );
}
export function select(id, values, selected) {
  const node = el("select", { id });
  for (const [value, label] of values)
    node.append(el("option", { value, text: label }));
  node.value = selected;
  return node;
}
export const points = (rows, key, period = "delivery_hour", convert = number) =>
  rows.map((row) => [Date.parse(row[period]), convert(row[key])]);
export function navigate(path, params = {}) {
  const url = new URL(path, location.origin);
  for (const [key, value] of Object.entries(params))
    if (value != null) url.searchParams.set(key, value);
  url.searchParams.set("hours", $("period").value);
  url.searchParams.set("timezone", settings.timezone);
  url.searchParams.set("temperature", settings.temperature);
  return url.pathname + url.search;
}
export function updateQuery(values) {
  const url = new URL(location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value === null) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  history.replaceState(null, "", url);
  window.dispatchEvent(new Event("analytics:navigate"));
}
export function mount(root) {
  const content = $("analytics-content");
  const main = document.querySelector(".analytics-main");
  const focusedId = content.contains(document.activeElement)
    ? document.activeElement.id
    : null;
  const scrollTop = main.scrollTop;
  const pageScroll = window.scrollY;
  clearCharts();
  content.replaceChildren(root);
  if (focusedId) $(focusedId)?.focus({ preventScroll: true });
  main.scrollTop = scrollTop;
  window.scrollTo({ top: pageScroll, behavior: "instant" });
}

// Keep controls inside the section they affect, with explicit accessible targets.
export function control(label, input, targets) {
  input.setAttribute("aria-controls", targets);
  return el("label", {}, el("span", { text: label }), input);
}
// Keep the research page title and its sidebar destination in sync, including deep links.
export function setResearchPage(section) {
  const titles = {
    research: "Spread",
    seasonality: "Seasonality",
    data: "Point in time data",
    guide: "Research guide",
  };
  for (const link of document.querySelectorAll("[data-research-section]")) {
    if (link.dataset.researchSection === section)
      link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  $("page-title").textContent = titles[section];
  document.title = `${titles[section]} · Research · Alt Data Platform`;
}
