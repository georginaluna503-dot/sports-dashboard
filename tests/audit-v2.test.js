"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const SU = require("../stats-utils.js");
const BR = require("../backtest-report.js");
const FT = require("../forward-test.js");
const BM = require("../betting-math.js");
const KO = require("../kelly-optimizer.js");
const FD = require("../data-feeds.js");
const QE = require("../quant-engine.js");
const SEED = require("../espn-archive-seed.js");
const { loadAppUi, waitReady, settle } = require("./app-ui-harness");

function loadEngineSandbox(customState = {}) {
  const state = {
    scores: [], props: [], futures: [], providers: [], betBetterRankings: [], betBetterPredictions: [],
    standings: [], teamHistory: {}, leagueStats: {}, pregameSnapshots: {}, marketSteamHistory: {},
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.25, kellyMult: 0.25, minEdge: 2 },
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
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js", "ml-ratings.js",
    "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js",
    "backtest-report.js", "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js",
    "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js", "quant-engine.js",
    "backtest-harness.js"
  ]) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
  const qe = sandbox.window.QuantEngine;
  qe.configure({
    getState: () => state, log: () => {},
    fmtGameDateTime: (ts) => (ts ? new Date(ts).toISOString() : "Date TBD"),
    dedupeGamesList: (list) => list
  });
  return { QE: qe, state, sandbox, BH: sandbox.window.BacktestHarness, CAL: sandbox.window.Calibration };
}

describe("Safer defaults and UI patch", () => {
  it("uses 0.15 model weight and a positive minimum edge across modules and markup", () => {
    assert.equal(BM.blendLogitProbability(0.5, 0.8), BM.blendLogitProbability(0.5, 0.8, 0.15), "blend default must be 0.15");
    const anchored = BM.marketAnchoredBlend(0.5, 0.95, 0.15, 0.03);
    assert.ok(anchored <= 0.53 + 1e-12, "model adjustment must stay within the bounded market-anchored shift");
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    assert.ok(html.includes('id="ux-patch"'), "mobile/a11y style patch required");
    assert.ok(html.includes('id="btnHeaderMenu"') && html.includes('id="headerActions"'), "header menu controls required");
    assert.ok(html.includes('id="lblModelWeight" class="text-sky-400">15%</span>'), "slider label must show 15%");
    assert.ok(html.includes('value="15" class="mt-1 h-1.5 w-36'), "model weight slider default must be 15");
    assert.ok(/<option value="-100" selected>/.test(html), "min edge default must be All Matchups (-100)");
    assert.ok(html.includes('role="tablist"') && html.includes('role="tab" aria-selected="false"'), "tab semantics required");
    assert.ok(html.includes('id="statusBanner" role="region"'), "sync status landmark required");
    assert.ok(html.includes('id="terminalOutput" tabindex="0" role="log"'), "terminal keyboard access required");
    const bundle = fs.readFileSync(path.join(root, "app.bundle.js"), "utf8");
    assert.ok(html.includes("./app.bundle.js?v=") && bundle.includes("/* === app-ui-mobile.js === */") && bundle.includes("/* === app-ui-research.js === */"));
    assert.ok(html.includes("./reports/calibration-report.json") === false && html.includes("calibrationReportBox"));
    assert.ok(html.includes("Separate Backtests") && html.includes("Soccer Three-Way Dixon-Coles RPS") && html.includes("Per-League Reliability Plots"));
  });

  it("hydrates missing weight and min edge to conservative defaults", () => {
    const state = { settings: {}, dataSettings: {} };
    FD.configure({ getState: () => state, getQE: () => ({ clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)) }), syncDataSettingsForm: () => {} });
    FD.hydrateSettingsFromCache({ settings: { bbWeight: "bad", minEdge: null } });
    assert.equal(state.settings.bbWeight, 0.15);
    assert.equal(state.settings.minEdge, -100);
    FD.hydrateSettingsFromCache({ settings: { bbWeight: 0.4, minEdge: 4 } });
    assert.equal(state.settings.bbWeight, 0.15, "stored model weight is capped at the 15% paper limit");
    assert.equal(state.settings.minEdge, 4);
    FD.hydrateSettingsFromCache({ settings: { bbWeight: "", minEdge: "" } });
    assert.equal(state.settings.bbWeight, 0.15, "empty stored weight falls back to 0.15");
    assert.equal(state.settings.minEdge, -100, "empty stored min edge falls back to All Matchups (-100)");
  });
});

