"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const MG = require("../model-governance.js");
const AA = require("../archive-analytics.js");

test("shadow challenge exposes a read-only hierarchical L2 temperature challenger", () => {
  const rows = [];
  for (let i = 0; i < 260; i++) {
    const p = 0.4 + 0.2 * ((i * 37) % 100) / 100;
    const y = ((i * 53) % 100) / 100 < p ? 1 : 0;
    const sport = i % 3 === 0 ? "basketball" : (i % 3 === 1 ? "hockey" : "baseball");
    rows.push({
      id: `h${i}`, sport, league: sport === "basketball" ? "NBA" : (sport === "hockey" ? "NHL" : "MLB"),
      startTimestamp: 1767225600000 + i * 3600000, homeWon: y,
      modelHomeProb: y ? 0.7 : 0.3, marketHomeProb: p
    });
  }
  const res = MG.runShadowChallenge(rows);
  const hier = res.candidates.find(c => c.id === "hier_temp_15");
  assert.ok(hier, "hierarchical temperature candidate must be present");
  assert.equal(hier.config.calibration, "platt_hier");
  assert.equal(hier.metrics.calibration.type, "hierarchical-temperature");
  assert.ok(Number.isFinite(hier.metrics.calibration.temp));
  assert.ok(Number.isFinite(hier.metrics.calibration.bias));
  assert.ok(hier.metrics.calibration.platt && hier.metrics.calibration.platt.sports, "per-sport fits must be shrunk toward global T");
  assert.equal(res.promotion.manualReviewRequired, true, "shadow rows must never auto-promote");
});

test("external benchmark rows report BetBetter and Sportsdataverse Brier/log-loss against Glicko-2", () => {
  const games = [
    { id: "g1", sport: "basketball", league: "NBA", home: "BOS", homeFull: "Boston Celtics", away: "MIA", awayFull: "Miami Heat", completed: true, homeScore: 110, awayScore: 100, startTimestamp: 1796167800000 },
    { id: "g2", sport: "basketball", league: "NBA", home: "LAL", homeFull: "Los Angeles Lakers", away: "DEN", awayFull: "Denver Nuggets", completed: true, homeScore: 99, awayScore: 105, startTimestamp: 1796171400000 }
  ];
  const bench = MG.benchmarkExternalModels({
    games,
    betBetterPredictions: [
      { team: "Boston Celtics", win_prob: 0.72, home: "BOS", away: "MIA" },
      { team: "Denver Nuggets", win_prob: 0.58, home: "LAL", away: "DEN" }
    ],
    dataverseGames: [
      { gameId: "d1", homeScore: 110, awayScore: 100, closing: { homeMl: -150, awayMl: 130 } },
      { gameId: "d2", homeScore: 99, awayScore: 105, closing: { homeMl: 120, awayMl: -140 } }
    ],
    glicko2: { correct: 671, count: 1000 }
  });
  assert.equal(bench.readOnly, true);
  assert.equal(bench.incumbent.accuracy, 0.671);
  const bb = bench.rows.find(r => r.id === "betbetter");
  const dv = bench.rows.find(r => r.id === "sportsdataverse");
  assert.equal(bb.sampleCount, 2);
  assert.equal(bb.accuracy, 1);
  assert.ok(bb.brier > 0 && bb.logLoss > 0);
  assert.equal(bb.accuracyDelta, 0.329);
  assert.equal(dv.sampleCount, 2);
  assert.ok(dv.brier > 0 && dv.logLoss > 0);
  assert.ok(bench.rows.every(r => r.shadowOnly === true));
});

