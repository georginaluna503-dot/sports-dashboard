"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createStubElement } = require("./app-ui-harness");

function loadRenderersHarness(stateOverrides = {}) {
  const root = path.join(__dirname, "..");
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, createStubElement(id));
    return elements.get(id);
  };
  const state = {
    sportCat: "all", leagueFilter: "ALL", scores: [], props: [], futures: [], providers: [],
    filters: { propBook: "ALL", propMarket: "ALL" },
    tableSort: { odds: { col: "time", dir: "asc" }, futures: { col: "noVigProb", dir: "desc" } },
    ...stateOverrides
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, setTimeout, clearTimeout,
    document: { getElementById: getEl, querySelectorAll: () => [], createElement: () => createStubElement() }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of ["kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js", "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js", "backtest-report.js", "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js", "quant-engine.js", "renderer-core.js", "market-display.js", "app-renderers-markets.js", "app-renderers-scores.js", "app-renderers-betbetter.js", "app-renderers-lab.js", "app-renderers-ledger.js", "app-renderers.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox);
  }
  const QE = sandbox.window.QuantEngine;
  QE.configure({ getState: () => state, log: () => {}, fmtGameDateTime: () => "", dedupeGamesList: l => l });
  const AR = sandbox.window.AppRenderers;
  AR.configure({
    getState: () => state, getQE: () => QE,
    getAllEspnLeagues: () => [{ sportCat: "basketball", league: "nba", label: "NBA" }],
    getSportConfig: () => ({ basketball: { label: "Basketball" } }),
    escapeHtml: s => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    fmtOdds: o => (Number(o) > 0 ? `+${o}` : `${o ?? "—"}`),
    fmtSpread: v => (v === null || v === undefined ? "—" : `${v}`),
    getGameTimeMs: (g, fb = Number.MAX_SAFE_INTEGER) => (Number(g?.startTimestamp) > 0 ? Number(g.startTimestamp) : fb),
    fmtGameDateTime: () => "Dec 27 · 7:00 PM", parseSafeDate: () => null,
    cmpNullableNum: (a, b, dir) => dir * ((Number(a) || 0) - (Number(b) || 0)),
    cmpNullableOdds: (a, b, dir) => dir * ((Number(a) || 0) - (Number(b) || 0)), renderAll: () => {}
  });
  return { AR, state, getEl, sandbox };
}

test("league bar uses a scrollable flex child and Wrap never filters to Liga MX", async () => {
  const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
  assert.ok(html.includes('id="leaguePillsScroll"'), "scrollable pill container required");
  assert.ok(html.includes("overflow-x: auto; min-width: 0; flex: 1 1 auto"), "pills container must scroll inside flex wrapper");
  assert.ok(html.includes(".league-ctrl { position: relative; z-index: 20; flex-shrink: 0"), "buttons must sit above pills");
  assert.ok(html.includes('<option value="ALL">All Props (incl. Lean/Blocked)</option>'), "ALL prop queue option required");
  const { loadAppUi, settle } = require("./app-ui-harness");
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  state.sportCat = "soccer";
  state.leagueFilter = "ALL";
  const ux = harness.sandbox.AppUiUx;
  ux.toggleLeagueWrap();
  assert.equal(state.leagueFilter, "ALL", "Wrap must not set a league filter");
  assert.equal(harness.getEl("btnLeagueWrap").getAttribute("aria-pressed"), "true");
  assert.equal(harness.getEl("btnLeagueWrap").textContent, "Single row");
  assert.equal(harness.getEl("leagueFilterBar").classList.contains("league-wrap"), true);
  ux.toggleLeagueWrap();
  assert.equal(state.leagueFilter, "ALL");
  assert.equal(harness.getEl("btnLeagueWrap").getAttribute("aria-pressed"), "false");
  await settle(5);
});

