"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHydrateTools } = require("../app-ui-hydrate.js");
const DF = require("../data-feeds.js");

const DURABLE_KEY = "sports-dashboard-ledger-v1";

function makeStore(stateRef) {
  return {
    getScores: () => stateRef.scores,
    setScores: (v) => { stateRef.scores = v; },
    getProps: () => stateRef.props,
    setProps: (v) => { stateRef.props = v; },
    getBetBetterProps: () => [],
    setBetBetterProps: () => {},
    setGolfTournaments: () => {},
    setLastUpdated: () => {},
    setDataSource: () => {}
  };
}

test("IndexedDB hydration prefers the newer durable bet ledger over the cached ledger", async () => {
  const durable = [
    { id: "bet-1", stake: 10, status: "won" },
    { id: "bet-3", stake: 30, status: "pending" }
  ];
  const idbData = {
    savedAt: 123,
    scores: [{ id: "g1" }],
    betLedger: [
      { id: "bet-1", stake: 10, status: "pending" },
      { id: "bet-2", stake: 20, status: "pending" }
    ]
  };
  const state = { marketSteamHistory: {}, propsEvalVersion: "props-eval-v2", cachedPropsEvalVersion: null };
  const stores = { scores: [], props: [] };
  const ratingStore = {
    playerStats: new Map(), injuries: new Map(), lineups: new Map(), teamEfficiency: new Map(),
    betBetterSrs: new Map(), dcParams: {}, calibration: {}
  };
  const cache = { betLedger: [] };
  const prevDoc = global.document;
  const prevWin = global.window;
  const prevLs = global.localStorage;
  global.document = { getElementById: () => null };
  global.window = {};
  global.localStorage = {
    getItem: (k) => (k === DURABLE_KEY ? JSON.stringify(durable) : null),
    setItem: () => {}, removeItem: () => {}
  };
  try {
    const tools = createHydrateTools({
      buildTeamAndPropFeatureStore: () => {},
      canonicalTeamKey: (v) => String(v || "").toLowerCase(),
      loadDurableLedger: DF.loadDurableLedger,
      dedupeGamesList: (v) => v,
      dedupePropsList: (v) => v,
      evaluateAllProps: () => {},
      evaluateAllPropsAsync: async () => {},
      hydrateDataSettingsFromStorage: () => {},
      hydrateSecureSecrets: async () => {},
      hydrateSettingsFromCache: () => {},
      hydrateSummaryMetrics: async () => {},
      persistDataSettings: () => {},
      idbReadPayload: async () => idbData,
      idbWritePayload: async () => {},
      loadDataCache: () => false,
      logTerminal: () => {},
      ratingStore,
      rebuildSpforgeAgg: () => {},
      rebuildTeamInjuriesFromStore: () => {},
      stripEspnLeaderSamplesFromPlayerStats: () => 0,
      recoverLedgerWal: () => {},
      cacheStore: {
        setPregameSnapshots: () => {},
        setBetLedger: (v) => { cache.betLedger = v; },
        setBacktestResults: () => {},
        setBetBetterRankings: () => {},
        setBetBetterPredictions: () => {},
        getBetBetterRankings: () => []
      },
      feedsStore: {
        setStandings: () => {}, setTeamHistory: () => {}, setLeagueStats: () => {},
        setNews: () => {}, setSlowFeedCache: () => {}
      },
      propsStore: makeStore(stores),
      providersStore: { setProviders: () => {}, setFutures: () => {} },
      renderAll: () => {},
      runEspnCalibration: () => {},
      sanitizeCachedGame: (v) => v,
      sanitizeCachedProp: (v) => v,
      sanitizeCachedBetBetterPrediction: (v) => v,
      scoresStore: makeStore(stores),
      seedRatingsFromGames: () => {},
      state
    });
    await tools.initDashboardData(false, async () => {});
  } finally {
    global.document = prevDoc;
    global.window = prevWin;
    global.localStorage = prevLs;
  }
  assert.deepEqual(cache.betLedger.map((b) => b.id), ["bet-1", "bet-3"],
    "durable mirror must replace the older IndexedDB ledger without resurrecting deleted bets");
  assert.equal(cache.betLedger.find((b) => b.id === "bet-1").status, "won",
    "durable mirror must win for a bet changed just before reload");
});
