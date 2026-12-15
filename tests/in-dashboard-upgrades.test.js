"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadUpgradeStack(customState = {}) {
  const state = {
    scores: [],
    props: [],
    betBetterProps: [],
    betBetterRankings: [],
    betBetterPredictions: [],
    standings: [],
    teamHistory: {},
    leagueStats: {},
    providers: [],
    futures: [],
    pregameSnapshots: {},
    betLedger: [],
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 250 },
    ...customState
  };
  const sandbox = {
    window: {},
    console,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    JSON,
    Promise,
    Error,
    TypeError,
    RangeError,
    isNaN,
    isFinite,
    parseFloat,
    parseInt,
    setTimeout,
    clearTimeout,
    Float64Array,
    Int32Array,
    Uint8Array,
    TextEncoder,
    TextDecoder,
    URLSearchParams: globalThis.URLSearchParams,
    AbortController: globalThis.AbortController,
    URL: globalThis.URL
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const files = [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "prop-calibration.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js",
    "sim-models.js", "betting-math.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js",
    "engine-props.js", "engine-evaluation.js", "ledger-controller.js",
    "quant-engine.js", "espn-historical-odds.js", "data-feeds.js"
  ];
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(root, file), "utf8"), sandbox, { filename: file });
  }

  const QE = sandbox.window.QuantEngine;
  QE.configure({
    getState: () => state,
    log: () => {},
    fmtGameDateTime: () => "",
    dedupeGamesList: (list) => list
  });
  const DF = sandbox.window.DataFeeds;
  DF.configure({
    getState: () => state,
    log: () => {},
    getQE: () => QE,
    getEHO: () => sandbox.window.EspnHistoricalOdds
  });
  return {
    QE,
    DF,
    state,
    sandbox,
    EHO: sandbox.window.EspnHistoricalOdds,
    PIT: sandbox.window.DashboardPitStore,
    PC: sandbox.window.PropCalibration,
    LC: sandbox.window.LedgerController
  };
}

const SIGNAL_PROVIDERS = [
  { provider: { name: "BookA" }, homeTeamOdds: { moneyLine: -150 }, awayTeamOdds: { moneyLine: 130 }, spread: -3.0, overUnder: 45.5 },
  { provider: { name: "BookB" }, homeTeamOdds: { moneyLine: -142 }, awayTeamOdds: { moneyLine: 126 }, spread: -2.5, overUnder: 45.5 },
  { provider: { name: "BookC" }, homeTeamOdds: { moneyLine: -155 }, awayTeamOdds: { moneyLine: 135 }, spread: -3.5, overUnder: 46.0 }
];

function mockNbaSummary() {
  return {
    winprobability: [{ homeWinPercentage: 0.64 }],
    boxscore: {
      teams: [
        {
          team: { id: "1" },
          statistics: [
            { name: "fieldGoalsMade-fieldGoalsAttempted", displayValue: "41-88" },
            { name: "freeThrowsMade-freeThrowsAttempted", displayValue: "18-22" },
            { name: "offensiveRebounds", displayValue: "10" },
            { name: "turnovers", displayValue: "13" }
          ]
        },
        {
          team: { id: "2" },
          statistics: [
            { name: "fieldGoalsMade-fieldGoalsAttempted", displayValue: "39-85" },
            { name: "freeThrowsMade-freeThrowsAttempted", displayValue: "15-19" },
            { name: "offensiveRebounds", displayValue: "9" },
            { name: "turnovers", displayValue: "14" }
          ]
        }
      ]
    }
  };
}

function ledgerRows(type, market = "") {
  return Array.from({ length: 12 }, (_, i) => ({
    id: `ledger-${type}-${market}-${i}`,
    sport: "basketball",
    league: "NBA",
    type,
    market: market || undefined,
    player: type === "PROP" ? "Jayson Tatum" : "",
    odds: -120,
    closingOdds: -110,
    modelProb: 0.58,
    status: i % 2 === 0 ? "LOSS" : "WIN",
    stakeUnits: 1
  }));
}

