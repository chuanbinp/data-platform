import { seasonalGroups } from "./research-math.js";
import {
  el,
  panel,
  chartElement,
  mount,
  draw,
  fmt,
  settings,
} from "./common.js";

function profileOptions(groups, labels, axisName) {
  return {
    tooltip: {
      trigger: "axis",
      renderMode: "richText",
      confine: true,
    },
    legend: { top: 0, textStyle: { fontSize: 10, color: "#64748b" } },
    grid: { left: 53, right: 16, top: 45, bottom: 48 },
    xAxis: {
      type: "category",
      data: labels,
      name: axisName,
      nameLocation: "middle",
      nameGap: 30,
      nameTextStyle: { fontSize: 10 },
      axisLabel: { fontSize: 10, hideOverlap: true },
    },
    yAxis: {
      type: "value",
      name: "Spread ($/MWh)",
      nameTextStyle: { fontSize: 10, align: "left" },
      nameGap: 8,
      splitLine: { lineStyle: { color: "#eef1f5" } },
    },
    graphic: groups.every((group) => !group.count)
      ? [
          {
            type: "text",
            left: "center",
            top: "middle",
            style: {
              text: "No available spread labels",
              fill: "#64748b",
              fontSize: 11,
            },
          },
        ]
      : [],
    series: [],
  };
}
function distributionTooltip(group, heading) {
  return [
    heading,
    `Median spread: ${fmt(group.median, 2)} $/MWh`,
    group.p25 === null
      ? "Middle 50%: not shown (requires 5 observations)"
      : `Middle 50% (P25–P75): ${fmt(group.p25, 2)}–${fmt(group.p75, 2)} $/MWh`,
    `Mean spread: ${fmt(group.mean, 2)} $/MWh`,
    `Mean absolute spread: ${fmt(group.meanAbsolute, 2)} $/MWh`,
  ].join("\n");
}

function hourlyProfileOptions(groups, labels, axisName) {
  const options = profileOptions(groups, labels, axisName);
  options.legend.data = ["Median spread", { name: "Middle 50%", icon: "rect" }];
  options.tooltip.formatter = (items) => {
    const index = items[0]?.dataIndex;
    if (index === undefined) return "";
    const group = groups[index];
    return distributionTooltip(
      group,
      `${labels[index]} · ${group.count} delivery hours across ${group.dates} dates`,
    );
  };
  options.series = [
    {
      name: "Median spread",
      type: "line",
      data: groups.map((group) => group.median),
      connectNulls: false,
      showSymbol: true,
      symbolSize: 3,
      lineStyle: { width: 1.8 },
      itemStyle: { color: "#087f70" },
      z: 3,
    },
    // Stack the IQR width on its lower bound. 'all' keeps the ribbon correct
    // for negative spreads and intervals that cross zero.
    {
      name: "IQR lower bound",
      type: "line",
      data: groups.map((group) => group.p25),
      stack: "hourly-iqr",
      stackStrategy: "all",
      connectNulls: false,
      symbol: "none",
      lineStyle: { opacity: 0 },
      areaStyle: { opacity: 0 },
      silent: true,
      z: 1,
    },
    {
      name: "Middle 50%",
      type: "line",
      data: groups.map((group) =>
        group.p25 === null ? null : group.p75 - group.p25,
      ),
      stack: "hourly-iqr",
      stackStrategy: "all",
      connectNulls: false,
      symbol: "none",
      lineStyle: { opacity: 0 },
      itemStyle: { color: "rgba(8,127,112,0.16)" },
      areaStyle: { color: "#087f70", opacity: 0.14 },
      silent: true,
      z: 1,
    },
  ];
  return options;
}

function weekdayProfileOptions(groups, labels, axisName) {
  const options = profileOptions(groups, labels, axisName);
  const weekdays = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ];
  options.legend.data = [
    { name: "Median spread", icon: "rect" },
    {
      name: "Middle 50%",
      icon: "path://M0,0L14,0L14,2L8,2L8,12L14,12L14,14L0,14L0,12L6,12L6,2L0,2Z",
    },
  ];
  options.legend.itemWidth = 14;
  options.legend.itemHeight = 12;
  options.tooltip.formatter = (items) => {
    const index =
      items.find((item) => item.seriesIndex === 0)?.dataIndex ??
      items[0]?.dataIndex;
    if (index === undefined) return "";
    const group = groups[index];
    return distributionTooltip(
      group,
      `${group.count} delivery hours · ${group.dates} ${weekdays[index]}${group.dates === 1 ? "" : "s"}`,
    );
  };
  options.series = [
    {
      name: "Median spread",
      type: "bar",
      data: groups.map((group) => group.median),
      barMaxWidth: 28,
      itemStyle: { color: "#087f70", opacity: 0.65 },
      z: 2,
    },
    {
      name: "Middle 50%",
      type: "custom",
      coordinateSystem: "cartesian2d",
      silent: true,
      tooltip: { show: false },
      clip: true,
      dimensions: ["weekday", "lower", "upper"],
      encode: { x: 0, y: [1, 2] },
      data: groups.flatMap((group, index) =>
        group.p25 === null ? [] : [[index, group.p25, group.p75]],
      ),
      itemStyle: { color: "#487c74" },
      z: 3,
      renderItem: (_params, api) => {
        const lower = api.coord([api.value(0), api.value(1)]);
        const upper = api.coord([api.value(0), api.value(2)]);
        const style = { stroke: "#487c74", lineWidth: 1.3 };
        return {
          type: "group",
          children: [
            {
              type: "line",
              shape: { x1: lower[0], y1: lower[1], x2: upper[0], y2: upper[1] },
              style,
            },
            ...[lower, upper].map((point) => ({
              type: "line",
              shape: {
                x1: point[0] - 5,
                y1: point[1],
                x2: point[0] + 5,
                y2: point[1],
              },
              style,
            })),
          ],
        };
      },
    },
  ];
  return options;
}

