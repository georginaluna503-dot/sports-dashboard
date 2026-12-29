"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  dispatch, settle, waitReady, loadAppUi, gameFixture, propFixture
} = require("./app-ui-harness");

describe("App UI integration (DOM stub)", () => {
  it("loads the full script stack and opens/sorts/closes the odds modal from a market row click", async () => {
    const { sandbox, getEl, document } = loadAppUi();
    assert.equal(typeof sandbox.window.renderAll, "function");
    assert.equal(typeof sandbox.window.AppUI.renderKpi, "function");
    await settle(30);

    const state = sandbox.window.__QUANT_STATE__;
    state.scores = [gameFixture()];
    state.props = [];
    state.activeTab = "markets";
    sandbox.window.renderAll();

    const infoBtn = { dataset: { infoGameId: "g-modal-1" } };
    dispatch(getEl("marketsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-game-info" ? infoBtn : null) },
      stopPropagation() {}
    });

    assert.match(getEl("oddsModalTitle").textContent, /LAL @ BOS/);
    assert.ok(getEl("oddsModalBody").innerHTML.includes("DraftKings"), "odds modal must render book rows");
    assert.equal(getEl("oddsModal").classList.contains("hidden"), false, "odds modal must open");

    dispatch(getEl("oddsModalBody"), "click", {
      target: {
        closest: (sel) => (sel === "#oddsModalThead th[data-sort-col]" ? { dataset: { sortCol: "homeMl" } } : null)
      }
    });
    assert.equal(state.tableSort.oddsModal.col, "homeMl", "odds modal sort must bind state.tableSort.oddsModal");
    assert.ok(getEl("oddsModalBody").innerHTML.includes("Pinnacle"), "sorted odds modal must re-render");

    dispatch(document, "keydown", { key: "Escape" });
    assert.equal(getEl("oddsModal").classList.contains("hidden"), true, "Escape must close the odds modal");
    dispatch(getEl("oddsModalBody"), "click", {
      target: {
        closest: (sel) => (sel === "#oddsModalThead th[data-sort-col]" ? { dataset: { sortCol: "awayMl" } } : null)
      }
    });
    assert.equal(state.tableSort.oddsModal.col, "homeMl", "Closed modal must clear the active game id");

    dispatch(getEl("marketsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-game-info" ? infoBtn : null) },
      stopPropagation() {}
    });
    assert.equal(getEl("oddsModal").classList.contains("hidden"), false, "odds modal must reopen");
    dispatch(getEl("oddsModal"), "click", { target: getEl("oddsModal") });
    assert.equal(getEl("oddsModal").classList.contains("hidden"), true, "Backdrop click must close the odds modal");
  });

  it("runs the live refresh click and countdown interval without throwing", async () => {
    const { sandbox, getEl, intervals, fetchCalls } = loadAppUi();
    await settle(30);
    const state = sandbox.window.__QUANT_STATE__;
    state.liveAutoRefresh = true;
    state.activeTab = "live";
    state.autoRefreshOn = false;
    const countdown = intervals.find((i) => i.ms === 1000);
    assert.ok(countdown, "expected the 1s live countdown interval to be registered");
    assert.doesNotThrow(() => countdown.fn());
    assert.equal(getEl("liveCountdownBadge").textContent, "Next: 59s");

    const btn = getEl("btnRefreshLiveScores");
    const fetchBefore = fetchCalls.length;
    assert.doesNotThrow(() => dispatch(btn, "click"));
    await settle(50);
    assert.ok(fetchCalls.length > fetchBefore, "live refresh click must call the ESPN scoreboard endpoints");
    assert.equal(btn.textContent, "Refresh Live", "live refresh button must reset after the refresh finishes");
    assert.equal(btn.disabled, false);
  });

  it("shows tennis set/tiebreak detail and separate soccer draw probability in the odds modal", async () => {
    const { sandbox, getEl } = loadAppUi();
    await settle(30);
    const state = sandbox.window.__QUANT_STATE__;
    state.activeTab = "markets";
    state.props = [];
    state.betBetterProps = [];
    const tennisGame = gameFixture({
      id: "g-tennis-modal", sport: "tennis", league: "ATP", away: "Player B", awayFull: "Player B",
      home: "Player A", homeFull: "Player A", homeMl: -220, awayMl: 180, homeSpread: null,
      overUnder: null, allOdds: [{ providerName: "DraftKings", homeMl: -220, awayMl: 180 }]
    });
    state.scores = [tennisGame];
    sandbox.window.renderAll();
    const tennisInfo = { dataset: { infoGameId: "g-tennis-modal" } };
    dispatch(getEl("marketsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-game-info" ? tennisInfo : null) },
      stopPropagation() {}
    });
    const tennisHtml = getEl("oddsModalBody").innerHTML;
    assert.ok(tennisHtml.includes("Tennis Markov Model"), "Tennis modal must show the Markov model box");
    assert.ok(tennisHtml.includes("Set Win:") && tennisHtml.includes("Deciding-Set Tiebreak:"), "Tennis modal must show set and tiebreak probabilities");
    assert.ok(tennisHtml.includes("Super Tiebreak"), "ATP deciding set must show the super tiebreak mode");

    const soccerGame = gameFixture({
      id: "g-soccer-modal", sport: "soccer", league: "EPL", away: "CHE", awayFull: "Chelsea",
      home: "ARS", homeFull: "Arsenal", homeMl: -150, awayMl: 130, drawMl: 240,
      homeSpread: -0.5, overUnder: 2.6,
      allOdds: [{ providerName: "DraftKings", homeMl: -150, awayMl: 130, drawMl: 240, spread: -0.5, homeSpreadOdds: -110, awaySpreadOdds: -110, overUnder: 2.6 }]
    });
    state.scores = [soccerGame];
    sandbox.window.renderAll();
    const soccerInfo = { dataset: { infoGameId: "g-soccer-modal" } };
    dispatch(getEl("marketsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-game-info" ? soccerInfo : null) },
      stopPropagation() {}
    });
    const soccerHtml = getEl("oddsModalBody").innerHTML;
    assert.ok(/Draw \d+\.\d%/.test(soccerHtml), "Soccer MC box must show draw probability separately from win probability");
    assert.ok(soccerHtml.includes("Win Prob:"), "Soccer modal must keep the win probability row");
  });

  it("shows dashes, not fabricated -110, when UI spread prices are missing", async () => {
    const { sandbox, getEl } = loadAppUi();
    await settle(30);
    const state = sandbox.window.__QUANT_STATE__;
    state.scores = [gameFixture({
      id: "g-no-spread-price", homeSpread: -4.5, homeSpreadOdds: null, awaySpreadOdds: null, allOdds: []
    })];
    state.props = [];
    state.betBetterProps = [];
    state.betBetterPredictions = [];
    state.betBetterRankings = [];
    state.standings = [];
    state.futures = [];
    getEl("filterOddsProvider").value = "ALL";
    state.activeTab = "futures";
    sandbox.window.renderAll();
    const oddsHtml = getEl("espnOddsTableBody").innerHTML;
    assert.ok(oddsHtml.includes("BOS -4.5 (—)"), "Missing home spread price must render as a dash");
    assert.ok(oddsHtml.includes("LAL +4.5 (—)"), "Missing away spread price must render as a dash");
    assert.equal(oddsHtml.includes("-110"), false, "Futures table must not fabricate -110");

    state.activeTab = "markets";
    sandbox.window.renderAll();
    const infoBtn = { dataset: { infoGameId: "g-no-spread-price" } };
    dispatch(getEl("marketsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-game-info" ? infoBtn : null) },
      stopPropagation() {}
    });
    const modalHtml = getEl("oddsModalBody").innerHTML;
    assert.ok(modalHtml.includes("-4.5 (—)"), "Odds modal must show a dash for a missing spread price");
    assert.equal(modalHtml.includes("-110"), false, "Odds modal must not fabricate -110");
  });

  it("shows Pinnacle sharp feed events in the Odds, Futures & Books table with clear labels", async () => {
    const { sandbox, getEl } = loadAppUi();
    await settle(30);
    const state = sandbox.window.__QUANT_STATE__;
    const startMs = Date.now() + 3600000;
    const capturedAt = Date.now() - 15000;
    const matchedGame = gameFixture({
      id: "g-sharp-match",
      allOdds: [
        { providerName: "Pinnacle", sharp: true, sharpSource: "sportsdata-worker", awayMl: 150, homeMl: -170, spread: -3.5, homeSpreadOdds: -110, awaySpreadOdds: -110, overUnder: 221.5 }
      ],
      sharpBenchmark: { eventKey: "pinnacle:77" }
    });
    state.scores = [matchedGame];
    state.props = [];
    state.betBetterProps = [];
    state.betBetterPredictions = [];
    state.betBetterRankings = [];
    state.standings = [];
    state.futures = [];
    state.sportCat = "all";
    state.leagueFilter = "ALL";
    state.sharpFeed = {
      generatedAt: "2026-12-21T21:00:00.000Z",
      receivedAt: Date.now(),
      source: "https://sportsdata-sharp-feed.georginaluna503.workers.dev",
      fallback: true,
      provider: "Pinnacle",
      events: [
        {
          eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
          away: "LAL", home: "BOS", startMs, capturedAt, homeMl: -170, awayMl: 150,
          spread: -3.5, spreadOdds: -110, total: 221.5, started: false,
          latest: { capturedAt, homeMl: -170, awayMl: 150, spread: -3.5, spreadOdds: -110, total: 221.5 }
        },
        {
          eventKey: "pinnacle:88", provider: "Pinnacle", sport: "basketball", league: "NCAA",
          away: "Cornell", home: "Monmouth", startMs, capturedAt, homeMl: -113, awayMl: -103,
          spread: -1, spreadOdds: -108, awaySpreadOdds: -112, total: 156, started: false,
          latest: { capturedAt, homeMl: -113, awayMl: -103, spread: -1, spreadOdds: -108, awaySpreadOdds: -112, total: 156 }
        },
        {
          eventKey: "pinnacle:99", provider: "Pinnacle", sport: "football", league: "NCAA",
          away: "Western Michigan", home: "Texas State", startMs, capturedAt, homeMl: -495, awayMl: 417,
          spread: -13.5, spreadOdds: -109, total: 58.5, started: false,
          latest: { capturedAt, homeMl: -495, awayMl: 417, spread: -13.5, spreadOdds: -109, total: 58.5 }
        },
        {
          eventKey: "pinnacle:100", provider: "Pinnacle", sport: "soccer", league: "Spain - La Liga",
          away: "Real Betis", home: "Athletic Bilbao", startMs, capturedAt, homeMl: -104, awayMl: 293,
          spread: -0.5, spreadOdds: -103, total: 3, started: false,
          latest: { capturedAt, homeMl: -104, awayMl: 293, spread: -0.5, spreadOdds: -103, total: 3 }
        }
      ]
    };
    getEl("filterOddsProvider").value = "ALL";
    state.activeTab = "futures";
    sandbox.window.renderAll();
    const oddsHtml = getEl("espnOddsTableBody").innerHTML;
    assert.ok(oddsHtml.includes("Cornell @ Monmouth"), "unmatched Pinnacle feed event must show in the odds table");
    assert.ok(oddsHtml.includes("Monmouth -113"), "feed event home ML must show");
    assert.ok(oddsHtml.includes("Cornell -103"), "feed event away ML must show");
    assert.ok(oddsHtml.includes("NCAAB"), "NCAA basketball feed event must use the NCAAB label");
    assert.ok(oddsHtml.includes("Pinnacle sharp feed"), "sharp feed rows need a clear source label");
    assert.ok(oddsHtml.includes("SHARP FEED"), "sharp feed rows need a clear badge");
    assert.equal((oddsHtml.match(/data-game-id="g-sharp-match"/g) || []).length, 1, "matched game Pinnacle row must appear once");
    assert.equal(oddsHtml.includes("LAL @ BOS"), false, "matched feed event must not repeat as a standalone row");
    assert.ok(getEl("filterOddsProvider").innerHTML.includes("Pinnacle Odds"), "Pinnacle Odds must be in the provider filter");
    assert.ok(oddsHtml.includes("Pinnacle Odds"), "Pinnacle sharp rows must be labeled Pinnacle Odds");
    assert.match(getEl("espnOddsCountBadge").textContent, /^4 lines$/);
    const leagueFilterHtml = getEl("filterOddsLeague").innerHTML;
    assert.ok(leagueFilterHtml.includes("NCAAB"), "NCAAB must be in the odds league filter");
    assert.ok(leagueFilterHtml.includes("NCAAF"), "NCAAF must be in the odds league filter");
    assert.ok(leagueFilterHtml.includes(">La Liga<"), "La Liga must be in the odds league filter");
    const pillsHtml = getEl("leaguePills").innerHTML;
    assert.ok(pillsHtml.includes("NCAAB") && pillsHtml.includes("NCAAF") && pillsHtml.includes("La Liga"), "top league filters must list all three leagues");

    const oddsLeagueSel = getEl("filterOddsLeague");
    oddsLeagueSel.value = "NCAAB";
    sandbox.window.renderAll();
    let html = getEl("espnOddsTableBody").innerHTML;
    assert.ok(html.includes("Cornell @ Monmouth"), "NCAAB filter must keep NCAAB sharp rows");
    assert.equal(html.includes("Western Michigan @ Texas State"), false, "NCAAB filter must hide NCAAF rows");
    assert.equal(html.includes("Real Betis @ Athletic Bilbao"), false, "NCAAB filter must hide La Liga rows");

    oddsLeagueSel.value = "NCAAF";
    sandbox.window.renderAll();
    html = getEl("espnOddsTableBody").innerHTML;
    assert.ok(html.includes("Western Michigan @ Texas State"), "NCAAF filter must keep NCAAF sharp rows");
    assert.equal(html.includes("Cornell @ Monmouth"), false, "NCAAF filter must hide NCAAB rows");

    oddsLeagueSel.value = "LA LIGA";
    sandbox.window.renderAll();
    html = getEl("espnOddsTableBody").innerHTML;
    assert.ok(html.includes("Real Betis @ Athletic Bilbao"), "La Liga filter must keep La Liga sharp rows");
    assert.equal(html.includes("Western Michigan @ Texas State"), false, "La Liga filter must hide NCAAF rows");
    assert.match(getEl("espnOddsCountBadge").textContent, /^1 lines$/);
  });

  it("adds Pinnacle Odds prices to the Moneylines and Player Props tabs", async () => {
    const { sandbox, getEl } = loadAppUi();
    await settle(30);
    const state = sandbox.window.__QUANT_STATE__;
    const startMs = Date.now() + 3600000;
    const capturedAt = Date.now() - 15000;
    const game = gameFixture({ id: "g-pin-1", startTimestamp: startMs });
    const event = {
      eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
      away: "Los Angeles Lakers", home: "Boston Celtics", startMs, capturedAt, homeMl: -170, awayMl: 150,
      spread: -3.5, spreadOdds: -110, total: 221.5, started: false,
      latest: { capturedAt, homeMl: -170, awayMl: 150, spread: -3.5, spreadOdds: -110, total: 221.5 },
      props: [{ player: "Test Player", market: "Total Points", line: 24.5, overOdds: -115, underOdds: -105, capturedAt }]
    };
    state.scores = [game];
    state.sharpFeed = { source: "https://sportsdata-sharp-feed.georginaluna503.workers.dev", fallback: true, provider: "Pinnacle", events: [event] };
    state.sportCat = "all";
    state.leagueFilter = "ALL";
    state.settings.minEdge = -100;
    state.activeTab = "markets";
    sandbox.window.renderAll();
    const marketsHtml = getEl("marketsTableBody").innerHTML;
    assert.ok(marketsHtml.includes("Pinnacle Odds"), "market rows must show the Pinnacle Odds chip");
    assert.ok(marketsHtml.includes("LAL ML") && marketsHtml.includes("BOS ML"), "moneyline rows must show Pinnacle away and home prices");
    assert.ok(getEl("pinnacleMoneylineBody").innerHTML.includes("Pinnacle Odds"), "Pinnacle moneylines panel must render");
    assert.ok(getEl("pinnacleMoneylineBody").innerHTML.includes("Los Angeles Lakers @ Boston Celtics"));

    state.props = sandbox.window.SharpFeed.buildPinnaclePropRows(state.sharpFeed, state.scores);
    state.activeTab = "props";
    sandbox.window.renderAll();
    assert.ok(state.props.some(p => p.sportsbook === "Pinnacle Odds"), "Pinnacle prop rows must carry the Pinnacle Odds book label");
    const propsHtml = getEl("propsTableBody").innerHTML;
    assert.ok(propsHtml.includes("Test Player"), "Pinnacle prop row must render");
    assert.ok(propsHtml.includes("Pinnacle Odds"), "Pinnacle prop row must show the Pinnacle Odds book label");
    assert.ok(propsHtml.includes("Pinnacle sharp feed"), "Pinnacle prop row must show its source");
  });

  it("hides Pinnacle odds across views and persists the toggle", async () => {
    const harness = loadAppUi();
    const { sandbox, getEl, storage } = harness;
    await settle(30);
    const state = sandbox.window.__QUANT_STATE__;
    const startMs = Date.now() + 3600000;
    const capturedAt = Date.now() - 15000;
    const game = gameFixture({
      id: "g-hide-pin", startTimestamp: startMs,
      allOdds: [
        { providerId: "58", providerName: "ESPN BET", awayMl: 150, homeMl: -170, spread: -3.5, homeSpreadOdds: -110, awaySpreadOdds: -110, overUnder: 221.5 },
        { providerId: "pinnacle", providerName: "Pinnacle", sharp: true, sharpSource: "sportsdata-worker", awayMl: 145, homeMl: -165, spread: -3.5, homeSpreadOdds: -108, awaySpreadOdds: -112, overUnder: 220.5 }
      ]
    });
    const event = {
      eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
      away: "Los Angeles Lakers", home: "Boston Celtics", startMs, capturedAt, homeMl: -170, awayMl: 150,
      spread: -3.5, spreadOdds: -110, total: 221.5, started: false,
      latest: { capturedAt, homeMl: -170, awayMl: 150, spread: -3.5, spreadOdds: -110, total: 221.5 },
      props: [{ player: "Pinnacle Player", market: "Total Points", line: 24.5, overOdds: -115, underOdds: -105, capturedAt }]
    };
    state.scores = [game];
    state.sharpFeed = { source: "https://sportsdata-sharp-feed.georginaluna503.workers.dev", fallback: true, provider: "Pinnacle", events: [event] };
    state.sportCat = "all";
    state.leagueFilter = "ALL";
    state.settings.minEdge = -100;
    state.filters.propBook = "ALL";
    state.props = [
      propFixture({ id: "prop-keep", player: "Keep Player", sportsbook: "DraftKings" }),
      ...sandbox.window.SharpFeed.buildPinnaclePropRows(state.sharpFeed, state.scores)
    ];
    state.activeTab = "futures";
    sandbox.window.renderAll();
    assert.ok(getEl("espnOddsTableBody").innerHTML.includes("Pinnacle Odds"));
    const chk = getEl("chkHidePinnacleOdds");
    assert.equal(chk.checked, false);
    chk.checked = true;
    dispatch(chk, "change", { target: chk });
    assert.equal(state.hidePinnacleOdds, true);
    assert.equal(storage.getItem("sa_hide_pinnacle_odds"), "1");
    assert.equal(getEl("espnOddsTableBody").innerHTML.includes("Pinnacle"), false, "hidden Pinnacle odds must leave the odds table");
    assert.equal(getEl("filterOddsProvider").innerHTML.includes("Pinnacle"), false, "hidden Pinnacle must leave the provider filter");

    state.activeTab = "markets";
    sandbox.window.renderAll();
    assert.equal(getEl("marketsTableBody").innerHTML.includes("Pinnacle"), false, "hidden Pinnacle chip must leave market rows");
    assert.equal(getEl("pinnacleMoneylineCard").classList.contains("hidden"), true, "hidden Pinnacle card must close");

    state.activeTab = "props";
    sandbox.window.renderAll();
    const propsHtml = getEl("propsTableBody").innerHTML;
    assert.equal(propsHtml.includes("Pinnacle"), false, "hidden Pinnacle props must leave the props table");
    assert.ok(propsHtml.includes("Keep Player"), "other sportsbook props must remain visible");

    chk.checked = false;
    dispatch(chk, "change", { target: chk });
    assert.equal(state.hidePinnacleOdds, false);
    assert.equal(storage.getItem("sa_hide_pinnacle_odds"), "0");
  });

  it("keeps the previous KPI count while the next progressive matchup job is pending", async () => {
    const harness = loadAppUi({
      beforeAppUi(sandbox) {
        const real = sandbox.window.QuantEngine;
        const stub = Object.create(real);
        Object.defineProperty(stub, "evaluateAllMatchupsProgressive", { value: () => ({ ready: false, pending: true, rows: [] }), enumerable: true });
        sandbox.window.QuantEngine = stub;
      }
    });
    assert.equal(await waitReady(harness), true);
    const { sandbox, getEl } = harness;
    const state = sandbox.window.__QUANT_STATE__;
    state.activeTab = "sources";
    state.scores = [];
    state.sportCat = "all";
    state.leagueFilter = "ALL";
    state.settings.minEdge = -100;
    state._lastEvaluatedMarkets = [{ id: "keep-kpi-1", sport: "hockey", league: "NHL", away: "A", home: "B", bestEdgePct: 5, startTimestamp: Date.now() + 3600000 }];
    sandbox.window.renderAll();
    assert.equal(state.marketsEvaluating, true);
    assert.equal(getEl("kpiGames").textContent, "1", "KPI must not flip to 0 while the new progressive job is pending");
    assert.equal(state._lastEvaluatedMarkets.length, 1);
  });

  it("renders every dashboard tab without throwing", async () => {
    const { sandbox } = loadAppUi();
    await settle(30);
    const state = sandbox.window.__QUANT_STATE__;
    state.scores = [gameFixture()];
    state.props = [];
    state.betBetterProps = [];
    state.betBetterPredictions = [];
    state.betBetterRankings = [];
    state.standings = [];
    state.futures = [];
    state.betLedger = [];
    const tabs = ["live", "markets", "props", "betbetter", "calendar", "recap", "golf", "futures", "lab", "ledger", "sources"];
    for (const tab of tabs) {
      state.activeTab = tab;
      assert.doesNotThrow(() => sandbox.window.renderAll(), `renderAll failed for tab=${tab}`);
    }
  });

  it("shows Pinnacle sharp CLV and draw values in the odds modal for sharp-only snapshots", async () => {
    const { sandbox, getEl } = loadAppUi();
    await settle(30);
    const state = sandbox.window.__QUANT_STATE__;
    const startTs = Date.UTC(2026, 11, 20, 0, 0);
    state.scores = [gameFixture({
      id: "g-sharp-modal", sport: "soccer", league: "EPL",
      away: "ARS", awayFull: "Arsenal", home: "CHE", homeFull: "Chelsea",
      startTimestamp: startTs, status: "In Progress", completed: false,
      allOdds: [{ providerId: "pinnacle", providerName: "Pinnacle", sharp: true, sharpSource: "sportsdata-worker", awayMl: 250, homeMl: 100, drawMl: 280, spread: -0.5, homeSpreadOdds: -115, awaySpreadOdds: -105, overUnder: 2.5 }]
    })];
    state.pregameSnapshots = {
      "g-sharp-modal": {
        league: "EPL", sport: "soccer", matchup: "Arsenal @ Chelsea", startTimestamp: startTs,
        openSource: "Sharp Feed", frozen: true, openTs: startTs - 3600000, closeTs: startTs + 600000,
        openAwayMl: null, openHomeMl: null, openSpread: null, openTotal: null,
        sharp: {
          provider: "Pinnacle", source: "sportsdata-worker",
          openAwayMl: 230, openHomeMl: 120, openDrawMl: 260, openSpread: -0.5, openTotal: 2.5,
          closeAwayMl: 250, closeHomeMl: 100, closeDrawMl: 280, closeSpread: -0.5, closeTotal: 2.5,
          clv: { homeClvPct: 3.77, awayClvPct: -2.06, drawClvPct: -1.71 }
        }
      }
    };
    state.props = []; state.betBetterProps = []; state.betBetterPredictions = []; state.betBetterRankings = []; state.standings = []; state.futures = [];
    state.activeTab = "markets";
    sandbox.window.renderAll();
    const infoBtn = { dataset: { infoGameId: "g-sharp-modal" } };
    dispatch(getEl("marketsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-game-info" ? infoBtn : null) },
      stopPropagation() {}
    });
    const html = getEl("oddsModalBody").innerHTML;
    assert.ok(html.includes("Sharp CLV Record"));
    assert.ok(html.includes("Pinnacle"));
    assert.ok(html.includes("Draw CLV"));
    assert.ok(html.includes("260"));
    assert.ok(html.includes("280"));
    assert.ok(!html.includes("ESPN CLV Record"));
  });
});

