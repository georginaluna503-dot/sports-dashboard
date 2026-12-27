"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadEho(fetchImpl, { now }) {
  const state = {
    scores: [], props: [], providers: [], futures: [],
    settings: {}, dataSettings: { requestTimeoutMs: 1000, maxConcurrency: 4 }, filters: {}, sportCat: "all"
  };
  const RealDate = Date;
  class FakeDate extends RealDate {
    static now() { return now.value; }
  }
  const logs = [];
  const sandbox = {
    console, Math, Date: FakeDate, Number, String, Array, Object, Map, Set, RegExp, JSON, Promise,
    Error, TypeError, RangeError, isNaN, isFinite, parseFloat, parseInt,
    setTimeout, clearTimeout, Float64Array, Int32Array, Uint8Array,
    URLSearchParams: globalThis.URLSearchParams, AbortController: globalThis.AbortController, URL: globalThis.URL,
    fetch: fetchImpl
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js",
    "betting-math.js", "props.js", "engine-features.js", "engine-prop-distributions.js",
    "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js",
    "engine-evaluation.js", "quant-engine.js", "espn-historical-odds.js"
  ]) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    vm.runInContext(fs.readFileSync(p, "utf8"), sandbox, { filename: f });
  }
  const EHO = sandbox.window.EspnHistoricalOdds;
  EHO.configure({
    getState: () => state,
    log: (tag, message, level) => logs.push({ tag, message: String(message), level: level || "info" })
  });
  return { EHO, state, logs };
}

test("HTTP 404 PropBets skips are cached per (event, book) for 1 hour without WARN spam", async () => {
  const now = { value: 1_800_000_000_000 };
  let calls = 0;
  const urls = [];
  const fetchImpl = async (url) => {
    calls += 1;
    urls.push(String(url));
    return {
      ok: false, status: 404, statusText: "Not Found",
      headers: { get: () => null },
      json: async () => ({})
    };
  };
  const { EHO, logs } = loadEho(fetchImpl, { now });
  const game = { id: "g1", espnEventId: "401893001", away: "BOS", home: "LAL" };
  const cfg = { sport: "basketball", league: "nba", label: "NBA" };

  const first = await EHO.fetchEspnPropBets(game, cfg, ["100"]);
  assert.deepEqual(first, []);
  assert.equal(calls, 1);
  assert.ok(urls[0].includes("/events/401893001/"), "404 must come from the event PropBets shard");
  const warnOnFirst = logs.filter(l => l.level === "warn" && /PropBets/.test(l.message));
  assert.equal(warnOnFirst.length, 0, "benign 404 must not log as WARN");

  // 30 minutes later: still inside the 1h cache, so no fetch and no new log.
  now.value += 30 * 60 * 1000;
  const beforeLogs = logs.length;
  const second = await EHO.fetchEspnPropBets(game, cfg, ["100"]);
  assert.deepEqual(second, []);
  assert.equal(calls, 1, "cached 404 must not be re-fetched within 1 hour");
  assert.equal(logs.length, beforeLogs, "cached 404 must not log again");

  // A different book on the same event is a different cache key.
  await EHO.fetchEspnPropBets(game, cfg, ["58"]);
  assert.equal(calls, 2, "cache is keyed by eventId and book");

  // After 61 minutes the cache entry expires and the shard is retried once.
  now.value += 31 * 60 * 1000;
  await EHO.fetchEspnPropBets(game, cfg, ["100"]);
  assert.equal(calls, 3, "404 cache must expire after 1 hour");
});

test("PropBets 404 cache boundary is strictly 1 hour", async () => {
  const now = { value: 1_800_000_000_000 };
  let calls = 0;
  const { EHO } = loadEho(async () => {
    calls += 1;
    return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
  }, { now });
  const game = { id: "g2", espnEventId: "401893002", away: "NYK", home: "CHI" };
  const cfg = { sport: "basketball", league: "nba", label: "NBA" };
  await EHO.fetchEspnPropBets(game, cfg, ["100"]);
  assert.equal(calls, 1);
  now.value += 60 * 60 * 1000 - 1;
  await EHO.fetchEspnPropBets(game, cfg, ["100"]);
  assert.equal(calls, 1, "59m59.999s is still cached");
  now.value += 2;
  await EHO.fetchEspnPropBets(game, cfg, ["100"]);
  assert.equal(calls, 2, "just past 60 minutes the skip is retried");
});
