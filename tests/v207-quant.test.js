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
  return { QE, state, sandbox };
}

test("v2.0.7 version label and bundle cache bust are bumped", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes("Version: QuantEngine v2.0.11-quant"));
  assert.ok(html.includes('app.bundle.js?v='));
  assert.ok(!html.includes("v=81c605b5b910"), "old bundle hash must be replaced");
  assert.ok(fs.readFileSync(path.join(root, "quant-engine.js"), "utf8").includes('version: "2.0.11-quant"'));
  assert.ok(fs.readFileSync(path.join(root, "app-ui-state.js"), "utf8").includes("props-eval-v4"));
});

test("full NBA combo labels normalize to the multi-key combo families", () => {
  const { QE } = loadQuantEngine();
  assert.equal(QE.normalizePlayerStatKey("Total Points, Rebounds, and Assists", "basketball"), "pra");
  assert.equal(QE.normalizePlayerStatKey("Total Assists and Rebounds", "basketball"), "rebs_asts");
  assert.equal(QE.normalizePlayerStatKey("Total Points and Rebounds", "basketball"), "pts_rebs");
  assert.equal(QE.normalizePlayerStatKey("Total Points and Assists", "basketball"), "pts_asts");
  assert.equal(QE.normalizePlayerStatKey("Total Blocks and Steals", "basketball"), "blks_stls");
});

