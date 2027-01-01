"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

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

test("v1.9.4 version label and bundle cache bust are present", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const plan = JSON.parse(fs.readFileSync(path.join(root, "scripts", "app-build.json"), "utf8"));
  assert.ok(html.includes("Version: QuantEngine v2.0.10-quant"));
  assert.ok(html.includes(`app.bundle.js?v=${plan.version}`));
  assert.ok(fs.readFileSync(path.join(root, "quant-engine.js"), "utf8").includes('version: "2.0.10-quant"'));
  assert.ok(html.includes('id="playerStatsSyncProgress"'));
  assert.ok(/id="playerStatsSyncProgress"[^>]*aria-label="Player stats sync progress"[^>]*aria-valuenow="0"/.test(html));
});

test("terminal WARN ring collapses repeats anywhere in the ring", () => {
  const sandbox = { window: {}, console, Date, Number, String, Math, JSON, Object, Array, Set, Promise,
    sessionStorage: (() => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; })() };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "app-ui-terminal-buffer.js"), "utf8"), sandbox);
  const TB = sandbox.window.AppUiTerminalBuffer;
  TB.push({ tag: "WARN", message: "A", level: "warn" });
  TB.push({ tag: "WARN", message: "B", level: "warn" });
  TB.push({ tag: "WARN", message: "A", level: "warn" });
  assert.equal(TB.count(), 2, "non-tail repeat must not add a new unique entry");
  assert.equal(TB.byKey("WARN|warn|A").count, 2);
});

test("ESPN Common v3 guard skips a name hint and caches the negative lookup", async () => {
  const { QE, state, sandbox } = loadQuantEngine();
  const urls = [];
  sandbox.AbortController = AbortController;
  sandbox.setTimeout = setTimeout;
  sandbox.clearTimeout = clearTimeout;
  sandbox.URL = URL;
  sandbox.encodeURIComponent = encodeURIComponent;
  sandbox.fetch = async (url) => {
    urls.push(String(url));
    if (String(url).includes("/apis/common/v3/search")) return { ok: true, status: 200, json: async () => ({ items: [] }) };
    if (String(url).includes("/athletes/")) throw new Error("Common v3 must not be called for a name");
    return { ok: true, status: 200, json: async () => ({}) };
  };
  vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
  const EHO = sandbox.window.EspnHistoricalOdds;
  EHO.configure({
    getState: () => state, ratingStore: QE.ratingStore,
    canonicalTeamKey: QE.canonicalTeamKey, normalizeTeamKey: QE.normalizeTeamKey,
    canonicalPlayerKey: QE.canonicalPlayerKey, parseStatNumericValue: QE.parseStatNumericValue,
    recordPlayerStatSample: QE.recordPlayerStatSample, buildTeamAndPropFeatureStore: QE.buildTeamAndPropFeatureStore,
    log: () => {}
  });
  let outcome = null;
  const res = await EHO.refreshEspnSinglePlayer("Viggo Bjorck", "hockey", "NHL", "New York Rangers", "Viggo Bjorck", { onOutcome: (o) => { outcome = o; } });
  assert.equal(res, false);
  assert.equal(outcome, "skippedNoId");
  assert.equal(urls.some(u => /\/athletes\/Viggo/i.test(u) || /\/athletes\/[^/]*%20/.test(u)), false, "no player name may enter /athletes/{id}");
  const before = urls.length;
  const res2 = await EHO.refreshEspnSinglePlayer("Viggo Bjorck", "hockey", "NHL", "New York Rangers", "Viggo Bjorck", { onOutcome: (o) => { outcome = o; } });
  assert.equal(res2, false);
  assert.equal(outcome, "skippedNoId");
  assert.equal(urls.length, before, "negative lookup must skip repeat network calls in the same session");
});

test("sharp feed marks stale cached rows with a header instead of empty state", async () => {
  const W = await import(pathToFileURL(path.join(root, "sportsdata-worker", "index.mjs")).href);
  const S = await import(pathToFileURL(path.join(root, "sportsdata-worker", "store.mjs")).href);
  const NOW = 1798500000000;
  const old = { eventKey: "pinnacle:old", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "A", home: "H", startMs: NOW + 3600000, capturedAt: NOW - 600000, sourceQuoteAt: NOW - 600000, homeMl: -150, awayMl: 130 };
  const store = S.createMemoryStore({ sharp: [old] });
  const res = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed"), {}, { store, nowMs: NOW });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-feed-stale"), "true");
  const body = await res.json();
  assert.equal(body.stale, true);
  assert.equal(body.count, 1);
  assert.ok(body.ageMs >= 300000);
  const boot = await W.handleRequest(new Request("https://worker.test/v1/snapshot/boot"), {}, { store, nowMs: NOW });
  assert.equal(boot.status, 200);
  assert.equal(boot.headers.get("x-feed-stale"), "true");
  assert.equal((await boot.json()).stale, true);
});
