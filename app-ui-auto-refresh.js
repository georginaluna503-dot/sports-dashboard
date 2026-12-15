/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-auto-refresh.js — Auto-Refresh Timer Owner (UMD)
 *
 * Developer Notes:
 * - Owns the interval handle and refresh labels.
 * - Reads and writes auto-refresh state through the refresh store.
 * - The store keeps state.autoRefreshOn/Timer as compatibility mirrors.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiAutoRefresh = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createAutoRefreshTools(ctx) {
    const { autoRefreshStore, refreshFromEspn } = ctx;
    const {
      getAutoRefreshOn,
      getAutoRefreshSec,
      getAutoRefreshTimer,
      setAutoRefreshOn,
      setAutoRefreshTimer
    } = autoRefreshStore;
    let timer = null;

    function scheduleAutoRefresh() {
      const existing = getAutoRefreshTimer();
      if (timer) clearInterval(timer);
      if (existing && existing !== timer) clearInterval(existing);
      timer = null;
      setAutoRefreshTimer(null);
      const dot = document.getElementById("autoRefreshDot");
      const lbl = document.getElementById("autoRefreshLabel");
      if (getAutoRefreshOn()) {
        const sec = Math.max(15, Math.min(600, Number(getAutoRefreshSec()) || 60));
        if (dot) dot.className = "h-2 w-2 rounded-full bg-emerald-400 animate-pulse";
        if (lbl) lbl.textContent = `Auto: ${sec}s`;
        timer = setInterval(() => refreshFromEspn(), sec * 1000);
        setAutoRefreshTimer(timer);
      } else {
        if (dot) dot.className = "h-2 w-2 rounded-full bg-slate-500";
        if (lbl) lbl.textContent = "Auto: Off";
        setAutoRefreshTimer(null);
      }
    }

    function toggleAutoRefresh() {
      setAutoRefreshOn(!getAutoRefreshOn());
      scheduleAutoRefresh();
    }

    return Object.freeze({ scheduleAutoRefresh, toggleAutoRefresh });
  }

  return Object.freeze({ createAutoRefreshTools });
});
