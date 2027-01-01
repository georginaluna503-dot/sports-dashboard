// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * prop-correlations.js — Empirical Prop Correlations (UMD)
 *
 * Developer Notes:
 * - Estimates pairwise correlation between prop markets from real player game
 *   logs (ratingStore.playerStats keyedVals, with props.recentVals fallback).
 * - Correlations are shrunk toward zero with a pseudo-count and clamped to
 *   [-0.95, 0.95]. Sparse pairs are reported with small n, never hidden.
 * - correlationMatrix() returns a symmetric matrix, PSD-projected through
 *   EngineBettingMath.projectCorrelationToPSD when available.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./betting-math.js"), require("./stats-utils.js"));
  else root.PropCorrelations = factory(root.EngineBettingMath, root.StatsUtils);
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(_BM, _SU) {
  "use strict";
  if (!_SU || typeof _SU.finite !== "function") throw new Error("prop-correlations.js requires stats-utils.js");

  const DEFAULT_MIN_OVERLAP = 5;
  const DEFAULT_SHRINK = 10;

  function normMarket(v) { return String(v ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""); }
  function pairKey(a, b) {
    const x = normMarket(a), y = normMarket(b);
    return x <= y ? `${x}|${y}` : `${y}|${x}`;
  }
  const finite = _SU.finite;
  /** @returns {Array<[string, any]>} */
  function entriesOf(v) {
    if (!v) return [];
    if (v instanceof Map) return [...v.entries()].map(([k, val]) => /** @type {[string, any]} */ ([String(k), val]));
    if (Array.isArray(v)) return v.map((x, i) => /** @type {[string, any]} */ ([String(i), x]));
    if (typeof v === "object") return Object.entries(v).map(([k, val]) => /** @type {[string, any]} */ ([k, val]));
    return [];
  }
  function overlapPairs(mapA, mapB, minOverlap) {
    const a = new Map();
    for (const [k, v] of entriesOf(mapA)) {
      const fv = finite(v);
      if (fv !== null) a.set(String(k), fv);
    }
    const xs = [], ys = [];
    for (const [k, vb] of entriesOf(mapB)) {
      if (vb === null || vb === undefined) continue;
      const ka = String(k);
      if (!a.has(ka)) continue;
      const na = a.get(ka), nb = finite(vb);
      if (nb === null) continue;
      xs.push(na); ys.push(nb);
    }
    if (xs.length < minOverlap) return null;
    return { xs, ys, n: xs.length };
  }
  function pearson(xs, ys) {
    const n = xs.length;
    if (n < 3) return null;
    let mx = 0, my = 0;
    for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
    mx /= n; my /= n;
    let num = 0, dx = 0, dy = 0;
    for (let i = 0; i < n; i++) {
      const a = xs[i] - mx, b = ys[i] - my;
      num += a * b; dx += a * a; dy += b * b;
    }
    if (dx <= 1e-12 || dy <= 1e-12) return null;
    return Math.max(-0.95, Math.min(0.95, num / Math.sqrt(dx * dy)));
  }

  // pools: Map pairKey -> {a,b, weightedR, weight, n, samples, playersSet}
  function addPair(pool, a, b, r, n, playerKey, sport) {
    const key = `${String(sport || "unknown").toLowerCase()}|${pairKey(a, b)}`;
    const ma = normMarket(a), mb = normMarket(b);
    const [first, second] = ma <= mb ? [ma, mb] : [mb, ma];
    if (!pool.has(key)) pool.set(key, { a: first, b: second, weightedR: 0, weight: 0, n: 0, samples: 0, players: new Set(), rs: [] });
    const p = pool.get(key);
    const w = Math.max(1, n - 2);
    p.weightedR += r * w;
    p.weight += w;
    p.n += n;
    p.samples++;
    p.rs.push(r);
    if (playerKey) p.players.add(String(playerKey));
  }
  function poolToPairs(pool, shrink, minOverlap, source) {
    const pairs = [];
    for (const p of pool.values()) {
      const rawR = p.weight > 0 ? p.weightedR / p.weight : 0;
      // Shrink on total overlapping game observations (not segment/player count).
      const overlapTotal = p.n;
      const segments = p.samples;
      const shrunk = rawR * (overlapTotal / (overlapTotal + shrink));
      const meanN = overlapTotal / Math.max(1, segments);
      pairs.push({
        a: p.a, b: p.b, r: Number(shrunk.toFixed(4)), rawR: Number(rawR.toFixed(4)),
        n: overlapTotal, samples: segments, meanOverlap: Number(meanN.toFixed(1)), players: p.players.size,
        shrink: Number((overlapTotal / (overlapTotal + shrink)).toFixed(3)), source,
        sparse: overlapTotal < 10 || meanN < Math.max(5, minOverlap)
      });
    }
    pairs.sort((x, y) => Math.abs(y.r) - Math.abs(x.r) || y.n - x.n);
    return pairs;
  }

  function estimateFromPlayerStats(playerStats, opts = {}) {
    const minOverlap = Math.max(3, Math.floor(finite(opts.minOverlap) ?? DEFAULT_MIN_OVERLAP));
    const shrink = Math.max(0, finite(opts.shrink) ?? DEFAULT_SHRINK);
    const pool = new Map();
    const src = (playerStats && typeof playerStats === "object" && !(playerStats instanceof Map) && playerStats.stats && typeof playerStats.stats === "object" && !Array.isArray(playerStats.stats))
      ? playerStats.stats
      : playerStats;
    const players = entriesOf(src);
    let usedPlayers = 0;
    for (const [pKey, pl] of players) {
      const sport = String(pKey).includes("|") ? String(pKey).split("|")[0] : "unknown";
      const stats = pl && pl.stats ? pl.stats : pl;
      const sEntries = entriesOf(stats);
      const marketSeries = [];
      for (const [market, st] of sEntries) {
        if (!st || typeof st !== "object") continue;
        const series = st.keyedVals ?? st.keyedValues ?? st.byGame ?? null;
        const vals = entriesOf(series).filter(([k, v]) => String(k).length > 0 && finite(v) !== null);
        if (vals.length >= minOverlap) marketSeries.push({ market, series });
      }
      if (marketSeries.length < 2) continue;
      usedPlayers++;
      for (let i = 0; i < marketSeries.length; i++) {
        for (let j = i + 1; j < marketSeries.length; j++) {
          const A = marketSeries[i], B = marketSeries[j];
          if (normMarket(A.market) === normMarket(B.market)) continue;
          const ov = overlapPairs(A.series, B.series, minOverlap);
          if (!ov) continue;
          const r = pearson(ov.xs, ov.ys);
          if (r === null) continue;
          addPair(pool, A.market, B.market, r, ov.n, pKey, sport);
        }
      }
    }
    const pairs = poolToPairs(pool, shrink, minOverlap, "playerStats");
    return { pairs, byPair: toByPair(pairs), pairsCount: pairs.length, usedPlayers, minOverlap, shrink, source: "playerStats" };
  }

  function estimateFromProps(props, opts = {}) {
    const minOverlap = Math.max(3, Math.floor(finite(opts.minOverlap) ?? DEFAULT_MIN_OVERLAP));
    const shrink = Math.max(0, finite(opts.shrink) ?? DEFAULT_SHRINK);
    const pool = new Map();
    const byPlayer = new Map();
    for (const p of (Array.isArray(props) ? props : [])) {
      if (!p || typeof p !== "object") continue;
      const player = String(p.player || p.playerName || p.name || "").trim().toLowerCase();
      const sport = String(p.sport || "unknown").toLowerCase();
      const market = p.market || p.statType || p.propType || "";
      if (!player || !market) continue;
      const recent = Array.isArray(p.recentVals) ? p.recentVals : (Array.isArray(p.recentValues) ? p.recentValues : null);
      if (!recent || recent.length < minOverlap) continue;
      const playerKey = `${sport}|${player}`;
      if (!byPlayer.has(playerKey)) byPlayer.set(playerKey, new Map());
      const map = byPlayer.get(playerKey);
      const key = normMarket(market);
      if (!map.has(key)) map.set(key, { market: String(market), series: [...recent] });
      else if (recent.length > map.get(key).series.length) map.set(key, { market: String(market), series: [...recent] });
    }
    let usedPlayers = 0;
    for (const [playerKey, map] of byPlayer.entries()) {
      const sport = String(playerKey).split("|")[0];
      const list = [...map.values()];
      if (list.length < 2) continue;
      usedPlayers++;
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const xs = [], ys = [];
          const n = Math.min(list[i].series.length, list[j].series.length);
          for (let k = 0; k < n; k++) {
            const a = finite(list[i].series[k]), b = finite(list[j].series[k]);
            if (a === null || b === null) continue;
            xs.push(a); ys.push(b);
          }
          if (xs.length < minOverlap) continue;
          const r = pearson(xs, ys);
          if (r === null) continue;
          addPair(pool, list[i].market, list[j].market, r, xs.length, playerKey, sport);
        }
      }
    }
    const pairs = poolToPairs(pool, shrink, minOverlap, "props.recentVals");
    return { pairs, byPair: toByPair(pairs), pairsCount: pairs.length, usedPlayers, minOverlap, shrink, source: "props.recentVals" };
  }

  function toByPair(pairs) {
    const out = {};
    for (const p of pairs) out[`${p.a}|${p.b}`] = p;
    return out;
  }

  /** @param {any} [args] @param {any} [opts] */
  function estimatePropCorrelations(args = {}, opts = {}) {
    const { playerStats, props } = args || {};
    const fromStats = playerStats ? estimateFromPlayerStats(playerStats, opts) : { pairs: [], byPair: {}, pairsCount: 0, usedPlayers: 0 };
    const fromProps = Array.isArray(props) && props.length ? estimateFromProps(props, opts) : { pairs: [], byPair: {}, pairsCount: 0, usedPlayers: 0 };
    const merged = new Map();
    for (const p of fromStats.pairs) merged.set(`${p.a}|${p.b}`, p);
    for (const p of fromProps.pairs) {
      const k = `${p.a}|${p.b}`;
      if (merged.has(k)) {
        const existing = merged.get(k);
        // Blend independent-ish evidence with sample-weighted average, marked as combined.
        const n = existing.n + p.n;
        const r = n > 0 ? (existing.r * existing.n + p.r * p.n) / n : existing.r;
        merged.set(k, { ...existing, r: Number(r.toFixed(4)), n, sources: [existing.source, p.source] });
      } else merged.set(k, p);
    }
    const pairs = [...merged.values()].sort((x, y) => Math.abs(y.r) - Math.abs(x.r) || y.n - x.n);
    return {
      schema: "prop-correlations-v1",
      generatedAt: Date.now(),
      method: `pearson shrunk n/(n+${Math.max(0, finite(opts.shrink) ?? DEFAULT_SHRINK)})`,
      pairs, byPair: toByPair(pairs), pairsCount: pairs.length,
      sources: {
        playerStats: { pairs: fromStats.pairsCount, players: fromStats.usedPlayers || 0 },
        props: { pairs: fromProps.pairsCount, players: fromProps.usedPlayers || 0 }
      },
      minOverlap: Math.max(3, Math.floor(finite(opts.minOverlap) ?? DEFAULT_MIN_OVERLAP)),
      totalPairs: pairs.length
    };
  }

  function getPairCorrelation(table, marketA, marketB, fallback = 0) {
    if (!table || !marketA || !marketB) return fallback;
    const key = pairKey(marketA, marketB);
    const map = table.byPair || {};
    if (map[key]) return map[key].r;
    if (Array.isArray(table.pairs)) {
      const hit = table.pairs.find(p => `${p.a}|${p.b}` === key);
      if (hit) return hit.r;
    }
    return fallback;
  }

  /**
   * Generic cross-market empirical correlation for same-game legs (props,
   * spreads, totals, team totals). Uses explicit seriesForLeg, playerStats
   * keyedVals, or teamStats/teamEfficiency keyedVals, then shrinks toward the
   * structural prior with n / (n + kappa).
   */
  function estimateCrossMarketCorrelation(a, b, deps = {}) {
    const priorRaw = finite(deps.structuralPrior ?? deps.priorRho);
    const prior = priorRaw === null ? 0 : Math.max(-0.95, Math.min(0.95, priorRaw));
    const minShared = Math.max(3, Math.floor(finite(deps.minSharedGames ?? deps.minOverlap) ?? DEFAULT_MIN_OVERLAP));
    const kappaRaw = finite(deps.shrinkageK ?? deps.shrink);
    const kappa = Math.max(0, kappaRaw === null ? DEFAULT_SHRINK : kappaRaw);
    const fallback = (nShared, source) => ({ rho: prior, empirical: false, nShared, source, rawRho: null });
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return fallback(0, "invalid_legs");
    const seriesFor = typeof deps.seriesForLeg === "function" ? deps.seriesForLeg : null;
    let seriesA = seriesFor ? seriesFor(a) : null;
    let seriesB = seriesFor ? seriesFor(b) : null;
    const ratingStore = deps.ratingStore || null;
    const normKey = (v) => String(v ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_");
    if ((!seriesA || !seriesB) && ratingStore?.playerStats) {
      const lookupPlayer = (leg) => {
        if (!leg.player) return null;
        const sport = String(leg.sport || "other").toLowerCase();
        const pk = typeof deps.canonicalPlayerKey === "function" ? deps.canonicalPlayerKey(leg.player) : normKey(leg.player);
        const ent = ratingStore.playerStats.get(`${sport}|${pk}`) || ratingStore.playerStats.get(pk);
        const rawMk = leg.market || leg.stat || leg.statType || "";
        const mk = typeof deps.normalizePlayerStatKey === "function" ? deps.normalizePlayerStatKey(rawMk, sport) : normKey(rawMk);
        const st = ent?.stats?.[mk] || ent?.stats?.[rawMk] || null;
        return st?.keyedVals || st?.keyedValues || st?.byGame || null;
      };
      if (!seriesA) seriesA = lookupPlayer(a);
      if (!seriesB) seriesB = lookupPlayer(b);
    }
    if ((!seriesA || !seriesB) && ratingStore) {
      const lookupTeam = (leg) => {
        if (!leg.team || leg.player) return null;
        const sport = String(leg.sport || "other").toLowerCase();
        const tk = typeof deps.canonicalTeamKey === "function" ? deps.canonicalTeamKey(leg.team) : normKey(leg.team);
        const rawMk = leg.market || leg.stat || leg.statType || "";
        const mk = normKey(rawMk);
        for (const map of [ratingStore.teamStats, ratingStore.teamEfficiency]) {
          if (!map || typeof map.get !== "function") continue;
          const ent = map.get(`${sport}|${tk}`) || map.get(tk);
          const series = ent?.keyedVals?.[mk] || ent?.keyedVals?.[rawMk] || ent?.series?.[mk] || null;
          if (series) return series;
        }
        return null;
      };
      if (!seriesA) seriesA = lookupTeam(a);
      if (!seriesB) seriesB = lookupTeam(b);
    }
    if (!seriesA || !seriesB) return fallback(0, "no_series");
    const ov = overlapPairs(seriesA, seriesB, minShared);
    if (!ov) return fallback(0, "insufficient_overlap");
    const r = pearson(ov.xs, ov.ys);
    if (r === null) return fallback(ov.n, "degenerate_variance");
    const w = ov.n / (ov.n + kappa);
    return {
      rho: Math.max(-0.95, Math.min(0.95, w * r + (1 - w) * prior)),
      empirical: true, nShared: ov.n, rawRho: r, source: "keyedVals"
    };
  }

  function createCrossMarketCorrelationResolver(deps = {}) {
    return (a, b, opts = {}) => estimateCrossMarketCorrelation(a, b, { ...deps, ...opts });
  }

  function correlationMatrix(markets, table, opts = {}) {
    const list = (Array.isArray(markets) ? markets : []).map(m => normMarket(m)).filter(Boolean);
    const unique = [...new Set(list)];
    const n = unique.length;
    const defaultR = finite(opts.defaultR) ?? 0;
    const matrix = Array.from({ length: n }, () => new Array(n).fill(0));
    for (let i = 0; i < n; i++) {
      matrix[i][i] = 1;
      for (let j = i + 1; j < n; j++) {
        const r = table ? getPairCorrelation(table, unique[i], unique[j], defaultR) : defaultR;
        matrix[i][j] = r; matrix[j][i] = r;
      }
    }
    let projected = false, minEigBefore = null;
    if (n > 0 && _BM && typeof _BM.projectCorrelationToPSD === "function") {
      try {
        const res = _BM.projectCorrelationToPSD(matrix);
        if (res && Array.isArray(res.matrix)) {
          projected = Boolean(res.projected);
          minEigBefore = finite(res.minEigBefore);
          return { markets: unique, matrix: res.matrix, projected, minEigBefore };
        }
      } catch (_) {}
    }
    return { markets: unique, matrix, projected, minEigBefore };
  }

  return Object.freeze({
    estimateFromPlayerStats, estimateFromProps, estimatePropCorrelations,
    estimateCrossMarketCorrelation, createCrossMarketCorrelationResolver,
    getPairCorrelation, correlationMatrix, pairKey, normMarket
  });
});
