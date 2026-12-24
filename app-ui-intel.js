/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-intel.js — Intelligence Tab Controllers & Event Bindings (UMD)
 *
 * Developer Notes:
 * - Owns user actions for the Intelligence tab: analytics refresh from the
 *   archive, live win-probability fetch, watchlist toggles + browser alert
 *   permission, shadow backtest trigger, archive retention save / prune /
 *   import / export, and keyboard-accessible navigation bindings.
 * - Renderer stays read-only (app-renderers-intel.js); this module mutates
 *   state and calls renderAll().
 * ═══════════════════════════════════════════════════════════════════════ */
// @ts-check
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AppUiIntel = factory();
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  let deps = { renderAll: () => {}, saveDataCache: () => {}, SPORT_CONFIG: {}, ALL_ESPN_LEAGUES: [] };
  let _initialized = false;
  let _loadingLive = {};
  let _busyPrune = false;

  function getState() { return (typeof window !== "undefined" && window.__QUANT_STATE__) || null; }
  function getGlobal(name) {
    try { return (typeof window !== "undefined" && window[name]) || (typeof globalThis !== "undefined" && globalThis[name]) || null; } catch (_) { return null; }
  }
  function setStatus(id, msg) { const el = typeof document !== "undefined" ? document.getElementById(id) : null; if (el) el.textContent = msg; }
  function render() { try { deps.renderAll && deps.renderAll(); } catch (_) {} }
  function saveCache() { try { deps.saveDataCache && deps.saveDataCache(); } catch (_) {} }
  function numOr(v, def) { const n = Number(v); return Number.isFinite(n) ? n : def; }
  function errMsg(err) { return String(err && err.message ? err.message : err); }
  const NOTIFY_PREF_KEY = "sa_watchlist_notify_enabled_v1";
  function readNotifyPref() {
    try { const ls = typeof localStorage !== "undefined" ? localStorage : null; return Boolean(ls && ls.getItem(NOTIFY_PREF_KEY) === "1"); } catch (_) { return false; }
  }
  function writeNotifyPref(enabled) {
    try { const ls = typeof localStorage !== "undefined" ? localStorage : null; if (ls) ls.setItem(NOTIFY_PREF_KEY, enabled ? "1" : "0"); } catch (_) {}
  }
  function notificationPermission() {
    try { return (typeof Notification !== "undefined" && Notification) ? String(Notification.permission || "default") : "unsupported"; } catch (_) { return "unsupported"; }
  }
  function bumpEngine() {
    const QE = getGlobal("QuantEngine");
    if (QE && typeof QE.bumpEngineVersion === "function") QE.bumpEngineVersion();
  }
  function retentionPolicy(state) {
    const r = state?.dataSettings?.archiveRetention || {};
    const clampInt = (v, lo, hi, def) => Math.max(lo, Math.min(hi, Math.floor(numOr(v, def))));
    return { maxAgeDays: clampInt(r.maxAgeDays, 0, 3650, 180), maxRecords: clampInt(r.maxRecords, 0, 1000000, 5000) };
  }

  function applyAnalyticsRecords(records, doBump) {
    const AA = getGlobal("ArchiveAnalytics");
    const state = getState();
    if (!AA || !state) return false;
    const list = Array.isArray(records) ? records : [];
    try {
      if (!list.length) {
        // Never keep deleted calibrations or leadership weights active after the archive empties.
        const hadActive = Boolean(state.intelAnalytics || (Array.isArray(state._archiveRecords) && state._archiveRecords.length) ||
          (typeof AA.getActiveProfile === "function" && AA.getActiveProfile()) ||
          (typeof AA.getActiveLeadership === "function" && AA.getActiveLeadership()));
        if (typeof AA.clearActive === "function") AA.clearActive();
        else {
          if (typeof AA.setActiveProfile === "function") AA.setActiveProfile(null);
          if (typeof AA.setActiveLeadership === "function") AA.setActiveLeadership(null);
        }
        state._archiveRecords = [];
        state.intelAnalytics = null;
        if (hadActive && doBump) bumpEngine();
        return hadActive;
      }
      const profile = typeof AA.refreshActiveProfile === "function" ? AA.refreshActiveProfile(list) : null;
      state._archiveRecords = list;
      state.intelAnalytics = {
        profile: profile || (typeof AA.getActiveProfile === "function" ? AA.getActiveProfile() : null),
        leadership: typeof AA.getActiveLeadership === "function" ? AA.getActiveLeadership() : null,
        sampleRecords: list.length,
        refreshedAt: Date.now()
      };
      // Any active profile/leadership change must invalidate cached engine evaluations.
      if (doBump) bumpEngine();
      return true;
    } catch (_) { return false; }
  }

  async function refreshAnalyticsFromArchive(doRender = true) {
    const OA = getGlobal("OddsArchive");
    const state = getState();
    if (!OA || !state) return null;
    try {
      const records = typeof OA.getRecords === "function" ? await OA.getRecords({ limit: 100000 }) : [];
      // Older browsers may return fewer records than the in-memory cache; keep memory list if IDB is unavailable.
      let list = Array.isArray(records) ? records : [];
      if (!list.length && typeof OA.getMemoryRecords === "function") list = OA.getMemoryRecords() || [];
      const changed = applyAnalyticsRecords(list, true);
      if (changed && doRender) render();
      return state.intelAnalytics;
    } catch (_) { return null; }
  }

  async function refreshQuota(doRender = true) {
    const OA = getGlobal("OddsArchive");
    const state = getState();
    if (!OA || !state || typeof OA.getQuota !== "function") return null;
    try {
      const q = await OA.getQuota(retentionPolicy(state));
      state.intelQuota = q;
      if (doRender) render();
      return q;
    } catch (_) { return null; }
  }

  async function loadLiveEdge(gameId) {
    const state = getState();
    if (!state) return null;
    if (!state.liveEdgeByGame || typeof state.liveEdgeByGame !== "object") state.liveEdgeByGame = {};
    const key = String(gameId);
    if (_loadingLive[key]) return null;
    const game = (state.scores || []).find(g => String(g.id) === key);
    if (!game) { state.liveEdgeByGame[key] = { error: "Game not found in the current score feed." }; render(); return null; }
    const EHO = getGlobal("EspnHistoricalOdds");
    const LE = getGlobal("LiveEdge");
    if (!EHO || typeof EHO.fetchEspnGameSummaryWithFallback !== "function" || !LE || typeof LE.summarizeLiveGame !== "function") {
      state.liveEdgeByGame[key] = { error: "Live edge modules are not loaded." };
      render();
      return null;
    }
    _loadingLive[key] = true;
    try {
      const cfgBySport = deps.SPORT_CONFIG && deps.SPORT_CONFIG[game.sport] ? deps.SPORT_CONFIG[game.sport] : {};
      const cfg = {
        sport: game.espnSport || cfgBySport.sport || game.sport,
        league: game.espnLeague || cfgBySport.league || String(game.league || "").toLowerCase(),
        label: game.league
      };
      const summary = await EHO.fetchEspnGameSummaryWithFallback(game, cfg, 6500);
      if (!summary) {
        state.liveEdgeByGame[key] = { error: "ESPN summary not available (no win-probability feed returned).", gameId: key, generatedAt: Date.now() };
      } else {
        state.liveEdgeByGame[key] = LE.summarizeLiveGame(summary, game, { nowMs: Date.now(), maxAgeMs: 120000 });
      }
    } catch (err) {
      state.liveEdgeByGame[key] = { error: `Live edge fetch failed: ${errMsg(err)}`, gameId: key, generatedAt: Date.now() };
    } finally {
      _loadingLive[key] = false;
      render();
    }
    return state.liveEdgeByGame[key];
  }

  function syncWatchlistAlerts() {
    const state = getState();
    const WA = getGlobal("WatchlistAlerts");
    if (!state || !WA || typeof WA.buildAlerts !== "function") return null;
    let watchlist = Array.isArray(state.watchlist) ? state.watchlist : [];
    if (!watchlist.length && typeof WA.loadWatchlist === "function") {
      try { watchlist = WA.loadWatchlist(); if (watchlist.length) state.watchlist = watchlist; } catch (_) {}
    }
    const res = WA.buildAlerts({
      watchlist, games: state.scores || [], props: state.props || [],
      evaluatedMarkets: state._lastEvaluatedMarkets || [], nowMs: Date.now()
    });
    state._lastAlerts = res.alerts;
    state._lastAlertCounts = res.counts;
    state._lastAlertCount = res.alertCount;
    if (state.intelNotifyEnabled === true && typeof WA.dispatchBrowserNotifications === "function") {
      try { WA.dispatchBrowserNotifications(res.alerts); } catch (_) {}
    }
    return res;
  }

  /** @type {any} */
  let _analyticsTimer = null;
  function noteArchiveActivity() {
    // Coalesce live-poll archive appends into at most one analytics refresh per minute.
    if (_analyticsTimer) return;
    _analyticsTimer = setTimeout(() => {
      _analyticsTimer = null;
      refreshAnalyticsFromArchive(true).catch(() => {});
    }, 60000);
    if (_analyticsTimer && typeof _analyticsTimer.unref === "function") _analyticsTimer.unref();
  }

  function syncWatchButtons() {
    if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
    const state = getState();
    const WA = getGlobal("WatchlistAlerts");
    if (!state || !WA || typeof WA.isWatched !== "function") return;
    document.querySelectorAll(".btn-watch-game").forEach(btn => {
      const id = btn.dataset && btn.dataset.watchGameId;
      if (id !== undefined) btn.textContent = WA.isWatched(state.watchlist, "game", id) ? "Watching" : "Watch Game";
    });
    document.querySelectorAll(".btn-watch-prop").forEach(btn => {
      const id = btn.dataset && btn.dataset.watchPropId;
      if (id !== undefined) btn.textContent = WA.isWatched(state.watchlist, "prop", id) ? "Watching" : "Watch Prop";
    });
  }

  function toggleWatchGame(gameId) {
    const state = getState();
    const WA = getGlobal("WatchlistAlerts");
    if (!state || !WA) return null;
    const game = (state.scores || []).find(g => String(g.id) === String(gameId));
    if (!game) return null;
    const snap = WA.snapshotGame(game);
    if (!snap) return null;
    const res = WA.toggleWatchlist(snap);
    state.watchlist = res.watchlist;
    syncWatchButtons();
    render();
    return res;
  }

  function toggleWatchProp(propId) {
    const state = getState();
    const WA = getGlobal("WatchlistAlerts");
    if (!state || !WA) return null;
    const pools = [...(Array.isArray(state.props) ? state.props : []), ...(Array.isArray(state.betBetterProps) ? state.betBetterProps : [])];
    const prop = pools.find(p => String(p.id) === String(propId));
    if (!prop) return null;
    const snap = WA.snapshotProp(prop);
    if (!snap) return null;
    const res = WA.toggleWatchlist(snap);
    state.watchlist = res.watchlist;
    syncWatchButtons();
    render();
    return res;
  }

  function removeWatchKey(key) {
    const state = getState();
    const WA = getGlobal("WatchlistAlerts");
    if (!state || !WA) return [];
    const list = (Array.isArray(state.watchlist) ? state.watchlist : []).filter(e => `${e.kind}:${e.id}` !== String(key));
    state.watchlist = WA.saveWatchlist(list);
    render();
    return state.watchlist;
  }

  function clearWatchlist() {
    const state = getState();
    const WA = getGlobal("WatchlistAlerts");
    if (!state || !WA) return;
    state.watchlist = WA.saveWatchlist([]);
    render();
  }

  function handleNotifyToggle(checked) {
    const state = getState();
    if (!state) return;
    if (!checked) {
      state.intelNotifyEnabled = false;
      writeNotifyPref(false);
      render();
      return;
    }
    let Notif = null;
    try { Notif = typeof Notification !== "undefined" ? Notification : null; } catch (_) { Notif = null; }
    if (!Notif) {
      state.intelNotifyEnabled = false;
      setStatus("intelWatchlistStatus", "Browser notifications are not available in this browser.");
      render();
      return;
    }
    const finish = (permission) => {
      state.intelNotifyEnabled = permission === "granted";
      writeNotifyPref(state.intelNotifyEnabled);
      setStatus("intelWatchlistStatus", state.intelNotifyEnabled
        ? "Browser alerts enabled for warn/error watchlist alerts (deduped 15 min)."
        : `Browser alert permission is ${permission}; watchlist alerts stay visible on this page.`);
      if (state.intelNotifyEnabled) {
        const WA = getGlobal("WatchlistAlerts");
        if (WA && typeof WA.dispatchBrowserNotifications === "function") {
          try { WA.dispatchBrowserNotifications(state._lastAlerts || []); } catch (_) {}
        }
      }
      render();
    };
    if (Notif.permission === "granted") { finish("granted"); return; }
    if (typeof Notif.requestPermission === "function") {
      try {
        const p = Notif.requestPermission();
        if (p && typeof p.then === "function") p.then(finish).catch(() => finish("denied"));
        else finish(Notif.permission || "denied");
      } catch (_) { finish("denied"); }
    } else finish(Notif.permission || "denied");
  }

  function showExplain(kind, id) {
    const state = getState();
    if (!state) return;
    // Close any open odds/prop modal so the Intelligence attribution is visible.
    if (typeof document !== "undefined") {
      for (const modalId of ["oddsModal", "propModal"]) {
        const m = document.getElementById(modalId);
        if (m && m.classList) { m.classList.add("hidden"); m.classList.remove("flex"); }
      }
    }
    state.intelExplain = { kind: kind === "prop" ? "prop" : "market", id: String(id) };
    state.intelSection = "explain";
    state.activeTab = "intel";
    render();
  }

  function setSection(section) {
    const state = getState();
    if (!state) return;
    state.intelSection = ["market", "models", "live", "watchlist", "explain", "props", "archive", "forward"].includes(section) ? section : "market";
    state.activeTab = "intel";
    render();
  }

  function computeShadowFromBacktest(bt) {
    const MG = getGlobal("ModelGovernance");
    const state = getState();
    if (!MG || !state) return null;
    const btRows = typeof MG.rowsFromBacktest === "function" ? MG.rowsFromBacktest(bt) : [];
    const liveRows = typeof MG.rowsFromLiveState === "function" ? MG.rowsFromLiveState(state) : [];
    const hasPaired = (list) => Array.isArray(list) && list.some(r => r && r.marketHomeProb !== null && r.marketHomeProb !== undefined && r.modelHomeProb !== null && r.modelHomeProb !== undefined);
    const rows = (hasPaired(btRows) || !liveRows.length) ? btRows : liveRows;
    if (!rows.length) return null;
    const res = MG.runShadowChallenge(rows);
    const source = (rows === btRows && btRows.length) ? "backtest" : "live-archive";
    const rowSig = typeof MG.rowsSignature === "function" ? MG.rowsSignature(rows) : `${rows.length}:${rows[0]?.startTimestamp || 0}:${rows[rows.length - 1]?.startTimestamp || 0}`;
    res.__sig = source === "backtest"
      ? `${bt.datasetSignature || `${bt.totalGames}:${bt.bets}:${bt.generatedAt}`}:${rowSig}`
      : `${source}:${rowSig}`;
    res.__source = source;
    state.intelShadowResult = res;
    return res;
  }

  async function runShadow() {
    const state = getState();
    const EHO = getGlobal("EspnHistoricalOdds");
    if (!state || !EHO || typeof EHO.runEspnWalkForwardBacktest !== "function") {
      setStatus("intelModelsStatus", "Backtest module is not loaded.");
      return null;
    }
    setStatus("intelModelsStatus", "Running chronological walk-forward backtest…");
    try {
      const edgeEl = typeof document !== "undefined" ? document.getElementById("selectBacktestMinEdge") : null;
      const minEdge = numOr(edgeEl && edgeEl.value !== "" ? edgeEl.value : 2, 2);
      const worker = typeof window !== "undefined" ? window.QuantWorker : null;
      const bt = worker && typeof worker.walkForwardBacktest === "function"
        ? await worker.walkForwardBacktest({
            games: state.scores || [],
            minEdgePct: minEdge,
            hostState: {
              scores: state.scores || [], props: state.props || [], pregameSnapshots: state.pregameSnapshots || {},
              _archiveRecords: state._archiveRecords || [],
              sharpFeed: state.sharpFeed || null,
              betLedger: state.betLedger || [], settings: state.settings || {}, dataSettings: state.dataSettings || {},
              filters: state.filters || {}, sportCat: state.sportCat || "all"
            }
          })
        : EHO.runEspnWalkForwardBacktest(state.scores || [], minEdge);
      if (!bt) { setStatus("intelModelsStatus", "Backtest returned no result."); return null; }
      if (bt.totalGames > 0) state.backtestResults = bt;
      if (!Array.isArray(bt.evaluatedGames) || !bt.evaluatedGames.length) {
        const liveRows = typeof getGlobal("ModelGovernance")?.rowsFromLiveState === "function"
          ? getGlobal("ModelGovernance").rowsFromLiveState(state) : [];
        if (liveRows.length) {
          const res = computeShadowFromBacktest(bt);
          saveCache();
          render();
          setStatus("intelModelsStatus", `Backtest returned ${bt.totalGames || 0} concluded games; using ${liveRows.length} live/archive paired rows.`);
          return res;
        }
        setStatus("intelModelsStatus", `Backtest has ${bt.totalGames || 0} concluded ESPN games; no labeled rows for shadow testing. Complete games with a saved pregame model probability or run the ESPN walk-forward backtest.`);
        render();
        return null;
      }
      const res = computeShadowFromBacktest(bt);
      saveCache();
      render();
      const paired = res && Number.isFinite(Number(res.totalRows)) ? Number(res.totalRows) : (Number(bt.pairedGames) || 0);
      const sharpPaired = Number.isFinite(Number(bt.sharpPairedGames)) ? Number(bt.sharpPairedGames) : null;
      const splitTxt = res && Number.isFinite(Number(res.trainRows)) && Number.isFinite(Number(res.holdoutRows))
        ? ` (${res.trainRows} train / ${res.holdoutRows} holdout)` : "";
      setStatus("intelModelsStatus", `Backtest complete: ${bt.totalGames || 0} concluded games, ${paired} paired${splitTxt}${sharpPaired !== null ? `, ${sharpPaired} vs Pinnacle close` : ""}, ${bt.bets || 0} bets.`);
      return res;
    } catch (err) {
      setStatus("intelModelsStatus", `Backtest/shadow evaluation failed: ${errMsg(err)}`);
      render();
      return null;
    }
  }

  function saveRetentionFromInputs() {
    const state = getState();
    if (!state) return null;
    const ageEl = document.getElementById("inputArchiveMaxAgeDays");
    const recEl = document.getElementById("inputArchiveMaxRecords");
    const autoEl = document.getElementById("chkArchiveAutoPrune");
    const maxAgeDays = Math.max(0, Math.min(3650, Math.floor(numOr(ageEl?.value, 180))));
    const maxRecords = Math.max(0, Math.min(1000000, Math.floor(numOr(recEl?.value, 5000))));
    state.dataSettings.archiveRetention = { maxAgeDays, maxRecords };
    if (autoEl) state.dataSettings.archiveAutoPrune = Boolean(autoEl.checked);
    saveCache();
    setStatus("intelArchiveStatus", `Retention saved: max ${maxAgeDays || "∞"} days, max ${maxRecords || "∞"} records, auto-prune ${state.dataSettings.archiveAutoPrune ? "on" : "off"}.`);
    refreshQuota(false).then(() => render());
    return state.dataSettings.archiveRetention;
  }

  async function pruneArchiveNow() {
    const state = getState();
    const OA = getGlobal("OddsArchive");
    if (!state || !OA || typeof OA.pruneArchive !== "function") { setStatus("intelArchiveStatus", "Odds archive module is not loaded."); return null; }
    if (_busyPrune) return null;
    _busyPrune = true;
    setStatus("intelArchiveStatus", "Pruning archive…");
    try {
      const policy = retentionPolicy(state);
      const res = await OA.pruneArchive({ maxAgeDays: policy.maxAgeDays, maxRecords: policy.maxRecords });
      setStatus("intelArchiveStatus", res.removed > 0
        ? `Pruned ${res.removed} record(s) (${res.removedByAge} by age, ${res.removedByCount} by cap); ${res.remaining} remain.`
        : `Nothing to prune (${res.scanned} scanned, ${res.remaining} remain within policy).`);
      await refreshAnalyticsFromArchive(false);
      await refreshQuota(false);
      saveCache();
      render();
      return res;
    } catch (err) {
      setStatus("intelArchiveStatus", `Prune failed: ${errMsg(err)}`);
      return null;
    } finally { _busyPrune = false; }
  }

  async function importArchivePayload(payload) {
    const state = getState();
    const OA = getGlobal("OddsArchive");
    if (!state || !OA || typeof OA.importArchive !== "function") { setStatus("intelArchiveStatus", "Odds archive module is not loaded."); return null; }
    if (!payload || (typeof payload !== "object")) { setStatus("intelArchiveStatus", "Import failed: file is not a JSON archive object or record array."); return null; }
    try {
      const added = OA.importArchive(payload);
      const info = typeof OA.getLastImportResult === "function" ? OA.getLastImportResult() : null;
      setStatus("intelArchiveStatus", `Imported ${added} new record(s)${info ? ` · ${info.rejected} rejected · ${info.total} in file` : ""}.${info && info.rejected ? " Invalid rows were skipped by schema/id/timestamp validation." : ""}`);
      await refreshAnalyticsFromArchive(false);
      await refreshQuota(false);
      saveCache();
      render();
      return added;
    } catch (err) {
      setStatus("intelArchiveStatus", `Import failed: ${errMsg(err)}`);
      return null;
    }
  }

  async function handleImportFile(file) {
    if (!file || typeof file.text !== "function") { setStatus("intelArchiveStatus", "Import failed: no file selected."); return null; }
    setStatus("intelArchiveStatus", `Reading ${file.name || "archive file"}…`);
    try {
      const text = await file.text();
      let parsed = null;
      try { parsed = JSON.parse(text); } catch (_) { setStatus("intelArchiveStatus", "Import failed: invalid JSON."); return null; }
      return await importArchivePayload(parsed);
    } catch (err) {
      setStatus("intelArchiveStatus", `Import failed: ${errMsg(err)}`);
      return null;
    }
  }

  function exportArchiveJson() {
    const OA = getGlobal("OddsArchive");
    if (!OA || typeof OA.exportArchive !== "function") return null;
    return OA.exportArchive().then(data => {
      try {
        const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `odds-archive-${new Date().toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 1000);
      } catch (_) {}
      setStatus("intelArchiveStatus", `Exported ${data && Array.isArray(data.records) ? data.records.length : 0} archive record(s).`);
      return data;
    }).catch(err => { setStatus("intelArchiveStatus", `Export failed: ${errMsg(err)}`); return null; });
  }

  function bindEvents() {
    if (typeof document === "undefined") return;
    const tabIntel = document.getElementById("tab-intel");
    tabIntel?.addEventListener("click", (e) => {
      const target = e.target;
      if (!target || typeof target.closest !== "function") return;
      const sub = target.closest("[data-intel-section]");
      if (sub && sub.dataset && sub.dataset.intelSection) { setSection(sub.dataset.intelSection); return; }
      const liveBtn = target.closest("[data-live-edge-game-id]");
      if (liveBtn) { e.stopPropagation(); loadLiveEdge(liveBtn.dataset.liveEdgeGameId); return; }
      const rmBtn = target.closest("[data-watch-remove-key]");
      if (rmBtn) { removeWatchKey(rmBtn.dataset.watchRemoveKey); return; }
      if (target.closest("#btnWatchClearAll")) { clearWatchlist(); return; }
      if (target.closest("#btnRunShadowEval")) { runShadow(); return; }
      if (target.closest("#btnSaveArchiveRetention")) { saveRetentionFromInputs(); return; }
      if (target.closest("#btnIntelPruneArchive")) { pruneArchiveNow(); return; }
      if (target.closest("#btnRefreshQuota")) { refreshQuota(true); return; }
      if (target.closest("#btnIntelImportArchive")) { document.getElementById("fileIntelArchiveImport")?.click(); return; }
      if (target.closest("#btnIntelExportArchive")) { exportArchiveJson(); return; }
    });
    document.getElementById("tab-intel")?.addEventListener("change", (e) => {
      const t = e.target;
      if (!t) return;
      if (t.id === "chkIntelNotify") { handleNotifyToggle(Boolean(t.checked)); return; }
      if (t.id === "chkArchiveAutoPrune") {
        const state = getState();
        if (state) {
          state.dataSettings.archiveAutoPrune = Boolean(t.checked);
          saveCache();
          setStatus("intelArchiveStatus", `Auto-prune after archive sync ${t.checked ? "enabled" : "disabled"}.`);
        }
      }
    });
    document.getElementById("fileIntelArchiveImport")?.addEventListener("change", async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try { await handleImportFile(file); } finally { try { e.target.value = ""; } catch (_) {} }
    });

    document.getElementById("oddsModalBody")?.addEventListener("click", (e) => {
      const t = e.target;
      if (!t || typeof t.closest !== "function") return;
      const watch = t.closest(".btn-watch-game");
      if (watch && watch.dataset.watchGameId) { e.stopPropagation(); toggleWatchGame(watch.dataset.watchGameId); return; }
      const why = t.closest(".btn-explain-market");
      if (why && why.dataset.explainGameId) { e.stopPropagation(); showExplain("market", why.dataset.explainGameId); }
    });
    document.getElementById("propModalBody")?.addEventListener("click", (e) => {
      const t = e.target;
      if (!t || typeof t.closest !== "function") return;
      const watch = t.closest(".btn-watch-prop");
      if (watch && watch.dataset.watchPropId) { e.stopPropagation(); toggleWatchProp(watch.dataset.watchPropId); return; }
      const why = t.closest(".btn-explain-prop");
      if (why && why.dataset.explainPropId) { e.stopPropagation(); showExplain("prop", why.dataset.explainPropId); }
    });

    // Mobile bottom navigation.
    if (typeof document.querySelectorAll === "function") {
      document.querySelectorAll("#mobileBottomNav [data-mobile-tab]").forEach(btn => btn.addEventListener("click", () => {
        const state = getState();
        if (!state) return;
        state.activeTab = btn.dataset.mobileTab || "markets";
        if (state.activeTab === "golf" && state.sportCat !== "golf") state.sportCat = "golf";
        render();
      }));
      // Keyboard roving on the main tab bar (ArrowLeft/ArrowRight/Home/End).
      const tabs = Array.from(document.querySelectorAll("nav[aria-label='Dashboard sections'] .nav-tab"));
      tabs.forEach((btn, idx) => btn.addEventListener("keydown", (e) => {
        let next = -1;
        if (e.key === "ArrowRight") next = (idx + 1) % tabs.length;
        else if (e.key === "ArrowLeft") next = (idx - 1 + tabs.length) % tabs.length;
        else if (e.key === "Home") next = 0;
        else if (e.key === "End") next = tabs.length - 1;
        if (next >= 0) {
          e.preventDefault();
          const target = tabs[next];
          if (target && typeof target.focus === "function") target.focus();
          if (target) target.click();
        }
      }));
    }
  }

  async function init(context) {
    deps = Object.assign({}, deps, context || {});
    const state = getState();
    if (!state) return;
    if (!state.liveEdgeByGame || typeof state.liveEdgeByGame !== "object") state.liveEdgeByGame = {};
    state.intelSection = state.intelSection || "market";
    state._lastEvaluatedMarkets = Array.isArray(state._lastEvaluatedMarkets) ? state._lastEvaluatedMarkets : [];
    const WA = getGlobal("WatchlistAlerts");
    if (WA && typeof WA.loadWatchlist === "function") {
      try { state.watchlist = WA.loadWatchlist(); } catch (_) { state.watchlist = Array.isArray(state.watchlist) ? state.watchlist : []; }
    }
    state.intelNotifyEnabled = readNotifyPref() && notificationPermission() === "granted";
    // Synchronous bootstrap from in-memory records (bundled seed / fresh sync) so
    // the first engine evaluation already uses the fitted de-vig and leadership.
    const OA = getGlobal("OddsArchive");
    try {
      const mem = OA && typeof OA.getMemoryRecords === "function" ? OA.getMemoryRecords() : [];
      if (mem && mem.length) applyAnalyticsRecords(mem, false);
    } catch (_) {}
    if (!_initialized) { bindEvents(); _initialized = true; }
    // Then hydrate any IndexedDB-persisted archive records and quota asynchronously.
    refreshAnalyticsFromArchive(false).then(changed => {
      if (changed) {
        const QE = getGlobal("QuantEngine");
        if (QE && typeof QE.bumpEngineVersion === "function") QE.bumpEngineVersion();
        render();
      }
    }).catch(() => {});
    refreshQuota(false).catch(() => {});
  }

  return Object.freeze({
    init, bindEvents, showExplain, setSection, loadLiveEdge, toggleWatchGame, toggleWatchProp, syncWatchButtons,
    syncWatchlistAlerts, noteArchiveActivity,
    removeWatchKey, clearWatchlist, handleNotifyToggle, refreshAnalyticsFromArchive, refreshQuota,
    runShadow, saveRetentionFromInputs, pruneArchiveNow, importArchivePayload, handleImportFile, exportArchiveJson
  });
});
