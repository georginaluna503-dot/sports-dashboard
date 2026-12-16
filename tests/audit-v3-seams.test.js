"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const FT = require("../forward-test.js");
const RA = require("../research-audit.js");
const U = require("../uncertainty.js");
const DF = require("../data-feeds.js");
const BM = require("../betting-math.js");
const SEED = require("../espn-archive-seed.js");
const { loadAppUi, waitReady, settle } = require("./app-ui-harness.js");

test("real ESPN seed game flows through forward log into a verified audit bundle", () => {
  const rec = (SEED.records || []).find(r => r && r.eventId && Number.isFinite(Number(r.homeScore)) && Number.isFinite(Number(r.awayScore)) && Number(r.homeScore) !== Number(r.awayScore));
  assert.ok(rec, "seed must contain a completed non-tied game");
  const kickoffAt = Number(rec.startTimestamp);
  const predictionAt = kickoffAt - 6 * 3600000;
  const params = FT.freezeParams({
    bbWeight: 0.25, minEdge: 2, kellyMult: 0.25, engineVersion: "1.7.0-quant",
    calibrationTemp: 0.98, calibrationBias: 0.01, engineFingerprint: "a".repeat(64)
  });
  const log = FT.createLog({ params, now: predictionAt });
  const added = FT.appendCandidates(log, [{
    eventId: String(rec.eventId), league: rec.league, sport: rec.sport, matchup: rec.matchup,
    side: "HOME", modelProbability: 0.61, marketProbability: 0.55,
    kickoffAt, predictionAt, quoteBook: "ESPN consensus", homeOdds: -130, awayOdds: 110,
    sourceQuoteAt: predictionAt - 1500, source: "ESPN public feed"
  }], { now: predictionAt, params });
  assert.equal(added.added, 1);
  assert.equal(FT.verifyLog(log).valid, true);
  assert.equal(log.paramsFrozen.calibrationTemp, 0.98);
  assert.equal(log.paramsFrozen.calibrationBias, 0.01);
  assert.equal(log.paramsFrozen.engineFingerprint, "a".repeat(64));
  const games = [{
    id: String(rec.eventId), espnEventId: String(rec.eventId), completed: true,
    homeScore: Number(rec.homeScore), awayScore: Number(rec.awayScore), endTimestamp: kickoffAt + 3 * 3600000
  }];
  const ev = FT.evaluateLog(log, games);
  assert.equal(ev.settled, 1);
  const bundle = FT.buildAuditBundle(log, games, { engineVersion: "1.7.0-quant" }, { forwardSummary: ev }, { now: kickoffAt + 4 * 3600000 });
  assert.equal(bundle.schema, "sports-research-audit-v1");
  assert.equal(bundle.records.length, 1);
  assert.equal(bundle.evaluation.accepted, 1);
  assert.equal(bundle.evaluation.rejected.length, 0);
  assert.equal(bundle.records[0].outcome, Number(rec.homeScore) > Number(rec.awayScore) ? 1 : 0);
  assert.equal(bundle.settings.forwardFrozenParams.engineFingerprint, "a".repeat(64));
  const verified = RA.verifyBundle(bundle);
  assert.equal(verified.valid, true, verified.errors.join(", "));
  assert.equal(RA.replayBundle(bundle).accepted, 1);
});

