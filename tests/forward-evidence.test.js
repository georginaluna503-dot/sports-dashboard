"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const FT = require("../forward-test.js");
const { validatePreregistration, validateReportEvidence, validateEvidencePair } = require("../scripts/check-calibration-report.js");
const { loadAppUi, waitReady, settle } = require("./app-ui-harness.js");

const root = path.join(__dirname, "..");
const report = JSON.parse(fs.readFileSync(path.join(root, "reports", "calibration-report.json"), "utf8"));

function buildLog(specs, now) {
  const params = FT.freezeParams({ bbWeight: 0.25, minEdge: 2, kellyMult: 0.25, engineVersion: "1.7.0-quant" });
  const log = FT.createLog({ params, now });
  const candidates = specs.map(s => ({
    eventId: s.eventId,
    sport: "basketball",
    league: "NBA",
    matchup: `${s.eventId} away @ ${s.eventId} home`,
    side: s.side || "HOME",
    modelProbability: s.modelProbability ?? 0.6,
    marketProbability: s.marketProbability ?? 0.55,
    kickoffAt: now + 3600000,
    predictionAt: now,
    quoteBook: "ESPN BET",
    homeOdds: s.homeOdds ?? -150,
    awayOdds: s.awayOdds ?? 130,
    sourceQuoteAt: now - 1000,
    source: "ESPN public feed"
  }));
  const added = FT.appendCandidates(log, candidates, { now, params });
  assert.equal(added.added, specs.length);
  return log;
}

test("forward evaluateLog settles flat 1u record and CLV from frozen and closing odds", () => {
  const now = 1800000000000;
  const log = buildLog([
    { eventId: "g-win", homeOdds: -150, awayOdds: 130 },
    { eventId: "g-loss", homeOdds: 120, awayOdds: -140 }
  ], now);
  const games = [
    { id: "g-win", completed: true, homeScore: 110, awayScore: 100, closeHomeMl: -200, closeAwayMl: 170 },
    { id: "g-loss", completed: true, homeScore: 90, awayScore: 100, closeHomeMl: 100, closeAwayMl: -120 }
  ];
  const ev = FT.evaluateLog(log, games);
  assert.equal(ev.settled, 2);
  assert.equal(ev.pushes, 0);
  assert.equal(ev.wins, 1);
  assert.equal(ev.losses, 1);
  assert.equal(ev.winRate, 0.5);
  assert.equal(ev.flatStake.stakeUnitsPerBet, 1);
  assert.equal(ev.flatStake.pricedBets, 2);
  assert.equal(ev.flatStake.wins, 1);
  assert.equal(ev.flatStake.losses, 1);
  // Win at -150 = +0.6667u, loss at +120 = -1u => -0.3333u over 2u staked.
  assert.ok(Math.abs(ev.flatProfitUnits - (-0.3333)) < 1e-4, `profit ${ev.flatProfitUnits}`);
  assert.ok(Math.abs(ev.flatRoiPct - (-16.67)) < 0.02, `ROI ${ev.flatRoiPct}`);
  assert.equal(ev.clv.n, 2);
  assert.equal(ev.clv.closingAvailable, true);
  // g-win: taken -150 (0.6) vs close -200 (0.6667) => +6.67pp implied.
  // g-loss: taken +120 (0.4545) vs close +100 (0.5) => +4.55pp implied.
  const expectedClv = ((2 / 3 - 0.6) + (0.5 - 100 / 220)) / 2 * 100;
  assert.ok(Math.abs(ev.avgClvPct - expectedClv) < 0.01, `CLV ${ev.avgClvPct} vs ${expectedClv}`);
  assert.ok(ev.clv.ciLow !== null && ev.clv.ciHigh !== null);
});

test("forward evaluation maps away-side odds and leaves CLV null when closing odds are missing", () => {
  const now = 1800000000000;
  const log = buildLog([
    { eventId: "away-win", side: "AWAY", homeOdds: -150, awayOdds: 130 },
    { eventId: "no-close", side: "HOME", homeOdds: -110, awayOdds: -110 }
  ], now);
  const games = [
    { id: "away-win", completed: true, homeScore: 95, awayScore: 101, closeHomeMl: -160, closeAwayMl: 140 },
    { id: "no-close", completed: true, homeScore: 100, awayScore: 99 }
  ];
  const ev = FT.evaluateLog(log, games);
  assert.equal(ev.wins, 2);
  assert.equal(ev.losses, 0);
  // Away win at +130 = +1.3u, home win at -110 = +0.9091u => +2.2091u over 2u.
  assert.ok(Math.abs(ev.flatProfitUnits - 2.2091) < 1e-4, `profit ${ev.flatProfitUnits}`);
  assert.equal(ev.clv.n, 1, "only the game with closing odds contributes to CLV");
  // Away taken +130 (0.4348) vs close +140 (0.4167) => -1.81pp implied.
  assert.ok(Math.abs(ev.avgClvPct - (100 / 240 - 100 / 230) * 100) < 0.01, `CLV ${ev.avgClvPct}`);

  const noCloseLog = buildLog([{ eventId: "only-no-close", homeOdds: -120, awayOdds: 100 }], now);
  const noCloseEv = FT.evaluateLog(noCloseLog, [
    { id: "only-no-close", completed: true, homeScore: 101, awayScore: 90 }
  ]);
  assert.equal(noCloseEv.clv.closingAvailable, false);
  assert.equal(noCloseEv.clv.n, 0);
  assert.equal(noCloseEv.clv.meanPct, null);
  assert.equal(noCloseEv.avgClvPct, null);
});

