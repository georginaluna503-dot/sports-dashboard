// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * prop-calibration.js — Empirical Prop Copula & Held-Out Prop Calibration
 *
 * Developer Notes:
 * - estimateEmpiricalLegCorrelation(): Computes Pearson r on shared game-keyed
 *   logs (`st.keyedVals`, n >= 5) with Bayesian shrinkage n / (n + 10) toward
 *   structural prior; falls back to structural prior when shared logs < 5.
 * - runEspnPropCalibration(): 60% chronological warm-up on `st.recentVals`,
 *   then the remaining 40% is split 50% fit / 50% held-out evaluation. Gated at
 *   >= 30 total samples with >= 10 held-out evaluation samples (>= 20 total /
 *   >= 10 held-out evaluation per sport).
 * - Known Caveat: Evaluates held-out logs against a rolling half-point mean
 *   proxy line when historical sportsbook prop closing lines are unavailable.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./stats-utils.js"));
  } else {
    root.PropCalibration = factory(root.StatsUtils);
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(_SU) {
  "use strict";
  if (!_SU || typeof _SU.clamp !== "function" || typeof _SU.clampProb !== "function" || typeof _SU.logit !== "function") {
    throw new Error("prop-calibration.js requires stats-utils.js (load stats-utils.js first)");
  }
  const clamp = _SU.clamp;
  const clampProb = _SU.clampProb;
  const safeLogit = _SU.logit;

  /**
   * Estimate empirical Pearson correlation between two prop legs using shared
   * game-keyed player stat residuals (st.keyedVals), shrunk toward structural prior.
   */
  function estimateEmpiricalLegCorrelation(a, b, deps) {
    const {
      ratingStore, canonicalPlayerKey, normalizePlayerStatKey,
      structuralPrior = 0, minSharedGames = 5, shrinkageK = 10
    } = deps;
    if (!ratingStore?.playerStats || !a?.player || !b?.player) {
      return { rho: structuralPrior, empirical: false, nShared: 0 };
    }
    const pkA = canonicalPlayerKey(a.player);
    const pkB = canonicalPlayerKey(b.player);
    const mkA = normalizePlayerStatKey(a.market || "", a.sport || "");
    const mkB = normalizePlayerStatKey(b.market || "", b.sport || "");
    const entA = ratingStore.playerStats.get(`${String(a.sport || "other").toLowerCase()}|${pkA}`) || ratingStore.playerStats.get(pkA);
    const entB = ratingStore.playerStats.get(`${String(b.sport || "other").toLowerCase()}|${pkB}`) || ratingStore.playerStats.get(pkB);
    const kvA = entA?.stats?.[mkA]?.keyedVals;
    const kvB = entB?.stats?.[mkB]?.keyedVals;
    let xs = [], ys = [], source = "keyedVals";
    if (kvA && kvB) {
      for (const key of Object.keys(kvA)) {
        if (Object.prototype.hasOwnProperty.call(kvB, key)) {
          const va = Number(kvA[key]), vb = Number(kvB[key]);
          if (Number.isFinite(va) && Number.isFinite(vb)) { xs.push(va); ys.push(vb); }
        }
      }
    }
    // Fallback: same-player recentVals series when keyed game logs are absent or too short.
    // Never align different players by series index; that pairing is not a shared game.
    if (xs.length < minSharedGames && pkA && pkA === pkB) {
      const rA = Array.isArray(entA?.stats?.[mkA]?.recentVals) ? entA.stats[mkA].recentVals : [];
      const rB = Array.isArray(entB?.stats?.[mkB]?.recentVals) ? entB.stats[mkB].recentVals : [];
      const nR = Math.min(rA.length, rB.length);
      if (nR >= minSharedGames) {
        xs = []; ys = []; source = "recentVals";
        for (let i = 0; i < nR; i++) {
          const va = Number(rA[rA.length - nR + i]), vb = Number(rB[rB.length - nR + i]);
          if (Number.isFinite(va) && Number.isFinite(vb)) { xs.push(va); ys.push(vb); }
        }
      }
    }
    const n = xs.length;
    if (n < minSharedGames) return { rho: structuralPrior, empirical: false, nShared: n, source: "prior_fallback" };

    const meanX = xs.reduce((s, v) => s + v, 0) / n;
    const meanY = ys.reduce((s, v) => s + v, 0) / n;
    let num = 0, ssX = 0, ssY = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - meanX, dy = ys[i] - meanY;
      num += dx * dy; ssX += dx * dx; ssY += dy * dy;
    }
    const denom = Math.sqrt(ssX * ssY);
    if (denom <= 1e-8) return { rho: structuralPrior, empirical: false, nShared: n, source };

    const rEmp = clamp(num / denom, -0.95, 0.95);
    const w = n / (n + shrinkageK);
    return {
      rho: clamp(w * rEmp + (1 - w) * structuralPrior, -0.95, 0.95),
      empirical: true,
      nShared: n,
      rEmp: Number(rEmp.toFixed(4)),
      source
    };
  }

  /**
   * Compute a shrunk empirical Pearson correlation for a pair of same-game prop
   * stats from paired game logs. Shrinks toward priorRho with weight n/(n+kappa).
   */
  function computeEmpiricalPropCorrelation(pairedGameLogs, statKeyA, statKeyB, priorRho = 0, shrinkageIntensity = 12) {
    const prior = Number.isFinite(Number(priorRho)) ? clamp(Number(priorRho), -0.85, 0.85) : 0;
    const fallback = (sampleSize, extra = {}) => ({
      rho: prior, empiricalRho: null, empirical: false, priorRho: prior,
      sampleSize, shrinkageWeight: 0, standardError: null, source: "prior_fallback", ...extra
    });
    const rows = Array.isArray(pairedGameLogs) ? pairedGameLogs : [];
    const xs = [], ys = [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const rawA = row[statKeyA] ?? row.playerA?.[statKeyA];
      const rawB = row[statKeyB] ?? row.playerB?.[statKeyB];
      if (rawA === null || rawA === undefined || rawA === "" || rawB === null || rawB === undefined || rawB === "") continue;
      const a = Number(rawA), b = Number(rawB);
      if (Number.isFinite(a) && Number.isFinite(b)) { xs.push(a); ys.push(b); }
    }
    const n = xs.length;
    if (n < 4) return fallback(n);
    const meanX = xs.reduce((s, v) => s + v, 0) / n;
    const meanY = ys.reduce((s, v) => s + v, 0) / n;
    let cov = 0, varX = 0, varY = 0;
    for (let i = 0; i < n; i++) {
      const dx = xs[i] - meanX, dy = ys[i] - meanY;
      cov += dx * dy; varX += dx * dx; varY += dy * dy;
    }
    if (varX <= 1e-12 || varY <= 1e-12) {
      return { ...fallback(n, { source: "degenerate_variance" }), empiricalRho: 0 };
    }
    const rEmp = clamp(cov / Math.sqrt(varX * varY), -0.95, 0.95);
    const kappaRaw = Number(shrinkageIntensity);
    const kappa = Math.max(4, Number.isFinite(kappaRaw) && kappaRaw > 0 ? kappaRaw : 12);
    const w = n / (n + kappa);
    const blended = w * rEmp + (1 - w) * prior;
    const seRho = Math.sqrt(Math.max(0, 1 - rEmp * rEmp) / Math.max(2, n - 2));
    return {
      rho: clamp(blended, -0.85, 0.85),
      empiricalRho: rEmp,
      empirical: true,
      priorRho: prior,
      sampleSize: n,
      shrinkageWeight: w,
      standardError: seRho,
      source: "empirical_ledoit_wolf"
    };
  }

  /**
   * Build a held-out chronological prop calibration dataset from playerStats.recentVals.
   * For each player+stat with >= 6 game logs, warm-up uses the first 60% (>=4 games);
   * the remaining 40% is split chronologically into fit and held-out evaluation
   * samples (no lookahead).
   */
  function runEspnPropCalibration(deps) {
    const {
      ratingStore, computePropOverUnderProb, getStatDispersionCV,
      fitCalibrationTemperature, computeReliabilityBins
    } = deps;
    const samples = [];
    const bySportMap = new Map();
    const fitSamples = [];
    const evalSamples = [];
    const bySportFitMap = new Map();
    const bySportEvalMap = new Map();

    if (ratingStore?.playerStats) {
      for (const entry of ratingStore.playerStats.values()) {
        const sport = String(entry?.sport || "other").toLowerCase();
        const statsObj = entry?.stats || {};
        for (const [mk, st] of Object.entries(statsObj)) {
          const vals = Array.isArray(st?.recentVals) ? st.recentVals.filter(Number.isFinite) : [];
          if (vals.length < 6) continue;
          const splitIdx = Math.max(4, Math.floor(vals.length * 0.6));
          const cv = getStatDispersionCV(mk, sport);

          let sum = 0, sumSq = 0, cnt = 0;
          for (let i = 0; i < splitIdx; i++) {
            sum += vals[i]; sumSq += vals[i] * vals[i]; cnt++;
          }
          const holdStart = splitIdx + Math.ceil((vals.length - splitIdx) * 0.5);
          for (let t = splitIdx; t < vals.length; t++) {
            const mean = sum / cnt;
            const empVar = Math.max(0, (sumSq / cnt) - mean * mean);
            const priorSd = Math.max(0.4, Math.abs(mean) * cv);
            const sd = Math.max(0.35, Math.sqrt(0.6 * empVar + 0.4 * priorSd * priorSd));
            const line = Math.floor(mean) + 0.5;
            const actualVal = vals[t];
            if (actualVal !== line && mean > 0) {
              const res = computePropOverUnderProb({ line, projection: mean, sd, market: mk, sport });
              const rec = { rawProb: clampProb(res.overProb), actual: actualVal > line ? 1 : 0, sport, weight: 1.0 };
              samples.push(rec);
              if (!bySportMap.has(sport)) bySportMap.set(sport, []);
              bySportMap.get(sport).push(rec);
              const isFit = t < holdStart;
              if (isFit) {
                fitSamples.push(rec);
                if (!bySportFitMap.has(sport)) bySportFitMap.set(sport, []);
                bySportFitMap.get(sport).push(rec);
              } else {
                evalSamples.push(rec);
                if (!bySportEvalMap.has(sport)) bySportEvalMap.set(sport, []);
                bySportEvalMap.get(sport).push(rec);
              }
            }
            sum += actualVal; sumSq += actualVal * actualVal; cnt++;
          }
        }
      }
    }

    if (samples.length < 30) {
      const unfitted = {
        temp: 1.0, bias: 0.0, brierCal: null, eceCal: null,
        sampleCount: samples.length,
        sourceLabel: samples.length > 0 ? `Props (${samples.length}/30 total · no holdout)` : "Unfitted (Need >=30 held-out props)",
        evaluationScope: "baseline",
        sampleGate: { minTotal: 30, minFit: 1, minHoldoutEval: 10, totalCount: samples.length, fitCount: 0, holdoutCount: 0, holdoutEvaluated: 0, heldOut: 0, passed: false },
        bins: []
      };
      if (ratingStore?.calibration) {
        ratingStore.calibration.propCal = unfitted;
        ratingStore.calibration.propBySport = {};
      }
      return unfitted;
    }

    const useHoldout = evalSamples.length >= 10 && fitSamples.length >= 1;
    const gatePassed = useHoldout && fitSamples.length >= 1 && samples.length >= 30;
    const fit = fitCalibrationTemperature(useHoldout ? fitSamples : samples);
    const metrics = computeReliabilityBins(useHoldout ? evalSamples : samples, fit.temp, fit.bias, 10);
    const metricsIn = useHoldout ? computeReliabilityBins(samples, fit.temp, fit.bias, 10) : metrics;
    const propBySport = {};
    for (const [sk, spSamples] of bySportMap.entries()) {
      if (spSamples.length >= 20) {
        const spFitSamples = bySportFitMap.get(sk) || [];
        const spEvalSamples = bySportEvalMap.get(sk) || [];
        const spHoldout = spEvalSamples.length >= 10 && spFitSamples.length >= 1;
        const spPassed = spHoldout && spFitSamples.length >= 1 && spSamples.length >= 20;
        const spFit = fitCalibrationTemperature(spHoldout ? spFitSamples : spSamples);
        const spMet = computeReliabilityBins(spHoldout ? spEvalSamples : spSamples, spFit.temp, spFit.bias, 10);
        const spMetIn = spHoldout ? computeReliabilityBins(spSamples, spFit.temp, spFit.bias, 10) : spMet;
        propBySport[sk] = {
          temp: spPassed ? spFit.temp : 1.0, bias: spPassed ? spFit.bias : 0.0,
          tempInSample: spFit.temp, biasInSample: spFit.bias,
          brierCal: spMet.brierCal, eceCal: spMet.eceCal, logLossCal: spMet.logLossCal ?? null,
          brierInSample: spMetIn.brierCal, eceInSample: spMetIn.eceCal, logLossInSample: spMetIn.logLossCal ?? null,
          sampleCount: spSamples.length,
          fitCount: spHoldout ? spFitSamples.length : spSamples.length,
          holdoutCount: spHoldout ? spEvalSamples.length : 0,
          calibrationError: Number.isFinite(Number(spMet.eceCal)) ? Number(spMet.eceCal) : 0.05,
          evaluationScope: spHoldout ? "out-of-sample-per-player-chronological-holdout" : "in-sample-not-held-out",
          sampleGate: { minTotal: 20, minFit: 1, minHoldoutEval: 10, totalCount: spSamples.length, fitCount: spHoldout ? spFitSamples.length : spSamples.length, holdoutCount: spHoldout ? spEvalSamples.length : 0, holdoutEvaluated: spHoldout ? spEvalSamples.length : 0, heldOut: spHoldout ? spEvalSamples.length : 0, passed: spPassed }
        };
      }
    }
    const cal = {
      temp: gatePassed ? fit.temp : 1.0, bias: gatePassed ? fit.bias : 0.0,
      tempInSample: fit.temp, biasInSample: fit.bias,
      brierCal: metrics.brierCal, eceCal: metrics.eceCal, logLossCal: metrics.logLossCal ?? null,
      brierInSample: metricsIn.brierCal, eceInSample: metricsIn.eceCal, logLossInSample: metricsIn.logLossCal ?? null,
      sampleCount: samples.length,
      fitCount: useHoldout ? fitSamples.length : samples.length,
      holdoutCount: useHoldout ? evalSamples.length : 0,
      calibrationError: Number.isFinite(Number(metrics.eceCal)) ? Number(metrics.eceCal) : 0.05,
      sourceLabel: `Held-Out Props (${useHoldout ? evalSamples.length : 0} eval · ${useHoldout ? fitSamples.length : samples.length} fit · ${samples.length} total)`,
      evaluationScope: gatePassed ? "out-of-sample-per-player-chronological-holdout" : "in-sample-not-held-out",
      sampleGate: {
        minTotal: 30, minFit: 1, minHoldoutEval: 10,
        totalCount: samples.length,
        fitCount: useHoldout ? fitSamples.length : samples.length,
        holdoutCount: useHoldout ? evalSamples.length : 0,
        holdoutEvaluated: useHoldout ? evalSamples.length : 0,
        heldOut: useHoldout ? evalSamples.length : 0,
        passed: gatePassed
      },
      bins: metrics.bins
    };
    if (ratingStore?.calibration) {
      ratingStore.calibration.propCal = cal;
      ratingStore.calibration.propBySport = propBySport;
    }
    return cal;
  }

  function calibratePropProbability(rawProb, sportCat, ratingStore) {
    const p = clampProb(rawProb);
    const propCal = ratingStore?.calibration?.propCal;
    const activeRec = (rec) => Boolean(rec && rec.sampleGate && rec.sampleGate.passed === true && /out-of-sample/.test(String(rec.evaluationScope || "")));
    const sk = String(sportCat || "").toLowerCase();
    const spCal = ratingStore?.calibration?.propBySport?.[sk];
    // Sport-specific out-of-sample records apply without requiring the pooled
    // global prop record, matching the matchup calibration fallback rules.
    let active = (spCal && spCal.sampleCount >= 20 && activeRec(spCal)) ? spCal : null;
    if (!active && propCal && (propCal.sampleCount || 0) >= 30 && activeRec(propCal)) active = propCal;
    if (!active) return p;
    return clampProb(1 / (1 + Math.exp(-(active.temp * safeLogit(p) + active.bias))));
  }

  // Parameter-risk metadata for Kelly sizing. Thin or miscalibrated prop
  // samples return a wider posterior SD through EngineBettingMath.resolvePosteriorSd.
  function getPropCalibrationUncertainty(ratingStore, sportCat = null) {
    const propCal = ratingStore?.calibration?.propCal;
    const activeRec = (rec) => Boolean(rec && rec.sampleGate && rec.sampleGate.passed === true && /out-of-sample/.test(String(rec.evaluationScope || "")));
    const sk = sportCat ? String(sportCat).toLowerCase() : null;
    const sp = sk ? ratingStore?.calibration?.propBySport?.[sk] : null;
    const rec = (sp && sp.sampleCount >= 20 && activeRec(sp)) ? sp : (propCal && activeRec(propCal) ? propCal : null);
    const sampleSize = rec ? Math.max(0, Number(rec.holdoutCount || rec.sampleCount || 0)) : 0;
    const ece = rec && Number.isFinite(Number(rec.calibrationError)) ? Number(rec.calibrationError) : (rec && Number.isFinite(Number(rec.eceCal)) ? Number(rec.eceCal) : (rec ? 0.05 : 0.12));
    return { sampleSize, calibrationError: ece, baseSd: 0.04, applied: Boolean(rec), sport: rec && rec === sp ? sk : "global" };
  }

  if (typeof globalThis !== "undefined") {
    globalThis.EmpiricalPropCorrelation = { computeEmpiricalPropCorrelation };
  }
  return {
    estimateEmpiricalLegCorrelation,
    computeEmpiricalPropCorrelation,
    runEspnPropCalibration,
    calibratePropProbability,
    getPropCalibrationUncertainty
  };
});
