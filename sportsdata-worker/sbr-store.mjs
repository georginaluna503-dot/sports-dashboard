// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/sbr-store.mjs — SQLite/D1 storage for SBR data
 *
 * Keeps the latest normalized SBR event payload, per-book line rows with
 * their first-seen opening price, player props, and collection run history.
 * ═══════════════════════════════════════════════════════════════════════ */

const LEAGUE_ALIASES = {
  NBA: ["NBA", "National Basketball Association"],
  NFL: ["NFL", "National Football League"],
  MLB: ["MLB", "Major League Baseball"],
  NHL: ["NHL", "National Hockey League"]
};
function leagueKey(value) {
  const v = String(value || "").trim().toUpperCase();
  for (const [key, aliases] of Object.entries(LEAGUE_ALIASES)) {
    if (aliases.some(alias => alias.toUpperCase() === v)) return key;
  }
  return v;
}
function leagueMatches(value, filter) {
  if (!String(filter || "").trim()) return true;
  return leagueKey(value) === leagueKey(filter);
}

function toInt(v) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function parseJson(text) {
  if (typeof text !== "string" || !text) return null;
  try { return JSON.parse(text); } catch (_) { return null; }
}

function median(values) {
  const list = values
    .filter(v => v !== null && v !== undefined && v !== "")
    .map(Number)
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

export function createSbrStore(db) {
  if (!db || typeof db.prepare !== "function") throw new Error("SBR store requires a D1/SQLite database binding");

  async function saveSbrSnapshot(snapshot, { nowMs = Date.now(), run = null } = {}) {
    const events = Array.isArray(snapshot?.events) ? snapshot.events : [];
    const lines = Array.isArray(snapshot?.lines) ? snapshot.lines : [];
    const props = Array.isArray(snapshot?.props) ? snapshot.props : [];
    let savedEvents = 0, savedLines = 0, savedProps = 0;

    for (const ev of events) {
      if (!ev || !ev.eventKey) continue;
      const payload = JSON.stringify(ev);
      await db.prepare(`INSERT INTO sbr_events
        (event_key, eid, sport, league, away, home, start_ms, source_quote_at, captured_at, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(event_key) DO UPDATE SET
          eid = excluded.eid, sport = excluded.sport, league = excluded.league,
          away = excluded.away, home = excluded.home, start_ms = excluded.start_ms,
          source_quote_at = excluded.source_quote_at, captured_at = excluded.captured_at,
          payload = excluded.payload`)
        .bind(String(ev.eventKey), toInt(ev.eid), String(ev.sport || ""), String(ev.league || ""),
          String(ev.away || ""), String(ev.home || ""), ev.startMs ?? null,
          ev.sourceQuoteAt ?? null, nowMs, payload).run();
      savedEvents++;
    }

    for (const row of lines) {
      if (!row || !row.eventKey || !row.market || !row.side) continue;
      await db.prepare(`INSERT INTO sbr_lines
        (event_key, provider, paid, sport, league, away, home, start_ms, market, side, line, price,
         opening_line, opening_price, first_seen_at, last_seen_at, source_quote_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(event_key, provider, market, side) DO UPDATE SET
          sport = excluded.sport, league = excluded.league, away = excluded.away, home = excluded.home,
          start_ms = excluded.start_ms, line = excluded.line, price = excluded.price,
          last_seen_at = excluded.last_seen_at, source_quote_at = excluded.source_quote_at`)
        .bind(String(row.eventKey), String(row.provider || "SBR"), toInt(row.paid),
          String(row.sport || ""), String(row.league || ""), String(row.away || ""), String(row.home || ""),
          row.startMs ?? null, String(row.market), String(row.side), row.line ?? null, toInt(row.price),
          row.line ?? null, toInt(row.price), nowMs, nowMs, row.sourceQuoteAt ?? null).run();
      savedLines++;
    }

    // Replace current props for each event/provider pair so stale lines do not linger.
    const replaced = new Set();
    for (const row of props) {
      if (!row || !row.eventKey || !row.player || !row.market) continue;
      const pair = `${row.eventKey}|${row.provider || "SBR"}`;
      if (!replaced.has(pair)) {
        replaced.add(pair);
        await db.prepare("DELETE FROM sbr_props WHERE event_key = ? AND provider = ?")
          .bind(String(row.eventKey), String(row.provider || "SBR")).run();
      }
      await db.prepare(`INSERT OR REPLACE INTO sbr_props
        (event_key, provider, player, market, line, sportsbook, paid, sport, league, away, home, start_ms,
         over_odds, under_odds, source_quote_at, captured_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(String(row.eventKey), String(row.provider || "SBR"), String(row.player), String(row.market),
          row.line ?? null, String(row.sportsbook || ""), toInt(row.paid),
          String(row.sport || ""), String(row.league || ""), String(row.away || ""), String(row.home || ""),
          row.startMs ?? null, toInt(row.overOdds), toInt(row.underOdds),
          row.sourceQuoteAt ?? null, nowMs).run();
      savedProps++;
    }

    if (run) {
      await db.prepare(`INSERT INTO sbr_runs
        (started_at, finished_at, ok, events, lines, props, requests, errors, warnings)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(run.startedAt ?? nowMs, run.finishedAt ?? nowMs, run.ok ? 1 : 0,
          toInt(run.events) || 0, toInt(run.lines) || 0, toInt(run.props) || 0, toInt(run.requests) || 0,
          String(run.errors || ""), String(run.warnings || "")).run();
    }
    return { savedEvents, savedLines, savedProps };
  }

  async function getLatestRun() {
    const row = await db.prepare("SELECT * FROM sbr_runs ORDER BY id DESC LIMIT 1").first();
    if (!row) return null;
    return {
      id: row.id,
      startedAt: Number(row.started_at) || 0,
      finishedAt: Number(row.finished_at) || 0,
      ok: Boolean(row.ok),
      events: Number(row.events) || 0,
      lines: Number(row.lines) || 0,
      props: Number(row.props) || 0,
      requests: Number(row.requests) || 0,
      errors: row.errors || "",
      warnings: row.warnings || ""
    };
  }

  async function count(sql, ...params) {
    const row = await db.prepare(sql).bind(...params).first();
    return Number(row?.n) || 0;
  }

  async function getSbrStatus() {
    const lastRun = await getLatestRun();
    const [events, lines, props, runs] = await Promise.all([
      count("SELECT COUNT(*) AS n FROM sbr_events"),
      count("SELECT COUNT(*) AS n FROM sbr_lines"),
      count("SELECT COUNT(*) AS n FROM sbr_props"),
      count("SELECT COUNT(*) AS n FROM sbr_runs")
    ]);
    return { events, lines, props, runs, lastRun };
  }

  async function getSbrPipeline({ nowMs = Date.now() } = {}) {
    const lastRun = await getLatestRun();
    const eventsRows = (await db.prepare("SELECT event_key, sport, league, start_ms, captured_at, source_quote_at FROM sbr_events").all()).results || [];
    const linesCount = await count("SELECT COUNT(*) AS n FROM sbr_lines");
    const propsCount = await count("SELECT COUNT(*) AS n FROM sbr_props");
    const byLeague = new Map();
    let active = 0;
    let upcoming = 0;
    for (const row of eventsRows) {
      const key = String(row.league || row.sport || "other");
      const entry = byLeague.get(key) || { league: key, events: 0, upcoming: 0 };
      entry.events++;
      const start = Number(row.start_ms) || 0;
      if (start >= nowMs - 3 * 3600 * 1000) active++;
      if (start >= nowMs) { upcoming++; entry.upcoming++; }
      byLeague.set(key, entry);
    }
    const payloads = (await db.prepare("SELECT payload FROM sbr_events").all()).results || [];
    let bookRows = 0;
    for (const row of payloads) {
      const p = parseJson(row.payload);
      bookRows += Array.isArray(p?.books) ? p.books.length : 0;
    }
    return {
      schema: "sports-sbr-pipeline-v1",
      generatedAt: new Date(nowMs).toISOString(),
      enabled: true,
      events: eventsRows.length,
      activeEvents: active,
      upcomingEvents: upcoming,
      lines: linesCount,
      props: propsCount,
      bookRows,
      leagues: Array.from(byLeague.values()).sort((a, b) => b.events - a.events),
      lastRun,
      stages: [
        { name: "fetch-events", status: lastRun ? (lastRun.events > 0 ? "ok" : "warn") : "idle", detail: `${eventsRows.length} stored events` },
        { name: "fetch-lines", status: lastRun ? (lastRun.lines > 0 ? "ok" : "warn") : "idle", detail: `${linesCount} book line rows` },
        { name: "fetch-props", status: lastRun ? (lastRun.props > 0 ? "ok" : "warn") : "idle", detail: `${propsCount} player prop rows` }
      ]
    };
  }

  async function getSbrOdds({ league = "", sport = "", eventKey = "", limit = 100 } = {}) {
    const max = Math.max(1, Math.min(500, Number(limit) || 100));
    const rows = (await db.prepare("SELECT payload, captured_at FROM sbr_events ORDER BY start_ms ASC").all()).results || [];
    const events = [];
    for (const row of rows) {
      const p = parseJson(row.payload);
      if (!p) continue;
      if (eventKey && String(p.eventKey) !== String(eventKey)) continue;
      if (league && !leagueMatches(p.league, league)) continue;
      if (sport && String(p.sport || "").toLowerCase() !== String(sport).toLowerCase()) continue;
      events.push({ ...p, capturedAt: Number(row.captured_at) || 0 });
      if (events.length >= max) break;
    }
    return { schema: "sports-sbr-odds-v1", count: events.length, events };
  }

  async function getSbrProps({ league = "", sport = "", eventKey = "", player = "", limit = 200, sinceMs = 0 } = {}) {
    const max = Math.max(1, Math.min(1000, Number(limit) || 200));
    const rows = (await db.prepare("SELECT * FROM sbr_props WHERE captured_at >= ? ORDER BY start_ms ASC, player ASC").bind(Number(sinceMs) || 0).all()).results || [];
    const props = [];
    for (const r of rows) {
      if (eventKey && String(r.event_key) !== String(eventKey)) continue;
      if (league && !leagueMatches(r.league, league)) continue;
      if (sport && String(r.sport || "").toLowerCase() !== String(sport).toLowerCase()) continue;
      if (player && !String(r.player).toLowerCase().includes(String(player).toLowerCase())) continue;
      props.push({
        eventKey: r.event_key, player: r.player, market: r.market, line: r.line ?? null,
        overOdds: r.over_odds ?? null, underOdds: r.under_odds ?? null,
        sportsbook: r.sportsbook || "", provider: r.provider,
        sport: r.sport || "", league: r.league || "", away: r.away || "", home: r.home || "",
        startMs: r.start_ms ?? null, sourceQuoteAt: r.source_quote_at ?? null,
        capturedAt: Number(r.captured_at) || 0
      });
      if (props.length >= max) break;
    }
    return { schema: "sports-sbr-props-v1", count: props.length, props };
  }

  async function getSbrCalibration({ league = "", sinceMs = 0, limit = 500, nowMs = Date.now() } = {}) {
    const max = Math.max(1, Math.min(2000, Number(limit) || 500));
    const lineRows = (await db.prepare("SELECT * FROM sbr_lines WHERE last_seen_at >= ? ORDER BY start_ms ASC").bind(Number(sinceMs) || 0).all()).results || [];
    const eventRows = (await db.prepare("SELECT event_key, payload FROM sbr_events").all()).results || [];
    const eventByKey = new Map();
    for (const row of eventRows) {
      const p = parseJson(row.payload);
      if (p) eventByKey.set(String(row.event_key), p);
    }
    const groups = new Map();
    for (const r of lineRows) {
      const ev = eventByKey.get(String(r.event_key));
      if (!ev) continue;
      if (league && !leagueMatches(ev.league, league)) continue;
      const key = `${r.event_key}|${r.market}|${r.side}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const records = [];
    for (const group of groups.values()) {
      const first = group[0];
      const ev = eventByKey.get(String(first.event_key)) || {};
      const cons = ev.consensus && typeof ev.consensus === "object" ? ev.consensus : {};
      const marketCons = cons[first.market] || cons[first.market === "spread" ? "spread" : first.market] || null;
      let consensusProb = null;
      if (first.market === "moneyline") consensusProb = first.side === "home" ? marketCons?.homeProb : marketCons?.awayProb;
      else if (first.market === "spread") consensusProb = first.side === "home" ? marketCons?.homeProb : marketCons?.awayProb;
      else if (first.market === "total") consensusProb = first.side === "over" ? marketCons?.overProb : marketCons?.underProb;
      const currentLine = median(group.map(r => r.line));
      const openingLine = median(group.map(r => r.opening_line));
      const prices = group.map(r => Number(r.price)).filter(Number.isFinite);
      const bestPrice = prices.length ? Math.max(...prices) : null;
      records.push({
        eventKey: first.event_key,
        league: ev.league || first.league || "",
        sport: ev.sport || first.sport || "",
        away: ev.away || first.away || "",
        home: ev.home || first.home || "",
        startMs: ev.startMs ?? first.start_ms ?? null,
        market: first.market,
        side: first.side,
        bookCount: group.length,
        currentLine,
        openingLine,
        lineMove: currentLine !== null && openingLine !== null ? Number((currentLine - openingLine).toFixed(3)) : null,
        bestPrice,
        consensusProb,
        capturedAt: Math.max(...group.map(r => Number(r.last_seen_at) || 0)),
        sourceQuoteAt: Math.max(...group.map(r => Number(r.source_quote_at) || 0)) || null
      });
      if (records.length >= max) break;
    }
    const byLeague = new Map();
    for (const rec of records) {
      const key = rec.league || "other";
      const entry = byLeague.get(key) || { league: key, records: 0, avgBooks: 0, avgAbsLineMove: 0 };
      entry.records++;
      entry.avgBooks += rec.bookCount;
      entry.avgAbsLineMove += Math.abs(rec.lineMove || 0);
      byLeague.set(key, entry);
    }
    const leagues = Array.from(byLeague.values()).map(e => ({
      league: e.league, records: e.records,
      avgBooks: e.records ? Number((e.avgBooks / e.records).toFixed(2)) : 0,
      avgAbsLineMove: e.records ? Number((e.avgAbsLineMove / e.records).toFixed(3)) : 0
    }));
    return {
      schema: "sports-sbr-calibration-v1",
      generatedAt: new Date(nowMs).toISOString(),
      count: records.length,
      summary: { records: records.length, events: new Set(records.map(r => r.eventKey)).size, leagues },
      records
    };
  }

  async function getSbrModels({ league = "", sport = "", limit = 100, nowMs = Date.now() } = {}) {
    const max = Math.max(1, Math.min(500, Number(limit) || 100));
    const rows = (await db.prepare("SELECT payload, captured_at FROM sbr_events ORDER BY start_ms ASC").all()).results || [];
    const propCounts = (await db.prepare("SELECT event_key, COUNT(*) AS n FROM sbr_props GROUP BY event_key").all()).results || [];
    const propCountByEvent = new Map(propCounts.map(r => [String(r.event_key), Number(r.n) || 0]));
    const features = [];
    for (const row of rows) {
      const p = parseJson(row.payload);
      if (!p) continue;
      if (league && !leagueMatches(p.league, league)) continue;
      if (sport && String(p.sport || "").toLowerCase() !== String(sport).toLowerCase()) continue;
      const cons = p.consensus && typeof p.consensus === "object" ? p.consensus : {};
      features.push({
        eventKey: p.eventKey,
        eid: p.eid,
        sport: p.sport || "",
        league: p.league || "",
        away: p.away || "",
        home: p.home || "",
        startMs: p.startMs ?? null,
        bookCount: Number(p.bookCount) || 0,
        propCount: propCountByEvent.get(String(p.eventKey)) || 0,
        moneyline: cons.moneyline || null,
        spread: cons.spread || null,
        total: cons.total || null,
        sourceQuoteAt: p.sourceQuoteAt ?? null,
        capturedAt: Number(row.captured_at) || 0,
        fresh: Boolean(p.sourceQuoteAt && nowMs - Number(p.sourceQuoteAt) <= 10 * 60 * 1000)
      });
      if (features.length >= max) break;
    }
    return {
      schema: "sports-sbr-models-v1",
      generatedAt: new Date(nowMs).toISOString(),
      count: features.length,
      features
    };
  }

  async function prune(cutoffMs) {
    let removed = 0;
    for (const sql of [
      "DELETE FROM sbr_events WHERE start_ms IS NOT NULL AND start_ms < ? AND captured_at < ?",
      "DELETE FROM sbr_lines WHERE last_seen_at < ?",
      "DELETE FROM sbr_props WHERE captured_at < ?",
      "DELETE FROM sbr_runs WHERE started_at < ?"
    ]) {
      try {
        const res = sql.includes("sbr_events")
          ? await db.prepare(sql).bind(cutoffMs, cutoffMs).run()
          : await db.prepare(sql).bind(cutoffMs).run();
        removed += Number(res?.meta?.changes ?? 0);
      } catch (_) { /* table may not exist in an old database */ }
    }
    return removed;
  }

  return {
    kind: "sbr-d1",
    saveSbrSnapshot,
    getSbrStatus,
    getSbrPipeline,
    getSbrOdds,
    getSbrProps,
    getSbrCalibration,
    getSbrModels,
    getLatestRun,
    prune
  };
}

export default { createSbrStore };
