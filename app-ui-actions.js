/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-actions.js — JSON Export, Game Import, Theme & Mobile View Tools (UMD)
 *
 * Developer Notes:
 * - Extracted from app-ui.js. Pure UI helpers that receive live state and language callback.
 * - Import/export event listeners live in app-ui-events-core.js.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./import-export.js"));
  } else {
    root.AppUiActions = factory(root.ImportExportUtils);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(importExport) {
  "use strict";

  const UNSAFE_KEYS = new Set(["__proto__", "prototype", "constructor"]);
  const IMPORTED_GAME_NUMERIC_KEYS = [
    "homeMl", "awayMl", "drawMl", "homeSpread", "spread", "homeSpreadOdds", "awaySpreadOdds",
    "overUnder", "total", "overOdds", "underOdds", "homeScore", "awayScore",
    "startTimestamp", "endTimestamp", "completedAt", "outcomeAvailableAt", "sourceQuoteAt", "quoteTs", "oddsUpdatedAt"
  ];

  function sanitizeImportedValue(value, depth = 0) {
    if (value === null) return null;
    if (typeof value === "string") return value.slice(0, 1000);
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value === "boolean") return value;
    if (depth >= 4) return null;
    if (Array.isArray(value)) return value.slice(0, 200).map(v => sanitizeImportedValue(v, depth + 1));
    if (typeof value === "object") {
      const out = {};
      for (const key of Object.keys(value)) {
        if (UNSAFE_KEYS.has(key)) continue;
        out[key] = sanitizeImportedValue(value[key], depth + 1);
      }
      return out;
    }
    return null;
  }

  function coerceGameNumbers(obj) {
    if (!obj || typeof obj !== "object") return obj;
    for (const key of IMPORTED_GAME_NUMERIC_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(obj, key)) continue;
      const raw = obj[key];
      const n = Number(raw);
      obj[key] = (raw !== null && raw !== undefined && raw !== "" && typeof raw !== "boolean" && Number.isFinite(n)) ? n : null;
    }
    return obj;
  }

  function sanitizeImportedGame(raw) {
    const clean = sanitizeImportedValue(raw, 0);
    if (!clean || typeof clean !== "object" || Array.isArray(clean)) return null;
    coerceGameNumbers(clean);
    if (Array.isArray(clean.allOdds)) {
      clean.allOdds = clean.allOdds.filter(b => b && typeof b === "object" && !Array.isArray(b)).map(coerceGameNumbers);
    }
    return clean;
  }

  const SETTINGS_RANGES = {
    cacheTtlMin: [1, 240], autoRefreshSec: [15, 600], espnLookbackDays: [1, 7], espnUpcomingDays: [1, 14],
    maxConcurrency: [2, 12], requestTimeoutMs: [2000, 15000], minEvPct: [0, 20], minWinProbPct: [50, 80],
    strongHitRatePct: [50, 90], mcTrials: [100, 2000], bbWeight: [0, 0.15], kellyMult: [0, 1], minEdge: [0, 50]
  };

  function mergeKnownSettings(target, source, blockedKeys = []) {
    if (!target || typeof target !== "object" || !source || typeof source !== "object" || Array.isArray(source)) return;
    for (const key of Object.keys(source)) {
      if (UNSAFE_KEYS.has(key) || blockedKeys.includes(key)) continue;
      if (!Object.prototype.hasOwnProperty.call(target, key)) continue;
      const cur = target[key];
      const raw = source[key];
      if (cur !== null && typeof cur === "number") {
        if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") continue;
        const n = Number(raw);
        if (!Number.isFinite(n)) continue;
        const range = SETTINGS_RANGES[key];
        target[key] = range ? Math.min(range[1], Math.max(range[0], n)) : n;
      } else if (typeof cur === "boolean") {
        if (typeof raw === "boolean") target[key] = raw;
      } else if (typeof cur === "string") {
        if (typeof raw === "string" || typeof raw === "number" || typeof raw === "boolean") target[key] = String(raw).slice(0, 2000);
      }
    }
  }

  function createActionTools(ctx) {
    const {
      applyDashboardLanguage,
      scoresStore,
      state
    } = ctx;
  const downloadJsonFile = (filename, payload) => importExport.downloadJsonFile(filename, payload);

  function mergeImportedGamesIntoScores(games = []) {
    const byId = new Map();
    for (const g of scoresStore.getScores()) {
      if (g && g.id) byId.set(String(g.id), g);
    }
    for (const raw of games || []) {
      const g = sanitizeImportedGame(raw);
      if (!g) continue;
      const rawId = g.id !== null && g.id !== undefined && String(g.id).trim() !== ""
        ? String(g.id)
        : `${g.league || "ESPN"}-${g.away || ""}-${g.home || ""}-${g.date || ""}`;
      const gid = rawId.slice(0, 200);
      const source = typeof g.source === "string" && g.source.trim() ? g.source.trim().slice(0, 80) : "ESPN Imported";
      byId.set(gid, { ...(byId.get(gid) || {}), ...g, id: gid, source });
    }
    scoresStore.setScores(Array.from(byId.values()));
  }

  function applyTheme(theme = "dark", persist = true) {
    const mode = theme === "light" ? "light" : "dark";
    state.theme = mode;
    if (typeof document !== "undefined") {
      if (document.body) document.body.classList.toggle("light-theme", mode === "light");
      if (document.documentElement) document.documentElement.classList.toggle("dark", mode === "dark");
    }
    const icon = document.getElementById("themeToggleIcon");
    const lbl = document.getElementById("themeToggleLabel");
    if (icon) icon.textContent = "";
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

  return Object.freeze({ createActionTools, mergeKnownSettings });
});
