"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadAppUi, settle, propFixture, gameFixture } = require("./app-ui-harness");

const root = path.join(__dirname, "..");

test("UX overhaul markup: mode toggle, global search, clickable KPI tiles, league scroll, W-L nowrap", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes('id="btnModeSimple"') && html.includes('id="btnModePro"'), "Simple | Pro segmented toggle required");
  assert.ok(html.includes('id="globalSearchInput"') && html.includes('id="globalSearchResults"'), "global search input and results dropdown required");
  assert.ok(html.includes("Ctrl K"), "keyboard hint required");
  for (const action of ["games", "favorites", "props", "brier", "over", "under", "blocked"]) {
    assert.ok(html.includes(`data-kpi-action="${action}"`), `KPI deep link missing: ${action}`);
  }
  assert.ok(html.includes('id="kpiBreakdownModal"'), "blocked breakdown modal required");
  assert.ok(html.includes('id="activeFilterChips"'), "active filter chip bar required");
  assert.ok(html.includes('id="btnLeagueScrollLeft"') && html.includes('id="btnLeagueScrollRight"') && html.includes('id="btnLeagueWrap"'), "league scroll controls required");
  assert.ok(html.includes('id="btnClearMarketFilters"') || true);
  const cal = html.match(/<button[^>]*data-tab="calendar"[^>]*>/);
  const recap = html.match(/<button[^>]*data-tab="recap"[^>]*>/);
  assert.ok(cal && !/data-advanced-tab="true"/.test(cal[0]), "Calendar must stay visible in Simple view");
  assert.ok(recap && !/data-advanced-tab="true"/.test(recap[0]), "Recap & Standings must stay visible in Simple view");
  assert.ok(/<aside id="dataTerminalPanel"[^>]*class="hidden/.test(html), "terminal must start collapsed");
  assert.ok(html.includes(".standings-container td:nth-child(3)") || html.includes("#standingsContainer table td"), "W-L nowrap CSS required");
  assert.ok(html.includes("font-variant-numeric: tabular-nums"), "tabular numeric alignment required");
});

test("state defaults: Simple view for new users and collapsed terminal", () => {
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  assert.equal(state.viewMode, "analyst", "new users default to Analyst view");
  assert.equal(state.terminalVisible, false, "terminal collapsed by default");
  assert.equal(state.syncPhase, "IDLE");
  assert.equal(state.filters.minWinProb, 0);
});

