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
    "quant-engine.js", "backtest-harness.js", "model-governance.js", "archive-analytics.js", "research-audit.js", "forward-test.js"
  ];
  for (const f of files) require(path.join(ROOT, f));
  return {
    SU: require(path.join(ROOT, "stats-utils.js")),
    BM: require(path.join(ROOT, "betting-math.js")),
    AA: require(path.join(ROOT, "archive-analytics.js")),
    MG: require(path.join(ROOT, "model-governance.js")),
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

function impliedFromAmerican(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) < 100) return null;
  return n > 0 ? 100 / (n + 100) : Math.abs(n) / (Math.abs(n) + 100);
}
function medianOf(values) {
  const a = values.filter(v => Number.isFinite(v)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}
// Normal CDF (Abramowitz-Stegun 7.1.26), used only for a spread/moneyline sanity check.
function normalCdfApprox(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x) / Math.SQRT2);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x / 2);
  return x >= 0 ? 0.5 * (1 + y) : 0.5 * (1 - y);
}
function bookConsensus(record, kind) {
  const books = Array.isArray(record && record.books) ? record.books : [];
  const probs = [];
  for (const b of books) {
    if (!b || typeof b !== "object") continue;
    if (/live/i.test(String(b.book || ""))) continue;
    const homeMl = kind === "open" ? (b.openHomeMl ?? b.homeMl) : (b.closeHomeMl ?? b.homeMl);
    const awayMl = kind === "open" ? (b.openAwayMl ?? b.awayMl) : (b.closeAwayMl ?? b.awayMl);
    if (Math.abs(Number(homeMl)) > 150000 || Math.abs(Number(awayMl)) > 150000) continue;
    const ih = impliedFromAmerican(homeMl), ia = impliedFromAmerican(awayMl);
    if (ih === null || ia === null) continue;
    const sum = ih + ia;
    if (!(sum > 0.95 && sum < 1.2)) continue;
    probs.push(ih / sum);
  }
  if (!probs.length) return null;
  const spread = probs.length > 1 ? Math.max(...probs) - Math.min(...probs) : 0;
  return { prob: medianOf(probs), count: probs.length, dispersionBps: Math.round(spread * 10000) };
}
function spreadImpliedHomeProb(spread, sport, league) {
  const s = Number(spread);
  if (!Number.isFinite(s)) return null;
  const sp = String(sport || "").toLowerCase();
  const lg = String(league || "").toLowerCase();
  const sigma = sp === "football" ? (/ncaa/.test(lg) ? 15.5 : 13.5)
    : (sp === "basketball" ? (/nba/.test(lg) ? 12.0 : 11.0)
      : (sp === "hockey" ? 2.0 : (sp === "soccer" ? 1.4 : 5.0)));
  return normalCdfApprox(-s / sigma);
}
function seededGames(seed) {
  const records = Array.isArray(seed && seed.records) ? seed.records : [];
  return records.map((r) => {
    const teams = parseMatchup(r.matchup);
    const openCons = bookConsensus(r, "open");
    const closeCons = bookConsensus(r, "close");
    const spreadRaw = r.open && Number.isFinite(Number(r.open.spread)) ? Number(r.open.spread) : (r.primary && Number.isFinite(Number(r.primary.spread)) ? Number(r.primary.spread) : null);
    const books = Array.isArray(r.books) ? r.books.filter(b => b && !/live/i.test(String(b.book || ""))) : [];
    const pickDraw = (side, bookKey) => {
      if (r[side] && Number.isFinite(Number(r[side].drawMl))) return Number(r[side].drawMl);
      const vals = books.map(b => Number(b[bookKey])).filter(v => Number.isFinite(v) && v !== 0 && Math.abs(v) >= 100).sort((a, b) => a - b);
      if (!vals.length) return null;
      const mid = Math.floor(vals.length / 2);
      return vals.length % 2 ? vals[mid] : (vals[mid - 1] + vals[mid]) / 2;
    };
    const closeDrawOdds = pickDraw("close", "closeDrawMl");
    const openDrawOdds = pickDraw("open", "openDrawMl");
    const closeProb = closeCons ? closeCons.prob : (r.close && impliedFromAmerican(r.close.homeMl) !== null && impliedFromAmerican(r.close.awayMl) !== null
      ? impliedFromAmerican(r.close.homeMl) / Math.max(1e-6, impliedFromAmerican(r.close.homeMl) + impliedFromAmerican(r.close.awayMl)) : null);
    const spreadImplied = spreadImpliedHomeProb(spreadRaw, r.sport, r.league);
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
      drawOdds: closeDrawOdds,
      openDrawOdds,
      closeDrawOdds,
      openMarketProb: openCons && openCons.count >= 2 ? roundOrNull(openCons.prob) : null,
      closeMarketProb: closeCons && closeCons.count >= 2 ? roundOrNull(closeCons.prob) : null,
      bookCount: Math.max(openCons ? openCons.count : 0, closeCons ? closeCons.count : 0),
      bookDispersionBps: Math.max(openCons ? openCons.dispersionBps : 0, closeCons ? closeCons.dispersionBps : 0),
      spreadNum: spreadRaw,
      openTotal: r.open ? r.open.total : null,
      margin: Number.isFinite(Number(r.homeScore)) && Number.isFinite(Number(r.awayScore)) ? Number(r.homeScore) - Number(r.awayScore) : null,
      spreadImpliedProb: roundOrNull(spreadImplied),
      mlSpreadGapPp: spreadImplied !== null && closeProb !== null ? roundOrNull((closeProb - spreadImplied) * 100, 2) : null
    };
  }).filter(g => Number.isFinite(g.dateMs) && Number.isFinite(g.homeScore) && Number.isFinite(g.awayScore));
}