describe("KPI flicker", () => {
  it("does not flash a partial KPI count while the progressive slate expands", async () => {
  const partialRows = Array.from({ length: 101 }, (_, i) => ({
    id: `partial-${i}`, sport: "basketball", league: "NBA", away: "A", home: "B",
    bestEdgePct: 5, mlHomeProb: 0.6, mlAwayProb: 0.4, startTimestamp: Date.now() + 3600000
  }));
  const harness = loadAppUi({
    beforeAppUi(sandbox) {
      const real = sandbox.window.QuantEngine;
      const stub = Object.create(real);
      Object.defineProperty(stub, "evaluateAllMatchupsProgressive", { value: () => ({ ready: false, pending: true, rows: partialRows }), enumerable: true });
      sandbox.window.QuantEngine = stub;
    }
  });
  assert.equal(await waitReady(harness), true);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.activeTab = "sources";
  state.sportCat = "all";
  state.leagueFilter = "ALL";
  state.settings.minEdge = -100;
  state._lastKpiGames = 0;
  state._lastEvaluatedMarkets = [];
  state.scores = Array.from({ length: 604 }, (_, i) => ({ id: `slate-${i}`, sport: "basketball", league: "NBA", statusState: "pre", startTimestamp: Date.now() + 3600000 }));
  sandbox.window.renderAll();
  assert.equal(state.marketsEvaluating, true);
  assert.equal(getEl("kpiGames").textContent, "604", "KPI must show the full slate, not the partial 101 rows");
});
});
