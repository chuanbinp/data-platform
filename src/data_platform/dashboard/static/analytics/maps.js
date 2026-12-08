import {
  draw,
  number,
  fmt,
  temp,
  tempUnit,
  timing,
  energy,
  navigate,
} from "./common.js";

let geometry;
export async function loadMaps() {
  if (geometry) return;
  const response = await fetch("/static/analytics/states.json");
  if (!response.ok)
    throw new Error("Map outlines could not be loaded. Please retry.");
  geometry = await response.json();
  echarts.registerMap("lower48", geometry);
  echarts.registerMap("newyork", {
    type: "FeatureCollection",
    features: geometry.features.filter(
      (state) => state.properties.name === "New York",
    ),
  });
}
function mapOptions(name) {
  return {
    tooltip: { trigger: "item", renderMode: "richText", confine: true },
    geo: {
      map: name,
      roam: false,
      ...(name === "newyork"
        ? { layoutCenter: ["50%", "47%"], layoutSize: "82%" }
        : { left: 12, right: 12, top: 15, bottom: 25 }),
      aspectScale: 0.85,
      silent: true,
      itemStyle: {
        areaColor: "#edf3f5",
        borderColor: "#ccd8df",
        borderWidth: 0.7,
      },
      emphasis: { disabled: true },
      regions: [],
    },
  };
}
export function gridMap(node, grid, onSelect, preserveAspect = false) {
  const values = grid.areas.map((area) =>
    area.value === null
      ? null
      : grid.metric === "change"
        ? number(area.value)
        : energy(area.value, area.units).value,
  );
  const max = Math.max(
    1,
    ...values.filter((value) => value !== null).map(Math.abs),
  );
  const data = grid.areas
    .filter((area) => area.coordinates)
    .map((area) => {
      const value =
        area.value === null
          ? null
          : grid.metric === "change"
            ? number(area.value)
            : energy(area.value, area.units).value;
      const unit =
        grid.metric === "change" ? "%" : energy(area.value, area.units).unit;
      return {
        code: area.code,
        name: area.name,
        value: [...area.coordinates, value ?? 0],
        missing: value === null,
        unit,
        symbolSize:
          value === null
            ? 9
            : Math.max(7, Math.sqrt(Math.abs(value) / max) * 38),
        itemStyle: {
          color: value === null ? "#b9c5d0" : value < 0 ? "#bd604d" : "#087f70",
          opacity: 0.82,
          borderColor: "#fff",
          borderWidth: 1.5,
        },
        label: {
          formatter: area.code,
          show: true,
          position: "bottom",
          color: "#40566a",
          fontSize: 10,
          distance: 3,
        },
      };
    });
  const options = mapOptions("lower48");
  if (preserveAspect) {
    Object.assign(options.geo, {
      layoutCenter: ["50%", "50%"],
      layoutSize: "90%",
    });
    options.media = [
      {
        query: { minAspectRatio: 1.3 },
        option: { geo: { layoutSize: "125%" } },
      },
      { query: { minAspectRatio: 2 }, option: { geo: { layoutSize: "175%" } } },
      { option: { geo: { layoutSize: "90%" } } },
    ];
  }
  const chart = draw(node, {
    ...options,
    series: [
      {
        type: "scatter",
        coordinateSystem: "geo",
        data,
        tooltip: {
          formatter: (item) =>
            `${item.name}\n${item.data.missing ? "Unavailable" : `${fmt(item.value[2])} ${item.data.unit}`}\nRegional summary`,
        },
      },
    ],
  });
  chart.off("click");
  chart.on("click", (event) => {
    if (event.data?.code) onSelect(event.data.code);
  });
}
export function weatherMap(
  node,
  latest,
  metric = "temperature_c",
  onSelect = () => {},
) {
  const data = latest
    .filter((row) => row.longitude !== null && row.latitude !== null)
    .map((row) => {
      const value =
        metric === "temperature_c" ? temp(row[metric]) : number(row[metric]);
      const unit =
        metric === "temperature_c"
          ? tempUnit()
          : metric === "wind_speed_ms"
            ? "m/s"
            : "%";
      return {
        name: row.location_name,
        city: row.location,
        tooltipText: [
          `${row.location_name} · ${row.station_id || "Station unavailable"}`,
          `Temperature: ${temp(row.temperature_c) === null ? "Unavailable" : `${fmt(temp(row.temperature_c))} ${tempUnit()}`}`,
          `Dew point: ${temp(row.dewpoint_c) === null ? "Unavailable" : `${fmt(temp(row.dewpoint_c))} ${tempUnit()}`}`,
          `Humidity: ${number(row.relative_humidity_pct) === null ? "Unavailable" : `${fmt(row.relative_humidity_pct, 0)}%`}`,
          `Wind: ${number(row.wind_speed_ms) === null ? "Unavailable" : `${fmt(row.wind_speed_ms)} m/s (${fmt(Number(row.wind_speed_ms) * 2.23694)} mph)`}`,
          timing("Observed", row.period),
        ].join("\n"),
        value: [number(row.longitude), number(row.latitude), value ?? 0],
        itemStyle: {
          color:
            value === null
              ? "#b9c5d0"
              : metric === "temperature_c"
                ? value >= temp(15)
                  ? "#bd604d"
                  : "#087f70"
                : "#087f70",
          borderColor: "#fff",
          borderWidth: 2,
        },
        label: {
          show: true,
          formatter: `${row.location_name}\n${fmt(value)} ${unit}`,
          color: "#40566a",
          fontSize: 10,
          position:
            { nyc: "left", buffalo: "left", rochester: "top" }[row.location] ||
            "right",
          distance: 5,
        },
      };
    });
  const chart = draw(node, {
    ...mapOptions("newyork"),
    // Use the available width on short, wide cards without stretching the state.
    media: [
      {
        query: { minAspectRatio: 1.5 },
        option: { geo: { layoutSize: "140%" } },
      },
      { option: { geo: { layoutSize: "95%" } } },
    ],
    series: [
      {
        type: "scatter",
        coordinateSystem: "geo",
        symbolSize: 13,
        data,
        tooltip: {
          formatter: (item) => item.data.tooltipText,
        },
      },
    ],
  });
  chart.off("click");
  chart.on("click", (event) => {
    if (event.data?.city) onSelect(event.data.city);
  });
}
export function gridLink(code) {
  return navigate("/analytics/grid", { respondent: code });
}
export function cityLink(city) {
  return navigate("/analytics/weather", { city });
}
