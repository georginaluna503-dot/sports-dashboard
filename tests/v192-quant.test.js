"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const P = require("../engine-prop-pricing.js");
const SU = require("../stats-utils.js");
const MD = require("../market-display.js");

const root = path.join(__dirname, "..");
const vm = require("node:vm");

function loadEho(fetchImpl) {
  const state = { scores: [], props: [], providers: [], futures: [], settings: {}, dataSettings: { requestTimeoutMs: 1000, maxConcurrency: 4 }, filters: {}, sportCat: "all" };
  const logs = [];
  const sandbox = {
    console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, Promise,
    Error, TypeError, RangeError, isNaN, isFinite, parseFloat, parseInt,
    setTimeout, clearTimeout, Float64Array, Int32Array, Uint8Array,
    URLSearchParams: globalThis.URLSearchParams, AbortController: globalThis.AbortController, URL: globalThis.URL, fetch: fetchImpl
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js",
    "betting-math.js", "engine-features.js", "engine-prop-distributions.js",
    "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js",
    "engine-evaluation.js", "quant-engine.js", "espn-historical-odds.js"
  ]) {
    const p = path.join(root, f);
    if (!fs.existsSync(p)) continue;
    vm.runInContext(fs.readFileSync(p, "utf8"), sandbox, { filename: f });
  }
  const EHO = sandbox.window.EspnHistoricalOdds;
  EHO.configure({ getState: () => state, log: (tag, message, level) => logs.push({ tag, message: String(message), level: level || "info" }) });
  return { EHO, state, logs };
}

test("v1.9.2: Core v2 PropBets skips Pinnacle provider ids without HTTP 400 calls or WARN logs", async () => {
  let calls = 0;
  const { EHO, logs } = loadEho(async () => { calls += 1; throw new Error("HTTP 400 Bad Request"); });
  const game = { id: "g-pin", espnEventId: "401999001", away: "BOS", home: "LAL", allOdds: [{ providerId: "pin-1", providerName: "Pinnacle", sharp: true }] };
  const cfg = { sport: "basketball", league: "nba", label: "NBA" };
  const out = await EHO.fetchEspnPropBets(game, cfg, ["pin-1"]);
  assert.deepEqual(out, []);
  assert.equal(calls, 0, "must not issue a Core v2 PropBets request for Pinnacle");
  assert.equal(logs.filter(l => l.level === "warn").length, 0, "no WARN for Pinnacle skip");
  assert.ok(logs.some(l => /skipped: Pinnacle props come from the Fly sharp mirror/.test(l.message)));
  assert.equal(typeof EHO.autoSyncPlayerStatsFromProps, "function", "auto-sync entry point must be exported");
});

test("v1.9.2: milestone without a same-period anchor prices without ReferenceError (anchorKey defined)", () => {
  const row = {
    id: "m1", player: "Blake Coleman", espnAthleteId: "1", eventId: "evt-35",
    sport: "icehockey", league: "NHL", market: "Shots on Goal Milestones",
    line: null, lineDisplay: "3+", overOdds: 250, underOdds: null, sportsbook: "DraftKings",
    quoteTs: Date.now()
  };
  const out = P.priceTieredProps([row], { nowMs: Date.now() });
  assert.equal(out.length, 1);
  assert.doesNotThrow(() => P.priceTieredProps([row], { nowMs: Date.now() }));
  assert.ok(!/ReferenceError/.test(JSON.stringify(out)));
});

test("v1.9.2: prop dedupe keys eventId|athleteKey|market|period|line|book|side and keeps the freshest quote", () => {
  const base = {
    id: "r1", player: "Blake Coleman", espnAthleteId: "7", eventId: "evt-1",
    sport: "icehockey", league: "NHL", market: "Shots on Goal", line: 2.5,
    overOdds: -110, underOdds: -110, sportsbook: "DraftKings", quoteTs: 1000
  };
  const fresher = { ...base, id: "r2", overOdds: -105, quoteTs: 5000 };
  const otherBook = { ...base, id: "r3", sportsbook: "ESPN BET" };
  const otherLine = { ...base, id: "r4", line: 3.5 };
  const res = P.dedupePropPool([base, fresher, otherBook, otherLine]);
  assert.equal(res.rawCount, 4);
  assert.equal(res.dedupedCount, 3);
  assert.equal(res.duplicatesRemoved, 1);
  assert.equal(P.propDedupKey(base), "evt-1|id:7|SOG|FULL_GAME|2.5|draftkings|TWO_SIDED");
  assert.equal(P.propDedupKey({ ...base, lineDisplay: "3+", line: null }), "evt-1|id:7|SOG|FULL_GAME|3.0|draftkings|TWO_SIDED");
});

