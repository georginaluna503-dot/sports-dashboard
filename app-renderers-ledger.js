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
  const { getState, escapeHtml, fmtOdds, getChartThemeColors, applyChartTheme, getPortfolioRiskSummary, formatPortfolioRiskSummary, getPortfolioRiskView } = core;

  let chartLedgerEquity = null;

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
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    set("ledgerOpenExposure", text.openText);
    set("ledgerResidualCap", text.residualText);
    set("ledgerBacktestDsr", text.dsrText);
    set("ledgerSlippage", text.slippageText);
  }

  function renderRiskView() {
    const view = getPortfolioRiskView();
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.textContent = val; };
    const statusLabel = view.riskStatus === "NORMAL"
      ? "NORMAL"
      : (view.riskStatus === "HALT" ? "HALT · new allocations blocked" : `${view.riskStatus} · throttle ${view.throttleMultiplier}x`);
    set("riskViewStatus", statusLabel);
    set("riskViewKellyThrottle", `${view.effectiveKellyMult.toFixed(2)}x (${view.baseKellyMult.toFixed(2)}x × ${view.throttleMultiplier})`);
    set("riskViewDrawdown", `-${view.drawdown.currentPct.toFixed(2)}% now / -${view.drawdown.maxPct.toFixed(2)}% max`);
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
    renderLedgerEquityFallback(ledger);
  }

  return Object.freeze({ renderBetLedger });
});
