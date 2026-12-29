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
    module.exports = factory(require("./engine-math.js"), require("./sim-tennis.js"), require("./engine-soccer.js"));
  } else {
    root.SimModels = factory(root.EngineMath, root.SimTennis, root.EngineSoccer);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(_MATH, _TENNIS, _SOCCER) {
  "use strict";
  if (!_MATH) throw new Error("sim-models.js requires engine-math.js to load first");
  if (!_TENNIS) throw new Error("sim-models.js requires sim-tennis.js to load first");
  if (!_SOCCER) throw new Error("sim-models.js requires engine-soccer.js to load first");
  const { clamp, clampProb, seededHash, mulberry32, samplePoisson, sampleNegBin } = _MATH;
  const sampleStandardNormal = _MATH.sampleStandardNormal;
  /* Draw independent normal streams for two consecutive trials. The second
     trial gets the negated shocks of the first trial for the same stream.
     Home and away shocks stay separate streams in the same trial. */
  function drawAntitheticStreams(rng, count) {
    const first = new Array(count);
    for (let i = 0; i < count; i++) first[i] = sampleStandardNormal(rng);
    return [first, first.map(z => -z)];
  }

  /* Randomized Cranley-Patterson shifted Halton QMC sampler. */
  const HALTON_PRIMES = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89, 97];
  function radicalInverse(index, base) {
    const b = Math.floor(Number(base));
    let i = Math.floor(Number(index));
    if (!(b >= 2) || !(i > 0)) return 0;
    let result = 0, f = 1 / b;
    while (i > 0) {
      result += f * (i % b);
      i = Math.floor(i / b);
      f /= b;
    }
    return result;
  }
  function acklamNormalQuantile(p) {
    const raw = Number(p);
    if (!Number.isFinite(raw)) return NaN;
    const u = Math.max(1e-12, Math.min(1 - 1e-12, raw));
    const a = [
      -3.969683028665376e+01, 2.209460984245205e+02,
      -2.759285104469687e+02, 1.383577518672690e+02,
      -3.066479806614716e+01, 2.506628277459239e+00
    ];
    const b = [
      -5.447609879822406e+01, 1.615858368580409e+02,
      -1.556989798598866e+02, 6.680131188771972e+01,
      -1.328068155288572e+01
    ];
    const c = [
      -7.784894002430293e-03, -3.223964580411365e-01,
      -2.400758277161838e+00, -2.549732539343734e+00,
      4.374664141464968e+00, 2.938163982698783e+00
    ];
    const d = [
      7.784695709041462e-03, 3.224671290700398e-01,
      2.445134137142996e+00, 3.754408661907416e+00
    ];
    const pLow = 0.02425;
    const pHigh = 1 - pLow;
    let q, r;
    if (u < pLow) {
      q = Math.sqrt(-2 * Math.log(u));
      return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    if (u <= pHigh) {
      q = u - 0.5;
      r = q * q;
      return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
        (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    }
    q = Math.sqrt(-2 * Math.log(1 - u));
    return -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  function createHaltonQmcSampler(seed = 1337, dimensions = 4) {
    const dims = Math.max(1, Math.min(HALTON_PRIMES.length, Math.round(Number(dimensions) || 4)));
    let s = (Number(seed) >>> 0) || 1337;
    const nextShift = () => {
      s = (Math.imul(1664525, s) + 1013904223) >>> 0;
      return (s & 0x0fffffff) / 0x10000000;
    };
    const shifts = Array.from({ length: dims }, nextShift);
    return {
      dimensions: dims,
      sampleUniformVector(trialIndex) {
        const idx = Math.max(1, (Number(trialIndex) | 0) + 1);
        const vec = new Array(dims);
        for (let d = 0; d < dims; d++) {
          const u = (radicalInverse(idx, HALTON_PRIMES[d]) + shifts[d]) % 1;
          vec[d] = Math.max(1e-9, Math.min(1 - 1e-9, u));
        }
        return vec;
      },
      sampleAntitheticNormalPair(trialIndex, dim = 0) {
        const d = ((Math.max(0, Math.floor(Number(dim) || 0)) % dims) + dims) % dims;
        const idx = Math.max(1, (Number(trialIndex) | 0) + 1);
        const u = Math.max(1e-9, Math.min(1 - 1e-9, (radicalInverse(idx, HALTON_PRIMES[d]) + shifts[d]) % 1));
        const z = acklamNormalQuantile(u);
        return [z, -z];
      }
    };
  }
  /* Build trial-level draws. Live engine-simulation wrappers pass useQmc=true;
     direct low-level calls keep the legacy mulberry32 antithetic default for
     backward compatibility and A/B verification. Uniform event draws stay PRNG
     so consecutive uniforms stay independent. */
  function createSimDrawContext(seed, dims, useQmc) {
    const rootSeed = seededHash(String(seed || "sim"));
    const rng = mulberry32(rootSeed);
    if (useQmc !== true) {
      return {
        useQmc: false,
        rng,
        normalPair: () => drawAntitheticStreams(rng, dims),
        samplingMethod: "PRNG_ANTITHETIC"
      };
    }
    const normalSampler = createHaltonQmcSampler(seededHash(`${seed}|qmc-normal`), dims);
    const normalPair = (pairIndex) => {
      const u = normalSampler.sampleUniformVector(pairIndex);
      const first = u.map(v => acklamNormalQuantile(v));
      return [first, first.map(z => -z)];
    };
    return {
      useQmc: true,
      rng,
      normalPair,
      samplingMethod: "HALTON_QMC"
    };
  }
  const { footballSimSoccerRates, zengmSoccerRates, dcLowScoreWeight, pointsShareFromWinProb } = _SOCCER;

  /* Tennis Markov math lives in sim-tennis.js and is re-exported here. */
  const tennisPointToGameProb = (...a) => _TENNIS.tennisPointToGameProb(...a);
  const tennisTiebreakProb = (...a) => _TENNIS.tennisTiebreakProb(...a);
  const tennisSuperTiebreakProb = (...a) => _TENNIS.tennisSuperTiebreakProb(...a);
  const tennisTwoServerSetProb = (...a) => _TENNIS.tennisTwoServerSetProb(...a);
  const tennisGameToSetProb = (...a) => _TENNIS.tennisGameToSetProb(...a);
  const tennisMatchProbFromPoint = (...a) => _TENNIS.tennisMatchProbFromPoint(...a);
  const tennisPointProbFromMatch = (...a) => _TENNIS.tennisPointProbFromMatch(...a);
  const tennisTwoServerMatchProb = (...a) => _TENNIS.tennisTwoServerMatchProb(...a);
  const tennisTwoServerMatchDetail = (...a) => _TENNIS.tennisTwoServerMatchDetail(...a);
  const tennisPointProbFromTwoServerMatch = (...a) => _TENNIS.tennisPointProbFromTwoServerMatch(...a);
  const tennisMatchSetScoreProb = (...a) => _TENNIS.tennisMatchSetScoreProb(...a);
  const detectMajorTennisName = (...a) => _TENNIS.detectMajorTennisName(...a);
  const inferTennisFormat = (...a) => _TENNIS.inferTennisFormat(...a);
  function log5WinProb(pA, pB) {
    const a = clampProb(pA), b = clampProb(pB);
    return clampProb((a * (1 - b)) / Math.max(1e-9, a * (1 - b) + b * (1 - a)));
  }


  /* ─── Sport-Specific Simulation Engines: footballsim, fbsimcore, basket-simulation, ZenGM ─── */

  function simulateFootballSim({ featH, featA, eloH, eloA, baseAvg = 1.35, mktTotal = 2.65, rho = null, lamH = null, lamA = null, trials = 1000, seedKey = "" }, deps = {}) {
    const { fitDixonColesForSport } = deps;
    // footballsim (Intent-Action-Physics discrete 90-min zone & fatigue simulator)
    const nTrials = Math.max(120, Math.min(2500, Number(trials) || 1000));
    const hasMktTotal = mktTotal !== null && mktTotal !== undefined && mktTotal !== "" && Number.isFinite(Number(mktTotal)) && Number(mktTotal) > 0;
    const safeMktTotal = hasMktTotal ? Number(mktTotal) : 2.65;
    const simSeed = seedKey || `footballsim|${eloH}|${eloA}|${safeMktTotal}`;
    // Uniform event draws stay PRNG so consecutive uniform draws are independent.
    const rng = mulberry32(seededHash(simSeed));
    const hasRho = rho !== null && rho !== undefined && rho !== "" && Number.isFinite(Number(rho));
    const dcFit = hasRho ? { rho: Number(rho) }
      : (typeof fitDixonColesForSport === "function" ? fitDixonColesForSport("soccer") : null);
    const fitRho = Number(dcFit?.rho);
    const rates = footballSimSoccerRates({
      featH, featA, eloH, eloA, baseAvg, mktTotal: safeMktTotal, rho,
      rhoFallback: Number.isFinite(fitRho) ? fitRho : -0.09,
      lamH, lamA
    });
    const {
      possShareH, totScale, avgShotH, avgShotA,
      avgPAction, nSteps, avgXgH, avgXgA, dcUseLamH, dcUseLamA, dcRho
    } = rates;
    const totalLine = hasMktTotal ? Number(mktTotal) : null;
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
            if (rng() < avgShotH) {
              const xG = avgXgH;
              xgH += xG;
              if (rng() < xG) gH++;
            }
          } else {
            if (rng() < avgShotA) {
              const xG = avgXgA;
              xgA += xG;
              if (rng() < xG) gA++;
            }
          }
        }
      }
      const weight = dcLowScoreWeight(gH, gA, dcUseLamH, dcUseLamA, dcRho);
      wTot += weight;
      sumXgH += xgH; sumXgA += xgA;
      if (gH > gA) wHome += weight; else if (gH === gA) wDraw += weight; else wAway += weight;
      if (totalLine !== null) {
        const tot = gH + gA;
        if (tot > totalLine) overW += weight; else if (Math.abs(tot - totalLine) < 1e-6) pushW += weight;
      }
    }
    const safeTot = Math.max(1e-9, wTot);
    const pHome = clampProb(wHome / safeTot);
    const pDraw = clampProb(wDraw / safeTot);
    const pAway = clampProb(wAway / safeTot);
    return {
      engine: "footballsim",
      samplingMethod: "PRNG_SEQUENTIAL",
      pHome,
      pDraw,
      pAway,
      pointsShareHome: pointsShareFromWinProb(pHome, pDraw),
      pointsShareAway: pointsShareFromWinProb(pAway, pDraw),
      winProbHome: pHome,
      xGHome: Number((sumXgH / nTrials).toFixed(2)),
      xGAway: Number((sumXgA / nTrials).toFixed(2)),
      overProb: totalLine === null ? null : clampProb(overW / Math.max(1e-9, safeTot - pushW)),
      pushProb: totalLine === null ? null : clampProb(pushW / safeTot)
    };
  }

  function simulateFbSimCore({ featH, featA, eloH, eloA, leagueCode = "", projTotal = 45.5, expectedMargin = 0, trials = 1000, seedKey = "", useQmc = false }) {
    // fbsimcore (Play-by-play / drive state-machine American Football engine)
    const nTrials = Math.max(120, Math.min(2500, Number(trials) || 1000));
    const simSeed = seedKey || `fbsimcore|${eloH}|${eloA}|${projTotal}`;
    const drawCtx = createSimDrawContext(simSeed, 2, useQmc);
    const rng = drawCtx.rng;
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

    const runTrial = (zh, za) => {
      let h = 0, a = 0;
      const paceH = clamp(1 + zh * 0.18, 0.55, 1.55);
      const paceA = clamp(1 + za * 0.18, 0.55, 1.55);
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
    };
    for (let t = 0, pairIdx = 0; t < nTrials; t += 2, pairIdx++) {
      const [first, second] = drawCtx.normalPair(pairIdx);
      runTrial(first[0], first[1]);
      if (t + 1 < nTrials) runTrial(second[0], second[1]);
    }
    return {
      engine: "fbsimcore",
      samplingMethod: drawCtx.samplingMethod,
      pHome: clampProb(hWins / nTrials),
      avgHome: Number((sumH / nTrials).toFixed(1)),
      avgAway: Number((sumA / nTrials).toFixed(1)),
      overProb: clampProb(overHits / Math.max(1, nTrials - ouPushes)),
      pushProb: clampProb(ouPushes / nTrials)
    };
  }

  function simulateBasketSim({ featH, featA, leagueCode = "", projTotal = 224, expectedMargin = 0, restH = 48, restA = 48, trials = 1000, seedKey = "", useQmc = false }) {
    // basket-simulation (Possession & Shot-Profile 2PT/3PT/FT + ORB + TOV simulator)
    const nTrials = Math.max(120, Math.min(2500, Number(trials) || 1000));
    const simSeed = seedKey || `basketsim|${projTotal}|${expectedMargin}`;
    const drawCtx = createSimDrawContext(simSeed, 1, useQmc);
    // Local inlinable copy of the mulberry32 stream keeps the exact same draws
    // while avoiding a held closure call on every possession (~60M calls/sync).
    let _rngState = seededHash(String(simSeed || "sim")) >>> 0;
    const rng = () => {
      _rngState = (_rngState + 0x6D2B79F5) | 0;
      let t = Math.imul(_rngState ^ (_rngState >>> 15), 1 | _rngState);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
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

    const runTrial = (zPace) => {
      const nP = Math.max(55, Math.round(basePoss + zPace * 3.1));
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
    };
    for (let t = 0, pairIdx = 0; t < nTrials; t += 2, pairIdx++) {
      const [first, second] = drawCtx.normalPair(pairIdx);
      runTrial(first[0]);
      if (t + 1 < nTrials) runTrial(second[0]);
    }
    return {
      engine: "basket-simulation",
      samplingMethod: drawCtx.samplingMethod,
      pHome: clampProb(hWins / nTrials),
      avgHome: Number((sumH / nTrials).toFixed(1)),
      avgAway: Number((sumA / nTrials).toFixed(1)),
      overProb: clampProb(overHits / Math.max(1, nTrials - ouPushes)),
      pushProb: clampProb(ouPushes / nTrials)
    };
  }

  function simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo = 35, mktTotal = null, rho = null, lamH = null, lamA = null, trials = 1000, seedKey = "", useQmc = false }, deps = {}) {
    const { SPORT_MODELS } = deps;
    // ZenGM multi-sport composite rating & event simulator (basketball, football, baseball, hockey, soccer)
    if (!/^(basketball|football|baseball|hockey|soccer)$/.test(sportCat)) return null;
    const nTrials = Math.max(120, Math.min(2500, Number(trials) || 1000));
    const simSeed = seedKey || `zengm|${sportCat}|${eloH}|${eloA}`;
    const drawCtx = createSimDrawContext(simSeed, 1, useQmc);
    const rng = drawCtx.rng;
    const g2rH = Number.isFinite(g2H?.r) ? g2H.r : eloH;
    const g2rA = Number.isFinite(g2A?.r) ? g2A.r : eloA;
    const ovrH = clamp(55 + (0.6 * (eloH - 1500) + 0.4 * (g2rH - 1500)) * 0.08 + ((featH?.pyth ?? 0.5) - 0.5) * 30 + (hfaElo * 0.06), 25, 95);
    const ovrA = clamp(55 + (0.6 * (eloA - 1500) + 0.4 * (g2rA - 1500)) * 0.08 + ((featA?.pyth ?? 0.5) - 0.5) * 30, 25, 95);
    const diff = (ovrH - ovrA) / 18;
    if (sportCat === "soccer") {
      const rates = zengmSoccerRates({
        featH, featA, eloH, eloA, hfaElo, rho, lamH, lamA,
        mktTotal, refTotal: SPORT_MODELS?.soccer?.refTotal,
        rhoDefault: SPORT_MODELS?.soccer?.rhoDefault ?? -0.11
      });
      const useLamH = rates.lamH, useLamA = rates.lamA, useRho = rates.rho;
      const useTotal = rates.total;
      let wHome = 0, wDraw = 0, wAway = 0, wTot = 0, sumH = 0, sumA = 0;
      for (let t = 0; t < nTrials; t++) {
        const h = samplePoisson(rng, useLamH), a = samplePoisson(rng, useLamA);
        const weight = dcLowScoreWeight(h, a, useLamH, useLamA, useRho);
        wTot += weight; sumH += h; sumA += a;
        if (h > a) wHome += weight; else if (h === a) wDraw += weight; else wAway += weight;
      }
      const safeTot = Math.max(1e-9, wTot);
      const pHome = clampProb(wHome / safeTot);
      const pDraw = clampProb(wDraw / safeTot);
      const pAway = clampProb(wAway / safeTot);
      return {
        engine: "ZenGM",
        samplingMethod: "PRNG_SEQUENTIAL",
        sport: "soccer",
        ovrHome: Number(ovrH.toFixed(1)),
        ovrAway: Number(ovrA.toFixed(1)),
        pHome,
        pDraw,
        pAway,
        pointsShareHome: pointsShareFromWinProb(pHome, pDraw),
        pointsShareAway: pointsShareFromWinProb(pAway, pDraw),
        winProbHome: pHome,
        avgHome: Number((sumH / nTrials).toFixed(2)),
        avgAway: Number((sumA / nTrials).toFixed(2)),
        totalLambda: Number(useTotal.toFixed(3)),
        rho: useRho
      };
    }
    // Match real final-margin dispersion. Keep the strength term at its old
    // scale so the simulator widens noise without doubling the strength edge.
    const sdMap = { basketball: 11.5, football: 13.5, baseball: 4.2, hockey: 2.4 };
    const strengthMap = { basketball: 11.2 * 0.42, football: 12.8 * 0.42, baseball: 2.95 * 0.42, hockey: 1.85 * 0.42 };
    const sd = sdMap[sportCat] || 6.0;
    const strength = strengthMap[sportCat] || (sd * 0.42);
    let hWins = 0;
    for (let t = 0, pairIdx = 0; t < nTrials; t += 2, pairIdx++) {
      const [first, second] = drawCtx.normalPair(pairIdx);
      if (diff * strength + first[0] * sd > 0) hWins++;
      if (t + 1 < nTrials && diff * strength + second[0] * sd > 0) hWins++;
    }
    return {
      engine: "ZenGM",
      samplingMethod: drawCtx.samplingMethod,
      sport: sportCat,
      ovrHome: Number(ovrH.toFixed(1)),
      ovrAway: Number(ovrA.toFixed(1)),
      pHome: clampProb(hWins / nTrials)
    };
  }

  function runGameMonteCarloSimulator({
    awayName, homeName, sportCat, leagueCode = "",
    projTotal, expectedMargin, baseSigma,
    lamH = null, lamA = null, rho = null, spreadNum = NaN, mktTotal = NaN,
    trials = 1500, seedKey = "", useQmc = false
  }, deps = {}) {
    const nTrials = Math.max(150, Math.min(4000, Number(trials) || 1500));
    const simSeed = seedKey || `${sportCat}|${awayName}@${homeName}|${projTotal}|${expectedMargin}`;
    const qmcDims = sportCat === "basketball" ? 8 : (sportCat === "football" ? 3 : 1);
    const drawCtx = createSimDrawContext(simSeed, qmcDims, useQmc);
    const rng = drawCtx.rng;
    const lg = String(leagueCode || "").toUpperCase();
    let homeWins = 0, awayWins = 0, ties = 0, otGames = 0, spreadCoversHome = 0, spreadPushes = 0, overHits = 0, ouPushes = 0;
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
    // Count over/push against the same rounded line that is returned to callers.
    const reportedTeamTotH = Number(impliedTeamTotH.toFixed(1));
    const reportedTeamTotA = Number(impliedTeamTotA.toFixed(1));
    const recordDerivatives = (totH, totA) => {
      if (!hasTeamTotBasis) return;
      if (totH > reportedTeamTotH + 1e-6) ttHomeOver++; else if (Math.abs(totH - reportedTeamTotH) < 1e-6) ttHomePush++;
      if (totA > reportedTeamTotA + 1e-6) ttAwayOver++; else if (Math.abs(totA - reportedTeamTotA) < 1e-6) ttAwayPush++;
    };

    if (sportCat === "basketball") {
      // Possession-level Monte Carlo simulator (NBA ~99 poss, WNBA ~78, NCAAB ~68)
      const basePoss = /WNBA|EURO|ACB|BBL|NBL/.test(lg) ? 78 : (/NCAAB|NCAAM|NCAAW|MBB|WBB|COLLEGE/.test(lg) ? 68 : 99);
      const meanH = Math.max(40, (projTotal + expectedMargin) * 0.5);
      const meanA = Math.max(40, (projTotal - expectedMargin) * 0.5);
      const pppH = meanH / basePoss, pppA = meanA / basePoss;
      const possSd = 3.2;
      const effSd = Math.max(0.04, (baseSigma / Math.SQRT2) / basePoss);
      const fhSd = Math.max(1.5, (Number.isFinite(Number(baseSigma)) ? Number(baseSigma) : 10.8) * 0.5);

      const runTrial = ([zPoss, zRateH, zRateA, zH, zA, zOtH, zOtA, zFh]) => {
        const poss = Math.max(52, Math.round(basePoss + zPoss * possSd));
        const rateH = clamp(pppH + zRateH * effSd, 0.55, 1.55);
        const rateA = clamp(pppA + zRateA * effSd, 0.55, 1.55);
        let h = Math.round(poss * rateH + zH * 2.1);
        let a = Math.round(poss * rateA + zA * 2.1);
        const regH = h, regA = a;
        if (h === a) {
          otGames++;
          const otPoss = 10;
          const otH = Math.round(otPoss * rateH + zOtH * 1.4);
          const otA = Math.round(otPoss * rateA + zOtA * 1.4);
          h += Math.max(0, otH);
          a += Math.max(0, otA);
          if (h === a) { if (rng() < clampProb(0.5 + (pppH - pppA) * 0.8)) h += 2; else a += 2; }
        }
        sumH += h; sumA += a;
        recordDerivatives(h, a);
        // First-half margin given the regulation margin: mean M/2, SD sigma/2 (no OT bias).
        if (0.5 * (regH - regA) + zFh * fhSd > 0) fhHomeWins++;
        if (h > a) homeWins++; else if (h < a) awayWins++;
        if (hasSp) {
          const diff = (h - a) + spreadNum;
          if (diff > 1e-6) spreadCoversHome++; else if (Math.abs(diff) < 1e-6) spreadPushes++;
        }
        if (hasTot) {
          const tot = h + a;
          if (tot > mktTotal + 1e-6) overHits++; else if (Math.abs(tot - mktTotal) < 1e-6) ouPushes++;
        }
      };
      for (let i = 0, pairIdx = 0; i < nTrials; i += 2, pairIdx++) {
        const [first, second] = drawCtx.normalPair(pairIdx);
        runTrial(first);
        if (i + 1 < nTrials) runTrial(second);
      }
    } else if (sportCat === "football") {
      // Drive-level Monte Carlo simulator (captures NFL/NCAAF key numbers 3, 7, 10, 14)
      const nDrives = /NCAAF|CFB|COLLEGE/.test(lg) ? 12 : 11;
      const meanH = Math.max(6, (projTotal + expectedMargin) * 0.5);
      const meanA = Math.max(6, (projTotal - expectedMargin) * 0.5);
      const ptsPerDriveH = clamp(meanH / nDrives, 0.7, 3.8);
      const ptsPerDriveA = clamp(meanA / nDrives, 0.7, 3.8);
      const fhSd = Math.max(1.5, (Number.isFinite(Number(baseSigma)) ? Number(baseSigma) : 13.5) * 0.5);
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
      const runTrial = ([zMultH, zMultA, zFh]) => {
        const multH = clamp(1 + zMultH * 0.22, 0.45, 1.65);
        const multA = clamp(1 + zMultA * 0.22, 0.45, 1.65);
        let h = 0, a = 0;
        for (let d = 0; d < nDrives; d++) {
          h += driveOutcome(ptsPerDriveH * multH);
          a += driveOutcome(ptsPerDriveA * multA);
        }
        const regH = h, regA = a;
        if (h === a) {
          otGames++;
          const otU = rng();
          if (otU < 0.48) h += 3; else if (otU < 0.96) a += 3;
          else { if (rng() < 0.5) h += 6; else a += 6; }
        }
        sumH += h; sumA += a;
        recordDerivatives(h, a);
        if (0.5 * (regH - regA) + zFh * fhSd > 0) fhHomeWins++;
        if (h > a) homeWins++; else if (h < a) awayWins++; else ties++;
        if (hasSp) {
          const diff = (h - a) + spreadNum;
          if (diff > 1e-6) spreadCoversHome++; else if (Math.abs(diff) < 1e-6) spreadPushes++;
        }
        if (hasTot) {
          const tot = h + a;
          if (tot > mktTotal + 1e-6) overHits++; else if (Math.abs(tot - mktTotal) < 1e-6) ouPushes++;
        }
      };
      for (let i = 0, pairIdx = 0; i < nTrials; i += 2, pairIdx++) {
        const [first, second] = drawCtx.normalPair(pairIdx);
        runTrial(first);
        if (i + 1 < nTrials) runTrial(second);
      }
    } else if (sportCat === "soccer" || sportCat === "hockey" || sportCat === "baseball") {
      const lH = Math.max(0.2, Number(lamH) || (projTotal + expectedMargin) * 0.5);
      const lA = Math.max(0.2, Number(lamA) || (projTotal - expectedMargin) * 0.5);
      const rhoNum = Number.isFinite(Number(rho)) ? Number(rho) : 0;
      const dcActive = (sportCat === "soccer" || sportCat === "hockey") && rhoNum !== 0;
      const dcMaxW = dcActive ? Math.max(1, 1 - lH * lA * rhoNum, 1 - rhoNum, 1 + lA * rhoNum, 1 + lH * rhoNum) : 1;
      const fhFallbackSd = sportCat === "soccer" ? 1.3 : (sportCat === "hockey" ? 2.2 : 3.2);
      const fhSd = Math.max(1.0, (Number.isFinite(Number(baseSigma)) && Number(baseSigma) > 0 ? Number(baseSigma) : fhFallbackSd) * 0.5);
      const baseballAlphaRaw = Number(deps.SPORT_MODELS?.baseball?.overdispersionAlpha);
      const baseballAlpha = Number.isFinite(baseballAlphaRaw) && baseballAlphaRaw >= 0 ? baseballAlphaRaw : 0.14;
      const runTrial = (zFh) => {
        let h = 0, a = 0;
        for (let tries = 0; tries < 40; tries++) {
          h = sportCat === "baseball" ? sampleNegBin(rng, lH, lH * (1 + baseballAlpha * lH)) : samplePoisson(rng, lH);
          a = sportCat === "baseball" ? sampleNegBin(rng, lA, lA * (1 + baseballAlpha * lA)) : samplePoisson(rng, lA);
          if (!dcActive || rng() <= dcLowScoreWeight(h, a, lH, lA, rhoNum) / dcMaxW) break;
        }
        const regH = h, regA = a;
        if (0.5 * (regH - regA) + zFh * fhSd > 0) fhHomeWins++;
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
        if (h > a) homeWins++; else if (h < a) awayWins++; else ties++;
        if (hasSp) {
          const diff = (h - a) + spreadNum;
          if (diff > 1e-6) spreadCoversHome++; else if (Math.abs(diff) < 1e-6) spreadPushes++;
        }
        if (hasTot) {
          const tot = h + a - (shootoutOnly ? 1 : 0);
          if (tot > mktTotal + 1e-6) overHits++; else if (Math.abs(tot - mktTotal) < 1e-6) ouPushes++;
        }
      };
      for (let i = 0, pairIdx = 0; i < nTrials; i += 2, pairIdx++) {
        const [first, second] = drawCtx.normalPair(pairIdx);
        runTrial(first[0]);
        if (i + 1 < nTrials) runTrial(second[0]);
      }
    } else {
      return null;
    }

    const spDenom = Math.max(1, nTrials - spreadPushes);
    const ouDenom = Math.max(1, nTrials - ouPushes);
    return {
      trials: nTrials,
      samplingMethod: drawCtx.samplingMethod,
      qmcDimensions: drawCtx.useQmc ? qmcDims : null,
      mcAway: Number((sumA / nTrials).toFixed(1)),
      mcHome: Number((sumH / nTrials).toFixed(1)),
      mcWinProbHome: clampProb(homeWins / nTrials),
      mcWinProbAway: clampProb(awayWins / nTrials),
      mcDrawProb: clampProb(ties / nTrials),
      mcPointsShareHome: clampProb((homeWins + 0.5 * ties) / nTrials),
      mcPointsShareAway: clampProb((awayWins + 0.5 * ties) / nTrials),
      mcSpreadCoverHome: hasSp ? clampProb(spreadCoversHome / spDenom) : null,
      mcOverProb: hasTot ? clampProb(overHits / ouDenom) : null,
      mcOtPct: Number(((otGames / nTrials) * 100).toFixed(1)),
      derivatives: {
        teamTotalHomeLine: hasTeamTotBasis ? reportedTeamTotH : null,
        teamTotalAwayLine: hasTeamTotBasis ? reportedTeamTotA : null,
        teamTotalHomeOverProb: hasTeamTotBasis ? clampProb(ttHomeOver / Math.max(1, nTrials - ttHomePush)) : null,
        teamTotalAwayOverProb: hasTeamTotBasis ? clampProb(ttAwayOver / Math.max(1, nTrials - ttAwayPush)) : null,
        firstHalfHomeWinProb: clampProb((fhHomeWins + 0.5 * fhTies) / nTrials),
        dnbHomeProb: clampProb(homeWins / Math.max(1, nTrials - ties))
      }
    };
  }


  if (typeof globalThis !== "undefined") {
    globalThis.HaltonQmcEngine = { radicalInverse, acklamNormalQuantile, createHaltonQmcSampler };
  }

  return {
    radicalInverse,
    acklamNormalQuantile,
    createHaltonQmcSampler,
    tennisPointToGameProb,
    tennisTiebreakProb,
    tennisSuperTiebreakProb,
    tennisTwoServerSetProb,
    tennisGameToSetProb,
    tennisMatchProbFromPoint,
    tennisTwoServerMatchProb,
    tennisTwoServerMatchDetail,
    tennisPointProbFromTwoServerMatch,
    tennisMatchSetScoreProb,
    detectMajorTennisName,
    inferTennisFormat,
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
