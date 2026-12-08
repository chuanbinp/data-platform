/* Run with node tests/browser/check_research_math.cjs. No browser dependencies. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
(async () => {
  const source = fs.readFileSync(
    path.join(
      __dirname,
      "../../src/data_platform/dashboard/static/analytics/research-math.js",
    ),
    "utf8",
  );
  const {
    numeric,
    marketMetrics,
    tailThreshold,
    targetValue,
    outcomeBins,
    correlation,
    seasonalGroups,
  } = await import(
    "data:text/javascript;base64," + Buffer.from(source).toString("base64")
  );
  const priceRows = (spreads) =>
    spreads.map((spread) => ({
      label_real_time_usd_per_mwh: String(40 + spread),
      label_day_ahead_usd_per_mwh: "40",
    }));
  const sample = marketMetrics([
    ...priceRows([-10, 0, 20]),
    { label_real_time_usd_per_mwh: null, label_day_ahead_usd_per_mwh: "40" },
    {
      label_real_time_usd_per_mwh: "5",
      label_day_ahead_usd_per_mwh: "invalid",
    },
  ]);
  assert.equal(sample.count, 3);
  assert.equal(sample.meanAbsolute, 10);
  assert.equal(sample.mean, 10 / 3);
  assert.equal(sample.positiveShare, 100 / 3);
  assert.equal(sample.p90Absolute, null);
  assert.deepEqual(marketMetrics([]), {
    count: 0,
    meanAbsolute: null,
    mean: null,
    positiveShare: null,
    p90Absolute: null,
  });
  assert.equal(marketMetrics(priceRows(Array(30).fill(-4))).p90Absolute, 4);
  assert(
    Math.abs(
      marketMetrics(priceRows(Array.from({ length: 100 }, (_, i) => -i)))
        .p90Absolute - 89.1,
    ) < 1e-9,
  );
  assert.equal(numeric(null), null);
  assert.equal(numeric(""), null);
  assert.equal(numeric("invalid"), null);
  assert.equal(numeric("0"), 0);
  assert.equal(tailThreshold(Array.from({ length: 29 }, (_, i) => i)), null);
  assert.equal(tailThreshold(Array(40).fill(-4)), null);
  assert(
    Math.abs(tailThreshold(Array.from({ length: 100 }, (_, i) => i)) - 89.1) <
      1e-9,
  );
  const tied = Array.from({ length: 100 }, (_, i) => (i < 80 ? 0 : 10));
  assert.equal(tailThreshold(tied), 10);
  assert.equal(
    tied.filter((value) => targetValue(value, "large_deviations", 10)).length,
    20,
  );
  assert.equal(targetValue(-12, "spread", null), -12);
  assert.equal(targetValue(0, "direction", null), 0);
  assert.equal(targetValue(-1, "direction", null), 0);
  assert.equal(targetValue(1, "direction", null), 1);
  assert.equal(targetValue(-10, "large_deviations", 10), 1);
  assert.equal(targetValue(9, "large_deviations", 10), 0);
  assert.equal(targetValue(100, "large_deviations", null), null);
  assert.equal(targetValue(null, "direction", null), null);
  assert.equal(correlation(Array.from({ length: 29 }, (_, i) => [i, i])), null);
  assert.equal(correlation(Array.from({ length: 40 }, (_, i) => [0, i])), null);
  assert.equal(correlation(Array.from({ length: 40 }, (_, i) => [i, -i])), -1);
  assert.deepEqual(
    outcomeBins(Array.from({ length: 29 }, (_, i) => [i, 1])),
    [],
  );
  const pairs = Array.from({ length: 100 }, (_, i) => [
    Math.floor(i / 10),
    i % 2,
  ]);
  const before = JSON.stringify(pairs);
  const bins = outcomeBins(pairs);
  assert.equal(JSON.stringify(pairs), before);
  assert.equal(bins.length, 5);
  assert.equal(
    bins.reduce((sum, bin) => sum + bin.count, 0),
    100,
  );
  assert(bins.every((bin) => bin.rate === 50));
  assert(bins.slice(1).every((bin, i) => bins[i].max < bin.min));
  const heavyTies = outcomeBins(
    Array.from({ length: 100 }, (_, i) => [i < 90 ? 0 : i, 1]),
  );
  assert(heavyTies.length <= 5);
  assert.equal(
    heavyTies.reduce((sum, bin) => sum + bin.count, 0),
    100,
  );
  assert(heavyTies.some((bin) => bin.count < 5 && bin.rate === null));
  assert.deepEqual(outcomeBins(Array(30).fill([1, 0])), [
    { min: 1, max: 1, median: 1, count: 30, events: 0, rate: 0 },
  ]);
  const unevenPairs = Array.from({ length: 30 }, (_, i) => [
    i ** 3 - 100,
    i % 2,
  ]);
  const unevenBins = outcomeBins(unevenPairs);
  assert.equal(unevenBins[0].median, -82.5); // Mean of the two middle observations, not range midpoint.
  assert.notEqual(
    unevenBins[0].median,
    (unevenBins[0].min + unevenBins[0].max) / 2,
  );
  assert(
    unevenBins.every((bin) => bin.median >= bin.min && bin.median <= bin.max),
  );
  assert.notEqual(
    unevenBins[1].median - unevenBins[0].median,
    unevenBins[2].median - unevenBins[1].median,
  );
  assert.equal(
    outcomeBins(Array.from({ length: 35 }, (_, i) => [i ** 3 - 100, 1]))[0]
      .median,
    -73,
  );
  const seasonalRows = [
    { delivery_hour: "2026-11-01T05:00:00Z", label_spread_usd_per_mwh: "-10" },
    { delivery_hour: "2026-11-01T06:00:00Z", label_spread_usd_per_mwh: "20" },
    { delivery_hour: "2026-11-02T05:00:00Z", label_spread_usd_per_mwh: "0" },
    { delivery_hour: "2026-11-02T06:00:00Z", label_spread_usd_per_mwh: null },
  ];
  const seasonal = seasonalGroups(seasonalRows, "America/New_York");
  assert.equal(seasonal.observations, 3);
  assert.equal(
    seasonal.heatmap.find((cell) => cell.date === "2026-11-01").count,
    2,
  );
  assert.equal(
    seasonal.heatmap.find((cell) => cell.date === "2026-11-01").mean,
    5,
  );
  assert.equal(seasonal.hourly[1].count, 2);
  assert.equal(seasonal.hourly[1].dates, 1);
  assert.equal(seasonal.hourly[1].meanAbsolute, 15);
  assert.equal(seasonal.hourly[0].count, 1);
  assert.equal(seasonal.hourly[0].mean, 0);
  assert.equal(seasonal.weekdays[6].count, 2);
  assert.equal(seasonal.weekdays[0].count, 1);
  assert.equal(seasonal.weekdays[1].mean, null);
  const utcSeasonal = seasonalGroups(seasonalRows, "UTC");
  assert.equal(utcSeasonal.hourly[5].count, 2);
  assert.equal(utcSeasonal.hourly[6].count, 1);
  assert.equal(seasonalGroups([], "UTC").observations, 0);
  const distributionRows = (values) =>
    values.map((value, index) => ({
      delivery_hour: new Date(Date.UTC(2026, 11, index + 1, 12)).toISOString(),
      label_spread_usd_per_mwh: String(value),
    }));
  const distribution = seasonalGroups(
    distributionRows([-10, -5, 0, 5, 100]),
    "UTC",
  ).hourly[12];
  assert.equal(distribution.median, 0);
  assert.equal(distribution.p25, -5);
  assert.equal(distribution.p75, 5);
  assert.equal(distribution.mean, 18);
  assert.equal(distribution.meanAbsolute, 24);
  const sparseDistribution = seasonalGroups(
    distributionRows([-10, -5, 0, 5]),
    "UTC",
  ).hourly[12];
  assert.equal(sparseDistribution.median, -2.5);
  assert.equal(sparseDistribution.p25, null);
  assert.equal(sparseDistribution.p75, null);
  const evenDistribution = seasonalGroups(
    distributionRows([-10, -5, 0, 5, 10, 100]),
    "UTC",
  ).hourly[12];
  assert.equal(evenDistribution.median, 2.5);
  assert.equal(evenDistribution.p25, -3.75);
  assert.equal(evenDistribution.p75, 8.75);
  const negativeDistribution = seasonalGroups(
    distributionRows([-10, -8, -6, -4, -2]),
    "UTC",
  ).hourly[12];
  assert.equal(negativeDistribution.p25, -8);
  assert.equal(negativeDistribution.p75, -4);
  assert.equal(seasonal.hourly[2].median, null);
  const mondayRows = Array.from({ length: 24 }, (_, index) => ({
    delivery_hour: new Date(Date.UTC(2026, 10, 2, index)).toISOString(),
    label_spread_usd_per_mwh: String(index - 12),
  }));
  const monday = seasonalGroups(mondayRows, "UTC").weekdays[0];
  assert.equal(monday.count, 24);
  assert.equal(monday.dates, 1);
  assert.equal(monday.median, -0.5);
  assert.equal(monday.p25, -6.25);
  assert.equal(monday.p75, 5.25);
  const twoMondays = seasonalGroups(
    [
      ...mondayRows,
      ...mondayRows.map((row) => ({
        ...row,
        delivery_hour: new Date(
          Date.parse(row.delivery_hour) + 7 * 86400000,
        ).toISOString(),
      })),
    ],
    "UTC",
  ).weekdays[0];
  assert.equal(twoMondays.count, 48);
  assert.equal(twoMondays.dates, 2);
  assert.equal(seasonal.weekdays[6].p25, null); // Two DST hours are not enough for a whisker.
  console.log(
    "Research targets, percentile ties, sparse samples, correlation, and feature bins: passed",
  );
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