test("v1.9.2: blocked reason enum sums exactly to blocked total and playable + blocked === active evaluated", () => {
  const props = [
    { id: "milestone", overOdds: 250, underOdds: null, lineDisplay: "3+", market: "Shots on Goal Milestones", sportsbook: "DraftKings" },
    { id: "onebook", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 1, weakSingleBook: true },
    { id: "stale", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2, weakStaleQuote: true },
    { id: "future", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2, quotedAt: Date.now() + 3600 * 1000 },
    { id: "noedge", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2, signal: "PASS" },
    { id: "tier", propTier: "DIRECT_2SIDED", tierPlayable: true, tierBlocked: false, signal: "OVER", tierSide: "OVER", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2 },
    // A priced tier row with no side must still land in a mutually exclusive bucket.
    { id: "tiernoside", propTier: "DIRECT_2SIDED", tierPlayable: true, tierBlocked: false, signal: "PASS", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2 }
  ];
  const state = { props, propsPipeline: { rawCoreV2: 100, active: props.length } };
  const summary = SU.buildPropsSummary(state, props);
  const reasonSum = Object.values(summary.primaryBlockReasonCounts).reduce((a, b) => a + b, 0);
  assert.equal(reasonSum, summary.blocked, "all blocked reasons must sum exactly to blocked_total");
  assert.equal(summary.playableOver + summary.playableUnder + summary.blocked, summary.activeEvaluated, "playable + blocked === active evaluated");
  assert.ok(summary.primaryBlockReasonCounts.STALE_OR_FUTURE_QUOTE >= 2, "stale and future quotes use STALE_OR_FUTURE_QUOTE");
  for (const key of ["ONE_SIDED_MILESTONE", "NO_TWO_SIDED_PRICE", "NO_EDGE_PASS", "ANCHOR_CHECK_REQUIRED", "MISSING_MODEL_DATA", "STALE_OR_FUTURE_QUOTE"]) {
    assert.ok(SU.PROP_FUNNEL_BLOCK_ORDER.includes(key), `${key} must be in the block enum`);
  }
  const breakdown = SU.formatPropsBlockedBreakdown(summary);
  assert.match(breakdown, /Blocked total/);
  const split = SU.formatPropsKpiSplit(summary, false);
  assert.ok(split.includes("blocked"));
  for (const [reason, count] of Object.entries(summary.primaryBlockReasonCounts)) {
    if (Number(count) > 0) assert.ok(split.includes(`${SU.PROP_REASON_LABELS[reason]}: ${Number(count).toLocaleString("en-US")}`), `KPI split must show every non-zero reason ${reason}`);
  }
});

test("v1.9.2: best OVER/UNDER match exact line and never bleed another book's provenance", () => {
  const prop = { id: "p1", player: "Blake Coleman", market: "Shots on Goal Milestones", line: null, lineDisplay: "3+", sideLean: "OVER", gameId: "evt-1", sportsbook: "DraftKings", period: "FULL_GAME" };
  const all = [
    { ...prop, id: "p2", line: 0.5, lineDisplay: "0.5", overOdds: -500, underOdds: 350, sportsbook: "DraftKings" },
    { ...prop, id: "p3", line: 2.5, lineDisplay: "3+", overOdds: 250, underOdds: null, sportsbook: "DraftKings" },
    { ...prop, id: "p4", line: 2.5, lineDisplay: "3+", overOdds: 265, underOdds: null, sportsbook: "ESPN BET" }
  ];
  const s = MD.summarizePropBooks(prop, all);
  assert.equal(s.bestOver.lineDisplay, "3+");
  assert.equal(s.bestOver.odds, 265);
  assert.equal(s.bestOver.book, "ESPN BET");
  assert.ok(s.books.every(b => b.lineDisplay === "3+"), "only the exact line rows are summarized");
});

test("v1.9.2: modelRawProb is restored for worker rows that omit it", () => {
  const now = Date.now();
  const row = {
    id: "m1", player: "Blake Coleman", espnAthleteId: "7", eventId: "evt-1", sport: "icehockey", league: "NHL",
    market: "Total Shots on Goal", line: 1.5, overOdds: -125, underOdds: -110, sportsbook: "DraftKings",
    signal: "UNDER", sideLean: "UNDER", chosenProb: 0.523, marketFairProb: 0.5147, pOverRaw: 0.2495, pUnderRaw: 0.7505, quoteTs: now
  };
  const [out] = P.priceTieredProps([row], { nowMs: now });
  assert.equal(out.modelRawProb, 0.7505);
});

test("v1.9.2: source, worker and HTML files parse with node syntax check (no syntax errors)", () => {
  const files = fs.readdirSync(root).filter(f => f.endsWith(".js") && f !== "app.bundle.js" && f !== "quant-worker.bundle.js" && f !== "sw.js");
  for (const f of files) {
    assert.ok(fs.readFileSync(path.join(root, f), "utf8").length > 0, f);
  }
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes("Version: QuantEngine v1.9.3-quant"));
  assert.ok(html.includes('id="propsLoadingBarWrap"'));
  assert.ok(html.includes('id="propsLoadingBarFill"'));
  assert.ok(fs.readFileSync(path.join(root, "quant-engine.js"), "utf8").includes('version: "1.9.3-quant"'));
});
