// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/sbr-client.mjs — server-side SBR GraphQL data service
 *
 * Pulls multi-book game lines (moneyline, spread, total) and player props
 * from the public BookmakersReview / OddsTrader odds-v2 GraphQL service.
 * Results are normalized for the data pipeline, calibration records,
 * moneyline/spread display, player props, and model features.
 *
 * The browser adapter (sbr-odds.js) merges SBR rows into game.allOdds. This
 * module runs on the Render worker without CORS limits so the worker can
 * collect and store SBR data on its own schedule.
 * ═══════════════════════════════════════════════════════════════════════ */

export const SBR_DEFAULT_ENDPOINT = "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service";
export const SBR_FALLBACK_ENDPOINTS = Object.freeze([
  "https://ms.virginia.us-east-1.oddstrader.com/odds-v2/odds-v2-service"
]);
export const SBR_ALLOWED_HOST_SUFFIXES = Object.freeze([".bookmakersreview.com", ".oddstrader.com"]);
export const SBR_DEFAULT_PAIDS = Object.freeze([3, 4, 5, 8, 9, 10, 15, 16, 18, 20, 22, 28, 29, 35, 36, 38, 44, 54, 65, 82, 83, 84, 123, 130, 131]);
export const SBR_DEFAULT_BOOK_NAMES = Object.freeze({
  36: "William Hill",
  123: "BetAnything",
  130: "Bet105",
  131: "SportsBetting"
});
export const SBR_LEAGUE_DEFS = Object.freeze([
  { key: "NBA", lid: 5, spid: 5, sport: "basketball", marketIds: { moneyline: 83, spread: 401, total: 402 } },
  { key: "NFL", lid: 16, spid: 4, sport: "football", marketIds: { moneyline: 83, spread: 401, total: 402 } },
  { key: "MLB", lid: 3, spid: 3, sport: "baseball", marketIds: { moneyline: 83, spread: 401, total: 402 } },
  { key: "NHL", lid: 7, spid: 6, sport: "hockey", marketIds: { moneyline: 125, spread: 411, total: 412 } }
]);
export const SBR_DEFAULT_LEAGUES = Object.freeze(["NBA", "NFL", "MLB", "NHL"]);
// Common player-prop market type ids per SBR sport id. The catalog query returns
// hundreds of markets; these ids put the main player props first.
export const SBR_PROP_PRIORITY = Object.freeze({
  5: [586, 587, 588, 1613, 1614, 1615, 1616, 1607, 1777, 1772],
  4: [789, 843, 551, 550, 840, 1537, 1540, 1539],
  3: [758, 757, 766, 764, 1170, 1788, 760, 759],
  6: [1694, 1697, 1706, 1696, 1641, 1705, 1695, 1700]
});
const UPSTREAM_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

function toFiniteNumber(v) {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

function positiveInts(vals) {
  return (Array.isArray(vals) ? vals : []).map(Number).filter(v => Number.isInteger(v) && v > 0);
}

function intList(vals) {
  return `[${positiveInts(vals).join(", ")}]`;
}

function epochMs(raw) {
  const n = toFiniteNumber(raw);
  if (n === null || n <= 0) return null;
  return Math.trunc(n < 1e11 ? n * 1000 : n);
}

function parseQuoteMs(raw, nowMs = Date.now()) {
  const ms = epochMs(raw);
  if (ms === null) return null;
  if (ms < 946684800000 || ms > nowMs + 7 * 86400000) return null;
  return ms;
}

function allowedEndpoint(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  let url;
  try { url = new URL(value); } catch (_) { return null; }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== "443") return null;
  const host = url.hostname.toLowerCase();
  if (!SBR_ALLOWED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix))) return null;
  return url.toString();
}

function parseList(raw) {
  if (Array.isArray(raw)) return raw.map(x => String(x).trim()).filter(Boolean);
  return String(raw || "").split(",").map(x => x.trim()).filter(Boolean);
}

export function resolveSbrConfig(env = {}) {
  const endpoint = allowedEndpoint(env?.SBR_ENDPOINT) || SBR_DEFAULT_ENDPOINT;
  const fallbacks = [];
  for (const raw of parseList(env?.SBR_FALLBACKS)) {
    const url = allowedEndpoint(raw);
    if (url && url !== endpoint && !fallbacks.includes(url)) fallbacks.push(url);
  }
  if (!fallbacks.length) {
    for (const url of SBR_FALLBACK_ENDPOINTS) if (url !== endpoint) fallbacks.push(url);
  }
  const paids = positiveInts(parseList(env?.SBR_BOOK_PAIDS));
  const leagueKeys = parseList(env?.SBR_LEAGUES).map(s => s.toUpperCase());
  const leagues = (leagueKeys.length ? leagueKeys : SBR_DEFAULT_LEAGUES)
    .map(key => SBR_LEAGUE_DEFS.find(l => l.key === key))
    .filter(Boolean);
  const num = (raw, fallback, min, max) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, n));
  };
  return {
    enabled: String(env?.SBR_ENABLED ?? "1").trim().toLowerCase() !== "0",
    includeProps: String(env?.SBR_INCLUDE_PROPS ?? "1").trim().toLowerCase() !== "0",
    endpoint,
    fallbacks,
    paids: paids.length ? paids : SBR_DEFAULT_PAIDS.slice(),
    leagues: leagues.length ? leagues : SBR_LEAGUE_DEFS.slice(),
    siteId: num(env?.SBR_SITE_ID, 5, 1, 999),
    domainId: num(env?.SBR_DOMAIN_ID, 1, 1, 999),
    timeoutMs: num(env?.SBR_TIMEOUT_MS, 12000, 2000, 30000),
    lookaheadHours: num(env?.SBR_LOOKAHEAD_HOURS, 72, 1, 720),
    lookbehindHours: num(env?.SBR_LOOKBEHIND_HOURS, 6, 0, 72),
    maxEvents: num(env?.SBR_MAX_EVENTS, 80, 1, 500),
    maxPropMarketTypes: num(env?.SBR_MAX_PROP_MARKET_TYPES, 6, 0, 40),
    maxPropEvents: num(env?.SBR_MAX_PROP_EVENTS, 4, 0, 40),
    maxPropPlayersPerEvent: num(env?.SBR_MAX_PROP_PLAYERS_PER_EVENT, 10, 1, 60),
    maxRequests: num(env?.SBR_MAX_REQUESTS, 280, 10, 800),
    concurrency: num(env?.SBR_CONCURRENCY, 6, 1, 16)
  };
}

