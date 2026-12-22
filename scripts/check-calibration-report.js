#!/usr/bin/env node
"use strict";
/* CI calibration regression check: regenerate the report from the committed
 * seed and compare metrics against the committed baseline. Exits non-zero on
 * calibration regression, false PROVEN EDGE claims, schema/default drift, or
 * missing/contradictory evidence fields. */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const { buildReport } = require("./generate-calibration-report.js");
const FT = require(path.join(ROOT, "forward-test.js"));

const EVIDENCE_MIN_GAMES = 500;

function numOrNull(v) {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function validatePreregistration(prereg) {
  const failures = [];
  if (!prereg || typeof prereg !== "object" || Array.isArray(prereg)) {
    failures.push("Missing evidence preregistration object");
    return failures;
  }
  if (prereg.schema !== "sports-evidence-preregistration-v1") failures.push(`Unexpected preregistration schema: ${prereg.schema}`);
  if (prereg.primaryMetric !== "paired-brier-improvement") failures.push(`Unexpected primary metric: ${prereg.primaryMetric}`);
  if (numOrNull(prereg.sampleFloor) !== EVIDENCE_MIN_GAMES) failures.push(`Preregistration sample floor must stay ${EVIDENCE_MIN_GAMES}, got ${prereg.sampleFloor}`);
  if (numOrNull(prereg.confidenceLevel) !== 0.95) failures.push(`Preregistration confidence level must stay 0.95, got ${prereg.confidenceLevel}`);
  if (prereg.allowRetuningOnCurrentReport !== false) failures.push("Preregistration must forbid retuning on the current report");
  if (!/95%/.test(String(prereg.decisionRule || "")) || !/above zero/i.test(String(prereg.decisionRule || ""))) {
    failures.push("Preregistration decision rule must require a 95% interval entirely above zero");
  }
  if (!/training split/i.test(String(prereg.modelChangePolicy || "")) || !/holdout/i.test(String(prereg.modelChangePolicy || ""))) {
    failures.push("Preregistration must require a train/holdout model-change protocol");
  }
  return failures;
}

function validateReportEvidence(report) {
  const failures = [];
  const ev = report && report.evidence;
  if (!ev || typeof ev !== "object" || Array.isArray(ev)) {
    failures.push("Missing report.evidence object");
    return failures;
  }
  for (const key of [
    "status", "proven", "pairedGames", "minGames", "remainingGames", "sampleGatePassed",
    "ciExcludesZero", "positiveEdge", "brierImprovementMean", "brierImprovementCiLow",
    "brierImprovementCiHigh", "clvCiLow", "clvCiHigh", "clvPositive", "reasons"
  ]) {
    if (!(key in ev)) failures.push(`Missing evidence field: ${key}`);
  }
  if (ev.status !== "PROVEN EDGE" && ev.status !== "NO PROVEN EDGE") {
    failures.push(`Invalid evidence status: ${ev.status}`);
  }
  if (typeof ev.proven !== "boolean") failures.push("evidence.proven must be boolean");
  if (!Array.isArray(ev.reasons)) failures.push("evidence.reasons must be an array");
  const minGames = numOrNull(ev.minGames);
  if (minGames !== EVIDENCE_MIN_GAMES) failures.push(`Evidence floor must stay ${EVIDENCE_MIN_GAMES}, got ${ev.minGames}`);
  const n = numOrNull(ev.pairedGames);
  if (n === null || n < 0) failures.push("evidence.pairedGames must be a non-negative number");
  const paired = numOrNull(report.dataset && report.dataset.pairedGames);
  if (n !== null && paired !== null && n !== paired) {
    failures.push(`Evidence pairedGames ${n} differs from dataset.pairedGames ${paired}`);
  }
  const pairedN = numOrNull(report.separateBacktests && report.separateBacktests.pairedN);
  if (n !== null && pairedN !== null && n !== pairedN) {
    failures.push(`Evidence pairedGames ${n} differs from separateBacktests.pairedN ${pairedN}`);
  }
  const brier = (report.separateBacktests && report.separateBacktests.informedVsMarket && report.separateBacktests.informedVsMarket.brierImprovement) || {};
  const low = numOrNull(brier.low);
  const high = numOrNull(brier.high);
  const mean = numOrNull(brier.mean);
  const clvSrc = report.clvEvidence && typeof report.clvEvidence === "object" ? report.clvEvidence : {};
  const clvN = numOrNull(clvSrc.n);
  const cLow = numOrNull(clvSrc.ciLow);
  const cHigh = numOrNull(clvSrc.ciHigh);
  const cMean = numOrNull(clvSrc.mean);
  for (const [field, actual, raw, source] of [
    ["brierImprovementCiLow", ev.brierImprovementCiLow, low, "separateBacktests"],
    ["brierImprovementCiHigh", ev.brierImprovementCiHigh, high, "separateBacktests"],
    ["brierImprovementMean", ev.brierImprovementMean, mean, "separateBacktests"],
    ["clvCiLow", ev.clvCiLow, cLow, "clvEvidence"],
    ["clvCiHigh", ev.clvCiHigh, cHigh, "clvEvidence"]
  ]) {
    const value = numOrNull(actual);
    if (raw === null) {
      if (value !== null) failures.push(`Evidence ${field} must be null when the source metric is missing`);
    } else if (value === null) {
      failures.push(`Evidence ${field} is missing while the source metric exists`);
    } else if (Math.abs(value - raw) > 1e-4) {
      failures.push(`Evidence ${field} (${value}) does not match ${source} (${raw})`);
    }
  }
  const expected = FT.classifyEvidence({
    pairedGames: n ?? 0,
    brierImprovement: { low, high, mean },
    clv: { n: clvN ?? 0, low: cLow, high: cHigh, mean: cMean },
    minGames: minGames ?? EVIDENCE_MIN_GAMES
  });
  if (ev.status !== expected.status) failures.push(`Evidence status ${ev.status} contradicts gate result ${expected.status}`);
  if (ev.proven !== expected.proven) failures.push(`Evidence proven=${ev.proven} contradicts gate result ${expected.proven}`);
  if (ev.sampleGatePassed !== expected.sampleGatePassed) failures.push("Evidence sampleGatePassed contradicts pairedGames/minGames");
  if (ev.remainingGames !== expected.remainingGames) failures.push("Evidence remainingGames contradicts pairedGames/minGames");
  if (ev.ciExcludesZero !== expected.ciExcludesZero) failures.push("Evidence ciExcludesZero contradicts CI bounds");
  if (ev.positiveEdge !== expected.positiveEdge) failures.push("Evidence positiveEdge contradicts CI low bound");
  if (ev.clvPositive !== expected.clvPositive) failures.push("Evidence clvPositive contradicts CLV CI low bound");
  if (ev.proven === true && (n === null || n < EVIDENCE_MIN_GAMES)) {
    failures.push(`Report claims PROVEN EDGE with only ${n ?? 0}/${EVIDENCE_MIN_GAMES} paired games`);
  }
  if (ev.proven === true && (low === null || !(low > 0))) {
    failures.push("Report claims PROVEN EDGE without a paired Brier improvement 95% CI entirely above zero");
  }
  if (ev.proven === true && (cLow === null || !(cLow > 0))) {
    failures.push("Report claims PROVEN EDGE without a CLV 95% CI entirely above zero");
  }
  if (ev.proven === true && (clvN === null || clvN <= 0)) {
    failures.push("Report claims PROVEN EDGE without a CLV sample");
  }
  if (expected.proven === true && ev.proven !== true) {
    failures.push(`Evidence gate passed (n >= ${EVIDENCE_MIN_GAMES} and Brier/CLV CI > 0) but report does not mark PROVEN EDGE`);
  }
  if (expected.proven !== true && ev.status === "PROVEN EDGE") {
    failures.push("Report status PROVEN EDGE fails the sample/confidence gate");
  }
  return failures;
}

function validateEvidencePair(committed, fresh) {
  const failures = [];
  const c = committed && committed.evidence;
  const f = fresh && fresh.evidence;
  if (!c || !f) return ["Missing evidence object for drift check"];
  for (const key of ["status", "proven", "pairedGames", "minGames", "brierImprovementCiLow", "brierImprovementCiHigh", "clvCiLow", "clvCiHigh"]) {
    if (JSON.stringify(c[key]) !== JSON.stringify(f[key])) {
      failures.push(`Evidence drift for ${key}: committed ${JSON.stringify(c[key])} vs fresh ${JSON.stringify(f[key])}`);
    }
  }
  return failures;
}

function runCheck(reportPath = path.join(ROOT, "reports", "calibration-report.json")) {
  const failures = [];
  if (!fs.existsSync(reportPath)) {
    return { failures: ["Missing committed reports/calibration-report.json. Run npm run report:generate."], committed: null, fresh: null };
  }
  const committed = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  const fresh = buildReport();
  const preregPath = path.join(ROOT, "reports", "evidence-preregistration.json");
  let prereg = null;
  if (!fs.existsSync(preregPath)) {
    failures.push("Missing reports/evidence-preregistration.json. Freeze the evaluation protocol before scoring.");
  } else {
    try {
      prereg = JSON.parse(fs.readFileSync(preregPath, "utf8"));
    } catch (err) {
      failures.push(`Invalid reports/evidence-preregistration.json: ${err.message}`);
    }
  }
  if (prereg) {
    for (const f of validatePreregistration(prereg)) failures.push(`Preregistration: ${f}`);
    if (fresh.evidence && fresh.evidence.minGames !== prereg.sampleFloor) {
      failures.push(`Report evidence floor ${fresh.evidence.minGames} differs from preregistration ${prereg.sampleFloor}`);
    }
  }
  if (committed.schema !== "sports-calibration-report-v1") failures.push(`Unexpected schema: ${committed.schema}`);
  if (fresh.schema !== committed.schema) failures.push("Fresh report schema differs from committed report");
  const cDef = committed.defaults || {}, fDef = fresh.defaults || {};
  for (const key of ["modelWeight", "minEdgePct", "minBets", "minGames"]) {
    if (cDef[key] !== fDef[key]) failures.push(`Default drift for ${key}: committed ${cDef[key]} vs fresh ${fDef[key]}`);
  }
  if (fDef.modelWeight !== 0.25) failures.push(`Default model weight must stay 0.25, got ${fDef.modelWeight}`);
  if (!(Number(fDef.minEdgePct) > 0)) failures.push(`Default min edge must stay positive, got ${fDef.minEdgePct}`);
  if (!(Number(fDef.minBets) >= 100)) failures.push(`Default min bets must stay >= 100, got ${fDef.minBets}`);

  const guards = fresh.guards || {};
  const cBase = committed.baseline || {}, fBase = fresh.baseline || {};
  const checks = [
    ["modelInformedBrier", "brierTolerance"],
    ["modelInformedLogLoss", "logLossTolerance"],
    ["modelInformedEce", "eceTolerance"],
    ["modelOnlyBrier", "brierTolerance"],
    ["modelOnlyLogLoss", "logLossTolerance"],
    ["marketOnlyBrier", "brierTolerance"],
    ["marketOnlyLogLoss", "logLossTolerance"],
    ["soccerMeanRps", "rpsTolerance"]
  ];
  const metrics = [];
  for (const [key, tolKey] of checks) {
    const base = Number(cBase[key]), cur = Number(fBase[key]);
    const tol = Number(guards[tolKey]) || 0.005;
    if (!Number.isFinite(base) || !Number.isFinite(cur)) {
      failures.push(`Missing metric ${key}`);
      metrics.push({ key, status: "missing", base, cur, tol });
      continue;
    }
    const delta = cur - base;
    const regressed = delta > tol;
    metrics.push({ key, status: regressed ? "FAIL" : "ok", base, cur, delta, tol });
    if (regressed) failures.push(`${key} regressed by ${delta.toFixed(4)} (tolerance ${tol})`);
  }
  const paired = fresh.dataset ? fresh.dataset.pairedGames : 0;
  const soccerScored = fresh.soccerThreeWayRps ? fresh.soccerThreeWayRps.games : 0;
  if (paired < (guards.minPairedGames || 50)) failures.push(`Paired binary sample too small: ${paired}`);
  if (soccerScored < (guards.minSoccerScoredGames || 30)) failures.push(`Soccer RPS sample too small: ${soccerScored}`);
  const cal = fresh.separateBacktests && fresh.separateBacktests.calibration;
  if (!cal || !cal.marketInformed || !Array.isArray(cal.marketInformed.bins)) {
    failures.push("Fresh report is missing the overall calibration curve");
  } else {
    const calN = (cal.marketInformed.bins || []).reduce((s, b) => s + Number(b && b.n || 0), 0);
    if (cal.marketInformed.n !== paired || calN !== paired) {
      failures.push(`Calibration curve sample ${cal.marketInformed.n}/${calN} differs from paired games ${paired}`);
    }
  }
  const cCal = committed.separateBacktests && committed.separateBacktests.calibration;
  if (!cCal || !cCal.marketInformed || !Array.isArray(cCal.marketInformed.bins)) {
    failures.push("Committed report is missing the overall calibration curve; run npm run report:generate");
  }
  // Evidence must be present, honest, and match the fresh gate.
  for (const f of validateReportEvidence(committed)) failures.push(`Committed report: ${f}`);
  for (const f of validateReportEvidence(fresh)) failures.push(`Fresh report: ${f}`);
  for (const f of validateEvidencePair(committed, fresh)) failures.push(f);
  return { failures, committed, fresh, metrics, paired, soccerScored };
}

function main() {
  const res = runCheck();
  console.log("Calibration report check:");
  if (res.metrics) {
    for (const m of res.metrics) {
      if (m.status === "missing") continue;
      console.log(`  ${m.status === "FAIL" ? "FAIL" : "ok  "} ${m.key}: committed ${m.base.toFixed(4)} -> fresh ${m.cur.toFixed(4)} (delta ${m.delta >= 0 ? "+" : ""}${m.delta.toFixed(4)}, tol ${m.tol})`);
    }
  }
  if (res.committed && res.fresh) {
    const cEv = res.committed.evidence || {};
    const fEv = res.fresh.evidence || {};
    console.log(`  Evidence: ${cEv.status} (paired=${cEv.pairedGames ?? "missing"}/${cEv.minGames ?? EVIDENCE_MIN_GAMES}, CI low=${cEv.brierImprovementCiLow ?? "—"}, high=${cEv.brierImprovementCiHigh ?? "—"}, CLV CI ${cEv.clvCiLow ?? "—"} to ${cEv.clvCiHigh ?? "—"}) · fresh ${fEv.status} (paired=${fEv.pairedGames ?? "missing"})`);
    const improved = (res.metrics || []).some(m => m.status !== "missing" && m.cur < m.base - 1e-6);
    console.log(`  Samples: paired=${res.paired}, soccerScored=${res.soccerScored}, fresh-generatedAt=${res.fresh.generatedAt}${improved ? " (improvements found; run npm run report:generate to refresh baseline)" : ""}`);
  }
  if (res.failures.length) {
    console.error("Calibration regression check FAILED:");
    for (const f of res.failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log("Calibration regression check PASSED.");
}

module.exports = { validatePreregistration, validateReportEvidence, validateEvidencePair, runCheck, EVIDENCE_MIN_GAMES };

if (require.main === module) main();
