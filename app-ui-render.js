/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-render.js — Dashboard Language, KPI & Full Re-Render Loop (UMD)
 *
 * Developer Notes:
 * - Extracted from app-ui.js; owns the tab visibility list.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiRender = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  function createRenderTools(ctx) {
    const {
      ALL_ESPN_LEAGUES,
      CAL,
      SPORT_CONFIG,
      buildScoreLookupIndex,
      cmpNullableNum,
      cmpNullableOdds,
      escapeHtml,
      evaluateAllMatchups,
      evaluateAllMatchupsProgressive,
      getGameTimeMs,
      isGameLive,
      isGamePlayingSoon,
      isPropGameConcluded,
      ratingStore,
      renderBetBetterPage,
      renderBetLedger,
      renderCalendarTab,
      renderCharts,
      renderDataSourcesTab,
      renderFuturesTab,
      renderGolfTab,
      renderLab,
      renderLiveScoresTab,
      renderMarketsTable,
      renderPropMarketPills,
      renderPropsTable,
      renderProviderSyncBadge,
      renderRecapAndStandingsTab,
      state,
      updateCacheUi
    } = ctx;
  const _I18N = (typeof window !== "undefined" && window.DashboardI18n) ? window.DashboardI18n : null;
  function applyDashboardLanguage(lang = state.lang) {
    if (_I18N?.applyDashboardLanguage) return _I18N.applyDashboardLanguage(lang, (c) => { state.lang = c; });
  }
  function renderCalibrationKpis() { if (CAL && typeof CAL.renderCalibrationKpis === "function") CAL.renderCalibrationKpis(ratingStore.calibration?.probCal, document); }
  function collectFilteredMarkets(evaluatedMarkets) {
    const hasNum = ((typeof globalThis !== "undefined" && globalThis.RendererCore) || (typeof require === "function" ? require("./renderer-core.js") : null)).hasNum;
    return (Array.isArray(evaluatedMarkets) ? evaluatedMarkets : []).filter(m => { if (state.sportCat !== "all" && m.sport !== state.sportCat) return false; if (state.leagueFilter !== "ALL" && String(m.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false; if (state.filters.playingSoonOnly && !isGamePlayingSoon(m, 3) && !isGameLive(m)) return false; if (m.bestEdgePct < state.settings.minEdge) return false; const maxEvRaw = state.filters && state.filters.maxEvPct; const maxEvLim = (maxEvRaw === "" || maxEvRaw === null || maxEvRaw === undefined) ? null : Number(maxEvRaw); if (maxEvLim !== null && Number.isFinite(maxEvLim) && maxEvLim > 0 && Number(m.bestEv) > maxEvLim) return false; if (Number(state.filters.minWinProb) > 0 && Math.max(m.mlHomeProb ?? 0, m.mlAwayProb ?? 0) < Number(state.filters.minWinProb)) return false; const ouF = state.filters.teamOu || "ALL"; if (ouF === "TEAM_REC" && Math.max(m.homeOuProb, m.awayOuProb) < 0.55) return false; if (ouF === "TEAM_OVER" && m.homeOuSide !== "OVER" && m.awayOuSide !== "OVER") return false; if (ouF === "TEAM_UNDER" && m.homeOuSide !== "UNDER" && m.awayOuSide !== "UNDER") return false; if (ouF === "GAME_REC" && !(hasNum(m.gameOuProb) && Number(m.gameOuProb) >= 0.55)) return false; if (state.filters.marketSearch && state.filters.marketSearch.trim()) { const tokens = state.filters.marketSearch.trim().toLowerCase().split(/\s+/); const hay = `${m.away} ${m.awayFull} ${m.home} ${m.homeFull} ${m.league} ${m.espnLeague || ""} ${m.sport} ${SPORT_CONFIG[m.sport]?.label || ""} ${m.bookName || ""} ${m.mlRecTeam || ""} ${m.spRecTeam || ""}`.toLowerCase(); if (!tokens.every(tok => hay.includes(tok))) return false; } return true; });
  }
  function kpiFilterSignature() { const s = state || {}, f = s.filters || {}; return [s.sportCat || "all", s.leagueFilter || "ALL", s.settings && s.settings.minEdge, f.playingSoonOnly ? 1 : 0, f.minWinProb || 0, f.teamOu || "ALL", f.marketSearch || "", f.maxEvPct || ""].join("|"); }
  function commitFinalKpiSnapshot() {
    const cal = (ratingStore.calibration && ratingStore.calibration.probCal) || {}, cacheKey = `${state.lastUpdated || 0}:${(state.scores || []).length}:${(state.props || []).length}:${Number(cal.sampleCount) || 0}|${kpiFilterSignature()}`; let finalKpiSnapshot, kpiPending = false;
    if (state._kpiCache && state._kpiCache.key === cacheKey && state._kpiCache.snapshot) { finalKpiSnapshot = { ...state._kpiCache.snapshot }; } else {
      let rows = (Array.isArray(state._lastEvaluatedMarkets) && state._lastEvaluatedMarkets.length) ? state._lastEvaluatedMarkets : [];
      if (!rows.length && typeof evaluateAllMatchupsProgressive === "function") { const prog = evaluateAllMatchupsProgressive({ onDone: () => { if (state && !state.isRefreshing && typeof setTimeout === "function") setTimeout(() => { try { renderAll(); } catch (_) {} }, 0); } }); rows = prog && Array.isArray(prog.rows) ? prog.rows : []; kpiPending = Boolean(prog && prog.pending); if (rows.length) state._lastEvaluatedMarkets = rows; }
      else if (!rows.length && typeof evaluateAllMatchups === "function") { rows = evaluateAllMatchups(state.scores); state._lastEvaluatedMarkets = rows; if (typeof setTimeout === "function") setTimeout(() => { try { renderAll(); } catch (_) {} }, 0); }
      const fm = collectFilteredMarkets(rows); let clearFavorites = 0, topWinProb = 0; for (let i = 0; i < fm.length; i++) { const m = fm[i], mx = Math.max(m.mlHomeProb ?? 0, m.mlAwayProb ?? 0); if (mx >= 0.55) clearFavorites++; if (mx > topWinProb) topWinProb = mx; }
      const brier = cal.brierCal === null || cal.brierCal === undefined ? null : Number(cal.brierCal), ece = cal.eceCal === null || cal.eceCal === undefined ? null : Number(cal.eceCal), calibrationGames = Number(cal.sampleCount) || 0;
      finalKpiSnapshot = { gamesAnalyzed: fm.length, clearFavorites, topWinProb, brier, ece, calibrationGames }; state._kpiCache = { key: cacheKey, snapshot: finalKpiSnapshot };
    }
    state.marketsEvaluating = kpiPending; state._lastKpiGames = finalKpiSnapshot.gamesAnalyzed; if (typeof document !== "undefined") { const gEl = document.getElementById("kpiGames"), fEl = document.getElementById("kpiEvPicks"), tEl = document.getElementById("kpiTopEdge"); if (gEl) gEl.textContent = String(finalKpiSnapshot.gamesAnalyzed); if (fEl) fEl.textContent = String(finalKpiSnapshot.clearFavorites); if (tEl) tEl.textContent = finalKpiSnapshot.topWinProb > 0 ? `Top Win Prob: ${(finalKpiSnapshot.topWinProb * 100).toFixed(1)}%` : "Top Win Prob: —"; renderCalibrationKpis(); } state.finalKpiSnapshot = { ...finalKpiSnapshot, committedAt: Date.now() };
    return state.finalKpiSnapshot;
  }
  let _renderBatchRaf = null, _renderBatchTimer = null;
  function renderAllBatched() { const run = () => { _renderBatchRaf = null; _renderBatchTimer = null; try { renderAll(); } catch (_) {} }; if (typeof requestAnimationFrame === "function") { if (_renderBatchRaf !== null || _renderBatchTimer !== null) return; _renderBatchRaf = requestAnimationFrame(run); return; } if (_renderBatchTimer !== null) return; if (typeof setTimeout === "function") { _renderBatchTimer = setTimeout(run, 0); return; } run(); }
  function renderAll() {
    document.querySelectorAll(".sport-pill").forEach(btn => { const active = btn.dataset.sport === state.sportCat; btn.className = active ? "sport-pill shrink-0 whitespace-nowrap rounded-full bg-[#A8C7FA] px-3 py-1.5 text-[#062E6F] text-xs font-semibold transition" : "sport-pill shrink-0 whitespace-nowrap rounded-full bg-[#282A31] px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white"; });
    const leagueBox = document.getElementById("leaguePills");
    if (leagueBox) {
      const visibleLeagues = state.sportCat === "all" ? ALL_ESPN_LEAGUES : ALL_ESPN_LEAGUES.filter(l => l.sportCat === state.sportCat);
      const btns = [{ label: "ALL", text: "All Leagues" }, ...visibleLeagues.map(l => ({ label: l.label, text: l.label }))];
      const golfStatPill = state.sportCat === "golf"
        ? `<button type="button" id="btnSubbarGolfStats" class="rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${state.activeTab === "golf" ? "bg-emerald-500 text-slate-950" : "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"}">Golf Stats &amp; Sim</button>`
        : "";
      leagueBox.innerHTML = golfStatPill + btns.map(b => {
        const active = state.leagueFilter === b.label;
        return `<button type="button" data-league="${escapeHtml(b.label)}" class="league-pill rounded px-2 py-0.5 text-[11px] font-semibold transition ${active ? "bg-indigo-500 text-white" : "bg-slate-800/70 text-slate-400 hover:bg-slate-800 hover:text-slate-200"}">${escapeHtml(b.text)}</button>`;
      }).join("");
    }
    document.querySelectorAll(".nav-tab").forEach(btn => {
      const active = btn.dataset.tab === state.activeTab;
      btn.className = active
        ? "nav-tab shrink-0 whitespace-nowrap rounded-md bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition"
        : "nav-tab shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium text-slate-400 transition hover:text-slate-200";
      if (btn.setAttribute) { btn.setAttribute("aria-selected", active ? "true" : "false"); btn.setAttribute("tabindex", active ? "0" : "-1"); }
    });
    document.querySelectorAll("#mobileBottomNav [data-mobile-tab]").forEach(btn => {
      const active = btn.dataset.mobileTab === state.activeTab;
      btn.classList.toggle("text-sky-300", active);
      btn.classList.toggle("text-slate-300", !active);
      if (btn.setAttribute) btn.setAttribute("aria-current", active ? "page" : "false");
    });
    ["live", "markets", "props", "betbetter", "calendar", "recap", "golf", "futures", "lab", "ledger", "sources", "intel"].forEach(t => document.getElementById(`tab-${t}`)?.classList.toggle("hidden", state.activeTab !== t));
    const mwEl = document.getElementById("inputModelWeight");
    if (mwEl) { const wPct = Math.round(Math.max(0, Math.min(0.15, Number(state.settings.bbWeight) || 0)) * 100); mwEl.value = String(wPct); const lblW = document.getElementById("lblModelWeight"); if (lblW) lblW.textContent = `${wPct}%`; }
    const kmEl = document.getElementById("inputKellyMult");
    if (kmEl) { kmEl.value = String(Math.round(state.settings.kellyMult * 100)); const lblKm = document.getElementById("lblKellyMult"); if (lblKm) lblKm.textContent = `${(Number.isFinite(Number(state.settings?.kellyMult)) ? Number(state.settings.kellyMult) : 0.25).toFixed(2)}x`; }
    const meEl = document.getElementById("selectMinEdge");
    if (meEl && meEl.value !== String(state.settings.minEdge)) meEl.value = String(state.settings.minEdge); for (const id of ["inputMaxEvMarkets", "inputMaxEvLab"]) { const el = document.getElementById(id); const v = String(state.filters?.maxEvPct ?? ""); if (el && el.value !== v) el.value = v; }
    const sbEl = document.getElementById("selectSportsbook"); if (sbEl && state.filters.sportsbook && sbEl.value !== state.filters.sportsbook) sbEl.value = state.filters.sportsbook;
    const hidePinnacleOdds = Boolean(state && state.hidePinnacleOdds);
    for (const selId of ["selectSportsbook", "filterPropBook"]) { const sel = document.getElementById(selId); if (!sel) continue; for (const opt of Array.from(sel.options || [])) { const isPin = /pinnacle/i.test(String(opt.value || "")) || /pinnacle/i.test(String(opt.textContent || "")); if (isPin) { opt.disabled = hidePinnacleOdds; opt.hidden = hidePinnacleOdds; } } if (hidePinnacleOdds && /pinnacle/i.test(String(sel.value || ""))) { sel.value = selId === "selectSportsbook" ? "PRIMARY" : "ALL"; if (state && state.filters) { if (selId === "selectSportsbook") state.filters.sportsbook = "PRIMARY"; else state.filters.propBook = "ALL"; } } }
    document.getElementById("dataTerminalPanel")?.classList.toggle("hidden", !state.terminalVisible); document.getElementById("toggleTerminalLabel").textContent = state.terminalVisible ? "Hide Terminal" : "Show Terminal";
    document.getElementById("dataSourceBadge").textContent = state.dataSource;
    renderProviderSyncBadge();
    const configuredSports = Object.keys(SPORT_CONFIG).length;
    const activeSports = new Set((state.scores || []).map(g => g && (g.sportCat || g.sport)).filter(Boolean)).size;
    document.getElementById("statusMessage").textContent =
      `Showing ${state.sportCat === "all" ? `${activeSports} active / ${configuredSports} configured sports` : SPORT_CONFIG[state.sportCat]?.label || state.sportCat} · Last synced ${new Date(state.lastUpdated || Date.now()).toLocaleTimeString()}`;
    let evaluatedMarkets = [];
    if (state.isRefreshing) { // Boot/stage renders must not start matchup KPI jobs on partial odds data.
      evaluatedMarkets = Array.isArray(state._lastEvaluatedMarkets) ? state._lastEvaluatedMarkets : [];
      state.marketsEvaluating = true;
    } else if (typeof evaluateAllMatchupsProgressive === "function") {
      const progressive = evaluateAllMatchupsProgressive({
        onDone: () => { if (!state.isRefreshing && typeof setTimeout === "function") setTimeout(() => renderAll(), 0); }
      });
      evaluatedMarkets = progressive && Array.isArray(progressive.rows) ? progressive.rows : [];
      const prevRows = Array.isArray(state._lastEvaluatedMarkets) ? state._lastEvaluatedMarkets : [];
      if ((!evaluatedMarkets.length && prevRows.length) && progressive && progressive.pending) evaluatedMarkets = prevRows;
      state.marketsEvaluating = Boolean(progressive && progressive.pending);
    } else {
      evaluatedMarkets = evaluateAllMatchups();
      state.marketsEvaluating = false;
    }
    state._lastEvaluatedMarkets = evaluatedMarkets;
    // Freeze and log pregame forward-test predictions before kickoff.
    try { window.AppUiResearch?.onRender?.(evaluatedMarkets, state); } catch (_) {}
    // Evaluate watchlist alerts and dispatch notifications on every dashboard render,
    // not only when the Intelligence tab is open.
    try { window.AppUiIntel?.syncWatchlistAlerts?.(); } catch (_) {}
    const hasNum = ((typeof globalThis !== "undefined" && globalThis.RendererCore) || (typeof require === "function" ? require("./renderer-core.js") : null)).hasNum;
    const mlProbVal = (m) => {
      const pH = hasNum(m.mlHomeProb) ? Number(m.mlHomeProb) : (hasNum(m.mlRecProb) ? Number(m.mlRecProb) : null);
      const pA = hasNum(m.mlAwayProb) ? Number(m.mlAwayProb) : (hasNum(m.mlRecProb) ? 1 - Number(m.mlRecProb) : null);
      return Math.max(pH ?? -1, pA ?? -1);
    };
    const filteredMarkets = collectFilteredMarkets(evaluatedMarkets);
    const mSort = state.tableSort.markets;
    filteredMarkets.sort((a, b) => {
      const dir = mSort.dir === "asc" ? 1 : -1;
      if (mSort.col === "matchup") return dir * `${a.awayFull || a.away}@${a.homeFull || a.home}`.localeCompare(`${b.awayFull || b.away}@${b.homeFull || b.home}`);
      if (mSort.col === "projTotal") return dir * ((a.sim.simAwayScore + a.sim.simHomeScore) - (b.sim.simAwayScore + b.sim.simHomeScore));
      if (mSort.col === "mlOdds") return dir * (mlProbVal(a) - mlProbVal(b));
      if (mSort.col === "mlProb") return dir * (mlProbVal(a) - mlProbVal(b));
      if (mSort.col === "spread") return cmpNullableNum(a.effHomeSpread, b.effHomeSpread, dir);
      if (mSort.col === "spProb") return dir * (Math.max(a.spHomeCov ?? 0, a.spAwayCov ?? 0) - Math.max(b.spHomeCov ?? 0, b.spAwayCov ?? 0));
      if (mSort.col === "ouProb") return dir * (Math.max(a.awayOuProb ?? 0, a.homeOuProb ?? 0) - Math.max(b.awayOuProb ?? 0, b.homeOuProb ?? 0));
      if (mSort.col === "kelly") return dir * (a.bestKelly - b.bestKelly);
      if (mSort.col === "edge") return dir * (a.bestEdgePct - b.bestEdgePct);
      const mode = state.filters.sortMarkets;
      if (mode === "EDGE_DESC") return b.bestEdgePct - a.bestEdgePct;
      if (mode === "KELLY_DESC") return b.bestKelly - a.bestKelly;
      if (mode === "OU_PROB_DESC") return Math.max(b.gameOuProb ?? 0, b.homeOuProb ?? 0, b.awayOuProb ?? 0) - Math.max(a.gameOuProb ?? 0, a.homeOuProb ?? 0, a.awayOuProb ?? 0);
      if (mode === "TIME_ASC") return (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.league || "").localeCompare(String(b.league || "")) || String(a.away || "").localeCompare(String(b.away || ""));
      if (mode === "TIME_DESC") return (getGameTimeMs(b, 0) - getGameTimeMs(a, 0)) || String(a.league || "").localeCompare(String(b.league || "")) || String(a.away || "").localeCompare(String(b.away || ""));
      if (mode === "ML_ODDS_ASC") return cmpNullableOdds(a.mlRecOdds, b.mlRecOdds, 1);
      if (mode === "ML_ODDS_DESC") return cmpNullableOdds(a.mlRecOdds, b.mlRecOdds, -1);
      if (mode === "CAT_LEAGUE") {
        return String(a.sport).localeCompare(String(b.sport))
          || String(a.league).localeCompare(String(b.league))
          || (getGameTimeMs(a) - getGameTimeMs(b));
      }
      return (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.league || "").localeCompare(String(b.league || "")) || String(a.away || "").localeCompare(String(b.away || ""));
    });
    const bookSelAll = document.getElementById("filterPropBook");
    const evtSel = document.getElementById("filterPropEvent"); if (evtSel) { const curEvt = state.filters.propEvent || "ALL"; const evts = Array.from(new Set((state.props || []).map(p => String(p.matchup || p.game || p.eventId || "")).filter(Boolean))).sort(); const opts = new Set(Array.from(evtSel.options || []).map(o => o.value)); for (const ev of evts) { if (opts.has(ev)) continue; const o = document.createElement("option"); o.value = ev; o.textContent = ev; evtSel.appendChild(o); opts.add(ev); } try { evtSel.value = evts.includes(curEvt) ? curEvt : "ALL"; } catch (_) {} if (!evts.includes(curEvt)) state.filters.propEvent = "ALL"; }
    const teamSel = document.getElementById("filterPropTeam"); if (teamSel) { const curTeam = state.filters.propTeam || "ALL"; const teams = Array.from(new Set((state.props || []).map(p => String(p.team || "")).filter(Boolean))).sort(); const opts = new Set(Array.from(teamSel.options || []).map(o => o.value)); for (const tm of teams) { if (opts.has(tm)) continue; const o = document.createElement("option"); o.value = tm; o.textContent = tm; teamSel.appendChild(o); opts.add(tm); } try { teamSel.value = teams.includes(curTeam) ? curTeam : "ALL"; } catch (_) {} if (!teams.includes(curTeam)) state.filters.propTeam = "ALL"; }
    const oddsSel = document.getElementById("filterPropOdds"); if (oddsSel) { try { oddsSel.value = state.filters.propOdds || "ALL"; } catch (_) {} } const grpSel = document.getElementById("filterPropGroup"); if (grpSel) { try { grpSel.value = state.filters.propGroup || "none"; } catch (_) {} } const grpChk = document.getElementById("chkPropGroupByMatch"); if (grpChk) grpChk.checked = state.filters.propGroup === "match";
    for (const wrapId of ["propOddsPills", "highOddsPills"]) { const wrap = document.getElementById(wrapId); if (!wrap) continue; const active = state.filters.propOdds || "ALL"; const defs = [["ALL", "All Odds"], ["HIGH_150", "High Odds (+150+)"], ["LONG_300", "Longshots (+300+)"], ["BEST_EV_HIGH", "Best +EV High Odds"]]; wrap.innerHTML = defs.map(([k, label]) => `<button type="button" data-odds="${k}" class="prop-odds-pill rounded-full px-3 py-1 text-[11px] ${active === k ? "bg-[#A8C7FA] font-semibold text-[#062E6F]" : "bg-[#282A31] font-medium text-slate-300 hover:bg-slate-700 hover:text-white"} transition">${escapeHtml(label)}</button>`).join(""); }
    if (bookSelAll) { const hidePin = Boolean(state.hidePinnacleOdds); if (hidePin && /pinnacle/i.test(String(state.filters.propBook || ""))) { state.filters.propBook = "ALL"; bookSelAll.value = "ALL"; } const existingOpts = new Set(Array.from(bookSelAll.options || []).map(o => o.value)); for (const p of state.props) { if ((hidePin && /pinnacle/i.test(String(p?.sportsbook || ""))) || !p?.sportsbook || existingOpts.has(p.sportsbook)) continue; const opt = document.createElement("option"); opt.value = p.sportsbook; opt.textContent = p.sportsbook; bookSelAll.appendChild(opt); existingOpts.add(p.sportsbook); } }
    const activeScoreIdx = buildScoreLookupIndex(state.scores);
    const baseBookSportProps = state.props.filter(p => {
      if (isPropGameConcluded(p, activeScoreIdx)) return false;
      if (state.sportCat !== "all" && p.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(p.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      if (state.hidePinnacleOdds && (p.tierHidden === true || /pinnacle/i.test(String(p.sportsbook || p.book || p.source || "")))) return false;
      if (state.filters.propBook !== "ALL" && (p.sportsbook || "ESPN BET") !== state.filters.propBook) return false;
      if (state.filters.propEvent && state.filters.propEvent !== "ALL" && String(p.matchup || p.game || p.eventId || "") !== String(state.filters.propEvent)) return false;
      if (state.filters.propTeam && state.filters.propTeam !== "ALL") { const _nt = (window.QuantEngine && typeof window.QuantEngine.normalizeTeamAbbr === "function") ? window.QuantEngine.normalizeTeamAbbr : (x => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "")); const tm = _nt(state.filters.propTeam); if (_nt(p.team || "") !== tm && _nt(p.teamFull || "") !== tm) return false; }
      const __oddsPreset = state.filters.propOdds || "ALL"; if (__oddsPreset && __oddsPreset !== "ALL") { const __isUnder = p.signal === "UNDER" || p.sideLean === "UNDER" || p.tierSide === "UNDER" || p.paperLean === "UNDER"; const __rawOdds = (p.chosenOdds ?? p.bestSideOdds ?? p.americanOdds ?? (__isUnder ? (p.bestUnderOdds ?? p.underOdds ?? p.oddsUnder ?? p.underPrice) : (p.bestOverOdds ?? p.overOdds ?? p.oddsOver ?? p.overPrice)) ?? p.odds ?? p.price); let __o = Number(__rawOdds); if (Number.isFinite(__o) && Math.abs(__o) > 0 && Math.abs(__o) < 100) { __o = __o >= 2 ? Math.round((__o - 1) * 100) : (__o > 1 ? Math.round(-100 / (__o - 1)) : __o); } const __ev = Number(p.evPct); const __blocked = p.tierBlocked === true || p.propTier === "BLOCKED"; const __high = Number.isFinite(__o) && __o >= 150; const __long = Number.isFinite(__o) && __o >= 300; const __periodOk = !(p.anchorPeriod && p.period) || String(p.anchorPeriod) === String(p.period); const __anchorOrLogs = p.propTier !== "LADDER_MODEL" || p.anchorSide === "TWO_SIDED" || (Number(p.tierSampleN) >= 5); if (__oddsPreset === "HIGH_150" && !__high) return false; if (__oddsPreset === "LONG_300" && !__long) return false; if (__oddsPreset === "BEST_EV_HIGH") { if (!__high || __blocked || !Number.isFinite(__ev) || Math.abs(__ev) > 25) return false; if (!__periodOk) return false; if (!__anchorOrLogs) return false; } }
      return true;
    });
    try { window.AppRenderersMarkets?.syncPropFilterControls?.(state, baseBookSportProps, escapeHtml); } catch (_) {}
    const passesNonMarketPropFilters = (p) => { const _hasPrice = [p.overOdds, p.underOdds].map(v => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0); const _milestone = _hasPrice[0] !== _hasPrice[1]; const _queue = state.filters.propQueue || "PLAYABLE"; const _tier = (typeof StatsUtils !== "undefined" && StatsUtils && typeof StatsUtils.getCanonicalPropTier === "function") ? StatsUtils.getCanonicalPropTier(p) : (p.propTier || null); const _tierOk = p.tierPlayable === true && p.tierBlocked !== true && p.blockedReason == null && (p.decision == null || p.decision === "PLAY") && !(Number.isFinite(Number(p.evPct)) && Number(p.evPct) < 0) && String(p.signal || "").toUpperCase() !== "SKIP"; const _tierFilter = state.filters.propTier || "ALL"; const _leanSide = String(p.paperLean || p.sideLean || "").toUpperCase(); const _hasNum = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)); const _sigUp = String(p.signal || "").toUpperCase(); const _evNumP = _hasNum(p.evPct) ? Number(p.evPct) : null; const _leanOk = (_sigUp === "OVER" || _sigUp === "UNDER") ? (_leanSide === _sigUp) : (_evNumP !== null && _evNumP > 0 && (_hasNum(p.chosenProb) || _hasNum(p.blendedOver))); const _qInjured = p.isOut === true || p.isQuestionable === true || p.isDoubtful === true || (p.injuryBadge && /Q|DOUBT/i.test(String(p.injuryBadge.label || ""))) || /WATCH\s*\(Q\)|WATCH\s*\(doubtful\)/i.test(String(p.playRec || "")); const _paperLean = (!_qInjured && !p.missingModelData && p.tierBlocked !== true && _sigUp !== "SKIP" && (_leanSide === "OVER" || _leanSide === "UNDER") && (_evNumP === null || _evNumP > 0) && _leanOk) ? _leanSide : null;
      if (state.filters.propEvent && state.filters.propEvent !== "ALL" && String(p.matchup || p.game || "") !== state.filters.propEvent) return false;
      if (state.filters.propTeam && state.filters.propTeam !== "ALL") { const _nt = (window.QuantEngine && typeof window.QuantEngine.normalizeTeamAbbr === "function") ? window.QuantEngine.normalizeTeamAbbr : (x => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "")); if (_nt(p.team || "") !== _nt(state.filters.propTeam)) return false; }
      const _oddsPreset = state.filters.propOdds || "ALL";
      if (_oddsPreset !== "ALL") { if (p.tierBlocked === true || !p.propTier) return false; if (!_hasNum(p.evPct) || Math.abs(Number(p.evPct)) > 25) return false; const _period = String(p.period || "FULL_GAME"), _anchorPeriod = String(p.anchorPeriod || p.period || "FULL_GAME"); if (_period !== _anchorPeriod) return false; const _n = Math.max(Array.isArray(p.recentVals) ? p.recentVals.length : 0, Number(p.gamesPlayed) || 0, Number(p.tierSampleN) || 0); const _hasAnchor = p.anchorSide === "TWO_SIDED" || /^(DIRECT_2SIDED|SYNTHETIC_2SIDED|SHARP_ANCHORED)$/.test(String(p.propTier || "")); if (!_hasAnchor && !(_n >= 5)) return false; const _side = _leanSide === "UNDER" ? "UNDER" : "OVER"; const _odds = _side === "UNDER" ? Number(p.underOdds) : Number(p.overOdds); if (!Number.isFinite(_odds) || _odds === 0 || _odds < (_oddsPreset === "LONG_300" ? 300 : 150)) return false; }
      const _tierPlayable = _tierOk && Boolean(_tier) && p.tierHidden !== true; const _legacyPlayable = !_tier && !p.tierBlocked && p.tierHidden !== true && !_milestone && p.blockedReason == null && (p.decision == null || p.decision === "PLAY") && !(Number.isFinite(Number(p.evPct)) && Number(p.evPct) < 0) && String(p.signal || "").toUpperCase() !== "SKIP"; if (_tierFilter !== "ALL") { if (_tierFilter === "PLAYABLE") { if (!_tierPlayable && !_legacyPlayable) return false; } else if (String(_tier || "").toUpperCase() !== String(_tierFilter || "").toUpperCase() || !_tierOk) return false; } if (_queue === "MILESTONES" && !(_milestone || _tier === "LADDER_MODEL")) return false; if (_queue === "PLAYABLE" && !_tierPlayable && !_legacyPlayable) return false; if (_queue === "LEANS" && !_paperLean) return false;
      if (state.filters.propSignal === "HIGH_HIT" && !(p.signal !== "PASS" && (p.hitRate >= 60 || (p.chosenProb >= 0.58 && p.evPct >= 2)))) return false;
      if (state.filters.propSignal === "OVER" && (_queue === "LEANS" ? _paperLean !== "OVER" : p.signal !== "OVER")) return false;
      if (state.filters.propSignal === "UNDER" && (_queue === "LEANS" ? _paperLean !== "UNDER" : p.signal !== "UNDER")) return false;
      if (state.filters.propSignal === "ACTIONABLE" && p.signal === "PASS") return false;
      if (state.filters.propSearch) {
        const q = state.filters.propSearch.toLowerCase();
        const searchHay = `${p.player} ${p.team} ${p.matchup} ${p.market} ${p.league} ${p.sport} ${p.sportsbook || ""} ${p.line ?? ""} ${p.lineDisplay ?? ""}`.toLowerCase();
        if (!searchHay.includes(q)) return false;
      }
      return true;
    };
    const preMarketProps = baseBookSportProps.filter(passesNonMarketPropFilters);
    const marketCounts = new Map();
    for (const p of preMarketProps) marketCounts.set(p.market, (marketCounts.get(p.market) || 0) + 1);
    if (state.filters.propMarket !== "ALL" && !marketCounts.has(state.filters.propMarket)) state.filters.propMarket = "ALL";
    const filteredProps = preMarketProps.filter(p => state.filters.propMarket === "ALL" || p.market === state.filters.propMarket);
    const pSort = state.tableSort.props;
    const _evNumSort = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) ? Number(v) : -Infinity; const _bestEvHigh = (state.filters.propOdds || "ALL") === "BEST_EV_HIGH";
    const cmpNullable = (a, b) => {
      const an = (a !== null && a !== undefined && a !== "" && Number.isFinite(Number(a))) ? Number(a) : null;
      const bn = (b !== null && b !== undefined && b !== "" && Number.isFinite(Number(b))) ? Number(b) : null;
      if (an === null && bn === null) return 0;
      if (an === null) return 1; if (bn === null) return -1;
      return an - bn;
    };
    filteredProps.sort((a, b) => {
      if (_bestEvHigh) return _evNumSort(b.evPct) - _evNumSort(a.evPct);
      const dir = pSort.dir === "asc" ? 1 : -1;
      if (pSort.col === "player") return dir * String(a.player).localeCompare(String(b.player));
      if (pSort.col === "espn") return dir * ((a.espnResolved ? 1 : 0) - (b.espnResolved ? 1 : 0));
      if (pSort.col === "avg") return dir * cmpNullable(a.seasonAvg, b.seasonAvg);
      if (pSort.col === "line") return dir * cmpNullable(a.line, b.line);
      if (pSort.col === "projection") return dir * cmpNullable(a.projection, b.projection);
      if (pSort.col === "prob") return dir * cmpNullable(a.chosenProb, b.chosenProb);
      if (pSort.col === "hit") return dir * cmpNullable(a.hitRate, b.hitRate);
      if (pSort.col === "signal") return dir * String(a.signal).localeCompare(String(b.signal));
      const evNum = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) ? Number(v) : -Infinity;
      if (pSort.col === "time") return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || (evNum(b.evPct) - evNum(a.evPct)) || String(a.player).localeCompare(String(b.player)));
      if (pSort.col === "ev") return dir * (evNum(a.evPct) - evNum(b.evPct));
      const mode = state.filters.sortProps;
      if (mode === "MATCHUP_ASC") return String(a.matchup || "").localeCompare(String(b.matchup || "")) || (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.player).localeCompare(String(b.player));
      if (mode === "TEAM_ASC") return String(a.team || "").localeCompare(String(b.team || "")) || String(a.player).localeCompare(String(b.player)); // team sort
      if (mode === "TIME_ASC") return (getGameTimeMs(a) - getGameTimeMs(b)) || (evNum(b.evPct) - evNum(a.evPct)) || String(a.player).localeCompare(String(b.player));
      if (mode === "TIME_DESC") return (getGameTimeMs(b, 0) - getGameTimeMs(a, 0)) || (evNum(b.evPct) - evNum(a.evPct)) || String(a.player).localeCompare(String(b.player));
      if (mode === "EV_DESC") return evNum(b.evPct) - evNum(a.evPct);
      if (mode === "PROB_DESC") return cmpNullable(b.chosenProb, a.chosenProb);
      if (mode === "HIT_DESC") return cmpNullable(b.hitRate, a.hitRate);
      if (mode === "CAT_LEAGUE") return String(a.sport).localeCompare(String(b.sport)) || String(a.league).localeCompare(String(b.league)) || (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.player).localeCompare(String(b.player));
      if (mode === "MATCHUP") return String(a.matchup || a.game || "").localeCompare(String(b.matchup || b.game || "")) || (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.player).localeCompare(String(b.player)); if (mode === "TEAM") return String(a.team || "").localeCompare(String(b.team || "")) || String(a.player).localeCompare(String(b.player));
      return (getGameTimeMs(a) - getGameTimeMs(b)) || ((b.evPct || 0) - (a.evPct || 0)) || String(a.player).localeCompare(String(b.player));
    });
    const kpiSc = document.getElementById("kpiSportsCount"); if (kpiSc) kpiSc.textContent = `${activeSports} active / ${configuredSports} configured sports · ${ALL_ESPN_LEAGUES.length} leagues`;
    const kpiGamesEl = document.getElementById("kpiGames"), prevKpiGames = Number(state._lastKpiGames) || 0, activeSlateGames = Array.isArray(state.scores) ? state.scores.filter(g => g && !g.completed && !/post|final|completed/i.test(String(g.statusState || g.status || ""))).length : 0; if (state.marketsEvaluating) { if (kpiGamesEl) kpiGamesEl.textContent = String(Math.max(prevKpiGames, activeSlateGames, filteredMarkets.length)); } else { if (filteredMarkets.length || !prevKpiGames) state._lastKpiGames = filteredMarkets.length; if (kpiGamesEl) kpiGamesEl.textContent = String(filteredMarkets.length || prevKpiGames || 0); }
    const _me = Boolean(state && (state.marketsEvaluating || state._kpiFinalizing)), _ke = document.getElementById("kpiEvPicks"), _kt = document.getElementById("kpiTopEdge"), _prevKpi = state && state.finalKpiSnapshot;
    const _hasPrevKpi = Boolean(_prevKpi && Number.isFinite(Number(_prevKpi.clearFavorites)) && Number.isFinite(Number(_prevKpi.topWinProb)));
    if (_me && !_hasPrevKpi) { if (_ke) _ke.textContent = "Finalizing KPIs…"; if (_kt) _kt.textContent = "Top Win Prob: —"; }
    else if (_me && _hasPrevKpi) { if (_ke) _ke.textContent = String(_prevKpi.clearFavorites); if (_kt) _kt.textContent = Number(_prevKpi.topWinProb) > 0 ? `Top Win Prob: ${(Number(_prevKpi.topWinProb) * 100).toFixed(1)}%` : "Top Win Prob: —"; }
    else if (!filteredMarkets.length && _hasPrevKpi) { if (_ke) _ke.textContent = String(_prevKpi.clearFavorites); if (_kt) _kt.textContent = Number(_prevKpi.topWinProb) > 0 ? `Top Win Prob: ${(Number(_prevKpi.topWinProb) * 100).toFixed(1)}%` : "Top Win Prob: —"; }
    else { let _cf = 0, _tp = 0; for (let i = 0; i < filteredMarkets.length; i++) { const m = filteredMarkets[i], mx = Math.max(m.mlHomeProb ?? 0, m.mlAwayProb ?? 0); if (mx >= 0.55) _cf++; if (mx > _tp) _tp = mx; } if (_ke) _ke.textContent = String(_cf); if (_kt) _kt.textContent = _tp > 0 ? `Top Win Prob: ${(_tp * 100).toFixed(1)}%` : "Top Win Prob: —"; }
    const SU = (typeof StatsUtils !== "undefined" && StatsUtils) || (typeof window !== "undefined" && window.StatsUtils) || (typeof globalThis !== "undefined" && globalThis.StatsUtils) || null;
    const propsSummary = SU && typeof SU.applyPropsSummaryToUi === "function" ? SU.applyPropsSummaryToUi(state, filteredProps, typeof document !== "undefined" ? document : null) : null;
    state._propsGroupedBy = state.filters.propGroup || "none"; state._propsGroupedByMatch = state._propsGroupedBy === "match";
    const propPillTotal = state.filters.propMarket === "ALL" ? filteredProps.length : preMarketProps.length;
    renderPropMarketPills(marketCounts, propPillTotal, propsSummary, Boolean(state.filters && state.filters.propPaperMode !== false));
    document.getElementById("kpiProps").textContent = String(propsSummary ? propsSummary.uiVisible : filteredProps.length);
    document.getElementById("kpiPropSplit").textContent = propsSummary && SU && typeof SU.formatPropsKpiSplit === "function" ? SU.formatPropsKpiSplit(propsSummary, Boolean(state.filters && state.filters.propPaperMode !== false)) : `${filteredProps.filter(p => (SU && typeof SU.propPlayableSide === "function" ? SU.propPlayableSide(p) === "OVER" : p.signal === "OVER")).length} OVER / ${filteredProps.filter(p => (SU && typeof SU.propPlayableSide === "function" ? SU.propPlayableSide(p) === "UNDER" : p.signal === "UNDER")).length} UNDER`;
    renderProviderSyncBadge();
    renderCalibrationKpis();
    // Update Live tab nav badge cheaply; only render full DOM for the active tab
    const liveNavCount = (state.scores || []).filter(g => isGameLive(g)).length;
    const liveBadgeEl = document.getElementById("liveTabBadge");
    if (liveBadgeEl) liveBadgeEl.textContent = String(liveNavCount);
    const liveDotEl = document.getElementById("liveNavDot");
    if (liveDotEl) liveDotEl.className = liveNavCount ? "h-2 w-2 rounded-full bg-emerald-400 animate-pulse" : "h-2 w-2 rounded-full bg-slate-500";
    if (state.activeTab === "live") renderLiveScoresTab();
    else if (state.activeTab === "markets") { renderMarketsTable(filteredMarkets); (globalThis.AppUiFinalize?.scheduleIdle || ((f) => setTimeout(f, 0)))(() => renderCharts(filteredMarkets)); }
    else if (state.activeTab === "props") renderPropsTable(filteredProps);
    else if (state.activeTab === "betbetter") renderBetBetterPage(evaluatedMarkets);
    else if (state.activeTab === "calendar") renderCalendarTab();
    else if (state.activeTab === "recap") renderRecapAndStandingsTab();
    else if (state.activeTab === "golf") renderGolfTab();
    else if (state.activeTab === "futures") renderFuturesTab();
    else if (state.activeTab === "lab") { renderLab(); (globalThis.AppUiFinalize?.scheduleIdle || ((f) => setTimeout(f, 0)))(() => renderCharts(filteredMarkets)); }
    else if (state.activeTab === "ledger") renderBetLedger();
    else if (state.activeTab === "sources") { renderDataSourcesTab(); window.ComplianceCredits?.renderComplianceSection(document.getElementById("complianceCreditsSection")); }
    else if (state.activeTab === "intel") window.AppRenderersIntel?.renderIntelPanel?.();
    updateCacheUi();
    window.ComplianceCredits?.renderFooterBanner(document.getElementById("dashboardComplianceFooter"));
    try { window.AppUiSimple?.render?.(); } catch (_) {}
    try { window.AppUiUx?.onRender?.(); } catch (_) {}
    applyDashboardLanguage(state.lang);
  }
  return Object.freeze({
    applyDashboardLanguage,
    renderCalibrationKpis,
    commitFinalKpiSnapshot,
    renderAll,
    renderAllBatched
  });
  }
  return Object.freeze({ createRenderTools });
});