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
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function softOutcome(v) { const n = Number(v); return Number.isFinite(n) ? clamp(n, 0, 1) : 0; }
  function sigmoid(z) { if (z > 35) return 1 - 1e-15; if (z < -35) return 1e-15; return 1 / (1 + Math.exp(-z)); }
  function clampProb(p) { return Number.isFinite(p) ? Math.min(0.9985, Math.max(0.0015, p)) : 0.5; }
  function safeLogit(p) { const c = clampProb(p); return Math.log(c / (1 - c)); }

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
  function trainXGBoostModel(samples = [], nEstimators = 18, lr = 0.14, lambdaReg = 1.5, alphaReg = 0.25, gamma = 0.02, valSamples = null) {
    if (samples.length < 6) return null;
    const n = samples.length, preds = new Float64Array(n), trees = [], numFeats = samples[0].feats.length;
    const cleanFeats = samples.map(s => s.feats.map(v => (Number.isFinite(Number(v)) ? Number(v) : 0)));
    const hasVal = Array.isArray(valSamples) && valSamples.length >= 4;
    const valN = hasVal ? valSamples.length : 0;
    const valClean = hasVal ? valSamples.map(s => s.feats.map(v => (Number.isFinite(Number(v)) ? Number(v) : 0))) : null;
    const valPreds = hasVal ? new Float64Array(valN) : null;
    let bestValLl = Infinity, bestCount = 0, staleRounds = 0;
    const softThresh = (g) => Math.abs(g) <= alphaReg ? 0 : (g > 0 ? g - alphaReg : g + alphaReg);
    for (let m = 0; m < nEstimators; m++) {
      const grad = new Float64Array(n), hess = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const w = Number.isFinite(samples[i].w) && samples[i].w > 0 ? samples[i].w : 1;
        const p = sigmoid(preds[i]);
        grad[i] = w * (p - samples[i].y);
        hess[i] = w * Math.max(1e-4, p * (1 - p));
      }
      const fitBestSplit = (indices) => {
        let G = 0, H = 0; for (const idx of indices) { G += grad[idx]; H += hess[idx]; }
        const tG = softThresh(G), baseScore = (tG * tG) / (H + lambdaReg); let best = null;
        for (let f = 0; f < numFeats; f++) {
          const vals = indices.map(idx => cleanFeats[idx][f]).sort((a, b) => a - b);
          let prevThresh = NaN;
          for (let b = 1; b < 8; b++) {
            const thresh = vals[Math.floor((b * vals.length) / 8)];
            if (thresh === prevThresh) continue;
            prevThresh = thresh;
            let GL = 0, HL = 0; const leftIdx = [], rightIdx = [];
            for (const idx of indices) { if (cleanFeats[idx][f] <= thresh) { GL += grad[idx]; HL += hess[idx]; leftIdx.push(idx); } else rightIdx.push(idx); }
            if (leftIdx.length < 2 || rightIdx.length < 2) continue;
            const GR = G - GL, HR = H - HL;
            if (HL < 0.35 || HR < 0.35) continue;
            const tGL = softThresh(GL), tGR = softThresh(GR);
            const gain = 0.5 * ((tGL * tGL) / (HL + lambdaReg) + (tGR * tGR) / (HR + lambdaReg) - baseScore) - gamma;
            if (gain > 0 && (!best || gain > best.gain)) best = { feat: f, thresh, gain, leftIdx, rightIdx, GL, HL, GR, HR };
          }
        }
        return best;
      };
      const rootSplit = fitBestSplit(Array.from({ length: n }, (_, i) => i));
      if (!rootSplit) break;
      const lw = (gS, hS) => Math.max(-1.1, Math.min(1.1, -(softThresh(gS) / (hS + lambdaReg)) * lr));
      const leftChild = rootSplit.leftIdx.length >= 6 ? fitBestSplit(rootSplit.leftIdx) : null;
      const rightChild = rootSplit.rightIdx.length >= 6 ? fitBestSplit(rootSplit.rightIdx) : null;
      const treeNode = {
        feat: rootSplit.feat, thresh: rootSplit.thresh,
        left: leftChild ? { feat: leftChild.feat, thresh: leftChild.thresh, leftVal: lw(leftChild.GL, leftChild.HL), rightVal: lw(leftChild.GR, leftChild.HR) } : { val: lw(rootSplit.GL, rootSplit.HL) },
        right: rightChild ? { feat: rightChild.feat, thresh: rightChild.thresh, leftVal: lw(rightChild.GL, rightChild.HL), rightVal: lw(rightChild.GR, rightChild.HR) } : { val: lw(rootSplit.GR, rootSplit.HR) }
      };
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

  function trainLightGBMModel(samples = [], nEstimators = 16, lr = 0.16, lambdaReg = 1.2, valSamples = null) {
    if (samples.length < 6) return null;
    const n = samples.length, preds = new Float64Array(n), trees = [], numFeats = samples[0].feats.length;
    const cleanFeats = samples.map(s => s.feats.map(v => (Number.isFinite(Number(v)) ? Number(v) : 0)));
    const hasVal = Array.isArray(valSamples) && valSamples.length >= 4;
    const valN = hasVal ? valSamples.length : 0;
    const valClean = hasVal ? valSamples.map(s => s.feats.map(v => (Number.isFinite(Number(v)) ? Number(v) : 0))) : null;
    const valPreds = hasVal ? new Float64Array(valN) : null;
    let bestValLl = Infinity, bestCount = 0, staleRounds = 0;
    for (let m = 0; m < nEstimators; m++) {
      const grad = new Float64Array(n), hess = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const w = Number.isFinite(samples[i].w) && samples[i].w > 0 ? samples[i].w : 1;
        const p = sigmoid(preds[i]);
        grad[i] = w * (p - samples[i].y);
        hess[i] = w * Math.max(1e-4, p * (1 - p));
      }
      const fitBestSplit = (indices) => {
        let G = 0, H = 0; for (const idx of indices) { G += grad[idx]; H += hess[idx]; }
        const baseGain = (G * G) / (H + lambdaReg); let best = null;
        for (let f = 0; f < numFeats; f++) {
          const vals = indices.map(idx => cleanFeats[idx][f]).sort((a, b) => a - b);
          let prevThresh = NaN;
          for (let b = 1; b < 8; b++) {
            const thresh = vals[Math.floor((b * vals.length) / 8)];
            if (thresh === prevThresh) continue;
            prevThresh = thresh;
            let GL = 0, HL = 0; const leftIdx = [], rightIdx = [];
            for (const idx of indices) { if (cleanFeats[idx][f] <= thresh) { GL += grad[idx]; HL += hess[idx]; leftIdx.push(idx); } else rightIdx.push(idx); }
            if (leftIdx.length < 2 || rightIdx.length < 2) continue;
            const GR = G - GL, HR = H - HL;
            if (HL < 0.35 || HR < 0.35) continue;
            const gain = (GL * GL) / (HL + lambdaReg) + (GR * GR) / (HR + lambdaReg) - baseGain;
            if (!best || gain > best.gain) best = { feat: f, thresh, gain, leftIdx, rightIdx, GL, HL, GR, HR };
          }
        }
        return best;
      };
      const rootSplit = fitBestSplit(Array.from({ length: n }, (_, i) => i));
      if (!rootSplit || rootSplit.gain <= 1e-4) break;
      const lw = (gS, hS) => Math.max(-1.2, Math.min(1.2, -(gS / (hS + lambdaReg)) * lr));
      const treeNode = { feat: rootSplit.feat, thresh: rootSplit.thresh, leftVal: lw(rootSplit.GL, rootSplit.HL), rightVal: lw(rootSplit.GR, rootSplit.HR) };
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
        ts: gTs, neutral: Boolean(g.neutralSite)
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
    getEmpiricalBinConfidence
  };
});
