"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const MI = require("../market-integrity.js");
const { createKellyOptimizer } = require("../kelly-optimizer.js");

const root = path.join(__dirname, "..");

function loadEngine(customState = {}) {
  const state = {
    scores: [], props: [], futures: [], providers: [],
    betBetterRankings: [], betBetterPredictions: [], standings: [],
    teamHistory: {}, leagueStats: {}, pregameSnapshots: {}, marketSteamHistory: {},
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 250 },
    ...customState
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, Float64Array, Int32Array
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "prop-calibration.js", "ml-ratings.js",
    "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "stats-utils.js", "betting-math.js", "backtest-report.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js",
    "quant-engine.js"
  ]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
  }
  const QE = sandbox.window.QuantEngine;
  QE.configure({
    getState: () => state,
    log: () => {},
    fmtGameDateTime: (ts) => (ts ? new Date(ts).toISOString() : "Date TBD"),
    dedupeGamesList: (list) => list
  });
  return { QE, state, sandbox };
}

function loadBacktestHarness() {
  const { QE, state, sandbox } = loadEngine();
  vm.runInContext(
    fs.readFileSync(path.join(root, "backtest-harness.js"), "utf8"),
    sandbox,
    { filename: "backtest-harness.js" }
  );
  return { BH: sandbox.window.BacktestHarness, QE, state, sandbox };
}

function loadLedgerController(storage) {
  const localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: (k) => { storage.delete(String(k)); }
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, localStorage
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    fs.readFileSync(path.join(root, "ledger-controller.js"), "utf8"),
    sandbox,
    { filename: "ledger-controller.js" }
  );
  return sandbox.window.LedgerController;
}

function makeOptimizer() {
  return createKellyOptimizer({
    projectCorrelationToPSD: (matrix) => ({ matrix, projected: false, minEigBefore: 1 }),
    projectCappedSimplex: (values, indices, caps, limit, out) => {
      let total = 0;
      for (const i of indices) {
        out[i] = Math.max(0, Math.min(values[i], caps[i]));
        total += out[i];
      }
      if (total > limit && total > 0) {
        const scale = limit / total;
        for (const i of indices) out[i] *= scale;
      }
    }
  });
}

const baseBet = {
  id: "b1", ev: 0.05, prob: 0.55, odds: -110, sport: "basketball", gameId: "g1",
  sizingEligible: true, quoteAgeMin: 1
};
const nowMs = 1800000000000;

function quote(bookId, odds, ts = nowMs - 1000, marketKey = "evt|ML|FULL|2WAY") {
  return { bookId, marketKey, sourceQuoteAt: ts, odds };
}

