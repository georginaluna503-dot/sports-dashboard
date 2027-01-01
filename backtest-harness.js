// @ts-check
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./quant-engine.js"), require("./stats-utils.js"), require("./backtest-report.js"));
  } else {
    root.BacktestHarness = factory(root.QuantEngine, root.StatsUtils, root.BacktestReport);
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function (QE, SU, BR) {
  "use strict";
  // observed-market-integrity-v1
  const MI = typeof module === "object" && module.exports
    ? require("./market-integrity.js")
    : (typeof globalThis !== "undefined" && globalThis.MarketIntegrity) || null;
  const _MATH = (typeof globalThis !== "undefined" && globalThis.EngineMath)
    || (typeof require === "function" ? require("./engine-math.js") : null);
  const AA = typeof module === "object" && module.exports
    ? (() => { try { return require("./archive-analytics.js"); } catch (_) { return null; } })()
    : (typeof globalThis !== "undefined" && (globalThis.ArchiveAnalytics || (globalThis.window && globalThis.window.ArchiveAnalytics))) || null;

  function toDecimal(american) {
    const a = Number(american);
    if (!Number.isFinite(a) || a === 0) return NaN;
    return a > 0 ? 1 + a / 100 : 1 + 100 / Math.abs(a);
  }
  function toImpliedProb(american) {
    const a = Number(american);
    if (!Number.isFinite(a) || a === 0) return 0.5;
    return a > 0 ? 100 / (a + 100) : Math.abs(a) / (Math.abs(a) + 100);
  }
  // De-vig a two-way moneyline and return the home fair probability.
  // Supported methods: standard (multiplicative), shin, power (solved k).
  function devigHomeProb(homeOdds, awayOdds, method = "standard", ctx = {}) {
    const std = QE && typeof QE.noVigTwoWay === "function" ? QE.noVigTwoWay(awayOdds, homeOdds) : null;
    const fallback = Array.isArray(std) && Number.isFinite(std[1]) ? std[1] : toImpliedProb(homeOdds) / Math.max(1e-6, toImpliedProb(homeOdds) + toImpliedProb(awayOdds));
    const m = String(method || "standard").toLowerCase();
    try {
      if (m === "shin" && QE && typeof QE.shinNoVig === "function") {
        const out = QE.shinNoVig([awayOdds, homeOdds]);
        if (Array.isArray(out) && Number.isFinite(out[1]) && out[1] > 0 && out[1] < 1) return out[1];
      }
      if (m === "power" && AA && typeof AA.powerNoVig === "function") {
        const k = Number(ctx.powerK) > 0 ? Number(ctx.powerK) : 1.75;
        const out = AA.powerNoVig([awayOdds, homeOdds], k);
        if (Array.isArray(out) && Number.isFinite(out[1]) && out[1] > 0 && out[1] < 1) return out[1];
      }
    } catch (_) {}
    return fallback;
  }

  const clamp = SU.clamp;

  // Scoring helpers delegate to stats-utils.js so backtest-report.js,
  // backtest-harness.js and espn-historical-odds.js share one definition.
  function brierScore(preds, outcomes) {
    if (!Array.isArray(preds) || !preds.length) return null;
    let sum = 0;
    for (let i = 0; i < preds.length; i++) sum += SU.brier(outcomes[i], preds[i]);
    return sum / preds.length;
  }
  function logLoss(preds, outcomes) {
    if (!Array.isArray(preds) || !preds.length) return null;
    let sum = 0;
    for (let i = 0; i < preds.length; i++) sum += SU.logLoss(outcomes[i], preds[i]);
    return sum / preds.length;
  }
  function expectedCalibrationError(preds, outcomes, numBins = 5) {
    if (!Array.isArray(preds) || !preds.length) return null;
    return SU.ece(preds, outcomes, numBins);
  }

  const normalCdf = SU.normalCdfPrecise;
  function normalInv(p) {
    if (!(p > 0 && p < 1)) return NaN;
    const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
    const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
    const plow = 0.02425, phigh = 1 - plow;
    let q, r;
    if (p < plow) {
      q = Math.sqrt(-2 * Math.log(p));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (p <= phigh) {
      q = p - 0.5; r = q * q;
      return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    }
    q = Math.sqrt(-2 * Math.log(1 - p));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }

  // Deflated Sharpe Ratio (Bailey & Lopez de Prado). Inputs are per-bet returns;
  // no daily annualization is implied because bet frequency is not 1/day.
  function calculateDeflatedSharpe(returns, numTrials = 10) {
    const arr = (Array.isArray(returns) ? returns : []).filter(Number.isFinite);
    const n = arr.length;
    const empty = {
      sharpe: null, psr: null, dsr: null, skewness: 0, kurtosis: 3,
      adjustedBenchmarkSr: null, observations: n, trials: 0, sharpeBasis: "per-bet"
    };
    if (n < 5) return empty;
    const mean = arr.reduce((a, b) => a + b, 0) / n;
    let varSum = 0, m3 = 0, m4 = 0;
    for (const x of arr) {
      const d = x - mean;
      varSum += d * d;
      m3 += d * d * d;
      m4 += d * d * d * d;
    }
    const variance = varSum / (n - 1);
    if (!(variance > 1e-18)) return empty;
    const sd = Math.sqrt(variance);
    const sr = mean / sd;
    const skew = (m3 / n) / Math.pow(sd, 3);
    const kurt = (m4 / n) / Math.pow(sd, 4);
    const trialRaw = Number(numTrials);
    const trials = Number.isFinite(trialRaw) && trialRaw >= 1 ? Math.floor(trialRaw) : 1;
    const srVariance = (1 - skew * sr + ((kurt - 1) / 4) * sr * sr) / (n - 1);
    if (!Number.isFinite(srVariance) || srVariance <= 1e-18) {
      return {
        ...empty,
        sharpe: Number(sr.toFixed(3)),
        skewness: Number(skew.toFixed(3)),
        kurtosis: Number(kurt.toFixed(3)),
        trials
      };
    }
    const srSd = Math.sqrt(srVariance);
    const emc = 0.5772156649; // Euler-Mascheroni constant
    let expectedMaxSr = 0;
    if (trials > 1) {
      const useQe = QE && typeof QE.acklamNormalQuantile === "function";
      const inv = useQe ? (x) => Number(QE.acklamNormalQuantile(x)) : normalInv;
      const z1 = inv(1 - 1 / trials);
      const z2 = inv(1 - 1 / (trials * Math.E));
      if (Number.isFinite(z1) && Number.isFinite(z2)) {
        expectedMaxSr = srSd * ((1 - emc) * z1 + emc * z2);
      }
    }
    return {
      sharpe: Number(sr.toFixed(3)),
      psr: Number(normalCdf(sr / srSd).toFixed(4)),
      dsr: Number(normalCdf((sr - expectedMaxSr) / srSd).toFixed(4)),
      skewness: Number(skew.toFixed(3)),
      kurtosis: Number(kurt.toFixed(3)),
      adjustedBenchmarkSr: Number(expectedMaxSr.toFixed(3)),
      observations: n,
      trials,
      sharpeBasis: "per-bet"
    };
  }

  function normalizeFdrAlpha(alpha) {
    const alphaRaw = Number(alpha);
    return Number.isFinite(alphaRaw) && alphaRaw >= 0 && alphaRaw <= 1 ? alphaRaw : 0.05;
  }

  // Benjamini-Hochberg step-up FDR control. Returns results in input order.
  function controlFalseDiscoveryRate(pValues, alpha = 0.05) {
    if (!Array.isArray(pValues) || pValues.length === 0) return [];
    const a = normalizeFdrAlpha(alpha);
    const n = pValues.length;
    const indexed = pValues.map((p, idx) => {
      const missing = p === null || p === undefined || p === "";
      const num = missing ? NaN : Number(p);
      const safe = Number.isFinite(num) ? Math.min(1, Math.max(0, num)) : 1;
      return { p: safe, idx };
    }).sort((left, right) => left.p - right.p || left.idx - right.idx);
    let maxRank = -1;
    if (a > 0) {
      for (let i = 0; i < n; i++) {
        if (indexed[i].p <= ((i + 1) / n) * a) maxRank = i;
      }
    }
    const qValues = new Array(n);
    let runningQ = 1;
    for (let i = n - 1; i >= 0; i--) {
      const raw = (indexed[i].p * n) / (i + 1);
      runningQ = Math.min(runningQ, raw);
      qValues[i] = Math.min(1, Math.max(0, runningQ));
    }
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      out[indexed[i].idx] = {
        pValue: indexed[i].p,
        qValue: qValues[i],
        rank: i + 1,
        criticalThreshold: ((i + 1) / n) * a,
        isSignificant: i <= maxRank
      };
    }
    return out;
  }

  function evaluateBacktestFdr(roiPValue, clvPValue, alpha = 0.05) {
    const resolvedAlpha = normalizeFdrAlpha(alpha);
    const results = controlFalseDiscoveryRate([roiPValue, clvPValue], resolvedAlpha);
    const roi = results[0] || null;
    const clv = results[1] || null;
    return {
      method: "benjamini-hochberg",
      alpha: resolvedAlpha,
      tests: 2,
      roi,
      clv,
      roiSignificant: Boolean(roi && roi.isSignificant),
      clvSignificant: Boolean(clv && clv.isSignificant)
    };
  }

  // Wider Benjamini-Hochberg family: overall tests plus per-league hypotheses.
  function evaluateHypothesisFdr(tests, alpha = 0.05) {
    const rows = (Array.isArray(tests) ? tests : []).filter(t => t && typeof t === "object");
    const resolvedAlpha = normalizeFdrAlpha(alpha);
    const results = controlFalseDiscoveryRate(rows.map(t => t.pValue), resolvedAlpha);
    const hypotheses = rows.map((t, i) => {
      const r = results[i] || null;
      return {
        id: String(t.id === undefined || t.id === null ? `hypothesis-${i + 1}` : t.id),
        label: String(t.label === undefined || t.label === null ? (t.id ?? `Hypothesis ${i + 1}`) : t.label),
        family: String(t.family === undefined || t.family === null ? "overall" : t.family),
        pValue: r ? r.pValue : 1,
        qValue: r ? r.qValue : 1,
        rank: r ? r.rank : null,
        criticalThreshold: r ? r.criticalThreshold : 0,
        isSignificant: Boolean(r && r.isSignificant)
      };
    });
    const byId = {};
    for (const h of hypotheses) byId[h.id] = h;
    return {
      method: "benjamini-hochberg",
      alpha: resolvedAlpha,
      tests: hypotheses.length,
      hypotheses,
      byId,
      significantCount: hypotheses.filter(h => h.isSignificant).length,
      families: Array.from(new Set(hypotheses.map(h => h.family)))
    };
  }

  // Ledoit-Wolf analytical shrinkage toward a scaled identity target.
  // formula: Sigma* = (1 - delta) S + delta * (trace(S)/p) I
  function computeLedoitWolfShrinkage(sampleCov, sampleData) {
    const p = Array.isArray(sampleCov) ? sampleCov.length : 0;
    if (!p || !Array.isArray(sampleCov) ||
        !sampleCov.every(row => Array.isArray(row) && row.length === p)) {
      return { regularizedMatrix: [], optimalDelta: 0 };
    }
    const S = sampleCov.map(row => row.map(v => (Number.isFinite(Number(v)) ? Number(v) : 0)));
    for (let i = 0; i < p; i++) {
      for (let j = i + 1; j < p; j++) {
        const avg = (S[i][j] + S[j][i]) / 2;
        S[i][j] = avg;
        S[j][i] = avg;
      }
    }
    let trace = 0;
    for (let i = 0; i < p; i++) trace += Math.max(0, S[i][i]);
    const mu = trace / p;
    let gamma = 0;
    for (let i = 0; i < p; i++) {
      for (let j = 0; j < p; j++) {
        const target = i === j ? mu : 0;
        const d = S[i][j] - target;
        gamma += d * d;
      }
    }
    const rows = (Array.isArray(sampleData) ? sampleData : [])
      .filter(row => Array.isArray(row) && row.length >= p)
      .map(row => row.slice(0, p).map(v => (Number.isFinite(Number(v)) ? Number(v) : 0)));
    const n = rows.length;
    let delta = 0;
    if (n < 2) {
      delta = n === 1 ? 1 : 0;
    } else if (gamma > 1e-18) {
      const means = new Array(p).fill(0);
      for (const row of rows) for (let j = 0; j < p; j++) means[j] += row[j] / n;
      let piHat = 0;
      for (const row of rows) {
        for (let i = 0; i < p; i++) {
          const xi = row[i] - means[i];
          for (let j = 0; j < p; j++) {
            const xj = row[j] - means[j];
            const dev = xi * xj - S[i][j];
            piHat += dev * dev;
          }
        }
      }
      piHat /= n;
      const phi = piHat / n;
      delta = Math.max(0, Math.min(1, phi / gamma));
    }
    /** @type {number[][]} */
    const regularized = [];
    for (let i = 0; i < p; i++) {
      regularized[i] = [];
      for (let j = 0; j < p; j++) {
        const target = i === j ? mu : 0;
        regularized[i][j] = ((1 - delta) * S[i][j]) + (delta * target);
      }
    }
    for (let i = 0; i < p; i++) {
      for (let j = i + 1; j < p; j++) {
        const avg = (regularized[i][j] + regularized[j][i]) / 2;
        regularized[i][j] = avg;
        regularized[j][i] = avg;
      }
    }
    return { regularizedMatrix: regularized, optimalDelta: delta };
  }

  function meanInference(values) {
    const arr = (Array.isArray(values) ? values : []).filter(Number.isFinite);
    const n = arr.length;
    if (n < 3) return { stdErr: null, tStat: null, pValue: null, ci95: [null, null] };
    const mean = arr.reduce((a, v) => a + v, 0) / n;
    let ss = 0;
    for (const v of arr) ss += (v - mean) * (v - mean);
    const sd = Math.sqrt(ss / (n - 1));
    const stdErr = sd / Math.sqrt(n);
    if (!(stdErr > 1e-12)) return { stdErr: 0, tStat: null, pValue: null, ci95: [Number(mean.toFixed(4)), Number(mean.toFixed(4))] };
    const tStat = mean / stdErr;
    const pTwo = Math.max(0, Math.min(1, 2 * (1 - SU.normalCdfPrecise(Math.abs(tStat)))));
    return {
      stdErr: Number(stdErr.toFixed(4)),
      tStat: Number(tStat.toFixed(2)),
      pValue: Number(pTwo.toFixed(4)),
      ci95: [Number((mean - 1.96 * stdErr).toFixed(4)), Number((mean + 1.96 * stdErr).toFixed(4))]
    };
  }

  const mulberry32 = _MATH.mulberry32;
  function blockBootstrapCi(values, statFn, opts = {}) {
    const arr = (Array.isArray(values) ? values : []).filter(Number.isFinite);
    const n = arr.length;
    const repsRaw = Number(opts.reps);
    const reps = Number.isFinite(repsRaw) && repsRaw >= 20 ? Math.min(5000, Math.floor(repsRaw)) : 400;
    const blockRaw = Number(opts.blockSize);
    const blockSize = Number.isFinite(blockRaw) && blockRaw >= 1 ? Math.min(n || 1, Math.floor(blockRaw)) : Math.max(1, Math.round(Math.sqrt(Math.max(1, n))));
    const seed = (Number(opts.seed) || 20261217) >>> 0;
    const empty = { ci95: [null, null], reps, blockSize, seed, validReps: 0 };
    if (n < 3 || typeof statFn !== "function") return empty;
    const rand = mulberry32(seed);
    const stats = [];
    for (let r = 0; r < reps; r++) {
      const sample = new Array(n);
      let pos = 0;
      while (pos < n) {
        const start = Math.floor(rand() * n);
        const len = Math.min(blockSize, n - pos);
        for (let j = 0; j < len; j++) sample[pos++] = arr[(start + j) % n];
      }
      const val = statFn(sample);
      if (Number.isFinite(val)) stats.push(val);
    }
    if (stats.length < Math.max(10, Math.floor(reps * 0.5))) return { ...empty, validReps: stats.length };
    stats.sort((a, b) => a - b);
    const q = (p) => {
      const x = (stats.length - 1) * p;
      const lo = Math.floor(x), hi = Math.ceil(x);
      return stats[lo] + (stats[hi] - stats[lo]) * (x - lo);
    };
    return {
      ci95: [Number(q(0.025).toFixed(4)), Number(q(0.975).toFixed(4))],
      reps, blockSize, seed, validReps: stats.length
    };
  }
  function bootstrapMeanStat(sample) {
    return sample.reduce((a, b) => a + b, 0) / Math.max(1, sample.length);
  }
  function bootstrapSharpeStat(sample) {
    const n = sample.length;
    if (n < 2) return null;
    const mean = sample.reduce((a, b) => a + b, 0) / n;
    let ss = 0;
    for (const v of sample) ss += (v - mean) * (v - mean);
    const sd = Math.sqrt(ss / (n - 1));
    return sd > 1e-12 ? mean / sd : null;
  }

  function snapshotHost() {
    return QE && typeof QE.getHostConfig === "function" ? QE.getHostConfig() : null;
  }
  function snapshotEngine() {
    return QE && typeof QE.snapshotEngineState === "function" ? QE.snapshotEngineState() : null;
  }
  function restoreHost(priorHost, priorEngine) {
    if (!QE) return;
    try {
      if (priorHost && typeof QE.configure === "function") QE.configure(priorHost);
      if (priorEngine && typeof QE.restoreEngineState === "function") { QE.restoreEngineState(priorEngine); return; }
      if (typeof QE.resetEngine === "function") QE.resetEngine();
      const live = priorHost && typeof priorHost.getState === "function" ? priorHost.getState() : null;
      if (live && typeof QE.prepareEngine === "function" && Array.isArray(live.scores) && live.scores.length) {
        try {
          QE.prepareEngine({ scores: live.scores, props: live.props || [], standings: live.standings || [], reset: true, recalibrate: false });
        } catch (_) {}
      }
    } catch (_) {}
  }

  /**
   * Walk-forward matchup & closing-line backtest.
   * Each entry in `historicalGames` has:
   *   { id, sport, league, homeTeam, awayTeam, homeScore, awayScore,
   *     openHomeOdds, openAwayOdds, closeHomeOdds, closeAwayOdds, dateMs }
   */
  function runMatchupBacktestInternal(historicalGames, opts = {}) {
    const evThreshold = Number.isFinite(opts.evThreshold) ? opts.evThreshold : 0.015;
    const sorted = [...(historicalGames || [])].sort((a, b) => Number(a.dateMs ?? a.startTimestamp ?? 0) - Number(b.dateMs ?? b.startTimestamp ?? 0));
    if (!sorted.length) {
      return {
        count: 0, brier: null, logLoss: null, marketBrier: null, marketLogLoss: null, ece: null, marketEce: null, bets: 0, roi: 0, avgClv: 0, bssPct: null,
        dsrMetrics: null, executionModel: null,
        roiStdErr: null, roiTStat: null, roiPValue: null, roiCi95: [null, null],
        clvStdErr: null, clvTStat: null, clvPValue: null, clvCi95: [null, null],
        roiBootstrapCi95: [null, null], clvBootstrapCi95: [null, null], sharpeBootstrapCi95: [null, null], bootstrapMeta: null,
        roiFdrSignificant: false, clvFdrSignificant: false, roiFdrQValue: null, clvFdrQValue: null,
        fdrControl: evaluateBacktestFdr(null, null, opts.fdrAlpha),
        evaluationScope: "walk-forward-chronological",
        clvSource: opts.clvSource || "ESPN closing odds proxy (not sharp-book CLV)",
        sharpClvAvailable: Boolean(opts.sharpClvAvailable),
        marketBaseline: { brier: null, logLoss: null, ece: null, games: 0, note: "De-vigged ESPN closing odds; no in-sample fit" },
        sampleGate: { minGames: 200, minBets: 100, games: 0, bets: 0, powerGate: null, passed: false },
        separateBacktests: null, leagueWeightFit: null, leagueReliability: { leagues: [] },
        evaluatedGames: [],
        warnings: ["No completed games with valid open and close odds."]
      };
    }

    const state = {
      scores: [],
      props: [],
      standings: [], // DEVELOPER: current standings are future information
      selectedBook: "pinnacle",
      bankroll: 1000,
      kellyMult: 0.25,
      settings: { bbWeight: 0.15, kellyMult: 0.25, minEdge: 2 },
      pregameSnapshots: {}
    };
    const modelWeight = SU ? SU.clamp(SU.finite(opts.modelWeight) ?? 0.15, 0, 1) : 0.15;
    const devigMethod = String(opts.devigMethod || "standard").toLowerCase();
    const priorRatings = Array.isArray(opts.priorRatings) ? opts.priorRatings : [];
    const lgbModelCache = {};
    const lgbRetrainEvery = Math.max(1, Math.floor(Number(opts.lgbRetrainEvery) || 25));
    const warmupDays = Math.max(0, Number.isFinite(Number(opts.warmupDays)) ? Number(opts.warmupDays) : 0);
    const evalStartMs = Number.isFinite(Number(opts.evalStartMs)) && Number(opts.evalStartMs) > 0 ? Number(opts.evalStartMs) : null;
    const evalEndMs = Number.isFinite(Number(opts.evalEndMs)) && Number(opts.evalEndMs) > 0 ? Number(opts.evalEndMs) : null;
    const powerPairs = [];
    let warmupFirstMs = null, warmupCutoffMs = null, warmupGames = 0;

    // Real de-vig A/B: evaluate standard/shin/power on the same walk-forward
    // model-only probability, with the power exponent fit on the earlier 70%
    // of eligible games only. Nothing is tuned on the holdout slice.
    const devigABEnabled = opts.devigAB === true;
    const abEligible = devigABEnabled ? sorted.filter(g => {
      const ts = Number(g.dateMs ?? g.startTimestamp);
      return Number.isFinite(ts) && Number.isFinite(Number(g.homeScore)) && Number.isFinite(Number(g.awayScore)) &&
        Number(g.homeScore) !== Number(g.awayScore) && !["soccer", "golf", "racing"].includes(g.sport) &&
        Number.isFinite(toDecimal(g.openHomeOdds)) && Number.isFinite(toDecimal(g.openAwayOdds));
    }) : [];
    const abSplitIdx = abEligible.length ? Math.max(1, Math.floor(abEligible.length * 0.7)) : 0;
    const abHoldoutStartMs = abSplitIdx > 0 && abSplitIdx < abEligible.length
      ? Number(abEligible[abSplitIdx].dateMs ?? abEligible[abSplitIdx].startTimestamp) : null;
    const abTrainPairs = [];
    if (devigABEnabled) {
      for (const g of abEligible.slice(0, abSplitIdx)) {
        const ih = toImpliedProb(g.openHomeOdds), ia = toImpliedProb(g.openAwayOdds);
        if (Number.isFinite(ih) && ih > 0 && ih < 1 && Number.isFinite(ia) && ia > 0 && ia < 1) abTrainPairs.push([ih, ia]);
      }
    }
    const abPowerK = AA && typeof AA.solveGroupPowerK === "function" && abTrainPairs.length >= 20 ? AA.solveGroupPowerK(abTrainPairs) : 1.75;
    const abMethods = ["standard", "shin", "power"];
    const abAcc = {};
    for (const method of abMethods) {
      abAcc[method] = { modelBrier: [], modelLogLoss: [], marketBrier: [], marketLogLoss: [], openBrier: [], closeBrier: [], closeLogLoss: [], moves: [] };
    }
    const abModelOnly = { brier: [], logLoss: [] };

    if (QE && typeof QE.configure === "function") {
      QE.configure({ getState: () => state });
    }
    if (QE && typeof QE.resetEngine === "function") QE.resetEngine();

    const slipRaw = opts.slippageHaircutPct;
    const slipHaircut = slipRaw !== null && slipRaw !== undefined && slipRaw !== "" && Number.isFinite(Number(slipRaw))
      ? clamp(Number(slipRaw), 0, 1) : 0.005;
    const numTestedRaw = Number(opts.numTestedHypotheses);
    const numTestedHypotheses = Number.isFinite(numTestedRaw) && numTestedRaw >= 1 ? Math.floor(numTestedRaw) : 12;
    const modelPreds = [];
    const marketPreds = [];
    const outcomes = [];
    const pairedModelPreds = [];
    const pairedOutcomes = [];
    const separateRows = [];
    const evaluatedGames = [];
    let skippedClose = 0;
    let bets = 0;
    let clvBets = 0;
    let totalStaked = 0;
    let totalProfit = 0;
    let clvSum = 0;
    const betReturns = [], clvDeltas = [], mcBets = [];

    for (let i = 0; i < sorted.length; i++) {
      const g = sorted[i];
      const gDateMs = Number(g.dateMs ?? g.startTimestamp);
      if (!Number.isFinite(gDateMs) || !Number.isFinite(Number(g.homeScore)) || !Number.isFinite(Number(g.awayScore)) || Number(g.homeScore) === Number(g.awayScore) || ["soccer", "golf", "racing"].includes(g.sport) || !Number.isFinite(toDecimal(g.openHomeOdds)) || !Number.isFinite(toDecimal(g.openAwayOdds))) continue;
      if (warmupFirstMs === null) { warmupFirstMs = gDateMs; warmupCutoffMs = warmupFirstMs + warmupDays * 86400000; }
      const inScoringWindow = (!warmupCutoffMs || gDateMs >= warmupCutoffMs) && (evalStartMs === null || gDateMs >= evalStartMs) && (evalEndMs === null || gDateMs <= evalEndMs);
      if (devigMethod === "power") {
        const ih = toImpliedProb(g.openHomeOdds), ia = toImpliedProb(g.openAwayOdds);
        if (Number.isFinite(ih) && Number.isFinite(ia)) powerPairs.push([ih, ia]);
      }
      if (!inScoringWindow) { warmupGames++; continue; }
      const homeWon = Number(g.homeScore) > Number(g.awayScore) ? 1 : 0;

      // Build prior history strictly from concluded games BEFORE gDateMs (walk-forward)
      const priorGames = sorted.slice(0, i).filter(pg => {
        const pgAvail = Number(pg.availableAt ?? pg.endTimestamp ?? (Number(pg.dateMs ?? pg.startTimestamp ?? 0) + 86400000));
        return Number.isFinite(pgAvail) && pgAvail < gDateMs;
      }).map(pg => ({
        ...pg,
        sport: pg.sport || "basketball",
        league: pg.league || "nba",
        home: pg.homeTeam,
        away: pg.awayTeam,
        startTimestamp: pg.dateMs || 0,
        completed: true,
        status: "STATUS_FINAL",
        isFinal: true
      }));
      state.scores = priorGames;

      const devigCtx = { powerK: devigMethod === "power" && AA && typeof AA.solveGroupPowerK === "function" && powerPairs.length >= 20 ? AA.solveGroupPowerK(powerPairs) : 1.75 };
      const openConsensusProb = Number.isFinite(Number(g.openMarketProb)) && Number(g.openMarketProb) > 0 && Number(g.openMarketProb) < 1 ? clamp(Number(g.openMarketProb), 0.001, 0.999) : null;
      const baseProbHome = openConsensusProb !== null
        ? openConsensusProb
        : clamp(devigHomeProb(g.openHomeOdds, g.openAwayOdds, devigMethod, devigCtx), 0.001, 0.999);

      if (QE && typeof QE.prepareEngine === "function") {
        QE.prepareEngine({ scores: priorGames, props: [], recalibrate: true, reset: true, asOfTimestamp: gDateMs, priorRatings, modelCache: lgbModelCache, lgbRetrainEvery });
      } else if (QE && typeof QE.buildTeamAndPropFeatureStore === "function") {
        QE.buildTeamAndPropFeatureStore(priorGames, [], state.standings, { asOfTimestamp: gDateMs });
      }

      const sim = QE.runEnsembleSimulationForMatchup({
        awayName: g.awayTeam,
        homeName: g.homeTeam,
        sportCat: g.sport || "basketball",
        leagueCode: g.league || "nba",
        baseProbHome,
        spreadNum: g.spreadNum ?? null,
        gameObj: {
          id: g.id,
          startTimestamp: g.dateMs || 0,
          homeOdds: g.openHomeOdds,
          awayOdds: g.openAwayOdds
        }
      });

      const closeConsensusProb = Number.isFinite(Number(g.closeMarketProb)) && Number(g.closeMarketProb) > 0 && Number(g.closeMarketProb) < 1 ? clamp(Number(g.closeMarketProb), 0.001, 0.999) : null;
      const hasValidClose = closeConsensusProb !== null || (Number.isFinite(toDecimal(g.closeHomeOdds)) && Number.isFinite(toDecimal(g.closeAwayOdds)));
      const pClose = hasValidClose
        ? (closeConsensusProb !== null ? clamp(closeConsensusProb, 0.01, 0.99) : clamp(devigHomeProb(g.closeHomeOdds, g.closeAwayOdds, devigMethod, devigCtx), 0.01, 0.99))
        : null;
      // Separate backtests: model-only never sees a price.
      let pModelOnly = clamp(sim && Number.isFinite(sim.modelOnlyProbHome) ? sim.modelOnlyProbHome : (sim && Number.isFinite(sim.probHome) ? sim.probHome : baseProbHome), 0.01, 0.99);
      if (QE && typeof QE.runEnsembleSimulationForMatchup === "function") {
        try {
          const simOnly = QE.runEnsembleSimulationForMatchup({
            awayName: g.awayTeam, homeName: g.homeTeam, sportCat: g.sport || "basketball", leagueCode: g.league || "nba",
            baseProbHome: 0.5, spreadNum: null,
            gameObj: { id: g.id, startTimestamp: g.dateMs || 0 }
          });
          if (simOnly && Number.isFinite(simOnly.probHome)) pModelOnly = clamp(simOnly.modelOnlyProbHome ?? simOnly.probHome, 0.01, 0.99);
        } catch (_) {}
      }
      // Production, the backtest harness, and the evidence report use one
      // formula: blend the no-vig market price with the pure model at the
      // configured model weight. sim.probHome already contains a market
      // blend, so reusing it here double-counted the market.
      let pModelOnlyAdj = pModelOnly;
      let contextSignals = null;
      try {
        const homeTeamName = g.homeTeam || g.home || "";
        const awayTeamName = g.awayTeam || g.away || "";
        let homeLast = null, awayLast = null;
        for (const pg of priorGames) {
          const ts = Number(pg.startTimestamp || pg.dateMs || 0);
          if (!Number.isFinite(ts) || ts >= gDateMs) continue;
          const h = pg.homeTeam || pg.home || "";
          const a = pg.awayTeam || pg.away || "";
          if (h === homeTeamName || a === homeTeamName) { if (homeLast === null || ts > homeLast) homeLast = ts; }
          if (h === awayTeamName || a === awayTeamName) { if (awayLast === null || ts > awayLast) awayLast = ts; }
        }
        const restH = homeLast !== null ? (gDateMs - homeLast) / 3600000 : null;
        const restA = awayLast !== null ? (gDateMs - awayLast) / 3600000 : null;
        const ctxGame = { home: homeTeamName, away: awayTeamName, sport: g.sport || "basketball", startTimestamp: gDateMs, homeTeam: homeTeamName, awayTeam: awayTeamName };
        contextSignals = (MI && typeof MI.contextSignalsForGame === "function")
          ? MI.contextSignalsForGame(ctxGame, { restH, restA, ratingStore: (QE.ratingStore || {}), scores: priorGames, startMs: gDateMs }) : null;
        let ctxAdj = 0;
        if (contextSignals && contextSignals.rest) {
          const r = contextSignals.rest;
          const homeFatigue = (r.homeThreeInFour ? 1 : 0) + (r.homeBackToBack ? 1 : 0);
          const awayFatigue = (r.awayThreeInFour ? 1 : 0) + (r.awayBackToBack ? 1 : 0);
          ctxAdj += Math.max(-0.12, Math.min(0.12, (awayFatigue - homeFatigue) * 0.05));
          const edge = Number(r.edgeHours);
          if (Number.isFinite(edge)) ctxAdj += Math.max(-0.04, Math.min(0.04, (edge / 72) * 0.02));
          ctxAdj = Math.max(-0.20, Math.min(0.20, ctxAdj));
        }
        if (ctxAdj !== 0 && pModelOnly > 0 && pModelOnly < 1) {
          pModelOnlyAdj = clamp(1 / (1 + Math.exp(-(Math.log(pModelOnly / (1 - pModelOnly)) + ctxAdj))), 0.01, 0.99);
        }
      } catch (_) {}
      const adaptiveWeight = typeof QE.modelWeightForMatchup === "function"
        ? QE.modelWeightForMatchup(modelWeight, { sport: g.sport || "basketball", homeTeam: g.homeTeam || g.home, awayTeam: g.awayTeam || g.away, league: g.league || "nba" })
        : modelWeight;
      const pModel = clamp(QE.marketAnchoredBlend ? QE.marketAnchoredBlend(baseProbHome, pModelOnlyAdj, adaptiveWeight, 0.03) : SU.blendLogit(baseProbHome, pModelOnlyAdj, adaptiveWeight), 0.01, 0.99);
      if (devigABEnabled && abHoldoutStartMs !== null && gDateMs >= abHoldoutStartMs) {
        const lo = (p) => -(homeWon * Math.log(Math.max(1e-9, p)) + (1 - homeWon) * Math.log(Math.max(1e-9, 1 - p)));
        abModelOnly.brier.push((pModelOnlyAdj - homeWon) ** 2);
        abModelOnly.logLoss.push(lo(pModelOnlyAdj));
        const hasAbClose = Number.isFinite(toDecimal(g.closeHomeOdds)) && Number.isFinite(toDecimal(g.closeAwayOdds));
        for (const method of abMethods) {
          const pOpenM = clamp(devigHomeProb(g.openHomeOdds, g.openAwayOdds, method, { powerK: abPowerK }), 0.001, 0.999);
          const pModelM = clamp(QE.marketAnchoredBlend ? QE.marketAnchoredBlend(pOpenM, pModelOnlyAdj, adaptiveWeight, 0.03) : SU.blendLogit(pOpenM, pModelOnlyAdj, adaptiveWeight), 0.01, 0.99);
          const acc = abAcc[method];
          acc.modelBrier.push((pModelM - homeWon) ** 2);
          acc.modelLogLoss.push(lo(pModelM));
          acc.openBrier.push((pOpenM - homeWon) ** 2);
          if (!hasAbClose) continue;
          const pCloseM = clamp(devigHomeProb(g.closeHomeOdds, g.closeAwayOdds, method, { powerK: abPowerK }), 0.01, 0.99);
          acc.marketBrier.push((pCloseM - homeWon) ** 2);
          acc.marketLogLoss.push(lo(pCloseM));
          acc.closeBrier.push((pCloseM - homeWon) ** 2);
          acc.closeLogLoss.push(lo(pCloseM));
          acc.moves.push((pCloseM - pOpenM) * 100);
        }
      }
      separateRows.push({ league: g.league || "UNKNOWN", sport: g.sport || "", ts: gDateMs, outcome: homeWon, modelProb: pModelOnly, marketProb: pClose });
      evaluatedGames.push({
        id: g.id ?? null, sport: g.sport || "", league: String(g.league || "").toUpperCase(),
        startTimestamp: gDateMs, homeWon, modelHomeProb: pModel, marketHomeProb: pClose,
        modelOnlyProbHome: pModelOnly, modelWeight: adaptiveWeight,
        contextSignals,
        spreadImpliedProb: Number.isFinite(Number(g.spreadImpliedProb)) ? Number(g.spreadImpliedProb) : null,
        mlSpreadGapPp: Number.isFinite(Number(g.mlSpreadGapPp)) ? Number(g.mlSpreadGapPp) : null
      });

      modelPreds.push(pModel);
      outcomes.push(homeWon);
      if (hasValidClose) {
        marketPreds.push(pClose);
        pairedModelPreds.push(pModel);
        pairedOutcomes.push(homeWon);
      } else {
        skippedClose++;
      }

      // Evaluate bet at opening line vs closing no-vig fair prob (CLV)
      const openHomeOdds = g.openHomeOdds;
      const openAwayOdds = g.openAwayOdds;
      const evHome = QE.expectedValue(pModel, openHomeOdds);
      const evAway = QE.expectedValue(1 - pModel, openAwayOdds);

      const openNoVigHome = baseProbHome;
      if (evHome >= evThreshold && evHome >= evAway) {
        bets++;
        const decRaw = toDecimal(openHomeOdds);
        const dec = Math.max(1.01, decRaw * (1 - slipHaircut));
        const unitPnl = homeWon ? dec - 1 : -1;
        totalStaked += 1;
        totalProfit += unitPnl;
        betReturns.push(unitPnl);
        mcBets.push({ prob: pModel, americanOdds: openHomeOdds, kellyPct: 2 });
        if (hasValidClose) {
          const clvDelta = pClose - openNoVigHome;
          clvBets++; clvSum += clvDelta; clvDeltas.push(clvDelta);
        }
      } else if (evAway >= evThreshold) {
        bets++;
        const decRaw = toDecimal(openAwayOdds);
        const dec = Math.max(1.01, decRaw * (1 - slipHaircut));
        const unitPnl = !homeWon ? dec - 1 : -1;
        totalStaked += 1;
        totalProfit += unitPnl;
        betReturns.push(unitPnl);
        mcBets.push({ prob: 1 - pModel, americanOdds: openAwayOdds, kellyPct: 2 });
        if (hasValidClose) {
          const clvDelta = (1 - pClose) - (1 - openNoVigHome);
          clvBets++; clvSum += clvDelta; clvDeltas.push(clvDelta);
        }
      }
    }

    const n = outcomes.length;
    const brier = brierScore(modelPreds, outcomes);
    const marketBrier = brierScore(marketPreds, pairedOutcomes);
    const logLossVal = logLoss(modelPreds, outcomes);
    const marketLogLoss = logLoss(marketPreds, pairedOutcomes);
    const ece = expectedCalibrationError(modelPreds, outcomes, 5);
    const marketEce = expectedCalibrationError(marketPreds, pairedOutcomes, 5);
    const pairedBrier = brierScore(pairedModelPreds, pairedOutcomes);
    const minGames = Number.isFinite(Number(opts.minGamesGate)) ? Number(opts.minGamesGate) : 200;
    const minBets = Number.isFinite(Number(opts.minBetsGate)) ? Number(opts.minBetsGate) : 100;
    const warnings = [];
    if (n < minGames) warnings.push(`Sample ${n} games is below the ${minGames}-game evaluation gate.`);
    if (bets < minBets) warnings.push(`Sample ${bets} bets is below the ${minBets}-bet evaluation gate.`);
    if (skippedClose > 0) warnings.push(`${skippedClose} game(s) lack valid close odds and are excluded from the market baseline and CLV.`);
    const roiInf = meanInference(betReturns);
    const clvInf = meanInference(clvDeltas);
    // Honest sample gate: require enough bets to detect a realistic 2% ROI edge at 80% power.
    const betSd = betReturns.length > 1
      ? Math.sqrt(betReturns.reduce((s, v) => s + (v - (betReturns.reduce((a, b) => a + b, 0) / betReturns.length)) ** 2, 0) / (betReturns.length - 1))
      : null;
    const samplePower = SU && typeof SU.powerGate === "function"
      ? SU.powerGate({ n: bets, sd: betSd, targetEffect: Number.isFinite(Number(opts.targetRoiEdge)) ? Number(opts.targetRoiEdge) : 0.02, minN: 0 })
      : null;
    const samplePassed = Boolean(n >= minGames && bets >= minBets && samplePower && samplePower.passed);
    if (bets > 0 && samplePower && !samplePower.passed) warnings.push(`ROI sample is underpowered: ${samplePower.text}. Use Brier/CLV as headline evidence.`);
    const separateRowsWithClose = separateRows.filter(r => r.marketProb !== null);
    const separateBacktests = BR && typeof BR.evaluateSeparateBacktests === "function"
      ? BR.evaluateSeparateBacktests(separateRows, { weight: modelWeight })
      : null;
    const leagueWeightFit = BR && typeof BR.fitLeagueBlendWeights === "function" ? BR.fitLeagueBlendWeights(separateRows, {}) : null;
    const leagueReliability = BR && typeof BR.perLeagueReliability === "function"
      ? BR.perLeagueReliability(separateRowsWithClose.map(r => ({ league: r.league, sport: r.sport, pred: r.modelProb, outcome: r.outcome })), { minGames: 30, targetBrierEffect: 0.01 })
      : { leagues: [] };
    const fdrControl = evaluateBacktestFdr(roiInf.pValue, clvInf.pValue, opts.fdrAlpha);
    const dsrMetrics = calculateDeflatedSharpe(betReturns, numTestedHypotheses);
    const bootOpts = { blockSize: opts.bootstrapBlockSize, reps: opts.bootstrapReps, seed: opts.bootstrapSeed };
    const roiBoot = blockBootstrapCi(betReturns, bootstrapMeanStat, bootOpts);
    const clvBoot = blockBootstrapCi(clvDeltas, bootstrapMeanStat, bootOpts);
    const sharpeBoot = blockBootstrapCi(betReturns, bootstrapSharpeStat, bootOpts);
    const bootstrapMeta = {
      method: "moving-block-bootstrap", reps: roiBoot.reps, blockSize: roiBoot.blockSize, seed: roiBoot.seed,
      roiValidReps: roiBoot.validReps, clvValidReps: clvBoot.validReps, sharpeValidReps: sharpeBoot.validReps
    };
    let devigAB = null;
    if (devigABEnabled) {
      const mean = (arr) => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null;
      const round = (v, d = 6) => v === null || !Number.isFinite(v) ? null : Number(v.toFixed(d));
      const methods = {};
      for (const method of abMethods) {
        const acc = abAcc[method];
        methods[method] = {
          n: acc.modelBrier.length,
          closeGames: acc.marketBrier.length,
          modelInformedBrier: round(mean(acc.modelBrier)),
          modelInformedLogLoss: round(mean(acc.modelLogLoss)),
          marketCloseBrier: round(mean(acc.marketBrier)),
          marketCloseLogLoss: round(mean(acc.marketLogLoss)),
          openBrier: round(mean(acc.openBrier)),
          closeBrier: round(mean(acc.closeBrier)),
          closeLogLoss: round(mean(acc.closeLogLoss)),
          meanOpenToCloseMovePp: round(mean(acc.moves), 3)
        };
      }
      devigAB = {
        method: "walk-forward-model-informed-chronological-70-30-holdout",
        splitFraction: 0.7,
        trainGames: abSplitIdx,
        holdoutGames: abEligible.length - abSplitIdx,
        holdoutStartAt: abHoldoutStartMs ? new Date(abHoldoutStartMs).toISOString() : null,
        powerK: round(abPowerK, 4),
        modelOnlyBrier: round(mean(abModelOnly.brier)),
        modelOnlyLogLoss: round(mean(abModelOnly.logLoss)),
        methods,
        note: "Real de-vig A/B inside the walk-forward backtest: the same model-only probability is combined with standard, shin and power de-vig on a chronological 30% holdout. Power k is fit on the training 70% only; nothing is tuned on the holdout."
      };
    }
    return {
      dsrMetrics,
      fdrControl,
      executionModel: {
        slippageHaircutPct: slipHaircut,
        appliedTo: "betReturns+totalProfit",
        note: "Decimal payout is reduced by (1 - slippageHaircutPct) before unit PnL."
      },
      count: n,
      brier,
      marketBrier,
      logLoss: logLossVal,
      marketLogLoss,
      ece,
      marketEce,
      bets,
      clvGames: clvBets,
      roi: totalStaked > 0 ? totalProfit / totalStaked : 0,
      avgClv: clvBets > 0 ? clvSum / clvBets : 0,
      roiStdErr: roiInf.stdErr,
      roiTStat: roiInf.tStat,
      roiPValue: roiInf.pValue,
      roiFdrSignificant: fdrControl.roiSignificant,
      roiFdrQValue: fdrControl.roi ? fdrControl.roi.qValue : null,
      roiCi95: roiInf.ci95,
      roiBootstrapCi95: roiBoot.ci95,
      clvStdErr: clvInf.stdErr,
      clvTStat: clvInf.tStat,
      clvPValue: clvInf.pValue,
      clvFdrSignificant: fdrControl.clvSignificant,
      clvFdrQValue: fdrControl.clv ? fdrControl.clv.qValue : null,
      clvCi95: clvInf.ci95,
      clvBootstrapCi95: clvBoot.ci95,
      sharpeBootstrapCi95: sharpeBoot.ci95,
      bootstrapMeta,
      bssPct: (pairedBrier !== null && marketBrier > 0) ? Number(((1 - pairedBrier / marketBrier) * 100).toFixed(1)) : null,
      evaluationScope: "walk-forward-chronological",
      lookaheadGuard: "prior games require availableAt/endTimestamp before kickoff",
      clvSource: opts.clvSource || "ESPN closing odds proxy (not sharp-book CLV)",
      sharpClvAvailable: Boolean(opts.sharpClvAvailable),
      marketBaseline: { brier: marketBrier, logLoss: marketLogLoss, ece: marketEce, games: marketPreds.length, note: "De-vigged ESPN closing odds; no in-sample fit" },
      sampleGate: { minGames, minBets, games: n, bets, powerGate: samplePower, passed: samplePassed, gateBasis: "statistical-power-2pct-ROI-80pct" },
      separateBacktests,
      leagueWeightFit,
      leagueReliability,
      modelWeightUsed: modelWeight,
      weightAdaptation: "history-depth-glicko-rd",
      devigMethod,
      devigAB,
      warmupDays,
      warmupCutoffMs,
      warmupGames,
      scoredGames: n,
      evaluatedGames,
      mcBets,
      warnings
    };
  }

  function runMatchupBacktest(historicalGames, opts = {}) {
    const priorHost = snapshotHost();
    const priorEngine = snapshotEngine();
    try {
      return runMatchupBacktestInternal(historicalGames, opts);
    } finally {
      const currentHost = snapshotHost();
      if (priorHost && currentHost && currentHost.getState !== priorHost.getState) restoreHost(priorHost, priorEngine);
    }
  }

  /**
   * Walk-forward player prop calibration backtest comparing Empirical Bayes
   * variance shrinkage vs. raw unshrunk empirical standard deviation.
   * Each entry in `historicalProps`:
   *   { player, sport, stat, line, actual, predictionAt, eventId,
   *     history: { value, observedAt, availableAt, eventId }[] }
   */
  function runPropBacktest(historicalProps, opts = {}) {
    const cv = Number.isFinite(opts.cv) ? opts.cv : 0.22;
    const predsEB = [];
    const predsRaw = [];
    const outcomes = [];

    for (const p of (Array.isArray(historicalProps) ? historicalProps : [])) {
      if (!p || typeof p !== "object") continue;
      if (!Number.isFinite(p.actual) || !Number.isFinite(p.line) || p.actual === p.line) continue;
      // Histories must contain strictly prior {value, observedAt, availableAt}
      // observations from other events. Untimestamped numeric arrays are rejected.
      const predictionAt = Number.isFinite(Number(p.predictionAt)) && Number(p.predictionAt) > 0
        ? Number(p.predictionAt)
        : (Number.isFinite(Number(p.startTimestamp)) && Number(p.startTimestamp) > 0
          ? Number(p.startTimestamp)
          : (Number.isFinite(Number(p.dateMs)) && Number(p.dateMs) > 0 ? Number(p.dateMs) : NaN));
      if (!Number.isFinite(predictionAt) || predictionAt <= 0) continue;
      const targetEventId = p.eventId ?? p.gameId ?? "";
      const hist = (MI && typeof MI.priorHistory === "function")
        ? MI.priorHistory(p.history, predictionAt, targetEventId)
        : (Array.isArray(p.history) ? p.history : []).filter(h =>
            h && typeof h === "object" && Number.isFinite(h.value) &&
            Number.isFinite(h.observedAt) && h.observedAt > 0 && h.observedAt < predictionAt &&
            Number.isFinite(h.availableAt) && h.availableAt > 0 && h.availableAt < predictionAt &&
            String(h.eventId ?? "") !== String(targetEventId)
          ).map(h => h.value);
      if (hist.length < 2) continue;

      const mean = hist.reduce((s, x) => s + x, 0) / hist.length;
      const variance = hist.reduce((s, x) => s + (x - mean) * (x - mean), 0) / Math.max(1, hist.length - 1);
      const empSd = Math.max(0.25, Math.sqrt(variance));
      const priorSd = Math.max(0.35, Math.abs(p.line) * cv);
      const nEff = hist.length;
      const wSd = nEff / (nEff + 4);
      const shrunkSd = Math.sqrt(wSd * empSd * empSd + (1 - wSd) * priorSd * priorSd);

      const probEB = QE.computePropOverUnderProb({ line: p.line, projection: mean, sd: shrunkSd, market: p.stat || "points", sport: p.sport || "basketball", distOverride: "NORMAL" });
      const probRaw = QE.computePropOverUnderProb({ line: p.line, projection: mean, sd: empSd, market: p.stat || "points", sport: p.sport || "basketball", distOverride: "NORMAL" });
      const overHit = p.actual > p.line ? 1 : 0;

      predsEB.push(clamp((probEB.overProb ?? probEB.pOver ?? 0.5), 0.01, 0.99));
      predsRaw.push(clamp((probRaw.overProb ?? probRaw.pOver ?? 0.5), 0.01, 0.99));
      outcomes.push(overHit);
    }

    return {
      count: outcomes.length,
      brierEB: brierScore(predsEB, outcomes),
      brierRaw: brierScore(predsRaw, outcomes),
      logLossEB: logLoss(predsEB, outcomes),
      logLossRaw: logLoss(predsRaw, outcomes),
      eceEB: expectedCalibrationError(predsEB, outcomes, 5)
    };
  }

  function formatEspnDateYmd(daysOffset = 0) {
    const d = new Date(Date.now() + daysOffset * 86400000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}${m}${day}`;
  }

  async function fetchJsonSafe(url, timeoutMs = 6500) {
    if (typeof fetch !== "function") throw new Error("Global fetch unavailable");
    const urls = [url];
    try {
      const u = new URL(url);
      if (u.hostname === "site.api.espn.com") urls.push(url.replace("site.api.espn.com", "site.web.api.espn.com"));
    } catch (_) {}
    let lastErr = null;
    for (const candidate of urls) {
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
      try {
        const res = await fetch(candidate, ctrl ? { signal: ctrl.signal } : undefined);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.json();
      } catch (err) {
        lastErr = err;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }
    throw lastErr || new Error("ESPN fetch failed");
  }

  function parseEspnScoreboardGames(json, sportCat, leagueSlug) {
    const events = Array.isArray(json?.events) ? json.events : [];
    const out = [];
    const isTennis = String(sportCat || "").toLowerCase() === "tennis";
    const compName = (c, fallback) => c?.athlete?.shortName || c?.athlete?.displayName || c?.team?.abbreviation || c?.team?.displayName || c?.team?.shortDisplayName || fallback;
    for (const ev of events) {
      // Tennis scoreboards nest match competitions under groupings[].
      let compList = [];
      if (isTennis && Array.isArray(ev?.groupings) && ev.groupings.length) {
        for (const grp of ev.groupings) {
          if (Array.isArray(grp?.competitions)) compList.push(...grp.competitions);
        }
      }
      if (!compList.length && Array.isArray(ev?.competitions)) compList = [ev.competitions[0]];
      for (const comp of compList) {
        if (!comp || !Array.isArray(comp.competitors) || comp.competitors.length < 2) continue;
        const completed = Boolean(comp.status?.type?.completed || ev?.status?.type?.completed);
        if (!completed) continue;
        const homeComp = comp.competitors.find(c => c.homeAway === "home") || comp.competitors[0];
        const awayComp = comp.competitors.find(c => c.homeAway === "away") || comp.competitors[1];
        let homeScore = Number(homeComp?.score?.value ?? homeComp?.score);
        let awayScore = Number(awayComp?.score?.value ?? awayComp?.score);
        if (isTennis && Array.isArray(homeComp?.linescores) && Array.isArray(awayComp?.linescores)
          && homeComp.linescores.length && awayComp.linescores.length) {
          let hSets = 0, aSets = 0;
          const nSets = Math.max(homeComp.linescores.length, awayComp.linescores.length);
          for (let s = 0; s < nSets; s++) {
            const hl = homeComp.linescores[s], al = awayComp.linescores[s];
            const hv = Number(hl?.value), av = Number(al?.value);
            if (hl?.winner === true || (Number.isFinite(hv) && Number.isFinite(av) && hv > av)) hSets++;
            else if (al?.winner === true || (Number.isFinite(hv) && Number.isFinite(av) && av > hv)) aSets++;
          }
          if (hSets !== aSets) { homeScore = hSets; awayScore = aSets; }
        }
        if (!Number.isFinite(homeScore) || !Number.isFinite(awayScore)) continue;
        const odds0 = Array.isArray(comp.odds) && comp.odds[0] ? comp.odds[0] : null;
        const closeHomeOdds = parseEspnAmericanOdds(odds0?.homeTeamOdds?.moneyLine);
        const closeAwayOdds = parseEspnAmericanOdds(odds0?.awayTeamOdds?.moneyLine);
        const openHomeOdds = parseEspnAmericanOdds(odds0?.homeTeamOdds?.open?.moneyLine);
        const openAwayOdds = parseEspnAmericanOdds(odds0?.awayTeamOdds?.open?.moneyLine);
        const compDate = comp.date || ev.date || "";
        const dateMs = Date.parse(compDate);
        // Invalid dates must not turn into contemporary events.
        if (!Number.isFinite(dateMs) || dateMs <= 0) continue;
        const parsedGame = {
          id: compList.length > 1 && comp.id ? `${ev.id}_${comp.id}` : String(ev.id || `${leagueSlug}_${out.length}`),
          espnEventId: String(ev.id || ""), espnCompId: String(comp.id || ev.id || ""),
          name: ev.shortName || ev.name || "",
          sport: sportCat,
          league: leagueSlug,
          tour: leagueSlug,
          homeTeam: compName(homeComp, "HOME"),
          homeFull: homeComp?.athlete?.displayName || homeComp?.team?.displayName || homeComp?.team?.shortDisplayName || compName(homeComp, "HOME"),
          awayTeam: compName(awayComp, "AWAY"),
          awayFull: awayComp?.athlete?.displayName || awayComp?.team?.displayName || awayComp?.team?.shortDisplayName || compName(awayComp, "AWAY"),
          homeScore,
          awayScore,
          // Do not substitute the closing price for a missing open: that would add
          // CLV = 0 noise to the backtest. Games without an ESPN open are excluded.
          openHomeOdds: Number.isFinite(openHomeOdds) && openHomeOdds !== 0 ? openHomeOdds : undefined,
          openAwayOdds: Number.isFinite(openAwayOdds) && openAwayOdds !== 0 ? openAwayOdds : undefined,
          closeHomeOdds: Number.isFinite(closeHomeOdds) ? closeHomeOdds : undefined,
          closeAwayOdds: Number.isFinite(closeAwayOdds) ? closeAwayOdds : undefined,
          dateMs,
          startTimestamp: dateMs,
          completed: true,
          status: "Final",
          source: "ESPN"
        };
        const validFinal = SU && typeof SU.isValidCompletedGame === "function" ? SU.isValidCompletedGame : () => true;
        if (!validFinal(parsedGame)) continue;
        out.push(parsedGame);
      }
    }
    return out;
  }

  function parseEspnStandingsRows(json) {
    const rows = [];
    const groups = Array.isArray(json?.children) ? json.children : (json?.standings ? [json] : []);
    for (const grp of groups) {
      const entries = grp?.standings?.entries || [];
      for (const e of entries) {
        const stats = {};
        for (const s of (e.stats || [])) {
          if (s?.name) stats[s.name] = Number(s.value);
        }
        const wins = Number.isFinite(stats.wins) ? stats.wins : 0;
        const losses = Number.isFinite(stats.losses) ? stats.losses : 0;
        const games = Math.max(1, Number.isFinite(stats.gamesPlayed) ? stats.gamesPlayed : (wins + losses));
        const pf = Number.isFinite(stats.pointsFor) ? stats.pointsFor / games : (Number.isFinite(stats.avgPointsFor) ? stats.avgPointsFor : 0);
        const pa = Number.isFinite(stats.pointsAgainst) ? stats.pointsAgainst / games : (Number.isFinite(stats.avgPointsAgainst) ? stats.avgPointsAgainst : 0);
        rows.push({
          team: e?.team?.abbreviation || e?.team?.displayName || "",
          teamFull: e?.team?.displayName || "",
          wins,
          losses,
          winPct: Number.isFinite(stats.winPercent) ? stats.winPercent : (wins / games),
          pf,
          pa,
          diff: pf - pa,
          games
        });
      }
    }
    return rows.filter(r => r.team);
  }

  function parseEspnAmericanOdds(v) {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v === "object") {
      const nested = v.alternateDisplayValue ?? v.american ?? v.moneyLine?.alternateDisplayValue ?? v.moneyLine?.american;
      if (nested === undefined || nested === null || nested === v) return null;
      return parseEspnAmericanOdds(nested);
    }
    const n = Number(String(v).replace(/\+/g, ""));
    return Number.isFinite(n) && n !== 0 ? n : null;
  }
  async function fetchEspnCoreOddsForGame(game, sport, league, timeoutMs = 8000) {
    const eventId = String(game.espnEventId || String(game.id || "").split("_")[0]);
    if (!/^\d+$/.test(eventId)) return null;
    const compId = String(game.espnCompId || eventId);
    const listUrl = `https://sports.core.api.espn.com/v2/sports/${sport}/leagues/${league}/events/${eventId}/competitions/${compId}/odds?limit=20`;
    const list = await fetchJsonSafe(listUrl, timeoutMs);
    const items = Array.isArray(list?.items) ? list.items : [];
    const item = items.find(it => String(it?.provider?.id || "") === "58") || items[0];
    if (!item) return null;
    const ref = String(item.$ref || "").replace(/^http:/, "https:");
    if (!ref) return null;
    const odds = await fetchJsonSafe(ref, timeoutMs);
    const home = odds?.homeTeamOdds || {};
    const away = odds?.awayTeamOdds || {};
    const openHome = parseEspnAmericanOdds(home.open?.moneyLine) ?? parseEspnAmericanOdds(odds.open?.homeTeamOdds?.moneyLine);
    const openAway = parseEspnAmericanOdds(away.open?.moneyLine) ?? parseEspnAmericanOdds(odds.open?.awayTeamOdds?.moneyLine);
    const closeHome = parseEspnAmericanOdds(home.moneyLine) ?? parseEspnAmericanOdds(home.close?.moneyLine);
    const closeAway = parseEspnAmericanOdds(away.moneyLine) ?? parseEspnAmericanOdds(away.close?.moneyLine);
    return {
      openHomeOdds: openHome, openAwayOdds: openAway,
      closeHomeOdds: closeHome, closeAwayOdds: closeAway
    };
  }

  async function fetchEspnBacktestDataset({
    sport = "basketball",
    league = "nba",
    daysBack = 14,
    dates = null,
    timeoutMs = 6500,
    season = null,
    athleteIds = [],
    enrichOdds = true,
    maxOddsGames = 120
  } = {}) {
    // site.web.api.espn.com rejects wide date ranges, so fetch one day per call.
    const dayList = Array.isArray(dates) && dates.length
      ? dates.map(d => String(d).replace(/[^0-9]/g, "")).filter(d => d.length === 8)
      : Array.from({ length: Math.max(1, Number(daysBack) || 14) }, (_, i) => formatEspnDateYmd(-(i + 1)));
    const uniqueDays = [...new Set(dayList)];
    const stSeason = season ? `?season=${encodeURIComponent(season)}` : "";
    const stUrl = `https://site.api.espn.com/apis/v2/sports/${sport}/${league}/standings${stSeason}`;
    const requests = uniqueDays.map(day => {
      const sbUrl = `https://site.api.espn.com/apis/site/v2/sports/${sport}/${league}/scoreboard?dates=${day}&limit=100`;
      return fetchJsonSafe(sbUrl, timeoutMs);
    });
    requests.push(fetchJsonSafe(stUrl, timeoutMs));
    const settled = await Promise.allSettled(requests);
    const stRes = settled.pop();
    const games = [];
    const seenIds = new Set();
    for (const res of settled) {
      if (res.status !== "fulfilled") continue;
      for (const g of parseEspnScoreboardGames(res.value, sport, league)) {
        if (seenIds.has(g.id)) continue;
        seenIds.add(g.id);
        games.push(g);
      }
    }
    games.sort((a, b) => Number(a.startTimestamp || 0) - Number(b.startTimestamp || 0));
    if (enrichOdds && games.length) {
      const needOdds = games.filter(g => !(Number.isFinite(g.openHomeOdds) && Number.isFinite(g.openAwayOdds))).slice(0, Math.max(0, Number(maxOddsGames) || 120));
      let cursor = 0;
      const workers = Array.from({ length: Math.min(8, needOdds.length) }, async () => {
        while (cursor < needOdds.length) {
          const g = needOdds[cursor++];
          try {
            const odds = await fetchEspnCoreOddsForGame(g, sport, league, Math.max(timeoutMs, 8000));
            if (!odds) continue;
            if (odds.openHomeOdds !== null && odds.openAwayOdds !== null) {
              g.openHomeOdds = odds.openHomeOdds; g.openAwayOdds = odds.openAwayOdds;
            }
            if (odds.closeHomeOdds !== null && odds.closeAwayOdds !== null) {
              g.closeHomeOdds = odds.closeHomeOdds; g.closeAwayOdds = odds.closeAwayOdds;
            }
          } catch (_) {}
        }
      });
      await Promise.all(workers);
    }
    const standings = stRes.status === "fulfilled" ? parseEspnStandingsRows(stRes.value) : [];
    const props = [];
    for (const athId of (athleteIds || []).slice(0, 12)) {
      try {
        const logUrl = `https://sports.core.api.espn.com/v2/sports/${sport}/leagues/${league}/athletes/${athId}/statisticslog`;
        const logJson = await fetchJsonSafe(logUrl, timeoutMs);
        const entries = logJson?.entries || [];
        const vals = [];
        for (const ent of entries) {
          const v = Number(ent?.statistics?.[0]?.value ?? ent?.value);
          if (Number.isFinite(v) && v >= 0) vals.push(v);
        }
        if (vals.length >= 6) {
          const hist = vals.slice(1, 11);
          const mean = hist.reduce((a, b) => a + b, 0) / hist.length;
          props.push({
            player: String(athId),
            sport,
            stat: "points",
            line: Math.round(mean * 2) / 2,
            actual: vals[0],
            history: hist
          });
        }
      } catch (_) {}
    }
    return { games, standings, props, dates: uniqueDays, source: "ESPN", fetchedAt: Date.now() };
  }

  function loadEspnDatasetFromFile(filePath) {
    if (typeof require !== "function") throw new Error("File loading requires Node.js");
    const fs = require("fs");
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (err) {
      throw new Error(`Invalid JSON in dataset file (${filePath}): ${err.message}`);
    }
    return {
      games: Array.isArray(raw?.games) ? raw.games : (Array.isArray(raw?.scores) ? raw.scores : []),
      standings: Array.isArray(raw?.standings) ? raw.standings : [],
      props: Array.isArray(raw?.props) ? raw.props : [],
      pregameSnapshots: raw?.pregameSnapshots && typeof raw.pregameSnapshots === "object" ? raw.pregameSnapshots : {},
      betLedger: Array.isArray(raw?.betLedger) ? raw.betLedger : [],
      source: raw?.source || "ESPN Cached Snapshot"
    };
  }

  function attachLocalSnapshotOdds(games = [], pregameSnapshots = {}, betLedger = []) {
    const snaps = pregameSnapshots && typeof pregameSnapshots === "object"
      ? pregameSnapshots : {};
    let snapshotOddsMatched = 0, rejectedSnapshotPairs = 0;
    const valid = v => v !== null && v !== undefined && v !== "" &&
      Number.isFinite(toDecimal(v));
    const stamp = v => {
      if (v === null || v === undefined || v === "") return NaN;
      if (typeof v === "number") return Number.isFinite(v) && v > 0 ? v : NaN;
      if (typeof v !== "string") return NaN;
      const s = v.trim();
      if (!s) return NaN;
      const n = Number(s);
      if (Number.isFinite(n)) return n > 0 ? n : NaN;
      const parsed = Date.parse(s);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : NaN;
    };
    const capture = q => q?.capturedAt ?? q?.timestamp ?? q?.ts;
    const bookKey = q => String(q?.book || "").trim().toLowerCase();
    const pairValid = (q, kickoff, allowExplicit = false) => {
      if (!q || typeof q !== "object") return false;
      const ts = stamp(capture(q));
      const providerTs = q.providerTimestamp == null
        ? ts : stamp(q.providerTimestamp);
      return typeof q.book === "string" && q.book.trim().length > 0 &&
        ["moneyline", "ml"].includes(String(q.market || "").toLowerCase()) &&
        Number.isFinite(ts) && Number.isFinite(providerTs) &&
        providerTs <= ts && (allowExplicit || ts < kickoff) &&
        valid(q.homeMl) && valid(q.awayMl);
    };
    // Normalize the nested quote schema and the flat client snapshot schema.
    // Live-poll flat snapshots need a trusted source and a pregame capture
    // time. Explicit Core v2 snapshots carry provider-selected historical
    // prices and may be materialized at kickoff or later.
    const readQuotePair = (snap, kind) => {
      const isOpen = kind === "open";
      const nested = isOpen ? snap.open : snap.close;
      if (nested !== undefined && nested !== null) {
        return { quote: nested, explicit: false, present: true };
      }
      const homeMl = isOpen ? snap.openHomeMl : snap.closeHomeMl;
      const awayMl = isOpen ? snap.openAwayMl : snap.closeAwayMl;
      const present = homeMl != null || awayMl != null;
      if (!present) return { quote: null, explicit: false, present: false };
      if (!isOpen && snap.frozen !== true) {
        return { quote: null, explicit: false, present: false };
      }
      const source = isOpen ? snap.openSource : (snap.closeSource || snap.openSource);
      const explicit = source === "ESPN Core v2";
      if (!explicit && source !== "ESPN Live Poll") {
        return { quote: null, explicit: false, present: true };
      }
      const quote = {
        homeMl, awayMl,
        capturedAt: isOpen
          ? (snap.openCapturedAt ?? snap.openTs ?? snap.capturedAt)
          : (snap.closeCapturedAt ?? snap.closeTs ?? snap.capturedAt),
        book: (isOpen ? snap.openBook : snap.closeBook) ?? snap.book ?? source,
        market: snap.market ?? "moneyline",
        providerTimestamp: isOpen ? snap.openProviderTimestamp : snap.closeProviderTimestamp
      };
      if (!isOpen) quote.isClosing = true;
      return { quote, explicit, present: true };
    };
    const augmented = (Array.isArray(games) ? games : []).map(g => {
      if (!g) return g;
      const id = g.id ?? g.gameId;
      let kickoff = NaN;
      for (const candidate of [g.startTimestamp, g.dateMs, g.timestamp, g.date]) {
        const parsed = stamp(candidate);
        if (Number.isFinite(parsed)) { kickoff = parsed; break; }
      }
      const row = {
        ...g, id,
        homeTeam: g.homeTeam || g.home || g.homeFull || "",
        awayTeam: g.awayTeam || g.away || g.awayFull || "",
        dateMs: Number.isFinite(kickoff) ? kickoff : 0,
        startTimestamp: Number.isFinite(kickoff) ? kickoff : 0,
        sport: g.sport || "basketball", league: g.league || ""
      };
      const snap = id === undefined || id === null ? null : snaps[String(id)];
      if (!snap || !Number.isFinite(kickoff)) return row;
      // Never substitute an unqualified latest quote.
      const openInfo = readQuotePair(snap, "open");
      const closeInfo = readQuotePair(snap, "close");
      if (!valid(row.openHomeOdds) || !valid(row.openAwayOdds)) {
        const open = openInfo.quote;
        if (open && pairValid(open, kickoff, openInfo.explicit)) {
          row.openHomeOdds = Number(open.homeMl);
          row.openAwayOdds = Number(open.awayMl);
          row.openOddsCapturedAt = stamp(capture(open));
          row.openOddsBook = open.book;
          row.openOddsSource = "timestamped-local-snapshot";
          snapshotOddsMatched++;
        } else if (openInfo.present) rejectedSnapshotPairs++;
      }
      const hasOpenOdds = valid(row.openHomeOdds) && valid(row.openAwayOdds);
      if (!valid(row.closeHomeOdds) || !valid(row.closeAwayOdds)) {
        const openTs = stamp(row.openOddsCapturedAt);
        const close = closeInfo.quote;
        const openBook = bookKey({ book: row.openOddsBook });
        const closeBook = bookKey(close);
        const sameBook = !openBook || !closeBook || openBook === closeBook;
        if (hasOpenOdds && close && close.isClosing === true &&
            pairValid(close, kickoff, closeInfo.explicit) &&
            (!Number.isFinite(openTs) || stamp(capture(close)) >= openTs) &&
            sameBook) {
          row.closeHomeOdds = Number(close.homeMl);
          row.closeAwayOdds = Number(close.awayMl);
          row.closeOddsSource = "local-pregame-closing-proxy";
          row.closeOddsCapturedAt = stamp(capture(close));
          row.closeOddsBook = close.book;
        } else if (closeInfo.present) rejectedSnapshotPairs++;
      }
      return row;
    });
    // Bet ledger rows are summarized separately and never become market prices.
    return {
      games: augmented, snapshotOddsMatched, ledgerOddsMatched: 0,
      rejectedSnapshotPairs,
      ledgerEntries: Array.isArray(betLedger) ? betLedger.length : 0
    };
  }

  function summarizeLedger(betLedger = []) {
    const rows = Array.isArray(betLedger) ? betLedger : [];
    let settled = 0, wins = 0, losses = 0, pushes = 0, profitUnits = 0, stakedUnits = 0, clvSum = 0, clvCount = 0;
    for (const b of rows) {
      if (!b) continue;
      const status = String(b.status || "").toUpperCase();
      if (/^(WIN|LOSS|PUSH|VOID|CANCEL)/.test(status)) {
        settled++;
        if (status === "WIN") wins++; else if (status === "LOSS") losses++; else if (status === "PUSH") pushes++;
        const stake = Number.isFinite(Number(b.stakeUnits)) ? Number(b.stakeUnits) : 1;
        stakedUnits += stake;
        const pnl = Number(b.pnlUnits);
        if (Number.isFinite(pnl)) profitUnits += pnl;
        else if (status === "WIN" && Number.isFinite(Number(b.odds)) && Number(b.odds) !== 0) {
          const o = Number(b.odds);
          profitUnits += stake * (o > 0 ? o / 100 : 100 / Math.abs(o));
        } else if (status === "LOSS") profitUnits -= stake;
      }
      const clv = Number(b.clvPct);
      if (Number.isFinite(clv)) { clvSum += clv; clvCount++; }
    }
    return {
      entries: rows.length, settled, wins, losses, pushes,
      profitUnits: Number(profitUnits.toFixed(2)), stakedUnits: Number(stakedUnits.toFixed(2)),
      roiPct: stakedUnits > 0 ? Number(((profitUnits / stakedUnits) * 100).toFixed(2)) : null,
      avgClvPct: clvCount ? Number((clvSum / clvCount).toFixed(2)) : null,
      clvCount
    };
  }

  function runLocalStoredBacktest(data = {}) {
    const games = Array.isArray(data.games) ? data.games : (Array.isArray(data.scores) ? data.scores : []);
    return runFullSuite({ ...data, games });
  }

  function runFullSuite(customData = null) {
    if (!customData || (!Array.isArray(customData.games) && !Array.isArray(customData.props))) {
      return {
        error: "No ESPN historical dataset provided. Synthetic data is disabled; pass real ESPN data or call runEspnBacktest().",
        matchups: null,
        props: null
      };
    }
    const rawGames = Array.isArray(customData.games) ? customData.games : [];
    const attached = attachLocalSnapshotOdds(rawGames, customData.pregameSnapshots || {}, customData.betLedger || []);
    const games = attached.games;
    const standings = Array.isArray(customData.standings) ? customData.standings : [];
    const props = Array.isArray(customData.props) ? customData.props : [];
    const matchupRes = games.length ? runMatchupBacktest(games, { standings }) : { count: 0, note: "No completed ESPN games" };
    const propRes = props.length ? runPropBacktest(props) : { count: 0, note: "No ESPN prop logs" };
    let cal = null;
    if (typeof QE.runEspnCalibration === "function" && games.length) {
      const calState = {
        scores: games, props: [], pregameSnapshots: customData.pregameSnapshots || {},
        betLedger: customData.betLedger || [], standings,
        teamHistory: {}, leagueStats: {}, betBetterPredictions: [], betBetterRankings: [],
        filters: { sportsbook: "PRIMARY" },
        settings: { bbWeight: 0.15, kellyMult: 0.25, minEdge: 2 },
        dataSettings: { mcTrials: 250, minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60 }
      };
      const priorHost = snapshotHost();
      const priorEngine = snapshotEngine();
      try {
        if (typeof QE.configure === "function") QE.configure({ getState: () => calState });
        cal = QE.prepareEngine({ scores: games, props, reset: true, recalibrate: true, log: false });
      } finally {
        restoreHost(priorHost, priorEngine);
      }
    }
    const result = {
      source: customData.source || "ESPN", matchups: matchupRes, props: propRes,
      calibration: cal?.calibration || null,
      tennisCalibration: cal && QE.ratingStore?.calibration?.tennis ? QE.ratingStore.calibration.tennis : null,
      localCoverage: {
        games: rawGames.length,
        snapshotOddsMatched: attached.snapshotOddsMatched,
        rejectedSnapshotPairs: attached.rejectedSnapshotPairs,
        ledgerOddsMatched: attached.ledgerOddsMatched,
        ledgerEntries: attached.ledgerEntries
      },
      ledger: summarizeLedger(customData.betLedger || [])
    };
    return result;
  }

  async function runEspnBacktest(options = {}) {
    const data = options.cacheFile
      ? loadEspnDatasetFromFile(options.cacheFile)
      : await fetchEspnBacktestDataset(options);
    return runLocalStoredBacktest(data);
  }

  const api = {
    parseEspnScoreboardGames,
    brierScore,
    logLoss,
    expectedCalibrationError,
    calculateDeflatedSharpe,
    controlFalseDiscoveryRate,
    evaluateBacktestFdr,
    evaluateHypothesisFdr,
    computeLedoitWolfShrinkage,
    blockBootstrapCi,
    runMatchupBacktest,
    runPropBacktest,
    evaluateSeparateBacktests: BR && BR.evaluateSeparateBacktests,
    fitLeagueBlendWeights: BR && BR.fitLeagueBlendWeights,
    perLeagueReliability: BR && BR.perLeagueReliability,
    fetchEspnBacktestDataset,
    fetchEspnCoreOddsForGame,
    loadEspnDatasetFromFile,
    attachLocalSnapshotOdds,
    summarizeLedger,
    runLocalStoredBacktest,
    runEspnBacktest,
    runFullSuite
  };

  if (typeof require === "function" && typeof module !== "undefined" && require.main === module) {
    const args = process.argv.slice(2);
    const cacheIdx = args.indexOf("--espn-cache");
    const liveIdx = args.indexOf("--live");
    if (cacheIdx !== -1 && args[cacheIdx + 1]) {
      const res = runFullSuite(loadEspnDatasetFromFile(args[cacheIdx + 1]));
      console.log("ESPN BACKTEST RESULTS:", JSON.stringify(res, null, 2));
    } else if (liveIdx !== -1) {
      runEspnBacktest({ daysBack: 14 }).then(res => {
        console.log("LIVE ESPN BACKTEST RESULTS:", JSON.stringify(res, null, 2));
      }).catch(err => {
        console.error("ESPN fetch unavailable (zero synthetic fallback):", err.message);
        process.exitCode = 1;
      });
    } else {
      console.log("Usage: node backtest-harness.js --espn-cache <espn-snapshot.json> | --live (synthetic data disabled)");
    }
  }

  return api;
});
