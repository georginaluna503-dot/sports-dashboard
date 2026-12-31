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
      clearTerminalLogs,
      debounce,
      evaluateAllProps,
      fetchBetBetterFeeds,
      fetchEspnHistoricalBacktest,
      oddsArchive,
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
      sportsDataverse,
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
      const dvTokenInput = document.getElementById("dsSportsdataverseToken");
      document.getElementById("btnToggleSportsdataverseToken")?.addEventListener("click", () => {
        if (!dvTokenInput) return;
        const visible = dvTokenInput.type !== "text";
        dvTokenInput.type = visible ? "text" : "password";
        const toggle = document.getElementById("btnToggleSportsdataverseToken");
        if (toggle) toggle.textContent = visible ? "Hide" : "Show";
      });
      document.getElementById("btnClearSportsdataverseDb")?.addEventListener("click", async () => {
        const btn = document.getElementById("btnClearSportsdataverseDb");
        const fb = document.getElementById("dsSettingsFeedback");
        const url = String(document.getElementById("dsSportsdataverseUrl")?.value || state.dataSettings?.sportsdataverseUrl || "").trim();
        const token = String(document.getElementById("dsSportsdataverseToken")?.value || state.dataSettings?.sportsdataverseToken || "").trim();
        if (!url) { if (fb) fb.textContent = "Set the Sportsdataverse Worker URL before clearing."; return; }
        if (!token) { if (fb) fb.textContent = "Enter the Sportsdataverse collector token before clearing."; return; }
        if (typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm("Clear all sportsdataverse-py snapshots and run logs in D1?")) return;
        if (!sportsDataverse || typeof sportsDataverse.clearDatabase !== "function") { if (fb) fb.textContent = "Sportsdataverse module is unavailable."; return; }
        if (btn) btn.disabled = true;
        try {
          const res = await sportsDataverse.clearDatabase({ url, token, timeoutMs: state.dataSettings?.requestTimeoutMs });
          const snapshots = Number(res.snapshots) || 0, runs = Number(res.runs) || 0;
          for (const game of state.scores || []) { if (game && game.dataverseBenchmark) delete game.dataverseBenchmark; }
          state.dataverseClvSample = null;
          if (state.providerSync) state.providerSync.sportsdataverse = { status: "ok", detail: `Cleared · ${snapshots} snapshots, ${runs} runs` };
          const msg = `Sportsdataverse DB cleared (${snapshots} snapshot(s), ${runs} run(s)). The next cron run refills it within 5 minutes.`;
          if (fb) fb.textContent = msg;
          if (typeof logTerminal === "function") logTerminal("DATA", msg);
          saveDataCache(); renderAll();
        } catch (err) {
          const msg = `Sportsdataverse clear failed: ${err?.message || err}`;
          if (fb) fb.textContent = msg;
          if (typeof logTerminal === "function") logTerminal("WARN", msg, "warn");
        } finally { if (btn) btn.disabled = false; }
      });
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
      document.getElementById("btnSyncEspnArchive")?.addEventListener("click", async () => {
        const btn = document.getElementById("btnSyncEspnArchive");
        const statusEl = document.getElementById("archiveSyncStatus");
        const days = Math.max(1, Math.min(60, Number(document.getElementById("selectArchiveDays")?.value || 14)));
        if (!oddsArchive || typeof oddsArchive.fetchEspnArchive !== "function") {
          if (statusEl) statusEl.textContent = "Odds archive module is not loaded.";
          return;
        }
        if (btn) { btn.disabled = true; btn.textContent = `Syncing ${days}d...`; }
        if (statusEl) statusEl.textContent = `Fetching ${days} days of ESPN historical scoreboards and Core v2 odds...`;
        try {
          const res = await oddsArchive.fetchEspnArchive(days);
          let prunedNote = "";
          if (state.dataSettings?.archiveAutoPrune !== false && typeof oddsArchive.pruneArchive === "function") {
            try {
              const pr = await oddsArchive.pruneArchive();
              if (pr && pr.removed > 0) prunedNote = ` · pruned ${pr.removed} old record(s)`;
            } catch (_) {}
          }
          try {
            await window.AppUiIntel?.refreshAnalyticsFromArchive?.(false);
            await window.AppUiIntel?.refreshQuota?.(false);
          } catch (_) {}
          const msg = res.archivedRecords > 0
            ? `ESPN archive synced: ${res.archivedRecords} new records from ${res.fetchedGames} games (${res.oddsGames} with Core odds, ${res.errorCount} fetch errors)${prunedNote}.`
            : `ESPN archive sync added no new odds (${res.fetchedGames} games found, ${res.errorCount} fetch errors)${prunedNote}.`;
          if (statusEl) statusEl.textContent = msg;
          if (typeof logTerminal === "function") logTerminal("ARCHIVE", msg, res.archivedRecords > 0 ? undefined : "warn");
          renderAll();
        } catch (err) {
          const msg = `ESPN archive sync failed: ${err?.message || err}`;
          if (statusEl) statusEl.textContent = msg;
          if (typeof logTerminal === "function") logTerminal("ARCHIVE", msg, "warn");
        } finally {
          if (btn) { btn.disabled = false; btn.textContent = "Sync ESPN Archive"; }
        }
      });
      document.getElementById("btnExportOddsArchive")?.addEventListener("click", async () => {
        if (!oddsArchive || typeof oddsArchive.exportArchive !== "function") return;
        try {
          const data = await oddsArchive.exportArchive();
          const dayTag = new Date().toISOString().slice(0, 10);
          const fileName = `odds-archive-${dayTag}.json`;
          if (typeof downloadJsonFile === "function") downloadJsonFile(fileName, data);
          if (typeof logTerminal === "function") logTerminal("EXPORT", `Exported ${data.records.length} archived odds records to ${fileName}.`);
        } catch (err) {
          if (typeof logTerminal === "function") logTerminal("EXPORT", `Archive export failed: ${err?.message || err}`, "warn");
        }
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
          const head = bundle.hashChain && bundle.hashChain.headHash ? bundle.hashChain.headHash.slice(0, 16) : "missing";
          logTerminal("AUDIT", `Saved moneyline research audit: ${ev.accepted}/${ev.supplied} accepted, ${ev.rejected.length} rejected, ${ev.dateBlocks} date blocks, hash chain head ${head}.`);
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
          const head = bundle.hashChain && bundle.hashChain.headHash ? bundle.hashChain.headHash.slice(0, 16) : "missing";
          logTerminal("EXPORT", `Exported replayable research audit bundle (${bundle.evaluation.accepted} accepted / ${bundle.evaluation.supplied} saved, SHA-256 chain head ${head}) to ${fileName}.`);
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
      document.getElementById("btnToggleTerminal").addEventListener("click", () => { state.terminalVisible = !state.terminalVisible; renderAll(); renderTerminal(true); });
      document.getElementById("btnCloseTerminal").addEventListener("click", () => { state.terminalVisible = false; renderAll(); });
      document.getElementById("btnClearTerminal").addEventListener("click", () => { if (typeof clearTerminalLogs === "function") clearTerminalLogs(); else { state.terminalLogs = []; renderTerminal(true); } });

      document.getElementById("btnAutoRefresh").addEventListener("click", () => { toggleAutoRefresh(); });

      const debouncedSliderUpdate = debounce(() => { saveDataCache(); renderAll(); }, 90);
      document.getElementById("inputModelWeight").addEventListener("input", e => {
        const pct = Math.max(0, Math.min(15, Number(e.target.value) || 0));
        state.settings.bbWeight = pct / 100;
        try { e.target.value = String(pct); } catch (_) {}
        document.getElementById("lblModelWeight").textContent = `${pct}%`;
        debouncedSliderUpdate();
      });
      document.getElementById("inputKellyMult").addEventListener("input", e => {
        state.settings.kellyMult = Number(e.target.value) / 100;
        const lblKm = document.getElementById("lblKellyMult"); if (lblKm) lblKm.textContent = `${(Number.isFinite(Number(state.settings?.kellyMult)) ? Number(state.settings.kellyMult) : 0.25).toFixed(2)}x`;
        debouncedSliderUpdate();
      });
      document.getElementById("selectMinEdge").addEventListener("change", e => { state.settings.minEdge = Number(e.target.value); renderAll(); });
      document.getElementById("minEdgePills")?.addEventListener("click", e => {
        const btn = e.target && typeof e.target.closest === "function" ? e.target.closest("[data-min-edge]") : null;
        if (!btn) return;
        state.settings.minEdge = Number(btn.dataset.minEdge);
        renderAll();
      });
      document.getElementById("selectSportsbook").addEventListener("change", e => { state.filters.sportsbook = e.target.value; renderAll(); });
      for (const id of ["inputMaxEvMarkets", "inputMaxEvLab"]) {
        document.getElementById(id)?.addEventListener("change", e => {
          const raw = String(e.target.value ?? "").trim();
          const n = Number(raw);
          state.filters.maxEvPct = raw === "" || !Number.isFinite(n) || n <= 0 ? "" : String(n);
          renderAll();
        });
      }
    }

    return Object.freeze({ bindEvents });
  }

  return Object.freeze({ createControlBindings });
});
