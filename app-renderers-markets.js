/* ═══════════════════════════════════════════════════════════════════════
 * app-renderers-markets.js — Markets & Player Props Renderers (UMD)
 * Domain renderer split from app-renderers.js. Host access and shared helpers
 * come from renderer-core.js; app-renderers.js composes the public API.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./renderer-core.js"), require("./market-display.js"));
  } else {
    root.AppRenderersMarkets = factory(root.RendererCore, root.MarketDisplay);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(core, marketDisplay) {
  "use strict";
  const { getState, getQE, escapeHtml, hasNum, numOrNull, pctText, mlProbView, spreadView, setText, fmtOdds, fmtSpread, getAllEspnLeagues, getSportConfig, infoBtnGame, infoBtnProp, formatPlayRecBadge, getPortfolioRiskSummary, formatPortfolioRiskSummary } = core;
  const getMarketDisplay = () => marketDisplay || (typeof window !== "undefined" && window.MarketDisplay) || (typeof globalThis !== "undefined" && globalThis.MarketDisplay) || null;
  let _marketsRenderToken = 0;
  const getSharpApi = () => (typeof window !== "undefined" && window.SharpFeed) || (typeof globalThis !== "undefined" && globalThis.SharpFeed) || null;
  const sharpLabel = (ev) => {
    const lg = String(ev?.league || "").trim();
    const sp = String(ev?.sport || "").toLowerCase();
    if (/premier league/i.test(lg)) return "EPL";
    if (/la liga/i.test(lg)) return "LA LIGA";
    if (/^ncaa$/i.test(lg)) return sp === "football" ? "NCAAF" : (sp === "basketball" ? "NCAAB" : lg.toUpperCase());
    return lg ? lg.toUpperCase() : "—";
  };
  const pinnacleMl = (ev) => {
    const l = ev && ev.latest && typeof ev.latest === "object" ? ev.latest : ev;
    if (!l) return null;
    const awayMl = numOrNull(l.awayMl), homeMl = numOrNull(l.homeMl), drawMl = numOrNull(l.drawMl);
    if (awayMl === null && homeMl === null && drawMl === null) return null;
    return { awayMl, homeMl, drawMl, spread: l.spread ?? l.homeSpread ?? null, spreadOdds: l.spreadOdds ?? l.homeSpreadOdds ?? null, awaySpreadOdds: l.awaySpreadOdds ?? null, total: l.total ?? l.overUnder ?? null, overOdds: l.overOdds ?? null, underOdds: l.underOdds ?? null };
  };
  const renderPinnacleMoneylinePanel = (state, events) => {
    const card = document.getElementById("pinnacleMoneylineCard");
    const body = document.getElementById("pinnacleMoneylineBody");
    const count = document.getElementById("pinnacleMoneylineCount");
    if (!card || !body) return;
    if (state.hidePinnacleOdds === true) {
      card.classList.add("hidden");
      body.innerHTML = "";
      if (count) count.textContent = "0 lines";
      return;
    }
    const filtered = events.filter((ev) => {
      if (state.sportCat && state.sportCat !== "all" && String(ev.sport || "").toLowerCase() !== String(state.sportCat).toLowerCase()) return false;
      if (state.leagueFilter && state.leagueFilter !== "ALL" && sharpLabel(ev) !== String(state.leagueFilter).toUpperCase()) return false;
      return pinnacleMl(ev) !== null;
    }).sort((a, b) => {
      const an = Number(a.startMs) || Number.MAX_SAFE_INTEGER, bn = Number(b.startMs) || Number.MAX_SAFE_INTEGER;
      return an - bn;
    }).slice(0, 30);
    card.classList.toggle("hidden", !filtered.length);
    if (count) count.textContent = `${filtered.length} lines`;
    if (!filtered.length) { body.innerHTML = ""; return; }
    const when = (ms) => {
      const n = Number(ms);
      if (!Number.isFinite(n) || n <= 0) return "Date TBD";
      try { return new Date(n).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }); } catch (_) { return ""; }
    };
    body.innerHTML = filtered.map((ev) => {
      const ml = pinnacleMl(ev);
      const pick = (side) => side !== null && side !== undefined ? `<strong class="text-sky-300">${fmtOdds(side)}</strong>` : "—";
      const spreadTxt = ml.spread !== null && ml.spread !== undefined
        ? `<span class="text-slate-300">${escapeHtml(ev.away || "Away")} ${fmtSpread(-ml.spread)}${ml.awaySpreadOdds !== null ? ` <strong class="text-sky-300">${fmtOdds(ml.awaySpreadOdds)}</strong>` : ""} · ${escapeHtml(ev.home || "Home")} ${fmtSpread(ml.spread)}${ml.spreadOdds !== null ? ` <strong class="text-sky-300">${fmtOdds(ml.spreadOdds)}</strong>` : ""}</span>`
        : "";
      const totalTxt = ml.total !== null && ml.total !== undefined
        ? `<span class="text-slate-300">Total ${escapeHtml(String(ml.total))} · O ${ml.overOdds !== null ? `<strong class="text-sky-300">${fmtOdds(ml.overOdds)}</strong>` : "—"} · U ${ml.underOdds !== null ? `<strong class="text-sky-300">${fmtOdds(ml.underOdds)}</strong>` : "—"}</span>`
        : "";
      return `<div class="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-3 py-2.5 sm:px-4" data-pinnacle-event="${escapeHtml(ev.eventKey)}">
        <div class="flex min-w-0 flex-wrap items-center gap-1.5">
          <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${escapeHtml(sharpLabel(ev))}</span>
          <span class="truncate font-semibold text-white">${escapeHtml(ev.away || "")} @ ${escapeHtml(ev.home || "")}</span>
          <span class="text-[10px] text-slate-400 tabular-nums">${escapeHtml(when(ev.startMs))}</span>
        </div>
        <div class="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] tabular-nums">
          <span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 ring-1 ring-amber-500/30">Pinnacle Odds</span>
          <span class="text-slate-300">${escapeHtml(ev.away || "Away")} ML ${pick(ml.awayMl)}</span>
          <span class="text-slate-300">${escapeHtml(ev.home || "Home")} ML ${pick(ml.homeMl)}</span>
          ${ml.drawMl !== null ? `<span class="text-slate-300">Draw ${pick(ml.drawMl)}</span>` : ""}
          ${spreadTxt ? `<span class="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">Spread</span>${spreadTxt}` : ""}
          ${totalTxt}
        </div>
      </div>`;
    }).join("");
  };

  function buildBookSummaryHtml(m) {
    const md = getMarketDisplay();
    if (!md || typeof md.summarizeGameBooks !== "function" || !m) return "";
    let summary = null;
    try { summary = md.summarizeGameBooks(m, m); } catch (_) { return ""; }
    if (!summary || !summary.ok || !(summary.validBookCount > 0)) return "";
    const chips = [];
    const mlChip = (label, entry) => {
      if (!entry || entry.odds === null || entry.odds === undefined) return;
      const fairTxt = entry.fairOdds !== null && entry.fairOdds !== undefined
        ? ` · fair ${escapeHtml(fmtOdds(entry.fairOdds))}${entry.fairProb !== null && entry.fairProb !== undefined ? ` (${(Number(entry.fairProb) * 100).toFixed(1)}%)` : ""}`
        : "";
      chips.push(`<span class="rounded bg-slate-800/80 px-1.5 py-0.5 text-slate-300 ring-1 ring-slate-700" title="Best executable price and fair no-vig odds across ${summary.bookCount} book${summary.bookCount === 1 ? "" : "s"}">Best ${escapeHtml(label)} ML <strong class="text-sky-300">${escapeHtml(fmtOdds(entry.odds))}</strong> · ${escapeHtml(entry.book || "Book")}${fairTxt}</span>`);
    };
    mlChip(m.home || "Home", summary.bestMoneyline && summary.bestMoneyline.home);
    mlChip(m.away || "Away", summary.bestMoneyline && summary.bestMoneyline.away);
    if (m.sport === "soccer" || (summary.bestMoneyline && summary.bestMoneyline.draw)) mlChip("Draw", summary.bestMoneyline && summary.bestMoneyline.draw);
    const sr = summary.ranges && summary.ranges.spread;
    if (sr && sr.range > 0) chips.push(`<span class="rounded bg-slate-800/70 px-1.5 py-0.5 text-slate-400">Spread range ${escapeHtml(fmtSpread(sr.min))} to ${escapeHtml(fmtSpread(sr.max))}</span>`);
    const tr = summary.ranges && summary.ranges.total;
    if (tr && tr.range > 0) chips.push(`<span class="rounded bg-slate-800/70 px-1.5 py-0.5 text-slate-400">Total range ${escapeHtml(String(tr.min))} to ${escapeHtml(String(tr.max))}</span>`);
    if (summary.priceSpread && summary.priceSpread.moneylineImpliedRangePct > 0) chips.push(`<span class="rounded bg-slate-800/70 px-1.5 py-0.5 text-slate-400" title="Range of implied moneyline probability across books">ML price range ${escapeHtml(summary.priceSpread.moneylineImpliedRangePct.toFixed(2))}%</span>`);
    const existingDispersion = Number(m.consensusMeta && m.consensusMeta.dispersionBps);
    const dispersionTxt = summary.dispersionBps > 0 && !(existingDispersion > 0) ? ` · dispersion ${summary.dispersionBps} bps` : "";
    chips.push(`<span class="rounded bg-slate-800/70 px-1.5 py-0.5 text-slate-400">${summary.bookCount} book${summary.bookCount === 1 ? "" : "s"}${dispersionTxt} · ${escapeHtml(summary.consensusLabel || "Book quotes")}</span>`);
    return chips.join("");
  }

  function buildPropBookSummaryHtml(p, allProps) {
    const md = getMarketDisplay();
    if (!md || typeof md.summarizePropBooks !== "function" || !p) return "";
    let summary = null;
    try { summary = md.summarizePropBooks(p, allProps); } catch (_) { return ""; }
    if (!summary || !summary.ok || !(summary.bookCount > 0)) return "";
    const chips = [];
    if (summary.best) {
      const bestLineTxt = summary.best.lineDisplay !== null && summary.best.lineDisplay !== undefined && String(summary.best.lineDisplay).trim() !== "" && !/^-?\d+(?:\.\d+)?$/.test(String(summary.best.lineDisplay).trim()) ? summary.best.lineDisplay : summary.best.line;
      const lineTxt = bestLineTxt !== null && bestLineTxt !== undefined ? ` ${escapeHtml(String(bestLineTxt))}` : "";
      const oddsTxt = summary.best.odds !== null && summary.best.odds !== undefined ? ` (${escapeHtml(fmtOdds(summary.best.odds))})` : "";
      chips.push(`<span class="rounded bg-emerald-500/10 px-1.5 py-0.5 text-emerald-300 ring-1 ring-emerald-500/20">Best ${escapeHtml(summary.best.side)}${lineTxt}${oddsTxt} · ${escapeHtml(summary.best.book)}</span>`);
    }
    if (summary.fairOverOdds !== null && summary.fairOverOdds !== undefined) {
      chips.push(`<span class="rounded bg-slate-800/70 px-1.5 py-0.5 text-slate-400">Fair O/U ${escapeHtml(fmtOdds(summary.fairOverOdds))} / ${escapeHtml(fmtOdds(summary.fairUnderOdds))}</span>`);
    }
    const lr = summary.ranges && summary.ranges.line;
    if (lr && lr.range > 0) chips.push(`<span class="rounded bg-slate-800/70 px-1.5 py-0.5 text-slate-400">Line range ${escapeHtml(String(lr.min))} to ${escapeHtml(String(lr.max))}</span>`);
    const sources = Array.isArray(summary.sources) ? summary.sources : [];
    chips.push(`<span class="rounded bg-slate-800/70 px-1.5 py-0.5 text-slate-400">${summary.bookCount} book${summary.bookCount === 1 ? "" : "s"}${sources.length ? ` · ${escapeHtml(sources.join(", "))}` : ""}</span>`);
    return chips.join("");
  }

  function renderPortfolioRiskStrip() {
    const text = formatPortfolioRiskSummary(getPortfolioRiskSummary());
    setText("portfolioOpenExposure", text.openText);
    setText("portfolioResidualCap", text.residualText);
    setText("portfolioBacktestDsr", text.dsrText);
    setText("portfolioSlippage", text.slippageText);
  }

  function renderMarketsTable(rows) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    const seenMarketIds = new Set();
    rows = (Array.isArray(rows) ? rows : []).filter(m => {
      if (!m) return false;
      const away = String(m.away || m.awayFull || "").trim().toUpperCase();
      const home = String(m.home || m.homeFull || "").trim().toUpperCase();
      const key = (away === "TBD" && home === "TBD")
        ? `tbd|${m.sport || ""}|${m.league || ""}|${m.startTimestamp || m.gameDateTime || ""}`
        : String(m.id || "");
      if (key) { if (seenMarketIds.has(key)) return false; seenMarketIds.add(key); }
      return true;
    });
    const renderToken = ++_marketsRenderToken;
    const stripPinnacleMeta = (meta) => {
      if (!meta || typeof meta !== "object") return meta;
      const out = { ...meta };
      for (const [oddsKey, bookKey] of [["bestExecutableHomeMl", "bestHomeBook"], ["bestExecutableAwayMl", "bestAwayBook"], ["bestExecutableDrawMl", "bestDrawBook"]]) {
        if (/pinnacle/i.test(String(out[bookKey] || ""))) { out[oddsKey] = null; out[bookKey] = null; }
      }
      for (const key of ["bestHomeBook", "bestAwayBook", "bestDrawBook", "label", "shortLabel", "bookName"]) {
        if (/pinnacle/i.test(String(out[key] || ""))) out[key] = key === "shortLabel" ? "Consensus" : "Consensus";
      }
      return out;
    };
    const sharpApi = getSharpApi();
    const sharpNow = Date.now();
    const sharpEvents = (state.sharpFeed && Array.isArray(state.sharpFeed.events)) ? state.sharpFeed.events.map((ev) => sharpApi && sharpApi.normalizeSharpEvent ? sharpApi.normalizeSharpEvent(ev) : ev).filter((ev) => {
      if (!ev) return false;
      // Hide stale past events from the Pinnacle panel and row badges.
      const startMs = Number(ev.startMs);
      if (Number.isFinite(startMs) && startMs > 0 && startMs < sharpNow - 3 * 3600 * 1000) return false;
      const latest = ev.latest && typeof ev.latest === "object" ? ev.latest : ev;
      const quoteTs = Number(latest.sourceQuoteAt ?? ev.sourceQuoteAt ?? 0);
      if (quoteTs > 0 && sharpNow - quoteTs > 24 * 3600 * 1000) return false;
      // Old cached feed rows may have no start time. Drop them when the capture is stale too.
      const capturedTs = Number(latest.capturedAt ?? ev.capturedAt ?? 0);
      if (!(Number.isFinite(startMs) && startMs > 0) && !(quoteTs > 0) && capturedTs > 0 && sharpNow - capturedTs > 24 * 3600 * 1000) return false;
      return true;
    }) : [];
    const hidePinnacle = state.hidePinnacleOdds === true;
    const pinByRowId = new Map(rows.map((m) => {
      if (hidePinnacle || !sharpApi || typeof sharpApi.matchSharpEventToGame !== "function") return [m.id, null];
      return [m.id, sharpEvents.find((ev) => sharpApi.matchSharpEventToGame(ev, m)) || null];
    }));
    renderPinnacleMoneylinePanel(state, sharpEvents);
    renderPortfolioRiskStrip();
    document.getElementById("marketCountBadge").textContent = `${rows.length} games`;
    if (typeof document.querySelectorAll === "function") {
      document.querySelectorAll("#minEdgePills [data-min-edge]").forEach(pill => {
        const active = Number(pill.dataset && pill.dataset.minEdge) === Number(state.settings && state.settings.minEdge);
        if (pill.classList) pill.classList.toggle("active", active);
      });
    }
    const edgeBanner = document.getElementById("strongEdgeBanner");
    if (edgeBanner) {
      const strongEdgeCount = rows.filter(m => Number(m.bestEdgePct) >= 2).length;
      const showBanner = rows.length > 0 && strongEdgeCount === 0 && Number(state.settings && state.settings.minEdge) < 2;
      edgeBanner.textContent = showBanner ? "0 games ≥ 2% edge — showing all matchups." : "";
      if (edgeBanner.classList) edgeBanner.classList.toggle("hidden", !showBanner);
    }
    const tbody = document.getElementById("marketsTableBody");
    const mlTopEl = document.getElementById("topProbableMoneylinesBody");
    const spTopEl = document.getElementById("topProbableSpreadsBody");
    if (!rows.length) {
      const activeChips = (() => { try { return window.AppUiUx && typeof window.AppUiUx.activeFilters === "function" ? window.AppUiUx.activeFilters() : []; } catch (_) { return []; } })();
      const chipText = activeChips.length ? ` Active: ${activeChips.map(c => escapeHtml(c.label)).join(", ")}.` : "";
      const emptyMsg = state.marketsEvaluating ? "Updating matchup models..." : `No matchups match the current sport or edge filter.${chipText}`;
      const clearBtn = state.marketsEvaluating ? "" : ` <button id="btnClearMarketFilters" type="button" class="ml-2 rounded-full bg-sky-500/20 px-3 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/30">Clear Filters</button>`;
      tbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">${emptyMsg}${clearBtn}</td></tr>`;
      if (mlTopEl) mlTopEl.innerHTML = `<div class="text-slate-400 py-3 text-center">No active matchups available.</div>`;
      if (spTopEl) spTopEl.innerHTML = `<div class="text-slate-400 py-3 text-center">No active spread lines available.</div>`;
      return;
    }
    if (mlTopEl) {
      const topMls = rows.map(m => {
        const ml = mlProbView(m);
        if (ml.home === null && ml.away === null) return null;
        const homeFav = ml.home !== null && (ml.away === null || ml.home >= ml.away);
        const prob = homeFav ? (ml.home ?? ml.away) : (ml.away ?? ml.home);
        if (!hasNum(prob)) return null;
        return {
          id: m.id, league: m.league, matchup: `${m.away} @ ${m.home}`,
          team: homeFav ? (m.homeFull || m.home) : (m.awayFull || m.away),
          shortTeam: homeFav ? m.home : m.away,
          prob,
          marketProb: homeFav ? ml.mktHome : ml.mktAway,
          odds: homeFav ? m.effHomeMl : m.effAwayMl,
          pinOdds: (() => { const ml = pinnacleMl(pinByRowId.get(m.id)); return ml ? (homeFav ? ml.homeMl : ml.awayMl) : null; })(),
          drawProb: (m.sport === "soccer" && Number.isFinite(m.mlDrawProb)) ? m.mlDrawProb : null
        };
      }).filter(Boolean).sort((a, b) => b.prob - a.prob).slice(0, 6);
      mlTopEl.innerHTML = topMls.length ? topMls.map((x, idx) => `
        <div data-game-id="${escapeHtml(x.id)}" class="market-row flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 cursor-pointer hover:border-sky-500/40 transition tabular-nums">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <span class="text-[11px] font-bold text-slate-500">#${idx + 1}</span>
            <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${escapeHtml(x.league)}</span>
            <div class="min-w-0">
              <div class="truncate font-semibold text-white">${escapeHtml(x.team)} ${x.odds ? `<span class="text-sky-300">(${fmtOdds(x.odds)})</span>` : ""}</div>
              <div class="text-[10px] text-slate-400">${escapeHtml(x.matchup)}${Number.isFinite(x.drawProb) ? ` · Draw ${(x.drawProb * 100).toFixed(1)}%` : ""} · Model ${pctText(x.prob)} · Mkt ${pctText(x.marketProb)}${x.pinOdds !== null && x.pinOdds !== undefined ? ` · <span class="font-semibold text-amber-300">Pinnacle Odds ${fmtOdds(x.pinOdds)}</span>` : ""}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0"><span class="rounded-md bg-sky-500/20 px-2 py-0.5 font-bold text-sky-200 ring-1 ring-sky-400/30">${pctText(x.prob)}</span>${infoBtnGame(x.id)}</div>
        </div>
      `).join("") : `<div class="text-slate-400 py-3 text-center">No active matchups available.</div>`;
    }
    if (spTopEl) {
      const topSpreads = rows.map(m => {
        const sp = spreadView(m);
        if (sp.line === null) return null;
        const homeRank = sp.finalHome ?? sp.modelHome ?? sp.marketHome;
        const awayRank = sp.finalAway ?? sp.modelAway ?? sp.marketAway;
        if (!hasNum(homeRank) || !hasNum(awayRank)) return null;
        const homeFav = Number(homeRank) >= Number(awayRank);
        const line = homeFav ? sp.line : -sp.line;
        return {
          id: m.id, league: m.league, matchup: `${m.away} @ ${m.home}`,
          team: homeFav ? m.home : m.away,
          line,
          prob: Math.max(Number(homeRank), Number(awayRank)),
          modelProb: homeFav ? sp.modelHome : sp.modelAway,
          marketProb: homeFav ? sp.marketHome : sp.marketAway,
          pinSpread: (() => { const ml = pinnacleMl(pinByRowId.get(m.id)); if (!ml || ml.spread === null || ml.spread === undefined) return null; return { team: homeFav ? m.home : m.away, line: homeFav ? ml.spread : -ml.spread, odds: homeFav ? ml.spreadOdds : ml.awaySpreadOdds }; })()
        };
      }).filter(Boolean).sort((a, b) => b.prob - a.prob).slice(0, 6);
      spTopEl.innerHTML = topSpreads.length ? topSpreads.map((x, idx) => `
        <div data-game-id="${escapeHtml(x.id)}" class="market-row flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 cursor-pointer hover:border-indigo-500/40 transition tabular-nums">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <span class="text-[11px] font-bold text-slate-500">#${idx + 1}</span>
            <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-indigo-300">${escapeHtml(x.league)}</span>
            <div class="min-w-0">
              <div class="truncate font-semibold text-white">${escapeHtml(x.team)} <span class="text-indigo-300">${fmtSpread(x.line)}</span></div>
              <div class="text-[10px] text-slate-400">${escapeHtml(x.matchup)}</div>
              <div class="text-[10px] text-slate-400">Model ${pctText(x.modelProb)} · Mkt ${pctText(x.marketProb)}${x.pinSpread ? ` · <span class="font-semibold text-amber-300">Pinnacle Spread ${escapeHtml(x.pinSpread.team)} ${fmtSpread(x.pinSpread.line)}${x.pinSpread.odds !== null && x.pinSpread.odds !== undefined ? ` (${fmtOdds(x.pinSpread.odds)})` : ""}</span>` : ""}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0"><span class="rounded-md bg-indigo-500/20 px-2 py-0.5 font-bold text-indigo-200 ring-1 ring-indigo-400/30">${pctText(x.prob)}</span>${infoBtnGame(x.id)}</div>
        </div>
      `).join("") : `<div class="text-slate-400 py-3 text-center">No active spread lines available.</div>`;
    }
    const buildRowHtml = (m) => {
      const edgeCls = !hasNum(m.bestEdgePct) ? "text-slate-500" : (m.bestEdgePct >= 2 ? "text-emerald-400" : (m.bestEdgePct >= 0 ? "text-sky-400" : "text-slate-400"));
      const awayBadgeCls = m.awayOuSide === "OVER" ? "text-emerald-400" : "text-rose-400";
      const homeBadgeCls = m.homeOuSide === "OVER" ? "text-emerald-400" : "text-rose-400";
      const consensusBpsRaw = Number.isFinite(Number(m.consensusMeta?.dispersionBps))
        ? Number(m.consensusMeta.dispersionBps)
        : Math.round((Number(m.consensusMeta?.marketDispersionSd) || 0) * 10000);
      const consensusDispersionBps = Math.max(0, Math.round(consensusBpsRaw));
      const bookSource = hidePinnacle && Array.isArray(m.allOdds)
        ? {
          ...m,
          allOdds: m.allOdds.filter(b => !(/pinnacle|sharp\s*feed/i.test(String(b?.providerName || b?.book || "")) || b?.sharp === true || b?.sharpSource === "sportsdata-worker")),
          consensusMeta: stripPinnacleMeta(m.consensusMeta),
          oddsConsensus: stripPinnacleMeta(m.oddsConsensus)
        }
        : m;
      const bookSummaryHtml = buildBookSummaryHtml(bookSource);
      const MD = (typeof MarketDisplay !== "undefined" && MarketDisplay) || (typeof window !== "undefined" && window.MarketDisplay) || (typeof globalThis !== "undefined" && globalThis.MarketDisplay) || null;
      const bookAgg = MD && typeof MD.summarizeGameBooks === "function" ? MD.summarizeGameBooks(bookSource) : null;
      const validBooks = bookAgg && Array.isArray(bookAgg.books) ? bookAgg.books : [];
      const displayBookName = hidePinnacle && /pinnacle/i.test(String(m.bookName || ""))
        ? (validBooks[0]?.name || bookSource.allOdds?.[0]?.providerName || "Book")
        : (m.bookName || validBooks[0]?.name || "ESPN BET");
      const displayBookCount = validBooks.length || (hidePinnacle && Array.isArray(bookSource.allOdds) ? bookSource.allOdds.length : (m.allOdds?.length || 1));
      const cm = m.consensusMeta && typeof m.consensusMeta === "object" ? m.consensusMeta : null;
      const sameBookLabel = displayBookCount <= 1
        ? "Single book quote"
        : (cm && Number(cm.bookCount) > 1
          ? (cm.shortLabel || (cm.synthetic ? "Synthetic consensus (not live Pinnacle)" : "Synthetic consensus"))
          : (bookAgg && bookAgg.consensusLabel ? bookAgg.consensusLabel : "Multi-book consensus (public quotes)"));
      const pin = hidePinnacle ? null : pinnacleMl(pinByRowId.get(m.id));
      const pinSpreadHtml = pin && pin.spread !== null && pin.spread !== undefined ? `<span class="rounded bg-amber-500/10 px-1.5 py-0.5 font-bold text-amber-300">Pinnacle Spread</span><span class="text-slate-300">${escapeHtml(m.away)} <strong class="text-indigo-300">${fmtSpread(-pin.spread)}</strong>${pin.awaySpreadOdds !== null ? ` (${fmtOdds(pin.awaySpreadOdds)})` : ""}</span><span class="text-slate-500">·</span><span class="text-slate-300">${escapeHtml(m.home)} <strong class="text-indigo-300">${fmtSpread(pin.spread)}</strong>${pin.spreadOdds !== null ? ` (${fmtOdds(pin.spreadOdds)})` : ""}</span>` : "";
      const pinTotalHtml = pin && pin.total !== null && pin.total !== undefined ? `<span class="text-slate-300">Total <strong class="text-white">${escapeHtml(String(pin.total))}</strong> · O <strong class="text-sky-300">${pin.overOdds !== null ? fmtOdds(pin.overOdds) : "—"}</strong> · U <strong class="text-sky-300">${pin.underOdds !== null ? fmtOdds(pin.underOdds) : "—"}</strong></span>` : "";
      const pinHtml = pin ? `<div class="mt-1 flex flex-wrap items-center gap-1 text-[10px] tabular-nums" data-pinnacle-ml="1"><span class="rounded bg-amber-500/15 px-1.5 py-0.5 font-bold text-amber-300 ring-1 ring-amber-500/30">Pinnacle Odds</span><span class="text-slate-300">${escapeHtml(m.away)} ML <strong class="text-sky-300">${pin.awayMl !== null ? fmtOdds(pin.awayMl) : "—"}</strong></span><span class="text-slate-500">·</span><span class="text-slate-300">${escapeHtml(m.home)} ML <strong class="text-sky-300">${pin.homeMl !== null ? fmtOdds(pin.homeMl) : "—"}</strong></span>${pin.drawMl !== null ? `<span class="text-slate-500">·</span><span class="text-amber-300">Draw <strong>${fmtOdds(pin.drawMl)}</strong></span>` : ""}</div>${pin ? `<div class="mt-1 flex flex-wrap items-center gap-1 text-[10px] tabular-nums" data-pinnacle-spread="1">${pinSpreadHtml}${pinSpreadHtml && pinTotalHtml ? `<span class="text-slate-500">·</span>` : ""}${pinTotalHtml}</div>` : ""}` : "";
      return `
        <tr data-game-id="${escapeHtml(m.id)}" class="market-row cursor-pointer hover:bg-slate-800/40 transition">
          <td class="px-4 py-3" data-label="Matchup">
            <div class="flex items-center gap-2">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${escapeHtml(m.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(m.awayFull || m.away)} @ ${escapeHtml(m.homeFull || m.home)}</span>${(m.awayFull && m.awayFull !== m.away) ? ` <span class="text-[10px] text-slate-400">(${escapeHtml(m.away)}@${escapeHtml(m.home)})</span>` : ""}${infoBtnGame(m.id)}${m.missingModelData ? ' <span class="rounded bg-rose-500/20 px-1.5 py-0.5 text-[9px] font-bold text-rose-300 ring-1 ring-rose-500/40">MISSING MATCHUP DATA</span>' : ""}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400 tabular-nums">${escapeHtml(m.gameDateTime)} · <span class="text-emerald-400 font-medium">${escapeHtml(displayBookName)}</span> · <span class="text-sky-400 underline decoration-sky-500/40">${displayBookCount} Book${displayBookCount === 1 ? "" : "s"}</span>${m.quoteAgeMin !== null && m.quoteAgeMin !== undefined ? ` · quote ${Number(m.quoteAgeMin) < 1 ? "<1" : Math.round(Number(m.quoteAgeMin))}m old` : ""}${displayBookCount > 0 ? ` · <span title="${escapeHtml(sameBookLabel)}" class="text-[10px] ${displayBookCount > 1 ? "text-slate-400" : "text-amber-300"}">${escapeHtml(sameBookLabel)}</span>` : ""}${displayBookCount > 1 ? ` · <span class="text-[10px] text-slate-500" title="Cross-book standard deviation of de-vigged consensus probability">Dispersion ${consensusDispersionBps} bps</span>` : ""}</div>
            ${bookSummaryHtml ? `<div class="mt-1 flex flex-wrap items-center gap-1 text-[10px] tabular-nums" data-book-summary="1">${bookSummaryHtml}</div>` : ""}
            ${pinHtml}
            ${m.weakEv || m.steamDetected || m.softLineTag || (hasNum(m.bestEv) && Number(m.bestEv) >= 10) ? `<div class="mt-0.5 flex flex-wrap gap-1">${m.weakEv ? `<span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-300 ring-1 ring-amber-500/30" title="Weak line: single book or stale quote. Treat EV as provisional.">${escapeHtml(m.evQualityLabel || "WEAK LINE")}</span>` : ""}${m.steamDetected ? `<span class="rounded bg-rose-500/15 px-1.5 py-0.5 text-[9px] font-bold text-rose-300 ring-1 ring-rose-500/30" title="Rapid synthetic-consensus move detected in the last 30 minutes">STEAM ${escapeHtml(String(m.steamDirection || "").replace("_STEAM", ""))}</span>` : ""}${m.softLineTag ? `<span data-soft-line-tag="1" class="rounded bg-sky-500/15 px-1.5 py-0.5 text-[9px] font-bold text-sky-300 ring-1 ring-sky-500/30" title="Read-only: retail book lags a confirmed Pinnacle move by more than vig + 0.50% slippage. Pregame only.">MARKET DISCREPANCY / SOFT LINE · ${escapeHtml(m.softLineTag.book || "retail")} ${escapeHtml(m.softLineTag.side || "")} lag ${escapeHtml(String(m.softLineTag.lagPct))}pp &gt; ${escapeHtml(String(m.softLineTag.thresholdPct))}pp</span>` : ""}${hasNum(m.bestEv) && Number(m.bestEv) >= 10 ? `<span data-ev-outlier="1" class="rounded bg-fuchsia-500/15 px-1.5 py-0.5 text-[9px] font-bold text-fuchsia-300 ring-1 ring-fuchsia-500/30" title="Outlier EV ≥10%: small sample winner's curse risk. Verify the line and injury status before betting.">OUTLIER EV (≥10%) — verify line/injury</span>` : ""}</div>` : ""}
          </td>
          <td class="px-3 py-3 tabular-nums" data-label="Win & Draw">
            ${(() => {
              const ml = mlProbView(m);
              if (/\bTBD\b/i.test(String(m.away || "")) || /\bTBD\b/i.test(String(m.home || ""))) {
                return `<span class="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-0.5 font-semibold text-slate-400">Matchup TBD</span>`;
              }
              if (ml.home === null && ml.away === null) {
                return `<span class="inline-flex items-center gap-1 rounded-md bg-slate-800 px-2 py-0.5 font-semibold text-slate-400">Model —</span>
                <div class="mt-0.5 text-[10px] text-slate-400">${escapeHtml(m.away)} Model — · Mkt ${pctText(ml.mktAway)} · ${escapeHtml(m.home)} Model — · Mkt ${pctText(ml.mktHome)}</div>`;
              }
              const pH = ml.home, pA = ml.away;
              const favHome = pH !== null && (pA === null || pH >= pA);
              const favTeam = favHome ? m.home : m.away;
              const favProb = favHome ? (pH ?? pA) : (pA ?? pH);
              const hasDraw = ml.draw !== null;
              return `
                <span class="inline-flex items-center gap-1 rounded-md bg-sky-500/20 px-2 py-0.5 font-bold text-sky-200 ring-1 ring-sky-400/40">${escapeHtml(favTeam)} ${pctText(favProb)} Most Likely (Model+Market)</span>
                <div class="mt-0.5 text-[10px] text-slate-300">${escapeHtml(m.away)} ${pctText(pA)}${m.effAwayMl ? ` (${fmtOdds(m.effAwayMl)})` : ""} · ${escapeHtml(m.home)} ${pctText(pH)}${m.effHomeMl ? ` (${fmtOdds(m.effHomeMl)})` : ""}</div>
                ${hasDraw ? `<div class="text-[10px] text-amber-300">Draw Prob: ${pctText(ml.draw)}${m.drawMl ? ` (${fmtOdds(m.drawMl)})` : ""}</div>` : ""}
              `;
            })()}
          </td>
          <td class="px-3 py-3 text-right tabular-nums text-[11px]" data-label="ML Model / Mkt">
            ${(() => {
              const ml = mlProbView(m);
              const awayStrong = ml.away !== null && (ml.home === null || ml.away > ml.home);
              const homeStrong = ml.home !== null && (ml.away === null || ml.home >= ml.away);
              return `
                <div class="${awayStrong ? "font-semibold text-white" : "text-slate-300"}">${escapeHtml(m.away)} <span class="text-slate-300">Model ${pctText(ml.away)}</span> <span class="text-slate-500">· Mkt ${pctText(ml.mktAway)}</span></div>
                <div class="${homeStrong ? "font-semibold text-white" : "text-slate-300"}">${escapeHtml(m.home)} <span class="text-slate-300">Model ${pctText(ml.home)}</span> <span class="text-slate-500">· Mkt ${pctText(ml.mktHome)}</span></div>
                ${ml.draw !== null ? `<div class="text-[10px] text-amber-300">Draw <span class="text-slate-300">Model ${pctText(ml.draw)}</span> <span class="text-slate-500">· Mkt ${pctText(ml.mktDraw)}</span></div>` : ""}
              `;
            })()}
          </td>
          <td class="px-3 py-3 tabular-nums text-[11px]" data-label="Spread">
            ${(() => {
              const sp = spreadView(m);
              if (sp.line === null) return '<span class="text-slate-500">—</span>';
              const awayRank = sp.finalAway ?? sp.modelAway ?? sp.marketAway;
              const homeRank = sp.finalHome ?? sp.modelHome ?? sp.marketHome;
              const awayStrong = hasNum(awayRank) && (!hasNum(homeRank) || Number(awayRank) > Number(homeRank));
              const homeStrong = hasNum(homeRank) && (!hasNum(awayRank) || Number(homeRank) >= Number(awayRank));
              return `
                <div class="${awayStrong ? "font-semibold text-indigo-300" : "text-slate-400"}">${escapeHtml(m.away)} ${fmtSpread(-sp.line)} <span class="text-slate-300">Model ${pctText(sp.modelAway)}</span> <span class="text-slate-500">· Mkt ${pctText(sp.marketAway)}</span></div>
                <div class="${homeStrong ? "font-semibold text-indigo-300" : "text-slate-400"}">${escapeHtml(m.home)} ${fmtSpread(sp.line)} <span class="text-slate-300">Model ${pctText(sp.modelHome)}</span> <span class="text-slate-500">· Mkt ${pctText(sp.marketHome)}</span></div>`;
            })()}
          </td>
          <td class="px-3 py-3 tabular-nums" data-label="Most Probable Spread">
            ${(() => {
              const sp = spreadView(m);
              if (sp.line === null) return '<span class="text-xs text-slate-500">No Spread</span>';
              const homeRank = sp.finalHome ?? sp.modelHome ?? sp.marketHome;
              const awayRank = sp.finalAway ?? sp.modelAway ?? sp.marketAway;
              const homeMostProb = hasNum(homeRank) && (!hasNum(awayRank) || Number(homeRank) >= Number(awayRank));
              const mpTeam = homeMostProb ? m.home : m.away;
              const mpLine = homeMostProb ? sp.line : -sp.line;
              const mpProb = homeMostProb ? homeRank : awayRank;
              const mpModel = homeMostProb ? sp.modelHome : sp.modelAway;
              const mpMarket = homeMostProb ? sp.marketHome : sp.marketAway;
              return `
                <span class="inline-flex items-center gap-1 rounded-md bg-indigo-500/15 px-2 py-0.5 font-semibold text-indigo-300">${escapeHtml(mpTeam)} ${fmtSpread(mpLine)}</span>${m.spEvMethod === "asian_quarter" ? ` <span class="rounded bg-indigo-500/15 px-1 py-0.5 text-[9px] font-bold text-indigo-300" title="Asian quarter-line EV split (half win / half loss settlement)">¼ EV</span>` : ""}
                <div class="mt-0.5 text-[11px] font-semibold text-emerald-400">${hasNum(mpProb) ? `${pctText(mpProb)} Most Likely (Model+Market)` : "—"}</div>
                <div class="text-[10px] text-slate-400">Model ${pctText(mpModel)} · Mkt ${pctText(mpMarket)}</div>
              `;
            })()}
          </td>
          <td class="px-3 py-3 tabular-nums" data-label="Totals">
            ${(() => {
              if (!/^(basketball|football|baseball|hockey|soccer)$/.test(m.sport)) return '<span class="text-xs text-slate-500">—</span>';
              const totalVal = m.sim?.mktTotal ?? "—";
              if (m.missingModelData) return `<div class="text-[11px] text-slate-500">No model data</div><div class="text-[10px] text-slate-500">Total O/U ${escapeHtml(String(totalVal))}</div>`;
              if (m.totalIsEstimate) return `<div class="text-[11px] font-semibold text-slate-400">No O/U (${escapeHtml(String(totalVal))}) <span class="ml-1 rounded bg-amber-500/20 px-1 py-0.5 text-[9px] font-semibold text-amber-300 ring-1 ring-amber-500/30" title="Estimated team/game total (no sportsbook O/U line)">EST</span></div>
                <div class="text-[10px] ${awayBadgeCls}">${escapeHtml(m.away)} ${m.awayOuSide ?? "—"} ${m.impliedAwayTot ?? "—"} (${pctText(m.awayOuProb, 0)}) · <span class="${homeBadgeCls}">${escapeHtml(m.home)} ${m.homeOuSide ?? "—"} ${m.impliedHomeTot ?? "—"} (${pctText(m.homeOuProb, 0)})</span></div>`;
              const gameOuTxt = (hasNum(m.gameOuProb) && m.gameOuSide)
                ? `<div class="text-[11px] font-bold ${m.gameOuSide === "OVER" ? "text-emerald-300" : "text-rose-300"}">Game O/U ${escapeHtml(String(totalVal))}: ${escapeHtml(String(m.gameOuSide))} ${pctText(m.gameOuProb)}</div>`
                : `<div class="text-[11px] font-semibold text-slate-400">Game O/U ${escapeHtml(String(totalVal))}: —</div>`;
              return `${gameOuTxt}
                <div class="text-[10px] ${awayBadgeCls}">${escapeHtml(m.away)} ${m.awayOuSide ?? "—"} ${m.impliedAwayTot ?? "—"} (${pctText(m.awayOuProb, 0)}) · <span class="${homeBadgeCls}">${escapeHtml(m.home)} ${m.homeOuSide ?? "—"} ${m.impliedHomeTot ?? "—"} (${pctText(m.homeOuProb, 0)})</span></div>`;
            })()}
          </td>
          <td class="px-3 py-3 text-right font-semibold ${edgeCls} tabular-nums" data-label="Edge / EV">${!hasNum(m.bestEdgePct) || m.bestEdgePct <= -90 ? '<span class="text-slate-500">No Odds</span>' : `${(Math.abs(m.bestEdgePct) < 0.05 ? 0 : m.bestEdgePct) >= 0 ? "+" : ""}${Number(Math.abs(m.bestEdgePct) < 0.05 ? 0 : m.bestEdgePct).toFixed(1)}% <span class="text-[10px] text-slate-400">(${hasNum(m.bestEv) ? `${(Math.abs(m.bestEv) < 0.05 ? 0 : m.bestEv) >= 0 ? "+" : ""}${Number(Math.abs(m.bestEv) < 0.05 ? 0 : m.bestEv).toFixed(1)}% EV` : "—"})</span>${m.weakEv ? ` <span class="ml-1 rounded bg-amber-500/20 px-1 py-0.5 text-[9px] font-bold text-amber-300" title="${escapeHtml(m.evQualityLabel || "")}">WEAK EV</span>` : ""}`}</td>
          <td class="px-4 py-3 text-right font-semibold text-amber-400 tabular-nums" data-label="Kelly %"><div>${(Number.isFinite(Number(m.bestKelly)) ? Number(m.bestKelly) : 0).toFixed(2)}%</div><button type="button" data-log-market-id="${escapeHtml(m.id)}" class="btn-log-market mt-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/30">+ Log</button> <button type="button" data-explain-game-id="${escapeHtml(m.id)}" class="btn-explain-market mt-1 ml-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300 hover:bg-indigo-500/30" title="Why this pick? Factor attribution">Why</button></td>
        </tr>
      `;
    };
    const buildRowsHtml = (start, end) => {
      let html = "";
      for (let i = start; i < end; i++) html += buildRowHtml(rows[i]);
      return html;
    };
    if (rows.length <= 120) {
      tbody.innerHTML = buildRowsHtml(0, rows.length);
    } else {
      const FIRST_CHUNK = 80, CHUNK = 50;
      const firstEnd = Math.min(rows.length, FIRST_CHUNK);
      tbody.innerHTML = buildRowsHtml(0, firstEnd);
      const pump = (start) => {
        if (renderToken !== _marketsRenderToken) return;
        const end = Math.min(rows.length, start + CHUNK);
        if (typeof tbody.insertAdjacentHTML === "function") tbody.insertAdjacentHTML("beforeend", buildRowsHtml(start, end));
        else tbody.innerHTML += buildRowsHtml(start, end);
        if (end < rows.length) setTimeout(() => pump(end), 0);
      };
      if (firstEnd < rows.length) setTimeout(() => pump(firstEnd), 0);
    }
  }

  function renderPropMarketPills(marketCounts, totalCount, summary, paperMode) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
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
    const s = summary && typeof summary === "object" ? summary : null;
    const playableTxt = s ? ` · ${Math.max(0, (Number(s.playableOver) || 0) + (Number(s.playableUnder) || 0)).toLocaleString()} playable` : "";
    const leanCount = s ? Math.max(0, (Number(s.paperOver) || 0) + (Number(s.paperUnder) || 0)) : 0;
    const leanTxt = s && paperMode && leanCount > 0 && !(Number(s.playableOver) || 0) && !(Number(s.playableUnder) || 0) ? ` (${leanCount.toLocaleString()} paper lean${leanCount === 1 ? "" : "s"} only)` : "";
    wrap.innerHTML = `<button type="button" data-market="ALL" class="${pillCls(state.filters.propMarket === "ALL")}">All Markets (${totalCount.toLocaleString()})${playableTxt}${leanTxt}</button>`
      + visible.map(([mkt, cnt]) => `<button type="button" data-market="${escapeHtml(mkt)}" class="${pillCls(state.filters.propMarket === mkt)}">${escapeHtml(mkt)} <span class="opacity-70">(${cnt})</span></button>`).join("");
    const oddsWrap = document.getElementById("propOddsPills");
    if (oddsWrap) {
      const activeOdds = state.filters.propOdds || "ALL";
      const oddsDefs = [["ALL", "All Odds"], ["HIGH_150", "High Odds (+150+)"], ["LONG_300", "Longshots (+300+)"], ["BEST_EV_HIGH", "Best +EV High Odds"]];
      oddsWrap.innerHTML = oddsDefs.map(([key, label]) => `<button type="button" data-odds="${key}" aria-pressed="${activeOdds === key ? "true" : "false"}" class="prop-odds-pill rounded-full px-3 py-1 text-[11px] ${activeOdds === key ? "bg-[#A8C7FA] font-semibold text-[#062E6F]" : "bg-[#282A31] font-medium text-slate-300 hover:bg-slate-700 hover:text-white"} transition">${escapeHtml(label)}</button>`).join("");
    }
    const groupBtn = document.getElementById("btnGroupByMatch");
    if (groupBtn) {
      const on = state.filters.propGroup === "match";
      if (groupBtn.setAttribute) groupBtn.setAttribute("aria-pressed", on ? "true" : "false");
      if (groupBtn.classList) {
        groupBtn.classList.toggle("bg-sky-500/25", on); groupBtn.classList.toggle("border-sky-400", on); groupBtn.classList.toggle("text-sky-100", on); groupBtn.classList.toggle("font-semibold", on);
        groupBtn.classList.toggle("bg-slate-800", !on); groupBtn.classList.toggle("border-slate-700", !on); groupBtn.classList.toggle("text-slate-200", !on);
      }
    }
    const sortSel = document.getElementById("sortProps");
    if (sortSel && state.filters.sortProps) { try { sortSel.value = state.filters.sortProps; } catch (_) {} }
    const tierWrap = document.getElementById("propTierPills");
    if (tierWrap) {
      const tc = s && s.tierCounts ? s.tierCounts : {};
      const activeTier = state.filters.propTier || "ALL";
      const totalPlayable = Math.max(0, Number(s && s.playableOver) || 0) + Math.max(0, Number(s && s.playableUnder) || 0);
      const defs = [
        ["ALL", `All Playable (${totalPlayable.toLocaleString()})`],
        ["DIRECT_2SIDED", `Direct 2-Sided (${Number(tc.DIRECT_2SIDED) || 0})`],
        ["SYNTHETIC_2SIDED", `Synthetic 2-Sided (${Number(tc.SYNTHETIC_2SIDED) || 0})`],
        ["SHARP_ANCHORED", `Sharp-Anchored (${Number(tc.SHARP_ANCHORED) || 0})`],
        ["LADDER_MODEL", `Milestone Ladder (${Number(tc.LADDER_MODEL) || 0})`]
      ];
      tierWrap.innerHTML = defs.map(([key, label]) => `<button type="button" data-tier="${key}" aria-pressed="${activeTier === key ? "true" : "false"}" class="prop-tier-pill rounded-full px-3 py-1 text-[11px] ${activeTier === key ? "bg-[#A8C7FA] font-semibold text-[#062E6F]" : "bg-[#282A31] font-medium text-slate-300 hover:bg-slate-700 hover:text-white"} transition">${escapeHtml(label)}</button>`).join("");
    }
  }


  function renderPropsTable(rows) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    document.getElementById("propsCountBadge").textContent = `${rows.length.toLocaleString()} props`;
    const SU = (typeof StatsUtils !== "undefined" && StatsUtils) || (typeof window !== "undefined" && window.StatsUtils) || (typeof globalThis !== "undefined" && globalThis.StatsUtils) || null;
    const commonV3 = SU && typeof SU.formatCommonV3Status === "function"
      ? SU.formatCommonV3Status(state.providerSync, ratingStore.playerStats)
      : `${Array.from(ratingStore.playerStats.values()).filter(p => p.espnResolved).length} / ${ratingStore.playerStats.size}`;
    document.getElementById("parsedPlayersCount").textContent = commonV3;

    const tbody = document.getElementById("propsTableBody");
    const pageInfo = document.getElementById("propsPageInfo");
    const showingText = document.getElementById("propsShowingText");
    const btnPrev = document.getElementById("btnPropsPrev");
    const btnNext = document.getElementById("btnPropsNext");

    // Keep the filtered row cache in sync even when filters leave zero rows.
    state._lastFilteredProps = rows;
    if (!rows.length) {
      if (pageInfo) pageInfo.textContent = "";
      if (showingText) showingText.textContent = "Showing 0 of 0";
      if (btnPrev) btnPrev.disabled = true;
      if (btnNext) btnNext.disabled = true;
      const hasAnyProps = state.props.length > 0;
      const activeChips = (() => { try { return window.AppUiUx && typeof window.AppUiUx.activeFilters === "function" ? window.AppUiUx.activeFilters() : []; } catch (_) { return []; } })();
      const chipText = activeChips.length ? ` Active: ${activeChips.map(c => escapeHtml(c.label)).join(", ")}.` : "";
      const msg = hasAnyProps
        ? `No player props match the current filters (Book: ${escapeHtml(state.filters.propBook)}, Sport: ${escapeHtml(state.sportCat)}, Market: ${escapeHtml(state.filters.propMarket)}).${chipText}`
        : "No player props loaded yet. Click Refresh ESPN or Import PrizePicks JSON.";
      tbody.innerHTML = `<tr><td colspan="9" class="px-4 py-8 text-center text-slate-400">${msg}${hasAnyProps ? ` <button id="btnResetPropFilters" type="button" class="ml-2 rounded-full bg-sky-500/20 px-3 py-1 text-xs font-semibold text-sky-300 hover:bg-sky-500/30">Reset Prop Filters</button>` : ""}</td></tr>`;
      return;
    }

    const scrollWrap = document.getElementById("propsVirtualScrollWrap");
    const ROW_H = 74;
    const OVERSCAN = 10;
    const groupMode = Boolean(state.filters && state.filters.propGroup === "match");
    const groupKeyOf = (p) => String((p && (p.matchup || p.game)) || "Unknown match");
    const expandedGroups = state._propGroupExpanded instanceof Set ? state._propGroupExpanded : (state._propGroupExpanded = new Set());
    const mobileCards = (() => { try { return typeof window !== "undefined" && Number(window.innerWidth) > 0 && Number(window.innerWidth) <= 767; } catch (_) { return false; } })();
    let startIdx = 0, endIdx = Math.min(rows.length, 60), topSpacerH = 0, bottomSpacerH = 0;
    if (groupMode) {
      startIdx = 0; endIdx = Math.min(rows.length, 800);
      if (btnPrev) btnPrev.disabled = true;
      if (btnNext) btnNext.disabled = true;
    } else if (scrollWrap && scrollWrap.clientHeight > 0 && !mobileCards) {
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
    const propLookup = [...(Array.isArray(state.props) ? state.props : []), ...rows];
    if (pageInfo) pageInfo.textContent = groupMode ? `Grouped by match (${new Set(rows.map(groupKeyOf)).size} games)` : ((scrollWrap && scrollWrap.clientHeight > 0 && !mobileCards) ? `Virtualized (${pageRows.length} DOM rows)` : `Page ${state.propsPage} / ${Math.max(1, Math.ceil(rows.length / state.propsPageSize))}`);
    if (showingText) showingText.textContent = `Showing ${(startIdx + 1).toLocaleString()}–${endIdx.toLocaleString()} of ${rows.length.toLocaleString()}`;

    const topSpacer = (!groupMode && topSpacerH > 0) ? `<tr aria-hidden="true" style="height:${topSpacerH}px"><td colspan="9"></td></tr>` : "";
    const bottomSpacer = (!groupMode && bottomSpacerH > 0) ? `<tr aria-hidden="true" style="height:${bottomSpacerH}px"><td colspan="9"></td></tr>` : "";

    const paperMode = Boolean(state.filters && state.filters.propPaperMode !== false);
    const oddsPresetActive = Boolean(state.filters && state.filters.propOdds && state.filters.propOdds !== "ALL");
    tbody.innerHTML = topSpacer + pageRows.map((p, rowIdx) => {
      const sigBadge = formatPlayRecBadge(p);
      const _priceFlags = [p.overOdds, p.underOdds].map(v => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0);
      const isMilestoneLine = _priceFlags[0] !== _priceFlags[1];
      const rawStatusLabel = isMilestoneLine ? "MILESTONE" : (p.propStatusBadge || (p.missingModelData ? "LOW SAMPLE" : ((p.signal === "OVER" || p.signal === "UNDER") ? "PLAYABLE" : "WATCH")));
      const statusLabel = /LEAN \(SINGLE BOOK\)/i.test(rawStatusLabel) ? "LEAN (single book)" : rawStatusLabel;
      const statusTone = statusLabel === "PLAYABLE" ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30"
        : (statusLabel === "LEAN (single book)" || statusLabel === "WATCH" ? "bg-amber-500/15 text-amber-300 ring-amber-500/30"
          : (statusLabel === "MILESTONE" ? "bg-indigo-500/15 text-indigo-300 ring-indigo-500/30"
            : (statusLabel === "OUT" ? "bg-rose-500/15 text-rose-300 ring-rose-500/30" : "bg-slate-700/60 text-slate-300 ring-slate-600")));
      const statusBadgeHtml = `<span class="mt-1 ml-1 inline-flex items-center rounded-full px-2 py-0.5 text-[9px] font-bold ring-1 ${statusTone}" data-prop-status="${escapeHtml(statusLabel)}">${escapeHtml(statusLabel)}</span>`;
      const paperLean = paperMode && SU && typeof SU.propPaperLean === "function" ? SU.propPaperLean(p) : null;
      const blockReasons = paperMode && SU && typeof SU.propBlockReasons === "function" ? SU.propBlockReasons(p) : [];
      const paperBadge = paperMode && paperLean
        ? `<span class="mt-1 mr-1 inline-flex items-center rounded-full px-2 py-0.5 text-[9px] font-bold ${paperLean === "OVER" ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30" : "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30"}" title="Paper / Research lean — not a playable signal">PAPER ${escapeHtml(paperLean)}</span>`
        : "";
      const marketPriorBadge = p.marketPrior
        ? `<span class="mt-1 ml-1 inline-flex items-center rounded-full bg-amber-500/15 px-2 py-0.5 text-[9px] font-bold text-amber-300 ring-1 ring-amber-500/30" title="Market Prior: de-vigged line fallback because no ESPN player logs are available yet">MARKET PRIOR</span>`
        : "";
      const blockHtml = blockReasons.length
        ? `<div class="mt-1 flex flex-wrap justify-center gap-1">${blockReasons.slice(0, 3).map(r => `<span class="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-semibold text-slate-300 ring-1 ring-slate-700" title="Exact block reason">${escapeHtml(r)}</span>`).join("")}</div>`
        : "";
      const tierLabel = p.propTier === "DIRECT_2SIDED" ? "DIRECT 2-SIDED" : (p.propTier === "SYNTHETIC_2SIDED" ? "SYNTHETIC 2-SIDED" : (p.propTier === "SHARP_ANCHORED" ? "SHARP-ANCHORED" : (p.propTier === "LADDER_MODEL" ? "MILESTONE LADDER" : "")));
      const ladderAudit = p.propTier === "LADDER_MODEL"
        ? `data-anchor-market="${escapeHtml(p.anchorMarket || p.canonicalMarket || "")}" data-anchor-line="${escapeHtml(String(p.anchorLine ?? ""))}" data-anchor-book="${escapeHtml(p.anchorBook || "")}" data-milestone-line="${escapeHtml(String(p.milestoneLine ?? ""))}" data-milestone-odds="${escapeHtml(String(p.milestoneOdds ?? ""))}" data-distribution="${escapeHtml(p.distribution || "")}" data-anchor-check="${escapeHtml(p.tierAnchorCheck ? (p.tierAnchorCheck.ok ? "ok" : (p.tierAnchorCheck.reasons || []).join(",")) : "")}"` : "";
      const tierBadge = tierLabel ? `<span class="mt-1 ml-1 inline-flex items-center rounded-full bg-violet-500/15 px-2 py-0.5 text-[9px] font-bold text-violet-300 ring-1 ring-violet-500/30" data-prop-tier="${escapeHtml(p.propTier)}" ${ladderAudit} title="${escapeHtml(p.tierLegs || "")} · hold ${escapeHtml(String(p.tierHoldPct ?? "—"))}% · fair ${escapeHtml(p.tierFairProb !== undefined && p.tierFairProb !== null ? (Number(p.tierFairProb) * 100).toFixed(1) + "%" : "—")} · tier EV ${escapeHtml(p.tierEvPct !== null && p.tierEvPct !== undefined ? Number(p.tierEvPct).toFixed(1) + "%" : "—")}">${escapeHtml(tierLabel)}</span>` : "";
      const ladderAuditText = p.propTier === "LADDER_MODEL" ? ` · anchor ${escapeHtml(p.anchorMarket || p.canonicalMarket || "—")} ${escapeHtml(String(p.anchorLine ?? "—"))} (${escapeHtml(p.anchorBook || "—")}) · milestone ${escapeHtml(String(p.milestoneLine ?? "—"))}+ @ ${escapeHtml(String(p.milestoneOdds ?? "—"))} · ${escapeHtml(p.distribution || "—")}${p.tierBlockReason === "ANCHOR_CHECK_REQUIRED" ? " · Anchor check required" : ""}` : "";
      const tierLegsHtml = p.tierLegs || p.benchmarkTag ? `<div class="mt-1 text-[9px] text-slate-400" data-prop-tier-legs="1">${escapeHtml(p.tierLegs || p.benchmarkTag || "")}${p.benchmarkTag ? ` · ${escapeHtml(p.benchmarkTag)}` : ""}${ladderAuditText}</div>` : "";

      const statusBtn = p.espnResolved
        ? `<button type="button" data-espn-player="${escapeHtml(p.player)}" data-espn-sport="${escapeHtml(p.sport)}" data-espn-league="${escapeHtml(p.league)}" data-espn-team="${escapeHtml(p.team || "")}" data-espn-athlete-id="${escapeHtml(p.espnAthleteId || "")}" class="btn-espn-status inline-flex items-center gap-1 rounded-md bg-emerald-500/15 px-2 py-1 text-[10px] font-semibold text-emerald-300 ring-1 ring-emerald-500/30 hover:bg-emerald-500/25 tabular-nums">ESPN (GP ${p.gamesPlayed})</button>`
        : `<button type="button" data-espn-player="${escapeHtml(p.player)}" data-espn-sport="${escapeHtml(p.sport)}" data-espn-league="${escapeHtml(p.league)}" data-espn-team="${escapeHtml(p.team || "")}" data-espn-athlete-id="${escapeHtml(p.espnAthleteId || "")}" class="btn-espn-status inline-flex items-center gap-1 rounded-md bg-amber-500/15 px-2 py-1 text-[10px] font-semibold text-amber-300 ring-1 ring-amber-500/30 hover:bg-amber-500/25 tabular-nums">Sync ESPN</button>`;

      const hasModelData = !p.missingModelData;
      const hasProjNum = hasModelData && p.projection !== null && p.projection !== undefined && p.projection !== "" && Number.isFinite(Number(p.projection));
      const hasLineNum = p.line !== null && p.line !== undefined && p.line !== "" && Number.isFinite(Number(p.line));
      const projNum = hasProjNum ? Number(p.projection) : NaN;
      const lineNum = hasLineNum ? Number(p.line) : NaN;
      const hasLineDiff = hasProjNum && hasLineNum;
      const diff = hasLineDiff ? (projNum - lineNum) : null;
      const diffStr = hasLineDiff ? `${diff >= 0 ? "+" : ""}${diff.toFixed(1)}` : "—";
      const lineDisplayTxt = (p.lineDisplay !== null && p.lineDisplay !== undefined) ? String(p.lineDisplay).trim() : "";
      const lineLabel = lineDisplayTxt !== "" ? lineDisplayTxt : (hasLineNum ? String(lineNum) : "—");
      const fmtBlend = (v) => { if (v === null || v === undefined || v === "" || !Number.isFinite(Number(v))) return "—"; const n = Number(v) * 100; return `${(Math.abs(n) < 0.05 ? 0 : n).toFixed(1)}%`; };
      const hasEv = hasModelData && p.evPct !== null && p.evPct !== undefined && p.evPct !== "" && Number.isFinite(Number(p.evPct));
      const evNum = hasEv ? Number(p.evPct) : null;
      const evCls = !hasEv ? "text-slate-500" : (evNum >= 2 ? "text-emerald-400" : (evNum > 0 ? "text-sky-400" : "text-slate-400"));
      const hasChosenProb = p.chosenProb !== null && p.chosenProb !== undefined && p.chosenProb !== "" && Number.isFinite(Number(p.chosenProb));
      const probPct = hasChosenProb ? (Number(p.chosenProb) * 100).toFixed(1) : null;
      const barColor = p.sideLean === "OVER" ? "bg-emerald-400" : (p.sideLean === "UNDER" ? "bg-rose-400" : "bg-slate-500");
      const hasHitRate = p.hitRate !== null && p.hitRate !== undefined && p.hitRate !== "" && Number.isFinite(Number(p.hitRate));
      const hasAvg = p.seasonAvg !== null && p.seasonAvg !== undefined && p.seasonAvg !== "" && Number.isFinite(Number(p.seasonAvg));
      const sdLabel = (p.sd !== null && p.sd !== undefined && p.sd !== "" && Number.isFinite(Number(p.sd))) ? String(p.sd) : "—";
      const propBookSummaryHtml = buildPropBookSummaryHtml(p, propLookup);
      const recentAll = Array.isArray(p.recentVals) ? p.recentVals.map(Number).filter(Number.isFinite) : [];
      const last10 = recentAll.slice(-10);
      const last10OverHits = hasLineNum ? last10.filter(v => v > lineNum).length : null;
      const last10HitText = hasLineNum && last10.length ? `${last10OverHits}/${last10.length}` : "—";
      const last10SampleBadge = last10.length >= 10 ? `n=${last10.length}` : "LOW SAMPLE";
      const last10StripHtml = last10.map(v => {
        const cls = !hasLineNum ? "bg-slate-600" : (v > lineNum ? "bg-emerald-400" : (v < lineNum ? "bg-slate-600" : "bg-slate-400"));
        return `<span class="inline-block w-1.5 rounded-sm ${cls}" style="height:10px" title="${escapeHtml(String(v))}"></span>`;
      }).join("");
      const haAll = Array.isArray(p.recentHomeAway) ? p.recentHomeAway : [];
      const splitFromArrays = (() => {
        if (!hasLineNum || !last10.length || !haAll.length) return null;
        const offset = recentAll.length - last10.length;
        let hO = 0, hN = 0, aO = 0, aN = 0;
        for (let i = 0; i < last10.length; i++) {
          const side = haAll[recentAll.length - last10.length + i];
          const v = recentAll[offset + i];
          if (side === "home") { hN++; if (v > lineNum) hO++; }
          else if (side === "away") { aN++; if (v > lineNum) aO++; }
        }
        return (hN || aN) ? { home: { over: hO, n: hN }, away: { over: aO, n: aN } } : null;
      })();
      const split = p.homeAwaySplit && typeof p.homeAwaySplit === "object" ? p.homeAwaySplit : splitFromArrays;
      const haParts = [];
      if (split && split.home && split.home.n) haParts.push(`H ${split.home.over}/${split.home.n}`);
      if (split && split.away && split.away.n) haParts.push(`A ${split.away.over}/${split.away.n}`);
      const last10HaText = haParts.join(" · ");
      const hasMeanMed = hasProjNum && Number.isFinite(Number(p.projectionMean)) && Number.isFinite(Number(p.projectionMedian));
      const projCompareHtml = hasMeanMed
        ? `<div class="text-[9px] text-slate-500" data-prop-proj-compare="1">mean ${Number(p.projectionMean).toFixed(1)} · med ${Number(p.projectionMedian).toFixed(1)}${Number(p.skewAdjustment) > 0 ? " · skew trimmed" : ""}${Number(p.downsideMult) < 1 ? ` · min x${Number(p.downsideMult).toFixed(2)}` : ""}</div>`
        : "";

      const gKey = groupKeyOf(p);
      const prevG = rowIdx > 0 ? groupKeyOf(pageRows[rowIdx - 1]) : null;
      let groupHeader = "";
      if (groupMode && gKey !== prevG) {
        const grpRows = rows.filter(r => groupKeyOf(r) === gKey);
        const playableN = grpRows.filter(r => r.tierPlayable === true && r.tierBlocked !== true).length;
        const bestEv = grpRows.reduce((mx, r) => { const e = Number(r.evPct); return Number.isFinite(e) ? Math.max(mx, e) : mx; }, -Infinity);
        const open = expandedGroups.has(gKey);
        groupHeader = `<tr class="prop-group-header bg-slate-900/80" data-prop-group="${escapeHtml(gKey)}"><td colspan="9" class="px-3 py-2"><button type="button" data-prop-group-toggle="${escapeHtml(gKey)}" aria-expanded="${open ? "true" : "false"}" class="flex w-full flex-wrap items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/70 px-2.5 py-1.5 text-left text-[11px] font-semibold text-slate-200 hover:bg-slate-700"><span aria-hidden="true">${open ? "-" : "+"}</span><span class="text-white">${escapeHtml(gKey)}</span><span class="text-slate-400 tabular-nums">· ${escapeHtml(String(grpRows[0]?.gameDateTime || "Time TBD"))} · ${playableN.toLocaleString()} Playable Props · Best EV ${Number.isFinite(bestEv) ? `${bestEv >= 0 ? "+" : ""}${bestEv.toFixed(1)}%` : "—"}</span></button></td></tr>`;
      }
      const groupAttrs = groupMode ? ` data-prop-group-row="1"${expandedGroups.has(gKey) ? "" : " style=\"display:none\""}` : "";
      return groupHeader + `
        <tr data-prop-id="${escapeHtml(p.id)}" class="prop-row cursor-pointer hover:bg-slate-800/50 transition"${groupAttrs}>
          <td class="px-4 py-3" data-label="Player / Game">
            <div class="flex items-center gap-2">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-indigo-400">${escapeHtml(p.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(p.player)}</span>${infoBtnProp(p.id)}${p.injuryBadge ? ` <span class="ml-1 rounded px-1 py-0.5 text-[9px] font-bold ${p.injuryBadge.cls}" title="${escapeHtml(p.injuryBadge.title)}">${p.injuryBadge.label}</span>` : ""}${p.lineupBadge ? ` <span class="ml-1 rounded px-1 py-0.5 text-[9px] font-semibold ${p.lineupBadge.cls}">${p.lineupBadge.label}</span>` : ""}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400 tabular-nums">${escapeHtml(p.matchup)}${p.gameDateTime ? ` | ${escapeHtml(p.gameDateTime)}` : ""}</div>
          </td>
          <td class="px-3 py-3" data-label="ESPN Status">${statusBtn}</td>
          <td class="px-3 py-3 tabular-nums" data-label="Stats">
            ${p.gamesPlayed > 0 || p.recentVals?.length ? `
              <div class="text-[11px] font-semibold text-slate-200">Avg ${hasAvg ? Number(p.seasonAvg).toFixed(1) : "—"} / L5 ${recentAll.length >= 1 ? (recentAll.slice(-Math.min(5, recentAll.length)).reduce((a,b)=>a+b,0)/Math.min(5, recentAll.length)).toFixed(1) : "—"} / L${recentAll.length >= 10 ? 10 : (recentAll.length > 0 ? recentAll.length : 10)} ${recentAll.length >= 1 ? (recentAll.slice(-Math.min(10, recentAll.length)).reduce((a,b)=>a+b,0)/Math.min(10, recentAll.length)).toFixed(1) : "—"} <span class="text-slate-400 font-normal">| sd ${escapeHtml(sdLabel)} | ${p.gamesPlayed ?? 0} GP</span></div>
              <div class="mt-0.5 flex items-center gap-1.5 flex-wrap" data-prop-last10="1">
                <div class="flex items-end gap-0.5">${last10StripHtml}</div>
                <span class="rounded bg-slate-800 px-1 py-0.5 text-[10px] font-bold text-slate-200 tabular-nums" title="Games over the line in the last 10">${escapeHtml(last10HitText)}</span>
                <span class="rounded ${last10.length >= 10 ? "bg-sky-500/15 text-sky-300 ring-1 ring-sky-500/30" : "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30"} px-1 py-0.5 text-[9px] font-bold">${escapeHtml(last10SampleBadge)}</span>
                ${last10HaText ? `<span class="rounded bg-slate-800 px-1 py-0.5 text-[10px] font-semibold text-slate-300 tabular-nums" title="Home and away over-line split in the last 10 games" data-prop-ha-split="1">${escapeHtml(last10HaText)}</span>` : ""}
              </div>
              <div class="mt-0.5 text-[9px] text-slate-500">Last 10 games vs. line — history, not a prediction</div>
            ` : `<span class="text-[11px] text-slate-500">Click Sync ESPN</span>`}
          </td>
          <td class="px-3 py-3" data-label="Market &amp; Line">
            <div class="font-medium text-slate-200">${escapeHtml(p.market)}</div>
            <div class="text-[11px] text-slate-400 tabular-nums">Line: <span class="font-semibold text-white">${escapeHtml(lineLabel)}</span> (${fmtOdds(p.overOdds)} / ${fmtOdds(p.underOdds)}) · <span class="text-sky-400 font-medium">${escapeHtml(p.sportsbook || "ESPN BET")}</span></div>${Number(p.lineShopDeltaCents) > 0 && p.bestBook ? `<div class="mt-0.5 text-[10px] font-semibold text-emerald-400">Best: ${escapeHtml(p.bestBook)} (${fmtOdds(p.bestBookOdds)}) +${Number(p.lineShopDeltaCents).toFixed(1)}¢</div>` : ""}
            <div class="mt-0.5 text-[10px] text-slate-500">${escapeHtml((() => { const sb = String(p.sportsbook || p.book || "ESPN BET").trim(); const given = String(p.dataSourceLabel || p.sourceLabel || "").trim(); if (given && (!sb || given.toLowerCase().includes(sb.toLowerCase()))) return given; if (/prizepicks/i.test(sb)) return p.importedPp ? "PrizePicks (imported JSON)" : "PrizePicks (public/import feed)"; if (/betbetter/i.test(sb)) return p.importedBb ? "BetBetter (imported JSON)" : "BetBetter (public feed)"; if (/^pinnacle/i.test(sb)) return "Pinnacle sharp feed"; return `${sb} (public feed)`; })())}${p.propBookCount ? ` · ${p.propBookCount} book${p.propBookCount === 1 ? "" : "s"}` : ""}${p.quoteAgeMin !== null && p.quoteAgeMin !== undefined ? (Number(p.quoteAgeMin) < 0 ? " · quote time in future" : ` · quote ${p.quoteAgeMin}m old`) : " · quote age n/a"}${Number(p.teammateUsageBoostPct) > 0 ? ` · usage +${Number(p.teammateUsageBoostPct).toFixed(1)}%` : ""}</div>
            ${propBookSummaryHtml ? `<div class="mt-1 flex flex-wrap items-center gap-1 text-[10px] tabular-nums" data-prop-books="1">${propBookSummaryHtml}</div>` : ""}
            ${oddsPresetActive ? `<div class="mt-1 text-[10px] text-slate-300 tabular-nums" data-prop-odds-audit="1">Book ${escapeHtml(p.sportsbook || "ESPN BET")} · Tier ${escapeHtml(tierLabel || "—")} · Anchor ${escapeHtml(p.anchorMarket || p.canonicalMarket || "—")} ${escapeHtml(String(p.anchorLine ?? p.line ?? "—"))} (${escapeHtml(p.anchorPeriod || p.period || "FULL_GAME")}) · Fair ${hasChosenProb ? `${probPct}%` : "—"} · Implied ${Number.isFinite(Number(p.impliedProb)) ? `${(Number(p.impliedProb) * 100).toFixed(1)}%` : "—"} · EV ${hasEv ? `${evNum >= 0 ? "+" : ""}${evNum.toFixed(1)}%` : "—"}</div>` : ""}
            ${p.weakEv && !p.isOut ? `<div class="mt-0.5"><span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-bold text-amber-300 ring-1 ring-amber-500/30" title="Weak line: single book or stale quote. Treat EV as provisional.">${escapeHtml(p.evQualityLabel || "WEAK LINE")}</span></div>` : ""}
          </td>
          <td class="px-3 py-3 text-right tabular-nums" data-label="Projection">
            <div class="font-bold text-white">${hasProjNum ? projNum.toFixed(2) : "—"}</div>
            <div class="text-[11px] ${hasLineDiff ? (diff >= 0 ? "text-emerald-400" : "text-rose-400") : "text-slate-500"}">${hasLineDiff ? `${diffStr} vs line | ` : ""}${escapeHtml(hasModelData ? (p.dist || "—") : "—")}</div>
            ${projCompareHtml}
            <div class="text-[9px] text-slate-500" data-prop-proj-minutes="1">${(Number.isFinite(Number(p.projMin)) ? `projMin ${Number(p.projMin).toFixed(1)}` : (Number(p.gamesPlayed) < 3 ? "projMin insufficient GP" : (/football/i.test(String(p.sport || "")) ? "projMin snap%" : (/hockey|soccer/i.test(String(p.sport || "")) ? "projTOI —" : "projMin n/a"))))} · rateShrink ${Number.isFinite(Number(p.rateShrink)) ? Math.min(1, Math.max(0, Number(p.rateShrink))).toFixed(2) : "—"} · oppMult ${Number.isFinite(Number(p.oppMult)) ? Number(p.oppMult).toFixed(2) : "—"}</div>
          </td>
          <td class="px-3 py-3 tabular-nums" data-label="Win Probability">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-white">${hasChosenProb ? `${probPct}%` : "—"} ${escapeHtml(p.sideLean || "—")}</span>
              <span class="text-[10px] font-semibold text-sky-300">${escapeHtml(p.confidenceLabel || "—")}</span>
            </div>
            <div class="mt-1 h-1.5 w-28 overflow-hidden rounded-full bg-slate-800">
              <div class="h-full rounded-full ${barColor}" style="width:${hasChosenProb ? Math.min(100, Math.max(8, Number(probPct))) : 0}%"></div>
            </div>
            <div class="mt-0.5 text-[10px] text-slate-400">O ${fmtBlend(p.blendedOver ?? p.marketFairOver)} · U ${((Number.isFinite(p.overOdds) && Number.isFinite(p.underOdds)) ? (Number.isFinite(p.blendedOver ?? p.marketFairOver) ? fmtBlend(1 - Number(p.blendedOver ?? p.marketFairOver)) : "n/a") : (Number.isFinite(p.marketFairUnder) ? fmtBlend(p.blendedUnder ?? p.marketFairUnder) : (Number.isFinite(p.marketFairOver) ? fmtBlend(1 - (p.marketFairOver)) : "n/a")))}</div>
            <div class="mt-0.5 text-[10px] text-slate-400" data-prop-prob-breakdown="1">${(p.isOneSided === true || (p.underOdds == null && p.noOdds == null) || p.blockedReason === 'One-sided milestone' || p.blockedReason === 'No two-sided price') ? "— / — (one-sided)" : `Mkt Fair O ${fmtBlend(p.marketFairOver ?? (Number.isFinite(p.marketFairUnder) ? 1 - p.marketFairUnder : (String(p.sideLean || "").toUpperCase() === "UNDER" && Number.isFinite(p.marketFairProb) ? 1 - p.marketFairProb : p.marketFairProb)))}${(Number.isFinite(p.marketFairUnder) || Number.isFinite(p.marketFairOver)) ? ` / U ${fmtBlend(Number.isFinite(p.marketFairUnder) ? p.marketFairUnder : 1 - Number(p.marketFairOver))}` : ""} · Model ${fmtBlend(p.modelRawProb)} · Blended ${fmtBlend(p.chosenProb)}`}</div>
          </td>
          <td class="px-3 py-3 text-right tabular-nums" data-label="Hit Rate">
            <div class="font-semibold text-slate-200">L5 ${hasLineNum && recentAll.length ? `${recentAll.slice(-Math.min(5,recentAll.length)).filter(v=>v>lineNum).length}/${Math.min(5,recentAll.length)}` : "—"} · L${recentAll.length>=10?10:(recentAll.length>0?recentAll.length:10)} ${hasLineNum && recentAll.length ? `${last10.filter(v=>v>lineNum).length}/${last10.length}` : "—"}</div>
            <div class="text-[10px] text-slate-400">${escapeHtml(p.sampleLabel || "—")}</div>
          </td>
          <td class="px-3 py-3 text-center" data-label="Play Rec">${sigBadge} ${paperBadge} ${marketPriorBadge} ${tierBadge} ${statusBadgeHtml} ${blockHtml} ${tierLegsHtml}</td>
          <td class="px-4 py-3 text-right font-semibold ${evCls} tabular-nums" data-label="EV %"><div>${hasEv ? `${evNum >= 0 ? "+" : ""}${evNum.toFixed(1)}%` : "—"}${hasEv && p.weakEv && !p.isOut ? ` <span class="ml-1 rounded bg-amber-500/20 px-1 py-0.5 text-[9px] font-bold text-amber-300" title="${escapeHtml(p.evQualityLabel || "")}">WEAK</span>` : ""}${hasEv && evNum >= 10 ? ` <span data-ev-outlier="1" class="ml-1 rounded bg-fuchsia-500/20 px-1 py-0.5 text-[9px] font-bold text-fuchsia-300" title="Outlier EV ≥10%: small sample winner's curse risk. Verify the line and injury status before betting.">OUTLIER EV (≥10%) — verify line/injury</span>` : ""}</div><button type="button" data-log-prop-id="${escapeHtml(p.id)}" class="btn-log-prop mt-1 rounded border border-sky-500/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/30">+ Log</button> <button type="button" data-explain-prop-id="${escapeHtml(p.id)}" class="btn-explain-prop mt-1 ml-1 rounded border border-indigo-500/40 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300 hover:bg-indigo-500/30" title="Why this prop? Factor attribution">Why</button></td>
        </tr>
      `;
    }).join("") + bottomSpacer;
  }

  // Keeps the dynamic Matchup/Team selects and the Data limits banner in sync with hidden state.
  // Lives here (not in app-ui-render.js) to keep that module inside its line budget.
  function syncPropFilterControls(state, rows, esc) {
    if (typeof document === "undefined") return;
    try {
      for (const lim of document.querySelectorAll("[data-data-limits]")) {
        if (!lim.dataset) continue;
        if (!lim.dataset.limitsFull) lim.dataset.limitsFull = lim.textContent || "";
        lim.textContent = state.hidePinnacleOdds ? (lim.dataset.limitsHidden || "Data limits: public ESPN book quotes plus an optional sharp feed. Single-book lines or quotes over 30 minutes old are marked WEAK. A failed feed never invents prices or deletes stored props.") : lim.dataset.limitsFull;
      }
    } catch (_) {}
    if (state.activeTab !== "props") return;
    try {
      const list = Array.isArray(rows) ? rows : [];
      const evCounts = new Map();
      for (const p of list) { const ev = String(p.matchup || p.game || "").trim(); if (ev) evCounts.set(ev, (evCounts.get(ev) || 0) + 1); }
      const evSel = document.getElementById("filterPropEvent");
      if (evSel) {
        if (state.filters.propEvent && state.filters.propEvent !== "ALL" && !evCounts.has(state.filters.propEvent)) state.filters.propEvent = "ALL";
        evSel.innerHTML = `<option value="ALL">All Matchups</option>` + Array.from(evCounts.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([ev, n]) => `<option value="${esc(ev)}">${esc(ev)} (${n})</option>`).join("");
        evSel.value = state.filters.propEvent || "ALL";
      }
      const tmCounts = new Map();
      for (const p of list) {
        if (state.filters.propEvent && state.filters.propEvent !== "ALL" && String(p.matchup || p.game || "") !== state.filters.propEvent) continue;
        const tm = String(p.team || "").trim(); if (tm) tmCounts.set(tm, (tmCounts.get(tm) || 0) + 1);
      }
      const tmSel = document.getElementById("filterPropTeam");
      if (tmSel) {
        if (state.filters.propTeam && state.filters.propTeam !== "ALL" && !tmCounts.has(state.filters.propTeam)) state.filters.propTeam = "ALL";
        tmSel.innerHTML = `<option value="ALL">All Teams</option>` + Array.from(tmCounts.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([tm, n]) => `<option value="${esc(tm)}">${esc(tm)} (${n})</option>`).join("");
        tmSel.value = state.filters.propTeam || "ALL";
      }
    } catch (_) {}
  }

  // Visible Player Props loading bar: exact 10% steps, 0% -> 100%, then hold
  // "100% · Ready" briefly and collapse into the subtle Props ready badge.
  let _propsLoadingHideTimer = null;
  function _propsLoadingEls() {
    if (typeof document === "undefined") return null;
    const wrap = document.getElementById("propsLoadingBarWrap");
    if (!wrap) return null;
    return { wrap, fill: document.getElementById("propsLoadingBarFill"), pct: document.getElementById("propsLoadingBarPct"), text: document.getElementById("propsLoadingBarText") };
  }
  function beginPropsLoading(stage) {
    const els = _propsLoadingEls(); if (!els) return 0;
    if (_propsLoadingHideTimer) { clearTimeout(_propsLoadingHideTimer); _propsLoadingHideTimer = null; }
    if (els.wrap.classList) els.wrap.classList.remove("hidden");
    if (els.fill && els.fill.style) els.fill.style.width = "0%";
    if (els.pct) els.pct.textContent = "0%";
    if (els.text) els.text.textContent = `${String(stage || "Loading Player Props")} · 0%`;
    return 0;
  }
  function setPropsLoadingProgress(completed, total, stage) {
    const els = _propsLoadingEls(); if (!els) return 0;
    if (_propsLoadingHideTimer) { clearTimeout(_propsLoadingHideTimer); _propsLoadingHideTimer = null; }
    const t = Math.max(1, Number(total) || 1);
    const c = Math.max(0, Math.min(t, Number(completed) || 0));
    const pct = Math.min(100, Math.floor((c / Math.max(1, t)) * 10) * 10);
    if (els.wrap.classList) els.wrap.classList.remove("hidden");
    if (els.fill && els.fill.style) els.fill.style.width = `${pct}%`;
    if (els.pct) els.pct.textContent = `${pct}%`;
    if (pct >= 100) { if (els.text) els.text.textContent = "100% · Ready"; }
    else if (els.text) els.text.textContent = `${String(stage || "Loading Player Props")} · ${pct}% (${c}/${t} requests)`;
    return pct;
  }
  function completePropsLoading() {
    const els = _propsLoadingEls(); if (!els) return;
    if (_propsLoadingHideTimer) { clearTimeout(_propsLoadingHideTimer); _propsLoadingHideTimer = null; }
    if (els.fill && els.fill.style) els.fill.style.width = "100%";
    if (els.pct) els.pct.textContent = "100%";
    if (els.text) els.text.textContent = "100% · Ready";
    if (typeof setTimeout === "function") {
      _propsLoadingHideTimer = setTimeout(() => { _propsLoadingHideTimer = null; if (els.wrap && els.wrap.classList) els.wrap.classList.add("hidden"); }, 800);
    } else if (els.wrap && els.wrap.classList) els.wrap.classList.add("hidden");
  }
  function hidePropsLoadingBar() {
    const els = _propsLoadingEls(); if (!els) return;
    if (_propsLoadingHideTimer) { clearTimeout(_propsLoadingHideTimer); _propsLoadingHideTimer = null; }
    if (els.wrap && els.wrap.classList) els.wrap.classList.add("hidden");
  }

  return Object.freeze({ renderMarketsTable, renderPropMarketPills, renderPropsTable, syncPropFilterControls, beginPropsLoading, setPropsLoadingProgress, completePropsLoading, hidePropsLoadingBar });
});