/* ── Query builders (inline literal args; gateway rejects typed variables) ── */

export function buildSportsbooksQuery(siteId = 5, domainId = 1) {
  return `query { sportsbooks(sitid: ${Math.trunc(Number(siteId))}, did: ${Math.trunc(Number(domainId))}, enabled: true) { sbid paid nam } }`;
}

export function buildMarketTypesQuery(spid, { onlyProps = true } = {}) {
  const spidArg = positiveInts(Array.isArray(spid) ? spid : [spid]);
  const args = [];
  if (spidArg.length) args.push(`spid: ${intList(spidArg)}`);
  if (onlyProps) args.push(`onlyProps: true`);
  return `query { marketTypes(${args.join(", ")}) { mtid ord spid nam des } }`;
}

export function buildEventsQuery(startMs, endMs, leagueIds, limit = 80) {
  const lids = positiveInts(leagueIds);
  const lidArg = lids.length ? `, lid: ${intList(lids)}` : "";
  return `query { events(dt: {between: [${Math.trunc(Number(startMs))}, ${Math.trunc(Number(endMs))}]}${lidArg}, limit: ${Math.trunc(Number(limit) || 80)}) { eid dt lid seid des league { nam } participants { partid ih source { ... on Team { nam abbr } ... on Player { fn lnam } } } } }`;
}

export function buildSimpleEventsQuery(startMs, endMs, leagueIds, limit = 80) {
  const lids = positiveInts(leagueIds);
  const lidArg = lids.length ? `, lid: ${intList(lids)}` : "";
  return `query { events(dt: {between: [${Math.trunc(Number(startMs))}, ${Math.trunc(Number(endMs))}]}${lidArg}, limit: ${Math.trunc(Number(limit) || 80)}) { eid dt lid seid des league { nam } } }`;
}

