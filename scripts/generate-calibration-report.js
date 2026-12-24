#!/usr/bin/env node
"use strict";
/* Generates the committed, reproducible calibration report from the bundled
 * real ESPN archive seed. Same seed + same code => same JSON metrics.
 * Usage: node scripts/generate-calibration-report.js [--out reports/calibration-report.json] */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");

function loadModules() {
  const files = [
    "kelly-optimizer.js", "import-export.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js",
    "betting-math.js", "backtest-report.js", "engine-features.js", "engine-prop-distributions.js",
    "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js",
    "quant-engine.js", "backtest-harness.js", "research-audit.js", "forward-test.js"
  ];
  for (const f of files) require(path.join(ROOT, f));
  return {
    SU: require(path.join(ROOT, "stats-utils.js")),
    BR: require(path.join(ROOT, "backtest-report.js")),
    BH: require(path.join(ROOT, "backtest-harness.js")),
    KO: require(path.join(ROOT, "kelly-optimizer.js")),
    FT: require(path.join(ROOT, "forward-test.js"))
  };
}

function parseMatchup(matchup) {
  const parts = String(matchup || "").split(" @ ");
  return { awayTeam: (parts[0] || "").trim(), homeTeam: (parts[1] || "").trim() };
}

function seededGames(seed) {
  const records = Array.isArray(seed && seed.records) ? seed.records : [];
  return records.map((r) => {
    const teams = parseMatchup(r.matchup);
    return {
      id: r.eventId || r.archiveId,
      sport: r.sport,
      league: r.league,
      homeTeam: teams.homeTeam,
      awayTeam: teams.awayTeam,
      homeScore: r.homeScore,
      awayScore: r.awayScore,
      dateMs: r.startTimestamp,
      startTimestamp: r.startTimestamp,
      openHomeOdds: r.open ? r.open.homeMl : null,
      openAwayOdds: r.open ? r.open.awayMl : null,
      closeHomeOdds: r.close ? r.close.homeMl : null,
      closeAwayOdds: r.close ? r.close.awayMl : null,
      spreadNum: r.open && Number.isFinite(Number(r.open.spread)) ? Number(r.open.spread) : (r.primary && Number.isFinite(Number(r.primary.spread)) ? Number(r.primary.spread) : null),
      openTotal: r.open ? r.open.total : null,
      margin: Number.isFinite(Number(r.homeScore)) && Number.isFinite(Number(r.awayScore)) ? Number(r.homeScore) - Number(r.awayScore) : null
    };
  }).filter(g => Number.isFinite(g.dateMs) && Number.isFinite(g.homeScore) && Number.isFinite(g.awayScore));
}

function roundOrNull(v, d = 6) {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(d));
}

