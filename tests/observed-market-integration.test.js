"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const BT = require("../backtest-harness.js");

const root = path.join(__dirname, "..");

function loadDataFeeds(customState = {}) {
  const storage = new Map();
  const localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: (k) => { storage.delete(String(k)); }
  };
  const state = {
    scores: [], props: [], betBetterProps: [], futures: [], providers: [],
    pregameSnapshots: {}, marketSteamHistory: {}, betLedger: [],
    settings: {}, dataSettings: {}, filters: {}, betBetterFeeds: {},
    ...customState
  };
  const host = {
    getState: () => state,
    CACHE_KEY: "test-cache",
    SPORT_CONFIG: {},
    BETBETTER_BASE: "https://betbetter.world",
    BETBETTER_LEAGUES: [],
    BETBETTER_SPORTS: [],
    SHORT_CACHE_TTL_MS: 30000,
    getQE: () => ({
      clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
      clampProb: (v) => Math.min(0.999, Math.max(0.001, Number(v) || 0)),
      canonicalPlayerKey: (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""),
      normalizePlayerStatKey: (m) => String(m || "").toLowerCase(),
      parseAmericanOdds: (v, fallback) => {
        const n = Number(v);
        return Number.isFinite(n) && n !== 0 ? n : fallback;
      },
      getStatDispersionCV: () => 0.2,
      noVigTwoWay: () => [null, null],
      noVigMultiWay: () => [null, null, null],
      impliedProb: () => null,
      resetEngine: () => {}
    }),
    getEHO: () => ({}),
    log: () => {},
    renderProviderSyncBadge: () => {},
    renderAll: () => {},
    setSyncStatus: () => {},
    syncDataSettingsForm: () => {},
    initDashboardData: () => {},
    resetUiState: () => {}
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, setTimeout, clearTimeout, Promise,
    localStorage,
    indexedDB: undefined
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sandbox);
  const DF = sandbox.window.DataFeeds;
  DF.configure(host);
  return { DF, state, storage };
}

test("durable ledger survives cache clear and loads when score cache is absent", () => {
  const { DF, state, storage } = loadDataFeeds({
    betLedger: [{ id: "durable-1", type: "MARKET", status: "OPEN" }],
    scores: [{ id: "g1", sport: "basketball", league: "NBA", away: "A", home: "B" }]
  });
  DF.saveDataCache();
  assert.deepEqual(JSON.parse(storage.get("sports-dashboard-ledger-v1")).map(b => b.id), ["durable-1"]);

  // A missing score cache must still hydrate the durable ledger mirror.
  storage.delete("test-cache");
  state.betLedger = [];
  assert.equal(DF.loadDataCache(), false);
  assert.deepEqual(state.betLedger.map(b => b.id), ["durable-1"]);

  // Legacy cached ledger entries cannot override the durable mirror.
  storage.set("test-cache", JSON.stringify({
    savedAt: Date.now(), scores: [{ id: "g1", sport: "basketball" }],
    betLedger: [{ id: "legacy-cache" }]
  }));
  DF.loadDataCache();
  assert.deepEqual(state.betLedger.map(b => b.id), ["durable-1"]);

  // Clearing feed cache retains user audit history and the durable mirror.
  return DF.clearDataCache().then(() => {
    assert.deepEqual(state.betLedger.map(b => b.id), ["durable-1"]);
    assert.equal(state.scores.length, 0);
    assert.ok(storage.has("sports-dashboard-ledger-v1"));
  });
});

test("BetBetter source quote time is separate from local receipt time", () => {
  const { DF } = loadDataFeeds();
  const providerTs = Date.now() - 90000;
  const props = DF.parseBetBetterProps([{
    player: "Test Player", market: "Points", line: 20.5, sport: "basketball",
    league: "NBA", selection: "Test Player OVER 20.5 Points", overOdds: -110, underOdds: -110,
    sourceQuoteAt: new Date(providerTs).toISOString()
  }], { sport: "basketball", league: "NBA", sportCat: "basketball", label: "NBA" });
  assert.equal(props.length, 1);
  assert.equal(props[0].sourceQuoteAt, providerTs);
  assert.equal(props[0].quoteTs, providerTs);
  assert.ok(props[0].receivedAt >= providerTs);
  assert.ok(props[0].parsedAt >= providerTs);
  assert.notEqual(props[0].quoteTs, props[0].receivedAt);

  const noSource = DF.parseBetBetterProps([{
    player: "No Timestamp", market: "Points", line: 20.5, sport: "basketball",
    league: "NBA", selection: "No Timestamp OVER 20.5 Points", overOdds: -110, underOdds: -110
  }], { sport: "basketball", league: "NBA", sportCat: "basketball", label: "NBA" });
  assert.equal(noSource.length, 1);
  assert.equal(noSource[0].sourceQuoteAt, null);
  assert.equal(noSource[0].quoteTs, null);
  assert.ok(Number.isFinite(noSource[0].receivedAt));
});

test("invalid ESPN dates are rejected instead of becoming contemporary games", () => {
  const json = {
    events: [
      { id: "bad-date", date: "not-a-date", competitions: [
        { date: "not-a-date", status: { type: { completed: true } }, competitors: [
          { homeAway: "home", team: { abbreviation: "BOS" }, score: { value: 110 } },
          { homeAway: "away", team: { abbreviation: "LAL" }, score: { value: 100 } }
        ] }
      ] },
      { id: "good-date", date: "2025-01-01T00:00:00Z", competitions: [
        { date: "2025-01-01T00:00:00Z", status: { type: { completed: true } }, competitors: [
          { homeAway: "home", team: { abbreviation: "BOS" }, score: { value: 110 } },
          { homeAway: "away", team: { abbreviation: "LAL" }, score: { value: 100 } }
        ] }
      ] }
    ]
  };
  const games = BT.parseEspnScoreboardGames(json, "basketball", "nba");
  assert.equal(games.length, 1);
  assert.equal(games[0].id, "good-date");
  assert.equal(games[0].startTimestamp, Date.parse("2025-01-01T00:00:00Z"));
});
