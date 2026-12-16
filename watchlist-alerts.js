/* ═══════════════════════════════════════════════════════════════════════
 * watchlist-alerts.js — Local Watchlist & Alert Rules (UMD)
 *
 * Developer Notes:
 * - Watchlist and alert dedupe live in localStorage only. No account, no
 *   server, no push service. Browser notifications require an explicit user
 *   permission grant from the UI.
 * - Alerts are derived from real feed snapshots vs stored baselines; nothing
 *   is fabricated when a field is missing.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./stats-utils.js"));
  else root.WatchlistAlerts = factory(root.StatsUtils);
})(typeof globalThis !== "undefined" ? globalThis : this, function(SU) {
  "use strict";
  if (!SU || typeof SU.finite !== "function") throw new Error("watchlist-alerts.js requires stats-utils.js");

  const STORAGE_KEY = "sa_watchlist_v1";
  const NOTIFY_KEY = "sa_watchlist_notify_v1";
  const MAX_ENTRIES = 200;
  const MAX_ALERTS = 120;

  const finite = SU.finite;
  function validOdds(v) { const n = finite(v); return n !== null && Math.abs(n) >= 100 ? n : null; }
  function tsOf(v) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) return v < 1e12 ? v * 1000 : v;
    if (typeof v === "string" && v.trim()) {
      const s = v.trim();
      if (/^\d{10,13}$/.test(s)) { const n = Number(s); return n < 1e12 ? n * 1000 : n; }
      const ms = Date.parse(s); return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    return null;
  }
  function defaultStorage() {
    try { if (typeof localStorage !== "undefined" && localStorage) return localStorage; } catch (_) {}
    return null;
  }
  function readJson(storage, key) {
    const ls = storage || defaultStorage();
    if (!ls) return null;
    try { const raw = ls.getItem(key); return raw ? JSON.parse(raw) : null; } catch (_) { return null; }
  }
  function writeJson(storage, key, value) {
    const ls = storage || defaultStorage();
    if (!ls) return false;
    try { ls.setItem(key, JSON.stringify(value)); return true; } catch (_) { return false; }
  }

  function cleanLine(v) { const n = finite(v); return n === null ? null : n; }

  function normalizeEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    const isProp = raw.kind === "prop" || raw.propId !== undefined || (!raw.gameId && (raw.player || raw.playerName));
    const kind = isProp ? "prop" : "game";
    if (kind === "game") {
      const gameId = String(raw.gameId ?? raw.id ?? raw.eventId ?? "").trim();
      if (!gameId) return null;
      const b = raw.baseline && typeof raw.baseline === "object" ? raw.baseline : {};
      return {
        kind: "game", id: gameId, gameId,
        label: String(raw.label || raw.matchup || `${raw.awayTeam || raw.away || "Away"} @ ${raw.homeTeam || raw.home || "Home"}`).trim(),
        sport: String(raw.sport || "").toLowerCase(), league: String(raw.league || "").toUpperCase(),
        addedAt: finite(raw.addedAt) ?? Date.now(),
        baseline: {
          homeMl: validOdds(b.homeMl ?? raw.homeMl), awayMl: validOdds(b.awayMl ?? raw.awayMl), drawMl: validOdds(b.drawMl ?? raw.drawMl),
          spread: cleanLine(b.spread ?? raw.spread), total: cleanLine(b.total ?? raw.total ?? raw.overUnder),
          sourceQuoteAt: tsOf(b.sourceQuoteAt ?? raw.sourceQuoteAt)
        }
      };
    }
    const propIdRaw = raw.propId ?? raw.id ?? raw.propKey ?? null;
    const player = String(raw.player || raw.playerName || raw.name || "").trim();
    const market = String(raw.market || raw.statType || raw.propType || "").trim().toUpperCase();
    const line = cleanLine(raw.line ?? raw.propLine);
    const b = raw.baseline && typeof raw.baseline === "object" ? raw.baseline : {};
    const lineDisplay = String(b.lineDisplay ?? raw.lineDisplay ?? "").trim();
    const propId = String(propIdRaw ?? `${player}|${market}|${line ?? ""}`).trim();
    if (!propId && !player) return null;
    const labelLine = lineDisplay || (line !== null && line !== undefined ? String(line) : "");
    return {
      kind: "prop", id: propId, propId, gameId: raw.gameId !== undefined && raw.gameId !== null ? String(raw.gameId) : null,
      player, market, line: cleanLine(b.line ?? line), lineDisplay: lineDisplay || null, side: String(raw.side || "").toUpperCase(),
      label: String(raw.label || `${player} ${market}${labelLine ? ` ${labelLine}` : ""}`).trim(),
      sport: String(raw.sport || "").toLowerCase(), league: String(raw.league || "").toUpperCase(),
      addedAt: finite(raw.addedAt) ?? Date.now(),
      baseline: {
        line: cleanLine(b.line ?? line), lineDisplay: lineDisplay || null,
        overOdds: validOdds(b.overOdds ?? raw.overOdds ?? raw.oddsOver), underOdds: validOdds(b.underOdds ?? raw.underOdds ?? raw.oddsUnder),
        sourceQuoteAt: tsOf(b.sourceQuoteAt ?? raw.sourceQuoteAt)
      }
    };
  }

  function keyFor(entry) {
    const e = normalizeEntry(entry);
    return e ? `${e.kind}:${e.id}` : null;
  }

  function loadWatchlist(storage) {
    const raw = readJson(storage, STORAGE_KEY);
    const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.entries) ? raw.entries : []);
    const out = [];
    const seen = new Set();
    for (const item of arr) {
      const e = normalizeEntry(item);
      if (!e) continue;
      const k = `${e.kind}:${e.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(e);
      if (out.length >= MAX_ENTRIES) break;
    }
    return out;
  }
  function saveWatchlist(list, storage) {
    const out = [];
    const seen = new Set();
    for (const item of (Array.isArray(list) ? list : [])) {
      const e = normalizeEntry(item);
      if (!e) continue;
      const k = `${e.kind}:${e.id}`;
      if (seen.has(k)) continue;
      seen.add(k); out.push(e);
      if (out.length >= MAX_ENTRIES) break;
    }
    writeJson(storage, STORAGE_KEY, { schema: "sa-watchlist-v1", updatedAt: Date.now(), entries: out });
    return out;
  }
  function toggleWatchlist(entry, storage) {
    const e = normalizeEntry(entry);
    if (!e) return { watchlist: loadWatchlist(storage), added: false, removed: false, key: null, entry: null };
    const key = `${e.kind}:${e.id}`;
    const list = loadWatchlist(storage);
    const idx = list.findIndex(x => `${x.kind}:${x.id}` === key);
    let added = false, removed = false;
    if (idx >= 0) { list.splice(idx, 1); removed = true; }
    else { list.unshift(e); added = true; }
    const watchlist = saveWatchlist(list, storage);
    return { watchlist, added, removed, key, entry: e };
  }
  function isWatched(list, kind, id) {
    const k = `${kind}:${id}`;
    return (Array.isArray(list) ? list : []).some(x => `${x.kind}:${x.id}` === k);
  }

  function snapshotGame(game) {
    if (!game || typeof game !== "object") return null;
    const homeMl = validOdds(game.homeMl ?? game.moneylineHome ?? game.homeOdds);
    const awayMl = validOdds(game.awayMl ?? game.moneylineAway ?? game.awayOdds);
    return normalizeEntry({
      kind: "game", gameId: game.id ?? game.gameId ?? game.eventId,
      label: game.matchup || `${game.awayTeam || game.away || "Away"} @ ${game.homeTeam || game.home || "Home"}`,
      sport: game.sport || game.espnSport, league: game.league || game.espnLeague,
      homeMl, awayMl, drawMl: validOdds(game.drawMl), spread: game.homeSpread ?? game.spread,
      total: game.overUnder ?? game.total, sourceQuoteAt: game.sourceQuoteAt ?? game.quoteTs
    });
  }
  function snapshotProp(prop) {
    if (!prop || typeof prop !== "object") return null;
    return normalizeEntry({
      kind: "prop", propId: prop.id ?? prop.propId ?? prop.propKey,
      gameId: prop.gameId, player: prop.player || prop.playerName, market: prop.market || prop.statType || prop.propType,
      line: prop.line ?? prop.propLine, lineDisplay: prop.lineDisplay ?? null, side: prop.side || prop.sideLean || prop.recommendation,
      sport: prop.sport, league: prop.league, overOdds: prop.overOdds ?? prop.oddsOver, underOdds: prop.underOdds ?? prop.oddsUnder,
      sourceQuoteAt: prop.sourceQuoteAt ?? prop.quoteTs
    });
  }

  function buildAlerts(input = {}) {
    const watchlist = Array.isArray(input.watchlist) ? input.watchlist : [];
    const games = Array.isArray(input.games) ? input.games : [];
    const props = Array.isArray(input.props) ? input.props : [];
    const evaluated = Array.isArray(input.evaluatedMarkets) ? input.evaluatedMarkets : [];
    const now = finite(input.nowMs) ?? Date.now();
    const th = input.thresholds && typeof input.thresholds === "object" ? input.thresholds : {};
    const lineMoveMin = Math.max(0.1, finite(th.lineMoveMin) ?? 0.5);
    const propLineMoveMin = Math.max(0.1, finite(th.propLineMoveMin) ?? 0.5);
    const oddsMoveMin = Math.max(1, finite(th.oddsMoveMin) ?? 8);
    const edgeMinPct = finite(th.edgeMinPct) ?? 3;
    const staleMs = Math.max(60000, finite(th.staleMs) ?? 10 * 60 * 1000);

    const gameMap = new Map();
    for (const g of games) { if (g && (g.id ?? g.gameId ?? g.eventId) !== undefined) gameMap.set(String(g.id ?? g.gameId ?? g.eventId), g); }
    const propMap = new Map();
    for (const p of props) {
      if (!p) continue;
      if (p.id !== undefined && p.id !== null) propMap.set(String(p.id), p);
      if (p.propId !== undefined && p.propId !== null) propMap.set(String(p.propId), p);
    }
    const evalByGame = new Map();
    for (const m of evaluated) {
      if (!m) continue;
      const gid = String(m.gameId ?? m.id ?? "");
      if (!gid) continue;
      if (!evalByGame.has(gid)) evalByGame.set(gid, []);
      evalByGame.get(gid).push(m);
    }
    const alerts = [];
    const push = (entry, type, severity, message, detail = {}) => {
      alerts.push({
        id: `${entry.kind}:${entry.id}:${type}`, key: `${entry.kind}:${entry.id}`,
        kind: entry.kind, entryId: entry.id, label: entry.label || entry.id,
        type, severity, message, detail, at: now
      });
    };
    let evaluatedCount = 0;
    for (const raw of watchlist) {
      const entry = normalizeEntry(raw);
      if (!entry) continue;
      evaluatedCount++;
      const b = entry.baseline || {};
      if (entry.kind === "game") {
        const g = gameMap.get(entry.id);
        if (!g) { push(entry, "missing", "warn", "Game is not in the current feed."); continue; }
        const curSpread = finite(g.homeSpread ?? g.spread);
        const curTotal = finite(g.overUnder ?? g.total);
        const curHomeMl = validOdds(g.homeMl ?? g.moneylineHome ?? g.homeOdds);
        const curAwayMl = validOdds(g.awayMl ?? g.moneylineAway ?? g.awayOdds);
        if (b.spread !== null && curSpread !== null && Math.abs(curSpread - b.spread) >= lineMoveMin - 1e-9) {
          push(entry, "line_move", "info", `Spread moved ${b.spread > 0 ? "+" : ""}${b.spread} → ${curSpread > 0 ? "+" : ""}${curSpread} (${(curSpread - b.spread) > 0 ? "+" : ""}${(curSpread - b.spread).toFixed(1)})`, { from: b.spread, to: curSpread });
        }
        if (b.total !== null && curTotal !== null && Math.abs(curTotal - b.total) >= lineMoveMin - 1e-9) {
          push(entry, "line_move", "info", `Total moved ${b.total} → ${curTotal} (${(curTotal - b.total) > 0 ? "+" : ""}${(curTotal - b.total).toFixed(1)})`, { from: b.total, to: curTotal });
        }
        const mlDeltas = [];
        if (b.homeMl !== null && curHomeMl !== null && Math.abs(curHomeMl - b.homeMl) >= oddsMoveMin) mlDeltas.push(`home ${b.homeMl > 0 ? "+" : ""}${b.homeMl} → ${curHomeMl > 0 ? "+" : ""}${curHomeMl}`);
        if (b.awayMl !== null && curAwayMl !== null && Math.abs(curAwayMl - b.awayMl) >= oddsMoveMin) mlDeltas.push(`away ${b.awayMl > 0 ? "+" : ""}${b.awayMl} → ${curAwayMl > 0 ? "+" : ""}${curAwayMl}`);
        if (mlDeltas.length) push(entry, "odds_move", "info", `Moneyline moved (${mlDeltas.join(", ")})`, { homeMl: curHomeMl, awayMl: curAwayMl });
        const status = String(g.status || "").toUpperCase();
        const live = g.isLive === true || g.live === true || /IN.?PROGRESS|HALFTIME|LIVE|1ST|2ND|3RD|OT|Q[1-4]/.test(status) || (g.liveState && typeof g.liveState === "object");
        if (live) push(entry, "live", "info", `Game is live${status ? ` (${status})` : ""}.`, { status });
        const rowEv = (row) => finite(row.evPct ?? row.bestEv ?? row.mlEv ?? row.spEv ?? row.edgePct ?? row.bestEdgePct);
        const evals = (evalByGame.get(entry.id) || []).slice().sort((a, b2) => (rowEv(b2) ?? -Infinity) - (rowEv(a) ?? -Infinity));
        if (evals.length) {
          const best = evals[0];
          const bestEv = rowEv(best);
          if (bestEv !== null && bestEv >= edgeMinPct) {
            const isSpread = best.bestIsSpread === true || (best.bestIsSpread === undefined && best.spEv !== undefined && best.mlEv === undefined);
            const sideLabel = isSpread ? (best.spRecTeam || "Spread") : (best.mlRecTeam || best.side || best.market || "Market");
            const marketLabel = isSpread
              ? `Spread${Number.isFinite(Number(best.spRecLine)) ? ` ${Number(best.spRecLine) > 0 ? "+" : ""}${best.spRecLine}` : ""}`
              : (best.market || "Moneyline");
            push(entry, "edge", "info", `Model edge on ${sideLabel} (${marketLabel}): ${bestEv >= 0 ? "+" : ""}${bestEv.toFixed(1)}% EV.`, { evPct: bestEv, side: sideLabel, market: marketLabel });
          }
        }
        const ts = tsOf(g.sourceQuoteAt ?? g.quoteTs);
        if (ts !== null && now - ts > staleMs) push(entry, "stale_quote", "warn", `Quote is ${Math.round((now - ts) / 60000)} min old (stale).`, { quoteAgeMin: Math.round((now - ts) / 60000) });
      } else {
        let p = propMap.get(entry.id);
        if (!p && entry.propId) p = propMap.get(String(entry.propId));
        if (!p && entry.player) {
          p = props.find(x => String(x.player || x.playerName || "").trim().toLowerCase() === entry.player.toLowerCase() &&
            String(x.market || x.statType || x.propType || "").trim().toUpperCase() === entry.market &&
            (entry.gameId ? String(x.gameId) === entry.gameId : true));
        }
        if (!p) { push(entry, "missing", "warn", "Prop is not in the current feed."); continue; }
        const curLine = finite(p.line ?? p.propLine);
        if (b.line !== null && curLine !== null && Math.abs(curLine - b.line) >= propLineMoveMin - 1e-9) {
          const fromLabel = (b.lineDisplay !== null && b.lineDisplay !== undefined && b.lineDisplay !== "") ? String(b.lineDisplay) : String(b.line);
          const toLabel = (p.lineDisplay !== null && p.lineDisplay !== undefined && p.lineDisplay !== "") ? String(p.lineDisplay) : String(curLine);
          push(entry, "line_move", "info", `Prop line moved ${fromLabel} → ${toLabel} (${(curLine - b.line) > 0 ? "+" : ""}${(curLine - b.line).toFixed(1)})`, { from: b.line, to: curLine, fromLineDisplay: b.lineDisplay ?? null, toLineDisplay: p.lineDisplay ?? null });
        }
        const curOver = validOdds(p.overOdds ?? p.oddsOver), curUnder = validOdds(p.underOdds ?? p.oddsUnder);
        if (b.overOdds !== null && curOver !== null && Math.abs(curOver - b.overOdds) >= oddsMoveMin) push(entry, "odds_move", "info", `Over price moved ${b.overOdds > 0 ? "+" : ""}${b.overOdds} → ${curOver > 0 ? "+" : ""}${curOver}.`, { from: b.overOdds, to: curOver, side: "OVER" });
        if (b.underOdds !== null && curUnder !== null && Math.abs(curUnder - b.underOdds) >= oddsMoveMin) push(entry, "odds_move", "info", `Under price moved ${b.underOdds > 0 ? "+" : ""}${b.underOdds} → ${curUnder > 0 ? "+" : ""}${curUnder}.`, { from: b.underOdds, to: curUnder, side: "UNDER" });
        const ev = finite(p.evPct ?? p.ev ?? p.edgePct);
        if (ev !== null && ev >= edgeMinPct) push(entry, "edge", "info", `Model edge ${ev >= 0 ? "+" : ""}${ev.toFixed(1)}% EV on ${entry.label}.`, { evPct: ev });
        const ts = tsOf(p.sourceQuoteAt ?? p.quoteTs);
        if (ts !== null && now - ts > staleMs) push(entry, "stale_quote", "warn", `Prop quote is ${Math.round((now - ts) / 60000)} min old (stale).`, { quoteAgeMin: Math.round((now - ts) / 60000) });
      }
    }
    const rank = { error: 0, warn: 1, info: 2 };
    alerts.sort((a, b) => (rank[a.severity] - rank[b.severity]) || (b.at - a.at));
    const trimmed = alerts.slice(0, MAX_ALERTS);
    return {
      schema: "watchlist-alerts-v1", generatedAt: now, evaluated: evaluatedCount,
      alerts: trimmed, alertCount: trimmed.length,
      counts: {
        error: trimmed.filter(a => a.severity === "error").length,
        warn: trimmed.filter(a => a.severity === "warn").length,
        info: trimmed.filter(a => a.severity === "info").length
      }
    };
  }

  function dispatchBrowserNotifications(alerts, opts = {}) {
    const Notif = opts.NotificationImpl ?? (typeof Notification !== "undefined" ? Notification : null);
    const storage = opts.storage || defaultStorage();
    const now = finite(opts.nowMs) ?? Date.now();
    const dedupeMs = Math.max(60000, finite(opts.dedupeMs) ?? 15 * 60 * 1000);
    if (!Notif || typeof Notif !== "function" || Notif.permission !== "granted") {
      return { sent: 0, skipped: 0, supported: Boolean(Notif), reason: Notif ? `permission ${Notif.permission}` : "Notification API unavailable" };
    }
    const raw = readJson(storage, NOTIFY_KEY);
    const seen = raw && typeof raw === "object" ? raw : {};
    const list = (Array.isArray(alerts) ? alerts : []).filter(a => a && a.severity !== "info");
    let sent = 0, skipped = 0;
    for (const a of list) {
      if (seen[a.id] && now - seen[a.id] < dedupeMs) { skipped++; continue; }
      try {
        new Notif("Watchlist alert", { body: a.message, tag: a.id });
        seen[a.id] = now; sent++;
      } catch (_) { skipped++; }
    }
    const cutoff = now - dedupeMs * 4;
    for (const k of Object.keys(seen)) if (finite(seen[k]) === null || seen[k] < cutoff) delete seen[k];
    writeJson(storage, NOTIFY_KEY, seen);
    return { sent, skipped, supported: true, reason: null };
  }

  return Object.freeze({
    STORAGE_KEY, NOTIFY_KEY, MAX_ENTRIES,
    normalizeEntry, keyFor, loadWatchlist, saveWatchlist, toggleWatchlist, isWatched,
    snapshotGame, snapshotProp, buildAlerts, dispatchBrowserNotifications
  });
});
