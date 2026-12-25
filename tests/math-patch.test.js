"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");

function loadEngine(customState = {}) {
  const state = {
    scores: [], props: [], futures: [], providers: [], betBetterRankings: [], betBetterPredictions: [],
    standings: [], teamHistory: {}, leagueStats: {}, pregameSnapshots: {}, marketSteamHistory: {},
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
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js",
    "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js",
    "market-integrity.js", "engine-evaluation.js", "quant-engine.js"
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
  return { QE, state };
}

describe("Math and simulator patch regressions", () => {
  it("does not treat missing BetBetter prop fields as zero", () => {
    const { QE } = loadEngine();
    const [row] = QE.buildEvaluatedProps([{
      id: "bb-null-fields", player: "Null Player", team: "BOS", sport: "basketball", league: "NBA",
      market: "Points", line: 24.5, overOdds: -110, underOdds: -110,
      sportsbook: "BetBetter", source: "BetBetter", importedBb: true, quoteTs: Date.now(),
      bbProjection: null, bbHitRate: null, bbWinProb: null, bbFairOdds: null
    }]);
    assert.equal(row.missingModelData, false, "a two-sided market line must use the MARKET_PRIOR fallback");
    assert.equal(row.marketPrior, true);
    assert.equal(row.modelSource, "MARKET_PRIOR");
    assert.equal(row.baselineSource, "MARKET_PRIOR");
    assert.notEqual(row.playRec, "MISSING MODEL DATA");
    assert.ok(Number.isFinite(row.chosenProb) && row.chosenProb > 0 && row.chosenProb < 1);
    assert.ok(Number.isFinite(row.evPct));
    assert.equal(row.propKelly, 0);
    assert.ok(Number.isFinite(row.projection) && row.projection > 20, `Projection must fall back to the market prior, got ${row.projection}`);
    assert.notEqual(row.signal, "STRONG UNDER");
  });

  it("marks line-prior projections as non-model projections when only BetBetter win probability exists", () => {
    const { QE } = loadEngine();
    const base = {
      sport: "basketball", league: "NBA", team: "BOS", market: "Points", line: 24.5,
      overOdds: -110, underOdds: -110, sportsbook: "BetBetter", source: "BetBetter",
      importedBb: true, quoteTs: Date.now(), bbWinProb: 0.55, bbProjection: null
    };
    const [priorOnly] = QE.buildEvaluatedProps([{ ...base, id: "bb-prior-only", player: "Prior Only" }]);
    assert.equal(priorOnly.hasModelProjection, false);
    assert.equal(priorOnly.seasonAvg, null, "Line fallback must not appear as a season average");
    const [withProj] = QE.buildEvaluatedProps([{ ...base, id: "bb-with-proj", player: "With Projection", bbProjection: 27.2 }]);
    assert.equal(withProj.hasModelProjection, true);
    assert.equal(withProj.seasonAvg, 27.2);
  });

  it("keeps null probabilities null in betting helpers", () => {
    const BM = require(path.join(root, "betting-math.js"));
    assert.ok(Math.abs(BM.blendLogitProbability(0.6, null, 0.25) - 0.6) < 1e-12);
    assert.ok(Math.abs(BM.blendLogitProbability(null, 0.6, 0.25) - 0.6) < 1e-12);
    assert.equal(BM.blendLogitProbability(null, undefined, 0.25), null);
    assert.equal(BM.expectedValue(null, -110), null);
    assert.equal(BM.expectedValue("", -110), null);
    assert.equal(BM.kellyFraction(null, -110, 0.25), 0);
    const sizing = BM.quantKellySizing(null, -110, 0.12, 0.25, 0.5);
    assert.equal(sizing.kellyPct, 0);
    assert.equal(sizing.pSizing, null);
  });

  it("keeps missing standings and score fields null, not zero", () => {
    const { QE, state } = loadEngine();
    state.standings = [{
      sport: "basketball", team: "BOS", teamFull: "Boston Celtics", wins: 20, losses: 10, ties: 0,
      winPct: null, homeWinPct: null, awayWinPct: null, lastTenWinPct: null
    }];
    QE.buildTeamAndPropFeatureStore([], [], state.standings);
    const rec = QE.ratingStore.standingsMap.get("basketball|bostonceltics");
    assert.ok(rec, "Expected a standings record");
    assert.equal(rec.winPct, 0.5);
    assert.equal(rec.homeWinPct, null);
    assert.equal(rec.awayWinPct, null);
    assert.equal(rec.lastTenWinPct, null);

    state.scores = [{
      id: "null-score", sport: "basketball", league: "NBA", home: "BOS", away: "LAL",
      completed: true, homeScore: null, awayScore: null, startTimestamp: Date.now() - 86400000
    }];
    QE.buildTeamAndPropFeatureStore(state.scores, [], []);
    assert.equal(QE.getTeamFeature("basketball", "BOS", "NBA").games, 0, "Null scores must not be accepted as 0-0");
  });

  it("does not apply a cold-weather adjustment when temperature is missing", () => {
    const { QE } = loadEngine();
    const sit = QE.computeSituationalModifiers({
      sport: "football", home: "BOS", away: "LAL",
      weather: { tempF: null, windMph: null, isIndoor: false }
    }, "football");
    assert.equal(sit.totalMult, 1);
    assert.equal(sit.flags.some(f => /Cold/.test(f)), false);
  });

  it("does not inject a 0.53 base prior into secondary sport models when ML odds are missing", () => {
    const { QE } = loadEngine();
    const [row] = QE.evaluateAllMatchups([{
      id: "mma-no-odds", sport: "mma", league: "UFC",
      away: "Fighter A", awayFull: "Fighter A", home: "Fighter B", homeFull: "Fighter B",
      startTimestamp: Date.now() + 3600000, status: "Scheduled", completed: false
    }]);
    assert.equal(row.hasMlLine, false);
    assert.ok(Math.abs(row.mlHomeProb - 0.5) < 0.01, `Symmetric no-odds MMA model should stay near 0.5, got ${row.mlHomeProb}`);
    assert.ok(Math.abs(row.mlHomeProb - row.sim.modelOnlyProbHome) < 1e-9);
  });

  it("keeps explicit null mktTotal out of footballsim total pricing", () => {
    const SIM = require(path.join(root, "sim-models.js"));
    const sim = SIM.simulateFootballSim({
      featH: { atk: 1, def: 1 }, featA: { atk: 1, def: 1 }, eloH: 1500, eloA: 1500,
      mktTotal: null, rho: -0.1, trials: 200, seedKey: "null-total"
    });
    assert.equal(sim.overProb, null);
    assert.equal(sim.pushProb, null);
    const priced = SIM.simulateFootballSim({
      featH: { atk: 1, def: 1 }, featA: { atk: 1, def: 1 }, eloH: 1500, eloA: 1500,
      mktTotal: 2.65, rho: -0.1, trials: 200, seedKey: "priced-total"
    });
    assert.ok(Number.isFinite(priced.overProb) && priced.overProb > 0.1 && priced.overProb < 0.9);
  });

  it("only uses recentVals correlation fallback for the same player", () => {
    const PC = require(path.join(root, "prop-calibration.js"));
    const playerStats = new Map([
      ["basketball|playerone", { stats: { Points: { recentVals: [30, 25, 28, 31, 27, 29] } } }],
      ["basketball|playertwo", { stats: { Rebounds: { recentVals: [8, 5, 8, 10, 7, 12] } } }]
    ]);
    const deps = {
      ratingStore: { playerStats },
      canonicalPlayerKey: (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""),
      normalizePlayerStatKey: (m) => m,
      structuralPrior: 0, minSharedGames: 5, shrinkageK: 10
    };
    const different = PC.estimateEmpiricalLegCorrelation(
      { player: "Player One", market: "Points", sport: "basketball" },
      { player: "Player Two", market: "Rebounds", sport: "basketball" },
      deps
    );
    assert.equal(different.empirical, false);
    assert.equal(different.source, "prior_fallback");
    const same = PC.estimateEmpiricalLegCorrelation(
      { player: "Player One", market: "Points", sport: "basketball" },
      { player: "Player One", market: "Rebounds", sport: "basketball" },
      { ...deps, ratingStore: { playerStats: new Map([["basketball|playerone", { stats: {
        Points: { recentVals: [30, 25, 28, 31, 27, 29] },
        Rebounds: { recentVals: [8, 5, 8, 10, 7, 12] }
      } }]]) } }
    );
    assert.equal(same.empirical, true);
    assert.equal(same.source, "recentVals");
  });

  it("reports prop calibration total, fit, and held-out counts honestly", () => {
    const { QE } = loadEngine();
    for (let i = 1; i <= 8; i++) {
      QE.recordPlayerStatSample({
        player: "Solo Scorer", team: "BOS", sport: "basketball", league: "NBA",
        marketKey: "Points", value: 18 + (i % 4) * 3, sampleKey: `solo-${i}`
      });
    }
    const unfitted = QE.runEspnPropCalibration({ log: false });
    assert.ok(unfitted.sampleCount < 30);
    assert.equal(unfitted.sampleGate.heldOut, 0);
    assert.equal(unfitted.sampleGate.totalCount, unfitted.sampleCount);
    for (let p = 1; p <= 9; p++) {
      for (let g = 1; g <= 10; g++) {
        QE.recordPlayerStatSample({
          player: `Prop Player ${p}`, team: "BOS", sport: "basketball", league: "NBA",
          marketKey: "Points", value: 15 + ((g + p) % 6) * 2.5, sampleKey: `pp-${p}-${g}`
        });
      }
    }
    const fitted = QE.runEspnPropCalibration({ log: false });
    assert.equal(fitted.sampleGate.passed, true);
    assert.equal(fitted.sampleGate.heldOut, fitted.holdoutCount);
    assert.equal(fitted.sampleGate.holdoutEvaluated, fitted.holdoutCount);
    assert.equal(fitted.sampleGate.totalCount, fitted.sampleCount);
    assert.equal(fitted.sampleGate.fitCount, fitted.fitCount);
    assert.equal(fitted.fitCount + fitted.holdoutCount, fitted.sampleCount);
    assert.ok(fitted.holdoutCount >= 10 && fitted.holdoutCount < fitted.sampleCount, "Held-out count must be smaller than total");
    assert.ok(fitted.sourceLabel.includes(`${fitted.holdoutCount} eval`), `Label must show held-out count: ${fitted.sourceLabel}`);
    assert.ok(fitted.sourceLabel.includes(`${fitted.sampleCount} total`), `Label must show total count: ${fitted.sourceLabel}`);
  });

  it("weights observed consensus by latency haircut as well as leadership", () => {
    const MI = require(path.join(root, "market-integrity.js"));
    const now = 1800000000000;
    const fresh = { bookId: "fresh", marketKey: "m", sourceQuoteAt: now - 1000, odds: [-110, -110] };
    const slow = { bookId: "slow", marketKey: "m", sourceQuoteAt: now - 30000, odds: [-140, 110] };
    const equal = MI.observedConsensus([{ ...fresh }, { ...slow }], { now, maxSkewMs: 120000 });
    const weighted = MI.observedConsensus([
      { ...fresh, receivedAt: now - 1000 },
      { ...slow, receivedAt: now - 1000 }
    ], { now, maxSkewMs: 120000 });
    assert.ok(equal && weighted);
    assert.ok(weighted.consensusProbs[0] < equal.consensusProbs[0], "Slow book must receive less weight than a fresh book");
    assert.ok(weighted.effectiveLatencyHaircut < equal.effectiveLatencyHaircut);
  });
});
