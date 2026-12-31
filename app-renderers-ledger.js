/* ═══════════════════════════════════════════════════════════════════════
 * app-renderers-ledger.js — Bet Ledger Renderer (UMD)
 * Domain renderer split from app-renderers.js. Host access and shared helpers
 * come from renderer-core.js; app-renderers.js composes the public API.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./renderer-core.js"));
  } else {
    root.AppRenderersLedger = factory(root.RendererCore);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(core) {
  "use strict";
  const { getState, escapeHtml, hasNum, setText, fmtOdds, getChartThemeColors, applyChartTheme, getPortfolioRiskSummary, formatPortfolioRiskSummary, getPortfolioRiskView } = core;

  let chartLedgerEquity = null;

  function ledgerStakeOf(b) {
    const raw = b && b.stakeUnits;
    const n = raw !== null && raw !== undefined && raw !== "" && typeof raw !== "boolean" ? Number(raw) : NaN;
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  function ledgerPnlOf(b) {
    const raw = b && b.pnlUnits;
    if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  function renderLedgerEquityFallback(ledger) {
    const host = document.getElementById("ledgerEquitySvgFallback");
    const canvas = document.getElementById("chartLedgerEquity");
    const pv = typeof window !== "undefined" ? window.ProsumerVisuals : null;
    if (typeof Chart === "function") {
      if (host) host.classList.add("hidden");
      if (canvas) canvas.classList.remove("hidden");
      return;
    }
    if (!host || !pv || typeof pv.renderEquityCurveSVG !== "function") return;
    host.innerHTML = pv.renderEquityCurveSVG(ledger || [], 100);
    host.classList.remove("hidden");
    if (canvas) canvas.classList.add("hidden");
  }

  function renderLedgerRiskCards() {
    const text = formatPortfolioRiskSummary(getPortfolioRiskSummary());
    const set = setText;
    set("ledgerOpenExposure", text.openText);
    set("ledgerResidualCap", text.residualText);
    set("ledgerBacktestDsr", text.dsrText);
    set("ledgerSlippage", text.slippageText);
  }

  function renderRiskView() {
    const view = getPortfolioRiskView();
    const _state = getState() || {};
    const set = setText;
    const _U = (typeof window !== "undefined" && window.Uncertainty) ? window.Uncertainty : (typeof globalThis !== "undefined" ? globalThis.Uncertainty : null);
    const _settledBets = (Array.isArray(_state.betLedger) ? _state.betLedger : []).filter(b => /^(WIN|LOSS|PUSH)$/.test(String(b && b.status || "").toUpperCase()));
    const _settled = _settledBets.length;
    const _pnlBets = _settledBets.filter(b => ledgerPnlOf(b) !== null);
    if (_U && typeof _U.sampleGate === "function") {
      const _settledReturns = _pnlBets.map(b => ledgerPnlOf(b) / ledgerStakeOf(b));
      const _power = typeof _U.returnsPowerGate === "function" ? _U.returnsPowerGate(_settledReturns, { minN: 100, targetEffect: 0.02 }) : null;
      const _missingPnl = _settled - _pnlBets.length;
      const _gateText = _U.sampleGate(_pnlBets.length, 100, { powerGate: _power }).text;
      set("riskViewSampleGate", `${_gateText}${_missingPnl > 0 ? ` · ${_missingPnl} settled lack pnlUnits` : ""} · settled-bet floor is 100 with 80% power for a 2pp ROI edge; Brier and CLV are less noisy than ROI`);
    } else set("riskViewSampleGate", `${_settled} settled`);
    // Bankroll Monte Carlo drawdown distribution from settled ledger bets.
    try {
      const _KO = (typeof window !== "undefined" && window.KellyOptimizer) || (typeof globalThis !== "undefined" ? globalThis.KellyOptimizer : null);
      if (_KO && typeof _KO.simulateBankrollMonteCarlo === "function") {
        const bets = (Array.isArray(_state.betLedger) ? _state.betLedger : []).filter(b => b && /^(WIN|LOSS|PUSH)$/.test(String(b.status || "").toUpperCase())).map(b => ({
          prob: b.modelProb ?? b.modelProbability ?? b.mlHomeProb ?? b.calibratedProb,
          odds: b.odds ?? b.americanOdds ?? b.homeMl,
          kellyPct: Number.isFinite(Number(b.portfolioKellyPct ?? b.kellyPct)) ? Number(b.portfolioKellyPct ?? b.kellyPct) : (Number.isFinite(Number(b.stakeUnits)) && Number(b.stakeUnits) > 0 ? Number(b.stakeUnits) : 1)
        }));
        const mc = _KO.simulateBankrollMonteCarlo(bets, { trials: 2000, seed: 20261216 });
        set("ledgerMonteCarloSummary", mc.bets > 0
          ? `Bankroll Monte Carlo (${mc.bets} settled bets, ${mc.trials} paths, seed ${mc.seed}): ending bankroll median ${mc.medianEndingBankroll} (p5 ${mc.p5EndingBankroll} / p95 ${mc.p95EndingBankroll}) · median max drawdown ${mc.medianMaxDrawdownPct}% · p95 max drawdown ${mc.p95MaxDrawdownPct}% · ruin probability ${(mc.ruinProbability * 100).toFixed(1)}%.`
          : "Bankroll Monte Carlo: no settled bets with model probability and odds yet. Log and settle bets to simulate drawdown paths.");
      }
    } catch (_) {}
    const statusLabel = view.riskStatus === "NORMAL"
      ? "NORMAL"
      : (view.riskStatus === "HALT" ? "HALT · new allocations blocked" : `${view.riskStatus} · throttle ${view.throttleMultiplier}x`);
    set("riskViewStatus", statusLabel);
    set("riskViewKellyThrottle", `${view.effectiveKellyMult.toFixed(2)}x (${view.baseKellyMult.toFixed(2)}x × ${view.throttleMultiplier})`);
    const fmtDd = (v) => { const n = Number(v) || 0; return Math.abs(n) < 0.005 ? "0.00%" : `-${Math.abs(n).toFixed(2)}%`; };
    set("riskViewDrawdown", `${fmtDd(view.drawdown.currentPct)} now / ${fmtDd(view.drawdown.maxPct)} max`);
    set("riskViewMaxSingle", `${view.maxSingleBetPct.toFixed(2)}%`);
    set("riskViewMaxGame", `${view.maxGamePct.toFixed(2)}%`);
    set("riskViewTopBook", view.topBook ? `${view.topBook.label} ${view.topBook.exposurePct.toFixed(2)}%` : "—");
    const warnEl = document.getElementById("riskViewWarnings");
    if (warnEl) warnEl.textContent = view.warnings.length ? view.warnings.join(" ") : "No concentration or drawdown warnings.";
    const tbody = document.getElementById("riskBucketBody");
    if (!tbody) return;
    const rows = [
      ...view.buckets.sport,
      ...view.buckets.league,
      ...view.buckets.game.slice(0, 5),
      ...view.buckets.book,
      ...view.buckets.market
    ].sort((a, b) => b.exposureUnits - a.exposureUnits);
    const dimLabel = { sport: "SPORT", league: "LEAGUE", game: "GAME", book: "BOOK", market: "MARKET" };
    tbody.innerHTML = rows.length
      ? rows.map(r => `<tr class="hover:bg-slate-800/30"><td class="px-3 py-2 text-[10px] font-semibold uppercase text-slate-400">${escapeHtml(dimLabel[r.dimension] || r.dimension)}</td><td class="px-3 py-2 font-semibold text-white">${escapeHtml(r.label)}</td><td class="px-2 py-2 text-right text-slate-300">${r.count}</td><td class="px-2 py-2 text-right font-semibold ${r.exposurePct > 0 ? "text-amber-300" : "text-slate-300"}">${r.exposurePct.toFixed(2)}%</td><td class="px-3 py-2 text-right text-sky-300">${r.sharePct.toFixed(1)}%</td></tr>`).join("")
      : '<tr><td colspan="5" class="px-3 py-6 text-center text-slate-500">No open picks. Log a pick to see exposure by sport, league, game, book and market.</td></tr>';
  }

  function renderBetLedger() {
    const state = getState();
    const ledger = Array.isArray(state.betLedger) ? state.betLedger : [];
    renderLedgerRiskCards();
    renderRiskView();
    const totalEl = document.getElementById("ledgerTotalCount");
    const recEl = document.getElementById("ledgerRecord");
    const roiEl = document.getElementById("ledgerRealizedRoi");
    const evEl = document.getElementById("ledgerExpectedEv");
    const clvEl = document.getElementById("ledgerAvgClv");
    const netEl = document.getElementById("ledgerNetUnits");
    const tbody = document.getElementById("ledgerTableBody");
    if (!tbody) return;

    const isNum = hasNum;
    let wins = 0, losses = 0, pushes = 0, settledStake = 0, netUnits = 0, evSum = 0, evCnt = 0, clvSum = 0, clvCnt = 0;
    const eqLabels = ["Start"], eqUnits = [0];
    const unitReturns = [], clvValues = [];
    let pnlRows = 0;
    for (let i = 0; i < ledger.length; i++) {
      const b = ledger[i];
      const st = String(b.status || "OPEN").toUpperCase();
      const stake = ledgerStakeOf(b);
      const settled = st === "WIN" || st === "LOSS" || st === "PUSH";
      if (isNum(b.evPct)) { evSum += Number(b.evPct); evCnt++; }
      if (settled && isNum(b.clvPct)) { clvSum += Number(b.clvPct); clvCnt++; clvValues.push(Number(b.clvPct)); }
      if (settled) {
        if (st === "WIN") wins++;
        else if (st === "LOSS") losses++;
        else pushes++;
        const pnlVal = ledgerPnlOf(b);
        const hasPnl = pnlVal !== null;
        if (hasPnl) { pnlRows++; settledStake += stake; }
        const pnlU = pnlVal ?? 0;
        netUnits += pnlU;
        if (hasPnl) unitReturns.push(pnlU / stake);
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
    const _U = (typeof window !== "undefined" && window.Uncertainty) ? window.Uncertainty : (typeof globalThis !== "undefined" ? globalThis.Uncertainty : null);
    if (_U) {
      const _power = typeof _U.returnsPowerGate === "function" ? _U.returnsPowerGate(unitReturns, { minN: 100, targetEffect: 0.02 }) : null;
      const _gate = typeof _U.sampleGate === "function" ? _U.sampleGate(pnlRows, 100, { powerGate: _power }) : null;
      const _roiCi = typeof _U.roiCi95 === "function" ? _U.roiCi95(unitReturns) : null;
      const _clvCi = typeof _U.meanCi95 === "function" ? _U.meanCi95(clvValues) : null;
      const _missingPnl = (wins + losses + pushes) - pnlRows;
      const _roiBandTxt = pnlRows === 0 && (wins + losses + pushes) > 0
        ? "— (settled rows lack pnlUnits)"
        : (_roiCi && _roiCi.mean !== null
          ? `${_roiCi.mean >= 0 ? "+" : ""}${_roiCi.mean.toFixed(1)}%${_roiCi.halfWidth !== null ? ` ±${_roiCi.halfWidth.toFixed(1)}%` : ""} (n=${_roiCi.n}${_missingPnl > 0 ? `; ${_missingPnl} settled lack pnlUnits` : ""})`
          : "—");
      const _clvBandTxt = _clvCi && _clvCi.mean !== null
        ? (_clvCi.halfWidth !== null ? `${_clvCi.mean >= 0 ? "+" : ""}${_clvCi.mean.toFixed(2)}% ±${_clvCi.halfWidth.toFixed(2)}% (n=${_clvCi.n})` : `${_clvCi.mean >= 0 ? "+" : ""}${_clvCi.mean.toFixed(2)}% (n=1, no CI)`)
        : "—";
      const _setTxt = setText;
      _setTxt("ledgerRoiBand", _roiBandTxt);
      _setTxt("ledgerClvBand", _clvBandTxt);
      _setTxt("ledgerSampleGate", _gate ? `${_gate.text}${_gate.passed ? "" : " · treat ROI/CLV as provisional"}` : "—");
    }

    if (!ledger.length) {
      tbody.innerHTML = '<tr><td colspan="9" class="px-4 py-8 text-center text-slate-500">No picks logged yet. Click + Log on any Market or Player Prop row.</td></tr>';
    } else {
      tbody.innerHTML = ledger.slice().reverse().map(b => {
        const st = String(b.status || "OPEN").toUpperCase();
        const stCls = st === "WIN" ? "bg-emerald-500/20 text-emerald-300" : st === "LOSS" ? "bg-rose-500/20 text-rose-300" : (st === "PUSH" || st === "VOID" || st === "CANCELED" || st === "CANCELLED") ? "bg-slate-700 text-slate-200" : "bg-sky-500/20 text-sky-300";
        const pnl = isNum(b.pnlUnits) ? `${Number(b.pnlUnits) >= 0 ? "+" : ""}${Number(b.pnlUnits).toFixed(2)}u` : "—";
        const clvStr = isNum(b.clvPct) ? `${Number(b.clvPct) >= 0 ? "+" : ""}${Number(b.clvPct).toFixed(2)}%` : "—";
        const dt = b.createdAt ? new Date(b.createdAt).toLocaleDateString() : "—";
        return `
          <tr>
            <td class="px-3 py-2 text-slate-400">${escapeHtml(dt)}</td>
            <td class="px-3 py-2"><div class="font-semibold text-white">${escapeHtml(b.selection || "")}</div><div class="text-[10px] text-slate-400">${escapeHtml(b.league || "")} · ${escapeHtml(b.matchup || "")}</div></td>
            <td class="px-3 py-2">${escapeHtml(b.sportsbook || "ESPN BET")} <span class="text-sky-300">${fmtOdds(b.odds)}</span></td>
            <td class="px-3 py-2 text-right">${isNum(b.modelProb) ? (Number(b.modelProb) * 100).toFixed(1) + "%" : "—"} <span class="text-slate-400">(${isNum(b.evPct) ? (Number(b.evPct) >= 0 ? "+" : "") + Number(b.evPct).toFixed(1) + "%" : "—"})</span></td>
            <td class="px-3 py-2 text-right font-semibold text-amber-300">${ledgerStakeOf(b).toFixed(2)}u</td>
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
    renderLedgerEquityFallback(ledger);
  }

  return Object.freeze({ renderBetLedger });
});
