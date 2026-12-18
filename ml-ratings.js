// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * ml-ratings.js — Glicko-2, GBDT (LightGBM/XGBoost), Dixon-Coles & Calibration
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. Requires SportModels (for DEFAULT_LGB_TREES)
 *   to be loaded first in browser globals or Node vm sandboxes.
 * - Exports glicko2Step, evalLgbTree, trainXGBoostModel, trainLightGBMModel,
 *   fitDixonColesForSport, fitCalibrationTemperature, computeReliabilityBins,
 *   and getEmpiricalBinConfidence.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.MlRatings = factory();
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
  function clamp(v, lo, hi) { return getEngineMath().clamp(v, lo, hi); }
  function softOutcome(v) { const n = Number(v); return Number.isFinite(n) ? clamp(n, 0, 1) : 0; }
  function sigmoid(z) { return getEngineMath().sigmoid(z); }
  function clampProb(p) { return getEngineMath().clampProb(p); }
  function safeLogit(p) { return getEngineMath().safeLogit(p); }

  function glicko2Step(player, opp, score) {
    const SCALE = 173.7178, TAU = 0.5;
    const mu = (player.r - 1500) / SCALE, phi = player.rd / SCALE, sigma = player.vol || 0.06;
    const muOpp = (opp.r - 1500) / SCALE, phiOpp = opp.rd / SCALE;
    const gOpp = 1 / Math.sqrt(1 + (3 * phiOpp * phiOpp) / (Math.PI * Math.PI));
    const E = 1 / (1 + Math.exp(-gOpp * (mu - muOpp)));
    const v = 1 / Math.max(1e-9, gOpp * gOpp * E * (1 - E)), delta = v * gOpp * (score - E), a = Math.log(sigma * sigma);
    const f = (x) => (Math.exp(x) * (delta * delta - phi * phi - v - Math.exp(x))) / (2 * Math.pow(phi * phi + v + Math.exp(x), 2)) - (x - a) / (TAU * TAU);
    let A = a, B;
    if (delta * delta > phi * phi + v) B = Math.log(delta * delta - phi * phi - v);
    else { let k = 1; while (k < 20 && f(a - k * TAU) < 0) k++; B = a - k * TAU; }
    let fA = f(A), fB = f(B);
    for (let i = 0; i < 12 && Math.abs(B - A) > 1e-6; i++) {
      const denom = Math.abs(fB - fA) < 1e-12 ? -1e-9 : (fB - fA); const C = A + ((A - B) * fA) / denom, fC = f(C);
      if (fC * fB < 0) { A = B; fA = fB; } else fA /= 2; B = C; fB = fC;
    }
    const sigmaPrime = Math.min(0.15, Math.max(0.02, Math.exp(A / 2)));
    const phiStar = Math.sqrt(phi * phi + sigmaPrime * sigmaPrime), phiPrime = 1 / Math.sqrt(1 / (phiStar * phiStar) + 1 / v);
    return {
      r: Number((1500 + SCALE * (mu + phiPrime * phiPrime * gOpp * (score - E))).toFixed(1)),
      rd: Number(Math.max(35, Math.min(350, SCALE * phiPrime)).toFixed(1)),
      vol: Number(sigmaPrime.toFixed(5))
    };
  }

  const _SM = (typeof globalThis !== "undefined" && globalThis.SportModels)
    || (typeof window !== "undefined" && window.SportModels)
    || (typeof require === "function" ? require("./sport-models.js") : null);
  const DEFAULT_LGB_TREES = _SM ? _SM.DEFAULT_LGB_TREES : [];
  function evalLgbTree(node, feats) {
    if (node.val !== undefined) return node.val;
    const rawF = Number(feats[node.feat]);
    const fv = Number.isFinite(rawF) ? rawF : 0;
    if (node.leftVal !== undefined) return fv <= node.thresh ? node.leftVal : node.rightVal;
    return fv <= node.thresh ? evalLgbTree(node.left, feats) : evalLgbTree(node.right, feats);
  }
  function trainBoostedEnsemble(samples = [], valSamples = null, cfg = {}) {
    if (!Array.isArray(samples) || samples.length < 6) return null;
    const numFeats = samples[0]?.feats?.length || 0;
    if (!numFeats) return null;
    const n = samples.length, preds = new Float64Array(n), trees = [];
    const cleanFeats = samples.map(s => s.feats.map(v => (Number.isFinite(Number(v)) ? Number(v) : 0)));
    const hasVal = Array.isArray(valSamples) && valSamples.length >= 4;
    const valN = hasVal ? valSamples.length : 0;
    const valClean = hasVal ? valSamples.map(s => s.feats.map(v => (Number.isFinite(Number(v)) ? Number(v) : 0))) : null;
    const valPreds = hasVal ? new Float64Array(valN) : null;
    const nEstimators = Math.min(36, Math.max(12, Math.round(Number(cfg.nEstimators) || 28)));
    const lr = Math.min(0.25, Math.max(0.02, Number(cfg.lr) || 0.08));
    const lambdaReg = Number.isFinite(Number(cfg.lambdaReg)) ? Number(cfg.lambdaReg) : 1.2;
    const gamma = Number.isFinite(Number(cfg.gamma)) ? Number(cfg.gamma) : 0;
    const minGain = Number.isFinite(Number(cfg.minGain)) ? Number(cfg.minGain) : 0;
    const maxDepth = Math.min(4, Math.max(2, Math.round(Number(cfg.maxDepth) || 3)));
    const minLeaf = Math.max(6, Math.round(Number(cfg.minLeaf) || 8));
    const splitBins = Math.min(24, Math.max(8, Math.round(Number(cfg.splitBins) || 16)));
    const leafCap = Number.isFinite(Number(cfg.leafCap)) ? Number(cfg.leafCap) : 1.2;
    const softThresh = typeof cfg.softThresh === "function" ? cfg.softThresh : (g) => g;
    let bestValLl = Infinity, bestCount = 0, staleRounds = 0;
    const allIdx = Array.from({ length: n }, (_, i) => i);
    for (let m = 0; m < nEstimators; m++) {
      const grad = new Float64Array(n), hess = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const w = Number.isFinite(samples[i].w) && samples[i].w > 0 ? samples[i].w : 1;
        const p = sigmoid(preds[i]);
        grad[i] = w * (p - samples[i].y);
        hess[i] = w * Math.max(1e-4, p * (1 - p));
      }
      const leafValue = (indices) => {
        let G = 0, H = 0;
        for (const idx of indices) { G += grad[idx]; H += hess[idx]; }
        return Math.max(-leafCap, Math.min(leafCap, -(softThresh(G) / (H + lambdaReg)) * lr));
      };
      const fitBestSplit = (indices) => {
        let G = 0, H = 0; for (const idx of indices) { G += grad[idx]; H += hess[idx]; }
        const tG = softThresh(G), baseScore = (tG * tG) / (H + lambdaReg);
        let best = null;
        for (let f = 0; f < numFeats; f++) {
          const pairs = indices.map(idx => ({ v: cleanFeats[idx][f], idx })).sort((a, b) => a.v - b.v);
          let leftG = 0, leftH = 0, pos = 0;
          for (let b = 1; b < splitBins; b++) {
            const cut = Math.floor((b * pairs.length) / splitBins);
            while (pos < cut) { const idx = pairs[pos].idx; leftG += grad[idx]; leftH += hess[idx]; pos++; }
            if (pos === 0 || pos >= pairs.length) continue;
            const thresh = pairs[pos - 1].v;
            if (pairs[pos].v <= thresh) continue;
            if (pos < minLeaf || pairs.length - pos < minLeaf) continue;
            const rightG = G - leftG, rightH = H - leftH;
            if (leftH < 0.35 || rightH < 0.35) continue;
            const tGL = softThresh(leftG), tGR = softThresh(rightG);
            const rawGain = 0.5 * ((tGL * tGL) / (leftH + lambdaReg) + (tGR * tGR) / (rightH + lambdaReg) - baseScore) - gamma;
            if (rawGain > minGain && (!best || rawGain > best.gain)) best = { feat: f, thresh, gain: rawGain };
          }
        }
        return best;
      };
      const buildTree = (indices, depth) => {
        if (depth <= 0 || indices.length < 2 * minLeaf) return { val: leafValue(indices) };
        const split = fitBestSplit(indices);
        if (!split) return { val: leafValue(indices) };
        const leftIdx = [], rightIdx = [];
        for (const idx of indices) {
          if (cleanFeats[idx][split.feat] <= split.thresh) leftIdx.push(idx); else rightIdx.push(idx);
        }
        if (leftIdx.length < minLeaf || rightIdx.length < minLeaf) return { val: leafValue(indices) };
        return {
          feat: split.feat, thresh: split.thresh,
          left: buildTree(leftIdx, depth - 1),
          right: buildTree(rightIdx, depth - 1)
        };
      };
      const treeNode = buildTree(allIdx, maxDepth);
      if (treeNode.val !== undefined) break;
      trees.push(treeNode);
      for (let i = 0; i < n; i++) preds[i] += evalLgbTree(treeNode, cleanFeats[i]);
      if (hasVal) {
        let vll = 0;
        for (let vi = 0; vi < valN; vi++) {
          valPreds[vi] += evalLgbTree(treeNode, valClean[vi]);
          const vp = clampProb(sigmoid(valPreds[vi]));
          const vy = valSamples[vi].y ? 1 : 0;
          vll += -(vy * Math.log(vp) + (1 - vy) * Math.log(1 - vp));
        }
        vll /= valN;
        if (vll < bestValLl - 1e-4) { bestValLl = vll; bestCount = trees.length; staleRounds = 0; }
        else if (++staleRounds >= 3) break;
      }
    }
    const finalTrees = hasVal ? trees.slice(0, bestCount) : trees;
    return finalTrees.length ? finalTrees : null;
  }

  /** @param {any} [options] */
  function trainXGBoostModel(samples = [], nEstimators = 28, lr = 0.08, lambdaReg = 1.5, alphaReg = 0.25, gamma = 0.02, valSamples = null, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    return trainBoostedEnsemble(samples, valSamples, {
      nEstimators, lr, lambdaReg, gamma, minGain: 0, leafCap: 1.1,
      maxDepth: opts.maxDepth ?? 3, minLeaf: opts.minLeaf ?? 8, splitBins: opts.splitBins ?? 16,
      softThresh: (g) => (Math.abs(g) <= alphaReg ? 0 : (g > 0 ? g - alphaReg : g + alphaReg))
    });
  }

  /** @param {any} [options] */
  function trainLightGBMModel(samples = [], nEstimators = 28, lr = 0.08, lambdaReg = 1.2, valSamples = null, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    return trainBoostedEnsemble(samples, valSamples, {
      nEstimators, lr, lambdaReg, gamma: 0, minGain: 1e-4, leafCap: 1.2,
      maxDepth: opts.maxDepth ?? 3, minLeaf: opts.minLeaf ?? 8, splitBins: opts.splitBins ?? 16
    });
  }

  function fitDixonColesForSport(sportCat, games = [], deps = {}, opts = {}) {
    const { ratingStore, canonicalTeamKey, normalizeTeamKey, isGameConcluded, getLeagueScoringBaseline } = deps;
    const teamKeyFn = canonicalTeamKey || normalizeTeamKey;
    if (sportCat !== "soccer" && sportCat !== "hockey") return null;
    const cutoffRaw = Number(opts?.asOfTimestamp);
    const cutoffTs = Number.isFinite(cutoffRaw) && cutoffRaw > 0 ? cutoffRaw : Infinity;
    const xiRaw = Number(opts?.xi);
    const xi = Number.isFinite(xiRaw) && xiRaw > 0 ? clamp(xiRaw, 0.0005, 0.02) : 0.004;
    const gameTsFn = (g) => {
      const rawTs = g?.startTimestamp ?? g?.timestamp;
      const tsStr = typeof rawTs === "string" ? rawTs.trim() : "";
      const t = tsStr && /^\d+(\.\d+)?$/.test(tsStr) ? Number(tsStr) : (typeof rawTs === "string" ? Date.parse(rawTs) : Number(rawTs));
      if (Number.isFinite(t) && t > 0) return t;
      const parsed = g?.date ? Date.parse(g.date) : NaN;
      return Number.isFinite(parsed) ? parsed : 0;
    };
    const valid = [], teamSet = new Set();
    for (const g of games) {
      if (!isGameConcluded(g) || (g.sport || "other") !== sportCat) continue;
      const gTs = gameTsFn(g);
      if (Number.isFinite(cutoffTs) && gTs > 0 && gTs > cutoffTs) continue;
      const hG = Number(g.homeScore), aG = Number(g.awayScore);
      if (!Number.isFinite(hG) || !Number.isFinite(aG) || hG < 0 || aG < 0 || hG > 25 || aG > 25) continue;
      const hK = teamKeyFn(g.homeFull || g.home), aK = teamKeyFn(g.awayFull || g.away);
      if (!hK || !aK || hK === aK) continue;
      valid.push({
        hK, aK, hG: Math.round(hG), aG: Math.round(aG),
        lg: String(g.league || g.leagueCode || "global").toLowerCase().trim() || "global",
        ts: gTs, neutral: Boolean(g.neutralSite), w: 1
      });
      teamSet.add(hK); teamSet.add(aK);
    }
    const filteredValid = (sportCat === "soccer" ? valid.filter(v => v.hG <= 10 && v.aG <= 10) : valid)
      .sort((a, b) => (a.ts || 0) - (b.ts || 0));
    if (filteredValid.length < 4 || teamSet.size < 3) return null;
    let sigHash = 2166136261 >>> 0;
    let maxTs = 0;
    for (const gd of valid) {
      if ((gd.ts || 0) > maxTs) maxTs = gd.ts || 0;
      const tag = `${gd.lg}|${gd.hK}|${gd.aK}|${gd.hG}:${gd.aG}`;
      for (let i = 0; i < tag.length; i++) { sigHash ^= tag.charCodeAt(i); sigHash = Math.imul(sigHash, 16777619); }
    }
    const nowMs = Number.isFinite(cutoffTs) ? cutoffTs : maxTs;
    for (const gd of valid) {
      const daysAgo = gd.ts > 0 ? Math.max(0, Math.min(365, (nowMs - gd.ts) / 86400000)) : 7;
      gd.w = Math.exp(-xi * daysAgo);
    }
    const allowGlobalCache = !Number.isFinite(cutoffTs);
    const cacheKey = `${valid.length}|${maxTs}|${sigHash >>> 0}|${nowMs}|${xi}`;
    if (allowGlobalCache && ratingStore.dcParams?.[sportCat]?.cacheKey === cacheKey) return ratingStore.dcParams[sportCat];

    const sample = filteredValid.slice(-220), teams = Array.from(teamSet), idx = new Map(teams.map((t, i) => [t, i])), nT = teams.length;
    const mu0 = Math.log(Math.max(0.5, getLeagueScoringBaseline ? getLeagueScoringBaseline(sportCat, "").avg : 1.35));
    const paramCap = sportCat === "soccer" ? 0.85 : 1.1;
    const P = nT * 2 + 2, theta = new Float64Array(P);
    theta[nT * 2] = sportCat === "soccer" ? 0.16 : 0.12; theta[nT * 2 + 1] = -0.05;
    const m = new Float64Array(P), v = new Float64Array(P);
    const lr = 0.03, beta1 = 0.9, beta2 = 0.999, eps = 1e-8;

    for (let step = 1; step <= 320; step++) {
      const grad = new Float64Array(P), hfa = theta[nT * 2], rho = theta[nT * 2 + 1];
      for (const gd of sample) {
        const hi = idx.get(gd.hK), ai = idx.get(gd.aK);
        const lam = Math.exp(clamp(mu0 + theta[hi] + theta[nT + ai] + hfa, -2.5, 2.5));
        const mu = Math.exp(clamp(mu0 + theta[ai] + theta[nT + hi], -2.5, 2.5));
        let dLogLam = gd.hG - lam, dLogMu = gd.aG - mu, dRho = 0;
        if (gd.hG === 0 && gd.aG === 0) {
          const tau = clamp(1 - lam * mu * rho, 1e-4, 4);
          dRho += (-lam * mu) / tau; dLogLam += (-lam * mu * rho) / tau; dLogMu += (-lam * mu * rho) / tau;
        } else if (gd.hG === 0 && gd.aG === 1) {
          const tau = clamp(1 + lam * rho, 1e-4, 4);
          dRho += lam / tau; dLogLam += (lam * rho) / tau;
        } else if (gd.hG === 1 && gd.aG === 0) {
          const tau = clamp(1 + mu * rho, 1e-4, 4);
          dRho += mu / tau; dLogMu += (mu * rho) / tau;
        } else if (gd.hG === 1 && gd.aG === 1) {
          const tau = clamp(1 - rho, 1e-4, 4);
          dRho += -1 / tau;
        }
        grad[hi] -= gd.w * dLogLam; grad[nT + ai] -= gd.w * dLogLam;
        grad[ai] -= gd.w * dLogMu; grad[nT + hi] -= gd.w * dLogMu;
        grad[nT * 2] -= gd.w * dLogLam; grad[nT * 2 + 1] -= gd.w * dRho;
      }
      let attMean = 0, defMean = 0;
      for (let j = 0; j < nT; j++) { attMean += theta[j]; defMean += theta[nT + j]; }
      attMean /= nT; defMean /= nT;
      for (let j = 0; j < nT; j++) {
        grad[j] += 0.12 * theta[j] + 0.4 * attMean;
        grad[nT + j] += 0.12 * theta[nT + j] + 0.4 * defMean;
      }
      grad[nT * 2 + 1] += 0.25 * theta[nT * 2 + 1];
      const b1t = 1 - Math.pow(beta1, step), b2t = 1 - Math.pow(beta2, step);
      for (let p = 0; p < P; p++) {
        m[p] = beta1 * m[p] + (1 - beta1) * grad[p];
        v[p] = beta2 * v[p] + (1 - beta2) * grad[p] * grad[p];
        theta[p] -= lr * ((m[p] / b1t) / (Math.sqrt(v[p] / b2t) + eps));
      }
      for (let j = 0; j < nT * 2; j++) theta[j] = clamp(theta[j], -paramCap, paramCap);
      theta[nT * 2] = clamp(theta[nT * 2], -0.15, 0.55);
      theta[nT * 2 + 1] = clamp(theta[nT * 2 + 1], -0.25, 0.25);
    }

    const gameCounts = new Int32Array(nT);
    for (const gd of sample) { gameCounts[idx.get(gd.hK)]++; gameCounts[idx.get(gd.aK)]++; }
    const atkMap = new Map(), defMap = new Map();
    for (let j = 0; j < nT; j++) {
      const shrink = gameCounts[j] / (gameCounts[j] + 2);
      atkMap.set(teams[j], theta[j] * shrink);
      defMap.set(teams[j], theta[nT + j] * shrink);
    }
    const byLeague = {};
    if (sportCat === "soccer") {
      const leagueBuckets = new Map();
      for (const gd of filteredValid) {
        if (!leagueBuckets.has(gd.lg)) leagueBuckets.set(gd.lg, []);
        leagueBuckets.get(gd.lg).push(gd);
      }
      for (const [lg, lgGames] of leagueBuckets.entries()) {
        if (lgGames.length < 6) continue;
        let wSum = 0, hSum = 0, aSum = 0;
        for (const gd of lgGames) {
          const w = gd.w || 1;
          wSum += w; hSum += w * gd.hG; aSum += w * gd.aG;
        }
        if (!(wSum > 0)) continue;
        const lgMu0 = clamp(Math.log(clamp((hSum + aSum) / (2 * wSum), 0.4, 3.0)), -0.9, 1.15);
        const lgHfa = clamp(Math.log((hSum + 3) / (aSum + 3)) * 0.55, 0.02, 0.30);
        let lgBestRho = theta[nT * 2 + 1];
        let lgBestLL = -Infinity;
        for (let r = -0.20; r <= 0.1001; r += 0.02) {
          let ll = 0, lowScoreCount = 0;
          for (const gd of lgGames) {
            if (gd.hG > 1 || gd.aG > 1) continue;
            lowScoreCount++;
            const lH = clamp(Math.exp(lgMu0 + (atkMap.get(gd.hK) || 0) + (defMap.get(gd.aK) || 0) + (gd.neutral ? 0 : lgHfa)), 0.25, 4.5);
            const lA = clamp(Math.exp(lgMu0 + (atkMap.get(gd.aK) || 0) + (defMap.get(gd.hK) || 0)), 0.25, 4.5);
            let tau = 1;
            if (gd.hG === 0 && gd.aG === 0) tau = 1 - lH * lA * r;
            else if (gd.hG === 0 && gd.aG === 1) tau = 1 + lH * r;
            else if (gd.hG === 1 && gd.aG === 0) tau = 1 + lA * r;
            else if (gd.hG === 1 && gd.aG === 1) tau = 1 - r;
            ll += (gd.w || 1) * Math.log(Math.max(0.05, tau));
          }
          if (lowScoreCount > 0 && ll > lgBestLL) { lgBestLL = ll; lgBestRho = Number(r.toFixed(3)); }
        }
        byLeague[lg] = {
          mu0: Number(lgMu0.toFixed(4)), homeAdv: Number(lgHfa.toFixed(4)),
          rho: lgBestRho, gamesCount: lgGames.length
        };
      }
    }
    const model = {
      mu0, atkMap, defMap, homeAdv: theta[nT * 2], rho: theta[nT * 2 + 1],
      xi, asOfTimestamp: nowMs, byLeague,
      gamesCount: filteredValid.length, cacheKey
    };
    if (allowGlobalCache) ratingStore.dcParams[sportCat] = model;
    return model;
  }


  function fitCalibrationTemperature(samples) {
    if (!Array.isArray(samples) || samples.length < 4) return { temp: 1.0, bias: 0.0 };
    let temp = 1.0, bias = 0.0;
    const regT = 0.04, regB = 0.02;
    let wSum = 0;
    for (const s of samples) wSum += (Number.isFinite(s.weight) && s.weight > 0 ? s.weight : 1.0);
    wSum = Math.max(1e-6, wSum);
    for (let iter = 0; iter < 25; iter++) {
      let gT = regT * (temp - 1.0), gB = regB * bias;
      let hTT = regT, hBB = regB, hTB = 0;
      for (const s of samples) {
        const sw = Number.isFinite(s.weight) && s.weight > 0 ? s.weight : 1.0;
        const x = safeLogit(s.rawProb), y = softOutcome(s.actual);
        const pHat = clampProb(1 / (1 + Math.exp(-(temp * x + bias))));
        const w = Math.max(1e-5, pHat * (1 - pHat)) * sw;
        gT += (sw * (pHat - y) * x) / wSum; gB += (sw * (pHat - y)) / wSum;
        hTT += (w * x * x) / wSum; hBB += w / wSum; hTB += (w * x) / wSum;
      }
      const det = hTT * hBB - hTB * hTB;
      if (Math.abs(det) < 1e-10) break;
      const dT = (hBB * gT - hTB * gB) / det;
      const dB = (hTT * gB - hTB * gT) / det;
      temp = clamp(temp - dT, 0.35, 2.5);
      bias = clamp(bias - dB, -0.75, 0.75);
      if (Math.abs(dT) < 1e-6 && Math.abs(dB) < 1e-6) break;
    }
    return { temp: Number(temp.toFixed(4)), bias: Number(bias.toFixed(4)) };
  }
  function computeReliabilityBins(samples, temp = 1.0, bias = 0.0, numBins = 10) {
    // Use the same recency weights as the calibration fit. Fractional outcomes
    // (0.5 for a soccer draw) are valid soft labels for Brier and log-loss.
    const buckets = Array.from({ length: numBins }, (_, idx) => ({ idx, rangeLabel: `${idx * 10}-${(idx + 1) * 10}%`, count: 0, sumW: 0, sumCalW: 0, sumActualW: 0 }));
    let brierCalSum = 0, logLossSum = 0, wSum = 0, n = samples.length;
    for (const s of samples) {
      const sw = Number.isFinite(s.weight) && s.weight > 0 ? Number(s.weight) : 1.0;
      const pCal = clampProb(sigmoid(temp * safeLogit(s.rawProb) + bias));
      const y = softOutcome(s.actual);
      brierCalSum += sw * Math.pow(pCal - y, 2);
      logLossSum += sw * -(y * Math.log(pCal) + (1 - y) * Math.log(1 - pCal));
      wSum += sw;
      const bIdx = Math.min(numBins - 1, Math.max(0, Math.floor(pCal * numBins)));
      const b = buckets[bIdx];
      b.count += 1; b.sumW += sw; b.sumCalW += sw * pCal; b.sumActualW += sw * y;
    }
    let eceCal = 0;
    const bins = buckets.map(b => {
      if (!b.count) return { ...b, avgCal: null, actualWinRate: null };
      const avgCal = b.sumCalW / b.sumW;
      const actualWinRate = b.sumActualW / b.sumW;
      if (wSum > 0) eceCal += (b.sumW / wSum) * Math.abs(avgCal - actualWinRate);
      return { ...b, avgCal, actualWinRate };
    });
    return { bins, brierCal: wSum > 0 ? brierCalSum / wSum : null, logLossCal: wSum > 0 ? logLossSum / wSum : null, eceCal: wSum > 0 ? eceCal : null };
  }

  function normalizeWeights(weights, k) {
    const n = Math.max(1, Number(k) || (Array.isArray(weights) ? weights.length : 0) || 1);
    const raw = Array.from({ length: n }, (_, i) => {
      const v = Array.isArray(weights) ? Number(weights[i]) : NaN;
      return Number.isFinite(v) && v > 0 ? v : 0;
    });
    const sum = raw.reduce((a, b) => a + b, 0);
    if (sum <= 0) return Array.from({ length: n }, () => 1 / n);
    return raw.map(v => v / sum);
  }
  function blendEnsembleComponents(components, weights) {
    const comps = Array.isArray(components) ? components : [];
    const w = normalizeWeights(weights, comps.length);
    let z = 0;
    for (let i = 0; i < comps.length; i++) z += w[i] * safeLogit(comps[i]);
    return clampProb(sigmoid(z));
  }
  /**
   * Fit regularized log-loss/Brier-optimal ensemble weights on the logit scale.
   * Weights are softmax-parameterized and shrunk toward a prior with L2 penalty.
   * @param {Array<{components?: number[], probs?: number[], actual: number, weight?: number}>} samples
   * @param {{prior?: number[], lambda?: number, lossMode?: string, loss?: string, iterations?: number, learningRate?: number, minSamples?: number}} [opts]
   * @returns {{weights: number[], prior: number[], sampleCount: number, iterations: number, loss: number|null, objective: string|null, lossMode: string, lambda: number}}
   */
  function fitEnsembleWeights(samples, opts = {}) {
    const rows = (Array.isArray(samples) ? samples : []).filter(s => {
      const comps = Array.isArray(s?.components) ? s.components : (Array.isArray(s?.probs) ? s.probs : null);
      return comps && comps.length >= 2 && comps.every(p => Number.isFinite(Number(p))) && Number.isFinite(Number(s.actual));
    });
    const k = rows.length ? (Array.isArray(rows[0].components) ? rows[0].components.length : rows[0].probs.length) : (Array.isArray(opts.prior) ? opts.prior.length : 3);
    const prior = normalizeWeights(opts.prior, k);
    const lambdaRaw = Number(opts.lambda);
    const lambda = Number.isFinite(lambdaRaw) && lambdaRaw >= 0 ? lambdaRaw : 0.15;
    const lossMode = String(opts.lossMode || opts.loss || "logloss").toLowerCase();
    const minSamples = Math.max(4, Math.floor(Number(opts.minSamples) || 8));
    if (rows.length < minSamples) {
      return { weights: prior.slice(), prior, sampleCount: rows.length, iterations: 0, loss: null, objective: null, lossMode, lambda };
    }
    const xs = rows.map(s => (Array.isArray(s.components) ? s.components : s.probs).map(p => safeLogit(p)));
    const ys = rows.map(s => softOutcome(s.actual));
    const ws = rows.map(s => (Number.isFinite(Number(s.weight)) && Number(s.weight) > 0 ? Number(s.weight) : 1));
    const wSum = Math.max(1e-9, ws.reduce((a, b) => a + b, 0));
    let alpha = prior.map(p => Math.log(Math.max(1e-6, p)));
    const m = new Array(k).fill(0), v = new Array(k).fill(0);
    const lr = Math.max(0.005, Math.min(0.5, Number(opts.learningRate) || 0.08));
    const maxIter = Math.max(20, Math.min(1200, Math.floor(Number(opts.iterations) || 400)));
    let loss = null;
    for (let iter = 1; iter <= maxIter; iter++) {
      const maxA = Math.max(...alpha);
      const exps = alpha.map(a => Math.exp(a - maxA));
      const sumExp = exps.reduce((a, b) => a + b, 0);
      const w = exps.map(e => e / sumExp);
      const gW = new Array(k).fill(0);
      let dataLoss = 0;
      for (let r = 0; r < rows.length; r++) {
        let z = 0;
        for (let j = 0; j < k; j++) z += w[j] * xs[r][j];
        const p = clampProb(sigmoid(z));
        const y = ys[r], sw = ws[r] / wSum;
        if (lossMode === "brier") {
          dataLoss += sw * Math.pow(p - y, 2);
          const d = 2 * (p - y) * p * (1 - p);
          for (let j = 0; j < k; j++) gW[j] += sw * d * xs[r][j];
        } else if (lossMode === "blend") {
          dataLoss += sw * 0.5 * (Math.pow(p - y, 2) - (y * Math.log(p) + (1 - y) * Math.log(1 - p)));
          const d = 0.5 * (2 * (p - y) * p * (1 - p) + (p - y));
          for (let j = 0; j < k; j++) gW[j] += sw * d * xs[r][j];
        } else {
          dataLoss += sw * -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
          const d = p - y;
          for (let j = 0; j < k; j++) gW[j] += sw * d * xs[r][j];
        }
      }
      const pen = lambda * w.reduce((acc, wj, j) => acc + Math.pow(wj - prior[j], 2), 0);
      loss = dataLoss + pen;
      const dot = w.reduce((acc, wj, j) => acc + wj * gW[j], 0);
      const penDot = w.reduce((acc, wj, j) => acc + (wj - prior[j]) * wj, 0);
      const grad = new Array(k);
      for (let j = 0; j < k; j++) {
        const dataGrad = w[j] * (gW[j] - dot);
        const penGrad = 2 * lambda * w[j] * ((w[j] - prior[j]) - penDot);
        grad[j] = dataGrad + penGrad;
      }
      let gradNorm = 0;
      for (let j = 0; j < k; j++) gradNorm += grad[j] * grad[j];
      gradNorm = Math.sqrt(gradNorm);
      if (gradNorm < 1e-8) break;
      const b1 = 0.9, b2 = 0.999, eps = 1e-8;
      for (let j = 0; j < k; j++) {
        m[j] = b1 * m[j] + (1 - b1) * grad[j];
        v[j] = b2 * v[j] + (1 - b2) * grad[j] * grad[j];
        const mHat = m[j] / (1 - Math.pow(b1, iter));
        const vHat = v[j] / (1 - Math.pow(b2, iter));
        alpha[j] = clamp(alpha[j] - lr * mHat / (Math.sqrt(vHat) + eps), -8, 8);
      }
    }
    const maxA = Math.max(...alpha);
    const exps = alpha.map(a => Math.exp(a - maxA));
    const sumExp = exps.reduce((a, b) => a + b, 0);
    const weights = exps.map(e => Number((e / sumExp).toFixed(6)));
    const roundedSum = weights.reduce((a, b) => a + b, 0);
    if (roundedSum > 0) weights[weights.length - 1] = Number((weights[weights.length - 1] + (1 - roundedSum)).toFixed(6));
    return { weights, prior, sampleCount: rows.length, iterations: maxIter, loss: Number(loss.toFixed(6)), objective: lossMode, lossMode, lambda };
  }
  /**
   * Chronological 60/40 meta-model: fit weights, temperature and bias on the
   * training slice, then score holdout and rolling skill against the de-vigged market.
   * @param {Array<{components?: number[], probs?: number[], actual: number, weight?: number, marketProb?: number|null}>} samples
   * @param {{prior?: number[], splitRatio?: number, minSamples?: number, minFit?: number, minHoldout?: number, minMarket?: number, lambda?: number, lossMode?: string, loss?: string, iterations?: number, learningRate?: number}} [opts]
   * @returns {any}
   */
  function fitMetaModel(samples, opts = {}) {
    const rows = (Array.isArray(samples) ? samples : []).filter(s => {
      const comps = Array.isArray(s?.components) ? s.components : (Array.isArray(s?.probs) ? s.probs : null);
      return comps && comps.length >= 2 && comps.every(p => Number.isFinite(Number(p))) && Number.isFinite(Number(s.actual));
    });
    const k = rows.length ? (Array.isArray(rows[0].components) ? rows[0].components.length : rows[0].probs.length) : (Array.isArray(opts.prior) ? opts.prior.length : 3);
    const prior = normalizeWeights(opts.prior, k);
    const splitRatio = clamp(Number.isFinite(Number(opts.splitRatio)) ? Number(opts.splitRatio) : 0.6, 0.5, 0.8);
    const minSamples = Math.max(8, Math.floor(Number(opts.minSamples) || 30));
    const minFit = Math.max(8, Math.floor(Number(opts.minFit) || 20));
    const minHoldout = Math.max(4, Math.floor(Number(opts.minHoldout) || 10));
    const minMarket = Math.max(3, Math.floor(Number(opts.minMarket) || 8));
    const splitIdx = Math.floor(rows.length * splitRatio);
    const fitRows = rows.slice(0, splitIdx);
    const holdRows = rows.slice(splitIdx);
    const canHoldout = rows.length >= minSamples && fitRows.length >= minFit && holdRows.length >= minHoldout;
    const trainRows = canHoldout ? fitRows : rows;
    const evalRows = canHoldout ? holdRows : rows;
    const fit = fitEnsembleWeights(trainRows, { prior, lambda: opts.lambda, lossMode: opts.lossMode, iterations: opts.iterations });
    const weights = fit.weights;
    const withRaw = (list) => list.map(s => ({ ...s, rawProb: blendEnsembleComponents(Array.isArray(s.components) ? s.components : s.probs, weights) }));
    const trainWithRaw = withRaw(trainRows);
    const evalWithRaw = withRaw(evalRows);
    const cal = fitCalibrationTemperature(trainWithRaw);
    const metrics = computeReliabilityBins(evalWithRaw, cal.temp, cal.bias, 10);
    const inSampleMetrics = computeReliabilityBins(trainWithRaw, cal.temp, cal.bias, 10);
    const marketRows = evalWithRaw.filter(s => Number.isFinite(Number(s.marketProb)) && Number(s.marketProb) > 0 && Number(s.marketProb) < 1);
    let marketSkill = null, marketShrinkWeight = 0, marketWeight = null;
    const trainMarketRows = trainWithRaw.filter(s => Number.isFinite(Number(s.marketProb)) && Number(s.marketProb) > 0 && Number(s.marketProb) < 1);
    if (trainMarketRows.length >= minMarket) {
      // Fit the market blend weight on the training slice only; holdout stays untouched.
      let bestW = 0, bestLoss = Infinity;
      for (let wi = 0; wi <= 20; wi++) {
        const w = wi / 20;
        let loss = 0;
        for (const row of trainMarketRows) {
          const sw = Number.isFinite(Number(row.weight)) && Number(row.weight) > 0 ? Number(row.weight) : 1;
          const y = softOutcome(row.actual);
          const pModel = clampProb(sigmoid(cal.temp * safeLogit(row.rawProb) + cal.bias));
          const p = clampProb(sigmoid((1 - w) * safeLogit(pModel) + w * safeLogit(Number(row.marketProb))));
          loss += sw * -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
        }
        if (loss < bestLoss) { bestLoss = loss; bestW = w; }
      }
      marketWeight = Number(bestW.toFixed(4));
    }
    if (marketRows.length >= minMarket) {
      let wSum = 0, modelBrier = 0, marketBrier = 0, modelLL = 0, marketLL = 0;
      for (const s of marketRows) {
        const sw = Number.isFinite(Number(s.weight)) && Number(s.weight) > 0 ? Number(s.weight) : 1;
        const y = softOutcome(s.actual);
        const p = clampProb(sigmoid(cal.temp * safeLogit(s.rawProb) + cal.bias));
        const m = clampProb(Number(s.marketProb));
        modelBrier += sw * Math.pow(p - y, 2);
        marketBrier += sw * Math.pow(m - y, 2);
        modelLL += sw * -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
        marketLL += sw * -(y * Math.log(m) + (1 - y) * Math.log(1 - m));
        wSum += sw;
      }
      modelBrier /= wSum; marketBrier /= wSum; modelLL /= wSum; marketLL /= wSum;
      const brierSkill = marketBrier > 1e-12 ? 1 - modelBrier / marketBrier : 0;
      const logLossSkill = marketLL > 1e-12 ? 1 - modelLL / marketLL : 0;
      const skillScore = 0.5 * (brierSkill + logLossSkill);
      // Rolling window over holdout rows catches recent underperformance vs the market.
      const rollingWindow = Math.max(5, Math.min(20, Math.floor(marketRows.length / 2) || 5));
      const rolling = [];
      for (let end = rollingWindow; end <= marketRows.length; end++) {
        let rw = 0, rmB = 0, rkB = 0, rmL = 0, rkL = 0;
        for (let j = end - rollingWindow; j < end; j++) {
          const row = marketRows[j];
          const sw = Number.isFinite(Number(row.weight)) && Number(row.weight) > 0 ? Number(row.weight) : 1;
          const y = softOutcome(row.actual);
          const p = clampProb(sigmoid(cal.temp * safeLogit(row.rawProb) + cal.bias));
          const m = clampProb(Number(row.marketProb));
          rmB += sw * Math.pow(p - y, 2); rkB += sw * Math.pow(m - y, 2);
          rmL += sw * -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
          rkL += sw * -(y * Math.log(m) + (1 - y) * Math.log(1 - m));
          rw += sw;
        }
        const rBrier = rkB > 1e-12 ? 1 - rmB / rkB : 0;
        const rLL = rkL > 1e-12 ? 1 - rmL / rkL : 0;
        rolling.push({ endIndex: end, sampleCount: rollingWindow, skillScore: Number((0.5 * (rBrier + rLL)).toFixed(6)) });
      }
      const recentSkillScore = rolling.length ? rolling[rolling.length - 1].skillScore : skillScore;
      marketSkill = {
        sampleCount: marketRows.length,
        modelBrier: Number(modelBrier.toFixed(6)), marketBrier: Number(marketBrier.toFixed(6)),
        modelLogLoss: Number(modelLL.toFixed(6)), marketLogLoss: Number(marketLL.toFixed(6)),
        brierSkill: Number(brierSkill.toFixed(6)), logLossSkill: Number(logLossSkill.toFixed(6)),
        skillScore: Number(skillScore.toFixed(6)),
        rollingWindow, recentSkillScore: Number(recentSkillScore.toFixed(6)), rolling
      };
      if (canHoldout) {
        const shrinkSkill = recentSkillScore;
        marketShrinkWeight = shrinkSkill <= 0
          ? clamp(0.15 + (-shrinkSkill) * 10, 0.15, 0.75)
          : 0;
      }
    }
    return {
      weights, prior, temp: cal.temp, bias: cal.bias,
      sampleCount: rows.length, fitCount: canHoldout ? fitRows.length : rows.length,
      holdoutCount: canHoldout ? holdRows.length : 0,
      evaluationScope: canHoldout ? "out-of-sample-chronological-holdout" : "in-sample-not-held-out",
      passed: canHoldout,
      metrics, inSampleMetrics,
      marketSkill, marketWeight, marketShrinkWeight: Number(marketShrinkWeight.toFixed(4)),
      marketSampleCount: marketRows.length,
      splitRatio, lossMode: fit.lossMode, lambda: fit.lambda
    };
  }

  function getEmpiricalBinConfidence(prob, ratingStore) {
    const p = clampProb(prob);
    const bins = ratingStore.calibration?.probCal?.bins || [];
    const idx = Math.min(bins.length - 1, Math.max(0, Math.floor(p * bins.length)));
    const b = bins[idx];
    if (b && b.count >= 3 && Number.isFinite(b.actualWinRate)) {
      const shrink = b.count / (b.count + 10);
      const emp = clampProb(b.actualWinRate);
      const blended = shrink * emp + (1 - shrink) * p;
      return Number(clamp(0.5 * (p * 100) + 0.5 * (blended * 100), 1, 99).toFixed(1));
    }
    return Number(clamp(p * 100, 1, 99).toFixed(1));
  }


  return {
    glicko2Step,
    evalLgbTree,
    trainXGBoostModel,
    trainLightGBMModel,
    fitDixonColesForSport,
    fitCalibrationTemperature,
    computeReliabilityBins,
    fitEnsembleWeights,
    fitMetaModel,
    blendEnsembleComponents,
    normalizeWeights,
    getEmpiricalBinConfidence
  };
});
