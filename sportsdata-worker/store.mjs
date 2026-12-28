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
   home_ml, away_ml, draw_ml, spread, spread_odds, away_spread_odds, total, over_odds, under_odds, is_closing)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const ODDS_INSERT = `INSERT OR IGNORE INTO odds_snapshots
  (event_key, provider_id, provider_name, sport, league, away, home, start_ms, captured_at, source_quote_at,
   home_ml, away_ml, draw_ml, spread, total, is_pregame, is_closing)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const QUOTE_STATE_UPSERT = `INSERT INTO quote_state
  (kind, provider, event_key, signature, updated_at) VALUES (?, ?, ?, ?, ?)
  ON CONFLICT(kind, provider, event_key) DO UPDATE SET
  signature = excluded.signature, updated_at = excluded.updated_at`;

const SHARP_FEED_SQL = `WITH filtered AS (
  SELECT id, event_key, provider, sport, league, away, home, start_ms, captured_at, source_quote_at, source,
    home_ml, away_ml, draw_ml, spread, spread_odds, away_spread_odds, total, over_odds, under_odds, is_closing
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
  home_ml, away_ml, draw_ml, spread, spread_odds, away_spread_odds, total, over_odds, under_odds, is_closing,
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
    r.spread ?? null, r.spreadOdds ?? null, r.awaySpreadOdds ?? null, r.total ?? null, r.overOdds ?? null, r.underOdds ?? null,
    r.isClosing ? 1 : 0
  ];
}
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
    spread: r.spread ?? null, spreadOdds: r.spread_odds ?? null, awaySpreadOdds: r.away_spread_odds ?? null, total: r.total ?? null,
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
  const propClvPositions = new Map();
  for (const p of Array.isArray(seed.propClvPositions) ? seed.propClvPositions : []) propClvPositions.set(String(p.positionKey), { ...p });
  const propQuotes = Array.isArray(seed.propQuotes) ? seed.propQuotes.map(r => ({ ...r })) : [];
  const propCloses = new Map();
  const propCloseKey = (r) => `${r.eventId || r.event_id}|${r.playerKey || r.player_key}|${r.market}|${Number(r.line)}|${r.book}`;
  for (const c of Array.isArray(seed.propCloses) ? seed.propCloses : []) propCloses.set(propCloseKey(c), { ...c });
  let propQuoteSeq = propQuotes.length;
  const playerBaselines = new Map();
  for (const b of Array.isArray(seed.playerBaselines) ? seed.playerBaselines : []) playerBaselines.set(String(b.baselineKey), { ...b });
  const runs = Array.isArray(seed.runs) ? seed.runs.slice() : [];
  const bootSnapshots = Array.isArray(seed.bootSnapshots) ? seed.bootSnapshots.map(r => ({ ...r })) : [];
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
        const incoming = (Array.isArray(raw.props) ? raw.props : []).filter(p => p && p.player && p.market);
        // An empty or failed props fetch must not erase the last good prop lines.
        if (!incoming.length) continue;
        const provider = String(raw.provider || "Pinnacle");
        const eventKey = String(raw.eventKey);
        for (let i = sharpProps.length - 1; i >= 0; i--) {
          if (String(sharpProps[i].provider) === provider && String(sharpProps[i].eventKey) === eventKey) sharpProps.splice(i, 1);
        }
        for (const p of incoming) {
          sharpProps.push({
            provider, eventKey, sport: String(raw.sport || "other"), league: String(raw.league || ""),
            away: String(raw.away || ""), home: String(raw.home || ""), startMs: raw.startMs ?? null,
            capturedAt: Number(p.capturedAt ?? raw.capturedAt) || 0,
            sourceQuoteAt: p.sourceQuoteAt ?? raw.sourceQuoteAt ?? null,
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
    async saveBootSnapshot(payload, builtAt) {
      const row = { builtAt: Number(builtAt) || Date.now(), payload: payload && typeof payload === "object" ? { ...payload } : payload, etag: "" };
      const body = JSON.stringify(row.payload);
      let hash = 0;
      for (let i = 0; i < body.length; i++) hash = ((hash << 5) - hash + body.charCodeAt(i)) | 0;
      row.etag = `"${Math.abs(hash).toString(16)}"`;
      bootSnapshots.push(row);
      if (bootSnapshots.length > 50) bootSnapshots.shift();
      return row;
    },
    async getLatestBootSnapshot() {
      return bootSnapshots.length ? { ...bootSnapshots[bootSnapshots.length - 1] } : null;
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
    async savePropClvPositions(rows) {
      let n = 0;
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row || !row.positionKey) continue;
        propClvPositions.set(String(row.positionKey), { ...row });
        n++;
      }
      return n;
    },
    async getPropClvPositions(filter = {}) {
      const limit = Math.max(1, Math.min(100000, Number(filter.limit) || 100000));
      const beforeMs = Number(filter.beforeMs) || 0;
      return Array.from(propClvPositions.values()).filter(p =>
        (!filter.eventId || String(p.eventId) === String(filter.eventId)) &&
        (filter.settledOnly !== true || p.settledAt) &&
        (filter.unsettledOnly !== true || !p.settledAt) &&
        (!beforeMs || ((Number(p.startMs) || 0) > 0 && Number(p.startMs) <= beforeMs))
      ).slice(0, limit).map(p => ({ ...p }));
    },
    async savePlayerBaselines(rows) {
      let n = 0;
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row) continue;
        const key = String(row.baselineKey || `${String(row.sport || "")}|${String(row.league || "")}|${String(row.normalizedPlayer || row.player || "")}`).toLowerCase();
        if (!key) continue;
        playerBaselines.set(key, { ...row, baselineKey: key });
        n++;
      }
      return n;
    },
    async getPlayerBaselines(filter = {}) {
      const limit = Math.max(1, Math.min(5000, Number(filter.limit) || 1000));
      const sinceMs = Number(filter.sinceMs) || 0;
      const player = String(filter.player || "").toLowerCase();
      const league = String(filter.league || "").toLowerCase();
      const sport = String(filter.sport || "").toLowerCase();
      return Array.from(playerBaselines.values()).filter(b =>
        Number(b.updatedAt) >= sinceMs &&
        (!player || String(b.normalizedPlayer || b.player || "").toLowerCase().includes(player)) &&
        (!league || String(b.league || "").toLowerCase() === league) &&
        (!sport || String(b.sport || "").toLowerCase() === sport)
      ).slice(0, limit).map(b => ({ ...b }));
    },
    async savePropQuotes(rows) {
      let n = 0;
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row || !row.eventId || !row.playerKey || !row.market) continue;
        propQuotes.push({ ...row, id: ++propQuoteSeq });
        n++;
      }
      return n;
    },
    async getDuePropQuoteCloses(nowMs, limit = 5000) {
      const due = propQuotes.filter(q => Number(q.startTs) > 0 && Number(q.startTs) <= Number(nowMs) && Number(q.quotedTs) <= Number(q.startTs));
      const latest = new Map();
      for (const q of due) {
        const key = `${q.eventId}|${q.playerKey}|${q.market}|${Number(q.line)}|${q.book}`;
        const prev = latest.get(key);
        if (!prev || Number(q.quotedTs) > Number(prev.quotedTs) || (Number(q.quotedTs) === Number(prev.quotedTs) && Number(q.id || 0) >= Number(prev.id || 0))) latest.set(key, q);
      }
      return Array.from(latest.values()).slice(0, Math.max(1, Number(limit) || 5000)).map(q => ({ ...q }));
    },
    async savePropCloses(rows) {
      let n = 0;
      for (const row of Array.isArray(rows) ? rows : []) {
        if (!row || !row.eventId || !row.playerKey || !row.market) continue;
        const key = propCloseKey(row);
        if (propCloses.has(key)) continue;
        propCloses.set(key, { ...row });
        n++;
      }
      return n;
    },
    async getPropCloses(filter = {}) {
      const limit = Math.max(1, Math.min(100000, Number(filter.limit) || 100000));
      return Array.from(propCloses.values()).filter(c =>
        (!filter.eventId || String(c.eventId) === String(filter.eventId)) &&
        (!filter.market || String(c.market) === String(filter.market))
      ).slice(0, limit).map(c => ({ ...c }));
    },
    async countPropQuotes() {
      return propQuotes.length;
    },
    async countPropClosesByMarket() {
      const counts = new Map();
      for (const c of propCloses.values()) counts.set(c.market, (counts.get(c.market) || 0) + 1);
      return Array.from(counts.entries()).map(([market, count]) => ({ market, count })).sort((a, b) => b.count - a.count);
    },
    async prune(cutoffMs) {
      const cutoff = Number(cutoffMs) || 0;
      let removed = 0;
      for (let i = propQuotes.length - 1; i >= 0; i--) {
        if (Number(propQuotes[i].quotedTs) < cutoff) { propQuotes.splice(i, 1); removed++; }
      }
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
  async function saveChanged(kind, insertSql, rows, valuesFn) {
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
      ? "UPDATE sharp_snapshots SET captured_at = ?, source_quote_at = COALESCE(?, source_quote_at) WHERE id = (SELECT id FROM sharp_snapshots WHERE provider = ? AND event_key = ? ORDER BY captured_at DESC, id DESC LIMIT 1)"
      : "UPDATE odds_snapshots SET captured_at = ?, source_quote_at = COALESCE(?, source_quote_at) WHERE id = (SELECT id FROM odds_snapshots WHERE provider_id = ? AND event_key = ? ORDER BY captured_at DESC, id DESC LIMIT 1)";
    for (const part of chunk(unchanged, 50)) {
      const touchStatements = part.map(row => db.prepare(touchSql).bind(
        Number(row.capturedAt) || 0,
        row.sourceQuoteAt ?? null,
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
      return saveChanged("sharp", SHARP_INSERT, rows, sharpValues);
    },
    async saveOddsSnapshots(rows) {
      return saveChanged("odds", ODDS_INSERT, rows, oddsValues);
    },
    async getSharpSnapshots(filter = {}) {
      const where = ["captured_at >= ?"];
      const args = [Number(filter.sinceMs) || 0];
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      if (filter.provider) { where.push("lower(provider) = ?"); args.push(String(filter.provider).toLowerCase()); }
      const limit = Math.max(1, Math.min(10000, Number(filter.limit) || 5000));
      args.push(limit);
      const sql = `SELECT event_key, provider, sport, league, away, home, start_ms, captured_at, source_quote_at, source,
        home_ml, away_ml, draw_ml, spread, spread_odds, away_spread_odds, total, over_odds, under_odds, is_closing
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
      const sql = `SELECT event_key, provider_id, provider_name, sport, league, away, home, start_ms, captured_at, source_quote_at,
        home_ml, away_ml, draw_ml, spread, total, is_pregame, is_closing
        FROM odds_snapshots WHERE ${where.join(" AND ")} ORDER BY captured_at DESC, id DESC LIMIT ?`;
      const res = await db.prepare(sql).bind(...args).all();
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
      const res = await db.prepare(SHARP_FEED_SQL.replace("%WHERE%", where.join(" AND "))).bind(...args).all();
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
      const res = await db.prepare(ODDS_FEED_SQL.replace("%WHERE%", where.join(" AND "))).bind(...args).all();
      return Array.isArray(res?.results) ? res.results.map(mapCompactOdds).filter(Boolean) : [];
    },
    async saveSharpProps(eventRows) {
      let count = 0;
      for (const raw of Array.isArray(eventRows) ? eventRows : []) {
        if (!raw || !raw.eventKey) continue;
        const incoming = (Array.isArray(raw.props) ? raw.props : []).filter(p => p && p.player && p.market);
        // An empty or failed props fetch must not erase the last good prop lines.
        if (!incoming.length) continue;
        const provider = String(raw.provider || "Pinnacle");
        const eventKey = String(raw.eventKey);
        const statements = [
          db.prepare("DELETE FROM sharp_props WHERE provider = ? AND event_key = ?").bind(provider, eventKey)
        ];
        const insert = db.prepare(`INSERT INTO sharp_props
          (provider, event_key, sport, league, away, home, start_ms, captured_at, source_quote_at, player, market, line, over_odds, under_odds)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(provider, event_key, player, market, line) DO UPDATE SET
          sport = excluded.sport, league = excluded.league, away = excluded.away, home = excluded.home,
          start_ms = excluded.start_ms, captured_at = excluded.captured_at, source_quote_at = excluded.source_quote_at,
          over_odds = excluded.over_odds, under_odds = excluded.under_odds`);
        for (const p of incoming) {
          statements.push(insert.bind(
            provider, eventKey, String(raw.sport || "other"), String(raw.league || ""),
            String(raw.away || ""), String(raw.home || ""), raw.startMs ?? null,
            Number(p.capturedAt ?? raw.capturedAt) || 0, p.sourceQuoteAt ?? raw.sourceQuoteAt ?? null,
            String(p.player), String(p.market), p.line ?? null, p.overOdds ?? null, p.underOdds ?? null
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
      const sql = `SELECT provider, event_key, sport, league, away, home, start_ms, captured_at, source_quote_at, player, market, line, over_odds, under_odds
        FROM sharp_props WHERE ${where.join(" AND ")} ORDER BY id ASC LIMIT 10000`;
      const res = await db.prepare(sql).bind(...args).all();
      return (Array.isArray(res?.results) ? res.results : []).map(r => ({
        provider: r.provider, eventKey: r.event_key, sport: r.sport, league: r.league,
        away: r.away, home: r.home, startMs: r.start_ms ?? null, capturedAt: Number(r.captured_at) || 0,
        sourceQuoteAt: r.source_quote_at ?? null,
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
    async saveBootSnapshot(payload, builtAt) {
      const body = JSON.stringify(payload && typeof payload === "object" ? payload : {});
      const now = Number(builtAt) || Date.now();
      try {
        const res = await db.prepare("INSERT INTO boot_snapshots (built_at, payload, etag) VALUES (?, ?, ?)")
          .bind(now, body, "").run();
        return { builtAt: now, payload, id: res?.meta?.last_row_id ?? null };
      } catch (_) {
        return { builtAt: now, payload };
      }
    },
    async getLatestBootSnapshot() {
      try {
        const row = await db.prepare("SELECT built_at, payload, etag FROM boot_snapshots ORDER BY id DESC LIMIT 1").first();
        if (!row) return null;
        let payload = null;
        try { payload = JSON.parse(row.payload); } catch (_) { payload = null; }
        return { builtAt: Number(row.built_at) || 0, payload, etag: row.etag || "" };
      } catch (_) {
        return null;
      }
    },
    async getClvSignals(filter = {}) {
      const where = ["1=1"];
      const args = [];
      if (filter.kind) { where.push("kind = ?"); args.push(String(filter.kind)); }
      if (filter.provider) { where.push("lower(provider) = ?"); args.push(String(filter.provider).toLowerCase()); }
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      if (filter.openOnly === true) where.push("closed_at IS NULL");
      const res = await db.prepare(`SELECT kind, provider, event_key, market, side, event_start_ms, opened_at, open_prob,
        taken_at, taken_prob, taken_line, closed_at, close_prob, clv_pct, source, updated_at FROM clv_signals WHERE ${where.join(" AND ")} ORDER BY id ASC LIMIT 10000`)
        .bind(...args).all();
      return (Array.isArray(res?.results) ? res.results : []).map(r => ({
        kind: r.kind, provider: r.provider, eventKey: r.event_key, market: r.market, side: r.side,
        eventStartMs: r.event_start_ms ?? null, openedAt: r.opened_at ?? null, openProb: r.open_prob ?? null,
        takenAt: Number(r.taken_at) || 0, takenProb: r.taken_prob ?? null, takenLine: r.taken_line ?? null,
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
        (kind, provider, event_key, market, side, event_start_ms, opened_at, open_prob, taken_at, taken_prob, taken_line, closed_at, close_prob, clv_pct, source, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(kind, provider, String(sig.eventKey), market, side, sig.eventStartMs ?? null, sig.openedAt ?? null, sig.openProb ?? null,
          Number(sig.takenAt) || 0, sig.takenProb ?? null, sig.takenLine ?? null,
          sig.closedAt ?? null, sig.closeProb ?? null, sig.clvPct ?? null,
          String(sig.source || ""), Number(sig.updatedAt) || Number(sig.takenAt) || Date.now()).run();
      return 1;
    },
    async saveForwardPick(pick) {
      if (!pick || !pick.eventKey || !pick.market || !(pick.kickoffAt > pick.predictionAt)) return false;
      const res = await db.prepare(`INSERT OR IGNORE INTO forward_predictions
        (event_key, league, sport, matchup, side, market, prediction_at, kickoff_at, received_at, params_hash,
         model_probability, market_probability, sharp_event_key, sharp_home_ml, sharp_away_ml, sharp_captured_at,
         quote_json, params_json, record_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(
          String(pick.eventKey), String(pick.league || ""), String(pick.sport || ""), String(pick.matchup || ""),
          String(pick.side || "HOME"), String(pick.market || "moneyline-two-way"),
          Number(pick.predictionAt) || 0, Number(pick.kickoffAt) || 0, Number(pick.receivedAt) || 0, String(pick.paramsHash || ""),
          Number(pick.modelProbability), Number(pick.marketProbability), String(pick.sharpEventKey || ""),
          pick.sharpHomeMl ?? null, pick.sharpAwayMl ?? null, pick.sharpCapturedAt ?? null,
          String(pick.quoteJson || ""), String(pick.paramsJson || "{}"), String(pick.recordJson || "{}")
        ).run();
      return Number(res?.meta?.changes || 0) > 0;
    },
    async getForwardPicks(filter = {}) {
      const where = [];
      const args = [];
      if (filter.sinceMs) { where.push("prediction_at >= ?"); args.push(Number(filter.sinceMs) || 0); }
      if (filter.eventKey) { where.push("event_key = ?"); args.push(String(filter.eventKey)); }
      const limit = Math.max(1, Math.min(2000, Number(filter.limit) || 500));
      args.push(limit);
      const sql = `SELECT event_key, league, sport, matchup, side, market, prediction_at, kickoff_at, received_at, params_hash,
        model_probability, market_probability, sharp_event_key, sharp_home_ml, sharp_away_ml, sharp_captured_at,
        quote_json, params_json, record_json
        FROM forward_predictions ${where.length ? "WHERE " + where.join(" AND ") : ""}
        ORDER BY prediction_at DESC, id DESC LIMIT ?`;
      const res = await db.prepare(sql).bind(...args).all();
      const parse = (raw, fallback) => { try { return raw ? JSON.parse(raw) : fallback; } catch (_) { return fallback; } };
      return (Array.isArray(res?.results) ? res.results : []).map(r => ({
        eventKey: r.event_key, league: r.league, sport: r.sport, matchup: r.matchup, side: r.side, market: r.market,
        predictionAt: Number(r.prediction_at) || 0, kickoffAt: Number(r.kickoff_at) || 0, receivedAt: Number(r.received_at) || 0,
        paramsHash: r.params_hash, modelProbability: Number(r.model_probability), marketProbability: Number(r.market_probability),
        sharpEventKey: r.sharp_event_key || "", sharpHomeMl: r.sharp_home_ml ?? null, sharpAwayMl: r.sharp_away_ml ?? null,
        sharpCapturedAt: r.sharp_captured_at ?? null,
        quote: parse(r.quote_json, null), params: parse(r.params_json, {}), record: parse(r.record_json, null)
      }));
    },
    async savePropClvPositions(rows) {
      const cols = ["position_key", "event_id", "event_key", "sport", "league", "away", "home", "start_ms",
        "normalized_player", "player", "market_key", "market", "line", "open_prob", "open_over_odds", "open_under_odds", "open_at",
        "take_side", "take_prob", "take_odds", "take_at", "take_source", "close_prob", "close_over_odds", "close_under_odds", "close_at",
        "prop_close_prob", "prop_close_at", "close_anchor", "book_count", "books", "actual", "outcome", "settled_at", "clv_pct", "updated_at"];
      const sql = `INSERT INTO prop_clv_positions (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})
        ON CONFLICT(position_key) DO UPDATE SET
        ${cols.filter(c => c !== "position_key").map(c => `${c} = excluded.${c}`).join(", ")}`;
      let n = 0;
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || !r.positionKey) continue;
        const books = Array.isArray(r.books) ? JSON.stringify(r.books) : (r.books ?? null);
        await db.prepare(sql).bind(
          String(r.positionKey), String(r.eventId || ""), r.eventKey ?? null, r.sport ?? null, r.league ?? null,
          r.away ?? null, r.home ?? null, r.startMs ?? null, String(r.normalizedPlayer || ""), r.player ?? null,
          String(r.marketKey || ""), r.market ?? null, r.line ?? null, r.openProb ?? null, r.openOverOdds ?? null,
          r.openUnderOdds ?? null, r.openAt ?? null, r.takeSide ?? null, r.takeProb ?? null, r.takeOdds ?? null,
          r.takeAt ?? null, r.takeSource ?? null, r.closeProb ?? null, r.closeOverOdds ?? null, r.closeUnderOdds ?? null,
          r.closeAt ?? null, r.propCloseProb ?? r.closeProb ?? null, r.propCloseAt ?? r.closeAt ?? null, r.closeAnchor ?? null,
          Number(r.bookCount) || 0, books, r.actual ?? null, r.outcome ?? null, r.settledAt ?? null,
          r.clvPct ?? null, Number(r.updatedAt) || Date.now()
        ).run();
        n++;
      }
      return n;
    },
    async getPropClvPositions(filter = {}) {
      const where = [];
      const args = [];
      if (filter.eventId) { where.push("event_id = ?"); args.push(String(filter.eventId)); }
      if (filter.settledOnly === true) where.push("settled_at IS NOT NULL");
      if (filter.unsettledOnly === true) where.push("settled_at IS NULL");
      if (Number(filter.beforeMs) > 0) { where.push("start_ms IS NOT NULL AND start_ms <= ?"); args.push(Number(filter.beforeMs)); }
      const limit = Math.max(1, Math.min(100000, Number(filter.limit) || 100000));
      args.push(limit);
      const res = await db.prepare(`SELECT * FROM prop_clv_positions ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY updated_at DESC, position_key ASC LIMIT ?`).bind(...args).all();
      return (Array.isArray(res?.results) ? res.results : []).map(r => {
        let books = r.books;
        if (typeof r.books === "string" && r.books) { try { books = JSON.parse(r.books); } catch (_) { books = r.books; } }
        return {
          positionKey: r.position_key, eventId: r.event_id, eventKey: r.event_key, sport: r.sport, league: r.league,
          away: r.away, home: r.home, startMs: r.start_ms, normalizedPlayer: r.normalized_player, player: r.player,
          marketKey: r.market_key, market: r.market, line: r.line, openProb: r.open_prob, openOverOdds: r.open_over_odds,
          openUnderOdds: r.open_under_odds, openAt: r.open_at, takeSide: r.take_side, takeProb: r.take_prob,
          takeOdds: r.take_odds, takeAt: r.take_at, takeSource: r.take_source, closeProb: r.close_prob,
          closeOverOdds: r.close_over_odds, closeUnderOdds: r.close_under_odds, closeAt: r.close_at,
          propCloseProb: r.prop_close_prob ?? r.close_prob, propCloseAt: r.prop_close_at ?? r.close_at, closeAnchor: r.close_anchor ?? null,
          bookCount: Number(r.book_count) || 0, books, actual: r.actual, outcome: r.outcome,
          settledAt: r.settled_at, clvPct: r.clv_pct, updatedAt: r.updated_at
        };
      });
    },
    async savePlayerBaselines(rows) {
      const sql = `INSERT INTO player_baselines
        (baseline_key, sport, league, player, normalized_player, team, position, games_played, per36, usage, season_avg, rolling_avg, sd, payload, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(baseline_key) DO UPDATE SET
        sport = excluded.sport, league = excluded.league, player = excluded.player, normalized_player = excluded.normalized_player,
        team = excluded.team, position = excluded.position, games_played = excluded.games_played, per36 = excluded.per36,
        usage = excluded.usage, season_avg = excluded.season_avg, rolling_avg = excluded.rolling_avg, sd = excluded.sd,
        payload = excluded.payload, updated_at = excluded.updated_at`;
      let n = 0;
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r) continue;
        const key = String(r.baselineKey || `${String(r.sport || "")}|${String(r.league || "")}|${String(r.normalizedPlayer || r.player || "")}`).toLowerCase();
        if (!key) continue;
        const payload = typeof r.payload === "string" ? r.payload : JSON.stringify(r.payload ?? {});
        await db.prepare(sql).bind(
          key, r.sport ?? null, r.league ?? null, r.player ?? null, r.normalizedPlayer ?? null, r.team ?? null,
          r.position ?? null, r.gamesPlayed ?? null, r.per36 ?? null, r.usage ?? null, r.seasonAvg ?? null,
          r.rollingAvg ?? null, r.sd ?? null, payload, Number(r.updatedAt) || Date.now()
        ).run();
        n++;
      }
      return n;
    },
    async getPlayerBaselines(filter = {}) {
      const where = [];
      const args = [];
      if (Number(filter.sinceMs) > 0) { where.push("updated_at >= ?"); args.push(Number(filter.sinceMs)); }
      if (filter.league) { where.push("lower(league) = ?"); args.push(String(filter.league).toLowerCase()); }
      if (filter.sport) { where.push("lower(sport) = ?"); args.push(String(filter.sport).toLowerCase()); }
      if (filter.player) { where.push("lower(coalesce(normalized_player, player)) LIKE ?"); args.push(`%${String(filter.player).toLowerCase()}%`); }
      const limit = Math.max(1, Math.min(5000, Number(filter.limit) || 1000));
      args.push(limit);
      const res = await db.prepare(`SELECT * FROM player_baselines ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY updated_at DESC, baseline_key ASC LIMIT ?`).bind(...args).all();
      return (Array.isArray(res?.results) ? res.results : []).map(r => {
        let payload = {};
        try { payload = r.payload ? JSON.parse(r.payload) : {}; } catch (_) { payload = {}; }
        return {
          baselineKey: r.baseline_key, sport: r.sport, league: r.league, player: r.player,
          normalizedPlayer: r.normalized_player, team: r.team, position: r.position,
          gamesPlayed: r.games_played, per36: r.per36, usage: r.usage, seasonAvg: r.season_avg,
          rollingAvg: r.rolling_avg, sd: r.sd, payload, updatedAt: r.updated_at
        };
      });
    },
    async savePropQuotes(rows) {
      const sql = `INSERT INTO prop_quotes
        (event_id, player_key, market, line, book, over_odds, under_odds, start_ts, quoted_ts)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      let n = 0;
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || !r.eventId || !r.playerKey || !r.market) continue;
        await db.prepare(sql).bind(
          String(r.eventId), String(r.playerKey), String(r.market), Number(r.line), String(r.book),
          Math.round(Number(r.overOdds)), Math.round(Number(r.underOdds)), Number(r.startTs), Number(r.quotedTs)
        ).run();
        n++;
      }
      return n;
    },
    async getDuePropQuoteCloses(nowMs, limit = 5000) {
      const res = await db.prepare(`SELECT event_id, player_key, market, line, book, over_odds, under_odds, start_ts, quoted_ts FROM (
        SELECT id, event_id, player_key, market, line, book, over_odds, under_odds, start_ts, quoted_ts,
          ROW_NUMBER() OVER (PARTITION BY event_id, player_key, market, line, book ORDER BY quoted_ts DESC, id DESC) AS rn
        FROM prop_quotes WHERE quoted_ts <= start_ts AND start_ts <= ?
      ) WHERE rn = 1 LIMIT ?`).bind(Number(nowMs), Math.max(1, Number(limit) || 5000)).all();
      return (Array.isArray(res?.results) ? res.results : []).map(r => ({
        eventId: r.event_id, playerKey: r.player_key, market: r.market, line: r.line, book: r.book,
        overOdds: r.over_odds, underOdds: r.under_odds, startTs: r.start_ts, quotedTs: r.quoted_ts
      }));
    },
    async savePropCloses(rows) {
      const sql = `INSERT OR IGNORE INTO prop_closes
        (event_id, player_key, market, line, book, over_odds, under_odds, fair_over, fair_under, closed_ts)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
      let n = 0;
      for (const r of Array.isArray(rows) ? rows : []) {
        if (!r || !r.eventId || !r.playerKey || !r.market) continue;
        const res = await db.prepare(sql).bind(
          String(r.eventId), String(r.playerKey), String(r.market), Number(r.line), String(r.book),
          Math.round(Number(r.overOdds)), Math.round(Number(r.underOdds)), Number(r.fairOver), Number(r.fairUnder), Number(r.closedTs)
        ).run();
        n += Number(res?.meta?.changes || 0);
      }
      return n;
    },
    async getPropCloses(filter = {}) {
      const where = [];
      const args = [];
      if (filter.eventId) { where.push("event_id = ?"); args.push(String(filter.eventId)); }
      if (filter.market) { where.push("market = ?"); args.push(String(filter.market)); }
      const limit = Math.max(1, Math.min(100000, Number(filter.limit) || 100000));
      args.push(limit);
      const res = await db.prepare(`SELECT * FROM prop_closes ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY closed_ts DESC LIMIT ?`).bind(...args).all();
      return (Array.isArray(res?.results) ? res.results : []).map(r => ({
        eventId: r.event_id, playerKey: r.player_key, market: r.market, line: r.line, book: r.book,
        overOdds: r.over_odds, underOdds: r.under_odds, fairOver: r.fair_over, fairUnder: r.fair_under, closedTs: r.closed_ts
      }));
    },
    async countPropQuotes() {
      const row = await db.prepare("SELECT COUNT(*) AS n FROM prop_quotes").first();
      return Number(row?.n || 0);
    },
    async countPropClosesByMarket() {
      const res = await db.prepare("SELECT market, COUNT(*) AS n FROM prop_closes GROUP BY market ORDER BY n DESC").all();
      return (Array.isArray(res?.results) ? res.results : []).map(r => ({ market: r.market, count: Number(r.n) || 0 }));
    },
    async prune(cutoffMs) {
      const cutoff = Number(cutoffMs) || 0;
      let removed = 0;
      for (const sql of [
        "DELETE FROM prop_quotes WHERE quoted_ts < ?",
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
    "saveSharpProps", "getSharpProps",
    "getSharpFeedRows", "getOddsFeedRows", "recordRun", "getLatestRun", "prune",
    "saveClvSignal", "getClvSignals", "saveForwardPick", "getForwardPicks",
    "savePropClvPositions", "getPropClvPositions", "savePlayerBaselines", "getPlayerBaselines",
    "savePropQuotes", "getDuePropQuoteCloses", "savePropCloses", "getPropCloses", "countPropQuotes", "countPropClosesByMarket"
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
