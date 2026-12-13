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
});