export function buildPlayersBySeasonQuery(search, seid) {
  const safe = String(search || "").replace(/\\/g, "\\\\").replace(/"/g, '\\"').slice(0, 80);
  return `query { getPlayersBySeason(search: "${safe}", seid: ${Math.trunc(Number(seid))}) { pid tmid player { pid fn lnam } } }`;
}

export function buildCurrentLinesByPlayerQuery({ mtids, paids, pid, lid, seid, eid }) {
  const args = [`mtid: ${intList(mtids)}`, `paid: ${intList(paids)}`, `pid: ${Math.trunc(Number(pid))}`, `lid: ${Math.trunc(Number(lid))}`, `seid: ${Math.trunc(Number(seid))}`];
  if (eid !== undefined && eid !== null) args.push(`eid: ${Math.trunc(Number(eid))}`);
  return `query { currentLinesByPlayer(${args.join(", ")}) }`;
}

export function buildBettingOptionsQuery(eid, mtid) {
  return `query { bettingOptionsByEvent(eid: ${Math.trunc(Number(eid))}, mtid: ${Math.trunc(Number(mtid))}) { boid nam partid } }`;
}

export function buildCurrentLinesQuery(eids, mtids, paids = SBR_DEFAULT_PAIDS) {
  const args = [`eid: ${intList(eids)}`];
  const m = positiveInts(mtids);
  const p = positiveInts(paids);
  if (m.length) args.push(`mtid: ${intList(m)}`);
  if (p.length) args.push(`paid: ${intList(p)}`);
  return `query { currentLines(${args.join(", ")}) }`;
}

/* ── Transport ────────────────────────────────────────────────────────── */

function upstreamHeaders(endpoint) {
  const host = new URL(endpoint).hostname.toLowerCase();
  const siteOrigin = host.endsWith(".bookmakersreview.com")
    ? "https://www.bookmakersreview.com"
    : "https://www.oddstrader.com";
  return {
    "content-type": "application/json",
    accept: "application/json, text/plain, */*",
    "accept-language": "en-US,en;q=0.9",
    origin: siteOrigin,
    referer: `${siteOrigin}/`,
    "user-agent": UPSTREAM_USER_AGENT,
    "sec-ch-ua": '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-site"
  };
}

async function postGraphQL(endpoint, query, fetchImpl, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(endpoint, {
      method: "POST",
      headers: upstreamHeaders(endpoint),
      body: JSON.stringify({ query }),
      redirect: "manual",
      signal: controller.signal
    });
    if (!res || !res.ok) return { ok: false, error: `HTTP ${res ? res.status : "?"}` };
    let json;
    try { json = await res.json(); } catch (_) { return { ok: false, error: "invalid JSON response" }; }
    if (!json || typeof json !== "object" || Array.isArray(json)) return { ok: false, error: "invalid JSON response" };
    if (Array.isArray(json.errors) && json.errors.length && (json.data === null || json.data === undefined)) {
      return { ok: false, error: `GraphQL error: ${String(json.errors[0]?.message || "unknown error")}` };
    }
    return { ok: true, data: json.data && typeof json.data === "object" ? json.data : {} };
  } catch (err) {
    const message = err && err.name === "AbortError" ? "timeout" : String(err?.message || err);
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

export async function sbrRequest(config, query, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  const state = options.state || { requests: 0, errors: [] };
  const endpoints = [config.endpoint, ...config.fallbacks];
  let lastError = "";
  for (const endpoint of endpoints) {
    if (state.requests >= config.maxRequests) {
      return { ok: false, error: "request budget exhausted", data: null, state };
    }
    state.requests += 1;
    const res = await postGraphQL(endpoint, query, fetchImpl, config.timeoutMs);
    if (res.ok) {
      if (typeof options.onEndpoint === "function") options.onEndpoint(endpoint);
      return { ok: true, data: res.data, state };
    }
    lastError = res.error || "request failed";
  }
  state.errors.push(lastError);
  return { ok: false, error: lastError, data: null, state };
}

/* ── Parsing helpers ──────────────────────────────────────────────────── */

export function normalizeName(s) {
  const raw = String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (!raw) return "";
  const aliases = { ny: ["new", "york"], la: ["los", "angeles"], nj: ["new", "jersey"] };
  const tokens = [];
  for (const tok of raw.split(" ")) {
    const prev = tokens[tokens.length - 1];
    if (tok.length === 1 && prev && prev.length === 1) tokens[tokens.length - 1] = prev + tok;
    else tokens.push(tok);
  }
  return tokens.flatMap(tok => aliases[tok] || [tok]).join(" ");
}

function nameTokens(s) {
  return normalizeName(s).split(" ").filter(t => t.length > 1 && !["the", "fc", "cf", "sc", "afc", "club"].includes(t));
}

function teamMatchScore(selection, teamName) {
  const sel = normalizeName(selection);
  const team = normalizeName(teamName);
  if (!sel || !team) return 0;
  if (sel === team) return 1;
  if (sel.includes(team) || team.includes(sel)) return 0.9;
  const st = new Set(nameTokens(selection));
  const tt = nameTokens(teamName);
  if (!st.size || !tt.length) return 0;
  return tt.filter(t => st.has(t)).length / tt.length;
}

export function classifySelection(name, homeName, awayName) {
  const raw = String(name || "").trim().replace(/\s+[+-]?\d+(?:\.\d+)?\s*$/, "").trim();
  if (!raw) return "";
  if (/^(draw|tie)$/i.test(raw) || /\bdraw\b/i.test(raw)) return "draw";
  const hs = teamMatchScore(raw, homeName);
  const as = teamMatchScore(raw, awayName);
  const best = Math.max(hs, as);
  if (best < 0.5) return "";
  return hs >= as ? "home" : "away";
}

export function classifyTotal(name) {
  const s = String(name || "").trim();
  if (/\bover\b/i.test(s)) return "over";
  if (/\bunder\b/i.test(s)) return "under";
  return "";
}

export function americanFromDecimal(dec) {
  const d = Number(dec);
  if (!Number.isFinite(d) || d <= 1.01) return null;
  return d >= 2 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1));
}

export function americanPrice(line) {
  const ap = toFiniteNumber(line && line.ap);
  if (ap !== null && ap !== 0 && Math.abs(ap) >= 100) return ap;
  const pri = toFiniteNumber(line && line.pri);
  if (pri !== null) return americanFromDecimal(pri);
  return ap !== null && ap !== 0 ? ap : null;
}

function resolveBookName(bookNames, paid) {
  const m = bookNames && typeof bookNames === "object" ? bookNames : {};
  return String(m[paid] || m[String(paid)] || SBR_DEFAULT_BOOK_NAMES[paid] || SBR_DEFAULT_BOOK_NAMES[String(paid)] || `SBR Book #${paid}`);
}

function participantName(p) {
  const src = p && typeof p === "object" ? p.source : null;
  if (src && typeof src === "object") {
    const teamName = src.nam || src.name || src.abbr;
    if (teamName) return String(teamName).trim();
    const first = src.fn || src.firstName || "";
    const last = src.lnam || src.lastName || "";
    const playerName = `${first} ${last}`.trim();
    if (playerName) return playerName;
  }
  return String(p?.nam || p?.name || "").trim();
}

export function parseEvent(ev) {
  const eid = toFiniteNumber(ev && ev.eid);
  if (eid === null) return null;
  const startMs = epochMs(ev && ev.dt);
  const lid = toFiniteNumber(ev && ev.lid);
  const league = typeof ev?.league === "string"
    ? ev.league.trim()
    : String(ev?.league?.nam || ev?.league?.name || "").trim();
  let home = "", away = "";
  const participants = Array.isArray(ev?.participants) ? ev.participants : [];
  for (const p of participants) {
    const name = participantName(p);
    if (!name) continue;
    if (p && p.ih === true) home = home || name;
    else away = away || name;
  }
  if ((!home || !away) && ev && typeof ev.des === "string") {
    const parts = ev.des.split(/\s+(?:@|vs\.?|v\.?)\s+/i).map(s => s.trim()).filter(Boolean);
    if (parts.length === 2) {
      if (!away) away = parts[0];
      if (!home) home = parts[1];
    }
  }
  return {
    eventKey: `sbr:${eid}`,
    eid,
    startMs,
    lid,
    seid: toFiniteNumber(ev && ev.seid),
    sportId: toFiniteNumber(ev && ev.spid),
    league,
    home,
    away,
    description: String(ev?.des || "").trim()
  };
}

