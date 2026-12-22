// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/store.mjs — D1 and in-memory snapshot stores
 *
 * Raw snapshot histories stay available through getSharpSnapshots and
 * getOddsSnapshots. getSharpFeedRows and getOddsFeedRows return only the
 * essential first/last/pre-start rows per event, so feeds can cover the full
 * retention window without a global raw-row cap dropping older events.
 * ═══════════════════════════════════════════════════════════════════════ */

const SHARP_INSERT = `INSERT OR IGNORE INTO sharp_snapshots
  (event_key, provider, sport, league, away, home, start_ms, captured_at, source_quote_at, source,
   home_ml, away_ml, draw_ml, spread, spread_odds, total, over_odds, under_odds, is_closing)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const ODDS_INSERT = `INSERT OR IGNORE INTO odds_snapshots
  (event_key, provider_id, provider_name, sport, league, away, home, start_ms, captured_at, source_quote_at,
   home_ml, away_ml, draw_ml, spread, total, is_pregame, is_closing)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

// D1 databases that predate migration 0006 keep working until an operator applies it.
const SHARP_INSERT_LEGACY = SHARP_INSERT.replace("captured_at, source_quote_at, source", "captured_at, source").replace("?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?", "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?");
const ODDS_INSERT_LEGACY = ODDS_INSERT.replace("captured_at, source_quote_at,", "captured_at,").replace("?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?", "?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?");

const QUOTE_STATE_UPSERT = `INSERT INTO quote_state
  (kind, provider, event_key, signature, updated_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(kind, provider, event_key) DO UPDATE SET
  signature = excluded.signature, updated_at = excluded.updated_at`;

const SHARP_FEED_SQL = `WITH filtered AS (
  SELECT id, event_key, provider, sport, league, away, home, start_ms, captured_at, source_quote_at, source,
    home_ml, away_ml, draw_ml, spread, spread_odds, total, over_odds, under_odds, is_closing
  FROM sharp_snapshots WHERE %WHERE%
),
event_rank AS (
  SELECT provider, event_key,
    MAX(start_ms) AS event_start,
    MAX(captured_at) AS last_at,
    CASE WHEN MAX(start_ms) >= ? THEN 0 WHEN MAX(start_ms) IS NOT NULL THEN 1 ELSE 2 END AS sort_group,
    CASE WHEN MAX(start_ms) >= ? THEN MAX(start_ms) WHEN MAX(start_ms) IS NOT NULL THEN -MAX(start_ms) ELSE 0 END AS sort_value
  FROM filtered
  GROUP BY provider, event_key
  ORDER BY sort_group ASC, sort_value ASC, last_at DESC, provider ASC, event_key ASC
  LIMIT ?
),
base AS (
  SELECT f.*, er.event_start AS sort_start, er.sort_group, er.sort_value, er.last_at,
    MAX(f.start_ms) OVER (PARTITION BY f.provider, f.event_key) AS event_start_ms
  FROM filtered f
  JOIN event_rank er ON er.provider = f.provider AND er.event_key = f.event_key
),
ranked AS (
  SELECT b.*,
    ROW_NUMBER() OVER (PARTITION BY b.provider, b.event_key ORDER BY b.captured_at ASC, b.id ASC) AS rn_first,
    ROW_NUMBER() OVER (PARTITION BY b.provider, b.event_key ORDER BY b.captured_at DESC, b.id DESC) AS rn_last,
    ROW_NUMBER() OVER (
      PARTITION BY b.provider, b.event_key
      ORDER BY CASE WHEN b.event_start_ms IS NOT NULL AND b.captured_at <= b.event_start_ms THEN 0 ELSE 1 END,
               b.captured_at DESC, b.id DESC
    ) AS rn_close,
    COUNT(*) OVER (PARTITION BY b.provider, b.event_key) AS total_count
  FROM base b
)
SELECT event_key, provider, sport, league, away, home, start_ms, captured_at, source_quote_at, source,
  home_ml, away_ml, draw_ml, spread, spread_odds, total, over_odds, under_odds, is_closing,
  CASE WHEN rn_first = 1 THEN 1 ELSE 0 END AS is_first,
  CASE WHEN rn_last = 1 THEN 1 ELSE 0 END AS is_last,
  CASE WHEN rn_close = 1 THEN 1 ELSE 0 END AS is_close,
  total_count
FROM ranked
WHERE rn_first = 1 OR rn_last = 1 OR rn_close = 1
ORDER BY sort_group ASC, sort_value ASC, last_at DESC, provider ASC, event_key ASC, captured_at ASC, id ASC`;

