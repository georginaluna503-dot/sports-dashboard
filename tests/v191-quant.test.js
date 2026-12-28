"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const P = require("../engine-prop-pricing.js");
const SU = require("../stats-utils.js");

test("v1.9.1: propPaperLean never contradicts a SKIP, missing model data or negative EV", () => {
  const base = { signal: "OVER", paperLean: "OVER", sideLean: "OVER", evPct: 2.5, chosenProb: 0.6 };
  assert.equal(SU.propPaperLean({ ...base }), "OVER");
  assert.equal(SU.propPaperLean({ ...base, signal: "SKIP" }), null);
  assert.equal(SU.propPaperLean({ ...base, signal: "PASS", evPct: -5.9 }), null);
  assert.equal(SU.propPaperLean({ ...base, evPct: -5.9 }), null);
  assert.equal(SU.propPaperLean({ ...base, missingModelData: true }), null);
  assert.equal(SU.propPaperLean({ ...base, tierBlocked: true }), null);
  assert.equal(SU.propPaperLean({ ...base, paperLean: "UNDER", sideLean: "UNDER" }), null);
  // Research lean: PASS with positive EV and a model probability keeps its paper lean.
  assert.equal(SU.propPaperLean({ ...base, signal: "PASS" }), "OVER");
  assert.equal(SU.propPaperLean({ ...base, signal: "PASS", chosenProb: null, blendedOver: null }), null);
});

test("v1.9.1: canonicalPeriod and period-scoped canonical keys", () => {
  assert.equal(P.canonicalPeriod(""), "FULL_GAME");
  assert.equal(P.canonicalPeriod("First Half"), "1H");
  assert.equal(P.canonicalPeriod("1Q"), "1Q");
  assert.equal(P.canonicalPeriod("2P"), "2P");
  const row = { id: "r1", player: "Ryan Hartman", espnAthleteId: "1", eventId: "evt-9", sport: "icehockey", league: "NHL", market: "Total Shots on Goal", line: 0.5, lineDisplay: "0.5 1Q" };
  const k = P.canonicalKeyOf(row);
  assert.equal(k.period, "1Q");
  assert.ok(k.canonicalKey.endsWith("|1Q"), k.canonicalKey);
  const full = P.canonicalKeyOf({ ...row, lineDisplay: "0.5" });
  assert.equal(full.period, "FULL_GAME");
  assert.equal(full.canonicalKey.includes("|FULL_GAME"), false);
});
