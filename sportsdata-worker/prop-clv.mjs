// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/prop-clv.mjs — Retail player props consensus CLV
 *
 * Groups pregame two-sided retail props by:
 *   (event_id, normalized_player, canonical_market, line)
 * and keeps:
 *   open  = earliest pregame de-vigged consensus (across retail books)
 *   take  = model signal price, posted separately and never overwritten
 *   close = last pre-kickoff de-vigged consensus, frozen at start time
 *
 * isLive quotes and one-sided milestone/alt lines are excluded. Settled
 * positions are graded from ESPN box scores (actual stat vs line) so the
 * player props consensus CLV counter moves without waiting on Pinnacle.
 * ═══════════════════════════════════════════════════════════════════════ */

export const PROP_CLV_TARGET = 7500;

const LIVE_BOOK_RE = /\blive\b/i;
const LIVE_STATE_RE = /\b(live|in[_-]?progress|halftime|final|postgame)\b/i;

function finiteNum(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function validOdds(v) {
  const n = finiteNum(v);
  return n !== null && n !== 0;
}

function round4(v) {
  return Number.isFinite(v) ? Number(v.toFixed(4)) : null;
}

function round2(v) {
  return Number.isFinite(v) ? Number(v.toFixed(2)) : null;
}

function firstText(...values) {
  for (const v of values) {
    if (v === null || v === undefined) continue;
    const s = String(v).trim();
    if (s) return s;
  }
  return "";
}

function median(values) {
  const list = values.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (!list.length) return null;
  const mid = Math.floor(list.length / 2);
  return list.length % 2 ? list[mid] : (list[mid - 1] + list[mid]) / 2;
}

function implied(odds) {
  const n = Number(odds);
  if (!Number.isFinite(n) || n === 0) return null;
  return n > 0 ? 100 / (n + 100) : (-n) / (-n + 100);
}

export function isLiveBookName(...names) {
  return names.some(name => LIVE_BOOK_RE.test(String(name || "")));
}

export function normalizePropPlayer(name) {
  return String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function canonicalPropMarket(raw) {
  const m = String(raw || "").toLowerCase().replace(/[-._]/g, " ").replace(/\s+/g, " ").trim();
  if (!m) return "";
  if (/milestone/.test(m)) return "";
  const compact = m.replace(/[^a-z0-9]/g, "");
  const hasPts = /\b(points?|pts)\b/.test(m) || /\bpts\b/.test(compact);
  const hasReb = /\b(rebounds?|rebs?|reb)\b/.test(m) || /reb/.test(compact);
  const hasAst = /\b(assists?|assts?|ast)\b/.test(m) || /ast/.test(compact);
  if ((hasPts && hasReb && hasAst) || compact === "pra" || compact === "ptsrebast") return "pts_reb_ast";
  if (hasPts && hasReb) return "pts_reb";
  if (hasPts && hasAst) return "pts_ast";
  if (hasReb && hasAst) return "reb_ast";
  if (/^\s*(3ptm|3pm)\s*$/.test(m) || /\b(3 pt|3pt|3 pointer|3 pointers|three|threes|three pointers?)\b/.test(m)) return "threes";
  if (hasPts) return "points";
  if (hasReb) return "rebounds";
  if (hasAst) return "assists";
  if (/\b(steals?|stl)\b/.test(m)) return "steals";
  if (/\b(blocks?|blk)\b/.test(m)) return "blocks";
  if (/\b(turnovers?|to)\b/.test(m)) return "turnovers";
  if (/\b(shots on goal|sog)\b/.test(m)) return "shots_on_goal";
  if (/\b(shots on target)\b/.test(m)) return "shots_on_target";
  if (/\b(total shots|shots)\b/.test(m)) return "shots";
  if (/\b(goalie saves|saves)\b/.test(m)) return "saves";
  if (/\b(goals?|anytime goalscorer|to score)\b/.test(m)) return "goals";
  if (/\b(hits)\b/.test(m)) return "hits";
  if (/\b(home runs?|hr)\b/.test(m)) return "home_runs";
  if (/\b(total bases|tb)\b/.test(m)) return "total_bases";
  if (/\b(strikeouts?|k)\b/.test(m)) return "strikeouts";
  if (/\b(stolen bases?|sb)\b/.test(m)) return "stolen_bases";
  if (/\b(rbis?|runs batted in)\b/.test(m)) return "rbis";
  if (/\b(receptions?|rec)\b/.test(m)) return "receptions";
  if (/\b(receiving yards?|rec yds?)\b/.test(m)) return "receiving_yards";
  if (/\b(rushing yards?|rush yds?)\b/.test(m)) return "rushing_yards";
  if (/\b(passing yards?|pass yds?)\b/.test(m)) return "passing_yards";
  if (/\b(passing touchdowns?|pass tds?)\b/.test(m)) return "passing_touchdowns";
  if (/\b(rushing touchdowns?|rush tds?)\b/.test(m)) return "rushing_touchdowns";
  if (/\b(receiving touchdowns?|rec tds?)\b/.test(m)) return "receiving_touchdowns";
  return m.replace(/^(total|player)\s+/, "").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

/** Why a retail prop row cannot enter the consensus CLV book. */
export function propClvExclusion(row) {
  if (!row || typeof row !== "object") return "invalid";
  if (isLiveBookName(row.sportsbook, row.provider, row.book, row.bookName)) return "live_book";
  // Note: do not use row.isLiveBook here. In this app that flag means "has
  // feed odds" on ESPN/PrizePicks rows, not an in-play quote.
  if (row.isLive === true || LIVE_STATE_RE.test(String(row.gameState || row.status || row.state || ""))) return "is_live";
  const rawMarket = String(row.market || row.stat || "");
  const marketKey = canonicalPropMarket(rawMarket);
  if (!marketKey) return /milestone/i.test(rawMarket) ? "milestone_line" : "unknown_market";
  const display = String(row.lineDisplay || "").trim();
  const wager = String(row.allowedWagerTypes || "").toLowerCase();
  const hasO = validOdds(row.overOdds ?? row.overPrice), hasU = validOdds(row.underOdds ?? row.underPrice);
  if (/\+$/.test(display)) return "one_sided_milestone";
  if (wager === "over" || wager === "under") return "one_sided";
  if (!hasO || !hasU) return "one_sided";
  if (finiteNum(row.line) === null) return "missing_line";
  if (!normalizePropPlayer(row.player)) return "missing_player";
  return null;
}

/** De-vigged Over probability for one two-way book quote. */
export function noVigOverProb(overOdds, underOdds) {
  const po = implied(overOdds), pu = implied(underOdds);
  if (po === null || pu === null || po + pu <= 0) return null;
  return po / (po + pu);
}

/** Power-method de-vig for a two-way quote (solves sum(p^k) = 1). */
export function powerNoVigOver(overOdds, underOdds) {
  const po = implied(overOdds), pu = implied(underOdds);
  if (po === null || pu === null || po <= 0 || pu <= 0) return null;
  const booksum = po + pu;
  if (booksum <= 1) return po / booksum;
  let lo = 0.2, hi = 8;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const f = Math.pow(po, mid) + Math.pow(pu, mid) - 1;
    if (f > 0) lo = mid; else hi = mid;
  }
  const k = (lo + hi) / 2;
  const pOk = Math.pow(po, k), pUk = Math.pow(pu, k);
  return pOk + pUk > 0 ? pOk / (pOk + pUk) : null;
}

/** Shin-method de-vig for a two-way quote (removes insider-trading overround). */
export function shinNoVigOver(overOdds, underOdds) {
  const p1 = implied(overOdds), p2 = implied(underOdds);
  if (p1 === null || p2 === null || p1 <= 0 || p2 <= 0) return null;
  const B = p1 + p2;
  if (B <= 1) return p1 / B;
  const shinAt = (z) => {
    const a = Math.sqrt(z * z + 4 * (1 - z) * p1 * p1 / B);
    const b = Math.sqrt(z * z + 4 * (1 - z) * p2 * p2 / B);
    return (a + b - 2 * z) / (2 * (1 - z)) - 1;
  };
  let lo = 0, hi = 0.999999;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    if (shinAt(mid) > 0) lo = mid; else hi = mid;
  }
  const z = (lo + hi) / 2;
  const out = (Math.sqrt(z * z + 4 * (1 - z) * p1 * p1 / B) - z) / (2 * (1 - z));
  return out > 0 && out < 1 ? out : null;
}

/** Power/Shin average fair Over probability used for frozen prop closes. */
export function fairCloseOverProb(overOdds, underOdds) {
  const power = powerNoVigOver(overOdds, underOdds);
  const shin = shinNoVigOver(overOdds, underOdds);
  if (power !== null && shin !== null) return round4((power + shin) / 2);
  return power !== null ? round4(power) : (shin !== null ? round4(shin) : null);
}

/**
 * Snapshot only two-sided props starting within the next 24 hours.
 * Pinnacle quotes sort first so the sharp benchmark is always captured.
 */
export function snapshotPropQuotes(props, { nowMs = Date.now(), maxRows = 25000 } = {}) {
  const source = Array.isArray(props) ? props : [];
  const out = [];
  const counts = { total: source.length, excluded: 0, outsideWindow: 0, accepted: 0 };
  for (const row of source) {
    if (!row || typeof row !== "object") { counts.excluded++; continue; }
    if (isLiveBookName(row.sportsbook, row.provider, row.book, row.bookName)) { counts.excluded++; continue; }
    if (row.isLive === true || LIVE_STATE_RE.test(String(row.gameState || row.status || row.state || ""))) { counts.excluded++; continue; }
    const startMsRaw = finiteNum(row.startMs ?? row.startTime ?? row.commenceTime);
    const startTsSec = finiteNum(row.startTimestamp);
    const startMs = startMsRaw !== null ? startMsRaw : (startTsSec && startTsSec > 0 ? startTsSec * 1000 : null);
    if (startMs === null || startMs <= 0) { counts.excluded++; continue; }
    if (startMs > nowMs + 24 * 3600000) { counts.outsideWindow++; continue; }
    if (startMs <= nowMs) { counts.outsideWindow++; continue; }
    const overOdds = finiteNum(row.overOdds ?? row.overPrice);
    const underOdds = finiteNum(row.underOdds ?? row.underPrice);
    if (!validOdds(overOdds) || !validOdds(underOdds)) { counts.excluded++; continue; }
    const line = finiteNum(row.line);
    const eventId = firstText(row.eventKey, row.eventId, row.eid, row.event_id, row.gameId);
    const playerKey = normalizePropPlayer(row.player);
    const market = canonicalPropMarket(row.market || row.stat);
    const qTs = rowTimestamp(row);
    const quotedTs = qTs > 0 ? qTs : nowMs;
    if (quotedTs > startMs) { counts.excluded++; continue; }
    if (!eventId || !playerKey || !market || line === null) { counts.excluded++; continue; }
    out.push({
      eventId, playerKey, market, line,
      book: String(row.sportsbook || row.provider || row.book || "consensus").trim().toLowerCase(),
      overOdds: Math.round(overOdds), underOdds: Math.round(underOdds),
      startTs: Math.round(startMs), quotedTs: Math.round(quotedTs)
    });
    counts.accepted++;
  }
  out.sort((a, b) => (a.book === "pinnacle" ? 0 : 1) - (b.book === "pinnacle" ? 0 : 1));
  return { rows: out.slice(0, Math.max(1, Number(maxRows) || 25000)), counts };
}

/**
 * Freeze prop_close for every started event: latest pregame quote per
 * (event, player, market, line, book), de-vigged with Power + Shin.
 * INSERT OR IGNORE keeps closes immutable once frozen.
 */
export async function freezePropClosesFromQuotes(store, { nowMs = Date.now(), limit = 5000 } = {}) {
  if (!store || typeof store.getDuePropQuoteCloses !== "function" || typeof store.savePropCloses !== "function") {
    return { due: 0, frozen: 0 };
  }
  const dueRows = await store.getDuePropQuoteCloses(nowMs, limit);
  const closes = [];
  for (const q of Array.isArray(dueRows) ? dueRows : []) {
    const fairOver = fairCloseOverProb(q.overOdds, q.underOdds);
    if (fairOver === null) continue;
    closes.push({
      eventId: q.eventId, playerKey: q.playerKey, market: q.market, line: q.line, book: q.book,
      overOdds: q.overOdds, underOdds: q.underOdds,
      fairOver, fairUnder: round4(1 - fairOver), closedTs: Number(q.startTs) || nowMs
    });
  }
  const frozen = closes.length ? await store.savePropCloses(closes) : 0;
  return { due: closes.length, frozen: Number(frozen) || 0 };
}

/** Copy frozen prop_close fair probabilities onto matching CLV positions. */
export async function applyFrozenPropCloses(store, { nowMs = Date.now() } = {}) {
  if (!store || typeof store.getPropCloses !== "function" || typeof store.getPropClvPositions !== "function" || typeof store.savePropClvPositions !== "function") {
    return { applied: 0 };
  }
  const closes = await store.getPropCloses({ limit: 100000 });
  if (!Array.isArray(closes) || !closes.length) return { applied: 0 };
  const positions = await store.getPropClvPositions({ limit: 100000 });
  const byKey = new Map();
  for (const c of closes) {
    const key = positionKey(c.eventId, c.playerKey, c.market, c.line);
    const prev = byKey.get(key);
    // Prefer Pinnacle as the sharp anchor when multiple books froze a close.
    if (!prev || String(c.book) === "pinnacle") byKey.set(key, c);
  }
  const changed = [];
  for (const p of Array.isArray(positions) ? positions : []) {
    const key = positionKey(String(p.eventId || p.eventKey || ""), String(p.normalizedPlayer || ""), String(p.marketKey || ""), p.line);
    const close = byKey.get(key);
    if (!close) continue;
    if (finiteNum(p.propCloseProb) === Number(close.fairOver)) continue;
    changed.push({
      ...p,
      propCloseProb: Number(close.fairOver),
      propCloseAt: Number(close.closedTs) || Number(p.propCloseAt) || nowMs,
      closeAnchor: String(close.book || p.closeAnchor || "consensus"),
      updatedAt: nowMs
    });
  }
  if (changed.length) await store.savePropClvPositions(changed);
  return { applied: changed.length };
}

/** Count frozen prop closes by market family. */
export function summarizePropCloseRows(closes) {
  const rows = Array.isArray(closes) ? closes : [];
  const byMarket = new Map();
  const byBook = new Map();
  for (const c of rows) {
    const market = String(c.market || "unknown");
    const book = String(c.book || "unknown");
    byMarket.set(market, (byMarket.get(market) || 0) + 1);
    byBook.set(book, (byBook.get(book) || 0) + 1);
  }
  const toSorted = (m) => Array.from(m.entries()).map(([key, count]) => ({ [m === byMarket ? "market" : "book"]: key, count })).sort((a, b) => b.count - a.count);
  return { count: rows.length, byMarketFamily: toSorted(byMarket), byBook: toSorted(byBook) };
}

function positionKey(eventId, playerKey, marketKey, line) {
  return `${eventId}|${playerKey}|${marketKey}|${Number(line)}`;
}

function rowTimestamp(row) {
  return Math.max(finiteNum(row.sourceQuoteAt) || 0, finiteNum(row.capturedAt) || 0) || 0;
}

/** Build de-vigged consensus entries grouped by (event, player, market, line). */
export function buildPropConsensus(props, { nowMs = Date.now() } = {}) {
  const source = Array.isArray(props) ? props : [];
  const counts = { total: source.length, excluded: 0, liveGame: 0, accepted: 0 };
  const groups = new Map();
  for (const row of source) {
    const exclude = propClvExclusion(row);
    if (exclude) { counts.excluded++; continue; }
    const startMsRaw = finiteNum(row.startMs ?? row.startTime ?? row.commenceTime);
    const startTsSec = finiteNum(row.startTimestamp);
    const startMs = startMsRaw !== null ? startMsRaw : (startTsSec && startTsSec > 0 ? startTsSec * 1000 : null);
    const ts = rowTimestamp(row);
    // Only pregame quotes enter the open/close consensus; post-tip snapshots
    // must never move the frozen close line.
    if (startMs !== null && startMs > 0 && ts > 0 && ts > startMs) { counts.liveGame++; continue; }
    if (startMs !== null && startMs > 0 && startMs < nowMs - 10 * 3600000) { counts.liveGame++; continue; }
    // Snapshot only two-sided props starting within the next 24 hours.
    if (startMs !== null && startMs > 0 && startMs > nowMs + 24 * 3600000) { counts.outsideWindow++; continue; }
    // One-sided lines cannot be de-vigged or priced into consensus CLV.
    if (!validOdds(row.overOdds ?? row.overPrice) || !validOdds(row.underOdds ?? row.underPrice)) { counts.excluded++; continue; }
    // eventKey first: CLV signals and stored SBR/sharp prop rows share it, so
    // takes and consensus quotes land on the same position key.
    const eventId = firstText(row.eventKey, row.eventId, row.eid, row.event_id, row.gameId);
    if (!eventId) { counts.excluded++; continue; }
    const playerKey = normalizePropPlayer(row.player);
    const marketKey = canonicalPropMarket(row.market || row.stat);
    const line = finiteNum(row.line);
    const prob = noVigOverProb(row.overOdds ?? row.overPrice, row.underOdds ?? row.underPrice);
    if (prob === null || line === null) { counts.excluded++; continue; }
    const key = positionKey(eventId, playerKey, marketKey, line);
    if (!groups.has(key)) groups.set(key, { key, eventId, playerKey, marketKey, line, rows: [] });
    groups.get(key).rows.push({ ...row, startMs, ts, prob });
  }
  const entries = [];
  for (const group of groups.values()) {
    // One latest quote per book/sportsbook before consensus.
    const byBook = new Map();
    for (const r of group.rows) {
      const book = String(r.sportsbook || r.provider || r.book || "consensus").trim().toLowerCase();
      const prev = byBook.get(book);
      if (!prev || r.ts >= prev.ts) byBook.set(book, r);
    }
    const bookRows = Array.from(byBook.values());
    if (!bookRows.length) continue;
    const probs = bookRows.map(r => r.prob).filter(Number.isFinite);
    if (!probs.length) continue;
    // Anchor first on Pinnacle player props when present; otherwise use the
    // de-vigged median across the retail books.
    const pinProbs = bookRows
      .filter(r => /pinnacle/i.test(String(r.sportsbook || r.provider || r.book || "")))
      .map(r => r.prob).filter(Number.isFinite);
    const anchorProbs = pinProbs.length ? pinProbs : probs;
    const anchorBook = pinProbs.length ? "pinnacle" : "consensus";
    const latest = bookRows.reduce((a, b) => (b.ts >= a.ts ? b : a), bookRows[0]);
    const startMs = median(bookRows.map(r => r.startMs).filter(Number.isFinite));
    const observedAt = bookRows.reduce((mx, r) => Math.max(mx, r.ts), 0) || nowMs;
    const pregame = startMs !== null ? observedAt <= startMs : true;
    entries.push({
      positionKey: group.key,
      eventId: group.eventId,
      eventKey: String(latest.eventKey || group.eventId),
      sport: String(latest.sport || ""),
      league: String(latest.league || ""),
      away: String(latest.away || ""),
      home: String(latest.home || ""),
      startMs: startMs === null ? null : Math.round(startMs),
      normalizedPlayer: group.playerKey,
      player: String(latest.player || ""),
      marketKey: group.marketKey,
      market: String(latest.market || latest.stat || group.marketKey),
      line: group.line,
      consensusOverProb: round4(median(anchorProbs)),
      propCloseProb: round4(median(anchorProbs)),
      anchorBook,
      overOdds: median(bookRows.map(r => finiteNum(r.overOdds ?? r.overPrice)).filter(v => v !== null)),
      underOdds: median(bookRows.map(r => finiteNum(r.underOdds ?? r.underPrice)).filter(v => v !== null)),
      bookCount: bookRows.length,
      books: Array.from(new Set(bookRows.map(r => String(r.sportsbook || r.provider || "consensus")))).sort(),
      observedAt,
      pregame
    });
    counts.accepted++;
  }
  return { entries, counts };
}

function entryOfRow(row) {
  const take = finiteNum(row.takeProb);
  if (take !== null && take > 0 && take < 1) return { prob: take, side: String(row.takeSide || "over").toLowerCase(), source: "take" };
  const open = finiteNum(row.openProb);
  if (open !== null && open > 0 && open < 1) return { prob: open, side: "over", source: "open" };
  return null;
}

function clvFromRow(row) {
  const entry = entryOfRow(row), close = finiteNum(row.closeProb ?? row.propCloseProb);
  if (!entry || close === null || close <= 0 || close >= 1) return null;
  // closeProb is the consensus OVER probability. An UNDER entry must be
  // compared with the UNDER close probability (1 - closeProb).
  const closeSide = entry.side === "under" ? 1 - close : close;
  return round2((closeSide - entry.prob) * 100);
}

/**
 * Ingest a batch of retail prop quotes into prop_clv_positions.
 * open = earliest pregame price, close = last pregame consensus (frozen once
 * the event has started), take = preserved model signal price.
 */
export async function ingestPropConsensus(store, props, { nowMs = Date.now() } = {}) {
  if (!store || typeof store.savePropClvPositions !== "function") return { positions: 0, opened: 0, updated: 0, entries: 0, excluded: 0 };
  const { entries, counts } = buildPropConsensus(props, { nowMs });
  if (!entries.length) return { positions: 0, opened: 0, updated: 0, entries: 0, excluded: counts.excluded };
  const existingRows = typeof store.getPropClvPositions === "function"
    ? await store.getPropClvPositions({ limit: 100000 })
    : [];
  const byKey = new Map((Array.isArray(existingRows) ? existingRows : []).map(r => [String(r.positionKey), { ...r }]));
  let opened = 0, updated = 0;
  for (const entry of entries) {
    const prev = byKey.get(entry.positionKey);
    if (!prev && !entry.pregame) continue;
    const base = prev ? { ...prev } : {
      positionKey: entry.positionKey, eventId: entry.eventId, eventKey: entry.eventKey,
      sport: entry.sport, league: entry.league, away: entry.away, home: entry.home, startMs: entry.startMs,
      normalizedPlayer: entry.normalizedPlayer, player: entry.player, marketKey: entry.marketKey,
      market: entry.market, line: entry.line, bookCount: 0, books: null,
      updatedAt: nowMs
    };
    if (!prev) opened++;
    // Keep event metadata fresh (teams/league help box-score matching).
    base.eventKey = entry.eventKey || base.eventKey;
    base.sport = entry.sport || base.sport;
    base.league = entry.league || base.league;
    base.away = entry.away || base.away;
    base.home = entry.home || base.home;
    base.startMs = entry.startMs ?? base.startMs ?? null;
    base.player = entry.player || base.player;

    // Open: earliest pregame price wins.
    if (entry.pregame && (finiteNum(base.openProb) === null || !base.openAt || entry.observedAt < Number(base.openAt))) {
      base.openProb = entry.consensusOverProb;
      base.openOverOdds = entry.overOdds;
      base.openUnderOdds = entry.underOdds;
      base.openAt = entry.observedAt;
    }
    // Close: last pregame consensus, frozen at kickoff as prop_close. Once the
    // event starts, no later quote can move propCloseProb.
    const started = base.startMs !== null && base.startMs !== undefined && nowMs >= Number(base.startMs);
    if (base.propCloseProb === undefined || base.propCloseProb === null) base.propCloseProb = base.closeProb ?? null;
    if (entry.pregame && !started && (finiteNum(base.propCloseProb) === null || !base.propCloseAt || entry.observedAt >= Number(base.propCloseAt))) {
      base.closeProb = entry.consensusOverProb;
      base.propCloseProb = entry.consensusOverProb;
      base.closeOverOdds = entry.overOdds;
      base.closeUnderOdds = entry.underOdds;
      base.closeAt = entry.observedAt;
      base.propCloseAt = entry.observedAt;
      base.closeAnchor = entry.anchorBook;
    }
    base.bookCount = Math.max(Number(base.bookCount) || 0, entry.bookCount);
    base.books = JSON.stringify(entry.books);
    base.updatedAt = nowMs;
    const clv = clvFromRow(base);
    if (clv !== null) base.clvPct = clv;
    byKey.set(entry.positionKey, base);
    updated++;
  }
  const rows = Array.from(byKey.values());
  await store.savePropClvPositions(rows);
  return { positions: rows.length, opened, updated, entries: entries.length, excluded: counts.excluded, books: entries.reduce((n, e) => n + e.bookCount, 0) };
}

/** Save a model signal "take" for a prop position (first take is never overwritten). */
export async function recordPropTake(store, raw, nowMs = Date.now()) {
  if (!store || typeof store.savePropClvPositions !== "function") return { recorded: false, reason: "store unavailable" };
  if (!raw || typeof raw !== "object") return { recorded: false, reason: "invalid take" };
  const side = String(raw.side || "").toLowerCase();
  if (side !== "over" && side !== "under") return { recorded: false, reason: "side must be over or under" };
  const eventId = firstText(raw.eventKey, raw.eventId, raw.eid, raw.event_id, raw.gameId);
  const playerKey = normalizePropPlayer(raw.player);
  const marketKey = canonicalPropMarket(raw.market || raw.stat);
  const line = finiteNum(raw.line);
  if (!eventId || !playerKey || !marketKey || line === null) return { recorded: false, reason: "eventId, player, market and line are required" };
  const key = positionKey(eventId, playerKey, marketKey, line);
  const existing = typeof store.getPropClvPositions === "function" ? await store.getPropClvPositions({ limit: 100000 }) : [];
  const prev = (Array.isArray(existing) ? existing : []).find(r => String(r.positionKey) === key);
  if (prev && finiteNum(prev.takeProb) !== null) return { recorded: false, duplicate: true, reason: "take already recorded", positionKey: key };
  const takenProbRaw = finiteNum(raw.takenProb ?? raw.prob);
  let takenProb = takenProbRaw;
  if (takenProb !== null && takenProb > 1) takenProb = takenProb / 100;
  const takenOdds = finiteNum(raw.takenOdds ?? raw.odds ?? (side === "over" ? raw.overOdds : raw.underOdds));
  if (takenProb === null && takenOdds !== null) takenProb = implied(takenOdds);
  if (takenProb === null || !(takenProb > 0 && takenProb < 1)) {
    // Derive the take from the two-sided consensus on the signal row itself.
    const ov = finiteNum(raw.overOdds), un = finiteNum(raw.underOdds);
    const pOver = noVigOverProb(ov, un);
    if (pOver !== null) takenProb = side === "over" ? pOver : 1 - pOver;
  }
  if (takenProb === null || !(takenProb > 0 && takenProb < 1)) return { recorded: false, reason: "takenProb in 0-1 is required" };
  const row = prev ? { ...prev } : {
    positionKey: key, eventId, eventKey: String(raw.eventKey || eventId),
    sport: String(raw.sport || ""), league: String(raw.league || ""), away: String(raw.away || ""), home: String(raw.home || ""),
    startMs: (() => { const ms = finiteNum(raw.startMs ?? raw.eventStartMs); if (ms !== null) return ms; const s = finiteNum(raw.startTimestamp); return s && s > 0 ? s * 1000 : null; })(), normalizedPlayer: playerKey, player: String(raw.player),
    marketKey, market: String(raw.market || raw.stat), line, bookCount: 0, books: null
  };
  row.takeSide = side;
  row.takeProb = round4(takenProb);
  row.takeOdds = takenOdds;
  row.takeAt = finiteNum(raw.takenAt) ?? nowMs;
  row.takeSource = String(raw.source || raw.takeSource || "model").slice(0, 80);
  row.updatedAt = nowMs;
  const clv = clvFromRow(row);
  if (clv !== null) row.clvPct = clv;
  await store.savePropClvPositions([row]);
  return { recorded: true, positionKey: key, takeProb: row.takeProb, clvPct: row.clvPct ?? null };
}

const LEAGUE_PATHS = {
  NBA: ["basketball", "nba"], WNBA: ["basketball", "wnba"], NCAAB: ["basketball", "mens-college-basketball"],
  NFL: ["football", "nfl"], NCAAF: ["football", "college-football"],
  MLB: ["baseball", "mlb"], NHL: ["hockey", "nhl"],
  MLS: ["soccer", "usa.1"], EPL: ["soccer", "eng.1"], UEFA: ["soccer", "uefa.champions"]
};

function espnLeaguePath(sport, league) {
  const code = String(league || "").trim().toUpperCase();
  if (LEAGUE_PATHS[code]) return LEAGUE_PATHS[code];
  const sp = String(sport || "").toLowerCase();
  if (sp === "basketball" || sp === "football" || sp === "baseball" || sp === "hockey" || sp === "soccer") {
    return [sp, String(league || "").toLowerCase()];
  }
  return null;
}

function statLabelToMarket(label, category = "") {
  const raw = String(label || "").trim().toUpperCase();
  const compact = raw.replace(/[^A-Z0-9+]/g, "");
  const cat = String(category || "").toLowerCase();
  if (/^PTS\+REB\+AST$|^P\+R\+A$|^PRA$/.test(compact)) return "pts_reb_ast";
  if (/^PTS\+REB$|^P\+R$/.test(compact)) return "pts_reb";
  if (/^PTS\+AST$|^P\+A$/.test(compact)) return "pts_ast";
  if (/^REB\+AST$|^R\+A$/.test(compact)) return "reb_ast";
  if (/^PTS$|^POINTS$/.test(compact)) return "points";
  if (/^REB$|^REBOUNDS$/.test(compact)) return "rebounds";
  if (/^AST$|^ASSISTS$/.test(compact)) return "assists";
  if (/^3PT$|^3PM$|^THREES$|^3P$/.test(compact)) return "threes";
  if (/^STL$|^STEALS$/.test(compact)) return "steals";
  if (/^BLK$|^BLOCKS$/.test(compact)) return "blocks";
  if (/^TO$|^TOV$|^TURNOVERS$/.test(compact)) return "turnovers";
  if (/^SOG$|^SHOTSONGOAL$/.test(compact)) return "shots_on_goal";
  if (/^SV$|^SAVES$/.test(compact)) return "saves";
  if (/^G$|^GOALS$/.test(compact)) return "goals";
  if (/^HITS$/.test(compact)) return "hits";
  if (/^HR$|^HOMERUNS$/.test(compact)) return "home_runs";
  if (/^TB$|^TOTALBASES$/.test(compact)) return "total_bases";
  if (/^K$|^STRIKEOUTS$/.test(compact)) return "strikeouts";
  if (/^SB$|^STOLENBASES$/.test(compact)) return "stolen_bases";
  if (/^RBI$|^RBIS$/.test(compact)) return "rbis";
  if (/^REC$|^RECEPTIONS$/.test(compact)) return "receptions";
  if (/^(PASS|PASSING)(YDS|YARDS)$/.test(compact)) return "passing_yards";
  if (/^(RUSH|RUSHING)(YDS|YARDS)$/.test(compact)) return "rushing_yards";
  if (/^(REC|RECEIVING)(YDS|YARDS)$/.test(compact)) return "receiving_yards";
  if (/^(PASS|PASSING)(TD|TDS|TOUCHDOWNS)$/.test(compact)) return "passing_touchdowns";
  if (/^(RUSH|RUSHING)(TD|TDS|TOUCHDOWNS)$/.test(compact)) return "rushing_touchdowns";
  if (/^(REC|RECEIVING)(TD|TDS|TOUCHDOWNS)$/.test(compact)) return "receiving_touchdowns";
  if (/^YDS$|^YARDS$/.test(compact)) {
    if (/pass/.test(cat)) return "passing_yards";
    if (/rush/.test(cat)) return "rushing_yards";
    if (/rec/.test(cat)) return "receiving_yards";
  }
  if (/^TD$|^TDS$|^TOUCHDOWNS$/.test(compact)) {
    if (/pass/.test(cat)) return "passing_touchdowns";
    if (/rush/.test(cat)) return "rushing_touchdowns";
    if (/rec/.test(cat)) return "receiving_touchdowns";
  }
  return "";
}

/** Parse ESPN summary JSON into normalized player -> { marketKey: actualStat }. */
export function extractEspnBoxScoreStats(summaryJson) {
  const out = new Map();
  const players = summaryJson?.boxscore?.players;
  if (!Array.isArray(players)) return out;
  for (const team of players) {
    const statsGroups = Array.isArray(team?.statistics) ? team.statistics : [];
    for (const group of statsGroups) {
      const labels = Array.isArray(group?.labels) ? group.labels : (Array.isArray(group?.names) ? group.names : []);
      const category = String(group?.name || group?.type || group?.title || "");
      const athletes = Array.isArray(group?.athletes) ? group.athletes : [];
      for (const entry of athletes) {
        const name = entry?.athlete?.displayName || entry?.athlete?.fullName || entry?.displayName || "";
        const playerKey = normalizePropPlayer(name);
        const values = Array.isArray(entry?.stats) ? entry.stats : [];
        if (!playerKey || !values.length) continue;
        const statMap = out.get(playerKey) || {};
        for (let i = 0; i < labels.length && i < values.length; i++) {
          const marketKey = statLabelToMarket(labels[i], category);
          if (!marketKey) continue;
          const n = finiteNum(values[i]);
          if (n === null) continue;
          statMap[marketKey] = n;
        }
        if (Object.keys(statMap).length) out.set(playerKey, statMap);
      }
    }
  }
  return out;
}

function normTeam(s) {
  return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function teamMatches(a, b) {
  const x = normTeam(a), y = normTeam(b);
  if (!x || !y) return false;
  if (x === y || x.includes(y) || y.includes(x)) return true;
  const xt = x.split(" ").filter(Boolean), yt = y.split(" ").filter(Boolean);
  return xt.length && yt.length && xt[xt.length - 1] === yt[yt.length - 1];
}

async function fetchJson(fetchImpl, url, timeoutMs = 6000) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: ctrl?.signal });
    if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : "error"}`);
    return await res.json();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function localDateParam(startMs) {
  // ESPN scoreboard dates follow the US game date; subtract 5h from UTC.
  return new Date(Number(startMs) - 5 * 3600000).toISOString().slice(0, 10).replace(/-/g, "");
}

/**
 * Grade settled prop positions from ESPN box scores (actual stat vs line).
 * Only events that started at least ~2.5h ago and are not graded yet are
 * checked, capped per run so the collector interval stays bounded.
 */
export async function gradeSettledPropPositions(store, { fetchImpl = fetch, env = {}, nowMs = Date.now(), maxEvents = 4 } = {}) {
  if (!store || typeof store.getPropClvPositions !== "function" || typeof store.savePropClvPositions !== "function") {
    return { checked: 0, settled: 0, unmatched: 0 };
  }
  const Open = await store.getPropClvPositions({ unsettledOnly: true, limit: 5000 });
  const due = (Array.isArray(Open) ? Open : []).filter(p => {
    const start = finiteNum(p.startMs);
    return start !== null && start > 0 && nowMs >= start + 2.5 * 3600000;
  });
  if (!due.length) return { checked: 0, settled: 0, unmatched: 0 };
  const byEvent = new Map();
  for (const p of due) {
    const key = String(p.eventId || p.eventKey || "");
    if (!key) continue;
    if (!byEvent.has(key)) byEvent.set(key, []);
    byEvent.get(key).push(p);
  }
  const base = String(env?.ESPN_SITE_BASE_URL || "https://site.api.espn.com").replace(/\/+$/, "");
  const limit = Math.max(1, Math.min(20, Number(maxEvents) || 4));
  const scoreboardCache = new Map();
  let checked = 0, settled = 0, unmatched = 0;
  const updatedRows = [];
  for (const group of Array.from(byEvent.values()).slice(0, limit)) {
    const sample = group[0];
    const path = espnLeaguePath(sample.sport, sample.league);
    if (!path || !sample.startMs) { unmatched += group.length; continue; }
    const dateParam = localDateParam(sample.startMs);
    const boardKey = `${path[0]}/${path[1]}/${dateParam}`;
    checked += group.length;
    try {
      if (!scoreboardCache.has(boardKey)) {
        const board = await fetchJson(fetchImpl, `${base}/apis/site/v2/sports/${path[0]}/${path[1]}/scoreboard?dates=${dateParam}`);
        scoreboardCache.set(boardKey, Array.isArray(board?.events) ? board.events : []);
      }
      const events = scoreboardCache.get(boardKey);
      const matchedEvent = events.find(ev => {
        const comps = Array.isArray(ev?.competitions) ? ev.competitions : [];
        const competitors = comps[0]?.competitors || ev?.competitors || [];
        const names = competitors.map(c => c?.team?.displayName || c?.team?.name || c?.team?.shortDisplayName || "");
        return names.some(n => teamMatches(n, sample.home) || teamMatches(n, sample.away));
      });
      if (!matchedEvent) {
        // Fall back to the stored ESPN event id when the row carries one.
        // Only ESPN/plain numeric ids are safe for the summary fallback; an
        // SBR event id is numeric too and must not hit an unrelated ESPN event.
        const directMatch = /^(?:espn:)?(\d+)$/i.exec(String(sample.eventId || ""));
        const directId = directMatch && !/^sbr:/i.test(String(sample.eventKey || "")) ? directMatch[1] : null;
        if (!directId) { unmatched += group.length; continue; }
        const summary = await fetchJson(fetchImpl, `${base}/apis/site/v2/sports/${path[0]}/${path[1]}/summary?event=${directId}`);
        const statMap = extractEspnBoxScoreStats(summary);
        let gotAny = 0;
        for (const row of group) {
          const stat = statMap.get(row.normalizedPlayer)?.[row.marketKey];
          if (stat === undefined) continue;
          const actual = Number(stat);
          if (!Number.isFinite(actual)) continue;
          const outcome = actual > Number(row.line) ? "OVER" : (actual < Number(row.line) ? "UNDER" : "PUSH");
          updatedRows.push({ ...row, actual, outcome, settledAt: nowMs, updatedAt: nowMs });
          gotAny++; settled++;
        }
        if (!gotAny) unmatched += group.length;
        continue;
      }
      const summary = await fetchJson(fetchImpl, `${base}/apis/site/v2/sports/${path[0]}/${path[1]}/summary?event=${matchedEvent.id}`);
      const statMap = extractEspnBoxScoreStats(summary);
      let gotAny = 0;
      for (const row of group) {
        const stat = statMap.get(row.normalizedPlayer)?.[row.marketKey];
        if (stat === undefined) continue;
        const actual = Number(stat);
        if (!Number.isFinite(actual)) continue;
        const outcome = actual > Number(row.line) ? "OVER" : (actual < Number(row.line) ? "UNDER" : "PUSH");
        updatedRows.push({ ...row, actual, outcome, settledAt: nowMs, updatedAt: nowMs });
        gotAny++; settled++;
      }
      if (!gotAny) unmatched += group.length;
    } catch (_) {
      unmatched += group.length;
    }
  }
  if (updatedRows.length) await store.savePropClvPositions(updatedRows);
  return { checked, settled, unmatched };
}

function propCloseOf(row) {
  const v = finiteNum(row?.propCloseProb ?? row?.closeProb);
  return v !== null && v > 0 && v < 1 ? v : null;
}

/** Score calibration and CLV separately for each league + market family. */
export function summarizePropClvByMarket(positions) {
  const list = Array.isArray(positions) ? positions : [];
  const groups = new Map();
  for (const p of list) {
    const league = String(p.league || p.sport || "unknown").trim().toUpperCase();
    const marketKey = String(p.marketKey || p.market || "unknown").trim().toLowerCase();
    const family = `${league}:${marketKey}`;
    if (!groups.has(family)) groups.set(family, { family, league, marketKey, rows: [] });
    groups.get(family).rows.push(p);
  }
  const out = [];
  for (const g of groups.values()) {
    const rows = g.rows;
    const settledRows = rows.filter(r => r.settledAt && Number.isFinite(Number(r.settledAt)));
    let brierSum = 0, logLossSum = 0, scoredN = 0;
    const bins = Array.from({ length: 10 }, () => ({ n: 0, pSum: 0, ySum: 0 }));
    for (const r of settledRows) {
      const outcome = String(r.outcome || "").toUpperCase();
      const closeP = propCloseOf(r);
      if ((outcome !== "OVER" && outcome !== "UNDER") || closeP === null) continue;
      const y = outcome === "OVER" ? 1 : 0;
      const p = Math.min(1 - 1e-6, Math.max(1e-6, closeP));
      brierSum += (p - y) * (p - y);
      logLossSum += -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
      const bi = Math.min(9, Math.max(0, Math.floor(p * 10)));
      bins[bi].n++; bins[bi].pSum += p; bins[bi].ySum += y;
      scoredN++;
    }
    let ece = null;
    if (scoredN > 0) {
      let acc = 0;
      for (const b of bins) if (b.n > 0) acc += (b.n / scoredN) * Math.abs(b.pSum / b.n - b.ySum / b.n);
      ece = Number(acc.toFixed(4));
    }
    const clvVals = [];
    for (const r of rows) {
      const entry = entryOfRow(r), closeP = propCloseOf(r);
      if (!entry || closeP === null) continue;
      const closeSide = entry.side === "under" ? 1 - closeP : closeP;
      clvVals.push((closeSide - entry.prob) * 100);
    }
    const meanClv = clvVals.length ? round2(clvVals.reduce((a, b) => a + b, 0) / clvVals.length) : null;
    out.push({
      family: g.family, league: g.league, marketKey: g.marketKey,
      n: rows.length, settled: settledRows.length, scored: scoredN, clvN: clvVals.length,
      meanClvPct: meanClv,
      positivePct: clvVals.length ? round2(100 * clvVals.filter(v => v > 0).length / clvVals.length) : null,
      brier: scoredN ? Number((brierSum / scoredN).toFixed(4)) : null,
      logLoss: scoredN ? Number((logLossSum / scoredN).toFixed(4)) : null,
      ece
    });
  }
  return out.sort((a, b) => b.n - a.n || a.family.localeCompare(b.family));
}

/** Player props consensus CLV summary, merged into /v1/clv/summary. */
export function summarizePropClvPositions(positions, nowMs = Date.now()) {
  const list = Array.isArray(positions) ? positions : [];
  const settled = list.filter(p => p.settledAt && Number.isFinite(Number(p.settledAt)));
  const opened = list.filter(p => Number.isFinite(Number(p.openProb)) && Number(p.openProb) > 0);
  const taken = list.filter(p => Number.isFinite(Number(p.takeProb)) && Number(p.takeProb) > 0);
  // Real CLV needs a frozen pregame prop_close and a take; it no longer waits
  // for the box-score settlement step.
  // Frozen prop_close plus an entry price (real take, else earliest pregame
  // open) is a complete CLV sample. This lets the counter move as soon as a
  // game starts and its pregame close is frozen, without waiting for takes.
  const closedWithTake = list.filter(p => entryOfRow(p) !== null && propCloseOf(p) !== null);
  const vals = closedWithTake.map(p => {
    const entry = entryOfRow(p), closeP = propCloseOf(p);
    const closeSide = entry.side === "under" ? 1 - closeP : closeP;
    return (closeSide - entry.prob) * 100;
  });
  const mean = vals.length ? round2(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
  const positive = vals.length ? round2(100 * vals.filter(v => v > 0).length / vals.length) : null;
  let wins = 0, losses = 0, pushes = 0;
  for (const p of settled) {
    const side = String(p.takeSide || "").toLowerCase();
    if (side !== "over" && side !== "under") continue;
    if (p.outcome === "PUSH") { pushes++; continue; }
    if ((side === "over" && p.outcome === "OVER") || (side === "under" && p.outcome === "UNDER")) wins++;
    else if (p.outcome === "OVER" || p.outcome === "UNDER") losses++;
  }
  return {
    scope: "player_props_consensus",
    note: "Retail player props consensus CLV: open = earliest pregame de-vig consensus, prop_close = last pre-kickoff quote frozen at kickoff (Pinnacle anchored when present; live quotes and one-sided milestones excluded). CLV uses the recorded take, or the earliest pregame open when no take exists, so frozen closes count immediately.",
    targetGames: PROP_CLV_TARGET, target: PROP_CLV_TARGET,
    opened: opened.length, taken: taken.length, closed: closedWithTake.length, n: closedWithTake.length,
    settled: settled.length,
    open: Math.max(0, list.length - settled.length),
    meanPct: mean, positivePct: positive,
    wins, losses, pushes,
    positions: list.length, clvClosed: closedWithTake.length,
    marketFamilies: summarizePropClvByMarket(list),
    generatedAt: new Date(nowMs).toISOString()
  };
}
