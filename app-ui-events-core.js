/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-events-core.js — Navigation, Filters, Tables & Modal Clicks (UMD)
 *
 * Developer Notes:
 * - Binds navigation pills, search/filter inputs, table sorting, live-tab
 *   row clicks, pagination and BetBetter filter/modal listeners.
 * - Refresh, calibration and import/export listeners live in sibling modules.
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
      applyDashboardLanguage,
      autoRefreshStore,
      debounce,
      getLiveCountdownSec,
      getLiveRefreshIntervalSec,
      openOddsModalForGameId,
      openPropModalById,
      refreshLiveScoresFromEspn,
      renderAll,
      renderBacktestPanel,
      renderCalendarTab,
      renderDataSourcesTab,
      renderFuturesTab,
      renderGolfTab,
      renderLiveScoresTab,
      renderRecapAndStandingsTab,
      setLiveCountdownSec,
      state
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
      document.querySelectorAll(".nav-tab").forEach(btn => btn.addEventListener("click", () => { state.activeTab = btn.dataset.tab; if (btn.dataset.tab === "props") { if (typeof window.AppUI?.ensurePropsLoaded === "function") window.AppUI.ensurePropsLoaded(); else window.AppUI?.ensurePropsEvaluated?.(); window.AppUI?.ensurePropsHydrated?.(); } renderAll(); }));
      const debouncedCalendarSearch = debounce(() => renderCalendarTab(), 150);
      document.getElementById("calendarSearchInput")?.addEventListener("input", (e) => { state.calendarSearch = e.target.value; debouncedCalendarSearch(); });
      document.getElementById("calendarDateSelect")?.addEventListener("change", (e) => { state.calendarDateFilter = e.target.value; renderCalendarTab(); });
      document.getElementById("calendarStatusSelect")?.addEventListener("change", (e) => { state.calendarStatusFilter = e.target.value; renderCalendarTab(); });
      const debouncedRecapSearch = debounce(() => renderRecapAndStandingsTab(), 150);
      document.getElementById("recapSearchInput")?.addEventListener("input", (e) => { state.recapSearch = e.target.value; debouncedRecapSearch(); });
      document.getElementById("standingsLeagueSelect")?.addEventListener("change", (e) => { state.standingsLeagueFilter = e.target.value; renderRecapAndStandingsTab(); });
      const debouncedGolfSearch = debounce(() => renderGolfTab(), 150);
      document.getElementById("golfSearchInput")?.addEventListener("input", (e) => { state.golfSearch = e.target.value; debouncedGolfSearch(); });
      document.getElementById("golfSortSelect")?.addEventListener("change", (e) => { state.golfSort = e.target.value; renderGolfTab(); });
      document.getElementById("golfTournamentPills")?.addEventListener("click", (e) => {
        const btn = e.target.closest(".golf-tour-pill");
        if (!btn) return;
        state.selectedGolfTournamentId = btn.dataset.golfId;
        renderGolfTab();
      });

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
        thead.addEventListener("keydown", e => {
          if (e.key !== "Enter" && e.key !== " ") return;
          const th = e.target && typeof e.target.closest === "function" ? e.target.closest("th[data-sort-col]") : null;
          if (!th) return;
          e.preventDefault();
          th.click();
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
        if (state.activeTab !== "live" && !autoRefreshStore.getAutoRefreshOn()) {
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

      const syncSearchMarketsClearBtn = () => {
        const inp = document.getElementById("searchMarkets");
        const clr = document.getElementById("btnClearSearchMarkets");
        if (clr && inp) clr.classList.toggle("hidden", !inp.value.length);
      };
      const debouncedMarketSearch = debounce(() => renderAll(), 150);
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
      const debouncedPropSearch = debounce(() => renderAll(), 150);
      document.getElementById("searchProps").addEventListener("input", e => { state.filters.propSearch = e.target.value; state.propsPage = 1; debouncedPropSearch(); });
      document.getElementById("filterPropSignal").addEventListener("change", e => { state.filters.propSignal = e.target.value; state.propsPage = 1; renderAll(); });
      document.getElementById("filterPropQueue")?.addEventListener("change", e => { state.filters.propQueue = e.target.value || "PLAYABLE"; state.propsPage = 1; renderAll(); });
      document.getElementById("chkPropPaperMode")?.addEventListener("change", e => { state.filters.propPaperMode = Boolean(e.target.checked); state.propsPage = 1; renderAll(); });
      document.getElementById("propMarketPills").addEventListener("click", e => { const btn = e.target.closest(".prop-market-pill"); if (!btn) return; state.filters.propMarket = btn.dataset.market || "ALL"; state.propsPage = 1; renderAll(); });
      document.getElementById("btnToggleAllMarkets").addEventListener("click", () => { state.showAllMarkets = !state.showAllMarkets; renderAll(); });
      document.getElementById("propTierPills")?.addEventListener("click", e => { const btn = e.target.closest(".prop-tier-pill"); if (!btn) return; state.filters.propTier = btn.dataset.tier || "ALL"; state.propsPage = 1; renderAll(); });
      document.getElementById("propOddsPills")?.addEventListener("click", e => { const btn = e.target.closest(".prop-odds-pill"); if (!btn) return; state.filters.propOdds = btn.dataset.odds || "ALL"; state.propsPage = 1; renderAll(); });
      document.getElementById("filterPropEvent")?.addEventListener("change", e => { state.filters.propEvent = e.target.value || "ALL"; state.filters.propTeam = "ALL"; state.propsPage = 1; renderAll(); });
      document.getElementById("filterPropTeam")?.addEventListener("change", e => { state.filters.propTeam = e.target.value || "ALL"; state.propsPage = 1; renderAll(); });
      document.getElementById("chkPropGroupMatch")?.addEventListener("change", e => { state.filters.propGroup = Boolean(e.target.checked); state.propsPage = 1; renderAll(); });
      for (const [id, fn] of [["btnPropStatSyncPause", "pause"], ["btnPropStatSyncResume", "resume"], ["providerStatSyncPause", "pause"], ["providerStatSyncResume", "resume"]]) document.getElementById(id)?.addEventListener("click", () => { try { window.AppPropStatSync?.[fn]?.(); } catch (_) {} });
      document.getElementById("filterPropBook").addEventListener("change", e => { state.filters.propBook = e.target.value; state.propsPage = 1; renderAll(); });
      const __propEventSel = document.getElementById("filterPropEvent"); if (__propEventSel) __propEventSel.addEventListener("change", e => { state.filters.propEvent = e.target.value || "ALL"; state.propsPage = 1; renderAll(); });
      const __propTeamSel = document.getElementById("filterPropTeam"); if (__propTeamSel) __propTeamSel.addEventListener("change", e => { state.filters.propTeam = e.target.value || "ALL"; state.propsPage = 1; renderAll(); });
      const __propOddsSel = document.getElementById("filterPropOdds"); if (__propOddsSel) __propOddsSel.addEventListener("change", e => { state.filters.propOdds = e.target.value || "ALL"; state.propsPage = 1; renderAll(); });
      const __propGroupSel = document.getElementById("filterPropGroup"); if (__propGroupSel) __propGroupSel.addEventListener("change", e => { state.filters.propGroup = e.target.value || "none"; state.propsPage = 1; renderAll(); });
      const __propGroupChk = document.getElementById("chkPropGroupByMatch"); if (__propGroupChk) __propGroupChk.addEventListener("change", e => { state.filters.propGroup = e.target.checked ? "match" : "none"; if (__propGroupSel) __propGroupSel.value = state.filters.propGroup; state.propsPage = 1; renderAll(); });
      const __propGroupBtn = document.getElementById("btnGroupByMatch"); if (__propGroupBtn) __propGroupBtn.addEventListener("click", () => { state.filters.propGroup = (state.filters.propGroup === "match") ? "none" : "match"; if (__propGroupChk) __propGroupChk.checked = state.filters.propGroup === "match"; if (__propGroupSel) __propGroupSel.value = state.filters.propGroup; state.propsPage = 1; renderAll(); });
      const __oddsPillHandler = (e) => { const btn = e.target.closest(".prop-odds-pill"); if (!btn) return; state.filters.propOdds = btn.dataset.odds || "ALL"; state.propsPage = 1; renderAll(); }; document.getElementById("propOddsPills")?.addEventListener("click", __oddsPillHandler); document.getElementById("highOddsPills")?.addEventListener("click", __oddsPillHandler);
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
      document.getElementById("filterOddsLeague")?.addEventListener("change", e => { if (state.filters) state.filters.oddsLeague = e.target.value || "ALL"; renderFuturesTab(); applyDashboardLanguage(state.lang); });
      const hidePinnacleChk = document.getElementById("chkHidePinnacleOdds");
      const syncPinnacleOptions = () => {
        for (const id of ["filterPropBook", "selectSportsbook"]) {
          const sel = document.getElementById(id);
          for (const opt of Array.from(sel?.options || [])) if (/pinnacle/i.test(String(opt.value || ""))) { opt.hidden = Boolean(state.hidePinnacleOdds); opt.disabled = Boolean(state.hidePinnacleOdds); opt.style.display = state.hidePinnacleOdds ? "none" : ""; }
        }
        if (state.hidePinnacleOdds && /pinnacle/i.test(String(state.filters?.sportsbook || ""))) {
          state.filters.sportsbook = "PRIMARY";
          const sb = document.getElementById("selectSportsbook"); if (sb) sb.value = "PRIMARY";
        }
        if (state.hidePinnacleOdds && /pinnacle/i.test(String(state.filters?.propBook || ""))) {
          state.filters.propBook = "ALL";
          const pb = document.getElementById("filterPropBook"); if (pb) pb.value = "ALL";
        }
      };
      if (hidePinnacleChk) {
        hidePinnacleChk.checked = Boolean(state.hidePinnacleOdds);
        syncPinnacleOptions();
        hidePinnacleChk.addEventListener("change", e => {
          state.hidePinnacleOdds = Boolean(e.target && e.target.checked);
          try { localStorage.setItem("sa_hide_pinnacle_odds", state.hidePinnacleOdds ? "1" : "0"); } catch (_) {}
          try { const P = window.EnginePropPricing; if (P && typeof P.priceTieredProps === "function") { const opts = { hidePinnacle: state.hidePinnacleOdds, minEvPct: state.dataSettings?.minEvPct, nowMs: Date.now() }; P.priceTieredProps(state.props || [], opts); P.priceTieredProps(state.betBetterProps || [], opts); } } catch (_) {}
          syncPinnacleOptions();
          try { if (window.AppUiUx && typeof window.AppUiUx.syncUrlFromState === "function") window.AppUiUx.syncUrlFromState(); } catch (_) {}
          renderAll();
        });
      }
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
      const helpPanel = document.getElementById("helpPanel");
      const helpBtn = document.getElementById("btnOpenHelp");
      if (helpPanel && helpBtn) {
        const setHelpOpen = (open) => {
          helpPanel.classList.toggle("hidden", !open);
          helpPanel.classList.toggle("flex", Boolean(open));
          if (typeof helpBtn.setAttribute === "function") helpBtn.setAttribute("aria-expanded", String(Boolean(open)));
          if (open) {
            const close = document.getElementById("btnCloseHelp");
            if (close && typeof close.focus === "function") { try { close.focus(); } catch (_) {} }
          }
        };
        helpBtn.addEventListener("click", () => setHelpOpen(true));
        helpPanel.addEventListener("click", (e) => {
          const t = e && e.target;
          if (t && (t.id === "helpPanel" || (typeof t.closest === "function" && t.closest("#btnCloseHelp")))) setHelpOpen(false);
        });
        document.addEventListener("keydown", (e) => {
          if (e && e.key === "Escape" && !helpPanel.classList.contains("hidden")) {
            setHelpOpen(false);
            if (typeof helpBtn.focus === "function") helpBtn.focus();
          }
        });
      }
    }
    return Object.freeze({ bindEvents });
  }

  return Object.freeze({ createCoreBindings });
});
