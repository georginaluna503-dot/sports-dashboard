/* ═══════════════════════════════════════════════════════════════════════
 * engine-prop-distributions.js — Prop Distributions, Bayes Shrinkage, Posterior Grid & Copula (UMD)
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. Requires math, betting math, and player-key helpers from ctx.
 * - Owns the prop CDF memo cache; resetEngine calls clearCaches().
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EnginePropDistributions = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function exactNormalCdf(x) {
    const z = Number(x);
    if (!Number.isFinite(z)) return z > 0 ? 1 : 0;
    const xx = Math.abs(z) / Math.SQRT2;
    const t = 1 / (1 + 0.3275911 * xx);
    const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    const erf = 1 - poly * Math.exp(-xx * xx);
    return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
  }

  function evalExactDiscretePropLine(mean, variance, line, distType = "auto") {
    const mu = Math.max(0.01, Number(mean) || 0.01);
    const rawV = Number(variance);
    const v = Number.isFinite(rawV) && rawV > 0 ? rawV : mu;
    const L = Number(line);
    if (!Number.isFinite(L) || L < 0) return null;
    const dtype = String(distType || "auto").trim().toLowerCase().replace(/[^a-z0-9_]/g, "");
    if (dtype === "poisson_binomial" || dtype === "poissonbinomial" || dtype === "pb") return null;

    const finalize = (pUnder, pPush, distributionUsed) => {
      const pu = Math.max(0, Math.min(1, pUnder));
      const pp = Math.max(0, Math.min(1 - pu, pPush));
      const po = Math.max(0, 1 - pu - pp);
      const nonPushMass = Math.max(1e-9, po + pu);
      return {
        pOverRaw: po,
        pUnderRaw: pu,
        pPush: pp,
        pOverConditionalNoPush: po / nonPushMass,
        pUnderConditionalNoPush: pu / nonPushMass,
        distributionUsed,
        zeroMonteCarloError: true
      };
    };

    if (dtype === "lognormal" || dtype === "log_normal") {
      const sig2 = v > 1e-12 ? Math.log(1 + v / (mu * mu)) : 0;
      if (!(sig2 > 1e-12)) {
        const pOver = L > mu ? 1 : (L < mu ? 0 : 0);
        return finalize(1 - pOver, 0, "LogNormal_ExactCDF");
      }
      const sig = Math.sqrt(sig2);
      const logMu = Math.log(mu) - 0.5 * sig2;
      const pUnder = L <= 0 ? 0 : exactNormalCdf((Math.log(L) - logMu) / sig);
      return finalize(pUnder, 0, "LogNormal_ExactCDF");
    }
    if (dtype === "normal" || dtype === "gaussian") {
      const sd = Math.sqrt(Math.max(1e-12, v));
      const pUnder = exactNormalCdf((L - mu) / sd);
      return finalize(pUnder, 0, "Normal_ExactCDF");
    }
    const forcedPoisson = dtype === "poisson";
    const forcedNegBin = dtype === "negbin" || dtype === "neg_binomial" || dtype === "negativebinomial";
    if (!forcedPoisson && !forcedNegBin && dtype !== "auto") return null;

    const isWholeLine = Math.abs(L - Math.round(L)) < 1e-9;
    const floorK = isWholeLine ? Math.round(L) - 1 : Math.floor(L);
    const pushK = isWholeLine ? Math.round(L) : -1;
    const needSupport = Math.ceil(mu + 12 * Math.sqrt(v));
    if (needSupport > 50000) return null;
    const maxSupport = Math.max(60, needSupport);
    const useNegBin = forcedNegBin || (!forcedPoisson && dtype === "auto" && v > mu * 1.06);

    let pUnder = 0, pPush = 0;
    if (!useNegBin) {
      let logPk = -mu;
      for (let k = 0; k <= maxSupport; k++) {
        if (k > 0) logPk += Math.log(mu) - Math.log(k);
        const pk = Math.exp(logPk);
        if (k <= floorK) pUnder += pk;
        else if (k === pushK) pPush = pk;
        if (k > mu && pk < 1e-15) break;
      }
    } else {
      const vEff = Math.max(mu * 1.000001, v);
      const r = Math.max(0.05, (mu * mu) / Math.max(1e-9, vEff - mu));
      const p = r / (r + mu);
      const q = 1 - p;
      let logPk = r * Math.log(p);
      for (let k = 0; k <= maxSupport; k++) {
        if (k > 0) logPk += Math.log(k + r - 1) - Math.log(k) + Math.log(q);
        const pk = Math.exp(logPk);
        if (k <= floorK) pUnder += pk;
        else if (k === pushK) pPush = pk;
        if (k > mu && pk < 1e-15) break;
      }
    }
    return finalize(pUnder, pPush, useNegBin ? "NegativeBinomial_ExactPMF" : "Poisson_ExactPMF");
  }

  if (typeof globalThis !== "undefined") {
    globalThis.ExactPropPmfEvaluator = { evalExactDiscretePropLine };
  }

  function createPropDistributions(ctx) {
  const {
    _PC,
    ratingStore,
    logMath,
    seededHash,
    mulberry32,
    sampleStandardNormal,
    samplePoisson,
    sampleGamma,
    sampleNegBin,
    poissonBinomialPMF,
    clamp,
    clampProb,
    normalCDF,
    probit,
    poissonPMF,
    poissonCDF,
    negBinPMF,
    negBinomialCDF,
    logNormalCDF,
    projectCorrelationToPSD,
    canonicalTeamKey,
    canonicalPlayerKey,
    normalizePlayerStatKey,
    teamNamesMatch,
    normalizeInjuryStatus,
    LruMap,
    choleskyDecompose,
    studentTQuantile
  } = ctx;
  const cdfMemoCache = new LruMap(8000);
  const posteriorResultCache = new LruMap(4096);
  const mcResultCache = new LruMap(4096);
  const LANCZOS_COEFFS = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
  function logGammaFast(z) {
    const nz = Number(z);
    if (nz < 0.5) return Math.log(Math.PI) - Math.log(Math.max(1e-16, Math.abs(Math.sin(Math.PI * nz)))) - logGammaFast(1 - nz);
    const z1 = nz - 1;
    let x = LANCZOS_COEFFS[0];
    for (let i = 1; i < LANCZOS_COEFFS.length; i++) x += LANCZOS_COEFFS[i] / (z1 + i);
    const t = z1 + 7.5;
    return 0.5 * Math.log(2 * Math.PI) + (z1 + 0.5) * Math.log(t) - t + Math.log(x);
  }

  const PROP_DIST_EXPLICIT = new Map(Object.entries({
    goals: "POISSON", home_runs: "POISSON", aces: "POISSON", touchdowns: "POISSON",
    steals: "POISSON", blocks: "POISSON", threes: "POISSON", hits: "POISSON", rbis: "POISSON", strikeouts: "POISSON",
    dunks: "POISSON", fg_made: "POISSON_BINOMIAL", two_pt_made: "POISSON_BINOMIAL",
    quarters_3pt: "POISSON_BINOMIAL", quarters_5pt: "POISSON_BINOMIAL",
    points: "NEGBIN", pra: "NEGBIN", pts_rebs: "NEGBIN", pts_asts: "NEGBIN", rebs_asts: "NEGBIN",
    assists: "NEGBIN", rebounds: "NEGBIN", shots_on_goal: "NEGBIN", shots_on_target: "NEGBIN",
    saves: "NEGBIN", receptions: "NEGBIN", total_bases: "NEGBIN", tackles: "NEGBIN", clearances: "NEGBIN", shots: "NEGBIN",
    passing_yards: "LOGNORMAL", rushing_yards: "LOGNORMAL", receiving_yards: "LOGNORMAL"
  }));
  function selectPropDistribution(market = "", override = "AUTO", projection = null, sport = "") {
    if (override && override !== "AUTO") return override;
    const norm = normalizePlayerStatKey(market, sport);
    if (PROP_DIST_EXPLICIT.has(norm)) return PROP_DIST_EXPLICIT.get(norm);
    const m = String(market).toUpperCase();
    if (/QUARTERS WITH|FG MADE|FREE THROWS MADE|TWO POINTERS MADE|FIELD GOALS MADE/.test(m)) return "POISSON_BINOMIAL";
    if (/\b(YARDS|YDS|LONGEST)\b/.test(m)) return "LOGNORMAL";
    if (/\b(ASSISTS|REBOUNDS|STRIKEOUTS|SHOTS ON GOAL|SOG|SHOTS ON TARGET|SAVES|RECEPTIONS|TOTAL BASES|TACKLES|CLEARANCES|PASSES ATTEMPTED|DRIBBLES|PUNCHES)\b/.test(m)) return "NEGBIN";
    if (/\b(GOALS|HOME RUNS|HR|ACES|TOUCHDOWNS|TD|STEALS|BLOCKS|3-PT|3PM|THREES|HITS|RBI|DUNKS|FOULS|TURNOVERS)\b/.test(m)) return "POISSON";
    if (sport === "esports" && /KILLS/.test(m)) return "NEGBIN";
    return "NORMAL";
  }

  function buildPoissonBinomialTrials(meanProj, line, sport = "", market = "") {
    const m = String(market).toUpperCase();
    let nTrials = 4;
    if (/QUARTERS/.test(m)) nTrials = 4;
    else if (/3-PT|FG MADE|FREE THROWS/.test(m)) nTrials = Math.max(4, Math.min(24, Math.round(Math.max(meanProj, line) * 2.1)));
    else if (/KILLS/.test(m) && sport === "esports") nTrials = 12;
    else nTrials = Math.max(4, Math.min(18, Math.round(Math.max(meanProj, line) * 1.8)));
    const avgP = clamp(meanProj / nTrials, 0.04, 0.94);
    const probs = [];
    for (let i = 0; i < nTrials; i++) {
      const tilt = ((i / Math.max(1, nTrials - 1)) - 0.5) * 0.16;
      probs.push(clamp(avgP + tilt, 0.02, 0.96));
    }
    return probs;
  }

  function resolveNegBinVariance(mean, sd, rSpecific) {
    const mu = Math.max(0.01, Number(mean) || 0.01);
    const r = Number(rSpecific);
    if (Number.isFinite(r) && r > 0) return Math.max(mu * 1.000001, mu + (mu * mu) / r);
    const s = Number(sd);
    const rawVar = Number.isFinite(s) && s > 0 ? s * s : mu * 1.25;
    return Math.max(mu * 1.000001, rawVar);
  }

  function computePropOverUnderProb({ line, projection, sd, market, sport = "", distOverride = "AUTO", rSpecific = null }) {
    const safeLine = Number.isFinite(Number(line)) ? Number(line) : 0;
    const safeProj = Number.isFinite(Number(projection)) ? Math.max(0.01, Number(projection)) : Math.max(0.01, safeLine);
    const dist = selectPropDistribution(market, distOverride, safeProj, sport);
    const safeSd = Number.isFinite(Number(sd)) && Number(sd) > 0 ? Number(sd) : Math.max(0.5, Math.abs(safeLine) * 0.16);
    const rTag = Number.isFinite(Number(rSpecific)) && Number(rSpecific) > 0 ? Number(rSpecific).toFixed(3) : "";
    const marketTag = String(market || "").trim().toLowerCase();
    const memoKey = `${dist}|${marketTag}|${sport}|${safeLine.toFixed(4)}|${safeProj.toFixed(4)}|${safeSd.toFixed(4)}|${rTag}`;
    if (cdfMemoCache.has(memoKey)) return { ...cdfMemoCache.get(memoKey) };

    let overProb, pushProb = 0, exact = null, exactPmfUsed = false, distributionUsed = dist;
    const isWholeLine = Math.abs(safeLine - Math.round(safeLine)) < 1e-9, kFloor = Math.floor(safeLine);
    if (dist === "POISSON_BINOMIAL") {
      const trials = buildPoissonBinomialTrials(safeProj, safeLine, sport, market);
      const pmf = poissonBinomialPMF(trials);
      if (isWholeLine) {
        const kInt = Math.round(safeLine);
        pushProb = (kInt >= 0 && kInt < pmf.length) ? pmf[kInt] : 0;
        let cdf = 0; for (let i = 0; i <= Math.min(kInt, pmf.length - 1); i++) cdf += pmf[i];
        overProb = Math.max(0, 1 - cdf) / Math.max(1e-6, 1 - pushProb);
      } else {
        let cdf = 0; for (let i = 0; i <= Math.min(kFloor, pmf.length - 1); i++) cdf += pmf[i];
        overProb = 1 - cdf;
      }
      exactPmfUsed = true;
      distributionUsed = "PoissonBinomial_ExactDP";
    } else {
      // Route every analytic prop family through the exact PMF/CDF evaluator.
      // NegBin uses the true variance (sd^2 or r-specific mean-variance relation),
      // guarded only at variance > mean instead of the old 1.2x floor.
      let variance = safeSd * safeSd;
      if (dist === "POISSON") variance = safeProj;
      else if (dist === "NEGBIN") variance = resolveNegBinVariance(safeProj, safeSd, rSpecific);
      exact = evalExactDiscretePropLine(safeProj, variance, safeLine, String(dist).toLowerCase());
      if (exact) {
        overProb = exact.pOverConditionalNoPush;
        pushProb = exact.pPush;
        exactPmfUsed = true;
        distributionUsed = exact.distributionUsed;
      } else if (dist === "POISSON") {
        if (isWholeLine) { const kInt = Math.round(safeLine); pushProb = poissonPMF(kInt, safeProj); overProb = Math.max(0, 1 - poissonCDF(kInt, safeProj)) / Math.max(1e-6, 1 - pushProb); }
        else overProb = 1 - poissonCDF(kFloor, safeProj);
        distributionUsed = "Poisson_CDF";
      } else if (dist === "NEGBIN") {
        const varNB = resolveNegBinVariance(safeProj, safeSd, rSpecific);
        if (isWholeLine) { const kInt = Math.round(safeLine); pushProb = negBinPMF(kInt, safeProj, varNB); overProb = Math.max(0, 1 - negBinomialCDF(kInt, safeProj, varNB)) / Math.max(1e-6, 1 - pushProb); }
        else overProb = 1 - negBinomialCDF(kFloor, safeProj, varNB);
        distributionUsed = "NegativeBinomial_CDF";
      } else if (dist === "LOGNORMAL") { overProb = 1 - logNormalCDF(safeLine, safeProj, safeSd); distributionUsed = "LogNormal_CDF"; }
      else { overProb = 1 - normalCDF(safeLine, safeProj, safeSd); distributionUsed = "Normal_CDF"; }
    }

    const clampedOver = clampProb(overProb), underProb = clampProb(1 - clampedOver);
    const finalPush = Math.max(0, Math.min(1, Number(pushProb) || 0));
    const nonPushMass = Math.max(0, 1 - finalPush);
    const pOverRaw = clampedOver * nonPushMass;
    const pUnderRaw = Math.max(0, nonPushMass - pOverRaw);
    const equation = dist === "POISSON_BINOMIAL" ? `P(X > ${safeLine}) via Poisson-Binomial(μ=${safeProj.toFixed(2)})`
      : dist === "POISSON" ? `P(X > ${safeLine}) via Poisson(λ=${safeProj.toFixed(2)})`
      : dist === "NEGBIN" ? `P(X > ${safeLine}) via NegBin(μ=${safeProj.toFixed(2)}, σ=${safeSd.toFixed(2)})`
      : dist === "LOGNORMAL" ? `1 - Φ_LN(${safeLine}; μ=${safeProj.toFixed(2)}, σ=${safeSd.toFixed(2)})`
      : `1 - Φ((${safeLine} - ${safeProj.toFixed(2)}) / ${safeSd.toFixed(2)})`;
    const res = {
      dist, overProb: clampedOver, underProb, pushProb: Number(finalPush.toFixed(4)), equation,
      exactPmf: exactPmfUsed, zeroMonteCarloError: true, distributionUsed,
      pOverRaw: Number(pOverRaw.toFixed(8)), pUnderRaw: Number(pUnderRaw.toFixed(8)), pPush: Number(finalPush.toFixed(8)),
      pOverConditionalNoPush: clampedOver, pUnderConditionalNoPush: underProb
    };
    cdfMemoCache.set(memoKey, Object.freeze({ ...res }));
    return res;
  }

  const SPORT_BAYES_KAPPA = {
    basketball: 5.0, football: 3.0, hockey: 6.0, baseball: 8.0,
    soccer: 5.0, tennis: 4.0, mma: 2.5, boxing: 2.5, golf: 4.0, racing: 4.0, esports: 4.0
  };
  function computeEwmaMean(vals = [], alpha = 0.25) {
    if (!vals.length) return NaN;
    let ewma = vals[0];
    for (let i = 1; i < vals.length; i++) ewma = alpha * vals[i] + (1 - alpha) * ewma;
    return ewma;
  }

  function computeConjugatePropPosterior(priorMean, priorSd, obsMean, obsVar, effectiveN) {
    const mu0 = Number(priorMean) || 0;
    const tau2 = Math.max(1e-4, Math.pow(Number(priorSd) || 1, 2));
    const nEff = Math.max(0, Number(effectiveN) || 0);
    if (nEff <= 0 || !Number.isFinite(obsMean)) {
      return { mean: mu0, sd: Math.sqrt(tau2), predictiveSd: Math.sqrt(tau2) };
    }
    const sig2 = Math.max(1e-3, Number(obsVar) || tau2);
    const postPrec = (1 / tau2) + (nEff / sig2);
    const postVar = 1 / postPrec;
    const postMean = postVar * ((mu0 / tau2) + ((nEff * obsMean) / sig2));
    return {
      mean: postMean,
      sd: Math.sqrt(postVar),
      predictiveSd: Math.sqrt(postVar + sig2)
    };
  }

  function bayesianPropShrinkage({ line, profile, sport, market, lineDisplay = "", allowedWagerTypes = "" }) {
    const kappa = SPORT_BAYES_KAPPA[sport] || 4.5;
    if (!profile || profile.count < 1) {
      return { bayesMean: line, priorWeight: 1.0, obsWeight: 0.0 };
    }
    const recent = Array.isArray(profile.recentVals) && profile.recentVals.length ? profile.recentVals : [];
    const ewma = recent.length >= 2 ? computeEwmaMean(recent, 0.25) : profile.avg;
    const meanObs = recent.length ? (0.65 * ewma + 0.35 * profile.avg) : profile.avg;
    // Compare mean and median on the recent window. One outlier game can pull
    // the mean above the median, which biased projections upward (7 OVER / 0
    // UNDER). For windows of 5+ games, shrink the upward-skewed mean halfway
    // toward the median before Bayesian shrinkage so projections stay honest.
    const sortedRecent = recent.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    const recentMedian = sortedRecent.length ? (sortedRecent.length % 2 ? sortedRecent[(sortedRecent.length - 1) / 2] : 0.5 * (sortedRecent[sortedRecent.length / 2 - 1] + sortedRecent[sortedRecent.length / 2])) : null;
    const upwardSkew = recent.length >= 5 && recentMedian !== null ? Math.max(0, meanObs - recentMedian) : 0;
    const obsMean = upwardSkew > 0 ? 0.5 * meanObs + 0.5 * recentMedian : meanObs;
    const nEff = Math.min(24, Math.max(profile.count, recent.length));
    const obsWeight = nEff / (nEff + kappa);
    // A milestone line (for example 3+ goals -> line 2.5) is a tail threshold,
    // not the expected value. Shrinking an observed 0.5-goal rate toward 2.5
    // would invent a 15% chance for a 3+ goal game and a huge false EV edge.
    const isMilestone = /^\s*\d+(?:\.\d+)?\s*\+\s*$/.test(String(lineDisplay || "")) ||
      /\bmilestones?\b/i.test(String(market || ""));
    const priorMean = isMilestone ? Math.max(0.01, Number.isFinite(obsMean) ? obsMean : profile.avg) : line;
    const posterior = computeConjugatePropPosterior(priorMean, 1, obsMean, kappa, nEff);
    const bayesMean = posterior.mean;
    const meanBayesMean = obsWeight * meanObs + (1 - obsWeight) * priorMean;
    const medianObs = recentMedian !== null ? recentMedian : meanObs;
    const medianBayesMean = obsWeight * medianObs + (1 - obsWeight) * priorMean;
    return {
      bayesMean, meanBayesMean, medianBayesMean, recentMean: meanObs, recentMedian,
      skewAdjustment: Number(upwardSkew.toFixed(4)), skewAdjusted: upwardSkew > 0,
      priorWeight: 1 - obsWeight, obsWeight, posteriorSd: posterior.sd, predictiveSd: posterior.predictiveSd
    };
  }

  /**
   * Downside minutes adjustment for blowout blowouts and foul trouble. Only
   * counting stats lose minutes; efficiency markets are left untouched.
   */
  function computePropDownsideAdjustment({ sport = "", market = "", homeSpread = null, isHomePlayer = false, recentVals = [] } = {}) {
    const m = String(market || "").toLowerCase();
    const counting = /point|pts|assist|ast|pass|rush|rec|yard|goal|shot|pra|rebound|reb|three|3pt/.test(m);
    if (!counting) return { multiplier: 1, blowoutMult: 1, foulTroubleMult: 1, lowMinuteFraction: 0, reason: "non-counting" };
    const sp = String(sport || "").toLowerCase();
    let blowoutMult = 1;
    const absSpread = Number.isFinite(Number(homeSpread)) ? Math.abs(Number(homeSpread)) : 0;
    if (absSpread > 0 && /^(basketball|football|hockey)$/.test(sp)) {
      if (sp === "basketball") blowoutMult = absSpread >= 13.5 ? 0.90 : (absSpread >= 9.5 ? 0.94 : (absSpread >= 7 ? 0.97 : 1));
      else if (sp === "football") blowoutMult = absSpread >= 14 ? 0.92 : (absSpread >= 10 ? 0.96 : 1);
      else blowoutMult = absSpread >= 3 ? 0.96 : 1;
    }
    const vals = (Array.isArray(recentVals) ? recentVals : []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    let foulTroubleMult = 1, lowMinuteFraction = 0;
    if (vals.length >= 5 && sp === "basketball") {
      const med = vals.length % 2 ? vals[(vals.length - 1) / 2] : 0.5 * (vals[vals.length / 2 - 1] + vals[vals.length / 2]);
      if (med > 0) {
        const low = vals.filter(v => v <= 0.5 * med).length;
        lowMinuteFraction = low / vals.length;
        if (low > 0) foulTroubleMult = clamp(1 - 0.25 * lowMinuteFraction, 0.90, 0.99);
      }
    }
    return {
      multiplier: clamp(blowoutMult * foulTroubleMult, 0.85, 1),
      blowoutMult, foulTroubleMult, lowMinuteFraction: Number(lowMinuteFraction.toFixed(3)),
      reason: blowoutMult < 1 || foulTroubleMult < 1 ? "blowout-or-foul-trouble" : "none"
    };
  }

  function buildPropPosteriorModel({ bayesMean, sd, dist, recentVals, rSpecific }) {
    const priorMean = Math.max(0.05, bayesMean);
    const priorSd = Math.max(0.5, sd * 1.5);
    const obs = Array.isArray(recentVals) && recentVals.length ? recentVals.slice(-12) : [bayesMean];
    const obsSd = Math.max(0.35, sd);
    const isPoissonLike = dist === "POISSON";
    const isNegBin = dist === "NEGBIN";
    const isLogNormal = dist === "LOGNORMAL";
    const obsNum = obs.map(v => Math.max(0, Number(v)));
    const obsMean = obsNum.reduce((a, b) => a + b, 0) / Math.max(1, obsNum.length);
    const obsInt = (isPoissonLike || isNegBin) ? obsNum.map(y => Math.round(y)) : null;
    const obsLgInt = (isPoissonLike || isNegBin) ? obsInt.map(k => logGammaFast(k + 1)) : null;
    const obsLogY = isLogNormal ? obsNum.map(y => Math.log(Math.max(0.05, y))) : null;
    const obsVar = Math.max(0.15, obsSd * obsSd);
    // Precompute observation terms that do not depend on theta.
    // The NEGBIN branch previously recomputed variance, r, p, and logGamma for
    // every observation at every grid node, which made one prop cost over 1 ms
    // of CPU and caused Workers Free 10 ms chunks to be killed.
    const obsCount = obsInt ? obsInt.length : 0;
    let obsSumK = 0, obsSumLg = 0;
    if (obsInt) for (let i = 0; i < obsCount; i++) { obsSumK += obsInt[i]; obsSumLg += obsLgInt[i]; }
    // Group NEGBIN observations by integer value and evaluate logGamma(k+r)
    // with a recurrence across sorted k values. Scratch arrays avoid a Map
    // allocation at every grid node.
    const negBinGroups = (() => {
      if (!isNegBin) return null;
      const counts = new Map();
      for (const k of obsInt) counts.set(k, (counts.get(k) || 0) + 1);
      const ks = Array.from(counts.keys()).sort((a, b) => a - b);
      return {
        ks,
        counts: ks.map(k => counts.get(k)),
        lgKFact: ks.map(k => logGammaFast(k + 1)),
        krScratch: ks.map(() => 0)
      };
    })();
    let logYSum = 0, logYSqSum = 0;
    if (obsLogY) for (let i = 0; i < obsLogY.length; i++) { logYSum += obsLogY[i]; logYSqSum += obsLogY[i] * obsLogY[i]; }
    const obsLogLen = obsLogY ? obsLogY.length : 0;
    const rSpecificNum = Number(rSpecific);
    const hasRSpecific = Number.isFinite(rSpecificNum) && rSpecificNum > 0;
    const obsSdSq = obsSd * obsSd;

    const logPost = (th) => {
      if (!(th > 0)) return -1e9;
      const safeTh = Math.max(1e-6, th);
      const priorD = (th - priorMean) / priorSd;
      let lp = -0.5 * priorD * priorD;
      if (isPoissonLike) {
        const logTh = Math.log(safeTh);
        lp += obsSumK * logTh - obsCount * safeTh - obsSumLg;
      } else if (negBinGroups) {
        const vNB = hasRSpecific
          ? Math.max(safeTh * 1.000001, safeTh + (safeTh * safeTh) / rSpecificNum)
          : Math.max(safeTh * 1.000001, obsSdSq);
        const rNB = Math.max(0.05, (safeTh * safeTh) / Math.max(1e-9, vNB - safeTh));
        const pNB = rNB / (rNB + safeTh);
        const lgR = logGammaFast(rNB);
        const base = rNB * Math.log(pNB);
        const log1mP = Math.log(1 - pNB);
        const ks = negBinGroups.ks, counts = negBinGroups.counts, lgKFact = negBinGroups.lgKFact, kr = negBinGroups.krScratch;
        let prevK = 0, lgCurrent = lgR;
        for (let gi = 0; gi < ks.length; gi++) {
          const k = ks[gi];
          if (k === 0) { kr[gi] = lgR; continue; }
          if (k - prevK <= 10) {
            for (let j = prevK; j < k; j++) lgCurrent += Math.log(rNB + j);
          } else {
            lgCurrent = logGammaFast(k + rNB);
          }
          kr[gi] = lgCurrent;
          prevK = k;
        }
        let sum = 0;
        for (let gi = 0; gi < ks.length; gi++) {
          sum += counts[gi] * ((kr[gi] - lgKFact[gi] - lgR) + base + ks[gi] * log1mP);
        }
        lp += sum;
      } else if (isLogNormal) {
        const sig2 = Math.log(1 + obsVar / (safeTh * safeTh));
        const muL = Math.log(safeTh) - 0.5 * sig2;
        const inv2sig2 = 0.5 / sig2;
        const halfLogSig2 = 0.5 * Math.log(sig2);
        const sumSq = logYSqSum - 2 * muL * logYSum + obsLogLen * muL * muL;
        lp -= sumSq * inv2sig2 + logYSum + obsLogLen * halfLogSig2;
      }
      return lp;
    };
    return { priorMean, priorSd, obsSd, obsNum, obsMean, logPost };
  }

  function buildPropPredictiveOverProb({ dist, line, obsSd, rSpecific }) {
    const rawLine = Number(line);
    const kFloor = Math.floor(rawLine);
    const kInt = Math.round(rawLine);
    const isWholeLine = Math.abs(rawLine - kInt) < 1e-9;
    return (th) => {
      const safeTh = Math.max(1e-6, th);
      if (kFloor < 0) return 1;
      if (dist === "POISSON") {
        // Direct PMF recurrence avoids auditCountCDF/logGamma work at each grid node.
        const m = Math.max(1e-6, safeTh);
        let pmf = Math.exp(-m), cdf = pmf, pmfAtLine = kInt === 0 ? pmf : 0;
        for (let k = 1; k <= kFloor; k++) {
          pmf *= m / k;
          cdf += pmf;
          if (k === kInt) pmfAtLine = pmf;
        }
        const tail = Math.max(0, 1 - cdf);
        return isWholeLine ? tail / Math.max(1e-6, 1 - pmfAtLine) : tail;
      }
      if (dist === "NEGBIN") {
        const varNB = resolveNegBinVariance(safeTh, obsSd, rSpecific);
        const m = Math.max(1e-4, safeTh);
        const v = Math.max(m * 1.000001, varNB);
        const rNB = Math.max(0.05, (m * m) / (v - m));
        const pNB = rNB / (rNB + m);
        const oneMinusP = 1 - pNB;
        let pmf = Math.exp(rNB * Math.log(pNB));
        let cdf = pmf, pmfAtLine = kInt === 0 ? pmf : 0;
        for (let k = 1; k <= kFloor; k++) {
          pmf *= (rNB + k - 1) / k * oneMinusP;
          cdf += pmf;
          if (k === kInt) pmfAtLine = pmf;
        }
        const tail = Math.max(0, 1 - cdf);
        return isWholeLine ? tail / Math.max(1e-6, 1 - pmfAtLine) : tail;
      }
      if (dist === "LOGNORMAL") return 1 - logNormalCDF(rawLine, safeTh, obsSd);
      return 1 - normalCDF(rawLine, safeTh, obsSd);
    };
  }

  // A deterministic adaptive grid integrates the posterior target in u = log(theta).
  // Workers Free has a 10 ms CPU limit: per-prop random-walk sampling cost
  // ~1-3 ms and caused 80-prop chunks to be CPU-killed and to cascade into
  // busy retries. The Jacobian theta turns p(theta) dtheta into p(exp(u)) exp(u) du,
  // so the integrand is g(u) = p(exp(u)) * exp(u). Candidate seeds cover the full
  // range plus tight clusters near the prior mean and the observed mean, so narrow
  // posteriors never fall between coarse nodes. Golden-section search then finds
  // the mode, and adaptive Simpson panels start at the mode at its own width and
  // grow outward, so both narrow and wide left-skewed posteriors keep accuracy.
  function findPropPosteriorPeak(logPost, { priorMean, priorSd, obsSd, obsMean, logLo, logHi }) {
    const candidates = [];
    const pushGrid = (center, half, n) => {
      for (let i = 0; i < n; i++) candidates.push(center - half + (2 * half * i) / (n - 1));
    };
    pushGrid((logLo + logHi) / 2, (logHi - logLo) / 2, 15);
    const priorRel = Math.min(3, priorSd / priorMean);
    pushGrid(Math.log(priorMean), 2 * priorRel, 9);
    const obsBase = Math.max(0.05, obsMean > 0 ? obsMean : priorMean);
    const obsRel = Math.min(3, obsSd / obsBase);
    pushGrid(Math.log(obsBase), 2 * Math.max(obsRel, 0.02), 9);
    candidates.sort((a, b) => a - b);
    const seeds = [];
    for (const raw of candidates) {
      const u = Math.max(logLo, Math.min(logHi, raw));
      if (!seeds.length || u - seeds[seeds.length - 1] > 1e-9) seeds.push(u);
    }
    const f = (u) => logPost(Math.exp(u)) + u;
    let bestIdx = 0, bestG = -Infinity;
    for (let i = 0; i < seeds.length; i++) {
      const g = f(seeds[i]);
      if (g > bestG) { bestG = g; bestIdx = i; }
    }
    let a = seeds[Math.max(0, bestIdx - 1)], b = seeds[Math.min(seeds.length - 1, bestIdx + 1)];
    const bracketWidth = Math.max(1e-9, b - a);
    const tol = Math.max(1e-7, 2e-4 * bracketWidth);
    const phi = (Math.sqrt(5) - 1) / 2;
    let x1 = b - phi * (b - a), x2 = a + phi * (b - a);
    let f1 = f(x1), f2 = f(x2);
    for (let it = 0; it < 32 && b - a > tol; it++) {
      if (f1 < f2) {
        a = x1; x1 = x2; f1 = f2;
        x2 = a + phi * (b - a); f2 = f(x2);
      } else {
        b = x2; x2 = x1; f2 = f1;
        x1 = b - phi * (b - a); f1 = f(x1);
      }
    }
    const uPeak = (a + b) / 2;
    return { uPeak, maxG: f(uPeak), bracketWidth };
  }

  function buildAdaptivePosteriorGrid(logPost, { uPeak, maxG, bracketWidth, logLo, logHi }) {
    const EPS_BASE = 3e-5;
    const scaledDensity = (u) => {
      const g = logPost(Math.exp(u)) + u - maxG;
      return g < -745 ? 0 : Math.exp(g);
    };
    const sideScale = (dir) => {
      const limit = dir < 0 ? (uPeak - logLo) : (logHi - uPeak);
      let delta = Math.min(limit, Math.max(bracketWidth * 0.5, 1e-6));
      for (let it = 0; it < 14; it++) {
        const d = maxG - (logPost(Math.exp(uPeak + dir * delta)) + uPeak + dir * delta);
        if (d >= 0.5 && d <= 2.0) break;
        const mult = Math.max(0.1, Math.min(3, Math.sqrt(1 / Math.max(d, 0.02))));
        const next = Math.min(limit, delta * mult);
        if (Math.abs(next - delta) <= 1e-13) break;
        delta = next;
      }
      return Math.max(1e-8, delta);
    };
    const hL = sideScale(-1), hR = sideScale(1);
    const panels = [];
    const totalRange = Math.max(1e-9, logHi - logLo);
    const adapt = (a, b, fa, fm, fb, whole, eps, depth) => {
      const m = (a + b) / 2, lm = (a + m) / 2, rm = (m + b) / 2;
      const fl = scaledDensity(lm), fr = scaledDensity(rm);
      const left = (m - a) / 6 * (fa + 4 * fl + fm);
      const right = (b - m) / 6 * (fm + 4 * fr + fb);
      const delta = left + right - whole;
      if (depth <= 0 || Math.abs(delta) <= 15 * eps) {
        panels.push([a, m, b, fa, fm, fb]);
        return;
      }
      adapt(a, m, fa, fl, fm, left, eps / 2, depth - 1);
      adapt(m, b, fm, fr, fb, right, eps / 2, depth - 1);
    };
    const integrateInterval = (a, b, fa, fb) => {
      const m = (a + b) / 2;
      const fm = scaledDensity(m);
      const whole = (b - a) / 6 * (fa + 4 * fm + fb);
      adapt(a, b, fa, fm, fb, whole, EPS_BASE * (b - a) / totalRange, 26);
    };
    const CUTOFF = maxG - 32;
    let cur = uPeak, curF = 1, step = hL;
    for (let k = 0; k < 80 && cur > logLo; k++) {
      const nxt = Math.max(logLo, cur - step);
      const lgNxt = logPost(Math.exp(nxt)) + nxt;
      const nxtF = lgNxt < -745 ? 0 : Math.exp(lgNxt - maxG);
      integrateInterval(nxt, cur, nxtF, curF);
      if (nxt <= logLo || lgNxt < CUTOFF) break;
      cur = nxt; curF = nxtF; step *= 2;
    }
    cur = uPeak; curF = 1; step = hR;
    for (let k = 0; k < 80 && cur < logHi; k++) {
      const nxt = Math.min(logHi, cur + step);
      const lgNxt = logPost(Math.exp(nxt)) + nxt;
      const nxtF = lgNxt < -745 ? 0 : Math.exp(lgNxt - maxG);
      integrateInterval(cur, nxt, curF, nxtF);
      if (nxt >= logHi || lgNxt < CUTOFF) break;
      cur = nxt; curF = nxtF; step *= 2;
    }
    panels.sort((p, q) => p[0] - q[0]);
    const nodeU = [], nodeMass = [];
    const addNode = (u, g, w) => {
      const n = nodeU.length;
      if (n && Math.abs(nodeU[n - 1] - u) < 1e-15) { nodeMass[n - 1] += w * g; return; }
      nodeU.push(u); nodeMass.push(w * g);
    };
    for (const [a, m, b, fa, fm, fb] of panels) {
      const h = b - a;
      addNode(a, fa, h / 6); addNode(m, fm, 4 * h / 6); addNode(b, fb, h / 6);
    }
    let weightSum = 0;
    for (let i = 0; i < nodeMass.length; i++) weightSum += nodeMass[i];
    return { panels, nodeU, nodeMass, weightSum, maxG };
  }

  // Invert the Simpson CDF. The panel that holds the quantile is refined with
  // eight sub-panels, then the polynomial fit is solved inside one sub-panel pair.
  function posteriorGridQuantile(q, grid, logPost, maxG) {
    const { panels, weightSum } = grid;
    const targetAll = q * weightSum;
    let cum = 0;
    for (const [a, m, b, fa, fm, fb] of panels) {
      const h = b - a;
      const panelMass = (fa + 4 * fm + fb) * h / 6;
      if (!(panelMass > 0)) continue;
      if (cum + panelMass >= targetAll) {
        const target = targetAll - cum;
        const sub = [fa, 0, 0, 0, fm, 0, 0, 0, fb];
        for (const k of [1, 2, 3, 5, 6, 7]) {
          const u = a + h * k / 8;
          const g = logPost(Math.exp(u)) + u - maxG;
          sub[k] = g < -745 ? 0 : Math.exp(g);
        }
        const pairWidth = h / 4;
        const scale = pairWidth / 2;
        let acc = 0;
        for (let s = 0; s < 4; s++) {
          const k0 = 2 * s, k1 = k0 + 1, k2 = k0 + 2;
          const pairMass = (sub[k0] + 4 * sub[k1] + sub[k2]) * pairWidth / 6;
          if (!(pairMass > 0)) continue;
          if (acc + pairMass >= target) {
            const local = target - acc;
            const A = 0.5 * (sub[k2] - 2 * sub[k1] + sub[k0]);
            const B = sub[k1] - sub[k0] - A;
            let lo = 0, hi = 2;
            for (let it = 0; it < 36; it++) {
              const mid = 0.5 * (lo + hi);
              const area = scale * mid * (sub[k0] + mid * (0.5 * B + mid * (A / 3)));
              if (area < local) lo = mid; else hi = mid;
            }
            const t = 0.5 * (lo + hi);
            return Math.exp(a + h * k0 / 8 + scale * t);
          }
          acc += pairMass;
        }
        return Math.exp(b);
      }
      cum += panelMass;
    }
    return Math.exp(grid.nodeU[grid.nodeU.length - 1]);
  }

  function runPropPosterior({
    line, bayesMean, sd, dist = "NORMAL", recentVals = [], sport = "", seedKey = "", market = "", rSpecific = null
  }) {
    if (dist === "POISSON_BINOMIAL") {
      const analytic = computePropOverUnderProb({ line, projection: bayesMean, sd, market, sport, distOverride: dist });
      return {
        postMean: bayesMean, ciLow: bayesMean - sd, ciHigh: bayesMean + sd,
        posteriorOverProb: analytic.overProb,
        method: "EXACT_DP_POISSON_BINOMIAL"
      };
    }
    if (dist === "NORMAL") {
      const normalPriorMean = Math.max(0.05, bayesMean);
      const normalPriorSd = Math.max(0.5, sd * 1.5);
      const normalObs = Array.isArray(recentVals) && recentVals.length ? recentVals.slice(-12) : [bayesMean];
      const normalObsSd = Math.max(0.35, sd);
      const normalObsMean = normalObs.reduce((a, b) => a + Number(b), 0) / Math.max(1, normalObs.length);
      const post = computeConjugatePropPosterior(normalPriorMean, normalPriorSd, normalObsMean, normalObsSd * normalObsSd, normalObs.length);
      const z90 = 1.6448536269514722;
      return {
        postMean: post.mean,
        ciLow: post.mean - z90 * post.sd,
        ciHigh: post.mean + z90 * post.sd,
        posteriorOverProb: clampProb(1 - normalCDF(line, post.mean, post.predictiveSd)),
        method: "conjugate"
      };
    }
    const model = buildPropPosteriorModel({ bayesMean, sd, dist, recentVals, rSpecific });
    const obsKey = model.obsNum.map(v => Number(v).toFixed(6)).join(",");
    const rTag = Number.isFinite(Number(rSpecific)) && Number(rSpecific) > 0 ? Number(rSpecific).toFixed(3) : "";
    const cacheKey = `${dist}|${sport}|${market}|${line}|${bayesMean}|${sd}|${rTag}|${seedKey}|${obsKey}`;
    if (posteriorResultCache.has(cacheKey)) return { ...posteriorResultCache.get(cacheKey) };

    const obsMax = model.obsNum.length ? Math.max(...model.obsNum) : bayesMean;
    const center = Math.max(0.05, model.priorMean);
    // Start well below the posterior scale so all-zero small-mean posteriors keep
    // their full mass near zero.
    const loBase = Math.max(1e-7, Math.min(0.02, center * 1e-4, model.priorSd * 1e-4, model.obsSd * 1e-4));
    const hiBase = Math.max(center, obsMax, bayesMean, 1) * 2.5 + model.priorSd * 5 + model.obsSd * 5 + 10;
    const logLo = Math.log(loBase), logHi = Math.log(hiBase);
    const peak = findPropPosteriorPeak(model.logPost, {
      priorMean: center, priorSd: model.priorSd, obsSd: model.obsSd, obsMean: model.obsMean, logLo, logHi
    });
    const grid = buildAdaptivePosteriorGrid(model.logPost, {
      uPeak: peak.uPeak, maxG: peak.maxG, bracketWidth: peak.bracketWidth, logLo, logHi
    });
    let result;
    if (!(grid.weightSum > 0) || !Number.isFinite(grid.weightSum)) {
      const analytic = computePropOverUnderProb({ line, projection: bayesMean, sd: model.obsSd, market: market || "", sport, distOverride: dist, rSpecific });
      result = {
        postMean: bayesMean, ciLow: bayesMean - model.obsSd, ciHigh: bayesMean + model.obsSd,
        posteriorOverProb: analytic.overProb,
        method: "GRID_QUADRATURE"
      };
    } else {
      const predictiveOverProb = buildPropPredictiveOverProb({ dist, line, obsSd: model.obsSd, rSpecific });
      let postMean = 0, overSum = 0;
      for (let i = 0; i < grid.nodeU.length; i++) {
        const mass = grid.nodeMass[i];
        if (!(mass > 0)) continue;
        const wi = mass / grid.weightSum;
        const th = Math.exp(grid.nodeU[i]);
        postMean += wi * th;
        const p = predictiveOverProb(th);
        if (Number.isFinite(p)) overSum += wi * clampProb(p);
      }
      result = {
        postMean: Number(postMean.toFixed(6)),
        ciLow: Number(posteriorGridQuantile(0.05, grid, model.logPost, peak.maxG).toFixed(6)),
        ciHigh: Number(posteriorGridQuantile(0.95, grid, model.logPost, peak.maxG).toFixed(6)),
        posteriorOverProb: clampProb(overSum),
        method: "GRID_QUADRATURE"
      };
    }
    posteriorResultCache.set(cacheKey, Object.freeze({ ...result }));
    return result;
  }

  function runPropMonteCarlo({ line, projection, sd, sport, dist, market = "", seedKey, trials = 500, rSpecific = null }) {
    const rTag = Number.isFinite(Number(rSpecific)) && Number(rSpecific) > 0 ? Number(rSpecific).toFixed(3) : "";
    const cacheKey = `${dist}|${sport}|${market}|${Number(line)}|${Number(projection)}|${Number(sd)}|${rTag}|${Number(trials)}|${seedKey}`;
    if (mcResultCache.has(cacheKey)) return { ...mcResultCache.get(cacheKey) };
    const rng = mulberry32(seededHash(seedKey + "|mc"));
    let overCount = 0, pushCount = 0, sumY = 0;
    const safeMean = Math.max(0.05, projection);
    const safeSd = Math.max(0.25, sd);
    const logSig2 = Math.log(1 + (safeSd * safeSd) / (safeMean * safeMean));
    const logMu = Math.log(safeMean) - 0.5 * logSig2;
    const logSig = Math.sqrt(logSig2);
    const pbTrials = dist === "POISSON_BINOMIAL"
      ? buildPoissonBinomialTrials(safeMean, line, sport, market)
      : null;
    const isDiscrete = dist === "POISSON" || dist === "NEGBIN" || dist === "POISSON_BINOMIAL";
    const isWholeLine = Math.abs(Number(line) - Math.round(Number(line))) < 1e-9;
    const roundedLine = Math.round(Number(line));
    let cachedZ = null;
    for (let i = 0; i < trials; i++) {
      let y;
      if (dist === "LOGNORMAL") {
        const z = (cachedZ !== null) ? -cachedZ : (cachedZ = sampleStandardNormal(rng));
        if (i % 2 === 1) cachedZ = null;
        y = Math.exp(logMu + z * logSig);
      } else if (dist === "POISSON") {
        y = samplePoisson(rng, safeMean);
      } else if (dist === "NEGBIN") {
        y = sampleNegBin(rng, safeMean, resolveNegBinVariance(safeMean, safeSd, rSpecific));
      } else if (dist === "POISSON_BINOMIAL") {
        let s = 0;
        for (const p of pbTrials) if (rng() < p) s++;
        y = s;
      } else {
        const z = (cachedZ !== null) ? -cachedZ : (cachedZ = sampleStandardNormal(rng));
        if (i % 2 === 1) cachedZ = null;
        y = safeMean + z * safeSd;
      }
      sumY += y;
      if (y > line) overCount++;
      else if (isDiscrete && isWholeLine && y === roundedLine) pushCount++;
    }
    const denom = Math.max(1, trials - pushCount);
    const result = { mcOverProb: clampProb(overCount / denom), mcMean: sumY / trials, mcPushProb: Number((pushCount / trials).toFixed(4)) };
    mcResultCache.set(cacheKey, Object.freeze({ ...result }));
    return result;
  }

  function estimateEmpiricalLegCorrelationV8(a, b, structuralPrior) {
    if (!_PC?.computeEmpiricalPropCorrelation || !ratingStore?.playerStats || !a?.player || !b?.player) return null;
    const pkA = canonicalPlayerKey(a.player), pkB = canonicalPlayerKey(b.player);
    const mkA = normalizePlayerStatKey(a.market || "", a.sport || "");
    const mkB = normalizePlayerStatKey(b.market || "", b.sport || "");
    const entA = ratingStore.playerStats.get(`${String(a.sport || "other").toLowerCase()}|${pkA}`) || ratingStore.playerStats.get(pkA);
    const entB = ratingStore.playerStats.get(`${String(b.sport || "other").toLowerCase()}|${pkB}`) || ratingStore.playerStats.get(pkB);
    const kvA = entA?.stats?.[mkA]?.keyedVals;
    const kvB = entB?.stats?.[mkB]?.keyedVals;
    if (!kvA || !kvB) return null;
    const pairedLogs = [];
    for (const key of Object.keys(kvA)) {
      if (!Object.prototype.hasOwnProperty.call(kvB, key)) continue;
      const va = Number(kvA[key]), vb = Number(kvB[key]);
      if (Number.isFinite(va) && Number.isFinite(vb)) pairedLogs.push({ x: va, y: vb });
    }
    return _PC.computeEmpiricalPropCorrelation(pairedLogs, "x", "y", structuralPrior, 12);
  }

  function simulateCorrelatedPropsCopula(legs = [], {trials = 2000, df = 6, seedKey = "copula"} = {}) {
    if (!Array.isArray(legs)) throw new TypeError("legs must be an array");
    trials = Math.floor(Number(trials));
    if (!Number.isFinite(trials) || trials < 100 || trials > 100000) throw new RangeError("trials must be 100..100000");
    const m = legs.length;
    if (m > 64) throw new RangeError("At most 64 copula legs supported");
    if (!m) return {jointWinProb:0, independentProb:0, copulaLiftPct:0, legWinProbs:[], minEigBefore:1, empiricalPairs:0, totalPairs:0, correlationSource:"HEURISTIC_NOT_FITTED", empiricalEstimator:"none"};
    const probs = legs.map(l => {
      if (!l || l.line === null || l.line === "" || !Number.isFinite(Number(l.line)) || l.projection === null || l.projection === "" || !Number.isFinite(Number(l.projection))) throw new TypeError("Each leg needs a real line and projection");
      const res = computePropOverUnderProb({line:Number(l.line), projection:Number(l.projection), sd:l.sd, market:l.market || "", sport:l.sport || "", distOverride:l.dist || "AUTO", rSpecific:l.rSpecific});
      // Joint win means every leg wins outright; pushes are not wins.
      return (String(l.side || "OVER").toUpperCase() === "UNDER" ? res.underProb : res.overProb) * (1 - res.pushProb);
    });
    const R = new Float64Array(m*m);
    let empiricalPairs = 0, totalPairs = 0;
    const empiricalCorrelations = [];
    for (let i=0;i<m;i++) {
      R[i*m+i]=1;
      for(let j=i+1;j<m;j++) {
        const a=legs[i], b=legs[j];
        const sameGame = a.gameId && a.gameId === b.gameId;
        const samePlayer = canonicalPlayerKey(a.player) && canonicalPlayerKey(a.player) === canonicalPlayerKey(b.player);
        let rho = sameGame ? (samePlayer ? 0.55 : (a.team && a.team === b.team ? 0.18 : 0.08)) : 0;
        if(sameGame && samePlayer && normalizePlayerStatKey(a.market,a.sport) === normalizePlayerStatKey(b.market,b.sport)) {
          rho=0.9999;
        } else if (sameGame) {
          let emp = estimateEmpiricalLegCorrelationV8(a, b, rho);
          if (!emp && _PC?.estimateEmpiricalLegCorrelation) {
            emp = _PC.estimateEmpiricalLegCorrelation(a, b, {
              ratingStore, canonicalPlayerKey, normalizePlayerStatKey, structuralPrior: rho
            });
          }
          if (emp) {
            rho = emp.rho;
            if (emp.empirical) {
              empiricalPairs++;
              if (empiricalCorrelations.length < 64) {
                empiricalCorrelations.push({
                  i, j, rho: Number(emp.rho.toFixed(4)), empiricalRho: emp.empiricalRho === null || emp.empiricalRho === undefined ? null : Number(emp.empiricalRho.toFixed(4)),
                  sampleSize: emp.sampleSize ?? emp.nShared ?? 0, shrinkageWeight: emp.shrinkageWeight ?? null,
                  standardError: emp.standardError ?? null, source: emp.source || "empirical_shrinkage"
                });
              }
            }
          }
        }
        totalPairs++;
        const opp = String(a.side || "OVER").toUpperCase() !== String(b.side || "OVER").toUpperCase();
        if(opp) rho=-rho;
        R[i*m+j]=R[j*m+i]=rho;
      }
    }
    const psd=projectCorrelationToPSD(R,m,1e-6), L=choleskyDecompose(psd.matrix,m);
    const nu = (df !== null && df !== undefined && Number.isFinite(Number(df)) && Number(df) >= 2) ? Number(df) : null;
    const copulaFamily = nu !== null ? "STUDENT_T" : "GAUSSIAN";
    const rng=mulberry32(seededHash(seedKey)), hits=new Int32Array(m);
    const thresholds=probs.map(p => nu !== null ? studentTQuantile(p, nu) : probit(p));
    let joint=0;
    for(let t=0;t<trials;t++) {
      const z=Array.from({length:m},()=>sampleStandardNormal(rng));
      const scale = nu !== null ? Math.sqrt(nu / Math.max(1e-9, sampleGamma(rng, 0.5 * nu, 2))) : 1;
      let all=true;
      for(let i=0;i<m;i++) {
        let v=0; for(let j=0;j<=i;j++) v+=L[i*m+j]*z[j];
        const win=(v * scale)<thresholds[i]; if(win) hits[i]++; else all=false;
      }
      if(all) joint++;
    }
    const independentProb=probs.reduce((a,b)=>a*b,1), jointWinProb=joint/trials;
    return {jointWinProb, independentProb, copulaLiftPct:independentProb ? 100*(jointWinProb-independentProb)/independentProb : 0,
      legWinProbs:Array.from(hits,h=>h/trials), targetLegWinProbs:probs, minEigBefore:psd.minEigBefore, projected:psd.projected,
      copulaFamily, df: nu, requestedDf:df, correlationSource: empiricalPairs > 0 ? "EMPIRICAL_SHRINKAGE" : "HEURISTIC_NOT_FITTED", empiricalPairs, totalPairs,
      empiricalEstimator: empiricalPairs > 0 ? "ledoit_wolf_shrinkage" : "heuristic", empiricalCorrelations,
      settlement:"ALL_LEGS_OUTRIGHT_WIN", standardError:Math.sqrt(jointWinProb*(1-jointWinProb)/trials)};
  }

    function applyTeammateUsageRedistribution({ projection, player = "", team = "", sport = "", market = "" } = {}) {
      const baseProj = Number(projection);
      if (!Number.isFinite(baseProj) || baseProj <= 0 || !ratingStore.injuries || !ratingStore.injuries.size) {
        return { adjustedProjection: baseProj, usageBoostPct: 0, scratchedTeammates: 0 };
      }
      const teamKeyOf = (t) => typeof canonicalTeamKey === "function"
        ? canonicalTeamKey(t || "")
        : String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const pkSelf = canonicalPlayerKey(player);
      const tk = teamKeyOf(team);
      if (!tk) return { adjustedProjection: baseProj, usageBoostPct: 0, scratchedTeammates: 0 };
      let missingShare = 0, scratchedTeammates = 0;
      for (const [pk, inj] of ratingStore.injuries.entries()) {
        if (pk === pkSelf || (inj?.player && canonicalPlayerKey(inj.player) === pkSelf)) continue;
        const injTeam = inj?.team || "";
        if (!teamNamesMatch(injTeam, team) && teamKeyOf(injTeam) !== tk) continue;
        const w = normalizeInjuryStatus(inj?.statusCode || inj?.status || "").weight;
        if (w <= 0) continue;
        scratchedTeammates++;
        missingShare += 0.045 * w;
      }
      const usageBoostPct = clamp(missingShare * 0.65, 0, 0.18);
      const isEfficiencyStat = /pct|percent|%|average|avg\b|era|whip/i.test(String(market || ""));
      const adjustedProjection = isEfficiencyStat ? baseProj : Number((baseProj * (1 + usageBoostPct)).toFixed(3));
      return {
        adjustedProjection,
        usageBoostPct: Number((usageBoostPct * 100).toFixed(2)),
        scratchedTeammates
      };
    }

    function clearCaches() { cdfMemoCache.clear(); posteriorResultCache.clear(); mcResultCache.clear(); }
    return Object.freeze({
      selectPropDistribution,
      applyTeammateUsageRedistribution,
      computePropOverUnderProb,
      evalExactDiscretePropLine,
      bayesianPropShrinkage,
      computePropDownsideAdjustment,
      computeConjugatePropPosterior,
      runPropPosterior,
      runPropMonteCarlo,
      simulateCorrelatedPropsCopula,
      clearCaches
    });
  }

  return Object.freeze({ createPropDistributions, evalExactDiscretePropLine });
});
