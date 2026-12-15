/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-actions.js — JSON Export, Game Import, Theme & Mobile View Tools (UMD)
 *
 * Developer Notes:
 * - Extracted from app-ui.js. Pure UI helpers that receive live state and language callback.
 * - Import/export event listeners live in app-ui-events-core.js.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiActions = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createActionTools(ctx) {
    const {
      applyDashboardLanguage,
      scoresStore,
      state
    } = ctx;
  function downloadJsonFile(filename, payload) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function mergeImportedGamesIntoScores(games = []) {
    const byId = new Map();
    for (const g of scoresStore.getScores()) {
      if (g && g.id) byId.set(String(g.id), g);
    }
    for (const g of games || []) {
      if (!g || typeof g !== "object") continue;
      const gid = String(g.id || `${g.league || "ESPN"}-${g.away || ""}-${g.home || ""}-${g.date || ""}`);
      byId.set(gid, { ...byId.get(gid), ...g, id: gid, source: g.source || "ESPN Imported" });
    }
    scoresStore.setScores(Array.from(byId.values()));
  }

  function applyTheme(theme = "dark", persist = true) {
    const mode = theme === "light" ? "light" : "dark";
    state.theme = mode;
    if (typeof document !== "undefined" && document.body) {
      document.body.classList.toggle("light-theme", mode === "light");
    }
    const icon = document.getElementById("themeToggleIcon");
    const lbl = document.getElementById("themeToggleLabel");
    if (icon) icon.textContent = mode === "light" ? "🌙" : "☀️";
    if (lbl) lbl.textContent = mode === "light" ? "Dark Mode" : "Light Mode";
    if (typeof Chart !== "undefined" && Chart.defaults) {
      Chart.defaults.color = mode === "light" ? "#111827" : "#94a3b8";
      Chart.defaults.borderColor = mode === "light" ? "rgba(0,0,0,0.10)" : "rgba(51,65,85,0.4)";
    }
    if (persist) {
      try { localStorage.setItem("sports_analytics_theme", mode); } catch (_) {}
    }
  }

  function applyMobileViewState() {
    if (typeof document === "undefined" || !document.body) return;
    const activeMob = Boolean((typeof window !== "undefined" && window.__FORCE_MOBILE_VIEW__) || state.mobileView);
    document.body.classList.toggle("mobile-view", activeMob);
    const lbl = document.getElementById("mobileViewLabel");
    if (lbl) lbl.textContent = activeMob ? "Desktop View" : "Mobile View";
    const btn = document.getElementById("btnToggleMobileView");
    if (btn) {
      btn.classList.toggle("border-sky-500/50", activeMob);
      btn.classList.toggle("bg-sky-500/15", activeMob);
      btn.classList.toggle("text-sky-300", activeMob);
    }
    document.querySelectorAll("#mobileBottomNav [data-mobile-tab]").forEach(b => {
      const isAct = b.dataset.mobileTab === state.activeTab;
      b.classList.toggle("text-sky-300", isAct);
      b.classList.toggle("text-slate-300", !isAct);
    });
    if (typeof applyDashboardLanguage === "function") applyDashboardLanguage(state.lang);
  }

    return Object.freeze({
      downloadJsonFile,
      mergeImportedGamesIntoScores,
      applyTheme,
      applyMobileViewState
    });
  }

  return Object.freeze({ createActionTools });
});
