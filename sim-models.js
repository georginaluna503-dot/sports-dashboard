/* ═══════════════════════════════════════════════════════════════════════
 * sim-models.js — Sport Markov/Log5 & Monte Carlo Game Simulators
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. Provides deterministic seeded simulators
 *   for soccer (bivariate Poisson/Dixon-Coles), football (drive-state),
 *   basketball (pace/efficiency), tennis (Markov point-to-match), and ZenGM.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SimModels = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function clampProb(p) { return Number.isFinite(p) ? Math.min(0.9985, Math.max(0.0015, p)) : 0.5; }
  function seededHash(str = "") {
    let h = 2166136261 >>> 0;
    const s = String(str);
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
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
  // Same numeric range as QuantEngine.samplePoisson (0..100000). The previous
  // 40 clamp silently changed the distribution for high-mean counts.
  function samplePoisson(rng, lam) {
    const n = Number(lam);
    const l = Number.isFinite(n) ? Math.max(0, Math.min(100000, n)) : 0;
    if (l === 0) return 0;
    const pieces = Math.ceil(l / 20), rate = l / pieces;
    let total = 0;
    for (let i = 0; i < pieces; i++) { const limit = Math.exp(-rate); let p = 1, k = 0; do { k++; p *= rng(); } while (p > limit); total += k - 1; }
    return total;
  }

  function tennisPointToGameProb(p) {
    const q = 1 - p, p2 = p * p, q2 = q * q;
    return clampProb(Math.pow(p, 4) * (1 + 4 * q + 10 * q2) + (20 * Math.pow(p, 3) * Math.pow(q, 3)) * (p2 / Math.max(1e-9, p2 + q2)));
  }
  function tennisTiebreakProb(p) {
    const q = 1 - p;
    const dp = Array.from({ length: 8 }, () => new Float64Array(8));
    dp[0][0] = 1;
    let pWin = 0;
    const pDeuce = (p * p) / Math.max(1e-9, p * p + q * q);
    for (let a = 0; a <= 6; a++) {
      for (let b = 0; b <= 6; b++) {
        const cur = dp[a][b]; if (!cur) continue;
        if (a === 6 && b === 6) { pWin += cur * pDeuce; continue; }
        if (a + 1 === 7 && b <= 5) pWin += cur * p; else if (a + 1 <= 6) dp[a + 1][b] += cur * p;
        if (b + 1 <= 6) dp[a][b + 1] += cur * q;
      }
    }
    return clampProb(pWin);
  }
  function tennisSuperTiebreakProb(p, targetPts = 10) {
    const q = 1 - p, N = Math.max(7, Math.min(15, Math.round(Number(targetPts) || 10)));
    const dp = Array.from({ length: N + 1 }, () => new Float64Array(N + 1));
    dp[0][0] = 1;
    let pWin = 0;
    const pDeuce = (p * p) / Math.max(1e-9, p * p + q * q);
    for (let a = 0; a <= N - 1; a++) {
      for (let b = 0; b <= N - 1; b++) {
        const cur = dp[a][b]; if (!cur) continue;
        if (a === N - 1 && b === N - 1) { pWin += cur * pDeuce; continue; }
        if (a + 1 === N && b <= N - 2) pWin += cur * p; else if (a + 1 <= N - 1) dp[a + 1][b] += cur * p;
        if (b + 1 <= N - 1) dp[a][b + 1] += cur * q;
      }
    }
    return clampProb(pWin);
  }
  function tennisTwoServerSetProb(pPointServerA, pPointServerB, useSuperTb = false) {
    const pHoldA = tennisPointToGameProb(clampProb(pPointServerA));
    const pBreakB = 1 - tennisPointToGameProb(clampProb(pPointServerB));
    const pAvgPoint = clampProb(0.5 * (clampProb(pPointServerA) + (1 - clampProb(pPointServerB))));
    const pTb = useSuperTb ? tennisSuperTiebreakProb(pAvgPoint, 10) : tennisTiebreakProb(pAvgPoint);
    const dp = Array.from({ length: 8 }, () => new Float64Array(8));
    dp[0][0] = 1;
    let pWin = 0;
    for (let a = 0; a <= 7; a++) {
      for (let b = 0; b <= 7; b++) {
        const cur = dp[a][b]; if (!cur) continue;
        if (a === 6 && b === 6) { pWin += cur * pTb; continue; }
        if ((a === 6 && b <= 4) || (a === 7 && b === 5)) { pWin += cur; continue; }
        if ((b === 6 && a <= 4) || (b === 7 && a === 5)) continue;
        const aServes = ((a + b) % 2 === 0);
        const pG = aServes ? pHoldA : pBreakB;
        const qG = 1 - pG;
        if (a + 1 <= 7) dp[a + 1][b] += cur * pG;
        if (b + 1 <= 7) dp[a][b + 1] += cur * qG;
      }
    }
    return clampProb(pWin);
  }
  function tennisGameToSetProb(pG, pTb) {
    const qG = 1 - pG;
    const dp = Array.from({ length: 8 }, () => new Float64Array(8));
    dp[0][0] = 1;
    let pWin = 0;
    for (let a = 0; a <= 7; a++) {
      for (let b = 0; b <= 7; b++) {
        const cur = dp[a][b]; if (!cur) continue;
        if (a === 6 && b === 6) { pWin += cur * pTb; continue; }
        if ((a === 6 && b <= 4) || (a === 7 && b === 5)) { pWin += cur; continue; }
        if ((b === 6 && a <= 4) || (b === 7 && a === 5)) continue;
        if (a + 1 <= 7) dp[a + 1][b] += cur * pG;
        if (b + 1 <= 7) dp[a][b + 1] += cur * qG;
      }
    }
    return clampProb(pWin);
  }
  function tennisMatchProbFromPoint(pPoint, bestOf5 = false) {
    const p = clampProb(pPoint);
    const pGame = tennisPointToGameProb(p);
    const pTb = tennisTiebreakProb(p);
    const pSet = tennisGameToSetProb(pGame, pTb);
    const qSet = 1 - pSet;
    return bestOf5
      ? clampProb(Math.pow(pSet, 3) * (1 + 3 * qSet + 6 * qSet * qSet))
      : clampProb(pSet * pSet * (1 + 2 * qSet));
  }
  function tennisPointProbFromMatch(targetProb, bestOf5 = false) {
    // Invert the point -> game -> set -> match chain. The match-level input is
    // preserved instead of being amplified by the steep tennis curve.
    const target = clampProb(targetProb);
    let lo = 0.20, hi = 0.80;
    for (let i = 0; i < 48; i++) {
      const mid = 0.5 * (lo + hi);
      if (tennisMatchProbFromPoint(mid, bestOf5) < target) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
  }
  function log5WinProb(pA, pB) {
    const a = clampProb(pA), b = clampProb(pB);
    return clampProb((a * (1 - b)) / Math.max(1e-9, a * (1 - b) + b * (1 - a)));
  }


  /* ─── Sport-Specific Simulation Engines: footballsim, fbsimcore, basket-simulation, ZenGM ─── */
  function sampleGamma(rng, shape, scale) {
    const a = Math.max(1e-6, Number(shape) || 1e-6);
    const s = Math.max(1e-9, Number(scale) || 1e-9);
    if (a < 1) {
      const u = Math.max(1e-12, rng());
      return sampleGamma(rng, a + 1, s) * Math.pow(u, 1 / a);
    }
    const d = a - 1 / 3, c = 1 / Math.sqrt(9 * d);
    for (;;) {
      let x, v;
      do { x = sampleStandardNormal(rng); v = 1 + c * x; } while (v <= 0);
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
    return samplePoisson(rng, sampleGamma(rng, r, m / r));
  }
  function dcLowScoreWeight(h, a, lamH, lamA, rho) {
    if (!rho) return 1;
    if (h === 0 && a === 0) return Math.max(0.1, 1 - lamH * lamA * rho);
    if (h === 1 && a === 0) return Math.max(0.1, 1 + lamA * rho);
    if (h === 0 && a === 1) return Math.max(0.1, 1 + lamH * rho);
    if (h === 1 && a === 1) return Math.max(0.1, 1 - rho);
    return 1;
  }

  function simulateFootballSim({ featH, featA, eloH, eloA, baseAvg = 1.35, mktTotal = 2.65, rho = null, lamH = null, lamA = null, trials = 1000, seedKey = "" }, deps = {}) {
    const { fitDixonColesForSport } = deps;
    // footballsim (Intent-Action-Physics discrete 90-min zone & fatigue simulator)
    const nTrials = Math.max(120, Math.min(2500, Number(trials) || 1000));
    const rng = mulberry32(seededHash(seedKey || `footballsim|${eloH}|${eloA}|${mktTotal}`));
    const hasRho = rho !== null && rho !== undefined && rho !== "" && Number.isFinite(Number(rho));
    const dcFit = hasRho ? { rho: Number(rho) }
      : (typeof fitDixonColesForSport === "function" ? fitDixonColesForSport("soccer") : null);
    const fitRho = Number(dcFit?.rho);
    const dcRho = clamp(Number.isFinite(fitRho) ? fitRho : -0.09, -0.22, 0.22);
    const atkH = clamp(featH?.atk ?? 1.0, 0.55, 1.85), defH = clamp(featH?.def ?? 1.0, 0.55, 1.85);
    const atkA = clamp(featA?.atk ?? 1.0, 0.55, 1.85), defA = clamp(featA?.def ?? 1.0, 0.55, 1.85);
    const eloEdge = clamp((eloH - eloA) / 400, -0.45, 0.45);
    const possShareH = clamp(0.515 + 0.08 * (atkH - atkA) + 0.06 * eloEdge, 0.34, 0.68);
    const totalForScale = Number.isFinite(Number(mktTotal)) ? Number(mktTotal) : (Number(baseAvg) * 2 || 2.65);
    const totScale = clamp(totalForScale / 2.65, 0.72, 1.45);
    let wHome = 0, wDraw = 0, wAway = 0, wTot = 0, sumXgH = 0, sumXgA = 0, overW = 0, pushW = 0;
    for (let t = 0; t < nTrials; t++) {
      let gH = 0, gA = 0, xgH = 0, xgA = 0;
      for (let min = 1; min <= 90; min += 3) {
        // Second-half fatigue curve increases attacking hazard after minute 65
        const fatigue = min >= 65 ? (1 + 0.008 * (min - 65)) : 1.0;
        const pAction = clamp(0.80 * totScale * fatigue, 0.35, 0.96);
        if (rng() < pAction) {
          const scoreDiff = gH - gA;
          const urgencyH = min >= 60 ? clamp(-0.035 * scoreDiff, -0.07, 0.07) : 0;
          const isHomeAtt = rng() < clamp(possShareH + urgencyH, 0.25, 0.75);
          if (isHomeAtt) {
            const pShot = clamp(0.62 * atkH * defA, 0.28, 0.88);
            if (rng() < pShot) {
              const xG = clamp(0.178 * (atkH / Math.max(0.6, defH * 0.4 + 0.6)) * (1 + 0.18 * eloEdge), 0.06, 0.38);
              xgH += xG;
              if (rng() < xG) gH++;
            }
          } else {
            const pShot = clamp(0.58 * atkA * defH, 0.25, 0.85);
            if (rng() < pShot) {
              const xG = clamp(0.168 * (atkA / Math.max(0.6, defA * 0.4 + 0.6)) * (1 - 0.18 * eloEdge), 0.06, 0.35);
              xgA += xG;
              if (rng() < xG) gA++;
            }
          }
        }
      }
      const dcLamH = lamH !== null && lamH !== undefined && lamH !== "" && Number.isFinite(Number(lamH)) ? Number(lamH) : xgH;
      const dcLamA = lamA !== null && lamA !== undefined && lamA !== "" && Number.isFinite(Number(lamA)) ? Number(lamA) : xgA;
      const weight = dcLowScoreWeight(gH, gA, dcLamH, dcLamA, dcRho);
      wTot += weight;
      sumXgH += xgH; sumXgA += xgA;
      if (gH > gA) wHome += weight; else if (gH === gA) wDraw += weight; else wAway += weight;
      if (Number.isFinite(mktTotal)) {
        const tot = gH + gA;
        if (tot > mktTotal) overW += weight; else if (Math.abs(tot - mktTotal) < 1e-6) pushW += weight;
      }
    }
    const safeTot = Math.max(1e-9, wTot);
    return {
      engine: "footballsim",
      pHome: clampProb(wHome / safeTot),
      pDraw: clampProb(wDraw / safeTot),
      pAway: clampProb(wAway / safeTot),
      winShareHome: clampProb((wHome + 0.5 * wDraw) / safeTot),
      xGHome: Number((sumXgH / nTrials).toFixed(2)),
      xGAway: Number((sumXgA / nTrials).toFixed(2)),
      overProb: clampProb(overW / Math.max(1e-9, safeTot - pushW)),
      pushProb: clampProb(pushW / safeTot)
    };
  }

  function simulateFbSimCore({ featH, featA, eloH, eloA, leagueCode = "", projTotal = 45.5, expectedMargin = 0, trials = 1000, seedKey = "" }) {
    // fbsimcore (Play-by-play / drive state-machine American Football engine)
    const nTrials = Math.max(120, Math.min(2500, Number(trials) || 1000));
    const rng = mulberry32(seededHash(seedKey || `fbsimcore|${eloH}|${eloA}|${projTotal}`));
    const lg = String(leagueCode || "").toUpperCase();
    const isCollege = /NCAAF|CFB|COLLEGE/.test(lg);
    const nDrives = isCollege ? 12 : 11;
    const offH = clamp((featH?.atk ?? 1.0) * 75 + (eloH - 1500) * 0.04, 45, 99);
    const defH = clamp((2.0 - (featH?.def ?? 1.0)) * 75 + (eloH - 1500) * 0.04, 45, 99);
    const offA = clamp((featA?.atk ?? 1.0) * 75 + (eloA - 1500) * 0.04, 45, 99);
    const defA = clamp((2.0 - (featA?.def ?? 1.0)) * 75 + (eloA - 1500) * 0.04, 45, 99);
    const targetH = Math.max(7, (projTotal + expectedMargin) * 0.5);
    const targetA = Math.max(7, (projTotal - expectedMargin) * 0.5);
    const edgeH = clamp((offH - defA) / 100, -0.35, 0.35);
    const edgeA = clamp((offA - defH) / 100, -0.35, 0.35);
    let hWins = 0, sumH = 0, sumA = 0, overHits = 0, ouPushes = 0;

    const simDrive = (targetPts, edge) => {
      const basePpd = clamp(targetPts / nDrives, 0.75, 3.8);
      const pTurnover = clamp(0.11 - 0.04 * edge, 0.04, 0.22);
      if (rng() < pTurnover) return rng() < 0.07 ? -7 : 0; // Pick-6/scoop-6 or turnover
      const pScore = clamp((basePpd / 5.3) * (1 + 0.15 * edge), 0.12, 0.66);
      if (rng() >= pScore) return 0;
      const pTd = clamp(0.61 + 0.08 * edge, 0.42, 0.76);
      if (rng() < pTd) return rng() < 0.94 ? 7 : (rng() < 0.5 ? 6 : 8);
      return rng() < 0.86 ? 3 : 0;
    };

    for (let t = 0; t < nTrials; t++) {
      let h = 0, a = 0;
      const paceH = clamp(1 + sampleStandardNormal(rng) * 0.18, 0.55, 1.55);
      const paceA = clamp(1 + sampleStandardNormal(rng) * 0.18, 0.55, 1.55);
      for (let d = 0; d < nDrives; d++) {
        const resH = simDrive(targetH * paceH, edgeH);
        if (resH < 0) a += 7; else h += resH;
        const resA = simDrive(targetA * paceA, edgeA);
        if (resA < 0) h += 7; else a += resA;
      }
      if (h === a) {
        const u = rng();
        if (u < 0.48) h += 3; else if (u < 0.96) a += 3; else { if (rng() < 0.5) h += 6; else a += 6; }
      }
      sumH += h; sumA += a;
      if (h > a) hWins++;
      const tot = h + a;
      if (tot > projTotal) overHits++; else if (Math.abs(tot - projTotal) < 1e-6) ouPushes++;
    }
    return {
      engine: "fbsimcore",
      pHome: clampProb(hWins / nTrials),
      avgHome: Number((sumH / nTrials).toFixed(1)),
      avgAway: Number((sumA / nTrials).toFixed(1)),
      overProb: clampProb(overHits / Math.max(1, nTrials - ouPushes)),
      pushProb: clampProb(ouPushes / nTrials)
    };
  }

  function simulateBasketSim({ featH, featA, leagueCode = "", projTotal = 224, expectedMargin = 0, restH = 48, restA = 48, trials = 1000, seedKey = "" }) {
    // basket-simulation (Possession & Shot-Profile 2PT/3PT/FT + ORB + TOV simulator)
    const nTrials = Math.max(120, Math.min(2500, Number(trials) || 1000));
    const rng = mulberry32(seededHash(seedKey || `basketsim|${projTotal}|${expectedMargin}`));
    const lg = String(leagueCode || "").toUpperCase();
    const basePoss = /WNBA|EURO|ACB|BBL|NBL/.test(lg) ? 78 : (/NCAAB|NCAAM|NCAAW|MBB|WBB|COLLEGE/.test(lg) ? 68 : 99);
    const meanH = Math.max(45, (projTotal + expectedMargin) * 0.5);
    const meanA = Math.max(45, (projTotal - expectedMargin) * 0.5);
    const b2bAdjH = restH <= 30 ? -0.02 : 0, b2bAdjA = restA <= 30 ? -0.02 : 0;
    const pppH = clamp((meanH / basePoss) + b2bAdjH, 0.72, 1.38);
    const pppA = clamp((meanA / basePoss) + b2bAdjA, 0.72, 1.38);
    const pTovH = clamp(0.132 - 0.015 * ((featH?.atk ?? 1) - 1), 0.09, 0.18);
    const pTovA = clamp(0.132 - 0.015 * ((featA?.atk ?? 1) - 1), 0.09, 0.18);
    let hWins = 0, sumH = 0, sumA = 0, overHits = 0, ouPushes = 0;

    const simHalfPoss = (nP, ppp, pTov) => {
      let pts = 0;
      const p3Rate = 0.39, pFtTrip = 0.12;
      const effAdj = ppp / 1.12;
      for (let i = 0; i < nP; i++) {
        if (rng() < pTov) continue;
        if (rng() < pFtTrip) {
          const ftP = clamp(0.78 * Math.sqrt(effAdj), 0.62, 0.90);
          pts += (rng() < ftP ? 1 : 0) + (rng() < ftP ? 1 : 0);
        } else if (rng() < p3Rate) {
          const p3 = clamp(0.365 * effAdj, 0.24, 0.48);
          if (rng() < p3) pts += 3; else if (rng() < 0.24) pts += (rng() < 0.54 ? 2 : 0);
        } else {
          const p2 = clamp(0.54 * effAdj, 0.38, 0.68);
          if (rng() < p2) pts += 2; else if (rng() < 0.26) pts += (rng() < 0.55 ? 2 : 0);
        }
      }
      return pts;
    };

    for (let t = 0; t < nTrials; t++) {
      const nP = Math.max(55, Math.round(basePoss + sampleStandardNormal(rng) * 3.1));
      let h = simHalfPoss(nP, pppH, pTovH);
      let a = simHalfPoss(nP, pppA, pTovA);
      if (h === a) {
        const otP = 10;
        h += simHalfPoss(otP, pppH, pTovH);
        a += simHalfPoss(otP, pppA, pTovA);
        if (h === a) { if (rng() < clampProb(0.5 + (pppH - pppA) * 0.7)) h += 2; else a += 2; }
      }
      sumH += h; sumA += a;
      if (h > a) hWins++;
      const tot = h + a;
      if (tot > projTotal) overHits++; else if (Math.abs(tot - projTotal) < 1e-6) ouPushes++;
    }
    return {
      engine: "basket-simulation",
      pHome: clampProb(hWins / nTrials),
      avgHome: Number((sumH / nTrials).toFixed(1)),
      avgAway: Number((sumA / nTrials).toFixed(1)),
      overProb: clampProb(overHits / Math.max(1, nTrials - ouPushes)),
      pushProb: clampProb(ouPushes / nTrials)
    };
  }

  function simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo = 35, rho = null, lamH = null, lamA = null, trials = 1000, seedKey = "" }, deps = {}) {
    const { SPORT_MODELS } = deps;
    // ZenGM multi-sport composite rating & event simulator (basketball, football, baseball, hockey, soccer)
    if (!/^(basketball|football|baseball|hockey|soccer)$/.test(sportCat)) return null;
    const nTrials = Math.max(120, Math.min(2500, Number(trials) || 1000));
    const rng = mulberry32(seededHash(seedKey || `zengm|${sportCat}|${eloH}|${eloA}`));
    const g2rH = Number.isFinite(g2H?.r) ? g2H.r : eloH;
    const g2rA = Number.isFinite(g2A?.r) ? g2A.r : eloA;
    const ovrH = clamp(55 + (0.6 * (eloH - 1500) + 0.4 * (g2rH - 1500)) * 0.08 + ((featH?.pyth ?? 0.5) - 0.5) * 30 + (hfaElo * 0.06), 25, 95);
    const ovrA = clamp(55 + (0.6 * (eloA - 1500) + 0.4 * (g2rA - 1500)) * 0.08 + ((featA?.pyth ?? 0.5) - 0.5) * 30, 25, 95);
    const diff = (ovrH - ovrA) / 18;
    if (sportCat === "soccer") {
      const refTotal = Number(SPORT_MODELS?.soccer?.refTotal) || 2.65;
      const defaultRho = clamp(Number(SPORT_MODELS?.soccer?.rhoDefault ?? -0.11), -0.22, 0.22);
      const useRho = rho !== null && rho !== undefined && rho !== "" && Number.isFinite(Number(rho)) ? clamp(Number(rho), -0.22, 0.22) : defaultRho;
      const netH = (featH?.atk ?? 1) - (featH?.def ?? 1);
      const netA = (featA?.atk ?? 1) - (featA?.def ?? 1);
      const eloEdge = clamp((eloH - eloA) / 400, -0.5, 0.5);
      const pythEdge = clamp((featH?.pyth ?? 0.5) - (featA?.pyth ?? 0.5), -0.5, 0.5);
      const shareH = clamp(0.5 + 0.45 * (hfaElo / 400) + 0.20 * eloEdge + 0.16 * (netH - netA) + 0.18 * pythEdge, 0.28, 0.72);
      const modelLamH = clamp(refTotal * shareH, 0.25, 4.0);
      const modelLamA = clamp(refTotal * (1 - shareH), 0.25, 4.0);
      const useLamH = lamH !== null && lamH !== undefined && lamH !== "" && Number.isFinite(Number(lamH)) ? clamp(Number(lamH), 0.25, 4.0) : modelLamH;
      const useLamA = lamA !== null && lamA !== undefined && lamA !== "" && Number.isFinite(Number(lamA)) ? clamp(Number(lamA), 0.25, 4.0) : modelLamA;
      let wHome = 0, wDraw = 0, wAway = 0, wTot = 0, sumH = 0, sumA = 0;
      for (let t = 0; t < nTrials; t++) {
        const h = samplePoisson(rng, useLamH), a = samplePoisson(rng, useLamA);
        const weight = dcLowScoreWeight(h, a, useLamH, useLamA, useRho);
        wTot += weight; sumH += h; sumA += a;
        if (h > a) wHome += weight; else if (h === a) wDraw += weight; else wAway += weight;
      }
      const safeTot = Math.max(1e-9, wTot);
      return {
        engine: "ZenGM",
        sport: "soccer",
        ovrHome: Number(ovrH.toFixed(1)),
        ovrAway: Number(ovrA.toFixed(1)),
        pHome: clampProb(wHome / safeTot),
        pDraw: clampProb(wDraw / safeTot),
        pAway: clampProb(wAway / safeTot),
        winShareHome: clampProb((wHome + 0.5 * wDraw) / safeTot),
        avgHome: Number((sumH / nTrials).toFixed(2)),
        avgAway: Number((sumA / nTrials).toFixed(2))
      };
    }
    // Match real final-margin dispersion. Keep the strength term at its old
    // scale so the simulator widens noise without doubling the strength edge.
    const sdMap = { basketball: 11.5, football: 13.5, baseball: 4.2, hockey: 2.4 };
    const strengthMap = { basketball: 11.2 * 0.42, football: 12.8 * 0.42, baseball: 2.95 * 0.42, hockey: 1.85 * 0.42 };
    const sd = sdMap[sportCat] || 6.0;
    const strength = strengthMap[sportCat] || (sd * 0.42);
    let hWins = 0;
    for (let t = 0; t < nTrials; t++) {
      const marginNoise = sampleStandardNormal(rng) * sd;
      if (diff * strength + marginNoise > 0) hWins++;
    }
    return {
      engine: "ZenGM",
      sport: sportCat,
      ovrHome: Number(ovrH.toFixed(1)),
      ovrAway: Number(ovrA.toFixed(1)),
      pHome: clampProb(hWins / nTrials)
    };
  }

  function runGameMonteCarloSimulator({
    awayName, homeName, sportCat, leagueCode = "",
    projTotal, expectedMargin, baseSigma,
    lamH = null, lamA = null, spreadNum = NaN, mktTotal = NaN,
    trials = 1500, seedKey = ""
  }, deps = {}) {
    const nTrials = Math.max(150, Math.min(4000, Number(trials) || 1500));
    const rng = mulberry32(seededHash(seedKey || `${sportCat}|${awayName}@${homeName}|${projTotal}|${expectedMargin}`));
    const lg = String(leagueCode || "").toUpperCase();
    let homeWins = 0, ties = 0, otGames = 0, spreadCoversHome = 0, spreadPushes = 0, overHits = 0, ouPushes = 0;
    let sumH = 0, sumA = 0, ttHomeOver = 0, ttHomePush = 0, ttAwayOver = 0, ttAwayPush = 0, fhHomeWins = 0, fhTies = 0;
    const hasSp = Number.isFinite(spreadNum);
    const hasTot = Number.isFinite(mktTotal) && mktTotal > 0;
    const expMarginNum = Number(expectedMargin), projTotalNum = Number(projTotal);
    const marginGuess = Number.isFinite(expMarginNum) ? expMarginNum : 0;
    const hasTeamTotBasis = hasTot || (Number.isFinite(projTotalNum) && projTotalNum > 0);
    const totalGuess = hasTot ? mktTotal : (hasTeamTotBasis ? projTotalNum : 0);
    const homeEdge = hasSp ? -spreadNum : marginGuess;
    const impliedTeamTotH = 0.5 * (totalGuess + homeEdge);
    const impliedTeamTotA = 0.5 * (totalGuess - homeEdge);
    const recordDerivatives = (totH, totA) => {
      if (!hasTeamTotBasis) return;
      if (totH > impliedTeamTotH + 1e-6) ttHomeOver++; else if (Math.abs(totH - impliedTeamTotH) < 1e-6) ttHomePush++;
      if (totA > impliedTeamTotA + 1e-6) ttAwayOver++; else if (Math.abs(totA - impliedTeamTotA) < 1e-6) ttAwayPush++;
    };

    if (sportCat === "basketball") {
      // Possession-level Monte Carlo simulator (NBA ~99 poss, WNBA ~78, NCAAB ~68)
      const basePoss = /WNBA|EURO|ACB|BBL|NBL/.test(lg) ? 78 : (/NCAAB|NCAAM|NCAAW|MBB|WBB|COLLEGE/.test(lg) ? 68 : 99);
      const meanH = Math.max(40, (projTotal + expectedMargin) * 0.5);
      const meanA = Math.max(40, (projTotal - expectedMargin) * 0.5);
      const pppH = meanH / basePoss, pppA = meanA / basePoss;
      const possSd = 3.2;
      const effSd = Math.max(0.04, (baseSigma / Math.SQRT2) / basePoss);

      for (let i = 0; i < nTrials; i++) {
        const poss = Math.max(52, Math.round(basePoss + sampleStandardNormal(rng) * possSd));
        const rateH = clamp(pppH + sampleStandardNormal(rng) * effSd, 0.55, 1.55);
        const rateA = clamp(pppA + sampleStandardNormal(rng) * effSd, 0.55, 1.55);
        let h = Math.round(poss * rateH + sampleStandardNormal(rng) * 2.1);
        let a = Math.round(poss * rateA + sampleStandardNormal(rng) * 2.1);
        if (h === a) {
          otGames++;
          const otPoss = 10;
          const otH = Math.round(otPoss * rateH + sampleStandardNormal(rng) * 1.4);
          const otA = Math.round(otPoss * rateA + sampleStandardNormal(rng) * 1.4);
          h += Math.max(0, otH);
          a += Math.max(0, otA);
          if (h === a) { if (rng() < clampProb(0.5 + (pppH - pppA) * 0.8)) h += 2; else a += 2; }
        }
        sumH += h; sumA += a;
        recordDerivatives(h, a);
        if (h * 0.5 + sampleStandardNormal(rng) * 3.5 > a * 0.5) fhHomeWins++;
        if (h > a) homeWins++;
        if (hasSp) {
          const diff = (h - a) + spreadNum;
          if (diff > 1e-6) spreadCoversHome++; else if (Math.abs(diff) < 1e-6) spreadPushes++;
        }
        if (hasTot) {
          const tot = h + a;
          if (tot > mktTotal + 1e-6) overHits++; else if (Math.abs(tot - mktTotal) < 1e-6) ouPushes++;
        }
      }
    } else if (sportCat === "football") {
      // Drive-level Monte Carlo simulator (captures NFL/NCAAF key numbers 3, 7, 10, 14)
      const nDrives = /NCAAF|CFB|COLLEGE/.test(lg) ? 12 : 11;
      const meanH = Math.max(6, (projTotal + expectedMargin) * 0.5);
      const meanA = Math.max(6, (projTotal - expectedMargin) * 0.5);
      const ptsPerDriveH = clamp(meanH / nDrives, 0.7, 3.8);
      const ptsPerDriveA = clamp(meanA / nDrives, 0.7, 3.8);
      const pSafety = 0.005;
      const driveOutcome = (ppd) => {
        const pScore = clamp(ppd / 5.4, 0.12, 0.65);
        const pTd = clamp(pScore * 0.62, 0.06, 0.48);
        const pFg = clamp(pScore - pTd, 0.04, 0.25);
        const u = rng();
        if (u < pTd) return rng() < 0.94 ? 7 : (rng() < 0.5 ? 6 : 8);
        if (u < pTd + pFg) return 3;
        if (u < pTd + pFg + pSafety) return 2;
        return 0;
      };
      for (let i = 0; i < nTrials; i++) {
        const multH = clamp(1 + sampleStandardNormal(rng) * 0.22, 0.45, 1.65);
        const multA = clamp(1 + sampleStandardNormal(rng) * 0.22, 0.45, 1.65);
        let h = 0, a = 0;
        for (let d = 0; d < nDrives; d++) {
          h += driveOutcome(ptsPerDriveH * multH);
          a += driveOutcome(ptsPerDriveA * multA);
        }
        if (h === a) {
          otGames++;
          const otU = rng();
          if (otU < 0.48) h += 3; else if (otU < 0.96) a += 3;
          else { if (rng() < 0.5) h += 6; else a += 6; }
        }
        sumH += h; sumA += a;
        recordDerivatives(h, a);
        if (h * 0.5 + sampleStandardNormal(rng) * 4.2 > a * 0.5) fhHomeWins++;
        if (h > a) homeWins++; else if (h === a) ties++;
        if (hasSp) {
          const diff = (h - a) + spreadNum;
          if (diff > 1e-6) spreadCoversHome++; else if (Math.abs(diff) < 1e-6) spreadPushes++;
        }
        if (hasTot) {
          const tot = h + a;
          if (tot > mktTotal + 1e-6) overHits++; else if (Math.abs(tot - mktTotal) < 1e-6) ouPushes++;
        }
      }
    } else if (sportCat === "soccer" || sportCat === "hockey" || sportCat === "baseball") {
      const lH = Math.max(0.2, Number(lamH) || (projTotal + expectedMargin) * 0.5);
      const lA = Math.max(0.2, Number(lamA) || (projTotal - expectedMargin) * 0.5);
      for (let i = 0; i < nTrials; i++) {
        let h = sportCat === "baseball" ? sampleNegBin(rng, lH, lH * (1 + 0.14 * lH)) : samplePoisson(rng, lH);
        let a = sportCat === "baseball" ? sampleNegBin(rng, lA, lA * (1 + 0.14 * lA)) : samplePoisson(rng, lA);
        const fhLamH = sportCat === "baseball" ? lH * (5 / 9) : lH * 0.48;
        const fhLamA = sportCat === "baseball" ? lA * (5 / 9) : lA * 0.48;
        const fhH = sportCat === "baseball" ? sampleNegBin(rng, fhLamH, fhLamH * (1 + 0.14 * fhLamH)) : samplePoisson(rng, fhLamH);
        const fhA = sportCat === "baseball" ? sampleNegBin(rng, fhLamA, fhLamA * (1 + 0.14 * fhLamA)) : samplePoisson(rng, fhLamA);
        if (fhH > fhA) fhHomeWins++; else if (fhH === fhA) fhTies++;
        let shootoutOnly = false;
        if (h === a && sportCat === "hockey") {
          // NHL OT/SO resolves the winner; a shootout goal does not count in totals.
          otGames++;
          const otEdge = clamp(Number(deps.SPORT_MODELS?.hockey?.otHomeEdge) || 0.515, 0.5, 0.6);
          const pOtH = clampProb(otEdge + 0.18 * (lH - lA) / Math.max(1e-6, lH + lA));
          const winnerHome = rng() < pOtH;
          const otGoalProb = clamp(Number(deps.SPORT_MODELS?.hockey?.otDecisionProb) || 0.60, 0, 1);
          const otGoal = rng() < otGoalProb;
          if (winnerHome) h += 1; else a += 1;
          shootoutOnly = !otGoal;
        } else if (h === a && sportCat === "baseball") {
          // MLB extra innings: ghost runner raises run rate; six frames then tiebreak.
          otGames++;
          const innH = (lH / 9) * 1.35, innA = (lA / 9) * 1.35;
          for (let ext = 0; ext < 6 && h === a; ext++) {
            h += samplePoisson(rng, innH);
            a += samplePoisson(rng, innA);
          }
          if (h === a) {
            const pExtH = clampProb(lH / Math.max(1e-6, lH + lA));
            if (rng() < pExtH) h += 1; else a += 1;
          }
        }
        sumH += h; sumA += a;
        const totH = h - (shootoutOnly && h > a ? 1 : 0);
        const totA = a - (shootoutOnly && a > h ? 1 : 0);
        recordDerivatives(totH, totA);
        if (h > a) homeWins++; else if (h === a) ties++;
        if (hasSp) {
          const diff = (h - a) + spreadNum;
          if (diff > 1e-6) spreadCoversHome++; else if (Math.abs(diff) < 1e-6) spreadPushes++;
        }
        if (hasTot) {
          const tot = h + a - (shootoutOnly ? 1 : 0);
          if (tot > mktTotal + 1e-6) overHits++; else if (Math.abs(tot - mktTotal) < 1e-6) ouPushes++;
        }
      }
    } else {
      return null;
    }

    const spDenom = Math.max(1, nTrials - spreadPushes);
    const ouDenom = Math.max(1, nTrials - ouPushes);
    return {
      trials: nTrials,
      mcAway: Number((sumA / nTrials).toFixed(1)),
      mcHome: Number((sumH / nTrials).toFixed(1)),
      mcWinProbHome: clampProb((homeWins + 0.5 * ties) / nTrials),
      mcDrawProb: clampProb(ties / nTrials),
      mcSpreadCoverHome: hasSp ? clampProb(spreadCoversHome / spDenom) : null,
      mcOverProb: hasTot ? clampProb(overHits / ouDenom) : null,
      mcOtPct: Number(((otGames / nTrials) * 100).toFixed(1)),
      derivatives: {
        teamTotalHomeLine: Number(impliedTeamTotH.toFixed(1)),
        teamTotalAwayLine: Number(impliedTeamTotA.toFixed(1)),
        teamTotalHomeOverProb: hasTeamTotBasis ? clampProb(ttHomeOver / Math.max(1, nTrials - ttHomePush)) : null,
        teamTotalAwayOverProb: hasTeamTotBasis ? clampProb(ttAwayOver / Math.max(1, nTrials - ttAwayPush)) : null,
        firstHalfHomeWinProb: clampProb((fhHomeWins + 0.5 * fhTies) / nTrials),
        dnbHomeProb: clampProb(homeWins / Math.max(1, nTrials - ties))
      }
    };
  }


  return {
    tennisPointToGameProb,
    tennisTiebreakProb,
    tennisSuperTiebreakProb,
    tennisTwoServerSetProb,
    tennisGameToSetProb,
    tennisMatchProbFromPoint,
    tennisPointProbFromMatch,
    log5WinProb,
    dcLowScoreWeight,
    simulateFootballSim,
    simulateFbSimCore,
    simulateBasketSim,
    simulateZenGM,
    runGameMonteCarloSimulator
  };
});
