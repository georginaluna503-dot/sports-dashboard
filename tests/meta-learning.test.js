"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ML = require("../ml-ratings.js");
const CAL = require("../calibration.js");
const PC = require("../prop-calibration.js");

function loadQuantEngine(scores = []) {
  const root = path.join(__dirname, "..");
  const state = {
    scores, props: [], futures: [], providers: [], betBetterRankings: [], betBetterPredictions: [],
    standings: [], teamHistory: {}, leagueStats: {}, pregameSnapshots: {}, betLedger: [],
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 150 }
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js",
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

describe("Out-of-sample meta-learning", () => {
  it("fits regularized ensemble weights that favor the informative component", () => {
    const samples = Array.from({ length: 90 }, (_, i) => {
      const y = i % 2;
      return { components: [y ? 0.82 : 0.18, 0.5, 0.52], actual: y, weight: 1 };
    });
    for (const lossMode of ["logloss", "brier", "blend"]) {
      const fit = ML.fitEnsembleWeights(samples, { prior: [1 / 3, 1 / 3, 1 / 3], lossMode, iterations: 250 });
      assert.equal(fit.weights.length, 3);
      assert.ok(Math.abs(fit.weights.reduce((a, b) => a + b, 0) - 1) < 1e-6);
      assert.ok(fit.weights.every(w => w >= 0));
      assert.ok(fit.weights[0] > 0.6, `${lossMode} must put most weight on the informative component, got ${fit.weights}`);
      assert.ok(fit.weights[0] > fit.weights[1] && fit.weights[0] > fit.weights[2]);
    }
    const fallback = ML.fitEnsembleWeights(samples.slice(0, 3), { prior: [0.45, 0.45, 0.10] });
    assert.deepEqual(fallback.weights, [0.45, 0.45, 0.10]);
  });

  it("splits 60/40 chronologically and computes positive market skill", () => {
    const samples = Array.from({ length: 100 }, (_, i) => {
      const y = i % 3 === 0 ? 0 : 1;
      return {
        components: [y ? 0.8 : 0.2, 0.55, 0.5],
        actual: y,
        weight: 1,
        marketProb: y ? 0.68 : 0.32
      };
    });
    const meta = ML.fitMetaModel(samples, { prior: [0.45, 0.45, 0.10], minSamples: 30, minFit: 20, minHoldout: 10 });
    assert.equal(meta.passed, true);
    assert.equal(meta.evaluationScope, "out-of-sample-chronological-holdout");
    assert.equal(meta.fitCount, 60);
    assert.equal(meta.holdoutCount, 40);
    assert.equal(meta.splitRatio, 0.6);
    assert.ok(meta.weights[0] > 0.6);
    assert.ok(meta.marketSkill && meta.marketSkill.sampleCount === 40);
    assert.ok(meta.marketSkill.skillScore > 0, "accurate model must beat a noisy market");
    assert.ok(meta.marketSkill.rolling.length > 0 && meta.marketSkill.recentSkillScore > 0);
    assert.ok(Number.isFinite(meta.marketWeight) && meta.marketWeight >= 0 && meta.marketWeight <= 1);
    assert.equal(meta.marketShrinkWeight, 0);
    assert.ok(Number.isFinite(meta.temp) && meta.temp > 0 && Number.isFinite(meta.bias));
  });

  it("shrinks toward the market when the model underperforms the de-vigged line", () => {
    const samples = Array.from({ length: 100 }, (_, i) => {
      const y = i % 4 === 0 ? 1 : 0;
      return {
        components: [0.5 + (i % 5) * 0.001, 0.5, 0.5],
        actual: y,
        weight: 1,
        marketProb: y ? 0.85 : 0.15
      };
    });
    const meta = ML.fitMetaModel(samples, { prior: [0.45, 0.45, 0.10], minSamples: 30, minFit: 20, minHoldout: 10 });
    assert.equal(meta.passed, true);
    assert.ok(meta.marketSkill && meta.marketSkill.skillScore < 0, "uninformative model must lose to the market");
    assert.ok(meta.marketShrinkWeight >= 0.15, `underperforming sport must shrink toward market, got ${meta.marketShrinkWeight}`);
    assert.ok(meta.marketShrinkWeight <= 0.75);
  });

  it("keeps in-sample scope below the fit/holdout gates", () => {
    const samples = Array.from({ length: 30 }, (_, i) => ({
      components: [i % 2 ? 0.6 : 0.4, 0.5, 0.5], actual: i % 2, weight: 1, marketProb: 0.5
    }));
    const meta = ML.fitMetaModel(samples, { prior: [0.45, 0.45, 0.10], minSamples: 30, minFit: 20, minHoldout: 10 });
    assert.equal(meta.passed, false);
    assert.equal(meta.evaluationScope, "in-sample-not-held-out");
    assert.equal(meta.fitCount, 30);
    assert.equal(meta.holdoutCount, 0);
    assert.equal(meta.marketShrinkWeight, 0);
  });

  it("activates fitted weights and market shrink only from gate-passed records", () => {
    const cal = CAL.createDefaultCalibration();
    assert.deepEqual(CAL.getActiveEnsembleWeights(cal, "basketball").weights, [0.45, 0.45, 0.10]);
    assert.equal(CAL.getMarketShrinkWeight(cal, "basketball"), 0);
    cal.probCal = CAL.createProbCalRecord({
      evaluationScope: CAL.EVALUATION_SCOPES.OUT_OF_SAMPLE,
      sampleGate: { passed: true }, sampleCount: 80,
      ensembleWeights: [0.62, 0.28, 0.10], marketShrinkWeight: 0.22, mcBlendWeight: 0.4
    });
    const active = CAL.getActiveEnsembleWeights(cal, "basketball");
    assert.equal(active.applied, true);
    assert.deepEqual(active.weights, [0.62, 0.28, 0.10]);
    assert.equal(active.mcBlendWeight, 0.4);
    assert.equal(CAL.getMarketShrinkWeight(cal, "basketball"), 0.22);
    cal.bySport.basketball = { sampleCount: 60, evaluationScope: CAL.EVALUATION_SCOPES.IN_SAMPLE, sampleGate: { passed: false }, ensembleWeights: [0.1, 0.1, 0.8], marketShrinkWeight: 0.6 };
    assert.deepEqual(CAL.getActiveEnsembleWeights(cal, "basketball").weights, [0.62, 0.28, 0.10], "inactive sport record must not override the active global record");
  });

  it("writes 60/40 meta weights, market skill, and shrink into runEspnCalibration", () => {
    const now = Date.now();
    const teams = ["ARS", "CHE", "MCI", "LIV", "TOT", "MUN"];
    const scores = Array.from({ length: 60 }, (_, i) => {
      const home = teams[i % teams.length], away = teams[(i + 1 + (i % 3)) % teams.length];
      const hWin = i % 3 !== 0;
      return {
        id: `meta_${i}`, sport: "soccer", league: "EPL", home, away, homeFull: home, awayFull: away,
        homeScore: hWin ? 2 : 0, awayScore: hWin ? 0 : 1,
        openHomeOdds: hWin ? -130 : 160, openAwayOdds: hWin ? 160 : -130,
        status: "Final", completed: true, source: "ESPN",
        startTimestamp: now - 86400000 * (60 - i)
      };
    });
    const { QE } = loadQuantEngine(scores);
    const cal = QE.runEspnCalibration({ log: false });
    assert.equal(cal.evaluationScope, CAL.EVALUATION_SCOPES.OUT_OF_SAMPLE);
    assert.equal(cal.fitCount, 36);
    assert.equal(cal.holdoutCount, 24);
    assert.equal(cal.ensembleWeights.length, 3);
    assert.ok(Math.abs(cal.ensembleWeights.reduce((a, b) => a + b, 0) - 1) < 1e-5);
    assert.ok(cal.marketSkill && Number.isFinite(cal.marketSkill.skillScore));
    assert.ok(Number.isFinite(cal.marketShrinkWeight) && cal.marketShrinkWeight >= 0 && cal.marketShrinkWeight <= 0.75);
    assert.equal(cal.metaModel.splitRatio, 0.6);
    const active = QE.getActiveEnsembleWeights("soccer");
    assert.equal(active.applied, true);
    assert.deepEqual(active.weights, cal.ensembleWeights);
    assert.equal(QE.getMarketShrinkWeight("soccer"), cal.marketShrinkWeight);
    const soccer = QE.ratingStore.calibration.bySport.soccer;
    assert.ok(soccer && soccer.ensembleWeights && soccer.ensembleWeights.length === 3);
    assert.ok(soccer.marketSkill);
  });

  it("writes team market keyedVals so cross-market empirical correlation has real series", () => {
    const scores = Array.from({ length: 8 }, (_, i) => {
      const home = "BOS", away = "LAL";
      const spread = -(i + 1);
      const total = 210 + (i + 1) * 4;
      return {
        id: `mk_${i}`, sport: "basketball", league: "NBA", home, away, homeFull: home, awayFull: away,
        homeScore: 110 + (i % 3), awayScore: 100 + (i % 2), status: "Final", completed: true, source: "ESPN",
        startTimestamp: 1700000000000 + i * 86400000, homeSpread: spread, overUnder: total,
        allOdds: [{ providerName: "Book", homeSpread: spread, overUnder: total }]
      };
    });
    const { QE } = loadQuantEngine(scores);
    QE.buildTeamAndPropFeatureStore(scores, [], []);
    const bos = [...QE.ratingStore.teamStats.entries()].find(([k]) => k.endsWith("|bos"));
    assert.ok(bos, "BOS teamStats entry must exist");
    const kv = bos[1].keyedVals;
    assert.ok(kv && kv.spread && kv.total && kv.team_total, "team keyedVals must contain spread, total, and team_total");
    assert.ok(Object.keys(kv.spread).length >= 4);
    const PC = require("../prop-correlations.js");
    const res = PC.estimateCrossMarketCorrelation(
      { sport: "basketball", team: "BOS", market: "Spread" },
      { sport: "basketball", team: "BOS", market: "Total" },
      { ratingStore: QE.ratingStore, structuralPrior: 0, minSharedGames: 4, shrinkageK: 0 }
    );
    assert.equal(res.empirical, true, "cross-market correlation must use stored team keyedVals");
    assert.ok(res.nShared >= 4);
    assert.ok(res.rho < -0.5, `expected negative spread/total correlation, got ${res.rho}`);
  });

  it("routes async engine tasks through QuantWorker when present", async () => {
    const { QE, sandbox } = loadQuantEngine();
    const calls = [];
    sandbox.window.QuantWorker = {
      dixonColes: async (p) => { calls.push(["dixon", p.sportCat]); return { viaWorker: "dixon" }; },
      copula: async (p) => { calls.push(["copula", p.legs.length]); return { viaWorker: "copula" }; },
      portfolioKelly: async (p) => { calls.push(["portfolio", p.bets.length]); return [{ viaWorker: "portfolio" }]; },
      walkForwardBacktest: async (p) => { calls.push(["backtest", p.games.length, p.hostState.scores.length]); return { viaWorker: "backtest" }; }
    };
    assert.deepEqual(await QE.fitDixonColesForSportAsync("soccer", [], {}), { viaWorker: "dixon" });
    assert.deepEqual(await QE.simulateCorrelatedPropsCopulaAsync([{}, {}], { trials: 100 }), { viaWorker: "copula" });
    assert.deepEqual(await QE.solvePortfolioKellyAsync([{}], 0.25, 0.2), [{ viaWorker: "portfolio" }]);
    assert.deepEqual(await QE.runWalkForwardBacktestAsync([{ id: "g1" }, { id: "g2" }], 3), { viaWorker: "backtest" });
    assert.equal(calls.length, 4);
    assert.deepEqual(calls[3], ["backtest", 2, 0]);
  });

  it("exposes parameter-risk metadata from prop calibration", () => {
    const store = { calibration: { propCal: null, propBySport: {} } };
    assert.equal(PC.getPropCalibrationUncertainty(store, "basketball").applied, false);
    store.calibration.propCal = {
      sampleCount: 80, holdoutCount: 32, eceCal: 0.04,
      evaluationScope: "out-of-sample-per-player-chronological-holdout",
      sampleGate: { passed: true }
    };
    const unc = PC.getPropCalibrationUncertainty(store, "basketball");
    assert.equal(unc.applied, true);
    assert.equal(unc.sampleSize, 32);
    assert.equal(unc.calibrationError, 0.04);
  });

  it("applies sport-specific prop calibration without an active global prop record", () => {
    const store = { calibration: {
      propCal: { sampleCount: 12, temp: 1.0, bias: 0, evaluationScope: "in-sample-not-held-out", sampleGate: { passed: false } },
      propBySport: {
        basketball: {
          sampleCount: 44, holdoutCount: 16, temp: 1.5, bias: 0.2, eceCal: 0.03,
          evaluationScope: "out-of-sample-per-player-chronological-holdout", sampleGate: { passed: true }
        }
      }
    } };
    const expected = 1 / (1 + Math.exp(-(1.5 * Math.log(0.6 / 0.4) + 0.2)));
    assert.ok(Math.abs(PC.calibratePropProbability(0.6, "basketball", store) - expected) < 1e-12);
    assert.equal(PC.calibratePropProbability(0.6, "hockey", store), 0.6, "other sports must stay neutral when only the global record is inactive");
    const unc = PC.getPropCalibrationUncertainty(store, "basketball");
    assert.equal(unc.applied, true);
    assert.equal(unc.sport, "basketball");
    assert.equal(unc.sampleSize, 16);
    // Sport record fails its gate -> inactive global is still not applied.
    store.calibration.propBySport.basketball.sampleGate.passed = false;
    assert.equal(PC.calibratePropProbability(0.6, "basketball", store), 0.6);
  });
});
