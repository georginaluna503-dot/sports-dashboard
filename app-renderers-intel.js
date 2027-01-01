// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * app-renderers-intel.js — Intelligence Tab Renderers (UMD)
 *
 * Developer Notes:
 * - Renders the Intelligence tab sections: market microstructure (book
 *   leadership, de-vig calibration, cross-market conflicts), model governance
 *   (champion/challenger shadow tests, reliability gates), live win-prob
 *   edge, watchlist & alerts, pick attribution, prop correlations and archive
 *   retention/quota controls.
 * - Read-only renderer: mutations (watch toggle, fetch, prune, import) live
 *   in app-ui-intel.js.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./renderer-core.js"));
  else root.AppRenderersIntel = factory(root.RendererCore);
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(core) {
  "use strict";
  const { getState, getQE, escapeHtml, setText, setHtml } = core || {};
  const g = (name) => {
    try {
      if (typeof globalThis !== "undefined" && globalThis[name]) return globalThis[name];
      if (typeof window !== "undefined" && window[name]) return window[name];
    } catch (_) {}
    return null;
  };
  const esc = (v) => (typeof escapeHtml === "function" ? escapeHtml(String(v ?? "")) : String(v ?? ""));
  const num = (v) => { if (v === null || v === undefined || v === "" || typeof v === "boolean") return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
  const fmtPct = (v, digits = 1, signed = false) => { const n = num(v); if (n === null) return "—"; return `${signed && n >= 0 ? "+" : ""}${n.toFixed(digits)}%`; };
  const fmtProb = (v, digits = 1) => { const n = num(v); return n === null ? "—" : `${(n * 100).toFixed(digits)}%`; };
  const badge = (txt, tone) => {
    const cls = tone === "good" ? "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/30"
      : tone === "bad" ? "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/30"
        : tone === "warn" ? "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/30"
          : "bg-slate-800 text-slate-300";
    return `<span class="inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${cls}">${esc(txt)}</span>`;
  };
  const card = (title, sub, body) => `<div class="rounded-2xl border border-[#2F3139] bg-[#1E1F25] p-4"><div class="mb-2"><h3 class="text-sm font-semibold text-white">${esc(title)}</h3>${sub ? `<p class="mt-0.5 text-xs text-slate-400">${esc(sub)}</p>` : ""}</div>${body}</div>`;
  const table = (headers, rows, emptyText, align = []) => rows.length
    ? `<div class="overflow-x-auto"><table class="w-full text-left text-xs"><thead class="border-b border-[#2F3139] text-[10px] uppercase text-slate-400"><tr>${headers.map((h, i) => `<th class="px-2 py-1.5 ${align[i] || ""}">${esc(h)}</th>`).join("")}</tr></thead><tbody class="divide-y divide-slate-800/60 tabular-nums">${rows.map(r => `<tr class="hover:bg-slate-800/30">${r.map((c, i) => `<td class="px-2 py-2 ${align[i] || ""}">${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`
    : `<div class="rounded-lg border border-dashed border-slate-700 px-3 py-4 text-center text-xs text-slate-400">${esc(emptyText)}</div>`;

  const SECTION_KEYS = ["market", "models", "live", "watchlist", "explain", "props", "archive", "forward"];
  const SECTION_IDS = { market: "intelSectionMarket", models: "intelSectionModels", live: "intelSectionLive", watchlist: "intelSectionWatchlist", explain: "intelSectionExplain", props: "intelSectionProps", archive: "intelSectionArchive", forward: "intelSectionForward" };

  function renderMarket(state) {
    const AA = g("ArchiveAnalytics");
    const U = g("Uncertainty");
    if (!AA) { setHtml("intelLeadershipBox", card("Market Microstructure", "", `<div class="text-xs text-amber-300">archive-analytics.js is not loaded.</div>`)); return; }
    const records = Array.isArray(state._archiveRecords) ? state._archiveRecords : [];
    const analytics = state.intelAnalytics || {};
    let profile = analytics.profile || (typeof AA.getActiveProfile === "function" ? AA.getActiveProfile() : null);
    let leadership = analytics.leadership || (typeof AA.getActiveLeadership === "function" ? AA.getActiveLeadership() : null);
    if ((!profile || !leadership) && records.length) {
      try {
        profile = profile || AA.fitDevigProfile(records);
        leadership = leadership || AA.computeBookLeadership(records);
      } catch (_) {}
    }
    const minEvents = leadership?.thresholds?.minEvents ?? 8;
    const attributed = (name) => typeof AA.isAttributedBook === "function" ? AA.isAttributedBook(name) : !/^(?:unspecified(?:\s+book)?|unknown(?:\s+book)?|unattributed|null|undefined|none|n\/a|na|-|—)$/i.test(String(name ?? "").trim());
    const books = (Array.isArray(leadership?.books) ? leadership.books : []).filter(b => attributed(b && b.book));
    const leaderBody = table(
      ["Book", "Quotes / Events", "Lead %", "Follow %", "Close Agree %", "Weight", "Tier"],
      books.slice(0, 16).map(b => [
        `<span class="font-semibold text-white">${esc(b.book)}</span>`,
        `${Number(b.quotes) || 0} / ${Number(b.events) || 0}`,
        b.leadRate === null ? "—" : `${(b.leadRate * 100).toFixed(0)}% (${b.leadMoves}/${b.transitions})`,
        b.followRate === null ? "—" : `${(b.followRate * 100).toFixed(0)}%`,
        b.closingAgreeRate === null ? "—" : `${(b.closingAgreeRate * 100).toFixed(0)}% (${b.closingMoves})`,
        `<span class="font-semibold ${b.weight > 1.02 ? "text-emerald-300" : (b.weight < 0.98 ? "text-rose-300" : "text-slate-200")}">${Number(b.weight).toFixed(2)}×</span>`,
        badge(b.tier, b.tier === "LEADER" ? "good" : (b.tier === "FOLLOWER" ? "bad" : (b.tier === "UNRATED" ? "warn" : "")))
      ]),
      `No book leadership data yet. Archive snapshots with ≥${minEvents} events and open to close pairs are required.`,
      ["", "text-right", "text-right", "text-right", "text-right", "text-right", "text-right"]
    );
    const serverTransitions = Number(state.sharpFeed?.transitionCount);
    const serverNote = Number.isFinite(serverTransitions) && serverTransitions > 0 ? ` Server Pinnacle feed logs ${serverTransitions.toLocaleString("en-US")} single-book transitions; they do not identify a leading book and are not used here.` : "";
    setHtml("intelLeadershipBox", card(
      "Book Leadership & Consensus Weights",
      `Who moves first in local multi-book archived snapshots and who closes toward consensus. Shrunk to neutral 0.5, weight = 2×shrunk (0.50–2.00). Reliable requires ≥${minEvents} events, ≥10 quotes and ≥3 moves. ${leadership ? `Local archive only: ${leadership.eventCount || 0} events · ${leadership.transitionCount || 0} transitions · ${leadership.openCloseEventCount || 0} open to close events.` : ""}${serverNote}`,
      `${leaderBody}<p class="mt-2 text-[11px] text-slate-400">Neutral weight is 1.00×. Weights feed multi-book consensus only for leadership-scored books; others stay at 1.00×. This is an observational proxy, not causal proof of sharpness.</p>`
    ));

    const devigRows = [];
    if (profile) {
      if (profile.global) devigRows.push({ group: "GLOBAL", label: "All archived quotes", ...profile.global });
      for (const [k, e] of Object.entries(profile.books || {})) { if (!attributed(e.label || k)) continue; devigRows.push({ group: "BOOK", label: e.label || k, ...e }); }
      const leagueRows = Object.entries(profile.leagues || {}).map(([k, e]) => { const parts = String(k).split("|"); return { group: "LEAGUE", label: String(e.label || parts.slice(1).join(" · ") || k), sport: parts[0] || "", ...e }; });
      const leagueCounts = new Map();
      for (const r of leagueRows) leagueCounts.set(r.label, (leagueCounts.get(r.label) || 0) + 1);
      for (const r of leagueRows) {
        if ((leagueCounts.get(r.label) || 0) > 1 && r.sport) r.label = `${r.label} (${r.sport})`;
        devigRows.push(r);
      }
    }
    const devigBody = table(
      ["Group", "Name", "Quotes", "Power k", "Mean Hold", "Median Hold", "Gate"],
      devigRows.slice(0, 20).map(r => [
        badge(r.group, r.group === "GLOBAL" ? "" : (r.group === "BOOK" ? "good" : "warn")),
        `<span class="whitespace-nowrap font-semibold text-white">${esc(r.label)}</span>`,
        String(r.samples ?? 0),
        num(r.powerK) !== null ? Number(r.powerK).toFixed(3) : "—",
        fmtPct(r.meanHold, 2),
        fmtPct(r.medianHold, 2),
        (num(r.meanHold) !== null && num(r.meanHold) <= 0) ? badge("INVALID", "bad") : badge(r.reliable ? "PASS" : "SMALL", r.reliable ? "good" : "warn")
      ]),
      "No de-vig calibration yet. Sync or import archived odds to fit book/league power curves.",
      ["", "", "text-right", "text-right", "text-right", "text-right", "text-right"]
    );
    setHtml("intelDevigBox", card(
      "Per-Book / League De-vig & Hold Calibration",
      `Empirical power de-vig solved by bisection per group (min ${profile?.minSamples ?? 20} quotes). Lookup order: book and league, then league, then book, then global, then standard no-vig fallback.`,
      `${devigBody}<p class="mt-2 text-[11px] text-slate-400">Mean/median hold is overround in percent. Groups below the sample gate are shown but never applied; the engine falls back to standard no-vig.</p>`
    ));

    let report = null;
    try { report = AA.buildCrossMarketReport(state.scores || [], state.props || [], { nowMs: Date.now() }); } catch (_) { report = null; }
    const conflicts = Array.isArray(report?.conflicts) ? report.conflicts : [];
    const conflictRows = conflicts.slice(0, 25).map(c => [
      badge(String(c.severity || "info").toUpperCase(), c.severity === "error" ? "bad" : (c.severity === "warn" ? "warn" : "")),
      `<span class="font-mono text-[10px] text-slate-300">${esc(c.code || "")}</span>`,
      `<span class="text-slate-300">${esc(c.message || "")}</span>`,
      esc(c.matchup || c.player || c.league || "")
    ]);
    setHtml("intelConflictsBox", card(
      "Cross-Market Conflict Detector",
      `Checks ML hold, ML and spread consistency, total plausibility, implied team totals, multi-book dispersion and prop line/hold conflicts. ${report ? `${report.gamesChecked} games · ${report.propsChecked} props · ${report.errorCount} errors · ${report.warnCount} warnings · ${report.infoCount} info` : ""}`,
      `${conflicts.length ? table(["Sev", "Code", "Finding", "Game / Player"], conflictRows, "") : `<div class="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-3 text-xs text-emerald-300">No cross-market conflicts found in the current pregame feed.</div>`}<p class="mt-2 text-[11px] text-slate-400">Heuristic review cues only — a flag is not proof of an error or an arbitrage opportunity.</p>`
    ));
  }

  function renderModels(state) {
    const MG = g("ModelGovernance");
    const U = g("Uncertainty");
    if (!MG) { setHtml("intelShadowBox", card("Champion / Challenger Shadow Testing", "", `<div class="text-xs text-amber-300">model-governance.js is not loaded.</div>`)); return; }
    let bt = state.backtestResults;
    const EHO = g("EspnHistoricalOdds");
    const sigNow = typeof core.getCurrentBacktestSignature === "function" ? core.getCurrentBacktestSignature() : null;
    const btStale = Boolean(
      !bt || !Array.isArray(bt.evaluatedGames) ||
      (bt.datasetSource === "state.scores" && (!bt.datasetSignature || (sigNow && bt.datasetSignature !== sigNow)))
    );
    if (btStale && EHO && typeof EHO.runEspnWalkForwardBacktest === "function" && Array.isArray(state.scores) && state.scores.length) {
      try {
        const minEdgeEl = typeof document !== "undefined" ? document.getElementById("selectBacktestMinEdge") : null;
        const minEdge = Number(minEdgeEl && minEdgeEl.value !== "" ? minEdgeEl.value : 2);
        const fresh = EHO.runEspnWalkForwardBacktest(state.scores, Number.isFinite(minEdge) ? minEdge : 2);
        if (fresh && fresh.totalGames > 0) {
          state.backtestResults = fresh;
          bt = fresh;
        }
      } catch (_) {}
    }
    const btRows = typeof MG.rowsFromBacktest === "function" ? MG.rowsFromBacktest(bt) : [];
    let rows = btRows;
    let rowSource = "backtest";
    if (!rows.length && typeof MG.rowsFromLiveState === "function") {
      rows = MG.rowsFromLiveState(state);
      rowSource = rows.length ? "live-archive" : "none";
    }
    const hasRows = rows.length > 0;
    if (hasRows) {
      const rowSig = typeof MG.rowsSignature === "function" ? MG.rowsSignature(rows) : `${rows.length}:${rows[0]?.startTimestamp || 0}:${rows[rows.length - 1]?.startTimestamp || 0}`;
      const sig = `${rowSource}:${rowSig}:${bt && bt.datasetSignature ? bt.datasetSignature : ""}`;
      if (!state.intelShadowResult || state.intelShadowResult.__sig !== sig) {
        try {
          const res = MG.runShadowChallenge(rows);
          res.__sig = sig;
          res.__source = rowSource;
          state.intelShadowResult = res;
        } catch (err) {
          state.intelShadowResult = { error: String(err?.message || err), __sig: sig, __source: rowSource };
        }
      }
    }
    const res = hasRows ? state.intelShadowResult : null;
    let shadowHtml = "";
    if (!hasRows) {
      shadowHtml = `<div class="mb-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">No shadow dataset yet. Shadow testing falls back to completed recap / odds-archive games with a saved pregame model probability and market price, or run the ESPN walk-forward backtest when no live snapshots exist.</div>
        <button id="btnRunShadowEval" type="button" class="rounded-full border border-sky-500/40 bg-sky-500/15 px-3 py-1.5 text-xs font-semibold text-sky-300 hover:bg-sky-500/25">Run ESPN Backtest + Shadow Challenge</button>
        <div id="intelModelsStatus" class="mt-2 text-xs text-slate-400"></div>`;
    } else if (res && res.error) {
      shadowHtml = `<div class="text-xs text-rose-300">Shadow evaluation failed: ${esc(res.error)}</div>`;
    } else if (res) {
      const inc = res.incumbent;
      const allRows = [inc, ...(res.candidates || [])].map(c => {
        const m = c.metrics || {}, pa = c.paired || {};
        const gate = c.gate || {};
        const isInc = c.id === "incumbent";
        return [
          `<span class="font-semibold text-white">${esc(c.label || c.id)}</span>${isInc ? ` ${badge("INCUMBENT", "")}` : (res.promotion && res.promotion.championId === c.id ? ` ${badge("SHADOW LEADER", "good")}` : "")}`,
          isInc ? "—" : (num(pa.meanImprovement) !== null ? Number(pa.meanImprovement).toFixed(4) : "—"),
          isInc ? "—" : (num(pa.pValue) !== null ? Number(pa.pValue).toFixed(4) : "—"),
          isInc ? "—" : (num(c.qValue) !== null ? Number(c.qValue).toFixed(4) : "—"),
          m.logLoss !== null && m.logLoss !== undefined ? Number(m.logLoss).toFixed(4) : "—",
          m.brier !== null && m.brier !== undefined ? Number(m.brier).toFixed(4) : "—",
          m.ece !== null && m.ece !== undefined ? `${(Number(m.ece) * 100).toFixed(1)}%` : "—",
          isInc ? badge("BASELINE", "") : badge(gate.passed ? "PASS" : "HOLD", gate.passed ? "good" : "warn")
        ];
      });
      const promo = res.promotion || {};
      const pg = res.paperGate || {};
      const pgReasons = Array.isArray(pg.reasons) && pg.reasons.length ? pg.reasons.join("; ") : "Out-of-sample log-loss and sharp-CLV 95% CIs are above zero.";
      const paperTxt = pg.eligible
        ? `<div class="mb-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-[11px] text-emerald-200"><strong>PAPER GATE ELIGIBLE (manual paper review only):</strong> modelWeight ${esc((pg.modelWeightRange || [0, 0.15]).join("–"))}, Kelly paper mode. ${esc(pgReasons)}</div>`
        : `<div class="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"><strong>PAPER MODE LOCKED:</strong> modelWeight ${esc((pg.modelWeightRange || [0, 0.15]).join("–"))}, Kelly paper. ${esc(pgReasons)}</div>`;
      const segs = Array.isArray(res.segments) ? res.segments.slice(0, 12) : [];
      const segTotal = Array.isArray(res.segments) ? res.segments.length : 0;
      const segRows = segs.map(s => {
        const im = (s.incumbent && s.incumbent.metrics) || {}, cm = (s.candidate && s.candidate.metrics) || {};
        const pa = s.paired || {}, ci = Array.isArray(pa.ci95) ? pa.ci95 : [null, null];
        const clv = (s.paperGate && s.paperGate.sharpClv) || {};
        const ciTxt = ci[0] !== null && ci[0] !== undefined ? `${num(ci[0])} to ${num(ci[1])}` : "—";
        return [
          `<span class="font-semibold text-white">${esc(s.league)}</span> <span class="text-[10px] uppercase text-slate-500">${esc(s.sport)}</span>`,
          esc(s.market || "moneyline"),
          esc(s.rows),
          num(im.logLoss) !== null ? Number(im.logLoss).toFixed(4) : "—",
          num(cm.logLoss) !== null ? Number(cm.logLoss).toFixed(4) : "—",
          ciTxt,
          clv.n ? `${num(clv.meanPct)}% (${num(clv.ciLowPct)} to ${num(clv.ciHighPct)})` : "—",
          s.paperGate && s.paperGate.eligible ? badge("PAPER OK", "good") : badge("HOLD", "warn")
        ];
      });
      const segHtml = segs.length
        ? `<div class="mt-3"><div class="mb-1 text-xs font-semibold text-slate-300">One league / market at a time (no pooled edge)</div>${table(["League", "Market", "Rows", "Inc. LL", "Cand. LL", "ΔLL 95% CI", "Sharp CLV 95% CI", "Paper gate"], segRows, "", ["", "", "text-right", "text-right", "text-right", "text-right", "text-right", "text-right"])}<p class="mt-1 text-[11px] text-slate-400">Showing top ${segs.length} of ${segTotal} league/market segments by rows. Each segment fits on its own chronological train split, uses the same 200/60 sample floor and cross-segment BH-FDR control, and needs a sharp-CLV 95% CI strictly above zero before paper review.</p></div>`
        : `<div class="mt-3 text-[11px] text-slate-400">No league/market segment has enough paired rows (min 20) yet for separate evaluation.</div>`;
      const pairedShown = Number.isFinite(Number(res.totalRows)) ? Number(res.totalRows) : rows.filter(r => r && r.marketHomeProb !== null && r.modelHomeProb !== null).length;
      const rejectedSamples = Array.isArray(res.rejectionSamples) ? res.rejectionSamples : [];
      const rejectedHtml = rejectedSamples.length
        ? `<div class="mb-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200"><span class="font-semibold">Dropped row reasons (first ${rejectedSamples.length}):</span> ${rejectedSamples.map(s => `row #${s.index}${s.id ? ` (${esc(s.id)})` : ""}: ${esc(s.reason)}`).join(" · ")}</div>`
        : "";
      const bias = res.biasAudit || null;
      const fmtBias = (b) => (b && b.n ? `${Number(b.mean) >= 0 ? "+" : ""}${Number(b.mean).toFixed(4)} (n=${b.n})` : "—");
      const biasHtml = bias
        ? `<div class="mb-2 text-[11px] text-slate-400" data-bias-audit="1">Raw pre-calibration mean(p_model − y): overall ${fmtBias(bias.overall)} · home win ${fmtBias(bias.byOutcome && bias.byOutcome.homeWin)} · away win ${fmtBias(bias.byOutcome && bias.byOutcome.awayWin)} · neutral-site ${fmtBias(bias.byVenue && bias.byVenue.neutral)} · home/away venue ${fmtBias(bias.byVenue && bias.byVenue.homeAway)}. By sport: ${Object.entries(bias.bySport || {}).map(([sp, b]) => `${esc(sp)} ${fmtBias(b.overall)}`).join(" · ") || "—"}.</div>`
        : "";
      const sharpPairedGames = bt && Number.isFinite(Number(bt.sharpPairedGames)) ? Number(bt.sharpPairedGames) : null;
      const sharpCi = bt && Array.isArray(bt.sharpPairedBrierCi95) ? bt.sharpPairedBrierCi95 : null;
      const sharpBackfill = sharpPairedGames !== null
        ? ` · ${sharpPairedGames} Pinnacle-close paired${sharpCi && sharpCi[0] !== null && sharpCi[1] !== null ? ` (Brier Δ 95% CI ${num(sharpCi[0])} to ${num(sharpCi[1])}, LL Δ 95% CI ${num((bt.sharpPairedLogLossCi95 || [])[0])} to ${num((bt.sharpPairedLogLossCi95 || [])[1])})` : ""}`
        : "";
      shadowHtml = `<div class="mb-2 text-[11px] text-slate-400">Labeled rows source: <span class="font-semibold text-slate-300">${rowSource === "backtest" ? "ESPN backtest" : "completed live/recap + odds-archive snapshots"}</span> · ${pairedShown} paired games${sharpBackfill}${res.skippedUnpairedRows ? ` · ${res.skippedUnpairedRows} unpaired skipped` : ""}${res.skippedRejectedRows ? ` · ${res.skippedRejectedRows} dropped before pairing` : ""}${rowSource === "backtest" && bt && Number.isFinite(Number(bt.totalGames)) ? ` · ${bt.totalGames} completed games` : ""}.</div>
        ${rejectedHtml}
        ${biasHtml}
        <div class="mb-3 rounded-lg border ${promo.promote ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200" : "border-amber-500/30 bg-amber-500/10 text-amber-200"} px-3 py-2 text-xs"><span class="font-semibold">${promo.promote ? "Shadow promotion suggested (manual review required):" : "Hold — no automatic promotion:"}</span> ${esc(promo.reason || "")}</div>
        ${paperTxt}
        ${table(["Candidate", "Δ Log-Loss vs Inc.", "p", "FDR q", "Holdout LL", "Brier", "ECE (shadow holdout)", "Gate"], allRows, "", ["", "text-right", "text-right", "text-right", "text-right", "text-right", "text-right", "text-right"])}
        <div class="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
          <span>Rows: ${res.totalRows} total · ${res.trainRows} train · ${res.holdoutRows} holdout (70/30 chronological).</span>
          <span>Gates: log-loss beat, paired improvement &gt; 0, BH-FDR q ≤ ${res.alpha}, ECE ≤ ${(Number(res.eceMax) * 100).toFixed(1)}%, min 200 games / 60 holdout.</span>
          <button id="btnRunShadowEval" type="button" class="rounded-full border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25">Re-run</button>
          <span id="intelModelsStatus" class="text-slate-400"></span>
        </div>
        ${segHtml}
        <p class="mt-2 text-[11px] text-slate-400">Shadow evaluation only. The residual candidate uses the de-vigged sharp probability as prior, learns outcome − market residuals, and refits Platt calibration per sport/league. Production blend weights are never changed automatically; paper mode stays locked until out-of-sample log-loss and sharp-CLV 95% CIs are strictly above zero.</p>`;
    }
    setHtml("intelShadowBox", card("Champion / Challenger Shadow Testing", "League/market shadow evaluation compares a residual-on-sharp-prior candidate against the incumbent on untouched chronological holdout rows with paired log-loss tests and BH-FDR control. Nothing is promoted automatically.", shadowHtml));

    let relHtml = "";
    if (!bt || !bt.totalGames) {
      relHtml = `<div class="rounded-lg border border-dashed border-slate-700 px-3 py-4 text-center text-xs text-slate-400">No backtest metrics yet. Run the shadow challenge or the Lab backtest.</div>`;
    } else {
      const ci = Array.isArray(bt.roiCi95) ? bt.roiCi95 : null;
      const ciMean = ci && ci.every(v => num(v) !== null) ? (ci[0] + ci[1]) / 2 * 100 : null;
      const ciHalf = ci && ci.every(v => num(v) !== null) ? (ci[1] - ci[0]) / 2 * 100 : null;
      const gate = bt.sampleGate || { passed: false, minGames: 200, minBets: 30, games: bt.totalGames || 0, bets: bt.bets || 0 };
      const settledGate = U ? U.sampleGate(bt.bets || 0, gate.minBets || 100, { powerGate: gate.powerGate || null }) : { passed: Boolean(gate.passed), text: `${bt.bets || 0}` };
      const gameGate = U ? U.sampleGate(bt.totalGames || 0, gate.minGames || 200) : { passed: Boolean(gate.passed), text: `${bt.totalGames || 0}` };
      relHtml = `<div class="grid gap-3 sm:grid-cols-3">
        <div class="rounded-xl border border-[#2F3139] bg-slate-950/50 p-3"><div class="text-[10px] uppercase tracking-wider text-slate-400">Game Sample Gate</div><div class="mt-1 text-sm font-bold ${gameGate.passed ? "text-emerald-300" : "text-amber-300"}">${esc(gameGate.text)}</div><div class="text-[11px] text-slate-400">Walk-forward games</div></div>
        <div class="rounded-xl border border-[#2F3139] bg-slate-950/50 p-3"><div class="text-[10px] uppercase tracking-wider text-slate-400">Bet Sample Gate</div><div class="mt-1 text-sm font-bold ${settledGate.passed ? "text-emerald-300" : "text-amber-300"}">${esc(settledGate.text)}</div><div class="text-[11px] text-slate-400">Graded +EV bets</div></div>
        <div class="rounded-xl border border-[#2F3139] bg-slate-950/50 p-3"><div class="text-[10px] uppercase tracking-wider text-slate-400">ROI 95% CI (unit-return t)</div><div class="mt-1 text-sm font-bold text-sky-300">${ciMean !== null ? `${ciMean >= 0 ? "+" : ""}${ciMean.toFixed(1)}% ±${ciHalf.toFixed(1)}%` : "—"}</div><div class="text-[11px] text-slate-400">${ciMean !== null ? "Mean ROI ± half-width" : "Need ≥3 bets"}</div></div>
      </div>
      <p class="mt-2 text-[11px] text-slate-400">Overall gate: ${gate.passed ? "PASS" : "SMALL SAMPLE"} (${gate.games || bt.totalGames || 0}/${gate.minGames || 200} games, ${gate.bets || bt.bets || 0}/${gate.minBets || 100} bets${gate.powerGate ? `, ROI power ${gate.powerGate.passed ? "PASS" : "FAIL"}: ${esc(gate.powerGate.text || "")}` : ""}). League rows need 30 games & 10 bets; props need 30 held-out samples. Bands are frequentist approximations, not guarantees.</p>`;
    }
    setHtml("intelReliabilityBox", card("Reliability Gates & Uncertainty Bands", "Sample-size gates and confidence bands used across the dashboard.", relHtml));

    try {
      const AA = g("ArchiveAnalytics");
      const QE = g("QuantEngine");
      const records = Array.isArray(state._archiveRecords) ? state._archiveRecords : [];
      const drift = AA && typeof AA.computeOpenCloseDrift === "function" ? AA.computeOpenCloseDrift(records) : null;
      const glicko2 = QE && QE.ratingStore && QE.ratingStore.calibration ? QE.ratingStore.calibration.glicko2 : null;
      const gbdtOffShadow = hasRows && typeof MG.evaluateGbdtOffShadow === "function" ? MG.evaluateGbdtOffShadow(rows) : null;
      const bench = typeof MG.benchmarkExternalModels === "function" ? MG.benchmarkExternalModels({
        games: state.scores || [], betBetterPredictions: state.betBetterPredictions || [],
        archiveRecords: records, shadowResult: res, glicko2, gbdtOffShadow
      }) : null;
      const driftRows = drift ? drift.bySportBook.slice(0, 12).map(r => [
        `<span class="font-semibold text-white">${esc(r.book)}</span>`,
        `<span class="text-[10px] uppercase text-slate-500">${esc(r.sport)}</span>`,
        String(r.events),
        `${Number(r.meanDrift) >= 0 ? "+" : ""}${(Number(r.meanDrift) * 100).toFixed(2)}%`,
        `${(Number(r.meanAbsDrift) * 100).toFixed(2)}%`
      ]) : [];
      const driftTxt = drift
        ? `${table(["Book", "Sport", "Pairs", "Mean drift (close−open)", "Mean |drift|"], driftRows, "No book open to close pairs with pregame prices yet.", ["", "", "text-right", "text-right", "text-right"])}<p class="mt-1 text-[11px] text-slate-400">${drift.openCloseEvents.toLocaleString("en-US")} local open to close events · ${drift.pairCount.toLocaleString("en-US")} book pairs. Read-only calibration drift diagnostic; live/in-play books and unattributed quotes are excluded.</p>`
        : `<div class="text-xs text-slate-400">Archive drift analytics are not loaded.</div>`;
      const benchRows = bench ? [
        [`<span class="font-semibold text-white">${esc(bench.incumbent.label)}</span> ${badge("INCUMBENT", "")}`,
          "—", fmtProb(bench.incumbent.accuracy), num(bench.incumbent.brier) !== null ? Number(bench.incumbent.brier).toFixed(4) : "—", num(bench.incumbent.logLoss) !== null ? Number(bench.incumbent.logLoss).toFixed(4) : "—", "—", "—"],
        ...bench.rows.map(r => [
          `<span class="font-semibold text-white">${esc(r.label)}</span> ${badge("SHADOW", "")}${r.note ? ` <span class="text-[10px] text-slate-500">${esc(r.note)}</span>` : ""}`,
          r.sampleCount !== null && r.sampleCount !== undefined ? String(r.sampleCount) : "—",
          num(r.accuracy) !== null ? fmtProb(r.accuracy) : "—",
          num(r.brier) !== null ? Number(r.brier).toFixed(4) : "—",
          num(r.logLoss) !== null ? Number(r.logLoss).toFixed(4) : "—",
          num(r.ece) !== null && r.ece !== undefined ? `${(Number(r.ece) * 100).toFixed(1)}%` : "—",
          num(r.accuracyDelta) !== null ? `${Number(r.accuracyDelta) >= 0 ? "+" : ""}${(Number(r.accuracyDelta) * 100).toFixed(1)} pts` : "—"
        ])
      ] : [];
      const benchTxt = bench
        ? `${table(["Challenger", "N", "Accuracy", "Brier", "Log-Loss", "ECE (benchmark subset)", "Accuracy vs Glicko-2"], benchRows, "No benchmark rows yet.", ["", "text-right", "text-right", "text-right", "text-right", "text-right", "text-right"])}<p class="mt-1 text-[11px] text-slate-400">Read-only shadow benchmarks. Market Anchor (10% model), hierarchical L2 temperature, lean Pinnacle-prior residual (rest/B2B + steam) and GBDT-off (Glicko-2 + MOV-Elo only) are tracked for review only. Nothing is promoted automatically; paper mode stays locked.</p>`
        : `<div class="text-xs text-slate-400">Benchmark module unavailable.</div>`;
      const disc = state.marketDiscrepancyClv && Number(state.marketDiscrepancyClv.n) > 0
        ? `<div class="mt-3 rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-100" data-market-discrepancy-clv="1"><strong>Top-down soft-line CLV (separate from rating model):</strong> n=${Number(state.marketDiscrepancyClv.n)} · mean CLV ${num(state.marketDiscrepancyClv.meanPct) !== null ? Number(state.marketDiscrepancyClv.meanPct).toFixed(2) : "—"}% · beat close ${num(state.marketDiscrepancyClv.beatClosePct) !== null ? Number(state.marketDiscrepancyClv.beatClosePct).toFixed(1) : "—"}%${Array.isArray(state.marketDiscrepancies) && state.marketDiscrepancies.length ? ` · ${state.marketDiscrepancies.length} logged opportunities` : ""}</div>`
        : "";
      setHtml("intelModelsDiagBox", card("Calibration Drift & Read-Only Shadow Challengers", "Open to close drift by book/sport plus orthogonal Brier and log-loss checks against the Glicko-2 incumbent.", `${benchTxt}${disc}<div class="mt-3"><div class="mb-1 text-xs font-semibold text-slate-300">Open to close calibration drift by book and sport</div>${driftTxt}</div>`));
    } catch (err) {
      setHtml("intelModelsDiagBox", card("Calibration Drift & Read-Only Shadow Challengers", "", `<div class="text-xs text-rose-300">Failed to render model diagnostics: ${esc(err?.message || err)}</div>`));
    }
  }

  function renderLive(state) {
    const LE = g("LiveEdge");
    if (!LE) { setHtml("intelLiveBox", card("Live Win Probability & In-Game Edge", "", `<div class="text-xs text-amber-300">live-edge.js is not loaded.</div>`)); return; }
    const games = Array.isArray(state.scores) ? state.scores : [];
    const edgeMap = state.liveEdgeByGame && typeof state.liveEdgeByGame === "object" ? state.liveEdgeByGame : {};
    const liveStatus = (g) => {
      if (!g || g.completed === true) return false;
      if (g.isLive === true || g.live === true) return true;
      const st = String(g.status || g.statusState || "").toUpperCase();
      return /IN.?PROGRESS|HALFTIME|LIVE|END OF|1ST|2ND|3RD|OT|Q[1-4]/.test(st) && !/FINAL|POSTPONED|CANCELED|SCHEDULED/.test(st);
    };
    const liveGames = games.filter(liveStatus);
    const ids = new Set([...liveGames.map(g2 => String(g2.id)), ...Object.keys(edgeMap)]);
    const gameById = new Map(games.map(g2 => [String(g2.id), g2]));
    const cards = [];
    for (const id of ids) {
      const game = gameById.get(id) || { id, away: "Away", home: "Home", league: "" };
      const snap = edgeMap[id];
      const title = `${game.away || "Away"} @ ${game.home || "Home"}`;
      if (!snap) {
        cards.push(`<div class="rounded-xl border border-[#2F3139] bg-slate-950/50 p-3"><div class="flex flex-wrap items-center justify-between gap-2"><div><div class="text-xs font-semibold text-white">${esc(title)}</div><div class="text-[11px] text-slate-400">${esc(game.league || "")} · ${esc(game.status || "Live")}</div></div><button type="button" data-live-edge-game-id="${esc(id)}" class="rounded-full border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25">Load Win-Prob Curve</button></div></div>`);
        continue;
      }
      if (snap.error) {
        cards.push(`<div class="rounded-xl border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-200"><div class="font-semibold text-white">${esc(title)}</div><div class="mt-1">${esc(snap.error)}</div><div class="mt-2"><button type="button" data-live-edge-game-id="${esc(id)}" class="rounded-full border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-[11px] font-semibold text-sky-300">Retry</button></div></div>`);
        continue;
      }
      const curve = Array.isArray(snap.curve) ? snap.curve : [];
      let svg = `<div class="rounded-lg border border-dashed border-slate-700 px-3 py-6 text-center text-[11px] text-slate-400">No win probability feed in the ESPN summary for this game.</div>`;
      if (curve.length) {
        const w = 320, h = 96, pad = 4;
        const pts = curve.map((pt, i) => {
          const x = curve.length === 1 ? w / 2 : pad + (i / (curve.length - 1)) * (w - pad * 2);
          const y = h - pad - Math.max(0, Math.min(1, Number(pt.homeWinProb) || 0)) * (h - pad * 2);
          return `${x.toFixed(1)},${y.toFixed(1)}`;
        }).join(" ");
        svg = `<svg viewBox="0 0 ${w} ${h}" class="h-24 w-full" role="img" aria-label="Live home win probability curve"><line x1="0" y1="${h / 2}" x2="${w}" y2="${h / 2}" stroke="#475569" stroke-width="0.7" stroke-dasharray="3 3"/><polyline fill="none" stroke="#38bdf8" stroke-width="2" stroke-linejoin="round" points="${pts}"/></svg>`;
      }
      const latest = snap.latest;
      const edge = snap.edge || {};
      const sideRow = (s) => `<tr><td class="px-2 py-1.5 font-semibold text-white">${esc(s.side)}</td><td class="px-2 py-1.5 text-right">${fmtProb(s.prob)}</td><td class="px-2 py-1.5 text-right">${fmtProb(s.marketProb)}</td><td class="px-2 py-1.5 text-right ${num(s.edgePct) >= 0 ? "text-emerald-300" : "text-rose-300"}">${fmtPct(s.edgePct, 1, true)}</td><td class="px-2 py-1.5 text-right ${num(s.evPct) >= 0 ? "text-emerald-300" : "text-rose-300"}">${fmtPct(s.evPct, 1, true)}</td><td class="px-2 py-1.5 text-right">${esc(s.odds ?? "—")}</td><td class="px-2 py-1.5 text-right">${badge(s.signal || "—", s.signal === "VALUE" ? "good" : (s.signal === "LEAN" ? "warn" : (s.signal === "STALE" ? "bad" : "")))}</td></tr>`;
      const edgeHtml = edge.hasModel && edge.hasMarket
        ? table(["Side", "Model", "Market No-Vig", "Edge", "EV", "Price", "Signal"], [sideRow(edge.home), sideRow(edge.away)], "", ["", "text-right", "text-right", "text-right", "text-right", "text-right", "text-right"])
        : `<div class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">${esc(edge.reason || "Live edge unavailable: need both win probability feed and live moneyline price.")}</div>`;
      const latestTxt = latest ? `${esc(latest.awayScore ?? "—")}–${esc(latest.homeScore ?? "—")}${latest.period ? ` · P${esc(latest.period)}` : ""}${latest.clock ? ` · ${esc(latest.clock)}` : ""}` : "—";
      const mkt = snap.market || {};
      const staleTxt = mkt.sourceQuoteAt ? (mkt.stale ? ` · STALE quote ${mkt.quoteAgeMs !== null ? Math.round(mkt.quoteAgeMs / 1000) + "s" : ""}` : ` · quote age ${mkt.quoteAgeMs !== null ? Math.round(mkt.quoteAgeMs / 1000) + "s" : "n/a"}`) : " · quote age n/a";
      cards.push(`<div class="rounded-xl border border-[#2F3139] bg-slate-950/50 p-3">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div><div class="text-xs font-semibold text-white">${esc(title)} <span class="ml-1 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${esc(game.league || "")}</span></div><div class="text-[11px] text-slate-400 tabular-nums">Latest: ${latestTxt} · Home win ${fmtProb(latest?.homeWinProb)}${snap.hasCurve ? ` · ${snap.curveCount} curve points` : ""}</div></div>
          <button type="button" data-live-edge-game-id="${esc(id)}" class="rounded-full border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/25">Refresh Curve</button>
        </div>
        <div class="mt-2 rounded-lg bg-slate-900/70 p-2">${svg}</div>
        <div class="mt-2 text-[11px] text-slate-400">${esc(snap.source || "ESPN")} · market: ${esc(mkt.book || "—")}${mkt.homeMl ? ` · ML ${esc(mkt.awayMl)} / ${esc(mkt.homeMl)}` : ""}${esc(staleTxt)}${edge.stale ? " · STALE — treat edge as unreliable" : ""}</div>
        <div class="mt-2">${edgeHtml}</div>
      </div>`);
    }
    const body = `${cards.length ? cards.join("") : `<div class="rounded-lg border border-dashed border-slate-700 px-3 py-5 text-center text-xs text-slate-400">No live games right now. Live win-probability curves load from ESPN summary winprobability data when a game is in progress.</div>`}
      <p class="mt-2 text-[11px] text-slate-400">Curve = ESPN win probability by play. Edge = model win probability minus de-vigged live moneyline. Live markets move fast; stale quotes are labelled and never treated as actionable.</p>`;
    setHtml("intelLiveBox", card("Live Win Probability & In-Game Edge", "ESPN win-probability curve vs de-vigged live moneyline. Nothing is fabricated when ESPN has no winprobability feed or no live price.", body));
  }

  function renderWatchlist(state) {
    const WA = g("WatchlistAlerts");
    if (!WA) { setHtml("intelWatchlistBox", card("Watchlist & Local Alerts", "", `<div class="text-xs text-amber-300">watchlist-alerts.js is not loaded.</div>`)); return; }
    let watchlist = Array.isArray(state.watchlist) ? state.watchlist : [];
    if (!watchlist.length) { try { watchlist = WA.loadWatchlist(); } catch (_) { watchlist = []; } }
    let alertsRes = null;
    if (Array.isArray(state._lastAlerts) && state._lastAlertCounts) {
      alertsRes = { alerts: state._lastAlerts, counts: state._lastAlertCounts, alertCount: state._lastAlerts.length };
    } else {
      alertsRes = WA.buildAlerts({
        watchlist, games: state.scores || [], props: state.props || [],
        evaluatedMarkets: state._lastEvaluatedMarkets || [], nowMs: Date.now()
      });
      state._lastAlerts = alertsRes.alerts;
      state._lastAlertCounts = alertsRes.counts;
    }
    const notifyOn = state.intelNotifyEnabled === true;
    let perm = "unsupported";
    try { perm = (typeof Notification !== "undefined" && Notification) ? String(Notification.permission || "default") : "unsupported"; } catch (_) {}
    const entryRows = watchlist.slice(0, 50).map(e => {
      const b = e.baseline || {};
      const baseTxt = e.kind === "game"
        ? `ML ${esc(b.homeMl ?? "—")}/${esc(b.awayMl ?? "—")} · spread ${esc(b.spread ?? "—")} · total ${esc(b.total ?? "—")}`
        : `line ${esc(b.line ?? "—")} · O ${esc(b.overOdds ?? "—")} / U ${esc(b.underOdds ?? "—")}`;
      const key = `${e.kind}:${e.id}`;
      return [
        badge(e.kind === "game" ? "GAME" : "PROP", e.kind === "game" ? "good" : "warn"),
        `<span class="font-semibold text-white">${esc(e.label || e.id)}</span><div class="text-[10px] text-slate-400">${esc(e.league || "")} · baseline: ${baseTxt}</div>`,
        `<button type="button" data-watch-remove-key="${esc(key)}" class="rounded border border-rose-500/40 px-1.5 py-0.5 text-[10px] font-semibold text-rose-300 hover:bg-rose-500/20">Remove</button>`
      ];
    });
    const alertRows = (alertsRes.alerts || []).slice(0, 30).map(a => [
      badge(String(a.severity || "info").toUpperCase(), a.severity === "error" ? "bad" : (a.severity === "warn" ? "warn" : "")),
      `<span class="font-semibold text-white">${esc(a.label || a.entryId)}</span>`,
      `<span class="text-slate-300">${esc(a.message)}</span>`,
      `<span class="font-mono text-[10px] text-slate-400">${esc(a.type)}</span>`
    ]);
    const body = `<div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
          <span>${watchlist.length} watched · alerts: ${badge(`${alertsRes.counts.warn} warn`, alertsRes.counts.warn ? "warn" : "")} ${badge(`${alertsRes.counts.info} info`, "")}</span>
          <button id="btnWatchClearAll" type="button" class="rounded-full border border-slate-700 px-2.5 py-1 text-[11px] font-semibold text-slate-300 hover:bg-slate-800">Clear Watchlist</button>
        </div>
        <label class="inline-flex items-center gap-2 text-[11px] text-slate-300"><input id="chkIntelNotify" type="checkbox" ${notifyOn ? "checked" : ""} ${perm === "unsupported" ? "disabled" : ""} class="h-3.5 w-3.5"> Browser alerts (warn only) <span class="text-slate-400">· permission: ${esc(perm)}</span></label>
      </div>
      <div class="mt-3">${table(["Kind", "Watched entry", ""], entryRows, "Watchlist is empty. Click Watch in a game odds modal or a prop modal to track line moves, stale quotes and model edges.", ["", "", "text-right"])}</div>
      <div class="mt-4"><div class="mb-1.5 text-[11px] font-semibold text-slate-300">Triggered alerts (${alertsRes.alertCount})</div>${alertRows.length ? table(["Sev", "Entry", "Alert", "Type"], alertRows, "") : `<div class="rounded-lg border border-dashed border-slate-700 px-3 py-3 text-center text-xs text-slate-400">No alerts triggered from the current feed.</div>`}</div>
      <p class="mt-2 text-[11px] text-slate-400">Rules: spread/total move ≥0.5, prop line move ≥0.5, moneyline/prop odds move ≥8, model EV ≥3%, quote stale &gt;10 min, game live, or missing from feed. Stored locally (localStorage); browser notifications are opt-in and deduped for 15 minutes.</p>`;
    setHtml("intelWatchlistBox", card("Watchlist & Local Alerts", "Local-only watchlist with baseline snapshots and rule-based alerts. No account and no server.", body));
  }

  function renderExplain(state) {
    const PA = g("PickAttribution");
    if (!PA) { setHtml("intelExplainBox", card("Why This Pick? — Attribution", "", `<div class="text-xs text-amber-300">pick-attribution.js is not loaded.</div>`)); return; }
    const target = state.intelExplain;
    if (!target || !target.kind || target.id === undefined || target.id === null) {
      setHtml("intelExplainBox", card("Why This Pick? — Attribution", "Factor-by-factor explanation of any market or prop pick.", `<div class="rounded-lg border border-dashed border-slate-700 px-3 py-6 text-center text-xs text-slate-400">No pick selected. Click the <span class="rounded border border-indigo-500/40 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-300">Why</span> button on any market or prop row (or inside its modal) to see the attribution.</div>`));
      return;
    }
    let attribution = null;
    if (target.kind === "market") {
      const evaluated = Array.isArray(state._lastEvaluatedMarkets) ? state._lastEvaluatedMarkets : [];
      const m = evaluated.find(x => String(x.id) === String(target.id) || String(x.gameId) === String(target.id));
      if (m) {
        const hasSpread = m.spRecLine !== null && m.spRecLine !== undefined && m.spRecOdds !== null && m.spRecOdds !== undefined && Number.isFinite(Number(m.spRecOdds));
        const useSpread = typeof m.bestIsSpread === "boolean"
          ? (hasSpread && m.bestIsSpread)
          : (hasSpread && (!m.hasMlLine || (Number.isFinite(Number(m.spEv)) && Number.isFinite(Number(m.mlEv)) && Number(m.spEv) > Number(m.mlEv))));
        const side = useSpread ? (Number(m.spRecLine) === Number(m.effHomeSpread) ? "HOME" : "AWAY") : (m.mlRecSide || "HOME");
        const lineLabel = useSpread && Number.isFinite(Number(m.spRecLine)) ? `Spread ${Number(m.spRecLine) > 0 ? "+" : ""}${m.spRecLine}` : "Moneyline";
        const input = {
          matchup: `${m.awayFull || m.away || "Away"} @ ${m.homeFull || m.home || "Home"}`, league: m.league, gameId: m.id,
          market: lineLabel, side,
          odds: useSpread ? m.spRecOdds : m.mlRecOdds,
          modelProb: useSpread ? m.spRecProb : m.mlRecProb,
          marketProb: useSpread ? m.spRecNoVig : m.mlNoVig,
          edgePct: useSpread ? ((Number.isFinite(Number(m.spRecProb)) && Number.isFinite(Number(m.spRecNoVig))) ? ((m.spRecProb - m.spRecNoVig) * 100) : null) : m.mlEdgePct,
          evPct: useSpread ? m.spEv : m.mlEv,
          bookCount: m.bookCount, quoteAgeMin: m.quoteAgeMin, weakEv: m.weakEv,
          dispersionBps: m.consensusMeta?.dispersionBps,
          sampleSize: getQE()?.ratingStore?.calibration?.probCal?.sampleCount ?? null,
          sizingEligible: m.sizingEligible
        };
        attribution = PA.explainMarketPick(input);
        attribution._devigInfo = m.devigInfo || null;
      }
    } else {
      const pools = [...(Array.isArray(state.props) ? state.props : []), ...(Array.isArray(state.betBetterProps) ? state.betBetterProps : [])];
      const p = pools.find(x => String(x.id) === String(target.id));
      if (p) {
        const side = String(p.sideLean || p.recommendation || p.side || "OVER").toUpperCase();
        attribution = PA.explainPropPick({
          player: p.player || p.selection || p.name, market: p.market || p.statType, line: p.line, lineDisplay: p.lineDisplay ?? null,
          side, odds: side.includes("UNDER") ? (p.underOdds ?? p.oddsUnder) : (p.overOdds ?? p.oddsOver),
          projection: p.projection, hitProb: p.chosenProb ?? p.hitProb ?? p.bbWinProbabilityPct,
          recentVals: p.recentVals, context: p.contextMeta, sportsbook: p.sportsbook, bookCount: p.propBookCount,
          evPct: p.evPct, weakEv: p.weakEv, empiricalCorrelation: p.empiricalCorrelation, gameId: p.gameId, league: p.league,
          sgpCopula: p.sgpCopula
        });
      }
    }
    if (!attribution) {
      setHtml("intelExplainBox", card("Why This Pick? — Attribution", "", `<div class="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-3 text-xs text-amber-200">The selected pick is not in the current evaluation (it may have rotated out after a refresh). Select another row and click Why.</div>`));
      return;
    }
    const factorRows = (attribution.factors || []).map(f => {
      const tone = f.impact === "positive" ? "good" : (f.impact === "negative" ? "bad" : "");
      return [badge(f.impact ? f.impact.toUpperCase() : "NEUTRAL", tone), `<span class="font-semibold text-white">${esc(f.label)}</span>`, `<span class="text-slate-300">${esc(f.detail)}</span>`];
    });
    const missing = Object.entries(attribution.inputsMissing || {}).filter(([, v]) => v).map(([k]) => k);
    const body = `<div class="rounded-xl border border-sky-500/30 bg-sky-500/10 p-3">
        <div class="text-sm font-semibold text-white">${esc(attribution.title)}</div>
        <div class="mt-1 text-xs text-sky-200">${esc(attribution.verdict)}</div>
        ${attribution._devigInfo && attribution._devigInfo.source !== "fallback" ? `<div class="mt-1 text-[11px] text-slate-300">De-vig: ${esc(attribution._devigInfo.source)} power k=${esc(attribution._devigInfo.powerK)} (${esc(attribution._devigInfo.samples)} quotes)</div>` : ""}
      </div>
      <div class="mt-3 grid gap-2 sm:grid-cols-3">
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">${attribution.kind === "prop" ? "Hit Probability" : "Model Probability"}</div><div class="text-sm font-bold text-white tabular-nums">${fmtProb(attribution.probabilities.model ?? attribution.probabilities.hit)}</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">${attribution.kind === "prop" ? "Market Implied" : "Market No-Vig"}</div><div class="text-sm font-bold text-sky-300 tabular-nums">${fmtProb(attribution.probabilities.market ?? attribution.probabilities.marketImplied)}</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Edge / EV</div><div class="text-sm font-bold ${num(attribution.evPct) >= 0 ? "text-emerald-300" : "text-rose-300"} tabular-nums">${fmtPct(attribution.edgePct, 1, true)} / ${fmtPct(attribution.evPct, 1, true)}</div></div>
      </div>
      <div class="mt-3">${table(["Impact", "Factor", "Detail"], factorRows, "No attribution factors available.")}</div>
      ${(attribution.warnings || []).length ? `<div class="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2.5 text-[11px] text-amber-200"><span class="font-semibold">Warnings:</span> ${attribution.warnings.map(w => esc(w)).join(" · ")}</div>` : ""}
      ${missing.length ? `<p class="mt-2 text-[11px] text-slate-400">Inputs missing on this record (not invented): ${esc(missing.join(", "))}.</p>` : ""}
      <p class="mt-2 text-[11px] text-slate-400">Attribution shows the inputs the engine actually used. Neutral factors mean missing data or an exactly neutral input, not a hidden signal.</p>`;
    setHtml("intelExplainBox", card("Why This Pick? — Attribution", "Factor-by-factor explanation of the selected pick. Missing inputs are reported, never fabricated.", body));
  }

  function renderProps(state) {
    const PC = g("PropCorrelations");
    if (!PC) { setHtml("intelPropCorrBox", card("Empirical Prop Correlations", "", `<div class="text-xs text-amber-300">prop-correlations.js is not loaded.</div>`)); return; }
    const QE = getQE ? getQE() : g("QuantEngine");
    const playerStats = QE?.ratingStore?.playerStats || null;
    let tableRes = null;
    try { tableRes = PC.estimatePropCorrelations({ playerStats, props: state.props || [] }); } catch (_) { tableRes = null; }
    const pairs = Array.isArray(tableRes?.pairs) ? tableRes.pairs : [];
    let psdNote = "";
    if (pairs.length) {
      try {
        const markets = [...new Set(pairs.flatMap(p => [p.a, p.b]))].slice(0, 8);
        const mat = PC.correlationMatrix(markets, tableRes);
        psdNote = `Correlation matrix check (${markets.length} markets): ${mat.projected ? "non-PSD input projected to nearest PSD" : "positive semi-definite"}.`;
      } catch (_) {}
    }
    const _MARKET_LABELS = { spct: "Shooting %", sa: "Shots Against", gaa: "Goals Against Avg", sv: "Saves", tgts: "Targets", lng: "Longest", fum: "Fumbles", lst: "Lost", fg: "Field Goals", "3p": "3-Pointers Made", threes: "3-Pointers Made", yds: "Yards", rec: "Receptions", avg: "Average", tds: "Touchdowns" };
    const _humanizeMarket = (s) => { const key = String(s || "").trim().toLowerCase().replace(/[^a-z0-9]/g, ""); if (_MARKET_LABELS[key]) return _MARKET_LABELS[key]; return String(s || "").replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()).replace(/\s+And\s+/g, " + "); };
    const rows = pairs.slice(0, 24).map(p => [
      `<span class="font-mono text-[11px] text-white">${esc(_humanizeMarket(p.a))}</span>`,
      `<span class="font-mono text-[11px] text-white">${esc(_humanizeMarket(p.b))}</span>`,
      `<span class="font-semibold ${p.r >= 0 ? "text-emerald-300" : "text-rose-300"}">${Number(p.r) >= 0 ? "+" : ""}${Number(p.r).toFixed(3)}</span>`,
      `<span class="text-slate-400">${Number(p.rawR) >= 0 ? "+" : ""}${Number(p.rawR).toFixed(3)}</span>`,
      String(p.n),
      String(p.meanOverlap ?? "—"),
      badge(p.sparse ? "SMALL" : "OK", p.sparse ? "warn" : "good"),
      `<span class="text-[10px] text-slate-400">${esc(p.source || "")}</span>`
    ]);
    const body = `<div class="mb-2 text-[11px] text-slate-400">Sources: playerStats keyedVals ${tableRes?.sources?.playerStats?.pairs ?? 0} pairs (${tableRes?.sources?.playerStats?.players ?? 0} players) · props.recentVals fallback ${tableRes?.sources?.props?.pairs ?? 0} pairs (${tableRes?.sources?.props?.players ?? 0} players). Shrinkage n/(n+10), clamp ±0.95, min overlap ${tableRes?.minOverlap ?? 5} games.</div>
      ${pairs.length ? table(["Market A", "Market B", "Shrunk r", "Raw r", "n", "Mean overlap", "Gate", "Source"], rows, "", ["", "", "text-right", "text-right", "text-right", "text-right", "text-right", ""]) : `<div class="rounded-lg border border-dashed border-slate-700 px-3 py-4 text-center text-xs text-slate-400">No empirical pair correlations yet. Sync ESPN player game logs (keyedVals) or keep ≥5 recentVals for at least two markets of the same player.</div>`}
      ${psdNote ? `<p class="mt-2 text-[11px] text-slate-400">${esc(psdNote)}</p>` : ""}
      <p class="mt-2 text-[11px] text-slate-400">Same-player correlations are shrunk toward zero with weight n/(n+10), where n is the total number of overlapping game observations, and used by the empirical prop copula; sparse pairs (total overlap &lt; 10 or mean overlap &lt; 5) are marked SMALL and should not be trusted. Cross-player correlations are not estimated.</p>`;
    setHtml("intelPropCorrBox", card("Empirical Prop Correlations", "Pearson correlation of same-player prop markets from real game logs, shrunk toward zero and PSD-projected for the copula.", body));
  }

  function renderArchive(state) {
    const quota = state.intelQuota;
    const retention = state.dataSettings?.archiveRetention || { maxAgeDays: 180, maxRecords: 5000 };
    const autoPrune = state.dataSettings?.archiveAutoPrune !== false;
    const OA = g("OddsArchive");
    let summary = null;
    try { summary = OA && typeof OA.getSummary === "function" ? OA.getSummary() : null; } catch (_) { summary = null; }
    const quotaHtml = quota
      ? `<div class="grid gap-2 sm:grid-cols-4">
          <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Records / Events (raw store)</div><div class="text-sm font-bold text-white tabular-nums">${Number(quota.records) || 0} / ${Number(quota.events) || 0}</div></div>
          <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Meta bytes</div><div class="text-sm font-bold text-white tabular-nums">${Number(quota.metaBytes || 0).toLocaleString()} <span class="text-[10px] text-slate-400">(${Number(quota.metaPct || 0).toFixed(1)}%)</span></div></div>
          <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Estimated archive size (archive store)</div><div class="text-sm font-bold text-sky-300 tabular-nums">${(Number(quota.estimatedBytes) || 0) >= 1048576 ? `${((Number(quota.estimatedBytes) || 0) / 1048576).toFixed(1)} MB` : `${Math.round((Number(quota.estimatedBytes) || 0) / 1024)} KB`}${quota.estimated ? " (est.)" : ""}</div></div>
          <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Quota status</div><div class="text-sm font-bold ${quota.status === "ok" ? "text-emerald-300" : (quota.status === "warn" ? "text-amber-300" : "text-rose-300")}">${esc(String(quota.status || "ok").toUpperCase())}</div></div>
        </div>
        <div class="mt-2 text-[11px] text-slate-400">Active policy: keep ≤ ${retention.maxAgeDays} days and ≤ ${retention.maxRecords} records (0 disables a limit). ${quota.overRecordCap ? `<span class="text-amber-300">Archive exceeds the record cap — prune recommended.</span>` : "Archive is within the record cap."}${quota.storageUsage !== null && quota.storageQuota ? ` Browser storage estimate (all site data, not just the archive): ${(quota.storageUsage / 1048576).toFixed(1)} / ${(quota.storageQuota / 1048576).toFixed(1)} MB.` : ""}</div>`
      : `<div class="rounded-lg border border-dashed border-slate-700 px-3 py-4 text-center text-xs text-slate-400">Quota estimate loading…</div>`;
    const body = `${quotaHtml}
      <div class="mt-3 grid gap-2 sm:grid-cols-3">
        <label class="text-[11px] text-slate-400">Retention days (0 = off)<input id="inputArchiveMaxAgeDays" type="number" min="0" max="3650" step="1" value="${Number(retention.maxAgeDays)}" class="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200"></label>
        <label class="text-[11px] text-slate-400">Max records (0 = off)<input id="inputArchiveMaxRecords" type="number" min="0" max="1000000" step="100" value="${Number(retention.maxRecords)}" class="mt-1 w-full rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-200"></label>
        <label class="flex items-end gap-2 pb-1.5 text-[11px] text-slate-300"><input id="chkArchiveAutoPrune" type="checkbox" ${autoPrune ? "checked" : ""} class="h-3.5 w-3.5"> Auto-prune after ESPN archive sync</label>
      </div>
      <div class="mt-3 flex flex-wrap items-center gap-2">
        <button id="btnSaveArchiveRetention" type="button" class="rounded-full border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25">Save Retention Policy</button>
        <button id="btnIntelPruneArchive" type="button" class="rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1 text-[11px] font-semibold text-amber-300 hover:bg-amber-500/25">Prune Now</button>
        <button id="btnRefreshQuota" type="button" class="rounded-full border border-slate-700 px-3 py-1 text-[11px] font-semibold text-slate-300 hover:bg-slate-800">Refresh Quota</button>
        <button id="btnIntelImportArchive" type="button" class="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-3 py-1 text-[11px] font-semibold text-emerald-300 hover:bg-emerald-500/25">Import Archive JSON</button>
        <button id="btnIntelExportArchive" type="button" class="rounded-full border border-slate-700 px-3 py-1 text-[11px] font-semibold text-slate-300 hover:bg-slate-800">Export Archive JSON</button>
      </div>
      <p class="mt-2 text-[11px] text-slate-400">Import validates schema, archive ids, timestamps and caps books at 16 per record; invalid rows are skipped and counted. Prune removes records older than the age limit, then the oldest records above the cap, and rebuilds the summary from what remains. ${summary ? `Current archive (deduped summary): ${summary.recordCount} records · ${summary.eventCount} events · ${summary.bookQuoteCount} book quotes · ${summary.recordsWithOpenClose} with open/close.` : ""}</p>`;
    setHtml("intelArchiveBox", card("Archive Retention, Quota & Import Validation", "Local archive hygiene: prune by age/record cap, report storage pressure, validate imported archives.", body));
  }

  function renderIntelPanel() {
    const state = (typeof getState === "function" ? getState() : null) || {};
    const active = SECTION_KEYS.includes(state.intelSection) ? state.intelSection : "market";
    if (typeof document !== "undefined" && typeof document.querySelectorAll === "function") {
      document.querySelectorAll("[data-intel-section]").forEach(btn => {
        const isActive = btn.dataset && btn.dataset.intelSection === active;
        btn.className = isActive
          ? "intel-subtab shrink-0 whitespace-nowrap rounded-md bg-sky-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-sky-300 ring-1 ring-sky-500/40 transition"
          : "intel-subtab shrink-0 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[11px] font-medium text-slate-400 transition hover:text-slate-200";
        if (btn.setAttribute) btn.setAttribute("aria-pressed", isActive ? "true" : "false");
      });
    }
    for (const key of SECTION_KEYS) {
      const el = document.getElementById(SECTION_IDS[key]);
      if (el && el.classList) el.classList.toggle("hidden", active !== key);
    }
    try { renderMarket(state); } catch (err) { setHtml("intelLeadershipBox", card("Market Microstructure", "", `<div class="text-xs text-rose-300">Failed to render market analytics: ${esc(err?.message || err)}</div>`)); }
    try { renderModels(state); } catch (err) { setHtml("intelShadowBox", card("Champion / Challenger Shadow Testing", "", `<div class="text-xs text-rose-300">Failed to render model governance: ${esc(err?.message || err)}</div>`)); }
    try { renderLive(state); } catch (err) { setHtml("intelLiveBox", card("Live Win Probability & In-Game Edge", "", `<div class="text-xs text-rose-300">Failed to render live edge: ${esc(err?.message || err)}</div>`)); }
    try { renderWatchlist(state); } catch (err) { setHtml("intelWatchlistBox", card("Watchlist & Local Alerts", "", `<div class="text-xs text-rose-300">Failed to render watchlist: ${esc(err?.message || err)}</div>`)); }
    try { renderExplain(state); } catch (err) { setHtml("intelExplainBox", card("Why This Pick? — Attribution", "", `<div class="text-xs text-rose-300">Failed to render attribution: ${esc(err?.message || err)}</div>`)); }
    try { renderProps(state); } catch (err) { setHtml("intelPropCorrBox", card("Empirical Prop Correlations", "", `<div class="text-xs text-rose-300">Failed to render prop correlations: ${esc(err?.message || err)}</div>`)); }
    try { renderArchive(state); } catch (err) { setHtml("intelArchiveBox", card("Archive Retention, Quota & Import Validation", "", `<div class="text-xs text-rose-300">Failed to render archive controls: ${esc(err?.message || err)}</div>`)); }
    try { const _R = g("AppUiResearch"); if (_R && typeof _R.renderForwardBox === "function") _R.renderForwardBox(); } catch (err) { setHtml("intelForwardBox", card("Forward Test — Frozen Pregame Log", "", `<div class="text-xs text-rose-300">Failed to render forward log: ${esc(err?.message || err)}</div>`)); }
    setText("intelLastRendered", `Updated ${new Date().toLocaleTimeString()}`);
  }

  return Object.freeze({ renderIntelPanel, renderMarket, renderModels, renderLive, renderWatchlist, renderExplain, renderProps, renderArchive });
});
