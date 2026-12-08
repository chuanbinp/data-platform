import {
  mount,
  control,
  el,
  panel,
  chartElement,
  draw,
  lineOptions,
  energy,
  fmt,
  timing,
  number,
  select,
  table,
  updateQuery,
} from "./common.js";
import { gridMap } from "./maps.js";
import {
  GRID_TITLE,
  GRID_DESCRIPTION,
  GRID_METRICS,
  gridHourControl,
  gridRankings,
} from "./grid-controls.js";

function energyPoints(rows, key = "value", shift = 0) {
  return rows.map((row) => {
    const amount = energy(row[key], row.value_units || row.generation_units);
    return [
      Date.parse(row.period) + shift,
      amount.unit === "GWh" ? amount.value : null,
    ];
  });
}
function metric(label, row, value = row?.value) {
  const amount = energy(value, row?.value_units);
  return el(
    "div",
    { class: "dashboard-metric" },
    el("span", { text: label }),
    el("strong", {}, fmt(amount.value), el("small", { text: amount.unit })),
    el("small", { text: timing("Hour ending", row?.period) }),
  );
}
export function renderGrid(grid, detail, catalog, selected) {
  const primary = selected[0];
  const root = el("div", {
    class: "detail-layout compact-dashboard grid-dashboard",
  });
  const areas = [...catalog].sort(
    (a, b) => a.type.localeCompare(b.type) || a.name.localeCompare(b.name),
  );
  const areaSelect = select(
    "grid-area",
    areas.map((area) => [area.code, `${area.code} · ${area.name}`]),
    primary,
  );
  areaSelect.title =
    catalog.find((area) => area.code === primary)?.name || primary;
  areaSelect.addEventListener("change", () =>
    updateQuery({ respondent: areaSelect.value, areas: null }),
  );
  const areaChoice = control(
    "Selected area",
    areaSelect,
    "grid-demand grid-supply grid-fuel",
  );
  areaChoice.classList.add("dashboard-area");
  const latest = (name) =>
    detail[name]
      .filter((row) => row.respondent === primary && number(row.value) !== null)
      .at(-1);
  const demandRow = latest("demand");
  const generation = latest("net_generation");
  const interchange = latest("total_interchange");
  const demandRows = detail.demand.filter(
    (row) => row.respondent === primary && number(row.value) !== null,
  );
  const peak = demandRows.reduce(
    (best, row) =>
      !best || Number(row.value) > Number(best.value) ? row : best,
    null,
  );

  const nationalDemand =
    grid.national_demand ||
    (grid.metric !== "interchange" ? grid.latest?.US48 : null);
  const context = el(
    "section",
    {
      class: "dashboard-context grid-context",
      "aria-label": "National and selected area metrics",
    },
    el(
      "div",
      { class: "grid-national-context", "aria-label": "National demand" },
      metric("Lower 48 demand", nationalDemand),
    ),
    el(
      "div",
      {
        class: "grid-selected-context",
        role: "group",
        "aria-label": "Selected area metrics",
      },
      areaChoice,
      metric("Demand", demandRow),
      metric("Generation", generation),
      metric("Net interchange", interchange),
      metric("Peak demand", peak),
    ),
  );

  const mode = select("grid-map-metric", GRID_METRICS, grid.metric);
  mode.setAttribute("aria-label", "Map metric");
  mode.setAttribute("aria-controls", "grid-map grid-ranking");
  mode.addEventListener("change", () =>
    updateQuery({ metric: mode.value, grid_hours_ago: null }),
  );
  const geographic = panel(GRID_TITLE, GRID_DESCRIPTION);
  geographic.classList.add("grid-map-panel");
  const info = el("button", {
    type: "button",
    class: "chart-info-button",
    popovertarget: "grid-notes",
    text: "ⓘ",
    "aria-label": "Regional values and data notes",
    title: "Regional values and data notes",
  });
  geographic
    .querySelector(".panel-heading")
    .append(
      el(
        "div",
        { class: "grid-panel-actions" },
        control("Map metric", mode, "grid-map grid-ranking"),
        info,
      ),
    );
  const map = chartElement(
    "Lower 48 regional electricity map; regional values are available in data notes",
  );
  map.id = "grid-map";
  geographic.append(
    el(
      "div",
      { class: "grid-map-body" },
      map,
      gridRankings(grid, "grid-ranking"),
    ),
    gridHourControl(grid, "grid-map grid-ranking"),
    el("p", {
      class: "panel-note grid-map-caption",
      text: timing("Hour ending", grid.period),
    }),
  );

  const compare = select(
    "grid-compare",
    [
      ["", "Add area…"],
      ...areas
        .filter((area) => !selected.includes(area.code))
        .map((area) => [area.code, area.name]),
    ],
    "",
  );
  compare.disabled = selected.length >= 5;
  compare.addEventListener("change", () => {
    if (compare.value)
      updateQuery({ areas: [...selected.slice(1), compare.value].join(",") });
  });
  const index = select(
    "grid-index",
    [
      ["actual", "Actual · GWh"],
      ["indexed", "Indexed · first common hour = 100"],
    ],
    new URLSearchParams(location.search).get("scale") || "actual",
  );
  index.addEventListener("change", () => updateQuery({ scale: index.value }));
  const options = el(
    "details",
    { id: "grid-demand-options", class: "grid-chart-options" },
    el("summary", {
      text: selected.length > 1 ? `Compare · ${selected.length}` : "Compare",
    }),
  );
  options.open = Boolean(document.getElementById("grid-demand-options")?.open);
  const comparisons = el(
    "div",
    { class: "comparison-chips", "aria-label": "Demand comparison areas" },
    el("span", { text: primary }),
  );
  for (const code of selected.slice(1)) {
    const remove = el("button", {
      type: "button",
      text: `${code} ×`,
      "aria-label": `Remove ${code} from demand comparison`,
    });
    remove.addEventListener("click", () =>
      updateQuery({
        areas: selected
          .slice(1)
          .filter((item) => item !== code)
          .join(","),
      }),
    );
    comparisons.append(remove);
  }
  options.append(
    el(
      "div",
      { class: "grid-options-body" },
      el("p", { text: "Demand chart only · up to five areas" }),
      control("Add comparison", compare, "grid-demand"),
      control("Scale", index, "grid-demand"),
      comparisons,
    ),
  );
  const demand = panel(`${primary} demand`, "Actual, forecast and prior day");
  demand.id = "grid-demand";
  demand.querySelector(".panel-heading").append(options);
  const demandChart = chartElement(
    "Demand comparison for selected reporting areas",
  );
  demand.append(demandChart);
  const fuels = panel(`${primary} fuel mix`, "Reported generation");
  fuels.id = "grid-fuel";
  const fuelChart = chartElement("Generation by fuel history");
  fuels.append(fuelChart);
  const supply = panel(
    `${primary} supply & flows`,
    "Negative flow = net imports",
  );
  supply.id = "grid-supply";
  const supplyChart = chartElement(
    "Net generation and net interchange history",
  );
  supply.append(supplyChart);

  const close = el("button", {
    type: "button",
    popovertarget: "grid-notes",
    popovertargetaction: "hide",
    text: "Close",
  });
  const notes = el(
    "div",
    {
      id: "grid-notes",
      popover: "auto",
      class: "data-notes",
      role: "dialog",
      "aria-label": "Grid data notes",
    },
    el(
      "div",
      { class: "panel-heading" },
      el("h2", { text: "Regional data" }),
      close,
    ),
    el("p", {
      text: timing("Hour ending", grid.period),
    }),
    el("p", {
      text: "Net interchange: + exports / − imports · teal + / rust − / gray unavailable",
    }),
    table(
      ["Region", "Value", "Unit"],
      grid.areas.map((area) => {
        const amount =
          grid.metric === "change"
            ? { value: area.value, unit: "%" }
            : energy(area.value, area.units);
        return [area.name, fmt(amount.value), amount.unit];
      }),
    ),
  );
  root.append(context, geographic, demand, fuels, supply, notes);
  mount(root);
  gridMap(
    map,
    grid,
    (code) => updateQuery({ respondent: code, areas: null }),
    true,
  );
  const series = selected.map((code) => ({
    name: code,
    data: energyPoints(detail.demand.filter((row) => row.respondent === code)),
  }));
  if (index.value === "indexed") {
    const common = series[0].data.find(
      ([date, value]) =>
        value !== null &&
        value !== 0 &&
        series.every((item) =>
          item.data.some(
            ([other, n]) => other === date && n !== null && n !== 0,
          ),
        ),
    );
    for (const item of series) {
      const baseline =
        common && item.data.find(([date]) => date === common[0])?.[1];
      item.data = item.data.map(([date, value]) => [
        date,
        baseline && value !== null ? (value / baseline) * 100 : null,
      ]);
    }
  } else if (selected.length === 1) {
    series.push({
      name: "Forecast",
      data: energyPoints(
        detail.demand_forecast.filter((row) => row.respondent === selected[0]),
      ),
      dashed: true,
    });
    series.push({
      name: "Prior day",
      data: energyPoints(
        detail.prior_day_demand.filter((row) => row.respondent === selected[0]),
        "value",
        24 * 3600000,
      ),
      dashed: true,
    });
  }
  draw(
    demandChart,
    lineOptions(series, index.value === "indexed" ? "Index" : "GWh"),
  );
  draw(
    supplyChart,
    lineOptions(
      [
        {
          name: "Net generation",
          data: energyPoints(
            detail.net_generation.filter(
              (row) => row.respondent === selected[0],
            ),
          ),
        },
        {
          name: "Net interchange",
          data: energyPoints(
            detail.total_interchange.filter(
              (row) => row.respondent === selected[0],
            ),
          ),
        },
      ],
      "GWh",
    ),
  );
  const fuelRows = detail.fuel.filter((row) => row.respondent === selected[0]);
  const fuelCodes = [...new Set(fuelRows.map((row) => row.fueltype))];
  const periods = [...new Set(fuelRows.map((row) => row.period))].sort();
  const fuelValues = new Map(
    fuelRows.map((row) => [`${row.period}/${row.fueltype}`, row]),
  );
  const fuelOptions = lineOptions(
    fuelCodes.map((code) => ({
      name: fuelRows.find((row) => row.fueltype === code).fuel_name || code,
      type: "line",
      stack: "fuel",
      areaStyle: { opacity: 0.7 },
      data: periods.map((period) => {
        const row = fuelValues.get(`${period}/${code}`);
        const amount = energy(row?.generation, row?.generation_units);
        return [
          Date.parse(period),
          amount.unit === "GWh" ? amount.value : null,
        ];
      }),
    })),
    "GWh",
  );
  fuelOptions.yAxis.scale = false;
  draw(fuelChart, fuelOptions);
}
