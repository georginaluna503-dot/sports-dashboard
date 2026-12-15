/* ═══════════════════════════════════════════════════════════════════════
 * engine-soccer.js — Soccer Model Module (UMD)
 *
 * Developer Notes:
 * - Owns soccer team lambdas, Dixon-Coles low-score weights, draw/win
 *   probabilities, and expected points share.
 * - Uses existing team features (atk/def/pyth), match total (mktTotal),
 *   Elo/Glicko inputs, and Dixon-Coles rho when available.
 * - Pure functions only; no engine state.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./engine-math.js"));
  } else {
    root.EngineSoccer = factory(root.EngineMath);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(_MATH) {
  "use strict";
  if (!_MATH) throw new Error("engine-soccer.js requires engine-math.js to load first");
  const { clamp, clampProb, poissonPMF } = _MATH;

  const RHO_MIN = -0.22, RHO_MAX = 0.22;
  const DEFAULT_RHO = -0.09;
  const DEFAULT_REF_TOTAL = 2.65;

  function finiteNumber(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function resolveRho(rho, fallback = DEFAULT_RHO) {
    const raw = finiteNumber(rho);
    const fb = finiteNumber(fallback);
    const chosen = raw !== null ? raw : (fb !== null ? fb : DEFAULT_RHO);
    return clamp(chosen, RHO_MIN, RHO_MAX);
  }
  function resolveTotal(mktTotal, fallback = DEFAULT_REF_TOTAL) {
    const n = finiteNumber(mktTotal);
    if (n !== null && n > 0) return n;
    const fb = finiteNumber(fallback);
    return fb !== null && fb > 0 ? fb : DEFAULT_REF_TOTAL;
  }

  /* Expected points share (win=1, draw=0.5, loss=0). */
  function pointsShareFromWinProb(winProbHome, drawProb) {
    const d = Number.isFinite(Number(drawProb)) ? clamp(Number(drawProb), 0, 0.9985) : 0;
    return clampProb(clampProb(winProbHome) + 0.5 * d);
  }
  function pointsShareFromAwayWinProb(winProbAway, drawProb) {
    const d = Number.isFinite(Number(drawProb)) ? clamp(Number(drawProb), 0, 0.9985) : 0;
    return clampProb(clampProb(winProbAway) + 0.5 * d);
  }
  /* Convert a two-way (draw-excluded) win probability into points share. */
  function pointsShareFromTwoWayProb(winProbNoDraw, drawProb) {
    const d = Number.isFinite(Number(drawProb)) ? clamp(Number(drawProb), 0, 0.9985) : 0;
    return clampProb((1 - d) * clampProb(winProbNoDraw) + 0.5 * d);
  }
  function winProbFromPointsShare(pointsShareHome, drawProb) {
    const d = Number.isFinite(Number(drawProb)) ? clamp(Number(drawProb), 0, 0.9985) : 0;
    const share = clampProb(pointsShareHome);
    return clampProb(share - 0.5 * d);
  }
  function conditionalWinProbFromPointsShare(pointsShareHome, drawProb) {
    const d = Number.isFinite(Number(drawProb)) ? clamp(Number(drawProb), 0, 0.995) : 0;
    const share = clampProb(pointsShareHome);
    return clampProb((share - 0.5 * d) / Math.max(1e-6, 1 - d));
  }

  function dcLowScoreWeight(h, a, lamH, lamA, rho) {
    if (!rho) return 1;
    if (h === 0 && a === 0) return Math.max(0.1, 1 - lamH * lamA * rho);
    if (h === 1 && a === 0) return Math.max(0.1, 1 + lamA * rho);
    if (h === 0 && a === 1) return Math.max(0.1, 1 + lamH * rho);
    if (h === 1 && a === 1) return Math.max(0.1, 1 - rho);
    return 1;
  }

  /* Core team lambdas from team features, match total, and Elo. */
  function soccerTeamLambdas({
    featH, featA, eloH = 1500, eloA = 1500, hfaElo = 35,
    mktTotal = DEFAULT_REF_TOTAL, rho = null, rhoFallback = DEFAULT_RHO,
    minLambda = 0.25, maxLambda = 4.2
  } = {}) {
    const total = resolveTotal(mktTotal, DEFAULT_REF_TOTAL);
    const useRho = resolveRho(rho, rhoFallback);
    const atkH = clamp(featH?.atk ?? 1, 0.55, 1.85), defH = clamp(featH?.def ?? 1, 0.55, 1.85);
    const atkA = clamp(featA?.atk ?? 1, 0.55, 1.85), defA = clamp(featA?.def ?? 1, 0.55, 1.85);
    const netH = atkH - defH, netA = atkA - defA;
    const eloEdge = clamp((Number(eloH) - Number(eloA)) / 400, -0.5, 0.5);
    const pythEdge = clamp((featH?.pyth ?? 0.5) - (featA?.pyth ?? 0.5), -0.5, 0.5);
    const shareH = clamp(0.5 + 0.45 * (Number(hfaElo) / 400) + 0.20 * eloEdge + 0.16 * (netH - netA) + 0.18 * pythEdge, 0.28, 0.72);
    const lamH = clamp(total * shareH, minLambda, maxLambda);
    const lamA = clamp(total * (1 - shareH), minLambda, maxLambda);
    return { lamH, lamA, shareH, total, rho: useRho };
  }

  /* FootballSim goals/xG rates anchored to the match total. */
  function footballSimSoccerRates({
    featH, featA, eloH = 1500, eloA = 1500, baseAvg = 1.35,
    mktTotal = DEFAULT_REF_TOTAL, rho = null, rhoFallback = DEFAULT_RHO,
    lamH = null, lamA = null
  } = {}) {
    const atkH = clamp(featH?.atk ?? 1.0, 0.55, 1.85), defH = clamp(featH?.def ?? 1.0, 0.55, 1.85);
    const atkA = clamp(featA?.atk ?? 1.0, 0.55, 1.85), defA = clamp(featA?.def ?? 1.0, 0.55, 1.85);
    const eloEdge = clamp((Number(eloH) - Number(eloA)) / 400, -0.45, 0.45);
    const possShareH = clamp(0.515 + 0.08 * (atkH - atkA) + 0.06 * eloEdge, 0.34, 0.68);
    const totalForScale = resolveTotal(mktTotal, Number(baseAvg) * 2 || DEFAULT_REF_TOTAL);
    const totScale = clamp(totalForScale / DEFAULT_REF_TOTAL, 0.72, 1.45);
    const avgShotH = clamp(0.62 * atkH * defA, 0.28, 0.88);
    const avgShotA = clamp(0.58 * atkA * defH, 0.25, 0.85);
    // Attack faces the opponent defense (higher def = weaker defense). Anchor
    // total team xG to the match total so weak defenses raise xG without
    // quadratic growth.
    const xgStrengthH = Math.max(0.1, atkH * defA * (1 + 0.18 * eloEdge));
    const xgStrengthA = Math.max(0.1, atkA * defH * (1 - 0.18 * eloEdge));
    const explicitH = finiteNumber(lamH), explicitA = finiteNumber(lamA);
    const hasExplicitLam = explicitH !== null && explicitA !== null && explicitH > 0 && explicitA > 0;
    const xgShareH = hasExplicitLam
      ? clamp(explicitH / (explicitH + explicitA), 0.05, 0.95)
      : clamp(xgStrengthH / (xgStrengthH + xgStrengthA), 0.25, 0.75);
    const teamXgH = totalForScale * xgShareH;
    const teamXgA = totalForScale * (1 - xgShareH);
    let pActionSum = 0, nSteps = 0;
    for (let min = 1; min <= 90; min += 3) {
      const fatigue = min >= 65 ? (1 + 0.008 * (min - 65)) : 1.0;
      pActionSum += clamp(0.80 * totScale * fatigue, 0.35, 0.96);
      nSteps++;
    }
    const avgPAction = pActionSum / Math.max(1, nSteps);
    const expectedShotsH = Math.max(0.5, nSteps * avgPAction * possShareH * avgShotH);
    const expectedShotsA = Math.max(0.5, nSteps * avgPAction * (1 - possShareH) * avgShotA);
    const avgXgH = clamp(teamXgH / expectedShotsH, 0.02, 0.85);
    const avgXgA = clamp(teamXgA / expectedShotsA, 0.02, 0.85);
    const modelLamH = clamp(nSteps * avgPAction * possShareH * avgShotH * avgXgH, 0.08, 4.5);
    const modelLamA = clamp(nSteps * avgPAction * (1 - possShareH) * avgShotA * avgXgA, 0.08, 4.5);
    const dcRho = resolveRho(rho, rhoFallback);
    return {
      atkH, defH, atkA, defA, eloEdge, possShareH, totalForScale, totScale,
      avgShotH, avgShotA, teamXgH, teamXgA, avgPAction, nSteps,
      expectedShotsH, expectedShotsA, avgXgH, avgXgA,
      modelLamH, modelLamA, dcUseLamH: modelLamH, dcUseLamA: modelLamA, dcRho
    };
  }

  /* ZenGM soccer lambdas from the composite rating inputs. */
  function zengmSoccerRates({
    featH, featA, eloH = 1500, eloA = 1500, hfaElo = 35,
    rho = null, lamH = null, lamA = null, mktTotal = null,
    refTotal = DEFAULT_REF_TOTAL, rhoDefault = -0.11
  } = {}) {
    const total = resolveTotal(mktTotal, refTotal);
    const useRho = resolveRho(rho, rhoDefault);
    const netH = (featH?.atk ?? 1) - (featH?.def ?? 1);
    const netA = (featA?.atk ?? 1) - (featA?.def ?? 1);
    const eloEdge = clamp((Number(eloH) - Number(eloA)) / 400, -0.5, 0.5);
    const pythEdge = clamp((featH?.pyth ?? 0.5) - (featA?.pyth ?? 0.5), -0.5, 0.5);
    const shareH = clamp(0.5 + 0.45 * (Number(hfaElo) / 400) + 0.20 * eloEdge + 0.16 * (netH - netA) + 0.18 * pythEdge, 0.28, 0.72);
    const modelLamH = clamp(total * shareH, 0.25, 4.0);
    const modelLamA = clamp(total * (1 - shareH), 0.25, 4.0);
    const explicitH = finiteNumber(lamH), explicitA = finiteNumber(lamA);
    const useLamH = explicitH !== null ? clamp(explicitH, 0.25, 4.0) : modelLamH;
    const useLamA = explicitA !== null ? clamp(explicitA, 0.25, 4.0) : modelLamA;
    return { total, rho: useRho, shareH, modelLamH, modelLamA, lamH: useLamH, lamA: useLamA };
  }

  /* Blend raw Dixon-Coles team rates with the pre-match lambdas. */
  function dcTeamLambdas({
    dcFit, hNorm, aNorm, preHome, preAway, base = {}, isNeutral = false,
    sportCat = "soccer", leagueKey = ""
  } = {}) {
    const minTeam = Number.isFinite(Number(base.minTeam)) ? Number(base.minTeam) : 0.2;
    const maxLam = sportCat === "soccer" ? 4.2 : 6.5;
    let lamH = preHome, lamA = preAway;
    let rho = dcFit && Number.isFinite(Number(dcFit.rho)) ? Number(dcFit.rho) : null;
    if (dcFit && dcFit.atkMap && dcFit.atkMap.has(hNorm) && dcFit.atkMap.has(aNorm)) {
      const lgNorm = String(leagueKey || "").toLowerCase().trim();
      const lgCal = lgNorm && dcFit.byLeague && typeof dcFit.byLeague === "object"
        ? dcFit.byLeague[lgNorm] : null;
      const dcMu0 = lgCal && Number.isFinite(Number(lgCal.mu0))
        ? Number(lgCal.mu0)
        : (Number.isFinite(Number(dcFit.mu0)) ? Number(dcFit.mu0) : Math.log(Number(base.avg) || 1.35));
      const dcHfa = lgCal && Number.isFinite(Number(lgCal.homeAdv))
        ? Number(lgCal.homeAdv)
        : (Number(dcFit.homeAdv) || 0);
      const rawDcH = clamp(Math.exp(dcMu0 + dcFit.atkMap.get(hNorm) + dcFit.defMap.get(aNorm) + (isNeutral ? 0 : dcHfa)), minTeam, maxLam);
      const rawDcA = clamp(Math.exp(dcMu0 + dcFit.atkMap.get(aNorm) + dcFit.defMap.get(hNorm)), minTeam, maxLam);
      lamH = clamp(0.55 * rawDcH + 0.45 * preHome, minTeam, maxLam);
      lamA = clamp(0.55 * rawDcA + 0.45 * preAway, minTeam, maxLam);
      if (lgCal && Number.isFinite(Number(lgCal.rho))) rho = Number(lgCal.rho);
    }
    return { lamH, lamA, rho };
  }

  function marb0r0Lambdas({ featH, featA, baseAvg = 1.35 } = {}) {
    const avg = Number.isFinite(Number(baseAvg)) && Number(baseAvg) > 0 ? Number(baseAvg) : 1.35;
    const marbLamH = clamp(avg * Math.pow(featH?.atk ?? 1, 0.72) * Math.pow(featA?.def ?? 1, 0.72) * 1.12, 0.25, 4.2);
    const marbLamA = clamp(avg * Math.pow(featA?.atk ?? 1, 0.72) * Math.pow(featH?.def ?? 1, 0.72) * 0.92, 0.25, 4.2);
    return { marbLamH, marbLamA };
  }

  function footballd3Lambdas({ pythProbHome = 0.5, glickoProbHome = 0.5, projTotal = 2.65, marbLamH = 1.35, marbLamA = 1.35 } = {}) {
    const d3ShareH = clampProb(0.55 * clampProb(pythProbHome) + 0.45 * clampProb(glickoProbHome));
    const d3Total = clamp(0.6 * (Number(projTotal) || DEFAULT_REF_TOTAL) + 0.4 * ((Number(marbLamH) || 0) + (Number(marbLamA) || 0)), 1.4, 4.4);
    const d3LamH = clamp(d3Total * d3ShareH, 0.25, 4.2);
    const d3LamA = clamp(d3Total * (1 - d3ShareH), 0.25, 4.2);
    return { d3ShareH, d3Total, d3LamH, d3LamA };
  }

  /* Dixon-Coles Poisson grid with draw/win/over probabilities. */
  function dcProbabilities(lamH, lamA, rho = 0, { maxGoals = 9, mktTotal = null } = {}) {
    const lH = Math.max(0.01, Number(lamH) || 1.35);
    const lA = Math.max(0.01, Number(lamA) || 1.35);
    const useRho = finiteNumber(rho) !== null ? resolveRho(rho) : 0;
    const cap = Math.max(1, Math.round(Number(maxGoals) || 9));
    const line = finiteNumber(mktTotal);
    let pWinHomeRaw = 0, pDrawRaw = 0, pWinAwayRaw = 0, pTot = 0, pOver = 0, pPush = 0;
    for (let h = 0; h <= cap; h++) {
      const ph = poissonPMF(h, lH);
      for (let a = 0; a <= cap; a++) {
        const cellP = ph * poissonPMF(a, lA) * dcLowScoreWeight(h, a, lH, lA, useRho);
        pTot += cellP;
        if (h > a) pWinHomeRaw += cellP; else if (h === a) pDrawRaw += cellP; else pWinAwayRaw += cellP;
        if (line !== null && line > 0) {
          const tot = h + a;
          if (tot > line + 1e-6) pOver += cellP;
          else if (Math.abs(tot - line) < 1e-6) pPush += cellP;
        }
      }
    }
    const denom = Math.max(1e-9, pTot);
    const pWinHome = clampProb(pWinHomeRaw / denom);
    const pDraw = clampProb(pDrawRaw / denom);
    const pWinAway = clampProb(pWinAwayRaw / denom);
    const overProb = line !== null && line > 0
      ? clampProb(pOver / Math.max(1e-6, pTot - pPush))
      : null;
    return {
      pWinHome, pDraw, pWinAway,
      pHome: pWinHome, pDrawProb: pDraw, pAway: pWinAway,
      pointsShareHome: clampProb(pWinHome + 0.5 * pDraw),
      pointsShareAway: clampProb(pWinAway + 0.5 * pDraw),
      pTot, overProb, underProb: overProb !== null ? clampProb(1 - overProb) : null,
      pushProb: clampProb(pPush / denom)
    };
  }

  /* Independent Poisson grid used by the marb0r0 soccer model. */
  function poissonOutcomeProbabilities(lamH, lamA, { maxGoals = 8, drawWeight = null } = {}) {
    const lH = Math.max(0.01, Number(lamH) || 1.35);
    const lA = Math.max(0.01, Number(lamA) || 1.35);
    const cap = Math.max(1, Math.round(Number(maxGoals) || 8));
    const dw = drawWeight !== null && Number.isFinite(Number(drawWeight)) ? Number(drawWeight) : undefined;
    let pHomeRaw = 0, pDrawRaw = 0, pAwayRaw = 0;
    for (let h = 0; h <= cap; h++) {
      const ph = poissonPMF(h, lH);
      for (let a = 0; a <= cap; a++) {
        const weight = h === a && dw !== undefined ? dw : 1;
        const cellP = ph * poissonPMF(a, lA) * weight;
        if (h > a) pHomeRaw += cellP; else if (h === a) pDrawRaw += cellP; else pAwayRaw += cellP;
      }
    }
    const tot = Math.max(1e-6, pHomeRaw + pDrawRaw + pAwayRaw);
    const pHome = clampProb(pHomeRaw / tot);
    const pDraw = clampProb(pDrawRaw / tot);
    const pAway = clampProb(pAwayRaw / tot);
    return { pHome, pDraw, pAway, pointsShareHome: clampProb(pHome + 0.5 * pDraw), pointsShareAway: clampProb(pAway + 0.5 * pDraw) };
  }
  function marb0r0Probabilities(lamH, lamA, opts = {}) {
    return poissonOutcomeProbabilities(lamH, lamA, { maxGoals: opts.maxGoals ?? 8 });
  }
  function footballd3Probabilities(lamH, lamA, opts = {}) {
    const lH = Math.max(0.01, Number(lamH) || 1.35);
    const lA = Math.max(0.01, Number(lamA) || 1.35);
    const drawWeight = 1 + 0.08 * Math.exp(-Math.abs(lH - lA));
    return poissonOutcomeProbabilities(lH, lA, { maxGoals: opts.maxGoals ?? 8, drawWeight });
  }

  /* Blend the soccer model draw estimates. */
  function blendSoccerDraw({ dcDraw = 0.25, marbDraw = 0.25, d3Draw = 0.25, footballsimDraw = 0.25, zenDraw = 0.25 } = {}) {
    return clampProb(0.34 * dcDraw + 0.22 * marbDraw + 0.18 * d3Draw + 0.16 * footballsimDraw + 0.10 * zenDraw);
  }

  /* Blend expected points share and derive unconditional win probability. */
  function blendSoccerPointsShare({
    dcShareHome = 0.5, marbShareHome = 0.5, d3ShareHome = 0.5,
    footballsimShareHome = 0.5, zenShareHome = 0.5,
    pythWinProbHome = 0.5, drawProb = 0.25
  } = {}) {
    const draw = clampProb(drawProb);
    const componentsShareHome = clampProb(0.34 * dcShareHome + 0.22 * marbShareHome + 0.18 * d3ShareHome + 0.16 * footballsimShareHome + 0.10 * zenShareHome);
    const pythShareHome = pointsShareFromWinProb(pythWinProbHome, draw);
    const pointsShareHome = clampProb(0.72 * componentsShareHome + 0.28 * pythShareHome);
    const winProbHome = clampProb(pointsShareHome - 0.5 * draw);
    return {
      componentsShareHome, pythShareHome, pointsShareHome,
      pointsShareAway: clampProb(1 - pointsShareHome),
      winProbHome, winProbAway: clampProb((1 - draw) - winProbHome),
      drawProb: draw
    };
  }

  return Object.freeze({
    RHO_MIN, RHO_MAX, DEFAULT_RHO, DEFAULT_REF_TOTAL,
    resolveRho, resolveTotal,
    pointsShareFromWinProb, pointsShareFromAwayWinProb, pointsShareFromTwoWayProb,
    winProbFromPointsShare, conditionalWinProbFromPointsShare,
    dcLowScoreWeight,
    soccerTeamLambdas, footballSimSoccerRates, zengmSoccerRates,
    dcTeamLambdas, marb0r0Lambdas, footballd3Lambdas,
    dcProbabilities, poissonOutcomeProbabilities, marb0r0Probabilities, footballd3Probabilities,
    blendSoccerDraw, blendSoccerPointsShare
  });
});
