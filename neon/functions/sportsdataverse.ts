// Sportsdataverse API + ESPN enrichment collector on Neon Functions.
// Stores modeling snapshots and odds ticks in Neon Postgres and writes the
// compact browser snapshot to Neon Object Storage on every collection.
import { Pool } from "pg";
import { attachDatabasePool } from "@neon/functions";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";

const VERSION = "1.3.0";
const SERVICE_NAME = "sportsdataverse-neon";
const SNAPSHOT_BUCKET = "sportsdataverse";
const SNAPSHOT_KEY = "snapshots/latest.json";
const SNAPSHOT_SCHEMA = "sportsdataverse-snapshot-v1";
const TICKS_SCHEMA = "sportsdataverse-ticks-v1";
const ENRICHMENT_SCHEMA = "sportsdataverse-enrichment-v1";
const CLOUDFLARE_FALLBACK_URL = "https://sportsdataverse-py.georginaluna503.workers.dev";
const TICK_FIELDS = [
  "capturedAt", "homeMl", "awayMl", "drawMl", "spread",
  "spreadHomeOdds", "spreadAwayOdds", "total", "overOdds", "underOdds"
];
const MAX_TICKS_PER_GAME = 12;
const ROTATION_WINDOW_MS = 5 * 60 * 1000;
const DEFAULT_MODELING_LIMIT = 500;
const MAX_MODELING_LIMIT = 5000;

