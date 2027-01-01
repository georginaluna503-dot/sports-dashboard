"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

test("v1.9.0-quant version is shown in the footer and engine", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes("Version: QuantEngine v2.0.12-quant"));
  assert.ok(html.includes('<option value="LEANS">Paper Leans — incl. blocked/one-sided</option>'));
  const engine = fs.readFileSync(path.join(root, "quant-engine.js"), "utf8");
  assert.ok(engine.includes('version: "2.0.12-quant"'));
});

test("clicking OVER opens Paper Leans and every count surface shows the same 51 rows", async () => {
  const { loadAppUi, settle } = require("./app-ui-harness");
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  const ux = harness.sandbox.AppUiUx;
  const game = { id: "g1", sport: "basketball", league: "NBA", home: "BOS", away: "LAL", homeFull: "Boston Celtics", awayFull: "Los Angeles Lakers", startTimestamp: Date.now() + 3600000, statusState: "pre", source: "ESPN" };
  state.scores = [game];
  const base = { sport: "basketball", league: "NBA", market: "Points", line: 20, overOdds: -110, underOdds: -110, sportsbook: "DraftKings", team: "LAL", matchup: "LAL@BOS", gameId: "g1", signal: "PASS", sideLean: "OVER", paperLean: "OVER", chosenProb: 0.6, blendedOver: 0.6, evPct: 0.5, propBookCount: 2, startTimestamp: game.startTimestamp };
  state.props = Array.from({ length: 51 }, (_, i) => ({ ...base, id: `lean-${i}`, player: `Player ${i}` }));
  state.filters.propPaperMode = true;
  ux.openKpiTarget("over");
  assert.equal(state.filters.propQueue, "LEANS");
  assert.equal(state.filters.propSignal, "OVER");
  assert.equal(harness.getEl("filterPropQueue").value, "LEANS");
  assert.ok(fs.readFileSync(path.join(root, "index.html"), "utf8").includes('<option value="LEANS">Paper Leans — incl. blocked/one-sided</option>'), "LEANS option exists in #filterPropQueue");
  assert.equal(harness.getEl("propsCountBadge").textContent, "51 props");
  assert.ok(harness.getEl("propMarketPills").innerHTML.includes("All Markets (51)"), harness.getEl("propMarketPills").innerHTML);
  assert.ok(harness.getEl("kpiPropOver").textContent.includes("51 OVER"), harness.getEl("kpiPropOver").textContent);
  assert.equal(state.propsSummary.paperOver, 51);
  await settle(5);
});

test("odds selection skips concluded and >48h games and defers prop fetches", async () => {
  const { createOddsSyncTools } = require("../app-ui-odds-sync.js");
  const now = Date.now();
  const calls = { odds: 0, props: 0, concurrency: 0 };
  const ctx = {
    SPORT_CONFIG: {},
    fetchEspnEventOdds: async () => { calls.odds++; return [{ providerId: "58", providerName: "ESPN BET", homeMl: -120, awayMl: 100, spread: -2, overUnder: 210 }]; },
    fetchEspnPropBets: async () => { calls.props++; return [{ id: "p1", player: "A", market: "Points", line: 20, sportsbook: "ESPN BET" }]; },
    fetchEspnGameSummaryWithFallback: async () => ({}),
    fetchJsonWithTimeout: async () => ({}),
    isGameConcluded: g => Boolean(g.completed),
    isGameLive: () => false,
    logTerminal: () => {},
    mapWithConcurrency: async (items, concurrency, fn) => {
      calls.concurrency = Math.max(calls.concurrency, concurrency);
      const out = new Array(items.length); let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => { while (cursor < items.length) { const idx = cursor++; out[idx] = await fn(items[idx], idx); } }));
      return out;
    },
    parseEspnBoxScoreJson: () => 0,
    parseEspnSummaryInjuriesAndLineups: () => ({ injCount: 0, lineupCount: 0 }),
    settingsStore: { getDataSettings: () => ({ enableEspnCore: true, maxConcurrency: 4 }) },
    recordSummaryMetrics: async () => null
  };
  const tools = createOddsSyncTools(ctx);
  const mk = (id, startTimestamp, extra = {}) => ({ id, sport: "basketball", league: "NBA", away: "LAL", home: "BOS", source: "ESPN", startTimestamp, ...extra });
  const games = [mk("soon", now + 2 * 3600000), mk("day2", now + 24 * 3600000), mk("far", now + 72 * 3600000), mk("done", now - 3600000, { completed: true })];
  const selected = tools.selectGamesForOddsEnrichment(games);
  assert.deepEqual(selected.map(g => g.id).sort(), ["day2", "soon"]);
  assert.equal(tools.BOOT_ODDS_WINDOW_HOURS, 48);
  const deferred = await tools.enrichGamesWithOddsAndProps([mk("g1", now + 3600000)], 1000, 4, { deferProps: true });
  assert.deepEqual(deferred, []);
  assert.equal(calls.props, 0, "boot odds stage must not fetch prop bets");
  const lazy = await tools.fetchPropsForGames([{ ...mk("g1", now + 3600000), allOdds: [{ providerId: "58" }] }], 1000, 4);
  assert.equal(lazy.length, 1);
  assert.equal(calls.props, 1);
});