describe("Institutional Hardening Regression Tests", () => {
  it("sizes new Kelly allocations against residual gross exposure from open positions", () => {
    const optimizer = makeOptimizer();
    const full = optimizer.solvePortfolioKelly([baseBet], 0.25, 0.25);
    assert.equal(full.length, 1);
    assert.ok(full[0].portfolioKellyPct > 0.5, `Expected unconstrained allocation above 0.5%, got ${full[0].portfolioKellyPct}`);

    for (const openPosition of [
      { stakeFraction: 0.245, gameId: "prior" },
      { portfolioKellyPct: 24.5, gameId: "prior" },
      { stakeUnits: 24.5, gameId: "prior" }
    ]) {
      const res = optimizer.solvePortfolioKelly([baseBet], 0.25, 0.25, { openPositions: [openPosition] });
      assert.equal(res.length, 1);
      assert.ok(res[0].portfolioKellyPct > 0, "Residual capacity must remain sizeable");
      assert.ok(res[0].portfolioKellyPct <= 0.5, `Residual gross cap must hold, got ${res[0].portfolioKellyPct}`);
      assert.equal(res.qpMeta.openExposurePct, 24.5);
      assert.equal(res.qpMeta.effectiveMaxGrossExposurePct, 0.5);
      assert.equal(res.qpMeta.allocationHalted, false);
    }

    const defaultExplicit = optimizer.solvePortfolioKelly([baseBet], 0.25, 0.25, {
      openPositions: [{ id: "missing-stake" }]
    });
    assert.equal(defaultExplicit.qpMeta.openExposurePct, 1);

    const unitsHalt = optimizer.solvePortfolioKelly([baseBet], 0.25, 0.25, {
      openPositions: [{ stakeUnits: 245, gameId: "prior" }]
    });
    assert.equal(unitsHalt[0].portfolioKellyPct, 0);
    assert.equal(unitsHalt.qpMeta.openExposurePct, 245);

    const halted = optimizer.solvePortfolioKelly([baseBet], 0.25, 0.25, {
      openPositions: [{ stakeFraction: 0.30, gameId: "prior" }]
    });
    assert.equal(halted.length, 1);
    assert.equal(halted[0].portfolioKellyPct, 0);
    assert.match(halted[0].allocationHaltedReason, /gross exposure limit reached by open positions/i);
    assert.equal(halted[0].ledgerFeedbackStatus, "capped-open-exposure");
    assert.equal(halted.qpMeta.allocationHalted, true);

    const ignored = optimizer.solvePortfolioKelly([baseBet], 0.25, 0.25, {
      openPositions: [null, { stakeFraction: -0.2 }, { stakeFraction: NaN }, { stakeUnits: 0 }, { portfolioKellyPct: "bad" }]
    });
    assert.equal(ignored[0].portfolioKellyPct, full[0].portfolioKellyPct);
  });

  it("shares gross-exposure policy and open-position normalization with displays", () => {
    const optimizer = makeOptimizer();
    assert.equal(optimizer.DEFAULT_MAX_GROSS_EXPOSURE, 0.25);
    assert.equal(optimizer.HALT_RESIDUAL_THRESHOLD, 0.001);
    assert.deepEqual(optimizer.normalizeOpenPosition({ stakeUnits: 2.5 }), { stakeFraction: 0.025 });
    assert.deepEqual(optimizer.normalizeOpenPosition({ portfolioKellyPct: 2.5 }), { stakeFraction: 0.025 });
    assert.deepEqual(optimizer.normalizeOpenPosition({ stakeFraction: 0.025 }), { stakeFraction: 0.025 });
    assert.deepEqual(optimizer.normalizeOpenPosition({}), { stakeFraction: 0.01 });
    assert.equal(optimizer.normalizeOpenPosition({ stakeUnits: 0 }), null);
    assert.ok(Math.abs(optimizer.sumOpenExposure([
      { stakeUnits: 2.5 }, { stakeFraction: 0.025 }, null, { stakeUnits: -1 }
    ]) - 0.05) < 1e-12);

    const { QE } = loadEngine({
      betLedger: [{ id: "open-unit", status: "OPEN", stakeUnits: 2.5 }]
    });
    const policy = QE.getPortfolioRiskPolicy();
    assert.equal(policy.maxGrossExposure, 0.25);
    assert.equal(policy.haltResidualThreshold, 0.001);
    assert.equal(QE.normalizeOpenPosition({ stakeUnits: 2.5 }).stakeFraction, 0.025);
    assert.equal(QE.openPositionsFromLedger([
      { id: "open-unit", status: "OPEN", stakeUnits: 2.5 }
    ])[0].stakeFraction, 0.025);
  });

  it("caps a game cluster after the global projection without double scaling", () => {
    const optimizer = makeOptimizer();
    const bets = [
      { ...baseBet, id: "g1-a", player: "Player A", market: "PTS", side: "OVER" },
      { ...baseBet, id: "g1-b", player: "Player B", market: "REB", side: "OVER" },
      { ...baseBet, id: "g2-a", gameId: "g2", player: "Player C", market: "PTS", side: "OVER" }
    ];
    const res = optimizer.solvePortfolioKelly(bets, 0.25, 0.25);
    assert.equal(res.length, 3);
    const gameOnePct = res.slice(0, 2).reduce((sum, b) => sum + b.portfolioKellyPct, 0);
    assert.ok(gameOnePct > 0 && gameOnePct <= 12.0001, `Game cap must hold, got ${gameOnePct}%`);
    assert.ok(res.qpMeta.maxGameExposurePct <= 12);
    const totalPct = res.reduce((sum, b) => sum + b.portfolioKellyPct, 0);
    assert.ok(totalPct <= 25.0001, `Gross cap must hold, got ${totalPct}%`);
  });

  it("derives open portfolio exposure from OPEN ledger rows and ignores settled rows", () => {
    const halted = loadEngine({
      betLedger: Array.from({ length: 10 }, (_, i) => ({
        id: `open-${i}`, type: "MARKET", status: "OPEN", stakeUnits: 2.5
      }))
    });
    const [haltedBet] = halted.QE.solvePortfolioKelly([baseBet], 0.25, 0.25);
    assert.equal(haltedBet.portfolioKellyPct, 0);
    assert.match(haltedBet.allocationHaltedReason, /gross exposure limit reached/i);

    const partial = loadEngine({
      betLedger: [{ id: "open-partial", type: "MARKET", status: "OPEN", stakeUnits: 24.5 }]
    });
    const [cappedBet] = partial.QE.solvePortfolioKelly([baseBet], 0.25, 0.25);
    assert.ok(cappedBet.portfolioKellyPct > 0 && cappedBet.portfolioKellyPct <= 0.5);

    const settled = loadEngine({
      betLedger: [
        { id: "settled-win", type: "MARKET", status: "WIN", stakeUnits: 25 },
        { id: "settled-loss", type: "MARKET", status: "LOSS", stakeUnits: 25 }
      ]
    });
    const [freeBet] = settled.QE.solvePortfolioKelly([baseBet], 0.25, 0.25);
    assert.ok(freeBet.portfolioKellyPct > 0.5, "Settled ledger rows must not consume open exposure");

    const defaultStake = loadEngine({
      betLedger: [{ id: "open-default", type: "MARKET", status: "OPEN" }]
    });
    assert.equal(defaultStake.QE.openPositionsFromLedger(defaultStake.state.betLedger)[0].stakeFraction, 0.01);
    const [defaultBet] = defaultStake.QE.solvePortfolioKelly([baseBet], 0.25, 0.25);
    assert.ok(defaultBet.portfolioKellyPct > 0, "A missing stake must default to 1u, not zero exposure");
  });

  it("applies execution slippage to both bet sides and reports deflated Sharpe metrics", () => {
    const { BH } = loadBacktestHarness();
    const teams = ["BOS", "LAL", "MIA", "DEN", "GSW", "PHX", "MIL", "NYK"];
    const games = Array.from({ length: 10 }, (_, i) => {
      const homeWon = i % 2 === 0;
      const home = teams[i % teams.length];
      const away = teams[(i + 3) % teams.length];
      return {
        id: `ih-bt-${i}`, sport: "basketball", league: "NBA",
        home, away, homeTeam: home, awayTeam: away,
        homeScore: homeWon ? 112 : 96,
        awayScore: homeWon ? 96 : 112,
        openHomeOdds: -110, openAwayOdds: -110,
        closeHomeOdds: -120, closeAwayOdds: 100,
        dateMs: 1700000000000 + i * 86400000,
        startTimestamp: 1700000000000 + i * 86400000,
        status: "Final", completed: true, source: "ESPN"
      };
    });

    const noSlip = BH.runMatchupBacktest(games, {
      evThreshold: -5, slippageHaircutPct: 0, numTestedHypotheses: 1, minGamesGate: 1, minBetsGate: 1
    });
    const withSlip = BH.runMatchupBacktest(games, {
      evThreshold: -5, slippageHaircutPct: 0.01, numTestedHypotheses: 50, minGamesGate: 1, minBetsGate: 1
    });
    assert.ok(noSlip.bets >= 5, `Expected forced bets, got ${noSlip.bets}`);
    assert.equal(withSlip.bets, noSlip.bets);
    assert.equal(noSlip.executionModel.slippageHaircutPct, 0);
    assert.equal(withSlip.executionModel.slippageHaircutPct, 0.01);
    assert.ok(withSlip.roi < noSlip.roi, `Slippage must lower ROI (${withSlip.roi} vs ${noSlip.roi})`);

    for (const metrics of [noSlip.dsrMetrics, withSlip.dsrMetrics]) {
      assert.ok(Number.isFinite(metrics.sharpe));
      assert.ok(metrics.psr >= 0 && metrics.psr <= 1);
      assert.ok(metrics.dsr >= 0 && metrics.dsr <= 1);
      assert.equal(typeof metrics.skewness, "number");
      assert.equal(typeof metrics.kurtosis, "number");
      assert.ok(Number.isFinite(metrics.adjustedBenchmarkSr));
      assert.equal(metrics.observations, noSlip.bets);
      assert.equal(metrics.sharpeBasis, "per-bet");
    }
    assert.ok(withSlip.dsrMetrics.adjustedBenchmarkSr > noSlip.dsrMetrics.adjustedBenchmarkSr,
      "More tested hypotheses must raise the null benchmark SR");
    assert.ok(withSlip.dsrMetrics.dsr <= noSlip.dsrMetrics.dsr,
      "Deflated Sharpe must not rise when more trials are tested");

    for (const result of [noSlip, withSlip]) {
      const expectedFdr = BH.controlFalseDiscoveryRate([result.roiPValue, result.clvPValue], 0.05);
      assert.equal(result.fdrControl.method, "benjamini-hochberg");
      assert.equal(result.fdrControl.tests, 2);
      assert.equal(result.roiFdrSignificant, expectedFdr[0].isSignificant);
      assert.equal(result.clvFdrSignificant, expectedFdr[1].isSignificant);
      assert.equal(result.fdrControl.roi.qValue, expectedFdr[0].qValue);
      assert.equal(result.fdrControl.clv.qValue, expectedFdr[1].qValue);
    }
    const emptyBt = BH.runMatchupBacktest([], {});
    assert.equal(emptyBt.fdrControl.method, "benjamini-hochberg");
    assert.equal(emptyBt.roiFdrSignificant, false);
    assert.equal(emptyBt.clvFdrSignificant, false);

    const synthetic = [0.1, 0.2, -0.1, 0.15, 0.05, 0.12, 0.18, -0.05];
    const one = BH.calculateDeflatedSharpe(synthetic, 1);
    const many = BH.calculateDeflatedSharpe(synthetic, 100);
    assert.ok(one.psr > 0.5, `Profitable sample must beat zero SR, got ${one.psr}`);
    assert.ok(many.dsr <= one.dsr);
    assert.equal(BH.calculateDeflatedSharpe([0.1, 0.2], 10).dsr, null);
    assert.equal(BH.calculateDeflatedSharpe([0.1, 0.1, 0.1, 0.1, 0.1], 10).dsr, null);
  });

  it("rejects dislocated cross-book consensus for two-way and three-way markets", () => {
    assert.ok(MI.observedConsensus([
      quote("a", [-110, -110]), quote("b", [-105, -115])
    ], { now: nowMs }));

    assert.equal(MI.observedConsensus([
      quote("BookA", [125, -150]), quote("BookB", [-150, 125])
    ], { now: nowMs }), null);

    const coherent3 = MI.observedConsensus([
      quote("a", [150, 230, -180], nowMs - 1000, "evt|ML|3WAY"),
      quote("b", [155, 225, -185], nowMs - 1000, "evt|ML|3WAY")
    ], { now: nowMs, expectedOutcomes: 3 });
    assert.ok(coherent3 && coherent3.consensusProbs.length === 3);

    const dislocated3 = MI.observedConsensus([
      quote("a", [300, 250, 125], nowMs - 1000, "evt|ML|3WAY"),
      quote("b", [125, 250, 300], nowMs - 1000, "evt|ML|3WAY")
    ], { now: nowMs, expectedOutcomes: 3 });
    assert.equal(dislocated3, null, "Three-way synthetic arbitrage must be rejected");

    const coherence = MI.validateMarketCoherence([
      { odds: [125, -150] }, { odds: [-150, 125] }
    ]);
    assert.equal(coherence.isCoherent, false);
    assert.ok(coherence.syntheticOverround < 0.985);
  });

  it("selects the best executable line by side with freshness and validity guards", () => {
    const quotes = [
      { bookId: "DraftKings", odds: [-110, -110], sourceQuoteAt: nowMs - 1000 },
      { bookId: "FanDuel", odds: [-105, -115], sourceQuoteAt: nowMs - 1000 }
    ];
    const bestHome = MI.selectBestExecutableLine(quotes, "HOME", 120000, nowMs);
    assert.equal(bestHome.bookId, "FanDuel");
    assert.equal(bestHome.odds, -105);
    const bestAway = MI.selectBestExecutableLine(quotes, "AWAY", 120000, nowMs);
    assert.equal(bestAway.bookId, "DraftKings");
    assert.equal(bestAway.odds, -110);

    const threeWay = [
      { bookId: "A", odds: [150, 230, -180], sourceQuoteAt: nowMs - 1000 },
      { bookId: "B", odds: [160, 225, -185], sourceQuoteAt: nowMs - 1000 }
    ];
    const bestDraw = MI.selectBestExecutableLine(threeWay, "DRAW", 120000, nowMs);
    assert.equal(bestDraw.bookId, "A");
    assert.equal(bestDraw.odds, 230);
    assert.equal(MI.selectBestExecutableLine(quotes, "TOTAL", 120000, nowMs), null);

    for (const bad of [
      { bookId: "Old", odds: [-110, -110], sourceQuoteAt: nowMs - 180000 },
      { bookId: "Future", odds: [-110, -110], sourceQuoteAt: nowMs + 1000 },
      { bookId: "Synthetic", odds: [-110, -110], sourceQuoteAt: nowMs - 1000, isSynthetic: true },
      { bookId: "BadOdds", odds: [-99, -110], sourceQuoteAt: nowMs - 1000 },
      { bookId: "", odds: [-110, -110], sourceQuoteAt: nowMs - 1000 },
      { bookId: "MissingTs", odds: [-110, -110] }
    ]) {
      assert.equal(MI.selectBestExecutableLine([bad], "HOME", 120000, nowMs), null);
    }
  });

  it("journals ledger mutations to a capped WAL and replays pending entries", () => {
    const storage = new Map();
    const LC = loadLedgerController(storage);
    const first = LC.appendWalEntry("bet:append", { entry: { id: "w1", status: "OPEN" } });
    const second = LC.appendWalEntry("bet:delete", { id: "gone" });
    assert.ok(first && second);
    assert.equal(LC.listWalEntries().length, 2);
    assert.equal(LC.clearWalEntry(first), true);
    assert.deepEqual(Array.from(LC.listWalEntries(), e => e.id), [second]);
    assert.equal(LC.clearWalEntry("missing"), false);
    LC.clearWalEntry(second);

    const seed = Array.from({ length: 500 }, (_, i) => ({
      id: `seed-${i}`, ts: 1, type: "bet:upsert", payload: { entries: [{ id: `s${i}` }] }
    }));
    storage.set("sports_ledger_wal_v1", JSON.stringify(seed));
    const newest = LC.appendWalEntry("bet:append", { entry: { id: "newest" } });
    assert.ok(newest);
    const capped = LC.listWalEntries();
    assert.equal(capped.length, 500);
    assert.equal(capped[0].id, "seed-1");
    assert.equal(capped.at(-1).id, newest);
    storage.set("sports_ledger_wal_v1", "{not json");
    assert.equal(LC.listWalEntries().length, 0);
    assert.ok(LC.appendWalEntry("bet:append", { entry: { id: "after-corrupt" } }));
    assert.equal(LC.listWalEntries().length, 1);

    storage.clear();
    let saveOk = false;
    const makeOpenBet = (id) => ({
      id, type: "MARKET", gameId: "g1", side: "HOME", odds: -110, stakeUnits: 1, status: "OPEN"
    });
    const state = {
      betLedger: [makeOpenBet("w1"), { ...makeOpenBet("gone"), gameId: "g2" }],
      scores: [{ id: "g1", homeScore: 110, awayScore: 100, completed: true, status: "Final", sport: "basketball" }],
      pregameSnapshots: {}
    };
    LC.configure({
      getState: () => state,
      ratingStore: { playerStats: new Map() },
      isGameConcluded: (g) => g.completed === true,
      impliedProb: () => null,
      canonicalPlayerKey: (x) => String(x),
      canonicalPropMarketKey: (x) => String(x),
      saveDataCache: () => saveOk,
      renderAll: () => {},
      logTerminal: () => {}
    });
    assert.equal(LC.autoGradeBetLedger(), 1);
    assert.equal(state.betLedger[0].status, "WIN");
    assert.equal(LC.listWalEntries().length, 1, "A failed durable save must keep the WAL patch");
    assert.equal(LC.listWalEntries()[0].type, "bet:patch");

    const replayLedger = [makeOpenBet("w1")];
    assert.equal(LC.recoverLedgerWal(replayLedger), 1);
    assert.equal(replayLedger[0].status, "WIN");

    state.betLedger = [makeOpenBet("w1")];
    saveOk = true;
    assert.equal(LC.recoverLedgerWal({ persist: true }), 1);
    assert.equal(state.betLedger[0].status, "WIN");
    assert.equal(LC.listWalEntries().length, 0);

    state.betLedger = [makeOpenBet("w2")];
    assert.equal(LC.autoGradeBetLedger(), 1);
    assert.equal(state.betLedger[0].status, "WIN");
    assert.equal(LC.listWalEntries().length, 0);

    // Stale WAL entries must not overwrite newer durable state.
    storage.set("sports_ledger_wal_v1", JSON.stringify([
      { id: "stale-append", ts: 1, type: "bet:append", payload: { entry: { id: "w1", status: "OPEN" } } },
      { id: "stale-clear", ts: 2, type: "ledger:clear", payload: { ids: ["gone"] } }
    ]));
    const guardedLedger = [
      { id: "w1", status: "WIN" },
      { id: "gone", status: "OPEN" },
      { id: "later", status: "OPEN" }
    ];
    assert.equal(LC.recoverLedgerWal(guardedLedger), 1);
    assert.equal(guardedLedger.find(b => b.id === "w1").status, "WIN");
    assert.deepEqual(Array.from(guardedLedger, b => b.id), ["w1", "later"]);

    storage.set("sports_ledger_wal_v1", JSON.stringify([
      { id: "stale-patch", ts: 1, type: "bet:patch", payload: { id: "x", fromStatus: "OPEN", patch: { status: "WIN", pnlUnits: 0.91 } } }
    ]));
    const settledLedger = [{ id: "x", status: "LOSS", pnlUnits: -1 }];
    assert.equal(LC.recoverLedgerWal(settledLedger), 0);
    assert.equal(settledLedger[0].status, "LOSS");
    assert.equal(settledLedger[0].pnlUnits, -1);
  });
});
