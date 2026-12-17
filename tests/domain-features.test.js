"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const QE = require("../quant-engine.js");
const EHO = require("../espn-historical-odds.js");

const state = {
  dataSettings: {
    maxConcurrency: 4, requestTimeoutMs: 500,
    rateLimitBaseMs: 20, rateLimitMaxMs: 80, circuitOpenAfter: 2, circuitCooldownMs: 40
  }
};
EHO.configure({ getState: () => state, log: () => {} });

function teamStats(entries) {
  return Object.entries(entries).map(([name, displayValue]) => ({ name, displayValue: String(displayValue) }));
}

test("basketball box score extracts pace, ratings, and four factors", () => {
  QE.ratingStore.teamEfficiency.clear();
  const json = {
    header: { id: "bb-feat-1", competitions: [{ competitors: [{ id: "1", score: "110" }, { id: "2", score: "100" }] }] },
    boxscore: {
      teams: [
        { team: { id: "1", displayName: "Boston Celtics" }, statistics: teamStats({
          fieldGoals: "40-85", threePointFieldGoals: "12-30", freeThrows: "18-22",
          offensiveRebounds: 10, defensiveRebounds: 30, totalRebounds: 40, turnovers: 12,
          fieldGoalPct: 47.1, threePointFieldGoalPct: 40.0
        }) },
        { team: { id: "2", displayName: "Los Angeles Lakers" }, statistics: teamStats({
          fieldGoals: "38-82", threePointFieldGoals: "10-28", freeThrows: "14-20",
          offensiveRebounds: 8, defensiveRebounds: 28, totalRebounds: 36, turnovers: 15,
          fieldGoalPct: 46.3, threePointFieldGoalPct: 35.7
        }) }
      ]
    }
  };
  assert.equal(EHO.parseEspnTeamBoxStatsJson(json, "basketball", "NBA"), 2);
  const bos = QE.ratingStore.teamEfficiency.get("basketball|bostonceltics");
  const lal = QE.ratingStore.teamEfficiency.get("basketball|losangeleslakers");
  assert.ok(bos && lal);
  const poss = 85 + 0.44 * 22 - 10 + 12;
  assert.ok(Math.abs(bos.possessions - poss) < 1e-6);
  assert.ok(Math.abs(bos.pace - poss) < 1e-6);
  assert.ok(Math.abs(bos.ortg - (110 / poss) * 100) < 1e-6);
  assert.ok(Math.abs(bos.drtg - (100 / poss) * 100) < 1e-6);
  assert.ok(Math.abs(bos.efgPct - ((40 + 6) / 85) * 100) < 1e-6);
  assert.ok(Math.abs(bos.tovPct - (12 / (85 + 0.44 * 22 + 12)) * 100) < 1e-6);
  assert.ok(Math.abs(bos.orbPct - (10 / (10 + 28)) * 100) < 1e-6);
  assert.ok(Math.abs(bos.ftr - 22 / 85) < 1e-6);
  assert.ok(bos.ortg > bos.drtg);
  assert.equal(EHO.parseEspnTeamBoxStatsJson(json, "basketball", "NBA"), 0, "same game must not double count");
  assert.equal(bos.games, 1);
});

