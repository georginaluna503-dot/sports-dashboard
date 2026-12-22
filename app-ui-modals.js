// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-modals.js — Odds, Prop & PrizePicks Modal Views (UMD)
 *
 * Owns the active odds-modal game id, prop/odds modals and focus handling.
 * Open/close listeners live in app-ui-events-data.js.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiModals = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  function createModalTools(ctx) {
    const {
      applyDashboardLanguage,
      propsStore,
      buildTeamAndPropFeatureStore,
      cmpNullableNum,
      cmpNullableOdds,
      dedupePropsList,
      escapeHtml,
      evaluateAllMatchups,
      evaluateAllProps,
      findPropByIdAnyStore,
      fmtGameDateTime,
      fmtOdds,
      fmtSpread,
      oddsModal,
      ppModal,
      propModal,
      logTerminal,
      noVigTwoWay,
      parsePrizePicksProjectionsAsync,
      refreshAllTrackedPlayers,
      renderAll,
      saveDataCache,
      state
    } = ctx;
  let activeOddsModalGameId = null;
  const getActiveOddsModalGameId = () => activeOddsModalGameId;
  const setActiveOddsModalGameId = (v) => { activeOddsModalGameId = v; };
  let _modalReturnFocus = null, _modalA11yReady = false;
  const _modalList = () => [oddsModal, propModal, ppModal].filter(Boolean);
  const _isModalOpen = (m) => Boolean(m && m.classList && !m.classList.contains("hidden"));
  const _focusableIn = (m) => {
    if (!m || typeof m.querySelectorAll !== "function") return [];
    try { return Array.from(m.querySelectorAll('button:not([disabled]),[href],input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])')).filter(el => !el.disabled && (typeof el.offsetParent === "undefined" || el.offsetParent !== null)); } catch (_) { return []; }
  };
  const _focusFirstInModal = (m) => { const n = _focusableIn(m); const t = n.find(el => /^btnClose/.test(el.id || "")) || n[0]; if (t && typeof t.focus === "function") t.focus(); };
  const _rememberFocus = () => { const a = typeof document !== "undefined" ? document.activeElement : null; if (!a || a === document.body || _modalList().some(m => m.contains && m.contains(a))) return; _modalReturnFocus = a; };
  const _restoreModalFocus = () => { const el = _modalReturnFocus; _modalReturnFocus = null; if (el && typeof el.focus === "function" && (typeof document === "undefined" || !document.contains || document.contains(el))) { try { el.focus(); } catch (_) {} } };
  const _setupModalA11y = () => {
    if (_modalA11yReady) return; _modalA11yReady = true;
    const modals = _modalList();
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("keydown", (e) => {
        if (!e || e.key !== "Tab") return;
        const open = modals.find(_isModalOpen); if (!open) return;
        const nodes = _focusableIn(open); if (!nodes.length) return;
        const first = nodes[0], last = nodes[nodes.length - 1], active = document.activeElement;
        const inside = Boolean(active && open.contains && open.contains(active));
        if ((e.shiftKey && (!inside || active === first)) || (!e.shiftKey && (!inside || active === last))) { e.preventDefault(); const to = e.shiftKey ? last : first; if (typeof to.focus === "function") to.focus(); }
      });
    }
    if (typeof MutationObserver !== "function") return;
    modals.forEach(m => { if (!m || !m.classList) return; let wasHidden = m.classList.contains("hidden"); new MutationObserver(() => { const nowHidden = m.classList.contains("hidden"); if (wasHidden && !nowHidden) { _rememberFocus(); _focusFirstInModal(m); } else if (!wasHidden && nowHidden && !modals.some(_isModalOpen)) _restoreModalFocus(); wasHidden = nowHidden; }).observe(m, { attributes: true, attributeFilter: ["class"] }); });
  };
  const _openModal = (m) => { _setupModalA11y(); _rememberFocus(); if (m.classList) { m.classList.remove("hidden"); m.classList.add("flex"); } _focusFirstInModal(m); };
  function openOddsModalForGameId(gameId) {
    const g = state.scores.find(s => s.id === gameId);
    if (!g) return false;
    setActiveOddsModalGameId(gameId);
    document.getElementById("oddsModalTitle").textContent = `${g.away} @ ${g.home} — Sportsbook Odds`;
    document.getElementById("oddsModalSub").textContent = `${g.league} · ${fmtGameDateTime(g.startTimestamp, g.date, g.status)} · Core API v2`;
    const embeddedBook = { providerName: "Scoreboard Embedded", awayMl: g.awayMl, homeMl: g.homeMl, spread: g.homeSpread, homeSpreadOdds: g.homeSpreadOdds ?? null, awaySpreadOdds: g.awaySpreadOdds ?? null, overUnder: g.overUnder };
    const rawBooksAll = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds : [embeddedBook];
    const rawBooks = state.hidePinnacleOdds === true ? rawBooksAll.filter(b => !/^pinnacle(\s+odds)?$/i.test(String(b?.providerName || "").trim())) : rawBooksAll;
    const om = state.tableSort.oddsModal, omDir = om.dir === "asc" ? 1 : -1;
    const books = [...rawBooks].sort((a, b) => {
      if (om.col === "awayMl") return cmpNullableOdds(a.awayMl, b.awayMl, omDir);
      if (om.col === "homeMl") return cmpNullableOdds(a.homeMl, b.homeMl, omDir);
      if (om.col === "spread") return cmpNullableNum(a.spread, b.spread, omDir);
      if (om.col === "total") return cmpNullableNum(a.overUnder, b.overUnder, omDir);
      return omDir * String(a.providerName || "").localeCompare(String(b.providerName || ""));
    });
    const ind = col => om.col === col ? (om.dir === "asc" ? "▲" : "▼") : "";
    const snap = state.pregameSnapshots?.[g.id], clvSnap = snap?.clv || null, hasEspnOpen = snap && snap.openSource !== "Sharp Feed" && (snap.openHomeMl != null || snap.openAwayMl != null || snap.openSpread != null || snap.openTotal != null);
    const clvBox = hasEspnOpen ? `
      <div class="mb-3 rounded-xl border border-amber-500/30 bg-slate-950/70 p-3 text-[11px] tabular-nums">
        <div class="flex flex-wrap items-center justify-between gap-2"><span class="font-bold uppercase tracking-wider text-amber-300">ESPN CLV Record (${escapeHtml(snap.openSource || "ESPN")}${snap.frozen ? " · FROZEN CLOSE" : " · LIVE"})</span>${clvSnap && clvSnap.homeClvPct !== null ? `<span class="font-semibold ${clvSnap.homeClvPct >= 0 ? "text-emerald-300" : "text-sky-300"}">Home CLV ${clvSnap.homeClvPct >= 0 ? "+" : ""}${clvSnap.homeClvPct}% · Away CLV ${clvSnap.awayClvPct >= 0 ? "+" : ""}${clvSnap.awayClvPct}%</span>` : ""}</div>
        <div class="mt-1.5 flex flex-wrap gap-4 text-slate-300"><span>Open ML: <strong class="text-white">${fmtOdds(snap.openAwayMl)} / ${fmtOdds(snap.openHomeMl)}</strong></span><span>Close/Cur ML: <strong class="text-white">${fmtOdds(snap.closeAwayMl)} / ${fmtOdds(snap.closeHomeMl)}</strong></span><span>Spread: <strong class="text-indigo-300">${snap.openSpread !== null && snap.openSpread !== undefined ? fmtSpread(snap.openSpread) : "—"} to ${snap.closeSpread !== null && snap.closeSpread !== undefined ? fmtSpread(snap.closeSpread) : "—"}</strong></span></div>
      </div>` : "";
    const sh = snap && snap.sharp && typeof snap.sharp === "object" ? snap.sharp : null, df = (typeof globalThis !== "undefined" && globalThis.DataFeeds) ? globalThis.DataFeeds : null, shClv = sh ? ((df && typeof df.computeSharpClv === "function" ? df.computeSharpClv(sh) : null) || sh.clv || {}) : {};
    const hasSharpOpen = Boolean(sh && (sh.openHomeMl != null || sh.openAwayMl != null || sh.openDrawMl != null)), shFrozen = Boolean(sh && (sh.closeHomeMl != null || sh.closeAwayMl != null || sh.closeDrawMl != null));
    const shClvTxt = [["Home", shClv.homeClvPct], ["Away", shClv.awayClvPct], ["Draw", shClv.drawClvPct]].filter(([, v]) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(([label, v]) => `${label} CLV ${v >= 0 ? "+" : ""}${v}%`).join(" · ");
    const sharpBox = sh && hasSharpOpen ? `
      <div class="mb-3 rounded-xl border border-amber-500/30 bg-slate-950/70 p-3 text-[11px] tabular-nums">
        <div class="flex flex-wrap items-center justify-between gap-2"><span class="font-bold uppercase tracking-wider text-amber-300">Sharp CLV Record (${escapeHtml(sh.provider || "Pinnacle")}${sh.source ? ` · ${escapeHtml(sh.source)}` : ""}${shFrozen ? " · FROZEN CLOSE" : " · LIVE"})</span>${shClvTxt ? `<span class="font-semibold ${Number(shClv.homeClvPct) >= 0 ? "text-emerald-300" : "text-sky-300"}">${shClvTxt}</span>` : ""}</div>
        <div class="mt-1.5 flex flex-wrap gap-4 text-slate-300"><span>Open ML: <strong class="text-white">${fmtOdds(sh.openAwayMl)} / ${fmtOdds(sh.openHomeMl)}${sh.openDrawMl != null ? ` / ${fmtOdds(sh.openDrawMl)}` : ""}</strong></span><span>Close/Cur ML: <strong class="text-white">${fmtOdds(sh.closeAwayMl)} / ${fmtOdds(sh.closeHomeMl)}${sh.closeDrawMl != null ? ` / ${fmtOdds(sh.closeDrawMl)}` : ""}</strong></span><span>Spread: <strong class="text-indigo-300">${sh.openSpread !== null && sh.openSpread !== undefined ? fmtSpread(sh.openSpread) : "—"} to ${sh.closeSpread !== null && sh.closeSpread !== undefined ? fmtSpread(sh.closeSpread) : "—"}</strong></span></div>
      </div>` : "";
    const simForModal = evaluateAllMatchups([g])[0];
    const sitFlags = simForModal?.sim?.situational?.flags || [];
    const sitBox = sitFlags.length ? `<div class="mb-3 rounded-xl border border-cyan-500/30 bg-slate-950/70 px-3 py-2 text-[11px] text-cyan-200"><span class="font-bold uppercase tracking-wider text-cyan-400">Situational Modifiers:</span> ${sitFlags.map(f => `<span class="ml-1.5 rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold">${escapeHtml(f)}</span>`).join("")} (Total ${simForModal.sim.situational.totalMult}x)</div>` : "";
    const isFiniteNum = ((typeof globalThis !== "undefined" && globalThis.RendererCore) || (typeof require === "function" ? require("./renderer-core.js") : null)).hasNum;
    const pctOrDash = (v) => isFiniteNum(v) ? `${(Number(v) * 100).toFixed(1)}%` : "—";
    const mcModal = simForModal?.sim?.mcGameSim;
    const mcDrawFallback = mcModal && isFiniteNum(mcModal.mcDrawProb) ? Number(mcModal.mcDrawProb) : 0;
    const mcHomeWinFallback = mcModal
      ? (isFiniteNum(mcModal.mcWinProbHome)
        ? Number(mcModal.mcWinProbHome)
        : (g.sport === "soccer" && isFiniteNum(mcModal.mcPointsShareHome)
          ? Math.max(0, Number(mcModal.mcPointsShareHome) - 0.5 * mcDrawFallback) : null))
      : null;
    const mcAwayWinFallback = mcModal
      ? (isFiniteNum(mcModal.mcWinProbAway)
        ? Number(mcModal.mcWinProbAway)
        : (isFiniteNum(mcHomeWinFallback) ? Math.max(0, 1 - mcDrawFallback - mcHomeWinFallback) : null))
      : null;
    const mcWinHomePct = isFiniteNum(simForModal?.mlHomeProb) ? Number(simForModal.mlHomeProb) : mcHomeWinFallback;
    const mcWinAwayPct = isFiniteNum(simForModal?.mlAwayProb) ? Number(simForModal.mlAwayProb) : mcAwayWinFallback;
    const mcDrawTxt = g.sport === "soccer" && mcModal && isFiniteNum(mcModal.mcDrawProb)
      ? ` · Draw ${(Number(mcModal.mcDrawProb) * 100).toFixed(1)}%` : "";
    const mcBox = mcModal ? `
      <div class="mb-3 rounded-xl border border-sky-500/30 bg-slate-950/70 p-3">
        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span class="font-bold uppercase tracking-wider text-sky-400">Monte Carlo Game Simulator (${simForModal.sim.mcGameSim.trials} runs)</span>
          <span class="text-slate-300 tabular-nums">Sim Avg Score: <strong class="text-white">${escapeHtml(g.away)} ${simForModal.sim.mcGameSim.mcAway} - ${escapeHtml(g.home)} ${simForModal.sim.mcGameSim.mcHome}</strong>${simForModal.sim.mcGameSim.mcOtPct > 0 ? ` · OT ${simForModal.sim.mcGameSim.mcOtPct}%` : ""}</span>
        </div>
        <div class="mt-2 grid grid-cols-3 gap-2 text-[11px] tabular-nums">
          <div class="rounded bg-slate-900 px-2.5 py-1.5"><span class="text-slate-400">Win Prob:</span> <strong class="text-emerald-300">${escapeHtml(g.away)} ${pctOrDash(mcWinAwayPct)} · ${escapeHtml(g.home)} ${pctOrDash(mcWinHomePct)}${mcDrawTxt}</strong></div>
          <div class="rounded bg-slate-900 px-2.5 py-1.5"><span class="text-slate-400">MC Spread Cover:</span> <strong class="text-indigo-300">${simForModal.sim.mcGameSim.mcSpreadCoverHome !== null ? (simForModal.sim.mcGameSim.mcSpreadCoverHome * 100).toFixed(1) + "%" : "—"}</strong></div>
          <div class="rounded bg-slate-900 px-2.5 py-1.5"><span class="text-slate-400">MC Total Over:</span> <strong class="text-amber-300">${simForModal.sim.mcGameSim.mcOverProb !== null ? (simForModal.sim.mcGameSim.mcOverProb * 100).toFixed(1) + "%" : "—"}</strong></div>
        </div>
      </div>` : "";
    const tennisDetail = simForModal?.sim?.tennis;
    const tennisBox = tennisDetail ? `
      <div class="mb-3 rounded-xl border border-lime-500/30 bg-slate-950/70 p-3 text-[11px] tabular-nums">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="font-bold uppercase tracking-wider text-lime-400">Tennis Markov Model (${tennisDetail.bestOf5 ? "Best of 5" : "Best of 3"}${tennisDetail.finalSetSuperTiebreak ? " · Super Tiebreak" : " · Advantage Final Set"})</span>
          <span class="text-slate-300">Serve edge ${pctOrDash(tennisDetail.serveEdge)}</span>
        </div>
        <div class="mt-2 grid grid-cols-3 gap-2">
          <div class="rounded bg-slate-900 px-2.5 py-1.5"><span class="text-slate-400">Set Win:</span> <strong class="text-lime-300">${escapeHtml(g.away)} ${pctOrDash(isFiniteNum(tennisDetail.pSetHome) ? 1 - Number(tennisDetail.pSetHome) : null)} · ${escapeHtml(g.home)} ${pctOrDash(tennisDetail.pSetHome)}</strong></div>
          <div class="rounded bg-slate-900 px-2.5 py-1.5"><span class="text-slate-400">Deciding-Set Tiebreak:</span> <strong class="text-sky-300">${escapeHtml(g.away)} ${pctOrDash(isFiniteNum(tennisDetail.pTiebreakHome) ? 1 - Number(tennisDetail.pTiebreakHome) : null)} · ${escapeHtml(g.home)} ${pctOrDash(tennisDetail.pTiebreakHome)}</strong></div>
          <div class="rounded bg-slate-900 px-2.5 py-1.5"><span class="text-slate-400">Match Win (model):</span> <strong class="text-emerald-300">${escapeHtml(g.away)} ${pctOrDash(isFiniteNum(tennisDetail.pMatchHome) ? 1 - Number(tennisDetail.pMatchHome) : null)} · ${escapeHtml(g.home)} ${pctOrDash(tennisDetail.pMatchHome)}</strong></div>
        </div>
      </div>` : "";
    const _waMod = (typeof window !== "undefined" && window.WatchlistAlerts) ? window.WatchlistAlerts : null;
    const _gameWatched = _waMod && typeof _waMod.isWatched === "function" ? _waMod.isWatched(state.watchlist, "game", g.id) : false;
    const watchBox = `<div class="mb-3 flex flex-wrap items-center gap-2"><button type="button" class="btn-watch-game rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25" data-watch-game-id="${escapeHtml(g.id)}">${_gameWatched ? "Watching" : "Watch Game"}</button><button type="button" class="btn-explain-market rounded-full border border-indigo-500/40 bg-indigo-500/15 px-3 py-1 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/25" data-explain-game-id="${escapeHtml(g.id)}">Why This Pick?</button></div>`;
    document.getElementById("oddsModalBody").innerHTML = `${watchBox}${clvBox}${sharpBox}${sitBox}${mcBox}${tennisBox}
      <table class="w-full text-left text-xs">
        <thead id="oddsModalThead" class="border-b border-[#2F3139] text-[11px] uppercase text-slate-400">
          <tr><th data-sort-col="book" class="cursor-pointer select-none py-2 hover:text-white">Sportsbook <span class="sort-ind">${ind("book")}</span></th><th data-sort-col="awayMl" class="cursor-pointer select-none py-2 text-right hover:text-white">${escapeHtml(g.away)} ML <span class="sort-ind">${ind("awayMl")}</span></th><th data-sort-col="homeMl" class="cursor-pointer select-none py-2 text-right hover:text-white">${escapeHtml(g.home)} ML <span class="sort-ind">${ind("homeMl")}</span></th><th data-sort-col="spread" class="cursor-pointer select-none py-2 text-right hover:text-white">Home Spread <span class="sort-ind">${ind("spread")}</span></th><th data-sort-col="total" class="cursor-pointer select-none py-2 text-right hover:text-white">Total O/U <span class="sort-ind">${ind("total")}</span></th></tr>
        </thead>
        <tbody class="divide-y divide-slate-800/70 tabular-nums">
          ${books.map(b => {
            const hasPair = Number.isFinite(Number(b.awayMl)) && Number(b.awayMl) !== 0 && Number.isFinite(Number(b.homeMl)) && Number(b.homeMl) !== 0;
            const [bNvA, bNvH] = hasPair ? noVigTwoWay(b.awayMl, b.homeMl) : [null, null];
            return `<tr><td class="py-2 font-semibold text-white">${escapeHtml(b.providerName)}</td><td class="py-2 text-right text-sky-300">${fmtOdds(b.awayMl)}${bNvA !== null ? ` <span class="text-[10px] text-slate-400">(${(bNvA * 100).toFixed(1)}%)</span>` : ""}</td><td class="py-2 text-right text-sky-300">${fmtOdds(b.homeMl)}${bNvH !== null ? ` <span class="text-[10px] text-slate-400">(${(bNvH * 100).toFixed(1)}%)</span>` : ""}</td><td class="py-2 text-right text-indigo-300">${fmtSpread(b.spread)} (${fmtOdds(b.homeSpreadOdds)})</td><td class="py-2 text-right text-emerald-300">${b.overUnder !== null && b.overUnder !== undefined && b.overUnder !== "" ? escapeHtml(String(b.overUnder)) : "—"}</td></tr>`;
          }).join("")}
        </tbody>
      </table>`;
    _openModal(oddsModal);
    applyDashboardLanguage(state.lang);
  }
  const openPropModalById = (propId) => {
    const prop = findPropByIdAnyStore(propId); if (!prop) return;
    const hasNum = ((typeof globalThis !== "undefined" && globalThis.RendererCore) || (typeof require === "function" ? require("./renderer-core.js") : null)).hasNum;
    const hasModelData = !prop.missingModelData;
    const projTxt = hasModelData && hasNum(prop.projection) ? Number(prop.projection).toFixed(2) : "—";
    const sdTxt = hasModelData && hasNum(prop.sd) ? prop.sd : "—";
    const avgTxt = hasModelData && hasNum(prop.seasonAvg) ? Number(prop.seasonAvg).toFixed(1) : "—";
    const chosenPct = hasNum(prop.chosenProb) ? (Number(prop.chosenProb) * 100).toFixed(1) : (hasNum(prop.bbWinProbabilityPct) ? Number(prop.bbWinProbabilityPct).toFixed(1) : "—");
    const bePct = hasNum(prop.breakEvenProb) ? (Number(prop.breakEvenProb) * 100).toFixed(1) : "—";
    const lineDisplayTxt = (prop.lineDisplay !== null && prop.lineDisplay !== undefined) ? String(prop.lineDisplay).trim() : "";
    const lineLabel = lineDisplayTxt !== "" ? lineDisplayTxt : (hasNum(prop.line) ? String(Number(prop.line)) : "—");
    const lineNum = hasNum(prop.line) ? Number(prop.line) : NaN;
    const bbModelLabel = prop.player ? `${prop.player} \u2014 ${prop.market || "Prop"}${lineLabel && lineLabel !== "\u2014" ? ` (${lineLabel})` : ""}` : String(prop.selection || prop.market || "Prop");
    const rawVerdict = String(prop.bbVerdict || "").trim();
    const shortVerdict = rawVerdict && rawVerdict.length <= 32 && !/[.!?]\s/.test(rawVerdict) ? rawVerdict : "";
    const bbVerdictLabel = shortVerdict || (String(prop.playRec || "").length <= 32 ? String(prop.playRec || "") : "") || prop.bbConfidence || "\u2014";
    const _U = (typeof window !== "undefined" && window.Uncertainty) ? window.Uncertainty : null;
    const _rv = Array.isArray(prop.recentVals) ? prop.recentVals.map(Number).filter(v => Number.isFinite(v)) : [];
    const _cp = Number(prop.chosenProb);
    let uncTxt = "not available";
    if (_U && typeof _U.proportionBand === "function" && Number.isFinite(_cp) && _cp > 0 && _cp < 1 && _rv.length >= 2) {
      const band = _U.proportionBand(_cp, _rv.length);
      if (band) uncTxt = `±${(band.halfWidth * 100).toFixed(1)}% (recent n=${_rv.length})`;
    }
    const _waMod = (typeof window !== "undefined" && window.WatchlistAlerts) ? window.WatchlistAlerts : null;
    const _propWatched = _waMod && typeof _waMod.isWatched === "function" ? _waMod.isWatched(state.watchlist, "prop", prop.id || propId) : false;
    const propWatchBox = `<div class="flex flex-wrap items-center gap-2"><button type="button" class="btn-watch-prop rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25" data-watch-prop-id="${escapeHtml(prop.id || propId)}">${_propWatched ? "Watching" : "Watch Prop"}</button><button type="button" class="btn-explain-prop rounded-full border border-indigo-500/40 bg-indigo-500/15 px-3 py-1 text-[11px] font-semibold text-indigo-300 hover:bg-indigo-500/25" data-explain-prop-id="${escapeHtml(prop.id || propId)}">Why This Prop?</button></div>`;
    const mcPct = hasModelData && hasNum(prop.mcOverProb) ? `${(Number(prop.mcOverProb) * 100).toFixed(1)}%` : "—";
    const posteriorPct = hasModelData && hasNum(prop.posteriorOverProb) ? `${(Number(prop.posteriorOverProb) * 100).toFixed(1)}%` : "—";
    const ciTxt = hasModelData && Array.isArray(prop.posteriorCi) && prop.posteriorCi.length >= 2 ? `[${prop.posteriorCi[0]}–${prop.posteriorCi[1]}]` : "";
    const eqTxt = prop.equation || `${prop.player || prop.selection || "Prop"} · ${prop.market || ""} ${lineLabel}`;
    document.getElementById("propModalTitle").textContent = `${prop.player || prop.selection} — ${prop.market} ${lineLabel}`;
    document.getElementById("propModalSub").textContent = `${prop.league || ""} · ${prop.matchup || prop.game || ""} · ${prop.gameDateTime || "Upcoming"} · GP: ${prop.gamesPlayed ?? 0}`;
    const bars = (prop.recentVals || []).map(v => { const vn = Number(v); const cls = !Number.isFinite(lineNum) || !Number.isFinite(vn) ? "bg-slate-800 text-slate-300" : (vn > lineNum ? "bg-emerald-500/20 text-emerald-400" : (vn < lineNum ? "bg-rose-500/20 text-rose-400" : "bg-slate-800 text-slate-300")); return `<span class="rounded px-1.5 py-0.5 text-[10px] font-bold ${cls}">${escapeHtml(String(v))}</span>`; }).join("");
    document.getElementById("propModalBody").innerHTML = `
      ${propWatchBox}
      <div class="rounded-lg border border-[#2F3139] bg-slate-950/70 p-3 font-mono text-[11px] text-sky-300">${escapeHtml(eqTxt)}</div>
      <div class="grid grid-cols-2 gap-2.5">
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Bayesian Projection</div><div class="text-sm font-bold text-white tabular-nums">${projTxt} (&sigma;=${sdTxt})</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Season / Last Season Avg</div><div class="text-sm font-bold text-slate-100 tabular-nums">${avgTxt} / ${Number.isFinite(Number(prop.lastSeasonAvg)) && prop.lastSeasonAvg !== null && prop.lastSeasonAvg !== "" ? Number(prop.lastSeasonAvg).toFixed(1) : "—"}</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Win Prob (${escapeHtml(prop.sideLean || "—")}) vs Break-Even</div><div class="text-sm font-bold text-sky-300 tabular-nums">${chosenPct === "—" ? "—" : `${chosenPct}%`} vs ${bePct === "—" ? "—" : `${bePct}%`}</div><div class="text-[10px] text-slate-400">Recent-form 95% Wilson band ${escapeHtml(uncTxt)} (not a model CI)</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Monte Carlo Over %</div><div class="text-sm font-bold text-indigo-300 tabular-nums">${mcPct}</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Posterior Over %</div><div class="text-sm font-bold text-emerald-300 tabular-nums">${posteriorPct} <span class="text-[10px] text-slate-400">${ciTxt}</span></div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Quant Kelly Stake</div><div class="text-sm font-bold text-amber-300 tabular-nums">${(Number.isFinite(Number(prop.propKelly)) ? Number(prop.propKelly) : 0).toFixed(2)}%</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400" title="Stake at risk on this single bet (equals the Kelly stake); see Ledger risk view for Monte Carlo drawdown">Single-Bet Loss (stake)</div><div class="text-sm font-bold text-rose-300 tabular-nums">${(() => { const stake = Number.isFinite(Number(prop.propKelly)) ? Math.max(0, Number(prop.propKelly)) : 0; return `${stake > 0 ? "-" : ""}${stake.toFixed(2)}%`; })()}</div></div>
      </div>
      ${prop.source === "BetBetter" ? `<div class="rounded-lg border border-violet-500/30 bg-violet-950/30 p-2.5 text-[11px] text-violet-200 tabular-nums"><span class="font-semibold text-violet-300">BetBetter Model:</span> ${escapeHtml(bbModelLabel)} · Win Prob ${hasNum(prop.bbWinProbabilityPct) ? `${Number(prop.bbWinProbabilityPct).toFixed(1)}%` : (chosenPct === "—" ? "—" : `${chosenPct}%`)} · Fair Odds ${fmtOdds(hasNum(prop.bbFairOdds) ? prop.bbFairOdds : prop.fairOdds)} · Confidence ${escapeHtml(prop.bbConfidence || prop.confidenceLabel || "—")} · Verdict ${escapeHtml(bbVerdictLabel)}</div>` : ""}
      ${prop.contextMeta ? `<div class="rounded-lg border border-[#2F3139] bg-slate-950/60 p-2.5 text-[11px] text-slate-300 tabular-nums"><span class="font-semibold text-sky-300">Context Multipliers:</span> OppDef ${prop.contextMeta.oppDefMult}x · Pace ${prop.contextMeta.paceMult}x · Home/Away ${prop.contextMeta.homeMult}x · Starter ${prop.contextMeta.starterMult}x · Inj/Usage ${((Number.isFinite(Number(prop.contextMeta.injMult)) ? Number(prop.contextMeta.injMult) : 1) * (Number.isFinite(Number(prop.contextMeta.usageBoost)) ? Number(prop.contextMeta.usageBoost) : 1)).toFixed(3)}x</div>` : ""}
      ${prop.sgpCopula ? `<div class="rounded-lg border border-[#2F3139] bg-slate-950/60 p-2.5 text-[11px] text-slate-300 tabular-nums"><span class="font-semibold text-sky-300">Same-game copula (group context):</span> ${escapeHtml((typeof globalThis !== "undefined" && globalThis.PickAttribution && typeof globalThis.PickAttribution.formatCopulaSummary === "function") ? globalThis.PickAttribution.formatCopulaSummary(prop.sgpCopula) : "summary unavailable")}</div>` : ""}
      ${bars ? `<div><div class="mb-1.5 font-semibold text-slate-300">ESPN Game Log Samples (vs ${escapeHtml(lineLabel)}):</div><div class="flex flex-wrap gap-1.5">${bars}</div></div>` : `<div class="text-[11px] text-slate-400">Click Sync Stats to pull live ESPN game log.</div>`}
    `;
    _openModal(propModal);
    applyDashboardLanguage(state.lang);
  };

  const updatePpProgress = (pct, phaseText) => {
    const wrap = document.getElementById("ppProgressWrap");
    const floatWrap = document.getElementById("ppFloatingProgress");
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (wrap && !state.ppImportHideBar) wrap.classList.remove("hidden");
    if (document.getElementById("ppProgressBar")) document.getElementById("ppProgressBar").style.width = `${clamped}%`;
    if (document.getElementById("ppProgressPct")) document.getElementById("ppProgressPct").textContent = `${clamped}%`;
    if (document.getElementById("ppProgressPhase")) document.getElementById("ppProgressPhase").textContent = phaseText;
    if (floatWrap && ppModal.classList.contains("hidden") && !state.ppImportHideBar) floatWrap.classList.remove("hidden");
    if (document.getElementById("ppFloatBar")) document.getElementById("ppFloatBar").style.width = `${clamped}%`;
    if (document.getElementById("ppFloatPct")) document.getElementById("ppFloatPct").textContent = `${clamped}%`;
    if (document.getElementById("ppFloatPhase")) document.getElementById("ppFloatPhase").textContent = phaseText;
  };

  const ingestPrizePicksRaw = async (rawJson, sourceLabel) => {
    const fb = document.getElementById("ppFeedback");
    if (!state.dataSettings.enablePrizePicks) {
      if (fb) fb.textContent = "PrizePicks import is disabled in Data Providers settings.";
      return;
    }
    const period = document.getElementById("ppPeriodSelect")?.value || "FULL";
    state.ppImportHideBar = false;
    updatePpProgress(5, "Starting PrizePicks import...");
    let parsed = [];
    try {
      parsed = await parsePrizePicksProjectionsAsync(rawJson, period, updatePpProgress);
    } catch (err) {
      updatePpProgress(100, "Import failed.");
      if (fb) fb.textContent = `PrizePicks parse error: ${err?.message || err}`;
      logTerminal("WARN", `${sourceLabel}: PrizePicks parse error: ${err?.message || err}`, "warn");
      return;
    }
    if (!parsed.length) {
      updatePpProgress(100, "No projections found.");
      fb.textContent = "Valid JSON, but no PrizePicks projections found (expected { data, included }).";
      logTerminal("WARN", `${sourceLabel}: 0 PrizePicks projections parsed.`, "warn");
      return;
    }
    parsed = parsed.map(p => ({ ...p, importedPp: true, quoteTs: Date.now() }));
    updatePpProgress(84, `Evaluating ${parsed.length.toLocaleString()} props...`);
    await new Promise(r => setTimeout(r, 0));
    propsStore.setProps(dedupePropsList([...parsed, ...propsStore.getProps()]));
    evaluateAllProps();
    updatePpProgress(94, "Updating feature store & IndexedDB...");
    await new Promise(r => setTimeout(r, 0));
    buildTeamAndPropFeatureStore(state.scores, propsStore.getProps());
    saveDataCache();
    state.filters.propBook = "PrizePicks";
    document.getElementById("filterPropBook").value = "PrizePicks";
    state.filters.propMarket = "ALL";
    state.propsPage = 1;
    updatePpProgress(100, `Imported ${parsed.length.toLocaleString()} projections!`);
    logTerminal("PARSE", `${sourceLabel}: imported ${parsed.length} PrizePicks projections (${period}) into IndexedDB cache.`);
    fb.textContent = `Imported ${parsed.length.toLocaleString()} PrizePicks projections into cache!`;
    renderAll();
    setTimeout(() => {
      document.getElementById("ppFloatingProgress")?.classList.add("hidden");
    }, 1800);
    refreshAllTrackedPlayers(parsed, 24).catch(() => {});
  };

    _setupModalA11y();
    return Object.freeze({
      openOddsModalForGameId,
      openPropModalById,
      ingestPrizePicksRaw,
      getActiveOddsModalGameId,
      setActiveOddsModalGameId
    });
  }

  return Object.freeze({ createModalTools });
});
