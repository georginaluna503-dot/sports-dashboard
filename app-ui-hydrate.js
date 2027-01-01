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
      loadDurableLedger,
      dedupeGamesList,
      dedupePropsList,
      hydrateDataSettingsFromStorage,
      hydrateSecureSecrets,
      hydrateSettingsFromCache,
      hydrateSummaryMetrics,
      persistDataSettings,
      idbReadPayload,
      idbWritePayload,
      idbReadSbrSnapshot,
      sbrOdds,
      loadDataCache,
      logTerminal,
      ratingStore,
      rebuildSpforgeAgg,
      rebuildTeamInjuriesFromStore,
      stripEspnLeaderSamplesFromPlayerStats,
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
      let legacyIdbPayload = null;
      if (!forceRefresh) {
        const idbData = await idbReadPayload();
        if (idbData && typeof idbData === "object") {
          const legacyIdbTokens = Boolean(idbData.dataSettings && typeof idbData.dataSettings === "object" && (Object.prototype.hasOwnProperty.call(idbData.dataSettings, "sbrProxyToken") || Object.prototype.hasOwnProperty.call(idbData.dataSettings, "sportsdataverseToken")));
          hydrateSettingsFromCache(idbData);
          if (typeof hydrateDataSettingsFromStorage === "function") hydrateDataSettingsFromStorage();
          if (typeof persistDataSettings === "function") persistDataSettings();
          if (legacyIdbTokens) legacyIdbPayload = idbData;
          const arr = (v) => (Array.isArray(v) ? v : null);
          const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : null);
          const idbScores = arr(idbData.scores);
          const idbProps = arr(idbData.props);
          const idbBbProps = arr(idbData.betBetterProps);
          const hasIdbCacheData = Boolean(
            (idbScores && idbScores.length) || (idbProps && idbProps.length) || (idbBbProps && idbBbProps.length) ||
            (Array.isArray(idbData.providers) && idbData.providers.length) ||
            (Array.isArray(idbData.futures) && idbData.futures.length) ||
            (Array.isArray(idbData.standings) && idbData.standings.length) ||
            (Array.isArray(idbData.news) && idbData.news.length) ||
            (Array.isArray(idbData.golfTournaments) && idbData.golfTournaments.length) ||
            (Array.isArray(idbData.betBetterRankings) && idbData.betBetterRankings.length) ||
            (Array.isArray(idbData.betBetterPredictions) && idbData.betBetterPredictions.length) ||
            (Array.isArray(idbData.betLedger) && idbData.betLedger.length) ||
            (Array.isArray(idbData.playerStats) && idbData.playerStats.length) ||
            (Array.isArray(idbData.injuries) && idbData.injuries.length) ||
            (Array.isArray(idbData.lineups) && idbData.lineups.length) ||
            (Array.isArray(idbData.teamEfficiency) && idbData.teamEfficiency.length) ||
            Object.keys(obj(idbData.teamHistory) || {}).length > 0 ||
            Object.keys(obj(idbData.leagueStats) || {}).length > 0 ||
            Object.keys(obj(idbData.pregameSnapshots) || {}).length > 0 ||
            Object.keys(obj(idbData.marketSteamHistory) || {}).length > 0
          );
          if (hasIdbCacheData) {
            if (idbScores) scoresStore.setScores(dedupeGamesList(idbScores.map(sanitizeCachedGame).filter(Boolean)));
            if (idbProps) propsStore.setProps(dedupePropsList(idbProps.map(sanitizeCachedProp).filter(Boolean)));
            if (idbBbProps) propsStore.setBetBetterProps(dedupePropsList(idbBbProps.map(sanitizeCachedProp).filter(Boolean)));
            if (propsStore.getBetBetterProps().length) propsStore.setProps(dedupePropsList([...propsStore.getProps().filter(p => p.sportsbook !== "BetBetter"), ...propsStore.getBetBetterProps()]));
            const pregameSnapshots = obj(idbData.pregameSnapshots);
            if (pregameSnapshots) cacheStore.setPregameSnapshots(pregameSnapshots);
            const marketSteamHistory = obj(idbData.marketSteamHistory);
            if (marketSteamHistory) state.marketSteamHistory = marketSteamHistory;
            // The durable mirror is written synchronously on every save, so it
            // is newer than IndexedDB (450ms debounce) and authoritative when present.
            const idbLedger = arr(idbData.betLedger);
            const durableLedger = typeof loadDurableLedger === "function" ? loadDurableLedger() : null;
            const ledger = Array.isArray(durableLedger) ? durableLedger : idbLedger;
            if (ledger) cacheStore.setBetLedger(ledger);
            if (idbData.backtestResults) cacheStore.setBacktestResults(idbData.backtestResults);
            providersStore.setProviders(arr(idbData.providers) || []);
            providersStore.setFutures(arr(idbData.futures) || []);
            cacheStore.setBetBetterRankings(arr(idbData.betBetterRankings) || []);
            cacheStore.setBetBetterPredictions(arr(idbData.betBetterPredictions) ? (typeof sanitizeCachedBetBetterPrediction === "function" ? idbData.betBetterPredictions.map(sanitizeCachedBetBetterPrediction).filter(Boolean) : idbData.betBetterPredictions) : []);
            scoresStore.setGolfTournaments(arr(idbData.golfTournaments) || []);
            feedsStore.setStandings(arr(idbData.standings) || []);
            feedsStore.setTeamHistory(obj(idbData.teamHistory) || {});
            feedsStore.setLeagueStats(obj(idbData.leagueStats) || {});
            feedsStore.setNews(arr(idbData.news) || []);
            feedsStore.setSlowFeedCache(obj(idbData.slowFeedCache) || {});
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
            if (state) state.cachedPropsEvalVersion = idbData.propsEvalVersion || null;
            scoresStore.setLastUpdated(idbData.savedAt || Date.now());
            scoresStore.setDataSource((idbData.dataSource || "IndexedDB").replace(/\s*\(IndexedDB\)$/, "") + " (IndexedDB)");
            hasCache = true;
          }
          // Rating-store maps hydrate independently from score/prop presence.
          if (Array.isArray(idbData.playerStats)) {
            ratingStore.playerStats.clear();
            for (const kv of idbData.playerStats) if (Array.isArray(kv) && kv[0] && kv[1]) ratingStore.playerStats.set(kv[0], kv[1]);
            if (typeof stripEspnLeaderSamplesFromPlayerStats === "function") {
              const cleanedProfiles = stripEspnLeaderSamplesFromPlayerStats();
              if (cleanedProfiles > 0) logTerminal("CACHE", `Removed ESPN Leader season totals from ${cleanedProfiles} cached player profiles.`);
            }
            rebuildSpforgeAgg();
          }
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
          if (hasCache) logTerminal("CACHE", `Hydrated ${scoresStore.getScores().length} games & ${propsStore.getProps().length} props from IndexedDB.`);
        }
        if (!hasCache) hasCache = loadDataCache();
      }
      // Merge cached Pinnacle sharp-feed props immediately so Pinnacle props are visible on first paint.
      try {
        const sf = (typeof window !== "undefined" && window.SharpFeed) || (typeof globalThis !== "undefined" && globalThis.SharpFeed);
        const cachedFeed = (state && state.sharpFeed) || (cacheStore && typeof cacheStore.getSharpFeed === "function" ? cacheStore.getSharpFeed() : null);
        if (sf && typeof sf.buildPinnaclePropRows === "function" && cachedFeed && Array.isArray(cachedFeed.events) && cachedFeed.events.length) {
          const sharpRows = sf.buildPinnaclePropRows(cachedFeed, scoresStore.getScores());
          if (sharpRows.length) {
            const kept = propsStore.getProps().filter(p => p && p.sportsbook !== "Pinnacle Odds");
            propsStore.setProps(dedupePropsList([...sharpRows, ...kept]));
          }
          if (state && !state.sharpFeed) state.sharpFeed = cachedFeed;
        }
      } catch (_) {}
      // Hydrate the last good SBR snapshot (< 6 hours old) before network work so
      // the first paint shows SBR coverage with an honest cached timestamp.
      try {
        const snap = typeof idbReadSbrSnapshot === "function" ? await idbReadSbrSnapshot() : null;
        const fetchedAt = Number(snap && snap.fetchedAt) || 0;
        if (snap && fetchedAt > 0 && Date.now() - fetchedAt < 6 * 3600 * 1000) {
          const so = sbrOdds || (typeof window !== "undefined" && window.SbrOdds) || (typeof globalThis !== "undefined" && globalThis.SbrOdds) || null;
          if (so && typeof so.applySbrSnapshot === "function") {
            const res = so.applySbrSnapshot(snap, scoresStore.getScores(), { nowMs: Date.now() });
            if (Array.isArray(res.props) && res.props.length) {
              const kept = propsStore.getProps().filter(p => p && p.sportsbook !== "SBR" && !String(p.id || "").startsWith("sbr:"));
              propsStore.setProps(dedupePropsList([...res.props, ...kept]));
            }
            const counts = snap.counts && typeof snap.counts === "object" ? snap.counts : { odds: (snap.odds || []).length, props: (snap.props || []).length, models: (snap.models || []).length };
            const ageMin = Math.max(0, Math.round((Date.now() - fetchedAt) / 60000));
            const ageText = ageMin < 1 ? "<1m" : `${ageMin}m`;
            state.sbrSnapshot = { fetchedAt, status: snap.status || "Synced", counts, endpointStatuses: snap.endpointStatuses || snap.statuses || null, cached: true };
            state.syncHealth = { ...(state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {}), sbrResult: { ...(state.syncHealth && state.syncHealth.sbrResult && typeof state.syncHealth.sbrResult === "object" ? state.syncHealth.sbrResult : {}), fetchedAt, status: snap.status || "Synced", counts, endpointStatuses: snap.endpointStatuses || snap.statuses || null, cached: true, hydratedAt: Date.now() } };
            if (state.providerSync && state.providerSync.sbrWorker) {
              const statusMap = snap.status === "Synced" ? "ok" : (snap.status === "Degraded" ? "warn" : "warn");
              state.providerSync.sbrWorker = { status: statusMap, detail: `cached ${ageText} ago · odds ${Number(counts.odds) || 0} · props ${Number(counts.props) || 0} · models ${Number(counts.models) || 0}` };
            }
            logTerminal("CACHE", `Hydrated SBR snapshot (cached ${ageText} ago: ${res.matched || 0} games matched, ${Array.isArray(res.props) ? res.props.length : 0} props).`);
            hasCache = true;
          }
        }
      } catch (_) {}
      if (hasCache) {
        // Stale-while-revalidate: paint cached rows before any slow network or
        // worker work. The background refresh then replaces them.
        renderAll();
        const updatingPill = typeof document !== "undefined" ? document.getElementById("cacheUpdatingPill") : null;
        if (updatingPill && updatingPill.classList) updatingPill.classList.remove("hidden");
      }
      if (typeof hydrateSecureSecrets === "function") await hydrateSecureSecrets();
      if (legacyIdbPayload && typeof idbWritePayload === "function") await idbWritePayload(legacyIdbPayload);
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
      const evalVersion = (state && state.propsEvalVersion) || "props-eval-v4";
      const cachedEvalVersion = state ? state.cachedPropsEvalVersion : null;
      const needsPropEval = cachedProps.length > 0 && (cachedEvalVersion !== evalVersion || cachedProps.some(p => p && p.pricingMethod === undefined && p.missingModelData === undefined));
      if (needsPropEval && state) state.propsEvalDeferred = true;
      buildTeamAndPropFeatureStore(scoresStore.getScores(), propsStore.getProps());
      seedRatingsFromGames(scoresStore.getScores());
      if (state) state._dcPrewarmed = true;
      void Promise.resolve(prewarmDixonColesModels()).catch(() => {});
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
      void Promise.resolve(refreshFromEspn()).catch(() => {});
    }

    return Object.freeze({ initDashboardData, prewarmDixonColesModels });
  }

  return Object.freeze({ createHydrateTools, prewarmDixonColesModelsForScores });
});
