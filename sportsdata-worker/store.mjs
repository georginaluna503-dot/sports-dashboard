// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/store.mjs — D1 and in-memory snapshot stores
 * ═══════════════════════════════════════════════════════════════════════ */

const SHARP_INSERT = `INSERT OR IGNORE INTO sharp_snapshots
  (event_key, provider, sport, league, away, home, start_ms, captured_at, source,
   home_ml, away_ml, draw_ml, spread, spread_odds, total, over_odds, under_odds, is_closing)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const ODDS_INSERT = `INSERT OR IGNORE INTO odds_snapshots
  (event_key, provider_id, provider_name, sport, league, away, home, start_ms, captured_at,
   home_ml, away_ml, draw_ml, spread, total, is_pregame, is_closing)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function sharpValues(r) {
  return [
    String(r.eventKey || ""), String(r.provider || "Pinnacle"), String(r.sport || "other"),
    String(r.league || ""), String(r.away || ""), String(r.home || ""),
    r.startMs ?? null, Number(r.capturedAt) || 0, String(r.source || ""),
    r.homeMl ?? null, r.awayMl ?? null, r.drawMl ?? null,
    r.spread ?? null, r.spreadOdds ?? null, r.total ?? null, r.overOdds ?? null, r.underOdds ?? null,
    r.isClosing ? 1 : 0
  ];
}

function oddsValues(r) {
  return [
    String(r.eventKey || ""), String(r.providerId || "espn"), String(r.providerName || "ESPN"),
    String(r.sport || "other"), String(r.league || ""), String(r.away || ""), String(r.home || ""),
    r.startMs ?? null, Number(r.capturedAt) || 0,
    r.homeMl ?? null, r.awayMl ?? null, r.drawMl ?? null, r.spread ?? null, r.total ?? null,
    r.isPregame === false ? 0 : 1, r.isClosing ? 1 : 0
  ];
}

function mapSharpRow(r) {
  if (!r) return null;
  return {
    eventKey: r.event_key, provider: r.provider, sport: r.sport, league: r.league,
    away: r.away, home: r.home, startMs: r.start_ms ?? null, capturedAt: Number(r.captured_at) || 0,
    source: r.source, homeMl: r.home_ml ?? null, awayMl: r.away_ml ?? null, drawMl: r.draw_ml ?? null,
    spread: r.spread ?? null, spreadOdds: r.spread_odds ?? null, total: r.total ?? null,
    overOdds: r.over_odds ?? null, underOdds: r.under_odds ?? null, isClosing: Boolean(r.is_closing)
  };
}

function mapOddsRow(r) {
  if (!r) return null;
  return {
    eventKey: r.event_key, providerId: r.provider_id, providerName: r.provider_name,
    sport: r.sport, league: r.league, away: r.away, home: r.home,
    startMs: r.start_ms ?? null, capturedAt: Number(r.captured_at) || 0,
    homeMl: r.home_ml ?? null, awayMl: r.away_ml ?? null, drawMl: r.draw_ml ?? null,
    spread: r.spread ?? null, total: r.total ?? null,
    isPregame: Boolean(r.is_pregame), isClosing: Boolean(r.is_closing)
  };
}

