const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Audit = require("../research-audit.js");

function record(i = 0) {
  const predictionAt = 1700000000000 + i * 86400000;
  return {
    id: "prediction-" + i,
    eventId: "event-" + i,
    engineVersion: "test-v1",
    predictionAt,
    kickoffAt: predictionAt + 60000,
    outcomeAvailableAt: predictionAt + 7200000,
    market: "moneyline-two-way",
    side: "HOME",
    modelProbability: 0.7,
    marketProbability: 0.5,
    outcome: 1,
    inputs: [{
      source: "stored-public-feed",
      availableAt: predictionAt - 2000,
      capturedAt: predictionAt - 1000
    }],
    quote: {
      eventId: "event-" + i,
      book: "test-book",
      market: "moneyline-two-way",
      synchronizedPair: true,
      homeOdds: -110,
      awayOdds: -110,
      capturedAt: predictionAt - 1000,
      providerTimestamp: predictionAt - 2000
    }
  };
}

test("valid frozen prediction passes provenance validation", () => {
  assert.deepEqual(Audit.validateRecord(record()), []);
});

test("invalid odds, quote identity, and outcome timing are rejected", () => {
  const odd = record();
  odd.quote.homeOdds = -99;
  odd.quote.awayOdds = 99;
  assert.ok(Audit.validateRecord(odd).includes("invalid-quote-pair"));
  const mismatch = record();
  mismatch.quote.eventId = "other-event";
  assert.ok(Audit.validateRecord(mismatch).includes("invalid-quote-pair"));
  const earlyOutcome = record();
  earlyOutcome.outcomeAvailableAt = earlyOutcome.kickoffAt;
  assert.ok(Audit.validateRecord(earlyOutcome).includes("invalid-outcome-availability"));
});

test("post-decision inputs and unknown provider age are rejected", () => {
  const r = record();
  r.inputs[0].capturedAt = r.predictionAt + 1;
  delete r.quote.providerTimestamp;
  const reasons = Audit.validateRecord(r);
  assert.ok(reasons.includes("post-decision-input"));
  assert.ok(reasons.includes("unknown-or-invalid-provider-time"));
});

test("stale and post-decision quotes are rejected and null options are safe", () => {
  const stale = record();
  stale.quote.providerTimestamp = stale.predictionAt - 1800001;
  assert.ok(Audit.validateRecord(stale).includes("stale-quote"));
  const late = record();
  late.quote.capturedAt = late.predictionAt + 1;
  assert.ok(Audit.validateRecord(late).includes("post-decision-or-missing-quote"));
  assert.deepEqual(Audit.validateRecord(record(), null), []);
  assert.equal(Audit.evaluate([record()], null).accepted, 1);
});

test("post-kickoff predictions cannot enter evaluation", () => {
  const r = record();
  r.predictionAt = r.kickoffAt;
  assert.equal(Audit.evaluate([r]).accepted, 0);
});

test("duplicate predictions do not inflate sample size", () => {
  const r = record();
  assert.equal(Audit.evaluate([r, r]).accepted, 1);
  const repeatedDecision = { ...record(), id: "prediction-other" };
  const result = Audit.evaluate([record(), repeatedDecision]);
  assert.equal(result.accepted, 1);
  assert.deepEqual(result.rejected[0].reasons, ["duplicate-event-decision"]);
  const first = record(0);
  const later = record(5);
  later.id = "prediction-later";
  later.eventId = first.eventId;
  later.quote.eventId = first.eventId;
  const crossDay = Audit.evaluate([first, later]);
  assert.equal(crossDay.accepted, 1);
  assert.equal(crossDay.dateBlocks, 1);
  assert.deepEqual(crossDay.rejected[0].reasons, ["duplicate-event-decision"]);
});

test("date clustering prevents repeated events from creating more date blocks", () => {
  const rows = Array.from({ length: 40 }, (_, i) => {
    const r = record();
    r.id = "p-" + i;
    r.eventId = "e-" + i;
    r.quote.eventId = r.eventId;
    return r;
  });
  const result = Audit.evaluate(rows);
  assert.equal(result.dateBlocks, 1);
  assert.equal(result.positiveBrierEvidence, false);
});