function normalizeLinesPayload(raw) {
  let lines = raw;
  if (typeof lines === "string") {
    try { lines = JSON.parse(lines); } catch (_) { lines = []; }
  }
  return (Array.isArray(lines) ? lines : []).filter(l => l && typeof l === "object");
}

function noVigTwoWay(a, b) {
  const pa = americanToProb(a);
  const pb = americanToProb(b);
  if (pa === null || pb === null) return null;
  const sum = pa + pb;
  if (!(sum > 0)) return null;
  return { sideA: pa / sum, sideB: pb / sum };
}

function americanToProb(odds) {
  const n = Number(odds);
  if (!Number.isFinite(n) || n === 0) return null;
  if (n > 0) return 100 / (n + 100);
  return (-n) / (-n + 100);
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

function propSideFromName(name) {
  const s = String(name || "").trim();
  if (/\bover\b/i.test(s)) return "over";
  if (/\bunder\b/i.test(s)) return "under";
  return "";
}

function propPlayerFromName(name) {
  return String(name || "")
    .replace(/\(?\s*(?:over|under)\b[^)]*\)?.*$/i, "")
    .replace(/\([A-Z]{2,4}\)\s*$/i, "")
    .replace(/\s+[+-]?\d+(?:\.\d+)?\s*$/, "")
    .trim();
}

function propLineFromName(name) {
  const m = String(name || "").match(/\b(?:over|under)\s*([+-]?\d+(?:\.\d+)?)/i);
  return m ? Number(m[1]) : null;
}

/**
 * Convert raw SBR currentLines rows into normalized events, book rows, prop rows,
 * and calibration line records.
 */
