"use strict";

const { describe, it, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createRefreshTools } = require("../app-ui-refresh.js");
const WorkerCore = require("../quant-worker.js");
const WorkerClient = require("../quant-worker-client.js");

function loadQuantEngine(scores = [], props = []) {
  const root = path.join(__dirname, "..");
  const state = {
    scores, props, futures: [], providers: [], betBetterRankings: [], betBetterPredictions: [],
    standings: [], teamHistory: {}, leagueStats: {}, pregameSnapshots: {}, betLedger: [],
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 0.1, minWinProbPct: 50, strongHitRatePct: 60, mcTrials: 120, copulaTrials: 200 }
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js", "ledger-controller.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js",
    "betting-math.js", "backtest-report.js", "prop-correlations.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js",
    "market-integrity.js", "engine-evaluation.js", "quant-engine.js"
  ]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox);
  }
  const QE = sandbox.window.QuantEngine;
  QE.configure({ getState: () => state, log: () => {}, fmtGameDateTime: (ts) => (ts ? new Date(ts).toISOString() : "TBD"), dedupeGamesList: (list) => list });
  return { QE, state, sandbox };
}

function completedSoccerGames() {
  return [
    { id: "s1", sport: "soccer", league: "EPL", home: "ARS", away: "CHE", homeFull: "Arsenal", awayFull: "Chelsea", homeScore: 2, awayScore: 1, completed: true, status: "FT", startTimestamp: 1700000000000, source: "ESPN" },
    { id: "s2", sport: "soccer", league: "EPL", home: "LIV", away: "ARS", homeFull: "Liverpool", awayFull: "Arsenal", homeScore: 1, awayScore: 1, completed: true, status: "FT", startTimestamp: 1700086400000, source: "ESPN" },
    { id: "s3", sport: "soccer", league: "EPL", home: "CHE", away: "LIV", homeFull: "Chelsea", awayFull: "Liverpool", homeScore: 0, awayScore: 2, completed: true, status: "FT", startTimestamp: 1700172800000, source: "ESPN" },
    { id: "s4", sport: "soccer", league: "EPL", home: "ARS", away: "LIV", homeFull: "Arsenal", awayFull: "Liverpool", homeScore: 3, awayScore: 0, completed: true, status: "FT", startTimestamp: 1700259200000, source: "ESPN" }
  ];
}

function seedTwoPlayerProps(QE) {
  for (const [player, base] of [["SGP One", 30], ["SGP Two", 28]]) {
    for (let i = 0; i < 6; i++) {
      QE.recordPlayerStatSample({
        player, sport: "basketball", league: "NBA", marketKey: "Points",
        value: base + i, sampleKey: `sgp-${player}-${i}`
      });
    }
  }
  return [
    { id: "sgp1", gameId: "sgp_game", player: "SGP One", team: "BOS", sport: "basketball", league: "NBA", matchup: "BOS @ LAL", market: "Points", line: 20.5, overOdds: -110, underOdds: -110, sportsbook: "ESPN BET" },
    { id: "sgp2", gameId: "sgp_game", player: "SGP Two", team: "BOS", sport: "basketball", league: "NBA", matchup: "BOS @ LAL", market: "Points", line: 20.5, overOdds: -110, underOdds: -110, sportsbook: "ESPN BET" }
  ];
}

function realCloneWorker(workerQE, onPayload) {
  const handler = WorkerCore.createQuantWorkerHandler({ QE: workerQE });
  return class CloneWorker {
    postMessage(msg) {
      const cloned = structuredClone(msg);
      if (typeof onPayload === "function") onPayload(cloned);
      this.onmessage({ data: structuredClone(handler.handleMessage(cloned)) });
    }
    terminate() {}
  };
}