test("typing in global search opens the dropdown and sets aria-expanded without Ctrl+K", async () => {
  const { loadAppUi, dispatch, settle, gameFixture } = require("./app-ui-harness");
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  state.scores = [gameFixture({ id: "g-lal", awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics", league: "NBA", sport: "basketball" })];
  const input = harness.getEl("globalSearchInput");
  const results = harness.getEl("globalSearchResults");
  input.value = "Lakers";
  dispatch(input, "input", { target: input });
  assert.equal(input.getAttribute("aria-expanded"), "true", "dropdown opens immediately on input");
  assert.equal(results.classList.contains("hidden"), false, "results host is visible before debounce finishes");
  await settle(220);
  assert.match(results.innerHTML, /Lakers/, "results populate after debounce");
  dispatch(input, "keydown", { key: "Escape", target: input });
  assert.equal(input.getAttribute("aria-expanded"), "false");
  assert.equal(results.classList.contains("hidden"), true);
  assert.equal(input.value, "");
});

test("Hide Pinnacle removes Pinnacle and Sharp Feed Pinnacle CLOSE rows from Odds & Futures", () => {
  const now = Date.now();
  const { AR, state, getEl } = loadRenderersHarness();
  state.hidePinnacleOdds = true;
  state.scores = [{
    id: "g1", sport: "basketball", league: "NBA", away: "LAL", awayFull: "Los Angeles Lakers",
    home: "BOS", homeFull: "Boston Celtics", startTimestamp: now + 3600000, status: "Scheduled", source: "ESPN",
    allOdds: [
      { providerName: "DraftKings", awayMl: 160, homeMl: -190, spread: -4.5, overUnder: 225.5 },
      { providerName: "Pinnacle", awayMl: 170, homeMl: -200, spread: -5, overUnder: 224.5 },
      { providerName: "Sharp Feed (Pinnacle CLOSE)", sharp: true, awayMl: 165, homeMl: -195, spread: -4.5, overUnder: 225 }
    ]
  }];
  state.sharpFeed = {
    source: "sportsdata-sharp-feed",
    events: [{ eventKey: "ev-pin-1", league: "NBA", sport: "basketball", away: "MIA", home: "NYK", startMs: now + 7200000, provider: "Pinnacle", latest: { awayMl: 110, homeMl: -130 } }]
  };
  AR.renderFuturesTab();
  const body = getEl("espnOddsTableBody").innerHTML;
  assert.match(body, /DraftKings/, "non-Pinnacle book still renders");
  assert.ok(!/pinnacle/i.test(body), "no Pinnacle rows may remain");
  assert.ok(!/SHARP FEED/.test(body), "no Sharp Feed Pinnacle rows may remain");
  assert.ok(getEl("espnOddsCountBadge").textContent.includes("Pinnacle hidden"), "header badge reflects hidden count");
  assert.ok((state._hiddenPinnacleQuoteCount || 0) >= 3, "hidden count tracks dropped Pinnacle-backed rows");
});

test("All Markets badge uses the same filtered selector and names playable vs lean", () => {
  const { AR, getEl } = loadRenderersHarness();
  AR.renderPropMarketPills(new Map([["Points", 2]]), 2, { playableOver: 0, playableUnder: 0, paperOver: 43, paperUnder: 0 }, true);
  const html = getEl("propMarketPills").innerHTML;
  assert.ok(html.includes("All Markets (2)"), html);
  assert.ok(html.includes("0 playable"), "playable count is explicit");
  assert.ok(html.includes("43 paper leans only"), "lean-only state is unambiguous");
});

test("propQueue ALL and minWinProb sync through URL params", async () => {
  const { loadAppUi, settle } = require("./app-ui-harness");
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  const ux = harness.sandbox.AppUiUx;
  const sb = harness.sandbox;
  sb.location = { search: "?tab=props&propQueue=ALL&propSignal=OVER&minWinProb=0.55&propMarket=Points", pathname: "/sports-dashboard/", hash: "" };
  let written = "";
  sb.history = { replaceState: (_a, _b, url) => { written = url; } };
  assert.equal(ux.applyUrlParams(), true);
  assert.equal(state.filters.propQueue, "ALL");
  assert.equal(state.filters.minWinProb, 0.55);
  assert.equal(harness.getEl("filterPropQueue").value, "ALL");
  ux.syncUrlFromState();
  assert.ok(written.includes("propQueue=ALL"));
  assert.ok(written.includes("minWinProb=0.55"));
  ux.openKpiTarget("over");
  assert.equal(state.filters.propQueue, "LEANS");
  assert.equal(harness.getEl("filterPropQueue").value, "LEANS");
  await settle(5);
});

test("sync badge stays Syncing (odds/profiles) until profiles hydrate and KPIs stabilize", async () => {
  const { createRefreshTools } = require("../app-ui-refresh.js");
  const previousDocument = global.document;
  global.document = { getElementById: () => null };
  try {
    const events = [];
    const statuses = [];
    let releaseOdds;
    const oddsGate = new Promise(resolve => { releaseOdds = resolve; });
    const state = { isRefreshing: false, lastSyncTimings: null, marketsEvaluating: false };
    const ctx = {
      autoGradeBetLedger: () => {}, buildTeamAndPropFeatureStore: () => {},
      commitSnapshot: () => events.push("snapshot"),
      dedupeFuturesList: l => l, dedupePropsList: l => l, dedupeProvidersList: l => l,
      evaluateAllProps: () => {}, evaluateAllPropsAsync: async () => ({ source: "local", requests: 1, active: 0, fetched: 0 }),
      feedsSyncTools: { runSupplementalFeeds: async () => ({ liveProviders: [], liveFutures: [] }) },
      getClientClvSummary: () => ({ totalGames: 0 }),
      getRequestLimiterStats: () => ({ limit: 4, peak: 1, maxQueue: 0, requests: 1 }),
      hydrateSummaryMetrics: async () => {}, hydrateTools: {},
      logTerminal: () => {},
      oddsSyncTools: {
        selectGamesForEnrichment: () => [],
        selectGamesForOddsEnrichment: () => [{ id: "g1" }],
        enrichGamesWithOddsAndProps: async (games, dsTimeout, dsConc, hooks) => {
          events.push("odds-start");
          if (hooks && typeof hooks.onProgress === "function") hooks.onProgress({ stage: "odds", game: games[0] });
          await oddsGate;
          events.push("odds-end");
          return [];
        }
      },
      propsStore: { getProps: () => [], setProps: () => {} },
      providersStore: {
        getProviderSync: () => ({}), setProviderSync: () => {}, setProviderSyncEntry: () => {},
        getProviders: () => [], setProviders: () => {}, getFutures: () => [], setFutures: () => {}
      },
      recordClientOddsSnapshots: () => {},
      refreshAllTrackedPlayers: async () => { await new Promise(r => setTimeout(r, 20)); events.push("profiles-done"); state.marketsEvaluating = true; },
      renderAll: () => { events.push("render"); if (events.filter(e => e === "render").length >= 2) state.marketsEvaluating = false; },
      renderProviderSyncBadge: () => {}, resetRequestLimiterStats: () => {},
      runEspnCalibration: () => {}, saveDataCache: () => {},
      scoreboardSyncTools: { fetchFullScoreboards: async () => ({ espnTargets: [], fetchedGames: [], dsConc: 4, dsTimeout: 1000 }) },
      scoresStore: { getScores: () => [{ id: "g1" }], setLastUpdated: () => {} },
      seedRatingsFromGames: () => {},
      setSyncStatus: (mode, text) => { statuses.push(String(text)); events.push(`status:${text}`); },
      setSyncPhase: () => {}, setTerminalProgress: () => {},
      settingsStore: { getDataSettings: () => ({ enableEspnCore: true, enableEspnStats: true }), getSportCat: () => "all" },
      state
    };
    const tools = createRefreshTools(ctx);
    const refreshPromise = tools.refreshFromEspn();
    await new Promise(r => setTimeout(r, 25));
    assert.ok(events.includes("snapshot"), "cached scoreboard snapshot commits before odds finish");
    assert.ok(events.includes("snapshot") && !events.includes("odds-end"));
    assert.equal(statuses.some(t => t.startsWith("Synced")), false, "Synced must wait for heavy stages");
    releaseOdds([]);
    await refreshPromise;
    const syncedAt = events.findIndex(e => e === "status:Synced" || e.indexOf("status:Synced") === 0);
    assert.ok(syncedAt >= 0, "refresh ends in a Synced status");
    assert.ok(events.indexOf("profiles-done") < syncedAt, "profile hydration must finish before Synced");
    assert.ok(statuses.some(t => t === "Syncing (odds/profiles)..."), "syncing label kept during odds/profiles");
    assert.equal(state.isRefreshing, false);
    const timings = state.lastSyncTimings;
    assert.ok(Number.isFinite(timings.hydrationMs) && Number.isFinite(timings.stabilizeMs), "profile/stabilize timings recorded");
    assert.ok(timings.totalMs >= timings.hydrationMs);
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
  }
});