describe("Honest sample gates and calibration", () => {
  it("gates on statistical power for a realistic ROI edge", () => {
    const small = SU.powerGate({ n: 100, sd: 1.0, targetEffect: 0.02 });
    assert.equal(small.passed, false);
    assert.ok(small.requiredN > 1000, `100 bets cannot detect 2% ROI at 80% power (need ${small.requiredN})`);
    assert.match(small.text, /UNDERPOWERED/);
    const large = SU.powerGate({ n: small.requiredN, sd: 1.0, targetEffect: 0.02 });
    assert.equal(large.passed, true);
    const back = loadEngineSandbox();
    const games = Array.from({ length: 12 }, (_, i) => ({
      id: `pg-${i}`, sport: "basketball", league: "NBA", home: "BOS", away: "LAL",
      homeTeam: "BOS", awayTeam: "LAL", homeScore: 100 + i, awayScore: 95 + (i % 3),
      openHomeOdds: -110, openAwayOdds: -110, closeHomeOdds: -125, closeAwayOdds: 105,
      dateMs: 1700000000000 + i * 86400000, startTimestamp: 1700000000000 + i * 86400000,
      completed: true, status: "Final"
    }));
    const res = back.BH.runMatchupBacktest(games, { evThreshold: -1 });
    assert.equal(res.sampleGate.minBets, 100);
    assert.equal(res.sampleGate.minGames, 200);
    assert.equal(res.sampleGate.passed, false, "small sample must not pass the default gate");
    assert.ok(res.sampleGate.powerGate && res.sampleGate.powerGate.passed === false);
    assert.ok(res.warnings.some(w => /underpowered/i.test(w)));
  });

  it("removes post-hoc power from calibration diagnostics", () => {
    const back = loadEngineSandbox();
    const diag = back.CAL.computeCalibrationGateDiagnostics([0.25, 0.24, 0.22, 0.2, 0.18, 0.21], [0.2, 0.2, 0.19, 0.18, 0.17, 0.19], { alpha: 0.05 });
    assert.equal(diag.estimatedPowerAtObservedDiff, undefined, "post-hoc power must be deleted, not reported");
    assert.ok(Number.isFinite(diag.minDetectableBrierDiff80Power), "prospective MDE stays available");
    assert.ok(!("estimatedPowerAtObservedDiff" in diag));
  });
});

describe("Separate backtests, league fitting, soccer RPS and reliability", () => {
  it("reports model-only and market-informed scores with paired confidence intervals", () => {
    const rows = Array.from({ length: 80 }, (_, i) => {
      const outcome = i % 2;
      const market = 0.5 + (outcome ? 0.05 : -0.05);
      return { league: i % 2 ? "NBA" : "NFL", sport: i % 2 ? "basketball" : "football", ts: i, outcome, modelProb: 0.5 + (outcome ? 0.1 : -0.1), marketProb: market };
    });
    const res = BR.evaluateSeparateBacktests(rows, { weight: 0.25 });
    assert.equal(res.pairedN, 80);
    assert.equal(res.modelOnly.inputs, "no-market-input");
    assert.ok(res.modelOnly.brier < res.marketOnly.brier, "model that predicts outcomes better must score lower Brier");
    assert.ok(res.modelOnlyVsMarket.brierImprovement.low > 0, "paired Brier CI must show positive improvement");
    assert.ok(Array.isArray(res.modelOnlyVsMarket.brierImprovement.ci95) && res.modelOnlyVsMarket.brierImprovement.ci95.length === 2);
    assert.ok(res.informedVsMarket.logLossImprovement && res.informedVsMarket.logLossImprovement.n === 80);
    assert.equal(res.blendWeight, 0.25);
    assert.ok(res.powerGate && res.powerGate.text);
    assert.ok(res.decomposition && res.decomposition.modelOnly && res.decomposition.marketOnly);
    assert.equal(res.decomposition.modelOnly.n, 80);
    assert.ok(Number.isFinite(res.decomposition.modelOnly.reliability));
    assert.ok(Number.isFinite(res.decomposition.modelOnly.resolution));
    assert.ok(Number.isFinite(res.decomposition.modelOnly.uncertainty));
    assert.ok(Number.isFinite(res.decomposition.modelOnly.check));
  });

  it("fits per-league weights on train log loss and scores the fixed weight once on untouched holdout", () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({
      league: "EPL", sport: "soccer", ts: i, outcome: i % 2,
      modelProb: i % 2 ? 0.75 : 0.25, marketProb: 0.52
    }));
    const fit = BR.fitLeagueBlendWeights(rows, {});
    assert.equal(fit.appliedAutomatically, false);
    assert.equal(fit.defaultWeight, 0.15);
    assert.equal(fit.method, "chronological-70-30-train-fit-holdout-eval");
    assert.equal(fit.minHoldout, 30);
    const lg = fit.byLeague.EPL;
    assert.equal(lg.reliable, true);
    assert.equal(lg.trainSamples, 70);
    assert.equal(lg.holdoutSamples, 30);
    assert.equal(lg.fittedOn, "train-only-log-loss");
    assert.ok(lg.fittedWeight !== null && lg.recommendedWeight > 0, "a model with real edge should earn positive weight");
    const trainBest = Number(Object.entries(lg.gridTrainLosses).sort((a, b) => a[1] - b[1])[0][0]);
    assert.equal(lg.fittedWeight, trainBest, "weight must be the train-loss minimiser");
    assert.equal(lg.holdoutLogLoss, lg.gridHoldoutLosses[String(lg.fittedWeight)], "holdout log loss is evaluated once for the fixed train weight");
    assert.equal(lg.trainLogLoss, lg.gridTrainLosses[String(lg.fittedWeight)]);
    assert.ok(lg.holdoutLogLoss < lg.marketOnlyHoldoutLogLoss);
    const small = BR.fitLeagueBlendWeights(rows.slice(0, 60), {});
    assert.equal(small.byLeague.EPL.reliable, false, "18 holdout games are below the 30-game holdout floor");
    assert.equal(small.byLeague.EPL.fittedWeight, null);
  });

  it("scores soccer three-way Dixon-Coles predictions with RPS on real seed games", () => {
    const soccer = SEED.records.filter(r => r.sport === "soccer").map(r => {
      const [awayTeam, homeTeam] = String(r.matchup).split(" @ ");
      return { league: r.league, sport: "soccer", startTimestamp: r.startTimestamp, homeTeam, awayTeam, homeScore: r.homeScore, awayScore: r.awayScore };
    });
    const res = BR.runSoccerThreeWayBacktest(soccer, {});
    assert.ok(res.games > 50, `expected broad walk-forward soccer coverage, got ${res.games}`);
    assert.ok(res.meanRps > 0 && res.meanRps < 1);
    assert.ok(res.baselineMeanRps > 0 && Number.isFinite(res.rpsSkillVsBaseline));
    assert.ok(res.meanRpsCi95[0] > 0 && res.meanRpsCi95[1] < 1);
    assert.ok(Array.isArray(res.byLeague) && res.byLeague.length >= 3);
    assert.ok(res.sampleGate && res.sampleGate.passed === false, "79 soccer games are still underpowered for 1pp RPS");
  });

  it("produces per-league reliability curves and only labels OK when count floor and power gate pass", () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ league: "NBA", sport: "basketball", pred: i % 2 ? 0.65 : 0.35, outcome: i % 2 }));
    rows.push({ league: "UECL", sport: "soccer", pred: 0.6, outcome: 1 }, { league: "UECL", sport: "soccer", pred: 0.6, outcome: 0 });
    const rel = BR.perLeagueReliability(rows, { minGames: 5 });
    const nba = rel.leagues.find(l => l.league === "NBA");
    const uecl = rel.leagues.find(l => l.league === "UECL");
    assert.equal(nba.label, "THIN", "12 games cannot pass 80% power for a 1pp Brier effect");
    assert.equal(nba.powerGate.passed, false);
    assert.equal(uecl.label, "THIN");
    assert.equal(uecl.reliable, false);
    assert.equal(rel.minGames, 5, "explicit minGames option is respected");
    assert.equal(BR.perLeagueReliability(rows).minGames, 30, "default count floor is 30 games, not 5");
    assert.match(rel.labelRule, /power/i);
    const bin = nba.bins.find(b => b.n > 0);
    assert.ok(bin.ciLow <= bin.observed && bin.observed <= bin.ciHigh);
    assert.ok(bin.ciHigh <= 1);
    const poweredRows = Array.from({ length: 40 }, (_, i) => ({ league: "EPL", sport: "soccer", pred: i % 2 ? 0.7 : 0.3, outcome: i % 2 }));
    const powered = BR.perLeagueReliability(poweredRows, { minGames: 30, targetBrierEffect: 0.5 });
    assert.equal(powered.leagues[0].powerGate.passed, true);
    assert.equal(powered.leagues[0].label, "OK");
  });
});

