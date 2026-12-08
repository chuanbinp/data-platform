import {
  $,
  api,
  rangeParams,
  settings,
  time,
  timing,
  navigate,
  updateQuery,
} from "./common.js";
import { loadMaps } from "./maps.js";
import { renderOverview } from "./overview.js";
import { renderMarket } from "./market.js";
import { renderGrid } from "./grid.js";
import { renderWeather } from "./weather.js";

const view = location.pathname.split("/").at(-1);
const activeView = ["market", "grid", "weather"].includes(view)
  ? view
  : "overview";
const titles = {
  overview: "Energy overview",
  market: "Research",
  grid: "USA Grid",
  weather: "NY Weather",
};
let paused = false;
let controller;
let lastFetched;
const REFRESH_INTERVAL = 60000;
let nextRefreshAt = Date.now() + REFRESH_INTERVAL;
let featureCatalog;
let gridCatalog;
const query = new URLSearchParams(location.search);
if (!["24", "168", "720", "2160"].includes(query.get("hours")))
  $("period").value = "168";
for (const [id, key, allowed] of [
  ["period", "hours", ["24", "168", "720", "2160"]],
  ["timezone", "timezone", ["America/New_York", "UTC"]],
  ["temperature-unit", "temperature", ["f", "c"]],
]) {
  if (allowed.includes(query.get(key))) $(id).value = query.get(key);
  $(id).addEventListener("change", () => updateQuery({ [key]: $(id).value }));
}
$("page-title").textContent = titles[activeView];
document.title = `${titles[activeView]} · Alt Data Platform`;
const activeLink = document.querySelector(`[data-view="${activeView}"]`);
if (activeView === "market") activeLink.classList.add("active-section");
else activeLink.setAttribute("aria-current", "page");
function closeNavigation() {
  $("analytics-links").classList.remove("open");
  $("nav-toggle").setAttribute("aria-expanded", "false");
  $("nav-toggle").textContent = "Menu";
}
for (const link of document.querySelectorAll("[data-research-section]")) {
  link.addEventListener("click", (event) => {
    if (
      activeView !== "market" ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    event.preventDefault();
    history.pushState(null, "", link.href);
    closeNavigation();
    document.querySelector(".analytics-main").scrollTop = 0;
    window.scrollTo({ top: 0, behavior: "instant" });
    window.dispatchEvent(new Event("analytics:navigate"));
  });
}
$("nav-toggle").addEventListener("click", () => {
  const open = !$("analytics-links").classList.contains("open");
  $("analytics-links").classList.toggle("open", open);
  $("nav-toggle").setAttribute("aria-expanded", String(open));
  $("nav-toggle").textContent = open ? "Close" : "Menu";
});
const mobileSettings = matchMedia("(max-width: 760px)");
function setSettingsOpen(open) {
  $("display-settings").dataset.open = String(open);
  $("settings-toggle").setAttribute("aria-expanded", String(open));
}
$("settings-toggle").addEventListener("click", () =>
  setSettingsOpen($("display-settings").dataset.open !== "true"),
);
mobileSettings.addEventListener("change", () => setSettingsOpen(false));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (mobileSettings.matches) setSettingsOpen(false);
    closeNavigation();
  }
});
document.addEventListener("click", (event) => {
  if (mobileSettings.matches && !$("display-settings").contains(event.target))
    setSettingsOpen(false);
});
$("pause-updates").addEventListener("click", () => {
  paused = !paused;
  const button = $("pause-updates");
  button.setAttribute("aria-pressed", String(paused));
  const label = paused ? "Resume updates" : "Pause updates";
  button.querySelector(".button-label").textContent = paused
    ? "Resume"
    : "Pause";
  button
    .querySelector("path")
    .setAttribute(
      "d",
      paused ? "M7 4v16l13-8z" : "M6 4h4v16H6z M14 4h4v16h-4z",
    );
  button.setAttribute("aria-label", label);
  button.title = label;
  updateRefreshStatus();
  showStatus();
  if (!paused) load();
});
$("refresh-analytics").addEventListener("click", () => load());
window.addEventListener("analytics:navigate", () => load());
window.addEventListener("popstate", () => load());
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && !paused) load();
  updateRefreshStatus();
});
setInterval(() => {
  if (
    !paused &&
    !document.hidden &&
    !$("refresh-analytics").disabled &&
    Date.now() >= nextRefreshAt
  )
    load();
  updateRefreshStatus();
}, 1000);
function updateRefreshStatus() {
  const status = paused
    ? "Updates paused"
    : document.hidden
      ? "Paused while hidden"
      : $("refresh-analytics").disabled
        ? "Refreshing…"
        : `Refresh in ${Math.max(0, Math.ceil((nextRefreshAt - Date.now()) / 1000))}s`;
  $("analytics-refresh-status").textContent = status;
}
function showStatus() {
  $("analytics-status").classList.remove("error");
  $("analytics-status").textContent = lastFetched
    ? timing("Fetched", lastFetched)
    : "Loading warehouse snapshot…";
}
function syncLinks() {
  for (const link of document.querySelectorAll("#analytics-links a")) {
    const section = link.dataset.researchSection;
    const params = section
      ? {
          ...(activeView === "market"
            ? Object.fromEntries(new URLSearchParams(location.search))
            : {}),
          section,
        }
      : link.dataset.view === "market"
        ? { section: "research" }
        : {};
    link.href = navigate(new URL(link.href).pathname, params);
  }
}
async function load() {
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const params = rangeParams();
  const current = new URLSearchParams(location.search);
  const requestedOffset = Number(current.get("grid_hours_ago"));
  const hoursAgo =
    Number.isInteger(requestedOffset) &&
    requestedOffset >= 0 &&
    requestedOffset <= 5
      ? requestedOffset
      : 0;
  settings.timezone = $("timezone").value;
  settings.temperature = $("temperature-unit").value;
  syncLinks();
  $("analytics-content").setAttribute("aria-busy", "true");
  $("refresh-analytics").disabled = true;
  updateRefreshStatus();
  try {
    await loadMaps();
    let fetched;
    if (activeView === "overview") {
      const data = await api("overview", params, signal);
      if (
        ["change", "interchange"].includes(current.get("metric")) ||
        hoursAgo > 0
      ) {
        const mapParams = new URLSearchParams(params);
        mapParams.set("metric", current.get("metric") || "demand");
        mapParams.set("hours_ago", hoursAgo);
        data.grid = await api("grid/overview", mapParams, signal);
      }
      if (signal.aborted) return;
      renderOverview(data, (metric) =>
        updateQuery({ metric, grid_hours_ago: null }),
      );
      fetched = data.fetched_at;
    } else if (activeView === "market") {
      const snapshotParams = new URLSearchParams();
      if (current.get("delivery_hour"))
        snapshotParams.set("delivery_hour", current.get("delivery_hour"));
      const [market, catalog, snapshot] = await Promise.all([
        api("energy", params, signal),
        featureCatalog || api("research/catalog", null, signal),
        api("research/snapshot", snapshotParams, signal),
      ]);
      featureCatalog = catalog;
      await renderMarket(
        market,
        catalog.features,
        snapshot,
        signal,
        catalog.signals,
      );
      fetched = market.fetched_at;
    } else if (activeView === "grid") {
      const catalog = gridCatalog || (await api("grid/catalog", null, signal));
      gridCatalog = catalog;
      const primary = current.get("respondent") || "NYIS";
      const selected = [
        ...new Set([
          primary,
          ...(current.get("areas") || "").split(",").filter(Boolean),
        ]),
      ];
      const detailParams = new URLSearchParams(params);
      for (const code of selected) detailParams.append("respondent", code);
      const mapParams = new URLSearchParams(params);
      mapParams.set("metric", current.get("metric") || "demand");
      mapParams.set("hours_ago", hoursAgo);
      const [grid, detail] = await Promise.all([
        api("grid/overview", mapParams, signal),
        api("grid/detail", detailParams, signal),
      ]);
      if (signal.aborted) return;
      renderGrid(grid, detail, catalog.respondents, selected);
      fetched = grid.fetched_at;
    } else {
      const data = await api("weather", params, signal);
      if (signal.aborted) return;
      renderWeather(data);
      fetched = data.fetched_at;
    }
    lastFetched = fetched;
    showStatus();
  } catch (error) {
    if (error.name === "AbortError" || signal.aborted) return;
    $("analytics-status").classList.add("error");
    $("analytics-status").textContent =
      `${error.message}${lastFetched ? ` Showing data fetched ${time(lastFetched, true)}.` : ""} Use Refresh to retry.`;
  } finally {
    if (!signal.aborted) {
      $("analytics-content").setAttribute("aria-busy", "false");
      $("refresh-analytics").disabled = false;
      nextRefreshAt = Date.now() + REFRESH_INTERVAL;
      updateRefreshStatus();
    }
  }
}
load();
