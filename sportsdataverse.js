// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdataverse.js — Sportsdataverse Python Worker client (UMD)
 *
 * Reads modeling snapshots from sportsdataverse-py (retail ESPN open/close
 * lines stored in D1), clears the Worker tables, fills missing dashboard
 * odds from D1, and scores retail closing-line value (CLV) on frozen pregame
 * closing lines. Evidence gate stays NO PROVEN EDGE.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./stats-utils.js"), require("./sharp-feed.js"));
  } else {
    root.SportsDataverse = factory(root.StatsUtils, root.SharpFeed);
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(SU, SharpFeed) {
  "use strict";

  const SOURCE = "sportsdataverse-py (ESPN retail open/close)";
  const TARGET_GAMES = 7500;
  const SNAPSHOT_MAX_AGE_MS = 10 * 60 * 1000;
  const EDGE_GATE = "NO PROVEN EDGE";
  const SIDES = ["home", "away", "draw"];

  function finiteNum(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function oddsNum(v) {
    const n = finiteNum(v);
    return n !== null && Math.abs(n) >= 100 && Math.abs(n) <= 1_000_000 ? n : null;
  }
  function impliedProb(ml) {
    const a = oddsNum(ml);
    if (a === null) return null;
    return a > 0 ? 100 / (a + 100) : Math.abs(a) / (Math.abs(a) + 100);
  }
  function noVigProbs(line) {
    if (!line || typeof line !== "object") return null;
    const hRaw = line.homeMl !== undefined ? line.homeMl : line.home;
    const aRaw = line.awayMl !== undefined ? line.awayMl : line.away;
    const dRaw = line.drawMl !== undefined ? line.drawMl : line.draw;
    const h = oddsNum(hRaw), a = oddsNum(aRaw);
    if (h === null || a === null) return null;
    const hasDraw = dRaw !== null && dRaw !== undefined && dRaw !== "";
    const d = hasDraw ? oddsNum(dRaw) : null;
    if (hasDraw && d === null) return null;
    const ph = impliedProb(h), pa = impliedProb(a), pd = d === null ? 0 : impliedProb(d);
    const sum = ph + pa + pd;
    if (!(sum > 0)) return null;
    return { home: ph / sum, away: pa / sum, draw: d === null ? null : pd / sum };
  }
  function roundOrNull(v, digits = 4) {
    const n = finiteNum(v);
    return n === null ? null : Number(n.toFixed(digits));
  }
  function meanOf(values) {
    if (!values.length) return null;
    return values.reduce((sum, v) => sum + v, 0) / values.length;
  }

  function cleanBase(base) {
    const raw = String(base || "").trim();
    if (!raw) return "";
    let cleaned = raw.replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(cleaned) && !cleaned.startsWith("/") && !cleaned.startsWith("./")) {
      throw new Error("Sportsdataverse URL must start with http(s)://");
    }
    cleaned = cleaned.replace(/\/v1\/(modeling-data|edge|clear|health|snapshot\.json|ticks)$/i, "");
    cleaned = cleaned.replace(/\/(?:api\/)?snapshot\.json$|\/api\/snapshot$/i, "");
    cleaned = cleaned.replace(/\/v1$/i, "");
    return cleaned;
  }
  function buildSnapshotUrl(base) {
    const root = cleanBase(base);
    return root ? `${root}/api/snapshot` : "";
  }
  function buildModelingDataUrl(base, params = {}) {
    const root = cleanBase(base);
    if (!root) return "";
    const parts = [];
    const league = String(params.league || "").trim();
    if (league) parts.push(`league=${encodeURIComponent(league)}`);
    const limitRaw = finiteNum(params.limit);
    if (limitRaw !== null) parts.push(`limit=${Math.max(1, Math.min(5000, Math.round(limitRaw)))}`);
    return `${root}/v1/modeling-data${parts.length ? `?${parts.join("&")}` : ""}`;
  }
  function buildClearUrl(base) {
    const root = cleanBase(base);
    return root ? `${root}/v1/clear` : "";
  }
  function timeoutConfig(rawMs, fallback) {
    const n = finiteNum(rawMs);
    return Math.max(2000, Math.min(15000, n === null ? fallback : n));
  }
  function snapshotGeneratedMs(payload) {
    const raw = payload && (payload.generatedAt ?? payload.generated_at ?? payload.time ?? payload.generated);
    const n = finiteNum(raw);
    if (n !== null) return n < 1e12 ? n * 1000 : n;
    if (typeof raw === "string" && raw.trim()) { const ms = Date.parse(raw); return Number.isFinite(ms) ? ms : null; }
    return null;
  }
  function isSnapshotStale(payload, nowMs = Date.now(), maxAgeMs = SNAPSHOT_MAX_AGE_MS) {
    if (!payload || typeof payload !== "object") return true;
    const generated = snapshotGeneratedMs(payload);
    if (generated === null) return false;
    const maxAge = finiteNum(maxAgeMs);
    const limit = maxAge !== null && maxAge >= 0 ? maxAge : SNAPSHOT_MAX_AGE_MS;
    return nowMs - generated > limit;
  }

  async function fetchOneModelingData(url, options, fetchImpl, timeoutMs) {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort("timeout"), timeoutMs) : null;
    try {
      const init = { method: "GET", headers: { accept: "application/json" }, cache: "no-store" };
      if (ctrl) init.signal = ctrl.signal;
      const res = await fetchImpl(url, init);
      if (!res || !res.ok) throw new Error(`Sportsdataverse feed HTTP ${res ? res.status : "error"}`);
      let json;
      try { json = await res.json(); } catch (_) { throw new Error("Sportsdataverse feed returned non-JSON"); }
      if (!json || typeof json !== "object" || !Array.isArray(json.games)) {
        throw new Error("Sportsdataverse feed returned an invalid payload");
      }
      const snapshotUsed = /\/(?:api\/snapshot|(?:v1\/)?snapshot\.json)(?:\?|$)/i.test(url);
      const nowMs = finiteNum(options && options.nowMs) ?? Date.now();
      if (snapshotUsed && isSnapshotStale(json, nowMs, options && options.snapshotMaxAgeMs)) {
        throw new Error(`Sportsdataverse snapshot stale (>${Math.round((finiteNum(options && options.snapshotMaxAgeMs) ?? SNAPSHOT_MAX_AGE_MS) / 60000)}m)`);
      }
      return { ...json, fetchedAt: Date.now(), sourceUrl: url, snapshotUsed };
    } catch (err) {
      if (err && err.name === "AbortError") throw new Error(`Sportsdataverse feed timeout after ${timeoutMs}ms`);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function fetchModelingData(options = {}) {
    const params = {
      limit: options.limit !== undefined ? options.limit : 500,
      league: options.league
    };
    const roots = [];
    for (const candidate of [options.url || options.baseUrl, options.fallbackUrl || options.fallbackBaseUrl]) {
      const root = cleanBase(candidate);
      if (root && !roots.includes(root)) roots.push(root);
    }
    if (!roots.length) throw new Error("Sportsdataverse URL is empty");
    const fetchImpl = options.fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (typeof fetchImpl !== "function") throw new Error("fetch is unavailable");
    const timeoutMs = timeoutConfig(options.timeoutMs, 6000);
    const preferSnapshot = options.preferSnapshot !== false;
    const rootErrors = [];
    for (let rootIndex = 0; rootIndex < roots.length; rootIndex++) {
      const root = roots[rootIndex];
      const urls = [];
      if (preferSnapshot) urls.push(buildSnapshotUrl(root));
      const legacyUrl = buildModelingDataUrl(root, params);
      if (legacyUrl && !urls.includes(legacyUrl)) urls.push(legacyUrl);
      let rootError = null;
      for (const url of urls) {
        try {
          const payload = await fetchOneModelingData(url, options, fetchImpl, timeoutMs);
          return rootIndex > 0 ? { ...payload, fallbackUsed: true } : payload;
        } catch (err) {
          if (!rootError) rootError = err;
        }
      }
      rootErrors.push(rootError || new Error("Sportsdataverse feed unavailable"));
    }
    if (rootErrors.length === 1) throw rootErrors[0];
    throw new Error(`${rootErrors[0].message}; fallback: ${rootErrors[rootErrors.length - 1].message}`);
  }

  async function clearDatabase(options = {}) {
    const url = buildClearUrl(options.url || options.baseUrl);
    if (!url) throw new Error("Sportsdataverse URL is empty");
    const token = String(options.token || "").trim();
    if (!token) throw new Error("Collector token is empty");
    const fetchImpl = options.fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (typeof fetchImpl !== "function") throw new Error("fetch is unavailable");
    const timeoutMs = timeoutConfig(options.timeoutMs, 8000);
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort("timeout"), timeoutMs) : null;
    try {
      const init = {
        method: "POST",
        headers: { accept: "application/json", "x-collector-token": token },
        cache: "no-store"
      };
      if (ctrl) init.signal = ctrl.signal;
      const res = await fetchImpl(url, init);
      let json = null;
      try { json = await res.json(); } catch (_) { json = null; }
      if (!res || !res.ok) {
        const status = res ? res.status : "error";
        if (status === 503) throw new Error("COLLECTOR_TOKEN is not set in the Worker");
        if (status === 401) throw new Error("Collector token was rejected");
        const detail = json && json.error ? `: ${json.error}` : "";
        throw new Error(`Clear failed HTTP ${status}${detail}`);
      }
      if (!json || json.cleared !== true) throw new Error("Clear returned an invalid payload");
      return json;
    } catch (err) {
      if (err && err.name === "AbortError") throw new Error(`Clear timeout after ${timeoutMs}ms`);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function normalizeLineTick(tick) {
    if (Array.isArray(tick)) {
      const [capturedAt, homeMl, awayMl, drawMl, spread, spreadHomeOdds, spreadAwayOdds, total, overOdds, underOdds] = tick;
      return {
        capturedAt: finiteNum(capturedAt), homeMl: oddsNum(homeMl), awayMl: oddsNum(awayMl), drawMl: oddsNum(drawMl),
        spread: finiteNum(spread), spreadHomeOdds: oddsNum(spreadHomeOdds), spreadAwayOdds: oddsNum(spreadAwayOdds),
        total: finiteNum(total), overOdds: oddsNum(overOdds), underOdds: oddsNum(underOdds)
      };
    }
    if (!tick || typeof tick !== "object") return null;
    const market = tick.market && typeof tick.market === "object" ? tick.market : tick;
    const ml = market.moneyline && typeof market.moneyline === "object" ? market.moneyline : market;
    const sp = market.spread && typeof market.spread === "object" ? market.spread : {};
    const tot = market.total && typeof market.total === "object" ? market.total : {};
    return {
      capturedAt: finiteNum(tick.capturedAt), homeMl: oddsNum(ml.home ?? ml.homeMl), awayMl: oddsNum(ml.away ?? ml.awayMl), drawMl: oddsNum(ml.draw ?? ml.drawMl),
      spread: finiteNum(sp.line ?? market.spread), spreadHomeOdds: oddsNum(sp.homeOdds ?? market.spreadHomeOdds), spreadAwayOdds: oddsNum(sp.awayOdds ?? market.spreadAwayOdds),
      total: finiteNum(tot.line ?? market.total), overOdds: oddsNum(tot.overOdds ?? market.overOdds), underOdds: oddsNum(tot.underOdds ?? market.underOdds)
    };
  }

  function normalizeMarketGame(row) {
    if (!row || typeof row !== "object") return null;
    const gameId = String(row.gameId || "").trim();
    const homeTeam = row.homeTeam && typeof row.homeTeam === "object" ? row.homeTeam : {};
    const awayTeam = row.awayTeam && typeof row.awayTeam === "object" ? row.awayTeam : {};
    const home = String(homeTeam.name || homeTeam.shortName || "").trim();
    const away = String(awayTeam.name || awayTeam.shortName || "").trim();
    const sport = SharpFeed && typeof SharpFeed.normalizeSport === "function"
      ? SharpFeed.normalizeSport(row.sport || "")
      : String(row.sport || "").toLowerCase();
    if (!gameId || !home || !away || !sport) return null;
    const market = row.market && typeof row.market === "object" ? row.market : {};
    const ml = market.moneyline && typeof market.moneyline === "object" ? market.moneyline : {};
    const sp = market.spread && typeof market.spread === "object" ? market.spread : {};
    const tot = market.total && typeof market.total === "object" ? market.total : {};
    return {
      gameId, sport, home, away,
      provider: String(market.provider || ""),
      startMs: finiteNum(row.startMs),
      status: String(row.status || "").toLowerCase(),
      completed: Boolean(row.completed),
      marketFrozen: row.marketFrozen === true,
      capturedAt: finiteNum(row.capturedAt),
      opening: { homeMl: oddsNum(ml.openHome), awayMl: oddsNum(ml.openAway), drawMl: oddsNum(ml.openDraw) },
      closing: { homeMl: oddsNum(ml.home), awayMl: oddsNum(ml.away), drawMl: oddsNum(ml.draw) },
      spread: { line: finiteNum(sp.line), homeOdds: oddsNum(sp.homeOdds), awayOdds: oddsNum(sp.awayOdds) },
      total: { line: finiteNum(tot.line), overOdds: oddsNum(tot.overOdds), underOdds: oddsNum(tot.underOdds) },
      ticks: (Array.isArray(row.ticks) ? row.ticks : []).map(normalizeLineTick).filter(Boolean)
    };
  }

  function rowMatchesGame(row, game) {
    if (!row || !game || !SharpFeed || typeof SharpFeed.matchSharpEventToGame !== "function") return false;
    if (row.startMs === null) return false;
    return SharpFeed.matchSharpEventToGame({ home: row.home, away: row.away, sport: row.sport, startMs: row.startMs }, game);
  }

  // When the dashboard has no odds for a matched game, carry the stored retail
  // line into the normal engine inputs so the game can still be modelled and
  // scored for edge. Existing dashboard odds are never overwritten.
  function hasUsableMlBook(books) {
    return (Array.isArray(books) ? books : []).some(bk => bk && oddsNum(bk.homeMl) !== null && oddsNum(bk.awayMl) !== null);
  }

  function fillOddsFromBenchmark(game, bench, options) {
    const prior = Array.isArray(game.allOdds) ? game.allOdds : [];
    const hasGameMl = oddsNum(game.homeMl) !== null && oddsNum(game.awayMl) !== null;
    if (hasGameMl || hasUsableMlBook(prior)) return false;
    const homeMl = bench.closing.homeMl, awayMl = bench.closing.awayMl;
    if (homeMl === null || awayMl === null) return false;
    const drawMl = bench.closing.drawMl;
    const spreadLine = bench.spread.line, totalLine = bench.total.line;
    const bookLabel = `${bench.provider || "ESPN"} (dataverse)`;
    game.homeMl = homeMl;
    game.awayMl = awayMl;
    if (drawMl !== null) game.drawMl = drawMl;
    if (spreadLine !== null) {
      game.homeSpread = spreadLine;
      if (bench.spread.homeOdds !== null) game.homeSpreadOdds = bench.spread.homeOdds;
      if (bench.spread.awayOdds !== null) game.awaySpreadOdds = bench.spread.awayOdds;
    }
    if (totalLine !== null) {
      game.overUnder = totalLine;
      if (bench.total.overOdds !== null) game.overOdds = bench.total.overOdds;
      if (bench.total.underOdds !== null) game.underOdds = bench.total.underOdds;
    }
    game.allOdds = [{
      providerId: "sportsdataverse", providerName: bookLabel, book: bookLabel,
      source: "sportsdataverse-py", isSynthetic: false, sourceQuoteAt: bench.capturedAt || null,
      homeMl, awayMl, drawMl: drawMl ?? null,
      spread: spreadLine, homeSpreadOdds: bench.spread.homeOdds, awaySpreadOdds: bench.spread.awayOdds,
      overUnder: totalLine, overOdds: bench.total.overOdds, underOdds: bench.total.underOdds
    }];
    game.hasRealMl = true;
    game._dataverseFilled = true;
    game.bookName = bookLabel;
    game.oddsSource = "sportsdataverse-py";
    if (bench.capturedAt !== null) game.sourceQuoteAt = bench.capturedAt;
    if (typeof options.aggregateMultiBookProviders === "function") {
      try { options.aggregateMultiBookProviders(game.allOdds); } catch (_) {}
    }
    return true;
  }

  function applyDataverseBenchmarkToGames(games, payload, options = {}) {
    const list = Array.isArray(games) ? games : [];
    const rawRows = payload && Array.isArray(payload.games) ? payload.games : (Array.isArray(payload) ? payload : []);
    const rows = rawRows.map(normalizeMarketGame).filter(Boolean);
    let matched = 0, filledOdds = 0, tickCount = 0;
    for (const game of list) {
      if (!game) continue;
      const candidates = rows.filter(row => rowMatchesGame(row, game));
      if (!candidates.length) continue;
      const gs = finiteNum(game.startTimestamp);
      const gsMs = gs === null ? null : (gs < 1e12 ? gs * 1000 : gs);
      candidates.sort((a, b) => Math.abs((a.startMs || 0) - (gsMs || 0)) - Math.abs((b.startMs || 0) - (gsMs || 0)));
      const row = candidates[0];
      const bench = {
        gameId: row.gameId, provider: row.provider, capturedAt: row.capturedAt,
        startMs: row.startMs, status: row.status, completed: row.completed, marketFrozen: row.marketFrozen,
        opening: row.opening, closing: row.closing, spread: row.spread, total: row.total,
        lineTicks: row.ticks,
        source: "sportsdataverse-py"
      };
      game.dataverseBenchmark = bench;
      matched++;
      tickCount += row.ticks.length;
      if (fillOddsFromBenchmark(game, bench, options)) filledOdds++;
    }
    return {
      matched, filledOdds, games: rows.length,
      storedGames: finiteNum(payload && payload.count) !== null ? finiteNum(payload.count) : rows.length,
      snapshots: payload && Array.isArray(payload.snapshots) ? payload.snapshots.length : 0,
      tickCount,
      snapshotUsed: Boolean(payload && (payload.snapshotUsed || payload.schema === "sportsdataverse-snapshot-v1")),
      generatedAt: payload && payload.generatedAt ? payload.generatedAt : null
    };
  }

  function sideMapFromPicks(picks) {
    const map = new Map();
    const keep = (id, rawSide) => {
      const side = String(rawSide || "").trim().toLowerCase();
      if (id !== undefined && id !== null && SIDES.includes(side)) map.set(String(id), side);
    };
    if (Array.isArray(picks)) {
      for (const pick of picks) {
        if (pick && typeof pick === "object") keep(pick.id, SharpFeed && typeof SharpFeed.chosenSideOfGame === "function" ? SharpFeed.chosenSideOfGame(pick) : null);
      }
    } else if (picks && typeof picks.get === "function") {
      for (const [id, side] of picks) keep(id, side);
    }
    return map;
  }

  // Only games whose pregame market was frozen by the Worker count as CLV.
  // A live or post snapshot without a frozen pregame close is line movement.
  function buildRetailClvRows(games, picks) {
    const sideById = sideMapFromPicks(picks);
    const rows = [];
    for (const game of Array.isArray(games) ? games : []) {
      const bench = game && game.dataverseBenchmark;
      if (!bench || bench.marketFrozen !== true) continue;
      const open = noVigProbs(bench.opening), close = noVigProbs(bench.closing);
      if (!open || !close) continue;
      if ((open.draw === null) !== (close.draw === null)) continue;
      const side = sideById.get(String(game.id)) || (SharpFeed && typeof SharpFeed.chosenSideOfGame === "function" ? SharpFeed.chosenSideOfGame(game) : null);
      if (!side || !SIDES.includes(side)) continue;
      if (open[side] === null || open[side] === undefined || close[side] === null || close[side] === undefined) continue;
      rows.push({
        eventKey: String(bench.gameId || game.id),
        startMs: bench.startMs,
        side,
        opening: bench.opening,
        closing: bench.closing
      });
    }
    return rows;
  }

  function evaluateRetailClv(rows, opts = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const targetRaw = finiteNum(opts.targetGames);
    const targetGames = Math.max(1, Math.floor(targetRaw !== null && targetRaw > 0 ? targetRaw : TARGET_GAMES));
    const seen = new Set();
    const values = [];
    let invalid = 0, duplicates = 0, overCap = 0;
    for (const row of list) {
      if (!row || typeof row !== "object") { invalid++; continue; }
      const side = String(row.side || "").trim().toLowerCase();
      const open = noVigProbs(row.opening), close = noVigProbs(row.closing);
      if (!SIDES.includes(side) || !open || !close) { invalid++; continue; }
      if ((open.draw === null) !== (close.draw === null)) { invalid++; continue; }
      const openP = open[side], closeP = close[side];
      if (openP === null || openP === undefined || closeP === null || closeP === undefined) { invalid++; continue; }
      const clv = (closeP - openP) * 100;
      if (!Number.isFinite(clv) || clv <= -100 || clv >= 100) { invalid++; continue; }
      const eventKey = String(row.eventKey || "");
      if (eventKey && seen.has(eventKey)) { duplicates++; continue; }
      if (eventKey) seen.add(eventKey);
      if (values.length >= targetGames) { overCap++; continue; }
      values.push(clv);
    }
    const ci = SU && typeof SU.meanCi95 === "function"
      ? SU.meanCi95(values)
      : { n: values.length, mean: meanOf(values), low: null, high: null, sd: null, se: null };
    const n = ci.n;
    const targetMet = n >= targetGames;
    const positive = ci.low !== null && ci.low !== undefined && ci.low > 0;
    const gate = !targetMet ? "SAMPLE_INCOMPLETE" : (positive ? "PASS" : "FAIL");
    return {
      schema: "sportsdataverse-retail-clv-v1",
      source: SOURCE,
      targetGames,
      gamesSeen: list.length,
      n,
      meanPct: roundOrNull(ci.mean, 4),
      ciLowPct: roundOrNull(ci.low, 4),
      ciHighPct: roundOrNull(ci.high, 4),
      sdPct: roundOrNull(ci.sd, 4),
      sePct: roundOrNull(ci.se, 4),
      positive,
      targetMet,
      remaining: Math.max(0, targetGames - n),
      dropped: { duplicate: duplicates, invalid, overCap },
      gate,
      note: targetMet
        ? (positive ? "Retail CLV 95% interval is above zero on the stored ESPN sample." : "Retail CLV 95% interval is not above zero on the stored ESPN sample.")
        : `Sample ${n}/${targetGames} retail games. Snapshots refill every 5 minutes.`,
      evidence: EDGE_GATE
    };
  }

  async function mergeModelingData(games, options = {}) {
    const settings = options.settings || {};
    const setStatus = typeof options.setStatus === "function" ? options.setStatus : () => {};
    if (settings.enableSportsdataverse === false) { setStatus("idle", "Disabled"); return null; }
    const url = String(settings.sportsdataverseUrl || "").trim();
    const fallbackUrl = String(settings.sportsdataverseFallbackUrl || "").trim();
    if (!url && !fallbackUrl) { setStatus("idle", "Not configured · retail CLV off"); return null; }
    if (!Array.isArray(games) || !games.length) { setStatus("idle", "No games to match"); return null; }
    setStatus("syncing", "Fetching compact snapshot...");
    try {
      const timeoutMs = Math.max(2000, Math.min(15000, Number(settings.requestTimeoutMs) || 6500));
      const payload = await fetchModelingData({ url: url || fallbackUrl, fallbackUrl: url ? fallbackUrl : "", timeoutMs, limit: 5000, fetchImpl: options.fetchImpl });
      const stats = applyDataverseBenchmarkToGames(games, payload, { aggregateMultiBookProviders: options.aggregateMultiBookProviders });
      stats.snapshotUsed = Boolean(payload && (payload.snapshotUsed || payload.schema === "sportsdataverse-snapshot-v1"));
      let picks = [];
      if (typeof options.evaluateAllMatchups === "function") {
        try { picks = options.evaluateAllMatchups(games) || []; } catch (_) { picks = []; }
      }
      const retailClv = evaluateRetailClv(buildRetailClvRows(games, picks));
      if (retailClv && typeof options.onClvSample === "function") options.onClvSample(retailClv);
      const n = Number(retailClv.n) || 0;
      const target = Number(retailClv.targetGames) || TARGET_GAMES;
      const detail = `${stats.matched} matched · ${stats.filledOdds} filled odds · retail CLV ${n}/${target}${payload.fallbackUsed ? " · fallback Worker" : ""}${stats.snapshotUsed ? " · snapshot" : ""}`;
      setStatus(stats.games > 0 ? "ok" : "warn", detail);
      if (typeof options.log === "function") {
        const sourceLabel = stats.snapshotUsed ? "snapshot.json" : "modeling data";
        options.log(stats.matched > 0 ? "RES" : "WARN", `Sportsdataverse: ${stats.matched} matched, ${stats.filledOdds} odds filled, ${stats.games} stored rows (${sourceLabel}). Retail CLV sample ${n}/${target}.`, stats.matched > 0 ? undefined : "warn");
      }
      return stats;
    } catch (err) {
      setStatus("warn", "Unavailable · retail CLV off");
      if (typeof options.log === "function") options.log("WARN", `Sportsdataverse feed skipped (${err?.message || err}).`, "warn");
      return null;
    }
  }

  return Object.freeze({
    SOURCE, TARGET_GAMES, EDGE_GATE, SNAPSHOT_MAX_AGE_MS,
    isSnapshotStale, snapshotGeneratedMs,
    buildSnapshotUrl, buildModelingDataUrl, buildClearUrl, fetchModelingData, clearDatabase,
    normalizeLineTick, normalizeMarketGame, applyDataverseBenchmarkToGames, buildRetailClvRows, evaluateRetailClv,
    mergeModelingData
  });
});