export function renderSeasonality(market, root, content) {
  const timezone = settings.timezone;
  const zoneLabel = timezone === "UTC" ? "UTC" : "New York";
  const groups = seasonalGroups(market.rows, timezone);
  const heading = el(
    "section",
    { class: "seasonality-heading" },
    el("h2", { text: "When do price spreads change?" }),
    el("p", {
      text: `${groups.observations} labeled delivery hours · ${groups.dates.length} ${zoneLabel} dates`,
    }),
  );
  const heatmapPanel = panel(
    "Spread by date & hour",
    `Mean real-time − day-ahead price · ${zoneLabel} time`,
  );
  heatmapPanel.id = "spread-patterns";
  const heatmap = chartElement(
    "Mean NYC electricity price spread by delivery date and hour",
  );
  heatmapPanel.append(heatmap);
  const hourlyPanel = panel(
    "Hourly profile",
    "Median spread · middle 50% of observations",
  );
  const hourly = chartElement(
    "Median spread by hour of day with a 25th–75th percentile ribbon where at least five observations are available",
  );
  hourlyPanel.append(
    hourly,
    el("p", {
      class: "panel-note",
      text: "Ribbon: 5+ observations · hover for details",
    }),
  );
  const weekdayPanel = panel(
    "Day-of-week profile",
    "Median spread bars · middle 50% whiskers",
  );
  const weekday = chartElement(
    "Median spread by weekday with 25th–75th percentile whiskers where at least five observations are available",
  );
  weekdayPanel.append(
    weekday,
    el("p", {
      class: "panel-note",
      text: "Whiskers: 5+ observations · partial days included",
    }),
  );
  content.append(
    heading,
    el(
      "div",
      { class: "seasonality-charts" },
      heatmapPanel,
      hourlyPanel,
      weekdayPanel,
    ),
  );
  mount(root);
  const cells = groups.heatmap.map((cell) => ({
    value: [cell.hour, groups.dates.indexOf(cell.date), cell.mean],
    count: cell.count,
    timestamps: cell.observations.map((row) => row.timestamp),
  }));
  const extent = Math.max(1, ...cells.map((cell) => Math.abs(cell.value[2])));
  draw(heatmap, {
    tooltip: {
      renderMode: "richText",
      confine: true,
      formatter: (item) =>
        `${groups.dates[item.value[1]]} ${String(item.value[0]).padStart(2, "0")}:00 (${zoneLabel})\nMean spread: ${fmt(item.value[2], 2)} $/MWh · ${item.data.count} delivery hours\n${item.data.timestamps.join("\n")}`,
    },
    grid: { left: 85, right: 20, top: 20, bottom: 86 },
    xAxis: {
      type: "category",
      data: Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0")),
      name: `Delivery hour (${zoneLabel})`,
      nameLocation: "middle",
      nameGap: 27,
      nameTextStyle: { fontSize: 10 },
      axisLabel: { fontSize: 10 },
    },
    yAxis: {
      type: "category",
      data: groups.dates,
      name: "Delivery date",
      nameTextStyle: { fontSize: 10, align: "left" },
      nameGap: 8,
      axisLabel: { fontSize: 10 },
    },
    visualMap: {
      min: -extent,
      max: extent,
      orient: "horizontal",
      left: "center",
      bottom: 0,
      itemWidth: 10,
      itemHeight: 120,
      precision: 1,
      inRange: { color: ["#bd604d", "#f3f6f7", "#087f70"] },
      text: [`+${fmt(extent)} $/MWh`, `−${fmt(extent)} $/MWh`],
      textStyle: { fontSize: 10 },
    },
    graphic: !cells.length
      ? [
          {
            type: "text",
            left: "center",
            top: "middle",
            style: {
              text: "No available spread labels",
              fill: "#64748b",
              fontSize: 11,
            },
          },
        ]
      : [],
    series: [{ type: "heatmap", data: cells }],
  });
  draw(
    hourly,
    hourlyProfileOptions(
      groups.hourly,
      Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0")),
      `Delivery hour (${zoneLabel})`,
    ),
  );
  draw(
    weekday,
    weekdayProfileOptions(
      groups.weekdays,
      groups.weekdayLabels,
      `Delivery weekday (${zoneLabel})`,
    ),
  );
}