export function normalizeSbrData({ events = [], lines = [], optionsByKey = {}, booksByPaid = {}, marketTypeNames = {}, propMarketTypeIds = [], nowMs = Date.now() } = {}) {
  const eventList = (Array.isArray(events) ? events : []).map(parseEvent).filter(Boolean);
  const eventByEid = new Map(eventList.map(e => [e.eid, e]));
  const rawLines = normalizeLinesPayload(lines);
  const propIds = new Set((Array.isArray(propMarketTypeIds) ? propMarketTypeIds : []).map(Number));
  const gameMarketIds = new Set([83, 125, 401, 402, 411, 412]);
  const linesByEid = new Map();
  for (const line of rawLines) {
    const eid = toFiniteNumber(line.eid);
    if (eid === null || !eventByEid.has(eid)) continue;
    if (!linesByEid.has(eid)) linesByEid.set(eid, []);
    linesByEid.get(eid).push(line);
  }

  const normalizedEvents = [];
  const lineRows = [];
  const propMap = new Map();

  for (const event of eventList) {
    const eventLines = linesByEid.get(event.eid) || [];
    if (!eventLines.length) continue;
    // When the events query omits participant names, use the moneyline option
    // names to label the two sides before classifying spread and total options.
    if (!event.home || !event.away) {
      for (const line of eventLines) {
        const mtid = toFiniteNumber(line.mtid);
        if (mtid !== 83 && mtid !== 125 && mtid !== 401 && mtid !== 411) continue;
        const optKey = `${event.eid}|${mtid}`;
        const options = optionsByKey[optKey] || optionsByKey[String(optKey)] || {};
        const names = Object.values(options).map(name => String(name || "").replace(/\s+[+-]?\d+(?:\.\d+)?\s*$/, "").trim()).filter(Boolean);
        if (names.length >= 2) {
          if (!event.home) event.home = names[0];
          if (!event.away) event.away = names[1];
          break;
        }
      }
    }
    const books = new Map();
    let latestQuote = null;
    for (const line of eventLines) {
      const mtid = toFiniteNumber(line.mtid);
      const paid = toFiniteNumber(line.paid);
      const boid = toFiniteNumber(line.boid);
      if (mtid === null || paid === null) continue;
      const optKey = `${event.eid}|${mtid}`;
      const options = optionsByKey[optKey] || optionsByKey[String(optKey)] || {};
      const optionName = boid !== null ? (options[boid] ?? options[String(boid)] ?? "") : "";
      const price = americanPrice(line);
      const lineValue = toFiniteNumber(line.adj !== undefined ? line.adj : (line.line !== undefined ? line.line : line.handicap));
      const quoteMs = parseQuoteMs(line.tim, nowMs);
      if (quoteMs !== null && (latestQuote === null || quoteMs > latestQuote)) latestQuote = quoteMs;

      const isGameMarket = gameMarketIds.has(mtid) && !propIds.has(mtid);
      if (isGameMarket) {
        const book = books.get(paid) || {
          providerId: `sbr:${paid}`,
          provider: "SBR",
          providerName: resolveBookName(booksByPaid, paid),
          sbrPaid: paid,
          homeMl: null,
          awayMl: null,
          drawMl: null,
          spread: null,
          homeSpreadOdds: null,
          awaySpreadOdds: null,
          overUnder: null,
          overOdds: null,
          underOdds: null,
          sourceQuoteAt: null
        };
        let side = "";
        if (mtid === 83 || mtid === 125) side = classifySelection(optionName, event.home, event.away);
        else if (mtid === 401 || mtid === 411) side = classifySelection(optionName, event.home, event.away);
        else if (mtid === 402 || mtid === 412) side = classifyTotal(optionName);
        if (side === "home" || side === "away" || side === "draw" || side === "over" || side === "under") {
          if (mtid === 83 || mtid === 125) {
            if (side === "home") book.homeMl = price;
            else if (side === "away") book.awayMl = price;
            else book.drawMl = price;
          } else if (mtid === 401 || mtid === 411) {
            if (side === "home") { book.spread = lineValue; book.homeSpreadOdds = price; }
            else { book.spread = book.spread ?? (lineValue !== null ? -lineValue : null); book.awaySpreadOdds = price; }
          } else {
            if (side === "over") { book.overUnder = lineValue; book.overOdds = price; }
            else { book.overUnder = book.overUnder ?? lineValue; book.underOdds = price; }
          }
        } else if (mtid === 402 || mtid === 412) {
          // Some feeds tag total lines without an Over/Under option name. Keep the line.
          book.overUnder = book.overUnder ?? lineValue;
        } else if (mtid === 401 || mtid === 411) {
          book.spread = book.spread ?? lineValue;
        }
        if (quoteMs !== null && (book.sourceQuoteAt === null || quoteMs > book.sourceQuoteAt)) book.sourceQuoteAt = quoteMs;
        books.set(paid, book);
        if (side) {
          const market = (mtid === 83 || mtid === 125) ? "moneyline" : ((mtid === 401 || mtid === 411) ? "spread" : "total");
          lineRows.push({
            eventKey: event.eventKey, eid: event.eid, sport: event.sport || "", league: event.league || event.leagueName || "",
            away: event.away, home: event.home, startMs: event.startMs,
            provider: `sbr:${paid}`, paid, market, side, line: lineValue, price,
            sourceQuoteAt: quoteMs, capturedAt: nowMs
          });
        }
      } else if (propIds.has(mtid)) {
        // Player prop rows. Options carry player + side when the feed provides them.
        const side = propSideFromName(optionName);
        const player = propPlayerFromName(optionName) || `Player ${boid ?? "?"}`;
        const marketName = String(marketTypeNames[mtid] || marketTypeNames[String(mtid)] || `Prop ${mtid}`);
        const key = `${event.eid}|${paid}|${mtid}|${player}|${lineValue}`;
        const row = propMap.get(key) || {
          eventKey: event.eventKey, eid: event.eid, sport: event.sport || "", league: event.league || event.leagueName || "",
          away: event.away, home: event.home, startMs: event.startMs,
          provider: `sbr:${paid}`, paid, sportsbook: resolveBookName(booksByPaid, paid),
          player, market: marketName, mtid, line: lineValue, overOdds: null, underOdds: null,
          sourceQuoteAt: null, capturedAt: nowMs
        };
        if (side === "over" && price !== null) row.overOdds = price;
        else if (side === "under" && price !== null) row.underOdds = price;
        else if (price !== null) {
          // Unknown side: fill the empty side so both prices are kept when possible.
          if (row.overOdds === null) row.overOdds = price;
          else if (row.underOdds === null) row.underOdds = price;
        }
        if (quoteMs !== null && (row.sourceQuoteAt === null || quoteMs > row.sourceQuoteAt)) row.sourceQuoteAt = quoteMs;
        propMap.set(key, row);
      }
    }

    const bookRows = Array.from(books.values()).filter(b =>
      b.homeMl !== null || b.awayMl !== null || b.drawMl !== null ||
      b.spread !== null || b.total !== null || b.overUnder !== null || b.overOdds !== null || b.underOdds !== null
    );
    if (!bookRows.length) continue;

    const homeMl = median(bookRows.map(b => b.homeMl));
    const awayMl = median(bookRows.map(b => b.awayMl));
    const spread = median(bookRows.map(b => b.spread));
    const total = median(bookRows.map(b => b.overUnder));
    const homeSpreadOdds = median(bookRows.map(b => b.homeSpreadOdds));
    const awaySpreadOdds = median(bookRows.map(b => b.awaySpreadOdds));
    const overOdds = median(bookRows.map(b => b.overOdds));
    const underOdds = median(bookRows.map(b => b.underOdds));
    const mlProbs = noVigTwoWay(median(bookRows.map(b => b.homeMl)), median(bookRows.map(b => b.awayMl)));
    const spreadProbs = noVigTwoWay(homeSpreadOdds, awaySpreadOdds);
    const totalProbs = noVigTwoWay(overOdds, underOdds);
    const consensus = {
      moneyline: mlProbs ? { homeProb: mlProbs.sideA, awayProb: mlProbs.sideB, homeMl: homeMl, awayMl: awayMl } : null,
      spread: spread !== null ? { line: spread, homeSpreadOdds, awaySpreadOdds, homeProb: spreadProbs ? spreadProbs.sideA : null, awayProb: spreadProbs ? spreadProbs.sideB : null } : null,
      total: total !== null ? { line: total, overOdds, underOdds, overProb: totalProbs ? totalProbs.sideA : null, underProb: totalProbs ? totalProbs.sideB : null } : null
    };
    normalizedEvents.push({
      eventKey: event.eventKey,
      eid: event.eid,
      sport: event.sport || "",
      league: event.league || event.leagueName || "",
      away: event.away,
      home: event.home,
      startMs: event.startMs,
      sourceQuoteAt: latestQuote,
      bookCount: bookRows.length,
      books: bookRows,
      consensus
    });
  }

  return {
    events: normalizedEvents,
    lines: lineRows,
    props: Array.from(propMap.values())
  };
}

