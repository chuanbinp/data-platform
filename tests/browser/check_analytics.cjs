/* Run against the preview server with NODE_PATH pointing to a Playwright install.
   Fixtures are synthetic and intercepted only in this isolated browser context. */
const { chromium } = require("playwright");
const assert = require("node:assert/strict");
const origin = process.env.ANALYTICS_URL || "http://127.0.0.1:8098";
const hour = 3600000;
const iso = (date) => new Date(date).toISOString();
const now = Math.floor(Date.now() / hour) * hour;

async function fixtures() {
  const catalog = await (
    await fetch(`${origin}/api/analytics/research/catalog`)
  ).json();
  const areas = await (
    await fetch(`${origin}/api/analytics/grid/catalog`)
  ).json();
  const prices = [
    42, 38, 45, 51, 47, 36, -8, 29, 44, 62, 48, 41, 37, 39, 58, 112, 71, 46, 43,
    35, 40, 54, 49, 31,
  ];
  const rows = Array.from({ length: 48 }, (_, i) => ({
    delivery_hour: iso(now - (48 - i) * hour),
    label_real_time_usd_per_mwh: String(prices[i % prices.length]),
    label_day_ahead_usd_per_mwh: "40",
    label_spread_usd_per_mwh: String(prices[i % prices.length] - 40),
    forecast_as_of: iso(now - (48 - i) * hour - hour / 2),
  }));
  for (const row of rows) {
    for (const feature of catalog.features) {
      row[feature.name] = feature.unit === "MWh" ? "18000" : "12";
      row[feature.source_hour] = row.delivery_hour;
      if (feature.available_at) row[feature.available_at] = row.forecast_as_of;
      if (feature.actual)
        row[feature.actual] = feature.unit === "MWh" ? "19000" : "16";
    }
  }
  for (const [index, row] of rows.entries()) {
    const before = 10 + (index % 4) * 0.2;
    const revision = ((index % 3) - 1) * 0.5;
    Object.assign(row, {
      temperature_forecast_day_ahead_c: String(before),
      temperature_forecast_c: String(before + revision),
      temperature_forecast_revision_c: String(revision),
      demand_forecast_day_ahead_mwh: "17500",
      demand_forecast_at_cutoff_mwh: "18000",
      demand_forecast_revision_mwh: "500",
    });
    for (const signal of catalog.signals)
      row[signal.name] = String(
        signal.operation === "volatility"
          ? 1 + (index % 4)
          : ((index % 9) - 4) * 0.5,
      );
    for (let lag = 1; lag <= 5; lag++) {
      row[`demand_lag_${lag}_mwh`] = "19000";
      row[`demand_lag_${lag}_forecast_error_mwh`] = String(
        300 - (index % 5) * 150,
      );
      for (const [metric, unit, actual, errorUnit, error] of [
        ["temperature", "c", 16, "c", 1],
        ["dewpoint", "c", 8, "c", 0.5],
        ["relative_humidity", "pct", 65, "pp", 3],
        ["wind_speed", "ms", 4, "ms", -0.5],
      ]) {
        row[`weather_${metric}_lag_${lag}_${unit}`] = String(actual);
        row[`weather_${metric}_lag_${lag}_forecast_error_${errorUnit}`] =
          String(error);
      }
    }
  }
  const snapshot = Object.fromEntries(
    Object.entries(rows.at(-1)).filter(
      ([name]) => !catalog.signals.some((signal) => signal.name === name),
    ),
  );
  const errors = catalog.features
    .filter((f) => f.actual)
    .map((f) => ({
      feature: f.name,
      actual: snapshot[f.actual],
      forecast: String(Number(snapshot[f.actual]) - Number(snapshot[f.name])),
      error: snapshot[f.name],
      unit: f.unit,
      source_hour: snapshot[f.source_hour],
      forecast_available_at: snapshot.forecast_as_of,
    }));
  const grid = {
    metric: "demand",
    period: iso(now - hour),
    latest_period: iso(now - hour),
    hours_ago: 0,
    areas: areas.respondents
      .filter((a) => a.type === "region")
      .map((a, i) => ({
        ...a,
        value: String(10000 + i * 2000),
        units: "MWh",
        period: iso(now - hour),
      })),
    latest: Object.fromEntries(
      ["US48", "NYIS"].map((code) => [
        code,
        {
          value: code === "US48" ? "450000" : "18000",
          value_units: "MWh",
          period: iso(now - hour),
        },
      ]),
    ),
  };
  grid.national_demand = grid.latest.US48;
  const cityData = [
    ["nyc", "New York City", "KJFK", -73.78, 40.64],
    ["albany", "Albany", "KALB", -73.8, 42.75],
    ["buffalo", "Buffalo", "KBUF", -78.73, 42.94],
    ["rochester", "Rochester", "KROC", -77.67, 43.12],
    ["syracuse", "Syracuse", "KSYR", -76.11, 43.11],
  ];
  const station = (
    [location, location_name, station_id, longitude, latitude],
    i = 0,
  ) => ({
    location,
    location_name,
    station_id,
    longitude,
    latitude,
    temperature_c: String(10 + (i % 8)),
    relative_humidity_pct: "65",
    wind_speed_ms: "4",
    period: iso(now),
    known_from: iso(now),
    source_updated_at: iso(now),
    precipitation_probability_pct: "20",
  });
  const weather = {
    available: true,
    latest: cityData.map((c, i) => station(c, i)),
    observations: cityData.flatMap((c) =>
      rows.map((r, i) => ({ ...station(c, i), period: r.delivery_hour })),
    ),
    forecasts: cityData.flatMap((c) =>
      Array.from({ length: 48 }, (_, i) => ({
        ...station(c, i),
        period: iso(now + i * hour),
        period_end: iso(now + (i + 1) * hour),
      })),
    ),
  };
  weather.latest = weather.latest.map((row, index) => ({
    ...row,
    wind_speed_ms: index === 2 ? row.wind_speed_ms : null,
    relative_humidity_pct: index === 1 ? null : row.relative_humidity_pct,
    period: iso(now - (index % 2) * 25 * 60000),
  }));
  weather.forecasts = weather.forecasts.filter(
    (row) =>
      row.location !== "albany" || Date.parse(row.period) < now + 10 * hour,
  );
  const market = {
    available: true,
    rows,
    latest: snapshot,
    snapshot,
    errors,
    summary: {
      hours: 48,
      labels: 48,
      mean_absolute_spread: "8.1",
      positive_share: "0.6",
      max_absolute_spread: "14",
    },
  };
  const detail = Object.fromEntries(
    [
      "demand",
      "demand_forecast",
      "net_generation",
      "total_interchange",
      "prior_day_demand",
    ].map((name) => [
      name,
      rows.map((r, i) => ({
        period:
          name === "prior_day_demand"
            ? iso(Date.parse(r.delivery_hour) - 24 * hour)
            : r.delivery_hour,
        respondent: "NYIS",
        value: String(name === "total_interchange" ? -1000 : 18000 + i * 100),
        value_units: "MWh",
      })),
    ]),
  );
  detail.fuel = rows.flatMap((r) =>
    ["NG", "NUC", "WND"].map((fueltype) => ({
      period: r.delivery_hour,
      respondent: "NYIS",
      fueltype,
      fuel_name: fueltype,
      generation: "5000",
      generation_units: "MWh",
    })),
  );
  const demand = {
    latest: {
      US48: { period: iso(now - hour), value: "450", change_pct: "5" },
      NYIS: { period: iso(now - hour), value: "18", change_pct: "2" },
      share: { period: iso(now - hour), value: "4", change_pp: "-0.1" },
    },
    trend: rows.map((row, index) => ({
      period: row.delivery_hour,
      US48: index === 4 ? null : String(430 + index),
      NYIS: index === 4 ? null : String(17 + index / 100),
      share:
        index === 4 ? null : String(((17 + index / 100) / (430 + index)) * 100),
    })),
  };
  return {
    catalog,
    market,
    grid,
    demand,
    weather,
    detail,
    errors,
    rows,
    snapshot,
  };
}

