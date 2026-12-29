// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/providers.mjs — Provider fetchers and parsers
 *
 * Ports the Pinnacle Arcadia guest API flow from sportsdata-mcp
 * (DanielTomaro13/sportsdata-mcp) to Cloudflare Workers JavaScript.
 * Also collects pregame ESPN scoreboard odds for the scheduled collector.
 * ═══════════════════════════════════════════════════════════════════════ */

export const PINNACLE_BASE_URL = "https://guest.api.arcadia.pinnacle.com/0.1";
export const PINNACLE_HEADERS = Object.freeze({
  "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
  accept: "application/json",
  origin: "https://www.pinnacle.com",
  referer: "https://www.pinnacle.com/",
  // Public web-client guest key from Pinnacle's front-end (not a user secret).
  "x-api-key": "CmX2KcMrXuFmNg6YFbmTxE0y9CIrOi0R"
});

export const ESPN_SITE_BASE_URLS = Object.freeze([
  "https://site.api.espn.com",
  "https://site.web.api.espn.com"
]);

// Same headers that the working MCP espn_scoreboard tool sends. The Worker
// egress is blocked on site.web.api.espn.com but not on site.api.espn.com.
export const ESPN_HEADERS = Object.freeze({
  "user-agent": "sportsdata-mcp (+https://github.com/DanielTomaro13/sportsdata-mcp)",
  accept: "application/json, text/plain, */*"
});

export const DEFAULT_ESPN_LEAGUES = Object.freeze([
  { sport: "basketball", league: "nba", label: "NBA" },
  { sport: "basketball", league: "wnba", label: "WNBA" },
  { sport: "basketball", league: "mens-college-basketball", label: "NCAAB" },
  { sport: "football", league: "nfl", label: "NFL" },
  { sport: "football", league: "college-football", label: "NCAAF" },
  { sport: "hockey", league: "nhl", label: "NHL" },
  { sport: "baseball", league: "mlb", label: "MLB" },
  { sport: "soccer", league: "eng.1", label: "EPL" },
  { sport: "soccer", league: "uefa.champions", label: "UCL" }
]);

// Workers Free allows 50 external subrequests per invocation, and redirects
// also count. Keep the planned fetch calls low (20) so one run stays inside
// the limit and leaves room for D1 queries.
export const DEFAULT_MAX_FETCH_REQUESTS = 20;
export const DEFAULT_ESPN_MAX_LEAGUES_PER_RUN = 3;
export const DEFAULT_PINNACLE_MAX_SPORTS = 5;
export const DEFAULT_PINNACLE_MAX_MATCHUPS = 14;
const ESPN_ROTATION_WINDOW_MS = 5 * 60 * 1000;

const DEFAULT_PINNACLE_SPORT_RE = /basketball|baseball|football|soccer|hockey|tennis|mma|mixed martial|boxing/i;
const PINNACLE_SPORT_ALIASES = Object.freeze({
  mma: "mixed martial arts",
  ufc: "mixed martial arts"
});
const PINNACLE_EXCLUDED_SPORT_RE = /table tennis|padel tennis|field hockey/i;
const PINNACLE_DERIVATIVE_LEAGUE_RE = /\b(bookings?|corners?|cards?|specials?|correct score|player props?|team totals?|half[- ]?time)\b/i;
const PINNACLE_MAJOR_LEAGUE_RE = /\b(NBA|WNBA|NCAAB?|NCAAF?|NFL|NHL|MLB|Premier League|Champions League|Europa League|Conference League|Spain - La Liga|Italy - Serie A|France - Ligue 1)\b/i;

