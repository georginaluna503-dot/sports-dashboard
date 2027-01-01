/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-refresh.js — ESPN Sync Orchestrator (UMD)
 *
 * Owns the main refresh lock and coordinates the split sync modules.
 * ═══════════════════════════════════════════════════════════════════════ */
// @ts-check
(function(root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); } else { root.AppUiRefresh = factory(); }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";
  const FZ = (typeof globalThis !== "undefined" && globalThis.AppUiFinalize) || (typeof window !== "undefined" && window.AppUiFinalize) || (typeof require === "function" ? require("./app-ui-finalize.js") : null);
  function createRefreshTools(ctx) {
    const { aggregateMultiBookProviders, autoGradeBetLedger, buildTeamAndPropFeatureStore, cacheStore, commitFinalKpiSnapshot, commitSnapshot, dedupeFuturesList, dedupePropsList, dedupeProvidersList, evaluateAllProps, evaluateAllPropsAsync, feedsSyncTools, flushDataCache, getClientClvSummary, getRequestLimiterStats, hydrateSummaryMetrics, hydrateTools, logTerminal, oddsSyncTools, propsStore, providersStore, recordClientOddsSnapshots, refreshAllTrackedPlayers, renderAll, renderAllBatched, renderProviderSyncBadge, resetRequestLimiterStats, runEspnCalibration, saveDataCache, scoreboardSyncTools, scoresStore, seedRatingsFromGames, setPropsSyncBadge, setSyncStatus, setSyncPhase, setTerminalProgress, settingsStore, state, waitForKpiStable, idbWriteSbrSnapshot, sbrOdds } = ctx;
    const phase = (p) => { try { if (typeof setSyncPhase === "function") setSyncPhase(p); else if (state) state.syncPhase = String(p || "IDLE").toUpperCase(); } catch (_) {} };
    let isRefreshing = false, propsHydrationTimer = null, propsHydrationStarted = false; const canDeferProps = Boolean(oddsSyncTools && typeof oddsSyncTools.fetchPropsForGames === "function");
    const getIsRefreshing = () => isRefreshing, setIsRefreshing = (v) => { isRefreshing = v; };
    // Common v3 game-log hydration runs AFTER first paint or when Player Props opens; it never blocks boot.
    const propHydrationAllowed = () => Boolean(state && typeof refreshAllTrackedPlayers === "function" && !(typeof settingsStore?.getDataSettings === "function" && settingsStore.getDataSettings().enableEspnStats === false));
    function schedulePropStatsHydration(delayMs = 0, opts = {}) {
      if (propsHydrationTimer || (propsHydrationStarted && !(opts && opts.force))) return Promise.resolve(false);
      const run = () => { propsHydrationTimer = null; propsHydrationStarted = true;
        if (!propHydrationAllowed()) { if (!opts.managed) phase("READY"); return Promise.resolve(false); }
        if (!opts.managed) phase("ENRICHING_PROFILES");
        return Promise.resolve(refreshAllTrackedPlayers(propsStore.getProps(), 24, false, { twoSidedOnly: true })).catch(() => false).then((res) => {
          if (!opts.managed) { if (state && state.isRefreshing) return res; phase("READY"); try { renderAll(); } catch (_) {} }
          return res; }); };
      if (typeof setTimeout !== "function") return run(); // Awaitable: sync keeps its badge in the syncing state until profiles land.
      return new Promise((resolve) => { const go = () => { propsHydrationTimer = null; resolve(run()); }; propsHydrationTimer = setTimeout(go, Math.max(0, Number(delayMs) || 0)); });
    }
    function ensurePropsHydrated() { if (propHydrationAllowed()) schedulePropStatsHydration(0); }
    const nowMs = () => (typeof performance !== "undefined" && typeof performance.now === "function") ? performance.now() : Date.now();
    const persistRefreshCache = () => { if (typeof saveDataCache !== "function") return; try { saveDataCache(); } catch (_) {} };
    const prewarmDixonColesModels = () => {
      if (hydrateTools && typeof hydrateTools.prewarmDixonColesModels === "function") return hydrateTools.prewarmDixonColesModels();
      const hydrate = (typeof globalThis !== "undefined" && globalThis.AppUiHydrate) || (typeof require === "function" ? require("./app-ui-hydrate.js") : null);
      return hydrate?.prewarmDixonColesModelsForScores ? hydrate.prewarmDixonColesModelsForScores(scoresStore.getScores()) : null;
    };
    const fmtMs = (ms) => `${Math.max(0, Math.round(Number(ms) || 0))} ms`;
    const propsLabel = (source, requests) => (source === "worker" ? `Worker${requests ? `, ${requests} req` : ""}` : "local fallback");
    const workerUrlOf = () => String((settingsStore.getDataSettings && settingsStore.getDataSettings().propsWorkerUrl) || (settingsStore.getDataSettings && settingsStore.getDataSettings().sharpFeedUrl) || "");
    const publishPropsEval = (result) => {
      const source = result && result.source === "worker" ? "worker" : (result && result.source === "local" ? "local" : null);
      const requests = result && Number.isFinite(Number(result.requests)) ? Math.max(0, Math.round(Number(result.requests))) : 0;
      const active = result && Number.isFinite(Number(result.active)) ? Number(result.active) : ((state.props || []).length + (state.betBetterProps || []).length);
      const fetched = result && Number.isFinite(Number(result.fetched)) ? Number(result.fetched) : active;
      const prev = state.propsPipeline && typeof state.propsPipeline === "object" ? state.propsPipeline : {};
      state.propsPipeline = { ...prev, fetched, active, cap: 3000, rawCoreV2: Number.isFinite(Number(prev.rawCoreV2)) ? Number(prev.rawCoreV2) : null, cached: Number.isFinite(Number(prev.cached)) ? Number(prev.cached) : null };
      if (source && providersStore && typeof providersStore.setProviderSyncEntry === "function") { providersStore.setProviderSyncEntry("propsEval", source === "worker" ? { status: "ok", detail: `Worker · ${requests} req` } : { status: "warn", detail: "Local fallback" }); renderProviderSyncBadge(); }
      return { source, requests };
    };
    async function evaluatePropsForRefresh() { if (typeof evaluateAllPropsAsync === "function") return evaluateAllPropsAsync(); evaluateAllProps(); return null; }
    const mergeSharpProps = () => {
      const sf = (typeof window !== "undefined" && window.SharpFeed) || (typeof globalThis !== "undefined" && globalThis.SharpFeed), feed = (state && state.sharpFeed) || (cacheStore && typeof cacheStore.getSharpFeed === "function" ? cacheStore.getSharpFeed() : null);
      if (!sf || typeof sf.buildPinnaclePropRows !== "function" || !feed) return;
      const current = propsStore.getProps(), sharpRows = sf.buildPinnaclePropRows(feed, scoresStore.getScores()), kept = current.filter(p => p && p.sportsbook !== "Pinnacle Odds");
      if (sharpRows.length || kept.length !== current.length) propsStore.setProps(dedupePropsList([...sharpRows, ...kept]));
    };
    const applySbrBundleToState = (bundle) => {
      const so = sbrOdds || (typeof window !== "undefined" && window.SbrOdds) || (typeof globalThis !== "undefined" && globalThis.SbrOdds) || null;
      return so && typeof so.commitSbrBundle === "function" ? so.commitSbrBundle(bundle, { state, scoresStore, propsStore, providersStore, dedupePropsList, aggregateMultiBookProviders, idbWriteSbrSnapshot, renderProviderSyncBadge, logTerminal, document: typeof document !== "undefined" ? document : null }) : null;
    };
    const mergeSbrProps = async () => {
      const so = (typeof window !== "undefined" && window.SbrOdds) || (typeof globalThis !== "undefined" && globalThis.SbrOdds) || null, ds = settingsStore.getDataSettings ? settingsStore.getDataSettings() : {};
      if (!so || typeof so.fetchSbrWorkerProps !== "function" || ds.enableSbr === false) return;
      // The parallel fetchSbrBundle stage already pulls /v1/sbr/props; avoid a duplicate call.
      if (typeof so.fetchSbrBundle === "function") return;
      try { const res = await so.fetchSbrWorkerProps(scoresStore.getScores(), ds, { fetch: typeof fetch === "function" ? fetch : null }), rows = Array.isArray(res && res.props) ? res.props : [];
        if (rows.length) propsStore.setProps(dedupePropsList([...rows, ...propsStore.getProps().filter(p => p && p.sportsbook !== "SBR" && !String(p.id || "").startsWith("sbr:"))]));
        if (providersStore && typeof providersStore.setProviderSyncEntry === "function") { const prev = providersStore.getProviderSync ? (providersStore.getProviderSync().sbrWorker || {}) : {}, status = res && res.ok === false ? "warn" : (rows.length ? "ok" : (prev.status && prev.status !== "idle" ? prev.status : "idle")), detail = rows.length ? `${rows.length} SBR props · Render worker` : ((res && res.error) ? `Worker props skipped (${res.error})` : (prev.detail || "Render worker · waiting for props")); providersStore.setProviderSyncEntry("sbrWorker", { status, detail }); if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge(); }
      } catch (err) { if (typeof logTerminal === "function") logTerminal("WARN", `SBR props skipped (${err.message}).`, "warn"); }
    };
    function mergeRefreshedProps(currentProps, freshProps, sportCat) {
      const fresh = Array.isArray(freshProps) ? freshProps : [], freshGameIds = new Set(fresh.map(p => String(p && (p.gameId || p.eventId) || "")).filter(Boolean)), current = Array.isArray(currentProps) ? currentProps : [];
      const preserved = current.filter(p => { if (!p) return false; if (p.sportsbook === "PrizePicks" || p.sportsbook === "BetBetter" || p.sportsbook === "SBR") return true; if (sportCat !== "all" && p.sport !== sportCat) return true; const gid = String(p.gameId || p.eventId || ""); return !(gid && freshGameIds.has(gid)); });
      return dedupePropsList([...fresh, ...preserved]);
    }
    async function refreshFromEspn() {
      if (getIsRefreshing()) return;
      const propClv = () => (typeof globalThis !== "undefined" && globalThis.AppPropClv) || (typeof window !== "undefined" && window.AppPropClv) || null, prevScoreStatuses = scoresStore.getScores().map(g => ({ id: g.id, espnEventId: g.espnEventId, status: g.status, statusState: g.statusState })), workerUrlOf = () => String((settingsStore.getDataSettings && settingsStore.getDataSettings().propsWorkerUrl) || (settingsStore.getDataSettings && settingsStore.getDataSettings().sharpFeedUrl) || "");
      const freezePropsOnTransition = (includeLive) => { const pc = propClv(); if (!pc || typeof pc.observeScores !== "function") return; try { const res = pc.observeScores(prevScoreStatuses, scoresStore.getScores(), propsStore.getProps(), { includeLive, workerUrl: workerUrlOf(), state }); if (res && res.snapshots && res.snapshots.length) pc.applyFrozenToLedger?.(state, res.snapshots); } catch (_) {} };
      setIsRefreshing(true); if (state) state.isRefreshing = true; phase("SYNCING_CORE");
      const btn = document.getElementById("btnRefreshData"), icon = document.getElementById("refreshIcon"), txt = document.getElementById("refreshBtnText");
      if (btn) btn.disabled = true; if (icon) icon.classList.add("animate-spin"); if (txt) txt.textContent = "Refreshing..."; setSyncStatus("syncing", "Syncing ESPN: scoreboards...", "Stage 1/6 · Fetching league scoreboards");
      providersStore.setProviderSync({ ...providersStore.getProviderSync(), espnSite: { status: "syncing", detail: "Fetching..." }, espnCore: { status: "syncing", detail: "Fetching..." }, espnStats: { status: "syncing", detail: "Pending..." }, propsEval: { status: "syncing", detail: "Pending..." } });
      renderProviderSyncBadge();
      const tStart = nowMs(); let sbrOutcome = null; let releaseFeedBackground = () => {}; try { globalThis.AppUiBootSnapshot?.start?.({ url: String(settingsStore.getDataSettings().sharpFeedUrl || ""), state, cacheStore, logTerminal, fetchImpl: typeof fetch === "function" ? fetch : null, etagStore: typeof sessionStorage !== "undefined" ? sessionStorage : null }); } catch (_) {}
      let commitTimer = null;
      const scheduleCommit = () => { if (commitTimer || typeof setTimeout !== "function") return; commitTimer = setTimeout(() => { commitTimer = null; if (!state || state.isRefreshing !== true) return; try { renderAll(); } catch (_) {} }, 450); };
      let lazyPropsGames = []; const abortController = typeof AbortController === "function" ? new AbortController() : null;
      const cachedById = new Map(scoresStore.getScores().map(g => [g.id, g]));
      try {
        const { espnTargets, fetchedGames, dsConc, dsTimeout } = await scoreboardSyncTools.fetchFullScoreboards();
        freezePropsOnTransition(false);
        const tBoards = nowMs();
        // Paint scoreboards + cached odds snapshot first so Moneylines and KPI cards are usable while odds load.
        for (const g of scoresStore.getScores()) { const c = cachedById.get(g.id); if (!c || (Array.isArray(g.allOdds) && g.allOdds.length)) continue; for (const k of ["allOdds", "oddsConsensus", "homeMl", "awayMl", "drawMl", "homeSpread", "overUnder", "homeSpreadOdds", "awaySpreadOdds", "bookName", "oddsUpdatedAt"]) if (g[k] === undefined || g[k] === null) g[k] = c[k]; }
        if (typeof commitSnapshot === "function") { try { commitSnapshot(); } catch (_) {} }
        setSyncStatus("syncing", "Syncing (odds/profiles)...", `Stage 2/6 · Scoreboards ${fmtMs(tBoards - tStart)} · ${scoresStore.getScores().length} games · odds & props in progress (cached odds snapshot shown)`);
        const gamesToEnrich = oddsSyncTools.selectGamesForOddsEnrichment(scoresStore.getScores());
        if (typeof resetRequestLimiterStats === "function") resetRequestLimiterStats();
        setTerminalProgress(45, `Fetching core odds, props & supplemental feeds (${dsConc} parallel requests)...`, true);
        const tStagesStart = nowMs();
        const feedBackgroundGate = new Promise(resolve => { releaseFeedBackground = () => { resolve(); }; });
        let oddsDurationMs = 0, feedsDurationMs = 0;
        const oddsStage = (async () => { const stageStart = nowMs(); try { return await oddsSyncTools.enrichGamesWithOddsAndProps(gamesToEnrich, dsTimeout, dsConc, { onProgress: scheduleCommit, deferProps: canDeferProps, signal: abortController ? abortController.signal : undefined }); } finally { oddsDurationMs = nowMs() - stageStart; } })();
        const feedsStage = (async () => { const stageStart = nowMs(); try { return await feedsSyncTools.runSupplementalFeeds({ espnTargets, gamesToEnrich, dsConc, dsTimeout, backgroundGate: feedBackgroundGate }); } finally { feedsDurationMs = nowMs() - stageStart; } })();
        // SBR bundle runs in parallel and never blocks scoreboards, feeds, or finalize.
        const sbrStage = (async () => {
          const so = sbrOdds || (typeof window !== "undefined" && window.SbrOdds) || (typeof globalThis !== "undefined" && globalThis.SbrOdds) || null, ds = settingsStore.getDataSettings ? settingsStore.getDataSettings() : {};
          if (!so || typeof so.fetchSbrBundle !== "function" || ds.enableSbr === false) return null;
          sbrOutcome = applySbrBundleToState(await so.fetchSbrBundle(ds, { fetch: typeof fetch === "function" ? fetch : null }));
          if (sbrOutcome && state && state.isRefreshing !== true) { try { renderAll(); } catch (_) {} if (typeof saveDataCache === "function") saveDataCache(); }
          return sbrOutcome;
        })().catch(err => { if (typeof logTerminal === "function") logTerminal("WARN", `SBR bundle skipped (${err && err.message ? err.message : err}).`, "warn"); return null; });
        setTerminalProgress(60, "Odds & supplemental feeds in progress...", true);
        const [oddsOutcome, feedsOutcome] = await Promise.allSettled([oddsStage, feedsStage]);
        const tStages = nowMs();
        setTerminalProgress(72, "Merging odds, props & provider feeds...", true);
        if (oddsOutcome.status === "rejected") throw oddsOutcome.reason;
        if (feedsOutcome.status === "rejected") throw feedsOutcome.reason;
        const liveProps = Array.isArray(oddsOutcome.value) ? oddsOutcome.value : [];
        state.propsPipeline = { ...(state.propsPipeline && typeof state.propsPipeline === "object" ? state.propsPipeline : {}), rawCoreV2: liveProps.length };
        const { liveProviders, liveFutures } = feedsOutcome.value || { liveProviders: [], liveFutures: [] };
        setSyncStatus("syncing", "Syncing (odds/profiles)...", `Stage 3/6 · Odds ${fmtMs(oddsDurationMs)} · feeds ${fmtMs(feedsDurationMs)} · ${liveProps.length} props fetched`);
        if (typeof hydrateSummaryMetrics === "function") await hydrateSummaryMetrics(scoresStore.getScores());
        setTerminalProgress(80, "Updating summaries & player stats...", true);
        const tSummaries = nowMs();
        const coreBooksCount = liveProviders.length || providersStore.getProviders().length;
        const coreOddsGames = scoresStore.getScores().filter(g => Array.isArray(g.allOdds) && g.allOdds.length && /ESPN/i.test(String(g.source || ""))).length;
        providersStore.setProviderSyncEntry("espnCore", (coreBooksCount > 0 || coreOddsGames > 0 || liveProps.length > 0) ? { status: "ok", detail: `${coreBooksCount}B · ${liveProps.length}P` } : { status: "warn", detail: "0 lines" });
        const sportCat = settingsStore.getSportCat();
        if (liveProviders.length) {
          if (typeof providersStore.mergeProviders === "function") providersStore.mergeProviders(liveProviders, sportCat);
          else providersStore.setProviders(dedupeProvidersList([...liveProviders, ...(sportCat !== "all" ? providersStore.getProviders() : [])]));
        }
        if (liveFutures.length) {
          if (typeof providersStore.mergeFutures === "function") providersStore.mergeFutures(liveFutures, sportCat);
          else providersStore.setFutures(dedupeFuturesList([...liveFutures, ...(sportCat !== "all" ? providersStore.getFutures().filter(f => f.sport !== sportCat) : [])]));
        }
        renderProviderSyncBadge();
        if (settingsStore.getDataSettings().enableEspnCore && liveProps.length > 0) propsStore.setProps(mergeRefreshedProps(propsStore.getProps(), liveProps, sportCat));
        mergeSharpProps();
        await mergeSbrProps();
        const tTrackedStart = nowMs(); propsHydrationStarted = false; let evalSource = "deferred", evalRequests = 0;
        releaseFeedBackground();
        const limiterStats = typeof getRequestLimiterStats === "function" ? getRequestLimiterStats() : { limit: dsConc || 0, peak: 0, maxQueue: 0, requests: 0 };
        if (canDeferProps) { lazyPropsGames = gamesToEnrich; state._deferredPropGames = gamesToEnrich; state.propsEvalDeferred = true; if (typeof setPropsSyncBadge === "function") setPropsSyncBadge("loading"); setSyncStatus("syncing", "Syncing (odds/profiles)...", `Stage 4/6 · ${propsStore.getProps().length} cached props · live props & profiles deferred until Player Props opens`); }
        else { setSyncStatus("syncing", "Syncing (odds/profiles)...", "Stage 4/6 · Player profile hydration runs before Synced"); setSyncStatus("syncing", "Syncing (odds/profiles)...", `Stage 5/6 · ${propsStore.getProps().length} props · evaluating props for final KPIs`); setTerminalProgress(90, "Evaluating player props...", true); state.propsEvalDeferred = false; const propsEvalResult = await evaluatePropsForRefresh(); ({ source: evalSource, requests: evalRequests } = propsEvalResult ? publishPropsEval(propsEvalResult) : { source: "deferred", requests: 0 }); }
        const tTracked = nowMs(), tEval = tTracked;
        if (typeof logTerminal === "function") {
          const evalRows = propsStore.getProps();
          const modelBacked = evalRows.filter(p => p && !p.missingModelData && !p.marketPrior && !p.isOut).length; const marketPrior = evalRows.filter(p => p && p.marketPrior === true).length; const missingModel = evalRows.filter(p => p && p.missingModelData === true).length;
          const SU = (typeof globalThis !== "undefined" && globalThis.StatsUtils) || (typeof window !== "undefined" && window.StatsUtils) || null;
          const propSummary = SU && typeof SU.buildPropsSummary === "function" ? SU.buildPropsSummary(state, evalRows) : (state.propsSummary || null); if (state && propSummary) state.propsSummary = propSummary;
          const playable = propSummary ? (Number(propSummary.playableOver) || 0) + (Number(propSummary.playableUnder) || 0) : evalRows.filter(p => p && (p.signal === "OVER" || p.signal === "UNDER")).length;
          logTerminal("MODEL", `Prop model: ${modelBacked} model-backed, ${marketPrior} market prior, ${missingModel} missing model data (${evalRows.length} rows, ${playable} playable). Distribution ${evalSource === "worker" ? "Cloudflare Worker" : "local browser fallback"} · MC ${Math.round(Number(settingsStore.getDataSettings().mcTrials) || 0)} trials.`);
          logTerminal("DATA", `Data: ${scoresStore.getScores().length} games, ${evalRows.length} props, ${(state.providers || []).length} books, ${(state.futures || []).length} futures · ${playable} playable signals.`);
          logTerminal("DB", `Database: IndexedDB cache will save ${Math.min(3000, evalRows.length)} capped props (${evalRows.length} active) · player profiles ${(state._playerProfileCount ?? evalRows.filter(p => p && p.espnResolved).length)} resolved rows.`);
          const df = state._propDropFunnel; if (df && typeof df === "object") logTerminal("MODEL", `Prop funnel: workerFetched ${df.workerFetched} → normalized ${df.normalized} → eventMatched ${df.eventMatched} → priced ${df.priced} → blocked ${df.blocked} → activeEvaluated ${df.activeEvaluated} · hiddenPinnacle ${df.hiddenPinnacle}`);
        }
        setSyncStatus("syncing", "Finalizing KPIs…", `Stage 6/6 · Props ${fmtMs(tEval - tTracked)} (${propsLabel(evalSource, evalRequests)}) · finalizing KPIs`); setTerminalProgress(96, "Saving cache & rendering dashboard...", true);
        const tFinalizeStart = nowMs(); const fin = FZ.start(); let tHydrated = nowMs(), hydrateMs = 0; if (state) state._kpiFinalizing = true; setSyncStatus("syncing", "Finalizing KPIs…", "Finalizing KPIs… model probability & calibration pass");
        fin.run("clvMatch", () => { const clvSum = getClientClvSummary(); if (clvSum.totalGames > 0) logTerminal("CLV", `Client snapshots: ${clvSum.totalGames}G tracked, ${clvSum.frozenClosingLines} closing lines frozen.`); });
        fin.run("merge", () => { buildTeamAndPropFeatureStore(scoresStore.getScores(), propsStore.getProps()); scoresStore.setLastUpdated(Date.now()); seedRatingsFromGames(scoresStore.getScores()); });
        fin.run("dedupe", () => { if (!state) return; if (typeof dedupePropsList === "function") { state.props = dedupePropsList(state.props); state.betBetterProps = dedupePropsList(state.betBetterProps); } if (typeof dedupeProvidersList === "function") state.providers = dedupeProvidersList(state.providers); if (typeof dedupeFuturesList === "function") state.futures = dedupeFuturesList(state.futures); });
        fin.run("domRender", () => { if (commitTimer) { clearTimeout(commitTimer); commitTimer = null; } try { if (typeof renderAllBatched === "function") renderAllBatched(); else renderAll(); } catch (_) {} });
        await fin.runAsync("kpi", async () => { if (state && !state._dcPrewarmed) { state._dcPrewarmed = true; try { void Promise.resolve(prewarmDixonColesModels()).catch(() => {}); } catch (_) {} } const _calScores = scoresStore.getScores() || []; let _ch = 2166136261 >>> 0; const _mix = (s) => { for (let i = 0; i < s.length; i++) { _ch ^= s.charCodeAt(i); _ch = Math.imul(_ch, 16777619); } }; for (const g of _calScores) _mix(`${g && g.id || ""}|${g && g.homeScore != null ? g.homeScore : ""}|${g && g.awayScore != null ? g.awayScore : ""}|${g && g.startTimestamp || 0}|${g && g.completed ? 1 : 0};`); _mix(`|${(state && state.betLedger ? state.betLedger.length : 0)}|${(state && state.pregameSnapshots ? Object.keys(state.pregameSnapshots).length : 0)}`); const _calHash = `${_calScores.length}:${_ch >>> 0}`; if (state && state._lastCalibrationHash !== _calHash) { try { runEspnCalibration({ log: true }); state._lastCalibrationHash = _calHash; } catch (_) {} } if (!canDeferProps && settingsStore.getDataSettings().enableEspnStats) { const th = nowMs(); try { void schedulePropStatsHydration(0, { managed: true }); } catch (_) {} hydrateMs = nowMs() - th; tHydrated = nowMs(); } if (typeof waitForKpiStable === "function") { try { await waitForKpiStable(150); } catch (_) {} } else if (state) { let spin = 0; while (state.marketsEvaluating && spin++ < 15) await new Promise(r => setTimeout(r, 20)); } if (typeof commitFinalKpiSnapshot === "function") { try { commitFinalKpiSnapshot(); } catch (_) {} } if (state) { state.isRefreshing = false; state._kpiFinalizing = false; } setIsRefreshing(false); try { if (typeof renderAllBatched === "function") renderAllBatched(); else if (globalThis.AppUiRender && typeof globalThis.AppUiRender.renderAllBatched === "function") globalThis.AppUiRender.renderAllBatched(); } catch (_) {} });
        await fin.runAsync("idbWrite", async () => { saveDataCache(); if (typeof flushDataCache === "function") { try { await flushDataCache(); } catch (_) {} } try { const OA = globalThis.OddsArchive; const cfg = state.dataSettings?.archiveRetention || {}; const cap = Math.min(Number(cfg.maxRecords) || 3500, 3500); if (OA && typeof OA.getSummary === "function" && typeof OA.pruneArchive === "function" && state.dataSettings?.archiveAutoPrune !== false && (OA.getSummary()?.recordCount || 0) > cap) { await OA.pruneArchive({ maxRecords: cap, maxAgeDays: cfg.maxAgeDays ?? 180 }); } } catch (_) {} });
        try { globalThis.NeonSync?.scheduleSync?.(1500); } catch (_) {}
        const tFinal = nowMs(), finSpans = fin.snapshot(), finTxt = FZ.formatSpans(finSpans); if (state) state.lastFinalizeTimings = finSpans;
        if (state && state.finalKpiSnapshot) state.finalKpiSnapshot.syncedAt = Date.now();
        const r = (v) => Math.round(v);
        const timings = { fetchMs: r(tTracked - tStart), scoreboardMs: r(tBoards - tStart), parallelStagesMs: r(tStages - tStagesStart), oddsMs: r(oddsDurationMs), feedsMs: r(feedsDurationMs), requestLimit: r(limiterStats.limit), requestPeak: r(limiterStats.peak),
          requestQueueMax: r(limiterStats.maxQueue), requests: r(limiterStats.requests), summariesMs: r(tSummaries - tStages), setupMs: r(tTrackedStart - tSummaries), trackedPlayersMs: r(tTracked - tTrackedStart), evaluateMs: r(tEval - tTracked), finalizeMs: r(tFinal - tFinalizeStart), finalize: finSpans, hydrationMs: r(hydrateMs), stabilizeMs: r(Math.max(0, tFinalizeStart - tHydrated)), totalMs: r(tFinal - tStart), propsSource: evalSource || "local", propsRequests: evalRequests, propsDeferred: canDeferProps };
        if (state) state.lastSyncTimings = timings;
        const propsTxt = timings.propsSource === "worker" ? `Worker, ${timings.propsRequests} request${timings.propsRequests === 1 ? "" : "s"}` : "local fallback";
        const sbrCounts = sbrOutcome && sbrOutcome.bundle && sbrOutcome.bundle.counts ? sbrOutcome.bundle.counts : null;
        const sbrMs = sbrOutcome ? Math.round(Number(sbrOutcome.bundle && sbrOutcome.bundle.timingMs) || 0) : 0; if (sbrCounts) timings.sbrMs = sbrMs;
        const sbrTxt = sbrCounts ? ` · sbr ${sbrMs} ms (odds ${Number(sbrCounts.odds) || 0} · props ${Number(sbrCounts.props) || 0} · models ${Number(sbrCounts.models) || 0})` : "";
        const summary = `Last sync ${timings.totalMs} ms · scoreboards ${timings.scoreboardMs} · odds ${timings.oddsMs} · feeds ${timings.feedsMs} · players ${timings.trackedPlayersMs} · props ${timings.evaluateMs} (${propsTxt}) · profiles ${timings.hydrationMs} · stabilize ${timings.stabilizeMs} · finalize ${timings.finalizeMs} (${finTxt})${sbrTxt} (phases disjoint)`;
        if (state) state.lastSyncSummary = summary;
        if (typeof logTerminal === "function") {
          logTerminal("PERF", `Sync timing (disjoint phases): fetch ${timings.fetchMs} ms (scores ${timings.scoreboardMs}, parallel stages ${timings.parallelStagesMs}: odds ${timings.oddsMs}, feeds ${timings.feedsMs}; requests ${timings.requests}, peak ${timings.requestPeak}/${timings.requestLimit}, queue max ${timings.requestQueueMax}; summaries ${timings.summariesMs}, setup ${timings.setupMs}, players ${timings.trackedPlayersMs}), evaluate ${timings.evaluateMs} ms (props ${propsTxt}), hydrate ${timings.hydrationMs} ms, stabilize ${timings.stabilizeMs} ms, finalize ${timings.finalizeMs} ms (${finTxt}), total ${timings.totalMs} ms`);
        }
        setTerminalProgress(100, `ESPN Sync complete (${scoresStore.getScores().length}G · ${propsStore.getProps().length}P)`, true);
        // Settle sync badges so nothing stays on Pending/loading after Synced.
        try {
          const psNow = providersStore.getProviderSync();
          if (psNow && psNow.espnStats && psNow.espnStats.status === "syncing") providersStore.setProviderSyncEntry("espnStats", { status: "idle", detail: "Player stats: on demand" });
          if (psNow && psNow.propsEval && psNow.propsEval.status === "syncing") providersStore.setProviderSyncEntry("propsEval", canDeferProps ? { status: "idle", detail: "Props deferred until Player Props opens" } : { status: "ok", detail: "Evaluated" });
          renderProviderSyncBadge();
        } catch (_) {}
        if (typeof setPropsSyncBadge === "function") setPropsSyncBadge("ready");
        setSyncStatus(scoresStore.getScores().length > 0 ? "ok" : "warn", scoresStore.getScores().length > 0 ? `Synced (${new Date().toLocaleTimeString()})` : "Sync: 0 live events", summary);
        phase(scoresStore.getScores().length > 0 ? "READY" : "DEGRADED");
        FZ.runDeferred([() => recordClientOddsSnapshots(scoresStore.getScores()), () => { if (typeof autoGradeBetLedger === "function") autoGradeBetLedger(); }]);
        try { globalThis.autoSyncPlayerStatsFromProps?.(propsStore.getProps(), state); } catch (_) {}
        try { if (settingsStore.getDataSettings().enableEspnStats && !propsHydrationStarted) void schedulePropStatsHydration(0, { managed: true }).catch(() => {}); } catch (_) {}
        if (state && state.activeTab === "props" && state.propsEvalDeferred) { try { void ensurePropsLoaded(); } catch (_) {} }
      } catch (err) {
        if (abortController) { try { abortController.abort("superseded"); } catch (_) {} } persistRefreshCache();
        logTerminal((err && err.name === "AbortError") ? "PARSE" : "WARN", (err && err.name === "AbortError") ? "Sync cancelled (superseded)" : `ESPN Sync error: ${err.message}`, (err && err.name === "AbortError") ? "info" : "warn");
        try { const ps = providersStore.getProviderSync(); let changed = false; for (const key of ["espnSite", "espnCore", "espnStats", "propsEval"]) if (ps && ps[key] && ps[key].status === "syncing") { ps[key] = { status: "warn", detail: "Sync interrupted" }; changed = true; } if (changed) renderProviderSyncBadge(); } catch (_) {}
        const failSummary = `Last sync failed after ${fmtMs(nowMs() - tStart)}: ${err && err.message ? err.message : err}`; if (state) state.lastSyncSummary = failSummary;
        setSyncStatus("warn", "Sync Error", failSummary); phase("ERROR"); setTerminalProgress(100, "Sync interrupted", true);
      } finally {
        releaseFeedBackground();
        const updatingPill = typeof document !== "undefined" ? document.getElementById("cacheUpdatingPill") : null; if (updatingPill && updatingPill.classList) updatingPill.classList.add("hidden");
        if (btn) btn.disabled = false; if (icon) icon.classList.remove("animate-spin"); if (txt) txt.textContent = "Refresh ESPN"; if (state) state.isRefreshing = false; setIsRefreshing(false);
      }
    }
    async function refreshOddsOnly() {
      if (getIsRefreshing()) return; setIsRefreshing(true); if (state) state.isRefreshing = true;
      const btn = document.getElementById("btnRefreshOdds"), txt = document.getElementById("refreshOddsText"); const abortController = typeof AbortController === "function" ? new AbortController() : null;
      if (btn) btn.disabled = true; if (txt) txt.textContent = "Refreshing Odds...";
      setSyncStatus("syncing", "Refreshing ML & Odds...", "Odds refresh · scoreboards"); setTerminalProgress(15, "Refreshing ESPN Scoreboard & Core v2 ML/Odds...", true);
      const tStart = nowMs();
      try {
        const { liveHits } = await scoreboardSyncTools.fetchOddsScoreboards();
        setSyncStatus("syncing", "Refreshing ML & Odds: lines...");
        setTerminalProgress(55, "Pulling multi-sportsbook lines (Core v2 /odds)...", true);
        const upcoming = oddsSyncTools.selectGamesForOddsEnrichment(scoresStore.getScores());
        const updatedBooks = await oddsSyncTools.enrichGamesOddsOnly(upcoming);
        mergeSharpProps();
        scoresStore.setLastUpdated(Date.now());
        if (liveHits > 0) {
          scoresStore.setDataSource(`Live ESPN (${liveHits} feeds)`);
          providersStore.setProviderSyncEntry("espnSite", { status: "ok", detail: `${liveHits} feeds` });
        }
        if (updatedBooks > 0) {
          providersStore.setProviderSyncEntry("espnCore", { status: "ok", detail: `${providersStore.getProviders().length}B · ${updatedBooks}G` });
        }
        setSyncStatus("syncing", "Evaluating player props...", "Odds refresh · evaluating props");
        const propsEvalResult = await evaluatePropsForRefresh();
        const { source: evalSource, requests: evalRequests } = publishPropsEval(propsEvalResult);
        buildTeamAndPropFeatureStore(scoresStore.getScores(), propsStore.getProps());
        seedRatingsFromGames(scoresStore.getScores());
        await prewarmDixonColesModels();
        runEspnCalibration({ log: true });
        recordClientOddsSnapshots(scoresStore.getScores());
        if (typeof autoGradeBetLedger === "function") autoGradeBetLedger();
        renderProviderSyncBadge();
        if (state) state.isRefreshing = false;
        setIsRefreshing(false); saveDataCache(); renderAll();
        try { globalThis.autoSyncPlayerStatsFromProps?.(propsStore.getProps(), state); if (settingsStore.getDataSettings().enableEspnStats) { propsHydrationStarted = false; void schedulePropStatsHydration(0, { managed: true }).catch(() => {}); } } catch (_) {}
        try { globalThis.NeonSync?.scheduleSync?.(1500); } catch (_) {}
        const summary = `Last odds refresh ${fmtMs(nowMs() - tStart)} · ${liveHits} feeds · ${updatedBooks} games · props (${propsLabel(evalSource, evalRequests)})`;
        if (state) state.lastSyncSummary = summary;
        setTerminalProgress(100, `ML & Odds refreshed (${liveHits} feeds · ${updatedBooks} games)`, true);
        setSyncStatus("ok", `Odds Updated (${new Date().toLocaleTimeString()})`, summary);
        logTerminal("PARSE", `ML & Odds refresh complete: ${liveHits} scoreboards, ${updatedBooks} multi-book odds lines.`);
      } catch (err) {
        if (abortController) { try { abortController.abort("superseded"); } catch (_) {} }
        persistRefreshCache();
        logTerminal((err && err.name === "AbortError") ? "PARSE" : "WARN", (err && err.name === "AbortError") ? "ML & Odds refresh cancelled (superseded)" : `ML & Odds refresh error: ${err.message}`, (err && err.name === "AbortError") ? "info" : "warn");
        const failSummary = `Last odds refresh failed after ${fmtMs(nowMs() - tStart)}: ${err && err.message ? err.message : err}`;
        if (state) state.lastSyncSummary = failSummary;
        setSyncStatus("warn", "Odds Refresh Error", failSummary);
        setTerminalProgress(100, "Odds refresh interrupted", true);
      } finally {
        if (btn) btn.disabled = false; if (txt) txt.textContent = "Refresh ML & Odds"; if (state) state.isRefreshing = false; setIsRefreshing(false);
      }
    }
    async function ensurePropsEvaluated() {
      if (!state || !state.propsEvalDeferred || getIsRefreshing()) return;
      state.propsEvalDeferred = false;
      if (typeof setSyncStatus === "function") setSyncStatus("syncing", "Evaluating player props...", "Player Props opened · evaluating props");
      try { const res = await evaluatePropsForRefresh(); const { source, requests } = publishPropsEval(res); buildTeamAndPropFeatureStore(scoresStore.getScores(), propsStore.getProps()); const _pc = (typeof globalThis !== "undefined" && globalThis.AppPropClv) || (typeof window !== "undefined" && window.AppPropClv) || null; if (_pc && typeof _pc.observeScores === "function") { try { const _fr = _pc.observeScores([], scoresStore.getScores(), propsStore.getProps(), { includeLive: true, workerUrl: workerUrlOf(), state }); if (_fr && _fr.snapshots && _fr.snapshots.length) _pc.applyFrozenToLedger?.(state, _fr.snapshots); } catch (_) {} } if (typeof saveDataCache === "function") saveDataCache(); renderAll(); if (typeof setPropsSyncBadge === "function") setPropsSyncBadge("ready"); if (typeof logTerminal === "function") logTerminal("MODEL", `Prop model evaluated on demand (${propsLabel(source, requests)}, ${propsStore.getProps().length} rows).`); } catch (err) { if (typeof setPropsSyncBadge === "function") setPropsSyncBadge("ready"); if (typeof logTerminal === "function") logTerminal("WARN", `Props evaluation failed: ${err.message}`, "warn"); }
    }
    async function ensurePropsLoaded() {
      if (!state || getIsRefreshing() || !canDeferProps || state._propsLazyLoading) return state && state._propsLazyLoadPromise;
      if (typeof setPropsSyncBadge === "function") setPropsSyncBadge("loading");
      try { globalThis.AppRenderersMarkets?.beginPropsLoading?.("Loading Player Props"); } catch (_) {}
      const games = Array.isArray(state._deferredPropGames) && state._deferredPropGames.length ? state._deferredPropGames : oddsSyncTools.selectGamesForOddsEnrichment(scoresStore.getScores());
      if (!games.length || !settingsStore.getDataSettings().enableEspnCore) { if (typeof setPropsSyncBadge === "function") setPropsSyncBadge("ready"); return null; }
      state._propsLazyLoading = true;
      state._propsLazyLoadPromise = (async () => { try {
        const live = await oddsSyncTools.fetchPropsForGames(games, (settingsStore.getDataSettings().requestTimeoutMs || 12000), (settingsStore.getDataSettings().maxConcurrency || 6), { onProgress: (done, total, stage) => { try { globalThis.AppRenderersMarkets?.setPropsLoadingProgress?.(done, total, stage || "Loading Player Props"); } catch (_) {} } });
        if (Array.isArray(live) && live.length) propsStore.setProps(mergeRefreshedProps(propsStore.getProps(), live, settingsStore.getSportCat())); mergeSharpProps(); await mergeSbrProps();
        const res = await evaluatePropsForRefresh(); const pub = res ? publishPropsEval(res) : { source: "local", requests: 0 }; buildTeamAndPropFeatureStore(scoresStore.getScores(), propsStore.getProps());
        if (typeof saveDataCache === "function") saveDataCache(); const _pc = (typeof globalThis !== "undefined" && globalThis.AppPropClv) || (typeof window !== "undefined" && window.AppPropClv) || null; if (_pc && typeof _pc.observeScores === "function") { try { const _fr = _pc.observeScores([], scoresStore.getScores(), propsStore.getProps(), { includeLive: true, workerUrl: String((settingsStore.getDataSettings().propsWorkerUrl || settingsStore.getDataSettings().sharpFeedUrl || "")), state }); if (_fr && _fr.snapshots && _fr.snapshots.length) _pc.applyFrozenToLedger?.(state, _fr.snapshots); } catch (_) {} } renderAll(); try { globalThis.AppRenderersMarkets?.completePropsLoading?.(); globalThis.autoSyncPlayerStatsFromProps?.(propsStore.getProps(), state); } catch (_) {} state.propsEvalDeferred = false;
        if (typeof setPropsSyncBadge === "function") setPropsSyncBadge("ready"); if (typeof setTerminalProgress === "function") setTerminalProgress(100, `Player Props loaded (${Array.isArray(live) ? live.length : 0} rows)`, true);
        if (settingsStore.getDataSettings().enableEspnStats) { propsHydrationStarted = false; void schedulePropStatsHydration(0, { managed: true }).catch(() => {}); }
      } catch (err) { if (typeof setPropsSyncBadge === "function") setPropsSyncBadge("ready"); try { globalThis.AppRenderersMarkets?.completePropsLoading?.(); } catch (_) {} if (typeof logTerminal === "function") logTerminal("WARN", `Lazy props load failed: ${err.message}`, "warn"); } finally { state._propsLazyLoading = false; } })();
      return state._propsLazyLoadPromise;
    }
    async function ensureOddsLoaded() {
      if (!state || getIsRefreshing() || !oddsSyncTools || typeof oddsSyncTools.enrichGamesOddsOnly !== "function") return null;
      const missing = oddsSyncTools.selectGamesForOddsEnrichment(scoresStore.getScores(), { all: true }).filter(g => !(Array.isArray(g.allOdds) && g.allOdds.length)).slice(0, 120);
      if (!missing.length) return null; if (typeof setSyncStatus === "function") setSyncStatus("syncing", "Loading remaining odds…", `Fetching odds for ${missing.length} games outside the 48h boot window`);
      try { await oddsSyncTools.enrichGamesOddsOnly(missing); scoresStore.setLastUpdated(Date.now()); renderAll(); if (typeof saveDataCache === "function") saveDataCache(); if (typeof setSyncStatus === "function") setSyncStatus("ok", `Synced (${new Date().toLocaleTimeString()})`, `Loaded remaining odds for ${missing.length} games`); } catch (err) { if (typeof logTerminal === "function") logTerminal("WARN", `Lazy odds load failed: ${err.message}`, "warn"); } return missing.length;
    }
    function initDashboardData(forceRefresh = false) {
      return hydrateTools.initDashboardData(forceRefresh, refreshFromEspn);
    }
    return Object.freeze({ refreshFromEspn, refreshOddsOnly, initDashboardData, getIsRefreshing, ensurePropsEvaluated, ensurePropsHydrated, ensurePropsLoaded, ensureOddsLoaded, schedulePropStatsHydration, mergeRefreshedProps });
  }
  return Object.freeze({ createRefreshTools });
});