test("full NBA combo labels sum all component game logs before Avg, L5, L10 and SD", () => {
  const { QE } = loadQuantEngine();
  for (let i = 1; i <= 6; i++) {
    QE.recordPlayerStatSample({ player: "Brunson", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 24 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Brunson", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 3 + (i % 2), sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Brunson", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Assists", value: 6 + (i % 3), sampleKey: `g${i}` });
  }
  const pts = QE.getPlayerStatProfile("Brunson", "Points", "basketball");
  const reb = QE.getPlayerStatProfile("Brunson", "Rebounds", "basketball");
  const ast = QE.getPlayerStatProfile("Brunson", "Assists", "basketball");
  const pra = QE.getPlayerStatProfile("Brunson", "Total Points, Rebounds, and Assists", "basketball");
  const ar = QE.getPlayerStatProfile("Brunson", "Total Assists and Rebounds", "basketball");
  const pr = QE.getPlayerStatProfile("Brunson", "Total Points and Rebounds", "basketball");
  const pa = QE.getPlayerStatProfile("Brunson", "Total Points and Assists", "basketball");
  assert.ok(pra && ar && pr && pa);
  assert.equal(pra.recentVals.length, 6);
  assert.ok(Math.abs(pra.avg - (pts.avg + reb.avg + ast.avg)) < 0.1, "PRA avg must equal PTS + REB + AST");
  assert.ok(Math.abs(ar.avg - (ast.avg + reb.avg)) < 0.1, "A+R avg must equal AST + REB");
  assert.ok(Math.abs(pr.avg - (pts.avg + reb.avg)) < 0.1, "P+R avg must equal PTS + REB");
  assert.ok(Math.abs(pa.avg - (pts.avg + ast.avg)) < 0.1, "P+A avg must equal PTS + AST");
  for (const prof of [pra, ar, pr, pa]) {
    const last5 = prof.recentVals.slice(-5);
    const l5 = last5.reduce((a, b) => a + b, 0) / last5.length;
    assert.ok(l5 > (prof.avg * 0.8), "L5 must use summed combo logs, not one component");
  }
});

test("combo with a missing component fails closed instead of scoring a partial stat", () => {
  const { QE } = loadQuantEngine();
  for (let i = 1; i <= 6; i++) {
    QE.recordPlayerStatSample({ player: "Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 12 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 7 + i, sampleKey: `g${i}` });
  }
  assert.equal(QE.getPlayerStatProfile("Hart", "Total Points, Rebounds, and Assists", "basketball"), null);
  const rows = QE.buildEvaluatedProps([{
    id: "combo-missing", player: "Hart", team: "NYK", sport: "basketball", league: "NBA",
    market: "Total Points, Rebounds, and Assists", line: 22.5, overOdds: -110, underOdds: -110,
    sportsbook: "DraftKings", gameId: "g1", startTimestamp: Date.now() + 3600000, quoteTs: Date.now()
  }]);
  const row = rows.find(r => r.id === "combo-missing");
  assert.ok(row, "evaluated row must exist");
  assert.equal(row.missingComboComponent, true, "missing component must flag combo missing");
  assert.equal(row.primaryBlockReason, "MISSING_COMBO_COMPONENT");
  assert.notEqual(row.signal, "OVER");
  assert.notEqual(row.signal, "UNDER");
});

test("stale quote gate blocks 184m and 327m quotes as STALE QUOTE with no PLAY or PAPER", () => {
  const { QE } = loadQuantEngine();
  const now = Date.now();
  for (let i = 1; i <= 6; i++) {
    QE.recordPlayerStatSample({ player: "Josh Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Points", value: 10 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Josh Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 8 + i, sampleKey: `g${i}` });
    QE.recordPlayerStatSample({ player: "Josh Hart", team: "NYK", sport: "basketball", league: "NBA", marketKey: "Assists", value: 4 + (i % 2), sampleKey: `g${i}` });
  }
  const mkProp = (id, market, line, ageMin) => ({
    id, player: "Josh Hart", team: "NYK", sport: "basketball", league: "NBA", market, line,
    overOdds: -110, underOdds: -110, sportsbook: "DraftKings", gameId: `g-${id}`,
    startTimestamp: now + 3600000, quoteTs: now - ageMin * 60000, sourceQuoteAt: now - ageMin * 60000
  });
  const rows = QE.buildEvaluatedProps([
    mkProp("pr-327", "Total Points and Rebounds", 16.5, 327),
    mkProp("pa-184", "Total Points and Assists", 14.5, 184),
    mkProp("fresh-45", "Total Points and Rebounds", 16.5, 45)
  ]);
  for (const id of ["pr-327", "pa-184"]) {
    const row = rows.find(r => r.id === id);
    assert.ok(row, `${id} row must exist`);
    assert.equal(row.staleQuoteBlocked, true, `${id} must be stale-blocked`);
    assert.equal(row.playRec, "STALE QUOTE", `${id} verdict must be STALE QUOTE`);
    assert.equal(row.signal, "PASS", `${id} must not emit PLAY`);
    assert.equal(row.paperLean, null, `${id} must not show PAPER`);
    assert.equal(row.paperBlocked, true, `${id} paper must be blocked`);
  }
  const fresh = rows.find(r => r.id === "fresh-45");
  assert.equal(Boolean(fresh.staleQuoteBlocked), false, "45m quote must stay under the 120m cutoff");
  assert.notEqual(fresh.playRec, "STALE QUOTE");
});

test("pricing final guard blocks stale quotes in tier counters and paper lean", () => {
  const sandbox = { window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, isNaN, isFinite, parseFloat, parseInt };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "engine-prop-pricing.js"), "utf8"), sandbox);
  const P = sandbox.window.EnginePropPricing;
  const now = Date.now();
  const row = {
    id: "stale-tier", player: "Josh Hart", espnAthleteId: "1", team: "NYK", sport: "basketball", league: "NBA",
    market: "Total Points and Assists", line: 14.5, overOdds: -110, underOdds: -110,
    sportsbook: "DraftKings", eventId: "evt-1", gameId: "evt-1", startTimestamp: now + 3600000,
    quoteTs: now - 224 * 60000, sourceQuoteAt: now - 224 * 60000,
    signal: "UNDER", sideLean: "UNDER", paperLean: "UNDER", staleQuoteBlocked: true, quoteAgeMin: 224
  };
  const out = P.priceTieredProps([row], { nowMs: now, minEvPct: 1.5 });
  const priced = out.find(r => r.id === "stale-tier");
  assert.ok(priced, "priced row must exist");
  assert.equal(priced.signal, "PASS");
  assert.equal(priced.playRec, "STALE QUOTE");
  assert.equal(priced.paperLean, null, "stale row must not keep a paper lean after pricing");
  assert.equal(priced.primaryBlockReason, "STALE_OR_FUTURE_QUOTE");
  assert.equal(Boolean(priced.tierPlayable), false, "stale row must not stay tier playable");
  assert.equal(Boolean(priced.tierBlocked), true, "stale row must enter the blocked bucket");
});

test("WARN/ERR pinned buffer keeps newest 25 and survives the 200-line rolling cap", () => {
  const sandbox = {
    window: {}, console, Date, Number, String, Math, JSON, Object, Array, Set, Promise,
    sessionStorage: (() => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; })()
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "app-ui-terminal-buffer.js"), "utf8"), sandbox);
  const TB = sandbox.window.AppUiTerminalBuffer;
  assert.equal(TB.MAX_PINNED, 25);
  for (let i = 0; i < 30; i++) TB.push({ tag: "WARN", message: `warn ${i}`, level: "warn", ts: `t${i}` });
  assert.equal(TB.count(), 30, "ring keeps all 30 unique warnings under its 200 cap");
  const pinned = TB.pinnedWarnings();
  assert.equal(pinned.length, 25, "separate pinned buffer caps at 25 lines");
  assert.equal(pinned[0].message, "warn 5", "oldest pinned warning rolls off");
  assert.equal(pinned[pinned.length - 1].message, "warn 29");
  assert.match(fs.readFileSync(path.join(root, "app-ui-status.js"), "utf8"), /function trimTerminalLogs\(\)/);
});
