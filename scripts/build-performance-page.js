#!/usr/bin/env node
"use strict";
/* Builds the static one-page backtest performance summary from the committed
 * calibration report. No runtime JavaScript is needed on the page.
 * Usage: node scripts/build-performance-page.js [--check] [--report path] [--out path] */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

function esc(v) {
  return String(v === null || v === undefined ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function isNum(v) {
  return v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
}

function fmt(v, digits = 4) {
  return isNum(v) ? Number(v).toFixed(digits) : "—";
}

function fmtPct(v, digits = 2, signed = false) {
  if (!isNum(v)) return "—";
  const n = Number(v) * 100;
  return `${signed && n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
}

function calibrationChart(calibration) {
  const informed = (calibration && calibration.marketInformed) || {};
  const closing = (calibration && calibration.marketOnly) || {};
  const bins = (Array.isArray(informed.bins) ? informed.bins : [])
    .filter(b => b && Number(b.n) > 0 && isNum(b.predicted) && isNum(b.observed));
  if (!bins.length) {
    return '<div class="empty">No calibration bins in this report yet.</div>';
  }
  const W = 560, H = 360, padL = 52, padR = 20, padT = 18, padB = 46;
  const x = p => padL + Number(p) * (W - padL - padR);
  const y = p => H - padB - Number(p) * (H - padT - padB);
  const plotW = W - padL - padR, plotH = H - padT - padB;
  let grid = "";
  for (const t of [0, 0.25, 0.5, 0.75, 1]) {
    grid += `<line x1="${x(t).toFixed(1)}" y1="${y(0).toFixed(1)}" x2="${x(t).toFixed(1)}" y2="${y(1).toFixed(1)}" stroke="#263043" stroke-width="1"/>`;
    grid += `<line x1="${x(0).toFixed(1)}" y1="${y(t).toFixed(1)}" x2="${x(1).toFixed(1)}" y2="${y(t).toFixed(1)}" stroke="#263043" stroke-width="1"/>`;
    grid += `<text x="${x(t).toFixed(1)}" y="${(H - padB + 20).toFixed(1)}" fill="#94a3b8" font-size="11" text-anchor="middle">${Math.round(t * 100)}%</text>`;
    grid += `<text x="${(padL - 10).toFixed(1)}" y="${(y(t) + 4).toFixed(1)}" fill="#94a3b8" font-size="11" text-anchor="end">${Math.round(t * 100)}%</text>`;
  }
  const linePath = bins.map((b, i) => `${i ? "L" : "M"}${x(b.predicted).toFixed(1)},${y(b.observed).toFixed(1)}`).join(" ");
  const closingBins = (Array.isArray(closing.bins) ? closing.bins : [])
    .filter(b => b && Number(b.n) > 0 && isNum(b.predicted) && isNum(b.observed));
  const closingMarks = closingBins.map(b =>
    `<rect x="${(x(b.predicted) - 3).toFixed(1)}" y="${(y(b.observed) - 3).toFixed(1)}" width="6" height="6" fill="none" stroke="#94a3b8" stroke-width="1.5"><title>Closing baseline ${esc(b.bin)} n=${b.n} predicted ${fmtPct(b.predicted, 1)} observed ${fmtPct(b.observed, 1)}</title></rect>`
  ).join("");
  const marks = bins.map(b => {
    const cx = x(b.predicted), cy = y(b.observed);
    const lo = isNum(b.ciLow) ? y(b.ciLow) : cy;
    const hi = isNum(b.ciHigh) ? y(b.ciHigh) : cy;
    const r = Math.max(3.5, Math.min(8, 2 + Math.sqrt(Number(b.n)) * 0.6));
    return `<line x1="${cx.toFixed(1)}" y1="${lo.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${hi.toFixed(1)}" stroke="#38bdf8" stroke-width="2" opacity="0.75"/>` +
      `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(1)}" fill="#38bdf8" stroke="#0b1220" stroke-width="1.5"><title>${esc(b.bin)} n=${b.n} predicted ${fmtPct(b.predicted, 1)} observed ${fmtPct(b.observed, 1)} (95% Wilson ${fmtPct(b.ciLow, 1)} to ${fmtPct(b.ciHigh, 1)})</title></circle>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Calibration plot: predicted probability versus observed win rate for the market-informed model.">
    <title>Calibration plot: predicted probability versus observed win rate</title>
    <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#0b1220" stroke="#334155"/>
    ${grid}
    <line x1="${x(0).toFixed(1)}" y1="${y(0).toFixed(1)}" x2="${x(1).toFixed(1)}" y2="${y(1).toFixed(1)}" stroke="#64748b" stroke-dasharray="5 4" stroke-width="1.5"/>
    ${closingMarks}
    <path d="${linePath}" fill="none" stroke="#38bdf8" stroke-width="1.5" opacity="0.55"/>
    ${marks}
    <text x="${W / 2}" y="${H - 8}" fill="#cbd5e1" font-size="12" text-anchor="middle">Predicted probability</text>
    <text x="14" y="${H / 2}" fill="#cbd5e1" font-size="12" text-anchor="middle" transform="rotate(-90 14 ${H / 2})">Observed win rate</text>
  </svg>`;
}

function calibrationTable(calibration) {
  const bins = ((calibration && calibration.marketInformed && calibration.marketInformed.bins) || []);
  const rows = bins.map(b => `<tr>
    <td>${esc(b.bin)}</td><td class="r">${Number(b.n) || 0}</td>
    <td class="r">${fmtPct(b.predicted, 1)}</td><td class="r">${fmtPct(b.observed, 1)}</td>
    <td class="r">${isNum(b.ciLow) ? `${fmtPct(b.ciLow, 1)} to ${fmtPct(b.ciHigh, 1)}` : "—"}</td>
  </tr>`).join("");
  if (!rows) return '<p class="muted">No calibration bins in this report yet.</p>';
  return `<table class="bins"><thead><tr><th>Probability bin</th><th class="r">Games</th><th class="r">Predicted</th><th class="r">Observed</th><th class="r">95% Wilson interval</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderPerformancePage(report) {
  const r = report && typeof report === "object" ? report : {};
  const ev = r.evidence || {};
  const proven = ev.proven === true && ev.status === "PROVEN EDGE";
  const status = proven ? "PROVEN EDGE" : "NO PROVEN EDGE";
  const reasons = Array.isArray(ev.reasons) && ev.reasons.length
    ? ev.reasons
    : ["Sample floor and positive paired confidence gates are satisfied."];
  const dataset = r.dataset || {};
  const sep = r.separateBacktests || {};
  const base = r.baseline || {};
  const clv = r.clvEvidence || {};
  const cal = sep.calibration || {};
  const informedCal = cal.marketInformed || {};
  const informedVsMarket = (sep.informedVsMarket && sep.informedVsMarket.brierImprovement) || {};
  const soccer = r.soccerThreeWayRps || {};
  const devigAB = r.devigComparison || null;
  const sampleTitle = `${Number.isFinite(Number(ev.pairedGames)) ? Number(ev.pairedGames) : 0}/${Number.isFinite(Number(ev.minGames)) ? Number(ev.minGames) : 500}`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Backtest Performance Summary — Sports Analytics</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #121318; color: #e2e8f0; font: 15px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { max-width: 980px; margin: 0 auto; padding: 28px 20px 44px; }
  a { color: #7dd3fc; }
  .top { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; justify-content: space-between; margin-bottom: 18px; }
  .top nav { display: flex; gap: 12px; font-size: 13px; }
  h1 { margin: 0 0 4px; font-size: 26px; line-height: 1.2; }
  h2 { margin: 0 0 8px; font-size: 16px; }
  p { margin: 6px 0; }
  .muted { color: #94a3b8; font-size: 13px; }
  .card { background: #1b1d24; border: 1px solid #2f3139; border-radius: 14px; padding: 16px; margin-top: 14px; }
  .status { display: flex; flex-wrap: wrap; gap: 10px; align-items: center; border-radius: 14px; padding: 14px 16px; margin-top: 14px; border: 1px solid ${proven ? "#10b98166" : "#f59e0b66"}; background: ${proven ? "#10b9811a" : "#f59e0b1a"}; }
  .badge { display: inline-block; border-radius: 999px; padding: 4px 10px; font-weight: 700; font-size: 13px; background: ${proven ? "#064e3b" : "#78350f"}; color: ${proven ? "#a7f3d0" : "#fde68a"}; }
  .cards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; margin-top: 14px; }
  .kpi { background: #1b1d24; border: 1px solid #2f3139; border-radius: 12px; padding: 12px; }
  .kpi .label { color: #94a3b8; font-size: 11px; text-transform: uppercase; letter-spacing: .04em; }
  .kpi .value { margin-top: 4px; font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .kpi .sub { margin-top: 2px; color: #94a3b8; font-size: 12px; }
  .split { display: grid; grid-template-columns: 1.1fr .9fr; gap: 14px; align-items: start; }
  .chart { width: 100%; height: auto; display: block; margin-top: 6px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; font-variant-numeric: tabular-nums; }
  th, td { padding: 7px 8px; border-bottom: 1px solid #2b2e38; text-align: left; }
  th { color: #94a3b8; font-size: 11px; text-transform: uppercase; letter-spacing: .03em; }
  td.r, th.r { text-align: right; }
  .good { color: #6ee7b7; } .warn { color: #fcd34d; } .sky { color: #7dd3fc; } .indigo { color: #a5b4fc; }
  .empty { border: 1px dashed #475569; border-radius: 10px; padding: 18px; text-align: center; color: #94a3b8; font-size: 13px; }
  ul { margin: 6px 0 0; padding-left: 20px; } li { margin: 4px 0; }
  footer { margin-top: 18px; color: #64748b; font-size: 12px; }
  @media (max-width: 760px) { .cards { grid-template-columns: repeat(2, minmax(0, 1fr)); } .split { grid-template-columns: 1fr; } }
</style>
</head>
<body>
<main>
  <div class="top">
    <div>
      <h1>Backtest Performance Summary</h1>
      <div class="muted">One-page summary from the committed real-data backtest · Report date ${esc(r.generatedAt || "—")}</div>
    </div>
    <nav><a href="./index.html">Open dashboard</a><a href="./reports/calibration-report.json">Source JSON</a></nav>
  </div>

  <div class="status">
    <span class="badge">${esc(status)}</span>
    <span>${esc(sampleTitle)} paired games · Brier improvement CI ${fmt(informedVsMarket.low)} to ${fmt(informedVsMarket.high)} · CLV CI ${fmt(clv.ciLow)} to ${fmt(clv.ciHigh)}</span>
    <div class="muted" style="flex-basis:100%">${esc(reasons.join("; "))}. No proven edge is claimed until the sample floor and both positive confidence gates pass.</div>
  </div>

  <div class="cards">
    <div class="kpi"><div class="label">Sample size</div><div class="value">${esc(sampleTitle)}</div><div class="sub">paired games with closing odds · ${esc(dataset.games ?? "—")} total completed games</div></div>
    <div class="kpi"><div class="label">Brier vs closing</div><div class="value indigo">${fmt(base.modelInformedBrier)}</div><div class="sub">model-informed vs closing line ${fmt(base.marketOnlyBrier)} · lower is better</div></div>
    <div class="kpi"><div class="label">Calibration ECE</div><div class="value sky">${fmtPct(base.modelInformedEce, 2)}</div><div class="sub">market-informed · gap to perfect calibration</div></div>
    <div class="kpi"><div class="label">Realized CLV</div><div class="value ${isNum(clv.mean) && Number(clv.mean) > 0 ? "good" : "warn"}">${fmtPct(clv.mean, 2, true)}</div><div class="sub">n=${esc(clv.n ?? 0)} bets · 95% CI ${fmtPct(clv.ciLow, 2, true)} to ${fmtPct(clv.ciHigh, 2, true)}</div></div>
  </div>

  <div class="split">
    <section class="card">
      <h2>Calibration plot</h2>
      <p class="muted">Predicted win probability vs observed win rate for the market-informed model. Dashed line = perfect calibration. Bars = 95% Wilson intervals. Hollow gray squares = closing-line baseline.</p>
      ${calibrationChart(cal)}
    </section>
    <section class="card">
      <h2>Calibration bins</h2>
      ${calibrationTable(cal)}
      <p class="muted">Five fixed probability bins across ${esc(informedCal.n ?? sep.pairedN ?? "—")} paired games. ECE ${fmtPct(informedCal.ece ?? base.modelInformedEce, 2)}.</p>
    </section>
  </div>

  <section class="card">
    <h2>Brier score vs. closing line</h2>
    <table>
      <thead><tr><th>Test</th><th class="r">Games</th><th class="r">Brier</th><th class="r">Log-loss</th><th class="r">ECE</th></tr></thead>
      <tbody>
        <tr><td>Model only (no market)</td><td class="r">${esc((sep.modelOnly || {}).n ?? "—")}</td><td class="r">${fmt((sep.modelOnly || {}).brier)}</td><td class="r">${fmt((sep.modelOnly || {}).logLoss)}</td><td class="r">${fmtPct((sep.modelOnly || {}).ece, 2)}</td></tr>
        <tr><td>Market-informed (w=${fmt(sep.blendWeight, 2)})</td><td class="r">${esc((sep.marketInformed || {}).n ?? "—")}</td><td class="r">${fmt((sep.marketInformed || {}).brier)}</td><td class="r">${fmt((sep.marketInformed || {}).logLoss)}</td><td class="r">${fmtPct((sep.marketInformed || {}).ece, 2)}</td></tr>
        <tr><td>Closing line baseline</td><td class="r">${esc((sep.marketOnly || {}).n ?? "—")}</td><td class="r">${fmt((sep.marketOnly || {}).brier)}</td><td class="r">${fmt((sep.marketOnly || {}).logLoss)}</td><td class="r">${fmtPct((sep.marketOnly || {}).ece, 2)}</td></tr>
      </tbody>
    </table>
    <p style="margin-top:10px">Paired Brier improvement vs closing line: <strong class="${Number(informedVsMarket.low) > 0 ? "good" : "warn"}">${fmt(informedVsMarket.mean)}</strong> · 95% CI ${fmt(informedVsMarket.low)} to ${fmt(informedVsMarket.high)} · n=${esc(informedVsMarket.n ?? sep.pairedN ?? "—")}. Positive means the model beats the closing line. This interval includes zero, so the report claims no edge.</p>
  </section>

  <section class="card">
    <h2>Realized CLV</h2>
    <div class="cards" style="margin-top:4px">
      <div class="kpi"><div class="label">Mean CLV</div><div class="value ${isNum(clv.mean) && Number(clv.mean) > 0 ? "good" : "warn"}">${fmtPct(clv.mean, 2, true)}</div><div class="sub">n=${esc(clv.n ?? 0)} bets with open and closing prices</div></div>
      <div class="kpi"><div class="label">95% interval</div><div class="value sky">${fmtPct(clv.ciLow, 2, true)} to ${fmtPct(clv.ciHigh, 2, true)}</div><div class="sub">${Number(clv.ciLow) > 0 ? "Above zero" : "Includes zero"} · not proven positive</div></div>
      <div class="kpi" style="grid-column: span 2"><div class="label">Source</div><div class="value" style="font-size:14px">${esc(clv.source || "ESPN closing odds proxy")}</div><div class="sub">Closing CLV is measured against observed closing prices, not a sharp book.</div></div>
    </div>
  </section>

  <section class="card">
    <h2>How to read this page</h2>
    <ul>
      <li>${esc(dataset.binaryGames ?? "—")} binary games and ${esc(dataset.soccerGames ?? "—")} soccer games come from real completed ESPN games with open/close Core v2 odds. No synthetic odds are used.</li>
      <li>Model only never sees odds. Market-informed blends the model with closing no-vig odds at weight ${fmt(sep.blendWeight, 2)}.</li>
      <li>Soccer three-way RPS: ${fmt(soccer.meanRps)} vs baseline ${fmt(soccer.baselineMeanRps)} over ${esc(soccer.games ?? "—")} scored games (lower is better).${Number(soccer.marketBenchmarkGames) > 0 ? ` De-vigged closing three-way market benchmark: ${fmt(soccer.marketMeanRps)} over ${esc(soccer.marketBenchmarkGames)} games; 0.15 market blend: ${fmt(soccer.blendedMeanRps)}.` : ""}</li>
      ${devigAB && devigAB.methods ? `<li>De-vig A/B on the chronological holdout (${esc(devigAB.holdoutGames ?? "—")} games, same model-only probability): model-informed Brier standard ${fmt(devigAB.methods.standard && devigAB.methods.standard.modelInformedBrier)}, shin ${fmt(devigAB.methods.shin && devigAB.methods.shin.modelInformedBrier)}, power ${fmt(devigAB.methods.power && devigAB.methods.power.modelInformedBrier)} (lower is better).</li>` : ""}
      <li>Evidence gate: at least ${esc(ev.minGames ?? 500)} paired games, paired Brier improvement 95% CI entirely above zero, and CLV 95% CI entirely above zero. Current status: <strong>${esc(status)}</strong>.</li>
    </ul>
  </section>

  <footer>Generated by <code>scripts/build-performance-page.js</code> from <code>reports/calibration-report.json</code>. Rebuild with <code>npm run performance:build</code>. Paper-trading and research tool only; not betting advice.</footer>
</main>
</body>
</html>
`;
}

function buildPerformancePage(options = {}) {
  const root = path.resolve(options.root || ROOT);
  const reportPath = path.resolve(options.reportPath || path.join(root, "reports", "calibration-report.json"));
  const outPath = path.resolve(options.outPath || path.join(root, "performance.html"));
  const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  const html = renderPerformancePage(report);
  if (options.check) {
    const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, "utf8") : "";
    return { ok: current === html, outPath, report, html };
  }
  fs.writeFileSync(outPath, html, "utf8");
  return { ok: true, outPath, report, html };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const val = (flag) => { const i = args.indexOf(flag); return i >= 0 && args[i + 1] ? args[i + 1] : undefined; };
  const check = args.includes("--check");
  const res = buildPerformancePage({
    reportPath: val("--report"), outPath: val("--out"), check
  });
  if (check) {
    if (!res.ok) {
      console.error("performance.html is stale. Run npm run performance:build.");
      process.exit(1);
    }
    console.log(`Performance page is current (${path.relative(ROOT, res.outPath)}).`);
  } else {
    console.log(`Wrote ${path.relative(ROOT, res.outPath)} (${res.report.evidence ? res.report.evidence.status : "status missing"}).`);
  }
}

module.exports = { renderPerformancePage, buildPerformancePage };