test("paired evaluation and bootstrap are deterministic", () => {
  const rows = Array.from({ length: 35 }, (_, i) => record(i));
  const a = Audit.evaluate(rows);
  const b = Audit.evaluate(rows);
  assert.deepEqual(a, b);
  assert.ok(a.pairedBrierImprovement > 0);
  assert.ok(a.pairedBrierImprovementCi95[0] > 0);
});

test("bundle reproduces evaluation offline", () => {
  const bundle = Audit.createBundle([record()], { kellyMult: 0 });
  assert.deepEqual(Audit.replayBundle(bundle), bundle.evaluation);
  assert.equal(bundle.settings.kellyMult, 0);
  assert.equal(bundle.release.researchReleaseReady, false);
  assert.equal(Audit.createBundle([record()], {}, null).release.researchReleaseReady, false);
  assert.throws(() => Audit.replayBundle({ ...bundle, schema: "other" }), /Unsupported audit bundle schema/);
  assert.throws(() => Audit.replayBundle({ schema: "sports-research-audit-v1" }), /bundle records must be an array/);
});

test("audit bundles carry a verifiable SHA-256 hash chain", () => {
  const bundle = Audit.createBundle([record(0), record(1)], { kellyMult: 0.25 }, {}, { minBlocks: 2 });
  assert.equal(bundle.hashChain.algorithm, "SHA-256");
  assert.equal(bundle.hashChain.recordCount, 2);
  assert.equal(bundle.hashChain.links.length, 2);
  assert.equal(bundle.hashChain.links[0].previousHash, Audit.GENESIS_HASH);
  assert.equal(bundle.hashChain.links[1].previousHash, bundle.hashChain.links[0].recordHash);
  assert.equal(bundle.hashChain.headHash, bundle.hashChain.links[1].recordHash);
  assert.equal(bundle.hashChain.bundleHash.length, 64);
  assert.equal(Audit.sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  const verified = Audit.verifyBundle(bundle);
  assert.equal(verified.valid, true);
  assert.equal(verified.chainValid, true);
  assert.equal(verified.evaluationMatches, true);
  assert.deepEqual(verified.errors, []);

  const tamperedRecord = JSON.parse(JSON.stringify(bundle));
  tamperedRecord.records[0].modelProbability = 0.99;
  const badRecord = Audit.verifyBundle(tamperedRecord);
  assert.equal(badRecord.valid, false);
  assert.ok(badRecord.errors.includes("record-0-hash-mismatch"));

  const tamperedSettings = JSON.parse(JSON.stringify(bundle));
  tamperedSettings.settings.kellyMult = 0.99;
  const badSettings = Audit.verifyBundle(tamperedSettings);
  assert.equal(badSettings.valid, false);
  assert.ok(badSettings.errors.includes("bundle-hash-mismatch"));

  const tamperedEval = JSON.parse(JSON.stringify(bundle));
  tamperedEval.evaluation.accepted = 99;
  assert.equal(Audit.verifyBundle(tamperedEval).valid, false);
  assert.equal(Audit.verifyBundle({ ...bundle, hashChain: null }).valid, false);
});

test("release gates do not imply readiness from model performance", () => {
  const gates = Audit.releaseGates({ commit: "a".repeat(40) });
  assert.equal(gates.researchReleaseReady, false);
  assert.ok(gates.missing.includes("liveReplayParityVerified"));
  assert.equal(Audit.releaseGates(null).researchReleaseReady, false);
  assert.ok(Audit.releaseGates(null).missing.includes("pinnedCommit"));
  const verified = {
    testsPassed: true, browserVerified: true, offlineReplayVerified: true,
    liveReplayParityVerified: true, riskControlsVerified: true,
    untouchedHoldoutVerified: true, marketProbabilityReproduced: true,
    provenanceReviewed: true, commit: "A".repeat(40)
  };
  assert.equal(Audit.releaseGates(verified).researchReleaseReady, true);
});

test("non-finite and non-JSON values cannot silently enter audit bundles", () => {
  assert.throws(() => Audit.createBundle([record()], { edge: NaN }));
  assert.throws(() => Audit.createBundle([record()], { edge: undefined }), /Non-JSON bundle value/);
  assert.throws(() => Audit.createBundle(null), /records must be an array/);
});

test("loads as a browser global without CommonJS", () => {
  const sandbox = { console, Math, Number, Array, Object, Set, Map, JSON };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(
    fs.readFileSync(path.join(__dirname, "..", "research-audit.js"), "utf8"),
    sandbox
  );
  assert.equal(typeof sandbox.ResearchAudit.evaluate, "function");
});

test("ledger adapter keeps valid provenance and rejects legacy picks without it", () => {
  const predictionAt = 1700000000000;
  const kickoffAt = predictionAt + 3600000;
  const outcomeAvailableAt = kickoffAt + 7200000;
  const good = {
    id: "led-mkt-1", type: "MARKET", status: "WIN", outcome: 1,
    eventId: "event-0", gameId: "game-0", engineVersion: "test-v1",
    predictionAt, kickoffAt, outcomeAvailableAt,
    side: "HOME", modelProb: 0.7, marketProbability: 0.5, odds: -110,
    quote: {
      eventId: "event-0", book: "test-book", market: "moneyline-two-way",
      synchronizedPair: true, homeOdds: -110, awayOdds: -110,
      capturedAt: predictionAt - 1000, providerTimestamp: predictionAt - 2000
    },
    inputs: [{ source: "test-book", availableAt: predictionAt - 2000, capturedAt: predictionAt - 1000 }]
  };
  const legacy = {
    id: "legacy-mkt", type: "MARKET", status: "LOSS", outcome: 0,
    gameId: "game-old", side: "HOME", modelProb: 0.6, odds: -110,
    createdAt: "2026-01-01T00:00:00Z"
  };
  const records = Audit.recordsFromLedger(
    [good, legacy, { id: "prop-1", type: "PROP", stakeUnits: 1 }],
    [],
    { now: outcomeAvailableAt + 1000 }
  );
  assert.equal(records.length, 2);
  assert.deepEqual(Audit.validateRecord(records[0]), []);
  assert.equal(records[0].modelProbability, 0.7);
  assert.equal(records[0].marketProbability, 0.5);
  assert.equal(records[0].outcome, 1);
  const legacyReasons = Audit.validateRecord(records[1]);
  for (const reason of ["missing-engineVersion", "missing-quote", "missing-input-provenance"]) {
    assert.ok(legacyReasons.includes(reason), `legacy pick must report ${reason}`);
  }
  const bundle = Audit.createLedgerBundle(
    [good, legacy], [], { kellyMult: 0 }, {}, { now: outcomeAvailableAt + 1000, minBlocks: 2 }
  );
  assert.equal(bundle.schema, "sports-research-audit-v1");
  assert.equal(bundle.settings.kellyMult, 0);
  assert.equal(bundle.evaluation.accepted, 1);
  assert.equal(bundle.evaluation.rejected.length, 1);
  assert.equal(bundle.release.researchReleaseReady, false);
  assert.deepEqual(Audit.replayBundle(bundle), bundle.evaluation);
});

test("ledger adapter derives settled outcome and outcome time from completed scores", () => {
  const base = record(0);
  const ledger = [{
    id: "led-score", type: "MARKET", status: "OPEN",
    eventId: "event-score", gameId: "event-score", engineVersion: "test-v1",
    predictionAt: base.predictionAt, kickoffAt: base.kickoffAt, side: "AWAY",
    modelProb: 0.4, marketProbability: 0.45, odds: 110,
    quote: { ...base.quote, eventId: "event-score" },
    inputs: base.inputs
  }];
  const scores = [{
    id: "event-score", espnEventId: "espn-score", completed: true, status: "Final",
    statusState: "post", homeScore: 100, awayScore: 110,
    startTimestamp: base.kickoffAt
  }];
  const now = base.outcomeAvailableAt + 5000;
  const records = Audit.recordsFromLedger(ledger, scores, { now });
  assert.equal(records[0].outcome, 1);
  assert.equal(records[0].outcomeAvailableAt, now);
  assert.deepEqual(Audit.validateRecord(records[0]), []);
});
