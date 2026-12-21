// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sharp-clv-evaluator.js — Sharp-feed CLV sample evaluator (UMD)
 *
 * Developer Notes:
 * - Builds a closing line value (CLV) sample from sportsdata-sharp-feed
 *   (Pinnacle) opening and closing lines. Runs inside quant-worker.js so the
 *   7,500-game sample is scored off the main thread.
 * - Each row is one game with a chosen side. CLV is the closing no-vig
 *   probability minus the no-vig probability at the price taken, in
 *   percentage points. Positive CLV means the closing price beat the take.
 * - Rows without a usable side, take price, or closing price are dropped.
 *   Duplicate event keys and games past the target cap are dropped.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./stats-utils.js"));
  } else {
    root.SharpClvEvaluator = factory(root.StatsUtils);
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(SU) {
  "use strict";
  if (!SU) throw new Error("sharp-clv-evaluator.js requires stats-utils.js");

  const SHARP_CLV_TARGET_GAMES = 7500;
  const SHARP_CLV_SOURCE = "sportsdata-sharp-feed (Pinnacle closing lines)";
  const SIDES = ["home", "away", "draw"];

  function finiteNum(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function oddNum(v) {
    const n = finiteNum(v);
    return n !== null && Math.abs(n) >= 100 && Math.abs(n) <= 1000000 ? n : null;
  }

  function impliedProb(ml) {
    const a = oddNum(ml);
    if (a === null) return null;
    return a > 0 ? 100 / (a + 100) : Math.abs(a) / (Math.abs(a) + 100);
  }

  function noVigTwoWay(awayMl, homeMl) {
    const pA = impliedProb(awayMl), pH = impliedProb(homeMl);
    if (pA === null || pH === null) return null;
    const sum = pA + pH;
    return sum > 0 ? { away: pA / sum, home: pH / sum, draw: null } : null;
  }

  function noVigThreeWay(awayMl, homeMl, drawMl) {
    const pA = impliedProb(awayMl), pH = impliedProb(homeMl), pD = impliedProb(drawMl);
    if (pA === null || pH === null || pD === null) return null;
    const sum = pA + pH + pD;
    return sum > 0 ? { away: pA / sum, home: pH / sum, draw: pD / sum } : null;
  }

  function linePair(row, open, close) {
    const src = row && typeof row === "object" ? row : {};
    const openLine = src[open] && typeof src[open] === "object" ? src[open] : src;
    const closeLine = src[close] && typeof src[close] === "object" ? src[close] : src;
    const prefix = (mode, key) => oddNum(src[`${mode}${key}Ml`] ?? src[`${mode}${key}Odds`] ?? (key === "Home" ? src[`${mode}${key}Odds`] : null));
    const openAway = oddNum(openLine.awayMl) ?? prefix("open", "Away");
    const openHome = oddNum(openLine.homeMl) ?? prefix("open", "Home");
    const openDraw = oddNum(openLine.drawMl) ?? prefix("open", "Draw");
    const closeAway = oddNum(closeLine.awayMl) ?? prefix("close", "Away");
    const closeHome = oddNum(closeLine.homeMl) ?? prefix("close", "Home");
    const closeDraw = oddNum(closeLine.drawMl) ?? prefix("close", "Draw");
    const openProbs = openDraw !== null ? noVigThreeWay(openAway, openHome, openDraw) : noVigTwoWay(openAway, openHome);
    const closeProbs = closeDraw !== null ? noVigThreeWay(closeAway, closeHome, closeDraw) : noVigTwoWay(closeAway, closeHome);
    return { openProbs, closeProbs };
  }

  function sideClvPct(row) {
    if (!row || typeof row !== "object") return null;
    const direct = finiteNum(row.clvPct);
    if (direct !== null) return direct;
    const side = String(row.side || row.pick || row.betSide || "").trim().toLowerCase();
    if (!SIDES.includes(side)) return null;
    const key = side === "home" ? "homeClvPct" : side === "away" ? "awayClvPct" : "drawClvPct";
    const precomputed = finiteNum(row[key]);
    if (precomputed !== null) return precomputed;
    const { openProbs, closeProbs } = linePair(row, "opening", "closing");
    if (!openProbs || !closeProbs) return null;
    const openP = openProbs[side], closeP = closeProbs[side];
    if (openP === null || openP === undefined || closeP === null || closeP === undefined) return null;
    return (closeP - openP) * 100;
  }

  function eventKeyOf(row, idx) {
    const src = row && typeof row === "object" ? row : {};
    const key = String(src.eventKey || src.event_key || src.id || "").trim();
    if (key) return key;
    const home = String(src.home || src.homeTeam || src.homeName || "").trim().toLowerCase();
    const away = String(src.away || src.awayTeam || src.awayName || "").trim().toLowerCase();
    const startMs = finiteNum(src.startMs ?? src.startTimestamp ?? src.commence_time);
    const sport = String(src.sport || "").trim().toLowerCase();
    const league = String(src.league || "").trim().toLowerCase();
    if (home && away && startMs !== null) return `${sport}|${league}|${startMs}|${away}@${home}`;
    return `row:${idx}`;
  }

  function roundOrNull(v, digits = 6) {
    return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(digits));
  }

  /**
   * Evaluate CLV rows from sportsdata-sharp-feed closing lines.
   * @param {any[]} rows
   * @param {{ targetGames?: number, maxGames?: number }} [opts]
   */
  function evaluateSharpClv(rows, opts = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const targetRaw = finiteNum(opts.targetGames) ?? finiteNum(opts.maxGames) ?? SHARP_CLV_TARGET_GAMES;
    const targetGames = Math.max(1, Math.floor(targetRaw));
    const entries = list.map((row, idx) => {
      const src = row && typeof row === "object" ? row : {};
      const tsRaw = finiteNum(src.startMs ?? src.startTimestamp ?? src.commence_time ?? src.dateMs);
      return { row: src, idx, key: eventKeyOf(src, idx), ts: tsRaw ?? 0 };
    }).sort((a, b) => (a.ts - b.ts) || (a.idx - b.idx));

    const seen = new Set();
    const values = [];
    let duplicates = 0, invalid = 0, overCap = 0;
    for (const entry of entries) {
      if (seen.has(entry.key)) { duplicates++; continue; }
      seen.add(entry.key);
      const clv = sideClvPct(entry.row);
      if (clv === null || !Number.isFinite(clv) || clv <= -100 || clv >= 100) { invalid++; continue; }
      if (values.length >= targetGames) { overCap++; continue; }
      values.push(clv);
    }
    const ci = SU.meanCi95(values);
    const n = ci.n;
    const targetMet = n >= targetGames;
    const positive = ci.low !== null && ci.low > 0;
    const gate = !targetMet ? "SAMPLE_INCOMPLETE" : (positive ? "PASS" : "FAIL");
    return {
      schema: "sports-sharp-clv-v1",
      source: SHARP_CLV_SOURCE,
      targetGames,
      gamesSeen: list.length,
      n,
      meanPct: roundOrNull(ci.mean, 4),
      ciLowPct: roundOrNull(ci.low, 4),
      ciHighPct: roundOrNull(ci.high, 4),
      sdPct: roundOrNull(ci.sd, 4),
      sePct: roundOrNull(ci.se, 4),
      meanProb: ci.mean === null ? null : roundOrNull(ci.mean / 100, 6),
      ciLowProb: ci.low === null ? null : roundOrNull(ci.low / 100, 6),
      ciHighProb: ci.high === null ? null : roundOrNull(ci.high / 100, 6),
      positive,
      targetMet,
      remaining: Math.max(0, targetGames - n),
      dropped: { duplicate: duplicates, invalid, overCap },
      gate,
      note: targetMet
        ? (positive ? "CLV 95% interval is above zero on the sharp-feed sample." : "CLV 95% interval is not above zero on the sharp-feed sample.")
        : `Sample ${n}/${targetGames} sharp-feed games. Keep collecting closing lines from sportsdata-sharp-feed.`
    };
  }

  return Object.freeze({
    SHARP_CLV_TARGET_GAMES, SHARP_CLV_SOURCE,
    evaluateSharpClv, sideClvPct, impliedProb, noVigTwoWay, noVigThreeWay
  });
});
