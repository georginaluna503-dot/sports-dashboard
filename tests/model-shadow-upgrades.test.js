"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const MG = require("../model-governance.js");
const SU = require("../stats-utils.js");
const C = require("../calibration.js");
const EHO = require("../espn-historical-odds.js");

const root = path.join(__dirname, "..");

function loadQuantEngine() {
  const state = {
    scores: [], props: [], futures: [], providers: [], betBetterRankings: [], betBetterPredictions: [],
    standings: [], teamHistory: {}, leagueStats: {}, pregameSnapshots: {},
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 250 }
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, Float64Array, Int32Array
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js",
    "betting-math.js", "backtest-report.js", "engine-features.js", "engine-prop-distributions.js",
    "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js",
    "engine-evaluation.js", "quant-engine.js"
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

function sampleRows(n = 120) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const p = 0.35 + 0.3 * ((i * 37) % 100) / 100;
    const y = ((i * 53) % 100) / 100 < p ? 1 : 0;
    const sport = i % 3 === 0 ? "basketball" : (i % 3 === 1 ? "hockey" : "baseball");
    const league = sport === "basketball" ? "NBA" : (sport === "hockey" ? "NHL" : "MLB");
    rows.push({
      id: `m${i}`, sport, league, startTimestamp: 1767225600000 + i * 3600000,
      homeWon: y, modelHomeProb: p + (y ? 0.05 : -0.05), marketHomeProb: p,
      sharpHomeProb: i % 2 === 0 ? p : null,
      neutralSite: i % 10 === 0,
      restEdgeHours: (i % 5) - 2,
      contextSignals: { rest: { homeBackToBack: i % 7 === 0, awayBackToBack: i % 5 === 0 } },
      steamDeltaProb: ((i % 9) - 4) / 100, steamDirection: i % 2 ? "HOME" : "AWAY"
    });
  }
  return rows;
}

test("trailing market phrases including Total are stripped before ESPN athlete lookup", () => {
  assert.equal(EHO.cleanPlayerLookupName("Toumani Camara Total"), "Toumani Camara");
  assert.equal(EHO.cleanPlayerLookupName("Onyeka Okongwu Total"), "Onyeka Okongwu");
  assert.equal(EHO.cleanPlayerLookupName("Peyton Watson Total"), "Peyton Watson");
  assert.equal(EHO.cleanPlayerLookupName("Peyton Watson Total Field"), "Peyton Watson");
  assert.equal(EHO.cleanPlayerLookupName("Toumani Camara Total Rebounds"), "Toumani Camara");
  assert.equal(EHO.cleanPlayerLookupName("Josh Allen Passing Yards"), "Josh Allen");
  assert.equal(EHO.cleanPlayerLookupName("Derrick Henry Rushing Yards"), "Derrick Henry");
  assert.equal(EHO.cleanPlayerLookupName("Tyreek Hill Receiving Yards"), "Tyreek Hill");
  assert.equal(EHO.cleanPlayerLookupName("Jayson Tatum Points"), "Jayson Tatum");
  assert.equal(EHO.cleanPlayerLookupName("Domantas Sabonis Rebounds"), "Domantas Sabonis");
  assert.equal(EHO.cleanPlayerLookupName("Anthony Edwards Assists"), "Anthony Edwards");
  assert.equal(EHO.cleanPlayerLookupName("Stephen Curry Threes"), "Stephen Curry");
  assert.equal(EHO.cleanPlayerLookupName("Connor McDavid Shots"), "Connor McDavid");
  assert.equal(EHO.cleanPlayerLookupName("Nikola Jokic Field Goals"), "Nikola Jokic");
  // A real surname that contains a suffix word must stay intact.
  assert.equal(EHO.cleanPlayerLookupName("Total Player"), "Total Player");
});

test("Common v3 status text comes from one shared shard-completion counter", () => {
  const playerStats = new Map([
    ["a", { espnResolved: true }],
    ["b", { espnResolved: true }],
    ["c", { espnResolved: false }]
  ]);
  // The ESPN hydration pass writes detail once; every view reads the same value.
  const sync = { espnStats: { status: "ok", detail: "24/24" } };
  assert.equal(SU.formatCommonV3Status(sync, playerStats), "24/24");
  // Without a sync detail, the fallback is the same resolved/total shape.
  assert.equal(SU.formatCommonV3Status({}, playerStats), "2/3");
  const srcStatus = fs.readFileSync(path.join(root, "app-ui-status.js"), "utf8");
  const srcMarkets = fs.readFileSync(path.join(root, "app-renderers-markets.js"), "utf8");
  const srcLab = fs.readFileSync(path.join(root, "app-renderers-lab.js"), "utf8");
  for (const src of [srcStatus, srcMarkets, srcLab]) {
    assert.ok(src.includes("formatCommonV3Status"), "view must read the shared Common v3 counter");
  }
});

