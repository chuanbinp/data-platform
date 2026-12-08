// Chart configuration for the Spread research page.
import { $, fmt, timing, number } from "./common.js";

function namedAxes(options, xName, yName) {
  Object.assign(options.xAxis, {
    name: xName,
    nameLocation: "middle",
    nameGap: 30,
    nameTextStyle: { fontSize: 10, color: "#64748b" },
  });
  Object.assign(options.yAxis, {
    name: yName,
    nameGap: 8,
    nameTextStyle: { fontSize: 10, color: "#64748b", align: "left" },
  });
  options.xAxis.axisLine = { ...options.xAxis.axisLine, onZero: false };
  options.yAxis.axisLine = { ...options.yAxis.axisLine, onZero: false };
  options.grid.bottom = 46;
  options.grid.top = Math.max(options.grid.top, 24);
  return options;
}
export function timeAxes(options, yName) {
  return namedAxes(
    options,
    `Delivery time (${$("timezone").value === "UTC" ? "UTC" : "New York"})`,
    yName,
  );
}
// Use the observed extent with padding; zero stays a reference, not a forced bound.
export function fitAxis(values, limits = null) {
  const finite = values.filter((value) => Number.isFinite(value));
  if (!finite.length) return { scale: true };
  const low = Math.min(...finite),
    high = Math.max(...finite);
  const padding = (high - low || Math.abs(low) || 1) * 0.1;
  const step = 10 ** Math.floor(Math.log10(padding * 10));
  const min = Math.floor((low - padding) / step) * step;
  const max = Math.ceil((high + padding) / step) * step;
  return {
    scale: true,
    min: limits ? Math.max(limits[0], min) : min,
    max: limits ? Math.min(limits[1], max) : max,
  };
}
export function zoomable(options) {
  options.dataZoom = [
    { type: "inside", xAxisIndex: 0, filterMode: "none" },
    { type: "inside", yAxisIndex: 0, filterMode: "none" },
  ];
  return options;
}
export function deviationOptions(rows, feature, threshold, prices) {
  const pricesByHour = new Map(prices.map((row) => [row.delivery_hour, row]));
  const paired = rows.filter(
    (row) =>
      number(row[feature.name]) !== null &&
      number(row.label_spread_usd_per_mwh) !== null,
  );
  const groups = [
    [
      "Typical hours",
      "#aab6c3",
      (spread) => threshold === null || Math.abs(spread) < threshold,
    ],
    [
      "Large positive spread",
      "#087f70",
      (spread) => threshold !== null && spread >= threshold,
    ],
    [
      "Large negative spread",
      "#bd604d",
      (spread) => threshold !== null && spread <= -threshold,
    ],
  ];
  return namedAxes(
    {
      grid: { left: 55, right: 18, top: 55, bottom: 48 },
      legend: { type: "scroll", top: 0, textStyle: { fontSize: 10 } },
      tooltip: {
        renderMode: "richText",
        confine: true,
        formatter: (item) =>
          `${timing("Delivery", item.value[2])}\n${feature.label}: ${fmt(item.value[0], 3)} ${feature.unit}\nSpread: ${fmt(item.value[1], 2)} $/MWh\nReal-time: ${fmt(item.value[3], 2)} $/MWh\nDay-ahead: ${fmt(item.value[4], 2)} $/MWh`,
      },
      xAxis: {
        type: "value",
        ...fitAxis(paired.map((row) => Number(row[feature.name]))),
        axisLabel: { fontSize: 10, hideOverlap: true },
      },
      yAxis: {
        type: "value",
        ...fitAxis(paired.map((row) => Number(row.label_spread_usd_per_mwh))),
        splitLine: { lineStyle: { color: "#eef1f5" } },
      },
      graphic: paired.length
        ? []
        : [
            {
              type: "text",
              left: "center",
              top: "middle",
              style: { text: "No paired observations", fill: "#64748b" },
            },
          ],
      series: groups.map(([name, color, matches], index) => ({
        name,
        type: "scatter",
        symbolSize: index ? 8 : 5,
        itemStyle: { color, opacity: index ? 0.9 : 0.45 },
        data: paired
          .filter((row) => matches(Number(row.label_spread_usd_per_mwh)))
          .map((row) => [
            Number(row[feature.name]),
            Number(row.label_spread_usd_per_mwh),
            row.delivery_hour,
            number(
              pricesByHour.get(row.delivery_hour)?.label_real_time_usd_per_mwh,
            ),
            number(
              pricesByHour.get(row.delivery_hour)?.label_day_ahead_usd_per_mwh,
            ),
          ]),
        markLine: index
          ? undefined
          : {
              silent: true,
              symbol: "none",
              label: { show: false },
              lineStyle: { type: "solid", color: "#64748b", width: 1 },
              data: [
                { xAxis: 0 },
                { yAxis: 0 },
                ...(threshold === null
                  ? []
                  : [
                      {
                        yAxis: threshold,
                        lineStyle: { type: "dashed", color: "#087f70" },
                      },
                      {
                        yAxis: -threshold,
                        lineStyle: { type: "dashed", color: "#bd604d" },
                      },
                    ]),
              ],
            },
      })),
    },
    `${feature.label} (${feature.unit})`,
    "Realized spread ($/MWh)",
  );
}
export function relationshipOptions(
  pairs,
  bins,
  target,
  unit,
  label,
  baseline,
  baselineCount,
) {
  const isSpread = target === "spread";
  const empty = isSpread ? !pairs.length : !bins.length;
  return namedAxes(
    {
      tooltip: {
        renderMode: "richText",
        confine: true,
        formatter: (item) => {
          if (isSpread)
            return `${label}: ${fmt(item.value[0], 2)} ${unit}\nSpread: ${fmt(item.value[1], 2)} $/MWh`;
          const overall = `Overall selected-window rate: ${fmt(baseline)}% · ${baselineCount} labeled hours`;
          if (item.componentType === "markLine") return overall;
          const bin = bins[item.dataIndex];
          return `${label} median: ${fmt(bin.median, 3)} ${unit}\nRange: ${fmt(bin.min, 3)}–${fmt(bin.max, 3)} ${unit}\n${bin.events} / ${bin.count} event hours\n${bin.rate === null ? "Requires 5 pairs" : `${fmt(bin.rate)}% observed rate`}\n${overall}`;
        },
      },
      grid: { left: 55, right: 18, top: 28, bottom: 48 },
      xAxis: {
        type: "value",
        scale: true,
        axisLabel: { hideOverlap: true, fontSize: 10 },
        ...fitAxis(
          isSpread
            ? pairs.map((pair) => pair[0])
            : bins.map((bin) => bin.median),
        ),
      },
      yAxis: {
        type: "value",
        name: isSpread ? "$/MWh" : "Observed %",
        scale: isSpread,
        ...fitAxis(
          isSpread
            ? pairs.map((pair) => pair[1])
            : [...bins.map((bin) => bin.rate), baseline],
          isSpread ? null : [0, 100],
        ),
        splitLine: { lineStyle: { color: "#eef1f5" } },
      },
      graphic: empty
        ? [
            {
              type: "text",
              left: "center",
              top: "middle",
              style: {
                text: isSpread
                  ? "No paired observations"
                  : "Requires 30 paired hours and an available target",
                fill: "#64748b",
                fontSize: 11,
              },
            },
          ]
        : [],
      series: [
        {
          type: "scatter",
          symbolSize: isSpread ? 6 : 10,
          data: isSpread ? pairs : bins.map((bin) => [bin.median, bin.rate]),
          label: isSpread
            ? { show: false }
            : {
                show: true,
                position: "top",
                fontSize: 10,
                color: "#64748b",
                formatter: (item) => `n=${bins[item.dataIndex].count}`,
              },
          labelLayout: { hideOverlap: true },
          markLine:
            !isSpread && baseline !== null && bins.length
              ? {
                  silent: true,
                  symbol: "none",
                  lineStyle: { type: "solid", color: "#7a91b1", width: 1.5 },
                  label: {
                    show: true,
                    position: "insideEndTop",
                    formatter: `Overall ${fmt(baseline)}%`,
                    fontSize: 10,
                    color: "#64748b",
                    backgroundColor: "#ffffffdc",
                    padding: [2, 4],
                  },
                  data: [{ yAxis: baseline }],
                }
              : isSpread
                ? {
                    silent: true,
                    symbol: "none",
                    label: { show: false },
                    lineStyle: { type: "solid", color: "#64748b", width: 1.3 },
                    data: [{ xAxis: 0 }, { yAxis: 0 }],
                  }
                : undefined,
          itemStyle: { color: "#087f70", opacity: 0.7 },
        },
      ],
    },
    `${label} (${unit})`,
    isSpread
      ? "Realized spread ($/MWh)"
      : target === "direction"
        ? "Hours above day-ahead (%)"
        : "Large-deviation hours (%)",
  );
}