const ODDS_FEED_SQL = `WITH filtered AS (
  SELECT id, event_key, provider_id, provider_name, sport, league, away, home, start_ms, captured_at, source_quote_at,
    home_ml, away_ml, draw_ml, spread, total, is_pregame, is_closing
  FROM odds_snapshots WHERE %WHERE%
),
event_rank AS (
  SELECT provider_id, event_key,
    MAX(start_ms) AS event_start,
    MAX(captured_at) AS last_at,
    CASE WHEN MAX(start_ms) >= ? THEN 0 WHEN MAX(start_ms) IS NOT NULL THEN 1 ELSE 2 END AS sort_group,
    CASE WHEN MAX(start_ms) >= ? THEN MAX(start_ms) WHEN MAX(start_ms) IS NOT NULL THEN -MAX(start_ms) ELSE 0 END AS sort_value
  FROM filtered
  GROUP BY provider_id, event_key
  ORDER BY sort_group ASC, sort_value ASC, last_at DESC, provider_id ASC, event_key ASC
  LIMIT ?
),
base AS (
  SELECT f.*, er.event_start AS sort_start, er.sort_group, er.sort_value, er.last_at,
    MAX(f.start_ms) OVER (PARTITION BY f.provider_id, f.event_key) AS event_start_ms
  FROM filtered f
  JOIN event_rank er ON er.provider_id = f.provider_id AND er.event_key = f.event_key
),
ranked AS (
  SELECT b.*,
    ROW_NUMBER() OVER (PARTITION BY b.provider_id, b.event_key ORDER BY b.captured_at ASC, b.id ASC) AS rn_first,
    ROW_NUMBER() OVER (PARTITION BY b.provider_id, b.event_key ORDER BY b.captured_at DESC, b.id DESC) AS rn_last,
    ROW_NUMBER() OVER (
      PARTITION BY b.provider_id, b.event_key
      ORDER BY CASE WHEN b.event_start_ms IS NOT NULL AND b.captured_at <= b.event_start_ms THEN 0 ELSE 1 END,
               b.captured_at DESC, b.id DESC
    ) AS rn_close,
    COUNT(*) OVER (PARTITION BY b.provider_id, b.event_key) AS total_count
  FROM base b
)
SELECT event_key, provider_id, provider_name, sport, league, away, home, start_ms, captured_at, source_quote_at,
  home_ml, away_ml, draw_ml, spread, total, is_pregame, is_closing,
  CASE WHEN rn_first = 1 THEN 1 ELSE 0 END AS is_first,
  CASE WHEN rn_last = 1 THEN 1 ELSE 0 END AS is_last,
  CASE WHEN rn_close = 1 THEN 1 ELSE 0 END AS is_close,
  total_count
FROM ranked
WHERE rn_first = 1 OR rn_last = 1 OR rn_close = 1
ORDER BY sort_group ASC, sort_value ASC, last_at DESC, provider_id ASC, event_key ASC, captured_at ASC, id ASC`;

function quoteSignature(kind, r) {
  if (kind === "sharp") {
    return JSON.stringify([
      String(r.provider || ""), r.startMs ?? null,
      r.homeMl ?? null, r.awayMl ?? null, r.drawMl ?? null,
      r.spread ?? null, r.spreadOdds ?? null,
      r.total ?? null, r.overOdds ?? null, r.underOdds ?? null,
      r.isClosing ? 1 : 0
    ]);
  }
  return JSON.stringify([
    String(r.providerId || ""), String(r.providerName || ""), r.startMs ?? null,
    r.homeMl ?? null, r.awayMl ?? null, r.drawMl ?? null,
    r.spread ?? null, r.total ?? null,
    r.isPregame === false ? 0 : 1, r.isClosing ? 1 : 0
  ]);
}

function quoteStateKey(kind, r) {
  return `${String(r.provider || r.providerId || "")}|${String(r.eventKey || "")}`;
}

function sharpValues(r) {
  return [
    String(r.eventKey || ""), String(r.provider || "Pinnacle"), String(r.sport || "other"),
    String(r.league || ""), String(r.away || ""), String(r.home || ""),
    r.startMs ?? null, Number(r.capturedAt) || 0, r.sourceQuoteAt ?? null, String(r.source || ""),
    r.homeMl ?? null, r.awayMl ?? null, r.drawMl ?? null,
    r.spread ?? null, r.spreadOdds ?? null, r.total ?? null, r.overOdds ?? null, r.underOdds ?? null,
    r.isClosing ? 1 : 0
  ];
}
function sharpValuesLegacy(r) { const v = sharpValues(r); v.splice(8, 1); return v; }
function oddsValuesLegacy(r) { const v = oddsValues(r); v.splice(9, 1); return v; }

function oddsValues(r) {
  return [
    String(r.eventKey || ""), String(r.providerId || "espn"), String(r.providerName || "ESPN"),
    String(r.sport || "other"), String(r.league || ""), String(r.away || ""), String(r.home || ""),
    r.startMs ?? null, Number(r.capturedAt) || 0, r.sourceQuoteAt ?? null,
    r.homeMl ?? null, r.awayMl ?? null, r.drawMl ?? null, r.spread ?? null, r.total ?? null,
    r.isPregame === false ? 0 : 1, r.isClosing ? 1 : 0
  ];
}

function mapSharpRow(r) {
  if (!r) return null;
  return {
    eventKey: r.event_key, provider: r.provider, sport: r.sport, league: r.league,
    away: r.away, home: r.home, startMs: r.start_ms ?? null, capturedAt: Number(r.captured_at) || 0,
    sourceQuoteAt: r.source_quote_at === null || r.source_quote_at === undefined ? null : Number(r.source_quote_at) || null,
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
    sourceQuoteAt: r.source_quote_at === null || r.source_quote_at === undefined ? null : Number(r.source_quote_at) || null,
    homeMl: r.home_ml ?? null, awayMl: r.away_ml ?? null, drawMl: r.draw_ml ?? null,
    spread: r.spread ?? null, total: r.total ?? null,
    isPregame: Boolean(r.is_pregame), isClosing: Boolean(r.is_closing)
  };
}

