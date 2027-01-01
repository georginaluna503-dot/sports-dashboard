// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sbr-odds.js — Optional Sportsbook Review (BookmakersReview / OddsTrader)
 * multi-book GraphQL odds adapter (UMD)
 *
 * Developer Notes:
 * - Talks to the undocumented odds-v2-service GraphQL endpoint (no API key).
 * - Disabled by default via dataSettings.enableSbr. When enabled, SBR rows
 *   are merged into game.allOdds next to ESPN rows and oddsConsensus is
 *   recomputed through the existing multi-book aggregator.
 * - Direct browser POSTs need CORS on the upstream. Set sbrProxyUrl to a
 *   Cloudflare Worker (or CORS proxy) that accepts a JSON POST
 *   { query, endpoint, fallbacks }, forwards it to the GraphQL service and
 *   returns the JSON response with CORS headers. When the proxy uses the
 *   hardened Worker, also set sbrProxyToken; it is sent as x-proxy-token
 *   only on requests to the proxy URL and never to the upstream hosts.
 * - Every failure is non-fatal: ESPN odds are left untouched.
 * ═══════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SbrOdds = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  // Reference: https://jimtje.github.io/sportsbookreview-gql/
  // The documented production host does not resolve; the live us-east-1 host below
  // works through the Render worker and is the default.
  const DEFAULT_ENDPOINT = "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service";
  const WORKER_DEFAULT_URL = "https://sportsdata-render-worker.onrender.com";
  const DOCS_URL = "https://jimtje.github.io/sportsbookreview-gql/";
  const FALLBACK_ENDPOINTS = Object.freeze([
    "https://ms.virginia.us-east-1.oddstrader.com/odds-v2/odds-v2-service"
  ]);
  // Provider account ids from BookmakersReview's catalog plus live board books.
  const DEFAULT_PAIDS = Object.freeze([3, 4, 5, 8, 9, 10, 15, 16, 18, 20, 22, 28, 29, 35, 36, 38, 44, 54, 65, 82, 83, 84, 123, 130, 131]);
  // Display names for live board book ids that the public catalog can omit.
  const DEFAULT_BOOK_NAMES = Object.freeze({ 36: "William Hill", 123: "BetAnything", 130: "Bet105", 131: "SportsBetting" });
  const EVENT_MATCH_WINDOW_MS = 12 * 3600 * 1000;
  const EVENT_QUERY_WINDOW_MS = 7 * 24 * 3600 * 1000;
  const MARKET_IDS = Object.freeze({ moneyline: 83, spread: 401, total: 402 });
  const LEAGUE_MARKET_IDS = Object.freeze({
    NBA: MARKET_IDS,
    NFL: MARKET_IDS,
    MLB: MARKET_IDS,
    NHL: Object.freeze({ moneyline: 125, spread: 411, total: 412 })
  });
  // League ids documented for the odds-v2 events query; extend with helpers.leagueIdMap.
  const SPORT_LEAGUE_IDS = Object.freeze({ NBA: 5, NFL: 16, MLB: 3, NHL: 7 });
  const OPTIONS_TTL_MS = 15 * 60 * 1000;
  const CATALOG_TTL_MS = 60 * 60 * 1000;
  const WORKER_DAILY_LIMIT = 100000;
  const WORKER_USAGE_KEY = "apexquant_sbr_worker_usage_v1";
  const catalogCache = new Map();
  const optionsCache = new Map();

  function resetSbrCaches() {
    catalogCache.clear();
    optionsCache.clear();
  }

  function utcDayKey(nowMs = Date.now()) {
    const n = Number(nowMs);
    const d = new Date(Number.isFinite(n) ? n : Date.now());
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }

  function getWorkerUsage(nowMs = Date.now(), limit = WORKER_DAILY_LIMIT) {
    const day = utcDayKey(nowMs);
    const reqLimit = Number(limit);
    const dailyLimit = Number.isFinite(reqLimit) && reqLimit > 0 ? Math.floor(reqLimit) : WORKER_DAILY_LIMIT;
    let stored = null;
    try {
      const raw = typeof localStorage !== "undefined" ? localStorage.getItem(WORKER_USAGE_KEY) : null;
      stored = raw ? JSON.parse(raw) : null;
    } catch (_) { stored = null; }
    const sameDay = Boolean(stored && stored.day === day);
    const rawUsed = sameDay ? Number(stored.used) : 0;
    const used = Number.isFinite(rawUsed) ? Math.max(0, Math.floor(rawUsed)) : 0;
    return { day, used, limit: dailyLimit, remaining: Math.max(0, dailyLimit - used), updatedAt: sameDay ? Number(stored.updatedAt) || 0 : 0 };
  }

  function recordWorkerUsage(count = 1, nowMs = Date.now()) {
    const cur = getWorkerUsage(nowMs);
    const inc = Math.max(0, Math.floor(Number(count) || 0));
    const next = { day: cur.day, used: cur.used + inc, updatedAt: nowMs };
    try {
      if (typeof localStorage !== "undefined") localStorage.setItem(WORKER_USAGE_KEY, JSON.stringify(next));
    } catch (_) {}
    return { ...next, limit: cur.limit, remaining: Math.max(0, cur.limit - next.used) };
  }

  function resetWorkerUsage() {
    try {
      if (typeof localStorage !== "undefined") localStorage.removeItem(WORKER_USAGE_KEY);
    } catch (_) {}
  }

  async function runBounded(items, limit, worker) {
    const list = Array.isArray(items) ? items : [];
    if (!list.length) return [];
    const out = new Array(list.length);
    let next = 0;
    const size = Math.max(1, Math.min(list.length, Math.floor(Number(limit) || 1)));
    const runners = Array.from({ length: size }, async () => {
      while (next < list.length) {
        const i = next++;
        out[i] = await worker(list[i], i);
      }
    });
    await Promise.all(runners);
    return out;
  }

  function isHttpUrl(raw) {
    try {
      const u = new URL(String(raw || "").trim());
      return u.protocol === "http:" || u.protocol === "https:";
    } catch (_) { return false; }
  }

  function toFiniteNumber(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(String(v).trim());
    return Number.isFinite(n) ? n : null;
  }

  function positiveIntList(vals) {
    return (Array.isArray(vals) ? vals : []).map(Number).filter(v => Number.isInteger(v) && v > 0);
  }

  function intList(vals) {
    return `[${positiveIntList(vals).join(", ")}]`;
  }

  function workerBaseFromProxy(raw) {
    const text = String(raw || "").trim().replace(/\/+$/, "");
    if (!text) return "";
    return text.replace(/\/(sbr|sbr-proxy|sbr-proxy-worker)$/i, "").replace(/\/v1\/(?:sbr(?:\/[a-z]+)?|health)$/i, "");
  }

  function isAllowedHttpUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) return false;
    try {
      const u = new URL(text);
      if (u.protocol === "https:") return true;
      if (u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1")) return true;
      return false;
    } catch (_) { return false; }
  }
  function migrateSbrProxyUrl(raw) {
    const text = String(raw || "").trim().replace(/\/+$/, "");
    if (!text) return "https://sportsdata-render-worker.onrender.com/sbr";
    if (/sportsdata-sharp-feed\.georginaluna503\.workers\.dev/i.test(text)) return "https://sportsdata-render-worker.onrender.com/sbr";
    return text;
  }
  function normalizeConfig(settings) {
    const s = settings && typeof settings === "object" ? settings : {};
    const paids = positiveIntList(s.sbrBookPaids);
    const timeout = Number(s.requestTimeoutMs);
    const egid = Number(s.sbrEventGroupId);
    const rawProxy = String(s.sbrProxyUrl || "").trim();
    let proxyUrl = "";
    if (!rawProxy) proxyUrl = "";
    else if (/sportsdata-sharp-feed\.georginaluna503\.workers\.dev/i.test(rawProxy)) proxyUrl = migrateSbrProxyUrl(rawProxy);
    else if (isAllowedHttpUrl(rawProxy)) proxyUrl = rawProxy.replace(/\/+$/, "");
    const explicitWorker = isAllowedHttpUrl(s.sbrWorkerUrl) ? workerBaseFromProxy(s.sbrWorkerUrl) : "";
    const proxyWorker = (/\/(sbr|sbr-proxy)$/i.test(String(proxyUrl || "").trim())) ? workerBaseFromProxy(proxyUrl) : "";
    const workerUrl = isAllowedHttpUrl(explicitWorker) ? explicitWorker : (isAllowedHttpUrl(proxyWorker) ? proxyWorker : "");
    return {
      enabled: (s.enableSbr === undefined ? true : Boolean(s.enableSbr)),
      endpoint: isAllowedHttpUrl(s.sbrEndpoint) ? String(s.sbrEndpoint).trim().replace(/\/+$/, "") : DEFAULT_ENDPOINT,
      proxyUrl,
      proxyToken: typeof s.sbrProxyToken === "string" ? s.sbrProxyToken.trim() : "",
      workerUrl,
      timeoutMs: Number.isFinite(timeout) && timeout > 0 ? Math.max(1500, Math.min(20000, timeout)) : 6500,
      paids: paids.length ? paids : DEFAULT_PAIDS.slice(),
      eventGroupId: Number.isInteger(egid) && egid > 0 ? egid : null
    };
  }

  /* ── GraphQL query builders (literal args; the gateway rejects typed variables) ── */

  function buildCurrentLinesQuery(eids, mtids = [MARKET_IDS.moneyline, MARKET_IDS.spread, MARKET_IDS.total], paids = DEFAULT_PAIDS) {
    const args = [`eid: ${intList(eids)}`];
    const m = positiveIntList(mtids);
    const p = positiveIntList(paids);
    if (m.length) args.push(`mtid: ${intList(m)}`);
    if (p.length) args.push(`paid: ${intList(p)}`);
    return `query { currentLines(${args.join(", ")}) }`;
  }

  function buildBettingOptionsQuery(eid, mtid) {
    return `query { bettingOptionsByEvent(eid: ${Math.trunc(Number(eid))}, mtid: ${Math.trunc(Number(mtid))}) { boid nam partid } }`;
  }

  function buildSportsbooksQuery(siteId = 5, domainId = 1) {
    return `query { sportsbooks(sitid: ${Math.trunc(Number(siteId))}, did: ${Math.trunc(Number(domainId))}, enabled: true) { sbid paid nam } }`;
  }

  function buildEventsQuery(startMs, endMs, leagueIds, limit = 300) {
    const lids = positiveIntList(leagueIds);
    const lidArg = lids.length ? `, lid: ${intList(lids)}` : "";
    return `query { events(dt: {between: [${Math.trunc(Number(startMs))}, ${Math.trunc(Number(endMs))}]}${lidArg}, limit: ${Math.trunc(Number(limit) || 300)}) { eid dt lid league { nam } } }`;
  }

  function buildCalendarEventsQuery(egid, startMs, endMs, limit = 300) {
    return `query { calendarEventsByEventGroup(egid: ${Math.trunc(Number(egid))}, dt: {between: [${Math.trunc(Number(startMs))}, ${Math.trunc(Number(endMs))}]}, limit: ${Math.trunc(Number(limit) || 300)}) { eid dt lid league { nam } } }`;
  }

  /* ── HTTP transport ────────────────────────────────────────────────── */

  async function requestGraphQL(config, query, options = {}) {
    const fetchImpl = options.fetch || (typeof fetch === "function" ? fetch : null);
    if (typeof fetchImpl !== "function") throw new Error("fetch is unavailable");
    const timeoutMs = Number(config.timeoutMs) || 6500;
    const post = async (url, body) => {
      const send = async () => {
        if (config.proxyUrl && url === config.proxyUrl) recordWorkerUsage(1);
        if (typeof options.onRequest === "function") options.onRequest(url);
        const ctrl = typeof AbortController === "function" ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => ctrl.abort("timeout"), timeoutMs) : null;
        try {
          const headers = { "content-type": "application/json" };
          if (config.proxyUrl && url === config.proxyUrl && config.proxyToken) {
            headers["x-proxy-token"] = config.proxyToken;
            headers["X-SBR-Token"] = config.proxyToken;
            headers["Authorization"] = `Bearer ${config.proxyToken}`;
          }
          const res = await fetchImpl(url, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: ctrl ? ctrl.signal : undefined
          });
          if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : "?"}`);
          const json = await res.json();
          if (!json || typeof json !== "object") throw new Error("invalid JSON response");
          if (Array.isArray(json.errors) && json.errors.length && (json.data === null || json.data === undefined)) {
            throw new Error(String(json.errors[0]?.message || "GraphQL error"));
          }
          return json;
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      if (typeof options.runWithRequestSlot === "function") return options.runWithRequestSlot(send);
      return send();
    };
    if (config.proxyUrl) {
      const body = { query, endpoint: config.endpoint, fallbacks: FALLBACK_ENDPOINTS, timeoutMs };
      let json;
      try {
        json = await post(config.proxyUrl, body);
      } catch (err) {
        // A sleeping free host can wake after the first timeout. Retry once on timeout.
        const isTimeout = err && (err.name === "AbortError" || /timeout|aborted/i.test(String(err.message || err)));
        if (!isTimeout) throw err;
        json = await post(config.proxyUrl, body);
      }
      return json.data && typeof json.data === "object" ? json.data : {};
    }
    const endpoints = [config.endpoint, ...FALLBACK_ENDPOINTS.filter(u => u !== config.endpoint)];
    let lastErr = null;
    for (const url of endpoints) {
      try {
        const json = await post(url, { query });
        if (typeof options.onEndpoint === "function") { try { options.onEndpoint(url); } catch (_) {} }
        return json.data && typeof json.data === "object" ? json.data : {};
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr || new Error("SBR GraphQL request failed");
  }

  /* ── Line parsing ───────────────────────────────────────────────────── */

  function americanFromDecimal(dec) {
    const d = Number(dec);
    if (!Number.isFinite(d) || d <= 1.01) return null;
    return d >= 2 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1));
  }

  function americanPrice(line) {
    const ap = toFiniteNumber(line && line.ap);
    if (ap !== null && ap !== 0 && Math.abs(ap) >= 100) return ap;
    const pri = toFiniteNumber(line && line.pri);
    if (pri !== null) return americanFromDecimal(pri);
    return ap !== null && ap !== 0 ? ap : null;
  }

  function epochMs(raw) {
    const n = toFiniteNumber(raw);
    if (n !== null) {
      if (n <= 0) return null;
      return Math.trunc(n < 1e11 ? n * 1000 : n); // seconds vs milliseconds
    }
    if (typeof raw === "string" && raw.trim()) {
      const parsed = Date.parse(raw.trim());
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return null;
  }

  function normalizeQuoteMs(raw) {
    return epochMs(raw);
  }

  // Spec guard: future clock skew > 5 minutes or quotes older than 120 minutes are stale.
  function evaluateSbrQuoteFreshness(raw, nowMs = Date.now()) {
    const quoteTs = normalizeQuoteMs(raw);
    if (quoteTs === null) return { quoteTs: null, stale: false, staleReason: "", future: false };
    const now = Number(nowMs);
    if (quoteTs > now + 5 * 60000) return { quoteTs, stale: true, staleReason: "future quote", future: true };
    if (now - quoteTs > 120 * 60000) return { quoteTs, stale: true, staleReason: "stale quote", future: false };
    return { quoteTs, stale: false, staleReason: "", future: false };
  }

  function parseQuoteMs(rawTim, nowMs = Date.now()) {
    const ms = epochMs(rawTim);
    if (ms === null) return null;
    if (ms < 946684800000 || ms > nowMs + 7 * 86400000) return null;
    return ms;
  }

  function resolveBookName(bookNames, paid) {
    const m = bookNames && typeof bookNames === "object" ? bookNames : {};
    return String(m[paid] || m[String(paid)] || DEFAULT_BOOK_NAMES[paid] || DEFAULT_BOOK_NAMES[String(paid)] || `SBR Book #${paid}`);
  }

  const CITY_ALIASES = Object.freeze({
    ny: ["new", "york"], la: ["los", "angeles"], nj: ["new", "jersey"],
    // Team abbreviation aliases shared with the dashboard alias table.
    gsw: ["golden", "state"], gs: ["golden", "state"],
    phx: ["phoenix"], pho: ["phoenix"],
    nop: ["new", "orleans"], no: ["new", "orleans"],
    sas: ["san", "antonio"], sa: ["san", "antonio"],
    nyk: ["new", "york"],
    bkn: ["brooklyn"], brk: ["brooklyn"],
    wsh: ["washington"], was: ["washington"],
    uta: ["utah"], jax: ["jacksonville"], jac: ["jacksonville"],
    lv: ["las", "vegas"], lvr: ["las", "vegas"], oak: ["las", "vegas"]
  });

  function normalizeName(s) {
    const raw = String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!raw) return "";
    const tokens = [];
    for (const tok of raw.split(" ")) {
      const prev = tokens[tokens.length - 1];
      // Merge dotted initials such as "N.Y." and "L.A." into one token.
      if (tok.length === 1 && prev && prev.length === 1) tokens[tokens.length - 1] = prev + tok;
      else tokens.push(tok);
    }
    return tokens.flatMap(tok => CITY_ALIASES[tok] || [tok]).join(" ");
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

  function classifySelection(name, homeName, awayName) {
    // Spread options include the handicap (for example "Detroit +1.5"); strip it
    // before matching so city-only names still resolve against full team names.
    const raw = String(name || "").trim().replace(/\s+[+-]?\d+(?:\.\d+)?\s*$/, "").trim();
    if (!raw) return "";
    if (/^(draw|tie)$/i.test(raw) || /\bdraw\b/i.test(raw)) return "draw";
    const hs = teamMatchScore(raw, homeName);
    const as = teamMatchScore(raw, awayName);
    const best = Math.max(hs, as);
    if (best < 0.5) return "";
    return hs >= as ? "home" : "away";
  }

  function classifyTotal(name) {
    const s = String(name || "").trim();
    if (/\bover\b/i.test(s)) return "over";
    if (/\bunder\b/i.test(s)) return "under";
    return "";
  }

  /**
   * Convert raw SBR currentLines rows into ESPN-compatible book rows (one per paid).
   * @param {any} linesInput
   * @param {any} [opts]
   */
  function parseSbrBookRows(linesInput, opts = {}) {
    let lines = linesInput;
    if (typeof lines === "string") {
      try { lines = JSON.parse(lines); } catch (_) { lines = []; }
    }
    const rawLines = (Array.isArray(lines) ? lines : []).filter(l => l && typeof l === "object");
    const homeName = opts.homeName || "";
    const awayName = opts.awayName || "";
    const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    const bookNames = opts.bookNames || {};
    const marketIds = opts.marketIds || MARKET_IDS;
    const optionsByMtid = opts.optionsByMtid || {};
    const sideByBoid = opts.sideByBoid || {};
    const byPaid = new Map();
    for (const line of rawLines) {
      const paid = toFiniteNumber(line.paid);
      if (paid === null) continue;
      if (!byPaid.has(paid)) byPaid.set(paid, []);
      byPaid.get(paid).push(line);
    }
    const rows = [];
    for (const [paid, group] of byPaid.entries()) {
      // Later sequence wins for duplicate selections by the same book.
      const sorted = group.slice().sort((a, b) => (Number(a.sequence) || 0) - (Number(b.sequence) || 0));
      const rawBookName = resolveBookName(bookNames, paid);
      const row = {
        providerId: `sbr:${paid}`,
        providerName: canonicalBookName(rawBookName),
        bookRaw: rawBookName,
        source: "sbr",
        provider: "SBR",
        sourceQuoteAt: null,
        details: "",
        spread: null,
        overUnder: null,
        homeMl: null,
        awayMl: null,
        drawMl: null,
        homeSpreadOdds: null,
        awaySpreadOdds: null,
        openHomeMl: null,
        openAwayMl: null,
        openSpread: null,
        openTotal: null,
        closeHomeMl: null,
        closeAwayMl: null,
        closeSpread: null,
        closeTotal: null,
        sbrPaid: paid
      };
      let quoteMs = null;
      for (const line of sorted) {
        const mtid = toFiniteNumber(line.mtid);
        const boid = toFiniteNumber(line.boid);
        const price = americanPrice(line);
        const adjRaw = line.adj !== undefined ? line.adj : (line.line !== undefined ? line.line : line.handicap);
        const adj = toFiniteNumber(adjRaw);
        const t = parseQuoteMs(line.tim, nowMs);
        if (t !== null && (quoteMs === null || t > quoteMs)) quoteMs = t;
        const mtidOptions = mtid !== null ? optionsByMtid[mtid] : null;
        const optName = mtidOptions && boid !== null ? mtidOptions[boid] : "";
        const presetSide = sideByBoid[mtid] && boid !== null ? sideByBoid[mtid][boid] : "";
        if (mtid === marketIds.moneyline) {
          const side = presetSide || classifySelection(optName, homeName, awayName);
          if (!side || price === null) continue;
          if (side === "home") row.homeMl = price;
          else if (side === "away") row.awayMl = price;
          else if (side === "draw") row.drawMl = price;
        } else if (mtid === marketIds.spread) {
          const side = presetSide || classifySelection(optName, homeName, awayName);
          if (!side || adj === null) continue;
          if (side === "home") { row.spread = adj; row.homeSpreadOdds = price; }
          else if (side === "away") { if (row.spread === null) row.spread = -adj; row.awaySpreadOdds = price; }
        } else if (mtid === marketIds.total) {
          const side = presetSide || classifyTotal(optName);
          if (!side || adj === null) continue;
          if (row.overUnder === null) row.overUnder = adj;
        }
      }
      if (row.homeMl === null && row.awayMl === null && row.spread === null && row.overUnder === null) continue;
      row.sourceQuoteAt = quoteMs;
      row.closeHomeMl = row.homeMl;
      row.closeAwayMl = row.awayMl;
      row.closeSpread = row.spread;
      row.closeTotal = row.overUnder;
      rows.push(row);
    }
    return rows;
  }

  /**
   * Merge SBR book rows into a game beside existing ESPN rows and refresh consensus.
   * @param {any} game
   * @param {any[]} sbrBooks
   * @param {any} [opts]
   */
  function mergeBooksIntoGame(game, sbrBooks, opts = {}) {
    if (!game || !Array.isArray(sbrBooks) || !sbrBooks.length) return 0;
    const existingRaw = (Array.isArray(game.allOdds) ? game.allOdds : [])
      .filter(b => b && typeof b === "object" && !String(b.providerId || "").startsWith("sbr:"));
    // Canonical book names prevent duplicate leaderboard rows. Direct Pinnacle
    // sharp quotes always win; otherwise the newer quote wins per book.
    const sbrByName = new Map();
    for (const b of sbrBooks) {
      const name = canonicalBookName(b.providerName || b.bookRaw || b.book || "");
      if (name && !sbrByName.has(name)) sbrByName.set(name, b);
    }
    const existing = [];
    const droppedSbr = new Set();
    for (const b of existingRaw) {
      const name = canonicalBookName(b.providerName || b.bookRaw || b.book || "");
      const sbr = sbrByName.get(name);
      if (!sbr) { existing.push(b); continue; }
      const isSharp = b.sharp === true || b.sharpSource === "sportsdata-worker";
      if (isSharp || /^pinnacle$/i.test(name)) { existing.push(b); droppedSbr.add(sbr); continue; }
      const exT = Number(b.sourceQuoteAt ?? b.quoteTs) || 0;
      const sbrT = Number(sbr.sourceQuoteAt ?? sbr.quoteTs) || 0;
      if (exT > sbrT) { existing.push(b); droppedSbr.add(sbr); }
      // Otherwise the existing row is replaced by the newer SBR row.
    }
    const merged = [...existing, ...sbrBooks.filter(b => !droppedSbr.has(b))];
    game.allOdds = merged;
    game.oddsUpdatedAt = Date.now();
    // Keep ESPN as the primary quote when present; otherwise seed from SBR.
    if (!existing.length) {
      const primary = sbrBooks[0];
      game.homeSpread = primary.spread !== null && primary.spread !== undefined ? primary.spread : (game.homeSpread ?? null);
      game.overUnder = primary.overUnder !== null && primary.overUnder !== undefined ? primary.overUnder : (game.overUnder ?? null);
      game.homeMl = primary.homeMl !== null && primary.homeMl !== undefined ? primary.homeMl : (game.homeMl ?? null);
      game.awayMl = primary.awayMl !== null && primary.awayMl !== undefined ? primary.awayMl : (game.awayMl ?? null);
      game.homeSpreadOdds = primary.homeSpreadOdds ?? game.homeSpreadOdds ?? null;
      game.awaySpreadOdds = primary.awaySpreadOdds ?? game.awaySpreadOdds ?? null;
      if (primary.providerName) game.bookName = primary.providerName;
    }
    if (typeof opts.aggregateMultiBookProviders === "function") {
      const cons = opts.aggregateMultiBookProviders(merged);
      if (cons) game.oddsConsensus = { ...cons, isSynthetic: true, sbrIncluded: true };
    }
    game.sbrOddsUpdatedAt = Date.now();
    game.sbrBookCount = sbrBooks.length;
    return 1;
  }

  /* ── Reference data (catalog + selection names) ─────────────────────── */

  async function fetchBookCatalog(config, options = {}) {
    const key = config.proxyUrl || config.endpoint;
    const hit = catalogCache.get(key);
    if (hit && Date.now() - hit.ts < CATALOG_TTL_MS) return hit.books;
    const data = await requestGraphQL(config, buildSportsbooksQuery(options.siteId ?? 5, options.domainId ?? 1), options);
    const list = Array.isArray(data.sportsbooks) ? data.sportsbooks : [];
    const books = {};
    for (const b of list) {
      const paid = toFiniteNumber(b && b.paid);
      if (paid === null || books[paid]) continue;
      const name = String((b && (b.nam || b.name)) || "").trim();
      books[paid] = name || resolveBookName({}, paid);
    }
    catalogCache.set(key, { ts: Date.now(), books });
    return books;
  }

  async function fetchEventOptions(config, eid, mtid, options = {}) {
    const key = `${config.proxyUrl || config.endpoint}|${eid}|${mtid}`;
    const hit = optionsCache.get(key);
    if (hit && Date.now() - hit.ts < OPTIONS_TTL_MS) return hit.names;
    const data = await requestGraphQL(config, buildBettingOptionsQuery(eid, mtid), options);
    const list = Array.isArray(data.bettingOptionsByEvent) ? data.bettingOptionsByEvent : [];
    const names = {};
    for (const o of list) {
      const boid = toFiniteNumber(o && o.boid);
      if (boid === null) continue;
      names[boid] = String((o && (o.nam || o.name)) || "").trim();
    }
    optionsCache.set(key, { ts: Date.now(), names });
    return names;
  }

  /* ── Render worker data (props + moneyline) ─────────────────────────── */

  async function fetchWorkerJson(url, timeoutMs, fetchImpl) {
    if (!isHttpUrl(url)) throw new Error("worker URL is invalid");
    const fn = fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (typeof fn !== "function") throw new Error("fetch is unavailable");
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort("timeout"), timeoutMs) : null;
    try {
      const res = await fn(url, { method: "GET", headers: { accept: "application/json" }, signal: ctrl ? ctrl.signal : undefined });
      if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : "?"}`);
      const json = await res.json();
      if (!json || typeof json !== "object") throw new Error("invalid JSON response");
      return json;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function delayMs(ms) { return new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(ms) || 0))); }

  function unwrapSbrPayload(json, kind) {
    if (Array.isArray(json)) return json;
    if (!json || typeof json !== "object") return [];
    const keys = kind === "odds" ? ["odds", "data", "items", "events"] : kind === "props" ? ["props", "data", "items"] : kind === "models" ? ["models", "data", "items"] : ["data", "items"];
    for (const k of keys) {
      if (Array.isArray(json[k])) return json[k];
    }
    if (Array.isArray(json.data)) return json.data;
    if (Array.isArray(json.items)) return json.items;
    return [];
  }

  function sbrHttpStatus(err) {
    const msg = String(err && err.message ? err.message : err);
    const m = msg.match(/HTTP\s+(\d+)/i);
    if (m) return Number(m[1]);
    if (/abort|timeout/i.test(msg)) return 0;
    return null;
  }

  async function fetchSbrEndpointOnce(url, timeoutMs, fetchImpl) {
    const started = Date.now();
    recordWorkerUsage(1);
    try {
      const json = await fetchWorkerJson(url, timeoutMs, fetchImpl);
      return { ok: true, status: 200, json, ms: Date.now() - started, error: null, timeout: false };
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
      const status = sbrHttpStatus(err);
      return { ok: false, status, json: null, ms: Date.now() - started, error: msg, timeout: status === 0 || /abort|timeout/i.test(msg) };
    }
  }

  async function fetchSbrBundle(configOrSettings, options = {}) {
    const startedAt = Date.now();
    const cfg = (configOrSettings && typeof configOrSettings === "object" && (configOrSettings.workerUrl || configOrSettings.sbrWorkerUrl))
      ? (configOrSettings.workerUrl ? configOrSettings : normalizeConfig(configOrSettings))
      : normalizeConfig(configOrSettings || {});
    const fetchImpl = options.fetch || (typeof fetch === "function" ? fetch : null);
    const workerUrl = String(cfg.workerUrl || "").trim().replace(/\/+$/, "");
    const enabled = Boolean(cfg.enabled);
    if (!enabled) {
      const idle = { ok: true, status: 0, json: null, ms: 0, error: null, timeout: false };
      return {
        startedAt, fetchedAt: Date.now(), status: "Idle", okCount: 0,
        odds: [], props: [], models: [],
        counts: { odds: 0, props: 0, models: 0, droppedMalformed: 0 },
        statuses: { odds: idle, props: idle, models: idle },
        endpointStatuses: { odds: idle, props: idle, models: idle },
        droppedMalformed: 0, timingMs: 0
      };
    }
    if (!workerUrl) {
      const err = { ok: false, status: null, json: null, ms: 0, error: "worker URL is invalid", timeout: false };
      return {
        startedAt, fetchedAt: Date.now(), status: "Error", okCount: 0,
        odds: [], props: [], models: [],
        counts: { odds: 0, props: 0, models: 0, droppedMalformed: 0 },
        statuses: { odds: err, props: err, models: err },
        endpointStatuses: { odds: err, props: err, models: err },
        droppedMalformed: 0, timingMs: 0
      };
    }
    const endpoints = {
      odds: workerUrl + "/v1/sbr/odds",
      props: workerUrl + "/v1/sbr/props",
      models: workerUrl + "/v1/sbr/models"
    };
    const initialTimeout = 12000;
    const retryTimeout = 15000;
    const attempt = async (key, url) => {
      let result = await fetchSbrEndpointOnce(url, initialTimeout, fetchImpl);
      const retryable = !result.ok && (result.timeout || [502, 503, 504].includes(Number(result.status)));
      if (retryable) {
        await delayMs(2000);
        const retry = await fetchSbrEndpointOnce(url, retryTimeout, fetchImpl);
        result = Object.assign({}, retry, { attempts: 2, firstStatus: result.status, firstError: result.error });
      } else {
        result = Object.assign({}, result, { attempts: 1 });
      }
      const rawRows = result.ok ? unwrapSbrPayload(result.json, key) : [];
      const validRows = (Array.isArray(rawRows) ? rawRows : []).filter((r) => r && typeof r === "object");
      const dropped = (Array.isArray(rawRows) ? rawRows.length : 0) - validRows.length;
      return Object.assign({}, result, { key, rows: validRows, droppedMalformed: dropped });
    };
    const started = Date.now();
    const settled = await Promise.allSettled([
      attempt("odds", endpoints.odds),
      attempt("props", endpoints.props),
      attempt("models", endpoints.models)
    ]);
    const unwrapSettled = (s) => (s && s.status === "fulfilled" && s.value) ? s.value : { ok: false, status: null, json: null, ms: 0, error: String((s && s.reason) || "unknown"), timeout: false, rows: [], droppedMalformed: 0, attempts: 0 };
    const odds = unwrapSettled(settled[0]);
    const props = unwrapSettled(settled[1]);
    const models = unwrapSettled(settled[2]);
    const okCount = [odds, props, models].filter((r) => r.ok).length;
    const allTimeout = [odds, props, models].every((r) => r.timeout);
    const status = okCount === 3 ? "Synced" : okCount === 0 ? (allTimeout ? "Unreachable" : "Error") : "Degraded";
    const droppedTotal = (odds.droppedMalformed || 0) + (props.droppedMalformed || 0) + (models.droppedMalformed || 0);
    return {
      startedAt,
      fetchedAt: Date.now(),
      status,
      okCount,
      odds: odds.rows,
      props: props.rows,
      models: models.rows,
      counts: { odds: odds.rows.length, props: props.rows.length, models: models.rows.length, droppedMalformed: droppedTotal },
      statuses: { odds, props, models },
      endpointStatuses: { odds, props, models },
      droppedMalformed: droppedTotal,
      timingMs: Date.now() - started
    };
  }

  function canonicalBookName(raw) {
    const key = String(raw || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const map = {
      draftkings: "DraftKings", dk: "DraftKings", draftkingssbr: "DraftKings", draftkingsdataverse: "DraftKings", draftkingsdataversesportsbook: "DraftKings",
      fanduel: "FanDuel", fd: "FanDuel",
      betmgm: "BetMGM", mgm: "BetMGM",
      caesars: "Caesars", czr: "Caesars", williamhill: "Caesars",
      bet365: "Bet 365", bet365sportsbook: "Bet 365",
      espnbet: "ESPN BET", espnbetsportsbook: "ESPN BET",
      pinnacle: "Pinnacle", pinnacleodds: "Pinnacle", pin: "Pinnacle"
    };
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : String(raw || "").trim();
  }

  function canonicalLeagueKey(raw, sport) {
    const s = String(sport || "").toLowerCase();
    const r = String(raw || "").trim().toUpperCase();
    if (!r) return r;
    if (/PREMIER/i.test(r)) return "EPL";
    if (/SERIE\s*A/i.test(r)) return "SERIE A";
    if (/LIGUE\s*1/i.test(r)) return "LIGUE 1";
    const isFootball = /football|nfl|ncaaf/i.test(s) || /NCAAF|NCAA.*FOOTBALL/i.test(r);
    const isBasketball = /basketball|nba|wnba|ncaab|ncaaw/i.test(s) || /NCAA.*BASKETBALL|\bBASKETBALL\b/i.test(r);
    if (isFootball && (/NCAA/i.test(r) || /NCAAF/i.test(r))) return "NCAAF";
    if (isBasketball) {
      if (/NCAAW|\bWBB\b|WOMEN/i.test(r)) return "NCAAW";
      if (/NCAA|NCAAB/i.test(r)) return "NCAAB";
    }
    return r;
  }

  function matchSbrEventToGameDetailed(ev, games) {
    const list = Array.isArray(games) ? games : [];
    const away = String(ev?.away || "");
    const home = String(ev?.home || "");
    const startMs = epochMs(ev?.startMs ?? ev?.dt);
    const evLeague = canonicalLeagueKey(typeof ev?.league === "string" ? ev.league : (ev?.league?.nam || ev?.leagueName || ""), ev?.sport);
    const search = (hName, aName) => {
      let best = null;
      for (const g of list) {
        if (!g || typeof g !== "object" || g.completed) continue;
        const gLeague = canonicalLeagueKey(g.espnLeague || g.league, g.sport);
        if (evLeague && gLeague && evLeague !== gLeague) continue;
        const awayScore = aName ? teamMatchScore(aName, g.awayFull || g.away || "") : 0;
        const homeScore = hName ? teamMatchScore(hName, g.homeFull || g.home || "") : 0;
        if (awayScore < 0.5 || homeScore < 0.5 || awayScore + homeScore < 1.4) continue;
        const gameStart = Number(g.startTimestamp) > 0 ? (Number(g.startTimestamp) < 1e11 ? Number(g.startTimestamp) * 1000 : Number(g.startTimestamp)) : Date.parse(String(g.date || ""));
        if (startMs && Number.isFinite(gameStart) && Math.abs(gameStart - startMs) > 24 * 3600 * 1000) continue;
        const score = awayScore + homeScore - (startMs && Number.isFinite(gameStart) ? Math.min(0.2, Math.abs(gameStart - startMs) / (48 * 3600 * 1000)) : 0);
        if (!best || score > best.score) best = { game: g, score };
      }
      return best ? best.game : null;
    };
    const normal = search(home, away);
    if (normal) return { game: normal, swappedSide: false };
    const swapped = search(away, home);
    if (swapped) return { game: swapped, swappedSide: true };
    return null;
  }

  function matchSbrEventToGame(ev, games) {
    const m = matchSbrEventToGameDetailed(ev, games);
    return m ? m.game : null;
  }

  function invertBookRow(row) {
    if (!row || typeof row !== "object") return row;
    return {
      ...row,
      homeMl: row.awayMl ?? null,
      awayMl: row.homeMl ?? null,
      spread: row.spread === null || row.spread === undefined ? null : -Number(row.spread),
      homeSpreadOdds: row.awaySpreadOdds ?? null,
      awaySpreadOdds: row.homeSpreadOdds ?? null,
      swappedSide: true
    };
  }

  function bestAmericanOdds(a, b) {
    if (a === null || a === undefined) return b;
    if (b === null || b === undefined) return a;
    return Number(a) >= Number(b) ? a : b;
  }

  function buildSbrPropRows(payload, games, options = {}) {
    const raw = Array.isArray(payload) ? payload : (payload && Array.isArray(payload.props) ? payload.props : []);
    const maxRows = Math.max(1, Math.min(5000, Number(options.limit) || 2500));
    const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
    const modelsByEventKey = new Map();
    for (const m of (Array.isArray(options.models) ? options.models : [])) {
      if (m && typeof m === "object" && m.eventKey) modelsByEventKey.set(String(m.eventKey), m);
    }
    const byKey = new Map();
    for (const p of raw) {
      if (!p || typeof p !== "object") continue;
      const player = String(p.player || "").trim();
      const market = String(p.market || "").trim();
      const line = toFiniteNumber(p.line);
      const overOdds = toFiniteNumber(p.overOdds);
      const underOdds = toFiniteNumber(p.underOdds);
      if (!player || !market || line === null || (overOdds === null && underOdds === null)) continue;
      const game = matchSbrEventToGame(p, games);
      const eventKey = String(p.eventKey || `${p.away || ""}@${p.home || ""}:${p.startMs || ""}`);
      const key = `${eventKey}|${player.toLowerCase()}|${market.toLowerCase()}|${line}`;
      const prev = byKey.get(key);
      if (prev) {
        prev.overOdds = bestAmericanOdds(prev.overOdds, overOdds);
        prev.underOdds = bestAmericanOdds(prev.underOdds, underOdds);
        prev.propBookCount += 1;
        prev.quoteTs = Math.max(Number(prev.quoteTs) || 0, Number(p.sourceQuoteAt) || 0) || prev.quoteTs;
        continue;
      }
      const startMs = epochMs(p.startMs) || (game && Number(game.startTimestamp) > 0 ? (Number(game.startTimestamp) < 1e11 ? Number(game.startTimestamp) * 1000 : Number(game.startTimestamp)) : null);
      const quote = evaluateSbrQuoteFreshness(p.sourceQuoteAt ?? p.quoteTs ?? p.tim ?? p.oddsUpdatedAt ?? null, nowMs);
      const matchup = game ? `${game.away || p.away} @ ${game.home || p.home}` : `${p.away || ""} @ ${p.home || ""}`;
      const idPart = `${eventKey}:${player}:${market}:${line}`.toLowerCase().replace(/[^a-z0-9:_-]+/g, "_");
      const modelRow = modelsByEventKey.get(eventKey) || null;
      byKey.set(key, {
        id: `sbr:${idPart.replace(/^sbr:/, "")}`, player, team: "",
        sport: game?.sport || String(p.sport || ""), league: canonicalLeagueKey(game?.league || String(p.league || ""), game?.sport || String(p.sport || "")),
        market, line, lineDisplay: String(line), overOdds, underOdds,
        sportsbook: "SBR", source: "SBR", book: "SBR", dataSourceLabel: "SportsbookReview GraphQL",
        quoteTs: quote.quoteTs, propBookCount: 1, hasBookOdds: true,
        stale: quote.stale, staleReason: quote.staleReason, weakStaleQuote: quote.stale, staleQuoteBlocked: quote.stale,
        sharpFeed: false, importedBb: false, importedPp: false,
        gameId: game?.id || "", matchup,
        startTimestamp: startMs || null,
        dateIso: startMs ? new Date(startMs).toISOString() : "",
        gameDateTime: game?.date || (startMs ? new Date(startMs).toISOString().slice(0, 16).replace("T", " ") : ""),
        sbrEventKey: eventKey,
        ...(modelRow ? { sbrModel: modelRow } : {})
      });
      if (byKey.size >= maxRows) break;
    }
    return Array.from(byKey.values());
  }

  async function fetchSbrWorkerProps(games, settings, helpers = {}) {
    const config = normalizeConfig(settings);
    const timeoutMs = Number(config.timeoutMs) || 6500;
    const stats = { ok: true, requests: 0, workerRequests: 0, props: 0, error: "" };
    if (!config.enabled) return { ...stats, skipped: "disabled", props: [] };
    if (!config.workerUrl) return { ...stats, ok: false, skipped: "no-worker", props: [] };
    try {
      stats.requests += 1; stats.workerRequests += 1;
      const payload = await fetchWorkerJson(`${config.workerUrl}/v1/sbr/props?limit=5000`, timeoutMs, helpers.fetch);
      const rows = buildSbrPropRows(payload, games, { limit: 3000 });
      stats.props = rows.length;
      return { ...stats, props: rows };
    } catch (err) {
      stats.ok = false;
      stats.error = err && err.message ? err.message : String(err);
      return { ...stats, props: [] };
    }
  }

  async function fetchSbrWorkerOdds(config, games, options = {}) {
    const timeoutMs = Number(config.timeoutMs) || 6500;
    const payload = await fetchWorkerJson(`${config.workerUrl}/v1/sbr/odds?limit=500`, timeoutMs, options.fetch);
    const events = Array.isArray(payload.events) ? payload.events : (Array.isArray(payload.data) ? payload.data : []);
    return applySbrOddsEvents(events, games, { aggregateMultiBookProviders: options.aggregateMultiBookProviders });
  }

  function canonicalizeSbrBookRow(b) {
    if (!b || typeof b !== "object") return null;
    const rawName = String(b.bookRaw || b.providerName || b.book || b.name || "").trim();
    const canonical = canonicalBookName(rawName);
    const quoteMs = epochMs(b.sourceQuoteAt ?? b.quoteTs ?? b.tim ?? null);
    return {
      ...b,
      providerId: b.providerId || `sbr:${canonical.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      providerName: canonical,
      bookRaw: rawName,
      source: "sbr",
      provider: b.provider || "SBR",
      sourceQuoteAt: quoteMs !== null ? quoteMs : (b.sourceQuoteAt ?? null)
    };
  }

  function applySbrOddsEvents(events, games, options = {}) {
    const list = Array.isArray(events) ? events.filter(e => e && typeof e === "object") : [];
    let matched = 0;
    let updated = 0;
    for (const ev of list) {
      const hit = matchSbrEventToGameDetailed(ev, games);
      if (!hit) continue;
      matched += 1;
      let books = (Array.isArray(ev.books) ? ev.books : []).map(canonicalizeSbrBookRow).filter(Boolean);
      if (hit.swappedSide) books = books.map(invertBookRow);
      if (books.length && mergeBooksIntoGame(hit.game, books, { aggregateMultiBookProviders: options.aggregateMultiBookProviders })) updated += 1;
    }
    return { events: list.length, matched, updated };
  }

  function applySbrModelsToGames(models, games) {
    const list = Array.isArray(models) ? models.filter(m => m && typeof m === "object") : [];
    let matched = 0;
    for (const row of list) {
      const hit = matchSbrEventToGameDetailed(row, games);
      if (!hit) continue;
      const prev = hit.game.sbrModel && typeof hit.game.sbrModel === "object" ? hit.game.sbrModel : {};
      hit.game.sbrModel = { ...prev, ...row, swappedSide: hit.swappedSide || Boolean(prev.swappedSide) };
      matched += 1;
    }
    return { models: list.length, matched };
  }

  // Apply a persisted or freshly fetched bundle to dashboard games and build prop rows.
  // Modeling rows only attach as supplementary sbrModel data; primary calibration and
  // ensemble weights stay untouched.
  function endpointStatusLabel(s) {
    if (!s) return "—";
    if (s.ok) return `OK/${Math.round(Number(s.ms) || 0)}ms`;
    return s.timeout ? "timeout" : (s.status ? String(s.status) : "error");
  }

  function summarizeSbrBundle(bundle, applied = {}) {
    const b = bundle && typeof bundle === "object" ? bundle : {};
    const counts = b.counts && typeof b.counts === "object" ? b.counts : { odds: 0, props: 0, models: 0, droppedMalformed: 0 };
    const endpointStatuses = b.endpointStatuses || b.statuses || {};
    const endpointText = ["odds", "props", "models"].map(k => `${k}: ${endpointStatusLabel(endpointStatuses[k])}`).join(" · ");
    const status = String(b.status || (b.okCount === 3 ? "Synced" : (b.okCount > 0 ? "Degraded" : "Error")));
    const matched = Number(applied && applied.matched) || 0;
    const detail = `${status} · matched ${matched} · odds ${Number(counts.odds) || 0} · props ${Number(counts.props) || 0} · models ${Number(counts.models) || 0} · dropped ${Number(counts.droppedMalformed) || 0}`;
    const timingMs = Math.round(Number(b.timingMs) || 0);
    return { counts, endpointStatuses, endpointText, status, matched, detail, timingMs, fetchedAt: Number(b.fetchedAt) || Date.now() };
  }

  function describeSbrBundle(bundle, applied = {}) {
    const sum = summarizeSbrBundle(bundle, applied);
    const status = sum.status;
    const providerStatus = status === "Synced" ? "ok" : "warn";
    const feedbackText = (status === "Synced" || status === "Degraded")
      ? `Synced ${Number(sum.counts.odds) || 0} odds, ${Number(sum.counts.props) || 0} props, ${Number(sum.counts.models) || 0} models in ${sum.timingMs} ms (${sum.endpointText})`
      : `Render worker sleeping/unreachable (${sum.endpointText}) — cached snapshot retained`;
    const failedText = ["odds", "props", "models"].map(k => `${k}: ${endpointStatusLabel(sum.endpointStatuses[k])}`).join(", ");
    const isError = status === "Error" || status === "Unreachable";
    const logLine = isError ? `SBR worker unreachable (${failedText}) — using cached snapshot.` : `SBR bundle ${status}: odds ${Number(sum.counts.odds) || 0} · props ${Number(sum.counts.props) || 0} · models ${Number(sum.counts.models) || 0} in ${sum.timingMs} ms.`;
    const b = bundle && typeof bundle === "object" ? bundle : {};
    const snapshot = { fetchedAt: sum.fetchedAt, status, odds: b.odds || [], props: b.props || [], models: b.models || [], counts: sum.counts, endpointStatuses: sum.endpointStatuses };
    return { ...sum, providerStatus, feedbackText, logLine, logLevel: isError ? "warn" : "info", snapshot };
  }

  function applySbrSnapshot(snapshot, games, options = {}) {
    const snap = snapshot && typeof snapshot === "object" ? snapshot : {};
    const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
    const models = Array.isArray(snap.models) ? snap.models : [];
    const modelResult = applySbrModelsToGames(models, games);
    const oddsResult = applySbrOddsEvents(Array.isArray(snap.odds) ? snap.odds : [], games, options);
    const props = buildSbrPropRows(Array.isArray(snap.props) ? snap.props : [], games, { nowMs, limit: options.limit || 3000, models });
    return { ...oddsResult, props, models: modelResult.models, modelsMatched: modelResult.matched };
  }

  function commitSbrBundle(bundle, runtime = {}) {
    const { state, scoresStore, propsStore, providersStore, dedupePropsList, aggregateMultiBookProviders, idbWriteSbrSnapshot, renderProviderSyncBadge, logTerminal, document: doc } = runtime;
    if (!bundle || typeof bundle !== "object") return null;
    if (state && state._lastSbrManualAt && Number(bundle.startedAt || bundle.fetchedAt || 0) < Number(state._lastSbrManualAt)) return null;
    const games = scoresStore && typeof scoresStore.getScores === "function" ? scoresStore.getScores() : (Array.isArray(state && state.scores) ? state.scores : []);
    const applied = applySbrSnapshot({ ...bundle, fetchedAt: bundle.fetchedAt }, games, { aggregateMultiBookProviders, nowMs: Date.now() });
    if (propsStore && Array.isArray(applied.props) && applied.props.length) {
      const prev = typeof propsStore.getProps === "function" ? propsStore.getProps() : [];
      const kept = prev.filter(p => p && p.sportsbook !== "SBR" && !String(p.id || "").startsWith("sbr:"));
      const next = [...applied.props, ...kept];
      propsStore.setProps(typeof dedupePropsList === "function" ? dedupePropsList(next) : next);
    }
    const info = describeSbrBundle(bundle, applied);
    if (providersStore && typeof providersStore.setProviderSyncEntry === "function") providersStore.setProviderSyncEntry("sbrWorker", { status: info.providerStatus, detail: info.detail });
    if (state) {
      state.syncHealth = { ...(state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {}), sbrSyncedAt: info.fetchedAt, sbrResult: { status: info.status, counts: info.counts, endpointStatuses: info.endpointStatuses, okCount: Number(bundle.okCount) || 0, matched: info.matched, updated: Number(applied.updated) || 0, droppedMalformed: Number(info.counts.droppedMalformed) || 0, cached: false, timingMs: info.timingMs, fetchedAt: info.fetchedAt } };
      state.sbrSnapshot = { fetchedAt: info.fetchedAt, status: info.status, counts: info.counts, endpointStatuses: info.endpointStatuses, cached: false };
    }
    const fb = doc && typeof doc.getElementById === "function" ? doc.getElementById("sbrSyncFeedback") : null;
    const locked = Boolean(state && state.secretLocks && state.secretLocks.sbrProxyToken && state.secretLocks.sbrProxyToken.locked);
    if (fb && !locked && info.feedbackText) fb.textContent = info.feedbackText;
    if (info.snapshot && typeof idbWriteSbrSnapshot === "function") { try { void Promise.resolve(idbWriteSbrSnapshot(info.snapshot)).catch(() => {}); } catch (_) {} }
    if (info.logLine && typeof logTerminal === "function") logTerminal(info.logLevel === "warn" ? "WARN" : "PARSE", info.logLine, info.logLevel === "warn" ? "warn" : undefined);
    if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
    return { ...info, bundle, applied };
  }

  /* ── Main enrichment entry point ───────────────────────────────────── */

  /**
   * Match SBR events to dashboard games and merge multi-book lines into them.
   * @param {any[]} games
   * @param {any} settings
   * @param {any} [helpers]
   */
  async function enrichGamesWithSbrOdds(games, settings, helpers = {}) {
    const config = normalizeConfig(settings);
    const log = typeof helpers.log === "function" ? helpers.log : () => {};
    const usageBefore = getWorkerUsage();
    const stats = { enabled: config.enabled, ok: true, requests: 0, workerRequests: 0, workerLimit: usageBefore.limit, workerRemaining: usageBefore.remaining, events: 0, matched: 0, updated: 0, errors: 0 };
    if (!config.enabled) { stats.skipped = "disabled"; return stats; }
    const list = (Array.isArray(games) ? games : []).filter(g => g && typeof g === "object" && !g.completed &&
      !(typeof helpers.isGameConcluded === "function" && helpers.isGameConcluded(g)));
    if (!list.length) { stats.skipped = "no-games"; return stats; }
    const reqOptions = {
      fetch: helpers.fetch,
      runWithRequestSlot: helpers.runWithRequestSlot,
      onRequest: (url) => {
        stats.requests += 1;
        if (config.proxyUrl && url === config.proxyUrl) {
          stats.workerRequests += 1;
          stats.workerRemaining = getWorkerUsage().remaining;
        }
      }
    };
    try {
      // Prefer the Render worker's normalized SBR feed (public, no token needed).
      // It carries multi-book moneyline/spread/total rows and stored player props.
      if (config.workerUrl) {
        try {
          stats.workerRequests += 1;
          stats.requests += 1;
          const worker = await fetchSbrWorkerOdds(config, list, {
            fetch: helpers.fetch,
            aggregateMultiBookProviders: helpers.aggregateMultiBookProviders
          });
          stats.events = worker.events;
          stats.matched = worker.matched;
          stats.updated = worker.updated;
          if (worker.events > 0) {
            if (worker.updated > 0) log("PARSE", `SBR Render worker odds: ${worker.matched} matched, ${worker.updated} games updated (${worker.events} events).`);
            return stats;
          }
        } catch (err) {
          log("WARN", `SBR Render worker feed skipped (${err.message}); trying GraphQL fallback.`, "warn");
        }
      }
      const leagueMap = { ...SPORT_LEAGUE_IDS, ...(helpers.leagueIdMap || {}) };
      for (const k of Object.keys(leagueMap)) leagueMap[String(k).toUpperCase()] = Number(leagueMap[k]);
      const gameTime = (g) => {
        const ts = Number(g.startTimestamp);
        if (Number.isFinite(ts) && ts > 0) return ts < 1e11 ? ts * 1000 : ts;
        const parsed = Date.parse(String(g.date || ""));
        return Number.isFinite(parsed) ? parsed : NaN;
      };
      const candidates = [];
      for (const g of list) {
        const keys = [g.league, g.espnLeague, g.sport].filter(Boolean).map(x => String(x).toUpperCase());
        const match = keys.map(k => ({ key: k, lid: leagueMap[k] }))
          .find(x => Number.isInteger(x.lid) && x.lid > 0);
        const lid = match && match.lid;
        const marketIds = (match && LEAGUE_MARKET_IDS[match.key]) || MARKET_IDS;
        const t = gameTime(g);
        if (lid && Number.isFinite(t)) {
          candidates.push({
            game: g, lid, marketIds, time: t,
            homeName: String(g.homeFull || g.home || ""),
            awayName: String(g.awayFull || g.away || "")
          });
        }
      }
      if (!candidates.length) { stats.skipped = "no-league-map"; return stats; }

      // Query events per league in bounded windows. A single wide query with a
      // limit lets busy leagues fill the result and hide other leagues' events.
      const queryWindows = [];
      const pushWindows = (minT, maxT, build) => {
        for (let start = minT; start < maxT; start += EVENT_QUERY_WINDOW_MS) {
          queryWindows.push(build(start, Math.min(maxT, start + EVENT_QUERY_WINDOW_MS)));
        }
      };
      if (config.eventGroupId) {
        const minT = Math.min(...candidates.map(c => c.time)) - EVENT_MATCH_WINDOW_MS;
        const maxT = Math.max(...candidates.map(c => c.time)) + EVENT_MATCH_WINDOW_MS;
        pushWindows(minT, maxT, (start, end) => buildCalendarEventsQuery(config.eventGroupId, start, end, 300));
      } else {
        const byLid = new Map();
        for (const c of candidates) {
          if (!byLid.has(c.lid)) byLid.set(c.lid, []);
          byLid.get(c.lid).push(c);
        }
        for (const [lid, group] of byLid.entries()) {
          const minT = Math.min(...group.map(c => c.time)) - EVENT_MATCH_WINDOW_MS;
          const maxT = Math.max(...group.map(c => c.time)) + EVENT_MATCH_WINDOW_MS;
          pushWindows(minT, maxT, (start, end) => buildEventsQuery(start, end, [lid], 300));
        }
      }
      const rawEvents = [];
      await runBounded(queryWindows, 4, async (query) => {
        const eventData = await requestGraphQL(config, query, reqOptions);
        const list = Array.isArray(eventData.events)
          ? eventData.events
          : (Array.isArray(eventData.calendarEventsByEventGroup) ? eventData.calendarEventsByEventGroup : []);
        rawEvents.push(...list);
      });
      const sbrEvents = [];
      const seenEids = new Set();
      for (const ev of rawEvents) {
        const eid = toFiniteNumber(ev && ev.eid);
        if (eid === null || seenEids.has(eid)) continue;
        seenEids.add(eid);
        sbrEvents.push({ eid, dt: epochMs(ev && ev.dt), lid: toFiniteNumber(ev && ev.lid) });
      }
      stats.events = sbrEvents.length;
      if (!sbrEvents.length) return stats;

      // Catalog failures only change the display label (default names cover known live ids).
      let bookNames = {};
      try { bookNames = await fetchBookCatalog(config, reqOptions); } catch (err) { log("WARN", `SBR sportsbooks catalog skipped (${err.message}).`, "warn"); }

      const matched = [];
      // Events are claimed before the option fetch so two games never share one
      // event. A failed or mismatched claim is released for the next game.
      const usedEvents = new Set();
      await runBounded(candidates, 6, async (c) => {
        const near = sbrEvents
          .filter(ev => ev.dt !== null &&
            (ev.lid === null || ev.lid === c.lid) &&
            Math.abs(ev.dt - c.time) <= EVENT_MATCH_WINDOW_MS)
          .sort((a, b) => Math.abs(a.dt - c.time) - Math.abs(b.dt - c.time));
        for (const ev of near) {
          if (usedEvents.has(ev.eid)) continue;
          const moneylineId = c.marketIds.moneyline;
          usedEvents.add(ev.eid);
          let opts1;
          try { opts1 = await fetchEventOptions(config, ev.eid, moneylineId, reqOptions); } catch (_) { usedEvents.delete(ev.eid); continue; }
          const sideByBoid = /** @type {Record<number, any>} */ ({ [moneylineId]: {} });
          for (const [boid, name] of Object.entries(opts1)) {
            const side = classifySelection(name, c.homeName, c.awayName);
            if (side) sideByBoid[moneylineId][boid] = side;
          }
          const sides = Object.values(sideByBoid[moneylineId]);
          if (!sides.includes("home") || !sides.includes("away")) { usedEvents.delete(ev.eid); continue; }
          matched.push({
            ...c, eid: ev.eid, sideByBoid,
            optionsByMtid: /** @type {Record<number, any>} */ ({ [moneylineId]: opts1 })
          });
          return;
        }
      });
      stats.matched = matched.length;
      if (!matched.length) return stats;

      const eids = matched.map(m => m.eid);
      const mtids = Array.from(new Set(matched.flatMap(m => [m.marketIds.moneyline, m.marketIds.spread, m.marketIds.total])));
      const linesData = await requestGraphQL(config, buildCurrentLinesQuery(eids, mtids, config.paids), reqOptions);
      let allLines = linesData.currentLines;
      if (typeof allLines === "string") { try { allLines = JSON.parse(allLines); } catch (_) { allLines = []; } }
      const lines = (Array.isArray(allLines) ? allLines : []).filter(l => l && typeof l === "object");
      const linesByEid = new Map();
      for (const l of lines) {
        const eid = toFiniteNumber(l.eid);
        if (eid === null) continue;
        if (!linesByEid.has(eid)) linesByEid.set(eid, []);
        linesByEid.get(eid).push(l);
      }
      const activeMatched = matched.filter(m => linesByEid.has(m.eid));
      const optionTasks = [];
      for (const m of activeMatched) {
        const eventLines = linesByEid.get(m.eid);
        const needed = new Set();
        for (const l of eventLines) {
          const mtid = toFiniteNumber(l && l.mtid);
          if (mtid === m.marketIds.spread || mtid === m.marketIds.total) needed.add(mtid);
        }
        for (const mtid of needed) {
          if (m.optionsByMtid[mtid] || m.sideByBoid[mtid]) continue;
          optionTasks.push({ m, mtid });
        }
      }
      await runBounded(optionTasks, 4, async ({ m, mtid }) => {
        try {
          const names = await fetchEventOptions(config, m.eid, mtid, reqOptions);
          m.optionsByMtid[mtid] = names;
          const sideMap = {};
          for (const [boid, name] of Object.entries(names)) {
            const side = mtid === m.marketIds.total
              ? classifyTotal(name)
              : classifySelection(name, m.homeName, m.awayName);
            if (side) sideMap[boid] = side;
          }
          m.sideByBoid[mtid] = sideMap;
        } catch (_) { /* missing names only drop that market for this game */ }
      });

      for (const m of activeMatched) {
        const eventLines = linesByEid.get(m.eid);
        const rows = parseSbrBookRows(eventLines, {
          bookNames,
          marketIds: m.marketIds,
          optionsByMtid: m.optionsByMtid,
          sideByBoid: m.sideByBoid,
          homeName: m.homeName,
          awayName: m.awayName
        });
        if (!rows.length) continue;
        if (mergeBooksIntoGame(m.game, rows, { aggregateMultiBookProviders: helpers.aggregateMultiBookProviders })) {
          stats.updated += 1;
        }
      }
      if (stats.updated > 0) {
        const workerNote = stats.workerRequests > 0 ? `, ${stats.workerRequests} worker (${stats.workerRemaining} remaining)` : "";
        log("PARSE", `SBR multi-book odds: ${stats.matched} matched, ${stats.updated} games updated (${stats.requests} requests${workerNote}).`);
      }
      return stats;
    } catch (err) {
      stats.ok = false;
      stats.errors += 1;
      stats.error = err && err.message ? err.message : String(err);
      log("WARN", `SBR odds skipped (${stats.error}).`, "warn");
      return stats;
    }
  }

  return Object.freeze({
    DEFAULT_ENDPOINT,
    WORKER_DEFAULT_URL,
    DOCS_URL,
    FALLBACK_ENDPOINTS,
    DEFAULT_PAIDS,
    DEFAULT_BOOK_NAMES,
    EVENT_MATCH_WINDOW_MS,
    WORKER_DAILY_LIMIT,
    WORKER_USAGE_KEY,
    utcDayKey,
    getWorkerUsage,
    recordWorkerUsage,
    resetWorkerUsage,
    normalizeName,
    MARKET_IDS,
    LEAGUE_MARKET_IDS,
    SPORT_LEAGUE_IDS,
    normalizeConfig,
    buildCurrentLinesQuery,
    buildBettingOptionsQuery,
    buildSportsbooksQuery,
    buildEventsQuery,
    buildCalendarEventsQuery,
    requestGraphQL,
    americanFromDecimal,
    americanPrice,
    parseQuoteMs,
    teamMatchScore,
    classifySelection,
    classifyTotal,
    parseSbrBookRows,
    mergeBooksIntoGame,
    buildSbrPropRows,
    fetchSbrWorkerProps,
    fetchSbrWorkerOdds,
    fetchSbrBundle,
    canonicalBookName,
    canonicalLeagueKey,
    evaluateSbrQuoteFreshness,
    matchSbrEventToGame,
    applySbrOddsEvents,
    applySbrModelsToGames,
    applySbrSnapshot,
    summarizeSbrBundle,
    describeSbrBundle,
    commitSbrBundle,
    enrichGamesWithSbrOdds,
    resetSbrCaches
  });
});