describe("Real risk sizing and bankroll Monte Carlo", () => {
  it("shrinks probability toward the market by uncertainty before Kelly", () => {
    const high = BM.quantKellySizing(0.75, -110, 0.12, 0.25, 0.5);
    const low = BM.quantKellySizing(0.75, -110, 0.03, 0.25, 0.5);
    assert.ok(high.pSizing < 0.75 && high.pSizing > 0.5, "prob must shrink toward the lower market price");
    assert.ok(high.shrinkWeight > 0);
    assert.ok(low.pSizing > high.pSizing, "lower uncertainty must shrink less");
    assert.ok(high.kellyPct >= 0 && high.kellyPct < low.kellyPct);
    assert.equal("tailLossEstimate" in high, false, "stale duplicate tail-loss field is removed; stake is the worst case");
    assert.equal(high.marketProb, 0.5, "explicit market probability must be used");
    const defaultMult = BM.quantKellySizing(0.75, -110, 0.12);
    const explicitMult = BM.quantKellySizing(0.75, -110, 0.12, 0.25);
    assert.equal(defaultMult.kellyPct, explicitMult.kellyPct, "default Kelly multiplier must be 0.25");
    const biased = BM.quantKellySizing(0.75, -110, 0.12, 0.25, 0.52);
    assert.ok(biased.pSizing < BM.shrinkProbabilityTowardMarket(0.75, 0.75, 0.12).pShrunk);
  });

  it("reports deterministic bankroll Monte Carlo drawdown", () => {
    const bets = Array.from({ length: 40 }, (_, i) => ({ prob: i % 3 ? 0.56 : 0.48, americanOdds: -110, kellyPct: 2 }));
    const a = KO.simulateBankrollMonteCarlo(bets, { trials: 600, seed: 42 });
    const b = KO.simulateBankrollMonteCarlo(bets, { trials: 600, seed: 42 });
    assert.deepEqual(a, b, "seeded Monte Carlo must be reproducible");
    assert.equal(a.method, "bankroll-monte-carlo");
    assert.equal(a.bets, 40);
    assert.ok(a.medianMaxDrawdownPct >= 0 && a.medianMaxDrawdownPct <= 100);
    assert.ok(a.p95MaxDrawdownPct >= a.medianMaxDrawdownPct);
    assert.ok(a.ruinProbability >= 0 && a.ruinProbability <= 1);
    assert.ok(a.p5EndingBankroll <= a.medianEndingBankroll && a.medianEndingBankroll <= a.p95EndingBankroll);
    const empty = KO.simulateBankrollMonteCarlo([], {});
    assert.equal(empty.available, false);
    assert.equal(empty.bets, 0);
  });
});

