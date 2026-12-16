/* ═══════════════════════════════════════════════════════════════════════
 * live-edge.js — Live Win Probability Curve & In-Game Edge (UMD)
 *
 * Developer Notes:
 * - Parses ESPN summary winprobability / plays data into a chronological
 *   curve. No synthetic win probabilities are invented: a missing curve stays
 *   empty and the UI reports "no win probability feed".
 * - Computes in-game edge by comparing the latest win probability with the
 *   de-vigged live moneyline price.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./betting-math.js"), require("./stats-utils.js"));
  else root.LiveEdge = factory(root.EngineBettingMath, root.StatsUtils);
})(typeof globalThis !== "undefined" ? globalThis : this, function(_BM, _SU) {
  "use strict";

  const finite = _SU ? _SU.finite : function(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v); return Number.isFinite(n) ? n : null;
  };
  const clampProb = _SU ? _SU.clampProb : function(p) { return Number.isFinite(p) ? Math.min(0.9985, Math.max(0.0015, p)) : 0.5; };
  function validOdds(v) { const n = finite(v); return n !== null && Math.abs(n) >= 100 ? n : null; }
  function normProb(v) {
    const n = finite(v);
    if (n === null) return null;
    const p = n > 1.5 ? n / 100 : n;
    return p >= 0 && p <= 1 ? p : null;
  }
  const implied = (o) => (_SU ? _SU.impliedProb(o) : ((_BM && typeof _BM.impliedProb === "function") ? _BM.impliedProb(o) : (() => { const n = finite(o); if (n === null || n === 0) return null; return n > 0 ? 100 / (n + 100) : Math.abs(n) / (Math.abs(n) + 100); })()));
  const probToAmerican = (p) => (_SU ? _SU.americanFromProb(p) : (() => { const c = clampProb(p); return c >= 0.5 ? Math.round((-100 * c) / (1 - c)) : Math.round((100 * (1 - c)) / c); })());
  function expectedValue(prob, odds) {
    const p = clampProb(prob);
    const o = validOdds(odds);
    if (o === null) return null;
    const dec = _SU ? _SU.decimalFromAmerican(o) : (o > 0 ? 1 + o / 100 : 1 + 100 / Math.abs(o));
    return (p * (dec - 1) - (1 - p)) * 100;
  }

  function extractScore(summary) {
    const comp = summary?.header?.competitions?.[0] || summary?.header?.competition || null;
    const competitors = Array.isArray(comp?.competitors) ? comp.competitors : [];
    let home = null, away = null;
    for (const c of competitors) {
      const score = finite(c?.score);
      if (String(c?.homeAway || "").toLowerCase() === "home") home = { score, abbrev: c?.team?.abbreviation || c?.team?.shortDisplayName || "", name: c?.team?.displayName || "" };
      else if (String(c?.homeAway || "").toLowerCase() === "away") away = { score, abbrev: c?.team?.abbreviation || c?.team?.shortDisplayName || "", name: c?.team?.displayName || "" };
    }
    return { home, away };
  }

  function extractPlayMap(summary) {
    const plays = Array.isArray(summary?.plays) ? summary.plays : [];
    const map = new Map();
    let order = 0;
    for (const p of plays) {
      if (!p || typeof p !== "object") continue;
      const id = p.id ?? p.playId ?? p.sequenceNumber ?? null;
      const period = finite(p?.period?.number ?? p.period);
      const clock = p?.clock?.displayValue ?? p?.clock ?? null;
      const awayScore = finite(p?.awayScore ?? p?.awayTeam?.score);
      const homeScore = finite(p?.homeScore ?? p?.homeTeam?.score);
      const text = String(p?.text || p?.type?.text || "").slice(0, 180);
      const entry = { order: order++, period, clock, awayScore, homeScore, text };
      if (id !== null && id !== undefined) map.set(String(id), entry);
    }
    return map;
  }

  function buildWinProbabilityCurve(summary) {
    const raw = Array.isArray(summary?.winprobability) ? summary.winprobability
      : (Array.isArray(summary?.winProbability) ? summary.winProbability : []);
    const playMap = extractPlayMap(summary);
    const score = extractScore(summary);
    const points = [];
    let nonPlayIndex = 0;
    for (const item of raw) {
      if (!item || typeof item !== "object") continue;
      const homeProb = normProb(item.homeWinPercentage ?? item.homeWinProb ?? item.homeProbability ?? item.probability?.homeWinPercentage);
      if (homeProb === null) continue;
      const tieRaw = normProb(item.tiePercentage ?? item.tieProb ?? item.probability?.tiePercentage);
      const tieProb = tieRaw === null ? 0 : Math.min(0.5, Math.max(0, tieRaw));
      const homeShare = clampProb(tieProb > 0 ? homeProb : homeProb);
      const awayProb = clampProb(1 - homeShare - (tieProb > 0 ? tieProb : 0));
      const playId = item.playId ?? item.playID ?? null;
      const play = playId !== null && playId !== undefined ? playMap.get(String(playId)) : null;
      const order = play ? play.order : (100000 + nonPlayIndex++);
      const secondsLeft = finite(item.secondsLeft);
      points.push({
        order,
        playId: playId === null || playId === undefined ? null : String(playId),
        period: play?.period ?? finite(item.period?.number ?? item.period),
        clock: play?.clock ?? (item.clock?.displayValue ?? item.clock ?? (secondsLeft !== null ? `${Math.floor(secondsLeft / 60)}:${String(Math.floor(secondsLeft % 60)).padStart(2, "0")}` : "")),
        awayScore: play?.awayScore ?? finite(item.awayScore) ?? (points.length === 0 ? score.away?.score ?? null : points[points.length - 1].awayScore),
        homeScore: play?.homeScore ?? finite(item.homeScore) ?? (points.length === 0 ? score.home?.score ?? null : points[points.length - 1].homeScore),
        homeWinProb: Number(homeShare.toFixed(4)),
        awayWinProb: Number(awayProb.toFixed(4)),
        tieProb: Number(tieProb.toFixed(4)),
        text: play?.text || String(item.text || "")
      });
    }
    points.sort((a, b) => a.order - b.order);
    // De-duplicate by playId keeping the last point for the same play.
    const dedup = [];
    for (const pt of points) {
      if (dedup.length && pt.playId && dedup[dedup.length - 1].playId === pt.playId) dedup[dedup.length - 1] = pt;
      else dedup.push(pt);
    }
    // Some ESPN feeds list winprobability newest-first without plays; detect and flip.
    if (!playMap.size && dedup.length >= 2 && dedup[0].playId && dedup[dedup.length - 1].playId) {
      const a = Number(dedup[0].playId), b = Number(dedup[dedup.length - 1].playId);
      if (Number.isFinite(a) && Number.isFinite(b) && a > b) dedup.reverse();
    }
    const curve = dedup.map(({ order, ...pt }, idx) => ({ ...pt, index: idx }));
    const latest = curve.length ? curve[curve.length - 1] : null;
    return {
      curve,
      count: curve.length,
      latest,
      score,
      source: curve.length ? "ESPN winprobability" : "none",
      hasCurve: curve.length > 0
    };
  }

  function parseWinProbability(summary) {
    return buildWinProbabilityCurve(summary);
  }

  function extractLiveMarket(game, nowMs = Date.now(), maxAgeMs = 120000) {
    if (!game || typeof game !== "object") return { homeMl: null, awayMl: null, drawMl: null, book: null, sourceQuoteAt: null, quoteAgeMs: null, stale: true, impliedHome: null, impliedAway: null, noVigHome: null };
    const now = finite(nowMs) ?? Date.now();
    const maxAge = Math.max(1000, finite(maxAgeMs) ?? 120000);
    const books = Array.isArray(game.allOdds) ? game.allOdds.filter(b => b && typeof b === "object") : [];
    const candidates = [];
    const pushCand = (bk, bookName) => {
      const homeMl = validOdds(bk.homeMl ?? bk.homeOdds);
      const awayMl = validOdds(bk.awayMl ?? bk.awayOdds);
      if (homeMl === null || awayMl === null) return;
      const tsRaw = bk.sourceQuoteAt ?? bk.quoteTs ?? bk.providerTimestamp ?? null;
      const ts = typeof tsRaw === "number" ? (tsRaw < 1e12 ? tsRaw * 1000 : tsRaw)
        : (tsRaw ? (Number.isFinite(Number(tsRaw)) && String(tsRaw).length >= 10 ? Number(tsRaw) * (Number(tsRaw) < 1e12 ? 1000 : 1) : Date.parse(String(tsRaw))) : null);
      candidates.push({ homeMl, awayMl, drawMl: validOdds(bk.drawMl), book: bookName || bk.providerName || bk.book || "Book", sourceQuoteAt: Number.isFinite(ts) ? ts : null });
    };
    for (const bk of books) pushCand(bk, bk.providerName || bk.book);
    if (!candidates.length) {
      const homeMl = validOdds(game.homeMl), awayMl = validOdds(game.awayMl);
      if (homeMl !== null && awayMl !== null) {
        const tsRaw = game.sourceQuoteAt ?? game.quoteTs ?? null;
        const ts = typeof tsRaw === "number" ? tsRaw : (tsRaw ? Date.parse(String(tsRaw)) : null);
        candidates.push({ homeMl, awayMl, drawMl: validOdds(game.drawMl), book: game.bookName || "Primary", sourceQuoteAt: Number.isFinite(ts) ? ts : null });
      }
    }
    if (!candidates.length) return { homeMl: null, awayMl: null, drawMl: null, book: null, sourceQuoteAt: null, quoteAgeMs: null, stale: true, impliedHome: null, impliedAway: null, noVigHome: null };
    // Prefer a fresh pair; otherwise keep the newest pair so the UI can label it stale.
    const annotate = (c) => {
      const quoteAgeMs = c.sourceQuoteAt ? Math.max(0, now - c.sourceQuoteAt) : null;
      return { ...c, quoteAgeMs, stale: quoteAgeMs === null || quoteAgeMs > maxAge };
    };
    const fresh = candidates.map(annotate).filter(c => !c.stale);
    const pool = fresh.length ? fresh : candidates.map(annotate);
    // Pick the pair with the best combined price among the pool (line shopping view), tie-break newest.
    pool.sort((a, b) => ((b.homeMl + b.awayMl >= 0 ? 1 : 0) - (a.homeMl + a.awayMl >= 0 ? 1 : 0)) ||
      ((implied(a.homeMl) + implied(a.awayMl)) - (implied(b.homeMl) + implied(b.awayMl))) ||
      ((b.sourceQuoteAt || 0) - (a.sourceQuoteAt || 0)));
    const best = pool[0];
    const [nvAway, nvHome] = _BM && typeof _BM.noVigTwoWay === "function"
      ? _BM.noVigTwoWay(best.awayMl, best.homeMl)
      : (() => {
          const pH = implied(best.homeMl), pA = implied(best.awayMl);
          const s = (pH || 0.5) + (pA || 0.5);
          return [pA / s, pH / s];
        })();
    return {
      homeMl: best.homeMl, awayMl: best.awayMl, drawMl: best.drawMl ?? null, book: best.book,
      sourceQuoteAt: best.sourceQuoteAt, quoteAgeMs: best.quoteAgeMs, stale: best.stale,
      impliedHome: implied(best.homeMl), impliedAway: implied(best.awayMl),
      noVigHome: nvHome, noVigAway: nvAway
    };
  }

  function computeLiveEdge({ homeWinProb = null, awayWinProb = null, homeMl = null, awayMl = null, drawMl = null, sport = "", nowMs = Date.now(), maxAgeMs = 120000, stale = null } = {}) {
    const modelHome = normProb(homeWinProb);
    const modelAwayRaw = normProb(awayWinProb);
    const modelAway = modelAwayRaw !== null ? modelAwayRaw : (modelHome !== null ? clampProb(1 - modelHome) : null);
    const h = validOdds(homeMl), a = validOdds(awayMl), d = validOdds(drawMl);
    const edge = {
      hasModel: modelHome !== null,
      hasMarket: h !== null && a !== null,
      modelHomeProb: modelHome,
      modelAwayProb: modelAway,
      homeMl: h, awayMl: a,
      marketHomeProb: null, marketAwayProb: null, marketDrawProb: null,
      home: { side: "HOME", prob: null, marketProb: null, edgePct: null, evPct: null, odds: h, signal: "NO DATA", americanFair: null },
      away: { side: "AWAY", prob: null, marketProb: null, edgePct: null, evPct: null, odds: a, signal: "NO DATA", americanFair: null },
      bestSide: null, bestEdgePct: null, bestEvPct: null,
      stale: stale === null ? null : Boolean(stale),
      draw: null,
      reason: null
    };
    if (modelHome === null) { edge.reason = "No win probability feed"; return edge; }
    if (h === null || a === null) { edge.reason = "No live moneyline price"; return edge; }
    let probs;
    if (d !== null && String(sport).toLowerCase() === "soccer") {
      probs = _BM && typeof _BM.noVigMultiWay === "function" ? _BM.noVigMultiWay([a, d, h]) : null;
      if (Array.isArray(probs) && probs.length === 3) {
        edge.marketAwayProb = probs[0]; edge.marketDrawProb = probs[1]; edge.marketHomeProb = probs[2];
        edge.draw = { side: "DRAW", odds: d, marketProb: probs[1], evPct: expectedValue(probs[1], d), signal: "INFO" };
      }
    }
    if (edge.marketHomeProb === null) {
      const pair = _BM && typeof _BM.noVigTwoWay === "function" ? _BM.noVigTwoWay(a, h)
        : (() => { const pH = implied(h), pA = implied(a); const s = (pH || 0.5) + (pA || 0.5); return [pA / s, pH / s]; })();
      edge.marketAwayProb = pair[0]; edge.marketHomeProb = pair[1];
    }
    const buildSide = (side, modelP, marketP, odds) => {
      if (modelP === null) return edge[side === "HOME" ? "home" : "away"];
      const edgePct = (modelP - marketP) * 100;
      const evPct = expectedValue(modelP, odds);
      const isStale = edge.stale === true;
      const signal = isStale ? "STALE" : (evPct !== null && evPct >= 2 && edgePct >= 2 ? "VALUE" : (evPct !== null && evPct > 0 ? "LEAN" : "NO EDGE"));
      return {
        side, prob: modelP, marketProb: marketP, edgePct: Number(edgePct.toFixed(2)),
        evPct: evPct === null ? null : Number(evPct.toFixed(2)), odds, signal,
        americanFair: probToAmerican(modelP)
      };
    };
    edge.home = buildSide("HOME", modelHome, edge.marketHomeProb, h);
    edge.away = buildSide("AWAY", modelAway, edge.marketAwayProb, a);
    if (edge.away.side === "AWAY" && edge.away.prob === null) edge.away = { ...edge.away, prob: modelHome !== null ? clampProb(1 - modelHome) : null };
    const ranked = [edge.home, edge.away].filter(s => s.edgePct !== null && s.evPct !== null).sort((x, y) => (y.evPct - x.evPct) || (y.edgePct - x.edgePct));
    if (ranked.length) {
      edge.bestSide = ranked[0].side;
      edge.bestEdgePct = ranked[0].edgePct;
      edge.bestEvPct = ranked[0].evPct;
    }
    return edge;
  }

  function summarizeLiveGame(summary, game, opts = {}) {
    const curveInfo = buildWinProbabilityCurve(summary);
    const market = extractLiveMarket(game, opts.nowMs, opts.maxAgeMs);
    const latest = curveInfo.latest;
    const edge = computeLiveEdge({
      homeWinProb: latest ? latest.homeWinProb : null,
      awayWinProb: latest ? latest.awayWinProb : null,
      homeMl: market.homeMl, awayMl: market.awayMl, drawMl: market.drawMl,
      sport: game?.sport || "", nowMs: opts.nowMs, maxAgeMs: opts.maxAgeMs, stale: market.stale
    });
    return {
      schema: "live-edge-summary-v1",
      gameId: game?.id !== undefined && game?.id !== null ? String(game.id) : null,
      generatedAt: Date.now(),
      curve: curveInfo.curve,
      curveCount: curveInfo.count,
      hasCurve: curveInfo.hasCurve,
      latest: latest ? {
        homeWinProb: latest.homeWinProb, awayWinProb: latest.awayWinProb,
        period: latest.period, clock: latest.clock, homeScore: latest.homeScore, awayScore: latest.awayScore,
        text: latest.text
      } : null,
      market,
      edge,
      source: curveInfo.source
    };
  }

  return Object.freeze({
    buildWinProbabilityCurve,
    parseWinProbability,
    extractLiveMarket,
    computeLiveEdge,
    summarizeLiveGame,
    expectedValue,
    probToAmerican
  });
});
