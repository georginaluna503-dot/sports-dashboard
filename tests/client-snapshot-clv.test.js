"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadDataFeeds(customState = {}) {
  const root = path.join(__dirname, "..");
  const state = {
    scores: [],
    props: [],
    futures: [],
    providers: [],
    pregameSnapshots: {},
    settings: {},
    dataSettings: {},
    filters: {},
    betBetterFeeds: {},
    ...customState
  };

  const sandbox = {
    window: {},
    console,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    JSON,
    isNaN,
    isFinite,
    parseFloat,
    parseInt
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sandbox);
  const DF = sandbox.window.DataFeeds;
  DF.configure({
    getState: () => state,
    log: () => {}
  });
  return { DF, state };
}

describe("Client-Side Odds Snapshot & CLV Collector", () => {
  it("captures opening line, records pregame ticks, and freezes closing line when live", () => {
    const { DF, state } = loadDataFeeds();
    const t0 = 1797000000000;
    const kickoff = t0 + 3600_000;

    DF.recordClientOddsSnapshots([{
      id: "401700001",
      sport: "basketball",
      league: "NBA",
      startTimestamp: kickoff,
      statusState: "pre",
      awayMl: 135,
      homeMl: -155,
      homeSpread: -3.5,
      overUnder: 224.5
    }], t0);

    // Pregame line movement
    DF.recordClientOddsSnapshots([{
      id: "401700001",
      sport: "basketball",
      league: "NBA",
      startTimestamp: kickoff,
      statusState: "pre",
      awayMl: 155,
      homeMl: -180,
      homeSpread: -4.5,
      overUnder: 226.0
    }], t0 + 1800_000);

    // Game goes live — closing line must freeze at -180 / +155 / -4.5
    DF.recordClientOddsSnapshots([{
      id: "401700001",
      sport: "basketball",
      league: "NBA",
      startTimestamp: kickoff,
      statusState: "in",
      awayMl: 320,
      homeMl: -450,
      homeSpread: -10.5,
      overUnder: 235.0
    }], kickoff + 600_000);

    const snap = state.pregameSnapshots["401700001"];
    assert.ok(snap);
    assert.equal(snap.openHomeMl, -155);
    assert.equal(snap.closeHomeMl, -180);
    assert.equal(snap.closeSpread, -4.5);
    assert.equal(snap.frozen, true);
    assert.equal(snap.ticks.length, 2);
    assert.ok(snap.clv.homeClvPct > 0);
    assert.equal(snap.clv.spreadMove, -1);
    assert.equal(snap.clv.totalMove, 1.5);

    const summary = DF.getClientClvSummary();
    assert.equal(summary.totalGames, 1);
    assert.equal(summary.frozenClosingLines, 1);
    assert.equal(summary.gamesWithLineMovement, 1);
  });

  it("upgrades snapshot opening lines when ESPN Core v2 open/close odds arrive", () => {
    const { DF, state } = loadDataFeeds();
    const t0 = 1797000000000;
    DF.recordClientOddsSnapshots([{
      id: "401700002",
      sport: "football",
      league: "NFL",
      away: "KC",
      home: "BUF",
      startTimestamp: t0 + 7200_000,
      statusState: "pre",
      awayMl: 120,
      homeMl: -140,
      homeSpread: -2.5,
      overUnder: 48.5
    }], t0);
    assert.equal(state.pregameSnapshots["401700002"].openSource, "ESPN Live Poll");

    DF.recordClientOddsSnapshots([{
      id: "401700002",
      sport: "football",
      league: "NFL",
      away: "KC",
      home: "BUF",
      startTimestamp: t0 + 7200_000,
      statusState: "post",
      completed: true,
      awayMl: 135,
      homeMl: -155,
      homeSpread: -3.5,
      overUnder: 49.5,
      openAwayMl: 110,
      openHomeMl: -130,
      openSpread: -1.5,
      openTotal: 47.5,
      closeAwayMl: 135,
      closeHomeMl: -155,
      closeSpread: -3.5,
      closeTotal: 49.5
    }], t0 + 10800_000);

    const recs = DF.getClientClvRecords();
    assert.equal(recs.length, 1);
    assert.equal(recs[0].openSource, "ESPN Core v2");
    assert.equal(recs[0].openHomeMl, -130);
    assert.equal(recs[0].closeHomeMl, -155);
    assert.equal(recs[0].spreadMove, -2);
    assert.equal(recs[0].frozen, true);
  });

  it("stores pre-match PIT snapshots, filters live/post snapshots, and keeps missing line moves null", async () => {
    const { DF } = loadDataFeeds();
    const t0 = 1797000000000;
    const kickoff = t0 + 4 * 3600_000;
    const base = {
      id: "pit-1", sport: "basketball", league: "NBA", startTimestamp: kickoff, statusState: "pre",
      homeSpread: -3.5, overUnder: 224.5, homeMl: -170, awayMl: 150,
      oddsConsensus: { dispersionBps: 42 },
      allOdds: [
        { providerId: "58", providerName: "ESPN BET", homeSpread: -3.5, overUnder: 224.5, homeMl: -170, awayMl: 150, homeSpreadOdds: null, awaySpreadOdds: null },
        { providerId: "42", providerName: "Book B", homeSpread: -3.5, overUnder: 225.5, homeMl: -165, awayMl: 145 }
      ]
    };
    const s1 = await DF.recordPointInTimeOddsSnapshot(base, t0);
    assert.equal(s1.isPreMatch, true);
    assert.equal(s1.spread, -3.5);
    assert.equal(s1.total, 224.5);
    assert.equal(s1.homeMl, -170);
    assert.equal(s1.awayMl, 150);
    assert.equal(s1.providerCount, 2);
    assert.equal(s1.dispersionBps, 42);

    const s2 = await DF.recordPointInTimeOddsSnapshot({ ...base, homeSpread: -4.5, overUnder: 226, homeMl: -185, awayMl: 165 }, t0 + 2 * 3600_000);
    assert.equal(s2.isPreMatch, true);
    const traj = await DF.getEventPitTrajectory("pit-1");
    assert.equal(traj.snapshotCount, 2);
    assert.equal(traj.opener.spread, -3.5);
    assert.equal(traj.closer.spread, -4.5);
    assert.equal(traj.spreadMove, -1);
    assert.equal(traj.totalMove, 1.5);
    assert.equal(traj.steamVelocitySpreadPerHour, -0.5);

    const cutoff = await DF.getEventPitTrajectory("pit-1", t0 + 3600_000);
    assert.equal(cutoff.snapshotCount, 1);
    assert.equal(cutoff.closer.spread, -3.5);

    const liveSnap = await DF.recordPointInTimeOddsSnapshot({ ...base, statusState: "in", homeSpread: -10.5 }, kickoff + 10 * 60_000);
    assert.equal(liveSnap.isPreMatch, false);
    const postSnap = await DF.recordPointInTimeOddsSnapshot({ ...base, statusState: "post", completed: true }, kickoff + 3 * 3600_000);
    assert.equal(postSnap.isPreMatch, false);
    const afterLive = await DF.getEventPitTrajectory("pit-1");
    assert.equal(afterLive.snapshotCount, 2);
    assert.equal(afterLive.spreadMove, -1);

    const noLines = await DF.recordPointInTimeOddsSnapshot({
      id: "pit-nolines", sport: "basketball", startTimestamp: kickoff, statusState: "pre",
      homeSpread: null, overUnder: null, homeMl: null, awayMl: null,
      allOdds: [{ providerId: "58", homeTeamOdds: { moneyLine: null, spreadOdds: -110 }, awayTeamOdds: { moneyLine: null } }]
    }, t0);
    assert.equal(noLines.spread, null);
    assert.equal(noLines.total, null);
    assert.equal(noLines.homeMl, null);
    assert.equal(noLines.awayMl, null);
    const noLineTraj = await DF.getEventPitTrajectory("pit-nolines");
    assert.equal(noLineTraj.spreadMove, null);
    assert.equal(noLineTraj.totalMove, null);
    assert.equal(noLineTraj.steamVelocitySpreadPerHour, null);

    DF.recordClientOddsSnapshots([{ ...base, id: "pit-client" }], t0);
    const clientTraj = await DF.getEventPitTrajectory("pit-client");
    assert.ok(clientTraj && clientTraj.snapshotCount >= 1, "recordClientOddsSnapshots must feed the PIT store");
  });

  it("extracts advanced boxscore/play/winprob features and stores summary_metrics in memory", async () => {
    const { DF } = loadDataFeeds();
    const summary = {
      header: { competitions: [{ competitors: [
        { homeAway: "home", team: { id: "10" } },
        { homeAway: "away", team: { id: "20" } }
      ] }] },
      winprobability: [{ homeWinPercentage: 61 }],
      pickcenter: [{ provider: { name: "X" }, homeTeamOdds: { moneyLine: -150 } }],
      boxscore: { teams: [
        { team: { id: "20" }, statistics: [
          { name: "fieldGoalsMade-fieldGoalsAttempted", displayValue: "35-80" },
          { name: "freeThrowsMade-freeThrowsAttempted", displayValue: "10-20" },
          { name: "offensiveRebounds", displayValue: "8" },
          { name: "turnovers", displayValue: "15" }
        ] },
        { team: { id: "10" }, statistics: [
          { name: "fieldGoalsMade-fieldGoalsAttempted", displayValue: "40-85" },
          { name: "freeThrowsMade-freeThrowsAttempted", displayValue: "20-30" },
          { name: "offensiveRebounds", displayValue: "12" },
          { name: "turnovers", displayValue: "10" }
        ] }
      ] },
      plays: [
        ...Array.from({ length: 12 }, () => ({ team: { id: "10" }, statYardage: 5, start: { down: 1, distance: 10 } })),
        ...Array.from({ length: 12 }, () => ({ team: { id: "20" }, statYardage: 2, start: { down: 1, distance: 10 } }))
      ]
    };
    const f = DF.extractAdvancedSummaryFeatures(summary, "basketball");
    assert.equal(f.hasRichBoxscore, true);
    assert.equal(f.hasPlayByPlay, true);
    assert.equal(f.hasWinProbChart, true);
    assert.equal(f.espnPreGameHomeWinProb, 0.61);
    assert.equal(f.pickcenterBooks.length, 1);
    const homePoss = 0.96 * (85 + 10 + 0.44 * 30 - 12);
    const awayPoss = 0.96 * (80 + 15 + 0.44 * 20 - 8);
    assert.ok(Math.abs(f.empiricalPacePossessions - 0.5 * (homePoss + awayPoss)) < 1e-6);
    assert.equal(f.homeSuccessRate, 1);
    assert.equal(f.awaySuccessRate, 0);

    const stored = await DF.recordSummaryMetrics("sum-1", summary, "basketball");
    assert.equal(stored.homeSuccessRate, 1);
    const row = await DF.getSummaryMetrics("sum-1");
    assert.equal(row.eventId, "sum-1");
    assert.equal(row.sport, "basketball");
    assert.equal(row.features.empiricalPacePossessions, f.empiricalPacePossessions);

    const soccer = DF.extractAdvancedSummaryFeatures({
      header: { competitions: [{ competitors: [
        { homeAway: "home", team: { id: "1" } },
        { homeAway: "away", team: { id: "2" } }
      ] }] },
      boxscore: { teams: [
        { team: { id: "2" }, statistics: [
          { name: "totalShots", displayValue: "8" },
          { name: "shotsOnTarget", displayValue: "2" },
          { name: "wonCorners", displayValue: "3" }
        ] },
        { team: { id: "1" }, statistics: [
          { name: "totalShots", displayValue: "12" },
          { name: "shotsOnTarget", displayValue: "5" },
          { name: "wonCorners", displayValue: "6" }
        ] }
      ] }
    }, "soccer");
    assert.ok(Math.abs(soccer.homeShotQualityXgProxy - (0.31 * 5 + 0.045 * 7 + 0.025 * 6)) < 1e-6);
    assert.ok(Math.abs(soccer.awayShotQualityXgProxy - (0.31 * 2 + 0.045 * 6 + 0.025 * 3)) < 1e-6);

    const empty = DF.extractAdvancedSummaryFeatures({ boxscore: { teams: [] }, plays: [], winprobability: [] }, "basketball");
    assert.equal(empty.empiricalPacePossessions, null);
    assert.equal(empty.homeSuccessRate, null);
    assert.equal(empty.awaySuccessRate, null);
    assert.equal(empty.espnPreGameHomeWinProb, null);
    assert.equal(empty.homeShotQualityXgProxy, null);
    assert.equal(empty.pickcenterBooks.length, 0);
  });

  it("stores draw prices and uses 3-way no-vig CLV when open and close draws exist", () => {
    const { DF, state } = loadDataFeeds();
    const t0 = 1797000000000;
    const kickoff = t0 + 3600_000;
    const game = {
      id: "soc-3way", sport: "soccer", league: "EPL", away: "ARS", home: "CHE",
      startTimestamp: kickoff, statusState: "pre",
      awayMl: 230, homeMl: 120, drawMl: 260, homeSpread: -0.5, overUnder: 2.5
    };
    DF.recordClientOddsSnapshots([game], t0);
    DF.recordClientOddsSnapshots([{ ...game, awayMl: 250, homeMl: 100, drawMl: 280 }], t0 + 1800_000);
    let snap = state.pregameSnapshots["soc-3way"];
    assert.equal(snap.openDrawMl, 260);
    assert.equal(snap.closeDrawMl, 280);
    const expected = DF.computeSharpClv({
      openAwayMl: 230, openHomeMl: 120, openDrawMl: 260,
      closeAwayMl: 250, closeHomeMl: 100, closeDrawMl: 280
    });
    assert.equal(snap.clv.drawClvPct, expected.drawClvPct);
    assert.equal(snap.clv.homeClvPct, expected.homeClvPct);
    assert.equal(snap.clv.awayClvPct, expected.awayClvPct);
    assert.ok(snap.clv.drawClvPct < 0, "a drifting draw price must show negative draw CLV");

    // Freeze on live status: the closing draw must stay at the pregame price.
    DF.recordClientOddsSnapshots([{ ...game, statusState: "in", awayMl: 900, homeMl: -300, drawMl: 1500 }], kickoff + 600_000);
    snap = state.pregameSnapshots["soc-3way"];
    assert.equal(snap.frozen, true);
    assert.equal(snap.closeDrawMl, 280);
    const rec = DF.getClientClvRecords().find(r => r.gameId === "soc-3way");
    assert.equal(rec.openDrawMl, 260);
    assert.equal(rec.closeDrawMl, 280);
    assert.equal(rec.drawClvPct, expected.drawClvPct);

    // A draw on close only must not mix a 3-way close with a 2-way open.
    const partial = DF.computeSnapshotClv({ openHomeMl: -150, openAwayMl: 130, closeHomeMl: -180, closeAwayMl: 160, closeDrawMl: 260 });
    assert.equal(partial.drawClvPct, null);
    assert.ok(partial.homeClvPct > 0);
  });
});
