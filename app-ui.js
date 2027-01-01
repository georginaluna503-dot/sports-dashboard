// @ts-check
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
 *   app-ui-actions.js, app-ui-settings.js, app-ui-modals.js, the split
 *   app-ui-events-* listener modules, and app-ui-events-data.js.
 * - Refresh is split into scoreboard sync, odds sync, supplemental feeds,
 *   cache hydration, auto-refresh owner and refresh orchestrator modules.
 * - Invariants: Never wipe cached ESPN props when liveProps.length === 0;
 *   preserve null EV/edge/odds (render as "—", never "+0.0%").
 * ═══════════════════════════════════════════════════════════════════════ */
(() => {
  "use strict";

  const wire = (deps) => Object.freeze(deps);

  const stateTools = window.AppUiState.createStateTools();
  try { if (typeof localStorage !== "undefined" && localStorage.getItem("sbr_auto_enable_v2012") !== "1") { stateTools.state.dataSettings.enableSbr = true; const cb = typeof document !== "undefined" ? document.getElementById("dsEnableSbr") : null; if (cb) cb.checked = true; localStorage.setItem("sbr_auto_enable_v2012", "1"); } } catch (_) {}
  const {
    state, CACHE_KEY, SHORT_CACHE_TTL_MS, SPORT_CONFIG, ALL_ESPN_LEAGUES, KNOWN_ESPN_ATHLETE_IDS,
    BETBETTER_BASE, BETBETTER_LEAGUES, BETBETTER_SPORTS, ESPN_SCOREBOARD_LIMIT,
    escapeHtml, getSportEmoji, fmtOdds, fmtSpread, parseOddsSortable, cmpNullableOdds, cmpNullableNum,
    parseSafeDate, getGameTimeMs, fmtGameDateTime, debounce, yyyymmddOffset
  } = stateTools;
  const statusTools = window.AppUiStatus.createStatusTools(wire({
    state, ALL_ESPN_LEAGUES, escapeHtml
  }));
  const { logTerminal, setTerminalProgress, renderTerminal, renderProviderSyncBadge, setSyncStatus, setSyncPhase, setPropsSyncBadge, clearTerminalLogs } = statusTools;

  const QE = window.QuantEngine;
  const EHO = window.EspnHistoricalOdds;
  const CAL = window.Calibration;
  const AR = window.AppRenderers;
  const DF = window.DataFeeds;

  const {
    ratingStore, clamp, canonicalTeamKey, canonicalPlayerKey, normalizePlayerStatKey,
    buildScoreLookupIndex, impliedProb, noVigTwoWay, buildTeamAndPropFeatureStore,
    evaluateAllProps, evaluateAllPropsAsync, evaluateAllMatchups, evaluateAllMatchupsProgressive,
    evaluateAllMatchupsAsync, isGameConcluded, isPropGameConcluded,
    rebuildSpforgeAgg, runEspnCalibration, seedRatingsFromGames, getEngineVersion,
    stripEspnLeaderSamplesFromPlayerStats
  } = QE;

  const {
    fetchJsonWithTimeout, mapWithConcurrency, fetchEspnProviders, fetchEspnEventOdds, fetchEspnPropBets,
    fetchEspnFutures, parseEspnScoreboard, parseEspnBoxScoreJson, parseEspnTeamBoxStatsJson,
    rebuildTeamInjuriesFromStore, parseEspnSummaryInjuriesAndLineups, parseEspnLeagueInjuriesJson,
    refreshEspnSinglePlayer, refreshAllTrackedPlayers, runEspnWalkForwardBacktest,
    fetchEspnHistoricalBacktest, parseEspnGolfTournaments, fetchEspnStandings,
    fetchEspnScoreboardWithFallback, fetchEspnGameSummaryWithFallback, fetchEspnCoreCalendar,
    fetchEspnTeamHistory, fetchEspnLeagueStatistics, fetchEspnNowNews, aggregateMultiBookProviders
  } = EHO;

  const {
    fetchBetBetterFeeds, fetchPrizePicksLiveViaProxy, parsePrizePicksProjectionsAsync,
    extractBetBetterArray, parseBetBetterProps, recordClientOddsSnapshots,
    dedupeGamesList, dedupePropsList, dedupeProvidersList, dedupeFuturesList,
    sanitizeCachedGame, sanitizeCachedProp, sanitizeCachedBetBetterPrediction, hydrateSettingsFromCache,
    hydrateDataSettingsFromStorage, persistDataSettings, queueSecretPersistence, hydrateSecureSecrets, saveDataCache, flushDataCache, loadDataCache, clearDataCache, idbReadPayload, idbWritePayload, updateCacheUi, getClientClvSummary, recordSummaryMetrics, loadDurableLedger,
    getSummaryMetrics, hydrateSummaryMetrics
  } = DF;

  const refreshStore = window.AppUiRefreshStore.createRefreshStore(wire({ state, dedupeProvidersList, dedupeFuturesList }));
  const {
    scores: scoresStore, props: propsStore, providers: providersStore, feeds: feedsStore,
    cache: cacheStore, autoRefresh: autoRefreshStore, settings: settingsStore
  } = refreshStore;

  const {
    isGameLive, isGamePlayingSoon, renderMarketsTable, renderPropMarketPills, renderPropsTable,
    renderBetLedger, renderLiveScoresTab, renderCalendarTab, renderRecapAndStandingsTab,
    renderGolfTab, renderFuturesTab, renderBetBetterPage, renderDataSourcesTab,
    renderBacktestPanel, renderResearchAuditPanel, renderLab, renderCharts
  } = AR;

  const oddsModal = document.getElementById("oddsModal");
  const propModal = document.getElementById("propModal"), ppModal = document.getElementById("ppModal");

  /* ── 1. RENDER, ACTION, SETTINGS & MODAL TOOLS ── */
  const renderTools = window.AppUiRender.createRenderTools(wire({
    ALL_ESPN_LEAGUES, CAL, SPORT_CONFIG, buildScoreLookupIndex, cmpNullableNum, cmpNullableOdds,
    escapeHtml, evaluateAllMatchups, evaluateAllMatchupsProgressive, getGameTimeMs, isGameLive, isGamePlayingSoon,
    isPropGameConcluded, ratingStore, renderBetBetterPage, renderBetLedger, renderCalendarTab,
    renderCharts, renderDataSourcesTab, renderFuturesTab, renderGolfTab, renderLab,
    renderLiveScoresTab, renderMarketsTable, renderPropMarketPills, renderPropsTable,
    renderProviderSyncBadge, renderRecapAndStandingsTab, state, updateCacheUi
  }));
  const { applyDashboardLanguage, renderCalibrationKpis, renderAll, renderAllBatched, commitFinalKpiSnapshot } = renderTools;

  const { downloadJsonFile, mergeImportedGamesIntoScores, applyTheme, applyMobileViewState } =
    window.AppUiActions.createActionTools(wire({ applyDashboardLanguage, scoresStore, state }));

  const { findPropByIdAnyStore, syncDataSettingsForm } =
    window.AppUiSettings.createSettingsTools(wire({ state }));
  const syncCenter = window.AppUiSyncCenter.createSyncCenter(wire({
    state, sbrOdds: window.SbrOdds, aggregateMultiBookProviders, isGameConcluded,
    runWithRequestSlot: EHO.runWithRequestSlot, renderAll, renderDataSourcesTab,
    renderProviderSyncBadge, logTerminal, queueSecretPersistence
  }));

  const modalTools = window.AppUiModals.createModalTools(wire({
    applyDashboardLanguage, buildTeamAndPropFeatureStore, cmpNullableNum, cmpNullableOdds,
    dedupePropsList, escapeHtml, evaluateAllMatchups, evaluateAllProps, findPropByIdAnyStore,
    fmtGameDateTime, fmtOdds, fmtSpread, oddsModal, ppModal, propModal, logTerminal, noVigTwoWay,
    parsePrizePicksProjectionsAsync, propsStore, refreshAllTrackedPlayers, renderAll, saveDataCache, state
  }));
  const {
    openOddsModalForGameId, openPropModalById, ingestPrizePicksRaw,
    getActiveOddsModalGameId, setActiveOddsModalGameId
  } = modalTools;

  const ledgerTools = window.AppUiLedgerTools.createLedgerTools(wire({
    getState: () => state, ratingStore, isGameConcluded, impliedProb, canonicalPlayerKey,
    normalizePlayerStatKey, evaluateAllMatchups, findPropByIdAnyStore, saveDataCache, renderAll,
    renderBetLedger, downloadJsonFile, logTerminal, getEngineVersion
  }));
  const { autoGradeBetLedger, recoverLedgerWal } = ledgerTools;

  const scoreboardSyncTools = window.AppUiScoreboardSync.createScoreboardSyncTools(wire({
    ALL_ESPN_LEAGUES, ESPN_SCOREBOARD_LIMIT, dedupeGamesList, fetchEspnCoreCalendar,
    fetchEspnScoreboardWithFallback, fetchJsonWithTimeout, isGameConcluded, logTerminal,
    mapWithConcurrency, parseEspnGolfTournaments, parseEspnScoreboard, providersStore,
    recordClientOddsSnapshots, renderProviderSyncBadge, scoresStore, seedRatingsFromGames,
    setSyncStatus, setTerminalProgress, settingsStore, yyyymmddOffset
  }));

  const oddsSyncTools = window.AppUiOddsSync.createOddsSyncTools(wire({
    SPORT_CONFIG, fetchEspnEventOdds, fetchEspnGameSummaryWithFallback, fetchEspnPropBets,
    fetchJsonWithTimeout, isGameConcluded, isGameLive, logTerminal, mapWithConcurrency,
    parseEspnBoxScoreJson, parseEspnSummaryInjuriesAndLineups, parseEspnTeamBoxStatsJson, settingsStore,
    aggregateMultiBookProviders, recordSummaryMetrics, sbrOdds: window.SbrOdds, sharpFeed: window.SharpFeed, sportsDataverse: window.SportsDataverse, evaluateAllMatchups, quantWorker: { sharpClv: (payload) => window.QuantWorker ? window.QuantWorker.sharpClv(payload) : Promise.reject(new Error("QuantWorker unavailable")) }, onSharpClvSample: (s) => { state.sharpClvSample = s; }, onDataverseClvSample: (s) => { state.dataverseClvSample = s; },
    providersStore, renderProviderSyncBadge, runWithRequestSlot: EHO.runWithRequestSlot, cacheStore, oddsArchive: window.OddsArchive, getState: () => state
  }));

  const feedsSyncTools = window.AppUiSyncFeeds.createSyncFeedsTools(wire({
    SPORT_CONFIG, canonicalTeamKey, dedupeFuturesList, dedupePropsList, dedupeProvidersList, fetchBetBetterFeeds, fetchEspnFutures,
    fetchEspnGameSummaryWithFallback, fetchEspnLeagueStatistics, fetchEspnNowNews, fetchEspnProviders,
    fetchEspnStandings, fetchEspnTeamHistory, fetchJsonWithTimeout, fetchPrizePicksLiveViaProxy,
    feedsStore, logTerminal, mapWithConcurrency, parseEspnBoxScoreJson, parseEspnLeagueInjuriesJson,
    parseEspnTeamBoxStatsJson, propsStore, providersStore, renderAll, saveDataCache, scoresStore, settingsStore, recordSummaryMetrics
  }));

  const hydrateTools = window.AppUiHydrate.createHydrateTools(wire({
    buildTeamAndPropFeatureStore, canonicalTeamKey, dedupeGamesList, dedupePropsList, loadDurableLedger,
    cacheStore, feedsStore, hydrateDataSettingsFromStorage, hydrateSecureSecrets, hydrateSettingsFromCache, hydrateSummaryMetrics, persistDataSettings, idbReadPayload, idbWritePayload, loadDataCache, logTerminal,
    propsStore, providersStore, ratingStore, rebuildSpforgeAgg, rebuildTeamInjuriesFromStore, recoverLedgerWal,
    stripEspnLeaderSamplesFromPlayerStats,
    renderAll, runEspnCalibration, sanitizeCachedGame, sanitizeCachedProp, sanitizeCachedBetBetterPrediction, scoresStore, seedRatingsFromGames, state
  }));

  const waitForKpiStable = async (ms = 30000) => { try { if (QE && typeof QE.whenMatchupsEvalIdle === "function") await Promise.race([QE.whenMatchupsEvalIdle(), new Promise(r => setTimeout(r, ms))]); } catch (_) {} };
  const refreshTools = window.AppUiRefresh.createRefreshTools(wire({
    autoGradeBetLedger, buildTeamAndPropFeatureStore, commitFinalKpiSnapshot, dedupeFuturesList, dedupePropsList,
    cacheStore, dedupeProvidersList, evaluateAllProps, evaluateAllPropsAsync, feedsSyncTools, flushDataCache, getClientClvSummary, getRequestLimiterStats: EHO.getRequestLimiterStats, hydrateSummaryMetrics, hydrateTools, logTerminal,
    oddsSyncTools, propsStore, providersStore, recordClientOddsSnapshots, refreshAllTrackedPlayers,
    renderAll, renderAllBatched, commitSnapshot: () => { try { renderAll(); } catch (_) {} }, waitForKpiStable, renderProviderSyncBadge, resetRequestLimiterStats: EHO.resetRequestLimiterStats, runEspnCalibration, saveDataCache, scoreboardSyncTools, setPropsSyncBadge,
    scoresStore, seedRatingsFromGames, setSyncStatus, setSyncPhase, setTerminalProgress, settingsStore, state
  }));
  const { refreshFromEspn, refreshOddsOnly, initDashboardData, getIsRefreshing } = refreshTools;

  const autoRefreshTools = window.AppUiAutoRefresh.createAutoRefreshTools(wire({ autoRefreshStore, refreshFromEspn }));
  const { scheduleAutoRefresh, toggleAutoRefresh } = autoRefreshTools;

  const liveTools = window.AppUiLive.createLiveTools(wire({
    ALL_ESPN_LEAGUES, ESPN_SCOREBOARD_LIMIT, autoGradeBetLedger, fetchEspnScoreboardWithFallback, fetchJsonWithTimeout,
    getActiveOddsModalGameId, getIsRefreshing, isGameLive, logTerminal, mapWithConcurrency,
    openOddsModalForGameId, parseEspnScoreboard, recordClientOddsSnapshots, renderLiveScoresTab,
    saveDataCache, scoresStore, state, evaluateAllMatchups: (list) => QE.evaluateAllMatchups(list),
    evaluateAllMatchupsAsync
  }));
  const {
    refreshLiveScoresFromEspn, getLiveCountdownSec, setLiveCountdownSec,
    resetLiveCountdown, getLiveRefreshIntervalSec
  } = liveTools;

  /* ── 2. ENGINE HOSTS ── */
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
  window.OddsArchive.configure({ getState: () => state, ALL_ESPN_LEAGUES, SPORT_CONFIG, ESPN_SCOREBOARD_LIMIT, yyyymmddOffset, fetchJsonWithTimeout, mapWithConcurrency, parseEspnScoreboard, fetchEspnEventOdds, aggregateMultiBookProviders, isGameConcluded, setProgress: setTerminalProgress, log: logTerminal, ingestArchiveGames: (games) => { state.scores = dedupeGamesList([...(state.scores || []), ...games]); recordClientOddsSnapshots(games, Date.now(), { skipArchive: true }); saveDataCache(); },
    onSeedImported: () => { try { const cal = runEspnCalibration({ log: false }); if (cal) { saveDataCache(); try { renderCalibrationKpis(cal); } catch (_) {} try { renderLab(); } catch (_) {} } } catch (_) {} } });
  window.OddsArchive.scheduleSeedImport?.(`./espn-archive-seed.js?v=${window.__APP_BUILD__ || "1.26.0"}`);
  DF.configure({
    getState: () => state, oddsArchive: window.OddsArchive,
    CACHE_KEY,
    SPORT_CONFIG,
    BETBETTER_BASE,
    BETBETTER_LEAGUES,
    BETBETTER_SPORTS,
    SHORT_CACHE_TTL_MS,
    getQE: () => QE,
    getEHO: () => EHO,
    refreshStores: { scores: scoresStore, props: propsStore, providers: providersStore, feeds: feedsStore, cache: cacheStore },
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

  /* ── 3. EVENT BINDINGS ── */
  const eventsCore = window.AppUiEventsCore.createCoreBindings(wire({
    applyDashboardLanguage, autoRefreshStore, debounce, getLiveCountdownSec, getLiveRefreshIntervalSec,
    openOddsModalForGameId, openPropModalById, refreshLiveScoresFromEspn, renderAll,
    renderBacktestPanel, renderCalendarTab, renderDataSourcesTab, renderFuturesTab, renderGolfTab,
    renderLiveScoresTab, renderRecapAndStandingsTab, setLiveCountdownSec, state
  }));
  eventsCore.bindEvents();

  const eventsControls = window.AppUiEventsControls.createControlBindings(wire({
    applyDashboardLanguage, applyMobileViewState, applyTheme, buildTeamAndPropFeatureStore,
    cacheStore, clearDataCache, clearTerminalLogs, debounce, downloadJsonFile, evaluateAllProps, fetchBetBetterFeeds, fetchEspnHistoricalBacktest,
    logTerminal, oddsArchive: window.OddsArchive, refreshAllTrackedPlayers, refreshFromEspn, refreshOddsOnly, renderAll, renderBacktestPanel,
    renderResearchAuditPanel, renderTerminal, runEspnCalibration, runEspnWalkForwardBacktest, saveDataCache, state,
    sportsDataverse: window.SportsDataverse, toggleAutoRefresh
  }));
  eventsControls.bindEvents();

  const eventsIo = window.AppUiEventsIo.createIoBindings(wire({
    BETBETTER_LEAGUES, cacheStore, dedupePropsList, downloadJsonFile, evaluateAllProps,
    extractBetBetterArray, logTerminal, mergeImportedGamesIntoScores, mergeKnownSettings: window.AppUiActions.mergeKnownSettings, parseBetBetterProps, propsStore,
    refreshAllTrackedPlayers, renderAll, renderProviderSyncBadge, runEspnCalibration,
    runEspnWalkForwardBacktest, saveDataCache, scoresStore, state, syncDataSettingsForm
  }));
  eventsIo.bindEvents();

  ledgerTools.init();

  const eventsData = window.AppUiEventsData.createDataBindings(wire({
    applyDashboardLanguage, autoRefreshStore, clamp, evaluateAllProps, getActiveOddsModalGameId,
    ingestPrizePicksRaw, logTerminal, oddsModal, openOddsModalForGameId, openPropModalById, ppModal,
    propModal, propsStore, ratingStore, refreshAllTrackedPlayers, refreshEspnSinglePlayer, renderAll,
    renderPropsTable, runEspnCalibration, queueSecretPersistence, saveDataCache, scheduleAutoRefresh,
    setActiveOddsModalGameId, state, syncDataSettingsForm
  }));
  eventsData.bindEvents();
  syncCenter.bindSyncCenter();

  if (typeof window !== "undefined") {
    window.__QUANT_STATE__ = state;
    window.renderAll = renderAll;
    window.AppUI = window.AppUI || {};
    window.AppUI.renderKpi = renderCalibrationKpis; window.AppUI.openOddsModal = openOddsModalForGameId; window.AppUI.openPropModal = openPropModalById; window.AppUI.renderAll = renderAll; window.AppUI.ensurePropsLoaded = refreshTools.ensurePropsLoaded; window.AppUI.ensurePropsEvaluated = refreshTools.ensurePropsEvaluated; window.AppUI.ensurePropsHydrated = refreshTools.ensurePropsHydrated; window.AppUI.ensureOddsLoaded = refreshTools.ensureOddsLoaded;
  }
  window.AppUiResearch?.init({ renderAll, logTerminal, downloadJsonFile, saveDataCache });
  window.AppUiIntel?.init({ renderAll, SPORT_CONFIG, ALL_ESPN_LEAGUES, saveDataCache });
  window.QuantWorkerClient?.init({ getQE: () => QE, getEHO: () => EHO }); window.QuantWorker?.request?.("ping").catch(() => {});
  initDashboardData(false).catch(() => {});
})();