test("evidence status only says PROVEN EDGE when paired games >= 500, Brier CI > 0, and CLV CI > 0", () => {
  const goodClv = { n: 400, low: 0.002, high: 0.02, mean: 0.01 };
  const goodBrier = { low: 0.004, high: 0.01, mean: 0.006 };
  const belowFloor = FT.classifyEvidence({ pairedGames: 167, brierImprovement: goodBrier, clv: goodClv });
  assert.equal(belowFloor.status, "NO PROVEN EDGE");
  assert.equal(belowFloor.proven, false);
  assert.ok(belowFloor.reasons.some(r => /167\/500/.test(r)));

  const includesZero = FT.classifyEvidence({ pairedGames: 500, brierImprovement: { low: -0.003, high: 0.006, mean: 0.001 }, clv: goodClv });
  assert.equal(includesZero.status, "NO PROVEN EDGE");
  assert.equal(includesZero.proven, false);
  assert.ok(includesZero.reasons.some(r => /includes zero/.test(r)));

  const negativeEdge = FT.classifyEvidence({ pairedGames: 550, brierImprovement: { low: -0.02, high: -0.01, mean: -0.015 }, clv: goodClv });
  assert.equal(negativeEdge.status, "NO PROVEN EDGE");
  assert.equal(negativeEdge.proven, false);
  assert.ok(negativeEdge.reasons.some(r => /trails the market/.test(r)));

  const missingClv = FT.classifyEvidence({ pairedGames: 500, brierImprovement: goodBrier });
  assert.equal(missingClv.proven, false);
  assert.ok(missingClv.reasons.some(r => /CLV 95% CI unavailable/.test(r)));

  const clvIncludesZero = FT.classifyEvidence({ pairedGames: 500, brierImprovement: goodBrier, clv: { n: 400, low: -0.001, high: 0.006, mean: 0.002 } });
  assert.equal(clvIncludesZero.proven, false);
  assert.ok(clvIncludesZero.reasons.some(r => /CLV 95% CI/.test(r)));

  const oneShort = FT.classifyEvidence({ pairedGames: 499, brierImprovement: goodBrier, clv: goodClv });
  assert.equal(oneShort.proven, false);

  const passed = FT.classifyEvidence({ pairedGames: 500, brierImprovement: goodBrier, clv: goodClv });
  assert.equal(passed.status, "PROVEN EDGE");
  assert.equal(passed.proven, true);
  assert.equal(passed.clvPositive, true);
  assert.equal(passed.remainingGames, 0);
  assert.deepEqual(passed.reasons, []);
});

test("committed calibration report carries honest evidence and check script rejects false proven claims", () => {
  assert.ok(report.evidence, "report must contain evidence");
  assert.equal(report.evidence.minGames, 500);
  assert.equal(report.evidence.pairedGames, report.dataset.pairedGames);
  assert.equal(report.evidence.status, "NO PROVEN EDGE");
  assert.equal(report.evidence.proven, false);
  assert.deepEqual(validateReportEvidence(report), []);

  const clone = (obj) => JSON.parse(JSON.stringify(obj));
  const missing = clone(report);
  delete missing.evidence;
  assert.ok(validateReportEvidence(missing).some(f => /Missing report\.evidence/.test(f)));

  const forged = clone(report);
  forged.evidence.status = "PROVEN EDGE";
  forged.evidence.proven = true;
  const forgedFailures = validateReportEvidence(forged);
  assert.ok(forgedFailures.some(f => /PROVEN EDGE/.test(f)));
  assert.ok(forgedFailures.some(f => /contradicts/.test(f)));

  const underFloor = clone(report);
  underFloor.dataset.pairedGames = 480;
  underFloor.separateBacktests.pairedN = 480;
  underFloor.evidence.pairedGames = 480;
  underFloor.evidence.remainingGames = 20;
  underFloor.evidence.sampleGatePassed = false;
  underFloor.evidence.status = "PROVEN EDGE";
  underFloor.evidence.proven = true;
  const underFailures = validateReportEvidence(underFloor);
  assert.ok(underFailures.some(f => /480\/500/.test(f)));

  const passedReport = {
    dataset: { pairedGames: 500 },
    clvEvidence: { n: 400, mean: 0.01, ciLow: 0.002, ciHigh: 0.02 },
    separateBacktests: { pairedN: 500, informedVsMarket: { brierImprovement: { low: 0.004, high: 0.02, mean: 0.012 } } },
    evidence: {
      status: "PROVEN EDGE", proven: true, pairedGames: 500, minGames: 500, remainingGames: 0,
      sampleGatePassed: true, ciExcludesZero: true, positiveEdge: true,
      brierImprovementMean: 0.012, brierImprovementCiLow: 0.004, brierImprovementCiHigh: 0.02,
      clvCiLow: 0.002, clvCiHigh: 0.02, clvPositive: true, reasons: []
    }
  };
  assert.deepEqual(validateReportEvidence(passedReport), []);
  const staleStatus = clone(passedReport);
  staleStatus.evidence.status = "NO PROVEN EDGE";
  staleStatus.evidence.proven = false;
  assert.ok(validateReportEvidence(staleStatus).some(f => /does not mark PROVEN EDGE/.test(f)));
  assert.ok(validateEvidencePair(report, passedReport).some(f => /Evidence drift/.test(f)));
});

