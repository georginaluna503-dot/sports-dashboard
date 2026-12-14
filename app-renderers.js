/* ═══════════════════════════════════════════════════════════════════════
 * app-renderers.js — Modular View & Chart Renderers (UMD / Browser Global)
 * Extracted from app-ui.js to keep state/lifecycle cleanly separated from DOM rendering.
 * ═══════════════════════════════════════════════════════════════════════ */
((root, factory) => {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppRenderers = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, () => {
  "use strict";

  function safeHref(raw) {
    try {
      const u = new URL(String(raw || ""), (typeof location !== "undefined" && location.href) ? location.href : "https://localhost/");
      return (u.protocol === "http:" || u.protocol === "https:") ? u.href : null;
    } catch (_) { return null; }
  }

  let _host = {
    getState: () => ({}),
    getQE: () => (typeof globalThis !== "undefined" && globalThis.QuantEngine) ? globalThis.QuantEngine : {},
    getEHO: () => (typeof globalThis !== "undefined" && globalThis.EspnHistoricalOdds) ? globalThis.EspnHistoricalOdds : {},
    getSportConfig: () => ({}),
    getAllEspnLeagues: () => [],
    escapeHtml: (s) => String(s ?? ""),
    fmtGameDateTime: () => "",
    fmtOdds: (o) => String(o ?? "—"),
    fmtSpread: (s) => String(s ?? "—"),
    getGameTimeMs: () => 0,
    getSportEmoji: () => "🏆",
    logTerminal: () => {},
    openOddsModalForGameId: () => {},
    parseSafeDate: (d) => new Date(d),
    cmpNullableNum: (a, b, dir = 1) => 0,
    cmpNullableOdds: (a, b, dir = 1) => 0
  };

  function configure(host) {
    _host = Object.assign({}, _host, host || {});
  }

  const getState = () => _host.getState();
  const getQE = () => _host.getQE();
  const getEHO = () => _host.getEHO();
  const escapeHtml = (...a) => _host.escapeHtml(...a);
  const fmtGameDateTime = (...a) => _host.fmtGameDateTime(...a);
  const fmtOdds = (...a) => _host.fmtOdds(...a);
  const fmtSpread = (...a) => _host.fmtSpread(...a);
  const getGameTimeMs = (...a) => _host.getGameTimeMs(...a);
  const getSportEmoji = (...a) => _host.getSportEmoji(...a);
  const logTerminal = (...a) => _host.logTerminal(...a);
  const openOddsModalForGameId = (...a) => _host.openOddsModalForGameId(...a);
  const parseSafeDate = (...a) => _host.parseSafeDate(...a);
  const cmpNullableNum = (...a) => _host.cmpNullableNum(...a);
  const cmpNullableOdds = (...a) => _host.cmpNullableOdds(...a);

  // Dynamic proxies into QuantEngine & EspnHistoricalOdds
  const clamp = (...a) => getQE().clamp(...a);
  const clampProb = (...a) => getQE().clampProb(...a);
  const impliedProb = (...a) => getQE().impliedProb(...a);
  const probToAmerican = (...a) => getQE().probToAmerican(...a);
  const noVigTwoWay = (...a) => getQE().noVigTwoWay(...a);
  const blendLogitProbability = (...a) => getQE().blendLogitProbability(...a);
  const spreadCoverProb = (...a) => getQE().spreadCoverProb(...a);
  const calibrateProbability = (...a) => getQE().calibrateProbability(...a);
  const getEmpiricalWeights = (...a) => getQE().getEmpiricalWeights(...a);
  const getEmpiricalBinConfidence = (...a) => getQE().getEmpiricalBinConfidence(...a);
  const getEloState = (...a) => getQE().getEloState(...a);
  const getTeamFeature = (...a) => getQE().getTeamFeature(...a);
  const normalizeTeamKey = (...a) => getQE().normalizeTeamKey(...a);
  const canonicalTeamKey = (...a) => getQE().canonicalTeamKey(...a);
  const teamsMatchFuzzy = (...a) => getQE().teamsMatchFuzzy(...a);
  const parseRecordWinPct = (...a) => getQE().parseRecordWinPct(...a);
  const buildScoreLookupIndex = (...a) => getQE().buildScoreLookupIndex(...a);
  const isGameConcluded = (...a) => getQE().isGameConcluded(...a);
  const isPropGameConcluded = (...a) => getQE().isPropGameConcluded(...a);
  const resolveGameTimeForProp = (...a) => getQE().resolveGameTimeForProp(...a);
  const resolveGameTimestampForProp = (...a) => getQE().resolveGameTimestampForProp ? getQE().resolveGameTimestampForProp(...a) : 0;
  const infoBtnGame = (gameId) => `<button type="button" data-info-game-id="${escapeHtml(gameId || "")}" class="btn-game-info inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-sky-500/40 bg-sky-500/15 text-[10px] font-bold text-sky-300 hover:bg-sky-500/30 transition" title="View game model &amp; sportsbook odds" aria-label="Game info">i</button>`;
  const infoBtnProp = (propId) => `<button type="button" data-info-prop-id="${escapeHtml(propId || "")}" class="btn-prop-info inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-indigo-500/40 bg-indigo-500/15 text-[10px] font-bold text-indigo-300 hover:bg-indigo-500/30 transition" title="View prop model breakdown" aria-label="Prop info">i</button>`;
  const evaluateAllMatchups = (...a) => getQE().evaluateAllMatchups(...a);
  const evaluateGolfTournament = (...a) => getQE().evaluateGolfTournament(...a);
  const runEspnWalkForwardBacktest = (...a) => getEHO().runEspnWalkForwardBacktest(...a);

  function getChartThemeColors() {
    const isLight = typeof document !== "undefined" && document.body?.classList?.contains("light-theme");
    return isLight
      ? { legend: "#000000", ticks: "#111827", grid: "rgba(0,0,0,0.10)" }
      : { legend: "#cbd5e1", ticks: "#94a3b8", grid: "rgba(51,65,85,0.4)" };
  }
  function applyChartTheme(ch) {
    if (!ch || !ch.options) return;
    const tc = getChartThemeColors();
    if (ch.options.plugins?.legend?.labels) ch.options.plugins.legend.labels.color = tc.legend;
    for (const ax of Object.values(ch.options.scales || {})) {
      if (ax?.ticks) ax.ticks.color = tc.ticks;
      if (ax?.grid && ax.grid.display !== false) ax.grid.color = tc.grid;
    }
  }

  let chartProbOutcome = null;
  let chartBbProbOutcome = null;
  let chartModelVsMarket = null;
  let chartSportEdges = null;
  let chartCalibration = null;
  let chartBacktestEquity = null;
  let chartLedgerEquity = null;

  function renderAll() { return _host.renderAll(); }

  function renderMarketsTable(rows) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    document.getElementById("marketCountBadge").textContent = `${rows.length} games`;
    const tbody = document.getElementById("marketsTableBody");
    const mlTopEl = document.getElementById("topProbableMoneylinesBody");
    const spTopEl = document.getElementById("topProbableSpreadsBody");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">No matchups match the current sport or edge filter.</td></tr>`;
      if (mlTopEl) mlTopEl.innerHTML = `<div class="text-slate-400 py-3 text-center">No active matchups available.</div>`;
      if (spTopEl) spTopEl.innerHTML = `<div class="text-slate-400 py-3 text-center">No active spread lines available.</div>`;
      return;
    }
    if (mlTopEl) {
      const topMls = rows.map(m => {
        const pA = Number.isFinite(m.mlAwayProb) ? m.mlAwayProb : (Number.isFinite(m.mlRecProb) ? 1 - m.mlRecProb : 0.5);
        const pH = Number.isFinite(m.mlHomeProb) ? m.mlHomeProb : (Number.isFinite(m.mlRecProb) ? m.mlRecProb : 0.5);
        const homeFav = pH >= pA;
        return {
          id: m.id, league: m.league, matchup: `${m.away} @ ${m.home}`,
          team: homeFav ? (m.homeFull || m.home) : (m.awayFull || m.away),
          shortTeam: homeFav ? m.home : m.away,
          prob: Math.max(pA, pH),
          odds: homeFav ? m.effHomeMl : m.effAwayMl,
          drawProb: (m.sport === "soccer" && Number.isFinite(m.mlDrawProb)) ? m.mlDrawProb : null
        };
      }).sort((a, b) => b.prob - a.prob).slice(0, 6);
      mlTopEl.innerHTML = topMls.map((x, idx) => `
        <div data-game-id="${escapeHtml(x.id)}" class="market-row flex items-center justify-between rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 cursor-pointer hover:border-sky-500/40 transition tabular-nums">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="text-[11px] font-bold text-slate-500">#${idx + 1}</span>
            <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${escapeHtml(x.league)}</span>
            <div class="min-w-0">
              <div class="truncate font-semibold text-white">${escapeHtml(x.team)} ${x.odds ? `<span class="text-sky-300">(${fmtOdds(x.odds)})</span>` : ""}</div>
              <div class="text-[10px] text-slate-400">${escapeHtml(x.matchup)}${Number.isFinite(x.drawProb) ? ` · Draw ${(x.drawProb * 100).toFixed(1)}%` : ""}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0"><span class="rounded-md bg-sky-500/20 px-2 py-0.5 font-bold text-sky-200 ring-1 ring-sky-400/30">${(x.prob * 100).toFixed(1)}%</span>${infoBtnGame(x.id)}</div>
        </div>
      `).join("");
    }
    if (spTopEl) {
      const topSpreads = rows.filter(m => m.effHomeSpread !== null && m.effHomeSpread !== undefined && Number.isFinite(Number(m.effHomeSpread)) && Number.isFinite(m.spHomeCov) && Number.isFinite(m.spAwayCov))
        .map(m => {
          const homeFav = m.spHomeCov >= m.spAwayCov;
          const line = homeFav ? Number(m.effHomeSpread) : -Number(m.effHomeSpread);
          return {
            id: m.id, league: m.league, matchup: `${m.away} @ ${m.home}`,
            team: homeFav ? m.home : m.away,
            line,
            prob: Math.max(m.spHomeCov, m.spAwayCov)
          };
        }).sort((a, b) => b.prob - a.prob).slice(0, 6);
      spTopEl.innerHTML = topSpreads.length ? topSpreads.map((x, idx) => `
        <div data-game-id="${escapeHtml(x.id)}" class="market-row flex items-center justify-between rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 cursor-pointer hover:border-indigo-500/40 transition tabular-nums">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="text-[11px] font-bold text-slate-500">#${idx + 1}</span>
            <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-indigo-300">${escapeHtml(x.league)}</span>
            <div class="min-w-0">
              <div class="truncate font-semibold text-white">${escapeHtml(x.team)} <span class="text-indigo-300">${fmtSpread(x.line)}</span></div>
              <div class="text-[10px] text-slate-400">${escapeHtml(x.matchup)}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0"><span class="rounded-md bg-indigo-500/20 px-2 py-0.5 font-bold text-indigo-200 ring-1 ring-indigo-400/30">${(x.prob * 100).toFixed(1)}%</span>${infoBtnGame(x.id)}</div>
        </div>
      `).join("") : `<div class="text-slate-400 py-3 text-center">No active spread lines available.</div>`;
    }
    tbody.innerHTML = rows.map(m => {
      const edgeCls = m.bestEdgePct >= 2 ? "text-emerald-400" : (m.bestEdgePct >= 0 ? "text-sky-400" : "text-slate-400");
      const awayBadgeCls = m.awayOuSide === "OVER" ? "text-emerald-400" : "text-rose-400";
      const homeBadgeCls = m.homeOuSide === "OVER" ? "text-emerald-400" : "text-rose-400";
      return `
        <tr data-game-id="${escapeHtml(m.id)}" class="market-row cursor-pointer hover:bg-slate-800/40 transition">
          <td class="px-4 py-3">
            <div class="flex items-center gap-2">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${escapeHtml(m.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(m.awayFull || m.away)} @ ${escapeHtml(m.homeFull || m.home)}</span>${(m.awayFull && m.awayFull !== m.away) ? ` <span class="text-[10px] text-slate-400">(${escapeHtml(m.away)}@${escapeHtml(m.home)})</span>` : ""}${infoBtnGame(m.id)}${m.missingModelData ? ' <span class="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-bold text-rose-300 ring-1 ring-rose-500/40">MISSING MATCHUP DATA</span>' : ""}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400 tabular-nums">${escapeHtml(m.gameDateTime)} · <span class="text-emerald-400 font-medium">${escapeHtml(m.bookName || "ESPN BET")}</span> · <span class="text-sky-400 underline decoration-sky-500/40">${(m.allOdds?.length || 1)} Books</span></div>
          </td>
          <td class="px-3 py-3 tabular-nums">
            ${(() => {
              const pA = m.mlAwayProb ?? (1 - m.mlRecProb);
              const pH = m.mlHomeProb ?? m.mlRecProb;
              const favTeam = pH >= pA ? m.home : m.away;
              const favProb = Math.max(pA, pH);
              const hasDraw = m.sport === "soccer" && Number.isFinite(m.mlDrawProb);
              return `
                <span class="inline-flex items-center gap-1 rounded-md bg-sky-500/20 px-2 py-0.5 font-bold text-sky-200 ring-1 ring-sky-400/40">${escapeHtml(favTeam)} ${(favProb * 100).toFixed(1)}% Most Probable</span>
                <div class="mt-0.5 text-[10px] text-slate-300">${escapeHtml(m.away)} ${(pA * 100).toFixed(1)}%${m.effAwayMl ? ` (${fmtOdds(m.effAwayMl)})` : ""} · ${escapeHtml(m.home)} ${(pH * 100).toFixed(1)}%${m.effHomeMl ? ` (${fmtOdds(m.effHomeMl)})` : ""}</div>
                ${hasDraw ? `<div class="text-[10px] text-amber-300">Draw Prob: ${(m.mlDrawProb * 100).toFixed(1)}%${m.drawMl ? ` (${fmtOdds(m.drawMl)})` : ""}</div>` : ""}
              `;
            })()}
          </td>
          <td class="px-3 py-3 text-right tabular-nums text-[11px]">
            <div class="${(m.mlAwayProb ?? 0) > (m.mlHomeProb ?? 0) ? "font-semibold text-white" : "text-slate-300"}">${escapeHtml(m.away)} ${((m.mlAwayProb ?? (1 - m.mlRecProb)) * 100).toFixed(1)}% <span class="text-slate-500">(${((m.effNvAway ?? m.nvAway ?? 0.5) * 100).toFixed(1)}%)</span></div>
            <div class="${(m.mlHomeProb ?? 0) >= (m.mlAwayProb ?? 0) ? "font-semibold text-white" : "text-slate-300"}">${escapeHtml(m.home)} ${((m.mlHomeProb ?? m.mlRecProb) * 100).toFixed(1)}% <span class="text-slate-500">(${((m.effNvHome ?? m.nvHome ?? 0.5) * 100).toFixed(1)}%)</span></div>
            ${m.sport === "soccer" && Number.isFinite(m.mlDrawProb) ? `<div class="text-[10px] text-amber-300">Draw ${(m.mlDrawProb * 100).toFixed(1)}% <span class="text-slate-500">(${((m.effNvDraw ?? m.mlDrawProb) * 100).toFixed(1)}%)</span></div>` : ""}
          </td>
          <td class="px-3 py-3 tabular-nums text-[11px]">
            ${m.effHomeSpread !== null && m.effHomeSpread !== undefined && Number.isFinite(Number(m.effHomeSpread)) ? `
            <div class="${m.spAwayCov >= m.spHomeCov ? "font-semibold text-indigo-300" : "text-slate-400"}">${escapeHtml(m.away)} ${fmtSpread(-m.effHomeSpread)} <span class="text-slate-300">(${(m.spAwayCov * 100).toFixed(1)}%)</span></div>
            <div class="${m.spHomeCov > m.spAwayCov ? "font-semibold text-indigo-300" : "text-slate-400"}">${escapeHtml(m.home)} ${fmtSpread(m.effHomeSpread)} <span class="text-slate-300">(${(m.spHomeCov * 100).toFixed(1)}%)</span></div>` : '<span class="text-slate-500">—</span>'}
          </td>
          <td class="px-3 py-3 tabular-nums">
            ${m.effHomeSpread !== null && m.effHomeSpread !== undefined && Number.isFinite(Number(m.effHomeSpread)) ? (() => {
              const homeMostProb = m.spHomeCov >= m.spAwayCov;
              const mpTeam = homeMostProb ? m.home : m.away;
              const mpLine = homeMostProb ? Number(m.effHomeSpread) : -Number(m.effHomeSpread);
              const mpProb = Math.max(m.spHomeCov, m.spAwayCov);
              return `
                <span class="inline-flex items-center gap-1 rounded-md bg-indigo-500/15 px-2 py-0.5 font-semibold text-indigo-300">${escapeHtml(mpTeam)} ${fmtSpread(mpLine)}</span>
                <div class="mt-0.5 text-[11px] font-semibold text-emerald-400">${(mpProb * 100).toFixed(1)}% Most Probable</div>
              `;
            })() : '<span class="text-xs text-slate-500">No Spread</span>'}
          </td>
          <td class="px-3 py-3 tabular-nums">
            ${/^(basketball|football|baseball|hockey|soccer)$/.test(m.sport) ? `
            ${m.totalIsEstimate
              ? `<div class="text-[11px] font-semibold text-slate-400">No O/U (${m.sim.mktTotal}) <span class="ml-1 rounded bg-amber-500/20 px-1 py-0.5 text-[9px] font-semibold text-amber-300 ring-1 ring-amber-500/30" title="Estimated team/game total (no sportsbook O/U line)">EST</span></div>`
              : `<div class="text-[11px] font-bold ${m.gameOuSide === "OVER" ? "text-emerald-300" : "text-rose-300"}">Game O/U ${m.sim.mktTotal}: ${m.gameOuSide} ${(m.gameOuProb * 100).toFixed(1)}%</div>`}
            <div class="text-[10px] ${awayBadgeCls}">${escapeHtml(m.away)} ${m.awayOuSide} ${m.impliedAwayTot} (${(m.awayOuProb * 100).toFixed(0)}%) · <span class="${homeBadgeCls}">${escapeHtml(m.home)} ${m.homeOuSide} ${m.impliedHomeTot} (${(m.homeOuProb * 100).toFixed(0)}%)</span></div>` : '<span class="text-xs text-slate-500">—</span>'}
          </td>
          <td class="px-3 py-3 text-right font-semibold ${edgeCls} tabular-nums">${m.bestEdgePct <= -90 ? '<span class="text-slate-500">No Odds</span>' : `${m.bestEdgePct >= 0 ? "+" : ""}${m.bestEdgePct.toFixed(1)}% <span class="text-[10px] text-slate-400">(${m.bestEv >= 0 ? "+" : ""}${m.bestEv.toFixed(1)}% EV)</span>`}</td>
          <td class="px-4 py-3 text-right font-semibold text-amber-400 tabular-nums"><div>${(Number.isFinite(Number(m.bestKelly)) ? Number(m.bestKelly) : 0).toFixed(2)}%</div><button type="button" data-log-market-id="${escapeHtml(m.id)}" class="btn-log-market mt-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/30">+ Log</button></td>
        </tr>
      `;
    }).join("");
  }

  function renderPropMarketPills(marketCounts, totalCount) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    const wrap = document.getElementById("propMarketPills");
    const toggleBtn = document.getElementById("btnToggleAllMarkets");
    if (!wrap) return;
    const sorted = Array.from(marketCounts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const limit = state.showAllMarkets ? sorted.length : 14;
    const visible = sorted.slice(0, limit);
    if (toggleBtn) {
      toggleBtn.classList.toggle("hidden", sorted.length <= 14);
      toggleBtn.textContent = state.showAllMarkets ? "Collapse markets" : `Show all ${sorted.length} markets`;
    }
    const pillCls = (active) => active
      ? "prop-market-pill rounded-full bg-[#A8C7FA] px-3 py-1 text-[11px] font-semibold text-[#062E6F] transition"
      : "prop-market-pill rounded-full bg-[#282A31] px-3 py-1 text-[11px] font-medium text-slate-300 transition hover:bg-slate-700 hover:text-white";
    wrap.innerHTML = `<button type="button" data-market="ALL" class="${pillCls(state.filters.propMarket === "ALL")}">All Markets (${totalCount.toLocaleString()})</button>`
      + visible.map(([mkt, cnt]) => `<button type="button" data-market="${escapeHtml(mkt)}" class="${pillCls(state.filters.propMarket === mkt)}">${escapeHtml(mkt)} <span class="opacity-70">(${cnt})</span></button>`).join("");
  }

  function formatPlayRecBadge(p) {
    const rec = String(p.playRec || (p.signal === "PASS" ? "SKIP" : `PLAY ${p.signal}`));
    const isStrong = rec.startsWith("STRONG");
    const isOver = rec.includes("OVER");
    const isUnder = rec.includes("UNDER");
    const isLean = rec.startsWith("LEAN");
    let cls = "bg-slate-800 text-slate-400";
    if (isOver && !isLean) cls = isStrong ? "bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/60" : "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40";
    else if (isUnder && !isLean) cls = isStrong ? "bg-rose-500/25 text-rose-200 ring-1 ring-rose-400/60" : "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/40";
    else if (isLean) cls = "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/35";
    const safeProbPct = Number.isFinite(Number(p.chosenProb)) ? (Number(p.chosenProb) * 100).toFixed(0) : "50";
    const safeHitPct = Number.isFinite(Number(p.hitRate)) ? Number(p.hitRate).toFixed(0) : "50";
    const sub = rec === "OUT / SKIP"
      ? "Player Out"
      : (rec === "SKIP"
        ? "No +EV edge"
        : `${safeProbPct}% Prob · ${safeHitPct}% Hit`);
    return `<div class="inline-flex flex-col items-center gap-0.5"><span class="inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-bold ${cls}">${escapeHtml(rec)}</span><span class="text-[10px] text-slate-400 tabular-nums">${sub}</span></div>`;
  }

  function renderPropsTable(rows) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    document.getElementById("propsCountBadge").textContent = `${rows.length.toLocaleString()} props`;
    const resolvedCount = Array.from(ratingStore.playerStats.values()).filter(p => p.espnResolved).length;
    document.getElementById("parsedPlayersCount").textContent = `${resolvedCount} / ${ratingStore.playerStats.size}`;

    const tbody = document.getElementById("propsTableBody");
    const pageInfo = document.getElementById("propsPageInfo");
    const showingText = document.getElementById("propsShowingText");
    const btnPrev = document.getElementById("btnPropsPrev");
    const btnNext = document.getElementById("btnPropsNext");

    if (!rows.length) {
      if (pageInfo) pageInfo.textContent = "";
      if (showingText) showingText.textContent = "Showing 0 of 0";
      if (btnPrev) btnPrev.disabled = true;
      if (btnNext) btnNext.disabled = true;
      const hasAnyProps = state.props.length > 0;
      const msg = hasAnyProps
        ? `No player props match the current filters (Book: ${escapeHtml(state.filters.propBook)}, Sport: ${escapeHtml(state.sportCat)}, Market: ${escapeHtml(state.filters.propMarket)}).`
        : "No player props loaded yet. Click Refresh ESPN or Import PrizePicks JSON.";
      tbody.innerHTML = `<tr><td colspan="9" class="px-4 py-8 text-center text-slate-400">${msg}${hasAnyProps ? ` <button id="btnResetPropFilters" type="button" class="ml-2 rounded-full bg-sky-500/20 px-3 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/30">Reset Prop Filters</button>` : ""}</td></tr>`;
      return;
    }

    state._lastFilteredProps = rows;
    const scrollWrap = document.getElementById("propsVirtualScrollWrap");
    const ROW_H = 74;
    const OVERSCAN = 10;
    let startIdx = 0, endIdx = Math.min(rows.length, 60), topSpacerH = 0, bottomSpacerH = 0;
    if (scrollWrap && scrollWrap.clientHeight > 0) {
      const maxScroll = Math.max(0, rows.length * ROW_H - scrollWrap.clientHeight);
      if ((scrollWrap.scrollTop || 0) > maxScroll) scrollWrap.scrollTop = 0;
      const sTop = Math.max(0, scrollWrap.scrollTop || 0);
      const vCount = Math.max(12, Math.ceil(scrollWrap.clientHeight / ROW_H));
      startIdx = Math.min(Math.max(0, rows.length - 1), Math.max(0, Math.floor(sTop / ROW_H) - OVERSCAN));
      endIdx = Math.min(rows.length, startIdx + vCount + OVERSCAN * 2);
      topSpacerH = startIdx * ROW_H;
      bottomSpacerH = Math.max(0, (rows.length - endIdx) * ROW_H);
      if (btnPrev) btnPrev.disabled = true;
      if (btnNext) btnNext.disabled = true;
    } else {
      const totalPages = Math.max(1, Math.ceil(rows.length / state.propsPageSize));
      if (state.propsPage > totalPages) state.propsPage = totalPages;
      if (state.propsPage < 1) state.propsPage = 1;
      startIdx = (state.propsPage - 1) * state.propsPageSize;
      endIdx = Math.min(rows.length, startIdx + state.propsPageSize);
      if (btnPrev) btnPrev.disabled = state.propsPage <= 1;
      if (btnNext) btnNext.disabled = state.propsPage >= totalPages;
    }
    const pageRows = rows.slice(startIdx, endIdx);
    if (pageInfo) pageInfo.textContent = (scrollWrap && scrollWrap.clientHeight > 0) ? `Virtualized (${pageRows.length} DOM rows)` : `Page ${state.propsPage} / ${Math.max(1, Math.ceil(rows.length / state.propsPageSize))}`;
    if (showingText) showingText.textContent = `Showing ${(startIdx + 1).toLocaleString()}–${endIdx.toLocaleString()} of ${rows.length.toLocaleString()}`;

    const topSpacer = topSpacerH > 0 ? `<tr aria-hidden="true" style="height:${topSpacerH}px"><td colspan="9"></td></tr>` : "";
    const bottomSpacer = bottomSpacerH > 0 ? `<tr aria-hidden="true" style="height:${bottomSpacerH}px"><td colspan="9"></td></tr>` : "";

    tbody.innerHTML = topSpacer + pageRows.map(p => {
      const sigBadge = formatPlayRecBadge(p);

      const statusBtn = p.espnResolved
        ? `<button type="button" data-espn-player="${escapeHtml(p.player)}" data-espn-sport="${escapeHtml(p.sport)}" data-espn-league="${escapeHtml(p.league)}" data-espn-team="${escapeHtml(p.team || "")}" data-espn-athlete-id="${escapeHtml(p.espnAthleteId || "")}" class="btn-espn-status inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25 tabular-nums">● ESPN (GP ${p.gamesPlayed})</button>`
        : `<button type="button" data-espn-player="${escapeHtml(p.player)}" data-espn-sport="${escapeHtml(p.sport)}" data-espn-league="${escapeHtml(p.league)}" data-espn-team="${escapeHtml(p.team || "")}" data-espn-athlete-id="${escapeHtml(p.espnAthleteId || "")}" class="btn-espn-status inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-500/30 hover:bg-amber-500/25 tabular-nums">○ Sync ESPN</button>`;

      const projNum = Number(p.projection), lineNum = Number(p.line);
      const diff = (Number.isFinite(projNum) && Number.isFinite(lineNum)) ? (projNum - lineNum) : 0;
      const diffStr = (Number.isFinite(projNum) && Number.isFinite(lineNum)) ? `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}` : "—";
      const hasEv = p.evPct !== null && p.evPct !== undefined && p.evPct !== "" && Number.isFinite(Number(p.evPct));
      const evNum = hasEv ? Number(p.evPct) : null;
      const evCls = !hasEv ? "text-slate-500" : (evNum >= 2 ? "text-emerald-400" : (evNum > 0 ? "text-sky-400" : "text-slate-400"));
      const chosenNum = Number.isFinite(Number(p.chosenProb)) ? Number(p.chosenProb) : 0.5;
      const probPct = (chosenNum * 100).toFixed(1);
      const barColor = p.sideLean === "OVER" ? "bg-emerald-400" : "bg-rose-400";

      return `
        <tr data-prop-id="${escapeHtml(p.id)}" class="prop-row cursor-pointer hover:bg-slate-800/50 transition">
          <td class="px-4 py-3">
            <div class="flex items-center gap-2">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-indigo-400">${escapeHtml(p.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(p.player)}</span>${infoBtnProp(p.id)}${p.injuryBadge ? ` <span class="ml-1 rounded px-1 py-0.5 text-[9px] font-bold ${p.injuryBadge.cls}" title="${escapeHtml(p.injuryBadge.title)}">${p.injuryBadge.label}</span>` : ""}${p.lineupBadge ? ` <span class="ml-1 rounded px-1 py-0.5 text-[9px] font-semibold ${p.lineupBadge.cls}">${p.lineupBadge.label}</span>` : ""}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400 tabular-nums">${escapeHtml(p.matchup)} | ${escapeHtml(p.gameDateTime)}</div>
          </td>
          <td class="px-3 py-3">${statusBtn}</td>
          <td class="px-3 py-3 tabular-nums">
            ${p.gamesPlayed > 0 || p.recentVals?.length ? `
              <div class="text-[11px] font-semibold text-slate-200">Avg ${(Number.isFinite(Number(p.seasonAvg)) ? Number(p.seasonAvg) : 0).toFixed(1)} <span class="text-slate-400 font-normal">| sd ${p.sd} | ${p.gamesPlayed} GP</span></div>
              <div class="mt-0.5 flex flex-wrap gap-1">${(p.recentVals || []).slice(-5).map(v => `<span class="rounded px-1 py-0.5 text-[10px] font-bold ${v > p.line ? "bg-emerald-500/20 text-emerald-300" : v < p.line ? "bg-rose-500/20 text-rose-300" : "bg-slate-800 text-slate-300"}">${v}</span>`).join("")}</div>
            ` : `<span class="text-[11px] text-slate-500">Click Sync ESPN</span>`}
          </td>
          <td class="px-3 py-3">
            <div class="font-medium text-slate-200">${escapeHtml(p.market)}</div>
            <div class="text-[11px] text-slate-400 tabular-nums">Line: <span class="font-semibold text-white">${p.line}</span> (${fmtOdds(p.overOdds)} / ${fmtOdds(p.underOdds)}) · <span class="text-sky-400 font-medium">${escapeHtml(p.sportsbook || "ESPN BET")}</span></div>${Number(p.lineShopDeltaCents) > 0 && p.bestBook ? `<div class="mt-0.5 text-[10px] font-semibold text-emerald-400">Best: ${escapeHtml(p.bestBook)} (${fmtOdds(p.bestBookOdds)}) +${Number(p.lineShopDeltaCents).toFixed(1)}¢</div>` : ""}
          </td>
          <td class="px-3 py-3 text-right tabular-nums">
            <div class="font-bold text-white">${Number.isFinite(Number(p.projection)) ? Number(p.projection).toFixed(2) : "—"}</div>
            <div class="text-[11px] ${diff >= 0 ? "text-emerald-400" : "text-rose-400"}">${diffStr} vs line | ${p.dist}</div>
          </td>
          <td class="px-3 py-3 tabular-nums">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-white">${probPct}% ${p.sideLean}</span>
              <span class="text-[10px] font-semibold text-sky-300">${p.confidenceLabel}</span>
            </div>
            <div class="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-slate-800">
              <div class="h-full rounded-full ${barColor}" style="width:${Math.min(100, Math.max(8, Number(probPct)))}%"></div>
            </div>
            <div class="mt-0.5 text-[10px] text-slate-400">O ${((Number.isFinite(Number(p.blendedOver)) ? Number(p.blendedOver) : 0.5) * 100).toFixed(1)}% · U ${((Number.isFinite(Number(p.blendedUnder)) ? Number(p.blendedUnder) : 0.5) * 100).toFixed(1)}%</div>
          </td>
          <td class="px-3 py-3 text-right tabular-nums">
            <div class="font-semibold text-slate-200">${(Number.isFinite(Number(p.hitRate)) ? Number(p.hitRate) : 50).toFixed(0)}%</div>
            <div class="text-[10px] text-slate-400">${escapeHtml(p.sampleLabel)}</div>
          </td>
          <td class="px-3 py-3 text-center">${sigBadge}</td>
          <td class="px-4 py-3 text-right font-semibold ${evCls} tabular-nums"><div>${hasEv ? `${evNum >= 0 ? "+" : ""}${evNum.toFixed(1)}%` : "—"}</div><button type="button" data-log-prop-id="${escapeHtml(p.id)}" class="btn-log-prop mt-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/30">+ Log</button></td>
        </tr>
      `;
    }).join("") + bottomSpacer;
  }

  function isGamePlayingSoon(g, windowHours = 3) {
    if (!g || isGameConcluded(g) || isGameLive(g)) return false;
    const ts = Number(g.startTimestamp || 0);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    const diff = ts - Date.now();
    return diff >= -10 * 60 * 1000 && diff <= windowHours * 3600 * 1000;
  }
  function fmtStartsIn(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return "Time TBD";
    const diffMin = Math.round((n - Date.now()) / 60000);
    if (diffMin <= 0) return "Starting now";
    if (diffMin < 60) return `In ${diffMin}m`;
    const h = Math.floor(diffMin / 60), m = diffMin % 60;
    return m ? `In ${h}h ${m}m` : `In ${h}h`;
  }
  function isGameLive(g) {
    if (!g || isGameConcluded(g)) return false;
    if (g.statusState === "in" || g.isLive) return true;
    const st = String(g.status || g.statusDetail || "");
    return /\b(LIVE|HALFTIME|HALF|Q[1-4]|OT|1ST|2ND|3RD|4TH|TOP|BOT|MID|END|INNING)\b/i.test(st);
  }

  function renderLiveScoresTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    const allLive = (state.scores || []).filter(g => isGameLive(g));
    const badge = document.getElementById("liveTabBadge");
    if (badge) badge.textContent = String(allLive.length);
    const dot = document.getElementById("liveNavDot");
    if (dot) dot.className = allLive.length ? "h-2 w-2 rounded-full bg-emerald-400 animate-pulse" : "h-2 w-2 rounded-full bg-slate-500";

    const liveFiltered = allLive.filter(g => {
      if (state.sportCat !== "all" && g.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      return true;
    });

    const ls = state.tableSort.liveScores || { col: "time", dir: "asc" };
    const dir = ls.dir === "asc" ? 1 : -1;
    liveFiltered.sort((a, b) => {
      if (ls.col === "matchup") return dir * `${a.awayFull || a.away}@${a.homeFull || a.home}`.localeCompare(`${b.awayFull || b.away}@${b.homeFull || b.home}`);
      if (ls.col === "awayScore") return cmpNullableNum(a.awayScore, b.awayScore, dir);
      if (ls.col === "homeScore") return cmpNullableNum(a.homeScore, b.homeScore, dir);
      if (ls.col === "clock") return dir * String(a.statusDetail || a.clock || a.status || "").localeCompare(String(b.statusDetail || b.clock || b.status || ""));
      if (ls.col === "spread") return cmpNullableNum(a.homeSpread, b.homeSpread, dir);
      if (ls.col === "total") return cmpNullableNum(a.overUnder, b.overUnder, dir);
      if (ls.col === "sportLeague") {
        return dir * (
          String(SPORT_CONFIG[a.sport]?.label || a.sport || "").localeCompare(String(SPORT_CONFIG[b.sport]?.label || b.sport || ""))
          || String(a.league || "").localeCompare(String(b.league || ""))
          || (getGameTimeMs(a) - getGameTimeMs(b))
          || String(a.away || "").localeCompare(String(b.away || ""))
        );
      }
      return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || String(a.away || "").localeCompare(String(b.away || "")));
    });

    const countBadge = document.getElementById("liveGamesCountBadge");
    if (countBadge) countBadge.textContent = `${liveFiltered.length} live`;
    const syncTxt = document.getElementById("liveLastSyncText");
    if (syncTxt) syncTxt.textContent = state.liveLastUpdated ? `Last sync: ${new Date(state.liveLastUpdated).toLocaleTimeString()}` : (state.lastUpdated ? `Last sync: ${new Date(state.lastUpdated).toLocaleTimeString()}` : "Last sync: —");

    const tbody = document.getElementById("liveScoresTableBody");
    if (tbody) {
      if (!liveFiltered.length) {
        tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400">No live games in progress right now. Checking ESPN every 60s...</td></tr>`;
      } else {
        tbody.innerHTML = liveFiltered.map(g => {
      const sportLbl = SPORT_CONFIG[g.sport]?.label || g.sport || "Sport";
      const clockText = g.statusDetail || (g.clock ? `${g.clock}${g.period ? ` · P${g.period}` : ""}` : g.status) || "LIVE";
      return `
        <tr data-game-id="${escapeHtml(g.id)}" class="live-score-row cursor-pointer hover:bg-slate-800/40 transition">
          <td class="px-4 py-3">
            <div class="flex items-center gap-2">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">${escapeHtml(sportLbl)}</span>
              <span class="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-sky-400">${escapeHtml(g.league)}</span>
            </div>
          </td>
          <td class="px-3 py-3">
            <div class="flex items-center gap-1.5 font-semibold text-white"><span>${escapeHtml(g.awayFull || g.away)} @ ${escapeHtml(g.homeFull || g.home)}</span>${infoBtnGame(g.id)}</div>
            <div class="text-[10px] text-slate-400">${escapeHtml(g.awayRecord || "—")} vs ${escapeHtml(g.homeRecord || "—")}${g.situation ? ` · ${escapeHtml(g.situation)}` : ""}</div>
          </td>
          <td class="px-3 py-3 text-right font-bold text-base ${Number(g.awayScore) > Number(g.homeScore) ? "text-emerald-400" : "text-slate-200"}">${Number.isFinite(Number(g.awayScore)) ? Number(g.awayScore) : 0}</td>
          <td class="px-3 py-3 text-right font-bold text-base ${Number(g.homeScore) > Number(g.awayScore) ? "text-emerald-400" : "text-slate-200"}">${Number.isFinite(Number(g.homeScore)) ? Number(g.homeScore) : 0}</td>
          <td class="px-3 py-3">
            <span class="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
              <span class="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
              ${escapeHtml(clockText)}
            </span>
          </td>
          <td class="px-3 py-3 text-right text-indigo-300">${g.homeSpread !== null && g.homeSpread !== undefined ? fmtSpread(g.homeSpread) : "—"}</td>
          <td class="px-4 py-3 text-right text-amber-300">${g.overUnder ?? "—"}</td>
        </tr>`;
    }).join("");
      }
    }
    const soonGames = (state.scores || []).filter(g => isGamePlayingSoon(g, 3)).filter(g => {
      if (state.sportCat !== "all" && g.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      return true;
    });
    const ps = state.tableSort.playingSoon || { col: "startsIn", dir: "asc" };
    const pDir = ps.dir === "asc" ? 1 : -1;
    soonGames.sort((a, b) => {
      if (ps.col === "sportLeague") {
        return pDir * (String(SPORT_CONFIG[a.sport]?.label || a.sport || "").localeCompare(String(SPORT_CONFIG[b.sport]?.label || b.sport || "")) || String(a.league || "").localeCompare(String(b.league || "")) || ((a.startTimestamp || 0) - (b.startTimestamp || 0)));
      }
      if (ps.col === "matchup") return pDir * `${a.awayFull || a.away}@${a.homeFull || a.home}`.localeCompare(`${b.awayFull || b.away}@${b.homeFull || b.home}`);
      if (ps.col === "awayMl") return cmpNullableOdds(a.awayMl, b.awayMl, pDir);
      if (ps.col === "homeMl") return cmpNullableOdds(a.homeMl, b.homeMl, pDir);
      if (ps.col === "spread") return cmpNullableNum(a.homeSpread, b.homeSpread, pDir);
      if (ps.col === "total") return cmpNullableNum(a.overUnder, b.overUnder, pDir);
      return pDir * (((a.startTimestamp || 0) - (b.startTimestamp || 0)) || String(SPORT_CONFIG[a.sport]?.label || a.sport || "").localeCompare(String(SPORT_CONFIG[b.sport]?.label || b.sport || "")) || String(a.league || "").localeCompare(String(b.league || "")));
    });
    const soonBadge = document.getElementById("playingSoonCountBadge");
    if (soonBadge) soonBadge.textContent = `${soonGames.length} soon`;
    const soonBody = document.getElementById("playingSoonTableBody");
    if (soonBody) {
      const soonEvalMap = soonGames.length ? new Map(evaluateAllMatchups(soonGames).map(m => [m.id, m])) : new Map();
      soonBody.innerHTML = soonGames.length ? soonGames.map(g => {
        const sportLbl = SPORT_CONFIG[g.sport]?.label || g.sport || "Sport";
        const evG = soonEvalMap.get(g.id);
        const pAway = evG && Number.isFinite(evG.mlAwayProb) ? `${(evG.mlAwayProb * 100).toFixed(1)}%` : "";
        const pHome = evG && Number.isFinite(evG.mlHomeProb) ? `${(evG.mlHomeProb * 100).toFixed(1)}%` : "";
        return `
          <tr data-game-id="${escapeHtml(g.id)}" class="live-score-row cursor-pointer hover:bg-slate-800/40 transition">
            <td class="px-4 py-3"><span class="rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">${escapeHtml(fmtStartsIn(g.startTimestamp))}</span></td>
            <td class="px-3 py-3"><div class="flex items-center gap-2"><span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">${escapeHtml(sportLbl)}</span><span class="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-sky-400">${escapeHtml(g.league)}</span></div></td>
            <td class="px-3 py-3"><div class="flex items-center gap-1.5 font-semibold text-white"><span>${escapeHtml(g.awayFull || g.away)} @ ${escapeHtml(g.homeFull || g.home)}</span>${infoBtnGame(g.id)}</div><div class="text-[10px] text-slate-400">${escapeHtml(fmtGameDateTime(g.startTimestamp, g.date, g.status))}</div></td>
            <td class="px-3 py-3 text-right text-sky-300"><div>${fmtOdds(g.awayMl)}</div>${pAway ? `<div class="text-[10px] text-slate-400">${pAway} Win</div>` : ""}</td>
            <td class="px-3 py-3 text-right text-sky-300"><div>${fmtOdds(g.homeMl)}</div>${pHome ? `<div class="text-[10px] text-slate-400">${pHome} Win</div>` : ""}</td>
            <td class="px-3 py-3 text-right text-indigo-300">${g.homeSpread !== null && g.homeSpread !== undefined ? fmtSpread(g.homeSpread) : "—"}</td>
            <td class="px-4 py-3 text-right text-amber-300">${g.overUnder ?? "—"}</td>
          </tr>`;
      }).join("") : `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400">No upcoming games starting within the next 3 hours.</td></tr>`;
    }
  }

  function renderCalendarTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    const container = document.getElementById("calendarGridContainer");
    const badge = document.getElementById("calendarCountBadge");
    if (!container) return;
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const tmr = new Date(now.getTime() + 86400000);
    const tomorrowKey = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, "0")}-${String(tmr.getDate()).padStart(2, "0")}`;
    const q = (state.calendarSearch || "").trim().toLowerCase();
    const dateFilter = state.calendarDateFilter || "ALL";
    const statusFilter = state.calendarStatusFilter || "ALL";

    const filtered = (state.scores || []).filter(g => {
      if (state.sportCat !== "all" && g.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      const concluded = isGameConcluded(g);
      const live = isGameLive(g);
      if (statusFilter === "UPCOMING" && (concluded || live)) return false;
      if (statusFilter === "LIVE" && !live) return false;
      if (statusFilter === "FINAL" && !concluded) return false;
      const d = parseSafeDate(g.startTimestamp, g.date || g.dateIso);
      const gKey = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : todayKey;
      if (dateFilter === "TODAY" && gKey !== todayKey) return false;
      if (dateFilter === "TOMORROW" && gKey !== tomorrowKey) return false;
      if (dateFilter === "NEXT7" && (!d || d.getTime() < now.getTime() - 3600000 || d.getTime() > now.getTime() + 7 * 86400000)) return false;
      if (dateFilter === "PAST" && !concluded) return false;
      if (q) {
        const hay = `${g.awayFull || g.away} ${g.homeFull || g.home} ${g.league} ${g.sport} ${g.eventTitle || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => getGameTimeMs(a) - getGameTimeMs(b));

    if (badge) badge.textContent = `${filtered.length} events`;
    if (!filtered.length) {
      container.innerHTML = `<div class="rounded-xl border border-slate-800 bg-slate-900/40 p-8 text-center text-xs text-slate-400">No calendar events match the current filters.</div>`;
      return;
    }

    const groups = new Map();
    for (const g of filtered) {
      const d = parseSafeDate(g.startTimestamp, g.date || g.dateIso);
      const key = d ? d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric" }) : "Date TBD";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(g);
    }

    container.innerHTML = Array.from(groups.entries()).map(([dateLabel, items]) => `
      <div>
        <div class="mb-2 flex items-center justify-between border-b border-slate-800 pb-1.5">
          <h3 class="text-xs font-bold uppercase tracking-wider text-sky-300">${escapeHtml(dateLabel)}</h3>
          <span class="text-[11px] text-slate-400 tabular-nums">${items.length} event${items.length === 1 ? "" : "s"}</span>
        </div>
        <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
          ${items.map(g => {
            const live = isGameLive(g);
            const concluded = isGameConcluded(g);
            const badgeCls = live
              ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
              : (concluded ? "bg-slate-800 text-slate-400" : "bg-sky-500/15 text-sky-300");
            const d = parseSafeDate(g.startTimestamp, g.date || g.dateIso);
            const timeStr = d ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : (g.status || "TBD");
            return `
              <div data-game-id="${escapeHtml(g.id)}" class="market-row cursor-pointer rounded-xl border border-slate-800 bg-slate-900/60 p-3 hover:border-sky-500/40 hover:bg-slate-800/50 transition">
                <div class="flex items-center justify-between gap-2 text-[11px]">
                  <span class="rounded bg-slate-800 px-1.5 py-0.5 font-bold text-sky-400">${escapeHtml(getSportEmoji(g.sport))} ${escapeHtml(g.league)}</span>
                  <span class="rounded-full px-2 py-0.5 text-[10px] font-semibold ${badgeCls}">${escapeHtml(live ? "LIVE" : (concluded ? "FINAL" : timeStr))}</span>
                </div>
                <div class="mt-2 flex items-center justify-between text-xs font-semibold text-white">
                  <span class="truncate">${escapeHtml(g.awayFull || g.away)}</span>
                  <span class="tabular-nums text-slate-300">${(live || concluded) ? escapeHtml(String(g.awayScore ?? 0)) : fmtOdds(g.awayMl)}</span>
                </div>
                <div class="mt-1 flex items-center justify-between text-xs font-semibold text-white">
                  <span class="truncate">${escapeHtml(g.homeFull || g.home)}</span>
                  <span class="tabular-nums text-slate-300">${(live || concluded) ? escapeHtml(String(g.homeScore ?? 0)) : fmtOdds(g.homeMl)}</span>
                </div>
                <div class="mt-2 flex items-center justify-between text-[10px] text-slate-400">
                  <span class="truncate">${escapeHtml(g.status || "")}</span>
                  <span>${g.overUnder ? `O/U ${g.overUnder}` : (g.homeSpread ? `Spr ${g.homeSpread}` : "")}</span>
                </div>
              </div>`;
          }).join("")}
        </div>
      </div>
    `).join("");
  }

  function renderRecapAndStandingsTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    const recapBox = document.getElementById("matchRecapContainer");
    const recapBadge = document.getElementById("recapCountBadge");
    const standingsBox = document.getElementById("standingsContainer");
    const leagueSel = document.getElementById("standingsLeagueSelect");
    const rq = (state.recapSearch || "").trim().toLowerCase();

    // 1. Match Recaps
    if (recapBox) {
      const finals = (state.scores || []).filter(g => {
        if (!isGameConcluded(g)) return false;
        if (state.sportCat !== "all" && g.sport !== state.sportCat) return false;
        if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
        if (rq) {
          const hay = `${g.awayFull || g.away} ${g.homeFull || g.home} ${g.league} ${g.sport}`.toLowerCase();
          if (!hay.includes(rq)) return false;
        }
        return true;
      }).sort((a, b) => getGameTimeMs(b, 0) - getGameTimeMs(a, 0));

      if (recapBadge) recapBadge.textContent = `${finals.length} finals`;
      const newsStrip = (state.news && state.news.length)
        ? `<div class="mb-2 rounded-xl border border-sky-500/20 bg-sky-500/5 p-2.5"><div class="mb-1 text-[10px] font-bold uppercase tracking-wider text-sky-400">ESPN Now Wire</div><div class="space-y-1">${state.news.slice(0, 4).map(n => `<div class="truncate text-[11px] text-slate-300"><span class="text-slate-500">[${escapeHtml(n.category)}]</span> ${safeHref(n.link) ? `<a href="${escapeHtml(safeHref(n.link))}" target="_blank" rel="noopener" class="hover:text-sky-300 underline decoration-slate-700">${escapeHtml(n.headline)}</a>` : escapeHtml(n.headline)}</div>`).join("")}</div></div>`
        : "";
      if (!finals.length) {
        recapBox.innerHTML = `<div class="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-400">No completed matches available for the current filter.</div>`;
      } else {
        recapBox.innerHTML = newsStrip + finals.slice(0, 80).map(g => {
          const aw = Number(g.awayScore || 0);
          const hm = Number(g.homeScore || 0);
          const lowerWins = g.sport === "golf" || g.sport === "racing";
          const winner = lowerWins
            ? (aw < hm ? (g.awayFull || g.away) : (hm < aw ? (g.homeFull || g.home) : "Draw"))
            : (aw > hm ? (g.awayFull || g.away) : (hm > aw ? (g.homeFull || g.home) : "Draw"));
          const totalPts = aw + hm;
          const ouRes = g.overUnder ? (totalPts > g.overUnder ? `OVER ${g.overUnder}` : (totalPts < g.overUnder ? `UNDER ${g.overUnder}` : `PUSH ${g.overUnder}`)) : "";
          const awayElo = Number(getEloState(`${g.sport}:${normalizeTeamKey(g.awayFull || g.away)}`)) || 1500;
          const homeElo = Number(getEloState(`${g.sport}:${normalizeTeamKey(g.homeFull || g.home)}`)) || 1500;
          const snap = state.pregameSnapshots?.[g.id];
          const hasMlFav = Number.isFinite(g.homeMl) && Number.isFinite(g.awayMl) && g.homeMl !== g.awayMl;
          const hasDecisiveFav = Boolean(snap && Number.isFinite(snap.modelHomeProb) && Math.abs(snap.modelHomeProb - 0.5) >= 0.02) || hasMlFav || Math.abs(homeElo - awayElo) >= 15;
          const modelFavHome = (snap && Number.isFinite(snap.modelHomeProb))
            ? snap.modelHomeProb >= 0.5
            : (hasMlFav ? (g.homeMl < g.awayMl) : (homeElo >= awayElo));
          const homeWon = lowerWins ? (hm < aw) : (hm > aw);
          const modelHit = (hm !== aw && hasDecisiveFav) ? (homeWon === modelFavHome) : null;
          return `
            <div data-game-id="${escapeHtml(g.id)}" class="market-row cursor-pointer rounded-xl border border-slate-800 bg-slate-900/60 p-3 hover:border-slate-700 transition">
              <div class="flex items-center justify-between text-[11px]">
                <span class="font-bold text-sky-400">${escapeHtml(getSportEmoji(g.sport))} ${escapeHtml(g.league)} · ${escapeHtml(fmtGameDateTime(g.startTimestamp, g.date || g.dateIso, g.status))}</span>
                ${modelHit !== null ? `<span class="rounded-full px-2 py-0.5 text-[10px] font-semibold ${modelHit ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"}">${modelHit ? "Elo Hit" : "Upset"}</span>` : ""}
              </div>
              <div class="mt-2 grid grid-cols-3 items-center gap-2 text-xs">
                <div class="${aw > hm ? "font-bold text-white" : "text-slate-400"}">${escapeHtml(g.awayFull || g.away)} <span class="ml-1 tabular-nums text-sm">${aw}</span></div>
                <div class="text-center text-[10px] text-slate-500">FINAL</div>
                <div class="text-right ${hm > aw ? "font-bold text-white" : "text-slate-400"}"><span class="mr-1 tabular-nums text-sm">${hm}</span> ${escapeHtml(g.homeFull || g.home)}</div>
              </div>
              <div class="mt-1.5 flex items-center justify-between text-[10px] text-slate-400">
                <span>Winner: <strong class="text-slate-200">${escapeHtml(winner)}</strong> (Total ${totalPts})</span>
                <span>${escapeHtml(ouRes)}</span>
              </div>
            </div>`;
        }).join("");
      }
    }

    // 2. League Standings (ESPN official flat rows + derived from scores fallback)
    if (standingsBox) {
      const officialRows = (state.standings || []).filter(s => {
        if (state.sportCat !== "all" && s.sport !== state.sportCat) return false;
        if (state.leagueFilter !== "ALL" && String(s.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
        return true;
      });
      const officialByLeague = new Map();
      for (const r of officialRows) {
        const lg = r.league || r.sport;
        if (!officialByLeague.has(lg)) officialByLeague.set(lg, { league: lg, sportCat: r.sport, groupsMap: new Map() });
        const lb = officialByLeague.get(lg);
        const gName = r.group || lg;
        if (!lb.groupsMap.has(gName)) lb.groupsMap.set(gName, []);
        lb.groupsMap.get(gName).push(r);
      }

      const derivedMap = new Map();
      if (!officialByLeague.size) {
        for (const g of (state.scores || [])) {
          if (!isGameConcluded(g)) continue;
          if (state.sportCat !== "all" && g.sport !== state.sportCat) continue;
          if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) continue;
          const lg = g.league || g.sport;
          if (!derivedMap.has(lg)) derivedMap.set(lg, { sportCat: g.sport, league: lg, teams: new Map() });
          const rec = derivedMap.get(lg);
          const aw = Number(g.awayScore || 0), hm = Number(g.homeScore || 0);
          const ensureT = (name) => {
            if (!rec.teams.has(name)) rec.teams.set(name, { team: name, teamFull: name, wins: 0, losses: 0, ties: 0, pf: 0, pa: 0 });
            return rec.teams.get(name);
          };
          const tA = ensureT(g.awayFull || g.away);
          const tH = ensureT(g.homeFull || g.home);
          tA.pf += aw; tA.pa += hm; tH.pf += hm; tH.pa += aw;
          if (aw > hm) { tA.wins++; tH.losses++; }
          else if (hm > aw) { tH.wins++; tA.losses++; }
          else { tA.ties++; tH.ties++; }
        }
      }
      const leagueBlocks = officialByLeague.size
        ? Array.from(officialByLeague.values()).map(lb => ({
            league: lb.league,
            sportCat: lb.sportCat,
            groups: Array.from(lb.groupsMap.entries()).map(([name, rows]) => ({
              name,
              rows: rows.slice().sort((a, b) => (b.winPct || 0) - (a.winPct || 0) || (b.diff || 0) - (a.diff || 0))
            }))
          }))
        : Array.from(derivedMap.values()).map(d => ({
            league: d.league,
            sportCat: d.sportCat,
            groups: [{
              name: `${d.league} Recent Form Standings`,
              rows: Array.from(d.teams.values()).map(t => {
                const gp = t.wins + t.losses + t.ties;
                return { ...t, winPct: gp ? Number((((t.wins + 0.5 * t.ties) / gp) * 100).toFixed(1)) : 0, diff: t.pf - t.pa };
              }).sort((a, b) => b.winPct - a.winPct || b.diff - a.diff)
            }]
          }));

      if (leagueSel) {
        const cur = state.standingsLeagueFilter || "ALL";
        const opts = ["ALL", ...Array.from(new Set(leagueBlocks.map(b => b.league)))];
        leagueSel.innerHTML = opts.map(o => `<option value="${escapeHtml(o)}"${o === cur ? " selected" : ""}>${o === "ALL" ? "All Leagues" : escapeHtml(o)}</option>`).join("");
      }

      const visibleBlocks = leagueBlocks.filter(b => (state.standingsLeagueFilter || "ALL") === "ALL" || b.league === state.standingsLeagueFilter);
      if (!visibleBlocks.length) {
        standingsBox.innerHTML = `<div class="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-400">Click "Refresh ESPN" to sync official league standings.</div>`;
      } else {
        standingsBox.innerHTML = visibleBlocks.map(b => b.groups.slice(0, 4).map(grp => `
          <div class="rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
            <div class="flex items-center justify-between bg-slate-900 px-3 py-2 text-xs font-semibold text-white">
              <span>${escapeHtml(getSportEmoji(b.sportCat))} ${escapeHtml(b.league)} · ${escapeHtml(grp.name)}</span>
              <span class="text-[10px] text-slate-400">${grp.rows.length} teams</span>
            </div>
            <table class="w-full text-left text-xs">
              <thead class="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                <tr>
                  <th class="px-3 py-1.5">#</th>
                  <th class="px-2 py-1.5">Team</th>
                  <th class="px-2 py-1.5 text-right">W-L</th>
                  <th class="px-2 py-1.5 text-right">Win%</th>
                  <th class="px-2 py-1.5 text-right">Diff</th>
                  <th class="px-3 py-1.5 text-right">Elo</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-800/50">
                ${grp.rows.slice(0, 16).map((r, idx) => {
                  const elo = Math.round(Number(getEloState(`${b.sportCat}:${normalizeTeamKey(r.teamFull || r.team)}`)) || 1500);
                  const diffVal = Number(r.diff || 0);
                  const pctVal = Number(r.winPct || 0);
                  const pctDisp = pctVal <= 1 && pctVal > 0 ? (pctVal * 100).toFixed(1) : pctVal.toFixed(1);
                  return `
                    <tr class="hover:bg-slate-800/30">
                      <td class="px-3 py-1.5 text-slate-400 tabular-nums">${idx + 1}</td>
                      <td class="px-2 py-1.5 font-medium text-slate-200">${escapeHtml(r.teamFull || r.team)}</td>
                      <td class="px-2 py-1.5 text-right tabular-nums text-slate-300">${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ""}</td>
                      <td class="px-2 py-1.5 text-right tabular-nums text-slate-300">${pctDisp}%</td>
                      <td class="px-2 py-1.5 text-right tabular-nums ${diffVal >= 0 ? "text-emerald-400" : "text-rose-400"}">${diffVal >= 0 ? `+${diffVal}` : diffVal}</td>
                      <td class="px-3 py-1.5 text-right tabular-nums font-semibold text-sky-300">${elo}</td>
                    </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        `).join("")).join("");
      }
    }
  }

  function renderGolfTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    const pillsEl = document.getElementById("golfTournamentPills");
    const hdrEl = document.getElementById("golfTournamentHeader");
    const tbody = document.getElementById("golfLeaderboardBody");
    if (!tbody) return;
    let tours = Array.isArray(state.golfTournaments) ? state.golfTournaments : [];
    if (state.leagueFilter && state.leagueFilter !== "ALL") {
      const lgFiltered = tours.filter(t => String(t.league || "").toUpperCase() === state.leagueFilter.toUpperCase());
      if (lgFiltered.length) tours = lgFiltered;
    }
    if (!tours.length) {
      if (pillsEl) pillsEl.innerHTML = "";
      if (hdrEl) hdrEl.textContent = "No golf tournaments loaded. Click Refresh ESPN to sync PGA/LPGA/LIV leaderboards.";
      tbody.innerHTML = `<tr><td colspan="15" class="px-4 py-8 text-center text-slate-400">No golf tournament data available.</td></tr>`;
      return;
    }
    if (!state.selectedGolfTournamentId || !tours.some(t => t.id === state.selectedGolfTournamentId)) {
      state.selectedGolfTournamentId = tours[0].id;
    }
    const activeTour = tours.find(t => t.id === state.selectedGolfTournamentId) || tours[0];
    if (pillsEl) {
      pillsEl.innerHTML = tours.map(t => {
        const active = t.id === activeTour.id;
        return `<button type="button" data-golf-id="${escapeHtml(t.id)}" class="golf-tour-pill rounded-full px-3 py-1 text-xs font-semibold transition ${active ? "bg-[#A8C7FA] text-[#062E6F]" : "bg-slate-800 text-slate-300 hover:bg-slate-700"}">⛳ ${escapeHtml(t.league)}: ${escapeHtml(t.name)}</button>`;
      }).join("");
    }
    if (hdrEl) {
      hdrEl.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span class="font-bold text-white text-sm">${escapeHtml(activeTour.name)}</span>
            <span class="ml-2 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">${escapeHtml(activeTour.league)}</span>
            <span class="ml-2 text-slate-400">${escapeHtml(activeTour.venue || "Course TBD")}</span>
          </div>
          <div class="flex flex-wrap items-center gap-3 text-[11px] tabular-nums">
            <span>Status: <strong class="text-sky-300">${escapeHtml(activeTour.status || "Scheduled")}</strong></span>
            <span>Round: <strong class="text-white">R${activeTour.currentRound || activeTour.round || 1}</strong></span>
            ${activeTour.purse ? `<span>Purse: <strong class="text-emerald-300">${escapeHtml(typeof activeTour.purse === "number" ? `$${(activeTour.purse / 1e6).toFixed(1)}M` : String(activeTour.purse))}</strong></span>` : ""}
            <span>Field: <strong class="text-white">${activeTour.players?.length || 0} players</strong></span>
          </div>
        </div>`;
    }

    const evalRes = typeof evaluateGolfTournament === "function"
      ? evaluateGolfTournament(activeTour, { trials: 1600 })
      : null;
    const evaluated = Array.isArray(evalRes)
      ? evalRes
      : (Array.isArray(evalRes?.evaluatedPlayers) && evalRes.evaluatedPlayers.length
        ? evalRes.evaluatedPlayers
        : (activeTour.players || []).map((pl, idx) => ({ ...pl, winProbPct: 0, top5ProbPct: 0, top10ProbPct: 0, makeCutProbPct: 50, projToParDisplay: pl.toParDisplay || "E", projSgRound: 0, fairWinOdds: null, pos: pl.pos || String(idx + 1) })));

    const gq = (state.golfSearch || "").trim().toLowerCase();
    const sortBy = state.golfSort || "winProb";
    const rows = evaluated.filter(r => !gq || `${r.name} ${r.country || ""}`.toLowerCase().includes(gq));
    rows.sort((a, b) => {
      if (sortBy === "pos") return (Number(String(a.pos).replace(/\D/g, "")) || 999) - (Number(String(b.pos).replace(/\D/g, "")) || 999);
      if (sortBy === "projToPar") return (a.projToPar ?? 99) - (b.projToPar ?? 99);
      if (sortBy === "top10") return (b.top10ProbPct || 0) - (a.top10ProbPct || 0);
      if (sortBy === "makeCut") return (b.makeCutProbPct || 0) - (a.makeCutProbPct || 0);
      return (b.winProbPct || 0) - (a.winProbPct || 0);
    });

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="15" class="px-4 py-6 text-center text-slate-400">No golfers match your search.</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map(r => {
      const rds = Array.isArray(r.rounds) ? r.rounds : [];
      const toParCls = (r.toPar ?? 0) < 0 ? "text-emerald-400" : ((r.toPar ?? 0) > 0 ? "text-rose-400" : "text-slate-300");
      return `
        <tr class="hover:bg-slate-800/40 transition">
          <td class="px-3 py-2 font-semibold text-slate-300 tabular-nums">${escapeHtml(String(r.pos || "—"))}</td>
          <td class="px-3 py-2 font-semibold text-white">${escapeHtml(r.name)}${r.country ? ` <span class="text-[10px] font-normal text-slate-400">(${escapeHtml(r.country)})</span>` : ""}</td>
          <td class="px-2.5 py-2 text-right font-bold tabular-nums ${toParCls}">${escapeHtml(r.toParDisplay || "E")}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-400">${escapeHtml(String(r.thru || "—"))}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-300">${escapeHtml(String(rds[0] ?? "—"))}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-300">${rds[1] ?? "—"}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-300">${rds[2] ?? "—"}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-300">${rds[3] ?? "—"}</td>
          <td class="px-2.5 py-2 text-right font-semibold tabular-nums text-sky-300">${escapeHtml(r.projToParDisplay || "E")}</td>
          <td class="px-2.5 py-2 text-right tabular-nums ${(r.projSgRound || 0) >= 0 ? "text-emerald-400" : "text-rose-400"}">${(r.projSgRound || 0) >= 0 ? "+" : ""}${(r.projSgRound || 0).toFixed(2)}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-200">${(r.makeCutProbPct || 0).toFixed(1)}%</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-200">${(r.top10ProbPct || 0).toFixed(1)}%</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-sky-300">${(r.top5ProbPct || 0).toFixed(1)}%</td>
          <td class="px-2.5 py-2 text-right font-bold tabular-nums text-emerald-400">${(r.winProbPct || 0).toFixed(1)}%</td>
          <td class="px-3 py-2 text-right tabular-nums text-slate-300">${fmtOdds(r.fairWinOdds)}</td>
        </tr>`;
    }).join("");
  }

  function renderFuturesTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    // Render flat ESPN API Odds Table
    const oddsRows = [];
    const provNames = new Set();
    for (const g of state.scores) {
      if (isGameConcluded(g)) continue;
      if (state.sportCat !== "all" && g.sport !== state.sportCat) continue;
      if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) continue;
      const books = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds : [
        { providerId: "sb", providerName: "Scoreboard Embedded", awayMl: g.awayMl, homeMl: g.homeMl, spread: g.homeSpread, homeSpreadOdds: g.homeSpreadOdds || -110, awaySpreadOdds: g.awaySpreadOdds || -110, overUnder: g.overUnder }
      ];
      for (const b of books) {
        provNames.add(b.providerName);
        oddsRows.push({
          gameId: g.id,
          startTimestamp: getGameTimeMs(g),
          league: g.league,
          matchup: `${g.awayFull || g.away} @ ${g.homeFull || g.home}`,
          gameDateTime: fmtGameDateTime(g.startTimestamp, g.date, g.status),
          away: g.away,
          home: g.home,
          providerName: b.providerName,
          awayMl: b.awayMl,
          homeMl: b.homeMl,
          spread: b.spread,
          homeSpreadOdds: b.homeSpreadOdds || -110,
          awaySpreadOdds: b.awaySpreadOdds || -110,
          overUnder: b.overUnder,
          apiSource: g.source === "ESPN" ? "ESPN Core/Site v2" : "Cached ESPN"
        });
      }
    }
    const provSel = document.getElementById("filterOddsProvider");
    const curProv = provSel.value;
    const sortedProvs = Array.from(provNames).sort();
    provSel.innerHTML = `<option value="ALL">All Providers</option>` + sortedProvs.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join("");
    if (sortedProvs.includes(curProv)) provSel.value = curProv;

    const filteredOddsRows = provSel.value === "ALL" ? oddsRows : oddsRows.filter(r => r.providerName === provSel.value);
    const oSort = state.tableSort.odds;
    filteredOddsRows.sort((a, b) => {
      const dir = oSort.dir === "asc" ? 1 : -1;
      if (oSort.col === "book") return dir * String(a.providerName).localeCompare(String(b.providerName));
      if (oSort.col === "awayMl") return cmpNullableOdds(a.awayMl, b.awayMl, dir);
      if (oSort.col === "homeMl") return cmpNullableOdds(a.homeMl, b.homeMl, dir);
      if (oSort.col === "spread") return cmpNullableNum(a.spread, b.spread, dir);
      if (oSort.col === "awaySpread") return cmpNullableNum(a.spread !== null && a.spread !== undefined ? -Number(a.spread) : null, b.spread !== null && b.spread !== undefined ? -Number(b.spread) : null, dir);
      if (oSort.col === "total") return cmpNullableNum(a.overUnder, b.overUnder, dir);
      if (oSort.col === "matchup") return dir * String(a.matchup).localeCompare(String(b.matchup));
      if (oSort.col === "source") return dir * String(a.apiSource).localeCompare(String(b.apiSource));
      if (oSort.col === "time") return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || String(a.matchup).localeCompare(String(b.matchup)) || String(a.providerName).localeCompare(String(b.providerName)));
      return (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.matchup).localeCompare(String(b.matchup)) || String(a.providerName).localeCompare(String(b.providerName));
    });
    document.getElementById("espnOddsCountBadge").textContent = `${filteredOddsRows.length} lines`;
    const oddsTbody = document.getElementById("espnOddsTableBody");
    if (!filteredOddsRows.length) {
      oddsTbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">No odds lines match the current filter.</td></tr>`;
    } else {
      oddsTbody.innerHTML = filteredOddsRows.map(r => `
        <tr data-game-id="${escapeHtml(r.gameId || "")}" class="odds-row cursor-pointer hover:bg-slate-800/40 transition tabular-nums">
          <td class="px-4 py-2.5">
            <div class="flex items-center gap-1.5">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${escapeHtml(r.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(r.matchup)}</span>
              ${infoBtnGame(r.gameId)}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400">${escapeHtml(r.gameDateTime)}</div>
          </td>
          <td class="px-3 py-2.5 font-medium text-slate-200">${escapeHtml(r.providerName)}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-sky-300">${escapeHtml(r.away)} ${fmtOdds(r.awayMl)}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-sky-300">${escapeHtml(r.home)} ${fmtOdds(r.homeMl)}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-indigo-300">${r.spread !== null && r.spread !== undefined ? `${escapeHtml(r.home)} ${fmtSpread(r.spread)} (${fmtOdds(r.homeSpreadOdds)})` : "—"}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-indigo-300">${r.spread !== null && r.spread !== undefined ? `${escapeHtml(r.away)} ${fmtSpread(-r.spread)} (${fmtOdds(r.awaySpreadOdds)})` : "—"}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-emerald-300">${r.overUnder ?? "—"}</td>
          <td class="px-4 py-2.5 text-right text-[11px] text-slate-400">${escapeHtml(r.apiSource)}</td>
        </tr>
      `).join("");
    }

    const uniqueProvs = [];
    const seenP = new Set();
    for (const p of state.providers) {
      const k = `${p.id}|${p.name}`;
      if (!seenP.has(k)) { seenP.add(k); uniqueProvs.push(p); }
    }
    document.getElementById("providersCountBadge").textContent = `${uniqueProvs.length} providers`;
    document.getElementById("providersListBox").innerHTML = uniqueProvs.map(p =>
      `<span class="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200"><span class="text-sky-400 font-bold">#${escapeHtml(p.id)}</span> ${escapeHtml(p.name)}</span>`
    ).join("") || `<span class="text-xs text-slate-400">No providers loaded.</span>`;

    const futs = state.futures.filter(f => (state.sportCat === "all" || f.sport === state.sportCat) && (state.leagueFilter === "ALL" || String(f.league || "").toUpperCase() === state.leagueFilter.toUpperCase()));
    const sel = document.getElementById("filterFuturesMarket");
    const cur = sel.value;
    const mktNames = Array.from(new Set(futs.map(f => f.marketName)));
    sel.innerHTML = `<option value="ALL">All Futures Markets</option>` + mktNames.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    if (mktNames.includes(cur)) sel.value = cur;

    const chosenFuts = sel.value === "ALL" ? futs : futs.filter(f => f.marketName === sel.value);
    const rows = [];
    for (const f of chosenFuts) {
      for (const e of f.entries) rows.push({ league: f.league, marketName: f.marketName, ...e });
    }
    const fs = state.tableSort.futures, fDir = fs.dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (fs.col === "market") return fDir * `${a.league} ${a.marketName}`.localeCompare(`${b.league} ${b.marketName}`);
      if (fs.col === "book") return fDir * String(a.sportsbook || "").localeCompare(String(b.sportsbook || ""));
      if (fs.col === "team") return fDir * String(a.name || "").localeCompare(String(b.name || ""));
      if (fs.col === "odds") return cmpNullableNum(a.odds, b.odds, fDir);
      if (fs.col === "rawProb") return fDir * ((a.rawProb || 0) - (b.rawProb || 0));
      return fDir * ((a.noVigProb || 0) - (b.noVigProb || 0));
    });
    const tbody = document.getElementById("futuresTableBody");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-8 text-center text-slate-400">No futures markets available for this filter.</td></tr>`;
      return;
    }
    const fmtProbPct = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? `${(Number(v) * 100).toFixed(1)}%` : "—";
    tbody.innerHTML = rows.map(r => `
      <tr class="hover:bg-slate-800/40 transition">
        <td class="px-4 py-2.5"><span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400 mr-1.5">${escapeHtml(r.league)}</span><span class="text-slate-300">${escapeHtml(r.marketName)}</span></td>
        <td class="px-3 py-2.5 text-sky-300 font-medium">${escapeHtml(r.sportsbook || "ESPN BET")}</td>
        <td class="px-3 py-2.5 font-semibold text-white">${escapeHtml(r.name)}</td>
        <td class="px-3 py-2.5 text-right font-semibold text-indigo-300 tabular-nums">${fmtOdds(r.odds)}</td>
        <td class="px-3 py-2.5 text-right text-slate-400 tabular-nums">${fmtProbPct(r.rawProb)}</td>
        <td class="px-4 py-2.5 text-right font-bold text-emerald-400 tabular-nums">${fmtProbPct(r.noVigProb)}</td>
      </tr>
    `).join("");
  }

  function buildBetBetterGamesView(evaluatedMarkets) {
    const state = getState(), ratingStore = getQE().ratingStore;
    const q = (state.filters.bbSearch || "").toLowerCase();
    const sigF = state.filters.bbSignal || "ALL";
    const matchScope = (sp, lg) => {
      if (state.sportCat !== "all" && sp !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(lg || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      return true;
    };

    const rows = [];
    const livePreds = (state.betBetterPredictions || []).filter(p => matchScope(p.sportCat, p.league));
    for (const p of livePreds) {
      let away = p.away || p.away_team || p.visitor || "";
      let home = p.home || p.home_team || "";
      if ((!away || !home) && (p.game || p.matchup)) {
        const parts = String(p.game || p.matchup).split(/\s+(?:@|vs\.?)\s+/i);
        if (parts.length === 2) { away = parts[0].trim(); home = parts[1].trim(); }
      }
      const matchup = (away && home) ? `${away} @ ${home}` : (p.matchup || p.game || p.team || "Matchup");
      let isSwapped = false;
      const linked = evaluatedMarkets.find(m => {
        if (m.sport !== p.sportCat) return false;
        if (away && home) {
          if (teamsMatchFuzzy(m.homeFull || m.home, home) && teamsMatchFuzzy(m.awayFull || m.away, away)) {
            isSwapped = false;
            return true;
          }
          if (teamsMatchFuzzy(m.homeFull || m.home, away) && teamsMatchFuzzy(m.awayFull || m.away, home)) {
            isSwapped = true;
            return true;
          }
          return false;
        }
        return (home && teamsMatchFuzzy(m.homeFull || m.home, home)) || (away && teamsMatchFuzzy(m.awayFull || m.away, away));
      });
      if (linked && isGameConcluded(linked)) continue;
      const startTs = linked?.startTimestamp || getGameTimeMs(p, 0);
      if (!linked && startTs > 0 && startTs < Date.now() - 6 * 3600 * 1000) continue;

      const displayAway = linked ? (linked.awayFull || linked.away) : away;
      const displayHome = linked ? (linked.homeFull || linked.home) : home;
      const displayMatchup = (displayAway && displayHome) ? `${displayAway} @ ${displayHome}` : matchup;

      let aSc = parseFloat(p.away_score ?? p.predicted_away ?? p.away_proj);
      let hSc = parseFloat(p.home_score ?? p.predicted_home ?? p.home_proj);
      if (isSwapped) { const tmp = aSc; aSc = hSc; hSc = tmp; }
      if (linked?.sim) {
        aSc = Number.isFinite(aSc) ? Number((0.45 * aSc + 0.55 * Number(linked.sim.simAwayScore)).toFixed(p.sportCat === "soccer" ? 1 : 0)) : linked.sim.simAwayScore;
        hSc = Number.isFinite(hSc) ? Number((0.45 * hSc + 0.55 * Number(linked.sim.simHomeScore)).toFixed(p.sportCat === "soccer" ? 1 : 0)) : linked.sim.simHomeScore;
      }
      if (p.sportCat === "soccer") {
        if (Number.isFinite(aSc)) aSc = Number(clamp(aSc, 0.2, 4.2).toFixed(1));
        if (Number.isFinite(hSc)) hSc = Number(clamp(hSc, 0.2, 4.2).toFixed(1));
      }
      const parsedBbProb = parseFloat(p.win_prob ?? p.prob);
      let rawMlProb = (Number.isFinite(parsedBbProb) && parsedBbProb > 0) ? (parsedBbProb > 1 ? parsedBbProb / 100 : parsedBbProb) : (linked ? linked.mlRecProb : 0.5);
      if (linked && Number.isFinite(parsedBbProb) && parsedBbProb > 0) {
        const pPick = p.team || p.pick || "";
        if (pPick && linked.mlRecTeam && !teamsMatchFuzzy(pPick, linked.mlRecTeam)) {
          if (teamsMatchFuzzy(pPick, displayAway) || teamsMatchFuzzy(pPick, displayHome)) {
            rawMlProb = 1 - rawMlProb;
          }
        }
      }
      const bbCalProb = calibrateProbability(clampProb(rawMlProb), p.sportCat);
      const normProb = linked ? blendLogitProbability(linked.mlRecProb, bbCalProb, 0.40) : bbCalProb;
      const edgeNum = parseFloat(p.edge ?? p.ev);
      const effEdge = linked ? Number((((normProb - linked.mlNoVig) * 100) * 0.6 + (Number.isFinite(edgeNum) ? edgeNum * 0.4 : linked.bestEdgePct * 0.4)).toFixed(1)) : (Number.isFinite(edgeNum) ? edgeNum : 0);
      const hitRate = getEmpiricalBinConfidence(normProb);
      const hNorm = canonicalTeamKey(displayHome), aNorm = canonicalTeamKey(displayAway);
      const srsH = (ratingStore.betBetterSrs?.get(`${p.sportCat}:${String(p.league || "").toUpperCase()}:${hNorm}`) ?? ratingStore.betBetterSrs?.get(`${p.sportCat}:${hNorm}`))?.rating;
      const srsA = (ratingStore.betBetterSrs?.get(`${p.sportCat}:${String(p.league || "").toUpperCase()}:${aNorm}`) ?? ratingStore.betBetterSrs?.get(`${p.sportCat}:${aNorm}`))?.rating;
      const srsDiff = (Number.isFinite(srsH) && Number.isFinite(srsA)) ? Number((srsH - srsA).toFixed(2)) : null;

      rows.push({
        gameId: linked?.id || "",
        league: p.league || linked?.league || "",
        matchup: displayMatchup,
        startTimestamp: startTs > 0 ? startTs : Number.MAX_SAFE_INTEGER,
        gameDateTime: linked?.gameDateTime || (startTs > 0 ? fmtGameDateTime(startTs) : (p.game_time || p.date || "Upcoming")),
        awayScore: Number.isFinite(aSc) ? aSc : "—",
        homeScore: Number.isFinite(hSc) ? hSc : "—",
        awayName: linked?.away || away || "Away",
        homeName: linked?.home || home || "Home",
        awayMl: linked?.awayMl ?? p.away_ml ?? null,
        homeMl: linked?.homeMl ?? p.home_ml ?? null,
        sport: p.sportCat || linked?.sport || "",
        mlAwayProb: linked?.mlAwayProb ?? ((p.team && teamsMatchFuzzy(p.team, displayAway)) ? normProb : (1 - normProb)),
        mlHomeProb: linked?.mlHomeProb ?? ((p.team && teamsMatchFuzzy(p.team, displayAway)) ? (1 - normProb) : normProb),
        mlDrawProb: linked?.mlDrawProb ?? null,
        mlTeam: linked ? ((linked.mlHomeProb ?? 0.5) >= (linked.mlAwayProb ?? 0.5) ? linked.home : linked.away) : (p.team || displayHome || "Pick"),
        mlIsUnderdogPlay: false,
        mlProb: linked ? Math.max(linked.mlHomeProb ?? 0.5, linked.mlAwayProb ?? 0.5) : Math.max(normProb, 1 - normProb),
        spRecTeam: linked && linked.effHomeSpread !== null && Number.isFinite(Number(linked.effHomeSpread)) ? (linked.spHomeCov >= linked.spAwayCov ? linked.home : linked.away) : "",
        spRecLine: linked && linked.effHomeSpread !== null && Number.isFinite(Number(linked.effHomeSpread)) ? (linked.spHomeCov >= linked.spAwayCov ? Number(linked.effHomeSpread) : -Number(linked.effHomeSpread)) : null,
        spProb: linked && linked.effHomeSpread !== null && Number.isFinite(Number(linked.effHomeSpread)) ? Math.max(linked.spHomeCov, linked.spAwayCov) : null,
        spreadTxt: linked && linked.effHomeSpread !== null && Number.isFinite(Number(linked.effHomeSpread)) ? `${linked.spHomeCov >= linked.spAwayCov ? linked.home : linked.away} ${fmtSpread(linked.spHomeCov >= linked.spAwayCov ? Number(linked.effHomeSpread) : -Number(linked.effHomeSpread))} (${(Math.max(linked.spHomeCov, linked.spAwayCov) * 100).toFixed(1)}%)` : (p.spread || "—"),
        totalVal: linked?.sim?.mktTotal ?? (parseFloat(p.total) || null),
        ouSide: linked?.gameOuSide || null,
        ouProb: linked?.gameOuProb ?? null,
        totalTxt: linked?.sim?.mktTotal ? (linked.totalIsEstimate ? `No O/U (EST ${linked.sim.mktTotal})` : `O/U ${linked.sim.mktTotal}: ${linked.gameOuSide} ${(linked.gameOuProb * 100).toFixed(1)}%`) : (p.total ? `O/U ${p.total}` : "—"),
        pickTxt: linked ? `Win: ${(linked.mlHomeProb ?? 0.5) >= (linked.mlAwayProb ?? 0.5) ? linked.home : linked.away} (${(Math.max(linked.mlHomeProb ?? 0.5, linked.mlAwayProb ?? 0.5) * 100).toFixed(1)}%)${linked.sport === "soccer" && Number.isFinite(linked.mlDrawProb) ? ` · Draw ${(linked.mlDrawProb * 100).toFixed(1)}%` : ""}` : `Win: ${home} (${(normProb * 100).toFixed(1)}%)`,
        hitRate,
        edgePct: effEdge,
        srsDiff,
        isLiveBb: true
      });
    }

    if (!rows.length) {
      for (const m of evaluatedMarkets) {
        if (!matchScope(m.sport, m.league)) continue;
        const hNorm = canonicalTeamKey(m.homeFull || m.home), aNorm = canonicalTeamKey(m.awayFull || m.away);
        const srsH = (ratingStore.betBetterSrs?.get(`${m.sport}:${String(m.league || "").toUpperCase()}:${hNorm}`) ?? ratingStore.betBetterSrs?.get(`${m.sport}:${hNorm}`))?.rating;
        const srsA = (ratingStore.betBetterSrs?.get(`${m.sport}:${String(m.league || "").toUpperCase()}:${aNorm}`) ?? ratingStore.betBetterSrs?.get(`${m.sport}:${aNorm}`))?.rating;
        const srsDiff = (Number.isFinite(srsH) && Number.isFinite(srsA)) ? Number((srsH - srsA).toFixed(2)) : null;
        rows.push({
          gameId: m.id,
          league: m.league,
          matchup: `${m.awayFull || m.away} @ ${m.homeFull || m.home}`,
          startTimestamp: getGameTimeMs(m),
          gameDateTime: m.gameDateTime,
          awayScore: m.sim.simAwayScore,
          homeScore: m.sim.simHomeScore,
          awayName: m.away,
          homeName: m.home,
          awayMl: m.awayMl,
          homeMl: m.homeMl,
          sport: m.sport,
          mlAwayProb: m.mlAwayProb,
          mlHomeProb: m.mlHomeProb,
          mlDrawProb: m.mlDrawProb,
          mlTeam: m.mlRecTeam,
          mlIsUnderdogPlay: false,
          mlProb: Math.max(m.mlHomeProb ?? m.mlRecProb, m.mlAwayProb ?? (1 - m.mlRecProb)),
          spRecTeam: m.spHomeCov >= m.spAwayCov ? m.home : m.away,
          spRecLine: m.effHomeSpread !== null && Number.isFinite(Number(m.effHomeSpread)) ? (m.spHomeCov >= m.spAwayCov ? Number(m.effHomeSpread) : -Number(m.effHomeSpread)) : null,
          spProb: Math.max(m.spHomeCov, m.spAwayCov),
          spreadTxt: m.effHomeSpread !== null && Number.isFinite(Number(m.effHomeSpread)) ? `${m.spHomeCov >= m.spAwayCov ? m.home : m.away} ${fmtSpread(m.spHomeCov >= m.spAwayCov ? Number(m.effHomeSpread) : -Number(m.effHomeSpread))} (${(Math.max(m.spHomeCov, m.spAwayCov) * 100).toFixed(1)}%)` : "—",
          totalVal: m.sim.mktTotal,
          ouSide: m.gameOuSide,
          ouProb: m.gameOuProb,
          totalTxt: m.sim.mktTotal ? (m.totalIsEstimate ? `No O/U (EST ${m.sim.mktTotal})` : `O/U ${m.sim.mktTotal}: ${m.gameOuSide} ${(m.gameOuProb * 100).toFixed(1)}%`) : "—",
          pickTxt: `Win: ${(m.mlHomeProb ?? 0.5) >= (m.mlAwayProb ?? 0.5) ? m.home : m.away} (${(Math.max(m.mlHomeProb ?? 0.5, m.mlAwayProb ?? 0.5) * 100).toFixed(1)}%)${m.sport === "soccer" && Number.isFinite(m.mlDrawProb) ? ` · Draw ${(m.mlDrawProb * 100).toFixed(1)}%` : ""}`,
          hitRate: m.sim.modelPct,
          edgePct: m.bestEdgePct,
          srsDiff,
          isLiveBb: false
        });
      }
    }

    const bbSort = state.tableSort.bbGames;
    return rows.filter(r => {
      if (sigF === "ACTIONABLE" && r.mlProb < 0.55) return false;
      if (sigF === "HIGH_HIT" && r.hitRate < 58) return false;
      if (q && !`${r.league} ${r.matchup} ${r.pickTxt}`.toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => {
      const dir = bbSort.dir === "asc" ? 1 : -1;
      if (bbSort.col === "time") return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || ((b.edgePct || 0) - (a.edgePct || 0)));
      if (bbSort.col === "matchup") return dir * String(a.matchup).localeCompare(String(b.matchup));
      if (bbSort.col === "score") return dir * (((Number(a.awayScore) || 0) + (Number(a.homeScore) || 0)) - ((Number(b.awayScore) || 0) + (Number(b.homeScore) || 0)));
      if (bbSort.col === "mlProb") return dir * ((a.mlProb || 0) - (b.mlProb || 0));
      if (bbSort.col === "spread") return dir * ((a.spProb || 0) - (b.spProb || 0));
      if (bbSort.col === "pick") return dir * String(a.pickTxt).localeCompare(String(b.pickTxt));
      if (bbSort.col === "hitRate") return dir * ((a.hitRate || 0) - (b.hitRate || 0));
      if (bbSort.col === "edge") return dir * ((a.edgePct || 0) - (b.edgePct || 0));
      return (getGameTimeMs(a) - getGameTimeMs(b)) || ((b.edgePct || 0) - (a.edgePct || 0));
    });
  }

  function renderBetBetterPage(evaluatedMarkets = []) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    const typeF = state.filters.bbType || "ALL";
    const sigF = state.filters.bbSignal || "ALL";
    const q = (state.filters.bbSearch || "").toLowerCase();

    document.querySelectorAll(".bb-nav-pill").forEach(btn => {
      const active = btn.dataset.bbType === typeF;
      btn.className = active
        ? "bb-nav-pill rounded-full bg-[#A8C7FA] px-3.5 py-1.5 text-xs font-semibold text-[#062E6F] transition"
        : "bb-nav-pill rounded-full bg-[#282A31] px-3.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white";
    });
    const bbTypeSel = document.getElementById("filterBetBetterType");
    if (bbTypeSel && bbTypeSel.value !== typeF) bbTypeSel.value = typeF;
    document.getElementById("bbTopProbableSection")?.classList.toggle("hidden", typeF !== "ALL" && typeF !== "GAMES");
    document.getElementById("bbGamesSection")?.classList.toggle("hidden", typeF !== "ALL" && typeF !== "GAMES");
    document.getElementById("bbPropsSection")?.classList.toggle("hidden", typeF !== "ALL" && typeF !== "PROPS");
    document.getElementById("bbSrsSection")?.classList.toggle("hidden", typeF !== "ALL" && typeF !== "SRS");

    const gameRows = buildBetBetterGamesView(evaluatedMarkets);
    const bbScoreIdx = buildScoreLookupIndex(state.scores);
    const liveBbProps = (state.betBetterProps || []).filter(p => !isPropGameConcluded(p, bbScoreIdx));
    const getBbConfScore = (p) => {
      const c = String(p.bbConfidence || "").trim();
      if (c) {
        const num = parseFloat(c.replace(/%/g, ""));
        if (Number.isFinite(num)) return num <= 1 ? num * 100 : num;
        if (/high|strong|lock|max/i.test(c)) return 80;
        if (/med|good|mod/i.test(c)) return 62;
        if (/lean/i.test(c)) return 55;
        if (/low|weak/i.test(c)) return 45;
      }
      return Number(p.hitRate) || 0;
    };
    const propRows = liveBbProps.filter(p => {
      if (state.sportCat !== "all" && p.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(p.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      const isBbActionable = p.bbVerdict ? !/^(PASS|SKIP|AVOID|NO|FOLD)/i.test(String(p.bbVerdict).trim()) : false;
      if (sigF === "ACTIONABLE" && p.signal === "PASS" && !isBbActionable) return false;
      if (sigF === "HIGH_HIT" && getBbConfScore(p) < 58) return false;
      if (q && !`${p.player} ${p.selection || ""} ${p.game || ""} ${p.team} ${p.matchup} ${p.market} ${p.league}`.toLowerCase().includes(q)) return false;
      return true;
    }).map(p => {
      const resolvedTs = Number.isFinite(Number(p.startTimestamp)) && Number(p.startTimestamp) > 0
        ? Number(p.startTimestamp)
        : (resolveGameTimestampForProp(p, bbScoreIdx) || getGameTimeMs(p));
      const displayTime = (Number.isFinite(resolvedTs) && resolvedTs < Number.MAX_SAFE_INTEGER)
        ? fmtGameDateTime(resolvedTs, p.dateIso || "", p.gameDateTime || "Upcoming")
        : (p.gameDateTime || "Upcoming");
      return { ...p, startTimestamp: resolvedTs, displayDateTime: displayTime };
    }).sort((a, b) => {
      const ps = state.tableSort.bbProps, dir = ps.dir === "asc" ? 1 : -1;
      if (ps.col === "time") return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || ((b.evPct || 0) - (a.evPct || 0)));
      if (ps.col === "player") return dir * String(a.selection || a.player).localeCompare(String(b.selection || b.player));
      if (ps.col === "line") return dir * ((a.line || 0) - (b.line || 0));
      if (ps.col === "projection") return dir * ((a.projection || 0) - (b.projection || 0));
      if (ps.col === "prob") return dir * ((a.chosenProb || 0) - (b.chosenProb || 0));
      if (ps.col === "hit") return dir * (getBbConfScore(a) - getBbConfScore(b));
      if (ps.col === "signal") return dir * String(a.bbVerdict || a.playRec || a.signal).localeCompare(String(b.bbVerdict || b.playRec || b.signal));
      if (ps.col === "ev") return dir * ((a.evPct || 0) - (b.evPct || 0));
      return (getGameTimeMs(a) - getGameTimeMs(b)) || ((b.evPct || 0) - (a.evPct || 0));
    });

    let srsRows = (state.betBetterRankings || []).filter(r => {
      if (state.sportCat !== "all" && r.sportCat !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(r.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      if (q && !`${r.team} ${r.league}`.toLowerCase().includes(q)) return false;
      return true;
    });
    if (!srsRows.length) {
      const derived = [];
      for (const m of evaluatedMarkets) {
        for (const side of [
          { team: m.awayFull || m.away, rec: m.awayRecord, atk: getTeamFeature(m.sport, m.awayFull || m.away, m.league) },
          { team: m.homeFull || m.home, rec: m.homeRecord, atk: getTeamFeature(m.sport, m.homeFull || m.home, m.league) }
        ]) {
          const elo = getEloState(`${m.sport}:${normalizeTeamKey(side.team)}`);
          const pfNum = Number.isFinite(side.atk?.avgFor) ? side.atk.avgFor.toFixed(1) : "--";
          const paNum = Number.isFinite(side.atk?.avgAgainst) ? side.atk.avgAgainst.toFixed(1) : "--";
          derived.push({ sportCat: m.sport, league: m.league, rank: 0, team: side.team, record: side.rec || "--", rating: Number(((elo - 1500) / 25).toFixed(2)), pf: pfNum, pa: paNum });
        }
      }
      const uniq = new Map();
      for (const d of derived) if (!uniq.has(`${d.league}:${canonicalTeamKey(d.team)}`)) uniq.set(`${d.league}:${canonicalTeamKey(d.team)}`, d);
      srsRows = Array.from(uniq.values()).sort((a, b) => b.rating - a.rating).map((r, idx) => ({ ...r, rank: idx + 1 }));
    }

    const hasLiveBb = (state.betBetterPredictions?.length || 0) > 0 || liveBbProps.length > 0 || (state.betBetterRankings?.length || 0) > 0;
    const srcBadge = document.getElementById("betBetterSourceBadge");
    if (srcBadge) srcBadge.textContent = hasLiveBb ? "BetBetter: Live Feed" : "BetBetter: Model-Derived Fallback";

    const avgHit = propRows.length ? (propRows.reduce((s, p) => s + getBbConfScore(p), 0) / propRows.length).toFixed(1) + "%" : (gameRows.length ? (gameRows.reduce((s, g) => s + g.hitRate, 0) / gameRows.length).toFixed(1) + "%" : "—");
    const topWinProbBb = gameRows.reduce((mx, g) => Math.max(mx, g.mlHomeProb ?? g.mlProb ?? 0, g.mlAwayProb ?? 0), 0);
    document.getElementById("bbKpiGames").textContent = String(gameRows.length);
    document.getElementById("bbKpiGamesSub").textContent = `${gameRows.filter(g => (g.mlProb || 0) >= 0.55).length} favorites (≥55%)`;
    document.getElementById("bbKpiProps").textContent = String(propRows.length);
    document.getElementById("bbKpiPropSplit").textContent = `${propRows.filter(p => p.signal === "OVER").length} OVER / ${propRows.filter(p => p.signal === "UNDER").length} UNDER`;
    document.getElementById("bbKpiHitRate").textContent = avgHit;
    document.getElementById("bbKpiTopEdge").textContent = topWinProbBb > 0 ? `Top Win Prob: ${(topWinProbBb * 100).toFixed(1)}%` : "Top Win Prob: —";
    const bbMlTopEl = document.getElementById("bbTopProbableMoneylinesBody");
    const bbSpTopEl = document.getElementById("bbTopProbableSpreadsBody");
    if (bbMlTopEl) {
      const topBbMl = gameRows.map(g => {
        const baseP = Number.isFinite(g.mlProb) ? g.mlProb : 0.5;
        const pA = Number.isFinite(g.mlAwayProb) ? g.mlAwayProb : (1 - baseP);
        const pH = Number.isFinite(g.mlHomeProb) ? g.mlHomeProb : baseP;
        const homeFav = pH >= pA;
        return {
          gameId: g.gameId, league: g.league, matchup: g.matchup,
          team: homeFav ? g.homeName : g.awayName,
          prob: Math.max(pA, pH),
          drawProb: (g.sport === "soccer" && Number.isFinite(g.mlDrawProb)) ? g.mlDrawProb : null
        };
      }).sort((a, b) => b.prob - a.prob).slice(0, 6);
      bbMlTopEl.innerHTML = topBbMl.length ? topBbMl.map((x, idx) => `
        <div data-game-id="${escapeHtml(x.gameId || "")}" class="bb-game-row flex items-center justify-between rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 ${x.gameId ? "cursor-pointer hover:border-sky-500/40" : ""} transition tabular-nums">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="text-[11px] font-bold text-slate-500">#${idx + 1}</span>
            <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-300">${escapeHtml(x.league)}</span>
            <div class="min-w-0">
              <div class="truncate font-semibold text-white">${escapeHtml(x.team)}</div>
              <div class="text-[10px] text-slate-400">${escapeHtml(x.matchup)}${Number.isFinite(x.drawProb) ? ` · Draw ${(x.drawProb * 100).toFixed(1)}%` : ""}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0"><span class="rounded-md bg-sky-500/20 px-2 py-0.5 font-bold text-sky-200 ring-1 ring-sky-400/30">${(x.prob * 100).toFixed(1)}%</span>${infoBtnGame(x.gameId)}</div>
        </div>
      `).join("") : `<div class="text-slate-400 py-3 text-center">No BetBetter matchups available.</div>`;
    }
    if (bbSpTopEl) {
      const topBbSp = gameRows.filter(g => g.spRecLine !== null && g.spRecLine !== undefined && Number.isFinite(g.spProb))
        .map(g => ({
          gameId: g.gameId, league: g.league, matchup: g.matchup,
          team: g.spRecTeam, line: g.spRecLine, prob: g.spProb
        })).sort((a, b) => b.prob - a.prob).slice(0, 6);
      bbSpTopEl.innerHTML = topBbSp.length ? topBbSp.map((x, idx) => `
        <div data-game-id="${escapeHtml(x.gameId || "")}" class="bb-game-row flex items-center justify-between rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 ${x.gameId ? "cursor-pointer hover:border-indigo-500/40" : ""} transition tabular-nums">
          <div class="flex items-center gap-2.5 min-w-0">
            <span class="text-[11px] font-bold text-slate-500">#${idx + 1}</span>
            <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-indigo-300">${escapeHtml(x.league)}</span>
            <div class="min-w-0">
              <div class="truncate font-semibold text-white">${escapeHtml(x.team)} <span class="text-indigo-300">${fmtSpread(x.line)}</span></div>
              <div class="text-[10px] text-slate-400">${escapeHtml(x.matchup)}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0"><span class="rounded-md bg-indigo-500/20 px-2 py-0.5 font-bold text-indigo-200 ring-1 ring-indigo-400/30">${(x.prob * 100).toFixed(1)}%</span>${infoBtnGame(x.gameId)}</div>
        </div>
      `).join("") : `<div class="text-slate-400 py-3 text-center">No BetBetter spread lines available.</div>`;
    }
    if (typeof Chart !== "undefined") {
      const bbCanvas = document.getElementById("chartBbProbOutcome");
      if (bbCanvas && typeof Chart === "function") {
        const bbSlice = gameRows.slice(0, 10);
        const bbLabels = bbSlice.map(g => g.matchup.length > 26 ? g.matchup.slice(0, 26) + "…" : g.matchup);
        const bbWinData = bbSlice.map(g => {
          const pA = g.mlAwayProb ?? (1 - (g.mlProb ?? 0.5));
          const pH = g.mlHomeProb ?? (g.mlProb ?? 0.5);
          return Number((Math.max(pA, pH) * 100).toFixed(1));
        });
        const bbDrawData = bbSlice.map(g => g.sport === "soccer" && Number.isFinite(g.mlDrawProb) ? Number((g.mlDrawProb * 100).toFixed(1)) : 0);
        const bbSpData = bbSlice.map(g => Number.isFinite(g.spProb) ? Number((g.spProb * 100).toFixed(1)) : null);
        const bbMeta = bbSlice.map(g => {
          const pA = g.mlAwayProb ?? (1 - (g.mlProb ?? 0.5));
          const pH = g.mlHomeProb ?? (g.mlProb ?? 0.5);
          const favTeam = pH >= pA ? g.homeName : g.awayName;
          return {
            favTeam, away: g.awayName, home: g.homeName,
            pA: (pA * 100).toFixed(1), pH: (pH * 100).toFixed(1),
            hasDraw: g.sport === "soccer",
            spLabel: g.spRecLine !== null && g.spRecLine !== undefined ? `${g.spRecTeam} ${fmtSpread(g.spRecLine)}` : "No Spread"
          };
        });
        if (chartBbProbOutcome) {
          chartBbProbOutcome.data.labels = bbLabels;
          chartBbProbOutcome.data.datasets[0].data = bbWinData;
          chartBbProbOutcome.data.datasets[1].data = bbDrawData;
          chartBbProbOutcome.data.datasets[2].data = bbSpData;
          chartBbProbOutcome.$probMeta = bbMeta;
          applyChartTheme(chartBbProbOutcome);
      chartBbProbOutcome.update("none");
        } else {
          chartBbProbOutcome = new Chart(bbCanvas.getContext("2d"), {
            type: "bar",
            data: {
              labels: bbLabels,
              datasets: [
                { label: "More Probable Winner %", data: bbWinData, backgroundColor: "rgba(56, 189, 248, 0.85)", borderRadius: 4 },
                { label: "Draw Prob % (Soccer)", data: bbDrawData, backgroundColor: "rgba(251, 191, 36, 0.8)", borderRadius: 4 },
                { label: "Most Probable Spread Cover %", data: bbSpData, backgroundColor: "rgba(129, 140, 248, 0.8)", borderRadius: 4 }
              ]
            },
            options: {
              responsive: true, maintainAspectRatio: false,
              plugins: {
                legend: { labels: { color: "#cbd5e1", font: { size: 11 } } },
                tooltip: {
                  callbacks: {
                    label: (ctx) => {
                      const meta = (ctx.chart.$probMeta || [])[ctx.dataIndex];
                      if (!meta) return `${ctx.dataset.label}: ${ctx.parsed.y}%`;
                      if (ctx.datasetIndex === 0) return `More Probable Winner: ${meta.favTeam} (${ctx.parsed.y}%) [${meta.away} ${meta.pA}% vs ${meta.home} ${meta.pH}%]`;
                      if (ctx.datasetIndex === 1) return meta.hasDraw ? `Draw Probability: ${ctx.parsed.y}%` : "Draw Probability: N/A (Non-draw sport)";
                      return `Most Probable Spread: ${meta.spLabel} (${ctx.parsed.y ?? "—"}%)`;
                    }
                  }
                }
              },
              scales: { x: { ticks: { color: "#94a3b8", font: { size: 10 } }, grid: { display: false } }, y: { min: 0, max: 100, ticks: { color: "#94a3b8", font: { size: 10 }, callback: v => `${v}%` }, grid: { color: "rgba(51,65,85,0.4)" } } }
            }
          });
          chartBbProbOutcome.$probMeta = bbMeta;
        }
      }
    }
    document.getElementById("bbKpiSrs").textContent = String(srsRows.length);
    const setPillTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = String(v); };
    setPillTxt("bbPillCountGames", gameRows.length);
    setPillTxt("bbPillCountProps", propRows.length);
    setPillTxt("bbPillCountSrs", srsRows.length);
    setPillTxt("bbPillCountAll", gameRows.length + propRows.length + srsRows.length);

    document.getElementById("bbGamesBadge").textContent = `${gameRows.length} matchups`;
    const predBody = document.getElementById("betBetterPredBody");
    if (predBody) {
      predBody.innerHTML = gameRows.length ? gameRows.map(g => `
        <tr data-game-id="${escapeHtml(g.gameId)}" class="bb-game-row ${g.gameId ? "cursor-pointer hover:bg-slate-800/40" : ""} transition tabular-nums">
          <td class="px-4 py-3">
            <div class="flex items-center gap-1.5">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-300">${escapeHtml(g.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(g.matchup)}</span>
              ${infoBtnGame(g.gameId)}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400">${g.isLiveBb ? "BetBetter Live" : "QuantEngine"}</div>
          </td>
          <td class="px-3 py-3 text-[11px] text-slate-300 whitespace-nowrap">${escapeHtml(g.gameDateTime)}</td>
          <td class="px-3 py-3">
            <div class="font-semibold text-sky-300">${escapeHtml(g.mlTeam)} (${(g.mlProb * 100).toFixed(1)}%)</div>
            <div class="text-[11px] text-slate-400">${g.awayMl ? `${fmtOdds(g.awayMl)} / ${fmtOdds(g.homeMl)}` : "—"}</div>
            ${Number.isFinite(g.mlAwayProb) && Number.isFinite(g.mlHomeProb) ? `<div class="text-[10px] text-slate-400">${escapeHtml(g.awayName)} ${(g.mlAwayProb * 100).toFixed(1)}% · ${escapeHtml(g.homeName)} ${(g.mlHomeProb * 100).toFixed(1)}%</div>` : ""}
          </td>
          <td class="px-3 py-3 text-[11px]">
            <div class="text-indigo-300">${escapeHtml(g.spreadTxt)}</div>
            <div class="text-slate-400">${escapeHtml(g.totalTxt)}</div>
          </td>
          <td class="px-3 py-3"><span class="rounded-md bg-violet-500/15 px-2 py-0.5 font-semibold text-violet-200">${escapeHtml(g.pickTxt)}</span>${g.mlIsUnderdogPlay ? ` <span class="inline-flex items-center rounded bg-fuchsia-500/20 px-1.5 py-0.5 text-[10px] font-bold text-fuchsia-300 ring-1 ring-fuchsia-400/40">UNDERDOG</span>` : ""}</td>
          <td class="px-3 py-3 text-right font-semibold text-emerald-400">${(Number.isFinite(Number(g.hitRate)) ? Number(g.hitRate) : 50).toFixed(1)}%</td>
          <td class="px-4 py-3 text-right">
            <div class="font-semibold ${g.edgePct >= 0 ? "text-emerald-400" : "text-slate-400"}">${g.edgePct >= 0 ? "+" : ""}${g.edgePct.toFixed(1)}%</div>
            <div class="text-[10px] text-slate-400">${g.srsDiff !== null ? `SRS ${g.srsDiff >= 0 ? "+" : ""}${g.srsDiff}` : "—"}</div>
          </td>
        </tr>`).join("") : `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400">No matchups match the current BetBetter filter.</td></tr>`;
    }

    document.getElementById("bbPropsBadge").textContent = `${propRows.length} props`;
    const propsBody = document.getElementById("betBetterPropsBody");
    if (propsBody) {
      propsBody.innerHTML = propRows.length ? propRows.map(p => {
        const safeChosenProb = Number.isFinite(Number(p.chosenProb)) ? Number(p.chosenProb) : 0.5;
        const safeHitRate = Number.isFinite(Number(p.hitRate)) ? Number(p.hitRate) : 50;
        const hasBbEv = p.evPct !== null && p.evPct !== undefined && p.evPct !== "" && Number.isFinite(Number(p.evPct));
        const safeEvPct = hasBbEv ? Number(p.evPct) : null;
        const safeProjTxt = Number.isFinite(Number(p.projection)) ? Number(p.projection).toFixed(2) : "—";
        const displayProbPct = p.bbWinProbabilityPct !== null && p.bbWinProbabilityPct !== undefined && !p.espnCalibrated ? Number(p.bbWinProbabilityPct).toFixed(1) : (safeChosenProb * 100).toFixed(1);
        const displayFairOdds = Number.isFinite(Number(p.bbFairOdds)) ? fmtOdds(p.bbFairOdds) : (Number.isFinite(Number(p.fairOdds)) ? fmtOdds(p.fairOdds) : fmtOdds(probToAmerican(safeChosenProb)));
        const confTxt = p.bbConfidence ? escapeHtml(p.bbConfidence) : `${safeHitRate.toFixed(0)}%`;
        const verdictBadge = p.bbVerdict
          ? `<span class="rounded-md ${/PASS|SKIP|AVOID|NO/i.test(p.bbVerdict) ? "bg-slate-800 text-slate-400" : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"} px-2 py-0.5 text-[11px] font-semibold">${escapeHtml(p.bbVerdict)}</span>`
          : formatPlayRecBadge(p);
        return `
        <tr data-prop-id="${escapeHtml(p.id)}" class="bb-prop-row cursor-pointer hover:bg-slate-800/40 transition tabular-nums">
          <td class="px-4 py-3">
            <div class="flex items-center gap-1.5">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-indigo-400">${escapeHtml(p.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(p.selection || p.player)}</span>
              ${infoBtnProp(p.id)}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400">${escapeHtml(p.game || p.matchup)} · ${p.espnCalibrated ? "ESPN Calibrated" : (p.importedBb ? "BetBetter Imported" : "BetBetter Model")}</div>
          </td>
          <td class="px-3 py-3 text-[11px] text-slate-300 whitespace-nowrap">${escapeHtml(p.displayDateTime || p.gameDateTime || "Upcoming")}</td>
          <td class="px-3 py-3">
            <div class="font-medium text-slate-200">${escapeHtml(p.market)} (${p.line})</div>
            <div class="text-[11px] text-violet-300">Fair Odds: ${displayFairOdds}</div>
          </td>
          <td class="px-3 py-3 text-right font-bold text-white">${safeProjTxt}</td>
          <td class="px-3 py-3 font-semibold text-sky-300">${displayProbPct}% ${escapeHtml(p.sideLean || "OVER")}</td>
          <td class="px-3 py-3 text-right"><div class="font-semibold text-emerald-400">${confTxt}</div><div class="text-[10px] text-slate-400">${escapeHtml(p.sampleLabel || "—")}</div></td>
          <td class="px-3 py-3 text-center">${verdictBadge}</td>
          <td class="px-4 py-3 text-right"><div class="font-semibold ${hasBbEv && safeEvPct >= 0 ? "text-emerald-400" : "text-slate-400"}">${hasBbEv ? `${safeEvPct >= 0 ? "+" : ""}${safeEvPct.toFixed(1)}%` : "—"}</div><div class="text-[10px] text-amber-300">${(p.propKelly ?? 0).toFixed(2)}% Kelly</div></td>
        </tr>`;
      }).join("") : `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">No BetBetter props loaded (isolated from PrizePicks). Click + Import BetBetter Props or Sync BetBetter Live.</td></tr>`;
    }

    const ss = state.tableSort.bbSrs, sDir = ss.dir === "asc" ? 1 : -1;
    srsRows.sort((a, b) => {
      if (ss.col === "rank") return sDir * ((a.rank || 0) - (b.rank || 0));
      if (ss.col === "team") return sDir * String(a.team).localeCompare(String(b.team));
      if (ss.col === "record") return sDir * ((parseRecordWinPct(a.record)?.winPct || 0) - (parseRecordWinPct(b.record)?.winPct || 0));
      if (ss.col === "pf") return sDir * ((parseFloat(a.pf) || 0) - (parseFloat(b.pf) || 0));
      return sDir * ((a.rating || 0) - (b.rating || 0));
    });
    const srsBody = document.getElementById("betBetterSrsBody");
    const badge = document.getElementById("betBetterCountBadge");
    if (badge) badge.textContent = `${srsRows.length} SRS`;
    if (srsBody) {
      srsBody.innerHTML = srsRows.length ? srsRows.map(r => `
        <tr class="hover:bg-slate-800/30">
          <td class="px-4 py-2 text-slate-300 tabular-nums"><span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-300">${escapeHtml(r.league)}</span> #${r.rank}</td>
          <td class="px-3 py-2 font-medium text-white">${escapeHtml(r.team)}</td>
          <td class="px-3 py-2 text-slate-300 tabular-nums">${escapeHtml(r.record)}</td>
          <td class="px-3 py-2 text-right font-semibold ${r.rating >= 0 ? "text-emerald-400" : "text-rose-400"} tabular-nums">${r.rating > 0 ? "+" : ""}${r.rating.toFixed(2)}</td>
          <td class="px-4 py-2 text-right text-slate-400 tabular-nums">${escapeHtml(String(r.pf))} / ${escapeHtml(String(r.pa))}</td>
        </tr>`).join("") : `<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400">No SRS power rankings available for this filter.</td></tr>`;
    }
  }

  function renderDataSourcesTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    const grid = document.getElementById("dataSourcesStatusGrid");
    const tbody = document.getElementById("dataSourcesEndpointBody");
    if (!grid || !tbody) return;
    const ps = state.providerSync || {};
    const espnDone = (state.scores || []).filter(g => isGameConcluded(g) && /ESPN/i.test(String(g.source || ""))).length;
    const ppCount = (state.props || []).filter(p => /PrizePicks/i.test(String(p.source || p.sportsbook || ""))).length;
    const bbCount = (state.betBetterProps || []).length;
    const cards = [
      { title: "ESPN Site API v2", status: ps.espnSite?.status || "idle", detail: ps.espnSite?.detail || "Idle", sub: `${state.scores.length} games (${espnDone} completed for calibration)` },
      { title: "ESPN Core API v2", status: ps.espnCore?.status || "idle", detail: ps.espnCore?.detail || "Idle", sub: `${state.providers.length} sportsbooks · ${state.futures.length} futures` },
      { title: "ESPN Common API v3", status: ps.espnStats?.status || "idle", detail: ps.espnStats?.detail || "Idle", sub: `${ratingStore.playerStats.size} player profiles (current + prior season)` },
      { title: "BetBetter Modeling API", status: ps.betbetter?.status || "idle", detail: ps.betbetter?.detail || "Idle", sub: `${(state.betBetterRankings || []).length} SRS teams · ${bbCount} props · ${(state.betBetterPredictions || []).length} pred` },
      { title: "PrizePicks Local JSON", status: ppCount > 0 ? "ok" : "idle", detail: `${ppCount} props`, sub: "Chunked O(N) parser · sport-scoped team IDs" },
      { title: "IndexedDB Cache", status: state.lastUpdated ? "ok" : "idle", detail: state.lastUpdated ? new Date(state.lastUpdated).toLocaleTimeString() : "Empty", sub: "Offline persistence (SportsAnalyticsDB)" }
    ];
    grid.innerHTML = cards.map(c => {
      const badgeCls = c.status === "ok" ? "bg-emerald-500/15 text-emerald-300" : c.status === "warn" ? "bg-amber-500/15 text-amber-300" : "bg-slate-800 text-slate-300";
      return `
        <div class="rounded-xl border border-[#2F3139] bg-slate-950/60 p-3">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold text-white">${escapeHtml(c.title)}</span>
            <span class="rounded-full px-2 py-0.5 text-[10px] font-semibold ${badgeCls}">${escapeHtml(c.detail)}</span>
          </div>
          <div class="mt-1.5 text-[11px] text-slate-400">${escapeHtml(c.sub)}</div>
        </div>`;
    }).join("");

    const rows = [
      ["ESPN Site v2", "site.api.espn.com/apis/site/v2/sports/{sport}/{league}/scoreboard & summary", "Live + upcoming 7d slates, completed games (-3d) for ESPN calibration", ps.espnSite?.detail || "Idle"],
      ["ESPN Core v2", "sports.core.api.espn.com/v2/.../odds, propBets, providers, futures", "Multi-book moneylines, spreads, totals, prop odds & futures", ps.espnCore?.detail || "Idle"],
      ["ESPN Common v3", "site.web.api.espn.com/apis/common/v3/.../gamelog & stats", "Current & prior-season player averages, EWMA & dispersion", ps.espnStats?.detail || "Idle"],
      ["BetBetter API", "betbetter.world/{league}/best-bets, prop-bets, predicted-scores, power-rankings", "SRS power ratings, projected scores & BetBetter player props", ps.betbetter?.detail || "Idle"],
      ["PrizePicks JSON", "Local file upload / paste (projections JSON)", "Player prop lines with league-scoped team_data.data.id resolution", `${ppCount} props`]
    ];
    const se = state.tableSort.sourcesEndpoints, seDir = se.dir === "asc" ? 1 : -1;
    const colIdx = se.col === "endpoint" ? 1 : se.col === "role" ? 2 : se.col === "status" ? 3 : 0;
    rows.sort((a, b) => seDir * String(a[colIdx]).localeCompare(String(b[colIdx])));
    tbody.innerHTML = rows.map(r => `
      <tr class="hover:bg-slate-800/30">
        <td class="px-4 py-2.5 font-semibold text-white">${escapeHtml(r[0])}</td>
        <td class="px-3 py-2.5 font-mono text-[11px] text-sky-300">${escapeHtml(r[1])}</td>
        <td class="px-3 py-2.5 text-slate-300">${escapeHtml(r[2])}</td>
        <td class="px-4 py-2.5 text-right text-slate-300 tabular-nums">${escapeHtml(r[3])}</td>
      </tr>`).join("");

  }

  function renderBacktestPanel() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    const bt = state.backtestResults || runEspnWalkForwardBacktest(state.scores, Number(document.getElementById("selectBacktestMinEdge")?.value || 2));
    const setTxt = (id, txt) => { const el = document.getElementById(id); if (el) el.textContent = txt; };
    setTxt("btGamesBets", `${bt.totalGames} / ${bt.bets}`);
    setTxt("btWinRate", bt.bets ? `${bt.winRatePct}%` : "—");
    setTxt("btFlatRoi", bt.bets ? `${bt.flatRoiPct >= 0 ? "+" : ""}${bt.flatRoiPct}%` : "—");
    setTxt("btKellyRoi", bt.bets ? `${bt.kellyRoiPct >= 0 ? "+" : ""}${bt.kellyRoiPct}%` : "—");
    setTxt("btMaxDd", bt.bets ? `-${bt.maxDdPct}%` : "—");
    const clvSigTxt = (bt.clvTStat !== null && bt.clvTStat !== undefined) ? ` (t=${bt.clvTStat >= 0 ? "+" : ""}${bt.clvTStat}, p=${bt.clvPValue})` : "";
    setTxt("btAvgClv", bt.avgClvPct !== null && bt.avgClvPct !== undefined ? `${bt.avgClvPct >= 0 ? "+" : ""}${bt.avgClvPct}%${clvSigTxt}` : "N/A (No Open)");
    const roiSigTxt = (bt.roiTStat !== null && bt.roiTStat !== undefined) ? ` · ROI t=${bt.roiTStat >= 0 ? "+" : ""}${bt.roiTStat} (p=${bt.roiPValue})` : "";
    setTxt("btBrierLogLoss", bt.brier !== null ? `${bt.brier} / ${bt.logLoss}${bt.bssPct !== null ? ` (BSS ${bt.bssPct >= 0 ? "+" : ""}${bt.bssPct}%)` : ""}${bt.sharpeRatio !== null && bt.sharpeRatio !== undefined ? ` · SR ${bt.sharpeRatio} · PF ${bt.profitFactor ?? "—"}` : ""}${roiSigTxt}` : "—");

    const tbody = document.getElementById("backtestSportBody");
    if (tbody) {
      const bts = state.tableSort.backtestSport, bDir = bts.dir === "asc" ? 1 : -1;
      const sportRows = [...(bt.bySport || [])].sort((a, b) => {
        if (bts.col === "sport") return bDir * String(a.sport || "").localeCompare(String(b.sport || ""));
        if (bts.col === "bets") return bDir * ((a.bets || 0) - (b.bets || 0));
        if (bts.col === "winRate") return bDir * ((a.wins / Math.max(1, a.bets)) - (b.wins / Math.max(1, b.bets)));
        return bDir * ((a.profit / Math.max(1, a.bets)) - (b.profit / Math.max(1, b.bets)));
      });
      tbody.innerHTML = sportRows.length ? sportRows.map(r => {
        const wr = ((r.wins / Math.max(1, r.bets)) * 100).toFixed(1);
        const roi = ((r.profit / Math.max(1, r.bets)) * 100).toFixed(1);
        return `<tr class="hover:bg-slate-800/30"><td class="px-3 py-2 font-semibold text-white uppercase">${escapeHtml(r.sport)}</td><td class="px-2 py-2 text-right text-slate-300">${r.bets}</td><td class="px-2 py-2 text-right text-sky-300">${wr}%</td><td class="px-3 py-2 text-right font-semibold ${Number(roi) >= 0 ? "text-emerald-400" : "text-rose-400"}">${Number(roi) >= 0 ? "+" : ""}${roi}%</td></tr>`;
      }).join("") : `<tr><td colspan="4" class="px-3 py-6 text-center text-slate-500">Click "Run ESPN Backtest" to evaluate historical ESPN slates.</td></tr>`;
    }

    const clvBody = document.getElementById("espnClvRecordsBody");
    const clvBadge = document.getElementById("espnClvRecordsBadge");
    if (clvBody) {
      const scoreMap = new Map((state.scores || []).map(s => [String(s.id), s]));
      const clvRecs = Object.entries(state.pregameSnapshots || {}).filter(([, s]) => {
        // Exclude legacy records whose "open" was captured at or after kickoff.
        if (!s || !s.frozen) return true;
        if (s.openSource === "ESPN Core v2") return true;
        const openTs = Number(s.openTs || s.capturedAt || 0);
        const startTs = Number(s.startTimestamp || 0);
        return !(startTs > 0 && openTs >= startTs - 60000);
      }).map(([id, s]) => {
        const g = scoreMap.get(String(id));
        const oA = s.openAwayMl ?? null, oH = s.openHomeMl ?? null;
        const cA = s.closeAwayMl ?? null, cH = s.closeHomeMl ?? null;
        const clv = s.clv || ((oA && oH && cA && cH) ? (() => {
          const [onA, onH] = noVigTwoWay(oA, oH);
          const [cnA, cnH] = noVigTwoWay(cA, cH);
          return { awayClvPct: Number(((cnA - onA) * 100).toFixed(2)), homeClvPct: Number(((cnH - onH) * 100).toFixed(2)) };
        })() : {});
        const sMove = (s.openSpread !== null && s.openSpread !== undefined && s.closeSpread !== null && s.closeSpread !== undefined && Number.isFinite(Number(s.openSpread)) && Number.isFinite(Number(s.closeSpread)))
          ? Number((Number(s.closeSpread) - Number(s.openSpread)).toFixed(1)) : null;
        return {
          id, league: s.league || g?.league || "ESPN",
          matchup: s.matchup || (g ? `${g.awayFull || g.away} @ ${g.homeFull || g.home}` : `Game #${id}`),
          startTimestamp: Number(s.startTimestamp || g?.startTimestamp || 0),
          oA, oH, cA, cH,
          oSp: s.openSpread ?? null, cSp: s.closeSpread ?? null,
          sMove,
          awayClvPct: clv.awayClvPct ?? null,
          homeClvPct: clv.homeClvPct ?? null,
          frozen: Boolean(s.frozen),
          openSource: s.openSource || "ESPN"
        };
      }).sort((a, b) => (a.startTimestamp || 0) - (b.startTimestamp || 0));
      if (clvBadge) clvBadge.textContent = `${clvRecs.length} records`;
      clvBody.innerHTML = clvRecs.length ? clvRecs.slice(0, 120).map(r => `
        <tr class="hover:bg-slate-800/30">
          <td class="px-3 py-2"><span class="mr-1.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${escapeHtml(r.league)}</span><span class="font-semibold text-white">${escapeHtml(r.matchup)}</span></td>
          <td class="px-3 py-2 text-slate-300">${fmtOdds(r.oA)} / ${fmtOdds(r.oH)}${r.oSp !== null ? ` · <span class="text-indigo-300">${fmtSpread(r.oSp)}</span>` : ""}</td>
          <td class="px-3 py-2 text-slate-200">${fmtOdds(r.cA)} / ${fmtOdds(r.cH)}${r.cSp !== null ? ` · <span class="text-indigo-300">${fmtSpread(r.cSp)}</span>` : ""}</td>
          <td class="px-3 py-2 text-right font-semibold ${r.sMove !== null && r.sMove !== 0 ? "text-amber-300" : "text-slate-400"}">${r.sMove !== null ? `${r.sMove > 0 ? "+" : ""}${r.sMove}` : "—"}</td>
          <td class="px-3 py-2 text-right font-semibold">${r.homeClvPct !== null ? `<span class="${r.homeClvPct >= 0 ? "text-emerald-400" : "text-slate-300"}">${r.homeClvPct >= 0 ? "+" : ""}${r.homeClvPct}%</span> / <span class="${r.awayClvPct >= 0 ? "text-emerald-400" : "text-slate-300"}">${r.awayClvPct >= 0 ? "+" : ""}${r.awayClvPct}%</span>` : "—"}</td>
          <td class="px-3 py-2 text-right text-[10px]"><span class="rounded px-1.5 py-0.5 font-semibold ${r.frozen ? "bg-emerald-500/15 text-emerald-300" : "bg-sky-500/15 text-sky-300"}">${r.frozen ? "FROZEN" : "OPEN"}</span> <span class="text-slate-400">${escapeHtml(r.openSource)}</span></td>
        </tr>`).join("") : `<tr><td colspan="6" class="px-3 py-6 text-center text-slate-500">Sync ESPN or run ESPN Backtest to capture open/close CLV records.</td></tr>`;
    }

    if (typeof Chart !== "undefined" && state.activeTab === "lab") {
      const canvas = document.getElementById("chartBacktestEquity");
      if (canvas && typeof Chart === "function") {
        const pts = bt.equityCurve || [];
        const btLabels = pts.map((_, idx) => idx === 0 ? "Start" : `#${idx}`);
        const flatData = pts.map(p => p.flatUnits);
        const kellyData = pts.map(p => p.kellyPct);
        if (chartBacktestEquity) {
          chartBacktestEquity.data.labels = btLabels;
          chartBacktestEquity.data.datasets[0].data = flatData;
          chartBacktestEquity.data.datasets[1].data = kellyData;
          applyChartTheme(chartBacktestEquity);
      chartBacktestEquity.update("none");
        } else {
        chartBacktestEquity = new Chart(canvas.getContext("2d"), {
          type: "line",
          data: {
            labels: pts.map((_, idx) => idx === 0 ? "Start" : `#${idx}`),
            datasets: [
              { label: "Flat 1u Profit (u)", data: pts.map(p => p.flatUnits), borderColor: "#34d399", backgroundColor: "rgba(52,211,153,0.15)", tension: 0.25, pointRadius: 1.5 },
              { label: "Kelly Bankroll Δ (%)", data: pts.map(p => p.kellyPct), borderColor: "#38bdf8", backgroundColor: "rgba(56,189,248,0.12)", tension: 0.25, pointRadius: 1.5 }
            ]
          },
          options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { labels: { color: "#cbd5e1", font: { size: 11 } } } },
            scales: { x: { ticks: { color: "#94a3b8", font: { size: 10 } }, grid: { display: false } }, y: { ticks: { color: "#94a3b8", font: { size: 10 } }, grid: { color: "rgba(51,65,85,0.35)" } } }
          }
        });
        }
      }
    }
  }

  function renderLab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    renderBacktestPanel();
    const empW = getEmpiricalWeights(), cal = ratingStore.calibration.probCal || {};
    const calTargetLabel = cal.target === "home-win-or-expected-points-share" ? "Home win | Soccer points share" : (cal.target === "expected-points-share" ? "Soccer points share" : "Home win");
    const calScopeLabel = cal.evaluationScope === "out-of-sample-chronological-holdout" ? "Out-of-sample (70/30)" : (cal.evaluationScope === "in-sample-not-held-out" ? "In-sample" : "Baseline");
    const calTemp = cal.temp === null || cal.temp === undefined ? null : Number(cal.temp);
    const calBias = cal.bias === null || cal.bias === undefined ? null : Number(cal.bias);
    const calTempText = Number.isFinite(calTemp) ? calTemp.toFixed(3) : "1.000";
    const calBiasText = Number.isFinite(calBias) ? `${calBias >= 0 ? "+" : ""}${calBias.toFixed(3)}` : "+0.000";
    document.getElementById("labWeightsBox").innerHTML = `
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>MOV-Elo Weight</span><span class="font-semibold text-sky-400 tabular-nums">${(empW.wElo * 100).toFixed(1)}%</span></div>
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>Glicko-2 Weight</span><span class="font-semibold text-indigo-400 tabular-nums">${(empW.wGlicko * 100).toFixed(1)}%</span></div>
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>GBDT + XGBoost Weight</span><span class="font-semibold text-emerald-400 tabular-nums">${(empW.wLgb * 100).toFixed(1)}%</span></div>
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>Calibration Temp / Bias</span><span class="font-semibold text-amber-400 tabular-nums">T=${calTempText} / b=${calBiasText}</span></div>
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>Calibration Source</span><span class="font-semibold text-slate-200 tabular-nums">${escapeHtml(cal.sourceLabel || "Baseline")} (IRLS)</span></div>
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>Calibration Target</span><span class="font-semibold text-amber-300 tabular-nums">${escapeHtml(calTargetLabel)}</span></div>
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>Evaluation Scope</span><span class="font-semibold ${cal.evaluationScope === "out-of-sample-chronological-holdout" ? "text-emerald-300" : "text-slate-300"} tabular-nums">${escapeHtml(calScopeLabel)}</span></div>
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>Per-Sport Calibration</span><span class="font-semibold text-cyan-300 tabular-nums">${Object.entries(ratingStore.calibration.bySport || {}).slice(0, 4).map(([k, v]) => `${k.slice(0, 3).toUpperCase()}:T=${(Number.isFinite(Number(v?.temp)) ? Number(v.temp) : 1).toFixed(2)}`).join(" · ") || "Global Fallback"}</span></div>
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>Sim Engines</span><span class="font-semibold text-fuchsia-300 tabular-nums">footballsim · fbsimcore · basket-sim · ZenGM</span></div>
      <div class="flex justify-between rounded-lg bg-slate-950/60 px-3 py-2"><span>Active Engine</span><span class="font-semibold text-violet-300 tabular-nums">v${escapeHtml(window.QuantEngine?.version || "1.4.0-quant")} · Per-Sport Cal · Convex QP (PSD)</span></div>
    `;
  }

  function renderCharts(markets) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = _host.getAllEspnLeagues(), SPORT_CONFIG = _host.getSportConfig();
    if (typeof Chart === "undefined") return;
    if (state.activeTab !== "markets" && state.activeTab !== "lab") return;
    try {
    if (state.activeTab === "markets") {
    const probSlice = markets.slice(0, 10);
    const probLabels = probSlice.map(m => `${m.away}@${m.home}`);
    const winWinnerProbs = probSlice.map(m => {
      const pA = m.mlAwayProb ?? (1 - m.mlRecProb);
      const pH = m.mlHomeProb ?? m.mlRecProb;
      return Number((Math.max(pA, pH) * 100).toFixed(1));
    });
    const drawProbs = probSlice.map(m => m.sport === "soccer" && Number.isFinite(m.mlDrawProb) ? Number((m.mlDrawProb * 100).toFixed(1)) : 0);
    const spreadCoverProbs = probSlice.map(m => (m.effHomeSpread !== null && m.effHomeSpread !== undefined && Number.isFinite(Number(m.effHomeSpread))) ? Number((Math.max(m.spHomeCov, m.spAwayCov) * 100).toFixed(1)) : null);
    const probMeta = probSlice.map(m => {
      const pA = m.mlAwayProb ?? (1 - m.mlRecProb);
      const pH = m.mlHomeProb ?? m.mlRecProb;
      const favTeam = pH >= pA ? m.home : m.away;
      const hasSp = m.effHomeSpread !== null && m.effHomeSpread !== undefined && Number.isFinite(Number(m.effHomeSpread));
      const spTeam = hasSp ? (m.spHomeCov >= m.spAwayCov ? m.home : m.away) : "";
      const spLine = hasSp ? fmtSpread(m.spHomeCov >= m.spAwayCov ? Number(m.effHomeSpread) : -Number(m.effHomeSpread)) : "";
      return { favTeam, away: m.away, home: m.home, pA: (pA * 100).toFixed(1), pH: (pH * 100).toFixed(1), hasDraw: m.sport === "soccer", spLabel: hasSp ? `${spTeam} ${spLine}` : "No Spread" };
    });

    const probCanvas = document.getElementById("chartProbOutcome");
    if (probCanvas && typeof Chart === "function") {
      if (chartProbOutcome) {
        chartProbOutcome.data.labels = probLabels;
        chartProbOutcome.data.datasets[0].data = winWinnerProbs;
        chartProbOutcome.data.datasets[1].data = drawProbs;
        chartProbOutcome.data.datasets[2].data = spreadCoverProbs;
        chartProbOutcome.$probMeta = probMeta;
        applyChartTheme(chartProbOutcome);
      chartProbOutcome.update("none");
      } else {
        chartProbOutcome = new Chart(probCanvas.getContext("2d"), {
          type: "bar",
          data: {
            labels: probLabels,
            datasets: [
              { label: "More Probable Winner %", data: winWinnerProbs, backgroundColor: "rgba(56, 189, 248, 0.85)", borderRadius: 4 },
              { label: "Draw Prob % (Soccer)", data: drawProbs, backgroundColor: "rgba(251, 191, 36, 0.8)", borderRadius: 4 },
              { label: "Most Probable Spread Cover %", data: spreadCoverProbs, backgroundColor: "rgba(129, 140, 248, 0.8)", borderRadius: 4 }
            ]
          },
          options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
              legend: { labels: { color: "#cbd5e1", font: { size: 11 } } },
              tooltip: {
                callbacks: {
                  label: (ctx) => {
                    const meta = (ctx.chart.$probMeta || [])[ctx.dataIndex];
                    if (!meta) return `${ctx.dataset.label}: ${ctx.parsed.y}%`;
                    if (ctx.datasetIndex === 0) return `More Probable Winner: ${meta.favTeam} (${ctx.parsed.y}%) [${meta.away} ${meta.pA}% vs ${meta.home} ${meta.pH}%]`;
                    if (ctx.datasetIndex === 1) return meta.hasDraw ? `Draw Probability: ${ctx.parsed.y}%` : "Draw Probability: N/A (Non-draw sport)";
                    return `Most Probable Spread: ${meta.spLabel} (${ctx.parsed.y ?? "—"}%)`;
                  }
                }
              }
            },
            scales: { x: { ticks: { color: "#94a3b8", font: { size: 10 } }, grid: { display: false } }, y: { min: 0, max: 100, ticks: { color: "#94a3b8", font: { size: 10 }, callback: v => `${v}%` }, grid: { color: "rgba(51,65,85,0.4)" } } }
          }
        });
        chartProbOutcome.$probMeta = probMeta;
      }
    }

    const labels = markets.slice(0, 8).map(m => `${m.away}@${m.home}`);
    const modelProbs = markets.slice(0, 8).map(m => Number((m.mlRecProb * 100).toFixed(1)));
    const mktProbs = markets.slice(0, 8).map(m => Number((m.mlNoVig * 100).toFixed(1)));

    if (chartModelVsMarket) {
      chartModelVsMarket.data.labels = labels;
      chartModelVsMarket.data.datasets[0].data = modelProbs;
      chartModelVsMarket.data.datasets[1].data = mktProbs;
      applyChartTheme(chartModelVsMarket);
      chartModelVsMarket.update("none");
    } else {
    const ctx1 = document.getElementById("chartModelVsMarket")?.getContext?.("2d");
    if (ctx1)
    chartModelVsMarket = new Chart(ctx1, {
      type: "bar",
      data: {
        labels,
        datasets: [
          { label: "Model Prob %", data: modelProbs, backgroundColor: "rgba(56, 189, 248, 0.8)", borderRadius: 4 },
          { label: "No-Vig Market %", data: mktProbs, backgroundColor: "rgba(100, 116, 139, 0.55)", borderRadius: 4 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { labels: { color: getChartThemeColors().legend, font: { size: 11 } } } },
        scales: { x: { ticks: { color: getChartThemeColors().ticks, font: { size: 10 } }, grid: { display: false } }, y: { min: 0, max: 100, ticks: { color: getChartThemeColors().ticks, font: { size: 10 } }, grid: { color: getChartThemeColors().grid } } }
      }
    });
    }

    const sportKeys = Object.keys(SPORT_CONFIG);
    const avgAgreement = sportKeys.map(sk => { const sub = markets.filter(m => m.sport === sk); return sub.length ? Number((sub.reduce((a, b) => a + b.sim.modelPct, 0) / sub.length).toFixed(1)) : 0; });
    const sportLabels = sportKeys.map(k => SPORT_CONFIG[k].label);
    if (chartSportEdges) {
      chartSportEdges.data.labels = sportLabels;
      chartSportEdges.data.datasets[0].data = avgAgreement;
      applyChartTheme(chartSportEdges);
      chartSportEdges.update("none");
    } else {
    const ctx2 = document.getElementById("chartSportEdges")?.getContext?.("2d");
    if (ctx2)
    chartSportEdges = new Chart(ctx2, {
      type: "bar",
      data: { labels: sportLabels, datasets: [{ label: "Avg Model % Agreement", data: avgAgreement, backgroundColor: "rgba(129, 140, 248, 0.8)", borderRadius: 6 }] },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { labels: { color: getChartThemeColors().legend, font: { size: 11 } } } },
        scales: { x: { ticks: { color: getChartThemeColors().ticks, font: { size: 11 } }, grid: { display: false } }, y: { min: 0, max: 100, ticks: { color: getChartThemeColors().ticks, font: { size: 10 } }, grid: { color: getChartThemeColors().grid } } }
      }
    });
    }

    }
    if (typeof Chart !== "function") return;
    if (state.activeTab === "lab") {
    const bins = (ratingStore.calibration.probCal.bins || []).filter(b => b.count > 0);
    const ctx3 = document.getElementById("chartCalibration")?.getContext?.("2d");
    if (ctx3) {
      const tc = getChartThemeColors();
      if (chartCalibration) chartCalibration.destroy();
      chartCalibration = new Chart(ctx3, {
        type: "line",
        data: {
          labels: bins.map(b => b.rangeLabel),
          datasets: [
            { label: "Calibrated Pred %", data: bins.map(b => Number((b.avgCal * 100).toFixed(1))), borderColor: "#2563eb", backgroundColor: "rgba(37,99,235,0.18)", tension: 0.25 },
            { label: "Empirical Win %", data: bins.map(b => Number((b.actualWinRate * 100).toFixed(1))), borderColor: "#16a34a", backgroundColor: "rgba(22,163,74,0.18)", tension: 0.25 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { labels: { color: tc.legend, font: { size: 11 } } } },
          scales: { x: { ticks: { color: tc.ticks, font: { size: 10 } }, grid: { color: tc.grid } }, y: { min: 0, max: 100, ticks: { color: tc.ticks, font: { size: 10 } }, grid: { color: tc.grid } } }
        }
      });
    }
    }
    } catch (_) {}
  }



  function renderBetLedger() {
    const state = getState();
    const ledger = Array.isArray(state.betLedger) ? state.betLedger : [];
    const totalEl = document.getElementById("ledgerTotalCount");
    const recEl = document.getElementById("ledgerRecord");
    const roiEl = document.getElementById("ledgerRealizedRoi");
    const evEl = document.getElementById("ledgerExpectedEv");
    const clvEl = document.getElementById("ledgerAvgClv");
    const netEl = document.getElementById("ledgerNetUnits");
    const tbody = document.getElementById("ledgerTableBody");
    if (!tbody) return;

    const isNum = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
    let wins = 0, losses = 0, pushes = 0, settledStake = 0, netUnits = 0, evSum = 0, evCnt = 0, clvSum = 0, clvCnt = 0;
    const eqLabels = ["Start"], eqUnits = [0];
    for (let i = 0; i < ledger.length; i++) {
      const b = ledger[i];
      const st = String(b.status || "OPEN").toUpperCase();
      const stake = isNum(b.stakeUnits) ? Number(b.stakeUnits) : 1;
      if (isNum(b.evPct)) { evSum += Number(b.evPct); evCnt++; }
      if (isNum(b.clvPct)) { clvSum += Number(b.clvPct); clvCnt++; }
      if (st === "WIN" || st === "LOSS" || st === "PUSH") {
        if (st === "WIN") wins++;
        else if (st === "LOSS") losses++;
        else pushes++;
        settledStake += stake;
        netUnits += Number.isFinite(Number(b.pnlUnits)) ? Number(b.pnlUnits) : 0;
        eqLabels.push(`#${eqLabels.length}`);
        eqUnits.push(Number(netUnits.toFixed(2)));
      }
    }
    const roi = settledStake > 0 ? (netUnits / settledStake) * 100 : null;
    if (totalEl) totalEl.textContent = String(ledger.length);
    if (recEl) recEl.textContent = `${wins}-${losses}-${pushes}`;
    if (roiEl) roiEl.textContent = roi !== null ? `${roi >= 0 ? "+" : ""}${roi.toFixed(1)}%` : "—";
    if (evEl) evEl.textContent = evCnt ? `${(evSum / evCnt) >= 0 ? "+" : ""}${(evSum / evCnt).toFixed(1)}%` : "—";
    if (clvEl) clvEl.textContent = clvCnt ? `${(clvSum / clvCnt) >= 0 ? "+" : ""}${(clvSum / clvCnt).toFixed(2)}%` : "—";
    if (netEl) netEl.textContent = `${netUnits >= 0 ? "+" : ""}${netUnits.toFixed(2)}u`;

    if (!ledger.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="px-4 py-8 text-center text-slate-500">No picks logged yet. Click + Log on any Market or Player Prop row.</td></tr>';
    } else {
      tbody.innerHTML = ledger.slice().reverse().map(b => {
        const st = String(b.status || "OPEN").toUpperCase();
        const stCls = st === "WIN" ? "bg-emerald-500/20 text-emerald-300" : st === "LOSS" ? "bg-rose-500/20 text-rose-300" : st === "PUSH" ? "bg-slate-700 text-slate-200" : "bg-sky-500/20 text-sky-300";
        const pnl = isNum(b.pnlUnits) ? `${Number(b.pnlUnits) >= 0 ? "+" : ""}${Number(b.pnlUnits).toFixed(2)}u` : "—";
        const clvStr = isNum(b.clvPct) ? `${Number(b.clvPct) >= 0 ? "+" : ""}${Number(b.clvPct).toFixed(2)}%` : "—";
        const dt = b.createdAt ? new Date(b.createdAt).toLocaleDateString() : "—";
        return `
          <tr>
            <td class="px-3 py-2 text-slate-400">${escapeHtml(dt)}</td>
            <td class="px-3 py-2"><div class="font-semibold text-white">${escapeHtml(b.selection || "")}</div><div class="text-[10px] text-slate-400">${escapeHtml(b.league || "")} · ${escapeHtml(b.matchup || "")}</div></td>
            <td class="px-3 py-2">${escapeHtml(b.sportsbook || "ESPN BET")} <span class="text-sky-300">${fmtOdds(b.odds)}</span></td>
            <td class="px-3 py-2 text-right">${isNum(b.modelProb) ? (Number(b.modelProb) * 100).toFixed(1) + "%" : "—"} <span class="text-slate-400">(${isNum(b.evPct) ? (Number(b.evPct) >= 0 ? "+" : "") + Number(b.evPct).toFixed(1) + "%" : "—"})</span></td>
            <td class="px-3 py-2 text-right font-semibold text-amber-300">${(Number.isFinite(Number(b.stakeUnits)) ? Number(b.stakeUnits) : 1).toFixed(2)}u</td>
            <td class="px-3 py-2 text-right">${clvStr}</td>
            <td class="px-3 py-2 text-center"><span class="rounded px-2 py-0.5 text-[10px] font-bold ${stCls}">${escapeHtml(st)}</span></td>
            <td class="px-3 py-2 text-right font-semibold">${pnl}</td>
            <td class="px-3 py-2 text-right"><button type="button" data-del-ledger-id="${escapeHtml(b.id)}" class="btn-del-ledger rounded border border-rose-500/40 px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/20">Del</button></td>
          </tr>`;
      }).join("");
    }

    try {
      if (typeof Chart === "function") {
        const cv = document.getElementById("chartLedgerEquity")?.getContext?.("2d");
        if (cv) {
          const tc = getChartThemeColors();
          if (chartLedgerEquity) {
            chartLedgerEquity.data.labels = eqLabels;
            chartLedgerEquity.data.datasets[0].data = eqUnits;
            applyChartTheme(chartLedgerEquity);
            chartLedgerEquity.update("none");
          } else {
            chartLedgerEquity = new Chart(cv, {
              type: "line",
              data: {
                labels: eqLabels,
                datasets: [{ label: "Cumulative Paper PnL (u)", data: eqUnits, borderColor: "#16a34a", backgroundColor: "rgba(22,163,74,0.18)", fill: true, tension: 0.25, pointRadius: 2 }]
              },
              options: {
                responsive: true, maintainAspectRatio: false,
                plugins: { legend: { labels: { color: tc.legend, font: { size: 11 } } } },
                scales: { x: { ticks: { color: tc.ticks, font: { size: 10 } }, grid: { display: false } }, y: { ticks: { color: tc.ticks, font: { size: 10 } }, grid: { color: tc.grid } } }
              }
            });
          }
        }
      }
    } catch (_) {}
  }

  return Object.freeze({
    configure,
    isGameLive,
    isGamePlayingSoon,
    renderMarketsTable,
    renderPropMarketPills,
    renderPropsTable,
    renderBetLedger,
    renderLiveScoresTab,
    renderCalendarTab,
    renderRecapAndStandingsTab,
    renderGolfTab,
    renderFuturesTab,
    renderBetBetterPage,
    renderDataSourcesTab,
    renderBacktestPanel,
    renderLab,
    renderCharts
  });
});
