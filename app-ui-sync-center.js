/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-sync-center.js — Live Sync Health & SBR Passphrase Sync (UMD)
 *
 * Developer Notes:
 * - Fetches /v1/health from the sharp Worker, Fly sharp mirror and
 *   Sportsdataverse worker so the Data Providers panel can show real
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
    const {
      state, sbrOdds, aggregateMultiBookProviders, isGameConcluded,
      runWithRequestSlot, renderAll, renderDataSourcesTab,
      renderProviderSyncBadge, logTerminal, queueSecretPersistence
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
      const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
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
      const feedSource = serviceRoot(state.sharpFeed && state.sharpFeed.source);
      const flyBase = feedSource && feedSource !== workerBase ? feedSource : "https://sportsdata-sharp-fallback.fly.dev";
      const dvBase = serviceRoot(settings.sportsdataverseUrl);
      const prev = state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {};
      const errors = [];
      const grab = async (base, key) => {
        if (!base) return null;
        return getJsonWithRetry(`${base}/v1/health`, key, errors);
      };
      const [worker, flyDirect, dv] = await Promise.all([
        grab(workerBase, "sharp worker"),
        flyBase !== workerBase ? grab(flyBase, "fly mirror") : Promise.resolve(null),
        grab(dvBase, "sportsdataverse")
      ]);
      const mirror = worker && worker.sharpMirror && typeof worker.sharpMirror === "object" ? worker.sharpMirror : null;
      const fly = flyDirect || (mirror ? {
        ok: mirror.active !== false && mirror.ok !== false, service: mirror.service, generatedAt: mirror.generatedAt,
        lastRun: mirror.lastRun || null, storage: mirror.storage || "sqlite", viaWorker: true
      } : null);
      const flyLastRunOk = Boolean(fly && fly.ok !== false && (!fly.lastRun || fly.lastRun.ok !== false));
      const sharpEvents = Array.isArray(state.sharpFeed?.events) ? state.sharpFeed.events : [];
      const feedFresh = Number(state.sharpFeed?.freshCount);
      const feedTransitions = Number(state.sharpFeed?.transitionCount);
      const sharpHealth = (typeof globalThis !== "undefined" && globalThis.StatsUtils && typeof globalThis.StatsUtils.computeSharpHealth === "function")
        ? globalThis.StatsUtils.computeSharpHealth({ fly, worker, events: sharpEvents, freshCount: Number.isFinite(feedFresh) ? feedFresh : undefined, transitionCount: Number.isFinite(feedTransitions) ? feedTransitions : undefined, feedStatus: state.providerSync?.sharpFeed?.status || "", nowMs: Date.now() })
        : { status: (flyLastRunOk && sharpEvents.length) ? "ok" : "warn", code: (flyLastRunOk && sharpEvents.length) ? "OK" : "WARN", freshCount: sharpEvents.length, eventCount: sharpEvents.length, transitions: 0, reasons: sharpEvents.length ? [] : ["0 fresh quotes"] };
      const degraded = !worker || !flyLastRunOk || errors.length > 0 || sharpHealth.status !== "ok";
      if (degraded) { healthFailures += 1; healthBackoffUntil = Date.now() + Math.min(5 * 60 * 1000, 30 * 1000 * Math.pow(2, Math.min(6, healthFailures - 1))); }
      else { healthFailures = 0; healthBackoffUntil = 0; }
      state.syncHealth = { ...prev, checkedAt: Date.now(), worker, fly, dataverse: dv, errors, sharp: sharpHealth, degraded, backoffUntil: healthBackoffUntil };
      const sharpOk = sharpHealth.status === "ok";
      const logSig = `${degraded ? "warn" : "ok"}|${worker ? "w" : "-"}|${flyLastRunOk ? "f" : "-"}|${dv ? "d" : "-"}|${sharpHealth.code}|${healthFailures}`;
      if (logSig !== lastHealthLogSig || !degraded) {
        lastHealthLogSig = logSig;
        logTerminal(errors.length || !sharpOk || (fly && !flyLastRunOk) ? "WARN" : "SYNC",
          degraded
            ? `Sharp sources degraded${worker ? "" : " · Worker unavailable"}${flyLastRunOk ? "" : " · Fly mirror unavailable"}; using local CLV & odds archive + ESPN consensus fallback. Next health check in ${Math.round((healthBackoffUntil - Date.now()) / 1000)}s.`
            : `Sync health OK: worker ok, sharp mirror ${sharpHealth.code}, sportsdataverse ${dv ? "ok" : "unavailable"}.`,
          degraded ? "warn" : "info");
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
        const modal = document.getElementById("sbrPassModal");
        const input = document.getElementById("sbrPassInput");
        const syncBtn = document.getElementById("btnSbrPassSync");
        const skipBtn = document.getElementById("btnSbrPassSkip");
        const countdown = document.getElementById("sbrPassCountdown");
        const mainBtn = document.getElementById("btnSyncSbr");
        let remaining = Math.ceil(SBR_PASS_TIMEOUT_MS / 1000);
        let finished = false;
        let timeoutId = null;
        let countdownId = null;
        const cleanup = () => {
          if (timeoutId) clearTimeout(timeoutId);
          if (countdownId) clearInterval(countdownId);
          timeoutId = null;
          countdownId = null;
          if (modal) { modal.classList.add("hidden"); modal.classList.remove("flex"); }
          if (input) {
            input.value = "";
            input.removeEventListener("keydown", onKey);
          }
          if (syncBtn) syncBtn.removeEventListener("click", onSubmit);
          if (skipBtn) skipBtn.removeEventListener("click", onSkip);
          if (mainBtn) mainBtn.disabled = false;
          activePrompt = null;
        };
        const finish = (value, skipped) => {
          if (finished) return;
          finished = true;
          cleanup();
          resolve({ value, skipped: skipped || "" });
        };
        const updateCountdown = () => { if (countdown) countdown.textContent = `Skips automatically in ${remaining}s`; };
        const onSubmit = () => finish(String(input && input.value || "").trim(), "");
        const onSkip = () => finish(null, "skip");
        const onKey = (ev) => {
          if (!ev) return;
          if (ev.key === "Escape") { finish(null, "skip"); return; }
          if (ev.key === "Enter") { if (typeof ev.preventDefault === "function") ev.preventDefault(); onSubmit(); }
        };
        if (modal) { modal.classList.remove("hidden"); modal.classList.add("flex"); }
        if (input) { input.value = ""; input.type = "password"; try { input.focus(); } catch (_) {} }
        if (mainBtn) mainBtn.disabled = true;
        updateCountdown();
        timeoutId = setTimeout(() => finish(null, "timeout"), SBR_PASS_TIMEOUT_MS);
        countdownId = setInterval(() => {
          remaining -= 1;
          if (remaining <= 0) { remaining = 0; updateCountdown(); finish(null, "timeout"); return; }
          updateCountdown();
        }, 1000);
        if (input) input.addEventListener("keydown", onKey);
        if (syncBtn) syncBtn.addEventListener("click", onSubmit);
        if (skipBtn) skipBtn.addEventListener("click", onSkip);
      });
      return activePrompt;
    }

    async function syncSbrNow() {
      const fb = document.getElementById("sbrSyncFeedback");
      const setFeedback = (msg) => { if (fb) fb.textContent = String(msg || ""); };
      if (sbrSyncBusy) { setFeedback("SBR sync is already running."); return null; }
      setFeedback("SBR passphrase prompt open. Enter the passphrase, choose Skip SBR Sync, or wait 15 seconds.");
      const promptResult = await promptForSbrPassphrase();
      const skipped = String(promptResult && promptResult.skipped || "");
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
      const pass = String(promptResult && promptResult.value || "").trim();
      if (!pass) {
        setFeedback("SBR sync skipped: no passphrase entered.");
        return null;
      }
      if (!sbrOdds || typeof sbrOdds.enrichGamesWithSbrOdds !== "function") {
        setFeedback("SBR module unavailable.");
        return null;
      }
      sbrSyncBusy = true;
      try {
      state.providerSync = state.providerSync || {};
      state.providerSync.sbrWorker = { status: "syncing", detail: "Syncing SBR odds..." };
      if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      if (typeof renderDataSourcesTab === "function") renderDataSourcesTab();
      setFeedback("Syncing SBR odds...");
      const candidateSettings = { ...(state.dataSettings || {}), enableSbr: true, sbrProxyToken: pass };
      let stats = null;
      try {
        stats = await sbrOdds.enrichGamesWithSbrOdds(
          Array.isArray(state.scores) ? state.scores : [],
          candidateSettings,
          {
            aggregateMultiBookProviders, isGameConcluded, log: logTerminal,
            runWithRequestSlot: typeof runWithRequestSlot === "function" ? runWithRequestSlot : undefined
          }
        );
      } catch (err) {
        stats = { ok: false, errors: 1, error: err && err.message ? err.message : String(err) };
      }
      const ok = Boolean(stats && stats.ok && !stats.error && stats.skipped !== "disabled");
      const matched = Number(stats && stats.matched) || 0;
      const updated = Number(stats && stats.updated) || 0;
      const requests = Number(stats && stats.requests) || 0;
      const skippedResult = stats && stats.skipped ? String(stats.skipped) : "";
      let status = ok && (matched > 0 || updated > 0) ? "ok" : "warn";
      const validated = ok && (matched > 0 || updated > 0 || requests > 0);
      let persisted = true;
      if (validated) {
        state.dataSettings = state.dataSettings || {};
        state.dataSettings.enableSbr = true;
        state.dataSettings.sbrProxyToken = pass;
        const enableEl = document.getElementById("dsEnableSbr");
        if (enableEl) enableEl.checked = true;
        const tokenEl = document.getElementById("dsSbrToken");
        if (tokenEl) { tokenEl.value = pass; tokenEl.type = "password"; }
        if (typeof queueSecretPersistence === "function") {
          try { persisted = (await queueSecretPersistence({ unlockTyped: true })) !== false; } catch (_) { persisted = false; }
        }
      }
      const errorText = stats && stats.error ? `: ${stats.error}` : "";
      const detail = !ok
        ? `Sync failed${errorText}`
        : skippedResult
          ? `No sync (${skippedResult})`
          : `${matched} matched · ${updated} updated · ${requests} calls`;
      const detailWithPersist = persisted ? detail : `${detail} · passphrase not saved`;
      if (!persisted) status = "warn";
      state.providerSync.sbrWorker = { status, detail: detailWithPersist };
      state.syncHealth = {
        ...(state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {}),
        sbrSyncedAt: Date.now(),
        sbrResult: { ok, matched, updated, requests, skipped: skippedResult, error: stats && stats.error ? String(stats.error) : "" }
      };
      if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      logTerminal(status === "ok" ? "RES" : "WARN",
        `SBR sync ${ok ? "finished" : "failed"}: ${detailWithPersist}.`, status === "ok" ? undefined : "warn");
      setFeedback(!ok
        ? `SBR sync failed: ${detail}.${validated ? "" : " The passphrase was not saved."}`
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
