/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-events-controls.js — Refresh, Calibration, Theme & Settings Listeners (UMD)
 *
 * Developer Notes:
 * - Binds refresh buttons, calibration/backtest controls, theme, mobile view,
 *   language, terminal, auto-refresh and model slider controls.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiEventsControls = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createControlBindings(ctx) {
    const {
      applyDashboardLanguage,
      cacheStore,
      downloadJsonFile,
      logTerminal,
      applyMobileViewState,
      applyTheme,
      buildTeamAndPropFeatureStore,
      clearDataCache,
      debounce,
      evaluateAllProps,
      fetchBetBetterFeeds,
      fetchEspnHistoricalBacktest,
      refreshAllTrackedPlayers,
      refreshFromEspn,
      refreshOddsOnly,
      renderAll,
      renderBacktestPanel,
      renderResearchAuditPanel,
      renderTerminal,
      runEspnCalibration,
      runEspnWalkForwardBacktest,
      saveDataCache,
      state,
      toggleAutoRefresh
    } = ctx;

    function bindEvents() {
      document.getElementById("btnRefreshData").addEventListener("click", () => refreshFromEspn());
      document.getElementById("btnRefreshBetBetter")?.addEventListener("click", async () => {
        const btn = document.getElementById("btnRefreshBetBetter"), txt = document.getElementById("refreshBetBetterText");
        if (btn) btn.disabled = true;
        if (txt) txt.textContent = "Syncing...";
        try {
          await fetchBetBetterFeeds({ log: true, evaluate: false });
          if (state.dataSettings?.enableEspnStats) {
            await refreshAllTrackedPlayers(state.betBetterProps, 40, false).catch(() => {});
          }
          evaluateAllProps();
          buildTeamAndPropFeatureStore(state.scores, state.props);
          saveDataCache();
          renderAll();
        } finally {
          if (btn) btn.disabled = false;
          if (txt) txt.textContent = "Sync BetBetter";
        }
      });
      document.getElementById("btnRefreshOdds").addEventListener("click", () => refreshOddsOnly());
      document.getElementById("btnClearCache").addEventListener("click", () => clearDataCache());
      document.getElementById("selectCalibrationSource").addEventListener("change", e => {
        state.calibrationMode = e.target.value;
        runEspnCalibration({ log: true });
        saveDataCache(); renderAll();
      });
      document.getElementById("selectBacktestMinEdge")?.addEventListener("change", () => {
        const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
        cacheStore.setBacktestResults(runEspnWalkForwardBacktest(state.scores, minEdge));
        renderBacktestPanel();
      });
      document.getElementById("btnRunEspnBacktest")?.addEventListener("click", () => {
        const days = Number(document.getElementById("selectBacktestDays")?.value || 14);
        const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
        fetchEspnHistoricalBacktest(days, minEdge);
      });
      function buildResearchAuditBundle() {
        const audit = (typeof window !== "undefined" && window.ResearchAudit) ||
          (typeof globalThis !== "undefined" && globalThis.ResearchAudit) || null;
        if (!audit || typeof audit.recordsFromLedger !== "function" || typeof audit.createBundle !== "function") {
          if (typeof logTerminal === "function") logTerminal("WARN", "research-audit.js is not loaded.", "warn");
          return null;
        }
        const s = state.settings || {};
        const settings = {
          kellyMult: Number.isFinite(Number(s.kellyMult)) ? Number(s.kellyMult) : null,
          bbWeight: Number.isFinite(Number(s.bbWeight)) ? Number(s.bbWeight) : null,
          minEdge: Number.isFinite(Number(s.minEdge)) ? Number(s.minEdge) : null,
          sportsbook: String(state.filters?.sportsbook || "PRIMARY"),
          scope: "saved-ledger-moneyline-predictions"
        };
        const records = audit.recordsFromLedger(state.betLedger || [], state.scores || [], { now: Date.now() });
        return audit.createBundle(records, settings, {}, {});
      }
      document.getElementById("btnRunResearchAudit")?.addEventListener("click", () => {
        const bundle = buildResearchAuditBundle();
        if (!bundle) return;
        state.researchAudit = bundle;
        if (typeof renderResearchAuditPanel === "function") renderResearchAuditPanel();
        else renderAll();
        const ev = bundle.evaluation;
        if (typeof logTerminal === "function") {
          logTerminal("AUDIT", `Saved moneyline research audit: ${ev.accepted}/${ev.supplied} accepted, ${ev.rejected.length} rejected, ${ev.dateBlocks} date blocks.`);
        }
      });
      document.getElementById("btnExportResearchAudit")?.addEventListener("click", () => {
        const bundle = buildResearchAuditBundle();
        if (!bundle) return;
        state.researchAudit = bundle;
        if (typeof renderResearchAuditPanel === "function") renderResearchAuditPanel();
        else renderAll();
        const dayTag = new Date().toISOString().slice(0, 10);
        const fileName = `research-audit-bundle-${dayTag}.json`;
        if (typeof downloadJsonFile === "function") downloadJsonFile(fileName, bundle);
        if (typeof logTerminal === "function") {
          logTerminal("EXPORT", `Exported replayable research audit bundle (${bundle.evaluation.accepted} accepted / ${bundle.evaluation.supplied} saved) to ${fileName}.`);
        }
      });
      document.getElementById("btnRunCalibration").addEventListener("click", () => {
        state.calibrationMode = "ESPN";
        document.getElementById("selectCalibrationSource").value = "ESPN";
        runEspnCalibration({ log: true }); saveDataCache(); renderAll();
      });
      document.getElementById("btnRefreshAllProps").addEventListener("click", () => {
        const scoped = state.props.filter(p => {
          if (state.sportCat !== "all" && p.sport !== state.sportCat) return false;
          if (state.leagueFilter !== "ALL" && String(p.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
          if (state.filters.propBook !== "ALL" && (p.sportsbook || "ESPN BET") !== state.filters.propBook) return false;
          if (state.filters.propMarket !== "ALL" && p.market !== state.filters.propMarket) return false;
          return true;
        });
        refreshAllTrackedPlayers(scoped.length ? scoped : state.props, 40, true);
      });

      applyTheme(state.theme, false);
      document.getElementById("btnToggleTheme")?.addEventListener("click", () => {
        const next = state.theme === "light" ? "dark" : "light";
        applyTheme(next, true);
        renderAll();
      });

      applyMobileViewState();
      document.getElementById("btnToggleMobileView")?.addEventListener("click", () => {
        state.mobileView = !state.mobileView;
        try { localStorage.setItem("sa_mobile_view", state.mobileView ? "1" : "0"); } catch {}
        applyMobileViewState();
      });
      document.getElementById("selectLanguage")?.addEventListener("change", (e) => {
        const lang = e.target.value || "en";
        state.lang = lang;
        try { localStorage.setItem("sa_dashboard_lang", lang); } catch {}
        applyDashboardLanguage(lang);
      });
      document.getElementById("btnToggleTerminal").addEventListener("click", () => { state.terminalVisible = !state.terminalVisible; renderAll(); });
      document.getElementById("btnCloseTerminal").addEventListener("click", () => { state.terminalVisible = false; renderAll(); });
      document.getElementById("btnClearTerminal").addEventListener("click", () => { state.terminalLogs = []; renderTerminal(true); });

      document.getElementById("btnAutoRefresh").addEventListener("click", () => { toggleAutoRefresh(); });

      const debouncedSliderUpdate = debounce(() => { saveDataCache(); renderAll(); }, 90);
      document.getElementById("inputModelWeight").addEventListener("input", e => {
        state.settings.bbWeight = Number(e.target.value) / 100;
        document.getElementById("lblModelWeight").textContent = `${e.target.value}%`;
        debouncedSliderUpdate();
      });
      document.getElementById("inputKellyMult").addEventListener("input", e => {
        state.settings.kellyMult = Number(e.target.value) / 100;
        const lblKm = document.getElementById("lblKellyMult"); if (lblKm) lblKm.textContent = `${(Number.isFinite(Number(state.settings?.kellyMult)) ? Number(state.settings.kellyMult) : 0.25).toFixed(2)}x`;
        debouncedSliderUpdate();
      });
      document.getElementById("selectMinEdge").addEventListener("change", e => { state.settings.minEdge = Number(e.target.value); renderAll(); });
      document.getElementById("selectSportsbook").addEventListener("change", e => { state.filters.sportsbook = e.target.value; renderAll(); });
    }

    return Object.freeze({ bindEvents });
  }

  return Object.freeze({ createControlBindings });
});
