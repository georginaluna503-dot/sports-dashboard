/**
 * prosumer-visuals.js
 * Standalone zero-dependency SVG visual analytics for the dashboard.
 * - Reliability diagrams (probability calibration deciles)
 * - Cumulative bankroll equity and drawdown summary
 */
(function (root) {
  "use strict";

  function finiteNumber(value, fallback = null) {
    if (value === null || value === undefined || value === "") return fallback;
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function clamp01(value, fallback = 0) {
    const n = finiteNumber(value, fallback);
    return Math.min(1, Math.max(0, n));
  }

  function renderCalibrationSVG(bins, width = 360, height = 240) {
    const w = Math.max(120, finiteNumber(width, 360));
    const h = Math.max(120, finiteNumber(height, 240));
    const rows = (Array.isArray(bins) ? bins : []).map((b) => {
      const predicted = clamp01(b?.predictedAvg ?? b?.avgCal ?? b?.binMid, 0);
      const observed = clamp01(b?.observedFreq ?? b?.actualWinRate, 0);
      return { predicted, observed, count: finiteNumber(b?.count, 0) };
    }).filter(r => r.count > 0);
    if (!rows.length) {
      return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="No calibration observations"><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" fill="currentColor">No calibration observations</text></svg>`;
    }
    const pad = 35;
    const plotW = w - pad * 2;
    const plotH = h - pad * 2;
    let points = "";
    let bars = "";
    for (const r of rows) {
      const x = pad + r.predicted * plotW;
      const yObs = pad + plotH - r.observed * plotH;
      const yPred = pad + plotH - r.predicted * plotH;
      points += `<circle cx="${x.toFixed(1)}" cy="${yObs.toFixed(1)}" r="4" fill="#38bdf8" />`;
      bars += `<line x1="${x.toFixed(1)}" y1="${yPred.toFixed(1)}" x2="${x.toFixed(1)}" y2="${yObs.toFixed(1)}" stroke="#64748b" stroke-width="1.5" stroke-dasharray="2 2" />`;
    }
    return `
      <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Calibration reliability diagram" class="overflow-visible font-mono text-xs">
        <line x1="${pad}" y1="${pad + plotH}" x2="${pad + plotW}" y2="${pad}" stroke="#334155" stroke-width="1.5" stroke-dasharray="4 4" />
        <rect x="${pad}" y="${pad}" width="${plotW}" height="${plotH}" fill="none" stroke="#1e293b" stroke-width="1" />
        <text x="${pad + plotW / 2}" y="${h - 8}" text-anchor="middle" fill="#94a3b8">Predicted Probability</text>
        <text x="12" y="${pad + plotH / 2}" text-anchor="middle" fill="#94a3b8" transform="rotate(-90 12 ${pad + plotH / 2})">Observed Win %</text>
        ${bars}
        ${points}
      </svg>
    `;
  }

  function equityPoint(entry, balance) {
    const status = String(entry?.status || "OPEN").toUpperCase();
    const stake = Math.max(0, finiteNumber(entry?.stakeUnits, 1));
    if (status === "WIN" || status === "LOSS") {
      const fallbackPnl = status === "LOSS" ? -stake : 0;
      return balance + finiteNumber(entry?.pnlUnits, fallbackPnl);
    }
    return balance;
  }

  function renderEquityCurveSVG(ledgerEntries, initialBankroll = 100, width = 480, height = 220) {
    const w = Math.max(160, finiteNumber(width, 480));
    const h = Math.max(120, finiteNumber(height, 220));
    const start = finiteNumber(initialBankroll, 100);
    const settled = (Array.isArray(ledgerEntries) ? ledgerEntries : [])
      .filter(e => e && ["WIN", "LOSS", "PUSH"].includes(String(e.status || "").toUpperCase()));
    if (!settled.length) {
      return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="No settled ledger history"><text x="50%" y="50%" text-anchor="middle" dominant-baseline="middle" fill="#64748b">No settled ledger history</text></svg>`;
    }
    const pad = 35;
    const plotW = w - pad * 2;
    const plotH = h - pad * 2;
    let balance = start;
    let peak = start;
    let maxDrawdown = 0;
    const equitySeries = [balance];
    for (const entry of settled) {
      balance = equityPoint(entry, balance);
      equitySeries.push(balance);
      if (balance > peak) peak = balance;
      const drawdown = peak > 0 ? (peak - balance) / peak : 0;
      if (drawdown > maxDrawdown) maxDrawdown = drawdown;
    }
    const minEq = Math.min(...equitySeries, start);
    const maxEq = Math.max(...equitySeries, start);
    const span = Math.max(0.01, maxEq - minEq);
    const lo = minEq - span * 0.05;
    const hi = maxEq + span * 0.05;
    const range = (hi - lo) || 1;
    let pathD = "";
    equitySeries.forEach((val, idx) => {
      const x = pad + (idx / Math.max(1, equitySeries.length - 1)) * plotW;
      const y = pad + plotH - ((val - lo) / range) * plotH;
      pathD += (idx === 0 ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`);
    });
    const finalPnl = balance - start;
    const strokeColor = finalPnl >= 0 ? "#10b981" : "#ef4444";
    return `
      <svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Cumulative bankroll equity curve" class="overflow-visible font-mono text-xs">
        <rect x="${pad}" y="${pad}" width="${plotW}" height="${plotH}" fill="#0f172a" stroke="#1e293b" />
        <path d="${pathD}" fill="none" stroke="${strokeColor}" stroke-width="2" />
        <text x="${pad}" y="${pad - 8}" fill="#94a3b8">Start: ${start.toFixed(1)}u</text>
        <text x="${pad + plotW}" y="${pad - 8}" text-anchor="end" fill="${strokeColor}">End: ${balance.toFixed(1)}u (${finalPnl >= 0 ? "+" : ""}${finalPnl.toFixed(1)}u)</text>
        <text x="${pad}" y="${h - 8}" fill="#94a3b8">Max drawdown: ${(maxDrawdown * 100).toFixed(1)}%</text>
      </svg>
    `;
  }

  const api = {
    renderCalibrationSVG,
    renderEquityCurveSVG
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.ProsumerVisuals = api;
})(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null));
