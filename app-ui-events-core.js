/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-events-core.js — Navigation, Filters, Refresh & Settings Listeners (UMD)
 *
 * Developer Notes:
 * - Extracted from app-ui.js. Binds DOM listeners for navigation, tables,
 *   backtest, settings, import/export and live-score controls.
 * - Receives live state, renderers and refresh actions through ctx.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiEventsCore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createCoreBindings(ctx) {
    const {
      BETBETTER_LEAGUES, applyDashboardLanguage, applyMobileViewState, applyTheme, buildTeamAndPropFeatureStore,
      clearDataCache, debounce, dedupePropsList, downloadJsonFile, evaluateAllProps, extractBetBetterArray,
      fetchBetBetterFeeds, fetchEspnHistoricalBacktest, getLiveCountdownSec, getLiveRefreshIntervalSec, logTerminal,
      mergeImportedGamesIntoScores, openOddsModalForGameId, openPropModalById, parseBetBetterProps,
      refreshAllTrackedPlayers, refreshFromEspn, refreshLiveScoresFromEspn, refreshOddsOnly, renderAll,
      renderBacktestPanel, renderCalendarTab,
      renderDataSourcesTab, renderFuturesTab, renderGolfTab, renderLiveScoresTab, renderProviderSyncBadge,
      renderRecapAndStandingsTab, renderTerminal, runEspnCalibration, runEspnWalkForwardBacktest, saveDataCache,
      setLiveCountdownSec, state, syncDataSettingsForm,
    } = ctx;

    function bindEvents() {
      document.querySelectorAll(".sport-pill").forEach(btn => btn.addEventListener("click", () => {
        state.sportCat = btn.dataset.sport;
        state.leagueFilter = "ALL";
        if (state.sportCat === "golf" && (state.activeTab === "markets" || state.activeTab === "props")) {
          state.activeTab = "golf";
        } else if (state.sportCat !== "golf" && state.activeTab === "golf") {
          state.activeTab = "markets";
        }
        renderAll();
      }));
      document.getElementById("leaguePills").addEventListener("click", e => {
        if (e.target.closest("#btnSubbarGolfStats")) {
          state.activeTab = "golf";
          renderAll();
          return;
        }
        const btn = e.target.closest(".league-pill");
        if (!btn) return;
        state.leagueFilter = btn.dataset.league;
        renderAll();
      });
      document.querySelectorAll(".nav-tab").forEach(btn => btn.addEventListener("click", () => { state.activeTab = btn.dataset.tab; renderAll(); }));
      document.getElementById("calendarSearchInput")?.addEventListener("input", (e) => { state.calendarSearch = e.target.value; renderCalendarTab(); });
      document.getElementById("calendarDateSelect")?.addEventListener("change", (e) => { state.calendarDateFilter = e.target.value; renderCalendarTab(); });
      document.getElementById("calendarStatusSelect")?.addEventListener("change", (e) => { state.calendarStatusFilter = e.target.value; renderCalendarTab(); });
      document.getElementById("recapSearchInput")?.addEventListener("input", (e) => { state.recapSearch = e.target.value; renderRecapAndStandingsTab(); });
      document.getElementById("standingsLeagueSelect")?.addEventListener("change", (e) => { state.standingsLeagueFilter = e.target.value; renderRecapAndStandingsTab(); });
      document.getElementById("golfSearchInput")?.addEventListener("input", (e) => { state.golfSearch = e.target.value; renderGolfTab(); });
      document.getElementById("golfSortSelect")?.addEventListener("change", (e) => { state.golfSort = e.target.value; renderGolfTab(); });
      document.getElementById("golfTournamentPills")?.addEventListener("click", (e) => {
        const btn = e.target.closest(".golf-tour-pill");
        if (!btn) return;
        state.selectedGolfTournamentId = btn.dataset.golfId;
        renderGolfTab();
      });
      document.getElementById("btnRefreshData").addEventListener("click", () => refreshFromEspn());
      document.getElementById("btnRefreshBetBetter")?.addEventListener("click", async () => {
        const btn = document.getElementById("btnRefreshBetBetter"), txt = document.getElementById("refreshBetBetterText");
        if (btn) btn.disabled = true;
        if (txt) txt.textContent = "Syncing...";
        try {
          await fetchBetBetterFeeds({ log: true, evaluate: false });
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

      const bindTableSort = (theadId, tableKey, onSortDone) => {
        const thead = document.getElementById(theadId);
        if (!thead) return;
        thead.addEventListener("click", e => {
          const th = e.target.closest("th[data-sort-col]");
          if (!th) return;
          const col = th.dataset.sortCol;
          const cur = state.tableSort[tableKey];
          if (cur.col === col) cur.dir = cur.dir === "asc" ? "desc" : "asc";
          else { cur.col = col; cur.dir = /^(matchup|player|book|team|market|source|endpoint|role|rank|pick|sport|sportLeague|clock|startsIn)$/.test(col) ? "asc" : "desc"; }
          thead.querySelectorAll("th[data-sort-col] .sort-ind").forEach(el => { el.textContent = ""; });
          const ind = th.querySelector(".sort-ind");
          if (ind) ind.textContent = cur.dir === "asc" ? "▲" : "▼";
          onSortDone();
        });
      };
      bindTableSort("marketsThead", "markets", () => renderAll());
      bindTableSort("propsThead", "props", () => { state.propsPage = 1; renderAll(); });
      bindTableSort("oddsThead", "odds", () => { renderFuturesTab(); applyDashboardLanguage(state.lang); });
      bindTableSort("futuresThead", "futures", () => { renderFuturesTab(); applyDashboardLanguage(state.lang); });
      bindTableSort("bbGamesThead", "bbGames", () => renderAll());
      bindTableSort("bbPropsThead", "bbProps", () => renderAll());
      bindTableSort("bbSrsThead", "bbSrs", () => renderAll());
      bindTableSort("sourcesEndpointsThead", "sourcesEndpoints", () => { renderDataSourcesTab(); applyDashboardLanguage(state.lang); });
      bindTableSort("backtestSportThead", "backtestSport", () => { renderBacktestPanel(); applyDashboardLanguage(state.lang); });
      bindTableSort("liveScoresThead", "liveScores", () => { renderLiveScoresTab(); applyDashboardLanguage(state.lang); });
      bindTableSort("playingSoonThead", "playingSoon", () => { renderLiveScoresTab(); applyDashboardLanguage(state.lang); });
      document.getElementById("playingSoonTableBody")?.addEventListener("click", e => {
        const row = e.target.closest(".live-score-row");
        if (row && row.dataset.gameId) openOddsModalForGameId(row.dataset.gameId);
      });
      document.getElementById("btnFilterPlayingSoon")?.addEventListener("click", e => {
        state.filters.playingSoonOnly = !state.filters.playingSoonOnly;
        e.currentTarget.className = state.filters.playingSoonOnly
          ? "rounded-lg border border-amber-500 bg-amber-500/20 px-2.5 py-1.5 text-xs font-semibold text-amber-300 transition"
          : "rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:border-amber-500/60 hover:text-amber-300 transition";
        renderAll();
      });
      document.getElementById("liveScoresTableBody")?.addEventListener("click", e => {
        const row = e.target.closest(".live-score-row");
        if (row && row.dataset.gameId) openOddsModalForGameId(row.dataset.gameId);
      });
      document.getElementById("btnRefreshLiveScores")?.addEventListener("click", () => { setLiveCountdownSec(getLiveRefreshIntervalSec()); refreshLiveScoresFromEspn({ silent: false }); });
      document.getElementById("chkLiveAutoRefresh")?.addEventListener("change", e => { state.liveAutoRefresh = Boolean(e.target.checked); });
      setInterval(() => {
        const cdEl = document.getElementById("liveCountdownBadge");
        if (!state.liveAutoRefresh) {
          if (cdEl) cdEl.textContent = "Paused";
          return;
        }
        if (state.activeTab !== "live" && !state.autoRefreshOn) {
          if (cdEl) cdEl.textContent = "Standby";
          return;
        }
        const nextCd = Math.max(0, getLiveCountdownSec() - 1);
        setLiveCountdownSec(nextCd);
        if (cdEl) cdEl.textContent = `Next: ${nextCd}s`;
        if (nextCd === 0) {
          setLiveCountdownSec(getLiveRefreshIntervalSec());
          refreshLiveScoresFromEspn({ silent: true });
        }
      }, 1000);
      document.getElementById("btnClearCache").addEventListener("click", () => clearDataCache());
      document.getElementById("selectCalibrationSource").addEventListener("change", e => {
        state.calibrationMode = e.target.value;
        runEspnCalibration({ log: true });
        saveDataCache(); renderAll();
      });
      document.getElementById("selectBacktestMinEdge")?.addEventListener("change", () => {
        const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
        state.backtestResults = runEspnWalkForwardBacktest(state.scores, minEdge);
        renderBacktestPanel();
      });
      document.getElementById("btnRunEspnBacktest")?.addEventListener("click", () => {
        const days = Number(document.getElementById("selectBacktestDays")?.value || 14);
        const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
        fetchEspnHistoricalBacktest(days, minEdge);
      });


      document.getElementById("btnImportBacktestDataset")?.addEventListener("click", () => {
        document.getElementById("btDatasetFileInput")?.click();
      });

      document.getElementById("btDatasetFileInput")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const raw = JSON.parse(await file.text());
          const games = Array.isArray(raw) ? raw : (Array.isArray(raw?.games) ? raw.games : []);
          if (!games.length) {
            logTerminal("WARN", `${file.name}: no games array found in backtest dataset JSON.`, "warn");
            return;
          }
          mergeImportedGamesIntoScores(games);
          const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
          state.backtestResults = runEspnWalkForwardBacktest(games, minEdge);
          runEspnCalibration({ log: true });
          evaluateAllProps();
          saveDataCache();
          renderAll();
          logTerminal("BACKTEST", `Imported historical dataset (${games.length} games from ${file.name}).`);
        } catch (err) {
          logTerminal("WARN", `Dataset import error: ${err?.message || err}`, "warn");
        } finally {
          e.target.value = "";
        }
      });
      document.getElementById("btnExportBacktestDataset")?.addEventListener("click", () => {
        const games = (state.scores || []).filter(g => /ESPN/i.test(String(g.source || "")));
        if (!games.length) {
          logTerminal("WARN", "No ESPN games loaded yet. Run ESPN Backtest, Refresh ESPN, or import a dataset first.", "warn");
          return;
        }
        const dayTag = new Date().toISOString().slice(0, 10);
        downloadJsonFile(`espn-historical-dataset-${dayTag}.json`, {
          schemaVersion: "1.4.0-quant",
          exportedAt: new Date().toISOString(),
          source: "ESPN",
          games
        });
        logTerminal("EXPORT", `Exported ${games.length} historical/slate ESPN games to JSON.`);
      });

      document.getElementById("btnExportDashboardBackup")?.addEventListener("click", () => {
        const dayTag = new Date().toISOString().slice(0, 10);
        const backup = {
          schemaVersion: "1.4.0-quant",
          exportedAt: new Date().toISOString(),
          dataSettings: state.dataSettings,
          settings: state.settings,
          pregameSnapshots: state.pregameSnapshots || {},
          scores: (state.scores || []).slice(-1500),
          betBetterProps: state.betBetterProps || [],
          prizePicksProps: (state.props || []).filter(p => p.sportsbook === "PrizePicks"),
          betLedger: state.betLedger || []
        };
        downloadJsonFile(`sports-analytics-backup-${dayTag}.json`, backup);
        const fb = document.getElementById("dsSettingsFeedback");
        if (fb) fb.textContent = `Exported dashboard backup JSON (${dayTag}).`;
        logTerminal("EXPORT", `Exported dashboard backup JSON (${Object.keys(backup.pregameSnapshots).length} snapshots).`);
      });
      document.getElementById("btnImportDashboardBackup")?.addEventListener("click", () => {
        document.getElementById("backupFileInput")?.click();
      });
      document.getElementById("backupFileInput")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const fb = document.getElementById("dsSettingsFeedback");
        try {
          const parsed = JSON.parse(await file.text());
          if (!parsed || typeof parsed !== "object") throw new Error("Expected backup JSON object");
          if (parsed.dataSettings && typeof parsed.dataSettings === "object") {
            Object.assign(state.dataSettings, parsed.dataSettings);
            syncDataSettingsForm();
          }
          const importedSettings = (parsed.settings && typeof parsed.settings === "object")
            ? parsed.settings
            : (parsed.modelParams && typeof parsed.modelParams === "object" ? parsed.modelParams : null);
          if (importedSettings) {
            Object.assign(state.settings, importedSettings);
          }
          const importedSnaps = (parsed.pregameSnapshots && typeof parsed.pregameSnapshots === "object")
            ? parsed.pregameSnapshots
            : (parsed.clientOddsSnapshots && typeof parsed.clientOddsSnapshots === "object" ? parsed.clientOddsSnapshots : null);
          if (importedSnaps) {
            state.pregameSnapshots = { ...(state.pregameSnapshots || {}), ...importedSnaps };
          }
          if (Array.isArray(parsed.scores) && parsed.scores.length) {
            mergeImportedGamesIntoScores(parsed.scores);
          }
          if (Array.isArray(parsed.espnHistoricalDataset?.games) && parsed.espnHistoricalDataset.games.length) {
            mergeImportedGamesIntoScores(parsed.espnHistoricalDataset.games);
            const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
            state.backtestResults = runEspnWalkForwardBacktest(parsed.espnHistoricalDataset.games, minEdge);
          }
          if (Array.isArray(parsed.betBetterProps) && parsed.betBetterProps.length) {
            state.betBetterProps = dedupePropsList([...parsed.betBetterProps, ...(state.betBetterProps || [])]).slice(0, 5000);
            state.props = dedupePropsList([...(state.props || []).filter(p => p.sportsbook !== "BetBetter"), ...state.betBetterProps]);
          }
          if (Array.isArray(parsed.prizePicksProps) && parsed.prizePicksProps.length) {
            state.props = dedupePropsList([...parsed.prizePicksProps, ...(state.props || [])]);
          }
          if (Array.isArray(parsed.betLedger) && parsed.betLedger.length) {
            state.betLedger = parsed.betLedger;
          }
          evaluateAllProps();
          saveDataCache();
          renderAll();
          if (fb) fb.textContent = `Imported backup from ${file.name}.`;
          logTerminal("IMPORT", `Restored dashboard backup from ${file.name}.`);
        } catch (err) {
          if (fb) fb.textContent = `Backup import error: ${err?.message || err}`;
          logTerminal("WARN", `Backup import error: ${err?.message || err}`, "warn");
        } finally {
          e.target.value = "";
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

      document.getElementById("btnAutoRefresh").addEventListener("click", () => {
        state.autoRefreshOn = !state.autoRefreshOn;
        const dot = document.getElementById("autoRefreshDot"), lbl = document.getElementById("autoRefreshLabel");
        if (state.autoRefreshTimer) { clearInterval(state.autoRefreshTimer); state.autoRefreshTimer = null; }
        if (state.autoRefreshOn) {
          const sec = Math.max(15, Math.min(600, Number(state.dataSettings?.autoRefreshSec) || 60));
          dot.className = "h-2 w-2 rounded-full bg-emerald-400 animate-pulse"; lbl.textContent = `Auto: ${sec}s`;
          state.autoRefreshTimer = setInterval(() => refreshFromEspn(), sec * 1000);
        } else { dot.className = "h-2 w-2 rounded-full bg-slate-500"; lbl.textContent = "Auto: Off"; }
      });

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
      const syncSearchMarketsClearBtn = () => {
        const inp = document.getElementById("searchMarkets");
        const clr = document.getElementById("btnClearSearchMarkets");
        if (clr && inp) clr.classList.toggle("hidden", !inp.value.length);
      };
      const debouncedMarketSearch = debounce(() => renderAll(), 120);
      document.getElementById("searchMarkets")?.addEventListener("input", e => {
        state.filters.marketSearch = e.target.value;
        syncSearchMarketsClearBtn();
        debouncedMarketSearch();
      });
      document.getElementById("searchMarkets")?.addEventListener("keydown", e => {
        if (e.key === "Escape" && e.target.value) {
          e.target.value = "";
          state.filters.marketSearch = "";
          syncSearchMarketsClearBtn();
          renderAll();
        }
      });
      document.getElementById("btnClearSearchMarkets")?.addEventListener("click", () => {
        const inp = document.getElementById("searchMarkets");
        if (inp) { inp.value = ""; inp.focus(); }
        state.filters.marketSearch = "";
        syncSearchMarketsClearBtn();
        renderAll();
      });
      const debouncedPropSearch = debounce(() => renderAll(), 120);
      document.getElementById("searchProps").addEventListener("input", e => { state.filters.propSearch = e.target.value; state.propsPage = 1; debouncedPropSearch(); });
      document.getElementById("filterPropSignal").addEventListener("change", e => { state.filters.propSignal = e.target.value; state.propsPage = 1; renderAll(); });
      document.getElementById("propMarketPills").addEventListener("click", e => {
        const btn = e.target.closest(".prop-market-pill");
        if (!btn) return;
        state.filters.propMarket = btn.dataset.market || "ALL";
        state.propsPage = 1;
        renderAll();
      });
      document.getElementById("btnToggleAllMarkets").addEventListener("click", () => {
        state.showAllMarkets = !state.showAllMarkets;
        renderAll();
      });
      document.getElementById("filterPropBook").addEventListener("change", e => { state.filters.propBook = e.target.value; state.propsPage = 1; renderAll(); });
      document.getElementById("filterTeamOu")?.addEventListener("change", e => { state.filters.teamOu = e.target.value || "ALL"; renderAll(); });
      document.getElementById("sortMarkets").addEventListener("change", e => {
        state.filters.sortMarkets = e.target.value;
        state.tableSort.markets.col = null;
        document.querySelectorAll("#marketsThead th[data-sort-col] .sort-ind").forEach(el => { el.textContent = ""; });
        renderAll();
      });
      document.getElementById("sortProps").addEventListener("change", e => {
        state.filters.sortProps = e.target.value;
        state.tableSort.props.col = null;
        document.querySelectorAll("#propsThead th[data-sort-col] .sort-ind").forEach(el => { el.textContent = ""; });
        state.propsPage = 1;
        renderAll();
      });
      document.getElementById("btnPropsPrev").addEventListener("click", () => { if (state.propsPage > 1) { state.propsPage--; renderAll(); } });
      document.getElementById("btnPropsNext").addEventListener("click", () => { state.propsPage++; renderAll(); });
      document.getElementById("filterFuturesMarket").addEventListener("change", () => { renderFuturesTab(); applyDashboardLanguage(state.lang); });
      document.getElementById("filterOddsProvider").addEventListener("change", () => { renderFuturesTab(); applyDashboardLanguage(state.lang); });
      const debouncedBbSearch = debounce(() => renderAll(), 120);
      document.getElementById("searchBetBetter")?.addEventListener("input", e => { state.filters.bbSearch = e.target.value; debouncedBbSearch(); });
      document.getElementById("filterBetBetterType")?.addEventListener("change", e => { state.filters.bbType = e.target.value; renderAll(); });
      document.querySelectorAll(".bb-nav-pill").forEach(btn => btn.addEventListener("click", () => { state.filters.bbType = btn.dataset.bbType || "ALL"; renderAll(); }));
      document.getElementById("filterBetBetterSignal")?.addEventListener("change", e => { state.filters.bbSignal = e.target.value; renderAll(); });
      document.getElementById("btnTabSyncBetBetter")?.addEventListener("click", () => document.getElementById("btnRefreshBetBetter")?.click());
      ["betBetterPredBody", "bbTopProbableMoneylinesBody", "bbTopProbableSpreadsBody"].forEach(cid => {
        document.getElementById(cid)?.addEventListener("click", e => {
          const infoBtn = e.target.closest(".btn-game-info");
          if (infoBtn && infoBtn.dataset.infoGameId) {
            e.stopPropagation();
            openOddsModalForGameId(infoBtn.dataset.infoGameId);
            return;
          }
          const row = e.target.closest(".bb-game-row");
          if (row && row.dataset.gameId) openOddsModalForGameId(row.dataset.gameId);
        });
      });
      document.getElementById("betBetterPropsBody")?.addEventListener("click", e => {
        const infoBtn = e.target.closest(".btn-prop-info");
        if (infoBtn && infoBtn.dataset.infoPropId) {
          e.stopPropagation();
          openPropModalById(infoBtn.dataset.infoPropId);
          return;
        }
        const row = e.target.closest(".bb-prop-row");
        if (row && row.dataset.propId) openPropModalById(row.dataset.propId);
      });

      async function ingestBetBetterPropsJson(rawInput, leaguePath) {
        const fb = document.getElementById("bbImportFeedback");
        try {
          const parsedJson = typeof rawInput === "string" ? JSON.parse(rawInput) : rawInput;
          const arr = extractBetBetterArray(parsedJson);
          if (!arr.length) {
            if (fb) fb.textContent = "Valid JSON, but no picks/props array found (expected { picks: [...] }).";
            return 0;
          }
          const cfg = BETBETTER_LEAGUES.find(l => l.path === leaguePath) || { path: leaguePath || "soccer/epl", sportCat: String(leaguePath || "").startsWith("soccer") ? "soccer" : "basketball", league: String(leaguePath || "EPL").split("/").pop().toUpperCase() };
          const parsed = parseBetBetterProps(arr, { ...cfg, imported: true });
          if (!parsed.length) {
            if (fb) fb.textContent = "No valid BetBetter prop picks could be parsed.";
            return 0;
          }
          state.betBetterProps = dedupePropsList([...parsed, ...(state.betBetterProps || [])]).slice(0, 5000);
          const nonBbProps = (state.props || []).filter(p => p.sportsbook !== "BetBetter");
          state.props = dedupePropsList([...nonBbProps, ...state.betBetterProps]);
          if (state.dataSettings.enableEspnStats) {
            await refreshAllTrackedPlayers(parsed, 24, false).catch(() => {});
          }
          evaluateAllProps();
          saveDataCache();
          renderProviderSyncBadge();
          renderAll();
          if (fb) fb.textContent = `Imported ${parsed.length} BetBetter props into BetBetter page!`;
          logTerminal("PARSE", `Imported ${parsed.length} BetBetter props (${cfg.league}) into BetBetter page.`);
          return parsed.length;
        } catch (err) {
          if (fb) fb.textContent = `Invalid JSON: ${err.message}`;
          return 0;
        }
      }

      document.getElementById("btnToggleBbImport")?.addEventListener("click", () => {
        document.getElementById("bbImportPanel")?.classList.toggle("hidden");
      });
      document.getElementById("btnImportBbProps")?.addEventListener("click", async () => {
        const txt = document.getElementById("bbPropsJsonInput")?.value?.trim();
        const lg = document.getElementById("bbImportLeague")?.value || "soccer/epl";
        if (!txt) {
          const fb = document.getElementById("bbImportFeedback");
          if (fb) fb.textContent = "Paste BetBetter JSON ({ picks: [...] }) or choose a JSON file first.";
          return;
        }
        await ingestBetBetterPropsJson(txt, lg);
      });
      document.getElementById("bbPropsFileInput")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const fb = document.getElementById("bbImportFeedback");
        try {
          const txt = await file.text();
          const area = document.getElementById("bbPropsJsonInput");
          if (area) area.value = txt;
          const lg = document.getElementById("bbImportLeague")?.value || "soccer/epl";
          await ingestBetBetterPropsJson(txt, lg);
        } catch (err) {
          if (fb) fb.textContent = `File read error: ${err?.message || err}`;
        } finally {
          e.target.value = "";
        }
      });
      document.getElementById("btnClearBbImported")?.addEventListener("click", () => {
        state.betBetterProps = [];
        state.props = (state.props || []).filter(p => p.sportsbook !== "BetBetter");
        saveDataCache();
        renderProviderSyncBadge();
        renderAll();
        const fb = document.getElementById("bbImportFeedback");
        if (fb) fb.textContent = "Cleared BetBetter props.";
      });
    }

    return Object.freeze({ bindEvents });
  }

  return Object.freeze({ createCoreBindings });
});
