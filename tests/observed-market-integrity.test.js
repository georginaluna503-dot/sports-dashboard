/* observed-market-integrity-v1 */
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const MI = require("../market-integrity.js");

const now = 1800000000000;
function q(id, odds, ts = now - 1000, key = "event|ML|FULL|2WAY") {
  return { bookId: id, marketKey: key, sourceQuoteAt: ts, odds };
}

test("requires distinct real books and complete source-timed tuples", () => {
  assert.equal(MI.observedConsensus([
    q("a", [-110, -110]), q("a", [-105, -115])
  ], { now }), null);
  assert.equal(MI.observedConsensus([
    q("a", [-110, -110]), { ...q("b", [-110, -110]), sourceQuoteAt: null }
  ], { now }), null);
  assert.equal(MI.observedConsensus([
    q("a", [-110, -110]), { ...q("b", [-110, -110]), isSynthetic: true }
  ], { now }), null);
});

test("rejects different markets, stale tuples and timestamp skew", () => {
  assert.equal(MI.observedConsensus([
    q("a", [-110, -110]), q("b", [-110, -110], now - 1000, "other")
  ], { now }), null);
  assert.equal(MI.observedConsensus([
    q("a", [-110, -110]), q("b", [-110, -110], now - 180000)
  ], { now }), null);
  assert.equal(MI.observedConsensus([
    q("a", [-110, -110]), q("b", [-110, -110], now - 60000)
  ], { now }), null);
});

test("observed consensus conserves probability and reports provenance", () => {
  const result = MI.observedConsensus([
    q("a", [-110, -110]), q("b", [-105, -115])
  ], { now });
  assert.equal(result.bookCount, 2);
  assert.equal(result.isSynthetic, false);
  assert.equal(result.verifiedObserved, true);
  assert.ok(Math.abs(result.consensusProbs.reduce((a, b) => a + b, 0) - 1) < 1e-12);
  assert.deepEqual(result.bookIds, ["a", "b"]);
  assert.equal(result.sourceQuoteAt, now - 1000);
});

test("excludes null and Unspecified Book quotes from observed consensus", () => {
  const result = MI.observedConsensus([
    q("Pinnacle", [-110, -110]),
    q("DraftKings", [-108, -112]),
    q("Unspecified Book", [-105, -105]),
    { ...q("", [-105, -105]), book: null, providerName: null }
  ], { now });
  assert.ok(result, "two attributed books still form consensus");
  assert.deepEqual(result.bookIds, ["Pinnacle", "DraftKings"]);
  assert.equal(result.bookCount, 2);
  assert.ok(result.rejectedBookIds.includes("Unspecified Book"));
});

test("soccer requires a complete three-outcome tuple per book", () => {
  assert.equal(MI.observedConsensus([
    q("a", [150, -180]), q("b", [155, -185])
  ], { now, expectedOutcomes: 3 }), null);
  const result = MI.observedConsensus([
    q("a", [150, 230, -180]), q("b", [155, 225, -185])
  ], { now, expectedOutcomes: 3 });
  assert.equal(result.bookCount, 2);
  assert.equal(result.consensusProbs.length, 3);
  assert.ok(Math.abs(result.consensusProbs.reduce((a, b) => a + b, 0) - 1) < 1e-12);
});

test("malformed quotes, invalid odds and null options fail closed", () => {
  assert.equal(MI.observedConsensus([null, q("a", [-110, -110])], { now }), null);
  assert.equal(MI.observedConsensus([
    q("a", [-99, 100]), q("b", [-110, -110])
  ], { now }), null);
  assert.equal(MI.probability(-99), null);
  assert.equal(MI.probability(99), null);
  assert.equal(MI.probability(-100), 0.5);
  assert.equal(MI.probability(100), 0.5);
  assert.equal(MI.observedConsensus(null, null), null);
});

test("duplicate book quotes keep only the newest source timestamp", () => {
  const result = MI.observedConsensus([
    q("a", [-110, -110], now - 5000), q("a", [-150, 130], now - 1000),
    q("b", [-140, 120], now - 1000)
  ], { now });
  assert.equal(result.bookCount, 2);
  assert.ok(result.consensusProbs[0] < 0.6);
});

test("unknown age is unknown, never zero", () => {
  assert.equal(MI.sourceAgeMinutes(null, now), null);
  assert.equal(MI.sourceAgeMinutes(now + 1000, now), null);
  assert.equal(MI.sourceAgeMinutes(now - 60000, now), 1);
});

test("rejects negative-hold lines and decays latency by half-life", () => {
  const contaminated = q("bad", [110, 110]);
  const clean = q("good", [-110, -110]);
  assert.equal(MI.sanitizeMarketLines([contaminated, clean]).length, 1);
  assert.equal(MI.sanitizeMarketLines([contaminated, clean])[0].bookId, "good");
  assert.equal(MI.observedConsensus([contaminated, { ...contaminated, bookId: "bad2" }], { now }), null);
  assert.equal(MI.observedConsensus([contaminated, clean], { now }), null);
  assert.equal(MI.calculateLatencyHaircut(now - 30000, now, 30), 0.5);
  assert.equal(MI.calculateLatencyHaircut(now, now, 30), 1);
  assert.equal(MI.calculateLatencyHaircut(null, now, 30), 1);
  assert.equal(MI.calculateLatencyHaircut(now + 1000, now, 30), 1);
});

test("prop history requires strictly prior observation and availability", () => {
  const records = [
    { value: 10, eventId: "prior", observedAt: now - 10000, availableAt: now - 5000 },
    { value: 99, eventId: "target", observedAt: now - 10000, availableAt: now - 5000 },
    { value: 80, eventId: "future", observedAt: now + 1000, availableAt: now + 2000 },
    { value: 70, eventId: "late", observedAt: now - 10000, availableAt: now + 1000 },
    44
  ];
  assert.deepEqual(MI.priorHistory(records, now, "target"), [10]);
  assert.deepEqual(MI.priorHistory(records, null, "target"), []);
  assert.deepEqual(MI.priorHistory(null, now, "target"), []);
});

test("loads as a browser global without CommonJS", () => {
  const sandbox = { console, Math, Number, Array, Object, Set, Map, JSON, Date };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "..", "market-integrity.js"), "utf8"),
    sandbox
  );
  assert.equal(typeof sandbox.MarketIntegrity.observedConsensus, "function");
});