function roundOrNull(v, d = 6) {
  return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(d));
}

function devigHomeForMethod(BM, AA, homeMl, awayMl, method, powerK) {
  const ih = impliedFromAmerican(homeMl), ia = impliedFromAmerican(awayMl);
  if (ih === null || ia === null) return null;
  try {
    if (method === "shin") {
      const out = BM.shinNoVig([awayMl, homeMl]);
      return Array.isArray(out) && Number.isFinite(out[1]) ? out[1] : null;
    }
    if (method === "power") {
      const out = AA.powerNoVig([awayMl, homeMl], powerK);
      return Array.isArray(out) && Number.isFinite(out[1]) ? out[1] : null;
    }
    const out = BM.noVigTwoWay(awayMl, homeMl);
    return Array.isArray(out) && Number.isFinite(out[1]) ? out[1] : null;
  } catch (_) { return null; }
}

function buildReport() {
  const { SU, BM, AA, MG, BR, BH, KO, FT } = loadModules();
  const seed = require(path.join(ROOT, "espn-archive-seed.js"));
  const sourceRecs = Array.isArray(seed && seed.records) ? seed.records : [];
  const games = seededGames(seed);
  const binaryGames = games.filter(g => g.sport !== "soccer");
  const soccerGames = games.filter(g => g.sport === "soccer");

  // Headline run keeps every game in the score. Ratings are warmed up on the
  // same chronological history up to each kickoff (walk-forward), with prior
  // completed-season standings as the initial rating seed only.
  const priorRatings = Array.isArray(seed.preseasonRatings) ? seed.preseasonRatings : [];
  const matchup = BH.runMatchupBacktest(binaryGames, { priorRatings, devigAB: true });
  const sep = matchup.separateBacktests;
  const soccer = BR.runSoccerThreeWayBacktest(soccerGames, {});

  // Warm-up report: exclude the first 7 days from scoring without changing
  // how ratings are built. No extra engine run is needed.
  const evalSorted = [...(matchup.evaluatedGames || [])].sort((a, b) => a.startTimestamp - b.startTimestamp);
  const firstEvalTs = evalSorted.length ? evalSorted[0].startTimestamp : null;
  const warmupDays = 7;
  const warmupCutoff = firstEvalTs !== null ? firstEvalTs + warmupDays * 86400000 : null;
  const heldRows = warmupCutoff !== null ? evalSorted.filter(g => g.startTimestamp >= warmupCutoff) : [];
  const heldPreds = heldRows.map(g => g.modelHomeProb);
  const heldMarket = heldRows.map(g => g.marketHomeProb);
  const heldY = heldRows.map(g => g.homeWon);
  const warmupHoldout = {
    warmupDays,
    warmupGamesExcluded: evalSorted.length - heldRows.length,
    scoredGames: heldRows.length,
    startOfDataAt: firstEvalTs ? new Date(firstEvalTs).toISOString() : null,
    firstScoredAt: heldRows.length ? new Date(heldRows[0].startTimestamp).toISOString() : null,
    model: BR.summarizePredictions(heldPreds, heldY),
    market: BR.summarizePredictions(heldMarket, heldY),
    modelVsMarket: BR.pairAgainstMarket(heldPreds, heldMarket, heldY),
    note: `Games before the first ${warmupDays} days are used for ratings only and excluded from scoring. This is a diagnostic; the headline report is unchanged.`
  };

  // De-vig A/B on a chronological holdout: the power exponent is fit on the
  // training split only, then each method is scored on the later holdout.
  const devigMethods = ["standard", "shin", "power"];
  const orderedPairs = binaryGames.filter(g => Number.isFinite(g.dateMs) && Number.isFinite(g.openHomeOdds) && Number.isFinite(g.openAwayOdds) && Number.isFinite(g.closeHomeOdds) && Number.isFinite(g.closeAwayOdds)).sort((a, b) => a.dateMs - b.dateMs);
  const devigTrainCount = Math.max(1, Math.floor(orderedPairs.length * 0.7));
  const powerPairs = orderedPairs.slice(0, devigTrainCount).map(g => [impliedFromAmerican(g.openHomeOdds), impliedFromAmerican(g.openAwayOdds)]).filter(p => p.every(v => Number.isFinite(v) && v > 0 && v < 1));
  const powerK = AA.solveGroupPowerK(powerPairs);
  const devigHoldout = orderedPairs.slice(devigTrainCount);
  const devigTable = {};
  for (const method of devigMethods) {
    const closeBriers = [], openBriers = [], closeLogLosses = [], moves = [];
    for (const g of devigHoldout) {
      const y = g.homeScore > g.awayScore ? 1 : 0;
      const pOpen = devigHomeForMethod(BM, AA, g.openHomeOdds, g.openAwayOdds, method, powerK);
      const pClose = devigHomeForMethod(BM, AA, g.closeHomeOdds, g.closeAwayOdds, method, powerK);
      if (pOpen === null || pClose === null) continue;
      closeBriers.push((pClose - y) ** 2);
      openBriers.push((pOpen - y) ** 2);
      closeLogLosses.push(-(y * Math.log(pClose) + (1 - y) * Math.log(1 - pClose)));
      moves.push((pClose - pOpen) * 100);
    }
    const mean = (arr) => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null;
    devigTable[method] = {
      n: closeBriers.length,
      closeBrier: roundOrNull(mean(closeBriers)),
      openBrier: roundOrNull(mean(openBriers)),
      closeLogLoss: roundOrNull(mean(closeLogLosses)),
      meanOpenToCloseMovePp: roundOrNull(mean(moves), 3)
    };
  }
  const ab = matchup.devigAB;
  const devigComparison = ab ? Object.assign({}, ab, {
    marketOnlyDiagnostic: {
      method: "chronological-70-30-holdout-market-only",
      trainGames: devigTrainCount,
      holdoutGames: devigHoldout.length,
      powerK: roundOrNull(powerK, 4),
      methods: devigTable
    },
    note: "Real de-vig A/B inside the walk-forward backtest: the same model-only probability is combined with standard, shin and power de-vig on a chronological holdout. Lower Brier/log-loss is better. Power k is fit on the training split only; nothing is tuned on the holdout. The market-only diagnostic is kept for reference."
  }) : {
    method: "chronological-70-30-holdout-market-only",
    trainGames: devigTrainCount,
    holdoutGames: devigHoldout.length,
    powerK: roundOrNull(powerK, 4),
    methods: devigTable,
    note: "Market-only de-vig A/B. Lower closing Brier/log-loss is better. The power exponent is fit on the training split only; nothing is tuned on the holdout."
  };

  // Market-residual meta-model: regularized logit residual on top of the
  // market prior, fit on the chronological train split and scored on holdout.
  const metaRows = MG.rowsFromBacktest(matchup);
  const shadow = MG.runShadowChallenge(metaRows);
  const compactCandidate = (c) => ({
    id: c.id, label: c.label,
    metrics: { trainRows: c.metrics.trainRows, holdoutRows: c.metrics.holdoutRows, brier: c.metrics.brier, logLoss: c.metrics.logLoss, ece: c.metrics.ece },
    paired: c.paired, qValue: c.qValue, gate: c.gate
  });
  const metaModel = {
    method: shadow.method,
    totalRows: shadow.totalRows,
    trainRows: shadow.trainRows,
    holdoutRows: shadow.holdoutRows,
    incumbent: compactCandidate(shadow.incumbent),
    candidates: shadow.candidates.map(compactCandidate),
    promotion: shadow.promotion,
    paperGate: shadow.paperGate,
    biasAudit: shadow.biasAudit || null,
    residualPriorComparison: MG.compareResidualPriors(metaRows),
    note: "Shadow only. The residual model adds a regularized logit adjustment on top of the market prior and is never promoted automatically."
  };

  const multiBook = binaryGames.filter(g => g.bookCount >= 2);
  const spreadConflicts = binaryGames.filter(g => Number.isFinite(g.mlSpreadGapPp) && Math.abs(g.mlSpreadGapPp) >= 8);
  const marketDiagnostics = {
    binaryGames: binaryGames.length,
    multiBookGames: multiBook.length,
    meanBookDispersionBps: multiBook.length ? roundOrNull(multiBook.reduce((s, g) => s + g.bookDispersionBps, 0) / multiBook.length, 1) : null,
    spreadConflictGames: spreadConflicts.length,
    spreadConflictThresholdPp: 8,
    consensusOpenGames: binaryGames.filter(g => Number.isFinite(g.openMarketProb)).length,
    consensusCloseGames: binaryGames.filter(g => Number.isFinite(g.closeMarketProb)).length,
    note: "Multi-book consensus uses the median no-vig home probability across priced books; live books and extreme prices are excluded. Spread conflicts are a heuristic check (normal margin model), not proof of error."
  };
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
    soccerMarketMeanRps: soccer.marketMeanRps ?? null,
    soccerBlendedMeanRps: soccer.blendedMeanRps ?? null,
    soccerMarketBenchmarkGames: soccer.marketBenchmarkGames ?? 0,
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
      soccerMarketBenchmarkGames: soccer.marketBenchmarkGames ?? 0,
      priorSeasonTeams: priorRatings.length,
      leagues: Array.from(new Set(games.map(g => g.league))).sort(),
      multiBookGames: multiBook.length,
      spreadConflictGames: spreadConflicts.length
    },
    evidence,
    clvEvidence,
    separateBacktests: sep,
    leagueWeightFit: matchup.leagueWeightFit,
    leagueReliability: matchup.leagueReliability,
    soccerThreeWayRps: soccer,
    warmupHoldout,
    devigComparison,
    metaModel,
    marketDiagnostics,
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
      "ROI sample gate requires 200 games, 100 bets, and 80% power for a 2% ROI edge; Brier and CLV are the headline evidence.",
      "Model weight scales down when either team has thin history or high Glicko RD, so cold-start ratings cannot pull the market prior. The base weight stays 0.15.",
      "Multi-book consensus uses the median no-vig home probability across non-live priced books. The header metrics are regenerated from the seed when this changes.",
      "Warm-up, de-vig A/B and meta-model sections are chronological holdout diagnostics fit on past games only. Do not tune against them.",
      "Ratings start from the previous completed season's standings (win-equivalent percentage and games played) before replaying in-window games; no in-window games are used for the seed.",
      `Soccer three-way RPS includes a de-vigged closing 3-way market benchmark when draw prices exist (${soccer.marketBenchmarkGames ?? 0} games).`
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