function buildReport() {
  const { SU, BR, BH, KO, FT } = loadModules();
  const seed = require(path.join(ROOT, "espn-archive-seed.js"));
  const sourceRecs = Array.isArray(seed && seed.records) ? seed.records : [];
  const games = seededGames(seed);
  const binaryGames = games.filter(g => g.sport !== "soccer");
  const soccerGames = games.filter(g => g.sport === "soccer");

  const matchup = BH.runMatchupBacktest(binaryGames, {});
  const sep = matchup.separateBacktests;
  const soccer = BR.runSoccerThreeWayBacktest(soccerGames, {});
  const bankroll = KO.simulateBankrollMonteCarlo(matchup.mcBets || [], { trials: 5000, seed: 20261216 });
  if (bankroll && typeof bankroll === "object") delete bankroll.mcBets;

  const informedBrier = sep && sep.informedVsMarket && sep.informedVsMarket.brierImprovement;
  const clvEvidence = {
    n: Number.isFinite(Number(matchup.clvGames)) ? Number(matchup.clvGames) : 0,
    mean: Number.isFinite(Number(matchup.avgClv)) ? Number(matchup.avgClv) : null,
    ciLow: Array.isArray(matchup.clvCi95) && Number.isFinite(Number(matchup.clvCi95[0])) ? Number(matchup.clvCi95[0]) : null,
    ciHigh: Array.isArray(matchup.clvCi95) && Number.isFinite(Number(matchup.clvCi95[1])) ? Number(matchup.clvCi95[1]) : null,
    source: matchup.clvSource || null
  };
  const evidence = FT.classifyEvidence({
    pairedGames: sep && Number.isFinite(Number(sep.pairedN)) ? Number(sep.pairedN) : 0,
    brierImprovement: informedBrier || {},
    clv: { n: clvEvidence.n, low: clvEvidence.ciLow, high: clvEvidence.ciHigh, mean: clvEvidence.mean },
    minGames: 500
  });
  const baseline = {
    modelInformedBrier: sep && sep.marketInformed ? sep.marketInformed.brier : null,
    modelInformedLogLoss: sep && sep.marketInformed ? sep.marketInformed.logLoss : null,
    modelInformedEce: sep && sep.marketInformed ? sep.marketInformed.ece : null,
    modelOnlyBrier: sep && sep.modelOnly ? sep.modelOnly.brier : null,
    modelOnlyLogLoss: sep && sep.modelOnly ? sep.modelOnly.logLoss : null,
    marketOnlyBrier: sep && sep.marketOnly ? sep.marketOnly.brier : null,
    marketOnlyLogLoss: sep && sep.marketOnly ? sep.marketOnly.logLoss : null,
    soccerMeanRps: soccer.meanRps,
    soccerBaselineRps: soccer.baselineMeanRps,
    soccerRpsSkill: soccer.rpsSkillVsBaseline
  };

  return {
    schema: "sports-calibration-report-v1",
    generatedAt: "2026-12-21",
    generatedBy: "scripts/generate-calibration-report.js",
    evidencePreregistration: "reports/evidence-preregistration.json",
    sources: {
      seed: "espn-archive-seed.js",
      seedExportedAt: seed && seed.exportedAt ? seed.exportedAt : null,
      provenance: "Real completed ESPN games with open/close Core v2 odds; no synthetic odds.",
      seedRecords: sourceRecs.length
    },
    defaults: { modelWeight: BR.DEFAULT_MODEL_WEIGHT, minEdgePct: BR.DEFAULT_MIN_EDGE_PCT, minBets: 100, minGames: 500 },
    dataset: {
      games: games.length,
      binaryGames: binaryGames.length,
      pairedGames: sep ? sep.pairedN : 0,
      soccerGames: soccerGames.length,
      soccerScoredGames: soccer.games,
      leagues: Array.from(new Set(games.map(g => g.league))).sort()
    },
    evidence,
    clvEvidence,
    separateBacktests: sep,
    leagueWeightFit: matchup.leagueWeightFit,
    leagueReliability: matchup.leagueReliability,
    soccerThreeWayRps: soccer,
    bankrollMonteCarlo: bankroll,
    sampleGate: matchup.sampleGate,
    baseline,
    guards: {
      schema: "sports-calibration-guards-v1",
      brierTolerance: 0.005,
      logLossTolerance: 0.005,
      eceTolerance: 0.01,
      rpsTolerance: 0.005,
      minPairedGames: 50,
      minSoccerScoredGames: 30,
      note: "CI fails when a fresh run scores worse than the committed baseline by more than these absolute tolerances."
    },
    notes: [
      `Model-only backtests never see odds. Market-informed blends the model-only probability with closing no-vig odds at weight ${BR.DEFAULT_MODEL_WEIGHT}.`,
      "Positive paired improvement = market loss minus model loss; 95% CIs are paired t intervals.",
      "Evidence is NO PROVEN EDGE unless at least 500 paired games exist, the paired Brier improvement 95% CI is entirely above zero, and the CLV 95% CI is entirely above zero.",
      "The evaluation protocol is frozen in reports/evidence-preregistration.json. Do not tune a model on evaluation games.",
      "Soccer three-way RPS uses walk-forward Dixon-Coles probabilities; lower RPS is better.",
      "ROI sample gate requires 200 games, 100 bets, and 80% power for a 2% ROI edge; Brier and CLV are the headline evidence."
    ]
  };
}

function main() {
  const outIdx = process.argv.indexOf("--out");
  const out = outIdx >= 0 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]) : path.join(ROOT, "reports", "calibration-report.json");
  const report = buildReport();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(report, null, 2) + "\n", "utf8");
  console.log(`Wrote ${path.relative(ROOT, out)} (binary paired=${report.dataset.pairedGames}, soccer RPS n=${report.soccerThreeWayRps.games}, model-informed Brier=${report.baseline.modelInformedBrier}, logLoss=${report.baseline.modelInformedLogLoss}).`);
}

module.exports = { buildReport, seededGames, loadModules };

if (require.main === module) main();