export function clampInt(value, min, max, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

export function normalizeSportName(name) {
  const s = String(name || "").toLowerCase();
  if (/basketball/.test(s)) return "basketball";
  if (/baseball/.test(s)) return "baseball";
  if (/hockey/.test(s)) return "hockey";
  if (/soccer/.test(s)) return "soccer";
  if (/football/.test(s)) return "football";
  if (/tennis/.test(s)) return "tennis";
  if (/mma|mixed martial|ufc/.test(s)) return "mma";
  if (/boxing/.test(s)) return "boxing";
  if (/golf/.test(s)) return "golf";
  if (/racing|formula|nascar|motorsport|motor sport/.test(s)) return "racing";
  if (/esport|e-sport/.test(s)) return "esports";
  return s.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") || "other";
}

/** Parse American odds. Accepts decimal odds only when clearly in decimal range. */
export function parseAmericanPrice(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const raw = typeof value === "string" ? value.trim() : value;
  if (raw === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n === 0) return null;
  if (Math.abs(n) >= 100 && Math.abs(n) <= 1_000_000) return Math.round(n);
  if (n > 1 && n < 20) {
    return n >= 2 ? Math.round((n - 1) * 100) : Math.round(-100 / (n - 1));
  }
  return null;
}

export function parseLine(value) {
  if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseList(raw) {
  if (Array.isArray(raw)) return raw.map(v => String(v).trim()).filter(Boolean);
  if (typeof raw !== "string") return [];
  return raw.split(",").map(v => v.trim()).filter(Boolean);
}

export function parseEspnLeagues(raw) {
  const list = parseList(raw);
  if (!list.length) return DEFAULT_ESPN_LEAGUES.slice();
  const out = [];
  for (const item of list) {
    const [pathPart, labelPart] = item.split(":");
    const [sport, league] = pathPart.split("/");
    if (!sport || !league) continue;
    const known = DEFAULT_ESPN_LEAGUES.find(l => l.sport === sport && l.league === league);
    out.push({
      sport: sport.trim(),
      league: league.trim(),
      label: (labelPart || known?.label || league).trim().toUpperCase()
    });
  }
  return out.length ? out : DEFAULT_ESPN_LEAGUES.slice();
}

function normalizePinnacleSportName(name) {
  const key = String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
  return PINNACLE_SPORT_ALIASES[key] || key;
}

/**
 * Choose requested Pinnacle sports by id or exact name. A substring match made
 * "Hockey" hit "Field Hockey" and "Tennis" hit "Padel Tennis"; those sports
 * often have zero matchups and waste the per-run fetch budget.
 */
export function selectPinnacleSports(sports, { wantedIds = [], wantedNames = [], maxSports = DEFAULT_PINNACLE_MAX_SPORTS } = {}) {
  const list = (Array.isArray(sports) ? sports : []).filter(s => {
    if (!s || s.id === undefined || s.id === null) return false;
    const name = String(s.name || "");
    if (PINNACLE_EXCLUDED_SPORT_RE.test(name)) return false;
    const count = s.matchupCount;
    if (count !== undefined && count !== null && Number(count) <= 0) return false;
    return true;
  });
  const cap = Number.isFinite(Number(maxSports)) ? Math.max(0, Math.floor(Number(maxSports))) : DEFAULT_PINNACLE_MAX_SPORTS;
  let ordered;
  if (wantedIds.length) {
    const ids = wantedIds.map(Number);
    const byId = new Map(list.map(s => [Number(s.id), s]));
    ordered = [];
    const seen = new Set();
    for (const id of ids) {
      if (!Number.isFinite(id) || seen.has(id) || !byId.has(id)) continue;
      seen.add(id);
      ordered.push(byId.get(id));
    }
  } else if (wantedNames.length) {
    const names = wantedNames.map(normalizePinnacleSportName);
    ordered = [];
    const seen = new Set();
    for (const wanted of names) {
      for (const sport of list) {
        const id = Number(sport.id);
        if (seen.has(id)) continue;
        if (normalizePinnacleSportName(sport.name) !== wanted) continue;
        seen.add(id);
        ordered.push(sport);
      }
    }
  } else {
    ordered = list.filter(s => DEFAULT_PINNACLE_SPORT_RE.test(String(s.name || "")));
  }
  return ordered.slice(0, cap);
}

export function requestBudget(env = {}) {
  return clampInt(env?.MAX_FETCH_REQUESTS, 4, 200, DEFAULT_MAX_FETCH_REQUESTS);
}

// ESPN runs every fifth minute. Rotate a small league window per run so all
// configured leagues are covered over a few runs without exceeding the budget.
export function planEspnLeagueRun(env = {}, nowMs = Date.now()) {
  const leagues = parseEspnLeagues(env?.ESPN_LEAGUES);
  const cap = clampInt(env?.ESPN_MAX_LEAGUES_PER_RUN, 1, 50, DEFAULT_ESPN_MAX_LEAGUES_PER_RUN);
  if (leagues.length <= cap) return leagues.slice();
  const windowIndex = Math.floor((Number(nowMs) || 0) / ESPN_ROTATION_WINDOW_MS);
  const start = ((windowIndex * cap) % leagues.length + leagues.length) % leagues.length;
  const out = [];
  for (let i = 0; i < cap; i++) out.push(leagues[(start + i) % leagues.length]);
  return out;
}

export async function fetchJsonMeta(fetchImpl, url, options = {}) {
  const timeoutMs = clampInt(options.timeoutMs, 1000, 30000, 8000);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: "GET",
      headers: options.headers || { accept: "application/json" },
      signal: ctrl.signal
    });
    const text = await res.text();
    if (!res.ok) {
      const hint = /<!doctype|<html/i.test(text) ? " (HTML challenge or block page)" : "";
      throw new Error(`HTTP ${res.status}${hint}`);
    }
    const trimmed = text.trim();
    if (!trimmed || trimmed[0] === "<") throw new Error("non-JSON response (blocked or challenge page)");
    let json;
    try {
      json = JSON.parse(trimmed);
    } catch (_) {
      throw new Error("invalid JSON response");
    }
    // Upstream quote time comes from an explicit quote timestamp when the
    // provider supplies one, otherwise the upstream HTTP Date header. It is
    // never replaced by the worker capture clock.
    let sourceQuoteAt = null;
    const hasHeaders = Boolean(res.headers && typeof res.headers.get === "function");
    const headerDate = hasHeaders ? res.headers.get("date") : null;
    if (headerDate) { const ms = Date.parse(headerDate); if (Number.isFinite(ms)) sourceQuoteAt = ms; }
    else if (!hasHeaders) sourceQuoteAt = Date.now();
    const explicit = options.extractSourceQuoteAt && typeof options.extractSourceQuoteAt === "function" ? options.extractSourceQuoteAt(json) : null;
    if (Number.isFinite(Number(explicit)) && Number(explicit) > 0) sourceQuoteAt = Number(explicit);
    return { json, sourceQuoteAt, capturedAt: Date.now() };
  } catch (err) {
    if (err && err.name === "AbortError") throw new Error(`timeout after ${timeoutMs}ms`);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJson(fetchImpl, url, options = {}) {
  const envelope = await fetchJsonMeta(fetchImpl, url, options);
  return envelope.json;
}

async function mapLimit(items, limit, fn) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, list.length || 1)) }, async () => {
    while (true) {
      const idx = next++;
      if (idx >= list.length) return;
      out[idx] = await fn(list[idx], idx);
    }
  });
  await Promise.all(workers);
  return out;
}

function participantName(p) {
  return String(p?.name || p?.displayName || p?.shortName || "").trim();
}

function findParticipant(matchup, alignment) {
  const list = Array.isArray(matchup?.participants) ? matchup.participants : [];
  return list.find(p => String(p?.alignment || "").toLowerCase() === alignment) || null;
}

function priceSide(price, keySide, homeId, awayId) {
  const d = String(price?.designation || price?.side || "").trim().toLowerCase();
  if (d === "home" || d === "1") return "home";
  if (d === "away" || d === "2") return "away";
  if (d === "draw" || d === "tie" || d === "x") return "draw";
  if (d === "over" || d === "o") return "over";
  if (d === "under" || d === "u") return "under";
  const pid = price?.participantId !== undefined && price?.participantId !== null ? String(price.participantId) : "";
  if (pid && homeId && pid === homeId) return "home";
  if (pid && awayId && pid === awayId) return "away";
  if (d && homeId && d === homeId) return "home";
  if (d && awayId && d === awayId) return "away";
  if (keySide === "home" || keySide === "away" || keySide === "draw" || keySide === "over" || keySide === "under") return keySide;
  return null;
}

function marketKind(market) {
  const key = String(market?.key || "");
  const parts = key.split(";");
  const periodRaw = parts.length >= 2 && parts[1] !== "" ? Number(parts[1]) : Number(market?.period ?? 0);
  if (Number.isFinite(periodRaw) && periodRaw !== 0) return null;
  const typeRaw = String(market?.type || "").toLowerCase();
  const keyType = String(parts[2] || "").toLowerCase();
  if (/team.?total/.test(typeRaw) || keyType === "tt") return null;
  if (/money|moneyline|match.?winner/.test(typeRaw) || keyType === "m" || keyType === "ml" || keyType === "moneyline") return "moneyline";
  if (/spread|handicap|run.?line|puck.?line/.test(typeRaw) || keyType === "s") return "spread";
  if (/total|over.?under/.test(typeRaw) || keyType === "ou" || keyType === "tot" || keyType === "total") return "total";
  return null;
}