const DEFAULT_LEAGUES = [
  { sport: "basketball", league: "nba", label: "NBA" },
  { sport: "basketball", league: "wnba", label: "WNBA" },
  { sport: "basketball", league: "mens-college-basketball", label: "NCAAB" },
  { sport: "football", league: "nfl", label: "NFL" },
  { sport: "football", league: "college-football", label: "NCAAF" },
  { sport: "hockey", league: "nhl", label: "NHL" },
  { sport: "baseball", league: "mlb", label: "MLB" },
  { sport: "soccer", league: "eng.1", label: "EPL" },
  { sport: "soccer", league: "uefa.champions", label: "UCL" }
];
const ESPN_BASE_URLS = ["https://site.api.espn.com", "https://site.web.api.espn.com"];
const ESPN_HEADERS = {
  "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
  accept: "application/json, text/plain, */*"
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
attachDatabasePool(pool);
let schemaReady: Promise<void> | null = null;
let s3: S3Client | null = null;

function getS3(): S3Client {
  if (!s3) {
    s3 = new S3Client({
      region: process.env.AWS_REGION || "us-east-2",
      endpoint: process.env.AWS_ENDPOINT_URL_S3,
      forcePathStyle: true,
      credentials: {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID || "",
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || ""
      }
    });
  }
  return s3;
}

function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = pool.query(`
      CREATE SCHEMA IF NOT EXISTS sportsdataverse;
      CREATE TABLE IF NOT EXISTS sportsdataverse.model_snapshots (
        league TEXT PRIMARY KEY,
        sport TEXT NOT NULL,
        league_label TEXT NOT NULL DEFAULT '',
        captured_at BIGINT NOT NULL,
        game_count INTEGER NOT NULL DEFAULT 0,
        payload_json JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS sportsdataverse.collector_runs (
        id BIGSERIAL PRIMARY KEY,
        started_at BIGINT NOT NULL,
        finished_at BIGINT NOT NULL,
        leagues_ok INTEGER NOT NULL DEFAULT 0,
        leagues_failed INTEGER NOT NULL DEFAULT 0,
        game_count INTEGER NOT NULL DEFAULT 0,
        errors JSONB NOT NULL DEFAULT '[]'::jsonb,
        ok BOOLEAN NOT NULL DEFAULT FALSE
      );
      CREATE TABLE IF NOT EXISTS sportsdataverse.odds_tick_batches (
        captured_at BIGINT PRIMARY KEY,
        tick_count INTEGER NOT NULL DEFAULT 0,
        payload_json JSONB NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sportsdataverse.model_enrichments (
        league TEXT PRIMARY KEY,
        sport TEXT NOT NULL DEFAULT '',
        captured_at BIGINT NOT NULL,
        game_count INTEGER NOT NULL DEFAULT 0,
        payload_json JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `).then(() => undefined).catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

function envList(value: string | undefined): Any[] {
  if (!value || !value.trim()) return DEFAULT_LEAGUES.map((x) => ({ ...x }));
  const out: Any[] = [];
  const seen = new Set<string>();
  for (const part of value.split(",")) {
    const [pathPart, labelPart] = part.trim().split(":");
    if (!pathPart || !pathPart.includes("/")) continue;
    const [sport, league] = pathPart.split("/").map((x) => x.trim());
    if (!sport || !league) continue;
    const key = `${sport}/${league}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const known = DEFAULT_LEAGUES.find((x) => x.sport === sport && x.league === league);
    out.push({ sport, league, label: (labelPart || known?.label || league.toUpperCase()).trim() });
  }
  return out.length ? out : DEFAULT_LEAGUES.map((x) => ({ ...x }));
}

function selectLeagues(leagues: Any[], nowMs: number, maxLeagues: number): Any[] {
  const max = Math.max(1, Math.floor(Number(maxLeagues) || 3));
  if (max >= leagues.length) return leagues.slice();
  const window = Math.floor(nowMs / ROTATION_WINDOW_MS);
  const start = (window * max) % leagues.length;
  return leagues.slice(start, start + max).concat(start + max > leagues.length ? leagues.slice(0, start + max - leagues.length) : []);
}

function parseIsoMs(value: Any): number | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function toNum(value: Any): number | null {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseAmerican(value: Any): number | null {
  const n = toNum(value);
  if (n === null || n === 0 || Math.abs(n) < 100 || Math.abs(n) > 1_000_000) return null;
  return Math.round(n);
}

function parseLine(value: Any): number | null {
  if (typeof value === "string") value = value.trim().replace(/^[ouOU]/, "");
  return toNum(value);
}

function implied(price: number | null): number | null {
  if (price === null) return null;
  return price < 0 ? Math.abs(price) / (Math.abs(price) + 100) : 100 / (price + 100);
}

function noVig(map: Record<string, number | null>): Record<string, number | null> | null {
  const entries = Object.entries(map).filter(([, v]) => v !== null) as [string, number][];
  if (entries.length < 2) return null;
  const probs: Record<string, number> = {};
  let sum = 0;
  for (const [key, price] of entries) {
    const p = implied(price) || 0;
    probs[key] = p;
    sum += p;
  }
  if (!(sum > 0)) return null;
  const out: Record<string, number | null> = {};
  for (const key of Object.keys(map)) out[key] = probs[key] !== undefined ? round(probs[key] / sum, 6) : null;
  return out;
}

function round(value: number | null, places: number): number | null {
  return value === null || !Number.isFinite(value) ? null : Number(value.toFixed(places));
}

function sideMarket(entry: Any, marketKey: string, side: string): Any {
  const market = entry && typeof entry[marketKey] === "object" ? entry[marketKey] : null;
  if (!market) return {};
  const node = market[side];
  if (!node || typeof node !== "object") return {};
  const close = node.close && typeof node.close === "object" ? node.close : {};
  const open = node.open && typeof node.open === "object" ? node.open : {};
  return {
    closeOdds: parseAmerican(close.odds),
    openOdds: parseAmerican(open.odds),
    closeLine: parseLine(close.line),
    openLine: parseLine(open.line)
  };
}

function oldTeamOdds(entry: Any, side: string, field: string): number | null {
  const key = side === "home" ? "homeTeamOdds" : "awayTeamOdds";
  const node = entry[key];
  return node && typeof node === "object" ? parseAmerican(node[field]) : null;
}

function oldDraw(entry: Any): number | null {
  for (const key of ["drawOdds", "drawTeamOdds"]) {
    const node = entry[key];
    if (node && typeof node === "object") {
      const price = parseAmerican(node.moneyLine ?? node.moneyline);
      if (price !== null) return price;
    }
  }
  for (const key of ["drawMoneyLine", "drawMoneyline"]) {
    const price = parseAmerican(entry[key]);
    if (price !== null) return price;
  }
  return null;
}

function parseMarket(entry: Any): Any {
  if (!entry || typeof entry !== "object") return null;
  const provider = entry.provider && typeof entry.provider === "object" ? entry.provider : {};
  const providerName = provider.name || provider.displayName || entry.providerName || "";
  const homeMl = sideMarket(entry, "moneyline", "home");
  const awayMl = sideMarket(entry, "moneyline", "away");
  const drawMl = sideMarket(entry, "moneyline", "draw");
  const home = homeMl.closeOdds ?? oldTeamOdds(entry, "home", "moneyLine");
  const away = awayMl.closeOdds ?? oldTeamOdds(entry, "away", "moneyLine");
  const draw = drawMl.closeOdds ?? oldDraw(entry);
  const openHome = homeMl.openOdds;
  const openAway = awayMl.openOdds;
  const openDraw = drawMl.openOdds;
  const homeSpread = sideMarket(entry, "pointSpread", "home");
  const awaySpread = sideMarket(entry, "pointSpread", "away");
  const spread = homeSpread.closeLine ?? parseLine(entry.spread);
  const spreadHome = homeSpread.closeOdds ?? oldTeamOdds(entry, "home", "spreadOdds");
  const spreadAway = awaySpread.closeOdds ?? oldTeamOdds(entry, "away", "spreadOdds");
  const overTotal = sideMarket(entry, "total", "over");
  const underTotal = sideMarket(entry, "total", "under");
  const total = overTotal.closeLine ?? underTotal.closeLine ?? parseLine(entry.overUnder);
  const over = overTotal.closeOdds ?? parseAmerican(entry.overOdds);
  const under = underTotal.closeOdds ?? parseAmerican(entry.underOdds);
  const moneyline = { home, away, draw };
  const spreadPair = { home: spreadHome, away: spreadAway };
  const totalPair = { over, under };
  if (![home, away, draw, openHome, openAway, spread, spreadHome, spreadAway, total, over, under].some((v) => v !== null)) return null;
  const mlImp = { home: implied(home), away: implied(away), draw: implied(draw) };
  const spImp = { home: implied(spreadHome), away: implied(spreadAway) };
  const totImp = { over: implied(over), under: implied(under) };
  const mlNoVig = noVig(moneyline) || {};
  const spNoVig = noVig(spreadPair) || {};
  const totNoVig = noVig(totalPair) || {};
  return {
    provider: String(providerName),
    details: typeof entry.details === "string" ? entry.details : "",
    moneyline: { home, away, draw, openHome, openAway, openDraw },
    spread: {
      line: spread, homeOdds: spreadHome, awayOdds: spreadAway,
      openLine: homeSpread.openLine, openHomeOdds: homeSpread.openOdds, openAwayOdds: awaySpread.openOdds
    },
    total: {
      line: total, overOdds: over, underOdds: under,
      openLine: overTotal.openLine ?? underTotal.openLine,
      openOverOdds: overTotal.openOdds, openUnderOdds: underTotal.openOdds
    },
    implied: {
      home: round(mlImp.home, 6), away: round(mlImp.away, 6), draw: round(mlImp.draw, 6),
      spreadHome: round(spImp.home, 6), spreadAway: round(spImp.away, 6),
      over: round(totImp.over, 6), under: round(totImp.under, 6)
    },
    noVig: {
      home: round(mlNoVig.home ?? null, 6), away: round(mlNoVig.away ?? null, 6), draw: round(mlNoVig.draw ?? null, 6),
      spreadHome: round(spNoVig.home ?? null, 6), spreadAway: round(spNoVig.away ?? null, 6),
      over: round(totNoVig.over ?? null, 6), under: round(totNoVig.under ?? null, 6)
    }
  };
}

function marketScore(market: Any): number {
  return [market.moneyline.home, market.moneyline.away, market.moneyline.draw,
    market.spread.line, market.spread.homeOdds, market.spread.awayOdds,
    market.total.line, market.total.overOdds, market.total.underOdds]
    .filter((v) => v !== null && v !== undefined).length;
}

function pickMarket(rawOdds: Any): Any {
  if (!Array.isArray(rawOdds)) return null;
  let best: Any = null;
  let bestScore = -1;
  for (const entry of rawOdds) {
    const parsed = parseMarket(entry);
    if (!parsed) continue;
    const score = marketScore(parsed);
    if (score > bestScore) { best = parsed; bestScore = score; }
  }
  return best;
}

function teamFromCompetitor(comp: Any): Any {
  const team = comp && typeof comp.team === "object" ? comp.team : {};
  const records = Array.isArray(comp?.records) ? comp.records : [];
  let record = null;
  for (const item of records) {
    if (item && typeof item === "object" && item.summary) {
      record = String(item.summary);
      if (item.type === "total") break;
    }
  }
  return {
    id: String(team.id || comp?.id || ""),
    name: team.displayName || team.name || "",
    shortName: team.shortDisplayName || team.name || "",
    abbreviation: team.abbreviation || "",
    record
  };
}

function normalizeEvent(event: Any, leagueInfo: Any, capturedAt: number): Any {
  if (!event || typeof event !== "object" || event.id === undefined || event.id === null || String(event.id).trim() === "") return null;
  const comps = Array.isArray(event.competitions) ? event.competitions : [];
  const comp = comps[0] && typeof comps[0] === "object" ? comps[0] : {};
  const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
  const home = competitors.find((c: Any) => c && c.homeAway === "home");
  const away = competitors.find((c: Any) => c && c.homeAway === "away");
  if (!home || !away) return null;
  const statusObj = (comp.status && typeof comp.status === "object" ? comp.status : (event.status && typeof event.status === "object" ? event.status : {}));
  const typeObj = statusObj.type && typeof statusObj.type === "object" ? statusObj.type : {};
  let state = String(typeObj.state || "").toLowerCase();
  const completed = Boolean(typeObj.completed);
  if (!["pre", "in", "post"].includes(state)) state = completed ? "post" : "pre";
  const statusDetail = typeObj.shortDetail || typeObj.detail || typeObj.description || "";
  const venue = comp.venue && typeof comp.venue === "object" ? comp.venue : (event.venue && typeof event.venue === "object" ? event.venue : {});
  const homeTeam = teamFromCompetitor(home);
  const awayTeam = teamFromCompetitor(away);
  return {
    gameId: `espn:${event.id}`,
    source: "espn",
    sport: leagueInfo.sport,
    league: leagueInfo.league,
    leagueLabel: leagueInfo.label,
    name: String(event.shortName || event.name || `${awayTeam.name} at ${homeTeam.name}`),
    startMs: parseIsoMs(event.date || comp.date),
    status: state,
    statusDetail: String(statusDetail),
    completed,
    neutralSite: Boolean(comp.neutralSite),
    venue: String(venue.fullName || ""),
    homeTeam,
    awayTeam,
    score: { home: toNum(home.score) === null ? null : Math.trunc(toNum(home.score) as number), away: toNum(away.score) === null ? null : Math.trunc(toNum(away.score) as number) },
    market: pickMarket(comp.odds),
    capturedAt: capturedAt
  };
}

function normalizeScoreboard(payload: Any, leagueInfo: Any, capturedAt: number): Any[] {
  if (!payload || !Array.isArray(payload.events)) return [];
  const games: Any[] = [];
  const seen = new Set<string>();
  for (const event of payload.events) {
    const game = normalizeEvent(event, leagueInfo, capturedAt);
    if (!game || seen.has(game.gameId)) continue;
    seen.add(game.gameId);
    games.push(game);
  }
  return games;
}

function mergeSnapshotGames(previousGames: Any[], newGames: Any[]): Any[] {
  const previous = new Map<string, Any>();
  for (const g of previousGames || []) if (g && g.gameId) previous.set(String(g.gameId), g);
  const merged: Any[] = [];
  for (const game of newGames || []) {
    const old = previous.get(String(game.gameId || ""));
    if (!old) { merged.push(game); continue; }
    const copy = { ...game };
    const oldMarket = old.market && typeof old.market === "object" ? old.market : null;
    const newMarket = copy.market && typeof copy.market === "object" ? copy.market : null;
    const oldStatus = String(old.status || "").toLowerCase();
    const newStatus = String(copy.status || "").toLowerCase();
    if (newStatus === "pre") {
      copy.market = newMarket !== null ? newMarket : oldMarket;
      copy.marketFrozen = false;
    } else if ((oldStatus === "pre" || old.marketFrozen === true) && oldMarket !== null) {
      copy.market = oldMarket;
      copy.marketFrozen = true;
      copy.marketCapturedAt = old.marketCapturedAt || old.capturedAt;
    } else {
      copy.market = newMarket !== null ? newMarket : oldMarket;
      copy.marketFrozen = false;
      if (copy.market === null) delete copy.market;
    }
    merged.push(copy);
  }
  return merged;
}

function compactMarket(market: Any): Any {
  if (!market || typeof market !== "object") return null;
  const ml = market.moneyline || {};
  const sp = market.spread || {};
  const tot = market.total || {};
  return {
    provider: String(market.provider || ""),
    moneyline: { home: ml.home ?? null, away: ml.away ?? null, draw: ml.draw ?? null, openHome: ml.openHome ?? null, openAway: ml.openAway ?? null, openDraw: ml.openDraw ?? null },
    spread: { line: sp.line ?? null, homeOdds: sp.homeOdds ?? null, awayOdds: sp.awayOdds ?? null },
    total: { line: tot.line ?? null, overOdds: tot.overOdds ?? null, underOdds: tot.underOdds ?? null }
  };
}

function marketSignature(market: Any): string {
  const c = compactMarket(market);
  return c ? JSON.stringify(c) : "";
}

function buildChangedTicks(snapshots: Any[], previousGames: Map<string, Any[]>, capturedAt: number): Any[] {
  const prevIndex = new Map<string, Any>();
  for (const [league, games] of previousGames.entries()) {
    for (const g of games || []) if (g && g.gameId) prevIndex.set(`${league}|${g.gameId}`, g);
  }
  const ticks: Any[] = [];
  for (const snap of snapshots) {
    for (const game of snap.games || []) {
      if (!game || !game.gameId || !game.market || typeof game.market !== "object") continue;
      const prev = prevIndex.get(`${snap.league}|${game.gameId}`);
      const prevMarket = prev && prev.market && typeof prev.market === "object" ? prev.market : null;
      if (prevMarket && marketSignature(prevMarket) === marketSignature(game.market)) continue;
      const compact = compactMarket(game.market);
      if (!compact) continue;
      ticks.push({
        gameId: String(game.gameId),
        league: String(snap.league || ""),
        capturedAt: Number(game.marketCapturedAt || game.capturedAt || capturedAt),
        market: compact
      });
    }
  }
  return ticks;
}

function tickArray(tick: Any): Any[] {
  const market = tick.market || {};
  const ml = market.moneyline || {};
  const sp = market.spread || {};
  const tot = market.total || {};
  return [Number(tick.capturedAt || 0), ml.home ?? null, ml.away ?? null, ml.draw ?? null, sp.line ?? null, sp.homeOdds ?? null, sp.awayOdds ?? null, tot.line ?? null, tot.overOdds ?? null, tot.underOdds ?? null];
}

function compactGame(game: Any): Any {
  if (!game || typeof game !== "object") return null;
  const out: Any = {
    gameId: String(game.gameId || ""),
    sport: String(game.sport || ""),
    league: String(game.league || ""),
    leagueLabel: String(game.leagueLabel || ""),
    name: String(game.name || ""),
    startMs: game.startMs ?? null,
    status: String(game.status || ""),
    completed: Boolean(game.completed),
    homeTeam: { name: game.homeTeam?.name || "", shortName: game.homeTeam?.shortName || "", abbreviation: game.homeTeam?.abbreviation || "" },
    awayTeam: { name: game.awayTeam?.name || "", shortName: game.awayTeam?.shortName || "", abbreviation: game.awayTeam?.abbreviation || "" },
    capturedAt: game.capturedAt ?? null
  };
  if (game.score && (game.score.home !== null || game.score.away !== null)) out.score = { home: game.score.home, away: game.score.away };
  const market = compactMarket(game.market);
  if (market) out.market = market;
  if (game.marketFrozen === true) out.marketFrozen = true;
  if (game.marketCapturedAt !== undefined && game.marketCapturedAt !== null) out.marketCapturedAt = game.marketCapturedAt;
  return out;
}

async function fetchJson(url: string): Promise<Any> {
  const res = await fetch(url, { headers: ESPN_HEADERS });
  if (!res.ok) throw new Error(`HTTP ${res.status} from ${url}`);
  const text = await res.text();
  try { return JSON.parse(text); } catch { throw new Error(`Invalid JSON from ${url}`); }
}

async function collectLeague(leagueInfo: Any, capturedAt: number): Promise<Any[]> {
  let lastError: Any = null;
  for (const base of ESPN_BASE_URLS) {
    const url = `${base}/apis/site/v2/sports/${leagueInfo.sport}/${leagueInfo.league}/scoreboard?limit=100`;
    try {
      const payload = await fetchJson(url);
      if (!payload || !Array.isArray(payload.events)) throw new Error("response has no events list");
      return normalizeScoreboard(payload, leagueInfo, capturedAt);
    } catch (err) { lastError = err; }
  }
  throw lastError || new Error(`ESPN unavailable for ${leagueInfo.sport}/${leagueInfo.league}`);
}

async function loadSnapshots(league?: string | null): Promise<Any[]> {
  await ensureSchema();
  const result = league
    ? await pool.query("SELECT league, sport, league_label, captured_at, game_count, payload_json FROM sportsdataverse.model_snapshots WHERE lower(league) = lower($1) ORDER BY league", [league])
    : await pool.query("SELECT league, sport, league_label, captured_at, game_count, payload_json FROM sportsdataverse.model_snapshots ORDER BY league");
  return result.rows.map((row: Any) => {
    const payload = typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : (row.payload_json || {});
    const games = Array.isArray(payload.games) ? payload.games : [];
    return {
      league: row.league,
      sport: row.sport,
      label: row.league_label || row.league,
      capturedAt: Number(row.captured_at || 0),
      gameCount: Number(row.game_count || games.length),
      games
    };
  });
}

async function loadTicks(gameId?: string | null, league?: string | null, limit = 5000): Promise<Any[]> {
  await ensureSchema();
  const batches = await pool.query("SELECT captured_at, payload_json FROM sportsdataverse.odds_tick_batches ORDER BY captured_at DESC LIMIT 500");
  const ticks: Any[] = [];
  for (const row of batches.rows) {
    const payload = typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : (row.payload_json || []);
    if (Array.isArray(payload)) ticks.push(...payload.filter((x: Any) => x && typeof x === "object"));
  }
  const gameFilter = String(gameId || "").trim();
  const leagueFilter = String(league || "").trim().toLowerCase();
  const matched = ticks.filter((t) => (!gameFilter || String(t.gameId || "") === gameFilter) && (!leagueFilter || String(t.league || "").toLowerCase() === leagueFilter));
  matched.sort((a, b) => Number(a.capturedAt || 0) - Number(b.capturedAt || 0));
  const cap = Math.max(1, Math.min(5000, Number(limit) || 5000));
  return matched.slice(-cap);
}

function metaOf(snapshot: Any): Any {
  const games = Array.isArray(snapshot.games) ? snapshot.games : [];
  return {
    league: snapshot.league, sport: snapshot.sport, label: snapshot.label,
    capturedAt: snapshot.capturedAt, gameCount: snapshot.gameCount ?? games.length,
    gamesWithOdds: games.filter((g: Any) => g && g.market).length
  };
}

async function buildSnapshot(nowMs = Date.now()): Promise<Any> {
  const snapshots = await loadSnapshots();
  const ticks = await loadTicks();
  const byGame = new Map<string, Any[]>();
  for (const tick of ticks) {
    const id = String(tick.gameId || "");
    if (!id) continue;
    if (!byGame.has(id)) byGame.set(id, []);
    byGame.get(id)!.push(tick);
  }
  const enrichment = buildEnrichmentData(snapshots, nowMs, {}, 5000);
  const enrichedByKey = new Map<string, Any>();
  for (const item of enrichment.games) enrichedByKey.set(`${item.league}|${item.gameId}`, item);
  const games: Any[] = [];
  let tickCount = 0;
  for (const snap of snapshots) {
    for (const raw of snap.games || []) {
      const game = compactGame(raw);
      if (!game) continue;
      const trail = (byGame.get(game.gameId) || []).slice(-MAX_TICKS_PER_GAME);
      if (trail.length) {
        game.ticks = trail.map(tickArray);
        tickCount += trail.length;
      }
      const enriched = enrichedByKey.get(`${snap.league}|${game.gameId}`);
      if (enriched && enriched.model) { game.model = enriched.model; game.modelEdgePct = enriched.modelEdgePct; }
      games.push(game);
    }
  }
  games.sort((a, b) => Number(a.startMs || 0) - Number(b.startMs || 0) || String(a.gameId).localeCompare(String(b.gameId)));
  return {
    schema: SNAPSHOT_SCHEMA,
    generatedAt: nowMs,
    count: games.length,
    totalMatched: games.length,
    tickCount,
    tickFields: TICK_FIELDS,
    snapshots: snapshots.map(metaOf),
    enrichment: { schema: ENRICHMENT_SCHEMA, generatedAt: nowMs, summary: enrichment.summary, teams: enrichment.teams },
    games
  };
}

async function collectAll(nowMs: number): Promise<Any> {
  await ensureSchema();
  const leagues = envList(process.env.ESPN_LEAGUES);
  const maxLeagues = Math.max(1, Math.min(20, Number(process.env.ESPN_MAX_LEAGUES_PER_RUN) || 3));
  const selected = selectLeagues(leagues, nowMs, maxLeagues);
  const selectedNames = selected.map((l) => l.league);
  const existing = await loadSnapshots();
  const previousGames = new Map<string, Any[]>();
  for (const snap of existing) if (selectedNames.includes(snap.league)) previousGames.set(snap.league, snap.games || []);
  const snapshots: Any[] = [];
  const errors: string[] = [];
  for (const leagueInfo of selected) {
    try {
      const fetched = await collectLeague(leagueInfo, nowMs);
      const games = mergeSnapshotGames(previousGames.get(leagueInfo.league) || [], fetched);
      snapshots.push({ league: leagueInfo.league, sport: leagueInfo.sport, label: leagueInfo.label, capturedAt: nowMs, gameCount: games.length, games });
    } catch (err: Any) {
      errors.push(`${leagueInfo.sport}/${leagueInfo.league}: ${err?.message || err}`);
    }
  }
  const finished = Date.now();
  const run = {
    startedAt: nowMs, finishedAt: Math.max(nowMs, finished),
    leaguesOk: snapshots.length, leaguesFailed: errors.length,
    gameCount: snapshots.reduce((sum, s) => sum + s.gameCount, 0), errors, ok: errors.length === 0
  };
  {
    for (const snap of snapshots) {
      await pool.query(
        `INSERT INTO sportsdataverse.model_snapshots (league, sport, league_label, captured_at, game_count, payload_json, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, NOW())
         ON CONFLICT (league) DO UPDATE SET sport = EXCLUDED.sport, league_label = EXCLUDED.league_label,
           captured_at = EXCLUDED.captured_at, game_count = EXCLUDED.game_count, payload_json = EXCLUDED.payload_json, updated_at = NOW()`,
        [snap.league, snap.sport, snap.label, snap.capturedAt, snap.gameCount, JSON.stringify({ games: snap.games })]
      );
      const leagueEnrichment = buildEnrichmentData([snap], finished, { league: snap.league }, 5000);
      await pool.query(
        `INSERT INTO sportsdataverse.model_enrichments (league, sport, captured_at, game_count, payload_json, updated_at)
         VALUES ($1, $2, $3, $4, $5, NOW())
         ON CONFLICT (league) DO UPDATE SET sport = EXCLUDED.sport, captured_at = EXCLUDED.captured_at,
           game_count = EXCLUDED.game_count, payload_json = EXCLUDED.payload_json, updated_at = NOW()`,
        [snap.league, snap.sport, finished, leagueEnrichment.count, JSON.stringify({ summary: leagueEnrichment.summary, teams: leagueEnrichment.teams, games: leagueEnrichment.games })]
      );
    }
    await pool.query(
      "INSERT INTO sportsdataverse.collector_runs (started_at, finished_at, leagues_ok, leagues_failed, game_count, errors, ok) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [run.startedAt, run.finishedAt, run.leaguesOk, run.leaguesFailed, run.gameCount, JSON.stringify(run.errors), run.ok]
    );
    const changed = buildChangedTicks(snapshots, previousGames, nowMs);
    if (changed.length) {
      const groups = new Map<number, Any[]>();
      for (const tick of changed) {
        const stamp = Number(tick.capturedAt || nowMs);
        if (!groups.has(stamp)) groups.set(stamp, []);
        groups.get(stamp)!.push(tick);
      }
      for (const [stamp, ticks] of groups.entries()) {
        await pool.query(
          "INSERT INTO sportsdataverse.odds_tick_batches (captured_at, tick_count, payload_json) VALUES ($1,$2,$3) ON CONFLICT (captured_at) DO UPDATE SET tick_count = EXCLUDED.tick_count, payload_json = EXCLUDED.payload_json",
          [stamp, ticks.length, JSON.stringify(ticks)]
        );
      }
      await pool.query("DELETE FROM sportsdataverse.odds_tick_batches WHERE captured_at < $1", [nowMs - 14 * 24 * 60 * 60 * 1000]);
    }
    const compact = await buildSnapshot(finished);
    await getS3().send(new PutObjectCommand({
      Bucket: SNAPSHOT_BUCKET,
      Key: SNAPSHOT_KEY,
      Body: JSON.stringify(compact),
      ContentType: "application/json",
      CacheControl: "public, max-age=30"
    }));
  }
  return {
    ok: run.ok, startedAt: run.startedAt, finishedAt: run.finishedAt,
    storage: "neon-postgres", objectStorage: `${SNAPSHOT_BUCKET}/${SNAPSHOT_KEY}`,
    leaguesSelected: selected.map((l) => `${l.sport}/${l.league}`),
    leaguesOk: run.leaguesOk, leaguesFailed: run.leaguesFailed, gameCount: run.gameCount,
    gamesWithOdds: snapshots.reduce((sum, s) => sum + s.games.filter((g: Any) => g.market).length, 0),
    snapshots: snapshots.map(metaOf), errors,
    ...(errors.length ? { error: errors.join("; ") } : {})
  };
}

function probability(value: Any, name: string): number {
  const n = Number(value);
  if (value === null || value === undefined || value === "" || typeof value === "boolean" || !Number.isFinite(n) || n < 0 || n > 1) {
    throw new Error(`${name} must be between 0 and 1`);
  }
  return n;
}

function fairForSide(price: number, others: Any[]): [number, boolean] {
  const map: Record<string, number> = { side: price };
  let index = 0;
  for (const other of others || []) {
    const p = parseAmerican(other);
    if (p !== null) map[`other${index++}`] = p;
  }
  const norm = noVig(map);
  if (norm && norm.side !== null && norm.side !== undefined) return [norm.side, true];
  return [implied(price) as number, false];
}

function edgeResult(prob: number, price: number, fair: number, noVigUsed: boolean): Any {
  const dec = price > 0 ? 1 + price / 100 : 1 + 100 / Math.abs(price);
  const kelly = Math.max(0, (prob * dec - 1) / (dec - 1));
  const edge = prob - fair;
  const value = prob * (dec - 1) - (1 - prob);
  return {
    modelProbability: round(prob, 6), americanOdds: price, impliedProbability: round(implied(price), 6),
    fairProbability: round(fair, 6), fairAmericanOdds: fair > 0 && fair < 1 ? (fair >= 0.5 ? -Math.max(100, Math.round(100 * fair / (1 - fair))) : Math.max(100, Math.round(100 * (1 - fair) / fair))) : null,
    decimalOdds: round(dec, 4), edgePct: round(edge * 100, 4), expectedValuePct: round(value * 100, 4),
    kellyFraction: round(kelly, 6), kellyPct: round(kelly * 100, 2), positiveEdge: edge > 0, positiveEv: value > 0, noVigUsed
  };
}

function computeEdge(payload: Any, snapshots?: Any[]): Any {
  const prob = probability(payload.modelProbability ?? payload.probability, "modelProbability");
  if (payload.gameId) {
    const side = String(payload.side || "").trim().toLowerCase();
    if (!side) throw new Error("side is required");
    const marketName = String(payload.market || "moneyline").trim().toLowerCase();
    const game = (snapshots || []).flatMap((s) => s.games || []).find((g: Any) => String(g.gameId) === String(payload.gameId));
    if (!game) throw Object.assign(new Error(`Game '${payload.gameId}' was not found in stored snapshots`), { status: 404 });
    const market = game.market;
    if (!market || typeof market !== "object") throw new Error(`Game '${payload.gameId}' has no stored market odds`);
    let price: number | null = null; let line: Any = null; let others: any[] = [];
    if (marketName === "moneyline") {
      const node = market.moneyline || {};
      const sides: Any = { home: node.home, away: node.away, draw: node.draw };
      if (!(side in sides)) throw new Error("side must be home, away, or draw for moneyline");
      price = sides[side];
      if (price === null || price === undefined) throw new Error(`No stored moneyline for side '${side}'`);
      others = Object.entries(sides).filter(([k, v]) => k !== side && v !== null && v !== undefined).map(([, v]) => v);
    } else if (marketName === "spread") {
      const node = market.spread || {};
      const sides: Any = { home: node.homeOdds, away: node.awayOdds };
      if (!(side in sides)) throw new Error("side must be home or away for spread");
      price = sides[side];
      if (price === null || price === undefined) throw new Error(`No stored spread price for side '${side}'`);
      others = Object.entries(sides).filter(([k, v]) => k !== side && v !== null && v !== undefined).map(([, v]) => v);
      line = node.line; if (typeof line === "number" && side === "away") line = -line;
    } else if (marketName === "total") {
      const node = market.total || {};
      const sides: Any = { over: node.overOdds, under: node.underOdds };
      if (!(side in sides)) throw new Error("side must be over or under for total");
      price = sides[side];
      if (price === null || price === undefined) throw new Error(`No stored total price for side '${side}'`);
      others = Object.entries(sides).filter(([k, v]) => k !== side && v !== null && v !== undefined).map(([, v]) => v);
      line = node.line;
    } else throw new Error("market must be moneyline, spread, or total");
    const p = parseAmerican(price);
    if (p === null) throw new Error("Stored price is invalid");
    const [fair, used] = fairForSide(p, others);
    return { schema: "sportsdataverse-edge-v1", mode: "game", market: marketName, side, gameId: game.gameId, league: game.league, sport: game.sport, line, gameLabel: game.name, ...edgeResult(prob, p, fair, used) };
  }
  const p = parseAmerican(payload.americanOdds ?? payload.odds);
  if (p === null) throw new Error("americanOdds must be an integer with abs(value) >= 100");
  const opposite = payload.oppositeOdds ?? payload.otherOdds;
  const [fair, used] = fairForSide(p, opposite !== undefined && opposite !== null ? [opposite] : []);
  return { schema: "sportsdataverse-edge-v1", mode: "direct", market: "direct", side: null, line: null, ...edgeResult(prob, p, fair, used) };
}

function enrichmentAmericanToProb(price: Any): number | null {
  const n = parseAmerican(price);
  if (n === null) return null;
  return n < 0 ? Math.abs(n) / (Math.abs(n) + 100) : 100 / (n + 100);
}

function enrichmentProbToAmerican(prob: number | null): number | null {
  if (prob === null || !Number.isFinite(prob) || prob <= 0 || prob >= 1) return null;
  return Math.round(prob >= 0.5 ? (-100 * prob) / (1 - prob) : (100 * (1 - prob)) / prob);
}

function enrichmentNoVig(raw: Record<string, number | null>): Record<string, number> {
  const valid: Record<string, number> = {};
  for (const [k, v] of Object.entries(raw || {})) if (v !== null && Number.isFinite(v) && v > 0) valid[k] = v;
  const total = Object.values(valid).reduce((sum, v) => sum + v, 0);
  const out: Record<string, number> = {};
  if (total <= 0) return out;
  for (const [k, v] of Object.entries(valid)) out[k] = v / total;
  return out;
}

function enrichmentMarket(market: Any): Any {
  if (!market || typeof market !== "object") return null;
  const ml = market.moneyline || {};
  const sp = market.spread || {};
  const tot = market.total || {};
  const mlPrices: Record<string, Any> = { home: ml.home ?? null, away: ml.away ?? null, draw: ml.draw ?? null };
  const mlImplied: Record<string, number | null> = {};
  for (const [side, price] of Object.entries(mlPrices)) mlImplied[side] = enrichmentAmericanToProb(price);
  const mlValid: Record<string, number | null> = {};
  for (const [side, p] of Object.entries(mlImplied)) if (p !== null) mlValid[side] = p;
  const mlFair = enrichmentNoVig(mlValid);
  const mlFairOdds: Record<string, number | null> = {};
  for (const [side, p] of Object.entries(mlFair)) mlFairOdds[side] = enrichmentProbToAmerican(p);
  const mlCount = Object.keys(mlValid).length;
  const hold = mlCount >= 2 ? Object.values(mlValid).reduce((s: number, v) => s + Number(v), 0) - 1 : null;
  const movement: Record<string, number> = {};
  const openPrices: Record<string, Any> = { home: ml.openHome ?? null, away: ml.openAway ?? null, draw: ml.openDraw ?? null };
  for (const side of ["home", "away", "draw"]) {
    const cur = mlImplied[side];
    const open = enrichmentAmericanToProb(openPrices[side]);
    if (cur !== null && open !== null) movement[`${side}ProbDelta`] = Number(round(cur - open, 5));
  }
  const spreadPrices: Record<string, Any> = { home: sp.homeOdds ?? null, away: sp.awayOdds ?? null };
  const spreadImplied: Record<string, number | null> = {};
  const spreadValid: Record<string, number | null> = {};
  for (const [side, price] of Object.entries(spreadPrices)) { const p = enrichmentAmericanToProb(price); spreadImplied[side] = p; if (p !== null) spreadValid[side] = p; }
  const spreadFair = enrichmentNoVig(spreadValid);
  const totalPrices: Record<string, Any> = { over: tot.overOdds ?? null, under: tot.underOdds ?? null };
  const totalImplied: Record<string, number | null> = {};
  const totalValid: Record<string, number | null> = {};
  for (const [side, price] of Object.entries(totalPrices)) { const p = enrichmentAmericanToProb(price); totalImplied[side] = p; if (p !== null) totalValid[side] = p; }
  const totalFair = enrichmentNoVig(totalValid);
  const roundMap = (map: Record<string, number | null>) => Object.fromEntries(Object.entries(map).filter(([, v]) => v !== null).map(([k, v]) => [k, Number(round(v, 5))]));
  const fairOddsMap = (map: Record<string, number>) => Object.fromEntries(Object.entries(map).map(([k, v]) => [k, enrichmentProbToAmerican(v)]));
  return {
    provider: String(market.provider || ""),
    moneyline: { prices: mlPrices, implied: roundMap(mlImplied), fair: roundMap(mlFair), fairOdds: mlFairOdds, holdPct: hold === null ? null : round(hold * 100, 3) },
    movement,
    spread: { line: toNum(sp.line), prices: spreadPrices, implied: roundMap(spreadImplied), fair: roundMap(spreadFair), fairOdds: fairOddsMap(spreadFair) },
    total: { line: toNum(tot.line), prices: totalPrices, implied: roundMap(totalImplied), fair: roundMap(totalFair), fairOdds: fairOddsMap(totalFair) },
    complete: mlCount > 0 && (toNum(sp.line) !== null || toNum(tot.line) !== null),
    holdPct: hold === null ? null : round(hold * 100, 3)
  };
}

function enrichmentTeamKey(team: Any): string {
  return String(team?.abbreviation || team?.shortName || team?.name || "").trim();
}

function buildEnrichmentTeams(snapshots: Any[]): Any[] {
  const rows = new Map<string, Any>();
  const completed: Any[] = [];
  for (const snap of snapshots) {
    for (const game of snap?.games || []) {
      const hs = toNum(game?.score?.home);
      const as = toNum(game?.score?.away);
      if (!game?.completed || hs === null || as === null) continue;
      completed.push({ start: toNum(game.startMs) || 0, league: String(snap.league || ""), game, hs, as });
    }
  }
  completed.sort((a, b) => a.start - b.start || String(a.game?.gameId || "").localeCompare(String(b.game?.gameId || "")));
  for (const item of completed) {
    for (const [side, team, own, other] of [["home", item.game.homeTeam, item.hs, item.as], ["away", item.game.awayTeam, item.as, item.hs]] as Any[]) {
      const key = enrichmentTeamKey(team);
      if (!key) continue;
      const rowKey = `${item.league}|${key}`;
      if (!rows.has(rowKey)) rows.set(rowKey, { league: item.league, key, name: String(team?.name || team?.shortName || team?.abbreviation || ""), abbreviation: String(team?.abbreviation || ""), games: 0, wins: 0, losses: 0, draws: 0, pointsFor: 0, pointsAgainst: 0, homeGames: 0, awayGames: 0, form: [] });
      const row = rows.get(rowKey);
      row.games += 1;
      if (side === "home") row.homeGames += 1; else row.awayGames += 1;
      row.pointsFor += own; row.pointsAgainst += other;
      if (own > other) { row.wins += 1; row.form.push("W"); }
      else if (own < other) { row.losses += 1; row.form.push("L"); }
      else { row.draws += 1; row.form.push("D"); }
    }
  }
  const out: Any[] = [];
  for (const row of rows.values()) {
    const games = row.games || 1;
    const margin = (row.pointsFor - row.pointsAgainst) / games;
    const winPct = (row.wins + 0.5 * row.draws) / games;
    out.push({ ...row, avgPointsFor: Number(round(row.pointsFor / games, 2)), avgPointsAgainst: Number(round(row.pointsAgainst / games, 2)), avgMargin: Number(round(margin, 2)), winPct: Number(round(winPct, 4)), rating: Number(round(1500 + winPct * 200 + margin * 20, 1)), form: row.form.slice(-5) });
  }
  out.sort((a, b) => String(a.league).localeCompare(String(b.league)) || b.rating - a.rating || String(a.key).localeCompare(String(b.key)));
  return out;
}

function enrichGameModel(game: Any, teamIndex: Map<string, Any>): Any {
  if (!game || typeof game !== "object") return null;
  const league = String(game.league || "");
  const homeKey = enrichmentTeamKey(game.homeTeam);
  const awayKey = enrichmentTeamKey(game.awayTeam);
  const homeStats = teamIndex.get(`${league}|${homeKey}`) || null;
  const awayStats = teamIndex.get(`${league}|${awayKey}`) || null;
  const market = enrichmentMarket(game.market);
  let model: Any = null;
  if (homeStats && awayStats) {
    const diff = (Number(homeStats.rating || 1500) + 45) - Number(awayStats.rating || 1500);
    const homeProb = 1 / (1 + Math.pow(10, -diff / 400));
    model = { modelHomeProbability: Number(round(homeProb, 5)), modelAwayProbability: Number(round(1 - homeProb, 5)), ratingDiff: Number(round(diff, 1)) };
  }
  const fairHome = market?.moneyline?.fair?.home;
  const modelEdgePct = model && fairHome !== undefined && fairHome !== null ? Number(round((model.modelHomeProbability - Number(fairHome)) * 100, 3)) : null;
  const out: Any = {
    gameId: String(game.gameId || ""), league, sport: String(game.sport || ""), leagueLabel: String(game.leagueLabel || ""),
    name: String(game.name || ""), startMs: game.startMs ?? null, status: String(game.status || ""), completed: Boolean(game.completed),
    homeTeam: { name: String(game.homeTeam?.name || ""), shortName: String(game.homeTeam?.shortName || ""), abbreviation: String(game.homeTeam?.abbreviation || "") },
    awayTeam: { name: String(game.awayTeam?.name || ""), shortName: String(game.awayTeam?.shortName || ""), abbreviation: String(game.awayTeam?.abbreviation || "") },
    market, model, modelEdgePct
  };
  if (game.score && (game.score.home !== null || game.score.away !== null)) out.score = { home: game.score.home, away: game.score.away };
  if (homeStats) out.homeStats = { games: homeStats.games, wins: homeStats.wins, losses: homeStats.losses, draws: homeStats.draws, winPct: homeStats.winPct, avgMargin: homeStats.avgMargin, rating: homeStats.rating, form: homeStats.form };
  if (awayStats) out.awayStats = { games: awayStats.games, wins: awayStats.wins, losses: awayStats.losses, draws: awayStats.draws, winPct: awayStats.winPct, avgMargin: awayStats.avgMargin, rating: awayStats.rating, form: awayStats.form };
  return out;
}

function buildEnrichmentData(snapshots: Any[], nowMs: number, filters: Any = {}, limit = 500): Any {
  const teams = buildEnrichmentTeams(snapshots);
  const teamIndex = new Map<string, Any>();
  for (const row of teams) teamIndex.set(`${row.league}|${row.key}`, row);
  const games: Any[] = [];
  for (const snap of snapshots) for (const game of snap?.games || []) {
    const enriched = enrichGameModel(game, teamIndex);
    if (enriched) games.push(enriched);
  }
  games.sort((a, b) => Number(a.startMs || 0) - Number(b.startMs || 0) || String(a.gameId).localeCompare(String(b.gameId)));
  const cap = Math.max(1, Math.min(5000, Number(limit) || 500));
  const totalMatched = games.length;
  const sliced = games.slice(0, cap);
  const holds = sliced.map((g) => g.market?.holdPct).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  const edges = sliced.map((g) => g.modelEdgePct).filter((v) => v !== null && v !== undefined && Number.isFinite(Number(v))).map(Number);
  return {
    schema: ENRICHMENT_SCHEMA, generatedAt: nowMs, count: sliced.length, totalMatched, filters: filters || {},
    summary: {
      leagues: Array.from(new Set(sliced.map((g) => g.league).filter(Boolean))).sort(),
      games: sliced.length,
      gamesWithOdds: sliced.filter((g) => g.market).length,
      gamesCompleted: sliced.filter((g) => g.completed).length,
      teams: teams.length,
      averageHoldPct: holds.length ? Number(round(holds.reduce((s, v) => s + v, 0) / holds.length, 3)) : null,
      averageModelEdgePct: edges.length ? Number(round(edges.reduce((s, v) => s + v, 0) / edges.length, 3)) : null
    },
    teams,
    games: sliced
  };
}

function parseQuery(search: string): URLSearchParams {
  return new URLSearchParams(search || "");
}

function json(data: Any, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type, accept, x-collector-token, x-neon-trigger-invocation-id",
      ...extraHeaders
    }
  });
}

async function health(): Promise<Any> {
  await ensureSchema();
  let storageError: string | null = null;
  let snapshots: Any[] = [];
  let lastRun: Any = null;
  try {
    snapshots = await loadSnapshots();
    const rows = await pool.query("SELECT id, started_at, finished_at, leagues_ok, leagues_failed, game_count, errors, ok FROM sportsdataverse.collector_runs ORDER BY id DESC LIMIT 1");
    if (rows.rows[0]) {
      const r = rows.rows[0];
      lastRun = {
        id: Number(r.id), startedAt: Number(r.started_at), finishedAt: Number(r.finished_at),
        leaguesOk: r.leagues_ok, leaguesFailed: r.leagues_failed, gameCount: r.game_count,
        errors: typeof r.errors === "string" ? JSON.parse(r.errors) : (r.errors || []), ok: Boolean(r.ok)
      };
    }
  } catch (err: Any) { storageError = String(err?.message || err); }
  return {
    ok: true, service: SERVICE_NAME, version: VERSION, schema: "sportsdataverse-health-v1",
    time: Date.now(), storage: "neon-postgres", runtime: "neon-functions",
    objectStorage: { bucket: SNAPSHOT_BUCKET, key: SNAPSHOT_KEY },
    fallbackConfigured: Boolean(process.env.CLOUDFLARE_FALLBACK_URL || CLOUDFLARE_FALLBACK_URL),
    fallbackSource: process.env.CLOUDFLARE_FALLBACK_URL || CLOUDFLARE_FALLBACK_URL,
    sources: { espn: { leagues: envList(process.env.ESPN_LEAGUES).map((l) => `${l.sport}/${l.league}`), maxLeaguesPerRun: Number(process.env.ESPN_MAX_LEAGUES_PER_RUN) || 3 } },
    snapshot: { path: "/api/snapshot", schema: SNAPSHOT_SCHEMA },
    enrichment: { path: "/v1/enrichment", schema: ENRICHMENT_SCHEMA, worker: "neon-typescript" },
    snapshots: snapshots.map(metaOf), lastRun, ...(storageError ? { storageError } : {})
  };
}

async function fallbackRead(path: string, search: string, headers: Headers): Promise<any | null> {
  if (headers.get("x-sdv-fallback-hop")) return null;
  const base = (process.env.CLOUDFLARE_FALLBACK_URL || CLOUDFLARE_FALLBACK_URL).replace(/\/+$/, "");
  try {
    const res = await fetch(base + path + (search || ""), {
      headers: { ...ESPN_HEADERS, accept: "application/json", "x-sdv-fallback-hop": "neon-to-cloudflare" }
    });
    if (!res.ok) return null;
    const text = await res.text();
    try { return JSON.parse(text); } catch { return null; }
  } catch (_) { return null; }
}

function fallbackEnvelope(payload: any, base: string): any {
  if (!payload || typeof payload !== "object") return payload;
  return { ...payload, fallback: true, fallbackSource: base.replace(/\/+$/, "") };
}

export default async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const query = parseQuery(url.search);
  if (method === "OPTIONS") return new Response("", { status: 204, headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, accept, x-collector-token, x-neon-trigger-invocation-id" } });
  try {
    if (path === "/" || path === "/v1/health") {
      if (method !== "GET") return json({ error: "Method not allowed" }, 405);
      return json(await health());
    }
    if (["/api/snapshot", "/snapshot.json", "/v1/snapshot.json"].includes(path)) {
      if (method !== "GET") return json({ error: "Method not allowed" }, 405);
      let payload = await buildSnapshot(Date.now());
      if (!payload.count) {
        const remote = await fallbackRead(path, url.search, request.headers);
        if (remote && typeof remote === "object") payload = fallbackEnvelope(remote, process.env.CLOUDFLARE_FALLBACK_URL || CLOUDFLARE_FALLBACK_URL);
      }
      return json(payload, 200, { "cache-control": "public, max-age=30, stale-while-revalidate=120" });
    }
    if (path === "/v1/modeling-data") {
      if (method !== "GET") return json({ error: "Method not allowed" }, 405);
      const league = query.get("league");
      const sport = query.get("sport");
      const status = query.get("status");
      const gameId = query.get("gameId");
      const limit = Math.max(1, Math.min(MAX_MODELING_LIMIT, Number(query.get("limit") || process.env.MODELING_DATA_LIMIT || DEFAULT_MODELING_LIMIT) || DEFAULT_MODELING_LIMIT));
      let snapshots = await loadSnapshots(league);
      if (sport) snapshots = snapshots.filter((s) => String(s.sport).toLowerCase() === sport.toLowerCase());
      const meta = snapshots.map(metaOf);
      let games = snapshots.flatMap((s) => s.games || []);
      if (status) games = games.filter((g: Any) => String(g.status || "").toLowerCase() === status.toLowerCase());
      if (gameId) games = games.filter((g: Any) => String(g.gameId) === gameId);
      games.sort((a: Any, b: Any) => Number(a.startMs || 0) - Number(b.startMs || 0) || String(a.gameId).localeCompare(String(b.gameId)));
      const sliced = games.slice(0, limit);
      if (!sliced.length) {
        const remote = await fallbackRead(path, url.search, request.headers);
        if (remote && typeof remote === "object") return json(fallbackEnvelope(remote, process.env.CLOUDFLARE_FALLBACK_URL || CLOUDFLARE_FALLBACK_URL));
      }
      return json({ schema: "sportsdataverse-modeling-data-v1", generatedAt: Date.now(), count: sliced.length, totalMatched: games.length, filters: { league, sport, status, gameId, limit }, snapshots: meta, games: sliced });
    }
    if (path === "/v1/enrichment") {
      if (method !== "GET") return json({ error: "Method not allowed" }, 405);
      const league = query.get("league");
      const sport = query.get("sport");
      const status = query.get("status");
      const gameId = query.get("gameId");
      const limit = Math.max(1, Math.min(5000, Number(query.get("limit") || process.env.ENRICHMENT_LIMIT || 500) || 500));
      let snapshots = await loadSnapshots(league);
      if (sport) snapshots = snapshots.filter((s) => String(s.sport).toLowerCase() === sport.toLowerCase());
      const filtered = snapshots.map((snap) => ({
        ...snap,
        games: (snap.games || []).filter((game: Any) => (!status || String(game.status || "").toLowerCase() === status.toLowerCase()) && (!gameId || String(game.gameId) === gameId))
      })).filter((snap) => snap.games.length > 0 || (!status && !gameId));
      let payload = buildEnrichmentData(filtered, Date.now(), { league, sport, status, gameId, limit }, limit);
      if (!payload.count) {
        const remote = await fallbackRead(path, url.search, request.headers);
        if (remote && typeof remote === "object") payload = fallbackEnvelope(remote, process.env.CLOUDFLARE_FALLBACK_URL || CLOUDFLARE_FALLBACK_URL);
      }
      return json(payload);
    }
    if (path === "/v1/ticks") {
      if (method !== "GET") return json({ error: "Method not allowed" }, 405);
      const gameId = query.get("gameId"); const league = query.get("league");
      const limit = Math.max(1, Math.min(5000, Number(query.get("limit") || 500) || 500));
      const ticks = await loadTicks(gameId, league, limit);
      if (!ticks.length) {
        const remote = await fallbackRead(path, url.search, request.headers);
        if (remote && typeof remote === "object") return json(fallbackEnvelope(remote, process.env.CLOUDFLARE_FALLBACK_URL || CLOUDFLARE_FALLBACK_URL));
      }
      return json({ schema: TICKS_SCHEMA, generatedAt: Date.now(), count: ticks.length, filters: { gameId, league, limit }, ticks });
    }
    if (path === "/v1/edge") {
      let payload: Any = {};
      if (method === "GET") {
        for (const key of ["modelProbability", "probability", "americanOdds", "odds", "oppositeOdds", "gameId", "side", "market", "league"]) {
          const v = query.get(key); if (v !== null) payload[key] = v;
        }
      } else if (method === "POST") {
        payload = await request.json().catch(() => null);
        if (!payload || typeof payload !== "object") return json({ error: "Invalid JSON body" }, 400);
      } else return json({ error: "Method not allowed" }, 405);
      let snapshots: Any[] | undefined;
      if (payload.gameId) snapshots = await loadSnapshots(payload.league || null);
      try { return json(computeEdge(payload, snapshots)); }
      catch (err: Any) { return json({ error: String(err?.message || err) }, err?.status === 404 ? 404 : 400); }
    }
    if (path === "/v1/collect") {
      if (method !== "POST") return json({ error: "Method not allowed" }, 405);
      const configured = process.env.COLLECTOR_TOKEN;
      const trigger = request.headers.get("x-neon-trigger-invocation-id");
      if (configured && !trigger && request.headers.get("x-collector-token") !== configured) return json({ error: "Unauthorized" }, 401);
      return json(await collectAll(Date.now()));
    }
    if (path === "/v1/clear") {
      if (method !== "POST") return json({ error: "Method not allowed" }, 405);
      const configured = process.env.COLLECTOR_TOKEN;
      if (configured && request.headers.get("x-collector-token") !== configured) return json({ error: "Unauthorized" }, 401);
      await ensureSchema();
      const counts = await pool.query("SELECT (SELECT COUNT(*) FROM sportsdataverse.model_snapshots) AS snapshots, (SELECT COUNT(*) FROM sportsdataverse.collector_runs) AS runs");
      await pool.query("DELETE FROM sportsdataverse.model_snapshots; DELETE FROM sportsdataverse.collector_runs; DELETE FROM sportsdataverse.odds_tick_batches; DELETE FROM sportsdataverse.model_enrichments;");
      return json({ ok: true, cleared: true, snapshots: Number(counts.rows[0]?.snapshots || 0), runs: Number(counts.rows[0]?.runs || 0) });
    }
    return json({ error: "Not found" }, 404);
  } catch (err: Any) {
    console.error("sportsdataverse function error", err);
    return json({ error: "Internal server error", detail: process.env.NODE_ENV === "development" ? String(err?.message || err) : undefined }, 500);
  }
}
