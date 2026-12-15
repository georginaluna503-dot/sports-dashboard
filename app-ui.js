/* ═══════════════════════════════════════════════════════════════════════
 * app-ui.js — Dashboard Composition Root
 *
 * Developer Notes:
 * - Wires state, helpers, domain modules and engine hosts with narrow
 *   per-module dependency objects. No shared mutable context bag exists.
 * - State defaults and pure helpers live in app-ui-state.js.
 * - Terminal and sync status UI live in app-ui-status.js.
 * - Live scoreboard refresh and countdown state live in app-ui-live.js.
 * - LedgerController host configuration lives in app-ui-ledger-tools.js.
 * - Feature logic lives in app-ui-render.js, app-ui-refresh.js,
 *   app-ui-actions.js, app-ui-settings.js, app-ui-modals.js,
 *   app-ui-events-core.js, and app-ui-events-data.js.
 * - Invariants: Never wipe cached ESPN props when liveProps.length === 0;
 *   preserve null EV/edge/odds (render as "—", never "+0.0%").
 * ═══════════════════════════════════════════════════════════════════════ */
(() => {
  "use strict";

  const wire = (deps) => Object.freeze(deps);

  const stateTools = window.AppUiState.createStateTools();
  const {
    state, CACHE_KEY, SHORT_CACHE_TTL_MS, SPORT_CONFIG, ALL_ESPN_LEAGUES, KNOWN_ESPN_ATHLETE_IDS,
    BETBETTER_BASE, BETBETTER_LEAGUES, BETBETTER_SPORTS, ESPN_SCOREBOARD_LIMIT,
    escapeHtml, getSportEmoji, fmtOdds, fmtSpread, parseOddsSortable, cmpNullableOdds, cmpNullableNum,
    parseSafeDate, getGameTimeMs, fmtGameDateTime, debounce, yyyymmddOffset
  } = stateTools;

  const statusTools = window.AppUiStatus.createStatusTools(wire({
    state, ALL_ESPN_LEAGUES, escapeHtml
  }));
  const {
    logTerminal, setTerminalProgress, renderTerminal, renderProviderSyncBadge, setSyncStatus
  } = statusTools;

  const QE = window.QuantEngine;
  const EHO = window.EspnHistoricalOdds;
  const CAL = window.Calibration;
  const AR = window.AppRenderers;
  const DF = window.DataFeeds;

  const {
    ratingStore, clamp, canonicalTeamKey, canonicalPlayerKey, normalizePlayerStatKey,
    buildScoreLookupIndex, impliedProb, noVigTwoWay, buildTeamAndPropFeatureStore,
    evaluateAllProps, evaluateAllMatchups, isGameConcluded, isPropGameConcluded,
    rebuildSpforgeAgg, runEspnCalibration, seedRatingsFromGames
  } = QE;

  const {
    fetchJsonWithTimeout, mapWithConcurrency, fetchEspnProviders, fetchEspnEventOdds, fetchEspnPropBets,
    fetchEspnFutures, parseEspnScoreboard, parseEspnBoxScoreJson, parseEspnTeamBoxStatsJson,
    rebuildTeamInjuriesFromStore, parseEspnSummaryInjuriesAndLineups, parseEspnLeagueInjuriesJson,
    refreshEspnSinglePlayer, refreshAllTrackedPlayers, runEspnWalkForwardBacktest,
    fetchEspnHistoricalBacktest, parseEspnGolfTournaments, fetchEspnStandings,
    fetchEspnScoreboardWithFallback, fetchEspnGameSummaryWithFallback, fetchEspnCoreCalendar,
    fetchEspnTeamHistory, fetchEspnLeagueStatistics, fetchEspnNowNews
  } = EHO;

  const {
    fetchBetBetterFeeds, fetchPrizePicksLiveViaProxy, parsePrizePicksProjectionsAsync,
    extractBetBetterArray, parseBetBetterProps, recordClientOddsSnapshots,
    dedupeGamesList, dedupePropsList, dedupeProvidersList, dedupeFuturesList,
    sanitizeCachedGame, sanitizeCachedProp, hydrateSettingsFromCache,
    saveDataCache, loadDataCache, clearDataCache, idbReadPayload, updateCacheUi, getClientClvSummary
  } = DF;

  const {
    isGameLive, isGamePlayingSoon, renderMarketsTable, renderPropMarketPills, renderPropsTable,
    renderBetLedger, renderLiveScoresTab, renderCalendarTab, renderRecapAndStandingsTab,
    renderGolfTab, renderFuturesTab, renderBetBetterPage, renderDataSourcesTab,
    renderBacktestPanel, renderLab, renderCharts
  } = AR;

  const oddsModal = document.getElementById("oddsModal");
  const propModal = document.getElementById("propModal");
  const ppModal = document.getElementById("ppModal");

  /* ───────────────────────────────────────────────────────────────
   * 1. RENDER, ACTION, SETTINGS & MODAL TOOLS
   * ─────────────────────────────────────────────────────────────── */
  const renderTools = window.AppUiRender.createRenderTools(wire({
    ALL_ESPN_LEAGUES, CAL, SPORT_CONFIG, buildScoreLookupIndex, cmpNullableNum, cmpNullableOdds,
    escapeHtml, evaluateAllMatchups, getGameTimeMs, getSportEmoji, isGameLive, isGamePlayingSoon,
    isPropGameConcluded, ratingStore, renderBetBetterPage, renderBetLedger, renderCalendarTab,
    renderCharts, renderDataSourcesTab, renderFuturesTab, renderGolfTab, renderLab,
    renderLiveScoresTab, renderMarketsTable, renderPropMarketPills, renderPropsTable,
    renderProviderSyncBadge, renderRecapAndStandingsTab, state, updateCacheUi
  }));
  const { applyDashboardLanguage, renderCalibrationKpis, renderAll } = renderTools;

  const { downloadJsonFile, mergeImportedGamesIntoScores, applyTheme, applyMobileViewState } =
    window.AppUiActions.createActionTools(wire({ applyDashboardLanguage, state }));

  const { findPropByIdAnyStore, syncDataSettingsForm } =
    window.AppUiSettings.createSettingsTools(wire({ state }));

  const modalTools = window.AppUiModals.createModalTools(wire({
    applyDashboardLanguage, buildTeamAndPropFeatureStore, cmpNullableNum, cmpNullableOdds,
    dedupePropsList, escapeHtml, evaluateAllMatchups, evaluateAllProps, findPropByIdAnyStore,
    fmtGameDateTime, fmtOdds, fmtSpread, oddsModal, ppModal, propModal, logTerminal, noVigTwoWay,
    parsePrizePicksProjectionsAsync, refreshAllTrackedPlayers, renderAll, saveDataCache, state
  }));
  const {
    openOddsModalForGameId, openPropModalById, ingestPrizePicksRaw,
    getActiveOddsModalGameId, setActiveOddsModalGameId
  } = modalTools;

  const ledgerTools = window.AppUiLedgerTools.createLedgerTools(wire({
    getState: () => state, ratingStore, isGameConcluded, impliedProb, canonicalPlayerKey,
    normalizePlayerStatKey, evaluateAllMatchups, findPropByIdAnyStore, saveDataCache, renderAll,
    renderBetLedger, downloadJsonFile, logTerminal
  }));
  const { autoGradeBetLedger } = ledgerTools;

  const refreshTools = window.AppUiRefresh.createRefreshTools(wire({
    ALL_ESPN_LEAGUES, ESPN_SCOREBOARD_LIMIT, SPORT_CONFIG, autoGradeBetLedger,
    buildTeamAndPropFeatureStore, canonicalTeamKey, dedupeFuturesList, dedupeGamesList, dedupePropsList,
    dedupeProvidersList, evaluateAllProps, fetchBetBetterFeeds, fetchEspnCoreCalendar, fetchEspnEventOdds,
    fetchEspnFutures, fetchEspnGameSummaryWithFallback, fetchEspnLeagueStatistics, fetchEspnNowNews,
    fetchEspnPropBets, fetchEspnProviders, fetchEspnScoreboardWithFallback, fetchEspnStandings,
    fetchEspnTeamHistory, fetchJsonWithTimeout, fetchPrizePicksLiveViaProxy, getClientClvSummary,
    hydrateSettingsFromCache, idbReadPayload, isGameConcluded, isGameLive, loadDataCache, logTerminal,
    mapWithConcurrency, parseEspnBoxScoreJson, parseEspnGolfTournaments, parseEspnLeagueInjuriesJson,
    parseEspnScoreboard, parseEspnSummaryInjuriesAndLineups, parseEspnTeamBoxStatsJson, ratingStore,
    rebuildSpforgeAgg, rebuildTeamInjuriesFromStore, recordClientOddsSnapshots, refreshAllTrackedPlayers,
    renderAll, renderProviderSyncBadge, runEspnCalibration, sanitizeCachedGame, sanitizeCachedProp,
    saveDataCache, seedRatingsFromGames, setSyncStatus, setTerminalProgress, state, yyyymmddOffset
  }));
  const { refreshFromEspn, refreshOddsOnly, initDashboardData, getIsRefreshing, scheduleAutoRefresh } = refreshTools;

  const liveTools = window.AppUiLive.createLiveTools(wire({
    ALL_ESPN_LEAGUES, ESPN_SCOREBOARD_LIMIT, autoGradeBetLedger, fetchJsonWithTimeout,
    getActiveOddsModalGameId, getIsRefreshing, isGameLive, logTerminal, mapWithConcurrency,
    openOddsModalForGameId, parseEspnScoreboard, recordClientOddsSnapshots, renderLiveScoresTab, state
  }));
  const {
    refreshLiveScoresFromEspn, getLiveCountdownSec, setLiveCountdownSec,
    resetLiveCountdown, getLiveRefreshIntervalSec
  } = liveTools;

  /* ───────────────────────────────────────────────────────────────
   * 2. ENGINE HOSTS
   * ─────────────────────────────────────────────────────────────── */
  QE.configure({
    getState: () => state,
    log: (tag, msg, level) => logTerminal(tag, msg, level),
    fmtGameDateTime,
    dedupeGamesList
  });

  EHO.configure({
    getState: () => state,
    SPORT_CONFIG,
    ALL_ESPN_LEAGUES,
    KNOWN_ESPN_ATHLETE_IDS,
    SPORT_PYTH_EXP: { baseball: 1.83, hockey: 2.05, basketball: 13.91, football: 2.37, soccer: 1.35, tennis: 2.0, mma: 2.0, boxing: 2.0, golf: 2.0, racing: 2.0, esports: 2.0, other: 2.0 },
    log: (tag, msg, level) => logTerminal(tag, msg, level),
    setProgress: setTerminalProgress,
    renderProviderSyncBadge,
    saveDataCache,
    renderAll,
    dedupeGamesList,
    yyyymmddOffset,
    parseOddsSortable
  });

  DF.configure({
    getState: () => state,
    CACHE_KEY,
    SPORT_CONFIG,
    BETBETTER_BASE,
    BETBETTER_LEAGUES,
    BETBETTER_SPORTS,
    SHORT_CACHE_TTL_MS,
    getQE: () => QE,
    getEHO: () => EHO,
    log: (tag, msg, level) => logTerminal(tag, msg, level),
    renderProviderSyncBadge,
    renderAll,
    setSyncStatus,
    syncDataSettingsForm,
    initDashboardData,
    resetUiState: () => { resetLiveCountdown(); setActiveOddsModalGameId(null); }
  });

  AR.configure({
    getState: () => state,
    getQE: () => QE,
    getEHO: () => EHO,
    getSportConfig: () => SPORT_CONFIG,
    getAllEspnLeagues: () => ALL_ESPN_LEAGUES,
    escapeHtml,
    fmtGameDateTime,
    fmtOdds,
    fmtSpread,
    getGameTimeMs,
    getSportEmoji,
    logTerminal,
    openOddsModalForGameId,
    parseSafeDate,
    cmpNullableNum,
    cmpNullableOdds,
    renderAll
  });

  /* ───────────────────────────────────────────────────────────────
   * 3. EVENT BINDINGS
   * ─────────────────────────────────────────────────────────────── */
  const eventsCore = window.AppUiEventsCore.createCoreBindings(wire({
    BETBETTER_LEAGUES, applyDashboardLanguage, applyMobileViewState, applyTheme,
    buildTeamAndPropFeatureStore, clearDataCache, debounce, dedupePropsList, downloadJsonFile,
    evaluateAllProps, extractBetBetterArray, fetchBetBetterFeeds, fetchEspnHistoricalBacktest,
    getLiveCountdownSec, getLiveRefreshIntervalSec, logTerminal, mergeImportedGamesIntoScores,
    openOddsModalForGameId, openPropModalById, parseBetBetterProps, refreshAllTrackedPlayers,
    refreshFromEspn, refreshLiveScoresFromEspn, refreshOddsOnly, renderAll, renderBacktestPanel,
    renderCalendarTab, renderDataSourcesTab, renderFuturesTab, renderGolfTab, renderLiveScoresTab,
    renderProviderSyncBadge, renderRecapAndStandingsTab, renderTerminal, runEspnCalibration,
    runEspnWalkForwardBacktest, saveDataCache, scheduleAutoRefresh, setLiveCountdownSec, state,
    syncDataSettingsForm
  }));
  eventsCore.bindEvents();

  ledgerTools.init();

  const eventsData = window.AppUiEventsData.createDataBindings(wire({
    applyDashboardLanguage, clamp, evaluateAllProps, findPropByIdAnyStore, getActiveOddsModalGameId,
    ingestPrizePicksRaw, logTerminal, oddsModal, openOddsModalForGameId, openPropModalById, ppModal,
    propModal, ratingStore, refreshAllTrackedPlayers, refreshEspnSinglePlayer, renderAll, renderPropsTable,
    runEspnCalibration, saveDataCache, scheduleAutoRefresh, setActiveOddsModalGameId, state,
    syncDataSettingsForm
  }));
  eventsData.bindEvents();

  if (typeof window !== "undefined") {
    window.__QUANT_STATE__ = state;
    window.renderAll = renderAll;
    window.AppUI = window.AppUI || {};
    window.AppUI.renderKpi = renderCalibrationKpis;
  }
  initDashboardData(false);
})();