test("refresh keeps props and profiles out of boot, shows Finalizing KPIs, and lazy-loads on Player Props", async () => {
  const { createRefreshTools } = require("../app-ui-refresh.js");
  const previousDocument = global.document;
  global.document = { getElementById: () => null };
  try {
    const events = [];
    const statuses = [];
    const timingsHistory = [];
    const state = { isRefreshing: false, lastSyncTimings: null, marketsEvaluating: false, props: [], betBetterProps: [] };
    let propsFetched = 0, propsEvaluated = 0, profiles = 0;
    const ctx = {
      autoGradeBetLedger: () => {}, buildTeamAndPropFeatureStore: () => {},
      commitSnapshot: () => {}, dedupeFuturesList: l => l, dedupePropsList: l => l, dedupeProvidersList: l => l,
      evaluateAllProps: () => {}, evaluateAllPropsAsync: async () => { propsEvaluated++; return { source: "local", requests: 1, active: 1, fetched: 1 }; },
      feedsSyncTools: { runSupplementalFeeds: async () => ({ liveProviders: [], liveFutures: [] }) },
      getClientClvSummary: () => ({ totalGames: 0 }),
      getRequestLimiterStats: () => ({ limit: 4, peak: 1, maxQueue: 0, requests: 1 }),
      hydrateSummaryMetrics: async () => {}, hydrateTools: {}, logTerminal: () => {},
      oddsSyncTools: {
        selectGamesForOddsEnrichment: () => [{ id: "g1" }],
        enrichGamesWithOddsAndProps: async (games, dsTimeout, dsConc, hooks) => { events.push(`odds-defer-${Boolean(hooks && hooks.deferProps)}`); assert.ok(hooks && hooks.signal, "boot odds stage receives an AbortSignal"); return []; },
        fetchPropsForGames: async () => { propsFetched++; events.push("lazy-props-fetch"); return [{ id: "p1", player: "A", market: "Points", line: 20, sportsbook: "ESPN BET" }]; },
        enrichGamesOddsOnly: async () => 0
      },
      propsStore: { getProps: () => state.props, setProps: next => { state.props = next; } },
      providersStore: { getProviderSync: () => ({}), setProviderSync: () => {}, setProviderSyncEntry: () => {}, getProviders: () => [], setProviders: () => {}, getFutures: () => [], setFutures: () => {} },
      recordClientOddsSnapshots: () => {},
      refreshAllTrackedPlayers: async () => { profiles++; events.push("profiles"); },
      renderAll: () => events.push("render"), renderProviderSyncBadge: () => {}, resetRequestLimiterStats: () => {},
      runEspnCalibration: () => events.push("calibrate"), saveDataCache: () => {},
      scoreboardSyncTools: { fetchFullScoreboards: async () => ({ espnTargets: [], fetchedGames: [], dsConc: 4, dsTimeout: 1000 }) },
      scoresStore: { getScores: () => [{ id: "g1", allOdds: [{ providerId: "58" }] }], setLastUpdated: () => {} },
      seedRatingsFromGames: () => {},
      setSyncStatus: (mode, text) => { statuses.push(String(text)); events.push(`status:${text}`); },
      setSyncPhase: () => {}, setTerminalProgress: () => {},
      settingsStore: { getDataSettings: () => ({ enableEspnCore: true, enableEspnStats: true, maxConcurrency: 4 }), getSportCat: () => "all" },
      state, waitForKpiStable: async () => { events.push("kpi-stable"); }
    };
    const tools = createRefreshTools(ctx);
    await tools.refreshFromEspn();
    timingsHistory.push(state.lastSyncTimings);
    assert.equal(propsFetched, 0, "boot makes no live prop fetch");
    assert.equal(propsEvaluated, 0, "boot makes no Worker prop evaluation");
    assert.equal(profiles, 0, "boot makes no profile hydration");
    assert.ok(events.includes("odds-defer-true"), "odds stage defers prop fetching");
    assert.ok(statuses.includes("Finalizing KPIs…"), "header shows Finalizing KPIs before Synced");
    assert.ok(statuses[statuses.length - 1].startsWith("Synced"), "Synced is last");
    const finalizeIdx = events.lastIndexOf("status:Finalizing KPIs…");
    const syncedIdx = events.findIndex(e => e.startsWith("status:Synced"));
    assert.ok(finalizeIdx >= 0 && finalizeIdx < syncedIdx);
    assert.ok(events.lastIndexOf("render") < syncedIdx, "final KPI render commits before Synced");
    assert.equal(state.lastSyncTimings.propsDeferred, true);
    assert.equal(state.lastSyncTimings.hydrationMs, 0, "profiles cost 0 ms on the boot critical path");
    await tools.ensurePropsLoaded();
    assert.equal(propsFetched, 1);
    assert.ok(propsEvaluated >= 1);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(profiles, 1, "opening Player Props triggers profile hydration");
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
  }
});