describe("In-Dashboard Institutional Upgrades Hot-Path Suite", () => {
  it("records enriched PIT snapshots and advanced summary metrics", async () => {
    const { DF, PIT, state, sandbox } = loadUpgradeStack();
    assert.ok(PIT);
    const kickoff = Date.now() + 4 * 3600 * 1000;
    const eventObj = {
      id: "evt_nba_001",
      sport: "basketball",
      league: "NBA",
      startTimestamp: kickoff,
      spread: -4.5,
      total: 224.5,
      homeOdds: -185,
      awayOdds: 155,
      allOdds: SIGNAL_PROVIDERS
    };
    const expectedConsensus = sandbox.window.EspnMultiBookAggregator.aggregateMultiBookProviders(SIGNAL_PROVIDERS);
    const snap = await PIT.recordPointInTimeOddsSnapshot(eventObj);
    assert.ok(snap);
    assert.equal(snap.isPreMatch, true);
    assert.equal(snap.spread, -4.5);
    assert.equal(snap.providerCount, expectedConsensus.providerCount);
    assert.equal(snap.dispersionBps, expectedConsensus.dispersionBps);
    assert.ok(snap.dispersionBps > 0, "PIT snapshot must store multi-book dispersion");
    assert.equal(eventObj.oddsConsensus, undefined, "PIT snapshot must resolve consensus without mutating input");

    const summary = mockNbaSummary();
    const features = PIT.extractAdvancedSummaryFeatures(summary, "basketball");
    assert.ok(features);
    assert.equal(features.hasRichBoxscore, true);
    assert.equal(features.espnPreGameHomeWinProb, 0.64);
    assert.ok(features.empiricalPacePossessions > 90 && features.empiricalPacePossessions < 105);

    const traj = await PIT.getEventPitTrajectory("evt_nba_001");
    assert.ok(traj && traj.snapshotCount >= 1);
    const storedFeatures = await DF.recordSummaryMetrics("sum-1", summary, "basketball");
    assert.ok(storedFeatures && storedFeatures.hasRichBoxscore);
    const storedRow = await PIT.getSummaryMetrics("sum-1");
    assert.ok(storedRow && storedRow.features);
    assert.equal(storedRow.features.espnPreGameHomeWinProb, 0.64);

    const stale = { providerCount: 2, dispersionBps: 0 };
    const liveGame = {
      id: "evt_nba_client",
      sport: "basketball",
      startTimestamp: kickoff,
      spread: -4.5,
      total: 224.5,
      homeMl: -150,
      awayMl: 130,
      allOdds: SIGNAL_PROVIDERS,
      oddsConsensus: stale,
      providerCount: 2,
      dispersionBps: 0
    };
    DF.recordClientOddsSnapshots([liveGame], Date.now());
    assert.equal(liveGame.oddsConsensus, stale, "Snapshot path must not mutate caller game consensus");
    assert.ok(state.pregameSnapshots.evt_nba_client);
    const clientTraj = await PIT.getEventPitTrajectory("evt_nba_client");
    assert.ok(clientTraj && clientTraj.closer.providerCount === 3 && clientTraj.closer.dispersionBps > 0);

    const unpriced = {
      id: "evt_nba_unpriced",
      sport: "basketball",
      startTimestamp: kickoff,
      spread: -4.5,
      total: 224.5,
      allOdds: [
        { provider: { name: "BookX" }, spread: -3 },
        { provider: { name: "BookY" }, spread: -2.5 },
        { provider: { name: "BookZ" }, spread: -3.5 }
      ],
      oddsConsensus: stale,
      providerCount: 2,
      dispersionBps: 99
    };
    const unpricedSnap = await PIT.recordPointInTimeOddsSnapshot(unpriced);
    assert.equal(unpricedSnap.providerCount, 3);
    assert.equal(unpricedSnap.dispersionBps, 0, "Unpriceable current odds must invalidate stale consensus dispersion");
  });

  it("routes multi-book consensus and best executable lines through the aggregator", () => {
    const { QE, sandbox } = loadUpgradeStack();
    assert.ok(sandbox.EspnMultiBookAggregator);
    const agg = sandbox.EspnMultiBookAggregator.aggregateMultiBookProviders(SIGNAL_PROVIDERS);
    assert.ok(agg);
    assert.equal(agg.providerCount, 3);
    assert.ok(Math.abs(agg.consensusHomeProb + agg.consensusAwayProb - 1) < 1e-9);
    assert.equal(agg.bestExecutableHomeMl, -142);
    assert.equal(agg.bestHomeBook, "BookB");
    assert.equal(agg.bestExecutableAwayMl, 135);
    assert.equal(agg.bestAwayBook, "BookC");
    assert.ok(agg.dispersionBps > 0);
    const viaBridge = QE.InDashboardUpgrades.getMultiBookConsensus(SIGNAL_PROVIDERS);
    assert.equal(viaBridge.providerCount, 3);
    assert.equal(viaBridge.bestExecutableHomeMl, -142);
  });

  it("uses Ledoit-Wolf empirical correlation in the direct and copula hot paths", () => {
    const { QE, PC } = loadUpgradeStack();
    const pairedLogs = [
      { pts: 28, ast: 9 }, { pts: 32, ast: 11 }, { pts: 21, ast: 5 }, { pts: 35, ast: 12 },
      { pts: 19, ast: 4 }, { pts: 30, ast: 10 }, { pts: 25, ast: 7 }, { pts: 29, ast: 9 }
    ];
    const res = PC.computeEmpiricalPropCorrelation(pairedLogs, "pts", "ast", 0.15, 8);
    assert.equal(res.source, "empirical_ledoit_wolf");
    assert.equal(res.sampleSize, 8);
    assert.ok(Math.abs(res.shrinkageWeight - 0.5) < 1e-9);
    assert.ok(res.empiricalRho > 0.85);
    assert.ok(res.rho > 0.50 && res.rho < 0.85);
    const bridgeRes = QE.InDashboardUpgrades.getEmpiricalPropCorrelation(pairedLogs, "pts", "ast", 0.15, 8);
    assert.ok(Math.abs(bridgeRes.rho - res.rho) < 1e-12);

    for (let i = 1; i <= 8; i++) {
      QE.recordPlayerStatSample({ player: "Player Gamma", team: "LAL", sport: "basketball", league: "NBA", marketKey: "Points", value: 20 + i * 2, sampleKey: `gl${i}` });
      QE.recordPlayerStatSample({ player: "Player Delta", team: "LAL", sport: "basketball", league: "NBA", marketKey: "Assists", value: 4 + i, sampleKey: `gl${i}` });
    }
    const copula = QE.simulateCorrelatedPropsCopula([
      { player: "Player Gamma", team: "LAL", gameId: "gl99", sport: "basketball", market: "Points", line: 24.5, projection: 28, sd: 5, side: "OVER" },
      { player: "Player Delta", team: "LAL", gameId: "gl99", sport: "basketball", market: "Assists", line: 6.5, projection: 9, sd: 2.5, side: "OVER" }
    ], { trials: 400, seedKey: "upgrade-lw-copula" });
    assert.equal(copula.correlationSource, "EMPIRICAL_SHRINKAGE");
    assert.equal(copula.empiricalEstimator, "ledoit_wolf_shrinkage");
    assert.equal(copula.empiricalPairs, 1);
    assert.equal(copula.empiricalCorrelations[0].source, "empirical_ledoit_wolf");
  });

  it("defaults simulation to Halton QMC and exposes deterministic antithetic pairs", () => {
    const { QE, sandbox } = loadUpgradeStack();
    assert.ok(sandbox.HaltonQmcEngine);
    assert.equal(typeof QE.drawHaltonNormalPair, "function");
    const pair = QE.drawHaltonNormalPair(2, 2026, 1);
    assert.ok(Math.abs(pair[0] + pair[1]) < 1e-12);
    assert.ok(pair[0] !== 0);
    assert.deepEqual(QE.drawHaltonNormalPair(2, 2026, 1), pair);
    assert.deepEqual(QE.drawHaltonNormalPair(2, 0, 1), QE.drawHaltonNormalPair(2, 1337, 1));

    const sampler = sandbox.HaltonQmcEngine.createHaltonQmcSampler(2026, 4);
    let sumU = 0;
    for (let i = 0; i < 256; i++) {
      const u = sampler.sampleUniformVector(i);
      assert.equal(u.length, 4);
      sumU += u[0];
      const [pos, neg] = sampler.sampleAntitheticNormalPair(i, 0);
      assert.ok(Math.abs(pos + neg) < 1e-12);
    }
    assert.ok(Math.abs(sumU / 256 - 0.5) < 0.01);

    const base = {
      awayName: "Los Angeles Lakers", homeName: "Boston Celtics", sportCat: "basketball",
      leagueCode: "NBA", projTotal: 224.5, expectedMargin: 4.5, baseSigma: 12.1,
      spreadNum: -4.5, mktTotal: 224.5, trials: 500, seedKey: "upgrade-qmc"
    };
    const qmc = QE.runGameMonteCarloSimulator(base);
    assert.equal(qmc.samplingMethod, "HALTON_QMC");
    assert.deepEqual(QE.runGameMonteCarloSimulator(base), qmc);
    const legacy = QE.runGameMonteCarloSimulator({ ...base, useQmc: false });
    assert.equal(legacy.samplingMethod, "PRNG_ANTITHETIC");
    assert.ok(qmc.mcWinProbHome > 0.5 && qmc.mcWinProbHome < 0.95);
  });

  it("routes live prop pricing through exact discrete PMF and conserves mass", () => {
    const { QE, sandbox } = loadUpgradeStack();
    assert.ok(sandbox.ExactPropPmfEvaluator);
    const poissonRes = sandbox.ExactPropPmfEvaluator.evalExactDiscretePropLine(24, 24, 24, "poisson");
    assert.equal(poissonRes.zeroMonteCarloError, true);
    assert.ok(poissonRes.pPush > 0.07);
    assert.ok(Math.abs(poissonRes.pOverRaw + poissonRes.pUnderRaw + poissonRes.pPush - 1) < 1e-7);
    assert.ok(Math.abs(poissonRes.pOverConditionalNoPush + poissonRes.pUnderConditionalNoPush - 1) < 1e-9);
    const negBinRes = sandbox.ExactPropPmfEvaluator.evalExactDiscretePropLine(24, 36, 24.5, "negbin");
    assert.equal(negBinRes.pPush, 0);
    assert.ok(Math.abs(negBinRes.pOverRaw + negBinRes.pUnderRaw - 1) < 1e-7);

    const threes = QE.computePropOverUnderProb({ line: 2.5, projection: 2.5, sd: Math.sqrt(2.5), market: "Threes", sport: "basketball" });
    assert.equal(threes.exactPmf, true);
    assert.equal(threes.distributionUsed, "Poisson_ExactPMF");
    assert.ok(threes.exactPmfMeta && threes.exactPmfMeta.zeroMonteCarloError === true);
    assert.ok(Math.abs(threes.pOverRaw + threes.pUnderRaw + threes.pPush - 1) < 1e-6);
    const pb = QE.computePropOverUnderProb({ line: 2, projection: 2.1, sd: 0.8, market: "3-PT Made", sport: "basketball", distOverride: "POISSON_BINOMIAL" });
    assert.equal(pb.distributionUsed, "PoissonBinomial_ExactDP");
    assert.ok(pb.pPush > 0);
    assert.ok(pb.exactPmfMeta && pb.exactPmfMeta.distributionUsed === "PoissonBinomial_ExactDP");
    assert.ok(Math.abs(pb.exactPmfMeta.pOverRaw + pb.exactPmfMeta.pUnderRaw + pb.exactPmfMeta.pPush - 1) < 1e-7);
    assert.ok(Math.abs(pb.pOverRaw + pb.pUnderRaw + pb.pPush - 1) < 1e-7);
  });

  it("applies ledger execution feedback to the direct bridge and portfolio Kelly hot path", () => {
    const { QE, LC } = loadUpgradeStack();
    const mockLedger = Array.from({ length: 12 }, () => ({
      sport: "nba", market: "spread", modelProb: 0.57,
      takenImpliedProb: 0.52, closingImpliedProb: 0.51, outcome: 0
    }));
    const fb = LC.computeLedgerExecutionFeedback(mockLedger, 8);
    const adj = fb.getHaircutFor("nba", "spread");
    assert.equal(adj.status, "active_feedback");
    assert.ok(adj.edgeHaircutProb > 0.015);
    assert.ok(adj.kellyMultiplierDampener < 1);
    const bridgeAdj = QE.InDashboardUpgrades.applyLedgerFeedbackHaircut(0.05, 10, "nba", "spread", mockLedger);
    assert.equal(bridgeAdj.feedbackMeta.status, "active_feedback");
    assert.ok(Math.abs(bridgeAdj.netEdge - (0.05 - adj.edgeHaircutProb)) < 1e-9);
    assert.ok(Math.abs(bridgeAdj.netStake - 10 * adj.kellyMultiplierDampener) < 1e-9);

    const bet = { id: "pf-1", gameId: "g-pf", sport: "basketball", type: "MARKET", prob: 0.62, odds: -110, ev: 0.15 };
    const fresh = QE.solvePortfolioKelly([bet], 0.25, 0.25);
    assert.equal(fresh.length, 1);
    assert.ok(fresh[0].portfolioKellyPct > 0);
    const withFeedback = QE.solvePortfolioKelly([bet], 0.25, 0.25, ledgerRows("MARKET"));
    assert.equal(withFeedback.length, 1);
    assert.equal(withFeedback[0].ledgerFeedbackStatus, "active_feedback");
    assert.ok(withFeedback[0].portfolioKellyPct < fresh[0].portfolioKellyPct);
  });
});
