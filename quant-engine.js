// sports-dashboard conservative audit patch v2
/* ═══════════════════════════════════════════════════════════════════════
 * quant-engine.js — Core Quantitative Modeling & Portfolio Engine (UMD)
 *
 * Developer Notes:
 * - Architecture: Orchestrates Elo/Glicko-2, Dixon-Coles, LightGBM/XGBoost,
 *   Monte Carlo simulators, and fractional Kelly portfolio sizing. Delegates
 *   extracted domains to SportModels, Calibration, PropCalibration, MlRatings, and
 *   SimModels (load those modules before quant-engine.js in index.html & test sandboxes).
 * - Invariants: 100% client-side; zero synthetic data; missing sportsbook odds
 *   stay null (never fabricate -110); missing matchup/player data sets
 *   missingModelData=true and forces signal="PASS", kelly=0.
 * - Copula Tail Modeling: simulateCorrelatedPropsCopula() defaults to a
 *   Student-t copula (df=6) using exact regularized incomplete-beta t-quantiles
 *   and chi-squared radial scaling (pass df: null for Gaussian fallback).
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.QuantEngine = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const _SM = (typeof globalThis !== "undefined" && globalThis.SportModels)
    || (typeof window !== "undefined" && window.SportModels)
    || (typeof require === "function" ? require("./sport-models.js") : null);
  const _PC = (typeof globalThis !== "undefined" && globalThis.PropCalibration)
    || (typeof window !== "undefined" && window.PropCalibration)
    || (typeof require === "function" ? require("./prop-calibration.js") : null);
  const _ML = (typeof globalThis !== "undefined" && globalThis.MlRatings)
    || (typeof window !== "undefined" && window.MlRatings)
    || (typeof require === "function" ? require("./ml-ratings.js") : null);
  const _SIM = (typeof globalThis !== "undefined" && globalThis.SimModels)
    || (typeof window !== "undefined" && window.SimModels)
    || (typeof require === "function" ? require("./sim-models.js") : null);
  const _CAL = (typeof globalThis !== "undefined" && globalThis.Calibration)
    || (typeof window !== "undefined" && window.Calibration)
    || (typeof require === "function" ? require("./calibration.js") : null);

  // External host bindings (configured by dashboard; safe defaults for headless/Node tests)
  let _host = {
    getState: () => ({
      scores: [], props: [], betBetterProps: [], betBetterPredictions: [],
      betBetterRankings: [], pregameSnapshots: {},
      settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
      dataSettings: { mcTrials: 450, minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60 },
      filters: { sportsbook: "PRIMARY" },
      lastUpdated: 0
    }),
    log: () => {},
    fmtGameDateTime: (ts, isoStr = "", fallbackStatus = "") => fallbackStatus || "Scheduled",
    dedupeGamesList: (list = []) => list
  };

  const defaultHostState = _host.getState();
  _host.getState = () => defaultHostState;

  const state = new Proxy({}, {
    get(_, prop) { return _host.getState()[prop]; },
    set(_, prop, val) { _host.getState()[prop] = val; return true; }
  });
  function logMath(msg, level = "info") { _host.log("ENGINE", msg, level); }
  function fmtGameDateTime(ts, isoStr = "", fallbackStatus = "") { return _host.fmtGameDateTime(ts, isoStr, fallbackStatus); }
  function dedupeGamesList(list = []) { return _host.dedupeGamesList(list); }

  function configure(opts = {}) {
    if (opts && typeof opts === "object") _host = { ..._host, ...opts };
  }

  function canonicalTeamKey(name = "") {
    return String(name || "").toLowerCase().replace(/\b(the|fc|sc|cf|afc|club)\b/g, "").replace(/[^a-z0-9]/g, "");
  }
  function normalizeTeamKey(name = "") { return canonicalTeamKey(name); }
  function getStatDispersionCV(market = "", sport = "") {
    const m = String(market || "").toLowerCase();
    const sc = String(sport || "").toLowerCase();
    if (/quarters with|double-double|triple-double/.test(m)) return 0.65;
    if (/points|pts|pra/.test(m) && !/3|three|kicking/.test(m)) return sc === "hockey" ? 0.55 : 0.24;
    if (/rebounds|assists|reb|ast|pass|tackle|dribble|clearance/.test(m)) return 0.34;
    if (/passing\s*yards/.test(m)) return 0.22;
    if (/rushing\s*yards|receiving\s*yards/.test(m)) return 0.42;
    if (/strikeouts|shots|saves|threes|3-pt|3pm|dunk/.test(m)) return 0.48;
    if (/goals|home\s*runs|touchdowns|td/.test(m)) return 0.72;
    if (/kill|k\/d|punch/.test(m)) return sc === "esports" ? 0.31 : 0.27;
    if (/fantasy/.test(m)) return 0.26;
    return 0.30;
  }

  function seededHash(str = "") {
    let h = 2166136261 >>> 0;
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function() {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function sampleStandardNormal(rng) {
    const u1 = Math.max(1e-7, rng()), u2 = rng();
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
  }

  // ── Exact count-distribution samplers (v1.4.0-quant) ───────────

  function samplePoisson(rng, lam) {
    lam=Number(lam);
    if (!Number.isFinite(lam) || lam<0 || lam>100000) throw new RangeError("Poisson mean must be 0..100000");
    if(lam===0) return 0;
    const pieces=Math.ceil(lam/20), rate=lam/pieces;
    let total=0;
    for(let i=0;i<pieces;i++) { const limit=Math.exp(-rate); let p=1,k=0; do { k++; p*=rng(); } while(p>limit); total+=k-1; }
    return total;
  }
  function sampleGamma(rng, shape, scale) {
    const a = Math.max(1e-6, Number(shape) || 1e-6);
    const s = Math.max(1e-9, Number(scale) || 1e-9);
    if (a < 1) {
      const u = Math.max(1e-12, rng());
      return sampleGamma(rng, a + 1, s) * Math.pow(u, 1 / a);
    }
    const d = a - 1 / 3;
    const c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v;
      do {
        x = sampleStandardNormal(rng);
        v = 1 + c * x;
      } while (v <= 0);
      v = v * v * v;
      const u = Math.max(1e-12, rng());
      if (u < 1 - 0.0331 * x * x * x * x) return d * v * s;
      if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v * s;
    }
  }

  function sampleNegBin(rng, mu, variance) {
    const m = Math.max(1e-4, Number(mu) || 1e-4);
    const v = Math.max(m * 1.15, Number(variance) || m * 1.25);
    const r = Math.max(0.05, (m * m) / (v - m));
    const theta = (v - m) / m;
    const lam = sampleGamma(rng, r, theta);
    return samplePoisson(rng, lam);
  }

  function poissonBinomialPMF(probs = []) {
    const n = probs.length;
    const dp = new Float64Array(n + 1);
    dp[0] = 1.0;
    for (let i = 0; i < n; i++) {
      const p = clamp(Number(probs[i]) || 0, 0.001, 0.999);
      const q = 1 - p;
      for (let k = i + 1; k >= 1; k--) {
        dp[k] = dp[k] * q + dp[k - 1] * p;
      }
      dp[0] *= q;
    }
    return dp;
  }

  /* ───────────────────────────────────────────────────────────────
   * 3. PATCHED MODELING ENGINE V1.1
   * ─────────────────────────────────────────────────────────────── */
  class LruMap {
    constructor(max) { this.max = max; this.map = new Map(); }
    get(k) { if (!this.map.has(k)) return undefined; const v = this.map.get(k); this.map.delete(k); this.map.set(k, v); return v; }
    has(k) { return this.map.has(k); }
    set(k, v) { if (this.map.has(k)) this.map.delete(k); else if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value); this.map.set(k, v); }
    clear() { this.map.clear(); }
  }
  const logGammaCache   = new LruMap(6000);
  const cdfMemoCache    = new LruMap(8000);
  const matchupSimCache = new LruMap(500);
  let _engineVersion = 1;
  const _cacheStats = { hits: 0, misses: 0 };

  const SPORT_MODELS = _SM ? _SM.SPORT_MODELS : Object.freeze({});
  const SPORT_PYTH_EXP = _SM ? _SM.SPORT_PYTH_EXP : Object.freeze({});
  const DEFAULT_LGB_TREES = _SM ? _SM.DEFAULT_LGB_TREES : [];

  const ratingStore = {
    elo: new Map(), glicko2: new Map(), processedGames: new Set(),
    calibration: _CAL.createDefaultCalibration(),
    lgbSamples: [], lgbTrees: null, xgbTrees: null, dcParams: {}, teamStats: new Map(), propTeamSignals: new Map(), playerStats: new Map(), spforgeAgg: new Map(), betBetterSrs: new Map(), standingsMap: new Map(), injuries: new Map(), teamInjuries: new Map(), lineups: new Map(), teamEfficiency: new Map(), espnPredictor: new Map(), situationalScales: { weather: 1.0, altitude: 1.0, qbInjury: 1.0 }
  };

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function sigmoid(z) { if (z > 35) return 1 - 1e-15; if (z < -35) return 1e-15; return 1 / (1 + Math.exp(-z)); }
  function clampProb(p) { return Number.isFinite(p) ? Math.min(0.9985, Math.max(0.0015, p)) : 0.5; }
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
      for (const x of xs) s += clamp(x - mid, 0, upper);
      if (s > target) loTau = mid; else hiTau = mid;
    }
    const tau = 0.5 * (loTau + hiTau);
    return xs.map(x => lo + clamp(x - tau, 0, upper));
  }
  function teamsMatchFuzzy(a, b) {
    const na = normalizeTeamKey(a), nb = normalizeTeamKey(b);
    if (!na || !nb) return false;
    return na === nb || na.includes(nb) || nb.includes(na);
  }
  function getSportHfa(sportCat) {
    return (SPORT_MODELS[sportCat] || SPORT_MODELS.other).hfaElo;
  }
  function findLastRestHours(teamName, beforeTs, gamesList = state.scores) {
    const targetMs = Number(beforeTs) > 0 ? Number(beforeTs) : Date.now();
    let bestMs = -Infinity;
    for (const g of gamesList || []) {
      if (!isGameConcluded(g)) continue;
      if (!teamsMatchFuzzy(g.homeFull || g.home, teamName) && !teamsMatchFuzzy(g.awayFull || g.away, teamName)) continue;
      const gm = Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : Date.parse(g.date || "");
      if (Number.isFinite(gm) && gm < targetMs - 6 * 3600000 && gm > bestMs) bestMs = gm;
    }
    if (!Number.isFinite(bestMs)) return 72;
    return clamp((targetMs - bestMs) / 3600000, 12, 240);
  }
  function safeLogit(p) { const c = clampProb(p); return Math.log(c / (1 - c)); }
  function erf(x) {
    const s = x < 0 ? -1 : 1, ax = Math.abs(x), t = 1 / (1 + 0.3275911 * ax);
    return s * (1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-ax * ax));
  }
  function normalCDF(x, mu = 0, sigma = 1) {
    const sig = Math.max(1e-6, Number(sigma) || 1);
    const z = (Number(x) - Number(mu)) / (sig * Math.SQRT2);
    return z > 8.5 ? 1 : (z < -8.5 ? 0 : 0.5 * (1 + erf(z)));
  }
  function probit(p) {
    const cp = clampProb(p);
    const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
    const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1, -1.328068155288572e1];
    const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416];
    const plow = 0.02425, phigh = 1 - plow;
    if (cp < plow) { const q = Math.sqrt(-2 * Math.log(cp)); return (((((c[0]*q + c[1])*q + c[2])*q + c[3])*q + c[4])*q + c[5]) / ((((d[0]*q + d[1])*q + d[2])*q + d[3])*q + 1); }
    if (cp <= phigh) { const q = cp - 0.5, r = q * q; return (((((a[0]*r + a[1])*r + a[2])*r + a[3])*r + a[4])*r + a[5]) * q / (((((b[0]*r + b[1])*r + b[2])*r + b[3])*r + b[4])*r + 1); }
    const q = Math.sqrt(-2 * Math.log(1 - cp));
    return -(((((c[0]*q + c[1])*q + c[2])*q + c[3])*q + c[4])*q + c[5]) / ((((d[0]*q + d[1])*q + d[2])*q + d[3])*q + 1);
  }
  function logGamma(z) {
    const nz = Number(z), key = nz.toFixed(8);
    if (logGammaCache.has(key)) return logGammaCache.get(key);
    if (nz <= 0 && Math.abs(nz - Math.round(nz)) < 1e-10) { logGammaCache.set(key, Infinity); return Infinity; }
    const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
    let val;
    if (nz < 0.5) val = Math.log(Math.PI) - Math.log(Math.max(1e-16, Math.abs(Math.sin(Math.PI * nz)))) - logGamma(1 - nz);
    else { const z1 = nz - 1; let x = c[0]; for (let i = 1; i < c.length; i++) x += c[i] / (z1 + i); const t = z1 + 7.5; val = 0.5 * Math.log(2 * Math.PI) + (z1 + 0.5) * Math.log(t) - t + Math.log(x); }
    logGammaCache.set(key, val); return val;
  }
  function poissonPMF(k, lambda) {
    if (k < 0 || !Number.isInteger(k)) return 0;
    const lam = Math.max(1e-6, Number(lambda) || 1e-6), lp = k * Math.log(lam) - lam - logGamma(k + 1);
    return lp < -700 ? 0 : Math.exp(lp);
  }

  function auditCountCDF(k, mean, variance = null) {
    if (Number(k) === Infinity) return 1;
    if (!Number.isFinite(Number(k))) throw new TypeError("Finite count threshold required");
    k = Math.floor(Number(k));
    if (k < 0) return 0;
    mean = Number(mean);
    if (!Number.isFinite(mean) || mean < 0) throw new TypeError("Nonnegative finite mean required");
    if (mean === 0) return 1;
    if (k > 100000) throw new RangeError("Count CDF threshold exceeds supported computational limit");
    let sum = 0, correction = 0;
    for (let i = 0; i <= k; i++) {
      const term = variance === null ? poissonPMF(i, mean) : negBinPMF(i, mean, variance);
      const y = term - correction, next = sum + y;
      correction = (next - sum) - y; sum = next;
    }
    return clamp(sum, 0, 1);
  }
  function poissonCDF(k, lambda) { return auditCountCDF(k, lambda); }
  function negBinPMF(k, mu, variance) {
    if (k < 0 || !Number.isInteger(k)) return 0;
    const m = Math.max(1e-4, Number(mu) || 1e-4), v = Math.max(m * 1.15, Number(variance) || m * 1.25);
    const r = Math.max(0.05, (m * m) / (v - m)), p = r / (r + m);
    const lp = (logGamma(k + r) - logGamma(k + 1) - logGamma(r)) + r * Math.log(p) + k * Math.log(1 - p);
    return lp < -700 ? 0 : Math.exp(lp);
  }
  function negBinomialCDF(k, mu, variance) { return auditCountCDF(k, mu, variance); }
  function logNormalCDF(x, mu, sd) {
    if (Number(x) <= 0) return 0;
    const m = Math.max(1e-4, Number(mu) || 1e-4), v = Math.max(1e-4, Math.pow(Number(sd) || m * 0.2, 2));
    const sigma2 = Math.log(1 + v / (m * m));
    return normalCDF(Math.log(Number(x)), Math.log(m) - 0.5 * sigma2, Math.sqrt(sigma2));
  }

  const PROP_DIST_EXPLICIT = new Map(Object.entries({
    goals: "POISSON", home_runs: "POISSON", aces: "POISSON", touchdowns: "POISSON",
    steals: "POISSON", blocks: "POISSON", threes: "POISSON", hits: "POISSON", rbis: "POISSON", strikeouts: "POISSON",
    dunks: "POISSON", fg_made: "POISSON_BINOMIAL", two_pt_made: "POISSON_BINOMIAL",
    quarters_3pt: "POISSON_BINOMIAL", quarters_5pt: "POISSON_BINOMIAL",
    assists: "NEGBIN", rebounds: "NEGBIN", shots_on_goal: "NEGBIN", shots_on_target: "NEGBIN",
    saves: "NEGBIN", receptions: "NEGBIN", total_bases: "NEGBIN", tackles: "NEGBIN", clearances: "NEGBIN",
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

  function computePropOverUnderProb({ line, projection, sd, market, sport = "", distOverride = "AUTO", rSpecific = null }) {
    const safeLine = Number.isFinite(Number(line)) ? Number(line) : 0;
    const safeProj = Number.isFinite(Number(projection)) ? Math.max(0.01, Number(projection)) : Math.max(0.01, safeLine);
    const dist = selectPropDistribution(market, distOverride, safeProj, sport);
    const safeSd = Number.isFinite(Number(sd)) && Number(sd) > 0 ? Number(sd) : Math.max(0.5, Math.abs(safeLine) * 0.16);
    const rTag = Number.isFinite(Number(rSpecific)) && Number(rSpecific) > 0 ? Number(rSpecific).toFixed(3) : "";
    const marketTag = String(market || "").trim().toLowerCase();
    const memoKey = `${dist}|${marketTag}|${sport}|${safeLine.toFixed(4)}|${safeProj.toFixed(4)}|${safeSd.toFixed(4)}|${rTag}`;
    if (cdfMemoCache.has(memoKey)) return cdfMemoCache.get(memoKey);

    let overProb, pushProb = 0;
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
    } else if (dist === "POISSON") {
      if (isWholeLine) { const kInt = Math.round(safeLine); pushProb = poissonPMF(kInt, safeProj); overProb = Math.max(0, 1 - poissonCDF(kInt, safeProj)) / Math.max(1e-6, 1 - pushProb); }
      else overProb = 1 - poissonCDF(kFloor, safeProj);
    } else if (dist === "NEGBIN") {
      const spfR = Number(rSpecific);
      const varNB = (Number.isFinite(spfR) && spfR > 0 && safeProj > 0) ? Math.max(safeProj * 1.12, safeProj + (safeProj * safeProj) / spfR) : Math.max(safeProj * 1.2, safeSd * safeSd);
      if (isWholeLine) { const kInt = Math.round(safeLine); pushProb = negBinPMF(kInt, safeProj, varNB); overProb = Math.max(0, 1 - negBinomialCDF(kInt, safeProj, varNB)) / Math.max(1e-6, 1 - pushProb); }
      else overProb = 1 - negBinomialCDF(kFloor, safeProj, varNB);
    } else if (dist === "LOGNORMAL") overProb = 1 - logNormalCDF(safeLine, safeProj, safeSd);
    else overProb = 1 - normalCDF(safeLine, safeProj, safeSd);

    const clampedOver = clampProb(overProb), underProb = clampProb(1 - clampedOver);
    const equation = dist === "POISSON_BINOMIAL" ? `P(X > ${safeLine}) via Poisson-Binomial(μ=${safeProj.toFixed(2)})`
      : dist === "POISSON" ? `P(X > ${safeLine}) via Poisson(λ=${safeProj.toFixed(2)})`
      : dist === "NEGBIN" ? `P(X > ${safeLine}) via NegBin(μ=${safeProj.toFixed(2)}, σ=${safeSd.toFixed(2)})`
      : dist === "LOGNORMAL" ? `1 - Φ_LN(${safeLine}; μ=${safeProj.toFixed(2)}, σ=${safeSd.toFixed(2)})`
      : `1 - Φ((${safeLine} - ${safeProj.toFixed(2)}) / ${safeSd.toFixed(2)})`;
    const res = { dist, overProb: clampedOver, underProb, pushProb: Number(pushProb.toFixed(4)), equation };
    cdfMemoCache.set(memoKey, res);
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

  function bayesianPropShrinkage({ line, profile, sport, market }) {
    const kappa = SPORT_BAYES_KAPPA[sport] || 4.5;
    if (!profile || profile.count < 1) {
      return { bayesMean: line, priorWeight: 1.0, obsWeight: 0.0 };
    }
    const recent = Array.isArray(profile.recentVals) && profile.recentVals.length ? profile.recentVals : [];
    const ewma = recent.length >= 2 ? computeEwmaMean(recent, 0.25) : profile.avg;
    const obsMean = recent.length ? (0.65 * ewma + 0.35 * profile.avg) : profile.avg;
    const nEff = Math.min(24, Math.max(profile.count, recent.length));
    const obsWeight = nEff / (nEff + kappa);
    const bayesMean = obsWeight * obsMean + (1 - obsWeight) * line;
    return { bayesMean, priorWeight: 1 - obsWeight, obsWeight };
  }

  function runMcmcPropPosterior({ line, bayesMean, sd, dist = "NORMAL", recentVals = [], sport = "", seedKey = "" }) {
    if (dist === "POISSON_BINOMIAL") {
      const analytic = computePropOverUnderProb({ line, projection: bayesMean, sd, market: "", sport, distOverride: dist });
      return { postMean: bayesMean, ciLow: bayesMean - sd, ciHigh: bayesMean + sd, mcmcOverProb: analytic.overProb, rHat: null, converged: false, disabledReason: "Poisson-binomial posterior requires explicit trial likelihood" };
    }
    const priorMean = Math.max(0.05, bayesMean);
    const priorSd = Math.max(0.5, sd * 1.5);
    const obs = Array.isArray(recentVals) && recentVals.length ? recentVals.slice(-12) : [bayesMean];
    const obsSd = Math.max(0.35, sd);
    const stepSd = Math.max(0.15, obsSd * 0.35);
    const isDiscrete = dist === "POISSON" || dist === "NEGBIN" || dist === "POISSON_BINOMIAL";
    const isWholeLine = Math.abs(Number(line) - Math.round(Number(line))) < 1e-9;

    const runChain = (initTheta, salt) => {
      const rng = mulberry32(seededHash(seedKey + salt));
      let theta = Math.max(0.05, initTheta);
      const obsVar = Math.max(0.15, obsSd * obsSd);
      const logPost = (th) => {
        if (th <= 0 && !/k\/d/i.test(seedKey)) return -1e9;
        const safeTh = Math.max(0.05, th);
        let lp = -0.5 * Math.pow((th - priorMean) / priorSd, 2);
        for (let i = 0; i < obs.length; i++) {
          const y = Math.max(0, obs[i]);
          if (dist === "POISSON" || dist === "POISSON_BINOMIAL") {
            const k = Math.round(y);
            lp += k * Math.log(safeTh) - safeTh - logGamma(k + 1);
          } else if (dist === "NEGBIN") {
            const k = Math.round(y);
            const vNB = Math.max(safeTh * 1.15, obsVar);
            const rNB = Math.max(0.05, (safeTh * safeTh) / (vNB - safeTh));
            const pNB = rNB / (rNB + safeTh);
            lp += (logGamma(k + rNB) - logGamma(k + 1) - logGamma(rNB)) + rNB * Math.log(pNB) + k * Math.log(1 - pNB);
          } else if (dist === "LOGNORMAL") {
            const yPos = Math.max(0.05, y);
            const sig2 = Math.log(1 + obsVar / (safeTh * safeTh));
            const muL = Math.log(safeTh) - 0.5 * sig2;
            lp -= 0.5 * Math.pow(Math.log(yPos) - muL, 2) / sig2 + Math.log(yPos) + 0.5 * Math.log(sig2);
          } else {
            lp -= 0.5 * Math.pow((obs[i] - th) / obsSd, 2);
          }
        }
        return lp;
      };
      let curLp = logPost(theta), overHits = 0, pushHits = 0;
      const draws = [];
      for (let s = 0; s < 240; s++) {
        const propTh = theta + sampleStandardNormal(rng) * stepSd;
        const propLp = logPost(propTh);
        if (Math.log(Math.max(1e-9, rng())) < propLp - curLp) { theta = propTh; curLp = propLp; }
        if (s >= 80) {
          draws.push(theta);
          const safeTh = Math.max(0.05, theta);
          let yDraw;
          if (dist === "POISSON") yDraw = samplePoisson(rng, safeTh);
          else if (dist === "NEGBIN") yDraw = sampleNegBin(rng, safeTh, obsSd * obsSd);
          else if (dist === "LOGNORMAL") {
            const sig2 = Math.log(1 + (obsSd * obsSd) / (safeTh * safeTh));
            yDraw = Math.exp(Math.log(safeTh) - 0.5 * sig2 + sampleStandardNormal(rng) * Math.sqrt(sig2));
          } else yDraw = theta + sampleStandardNormal(rng) * obsSd;
          if (yDraw > line) overHits++;
          else if (isDiscrete && isWholeLine && yDraw === Math.round(Number(line))) pushHits++;
        }
      }
      return { draws, overHits, pushHits };
    };

    const c1 = runChain(bayesMean * 0.85, "|mcmc1");
    const c2 = runChain(bayesMean * 1.15, "|mcmc2");
    const n = c1.draws.length;
    const m1 = c1.draws.reduce((a, b) => a + b, 0) / n;
    const m2 = c2.draws.reduce((a, b) => a + b, 0) / n;
    const grandMean = 0.5 * (m1 + m2);
    const B = n * (Math.pow(m1 - grandMean, 2) + Math.pow(m2 - grandMean, 2));
    const w1 = c1.draws.reduce((a, b) => a + Math.pow(b - m1, 2), 0) / Math.max(1, n - 1);
    const w2 = c2.draws.reduce((a, b) => a + Math.pow(b - m2, 2), 0) / Math.max(1, n - 1);
    const W = Math.max(1e-8, 0.5 * (w1 + w2));
    const rHat = Number(Math.sqrt((((n - 1) / n) * W + (1 / n) * B) / W).toFixed(3));
    const converged = rHat <= 1.1;
    if (!converged) logMath(`[MCMC] rHat=${rHat} for ${seedKey} — chains may not have converged`, "warn");
    const draws = [...c1.draws, ...c2.draws].sort((a, b) => a - b);
    return {
      postMean: grandMean,
      ciLow: draws[Math.floor(draws.length * 0.05)] ?? bayesMean,
      ciHigh: draws[Math.floor(draws.length * 0.95)] ?? bayesMean,
      mcmcOverProb: clampProb((c1.overHits + c2.overHits) / Math.max(1, (2 * n) - (c1.pushHits + c2.pushHits))),
      rHat,
      converged
    };
  }

  function runPropMonteCarlo({ line, projection, sd, sport, dist, market = "", seedKey, trials = 500 }) {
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
        y = sampleNegBin(rng, safeMean, safeSd * safeSd);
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
    return { mcOverProb: clampProb(overCount / denom), mcMean: sumY / trials, mcPushProb: Number((pushCount / trials).toFixed(4)) };
  }

  function choleskyDecompose(A, n) {
    const L = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        let sum = A[i * n + j];
        for (let k = 0; k < j; k++) sum -= L[i * n + k] * L[j * n + k];
        if (i === j) {
          L[i * n + j] = Math.sqrt(Math.max(1e-8, sum));
        } else {
          L[i * n + j] = sum / Math.max(1e-8, L[j * n + j]);
        }
      }
    }
    return L;
  }


  function regIncompleteBeta(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    if (x > (a + 1) / (a + b + 2)) return 1 - regIncompleteBeta(1 - x, b, a);
    const lbeta = logGamma(a) + logGamma(b) - logGamma(a + b);
    const front = Math.exp(Math.log(x) * a + Math.log(1 - x) * b - lbeta) / a;
    let c = 1, d = 1 - (a + b) * x / (a + 1);
    if (Math.abs(d) < 1e-30) d = 1e-30;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 120; m++) {
      let m2 = 2 * m;
      let aa = m * (b - m) * x / ((a + m2 - 1) * (a + m2));
      d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30;
      c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30;
      d = 1 / d; h *= d * c;
      aa = -(a + m) * (a + b + m) * x / ((a + m2) * (a + m2 + 1));
      d = 1 + aa * d; if (Math.abs(d) < 1e-30) d = 1e-30;
      c = 1 + aa / c; if (Math.abs(c) < 1e-30) c = 1e-30;
      d = 1 / d;
      const delta = d * c;
      h *= delta;
      if (Math.abs(delta - 1) < 1e-11) break;
    }
    return clamp(front * h, 0, 1);
  }

  function studentTCDF(x, nu) {
    const ib = regIncompleteBeta(nu / (nu + x * x), 0.5 * nu, 0.5);
    return x >= 0 ? 1 - 0.5 * ib : 0.5 * ib;
  }

  function studentTQuantile(p, nu) {
    const cp = clampProb(p);
    if (Math.abs(cp - 0.5) < 1e-12) return 0;
    let lo = -100, hi = 100;
    for (let i = 0; i < 64; i++) {
      const mid = 0.5 * (lo + hi);
      if (studentTCDF(mid, nu) < cp) lo = mid; else hi = mid;
      if (hi - lo < 1e-9) break;
    }
    return 0.5 * (lo + hi);
  }

  function simulateCorrelatedPropsCopula(legs = [], {trials = 2000, df = 6, seedKey = "copula"} = {}) {
    if (!Array.isArray(legs)) throw new TypeError("legs must be an array");
    trials = Math.floor(Number(trials));
    if (!Number.isFinite(trials) || trials < 100 || trials > 100000) throw new RangeError("trials must be 100..100000");
    const m = legs.length;
    if (m > 64) throw new RangeError("At most 64 copula legs supported");
    if (!m) return {jointWinProb:0, independentProb:0, copulaLiftPct:0, legWinProbs:[], minEigBefore:1};
    const probs = legs.map(l => {
      if (!l || l.line === null || l.line === "" || !Number.isFinite(Number(l.line)) || l.projection === null || l.projection === "" || !Number.isFinite(Number(l.projection))) throw new TypeError("Each leg needs a real line and projection");
      const res = computePropOverUnderProb({line:Number(l.line), projection:Number(l.projection), sd:l.sd, market:l.market || "", sport:l.sport || "", distOverride:l.dist || "AUTO", rSpecific:l.rSpecific});
      // Joint win means every leg wins outright; pushes are not wins.
      return (String(l.side || "OVER").toUpperCase() === "UNDER" ? res.underProb : res.overProb) * (1 - res.pushProb);
    });
    const R = new Float64Array(m*m);
    let empiricalPairs = 0, totalPairs = 0;
    for (let i=0;i<m;i++) {
      R[i*m+i]=1;
      for(let j=i+1;j<m;j++) {
        const a=legs[i], b=legs[j];
        const sameGame = a.gameId && a.gameId === b.gameId;
        const samePlayer = canonicalPlayerKey(a.player) && canonicalPlayerKey(a.player) === canonicalPlayerKey(b.player);
        let rho = sameGame ? (samePlayer ? 0.55 : (a.team && a.team === b.team ? 0.18 : 0.08)) : 0;
        if(sameGame && samePlayer && normalizePlayerStatKey(a.market,a.sport) === normalizePlayerStatKey(b.market,b.sport)) {
          rho=0.9999;
        } else if (sameGame && _PC?.estimateEmpiricalLegCorrelation) {
          const emp = _PC.estimateEmpiricalLegCorrelation(a, b, {
            ratingStore, canonicalPlayerKey, normalizePlayerStatKey, structuralPrior: rho
          });
          rho = emp.rho;
          if (emp.empirical) empiricalPairs++;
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
      copulaFamily, df: nu, requestedDf:df, correlationSource: empiricalPairs > 0 ? "EMPIRICAL_SHRINKAGE" : "HEURISTIC_NOT_FITTED", empiricalPairs, totalPairs, settlement:"ALL_LEGS_OUTRIGHT_WIN", standardError:Math.sqrt(jointWinProb*(1-jointWinProb)/trials)};
  }
  function getEloState(teamKey) { if (!ratingStore.elo.has(teamKey)) ratingStore.elo.set(teamKey, 1500); return ratingStore.elo.get(teamKey); }
  function getGlicko2State(teamKey) { if (!ratingStore.glicko2.has(teamKey)) ratingStore.glicko2.set(teamKey, { r: 1500, rd: 220, vol: 0.06 }); return ratingStore.glicko2.get(teamKey); }
  function glicko2Step(player, opp, score) { return _ML.glicko2Step(player, opp, score); }
  function evalLgbTree(node, feats) { return _ML.evalLgbTree(node, feats); }
  function trainXGBoostModel(samples = [], nEstimators = 18, lr = 0.14, lambdaReg = 1.5, alphaReg = 0.25, gamma = 0.02, valSamples = null) { return _ML.trainXGBoostModel(samples, nEstimators, lr, lambdaReg, alphaReg, gamma, valSamples); }
  function trainLightGBMModel(samples = [], nEstimators = 16, lr = 0.16, lambdaReg = 1.2, valSamples = null) { return _ML.trainLightGBMModel(samples, nEstimators, lr, lambdaReg, valSamples); }
  function fitDixonColesForSport(sportCat, games = state.scores) { return _ML.fitDixonColesForSport(sportCat, games, { ratingStore, canonicalTeamKey, normalizeTeamKey, isGameConcluded, getLeagueScoringBaseline }); }

  function computePlayerCompositeValue(entry) {
    const st = entry?.stats || {};
    const g = (k) => Number(st[k]?.avg) || 0;
    const sp = String(entry?.sport || "other").toLowerCase();
    if (sp === "basketball") {
      return g("points") + g("rebounds") * 0.45 + g("assists") * 0.65 + g("steals") * 0.9 + g("blocks") * 0.85 + g("threes") * 0.35 - g("turnovers") * 0.5;
    }
    if (sp === "football") {
      return g("passing_yards") * 0.04 + g("passing_tds") * 2.2 + g("rushing_yards") * 0.1 + g("receiving_yards") * 0.1 + g("receptions") * 0.45 + g("points") * 0.5;
    }
    if (sp === "hockey") {
      return g("goals") * 2.2 + g("assists") * 1.4 + g("shots_on_goal") * 0.35 + g("saves") * 0.08 + g("points") * 1.2;
    }
    if (sp === "baseball") {
      return g("hits") * 1.1 + g("home_runs") * 2.4 + g("total_bases") * 0.6 + g("strikeouts") * 0.35 + g("points") * 0.4;
    }
    if (sp === "soccer") {
      return g("goals") * 2.5 + g("assists") * 1.6 + g("shots_on_target") * 0.55 + g("saves") * 0.25 + g("points") * 0.8;
    }
    if (sp === "tennis") {
      return g("aces") * 0.35 + g("winners") * 0.25 + g("break_points") * 0.8 + g("first_serve_pct") * 0.05 - g("double_faults") * 0.4 + g("points") * 0.15;
    }
    if (sp === "mma" || sp === "boxing") {
      return g("significant_strikes") * 0.12 + g("landed_punches") * 0.1 + g("takedowns") * 1.4 + g("knockdowns") * 2.5 + g("control_time") * 0.25 + g("points") * 0.2;
    }
    if (sp === "golf") {
      return g("birdies") * 1.1 + g("eagles") * 2.5 + g("strokes_gained") * 1.8 + g("gir_pct") * 0.04 + g("driving_distance") * 0.01;
    }
    if (sp === "racing") {
      const fin = g("avg_finish");
      return (fin > 0 ? Math.max(0, 22 - fin) * 0.35 : 0) + g("laps_led") * 0.12 + g("fastest_laps") * 1.2 + g("positions_gained") * 0.45;
    }
    if (sp === "esports") {
      return g("kills") * 0.8 + g("assists") * 0.45 + g("cs_per_min") * 0.3 + g("acs") * 0.02 - g("deaths") * 0.5 + g("points") * 0.3;
    }
    return g("points") + g("goals") + g("assists") * 0.6;
  }
  function rebuildSpforgeAgg() {
    const agg = new Map();
    for (const entry of ratingStore.playerStats.values()) {
      const sport = String(entry.sport || "other").toLowerCase();
      const val = computePlayerCompositeValue(entry);
      if (!Number.isFinite(val) || val <= 0) continue;
      const keys = new Set();
      const tk = canonicalTeamKey(entry.team || "");
      const pk = canonicalPlayerKey(entry.player || "");
      if (tk) keys.add(`${sport}|${tk}`);
      if (pk && (/^(tennis|mma|boxing|golf|racing|esports)$/.test(sport) || !tk)) keys.add(`${sport}|p:${pk}`);
      for (const key of keys) {
        const acc = agg.get(key) || { sum: 0, n: 0 };
        acc.sum += val; acc.n += 1; agg.set(key, acc);
      }
    }
    ratingStore.spforgeAgg = new Map();
    for (const [k, { sum, n }] of agg) if (n > 0) ratingStore.spforgeAgg.set(k, sum / n);
  }
  function getSpforgeTeamAggAdjustment(sportCat, awayName, homeName) {
    const lookup = (name) => {
      const tk = canonicalTeamKey(name);
      const pk = canonicalPlayerKey(name);
      return ratingStore.spforgeAgg.get(`${sportCat}|${tk}`) ?? ratingStore.spforgeAgg.get(`${sportCat}|p:${pk}`);
    };
    const aVal = lookup(awayName);
    const hVal = lookup(homeName);
    if (aVal === undefined && hVal === undefined) return 0;
    const scaleMap = {
      basketball: 0.10, football: 0.05, soccer: 0.04, hockey: 0.12, baseball: 0.12,
      tennis: 0.14, mma: 0.15, boxing: 0.15, golf: 0.18, racing: 0.16, esports: 0.14
    };
    const maxMap = {
      basketball: 2.5, football: 2.2, soccer: 0.38, hockey: 0.65, baseball: 0.65,
      tennis: 0.60, mma: 0.85, boxing: 0.85, golf: 0.90, racing: 0.75, esports: 0.60
    };
    const scale = scaleMap[sportCat] || 0.12;
    const maxAdj = maxMap[sportCat] || 1.2;
    return Math.max(-maxAdj, Math.min(maxAdj, ((hVal || 0) - (aVal || 0)) * scale));
  }

  function predictLightGBM(feats) {
    let margin = ratingStore.lgbTrees ? 0 : 0.08; for (const t of (ratingStore.lgbTrees || DEFAULT_LGB_TREES)) margin += evalLgbTree(t, feats);
    return clampProb(1 / (1 + Math.exp(-margin)));
  }
  function predictXGBoost(feats) {
    let margin = ratingStore.xgbTrees ? 0 : 0.06; for (const t of (ratingStore.xgbTrees || DEFAULT_LGB_TREES)) margin += evalLgbTree(t, feats);
    return clampProb(1 / (1 + Math.exp(-margin)));
  }

  function getEmpiricalWeights() {
    const cE = ratingStore.calibration.elo, cG = ratingStore.calibration.glicko2, cL = ratingStore.calibration.lightgbm;
    if (cE.count < 3 || cG.count < 3 || cL.count < 3) return { wElo: 0.30, wGlicko: 0.38, wLgb: 0.32, sampleCount: Math.min(cE.count, cG.count, cL.count) };
    const temp = 0.5, sE = Math.exp(-(cE.logLossSum / cE.count) / temp), sG = Math.exp(-(cG.logLossSum / cG.count) / temp), sL = Math.exp(-(cL.logLossSum / cL.count) / temp);
    const sum = sE + sG + sL;
    return { wElo: sE / sum, wGlicko: sG / sum, wLgb: sL / sum, sampleCount: cE.count };
  }

  const SPORT_AVG_SCORE = { basketball: 113.5, football: 22.8, baseball: 4.45, hockey: 3.05, soccer: 1.35, tennis: 1.5, mma: 28.5, boxing: 115.0, golf: 70.3, racing: 10.0, esports: 1.5, other: 10.5 };
  function getOuterBlendWeights(sportCat, mktEmbedded) {
    let wBase = 0.34, wRating = 0.38, wSport = 0.28;
    if (mktEmbedded) { const shift = wSport * 0.45; wSport -= shift; wRating += shift; }
    const sum = wBase + wRating + wSport;
    return { wBase: wBase / sum, wRating: wRating / sum, wSport: wSport / sum };
  }
  function resolveLeagueStatsAvg(sportCat = "other", leagueCode = "", staticAvg = 10.0) {
    const sc = String(sportCat || "other").toLowerCase();
    const lgLow = String(leagueCode || "").toLowerCase();
    const lsMap = state.leagueStats;
    if (lsMap && typeof lsMap === "object") {
      const candidate = lsMap[`${sc}:${lgLow}`] || Object.entries(lsMap).find(([k]) => k.startsWith(`${sc}:`))?.[1];
      const cats = Array.isArray(candidate?.categories) ? candidate.categories : [];
      const scoringVals = [];
      for (const cat of cats) {
        const cName = String(cat?.name || cat?.displayName || "").toLowerCase();
        if (!/(point|score|goal|run|offen)/.test(cName)) continue;
        const leaders = Array.isArray(cat?.leaders) ? cat.leaders : [];
        for (const ld of leaders.slice(0, 8)) {
          const v = Number(ld?.value);
          if (Number.isFinite(v) && v >= staticAvg * 0.72 && v <= staticAvg * 1.32) scoringVals.push(v);
        }
      }
      if (scoringVals.length >= 3) {
        const mean = scoringVals.reduce((a, b) => a + b, 0) / scoringVals.length;
        return Number((0.70 * staticAvg + 0.30 * mean).toFixed(2));
      }
    }
    const stRows = (state.standings || []).filter(r => {
      const gCnt = Number.isFinite(Number(r?.games))
        ? Number(r.games)
        : (Number(r?.wins || 0) + Number(r?.losses || 0) + Number(r?.ties || 0));
      return String(r?.sport || "").toLowerCase() === sc &&
        (!lgLow || String(r?.league || "").toLowerCase() === lgLow) &&
        gCnt >= 4 && Number.isFinite(Number(r?.pf)) && Number(r.pf) > 0;
    });
    if (stRows.length >= 6) {
      const pfAvg = stRows.reduce((s, r) => s + Number(r.pf), 0) / stRows.length;
      if (pfAvg >= staticAvg * 0.75 && pfAvg <= staticAvg * 1.25) {
        return Number((0.72 * staticAvg + 0.28 * pfAvg).toFixed(2));
      }
    }
    return staticAvg;
  }

  function getLeagueScoringBaseline(sportCat = "other", leagueCode = "") {
    const sc = String(sportCat || "other").toLowerCase(), lg = String(leagueCode || "").toUpperCase();
    let base;
    if (sc === "basketball") {
      if (lg === "WNBA") base = { avg: 82.5, homeAdv: 2.0, marginScale: 5.5, minTeam: 52, totalSigma: 13.0 };
      else if (/EURO|ACB|BBL|NBL/.test(lg)) base = { avg: 81.5, homeAdv: 2.8, marginScale: 5.5, minTeam: 55, totalSigma: 12.5 };
      else if (/NCAAB|NCAAM|MBB|COLLEGE/.test(lg)) base = { avg: 72.5, homeAdv: 3.2, marginScale: 6.0, minTeam: 45, totalSigma: 12.5 };
      else if (/NCAAW|WBB/.test(lg)) base = { avg: 67.5, homeAdv: 2.8, marginScale: 6.0, minTeam: 40, totalSigma: 12.5 };
      else base = { avg: 113.5, homeAdv: 2.5, marginScale: 6.5, minTeam: 75, totalSigma: 14.5 };
    } else if (sc === "football") {
      if (/NCAAF|CFB|COLLEGE/.test(lg)) base = { avg: 27.5, homeAdv: 2.5, marginScale: 8.5, minTeam: 7, totalSigma: 16.5 };
      else base = { avg: 22.8, homeAdv: 2.1, marginScale: 7.5, minTeam: 6, totalSigma: 13.8 };
    } else if (sc === "baseball") base = { avg: 4.45, homeAdv: 0.22, marginScale: 1.6, minTeam: 1.5, totalSigma: 3.6 };
    else if (sc === "hockey") base = { avg: 3.05, homeAdv: 0.20, marginScale: 1.1, minTeam: 1.1, totalSigma: 2.1 };
    else if (sc === "soccer") base = { avg: 1.35, homeAdv: 0.24, marginScale: 0.75, minTeam: 0.25, totalSigma: 1.45 };
    else if (sc === "tennis") base = { avg: 1.15, homeAdv: 0.0, marginScale: 0.8, minTeam: 0, totalSigma: 1.1 };
    else if (sc === "mma") base = { avg: 28.5, homeAdv: 0.0, marginScale: 1.2, minTeam: 25, totalSigma: 2.5 };
    else if (sc === "boxing") base = { avg: 114.0, homeAdv: 0.0, marginScale: 4.0, minTeam: 100, totalSigma: 8.0 };
    else if (sc === "golf") base = { avg: 70.3, homeAdv: 0.0, marginScale: 1.8, minTeam: 62, totalSigma: 4.0 };
    else if (sc === "esports") base = { avg: 1.25, homeAdv: 0.0, marginScale: 0.7, minTeam: 0, totalSigma: 1.1 };
    else base = { avg: 10.0, homeAdv: 0.4, marginScale: 3.0, minTeam: 0, totalSigma: 8.0 };
    if (/^(basketball|football|baseball|hockey|soccer)$/.test(sc)) {
      base.avg = resolveLeagueStatsAvg(sc, lg, base.avg);
    }
    return base;
  }
  function parseRecordWinPct(recStr = "") {
    const m = String(recStr || "").match(/(\d+)\s*-\s*(\d+)(?:\s*-\s*(\d+))?/);
    if (!m) return null;
    const w = parseInt(m[1], 10), l = parseInt(m[2], 10), t = m[3] ? parseInt(m[3], 10) : 0, g = w + l + t;
    return g > 0 ? { winPct: (w + 0.5 * t + 3) / (g + 6) } : null;
  }

  /* ───────────────────────────────────────────────────────────────
   * 4. PLAYER STATS STORE & ESPN API PARSERS
   * ─────────────────────────────────────────────────────────────── */
  function canonicalPlayerKey(name = "") { return String(name || "").toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "").replace(/[^a-z0-9]/g, ""); }
  function normalizePlayerStatKey(rawLabel = "", sportCat = "") {
    const s = String(rawLabel || "").trim().toLowerCase(), sc = String(sportCat || "").toLowerCase();
    if (!s) return "";
    if (/points\s*\+\s*rebounds\s*\+\s*assists|\bpra\b|pts\+?rebs?\+?asts?/.test(s)) return "pra";
    if (/pts\+?rebs?|points\s*[+&]\s*rebounds/.test(s)) return "pts_rebs";
    if (/pts\+?asts?|points\s*[+&]\s*assists/.test(s)) return "pts_asts";
    if (/rebs?\+?asts?|rebounds\s*[+&]\s*assists/.test(s)) return "rebs_asts";
    if (/blks?\+?stls?|blocks\s*[+&]\s*steals/.test(s)) return "blks_stls";
    if (/goal\s*[+&]\s*assist/.test(s)) return "goal_assist";
    if (/rush\s*[+&]\s*rec\s*yards/.test(s)) return "rush_rec_yards";
    if (/^pts$|pointspergame|avgpoints|\bpoints\b/.test(s)) return "points";
    if (/^reb$|reboundspergame|avgrebounds|totalrebounds|\brebounds\b/.test(s)) return "rebounds";
    if (/^ast$|assistspergame|avgassists|\bassists\b/.test(s)) return "assists";
    if (/^3pt$|^3pm$|three\s*-?point|3-pt|3-point|\bthrees\b/.test(s)) return "threes";
    if (/^blk$|blocked\s*shots|\bblocks\b/.test(s)) return "blocks";
    if (/^stl$|\bsteals\b/.test(s)) return "steals";
    if (/^to$|turnovers/.test(s)) return "turnovers";
    if (/passingyards|passing\s*yards|pass\s*yards|pass\s*yds/.test(s)) return "passing_yards";
    if (/passingtouchdowns|passing\s*tds?|pass\s*tds?/.test(s)) return "passing_tds";
    if (/rushingyards|rushing\s*yards|rush\s*yards|rush\s*yds/.test(s)) return "rushing_yards";
    if (/receivingyards|receiving\s*yards|rec\s*yards|rec\s*yds/.test(s)) return "receiving_yards";
    if (/^rec$|receptions/.test(s)) return "receptions";
    if (/^so$|^k$|strikeouts/.test(s)) return "strikeouts";
    if (/^hr$|homeruns|home\s*runs/.test(s)) return "home_runs";
    if (/^h$|hits/.test(s) && sc === "baseball") return "hits";
    if (/^tb$|total\s*bases/.test(s)) return "total_bases";
    if (/^sog$|shots\s*on\s*goal/.test(s)) return "shots_on_goal";
    if (/^sot$|shots\s*on\s*target/.test(s)) return "shots_on_target";
    if (/^sv$|saves/.test(s)) return "saves";
    if (/^g$|goals/.test(s)) return "goals";
    if (/^a$/.test(s) && (sc === "hockey" || sc === "soccer")) return "assists";
    if (/aces/.test(s)) return "aces";
    if (/double\s*faults?/.test(s)) return "double_faults";
    if (/first\s*serve/.test(s)) return "first_serve_pct";
    if (/break\s*points?/.test(s)) return "break_points";
    if (/winners/.test(s)) return "winners";
    if (/significant\s*strikes?|sig\.?\s*str/.test(s)) return "significant_strikes";
    if (/takedowns?|td/.test(s) && (sc === "mma" || sc === "boxing")) return "takedowns";
    if (/knockdowns?|kd/.test(s)) return "knockdowns";
    if (/control\s*time/.test(s)) return "control_time";
    if (/punches/.test(s)) return "landed_punches";
    if (/birdies/.test(s)) return "birdies";
    if (/eagles/.test(s)) return "eagles";
    if (/strokes?\s*gained|sg/.test(s)) return "strokes_gained";
    if (/gir|greens?\s*in\s*reg/.test(s)) return "gir_pct";
    if (/driving\s*dist/.test(s)) return "driving_distance";
    if (/avg\.?\s*finish|finish\s*pos/.test(s)) return "avg_finish";
    if (/laps?\s*led/.test(s)) return "laps_led";
    if (/fastest\s*lap/.test(s)) return "fastest_laps";
    if (/positions?\s*gained/.test(s)) return "positions_gained";
    if (/^kills?$|kills/.test(s)) return "kills";
    if (/^deaths?$|deaths/.test(s)) return "deaths";
    if (/cs\s*per\s*min|creep\s*score/.test(s)) return "cs_per_min";
    if (/acs|combat\s*score/.test(s)) return "acs";
    return s.replace(/[^a-z0-9]+/g, "_");
  }
  function parseStatNumericValue(raw) {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : NaN;
    const str = String(raw ?? "").trim();
    if (!str || str === "--" || str === "—") return NaN;
    if (/^\d+:\d{2}$/.test(str)) { const [m, s] = str.split(":").map(Number); return Number((m + s / 60).toFixed(2)); }
    if (/^\d+[-/]\d+$/.test(str)) { const f = parseFloat(str.split(/[-/]/)[0]); return Number.isFinite(f) ? f : NaN; }
    const n = parseFloat(str.replace(/[^+\-0-9.]/g, ""));
    return Number.isFinite(n) ? n : NaN;
  }

  function recordPlayerStatSample({ player, team = "", sport = "other", league = "", marketKey, value, source = "ESPN API", isSeasonAvg = false, isPrevSeason = false, gamesPlayed = null, espnAthleteId = null, espnResolved = false, sampleKey = "" }) {
    const pk = canonicalPlayerKey(player), mk = normalizePlayerStatKey(marketKey, sport), val = Number(value);
    if (!pk || !mk || !Number.isFinite(val) || val < 0) return;
    if (!ratingStore.playerStats.has(pk)) {
      ratingStore.playerStats.set(pk, {
        player: String(player).trim(), team: String(team || "").trim(),
        sport: String(sport || "other").toLowerCase(), league: String(league || "").toUpperCase(),
        espnAthleteId: espnAthleteId || null, espnResolved: Boolean(espnResolved),
        gamesPlayed: Number.isFinite(Number(gamesPlayed)) ? Number(gamesPlayed) : 0, stats: {}, lastSeen: Date.now()
      });
    }
    const entry = ratingStore.playerStats.get(pk);
    if (team && !entry.team) entry.team = String(team).trim();
    if (espnAthleteId) entry.espnAthleteId = espnAthleteId;
    if (espnResolved) entry.espnResolved = true;
    if (!isPrevSeason && Number.isFinite(Number(gamesPlayed)) && Number(gamesPlayed) > 0) entry.gamesPlayed = Number(gamesPlayed);
    else if (isPrevSeason && !entry.gamesPlayed && Number.isFinite(Number(gamesPlayed)) && Number(gamesPlayed) > 0) entry.gamesPlayed = Number(gamesPlayed);
    if (!entry.stats[mk]) entry.stats[mk] = { sum: 0, sumSq: 0, count: 0, avg: 0, sd: 0, curSeasonAvg: null, lastSeasonAvg: null, rSpecific: null, recentVals: [], keyedVals: {}, source, seenKeys: [] };
    const st = entry.stats[mk];
    if (isSeasonAvg && !sampleKey) sampleKey = `season-summary|${isPrevSeason ? "previous" : "current"}`;
    if (sampleKey) { if (st.seenKeys.includes(sampleKey)) return; st.seenKeys.push(sampleKey); if (st.seenKeys.length > 80) st.seenKeys.shift(); }
    if (isSeasonAvg) {
      if (isPrevSeason) st.lastSeasonAvg = Number(val.toFixed(2)); else st.curSeasonAvg = Number(val.toFixed(2));
      const w = isPrevSeason ? 1 : (st.count === 0 ? 4 : 3);
      st.sum += val * w; st.sumSq += (val * val) * w; st.count += w;
    } else {
      st.sum += val; st.sumSq += val * val; st.count += 1;
      st.recentVals.push(val); if (st.recentVals.length > 24) st.recentVals.shift();
      if (sampleKey && !isSeasonAvg && !String(sampleKey).startsWith("season-summary")) {
        const parts = String(sampleKey).split("|");
        const evKey = (parts[0] === "gl" && parts.length >= 3) ? parts[2] : parts[0];
        if (evKey) { st.keyedVals = st.keyedVals || {}; st.keyedVals[evKey] = val; }
      }
      if (!isPrevSeason && (!entry.gamesPlayed || entry.gamesPlayed < st.recentVals.length)) entry.gamesPlayed = st.recentVals.length;
    }
    const mean = st.sum / st.count;
    st.avg = Number(mean.toFixed(2));
    st.sd = Number(Math.sqrt(Math.max(0, (st.sumSq / st.count) - (mean * mean))).toFixed(2));
    if (st.recentVals.length >= 3 && mean > 0.05) {
      const nR = st.recentVals.length, rMean = st.recentVals.reduce((a, b) => a + b, 0) / nR;
      const rVar = st.recentVals.reduce((a, b) => a + Math.pow(b - rMean, 2), 0) / Math.max(1, nR - 1);
      const effVar = Math.max(rMean * 1.12, rVar);
      st.rSpecific = Number(Math.max(0.25, Math.min(80, (rMean * rMean) / Math.max(1e-4, effVar - rMean))).toFixed(3));
    }
    st.source = source; entry.lastSeen = Date.now();
  }

  function combineStatProfiles(parts = [], baseMeta = {}) {
    if (parts.some(p => !p || p.count <= 0)) return null;
    const avg = Number(parts.reduce((s, p) => s + p.avg, 0).toFixed(2));
    const sd = Number(Math.sqrt(parts.reduce((s, p) => s + p.sd * p.sd, 0)).toFixed(2));
    const count = Math.min(...parts.map(p => p.count));
    const minLen = Math.min(...parts.map(p => (p.recentVals || []).length));
    const recentVals = [];
    for (let i = 0; i < minLen; i++) {
      recentVals.push(Number(parts.reduce((s, p) => s + p.recentVals[p.recentVals.length - minLen + i], 0).toFixed(2)));
    }
    return { avg, sd, count, recentVals, source: parts[0].source, ...baseMeta };
  }

  function getPlayerStatProfile(playerName = "", marketName = "", sportCat = "") {
    const pk = canonicalPlayerKey(playerName), mk = normalizePlayerStatKey(marketName, sportCat);
    if (!pk || !mk) return null;
    const entry = ratingStore.playerStats.get(pk);
    if (!entry || !entry.stats) return null;
    const baseMeta = { team: entry.team, sport: entry.sport, league: entry.league, espnResolved: Boolean(entry.espnResolved), gamesPlayed: entry.gamesPlayed || 0, espnAthleteId: entry.espnAthleteId || null };
    if (entry.stats[mk] && entry.stats[mk].count > 0) return { ...entry.stats[mk], ...baseMeta };
    const s = entry.stats;
    if (mk === "pra") return combineStatProfiles([s.points, s.rebounds, s.assists], baseMeta);
    if (mk === "pts_rebs") return combineStatProfiles([s.points, s.rebounds], baseMeta);
    if (mk === "pts_asts") return combineStatProfiles([s.points, s.assists], baseMeta);
    if (mk === "rebs_asts") return combineStatProfiles([s.rebounds, s.assists], baseMeta);
    if (mk === "blks_stls") return combineStatProfiles([s.blocks, s.steals], baseMeta);
    if (mk === "goal_assist") return combineStatProfiles([s.goals, s.assists], baseMeta);
    if (mk === "rush_rec_yards") return combineStatProfiles([s.rushing_yards, s.receiving_yards], baseMeta);
    return null;
  }

  function getPropSignalForMatchup(awayName, homeName) {
    const aKey = canonicalTeamKey(awayName), hKey = canonicalTeamKey(homeName);
    return {
      sigA: ratingStore.propTeamSignals.get(aKey)?.ratio || 1.0,
      sigH: ratingStore.propTeamSignals.get(hKey)?.ratio || 1.0
    };
  }
  function buildTeamAndPropFeatureStore(games = state.scores, props = state.props, standings = state.standings) {
    _engineVersion++;
    ratingStore.standingsMap.clear();
    for (const st of (standings || [])) {
      if (!st || !st.sport) continue;
      const gp = (Number(st.wins) || 0) + (Number(st.losses) || 0) + (Number(st.ties) || 0);
      const wp = Number(st.winPct) > 1 ? Number(st.winPct) / 100 : Number(st.winPct);
      const rec = {
        winPct: Number.isFinite(wp) ? clampProb(wp) : 0.5,
        pf: Number(st.pf) || 0,
        pa: Number(st.pa) || 0,
        avgPf: Number(st.avgPf) || 0,
        avgPa: Number(st.avgPa) || 0,
        diff: Number(st.diff) || 0,
        games: gp,
        homeWinPct: Number.isFinite(Number(st.homeWinPct)) ? clampProb(Number(st.homeWinPct)) : null,
        awayWinPct: Number.isFinite(Number(st.awayWinPct)) ? clampProb(Number(st.awayWinPct)) : null,
        lastTenWinPct: Number.isFinite(Number(st.lastTenWinPct)) ? clampProb(Number(st.lastTenWinPct)) : null,
        streakNum: Number.isFinite(Number(st.streakNum)) ? clamp(Number(st.streakNum), -15, 15) : 0
      };
      for (const nm of [st.teamFull, st.team]) {
        const k = canonicalTeamKey(nm || "");
        if (k) ratingStore.standingsMap.set(`${st.sport}|${k}`, rec);
      }
    }
    const stats = new Map(), nowMs = Date.now();
    for (const g of games) {
      if (!g.completed) continue;
      const aNum = Number(g.awayScore), hNum = Number(g.homeScore);
      if (!Number.isFinite(aNum) || !Number.isFinite(hNum)) continue;
      const aKey = canonicalTeamKey(g.awayFull || g.away), hKey = canonicalTeamKey(g.homeFull || g.home);
      if (!aKey || !hKey) continue;
      const sport = g.sport || "other", daysAgo = g.startTimestamp > 0 ? Math.max(0, (nowMs - g.startTimestamp) / 86400000) : 7;
      const w = Math.exp(-0.005 * Math.min(180, daysAgo));
      const addSample = (tk, pf, pa) => {
        const k = `${sport}|${tk}`;
        if (!stats.has(k)) stats.set(k, { wSum: 0, wFor: 0, wAgainst: 0, games: 0, league: g.league || "" });
        const rec = stats.get(k); rec.wSum += w; rec.wFor += w * pf; rec.wAgainst += w * pa; rec.games += 1;
      };
      addSample(hKey, hNum, aNum); addSample(aKey, aNum, hNum);
    }
    ratingStore.teamStats.clear();
    for (const [k, rec] of stats.entries()) {
      const sport = k.split("|")[0], leagueAvg = getLeagueScoringBaseline(sport, rec.league || "").avg;
      const shrink = rec.games / (rec.games + 4);
      const shrunkFor = shrink * (rec.wFor / Math.max(1e-6, rec.wSum)) + (1 - shrink) * leagueAvg;
      const shrunkAgainst = shrink * (rec.wAgainst / Math.max(1e-6, rec.wSum)) + (1 - shrink) * leagueAvg;
      const gamma = (sport === "basketball" && /WNBA|NCAAB|NCAAW|MBB|WBB|COLLEGE/i.test(rec.league || "")) ? 11.5 : (SPORT_PYTH_EXP[sport] || 2.0);
      const fPow = Math.pow(Math.max(0.1, shrunkFor), gamma), aPow = Math.pow(Math.max(0.1, shrunkAgainst), gamma);
      const loR = sport === "soccer" ? 0.55 : 0.45, hiR = sport === "soccer" ? 1.75 : 2.1;
      ratingStore.teamStats.set(k, { avgFor: shrunkFor, avgAgainst: shrunkAgainst, atk: clamp(shrunkFor / leagueAvg, loR, hiR), def: clamp(shrunkAgainst / leagueAvg, loR, hiR), pyth: fPow / (fPow + aPow), games: rec.games });
    }
    ratingStore.propTeamSignals.clear();
    const propAgg = new Map();
    for (const p of (props || [])) {
      const line = Number(p.line), proj = Number(p.projection);
      if (!Number.isFinite(line) || line <= 0 || !Number.isFinite(proj)) continue;
      const ratio = clamp(proj / line, 0.85, 1.15);
      const w = Math.sqrt(Math.max(1, line));
      for (const k of [p.team ? canonicalTeamKey(p.team) : ""].filter(Boolean)) {
        const acc = propAgg.get(k) || { wSum: 0, wVal: 0 };
        acc.wVal += ratio * w; acc.wSum += w; propAgg.set(k, acc);
      }
    }
    for (const [k, acc] of propAgg) {
      ratingStore.propTeamSignals.set(k, { ratio: acc.wSum > 0 ? acc.wVal / acc.wSum : 1.0 });
    }
  }
  function getTeamFeature(sportCat, teamName, leagueCode = "") {
    const tk = `${sportCat}|${canonicalTeamKey(teamName)}`;
    const rec = ratingStore.teamStats.get(tk);
    const st = ratingStore.standingsMap.get(tk);
    const avg = leagueCode ? getLeagueScoringBaseline(sportCat, leagueCode).avg : (SPORT_AVG_SCORE[sportCat] || 10.0);
    if (rec && st && st.games >= 5 && rec.games < 8) {
      const wRec = rec.games / (rec.games + st.games * 0.45);
      const stDiffPg = st.games > 0 ? (st.diff / st.games) : 0;
      const stAtk = clamp(1 + (stDiffPg / Math.max(1, avg)) * 0.5, 0.65, 1.45);
      const stDef = clamp(1 - (stDiffPg / Math.max(1, avg)) * 0.5, 0.65, 1.45);
      return {
        avgFor: rec.avgFor,
        avgAgainst: rec.avgAgainst,
        atk: wRec * rec.atk + (1 - wRec) * stAtk,
        def: wRec * rec.def + (1 - wRec) * stDef,
        pyth: wRec * rec.pyth + (1 - wRec) * st.winPct,
        games: Math.max(rec.games, st.games),
        standingsWinPct: st.winPct
      };
    }
    if (rec) return st ? { ...rec, standingsWinPct: st.winPct } : rec;
    if (st && st.games > 0) {
      const stDiffPg = st.diff / st.games;
      return {
        avgFor: avg + stDiffPg * 0.5,
        avgAgainst: Math.max(0.5, avg - stDiffPg * 0.5),
        atk: clamp(1 + (stDiffPg / Math.max(1, avg)) * 0.5, 0.65, 1.45),
        def: clamp(1 - (stDiffPg / Math.max(1, avg)) * 0.5, 0.65, 1.45),
        pyth: st.winPct,
        games: st.games,
        standingsWinPct: st.winPct
      };
    }
    return { avgFor: avg, avgAgainst: avg, atk: 1.0, def: 1.0, pyth: 0.5, games: 0 };
  }

  function getTeamEfficiencyAdj(sportCat, homeName, awayName) {
    if (!ratingStore.teamEfficiency || !ratingStore.teamEfficiency.size) return { eloAdj: 0, logitAdj: 0 };
    const eH = ratingStore.teamEfficiency.get(`${sportCat}|${canonicalTeamKey(homeName)}`);
    const eA = ratingStore.teamEfficiency.get(`${sportCat}|${canonicalTeamKey(awayName)}`);
    if (!eH || !eA) return { eloAdj: 0, logitAdj: 0 };
    let score = 0;
    if (sportCat === "basketball") {
      if (Number.isFinite(eH.fgPct) && Number.isFinite(eA.fgPct)) score += (eH.fgPct - eA.fgPct) * 0.015;
      if (Number.isFinite(eH.threePct) && Number.isFinite(eA.threePct)) score += (eH.threePct - eA.threePct) * 0.008;
      if (Number.isFinite(eH.turnovers) && Number.isFinite(eA.turnovers)) score += (eA.turnovers - eH.turnovers) * 0.020;
      if (Number.isFinite(eH.rebounds) && Number.isFinite(eA.rebounds)) score += (eH.rebounds - eA.rebounds) * 0.010;
    } else if (sportCat === "football") {
      if (Number.isFinite(eH.yardsPerPlay) && Number.isFinite(eA.yardsPerPlay)) score += (eH.yardsPerPlay - eA.yardsPerPlay) * 0.08;
      else if (Number.isFinite(eH.totalYards) && Number.isFinite(eA.totalYards)) score += (eH.totalYards - eA.totalYards) * 0.0012;
      if (Number.isFinite(eH.turnovers) && Number.isFinite(eA.turnovers)) score += (eA.turnovers - eH.turnovers) * 0.08;
    } else if (sportCat === "hockey") {
      if (Number.isFinite(eH.shotsOnGoal) && Number.isFinite(eA.shotsOnGoal)) score += (eH.shotsOnGoal - eA.shotsOnGoal) * 0.015;
    } else if (sportCat === "soccer") {
      if (Number.isFinite(eH.shotsOnGoal) && Number.isFinite(eA.shotsOnGoal)) score += (eH.shotsOnGoal - eA.shotsOnGoal) * 0.04;
      if (Number.isFinite(eH.possessionPct) && Number.isFinite(eA.possessionPct)) score += (eH.possessionPct - eA.possessionPct) * 0.006;
    }
    const logitAdj = clamp(score, -0.22, 0.22);
    return { eloAdj: logitAdj * 95, logitAdj };
  }

  /* Betting Math */
  function parseAmericanOdds(raw, fallback = -110) {
    if (typeof raw === "string" && /\b(EVEN|PK)\b/i.test(raw)) return 100;
    const n = Number(raw);
    return (Number.isFinite(n) && n !== 0) ? n : fallback;
  }
  function impliedProb(o) {
    if (o === null || o === undefined || o === "") return null;
    const n = Number(o);
    return (!Number.isFinite(n) || n === 0) ? null : (n > 0 ? 100 / (n + 100) : Math.abs(n) / (Math.abs(n) + 100));
  }
  function decimalFromAmerican(o) {
    if (o === null || o === undefined || o === "") return null;
    const n = Number(o);
    return (!Number.isFinite(n) || n === 0) ? null : (n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n));
  }
  function probToAmerican(p) { const c = clampProb(p); return c >= 0.5 ? Math.round((-100 * c) / (1 - c)) : Math.round((100 * (1 - c)) / c); }
  function noVigMultiWay(oddsArray) {
    if (!Array.isArray(oddsArray) || !oddsArray.length) return [];
    const implied = oddsArray.map(impliedProb);
    // A missing price must never be treated as a 50/50 market.
    if (implied.some(p => !Number.isFinite(p))) return oddsArray.map(() => null);
    const raw = implied.map(ip => Math.max(1e-6, ip)), n = raw.length;
    if (n <= 1) return raw.map(clampProb);
    const overround = raw.reduce((a, b) => a + b, 0);
    if (Math.abs(overround - 1) < 1e-7) return raw.map(clampProb);
    let k = Math.max(0.5, Math.min(4.5, 1 + (overround - 1) / Math.max(0.1, Math.log(n))));
    for (let iter = 0; iter < 40; iter++) {
      let f = -1, df = 0; for (const p of raw) { const pk = Math.pow(p, k); f += pk; df += pk * Math.log(p); }
      if (Math.abs(f) < 1e-13 || Math.abs(df) < 1e-15) break;
      k = Math.max(0.05, Math.min(6.0, k - Math.max(-1.0, Math.min(1.0, f / df))));
    }
    const powered = raw.map(p => Math.pow(p, k)), sum = powered.reduce((a, b) => a + b, 0);
    return powered.map(v => clampProb(v / sum));
  }
  function noVigTwoWay(a, b) { return noVigMultiWay([a, b]); }
  function shinNoVig(oddsArray) {
    if (!Array.isArray(oddsArray) || !oddsArray.length) return [];
    const implied = oddsArray.map(impliedProb);
    if (implied.some(p => !Number.isFinite(p))) return oddsArray.map(() => null);
    const imp = implied.map(clampProb);
    const sumImp = imp.reduce((a, b) => a + b, 0);
    if (sumImp <= 1.0001) return imp.map(p => p / sumImp);
    let lo = 0, hi = 0.95;
    const f = (z) => imp.reduce((s, p) => s + (Math.sqrt(Math.max(1e-12, z * z + 4 * (1 - z) * (p * p / sumImp))) - z) / (2 * (1 - z)), 0) - 1;
    for (let i = 0; i < 32; i++) { const mid = 0.5 * (lo + hi); if (f(mid) > 0) lo = mid; else hi = mid; }
    const z = 0.5 * (lo + hi);
    const raw = imp.map(p => Math.max(1e-6, (Math.sqrt(Math.max(1e-12, z * z + 4 * (1 - z) * (p * p / sumImp))) - z) / (2 * (1 - z))));
    const tot = raw.reduce((a, b) => a + b, 0);
    return raw.map(p => clampProb(p / tot));
  }
  function blendLogitProbability(mktProb, modProb, w = state.settings.bbWeight) {
    const pM = clampProb(mktProb); if (!Number.isFinite(Number(modProb))) return pM;
    const pMod = clampProb(modProb), wt = Math.min(1, Math.max(0, Number.isFinite(Number(w)) && w !== null && w !== "" ? Number(w) : 0.65));
    return wt === 0 ? pM : (wt === 1 ? pMod : clampProb(1 / (1 + Math.exp(-((1 - wt) * safeLogit(pM) + wt * safeLogit(pMod))))));
  }
  // Convert a win probability to an expected-points share (win=1, draw=0.5, loss=0).
  function toPointsShare(winProb, drawProb) {
    const d = Number.isFinite(Number(drawProb)) ? clamp(Number(drawProb), 0, 0.9985) : 0;
    return clampProb((1 - d) * clampProb(winProb) + 0.5 * d);
  }
  function spreadCoverProb(teamSpread, sportCat, expectedMargin = 0, totalPts = null) {
    if (teamSpread === null || teamSpread === undefined || teamSpread === "") return null;
    const num = parseFloat(String(teamSpread).replace(/[^+\-0-9.]/g, ""));
    if (!Number.isFinite(num)) return null;
    const spCfg = SPORT_MODELS[sportCat] || SPORT_MODELS.other;
    const baseSigma = sportCat === "tennis" ? (Math.abs(num) <= 2.5 ? 1.35 : 4.2)
      : sportCat === "esports" ? (Math.abs(num) <= 2.5 ? 1.35 : 5.5)
      : sportCat === "mma" ? (Math.abs(num) <= 3.5 ? 2.4 : 4.5)
      : (spCfg.baseSigma || 6.0);
    let marginSigma = getCalibratedMarginSigma(sportCat, baseSigma);
    if (Number.isFinite(Number(totalPts)) && Number(totalPts) > 0 && spCfg.refTotal) {
      marginSigma = marginSigma * clamp(Math.sqrt(Number(totalPts) / spCfg.refTotal), 0.88, 1.15);
    }
    const isIntSpread = Math.abs(num - Math.round(num)) < 1e-6;
    let contProb;
    if (isIntSpread) {
      const pWin = 1 - normalCDF(-num + 0.5, expectedMargin, marginSigma);
      const pPush = Math.max(0, normalCDF(-num + 0.5, expectedMargin, marginSigma) - normalCDF(-num - 0.5, expectedMargin, marginSigma));
      contProb = pWin / Math.max(1e-6, 1 - pPush);
    } else contProb = 1 - normalCDF(-num, expectedMargin, marginSigma);
    if (sportCat !== "football" || !Array.isArray(spCfg.keyNumbers)) return clampProb(contProb);
    const keyNumbers = spCfg.keyNumbers;
    let adj = 0;
    for (const kn of keyNumbers) {
      const dist = kn.k + num; if (Math.abs(dist) > 1.0) continue;
      const density = normalCDF(kn.k + 0.5, expectedMargin, marginSigma) - normalCDF(kn.k - 0.5, expectedMargin, marginSigma);
      const refDensity = 1 / (marginSigma * Math.sqrt(2 * Math.PI));
      const weight = Math.min(1.8, Math.max(0.4, density / refDensity));
      if (dist > 1e-6) adj += 0.5 * kn.excess * weight * (1 - 0.5 * Math.min(1, dist));
      else if (dist < -1e-6) adj -= 0.5 * kn.excess * weight * (1 - 0.5 * Math.min(1, -dist));
    }
    return clampProb(contProb + adj);
  }
  function expectedValue(prob, odds) {
    const dec = decimalFromAmerican(odds);
    if (!Number.isFinite(dec)) return null;
    const p = clampProb(prob), b = dec - 1;
    return p * b - (1 - p);
  }
  function kellyFraction(prob, odds, mult = state.settings.kellyMult) {
    const dec = decimalFromAmerican(odds);
    if (!Number.isFinite(dec)) return 0;
    const b = dec - 1; if (b <= 0) return 0;
    const p = clampProb(prob); return Math.max(0, ((p * b - (1 - p)) / b) * (Number.isFinite(Number(mult)) && mult !== null && mult !== "" ? clamp(Number(mult), 0, 1) : 0.25));
  }
  function quantKellySizing(prob, odds, posteriorSd = 0.04, mult = state.settings.kellyMult) {
    const dec = decimalFromAmerican(odds);
    if (!Number.isFinite(dec)) return { kellyPct: 0, tailLossEstimate: 0 };
    const p = clampProb(prob), b = dec - 1;
    if (!Number.isFinite(b) || b <= 0) return { kellyPct: 0, tailLossEstimate: 0 };
    const fullKelly = Math.max(0, (p * b - (1 - p)) / b);
    const penalty = 1 / (1 + 8 * posteriorSd * posteriorSd);
    const kellyPct = Number(clamp(fullKelly * (Number.isFinite(Number(mult)) && mult !== null && mult !== "" ? clamp(Number(mult), 0, 1) : 0.25) * penalty * 100, 0, 8.0).toFixed(2));
    const tailLossEstimate = Number((-(kellyPct * Math.min(1, (1 - p) / 0.05))).toFixed(2));
    return { kellyPct, tailLossEstimate };
  }

  function jacobiEigenSymmetric(mat, n, maxSweeps = 24) {
    const A = new Float64Array(mat);
    const V = new Float64Array(n * n);
    for (let i = 0; i < n; i++) V[i * n + i] = 1.0;
    for (let sweep = 0; sweep < maxSweeps; sweep++) {
      let maxOff = 0;
      for (let p = 0; p < n - 1; p++) {
        for (let q = p + 1; q < n; q++) {
          const apq = A[p * n + q];
          const absApq = Math.abs(apq);
          if (absApq > maxOff) maxOff = absApq;
          if (absApq < 1e-11) continue;
          const app = A[p * n + p], aqq = A[q * n + q];
          const tau = (aqq - app) / (2 * apq);
          const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
          const c = 1 / Math.sqrt(1 + t * t), s = t * c;
          A[p * n + p] = app - t * apq;
          A[q * n + q] = aqq + t * apq;
          A[p * n + q] = 0;
          A[q * n + p] = 0;
          for (let r = 0; r < n; r++) {
            if (r === p || r === q) continue;
            const arp = A[r * n + p], arq = A[r * n + q];
            const nrp = c * arp - s * arq, nrq = s * arp + c * arq;
            A[r * n + p] = nrp; A[p * n + r] = nrp;
            A[r * n + q] = nrq; A[q * n + r] = nrq;
          }
          for (let r = 0; r < n; r++) {
            const vrp = V[p * n + r], vrq = V[q * n + r];
            V[p * n + r] = c * vrp - s * vrq;
            V[q * n + r] = s * vrp + c * vrq;
          }
        }
      }
      if (maxOff < 1e-10) break;
    }
    const values = new Float64Array(n);
    for (let i = 0; i < n; i++) values[i] = A[i * n + i];
    return { values, vectors: V };
  }

  function projectCorrelationToPSD(R, n, minEig = 1e-4) {
    if (n <= 1) return { matrix: R, minEigBefore: 1.0, projected: false };
    if (n <= 64) {
      const { values, vectors } = jacobiEigenSymmetric(R, n, 24);
      let minEigBefore = Infinity;
      for (let i = 0; i < n; i++) if (values[i] < minEigBefore) minEigBefore = values[i];
      if (minEigBefore >= minEig) {
        return { matrix: R, minEigBefore, projected: false };
      }
      const clipped = new Float64Array(n);
      for (let i = 0; i < n; i++) clipped[i] = Math.max(minEig, values[i]);
      const P = new Float64Array(n * n);
      for (let i = 0; i < n; i++) {
        for (let j = i; j < n; j++) {
          let sum = 0;
          for (let k = 0; k < n; k++) sum += vectors[k * n + i] * clipped[k] * vectors[k * n + j];
          P[i * n + j] = sum;
          P[j * n + i] = sum;
        }
      }
      // Re-normalize to unit-diagonal correlation matrix
      const invDiag = new Float64Array(n);
      for (let i = 0; i < n; i++) invDiag[i] = 1 / Math.sqrt(Math.max(1e-8, P[i * n + i]));
      for (let i = 0; i < n; i++) {
        P[i * n + i] = 1.0;
        for (let j = i + 1; j < n; j++) {
          const val = clamp(P[i * n + j] * invDiag[i] * invDiag[j], -0.999, 0.999);
          P[i * n + j] = val;
          P[j * n + i] = val;
        }
      }
      // Unit-diagonal renormalization can move the minimum eigenvalue below the
      // requested floor. Blend toward the identity to restore it exactly.
      const eigAfter = jacobiEigenSymmetric(P, n, 24);
      let minAfter = Infinity;
      for (let i = 0; i < n; i++) if (eigAfter.values[i] < minAfter) minAfter = eigAfter.values[i];
      if (minAfter < minEig) {
        const alpha = Math.min(1, Math.max(0, (minEig - minAfter) / Math.max(1e-9, 1 - minAfter)));
        for (let i = 0; i < n; i++) {
          P[i * n + i] = 1.0;
          for (let j = i + 1; j < n; j++) {
            const val = P[i * n + j] * (1 - alpha);
            P[i * n + j] = val;
            P[j * n + i] = val;
          }
        }
      }
      return { matrix: P, minEigBefore, projected: true };
    }
    // Gershgorin diagonal-dominance projection for oversized blocks (n > 64)
    let minGersh = 1.0;
    for (let i = 0; i < n; i++) {
      let offSum = 0;
      for (let j = 0; j < n; j++) if (i !== j) offSum += Math.abs(R[i * n + j]);
      if (1 - offSum < minGersh) minGersh = 1 - offSum;
    }
    if (minGersh >= minEig) return { matrix: R, minEigBefore: minGersh, projected: false };
    const alpha = (1 - minEig) / Math.max(1e-6, 1 - minGersh);
    const P = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      P[i * n + i] = 1.0;
      for (let j = i + 1; j < n; j++) {
        const val = R[i * n + j] * alpha;
        P[i * n + j] = val; P[j * n + i] = val;
      }
    }
    return { matrix: P, minEigBefore: minGersh, projected: true };
  }

  function projectCappedSimplex(z, indices, fMax, cap, outArr) {
    if (z === outArr) throw new Error("projectCappedSimplex: input and output must differ");
    let sum = 0, maxZ = 0;
    for (let k = 0; k < indices.length; k++) {
      const idx = indices[k];
      const v = clamp(z[idx], 0, fMax[idx]);
      outArr[idx] = v;
      sum += v;
      if (z[idx] > maxZ) maxZ = z[idx];
    }
    if (sum <= cap + 1e-12) return;
    let lo = 0, hi = Math.max(0, maxZ);
    for (let it = 0; it < 36; it++) {
      const mid = 0.5 * (lo + hi);
      let s = 0;
      for (let k = 0; k < indices.length; k++) {
        const idx = indices[k];
        s += clamp(z[idx] - mid, 0, fMax[idx]);
      }
      if (s > cap) lo = mid; else hi = mid;
    }
    const nu = hi;
    for (let k = 0; k < indices.length; k++) {
      const idx = indices[k];
      outArr[idx] = clamp(z[idx] - nu, 0, fMax[idx]);
    }
  }

  let _kellyOpt = null;
  function getKellyOptimizer() {
    if (_kellyOpt) return _kellyOpt;
    let mod = (typeof window !== "undefined" && window.KellyOptimizer) ? window.KellyOptimizer : ((typeof globalThis !== "undefined" && globalThis.KellyOptimizer) ? globalThis.KellyOptimizer : null);
    if (!mod && typeof require === "function") {
      try { mod = require("./kelly-optimizer.js"); } catch (_) {}
    }
    if (mod && typeof mod.createKellyOptimizer === "function") {
      _kellyOpt = mod.createKellyOptimizer({
        canonicalPlayerKey,
        canonicalTeamKey,
        projectCorrelationToPSD,
        projectCappedSimplex
      });
    }
    return _kellyOpt;
  }
  function estimateBetCorrelation(a, b) {
    const opt = getKellyOptimizer();
    return opt ? opt.estimateBetCorrelation(a, b) : 0.0;
  }
  function solvePortfolioKelly(bets = [], maxGrossExposure = 0.25, mult = state.settings.kellyMult) {
    const opt = getKellyOptimizer();
    return opt ? opt.solvePortfolioKelly(bets, maxGrossExposure, mult) : [];
  }

  /* Calibration (Prioritizes ESPN-obtained completed games) */
  function getActiveCalibrationParams(sportCat = null) {
    const pc = ratingStore.calibration?.probCal, priorTemp = 1.0;
    const nG = Math.max(0, _CAL.finiteCalibrationNumber(pc?.sampleCount, 0));
    if (!pc || nG <= 0) return { applied: true, temp: priorTemp, bias: 0.0, count: 0, sport: "global" };
    const wG = nG / (nG + 20);
    const gTempRaw = wG * _CAL.getCalibrationTemp(pc.temp, priorTemp) + (1 - wG) * priorTemp;
    const gBias = wG * _CAL.getCalibrationBias(pc.bias, 0.0);
    const spKey = sportCat ? String(sportCat).toLowerCase() : null;
    const spCal = spKey ? ratingStore.calibration.bySport?.[spKey] : null;
    const nS = spCal ? _CAL.finiteCalibrationNumber(spCal.sampleCount, 0) : 0;
    if (spCal && nS >= 12) {
      const wS = nS / (nS + 15);
      const spTemp = _CAL.getCalibrationTemp(spCal.temp, gTempRaw);
      const spBias = _CAL.getCalibrationBias(spCal.bias, gBias);
      return {
        applied: true,
        temp: Number((wS * spTemp + (1 - wS) * gTempRaw).toFixed(4)),
        bias: Number((wS * spBias + (1 - wS) * gBias).toFixed(4)),
        count: nS,
        sport: spKey
      };
    }
    return { applied: true, temp: Number(gTempRaw.toFixed(4)), bias: Number(gBias.toFixed(4)), count: nG, sport: "global" };
  }
  // Cache keys must change when injury or efficiency CONTENT changes, not only
  // when the collection size changes.
  function _cacheContentSignature() {
    const hashMap = (map, fields) => {
      if (!map || !map.size) return "0";
      let h = 2166136261 >>> 0;
      for (const [k, v] of map) {
        const s = `${k}|${fields.map(f => v?.[f] ?? "").join(",")}`;
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
      }
      return `${map.size}:${h >>> 0}`;
    };
    return `${hashMap(ratingStore.injuries, ["statusCode", "injuryType", "team", "position"])}`
      + `|${hashMap(ratingStore.teamInjuries, ["outCount", "doubtfulCount", "questionableCount", "probableCount"])}`
      + `|${hashMap(ratingStore.teamEfficiency, ["fgPct", "threePct", "turnovers", "rebounds", "yardsPerPlay", "totalYards", "shotsOnGoal", "possessionPct"])}`;
  }
  function getCalibratedMarginSigma(sportCat, staticSigma) {
    const sk = String(sportCat || "other").toLowerCase();
    const rec = ratingStore.calibration?.sigmaBySport?.[sk];
    const n = rec ? Number(rec.sampleCount) : 0;
    if (!rec || !Number.isFinite(rec.sigma) || !Number.isFinite(n) || n < 4) return staticSigma;
    const w = n / (n + 20);
    const bounded = clamp(rec.sigma, staticSigma * 0.78, staticSigma * 1.25);
    return Number((w * bounded + (1 - w) * staticSigma).toFixed(3));
  }
  function calibrateProbability(rawProb, sportCat = null) {
    const p = clampProb(rawProb), cal = getActiveCalibrationParams(sportCat);
    return clampProb(1 / (1 + Math.exp(-(cal.temp * safeLogit(p) + cal.bias))));
  }
  function fitCalibrationTemperature(samples) { return _ML.fitCalibrationTemperature(samples); }
  function computeReliabilityBins(samples, temp = 1.0, bias = 0.0, numBins = 10) { return _ML.computeReliabilityBins(samples, temp, bias, numBins); }
  function getEmpiricalBinConfidence(prob) { return _ML.getEmpiricalBinConfidence(prob, ratingStore); }

  function estimateSoccerDrawProb(hStats, aStats, leagueAvg) {
    // Crude walk-forward Poisson draw estimate. It uses each side's scoring
    // rate before the match, so the calibration does not need a fixed prior.
    const avg = Math.max(0.2, Number(leagueAvg) || 1.35);
    const rate = (stats, key) => stats?.n > 0 ? stats[key] / stats.n : avg;
    const lamH = clamp((rate(hStats, "pf") * rate(aStats, "pa")) / avg, 0.2, 4.2);
    const lamA = clamp((rate(aStats, "pf") * rate(hStats, "pa")) / avg, 0.2, 4.2);
    let draw = 0;
    for (let k = 0; k <= 8; k++) draw += poissonPMF(k, lamH) * poissonPMF(k, lamA);
    return clampProb(draw);
  }

  function runEspnCalibration({ log = true } = {}) {
    const allCompleted = dedupeGamesList(state.scores || []).filter(
      g => isGameConcluded(g) && Number.isFinite(Number(g.homeScore)) && Number.isFinite(Number(g.awayScore))
    );
    const completed = allCompleted
      .filter(g => /ESPN/i.test(String(g.source || "")))
      .sort((a, b) => (a.startTimestamp || 0) - (b.startTimestamp || 0));
    const espnCount = completed.length;
    if (espnCount === 0 && (ratingStore.calibration?.probCal?.sampleCount || 0) > 0) {
      return ratingStore.calibration.probCal;
    }

    const walkElo = new Map(), walkGlicko = new Map(), walkStats = new Map(), samples = [], marginBuckets = new Map();
    for (const g of completed) {
      const sport = g.sport || "other", hKey = `${sport}:${normalizeTeamKey(g.homeFull || g.home)}`, aKey = `${sport}:${normalizeTeamKey(g.awayFull || g.away)}`;
      const eloH = walkElo.get(hKey) ?? 1500, eloA = walkElo.get(aKey) ?? 1500;
      const gH = walkGlicko.get(hKey) || { r: 1500, rd: 220, vol: 0.06 }, gA = walkGlicko.get(aKey) || { r: 1500, rd: 220, vol: 0.06 };
      const hStats = walkStats.get(hKey) || { pf: 0, pa: 0, n: 0 }, aStats = walkStats.get(aKey) || { pf: 0, pa: 0, n: 0 };
      const hfaElo = g.neutralSite ? 0 : getSportHfa(sport);
      const eloProb = clampProb(1 / (1 + Math.pow(10, -((eloH + hfaElo) - eloA) / 400)));
      const SCALE = 173.7178, phiA = gA.rd / SCALE, phiH = gH.rd / SCALE;
      const gPhi = 1 / Math.sqrt(1 + (3 * (phiA * phiA + phiH * phiH)) / (Math.PI * Math.PI));
      const gHfa = hfaElo * 0.005756;
      const glickoProb = clampProb(1 / (1 + Math.exp(-gPhi * (((gH.r - gA.r) / SCALE) + gHfa))));
      const gamma = SPORT_PYTH_EXP[sport] || 2.0;
      const pythH = hStats.n > 0 ? Math.pow(Math.max(1, hStats.pf), gamma) / (Math.pow(Math.max(1, hStats.pf), gamma) + Math.pow(Math.max(1, hStats.pa), gamma)) : 0.5;
      const pythA = aStats.n > 0 ? Math.pow(Math.max(1, aStats.pf), gamma) / (Math.pow(Math.max(1, aStats.pf), gamma) + Math.pow(Math.max(1, aStats.pa), gamma)) : 0.5;
      const pythProb = clampProb((pythH - pythH * pythA) / Math.max(1e-6, pythH + pythA - 2 * pythH * pythA));
      // Soccer is fitted on the expected points share (win=1, draw=0.5, loss=0).
      // Elo/Glicko are already score expectations; convert the Pythagorean win
      // probability with the walk-forward scoring draw estimate.
      const lgBase = getLeagueScoringBaseline(sport, g.league || "");
      const pythForCal = String(sport).toLowerCase() === "soccer"
        ? toPointsShare(pythProb, estimateSoccerDrawProb(hStats, aStats, lgBase.avg))
        : pythProb;
      const rawProb = clampProb(1 / (1 + Math.exp(-(0.45 * safeLogit(eloProb) + 0.45 * safeLogit(glickoProb) + 0.10 * safeLogit(pythForCal)))));
      const hSc = Number(g.homeScore), aSc = Number(g.awayScore);
      const actual = hSc > aSc ? 1 : (hSc < aSc ? 0 : 0.5);
      const tsMs = Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : Date.parse(g.date || "");
      const daysOld = Number.isFinite(tsMs) ? Math.max(0, (Date.now() - tsMs) / 86400000) : 0;
      const recencyW = Number.isFinite(tsMs) ? clamp(Math.exp(-Math.LN2 * daysOld / 35), 0.25, 1.0) : 1.0;
      const skLow = String(sport || "other").toLowerCase();
      if (!marginBuckets.has(skLow)) marginBuckets.set(skLow, []);
      const ptsPerElo = hfaElo > 0 ? (lgBase.homeAdv / Math.max(1, hfaElo)) : 0;
      const expectedMargin = (eloH + hfaElo - eloA) * ptsPerElo;
      marginBuckets.get(skLow).push({ margin: hSc - aSc, expected: expectedMargin });
      samples.push({ rawProb, actual, sport, weight: recencyW });
      const shift = 20 * (actual - eloProb);
      walkElo.set(hKey, eloH + shift); walkElo.set(aKey, eloA - shift);
      walkGlicko.set(hKey, glicko2Step(gH, gA, actual)); walkGlicko.set(aKey, glicko2Step(gA, gH, 1 - actual));
      walkStats.set(hKey, { pf: hStats.pf + hSc, pa: hStats.pa + aSc, n: hStats.n + 1 });
      walkStats.set(aKey, { pf: aStats.pf + aSc, pa: aStats.pa + hSc, n: aStats.n + 1 });
    }
    const fit = fitCalibrationTemperature(samples), metrics = computeReliabilityBins(samples, fit.temp, fit.bias, 10);
    const splitIdx = Math.floor(samples.length * 0.7);
    const fitSamples = splitIdx >= 20 ? samples.slice(0, splitIdx) : [];
    const holdSamples = splitIdx >= 20 ? samples.slice(splitIdx) : [];
    let evalMetrics = metrics, evaluationScope = _CAL.EVALUATION_SCOPES.IN_SAMPLE, holdFit = null;
    if (fitSamples.length >= 20 && holdSamples.length >= 10) {
      holdFit = fitCalibrationTemperature(fitSamples);
      evalMetrics = computeReliabilityBins(holdSamples, holdFit.temp, holdFit.bias, 10);
      evaluationScope = _CAL.EVALUATION_SCOPES.OUT_OF_SAMPLE;
    }
    const bySport = {};
    const sportBuckets = new Map();
    const sportFitBuckets = new Map();
    const sportHoldBuckets = new Map();
    const bucketPush = (map, s) => {
      const sk = String(s.sport || "other").toLowerCase();
      if (!map.has(sk)) map.set(sk, []);
      map.get(sk).push(s);
    };
    for (const s of samples) bucketPush(sportBuckets, s);
    for (const s of fitSamples) bucketPush(sportFitBuckets, s);
    for (const s of holdSamples) bucketPush(sportHoldBuckets, s);
    for (const [sk, spSamples] of sportBuckets.entries()) {
      if (spSamples.length >= 12) {
        const spFit = fitCalibrationTemperature(spSamples);
        const spMet = computeReliabilityBins(spSamples, spFit.temp, spFit.bias, 10);
        const spFitSamples = sportFitBuckets.get(sk) || [];
        const spHoldSamples = sportHoldBuckets.get(sk) || [];
        let spTemp = spFit.temp, spBias = spFit.bias;
        let spEval = spMet, spScope = _CAL.EVALUATION_SCOPES.IN_SAMPLE;
        if (spFitSamples.length >= 20 && spHoldSamples.length >= 10) {
          const spHoldFit = fitCalibrationTemperature(spFitSamples);
          spEval = computeReliabilityBins(spHoldSamples, spHoldFit.temp, spHoldFit.bias, 10);
          spTemp = spHoldFit.temp;
          spBias = spHoldFit.bias;
          spScope = _CAL.EVALUATION_SCOPES.OUT_OF_SAMPLE;
        }
        bySport[sk] = {
          temp: spTemp, bias: spBias,
          brierCal: spEval.brierCal, eceCal: spEval.eceCal,
          brierInSample: spMet.brierCal, eceInSample: spMet.eceCal,
          sampleCount: spSamples.length,
          fitCount: spScope === _CAL.EVALUATION_SCOPES.OUT_OF_SAMPLE ? spFitSamples.length : spSamples.length,
          holdoutCount: spScope === _CAL.EVALUATION_SCOPES.OUT_OF_SAMPLE ? spHoldSamples.length : 0,
          evaluationScope: spScope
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
    ratingStore.calibration.bySport = bySport;
    ratingStore.calibration.sigmaBySport = sigmaBySport;
    const sourceLabel = `ESPN (${espnCount}G · ${Object.keys(bySport).length}S)`;
    _engineVersion++;
    const probCalTemp = holdFit ? holdFit.temp : fit.temp;
    const probCalBias = holdFit ? holdFit.bias : fit.bias;
    ratingStore.calibration.probCal = _CAL.createProbCalRecord({
      evaluationScope,
      target: _CAL.CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE,
      temp: probCalTemp, bias: probCalBias,
      tempInSample: fit.temp, biasInSample: fit.bias,
      brierCal: evalMetrics.brierCal, eceCal: evalMetrics.eceCal,
      brierInSample: metrics.brierCal, eceInSample: metrics.eceCal,
      sampleCount: samples.length, espnCount, sourceLabel,
      fitCount: evaluationScope === _CAL.EVALUATION_SCOPES.OUT_OF_SAMPLE ? fitSamples.length : samples.length,
      holdoutCount: evaluationScope === _CAL.EVALUATION_SCOPES.OUT_OF_SAMPLE ? holdSamples.length : 0,
      bins: evalMetrics.bins
    });
    runEspnPropCalibration({ log: false });
    if (log) logMath(`Calibrated via ${sourceLabel} [${evaluationScope}]: T=${probCalTemp.toFixed(3)}, Brier=${evalMetrics.brierCal !== null ? evalMetrics.brierCal.toFixed(4) : "--"}`, "ok");
    return ratingStore.calibration.probCal;
  }

  function runEspnPropCalibration({ log = true } = {}) {
    if (!_PC?.runEspnPropCalibration) return ratingStore.calibration.propCal;
    const cal = _PC.runEspnPropCalibration({
      ratingStore, computePropOverUnderProb, getStatDispersionCV,
      fitCalibrationTemperature, computeReliabilityBins
    });
    if (log && cal?.sampleCount >= 30) {
      logMath(`Prop Calibrated via ${cal.sourceLabel}: T=${cal.temp.toFixed(3)}, Brier=${cal.brierCal !== null ? cal.brierCal.toFixed(4) : "--"}`, "ok");
    }
    return cal;
  }

  function calibratePropProbability(rawProb, sportCat = null) {
    if (_PC?.calibratePropProbability) return _PC.calibratePropProbability(rawProb, sportCat, ratingStore);
    return clampProb(rawProb);
  }

  function seedRatingsFromGames(games = []) {
    _engineVersion++;
    ratingStore.elo.clear(); ratingStore.glicko2.clear(); ratingStore.processedGames.clear();
    ratingStore.lgbSamples = []; ratingStore.lgbTrees = null; ratingStore.xgbTrees = null;
    for (const key of ["elo", "glicko2", "lightgbm"]) ratingStore.calibration[key] = {logLossSum:0, correct:0, count:0};
    const auditPast = [];
    const ordered = [...games].sort((a, b) => (Number(a.startTimestamp) || 0) - (Number(b.startTimestamp) || 0));
    for (const g of ordered) {
      if (!isGameConcluded(g)) continue;
      const ts = Number(g.startTimestamp) || Date.parse(g.date || "");
      if (!Number.isFinite(ts) || ts <= 0) continue;
      const savedStandings = state.standings, savedLeagueStats = state.leagueStats;
      try {
        state.standings = []; state.leagueStats = {};
        buildTeamAndPropFeatureStore(auditPast.filter(p => (Number(p.startTimestamp) || Date.parse(p.date || "")) < ts), [], []);
      } finally { state.standings = savedStandings; state.leagueStats = savedLeagueStats; }
      auditPast.push(g);
      const sportTag = g.sport || "other";
      const aNorm = normalizeTeamKey(g.awayFull || g.away), hNorm = normalizeTeamKey(g.homeFull || g.home);
      const aKey = `${sportTag}:${aNorm}`, hKey = `${sportTag}:${hNorm}`;
      const gameKey = `${sportTag}|${g.id || `${aNorm}@${hNorm}`}|${ts}`;
      if (!aNorm || !hNorm || ratingStore.processedGames.has(gameKey)) continue;
      const aNum = Number(g.awayScore), hNum = Number(g.homeScore);
      if (!Number.isFinite(aNum) || !Number.isFinite(hNum)) continue;
      ratingStore.processedGames.add(gameKey);

      const eloA = getEloState(aKey), eloH = getEloState(hKey), gA = getGlicko2State(aKey), gH = getGlicko2State(hKey);
      const lowerWins = g.sport === "golf" || g.sport === "racing";
      const actualH = lowerWins ? (hNum < aNum ? 1 : (hNum > aNum ? 0 : 0.5)) : (hNum > aNum ? 1 : (hNum < aNum ? 0 : 0.5));
      const expH = clampProb(1 / (1 + Math.pow(10, (eloA - (eloH + getSportHfa(g.sport))) / 400)));
      const SCALE = 173.7178, phiA = gA.rd / SCALE, phiH = gH.rd / SCALE;
      const gPhi = 1 / Math.sqrt(1 + (3 * (phiA * phiA + phiH * phiH)) / (Math.PI * Math.PI));
      const glickoExpH = clampProb(1 / (1 + Math.exp(-gPhi * (((gH.r - gA.r) / SCALE) + 0.14))));
      const tFeatA = getTeamFeature(g.sport, g.awayFull || g.away, g.league || ""), tFeatH = getTeamFeature(g.sport, g.homeFull || g.home, g.league || "");
      const restWH = findLastRestHours(g.homeFull || g.home, g.startTimestamp, games);
      const restWA = findLastRestHours(g.awayFull || g.away, g.startTimestamp, games);
      const walkFeats = [(eloH - eloA) / 400, (gH.r - gA.r) / 400, (gA.rd - gH.rd) / 200, tFeatH.atk - tFeatA.atk, tFeatH.pyth - tFeatA.pyth, tFeatA.def - tFeatH.def, clamp((restWH - restWA) / 72, -1, 1)];
      const lgbExpH = blendLogitProbability(predictLightGBM(walkFeats), predictXGBoost(walkFeats), 0.5);
      if (actualH !== 0.5) {
        ratingStore.calibration.elo.logLossSum += -(actualH * Math.log(expH) + (1 - actualH) * Math.log(1 - expH));
        ratingStore.calibration.elo.correct += ((expH >= 0.5) === (actualH === 1)) ? 1 : 0; ratingStore.calibration.elo.count += 1;
        ratingStore.calibration.glicko2.logLossSum += -(actualH * Math.log(glickoExpH) + (1 - actualH) * Math.log(1 - glickoExpH));
        ratingStore.calibration.glicko2.correct += ((glickoExpH >= 0.5) === (actualH === 1)) ? 1 : 0; ratingStore.calibration.glicko2.count += 1;
        ratingStore.calibration.lightgbm.logLossSum += -(actualH * Math.log(lgbExpH) + (1 - actualH) * Math.log(1 - lgbExpH));
        ratingStore.calibration.lightgbm.correct += ((lgbExpH >= 0.5) === (actualH === 1)) ? 1 : 0; ratingStore.calibration.lightgbm.count += 1;
      }
      ratingStore.elo.set(hKey, Number((eloH + 20 * (actualH - expH)).toFixed(1)));
      ratingStore.elo.set(aKey, Number((eloA + 20 * ((1 - actualH) - (1 - expH))).toFixed(1)));
      ratingStore.glicko2.set(hKey, glicko2Step(gH, gA, actualH));
      ratingStore.glicko2.set(aKey, glicko2Step(gA, gH, 1 - actualH));
      if (actualH !== 0.5) {
        ratingStore.lgbSamples.push({ feats: walkFeats, y: actualH });
        if (ratingStore.lgbSamples.length > 2500) ratingStore.lgbSamples.shift();
      }
    }
    buildTeamAndPropFeatureStore(games, state.props, state.standings);
    rebuildSpforgeAgg();
    if (ratingStore.lgbSamples.length >= 30) {
      const splitIdx = Math.floor(ratingStore.lgbSamples.length * 0.8);
      const trainSet = ratingStore.lgbSamples.slice(0, splitIdx);
      const valSet = ratingStore.lgbSamples.slice(splitIdx);
      const evalLogLoss = (trees) => {
        let ll = 0;
        for (const s of valSet) {
          let m = trees === DEFAULT_LGB_TREES ? 0.08 : 0; for (const t of trees) m += evalLgbTree(t, s.feats);
          const p = clampProb(1 / (1 + Math.exp(-m)));
          ll += -(s.y * Math.log(p) + (1 - s.y) * Math.log(1 - p));
        }
        return ll / Math.max(1, valSet.length);
      };
      const baseLl = evalLogLoss(DEFAULT_LGB_TREES);
      const weightedTrain = trainSet.map((s, idx) => ({ ...s, w: Math.exp(-0.005 * (trainSet.length - 1 - idx)) }));
      const candLgb = trainLightGBMModel(weightedTrain, 16, 0.16, 1.2, valSet);
      const candXgb = trainXGBoostModel(weightedTrain, 18, 0.14, 1.5, 0.25, 0.02, valSet);
      ratingStore.lgbTrees = (candLgb && evalLogLoss(candLgb) <= baseLl + 0.02) ? candLgb : DEFAULT_LGB_TREES;
      ratingStore.xgbTrees = (candXgb && evalLogLoss(candXgb) <= baseLl + 0.02) ? candXgb : DEFAULT_LGB_TREES;
    }
  }

  /* Fixed Spread & Projected Points Alignment */
  function tennisPointToGameProb(p) { return _SIM.tennisPointToGameProb(p); }
  function tennisTiebreakProb(p) { return _SIM.tennisTiebreakProb(p); }
  function tennisGameToSetProb(pG, pTb) { return _SIM.tennisGameToSetProb(pG, pTb); }
  function tennisMatchProbFromPoint(pPoint, bestOf5 = false) { return _SIM.tennisMatchProbFromPoint(pPoint, bestOf5); }
  function tennisPointProbFromMatch(targetProb, bestOf5 = false) { return _SIM.tennisPointProbFromMatch(targetProb, bestOf5); }
  function log5WinProb(pA, pB) { return _SIM.log5WinProb(pA, pB); }
  function simulateFootballSim(opts) { return _SIM.simulateFootballSim(opts, { fitDixonColesForSport, normalizeTeamKey }); }
  function simulateFbSimCore(opts) { return _SIM.simulateFbSimCore(opts); }
  function simulateBasketSim(opts) { return _SIM.simulateBasketSim(opts, { getLeagueScoringBaseline }); }
  function simulateZenGM(opts) { return _SIM.simulateZenGM(opts, { SPORT_MODELS }); }
  function runGameMonteCarloSimulator(opts) { return _SIM.runGameMonteCarloSimulator(opts, { getLeagueScoringBaseline, fitDixonColesForSport, normalizeTeamKey, SPORT_MODELS }); }

  function computeSituationalModifiers(gameObj, sportCat = "other") {
    const sp = String(sportCat || gameObj?.sport || "other").toLowerCase();
    const w = gameObj?.weather || {};
    let totalMult = 1.0, passMult = 1.0, marginAdj = 0, logitAdj = 0;
    const flags = [];
    if (!w.isIndoor) {
      if (Number.isFinite(Number(w.windMph)) && Number(w.windMph) >= 10) {
        const wind = Number(w.windMph);
        if (sp === "football" && wind >= 12) {
          passMult *= clamp(1 - (wind - 10) * 0.008, 0.84, 1.0);
          totalMult *= clamp(1 - (wind - 12) * 0.004, 0.90, 1.0);
          flags.push(`Wind ${wind}mph`);
        } else if (sp === "baseball") {
          totalMult *= wind >= 15 ? 0.965 : 0.985;
          flags.push(`Wind ${wind}mph`);
        } else if (sp === "soccer" && wind >= 18) {
          totalMult *= 0.96;
          flags.push(`Wind ${wind}mph`);
        }
      }
      if (Number.isFinite(Number(w.tempF)) && Number(w.tempF) <= 35 && /^(football|baseball|soccer)$/.test(sp)) {
        const tf = Number(w.tempF);
        totalMult *= tf <= 20 ? 0.94 : 0.97;
        if (sp === "football") passMult *= 0.96;
        flags.push(`Cold ${tf}F`);
      }
      if (w.precip && /^(football|baseball|soccer)$/.test(sp)) {
        totalMult *= 0.955;
        if (sp === "football") passMult *= 0.93;
        flags.push("Precip");
      }
    }
    if (w.isHighAltitude) {
      if (sp === "baseball") {
        totalMult *= 1.12;
        flags.push("Altitude +12%");
      } else if (sp === "basketball" || sp === "football") {
        totalMult *= 1.02;
        marginAdj += 0.6;
        flags.push("Altitude");
      }
    }
    // Key starter shock (QB in football, Starting Pitcher in baseball, Starting Goalie in hockey)
    const hKey = canonicalTeamKey(gameObj?.homeFull || gameObj?.home || "");
    const aKey = canonicalTeamKey(gameObj?.awayFull || gameObj?.away || "");
    if (ratingStore.injuries.size > 0 && (hKey || aKey)) {
      let hShock = 0, aShock = 0;
      for (const [pk, inj] of ratingStore.injuries.entries()) {
        const sc = String(inj?.statusCode || "").toLowerCase();
        if (!/^(out|out_first_half|injured_list|suspended|doubtful)$/.test(sc)) continue;
        const tk = canonicalTeamKey(inj.team || "");
        if (!tk || (tk !== hKey && tk !== aKey)) continue;
        const pos = String(inj.position || ratingStore.playerStats.get(pk)?.position || "").toUpperCase();
        const wSc = sc === "doubtful" ? 0.5 : 1.0;
        let shock = 0;
        if (sp === "football" && pos === "QB") shock = 0.22 * wSc;
        else if (sp === "baseball" && /^(P|SP)$/.test(pos)) shock = 0.10 * wSc;
        else if (sp === "hockey" && pos === "G") shock = 0.12 * wSc;
        if (shock > 0) {
          if (tk === hKey) { hShock += shock; flags.push(`Home ${pos} ${sc.toUpperCase()}`); }
          else { aShock += shock; flags.push(`Away ${pos} ${sc.toUpperCase()}`); }
        }
      }
      logitAdj += clamp(aShock - hShock, -0.35, 0.35);
    }
    const sc = ratingStore.situationalScales || { weather: 1.0, altitude: 1.0, qbInjury: 1.0 };
    const wScale = clamp(Number(sc.weather ?? 1.0), 0.5, 1.5);
    const aScale = clamp(Number(sc.altitude ?? 1.0), 0.5, 1.5);
    const qScale = clamp(Number(sc.qbInjury ?? 1.0), 0.5, 1.5);
    if (w.isHighAltitude) {
      totalMult = 1 + (totalMult - 1) * aScale;
      marginAdj *= aScale;
    } else if (flags.some(f => /Wind|Cold|Precip/i.test(f))) {
      totalMult = 1 + (totalMult - 1) * wScale;
      passMult = 1 + (passMult - 1) * wScale;
    }
    logitAdj *= qScale;
    return {
      totalMult: Number(clamp(totalMult, 0.82, 1.18).toFixed(4)),
      passMult: Number(clamp(passMult, 0.80, 1.05).toFixed(4)),
      marginAdj: Number(marginAdj.toFixed(2)),
      logitAdj: Number(logitAdj.toFixed(4)),
      flags
    };
  }

  function runEnsembleSimulationForMatchup({ awayName, homeName, sportCat, leagueCode, baseProbHome, spreadNum, gameObj, baseProbIsWinProb = false }) {
    const base = getLeagueScoringBaseline(sportCat, leagueCode);
    const recA = parseRecordWinPct(gameObj?.awayRecord), recH = parseRecordWinPct(gameObj?.homeRecord);
    const parsedSpreadNum = (spreadNum === null || spreadNum === undefined || spreadNum === "") ? NaN : Number(spreadNum);
    const parsedBaseProb = (baseProbHome === null || baseProbHome === undefined || baseProbHome === "") ? NaN : Number(baseProbHome);
    const effBaseProbHome = Number.isFinite(parsedBaseProb) ? clampProb(parsedBaseProb) : 0.53;
    const aNorm = normalizeTeamKey(awayName), hNorm = normalizeTeamKey(homeName);
    const aKey = `${sportCat}:${aNorm}`, hKey = `${sportCat}:${hNorm}`;
    const wKey = gameObj?.weather ? `${gameObj.weather.tempF ?? ""}_${gameObj.weather.windMph ?? ""}_${gameObj.weather.precip ? 1 : 0}_${gameObj.weather.isIndoor ? 1 : 0}_${gameObj.weather.isHighAltitude ? 1 : 0}` : "";
    const isNeutral = Boolean(gameObj?.neutralSite);
    const simCacheKey = `${_engineVersion}|${sportCat}|${leagueCode || ""}|${aNorm}|${hNorm}|${isNeutral ? 1 : 0}|${Number.isFinite(parsedBaseProb) ? parsedBaseProb.toFixed(4) : "na"}|${baseProbIsWinProb ? "wp" : "ps"}|${Number.isFinite(parsedSpreadNum) ? parsedSpreadNum : "na"}|${gameObj?.overUnder ?? "na"}|${gameObj?.awayRecord || ""}|${gameObj?.homeRecord || ""}|${wKey}|${_cacheContentSignature()}|${(state.betBetterPredictions || []).length}|${state.dataSettings?.mcTrials || 450}|${gameObj?.id || ""}`;
    if (matchupSimCache.has(simCacheKey)) {
      _cacheStats.hits++;
      return matchupSimCache.get(simCacheKey);
    }
    _cacheStats.misses++;
    const stA = ratingStore.standingsMap.get(`${sportCat}|${canonicalTeamKey(awayName)}`);
    const stH = ratingStore.standingsMap.get(`${sportCat}|${canonicalTeamKey(homeName)}`);
    const histA = state.teamHistory?.[`${sportCat}:${canonicalTeamKey(awayName)}`];
    const histH = state.teamHistory?.[`${sportCat}:${canonicalTeamKey(homeName)}`];
    const wpA = stA?.games >= 4 ? stA.winPct : (recA?.winPct ?? histA?.winPct);
    const wpH = stH?.games >= 4 ? stH.winPct : (recH?.winPct ?? histH?.winPct);
    const rawEloA = getEloState(aKey), rawEloH = getEloState(hKey);
    const eloA = (rawEloA === 1500 && Number.isFinite(wpA)) ? (1500 + (wpA - 0.5) * 340) : rawEloA;
    const eloH = (rawEloH === 1500 && Number.isFinite(wpH)) ? (1500 + (wpH - 0.5) * 340) : rawEloH;
    const g2A = getGlicko2State(aKey), g2H = getGlicko2State(hKey);
    const g2rA = (g2A.r === 1500 && Number.isFinite(wpA)) ? (1500 + (wpA - 0.5) * 310) : g2A.r;
    const g2rH = (g2H.r === 1500 && Number.isFinite(wpH)) ? (1500 + (wpH - 0.5) * 310) : g2H.r;

    const rawFeatA = getTeamFeature(sportCat, awayName, leagueCode), rawFeatH = getTeamFeature(sportCat, homeName, leagueCode);
    const featA = rawFeatA.games > 0 ? rawFeatA : { atk: recA ? 1 + 0.16 * (recA.winPct - 0.5) : 1, def: recA ? 1 - 0.16 * (recA.winPct - 0.5) : 1, pyth: recA ? recA.winPct : 0.5 };
    const featH = rawFeatH.games > 0 ? rawFeatH : { atk: recH ? 1 + 0.16 * (recH.winPct - 0.5) : 1, def: recH ? 1 - 0.16 * (recH.winPct - 0.5) : 1, pyth: recH ? recH.winPct : 0.5 };

    const hfaElo = isNeutral ? 0 : getSportHfa(sportCat);
    const restH = findLastRestHours(homeName, gameObj?.startTimestamp, state.scores);
    const restA = findLastRestHours(awayName, gameObj?.startTimestamp, state.scores);
    const restAdj = (/^(basketball|hockey|football|baseball|soccer)$/.test(sportCat))
      ? ((restH <= 30 ? -24 : restH >= 72 ? 8 : 0) - (restA <= 30 ? -24 : restA >= 72 ? 8 : 0))
      : 0;
    const splitH = !isNeutral ? (stH?.homeWinPct ?? parseRecordWinPct(gameObj?.homeSplitRecord)?.winPct) : null;
    const splitA = !isNeutral ? (stA?.awayWinPct ?? parseRecordWinPct(gameObj?.awaySplitRecord)?.winPct) : null;
    const splitAdj = (Number.isFinite(splitH) && Number.isFinite(splitA)) ? clamp((splitH - splitA) * 38, -22, 22) : 0;
    const l10Adj = (Number.isFinite(stH?.lastTenWinPct) && Number.isFinite(stA?.lastTenWinPct)) ? clamp((stH.lastTenWinPct - stA.lastTenWinPct) * 32, -18, 18) : 0;
    const streakAdj = clamp(((stH?.streakNum || 0) - (stA?.streakNum || 0)) * 2.2, -12, 12);
    const effAdj = getTeamEfficiencyAdj(sportCat, homeName, awayName);
    const eloProbHome = clampProb(1 / (1 + Math.pow(10, -((eloH + hfaElo + restAdj + splitAdj + l10Adj + streakAdj + effAdj.eloAdj) - eloA) / 400)));
    const SCALE = 173.7178, phiA = g2A.rd / SCALE, phiH = g2H.rd / SCALE;
    const gPhi = 1 / Math.sqrt(1 + (3 * (phiA * phiA + phiH * phiH)) / (Math.PI * Math.PI));
    const glickoHomeAdj = isNeutral ? 0 : 0.14;
    const glickoProbHome = clampProb(1 / (1 + Math.exp(-gPhi * (((g2rH - g2rA) / SCALE) + glickoHomeAdj + effAdj.logitAdj * 0.5))));
    const pH = clampProb(featH.pyth), pA = clampProb(featA.pyth);
    const pythProbHome = clampProb((pH - pH * pA) / Math.max(1e-6, pH + pA - 2 * pH * pA));
    const injNetH = (ratingStore.teamInjuries.get(hKey)?.outCount || 0) + 0.5 * (ratingStore.teamInjuries.get(hKey)?.doubtfulCount || 0);
    const injNetA = (ratingStore.teamInjuries.get(aKey)?.outCount || 0) + 0.5 * (ratingStore.teamInjuries.get(aKey)?.doubtfulCount || 0);
    const treeFeats = [(eloH - eloA) / 400, (g2rH - g2rA) / 400, (g2A.rd - g2H.rd) / 200, featH.atk - featA.atk, pH - pA, featA.def - featH.def, clamp((restH - restA) / 72, -1, 1)];
    const lgbProbHome = blendLogitProbability(predictLightGBM(treeFeats), predictXGBoost(treeFeats), 0.5);

    const spforgeAdj = getSpforgeTeamAggAdjustment(sportCat, awayName, homeName);
    const spforgeLogitAdj = clamp(spforgeAdj / Math.max(1.2, base.marginScale * 1.8), -0.28, 0.28);
    const srsLg = String(leagueCode || "").toUpperCase();
    const srsH = (ratingStore.betBetterSrs?.get(`${sportCat}:${srsLg}:${hNorm}`) ?? ratingStore.betBetterSrs?.get(`${sportCat}:${hNorm}`))?.rating;
    const srsA = (ratingStore.betBetterSrs?.get(`${sportCat}:${srsLg}:${aNorm}`) ?? ratingStore.betBetterSrs?.get(`${sportCat}:${aNorm}`))?.rating;
    const srsLogitAdj = (Number.isFinite(srsH) && Number.isFinite(srsA)) ? clamp((srsH - srsA) / Math.max(1.5, base.marginScale * 3.5), -0.35, 0.35) : 0;
    const lgUpper = String(leagueCode || "").toUpperCase();
    const staticSigma = (sportCat === "basketball" && /WNBA|EURO|ACB|BBL|NBL/.test(lgUpper)) ? 9.6
      : (sportCat === "basketball" && /NCAAB|NCAAM|NCAAW|MBB|WBB|COLLEGE/.test(lgUpper)) ? 10.2
      : (sportCat === "football" && /NCAAF|CFB|COLLEGE/.test(lgUpper)) ? 14.2
      : ((SPORT_MODELS[sportCat] || SPORT_MODELS.other).baseSigma || 6.0);
    const baseSigma = getCalibratedMarginSigma(sportCat, staticSigma);
    const spreadMargin = Number.isFinite(parsedSpreadNum) ? -parsedSpreadNum : probit(effBaseProbHome) * baseSigma;
    const rawOu = Number(gameObj?.overUnder);
    const isRoundOrGamesOu = (sportCat === "mma" && rawOu <= 8) || (sportCat === "boxing" && rawOu <= 15) || (sportCat === "tennis" && rawOu > 5.5) || (sportCat === "golf") || (sportCat === "soccer" && (rawOu > 5.5 || rawOu < 1.2));
    const hasLivePointTotal = Number.isFinite(rawOu) && rawOu > 0 && !isRoundOrGamesOu;
    const mktTotal = hasLivePointTotal ? rawOu : base.avg * 2;
    const envTotal = base.avg * (featH.atk * featA.def + featA.atk * featH.def);
    const sitMod = computeSituationalModifiers(gameObj || { home: homeName, away: awayName, sport: sportCat }, sportCat);
    let projTotal = /^(basketball|football|baseball|hockey|soccer)$/.test(sportCat)
      ? (hasLivePointTotal ? (0.76 * mktTotal + 0.24 * envTotal * sitMod.totalMult) : (0.55 * mktTotal + 0.45 * envTotal) * sitMod.totalMult)
      : mktTotal;
    if (sportCat === "soccer") projTotal = clamp(projTotal, 1.4, 4.4);

    const propSig = getPropSignalForMatchup(awayName, homeName);
    const propMarginAdj = (propSig.sigH - propSig.sigA) * base.avg * 0.12;
    const injH = ratingStore.teamInjuries.get(hKey) || { outCount: 0, doubtfulCount: 0 };
    const injA = ratingStore.teamInjuries.get(aKey) || { outCount: 0, doubtfulCount: 0 };
    const outWeightH = injH.outCount + 0.5 * injH.doubtfulCount;
    const outWeightA = injA.outCount + 0.5 * injA.doubtfulCount;
    const injMarginAdj = clamp((outWeightA - outWeightH) * base.avg * 0.04, -0.5 * base.marginScale, 0.5 * base.marginScale);
    const envHomeAdv = isNeutral ? 0 : base.homeAdv * 0.65;
    const envMargin = ((featH.atk - featA.atk) * base.avg * 0.55) + envHomeAdv + (glickoProbHome - 0.5) * base.marginScale + spforgeAdj + propMarginAdj + injMarginAdj + sitMod.marginAdj;
    const expectedMargin = Number((Number.isFinite(parsedSpreadNum) ? (0.62 * spreadMargin + 0.38 * envMargin) : envMargin).toFixed(2));

    const preHome = Math.max(base.minTeam, (projTotal + expectedMargin) * 0.5);
    const preAway = Math.max(base.minTeam, (projTotal - expectedMargin) * 0.5);

    let sportModelProbHome, dcLamH = null, dcLamA = null, dcOverProb = null, dcUnderProb = null, dcDrawProb = null, soccerModels = null, effSimMargin = expectedMargin;
    if (sportCat === "tennis") {
      // Markov Chain: Points -> Games -> Sets -> Match (alanakil/tennis_as_a_markov_chain)
      // Invert the chain so a 60% match-level input stays 60%, not ~70%. The old
      // fixed 0.14 point-probability compression amplified every favorite.
      const bestOf5Tennis = Number(gameObj?.bestOf) === 5;
      const targetMatchLogit = 0.55 * safeLogit(effBaseProbHome) + 0.45 * safeLogit(glickoProbHome) + spforgeLogitAdj * 0.18;
      const targetMatchProb = clampProb(sigmoid(targetMatchLogit));
      const pPointH = tennisPointProbFromMatch(targetMatchProb, bestOf5Tennis);
      sportModelProbHome = tennisMatchProbFromPoint(pPointH, bestOf5Tennis);
    } else if (sportCat === "racing") {
      // Plackett-Luce pairwise logistic strength (RoPillay / Yamauchi)
      const thH = (eloH - 1500) / 173.7178, thA = (eloA - 1500) / 173.7178;
      sportModelProbHome = blendLogitProbability(effBaseProbHome, sigmoid((thH - thA) + spforgeLogitAdj), 0.50);
    } else if (sportCat === "esports") {
      // Bradley-Terry map win prob -> Bo3 / Bo5 series (Downey112/mpl-my-s18-ml-predictor)
      const pMapH = clampProb(sigmoid(0.55 * safeLogit(effBaseProbHome) + 0.45 * safeLogit(glickoProbHome) + spforgeLogitAdj) * 0.85 + 0.075);
      const isBo5 = Number(gameObj?.bestOf) === 5;
      sportModelProbHome = Number(gameObj?.bestOf) === 1 ? pMapH : isBo5
        ? clampProb(Math.pow(pMapH, 3) * (1 + 3 * (1 - pMapH) + 6 * Math.pow(1 - pMapH, 2)))
        : clampProb(pMapH * pMapH * (3 - 2 * pMapH));
    } else if (sportCat === "mma" || sportCat === "boxing") {
      // Symmetric logit differential (tobioj/UFC-MMA-Predictor)
      sportModelProbHome = clampProb(sigmoid(0.55 * safeLogit(effBaseProbHome) + 0.45 * safeLogit(glickoProbHome) + spforgeLogitAdj));
    } else if (sportCat === "golf") {
      // Strokes-Gained normal round differential (abodesy14/stRokes_gained)
      const sgDiff = (safeLogit(effBaseProbHome) * 0.9 + safeLogit(glickoProbHome) * 1.1 + spforgeAdj * 0.65);
      sportModelProbHome = clampProb(normalCDF(sgDiff, 0, 2.75));
    } else if (sportCat === "soccer" || sportCat === "hockey" || sportCat === "baseball") {
      const dcFit = (sportCat === "soccer" || sportCat === "hockey") ? (ratingStore.dcParams?.[sportCat] || fitDixonColesForSport(sportCat, state.scores)) : null;
      let lamH = preHome, lamA = preAway;
      if (dcFit && dcFit.atkMap.has(hNorm) && dcFit.atkMap.has(aNorm)) {
        const dcMu0 = Number.isFinite(dcFit.mu0) ? dcFit.mu0 : Math.log(base.avg);
        const maxLam = sportCat === "soccer" ? 4.2 : 6.5;
        const rawDcH = clamp(Math.exp(dcMu0 + dcFit.atkMap.get(hNorm) + dcFit.defMap.get(aNorm) + (isNeutral ? 0 : dcFit.homeAdv)), base.minTeam, maxLam);
        const rawDcA = clamp(Math.exp(dcMu0 + dcFit.atkMap.get(aNorm) + dcFit.defMap.get(hNorm)), base.minTeam, maxLam);
        lamH = clamp(0.55 * rawDcH + 0.45 * preHome, base.minTeam, maxLam);
        lamA = clamp(0.55 * rawDcA + 0.45 * preAway, base.minTeam, maxLam);
      }
      dcLamH = lamH; dcLamA = lamA;
      const spModelCfg = SPORT_MODELS[sportCat] || {};
      const rhoDC = dcFit?.rho ?? spModelCfg.rhoDefault ?? (sportCat === "soccer" ? -0.11 : -0.06);
      const nbAlpha = spModelCfg.overdispersionAlpha || 0.14;
      const varH = lamH * (1 + nbAlpha * lamH);
      const varA = lamA * (1 + nbAlpha * lamA);
      let pWinH = 0, pTie = 0, pTot = 0, pOverGrid = 0, pPushGrid = 0;
      const cap = sportCat === "baseball" ? 16 : 9;
      const totLine = Number.isFinite(mktTotal) ? mktTotal : base.avg * 2;
      for (let h = 0; h <= cap; h++) {
        const ph = sportCat === "baseball" ? negBinPMF(h, lamH, varH) : poissonPMF(h, lamH);
        for (let a = 0; a <= cap; a++) {
          let tau = 1;
          if (sportCat !== "baseball") {
            if (h === 0 && a === 0) tau = Math.max(0.1, 1 - lamH * lamA * rhoDC);
            else if (h === 1 && a === 0) tau = Math.max(0.1, 1 + lamA * rhoDC);
            else if (h === 0 && a === 1) tau = Math.max(0.1, 1 + lamH * rhoDC);
            else if (h === 1 && a === 1) tau = Math.max(0.1, 1 - rhoDC);
          }
          const pa = sportCat === "baseball" ? negBinPMF(a, lamA, varA) : poissonPMF(a, lamA);
          const cellP = ph * pa * tau;
          pTot += cellP;
          if (h > a) pWinH += cellP; else if (h === a) pTie += cellP;
          if ((h + a) > totLine + 1e-6) pOverGrid += cellP;
          else if (Math.abs((h + a) - totLine) < 1e-6) pPushGrid += cellP;
        }
      }
      if (pTot > 0) {
        const denomOu = Math.max(1e-6, pTot - pPushGrid);
        dcOverProb = clampProb(pOverGrid / denomOu);
        dcUnderProb = clampProb(1 - dcOverProb);
      }
      const pythOrLog5 = sportCat === "baseball" ? log5WinProb(pH, pA) : pythProbHome;
      if (sportCat === "soccer") {
        // marb0r0/app1: Venue-split & form-weighted Poisson soccer model from ESPN team stats
        const marbLamH = clamp(base.avg * Math.pow(featH.atk, 0.72) * Math.pow(featA.def, 0.72) * 1.12, 0.25, 4.2);
        const marbLamA = clamp(base.avg * Math.pow(featA.atk, 0.72) * Math.pow(featH.def, 0.72) * 0.92, 0.25, 4.2);
        let mPH = 0, mPD = 0, mPA = 0;
        for (let h = 0; h <= 8; h++) {
          const ph = poissonPMF(h, marbLamH);
          for (let a = 0; a <= 8; a++) {
            const cp = ph * poissonPMF(a, marbLamA);
            if (h > a) mPH += cp; else if (h === a) mPD += cp; else mPA += cp;
          }
        }
        const mTot = Math.max(1e-6, mPH + mPD + mPA);
        mPH /= mTot; mPD /= mTot; mPA /= mTot;

        // footballd3: Goal-share + Pythagorean + Glicko-2 form Poisson predictor
        const d3ShareH = clampProb(0.55 * pythProbHome + 0.45 * glickoProbHome);
        const d3Total = clamp(0.6 * projTotal + 0.4 * (marbLamH + marbLamA), 1.4, 4.4);
        const d3LamH = clamp(d3Total * d3ShareH, 0.25, 4.2);
        const d3LamA = clamp(d3Total * (1 - d3ShareH), 0.25, 4.2);
        let d3PH = 0, d3PD = 0, d3PA = 0;
        for (let h = 0; h <= 8; h++) {
          const ph = poissonPMF(h, d3LamH);
          for (let a = 0; a <= 8; a++) {
            const cp = ph * poissonPMF(a, d3LamA) * (h === a ? (1 + 0.08 * Math.exp(-Math.abs(d3LamH - d3LamA))) : 1);
            if (h > a) d3PH += cp; else if (h === a) d3PD += cp; else d3PA += cp;
          }
        }
        const d3Tot = Math.max(1e-6, d3PH + d3PD + d3PA);
        d3PH /= d3Tot; d3PD /= d3Tot; d3PA /= d3Tot;

        const fbSimSoc = simulateFootballSim({
          featH, featA, eloH, eloA, baseAvg: base.avg,
          mktTotal: Number.isFinite(mktTotal) ? mktTotal : 2.65,
          trials: Math.min(400, Number(state.dataSettings?.mcTrials) || 350),
          seedKey: `${gameObj?.id || ""}|footballsim|${awayName}@${homeName}`
        });
        const dcShareH = pTot > 0 ? ((pWinH + 0.5 * pTie) / pTot) : 0.5;
        const dcDraw = pTot > 0 ? (pTie / pTot) : clampProb((mPD + d3PD + (fbSimSoc.pDraw ?? 0)) / 3);
        dcDrawProb = clampProb(0.38 * dcDraw + 0.24 * mPD + 0.20 * d3PD + 0.18 * fbSimSoc.pDraw);
        const soccerWinShareH = clampProb(0.38 * dcShareH + 0.24 * (mPH + 0.5 * mPD) + 0.20 * (d3PH + 0.5 * d3PD) + 0.18 * fbSimSoc.winShareHome);
        // Pyth is a win probability. Convert it to the same expected-points-share
        // scale as the other soccer components before blending.
        const pythShare = toPointsShare(pythOrLog5, dcDrawProb);
        sportModelProbHome = clampProb(0.72 * soccerWinShareH + 0.28 * pythShare);
        soccerModels = {
          homeMetric: "EXPECTED_POINTS_SHARE",
          dcHome: Number((dcShareH * 100).toFixed(1)),
          dcDraw: Number((dcDraw * 100).toFixed(1)),
          marbHome: Number(((mPH + 0.5 * mPD) * 100).toFixed(1)),
          marbDraw: Number((mPD * 100).toFixed(1)),
          d3Home: Number(((d3PH + 0.5 * d3PD) * 100).toFixed(1)),
          d3Draw: Number((d3PD * 100).toFixed(1)),
          footballsimHome: Number((fbSimSoc.winShareHome * 100).toFixed(1)),
          footballsimDraw: Number((fbSimSoc.pDraw * 100).toFixed(1)),
          xG: `${fbSimSoc.xGAway}-${fbSimSoc.xGHome}`
        };
      } else if (sportCat === "hockey") {
        // NHL 3-on-3 OT + shootout edge tilted by Elo differential and slight home-ice last-change edge
        const otWinHome = clampProb(0.515 + 0.32 * (eloProbHome - 0.5));
        const regOtProb = pTot > 0 ? ((pWinH + otWinHome * pTie) / pTot) : 0.5;
        sportModelProbHome = clampProb(0.65 * regOtProb + 0.35 * pythOrLog5);
      } else {
        sportModelProbHome = pTot > 0 ? clampProb(0.65 * ((pWinH + 0.5 * pTie) / pTot) + 0.35 * pythOrLog5) : 0.5;
      }
    } else if (sportCat === "basketball") {
      // Pace-adjusted Net Efficiency + basket-simulation + ZenGM + Pythagorean Log5
      const b2bPts = (restH <= 30 ? -1.8 : 0) - (restA <= 30 ? -1.8 : 0);
      const netEffMargin = ((featH.atk - featH.def) - (featA.atk - featA.def)) * base.avg * 0.5 + (isNeutral ? 0 : base.homeAdv) + b2bPts;
      effSimMargin = 0.65 * expectedMargin + 0.35 * netEffMargin;
      const paceFactor = clamp(0.25 * (featH.atk + featH.def + featA.atk + featA.def), 0.90, 1.10);
      projTotal = hasLivePointTotal ? (0.76 * mktTotal + 0.24 * (envTotal * (0.5 + 0.5 * paceFactor))) : (projTotal * paceFactor);
      const bSim = simulateBasketSim({
        featH, featA, leagueCode, projTotal, expectedMargin: effSimMargin, restH, restA,
        trials: Math.min(400, Number(state.dataSettings?.mcTrials) || 350),
        seedKey: `${gameObj?.id || ""}|basketsim|${awayName}@${homeName}`
      });
      const zenB = simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo, trials: 300, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
      const baseBballP = clampProb(0.60 * normalCDF(effSimMargin, 0, baseSigma) + 0.40 * log5WinProb(pH, pA));
      sportModelProbHome = clampProb(0.55 * baseBballP + 0.28 * bSim.pHome + 0.17 * (zenB ? zenB.pHome : baseBballP));
    } else if (sportCat === "football") {
      // fbsimcore drive/play state-machine + ZenGM + Gaussian margin
      const fbCore = simulateFbSimCore({
        featH, featA, eloH, eloA, leagueCode, projTotal, expectedMargin,
        trials: Math.min(400, Number(state.dataSettings?.mcTrials) || 350),
        seedKey: `${gameObj?.id || ""}|fbsimcore|${awayName}@${homeName}`
      });
      const zenF = simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo, trials: 300, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
      const baseFbP = clampProb(0.65 * normalCDF(expectedMargin, 0, baseSigma) + 0.35 * pythProbHome);
      sportModelProbHome = clampProb(0.50 * baseFbP + 0.32 * fbCore.pHome + 0.18 * (zenF ? zenF.pHome : baseFbP));
    } else {
      sportModelProbHome = clampProb(0.65 * normalCDF(expectedMargin, 0, baseSigma) + 0.35 * pythProbHome);
    }
    if (sportCat === "baseball" || sportCat === "hockey") {
      const zenOther = simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo, trials: 300, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
      if (zenOther) sportModelProbHome = clampProb(0.82 * sportModelProbHome + 0.18 * zenOther.pHome);
    }

    const mcGameSim = runGameMonteCarloSimulator({
      awayName, homeName, sportCat, leagueCode,
      projTotal, expectedMargin: effSimMargin, baseSigma,
      lamH: dcLamH, lamA: dcLamA,
      spreadNum: parsedSpreadNum, mktTotal,
      trials: Math.min(800, Number(state.dataSettings?.mcTrials) || 450),
      seedKey: `${gameObj?.id || ""}|${sportCat}|${awayName}@${homeName}`
    });
    if (mcGameSim) {
      sportModelProbHome = blendLogitProbability(sportModelProbHome, mcGameSim.mcWinProbHome, 0.35);
      if (dcOverProb === null && Number.isFinite(mcGameSim.mcOverProb)) {
        dcOverProb = mcGameSim.mcOverProb;
        dcUnderProb = clampProb(1 - dcOverProb);
      }
    }

    const empW = getEmpiricalWeights();
    // Soccer uses an expected-points-share target. Elo/Glicko are score
    // expectations; convert the LGB win probability to the same scale.
    const soccerDrawForShare = sportCat === "soccer" && Number.isFinite(dcDrawProb) ? dcDrawProb : 0;
    const lgbShareHome = sportCat === "soccer" ? toPointsShare(lgbProbHome, soccerDrawForShare) : lgbProbHome;
    const ratingComposite = clampProb(1 / (1 + Math.exp(-(empW.wElo * safeLogit(eloProbHome) + empW.wGlicko * safeLogit(glickoProbHome) + empW.wLgb * safeLogit(lgbShareHome)))));
    let bbPredLogitAdj = 0, bbModelUsed = Boolean(srsH || srsA);
    let bbPredSwapped = false;
    const bbPredMatch = (state.betBetterPredictions || []).find(p => {
      if (p.sportCat !== sportCat) return false;
      let rawA = p.away || p.away_team || p.visitor || "", rawH = p.home || p.home_team || "";
      if ((!rawA || !rawH) && (p.game || p.matchup)) {
        const parts = String(p.game || p.matchup).split(/\s+(?:@|vs\.?)\s+/i);
        if (parts.length === 2) { rawA = parts[0]; rawH = parts[1]; }
      }
      const pA = normalizeTeamKey(rawA), pH = normalizeTeamKey(rawH);
      if (pA && pH && pA === aNorm && pH === hNorm) { bbPredSwapped = false; return true; }
      if (pA && pH && pA === hNorm && pH === aNorm) { bbPredSwapped = true; return true; }
      return false;
    });
    if (bbPredMatch) {
      const explicitHomeProb = bbPredMatch.home_win_prob ?? bbPredMatch.prob_home;
      const bbProbRawNum = Number(String(explicitHomeProb ?? bbPredMatch.win_prob ?? bbPredMatch.winProbabilityPct ?? "").replace(/%/g, ""));
      let bbProbNorm = Number.isFinite(bbProbRawNum) ? (bbProbRawNum > 1 ? bbProbRawNum / 100 : bbProbRawNum) : NaN;
      if (Number.isFinite(bbProbNorm)) {
        if (explicitHomeProb !== undefined && explicitHomeProb !== null) {
          if (bbPredSwapped) bbProbNorm = 1 - bbProbNorm;
        } else if (bbPredMatch.team) {
          const pickNorm = normalizeTeamKey(bbPredMatch.team);
          if (pickNorm && pickNorm === aNorm) bbProbNorm = 1 - bbProbNorm;
        } else if (bbPredSwapped) {
          bbProbNorm = 1 - bbProbNorm;
        }
      }
      let bbAwaySc = Number(bbPredMatch.away_score ?? bbPredMatch.pred_away ?? bbPredMatch.predicted_away ?? bbPredMatch.away_proj);
      let bbHomeSc = Number(bbPredMatch.home_score ?? bbPredMatch.pred_home ?? bbPredMatch.predicted_home ?? bbPredMatch.home_proj);
      if (bbPredSwapped) { const tmp = bbAwaySc; bbAwaySc = bbHomeSc; bbHomeSc = tmp; }
      if (Number.isFinite(bbProbNorm) && bbProbNorm > 0.01 && bbProbNorm < 0.99) {
        bbPredLogitAdj = clamp(0.18 * (safeLogit(bbProbNorm) - safeLogit(sportModelProbHome)), -0.35, 0.35);
        bbModelUsed = true;
      } else if (Number.isFinite(bbAwaySc) && Number.isFinite(bbHomeSc) && (bbAwaySc + bbHomeSc) > 0) {
        const bbScoreProbH = clampProb(normalCDF(bbHomeSc - bbAwaySc, 0, baseSigma));
        bbPredLogitAdj = clamp(0.18 * (safeLogit(bbScoreProbH) - safeLogit(sportModelProbHome)), -0.35, 0.35);
        bbModelUsed = true;
      }
    }
    const outerW = getOuterBlendWeights(sportCat, Number.isFinite(parsedSpreadNum) || Number.isFinite(parsedBaseProb));
    const modelWeightSum = Math.max(1e-6, outerW.wRating + outerW.wSport);
    const modelOnlyRaw = clampProb(1 / (1 + Math.exp(-((outerW.wRating / modelWeightSum) * safeLogit(ratingComposite) + (outerW.wSport / modelWeightSum) * safeLogit(sportModelProbHome) + 0.15 * srsLogitAdj + bbPredLogitAdj + sitMod.logitAdj))));
    const modelCalibrated = calibrateProbability(modelOnlyRaw, sportCat);
    const baseForEnsemble = sportCat === "soccer" && baseProbIsWinProb ? toPointsShare(effBaseProbHome, dcDrawProb) : effBaseProbHome;
    const ensembleHome = clampProb(1 / (1 + Math.exp(-(outerW.wBase * safeLogit(baseForEnsemble) + (1 - outerW.wBase) * safeLogit(modelCalibrated)))));
    const ensembleAway = clampProb(1 - ensembleHome);

    // Lock expectedMargin & projected scores to final calibrated ensemble probability + spread anchor.
    // For soccer, ensembleHome is an expected points share; probit is a strength-to-margin link here.
    const probImpliedMargin = probit(ensembleHome) * baseSigma;
    const lockedMargin = Number((Number.isFinite(parsedSpreadNum) ? (0.55 * probImpliedMargin + 0.45 * expectedMargin) : probImpliedMargin).toFixed(2));
    let rawHome, rawAway, simHomeScore, simAwayScore;
    if (sportCat === "tennis" || sportCat === "esports") {
      const bestOf5 = sportCat === "tennis"
        ? Number(gameObj?.bestOf) === 5
        : Number(gameObj?.bestOf) === 5;
      const maxWin = bestOf5 ? 3 : 2;
      const pFav = Math.max(ensembleHome, ensembleAway);
      const loserSets = Math.min(maxWin - 1, Math.max(0, Math.round((1 - pFav) * (bestOf5 ? 2.5 : 1.6))));
      if (ensembleHome >= 0.5) {
        simHomeScore = maxWin; simAwayScore = loserSets;
      } else {
        simAwayScore = maxWin; simHomeScore = loserSets;
      }
      rawHome = simHomeScore; rawAway = simAwayScore;
    } else if (sportCat === "golf") {
      // Lower strokes win in golf
      const roundAvg = (Number.isFinite(rawOu) && rawOu >= 58 && rawOu <= 82) ? rawOu : base.avg;
      const gMargin = clamp(lockedMargin, -6.0, 6.0);
      rawHome = clamp(roundAvg - 0.5 * gMargin, base.minTeam, 82);
      rawAway = clamp(roundAvg + 0.5 * gMargin, base.minTeam, 82);
      simHomeScore = Number(rawHome.toFixed(1));
      simAwayScore = Number(rawAway.toFixed(1));
    } else if (sportCat === "racing") {
      // Lower finishing position wins in head-to-head racing matchups (P1..P20)
      const rMargin = clamp(lockedMargin, -8.0, 8.0);
      rawHome = clamp(8.5 - 0.5 * rMargin, 1, 20);
      rawAway = clamp(8.5 + 0.5 * rMargin, 1, 20);
      simHomeScore = Math.round(rawHome);
      simAwayScore = Math.round(rawAway);
      if (simHomeScore === simAwayScore) {
        if (rMargin >= 0) { if (simHomeScore > 1) simHomeScore -= 1; else simAwayScore += 1; }
        else { if (simAwayScore > 1) simAwayScore -= 1; else simHomeScore += 1; }
      }
    } else if (sportCat === "mma" || sportCat === "boxing") {
      const maxMargin = sportCat === "mma" ? 3.0 : 8.0;
      const fMargin = clamp(lockedMargin, -maxMargin, maxMargin);
      rawHome = Math.max(base.minTeam, (base.avg * 2 + fMargin) * 0.5);
      rawAway = Math.max(base.minTeam, (base.avg * 2 - fMargin) * 0.5);
      simHomeScore = Math.round(rawHome);
      simAwayScore = Math.round(rawAway);
      if (simHomeScore === simAwayScore) {
        if (fMargin >= 0) simHomeScore += 1;
        else simAwayScore += 1;
      }
    } else if (sportCat === "soccer" || sportCat === "hockey" || sportCat === "baseball") {
      const effMargin = sportCat === "soccer" ? clamp(lockedMargin, -2.2, 2.2) : lockedMargin;
      const mHome = Math.max(base.minTeam, (projTotal + effMargin) * 0.5);
      const mAway = Math.max(base.minTeam, (projTotal - effMargin) * 0.5);
      const dcW = sportCat === "soccer" ? 0.50 : 0.35;
      rawHome = dcLamH !== null ? Math.max(base.minTeam, dcW * dcLamH + (1 - dcW) * mHome) : mHome;
      rawAway = dcLamA !== null ? Math.max(base.minTeam, dcW * dcLamA + (1 - dcW) * mAway) : mAway;
      if (Math.abs(ensembleHome - 0.5) >= 0.025 && ((ensembleHome >= 0.5 && rawHome < rawAway) || (ensembleHome < 0.5 && rawAway < rawHome))) {
        const avgS = (rawHome + rawAway) * 0.5;
        const halfGap = Math.max(sportCat === "soccer" ? 0.05 : 0.15, Math.abs(effMargin) * 0.5);
        rawHome = ensembleHome >= 0.5 ? avgS + halfGap : Math.max(base.minTeam, avgS - halfGap);
        rawAway = ensembleHome >= 0.5 ? Math.max(base.minTeam, avgS - halfGap) : avgS + halfGap;
      }
      if (sportCat === "soccer") {
        rawHome = clamp(rawHome, 0.25, 3.8);
        rawAway = clamp(rawAway, 0.25, 3.8);
      }
      simHomeScore = Number(rawHome.toFixed(1));
      simAwayScore = Number(rawAway.toFixed(1));
      if ((sportCat === "hockey" || sportCat === "baseball") && simHomeScore === simAwayScore) {
        if (ensembleHome >= 0.5) simHomeScore = Number((simHomeScore + 0.1).toFixed(1));
        else simAwayScore = Number((simAwayScore + 0.1).toFixed(1));
      }
    } else {
      rawHome = Math.max(base.minTeam, (projTotal + lockedMargin) * 0.5);
      rawAway = Math.max(base.minTeam, (projTotal - lockedMargin) * 0.5);
      simHomeScore = Math.round(rawHome);
      simAwayScore = Math.round(rawAway);
      if (simHomeScore === simAwayScore) {
        if (lockedMargin >= 0) simHomeScore += 1;
        else simAwayScore += 1;
      }
    }

    const subModels = [effBaseProbHome, eloProbHome, glickoProbHome, lgbProbHome, sportModelProbHome];
    const favoredHome = ensembleHome >= 0.5;
    const aligned = subModels.filter(p => (p >= 0.5) === favoredHome).length;
    const dispersion = Math.sqrt(subModels.reduce((acc, p) => acc + Math.pow(p - ensembleHome, 2), 0) / subModels.length);
    const empConf = getEmpiricalBinConfidence(ensembleHome);
    const modelPct = Number(clamp(0.65 * empConf + 0.35 * ((aligned / subModels.length) * 100 - dispersion * 30), 50, 99).toFixed(1));
    const favoredSide = ensembleHome >= 0.5 ? "home" : "away";

    const simResult = { hasLivePointTotal, totalSource: hasLivePointTotal ? "BOOK" : "BASELINE_ESTIMATE", simAwayScore, simHomeScore, rawAway, rawHome, expectedMargin: lockedMargin, mktTotal, totalSigma: base.totalSigma, probHome: ensembleHome, probAway: ensembleAway, probHomeSemantics: sportCat === "soccer" ? "EXPECTED_POINTS_SHARE" : "WIN_PROBABILITY", dcOverProb, dcUnderProb, dcDrawProb, soccerModels, bbModelUsed, mcGameSim, situational: sitMod, modelPct, favoredSide, modelFamily: (SPORT_MODELS[sportCat] || SPORT_MODELS.other).family };
    matchupSimCache.set(simCacheKey, simResult);
    return simResult;
  }

  function resetEngine() {
    _matchupsEvalCache = { key: "", rows: [] };
    ratingStore.elo.clear();
    ratingStore.glicko2.clear();
    ratingStore.processedGames.clear();
    Object.assign(ratingStore.calibration, _CAL.createDefaultCalibration());
    ratingStore.lgbSamples = [];
    ratingStore.lgbTrees = null;
    ratingStore.xgbTrees = null;
    ratingStore.injuries.clear();
    ratingStore.teamInjuries.clear();
    ratingStore.lineups.clear();
    ratingStore.teamEfficiency?.clear?.();
    ratingStore.espnPredictor?.clear?.();
    ratingStore.dcParams = {};
    ratingStore.teamStats.clear();
    ratingStore.standingsMap.clear();
    ratingStore.propTeamSignals.clear();
    ratingStore.playerStats.clear();
    ratingStore.spforgeAgg.clear();
    ratingStore.betBetterSrs.clear();
    logGammaCache.clear();
    cdfMemoCache.clear();
    matchupSimCache.clear();
    _cacheStats.hits = 0;
    _cacheStats.misses = 0;
    _engineVersion++;
  }
  function getCacheStats() {
    return {
      engineVersion: _engineVersion,
      matchupSimEntries: matchupSimCache.map.size,
      hits: _cacheStats.hits,
      misses: _cacheStats.misses
    };
  }

  function prepareEngine({ scores = null, props = null, recalibrate = true, reset = false, log = false } = {}) {
    if (reset) resetEngine();
    else matchupSimCache.clear();
    const sc = Array.isArray(scores) ? scores : (state.scores || []);
    const pr = Array.isArray(props) ? props : (state.props || []);
    const deduped = dedupeGamesList(sc);
    state.scores = deduped;
    state.props = pr;
    seedRatingsFromGames(deduped);
    if (recalibrate) runEspnCalibration({ log });
    return {
      games: deduped.length,
      props: pr.length,
      lgbSamples: ratingStore.lgbSamples.length,
      lgbTrees: ratingStore.lgbTrees ? ratingStore.lgbTrees.length : 0,
      xgbTrees: ratingStore.xgbTrees ? ratingStore.xgbTrees.length : 0,
      calibration: ratingStore.calibration.probCal
    };
  }


  function buildScoreLookupIndex(scores = []) {
    const byId = new Map();
    const bySportTeam = new Map();
    const bySportMatchup = new Map();
    for (const s of scores) {
      if (!s) continue;
      if (s.id) byId.set(String(s.id), s);
      const sp = s.sport || "";
      const aFull = canonicalTeamKey(s.awayFull || s.away);
      const hFull = canonicalTeamKey(s.homeFull || s.home);
      const aShort = canonicalTeamKey(s.away);
      const hShort = canonicalTeamKey(s.home);
      for (const tk of [aFull, hFull, aShort, hShort]) {
        if (tk && !bySportTeam.has(`${sp}|${tk}`)) bySportTeam.set(`${sp}|${tk}`, s);
      }
      if (aShort && hShort) bySportMatchup.set(`${sp}|${canonicalTeamKey(`${s.away}@${s.home}`)}`, s);
    }
    return { byId, bySportTeam, bySportMatchup };
  }
  function findGameInIndex(idx, gameId, sport, matchup = "", teamKey = "") {
    if (!idx) return null;
    if (gameId && idx.byId.has(String(gameId))) return idx.byId.get(String(gameId));
    if (matchup) {
      const mHit = idx.bySportMatchup.get(`${sport || ""}|${canonicalTeamKey(matchup)}`);
      if (mHit) return mHit;
    }
    if (teamKey) return idx.bySportTeam.get(`${sport || ""}|${teamKey}`) || null;
    return null;
  }
  function isGameConcluded(g) {
    if (!g) return false;
    if (g.completed) return true;
    return /\b(FINAL|COMPLETED|FT|FULL TIME|ENDED|POST)\b/i.test(String(g.status || ""));
  }
  function isPropGameConcluded(p, scoreIdx = null) {
    const tk = canonicalTeamKey(p.team || "");
    const g = scoreIdx
      ? findGameInIndex(scoreIdx, p.gameId, p.sport, p.matchup, tk)
      : (state.scores.find(s => s.id === p.gameId)
        || state.scores.find(s => s.sport === p.sport && canonicalTeamKey(`${s.away}@${s.home}`) === canonicalTeamKey(p.matchup))
        || (tk ? state.scores.find(s => s.sport === p.sport && (canonicalTeamKey(s.away) === tk || canonicalTeamKey(s.home) === tk)) : null));
    return g ? isGameConcluded(g) : false;
  }
  function resolveGameTimestampForProp(p, scoreIdx = null) {
    const tk = canonicalTeamKey(p.team || "");
    const g = scoreIdx
      ? findGameInIndex(scoreIdx, p.gameId, p.sport, p.matchup, tk)
      : (state.scores.find(s => s.id === p.gameId)
        || state.scores.find(s => s.sport === p.sport && canonicalTeamKey(`${s.away}@${s.home}`) === canonicalTeamKey(p.matchup))
        || (tk ? state.scores.find(s => s.sport === p.sport && (canonicalTeamKey(s.away) === tk || canonicalTeamKey(s.home) === tk)) : null));
    if (g && Number(g.startTimestamp) > 0) return Number(g.startTimestamp);
    if (g && g.date) {
      const parsed = Date.parse(g.date);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    if (Number(p.startTimestamp) > 0) return Number(p.startTimestamp);
    if (p.date) {
      const parsed = Date.parse(p.date);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return 0;
  }
  function resolveGameTimeForProp(p, scoreIdx = null) {
    const tk = canonicalTeamKey(p.team || "");
    const g = scoreIdx
      ? findGameInIndex(scoreIdx, p.gameId, p.sport, p.matchup, tk)
      : (state.scores.find(s => s.id === p.gameId)
        || state.scores.find(s => s.sport === p.sport && canonicalTeamKey(`${s.away}@${s.home}`) === canonicalTeamKey(p.matchup))
        || (tk ? state.scores.find(s => s.sport === p.sport && (canonicalTeamKey(s.away) === tk || canonicalTeamKey(s.home) === tk)) : null));
    if (g) return fmtGameDateTime(g.startTimestamp, g.date, g.status);
    if ((Number(p.startTimestamp) > 0) || p.date) return fmtGameDateTime(p.startTimestamp, p.date, "Scheduled");
    return p.gameDateTime && !/TBD/i.test(p.gameDateTime) ? p.gameDateTime : "Date TBD";
  }

  const SHARP_BOOK_RANK = { pinnacle: 1, novig: 2, prophetx: 3, draftkings: 4, fanduel: 5, betmgm: 6, caesars: 7, bovada: 8, "espn bet": 9 };
  function computeInjuryUsageShock(playerKey, teamKey, market = "", sport = "", outByTeam = null) {
    if (!teamKey || !outByTeam) return 1.0;
    const outs = outByTeam.get(teamKey);
    if (!outs || !outs.length) return 1.0;
    let totalImpact = 0, qbOut = false;
    const mktU = String(market || "").toUpperCase();
    const sp = String(sport || "other").toLowerCase();
    for (const o of outs) {
      if (o.pk === playerKey) continue;
      totalImpact += o.impact;
      if (sp === "football" && /QB/i.test(o.pos || "")) qbOut = true;
    }
    if (qbOut && /REC|YDS|TD/i.test(mktU) && !/RUSH/i.test(mktU)) return 0.90;
    if (qbOut && /RUSH|ATT/i.test(mktU)) return 1.06;
    const elas = /REB|BOARD/i.test(mktU) ? 0.30 : (/AST|PASS/i.test(mktU) ? 0.42 : 0.45);
    return clamp(1 + Math.min(0.12, totalImpact * elas), 0.88, 1.12);
  }

  function buildEvaluatedProps(rawProps) {
    rawProps = (Array.isArray(rawProps) ? rawProps : []).filter(p => p && p.player && p.line !== null && p.line !== "" && Number.isFinite(Number(p.line)));
    const useFullSim = rawProps.length <= 1500;
    const scoreIdx = buildScoreLookupIndex(state.scores);
    const outByTeam = new Map();
    if (ratingStore.injuries.size > 0) {
      for (const [injPk, injObj] of ratingStore.injuries.entries()) {
        const sc = String(injObj?.statusCode || "").toLowerCase();
        if (!/^(out|out_first_half|injured_list|suspended|doubtful)$/.test(sc)) continue;
        const tk = canonicalTeamKey(injObj.team || "");
        if (!tk) continue;
        const pStat = ratingStore.playerStats.get(injPk);
        const rawImp = pStat ? clamp(computePlayerCompositeValue(pStat) / 30, 0.04, 0.28) : 0.08;
        const impact = sc === "doubtful" ? rawImp * 0.5 : rawImp;
        if (!outByTeam.has(tk)) outByTeam.set(tk, []);
        outByTeam.get(tk).push({ pk: injPk, impact, pos: injObj.position || pStat?.position || "" });
      }
    }
    const sharpAnchorMap = new Map();
    for (const p of rawProps) {
      if (!p || !p.player || !Number.isFinite(Number(p.line))) continue;
      const bKey = String(p.sportsbook || "").toLowerCase();
      const rank = SHARP_BOOK_RANK[bKey] || 99;
      if (rank >= 99) continue;
      const hasO = p.overOdds !== null && p.overOdds !== undefined && p.overOdds !== "" && Number.isFinite(Number(p.overOdds)) && Number(p.overOdds) !== 0;
      const hasU = p.underOdds !== null && p.underOdds !== undefined && p.underOdds !== "" && Number.isFinite(Number(p.underOdds)) && Number(p.underOdds) !== 0;
      if (!hasO || !hasU) continue;
      const k = `${canonicalPlayerKey(p.player)}|${normalizePlayerStatKey(p.market, p.sport)}|${Number(p.line)}`;
      const cur = sharpAnchorMap.get(k);
      if (!cur || rank < cur.rank) {
        const [pwr] = noVigTwoWay(p.overOdds, p.underOdds);
        const [shn] = shinNoVig([p.overOdds, p.underOdds]);
        sharpAnchorMap.set(k, { rank, nvOver: 0.5 * (pwr + shn), book: p.sportsbook });
      }
    }
    const evaluated = rawProps.map(p => {
      const profile = getPlayerStatProfile(p.player, p.market, p.sport), line = Number(p.line);
      const hasProfile = Boolean(profile && profile.count >= 2);
      let projection, sd, rSpecific = null, overHits = 0, underHits = 0, totalRecent = 0, hitRateOverPct = 50.0, hitRateUnderPct = 50.0;
      const cv = getStatDispersionCV(p.market, p.sport);

      const pk = canonicalPlayerKey(p.player);
      const resolvedTeam = (p.team && p.team !== p.league && !/^Team\s+/i.test(p.team)) ? p.team : (profile?.team || p.team);
      const inj = ratingStore.injuries.get(pk) || null;
      const lin = ratingStore.lineups.get(pk) || null;
      const teamInj = ratingStore.teamInjuries.get(canonicalTeamKey(resolvedTeam || "")) || { outCount: 0, doubtfulCount: 0 };
      const injCode = String(inj?.statusCode || "").toLowerCase();
      const isOut = /^(out|out_first_half|injured_list|suspended)$/.test(injCode);
      const isDoubtful = injCode === "doubtful";
      const isQuestionable = /^(questionable|game_time_decision|day_to_day)$/.test(injCode);
      const injMult = isOut ? 0.0 : (isDoubtful ? 0.93 : (isQuestionable ? 0.975 : 1.0));
      const usageShock = (!isOut && teamInj.outCount > 0)
        ? computeInjuryUsageShock(pk, canonicalTeamKey(resolvedTeam || ""), p.market, p.sport, outByTeam)
        : 1.0;

      const tkProp = canonicalTeamKey(resolvedTeam || "");
      const matchedGame = findGameInIndex(scoreIdx, p.gameId, p.sport, p.matchup, tkProp);
      let isHomePlayer = false, oppTeamName = "", oppDefMult = 1.0, paceMult = 1.0, homeMult = 1.0;
      const starterMult = lin?.role === "starter" ? 1.02 : 1.0;
      if (matchedGame) {
        const hKeyG = canonicalTeamKey(matchedGame.homeFull || matchedGame.home);
        const aKeyG = canonicalTeamKey(matchedGame.awayFull || matchedGame.away);
        isHomePlayer = tkProp && (tkProp === hKeyG || tkProp === canonicalTeamKey(matchedGame.home));
        oppTeamName = isHomePlayer ? (matchedGame.awayFull || matchedGame.away) : (matchedGame.homeFull || matchedGame.home);
        const oppFeat = oppTeamName ? getTeamFeature(p.sport, oppTeamName, p.league) : null;
        if (oppFeat && oppFeat.games >= 2) oppDefMult = clamp(1 + 0.35 * (oppFeat.def - 1), 0.88, 1.12);
        const lgAvg2 = getLeagueScoringBaseline(p.sport, p.league).avg * 2;
        if (Number.isFinite(Number(matchedGame.overUnder)) && matchedGame.overUnder > 0 && lgAvg2 > 0) {
          paceMult = clamp(1 + 0.20 * ((Number(matchedGame.overUnder) / lgAvg2) - 1), 0.92, 1.08);
        }
        homeMult = isHomePlayer ? 1.015 : 0.985;
      }
      const absSpread = Math.abs(Number(matchedGame?.homeSpread) || 0);
      const isCountingStat = /point|pts|assist|ast|pass|rush|rec|yard|goal|shot|pra/i.test(String(p.market || ""));
      const blowoutMult = (absSpread >= 12.5 && isCountingStat && /^(basketball|football)$/.test(p.sport || "")) ? 0.965 : 1.0;
      const propSit = matchedGame ? computeSituationalModifiers(matchedGame, p.sport) : { totalMult: 1.0, passMult: 1.0 };
      const isPassOrRec = /pass|rec|comp|att|td/i.test(String(p.market || ""));
      const sitPropMult = isCountingStat ? (propSit.totalMult * (isPassOrRec ? propSit.passMult : 1.0)) : 1.0;
      const contextMult = isOut ? 1.0 : clamp(oppDefMult * paceMult * homeMult * starterMult * injMult * usageShock * blowoutMult * sitPropMult, 0.75, 1.25);

      if (hasProfile) {
        const bayes = bayesianPropShrinkage({ line, profile, sport: p.sport, market: p.market });
        const rawBayes = bayes.bayesMean * contextMult;
        const bbProjNum = Number(p.bbProjection);
        projection = Number((Number.isFinite(bbProjNum) && bbProjNum > 0 ? (0.70 * rawBayes + 0.30 * bbProjNum) : rawBayes).toFixed(2));
        const priorSd = Math.max(0.4, Math.abs(line) * cv);
        const empSd = Number.isFinite(profile.sd) && profile.sd > 0 ? profile.sd : priorSd;
        const wSd = Math.min(20, profile.count) / (Math.min(20, profile.count) + 4);
        sd = Math.max(0.35, Math.sqrt(wSd * empSd * empSd + (1 - wSd) * priorSd * priorSd));
        rSpecific = profile.rSpecific;
        const recent = Array.isArray(profile.recentVals) && profile.recentVals.length ? profile.recentVals : [];
        if (recent.length) {
          totalRecent = recent.length;
          overHits = recent.filter(v => v > line).length;
          underHits = recent.filter(v => v < line).length;
          const decided = Math.max(1, overHits + underHits);
          let wOver = 0, wUnder = 0;
          for (let ri = 0; ri < recent.length; ri++) {
            const age = recent.length - 1 - ri;
            const rw = Math.exp(-0.10 * age);
            if (recent[ri] > line) wOver += rw;
            else if (recent[ri] < line) wUnder += rw;
          }
          const wDecided = Math.max(1e-6, wOver + wUnder);
          hitRateOverPct = Number(((0.5 * (overHits / decided) + 0.5 * (wOver / wDecided)) * 100).toFixed(1));
          hitRateUnderPct = Number(((0.5 * (underHits / decided) + 0.5 * (wUnder / wDecided)) * 100).toFixed(1));
        } else {
          const baseP = computePropOverUnderProb({ line, projection, sd, market: p.market, sport: p.sport }).overProb;
          hitRateOverPct = Number((baseP * 100).toFixed(1));
          hitRateUnderPct = Number(((1 - baseP) * 100).toFixed(1));
        }
      } else {
        const altShift = p.oddsType === "goblin" ? 1.035 : (p.oddsType === "demon" ? 0.965 : 1.0);
        projection = Number.isFinite(Number(p.bbProjection)) ? Number(Number(p.bbProjection).toFixed(2)) : Number((line * altShift).toFixed(2));
        sd = Math.max(0.45, Math.abs(line) * cv);
        if (Number.isFinite(Number(p.bbHitRate))) {
          hitRateOverPct = p.bbSignal === "UNDER" ? Number((100 - Number(p.bbHitRate)).toFixed(1)) : Number(p.bbHitRate);
          hitRateUnderPct = Number((100 - hitRateOverPct).toFixed(1));
        } else {
          const baseP = computePropOverUnderProb({ line, projection, sd, market: p.market, sport: p.sport }).overProb;
          hitRateOverPct = Number((baseP * 100).toFixed(1));
          hitRateUnderPct = Number(((1 - baseP) * 100).toFixed(1));
        }
      }

      const mcCount = Math.max(100, Math.min(2000, Number(state.dataSettings?.mcTrials) || 450));
      const probRes = computePropOverUnderProb({ line, projection, sd, market: p.market, sport: p.sport, rSpecific });
      const seedKey = `${p.player}|${p.market}|${line}|${p.sport}`;
      let mcOverProb = probRes.overProb, mcmcOverProb = probRes.overProb, mcmcCi = [projection - sd, projection + sd], mcmcRhat = 1.000;
      if (hasProfile || useFullSim) {
        const mcRes = runPropMonteCarlo({ line, projection, sd, sport: p.sport, dist: probRes.dist, market: p.market || "", seedKey, trials: hasProfile ? mcCount : Math.min(200, mcCount) });
        mcOverProb = mcRes.mcOverProb;
        if (hasProfile && probRes.dist !== "POISSON_BINOMIAL") {
          const ctxRecentVals = (profile?.recentVals || []).map(v => Math.max(0, Number((v * contextMult).toFixed(2))));
          const mcmcRes = runMcmcPropPosterior({ line, bayesMean: projection, sd, dist: probRes.dist, recentVals: ctxRecentVals, sport: p.sport, seedKey });
          mcmcOverProb = mcmcRes.converged ? mcmcRes.mcmcOverProb : probRes.overProb;
          mcmcRhat = mcmcRes.rHat || 1.000;
          mcmcCi = [Number(mcmcRes.ciLow.toFixed(2)), Number(mcmcRes.ciHigh.toFixed(2))];
        }
      }

      // The calibration temperature is fitted on computePropOverUnderProb output
      // (prop-calibration.js), so calibrate that analytic probability first.
      // Applying it to the full ensemble would use a mapping never fitted.
      const calibratedAnalyticOver = calibratePropProbability(probRes.overProb, p.sport);
      const hasBbProb = p.source === "BetBetter" && Number.isFinite(Number(p.bbWinProb));
      let rawEnsembleOver = hasProfile
        ? blendLogitProbability(calibratedAnalyticOver, blendLogitProbability(mcOverProb, mcmcOverProb, 0.45), 0.50)
        : blendLogitProbability(calibratedAnalyticOver, mcOverProb, 0.35);
      if (hasBbProb) {
        const bbOverP = p.bbSignal === "UNDER" ? clampProb(1 - Number(p.bbWinProb)) : clampProb(Number(p.bbWinProb));
        rawEnsembleOver = hasProfile ? blendLogitProbability(rawEnsembleOver, bbOverP, 0.40) : bbOverP;
      }

      const hasOverOdds = p.overOdds !== null && p.overOdds !== undefined && p.overOdds !== "" && Number.isFinite(Number(p.overOdds)) && Number(p.overOdds) !== 0;
      const hasUnderOdds = p.underOdds !== null && p.underOdds !== undefined && p.underOdds !== "" && Number.isFinite(Number(p.underOdds)) && Number(p.underOdds) !== 0;
      const hasBothOdds = hasOverOdds && hasUnderOdds;
      let ownNvOver = rawEnsembleOver;
      if (hasBothOdds) {
        const [pwrOver] = noVigTwoWay(p.overOdds, p.underOdds);
        const [shinOver] = shinNoVig([p.overOdds, p.underOdds]);
        ownNvOver = 0.5 * (pwrOver + shinOver);
      }
      const sharpRef = sharpAnchorMap.get(`${canonicalPlayerKey(p.player)}|${normalizePlayerStatKey(p.market, p.sport)}|${line}`);
      const nvOver = (sharpRef && (p.sportsbook === "PrizePicks" || !hasBothOdds)) ? sharpRef.nvOver : ownNvOver;
      const blendedOver = (hasBbProb && !hasProfile && !p.hasBookOdds) ? rawEnsembleOver : blendLogitProbability(nvOver, rawEnsembleOver, state.settings.bbWeight);
      const blendedUnder = clampProb(1 - blendedOver);

      const minEvTh = Number.isFinite(Number(state.dataSettings?.minEvPct)) ? Number(state.dataSettings.minEvPct) : 1.5;
      const minProbTh = (Number.isFinite(Number(state.dataSettings?.minWinProbPct)) ? Number(state.dataSettings.minWinProbPct) : 52.5) / 100;
      const strongHitTh = Number.isFinite(Number(state.dataSettings?.strongHitRatePct)) ? Number(state.dataSettings.strongHitRatePct) : 60;

      const overOnly = String(p.allowedWagerTypes || "").toLowerCase() === "over";
      const evOverRaw = hasBothOdds ? expectedValue(blendedOver, p.overOdds) : null;
      const evUnderRaw = (!overOnly && hasBothOdds) ? expectedValue(blendedUnder, p.underOdds) : null;
      const evOver = Number.isFinite(evOverRaw) ? evOverRaw * 100 : null;
      const evUnder = Number.isFinite(evUnderRaw) ? evUnderRaw * 100 : null;

      const bestSideByEv = hasBothOdds
        ? ((overOnly || (evOver ?? -999) >= (evUnder ?? -999)) ? "OVER" : "UNDER")
        : (blendedOver >= 0.5 ? "OVER" : "UNDER");
      const bestSideProb = bestSideByEv === "OVER" ? blendedOver : blendedUnder;
      const bestSideOdds = bestSideByEv === "OVER" ? (hasOverOdds ? Number(p.overOdds) : null) : (hasUnderOdds ? Number(p.underOdds) : null);
      const bestSideEv = hasBothOdds ? (bestSideByEv === "OVER" ? evOver : evUnder) : null;
      const bestSideImp = impliedProb(bestSideOdds);
      const bestSideEdgePct = (hasBothOdds && Number.isFinite(bestSideImp)) ? (bestSideProb - bestSideImp) * 100 : null;
      const propProbOk = (hasBothOdds && Number.isFinite(bestSideEdgePct))
        ? (Number(bestSideOdds) > 0 ? (bestSideEdgePct >= 1.0) : (bestSideProb >= minProbTh || bestSideEdgePct >= 1.5))
        : false;

      let signal = "PASS";
      let sideLean = bestSideByEv;
      let chosenProb = bestSideProb;
      let bestEv = bestSideEv;
      if (hasBothOdds && Number.isFinite(bestSideEv) && bestSideEv >= minEvTh && propProbOk) {
        signal = bestSideByEv;
      }
      const effHitForRec = sideLean === "UNDER" ? hitRateUnderPct : hitRateOverPct;
      const strongHitOk = totalRecent > 0 ? (effHitForRec >= strongHitTh) : (chosenProb >= 0.62);
      const leanHitOk = totalRecent > 0 ? (effHitForRec >= 52) : true;
      let playRec = !hasBothOdds
        ? "NO PRICE"
        : (signal === "PASS"
          ? (chosenProb >= 0.525 && leanHitOk && (bestEv ?? -1) >= 0 ? `LEAN ${sideLean}` : "SKIP")
          : ((chosenProb >= 0.59 && strongHitOk && (bestEv ?? -1) >= minEvTh + 1.0) ? `STRONG ${signal}` : `PLAY ${signal}`));

      const chosenOdds = sideLean === "OVER" ? (hasOverOdds ? Number(p.overOdds) : null) : (hasUnderOdds ? Number(p.underOdds) : null);
      const breakEvenProb = hasBothOdds ? impliedProb(chosenOdds) : null;
      const injSdPenalty = isDoubtful ? 0.06 : (isQuestionable ? 0.03 : 0);
      const zProb = (projection - line) / Math.max(0.35, sd);
      const phiZ = Math.exp(-0.5 * zProb * zProb) / Math.sqrt(2 * Math.PI);
      const postSd = clamp(((mcmcCi[1] - mcmcCi[0]) / (3.29 * Math.max(0.35, sd))) * phiZ, 0.01, 0.25) + injSdPenalty;
      let { kellyPct: propKelly, tailLossEstimate } = hasBothOdds
        ? quantKellySizing(chosenProb, chosenOdds, Number.isFinite(postSd) ? postSd : 0.04, state.settings.kellyMult)
        : { kellyPct: 0, tailLossEstimate: 0 };
      if (isOut) { signal = "PASS"; playRec = "OUT / SKIP"; propKelly = 0; tailLossEstimate = 0; }
      const hasExternalProjection = p.bbProjection !== null && p.bbProjection !== undefined && p.bbProjection !== "" && Number.isFinite(Number(p.bbProjection)) && Number(p.bbProjection) > 0;
      const missingModelData = !hasProfile && !hasExternalProjection && !hasBbProb;
      if (missingModelData) { signal = "PASS"; playRec = "MISSING MODEL DATA"; propKelly = 0; tailLossEstimate = 0; }
      const injuryBadge = isOut
        ? { label: "OUT", cls: "bg-rose-500/20 text-rose-300 border border-rose-500/30", title: inj?.injuryType || "Out" }
        : (isDoubtful
          ? { label: "DOUBT", cls: "bg-amber-500/20 text-amber-300 border border-amber-500/30", title: inj?.injuryType || "Doubtful" }
          : (isQuestionable
            ? { label: "Q", cls: "bg-amber-500/15 text-amber-300 border border-amber-500/25", title: inj?.injuryType || "Questionable" }
            : null));
      const lineupBadge = lin?.role === "starter"
        ? { label: lin.status === "confirmed" ? "STARTER" : "EXP START", cls: "bg-sky-500/15 text-sky-300 border border-sky-500/25" }
        : null;
      const edgePct = (hasBothOdds && Number.isFinite(breakEvenProb)) ? Number(((chosenProb - breakEvenProb) * 100).toFixed(1)) : null;
      const confidenceLabel = p.bbConfidence || (chosenProb >= 0.62 ? "Strong" : (chosenProb >= 0.57 ? "Good" : (chosenProb >= 0.53 ? "Lean" : "Toss-Up")));
      const effectiveFairOdds = Number.isFinite(Number(p.bbFairOdds)) ? Number(p.bbFairOdds) : probToAmerican(chosenProb);
      const displayPlayRec = (missingModelData || isOut) ? playRec : (p.bbVerdict || playRec);

      const modelPct = getEmpiricalBinConfidence(chosenProb);
      const effectiveHitRate = sideLean === "UNDER" ? hitRateUnderPct : hitRateOverPct;
      const sampleLabel = totalRecent > 0
        ? `${sideLean === "UNDER" ? underHits : overHits}/${totalRecent} ${sideLean === "UNDER" ? "U" : "O"}`
        : (profile ? `n=${profile.count}` : "Market Prior");

      const pWithTeam = resolvedTeam !== p.team ? { ...p, team: resolvedTeam } : p;
      const resolvedStartTs = Number(pWithTeam.startTimestamp) > 0 ? Number(pWithTeam.startTimestamp) : resolveGameTimestampForProp(pWithTeam, scoreIdx);
      return {
        ...pWithTeam, missingModelData, actionable: !missingModelData && !isOut && signal !== "PASS", startTimestamp: resolvedStartTs || pWithTeam.startTimestamp || 0, gameDateTime: resolveGameTimeForProp(pWithTeam, scoreIdx), espnResolved: Boolean(profile?.espnResolved),
        gamesPlayed: profile?.gamesPlayed || 0, seasonAvg: profile?.curSeasonAvg ?? profile?.avg ?? projection, lastSeasonAvg: profile?.lastSeasonAvg ?? null,
        projection, sd: Number(sd.toFixed(2)), dist: probRes.dist, equation: probRes.equation,
        mcOverProb, mcmcOverProb, mcmcCi, mcmcRhat, propKelly, tailLossEstimate, breakEvenProb, edgePct, confidenceLabel,
        nvOver, rSpecific, offeredLine: line, espnCalibrated: hasProfile, playRec: displayPlayRec, fairOdds: effectiveFairOdds,
        blendedOver, blendedUnder, chosenProb, modelPct, hitRate: effectiveHitRate, sampleLabel, signal, sideLean,
        contextMeta: { oppDefMult: Number(oppDefMult.toFixed(3)), paceMult: Number(paceMult.toFixed(3)), homeMult: Number(homeMult.toFixed(3)), starterMult: Number(starterMult.toFixed(3)), injMult: Number(injMult.toFixed(3)), usageBoost: Number(usageShock.toFixed(3)), oppTeam: oppTeamName }, injuryBadge, lineupBadge, evPct: Number.isFinite(bestEv) ? Number(bestEv.toFixed(1)) : null, recentVals: profile?.recentVals || []
      };
    });
    const portInputs = evaluated.filter(p => p.signal !== "PASS" && p.propKelly > 0).map(p => ({
      id: p.id, gameId: p.gameId, sport: p.sport, market: p.market, player: p.player, team: p.team,
      prob: p.chosenProb, odds: p.sideLean === "OVER" ? p.overOdds : p.underOdds,
      ev: p.evPct / 100, posteriorSd: 0.04
    }));
    const portOut = new Map(solvePortfolioKelly(portInputs, 0.25, state.settings.kellyMult).map(b => [b.id, b.portfolioKellyPct]));
    for (const p of evaluated) {
      if (portOut.has(p.id)) p.propKelly = portOut.get(p.id);
    }
    // Cross-book line shopping deltas (same player + market + line across books)
    const bookGroups = new Map();
    for (const p of evaluated) {
      const k = `${canonicalPlayerKey(p.player)}|${String(p.market || "").toUpperCase()}|${p.line}`;
      if (!bookGroups.has(k)) bookGroups.set(k, []);
      bookGroups.get(k).push(p);
    }
    for (const grp of bookGroups.values()) {
      if (grp.length < 2) continue;
      for (const p of grp) {
        const isUnder = p.sideLean === "UNDER";
        const myOdds = Number(isUnder ? p.underOdds : p.overOdds);
        if (!Number.isFinite(myOdds) || myOdds === 0) continue;
        let bestOdds = myOdds, bestBook = p.sportsbook || "ESPN BET";
        for (const q of grp) {
          const qOdds = Number(isUnder ? q.underOdds : q.overOdds);
          if (Number.isFinite(qOdds) && qOdds !== 0 && qOdds > bestOdds) {
            bestOdds = qOdds;
            bestBook = q.sportsbook || "ESPN BET";
          }
        }
        p.bestBook = bestBook;
        p.bestBookOdds = bestOdds;
        const impMy = impliedProb(myOdds), impBest = impliedProb(bestOdds);
        p.lineShopDeltaCents = (bestOdds > myOdds && Number.isFinite(impMy) && Number.isFinite(impBest)) ? Math.round((impMy - impBest) * 1000) / 10 : 0;
      }
    }
    return evaluated;
  }

  function evaluateAllProps() {
    state.props = buildEvaluatedProps(state.props);
    state.betBetterProps = buildEvaluatedProps(state.betBetterProps || []);
  }
  function pickSportsbookLineForGame(g) {
    const books = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds : [];
    const sel = state.filters.sportsbook || "PRIMARY";
    if (!books.length) return { bookName: g.bookName || "ESPN BET", homeMl: g.homeMl, awayMl: g.awayMl, drawMl: g.drawMl, spread: g.homeSpread, homeSpreadOdds: g.homeSpreadOdds ?? null, awaySpreadOdds: g.awaySpreadOdds ?? null, overUnder: g.overUnder };
    if (sel === "BEST") {
      // Pick book with best combined valid ML price (fallback to first book if none have both MLs)
      const validMlBooks = books.filter(b => Number.isFinite(Number(b?.homeMl)) && Number(b.homeMl) !== 0 && Number.isFinite(Number(b?.awayMl)) && Number(b.awayMl) !== 0);
      const pool = validMlBooks.length ? validMlBooks : books;
      let best = pool[0];
      for (const b of pool) {
        const curScore = (decimalFromAmerican(b.homeMl) || 0) + (decimalFromAmerican(b.awayMl) || 0);
        const bestScore = (decimalFromAmerican(best.homeMl) || 0) + (decimalFromAmerican(best.awayMl) || 0);
        if (curScore > bestScore) best = b;
      }
      return { bookName: `${best.providerName} (Best)`, ...best };
    }
    if (sel !== "PRIMARY") {
      const match = books.find(b => String(b.providerName || "").toLowerCase() === sel.toLowerCase());
      if (match) return { bookName: match.providerName, ...match };
    }
    const primary = books.find(b => b.providerId === "58") || books[0];
    return { bookName: primary.providerName, ...primary };
  }

  let _matchupsEvalCache = { key: "", rows: [] };
  function evaluateGolfTournament(tournament, { trials = 1600 } = {}) {
    if (!tournament || !Array.isArray(tournament.players) || !tournament.players.length) {
      return { ...(tournament || {}), evaluatedPlayers: [] };
    }
    const players = tournament.players.slice(0, 160);
    const n = players.length;
    const isDone = Boolean(tournament.completed);
    const curRnd = Math.max(1, Number(tournament.currentRound) || 1);
    const remRounds = isDone ? 0 : Math.max(0.5, 4 - (curRnd - 1) * 0.85);
    const sigmaTotal = isDone ? 0.01 : Math.sqrt(remRounds) * 2.85;
    const cutRank = Math.min(n, 65);

    const baseMean = new Float64Array(n);
    const sgRound = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const pl = players[i];
      const pKey = `golf:${canonicalTeamKey(pl.name)}`;
      const elo = ratingStore.elo.get(pKey) ?? (1540 - Math.min(120, (pl.order || i + 1) * 1.4));
      const sgPerRnd = clamp((elo - 1500) / 140, -1.8, 2.2);
      sgRound[i] = sgPerRnd;
      const curPar = Number.isFinite(Number(pl.toPar)) ? Number(pl.toPar) : 0;
      baseMean[i] = curPar - sgPerRnd * remRounds;
    }

    const winHits = new Float64Array(n);
    const top5Hits = new Int32Array(n);
    const top10Hits = new Int32Array(n);
    const cutHits = new Int32Array(n);
    const sumProj = new Float64Array(n);

    if (isDone) {
      const idxOrder = Array.from({ length: n }, (_, i) => i).sort((a, b) => (players[a].toPar - players[b].toPar) || (players[a].order - players[b].order));
      for (let r = 0; r < n; r++) {
        const idx = idxOrder[r];
        if (r === 0) winHits[idx] = trials;
        if (r < 5) top5Hits[idx] = trials;
        if (r < 10) top10Hits[idx] = trials;
        if (r < cutRank) cutHits[idx] = trials;
        sumProj[idx] = (Number(players[idx].toPar) || 0) * trials;
      }
    } else {
      const rng = mulberry32(seededHash(`golf|${tournament.id}|${curRnd}|${n}`));
      const simScores = new Float64Array(n);
      const prevZ = new Float64Array(n);
      const orderArr = Array.from({ length: n }, (_, i) => i);
      for (let tr = 0; tr < trials; tr++) {
        const anti = (tr % 2 === 1);
        for (let i = 0; i < n; i++) {
          if (!anti) prevZ[i] = sampleStandardNormal(rng);
          const z = anti ? -prevZ[i] : prevZ[i];
          const sc = baseMean[i] + z * sigmaTotal;
          simScores[i] = sc;
          sumProj[i] += sc;
        }
        orderArr.sort((a, b) => simScores[a] - simScores[b]);
        winHits[orderArr[0]] += 1;
        for (let r = 0; r < n; r++) {
          const idx = orderArr[r];
          if (r < 5) top5Hits[idx]++;
          if (r < 10) top10Hits[idx]++;
          if (r < cutRank) cutHits[idx]++;
        }
      }
    }

    const evaluatedPlayers = players.map((pl, i) => {
      const winProb = clampProb(winHits[i] / trials);
      const top5Prob = clampProb(top5Hits[i] / trials);
      const top10Prob = clampProb(top10Hits[i] / trials);
      const makeCutProb = curRnd >= 3 && !/CUT|WD|DQ/i.test(String(pl.pos || pl.statusText || "")) ? 0.995 : clampProb(cutHits[i] / trials);
      const projToPar = Number((sumProj[i] / trials).toFixed(1));
      return {
        ...pl,
        winProbPct: Number((winProb * 100).toFixed(1)),
        top5ProbPct: Number((top5Prob * 100).toFixed(1)),
        top10ProbPct: Number((top10Prob * 100).toFixed(1)),
        makeCutProbPct: Number((makeCutProb * 100).toFixed(1)),
        projToPar,
        projToParDisplay: projToPar === 0 ? "E" : (projToPar > 0 ? `+${projToPar}` : `${projToPar}`),
        projSgRound: Number(sgRound[i].toFixed(2)),
        fairWinOdds: probToAmerican(winProb)
      };
    }).sort((a, b) => (b.winProbPct - a.winProbPct) || (a.projToPar - b.projToPar));

    return { ...tournament, evaluatedPlayers };
  }

  function evaluateAllMatchups(gamesList = state.scores) {
    const isDefaultList = gamesList === state.scores;
    const cal = ratingStore.calibration.probCal || {};
    const cacheKey = isDefaultList ? `${_engineVersion}|${state.scores.length}|${(state.standings||[]).length}|${state.lastUpdated}|${state.settings.bbWeight}|${state.settings.kellyMult}|${state.filters.sportsbook}|${state.dataSettings.mcTrials}|${state.dataSettings.minEvPct}|${state.dataSettings.minWinProbPct}|${cal.temp}|${cal.bias}|${cal.sampleCount}|${(state.betBetterPredictions||[]).length}|${(state.betBetterRankings||[]).length}|${_cacheContentSignature()}` : "";
    if (isDefaultList && _matchupsEvalCache.key === cacheKey && _matchupsEvalCache.rows.length) {
      return _matchupsEvalCache.rows;
    }
    const evaluated = (gamesList || []).filter(g => g && !isGameConcluded(g)).map(g => {
      const validName = n => Boolean(n && !/^(TBD|TBA|Unknown|Team\s*\d*)$/i.test(String(n).trim()));
      const missingModelData = !validName(g.homeFull || g.home) || !validName(g.awayFull || g.away) || canonicalTeamKey(g.homeFull || g.home) === canonicalTeamKey(g.awayFull || g.away);
      const line = pickSportsbookLineForGame(g);
      const effHomeMl = line.homeMl, effAwayMl = line.awayMl, effHomeSpread = line.spread;
      const hasMlLine = Number.isFinite(Number(effHomeMl)) && Number(effHomeMl) !== 0 && Number.isFinite(Number(effAwayMl)) && Number(effAwayMl) !== 0;
      const effHomeSpOdds = line.homeSpreadOdds, effAwaySpOdds = line.awaySpreadOdds;
      let [nvAway, nvHome] = hasMlLine ? noVigTwoWay(effAwayMl, effHomeMl) : [0.5, 0.5];
      let soccer3Way = null;
      const drawMlVal = parseFloat(line.drawMl ?? g.drawMl);
      if (g.sport === "soccer" && hasMlLine && Number.isFinite(drawMlVal) && drawMlVal !== 0) {
        const [pA3, pD3, pH3] = noVigMultiWay([effAwayMl, drawMlVal, effHomeMl]);
        nvHome = clampProb(pH3 + 0.5 * pD3);
        nvAway = clampProb(pA3 + 0.5 * pD3);
        soccer3Way = { pH3, pD3, pA3 };
      }
      let sharpBaseProbHome = nvHome;
      if (Array.isArray(g.allOdds) && g.allOdds.length > 1) {
        let wSum = 0, logitSum = 0;
        for (const bk of g.allOdds) {
          const bH = Number(bk?.homeMl), bA = Number(bk?.awayMl);
          if (!Number.isFinite(bH) || !Number.isFinite(bA) || bH === 0 || bA === 0) continue;
          const rank = SHARP_BOOK_RANK[String(bk.providerName || "").toLowerCase()] || 10;
          const w = 1 / Math.max(1, rank);
          const [, pwrH] = noVigTwoWay(bA, bH);
          const [, shnH] = shinNoVig([bA, bH]);
          const pCons = clampProb(0.5 * (pwrH + shnH));
          const pConsShare = g.sport === "soccer" && soccer3Way ? toPointsShare(pCons, soccer3Way.pD3) : pCons;
          wSum += w;
          logitSum += w * safeLogit(pConsShare);
        }
        if (wSum > 0) sharpBaseProbHome = clampProb(sigmoid(logitSum / wSum));
      }
      const sim = runEnsembleSimulationForMatchup({
        awayName: g.awayFull || g.away, homeName: g.homeFull || g.home,
        sportCat: g.sport, leagueCode: g.league, baseProbHome: sharpBaseProbHome, spreadNum: effHomeSpread,
        baseProbIsWinProb: g.sport === "soccer" && !soccer3Way,
        gameObj: { ...g, overUnder: line.overUnder }
      });
      // Soccer 3-way draw probability integration (Dixon-Coles + marb0r0/app1 + footballd3 + MC + 3-way Shin market)
      const isSoccer = g.sport === "soccer";
      const modelDrawProb = isSoccer
        ? clampProb(0.65 * sim.dcDrawProb + 0.35 * (sim.mcGameSim?.mcDrawProb ?? sim.dcDrawProb))
        : 0;
      let mlDrawProb = isSoccer
        ? (soccer3Way ? blendLogitProbability(soccer3Way.pD3, modelDrawProb, state.settings.bbWeight) : modelDrawProb)
        : 0;
      // A two-way soccer price is conditional on no draw. Convert it with the
      // model draw estimate before blending it with the points-share model.
      const nvHomeShare = isSoccer ? (soccer3Way ? nvHome : toPointsShare(nvHome, mlDrawProb)) : nvHome;
      const nvAwayShare = isSoccer ? (soccer3Way ? nvAway : toPointsShare(nvAway, mlDrawProb)) : nvAway;
      const mlHomeShare = blendLogitProbability(nvHomeShare, sim.probHome, state.settings.bbWeight);
      const mlAwayShare = clampProb(1 - mlHomeShare);
      let mlHomeProb = mlHomeShare, mlAwayProb = mlAwayShare;
      if (isSoccer) {
        const ratio = clamp((mlHomeShare - 0.5 * mlDrawProb) / Math.max(1e-6, 1 - mlDrawProb), 1e-4, 1 - 1e-4);
        mlHomeProb = clampProb((1 - mlDrawProb) * ratio);
        mlAwayProb = clampProb((1 - mlDrawProb) * (1 - ratio));
      }
      if (isSoccer) {
        [mlHomeProb, mlAwayProb, mlDrawProb] = normalizeBoundedThreeWay(mlHomeProb, mlAwayProb, mlDrawProb);
      }
      const effNvHome = soccer3Way ? soccer3Way.pH3 : (isSoccer ? clampProb((1 - mlDrawProb) * nvHome) : nvHome);
      const effNvAway = soccer3Way ? soccer3Way.pA3 : (isSoccer ? clampProb((1 - mlDrawProb) * nvAway) : nvAway);
      const effNvDraw = soccer3Way ? soccer3Way.pD3 : mlDrawProb;
      const mlHomeEv = hasMlLine ? expectedValue(mlHomeProb, effHomeMl) * 100 : -99;
      const mlAwayEv = hasMlLine ? expectedValue(mlAwayProb, effAwayMl) * 100 : -99;
      const mlDrawEv = (soccer3Way && Number.isFinite(drawMlVal) && drawMlVal !== 0) ? expectedValue(mlDrawProb, drawMlVal) * 100 : -99;
      let mlRecSide = Math.abs(mlHomeEv - mlAwayEv) > 1e-6 ? (mlHomeEv >= mlAwayEv ? "HOME" : "AWAY") : ((mlHomeProb - effNvHome) >= (mlAwayProb - effNvAway) ? "HOME" : "AWAY");
      if (soccer3Way && mlDrawEv > Math.max(mlHomeEv, mlAwayEv) && mlDrawEv > 0) mlRecSide = "DRAW";
      const mlRecTeam = mlRecSide === "DRAW" ? "DRAW" : (mlRecSide === "HOME" ? g.home : g.away);
      const mlRecOdds = mlRecSide === "DRAW" ? drawMlVal : (mlRecSide === "HOME" ? effHomeMl : effAwayMl);
      const mlRecProb = mlRecSide === "DRAW" ? mlDrawProb : (mlRecSide === "HOME" ? mlHomeProb : mlAwayProb);
      const mlNoVig = mlRecSide === "DRAW" ? effNvDraw : (mlRecSide === "HOME" ? effNvHome : effNvAway);
      const mlEv = mlRecSide === "DRAW" ? mlDrawEv : (mlRecSide === "HOME" ? mlHomeEv : mlAwayEv);
      const mlEdgePct = (mlRecProb - mlNoVig) * 100;
      const minMlEvTh = Number.isFinite(Number(state.dataSettings?.minEvPct)) ? Number(state.dataSettings.minEvPct) : 1.5;
      const minMlProbTh = (Number.isFinite(Number(state.dataSettings?.minWinProbPct)) ? Number(state.dataSettings.minWinProbPct) : 52.5) / 100;
      const isUnderdogOrDraw = mlRecSide === "DRAW" || Number(mlRecOdds) > 0;
      const mlIsUnderdog = hasMlLine && mlRecSide !== "DRAW" && Number(mlRecOdds) > 0;
      const reqMlEv = (mlRecSide === "DRAW" || mlRecProb < 0.25) ? minMlEvTh * 1.5 : minMlEvTh;
      const passesProbFloor = isUnderdogOrDraw ? (mlEdgePct >= 1.0) : (mlRecProb >= minMlProbTh || mlEdgePct >= 1.5);
      const isMlPlay = hasMlLine && mlRecOdds !== null && mlRecOdds !== undefined && mlEv >= reqMlEv && mlEdgePct >= 0.5 && passesProbFloor;
      const mlSignal = isMlPlay ? ((mlEv >= reqMlEv + 2.5 && mlEdgePct >= 3.0) ? "STRONG PLAY" : "PLAY") : "PASS";

      const hSpOdds = parseAmericanOdds(effHomeSpOdds, null), aSpOdds = parseAmericanOdds(effAwaySpOdds, null);
      const [nvSpAway, nvSpHome] = noVigTwoWay(aSpOdds, hSpOdds);
      const hasSpreadLine = Number.isFinite(hSpOdds) && hSpOdds !== 0 && Number.isFinite(aSpOdds) && aSpOdds !== 0 && effHomeSpread !== null && effHomeSpread !== undefined && effHomeSpread !== "" && Number.isFinite(Number(effHomeSpread));
      const analyticSpHomeCov = hasSpreadLine ? (spreadCoverProb(Number(effHomeSpread), g.sport, sim.expectedMargin, sim.mktTotal) ?? 0.5) : 0.5;
      const rawSpHomeCov = (hasSpreadLine && Number.isFinite(sim.mcGameSim?.mcSpreadCoverHome))
        ? clampProb(0.65 * analyticSpHomeCov + 0.35 * sim.mcGameSim.mcSpreadCoverHome)
        : analyticSpHomeCov;
      const spHomeCov = hasSpreadLine ? blendLogitProbability(nvSpHome, rawSpHomeCov, state.settings.bbWeight) : 0.5;
      const spAwayCov = hasSpreadLine ? clampProb(1 - spHomeCov) : 0.5;
      const spHomeEv = hasSpreadLine ? expectedValue(spHomeCov, hSpOdds) * 100 : -99;
      const spAwayEv = hasSpreadLine ? expectedValue(spAwayCov, aSpOdds) * 100 : -99;
      const spRecHome = spHomeEv >= spAwayEv;
      const spRecTeam = spRecHome ? g.home : g.away, spRecLine = hasSpreadLine ? (spRecHome ? Number(effHomeSpread) : -Number(effHomeSpread)) : null;
      const spRecOdds = spRecHome ? hSpOdds : aSpOdds, spRecNoVig = spRecHome ? nvSpHome : nvSpAway;
      const spRecProb = spRecHome ? spHomeCov : spAwayCov;
      const spEv = hasSpreadLine ? Math.max(spHomeEv, spAwayEv) : -99;

      // Team Over/Under Recommendations (score-correlation adjusted + integer push exclusion)
      const scoreRho = /^(basketball|football)$/.test(g.sport) ? 0.15 : 0.05;
      const teamSigma = sim.totalSigma / Math.sqrt(2 * (1 + scoreRho));
      const effSpreadForTot = hasSpreadLine ? Number(effHomeSpread) : 0;
      const impliedHomeTot = Number(Math.max(0.1, (sim.mktTotal - effSpreadForTot) * 0.5).toFixed(1));
      const impliedAwayTot = Number(Math.max(0.1, (sim.mktTotal + effSpreadForTot) * 0.5).toFixed(1));
      const calcTeamOver = (tot, mu) => {
        if (Math.abs(tot - Math.round(tot)) < 1e-6) {
          const pWin = 1 - normalCDF(tot + 0.5, mu, teamSigma);
          const pPush = Math.max(0, normalCDF(tot + 0.5, mu, teamSigma) - normalCDF(tot - 0.5, mu, teamSigma));
          return clampProb(pWin / Math.max(1e-6, 1 - pPush));
        }
        return clampProb(1 - normalCDF(tot, mu, teamSigma));
      };
      const homeOverProb = calcTeamOver(impliedHomeTot, sim.rawHome);
      const awayOverProb = calcTeamOver(impliedAwayTot, sim.rawAway);
      const homeOuSide = homeOverProb >= 0.5 ? "OVER" : "UNDER";
      const awayOuSide = awayOverProb >= 0.5 ? "OVER" : "UNDER";
      const homeOuProb = homeOuSide === "OVER" ? homeOverProb : clampProb(1 - homeOverProb);
      const awayOuProb = awayOuSide === "OVER" ? awayOverProb : clampProb(1 - awayOverProb);
      const projGameTotal = Number((sim.rawAway + sim.rawHome).toFixed(1));
      const hasGameOu = sim.hasLivePointTotal === true && Number.isFinite(sim.mktTotal) && sim.mktTotal > 0;
      const isIntGameTot = hasGameOu && Math.abs(sim.mktTotal - Math.round(sim.mktTotal)) < 1e-6;
      const normGameOverProb = !hasGameOu ? 0.5 : (isIntGameTot
        ? clampProb((1 - normalCDF(sim.mktTotal + 0.5, projGameTotal, sim.totalSigma)) / Math.max(1e-6, 1 - Math.max(0, normalCDF(sim.mktTotal + 0.5, projGameTotal, sim.totalSigma) - normalCDF(sim.mktTotal - 0.5, projGameTotal, sim.totalSigma))))
        : clampProb(1 - normalCDF(sim.mktTotal, projGameTotal, sim.totalSigma)));
      const gameOverProb = (hasGameOu && Number.isFinite(sim.dcOverProb))
        ? clampProb(0.65 * sim.dcOverProb + 0.35 * normGameOverProb)
        : normGameOverProb;
      const gameUnderProb = clampProb(1 - gameOverProb);
      const gameOuSide = gameOverProb >= 0.5 ? "OVER" : "UNDER";
      const gameOuProb = gameOuSide === "OVER" ? gameOverProb : gameUnderProb;

      const mlKelly = (hasMlLine && Number.isFinite(Number(mlRecOdds))) ? quantKellySizing(mlRecProb, mlRecOdds, 0.035, state.settings.kellyMult).kellyPct : 0;
      const bestIsSpread = hasSpreadLine && (!hasMlLine || spEv > mlEv);
      const bestEdgePct = bestIsSpread ? (spRecProb - spRecNoVig) * 100 : (hasMlLine ? (mlRecProb - mlNoVig) * 100 : -99);
      const bestEv = hasSpreadLine ? (hasMlLine ? Math.max(mlEv, spEv) : spEv) : (hasMlLine ? mlEv : -99);
      const bestKelly = bestIsSpread
        ? quantKellySizing(spRecProb, spRecOdds, 0.035, state.settings.kellyMult).kellyPct
        : (hasMlLine ? quantKellySizing(mlRecProb, mlRecOdds, 0.035, state.settings.kellyMult).kellyPct : 0);

      const mlOverroundPct = hasMlLine ? Number(((impliedProb(effAwayMl) + impliedProb(effHomeMl) + (soccer3Way ? impliedProb(drawMlVal) : 0) - 1) * 100).toFixed(1)) : 0;
      const highVigWarning = hasMlLine && mlOverroundPct > 12;
      if (g.id && Number.isFinite(Number(effHomeMl)) && Number.isFinite(Number(effAwayMl))) {
        if (!state.pregameSnapshots) state.pregameSnapshots = {};
        const snap = state.pregameSnapshots[g.id];
        if (!snap) {
          state.pregameSnapshots[g.id] = {
            openHomeMl: effHomeMl, openAwayMl: effAwayMl, openSpread: effHomeSpread,
            closeHomeMl: effHomeMl, closeAwayMl: effAwayMl, closeSpread: effHomeSpread,
            modelProbHome: mlHomeProb, capturedAt: Date.now()
          };
        } else if (!g.completed && (!g.statusState || g.statusState === "pre")) {
          snap.closeHomeMl = effHomeMl; snap.closeAwayMl = effAwayMl; snap.closeSpread = effHomeSpread;
          snap.modelProbHome = mlHomeProb;
        }
      }
      return {
        ...g, missingModelData, actionable: !missingModelData && (hasMlLine || hasSpreadLine), dataValidityLabel: missingModelData ? "MISSING MATCHUP DATA" : "MODEL ESTIMATE", hasMlLine, hasSpreadLine, hasGameOu, totalIsEstimate: !hasGameOu, bookName: line.bookName, mlOverroundPct, highVigWarning, gameDateTime: fmtGameDateTime(g.startTimestamp, g.date, g.status),
        sim, nvHome, nvAway, effNvHome, effNvAway, mlHomeProb, mlAwayProb, effHomeMl, effAwayMl, drawMlVal, mlRecTeam, mlRecOdds, mlRecProb, mlNoVig, mlEv, mlEdgePct, mlSignal, mlIsUnderdog, mlDrawProb, effNvDraw,
        effHomeSpread, hSpOdds, aSpOdds, spHomeCov, spAwayCov, spRecTeam, spRecLine, spRecOdds, spRecProb, spEv,
        impliedHomeTot, impliedAwayTot, homeOuSide, awayOuSide, homeOuProb, awayOuProb, projGameTotal, gameOverProb, gameUnderProb, gameOuSide, gameOuProb,
        bestEdgePct, bestEv, singleKelly: bestKelly, bestKelly, mlKelly, mlRecSide
      };
    });
    for (const m of evaluated) {
      if (m.missingModelData) { m.mlSignal="PASS"; m.mlEv=m.spEv=m.bestEv=m.bestEdgePct=-99; m.bestKelly=m.singleKelly=0; m.actionable=false; }
      m.teamTotalSource="DERIVED_ESTIMATE_NOT_PRICED_MARKET";
    }
    const mktPortInputs = evaluated.filter(m => m.bestEv > 0 && m.bestKelly > 0).map(m => {
      const bestIsSpread = m.spRecLine !== null && m.spEv > m.mlEv;
      return {
        id: m.id, gameId: m.id, sport: m.sport, market: bestIsSpread ? "SPREAD" : "ML",
        team: bestIsSpread ? m.spRecTeam : m.mlRecTeam,
        prob: bestIsSpread ? m.spRecProb : m.mlRecProb,
        odds: bestIsSpread ? m.spRecOdds : m.mlRecOdds,
        ev: m.bestEv / 100, posteriorSd: 0.035
      };
    });
    const mktPortOut = new Map(solvePortfolioKelly(mktPortInputs, 0.25, state.settings.kellyMult).map(b => [b.id, b.portfolioKellyPct]));
    for (const m of evaluated) {
      if (mktPortOut.has(m.id)) m.bestKelly = mktPortOut.get(m.id);
    }
    if (isDefaultList && cacheKey) _matchupsEvalCache = { key: cacheKey, rows: evaluated };
    return evaluated;
  }


  return Object.freeze({
    version: "1.4.0-quant",
    configure,
    ratingStore,
    LruMap,
    SPORT_MODELS,
    getCacheStats,
    clamp,
    sigmoid,
    clampProb,
    normalizeBoundedThreeWay,
    safeLogit,
    normalCDF,
    probit,
    logGamma,
    poissonPMF,
    poissonCDF,
    negBinPMF,
    negBinomialCDF,
    logNormalCDF,
    poissonBinomialPMF,
    canonicalTeamKey,
    normalizeTeamKey,
    canonicalPlayerKey,
    normalizePlayerStatKey,
    parseStatNumericValue,
    teamsMatchFuzzy,
    getStatDispersionCV,
    getSportHfa,
    resolveLeagueStatsAvg,
    getLeagueScoringBaseline,
    parseRecordWinPct,
    parseAmericanOdds,
    impliedProb,
    decimalFromAmerican,
    probToAmerican,
    noVigMultiWay,
    noVigTwoWay,
    shinNoVig,
    blendLogitProbability,
    spreadCoverProb,
    expectedValue,
    kellyFraction,
    quantKellySizing,
    jacobiEigenSymmetric,
    projectCorrelationToPSD,
    projectCappedSimplex,
    choleskyDecompose,
    simulateCorrelatedPropsCopula,
    computeInjuryUsageShock,
    computeSituationalModifiers,
    estimateBetCorrelation,
    solvePortfolioKelly,
    selectPropDistribution,
    computePropOverUnderProb,
    bayesianPropShrinkage,
    runMcmcPropPosterior,
    runPropMonteCarlo,
    runGameMonteCarloSimulator,
    simulateFootballSim,
    simulateFbSimCore,
    simulateBasketSim,
    simulateZenGM,
    getEloState,
    getGlicko2State,
    glicko2Step,
    trainXGBoostModel,
    trainLightGBMModel,
    fitDixonColesForSport,
    recordPlayerStatSample,
    getPlayerStatProfile,
    rebuildSpforgeAgg,
    buildTeamAndPropFeatureStore,
    getTeamFeature,
    getEmpiricalWeights,
    getActiveCalibrationParams,
    getCalibratedMarginSigma,
    calibrateProbability,
    fitCalibrationTemperature,
    computeReliabilityBins,
    getEmpiricalBinConfidence,
    runEspnCalibration,
    runEspnPropCalibration,
    calibratePropProbability,
    seedRatingsFromGames,
    runEnsembleSimulationForMatchup,
    resetEngine,
    prepareEngine,
    buildScoreLookupIndex,
    findGameInIndex,
    isGameConcluded,
    isPropGameConcluded,
    resolveGameTimeForProp,
    resolveGameTimestampForProp,
    buildEvaluatedProps,
    evaluateAllProps,
    pickSportsbookLineForGame,
    evaluateGolfTournament,
    evaluateAllMatchups
  });
});
