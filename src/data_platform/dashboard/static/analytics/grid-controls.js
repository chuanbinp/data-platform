import {
  el,
  settings,
  timing,
  updateQuery,
  number,
  energy,
  signed,
} from "./common.js";

export const GRID_TITLE = "USA electricity";
export const GRID_DESCRIPTION = "Lower 48 · regional summaries";
export const GRID_METRICS = [
  ["demand", "Demand"],
  ["change", "24h demand change"],
  ["interchange", "Net interchange"],
];

export function gridRankings(grid, id) {
  const rankings = el("div", {
    class: "grid-ranking",
    id,
  });
  const available = grid.areas.filter(
    (area) =>
      number(area.value) !== null && Number.isFinite(Number(area.value)),
  );
  const ranked = [
    ...available
      .filter((area) => Number(area.value) > 0)
      .sort((a, b) => Number(b.value) - Number(a.value))
      .slice(0, 3),
    ...available
      .filter((area) => Number(area.value) < 0)
      .sort((a, b) => Number(a.value) - Number(b.value))
      .slice(0, 3),
  ];
  const maximum = ranked.length
    ? Math.max(...ranked.map((area) => Math.abs(Number(area.value))))
    : 1;
  for (const [positive, title] of [
    [true, "Top positive"],
    [false, "Top negative"],
  ]) {
    const areas = ranked.filter((area) =>
      positive ? Number(area.value) > 0 : Number(area.value) < 0,
    );
    if (!areas.length) continue;
    const list = el("ol", { class: "rank-list" });
    rankings.append(el("section", {}, el("h3", { text: title }), list));
    for (const area of areas) {
      const amount =
        grid.metric === "change"
          ? { value: area.value, unit: "%" }
          : energy(area.value, area.units);
      list.append(
        el(
          "li",
          { class: Number(area.value) > 0 ? "rank-positive" : "rank-negative" },
          el("strong", { text: area.code }),
          el("span", {
            class: "rank-value",
            text: `${signed(amount.value, 2)} ${amount.unit}`,
          }),
          el(
            "span",
            {
              class: "rank-bar",
              role: "meter",
              "aria-valuemin": 0,
              "aria-valuemax": maximum,
              "aria-valuenow": Math.abs(Number(area.value)),
              "aria-label": `${area.name}: ${signed(amount.value)} ${amount.unit}`,
              "aria-valuetext": `${signed(amount.value)} ${amount.unit}`,
            },
            el("span", {
              style: `width:${(Math.abs(Number(area.value)) / maximum) * 100}%`,
            }),
          ),
        ),
      );
    }
  }
  return rankings;
}

export function gridHourControl(grid, targets) {
  if (!grid.latest_period) return null;
  const latest = Date.parse(grid.latest_period);
  const offset = grid.hours_ago || 0;
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: settings.timezone,
    hour: "numeric",
  });
  const hours = Array.from({ length: 6 }, (_, index) => {
    const hoursAgo = 5 - index;
    const period = new Date(latest - hoursAgo * 3600000).toISOString();
    return {
      hoursAgo,
      period,
      label: formatter.format(new Date(period)).replace(" ", ""),
    };
  });
  // Repeated hours across the autumn clock change need timezone labels.
  const repeated = new Set(
    hours
      .map((hour) => hour.label)
      .filter((label, index, labels) => labels.indexOf(label) !== index),
  );
  for (const hour of hours) {
    if (repeated.has(hour.label)) {
      hour.label = new Intl.DateTimeFormat("en-US", {
        timeZone: settings.timezone,
        hour: "numeric",
        timeZoneName: "short",
      }).format(new Date(hour.period));
    }
  }
  const slider = el("input", {
    id: "grid-hour-offset",
    type: "range",
    min: "-5",
    max: "0",
    step: "1",
    value: String(-offset),
    "aria-label": "Map hour",
    "aria-controls": targets,
    "aria-valuetext": timing("Hour ending", grid.period),
  });
  const choose = (hoursAgo) =>
    updateQuery({ grid_hours_ago: String(hoursAgo) });
  slider.addEventListener("input", () => {
    slider.setAttribute(
      "aria-valuetext",
      timing("Hour ending", hours[Number(slider.value) + 5].period),
    );
  });
  slider.addEventListener("change", () => choose(-Number(slider.value)));
  const ticks = el("div", { class: "grid-hour-ticks" });
  for (const hour of hours) {
    const button = el("button", {
      id: `grid-hour-${hour.hoursAgo}`,
      type: "button",
      text: hour.label,
      "aria-label": timing("Hour ending", hour.period),
      "aria-pressed": String(hour.hoursAgo === offset),
      "aria-controls": targets,
      title: timing("Hour ending", hour.period),
    });
    button.addEventListener("click", () => choose(hour.hoursAgo));
    ticks.append(button);
  }
  return el(
    "fieldset",
    { class: "grid-hour-control" },
    el("legend", { text: "Map hour" }),
    slider,
    ticks,
  );
}