(async () => {
  const data = await fixtures();
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROME_PATH ||
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
  });
  const failures = [];
  const context = await browser.newContext();
  await context.addInitScript(() => {
    document.addEventListener("DOMContentLoaded", () => {
      const badge = document.createElement("div");
      badge.textContent = "SYNTHETIC TEST DATA · layout verification";
      Object.assign(badge.style, {
        position: "fixed",
        right: "8px",
        bottom: "4px",
        zIndex: 100,
        background: "#111e2e",
        color: "#fff",
        padding: "5px 9px",
        borderRadius: "4px",
        font: "10px system-ui",
      });
      document.body.append(badge);
    });
  });
  await context.route("**/api/analytics/**", async (route) => {
    const url = new URL(route.request().url());
    const endpoint = url.pathname.replace("/api/analytics/", "");
    if (endpoint.endsWith("catalog")) return route.continue();
    const feature = url.searchParams.get("feature");
    const start = Date.parse(url.searchParams.get("start"));
    const end = Date.parse(url.searchParams.get("end"));
    const rows = data.rows.filter(
      (row) =>
        Date.parse(row.delivery_hour) >= start &&
        Date.parse(row.delivery_hour) < end,
    );
    const spreads = rows.map((row) => Number(row.label_spread_usd_per_mwh));
    const market = {
      ...data.market,
      rows,
      summary: {
        hours: rows.length,
        labels: rows.length,
        mean_absolute_spread:
          spreads.reduce((sum, value) => sum + Math.abs(value), 0) /
          spreads.length,
        positive_share:
          spreads.filter((value) => value > 0).length / spreads.length,
        max_absolute_spread: Math.max(...spreads.map(Math.abs)),
      },
    };
    const gridDetail = Object.fromEntries(
      Object.entries(data.detail).map(([key, values]) => [
        key,
        values.filter((row) => {
          const stamp =
            Date.parse(row.period) +
            (key === "prior_day_demand" ? 24 * hour : 0);
          return stamp >= start && stamp < end;
        }),
      ]),
    );
    let selectedMetadata =
      data.catalog.signals.find((f) => f.name === feature) ||
      data.catalog.features.find((f) => f.name === feature);
    if (selectedMetadata?.comparison_lags?.length) {
      const lag = Number(url.searchParams.get("comparison_lag") || 2);
      selectedMetadata = {
        ...selectedMetadata,
        label: `${selectedMetadata.label} · ${lag - 1}h`,
        inputs: [
          selectedMetadata.inputs[0],
          selectedMetadata.inputs[1].replace("_lag_2_", `_lag_${lag}_`),
        ],
        definition: `Lag 1 minus lag ${lag}; source timestamps ${lag - 1} hours apart.`,
      };
    }
    if (selectedMetadata?.observation_lags?.length) {
      const lag = Number(url.searchParams.get("observation_lag") || 1);
      selectedMetadata = {
        ...selectedMetadata,
        label: `${selectedMetadata.label} · lag ${lag}`,
        inputs: selectedMetadata.inputs.map((name) =>
          name.replace("_lag_1_", `_lag_${lag}_`),
        ),
      };
    }
    const payload = {
      overview: {
        market,
        market_trend: data.rows,
        grid: data.grid,
        demand: data.demand,
        weather: data.weather,
      },
      energy: market,
      "research/snapshot": { snapshot: data.snapshot, errors: data.errors },
      "research/history": {
        rows: rows.map((row) => ({
          ...row,
          source_age_hours: "2.5",
          signal_inputs: (selectedMetadata?.inputs || []).map((name) => ({
            name,
            label: name.replaceAll("_", " "),
            value: row[name],
            unit: data.catalog.features.find((f) => f.name === name).unit,
            source_hour: iso(Date.parse(row.delivery_hour) - 3 * hour),
          })),
        })),
        feature: selectedMetadata,
        unavailable_reasons: rows.some((row) => row[feature] == null)
          ? {
              "Missing inputs": rows.filter((row) => row[feature] == null)
                .length,
            }
          : {},
      },
      "research/observed": {
        rows: rows.map((r) => ({
          period: r.delivery_hour,
          value: r[feature],
        })),
        feature: data.catalog.features.find((f) => f.name === feature),
      },
      "grid/overview": {
        ...data.grid,
        metric: url.searchParams.get("metric") || "demand",
        hours_ago: Number(url.searchParams.get("hours_ago") || 0),
        period: iso(
          Date.parse(data.grid.latest_period) -
            Number(url.searchParams.get("hours_ago") || 0) * hour,
        ),
        areas: data.grid.areas.map((area) => ({
          ...area,
          value:
            area.value === null
              ? null
              : String(
                  Number(area.value) +
                    Number(url.searchParams.get("hours_ago") || 0) * 1000,
                ),
        })),
      },
      "grid/detail": gridDetail,
      weather: data.weather,
    }[endpoint];
    if (!payload) throw new Error(`Unmocked analytics route: ${endpoint}`);
    await route.fulfill({ json: { ...payload, fetched_at: iso(Date.now()) } });
  });
  const page = await context.newPage();
  async function researchPage(name) {
    if (
      page.viewportSize().width <= 760 &&
      (await page.locator("#nav-toggle").getAttribute("aria-expanded")) !==
        "true"
    )
      await page.locator("#nav-toggle").click();
    await page.getByRole("link", { name, exact: true }).click();
  }
  page.on("pageerror", (error) => failures.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") failures.push(message.text());
  });
  for (const [width, height] of [
    [1920, 1080],
    [1920, 950],
    [1600, 950],
    [1440, 900],
    [768, 1024],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin);
    await page.locator(".overview-layout").waitFor();
    await page.waitForFunction(
      () => document.querySelectorAll(".chart svg").length === 15,
    );
    const headerControls = await page.evaluate(() =>
      (innerWidth > 760
        ? [
            "#period",
            "#timezone",
            "#temperature-unit",
            "#pause-updates",
            "#refresh-analytics",
          ]
        : [
            "#period",
            "#settings-toggle",
            "#pause-updates",
            "#refresh-analytics",
          ]
      ).map((selector) => {
        const box = document.querySelector(selector).getBoundingClientRect();
        return { top: box.top, bottom: box.bottom };
      }),
    );
    assert.equal(await page.locator("#period").inputValue(), "168");
    assert(
      await page.locator("#analytics-refresh-status").isVisible(),
      "Refresh countdown must be visible on desktop and mobile",
    );
    assert.equal(await page.locator("#period-scope").count(), 0);
    if (width <= 760) {
      const headerLayout = await page.evaluate(() => {
        const title = document
          .querySelector("#page-title")
          .getBoundingClientRect();
        const pause = document
          .querySelector("#pause-updates")
          .getBoundingClientRect();
        const history = document
          .querySelector("#period")
          .getBoundingClientRect();
        const settings = document
          .querySelector("#settings-toggle")
          .getBoundingClientRect();
        return {
          titleTop: title.top,
          pauseTop: pause.top,
          titleRight: title.right,
          pauseLeft: pause.left,
          historyTop: history.top,
          settingsTop: settings.top,
          fetchedTop: document
            .querySelector("#analytics-status")
            .getBoundingClientRect().top,
          countdownTop: document
            .querySelector("#analytics-refresh-status")
            .getBoundingClientRect().top,
        };
      });
      assert(
        Math.abs(headerLayout.titleTop - headerLayout.pauseTop) <= 1 &&
          headerLayout.titleRight < headerLayout.pauseLeft,
        JSON.stringify(headerLayout),
      );
      assert(
        Math.abs(headerLayout.fetchedTop - headerLayout.countdownTop) <= 1,
        JSON.stringify(headerLayout),
      );
      assert(
        Math.abs(headerLayout.historyTop - headerLayout.settingsTop) <= 1,
        JSON.stringify(headerLayout),
      );
    }

    if (width <= 760) {
      const mobileControls = await page
        .locator(".analytics-refresh-controls")
        .evaluate((node) => {
          const buttons = [...node.querySelectorAll("button")];
          return {
            buttons: buttons.map((button) => ({
              width: button.getBoundingClientRect().width,
              height: button.getBoundingClientRect().height,
              label: getComputedStyle(button.querySelector(".button-label"))
                .display,
            })),
            timerBelow:
              document
                .querySelector("#analytics-refresh-status")
                .getBoundingClientRect().top >=
              buttons[0].getBoundingClientRect().bottom,
          };
        });
      assert(
        mobileControls.buttons.every(
          (button) =>
            button.width === 32 &&
            button.height === 32 &&
            button.label === "none",
        ),
        JSON.stringify(mobileControls),
      );
      assert(mobileControls.timerBelow);
      assert(
        (
          await page.locator("#analytics-refresh-status").textContent()
        ).startsWith("Refresh in "),
      );
    }
    const aligned = width > 760 ? headerControls : headerControls.slice(2);
    assert(
      aligned.every(
        (box) =>
          Math.abs(box.top - aligned[0].top) <= 1 &&
          Math.abs(box.bottom - aligned[0].bottom) <= 1,
      ),
      `Header controls should align at ${width}px: ${JSON.stringify(headerControls)}`,
    );
    assert.equal(
      await page
        .locator(".overview-layout > .analytics-panel")
        .nth(1)
        .locator("h2")
        .textContent(),
      "New York weather",
    );
    assert.equal(
      await page
        .locator(".overview-layout > .analytics-panel")
        .nth(2)
        .locator("h2")
        .textContent(),
      "USA electricity",
    );
    if (width > 760) {
      const controlLayout = await page
        .locator(".overview-grid-controls")
        .evaluate((node) => ({
          metricRight: node.querySelector("label").getBoundingClientRect()
            .right,
          hourLeft: node
            .querySelector(".grid-hour-control")
            .getBoundingClientRect().left,
        }));
      assert(
        controlLayout.metricRight < controlLayout.hourLeft,
        "Desktop map controls must share a row",
      );
    }
    if (width === 1920 && height === 1080) {
      assert(
        await page
          .locator("#overview-grid-map")
          .evaluate((node) => node.clientHeight >= 230),
        "Overview map should retain enough drawing height",
      );
    }
    assert.equal(await page.locator(".metric-card").count(), 6);
    assert.equal(await page.locator(".metric-sparkline").count(), 6);
    const shareCard = page.locator(".metric-card").last();
    assert((await shareCard.textContent()).includes("4%"));
    assert(
      (await shareCard.textContent()).includes("−0.1 pp") ||
        (await shareCard.textContent()).includes("-0.1 pp"),
    );
    const metricTrends = await page
      .locator(".metric-sparkline")
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const option = echarts.getInstanceByDom(node).getOption();
          return {
            series: option.series.length,
            tooltip: option.tooltip[0].show,
            silent: option.series.every((series) => series.silent),
            gaps: option.series[0].data.some((point) => point[1] === null),
            hours: (option.xAxis[0].max - option.xAxis[0].min) / 3600000,
            points: option.series[0].data.length,
            smooth: option.series[0].smooth,
          };
        }),
      );
    assert.equal(metricTrends[0].series, 1);
    assert(
      metricTrends.every((trend) => trend.hours === 24 && trend.points === 24),
    );
    assert(
      metricTrends.every(
        (trend) => !trend.smooth && !trend.tooltip && trend.silent,
      ),
    );
    const gridCaption = await page
      .locator(".overview-grid > .panel-note")
      .textContent();
    assert(
      /^Hour ending [A-Z][a-z]{2} \d+, \d+(?::\d{2})? [AP]M (EST|EDT|UTC)$/.test(
        gridCaption,
      ),
      gridCaption,
    );
    const cutoffCaption = await page
      .locator(".signal-list + .panel-note")
      .textContent();
    assert(
      /^Prediction cutoff [A-Z][a-z]{2} \d+, \d+(?::\d{2})? [AP]M (EST|EDT|UTC)$/.test(
        cutoffCaption,
      ),
      cutoffCaption,
    );
    assert.equal(
      await page.locator("#overview-grid-ranking li").count(),
      3,
      "Demand ranking should show three positive regions",
    );
    if (width >= 1200)
      assert(
        await page
          .locator("#overview-grid-ranking")
          .evaluate(
            (node) =>
              node.getBoundingClientRect().left >=
              document
                .querySelector("#overview-grid-map")
                .getBoundingClientRect().right,
          ),
        "Rankings should sit to the map’s right",
      );
    const plotted = await page.evaluate(() => {
      const series = echarts
        .getInstanceByDom(document.querySelector(".price-chart"))
        .getOption().series[0];
      return { data: series.data, smooth: series.smooth };
    });
    const end = Math.floor(Date.now() / hour) * hour;
    assert.deepEqual(
      plotted.data,
      data.rows
        .filter(
          (row) =>
            Date.parse(row.delivery_hour) >= end - 168 * hour &&
            Date.parse(row.delivery_hour) < end,
        )
        .map((row) => [
          Date.parse(row.delivery_hour),
          Number(row.label_real_time_usd_per_mwh),
        ]),
    );
    assert(!plotted.smooth, "Market prices must not be smoothed");
    const layout = await page.evaluate(() => ({
      width: innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      height: innerHeight,
      contentBottom: document
        .querySelector(".overview-layout")
        .getBoundingClientRect().bottom,
      panelOverflow: [...document.querySelectorAll(".analytics-panel")].map(
        (p) => [p.clientHeight, p.scrollHeight],
      ),
      weather: [
        ...document.querySelectorAll(
          ".weather-body,.city-list,.city-summary,.city-sparkline",
        ),
      ].map((p) => [
        p.className,
        p.clientHeight,
        p.scrollHeight,
        getComputedStyle(p).gridTemplateRows,
      ]),
    }));
    assert(
      layout.documentWidth <= width,
      `Horizontal overflow at ${width}: ${JSON.stringify(layout)}`,
    );
    if (width >= 1600 && height >= 950) {
      assert(
        layout.contentBottom <= height,
        `Overview exceeds viewport: ${JSON.stringify(layout)}`,
      );
      assert(
        layout.panelOverflow.every(([client, scroll]) => scroll <= client + 1),
        `Panel overflows: ${JSON.stringify(layout)}`,
      );
    }
    const weatherLayout = await page.evaluate(() => {
      const rect = (node) => {
        const box = node.getBoundingClientRect();
        return {
          top: box.top,
          bottom: box.bottom,
          left: box.left,
          right: box.right,
        };
      };
      const body = rect(document.querySelector(".weather-body"));
      const mapColumn = rect(document.querySelector(".weather-map-column"));
      const legend = rect(document.querySelector(".weather-legend"));
      const rows = [...document.querySelectorAll(".city-summary")].map(
        (node) => ({ box: rect(node), contents: [...node.children].map(rect) }),
      );
      return { body, mapColumn, legend, rows };
    });
    assert(
      weatherLayout.legend.bottom <= weatherLayout.mapColumn.bottom + 1,
      "Map legend must stay inside the map column",
    );
    for (const row of weatherLayout.rows) {
      assert(
        row.contents.every(
          (item) =>
            item.top >= row.box.top - 1 && item.bottom <= row.box.bottom + 1,
        ),
        `City content must stay inside its row: ${JSON.stringify(row)}`,
      );
      const intersects =
        weatherLayout.legend.left < row.box.right &&
        weatherLayout.legend.right > row.box.left &&
        weatherLayout.legend.top < row.box.bottom &&
        weatherLayout.legend.bottom > row.box.top;
      assert(!intersects, "Map legend must not overlap city rows");
      assert(
        row.box.bottom <= weatherLayout.body.bottom + 1,
        "City rows must stay inside weather body",
      );
    }
    await page.screenshot({
      path: `/tmp/energy-overview-${width}.png`,
      fullPage: true,
    });
    console.log(`Overview ${width}×${height}: passed`);
  }
  const originalAreas = data.grid.areas;
  const signedValues = [
    10000,
    -3000,
    -1000,
    5000,
    2000,
    -6000,
    1000,
    -500,
    0,
    null,
  ];
  data.grid.areas = originalAreas.map((area, index) => ({
    ...area,
    value:
      signedValues[index] === null ? null : String(signedValues[index] ?? 0),
  }));
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.goto(origin);
  await page.locator("#overview-grid-ranking li").nth(5).waitFor();
  const rankedCodes = await page
    .locator("#overview-grid-ranking strong")
    .allTextContents();
  assert.deepEqual(
    rankedCodes,
    [0, 3, 4, 5, 1, 2].map((index) => originalAreas[index].code),
  );
  assert.equal(
    await page.locator("#overview-grid-ranking .rank-positive").count(),
    3,
  );
  assert.equal(
    await page.locator("#overview-grid-ranking .rank-negative").count(),
    3,
  );
  const colors = await page
    .locator("#overview-grid-ranking .rank-bar > span")
    .evaluateAll((nodes) =>
      nodes.map((node) => getComputedStyle(node).backgroundColor),
    );
  assert(
    colors.slice(0, 3).every((color) => color === "rgb(8, 127, 112)") &&
      colors.slice(3).every((color) => color === "rgb(189, 96, 77)"),
    `Ranking bars must use signed colors: ${colors}`,
  );
  await page.goto(origin + "/analytics/grid?metric=change");
  await page.locator("#grid-ranking li").nth(5).waitFor();
  assert.deepEqual(
    await page.locator("#grid-ranking strong").allTextContents(),
    rankedCodes,
  );
  assert.equal(await page.locator("#grid-ranking .rank-positive").count(), 3);
  assert.equal(await page.locator("#grid-ranking .rank-negative").count(), 3);
  const rankingFit = await page.locator(".grid-map-body").evaluate((node) => ({
    rankingBottom: node.querySelector(".grid-ranking").getBoundingClientRect()
      .bottom,
    timelineTop: document
      .querySelector(".grid-map-panel .grid-hour-control")
      .getBoundingClientRect().top,
  }));
  assert(
    rankingFit.rankingBottom <= rankingFit.timelineTop,
    "Rankings must not overlap the hour slider",
  );
  assert.deepEqual(
    await page
      .locator("#grid-ranking .rank-bar > span")
      .evaluateAll((nodes) =>
        nodes.map((node) => getComputedStyle(node).backgroundColor),
      ),
    colors,
  );
  data.grid.areas = data.grid.areas.map((area, index) => ({
    ...area,
    value: index === 1 ? "-3000" : Number(area.value) < 0 ? "0" : area.value,
  }));
  await page.goto(origin);
  await page.locator("#overview-grid-ranking li").nth(3).waitFor();
  assert.equal(
    await page.locator("#overview-grid-ranking li").count(),
    4,
    "Only existing negative regions should be shown",
  );
  assert.equal(
    await page.locator("#overview-grid-ranking .rank-negative").count(),
    1,
  );
  await page.goto(origin + "/analytics/grid?metric=change");
  await page.locator("#grid-ranking li").nth(3).waitFor();
  assert.equal(await page.locator("#grid-ranking li").count(), 4);
  assert.equal(await page.locator("#grid-ranking .rank-negative").count(), 1);
  data.grid.areas = originalAreas;
  console.log("Overview card order and signed regional rankings: passed");
  for (const route of [
    "/analytics/market",
    "/analytics/grid",
    "/analytics/weather",
  ]) {
    for (const width of [1920, 1440, 390]) {
      await page.setViewportSize({
        width,
        height: width === 1920 ? 1080 : width === 1440 ? 900 : 844,
      });
      await page.goto(origin + route);
      await page.locator(".detail-layout").first().waitFor();
      assert.equal(await page.locator("#period").inputValue(), "168");
      assert(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
        `${route} overflows at ${width}`,
      );
      if (route.endsWith("market")) {
        assert.equal(await page.locator("#period").inputValue(), "168");
        assert.equal(await page.locator("#page-title").textContent(), "Spread");
        assert.equal(
          await page.locator(".market-research > .market-tabs").count(),
          0,
          "Page navigation belongs in the sidebar",
        );
        assert.equal(await page.locator(".research-subnav a").count(), 4);
        assert.equal(
          await page.locator("#section-research").getAttribute("aria-current"),
          "page",
        );

        assert.equal(
          await page.locator("#research-feature").inputValue(),
          "demand_change_pct",
        );
        assert.equal(
          await page.locator(".market-summary-strip > div").count(),
          4,
        );
        async function marketFits() {
          if (width < 1440) return;
          const fit = await page.evaluate(() => ({
            bottom: document
              .querySelector(".market-research")
              .getBoundingClientRect().bottom,
            overflow:
              document.querySelector(".analytics-main").scrollHeight -
              document.querySelector(".analytics-main").clientHeight,
            panels: [
              ...document.querySelectorAll(".market-evidence .analytics-panel"),
            ].map((n) => n.scrollHeight - n.clientHeight),
            charts: [
              ...document.querySelectorAll(".market-evidence .chart"),
            ].map((n) => n.clientHeight),
          }));
          assert(
            fit.bottom <= (width === 1920 ? 1080 : 900) &&
              fit.overflow <= 1 &&
              fit.panels.every((n) => n <= 1),
            `Research must fit: ${JSON.stringify(fit)}`,
          );
          assert(
            fit.charts.every((n) => n >= 80),
            "Plots must remain readable",
          );
        }
        await marketFits();
        const marketCards = await page
          .locator(".market-summary-strip > div > span")
          .allTextContents();
        assert.deepEqual(marketCards, [
          "Average absolute spread",
          "Average spread",
          "Hours RT > DA",
          "90th-percentile absolute spread",
        ]);
        const marketStats = await page
          .locator(".market-summary-strip")
          .textContent();
        assert.equal(
          await page
            .getByRole("heading", { name: "Engineered features", exact: true })
            .count(),
          1,
        );
        assert.equal(
          await page.locator("#research-comparison-lag").inputValue(),
          "2",
        );
        await page.selectOption("#research-comparison-lag", "5");
        await page.waitForFunction(() =>
          document
            .querySelector(".research-question")
            ?.textContent.includes("lag 5"),
        );
        assert.equal(
          new URL(page.url()).searchParams.get("comparison_lag"),
          "5",
        );
        const actionAlignment = await page.evaluate(() => {
          const lag = document
            .querySelector("#research-comparison-lag")
            .getBoundingClientRect();
          const reset = document
            .querySelector("#research-reset-zoom")
            .getBoundingClientRect();
          return {
            gap: reset.left - lag.right,
            bottom: Math.abs(reset.bottom - lag.bottom),
          };
        });
        assert(
          actionAlignment.gap >= 0 && actionAlignment.bottom <= 1,
          "Lag and reset must share a row with aligned bottoms",
        );
        const zeroLines = await page
          .locator("#research-relationship")
          .evaluate((n) => {
            const option = echarts.getInstanceByDom(n).getOption();
            return {
              type: option.series[0].markLine.lineStyle.type,
              data: option.series[0].markLine.data.map((line) =>
                line.xAxis === 0 ? { xAxis: 0 } : { yAxis: line.yAxis },
              ),
            };
          });
        assert.equal(zeroLines.type, "solid");
        assert.deepEqual(zeroLines.data, [{ xAxis: 0 }, { yAxis: 0 }]);
        await marketFits();
        await page.getByRole("tab", { name: "Direction", exact: true }).click();
        await page.waitForFunction(
          () =>
            document
              .querySelector("#target-direction")
              ?.getAttribute("aria-selected") === "true",
        );
        assert(
          await page.locator("#research-relationship").evaluate((n) => {
            const options = echarts.getInstanceByDom(n).getOption();
            return (
              options.yAxis[0].max <= 100 &&
              options.dataZoom.length === 2 &&
              options.dataZoom.every((z) => z.type === "inside")
            );
          }),
        );
        const directionPlot = await page
          .locator("#research-relationship")
          .evaluate((node) => {
            const option = echarts.getInstanceByDom(node).getOption();
            return {
              type: option.series[0].type,
              xAxisType: option.xAxis[0].type,
              xAxisName: option.xAxis[0].name,
              points: option.series[0].data,
              baselineStyle: option.series[0].markLine.lineStyle.type,
              baseline: option.series[0].markLine.data[0].yAxis,
              tooltip: option.tooltip[0].formatter({
                dataIndex: 0,
                value: option.series[0].data[0],
              }),
            };
          });
        assert.equal(
          await page.locator(".market-summary-strip").textContent(),
          marketStats,
          "Market KPIs must remain independent of target and lag selection",
        );
        assert.equal(directionPlot.type, "scatter");
        assert.equal(directionPlot.xAxisType, "value");
        assert(!directionPlot.xAxisName.includes(" range"));
        assert(
          directionPlot.points.some(([x]) => x < 0),
          "Dot positions must use signed feature medians, not bin indices",
        );
        assert(
          directionPlot.tooltip.includes("median:") &&
            directionPlot.tooltip.includes("Range:"),
        );
        assert.equal(directionPlot.baselineStyle, "solid");
        assert.equal(
          directionPlot.baseline,
          (data.rows.filter((row) => Number(row.label_spread_usd_per_mwh) > 0)
            .length /
            data.rows.length) *
            100,
        );
        assert(
          directionPlot.tooltip.includes("event hours") &&
            directionPlot.tooltip.includes("Overall selected-window rate"),
        );
        await marketFits();
        await page
          .getByRole("tab", { name: "Large deviations", exact: true })
          .click();
        await page.locator(".tail-definition").waitFor();
        assert(
          (await page.locator(".tail-definition").textContent()).includes(
            "90th percentile",
          ),
        );
        assert.equal(
          await page
            .locator(".market-spread-bars")
            .evaluate(
              (n) =>
                echarts.getInstanceByDom(n).getOption().series[0].markLine.data
                  .length,
            ),
          2,
        );
        const tailPlot = await page
          .locator("#research-relationship")
          .evaluate((node) => {
            const chart = echarts.getInstanceByDom(node),
              option = chart.getOption();
            chart.dispatchAction({
              type: "dataZoom",
              dataZoomIndex: 0,
              start: 25,
              end: 75,
            });
            return {
              names: option.series.map((s) => s.name),
              count: option.series.reduce((n, s) => n + s.data.length, 0),
              zoom: chart.getOption().dataZoom[0].start,
              thresholds: option.series[0].markLine.data
                .slice(2)
                .map((line) => line.yAxis),
            };
          });
        assert.deepEqual(tailPlot.names, [
          "Typical hours",
          "Large positive spread",
          "Large negative spread",
        ]);
        assert.equal(tailPlot.count, data.rows.length);
        assert.equal(tailPlot.zoom, 25);
        assert.equal(tailPlot.thresholds.length, 2);
        await page.locator("#research-reset-zoom").click();
        await page.waitForFunction(() =>
          echarts
            .getInstanceByDom(document.querySelector("#research-relationship"))
            .getOption()
            .dataZoom.every((z) => z.start === 0 && z.end === 100),
        );
        await page.selectOption("#deviation-view", "rate");
        await page.waitForFunction(
          () =>
            echarts
              .getInstanceByDom(
                document.querySelector("#research-relationship"),
              )
              .getOption().series.length === 1,
        );
        const tailBaseline = await page
          .locator("#research-relationship")
          .evaluate(
            (node) =>
              echarts.getInstanceByDom(node).getOption().series[0].markLine
                .data[0].yAxis,
          );
        assert(tailBaseline >= 10 && tailBaseline <= 100);
        await marketFits();
        await page.getByRole("tab", { name: "History", exact: true }).click();
        await page.selectOption("#research-group", "Forecasts");
        await page.waitForFunction(
          () =>
            document.querySelector("#research-feature")?.value ===
            "temperature_revision_c",
        );
        await page.waitForFunction(
          () =>
            echarts
              .getInstanceByDom(document.querySelector("#research-history"))
              ?.getOption().series.length === 1,
        );
        await marketFits();
        assert.equal(await page.locator("#research-comparison-lag").count(), 0);
        assert.equal(
          await page
            .locator("#research-history")
            .evaluate(
              (n) =>
                echarts.getInstanceByDom(n).getOption().series[0].markLine
                  .lineStyle.type,
            ),
          "solid",
        );
        await page.selectOption("#research-group", "Forecast errors");
        await page.waitForFunction(
          () =>
            document.querySelector("#research-feature")?.value ===
            "demand_forecast_error_pct",
        );
        const tooltip = await page
          .locator("#research-history")
          .evaluate((node) => {
            const option = echarts.getInstanceByDom(node).getOption();
            return option.tooltip[0].formatter([
              { value: option.series[0].data[0] },
            ]);
          });
        assert(
          tooltip.includes("%") &&
            tooltip.includes("MWh") &&
            tooltip.toLowerCase().includes("source age"),
          "History tooltip should include engineered units, underlying inputs, and source age",
        );
        await marketFits();
        await page.selectOption(
          "#research-feature",
          "weather_temperature_forecast_error_c",
        );
        await page.waitForFunction(
          () =>
            document.querySelector("#research-feature")?.value ===
              "weather_temperature_forecast_error_c" &&
            document.querySelector("#research-observation-lag"),
        );
        await page.selectOption("#research-observation-lag", "5");
        await page.waitForFunction(() =>
          echarts
            .getInstanceByDom(document.querySelector("#research-history"))
            ?.getOption()
            .series[0].name.includes("lag 5"),
        );
        assert.equal(
          new URL(page.url()).searchParams.get("observation_lag"),
          "5",
        );
        assert.equal(await page.locator("#research-comparison-lag").count(), 0);
        assert.equal(
          await page.locator("#research-observation-lag option").count(),
          5,
        );
        await marketFits();
        await page.selectOption("#research-group", "Weather");
        await page.waitForFunction(
          () =>
            document.querySelector("#research-feature")?.value ===
            "weather_temperature_change_c",
        );
        assert.equal(await page.locator("#research-feature option").count(), 4);
        assert.equal(
          await page.locator("#research-observation-lag").count(),
          0,
        );
        assert.equal(await page.locator("#research-comparison-lag").count(), 1);
        await marketFits();
        await page.selectOption("#research-group", "Fuel");
        await page.waitForFunction(
          () =>
            document.querySelector("#research-feature")?.value ===
            "gas_generation_change_gwh",
        );
        assert.equal(
          await page.locator("#research-feature option").count(),
          16,
        );
        await page.selectOption("#research-group", "Market");
        await page.waitForFunction(
          () =>
            document.querySelector("#research-feature")?.value ===
            "price_change_usd_per_mwh",
        );
        assert.equal(await page.locator("#research-feature option").count(), 3);
        await page.selectOption(
          "#research-feature",
          "price_change_volatility_usd_per_mwh",
        );
        await page.waitForFunction(
          () =>
            document.querySelector("#research-history svg") &&
            new URLSearchParams(location.search).get("feature") ===
              "price_change_volatility_usd_per_mwh",
        );
        await marketFits();
        await researchPage("Point in time data");
        await page.locator(".market-data").waitFor();
        const shownColumns = await page
          .locator("#snapshot-columns [data-column]")
          .evaluateAll((nodes) => nodes.map((node) => node.dataset.column));
        assert.deepEqual(
          [...shownColumns].sort(),
          Object.keys(data.snapshot).sort(),
          "Every snapshot column must appear exactly once",
        );
        assert.equal(new Set(shownColumns).size, shownColumns.length);
        assert(
          !(
            await page.locator("#snapshot-columns th").allTextContents()
          ).includes("Source hour"),
          "Feature tables should show only the requested value and availability columns",
        );
        assert.equal(
          await page.locator("#snapshot-columns details").count(),
          0,
          "All data sections should be expanded",
        );
        await page
          .getByRole("heading", { name: "Actual vs forecast", exact: true })
          .waitFor();
        await page
          .getByRole("heading", {
            name: "Labels & audit metadata",
            exact: true,
          })
          .waitFor();
        await researchPage("Research guide");
        await page.locator(".market-guide").waitFor();
        assert(
          !(await page.locator(".market-guide").textContent()).includes(
            "Ten engineered",
          ),
        );
        assert(
          (await page.locator(".market-guide #market-content").textContent())
            .length < 2000,
          "Research guide should stay concise",
        );
        assert.equal(await page.locator("#snapshot-columns").count(), 0);
        assert.equal(
          await page.locator("#spread-patterns").count(),
          0,
          "Heatmap remains exclusive to Seasonality",
        );
        const originalProfileRows = data.rows;
        data.rows = [0, 48, 96]
          .flatMap((shift, index) =>
            originalProfileRows.map((row) => {
              const spread =
                Number(row.label_spread_usd_per_mwh) + (index - 1) * 6;
              return {
                ...row,
                delivery_hour: iso(
                  Date.parse(row.delivery_hour) - shift * hour,
                ),
                label_spread_usd_per_mwh: String(spread),
                label_real_time_usd_per_mwh: String(
                  Number(row.label_day_ahead_usd_per_mwh) + spread,
                ),
              };
            }),
          )
          .sort(
            (a, b) => Date.parse(a.delivery_hour) - Date.parse(b.delivery_hour),
          );
        await researchPage("Seasonality");
        await page.locator(".market-seasonality .chart svg").nth(2).waitFor();
        assert.equal(
          await page.locator(".seasonality-charts .chart").count(),
          3,
        );
        assert.equal(
          await page
            .locator(".seasonality-charts .chart")
            .nth(1)
            .evaluate(
              (node) =>
                echarts.getInstanceByDom(node).getOption().series[0].data
                  .length,
            ),
          24,
        );
        assert.equal(
          await page
            .locator(".seasonality-charts .chart")
            .nth(2)
            .evaluate(
              (node) =>
                echarts.getInstanceByDom(node).getOption().series[0].data
                  .length,
            ),
          7,
        );
        const hourlyProfile = await page
          .locator(".seasonality-charts .chart")
          .nth(1)
          .evaluate((node) => {
            const chart = echarts.getInstanceByDom(node),
              option = chart.getOption();
            const upper = chart.getModel().getSeriesByIndex(2).getData();
            const dimension = upper.getCalculationInfo("stackResultDimension");
            return {
              names: option.series.map((series) => series.name),
              lower: option.series[1].data,
              width: option.series[2].data,
              upper: option.series[2].data.map((_, index) =>
                upper.get(dimension, index),
              ),
              strategy: option.series[2].stackStrategy,
              tooltip: option.tooltip[0].formatter([{ dataIndex: 0 }]),
            };
          });
        assert.deepEqual(hourlyProfile.names, [
          "Median spread",
          "IQR lower bound",
          "Middle 50%",
        ]);
        assert.equal(hourlyProfile.strategy, "all");
        assert(
          hourlyProfile.width.every((value) => Math.abs(value - 9) < 1e-8),
        );
        assert(
          hourlyProfile.upper.every(
            (value, index) =>
              Math.abs(
                value - hourlyProfile.lower[index] - hourlyProfile.width[index],
              ) < 1e-8,
          ),
          "Ribbon bounds must stack correctly through negative values and zero",
        );
        assert(
          hourlyProfile.tooltip.includes("Median spread") &&
            hourlyProfile.tooltip.includes("P25–P75") &&
            hourlyProfile.tooltip.includes("Mean absolute spread") &&
            hourlyProfile.tooltip.includes("6 delivery hours"),
        );
        const weekdayProfile = await page
          .locator(".seasonality-charts .chart")
          .nth(2)
          .evaluate((node) => {
            const chart = echarts.getInstanceByDom(node),
              option = chart.getOption();
            const whisker = option.series[1];
            const sample = whisker.renderItem(
              {},
              {
                value: (index) => [0, -5, 5][index],
                coord: (point) => [100, 200 - point[1] * 10],
              },
            );
            return {
              type: option.series[0].type,
              name: option.series[0].name,
              whiskers: whisker.data,
              encode: whisker.encode,
              shapes: sample.children,
              extent: chart
                .getModel()
                .getComponent("yAxis")
                .axis.scale.getExtent(),
              tooltip: option.tooltip[0].formatter([
                { seriesIndex: 0, dataIndex: 0 },
              ]),
            };
          });
        assert.equal(weekdayProfile.type, "bar");
        assert.equal(weekdayProfile.name, "Median spread");
        assert.deepEqual(weekdayProfile.encode.y, [1, 2]);
        assert(
          weekdayProfile.whiskers.every(
            (row) =>
              row[1] <= row[2] &&
              row[1] >= weekdayProfile.extent[0] &&
              row[2] <= weekdayProfile.extent[1],
          ),
          "Axis must contain the true percentile bounds",
        );
        assert.equal(weekdayProfile.shapes.length, 3);
        assert.equal(weekdayProfile.shapes[0].shape.y1, 250);
        assert.equal(weekdayProfile.shapes[0].shape.y2, 150);
        assert(
          weekdayProfile.tooltip.includes("delivery hours ·") &&
            weekdayProfile.tooltip.includes("Monday") &&
            weekdayProfile.tooltip.includes("Median spread") &&
            weekdayProfile.tooltip.includes("Mean absolute spread"),
        );
        if (width >= 1440) {
          const seasonFit = await page.evaluate(() => ({
            bottom: document
              .querySelector(".market-seasonality")
              .getBoundingClientRect().bottom,
            height: innerHeight,
            overflow:
              document.querySelector(".analytics-main").scrollHeight -
              document.querySelector(".analytics-main").clientHeight,
            panels: [
              ...document.querySelectorAll(
                ".seasonality-charts .analytics-panel",
              ),
            ].map((n) => n.scrollHeight - n.clientHeight),
          }));
          assert(
            seasonFit.bottom <= seasonFit.height &&
              seasonFit.overflow <= 1 &&
              seasonFit.panels.every((n) => n <= 1),
            `Seasonality must fit: ${JSON.stringify(seasonFit)}`,
          );
        }
        await page.screenshot({
          path: `/tmp/energy-seasonality-${width}.png`,
          fullPage: true,
        });
        await page.selectOption("#period", "24");
        await page.waitForFunction(() =>
          echarts
            .getInstanceByDom(
              document.querySelectorAll(".seasonality-charts .chart")[1],
            )
            ?.getOption()
            .series[1].data.every((value) => value === null),
        );
        assert(
          (
            await page
              .locator(".seasonality-charts .chart")
              .nth(1)
              .evaluate((node) =>
                echarts
                  .getInstanceByDom(node)
                  .getOption()
                  .tooltip[0].formatter([{ dataIndex: 0 }]),
              )
          ).includes("requires 5 observations"),
        );
        await page.selectOption("#period", "168");
        await page.waitForFunction(() =>
          echarts
            .getInstanceByDom(
              document.querySelectorAll(".seasonality-charts .chart")[1],
            )
            ?.getOption()
            .series[1].data.some((value) => value !== null),
        );
        data.rows = originalProfileRows;
        await researchPage("Spread");
        await page.locator(".market-research").waitFor();
        await page.getByRole("tab", { name: "Spread", exact: true }).click();
        await page
          .getByRole("tab", { name: "Relationship", exact: true })
          .click();
        await page.selectOption("#research-group", "Grid");
        await page.waitForFunction(
          () =>
            document.querySelector("#research-feature")?.value ===
            "demand_change_pct",
        );
        await marketFits();
      }
      if (route.endsWith("grid")) {
        if (width >= 1440) {
          const fit = await page.evaluate(() => ({
            bottom: document
              .querySelector(".grid-dashboard")
              .getBoundingClientRect().bottom,
            height: innerHeight,
            mainHeight: document.querySelector(".analytics-main").clientHeight,
            mainScroll: document.querySelector(".analytics-main").scrollHeight,
            panels: [
              ...document.querySelectorAll(".grid-dashboard .analytics-panel"),
            ].map((node) => [node.clientHeight, node.scrollHeight]),
          }));
          assert(
            fit.bottom <= fit.height && fit.mainScroll <= fit.mainHeight + 1,
            `Grid should fit viewport: ${JSON.stringify(fit)}`,
          );
          assert(
            fit.panels.every(([height, scroll]) => scroll <= height + 1),
            `Grid panels must not overflow: ${JSON.stringify(fit)}`,
          );
        }
        assert.equal(
          await page.locator("#grid-ranking .rank-positive").count(),
          3,
        );
        assert.equal(
          await page.locator("#grid-ranking .rank-negative").count(),
          0,
        );
        if (width >= 1200) {
          assert(
            await page
              .locator("#grid-ranking")
              .evaluate(
                (node) =>
                  node.getBoundingClientRect().left >=
                  document.querySelector("#grid-map").getBoundingClientRect()
                    .right,
              ),
            "Grid ranking should sit to the right of the map",
          );
        }
        assert.equal(
          await page.locator(".dashboard-context .dashboard-metric").count(),
          5,
        );
        assert.equal(
          await page
            .locator(".grid-selected-context .dashboard-metric")
            .count(),
          4,
        );
        assert(
          (await page.locator(".grid-national-context").textContent()).includes(
            "450",
          ),
        );
        const nationalLayout = await page.evaluate(() => {
          const national = document.querySelector(".grid-national-context"),
            selected = document.querySelector(".grid-selected-context");
          const n = national.getBoundingClientRect(),
            a = selected.getBoundingClientRect(),
            style = getComputedStyle(national);
          return innerWidth >= 1200
            ? n.right <= a.left && style.borderRightWidth === "1px"
            : n.bottom <= a.top && style.borderBottomWidth === "1px";
        });
        assert(
          nationalLayout,
          "National demand must be visually separated from selected-area metrics",
        );
        assert.equal(
          await page
            .locator("#grid-fuel .chart")
            .evaluate(
              (node) =>
                echarts.getInstanceByDom(node).getOption().yAxis[0].scale,
            ),
          false,
          "Fuel areas should include zero",
        );
        await page
          .getByRole("button", { name: "Regional values and data notes" })
          .click();
        await page.locator("#grid-notes:popover-open").waitFor();
        await page
          .locator("#grid-notes")
          .getByRole("button", { name: "Close", exact: true })
          .click();
        assert.equal(
          await page
            .locator("#grid-map-metric")
            .evaluate(
              (node) =>
                node.closest(".analytics-panel").querySelector("#grid-map")?.id,
            ),
          "grid-map",
        );
        assert.equal(
          await page
            .locator("#grid-index")
            .evaluate((node) => node.closest(".analytics-panel").id),
          "grid-demand",
        );
        await page.locator("#grid-demand-options > summary").click();
        await page.selectOption("#grid-compare", "NE");
        await page.waitForFunction(() =>
          document
            .querySelector(".comparison-chips")
            ?.textContent.includes("NE"),
        );
        assert.equal(
          await page.locator("#grid-area").inputValue(),
          "NYIS",
          "Demand comparisons must not change the main reporting area",
        );
        assert(
          (await page.locator("#grid-supply h2").textContent()).startsWith(
            "NYIS",
          ),
        );
        assert(
          (await page.locator("#grid-fuel h2").textContent()).startsWith(
            "NYIS",
          ),
        );
        await page.waitForFunction(() =>
          echarts
            .getInstanceByDom(document.querySelector("#grid-demand .chart"))
            .getOption()
            .series.some((series) => series.name === "NE"),
        );
        await page
          .getByRole("button", { name: "Remove NE from demand comparison" })
          .click();
        await page.waitForFunction(
          () =>
            !document
              .querySelector(".comparison-chips")
              ?.textContent.includes("NE"),
        );
        await page.locator("#grid-demand-options > summary").click();
      }
      if (route.endsWith("weather")) {
        if (width >= 1440) {
          const fit = await page.evaluate(() => ({
            bottom: document
              .querySelector(".weather-dashboard")
              .getBoundingClientRect().bottom,
            height: innerHeight,
            overflow:
              document.querySelector(".analytics-main").scrollHeight -
              document.querySelector(".analytics-main").clientHeight,
            panels: [
              ...document.querySelectorAll(
                ".weather-dashboard .analytics-panel",
              ),
            ].map((node) => node.scrollHeight - node.clientHeight),
          }));
          assert(
            fit.bottom <= fit.height &&
              fit.overflow <= 1 &&
              fit.panels.every((value) => value <= 1),
            `Weather must fit viewport: ${JSON.stringify(fit)}`,
          );
        }
        if (width >= 1440) {
          assert(
            await page
              .locator(".weather-chart-pair .chart")
              .evaluateAll((nodes) =>
                nodes.every(
                  (node) => node.getBoundingClientRect().height >= 160,
                ),
              ),
            "Weather charts must fill their section with readable plot heights",
          );
        }
        assert.equal(
          await page.locator(".dashboard-context .dashboard-metric").count(),
          4,
        );
        assert.equal(
          await page
            .locator("#weather-metric")
            .evaluate((node) =>
              node.closest(".weather-section").getAttribute("aria-labelledby"),
            ),
          "weather-statewide-heading",
        );
        assert.equal(
          await page
            .locator("#weather-city")
            .evaluate((node) => node.getAttribute("aria-controls")),
          "weather-temperature weather-conditions",
        );
        await page
          .getByRole("button", { name: "Station readings and data notes" })
          .click();
        await page.locator("#weather-notes:popover-open").waitFor();
        assert.equal(await page.locator("#weather-notes tbody tr").count(), 5);
        await page
          .locator("#weather-notes")
          .getByRole("button", { name: "Close", exact: true })
          .click();
        await page.selectOption("#weather-metric", "relative_humidity_pct");
        await page.waitForFunction(
          () =>
            echarts
              .getInstanceByDom(
                document.querySelector("#weather-comparison .chart"),
              )
              .getOption().yAxis[0].name === "%",
        );
        assert(
          (
            await page.locator("#weather-temperature h2").textContent()
          ).startsWith("New York City"),
        );
        await page.locator("#weather-city").focus();
        await page.selectOption("#weather-city", "buffalo");
        await page.waitForFunction(() =>
          document
            .querySelector("#weather-temperature h2")
            ?.textContent.startsWith("Buffalo"),
        );
        assert.equal(
          await page.locator("#weather-metric").inputValue(),
          "relative_humidity_pct",
        );
        assert(
          await page
            .locator("#weather-city")
            .evaluate((node) => node === document.activeElement),
          "Selection focus should survive chart updates",
        );
        await page.selectOption("#weather-forecast-metric", "wind_speed_ms");
        await page.waitForFunction(
          () =>
            echarts
              .getInstanceByDom(
                document.querySelector("#weather-conditions .chart"),
              )
              .getOption().yAxis[0].name === "m/s",
        );
        assert.equal(
          await page.locator("#weather-metric").inputValue(),
          "relative_humidity_pct",
        );
        for (const metric of ["wind_speed_ms", "relative_humidity_pct"]) {
          await page.selectOption("#weather-forecast-metric", metric);
          await page.waitForFunction((selected) => {
            const chart = echarts.getInstanceByDom(
              document.querySelector("#weather-conditions .chart"),
            );
            return (
              new URLSearchParams(location.search).get("forecast_metric") ===
                selected &&
              !document.querySelector("#refresh-analytics").disabled &&
              chart?.getOption().series.length === 2
            );
          }, metric);
          const series = await page
            .locator("#weather-conditions .chart")
            .evaluate((node) =>
              echarts
                .getInstanceByDom(node)
                .getOption()
                .series.map((s) => ({
                  name: s.name,
                  dashed: s.lineStyle.type,
                  count: s.data.length,
                })),
            );
          assert.deepEqual(
            series.map((s) => s.name),
            ["Observed", "Forecast"],
          );
          assert.equal(series[1].dashed, "dashed");
          assert(series.every((s) => s.count > 0));
          assert(
            (await page.locator("#weather-conditions").textContent()).includes(
              "Observed + next 48h",
            ),
          );
        }
        await page.selectOption(
          "#weather-forecast-metric",
          "precipitation_probability_pct",
        );
        await page.waitForFunction(
          () =>
            echarts
              .getInstanceByDom(
                document.querySelector("#weather-conditions .chart"),
              )
              .getOption().yAxis[0].max === 100,
        );
        assert.deepEqual(
          await page.locator("#weather-conditions .chart").evaluate((node) =>
            echarts
              .getInstanceByDom(node)
              .getOption()
              .series.map((s) => s.name),
          ),
          ["Forecast"],
        );
        assert.equal(
          await page.locator("#weather-conditions h2").textContent(),
          "Buffalo rain chance",
        );
        assert(
          (await page.locator("#weather-conditions").textContent()).includes(
            "Forecast · next 48h",
          ),
        );
      }
      assert(
        await page.evaluate(() =>
          [...document.querySelectorAll("[aria-controls]")].every((node) =>
            node
              .getAttribute("aria-controls")
              .split(" ")
              .every((id) => document.getElementById(id)),
          ),
        ),
        "Every control target must exist",
      );
      await page.evaluate(() => {
        document.querySelector(".analytics-main").scrollTop = 0;
        window.scrollTo(0, 0);
      });
      await page.screenshot({
        path: `/tmp/energy-${route.split("/").at(-1)}-${width}.png`,
        fullPage: true,
      });
      console.log(`${route} ${width}: passed`);
    }
  }
  for (const [route, mapSelector] of [
    ["/?metric=interchange", "#overview-grid-map"],
    ["/analytics/grid?metric=interchange", "#grid-map"],
  ]) {
    await page.goto(origin + route);
    await page.locator(`${mapSelector} svg`).waitFor();
    await page
      .getByRole("heading", { name: "USA electricity", exact: true })
      .waitFor();
    assert.deepEqual(
      await page
        .getByLabel("Map metric", { exact: true })
        .locator("option")
        .allTextContents(),
      ["Demand", "24h demand change", "Net interchange"],
    );
    assert.equal(await page.locator(".grid-hour-ticks button").count(), 6);
    if (route.startsWith("/?")) {
      const layout = await page.evaluate(() => {
        const controls = document
          .querySelector(".overview-grid-controls")
          .getBoundingClientRect();
        const map = document
          .querySelector(".overview-grid-body")
          .getBoundingClientRect();
        return { controlsBottom: controls.bottom, mapTop: map.top };
      });
      assert(
        layout.controlsBottom <= layout.mapTop,
        "Both map controls should sit above the map",
      );
    }
    const latestCaption = await page
      .locator(".overview-grid > .panel-note, .grid-map-caption")
      .textContent();
    const originalValues = await page.locator(mapSelector).evaluate((node) =>
      echarts
        .getInstanceByDom(node)
        .getOption()
        .series[0].data.map((item) => item.value[2]),
    );
    await page.locator("#grid-hour-3").click();
    await page.waitForFunction(
      () => document.querySelector("#grid-hour-offset")?.value === "-3",
    );
    assert.equal(new URL(page.url()).searchParams.get("grid_hours_ago"), "3");
    assert.notEqual(
      await page
        .locator(".overview-grid > .panel-note, .grid-map-caption")
        .textContent(),
      latestCaption,
    );
    assert.equal(
      await page.locator("#grid-hour-3").getAttribute("aria-pressed"),
      "true",
    );
    const earlierValues = await page.locator(mapSelector).evaluate((node) =>
      echarts
        .getInstanceByDom(node)
        .getOption()
        .series[0].data.map((item) => item.value[2]),
    );
    assert.notDeepEqual(earlierValues, originalValues);
    await page.locator("#grid-hour-offset").focus();
    await page.keyboard.press("Home");
    await page.waitForFunction(
      () =>
        document.querySelector("#grid-hour-offset")?.value === "-5" &&
        document.querySelector("#grid-hour-5")?.getAttribute("aria-pressed") ===
          "true",
    );
    await page.keyboard.press("ArrowRight");
    await page.waitForFunction(
      () => new URLSearchParams(location.search).get("grid_hours_ago") === "4",
    );
    await page.locator("#grid-hour-0").click();
    await page.waitForFunction(
      () => document.querySelector("#grid-hour-offset")?.value === "0",
    );
    assert.equal(
      await page
        .locator(".overview-grid > .panel-note, .grid-map-caption")
        .textContent(),
      latestCaption,
    );
    assert(
      await page
        .locator(".grid-hour-control")
        .evaluate((n) => n.scrollWidth <= n.clientWidth),
    );
  }
  const originalLatestPeriod = data.grid.latest_period;
  data.grid.latest_period = "2026-11-01T07:00:00Z";
  await page.goto(
    origin + "/analytics/grid?metric=interchange&grid_hours_ago=5",
  );
  await page.locator("#grid-hour-5[aria-pressed=true]").waitFor();
  const fallBackLabels = await page
    .locator(".grid-hour-ticks button")
    .allTextContents();
  assert(
    fallBackLabels.some((text) => text.includes("EDT")) &&
      fallBackLabels.some((text) => text.includes("EST")),
    "Repeated local hours must be distinguishable",
  );
  await page.getByLabel("Map metric", { exact: true }).selectOption("change");
  await page.waitForFunction(
    () => document.querySelector("#grid-hour-offset")?.value === "0",
  );
  assert.equal(new URL(page.url()).searchParams.get("grid_hours_ago"), null);
  data.grid.latest_period = originalLatestPeriod;
  console.log("Shared electricity naming and six-hour map slider: passed");
  // The parent Research link always returns to the default Spread page.
  await researchPage("Research guide");
  await page.locator(".market-guide").waitFor();
  assert(
    !(await page.locator(".market-guide").textContent()).includes(
      "Ten engineered",
    ),
  );
  await researchPage("Research");
  await page.locator(".market-research").waitFor();
  assert.equal(
    await page.locator("#research-feature").inputValue(),
    "demand_change_pct",
  );
  assert.equal(
    await page.locator("#target-spread").getAttribute("aria-selected"),
    "true",
  );
  assert.equal(
    await page.locator("#section-research").getAttribute("aria-current"),
    "page",
  );
  assert.equal(
    await page.locator("#nav-toggle").getAttribute("aria-expanded"),
    "false",
  );
  await researchPage("Seasonality");
  await page.locator(".market-seasonality").waitFor();
  await researchPage("Research guide");
  await page.locator(".market-guide").waitFor();
  assert(
    !(await page.locator(".market-guide").textContent()).includes(
      "Ten engineered",
    ),
  );
  await page.goBack();
  await page.locator(".market-seasonality").waitFor();
  assert.equal(
    await page.locator("#section-seasonality").getAttribute("aria-current"),
    "page",
  );
  // URL defaults, insufficient history, missing features, and audit deep links.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(
    origin +
      "/analytics/market?target=invalid&section=invalid&research_view=invalid&feature=invalid&hours=invalid",
  );
  await page.locator("#research-relationship svg").waitFor();
  assert.equal(await page.locator("#period").inputValue(), "168");
  assert.equal(
    await page.locator("#research-feature").inputValue(),
    "demand_change_pct",
  );
  assert.equal(
    await page.locator("#target-spread").getAttribute("aria-selected"),
    "true",
  );
  await page.goto(
    origin + "/analytics/market?target=large_deviations&hours=24",
  );
  await page.locator("#research-relationship svg").waitFor();
  assert(
    (await page.locator(".tail-definition").textContent()).includes(
      "Requires 30",
    ),
  );
  assert(
    (
      await page.locator(".market-summary-strip > div").nth(3).textContent()
    ).includes("—"),
  );
  assert(
    (await page.locator(".market-sample-note").textContent()).includes(
      "requires 30 hours",
    ),
  );
  const originalRows = data.rows;
  data.rows = originalRows.map((row) => ({ ...row, demand_change_pct: null }));
  await page.goto(origin + "/analytics/market");
  await page.locator("#research-relationship svg").waitFor();
  assert(
    (await page.locator(".market-summary-strip").textContent()).includes(
      "Hours RT > DA",
    ),
  );
  assert(
    (await page.locator(".evidence-note").textContent()).includes(
      "0 usable input hours",
    ),
  );
  assert.equal(
    await page.locator("#research-feature").inputValue(),
    "demand_change_pct",
  );
  assert(
    (await page.locator(".evidence-note").textContent()).includes("0 paired"),
  );
  data.rows = originalRows;
  await page.goto(
    origin +
      "/analytics/market?delivery_hour=" +
      encodeURIComponent(data.rows.at(-1).delivery_hour),
  );
  await page.locator(".market-data").waitFor();
  assert.equal(
    await page.locator("#snapshot-columns [data-column]").count(),
    Object.keys(data.snapshot).length,
  );
  assert(
    (
      await page.locator(".market-data .panel-link").getAttribute("href")
    ).includes("table=energy_research_features_hourly"),
  );
  await page.goto(
    origin + "/analytics/market?feature=weather_wind_speed_lag_1_ms",
  );
  await page.locator(".market-data").waitFor();
  assert.equal(
    await page.locator("#snapshot-columns [data-column]").count(),
    Object.keys(data.snapshot).length,
  );
  await page.goto(origin + "/analytics/market?section=method");
  await page.locator(".market-data").waitFor();
  assert.equal(
    await page.locator("#section-data").textContent(),
    "Point in time data",
  );
  await page.goto(origin + "/analytics/market?feature=demand_lag_1_mwh");
  await page.locator("#research-relationship svg").waitFor();
  assert.equal(
    await page.locator("#research-feature").inputValue(),
    "demand_change_pct",
  );
  console.log(
    "Research defaults, sparse samples, missing features, and audit deep links: passed",
  );
  // Both products share sidebar branding/navigation; Explorer has a wider table list.
  const relationNames = [
    ["energy_research_features_hourly", "research"],
    ["electricity_demand_forecast_hourly_history", "eia930"],
    ["electricity_total_interchange_hourly_history", "eia930"],
    ["electricity_net_generation_hourly_history", "eia930"],
    ["generation_by_fuel_hourly_history", "eia930"],
    ["weather_forecast_hourly_history", "nws"],
    ["weather_observation_history", "nws"],
    ["nyiso_price_hourly_history", "nyiso"],
  ];
  const relationDataRequests = [];
  await context.route("**/api/relations**", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path !== "/api/relations") relationDataRequests.push(path);
    let json;
    if (path === "/api/relations")
      json = {
        schemas: ["bronze", "silver", "gold"],
        sources: [
          { id: "research", label: "Research-ready" },
          { id: "eia930", label: "Electricity (EIA930)" },
          { id: "nws", label: "Weather (NWS)" },
          { id: "nyiso", label: "Power prices (NYISO)" },
        ],
        relations: relationNames.map(([name, source]) => ({
          schema: "gold",
          name,
          source,
          kind: "view",
        })),
      };
    else if (path.endsWith("/columns"))
      json = {
        columns: [
          {
            name: "delivery_hour",
            type: "timestamp with time zone",
            nullable: false,
          },
          { name: "value", type: "numeric", nullable: true },
        ],
      };
    else if (path.endsWith("/rows"))
      json = {
        rows: [],
        page: 1,
        has_more: false,
        sort: { columns: ["delivery_hour"], direction: "desc", default: true },
        refreshed_at: iso(Date.now()),
      };
    else json = { values: [], has_more: false };
    return route.fulfill({ json });
  });
  const sidebarAppearance = () => ({
    title: document
      .querySelector(".brand")
      .textContent.replace(/\s+/g, " ")
      .trim(),
    brandSize: getComputedStyle(document.querySelector(".brand")).fontSize,
    markSize: getComputedStyle(document.querySelector(".brand-mark")).width,
    background: getComputedStyle(document.querySelector(".platform-sidebar"))
      .backgroundColor,
    padding: getComputedStyle(document.querySelector(".platform-sidebar"))
      .padding,
    links: [...document.querySelectorAll(".platform-links a")].map((node) =>
      node.textContent.trim(),
    ),
    linkSize: getComputedStyle(document.querySelector(".platform-links a"))
      .fontSize,
  });
  for (const width of [1920, 1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
    await page.goto(origin);
    await page.locator(".overview-layout").waitFor();
    const analyticsSidebar = await page.evaluate(sidebarAppearance);
    await page.evaluate(() => localStorage.setItem("sidebar-width", "280"));
    const requestsBeforeExplorer = relationDataRequests.length;
    await page.goto(origin + "/explorer");
    await page.locator(".relation-link").first().waitFor({ state: "attached" });
    assert.equal(
      await page.locator("#relation-title").textContent(),
      "Select a table or view",
    );
    assert(await page.locator("#data-panel").isHidden());
    assert.equal(
      (await page.locator("#explorer-empty").textContent()).trim(),
      "Select a table from the navigation bar.",
    );
    assert.equal(await page.locator(".source-group[open]").count(), 0);
    assert.equal(await page.locator(".relation-link.active").count(), 0);
    assert.equal(
      relationDataRequests.length,
      requestsBeforeExplorer,
      "Entering Data Explorer should discover relations without fetching table data",
    );
    assert.deepEqual(
      await page.evaluate(sidebarAppearance),
      analyticsSidebar,
      "Sidebar styling and navigation should be shared",
    );
    assert.equal(
      await page
        .locator("#explorer-links [aria-current=page]")
        .textContent()
        .then((text) => text.trim()),
      "▤ Data Explorer",
    );
    if (width === 390) {
      await page.click("#mobile-tables");
      assert(await page.locator("#explorer-links").isVisible());
      assert(await page.locator("main").evaluate((node) => node.inert));
    } else {
      assert.equal(
        await page.locator("#sidebar-resizer").getAttribute("aria-valuenow"),
        "460",
        "Old narrow preferences must not override the new default",
      );
    }
    for (const group of await page.locator(".source-group").all()) {
      if (!((await group.getAttribute("open")) !== null))
        await group.locator("summary").click();
    }
    const names = await page.locator(".relation-name").evaluateAll((nodes) =>
      nodes.map((node) => ({
        text: node.textContent,
        width: node.clientWidth,
        contentWidth: node.scrollWidth,
        height: node.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(node).lineHeight),
        title: node.parentElement.title,
      })),
    );
    assert(
      names.every((node) => node.height <= node.lineHeight + 1),
      "Every table must take one row",
    );
    if (width !== 390)
      assert(
        names.every((node) => node.contentWidth <= node.width),
        `Known table names should fit without truncation: ${JSON.stringify(names)}`,
      );
    assert(
      names.every((node) => node.title.endsWith(node.text)),
      "Full identifiers must remain available",
    );
    assert(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await page.screenshot({
      path: `/tmp/energy-explorer-${width}.png`,
      fullPage: true,
    });
    if (width !== 390) {
      await page.locator("#sidebar-resizer").focus();
      await page.keyboard.press("ArrowRight");
      assert.equal(
        await page.locator("#sidebar-resizer").getAttribute("aria-valuenow"),
        "470",
      );
      await page.reload();
      await page
        .locator(".relation-link")
        .first()
        .waitFor({ state: "attached" });
      assert.equal(
        await page.locator("#sidebar-resizer").getAttribute("aria-valuenow"),
        "470",
        "User resizing should persist",
      );
      await page.locator("#sidebar-resizer").dblclick();
      assert.equal(
        await page.locator("#sidebar-resizer").getAttribute("aria-valuenow"),
        "460",
      );
    } else {
      await page.keyboard.press("Escape");
      assert.equal(
        await page.locator("#mobile-tables").getAttribute("aria-expanded"),
        "false",
      );
      assert(!(await page.locator("main").evaluate((node) => node.inert)));
    }
    console.log(`Shared sidebar and single-row table names ${width}: passed`);
  }
  await page.goto(origin + "/explorer");
  await page.locator(".relation-link").first().waitFor({ state: "attached" });
  await page.click("#mobile-tables");
  await page.click("#source-research");
  await Promise.all([
    page.waitForResponse((response) =>
      new URL(response.url()).pathname.endsWith("/rows"),
    ),
    page.locator(".relation-link").first().click(),
  ]);
  assert.equal(
    await page.locator("#relation-title").textContent(),
    "energy_research_features_hourly",
  );
  assert(await page.locator("#data-panel").isVisible());
  assert(await page.locator("#explorer-empty").isHidden());
  assert.equal(
    await page.locator("#mobile-tables").getAttribute("aria-expanded"),
    "false",
  );
  await page.goto(origin);
  await page.locator(".overview-layout").waitFor();
  await page.locator("#settings-toggle").click();
  await page.selectOption("#timezone", "UTC");
  await page.waitForFunction(() =>
    document.querySelector("#analytics-status").textContent.includes("UTC"),
  );
  assert(
    (await page.locator("#settings-toggle").getAttribute("aria-expanded")) ===
      "true",
  );
  await page.keyboard.press("Escape");
  assert(
    (await page.locator("#settings-toggle").getAttribute("aria-expanded")) ===
      "false",
  );
  await page.click("#pause-updates");
  assert.equal(
    await page.locator("#pause-updates").getAttribute("aria-pressed"),
    "true",
  );
  assert.equal(
    await page.locator("#pause-updates").getAttribute("aria-label"),
    "Resume updates",
  );
  assert.equal(
    await page.locator("#pause-updates path").getAttribute("d"),
    "M7 4v16l13-8z",
  );
  assert.equal(
    await page.locator("#analytics-refresh-status").textContent(),
    "Updates paused",
  );
  await page.click("#pause-updates");
  await page.waitForFunction(() =>
    document
      .querySelector("#analytics-refresh-status")
      ?.textContent.startsWith("Refresh in "),
  );
  assert.equal(
    await page.locator("#pause-updates").getAttribute("aria-label"),
    "Pause updates",
  );
  assert.equal(await page.locator("#pause-updates svg").count(), 1);
  // Missing optional trend arrays should leave gaps, not crash the page.
  await page.route("**/api/analytics/overview?*", (route) =>
    route.fulfill({
      json: {
        market: data.market,
        grid: data.grid,
        weather: data.weather,
        demand: { latest: data.demand.latest },
        fetched_at: iso(Date.now()),
      },
    }),
  );
  await page.goto(origin);
  await page.waitForFunction(
    () => document.querySelectorAll(".chart svg").length === 15,
  );
  assert(
    (await page.locator("#analytics-status").textContent()).startsWith(
      "Fetched",
    ),
  );
  await page.unroute("**/api/analytics/overview?*");
  await context.route("**/api/analytics/overview?*", (route) =>
    route.fulfill({ status: 503, json: { detail: "Temporary outage" } }),
  );
  await page.click("#refresh-analytics");
  await page.locator("#analytics-status.error").waitFor();
  assert.equal(
    await page.locator(".overview-layout").count(),
    1,
    "Last successful view must remain",
  );
  assert.deepEqual(
    failures.filter((message) => !message.includes("503")),
    [],
  );
  await browser.close();
  console.log(
    "Research topics, forecast units, advanced details, pause, failure retention, and console checks: passed",
  );
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
