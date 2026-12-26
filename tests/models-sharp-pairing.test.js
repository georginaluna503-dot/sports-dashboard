"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppUi, waitReady } = require("./app-ui-harness");

describe("Models tab freshness and Pinnacle-close pairing", () => {
  it("recomputes a stale cached backtest from fresh completed games and pairs Pinnacle closes", async () => {
    const app = loadAppUi();
    assert.equal(await waitReady(app), true);
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    const baseTs = Date.now() - 6 * 86400000;
    const games = [];
    for (let i = 0; i < 4; i++) {
      games.push({
        id: `models_pc_${i}`, sport: "basketball", league: "NBA",
        away: "Los Angeles Lakers", awayFull: "Los Angeles Lakers",
        home: "Boston Celtics", homeFull: "Boston Celtics",
        startTimestamp: baseTs + i * 86400000, completed: true, hasRealMl: false,
        homeScore: 112 + i, awayScore: 104, source: "ESPN"
      });
    }
    const sharpEvents = games.map((g, i) => ({
      eventKey: `pinnacle:models_pc_${i}`, provider: "Pinnacle", sport: "basketball", league: "NBA",
      away: "Los Angeles Lakers", home: "Boston Celtics", startMs: g.startTimestamp,
      closing: { homeMl: -200 - i, awayMl: 170 + i, capturedAt: g.startTimestamp - 60000 }
    }));
    state.scores = games;
    state.sharpFeed = { events: sharpEvents };
    state.settings.minEdge = -100;
    state.activeTab = "intel";
    state.intelSection = "models";
    state.intelShadowResult = null;
    // Simulate an old cached backtest snapshot: 0 Pinnacle-close pairs.
    state.backtestResults = {
      totalGames: 4, bets: 0, evaluatedGames: [], sharpPairedGames: 0,
      datasetSource: "state.scores", datasetSignature: "stale-signature"
    };

    sandbox.AppRenderersIntel.renderModels(state);

    assert.equal(state.backtestResults.sharpPairedGames, 4, "fresh backtest must pair all four Pinnacle closes");
    assert.equal(state.backtestResults.sharpClvAvailable, true);
    assert.match(app.getEl("intelShadowBox").innerHTML, /4 Pinnacle-close paired/);
  });
});
