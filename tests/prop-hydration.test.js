"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const EHO = require("../espn-historical-odds.js");

test("cleanPlayerLookupName strips diacritics, suffixes, punctuation and market phrases", () => {
  assert.equal(EHO.cleanPlayerLookupName("Luka Dončić Points"), "Luka Doncic");
  assert.equal(EHO.cleanPlayerLookupName("Jaren Jackson Jr. Rebounds"), "Jaren Jackson");
  assert.equal(EHO.cleanPlayerLookupName("Nikola Jokić Total Field"), "Nikola Jokic");
  assert.equal(EHO.cleanPlayerLookupName("Shai Gilgeous-Alexander Threes"), "Shai Gilgeous-Alexander");
  assert.equal(EHO.cleanPlayerLookupName("Connor McDavid Shots on Goal"), "Connor McDavid");
  assert.equal(EHO.cleanPlayerLookupName("Jalen Hurts Passing Yards"), "Jalen Hurts");
  assert.equal(EHO.cleanPlayerLookupName("P.J. Washington III Field Goals"), "P.J. Washington");
  assert.equal(EHO.cleanPlayerLookupName("Luka Dončić Points").normalize("NFD").replace(/[\u0300-\u036f]/g, ""), "Luka Doncic");
});

test("selectPropHydrationTargets dedupes two-sided player keys and skips one-sided milestones", () => {
  const props = [
    { player: "Luka Dončić Points", sport: "basketball", overOdds: -110, underOdds: -110 },
    { player: "Luka Doncic Rebounds", sport: "basketball", overOdds: -110, underOdds: -110 },
    { player: "LeBron James Points", sport: "basketball", overOdds: -110 },
    { player: "LeBron James 25+ Points", sport: "basketball", lineDisplay: "25+", overOdds: -110, underOdds: -110 },
    { player: "Anthony Davis Points", sport: "basketball", overOdds: -110, underOdds: -110 },
    { player: "Anthony Davis Rebounds", sport: "basketball", skippedOneSided: true, overOdds: -110, underOdds: -110 }
  ];
  const targets = EHO.selectPropHydrationTargets(props, { maxPlayers: 10 });
  assert.deepEqual(targets.map(t => t.playerKey), ["lukadoncic", "anthonydavis"]);
  assert.equal(EHO.isActiveTwoSidedProp(props[2]), false, "one missing side is not active two-sided");
  assert.equal(EHO.isActiveTwoSidedProp(props[0]), true);
});

test("game-log cache TTL is 6 hours and invalidates early when the team finishes a game", () => {
  const now = 10_000_000_000;
  const record = { playerKey: "lukadoncic", team: "DAL", fetchedAt: now - 60_000 };
  assert.equal(EHO.GAME_LOG_CACHE_TTL_MS, 6 * 60 * 60 * 1000);
  assert.equal(EHO.isGameLogCacheFresh(record, { nowMs: now, scores: [] }).fresh, true);
  assert.equal(EHO.isGameLogCacheFresh(record, { nowMs: now + EHO.GAME_LOG_CACHE_TTL_MS + 1, scores: [] }).fresh, false);
  const scores = [{
    home: "DAL", homeFull: "Dallas Mavericks", away: "LAL", awayFull: "Los Angeles Lakers",
    completed: true, startTimestamp: now - 30_000, endTimestamp: now - 10_000
  }];
  assert.equal(EHO.teamFinishedGameAfter("DAL", record.fetchedAt, scores), true);
  const fresh = EHO.isGameLogCacheFresh(record, { nowMs: now, scores });
  assert.equal(fresh.fresh, false);
  assert.equal(fresh.reason, "team-game-finished");
});