test("football, hockey, and soccer box scores extract regression-to-mean efficiency proxies", () => {
  QE.ratingStore.teamEfficiency.clear();
  const football = {
    header: { id: "fb-feat-1", competitions: [{ competitors: [{ id: "1", score: "27" }, { id: "2", score: "20" }] }] },
    boxscore: { teams: [
      { team: { id: "1", displayName: "Kansas City Chiefs" }, statistics: teamStats({
        totalYards: 380, yardsPerPlay: 6.2, passAttempts: 35, rushAttempts: 25, turnovers: 2,
        thirdDownPct: 45.5, redZonePct: 66.7
      }) },
      { team: { id: "2", displayName: "Buffalo Bills" }, statistics: teamStats({
        totalYards: 300, yardsPerPlay: 5.0, passAttempts: 30, rushAttempts: 22, turnovers: 1
      }) }
    ] }
  };
  assert.equal(EHO.parseEspnTeamBoxStatsJson(football, "football", "NFL"), 2);
  const kc = QE.ratingStore.teamEfficiency.get("football|kansascitychiefs");
  assert.ok(Math.abs(kc.turnoversExpected - (35 * 0.025 + 25 * 0.012)) < 1e-6);
  assert.ok(Math.abs(kc.turnoverLuck - (2 - (35 * 0.025 + 25 * 0.012))) < 1e-6);
  assert.ok(Math.abs(kc.yardsPerPoint - 380 / 27) < 1e-6);
  assert.equal(kc.thirdDownPct, 45.5);

  const hockey = {
    header: { id: "hk-feat-1", competitions: [{ competitors: [{ id: "1", score: "3" }, { id: "2", score: "2" }] }] },
    boxscore: { teams: [
      { team: { id: "1", displayName: "Boston Bruins" }, statistics: teamStats({
        shotsOnGoal: 32, shots: 60, saves: 28, goals: 3, faceoffPct: 52.5, powerPlayPct: 25
      }) },
      { team: { id: "2", displayName: "Toronto Maple Leafs" }, statistics: teamStats({
        shotsOnGoal: 30, shots: 55, saves: 29, goals: 2
      }) }
    ] }
  };
  assert.equal(EHO.parseEspnTeamBoxStatsJson(hockey, "hockey", "NHL"), 2);
  const bruins = QE.ratingStore.teamEfficiency.get("hockey|bostonbruins");
  assert.ok(Math.abs(bruins.shotShare - (32 / 62) * 100) < 1e-6);
  assert.ok(Math.abs(bruins.shotAttemptShare - (60 / 115) * 100) < 1e-6);
  assert.ok(Math.abs(bruins.shootingPct - (3 / 32) * 100) < 1e-6);
  assert.ok(Math.abs(bruins.savePct - (28 / 30) * 100) < 1e-6);
  assert.ok(Math.abs(bruins.pdo - ((3 / 32) * 100 + (28 / 30) * 100)) < 1e-6);
  assert.equal(bruins.faceoffPct, 52.5);

  const soccer = {
    header: { id: "sc-feat-1", competitions: [{ competitors: [{ id: "1", score: "2" }, { id: "2", score: "1" }] }] },
    boxscore: { teams: [
      { team: { id: "1", displayName: "Arsenal" }, statistics: teamStats({
        shotsOnGoal: 6, shots: 14, goals: 2, saves: 3, possessionPct: 58, passAccuracy: 87
      }) },
      { team: { id: "2", displayName: "Chelsea" }, statistics: teamStats({
        shotsOnGoal: 4, shots: 9, goals: 1, saves: 4, possessionPct: 42, passAccuracy: 81
      }) }
    ] }
  };
  assert.equal(EHO.parseEspnTeamBoxStatsJson(soccer, "soccer", "EPL"), 2);
  const arsenal = QE.ratingStore.teamEfficiency.get("soccer|arsenal");
  assert.ok(Math.abs(arsenal.shotShare - 60) < 1e-6);
  assert.ok(Math.abs(arsenal.pdo - ((2 / 6) * 100 + (3 / 4) * 100)) < 1e-6);
  assert.equal(arsenal.possessionPct, 58);
  assert.equal(arsenal.passAccuracy, 87);
});

