/* ═══════════════════════════════════════════════════════════════════════
 * model-governance.js — Champion / Challenger Shadow Evaluation (UMD)
 *
 * Developer Notes:
 * - Evaluates candidate model-blend configurations on chronological data in
 *   shadow mode. Nothing is promoted automatically: the result is a
 *   recommendation that requires full sample gates, paired holdout improvement,
 *   BH-FDR control and calibration limits.
 * - Pure module: no DOM, no network, no global state.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./stats-utils.js"));
  else root.ModelGovernance = factory(root.StatsUtils);
})(typeof globalThis !== "undefined" ? globalThis : this, function(_SU) {
  "use strict";

  const SU = _SU || {
    clampProb: p => (Number.isFinite(p) ? Math.min(0.9985, Math.max(0.0015, p)) : 0.5),
    logit: p => { const c = Math.min(0.9985, Math.max(0.0015, Number.isFinite(p) ? p : 0.5)); return Math.log(c / (1 - c)); },
    sigmoid: z => Math.min(0.9985, Math.max(0.0015, 1 / (1 + Math.exp(-Math.max(-30, Math.min(30, z)))))),
    finite: v => { if (v === null || v === undefined || v === "" || typeof v === "boolean") return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
  };
  const { clampProb, logit, sigmoid, finite } = SU;
  const brier = (y, p) => (clampProb(p) - y) * (clampProb(p) - y);
  const logLoss = (y, p) => { const c = clampProb(p); return -(y * Math.log(c) + (1 - y) * Math.log(1 - c)); };
  function nf(v) { const n = finite(v); return n !== null && n > 0 && n < 1 ? n : null; }

  const DEFAULT_CANDIDATES = Object.freeze([
    { id: "market_anchor", label: "Market Anchor (35% model)", blendWeight: 0.35, shrinkToMarket: 0, calibration: "none" },
    { id: "balanced_shrunk", label: "Balanced Shrunk (55% model, 10% shrink)", blendWeight: 0.55, shrinkToMarket: 0.10, calibration: "none" },
    { id: "model_heavy", label: "Model Heavy (80% model)", blendWeight: 0.80, shrinkToMarket: 0, calibration: "none" },
    { id: "calibrated_65", label: "Calibrated 65% (Platt on train)", blendWeight: 0.65, shrinkToMarket: 0, calibration: "fit" }
  ]);
  const DEFAULT_INCUMBENT = Object.freeze({ id: "incumbent", label: "Incumbent (65% model)", blendWeight: 0.65, shrinkToMarket: 0, calibration: "none" });

  function ece(preds, ys, bins = 10) {
    if (!SU.ece) {
      if (!preds.length || preds.length !== ys.length) return null;
      const acc = Array.from({ length: bins }, () => ({ n: 0, p: 0, y: 0 }));
      for (let i = 0; i < preds.length; i++) {
        const b = acc[Math.min(bins - 1, Math.floor(clampProb(preds[i]) * bins))];
        b.n++; b.p += clampProb(preds[i]); b.y += ys[i];
      }
      let out = 0;
      for (const b of acc) if (b.n > 0) out += (b.n / preds.length) * Math.abs(b.p / b.n - b.y / b.n);
      return Number(out.toFixed(4));
    }
    return SU.ece(preds, ys, bins);
  }

  function normalizeRows(input) {
    const rows = Array.isArray(input) ? input : (input && Array.isArray(input.rows) ? input.rows : []);
    const out = [];
    rows.forEach((r, idx) => {
      if (!r || typeof r !== "object") return;
      const y = finite(r.homeWon ?? r.actualHomeWin ?? r.y);
      const pMarket = nf(r.marketHomeProb ?? r.marketProb ?? r.market);
      const pModel = nf(r.modelHomeProb ?? r.modelProb ?? r.model);
      if ((y !== 0 && y !== 1) || (pMarket === null && pModel === null)) return;
      out.push({
        index: idx,
        startTimestamp: finite(r.startTimestamp ?? r.dateMs ?? r.ts) ?? 0,
        league: String(r.league || "").toUpperCase(),
        sport: String(r.sport || "").toLowerCase(),
        homeWon: y,
        marketHomeProb: pMarket,
        modelHomeProb: pModel
      });
    });
    out.sort((a, b) => (a.startTimestamp - b.startTimestamp) || (a.index - b.index));
    return out;
  }

  function splitChronological(rows, trainFraction = 0.7) {
    const n = rows.length;
    if (!n) return { train: [], holdout: [] };
    const frac = Number.isFinite(Number(trainFraction)) ? Math.min(0.9, Math.max(0.2, Number(trainFraction))) : 0.7;
    const cut = Math.max(1, Math.min(n - 1, Math.floor(n * frac)));
    if (n < 2) return { train: rows.slice(), holdout: [] };
    return { train: rows.slice(0, cut), holdout: rows.slice(cut) };
  }

  function baseLogit(row, cand) {
    const pM = row.marketHomeProb, pMod = row.modelHomeProb;
    if (pM === null && pMod === null) return null;
    if (pM === null) return logit(pMod);
    if (pMod === null) return logit(pM);
    const w = Math.min(1, Math.max(0, finite(cand.blendWeight) ?? 0.65));
    const blended = (1 - w) * logit(pM) + w * logit(pMod);
    const shrink = Math.min(0.9, Math.max(0, finite(cand.shrinkToMarket) ?? 0));
    return shrink > 0 ? (1 - shrink) * blended + shrink * logit(pM) : blended;
  }

  function fitPlatt(rows, cand, opts = {}) {
    const l2 = Math.max(0, finite(opts.l2) ?? 0.01);
    const iterations = Math.max(20, Math.min(400, Math.floor(finite(opts.iterations) ?? 160)));
    let temp = 1, bias = 0;
    const data = [];
    for (const r of rows) { const z = baseLogit(r, cand); if (z !== null) data.push({ z, y: r.homeWon }); }
    if (data.length < 12) return { temp: 1, bias: 0, fitSamples: data.length, fitted: false };
    const lr = 0.25;
    for (let it = 0; it < iterations; it++) {
      let gt = 0, gb = 0;
      for (const d of data) {
        const p = sigmoid(temp * d.z + bias);
        const err = p - d.y;
        gt += err * d.z;
        gb += err;
      }
      const n = data.length;
      gt = gt / n + l2 * (temp - 1);
      gb = gb / n + l2 * bias;
      temp = Math.max(0.25, Math.min(4, temp - lr * gt));
      bias = Math.max(-1.5, Math.min(1.5, bias - lr * gb));
    }
    return { temp: Number(temp.toFixed(4)), bias: Number(bias.toFixed(4)), fitSamples: data.length, fitted: true };
  }

  function evaluateCandidate(rows, cand, opts = {}) {
    const split = opts.split || splitChronological(rows, opts.trainFraction);
    const cal = cand.calibration === "fit" ? fitPlatt(split.train, cand, opts) : { temp: 1, bias: 0, fitSamples: 0, fitted: false };
    const predict = (row) => {
      const z = baseLogit(row, cand);
      if (z === null) return null;
      return sigmoid(cal.temp * z + cal.bias);
    };
    const holdout = [];
    for (const r of split.holdout) {
      const p = predict(r);
      if (p !== null) holdout.push({ row: r, p });
    }
    const minTotal = Math.max(2, Math.floor(finite(opts.minTotal) ?? 200));
    const minHoldout = Math.max(2, Math.floor(finite(opts.minHoldout) ?? 60));
    const preds = holdout.map(h => h.p);
    const ys = holdout.map(h => h.row.homeWon);
    const n = holdout.length;
    const metrics = {
      trainRows: split.train.length,
      holdoutRows: n,
      brier: n ? Number((holdout.reduce((s, h) => s + brier(h.row.homeWon, h.p), 0) / n).toFixed(4)) : null,
      logLoss: n ? Number((holdout.reduce((s, h) => s + logLoss(h.row.homeWon, h.p), 0) / n).toFixed(4)) : null,
      ece: ece(preds, ys, 10),
      calibration: { ...cal }
    };
    const gate = {
      passed: false,
      minTotal,
      minHoldout,
      totalRows: rows.length,
      holdoutRows: n,
      reasons: []
    };
    if (rows.length < minTotal) gate.reasons.push(`total sample ${rows.length} < ${minTotal}`);
    if (n < minHoldout) gate.reasons.push(`holdout sample ${n} < ${minHoldout}`);
    gate.samplesPassed = gate.reasons.length === 0;
    return { id: cand.id, label: cand.label || cand.id, config: { ...cand }, metrics, gate, _holdout: holdout };
  }

  function pairedStats(incumbentHoldout, candidateHoldout) {
    const incMap = new Map(incumbentHoldout.map(h => [h.row.index, h]));
    const diffs = [];
    for (const h of candidateHoldout) {
      const inc = incMap.get(h.row.index);
      if (!inc) continue;
      diffs.push(logLoss(h.row.homeWon, inc.p) - logLoss(h.row.homeWon, h.p));
    }
    const n = diffs.length;
    if (!n) return { n: 0, meanImprovement: null, se: null, tStat: null, pValue: null, ci95: [null, null] };
    const mean = diffs.reduce((s, v) => s + v, 0) / n;
    let ss = 0;
    for (const v of diffs) ss += (v - mean) * (v - mean);
    const sd = n > 1 ? Math.sqrt(ss / (n - 1)) : 0;
    const se = n > 0 ? sd / Math.sqrt(n) : null;
    const tStat = se && se > 1e-12 ? mean / se : null;
    const pValue = tStat === null ? (n && mean > 0 ? 0 : 1) : 0.5 * (1 - erf(Math.abs(tStat) / Math.SQRT2));
    const crit = n <= 31 ? (requireT95(n - 1)) : 1.959963984540054;
    const half = crit * (se || 0);
    return {
      n,
      meanImprovement: Number(mean.toFixed(5)),
      se: Number((se || 0).toFixed(5)),
      tStat: tStat === null ? null : Number(tStat.toFixed(3)),
      pValue: Number(pValue.toFixed(5)),
      ci95: [Number((mean - half).toFixed(5)), Number((mean + half).toFixed(5))]
    };
  }

  function erf(x) {
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * ax);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
    return sign * y;
  }
  function requireT95(df) {
    const T95 = [12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086, 2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042];
    const d = Math.floor(df);
    return d >= 1 && d <= 30 ? T95[d - 1] : 1.959963984540054;
  }

  // Benjamini-Hochberg adjusted q-values; input array of {id, pValue}.
  function bhAdjust(entries) {
    const valid = entries.filter(e => e && Number.isFinite(e.pValue)).map(e => ({ ...e }));
    valid.sort((a, b) => a.pValue - b.pValue);
    const m = valid.length;
    let running = 1;
    for (let i = m - 1; i >= 0; i--) {
      const q = Math.min(running, (valid[i].pValue * m) / (i + 1));
      running = q;
      valid[i].qValue = Number(Math.min(1, q).toFixed(5));
    }
    const out = new Map(valid.map(v => [v.id, v.qValue]));
    return out;
  }

  function runShadowChallenge(input, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const rows = normalizeRows(input);
    const alpha = Number.isFinite(Number(opts.alpha)) ? Math.min(0.5, Math.max(0.001, Number(opts.alpha))) : 0.10;
    const eceMax = Number.isFinite(Number(opts.eceMax)) ? Number(opts.eceMax) : 0.06;
    const candidates = Array.isArray(opts.candidates) && opts.candidates.length ? opts.candidates : DEFAULT_CANDIDATES;
    const incumbent = Object.assign({}, DEFAULT_INCUMBENT, opts.incumbent || {});
    const split = splitChronological(rows, opts.trainFraction);
    const evalOpts = { ...opts, split };
    const incumbentRes = evaluateCandidate(rows, incumbent, evalOpts);
    const results = candidates.map(c => {
      const er = evaluateCandidate(rows, c, evalOpts);
      const paired = pairedStats(incumbentRes._holdout, er._holdout);
      return { ...er, paired };
    });
    const qMap = bhAdjust(results.map(r => ({ id: r.id, pValue: r.paired.pValue })));
    for (const r of results) {
      r.qValue = qMap.has(r.id) ? qMap.get(r.id) : null;
      const gate = r.gate;
      if (gate.samplesPassed) {
        if (!(r.metrics.logLoss < incumbentRes.metrics.logLoss)) gate.reasons.push("holdout log-loss did not beat incumbent");
        if (!(r.paired.meanImprovement > 0)) gate.reasons.push("paired log-loss improvement is not positive");
        if (r.qValue === null || r.qValue > alpha) gate.reasons.push(`FDR q=${r.qValue === null ? "n/a" : r.qValue} > ${alpha}`);
        const eceLimit = Math.max(eceMax, (incumbentRes.metrics.ece ?? 0) + 0.01);
        if (r.metrics.ece === null || r.metrics.ece > eceLimit) gate.reasons.push(`holdout ECE ${r.metrics.ece} > ${eceLimit.toFixed(4)}`);
        gate.passed = gate.reasons.length === 0;
      }
    }
    const gated = results.filter(r => r.gate.passed).sort((a, b) => b.paired.meanImprovement - a.paired.meanImprovement);
    const champion = gated[0] || null;
    const promotion = {
      promote: Boolean(champion),
      championId: champion ? champion.id : null,
      reason: champion
        ? `${champion.label} beat the incumbent on chronological holdout (paired log-loss +${champion.paired.meanImprovement}, q=${champion.qValue}, ECE ${champion.metrics.ece}).`
        : (rows.length < (Math.max(2, Math.floor(finite(opts.minTotal) ?? 200)))
          ? `Hold: ${rows.length} labeled games is below the ${Math.max(2, Math.floor(finite(opts.minTotal) ?? 200))}-game gate.`
          : "Hold: no candidate passed all shadow gates (holdout log-loss, paired improvement, BH-FDR q and ECE)."),
      manualReviewRequired: true
    };
    const strip = (r) => ({
      id: r.id, label: r.label, config: r.config, metrics: r.metrics, gate: r.gate,
      paired: r.paired, qValue: r.qValue,
      holdoutPredictions: r._holdout.length
    });
    return {
      schema: "model-shadow-challenge-v1",
      generatedAt: Date.now(),
      method: "chronological-70-30-holdout-shadow-no-auto-promotion",
      totalRows: rows.length,
      trainRows: split.train.length,
      holdoutRows: split.holdout.length,
      alpha,
      eceMax,
      incumbent: strip(incumbentRes),
      candidates: results.map(strip),
      promotion,
      note: "Shadow evaluation only. Production weights are not changed automatically."
    };
  }

  function rowsFromBacktest(bt) {
    if (!bt || typeof bt !== "object") return [];
    const src = Array.isArray(bt.evaluatedGames) ? bt.evaluatedGames : [];
    return normalizeRows(src);
  }

  return Object.freeze({
    DEFAULT_CANDIDATES,
    DEFAULT_INCUMBENT,
    normalizeRows,
    splitChronological,
    fitPlatt,
    evaluateCandidate,
    pairedStats,
    bhAdjust,
    runShadowChallenge,
    rowsFromBacktest
  });
});