test("sampleGate combines count floor with power gate and keeps legacy output", () => {
  const legacy = U.sampleGate(12, 30);
  assert.equal(legacy.passed, false);
  assert.equal(legacy.text, "SMALL (n=12/30)");
  const low = U.returnsPowerGate(Array.from({ length: 10 }, (_, i) => (i % 2 ? 0.9 : -0.9)), { minN: 100, targetEffect: 0.02 });
  assert.equal(low.passed, false);
  const gated = U.sampleGate(10, 100, { powerGate: low });
  assert.equal(gated.passed, false);
  assert.match(gated.text, /power FAILED/);
  const big = U.returnsPowerGate(Array.from({ length: 120 }, (_, i) => (i % 2 ? 0.06 : -0.02)), { minN: 100, targetEffect: 0.02 });
  assert.equal(big.passed, true);
  const ok = U.sampleGate(120, 100, { powerGate: big });
  assert.equal(ok.passed, true);
  assert.match(ok.text, /^OK \(n=120\/100, power PASSED/);
  const countOnly = U.sampleGate(120, 100, { powerGate: { ...big, passed: false } });
  assert.equal(countOnly.passed, false, "power failure must block an otherwise large sample");
});

test("hydrateSummaryMetrics reads PIT summary features back for completed games only", async () => {
  const summary = {
    header: { competitions: [{ competitors: [
      { homeAway: "home", team: { id: "1" }, score: "2" },
      { homeAway: "away", team: { id: "2" }, score: "1" }
    ] }] },
    boxscore: { teams: [
      { team: { id: "1" }, statistics: [{ name: "expectedGoals", displayValue: "2.15" }, { name: "totalShots", displayValue: "14" }] },
      { team: { id: "2" }, statistics: [{ name: "expectedGoals", displayValue: "0.84" }, { name: "totalShots", displayValue: "8" }] }
    ] }
  };
  const stored = await DF.recordSummaryMetrics("pit-complete", summary, "soccer");
  assert.ok(stored && stored.homeExpectedGoals === 2.15);
  const games = [
    { id: "pit-complete", sport: "soccer", completed: true },
    { id: "pit-complete", sport: "basketball", completed: true },
    { id: "pit-complete", sport: "soccer", completed: false }
  ];
  const hydrated = await DF.hydrateSummaryMetrics(games);
  assert.equal(hydrated, 1, "only the completed game with matching sport is hydrated");
  assert.equal(games[0].advancedSummary.homeExpectedGoals, 2.15);
  assert.equal(games[0].advancedSummarySource, "pit-summary-store-readback");
  assert.equal(games[1].advancedSummary, undefined);
  assert.equal(games[2].advancedSummary, undefined);
  const existing = { id: "pit-complete", sport: "soccer", completed: true, advancedSummary: { homeExpectedGoals: 1.5 } };
  await DF.hydrateSummaryMetrics([existing]);
  assert.equal(existing.advancedSummary.homeExpectedGoals, 1.5, "existing hydrated features must not be overwritten");
});

test("dashboard seams: freeze captures calibration/fingerprint, wrapper passes marketProb, duplicates are silent", async () => {
  const app = loadAppUi();
  assert.equal(await waitReady(app), true);
  await settle(20);
  const { sandbox } = app;
  const state = sandbox.__QUANT_STATE__;
  sandbox.QuantEngine.ratingStore.calibration.probCal = {
    sampleCount: 40, temp: 1.4, bias: 0.1,
    evaluationScope: "out-of-sample-chronological-holdout", sampleGate: { passed: true }
  };
  const params = sandbox.AppUiResearch.currentFreezeParams(state, sandbox.ForwardTest);
  assert.ok(Number.isFinite(params.calibrationTemp) && params.calibrationTemp !== 1, "active calibration temp is frozen");
  assert.ok(Number.isFinite(params.calibrationBias) && params.calibrationBias !== 0, "active calibration bias is frozen");
  assert.match(params.engineFingerprint || "", /^[0-9a-f]{64}$/);

  const wrapped = sandbox.QuantEngine.quantKellySizing(0.75, -110, 0.12, 0.25, 0.5);
  const direct = BM.quantKellySizing(0.75, -110, 0.12, 0.25, 0.5);
  assert.equal(wrapped.marketProb, 0.5, "QuantEngine wrapper must forward marketProb to betting math");
  assert.equal(wrapped.pSizing, direct.pSizing);
  assert.equal(wrapped.kellyPct, direct.kellyPct);

  state.terminalLogs = [];
  state.forwardLog = null;
  const now = Date.now();
  state._lastEvaluatedMarkets = [{
    id: "seam-1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
    startTimestamp: now + 3600000, statusState: "pre", completed: false,
    mlHomeProb: 0.62, nvHome: 0.55, effHomeMl: -150, effAwayMl: 130,
    sourceQuoteAt: null, bookName: "ESPN consensus"
  }];
  assert.equal(sandbox.AppUiResearch.capture(now), 1);
  assert.equal(sandbox.AppUiResearch.capture(now), 0, "already-frozen game is not appended twice");
  assert.equal(state.forwardLog.records.length, 1);
  assert.equal(state.forwardLog.records[0].quote.providerTimestamp, null, "unverified quote stays honestly null");
  assert.equal(state.forwardLog.records[0].quote.providerTimeVerified, false);
  assert.equal((state.terminalLogs || []).some(l => /duplicate-game-decision|Skipped .*forward capture/.test(String(l && l.message || ""))), false, "repeat refresh must not warn about already-frozen games");
});
