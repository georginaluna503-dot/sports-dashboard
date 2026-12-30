/* ═══════════════════════════════════════════════════════════════════════
 * engine-math.js — Pure Probability, Sampling & Special Functions (UMD)
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. No engine state. Owns LruMap and the
 *   log-gamma cache. Load before betting-math.js and quant-engine.js.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EngineMath = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  class LruMap {
    constructor(max) { this.max = max; this.map = new Map(); }
    get(k) { if (!this.map.has(k)) return undefined; const v = this.map.get(k); this.map.delete(k); this.map.set(k, v); return v; }
    has(k) { return this.map.has(k); }
    set(k, v) { if (this.map.has(k)) this.map.delete(k); else if (this.map.size >= this.max) this.map.delete(this.map.keys().next().value); this.map.set(k, v); }
    delete(k) { return this.map.delete(k); }
    keys() { return this.map.keys(); }
    values() { return this.map.values(); }
    entries() { return this.map.entries(); }
    get size() { return this.map.size; }
    clear() { this.map.clear(); }
    [Symbol.iterator]() { return this.map[Symbol.iterator](); }
  }
  const logGammaCache = new LruMap(6000);
  const teamNamesMatchCache = new LruMap(4096);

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
    const v = Math.max(m * 1.000001, Number(variance) || m * 1.25);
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

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function hasNum(v) { return v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)); }
  function sigmoid(z) { if (z > 35) return 1 - 1e-15; if (z < -35) return 1e-15; return 1 / (1 + Math.exp(-z)); }
  function clampProb(p) { return Number.isFinite(p) ? Math.min(0.9985, Math.max(0.0015, p)) : 0.5; }
  function safeLogit(p) { const c = clampProb(p); return Math.log(c / (1 - c)); }
  function normalCdfPrecise(z) {
    const t = 1 / (1 + 0.2316419 * Math.abs(z));
    const d = 0.3989422804014327 * Math.exp(-0.5 * z * z);
    const p = d * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z >= 0 ? 1 - p : p;
  }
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
    const m = Math.max(1e-4, Number(mu) || 1e-4), v = Math.max(m * 1.000001, Number(variance) || m * 1.25);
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


  const TEAM_ALIASES = Object.freeze({
    ANA: "Anaheim Ducks", ARI: "Arizona Cardinals|Arizona Diamondbacks", ATH: "Athletics", ATL: "Atlanta Hawks|Atlanta Falcons|Atlanta Braves",
    BAL: "Baltimore Ravens|Baltimore Orioles", BKN: "Brooklyn Nets", BOS: "Boston Celtics|Boston Bruins|Boston Red Sox", BUF: "Buffalo Bills|Buffalo Sabres",
    CAR: "Carolina Panthers|Carolina Hurricanes", CBJ: "Columbus Blue Jackets", CGY: "Calgary Flames", CHA: "Charlotte Hornets", CHC: "Chicago Cubs",
    CHI: "Chicago Bulls|Chicago Bears|Chicago Blackhawks", CIN: "Cincinnati Bengals|Cincinnati Reds", CLE: "Cleveland Cavaliers|Cleveland Browns|Cleveland Guardians",
    COL: "Colorado Rockies|Colorado Avalanche", CWS: "Chicago White Sox", DAL: "Dallas Mavericks|Dallas Cowboys|Dallas Stars", DEN: "Denver Nuggets|Denver Broncos",
    DET: "Detroit Pistons|Detroit Lions|Detroit Tigers|Detroit Red Wings", EDM: "Edmonton Oilers", FLA: "Florida Panthers", GB: "Green Bay Packers",
    GSW: "Golden State Warriors", HOU: "Houston Rockets|Houston Texans|Houston Astros", IND: "Indiana Pacers|Indianapolis Colts", JAX: "Jacksonville Jaguars",
    KC: "Kansas City Chiefs|Kansas City Royals", LAA: "Los Angeles Angels", LAC: "Los Angeles Clippers|Los Angeles Chargers", LAD: "Los Angeles Dodgers",
    LAL: "Los Angeles Lakers", LAR: "Los Angeles Rams", LAK: "Los Angeles Kings", LV: "Las Vegas Raiders", MEM: "Memphis Grizzlies",
    MIA: "Miami Heat|Miami Dolphins|Miami Marlins", MIL: "Milwaukee Bucks|Milwaukee Brewers", MIN: "Minnesota Timberwolves|Minnesota Vikings|Minnesota Twins|Minnesota Wild",
    MTL: "Montreal Canadiens", NE: "New England Patriots", NJD: "New Jersey Devils", NO: "New Orleans Saints", NOP: "New Orleans Pelicans", NSH: "Nashville Predators",
    NYG: "New York Giants", NYI: "New York Islanders", NYJ: "New York Jets", NYK: "New York Knicks", NYM: "New York Mets", NYR: "New York Rangers", NYY: "New York Yankees",
    OAK: "Oakland Athletics|Athletics", OKC: "Oklahoma City Thunder", ORL: "Orlando Magic", OTT: "Ottawa Senators",
    PHI: "Philadelphia 76ers|Philadelphia Eagles|Philadelphia Phillies|Philadelphia Flyers", PHX: "Phoenix Suns", PIT: "Pittsburgh Steelers|Pittsburgh Pirates|Pittsburgh Penguins",
    POR: "Portland Trail Blazers", SAC: "Sacramento Kings", SAS: "San Antonio Spurs", SD: "San Diego Padres", SEA: "Seattle Seahawks|Seattle Mariners|Seattle Kraken",
    SF: "San Francisco 49ers|San Francisco Giants", SJS: "San Jose Sharks", STL: "St. Louis Cardinals|St. Louis Blues", TB: "Tampa Bay Buccaneers|Tampa Bay Rays|Tampa Bay Lightning",
    TBL: "Tampa Bay Lightning", TEN: "Tennessee Titans", TEX: "Texas Rangers", TOR: "Toronto Raptors|Toronto Blue Jays|Toronto Maple Leafs",
    UTA: "Utah Jazz|Utah Mammoth|Utah Hockey Club", VAN: "Vancouver Canucks", VGK: "Vegas Golden Knights", WAS: "Washington Wizards|Washington Commanders|Washington Capitals",
    WPG: "Winnipeg Jets", WSH: "Washington Nationals|Washington Capitals"
  });
  function teamNamesMatch(a, b) {
    const sa = String(a || ""), sb = String(b || "");
    const cacheKey = `${sa}\u0000${sb}`;
    const cached = teamNamesMatchCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const norm = (name) => String(name || "").toLowerCase().replace(/\b(the|fc|sc|cf|afc|club)\b/g, "").replace(/[^a-z0-9]/g, "");
    const ka = norm(sa), kb = norm(sb);
    let result = false;
    if (!ka || !kb) result = false;
    else if (ka === kb) result = true;
    else {
      const aliasMatches = (abbrRaw, fullKey) => {
        const abbr = String(abbrRaw || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
        const list = TEAM_ALIASES[abbr];
        return Boolean(list) && list.split("|").some(n => norm(n) === fullKey);
      };
      if (aliasMatches(sa, kb) || aliasMatches(sb, ka)) result = true;
      else if (ka.length >= 3 && kb.length >= 3 && (ka.startsWith(kb) || kb.startsWith(ka))) result = true;
      else {
        const initials = (name) => String(name || "").toLowerCase().replace(/\b(the|fc|sc|cf|afc|club)\b/g, "")
          .split(/[^a-z0-9]+/).filter(Boolean).map(w => w[0]).join("");
        const ia = initials(sa), ib = initials(sb);
        result = (ia.length >= 2 && ia === kb) || (ib.length >= 2 && ib === ka);
      }
    }
    teamNamesMatchCache.set(cacheKey, result);
    return result;
  }
  function normalizeInjuryStatus(statusCode = "") {
    const s = String(statusCode || "").trim().toUpperCase();
    if (/^(OUT|IR|INJUR|SUSP|DNP|INACTIVE)/.test(s) || /\bOUT\b/.test(s) || /\bDNP\b/.test(s) || /\bINACTIVE\b/.test(s)) return { weight: 1.0, tier: "OUT" };
    if (/DOUBT/.test(s)) return { weight: 0.75, tier: "DOUBTFUL" };
    if (/QUEST|GTD|DAY|DTD|GAME_TIME/.test(s)) return { weight: 0.35, tier: "QUESTIONABLE" };
    return { weight: 0, tier: "NONE" };
  }

  function clearCaches() { logGammaCache.clear(); teamNamesMatchCache.clear(); }

  function yieldToMain() {
    return new Promise(resolve => {
      // scheduler.yield() can resolve without yielding in some embedded Chromium
      // builds. A clamped timer is a real macrotask yield and keeps the UI responsive.
      if (typeof setTimeout === "function") { setTimeout(resolve, 0); return; }
      resolve();
    });
  }

  return Object.freeze({
    LruMap,
    seededHash,
    mulberry32,
    sampleStandardNormal,
    samplePoisson,
    sampleGamma,
    sampleNegBin,
    poissonBinomialPMF,
    clamp,
    hasNum,
    sigmoid,
    clampProb,
    safeLogit,
    normalCdfPrecise,
    normalCDF,
    probit,
    logGamma,
    poissonPMF,
    poissonCDF,
    negBinPMF,
    negBinomialCDF,
    logNormalCDF,
    choleskyDecompose,
    studentTQuantile,
    teamNamesMatch,
    normalizeInjuryStatus,
    clearCaches,
    yieldToMain
  });
});
