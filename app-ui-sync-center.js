/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-sync-center.js — Live Sync Health & SBR Passphrase Sync (UMD)
 *
 * Developer Notes:
 * - Fetches /v1/health from the sharp Worker, Fly sharp mirror and
 *   Sportsdataverse worker so the Data Providers panel can show real
 *   source and database sync state.
 * - Sync SBR asks for a passphrase (the shared SBR proxy token) in a
 *   prompt, keeps it in memory, and runs SBR enrichment for current games.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiSyncCenter = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createSyncCenter(ctx) {
    const {
      state, sbrOdds, aggregateMultiBookProviders, isGameConcluded,
      runWithRequestSlot, renderAll, renderDataSourcesTab,
      renderProviderSyncBadge, logTerminal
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

    async function refreshSyncHealth() {
      const settings = state.dataSettings || {};
      const workerBase = serviceRoot(settings.sharpFeedUrl);
      const feedSource = serviceRoot(state.sharpFeed && state.sharpFeed.source);
      const flyBase = feedSource && feedSource !== workerBase ? feedSource : "https://sportsdata-sharp-fallback.fly.dev";
      const dvBase = serviceRoot(settings.sportsdataverseUrl);
      const prev = state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {};
      const errors = [];
      const grab = async (base, key) => {
        if (!base) return null;
        try { return await getJson(`${base}/v1/health`); }
        catch (err) { errors.push(`${key}: ${err && err.message ? err.message : String(err)}`); return null; }
      };
      const [worker, flyDirect, dv] = await Promise.all([
        grab(workerBase, "sharp worker"),
        flyBase !== workerBase ? grab(flyBase, "fly mirror") : Promise.resolve(null),
        grab(dvBase, "sportsdataverse")
      ]);
      const mirror = worker && worker.sharpMirror && typeof worker.sharpMirror === "object" ? worker.sharpMirror : null;
      const fly = flyDirect || (mirror ? {
        ok: true, service: mirror.service, generatedAt: mirror.generatedAt,
        lastRun: mirror.lastRun || null, storage: worker.storage || "", viaWorker: true
      } : null);
      state.syncHealth = { ...prev, checkedAt: Date.now(), worker, fly, dataverse: dv, errors };
      logTerminal(errors.length ? "WARN" : "SYNC",
        `Sync health: worker ${worker ? "ok" : "unavailable"}, sharp mirror ${fly ? "ok" : "unavailable"}, sportsdataverse ${dv ? "ok" : "unavailable"}.`,
        errors.length ? "warn" : "info");
      if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      if (typeof renderDataSourcesTab === "function") renderDataSourcesTab();
      return state.syncHealth;
    }

    async function syncSbrNow() {
      const fb = document.getElementById("sbrSyncFeedback");
      const setFeedback = (msg) => { if (fb) fb.textContent = String(msg || ""); };
      const host = typeof globalThis !== "undefined" ? globalThis : root;
      const promptFn = typeof host.prompt === "function" ? host.prompt : null;
      if (!promptFn) { setFeedback("SBR passphrase prompt is unavailable."); return null; }
      let pass = null;
      try { pass = promptFn("Enter the SBR passphrase (shared proxy token) to sync SBR odds:"); }
      catch (_) { pass = null; }
      if (pass === null || pass === undefined) { setFeedback("SBR sync cancelled."); return null; }
      pass = String(pass).trim();
      if (!pass) { setFeedback("SBR sync needs a passphrase."); return null; }
      if (!sbrOdds || typeof sbrOdds.enrichGamesWithSbrOdds !== "function") {
        setFeedback("SBR module unavailable.");
        return null;
      }
      state.dataSettings = state.dataSettings || {};
      state.dataSettings.enableSbr = true;
      state.dataSettings.sbrProxyToken = pass;
      const enableEl = document.getElementById("dsEnableSbr");
      if (enableEl) enableEl.checked = true;
      const tokenEl = document.getElementById("dsSbrToken");
      if (tokenEl) { tokenEl.value = pass; tokenEl.type = "password"; }
      state.providerSync = state.providerSync || {};
      state.providerSync.sbrWorker = { status: "syncing", detail: "Syncing SBR odds..." };
      if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      if (typeof renderDataSourcesTab === "function") renderDataSourcesTab();
      setFeedback("Syncing SBR odds...");
      let stats = null;
      try {
        stats = await sbrOdds.enrichGamesWithSbrOdds(
          Array.isArray(state.scores) ? state.scores : [],
          { ...state.dataSettings, enableSbr: true, sbrProxyToken: pass },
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
      const skipped = stats && stats.skipped ? String(stats.skipped) : "";
      const status = ok && (matched > 0 || updated > 0) ? "ok" : "warn";
      const errorText = stats && stats.error ? `: ${stats.error}` : "";
      const detail = !ok
        ? `Sync failed${errorText}`
        : skipped
          ? `No sync (${skipped})`
          : `${matched} matched · ${updated} updated · ${requests} calls`;
      state.providerSync.sbrWorker = { status, detail };
      state.syncHealth = {
        ...(state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {}),
        sbrSyncedAt: Date.now(),
        sbrResult: { ok, matched, updated, requests, skipped, error: stats && stats.error ? String(stats.error) : "" }
      };
      if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      logTerminal(status === "ok" ? "RES" : "WARN",
        `SBR sync ${ok ? "finished" : "failed"}: ${detail}.`, status === "ok" ? undefined : "warn");
      setFeedback(status === "ok" ? `SBR sync complete: ${detail}.` : `SBR sync failed: ${detail}.`);
      if (typeof renderAll === "function") { try { renderAll(); } catch (_) {} }
      if (typeof renderDataSourcesTab === "function") { try { renderDataSourcesTab(); } catch (_) {} }
      return { ok, detail, stats };
    }

    function bindSyncCenter() {
      const syncBtn = document.getElementById("btnSyncSbr");
      if (syncBtn) syncBtn.addEventListener("click", () => { void syncSbrNow(); });
      const healthBtn = document.getElementById("btnRefreshSyncHealth");
      if (healthBtn) healthBtn.addEventListener("click", () => { void refreshSyncHealth(); });
      const sourcesTab = document.getElementById("navTab-sources");
      if (sourcesTab) sourcesTab.addEventListener("click", () => { void refreshSyncHealth(); });
    }

    return Object.freeze({ refreshSyncHealth, syncSbrNow, bindSyncCenter });
  }

  return Object.freeze({ createSyncCenter });
});
