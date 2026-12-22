"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { encryptLegacySecretV1 } = require("./legacy-secret-fixture.js");
const {
  dispatch, settle, waitFor, waitReady,
  loadAppUi, gameFixture, propFixture, queryButton
} = require("./app-ui-harness");

function fireValue(getEl, id, type, value) {
  const el = getEl(id);
  el.value = value;
  dispatch(el, type, { target: el });
  return el;
}

function eventWithClosest(map = {}, extra = {}) {
  return {
    target: { closest: (sel) => map[sel] || null },
    stopPropagation() {},
    ...extra
  };
}

describe("App UI listeners (DOM stub)", () => {
  it("wires navigation, filter, pagination and table-sort controls", async () => {
    const sportPills = [
      queryButton({ sport: "basketball" }),
      queryButton({ sport: "golf" }),
      queryButton({ sport: "soccer" })
    ];
    const navTabs = [queryButton({ tab: "markets" }), queryButton({ tab: "props" }), queryButton({ tab: "ledger" })];
    const bbPills = [queryButton({ bbType: "PROPS" }), queryButton({})];
    const marketInds = [{ textContent: "▲" }];
    const propInds = [{ textContent: "▼" }];
    const harness = loadAppUi({
      query: {
        ".sport-pill": sportPills,
        ".nav-tab": navTabs,
        ".bb-nav-pill": bbPills,
        "#marketsThead th[data-sort-col] .sort-ind": marketInds,
        "#propsThead th[data-sort-col] .sort-ind": propInds
      }
    });
    const { sandbox, getEl } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;
    state.scores = [gameFixture()];
    state.props = [propFixture()];

    // Sport pills and nav tabs.
    state.activeTab = "markets";
    dispatch(sportPills[0], "click");
    assert.equal(state.sportCat, "basketball");
    assert.equal(state.leagueFilter, "ALL");
    assert.equal(state.activeTab, "markets");
    state.activeTab = "golf";
    dispatch(sportPills[2], "click");
    assert.equal(state.sportCat, "soccer");
    assert.equal(state.activeTab, "markets");
    state.activeTab = "props";
    dispatch(sportPills[1], "click");
    assert.equal(state.activeTab, "golf");
    dispatch(navTabs[1], "click");
    assert.equal(state.activeTab, "props");
    dispatch(navTabs[0], "click");
    assert.equal(state.activeTab, "markets");

    // League pills: golf stats shortcut, league filter, and ignored clicks.
    dispatch(getEl("leaguePills"), "click", eventWithClosest({ "#btnSubbarGolfStats": {} }));
    assert.equal(state.activeTab, "golf");
    dispatch(getEl("leaguePills"), "click", eventWithClosest({ ".league-pill": { dataset: { league: "NBA" } } }));
    assert.equal(state.leagueFilter, "NBA");
    dispatch(getEl("leaguePills"), "click", eventWithClosest({}));
    assert.equal(state.leagueFilter, "NBA");

    // Calendar, recap, golf and search filters.
    fireValue(getEl, "calendarSearchInput", "input", "lakers");
    assert.equal(state.calendarSearch, "lakers");
    fireValue(getEl, "calendarDateSelect", "change", "2026-12-16");
    assert.equal(state.calendarDateFilter, "2026-12-16");
    fireValue(getEl, "calendarStatusSelect", "change", "live");
    assert.equal(state.calendarStatusFilter, "live");
    fireValue(getEl, "recapSearchInput", "input", "celtics");
    assert.equal(state.recapSearch, "celtics");
    fireValue(getEl, "standingsLeagueSelect", "change", "NBA");
    assert.equal(state.standingsLeagueFilter, "NBA");
    fireValue(getEl, "golfSearchInput", "input", "scheffler");
    assert.equal(state.golfSearch, "scheffler");
    fireValue(getEl, "golfSortSelect", "change", "winProb");
    assert.equal(state.golfSort, "winProb");
    dispatch(getEl("golfTournamentPills"), "click", eventWithClosest({ ".golf-tour-pill": { dataset: { golfId: "tour-1" } } }));
    assert.equal(state.selectedGolfTournamentId, "tour-1");
    dispatch(getEl("golfTournamentPills"), "click", eventWithClosest({}));
    assert.equal(state.selectedGolfTournamentId, "tour-1");

    // Playing-soon toggle and live-score row modal opens.
    const oldClass = getEl("btnFilterPlayingSoon").className;
    dispatch(getEl("btnFilterPlayingSoon"), "click", { currentTarget: getEl("btnFilterPlayingSoon"), target: getEl("btnFilterPlayingSoon") });
    assert.equal(state.filters.playingSoonOnly, true);
    assert.notEqual(getEl("btnFilterPlayingSoon").className, oldClass);
    dispatch(getEl("btnFilterPlayingSoon"), "click", { currentTarget: getEl("btnFilterPlayingSoon"), target: getEl("btnFilterPlayingSoon") });
    assert.equal(state.filters.playingSoonOnly, false);
    for (const id of ["playingSoonTableBody", "liveScoresTableBody"]) {
      dispatch(getEl(id), "click", eventWithClosest({ ".live-score-row": { dataset: { gameId: "g-modal-1" } } }));
      assert.equal(getEl("oddsModal").classList.contains("hidden"), false, `${id} row must open the odds modal`);
      dispatch(getEl("btnCloseOddsModal"), "click");
      assert.equal(getEl("oddsModal").classList.contains("hidden"), true);
      dispatch(getEl(id), "click", eventWithClosest({}));
    }
    const autoChk = getEl("chkLiveAutoRefresh");
    autoChk.checked = false;
    dispatch(autoChk, "change", { target: autoChk });
    assert.equal(state.liveAutoRefresh, false);
    autoChk.checked = true;
    dispatch(autoChk, "change", { target: autoChk });
    assert.equal(state.liveAutoRefresh, true);

    // Calibration mode, backtest controls, and futures filters.
    fireValue(getEl, "selectCalibrationSource", "change", "ESPN");
    assert.equal(state.calibrationMode, "ESPN");
    getEl("selectBacktestMinEdge").value = "3";
    dispatch(getEl("selectBacktestMinEdge"), "change");
    assert.ok(state.backtestResults && typeof state.backtestResults === "object");
    state.sportCat = "basketball";
    getEl("selectBacktestDays").value = "1";
    const backtestFetchBefore = harness.fetchCalls.length;
    const backtestBtn = getEl("btnRunEspnBacktest");
    dispatch(backtestBtn, "click");
    assert.equal(backtestBtn.disabled, true, "backtest button must disable during fetch");
    await waitFor(() => !backtestBtn.disabled && backtestBtn.textContent === "Run ESPN Backtest", 600);
    assert.equal(backtestBtn.textContent, "Run ESPN Backtest");
    assert.ok(harness.fetchCalls.length > backtestFetchBefore, "backtest run must fetch ESPN scoreboards");
    assert.ok(state.backtestResults && typeof state.backtestResults === "object");
    dispatch(getEl("btnRunCalibration"), "click");
    assert.equal(state.calibrationMode, "ESPN");
    assert.equal(getEl("selectCalibrationSource").value, "ESPN");
    dispatch(getEl("filterFuturesMarket"), "change");
    dispatch(getEl("filterOddsProvider"), "change");

    // Prop and market filter controls.
    state.sportCat = "all";
    state.leagueFilter = "ALL";
    fireValue(getEl, "selectMinEdge", "change", "-5");
    assert.equal(state.settings.minEdge, -5);
    fireValue(getEl, "selectSportsbook", "change", "DraftKings");
    assert.equal(state.filters.sportsbook, "DraftKings");
    fireValue(getEl, "filterPropSignal", "change", "OVER");
    assert.equal(state.filters.propSignal, "OVER");
    assert.equal(state.propsPage, 1);
    state.propsPage = 3;
    dispatch(getEl("propMarketPills"), "click", eventWithClosest({ ".prop-market-pill": { dataset: { market: "Points" } } }));
    assert.equal(state.filters.propMarket, "Points");
    assert.equal(state.propsPage, 1);
    dispatch(getEl("propMarketPills"), "click", eventWithClosest({ ".prop-market-pill": { dataset: {} } }));
    assert.equal(state.filters.propMarket, "ALL");
    dispatch(getEl("propMarketPills"), "click", eventWithClosest({}));
    assert.equal(state.filters.propMarket, "ALL");
    dispatch(getEl("btnToggleAllMarkets"), "click");
    assert.equal(state.showAllMarkets, true);
    dispatch(getEl("btnToggleAllMarkets"), "click");
    assert.equal(state.showAllMarkets, false);
    fireValue(getEl, "filterPropBook", "change", "PrizePicks");
    assert.equal(state.filters.propBook, "PrizePicks");
    fireValue(getEl, "filterTeamOu", "change", "TEAM_OVER");
    assert.equal(state.filters.teamOu, "TEAM_OVER");
    fireValue(getEl, "filterTeamOu", "change", "");
    assert.equal(state.filters.teamOu, "ALL");
    fireValue(getEl, "sortMarkets", "change", "EDGE_DESC");
    assert.equal(state.filters.sortMarkets, "EDGE_DESC");
    assert.equal(state.tableSort.markets.col, null);
    assert.equal(marketInds[0].textContent, "");
    state.propsPage = 4;
    fireValue(getEl, "sortProps", "change", "EV_DESC");
    assert.equal(state.filters.sortProps, "EV_DESC");
    assert.equal(state.tableSort.props.col, null);
    assert.equal(state.propsPage, 1);
    assert.equal(propInds[0].textContent, "");
    state.propsPage = 1;
    dispatch(getEl("btnPropsPrev"), "click");
    assert.equal(state.propsPage, 1);
    dispatch(getEl("btnPropsNext"), "click");
    assert.equal(state.propsPage, 2);
    dispatch(getEl("btnPropsPrev"), "click");
    assert.equal(state.propsPage, 1);

    // BetBetter filters and nav pills.
    fireValue(getEl, "searchBetBetter", "input", "saka");
    assert.equal(state.filters.bbSearch, "saka");
    fireValue(getEl, "filterBetBetterType", "change", "PROPS");
    assert.equal(state.filters.bbType, "PROPS");
    dispatch(bbPills[0], "click");
    assert.equal(state.filters.bbType, "PROPS");
    dispatch(bbPills[1], "click");
    assert.equal(state.filters.bbType, "ALL");
    fireValue(getEl, "filterBetBetterSignal", "change", "OVER");
    assert.equal(state.filters.bbSignal, "OVER");

    // Every bound table header toggles sort state and updates its indicator.
    const tables = [
      ["marketsThead", "markets", "matchup", "asc"],
      ["propsThead", "props", "ev", "desc"],
      ["oddsThead", "odds", "time", "desc"],
      ["futuresThead", "futures", "time", "desc"],
      ["bbGamesThead", "bbGames", "matchup", "asc"],
      ["bbPropsThead", "bbProps", "player", "asc"],
      ["bbSrsThead", "bbSrs", "rating", "desc"],
      ["sourcesEndpointsThead", "sourcesEndpoints", "source", "asc"],
      ["backtestSportThead", "backtestSport", "roi", "desc"],
      ["liveScoresThead", "liveScores", "time", "desc"],
      ["playingSoonThead", "playingSoon", "startsIn", "asc"]
    ];
    for (const [theadId, tableKey, col, expectedDir] of tables) {
      const thead = getEl(theadId);
      const cleared = [{ textContent: "▲" }];
      thead._querySelectorAll = () => cleared;
      const ind = { textContent: "" };
      const th = { dataset: { sortCol: col }, querySelector: (sel) => (sel === ".sort-ind" ? ind : null) };
      state.tableSort[tableKey].col = null;
      state.tableSort[tableKey].dir = "desc";
      state.propsPage = 5;
      dispatch(thead, "click", { target: { closest: (sel) => (sel === "th[data-sort-col]" ? th : null) } });
      assert.equal(state.tableSort[tableKey].col, col, `${theadId} must sort ${tableKey} by ${col}`);
      assert.equal(state.tableSort[tableKey].dir, expectedDir, `${theadId} must set direction for ${col}`);
      assert.equal(ind.textContent, expectedDir === "asc" ? "▲" : "▼");
      assert.equal(cleared[0].textContent, "");
      if (tableKey === "props") assert.equal(state.propsPage, 1);
      dispatch(thead, "click", { target: { closest: (sel) => (sel === "th[data-sort-col]" ? th : null) } });
      assert.equal(state.tableSort[tableKey].dir, expectedDir === "asc" ? "desc" : "asc", `${theadId} must toggle direction`);
      assert.equal(ind.textContent, expectedDir === "asc" ? "▼" : "▲");
      dispatch(thead, "click", { target: { closest: () => null } });
    }
  });

  it("wires search, sliders, playback, terminal, theme, language and auto-refresh controls", async () => {
    const harness = loadAppUi();
    const { sandbox, getEl } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;

    // Live countdown branches: paused, standby, decrement, and zero-triggered silent refresh.
    const countdown = harness.intervals.find(i => i.ms === 1000);
    assert.ok(countdown, "expected the live countdown interval to be registered");
    state.liveAutoRefresh = false;
    countdown.fn();
    assert.equal(getEl("liveCountdownBadge").textContent, "Paused");
    state.liveAutoRefresh = true;
    state.activeTab = "markets";
    state.autoRefreshOn = false;
    countdown.fn();
    assert.equal(getEl("liveCountdownBadge").textContent, "Standby");
    state.activeTab = "live";
    countdown.fn();
    assert.equal(getEl("liveCountdownBadge").textContent, "Next: 59s");
    for (let i = 0; i < 59; i++) countdown.fn();
    assert.equal(getEl("liveCountdownBadge").textContent, "Next: 0s");
    await settle(40);
    countdown.fn();
    assert.equal(getEl("liveCountdownBadge").textContent, "Next: 59s", "zero countdown must reset to the refresh interval");

    // Market search input, Escape, and clear button.
    const searchMarkets = getEl("searchMarkets");
    searchMarkets.value = "lakers";
    dispatch(searchMarkets, "input", { target: searchMarkets });
    assert.equal(state.filters.marketSearch, "lakers");
    assert.equal(getEl("btnClearSearchMarkets").classList.contains("hidden"), false);
    searchMarkets.value = "lakers";
    dispatch(searchMarkets, "keydown", { key: "Escape", target: searchMarkets });
    assert.equal(searchMarkets.value, "");
    assert.equal(state.filters.marketSearch, "");
    assert.equal(getEl("btnClearSearchMarkets").classList.contains("hidden"), true);
    searchMarkets.value = "celtics";
    dispatch(searchMarkets, "input", { target: searchMarkets });
    dispatch(getEl("btnClearSearchMarkets"), "click");
    assert.equal(searchMarkets.value, "");
    assert.equal(searchMarkets.focusCount, 1);
    assert.equal(state.filters.marketSearch, "");
    assert.equal(getEl("btnClearSearchMarkets").classList.contains("hidden"), true);

    // Prop and BetBetter search boxes.
    state.propsPage = 3;
    const searchProps = getEl("searchProps");
    searchProps.value = "tatum";
    dispatch(searchProps, "input", { target: searchProps });
    assert.equal(state.filters.propSearch, "tatum");
    assert.equal(state.propsPage, 1);
    const bbSearch = getEl("searchBetBetter");
    bbSearch.value = "arsenal";
    dispatch(bbSearch, "input", { target: bbSearch });
    assert.equal(state.filters.bbSearch, "arsenal");

    // Weight and Kelly sliders (debounced save/render).
    const mw = getEl("inputModelWeight");
    mw.value = "70";
    dispatch(mw, "input", { target: mw });
    assert.equal(state.settings.bbWeight, 0.25, "model weight is capped at the 25% paper limit");
    assert.equal(getEl("lblModelWeight").textContent, "25%");
    const km = getEl("inputKellyMult");
    km.value = "30";
    dispatch(km, "input", { target: km });
    assert.equal(state.settings.kellyMult, 0.3);
    assert.equal(getEl("lblKellyMult").textContent, "0.30x");
    await settle(130);
    assert.equal(state.settings.bbWeight, 0.25, "debounced slider render must preserve the capped weight");
    assert.equal(state.settings.kellyMult, 0.3, "debounced slider render must preserve Kelly multiplier");

    // Theme, mobile view, and language persistence.
    state.theme = "dark";
    dispatch(getEl("btnToggleTheme"), "click");
    assert.equal(state.theme, "light");
    assert.equal(harness.document.body.classList.contains("light-theme"), true);
    assert.equal(harness.storage.getItem("sports_analytics_theme"), "light");
    dispatch(getEl("btnToggleTheme"), "click");
    assert.equal(state.theme, "dark");
    assert.equal(harness.document.body.classList.contains("light-theme"), false);
    dispatch(getEl("btnToggleMobileView"), "click");
    assert.equal(state.mobileView, true);
    assert.equal(harness.storage.getItem("sa_mobile_view"), "1");
    assert.equal(harness.document.body.classList.contains("mobile-view"), true);
    dispatch(getEl("btnToggleMobileView"), "click");
    assert.equal(state.mobileView, false);
    assert.equal(harness.storage.getItem("sa_mobile_view"), "0");
    fireValue(getEl, "selectLanguage", "change", "es");
    assert.equal(state.lang, "es");
    assert.equal(harness.storage.getItem("sa_dashboard_lang"), "es");

    // Terminal visibility and clear.
    state.terminalLogs = [];
    getEl("terminalOutput").innerHTML = "old";
    dispatch(getEl("btnCloseTerminal"), "click");
    assert.equal(state.terminalVisible, false);
    dispatch(getEl("btnToggleTerminal"), "click");
    assert.equal(state.terminalVisible, true);
    dispatch(getEl("btnToggleTerminal"), "click");
    assert.equal(state.terminalVisible, false);
    dispatch(getEl("btnToggleTerminal"), "click");
    assert.equal(state.terminalVisible, true);
    dispatch(getEl("btnClearTerminal"), "click");
    assert.equal(state.terminalLogs.length, 0);
    assert.equal(getEl("terminalOutput").innerHTML, "");

    // Auto-refresh timer on/off.
    state.autoRefreshOn = false;
    dispatch(getEl("btnAutoRefresh"), "click");
    assert.equal(state.autoRefreshOn, true);
    assert.equal(getEl("autoRefreshLabel").textContent, "Auto: 60s");
    assert.match(getEl("autoRefreshDot").className, /emerald/);
    assert.ok(state.autoRefreshTimer, "auto-refresh must create a timer");
    dispatch(getEl("btnAutoRefresh"), "click");
    assert.equal(state.autoRefreshOn, false);
    assert.equal(getEl("autoRefreshLabel").textContent, "Auto: Off");
    assert.match(getEl("autoRefreshDot").className, /slate/);
    assert.equal(state.autoRefreshTimer, null);

    // Refresh buttons complete and reset their labels.
    dispatch(getEl("btnRefreshData"), "click");
    await waitFor(() => !getEl("btnRefreshData").disabled && getEl("refreshBtnText").textContent === "Refresh ESPN", 800);
    assert.equal(getEl("refreshBtnText").textContent, "Refresh ESPN");
    dispatch(getEl("btnRefreshOdds"), "click");
    await waitFor(() => !getEl("btnRefreshOdds").disabled && getEl("refreshOddsText").textContent === "Refresh ML & Odds", 800);
    assert.equal(getEl("refreshOddsText").textContent, "Refresh ML & Odds");

    // BetBetter sync button resets even when BetBetter is disabled.
    state.dataSettings.enableBetBetter = false;
    getEl("refreshBetBetterText").textContent = "Sync BetBetter";
    dispatch(getEl("btnRefreshBetBetter"), "click");
    await waitFor(() => getEl("refreshBetBetterText").textContent === "Sync BetBetter" && !getEl("btnRefreshBetBetter").disabled, 200);
    assert.equal(getEl("refreshBetBetterText").textContent, "Sync BetBetter");
    assert.equal(getEl("btnRefreshBetBetter").disabled, false);
    dispatch(getEl("btnTabSyncBetBetter"), "click");
    await settle(20);
    assert.equal(getEl("btnRefreshBetBetter").clickCount, 1, "tab sync button must click the BetBetter refresh button");

    // Clear cache resets scores and props.
    state.scores = [gameFixture()];
    state.props = [propFixture()];
    dispatch(getEl("btnClearCache"), "click");
    await waitFor(() => state.scores.length === 0 && state.props.length === 0, 400);
    assert.equal(state.scores.length, 0);
    assert.equal(state.props.length, 0);
  });

  it("wires Refresh All Props, backtest import/export and backup import/export controls", async () => {
    const harness = loadAppUi();
    const { sandbox, getEl, createdElements, urlBlobs } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;

    // Refresh All Props scopes by sport, league, book, and market.
    state.sportCat = "basketball";
    state.leagueFilter = "NBA";
    state.filters.propBook = "PrizePicks";
    state.filters.propMarket = "Points";
    state.props = [
      propFixture({ id: "p-in" }),
      propFixture({ id: "p-out", league: "NFL", sport: "football" })
    ];
    state.betBetterProps = [];
    state.dataSettings.enableEspnStats = false;
    dispatch(getEl("btnRefreshAllProps"), "click");
    await waitFor(() => !getEl("btnRefreshAllProps").disabled && getEl("btnRefreshAllProps").textContent === "Sync ESPN Player Stats", 400);
    assert.equal(getEl("btnRefreshAllProps").disabled, false);
    assert.equal(getEl("btnRefreshAllProps").textContent, "Sync ESPN Player Stats");
    state.sportCat = "all";
    state.leagueFilter = "ALL";
    state.filters.propBook = "ALL";
    state.filters.propMarket = "ALL";
    state.props = [];
    dispatch(getEl("btnRefreshAllProps"), "click");
    await settle(30);

    // Backtest dataset controls.
    dispatch(getEl("btnImportBacktestDataset"), "click");
    assert.equal(getEl("btDatasetFileInput").clickCount, 1);
    const btInput = getEl("btDatasetFileInput");
    dispatch(btInput, "change", { target: btInput });
    btInput.files = [{ name: "bad.json", text: async () => "{bad" }];
    dispatch(btInput, "change", { target: btInput });
    await settle(10);
    assert.ok(state.terminalLogs.some(l => /Dataset import error/.test(l.message)));
    btInput.files = [{ name: "empty.json", text: async () => JSON.stringify({ games: [] }) }];
    dispatch(btInput, "change", { target: btInput });
    await settle(10);
    assert.ok(state.terminalLogs.some(l => /no games array found/.test(l.message)));
    const completedGame = gameFixture({
      id: "hist-1", source: "ESPN", completed: true, status: "Final", statusState: "post",
      homeScore: 110, awayScore: 100, startTimestamp: Date.UTC(2026, 11, 10, 0, 30)
    });
    btInput.files = [{ name: "games.json", text: async () => JSON.stringify([completedGame]) }];
    dispatch(btInput, "change", { target: btInput });
    await waitFor(() => state.scores.some(g => g.id === "hist-1"), 300);
    assert.ok(state.scores.some(g => g.id === "hist-1"));
    assert.equal(btInput.value, "", "dataset file input must reset after import");
    assert.ok(state.terminalLogs.some(l => /Imported historical dataset/.test(l.message)));
    assert.ok(state.backtestResults && typeof state.backtestResults === "object");

    // Export dataset warns when empty, then downloads ESPN games.
    state.scores = [];
    const blobCountBefore = urlBlobs.length;
    dispatch(getEl("btnExportBacktestDataset"), "click");
    assert.ok(state.terminalLogs.some(l => /No ESPN games loaded yet/.test(l.message)));
    assert.equal(urlBlobs.length, blobCountBefore);
    state.scores = [gameFixture({ id: "espn-1", source: "ESPN" })];
    dispatch(getEl("btnExportBacktestDataset"), "click");
    assert.equal(urlBlobs.length, blobCountBefore + 1);
    const datasetAnchor = createdElements.find(a => /^espn-historical-dataset-\d{4}-\d{2}-\d{2}\.json$/.test(a.download));
    assert.ok(datasetAnchor, "dataset export must download a dated JSON file");
    const datasetBlob = urlBlobs[urlBlobs.length - 1];
    const datasetPayload = JSON.parse(datasetBlob.textContent);
    assert.equal(datasetPayload.games.length, 1);
    assert.equal(datasetPayload.games[0].id, "espn-1");

    // Dashboard backup export.
    state.pregameSnapshots = { g1: { openHomeMl: -110 } };
    state.scores = [gameFixture({ source: "ESPN" })];
    state.props = [propFixture({ sportsbook: "PrizePicks" })];
    state.betBetterProps = [propFixture({ id: "bb-backup", sportsbook: "BetBetter" })];
    state.betLedger = [{ id: "bet-1" }];
    const backupBlobBefore = urlBlobs.length;
    dispatch(getEl("btnExportDashboardBackup"), "click");
    assert.equal(urlBlobs.length, backupBlobBefore + 1);
    const backupAnchor = createdElements.find(a => /^sports-analytics-backup-\d{4}-\d{2}-\d{2}\.json$/.test(a.download));
    assert.ok(backupAnchor, "backup export must download a dated JSON file");
    assert.match(getEl("dsSettingsFeedback").textContent, /^Exported dashboard backup JSON/);
    const backupPayload = JSON.parse(urlBlobs[urlBlobs.length - 1].textContent);
    assert.equal(backupPayload.prizePicksProps.length, 1);
    assert.equal(backupPayload.betLedger.length, 1);

    // Dashboard backup import click and file branches.
    dispatch(getEl("btnImportDashboardBackup"), "click");
    assert.equal(getEl("backupFileInput").clickCount, 1);
    const backupInput = getEl("backupFileInput");
    dispatch(backupInput, "change", { target: backupInput });
    backupInput.files = [{ name: "bad.json", text: async () => "{bad" }];
    dispatch(backupInput, "change", { target: backupInput });
    await settle(10);
    assert.match(getEl("dsSettingsFeedback").textContent, /^Backup import error:/);
    assert.equal(backupInput.value, "");
    backupInput.files = [{
      name: "backup.json",
      text: async () => JSON.stringify({
        dataSettings: { autoRefreshSec: 77, cacheTtlMin: 33 },
        settings: { kellyMult: 0.4, bbWeight: 0.5, minEdge: 1 },
        pregameSnapshots: { "snap-1": { openHomeMl: -110 } },
        scores: [gameFixture({ id: "backup-game-1" })],
        espnHistoricalDataset: { games: [completedGame] },
        betBetterProps: [propFixture({ id: "bb-1", sportsbook: "BetBetter", source: "BetBetter" })],
        prizePicksProps: [propFixture({ id: "pp-1", sportsbook: "PrizePicks" })],
        betLedger: [{ id: "bet-imported" }]
      })
    }];
    dispatch(backupInput, "change", { target: backupInput });
    await settle(30);
    assert.equal(state.dataSettings.autoRefreshSec, 77);
    assert.equal(state.dataSettings.cacheTtlMin, 33);
    assert.equal(getEl("dsAutoRefreshSec").value, "77");
    assert.equal(state.settings.kellyMult, 0.4);
    assert.ok(state.pregameSnapshots["snap-1"]);
    assert.equal(state.betLedger[0].id, "bet-imported");
    assert.ok(state.scores.some(g => g.id === "backup-game-1"));
    assert.ok(state.betBetterProps.some(p => p.id === "bb-1"));
    assert.ok(state.props.some(p => p.id === "pp-1"));
    assert.match(getEl("dsSettingsFeedback").textContent, /^Imported backup from backup\.json/);
    assert.equal(backupInput.value, "");

    // Legacy backup keys: modelParams and clientOddsSnapshots.
    backupInput.files = [{
      name: "legacy.json",
      text: async () => JSON.stringify({ modelParams: { kellyMult: 0.15 }, clientOddsSnapshots: { "snap-2": { openSpread: -2 } } })
    }];
    dispatch(backupInput, "change", { target: backupInput });
    await settle(20);
    assert.equal(state.settings.kellyMult, 0.15);
    assert.ok(state.pregameSnapshots["snap-2"]);
    assert.match(getEl("dsSettingsFeedback").textContent, /^Imported backup from legacy\.json/);
  });

  it("Save & Apply serializes token encryption so a newer token wins", async () => {
    let releaseFirst;
    const gate = new Promise((resolve) => { releaseFirst = resolve; });
    const harness = loadAppUi({
      beforeAppUi: (sandbox) => {
        const realCrypto = sandbox.window.crypto;
        sandbox.window.crypto = new Proxy(realCrypto, {
          get(target, prop) {
            if (prop === "subtle") {
              return new Proxy(target.subtle, {
                get(subtle, method) {
                  if (method === "encrypt") {
                    return async (alg, key, data) => {
                      const text = new TextDecoder().decode(data);
                      if (text === "token-A") await gate;
                      return subtle.encrypt(alg, key, data);
                    };
                  }
                  const value = subtle[method];
                  return typeof value === "function" ? value.bind(subtle) : value;
                }
              });
            }
            const value = target[prop];
            return typeof value === "function" ? value.bind(target) : value;
          }
        });
      }
    });
    const { sandbox, getEl } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;
    const secretKey = "apexquant_espn_dashboard_v3__secret_sbr_token";
    getEl("dsSbrToken").value = "token-A";
    dispatch(getEl("btnSaveDataSettings"), "click");
    await settle(30);
    getEl("dsSbrToken").value = "token-B";
    dispatch(getEl("btnSaveDataSettings"), "click");
    await settle(30);
    assert.equal(harness.storage.map.has(secretKey), false, "second token save must wait behind the blocked first encryption");
    releaseFirst();
    await waitFor(() => harness.storage.map.has(secretKey), 1500);
    await settle(100);
    assert.equal(state.dataSettings.sbrProxyToken, "token-B");
    const envelope = JSON.parse(harness.storage.map.get(secretKey));
    assert.equal(envelope.format, "sports-dashboard-secret-v2");
    assert.equal(envelope.scheme, "local-key");
    assert.equal(harness.storage.map.get(secretKey).includes("token-B"), false);
    const reloaded = loadAppUi({ storage: Object.fromEntries(harness.storage.map) });
    await waitReady(reloaded);
    assert.equal(reloaded.sandbox.window.__QUANT_STATE__.dataSettings.sbrProxyToken, "token-B");
  });

  it("new token typed in Save & Apply replaces a stored token that failed to decrypt without reload", async () => {
    const secretKey = "apexquant_espn_dashboard_v3__secret_sbr_token";
    const badEnvelope = await encryptLegacySecretV1("old-token", "Wrong_Passphrase");
    const harness = loadAppUi({ storage: { [secretKey]: JSON.stringify(badEnvelope) } });
    const { sandbox, getEl } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;
    const rawBefore = harness.storage.map.get(secretKey);
    assert.equal(state.dataSettings.sbrProxyToken, "", "a token that fails to decrypt must not load as a value");

    // A blank Save keeps the old ciphertext because the user typed no replacement.
    getEl("dsSbrToken").value = "";
    dispatch(getEl("btnSaveDataSettings"), "click");
    await settle(80);
    assert.equal(harness.storage.map.get(secretKey), rawBefore, "blank save must keep an undecryptable token");

    getEl("dsSbrToken").value = "fresh-token";
    dispatch(getEl("btnSaveDataSettings"), "click");
    await waitFor(() => harness.storage.map.get(secretKey) !== rawBefore, 1500);
    const rawAfter = harness.storage.map.get(secretKey);
    assert.equal(rawAfter.includes("fresh-token"), false);
    const freshEnvelope = JSON.parse(rawAfter);
    assert.equal(freshEnvelope.format, "sports-dashboard-secret-v2");
    assert.equal(freshEnvelope.scheme, "local-key");
    assert.equal(state.dataSettings.sbrProxyToken, "fresh-token");
    const reloaded = loadAppUi({ storage: Object.fromEntries(harness.storage.map) });
    await waitReady(reloaded);
    assert.equal(reloaded.sandbox.window.__QUANT_STATE__.dataSettings.sbrProxyToken, "fresh-token");
  });

  it("locks an old-format token with a clear notice and replaces it when the token is re-entered", async () => {
    const secretKey = "apexquant_espn_dashboard_v3__secret_sbr_token";
    const legacy = await encryptLegacySecretV1("old-v1-token");
    const harness = loadAppUi({ storage: { [secretKey]: JSON.stringify(legacy) } });
    await waitReady(harness);
    const { getEl } = harness;
    const state = harness.sandbox.window.__QUANT_STATE__;
    assert.equal(state.dataSettings.sbrProxyToken, "", "old-format token must stay locked and empty");
    assert.equal(state.secretLocks.sbrProxyToken.locked, true);
    assert.equal(state.secretLocks.sbrProxyToken.reason, "old-format");
    assert.equal(harness.storage.map.get(secretKey), JSON.stringify(legacy), "old envelope must stay intact until re-entry");
    assert.match(getEl("sbrTokenLockNotice").textContent, /old format and is locked/i);
    assert.equal(getEl("sbrTokenLockNotice").classList.contains("hidden"), false);
    assert.match(getEl("sbrSyncFeedback").textContent, /old format and is locked|Skip SBR Sync/i);

    // Re-enter the token through Save & Apply; the new v2 envelope replaces the old one.
    getEl("dsSbrToken").value = "reentered-token";
    dispatch(getEl("btnSaveDataSettings"), "click");
    await waitFor(() => {
      try { return JSON.parse(harness.storage.map.get(secretKey) || "{}").format === "sports-dashboard-secret-v2"; } catch (_) { return false; }
    }, 1500);
    const raw = harness.storage.map.get(secretKey);
    const envelope = JSON.parse(raw);
    assert.equal(envelope.format, "sports-dashboard-secret-v2");
    assert.equal(envelope.scheme, "local-key");
    assert.equal(raw.includes("reentered-token"), false);
    assert.equal(state.secretLocks.sbrProxyToken, undefined, "re-entry must clear the lock");
    assert.equal(getEl("sbrTokenLockNotice").classList.contains("hidden"), true);
    const reloaded = loadAppUi({ storage: Object.fromEntries(harness.storage.map) });
    await waitReady(reloaded);
    assert.equal(reloaded.sandbox.window.__QUANT_STATE__.dataSettings.sbrProxyToken, "reentered-token");
  });

  it("wires data settings, prop table actions, modal bodies, compliance footer and error listeners", async () => {
    const harness = loadAppUi();
    const { sandbox, getEl, document } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;

    // Save data settings with clamping and auto-refresh label update.
    getEl("dsEnableEspnSite").checked = false;
    getEl("dsEnableEspnCore").checked = false;
    getEl("dsEnableEspnStats").checked = true;
    getEl("dsEnableBetBetter").checked = false;
    getEl("dsEnablePrizePicks").checked = true;
    getEl("dsCacheTtlMin").value = "999";
    getEl("dsAutoRefreshSec").value = "30";
    getEl("dsLookbackDays").value = "9";
    getEl("dsUpcomingDays").value = "2";
    getEl("dsConcurrency").value = "1";
    getEl("dsTimeoutMs").value = "8000";
    getEl("dsMinEvPct").value = "5.5";
    getEl("dsMinProbPct").value = "60";
    getEl("dsStrongHitPct").value = "70";
    getEl("dsMcTrials").value = "800";
    getEl("dsBetBetterUrl").value = "  https://bb.example  ";
    getEl("dsCorsProxyUrl").value = "  https://proxy.example  ";
    getEl("dsSbrToken").value = "  saved-sbr-token  ";
    state.autoRefreshOn = true;
    dispatch(getEl("btnSaveDataSettings"), "click");
    assert.equal(state.dataSettings.sbrProxyToken, "saved-sbr-token");
    const settingsKey = "apexquant_espn_dashboard_v3__data_settings";
    const secretKey = "apexquant_espn_dashboard_v3__secret_sbr_token";
    await waitFor(() => harness.storage.map.has(secretKey), 1500);
    const storedSettings = JSON.parse(harness.storage.map.get(settingsKey) || "{}");
    assert.equal(storedSettings.sbrProxyToken, undefined, "plaintext SBR token must not be stored in the settings key");
    const secretRaw = harness.storage.map.get(secretKey) || "";
    assert.equal(secretRaw.includes("saved-sbr-token"), false, "encrypted store must not contain the plaintext token");
    const secretEnvelope = JSON.parse(secretRaw);
    assert.equal(secretEnvelope.format, "sports-dashboard-secret-v2");
    assert.equal(secretEnvelope.cipher, "AES-GCM-256");
    assert.equal(secretEnvelope.scheme, "local-key");
    assert.equal(secretEnvelope.iv.length > 0, true);
    assert.equal(secretRaw.includes("saved-sbr-token"), false);
    assert.equal(state.dataSettings.enableEspnSite, false);
    assert.equal(state.dataSettings.enableEspnCore, false);
    assert.equal(state.dataSettings.enableEspnStats, true);
    assert.equal(state.dataSettings.enableBetBetter, false);
    assert.equal(state.dataSettings.enablePrizePicks, true);
    assert.equal(state.dataSettings.cacheTtlMin, 240);
    assert.equal(state.dataSettings.autoRefreshSec, 30);
    assert.equal(state.dataSettings.espnLookbackDays, 7);
    assert.equal(state.dataSettings.espnUpcomingDays, 2);
    assert.equal(state.dataSettings.maxConcurrency, 2);
    assert.equal(state.dataSettings.requestTimeoutMs, 8000);
    assert.equal(state.dataSettings.minEvPct, 5.5);
    assert.equal(state.dataSettings.minWinProbPct, 60);
    assert.equal(state.dataSettings.strongHitRatePct, 70);
    assert.equal(state.dataSettings.mcTrials, 800);
    assert.equal(state.dataSettings.betBetterBaseUrl, "https://bb.example");
    assert.equal(state.dataSettings.corsProxyUrl, "https://proxy.example");
    assert.match(getEl("dsSettingsFeedback").textContent, /^Settings saved & applied/);
    assert.equal(getEl("autoRefreshLabel").textContent, "Auto: 30s");
    assert.ok(state.autoRefreshTimer, "saving settings while auto-refresh is on must recreate the timer");

    // Reset data settings to defaults while auto-refresh is on: timer and label must follow the 60s default.
    assert.ok(state.autoRefreshTimer, "saving settings must create the auto-refresh timer before reset");
    const timerBeforeReset = state.autoRefreshTimer;
    dispatch(getEl("btnResetDataSettings"), "click");
    assert.notEqual(state.autoRefreshTimer, timerBeforeReset, "reset must replace the auto-refresh timer");
    assert.equal(getEl("autoRefreshLabel").textContent, "Auto: 60s");
    state.autoRefreshOn = false;
    assert.equal(state.dataSettings.enableEspnSite, true);
    assert.equal(state.dataSettings.cacheTtlMin, 15);
    assert.equal(state.dataSettings.autoRefreshSec, 60);
    assert.equal(state.dataSettings.betBetterBaseUrl, "https://betbetter.world");
    assert.equal(state.dataSettings.corsProxyUrl, "");
    assert.equal(getEl("dsAutoRefreshSec").value, "60");
    assert.equal(getEl("dsEnableEspnSite").checked, true);
    assert.equal(state.dataSettings.sbrProxyToken, "saved-sbr-token", "Reset Defaults must keep the SBR token");
    assert.equal(getEl("dsSbrToken").value, "saved-sbr-token");
    assert.equal(getEl("dsSbrToken").type, "password");
    assert.equal(getEl("dsSettingsFeedback").textContent, "Data settings reset to defaults.");

    // Recalibrate all ESPN data.
    state.props = [];
    state.betBetterProps = [];
    state.dataSettings.enableEspnStats = true;
    dispatch(getEl("btnRecalibrateAllEspn"), "click");
    await waitFor(() => /^ESPN calibration complete/.test(getEl("dsSettingsFeedback").textContent), 400);
    assert.match(getEl("dsSettingsFeedback").textContent, /^ESPN calibration complete \(\d+ player profiles\)/);

    // Prop table reset filters branch.
    state.props = [propFixture()];
    state.sportCat = "basketball";
    state.leagueFilter = "NBA";
    state.filters.propSignal = "OVER";
    state.filters.propMarket = "Points";
    state.filters.propBook = "PrizePicks";
    state.filters.propSearch = "tatum";
    state.propsPage = 3;
    getEl("filterPropSignal").value = "OVER";
    getEl("filterPropBook").value = "PrizePicks";
    getEl("searchProps").value = "tatum";
    dispatch(getEl("propsTableBody"), "click", eventWithClosest({ "#btnResetPropFilters": {} }));
    assert.equal(state.sportCat, "all");
    assert.equal(state.leagueFilter, "ALL");
    assert.equal(state.filters.propSignal, "ALL");
    assert.equal(state.filters.propMarket, "ALL");
    assert.equal(state.filters.propBook, "ALL");
    assert.equal(state.filters.propSearch, "");
    assert.equal(state.propsPage, 1);
    assert.equal(getEl("filterPropSignal").value, "ALL");
    assert.equal(getEl("filterPropBook").value, "ALL");
    assert.equal(getEl("searchProps").value, "");

    // Prop status sync branch.
    const statusBtn = {
      dataset: { espnPlayer: "Jayson Tatum", espnSport: "basketball", espnLeague: "nba", espnTeam: "BOS", espnAthleteId: "4065648" },
      textContent: "Sync Stats"
    };
    let stopped = 0;
    dispatch(getEl("propsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-espn-status" ? statusBtn : null) },
      stopPropagation() { stopped += 1; }
    });
    assert.equal(stopped, 1);
    assert.equal(statusBtn.textContent, "Syncing...");
    const statusFetchBefore = harness.fetchCalls.length;
    await settle(50);
    assert.ok(harness.fetchCalls.length > statusFetchBefore, "prop status button must call ESPN for player stats");
    assert.equal(state.props.length, 1);

    // Prop info and row modal opens, plus close button and ignored clicks.
    stopped = 0;
    dispatch(getEl("propsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-prop-info" ? { dataset: { infoPropId: "prop-1" } } : null) },
      stopPropagation() { stopped += 1; }
    });
    assert.equal(stopped, 1);
    assert.match(getEl("propModalTitle").textContent, /Jayson Tatum/);
    assert.equal(getEl("propModal").classList.contains("hidden"), false);
    dispatch(getEl("btnClosePropModal"), "click");
    assert.equal(getEl("propModal").classList.contains("hidden"), true);
    assert.equal(getEl("propModal").classList.contains("flex"), false);
    dispatch(getEl("propsTableBody"), "click", eventWithClosest({ ".prop-row": { dataset: { propId: "prop-1" } } }));
    assert.equal(getEl("propModal").classList.contains("hidden"), false);
    dispatch(getEl("btnClosePropModal"), "click");
    dispatch(getEl("propsTableBody"), "click", eventWithClosest({}));

    // Virtualized prop scroll listener throttles with requestAnimationFrame.
    state.activeTab = "props";
    state._lastFilteredProps = [];
    getEl("propsTableBody").innerHTML = "";
    const wrap = getEl("propsVirtualScrollWrap");
    dispatch(wrap, "scroll");
    dispatch(wrap, "scroll");
    await settle(15);
    assert.match(getEl("propsTableBody").innerHTML, /No player props (match the current filters|loaded yet)/, "scroll must re-render the prop table");
    getEl("propsTableBody").innerHTML = "";
    dispatch(wrap, "scroll");
    await settle(15);
    assert.match(getEl("propsTableBody").innerHTML, /No player props (match the current filters|loaded yet)/, "throttle flag must reset after the animation frame");

    // Odds modal bodies: info button, row click, and ignored click for all six containers.
    state.scores = [gameFixture()];
    const bodyIds = ["marketsTableBody", "topProbableMoneylinesBody", "topProbableSpreadsBody", "espnOddsTableBody", "calendarGridContainer", "matchRecapContainer"];
    for (const cid of bodyIds) {
      let localStopped = 0;
      dispatch(getEl(cid), "click", {
        target: { closest: (sel) => (sel === ".btn-game-info" ? { dataset: { infoGameId: "g-modal-1" } } : null) },
        stopPropagation() { localStopped += 1; }
      });
      assert.equal(localStopped, 1, `${cid} info button must stop propagation`);
      assert.equal(getEl("oddsModal").classList.contains("hidden"), false, `${cid} info button must open odds modal`);
      dispatch(getEl("btnCloseOddsModal"), "click");
      assert.equal(getEl("oddsModal").classList.contains("hidden"), true);
      dispatch(getEl(cid), "click", eventWithClosest({ ".market-row, .odds-row": { dataset: { gameId: "g-modal-1" } } }));
      assert.equal(getEl("oddsModal").classList.contains("hidden"), false, `${cid} row must open odds modal`);
      dispatch(getEl("btnCloseOddsModal"), "click");
      dispatch(getEl(cid), "click", eventWithClosest({}));
    }
    dispatch(getEl("oddsModalBody"), "click", eventWithClosest({}));

    // Compliance footer link switches to sources and scrolls.
    dispatch(getEl("dashboardComplianceFooter"), "click", eventWithClosest({ "#btnOpenComplianceSources": {} }));
    assert.equal(state.activeTab, "sources");
    assert.equal(getEl("complianceCreditsSection").scrollCount, 1);
    assert.equal(getEl("complianceCreditsSection").lastScroll.behavior, "smooth");

    // Prop and PrizePicks modal backdrop clicks close their modals.
    getEl("propModal").classList.remove("hidden");
    getEl("propModal").classList.add("flex");
    dispatch(getEl("propModal"), "click", { target: getEl("propModal") });
    assert.equal(getEl("propModal").classList.contains("hidden"), true);
    getEl("ppModal").classList.remove("hidden");
    getEl("ppModal").classList.add("flex");
    dispatch(getEl("ppModal"), "click", { target: getEl("ppModal") });
    assert.equal(getEl("ppModal").classList.contains("hidden"), true);
    dispatch(getEl("propModal"), "click", { target: {} });

    // Escape closes all three modals.
    for (const id of ["oddsModal", "propModal", "ppModal"]) {
      getEl(id).classList.remove("hidden");
      getEl(id).classList.add("flex");
    }
    dispatch(document, "keydown", { key: "Escape" });
    for (const id of ["oddsModal", "propModal", "ppModal"]) {
      assert.equal(getEl(id).classList.contains("hidden"), true, `${id} must close on Escape`);
      assert.equal(getEl(id).classList.contains("flex"), false);
    }

    // Window error listeners log warnings.
    dispatch(sandbox, "error", { message: "boom" });
    dispatch(sandbox, "unhandledrejection", { reason: { message: "reject" } });
    assert.ok(state.terminalLogs.some(l => /Runtime error: boom/.test(l.message)));
    assert.ok(state.terminalLogs.some(l => /Async error: reject/.test(l.message)));
  });

  it("wires PrizePicks modal, progress, JSON paste and file import listeners", async () => {
    const harness = loadAppUi();
    const { sandbox, getEl } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;

    // Open, show, close and hide controls for the PrizePicks modal and progress bars.
    getEl("ppFloatingProgress").classList.add("hidden");
    getEl("ppProgressWrap").classList.remove("hidden");
    dispatch(getEl("btnOpenPrizePicks"), "click");
    assert.equal(getEl("ppModal").classList.contains("hidden"), false);
    assert.equal(getEl("ppModal").classList.contains("flex"), true);
    assert.equal(getEl("ppFloatingProgress").classList.contains("hidden"), true);
    dispatch(getEl("btnClosePpModal"), "click");
    assert.equal(getEl("ppModal").classList.contains("hidden"), true);
    assert.equal(getEl("ppModal").classList.contains("flex"), false);
    getEl("ppFloatingProgress").classList.remove("hidden");
    dispatch(getEl("btnShowPpModal"), "click");
    assert.equal(getEl("ppFloatingProgress").classList.contains("hidden"), true);
    assert.equal(getEl("ppModal").classList.contains("hidden"), false);
    state.ppImportHideBar = false;
    getEl("ppProgressPct").textContent = "50%";
    getEl("ppFloatingProgress").classList.add("hidden");
    dispatch(getEl("btnHidePpModal"), "click");
    assert.equal(getEl("ppModal").classList.contains("hidden"), true);
    assert.equal(getEl("ppFloatingProgress").classList.contains("hidden"), false);
    getEl("ppModal").classList.remove("hidden");
    getEl("ppProgressPct").textContent = "100%";
    getEl("ppFloatingProgress").classList.add("hidden");
    dispatch(getEl("btnHidePpModal"), "click");
    assert.equal(getEl("ppFloatingProgress").classList.contains("hidden"), true);
    dispatch(getEl("btnHidePpProgress"), "click");
    assert.equal(state.ppImportHideBar, true);
    assert.equal(getEl("ppProgressWrap").classList.contains("hidden"), true);
    state.ppImportHideBar = false;
    getEl("ppFloatingProgress").classList.remove("hidden");
    dispatch(getEl("btnHidePpFloat"), "click");
    assert.equal(state.ppImportHideBar, true);
    assert.equal(getEl("ppFloatingProgress").classList.contains("hidden"), true);

    // File input: no file, bad JSON, read error, and empty valid JSON.
    const ppFile = getEl("ppFileInput");
    dispatch(ppFile, "change", { target: ppFile });
    ppFile.files = [{ name: "bad.json", text: async () => "{bad" }];
    dispatch(ppFile, "change", { target: ppFile });
    await settle(10);
    assert.match(getEl("ppFeedback").textContent, /^File parse error:/);
    assert.equal(ppFile.value, "");
    ppFile.files = [{ name: "broken.json", text: async () => { throw new Error("disk read"); } }];
    dispatch(ppFile, "change", { target: ppFile });
    await settle(10);
    assert.match(getEl("ppFeedback").textContent, /^File parse error: disk read/);
    assert.equal(ppFile.value, "");
    getEl("ppProgressPct").textContent = "0%";
    ppFile.files = [{ name: "empty.json", text: async () => "{}" }];
    dispatch(ppFile, "change", { target: ppFile });
    await waitFor(() => /^Valid JSON, but no PrizePicks projections/.test(getEl("ppFeedback").textContent), 200);
    assert.match(getEl("ppFeedback").textContent, /^Valid JSON, but no PrizePicks projections/);
    assert.equal(getEl("ppProgressPct").textContent, "100%");
    assert.equal(ppFile.value, "");

    // Paste JSON: empty, invalid, disabled, then a successful projection import.
    state.dataSettings.enablePrizePicks = true;
    getEl("ppRawJson").value = "   ";
    dispatch(getEl("btnParsePrizePicksJson"), "click");
    await settle(5);
    assert.equal(getEl("ppFeedback").textContent, "Paste PrizePicks JSON first.");
    getEl("ppRawJson").value = "{bad";
    dispatch(getEl("btnParsePrizePicksJson"), "click");
    await settle(10);
    assert.match(getEl("ppFeedback").textContent, /^Invalid JSON:/);
    const ppRaw = JSON.stringify({
      data: [{
        type: "projection", id: "proj-1",
        attributes: { line_score: 2.5, start_time: "2026-12-16T18:00:00Z", description: "vs NYK", game_id: "g-1", odds_type: "standard" },
        relationships: {
          new_player: { data: { id: "ath-1" } },
          league: { data: { id: "lg-1" } },
          stat_type: { data: { id: "st-1" } },
          duration: { data: { id: "dur-1" } }
        }
      }],
      included: [
        { type: "new_player", id: "ath-1", attributes: { display_name: "Test Player", team: "BOS", team_name: "Celtics", position: "SF", league: "NBA" } },
        { type: "league", id: "lg-1", attributes: { name: "NBA" } },
        { type: "stat_type", id: "st-1", attributes: { name: "Points" } },
        { type: "duration", id: "dur-1", attributes: { name: "Full Game" } }
      ]
    });
    state.dataSettings.enablePrizePicks = false;
    getEl("ppRawJson").value = ppRaw;
    dispatch(getEl("btnParsePrizePicksJson"), "click");
    await settle(10);
    assert.equal(getEl("ppFeedback").textContent, "PrizePicks import is disabled in Data Providers settings.");
    state.dataSettings.enablePrizePicks = true;
    state.props = [];
    getEl("ppRawJson").value = ppRaw;
    dispatch(getEl("btnParsePrizePicksJson"), "click");
    await waitFor(() => /^Imported 1 PrizePicks projections/.test(getEl("ppFeedback").textContent), 300);
    assert.match(getEl("ppFeedback").textContent, /^Imported 1 PrizePicks projections/);
    assert.ok(state.props.some(p => p.player === "Test Player" && p.sportsbook === "PrizePicks"), "PrizePicks import must add parsed props");
    assert.equal(state.filters.propBook, "PrizePicks");
    assert.equal(getEl("filterPropBook").value, "PrizePicks");
    assert.equal(getEl("ppProgressPct").textContent, "100%");
    await settle(30);
  });

  it("wires BetBetter import, clear, row modal and sync listeners", async () => {
    const harness = loadAppUi();
    const { sandbox, getEl, fetchCalls } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;
    state.scores = [gameFixture()];
    state.props = [propFixture()];
    state.betBetterProps = [propFixture({ id: "bb-prop-1", sportsbook: "BetBetter", source: "BetBetter" })];

    // Toggle import panel.
    dispatch(getEl("btnToggleBbImport"), "click");
    assert.equal(getEl("bbImportPanel").classList.contains("hidden"), true);
    dispatch(getEl("btnToggleBbImport"), "click");
    assert.equal(getEl("bbImportPanel").classList.contains("hidden"), false);

    // Paste import: empty, invalid, empty picks, valid pick, and clear.
    getEl("bbPropsJsonInput").value = "";
    dispatch(getEl("btnImportBbProps"), "click");
    await settle(5);
    assert.equal(getEl("bbImportFeedback").textContent, "Paste BetBetter JSON ({ picks: [...] }) or choose a JSON file first.");
    getEl("bbPropsJsonInput").value = "{bad";
    dispatch(getEl("btnImportBbProps"), "click");
    await settle(10);
    assert.match(getEl("bbImportFeedback").textContent, /^Invalid JSON:/);
    getEl("bbPropsJsonInput").value = JSON.stringify({ picks: [] });
    dispatch(getEl("btnImportBbProps"), "click");
    await settle(10);
    assert.equal(getEl("bbImportFeedback").textContent, "Valid JSON, but no picks/props array found (expected { picks: [...] }).");
    state.dataSettings.enableEspnStats = false;
    getEl("bbImportLeague").value = "soccer/epl";
    getEl("bbPropsJsonInput").value = JSON.stringify({
      picks: [{ player: "Test Player", selection: "Test Player Over 2.5 Shots", line: 2.5, game: "A vs B", start_time: "2026-12-16T18:00:00Z" }]
    });
    dispatch(getEl("btnImportBbProps"), "click");
    await waitFor(() => /^Imported 1 BetBetter props/.test(getEl("bbImportFeedback").textContent), 200);
    assert.match(getEl("bbImportFeedback").textContent, /^Imported 1 BetBetter props/);
    assert.ok(state.betBetterProps.some(p => p.player === "Test Player"));
    assert.ok(state.props.some(p => p.player === "Test Player" && p.sportsbook === "BetBetter"));
    assert.ok(state.terminalLogs.some(l => /Imported 1 BetBetter props \(EPL\)/.test(l.message)));
    dispatch(getEl("btnClearBbImported"), "click");
    assert.equal(state.betBetterProps.length, 0);
    assert.equal(state.props.some(p => p.sportsbook === "BetBetter"), false);
    assert.equal(getEl("bbImportFeedback").textContent, "Cleared BetBetter props.");

    // File input: no file, read error, and valid JSON copied into the textarea.
    const bbFile = getEl("bbPropsFileInput");
    dispatch(bbFile, "change", { target: bbFile });
    bbFile.files = [{ name: "broken.json", text: async () => { throw new Error("disk read"); } }];
    dispatch(bbFile, "change", { target: bbFile });
    await settle(10);
    assert.match(getEl("bbImportFeedback").textContent, /^File read error: disk read/);
    assert.equal(bbFile.value, "");
    const emptyPicksRaw = JSON.stringify({ picks: [] });
    bbFile.files = [{ name: "empty.json", text: async () => emptyPicksRaw }];
    dispatch(bbFile, "change", { target: bbFile });
    await settle(10);
    assert.equal(getEl("bbPropsJsonInput").value, emptyPicksRaw);
    assert.equal(getEl("bbImportFeedback").textContent, "Valid JSON, but no picks/props array found (expected { picks: [...] }).");
    assert.equal(bbFile.value, "");

    // BetBetter game rows open the odds modal from info buttons and rows.
    for (const cid of ["betBetterPredBody", "bbTopProbableMoneylinesBody", "bbTopProbableSpreadsBody"]) {
      let stopped = 0;
      dispatch(getEl(cid), "click", {
        target: { closest: (sel) => (sel === ".btn-game-info" ? { dataset: { infoGameId: "g-modal-1" } } : null) },
        stopPropagation() { stopped += 1; }
      });
      assert.equal(stopped, 1);
      assert.equal(getEl("oddsModal").classList.contains("hidden"), false);
      dispatch(getEl("btnCloseOddsModal"), "click");
      dispatch(getEl(cid), "click", eventWithClosest({ ".bb-game-row": { dataset: { gameId: "g-modal-1" } } }));
      assert.equal(getEl("oddsModal").classList.contains("hidden"), false);
      dispatch(getEl("btnCloseOddsModal"), "click");
      dispatch(getEl(cid), "click", eventWithClosest({}));
    }

    // BetBetter prop info and row clicks open the prop modal.
    state.betBetterProps = [propFixture({ id: "bb-prop-1", sportsbook: "BetBetter", source: "BetBetter" })];
    getEl("propModal").classList.add("hidden");
    let stopped = 0;
    dispatch(getEl("betBetterPropsBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-prop-info" ? { dataset: { infoPropId: "bb-prop-1" } } : null) },
      stopPropagation() { stopped += 1; }
    });
    assert.equal(stopped, 1);
    assert.equal(getEl("propModal").classList.contains("hidden"), false);
    dispatch(getEl("btnClosePropModal"), "click");
    dispatch(getEl("betBetterPropsBody"), "click", eventWithClosest({ ".bb-prop-row": { dataset: { propId: "bb-prop-1" } } }));
    assert.equal(getEl("propModal").classList.contains("hidden"), false);
    dispatch(getEl("btnClosePropModal"), "click");
    dispatch(getEl("betBetterPropsBody"), "click", eventWithClosest({}));

    // Enabled BetBetter sync fetches feeds and resets its button; tab button triggers it.
    state.dataSettings.enableBetBetter = true;
    state.sportCat = "basketball";
    getEl("refreshBetBetterText").textContent = "Sync BetBetter";
    const fetchBefore = fetchCalls.length;
    dispatch(getEl("btnRefreshBetBetter"), "click");
    assert.equal(getEl("btnRefreshBetBetter").disabled, true);
    assert.equal(getEl("refreshBetBetterText").textContent, "Syncing...");
    await waitFor(() => !getEl("btnRefreshBetBetter").disabled && getEl("refreshBetBetterText").textContent === "Sync BetBetter", 600);
    assert.equal(getEl("refreshBetBetterText").textContent, "Sync BetBetter");
    assert.ok(fetchCalls.length > fetchBefore, "BetBetter sync must call the feed endpoints");
    assert.ok(state.terminalLogs.some(l => /BetBetter sync:/.test(l.message)));
    dispatch(getEl("btnTabSyncBetBetter"), "click");
    await waitFor(() => getEl("btnRefreshBetBetter").clickCount === 1, 200);
    assert.equal(getEl("btnRefreshBetBetter").clickCount, 1);
    await waitFor(() => !getEl("btnRefreshBetBetter").disabled, 600);
  });

  it("wires each UI module with a narrow dependency object matching its declared keys", () => {
    const root = path.join(__dirname, "..");
    const appUiSrc = fs.readFileSync(path.join(root, "app-ui.js"), "utf8");
    assert.ok(!appUiSrc.includes("uiCtx"), "app-ui.js must not use a shared uiCtx bag");
    assert.ok(!appUiSrc.includes("Object.assign(uiCtx"), "app-ui.js must not mutate a shared context");
    assert.ok(!/function\s+logTerminal\b/.test(appUiSrc), "terminal logging belongs in app-ui-status.js");
    assert.ok(!/function\s+refreshLiveScoresFromEspn\b/.test(appUiSrc), "live refresh belongs in app-ui-live.js");
    assert.ok(!/const\s+state\s*=\s*\{/.test(appUiSrc), "state defaults belong in app-ui-state.js");
    const lineCount = appUiSrc.trim().split("\n").length;
    assert.ok(lineCount < 300, `app-ui.js must stay a slim composition root, got ${lineCount} lines`);

    const factories = {
      createRenderTools: "app-ui-render.js",
      createActionTools: "app-ui-actions.js",
      createRefreshStore: "app-ui-refresh-store.js",
      createScoreboardSyncTools: "app-ui-scoreboard-sync.js",
      createOddsSyncTools: "app-ui-odds-sync.js",
      createSyncFeedsTools: "app-ui-sync-feeds.js",
      createHydrateTools: "app-ui-hydrate.js",
      createAutoRefreshTools: "app-ui-auto-refresh.js",
      createRefreshTools: "app-ui-refresh.js",
      createSettingsTools: "app-ui-settings.js",
      createSyncCenter: "app-ui-sync-center.js",
      createModalTools: "app-ui-modals.js",
      createCoreBindings: "app-ui-events-core.js",
      createControlBindings: "app-ui-events-controls.js",
      createIoBindings: "app-ui-events-io.js",
      createDataBindings: "app-ui-events-data.js",
      createLedgerTools: "app-ui-ledger-tools.js",
      createStatusTools: "app-ui-status.js",
      createLiveTools: "app-ui-live.js"
    };
    const seen = new Set();
    const wireCalls = [...appUiSrc.matchAll(/create\w+\(wire\(\{/g)];
    assert.equal(wireCalls.length, Object.keys(factories).length, "every module factory must receive a frozen narrow dependency object");
    for (const match of appUiSrc.matchAll(/create(\w+)\(wire\(\{([\s\S]*?)\}\)\)/g)) {
      const factory = `create${match[1]}`;
      const file = factories[factory];
      assert.ok(file, `unexpected factory call ${factory}`);
      assert.ok(!seen.has(factory), `${factory} must be wired once`);
      seen.add(factory);
      const wiredEntries = match[2].split(",").map(x => x.trim()).filter(Boolean);
      const wiredKeys = wiredEntries.map(x => x.split(":")[0].trim());
      assert.equal(new Set(wiredKeys).size, wiredKeys.length, `${factory} dependency object must not repeat keys`);
      const src = fs.readFileSync(path.join(root, file), "utf8");
      const moduleLines = src.trim().split("\n").length;
      assert.ok(moduleLines < 300, `${file} must stay a small module, got ${moduleLines} lines`);
      const destructure = src.match(/const \{([\s\S]*?)\} = ctx;/);
      assert.ok(destructure, `${file} must destructure its dependencies from ctx`);
      const declaredKeys = destructure[1].split(",").map(x => x.trim()).filter(Boolean).map(x => x.split(":")[0].trim());
      assert.deepEqual(
        wiredKeys.slice().sort(),
        declaredKeys.slice().sort(),
        `${file} dependency object must contain exactly the keys the module declares`
      );
      const moduleBody = src
        .replace(destructure[0], " ")
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/(^|[^:])\/\/.*$/gm, "$1 ");
      const unusedKeys = declaredKeys.filter(key => !new RegExp(`\\b${key}\\b`).test(moduleBody));
      assert.deepEqual(unusedKeys, [], `${file} declares unused dependencies: ${unusedKeys.join(", ")}`);
    }
    for (const factory of Object.keys(factories)) {
      assert.ok(seen.has(factory), `${factory} must be wired in app-ui.js`);
    }
  });

  it("configures LedgerController with a live host context", async () => {
    let captured = null;
    let initCount = 0;
    const harness = loadAppUi({
      beforeAppUi(sandbox) {
        const real = sandbox.window.LedgerController;
        assert.ok(real, "LedgerController must load before app-ui.js");
        const proxy = Object.create(real);
        proxy.configure = function(cfg) { captured = cfg; return real.configure(cfg); };
        proxy.init = function() { initCount += 1; return real.init(); };
        sandbox.window.LedgerController = proxy;
      }
    });
    await waitReady(harness);
    const state = harness.sandbox.window.__QUANT_STATE__;
    assert.ok(captured, "app-ui must configure LedgerController");
    assert.equal(initCount, 1, "app-ui must call LedgerController.init once");
    for (const key of ["getState", "ratingStore", "isGameConcluded", "impliedProb", "canonicalPlayerKey", "canonicalPropMarketKey", "evaluateAllMatchups", "findPropByIdAnyStore", "saveDataCache", "renderAll", "renderBetLedger", "downloadJsonFile", "logTerminal"]) {
      assert.ok(key in captured, `LedgerController host must receive ${key}`);
    }
    assert.equal(captured.getState(), state);
    assert.equal(typeof captured.canonicalPropMarketKey, "function");
    assert.equal(captured.canonicalPropMarketKey("Points"), harness.sandbox.window.QuantEngine.normalizePlayerStatKey("Points"));
    state.props = [propFixture()];
    assert.equal(captured.findPropByIdAnyStore("prop-1").player, "Jayson Tatum");
  });

  it("wires every Bet Ledger listener: prop log, delete, auto-grade, export, import and clear", async () => {
    const harness = loadAppUi();
    await waitReady(harness);
    const { sandbox, getEl, createdElements, urlBlobs } = harness;
    const state = sandbox.window.__QUANT_STATE__;
    const target = (selector, dataset = {}) => ({
      target: { closest: (sel) => (sel === selector ? { dataset } : null) },
      stopPropagation() {}
    });
    state.terminalLogs = [];
    state.betLedger = [];

    // .btn-log-prop: verified prop with a price logs its explicit Kelly stake.
    state.props = [propFixture({ id: "prop-1", gameId: "g-done", overOdds: -110, underOdds: null })];
    dispatch(getEl("propsTableBody"), "click", target(".btn-log-prop", { logPropId: "prop-1" }));
    assert.equal(state.betLedger.length, 1);
    const loggedProp = state.betLedger[0];
    assert.equal(loggedProp.type, "PROP");
    assert.equal(loggedProp.side, "OVER");
    assert.equal(loggedProp.odds, -110);
    assert.equal(loggedProp.stakeUnits, 2.1);
    assert.equal(loggedProp.status, "OPEN");
    assert.match(loggedProp.selection, /Jayson Tatum OVER 27\.5 Points/);
    assert.match(loggedProp.id, /^led-prop-prop-1-/);
    assert.ok(state.terminalLogs.some(l => /Logged Jayson Tatum OVER 27\.5 Points \(-110\) · 2\.10u/.test(l.message)));

    // Missing price, unknown prop id and non-log clicks must not create entries.
    state.props.push(propFixture({ id: "prop-2", player: "No Price", overOdds: null, underOdds: null }));
    state.terminalLogs = [];
    dispatch(getEl("propsTableBody"), "click", target(".btn-log-prop", { logPropId: "prop-2" }));
    assert.equal(state.betLedger.length, 1);
    assert.ok(state.terminalLogs.some(l => l.level === "warn" && /missing book price/.test(l.message)));
    dispatch(getEl("propsTableBody"), "click", target(".btn-log-prop", { logPropId: "missing-prop" }));
    dispatch(getEl("propsTableBody"), "click", { target: { closest: () => null } });
    assert.equal(state.betLedger.length, 1);

    // .btn-del-ledger removes only the matching id.
    state.betLedger.push({ id: "keep-me", type: "MARKET", selection: "Keep ML" });
    dispatch(getEl("ledgerTableBody"), "click", target(".btn-del-ledger", { delLedgerId: loggedProp.id }));
    assert.deepEqual(state.betLedger.map(b => b.id), ["keep-me"]);
    dispatch(getEl("ledgerTableBody"), "click", { target: { closest: () => null } });
    assert.deepEqual(state.betLedger.map(b => b.id), ["keep-me"]);

    // Auto-grade button grades a completed game, then reports no matches on the second run.
    state.scores = [gameFixture({
      id: "g-done", sport: "basketball", completed: true, status: "Final", statusState: "post",
      homeScore: 110, awayScore: 100, source: "ESPN"
    })];
    state.betLedger = [{
      id: "mkt-open", type: "MARKET", gameId: "g-done", sport: "basketball",
      side: "HOME", odds: -110, stakeUnits: 1, status: "OPEN"
    }];
    state.terminalLogs = [];
    dispatch(getEl("btnAutoGradeLedger"), "click", {});
    assert.equal(state.betLedger[0].status, "WIN");
    assert.equal(state.betLedger[0].pnlUnits, 0.91);
    assert.ok(state.terminalLogs.some(l => /Auto-graded 1 completed picks/.test(l.message)));
    state.terminalLogs = [];
    dispatch(getEl("btnAutoGradeLedger"), "click", {});
    assert.ok(state.terminalLogs.some(l => /No open market picks matched newly completed ESPN games/.test(l.message)));

    // CSV export downloads the current ledger and logs the count.
    state.betLedger = [{
      id: "exp-1", createdAt: "2026-12-01T00:00:00.000Z", type: "MARKET", sport: "basketball",
      league: "NBA", gameId: "g-done", matchup: "LAL @ BOS", selection: "BOS ML",
      side: "HOME", odds: -110, stakeUnits: 1, sportsbook: "ESPN BET", status: "OPEN"
    }];
    createdElements.length = 0;
    urlBlobs.length = 0;
    state.terminalLogs = [];
    dispatch(getEl("btnExportLedgerCsv"), "click", {});
    const csvAnchor = createdElements.at(-1);
    assert.match(csvAnchor.download, /^bet-ledger-\d{4}-\d{2}-\d{2}\.csv$/);
    assert.equal(csvAnchor.clickCount, 1);
    assert.match(urlBlobs[0].type, /^text\/csv/);
    assert.match(urlBlobs[0].textContent, /^id,createdAt,type/);
    assert.ok(urlBlobs[0].textContent.includes("exp-1"));
    assert.ok(state.terminalLogs.some(l => /Exported 1 ledger picks to CSV/.test(l.message)));

    // JSON export downloads the ledger array as pretty JSON.
    createdElements.length = 0;
    urlBlobs.length = 0;
    state.terminalLogs = [];
    dispatch(getEl("btnExportLedgerJson"), "click", {});
    const jsonAnchor = createdElements.at(-1);
    assert.match(jsonAnchor.download, /^bet-ledger-\d{4}-\d{2}-\d{2}\.json$/);
    assert.equal(jsonAnchor.clickCount, 1);
    assert.equal(urlBlobs[0].type, "application/json");
    assert.equal(JSON.parse(urlBlobs[0].textContent)[0].id, "exp-1");
    assert.ok(state.terminalLogs.some(l => /Exported 1 ledger picks to JSON/.test(l.message)));

    // Import button clicks the hidden file input.
    const fileInput = getEl("ledgerFileInput");
    const inputClicksBefore = fileInput.clickCount;
    dispatch(getEl("btnImportLedger"), "click", {});
    assert.equal(fileInput.clickCount, inputClicksBefore + 1);

    // No-file change returns without clearing the input value.
    fileInput.files = [];
    fileInput.value = "keep-value";
    dispatch(fileInput, "change", { target: fileInput });
    await settle(5);
    assert.equal(fileInput.value, "keep-value");
    assert.equal(state.betLedger.length, 1);

    // Invalid JSON logs a warning and resets the input value.
    fileInput.files = [{ name: "bad.json", text: async () => "{not json" }];
    state.terminalLogs = [];
    dispatch(fileInput, "change", { target: fileInput });
    await settle(10);
    assert.ok(state.terminalLogs.some(l => l.level === "warn" && /Ledger import error/.test(l.message)));
    assert.equal(fileInput.value, "");
    assert.equal(state.betLedger.length, 1);

    // Empty JSON is ignored with a warning.
    fileInput.files = [{ name: "empty.json", text: async () => "[]" }];
    state.terminalLogs = [];
    dispatch(fileInput, "change", { target: fileInput });
    await settle(10);
    assert.ok(state.terminalLogs.some(l => l.level === "warn" && /empty\.json: no ledger entries found/.test(l.message)));
    assert.equal(state.betLedger.length, 1);
    assert.equal(fileInput.value, "");

    // CSV import merges a new row by id.
    const csvText = sandbox.window.ImportExportUtils.formatLedgerCsv([{
      id: "csv-1", createdAt: "2026-12-02T00:00:00.000Z", type: "MARKET", sport: "basketball",
      league: "NBA", gameId: "g-done", matchup: "LAL @ BOS", selection: "BOS ML",
      side: "HOME", odds: -110, stakeUnits: 1.5, sportsbook: "ESPN BET", status: "OPEN"
    }]);
    fileInput.files = [{ name: "ledger.csv", text: async () => csvText }];
    state.terminalLogs = [];
    dispatch(fileInput, "change", { target: fileInput });
    await settle(10);
    assert.deepEqual(state.betLedger.map(b => b.id).sort(), ["csv-1", "exp-1"]);
    const csvRow = state.betLedger.find(b => b.id === "csv-1");
    assert.equal(csvRow.odds, -110);
    assert.equal(csvRow.stakeUnits, 1.5);
    assert.ok(state.terminalLogs.some(l => /Imported 1 bet ledger entries from ledger\.csv/.test(l.message)));
    assert.equal(fileInput.value, "");

    // JSON wrapper `{ betLedger: [...] }` merges by id and updates existing rows.
    fileInput.files = [{
      name: "ledger.json",
      text: async () => JSON.stringify({ betLedger: [
        { id: "csv-1", selection: "Updated BOS ML", type: "MARKET", status: "OPEN" },
        { id: "json-2", selection: "NEW ML", type: "MARKET", status: "OPEN" }
      ] })
    }];
    state.terminalLogs = [];
    dispatch(fileInput, "change", { target: fileInput });
    await settle(10);
    assert.deepEqual(state.betLedger.map(b => b.id).sort(), ["csv-1", "exp-1", "json-2"]);
    assert.equal(state.betLedger.find(b => b.id === "csv-1").selection, "Updated BOS ML");
    assert.ok(state.terminalLogs.some(l => /Imported 2 bet ledger entries from ledger\.json/.test(l.message)));

    // JSON array form is also accepted.
    fileInput.files = [{ name: "array.json", text: async () => JSON.stringify([{ id: "json-3", selection: "ARRAY ML" }]) }];
    state.terminalLogs = [];
    dispatch(fileInput, "change", { target: fileInput });
    await settle(10);
    assert.ok(state.betLedger.some(b => b.id === "json-3"));
    assert.ok(state.terminalLogs.some(l => /Imported 1 bet ledger entries from array\.json/.test(l.message)));

    // Clear button empties the ledger and logs it.
    state.terminalLogs = [];
    dispatch(getEl("btnClearLedger"), "click", {});
    assert.equal(state.betLedger.length, 0);
    assert.ok(state.terminalLogs.some(l => /Cleared local bet ledger/.test(l.message)));
  });

  it("shows display lines and a neutral dash when prop modal break-even is unavailable", async () => {
    const harness = loadAppUi();
    const { sandbox, getEl } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;
    state.props = [
      propFixture({ id: "prop-ms", market: "Points Milestones", line: 17.5, lineDisplay: "18+", overOdds: -113, underOdds: null, allowedWagerTypes: "over", breakEvenProb: 0.5305, sideLean: "OVER" }),
      propFixture({ id: "prop-noprice", market: "Points", line: 24.5, lineDisplay: null, overOdds: null, underOdds: null, breakEvenProb: null, chosenProb: null, propKelly: 0 })
    ];
    dispatch(getEl("propsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-prop-info" ? { dataset: { infoPropId: "prop-ms" } } : null) },
      stopPropagation() {}
    });
    assert.match(getEl("propModalTitle").textContent, /18\+/);
    assert.ok(getEl("propModalBody").innerHTML.includes("58.0% vs 53.0%"), getEl("propModalBody").innerHTML.slice(0, 600));
    assert.ok(getEl("propModalBody").innerHTML.includes("(vs 18+)"));
    dispatch(getEl("btnClosePropModal"), "click");
    dispatch(getEl("propsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-prop-info" ? { dataset: { infoPropId: "prop-noprice" } } : null) },
      stopPropagation() {}
    });
    const body = getEl("propModalBody").innerHTML;
    assert.ok(body.includes("— vs —"), "Missing model probability and break-even must display dashes");
    assert.ok(!body.includes("vs 0.0%"), "Missing break-even must not display 0.0%");
  });

  it("shows the posterior over value and CI text in the prop modal", async () => {
    const harness = loadAppUi();
    const { sandbox, getEl } = harness;
    await waitReady(harness);
    const state = sandbox.window.__QUANT_STATE__;
    state.props = [propFixture({ id: "prop-posterior", posteriorOverProb: 0.6, posteriorCi: [26, 31] })];
    dispatch(getEl("propsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-prop-info" ? { dataset: { infoPropId: "prop-posterior" } } : null) },
      stopPropagation() {}
    });
    const body = getEl("propModalBody").innerHTML;
    const cell = body.match(/<div class="rounded-lg bg-slate-800\/60 p-2\.5"><div class="text-\[10px\] text-slate-400">Posterior Over %<\/div><div[^>]*>([\s\S]*?)<\/div><\/div>/);
    assert.ok(cell, `prop modal must render the Posterior Over cell, got: ${body}`);
    const cellText = cell[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
    assert.match(cellText, /60\.0%/, `Posterior Over cell must show 60.0%, got: ${cellText}`);
    assert.ok(cellText.includes("[26–31]"), `Posterior Over cell must show the CI text [26–31], got: ${cellText}`);
    assert.ok(!/Posterior Over %/.test(cellText), "value assertion must stay inside the Posterior Over cell");
  });
});