describe("Worker-backed async call sites", () => {
  it("refreshes Dixon-Coles models through the worker and stores them", async () => {
    const games = completedSoccerGames();
    const { QE, state, sandbox } = loadQuantEngine(games);
    const calls = [];
    sandbox.window.QuantWorker = {
      dixonColes: async (payload) => {
        calls.push(["dixon", payload.sportCat, payload.games.length]);
        return { mu0: 0, homeAdv: 0.1, rho: payload.sportCat === "soccer" ? -0.09 : -0.04, byLeague: {}, atkMap: new Map(), defMap: new Map(), cacheKey: `worker-${payload.sportCat}` };
      }
    };
    const fitted = await QE.refreshDixonColesModelsAsync(["soccer", "hockey"], state.scores);
    assert.deepEqual(calls, [["dixon", "soccer", 4], ["dixon", "hockey", 4]]);
    assert.equal(fitted.soccer.rho, -0.09);
    assert.equal(QE.ratingStore.dcParams.soccer.cacheKey, "worker-soccer");
    assert.equal(QE.ratingStore.dcParams.hockey.cacheKey, "worker-hockey");

    // A worker rejection falls back to the local Dixon-Coles fit and still stores the model.
    sandbox.window.QuantWorker = { dixonColes: async () => { throw new Error("worker down"); } };
    const fallback = await QE.refreshDixonColesModelsAsync(["soccer"], state.scores);
    assert.ok(fallback.soccer && Number.isFinite(Number(fallback.soccer.rho)));
  });

  it("runs the copula and portfolio Kelly workers during async prop evaluation", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    state.props = seedTwoPlayerProps(QE);
    const copulaCalls = [], portfolioCalls = [];
    sandbox.window.QuantWorker = {
      copula: async (payload) => {
        copulaCalls.push(payload);
        return { jointWinProb: 0.41, independentProb: 0.3, copulaLiftPct: 36.7, copulaFamily: "STUDENT_T", df: 6, correlationSource: "HEURISTIC_NOT_FITTED", empiricalPairs: 0, totalPairs: 1 };
      },
      portfolioKelly: async (payload) => {
        portfolioCalls.push(payload);
        return payload.bets.map(b => ({ id: b.id, portfolioKellyPct: 0.5 }));
      }
    };
    await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(copulaCalls.length, 1, "same-game props must call the copula worker");
    assert.equal(copulaCalls[0].legs.length, 2);
    assert.equal(copulaCalls[0].opts.trials, 200);
    assert.ok(state.props.every(p => p.sgpCopula && p.sgpCopula.jointWinProb === 0.41), "copula result must attach to each leg");
    assert.equal(state.sgpCopulaByGame.sgp_game.legCount, 2);
    assert.equal(portfolioCalls.length, 1, "async prop evaluation must call the portfolio Kelly worker");
    assert.ok(state.props.every(p => p.propKelly <= 0.5), "worker portfolio cap must apply to prop Kelly");
  });

  it("does not publish copula summaries before the prop snapshot commits", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    state.props = seedTwoPlayerProps(QE);
    sandbox.window.QuantWorker = {
      copula: async () => ({ jointWinProb: 0.4, independentProb: 0.3, copulaLiftPct: 33.3, copulaFamily: "STUDENT_T", df: 6, trials: 200 })
    };
    const evaluated = await QE.buildEvaluatedPropsAsync(state.props, { copulaTrials: 200 });
    assert.ok(evaluated.every(p => p.sgpCopula));
    assert.equal(state.sgpCopulaByGame, undefined);
  });

  it("falls back to local copula and portfolio sizing when the worker rejects", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    state.props = seedTwoPlayerProps(QE);
    sandbox.window.QuantWorker = {
      copula: async () => { throw new Error("worker down"); },
      portfolioKelly: async () => { throw new Error("worker down"); }
    };
    await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(state.props.length, 2);
    assert.ok(state.props.every(p => p.sgpCopula && Number.isFinite(p.sgpCopula.jointWinProb)));
    assert.ok(state.props.every(p => Number.isFinite(Number(p.propKelly))));
  });

  it("sends clone-safe ledger feedback and uses the worker allocation", async () => {
    const { QE, sandbox } = loadQuantEngine();
    const calls = [];
    const feedback = {
      generatedAtMs: 123,
      buckets: { "basketball::points": { edgeHaircutProb: 0.01, kellyMultiplierDampener: 0.9, sampleSize: 40, status: "active_feedback" } },
      getHaircutFor() { return this.buckets["basketball::points"]; }
    };
    const bet = { id: "b1", sport: "basketball", market: "Points", player: "P1", prob: 0.56, odds: -110, ev: 0.05, posteriorSd: 0.03 };
    // Worker boundary must survive structured cloning (real browsers reject functions).
    sandbox.window.QuantWorker = {
      portfolioKelly: async (payload) => {
        const cloned = structuredClone(payload);
        calls.push(cloned);
        return cloned.bets.map(b => ({ id: b.id, portfolioKellyPct: 0.5, ledgerFeedbackStatus: cloned.options?.ledgerFeedback?.buckets ? "worker-feedback" : "none" }));
      }
    };
    const workerRes = await QE.solvePortfolioKellyAsync([bet], 0.25, 0.2, { ledgerFeedback: feedback });
    assert.equal(workerRes[0].portfolioKellyPct, 0.5);
    assert.equal(workerRes[0].ledgerFeedbackStatus, "worker-feedback");
    assert.ok(calls[0].options.ledgerFeedback.buckets["basketball::points"]);
    assert.equal(calls[0].options.ledgerFeedback.getHaircutFor, undefined);
    // Local solver accepts the same serialized bucket map as the method object.
    const methodAlloc = QE.solvePortfolioKelly([bet], 0.25, 0.2, { ledgerFeedback: feedback });
    const bucketsAlloc = QE.solvePortfolioKelly([bet], 0.25, 0.2, { ledgerFeedback: { buckets: feedback.buckets } });
    assert.deepEqual(bucketsAlloc.map(a => [a.id, a.portfolioKellyPct]), methodAlloc.map(a => [a.id, a.portfolioKellyPct]));
  });

  it("matches local ledger feedback and qpMeta through a clone worker", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `l${i}`, sport: "basketball", market: "Moneyline", status: "WIN", outcome: 1,
      modelProb: 0.62, odds: -110, clvPct: -4, stake: 1
    }));
    state.betLedger = rows;
    assert.ok(QE.getLedgerExecutionFeedback(rows), "ledger rows must produce feedback");
    const bet = { id: "fb1", gameId: "g1", sport: "basketball", market: "Moneyline", prob: 0.6, odds: -110, ev: 0.08, posteriorSd: 0.04, quoteAgeMin: 1 };
    const syncAlloc = QE.solvePortfolioKelly([bet], 0.25, 0.2, {});
    const Core = require("../quant-worker.js");
    const Client = require("../quant-worker-client.js");
    class CloneWorker {
      constructor() { this.handler = Core.createQuantWorkerHandler({ QE }); }
      postMessage(msg) {
        const cloned = structuredClone(msg);
        assert.ok(cloned.payload.options.ledgerFeedback?.buckets, "default ledger feedback must cross the worker boundary");
        this.onmessage({ data: structuredClone(this.handler.handleMessage(cloned)) });
      }
      terminate() {}
    }
    sandbox.window.QuantWorker = Client.createQuantWorkerClient({ Worker: CloneWorker, getQE: () => QE });
    const asyncAlloc = await QE.solvePortfolioKellyAsync([bet], 0.25, 0.2, {});
    assert.equal(asyncAlloc.length, 1);
    assert.equal(asyncAlloc[0].portfolioKellyPct, syncAlloc[0].portfolioKellyPct);
    assert.equal(asyncAlloc[0].ledgerEdgeHaircutProb, syncAlloc[0].ledgerEdgeHaircutProb);
    assert.equal(asyncAlloc[0].ledgerKellyDampener, syncAlloc[0].ledgerKellyDampener);
    assert.equal(asyncAlloc[0].ledgerFeedbackStatus, syncAlloc[0].ledgerFeedbackStatus);
    assert.ok(asyncAlloc.qpMeta && syncAlloc.qpMeta);
    assert.equal(asyncAlloc.qpMeta.solver, syncAlloc.qpMeta.solver);
    assert.equal(asyncAlloc.qpMeta.ledgerFeedbackApplied, syncAlloc.qpMeta.ledgerFeedbackApplied);
    assert.equal(asyncAlloc.qpMeta.ledgerHaircutCount, syncAlloc.qpMeta.ledgerHaircutCount);
  });

  it("exposes an async institutional portfolio wrapper with worker and local fallback", async () => {
    const IE = require("../institutional-engine.js");
    const bet = { id: "ie1", gameId: "g1", sport: "basketball", market: "Moneyline", prob: 0.6, odds: -110, ev: 0.08, posteriorSd: 0.04 };
    const previousWorker = globalThis.QuantWorker;
    try {
      globalThis.QuantWorker = { portfolioKelly: async (payload) => payload.bets.map(b => ({ id: b.id, portfolioKellyPct: 0.6 })) };
      const res = await IE.assessPortfolioAsync([bet], { useLedgerFeedback: false });
      assert.equal(res.available, true);
      assert.equal(res.allocationCount, 1);
      assert.equal(res.allocations[0].portfolioKellyPct, 0.6);
      globalThis.QuantWorker = { portfolioKelly: async () => { throw new Error("worker down"); } };
      const fallbackRes = await IE.assessPortfolioAsync([bet], { useLedgerFeedback: false });
      assert.equal(fallbackRes.available, true);
      assert.equal(fallbackRes.allocationCount, 1);
      assert.ok(fallbackRes.allocations[0].portfolioKellyPct > 0);
    } finally {
      if (previousWorker === undefined) delete globalThis.QuantWorker;
      else globalThis.QuantWorker = previousWorker;
    }
  });

  it("routes async matchup portfolio sizing through the worker for small slates", async () => {
    const games = [1, 2, 3].map(i => ({
      id: `m_${i}`, sport: "basketball", league: "NBA",
      away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
      startTimestamp: Date.now() + 3600_000, status: "Scheduled", completed: false,
      source: "ESPN", hasRealMl: true, homeMl: 105, awayMl: -105, homeSpread: 4.5, overUnder: 224.5,
      sourceQuoteAt: new Date().toISOString(), oddsUpdatedAt: new Date().toISOString()
    }));
    const { QE, state, sandbox } = loadQuantEngine(games);
    const portfolioCalls = [];
    sandbox.window.QuantWorker = {
      portfolioKelly: async (payload) => {
        portfolioCalls.push(payload);
        return payload.bets.map(b => ({ id: b.id, portfolioKellyPct: 0.75 }));
      }
    };
    const rows = await QE.evaluateAllMatchupsAsync(state.scores, { force: true, sliceBudgetMs: 2 });
    assert.equal(rows.length, 3);
    assert.ok(portfolioCalls.length >= 1, "async matchup evaluation must call the portfolio worker");
    assert.ok(portfolioCalls[0].bets.length >= 1);
    assert.ok(rows.some(r => r.bestKelly === 0.75), "worker allocation must replace matchup best Kelly");
  });

  it("keeps real worker copula and portfolio results equal to the local engine with seeded player stats", async () => {
    const { QE, sandbox } = loadQuantEngine();
    for (let i = 1; i <= 8; i++) {
      QE.recordPlayerStatSample({ player: "Player Gamma", team: "LAL", sport: "basketball", league: "NBA", marketKey: "Points", value: 20 + i * 2, sampleKey: `gl${i}` });
      QE.recordPlayerStatSample({ player: "Player Delta", team: "LAL", sport: "basketball", league: "NBA", marketKey: "Assists", value: 4 + i, sampleKey: `gl${i}` });
    }
    const legs = [
      { player: "Player Gamma", team: "LAL", gameId: "gl99", sport: "basketball", market: "Points", line: 24.5, projection: 28, sd: 5, side: "OVER" },
      { player: "Player Delta", team: "LAL", gameId: "gl99", sport: "basketball", market: "Assists", line: 6.5, projection: 9, sd: 2.5, side: "OVER" }
    ];
    const opts = { trials: 500, df: 6, seedKey: "parity-copula" };
    const localCopula = QE.simulateCorrelatedPropsCopula(legs, opts);
    assert.equal(localCopula.correlationSource, "EMPIRICAL_SHRINKAGE");
    const workerEngine = loadQuantEngine().QE;
    const posted = [];
    sandbox.window.QuantWorker = WorkerClient.createQuantWorkerClient({
      Worker: realCloneWorker(workerEngine, (msg) => posted.push(msg)),
      getQE: () => QE
    });
    const workerCopula = await QE.simulateCorrelatedPropsCopulaAsync(legs, opts);
    assert.equal(posted[0].task, "copula");
    assert.ok(posted[0].payload.engineState.playerStats.length >= 2, "player stats must cross the worker boundary");
    assert.equal(workerCopula.jointWinProb, localCopula.jointWinProb);
    assert.equal(workerCopula.independentProb, localCopula.independentProb);
    assert.equal(workerCopula.copulaLiftPct, localCopula.copulaLiftPct);
    assert.equal(workerCopula.correlationSource, "EMPIRICAL_SHRINKAGE");
    assert.equal(workerCopula.empiricalPairs, localCopula.empiricalPairs);

    const bets = [
      { id: "b1", gameId: "gl99", sport: "basketball", market: "Points", player: "Player Gamma", team: "LAL", prob: 0.6, odds: -110, ev: 0.08, posteriorSd: 0.04, quoteAgeMin: 1 },
      { id: "b2", gameId: "gl99", sport: "basketball", market: "Assists", player: "Player Delta", team: "LAL", prob: 0.57, odds: -110, ev: 0.05, posteriorSd: 0.04, quoteAgeMin: 1 }
    ];
    const solveOpts = { useLedgerFeedback: false };
    const localPort = QE.solvePortfolioKelly(bets, 0.25, 0.2, solveOpts);
    const workerPort = await QE.solvePortfolioKellyAsync(bets, 0.25, 0.2, solveOpts);
    assert.equal(localPort.length, 2);
    assert.equal(workerPort.length, 2);
    for (let i = 0; i < bets.length; i++) {
      assert.equal(workerPort[i].portfolioKellyPct, localPort[i].portfolioKellyPct, `portfolio allocation for ${bets[i].id} must match local`);
    }
    assert.ok(workerPort[0].portfolioKellyPct > 0);
    assert.ok(Math.abs(workerEngine.estimateBetCorrelation(bets[0], bets[1]) - QE.estimateBetCorrelation(bets[0], bets[1])) < 1e-12, "worker must resolve the same empirical correlation as the main engine");
  });

  it("keeps real worker Dixon-Coles fits equal to the local engine with standings and league stats", async () => {
    const { QE, state, sandbox } = loadQuantEngine(completedSoccerGames());
    state.standings = ["ARS", "CHE", "LIV", "MUN", "TOT", "NEW"].map((team) => ({
      sport: "soccer", league: "EPL", team, games: 10, wins: 5, losses: 3, ties: 2, pf: 1.6, pa: 1.2
    }));
    const games = state.scores;
    const local = QE.fitDixonColesForSport("soccer", games, {});
    assert.ok(local && local.mu0 > Math.log(1.35) + 0.01, `standings must raise mu0, got ${local.mu0}`);
    const workerEngine = loadQuantEngine().QE;
    const posted = [];
    sandbox.window.QuantWorker = WorkerClient.createQuantWorkerClient({
      Worker: realCloneWorker(workerEngine, (msg) => posted.push(msg)),
      getQE: () => QE
    });
    const workerFit = await QE.fitDixonColesForSportAsync("soccer", games, {});
    assert.equal(posted[0].task, "dixon-coles");
    assert.ok(posted[0].payload.engineState.standings.length >= 6, "standings must cross the worker boundary");
    assert.equal(workerFit.mu0, local.mu0);
    assert.ok(Math.abs(workerFit.homeAdv - local.homeAdv) < 1e-12);
    assert.ok(Math.abs(workerFit.rho - local.rho) < 1e-12);
    assert.equal(workerFit.cacheKey, local.cacheKey);
  });

  it("keeps same-game copula summaries after sync prop evaluation", () => {
    const { QE, state } = loadQuantEngine();
    state.props = seedTwoPlayerProps(QE);
    QE.evaluateAllProps();
    assert.ok(state.props.every(p => p.sgpCopula && p.sgpCopula.legCount === 2 && Number.isFinite(p.sgpCopula.jointWinProb)), "sync evaluation must attach copula summaries");
    const first = state.props[0].sgpCopula.jointWinProb;
    QE.evaluateAllProps();
    assert.equal(state.props[0].sgpCopula.jointWinProb, first, "repeated sync evaluation must stay deterministic");
  });
});