test("open-to-close calibration drift groups by book and sport and excludes live books", () => {
  const rec = (id, sport, books) => ({
    eventId: id, sport, startTimestamp: 1796167800000,
    books
  });
  const records = [
    rec("e1", "basketball", [{ book: "DraftKings", openHomeMl: -120, openAwayMl: 100, closeHomeMl: -140, closeAwayMl: 120 }]),
    rec("e2", "basketball", [{ book: "DraftKings", openHomeMl: -150, openAwayMl: 130, closeHomeMl: -165, closeAwayMl: 140 }]),
    rec("e3", "basketball", [{ book: "Pinnacle", openHomeMl: -120, openAwayMl: 100, closeHomeMl: -135, closeAwayMl: 115 }]),
    rec("e4", "football", [
      { book: "Pinnacle", openHomeMl: -110, openAwayMl: -110, closeHomeMl: -125, closeAwayMl: 105 },
      { book: "DraftKings - Live Odds", openHomeMl: -50000, openAwayMl: 3000, closeHomeMl: -40000, closeAwayMl: 2500 }
    ])
  ];
  const drift = AA.computeOpenCloseDrift(records);
  assert.equal(drift.openCloseEvents, 4);
  assert.equal(drift.pairCount, 4, "live duplicate books must be excluded");
  const dk = drift.byBook.find(b => b.book === "DraftKings");
  const pin = drift.byBook.find(b => b.book === "Pinnacle");
  assert.equal(dk.events, 2);
  assert.ok(dk.meanDrift > 0, "home favorite drift from open to close must be positive");
  assert.ok(dk.meanAbsDrift > 0);
  assert.equal(pin.events, 2);
  assert.ok(drift.bySportBook.some(r => r.sport === "football" && r.book === "Pinnacle"));
  assert.ok(!drift.byBook.some(b => /live/i.test(b.book)));
});

test("lean Pinnacle-prior residual uses only rest, back-to-back and steam features", () => {
  const rows = [];
  for (let i = 0; i < 260; i++) {
    const p = 0.4 + 0.2 * ((i * 37) % 100) / 100;
    const y = ((i * 53) % 100) / 100 < p ? 1 : 0;
    rows.push({
      id: `lean${i}`, sport: "basketball", league: "NBA",
      startTimestamp: 1767225600000 + i * 3600000, homeWon: y,
      modelHomeProb: y ? 0.68 : 0.32, marketHomeProb: p, sharpHomeProb: p,
      restEdgeHours: (i % 5) - 2,
      contextSignals: { rest: { homeBackToBack: i % 7 === 0, awayBackToBack: i % 5 === 0 } },
      steamDeltaProb: ((i % 9) - 4) / 100, steamDirection: i % 2 ? "HOME" : "AWAY"
    });
  }
  const res = MG.runShadowChallenge(rows);
  const lean = res.candidates.find(c => c.id === "lean_pinnacle_residual");
  assert.ok(lean, "lean residual candidate must exist");
  assert.deepEqual(lean.metrics.calibration.residualModel.featureNames, ["restEdgeNorm", "b2bDiff", "steamLogitShift"]);
  assert.equal(lean.metrics.calibration.residualModel.weights.length, 4, "intercept + 3 lean features");
  const bench = MG.benchmarkExternalModels({ shadowResult: res });
  assert.ok(bench.rows.some(r => r.id === "market_anchor"), "Market Anchor must be tracked as a top benchmark");
  assert.ok(bench.rows.some(r => r.id === "lean_pinnacle_residual"));
  assert.ok(bench.rows.every(r => r.shadowOnly === true));
});

test("GBDT-off shadow compares Glicko-2 + MOV-Elo only on the same chronological split", () => {
  const rows = [];
  for (let i = 0; i < 220; i++) {
    const p = 0.4 + 0.2 * ((i * 37) % 100) / 100;
    const y = ((i * 53) % 100) / 100 < p ? 1 : 0;
    rows.push({
      id: `g${i}`, sport: "basketball", league: "NBA",
      startTimestamp: 1767225600000 + i * 3600000, homeWon: y,
      modelHomeProb: p + (y ? 0.04 : -0.04), marketHomeProb: p,
      eloOnlyHomeProb: p + (y ? 0.06 : -0.06)
    });
  }
  const out = MG.evaluateGbdtOffShadow(rows);
  assert.equal(out.available, true);
  assert.equal(out.readOnly, true);
  assert.equal(out.autoPromote, false);
  assert.equal(out.incumbent.id, "incumbent");
  assert.equal(out.gbdtOff.id, "gbdt_off");
  assert.ok(out.paired && Number.isFinite(out.paired.meanImprovement));
  assert.ok(Number.isFinite(out.deltas.logLoss));
  assert.ok(Number.isFinite(out.deltas.ece));
});