/**
 * Parse Pinnacle straight markets into one normalized sharp snapshot.
 * @param {any[]} markets
 * @param {any} matchup
 * @param {number} capturedAt
 * @param {{ sport?: string }} [options]
 */
const PINNACLE_PROP_UNITS = Object.freeze({
  points: "Total Points", assists: "Total Assists", rebounds: "Total Rebounds",
  pointsreboundsassist: "Points + Rebounds + Assists", pointsrebounds: "Points + Rebounds",
  pointsassists: "Points + Assists", reboundsassists: "Rebounds + Assists",
  threepointersmade: "Total 3-Pointers Made", threes: "Total 3-Pointers Made",
  steals: "Total Steals", blocks: "Total Blocks", turnovers: "Total Turnovers",
  shotsongoal: "Total Shots on Goal", shots: "Total Shots", saves: "Total Saves", goals: "Total Goals",
  hits: "Total Hits", homeruns: "Home Runs", totalbases: "Total Bases", strikeouts: "Strikeouts",
  stolenbases: "Stolen Bases", rbi: "RBIs",
  passingyards: "Passing Yards", rushingyards: "Rushing Yards", receivingyards: "Receiving Yards",
  passingtouchdowns: "Passing Touchdowns", rushingtouchdowns: "Rushing Touchdowns",
  receivingtouchdowns: "Receiving Touchdowns", receptions: "Receptions", interceptions: "Interceptions",
  sacks: "Sacks", tackles: "Tackles"
});