/* ── Collection ───────────────────────────────────────────────────────── */

async function mapLimit(items, limit, fn) {
  const list = Array.isArray(items) ? items : [];
  const out = new Array(list.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(list.length || 1, limit || 1)) }, async () => {
    while (next < list.length) {
      const i = next++;
      out[i] = await fn(list[i], i);
    }
  });
  await Promise.all(workers);
  return out;
}

function chunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function fetchEvents(config, fetchImpl, startMs, endMs, leagueIds, limit, state) {
  const rich = await sbrRequest(config, buildEventsQuery(startMs, endMs, leagueIds, limit), { fetchImpl, state });
  if (rich.ok) {
    const list = Array.isArray(rich.data.events) ? rich.data.events : [];
    const cal = Array.isArray(rich.data.calendarEventsByEventGroup) ? rich.data.calendarEventsByEventGroup : [];
    return [...list, ...cal];
  }
  const simple = await sbrRequest(config, buildSimpleEventsQuery(startMs, endMs, leagueIds, limit), { fetchImpl, state });
  if (!simple.ok) return [];
  const list = Array.isArray(simple.data.events) ? simple.data.events : [];
  const cal = Array.isArray(simple.data.calendarEventsByEventGroup) ? simple.data.calendarEventsByEventGroup : [];
  return [...list, ...cal];
}

