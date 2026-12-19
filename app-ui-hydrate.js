/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-hydrate.js — Cache Hydration & Dashboard Startup (UMD)
 *
 * Developer Notes:
 * - Hydrates refresh data and ratings from IndexedDB or local cache.
 * - Calls the supplied refresh function after first paint or when empty.
 * - Reads and writes refresh data only through the refresh store.
 * ═══════════════════════════════════════════════════════════════════════ */
// @ts-check
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiHydrate = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  async function prewarmDixonColesModelsForScores(scores = []) {
    const qe = (typeof window !== "undefined" && window.QuantEngine) || (typeof globalThis !== "undefined" && globalThis.QuantEngine) || null;
    if (!qe || typeof qe.refreshDixonColesModelsAsync !== "function") return null;
    try { return await qe.refreshDixonColesModelsAsync(["soccer", "hockey"], Array.isArray(scores) ? scores : []); } catch (_) { return null; }
  }

  function createHydrateTools(ctx) {
    const {
      buildTeamAndPropFeatureStore,
      canonicalTeamKey,
      dedupeGamesList,
      dedupePropsList,
      evaluateAllProps,
      evaluateAllPropsAsync,
      hydrateDataSettingsFromStorage,
      hydrateSettingsFromCache,
      hydrateSummaryMetrics,
      persistDataSettings,
      idbReadPayload,
      loadDataCache,
      logTerminal,
      ratingStore,
      rebuildSpforgeAgg,
      rebuildTeamInjuriesFromStore,
      recoverLedgerWal,
      cacheStore,
      feedsStore,
      propsStore,
      providersStore,
      renderAll,
      runEspnCalibration,
      sanitizeCachedGame,
      sanitizeCachedProp,
      sanitizeCachedBetBetterPrediction,
      scoresStore,
      seedRatingsFromGames,
      state
    } = ctx;
    async function prewarmDixonColesModels() { return prewarmDixonColesModelsForScores(scoresStore.getScores()); }

    async function initDashboardData(forceRefresh = false, refreshFromEspn) {
      if (typeof hydrateDataSettingsFromStorage === "function") hydrateDataSettingsFromStorage();
      let hasCache = false;
      if (!forceRefresh) {
        const idbData = await idbReadPayload();
        if (idbData && typeof idbData === "object") {
          hydrateSettingsFromCache(idbData);
          if (typeof hydrateDataSettingsFromStorage === "function") hydrateDataSettingsFromStorage();
          if (typeof persistDataSettings === "function") persistDataSettings();
        }
        if (idbData && (idbData.scores?.length || idbData.props?.length || idbData.standings?.length || idbData.betBetterRankings?.length || idbData.betBetterProps?.length || idbData.betBetterPredictions?.length)) {
          scoresStore.setScores(Array.isArray(idbData.scores) ? dedupeGamesList(idbData.scores.map(sanitizeCachedGame).filter(Boolean)) : []);
          propsStore.setProps(Array.isArray(idbData.props) ? dedupePropsList(idbData.props.map(sanitizeCachedProp).filter(Boolean)) : []);
          propsStore.setBetBetterProps(Array.isArray(idbData.betBetterProps) ? dedupePropsList(idbData.betBetterProps.map(sanitizeCachedProp).filter(Boolean)) : []);
          if (propsStore.getBetBetterProps().length) propsStore.setProps(dedupePropsList([...propsStore.getProps().filter(p => p.sportsbook !== "BetBetter"), ...propsStore.getBetBetterProps()]));
          if (idbData.pregameSnapshots && typeof idbData.pregameSnapshots === "object") cacheStore.setPregameSnapshots(idbData.pregameSnapshots);
          if (Array.isArray(idbData.betLedger)) cacheStore.setBetLedger(idbData.betLedger);
          if (idbData.backtestResults) cacheStore.setBacktestResults(idbData.backtestResults);
          providersStore.setProviders(Array.isArray(idbData.providers) ? idbData.providers : []);
          providersStore.setFutures(Array.isArray(idbData.futures) ? idbData.futures : []);
          cacheStore.setBetBetterRankings(Array.isArray(idbData.betBetterRankings) ? idbData.betBetterRankings : []);
          cacheStore.setBetBetterPredictions(Array.isArray(idbData.betBetterPredictions) ? (typeof sanitizeCachedBetBetterPrediction === "function" ? idbData.betBetterPredictions.map(sanitizeCachedBetBetterPrediction).filter(Boolean) : idbData.betBetterPredictions) : []);
          scoresStore.setGolfTournaments(Array.isArray(idbData.golfTournaments) ? idbData.golfTournaments : []);
          feedsStore.setStandings(Array.isArray(idbData.standings) ? idbData.standings : []);
          feedsStore.setTeamHistory((idbData.teamHistory && typeof idbData.teamHistory === "object") ? idbData.teamHistory : {});
          feedsStore.setLeagueStats((idbData.leagueStats && typeof idbData.leagueStats === "object") ? idbData.leagueStats : {});
          feedsStore.setNews(Array.isArray(idbData.news) ? idbData.news : []);
          feedsStore.setSlowFeedCache((idbData.slowFeedCache && typeof idbData.slowFeedCache === "object") ? idbData.slowFeedCache : {});
          if (idbData.calibration && typeof idbData.calibration === "object") {
            if (idbData.calibration.probCal) ratingStore.calibration.probCal = idbData.calibration.probCal;
            if (idbData.calibration.bySport) ratingStore.calibration.bySport = idbData.calibration.bySport;
            if (idbData.calibration.sigmaBySport) ratingStore.calibration.sigmaBySport = idbData.calibration.sigmaBySport;
          }
          if (idbData.dcParams && typeof idbData.dcParams === "object") {
            ratingStore.dcParams = {};
            for (const [sp, dc] of Object.entries(idbData.dcParams)) {
              if (!dc) continue;
              ratingStore.dcParams[sp] = {
                mu0: dc.mu0,
                homeAdv: dc.homeAdv,
                rho: dc.rho,
                atkMap: new Map(Array.isArray(dc.atkMap) ? dc.atkMap : []),
                defMap: new Map(Array.isArray(dc.defMap) ? dc.defMap : [])
              };
            }
          }
          for (const r of cacheStore.getBetBetterRankings()) {
            if (r?.sportCat && r?.team && Number.isFinite(r.rating)) {
              ratingStore.betBetterSrs.set(`${r.sportCat}:${String(r.league || "").toUpperCase()}:${canonicalTeamKey(r.team)}`, r);
              if (!ratingStore.betBetterSrs.has(`${r.sportCat}:${canonicalTeamKey(r.team)}`)) ratingStore.betBetterSrs.set(`${r.sportCat}:${canonicalTeamKey(r.team)}`, r);
            }
          }
          if (typeof hydrateSummaryMetrics === "function") await hydrateSummaryMetrics(scoresStore.getScores());
          if (state) state.cachedPropsEvalVersion = idbData.propsEvalVersion || null;
          scoresStore.setLastUpdated(idbData.savedAt || Date.now());
          scoresStore.setDataSource((idbData.dataSource || "IndexedDB").replace(/\s*\(IndexedDB\)$/, "") + " (IndexedDB)");
          if (Array.isArray(idbData.playerStats)) {
            ratingStore.playerStats.clear();
            for (const kv of idbData.playerStats) if (Array.isArray(kv) && kv[0] && kv[1]) ratingStore.playerStats.set(kv[0], kv[1]);
            if (Array.isArray(idbData.injuries)) {
              ratingStore.injuries.clear();
              for (const [k, v] of idbData.injuries) ratingStore.injuries.set(k, v);
              rebuildTeamInjuriesFromStore();
            }
            if (Array.isArray(idbData.lineups)) {
              ratingStore.lineups.clear();
              for (const [k, v] of idbData.lineups) ratingStore.lineups.set(k, v);
            }
            if (Array.isArray(idbData.teamEfficiency)) {
              if (!ratingStore.teamEfficiency) ratingStore.teamEfficiency = new Map();
              ratingStore.teamEfficiency.clear();
              for (const [k, v] of idbData.teamEfficiency) ratingStore.teamEfficiency.set(k, v);
            }
            rebuildSpforgeAgg();
          }
          hasCache = true;
          logTerminal("CACHE", `Hydrated ${scoresStore.getScores().length} games & ${propsStore.getProps().length} props from IndexedDB.`);
        } else {
          hasCache = loadDataCache();
        }
      }
      if (!hasCache) {
        scoresStore.setScores([]);
        propsStore.setProps([]);
        providersStore.setProviders([]);
        providersStore.setFutures([]);
        scoresStore.setDataSource("Connecting to ESPN API...");
        scoresStore.setLastUpdated(Date.now());
        renderAll();
        await refreshFromEspn();
        if (typeof recoverLedgerWal === "function") recoverLedgerWal({ persist: true });
        return;
      }
      if (typeof recoverLedgerWal === "function") recoverLedgerWal({ persist: true });
      if (typeof hydrateSummaryMetrics === "function") await hydrateSummaryMetrics(scoresStore.getScores());
      const cachedProps = propsStore.getProps();
      const evalVersion = (state && state.propsEvalVersion) || "props-eval-v2";
      const cachedEvalVersion = state ? state.cachedPropsEvalVersion : null;
      const needsPropEval = cachedProps.length > 0 && (cachedEvalVersion !== evalVersion || cachedProps.some(p => p && p.pricingMethod === undefined && p.missingModelData === undefined));
      if (needsPropEval) {
        if (typeof evaluateAllPropsAsync === "function") await evaluateAllPropsAsync();
        else evaluateAllProps();
      }
      buildTeamAndPropFeatureStore(scoresStore.getScores(), propsStore.getProps());
      seedRatingsFromGames(scoresStore.getScores());
      await prewarmDixonColesModels();
      runEspnCalibration({ log: false });
      const bookSel = document.getElementById("filterPropBook");
      if (bookSel) {
        const existingOpts = new Set(Array.from(bookSel.options).map(o => o.value));
        for (const p of propsStore.getProps()) {
          if (p?.sportsbook && !existingOpts.has(p.sportsbook)) {
            const opt = document.createElement("option");
            opt.value = p.sportsbook; opt.textContent = p.sportsbook;
            bookSel.appendChild(opt);
            existingOpts.add(p.sportsbook);
          }
        }
      }
      renderAll();
      // Always sync live ESPN APIs at launch after hydrating cache for instant first paint
      refreshFromEspn();
    }

    return Object.freeze({ initDashboardData, prewarmDixonColesModels });
  }

  return Object.freeze({ createHydrateTools, prewarmDixonColesModelsForScores });
});