function propUnitsKey(raw) {
  return String(raw || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function pinnaclePropMarket(units, description, category = "") {
  if (/game props?|team props?|exact score|futures?|correct score/i.test(String(category || ""))) return null;
  const direct = PINNACLE_PROP_UNITS[propUnitsKey(units)];
  if (direct) return direct;
  const desc = String(description || "").toLowerCase();
  if (/points?\s*\+\s*rebounds?\s*\+\s*assists?|pra\b/.test(desc)) return "Points + Rebounds + Assists";
  if (/points?\s*\+\s*rebounds?|pts?\s*\+\s*rebs?/.test(desc)) return "Points + Rebounds";
  if (/points?\s*\+\s*assists?|pts?\s*\+\s*asts?/.test(desc)) return "Points + Assists";
  if (/rebounds?\s*\+\s*assists?|rebs?\s*\+\s*asts?/.test(desc)) return "Rebounds + Assists";
  if (/3[- ]?point|three/.test(desc)) return "Total 3-Pointers Made";
  if (/shots? on goal/.test(desc)) return "Total Shots on Goal";
  if (/shots? on target/.test(desc)) return "Total Shots";
  if (/goals?\s*(?:\+|and)\s*assists?/.test(desc)) return "Goals + Assists";
  if (/\bsaves?\b/.test(desc)) return "Total Saves";
  if (/passing touchdowns?/.test(desc)) return "Passing Touchdowns";
  if (/rushing touchdowns?/.test(desc)) return "Rushing Touchdowns";
  if (/receiving touchdowns?/.test(desc)) return "Receiving Touchdowns";
  if (/passing yards/.test(desc)) return "Passing Yards";
  if (/rushing yards/.test(desc)) return "Rushing Yards";
  if (/receiving yards/.test(desc)) return "Receiving Yards";
  if (/\breceptions?\b/.test(desc)) return "Receptions";
  if (/home runs?/.test(desc)) return "Home Runs";
  if (/total bases?/.test(desc)) return "Total Bases";
  if (/strikeouts?/.test(desc)) return "Strikeouts";
  if (/stolen bases?/.test(desc)) return "Stolen Bases";
  if (/runs batted in|\brbi\b/.test(desc)) return "RBIs";
  if (/\binterceptions?\b/.test(desc)) return "Interceptions";
  if (/\bsacks?\b/.test(desc)) return "Sacks";
  if (/\btackles?\b/.test(desc)) return "Tackles";
  if (/\bhits?\b/.test(desc)) return "Total Hits";
  if (/\bgoals?\b/.test(desc)) return "Total Goals";
  if (/\bshots?\b/.test(desc)) return "Total Shots";
  for (const key of ["points", "assists", "rebounds", "steals", "blocks", "turnovers"]) {
    if (new RegExp(`\\b${key}\\b`).test(desc)) return PINNACLE_PROP_UNITS[key];
  }
  return null;
}

function pinnaclePropPlayer(entry) {
  let desc = String(entry?.special?.description || entry?.special?.name || entry?.description || entry?.name || "").trim();
  if (!desc) return "";
  const by = desc.match(/\bby\s+(.+)$/i);
  if (by) desc = by[1];
  desc = desc.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
  if (/^(total|over|under)\b/i.test(desc)) {
    const parts = desc.split(/\s+-\s+|\s*:\s*/);
    if (parts.length > 1) desc = parts[parts.length - 1].trim();
  }
  const suffix = desc.match(/^(.+?)\s+(?:total\s+)?(?:points?\s*\+\s*rebounds?\s*\+\s*assists?|points?\s*\+\s*rebounds?|points?\s*\+\s*assists?|rebounds?\s*\+\s*assists?|points?|assists?|rebounds?|steals?|blocks?|turnovers?|3[- ]?pointers?(?:\s+made)?|shots? on goal|shots? on target|shots?|saves?|goals?|hits?|home runs?|total bases?|strikeouts?|stolen bases?|rbi|runs batted in|passing touchdowns?|rushing touchdowns?|receiving touchdowns?|passing yards|rushing yards|receiving yards|receptions?|interceptions?|sacks?|tackles?)\s*$/i);
  if (suffix && !/^(total|over|under)$/i.test(suffix[1].trim())) desc = suffix[1].trim();
  return desc;
}

/**
 * Parse Pinnacle player prop markets. Pinnacle exposes each prop as a related
 * special child matchup; the parent markets/related/straight response carries
 * the total prices keyed by that child matchup id.
 * @param {any[]} related
 * @param {any[]} markets
 * @param {any} matchup
 * @param {number} capturedAt
 */
export function parsePinnacleProps(related, markets, matchup, capturedAt, options = {}) {
  if (!Array.isArray(related) || !Array.isArray(markets) || !matchup) return [];
  const sourceQuoteAt = Number.isFinite(Number(options.sourceQuoteAt)) && Number(options.sourceQuoteAt) > 0 ? Number(options.sourceQuoteAt) : null;
  const specials = related.filter(r => r && r.id !== undefined && r.id !== null && (String(r.type || "").toLowerCase() === "special" || r.special));
  const props = [];
  const seen = new Set();
  for (const sp of specials) {
    const desc = String(sp?.special?.description || sp?.description || sp?.name || "");
    const market = pinnaclePropMarket(sp?.units || sp?.special?.units, desc, sp?.special?.category);
    if (!market) continue;
    const player = pinnaclePropPlayer(sp);
    if (!player) continue;
    const childId = Number(sp.id);
    for (const mk of markets) {
      if (!mk || typeof mk !== "object") continue;
      if (Number(mk.matchupId) !== childId) continue;
      if (Number(mk.period ?? 0) !== 0) continue;
      const type = String(mk.type || "").toLowerCase();
      if (!/total|over.?under/.test(type) || /team|money|spread|handicap/.test(type)) continue;
      if (/closed|cancel|suspend/i.test(String(mk.status || ""))) continue;
      const prices = Array.isArray(mk.prices) ? mk.prices : [];
      const parsed = prices.map((pr) => ({
        odds: parseAmericanPrice(pr?.price),
        points: parseLine(pr?.points),
        design: String(pr?.designation || pr?.side || pr?.name || "").toLowerCase(),
        pid: Number(pr?.participantId) || 0
      })).filter(pr => pr.odds !== null && pr.points !== null);
      if (!parsed.length) continue;
      let line = null, overOdds = null, underOdds = null;
      for (const pr of parsed) {
        if (/over|^o$/.test(pr.design)) { overOdds = pr.odds; line = pr.points; }
        else if (/under|^u$/.test(pr.design)) { underOdds = pr.odds; if (line === null) line = pr.points; }
      }
      if (overOdds === null || underOdds === null) {
        // Pinnacle totals carry participant ids, not over/under labels. The
        // lower id is the over side, matching the public web client order.
        const byPid = parsed.slice().sort((a, b) => a.pid - b.pid);
        if (byPid.length >= 2) {
          if (overOdds === null) overOdds = byPid[0].odds;
          if (underOdds === null) underOdds = byPid[byPid.length - 1].odds;
          if (line === null) line = byPid[0].points;
        }
      }
      // Keep one-sided props (milestones and yes/no markets) when a line and at
      // least one price exist; both-sides parsing above still fills paired lines.
      if (line === null || (overOdds === null && underOdds === null)) continue;
      const key = `${player.toLowerCase()}|${market}|${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      props.push({ player, market, line, overOdds, underOdds, capturedAt, sourceQuoteAt });
      if (props.length >= 400) return props;
    }
  }
  return props;
}

export function parsePinnacleMarkets(markets, matchup, capturedAt, options = {}) {
  if (!Array.isArray(markets) || !matchup) return null;
  const home = findParticipant(matchup, "home");
  const away = findParticipant(matchup, "away");
  const homeName = participantName(home);
  const awayName = participantName(away);
  if (!homeName || !awayName) return null;
  const homeId = home?.id !== undefined && home?.id !== null ? String(home.id) : "";
  const awayId = away?.id !== undefined && away?.id !== null ? String(away.id) : "";

  const candidates = [];
  for (const market of markets) {
    if (!market || typeof market !== "object") continue;
    const kind = marketKind(market);
    if (!kind) continue;
    const status = String(market.status || "").toLowerCase();
    if (/closed|cancel|suspend/.test(status)) continue;
    const key = String(market.key || "");
    const parts = key.split(";");
    const keySide = parts.length >= 5 ? String(parts[4] || "").toLowerCase() : "";
    const keyLine = parts.length >= 4 ? parseLine(parts[3]) : null;
    const isAlternate = market.isAlternate === true || /(?:^|;)alt(?:;|$)/i.test(key) || /alternate/i.test(String(market.type || ""));
    const prices = Array.isArray(market.prices) ? market.prices : [];
    candidates.push({ kind, key, keySide, keyLine, isAlternate, prices, market });
  }

  const pickCandidates = (kind) => candidates
    .filter(c => c.kind === kind)
    .sort((a, b) => {
      if (a.isAlternate !== b.isAlternate) return a.isAlternate ? 1 : -1;
      const ap = a.prices.length >= 2 ? 0 : 1;
      const bp = b.prices.length >= 2 ? 0 : 1;
      if (ap !== bp) return ap - bp;
      const am = a.market?.isMain === true ? 0 : 1;
      const bm = b.market?.isMain === true ? 0 : 1;
      return am - bm;
    });

  let homeMl = null, awayMl = null, drawMl = null;
  for (const c of pickCandidates("moneyline")) {
    for (const price of c.prices) {
      const side = priceSide(price, c.keySide, homeId, awayId);
      const odds = parseAmericanPrice(price?.price);
      if (odds === null) continue;
      if (side === "home" && homeMl === null) homeMl = odds;
      else if (side === "away" && awayMl === null) awayMl = odds;
      else if (side === "draw" && drawMl === null) drawMl = odds;
    }
  }

  let homeSpread = null, awaySpread = null, homeSpreadOdds = null, awaySpreadOdds = null;
  for (const c of pickCandidates("spread")) {
    for (const price of c.prices) {
      const side = priceSide(price, c.keySide, homeId, awayId);
      const odds = parseAmericanPrice(price?.price);
      const points = parseLine(price?.points) ?? c.keyLine;
      if (odds === null || points === null) continue;
      if (side === "home" && homeSpread === null) { homeSpread = points; homeSpreadOdds = odds; }
      else if (side === "away" && awaySpread === null) { awaySpread = points; awaySpreadOdds = odds; }
    }
    if (homeSpread !== null && awaySpread !== null) break;
  }

  let total = null, overOdds = null, underOdds = null;
  for (const c of pickCandidates("total")) {
    let overLine = null, underLine = null;
    for (const price of c.prices) {
      const side = priceSide(price, c.keySide, homeId, awayId);
      const odds = parseAmericanPrice(price?.price);
      const points = parseLine(price?.points) ?? c.keyLine;
      if (odds === null || points === null) continue;
      if (side === "over" && overOdds === null) { overLine = points; overOdds = odds; }
      else if (side === "under" && underOdds === null) { underLine = points; underOdds = odds; }
    }
    if (overLine !== null || underLine !== null) {
      total = overLine ?? underLine;
      break;
    }
  }

  if (homeMl === null && awayMl === null && drawMl === null && homeSpread === null && total === null) return null;
  const startMs = Date.parse(String(matchup.startTime || ""));
  const sportName = options.sport || matchup.sportName || matchup.sport || "";
  const leagueName = String(matchup.league?.name || matchup.leagueName || sportName || "");
  return {
    eventKey: `pinnacle:${matchup.id}`,
    provider: "Pinnacle",
    sport: normalizeSportName(sportName),
    league: leagueName,
    away: awayName,
    home: homeName,
    startMs: Number.isFinite(startMs) ? startMs : null,
    capturedAt,
    sourceQuoteAt: Number.isFinite(Number(options.sourceQuoteAt)) && Number(options.sourceQuoteAt) > 0 ? Number(options.sourceQuoteAt) : null,
    source: "sportsdata-mcp Pinnacle Arcadia",
    homeMl, awayMl, drawMl,
    spread: homeSpread,
    spreadOdds: homeSpreadOdds,
    awaySpreadOdds,
    total,
    overOdds,
    underOdds,
    isClosing: false
  };
}

/**
 * Parse ESPN scoreboard events into pregame odds snapshots.
 * @param {any} json
 * @param {{ sport: string, league: string, label?: string }} cfg
 * @param {number} nowMs
 */
export function parseEspnScoreboard(json, cfg, nowMs) {
  const events = Array.isArray(json?.events) ? json.events : [];
  const rows = [];
  const pickOdds = (...vals) => {
    for (const v of vals) {
      const o = parseAmericanPrice(v);
      if (o !== null) return o;
    }
    return null;
  };
  const pickLine = (...vals) => {
    for (const v of vals) {
      const l = parseLine(v);
      if (l !== null) return l;
    }
    return null;
  };
  for (const event of events) {
    if (!event || event.id === undefined || event.id === null) continue;
    const comp = Array.isArray(event.competitions) ? event.competitions[0] : null;
    if (!comp) continue;
    const state = String(comp.status?.type?.state || event.status?.type?.state || "").toLowerCase();
    if (state !== "pre") continue;
    const startMs = Date.parse(String(event.date || comp.date || ""));
    if (!Number.isFinite(startMs) || startMs <= nowMs) continue;
    const competitors = Array.isArray(comp.competitors) ? comp.competitors : [];
    const home = competitors.find(c => String(c?.homeAway || "").toLowerCase() === "home");
    const away = competitors.find(c => String(c?.homeAway || "").toLowerCase() === "away");
    const teamName = (c) => String(c?.team?.displayName || c?.team?.name || c?.team?.shortDisplayName || c?.team?.abbreviation || c?.displayName || "").trim();
    const homeName = teamName(home), awayName = teamName(away);
    if (!homeName || !awayName) continue;
    const oddsList = Array.isArray(comp.odds) ? comp.odds : [];
    for (const o of oddsList) {
      if (!o || typeof o !== "object") continue;
      const homeMl = pickOdds(o.homeTeamOdds?.moneyLine, o.homeTeamOdds?.current?.moneyLine?.american, o.homeMl, o.homeOdds);
      const awayMl = pickOdds(o.awayTeamOdds?.moneyLine, o.awayTeamOdds?.current?.moneyLine?.american, o.awayMl, o.awayOdds);
      const drawMl = pickOdds(o.drawTeamOdds?.moneyLine, o.drawTeamOdds?.current?.moneyLine?.american, o.drawMl, o.drawOdds?.moneyLine);
      const spread = pickLine(o.spread, o.pointSpread?.home?.close?.line, o.pointSpread?.home?.open?.line, o.homeTeamOdds?.pointSpread?.line, o.homeTeamOdds?.spread);
      const total = pickLine(o.overUnder, o.total?.over?.close?.line, o.total?.over?.open?.line, o.total?.over?.line, o.total?.line);
      if (homeMl === null && awayMl === null && drawMl === null && spread === null && total === null) continue;
      rows.push({
        eventKey: `espn:${event.id}`,
        providerId: String(o.provider?.id || o.providerId || "espn"),
        providerName: String(o.provider?.name || o.providerName || "ESPN"),
        sport: cfg.sport,
        league: cfg.label || cfg.league,
        away: awayName,
        home: homeName,
        startMs,
        capturedAt: nowMs,
        homeMl, awayMl, drawMl, spread, total,
        isPregame: true,
        isClosing: false
      });
      break;
    }
  }
  return rows;
}

function isEspnBlockError(err) {
  if (!err) return false;
  const msg = String(err.message || err);
  return Number(err.status) === 403 || /HTTP 403\b|HTML challenge or block page|non-JSON response \(blocked or challenge page\)/i.test(msg);
}

function espnBaseUrls(env = {}) {
  const urls = [];
  const add = (raw) => {
    const url = String(raw || "").trim().replace(/\/+$/, "");
    if (url && !urls.includes(url)) urls.push(url);
  };
  add(env?.ESPN_SITE_BASE_URL);
  for (const url of ESPN_SITE_BASE_URLS) add(url);
  return urls;
}

export async function collectEspnOdds({ env = {}, fetchImpl, nowMs, leagues, maxRequests }) {
  const bases = espnBaseUrls(env);
  const budget = Number.isFinite(Number(maxRequests))
    ? Math.max(0, Math.min(50, Math.round(Number(maxRequests))))
    : clampInt(env.ESPN_MAX_LEAGUES_PER_RUN, 1, 50, DEFAULT_ESPN_MAX_LEAGUES_PER_RUN);
  const planned = Array.isArray(leagues) ? leagues : planEspnLeagueRun(env, nowMs);
  const selected = planned.slice(0, budget);
  const timeoutMs = clampInt(env.PROVIDER_TIMEOUT_MS, 2000, 20000, 8000);
  const errors = [];
  const warnings = [];
  let requests = 0;
  const results = await mapLimit(selected, 4, async (cfg) => {
    const path = `/apis/site/v2/sports/${encodeURIComponent(cfg.sport)}/${encodeURIComponent(cfg.league)}/scoreboard`;
    let lastError = null;
    const failures = [];
    for (const base of bases) {
      requests++;
      try {
        const json = await fetchJson(fetchImpl, `${base}${path}`, { headers: { ...ESPN_HEADERS }, timeoutMs });
        return parseEspnScoreboard(json, cfg, nowMs);
      } catch (err) {
        lastError = err;
        const host = base.replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
        failures.push(`${host}: ${String(err?.message || err)}`);
      }
    }
    const msg = String(lastError?.message || lastError);
    const detail = failures.length ? ` [${failures.join("; ")}]` : "";
    // ESPN can block Worker egress with HTTP 403 or an HTML challenge page on
    // one host. Only warn after every host fallback fails.
    if (isEspnBlockError(lastError)) warnings.push(`ESPN ${cfg.label || cfg.league}: ${msg}${detail}`);
    else errors.push(`ESPN ${cfg.label || cfg.league}: ${msg}${detail}`);
    return [];
  });
  return { rows: results.flat(), errors: errors.slice(0, 8), warnings: warnings.slice(0, 8), requests };
}

export async function collectPinnacleSharp({ env = {}, fetchImpl, nowMs, maxRequests }) {
  const base = String(env.PINNACLE_BASE_URL || PINNACLE_BASE_URL).replace(/\/+$/, "");
  const headers = { ...PINNACLE_HEADERS };
  if (env.PINNACLE_API_KEY) headers["x-api-key"] = String(env.PINNACLE_API_KEY);
  const timeoutMs = clampInt(env.PROVIDER_TIMEOUT_MS, 2000, 20000, 8000);
  const maxSports = clampInt(env.PINNACLE_MAX_SPORTS, 1, 10, DEFAULT_PINNACLE_MAX_SPORTS);
  const maxMatchups = clampInt(env.PINNACLE_MAX_MATCHUPS, 1, 40, DEFAULT_PINNACLE_MAX_MATCHUPS);
  const lookaheadHours = clampInt(env.SHARP_LOOKAHEAD_HOURS, 1, 336, 168);
  const budget = Number.isFinite(Number(maxRequests))
    ? Math.max(0, Math.min(200, Math.round(Number(maxRequests))))
    : requestBudget(env);
  const errors = [];
  const warnings = [];
  const rows = [];
  let requests = 0;

  if (budget < 3) {
    return { rows, errors, warnings: ["Pinnacle skipped: request budget too small"], requests };
  }

  try {
    requests++;
    let sportsJson;
    try {
      sportsJson = await fetchJson(fetchImpl, `${base}/sports`, { headers, timeoutMs });
    } catch (err) {
      return { rows, errors: [`Pinnacle sports: ${err?.message || err}`], warnings, requests };
    }
    const sports = Array.isArray(sportsJson) ? sportsJson : [];
    const wantedIds = parseList(env.PINNACLE_SPORT_IDS).map(Number).filter(Number.isFinite);
    const wantedNames = parseList(env.PINNACLE_SPORTS);
    const selectedSports = selectPinnacleSports(sports, { wantedIds, wantedNames, maxSports });
    // Reserve one request for a market call after the sport matchup calls.
    const allowedSports = Math.max(0, Math.min(selectedSports.length, budget - requests - 1));
    if (allowedSports === 0) return { rows, errors, warnings, requests };

    const candidates = [];
    await mapLimit(selectedSports.slice(0, allowedSports), 3, async (sport) => {
      requests++;
      try {
        // Highlighted matchups are Pinnacle's featured board (NBA, NFL, NHL,
        // NCAA, major soccer). The full matchup list starts with small leagues
        // and fills the market budget before major games appear.
        const matchups = await fetchJson(fetchImpl, `${base}/sports/${encodeURIComponent(sport.id)}/matchups/highlighted`, { headers, timeoutMs });
        if (!Array.isArray(matchups)) return;
        for (const m of matchups) {
          if (!m || m.id === undefined || m.id === null) continue;
          if (m.hasMarkets === false || m.isLive === true) continue;
          const type = String(m.type || "").toLowerCase();
          if (type && type !== "matchup") continue;
          const leagueName = String(m.league?.name || "");
          if (PINNACLE_DERIVATIVE_LEAGUE_RE.test(leagueName)) continue;
          const startMs = Date.parse(String(m.startTime || ""));
          if (!Number.isFinite(startMs) || startMs <= nowMs || startMs > nowMs + lookaheadHours * 3600000) continue;
          if (!findParticipant(m, "home") || !findParticipant(m, "away")) continue;
          candidates.push({ ...m, _sportName: sport.name || "" });
        }
      } catch (err) {
        if (errors.length < 8) errors.push(`Pinnacle ${sport.name || sport.id} matchups: ${err?.message || err}`);
      }
    });

    const leaguePriority = (m) => {
      const league = String(m.league?.name || "");
      if (PINNACLE_MAJOR_LEAGUE_RE.test(league)) return 0;
      if (/^Germany - Bundesliga$/i.test(league) && /^soccer$/i.test(String(m._sportName || ""))) return 0;
      if (m.isHighlighted === true) return 1;
      return 2;
    };
    candidates.sort((a, b) => leaguePriority(a) - leaguePriority(b) || Date.parse(String(a.startTime || "")) - Date.parse(String(b.startTime || "")));
    const includeProps = String(env.PINNACLE_PROPS ?? "1") !== "0";
    const perMatchupRequests = includeProps ? 2 : 1;
    const marketBudget = Math.max(0, budget - requests);
    const selected = candidates.slice(0, Math.min(maxMatchups, Math.floor(marketBudget / perMatchupRequests)));
    await mapLimit(selected, 3, async (matchup) => {
      requests += perMatchupRequests;
      try {
        const marketsUrl = `${base}/matchups/${encodeURIComponent(matchup.id)}/markets/related/straight`;
        const marketsPromise = fetchJsonMeta(fetchImpl, marketsUrl, { headers, timeoutMs });
        const relatedPromise = includeProps
          ? fetchJson(fetchImpl, `${base}/matchups/${encodeURIComponent(matchup.id)}/related`, { headers, timeoutMs }).catch((err) => {
            // The related-child endpoint is optional props metadata. A 403 or
            // timeout here must not mark the whole sharp-mirror run as failed,
            // and null tells the store not to erase the last good prop lines.
            if (warnings.length < 8) warnings.push(`Pinnacle related ${matchup.id}: ${err?.message || err}`);
            return null;
          })
          : Promise.resolve([]);
        const [marketsEnvelope, related] = await Promise.all([marketsPromise, relatedPromise]);
        const markets = marketsEnvelope.json;
        const row = parsePinnacleMarkets(markets, matchup, nowMs, { sport: matchup._sportName, sourceQuoteAt: marketsEnvelope.sourceQuoteAt });
        if (row) {
          if (includeProps && Array.isArray(related)) {
            const props = parsePinnacleProps(related, markets, matchup, nowMs, { sourceQuoteAt: marketsEnvelope.sourceQuoteAt });
            if (props.length) row.props = props;
          }
          rows.push(row);
        }
      } catch (err) {
        if (errors.length < 8) errors.push(`Pinnacle markets ${matchup.id}: ${err?.message || err}`);
      }
    });
  } catch (err) {
    if (errors.length < 8) errors.push(`Pinnacle collector: ${err?.message || err}`);
  }
  return { rows, errors: errors.slice(0, 8), warnings: warnings.slice(0, 8), requests };
}

function noVigProbs(awayMl, homeMl, drawMl) {
  const implied = (o) => {
    const n = Number(o);
    if (!Number.isFinite(n) || n === 0) return null;
    return n > 0 ? 100 / (n + 100) : (-n) / (-n + 100);
  };
  const pA = implied(awayMl), pH = implied(homeMl), pD = implied(drawMl);
  if (pA === null || pH === null) return null;
  const sum = pA + pH + (pD !== null ? pD : 0);
  if (!(sum > 0)) return null;
  return { away: pA / sum, home: pH / sum, draw: pD !== null ? pD / sum : null };
}

export function computeClvPct(opening, closing) {
  if (!opening || !closing) return null;
  const open = noVigProbs(opening.awayMl, opening.homeMl, opening.drawMl);
  const close = noVigProbs(closing.awayMl, closing.homeMl, closing.drawMl);
  if (!open || !close) return null;
  const pct = (a, b) => (a !== null && b !== null ? Number(((b - a) * 100).toFixed(2)) : null);
  return {
    awayClvPct: pct(open.away, close.away),
    homeClvPct: pct(open.home, close.home),
    drawClvPct: pct(open.draw, close.draw)
  };
}

function lineView(s) {
  if (!s) return null;
  return {
    capturedAt: s.capturedAt,
    sourceQuoteAt: s.sourceQuoteAt ?? null,
    homeMl: s.homeMl ?? null,
    awayMl: s.awayMl ?? null,
    drawMl: s.drawMl ?? null,
    spread: s.spread ?? null,
    spreadOdds: s.spreadOdds ?? null,
    awaySpreadOdds: s.awaySpreadOdds ?? null,
    total: s.total ?? null,
    overOdds: s.overOdds ?? null,
    underOdds: s.underOdds ?? null
  };
}

function groupBy(rows, keyFn) {
  const map = new Map();
  for (const row of rows) {
    const key = keyFn(row);
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row);
  }
  return map;
}

function feedOptions(options = {}) {
  const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
  return {
    nowMs,
    sinceMs: Number.isFinite(Number(options.sinceMs)) ? Number(options.sinceMs) : nowMs - 14 * 86400000,
    sportFilter: String(options.sport || "").toLowerCase(),
    providerFilter: String(options.provider || "").toLowerCase(),
    eventKeyFilter: String(options.eventKey || ""),
    limit: clampInt(options.limit, 1, 500, 200)
  };
}

function pregameClosing(startMs, nowMs, candidate) {
  if (startMs === null || nowMs < startMs || !candidate) return null;
  const ts = Number(candidate.capturedAt);
  return Number.isFinite(ts) && ts <= startMs ? candidate : null;
}

function feedStartMs(event) {
  if (!event || event.startMs === null || event.startMs === undefined || event.startMs === "") return null;
  const n = Number(event.startMs);
  return Number.isFinite(n) ? n : null;
}
function compareFeedEvents(a, b, nowMs) {
  const aStart = feedStartMs(a);
  const bStart = feedStartMs(b);
  const aGroup = aStart === null ? 2 : (aStart >= nowMs ? 0 : 1);
  const bGroup = bStart === null ? 2 : (bStart >= nowMs ? 0 : 1);
  if (aGroup !== bGroup) return aGroup - bGroup;
  if (aGroup === 0 && aStart !== bStart) return aStart - bStart;
  if (aGroup === 1 && aStart !== bStart) return bStart - aStart;
  return Number(b.capturedAt || 0) - Number(a.capturedAt || 0) ||
    `${a.provider || a.providerId || ""}|${a.eventKey || ""}`.localeCompare(`${b.provider || b.providerId || ""}|${b.eventKey || ""}`);
}
function sortAndLimit(events, limit, nowMs = Date.now()) {
  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  events.sort((a, b) => compareFeedEvents(a, b, now));
  return events.slice(0, limit);
}

function buildSharpEvent(first, last, closingCandidate, snapCount, opts) {
  if (!first || !last) return null;
  const startMs = last.startMs ?? first.startMs ?? null;
  const started = startMs !== null && opts.nowMs >= startMs;
  const closingSnap = pregameClosing(startMs, opts.nowMs, closingCandidate);
  if (opts.sportFilter && String(last.sport || "").toLowerCase() !== opts.sportFilter) return null;
  if (opts.providerFilter && String(last.provider || "").toLowerCase() !== opts.providerFilter) return null;
  if (Number(last.capturedAt) < opts.sinceMs && !(startMs !== null && startMs >= opts.sinceMs)) return null;
  const opening = lineView(first);
  const closing = closingSnap ? lineView(closingSnap) : null;
  const latest = lineView(last);
  const clv = closing ? computeClvPct(opening, closing) : null;
  const spreadMove = closing && opening.spread !== null && closing.spread !== null
    ? Number((closing.spread - opening.spread).toFixed(2)) : null;
  const totalMove = closing && opening.total !== null && closing.total !== null
    ? Number((closing.total - opening.total).toFixed(2)) : null;
  return {
    eventKey: last.eventKey,
    provider: last.provider,
    sport: last.sport,
    league: last.league,
    away: last.away,
    home: last.home,
    startMs,
    capturedAt: last.capturedAt,
    sourceQuoteAt: last.sourceQuoteAt ?? null,
    source: last.source,
    homeMl: last.homeMl ?? null,
    awayMl: last.awayMl ?? null,
    drawMl: last.drawMl ?? null,
    spread: last.spread ?? null,
    spreadOdds: last.spreadOdds ?? null,
    awaySpreadOdds: last.awaySpreadOdds ?? null,
    total: last.total ?? null,
    overOdds: last.overOdds ?? null,
    underOdds: last.underOdds ?? null,
    opening,
    closing,
    latest,
    started,
    homeClvPct: clv?.homeClvPct ?? null,
    awayClvPct: clv?.awayClvPct ?? null,
    drawClvPct: clv?.drawClvPct ?? null,
    spreadMove,
    totalMove,
    snapshots: snapCount
  };
}

function buildOddsEvent(first, last, closingCandidate, snapCount, opts) {
  if (!first || !last) return null;
  const startMs = last.startMs ?? first.startMs ?? null;
  const started = startMs !== null && opts.nowMs >= startMs;
  const closingSnap = pregameClosing(startMs, opts.nowMs, closingCandidate);
  if (opts.sportFilter && String(last.sport || "").toLowerCase() !== opts.sportFilter) return null;
  if (opts.eventKeyFilter && String(last.eventKey) !== opts.eventKeyFilter) return null;
  if (Number(last.capturedAt) < opts.sinceMs && !(startMs !== null && startMs >= opts.sinceMs)) return null;
  return {
    eventKey: last.eventKey,
    providerId: last.providerId,
    providerName: last.providerName,
    sport: last.sport,
    league: last.league,
    away: last.away,
    home: last.home,
    startMs,
    capturedAt: last.capturedAt,
    homeMl: last.homeMl ?? null,
    awayMl: last.awayMl ?? null,
    drawMl: last.drawMl ?? null,
    spread: last.spread ?? null,
    total: last.total ?? null,
    opening: lineView(first),
    closing: closingSnap ? lineView(closingSnap) : null,
    latest: lineView(last),
    started,
    snapshots: snapCount
  };
}

/** Attach stored player props to built feed events (self-hosted and Worker D1 paths). */
export function attachPropsToSharpEvents(events, propRows) {
  if (!Array.isArray(events) || !events.length || !Array.isArray(propRows) || !propRows.length) return events;
  const byEvent = new Map();
  for (const p of propRows) {
    const key = `${String(p.provider || "Pinnacle").toLowerCase()}|${String(p.eventKey)}`;
    if (!byEvent.has(key)) byEvent.set(key, []);
    const list = byEvent.get(key);
    if (list.length < 400) list.push({
      player: p.player, market: p.market, line: p.line,
      overOdds: p.overOdds, underOdds: p.underOdds, capturedAt: p.capturedAt,
      sourceQuoteAt: p.sourceQuoteAt ?? null
    });
  }
  for (const ev of events) {
    const key = `${String(ev.provider || "Pinnacle").toLowerCase()}|${String(ev.eventKey)}`;
    ev.props = byEvent.get(key) || [];
  }
  return events;
}

export function buildSharpFeed(snapshots, options = {}) {
  const opts = feedOptions(options);
  const groups = groupBy(Array.isArray(snapshots) ? snapshots : [], r => `${r.provider}|${r.eventKey}`);
  const events = [];
  for (const group of groups.values()) {
    const sorted = group.slice().sort((a, b) => Number(a.capturedAt) - Number(b.capturedAt));
    const first = sorted[0], last = sorted[sorted.length - 1];
    const startMs = last?.startMs ?? first?.startMs ?? null;
    const pre = startMs !== null ? sorted.filter(s => Number(s.capturedAt) <= startMs) : [];
    const event = buildSharpEvent(first, last, pre.length ? pre[pre.length - 1] : null, sorted.length, opts);
    if (event) events.push(event);
  }
  return sortAndLimit(events, opts.limit, opts.nowMs);
}

export function buildSharpFeedFromRows(rows, options = {}) {
  const opts = feedOptions(options);
  const groups = groupBy(Array.isArray(rows) ? rows : [], r => `${r.provider}|${r.eventKey}`);
  const events = [];
  for (const group of groups.values()) {
    const first = group.find(r => r.isFirst) || group[0];
    const last = group.find(r => r.isLast) || group[group.length - 1];
    const closingCandidate = group.find(r => r.isClose) || null;
    const snapCount = Math.max(1, ...group.map(r => Number(r.totalCount) || 1));
    const event = buildSharpEvent(first, last, closingCandidate, snapCount, opts);
    if (event) events.push(event);
  }
  return sortAndLimit(events, opts.limit, opts.nowMs);
}

export function buildOddsFeed(snapshots, options = {}) {
  const opts = feedOptions(options);
  const groups = groupBy(Array.isArray(snapshots) ? snapshots : [], r => `${r.providerId}|${r.eventKey}`);
  const events = [];
  for (const group of groups.values()) {
    const sorted = group.slice().sort((a, b) => Number(a.capturedAt) - Number(b.capturedAt));
    const first = sorted[0], last = sorted[sorted.length - 1];
    const startMs = last?.startMs ?? first?.startMs ?? null;
    const pre = startMs !== null ? sorted.filter(s => Number(s.capturedAt) <= startMs) : [];
    const event = buildOddsEvent(first, last, pre.length ? pre[pre.length - 1] : null, sorted.length, opts);
    if (event) events.push(event);
  }
  return sortAndLimit(events, opts.limit, opts.nowMs);
}

export function buildOddsFeedFromRows(rows, options = {}) {
  const opts = feedOptions(options);
  const groups = groupBy(Array.isArray(rows) ? rows : [], r => `${r.providerId}|${r.eventKey}`);
  const events = [];
  for (const group of groups.values()) {
    const first = group.find(r => r.isFirst) || group[0];
    const last = group.find(r => r.isLast) || group[group.length - 1];
    const closingCandidate = group.find(r => r.isClose) || null;
    const snapCount = Math.max(1, ...group.map(r => Number(r.totalCount) || 1));
    const event = buildOddsEvent(first, last, closingCandidate, snapCount, opts);
    if (event) events.push(event);
  }
  return sortAndLimit(events, opts.limit, opts.nowMs);
}

// The self-hosted mirror collects Pinnacle sharp snapshots only. Serve those rows in
// the odds feed shape so /v1/odds-snapshots shows Pinnacle lines instead of an
// empty ESPN table.
export function buildOddsFeedFromSharpRows(rows, options = {}) {
  const list = (Array.isArray(rows) ? rows : []).map((row) => ({
    ...row,
    providerId: String(row?.provider || "Pinnacle").toLowerCase(),
    providerName: String(row?.provider || "Pinnacle")
  }));
  const marked = list.some((row) => row.isFirst || row.isLast);
  return marked ? buildOddsFeedFromRows(list, options) : buildOddsFeed(list, options);
}
