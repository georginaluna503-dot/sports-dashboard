// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * calibration.js — Calibration Records, Math, Labels & KPI Rendering
 *
 * Developer Notes:
 * - Owns the default calibration records, validators, scope/target labels,
 *   KPI rendering, fitting (runEspnCalibration), application (active
 *   params, probability calibration, margin sigma), and 3-way normalization.
 * - QuantEngine binds ratingStore and passes its shared math helpers into
 *   runEspnCalibration; UI modules read applied values and labels from here.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.Calibration = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  let _engineMath = null;
  function getEngineMath() {
    if (!_engineMath) {
      _engineMath = (typeof globalThis !== "undefined" && globalThis.EngineMath)
        || (typeof window !== "undefined" && window.EngineMath)
        || (typeof require === "function" ? require("./engine-math.js") : null);
    }
    return _engineMath;
  }

  const DEFAULT_SOURCE_LABEL = "Baseline";
  const DEFAULT_TENNIS_SERVE_EDGE = 0.07;
  const TENNIS_SERVE_EDGE_MIN = 0.02;
  const TENNIS_SERVE_EDGE_MAX = 0.14;

  const EVALUATION_SCOPES = Object.freeze({
    BASELINE: "baseline",
    IN_SAMPLE: "in-sample-not-held-out",
    OUT_OF_SAMPLE: "out-of-sample-chronological-holdout"
  });

  const CALIBRATION_TARGETS = Object.freeze({
    HOME_WIN: "home-win",
    SOCCER_POINTS_SHARE: "expected-points-share",
    HOME_WIN_OR_POINTS_SHARE: "home-win-or-expected-points-share"
  });

  const SCOPE_INFO = Object.freeze({
    [EVALUATION_SCOPES.BASELINE]: Object.freeze({ shortLabel: "Baseline", label: "Baseline", outOfSample: false }),
    [EVALUATION_SCOPES.IN_SAMPLE]: Object.freeze({ shortLabel: "In-sample", label: "In-sample", outOfSample: false }),
    [EVALUATION_SCOPES.OUT_OF_SAMPLE]: Object.freeze({ shortLabel: "OOS", label: "Out-of-sample (60/40)", outOfSample: true })
  });

  const TARGET_LABELS = Object.freeze({
    [CALIBRATION_TARGETS.SOCCER_POINTS_SHARE]: "Soccer points share",
    [CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE]: "Home win | Soccer points share"
  });

  function clampNum(v, lo, hi) { return getEngineMath().clamp(v, lo, hi); }
  function clampProbability(p) { return getEngineMath().clampProb(p); }
  function logitProbability(p) { const c = clampProbability(p); return Math.log(c / (1 - c)); }

  function getScopeInfo(scope) {
    return SCOPE_INFO[scope] || SCOPE_INFO[EVALUATION_SCOPES.BASELINE];
  }

  function getScopeLabel(scope, { short = false } = {}) {
    const info = getScopeInfo(scope);
    return short ? info.shortLabel : info.label;
  }

  function getTargetLabel(target) {
    return TARGET_LABELS[target] || "Home win";
  }

  function finiteCalibrationNumber(value, fallback) {
    if (value === null || value === undefined || value === "") return fallback;
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function getCalibrationTemp(value, fallback = 1.0) {
    const n = finiteCalibrationNumber(value, fallback);
    return n > 0 ? n : fallback;
  }

  function getCalibrationBias(value, fallback = 0.0) {
    return finiteCalibrationNumber(value, fallback);
  }

  function createProbCalRecord(overrides = {}) {
    const defaults = {
      temp: 1.0,
      bias: 0.0,
      brierCal: null,
      eceCal: null,
      brierInSample: null,
      eceInSample: null,
      tempInSample: 1.0,
      biasInSample: 0.0,
      sampleCount: 0,
      espnCount: 0,
      fitCount: 0,
      holdoutCount: 0,
      sourceLabel: DEFAULT_SOURCE_LABEL,
      evaluationScope: EVALUATION_SCOPES.BASELINE,
      target: CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE,
      ensembleWeights: null,
      marketWeight: null,
      marketShrinkWeight: 0,
      marketSkill: null,
      mcBlendWeight: 0.35,
      metaModel: null,
      bins: []
    };
    return { ...defaults, ...(overrides || {}) };
  }

  function createPropCalRecord(overrides = {}) {
    const defaults = {
      temp: 1.0,
      bias: 0.0,
      brierCal: null,
      eceCal: null,
      sampleCount: 0,
      sourceLabel: "Unfitted (Need >=30 held-out props)",
      bins: []
    };
    return { ...defaults, ...(overrides || {}) };
  }

  function createTennisCalRecord(overrides = {}) {
    const defaults = {
      serveEdge: DEFAULT_TENNIS_SERVE_EDGE,
      serveEdgeInSample: DEFAULT_TENNIS_SERVE_EDGE,
      priorServeEdge: DEFAULT_TENNIS_SERVE_EDGE,
      logLossInSample: null,
      logLossHoldout: null,
      priorLogLossHoldout: null,
      sampleCount: 0,
      setScoreCount: 0,
      oddsMatchCount: 0,
      fitCount: 0,
      holdoutCount: 0,
      walkForwardFolds: 0,
      rawBrier: null,
      calBrier: null,
      brierHoldout: null,
      priorBrierHoldout: null,
      rawLogLoss: null,
      calLogLoss: null,
      marketBrier: null,
      marketLogLoss: null,
      marketSampleSize: 0,
      uncertaintyGate: null,
      bySegment: {},
      grandSlamMatches: 0,
      grandSlamObservedBestOf5: 0,
      grandSlam: {},
      evaluationScope: EVALUATION_SCOPES.BASELINE,
      sourceLabel: DEFAULT_SOURCE_LABEL,
      sampleGate: { minSamples: 12, minHoldout: 5, passed: false, uncertainty: null },
      bins: []
    };
    return { ...defaults, ...(overrides || {}) };
  }

  function createDefaultCalibration() {
    return {
      elo: { logLossSum: 0, correct: 0, count: 0 },
      glicko2: { logLossSum: 0, correct: 0, count: 0 },
      lightgbm: { logLossSum: 0, correct: 0, count: 0 },
      probCal: createProbCalRecord(),
      propCal: createPropCalRecord(),
      tennis: createTennisCalRecord(),
      propBySport: {},
      bySport: {},
      sigmaBySport: {}
    };
  }

  function getActiveTennisCalibration(calibration) {
    const rec = calibration && calibration.tennis ? calibration.tennis : null;
    if (!rec) {
      return { serveEdge: DEFAULT_TENNIS_SERVE_EDGE, applied: false, grandSlam: {}, record: null };
    }
    const active = isCalibrationRecordActive(rec);
    const rawEdge = Number(rec.serveEdge);
    const edge = active && Number.isFinite(rawEdge)
      ? clampNum(rawEdge, TENNIS_SERVE_EDGE_MIN, TENNIS_SERVE_EDGE_MAX)
      : DEFAULT_TENNIS_SERVE_EDGE;
    return {
      serveEdge: edge,
      applied: active,
      grandSlam: rec.grandSlam && typeof rec.grandSlam === "object" ? rec.grandSlam : {},
      record: rec
    };
  }

  function renderCalibrationKpis(probCal, doc) {
    const cal = probCal || {};
    const scopeInfo = getScopeInfo(cal.evaluationScope);
    const brier = cal.brierCal === null || cal.brierCal === undefined ? null : Number(cal.brierCal);
    const ece = cal.eceCal === null || cal.eceCal === undefined ? null : Number(cal.eceCal);
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    const brierEl = targetDoc && typeof targetDoc.getElementById === "function" ? targetDoc.getElementById("kpiBrier") : null;
    if (brierEl) brierEl.textContent = Number.isFinite(brier) ? brier.toFixed(4) : "—";
    const eceEl = targetDoc && typeof targetDoc.getElementById === "function" ? targetDoc.getElementById("kpiEce") : null;
    if (eceEl) eceEl.textContent = Number.isFinite(ece) ? `${cal.sourceLabel || DEFAULT_SOURCE_LABEL} · ${scopeInfo.shortLabel} · ECE ${(ece * 100).toFixed(1)}%` : "ECE: —";
  }

  /* ── Calibration application (shrinkage toward prior) ─────────────── */
  // Production adjustments are applied only when the record passed its sample
  // gate and was fitted on the out-of-sample holdout.
  function isCalibrationRecordActive(rec) {
    if (!rec) return false;
    const scopeOk = rec.evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE;
    const gateOk = Boolean(rec.sampleGate && rec.sampleGate.passed === true);
    return scopeOk && gateOk;
  }

  function getActiveCalibrationParams(calibration, sportCat = null) {
    const pc = calibration?.probCal, priorTemp = 1.0;
    const nG = Math.max(0, finiteCalibrationNumber(pc?.sampleCount, 0));
    const globalActive = Boolean(pc && nG > 0 && isCalibrationRecordActive(pc));
    const spKey = sportCat ? String(sportCat).toLowerCase() : null;
    const spCal = spKey ? calibration?.bySport?.[spKey] : null;
    const nS = spCal ? finiteCalibrationNumber(spCal.sampleCount, 0) : 0;
    // A valid out-of-sample sport record must apply even when the pooled
    // global record is unavailable or did not pass its own gate. Blend only
    // toward an active global record; otherwise shrink toward the prior.
    // Shrink every sport/league fit toward its parent until it has at least
    // 100 held-out games. Thin fits keep only a small share of their own T/b.
    const FULL_HOLDOUT = 100;
    const holdoutShrink = (holdout, sample) => {
      const h = holdout > 0 ? holdout : sample;
      const coverage = Math.min(1, Math.max(0, h / FULL_HOLDOUT));
      return { h, coverage, w: coverage * (h / (h + 15)) };
    };
    const gHold = finiteCalibrationNumber(pc?.holdoutCount, 0);
    const gShrink = holdoutShrink(gHold, nG);
    if (spCal && nS >= 12 && isCalibrationRecordActive(spCal)) {
      const spHold = finiteCalibrationNumber(spCal.holdoutCount, 0);
      const spShrink = holdoutShrink(spHold, nS);
      const wS = spShrink.w;
      let baseTemp = priorTemp, baseBias = 0.0;
      if (globalActive) {
        const wG = gShrink.w;
        baseTemp = wG * getCalibrationTemp(pc.temp, priorTemp) + (1 - wG) * priorTemp;
        baseBias = wG * getCalibrationBias(pc.bias, 0.0);
      }
      const spTemp = getCalibrationTemp(spCal.temp, baseTemp);
      const spBias = getCalibrationBias(spCal.bias, baseBias);
      return {
        applied: true,
        temp: Number((wS * spTemp + (1 - wS) * baseTemp).toFixed(4)),
        bias: Number((wS * spBias + (1 - wS) * baseBias).toFixed(4)),
        count: nS,
        holdoutCount: spShrink.h > 0 ? spShrink.h : nS,
        sport: spKey
      };
    }
    if (!globalActive) return { applied: false, temp: priorTemp, bias: 0.0, count: 0, sport: "global" };
    const wG = gShrink.w;
    const gTempRaw = wG * getCalibrationTemp(pc.temp, priorTemp) + (1 - wG) * priorTemp;
    const gBias = wG * getCalibrationBias(pc.bias, 0.0);
    return { applied: true, temp: Number(gTempRaw.toFixed(4)), bias: Number(gBias.toFixed(4)), count: nG, holdoutCount: gHold > 0 ? gHold : nG, sport: "global" };
  }

  function normalizeEnsembleWeights(weights, k = 3) {
    if (!Array.isArray(weights) || weights.length < 2) return null;
    const n = Math.max(2, Number(k) || weights.length);
    const raw = Array.from({ length: n }, (_, i) => {
      const v = Number(weights[i]);
      return Number.isFinite(v) && v >= 0 ? v : NaN;
    });
    if (raw.some(v => !Number.isFinite(v))) return null;
    const sum = raw.reduce((a, b) => a + b, 0);
    if (!(sum > 0)) return null;
    return raw.map(v => Number((v / sum).toFixed(6)));
  }
  function getActiveEnsembleWeights(calibration, sportCat = null) {
    const prior = [0.45, 0.45, 0.10];
    const sk = sportCat ? String(sportCat).toLowerCase() : null;
    const sp = sk ? calibration?.bySport?.[sk] : null;
    const globalRec = calibration?.probCal || null;
    const pick = (rec, sportName) => {
      if (!rec || !isCalibrationRecordActive(rec)) return null;
      const w = normalizeEnsembleWeights(rec.ensembleWeights, 3);
      if (!w) return null;
      const shrinkRaw = Number(rec.marketShrinkWeight);
      const mcRaw = Number(rec.mcBlendWeight);
      return {
        weights: w,
        applied: true,
        source: "out-of-sample-chronological-holdout",
        sport: sportName,
        marketWeight: Number.isFinite(Number(rec.marketWeight)) ? clampNum(Number(rec.marketWeight), 0.25, 0.95) : null,
        marketShrinkWeight: Number((Number.isFinite(shrinkRaw) ? clampNum(shrinkRaw, 0, 0.75) : 0).toFixed(4)),
        mcBlendWeight: Number((Number.isFinite(mcRaw) ? clampNum(mcRaw, 0.05, 0.95) : 0.35).toFixed(4))
      };
    };
    const fromSport = sp && sp.sampleCount >= 12 ? pick(sp, sk) : null;
    if (fromSport) return fromSport;
    const fromGlobal = pick(globalRec, "global");
    if (fromGlobal) return fromGlobal;
    return { weights: prior, applied: false, source: "prior", sport: "prior", marketWeight: null, marketShrinkWeight: 0, mcBlendWeight: 0.35 };
  }
  function getMarketShrinkWeight(calibration, sportCat = null) {
    const sk = sportCat ? String(sportCat).toLowerCase() : null;
    const sp = sk ? calibration?.bySport?.[sk] : null;
    if (sp && sp.sampleCount >= 12 && isCalibrationRecordActive(sp)) {
      const v = Number(sp.marketShrinkWeight);
      if (Number.isFinite(v)) return Number(clampNum(v, 0, 0.75).toFixed(4));
    }
    const g = calibration?.probCal;
    if (g && isCalibrationRecordActive(g)) {
      const v = Number(g.marketShrinkWeight);
      if (Number.isFinite(v)) return Number(clampNum(v, 0, 0.75).toFixed(4));
    }
    return 0;
  }

  // Heavier regularization for extreme standalone probabilities while the
  // holdout sample is still thin (fewer than 100 games).
  function regularizeExtremeProbability(prob, sampleN = 0, opts = {}) {
    const x = clampProbability(prob);
    const minHoldout = Math.max(1, finiteCalibrationNumber(opts.minHoldout, 100));
    const n = Math.max(0, finiteCalibrationNumber(sampleN, 0));
    if (n >= minHoldout) return x;
    if (!(x > 0.70 || x < 0.30)) return x;
    const strength = 0.35 * (1 - n / minHoldout);
    return clampProbability(0.5 + (x - 0.5) * (1 - strength));
  }

  function calibrateProbability(calibration, rawProb, sportCat = null) {
    const p = clampProbability(rawProb), cal = getActiveCalibrationParams(calibration, sportCat);
    const fitted = clampProbability(1 / (1 + Math.exp(-(cal.temp * logitProbability(p) + cal.bias))));
    const sampleN = cal.holdoutCount !== undefined ? cal.holdoutCount : (cal.count || 0);
    return regularizeExtremeProbability(fitted, sampleN, { minHoldout: 100 });
  }

  function getCalibratedMarginSigma(calibration, sportCat, staticSigma) {
    const sk = String(sportCat || "other").toLowerCase();
    const rec = calibration?.sigmaBySport?.[sk];
    const n = rec ? Number(rec.sampleCount) : 0;
    if (!rec || !Number.isFinite(rec.sigma) || !Number.isFinite(n) || n < 4) return staticSigma;
    const w = n / (n + 20);
    const bounded = clampNum(rec.sigma, staticSigma * 0.78, staticSigma * 1.25);
    return Number((w * bounded + (1 - w) * staticSigma).toFixed(3));
  }

  /* ── Bounded 3-way normalization (keeps sum 1 and stays in bounds) ── */
  function normalizeBoundedThreeWay(home, away, draw) {
    const lo = 0.0015, hi = 0.9985, n = 3;
    const vals = [home, away, draw].map(v => {
      const x = Number(v);
      return Number.isFinite(x) && x > 0 ? x : 0;
    });
    const sum = vals[0] + vals[1] + vals[2];
    if (!(sum > 0)) return [1 / n, 1 / n, 1 / n];
    const p = vals.map(v => v / sum);
    if (p.every(v => v >= lo && v <= hi)) return p;
    // Bounded simplex projection: find tau so sum(clamp(p_i - lo - tau, 0, hi - lo)) = 1 - n*lo.
    const upper = hi - lo, target = 1 - n * lo;
    const xs = p.map(v => v - lo);
    let loTau = -1, hiTau = Math.max(...xs) + 1;
    for (let it = 0; it < 80; it++) {
      const mid = 0.5 * (loTau + hiTau);
      let s = 0;
      for (const x of xs) s += clampNum(x - mid, 0, upper);
      if (s > target) loTau = mid; else hiTau = mid;
    }
    const tau = 0.5 * (loTau + hiTau);
    return xs.map(x => lo + clampNum(x - tau, 0, upper));
  }

  function computeCalibrationGateDiagnostics(rawErrorsSq, calErrorsSq, opts = {}) {
    const raw = Array.isArray(rawErrorsSq) ? rawErrorsSq : [];
    const cal = Array.isArray(calErrorsSq) ? calErrorsSq : [];
    const n = Math.min(raw.length, cal.length);
    const alpha = clampNum(Number(opts && opts.alpha) > 0 ? Number(opts.alpha) : 0.05, 0.01, 0.2);
    const normalCdf = (x) => 0.5 * (1 + Math.tanh(Math.sqrt(2 / Math.PI) * (x + 0.044715 * x * x * x)));
    const invNorm = (p) => {
      let lo = -8, hi = 8;
      for (let i = 0; i < 60; i++) {
        const mid = 0.5 * (lo + hi);
        if (normalCdf(mid) < p) lo = mid; else hi = mid;
      }
      return 0.5 * (lo + hi);
    };
    if (n < 4) {
      return {
        n, alpha,
        meanDiff: null, seDiff: null, ci95: [null, null], tStat: null,
        pValueOneSided: 1, minDetectableBrierDiff80Power: null,
        statisticallySignificant: false
      };
    }
    const diffs = new Array(n);
    let sum = 0;
    for (let i = 0; i < n; i++) {
      const d = (Number(cal[i]) || 0) - (Number(raw[i]) || 0);
      diffs[i] = d;
      sum += d;
    }
    const meanDiff = sum / n;
    let varSum = 0;
    for (let i = 0; i < n; i++) {
      const dev = diffs[i] - meanDiff;
      varSum += dev * dev;
    }
    const sdDiff = Math.sqrt(varSum / Math.max(1, n - 1));
    const seDiff = sdDiff / Math.sqrt(n);
    const zCrit = invNorm(1 - alpha / 2);
    const zAlpha = invNorm(1 - alpha);
    const zBeta80 = invNorm(0.8);
    const ci95 = [
      Number((meanDiff - zCrit * seDiff).toFixed(6)),
      Number((meanDiff + zCrit * seDiff).toFixed(6))
    ];
    const zeroVar = seDiff <= 1e-12;
    const tStat = zeroVar ? (meanDiff < 0 ? -999 : (meanDiff > 0 ? 999 : 0)) : meanDiff / seDiff;
    const pValueOneSided = zeroVar ? (meanDiff < 0 ? 0 : (meanDiff > 0 ? 1 : 0.5)) : Number(clampNum(normalCdf(tStat), 0, 1).toFixed(5));
    const mde80 = Number(((zCrit + zBeta80) * seDiff).toFixed(6));
    // Post-hoc power is a rescaled p-value; report prospective MDE instead.
    return {
      n, alpha,
      meanDiff: Number(meanDiff.toFixed(6)),
      seDiff: Number(seDiff.toFixed(6)),
      ci95,
      tStat: zeroVar ? tStat : Number(tStat.toFixed(4)),
      pValueOneSided,
      minDetectableBrierDiff80Power: mde80,
      statisticallySignificant: meanDiff < 0 && (zeroVar || pValueOneSided < alpha)
    };
  }

  function shrinkMatchupTowardMarket(modelProb, marketFairProb, opts = {}) {
    const clampP = (x) => clampNum(x, 0.005, 0.995);
    const pMod = clampP(Number(modelProb) || 0.5);
    if (marketFairProb === null || marketFairProb === undefined || marketFairProb === "" || !Number.isFinite(Number(marketFairProb))) {
      return {
        blendedProb: pMod, modelProb: pMod, marketProb: null,
        marketWeight: 0, rawLogitGap: 0, cappedLogitGap: 0, wasGapCapped: false
      };
    }
    const pMkt = clampP(Number(marketFairProb));
    const overroundRaw = Number(opts.overround);
    const overround = Number.isFinite(overroundRaw) ? Math.max(0, overroundRaw) : 0.04;
    const sampleSize = Math.max(0, Number(opts.sampleSize) || 0);
    const baseRaw = Number(opts.baseMarketWeight);
    const baseMarketWeight = clampNum(Number.isFinite(baseRaw) ? baseRaw : 0.58, 0.15, 0.92);
    const vigPenalty = clampNum(1 - Math.max(0, overround - 0.025) * 4.0, 0.55, 1.0);
    const sampleConfidence = clampNum(sampleSize / (sampleSize + 60), 0.15, 0.85);
    const marketWeight = clampNum(baseMarketWeight * vigPenalty * (1 - 0.28 * sampleConfidence), 0.25, 0.88);
    const maxGapRaw = Number(opts.maxLogitGap);
    const maxLogitGap = clampNum(Number.isFinite(maxGapRaw) && maxGapRaw > 0 ? maxGapRaw : 0.62, 0.18, 1.50);
    const logitMod = logitProbability(pMod);
    const logitMkt = logitProbability(pMkt);
    const rawLogitGap = logitMod - logitMkt;
    const shrunkGap = (1 - marketWeight) * rawLogitGap;
    const cappedLogitGap = clampNum(shrunkGap, -maxLogitGap, maxLogitGap);
    const blendedProb = clampP(1 / (1 + Math.exp(-(logitMkt + cappedLogitGap))));
    return {
      blendedProb,
      modelProb: pMod,
      marketProb: pMkt,
      marketWeight: Number(marketWeight.toFixed(4)),
      rawLogitGap: Number(rawLogitGap.toFixed(4)),
      cappedLogitGap: Number(cappedLogitGap.toFixed(4)),
      wasGapCapped: Math.abs(shrunkGap) > maxLogitGap
    };
  }

  function estimateSoccerDrawProb(hStats, aStats, leagueAvg, poissonPMF, opts = {}) {
    // Walk-forward Dixon-Coles draw estimate used only by calibration fitting.
    const avg = Math.max(0.2, Number(leagueAvg) || 1.35);
    const rate = (stats, key) => stats?.n > 0 ? stats[key] / stats.n : avg;
    const lamH = clampNum((rate(hStats, "pf") * rate(aStats, "pa")) / avg, 0.2, 4.2);
    const lamA = clampNum((rate(aStats, "pf") * rate(hStats, "pa")) / avg, 0.2, 4.2);
    const rhoRaw = Number(opts?.rho);
    const rho = clampNum(Number.isFinite(rhoRaw) ? rhoRaw : -0.09, -0.22, 0.10);
    const inflationRaw = Number(opts?.drawInflation);
    const drawInflation = clampNum(Number.isFinite(inflationRaw) ? inflationRaw : 1.0, 0.90, 1.22);
    let draw = 0;
    for (let k = 0; k <= 8; k++) {
      let tau = 1;
      if (k === 0) tau = Math.max(0.05, 1 - lamH * lamA * rho);
      else if (k === 1) tau = Math.max(0.05, 1 - rho);
      draw += tau * poissonPMF(k, lamH) * poissonPMF(k, lamA);
    }
    return clampProbability(draw * drawInflation);
  }

  /* ── Tennis serve-edge and Grand Slam inference calibration ───────── */
  function _tennisImpliedProb(american) {
    const a = Number(american);
    if (!Number.isFinite(a) || a === 0) return null;
    return a > 0 ? 100 / (a + 100) : Math.abs(a) / (Math.abs(a) + 100);
  }
  function _tennisNoVigHome(homeOdds, awayOdds) {
    const ih = _tennisImpliedProb(homeOdds), ia = _tennisImpliedProb(awayOdds);
    if (!Number.isFinite(ih) || !Number.isFinite(ia) || ih + ia <= 0) return null;
    return clampProbability(ih / (ih + ia));
  }
  function _tennisValidOddsPair(h, a) {
    const nH = Number(h), nA = Number(a);
    return Number.isFinite(nH) && nH !== 0 && Number.isFinite(nA) && nA !== 0;
  }
  function _pickTennisMatchOdds(g, pregameSnapshots, ledgerByGame) {
    const snaps = pregameSnapshots && typeof pregameSnapshots === "object" ? pregameSnapshots : {};
    const snap = snaps[g.id] || snaps[String(g.id)] || null;
    const startRaw = g?.startTimestamp ?? g?.timestamp ?? (g?.date ? Date.parse(g.date) : NaN);
    const startMs = typeof startRaw === "string" ? Date.parse(startRaw) : Number(startRaw);
    const beforeStart = (row, fields) => {
      if (!row || typeof row !== "object") return true;
      if (!(Number.isFinite(startMs) && startMs > 0)) return true;
      for (const f of fields) {
        const raw = row[f];
        if (raw === null || raw === undefined || raw === "") continue;
        const t = typeof raw === "string" ? Date.parse(raw) : Number(raw);
        if (Number.isFinite(t) && t > 0 && t > startMs) return false;
      }
      return true;
    };
    const candidates = [];
    const add = (h, a, source, row, tsFields) => {
      if (row && tsFields && !beforeStart(row, tsFields)) return;
      candidates.push({ h, a, source });
    };
    if (snap) {
      const baseFields = ["timestamp", "snapshotTimestamp", "capturedAt", "updatedAt"];
      const openOk = beforeStart(snap, [...baseFields, "openTimestamp"]);
      const closeOk = beforeStart(snap, [...baseFields, "closeTimestamp"]);
      if (openOk) {
        add(snap.openHomeMl, snap.openAwayMl, "Local snapshot open");
        if (snap.open) add(snap.open.homeMl, snap.open.awayMl, "Local snapshot open", snap.open, ["timestamp", "capturedAt", "openTimestamp"]);
      }
      if (closeOk) {
        add(snap.closeHomeMl, snap.closeAwayMl, "Local snapshot close");
        if (snap.latest) add(snap.latest.homeMl, snap.latest.awayMl, "Local snapshot latest", snap.latest, ["timestamp", "snapshotTimestamp", "capturedAt"]);
      }
    }
    add(g.openHomeMl, g.openAwayMl, "Game open", g, ["openOddsTimestamp", "openTimestamp"]);
    add(g.openHomeOdds, g.openAwayOdds, "Game open", g, ["openOddsTimestamp", "openTimestamp"]);
    add(g.closeHomeMl, g.closeAwayMl, "Game close", g, ["closeOddsTimestamp", "oddsTimestamp", "closeTimestamp"]);
    add(g.homeMl, g.awayMl, "Game odds", g, ["oddsTimestamp", "snapshotTimestamp", "updatedAt"]);
    const ledgerRows = ledgerByGame.get(String(g.id)) || [];
    const ledgerFields = ["timestamp", "createdAt", "placedAt", "loggedAt", "betTimestamp", "oddsTimestamp"];
    let ledgerHome = null, ledgerAway = null;
    for (const row of ledgerRows) {
      if (!beforeStart(row, ledgerFields)) continue;
      add(row.homeMl, row.awayMl, "Bet ledger");
      add(row.homeOdds, row.awayOdds, "Bet ledger");
      const side = String(row.side || row.selection || "").toUpperCase();
      const odds = Number(row.odds);
      if (!Number.isFinite(odds) || odds === 0) continue;
      if (/^(HOME|AWAY)$/.test(side)) {
        if (side === "HOME") ledgerHome = odds; else ledgerAway = odds;
      }
    }
    if (_tennisValidOddsPair(ledgerHome, ledgerAway)) candidates.push({ h: ledgerHome, a: ledgerAway, source: "Bet ledger sides" });
    for (const c of candidates) {
      if (!_tennisValidOddsPair(c.h, c.a)) continue;
      const p = _tennisNoVigHome(c.h, c.a);
      if (p !== null) return { pMarketHome: p, source: c.source };
    }
    return null;
  }

  function runTennisCalibration(deps = {}) {
    const {
      scores = [], pregameSnapshots = {}, betLedger = [],
      normalizeTeamKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""),
      isGameConcluded = (g) => Boolean(g && (g.completed || /\b(FINAL|COMPLETED)\b/i.test(String(g.status || "")))),
      isValidCompletedGame = null,
      dedupeGamesList = (list) => list,
      tennis = null,
      existing = null,
      priorServeEdge = DEFAULT_TENNIS_SERVE_EDGE,
      serveEdgeMin = TENNIS_SERVE_EDGE_MIN,
      serveEdgeMax = TENNIS_SERVE_EDGE_MAX
    } = deps;
    if (!tennis || typeof tennis.tennisTwoServerMatchProb !== "function"
      || typeof tennis.tennisTwoServerMatchDetail !== "function"
      || typeof tennis.tennisPointProbFromTwoServerMatch !== "function"
      || typeof tennis.tennisMatchSetScoreProb !== "function") {
      return existing || createTennisCalRecord();
    }
    const prior = clampNum(Number.isFinite(Number(priorServeEdge)) ? Number(priorServeEdge) : DEFAULT_TENNIS_SERVE_EDGE, serveEdgeMin, serveEdgeMax);
    const ledgerByGame = new Map();
    for (const entry of (Array.isArray(betLedger) ? betLedger : [])) {
      if (!entry || !entry.gameId) continue;
      const key = String(entry.gameId);
      if (!ledgerByGame.has(key)) ledgerByGame.set(key, []);
      ledgerByGame.get(key).push(entry);
    }
    const validFinal = typeof isValidCompletedGame === "function"
      ? isValidCompletedGame
      : (g => Boolean(g && isGameConcluded(g)));
    const games = (dedupeGamesList(Array.isArray(scores) ? scores : []) || [])
      .filter(g => g && String(g.sport || "").toLowerCase() === "tennis" && isGameConcluded(g) && validFinal(g) && Number(g.homeScore) !== Number(g.awayScore))
      .sort((a, b) => Number(a.startTimestamp || a.dateMs || 0) - Number(b.startTimestamp || b.dateMs || 0));

    const samples = [];
    const grandSlam = {};
    let setScoreCount = 0, oddsMatchCount = 0, grandSlamMatches = 0, grandSlamObservedBestOf5 = 0;
    for (const g of games) {
      const hasScoreRaw = getEngineMath().hasNum;
      if (!hasScoreRaw(g.homeScore) || !hasScoreRaw(g.awayScore)) continue;
      const hs = Number(g.homeScore), as = Number(g.awayScore);
      if (!Number.isFinite(hs) || !Number.isFinite(as) || hs === as) continue;
      const winnerSets = Math.max(hs, as), loserSets = Math.min(hs, as);
      const hasSetScore = Number.isInteger(hs) && Number.isInteger(as)
        && winnerSets >= 2 && winnerSets <= 3 && loserSets >= 0 && loserSets < winnerSets
        && (winnerSets === 3 || loserSets <= 2);
      if (hasSetScore) setScoreCount++;
      const text = `${g.league || ""} ${g.name || ""} ${g.tour || ""} ${g.tournament || ""} ${g.note || ""}`;
      const fallbackCtx = {
        tour: "atp", gender: "men", surface: "hard",
        bestOf: Number(g.bestOf) === 5 ? 5 : 3,
        bestOf5: Number(g.bestOf) === 5,
        isGrandSlam: false, isWomen: false, isDoubles: false,
        segmentKey: `atp:hard:bo${Number(g.bestOf) === 5 ? 5 : 3}`,
        prior: { baseServePoint: 0.648, serveEdge: prior, gamesPerSet: 9.85, holdRate: 0.815 }
      };
      const ctx = typeof tennis.classifyTennisContext === "function"
        ? tennis.classifyTennisContext(g)
        : fallbackCtx;
      const majorName = typeof tennis.detectMajorTennisName === "function" ? tennis.detectMajorTennisName(text) : "";
      const isMajor = Boolean(majorName) || Boolean(ctx.isGrandSlam);
      const isWomen = ctx.gender === "women" || Boolean(ctx.isWomen) || /women|wta/i.test(text);
      const isDoubles = Boolean(ctx.isDoubles) || /doubles|mixed/i.test(text);
      const explicitBestOf = Number(g.bestOf);
      const observedLong = hasSetScore && (hs + as) >= 4;
      let bestOf5;
      if (explicitBestOf === 5) bestOf5 = true;
      else if (explicitBestOf === 3) bestOf5 = false;
      else if (isWomen || isDoubles) bestOf5 = false;
      else bestOf5 = isMajor;
      const finalSetSuperTb = !isMajor;
      if (isMajor) {
        grandSlamMatches++;
        if (observedLong || explicitBestOf === 5) grandSlamObservedBestOf5++;
        const majorKey = majorName || "grand_slam";
        const rec = grandSlam[majorKey] || {
          bestOf5: null, finalSetSuperTiebreak: false, sampleCount: 0,
          menMatches: 0, womenMatches: 0, observedBestOf5Matches: 0,
          explicitBestOf3: 0, evaluationScope: "in-sample-not-held-out"
        };
        rec.sampleCount++;
        if (isWomen || isDoubles) {
          if (isWomen) rec.womenMatches++;
          if (rec.menMatches === 0) rec.bestOf5 = false;
        } else {
          rec.menMatches++;
          if (observedLong || explicitBestOf === 5) rec.observedBestOf5Matches++;
          if (explicitBestOf === 5) rec.bestOf5 = true;
          else if (explicitBestOf === 3) {
            rec.explicitBestOf3++;
            if (rec.bestOf5 === null) rec.bestOf5 = false;
          } else if (rec.bestOf5 === null) rec.bestOf5 = true;
        }
        rec.finalSetSuperTiebreak = false;
        grandSlam[majorKey] = rec;
      }
      const odds = _pickTennisMatchOdds(g, pregameSnapshots, ledgerByGame);
      if (odds) oddsMatchCount++;
      if (!hasSetScore || !odds) continue;
      const dateMs = Number(g.startTimestamp || g.dateMs) > 0 ? Number(g.startTimestamp || g.dateMs) : (Date.parse(g.date || "") || 0);
      const priorEdge = ctx.prior && Number.isFinite(Number(ctx.prior.serveEdge))
        ? clampNum(Number(ctx.prior.serveEdge), serveEdgeMin, serveEdgeMax)
        : prior;
      samples.push({
        gameId: String(g.id || `${normalizeTeamKey(g.away || "")}@${normalizeTeamKey(g.home || "")}`),
        dateMs, timestamp: dateMs,
        pMarketHome: odds.pMarketHome,
        oddsSource: odds.source,
        homeWon: hs > as,
        homeSets: hs, awaySets: as,
        bestOf5, finalSetSuperTb, isMajor, isWomen, isDoubles,
        context: ctx, priorEdge
      });
    }

    samples.sort((a, b) => (a.dateMs || 0) - (b.dateMs || 0));
    const coarseGrid = [];
    const steps = Math.max(1, Math.round((serveEdgeMax - serveEdgeMin) / 0.01));
    for (let i = 0; i <= steps; i++) coarseGrid.push(Number((serveEdgeMin + i * 0.01).toFixed(4)));
    const evalCache = new WeakMap();
    const evalSample = (sample, edge) => {
      let byEdge = evalCache.get(sample);
      if (!byEdge) { byEdge = new Map(); evalCache.set(sample, byEdge); }
      const cacheKey = Number(edge).toFixed(4);
      if (byEdge.has(cacheKey)) return byEdge.get(cacheKey);
      // The engine maps a base point strength through the two-server chain.
      // Invert that same chain at the candidate edge so the fit scores the
      // model the engine uses. Market odds anchor the match probability; the
      // stored set score identifies the serve edge.
      const pPoint = tennis.tennisPointProbFromTwoServerMatch(sample.pMarketHome, sample.bestOf5, sample.finalSetSuperTb, edge);
      const detail = tennis.tennisTwoServerMatchDetail(pPoint, sample.bestOf5, sample.finalSetSuperTb, edge);
      const pMatch = Number.isFinite(Number(detail?.pMatchHome)) ? Number(detail.pMatchHome) : sample.pMarketHome;
      const pSide = clampNum(sample.homeWon ? pMatch : (1 - pMatch), 1e-9, 1 - 1e-9);
      const matchLoss = -Math.log(pSide);
      let prob = tennis.tennisMatchSetScoreProb(detail.pSetHome, detail.pFinalSetHome, sample.bestOf5, sample.homeSets, sample.awaySets);
      if (!(prob > 0)) prob = sample.homeWon ? pMatch : (1 - pMatch);
      const setLoss = -Math.log(clampNum(prob, 1e-9, 1));
      const res = {
        logLoss: 0.65 * matchLoss + 0.35 * setLoss,
        brier: Math.pow(pMatch - (sample.homeWon ? 1 : 0), 2)
      };
      byEdge.set(cacheKey, res);
      return res;
    };
    const meanOf = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;
    const evalRows = (rows, edge) => {
      const errs = rows.map(s => evalSample(s, edge));
      return { logLoss: meanOf(errs.map(e => e.logLoss)), brier: meanOf(errs.map(e => e.brier)) };
    };
    const evWithRowPrior = (row) => evalSample(row, clampNum(Number.isFinite(Number(row.priorEdge)) ? Number(row.priorEdge) : prior, serveEdgeMin, serveEdgeMax));
    const evalRowsWithPrior = (rows) => {
      const errs = rows.map(evWithRowPrior);
      return { logLoss: meanOf(errs.map(e => e.logLoss)), brier: meanOf(errs.map(e => e.brier)) };
    };
    const fitEdgeOn = (rows) => {
      if (!rows.length) return { edge: prior, logLoss: null, brier: null };
      let bestEdge = prior, bestPenalized = Infinity;
      /** @type {any} */
      let bestEval = null;
      const scoreEdge = (edge) => {
        const ev = evalRows(rows, edge);
        // Small prior penalty keeps small samples near the prior serve edge.
        const loss = ev.logLoss + 0.15 * Math.pow(edge - prior, 2);
        if (loss < bestPenalized) { bestPenalized = loss; bestEdge = edge; bestEval = ev; }
      };
      for (const edge of coarseGrid) scoreEdge(edge);
      for (const d of [-0.005, 0.005]) {
        const edge = Number((bestEdge + d).toFixed(4));
        if (edge >= serveEdgeMin - 1e-9 && edge <= serveEdgeMax + 1e-9) scoreEdge(edge);
      }
      return { edge: bestEdge, logLoss: bestEval ? bestEval.logLoss : null, brier: bestEval ? bestEval.brier : null };
    };

    /** @type {string} */
    let evaluationScope = EVALUATION_SCOPES.BASELINE;
    let fitCount = 0, holdoutCount = 0;
    let fitEdge = prior, fitLoss = null, fitBrier = null;
    let holdoutLoss = null, priorHoldoutLoss = null, holdoutBrier = null, priorHoldoutBrier = null;
    let rawLogLoss = null, calLogLoss = null, rawBrier = null, calBrier = null;
    let gatePassed = false, walkForwardFolds = 0, uncertaintyGate = null;
    let applyEdge = prior;
    if (samples.length > 0) {
      const n = samples.length;
      const minHoldoutRows = 5;
      const holdoutStart = n >= 12 ? Math.max(5, Math.min(Math.floor(n * 0.7), n - minHoldoutRows)) : n;
      const fitRows = n >= 12 ? samples.slice(0, holdoutStart) : samples;
      const fit = fitEdgeOn(fitRows);
      fitEdge = fit.edge; fitLoss = fit.logLoss; fitBrier = fit.brier;
      fitCount = fitRows.length; holdoutCount = 0;
      if (n >= 12 && holdoutStart < n) {
        const oofRawBrier = [], oofCalBrier = [], oofRawLL = [], oofCalLL = [];
        const foldSize = Math.max(1, Math.ceil((n - holdoutStart) / 5));
        for (let split = holdoutStart; split < n; split += foldSize) {
          const testRows = samples.slice(split, Math.min(n, split + foldSize));
          if (!testRows.length) continue;
          const firstTestTs = Number(testRows[0].dateMs || 0);
          const trainRows = samples.slice(0, split).filter((tr) => {
            const trTs = Number(tr.dateMs || 0);
            return !(firstTestTs > 0 && trTs > 0 && trTs >= firstTestTs);
          });
          if (trainRows.length < 4) continue;
          const foldFit = fitEdgeOn(trainRows);
          walkForwardFolds++;
          for (const row of testRows) {
            const rawEdge = clampNum(Number.isFinite(Number(row.priorEdge)) ? Number(row.priorEdge) : prior, serveEdgeMin, serveEdgeMax);
            const rawEv = evalSample(row, rawEdge);
            const calEv = evalSample(row, foldFit.edge);
            oofRawBrier.push(rawEv.brier); oofCalBrier.push(calEv.brier);
            oofRawLL.push(rawEv.logLoss); oofCalLL.push(calEv.logLoss);
          }
        }
        holdoutCount = oofCalLL.length;
        if (holdoutCount >= minHoldoutRows) {
          evaluationScope = EVALUATION_SCOPES.OUT_OF_SAMPLE;
          holdoutLoss = meanOf(oofCalLL);
          priorHoldoutLoss = meanOf(oofRawLL);
          holdoutBrier = meanOf(oofCalBrier);
          priorHoldoutBrier = meanOf(oofRawBrier);
          // Strict gate: a tie keeps the prior edge.
          gatePassed = n >= 12 && holdoutCount >= 5
            && Number.isFinite(holdoutLoss) && Number.isFinite(priorHoldoutLoss)
            && holdoutLoss < priorHoldoutLoss;
          uncertaintyGate = computeCalibrationGateDiagnostics(oofRawBrier, oofCalBrier, { alpha: 0.05 });
        } else {
          evaluationScope = EVALUATION_SCOPES.IN_SAMPLE;
        }
      } else {
        evaluationScope = EVALUATION_SCOPES.IN_SAMPLE;
      }
      if (gatePassed) {
        const finalFit = fitEdgeOn(samples);
        const w = n / (n + 30);
        applyEdge = clampNum(prior + w * (finalFit.edge - prior), serveEdgeMin, serveEdgeMax);
      }
      if (evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE) {
        rawLogLoss = priorHoldoutLoss; calLogLoss = holdoutLoss;
        rawBrier = priorHoldoutBrier; calBrier = holdoutBrier;
      } else {
        const rawAll = evalRowsWithPrior(samples);
        rawLogLoss = rawAll.logLoss; calLogLoss = fitLoss;
        rawBrier = rawAll.brier; calBrier = fitBrier;
      }
    }
    const marketRows = samples.filter(s => Number.isFinite(Number(s.pMarketHome)));
    let marketBrier = null, marketLogLoss = null, marketSampleSize = 0;
    if (marketRows.length >= 3) {
      marketSampleSize = marketRows.length;
      const mBrier = meanOf(marketRows.map(s => Math.pow(clampNum(s.pMarketHome, 0.0015, 0.9985) - (s.homeWon ? 1 : 0), 2)));
      const mLL = meanOf(marketRows.map(s => {
        const p = clampNum(s.pMarketHome, 1e-9, 1 - 1e-9);
        return -(s.homeWon ? Math.log(p) : Math.log(1 - p));
      }));
      marketBrier = mBrier !== null ? Number(mBrier.toFixed(5)) : null;
      marketLogLoss = mLL !== null ? Number(mLL.toFixed(5)) : null;
    }
    const sourceLabel = samples.length
      ? `Local tennis (${samples.length} matches · ${setScoreCount} set scores)`
      : (existing?.sourceLabel || DEFAULT_SOURCE_LABEL);
    return createTennisCalRecord({
      serveEdge: Number(applyEdge.toFixed(4)),
      serveEdgeInSample: Number(fitEdge.toFixed(4)),
      priorServeEdge: prior,
      logLossInSample: fitLoss !== null ? Number(fitLoss.toFixed(5)) : null,
      logLossHoldout: holdoutLoss !== null ? Number(holdoutLoss.toFixed(5)) : null,
      priorLogLossHoldout: priorHoldoutLoss !== null ? Number(priorHoldoutLoss.toFixed(5)) : null,
      rawLogLoss: rawLogLoss !== null ? Number(rawLogLoss.toFixed(5)) : null,
      calLogLoss: calLogLoss !== null ? Number(calLogLoss.toFixed(5)) : null,
      rawBrier: rawBrier !== null ? Number(rawBrier.toFixed(5)) : null,
      calBrier: calBrier !== null ? Number(calBrier.toFixed(5)) : null,
      brierHoldout: holdoutBrier !== null ? Number(holdoutBrier.toFixed(5)) : null,
      priorBrierHoldout: priorHoldoutBrier !== null ? Number(priorHoldoutBrier.toFixed(5)) : null,
      marketBrier, marketLogLoss, marketSampleSize,
      walkForwardFolds, uncertaintyGate,
      sampleCount: samples.length,
      setScoreCount, oddsMatchCount, fitCount, holdoutCount,
      grandSlamMatches, grandSlamObservedBestOf5, grandSlam,
      evaluationScope, sourceLabel,
      sampleGate: { minSamples: 12, minHoldout: 5, holdoutCount, passed: gatePassed, uncertainty: uncertaintyGate }
    });
  }

  /* ── Calibration fitting (ESPN completed games, chronological) ────── */
  function runEspnCalibration(deps = {}) {
    const {
      scores = [],
      ratingStore,
      dedupeGamesList = (list) => list,
      isGameConcluded,
      isValidCompletedGame = null,
      normalizeTeamKey,
      getSportHfa,
      sportPythExp = {},
      getLeagueScoringBaseline,
      toPointsShare,
      pointsShareFromWinProb = null,
      poissonPMF,
      glicko2Step,
      fitCalibrationTemperature,
      computeReliabilityBins,
      fitMetaModel = null,
      blendEnsembleComponents = null,
      pregameSnapshots = {},
      betLedger = [],
      asOfTimestamp = null
    } = deps;
    const calibration = ratingStore?.calibration;
    if (!calibration) throw new Error("runEspnCalibration: ratingStore.calibration is required");
    const ledgerByGame = new Map();
    for (const entry of (Array.isArray(betLedger) ? betLedger : [])) {
      if (!entry || !entry.gameId) continue;
      const key = String(entry.gameId);
      if (!ledgerByGame.has(key)) ledgerByGame.set(key, []);
      ledgerByGame.get(key).push(entry);
    }

    const hasScoreValue = getEngineMath().hasNum;
    const validFinal = typeof isValidCompletedGame === "function"
      ? isValidCompletedGame
      : (g => Boolean(g && isGameConcluded(g)));
    const allCompleted = dedupeGamesList(scores || []).filter(
      g => isGameConcluded(g) && validFinal(g) && hasScoreValue(g.homeScore) && hasScoreValue(g.awayScore)
    );
    const completed = allCompleted
      .filter(g => /ESPN/i.test(String(g.source || "")))
      .sort((a, b) => (a.startTimestamp || 0) - (b.startTimestamp || 0));
    const maxSampleTs = completed.reduce((acc, g) => {
      const ts = Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : Date.parse(g.date || "");
      return Number.isFinite(ts) && ts > acc ? ts : acc;
    }, 0);
    const refNowMs = Number.isFinite(Number(asOfTimestamp)) && Number(asOfTimestamp) > 0 ? Number(asOfTimestamp) : maxSampleTs;
    const espnCount = completed.length;
    if (espnCount === 0 && (calibration.probCal?.sampleCount || 0) > 0) {
      return { probCal: calibration.probCal, changed: false };
    }

    let samples = [];
    const walkElo = new Map(), walkGlicko = new Map(), walkStats = new Map(), marginBuckets = new Map();
    for (const g of completed) {
      const sport = g.sport || "other", hKey = `${sport}:${normalizeTeamKey(g.homeFull || g.home)}`, aKey = `${sport}:${normalizeTeamKey(g.awayFull || g.away)}`;
      const eloH = walkElo.get(hKey) ?? 1500, eloA = walkElo.get(aKey) ?? 1500;
      const gH = walkGlicko.get(hKey) || { r: 1500, rd: 220, vol: 0.06 }, gA = walkGlicko.get(aKey) || { r: 1500, rd: 220, vol: 0.06 };
      const hStats = walkStats.get(hKey) || { pf: 0, pa: 0, n: 0 }, aStats = walkStats.get(aKey) || { pf: 0, pa: 0, n: 0 };
      const hfaElo = g.neutralSite ? 0 : getSportHfa(sport);
      const eloProb = clampProbability(1 / (1 + Math.pow(10, -((eloH + hfaElo) - eloA) / 400)));
      const SCALE = 173.7178, phiA = gA.rd / SCALE, phiH = gH.rd / SCALE;
      const gPhi = 1 / Math.sqrt(1 + (3 * (phiA * phiA + phiH * phiH)) / (Math.PI * Math.PI));
      const gHfa = hfaElo * 0.005756;
      const glickoProb = clampProbability(1 / (1 + Math.exp(-gPhi * (((gH.r - gA.r) / SCALE) + gHfa))));
      const gamma = sportPythExp[sport] || 2.0;
      const pythH = hStats.n > 0 ? Math.pow(Math.max(1, hStats.pf), gamma) / (Math.pow(Math.max(1, hStats.pf), gamma) + Math.pow(Math.max(1, hStats.pa), gamma)) : 0.5;
      const pythA = aStats.n > 0 ? Math.pow(Math.max(1, aStats.pf), gamma) / (Math.pow(Math.max(1, aStats.pf), gamma) + Math.pow(Math.max(1, aStats.pa), gamma)) : 0.5;
      const pythProb = clampProbability((pythH - pythH * pythA) / Math.max(1e-6, pythH + pythA - 2 * pythH * pythA));
      // Soccer is fitted on the expected points share (win=1, draw=0.5, loss=0).
      // Elo/Glicko are already score expectations; convert the Pythagorean win
      // probability with the walk-forward scoring draw estimate.
      const lgBase = getLeagueScoringBaseline(sport, g.league || "");
      const dcSoccer = ratingStore?.dcParams?.soccer;
      const lgKeyForDc = String(g.league || "").toLowerCase().trim();
      const dcRho = Number.isFinite(Number(dcSoccer?.byLeague?.[lgKeyForDc]?.rho))
        ? Number(dcSoccer.byLeague[lgKeyForDc].rho)
        : (Number.isFinite(Number(dcSoccer?.rho)) ? Number(dcSoccer.rho) : -0.09);
      const soccerDrawEst = String(sport).toLowerCase() === "soccer"
        ? estimateSoccerDrawProb(hStats, aStats, lgBase.avg, poissonPMF, { rho: dcRho })
        : 0;
      const pythForCal = String(sport).toLowerCase() === "soccer"
        ? (typeof pointsShareFromWinProb === "function"
          ? pointsShareFromWinProb(pythProb, soccerDrawEst)
          : toPointsShare(pythProb, soccerDrawEst))
        : pythProb;
      const priorWeights = [0.45, 0.45, 0.10];
      const rawProb = clampProbability(1 / (1 + Math.exp(-(priorWeights[0] * logitProbability(eloProb) + priorWeights[1] * logitProbability(glickoProb) + priorWeights[2] * logitProbability(pythForCal)))));
      const hSc = Number(g.homeScore), aSc = Number(g.awayScore);
      const actual = hSc > aSc ? 1 : (hSc < aSc ? 0 : 0.5);
      const mkt = _pickTennisMatchOdds(g, pregameSnapshots, ledgerByGame);
      let marketProb = mkt && Number.isFinite(Number(mkt.pMarketHome)) ? clampProbability(Number(mkt.pMarketHome)) : null;
      if (marketProb !== null && String(sport).toLowerCase() === "soccer") {
        marketProb = typeof pointsShareFromWinProb === "function"
          ? pointsShareFromWinProb(marketProb, soccerDrawEst)
          : toPointsShare(marketProb, soccerDrawEst);
      }
      const tsMs = Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : Date.parse(g.date || "");
      const daysOld = Number.isFinite(tsMs) && refNowMs > 0 ? Math.max(0, (refNowMs - tsMs) / 86400000) : 0;
      const recencyW = Number.isFinite(tsMs) && refNowMs > 0
        ? clampNum(Math.exp(-Math.LN2 * daysOld / 35), 0.25, 1.0)
        : 1.0;
      const skLow = String(sport || "other").toLowerCase();
      if (!marginBuckets.has(skLow)) marginBuckets.set(skLow, []);
      const ptsPerElo = hfaElo > 0 ? (lgBase.homeAdv / Math.max(1, hfaElo)) : 0;
      const expectedMargin = (eloH + hfaElo - eloA) * ptsPerElo;
      marginBuckets.get(skLow).push({ margin: hSc - aSc, expected: expectedMargin });
      samples.push({ rawProb, actual, sport, weight: recencyW, components: [eloProb, glickoProb, pythForCal], marketProb, ts: tsMs });
      const shift = 20 * (actual - eloProb);
      walkElo.set(hKey, eloH + shift); walkElo.set(aKey, eloA - shift);
      walkGlicko.set(hKey, glicko2Step(gH, gA, actual)); walkGlicko.set(aKey, glicko2Step(gA, gH, 1 - actual));
      walkStats.set(hKey, { pf: hStats.pf + hSc, pa: hStats.pa + aSc, n: hStats.n + 1 });
      walkStats.set(aKey, { pf: aStats.pf + aSc, pa: aStats.pa + hSc, n: aStats.n + 1 });
    }
    // Fit on the market-priced completed-game subset when enough games carry
    // pregame odds. This matches the market-anchored production model and keeps
    // no-odds events (for example neutral-site or Tennis matches with an
    // arbitrary home side) from skewing the home-win target.
    const marketProbUsable = (s) => Number.isFinite(Number(s.marketProb)) && Number(s.marketProb) > 0 && Number(s.marketProb) < 1;
    if (samples.length > 0) {
      const oddsSamples = samples.filter(marketProbUsable);
      if (oddsSamples.length >= 30) samples = oddsSamples;
    }
    const priorWeights = [0.45, 0.45, 0.10];
    const meta = typeof fitMetaModel === "function"
      ? fitMetaModel(samples, { prior: priorWeights, minSamples: 30, minFit: 20, minHoldout: 10, minMarket: 8, splitRatio: 0.6 })
      : null;
    const canBlend = typeof blendEnsembleComponents === "function";
    const metaWeights = meta && Array.isArray(meta.weights) ? meta.weights : null;
    if (metaWeights && canBlend) {
      for (const s of samples) s.rawProb = blendEnsembleComponents(s.components, metaWeights);
    }
    const fit = fitCalibrationTemperature(samples), metrics = computeReliabilityBins(samples, fit.temp, fit.bias, 10);
    const splitIdx = Math.floor(samples.length * 0.6);
    const fitSamples = splitIdx >= 20 ? samples.slice(0, splitIdx) : [];
    const holdSamples = splitIdx >= 20 ? samples.slice(splitIdx) : [];
    const splitPassed = samples.length >= 30 && fitSamples.length >= 20 && holdSamples.length >= 10;
    let evalMetrics = metrics, holdFit = null;
    /** @type {string} */
    let evaluationScope = EVALUATION_SCOPES.IN_SAMPLE;
    if (splitPassed) {
      if (meta) {
        if (meta.passed) {
          // Use the held-out temperature but fit the single intercept on the
          // full completed sample so cold-start rating bias in the early
          // chronological window does not leak into the applied intercept.
          holdFit = { temp: meta.temp, bias: fit.bias };
          evalMetrics = computeReliabilityBins(holdSamples, holdFit.temp, holdFit.bias, 10);
          evaluationScope = EVALUATION_SCOPES.OUT_OF_SAMPLE;
        }
      } else {
        holdFit = fitCalibrationTemperature(fitSamples);
        evalMetrics = computeReliabilityBins(holdSamples, holdFit.temp, holdFit.bias, 10);
        evaluationScope = EVALUATION_SCOPES.OUT_OF_SAMPLE;
      }
    }
    const evalFitForDiag = holdFit || fit;
    const evalRowsForDiag = evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? holdSamples : samples;
    let uncertaintyDiag = null;
    if (evalRowsForDiag.length >= 4) {
      const rawSq = evalRowsForDiag.map(s => {
        const y = Number.isFinite(Number(s.actual)) ? Number(s.actual) : (s.actual ? 1 : 0);
        return Math.pow(clampProbability(s.rawProb) - y, 2);
      });
      const calSq = evalRowsForDiag.map(s => {
        const y = Number.isFinite(Number(s.actual)) ? Number(s.actual) : (s.actual ? 1 : 0);
        const pCal = clampProbability(1 / (1 + Math.exp(-(evalFitForDiag.temp * logitProbability(s.rawProb) + evalFitForDiag.bias))));
        return Math.pow(pCal - y, 2);
      });
      uncertaintyDiag = computeCalibrationGateDiagnostics(rawSq, calSq, { alpha: 0.05 });
    }
    const bySport = {};
    const sportBuckets = new Map();
    const bucketPush = (map, s) => {
      const sk = String(s.sport || "other").toLowerCase();
      if (!map.has(sk)) map.set(sk, []);
      map.get(sk).push(s);
    };
    for (const s of samples) bucketPush(sportBuckets, s);
    for (const [sk, spRawSamples] of sportBuckets.entries()) {
      if (spRawSamples.length >= 12) {
        const spMeta = typeof fitMetaModel === "function"
          ? fitMetaModel(spRawSamples, { prior: priorWeights, minSamples: 20, minFit: 20, minHoldout: 10, minMarket: 8, splitRatio: 0.6 })
          : null;
        const spWeights = spMeta && Array.isArray(spMeta.weights) ? spMeta.weights : null;
        const spSamples = spWeights && canBlend
          ? spRawSamples.map(s => ({ ...s, rawProb: blendEnsembleComponents(s.components, spWeights) }))
          : spRawSamples.map(s => ({ ...s }));
        const spFit = fitCalibrationTemperature(spSamples);
        const spMet = computeReliabilityBins(spSamples, spFit.temp, spFit.bias, 10);
        let spTemp = spFit.temp, spBias = spFit.bias;
        let spEval = spMet;
        /** @type {string} */
        let spScope = EVALUATION_SCOPES.IN_SAMPLE;
        let spFitCount = spSamples.length, spHoldCount = 0, spPassed = false;
        if (spMeta) {
          spPassed = Boolean(spMeta.passed);
          spScope = spPassed ? EVALUATION_SCOPES.OUT_OF_SAMPLE : EVALUATION_SCOPES.IN_SAMPLE;
          spFitCount = spMeta.fitCount;
          spHoldCount = spMeta.holdoutCount;
          if (spPassed) {
            spTemp = spMeta.temp; spBias = spFit.bias;
            spEval = computeReliabilityBins(spSamples.slice(spFitCount), spTemp, spBias, 10);
          } else {
            spTemp = 1.0; spBias = 0.0; spEval = spMet;
          }
        } else {
          const spSplitIdx = Math.floor(spSamples.length * 0.6);
          const spFitSamples = spSplitIdx >= 20 ? spSamples.slice(0, spSplitIdx) : [];
          const spHoldSamples = spSplitIdx >= 20 ? spSamples.slice(spSplitIdx) : [];
          if (spFitSamples.length >= 20 && spHoldSamples.length >= 10) {
            const spHoldFit = fitCalibrationTemperature(spFitSamples);
            spTemp = spHoldFit.temp; spBias = spFit.bias;
            spEval = computeReliabilityBins(spHoldSamples, spTemp, spBias, 10);
            spScope = EVALUATION_SCOPES.OUT_OF_SAMPLE;
            spFitCount = spFitSamples.length; spHoldCount = spHoldSamples.length; spPassed = true;
          }
        }
        if (!spPassed) spEval = computeReliabilityBins(spSamples, 1.0, 0.0, 10);
        bySport[sk] = {
          temp: spPassed ? spTemp : 1.0, bias: spPassed ? spBias : 0.0,
          tempInSample: spFit.temp, biasInSample: spFit.bias,
          brierCal: spEval.brierCal, eceCal: spEval.eceCal, logLossCal: spEval.logLossCal ?? null,
          brierInSample: spMet.brierCal, eceInSample: spMet.eceCal, logLossInSample: spMet.logLossCal ?? null,
          sampleCount: spSamples.length,
          fitCount: spFitCount,
          holdoutCount: spPassed ? spHoldCount : 0,
          evaluationScope: spScope,
          ensembleWeights: spWeights || null,
          marketWeight: spMeta && Number.isFinite(Number(spMeta.marketWeight)) ? Number(spMeta.marketWeight) : null,
          marketShrinkWeight: spPassed && spMeta ? spMeta.marketShrinkWeight : 0,
          marketSkill: spMeta ? spMeta.marketSkill : null,
          mcBlendWeight: spWeights ? Number(clampNum(0.35 + 0.35 * (Number(spWeights[2]) - 0.10), 0.20, 0.50).toFixed(4)) : 0.35,
          sampleGate: { minHoldout: 10, holdoutCount: spPassed ? spHoldCount : 0, passed: spPassed }
        };
      }
    }
    const sigmaBySport = {};
    for (const [sk, rawMargins] of marginBuckets.entries()) {
      const rows = rawMargins.filter(x => x && Number.isFinite(x.margin) && Number.isFinite(x.expected));
      if (rows.length >= 4) {
        // Spread cover needs the residual around the model's expected margin.
        // The raw margin variance also contains team-strength and HFA effects.
        const residuals = rows.map(x => x.margin - x.expected);
        const meanR = residuals.reduce((a, b) => a + b, 0) / residuals.length;
        const varR = residuals.reduce((a, r) => a + Math.pow(r - meanR, 2), 0) / Math.max(1, residuals.length - 1);
        sigmaBySport[sk] = { sigma: Number(Math.sqrt(varR).toFixed(3)), meanResidual: Number(meanR.toFixed(3)), sampleCount: residuals.length };
      }
    }
    calibration.bySport = bySport;
    calibration.sigmaBySport = sigmaBySport;
    const sourceLabel = `ESPN Archive + Live (${samples.length}G · ${Object.keys(bySport).length}S)`;
    const gatePassed = meta
      ? (meta.passed && evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE)
      : (evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE && holdSamples.length >= 10 && samples.length >= 30);
    const probCalTemp = gatePassed && holdFit ? holdFit.temp : 1.0;
    const probCalBias = gatePassed && holdFit ? holdFit.bias : 0.0;
    const activeMetrics = gatePassed ? evalMetrics : computeReliabilityBins(samples, probCalTemp, probCalBias, 10);
    calibration.probCal = createProbCalRecord({
      evaluationScope,
      target: CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE,
      sampleGate: { minGames: 30, minHoldout: 10, games: samples.length, holdoutCount: meta ? meta.holdoutCount : (evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? holdSamples.length : 0), passed: gatePassed, uncertainty: uncertaintyDiag },
      temp: probCalTemp, bias: probCalBias,
      tempInSample: fit.temp, biasInSample: fit.bias,
      brierCal: activeMetrics.brierCal, eceCal: activeMetrics.eceCal, logLossCal: activeMetrics.logLossCal ?? null,
      brierInSample: metrics.brierCal, eceInSample: metrics.eceCal, logLossInSample: metrics.logLossCal ?? null,
      sampleCount: samples.length, espnCount, sourceLabel,
      fitCount: meta ? meta.fitCount : (evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? fitSamples.length : samples.length),
      holdoutCount: meta ? meta.holdoutCount : (evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? holdSamples.length : 0),
      ensembleWeights: metaWeights,
      marketWeight: meta && Number.isFinite(Number(meta.marketWeight)) ? Number(meta.marketWeight) : null,
      marketShrinkWeight: gatePassed && meta ? meta.marketShrinkWeight : 0,
      marketSkill: meta ? meta.marketSkill : null,
      mcBlendWeight: metaWeights ? Number(clampNum(0.35 + 0.35 * (Number(metaWeights[2]) - 0.10), 0.20, 0.50).toFixed(4)) : 0.35,
      metaModel: meta ? {
        lossMode: meta.lossMode, lambda: meta.lambda, splitRatio: meta.splitRatio,
        marketSampleCount: meta.marketSampleCount, prior: priorWeights
      } : null,
      bins: activeMetrics.bins
    });
    return { probCal: calibration.probCal, changed: true };
  }

  return Object.freeze({
    DEFAULT_SOURCE_LABEL,
    EVALUATION_SCOPES,
    CALIBRATION_TARGETS,
    SCOPE_INFO,
    getScopeInfo,
    getScopeLabel,
    getTargetLabel,
    createProbCalRecord,
    createPropCalRecord,
    createTennisCalRecord,
    createDefaultCalibration,
    getActiveTennisCalibration,
    runTennisCalibration,
    DEFAULT_TENNIS_SERVE_EDGE,
    renderCalibrationKpis,
    isCalibrationRecordActive,
    getActiveCalibrationParams,
    getActiveEnsembleWeights,
    getMarketShrinkWeight,
    calibrateProbability,
    regularizeExtremeProbability,
    getCalibratedMarginSigma,
    computeCalibrationGateDiagnostics,
    shrinkMatchupTowardMarket,
    estimateSoccerDrawProb,
    normalizeBoundedThreeWay,
    runEspnCalibration
  });
});