test("evidence preregistration freezes the gate and forbids retuning on the evaluation report", () => {
  const prereg = JSON.parse(fs.readFileSync(path.join(root, "reports", "evidence-preregistration.json"), "utf8"));
  assert.deepEqual(validatePreregistration(prereg), []);
  assert.equal(prereg.sampleFloor, report.evidence.minGames);
  assert.equal(prereg.allowRetuningOnCurrentReport, false);
  const bad = { ...prereg, allowRetuningOnCurrentReport: true };
  assert.ok(validatePreregistration(bad).some(f => /forbid retuning/i.test(f)));
  assert.ok(validatePreregistration({ ...prereg, sampleFloor: 100 }).some(f => /sample floor/i.test(f)));
});

test("dashboard report and forward box render record, CLV, sample progress and NO PROVEN EDGE", async () => {
  const app = loadAppUi({
    fetch: async (url) => {
      const u = String(url);
      if (u.includes("calibration-report.json")) {
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => report, text: async () => JSON.stringify(report) };
      }
      return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}), text: async () => "" };
    }
  });
  assert.equal(await waitReady(app), true);
  await settle(30);
  const { sandbox } = app;
  const state = sandbox.__QUANT_STATE__;
  assert.match(app.getEl("calibrationReportBox").innerHTML, /EVIDENCE: NO PROVEN EDGE/);
  assert.match(app.getEl("calibrationReportBox").innerHTML, new RegExp(`${report.evidence.pairedGames}/${report.evidence.minGames} paired games`));
  assert.doesNotMatch(app.getEl("calibrationReportBox").innerHTML, />PROVEN EDGE</);

  const now = Date.now();
  state.forwardLog = null;
  state._lastEvaluatedMarkets = [{
    id: "fwd-ev-ui-1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
    startTimestamp: now + 3600000, statusState: "pre", completed: false,
    mlHomeProb: 0.62, nvHome: 0.55, effHomeMl: -150, effAwayMl: 130,
    sourceQuoteAt: now - 2000, bookName: "ESPN BET"
  }];
  assert.equal(sandbox.AppUiResearch.capture(now), 1);
  const kickoff = state.forwardLog.records[0].kickoffAt;
  state.scores = [{
    id: "fwd-ev-ui-1", completed: true, statusState: "post", homeScore: 110, awayScore: 101,
    endTimestamp: kickoff + 7200000, closeHomeMl: -200, closeAwayMl: 170
  }];
  sandbox.AppUiResearch.renderForwardBox();
  const html = app.getEl("intelForwardBox").innerHTML;
  assert.match(html, /NO PROVEN EDGE/);
  assert.doesNotMatch(html, />PROVEN EDGE</);
  assert.match(html, /Flat 1u record \(W-L-P\)/);
  assert.match(html, /1-0-0/);
  assert.match(html, /\+66\.67%/);
  assert.match(html, /n=1/);
  assert.match(html, /1\/500 paired games/);
  assert.match(html, /Sync ESPN Archive/);
  assert.match(html, /CHAIN VALID/);
});

test("forward evaluateLog records tied finals as pushes instead of pending", () => {
  const now = 1800000000000;
  const log = buildLog([{ eventId: "g-tie" }], now);
  const ev = FT.evaluateLog(log, [
    { id: "g-tie", completed: true, homeScore: 20, awayScore: 20, closeHomeMl: -110, closeAwayMl: -110 }
  ]);
  assert.equal(ev.pushes, 1);
  assert.equal(ev.pending, 0);
  assert.equal(ev.settled, 0);
  assert.equal(ev.wins, 0);
  assert.equal(ev.losses, 0);
  assert.equal(ev.flatStake.pushes, 1);
  assert.equal(ev.flatStake.winRate, null);
  assert.equal(ev.evidence.status, "NO PROVEN EDGE");
});
