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

test("PRA sums pts + reb + ast per complete game", () => {
  const { QE } = loadQuantEngine();
  for (let i = 1; i <= 5; i++) {
    QE.recordPlayerStatSample({ player: "Brunson", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 20 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Brunson", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 5 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Brunson", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Assists", value: 7 + i, sampleKey: `g${i}` });
  }
  QE.recordPlayerStatSample({ player: "Brunson", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 23, isSeasonAvg: true });
  QE.recordPlayerStatSample({ player: "Brunson", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 7, isSeasonAvg: true });
  QE.recordPlayerStatSample({ player: "Brunson", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Assists", value: 8, isSeasonAvg: true });
  const prof = QE.getPlayerStatProfile("Brunson", "PRA", "basketball");
  assert.ok(prof, "profile should exist");
  assert.equal(prof.recentVals.length, 5);
  assert.equal(JSON.stringify(prof.recentVals), JSON.stringify([35, 38, 41, 44, 47]));
  assert.equal(prof.avg, 41);
});

test("PRA skips incomplete games instead of coercing missing components to 0", () => {
  const { QE } = loadQuantEngine();
  for (let i = 1; i <= 5; i++) {
    QE.recordPlayerStatSample({ player: "Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 10 + i, sampleKey: `g${i}` });
    if (i <= 3) QE.recordPlayerStatSample({ player: "Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 4 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Assists", value: 3 + i, sampleKey: `g${i}` });
  }
  QE.recordPlayerStatSample({ player: "Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 13, isSeasonAvg: true });
  QE.recordPlayerStatSample({ player: "Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 7, isSeasonAvg: true });
  QE.recordPlayerStatSample({ player: "Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Assists", value: 6, isSeasonAvg: true });
  const prof = QE.getPlayerStatProfile("Hart", "PRA", "basketball");
  assert.ok(prof, "profile should exist");
  assert.equal(prof.recentVals.length, 3);
  assert.equal(JSON.stringify(prof.recentVals), JSON.stringify([20, 23, 26]));
});

test("PRA returns null when no game has all components", () => {
  const { QE } = loadQuantEngine();
  for (let i = 1; i <= 5; i++) {
    QE.recordPlayerStatSample({ player: "Shamet", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 8 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Shamet", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Assists", value: 2 + i, sampleKey: `g${i}` });
  }
  QE.recordPlayerStatSample({ player: "Shamet", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 11, isSeasonAvg: true });
  QE.recordPlayerStatSample({ player: "Shamet", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 4, isSeasonAvg: true });
  QE.recordPlayerStatSample({ player: "Shamet", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Assists", value: 5, isSeasonAvg: true });
  const prof = QE.getPlayerStatProfile("Shamet", "PRA", "basketball");
  assert.equal(prof, null);
});

test("P+R, P+A, A+R, and S+B sum only their required components", () => {
  const { QE } = loadQuantEngine();
  for (let i = 1; i <= 4; i++) {
    QE.recordPlayerStatSample({ player: "Combo", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 10 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Combo", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 4 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Combo", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Assists", value: 3 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Combo", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Steals", value: 1 + (i % 2), sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Combo", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Blocks", value: 2, sampleKey: `g${i}` });
  }
  const season = (key, value) => QE.recordPlayerStatSample({ player: "Combo", team: "NYK", sport: "basketball", league: "NBA", marketKey: key, value, isSeasonAvg: true });
  season("Points", 12); season("Rebounds", 6); season("Assists", 5); season("Steals", 1); season("Blocks", 2);
  const pr = QE.getPlayerStatProfile("Combo", "PTS+REB", "basketball");
  const pa = QE.getPlayerStatProfile("Combo", "PTS+AST", "basketball");
  const ar = QE.getPlayerStatProfile("Combo", "REB+AST", "basketball");
  const sb = QE.getPlayerStatProfile("Combo", "BLK+STL", "basketball");
  assert.equal(pr.recentVals.length, 4);
  assert.equal(pa.recentVals.length, 4);
  assert.equal(ar.recentVals.length, 4);
  assert.equal(sb.recentVals.length, 4);
  assert.equal(JSON.stringify(pr.recentVals), JSON.stringify([16, 18, 20, 22]));
  assert.equal(JSON.stringify(pa.recentVals), JSON.stringify([15, 17, 19, 21]));
  assert.equal(JSON.stringify(ar.recentVals), JSON.stringify([9, 11, 13, 15]));
  assert.equal(JSON.stringify(sb.recentVals), JSON.stringify([4, 3, 4, 3]));
});