test("two-stage player props separate volume and rate from box-score logs", () => {
  QE.ratingStore.playerStats.clear();
  const basketball = {
    header: { id: "bb-prop-1" },
    boxscore: { players: [{ team: { displayName: "Boston Celtics" }, statistics: [{
      labels: ["MIN", "PTS", "REB", "AST", "FG", "3PT", "FT", "TO"],
      athletes: [{ athlete: { displayName: "Jayson Tatum", id: "1" }, stats: ["34:12", "28", "7", "5", "10-20", "4-9", "4-5", "2"] }]
    }] }] }
  };
  assert.ok(EHO.parseEspnBoxScoreJson(basketball, "basketball", "NBA") > 0);
  const tatum = QE.ratingStore.playerStats.get(QE.canonicalPlayerKey("Jayson Tatum"));
  assert.ok(tatum);
  const min = 34.2;
  assert.ok(Math.abs(tatum.stats.points_per_minute.avg - 28 / min) < 0.01);
  assert.ok(Math.abs(tatum.stats.points_per_36.avg - (28 / min) * 36) < 0.1);
  assert.ok(Math.abs(tatum.stats.usage_proxy.avg - (20 + 0.44 * 5 + 2) / min) < 0.01);
  assert.ok(tatum.stats.points_per_minute.keyedVals["bb-prop-1"] > 0);

  const football = {
    header: { id: "fb-prop-1" },
    boxscore: { players: [{ team: { displayName: "Buffalo Bills" }, statistics: [{
      labels: ["TGT", "REC", "YDS", "CAR", "RUSH YDS", "SNAPS"],
      athletes: [{ athlete: { displayName: "Wide Receiver", id: "2" }, stats: ["8", "6", "84", "12", "55", "45"] }]
    }] }] }
  };
  assert.ok(EHO.parseEspnBoxScoreJson(football, "football", "NFL") > 0);
  const wr = QE.ratingStore.playerStats.get(QE.canonicalPlayerKey("Wide Receiver"));
  assert.ok(wr);
  assert.ok(Math.abs(wr.stats.yards_per_target.avg - 10.5) < 0.01);
  assert.ok(Math.abs(wr.stats.catch_rate.avg - 0.75) < 0.01);
  assert.ok(Math.abs(wr.stats.yards_per_carry.avg - 55 / 12) < 0.01);
  assert.ok(Math.abs(wr.stats.opportunity_rate.avg - 20 / 45) < 0.01);
});

test("HTTP 429 uses Retry-After backoff, jitter, and an endpoint circuit breaker", async () => {
  const origFetch = global.fetch;
  const url = "https://example.test/rate/leagues/nba/scoreboard";
  const times = [];
  let calls = 0;
  EHO.resetRateLimitState();
  global.fetch = async () => {
    calls += 1;
    times.push(Date.now());
    return { ok: false, status: 429, headers: { get: (h) => (h === "Retry-After" ? "0.01" : null) } };
  };
  try {
    const t0 = Date.now();
    await assert.rejects(EHO.fetchJsonWithTimeout(url, 200), /Rate limited|HTTP 429/);
    const firstElapsed = Date.now() - t0;
    assert.equal(calls, 2, "429 must retry once before failing");
    assert.ok(firstElapsed >= 8, `Retry-After backoff must delay the retry, got ${firstElapsed}ms`);
    assert.ok(times[1] - times[0] >= 8, "retry must wait after the first 429");
    let stats = EHO.getRateLimitStats();
    assert.equal(stats.length, 1);
    assert.equal(stats[0].failures, 2);
    assert.ok(stats[0].openUntil > Date.now(), "circuit must open after repeated 429s");

    const t1 = Date.now();
    await assert.rejects(EHO.fetchJsonWithTimeout(url, 200));
    const secondElapsed = Date.now() - t1;
    assert.ok(secondElapsed >= 25, `open circuit must delay the next request, got ${secondElapsed}ms`);
    assert.ok(calls > 2);

    await new Promise(resolve => setTimeout(resolve, 60));
    global.fetch = async () => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => ({ ok: true }) });
    const ok = await EHO.fetchJsonWithTimeout(url, 200);
    assert.equal(ok.ok, true);
    stats = EHO.getRateLimitStats();
    assert.equal(stats[0].failures, 0, "success must reset the circuit");
  } finally {
    global.fetch = origFetch;
    EHO.resetRateLimitState();
  }
});
