/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-sync-center.js — Live Sync Health & SBR Passphrase Sync (UMD)
 *
 * Developer Notes:
 * - Fetches /v1/health from the sharp Worker and Sportsdataverse worker
 *   so the Data Providers panel can show real
 *   source and database sync state.
 * - Sync SBR opens an in-page passphrase prompt with a Skip button and a
 *   15 second auto-skip timeout. A passphrase is kept in memory and sent
 *   only to the configured SBR Worker proxy.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiSyncCenter = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const SBR_PASS_TIMEOUT_MS = 15000;
  const HEALTH_RETRY_DELAY_MS = 2000;

  function createSyncCenter(ctx) {
    const { state, sbrOdds, aggregateMultiBookProviders, isGameConcluded,
      runWithRequestSlot, renderAll, renderDataSourcesTab,
      renderProviderSyncBadge, logTerminal, queueSecretPersistence, idbWriteSbrSnapshot
    } = ctx;

    function serviceRoot(raw) {
      const text = String(raw || "").trim();
      if (!text) return "";
      try {
        const u = new URL(text);
        if (u.protocol !== "http:" && u.protocol !== "https:") return "";
        const path = u.pathname.replace(/\/(v1\/sharp-feed|v1\/props\/evaluate|sbr)\/?$/i, "").replace(/\/+$/, "");
        return u.origin + path;
      } catch (_) { return ""; }
    }

    async function getJson(url, timeoutMs = 5000) {
      if (typeof fetch !== "function") throw new Error("fetch unavailable");
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort("timeout"), timeoutMs) : null;
      try {
        const res = await fetch(url, { method: "GET", headers: { accept: "application/json" }, signal: ctrl ? ctrl.signal : undefined });
        if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : "?"}`);
        return await res.json();
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    // Retry a failed health ping once after 2s so a transient timeout does not
    // flip the mirror to WARN while the next collector tick is healthy.
    async function getJsonWithRetry(url, key, errors, timeoutMs = 5000) {
      try {
        return await getJson(url, timeoutMs);
      } catch (firstErr) {
        await new Promise(resolve => setTimeout(resolve, HEALTH_RETRY_DELAY_MS));
        try {
          return await getJson(url, timeoutMs);
        } catch (secondErr) {
          const msg = secondErr && secondErr.message ? secondErr.message : String(secondErr);
          errors.push(`${key}: ${msg}`);
          return null;
        }
      }
    }

    // Circuit breaker: backoff 30s -> 5min for offline optional mirrors; reset on healthy check.
    let healthFailures = 0;
    let healthBackoffUntil = 0;
    let lastHealthLogSig = "";
    async function refreshSyncHealth() {
      const nowCheck = Date.now();
      if (healthBackoffUntil > nowCheck && state.syncHealth && state.syncHealth.checkedAt) {
        return state.syncHealth;
      }
      const settings = state.dataSettings || {};
      const workerBase = serviceRoot(settings.sharpFeedUrl);
      const dvBase = serviceRoot(settings.sportsdataverseUrl);
      const prev = state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {};
      const errors = [];
      const grab = async (base, key) => {
        if (!base) return null;
        return getJsonWithRetry(`${base}/v1/health`, key, errors);
      };
      const [worker, dv] = await Promise.all([
        grab(workerBase, "sharp worker"),
        grab(dvBase, "sportsdataverse")
      ]);
      const workerOk = Boolean(worker && worker.ok !== false && (!worker.lastRun || worker.lastRun.ok !== false));
      const sharpEvents = Array.isArray(state.sharpFeed?.events) ? state.sharpFeed.events : [];
      const feedFresh = Number(state.sharpFeed?.freshCount);
      const feedTransitions = Number(state.sharpFeed?.transitionCount);
      const sharpHealth = (typeof globalThis !== "undefined" && globalThis.StatsUtils && typeof globalThis.StatsUtils.computeSharpHealth === "function")
        ? globalThis.StatsUtils.computeSharpHealth({ worker, events: sharpEvents, freshCount: Number.isFinite(feedFresh) ? feedFresh : undefined, transitionCount: Number.isFinite(feedTransitions) ? feedTransitions : undefined, feedStatus: state.providerSync?.sharpFeed?.status || "", nowMs: Date.now() })
        : { status: (workerOk && sharpEvents.length) ? "ok" : "warn", code: (workerOk && sharpEvents.length) ? "OK" : "WARN", freshCount: sharpEvents.length, eventCount: sharpEvents.length, transitions: 0, reasons: sharpEvents.length ? [] : ["0 fresh quotes"] };
      const sharpOk = sharpHealth.status === "ok" || String(sharpHealth.code || "").toUpperCase() === "OK";
      const degraded = !sharpOk || errors.length > 0;
      if (degraded) { healthFailures += 1; healthBackoffUntil = Date.now() + Math.min(5 * 60 * 1000, 30 * 1000 * Math.pow(2, Math.min(6, healthFailures - 1))); }
      else { healthFailures = 0; healthBackoffUntil = 0; }
      state.syncHealth = { ...prev, checkedAt: Date.now(), worker, dataverse: dv, errors, sharp: sharpHealth, degraded, backoffUntil: healthBackoffUntil };
      const shouldWarn = !sharpOk;
      const logSig = `${shouldWarn ? "warn" : "ok"}|${worker ? "w" : "-"}|${dv ? "d" : "-"}|${sharpHealth.code}|${healthFailures}`;
      if (logSig !== lastHealthLogSig || !shouldWarn) {
        lastHealthLogSig = logSig;
        logTerminal(shouldWarn ? "WARN" : "SYNC",
          shouldWarn
            ? `Sharp sources degraded${worker ? "" : " · Worker unavailable"}; using local CLV & odds archive + ESPN consensus fallback. Next health check in ${Math.round((healthBackoffUntil - Date.now()) / 1000)}s.`
            : `Sync health OK: worker ok, sharp feed ${sharpHealth.code}, sportsdataverse ${dv ? "ok" : "unavailable"}.`,
          shouldWarn ? "warn" : "info");
      }
      if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      if (typeof renderDataSourcesTab === "function") renderDataSourcesTab();
      return state.syncHealth;
    }
    let activePrompt = null;
    let sbrSyncBusy = false;
    function promptForSbrPassphrase() {
      if (activePrompt) return activePrompt;
      activePrompt = new Promise((resolve) => {
        const modal = document.getElementById("sbrPassModal"), input = document.getElementById("sbrPassInput"), syncBtn = document.getElementById("btnSbrPassSync"), skipBtn = document.getElementById("btnSbrPassSkip"), countdown = document.getElementById("sbrPassCountdown"), mainBtn = document.getElementById("btnSyncSbr");
        let remaining = Math.ceil(SBR_PASS_TIMEOUT_MS / 1000), finished = false, timeoutId = null, countdownId = null;
        const onBackdrop = (ev) => { if (ev && ev.target === modal) finish(null, "skip"); };
        const cleanup = () => {
          if (timeoutId) clearTimeout(timeoutId); if (countdownId) clearInterval(countdownId);
          timeoutId = null; countdownId = null;
          if (modal) { modal.classList.add("hidden"); modal.classList.remove("flex"); modal.removeEventListener("click", onBackdrop); }
          if (input) { input.value = ""; input.removeEventListener("keydown", onKey); }
          if (syncBtn) syncBtn.removeEventListener("click", onSubmit);
          if (skipBtn) skipBtn.removeEventListener("click", onSkip);
          if (mainBtn) mainBtn.disabled = false;
          activePrompt = null;
        };
        const finish = (value, skipped) => { if (finished) return; finished = true; cleanup(); resolve({ value, skipped: skipped || "" }); };
        const updateCountdown = () => { if (countdown) countdown.textContent = `Skips automatically in ${remaining}s`; };
        const onSubmit = () => finish(String(input && input.value || "").trim(), "");
        const onSkip = () => finish(null, "skip");
        const onKey = (ev) => { if (!ev) return; if (ev.key === "Escape") finish(null, "skip"); else if (ev.key === "Enter") { if (typeof ev.preventDefault === "function") ev.preventDefault(); onSubmit(); } };
        if (modal) { modal.classList.remove("hidden"); modal.classList.add("flex"); }
        if (input) { input.value = ""; input.type = "password"; try { input.focus(); } catch (_) {} }
        if (mainBtn) mainBtn.disabled = true;
        updateCountdown();
        timeoutId = setTimeout(() => finish(null, "timeout"), SBR_PASS_TIMEOUT_MS);
        countdownId = setInterval(() => { remaining -= 1; if (remaining <= 0) { remaining = 0; updateCountdown(); finish(null, "timeout"); return; } updateCountdown(); }, 1000);
        if (input) input.addEventListener("keydown", onKey);
        if (syncBtn) syncBtn.addEventListener("click", onSubmit);
        if (skipBtn) skipBtn.addEventListener("click", onSkip);
        if (modal) modal.addEventListener("click", onBackdrop);
      });
      return activePrompt;
    }

    async function syncSbrNow() {
      const fb = document.getElementById("sbrSyncFeedback");
      const setFeedback = (msg) => { if (fb) fb.textContent = String(msg || ""); };
      if (sbrSyncBusy) { setFeedback("SBR sync is already running."); return null; }
      const so = sbrOdds || (typeof window !== "undefined" && window.SbrOdds) || (typeof globalThis !== "undefined" && globalThis.SbrOdds) || null;
      // Public Render worker endpoints are always tried first with zero passphrase prompt.
      if (so && typeof so.fetchSbrBundle === "function") {
        sbrSyncBusy = true;
        try {
          state.providerSync = state.providerSync || {};
          state.providerSync.sbrWorker = { status: "syncing", detail: "Fetching Render worker bundle..." };
          if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
          if (typeof renderDataSourcesTab === "function") renderDataSourcesTab();
          setFeedback("Trying SBR Render worker endpoints (odds, props, models)...");
          let bundle = null;
          try { bundle = await so.fetchSbrBundle({ ...(state.dataSettings || {}), enableSbr: true }, { fetch: typeof fetch === "function" ? fetch : null }); } catch (_) { bundle = null; }
          const counts = bundle && bundle.counts ? bundle.counts : { odds: 0, props: 0, models: 0, droppedMalformed: 0 };
          const totalRows = (Number(counts.odds) || 0) + (Number(counts.props) || 0) + (Number(counts.models) || 0);
          if (bundle && (Number(bundle.okCount) > 0 || bundle.status === "Synced") && totalRows > 0) {
            let applied = { matched: 0, updated: 0, props: [] };
            try {
              if (typeof so.applySbrSnapshot === "function") applied = so.applySbrSnapshot({ ...bundle, fetchedAt: bundle.fetchedAt }, Array.isArray(state.scores) ? state.scores : [], { aggregateMultiBookProviders });
            } catch (_) {}
            if (Array.isArray(applied.props) && applied.props.length) {
              const byId = new Map((Array.isArray(state.props) ? state.props : []).filter(Boolean).map(p => [p.id, p]));
              for (const p of applied.props) if (p && p.id) byId.set(p.id, p);
              state.props = Array.from(byId.values());
            }
            const sum = so.summarizeSbrBundle ? so.summarizeSbrBundle(bundle, applied) : { counts, endpointStatuses: {}, endpointText: "", status: String(bundle.status || "Synced"), detail: `Synced · matched ${Number(applied.matched) || 0}`, timingMs: 0, fetchedAt: Date.now() };
            const fetchedAt = sum.fetchedAt;
            state.providerSync.sbrWorker = { status: sum.status === "Synced" ? "ok" : "warn", detail: sum.detail };
            state._lastSbrManualAt = Date.now();
            state.syncHealth = { ...(state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {}), sbrSyncedAt: fetchedAt, sbrResult: { ok: true, status: sum.status, matched: sum.matched, updated: Number(applied.updated) || 0, requests: 3, counts: sum.counts, endpointStatuses: sum.endpointStatuses, timingMs: sum.timingMs, fetchedAt, droppedMalformed: Number(sum.counts.droppedMalformed) || 0, cached: false } };
            state.sbrSnapshot = { fetchedAt, status: sum.status, counts: sum.counts, endpointStatuses: sum.endpointStatuses, cached: false };
            if (typeof idbWriteSbrSnapshot === "function") { try { await idbWriteSbrSnapshot({ fetchedAt, status: sum.status, odds: bundle.odds || [], props: bundle.props || [], models: bundle.models || [], counts: sum.counts, endpointStatuses: sum.endpointStatuses }); } catch (_) {} }
            setFeedback(`Synced ${Number(sum.counts.odds) || 0} odds, ${Number(sum.counts.props) || 0} props, ${Number(sum.counts.models) || 0} models in ${sum.timingMs} ms (${sum.endpointText})`);
            logTerminal("RES", `SBR sync complete: ${sum.detail}.`);
            if (typeof renderAll === "function") { try { renderAll(); } catch (_) {} }
            if (typeof renderDataSourcesTab === "function") { try { renderDataSourcesTab(); } catch (_) {} }
            if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
            return { ok: true, detail: sum.detail, stats: bundle };
          }
        } finally {
          sbrSyncBusy = false;
        }
      }
      const savedToken = String(state.dataSettings?.sbrProxyToken || "").trim();
      let pass = savedToken;
      let skipped = "";
      if (!pass) {
        setFeedback("SBR passphrase prompt open. Enter the passphrase, choose Skip SBR Sync, or wait 15 seconds.");
        const promptResult = await promptForSbrPassphrase();
        skipped = String(promptResult && promptResult.skipped || "");
        if (skipped === "timeout") {
          setFeedback("SBR sync skipped: passphrase prompt timed out after 15 seconds. You can continue without SBR.");
          logTerminal("SYNC", "SBR sync skipped: passphrase prompt timed out after 15 seconds.", "info");
          return null;
        }
        if (skipped === "skip") {
          setFeedback("SBR sync skipped. You can continue without SBR.");
          logTerminal("SYNC", "SBR sync skipped by user.", "info");
          return null;
        }
        pass = String(promptResult && promptResult.value || "").trim();
        if (!pass) {
          setFeedback("SBR sync skipped: no passphrase entered.");
          return null;
        }
      }
      if (!so || typeof so.enrichGamesWithSbrOdds !== "function") {
        setFeedback("SBR module unavailable.");
        return null;
      }
      sbrSyncBusy = true;
      state._lastSbrManualAt = Date.now();
      try {
      state.providerSync = state.providerSync || {};
      state.providerSync.sbrWorker = { status: "syncing", detail: "Syncing SBR odds..." };
      if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      if (typeof renderDataSourcesTab === "function") renderDataSourcesTab();
      setFeedback("Syncing SBR odds...");
      const candidateSettings = { ...(state.dataSettings || {}), enableSbr: true, sbrProxyToken: pass };
      let stats = null;
      try { stats = await sbrOdds.enrichGamesWithSbrOdds(Array.isArray(state.scores) ? state.scores : [], candidateSettings, { aggregateMultiBookProviders, isGameConcluded, log: logTerminal, runWithRequestSlot: typeof runWithRequestSlot === "function" ? runWithRequestSlot : undefined }); }
      catch (err) { stats = { ok: false, errors: 1, error: err && err.message ? err.message : String(err) }; }
      const ok = Boolean(stats && stats.ok && !stats.error && stats.skipped !== "disabled");
      const matched = Number(stats && stats.matched) || 0, updated = Number(stats && stats.updated) || 0, requests = Number(stats && stats.requests) || 0;
      const skippedResult = stats && stats.skipped ? String(stats.skipped) : "";
      let status = ok && (matched > 0 || updated > 0) ? "ok" : "warn";
      const validated = ok && (matched > 0 || updated > 0 || requests > 0);
      let persisted = true;
      if (validated) {
        state.dataSettings = state.dataSettings || {};
        state.dataSettings.enableSbr = true; state.dataSettings.sbrProxyToken = pass;
        const enableEl = document.getElementById("dsEnableSbr"), tokenEl = document.getElementById("dsSbrToken");
        if (enableEl) enableEl.checked = true;
        if (tokenEl) { tokenEl.value = pass; tokenEl.type = "password"; }
        if (typeof queueSecretPersistence === "function") { try { persisted = (await queueSecretPersistence({ unlockTyped: true })) !== false; } catch (_) { persisted = false; } }
      }
      const rawErrorText = stats && stats.error ? String(stats.error) : "";
      const rejectedToken = /\b401\b|\b403\b|unauthori[sz]ed|forbidden/i.test(rawErrorText);
      const errorText = rawErrorText ? (rejectedToken ? `: Invalid or rejected SBR proxy token (${rawErrorText})` : `: ${rawErrorText}`) : "";
      const detail = !ok ? `Sync failed${errorText}` : skippedResult ? `No sync (${skippedResult})` : `${matched} matched · ${updated} updated · ${requests} calls`;
      const detailWithPersist = persisted ? detail : `${detail} · passphrase not saved`;
      if (!persisted) status = "warn";
      state.providerSync.sbrWorker = { status, detail: detailWithPersist };
      state._lastSbrManualAt = Date.now(); state.sbrSnapshot = null;
      state.syncHealth = { ...(state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {}), sbrSyncedAt: Date.now(), sbrResult: { ok, matched, updated, requests, skipped: skippedResult, error: stats && stats.error ? String(stats.error) : "" } };
      if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      logTerminal(status === "ok" ? "RES" : "WARN", `SBR sync ${ok ? "finished" : "failed"}: ${detailWithPersist}.`, status === "ok" ? undefined : "warn");
      setFeedback(!ok
        ? `SBR sync failed: ${detail}.${validated ? "" : " The passphrase was not saved. Cached snapshot kept."}`
        : (persisted ? `SBR sync complete: ${detail}.` : `SBR sync complete, but the passphrase could not be saved in this browser: ${detail}.`));
      if (typeof renderAll === "function") { try { renderAll(); } catch (_) {} }
      if (typeof renderDataSourcesTab === "function") { try { renderDataSourcesTab(); } catch (_) {} }
      return { ok, detail: detailWithPersist, stats };
      } finally {
        sbrSyncBusy = false;
      }
    }

    function bindSyncCenter() {
      const syncBtn = document.getElementById("btnSyncSbr");
      if (syncBtn) syncBtn.addEventListener("click", () => { void syncSbrNow(); });
      const healthBtn = document.getElementById("btnRefreshSyncHealth");
      if (healthBtn) healthBtn.addEventListener("click", () => { void refreshSyncHealth(); });
      const sourcesTab = document.getElementById("navTab-sources");
      if (sourcesTab) sourcesTab.addEventListener("click", () => { void refreshSyncHealth(); });
    }

    return Object.freeze({ refreshSyncHealth, syncSbrNow, bindSyncCenter, HEALTH_RETRY_DELAY_MS });
  }

  return Object.freeze({ createSyncCenter, SBR_PASS_TIMEOUT_MS });
});
