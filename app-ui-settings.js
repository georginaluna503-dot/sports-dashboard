/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-settings.js — Prop Lookup & Data Settings Form Sync (UMD)
 *
 * Developer Notes:
 * - Extracted from app-ui.js. Receives live state from ctx.
 * - Settings save/reset listeners live in app-ui-events-data.js.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiSettings = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createSettingsTools(ctx) {
    const {
      state
    } = ctx;
  function findPropByIdAnyStore(propId) {
    return state.props.find(p => p.id === propId) || (state.betBetterProps || []).find(p => p.id === propId) || null;
  }

  function syncDataSettingsForm() {
    const ds = state.dataSettings;
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
    const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
    setChk("dsEnableEspnSite", ds.enableEspnSite);
    setChk("dsEnableEspnCore", ds.enableEspnCore);
    setChk("dsEnableEspnStats", ds.enableEspnStats);
    setChk("dsEnableBetBetter", ds.enableBetBetter);
    setChk("dsEnablePrizePicks", ds.enablePrizePicks);
    setChk("dsEnableSbr", ds.enableSbr);
    setChk("dsEnableSharpFeed", ds.enableSharpFeed !== false);
    setChk("dsEnableSportsdataverse", ds.enableSportsdataverse !== false);
    setVal("dsCacheTtlMin", ds.cacheTtlMin);
    setVal("dsAutoRefreshSec", ds.autoRefreshSec);
    setVal("dsLookbackDays", ds.espnLookbackDays);
    setVal("dsUpcomingDays", ds.espnUpcomingDays);
    setVal("dsConcurrency", ds.maxConcurrency);
    setVal("dsTimeoutMs", ds.requestTimeoutMs);
    setVal("dsMinEvPct", ds.minEvPct);
    setVal("dsMinProbPct", ds.minWinProbPct);
    setVal("dsStrongHitPct", ds.strongHitRatePct);
    setVal("dsMcTrials", ds.mcTrials);
    setVal("dsBetBetterUrl", ds.betBetterBaseUrl);
    setVal("dsCorsProxyUrl", ds.corsProxyUrl || "");
    setVal("dsSbrEndpoint", ds.sbrEndpoint || "");
    setVal("dsSbrProxyUrl", ds.sbrProxyUrl || "");
    setVal("dsSbrToken", ds.sbrProxyToken || "");
    const sbrTokenEl = document.getElementById("dsSbrToken");
    if (sbrTokenEl) sbrTokenEl.type = "password";
    const sbrTokenToggle = document.getElementById("btnToggleSbrToken");
    if (sbrTokenToggle) sbrTokenToggle.textContent = "Show";
    setVal("dsSharpFeedUrl", ds.sharpFeedUrl || "");
    setVal("dsSportsdataverseUrl", ds.sportsdataverseUrl || "");
    setVal("dsSportsdataverseFallbackUrl", ds.sportsdataverseFallbackUrl || "");
    setVal("dsSportsdataverseToken", ds.sportsdataverseToken || "");
    const dvTokenEl = document.getElementById("dsSportsdataverseToken");
    if (dvTokenEl) dvTokenEl.type = "password";
    const dvTokenToggle = document.getElementById("btnToggleSportsdataverseToken");
    if (dvTokenToggle) dvTokenToggle.textContent = "Show";
  }

    return Object.freeze({
      findPropByIdAnyStore,
      syncDataSettingsForm
    });
  }

  return Object.freeze({ createSettingsTools });
});