function mapRunRow(r) {
  if (!r) return null;
  return {
    id: r.id, startedAt: Number(r.started_at) || 0, finishedAt: Number(r.finished_at) || 0,
    oddsCount: Number(r.odds_count) || 0, sharpCount: Number(r.sharp_count) || 0,
    errors: r.errors || "", ok: Boolean(r.ok)
  };
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

export function createMemoryStore(seed = {}) {
  const sharp = Array.isArray(seed.sharp) ? seed.sharp.slice() : [];
  const odds = Array.isArray(seed.odds) ? seed.odds.slice() : [];
  const runs = Array.isArray(seed.runs) ? seed.runs.slice() : [];
  const sharpKeys = new Set(sharp.map(r => `${r.provider}|${r.eventKey}|${r.capturedAt}`));
  const oddsKeys = new Set(odds.map(r => `${r.eventKey}|${r.providerId}|${r.capturedAt}`));
  let runId = runs.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);

  function filterSharp(filter = {}) {
    const sinceMs = Number(filter.sinceMs) || 0;
    const eventKey = filter.eventKey ? String(filter.eventKey) : "";
    const provider = filter.provider ? String(filter.provider).toLowerCase() : "";
    const limit = Math.max(1, Math.min(10000, Number(filter.limit) || 5000));
    return sharp
      .filter(r => Number(r.capturedAt) >= sinceMs &&
        (!eventKey || String(r.eventKey) === eventKey) &&
        (!provider || String(r.provider).toLowerCase() === provider))
      .sort((a, b) => Number(a.capturedAt) - Number(b.capturedAt))
      .slice(-limit)
      .map(r => ({ ...r }));
  }

  function filterOdds(filter = {}) {
    const sinceMs = Number(filter.sinceMs) || 0;
    const eventKey = filter.eventKey ? String(filter.eventKey) : "";
    const providerId = filter.providerId ? String(filter.providerId) : "";
    const limit = Math.max(1, Math.min(10000, Number(filter.limit) || 5000));
    return odds
      .filter(r => Number(r.capturedAt) >= sinceMs &&
        (!eventKey || String(r.eventKey) === eventKey) &&
        (!providerId || String(r.providerId) === providerId))
      .sort((a, b) => Number(a.capturedAt) - Number(b.capturedAt))
      .slice(-limit)
      .map(r => ({ ...r }));
  }

  return {
    kind: "memory",
    async saveSharpSnapshots(rows) {
      let added = 0;
      for (const raw of Array.isArray(rows) ? rows : []) {
        const row = { ...raw, capturedAt: Number(raw.capturedAt) || 0 };
        const key = `${row.provider}|${row.eventKey}|${row.capturedAt}`;
        if (sharpKeys.has(key)) continue;
        sharpKeys.add(key);
        sharp.push(row);
        added++;
      }
      return added;
    },
    async saveOddsSnapshots(rows) {
      let added = 0;
      for (const raw of Array.isArray(rows) ? rows : []) {
        const row = { ...raw, capturedAt: Number(raw.capturedAt) || 0 };
        const key = `${row.eventKey}|${row.providerId}|${row.capturedAt}`;
        if (oddsKeys.has(key)) continue;
        oddsKeys.add(key);
        odds.push(row);
        added++;
      }
      return added;
    },
    async getSharpSnapshots(filter = {}) { return filterSharp(filter); },
    async getOddsSnapshots(filter = {}) { return filterOdds(filter); },
    async recordRun(run) {
      const row = { ...run, id: ++runId };
      runs.push(row);
      if (runs.length > 200) runs.shift();
      return row;
    },
    async getLatestRun() {
      return runs.length ? { ...runs[runs.length - 1] } : null;
    },
    async prune(cutoffMs) {
      const cutoff = Number(cutoffMs) || 0;
      let removed = 0;
      for (let i = sharp.length - 1; i >= 0; i--) {
        if (Number(sharp[i].capturedAt) < cutoff) {
          sharpKeys.delete(`${sharp[i].provider}|${sharp[i].eventKey}|${sharp[i].capturedAt}`);
          sharp.splice(i, 1);
          removed++;
        }
      }
      for (let i = odds.length - 1; i >= 0; i--) {
        if (Number(odds[i].capturedAt) < cutoff) {
          oddsKeys.delete(`${odds[i].eventKey}|${odds[i].providerId}|${odds[i].capturedAt}`);
          odds.splice(i, 1);
          removed++;
        }
      }
      for (let i = runs.length - 1; i >= 0; i--) {
        if (Number(runs[i].startedAt) < cutoff) { runs.splice(i, 1); removed++; }
      }
      return removed;
    }
  };
}

