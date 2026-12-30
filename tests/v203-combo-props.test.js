"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadQuantEngine() {
  const state = { scores: [], props: [], filters: { sportsbook: "PRIMARY" }, settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 }, dataSettings: { mcTrials: 250, requestTimeoutMs: 4000 } };
  const sandbox = { window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, isNaN, isFinite, parseFloat, parseInt };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of ["kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js", "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js", "backtest-report.js", "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js", "quant-engine.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox);
  }
  const QE = sandbox.window.QuantEngine;
  QE.configure({ getState: () => state, log: () => {}, fmtGameDateTime: (ts) => (ts ? new Date(ts).toISOString() : "Date TBD"), dedupeGamesList: (list) => list });
  return { QE, state };
}

test("combo prop averages equal component sums within 0.1", () => {
  const { QE } = loadQuantEngine();
  for (let i = 1; i <= 6; i++) {
    QE.recordPlayerStatSample({ player: "Tatum", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Points", value: 24 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Tatum", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 7 + (i % 3), sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Tatum", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Assists", value: 4 + (i % 4), sampleKey: `g${i}` });
  }
  const pts = QE.getPlayerStatProfile("Tatum", "Points", "basketball");
  const reb = QE.getPlayerStatProfile("Tatum", "Rebounds", "basketball");
  const ast = QE.getPlayerStatProfile("Tatum", "Assists", "basketball");
  const pra = QE.getPlayerStatProfile("Tatum", "PRA", "basketball");
  const pa = QE.getPlayerStatProfile("Tatum", "P+A", "basketball");
  const ar = QE.getPlayerStatProfile("Tatum", "A+R", "basketball");
  assert.ok(pra && pa && ar);
  assert.ok(Math.abs(pra.avg - (pts.avg + reb.avg + ast.avg)) < 0.1);
  assert.ok(Math.abs(pa.avg - (pts.avg + ast.avg)) < 0.1);
  assert.ok(Math.abs(ar.avg - (ast.avg + reb.avg)) < 0.1);
});