test("neutralSite removes Glicko HFA in rating seeding and skips getSportHfa in calibration", () => {
  const { QE } = loadQuantEngine();
  const base = {
    id: "n1", sport: "basketball", league: "NBA", home: "BOS", homeFull: "Boston Celtics",
    away: "MIA", awayFull: "Miami Heat", homeScore: 110, awayScore: 100,
    completed: true, status: "Final", startTimestamp: 1767225600000, source: "ESPN"
  };
  QE.seedRatingsFromGames([{ ...base, neutralSite: false }]);
  const hfaLoss = QE.ratingStore.calibration.glicko2.logLossSum;
  QE.seedRatingsFromGames([{ ...base, neutralSite: true }]);
  const neutralLoss = QE.ratingStore.calibration.glicko2.logLossSum;
  assert.ok(neutralLoss > hfaLoss, "neutral Glicko expectation must be 0.5, not boosted by HFA");

  const ratingStore = { calibration: C.createDefaultCalibration() };
  let hfaCalls = 0;
  const deps = (neutralSite) => ({
    ratingStore,
    scores: [{ ...base, neutralSite }],
    isGameConcluded: (g) => Boolean(g.completed),
    normalizeTeamKey: (s) => String(s).toLowerCase().replace(/\s+/g, ""),
    getSportHfa: () => { hfaCalls++; return 60; },
    sportPythExp: { basketball: 13.91 },
    getLeagueScoringBaseline: () => ({ avg: 110, homeAdv: 3 }),
    toPointsShare: (p) => p,
    poissonPMF: () => 0,
    glicko2Step: (p) => p,
    fitCalibrationTemperature: () => ({ temp: 1, bias: 0 }),
    computeReliabilityBins: () => ({ brierCal: 0.2, eceCal: 0.03, bins: [] })
  });
  C.runEspnCalibration(deps(true));
  assert.equal(hfaCalls, 0, "neutral-site calibration must not add home-field advantage");
  C.runEspnCalibration(deps(false));
  assert.ok(hfaCalls > 0, "non-neutral calibration applies HFA normally");
});

test("strict chronological split has no look-ahead in future steam or Platt/expanding CV", () => {
  // Future-quoted steam is ignored even when the row has a large steam delta.
  const futureSteamRows = sampleRows(40).map(r => ({ ...r, steamQuotedTs: r.startTimestamp + 60000 }));
  const validSteamRows = sampleRows(40).map(r => ({ ...r, steamQuotedTs: r.startTimestamp - 60000 }));
  const fFuture = MG.fitResidualModel(MG.normalizeRows(futureSteamRows), { residualFeatureMode: "lean", requireSharpPrior: true });
  const fValid = MG.fitResidualModel(MG.normalizeRows(validSteamRows), { residualFeatureMode: "lean", requireSharpPrior: true });
  assert.ok(Math.abs(fFuture.weights[3]) < 1e-6, "steam quoted after the bet time must have zero weight");
  assert.notEqual(fFuture.weights[3], fValid.weights[3], "valid pregame steam still trains");

  // Expanding-window CV folds only fit on earlier rows.
  const rows = MG.normalizeRows(sampleRows(150));
  const cv = MG.fitPlattExpandingCv(rows, MG.DEFAULT_INCUMBENT, { cvFolds: 3 });
  assert.ok(cv.cv.folds >= 2);
  for (let i = 1; i < cv.cv.foldParams.length; i++) {
    assert.ok(cv.cv.foldParams[i].trainEnd > cv.cv.foldParams[i - 1].trainEnd, "each fold trains on a longer prior prefix");
  }
  // Changing labels on the future holdout cannot change a train-only CV fit.
  const trainOnly = MG.splitChronological(rows, 0.7);
  const mutatedFuture = trainOnly.train.concat(trainOnly.holdout.map(r => ({ ...r, homeWon: 1 - r.homeWon })));
  const cvA = MG.fitPlattExpandingCv(trainOnly.train, MG.DEFAULT_INCUMBENT, { cvFolds: 3 });
  const cvB = MG.fitPlattExpandingCv(mutatedFuture.slice(0, trainOnly.train.length), MG.DEFAULT_INCUMBENT, { cvFolds: 3 });
  assert.equal(cvA.temp, cvB.temp);
  assert.equal(cvA.bias, cvB.bias);
});

