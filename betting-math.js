// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * betting-math.js — Odds, De-Vig, EV, Kelly & Correlation Matrix Math (UMD)
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. Pure math; requires EngineMath first.
 * - State-bound defaults for kellyFraction/quantKellySizing/blendLogitProbability
 *   stay in quant-engine.js wrappers so behavior is unchanged.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EngineBettingMath = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  const _M = (typeof globalThis !== "undefined" && globalThis.EngineMath)
    || (typeof window !== "undefined" && window.EngineMath)
    || (typeof require === "function" ? require("./engine-math.js") : null);
  const { clamp, clampProb, safeLogit } = _M;
  const _KO = (typeof globalThis !== "undefined" && globalThis.KellyOptimizer)
    || (typeof window !== "undefined" && window.KellyOptimizer)
    || (typeof require === "function" ? require("./kelly-optimizer.js") : null);
  const resolvePosteriorSd = _KO.resolvePosteriorSd;
  const DEFAULT_MODEL_WEIGHT = 0.15;
  const DEFAULT_MAX_MARKET_SHIFT = 0.03;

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
  function hasProbValue(v) {
    return v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
  }
  /**
   * @param {any} mktProb
   * @param {any} modProb
   * @param {any} [w]
   */
  function blendLogitProbability(mktProb, modProb, w = DEFAULT_MODEL_WEIGHT) {
    const hasMkt = hasProbValue(mktProb), hasMod = hasProbValue(modProb);
    if (!hasMkt && !hasMod) return null;
    if (!hasMkt) return clampProb(Number(modProb));
    if (!hasMod) return clampProb(Number(mktProb));
    const pM = clampProb(Number(mktProb)), pMod = clampProb(Number(modProb));
    const wt = Math.min(1, Math.max(0, Number.isFinite(Number(w)) && w !== null && w !== "" ? Number(w) : DEFAULT_MODEL_WEIGHT));
    return wt === 0 ? pM : (wt === 1 ? pMod : clampProb(1 / (1 + Math.exp(-((1 - wt) * safeLogit(pM) + wt * safeLogit(pMod))))));
  }
  // Market-anchored blend: start from the de-vigged market prior and allow only
  // a small bounded model adjustment (default +/-3 probability points).
  function marketAnchoredBlend(mktProb, modProb, w = DEFAULT_MODEL_WEIGHT, maxShift = DEFAULT_MAX_MARKET_SHIFT) {
    const hasMkt = hasProbValue(mktProb), hasMod = hasProbValue(modProb);
    if (!hasMkt || !hasMod) return blendLogitProbability(mktProb, modProb, w);
    const pM = clampProb(Number(mktProb));
    const blended = blendLogitProbability(pM, clampProb(Number(modProb)), w);
    const capRaw = Number(maxShift);
    const cap = Number.isFinite(capRaw) && capRaw > 0 ? capRaw : DEFAULT_MAX_MARKET_SHIFT;
    return clampProb(pM + Math.max(-cap, Math.min(cap, blended - pM)));
  }
  // Scale the model weight down when team history is thin, so cold-start
  // ratings cannot pull the market prior. Returns the base weight when no
  // history store is available.
  const ADAPTIVE_MIN_FACTOR = 0.1;
  /** @param {any} baseWeight @param {any} [info] */
  function adaptiveModelWeight(baseWeight, info = {}) {
    const base = clamp(Number.isFinite(Number(baseWeight)) ? Number(baseWeight) : DEFAULT_MODEL_WEIGHT, 0, 1);
    const o = info && typeof info === "object" ? info : {};
    if (!o.storeHasData) return base;
    const homeGames = Number.isFinite(Number(o.homeGames)) ? Math.max(0, Number(o.homeGames)) : 0;
    const awayGames = Number.isFinite(Number(o.awayGames)) ? Math.max(0, Number(o.awayGames)) : 0;
    const games = Math.min(homeGames, awayGames);
    const depth = games > 0 ? games / (games + 8) : 0;
    const rdVals = [o.homeRd, o.awayRd].map(Number).filter(v => Number.isFinite(v));
    const maxRd = rdVals.length ? Math.max(...rdVals) : 350;
    const certainty = clamp((350 - maxRd) / (350 - 60), 0, 1);
    const confidence = clamp(depth * certainty, 0, 1);
    return Number((base * (ADAPTIVE_MIN_FACTOR + (1 - ADAPTIVE_MIN_FACTOR) * confidence)).toFixed(6));
  }
  // Shrink the model probability toward the market in proportion to model uncertainty.
  function shrinkProbabilityTowardMarket(prob, marketProb, posteriorSd = 0.04) {
    const p = clampProb(prob);
    const sd = resolvePosteriorSd(posteriorSd);
    const market = Number.isFinite(Number(marketProb)) && Number(marketProb) > 0 && Number(marketProb) < 1 ? clampProb(Number(marketProb)) : p;
    // Shrink toward the market in proportion to posterior uncertainty, then
    // size on that shrunk probability (no double penalty).
    const shrinkWeight = clamp(sd / 0.20, 0, 0.5);
    const pShrunk = clampProb((1 - shrinkWeight) * p + shrinkWeight * market);
    const pSizing = pShrunk;
    return { p, marketProb: market, posteriorSd: sd, shrinkWeight, pShrunk, pSizing };
  }
  // Convert a win probability to an expected-points share (win=1, draw=0.5, loss=0).
  function toPointsShare(winProb, drawProb) {
    const d = Number.isFinite(Number(drawProb)) ? clamp(Number(drawProb), 0, 0.9985) : 0;
    return clampProb((1 - d) * clampProb(winProb) + 0.5 * d);
  }
  function expectedValue(prob, odds) {
    const dec = decimalFromAmerican(odds);
    if (!Number.isFinite(dec) || !hasProbValue(prob)) return null;
    const p = clampProb(Number(prob)), b = dec - 1;
    return p * b - (1 - p);
  }
  function kellyFraction(prob, odds, mult) {
    const dec = decimalFromAmerican(odds);
    if (!Number.isFinite(dec) || !hasProbValue(prob)) return 0;
    const b = dec - 1; if (b <= 0) return 0;
    const p = clampProb(Number(prob)); return Math.max(0, ((p * b - (1 - p)) / b) * (Number.isFinite(Number(mult)) && mult !== null && mult !== "" ? clamp(Number(mult), 0, 1) : 0.25));
  }
  /**
   * @param {any} prob
   * @param {any} odds
   * @param {any} [posteriorSd]
   * @param {any} [mult]
   * @param {any} [marketProb]
   */
  function quantKellySizing(prob, odds, posteriorSd = 0.04, mult = 0.25, marketProb = null) {
    const dec = decimalFromAmerican(odds);
    if (!Number.isFinite(dec) || !hasProbValue(prob)) return { kellyPct: 0, pSizing: null, shrinkWeight: 0, marketProb: null };
    const p = clampProb(Number(prob)), b = dec - 1;
    if (!Number.isFinite(b) || b <= 0) return { kellyPct: 0, pSizing: null, shrinkWeight: 0, marketProb: null };
    // Shrink toward the supplied market probability (fallback: break-even implied price)
    // by posterior uncertainty, then compute Kelly on the shrunk probability.
    const mkt = (Number.isFinite(Number(marketProb)) && Number(marketProb) > 0 && Number(marketProb) < 1)
      ? Number(marketProb) : (impliedProb(odds) ?? p);
    const shr = shrinkProbabilityTowardMarket(p, mkt, posteriorSd);
    const pSizing = shr.pSizing;
    const fullKelly = Math.max(0, (pSizing * b - (1 - pSizing)) / b);
    const kellyMult = Number.isFinite(Number(mult)) && mult !== null && mult !== "" ? clamp(Number(mult), 0, 1) : 0.25;
    const kellyPct = Number(clamp(fullKelly * kellyMult * 100, 0, 8.0).toFixed(2));
    return { kellyPct, pSizing: Number(pSizing.toFixed(4)), shrinkWeight: Number(shr.shrinkWeight.toFixed(4)), marketProb: Number(mkt.toFixed(4)) };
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


  const UNATTRIBUTED_BOOK_RE = /^(?:unspecified(?:\s+book)?|unknown(?:\s+book)?|unattributed|null|undefined|none|n\/a|na|-|—)$/i;
  function isAttributedBookName(name) {
    const s = String(name ?? "").trim();
    return Boolean(s) && !UNATTRIBUTED_BOOK_RE.test(s);
  }

  function computeSyntheticPinnacleConsensus(bookQuotes = [], sharpWeights = {}) {
    if (!Array.isArray(bookQuotes) || !bookQuotes.length) return null;
    const normBookKey = (v) => String(v || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const customWeights = new Map();
    if (sharpWeights && typeof sharpWeights === "object") {
      for (const [k, v] of Object.entries(sharpWeights)) {
        const nv = Number(v);
        if (Number.isFinite(nv) && nv > 0) customWeights.set(normBookKey(k), nv);
      }
    }
    const validBooks = [];
    for (const bq of bookQuotes) {
      const rawBookLabel = bq?.book || bq?.provider || bq?.providerName || bq?.bookName || "";
      if (!isAttributedBookName(rawBookLabel)) continue;
      const h = bq?.homeOdds, a = bq?.awayOdds;
      const hasPair = h !== null && h !== undefined && h !== "" && a !== null && a !== undefined && a !== ""
        && Number.isFinite(Number(h)) && Number(h) !== 0 && Number.isFinite(Number(a)) && Number(a) !== 0;
      const oddsArr = Array.isArray(bq?.odds) ? bq.odds : (hasPair ? [h, a] : null);
      if (!oddsArr || oddsArr.length < 2) continue;
      const imp = oddsArr.map(impliedProb);
      if (imp.some(p => p === null || !Number.isFinite(p) || p <= 0)) continue;
      const overround = imp.reduce((sum, p) => sum + p, 0);
      const hold = Math.max(0.008, overround - 1);
      const fair = shinNoVig(oddsArr);
      if (!fair.length || fair.some(p => p === null || !Number.isFinite(p))) continue;
      const bookKey = normBookKey(bq.book || bq.provider || "unknown");
      const customRank = customWeights.get(bookKey);
      const sharpRank = customRank !== undefined ? customRank
        : (/pinnacle|circa|bookmaker|betcris|betfair/.test(bookKey) ? 3.2 : (/fanduel|draftkings/.test(bookKey) ? 1.4 : 1.0));
      const weight = sharpRank / Math.pow(hold, 2);
      validBooks.push({ book: bq.book || bq.provider || "Book", fair, hold, weight });
    }
    if (!validBooks.length) return null;
    const k = validBooks[0].fair.length;
    const consensus = new Float64Array(k);
    let wSum = 0, holdWeighted = 0, contributing = 0;
    for (const vb of validBooks) {
      if (vb.fair.length !== k) continue;
      contributing++;
      wSum += vb.weight;
      holdWeighted += vb.weight * vb.hold;
      for (let i = 0; i < k; i++) consensus[i] += vb.weight * vb.fair[i];
    }
    if (!(wSum > 0)) return null;
    const normProbs = Array.from(consensus, v => v / wSum);
    const pSum = normProbs.reduce((sum, p) => sum + p, 0);
    if (!(pSum > 0)) return null;
    const finalProbs = normProbs.map(p => p / pSum);
    let var0 = 0;
    if (validBooks.length >= 2) {
      for (const vb of validBooks) {
        if (vb.fair.length === k) var0 += vb.weight * Math.pow(vb.fair[0] - finalProbs[0], 2);
      }
      var0 /= wSum;
    }
    return {
      consensusProbs: finalProbs,
      marketDispersionSd: Number(Math.sqrt(Math.max(0, var0)).toFixed(4)),
      effectiveHold: Number((holdWeighted / wSum).toFixed(4)),
      bookCount: contributing
    };
  }

  function detectMarketSteamMove(snapshots = [], windowMs = 1800000, thresholdProbDelta = 0.015) {
    const neutral = { steamDetected: false, deltaImpliedProb: 0, direction: "NEUTRAL", booksMoved: 0 };
    if (!Array.isArray(snapshots) || snapshots.length < 2) return neutral;
    const sorted = snapshots
      .filter(s => s && Number.isFinite(Number(s.ts)))
      .map(s => ({ ...s, ts: Number(s.ts) }))
      .sort((a, b) => a.ts - b.ts);
    if (sorted.length < 2) return neutral;
    const latest = sorted[sorted.length - 1];
    const winMs = Math.max(60000, Number(windowMs) || 1800000);
    const thRaw = Number(thresholdProbDelta);
    const threshold = Number.isFinite(thRaw) && thRaw > 0 ? thRaw : 0.015;
    const cutoff = latest.ts - winMs;
    const inWindow = sorted.filter(s => s.ts >= cutoff);
    if (inWindow.length < 2) return neutral;
    const anchor = inWindow[0];
    const finiteProb = (obj, key) => obj && obj[key] !== null && obj[key] !== undefined && obj[key] !== "" && Number.isFinite(Number(obj[key])) ? Number(obj[key]) : null;
    const pStart = finiteProb(anchor, "homeProb") ?? impliedProb(anchor.homeOdds);
    const pEnd = finiteProb(latest, "homeProb") ?? impliedProb(latest.homeOdds);
    if (pStart === null || pEnd === null || !Number.isFinite(pStart) || !Number.isFinite(pEnd)) return neutral;
    const delta = Number((pEnd - pStart).toFixed(4));
    const movedRaw = Number(latest.booksMoved);
    const booksMoved = Number.isFinite(movedRaw) && movedRaw > 0 ? movedRaw : (Math.abs(delta) >= threshold ? 1 : 0);
    const steamDetected = Math.abs(delta) >= threshold;
    return {
      steamDetected,
      deltaImpliedProb: delta,
      direction: steamDetected ? (delta > 0 ? "HOME_STEAM" : "AWAY_STEAM") : "NEUTRAL",
      booksMoved
    };
  }

  function expectedValueAsianQuarterLine({ pFullWin = 0, pHalfWin = 0, pPush = 0, pHalfLoss = 0, pFullLoss = 0, odds = null } = {}) {
    const dec = decimalFromAmerican(odds);
    if (!Number.isFinite(dec)) return null;
    const probs = [pFullWin, pHalfWin, pPush, pHalfLoss, pFullLoss].map(Number);
    if (probs.some(p => !Number.isFinite(p) || p < 0)) return null;
    const [fw, hw, pp, hl, fl] = probs;
    const tot = fw + hw + pp + hl + fl;
    if (!(tot > 0)) return null;
    const b = dec - 1;
    return ((fw * b) + (hw * 0.5 * b) - (hl * 0.5) - fl) / tot;
  }

  return Object.freeze({
    parseAmericanOdds,
    impliedProb,
    decimalFromAmerican,
    probToAmerican,
    noVigMultiWay,
    noVigTwoWay,
    shinNoVig,
    DEFAULT_MODEL_WEIGHT,
    DEFAULT_MAX_MARKET_SHIFT,
    blendLogitProbability,
    marketAnchoredBlend,
    adaptiveModelWeight,
    resolvePosteriorSd,
    shrinkProbabilityTowardMarket,
    toPointsShare,
    expectedValue,
    expectedValueAsianQuarterLine,
    computeSyntheticPinnacleConsensus,
    detectMarketSteamMove,
    kellyFraction,
    quantKellySizing,
    jacobiEigenSymmetric,
    projectCorrelationToPSD,
    projectCappedSimplex
  });
});