export async function collectSbrData({ env = {}, fetchImpl = fetch, nowMs = Date.now() } = {}) {
  const config = resolveSbrConfig(env);
  const state = { requests: 0, errors: [] };
  const warnings = [];
  if (!config.enabled) {
    return { ok: false, skipped: "disabled", events: [], lines: [], props: [], stats: { events: 0, lines: 0, props: 0, requests: 0, errors: [] } };
  }
  if (typeof fetchImpl !== "function") {
    return { ok: false, error: "fetch is unavailable", events: [], lines: [], props: [], stats: { events: 0, lines: 0, props: 0, requests: 0, errors: ["fetch is unavailable"] } };
  }

  // Sportsbook catalog (display names).
  const booksByPaid = {};
  const booksRes = await sbrRequest(config, buildSportsbooksQuery(config.siteId, config.domainId), { fetchImpl, state });
  if (booksRes.ok) {
    for (const b of Array.isArray(booksRes.data.sportsbooks) ? booksRes.data.sportsbooks : []) {
      const paid = toFiniteNumber(b && b.paid);
      const name = String(b?.nam || b?.name || "").trim();
      if (paid !== null && name) booksByPaid[paid] = name;
    }
  } else if (booksRes.error) {
    warnings.push(`sportsbooks: ${booksRes.error}`);
  }

  const startMs = nowMs - config.lookbehindHours * 3600 * 1000;
  const endMs = nowMs + config.lookaheadHours * 3600 * 1000;
  const perLeagueLimit = Math.max(10, Math.ceil(config.maxEvents / Math.max(1, config.leagues.length)) + 20);

  // Events per league (so one busy league does not crowd out another).
  const eventGroups = await mapLimit(config.leagues, Math.min(4, config.concurrency), async (league) => {
    const raw = await fetchEvents(config, fetchImpl, startMs, endMs, [league.lid], perLeagueLimit, state);
    return raw;
  });
  const seenEids = new Set();
  const events = [];
  const leagueByLid = new Map(config.leagues.map(l => [l.lid, l]));
  for (const raw of eventGroups.flat()) {
    const eid = toFiniteNumber(raw && raw.eid);
    if (eid === null || seenEids.has(eid)) continue;
    seenEids.add(eid);
    const parsed = parseEvent(raw);
    if (!parsed) continue;
    const league = leagueByLid.get(parsed.lid) || leagueByLid.get(toFiniteNumber(raw.lid));
    if (league) {
      parsed.sport = league.sport;
      parsed.leagueName = parsed.league || league.name || league.key;
      parsed.league = league.key;
      parsed.marketIds = league.marketIds;
      parsed.spid = league.spid;
    }
    events.push({ ...raw, ...parsed });
  }
  events.sort((a, b) => (a.startMs || Number.MAX_VALUE) - (b.startMs || Number.MAX_VALUE));
  const selectedEvents = events.slice(0, config.maxEvents);

  // Prop market types per sport id.
  const propMarketTypeIdsBySpid = new Map();
  const marketTypeNames = {};
  if (config.includeProps && config.maxPropMarketTypes > 0) {
    const spids = Array.from(new Set(config.leagues.map(l => l.spid)));
    await mapLimit(spids, Math.min(4, config.concurrency), async (spid) => {
      const res = await sbrRequest(config, buildMarketTypesQuery(spid, { onlyProps: true }), { fetchImpl, state });
      if (!res.ok) {
        warnings.push(`marketTypes spid ${spid}: ${res.error}`);
        return;
      }
      const list = Array.isArray(res.data.marketTypes) ? res.data.marketTypes : [];
      const listedIds = new Set();
      for (const m of list) {
        const mtid = toFiniteNumber(m && m.mtid);
        if (mtid === null) continue;
        marketTypeNames[mtid] = String(m.nam || m.des || `Prop ${mtid}`);
        listedIds.add(mtid);
      }
      // Prefer well-known player-prop ids for the sport; fall back to a name filter.
      let ids = [];
      for (const id of SBR_PROP_PRIORITY[Number(spid)] || []) {
        if (listedIds.has(id)) ids.push(id);
      }
      if (!ids.length) {
        ids = list
          .filter(m => /player|record|touchdown|home run|strikeout|goal|save|shot|rebound|assist|point/i.test(String(m?.nam || m?.des || "")))
          .map(m => toFiniteNumber(m.mtid))
          .filter(v => v !== null);
      }
      propMarketTypeIdsBySpid.set(Number(spid), Array.from(new Set(ids)).slice(0, config.maxPropMarketTypes));
    });
  }

  // Decide which market types to request per event.
  const allPropIds = Array.from(new Set(Array.from(propMarketTypeIdsBySpid.values()).flat()));
  const globalGameIds = [83, 401, 402, 125, 411, 412];
  const linesBatches = chunk(selectedEvents, 20);
  const rawLines = [];
  for (const batch of linesBatches) {
    if (state.requests >= config.maxRequests) break;
    const eids = batch.map(e => e.eid);
    const mtids = new Set(globalGameIds);
    for (const ev of batch) {
      const league = config.leagues.find(l => l.lid === toFiniteNumber(ev.lid) || l.spid === toFiniteNumber(ev.spid));
      if (league) Object.values(league.marketIds).forEach(id => mtids.add(id));
      const spid = league ? league.spid : toFiniteNumber(ev.spid);
      for (const id of propMarketTypeIdsBySpid.get(Number(spid)) || []) mtids.add(id);
    }
    const res = await sbrRequest(config, buildCurrentLinesQuery(eids, Array.from(mtids), config.paids), { fetchImpl, state });
    if (res.ok) rawLines.push(...normalizeLinesPayload(res.data.currentLines));
    else if (res.error) warnings.push(`currentLines: ${res.error}`);
  }

  // Only request option names for markets that actually returned lines.
  const neededOptions = new Set();
  for (const line of rawLines) {
    const eid = toFiniteNumber(line.eid);
    const mtid = toFiniteNumber(line.mtid);
    if (eid === null || mtid === null) continue;
    neededOptions.add(`${eid}|${mtid}`);
  }
  const optionsByKey = {};
  const normalizedPropsByKey = new Map();
  await mapLimit(Array.from(neededOptions), config.concurrency, async (key) => {
    const [eid, mtid] = key.split("|").map(Number);
    if (state.requests >= config.maxRequests) return;
    const res = await sbrRequest(config, buildBettingOptionsQuery(eid, mtid), { fetchImpl, state });
    if (!res.ok) return;
    const names = {};
    for (const o of Array.isArray(res.data.bettingOptionsByEvent) ? res.data.bettingOptionsByEvent : []) {
      const boid = toFiniteNumber(o && o.boid);
      const nam = String(o?.nam || o?.name || "").trim();
      if (boid !== null && nam) names[boid] = nam;
    }
    optionsByKey[key] = names;
  });

  // Player prop prices. SBR maps prop lines to player ids, so resolve ids from
  // the option names, then fetch currentLinesByPlayer for the busiest events.
  if (config.includeProps && allPropIds.length > 0) {
    const propEvents = selectedEvents.filter(ev => {
      const league = config.leagues.find(l => l.lid === toFiniteNumber(ev.lid) || l.spid === toFiniteNumber(ev.spid));
      const spid = league ? league.spid : toFiniteNumber(ev.spid);
      return Boolean(ev.seid && ev.lid && (propMarketTypeIdsBySpid.get(Number(spid)) || []).length);
    }).slice(0, config.maxPropEvents);
    const playerCache = new Map();
    const playerKey = s => normalizeName(s);
    for (const ev of propEvents) {
      if (state.requests >= config.maxRequests) break;
      const league = config.leagues.find(l => l.lid === toFiniteNumber(ev.lid) || l.spid === toFiniteNumber(ev.spid));
      const spid = league ? league.spid : toFiniteNumber(ev.spid);
      const propIds = propMarketTypeIdsBySpid.get(Number(spid)) || [];
      if (!propIds.length || !ev.seid) continue;

      // Option names give player name, side, and line for each boid.
      const optionsForEvent = {};
      for (const mtid of propIds) {
        if (state.requests >= config.maxRequests) break;
        const key = `${ev.eid}|${mtid}`;
        if (!optionsByKey[key]) {
          const res = await sbrRequest(config, buildBettingOptionsQuery(ev.eid, mtid), { fetchImpl, state });
          if (res.ok) {
            const names = {};
            for (const o of Array.isArray(res.data.bettingOptionsByEvent) ? res.data.bettingOptionsByEvent : []) {
              const boid = toFiniteNumber(o && o.boid);
              const nam = String(o?.nam || o?.name || "").trim();
              if (boid !== null && nam) names[boid] = nam;
            }
            optionsByKey[key] = names;
          }
        }
        optionsForEvent[mtid] = optionsByKey[key] || {};
      }

      const namesByKey = new Map();
      for (const mtid of propIds) {
        for (const nam of Object.values(optionsForEvent[mtid] || {})) {
          const playerName = propPlayerFromName(nam);
          const k = playerKey(playerName);
          if (k && !namesByKey.has(k)) namesByKey.set(k, playerName);
        }
      }
      const playerNames = Array.from(namesByKey.values()).slice(0, config.maxPropPlayersPerEvent);
      const resolved = [];
      for (const playerName of playerNames) {
        if (state.requests >= config.maxRequests) break;
        const cacheKey = `${ev.seid}|${playerKey(playerName)}`;
        let pid = playerCache.get(cacheKey);
        if (pid === undefined) {
          const res = await sbrRequest(config, buildPlayersBySeasonQuery(playerName, ev.seid), { fetchImpl, state });
          let found = null;
          if (res.ok) {
            const list = Array.isArray(res.data.getPlayersBySeason) ? res.data.getPlayersBySeason : [];
            const hit = list.find(r => playerKey(`${r?.player?.fn || ""} ${r?.player?.lnam || ""}`) === playerKey(playerName)) || list[0];
            found = hit ? toFiniteNumber(hit.pid) : null;
          }
          pid = found;
          playerCache.set(cacheKey, pid);
        }
        if (pid !== null && pid !== undefined) resolved.push({ pid, name: playerName });
      }

      for (const { pid, name: fallbackName } of resolved) {
        if (state.requests >= config.maxRequests) break;
        const res = await sbrRequest(config, buildCurrentLinesByPlayerQuery({
          mtids: propIds, paids: config.paids, pid, lid: ev.lid, seid: ev.seid, eid: ev.eid
        }), { fetchImpl, state });
        if (!res.ok) continue;
        const entries = Array.isArray(res.data.currentLinesByPlayer) ? res.data.currentLinesByPlayer : [];
        for (const entry of entries) {
          const entryName = `${entry?.fn || ""} ${entry?.lnam || ""}`.trim() || fallbackName;
          for (const ln of Array.isArray(entry?.lines) ? entry.lines : []) {
            const mtid = toFiniteNumber(ln.mtid);
            const boid = toFiniteNumber(ln.boid);
            const paid = toFiniteNumber(ln.paid);
            if (mtid === null || paid === null) continue;
            const optName = String((optionsForEvent[mtid] || {})[boid] || "");
            const playerName = propPlayerFromName(optName) || entryName;
            const lineValue = toFiniteNumber(ln.adj) ?? propLineFromName(optName);
            const price = americanPrice(ln);
            const quoteMs = epochMs(ln.tim);
            const side = propSideFromName(optName);
            const marketName = String(marketTypeNames[mtid] || marketTypeNames[String(mtid)] || `Prop ${mtid}`);
            const key = `${ev.eid}|${paid}|${mtid}|${playerName}|${lineValue}`;
            const row = normalizedPropsByKey.get(key) || {
              eventKey: ev.eventKey, eid: ev.eid, sport: String(ev.sport || ""), league: String(ev.league || ev.leagueName || ""),
              away: ev.away, home: ev.home, startMs: ev.startMs,
              provider: `sbr:${paid}`, paid, sportsbook: resolveBookName(booksByPaid, paid),
              player: playerName, market: marketName, mtid, line: lineValue, overOdds: null, underOdds: null,
              sourceQuoteAt: null, capturedAt: nowMs
            };
            if (side === "over" && price !== null) row.overOdds = price;
            else if (side === "under" && price !== null) row.underOdds = price;
            else if (price !== null) {
              if (row.overOdds === null) row.overOdds = price;
              else if (row.underOdds === null) row.underOdds = price;
            }
            if (quoteMs !== null && (row.sourceQuoteAt === null || quoteMs > row.sourceQuoteAt)) row.sourceQuoteAt = quoteMs;
            normalizedPropsByKey.set(key, row);
          }
        }
      }
    }
  }

  // Attach league/sport metadata to normalized events.
  const normalized = normalizeSbrData({
    events: selectedEvents,
    lines: rawLines,
    optionsByKey,
    booksByPaid,
    marketTypeNames,
    propMarketTypeIds: allPropIds,
    nowMs
  });
  if (normalizedPropsByKey.size) normalized.props.push(...normalizedPropsByKey.values());
  const metaByEid = new Map(selectedEvents.map(ev => [Number(ev.eid), ev]));
  for (const ev of normalized.events) {
    const src = metaByEid.get(Number(ev.eid));
    if (src) {
      ev.sport = String(src.sport || ev.sport || "");
      ev.league = String(src.league || ev.league || "");
      ev.startMs = src.startMs ?? ev.startMs;
      ev.away = src.away || ev.away;
      ev.home = src.home || ev.home;
    }
  }
  for (const row of normalized.lines) {
    const src = metaByEid.get(Number(row.eid));
    if (src) {
      row.sport = String(src.sport || row.sport || "");
      row.league = String(src.league || row.league || "");
      row.startMs = src.startMs ?? row.startMs;
      row.away = src.away || row.away;
      row.home = src.home || row.home;
    }
  }
  for (const row of normalized.props) {
    const src = metaByEid.get(Number(row.eid));
    if (src) {
      row.sport = String(src.sport || row.sport || "");
      row.league = String(src.league || row.league || "");
      row.startMs = src.startMs ?? row.startMs;
      row.away = src.away || row.away;
      row.home = src.home || row.home;
    }
  }

  return {
    ok: state.errors.length === 0 || normalized.events.length > 0 || normalized.props.length > 0,
    events: normalized.events,
    lines: normalized.lines,
    props: normalized.props,
    stats: {
      events: normalized.events.length,
      lines: normalized.lines.length,
      props: normalized.props.length,
      requests: state.requests,
      errors: state.errors.slice(0, 12),
      warnings: warnings.slice(0, 12),
      leagueIds: config.leagues.map(l => l.lid),
      propMarketTypes: allPropIds.length
    }
  };
}

export default {
  resolveSbrConfig,
  collectSbrData,
  normalizeSbrData,
  buildSportsbooksQuery,
  buildMarketTypesQuery,
  buildEventsQuery,
  buildSimpleEventsQuery,
  buildBettingOptionsQuery,
  buildCurrentLinesQuery
};
