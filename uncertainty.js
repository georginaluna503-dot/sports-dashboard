/* ═══════════════════════════════════════════════════════════════════════
 * uncertainty.js — Confidence Bands, t-Intervals & Sample Gates (UMD)
 *
 * Developer Notes:
 * - Thin decision-grade formatting layer over stats-utils.js. Wilson
 *   intervals are used for proportions; t-based intervals for mean
 *   returns / ROI / CLV with small samples.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./stats-utils.js"));
  else root.Uncertainty = factory(root.StatsUtils);
})(typeof globalThis !== "undefined" ? globalThis : this, function(SU) {
  "use strict";
  if (!SU) throw new Error("uncertainty.js requires stats-utils.js");
  const { Z95, clamp, finite, tCritical95, wilsonInterval, proportionBand, meanCi95 } = SU;
  const finiteOrNull = finite;

  /**
   * Count-based sample gate with an optional statistical-power gate. When
   * `opts.powerGate` is given, the gate passes only if count >= minN AND the
   * power gate passed (80% power for the target effect).
   */
  function sampleGate(n, minN = 30, opts = {}) {
    const count = Math.max(0, Math.floor(finiteOrNull(n) || 0));
    const need = Math.max(1, Math.floor(finiteOrNull(minN) || 30));
    const power = opts && opts.powerGate && typeof opts.powerGate === "object" ? opts.powerGate : null;
    const countOk = count >= need;
    const powerOk = !power || power.passed === true;
    const passed = countOk && powerOk;
    const powerSuffix = power
      ? (power.requiredN !== null && power.requiredN !== undefined
        ? `, power ${powerOk ? "PASSED" : "FAILED"} ${count}/${power.requiredN}`
        : `, power ${powerOk ? "PASSED" : "FAILED"} (variance unavailable)`)
      : "";
    return {
      n: count, minN: need, passed, countOk, powerOk, powerGate: power,
      label: passed ? "OK" : "SMALL",
      shortfall: Math.max(0, need - count),
      requiredN: power && power.requiredN !== null && power.requiredN !== undefined ? Math.max(need, power.requiredN) : need,
      text: passed ? `OK (n=${count}/${need}${powerSuffix})` : `SMALL (n=${count}/${need}${powerSuffix})`
    };
  }

  /** One-sided-mean power gate for unit returns (ROI) using sample standard deviation. */
  function returnsPowerGate(unitReturns, opts = {}) {
    const vals = (Array.isArray(unitReturns) ? unitReturns : []).map(finiteOrNull).filter(v => v !== null);
    const n = vals.length;
    const mean = n ? vals.reduce((s, v) => s + v, 0) / n : 0;
    const sd = n > 1 ? Math.sqrt(vals.reduce((s, v) => s + (v - mean) ** 2, 0) / (n - 1)) : null;
    return SU.powerGate({
      n, sd,
      targetEffect: finiteOrNull(opts.targetEffect) ?? 0.02,
      minN: Math.max(1, Math.floor(finiteOrNull(opts.minN) ?? 100))
    });
  }

  function fmtSignedPct(v, digits = 1) {
    const n = finiteOrNull(v);
    if (n === null) return "—";
    return `${SU.signedPct(n, digits)}`;
  }

  function fmtPctBand(prob, n, digits = 1) {
    const p = finiteOrNull(prob);
    if (p === null) return "—";
    const band = proportionBand(p > 1 ? p / 100 : p, n);
    if (!band) return `${(p > 1 ? p : p * 100).toFixed(digits)}% (n=0)`;
    return `${(band.p * 100).toFixed(digits)}% ±${(band.halfWidth * 100).toFixed(digits)}%`;
  }

  function fmtMeanBandPct(values, digits = 1) {
    const ci = meanCi95((Array.isArray(values) ? values : []).map(finiteOrNull).filter(v => v !== null));
    if (ci.mean === null) return "—";
    if (ci.halfWidth === null) return `${SU.signedPct(ci.mean, digits)} (n=1, no CI)`;
    return `${SU.signedPct(ci.mean, digits)} ±${ci.halfWidth.toFixed(digits)}% (n=${ci.n})`;
  }

  function fmtMeanBand(values, digits = 4) {
    const ci = meanCi95(values);
    if (ci.mean === null) return "—";
    if (ci.halfWidth === null) return `${ci.mean.toFixed(digits)} (n=1)`;
    return `${ci.mean.toFixed(digits)} ±${ci.halfWidth.toFixed(digits)} (n=${ci.n})`;
  }

  function roiCi95(unitReturns) {
    const scaled = (Array.isArray(unitReturns) ? unitReturns : [])
      .map(finiteOrNull).filter(v => v !== null).map(v => v * 100);
    return meanCi95(scaled);
  }

  return Object.freeze({
    Z95, tCritical95, wilsonInterval, proportionBand, meanCi95, sampleGate, returnsPowerGate, powerGate: SU.powerGate,
    fmtSignedPct, fmtPctBand, fmtMeanBandPct, fmtMeanBand, roiCi95
  });
});