describe("Frozen pregame forward test", () => {
  const now = 1800000000000;
  function candidate(over = {}) {
    return {
      eventId: "fwd-1", league: "NBA", sport: "basketball", matchup: "LAL @ BOS", side: "HOME",
      modelProbability: 0.62, marketProbability: 0.55, kickoffAt: now + 3600000, predictionAt: now,
      quoteBook: "ESPN BET", homeOdds: -150, awayOdds: 130, sourceQuoteAt: now - 1000, source: "ESPN public feed",
      ...over
    };
  }

  it("freezes parameters, refuses post-kickoff and duplicate entries, and verifies the hash chain", () => {
    const params = FT.freezeParams({ bbWeight: 0.25, minEdge: 2, kellyMult: 0.25, engineVersion: "1.7.0-quant" });
    const log = FT.createLog({ params, now });
    assert.equal(log.schema, "sports-forward-freeze-v1");
    assert.equal(log.paramsHash, FT.hashParams(params));
    const bad = FT.createFreeze(candidate({ kickoffAt: now - 1 }), { now, params });
    assert.equal(bad.ok, false);
    const added = FT.appendCandidates(log, [candidate(), candidate()], { now });
    assert.equal(added.added, 1, "duplicate game decision must be skipped");
    assert.equal(added.skipped.length, 1);
    assert.equal(FT.verifyLog(log).valid, true);
    assert.equal(log.records[0].quote.providerTimestamp, now - 1000);
    const mismatch = FT.appendCandidates(log, [candidate({ eventId: "fwd-2" })], { now, params: { bbWeight: 0.65 } });
    assert.equal(mismatch.added, 0);
    assert.equal(mismatch.skipped[0].reason, "frozen-params-mismatch");
    const tampered = JSON.parse(JSON.stringify(log));
    tampered.records[0].modelProbability = 0.9;
    const v = FT.verifyLog(tampered);
    assert.equal(v.valid, false);
    assert.ok(v.errors.some(e => /hash/i.test(e)));
  });

  it("evaluates settled games and builds an audit bundle", () => {
    const params = FT.freezeParams({ bbWeight: 0.25, minEdge: 2, kellyMult: 0.25, engineVersion: "1.7.0-quant" });
    const log = FT.createLog({ params, now });
    FT.appendCandidates(log, [
      candidate({ eventId: "g1", modelProbability: 0.7, marketProbability: 0.6 }),
      candidate({ eventId: "g2", modelProbability: 0.4, marketProbability: 0.5 })
    ], { now });
    const games = [
      { id: "g1", completed: true, homeScore: 105, awayScore: 99, endTimestamp: now + 7200000 },
      { id: "g2", completed: true, homeScore: 90, awayScore: 100, endTimestamp: now + 7200000 }
    ];
    const ev = FT.evaluateLog(log, games);
    assert.equal(ev.settled, 2);
    assert.equal(ev.homeWins, 1);
    assert.ok(ev.modelBrier < ev.marketBrier);
    assert.ok(ev.pairedBrierImprovement && typeof ev.pairedBrierImprovement.mean === "number");
    assert.equal(ev.verification.valid, true);
    const bundle = FT.buildAuditBundle(log, games, { engineVersion: "1.7.0-quant" }, { forwardSummary: ev });
    assert.ok(bundle && bundle.schema, "bundle must follow the research-audit schema");
    assert.ok(bundle.hashChain && bundle.hashChain.headHash, "bundle must include a hash chain");
    assert.equal(bundle.records.length, 2);
    assert.equal(bundle.records[0].outcome, 1);
    assert.equal(bundle.records[1].outcome, 0);
    assert.equal(bundle.evidence.unsettledSkipped, 0);
    const moreLog = FT.createLog({ params, now });
    FT.appendCandidates(moreLog, [
      candidate({ eventId: "g1" }), candidate({ eventId: "pending-1" }), candidate({ eventId: "pending-2" })
    ], { now });
    const partial = FT.buildAuditBundle(moreLog, games, {}, {}, { now: now + 7200000 });
    assert.equal(partial.records.length, 1, "unsettled log entries must be skipped, not scored as losses");
    assert.equal(partial.evidence.unsettledSkipped, 2);
    assert.equal(partial.evaluation.accepted, 1);
    const noneLog = FT.createLog({ params, now });
    FT.appendCandidates(noneLog, [candidate({ eventId: "pending-3" })], { now });
    assert.throws(() => FT.buildAuditBundle(noneLog, games, {}, {}, { now }), /No settled forward predictions/);
  });

  it("builds candidates only for future binary pregame rows", () => {
    const rows = [
      { id: "ok", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", startTimestamp: now + 3600000, mlHomeProb: 0.6, nvHome: 0.55, effHomeMl: -150, effAwayMl: 130, sourceQuoteAt: now - 1000 },
      { id: "past", sport: "basketball", league: "NBA", away: "A", home: "B", startTimestamp: now - 1, mlHomeProb: 0.6, nvHome: 0.55 },
      { id: "soc", sport: "soccer", league: "EPL", away: "A", home: "B", startTimestamp: now + 3600000, mlHomeProb: 0.6, nvHome: 0.55 },
      { id: "post", sport: "basketball", league: "NBA", away: "A", home: "B", startTimestamp: now + 3600000, statusState: "post", mlHomeProb: 0.6, nvHome: 0.55 },
      { id: "tba", sport: "basketball", league: "NBA", away: "O. TBA", home: "O. TBA", startTimestamp: now + 3600000, mlHomeProb: 0.5, nvHome: 0.5, effHomeMl: -110, effAwayMl: -110 },
      { id: "noquote", sport: "football", league: "NFL", away: "SF", home: "LAC", startTimestamp: now + 3600000, mlHomeProb: 0.42, nvHome: 0.38, effHomeMl: 150, effAwayMl: -170, sourceQuoteAt: null }
    ];
    const c = FT.candidatesFromEvaluated(rows, now);
    assert.equal(c.length, 2);
    assert.equal(c[0].eventId, "ok");
    assert.equal(c[0].predictionAt, now);
    assert.equal(c[0].sourceQuoteAt, now - 1000);
    assert.equal(c[1].eventId, "noquote");
    assert.equal(c[1].sourceQuoteAt, null, "unverified scoreboard quote must not claim a provider timestamp");
    assert.match(c[1].source, /observed at capture/);
    const unverifiedFreeze = FT.createFreeze(c[1], { now });
    assert.equal(unverifiedFreeze.ok, true);
    assert.equal(unverifiedFreeze.record.quote.providerTimestamp, null);
    assert.equal(unverifiedFreeze.record.quote.providerTimeVerified, false);
    const unverifiedLog = FT.createLog({ params: FT.freezeParams({}), now });
    FT.appendCandidates(unverifiedLog, [c[1]], { now });
    const uGames = [{ id: "noquote", completed: true, homeScore: 27, awayScore: 20, endTimestamp: now + 7200000 }];
    const uBundle = FT.buildAuditBundle(unverifiedLog, uGames, {}, {}, { now: now + 7200000 });
    assert.equal(uBundle.evaluation.accepted, 0, "unverified provider time must fail the audit evaluator");
    assert.ok(uBundle.evaluation.rejected.some(r => (r.reasons || []).includes("unknown-or-invalid-provider-time")));
  });
});

describe("Richer inputs: xG and basketball play-by-play", () => {
  it("extracts real soccer expected goals and basketball play-by-play pace", () => {
    const soccer = {
      header: { competitions: [{ competitors: [
        { homeAway: "home", team: { id: "1" }, score: "2" }, { homeAway: "away", team: { id: "2" }, score: "1" }
      ] }] },
      boxscore: { teams: [
        { team: { id: "1" }, statistics: [{ name: "expectedGoals", displayValue: "2.15" }, { name: "totalShots", displayValue: "14" }, { name: "shotsOnTarget", displayValue: "6" }, { name: "wonCorners", displayValue: "5" }] },
        { team: { id: "2" }, statistics: [{ name: "expectedGoals", displayValue: "0.84" }, { name: "totalShots", displayValue: "8" }, { name: "shotsOnTarget", displayValue: "3" }, { name: "wonCorners", displayValue: "2" }] }
      ] }
    };
    const fx = FD.extractAdvancedSummaryFeatures(soccer, "soccer");
    assert.equal(fx.homeExpectedGoals, 2.15);
    assert.equal(fx.awayExpectedGoals, 0.84);
    assert.equal(fx.xgSource, "ESPN boxscore");
    assert.ok(fx.homeShotQualityXgProxy > 0, "proxy stays separate from real xG");

    const bball = {
      header: { competitions: [{ competitors: [
        { homeAway: "home", team: { id: "10" }, score: "110" }, { homeAway: "away", team: { id: "20" }, score: "104" }
      ] }] },
      boxscore: { teams: [] },
      plays: [
        { team: { id: "10" }, scoringPlay: true }, { team: { id: "10" }, scoringPlay: false },
        { team: { id: "20" }, scoringPlay: true }, { team: { id: "20" }, scoringPlay: false },
        { team: { id: "10" }, scoringPlay: true }, { team: { id: "20" }, scoringPlay: false }
      ]
    };
    const fb = FD.extractAdvancedSummaryFeatures(bball, "basketball");
    assert.ok(fb.basketballPlayByPlay, "play-by-play summary must be extracted");
    assert.equal(fb.basketballPlayByPlay.plays, 6);
    assert.equal(fb.basketballPlayByPlay.transitionChanges, 3);
    assert.ok(fb.basketballPlayByPlay.pacePossessions > 0);
    assert.equal(fb.basketballPlayByPlay.pppHome, Number((110 / fb.basketballPlayByPlay.possessionsHome).toFixed(3)));
    assert.equal(fb.empiricalPacePossessions, fb.basketballPlayByPlay.pacePossessions);
  });

  it("uses only prior completed-game rolling rich inputs, never the target game's own summary", () => {
    const eng = loadEngineSandbox();
    eng.QE.resetEngine();
    eng.state.scores = [];
    const T0 = 1900000000000;
    const soccerArgs = {
      awayName: "Arsenal", homeName: "Chelsea", sportCat: "soccer", leagueCode: "EPL", baseProbHome: 0.45,
      gameObj: { id: "s-xg", startTimestamp: T0 + 86400000, advancedSummary: { homeExpectedGoals: 9, awayExpectedGoals: 9, xgSource: "same-game leak" } }
    };
    const noHistory = eng.QE.runEnsembleSimulationForMatchup(soccerArgs);
    assert.equal(noHistory.richInputsUsed.soccerExpectedGoals, false, "target game's own advancedSummary must be ignored");
    eng.state.scores = [
      { id: "prior-1", sport: "soccer", league: "EPL", completed: true, home: "Chelsea", away: "Spurs", startTimestamp: T0, advancedSummary: { homeExpectedGoals: 2.1, awayExpectedGoals: 0.7, xgSource: "ESPN boxscore" } },
      { id: "prior-2", sport: "soccer", league: "EPL", completed: true, home: "Everton", away: "Arsenal", startTimestamp: T0, advancedSummary: { homeExpectedGoals: 1.0, awayExpectedGoals: 1.8, xgSource: "ESPN boxscore" } },
      { id: "future-leak", sport: "soccer", league: "EPL", completed: true, home: "Chelsea", away: "Arsenal", startTimestamp: T0 + 2 * 86400000, advancedSummary: { homeExpectedGoals: 4.0, awayExpectedGoals: 4.0, xgSource: "future leak" } }
    ];
    const soccerSim = eng.QE.runEnsembleSimulationForMatchup(soccerArgs);
    assert.equal(soccerSim.richInputsUsed.soccerExpectedGoals, true);
    assert.equal(soccerSim.richInputsUsed.pregameOnly, true);
    assert.equal(soccerSim.richInputsUsed.source, "soccer-pregame-rolling-xg");
    assert.match(soccerSim.richInputsUsed.xgSource, /prior-game/);
    assert.equal(soccerSim.richInputsUsed.gamesUsed.home, 1, "later completed games must not leak into pregame inputs");
    assert.equal(soccerSim.richInputsUsed.gamesUsed.away, 1, "later completed games must not leak into pregame inputs");
    assert.ok(Number.isFinite(soccerSim.modelOnlyProbHome));
    assert.ok(Number.isFinite(soccerSim.posteriorSd) && soccerSim.posteriorSd >= 0.02 && soccerSim.posteriorSd <= 0.20);

    eng.state.scores = [
      { id: "bp-1", sport: "basketball", league: "NBA", completed: true, home: "Celtics", away: "Knicks", startTimestamp: T0, advancedSummary: { basketballPlayByPlay: { pacePossessions: 116 }, empiricalPacePossessions: 116 } },
      { id: "bp-2", sport: "basketball", league: "NBA", completed: true, home: "Heat", away: "Lakers", startTimestamp: T0, advancedSummary: { basketballPlayByPlay: { pacePossessions: 108 }, empiricalPacePossessions: 108 } }
    ];
    const bballSim = eng.QE.runEnsembleSimulationForMatchup({
      awayName: "Lakers", homeName: "Celtics", sportCat: "basketball", leagueCode: "NBA", baseProbHome: 0.55, spreadNum: -4.5,
      gameObj: { id: "b-pbp", startTimestamp: T0 + 86400000, advancedSummary: { basketballPlayByPlay: { pacePossessions: 60 }, empiricalPacePossessions: 60 } }
    });
    assert.equal(bballSim.richInputsUsed.basketballPlayByPlay, true);
    assert.equal(bballSim.richInputsUsed.pregameOnly, true);
    assert.equal(bballSim.richInputsUsed.source, "basketball-pregame-rolling-pace");
    assert.equal(bballSim.richInputsUsed.gamesUsed.home, 1);
    assert.equal(bballSim.richInputsUsed.gamesUsed.away, 1);
    assert.ok(Number.isFinite(bballSim.modelOnlyProbHome));
  });
});

describe("Committed calibration report", () => {
  it("has a date, schema, guards and honest baseline metrics", () => {
    const report = JSON.parse(fs.readFileSync(path.join(root, "reports", "calibration-report.json"), "utf8"));
    assert.equal(report.schema, "sports-calibration-report-v1");
    assert.match(report.generatedAt, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(report.defaults.modelWeight, 0.15);
    assert.ok(report.defaults.minEdgePct > 0);
    assert.ok(report.defaults.minBets >= 100);
    assert.ok(report.dataset.pairedGames >= 100);
    assert.ok(report.soccerThreeWayRps.games >= 50);
    assert.ok(report.separateBacktests.modelOnly && report.separateBacktests.marketInformed && report.separateBacktests.marketOnly);
    assert.ok(report.separateBacktests.modelOnlyVsMarket.brierImprovement.ci95.length === 2);
    assert.ok(report.guards && report.guards.brierTolerance > 0 && report.guards.rpsTolerance > 0);
    assert.ok(report.bankrollMonteCarlo && report.bankrollMonteCarlo.bets > 0);
    assert.ok(Array.isArray(report.leagueReliability.leagues) && report.leagueReliability.leagues.length > 0);
    assert.ok(report.sampleGate && report.sampleGate.passed === false, "the seed sample is honestly marked underpowered for ROI");
  });
});

describe("Dashboard research UI and forward log capture", () => {
  it("renders the committed report, separate backtests, soccer RPS, reliability and forward section", async () => {
    const report = JSON.parse(fs.readFileSync(path.join(root, "reports", "calibration-report.json"), "utf8"));
    const app = loadAppUi({
      fetch: async (url) => {
        const u = String(url);
        if (u.includes("calibration-report.json")) {
          return { ok: true, status: 200, headers: { get: () => null }, json: async () => report, text: async () => JSON.stringify(report) };
        }
        return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}), text: async () => "" };
      }
    });
    assert.equal(await waitReady(app), true);
    await settle(30);
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    assert.ok(app.fetchCalls.some(c => /reports\/calibration-report\.json/.test(c.url)), "page must fetch the committed report JSON");
    assert.match(app.getEl("calibrationReportBox").innerHTML, /Report date/);
    assert.match(app.getEl("calibrationReportBox").innerHTML, /Separate backtests/);
    assert.match(app.getEl("calibrationReportBox").innerHTML, /Soccer three-way/);
    assert.match(app.getEl("separateBacktestBox").innerHTML, /Model only \(no market\)/, "committed report fills separate-backtest panel on load");
    assert.match(app.getEl("soccerBacktestBox").innerHTML, /Mean RPS/);
    assert.match(app.getEl("leagueReliabilityBox").innerHTML, /<svg/);

    state.activeTab = "lab";
    sandbox.renderAll();
    assert.match(app.getEl("separateBacktestBox").innerHTML, /Model only \(no market\)/, "Lab re-render without a fresh backtest must not wipe the committed report panels");
    assert.match(app.getEl("leagueReliabilityBox").innerHTML, /<svg/);
    sandbox.AppUiResearch.paintBacktestExtras({
      separateBacktests: { pairedN: 0, modelOnly: { n: 0 }, marketInformed: { n: 0 }, marketOnly: { n: 0 } },
      soccerBacktest: { games: 3, meanRps: 0.3 },
      leagueReliability: { leagues: [] }
    });
    assert.match(app.getEl("separateBacktestBox").innerHTML, new RegExp(report.baseline.modelOnlyBrier.toFixed(4)), "an empty live auto-backtest must keep the committed report panels");
    assert.match(app.getEl("leagueReliabilityBox").innerHTML, /<svg/);

    sandbox.AppUiResearch.paintBacktestExtras({
      separateBacktests: report.separateBacktests,
      leagueWeightFit: report.leagueWeightFit,
      soccerBacktest: report.soccerThreeWayRps,
      leagueReliability: report.leagueReliability
    });
    assert.match(app.getEl("separateBacktestBox").innerHTML, /Model only \(no market\)/);
    assert.match(app.getEl("separateBacktestBox").innerHTML, /Closing line baseline/);
    assert.match(app.getEl("soccerBacktestBox").innerHTML, /Mean RPS/);
    assert.match(app.getEl("leagueReliabilityBox").innerHTML, /<svg/);
    assert.match(app.getEl("leagueReliabilityBox").innerHTML, /Wilson intervals/);

    sandbox.AppUiIntel.setSection("forward");
    assert.equal(state.activeTab, "intel");
    assert.equal(state.intelSection, "forward");
    assert.equal(app.getEl("intelSectionForward").classList.contains("hidden"), false);
    assert.match(fs.readFileSync(path.join(root, "app-renderers-intel.js"), "utf8"), /SECTION_KEYS = \[[^\]]*"forward"/, "forward must be a toggleable intel section in the renderer");
    sandbox.renderAll();
    assert.match(app.getEl("intelForwardBox").innerHTML, /Forward Test/);

    const now = Date.now();
    state._lastEvaluatedMarkets = [{
      id: "fwd-ui-1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
      startTimestamp: now + 3600000, statusState: "pre", completed: false,
      mlHomeProb: 0.62, nvHome: 0.55, effHomeMl: -150, effAwayMl: 130, sourceQuoteAt: now - 2000, bookName: "ESPN BET"
    }];
    const added = sandbox.AppUiResearch.capture(now);
    assert.equal(added, 1, "pregame capture must append one frozen prediction");
    assert.equal(state.forwardLog.records.length, 1);
    assert.equal(sandbox.ForwardTest.verifyLog(state.forwardLog).valid, true);
    assert.ok(app.storage.getItem("sa_forward_predictions_v1").includes("fwd-ui-1"), "forward log must persist locally");
    const frozen = state.forwardLog.paramsFrozen;
    assert.ok(Number.isFinite(frozen.calibrationTemp) && Number.isFinite(frozen.calibrationBias), "freeze must record active calibration temp and bias");
    assert.match(frozen.engineFingerprint || "", /^[0-9a-f]{64}$/, "freeze must record a SHA-256 engine code fingerprint");
    assert.equal(sandbox.AppUiResearch.capture(now), 0, "same game must not append twice");
    assert.equal(state.forwardLog.records.length, 1);
    assert.equal((state.terminalLogs || []).some(l => /duplicate-game-decision/.test(String(l && l.message || ""))), false, "routine refresh must not warn about already-frozen games");

    const kickoff = state.forwardLog.records[0].kickoffAt;
    state.scores = [{ id: "fwd-ui-1", completed: true, statusState: "post", homeScore: 110, awayScore: 101, endTimestamp: kickoff + 7200000 }];
    sandbox.AppUiResearch.renderForwardBox();
    assert.match(app.getEl("intelForwardBox").innerHTML, /Settled \/ pending/);
    assert.match(app.getEl("intelForwardBox").innerHTML, /1 \/ 0/);
    assert.match(app.getEl("intelForwardBox").innerHTML, /CHAIN VALID/);

    const oldParamsHash = state.forwardLog.paramsHash;
    state.settings.bbWeight = 0.65;
    state._lastEvaluatedMarkets.push({
      id: "fwd-ui-2", sport: "basketball", league: "NBA", away: "DEN", home: "MIA",
      startTimestamp: now + 7200000, statusState: "pre", completed: false,
      mlHomeProb: 0.58, nvHome: 0.52, effHomeMl: -130, effAwayMl: 110, sourceQuoteAt: now - 1000, bookName: "ESPN BET"
    });
    assert.equal(sandbox.AppUiResearch.capture(now), 1, "changed parameters must keep the frozen log and append the new pick");
    assert.equal(state.forwardLog.records.length, 2);
    assert.ok(state.forwardLog.records.some(r => r.eventId === "fwd-ui-1"), "settled-game candidate must stay in the frozen log");
    assert.ok(state.forwardLog.records.some(r => r.eventId === "fwd-ui-2"));
    assert.equal(state.forwardLog.paramsHash, oldParamsHash, "frozen build/params hash must not change mid-run");
    const archivedRaw = app.storage.getItem(`sa_forward_predictions_v1_archive_${now}`);
    assert.ok(!archivedRaw, "a build/parameter change must not auto-archive the frozen log");
  });

  it("renders bankroll Monte Carlo in the Ledger risk view", async () => {
    const app = loadAppUi();
    assert.equal(await waitReady(app), true);
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    state.activeTab = "ledger";
    state.betLedger = [
      { id: "b1", status: "WIN", sport: "basketball", league: "NBA", type: "MARKET", market: "Moneyline", sportsbook: "ESPN BET", matchup: "LAL @ BOS", selection: "BOS", odds: -110, modelProb: 0.6, stakeUnits: 1, pnlUnits: 0.91 },
      { id: "b2", status: "LOSS", sport: "basketball", league: "NBA", type: "MARKET", market: "Moneyline", sportsbook: "ESPN BET", matchup: "DEN @ MIA", selection: "MIA", odds: -110, modelProb: 0.55, stakeUnits: 1, pnlUnits: -1 }
    ];
    sandbox.renderAll();
    await settle(10);
    assert.match(app.getEl("ledgerMonteCarloSummary").textContent, /Bankroll Monte Carlo/);
    assert.match(app.getEl("ledgerMonteCarloSummary").textContent, /max drawdown/);
    assert.match(app.getEl("riskViewSampleGate").textContent, /\/100/);
  });
});

it("computeSharpHealth counts only fresh upstream quote timestamps", () => {
  const now = 1797504000000;
  const stale = SU.computeSharpHealth({ nowMs: now, events: [{ latest: { capturedAt: now - 1000, sourceQuoteAt: now - 600000 } }] });
  assert.equal(stale.freshCount, 0, "worker capture time must not make a stale upstream quote fresh");
  assert.equal(stale.status, "warn");
  const missing = SU.computeSharpHealth({ nowMs: now, events: [{ capturedAt: now - 1000, latest: { capturedAt: now - 1000 } }] });
  assert.equal(missing.freshCount, 0, "missing sourceQuoteAt must not look fresh");
  const fresh = SU.computeSharpHealth({ nowMs: now, events: [{ latest: { capturedAt: now - 600000, sourceQuoteAt: now - 30000 } }] });
  assert.equal(fresh.freshCount, 1);
  assert.equal(fresh.status, "ok");
  const serverCount = SU.computeSharpHealth({ nowMs: now, freshCount: 3, events: [{ latest: { capturedAt: now - 1000, sourceQuoteAt: now - 600000 } }] });
  assert.equal(serverCount.freshCount, 3, "server freshCount must be used when supplied");
  assert.equal(serverCount.status, "ok");
});