function compactRoleRows(rows, count) {
  if (!rows.length) return [];
  const first = rows[0], last = rows[rows.length - 1];
  const startMs = last.startMs ?? first.startMs ?? null;
  const close = startMs !== null ? [...rows].reverse().find(r => Number(r.capturedAt) <= startMs) : null;
  const marked = new Map();
  const mark = (row, flag) => {
    if (!row) return;
    const existing = marked.get(row) || { ...row, isFirst: false, isLast: false, isClose: false, totalCount: count };
    existing[flag] = true;
    marked.set(row, existing);
  };
  mark(first, "isFirst");
  mark(last, "isLast");
  mark(close, "isClose");
  return Array.from(marked.values());
}

function mapRunRow(r) {
  if (!r) return null;
  return {
    id: r.id, startedAt: Number(r.started_at) || 0, finishedAt: Number(r.finished_at) || 0,
    oddsCount: Number(r.odds_count) || 0, sharpCount: Number(r.sharp_count) || 0,
    errors: r.errors || "", warnings: r.warnings || "", ok: Boolean(r.ok)
  };
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

function quoteSqlFor(sql, useSourceQuote) {
  if (useSourceQuote) return sql;
  return sql
    .replaceAll("captured_at, source_quote_at, source", "captured_at, source")
    .replaceAll("captured_at, source_quote_at,", "captured_at,");
}

function mapCompactSharp(r) {
  const row = mapSharpRow(r);
  if (!row) return null;
  return { ...row, isFirst: Boolean(r.is_first), isLast: Boolean(r.is_last), isClose: Boolean(r.is_close), totalCount: Number(r.total_count) || 0 };
}

function mapCompactOdds(r) {
  const row = mapOddsRow(r);
  if (!row) return null;
  return { ...row, isFirst: Boolean(r.is_first), isLast: Boolean(r.is_last), isClose: Boolean(r.is_close), totalCount: Number(r.total_count) || 0 };
}

function feedStartMs(row) {
  if (!row || row.startMs === null || row.startMs === undefined || row.startMs === "") return null;
  const n = Number(row.startMs);
  return Number.isFinite(n) ? n : null;
}
function compareFeedEvents(a, b, nowMs) {
  const aStart = a.startMs;
  const bStart = b.startMs;
  const aGroup = aStart === null ? 2 : (aStart >= nowMs ? 0 : 1);
  const bGroup = bStart === null ? 2 : (bStart >= nowMs ? 0 : 1);
  if (aGroup !== bGroup) return aGroup - bGroup;
  if (aGroup === 0 && aStart !== bStart) return aStart - bStart;
  if (aGroup === 1 && aStart !== bStart) return bStart - aStart;
  return (b.lastAt - a.lastAt) || a.key.localeCompare(b.key);
}
function compactFeedRows(rows, isMatch, limit, nowMs = Date.now()) {
  const groups = new Map();
  for (const row of rows.filter(isMatch)) {
    const key = `${row.provider || row.providerId}|${row.eventKey}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const events = [];
  for (const group of groups.values()) {
    const sorted = group.slice().sort((a, b) => Number(a.capturedAt) - Number(b.capturedAt));
    const first = sorted[0], last = sorted[sorted.length - 1];
    const startMs = last.startMs ?? first.startMs ?? null;
    events.push({
      startMs: feedStartMs({ startMs }),
      lastAt: Number(last.capturedAt) || 0,
      key: `${last.provider || last.providerId}|${last.eventKey}`,
      rows: compactRoleRows(sorted, sorted.length)
    });
  }
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  events.sort((a, b) => compareFeedEvents(a, b, now));
  return events.slice(0, limit).flatMap(e => e.rows);
}

export function createMemoryStore(seed = {}) {
  const sharp = Array.isArray(seed.sharp) ? seed.sharp.slice() : [];
  const odds = Array.isArray(seed.odds) ? seed.odds.slice() : [];
  const sharpProps = Array.isArray(seed.sharpProps) ? seed.sharpProps.map(r => ({ ...r })) : [];
  const clvSignals = new Map();
  for (const s of Array.isArray(seed.clvSignals) ? seed.clvSignals : []) clvSignals.set(clvKey(s), { ...s });
  const runs = Array.isArray(seed.runs) ? seed.runs.slice() : [];
  const sharpKeys = new Set(sharp.map(r => `${r.provider}|${r.eventKey}|${r.capturedAt}`));
  const oddsKeys = new Set(odds.map(r => `${r.eventKey}|${r.providerId}|${r.capturedAt}`));
  const sharpState = new Map();
  const oddsState = new Map();
  for (const row of sharp) sharpState.set(quoteStateKey("sharp", row), quoteSignature("sharp", row));
  for (const row of odds) oddsState.set(quoteStateKey("odds", row), quoteSignature("odds", row));
  let runId = runs.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);

  function matchingSharp(filter = {}) {
    const sinceMs = Number(filter.sinceMs) || 0;
    const eventKey = filter.eventKey ? String(filter.eventKey) : "";
    const provider = filter.provider ? String(filter.provider).toLowerCase() : "";
    const sport = filter.sport ? String(filter.sport).toLowerCase() : "";
    return sharp
      .filter(r => Number(r.capturedAt) >= sinceMs &&
        (!eventKey || String(r.eventKey) === eventKey) &&
        (!provider || String(r.provider).toLowerCase() === provider) &&
        (!sport || String(r.sport || "").toLowerCase() === sport))
      .sort((a, b) => Number(a.capturedAt) - Number(b.capturedAt));
  }

  function matchingOdds(filter = {}) {
    const sinceMs = Number(filter.sinceMs) || 0;
    const eventKey = filter.eventKey ? String(filter.eventKey) : "";
    const providerId = filter.providerId ? String(filter.providerId) : "";
    const sport = filter.sport ? String(filter.sport).toLowerCase() : "";
    return odds
      .filter(r => Number(r.capturedAt) >= sinceMs &&
        (!eventKey || String(r.eventKey) === eventKey) &&
        (!providerId || String(r.providerId) === providerId) &&
        (!sport || String(r.sport || "").toLowerCase() === sport))
      .sort((a, b) => Number(a.capturedAt) - Number(b.capturedAt));
  }

  function clampFeedLimit(value) {
    return Math.max(1, Math.min(500, Number(value) || 200));
  }
  function clvKey(s) {
    return `${String(s?.kind || "sharp")}|${String(s?.provider || "Pinnacle")}|${String(s?.eventKey || "")}|${String(s?.market || "moneyline")}|${String(s?.side || "")}`.toLowerCase();
  }

  return {
    kind: "memory",
    async saveSharpSnapshots(rows) {
      let added = 0;
      for (const raw of Array.isArray(rows) ? rows : []) {
        const row = { ...raw, capturedAt: Number(raw.capturedAt) || 0 };
        const key = `${row.provider}|${row.eventKey}|${row.capturedAt}`;
        if (sharpKeys.has(key)) continue;
        const stateKey = quoteStateKey("sharp", row);
        const signature = quoteSignature("sharp", row);
        if (sharpState.get(stateKey) === signature) {
          for (let i = sharp.length - 1; i >= 0; i--) {
            const prior = sharp[i];
            if (String(prior.eventKey) === String(row.eventKey) && String(prior.provider) === String(row.provider)) {
              prior.capturedAt = row.capturedAt;
              if (row.sourceQuoteAt !== null && row.sourceQuoteAt !== undefined) prior.sourceQuoteAt = row.sourceQuoteAt;
              break;
            }
          }
          continue;
        }
        sharpKeys.add(key);
        sharpState.set(stateKey, signature);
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
        const stateKey = quoteStateKey("odds", row);
        const signature = quoteSignature("odds", row);
        if (oddsState.get(stateKey) === signature) {
          // Refresh last-seen on the latest row without adding a snapshot row so
          // unchanged prices stay inside the browser's 2-minute fresh window.
          for (let i = odds.length - 1; i >= 0; i--) {
            const prior = odds[i];
            if (String(prior.eventKey) === String(row.eventKey) && String(prior.providerId) === String(row.providerId)) {
              prior.capturedAt = row.capturedAt;
              if (row.sourceQuoteAt !== null && row.sourceQuoteAt !== undefined) prior.sourceQuoteAt = row.sourceQuoteAt;
              break;
            }
          }
          continue;
        }
        oddsKeys.add(key);
        oddsState.set(stateKey, signature);
        odds.push(row);
        added++;
      }
      return added;
    },
    async saveSharpProps(eventRows) {
      let count = 0;
      for (const raw of Array.isArray(eventRows) ? eventRows : []) {
        if (!raw || !raw.eventKey) continue;
        const provider = String(raw.provider || "Pinnacle");
        const eventKey = String(raw.eventKey);
        for (let i = sharpProps.length - 1; i >= 0; i--) {
          if (String(sharpProps[i].provider) === provider && String(sharpProps[i].eventKey) === eventKey) sharpProps.splice(i, 1);
        }
        for (const p of Array.isArray(raw.props) ? raw.props : []) {
          if (!p || !p.player || !p.market) continue;
          sharpProps.push({
            provider, eventKey, sport: String(raw.sport || "other"), league: String(raw.league || ""),
            away: String(raw.away || ""), home: String(raw.home || ""), startMs: raw.startMs ?? null,
            capturedAt: Number(p.capturedAt ?? raw.capturedAt) || 0,
            player: String(p.player), market: String(p.market), line: p.line ?? null,
            overOdds: p.overOdds ?? null, underOdds: p.underOdds ?? null
          });
          count++;
        }
      }
      return count;
    },
    async getSharpProps(filter = {}) {
      const sinceMs = Number(filter.sinceMs) || 0;
      const eventKey = filter.eventKey ? String(filter.eventKey) : "";
      const provider = filter.provider ? String(filter.provider).toLowerCase() : "";
      return sharpProps.filter(r => Number(r.capturedAt) >= sinceMs &&
        (!eventKey || String(r.eventKey) === eventKey) &&
        (!provider || String(r.provider).toLowerCase() === provider))
        .map(r => ({ ...r }));
    },
    async getSharpSnapshots(filter = {}) {
      const limit = Math.max(1, Math.min(10000, Number(filter.limit) || 5000));
      return matchingSharp(filter).slice(-limit).map(r => ({ ...r }));
    },
    async getOddsSnapshots(filter = {}) {
      const limit = Math.max(1, Math.min(10000, Number(filter.limit) || 5000));
      return matchingOdds(filter).slice(-limit).map(r => ({ ...r }));
    },
    async getSharpFeedRows(filter = {}) {
      return compactFeedRows(sharp, r => {
        if (Number(r.capturedAt) < (Number(filter.sinceMs) || 0)) return false;
        if (filter.eventKey && String(r.eventKey) !== String(filter.eventKey)) return false;
        if (filter.provider && String(r.provider).toLowerCase() !== String(filter.provider).toLowerCase()) return false;
        if (filter.sport && String(r.sport || "").toLowerCase() !== String(filter.sport).toLowerCase()) return false;
        return true;
      }, clampFeedLimit(filter.limit), filter.nowMs);
    },
    async getOddsFeedRows(filter = {}) {
      return compactFeedRows(odds, r => {
        if (Number(r.capturedAt) < (Number(filter.sinceMs) || 0)) return false;
        if (filter.eventKey && String(r.eventKey) !== String(filter.eventKey)) return false;
        if (filter.providerId && String(r.providerId) !== String(filter.providerId)) return false;
        if (filter.sport && String(r.sport || "").toLowerCase() !== String(filter.sport).toLowerCase()) return false;
        return true;
      }, clampFeedLimit(filter.limit), filter.nowMs);
    },
    async recordRun(run) {
      const row = { ...run, id: ++runId };
      runs.push(row);
      if (runs.length > 200) runs.shift();
      return row;
    },
    async getLatestRun() {
      return runs.length ? { ...runs[runs.length - 1] } : null;
    },
    async saveClvSignal(sig) {
      if (!sig || !sig.eventKey || !sig.side) return 0;
      const key = clvKey(sig);
      const prev = clvSignals.get(key);
      if (!prev) { clvSignals.set(key, { ...sig }); return 1; }
      if (sig.closedAt && !prev.closedAt) {
        prev.closedAt = sig.closedAt;
        prev.closeProb = sig.closeProb;
        prev.clvPct = sig.clvPct;
        prev.updatedAt = sig.updatedAt || prev.updatedAt;
        return 1;
      }
      return 0;
    },
    async getClvSignals(filter = {}) {
      return Array.from(clvSignals.values()).filter(s =>
        (!filter.kind || s.kind === filter.kind) &&
        (!filter.provider || String(s.provider || "").toLowerCase() === String(filter.provider).toLowerCase()) &&
        (!filter.eventKey || String(s.eventKey) === String(filter.eventKey)) &&
        (filter.openOnly !== true || !s.closedAt)
      ).map(s => ({ ...s }));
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
      for (let i = sharpProps.length - 1; i >= 0; i--) {
        if (Number(sharpProps[i].capturedAt) < cutoff) { sharpProps.splice(i, 1); removed++; }
      }
      for (const [key, s] of clvSignals) {
        if (Number(s.takenAt) < cutoff) { clvSignals.delete(key); removed++; }
      }
      sharpState.clear();
      for (const row of sharp) sharpState.set(quoteStateKey("sharp", row), quoteSignature("sharp", row));
      oddsState.clear();
      for (const row of odds) oddsState.set(quoteStateKey("odds", row), quoteSignature("odds", row));
      for (let i = runs.length - 1; i >= 0; i--) {
        if (Number(runs[i].startedAt) < cutoff) { runs.splice(i, 1); removed++; }
      }
      return removed;
    }
  };
}

export function createD1Store(db) {
  if (!db || typeof db.prepare !== "function") throw new Error("D1 binding DB is required");
  let sourceQuoteColumn = null;
  async function saveChanged(kind, insertSql, rows, valuesFn, useSourceQuote = true) {
    const unique = [];
    const seen = new Set();
    for (const raw of Array.isArray(rows) ? rows : []) {
      if (!raw || typeof raw !== "object") continue;
      const key = kind === "sharp"
        ? `${raw.provider}|${raw.eventKey}|${raw.capturedAt}`
        : `${raw.eventKey}|${raw.providerId}|${raw.capturedAt}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(raw);
    }
    if (!unique.length) return 0;
    let state = new Map();
    let stateReady = true;
    try {
      const res = await db.prepare("SELECT provider, event_key, signature FROM quote_state WHERE kind = ?").bind(kind).all();
      for (const row of Array.isArray(res?.results) ? res.results : []) {
        if (!row || row.signature === undefined || row.signature === null) continue;
        state.set(`${String(row.provider || "")}|${String(row.event_key || "")}`, String(row.signature));
      }
    } catch (_) {
      stateReady = false;
      state = new Map();
    }
    const changed = unique.filter(row => state.get(quoteStateKey(kind, row)) !== quoteSignature(kind, row));
    const unchanged = unique.filter(row => state.get(quoteStateKey(kind, row)) === quoteSignature(kind, row));
    let changes = 0;
    for (const part of chunk(changed, 50)) {
      const snapshotStatements = part.map(row => db.prepare(insertSql).bind(...valuesFn(row)));
      const stateStatements = stateReady
        ? part.map(row => db.prepare(QUOTE_STATE_UPSERT).bind(
          kind,
          String(row.provider || row.providerId || ""),
          String(row.eventKey || ""),
          quoteSignature(kind, row),
          Number(row.capturedAt) || 0
        ))
        : [];
      const statements = snapshotStatements.concat(stateStatements);
      if (typeof db.batch === "function") {
        const results = await db.batch(statements);
        for (let i = 0; i < snapshotStatements.length; i++) {
          changes += Number(results?.[i]?.meta?.changes ?? 0);
        }
      } else {
        for (let i = 0; i < snapshotStatements.length; i++) {
          const res = await snapshotStatements[i].run();
          changes += Number(res?.meta?.changes ?? 0);
        }
        for (const stmt of stateStatements) await stmt.run();
      }
    }
    // Unchanged prices do not add snapshot rows, but their latest row must
    // carry the new observation time so fresh-quote gates keep a valid anchor.
    const touchSql = kind === "sharp"
      ? (useSourceQuote
        ? "UPDATE sharp_snapshots SET captured_at = ?, source_quote_at = COALESCE(?, source_quote_at) WHERE id = (SELECT id FROM sharp_snapshots WHERE provider = ? AND event_key = ? ORDER BY captured_at DESC, id DESC LIMIT 1)"
        : "UPDATE sharp_snapshots SET captured_at = ? WHERE id = (SELECT id FROM sharp_snapshots WHERE provider = ? AND event_key = ? ORDER BY captured_at DESC, id DESC LIMIT 1)")
      : (useSourceQuote
        ? "UPDATE odds_snapshots SET captured_at = ?, source_quote_at = COALESCE(?, source_quote_at) WHERE id = (SELECT id FROM odds_snapshots WHERE provider_id = ? AND event_key = ? ORDER BY captured_at DESC, id DESC LIMIT 1)"
        : "UPDATE odds_snapshots SET captured_at = ? WHERE id = (SELECT id FROM odds_snapshots WHERE provider_id = ? AND event_key = ? ORDER BY captured_at DESC, id DESC LIMIT 1)");
    for (const part of chunk(unchanged, 50)) {
      const touchStatements = part.map(row => db.prepare(touchSql).bind(
        Number(row.capturedAt) || 0,
        ...(useSourceQuote ? [row.sourceQuoteAt ?? null] : []),
        String(row.provider || row.providerId || ""),
        String(row.eventKey || "")
      ));
      const stateStatements = stateReady
        ? part.map(row => db.prepare(QUOTE_STATE_UPSERT).bind(
          kind,
          String(row.provider || row.providerId || ""),
          String(row.eventKey || ""),
          quoteSignature(kind, row),
          Number(row.capturedAt) || 0
        ))
        : [];
      const statements = touchStatements.concat(stateStatements);
      if (typeof db.batch === "function") {
        await db.batch(statements);
      } else {
        for (const stmt of statements) await stmt.run();
      }
    }
    return changes;
  }
  return {
    kind: "d1",
    async saveSharpSnapshots(rows) {
      if (sourceQuoteColumn === false) return saveChanged("sharp", SHARP_INSERT_LEGACY, rows, sharpValuesLegacy, false);
      try {
        const n = await saveChanged("sharp", SHARP_INSERT, rows, sharpValues, true);
        if (sourceQuoteColumn === null) sourceQuoteColumn = true;
        return n;
      } catch (err) {
        if (!/no such column.*source_quote_at/i.test(String(err?.message || err))) throw err;
        sourceQuoteColumn = false;
        return saveChanged("sharp", SHARP_INSERT_LEGACY, rows, sharpValuesLegacy, false);
      }
    },
    async saveOddsSnapshots(rows) {
      if (sourceQuoteColumn === false) return saveChanged("odds", ODDS_INSERT_LEGACY, rows, oddsValuesLegacy, false);
      try {
        const n = await saveChanged("odds", ODDS_INSERT, rows, oddsValues, true);
        if (sourceQuoteColumn === null) sourceQuoteColumn = true;
        return n;
      } catch (err) {
        if (!/no such column.*source_quote_at/i.test(String(err?.message || err))) throw err;
        sourceQuoteColumn = false;
        return saveChanged("odds", ODDS_INSERT_LEGACY, rows, oddsValuesLegacy, false);
      }
    },
    async getSharpSnapshots(filter = {}) {
      const where = ["captured_at >= ?"];
      const args = [Number(filter.sinceMs) || 0];
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      if (filter.provider) { where.push("lower(provider) = ?"); args.push(String(filter.provider).toLowerCase()); }
      const limit = Math.max(1, Math.min(10000, Number(filter.limit) || 5000));
      args.push(limit);
      const baseCols = "event_key, provider, sport, league, away, home, start_ms, captured_at, source,";
      const sql = `SELECT ${sourceQuoteColumn === false ? baseCols : baseCols.replace("captured_at, source,", "captured_at, source_quote_at, source,")}
        home_ml, away_ml, draw_ml, spread, spread_odds, total, over_odds, under_odds, is_closing
        FROM sharp_snapshots WHERE ${where.join(" AND ")} ORDER BY captured_at DESC, id DESC LIMIT ?`;
      let res;
      try { res = await db.prepare(sql).bind(...args).all(); }
      catch (err) {
        if (!/no such column.*source_quote_at/i.test(String(err?.message || err))) throw err;
        sourceQuoteColumn = false;
        res = await db.prepare(`SELECT ${baseCols}
          home_ml, away_ml, draw_ml, spread, spread_odds, total, over_odds, under_odds, is_closing
          FROM sharp_snapshots WHERE ${where.join(" AND ")} ORDER BY captured_at DESC, id DESC LIMIT ?`).bind(...args).all();
      }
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
      const baseCols = "event_key, provider_id, provider_name, sport, league, away, home, start_ms, captured_at,";
      const sql = `SELECT ${sourceQuoteColumn === false ? baseCols : `${baseCols} source_quote_at,`}
        home_ml, away_ml, draw_ml, spread, total, is_pregame, is_closing
        FROM odds_snapshots WHERE ${where.join(" AND ")} ORDER BY captured_at DESC, id DESC LIMIT ?`;
      let res;
      try { res = await db.prepare(sql).bind(...args).all(); }
      catch (err) {
        if (!/no such column.*source_quote_at/i.test(String(err?.message || err))) throw err;
        res = await db.prepare(`SELECT ${baseCols}
          home_ml, away_ml, draw_ml, spread, total, is_pregame, is_closing
          FROM odds_snapshots WHERE ${where.join(" AND ")} ORDER BY captured_at DESC, id DESC LIMIT ?`).bind(...args).all();
      }
      const rows = Array.isArray(res?.results) ? res.results.map(mapOddsRow).filter(Boolean) : [];
      return rows.reverse();
    },
    async getSharpFeedRows(filter = {}) {
      const where = ["captured_at >= ?"];
      const args = [Number(filter.sinceMs) || 0];
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      if (filter.provider) { where.push("lower(provider) = ?"); args.push(String(filter.provider).toLowerCase()); }
      if (filter.sport) { where.push("lower(sport) = ?"); args.push(String(filter.sport).toLowerCase()); }
      const nowMs = Number.isFinite(Number(filter.nowMs)) ? Number(filter.nowMs) : Date.now();
      args.push(nowMs, nowMs, Math.max(1, Math.min(500, Number(filter.limit) || 200)));
      const baseSql = quoteSqlFor(SHARP_FEED_SQL, sourceQuoteColumn !== false);
      let res;
      try { res = await db.prepare(baseSql.replace("%WHERE%", where.join(" AND "))).bind(...args).all(); }
      catch (err) {
        if (!/no such column.*source_quote_at/i.test(String(err?.message || err))) throw err;
        sourceQuoteColumn = false;
        res = await db.prepare(quoteSqlFor(SHARP_FEED_SQL, false).replace("%WHERE%", where.join(" AND "))).bind(...args).all();
      }
      return Array.isArray(res?.results) ? res.results.map(mapCompactSharp).filter(Boolean) : [];
    },
    async getOddsFeedRows(filter = {}) {
      const where = ["captured_at >= ?"];
      const args = [Number(filter.sinceMs) || 0];
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      if (filter.providerId) { where.push("provider_id = ?"); args.push(String(filter.providerId)); }
      if (filter.sport) { where.push("lower(sport) = ?"); args.push(String(filter.sport).toLowerCase()); }
      const nowMs = Number.isFinite(Number(filter.nowMs)) ? Number(filter.nowMs) : Date.now();
      args.push(nowMs, nowMs, Math.max(1, Math.min(500, Number(filter.limit) || 200)));
      const baseSql = quoteSqlFor(ODDS_FEED_SQL, sourceQuoteColumn !== false);
      let res;
      try { res = await db.prepare(baseSql.replace("%WHERE%", where.join(" AND "))).bind(...args).all(); }
      catch (err) {
        if (!/no such column.*source_quote_at/i.test(String(err?.message || err))) throw err;
        sourceQuoteColumn = false;
        res = await db.prepare(quoteSqlFor(ODDS_FEED_SQL, false).replace("%WHERE%", where.join(" AND "))).bind(...args).all();
      }
      return Array.isArray(res?.results) ? res.results.map(mapCompactOdds).filter(Boolean) : [];
    },
    async saveSharpProps(eventRows) {
      let count = 0;
      for (const raw of Array.isArray(eventRows) ? eventRows : []) {
        if (!raw || !raw.eventKey) continue;
        const provider = String(raw.provider || "Pinnacle");
        const eventKey = String(raw.eventKey);
        const statements = [
          db.prepare("DELETE FROM sharp_props WHERE provider = ? AND event_key = ?").bind(provider, eventKey)
        ];
        const insert = db.prepare(`INSERT INTO sharp_props
          (provider, event_key, sport, league, away, home, start_ms, captured_at, player, market, line, over_odds, under_odds)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(provider, event_key, player, market, line) DO UPDATE SET
          sport = excluded.sport, league = excluded.league, away = excluded.away, home = excluded.home,
          start_ms = excluded.start_ms, captured_at = excluded.captured_at,
          over_odds = excluded.over_odds, under_odds = excluded.under_odds`);
        for (const p of Array.isArray(raw.props) ? raw.props : []) {
          if (!p || !p.player || !p.market) continue;
          statements.push(insert.bind(
            provider, eventKey, String(raw.sport || "other"), String(raw.league || ""),
            String(raw.away || ""), String(raw.home || ""), raw.startMs ?? null,
            Number(p.capturedAt ?? raw.capturedAt) || 0, String(p.player), String(p.market),
            p.line ?? null, p.overOdds ?? null, p.underOdds ?? null
          ));
          count++;
        }
        if (typeof db.batch === "function") await db.batch(statements);
        else for (const stmt of statements) await stmt.run();
      }
      return count;
    },
    async getSharpProps(filter = {}) {
      const where = ["captured_at >= ?"];
      const args = [Number(filter.sinceMs) || 0];
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      if (filter.provider) { where.push("lower(provider) = ?"); args.push(String(filter.provider).toLowerCase()); }
      const sql = `SELECT provider, event_key, sport, league, away, home, start_ms, captured_at, player, market, line, over_odds, under_odds
        FROM sharp_props WHERE ${where.join(" AND ")} ORDER BY id ASC LIMIT 10000`;
      const res = await db.prepare(sql).bind(...args).all();
      return (Array.isArray(res?.results) ? res.results : []).map(r => ({
        provider: r.provider, eventKey: r.event_key, sport: r.sport, league: r.league,
        away: r.away, home: r.home, startMs: r.start_ms ?? null, capturedAt: Number(r.captured_at) || 0,
        player: r.player, market: r.market, line: r.line ?? null,
        overOdds: r.over_odds ?? null, underOdds: r.under_odds ?? null
      }));
    },
    async recordRun(run) {
      const res = await db.prepare(
        "INSERT INTO collector_runs (started_at, finished_at, odds_count, sharp_count, errors, warnings, ok) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).bind(
        Number(run.startedAt) || 0, Number(run.finishedAt) || 0,
        Number(run.oddsCount) || 0, Number(run.sharpCount) || 0,
        String(run.errors || ""), String(run.warnings || ""), run.ok ? 1 : 0
      ).run();
      return { ...run, id: res?.meta?.last_row_id ?? null };
    },
    async getLatestRun() {
      const row = await db.prepare(
        "SELECT id, started_at, finished_at, odds_count, sharp_count, errors, warnings, ok FROM collector_runs ORDER BY id DESC LIMIT 1"
      ).first();
      return mapRunRow(row);
    },
    async getClvSignals(filter = {}) {
      const where = ["1=1"];
      const args = [];
      if (filter.kind) { where.push("kind = ?"); args.push(String(filter.kind)); }
      if (filter.provider) { where.push("lower(provider) = ?"); args.push(String(filter.provider).toLowerCase()); }
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      if (filter.openOnly === true) where.push("closed_at IS NULL");
      const res = await db.prepare(`SELECT kind, provider, event_key, market, side, event_start_ms, opened_at, open_prob,
        taken_at, taken_prob, closed_at, close_prob, clv_pct, source, updated_at FROM clv_signals WHERE ${where.join(" AND ")} ORDER BY id ASC LIMIT 10000`)
        .bind(...args).all();
      return (Array.isArray(res?.results) ? res.results : []).map(r => ({
        kind: r.kind, provider: r.provider, eventKey: r.event_key, market: r.market, side: r.side,
        eventStartMs: r.event_start_ms ?? null, openedAt: r.opened_at ?? null, openProb: r.open_prob ?? null,
        takenAt: Number(r.taken_at) || 0, takenProb: r.taken_prob ?? null,
        closedAt: r.closed_at ?? null, closeProb: r.close_prob ?? null, clvPct: r.clv_pct ?? null,
        source: r.source || "", updatedAt: Number(r.updated_at) || 0
      }));
    },
    async saveClvSignal(sig) {
      if (!sig || !sig.eventKey || !sig.side) return 0;
      const kind = String(sig.kind || "sharp");
      const provider = String(sig.provider || "Pinnacle");
      const market = String(sig.market || "moneyline");
      const side = String(sig.side);
      const existing = await db.prepare("SELECT id, closed_at, opened_at, open_prob, event_start_ms FROM clv_signals WHERE kind = ? AND provider = ? AND event_key = ? AND market = ? AND side = ? LIMIT 1")
        .bind(kind, provider, sig.eventKey, market, side).first();
      if (existing) {
        if (sig.closedAt && !existing.closed_at) {
          await db.prepare("UPDATE clv_signals SET closed_at = ?, close_prob = ?, clv_pct = ?, updated_at = ? WHERE id = ?")
            .bind(Number(sig.closedAt) || 0, sig.closeProb ?? null, sig.clvPct ?? null, Number(sig.updatedAt) || Date.now(), existing.id).run();
          return 1;
        }
        return 0;
      }
      await db.prepare(`INSERT INTO clv_signals
        (kind, provider, event_key, market, side, event_start_ms, opened_at, open_prob, taken_at, taken_prob, closed_at, close_prob, clv_pct, source, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(kind, provider, String(sig.eventKey), market, side, sig.eventStartMs ?? null, sig.openedAt ?? null, sig.openProb ?? null,
          Number(sig.takenAt) || 0, sig.takenProb ?? null, sig.closedAt ?? null, sig.closeProb ?? null, sig.clvPct ?? null,
          String(sig.source || ""), Number(sig.updatedAt) || Number(sig.takenAt) || Date.now()).run();
      return 1;
    },
    async prune(cutoffMs) {
      const cutoff = Number(cutoffMs) || 0;
      let removed = 0;
      for (const sql of [
        "DELETE FROM sharp_snapshots WHERE captured_at < ?",
        "DELETE FROM odds_snapshots WHERE captured_at < ?",
        "DELETE FROM quote_state WHERE updated_at < ?",
        "DELETE FROM collector_runs WHERE started_at < ?",
        "DELETE FROM sharp_props WHERE captured_at < ?",
        "DELETE FROM clv_signals WHERE taken_at < ?"
      ]) {
        try {
          const res = await db.prepare(sql).bind(cutoff).run();
          removed += Number(res?.meta?.changes ?? 0);
        } catch (err) {
          if (/quote_state|sharp_props|clv_signals/.test(sql)) continue;
          throw err;
        }
      }
      return removed;
    }
  };
}

/** Wrap primary and fallback stores. Fallback is used only after an error. */
export function createFailoverStore(primary, secondary) {
  if (!secondary) return primary;
  const methods = [
    "saveSharpSnapshots", "saveOddsSnapshots", "getSharpSnapshots", "getOddsSnapshots",
    "getSharpFeedRows", "getOddsFeedRows", "recordRun", "getLatestRun", "prune",
    "saveClvSignal", "getClvSignals"
  ];
  const store = {
    kind: primary.kind === "d1" ? "d1-failover" : `${primary.kind}-failover`,
    primaryKind: primary.kind,
    fallbackKind: secondary.kind
  };
  for (const name of methods) {
    if (typeof primary[name] !== "function" || typeof secondary[name] !== "function") continue;
    store[name] = async (...args) => {
      try {
        return await primary[name](...args);
      } catch (primaryError) {
        try {
          return await secondary[name](...args);
        } catch (_) {
          throw primaryError;
        }
      }
    };
  }
  return store;
}