test("refresh prewarms Dixon-Coles asynchronously before calibration", async () => {
  const previousDocument = global.document;
  const previousQE = globalThis.QuantEngine;
  global.document = { getElementById: () => null };
  const events = [];
  globalThis.QuantEngine = {
    refreshDixonColesModelsAsync: async () => { events.push("dixon"); return {}; }
  };
  try {
    const state = { isRefreshing: false, lastSyncTimings: null };
    const ctx = {
      autoGradeBetLedger: () => {},
      buildTeamAndPropFeatureStore: () => events.push("features"),
      dedupeFuturesList: list => list,
      dedupePropsList: list => list,
      dedupeProvidersList: list => list,
      evaluateAllProps: () => {},
      evaluateAllPropsAsync: async () => events.push("evaluate"),
      feedsSyncTools: { runSupplementalFeeds: async () => ({ liveProviders: [], liveFutures: [] }) },
      getClientClvSummary: () => ({ totalGames: 0 }),
      getRequestLimiterStats: () => ({ limit: 4, peak: 0, maxQueue: 0, requests: 0 }),
      hydrateSummaryMetrics: async () => {},
      hydrateTools: {},
      logTerminal: () => {},
      oddsSyncTools: {
        selectGamesForOddsEnrichment: () => [],
        enrichGamesWithOddsAndProps: async () => []
      },
      propsStore: { getProps: () => [], setProps: () => {} },
      providersStore: {
        getProviderSync: () => ({}), setProviderSync: () => {}, setProviderSyncEntry: () => {},
        getProviders: () => [], setProviders: () => {}, getFutures: () => [], setFutures: () => {}
      },
      recordClientOddsSnapshots: () => {},
      refreshAllTrackedPlayers: async () => {},
      renderAll: () => {},
      renderProviderSyncBadge: () => {},
      resetRequestLimiterStats: () => {},
      runEspnCalibration: () => events.push("calibrate"),
      saveDataCache: () => {},
      scoreboardSyncTools: { fetchFullScoreboards: async () => ({ espnTargets: [], fetchedGames: [], dsConc: 2, dsTimeout: 500 }) },
      scoresStore: { getScores: () => [], setLastUpdated: () => {} },
      seedRatingsFromGames: () => events.push("seed"),
      setSyncStatus: () => {},
      setTerminalProgress: () => {},
      settingsStore: { getDataSettings: () => ({ enableEspnCore: true, enableEspnStats: false }), getSportCat: () => "all" },
      state
    };
    const tools = createRefreshTools(ctx);
    await tools.refreshFromEspn();
    assert.ok(events.indexOf("seed") < events.indexOf("dixon") && events.indexOf("dixon") < events.indexOf("calibrate"),
      `Dixon-Coles prewarm must sit between seeding and calibration, got ${events.join(",")}`);
  } finally {
    global.document = previousDocument;
    if (previousQE === undefined) delete globalThis.QuantEngine;
    else globalThis.QuantEngine = previousQE;
  }
});
