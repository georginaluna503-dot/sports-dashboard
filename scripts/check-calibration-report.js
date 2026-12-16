#!/usr/bin/env node
"use strict";
/* CI calibration regression check: regenerate the report from the committed
 * seed and compare metrics against the committed baseline. Exits non-zero on
 * calibration regression or schema/default drift. */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "..");
const { buildReport } = require("./generate-calibration-report.js");

function main() {
  const reportPath = path.join(ROOT, "reports", "calibration-report.json");
  if (!fs.existsSync(reportPath)) {
    console.error("Missing committed reports/calibration-report.json. Run npm run report:generate.");
    process.exit(1);
  }
  const committed = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  const fresh = buildReport();
  const failures = [];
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
  console.log("Calibration report check:");
  for (const [key, tolKey] of checks) {
    const base = Number(cBase[key]), cur = Number(fBase[key]);
    if (!Number.isFinite(base) || !Number.isFinite(cur)) { failures.push(`Missing metric ${key}`); continue; }
    const tol = Number(guards[tolKey]) || 0.005;
    const delta = cur - base;
    const regressed = delta > tol;
    console.log(`  ${regressed ? "FAIL" : "ok  "} ${key}: committed ${base.toFixed(4)} -> fresh ${cur.toFixed(4)} (delta ${delta >= 0 ? "+" : ""}${delta.toFixed(4)}, tol ${tol})`);
    if (regressed) failures.push(`${key} regressed by ${delta.toFixed(4)} (tolerance ${tol})`);
  }
  const paired = fresh.dataset ? fresh.dataset.pairedGames : 0;
  const soccerScored = fresh.soccerThreeWayRps ? fresh.soccerThreeWayRps.games : 0;
  if (paired < (guards.minPairedGames || 50)) failures.push(`Paired binary sample too small: ${paired}`);
  if (soccerScored < (guards.minSoccerScoredGames || 30)) failures.push(`Soccer RPS sample too small: ${soccerScored}`);
  // Any improvement should be captured by regenerating the committed report.
  const improved = checks.some(([key]) => Number(fBase[key]) < Number(cBase[key]) - 1e-6);
  console.log(`  Samples: paired=${paired}, soccerScored=${soccerScored}, fresh-generatedAt=${fresh.generatedAt}${improved ? " (improvements found; run npm run report:generate to refresh baseline)" : ""}`);
  if (failures.length) {
    console.error("Calibration regression check FAILED:");
    for (const f of failures) console.error(`  - ${f}`);
    process.exit(1);
  }
  console.log("Calibration regression check PASSED.");
}

main();