test("tail tempering pulls back overconfident upsets and lowers squared error", () => {
  const over = 0.85, y = 0;
  const tempered = MG.applyTailTempering(over, { tailThreshold: 0.75, tailTemp: 1.2 });
  assert.ok(tempered < over && tempered > 0.5, "tail probability is pulled toward 0.5");
  assert.ok((tempered - y) ** 2 < (over - y) ** 2, "squared error on an overconfident upset must decrease");
  const mid = 0.6;
  assert.equal(MG.applyTailTempering(mid, { tailThreshold: 0.75, tailTemp: 1.2 }), mid, "mid probabilities stay untouched");
  const low = MG.applyTailTempering(0.15, { tailThreshold: 0.75, tailTemp: 1.2 });
  assert.ok(low > 0.15, "deep underdog probability is nudged up");
});

test("Power/Shin no-vig Pinnacle close prior matches a known pair", () => {
  const even = MG.pinnacleNoVigHomeProb(-110, -110);
  assert.ok(Math.abs(even.average - 0.5) < 1e-6);
  assert.ok(Math.abs(even.power - 0.5) < 1e-6);
  assert.ok(Math.abs(even.shin - 0.5) < 1e-6);
  const fav = MG.pinnacleNoVigHomeProb(-150, 130);
  assert.ok(fav.average > 0.5 && fav.average < 0.65);
  assert.ok(Math.abs(fav.power - fav.shin) < 0.03, "Power and Shin agree closely on a two-way close");
  // The raw implied probability still has vig; de-vig must remove it.
  assert.ok(fav.home + fav.away > 1.02);
  assert.equal(MG.pinnacleNoVigHomeProb(null, 100), null);
  // A row with Pinnacle close odds derives its sharp prior without an explicit field.
  const [row] = MG.normalizeRows([{ startTimestamp: 1, homeWon: 1, modelHomeProb: 0.6, marketHomeProb: 0.55, pinnacleCloseHomeMl: -150, pinnacleCloseAwayMl: 130 }]);
  assert.ok(row.sharpHomeProb !== null && Math.abs(row.sharpHomeProb - fav.average) < 1e-6);
});

test("shadow challengers include calibrated 5%/10%, tail tempering, CV and Pinnacle residual", () => {
  const rows = sampleRows(200);
  const res = MG.runShadowChallenge(rows);
  const ids = res.candidates.map(c => c.id);
  for (const id of ["calibrated_05", "calibrated_10", "calibrated_15_cv", "tail_temper_15", "residual_retail", "residual_pinnacle", "residual_realworld"]) {
    assert.ok(ids.includes(id), `missing candidate ${id}`);
  }
  const cv = res.candidates.find(c => c.id === "calibrated_15_cv");
  assert.equal(cv.metrics.calibration.type, "fit_cv");
  assert.ok(cv.metrics.calibration.cv && cv.metrics.calibration.cv.folds >= 2);
  const tail = res.candidates.find(c => c.id === "tail_temper_15");
  assert.equal(tail.metrics.calibration.type, "tail-tempering");
  const pin = res.candidates.find(c => c.id === "residual_pinnacle");
  assert.equal(pin.metrics.calibration.residualModel.prior, "pinnacle-close");
  const rw = res.candidates.find(c => c.id === "residual_realworld");
  assert.deepEqual(rw.metrics.calibration.residualModel.featureNames, ["restEdgeNorm", "b2bDiff", "injuryOutDiff", "steamLogitShift"]);
  assert.equal(res.promotion.manualReviewRequired, true, "shadow rows must never auto-promote");
  // Bias audit reports home win, away win, venue and per-sport raw means.
  assert.ok(res.biasAudit && res.biasAudit.overall.n === 200);
  assert.ok(res.biasAudit.byOutcome.homeWin.n > 0 && res.biasAudit.byOutcome.awayWin.n > 0);
  assert.ok(res.biasAudit.byVenue.neutral.n > 0 && res.biasAudit.byVenue.homeAway.n > 0);
  assert.ok(res.biasAudit.bySport.basketball && typeof res.biasAudit.bySport.basketball.overall.mean === "number");
});

test("compareResidualPriors reports all-paired and Pinnacle-paired rows side by side", () => {
  const rows = sampleRows(160);
  const out = MG.compareResidualPriors(rows);
  assert.equal(out.readOnly, true);
  assert.equal(out.autoPromote, false);
  assert.ok(out.allPaired.n === 160);
  assert.ok(out.pinnaclePaired.n === 80, "Pinnacle-paired subset only includes rows with a sharp close prior");
  for (const block of [out.allPaired, out.pinnaclePaired]) {
    assert.ok(Number.isFinite(block.residual.brier));
    assert.ok(Number.isFinite(block.residual.logLoss));
    assert.ok(block.residual.ece !== null);
    assert.ok(Number.isFinite(block.deltaVsMarket.brier));
    assert.ok(Number.isFinite(block.deltaVsMarket.logLoss));
  }
  assert.equal(out.allPaired.residual.calibration.type, "retail-close-residual");
  assert.equal(out.pinnaclePaired.residual.calibration.type, "pinnacle-close-residual");
});
