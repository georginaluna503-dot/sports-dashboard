/* forward-gates-ui.js — Renders the ordered forward gates, stake policy and slices (UMD). */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.ForwardGatesUi = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  const esc = (s) => String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const num = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : Number(v).toFixed(d));
  const sgn = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : `${Number(v) >= 0 ? "+" : ""}${Number(v).toFixed(d)}`);

  function ciPct(m, kind) {
    if (!m || m.n <= 0 || m.ciLow === null || m.ciHigh === null) return "—";
    if (kind === "clv") return `${m.meanPct === null || m.meanPct === undefined ? "—" : `${sgn(m.meanPct)}%`} [${num(m.ciLow)}%, ${num(m.ciHigh)}%]`;
    if (kind === "roi") return `${m.meanPct === null || m.meanPct === undefined ? "—" : `${sgn(m.meanPct)}%`} [${num(m.ciLow)}%, ${num(m.ciHigh)}%]`;
    return `${sgn(m.mean, 4)} [${num(m.ciLow, 4)}, ${num(m.ciHigh, 4)}]`;
  }

  function render(gates, slices) {
    if (!gates || !Array.isArray(gates.gates) || !gates.gates.length) return "";
    const gateRows = gates.gates.map(g => {
      const passed = g.passed === true || g.status === "PASS";
      const detail = String(g.text || "").replace(/^(PASS|HOLD)\s*·\s*/i, "");
      return `<div class="flex items-start gap-2 rounded-lg bg-slate-950/60 px-2.5 py-2 text-[11px]">
        <span class="mt-0.5 rounded px-1.5 py-0.5 text-[10px] font-semibold ${passed ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"}">${passed ? "PASS" : "HOLD"}</span>
        <div><span class="font-semibold text-white">${g.order}. ${esc(g.label)}</span> <span class="text-slate-300">${esc(detail)}</span></div>
      </div>`;
    }).join("");
    const sp = gates.stakePolicy || {};
    const stakeTxt = sp.mode === "proven-repeatable"
      ? `Proven repeatable edge: <strong>small Kelly sizing</strong> after manual review. ${esc(sp.note || "")}`
      : (sp.paperOnly
        ? `Paper mode: <strong>0.00× live stakes</strong>. ${esc(sp.note || "")}`
        : `Tiny test stakes eligible: <strong>${esc((sp.liveStakeRangeX || [0.10, 0.25]).join("–"))}× Kelly</strong> after manual review. ${esc(sp.note || "")}`);
    const sliceList = Array.isArray(slices) ? slices : [];
    const sliceRows = sliceList.map(s => {
      const g = s.gates || {};
      const passed = g.proven === true;
      const early = g.earlyEvidenceEligible === true;
      const label = passed ? "PROVEN" : (early ? "EARLY" : "HOLD");
      const cls = passed ? "bg-emerald-500/15 text-emerald-300" : (early ? "bg-sky-500/15 text-sky-300" : "bg-amber-500/15 text-amber-300");
      return `<tr><td class="px-2 py-1 text-slate-200">${esc(s.label)}</td><td class="px-2 py-1 text-right text-slate-300">${s.n ?? 0}</td><td class="px-2 py-1 text-right text-sky-300">${esc(ciPct(s.sharpClv, "clv"))}</td><td class="px-2 py-1 text-right text-indigo-300">${esc(ciPct(s.logLoss, "ll"))}</td><td class="px-2 py-1 text-right text-slate-300">${esc(ciPct(s.roi, "roi"))}</td><td class="px-2 py-1 text-right"><span class="rounded px-1.5 py-0.5 text-[10px] font-semibold ${cls}">${label}</span></td></tr>`;
    }).join("");
    const slicesHtml = sliceRows
      ? `<div class="mt-2 overflow-x-auto"><table class="w-full text-left text-[11px] tabular-nums"><thead class="text-[10px] uppercase text-slate-500"><tr><th class="px-2 py-1">Slice</th><th class="px-2 py-1 text-right">Settled</th><th class="px-2 py-1 text-right">Sharp CLV 95% CI</th><th class="px-2 py-1 text-right">Log-loss Δ 95% CI</th><th class="px-2 py-1 text-right">ROI 95% CI</th><th class="px-2 py-1 text-right">Status</th></tr></thead><tbody>${sliceRows}</tbody></table><p class="mt-1 text-[10px] text-slate-500">Slices use the same ordered gates and sample floors. Model-Only and Sharp-Anchor Lag are separate tracks. Forward Model is the frozen log's blended model; pure Model-Only and Sharp-Anchor Lag have no logged forward sample. Unlogged markets show 0 settled, not missing data.</p></div>`
      : "";
    return `<div class="mt-2 rounded-xl border border-[#2F3139] bg-slate-900/40 p-3">
      <div class="mb-1.5 text-xs font-semibold text-white">Three statistical gates (in order)</div>
      <div class="space-y-1">${gateRows}</div>
      <div class="mt-2 rounded-lg border border-slate-700 bg-slate-950/60 px-2.5 py-2 text-[11px] text-slate-300">${stakeTxt}</div>
      ${slicesHtml}
    </div>`;
  }

  return Object.freeze({ render });
});
