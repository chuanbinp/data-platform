// Descriptive targets and evidence; these helpers do not produce predictions.
export function numeric(value) {
  if (value === null || value === undefined || value === "") return null;
  const result = Number(value);
  return Number.isFinite(result) ? result : null;
}
// Linear interpolation over sorted values. Each caller sets its sample minimum.
function quantile(sorted, fraction) {
  if (!sorted.length) return null;
  const position = (sorted.length - 1) * fraction;
  const lower = Math.floor(position);
  return (
    sorted[lower] +
    (sorted[Math.ceil(position)] - sorted[lower]) * (position - lower)
  );
}
// Market KPIs use paired completed-hour prices, independently of feature inputs.
export function marketMetrics(rows) {
  const spreads = rows.flatMap((row) => {
    const actual = numeric(row.label_real_time_usd_per_mwh);
    const forecast = numeric(row.label_day_ahead_usd_per_mwh);
    return actual === null || forecast === null ? [] : [actual - forecast];
  });
  const count = spreads.length;
  const absolute = spreads.map(Math.abs).sort((a, b) => a - b);
  return {
    count,
    meanAbsolute: count
      ? absolute.reduce((sum, value) => sum + value, 0) / count
      : null,
    mean: count ? spreads.reduce((sum, value) => sum + value, 0) / count : null,
    positiveShare: count
      ? (100 * spreads.filter((value) => value > 0).length) / count
      : null,
    p90Absolute: count >= 30 ? quantile(absolute, 0.9) : null,
  };
}

export function tailThreshold(values) {
  const sorted = values
    .map(numeric)
    .filter((value) => value !== null)
    .map(Math.abs)
    .sort((a, b) => a - b);
  if (sorted.length < 30 || sorted[0] === sorted.at(-1)) return null;
  return quantile(sorted, 0.9);
}
export function targetValue(spread, target, threshold) {
  const value = numeric(spread);
  if (value === null) return null;
  if (target === "direction") return Number(value > 0);
  if (target === "large_deviations")
    return threshold === null ? null : Number(Math.abs(value) >= threshold);
  return value;
}
export function correlation(pairs) {
  if (pairs.length < 30) return null;
  const meanX = pairs.reduce((sum, [x]) => sum + x, 0) / pairs.length;
  const meanY = pairs.reduce((sum, [, y]) => sum + y, 0) / pairs.length;
  let xx = 0,
    yy = 0,
    xy = 0;
  for (const [x, y] of pairs) {
    xx += (x - meanX) ** 2;
    yy += (y - meanY) ** 2;
    xy += (x - meanX) * (y - meanY);
  }
  return xx && yy ? xy / Math.sqrt(xx * yy) : null;
}
export function outcomeBins(pairs) {
  if (pairs.length < 30) return [];
  const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
  const bins = [];
  let current = [];
  for (let index = 0; index < sorted.length; index++) {
    current.push(sorted[index]);
    // Approximate equal-frequency bins without splitting identical feature values.
    if (
      sorted[index + 1]?.[0] !== sorted[index][0] &&
      (index === sorted.length - 1 ||
        (bins.length < 4 &&
          index + 1 >= (sorted.length * (bins.length + 1)) / 5))
    ) {
      const events = current.reduce((sum, [, outcome]) => sum + outcome, 0);
      bins.push({
        min: current[0][0],
        max: current.at(-1)[0],
        median:
          (current[Math.floor((current.length - 1) / 2)][0] +
            current[Math.floor(current.length / 2)][0]) /
          2,
        count: current.length,
        events,
        rate: current.length < 5 ? null : (events / current.length) * 100,
      });
      current = [];
    }
  }
  return bins;
}

// Every UTC delivery hour contributes once. Repeated local hours share a heatmap
// cell, while profiles retain both observations and report their sample counts.
export function seasonalGroups(rows, timezone) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "numeric",
    hourCycle: "h23",
    weekday: "short",
  });
  const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const hours = Array.from({ length: 24 }, () => []);
  const daysOfWeek = weekdays.map(() => []);
  const cells = new Map();
  for (const row of rows) {
    const spread = numeric(row.label_spread_usd_per_mwh);
    if (spread === null || !Number.isFinite(Date.parse(row.delivery_hour)))
      continue;
    const parts = Object.fromEntries(
      formatter
        .formatToParts(new Date(row.delivery_hour))
        .map((part) => [part.type, part.value]),
    );
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    const hour = Number(parts.hour);
    const observation = { spread, date, timestamp: row.delivery_hour };
    hours[hour].push(observation);
    daysOfWeek[weekdays.indexOf(parts.weekday)].push(observation);
    const key = `${date}/${hour}`;
    if (!cells.has(key)) cells.set(key, { date, hour, observations: [] });
    cells.get(key).observations.push(observation);
  }
  const summarize = (observations) => {
    const sorted = observations.map((row) => row.spread).sort((a, b) => a - b);
    return {
      count: observations.length,
      dates: new Set(observations.map((row) => row.date)).size,
      mean: observations.length
        ? observations.reduce((sum, row) => sum + row.spread, 0) /
          observations.length
        : null,
      meanAbsolute: observations.length
        ? observations.reduce((sum, row) => sum + Math.abs(row.spread), 0) /
          observations.length
        : null,
      median: quantile(sorted, 0.5),
      p25: observations.length >= 5 ? quantile(sorted, 0.25) : null,
      p75: observations.length >= 5 ? quantile(sorted, 0.75) : null,
    };
  };
  const heatmap = [...cells.values()].map((cell) => ({
    ...cell,
    ...summarize(cell.observations),
  }));
  return {
    dates: [...new Set(heatmap.map((cell) => cell.date))].sort(),
    heatmap,
    hourly: hours.map(summarize),
    weekdays: daysOfWeek.map(summarize),
    weekdayLabels: weekdays,
    observations: heatmap.reduce((sum, cell) => sum + cell.count, 0),
  };
}