export function createD1Store(db) {
  if (!db || typeof db.prepare !== "function") throw new Error("D1 binding DB is required");
  async function runStatements(sql, rows, valuesFn) {
    if (!rows.length) return 0;
    let changes = 0;
    for (const part of chunk(rows, 50)) {
      const statements = part.map(row => db.prepare(sql).bind(...valuesFn(row)));
      if (typeof db.batch === "function") {
        const results = await db.batch(statements);
        for (const res of Array.isArray(results) ? results : []) changes += Number(res?.meta?.changes ?? 0);
      } else {
        for (const stmt of statements) {
          const res = await stmt.run();
          changes += Number(res?.meta?.changes ?? 0);
        }
      }
    }
    return changes;
  }
  return {
    kind: "d1",
    async saveSharpSnapshots(rows) {
      return runStatements(SHARP_INSERT, Array.isArray(rows) ? rows : [], sharpValues);
    },
    async saveOddsSnapshots(rows) {
      return runStatements(ODDS_INSERT, Array.isArray(rows) ? rows : [], oddsValues);
    },
    async getSharpSnapshots(filter = {}) {
      const where = ["captured_at >= ?"];
      const args = [Number(filter.sinceMs) || 0];
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      if (filter.provider) { where.push("lower(provider) = ?"); args.push(String(filter.provider).toLowerCase()); }
      const limit = Math.max(1, Math.min(10000, Number(filter.limit) || 5000));
      args.push(limit);
      const sql = `SELECT event_key, provider, sport, league, away, home, start_ms, captured_at, source,
        home_ml, away_ml, draw_ml, spread, spread_odds, total, over_odds, under_odds, is_closing
        FROM sharp_snapshots WHERE ${where.join(" AND ")} ORDER BY captured_at DESC, id DESC LIMIT ?`;
      const res = await db.prepare(sql).bind(...args).all();
      const rows = Array.isArray(res?.results) ? res.results.map(mapSharpRow).filter(Boolean) : [];
      return rows.reverse();
    },
    async getOddsSnapshots(filter = {}) {
      const where = ["captured_at >= ?"];
      const args = [Number(filter.sinceMs) || 0];
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      if (filter.providerId) { where.push("provider_id = ?"); args.push(String(filter.providerId)); }
      const limit = Math.max(1, Math.min(10000, Number(filter.limit) || 5000));
      args.push(limit);
      const sql = `SELECT event_key, provider_id, provider_name, sport, league, away, home, start_ms, captured_at,
        home_ml, away_ml, draw_ml, spread, total, is_pregame, is_closing
        FROM odds_snapshots WHERE ${where.join(" AND ")} ORDER BY captured_at DESC, id DESC LIMIT ?`;
      const res = await db.prepare(sql).bind(...args).all();
      const rows = Array.isArray(res?.results) ? res.results.map(mapOddsRow).filter(Boolean) : [];
      return rows.reverse();
    },
    async recordRun(run) {
      const res = await db.prepare(
        "INSERT INTO collector_runs (started_at, finished_at, odds_count, sharp_count, errors, ok) VALUES (?, ?, ?, ?, ?, ?)"
      ).bind(
        Number(run.startedAt) || 0, Number(run.finishedAt) || 0,
        Number(run.oddsCount) || 0, Number(run.sharpCount) || 0,
        String(run.errors || ""), run.ok ? 1 : 0
      ).run();
      return { ...run, id: res?.meta?.last_row_id ?? null };
    },
    async getLatestRun() {
      const row = await db.prepare(
        "SELECT id, started_at, finished_at, odds_count, sharp_count, errors, ok FROM collector_runs ORDER BY id DESC LIMIT 1"
      ).first();
      return mapRunRow(row);
    },
    async prune(cutoffMs) {
      const cutoff = Number(cutoffMs) || 0;
      let removed = 0;
      for (const sql of [
        "DELETE FROM sharp_snapshots WHERE captured_at < ?",
        "DELETE FROM odds_snapshots WHERE captured_at < ?",
        "DELETE FROM collector_runs WHERE started_at < ?"
      ]) {
        const res = await db.prepare(sql).bind(cutoff).run();
        removed += Number(res?.meta?.changes ?? 0);
      }
      return removed;
    }
  };
}
