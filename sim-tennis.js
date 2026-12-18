/* ═══════════════════════════════════════════════════════════════════════
 * sim-tennis.js — Tennis Markov Chain Math (points → games → sets → match)
 *
 * Extracted from sim-models.js to keep each module focused. sim-models.js
 * re-exports these functions so existing callers keep the same API.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    let sportModels = null;
    try { sportModels = typeof require === "function" ? require("./sport-models.js") : null; } catch (_) { sportModels = null; }
    module.exports = factory(sportModels);
  } else {
    root.SimTennis = factory(root.SportModels || null);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(_SPORT_MODELS) {
  "use strict";

  const _engineMath = (typeof globalThis !== "undefined" && globalThis.EngineMath)
    || (typeof window !== "undefined" && window.EngineMath)
    || (typeof require === "function" ? require("./engine-math.js") : null);
  const clampNum = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const FALLBACK_TOUR_PRIORS = Object.freeze({
    atp: { hard: { baseServePoint: 0.648, serveEdge: 0.070, gamesPerSet: 9.85, holdRate: 0.815 } },
    wta: { hard: { baseServePoint: 0.578, serveEdge: 0.052, gamesPerSet: 9.15, holdRate: 0.665 } }
  });
  const clampProb = _engineMath.clampProb;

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
  function tennisTwoServerMatchDetail(pPoint, bestOf5 = false, finalSetSuperTb = false, serveEdge = 0.07) {
    const p = clampProb(pPoint);
    const edge = Math.max(0, Number(serveEdge) || 0);
    // Both arguments are each player's OWN serve point-win probability.
    const pHoldA = clampProb(p + edge), pHoldB = clampProb((1 - p) + edge);
    const pSetHome = tennisTwoServerSetProb(pHoldA, pHoldB, false);
    const pFinalSetHome = finalSetSuperTb ? tennisTwoServerSetProb(pHoldA, pHoldB, true) : pSetHome;
    const pTiebreakHome = finalSetSuperTb ? tennisSuperTiebreakProb(p, 10) : tennisTiebreakProb(p);
    const qSet = 1 - pSetHome;
    const pMatchHome = bestOf5
      ? clampProb(Math.pow(pSetHome, 3) * (1 + 3 * qSet + 6 * qSet * qSet) + 6 * pSetHome * pSetHome * qSet * qSet * (pFinalSetHome - pSetHome))
      : clampProb(pSetHome * pSetHome * (1 + 2 * qSet) + 2 * pSetHome * qSet * (pFinalSetHome - pSetHome));
    return Object.freeze({
      pPointHome: p,
      pSetHome,
      pFinalSetHome,
      pTiebreakHome,
      pMatchHome,
      finalSetSuperTiebreak: Boolean(finalSetSuperTb),
      bestOf5: Boolean(bestOf5),
      serveEdge: edge
    });
  }
  function tennisTwoServerMatchProb(pPoint, bestOf5 = false, finalSetSuperTb = false, serveEdge = 0.07) {
    return tennisTwoServerMatchDetail(pPoint, bestOf5, finalSetSuperTb, serveEdge).pMatchHome;
  }
  function tennisPointProbFromTwoServerMatch(targetProb, bestOf5 = false, finalSetSuperTb = false, serveEdge = 0.07) {
    // Invert the same two-server point -> game -> set -> match chain that the
    // engine uses. The market match probability anchors the match-level
    // strength; the serve edge changes the set-score distribution.
    const target = clampProb(targetProb);
    let lo = 0.001, hi = 0.999;
    for (let i = 0; i < 32; i++) {
      const mid = 0.5 * (lo + hi);
      if (tennisTwoServerMatchProb(mid, bestOf5, finalSetSuperTb, serveEdge) < target) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
  }
  function tennisPointProbFromMatch(targetProb, bestOf5 = false) {
    // Invert the point -> game -> set -> match chain. The match-level input is
    // preserved instead of being amplified by the steep tennis curve.
    const target = clampProb(targetProb);
    let lo = 0.001, hi = 0.999;
    for (let i = 0; i < 32; i++) {
      const mid = 0.5 * (lo + hi);
      if (tennisMatchProbFromPoint(mid, bestOf5) < target) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  function tennisMatchSetScoreProb(pSetHome, pFinalSetHome, bestOf5, homeSets, awaySets) {
    const p = clampProb(pSetHome), pf = clampProb(pFinalSetHome);
    const q = 1 - p, qf = 1 - pf;
    const hs = Number(homeSets), as = Number(awaySets);
    const key = `${Math.round(hs)}-${Math.round(as)}`;
    if (!Number.isFinite(hs) || !Number.isFinite(as)) return 0;
    if (!bestOf5) {
      if (key === "2-0") return p * p;
      if (key === "0-2") return q * q;
      if (key === "2-1") return 2 * p * q * pf;
      if (key === "1-2") return 2 * p * q * qf;
      return 0;
    }
    if (key === "3-0") return p * p * p;
    if (key === "0-3") return q * q * q;
    if (key === "3-1") return 3 * p * p * p * q;
    if (key === "1-3") return 3 * q * q * q * p;
    if (key === "3-2") return 6 * p * p * q * q * pf;
    if (key === "2-3") return 6 * p * p * q * q * qf;
    return 0;
  }

  function detectMajorTennisName(text = "") {
    const t = String(text || "");
    if (/wimbledon/i.test(t)) return "wimbledon";
    if (/roland\s*garros|french\s*open/i.test(t)) return "french_open";
    if (/australian\s*open/i.test(t)) return "australian_open";
    if (/us\s*open|u\.s\.\s*open/i.test(t)) return "us_open";
    if (/grand\s*slam/i.test(t)) return "grand_slam";
    return "";
  }

  function classifyTennisContext(gameOrMeta = {}) {
    const g = gameOrMeta && typeof gameOrMeta === "object" ? gameOrMeta : {};
    const leagueTxt = String(g.league || g.tour || g.tournament || g.eventName || g.name || "").trim();
    const nameTxt = String(g.name || g.tournament || g.eventName || g.note || "").trim();
    const text = `${leagueTxt} ${nameTxt} ${String(g.note || "")}`.trim();
    const rawLeague = `${text} ${String(g.sport || "")}`.toLowerCase();
    const rawGender = String(g.gender || g.sex || "").toLowerCase();
    const isWomen = rawGender === "women" || rawGender === "female" || rawGender === "w"
      || /\b(wta|women|billie jean)\b/i.test(rawLeague)
      || /\bitf\s+women\b/i.test(rawLeague);
    const isDoubles = /\b(doubles|mixed)\b/i.test(rawLeague);
    let tour = isWomen ? "wta" : "atp";
    if (/\bchallenger\b/i.test(rawLeague)) tour = "challenger";
    else if (/\bitf\b/i.test(rawLeague)) tour = isWomen ? "itf_women" : "itf_men";
    const rawSurface = String(g.surface || g.courtSurface || g.venueSurface || "").toLowerCase();
    const surfaceBlob = `${rawSurface} ${rawLeague}`;
    let surface = "hard";
    if (/grass|\bwimbledon\b|\bhalle\b|queen'?s|eastbourne|stuttgart/.test(surfaceBlob)) surface = "grass";
    else if (/clay|roland\s*garros|french\s*open|monte-carlo|madrid|\brome\b|barcelona/.test(surfaceBlob)) surface = "clay";
    else if (/indoor|paris masters|basel|vienna|rotterdam|atp finals/.test(surfaceBlob)) surface = "indoor_hard";
    const majorName = detectMajorTennisName(text);
    const isGrandSlam = Boolean(g.isGrandSlam) || Boolean(majorName);
    const explicitBestOf = Number(g.bestOf);
    const bestOf = (explicitBestOf === 5 || explicitBestOf === 3)
      ? explicitBestOf
      : (isGrandSlam && !isWomen && !isDoubles ? 5 : 3);
    const priorsRoot = (_SPORT_MODELS && _SPORT_MODELS.SPORT_MODELS && _SPORT_MODELS.SPORT_MODELS.tennis && _SPORT_MODELS.SPORT_MODELS.tennis.tourSurfacePriors)
      || (_SPORT_MODELS && _SPORT_MODELS.tennis && _SPORT_MODELS.tennis.tourSurfacePriors)
      || FALLBACK_TOUR_PRIORS;
    const tourTable = priorsRoot[tour] || priorsRoot[isWomen ? "wta" : "atp"] || {};
    const prior = tourTable[surface] || tourTable.hard || {
      baseServePoint: isWomen ? 0.578 : 0.648,
      serveEdge: isWomen ? 0.052 : 0.070,
      gamesPerSet: isWomen ? 9.15 : 9.85,
      holdRate: isWomen ? 0.665 : 0.815
    };
    return {
      tour, gender: isWomen ? "women" : "men", surface,
      bestOf, bestOf5: bestOf === 5,
      isGrandSlam, majorName: majorName || "",
      isWomen, isDoubles,
      segmentKey: `${tour}:${surface}:bo${bestOf}`,
      prior: {
        baseServePoint: clampNum(Number(prior.baseServePoint) || 0.63, 0.50, 0.74),
        serveEdge: clampNum(Number(prior.serveEdge) || 0.07, 0.015, 0.14),
        gamesPerSet: clampNum(Number(prior.gamesPerSet) || 9.6, 7.5, 11.8),
        holdRate: clampNum(Number(prior.holdRate) || 0.76, 0.45, 0.94)
      }
    };
  }

  function inferTennisFormat({ league = "", name = "", bestOf = null, calibration = null, ...meta } = {}) {
    const ctx = classifyTennisContext({ ...meta, league, name, bestOf });
    const text = `${league || ""} ${name || ""} ${meta.note || meta.tournament || ""}`;
    const majorName = detectMajorTennisName(text);
    const isMajor = Boolean(majorName) || ctx.isGrandSlam;
    const isWomen = ctx.isWomen;
    const isDoubles = ctx.isDoubles;
    const explicitBestOf = Number(bestOf);
    const grandSlamMap = calibration && calibration.grandSlam && typeof calibration.grandSlam === "object"
      ? calibration.grandSlam : null;
    const ranked = majorName && majorName !== "grand_slam" ? majorName : (majorName || "");
    const calEntry = grandSlamMap
      ? (grandSlamMap[ranked || "grand_slam"] || grandSlamMap.grand_slam || null)
      : null;
    let bestOf5;
    if (explicitBestOf === 5) bestOf5 = true;
    else if (explicitBestOf === 3) bestOf5 = false;
    else if (isWomen || isDoubles) bestOf5 = false;
    else if (calEntry && typeof calEntry.bestOf5 === "boolean") bestOf5 = calEntry.bestOf5;
    else bestOf5 = isMajor;
    const finalSetSuperTiebreak = calEntry && typeof calEntry.finalSetSuperTiebreak === "boolean"
      ? calEntry.finalSetSuperTiebreak
      : !isMajor;
    const calEdgeEligible = calibration && Number.isFinite(Number(calibration.serveEdge))
      && (calibration.sampleCount === undefined || Number(calibration.sampleCount) > 0 || calibration.applied === true);
    const rawServeEdge = calEdgeEligible ? Number(calibration.serveEdge) : ctx.prior.serveEdge;
    const serveEdge = clampNum(Number.isFinite(rawServeEdge) ? rawServeEdge : 0.07, 0.02, 0.14);
    return {
      isMajor, isWomen, majorName, bestOf5, finalSetSuperTiebreak, serveEdge,
      calibratedFormat: Boolean(calEntry),
      calibratedServeEdge: Boolean(calibration && calibration.sampleGate && calibration.sampleGate.passed),
      tour: ctx.tour, gender: ctx.gender, surface: ctx.surface,
      segmentKey: ctx.segmentKey, isDoubles, prior: ctx.prior
    };
  }

  return Object.freeze({
    tennisPointToGameProb,
    tennisTiebreakProb,
    tennisSuperTiebreakProb,
    tennisTwoServerSetProb,
    tennisGameToSetProb,
    tennisMatchProbFromPoint,
    tennisTwoServerMatchProb,
    tennisTwoServerMatchDetail,
    tennisPointProbFromTwoServerMatch,
    tennisPointProbFromMatch,
    tennisMatchSetScoreProb,
    detectMajorTennisName,
    classifyTennisContext,
    inferTennisFormat
  });
});
