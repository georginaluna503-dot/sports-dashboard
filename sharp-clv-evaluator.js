// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sharp-clv-evaluator.js — Sharp-feed CLV sample evaluator (UMD)
 *
 * One row shape (built from /v1/sharp-feed events plus the chosen side):
 *   {
 *     eventKey: "pinnacle:77",
 *     startMs: 1796000000000,            // optional sort time
 *     side: "home" | "away" | "draw",
 *     opening: { homeMl, awayMl, drawMl },  // price taken (feed opening)
 *     closing: { homeMl, awayMl, drawMl }   // sharp closing line
 *   }
 *
 * CLV is the closing no-vig probability minus the no-vig probability at the
 * price taken, in percentage points. Runs in quant-worker.js for the
 * 7,500-game sample. Duplicate event keys, missing lines, and games past
 * the cap are dropped.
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

  function oddNum(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) && Math.abs(n) >= 100 && Math.abs(n) <= 1000000 ? n : null;
  }

  function impliedProb(ml) {
    const a = oddNum(ml);
    if (a === null) return null;
    return a > 0 ? 100 / (a + 100) : Math.abs(a) / (Math.abs(a) + 100);
  }

  function noVigProbs(line, needsDraw) {
    if (!line || typeof line !== "object") return null;
    const pA = impliedProb(line.awayMl), pH = impliedProb(line.homeMl);
    const pD = needsDraw ? impliedProb(line.drawMl) : null;
    if (pA === null || pH === null || (needsDraw && pD === null)) return null;
    const sum = pA + pH + (pD === null ? 0 : pD);
    if (!(sum > 0)) return null;
    return { away: pA / sum, home: pH / sum, draw: pD === null ? null : pD / sum };
  }

  function normalizeRow(row) {
    if (!row || typeof row !== "object") return null;
    const eventKey = String(row.eventKey || "").trim();
    const side = String(row.side || "").trim().toLowerCase();
    if (!eventKey || !SIDES.includes(side)) return null;
    const hasDrawOpen = oddNum(row.opening && row.opening.drawMl) !== null;
    const hasDrawClose = oddNum(row.closing && row.closing.drawMl) !== null;
    if (hasDrawOpen !== hasDrawClose) return null;
    const open = noVigProbs(row.opening, hasDrawOpen);
    const close = noVigProbs(row.closing, hasDrawClose);
    if (!open || !close) return null;
    const openP = open[side], closeP = close[side];
    if (openP === null || closeP === null) return null;
    const clv = (closeP - openP) * 100;
    if (!Number.isFinite(clv) || clv <= -100 || clv >= 100) return null;
    const tsRaw = Number(row.startMs);
    return { eventKey, ts: Number.isFinite(tsRaw) ? tsRaw : 0, clv };
  }

  function roundOrNull(v, digits = 6) {
    return v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(digits));
  }

  /**
   * @param {any[]} rows
   * @param {{ targetGames?: number }} [opts]
   */
  function evaluateSharpClv(rows, opts = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const targetRaw = Number(opts.targetGames);
    const targetGames = Math.max(1, Math.floor(Number.isFinite(targetRaw) && targetRaw > 0 ? targetRaw : SHARP_CLV_TARGET_GAMES));
    const entries = [];
    let invalid = 0;
    list.forEach((row, idx) => {
      const norm = normalizeRow(row);
      if (!norm) { invalid++; return; }
      entries.push({ ...norm, idx });
    });
    entries.sort((a, b) => (a.ts - b.ts) || (a.idx - b.idx));

    const seen = new Set();
    const values = [];
    let duplicates = 0, overCap = 0;
    for (const entry of entries) {
      if (seen.has(entry.eventKey)) { duplicates++; continue; }
      seen.add(entry.eventKey);
      if (values.length >= targetGames) { overCap++; continue; }
      values.push(entry.clv);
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
    evaluateSharpClv
  });
});
