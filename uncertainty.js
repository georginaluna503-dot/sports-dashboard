/* ═══════════════════════════════════════════════════════════════════════
 * uncertainty.js — Confidence Bands, t-Intervals & Sample Gates (UMD)
 *
 * Developer Notes:
 * - Pure statistics helpers used by the dashboard for decision-grade
 *   uncertainty labels. No DOM, no network, no engine state.
 * - Wilson intervals are used for proportions; t-based intervals are used
 *   for mean returns / ROI / CLV with small samples.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.Uncertainty = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const Z95 = 1.959963984540054;
  const T95 = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
    2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086,
    2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042
  ];

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function finiteOrNull(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function tCritical95(df) {
    const d = Math.floor(Number(df));
    if (!Number.isFinite(d) || d < 1) return null;
    if (d <= 30) return T95[d - 1];
    return Z95;
  }

  function wilsonInterval(successes, n, z = Z95) {
    const k = finiteOrNull(successes);
    const count = finiteOrNull(n);
    if (k === null || count === null || count <= 0) return null;
    const zz = finiteOrNull(z) || Z95;
    const kc = clamp(k, 0, count);
    const p = kc / count;
    const z2 = zz * zz;
    const denom = 1 + z2 / count;
    const center = (p + z2 / (2 * count)) / denom;
    const half = (zz / denom) * Math.sqrt((p * (1 - p)) / count + z2 / (4 * count * count));
    const low = clamp(center - half, 0, 1);
    const high = clamp(center + half, 0, 1);
    return { p, low, high, halfWidth: (high - low) / 2, n: count, z: zz, method: "wilson" };
  }

  function proportionBand(p, n, z = Z95) {
    const prob = finiteOrNull(p);
    const count = finiteOrNull(n);
    if (prob === null || count === null || count <= 0) return null;
    const pc = clamp(prob, 0, 1);
    const zz = finiteOrNull(z) || Z95;
    // Wilson score interval stays inside [0, 1] and behaves better for small n.
    const w = wilsonInterval(pc * count, count, zz);
    return w ? { ...w, p: pc } : null;
  }

  function meanCi95(values, z = Z95) {
    const arr = (Array.isArray(values) ? values : []).map(finiteOrNull).filter(v => v !== null);
    const n = arr.length;
    if (!n) return { mean: null, sd: null, se: null, low: null, high: null, halfWidth: null, n: 0, critical: null };
    const mean = arr.reduce((s, v) => s + v, 0) / n;
    if (n < 2) return { mean, sd: null, se: null, low: null, high: null, halfWidth: null, n, critical: null };
    let ss = 0;
    for (const v of arr) ss += (v - mean) * (v - mean);
    const sd = Math.sqrt(ss / (n - 1));
    const se = sd / Math.sqrt(n);
    const crit = n <= 31 ? tCritical95(n - 1) : (finiteOrNull(z) || Z95);
    const half = crit * se;
    return { mean, sd, se, low: mean - half, high: mean + half, halfWidth: half, n, critical: crit, method: "t" };
  }

  function sampleGate(n, minN = 30) {
    const count = Math.max(0, Math.floor(finiteOrNull(n) || 0));
    const need = Math.max(1, Math.floor(finiteOrNull(minN) || 30));
    const passed = count >= need;
    return {
      n: count,
      minN: need,
      passed,
      label: passed ? "OK" : "SMALL",
      shortfall: Math.max(0, need - count),
      text: passed ? `OK (n=${count}/${need})` : `SMALL (n=${count}/${need})`
    };
  }

  function fmtSignedPct(v, digits = 1) {
    const n = finiteOrNull(v);
    if (n === null) return "—";
    return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
  }

  function fmtPctBand(prob, n, digits = 1) {
    const p = finiteOrNull(prob);
    if (p === null) return "—";
    const band = proportionBand(p > 1 ? p / 100 : p, n);
    if (!band) return `${(p > 1 ? p : p * 100).toFixed(digits)}% (n=0)`;
    return `${(band.p * 100).toFixed(digits)}% ±${(band.halfWidth * 100).toFixed(digits)}%`;
  }

  function fmtMeanBandPct(values, digits = 1) {
    const ci = meanCi95((Array.isArray(values) ? values : []).map(v => finiteOrNull(v)).filter(v => v !== null).map(v => v));
    if (ci.mean === null) return "—";
    if (ci.halfWidth === null) return `${fmtSignedPct(ci.mean, digits)} (n=1, no CI)`;
    return `${fmtSignedPct(ci.mean, digits)} ±${ci.halfWidth.toFixed(digits)}% (n=${ci.n})`;
  }

  function fmtMeanBand(values, digits = 4) {
    const ci = meanCi95(values);
    if (ci.mean === null) return "—";
    if (ci.halfWidth === null) return `${ci.mean.toFixed(digits)} (n=1)`;
    return `${ci.mean.toFixed(digits)} ±${ci.halfWidth.toFixed(digits)} (n=${ci.n})`;
  }

  function roiCi95(unitReturns) {
    // Input: per-bet returns as fractions of stake (e.g. +0.83 / -1). Output in percent.
    const scaled = (Array.isArray(unitReturns) ? unitReturns : [])
      .map(finiteOrNull).filter(v => v !== null).map(v => v * 100);
    return meanCi95(scaled);
  }

  return Object.freeze({
    Z95,
    tCritical95,
    wilsonInterval,
    proportionBand,
    meanCi95,
    sampleGate,
    fmtSignedPct,
    fmtPctBand,
    fmtMeanBandPct,
    fmtMeanBand,
    roiCi95
  });
});