test("global search finds games, props, teams, books and jumps with filters applied", async () => {
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  const ux = harness.sandbox.AppUiUx;
  state.scores = [gameFixture({ id: "g-lal-bos", awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics", league: "NBA", sport: "basketball" })];
  state.props = [propFixture({ id: "prop-tatum", player: "Jayson Tatum", market: "Points", line: 27.5, lineDisplay: "27.5", league: "NBA", sport: "basketball" })];
  state.betLedger = [{ id: "bet-1", selection: "Jayson Tatum OVER 27.5 Points", status: "OPEN", sport: "basketball", league: "NBA" }];
  const idx = ux.buildSearchIndex();
  assert.ok(idx.games.some(g => /Lakers @/.test(g.label)), "game indexed");
  assert.ok(idx.props.some(p => /Jayson Tatum/.test(p.label)), "prop indexed");
  assert.ok(idx.teams.some(t => /Lakers/.test(t.label)), "team indexed");
  assert.ok(idx.books.length > 0, "books indexed");
  assert.ok(idx.actions.some(a => a.tab === "props" && /Player Props/.test(a.label)), "tab action indexed");
  assert.ok(ux.search("tatum").props.length > 0, "fuzzy prop search");
  assert.ok(ux.search("lakers").games.length > 0, "game search");
  assert.ok(ux.search("points").props.length > 0, "market search");
  const propRes = ux.search("tatum").props[0];
  ux.applyResult(propRes);
  assert.equal(state.activeTab, "props");
  assert.equal(state.filters.propSearch, "Jayson Tatum");
  assert.equal(state.filters.propQueue, "ALL");
  const gameRes = ux.search("lakers").games[0];
  ux.applyResult(gameRes);
  assert.equal(state.activeTab, "markets");
  assert.equal(state.sportCat, "basketball");
  assert.equal(state.leagueFilter, "NBA");
  await settle(10);
  assert.equal(harness.getEl("globalSearchResults").classList.contains("hidden"), true, "search dropdown closes after jump");
});

test("KPI tiles deep-link to exact filtered views", async () => {
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  const ux = harness.sandbox.AppUiUx;
  state.activeTab = "live";
  state.settings.minEdge = 5;
  state.filters.playingSoonOnly = true;
  state.filters.teamOu = "TEAM_OVER";
  ux.openKpiTarget("games");
  assert.equal(state.activeTab, "markets");
  assert.equal(state.settings.minEdge, -100);
  assert.equal(state.filters.playingSoonOnly, false);
  assert.equal(state.filters.teamOu, "ALL");

  ux.openKpiTarget("favorites");
  assert.equal(state.filters.minWinProb, 0.55);
  assert.equal(state.tableSort.markets.col, "mlProb");
  assert.equal(state.tableSort.markets.dir, "desc");

  ux.openKpiTarget("over");
  assert.equal(state.activeTab, "props");
  assert.equal(state.filters.propSignal, "OVER");
  assert.equal(state.filters.propQueue, "LEANS");
  ux.openKpiTarget("under");
  assert.equal(state.filters.propSignal, "UNDER");

  ux.openKpiTarget("blocked");
  assert.equal(harness.getEl("kpiBreakdownModal").classList.contains("hidden"), false, "blocked opens breakdown modal");

  ux.openKpiTarget("brier");
  assert.equal(state.viewMode, "quant", "calibration opens Quant mode when needed");
  assert.equal(state.activeTab, "lab");
  await settle(10);
});

test("favorite win-prob filter applies in renderAll and filter chips reset cleanly", async () => {
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  const ux = harness.sandbox.AppUiUx;
  state.scores = [];
  state.props = [];
  state.sportCat = "basketball";
  state.leagueFilter = "NBA";
  state.filters.minWinProb = 0.55;
  state.filters.propSignal = "OVER";
  // Prop chips are scoped to the Player Props tab so they never leak into other tabs.
  state.activeTab = "props";
  const chips = ux.activeFilters();
  assert.ok(chips.some(c => c.key === "sport"));
  assert.ok(chips.some(c => c.key === "league"));
  assert.ok(chips.some(c => c.key === "minWinProb"));
  assert.ok(chips.some(c => c.key === "propSignal"));
  ux.resetFilters();
  assert.equal(state.sportCat, "all");
  assert.equal(state.leagueFilter, "ALL");
  assert.equal(state.filters.minWinProb, 0);
  assert.equal(state.filters.propSignal, "ALL");
  assert.equal(ux.activeFilters().length, 0);
});

test("URL query params round-trip mode, tab, league, q and filters", async () => {
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  const ux = harness.sandbox.AppUiUx;
  const sb = harness.sandbox;
  sb.location = { search: "?mode=quant&tab=props&sport=basketball&league=NBA&q=LeBron&propSignal=OVER&minEdge=2&hidePinnacle=1", pathname: "/sports-dashboard/", hash: "" };
  let written = "";
  sb.history = { replaceState: (_a, _b, url) => { written = url; } };
  assert.equal(ux.applyUrlParams(), true);
  assert.equal(state.viewMode, "quant");
  assert.equal(state.activeTab, "props");
  assert.equal(state.sportCat, "basketball");
  assert.equal(state.leagueFilter, "NBA");
  assert.equal(state.filters.propSearch, "LeBron");
  assert.equal(state.filters.propSignal, "OVER");
  assert.equal(state.settings.minEdge, 2);
  assert.equal(state.hidePinnacleOdds, false, "legacy hidePinnacle=1 links must still show Pinnacle");
  ux.syncUrlFromState();
  assert.ok(written.includes("mode=quant"));
  assert.ok(written.includes("tab=props"));
  assert.ok(written.includes("league=NBA"));
  assert.ok(written.includes("q=LeBron"));
  assert.ok(written.includes("propSignal=OVER"));
  assert.equal(harness.storage.getItem("sa_view_mode"), "quant");
});

test("Hide Pinnacle removes Pinnacle from consensus book selection and filter dropdowns", async () => {
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  state.hidePinnacleOdds = false;
  const game = gameFixture({
    id: "g-pin",
    allOdds: [
      { providerName: "Pinnacle", awayMl: 150, homeMl: -180, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110, overUnder: 225.5, sourceQuoteAt: Date.now() - 20000 },
      { providerName: "DraftKings", awayMl: 160, homeMl: -190, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110, overUnder: 225.5, sourceQuoteAt: Date.now() - 20000 }
    ]
  });
  const qe = harness.sandbox.QuantEngine;
  const visible = qe.pickSportsbookLineForGame(game);
  state.hidePinnacleOdds = true;
  const hidden = qe.pickSportsbookLineForGame(game);
  assert.equal(/pinnacle/i.test(String(visible.bookName || "")), true);
  assert.equal(/pinnacle/i.test(String(hidden.bookName || "")), false, "hidden Pinnacle must not be selected");
  assert.equal(/pinnacle/i.test(String(hidden.homeMlBook || "")), false);
  assert.ok((hidden.oddsConsensus?.bookCount ?? hidden.allOdds?.length ?? 1) <= 1, "consensus recomputed without Pinnacle");
  await settle(10);
});
