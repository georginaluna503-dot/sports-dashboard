/* ═══════════════════════════════════════════════════════════════════════
 * sim-tennis.js — Tennis Markov Chain Math (points → games → sets → match)
 *
 * Extracted from sim-models.js to keep each module focused. sim-models.js
 * re-exports these functions so existing callers keep the same API.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SimTennis = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function clampProb(p) { return Number.isFinite(p) ? Math.min(0.9985, Math.max(0.0015, p)) : 0.5; }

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
  function tennisTwoServerMatchProb(pPoint, bestOf5 = false, finalSetSuperTb = false, serveEdge = 0.07) {
    const p = clampProb(pPoint);
    const edge = Math.max(0, Number(serveEdge) || 0);
    // Both arguments are each player's OWN serve point-win probability.
    const pHoldA = clampProb(p + edge), pHoldB = clampProb((1 - p) + edge);
    const pSetH = tennisTwoServerSetProb(pHoldA, pHoldB, false);
    const pFinalH = finalSetSuperTb ? tennisTwoServerSetProb(pHoldA, pHoldB, true) : pSetH;
    const qSet = 1 - pSetH;
    if (bestOf5) {
      return clampProb(Math.pow(pSetH, 3) * (1 + 3 * qSet + 6 * qSet * qSet) + 6 * pSetH * pSetH * qSet * qSet * (pFinalH - pSetH));
    }
    return clampProb(pSetH * pSetH * (1 + 2 * qSet) + 2 * pSetH * qSet * (pFinalH - pSetH));
  }
  function tennisPointProbFromMatch(targetProb, bestOf5 = false) {
    // Invert the point -> game -> set -> match chain. The match-level input is
    // preserved instead of being amplified by the steep tennis curve.
    const target = clampProb(targetProb);
    let lo = 0.001, hi = 0.999;
    for (let i = 0; i < 60; i++) {
      const mid = 0.5 * (lo + hi);
      if (tennisMatchProbFromPoint(mid, bestOf5) < target) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  return Object.freeze({
    tennisPointToGameProb,
    tennisTiebreakProb,
    tennisSuperTiebreakProb,
    tennisTwoServerSetProb,
    tennisGameToSetProb,
    tennisMatchProbFromPoint,
    tennisTwoServerMatchProb,
    tennisPointProbFromMatch
  });
});
