// @ts-check
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    let archiveAnalytics = null;
    try { archiveAnalytics = require("./archive-analytics.js"); } catch (_) { archiveAnalytics = null; }
    let backtestReport = null;
    try { backtestReport = require("./backtest-report.js"); } catch (_) { backtestReport = null; }
    let statsUtils = null;
    try { statsUtils = require("./stats-utils.js"); } catch (_) { statsUtils = null; }
    module.exports = factory(require("./quant-engine.js"), archiveAnalytics, backtestReport, statsUtils);
  } else {
    root.EspnHistoricalOdds = factory(root.QuantEngine, root.ArchiveAnalytics || null, root.BacktestReport || null, root.StatsUtils || null);
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(QE, AA, BR, _SU) {
  "use strict";
  const SU = _SU || (typeof globalThis !== "undefined" && globalThis.StatsUtils) || (typeof window !== "undefined" && window.StatsUtils) || null;

  function getSharpFeedClient() {
    if (typeof globalThis !== "undefined" && globalThis.SharpFeed) return globalThis.SharpFeed;
    if (typeof window !== "undefined" && window.SharpFeed) return window.SharpFeed;
    if (typeof require === "function") { try { return require("./sharp-feed.js"); } catch (_) {} }
    return null;
  }

  function empiricalDeVig(game, oddsArr) {
    if (!AA || typeof AA.empiricalNoVig !== "function" || typeof AA.getActiveProfile !== "function") return null;
    try {
      const profile = AA.getActiveProfile();
      if (!profile) return null;
      const books = Array.isArray(game?.allOdds) ? game.allOdds : [];
      const book = game?.bookName || (books[0] && (books[0].providerName || books[0].book)) || "";
      const res = AA.empiricalNoVig(oddsArr, profile, { book, sport: game?.sport, league: game?.league });
      return res && res.source !== "fallback" && Array.isArray(res.probs) ? res : null;
    } catch (_) { return null; }
  }

  const {
    LruMap, clamp, clampProb, safeLogit, normalCdfPrecise, impliedProb, noVigMultiWay, noVigTwoWay, blendLogitProbability, marketAnchoredBlend,
    expectedValue, kellyFraction, decimalFromAmerican, getSportHfa, glicko2Step,
    canonicalTeamKey, normalizeTeamKey, canonicalPlayerKey, normalizePlayerStatKey, parseStatNumericValue,
    recordPlayerStatSample, buildTeamAndPropFeatureStore,
    evaluateAllProps, seedRatingsFromGames, runEspnCalibration, isGameConcluded,
    refreshDixonColesModelsAsync, backtestDatasetSignature
  } = QE;

  /** @type {any} */
  let _host = {
    getState: () => ({
      scores: [], props: [], betBetterProps: [], providers: [], futures: [],
      pregameSnapshots: {}, sportCat: "all",
      settings: { bbWeight: 0.15, kellyMult: 0.25, minEdge: 0 },
      dataSettings: { maxConcurrency: 6, requestTimeoutMs: 12000, corsProxyUrl: "" }
    }),
    SPORT_CONFIG: {},
    ALL_ESPN_LEAGUES: [],
    KNOWN_ESPN_ATHLETE_IDS: {},
    SPORT_PYTH_EXP: { baseball: 1.83, hockey: 2.05, basketball: 13.91, football: 2.37, soccer: 1.35 },
    log: () => {},
    setProgress: () => {},
    renderProviderSyncBadge: () => {},
    saveDataCache: () => {},
    renderAll: () => {},
    dedupeGamesList: (list = []) => list,
    yyyymmddOffset: (d = 0) => {
      const dt = new Date(Date.now() + d * 86400000);
      return `${dt.getFullYear()}${String(dt.getMonth() + 1).padStart(2, "0")}${String(dt.getDate()).padStart(2, "0")}`;
    },
    parseOddsSortable: (v) => {
      if (v === null || v === undefined || v === "") return NaN;
      if (typeof v === "string" && /\b(EVEN|PK)\b/i.test(v)) return 100;
      const n = Number(String(v).trim().replace(/^\+/, ""));
      return (Number.isFinite(n) && n !== 0) ? n : NaN;
    }
  };

  /** @type {any} */
  const state = new Proxy({}, {
    get(_, prop) { return _host.getState()[prop]; },
    set(_, prop, val) { _host.getState()[prop] = val; return true; }
  });
  const ratingStore = QE.ratingStore;
  const SPORT_CONFIG = new Proxy({}, { get(_, p) { return _host.SPORT_CONFIG[p]; } });
  const KNOWN_ESPN_ATHLETE_IDS = new Proxy({}, { get(_, p) { return _host.KNOWN_ESPN_ATHLETE_IDS[p]; } });
  const SPORT_PYTH_EXP = new Proxy({}, { get(_, p) { return _host.SPORT_PYTH_EXP[p]; } });

  function logTerminal(tag, msg, level = "info") { _host.log(tag, msg, level); }
  function setTerminalProgress(pct, label, active) { _host.setProgress(pct, label, active); }
  function renderProviderSyncBadge() { _host.renderProviderSyncBadge(); }
  function saveDataCache() { _host.saveDataCache(); }
  function renderAll() { _host.renderAll(); }
  function dedupeGamesList(list) { return _host.dedupeGamesList(list); }
  function yyyymmddOffset(d) { return _host.yyyymmddOffset(d); }
  function parseOddsSortable(v) { return _host.parseOddsSortable(v); }

  function configure(opts = {}) {
    if (opts && typeof opts === "object") _host = { ..._host, ...opts };
  }

  /* ───────────────────────────────────────────────────────────────
   * 5. ESPN API FETCHERS (SCOREBOARD TODAY/YESTERDAY, BOX SCORE, ATHLETE STATS & GAMELOG)
   * ─────────────────────────────────────────────────────────────── */
  const inflightJsonRequests = new Map();
  const shortJsonCache = new LruMap(600);
  const SHORT_CACHE_TTL_MS = 30000;
  const requestLimiter = { active: 0, peak: 0, maxQueue: 0, started: 0, queue: [] };
  function getRequestConcurrencyLimit() {
    const n = Math.floor(Number(state.dataSettings && state.dataSettings.maxConcurrency) || 12);
    return Math.max(2, Math.min(12, n));
  }
  function pumpRequestQueue() {
    while (requestLimiter.queue.length && requestLimiter.active < getRequestConcurrencyLimit()) {
      const next = requestLimiter.queue.shift();
      next();
    }
  }
  function runWithRequestSlot(task) {
    return new Promise((resolve, reject) => {
      const start = () => {
        requestLimiter.active += 1;
        requestLimiter.started += 1;
        if (requestLimiter.active > requestLimiter.peak) requestLimiter.peak = requestLimiter.active;
        let p;
        try { p = Promise.resolve(task()); } catch (err) { p = Promise.reject(err); }
        p.then(
          (value) => { requestLimiter.active -= 1; pumpRequestQueue(); resolve(value); },
          (err) => { requestLimiter.active -= 1; pumpRequestQueue(); reject(err); }
        );
      };
      if (requestLimiter.active < getRequestConcurrencyLimit() && !requestLimiter.queue.length) start();
      else {
        requestLimiter.queue.push(start);
        if (requestLimiter.queue.length > requestLimiter.maxQueue) requestLimiter.maxQueue = requestLimiter.queue.length;
        pumpRequestQueue();
      }
    });
  }
  function getRequestLimiterStats() {
    return {
      limit: getRequestConcurrencyLimit(), active: requestLimiter.active, queued: requestLimiter.queue.length,
      maxQueue: requestLimiter.maxQueue, peak: requestLimiter.peak, requests: requestLimiter.started
    };
  }
  function resetRequestLimiterStats() {
    requestLimiter.peak = requestLimiter.active;
    requestLimiter.maxQueue = requestLimiter.queue.length;
    requestLimiter.started = 0;
  }
  function resolveCacheTtlForUrl(url, fallbackTtlMs) {
    if (SU && typeof SU.resolveCacheTtlForUrl === "function") return SU.resolveCacheTtlForUrl(url, fallbackTtlMs, state.dataSettings, SHORT_CACHE_TTL_MS);
    // Standalone fallback when stats-utils.js is not loaded in the sandbox.
    if (Number.isFinite(fallbackTtlMs) && fallbackTtlMs !== SHORT_CACHE_TTL_MS) return fallbackTtlMs;
    const u = String(url || "").toLowerCase();
    const ttlMin = Number(state.dataSettings && state.dataSettings.cacheTtlMin);
    const slowTtl = Number.isFinite(ttlMin) && ttlMin > 0 ? Math.min(1800000, ttlMin * 60000) : 1800000;
    if (/\/injuries|\/standings|\/teams/.test(u)) return slowTtl;
    if (/\/gamelog|\/athlete|\/roster/.test(u)) return 600000;
    if (/\/odds|prizepicks|betbetter/.test(u)) return 90000;
    if (/\/scoreboard|\/summary/.test(u)) return 25000;
    return fallbackTtlMs || SHORT_CACHE_TTL_MS;
  }

  const endpointCircuits = new Map();
  function endpointKeyForUrl(url) {
    try {
      const u = new URL(url);
      const p = u.pathname || "/";
      const m = p.match(/^(\/apis\/[^/]+\/[^/]+\/sports\/[^/]+\/[^/]+)/)
        || p.match(/^(\/v2\/sports\/[^/]+\/leagues\/[^/]+)/)
        || p.match(/^(\/[^/]+\/[^/]+)/);
      return `${u.origin}${m ? m[1] : p}`;
    } catch (_) { return String(url || "").split("?")[0]; }
  }
  function parseRetryAfterMs(raw) {
    if (raw === null || raw === undefined || raw === "") return null;
    const s = String(raw).trim();
    if (/^\d+(\.\d+)?$/.test(s)) return Math.max(0, Number(s) * 1000);
    const ts = Date.parse(s);
    return Number.isFinite(ts) ? Math.max(0, ts - Date.now()) : null;
  }
  function getRateLimitSettings() {
    const ds = state.dataSettings || {};
    const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : d; };
    return {
      baseMs: num(ds.rateLimitBaseMs, 500),
      maxMs: Math.max(1, num(ds.rateLimitMaxMs, 30000)),
      openAfter: Math.max(1, Math.floor(num(ds.circuitOpenAfter, 3))),
      cooldownMs: num(ds.circuitCooldownMs, 15000)
    };
  }
  function getEndpointCircuit(url) {
    const key = endpointKeyForUrl(url);
    let c = endpointCircuits.get(key);
    if (!c) { c = { failures: 0, nextAllowedAt: 0, openUntil: 0, lastDelayMs: 0 }; endpointCircuits.set(key, c); }
    return c;
  }
  function resetRateLimitState() { endpointCircuits.clear(); }
  function getRateLimitStats() {
    return [...endpointCircuits.entries()].map(([endpoint, s]) => ({
      endpoint, failures: s.failures, nextAllowedAt: s.nextAllowedAt, openUntil: s.openUntil, lastDelayMs: s.lastDelayMs
    }));
  }
  function sleepMs(ms) { return new Promise(resolve => setTimeout(resolve, Math.max(0, ms))); }

  function espnSiteFallbackUrl(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === "https:" && parsed.hostname.toLowerCase() === "site.api.espn.com") {
        parsed.hostname = "site.web.api.espn.com";
        return parsed.toString();
      }
    } catch (_) {}
    return "";
  }

  async function fetchJsonWithTimeout(url, timeoutMs = Number(state.dataSettings?.requestTimeoutMs) || 8000, useCache = true) {
    const cacheTtlMs = resolveCacheTtlForUrl(url, SHORT_CACHE_TTL_MS);
    if (useCache && shortJsonCache.has(url)) {
      const cached = shortJsonCache.get(url);
      if (Date.now() - cached.ts < cacheTtlMs) return cached.data;
      shortJsonCache.delete(url);
    }
    if (inflightJsonRequests.has(url)) return inflightJsonRequests.get(url);

    const p = (async () => {
      logTerminal("REQ", `GET ${url}`);
      let lastErr = null;
      const circuit = getEndpointCircuit(url);
      try {
        for (let attempt = 0; attempt < 2; attempt++) {
          let retryDelayMs = null;
          const waitUntil = Math.max(circuit.nextAllowedAt || 0, circuit.openUntil || 0);
          if (waitUntil > Date.now()) await sleepMs(waitUntil - Date.now());
          if (circuit.openUntil && circuit.openUntil <= Date.now()) circuit.openUntil = 0;
          try {
            return await runWithRequestSlot(async () => {
              const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort("timeout"), timeoutMs);
              try {
                if (!isValidHttpUrl(url)) throw new Error("Invalid URL scheme");
                const rawProxy = String(state.dataSettings?.corsProxyUrl || "").trim();
                const proxy = (rawProxy && isValidHttpUrl(rawProxy)) ? rawProxy : "";
                const fbUrl = espnSiteFallbackUrl(url);
                let res = null;
                let netErr = null;
                try {
                  res = await fetch(url, { signal: ctrl.signal });
                } catch (err) {
                  if (err?.name === "AbortError") throw err;
                  netErr = err;
                }
                if (!res && proxy && !url.startsWith(proxy)) {
                  try {
                    res = await fetch(`${proxy}${encodeURIComponent(url)}`, { signal: ctrl.signal });
                  } catch (err) {
                    if (err?.name === "AbortError") throw err;
                    netErr = err;
                  }
                }
                if (res && (res.status === 403 || res.status === 429) && proxy && !url.startsWith(proxy)) {
                  try {
                    res = await fetch(`${proxy}${encodeURIComponent(url)}`, { signal: ctrl.signal });
                  } catch (err) {
                    if (err?.name === "AbortError") throw err;
                    netErr = err;
                    res = null;
                  }
                }
                // Client-side fallback: site.api may be blocked by Akamai/CORS.
                // site.web.api serves the same ESPN JSON payloads for most paths.
                if (fbUrl && (!res || res.status === 403)) {
                  try {
                    const fbRes = await fetch(fbUrl, { signal: ctrl.signal });
                    if (fbRes && fbRes.ok) res = fbRes;
                  } catch (err) {
                    if (err?.name === "AbortError") throw err;
                  }
                }
                if (!res) throw netErr || new Error("Fetch failed");
                if (!res.ok) {
                  const ra = res.headers.get("Retry-After");
                  /** @type {any} */
                  const err = new Error(res.status === 429 && ra ? `Rate limited (retry in ${ra}s)` : `HTTP ${res.status}`);
                  err.httpStatus = res.status;
                  err.retryAfter = ra;
                  throw err;
                }
                const json = await res.json();
                circuit.failures = 0; circuit.nextAllowedAt = 0; circuit.openUntil = 0; circuit.lastDelayMs = 0;
                if (shortJsonCache.size >= 250) {
                  const oldestKey = shortJsonCache.keys().next().value;
                  if (oldestKey !== undefined) shortJsonCache.delete(oldestKey);
                }
                shortJsonCache.set(url, { ts: Date.now(), data: json });
                logTerminal("RES", `200 OK · ${url.split("?")[0].split("/").slice(-3).join("/")}`);
                return json;
              } finally {
                clearTimeout(timer);
              }
            });
          } catch (err) {
            if (err && err.name === "AbortError") throw err;
            lastErr = err;
            const msg = String(err?.message || "");
            const status = Number(err?.httpStatus) || 0;
            if (status === 429 || status === 503) {
              const rl = getRateLimitSettings();
              circuit.failures += 1;
              const raMs = parseRetryAfterMs(err?.retryAfter);
              const expMs = Math.min(rl.maxMs, rl.baseMs * Math.pow(2, Math.max(0, circuit.failures - 1)));
              const baseDelay = raMs !== null ? Math.min(rl.maxMs, raMs) : expMs;
              const jitter = Math.floor(baseDelay * 0.2 * Math.random());
              const delay = Math.min(rl.maxMs, Math.max(0, baseDelay + jitter));
              circuit.lastDelayMs = delay;
              circuit.nextAllowedAt = Date.now() + delay;
              if (circuit.failures >= rl.openAfter) circuit.openUntil = Date.now() + rl.cooldownMs;
              logTerminal("WARN", `Rate limit ${status} on ${endpointKeyForUrl(url)}; backoff ${delay}ms (${circuit.failures} failures).`, "warn");
              retryDelayMs = delay;
            } else if (attempt === 0 && status >= 500) {
              retryDelayMs = 450 + Math.floor(90 * Math.random());
            } else {
              const isCorsOrNet = err?.name === "TypeError" || /Failed to fetch|NetworkError|Load failed/i.test(msg);
              const hasProxy = Boolean(String(state.dataSettings?.corsProxyUrl || "").trim());
              if (attempt === 0 && !/HTTP 4\d\d/.test(msg) && (!isCorsOrNet || hasProxy)) retryDelayMs = 400;
            }
            if (retryDelayMs !== null) {
              await sleepMs(retryDelayMs);
              continue;
            }
            throw err;
          }
        }
        throw lastErr || new Error("Fetch failed");
      } finally {
        inflightJsonRequests.delete(url);
      }
    })();
    inflightJsonRequests.set(url, p);
    return p;
  }

  // ESPN Common v3 loader retry: 2 retries with exponential backoff (500ms,
  // 1500ms) on transient timeouts, HTTP 429 and 5xx. On the final failure log
  // the exact URL and league slug so the broken shard is easy to find.
  const ESPN_COMMON_RETRY_DELAYS_MS = Object.freeze([500, 1500]);
  async function fetchJsonWithRetry(url, timeoutMs = Number(state.dataSettings?.requestTimeoutMs) || 8000, options = {}) {
    const retries = Number.isFinite(Number(options.retries)) ? Math.max(0, Math.min(4, Math.floor(Number(options.retries)))) : 2;
    const delays = Array.isArray(options.delays) && options.delays.length ? options.delays : ESPN_COMMON_RETRY_DELAYS_MS;
    const label = String(options.label || "");
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await fetchJsonWithTimeout(url, timeoutMs, false);
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || "");
        const status = Number(err?.httpStatus) || 0;
        const transient = err?.name === "AbortError" || /timeout|timed out|aborted|Failed to fetch|NetworkError|Load failed/i.test(msg) || status === 429 || status >= 500;
        if (!transient || attempt >= retries) break;
        await sleepMs(delays[Math.min(attempt, delays.length - 1)]);
      }
    }
    let slug = "";
    try {
      const u = new URL(url);
      const m = u.pathname.match(/\/sports\/([^/]+)\/([^/]+)/);
      slug = m ? `${m[1]}/${m[2]}` : u.hostname;
    } catch (_) {}
    logTerminal("WARN", `ESPN Common v3 request failed${label ? ` (${label})` : ""}: ${url}${slug ? ` [${slug}]` : ""} — ${String(lastErr?.message || lastErr)}`, "warn");
    throw lastErr;
  }

  async function mapWithConcurrency(items, concurrency, fn) {
    const arr = Array.isArray(items) ? items : [];
    if (!arr.length) return [];
    const results = new Array(arr.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, arr.length) }, async () => {
      while (cursor < arr.length) {
        const idx = cursor++;
        results[idx] = await fn(arr[idx], idx);
      }
    });
    await Promise.all(workers);
    return results;
  }

  async function fetchEspnPaginated(buildUrlFn, maxPages = ESPN_PAGE_LIMIT, timeoutMs = 6500, concurrency = 4, strict = false) {
    const firstJson = await fetchJsonWithTimeout(buildUrlFn(1), timeoutMs);
    const firstItems = Array.isArray(firstJson?.items) ? firstJson.items : [];
    const pageCount = Math.min(maxPages, Math.max(1, Number(firstJson?.pageCount || 1)));
    if (pageCount <= 1 || !firstItems.length) {
      return { firstJson, items: firstItems, pageCount };
    }
    const pages = [];
    for (let p = 2; p <= pageCount; p++) pages.push(p);
    const restJsons = await mapWithConcurrency(pages, concurrency, (pg) =>
      strict ? fetchJsonWithTimeout(buildUrlFn(pg), timeoutMs) : fetchJsonWithTimeout(buildUrlFn(pg), timeoutMs).catch(() => null)
    );
    const allItems = [...firstItems];
    for (const j of restJsons) {
      if (Array.isArray(j?.items)) allItems.push(...j.items);
    }
    return { firstJson, items: allItems, pageCount };
  }

  const ESPN_PAGE_LIMIT = 50;
  const ESPN_CORE_PER_PAGE = 100;
  const ESPN_PROP_PER_PAGE = 1000;
  const ESPN_SCOREBOARD_LIMIT = 200;
  // ESPN returns 400/404/500 or a browser CORS error for these known-dead feeds.
  // Skip them up front so syncs do not spam the console; real failures still log.
  const ESPN_NO_FEED_SPORTS = Object.freeze(["esports", "boxing", "tennis", "golf", "racing", "mma"]);
  const ESPN_NO_PROVIDER_SPORTS = Object.freeze(["esports", "boxing", "golf", "racing"]);
  const ESPN_NO_ODDS_SPORTS = Object.freeze(["esports", "boxing"]);
  const ESPN_NO_FUTURES_SPORTS = Object.freeze(["esports", "boxing"]);
  const ESPN_NO_STATS_LEAGUES = Object.freeze(["wnba", "mens-college-basketball", "womens-college-basketball", "mlb", "pga"]);
  // Benign HTTP 404 PropBets skips (for example event 401893001) are cached
  // for 1 hour per (event, book) so they are not re-fetched or logged as WARN
  // on every sync.
  const ESPN_PROP_MISS_TTL_MS = 60 * 60 * 1000;
  const espnPropMissCache = new Map();
  const toFeedSport = (value) => String(value || "").toLowerCase();
  const isEspnFeedlessSport = (value) => ESPN_NO_FEED_SPORTS.includes(toFeedSport(value));
  const isEspnEsports = (cfg) => toFeedSport(cfg?.sportCat) === "esports" || toFeedSport(cfg?.sport) === "esports" || toFeedSport(cfg?.league) === "lol";

  async function fetchEspnProviders(sportCat, cfg, options = {}) {
    const wantResult = Boolean(options && options.result === true);
    if (ESPN_NO_PROVIDER_SPORTS.includes(toFeedSport(sportCat)) || ESPN_NO_PROVIDER_SPORTS.includes(toFeedSport(cfg?.sport))) {
      return wantResult ? { ok: true, data: [] } : [];
    }
    try {
      const { items } = await fetchEspnPaginated(
        (pg) => `https://sports.core.api.espn.com/v2/sports/${cfg.sport}/leagues/${cfg.league}/providers?limit=${ESPN_CORE_PER_PAGE}&page=${pg}`,
        ESPN_PAGE_LIMIT, 6000, 4, true
      );
      const resolvedList = await mapWithConcurrency(items, 8, (it) => resolveProviderRef(it));
      const out = [];
      for (let i = 0; i < items.length; i++) {
        const it = items[i], resolved = resolvedList[i];
        const id = String(resolved?.id || it.id || it.$ref?.split("/").pop()?.split("?")[0] || "");
        const name = resolved?.name || resolved?.displayName || it.name || it.displayName || "";
        if (id && name) out.push({ id, name, sport: sportCat, league: cfg.label });
      }
      if (out.length) logTerminal("PARSE", `${cfg.label} Core v2 Providers: ${out.length} books loaded.`);
      return wantResult ? { ok: true, data: out } : out;
    } catch (err) {
      logTerminal("WARN", `${cfg.label} Providers (${err.message}).`, "warn");
      return wantResult ? { ok: false, data: [] } : [];
    }
  }

  function resolveHomeSpreadFromEspnOdds(oddsObj, homeAbbr = "", awayAbbr = "", homeMl = NaN, awayMl = NaN, fallbackSpread = NaN, sportCat = "") {
    const sc = String(sportCat || "").toLowerCase();
    const maxValidSpread = sc === "soccer" ? 4.5 : (/^(hockey|baseball)$/.test(sc) ? 5.5 : 45);
    const spreadRaw = oddsObj?.spread;
    let spreadVal = (spreadRaw === null || spreadRaw === undefined || spreadRaw === "") ? NaN : Number(spreadRaw);
    const hAbbr = String(homeAbbr || "").toUpperCase();
    const aAbbr = String(awayAbbr || "").toUpperCase();
    if (typeof oddsObj?.details === "string") {
      if (/\bPK\b|EVEN/i.test(oddsObj.details)) return 0;
      const m = oddsObj.details.match(/([A-Z0-9]+)\s+([+-]?\d+(?:\.\d+)?)/i);
      if (m) {
        const team = m[1].toUpperCase(), signed = parseFloat(m[2]);
        // Guard against moneyline strings like "ARS +120" or "MCI -140" being parsed as spreads
        if (Number.isFinite(signed) && Math.abs(signed) <= maxValidSpread) {
          if (signed < 0) {
            if (team === hAbbr) return signed;
            if (team === aAbbr) return Math.abs(signed);
          } else if (signed > 0) {
            if (team === hAbbr) return signed;
            if (team === aAbbr) return -signed;
          }
        }
      }
    }
    if (Number.isFinite(spreadVal) && Math.abs(spreadVal) <= maxValidSpread) {
      if (oddsObj?.homeTeamOdds?.favorite === true && spreadVal > 0) return -spreadVal;
      if (oddsObj?.awayTeamOdds?.favorite === true && spreadVal < 0) return Math.abs(spreadVal);
      return spreadVal;
    }
    const nestedRaw = oddsObj?.pointSpread?.home?.close?.line ?? oddsObj?.pointSpread?.home?.open?.line;
    const nestedLine = (nestedRaw === null || nestedRaw === undefined || String(nestedRaw).trim() === "") ? NaN : Number(String(nestedRaw).trim().replace(/^\+/, ""));
    if (Number.isFinite(nestedLine) && Math.abs(nestedLine) <= maxValidSpread) return nestedLine;
    if (Number.isFinite(fallbackSpread) && Math.abs(fallbackSpread) <= maxValidSpread) return fallbackSpread;
    return null;
  }

  const espnRefCache = new LruMap(4000);
  const espnRefInflight = new Map();
  const REF_CACHE_TTL_MS = 10 * 60 * 1000;
  const providerDetailCache = new Map();
  const providerDetailInflight = new Map();
  function toHttpsUrl(u = "") { return String(u || "").replace(/^http:\/\//i, "https://"); }
  function isValidHttpUrl(u = "") {
    try { const p = new URL(String(u)); return p.protocol === "https:" || p.protocol === "http:"; } catch (_) { return false; }
  }
  function providerRefId(refObj) {
    const raw = typeof refObj === "string" ? refObj : (refObj?.$ref || "");
    const m = String(raw).match(/\/providers\/(\d+)(?:\?|$)/);
    return String(refObj?.id || (m ? m[1] : "")).trim();
  }
  async function resolveProviderRef(refObj, timeoutMs = 5000) {
    if (!refObj) return null;
    if (!refObj.$ref || refObj.name || refObj.displayName) return resolveEspnRef(refObj, timeoutMs);
    const id = providerRefId(refObj);
    if (!id) return resolveEspnRef(refObj, timeoutMs);
    if (providerDetailCache.has(id)) return providerDetailCache.get(id);
    if (providerDetailInflight.has(id)) return providerDetailInflight.get(id);
    const pending = resolveEspnRef(refObj, timeoutMs)
      .then(data => {
        if (data && (data.name || data.displayName)) providerDetailCache.set(id, data);
        return data;
      })
      .finally(() => { providerDetailInflight.delete(id); });
    providerDetailInflight.set(id, pending);
    return pending;
  }
  async function resolveEspnRef(refObj, timeoutMs = 5000) {
    if (!refObj) return null;
    const keys = Object.keys(refObj);
    if (!refObj.$ref || keys.length > 1) {
      if (refObj.displayName || refObj.shortName || refObj.name || refObj.provider || refObj.propType || refObj.currentTarget !== undefined) return refObj;
    }
    const rawUrl = refObj.$ref ? toHttpsUrl(refObj.$ref) : "";
    if (!rawUrl || !isValidHttpUrl(rawUrl)) return refObj;
    if (espnRefCache.has(rawUrl)) {
      const hit = espnRefCache.get(rawUrl);
      if (hit && (Date.now() - hit.ts) < REF_CACHE_TTL_MS) return hit.data;
    }
    if (espnRefInflight.has(rawUrl)) return espnRefInflight.get(rawUrl);
    const pending = fetchJsonWithTimeout(rawUrl, timeoutMs)
      .then(data => { espnRefCache.set(rawUrl, { ts: Date.now(), data }); return data; })
      .catch(() => null)
      .finally(() => { espnRefInflight.delete(rawUrl); });
    espnRefInflight.set(rawUrl, pending);
    return pending;
  }

  function parseDrawAmerican(raw) {
    if (raw && typeof raw === "object") {
      return parseDrawAmerican(raw.american ?? raw.odds ?? raw.value ?? raw.decimal);
    }
    if (raw === null || raw === undefined || raw === "") return NaN;
    const n = Number(String(raw).trim().replace(/^\+/, ""));
    if (!Number.isFinite(n) || n === 0) return NaN;
    if (Math.abs(n) >= 100) return n;
    if (n > 1.01 && n < 20) return n >= 2 ? Math.round((n - 1) * 100) : Math.round(-100 / (n - 1));
    return NaN;
  }
  function extractEspnMlOdds(o, side) {
    if (!o) return NaN;
    if (side === "draw") {
      // Prefer explicit close/open draw prices; fall back to current draw moneyline.
      const closeRaw = o.close?.draw ?? o.moneyline?.draw?.close ?? o.drawOdds?.close;
      if (closeRaw !== undefined && closeRaw !== null) {
        const v = parseDrawAmerican(closeRaw);
        if (Number.isFinite(v)) return v;
      }
      const curRaw = o.drawOdds?.moneyLine ?? o.drawOdds?.current?.moneyLine?.american ?? o.moneyline?.draw?.close?.odds ?? o.moneyline?.draw?.open?.odds;
      return parseOddsSortable(curRaw);
    }
    const teamObj = side === "home" ? o.homeTeamOdds : o.awayTeamOdds;
    const raw = teamObj?.moneyLine ?? teamObj?.current?.moneyLine?.american ?? o.moneyline?.[side]?.close?.odds ?? o.moneyline?.[side]?.open?.odds;
    return parseOddsSortable(raw);
  }
  function extractEspnDrawOpenOdds(o) {
    if (!o) return NaN;
    const raw = o.open?.draw ?? o.moneyline?.draw?.open;
    return parseDrawAmerican(raw);
  }

  function parseProviderQuoteAt(o) {
    if (!o || typeof o !== "object") return null;
    const raw = o.sourceQuoteAt ?? o.lastUpdated ?? o.updatedAt ?? o.quoteTs ??
      o.provider?.sourceQuoteAt ?? o.provider?.lastUpdated ?? o.provider?.updatedAt;
    if (raw === null || raw === undefined || raw === "") return null;
    let ms = NaN;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      ms = raw < 1e12 ? raw * 1000 : raw;
    } else {
      let s = String(raw).trim();
      if (/^\d{10,13}$/.test(s)) {
        const n = Number(s);
        ms = n < 1e12 ? n * 1000 : n;
      } else {
        // Provider ISO strings without a timezone are UTC, never local time.
        if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(s)) s = `${s.replace(" ", "T")}Z`;
        ms = Date.parse(s);
      }
    }
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  async function fetchEspnEventOdds(game, cfg, options = {}) {
    const emitMeta = (meta) => {
      if (options && typeof options.onMeta === "function") {
        try { options.onMeta(meta); } catch (_) {}
      }
    };
    try {
      if (ESPN_NO_ODDS_SPORTS.includes(toFeedSport(cfg?.sport)) || ESPN_NO_ODDS_SPORTS.includes(toFeedSport(game?.sport))) {
        emitMeta({ rawCount: 0, parsedCount: 0, failed: false });
        return [];
      }
      const evId = game.espnEventId || game.id;
      const compId = game.espnCompId || evId;
      const { items: allItems } = await fetchEspnPaginated(
        (pg) => `https://sports.core.api.espn.com/v2/sports/${cfg.sport}/leagues/${cfg.league}/events/${evId}/competitions/${compId}/odds?limit=${ESPN_CORE_PER_PAGE}&page=${pg}`,
        ESPN_PAGE_LIMIT, 6000, 4
      );
      const parsed = await mapWithConcurrency(allItems, 8, async (rawItem) => {
        const o = (rawItem.$ref && !rawItem.provider) ? (await resolveEspnRef(rawItem) || rawItem) : rawItem;
        const provObj = await resolveProviderRef(o.provider);
        const pid = String(provObj?.id || o.provider?.id || o.provider?.$ref?.split("/").pop()?.split("?")[0] || "");
        const pname = provObj?.name || provObj?.displayName || o.provider?.name || (pid === "58" ? "ESPN BET" : pid === "100" ? "Caesars" : `Book #${pid || "?"}`);
        const openHomeMl = parseOddsSortable(o.moneyline?.home?.open?.odds ?? o.homeTeamOdds?.open?.moneyLine?.american);
        const openAwayMl = parseOddsSortable(o.moneyline?.away?.open?.odds ?? o.awayTeamOdds?.open?.moneyLine?.american);
        const explicitCloseHomeMl = parseOddsSortable(o.moneyline?.home?.close?.odds ?? o.homeTeamOdds?.close?.moneyLine?.american);
        const explicitCloseAwayMl = parseOddsSortable(o.moneyline?.away?.close?.odds ?? o.awayTeamOdds?.close?.moneyLine?.american);
        const closeHomeMl = Number.isFinite(explicitCloseHomeMl) ? explicitCloseHomeMl : extractEspnMlOdds(o, "home");
        const closeAwayMl = Number.isFinite(explicitCloseAwayMl) ? explicitCloseAwayMl : extractEspnMlOdds(o, "away");
        const openDrawMl = extractEspnDrawOpenOdds(o);
        const closeDrawMl = extractEspnMlOdds(o, "draw");
        const resolvedSpread = resolveHomeSpreadFromEspnOdds(o, game.home, game.away, o.homeTeamOdds?.moneyLine, o.awayTeamOdds?.moneyLine, game.homeSpread, game.sport);
        const parseLineNum = (v) => {
          if (v === null || v === undefined || v === "") return null;
          if (typeof v === "string" && /\bPK\b/i.test(v)) return 0;
          const n = Number(String(v).trim().replace(/^\+/, ""));
          return Number.isFinite(n) ? n : null;
        };
        const openTotal = parseLineNum(
          o.total?.over?.open?.line ??
          o.total?.over?.open?.alternateDisplayValue ??
          o.total?.open?.line ??
          o.total?.open?.alternateDisplayValue ??
          o.open?.total?.line ??
          o.open?.total?.alternateDisplayValue ??
          o.open?.overUnder
        );
        const nestedCloseTotal = parseLineNum(o.total?.over?.close?.line ?? o.total?.over?.close?.alternateDisplayValue ?? o.close?.overUnder);
        const resolvedTotal = parseLineNum(o.overUnder) ?? nestedCloseTotal ?? openTotal ?? game.overUnder;
        const openSpread = parseLineNum(
          o.pointSpread?.home?.open?.line ??
          o.pointSpread?.home?.open?.alternateDisplayValue ??
          o.homeTeamOdds?.open?.pointSpread?.line ??
          o.homeTeamOdds?.open?.pointSpread?.alternateDisplayValue ??
          o.open?.spread ??
          o.open?.pointSpread?.home?.line ??
          o.open?.pointSpread?.home?.alternateDisplayValue
        );
        const closeSpread = parseLineNum(
          o.pointSpread?.home?.close?.line ??
          o.pointSpread?.home?.close?.alternateDisplayValue ??
          o.homeTeamOdds?.close?.pointSpread?.line ??
          o.homeTeamOdds?.close?.pointSpread?.alternateDisplayValue ??
          o.close?.spread
        ) ?? resolvedSpread;
        const closeTotal = nestedCloseTotal ?? resolvedTotal;
        return {
          providerId: pid,
          providerName: pname,
          sourceQuoteAt: parseProviderQuoteAt(o),
          details: o.details || "",
          spread: resolvedSpread,
          overUnder: resolvedTotal,
          homeMl: Number.isFinite(closeHomeMl) ? closeHomeMl : null,
          awayMl: Number.isFinite(closeAwayMl) ? closeAwayMl : null,
          openHomeMl: Number.isFinite(openHomeMl) ? openHomeMl : null,
          openAwayMl: Number.isFinite(openAwayMl) ? openAwayMl : null,
          closeHomeMl: Number.isFinite(explicitCloseHomeMl) ? explicitCloseHomeMl : (Number.isFinite(closeHomeMl) ? closeHomeMl : null),
          closeAwayMl: Number.isFinite(explicitCloseAwayMl) ? explicitCloseAwayMl : (Number.isFinite(closeAwayMl) ? closeAwayMl : null),
          openSpread,
          closeSpread,
          openTotal,
          closeTotal,
          drawMl: Number.isFinite(closeDrawMl) ? closeDrawMl : null,
          openDrawMl: Number.isFinite(openDrawMl) ? openDrawMl : null,
          closeDrawMl: Number.isFinite(closeDrawMl) ? closeDrawMl : null,
          homeSpreadOdds: (() => { const v = parseOddsSortable(o.homeTeamOdds?.spreadOdds ?? o.pointSpread?.home?.close?.odds ?? o.pointSpread?.home?.open?.odds); return Number.isFinite(v) ? v : null; })(),
          awaySpreadOdds: (() => { const v = parseOddsSortable(o.awayTeamOdds?.spreadOdds ?? o.pointSpread?.away?.close?.odds ?? o.pointSpread?.away?.open?.odds); return Number.isFinite(v) ? v : null; })(),
          hasPropBets: Boolean(o.propBets)
        };
      });
      if (parsed.length) {
        logTerminal("PARSE", `Core v2 Odds ${game.away}@${game.home}: ${parsed.length} sportsbook lines.`);
      }
      emitMeta({ rawCount: allItems.length, parsedCount: parsed.length, failed: false });
      return parsed;
    } catch (err) {
      logTerminal("WARN", `Core v2 Odds ${game.id} skipped (${err.message}).`, "warn");
      emitMeta({ rawCount: 0, parsedCount: 0, failed: true });
      if (options && typeof options.onError === "function") {
        try { options.onError(err, game); } catch (_) {}
      }
      return [];
    }
  }

  const PROP_PROVIDER_NAMES = { "100": "DraftKings", "58": "ESPN BET", "41": "SugarHouse", "47": "MGM", "46": "Caesars Sportsbook (NJ)" };
  function americanFromDecimal(dec) {
    const d = Number(dec);
    if (!Number.isFinite(d) || d <= 1.01) return NaN;
    return d >= 2.0 ? Math.round((d - 1) * 100) : Math.round(-100 / (d - 1));
  }
  function parseFlexiblePropOdds(raw) {
    if (raw === null || raw === undefined || raw === "") return NaN;
    if (typeof raw === "string") {
      const s = raw.trim();
      if (!s) return NaN;
      if (/\b(EVEN|PK)\b/i.test(s)) return 100;
      const n = Number(s.replace(/^\+/, ""));
      if (Number.isFinite(n) && n !== 0) {
        if (/^[+\-]/.test(s) || Math.abs(n) >= 100) return n;
        if (n > 1.01 && n < 25) return americanFromDecimal(n);
        return NaN;
      }
      const extracted = parseFloat(s.replace(/[^+\-0-9.]/g, ""));
      if (!Number.isFinite(extracted) || extracted === 0) return NaN;
      if (/[+\-]/.test(s) || Math.abs(extracted) >= 100) return extracted;
      return extracted > 1.01 && extracted < 25 ? americanFromDecimal(extracted) : NaN;
    }
    const n = Number(raw);
    if (!Number.isFinite(n) || n === 0) return NaN;
    if (Math.abs(n) >= 100) return n;
    return n > 1.01 && n < 25 ? americanFromDecimal(n) : n;
  }
  function parseEspnPriceNode(node) {
    if (node === null || node === undefined || node === "") return NaN;
    if (typeof node === "number" || typeof node === "string") return parseFlexiblePropOdds(node);
    if (typeof node !== "object") return NaN;
    const decimalCandidates = [
      [node.decimal, node.decimal?.value, node.decimal?.current],
      [node.current?.decimal, node.current?.decimal?.value, node.current?.decimal?.current]
    ];
    const americanCandidates = [node.american?.value, node.american?.current, node.american, node.current?.american?.value, node.current?.american?.current, node.current?.american, node.alternateDisplayValue, node.value, node.displayValue];
    for (const c of americanCandidates) {
      if (c === null || c === undefined || c === "" || typeof c === "object" && c === node) continue;
      const v = parseFlexiblePropOdds(c);
      if (Number.isFinite(v) && v !== 0) return v;
    }
    for (const [a, b] of decimalCandidates) {
      const decRaw = b ?? a;
      if (decRaw === null || decRaw === undefined || decRaw === "") continue;
      const d = Number(typeof decRaw === "object" ? decRaw.value ?? decRaw.decimal : decRaw);
      const v = d > 1.01 ? americanFromDecimal(d) : NaN;
      if (Number.isFinite(v) && v !== 0) return v;
    }
    return NaN;
  }
  function espnPropOutcomes(it) {
    return Array.isArray(it?.outcomes) ? it.outcomes : (Array.isArray(it?.odds?.outcomes) ? it.odds.outcomes : []);
  }
  function hasExplicitPropSideFields(it) {
    if (!it || typeof it !== "object") return false;
    const outcomes = espnPropOutcomes(it);
    const outcomeSide = outcomes.some(o => /over|under/i.test(String(o?.type || o?.name || o?.label || "")));
    return Boolean(outcomeSide || it.odds?.over || it.odds?.under || it.odds?.current?.over || it.odds?.current?.under ||
      it.current?.over || it.current?.under || it.over || it.under ||
      it.overOdds !== undefined || it.underOdds !== undefined);
  }
  function extractExplicitPropOdds(it) {
    const outcomes = espnPropOutcomes(it);
    const overOutcome = outcomes.find(o => /over/i.test(String(o?.type || o?.name || o?.label || "")));
    const underOutcome = outcomes.find(o => /under/i.test(String(o?.type || o?.name || o?.label || "")));
    const overNodes = [it.odds?.over, it.odds?.current?.over, it.current?.over, it.over, overOutcome, it.overOdds];
    const underNodes = [it.odds?.under, it.odds?.current?.under, it.current?.under, it.under, underOutcome, it.underOdds];
    let overOdds = null, underOdds = null;
    for (const node of overNodes) { const v = parseEspnPriceNode(node); if (Number.isFinite(v) && v !== 0) { overOdds = v; break; } }
    for (const node of underNodes) { const v = parseEspnPriceNode(node); if (Number.isFinite(v) && v !== 0) { underOdds = v; break; } }
    return { overOdds, underOdds };
  }
  function extractFlatPropPrice(it) {
    if (!it || typeof it !== "object") return NaN;
    const nodes = [it.odds?.american, it.odds?.current?.american, it.odds?.decimal, it.odds?.current?.decimal, it.american, it.price, it.odds];
    for (const node of nodes) {
      if (node === null || node === undefined || node === "" || node === it.odds && typeof node === "object" && node.over) continue;
      const v = parseEspnPriceNode(node);
      if (Number.isFinite(v) && v !== 0) return v;
    }
    return NaN;
  }
  function extractEspnPropTarget(it) {
    if (!it || typeof it !== "object") return { hasTarget: false, line: NaN, lineDisplay: null, isMilestone: false };
    const tgt = it.currentTarget ?? it.current?.target ?? it.target ?? null;
    let rawVal = null, rawDisp = null;
    if (tgt && typeof tgt === "object") {
      rawVal = tgt.value ?? tgt.displayValue ?? null;
      rawDisp = tgt.displayValue ?? null;
    } else if (tgt !== null && tgt !== undefined) {
      rawVal = tgt;
      rawDisp = typeof tgt === "string" ? tgt : null;
    }
    if (rawVal === null || rawVal === undefined || rawVal === "") {
      rawVal = it.current?.total ?? it.current?.line ?? it.total ?? it.line ?? null;
    }
    const rawStr = String(rawDisp ?? rawVal ?? "").trim();
    const n = parseFloat(rawStr.replace(/[^+\-0-9.]/g, ""));
    if (!Number.isFinite(n)) return { hasTarget: false, line: NaN, lineDisplay: null, isMilestone: false };
    const isMilestone = /\+\s*$/.test(rawStr) && n > 0;
    return {
      hasTarget: true,
      line: isMilestone ? Math.max(0.5, n - 0.5) : n,
      lineDisplay: isMilestone ? `${n}+` : String(n),
      isMilestone
    };
  }
  function isBinaryEspnPropMarket(market = "") {
    return /double[-\s]*double|triple[-\s]*double|first basket|first team to score|first\s+(?:touchdown|goal|fg|field goal|card|run|score)|fg scorer|field goal scorer|anytime|to score|to record/i.test(String(market || ""));
  }
  function espnPropGroupKey(it) {
    if (!it || typeof it !== "object" || hasExplicitPropSideFields(it)) return null;
    const target = extractEspnPropTarget(it);
    if (!target.hasTarget) return null;
    const athRef = it.athlete?.$ref || it.athlete?.id || it.athlete?.displayName || it.athletes?.[0]?.$ref || "";
    const rawPt = it.propType || it.type || it.market;
    const mkt = typeof rawPt === "string" ? rawPt : (rawPt?.$ref || rawPt?.id || rawPt?.name || rawPt?.text || rawPt?.displayName || "");
    const teamRef = it.team?.$ref || it.team?.id || it.team?.displayName || "";
    return `${athRef}|${mkt}|${target.line}|${target.lineDisplay}|${teamRef}`;
  }
  async function parseEspnPropBetDetail(it, game, cfg, pid, providerName, idx, opts = {}) {
    if (!it) return null;
    const underItem = opts && opts.underItem ? opts.underItem : null;
    const athObj = await resolveEspnRef(it.athlete || it.athletes?.[0]);
    const player = athObj?.displayName || athObj?.shortName || athObj?.fullName || it.athlete?.displayName || it.athleteName || "";
    const rawPt = it.propType || it.type || it.market;
    const propTypeObj = (rawPt && typeof rawPt === "object" && rawPt.$ref) ? (await resolveEspnRef(rawPt) || rawPt) : rawPt;
    const market = propTypeObj?.name || propTypeObj?.displayName || propTypeObj?.text || propTypeObj?.description || it.label || it.description || (typeof propTypeObj === "string" ? propTypeObj : "");
    if (!player || !market) return null;
    const target = extractEspnPropTarget(it);
    const binary = !target.hasTarget && isBinaryEspnPropMarket(market);
    if (!target.hasTarget && !binary) return null;
    const line = binary ? 0.5 : target.line;
    const lineDisplay = binary ? "Yes" : target.lineDisplay;
    const explicit = extractExplicitPropOdds(it);
    let overOdds = explicit.overOdds, underOdds = explicit.underOdds;
    const flatOver = extractFlatPropPrice(it);
    if (underItem && !hasExplicitPropSideFields(it)) {
      const flatUnder = extractFlatPropPrice(underItem);
      overOdds = Number.isFinite(flatOver) && flatOver !== 0 ? flatOver : null;
      underOdds = Number.isFinite(flatUnder) && flatUnder !== 0 ? flatUnder : null;
    } else if (overOdds === null && underOdds === null && Number.isFinite(flatOver) && flatOver !== 0) {
      overOdds = flatOver;
    }
    const overOnly = binary || target.isMilestone;
    const teamObj = athObj?.team ? await resolveEspnRef(athObj.team) : null;
    const itemTeamObj = it.team ? await resolveEspnRef(it.team) : null;
    const teamName = teamObj?.displayName || teamObj?.name || itemTeamObj?.displayName || itemTeamObj?.name || it.team?.displayName || "";
    const fallbackQuoteTs = Math.max(0, Number(opts.fallbackQuoteAt) || 0);
    const quoteTs = Math.max(parseProviderQuoteAt(it) || 0, underItem ? (parseProviderQuoteAt(underItem) || 0) : 0, fallbackQuoteTs) || null;

    return {
      id: `espn-prop-${game.id}-${pid}-${it.id || idx}`,
      gameId: game.id,
      startTimestamp: game.startTimestamp || 0,
      date: game.date || "",
      player,
      espnAthleteId: athObj?.id ? String(athObj.id) : null,
      team: teamName,
      matchup: `${game.away} @ ${game.home}`,
      sport: cfg.sport,
      league: String(cfg.label || game.league || cfg.league || "NBA").toUpperCase(),
      market,
      line,
      lineDisplay,
      overOdds,
      underOdds,
      allowedWagerTypes: overOnly ? "over" : "under_or_over",
      sportsbook: providerName,
      isLiveBook: true,
      receivedAt: Date.now(),
      parsedAt: Date.now(),
      sourceQuoteAt: quoteTs,
      quoteTs
    };
  }

  async function fetchEspnPropBets(game, cfg, providerIds = ["100", "58", "41"]) {
    // Only query propBets for sports/leagues where ESPN Core v2 publishes player props
    if (!/^(basketball|football|hockey|baseball)$/.test(String(cfg.sport || ""))) return [];
    if (/college|ncaa/.test(toFeedSport(cfg.league))) return [];
    const pids = Array.isArray(providerIds) ? providerIds : [String(providerIds)];
    const perProvider = await Promise.all(pids.map(async (pid) => {
      const matchedBook = (game.allOdds || []).find(b => String(b.providerId) === String(pid))
        || (state.providers || []).find(p => String(p.id) === String(pid));
      const providerName = matchedBook?.providerName || matchedBook?.name || PROP_PROVIDER_NAMES[pid] || `Book #${pid}`;
      // Pinnacle player props come from the sharp feed; Core v2 PropBets returns HTTP 400 for Pinnacle.
      if (/pinnacle/i.test(String(providerName || "")) || String(pid).toLowerCase() === "pinnacle") {
        logTerminal("CACHE", `Core v2 PropBets ${game.id} skipped: ${providerName} props come from the sharp feed.`);
        return [];
      }
      const eventKey = game.espnEventId || game.id;
      const missKey = `${cfg.sport}|${cfg.league}|${eventKey}|${pid}`;
      const missedAt = espnPropMissCache.get(missKey);
      if (missedAt && Date.now() - missedAt < ESPN_PROP_MISS_TTL_MS) return [];
      try {
        const { firstJson, items, pageCount } = await fetchEspnPaginated(
          (pg) => `https://sports.core.api.espn.com/v2/sports/${cfg.sport}/leagues/${cfg.league}/events/${game.espnEventId || game.id}/competitions/${game.espnCompId || game.espnEventId || game.id}/odds/${pid}/propBets?limit=${ESPN_PROP_PER_PAGE}&page=${pg}&lang=en&region=us`,
          ESPN_PAGE_LIMIT, 7000, 5
        );
        if (!items.length) return [];
        logTerminal("PARSE", `Provider ${pid} (${providerName}): ${firstJson?.count || items.length} propBets (${pageCount}p) for ${game.away}@${game.home}.`);
        const details = await mapWithConcurrency(items, 4, (item) => (item && item.$ref) ? resolveEspnRef(item) : item);
        // Core v2 returns flat-priced props. Over/Under sides are adjacent items with
        // identical athlete, market and target, without a side field: first is Over,
        // second is Under. Group them before parsing so one line keeps both prices.
        const groups = [];
        const byKey = new Map();
        for (let i = 0; i < details.length; i++) {
          const it = details[i];
          if (!it) continue;
          const key = espnPropGroupKey(it);
          if (!key) { groups.push({ items: [it], idx: i }); continue; }
          let grp = byKey.get(key);
          if (!grp || grp.items.length >= 2) {
            grp = { items: [it], idx: i };
            byKey.set(key, grp);
            groups.push(grp);
          } else {
            grp.items.push(it);
          }
        }
        const parsedPage = await mapWithConcurrency(groups, 4, (grp) =>
          parseEspnPropBetDetail(grp.items[0], game, cfg, pid, providerName, grp.idx, { underItem: grp.items[1] || null, fallbackQuoteAt: matchedBook?.sourceQuoteAt ?? matchedBook?.quoteTs ?? null })
        );
        const valid = parsedPage.filter(Boolean);
        // Some feed markets repeat the same binary market for one athlete with
        // different prices. Keep one row per player/market/line/book at the best
        // available price and keep the newest provider timestamp.
        const deduped = new Map();
        const priceScore = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0 ? Number(v) : -Infinity);
        const lineKey = (p) => (p.line !== null && p.line !== undefined && p.line !== "" && Number.isFinite(Number(p.line)) ? Number(p.line) : (p.lineDisplay ?? ""));
        for (const p of valid) {
          const k = `${p.player}|${p.market}|${lineKey(p)}|${p.sportsbook}`;
          const prev = deduped.get(k);
          if (!prev) { deduped.set(k, { ...p }); continue; }
          if (priceScore(p.overOdds) > priceScore(prev.overOdds)) prev.overOdds = p.overOdds;
          if (priceScore(p.underOdds) > priceScore(prev.underOdds)) prev.underOdds = p.underOdds;
          if (priceScore(prev.overOdds) > -Infinity && priceScore(prev.underOdds) > -Infinity) prev.allowedWagerTypes = "under_or_over";
          if ((!prev.lineDisplay || !String(prev.lineDisplay).trim()) && p.lineDisplay) prev.lineDisplay = p.lineDisplay;
          if (p.sourceQuoteAt && (!prev.sourceQuoteAt || p.sourceQuoteAt > prev.sourceQuoteAt)) {
            prev.sourceQuoteAt = p.sourceQuoteAt;
            prev.quoteTs = p.sourceQuoteAt;
          }
        }
        const unique = Array.from(deduped.values());
        if (unique.length) logTerminal("PARSE", `Parsed ${unique.length} propBets for ${game.away}@${game.home} (${providerName}).`);
        return unique;
      } catch (err) {
        if (/HTTP 400\b/.test(String(err?.message || "")) || /HTTP 404\b/.test(String(err?.message || ""))) {
          const nowMs = Date.now();
          if (espnPropMissCache.size >= 1000) espnPropMissCache.clear();
          espnPropMissCache.set(missKey, nowMs);
          // Quiet log: a 404 prop-bet market is benign, not a sync warning.
          logTerminal("CACHE", `Core v2 PropBets ${game.id} (${providerName}) has no prop bets (${String(err?.message || "").match(/HTTP \d+/)?.[0] || "HTTP 404"}); cached skip for 1h.`);
          return [];
        }
        logTerminal("WARN", `Core v2 PropBets ${game.id} (${providerName}) skipped (${err.message}).`, "warn");
        return [];
      }
    }));
    return perProvider.flat().slice(0, 5000);
  }

  async function fetchEspnFutures(sportCat, cfg, options = {}) {
    const wantResult = Boolean(options && options.result === true);
    if (ESPN_NO_FUTURES_SPORTS.includes(toFeedSport(sportCat)) || ESPN_NO_FUTURES_SPORTS.includes(toFeedSport(cfg?.sport))) {
      return wantResult ? { ok: true, data: [] } : [];
    }
    const year = new Date().getFullYear();
    let sawSuccess = false, hadError = false;
    for (const yr of [year, year - 1]) {
      try {
        const { items } = await fetchEspnPaginated(
          (pg) => `https://sports.core.api.espn.com/v2/sports/${cfg.sport}/leagues/${cfg.league}/seasons/${yr}/futures?limit=${ESPN_CORE_PER_PAGE}&page=${pg}`,
          ESPN_PAGE_LIMIT, 6500, 4, true
        );
        sawSuccess = true;
        if (!items.length) continue;
        const parsedMarkets = [];
        await mapWithConcurrency(items.slice(0, 15), 3, async (mktItem) => {
          const mkt = (mktItem.$ref && !mktItem.name) ? (await resolveEspnRef(mktItem) || mktItem) : mktItem;
          const mktName = mkt.name || mkt.displayName || `${cfg.label} Futures`;
          const futuresArr = Array.isArray(mkt.futures) ? mkt.futures : [];
          const bookObj = futuresArr[0] || mkt;
          const provObj = bookObj?.provider ? await resolveEspnRef(bookObj.provider) : null;
          const bookName = provObj?.name || bookObj?.provider?.name || "ESPN BET";
          const entriesRaw = Array.isArray(bookObj?.books) ? bookObj.books : (Array.isArray(mkt.books) ? mkt.books : []);
          const resolvedEntities = await mapWithConcurrency(entriesRaw, 3, (b) => resolveEspnRef(b.team || b.athlete));
          const rawList = [];
          for (let bi = 0; bi < entriesRaw.length; bi++) {
            const b = entriesRaw[bi], entity = resolvedEntities[bi];
            const name = entity?.displayName || entity?.shortDisplayName || entity?.name || b.team?.displayName || b.athlete?.displayName || b.name || "";
            const odds = parseFloat(String(b.value ?? b.americanOdds ?? b.odds ?? "").replace(/[^+\-0-9.]/g, ""));
            if (name && Number.isFinite(odds) && odds !== 0) {
              rawList.push({ name, odds, sportsbook: bookName });
            }
          }
          if (rawList.length) {
            const partialField = rawList.length < entriesRaw.length || rawList.length < 2;
            const nvProbs = partialField ? [] : noVigMultiWay(rawList.map(r => r.odds));
            parsedMarkets.push({
              id: `${sportCat}-${mkt.id || mktName}`,
              sport: sportCat,
              league: cfg.label,
              marketName: mktName,
              partialField,
              entries: rawList.map((r, i) => ({ ...r, rawProb: impliedProb(r.odds), noVigProb: partialField ? null : nvProbs[i] }))
            });
          }
        });
        if (parsedMarkets.length) {
          logTerminal("PARSE", `${cfg.label} Futures (${yr}): ${parsedMarkets.length} markets parsed.`);
          return wantResult ? { ok: true, data: parsedMarkets } : parsedMarkets;
        }
      } catch (_) { hadError = true; }
    }
    if (wantResult) return { ok: sawSuccess && !hadError, data: [] };
    return [];
  }

  function extractEspnScoreNumber(rawScore) {
    if (rawScore === null || rawScore === undefined || rawScore === "") return 0;
    if (typeof rawScore === "number") return Number.isFinite(rawScore) ? rawScore : 0;
    if (typeof rawScore === "object") {
      const cand = rawScore.value ?? rawScore.displayValue ?? rawScore.score;
      const n = Number(cand);
      return Number.isFinite(n) ? n : 0;
    }
    const n = Number(String(rawScore).trim());
    return Number.isFinite(n) ? n : 0;
  }

  function parseEspnGolfTournaments(json, sportCat = "golf", league = "PGA", espnLeagueSlug = "") {
    if (sportCat !== "golf") return [];
    const events = Array.isArray(json?.events) ? json.events : [];
    const tournaments = [];
    for (const ev of events) {
      const comp = ev?.competitions?.[0];
      const competitors = Array.isArray(comp?.competitors) ? comp.competitors : [];
      if (!competitors.length) continue;
      const statusDesc = comp?.status?.type?.shortDetail || ev.status?.type?.description || "Scheduled";
      const statusState = String(comp?.status?.type?.state || ev.status?.type?.state || "").toLowerCase();
      const completed = Boolean(comp?.status?.type?.completed || ev.status?.type?.completed);
      const currentRound = Number(comp?.status?.period || ev.status?.period || 1) || 1;
      const venueName = ev.courses?.[0]?.name || comp?.venue?.fullName || "";
      const purse = ev.purse ? Number(ev.purse) : null;
      const players = competitors.map((c, idx) => {
        const ath = c.athlete || {};
        const name = ath.displayName || ath.shortName || c.team?.displayName || `Golfer ${idx + 1}`;
        const shortName = ath.shortName || name;
        const pos = c.status?.position?.displayName || (c.order ? String(c.order) : String(idx + 1));
        const rawScore = c.score;
        let toPar = 0;
        if (typeof rawScore === "string") {
          const s = rawScore.trim().toUpperCase();
          if (s === "E" || s === "EVEN") toPar = 0;
          else if (/^[+-]?\d+$/.test(s)) toPar = parseInt(s, 10);
        } else if (typeof rawScore === "number" && Number.isFinite(rawScore)) {
          toPar = rawScore;
        } else if (rawScore && typeof rawScore === "object") {
          const dv = String(rawScore.displayValue || "").trim().toUpperCase();
          if (dv === "E" || dv === "EVEN") toPar = 0;
          else if (/^[+-]?\d+$/.test(dv)) toPar = parseInt(dv, 10);
          else if (Number.isFinite(Number(rawScore.value))) toPar = Number(rawScore.value);
        }
        const rounds = Array.isArray(c.linescores)
          ? c.linescores.map(ls => Number(ls.value ?? ls.displayValue)).filter(v => Number.isFinite(v) && v > 50 && v < 100)
          : [];
        const thru = c.status?.thru !== undefined ? String(c.status.thru) : (c.status?.displayThru || (completed ? "F" : "—"));
        const country = ath.flag?.alt || "";
        return {
          id: String(c.id || ath.id || idx),
          name,
          shortName,
          country,
          pos,
          order: Number(c.order || idx + 1),
          toPar,
          scoreDisplay: toPar === 0 ? "E" : (toPar > 0 ? `+${toPar}` : `${toPar}`),
          rounds,
          thru,
          statusText: c.status?.type?.shortDetail || ""
        };
      });
      tournaments.push({
        id: String(ev.id),
        sport: "golf",
        league: league.toUpperCase(),
        espnLeague: espnLeagueSlug || league.toLowerCase(),
        name: ev.name || ev.shortName || `${league.toUpperCase()} Tournament`,
        shortName: ev.shortName || ev.name || `${league.toUpperCase()} Event`,
        date: ev.date || "",
        startTimestamp: (ev.date && Number.isFinite(Date.parse(ev.date))) ? Date.parse(ev.date) : 0,
        status: statusDesc,
        statusState,
        completed,
        currentRound,
        venue: venueName,
        purse,
        players
      });
    }
    return tournaments;
  }

  async function fetchEspnStandings(sportCat, cfg, options = {}) {
    const wantResult = Boolean(options && options.result === true);
    try {
      const curYr = new Date().getFullYear();
      const base = `https://site.api.espn.com/apis/v2/sports/${cfg.sport}/${cfg.league}/standings`;
      const urls = [base, `${base}?season=${curYr}`, `${base}?season=${curYr - 1}`];
      let json = null, sawOk = false, hadError = false, usable = false;
      for (const url of urls) {
        try {
          const candidate = await fetchJsonWithTimeout(url, 6000);
          sawOk = true;
          if (candidate && (candidate.standings || (candidate.children && candidate.children.length))) {
            json = candidate; usable = true; break;
          }
          if (!json) json = candidate;
        } catch (_) { hadError = true; }
      }
      if (!sawOk || (!usable && hadError)) return wantResult ? { ok: false, data: [] } : [];
      if (!json) return wantResult ? { ok: true, data: [] } : [];
      const rows = [];
      const walkChildren = (node, groupName = "") => {
        if (!node) return;
        const entries = node.standings?.entries || [];
        for (const e of entries) {
          const t = e.team || {};
          const statsMap = {};
          for (const st of (e.stats || [])) {
            if (st && st.name) statsMap[st.name] = st.value ?? st.displayValue;
          }
          const wins = Number(statsMap.wins ?? statsMap.W ?? 0) || 0;
          const losses = Number(statsMap.losses ?? statsMap.L ?? 0) || 0;
          const ties = Number(statsMap.ties ?? statsMap.draws ?? statsMap.OTL ?? 0) || 0;
          const gp = wins + losses + ties;
          const rawWp = Number(statsMap.winPercent);
          const winPct = Number.isFinite(rawWp) ? (rawWp > 1 ? rawWp / 100 : rawWp) : (gp > 0 ? (wins + 0.5 * ties) / gp : 0.5);
          const pf = Number(statsMap.pointsFor ?? statsMap.runsFor ?? statsMap.goalsFor ?? 0) || 0;
          const pa = Number(statsMap.pointsAgainst ?? statsMap.runsAgainst ?? statsMap.goalsAgainst ?? 0) || 0;
          const avgPf = Number(statsMap.avgPointsFor ?? (gp > 0 && pf > 0 ? pf / gp : 0)) || 0;
          const avgPa = Number(statsMap.avgPointsAgainst ?? (gp > 0 && pa > 0 ? pa / gp : 0)) || 0;
          const diff = Number(statsMap.pointDifferential ?? statsMap.differential ?? (pf - pa)) || 0;
          const parseRecPct = (rawRec) => {
            const m = String(rawRec || "").match(/(\d+)-(\d+)(?:-(\d+))?/);
            if (!m) return null;
            const rw = Number(m[1]), rl = Number(m[2]), rd = Number(m[3] || 0);
            const rt = rw + rl + rd;
            return rt > 0 ? (rw + 0.5 * rd) / rt : null;
          };
          const homeRecord = String(statsMap.Home ?? statsMap.home ?? statsMap.homeRecord ?? "").trim();
          const awayRecord = String(statsMap.Road ?? statsMap.Away ?? statsMap.road ?? statsMap.awayRecord ?? "").trim();
          const lastTenRecord = String(statsMap.L10 ?? statsMap["Last Ten"] ?? statsMap.lastTen ?? statsMap.last10 ?? "").trim();
          const homeWinPct = parseRecPct(homeRecord);
          const awayWinPct = parseRecPct(awayRecord);
          const lastTenWinPct = parseRecPct(lastTenRecord);
          const streakStr = String(statsMap.streak || "—");
          let streakNum = 0;
          const sm = streakStr.match(/([WLwl+-])\s*(\d+)/);
          if (sm) {
            const mag = Number(sm[2]) || 0;
            streakNum = /^[Ll-]/.test(sm[1]) ? -mag : mag;
          } else if (Number.isFinite(Number(statsMap.streak))) {
            streakNum = Number(statsMap.streak);
          }
          rows.push({
            sport: sportCat,
            league: cfg.label.toUpperCase(),
            group: groupName || node.name || cfg.label.toUpperCase(),
            team: t.abbreviation || t.shortDisplayName || t.displayName || "TEAM",
            teamFull: t.displayName || t.name || t.abbreviation || "Team",
            wins, losses, ties,
            record: statsMap.overall || (ties > 0 ? `${wins}-${losses}-${ties}` : `${wins}-${losses}`),
            winPct: Number((winPct * 100).toFixed(1)),
            pf: Number(pf.toFixed(1)),
            pa: Number(pa.toFixed(1)),
            avgPf: Number(avgPf.toFixed(2)),
            avgPa: Number(avgPa.toFixed(2)),
            diff: Number(diff.toFixed(1)),
            streak: streakStr,
            streakNum,
            homeRecord,
            awayRecord,
            homeWinPct: Number.isFinite(homeWinPct) ? Number(homeWinPct.toFixed(4)) : null,
            awayWinPct: Number.isFinite(awayWinPct) ? Number(awayWinPct.toFixed(4)) : null,
            lastTenWinPct: Number.isFinite(lastTenWinPct) ? Number(lastTenWinPct.toFixed(4)) : null
          });
        }
        for (const ch of (node.children || [])) walkChildren(ch, ch.name || groupName);
      };
      walkChildren(json);
      return wantResult ? { ok: true, data: rows } : rows;
    } catch (_) {
      return wantResult ? { ok: false, data: [] } : [];
    }
  }

  function americanToImpliedProbRaw(odds) {
    if (odds === null || odds === undefined || odds === "" || typeof odds === "boolean") return null;
    if (typeof odds === "string" && /^\s*(EVEN|EV)\s*$/i.test(odds)) return 0.5;
    const o = Number(typeof odds === "string" ? odds.trim().replace(/^\+/, "") : odds);
    if (!Number.isFinite(o) || o === 0) return null;
    return o > 0 ? 100 / (o + 100) : Math.abs(o) / (Math.abs(o) + 100);
  }

  function toFiniteLineValue(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    if (typeof v === "string" && /^\s*(PK|EVEN|PICK'?EM)\s*$/i.test(v)) return 0;
    const n = Number(typeof v === "string" ? v.trim().replace(/^\+/, "") : v);
    return Number.isFinite(n) ? n : null;
  }

  function toFiniteOddsValue(v) {
    if (typeof v === "string" && /^\s*(EVEN|EV)\s*$/i.test(v)) return 100;
    const n = toFiniteLineValue(v);
    return n !== null && n !== 0 ? n : null;
  }

  function devigTwoWayPower(pHomeRaw, pAwayRaw) {
    const pH0 = Number(pHomeRaw), pA0 = Number(pAwayRaw);
    if (!(pH0 > 0 && pH0 < 1 && pA0 > 0 && pA0 < 1)) return null;
    const sum = pH0 + pA0;
    if (sum <= 1) return { pHome: pH0 / sum, pAway: pA0 / sum, overround: sum - 1 };
    let lo = 1, hi = 2;
    while (hi < 64 && Math.pow(pH0, hi) + Math.pow(pA0, hi) > 1) hi *= 2;
    for (let iter = 0; iter < 60; iter++) {
      const mid = (lo + hi) / 2;
      if (Math.pow(pH0, mid) + Math.pow(pA0, mid) > 1) lo = mid; else hi = mid;
    }
    const k = (lo + hi) / 2;
    const hK = Math.pow(pH0, k), aK = Math.pow(pA0, k);
    const totalK = hK + aK;
    const pHome = totalK > 0 ? hK / totalK : 0.5;
    return { pHome, pAway: 1 - pHome, overround: sum - 1 };
  }

  const UNATTRIBUTED_BOOK_RE = /^(?:unspecified(?:\s+book)?|unknown(?:\s+book)?|unattributed|null|undefined|none|n\/a|na|-|—|book)$/i;
  function isAttributedBookName(name) {
    const s = String(name ?? "").trim();
    return Boolean(s) && !UNATTRIBUTED_BOOK_RE.test(s);
  }

  function aggregateMultiBookProviders(providersArray) {
    if (!Array.isArray(providersArray) || providersArray.length === 0) return null;
    const pickOdds = (...vals) => {
      for (const v of vals) { const o = toFiniteOddsValue(v); if (o !== null) return o; }
      return null;
    };
    const pickLine = (...vals) => {
      for (const v of vals) { const l = toFiniteLineValue(v); if (l !== null) return l; }
      return null;
    };
    const parsedBooks = [];
    for (let i = 0; i < providersArray.length; i++) {
      const item = providersArray[i];
      if (!item || typeof item !== "object") continue;
      const provName = (item.provider && item.provider.name) ? String(item.provider.name)
        : (item.providerName || item.book || item.bookName || item.name || (item.provider && item.provider.id ? `book_${item.provider.id}` : ""));
      if (!isAttributedBookName(provName)) continue;
      // In-play providers (e.g. "DraftKings - Live Odds") quote live prices;
      // keep them out of pregame consensus, dispersion and best-line selection.
      if (/\blive\b/i.test(provName)) continue;
      const homeMl = pickOdds(item.homeTeamOdds?.moneyLine, item.homeTeamOdds?.current?.moneyLine?.american, item.homeMl, item.homeOdds, item.moneylineHome);
      const awayMl = pickOdds(item.awayTeamOdds?.moneyLine, item.awayTeamOdds?.current?.moneyLine?.american, item.awayMl, item.awayOdds, item.moneylineAway);
      const drawMl = pickOdds(item.closeDrawMl, item.drawMl, item.drawOdds?.moneyLine, item.drawOdds?.current?.moneyLine?.american, item.moneyline?.draw?.close?.odds, item.moneyline?.draw?.open?.odds);
      const openDrawMl = pickOdds(item.openDrawMl, item.moneyline?.draw?.open?.odds, item.open?.draw);
      const closeDrawMl = pickOdds(item.closeDrawMl, item.closeDrawMl, item.close?.draw, drawMl);
      const spread = pickLine(item.spread, item.homeSpread, item.homeTeamOdds?.spread, item.homeTeamOdds?.pointSpread?.line, item.pointSpread?.home?.close?.line, item.pointSpread?.home?.open?.line);
      const totalObj = item.total && typeof item.total === "object" ? item.total : null;
      const overUnder = pickLine(item.overUnder, item.total, totalObj?.over?.close?.line, totalObj?.over?.open?.line, totalObj?.over?.line);
      const pH = americanToImpliedProbRaw(homeMl);
      const pA = americanToImpliedProbRaw(awayMl);
      const pD = americanToImpliedProbRaw(drawMl);
      const devig = (pH !== null && pA !== null) ? devigTwoWayPower(pH, pA) : null;
      let pHomeFair = devig ? devig.pHome : null;
      let pAwayFair = devig ? devig.pAway : null;
      let pDrawFair = null;
      let overround = devig ? Math.max(0.005, devig.overround) : 0.045;
      let isThreeWay = false;
      if (pH !== null && pA !== null && pD !== null) {
        const threeWay = noVigMultiWay([awayMl, drawMl, homeMl]);
        if (Array.isArray(threeWay) && threeWay.length === 3 && threeWay.every(p => Number.isFinite(p))) {
          pHomeFair = threeWay[2];
          pDrawFair = threeWay[1];
          pAwayFair = threeWay[0];
          overround = Math.max(0.005, (pH + pA + pD) - 1);
          isThreeWay = true;
        }
      }
      parsedBooks.push({
        provider: provName,
        homeMl, awayMl, drawMl, openDrawMl, closeDrawMl, spread, total: overUnder,
        pHomeFair,
        pDrawFair,
        pAwayFair,
        isThreeWay,
        overround
      });
    }
    const validThreeWayBooks = parsedBooks.filter(b => b.isThreeWay && b.pHomeFair !== null && b.pDrawFair !== null && b.pAwayFair !== null);
    const validTwoWayBooks = parsedBooks.filter(b => !b.isThreeWay && b.pHomeFair !== null && b.pAwayFair !== null);
    const consensusBooks = validThreeWayBooks.length ? validThreeWayBooks : validTwoWayBooks;
    if (!consensusBooks.length) return null;
    const hasThreeWayConsensus = validThreeWayBooks.length > 0;
    const lineBooks = parsedBooks.filter(b => b.homeMl !== null && b.awayMl !== null);
    let wSum = 0, wHomeProb = 0, wAwayProb = 0, wDrawProb = 0, holdWeighted = 0;
    let bestHomeMl = null, bestAwayMl = null, bestHomeBook = null, bestAwayBook = null;
    for (const b of consensusBooks) {
      const w = 1 / Math.max(0.008, b.overround);
      wSum += w;
      wHomeProb += w * b.pHomeFair;
      wAwayProb += w * b.pAwayFair;
      if (hasThreeWayConsensus && b.pDrawFair !== null) wDrawProb += w * b.pDrawFair;
      holdWeighted += w * b.overround;
    }
    for (const b of lineBooks) {
      if (bestHomeMl === null || b.homeMl > bestHomeMl) { bestHomeMl = b.homeMl; bestHomeBook = b.provider; }
      if (bestAwayMl === null || b.awayMl > bestAwayMl) { bestAwayMl = b.awayMl; bestAwayBook = b.provider; }
    }
    const consensusHomeProb = wSum > 0 ? wHomeProb / wSum : 0.5;
    const consensusAwayProb = wSum > 0 ? wAwayProb / wSum : 1 - consensusHomeProb;
    const consensusDrawProb = hasThreeWayConsensus && wSum > 0 ? wDrawProb / wSum : null;
    let varSum = 0;
    for (const b of consensusBooks) {
      const diff = b.pHomeFair - consensusHomeProb;
      varSum += diff * diff;
    }
    const stdDevProb = consensusBooks.length > 1 ? Math.sqrt(varSum / (consensusBooks.length - 1)) : 0;
    const effectiveHold = wSum > 0 ? Number((holdWeighted / wSum).toFixed(4)) : null;
    return {
      providerCount: consensusBooks.length,
      consensusHomeProb,
      consensusAwayProb,
      consensusDrawProb,
      consensusProbs: hasThreeWayConsensus && consensusDrawProb !== null
        ? [consensusHomeProb, consensusDrawProb, consensusAwayProb]
        : [consensusHomeProb, consensusAwayProb],
      dispersionStdProb: stdDevProb,
      marketDispersionSd: stdDevProb,
      dispersionBps: Math.round(stdDevProb * 10000),
      effectiveHold,
      bestExecutableHomeMl: bestHomeMl,
      bestExecutableAwayMl: bestAwayMl,
      bestHomeBook,
      bestAwayBook,
      books: parsedBooks
    };
  }

  function parseEspnScoreboard(json, sportCat, league, espnLeagueSlug = "") {
    const events = Array.isArray(json?.events) ? json.events : [], games = [];
    const isIndividual = /^(tennis|mma|boxing|golf|racing)$/.test(sportCat);
    for (const ev of events) {
      // Collect all competitions (Tennis uses groupings[].competitions; MMA/Boxing/Racing use multiple ev.competitions)
      let compList = [];
      if (Array.isArray(ev?.groupings) && ev.groupings.length) {
        for (const grp of ev.groupings) {
          if (Array.isArray(grp?.competitions)) compList.push(...grp.competitions);
        }
      }
      if (!compList.length && Array.isArray(ev?.competitions)) {
        compList = sportCat === "racing"
          ? [ev.competitions.find(c => /race/i.test(c?.type?.abbreviation || c?.type?.text || "")) || ev.competitions[ev.competitions.length - 1]]
          : (isIndividual ? ev.competitions : [ev.competitions[0]]);
      }
      if (!compList.length) continue;

      for (let cIdx = 0; cIdx < compList.length; cIdx++) {
        const comp = compList[cIdx];
        if (!comp) continue;
        const competitors = comp.competitors || [];
        if (competitors.length < 2) continue;

        // For Golf/Racing (multi-entrant leaderboards), pair top 2 contenders for Markets/Calendar H2H
        let home, away;
        if (sportCat === "golf" || sportCat === "racing") {
          const sorted = [...competitors].sort((a, b) => (Number(a.order) || 999) - (Number(b.order) || 999));
          home = sorted[0];
          away = sorted[1];
        } else {
          home = competitors.find(c => c.homeAway === "home") || competitors[0];
          away = competitors.find(c => c.homeAway === "away") || competitors[1];
        }
        if (!home || !away) continue;

      const statusDesc = comp.status?.type?.shortDetail || ev.status?.type?.description || "Scheduled";
      if (/POSTPONED|CANCELED|CANCELLED/i.test(statusDesc)) continue;
      const statusState = String(comp.status?.type?.state || ev.status?.type?.state || "").toLowerCase();
      // Only trust completed=true when the competition state is genuinely post.
      // Tennis tournaments flag the parent event completed while individual
      // matches are still scheduled/in-progress; never infer finals from that.
      const hasGroupedComps = Array.isArray(ev?.groupings) && ev.groupings.length > 0;
      const rawCompleted = Boolean(comp.status?.type?.completed || (!hasGroupedComps && ev?.status?.type?.completed));
      const completed = rawCompleted && (statusState === "post" || statusState === "");
      const isLive = statusState === "in" && !completed;
      const clock = String(comp.status?.displayClock || ev.status?.displayClock || "").trim();
      const period = Number(comp.status?.period ?? ev.status?.period ?? 0) || 0;
      const statusDetail = String(comp.status?.type?.detail || comp.status?.type?.shortDetail || statusDesc).trim();
      const situation = String(comp.situation?.shortDownDistanceText || comp.situation?.possessionText || "").trim();
      const oddsObj = comp.odds?.[0] || {};
      const rawHomeMl = extractEspnMlOdds(oddsObj, "home");
      const rawAwayMl = extractEspnMlOdds(oddsObj, "away");
      const hasRealMl = Number.isFinite(rawHomeMl) && Number.isFinite(rawAwayMl);
      const homeMl = hasRealMl ? rawHomeMl : null;
      const awayMl = hasRealMl ? rawAwayMl : null;
      const homeSpreadOdds = Number(oddsObj?.homeTeamOdds?.spreadOdds);
      const awaySpreadOdds = Number(oddsObj?.awayTeamOdds?.spreadOdds);
      const drawMlRaw = extractEspnMlOdds(oddsObj, "draw");
      const drawMl = Number.isFinite(drawMlRaw) && drawMlRaw !== 0 ? drawMlRaw : null;
      const openDrawMlRaw = extractEspnDrawOpenOdds(oddsObj);
      const openDrawMl = Number.isFinite(openDrawMlRaw) && openDrawMlRaw !== 0 ? openDrawMlRaw : null;
      const spreadVal = resolveHomeSpreadFromEspnOdds(oddsObj, home.team?.abbreviation, away.team?.abbreviation, homeMl, awayMl, NaN, sportCat);
      const overUnder = Number(oddsObj?.overUnder);

        const compDate = comp.date || ev.date || "";
        const compTs = (compDate && Number.isFinite(Date.parse(compDate))) ? Date.parse(compDate) : 0;
        // Preserve the originating tennis tour (wta vs atp) instead of
        // defaulting every match to the request label. Explicit tour markers
        // in event/grouping metadata win over the scoreboard slug.
        let gameLeagueLabel = String(league || "").trim().toUpperCase();
        let gameEspnLeague = String(espnLeagueSlug || SPORT_CONFIG[sportCat]?.league || String(league || "").toLowerCase()).trim().toLowerCase();
        if (String(sportCat || "").toLowerCase() === "tennis") {
          const metaText = [
            ev?.name, ev?.shortName, ev?.league?.abbreviation, ev?.league?.name,
            ...(Array.isArray(ev?.groupings) ? ev.groupings.map(g => `${g?.grouping?.slug || ""} ${g?.grouping?.text || ""}`) : []),
            comp?.type?.text, comp?.type?.abbreviation, comp?.notes?.[0]?.headline
          ].filter(Boolean).join(" ");
          let tour = "";
          if (/\bWTA\b|\bwomen(?:'s)?\b/i.test(metaText)) tour = "wta";
          else if (/\bATP\b|\bmen(?:'s)?\b/i.test(metaText)) tour = "atp";
          if (!tour) {
            if (/^wta$/i.test(gameLeagueLabel) || /^wta$/i.test(gameEspnLeague)) tour = "wta";
            else if (/^atp$/i.test(gameLeagueLabel) || /^atp$/i.test(gameEspnLeague)) tour = "atp";
            else tour = "atp";
          }
          gameLeagueLabel = tour.toUpperCase();
          gameEspnLeague = tour;
        }
        const gameId = (compList.length > 1 && comp.id) ? `${ev.id}_${comp.id}` : String(ev.id);
        const resolveCompetitorName = (c, fallback) => {
          const rosterShort = Array.isArray(c?.roster?.athletes) && c.roster.athletes.length
            ? c.roster.athletes.map(a => a?.shortName || a?.displayName).filter(Boolean).join(" / ")
            : (c?.roster?.shortDisplayName || c?.roster?.displayName || "");
          const rosterFull = Array.isArray(c?.roster?.athletes) && c.roster.athletes.length
            ? c.roster.athletes.map(a => a?.displayName || a?.shortName).filter(Boolean).join(" / ")
            : (c?.roster?.displayName || c?.roster?.shortDisplayName || "");
          const shortN = c.athlete?.shortName || c.athlete?.displayName || rosterShort || c.team?.abbreviation || c.team?.shortDisplayName || fallback;
          const fullN = c.athlete?.displayName || rosterFull || c.team?.displayName || c.team?.name || shortN;
          return { shortN, fullN };
        };
        const hNames = resolveCompetitorName(home, "HOME");
        const aNames = resolveCompetitorName(away, "AWAY");
        const resolveIndScore = (c, opp) => {
          if (c.score !== undefined && c.score !== null && c.score !== "") return extractEspnScoreNumber(c.score);
          if (sportCat === "tennis" && Array.isArray(c.linescores) && c.linescores.length) {
            let setsWon = 0;
            c.linescores.forEach((ls, idx) => {
              const myV = Number(ls?.value ?? 0);
              const opV = Number(opp?.linescores?.[idx]?.value ?? 0);
              if (ls?.winner === true || (myV >= 6 && myV > opV)) setsWon++;
            });
            if (setsWon > 0 || opp?.winner) return setsWon;
          }
          if (isIndividual && completed) {
            if (c.winner === true) return 1;
            if (opp?.winner === true) return 0;
          }
          return 0;
        };
        games.push({
          id: gameId, espnEventId: String(ev.id), espnCompId: String(comp.id || ev.id),
          eventName: ev.shortName || ev.name || "", sport: sportCat, league: gameLeagueLabel, espnSport: SPORT_CONFIG[sportCat]?.sport || sportCat, espnLeague: gameEspnLeague,
          date: compDate, startTimestamp: compTs,
          status: statusDesc, statusState, isLive, clock, period, statusDetail, situation, completed,
          home: hNames.shortN,
          homeFull: hNames.fullN,
          homeId: home?.team?.id ? String(home.team.id) : (home?.athlete?.id ? String(home.athlete.id) : ""),
          homeScore: resolveIndScore(home, away), homeRecord: home.records?.[0]?.summary || "",
          away: aNames.shortN,
          awayFull: aNames.fullN,
          awayId: away?.team?.id ? String(away.team.id) : (away?.athlete?.id ? String(away.athlete.id) : ""),
          awayScore: resolveIndScore(away, home), awayRecord: away.records?.[0]?.summary || "",
          hasRealMl,
          homeMl: (homeMl !== null && homeMl !== undefined && Number.isFinite(homeMl)) ? Number(homeMl) : null,
          awayMl: (awayMl !== null && awayMl !== undefined && Number.isFinite(awayMl)) ? Number(awayMl) : null,
          drawMl,
          openDrawMl,
          closeDrawMl: drawMl,
          homeSpread: (spreadVal !== null && Number.isFinite(spreadVal)) ? spreadVal : null,
          homeSpreadOdds: Number.isFinite(homeSpreadOdds) && homeSpreadOdds !== 0 ? homeSpreadOdds : null,
          awaySpreadOdds: Number.isFinite(awaySpreadOdds) && awaySpreadOdds !== 0 ? awaySpreadOdds : null,
          overUnder: Number.isFinite(overUnder) && overUnder > 0 ? overUnder : null,
          oddsConsensus: aggregateMultiBookProviders(Array.isArray(comp.odds) ? comp.odds : []),
          openHomeMl: Number.isFinite(parseOddsSortable(oddsObj?.homeTeamOdds?.open?.moneyLine?.american ?? oddsObj?.moneyline?.home?.open?.odds)) ? parseOddsSortable(oddsObj?.homeTeamOdds?.open?.moneyLine?.american ?? oddsObj?.moneyline?.home?.open?.odds) : null,
          openAwayMl: Number.isFinite(parseOddsSortable(oddsObj?.awayTeamOdds?.open?.moneyLine?.american ?? oddsObj?.moneyline?.away?.open?.odds)) ? parseOddsSortable(oddsObj?.awayTeamOdds?.open?.moneyLine?.american ?? oddsObj?.moneyline?.away?.open?.odds) : null,
          openSpread: (() => {
            const raw = oddsObj?.open?.spread ?? oddsObj?.homeTeamOdds?.open?.pointSpread?.alternateDisplayValue ?? oddsObj?.pointSpread?.home?.open?.alternateDisplayValue;
            if (raw === null || raw === undefined || raw === "") return null;
            const n = Number(String(raw).trim().replace(/^\+/, ""));
            return Number.isFinite(n) ? n : null;
          })(),
          openTotal: (() => {
            const raw = oddsObj?.open?.overUnder ?? oddsObj?.open?.total?.alternateDisplayValue ?? oddsObj?.total?.over?.open?.alternateDisplayValue;
            if (raw === null || raw === undefined || raw === "") return null;
            const n = Number(String(raw).trim());
            return Number.isFinite(n) && n > 0 ? n : null;
          })(),
          weather: (() => {
            const wObj = comp.weather || ev.weather || {};
            const vObj = comp.venue || ev.venue || {};
            const wText = String(wObj.displayValue || wObj.conditionId || "").trim();
            const rawTemp = (wObj.temperature !== null && wObj.temperature !== undefined && wObj.temperature !== "") ? parseFloat(String(wObj.temperature)) : NaN;
            const rawWind = (wObj.windSpeed ?? wObj.gust) !== null && (wObj.windSpeed ?? wObj.gust) !== undefined && (wObj.windSpeed ?? wObj.gust) !== "" ? parseFloat(String(wObj.windSpeed ?? wObj.gust)) : NaN;
            let windMph = Number.isFinite(rawWind) ? rawWind : null;
            if (windMph === null && wText) {
              const wm = wText.match(/(\d+(?:\.\d+)?)\s*mph/i);
              if (wm) windMph = Number(wm[1]);
            }
            const venueName = String(vObj.fullName || vObj.shortName || "").trim();
            const venueCity = String(vObj.address?.city || "").trim();
            const venueState = String(vObj.address?.state || "").trim();
            const altFt = Number(vObj.altitude);
            const isHighAltitude = (Number.isFinite(altFt) && altFt >= 4500) ||
              /denver|coors field|empower field|mile high|salt lake|colorado springs|boulder|mexico city|estadio azteca/i.test(`${venueName} ${venueCity}`);
            return {
              tempF: Number.isFinite(rawTemp) ? rawTemp : null,
              windMph,
              weatherText: wText,
              precip: /rain|snow|sleet|storm|shower|drizzle/i.test(wText),
              isIndoor: Boolean(vObj.indoor),
              isHighAltitude,
              venueName,
              venueCity,
              venueState
            };
          })(),
          neutralSite: Boolean(comp.neutralSite),
          homeSplitRecord: String((home.records || []).find(r => /home/i.test(String(r?.type || r?.name || "")))?.summary || "").trim(),
          awaySplitRecord: String((away.records || []).find(r => /road|away/i.test(String(r?.type || r?.name || "")))?.summary || "").trim(),
          homeProbable: String(home?.probables?.[0]?.athlete?.displayName || home?.probables?.[0]?.athlete?.shortName || "").trim(),
          awayProbable: String(away?.probables?.[0]?.athlete?.displayName || away?.probables?.[0]?.athlete?.shortName || "").trim(),
          homeProbableEra: (() => {
            const st = (home?.probables?.[0]?.statistics || []).find(s => /^(era|savePct|goalsAgainstAvg)$/i.test(String(s?.name || s?.abbreviation || "")));
            const v = Number(st?.displayValue ?? st?.value);
            return Number.isFinite(v) ? v : null;
          })(),
          awayProbableEra: (() => {
            const st = (away?.probables?.[0]?.statistics || []).find(s => /^(era|savePct|goalsAgainstAvg)$/i.test(String(s?.name || s?.abbreviation || "")));
            const v = Number(st?.displayValue ?? st?.value);
            return Number.isFinite(v) ? v : null;
          })(),
          source: "ESPN"
        });
        // ESPN scoreboard leaders are cumulative season totals, not per-game samples.
        // Never record them in playerStats: mixing 14 season goals into a goals-per-game
        // average turns a 0.5-goal player into a 12-goal projection.
      }
    }
    return games;
  }

  function parseMadeAttempt(raw) {
    const s = String(raw ?? "").trim();
    const m = s.match(/^(\d+)\s*[-/]\s*(\d+)$/);
    if (m) return { made: Number(m[1]), attempts: Number(m[2]) };
    const n = parseStatNumericValue(raw);
    return { made: NaN, attempts: Number.isFinite(n) ? n : NaN };
  }
  function firstFiniteBox(...vals) {
    for (const v of vals) {
      if (v === null || v === undefined || v === "") continue;
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
    return NaN;
  }
  function teamScoreFromHeader(json, team) {
    const comps = json?.header?.competitions?.[0]?.competitors || [];
    const id = String(team?.team?.id || team?.id || "");
    const name = String(team?.team?.displayName || team?.team?.name || team?.team?.abbreviation || "").toLowerCase();
    for (const c of comps) {
      const cid = String(c?.id || c?.team?.id || "");
      const cname = String(c?.team?.displayName || c?.team?.name || c?.team?.abbreviation || "").toLowerCase();
      if ((id && cid && id === cid) || (name && cname && name === cname)) {
        const sc = firstFiniteBox(c?.score, c?.team?.score);
        if (Number.isFinite(sc)) return sc;
      }
    }
    return NaN;
  }
  function extractTeamBoxRaw(json, t, sportCat) {
    const statMap = {}, rawMap = {};
    for (const st of (t?.statistics || [])) {
      if (!st || !st.name || st.athletes) continue;
      const name = String(st.name);
      const raw = st.displayValue ?? st.value ?? "";
      rawMap[name] = raw;
      const val = parseStatNumericValue(raw);
      if (Number.isFinite(val)) statMap[name] = val;
    }
    const pick = (...names) => { for (const n of names) if (Number.isFinite(statMap[n])) return statMap[n]; return NaN; };
    const fgRaw = rawMap.fieldGoals ?? rawMap["fieldGoalsMade-fieldGoalsAttempted"] ?? rawMap["fieldGoalsMade/fieldGoalsAttempted"];
    const tpRaw = rawMap.threePointFieldGoals ?? rawMap["threePointFieldGoalsMade-threePointFieldGoalsAttempted"] ?? rawMap["threePointFieldGoalsMade/threePointFieldGoalsAttempted"];
    const ftRaw = rawMap.freeThrows ?? rawMap["freeThrowsMade-freeThrowsAttempted"] ?? rawMap["freeThrowsMade/freeThrowsAttempted"];
    const fg = parseMadeAttempt(fgRaw), tp = parseMadeAttempt(tpRaw), ft = parseMadeAttempt(ftRaw);
    const fgPct = pick("fieldGoalPct"), threePct = pick("threePointFieldGoalPct"), ftPct = pick("freeThrowPct");
    const fga = firstFiniteBox(pick("fieldGoalsAttempted"), fg.attempts, Number.isFinite(fg.made) && Number.isFinite(fgPct) && fgPct > 0 ? fg.made / (fgPct / 100) : NaN);
    const fgm = firstFiniteBox(pick("fieldGoalsMade"), fg.made, Number.isFinite(fga) && Number.isFinite(fgPct) ? fga * fgPct / 100 : NaN);
    const tpa = firstFiniteBox(pick("threePointFieldGoalsAttempted"), tp.attempts);
    const tpm = firstFiniteBox(pick("threePointFieldGoalsMade"), tp.made);
    const fta = firstFiniteBox(pick("freeThrowsAttempted"), ft.attempts);
    const ftm = firstFiniteBox(pick("freeThrowsMade"), ft.made);
    const orb = pick("offensiveRebounds", "offRebounds"), drb = pick("defensiveRebounds", "defRebounds");
    const trb = pick("totalRebounds", "rebounds"), tov = pick("turnovers", "totalTurnovers");
    const points = firstFiniteBox(pick("points", "score"), teamScoreFromHeader(json, t));
    const possessionsRaw = pick("possessions", "pace");
    const possessions = Number.isFinite(possessionsRaw) ? possessionsRaw
      : (Number.isFinite(fga) && Number.isFinite(fta) && Number.isFinite(orb) && Number.isFinite(tov) ? fga + 0.44 * fta - orb + tov : NaN);
    const efgPct = Number.isFinite(fgm) && Number.isFinite(tpm) && Number.isFinite(fga) && fga > 0 ? ((fgm + 0.5 * tpm) / fga) * 100 : (Number.isFinite(fgPct) ? fgPct : NaN);
    const tovPct = Number.isFinite(tov) && Number.isFinite(fga) && Number.isFinite(fta) && (fga + 0.44 * fta + tov) > 0 ? (tov / (fga + 0.44 * fta + tov)) * 100 : NaN;
    const ftr = Number.isFinite(fta) && Number.isFinite(fga) && fga > 0 ? fta / fga : NaN;
    const passAtt = pick("passAttempts", "passingAttempts", "attempts"), rushAtt = pick("rushAttempts", "rushingAttempts", "carries");
    const plays = pick("plays", "totalPlays");
    const turnoversExpected = Number.isFinite(passAtt) || Number.isFinite(rushAtt)
      ? (Number.isFinite(passAtt) ? passAtt * 0.025 : 0) + (Number.isFinite(rushAtt) ? rushAtt * 0.012 : 0)
      : (Number.isFinite(plays) ? plays * 0.02 : NaN);
    const shotsOnGoal = pick("shotsOnGoal", "shots", "shotsOnTarget");
    const shotAttempts = pick("shotAttempts", "shots", "totalShots");
    const goals = firstFiniteBox(pick("goals"));
    return {
      statMap, rawMap, fgPct, threePct, ftPct, fgm, fga, tpm, tpa, ftm, fta, orb, drb, trb, tov, points,
      possessions, efgPct, tovPct, ftr, passAtt, rushAtt, plays, turnoversExpected,
      shotsOnGoal, shotAttempts, saves: pick("saves"), goals,
      totalYards: pick("totalYards"), yardsPerPlay: pick("yardsPerPlay"),
      possessionPct: pick("possessionPct"), faceoffPct: pick("faceoffPct"), powerPlayPct: pick("powerPlayPct"),
      penaltyMinutes: pick("penaltyMinutes"), passAccuracy: pick("passAccuracy", "passCompletionPct"),
      thirdDownPct: pick("thirdDownPct"), redZonePct: pick("redZonePct"), timeOfPossession: pick("timeOfPossession")
    };
  }

  function parseEspnBoxScoreJson(json, sportCat = "basketball", league = "NBA") {
    let imported = 0;
    const playerTeams = [...(json?.boxscore?.players || []), ...(json?.boxscore?.teams || [])];
    const gameId = json?.header?.id || "box";
    const recordDerived = (playerName, teamName, athId, key, value) => {
      if (!Number.isFinite(value)) return;
      recordPlayerStatSample({ player: playerName, team: teamName, sport: sportCat, league, marketKey: key, value: Number(value.toFixed(4)), source: "ESPN Box Derived", espnAthleteId: athId, espnResolved: true, sampleKey: `${gameId}|derived|${key}` });
      imported++;
    };
    for (const t of playerTeams) {
      const teamName = t?.team?.displayName || t?.team?.abbreviation || "";
      for (const grp of (t?.statistics || [])) {
        const labels = grp?.labels || grp?.names || [];
        for (const ath of (grp?.athletes || [])) {
          const playerName = ath?.athlete?.displayName || ath?.athlete?.shortName, athId = ath?.athlete?.id || null, vals = ath?.stats || [];
          if (!playerName || !vals.length) continue;
          const rawByLabel = {}, rawStrByLabel = {}, normByKey = {};
          labels.forEach((lbl, idx) => {
            const num = parseStatNumericValue(vals[idx]);
            const lblKey = String(lbl || "").trim().toUpperCase();
            rawStrByLabel[lblKey] = vals[idx];
            if (Number.isFinite(num)) {
              rawByLabel[lblKey] = num;
              const nk = normalizePlayerStatKey(lbl, sportCat);
              if (nk) normByKey[nk] = num;
              recordPlayerStatSample({ player: playerName, team: teamName, sport: sportCat, league, marketKey: lbl, value: num, source: "ESPN Box", espnAthleteId: athId, espnResolved: true, sampleKey: `${gameId}|${lbl}` });
              imported++;
            }
          });
          const labelNum = (re) => { for (const [k, v] of Object.entries(rawByLabel)) if (re.test(k)) return v; return NaN; };
          const minutes = firstFiniteBox(labelNum(/^MIN(UTES)?$/), labelNum(/^MIN$/));
          const points = firstFiniteBox(normByKey.points, labelNum(/^PTS?$/));
          const rebounds = firstFiniteBox(normByKey.rebounds, labelNum(/^REB$/));
          const assists = firstFiniteBox(normByKey.assists, labelNum(/^AST$/));
          const turnovers = firstFiniteBox(normByKey.turnovers, labelNum(/^TO$/));
          const fg = parseMadeAttempt(rawStrByLabel.FG), tp = parseMadeAttempt(rawStrByLabel["3PT"] ?? rawStrByLabel["3P"] ?? rawStrByLabel["3PM"]), ft = parseMadeAttempt(rawStrByLabel.FT);
          const fga = firstFiniteBox(fg.attempts, labelNum(/^FGA$/)), fta = firstFiniteBox(ft.attempts, labelNum(/^FTA$/));
          if (sportCat === "basketball" && minutes > 0) {
            if (Number.isFinite(points)) { recordDerived(playerName, teamName, athId, "points_per_minute", points / minutes); recordDerived(playerName, teamName, athId, "points_per_36", (points / minutes) * 36); }
            if (Number.isFinite(rebounds)) recordDerived(playerName, teamName, athId, "rebounds_per_minute", rebounds / minutes);
            if (Number.isFinite(assists)) recordDerived(playerName, teamName, athId, "assists_per_minute", assists / minutes);
            const usage = (Number.isFinite(fga) ? fga : 0) + 0.44 * (Number.isFinite(fta) ? fta : 0) + (Number.isFinite(turnovers) ? turnovers : 0);
            if (usage > 0) recordDerived(playerName, teamName, athId, "usage_proxy", usage / minutes);
          }
          if (sportCat === "football") {
            const targets = labelNum(/^(TGT|TARGETS?)$/), receptions = firstFiniteBox(normByKey.receptions, labelNum(/^(REC|RECEPTIONS?)$/));
            const recYards = firstFiniteBox(normByKey.receiving_yards, labelNum(/^(REC YDS|RECEIVING YDS|YDS)$/));
            const carries = labelNum(/^(CAR|CARRIES|RUSH ATT|RUSHES)$/), rushYards = firstFiniteBox(normByKey.rushing_yards, labelNum(/^(RUSH YDS|RUSHING YDS)$/));
            const passAtt = labelNum(/^(ATT|PASS ATT|PASSING ATT)$/), passYards = firstFiniteBox(normByKey.passing_yards, labelNum(/^(PASS YDS|PASSING YDS)$/));
            const snaps = labelNum(/^(SNAPS|OFF SNAPS)$/);
            if (targets > 0 && Number.isFinite(recYards)) recordDerived(playerName, teamName, athId, "yards_per_target", recYards / targets);
            if (targets > 0 && Number.isFinite(receptions)) recordDerived(playerName, teamName, athId, "catch_rate", receptions / targets);
            if (carries > 0 && Number.isFinite(rushYards)) recordDerived(playerName, teamName, athId, "yards_per_carry", rushYards / carries);
            if (passAtt > 0 && Number.isFinite(passYards)) recordDerived(playerName, teamName, athId, "yards_per_attempt", passYards / passAtt);
            if (snaps > 0 && (Number.isFinite(carries) || Number.isFinite(targets))) recordDerived(playerName, teamName, athId, "opportunity_rate", ((Number.isFinite(carries) ? carries : 0) + (Number.isFinite(targets) ? targets : 0)) / snaps);
          }
          if (sportCat === "soccer" || sportCat === "hockey") {
            const shots = firstFiniteBox(labelNum(/^(SHOTS|SH)$/), normByKey.shots_on_goal, normByKey.shots_on_target);
            const goals = firstFiniteBox(normByKey.goals, labelNum(/^G$/));
            if (shots > 0 && Number.isFinite(goals)) recordDerived(playerName, teamName, athId, "goals_per_shot", goals / shots);
            if (minutes > 0 && Number.isFinite(shots)) recordDerived(playerName, teamName, athId, "shots_per_90", (shots / minutes) * 90);
            if (minutes > 0 && Number.isFinite(goals)) recordDerived(playerName, teamName, athId, "goals_per_90", (goals / minutes) * 90);
          }
        }
      }
    }
    return imported;
  }

  function parseEspnTeamBoxStatsJson(json, sportCat = "basketball", league = "NBA") {
    if (!json || typeof ratingStore !== "object" || !ratingStore) return 0;
    if (!ratingStore.teamEfficiency) ratingStore.teamEfficiency = new Map();
    if (!ratingStore.espnPredictor) ratingStore.espnPredictor = new Map();
    let updated = 0;
    const gameId = String(json?.header?.id || "");
    const predHome = Number(json?.predictor?.homeTeam?.gameProjection);
    if (gameId && Number.isFinite(predHome) && predHome > 0 && predHome < 100) {
      ratingStore.espnPredictor.set(`${sportCat}|${gameId}`, { homeProb: predHome / 100, updatedAt: Date.now() });
    }
    const teams = Array.isArray(json?.boxscore?.teams) ? json.boxscore.teams : [];
    const rows = [];
    for (const t of teams) {
      const teamName = t?.team?.displayName || t?.team?.abbreviation || "";
      const tk = canonicalTeamKey(teamName);
      if (!tk) continue;
      const raw = extractTeamBoxRaw(json, t, sportCat);
      if (!Object.keys(raw.statMap).length) continue;
      rows.push({ t, teamName, tk, key: `${sportCat}|${tk}`, raw });
    }
    for (const row of rows) {
      const { teamName, key, raw } = row;
      const prev = ratingStore.teamEfficiency.get(key) || { games: 0, seenGames: [] };
      if (gameId && Array.isArray(prev.seenGames) && prev.seenGames.includes(gameId)) continue;
      const oppRaw = (rows.find(r => r !== row) || {}).raw || null;
      const alpha = prev.games > 0 ? 0.30 : 1.0;
      const blend = (oldV, newV) => (Number.isFinite(newV) ? (Number.isFinite(oldV) ? oldV * (1 - alpha) + newV * alpha : newV) : oldV);
      const orbPct = Number.isFinite(raw.orb) && oppRaw && Number.isFinite(oppRaw.drb) && (raw.orb + oppRaw.drb) > 0 ? (raw.orb / (raw.orb + oppRaw.drb)) * 100 : NaN;
      const ortg = Number.isFinite(raw.points) && Number.isFinite(raw.possessions) && raw.possessions > 0 ? (raw.points / raw.possessions) * 100 : NaN;
      const drtg = oppRaw && Number.isFinite(oppRaw.points) && Number.isFinite(raw.possessions) && raw.possessions > 0 ? (oppRaw.points / raw.possessions) * 100 : NaN;
      const shotShare = Number.isFinite(raw.shotsOnGoal) && oppRaw && Number.isFinite(oppRaw.shotsOnGoal) && (raw.shotsOnGoal + oppRaw.shotsOnGoal) > 0 ? (raw.shotsOnGoal / (raw.shotsOnGoal + oppRaw.shotsOnGoal)) * 100 : NaN;
      const shotAttemptShare = Number.isFinite(raw.shotAttempts) && oppRaw && Number.isFinite(oppRaw.shotAttempts) && (raw.shotAttempts + oppRaw.shotAttempts) > 0 ? (raw.shotAttempts / (raw.shotAttempts + oppRaw.shotAttempts)) * 100 : NaN;
      const shootingPct = Number.isFinite(raw.goals) && Number.isFinite(raw.shotsOnGoal) && raw.shotsOnGoal > 0 ? (raw.goals / raw.shotsOnGoal) * 100 : NaN;
      const savePct = Number.isFinite(raw.saves) && oppRaw && Number.isFinite(oppRaw.shotsOnGoal) && oppRaw.shotsOnGoal > 0 ? (raw.saves / oppRaw.shotsOnGoal) * 100 : NaN;
      const pdo = Number.isFinite(shootingPct) && Number.isFinite(savePct) ? shootingPct + savePct : NaN;
      const turnoverLuck = Number.isFinite(raw.tov) && Number.isFinite(raw.turnoversExpected) ? raw.tov - raw.turnoversExpected : NaN;
      const yardsPerPoint = Number.isFinite(raw.totalYards) && Number.isFinite(raw.points) && raw.points > 0 ? raw.totalYards / raw.points : NaN;
      const next = {
        games: prev.games + 1,
        seenGames: gameId ? [...(prev.seenGames || []).slice(-19), gameId] : (prev.seenGames || []),
        team: teamName,
        fgPct: blend(prev.fgPct, raw.fgPct), threePct: blend(prev.threePct, raw.threePct), ftPct: blend(prev.ftPct, raw.ftPct),
        turnovers: blend(prev.turnovers, raw.tov), rebounds: blend(prev.rebounds, raw.trb),
        totalYards: blend(prev.totalYards, raw.totalYards), yardsPerPlay: blend(prev.yardsPerPlay, raw.yardsPerPlay),
        shotsOnGoal: blend(prev.shotsOnGoal, raw.shotsOnGoal), possessionPct: blend(prev.possessionPct, raw.possessionPct),
        points: blend(prev.points, raw.points), oppPoints: blend(prev.oppPoints, oppRaw ? oppRaw.points : NaN),
        possessions: blend(prev.possessions, raw.possessions), pace: blend(prev.pace, raw.possessions),
        ortg: blend(prev.ortg, ortg), drtg: blend(prev.drtg, drtg), offRating: blend(prev.offRating, ortg), defRating: blend(prev.defRating, drtg),
        efgPct: blend(prev.efgPct, raw.efgPct), tovPct: blend(prev.tovPct, raw.tovPct), orbPct: blend(prev.orbPct, orbPct),
        ftr: blend(prev.ftr, raw.ftr), ftrPct: blend(prev.ftrPct, Number.isFinite(raw.ftr) ? raw.ftr * 100 : NaN),
        turnoversExpected: blend(prev.turnoversExpected, raw.turnoversExpected), turnoverLuck: blend(prev.turnoverLuck, turnoverLuck),
        shotAttempts: blend(prev.shotAttempts, raw.shotAttempts), shotsOnTarget: blend(prev.shotsOnTarget, raw.shotsOnGoal),
        shotShare: blend(prev.shotShare, shotShare), shotAttemptShare: blend(prev.shotAttemptShare, shotAttemptShare),
        shootingPct: blend(prev.shootingPct, shootingPct), savePct: blend(prev.savePct, savePct), pdo: blend(prev.pdo, pdo),
        goals: blend(prev.goals, raw.goals), saves: blend(prev.saves, raw.saves),
        faceoffPct: blend(prev.faceoffPct, raw.faceoffPct), powerPlayPct: blend(prev.powerPlayPct, raw.powerPlayPct), penaltyMinutes: blend(prev.penaltyMinutes, raw.penaltyMinutes),
        passAccuracy: blend(prev.passAccuracy, raw.passAccuracy), thirdDownPct: blend(prev.thirdDownPct, raw.thirdDownPct), redZonePct: blend(prev.redZonePct, raw.redZonePct), timeOfPossession: blend(prev.timeOfPossession, raw.timeOfPossession),
        yardsPerPoint: blend(prev.yardsPerPoint, yardsPerPoint), updatedAt: Date.now()
      };
      ratingStore.teamEfficiency.set(key, next);
      updated++;
    }
    return updated;
  }

  function normalizeEspnInjuryStatus(raw = "") {
    const s = String(raw || "").trim().toLowerCase();
    if (!s) return "";
    if (/suspend/.test(s)) return "suspended";
    if (/injured\s*reserve|\bir\b|\bil\b|60-day|15-day|10-day|pup|nfi/.test(s)) return "injured_list";
    if (/\bout\b/.test(s)) return "out";
    if (/doubtful/.test(s)) return "doubtful";
    if (/questionable/.test(s)) return "questionable";
    if (/day-to-day|dtd/.test(s)) return "day_to_day";
    if (/game\s*time|gtd/.test(s)) return "game_time_decision";
    if (/probable/.test(s)) return "probable";
    return s.replace(/[^a-z0-9]+/g, "_");
  }

  function rebuildTeamInjuriesFromStore() {
    ratingStore.teamInjuries.clear();
    const bump = (key, isOut, isDoubtful) => {
      if (!key) return;
      const cur = ratingStore.teamInjuries.get(key) || { outCount: 0, doubtfulCount: 0 };
      if (isOut) cur.outCount += 1;
      else if (isDoubtful) cur.doubtfulCount += 1;
      ratingStore.teamInjuries.set(key, cur);
    };
    for (const inj of ratingStore.injuries.values()) {
      const code = String(inj?.statusCode || "").toLowerCase();
      const isOut = /^(out|out_first_half|injured_list|suspended)$/.test(code);
      const isDoubtful = code === "doubtful";
      if (!isOut && !isDoubtful) continue;
      const tk = canonicalTeamKey(inj?.team || "");
      if (!tk) continue;
      if (inj?.sport) bump(`${inj.sport}:${tk}`, isOut, isDoubtful);
      bump(tk, isOut, isDoubtful);
    }
  }

  function parseEspnSummaryInjuriesAndLineups(sumJson, sportCat = "basketball") {
    let injCount = 0, lineupCount = 0;
    const injGroups = Array.isArray(sumJson?.injuries) ? sumJson.injuries : [];
    for (const grp of injGroups) {
      const teamName = grp?.team?.displayName || grp?.team?.name || grp?.team?.abbreviation || "";
      for (const it of (grp?.injuries || [])) {
        const playerName = it?.athlete?.displayName || it?.athlete?.shortName || "";
        const pk = canonicalPlayerKey(playerName);
        if (!pk) continue;
        const statusCode = normalizeEspnInjuryStatus(it?.status || it?.type?.description || it?.type?.abbreviation || "");
        if (!statusCode) continue;
        const injuryType = it?.details?.type || it?.details?.detail || it?.type?.description || it?.status || "Injury";
        ratingStore.injuries.set(pk, { player: playerName, team: teamName, sport: sportCat, statusCode, injuryType });
        injCount++;
      }
    }
    const rosterGroups = Array.isArray(sumJson?.rosters) ? sumJson.rosters : [];
    for (const grp of rosterGroups) {
      const teamName = grp?.team?.displayName || grp?.team?.abbreviation || "";
      for (const entry of (grp?.roster || [])) {
        const playerName = entry?.athlete?.displayName || entry?.athlete?.shortName || "";
        const pk = canonicalPlayerKey(playerName);
        if (!pk) continue;
        if (entry?.starter) {
          ratingStore.lineups.set(pk, { player: playerName, team: teamName, sport: sportCat, role: "starter", status: "confirmed" });
          lineupCount++;
        }
      }
    }
    const boxPlayers = Array.isArray(sumJson?.boxscore?.players) ? sumJson.boxscore.players : [];
    for (const grp of boxPlayers) {
      const teamName = grp?.team?.displayName || grp?.team?.abbreviation || "";
      for (const statGrp of (grp?.statistics || [])) {
        for (const ath of (statGrp?.athletes || [])) {
          if (!ath?.starter) continue;
          const playerName = ath?.athlete?.displayName || ath?.athlete?.shortName || "";
          const pk = canonicalPlayerKey(playerName);
          if (!pk) continue;
          ratingStore.lineups.set(pk, { player: playerName, team: teamName, sport: sportCat, role: "starter", status: "confirmed" });
          lineupCount++;
        }
      }
    }
    if (injCount > 0) rebuildTeamInjuriesFromStore();
    return { injCount, lineupCount };
  }

  function parseEspnLeagueInjuriesJson(json, sportCat = "basketball") {
    let injCount = 0;
    const teams = Array.isArray(json?.injuries) ? json.injuries : [];
    for (const grp of teams) {
      const teamName = grp?.displayName || grp?.team?.displayName || grp?.team?.abbreviation || "";
      for (const it of (grp?.injuries || [])) {
        const playerName = it?.athlete?.displayName || it?.athlete?.shortName || "";
        const pk = canonicalPlayerKey(playerName);
        if (!pk) continue;
        const statusCode = normalizeEspnInjuryStatus(it?.status || it?.type?.description || it?.type?.abbreviation || "");
        if (!statusCode) continue;
        const injuryType = it?.details?.type || it?.details?.detail || it?.type?.description || it?.status || "Injury";
        ratingStore.injuries.set(pk, { player: playerName, team: teamName, sport: sportCat, statusCode, injuryType });
        injCount++;
      }
    }
    if (injCount > 0) rebuildTeamInjuriesFromStore();
    return injCount;
  }

  function normalizeEspnLeagueSlug(leagueCode = "", sportCat = "") {
    const lg = String(leagueCode || "").toUpperCase().trim();
    const sc = String(sportCat || "").toLowerCase().trim();
    if (/^NBA/.test(lg)) return { sport: "basketball", league: "nba" };
    if (/^WNBA/.test(lg)) return { sport: "basketball", league: "wnba" };
    if (/^(CBB|NCAAB)/.test(lg)) return { sport: "basketball", league: "mens-college-basketball" };
    if (/^(WCBB|NCAAW)/.test(lg)) return { sport: "basketball", league: "womens-college-basketball" };
    if (/^NFL/.test(lg)) return { sport: "football", league: "nfl" };
    if (/^(CFB|NCAAF)/.test(lg)) return { sport: "football", league: "college-football" };
    if (/^NHL/.test(lg)) return { sport: "hockey", league: "nhl" };
    if (/^MLB/.test(lg)) return { sport: "baseball", league: "mlb" };
    if (/^EPL$/.test(lg)) return { sport: "soccer", league: "eng.1" };
    if (/^(UCL|UEFA.*CHAMP)/.test(lg)) return { sport: "soccer", league: "uefa.champions" };
    if (/^(UEL|UEFA.*EUROPA(?!.*CONF))/.test(lg)) return { sport: "soccer", league: "uefa.europa" };
    if (/^(UECL|UEFA.*CONF)/.test(lg)) return { sport: "soccer", league: "uefa.europa.conf" };
    if (/^(UNL|UEFA.*NATIONS)/.test(lg)) return { sport: "soccer", league: "uefa.nations" };
    if (/^MLS$/.test(lg)) return { sport: "soccer", league: "usa.1" };
    if (/SERIE\s*A/.test(lg)) return { sport: "soccer", league: "ita.1" };
    if (/LA\s*LIGA/.test(lg)) return { sport: "soccer", league: "esp.1" };
    if (/BUNDESLIGA/.test(lg)) return { sport: "soccer", league: "ger.1" };
    if (/LIGUE\s*1/.test(lg)) return { sport: "soccer", league: "fra.1" };
    if (/LIGA\s*MX/.test(lg)) return { sport: "soccer", league: "mex.1" };
    if (/^(SOCCER)$/.test(lg)) return { sport: "soccer", league: "eng.1" };
    if (/^(ATP|WTA)$/.test(lg)) return { sport: "tennis", league: lg.toLowerCase() };
    if (/^UFC$/.test(lg)) return { sport: "mma", league: "ufc" };
    if (/^(PGA|LPGA)$/.test(lg)) return { sport: "golf", league: lg.toLowerCase() };
    return { sport: SPORT_CONFIG[sc]?.sport || sc || "basketball", league: SPORT_CONFIG[sc]?.league || (lg ? lg.toLowerCase() : "nba") };
  }

  function extractEspnAthleteId(hit) {
    if (!hit) return null;
    const rawId = String(hit.id || hit.uid || "");
    const m = rawId.match(/(?:~a:|a:)(\d+)/) || rawId.match(/^(\d+)$/);
    if (m) return m[1];
    const href = hit.link?.web || hit.links?.[0]?.href || "";
    const hm = String(href).match(/\/id\/(\d+)/);
    return hm ? hm[1] : null;
  }

  // ESPN Common v3 accepts only numeric athlete IDs in /athletes/{id}/stats.
  // A display name in that path returns HTTP 500, so every ID is guarded.
  const NUMERIC_ATHLETE_ID_RE = /^\d+$/;
  function isValidEspnAthleteId(value) {
    return NUMERIC_ATHLETE_ID_RE.test(String(value === null || value === undefined ? "" : value).trim());
  }
  // Session-only negative lookup cache: a player without a numeric ID is not
  // retried again and again during the same browser session.
  const _negativeAthleteIdLookups = new Set();
  const _negativeAthleteIds = new Set();
  function negativeAthleteKey(playerKey, teamKey) { return `${playerKey}|${teamKey || ""}`; }

  /* ── Athlete ID cache (playerName + team -> espnAthleteId, 7-day TTL) ── */
  const ATHLETE_ID_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  const ATHLETE_ID_CACHE_LS_KEY = "sa_athlete_id_cache_v1";
  const ATHLETE_ID_CACHE_DB = "apexquant_athlete_ids";
  const ATHLETE_ID_CACHE_STORE = "ids";
  const _athleteIdMem = new Map();
  let _athleteIdLsLoaded = false;
  let _athleteIdIdbHydrated = false;
  const PLAYER_SEARCH_ALIASES = Object.freeze({
    nic: "nicholas", nick: "nicholas", nicolas: "nicholas",
    mike: "michael", chris: "christopher", matt: "matthew", josh: "joshua",
    will: "william", bill: "william", billy: "william", dave: "david",
    dan: "daniel", joe: "joseph", tony: "anthony", rob: "robert",
    bob: "robert", bobby: "robert", jim: "james", jimmy: "james",
    steve: "steven", stephen: "steven", greg: "gregory", pat: "patrick",
    ben: "benjamin", sam: "samuel"
  });
  const PROP_MARKET_SUFFIX_RE = /\s+(Total(?:\s+Field)?|Field\s+Goals|Passing\s+Yards|Rushing\s+Yards|Receiving\s+Yards|Shots?\s+on\s+Goal|Shots?|Threes?|3-?Point(?:ers?)?|Points|Rebounds|Assists|PRA|Receptions|Saves|Goals|Steals|Blocks|Turnovers).*$/i;
  function cleanPlayerLookupName(name = "") {
    return String(name || "")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/\s*\(combo\)\s*/gi, "")
      .replace(/\b(jr|sr|ii|iii|iv)\b\.?/gi, " ")
      .replace(/[^a-zA-Z0-9'\-. ]/g, " ")
      .replace(/\s+/g, " ")
      .replace(PROP_MARKET_SUFFIX_RE, "")
      .trim();
  }
  // Game-log cache in SportsAnalyticsDB: 6-hour TTL, invalidated early only
  // when the player's team has finished a game after the cached fetch.
  const GAME_LOG_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
  const GAME_LOG_CACHE_DB = "SportsAnalyticsDB";
  const GAME_LOG_CACHE_STORE = "playerGameLogs";
  const GAME_LOG_CACHE_VERSION = 5;
  function _openGameLogCacheDb() {
    return new Promise(resolve => {
      if (typeof indexedDB === "undefined" || !indexedDB) { resolve(null); return; }
      try {
        const req = indexedDB.open(GAME_LOG_CACHE_DB, GAME_LOG_CACHE_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (db && db.objectStoreNames && !db.objectStoreNames.contains("cacheStore")) db.createObjectStore("cacheStore");
          if (db && db.objectStoreNames && !db.objectStoreNames.contains(GAME_LOG_CACHE_STORE)) db.createObjectStore(GAME_LOG_CACHE_STORE, { keyPath: "playerKey" });
          if (db && db.objectStoreNames && !db.objectStoreNames.contains("propClvSnapshots")) db.createObjectStore("propClvSnapshots", { keyPath: "canonicalKey" });
        };
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }
  async function readGameLogCache(playerKey) {
    if (!playerKey) return null;
    const db = await _openGameLogCacheDb();
    if (!db) return null;
    return new Promise(resolve => {
      try {
        const tx = db.transaction(GAME_LOG_CACHE_STORE, "readonly");
        const req = tx.objectStore(GAME_LOG_CACHE_STORE).get(playerKey);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }
  const _pendingGameLogRecords = [];
  async function writeGameLogCacheBatch(records) {
    const list = (Array.isArray(records) ? records : []).filter(r => r && r.playerKey);
    if (!list.length) return false;
    const db = await _openGameLogCacheDb();
    if (!db) return false;
    // One transaction for the whole batch instead of one per athlete.
    return new Promise(resolve => {
      try {
        const tx = db.transaction(GAME_LOG_CACHE_STORE, "readwrite");
        const store = tx.objectStore(GAME_LOG_CACHE_STORE);
        for (const record of list) store.put(record);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch (_) { resolve(false); }
    });
  }
  function flushPendingGameLogRecords() {
    if (!_pendingGameLogRecords.length) return Promise.resolve(false);
    const batch = _pendingGameLogRecords.splice(0, _pendingGameLogRecords.length);
    return writeGameLogCacheBatch(batch);
  }
  async function writeGameLogCache(record) {
    if (!record || !record.playerKey) return false;
    return writeGameLogCacheBatch([record]);
  }
  function teamFinishedGameAfter(teamHint, fetchedAt, scores) {
    if (!(Number(fetchedAt) > 0)) return false;
    const tk = canonicalTeamKey(teamHint || "");
    if (!tk) return false;
    for (const g of (Array.isArray(scores) ? scores : [])) {
      if (!g || typeof g !== "object") continue;
      const done = g.completed === true || /post|final|completed|full time/i.test(String(g.statusState || g.status || ""));
      if (!done) continue;
      const end = Number(g.endTimestamp || g.completedAt || g.endTime || (Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) + 3 * 3600 * 1000 : 0));
      if (!(end > Number(fetchedAt))) continue;
      const names = [g.homeFull, g.home, g.homeTeam?.displayName, g.homeTeam?.name, g.awayFull, g.away, g.awayTeam?.displayName, g.awayTeam?.name]
        .map(v => canonicalTeamKey(v || "")).filter(Boolean);
      if (names.some(n => n === tk || String(n ?? "").includes(String(tk ?? "")) || String(tk ?? "").includes(String(n ?? "")))) return true;
    }
    return false;
  }
  function isGameLogCacheFresh(record, opts = {}) {
    if (!record || !record.playerKey) return { fresh: false, reason: "missing" };
    const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    const ttlMs = Number.isFinite(Number(opts.ttlMs)) ? Number(opts.ttlMs) : GAME_LOG_CACHE_TTL_MS;
    const fetchedAt = Number(record.fetchedAt) || 0;
    const age = nowMs - fetchedAt;
    if (!(fetchedAt > 0) || age < 0 || age > ttlMs) return { fresh: false, reason: "ttl" };
    if (teamFinishedGameAfter(opts.teamHint || record.team || "", fetchedAt, opts.scores || state.scores || [])) {
      return { fresh: false, reason: "team-game-finished" };
    }
    return { fresh: true, reason: "cached", ageMs: age };
  }
  function hasTwoSidedPropPrice(p) {
    const has = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0;
    return has(p && p.overOdds) && has(p && p.underOdds);
  }
  function isActiveTwoSidedProp(p) {
    if (!p || typeof p !== "object") return false;
    if (p.skippedOneSided || p.skippedOneSidedAlt || p.isOut === true) return false;
    const label = String(p.lineDisplay || "");
    if (/\+$/.test(label) || /milestone/i.test(String(p.market || ""))) return false;
    const oddsType = String(p.oddsType || "").toLowerCase();
    if (oddsType === "goblin" || oddsType === "demon") return false;
    return hasTwoSidedPropPrice(p);
  }
  function selectPropHydrationTargets(propsList, opts = {}) {
    const maxPlayers = Math.max(0, Math.floor(Number(opts.maxPlayers) || 24));
    const forceAll = opts.forceAll === true;
    const sportCat = String(opts.sportCat || (opts.state && opts.state.sportCat) || "all").toLowerCase();
    const store = opts.ratingStore || ratingStore;
    const seen = new Set();
    const out = [];
    for (const p of (Array.isArray(propsList) ? propsList : [])) {
      if (!isActiveTwoSidedProp(p)) continue;
      if (sportCat && sportCat !== "all" && String(p.sport || "").toLowerCase() !== sportCat) continue;
      if (/^(esports|boxing)$/i.test(String(p.sport || ""))) continue;
      const clean = cleanPlayerLookupName(p.player || "");
      if (!clean || clean.includes("+") || /^unknown player$/i.test(clean)) continue;
      const pk = canonicalPlayerKey(clean);
      if (!pk || seen.has(pk)) continue;
      if (!forceAll && store && typeof store.playerStats?.get === "function") {
        const existing = store.playerStats.get(pk);
        if (existing && existing.espnResolved) continue;
      }
      seen.add(pk);
      out.push({ ...p, playerKey: pk, cleanPlayer: clean });
      if (out.length >= maxPlayers) break;
    }
    return out;
  }
  function playerNameSearchVariants(name = "") {
    const clean = cleanPlayerLookupName(name);
    const stripSuffix = (s) => s.replace(/\b(jr|sr|ii|iii|iv)\b\.?/gi, " ")
      .replace(/[^a-zA-Z0-9'\- ]/g, " ").replace(/\s+/g, " ").trim();
    const plain = stripSuffix(clean);
    const noDots = stripSuffix(clean.replace(/\./g, ""));
    const variants = [clean, plain, noDots];
    for (const base of [plain, noDots]) {
      if (!base) continue;
      const mapped = base.split(" ").map(t => PLAYER_SEARCH_ALIASES[t.toLowerCase()] || t).join(" ");
      variants.push(mapped.replace(/\b\w/g, ch => ch.toUpperCase()));
      variants.push(mapped);
    }
    return Array.from(new Set(variants.filter(Boolean)));
  }
  function athleteIdCacheKey(playerKey, teamKey) { return `${playerKey}|${teamKey || ""}`; }
  function _loadAthleteIdLocalStorage() {
    if (_athleteIdLsLoaded) return;
    _athleteIdLsLoaded = true;
    try {
      const raw = typeof localStorage !== "undefined" && localStorage ? localStorage.getItem(ATHLETE_ID_CACHE_LS_KEY) : null;
      if (!raw) return;
      const parsed = JSON.parse(raw);
      for (const rec of (Array.isArray(parsed) ? parsed : [])) {
        if (!rec || !rec.key || !rec.athleteId) continue;
        if (!_athleteIdMem.has(rec.key)) _athleteIdMem.set(rec.key, rec);
      }
    } catch (_) {}
  }
  function _openAthleteIdDb() {
    return new Promise(resolve => {
      if (typeof indexedDB === "undefined" || !indexedDB) { resolve(null); return; }
      try {
        const req = indexedDB.open(ATHLETE_ID_CACHE_DB, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (db && db.objectStoreNames && !db.objectStoreNames.contains(ATHLETE_ID_CACHE_STORE)) db.createObjectStore(ATHLETE_ID_CACHE_STORE, { keyPath: "key" });
        };
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }
  async function hydrateAthleteIdCache() {
    _loadAthleteIdLocalStorage();
    if (_athleteIdIdbHydrated) return;
    _athleteIdIdbHydrated = true;
    const db = await _openAthleteIdDb();
    if (!db) return;
    await new Promise(resolve => {
      try {
        const tx = db.transaction(ATHLETE_ID_CACHE_STORE, "readonly");
        const req = tx.objectStore(ATHLETE_ID_CACHE_STORE).getAll();
        req.onsuccess = () => {
          for (const rec of (Array.isArray(req.result) ? req.result : [])) {
            if (rec && rec.key && rec.athleteId && !_athleteIdMem.has(rec.key)) _athleteIdMem.set(rec.key, rec);
          }
          resolve();
        };
        req.onerror = () => resolve();
      } catch (_) { resolve(); }
    });
  }
  function getCachedAthleteId(playerName, teamHint = "", now = Date.now()) {
    _loadAthleteIdLocalStorage();
    const pk = canonicalPlayerKey(playerName);
    if (!pk) return null;
    const tk = canonicalTeamKey(teamHint || "");
    const keys = tk ? [athleteIdCacheKey(pk, tk), athleteIdCacheKey(pk, "")] : [athleteIdCacheKey(pk, "")];
    for (const key of keys) {
      const rec = _athleteIdMem.get(key);
      if (!rec || !rec.athleteId) continue;
      const age = now - Number(rec.savedAt || 0);
      if (age >= 0 && age <= ATHLETE_ID_CACHE_TTL_MS) return String(rec.athleteId);
      _athleteIdMem.delete(key);
    }
    // Team hint may arrive as full name or abbreviation; the athlete ID is
    // the same person, so accept a same-player record with a valid TTL.
    for (const [key, rec] of _athleteIdMem.entries()) {
      if (!rec || rec.playerKey !== pk || !rec.athleteId) continue;
      const age = now - Number(rec.savedAt || 0);
      if (age >= 0 && age <= ATHLETE_ID_CACHE_TTL_MS) return String(rec.athleteId);
      if (age > ATHLETE_ID_CACHE_TTL_MS) _athleteIdMem.delete(key);
    }
    return null;
  }
  function rememberAthleteId(playerName, teamHint, athleteId, displayName = "", now = Date.now()) {
    const pk = canonicalPlayerKey(playerName);
    if (!pk || !isValidEspnAthleteId(athleteId)) return null;
    try { _negativeAthleteIdLookups.delete(negativeAthleteKey(pk, canonicalTeamKey(teamHint || ""))); } catch (_) {}
    const key = athleteIdCacheKey(pk, canonicalTeamKey(teamHint || ""));
    const rec = { key, playerKey: pk, athleteId: String(athleteId), name: String(displayName || playerName || ""), savedAt: now };
    _athleteIdMem.set(key, rec);
    try {
      _loadAthleteIdLocalStorage();
      const rows = Array.from(_athleteIdMem.values()).sort((a, b) => Number(b.savedAt || 0) - Number(a.savedAt || 0)).slice(0, 500);
      if (typeof localStorage !== "undefined" && localStorage) localStorage.setItem(ATHLETE_ID_CACHE_LS_KEY, JSON.stringify(rows));
    } catch (_) {}
    void _openAthleteIdDb().then(db => {
      if (!db) return;
      try {
        const tx = db.transaction(ATHLETE_ID_CACHE_STORE, "readwrite");
        tx.objectStore(ATHLETE_ID_CACHE_STORE).put(rec);
      } catch (_) {}
    });
    return rec;
  }

  function parseEspnAthleteStatsJson(json, playerNameFallback, sportCat, league, athId, isPrevSeason = false, collector = null) {
    const emit = typeof collector === "function" ? collector : recordPlayerStatSample;
    let imported = 0, gp = null;
    const cats = Array.isArray(json?.categories) ? json.categories : [];
    const avgCats = cats.filter(c => /avg|average|per\s*game/i.test(String(c?.name || c?.displayName || "")));
    const targetCats = avgCats.length ? avgCats : cats.filter(c => !/total|career/i.test(String(c?.name || c?.displayName || "")));

    for (const cat of targetCats) {
      const labels = cat?.labels || cat?.names || [];
      if (!labels.length) continue;
      const catName = String(cat?.name || cat?.displayName || "");
      const catIsAvg = /avg|average|per\s*game/i.test(catName);
      const statRows = Array.isArray(cat?.statistics) && cat.statistics.length ? cat.statistics : [];
      const gpIdx = labels.findIndex(l => /^(GP|GAMES|GAMES PLAYED)$/i.test(String(l)));

      const emitRow = (vals, tag, prevFlag) => {
        if (!Array.isArray(vals) || !vals.length) return;
        let rowGp = null;
        if (gpIdx >= 0 && Number.isFinite(parseStatNumericValue(vals[gpIdx]))) {
          rowGp = parseStatNumericValue(vals[gpIdx]);
          if (!prevFlag) gp = rowGp;
        }
        labels.forEach((lbl, idx) => {
          if (idx === gpIdx) return;
          const num = parseStatNumericValue(vals[idx]);
          if (Number.isFinite(num)) {
            emit({
              player: playerNameFallback, sport: sportCat, league, marketKey: lbl, value: num,
              source: prevFlag ? "ESPN Last Season" : "ESPN Season Avg",
              isSeasonAvg: true, isPrevSeason: prevFlag, alreadyPerGame: catIsAvg, gamesPlayed: rowGp,
              espnAthleteId: athId, espnResolved: true, sampleKey: `avg|${athId}|${tag}|${lbl}`
            });
            imported++;
          }
        });
      };

      if (statRows.length >= 2 && !isPrevSeason) {
        // Record previous season first as prior, then current season
        emitRow(statRows[statRows.length - 2]?.stats || [], "prev", true);
        emitRow(statRows[statRows.length - 1]?.stats || [], "cur", false);
      } else if (statRows.length >= 1) {
        emitRow(statRows[statRows.length - 1]?.stats || [], isPrevSeason ? "prev" : "cur", isPrevSeason);
      } else if (Array.isArray(cat?.totals) && cat.totals.length) {
        emitRow(cat.totals, isPrevSeason ? "prev" : "cur", isPrevSeason);
      }
    }
    return { imported, gp };
  }

  function parseEspnGameLogJson(json, playerNameFallback = "ESPN Athlete", sportCat = "basketball", league = "NBA", athId = null, seasonTag = "cur", collector = null) {
    const emit = typeof collector === "function" ? collector : recordPlayerStatSample;
    let imported = 0, gpCount = 0;
    const isPrev = seasonTag === "prev";
    const playerName = json?.athlete?.displayName || playerNameFallback, teamName = json?.athlete?.team?.displayName || "";
    const labels = json?.labels || json?.names || [];
    const eventsMap = (json?.events && !Array.isArray(json.events) && typeof json.events === "object") ? json.events : null;
    const processRows = (rows, lbls) => {
      const rawList = Array.isArray(rows) ? rows : (rows && typeof rows === "object" ? Object.values(rows) : []);
      if (!rawList.length || !Array.isArray(lbls) || !lbls.length) return;
      const rowList = [...rawList].sort((a, b) => {
        const da = Date.parse(a?.gameDate || eventsMap?.[a?.eventId || a?.id]?.gameDate || "") || 0;
        const db = Date.parse(b?.gameDate || eventsMap?.[b?.eventId || b?.id]?.gameDate || "") || 0;
        return da - db;
      });
      gpCount = Math.max(gpCount, rowList.length);
      for (const ev of rowList) {
        const vals = ev?.stats || [], evId = ev?.eventId || ev?.id || Math.random().toString(36).slice(2, 8);
        if (!Array.isArray(vals) || !vals.length) continue;
        const haRaw = String(ev?.homeAway || ev?.homeAwayTeam || ev?.location || ev?.atVs || "").trim().toLowerCase();
        const homeAway = /^(home|vs\.?)$/.test(haRaw) ? "home" : (/^(away|@)$/.test(haRaw) ? "away" : null);
        lbls.forEach((lbl, idx) => {
          const num = parseStatNumericValue(vals[idx]);
          if (Number.isFinite(num)) {
            emit({
              player: playerName, team: teamName, sport: sportCat, league, marketKey: lbl, value: num,
              source: isPrev ? "ESPN Last Season GL" : "ESPN GameLog",
              isPrevSeason: isPrev, gamesPlayed: gpCount, espnAthleteId: athId, espnResolved: true,
              sampleKey: `gl|${seasonTag}|${evId}|${lbl}`, homeAway
            });
            imported++;
          }
        });
      }
    };
    if (json?.events && labels.length) processRows(json.events, labels);
    if (Array.isArray(json?.seasonTypes)) {
      for (const st of json.seasonTypes) {
        for (const cat of (st.categories || [])) {
          processRows(cat.events || [], cat.labels || cat.names || labels);
        }
      }
    }
    return { imported, playerName, gpCount };
  }

  async function refreshEspnSinglePlayer(playerName, sportCat, leagueCode, teamHint = "", espnAthleteIdHint = null, options = {}) {
    const cleanName = cleanPlayerLookupName(playerName);
    if (!cleanName || cleanName.includes("+") || cleanName === "Unknown Player") return false;
    if (/^(esports|boxing)$/i.test(String(sportCat || ""))) return false;

    await hydrateAthleteIdCache();
    const perReqTimeout = Math.max(4000, Math.min(20000, Number(state.dataSettings?.requestTimeoutMs) || 12000));
    const pk = canonicalPlayerKey(cleanName), known = KNOWN_ESPN_ATHLETE_IDS[pk];
    const teamKey = canonicalTeamKey(teamHint || "");
    const negKey = negativeAthleteKey(pk, teamKey);
    const reportOutcome = (status) => { if (typeof options.onOutcome === "function") { try { options.onOutcome(status); } catch (_) {} } };
    if (!options.skipCache) {
      const cached = await readGameLogCache(pk);
      if (cached) {
        const freshness = isGameLogCacheFresh(cached, { teamHint, nowMs: options.nowMs, scores: options.scores || state.scores || [] });
        if (freshness.fresh && Array.isArray(cached.samples) && cached.samples.length) {
          for (const sample of cached.samples) recordPlayerStatSample(sample);
          logTerminal("CACHE", `ESPN game log cache hit for ${cleanName} (${cached.samples.length} samples, age ${Math.round((freshness.ageMs || 0) / 60000)}m).`);
          return true;
        }
      }
    }
    // Never trust a hint blindly: rows sometimes carry a display name such as
    // "Viggo Bjorck" in the athlete id field. Only numeric IDs may reach a URL.
    const numericHint = isValidEspnAthleteId(espnAthleteIdHint) ? String(espnAthleteIdHint).trim() : null;
    const numericProfileId = [ratingStore.playerStats.get(`${sportCat}|${pk}`)?.espnAthleteId, ratingStore.playerStats.get(pk)?.espnAthleteId, known?.id]
      .map(v => (isValidEspnAthleteId(v) ? String(v).trim() : null)).find(Boolean) || null;
    let athId = numericHint || numericProfileId || getCachedAthleteId(pk, teamHint);
    if (!athId && _negativeAthleteIdLookups.has(negKey)) {
      reportOutcome("skippedNoId");
      return false;
    }
    if (athId && _negativeAthleteIds.has(String(athId).trim())) {
      _negativeAthleteIdLookups.add(negKey);
      reportOutcome("skippedNoId");
      return false;
    }
    const norm = normalizeEspnLeagueSlug(leagueCode, sportCat);
    const sp = known?.sport || norm.sport, lg = known?.league || norm.league;
    const collectedSamples = [];
    const collector = (payload) => { collectedSamples.push(payload); recordPlayerStatSample(payload); };
    // Alternate ESPN league slug from search hit or cached profile, used when
    // the primary Common v3 shard 404s for this athlete.
    let searchSlug = null;

    if (!athId) {
      try {
        const wantedNames = new Set(playerNameSearchVariants(cleanName).map(v => canonicalPlayerKey(v)));
        const matchesTeam = (it) => {
          if (!teamKey) return false;
          const candTeam = [it.team?.displayName, it.team?.shortDisplayName, it.team?.abbreviation, it.subtitle, it.description]
            .map(v => canonicalTeamKey(v || ""))
            .filter(Boolean);
          return candTeam.some(ct => ct === teamKey || ct.includes(teamKey) || teamKey.includes(ct));
        };
        const nameOf = (it) => it?.displayName || it?.fullName || it?.name || it?.athlete?.displayName || "";
        const matchesName = (it) => {
          const cn = canonicalPlayerKey(nameOf(it));
          return Boolean(cn) && wantedNames.has(cn);
        };
        let hit = null;
        for (const query of playerNameSearchVariants(cleanName)) {
          const searchJson = await fetchJsonWithRetry(`https://site.web.api.espn.com/apis/common/v3/search?query=${encodeURIComponent(query)}&limit=25&type=player`, perReqTimeout, { label: `${sp}/${lg} search` });
          const candidates = [
            ...(Array.isArray(searchJson?.items) ? searchJson.items : []),
            ...(Array.isArray(searchJson?.results) ? searchJson.results.flatMap(r => r.contents || []) : [])
          ].filter(it => extractEspnAthleteId(it));
          const byLeague = candidates.filter(it => (!it.sport || String(it.sport).toLowerCase() === sp) && (!it.league || String(it.league).toLowerCase() === lg));
          const pool = byLeague.length ? byLeague : candidates.filter(it => !it.sport || String(it.sport).toLowerCase() === sp);
          const scored = pool.filter(matchesName);
          // Tolerant fallback: same last name + first initial, only when the
          // team matches (or there is a single confident candidate).
          const nameTokens = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().split(/\s+/).filter(Boolean);
          const wantTokens = nameTokens(cleanName);
          const looseScored = scored.length ? [] : pool.filter(it => {
            const got = nameTokens(nameOf(it));
            if (!wantTokens.length || !got.length) return false;
            if (wantTokens[wantTokens.length - 1] !== got[got.length - 1] || wantTokens[0][0] !== got[0][0]) return false;
            return teamKey ? matchesTeam(it) : false;
          });
          const effectiveScored = scored.length ? scored : looseScored;
          // Match on normalized name + team abbreviation before falling back.
          if (teamKey) {
            hit = effectiveScored.find(matchesTeam) || (effectiveScored.length === 1 ? effectiveScored[0] : null);
          } else if (effectiveScored.length === 1) {
            hit = effectiveScored[0];
          } else if (!effectiveScored.length && pool.length === 1 && !pool.some(it => nameOf(it))) {
            hit = pool[0];
          }
          if (hit) {
            const hitSport = String(hit.sport || "").trim().toLowerCase();
            const hitLeague = String(hit.league || hit.leagueSlug || "").trim().toLowerCase();
            if (/^[a-z0-9]+(?:\.[a-z0-9]+)?$/.test(hitLeague) && (hitSport || sp)) {
              searchSlug = [hitSport || sp, hitLeague];
            }
            break;
          }
          if (!teamKey && scored.length > 1 && query === playerNameSearchVariants(cleanName)[0]) {
            logTerminal("WARN", `Ambiguous ESPN athlete search for ${cleanName} (${scored.length} matches, no team hint).`, "warn");
          }
        }
        const extracted = extractEspnAthleteId(hit);
        if (extracted) {
          athId = extracted;
          rememberAthleteId(pk, teamHint, athId, nameOf(hit) || cleanName);
          logTerminal("PARSE", `Resolved ESPN Athlete ID #${athId} for ${cleanName}${teamHint ? ` (${teamHint})` : ""}.`);
        }
      } catch (_) {}
    }
    if (!isValidEspnAthleteId(athId)) {
      // No numeric ID: skip Common v3 cleanly and remember the miss for this session.
      athId = null;
      _negativeAthleteIdLookups.add(negKey);
      logTerminal("PARSE", `Player stats skipped (no numeric ESPN athlete ID): ${cleanName}.`);
      reportOutcome("skippedNoId");
      return false;
    }
    athId = String(athId).trim();
    let sawHttpError = false;

    let resolvedAny = false;
    const curYr = new Date().getFullYear();
    const settleFetch = (p) => Promise.resolve(p).then(
      value => ({ status: "fulfilled", value, reason: undefined }),
      reason => ({ status: "rejected", value: undefined, reason })
    );
    const baseAthleteUrl = `https://site.web.api.espn.com/apis/common/v3/sports/${sp}/${lg}/athletes/${athId}`;
    const curGlPromise = settleFetch(fetchJsonWithRetry(`${baseAthleteUrl}/gamelog`, perReqTimeout, { label: `${sp}/${lg} gamelog` }));
    const mainStatsPromise = settleFetch(fetchJsonWithRetry(`${baseAthleteUrl}/stats`, perReqTimeout, { label: `${sp}/${lg} stats` }));
    const overviewPromise = settleFetch(fetchJsonWithRetry(`${baseAthleteUrl}/overview`, perReqTimeout, { label: `${sp}/${lg} overview` }));
    const curGlRes = await curGlPromise;
    if (curGlRes.status === "rejected") sawHttpError = true;
    // Read the season list from the current game log so winter leagues (NBA/NHL)
    // request the real prior season and players without one skip the request.
    const curGlValue = curGlRes.status === "fulfilled" ? curGlRes.value : null;
    const seasonFilter = Array.isArray(curGlValue?.filters) ? curGlValue.filters.find(f => f && f.name === "season" && Array.isArray(f.options)) : null;
    const seasonOptions = (seasonFilter?.options || [])
      .map(o => ({ value: Number(o?.value), label: String(o?.displayValue || o?.value || "") }))
      .filter(o => Number.isFinite(o.value) && o.value > 0);
    const currentSeasonValue = Number(seasonFilter?.value);
    const priorSeasons = seasonOptions.filter(o => !Number.isFinite(currentSeasonValue) || o.value < currentSeasonValue)
      .sort((a, b) => b.value - a.value);
    const prevSeason = seasonFilter ? (priorSeasons[0] || null) : { value: curYr - 1, label: String(curYr - 1) };
    const prevYr = prevSeason ? prevSeason.value : null;
    const curSeasonYr = Number.isFinite(currentSeasonValue) ? currentSeasonValue : curYr;
    const prevGlRes = prevYr === null
      ? { status: "fulfilled", value: null }
      : await settleFetch(fetchJsonWithRetry(`${baseAthleteUrl}/gamelog?season=${prevYr}`, perReqTimeout, { label: `${sp}/${lg} prior gamelog` }));

    if (prevGlRes.status === "fulfilled" && prevGlRes.value) {
      const { imported, gpCount } = parseEspnGameLogJson(prevGlRes.value, cleanName, sp, lg.toUpperCase(), athId, "prev", collector);
      if (imported > 0) { resolvedAny = true; logTerminal("PARSE", `${cleanName} (${prevSeason.label || prevYr} GL): ${imported} stats, GP=${gpCount}`); }
    }
    if (curGlRes.status === "fulfilled" && curGlRes.value) {
      const { imported, gpCount } = parseEspnGameLogJson(curGlRes.value, cleanName, sp, lg.toUpperCase(), athId, "cur", collector);
      if (imported > 0) { resolvedAny = true; logTerminal("PARSE", `${cleanName} (${lg.toUpperCase()} Current GL): ${imported} stats, GP=${gpCount}`); }
    }
    const [mainStatsRes, overviewRes] = await Promise.all([mainStatsPromise, overviewPromise]);
    if (mainStatsRes.status === "rejected" || overviewRes.status === "rejected") sawHttpError = true;
    if (mainStatsRes.status === "fulfilled" && mainStatsRes.value) {
      const { imported, gp } = parseEspnAthleteStatsJson(mainStatsRes.value, cleanName, sp, lg.toUpperCase(), athId, false, collector);
      if (imported > 0) { resolvedAny = true; logTerminal("PARSE", `${cleanName} Season & Last-Season Avgs: ${imported} metrics${gp ? `, GP=${gp}` : ""}`); }
    } else {
      // Explicit fallback for current + previous season stats
      for (const yr of [prevYr, curSeasonYr].filter((v, i, a) => v !== null && a.indexOf(v) === i)) {
        try {
          const stJson = await fetchJsonWithRetry(`https://site.web.api.espn.com/apis/common/v3/sports/${sp}/${lg}/athletes/${athId}/stats?season=${yr}`, perReqTimeout, { label: `${sp}/${lg} season stats` });
          const { imported } = parseEspnAthleteStatsJson(stJson, cleanName, sp, lg.toUpperCase(), athId, yr === prevYr, collector);
          if (imported > 0) resolvedAny = true;
        } catch (_) {}
      }
    }
    if (overviewRes.status === "fulfilled" && overviewRes.value) {
      const ov = overviewRes.value;
      if (ov.statistics) {
        const { imported } = parseEspnAthleteStatsJson({ categories: [ov.statistics] }, cleanName, sp, lg.toUpperCase(), athId, false, collector);
        if (imported > 0) resolvedAny = true;
      }
      if (ov.gameLog) {
        const { imported } = parseEspnGameLogJson(ov.gameLog, cleanName, sp, lg.toUpperCase(), athId, "cur", collector);
        if (imported > 0) resolvedAny = true;
      }
    }
    // If the primary Common v3 shard returned nothing, retry once on the
    // alternate sport/league slug reported by the athlete search so more of
    // the 24 hydration targets resolve (19/24 -> 24/24).
    let altSlug = searchSlug && (searchSlug[0] !== sp || searchSlug[1] !== lg) ? searchSlug : null;
    if (!altSlug && !resolvedAny && athId) {
      const cachedEntry = ratingStore.playerStats.get(`${sportCat}|${pk}`) || ratingStore.playerStats.get(pk);
      const altNorm = cachedEntry && cachedEntry.league ? normalizeEspnLeagueSlug(cachedEntry.league, cachedEntry.sport || sportCat) : null;
      if (altNorm && (altNorm.sport !== sp || altNorm.league !== lg)) altSlug = [altNorm.sport, altNorm.league];
    }
    if (!resolvedAny && athId && altSlug) {
      const [asp, alg] = altSlug;
      const baseAlt = `https://site.web.api.espn.com/apis/common/v3/sports/${asp}/${alg}/athletes/${athId}`;
      try {
        const prevYrAlt = prevYr;
        const glAlt = await fetchJsonWithRetry(`${baseAlt}/gamelog${prevYrAlt ? `?season=${prevYrAlt}` : ""}`, perReqTimeout, { label: `${asp}/${alg} prior gamelog fallback` }).catch(() => null);
        if (glAlt) {
          const { imported } = parseEspnGameLogJson(glAlt, cleanName, sp, lg.toUpperCase(), athId, "prev", collector);
          if (imported > 0) resolvedAny = true;
        }
        const curAlt = await fetchJsonWithRetry(`${baseAlt}/gamelog`, perReqTimeout, { label: `${asp}/${alg} gamelog fallback` }).catch(() => null);
        if (curAlt) {
          const { imported } = parseEspnGameLogJson(curAlt, cleanName, sp, lg.toUpperCase(), athId, "cur", collector);
          if (imported > 0) resolvedAny = true;
        }
        const stAlt = await fetchJsonWithRetry(`${baseAlt}/stats`, perReqTimeout, { label: `${asp}/${alg} stats fallback` }).catch(() => null);
        if (stAlt) {
          const { imported } = parseEspnAthleteStatsJson(stAlt, cleanName, sp, lg.toUpperCase(), athId, false, collector);
          if (imported > 0) resolvedAny = true;
        }
      } catch (_) {}
    }
    if (!resolvedAny && athId) {
      try {
        const coreV3 = await fetchJsonWithRetry(`https://sports.core.api.espn.com/v3/sports/${sp}/${lg}/athletes/${athId}`, perReqTimeout, { label: `${sp}/${lg} core v3` });
        if (coreV3?.statistics) {
          const { imported } = parseEspnAthleteStatsJson(coreV3, cleanName, sp, lg.toUpperCase(), athId, false, collector);
          if (imported > 0) resolvedAny = true;
        }
      } catch (_) {}
    }
    if (!resolvedAny && athId) {
      try {
        const coreV2 = await fetchJsonWithRetry(`https://sports.core.api.espn.com/v2/sports/${sp}/leagues/${lg}/athletes/${athId}/statistics`, perReqTimeout, { label: `${sp}/${lg} core v2` });
        if (coreV2?.splits) {
          const { imported } = parseEspnAthleteStatsJson({ categories: [coreV2.splits] }, cleanName, sp, lg.toUpperCase(), athId, false, collector);
          if (imported > 0) resolvedAny = true;
        }
      } catch (_) {}
    }
    if (!resolvedAny && athId) {
      try {
        const statLog = await fetchJsonWithRetry(`https://sports.core.api.espn.com/v2/sports/${sp}/leagues/${lg}/athletes/${athId}/statisticslog`, perReqTimeout, { label: `${sp}/${lg} statlog` });
        const entries = Array.isArray(statLog?.entries) ? statLog.entries.slice(0, 3) : [];
        for (const ent of entries) {
          const statRef = ent?.statistics?.[0]?.statistics?.$ref || ent?.statistics?.$ref;
          if (!statRef) continue;
          const refJson = await fetchJsonWithRetry(toHttpsUrl(statRef), perReqTimeout, { label: `${sp}/${lg} stat ref` }).catch(() => null);
          if (refJson?.splits) {
            const { imported } = parseEspnAthleteStatsJson({ categories: [refJson.splits] }, cleanName, sp, lg.toUpperCase(), athId, false, collector);
            if (imported > 0) resolvedAny = true;
          }
        }
      } catch (_) {}
    }
    if (!resolvedAny && athId) {
      logTerminal("WARN", `ESPN Common v3 unresolved for ${cleanName} (${sp}/${lg}, athlete ${athId}).`, "warn");
    }
    if (resolvedAny && collectedSamples.length) {
      const record = {
        playerKey: pk, player: cleanName, team: teamHint || ratingStore.playerStats.get(pk)?.team || "",
        sport: sportCat || "", league: leagueCode || "", athleteId: athId || null,
        fetchedAt: Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now(),
        samples: collectedSamples
      };
      if (options && options.batchLogs === true) _pendingGameLogRecords.push(record);
      else await writeGameLogCache(record);
    }
    if (!resolvedAny && sawHttpError) { _negativeAthleteIdLookups.add(negKey); if (athId) _negativeAthleteIds.add(String(athId).trim()); }
    reportOutcome(resolvedAny ? "synced" : (sawHttpError ? "httpError" : "unresolved"));
    return resolvedAny;
  }

  async function refreshAllTrackedPlayers(propsList, maxPlayers = 100, forceAll = false, options = {}) {
    const btn = document.getElementById("btnRefreshAllProps");
    if (btn && forceAll) { btn.disabled = true; btn.textContent = "Syncing Stats..."; }
    try {
      const sf = (typeof window !== "undefined" && window.SharpFeed) || (typeof globalThis !== "undefined" && globalThis.SharpFeed) || null;
      const feedUrl = String((state.dataSettings && state.dataSettings.sharpFeedUrl) || (state.settings && state.settings.sharpFeedUrl) || "").trim();
      if (!state._baselineCache) state._baselineCache = { hydratedAt: 0, pushedAt: 0 };
      // Rehydrate cached static player baselines (season/rolling averages) from
      // Worker D1 once per page load instead of re-fetching every prop row.
      if (sf && feedUrl && typeof sf.fetchPlayerBaselines === "function" && !state._baselineCache.hydratedAt) {
        state._baselineCache.hydratedAt = Date.now();
        try {
          const cached = await sf.fetchPlayerBaselines(feedUrl, { limit: 5000, fetchImpl: typeof fetch === "function" ? fetch : null });
          let merged = 0;
          for (const b of (Array.isArray(cached?.baselines) ? cached.baselines : [])) {
            const entry = b && b.payload && b.payload.entry ? b.payload.entry : (b && b.payload && b.payload.stats ? b.payload : null);
            if (!entry || !b.baselineKey) continue;
            const key = String(b.baselineKey).toLowerCase();
            const cur = ratingStore.playerStats.get(key);
            if (!cur || !cur.espnResolved || !cur.stats || !Object.keys(cur.stats).length) {
              ratingStore.playerStats.set(key, entry);
              merged++;
            }
          }
          if (merged) logTerminal("CACHE", `Player baselines rehydrated from server cache (${merged} athletes).`);
        } catch (_) {}
      }
      const combined = [...(Array.isArray(propsList) ? propsList : []), ...(Array.isArray(state.betBetterProps) ? state.betBetterProps : [])];
      // Hydrate ONLY unique normalized player_key values from active TWO-SIDED
      // props. One-sided alt/milestone rows have no game-log model and are skipped.
      const uniquePlayers = selectPropHydrationTargets(combined, {
        maxPlayers, forceAll, sportCat: state.sportCat, state, ratingStore
      });
      if (!uniquePlayers.length) {
        logTerminal("ENGINE", "No additional ESPN-supported athletes queued for sync in current view.");
        return;
      }
      const syncConc = Math.max(2, Math.min(6, Number(state.dataSettings && state.dataSettings.maxConcurrency) || 6));
      logTerminal("ENGINE", `Syncing ESPN player stats for ${uniquePlayers.length} athletes (two-sided player keys, concurrency=${syncConc})...`);
      let resolvedCount = 0, cursor = 0;
      const workers = Array.from({ length: Math.min(syncConc, uniquePlayers.length) }, async () => {
        while (cursor < uniquePlayers.length) {
          const idx = cursor++;
          const p = uniquePlayers[idx];
          if (await refreshEspnSinglePlayer(p.cleanPlayer || p.player, p.sport, p.league, p.team, p.espnAthleteId, { skipCache: forceAll, batchLogs: true })) resolvedCount++;
        }
      });
      await Promise.all(workers);
      await flushPendingGameLogRecords();
      logTerminal("PARSE", `Player Refresh complete: ${resolvedCount}/${uniquePlayers.length} athletes resolved from ESPN API (profile cache ${ratingStore.playerStats.size} keys).`);
      // Push refreshed static player baselines back to the Worker D1 cache.
      if (sf && feedUrl && typeof sf.pushPlayerBaselines === "function" && Date.now() - (state._baselineCache.pushedAt || 0) > 300000) {
        try {
          const baselines = [];
          for (const p of uniquePlayers.slice(0, 200)) {
            const key = canonicalPlayerKey(p.player);
            const entry = ratingStore.playerStats.get(key);
            if (!entry) continue;
            const statVals = Object.values(entry.stats || {});
            const first = statVals[0] || null;
            const recent = first && Array.isArray(first.recentVals) ? first.recentVals.slice(-5).map(Number).filter(Number.isFinite) : [];
            baselines.push({
              baselineKey: key, sport: p.sport || entry.sport || "", league: p.league || entry.league || "",
              player: entry.player || p.player, normalizedPlayer: key, team: entry.team || p.team || "",
              gamesPlayed: entry.gamesPlayed ?? null,
              per36: first && Number.isFinite(Number(first.per36)) ? Number(first.per36) : null,
              usage: first && Number.isFinite(Number(first.usage)) ? Number(first.usage) : null,
              seasonAvg: first && Number.isFinite(Number(first.avg)) ? Number(first.avg) : null,
              rollingAvg: recent.length ? Number((recent.reduce((a, b) => a + b, 0) / recent.length).toFixed(2)) : null,
              sd: first && Number.isFinite(Number(first.sd)) ? Number(first.sd) : null,
              payload: { entry }
            });
          }
          if (baselines.length) {
            state._baselineCache.pushedAt = Date.now();
            void sf.pushPlayerBaselines(feedUrl, baselines, { fetchImpl: typeof fetch === "function" ? fetch : null });
          }
        } catch (_) {}
      }
      state.providerSync.espnStats = resolvedCount > 0
        ? { status: "ok", detail: `${resolvedCount}/${uniquePlayers.length}` }
        : { status: uniquePlayers.length ? "warn" : "idle", detail: `${resolvedCount}/${uniquePlayers.length}` };
      if (!options || !options.skipPostSync) {
        if (typeof QE.evaluateAllPropsAsync === "function") await QE.evaluateAllPropsAsync();
        else evaluateAllProps();
        buildTeamAndPropFeatureStore(state.scores, state.props);
        saveDataCache();
        renderProviderSyncBadge();
        renderAll();
      }
    } finally {
      if (btn && forceAll) { btn.disabled = false; btn.textContent = "Sync ESPN Player Stats"; }
    }
  }




  function normalizeLocalFdrAlpha(alpha) {
    const raw = Number(alpha);
    return Number.isFinite(raw) && raw >= 0 && raw <= 1 ? raw : 0.05;
  }

  function localControlFalseDiscoveryRate(pValues, alpha = 0.05) {
    if (!Array.isArray(pValues) || pValues.length === 0) return [];
    const a = normalizeLocalFdrAlpha(alpha);
    const n = pValues.length;
    const indexed = pValues.map((p, idx) => {
      const missing = p === null || p === undefined || p === "";
      const num = missing ? NaN : Number(p);
      const safe = Number.isFinite(num) ? Math.min(1, Math.max(0, num)) : 1;
      return { p: safe, idx };
    }).sort((left, right) => left.p - right.p || left.idx - right.idx);
    let maxRank = -1;
    if (a > 0) {
      for (let i = 0; i < n; i++) {
        if (indexed[i].p <= ((i + 1) / n) * a) maxRank = i;
      }
    }
    const qValues = new Array(n);
    let runningQ = 1;
    for (let i = n - 1; i >= 0; i--) {
      runningQ = Math.min(runningQ, (indexed[i].p * n) / (i + 1));
      qValues[i] = Math.min(1, Math.max(0, runningQ));
    }
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      out[indexed[i].idx] = {
        pValue: indexed[i].p,
        qValue: qValues[i],
        rank: i + 1,
        criticalThreshold: ((i + 1) / n) * a,
        isSignificant: i <= maxRank
      };
    }
    return out;
  }

  function localEvaluateBacktestFdr(roiPValue, clvPValue, alpha = 0.05) {
    const resolvedAlpha = normalizeLocalFdrAlpha(alpha);
    const results = localControlFalseDiscoveryRate([roiPValue, clvPValue], resolvedAlpha);
    const roi = results[0] || null;
    const clv = results[1] || null;
    return {
      method: "benjamini-hochberg",
      alpha: resolvedAlpha,
      tests: 2,
      roi,
      clv,
      roiSignificant: Boolean(roi && roi.isSignificant),
      clvSignificant: Boolean(clv && clv.isSignificant)
    };
  }

  function localEvaluateHypothesisFdr(tests, alpha = 0.05) {
    const rows = (Array.isArray(tests) ? tests : []).filter(t => t && typeof t === "object");
    const resolvedAlpha = normalizeLocalFdrAlpha(alpha);
    const results = localControlFalseDiscoveryRate(rows.map(t => t.pValue), resolvedAlpha);
    const hypotheses = rows.map((t, i) => {
      const r = results[i] || null;
      return {
        id: String(t.id === undefined || t.id === null ? `hypothesis-${i + 1}` : t.id),
        label: String(t.label === undefined || t.label === null ? (t.id ?? `Hypothesis ${i + 1}`) : t.label),
        family: String(t.family === undefined || t.family === null ? "overall" : t.family),
        pValue: r ? r.pValue : 1,
        qValue: r ? r.qValue : 1,
        rank: r ? r.rank : null,
        criticalThreshold: r ? r.criticalThreshold : 0,
        isSignificant: Boolean(r && r.isSignificant)
      };
    });
    const byId = {};
    for (const h of hypotheses) byId[h.id] = h;
    return {
      method: "benjamini-hochberg",
      alpha: resolvedAlpha,
      tests: hypotheses.length,
      hypotheses,
      byId,
      significantCount: hypotheses.filter(h => h.isSignificant).length,
      families: Array.from(new Set(hypotheses.map(h => h.family)))
    };
  }

  const _wfBacktestCache = new Map();
  function runEspnWalkForwardBacktest(gamesList = state.scores, minEdgePct = 2.0, options = {}) {
    const slipRaw = options && options.slippageHaircutPct;
    const fdrAlpha = normalizeLocalFdrAlpha(options && options.fdrAlpha);
    const slippageHaircutPct = slipRaw !== null && slipRaw !== undefined && slipRaw !== "" && Number.isFinite(Number(slipRaw))
      ? clamp(Number(slipRaw), 0, 1) : 0.005;
    const trialsRaw = Number(options && options.numTestedHypotheses);
    const numTestedHypotheses = Number.isFinite(trialsRaw) && trialsRaw >= 1 ? Math.floor(trialsRaw) : 12;
    const validCompleted = SU && typeof SU.isValidCompletedGame === "function" ? SU.isValidCompletedGame : (g => Boolean(g && isGameConcluded(g)));
    const completed = dedupeGamesList(gamesList)
      .filter(g => validCompleted(g) && /ESPN/i.test(String(g.source || "")) && Number.isFinite(Number(g.homeScore)) && Number.isFinite(Number(g.awayScore)) && Number(g.homeScore) !== Number(g.awayScore))
      .sort((a, b) => (a.startTimestamp || 0) - (b.startTimestamp || 0));
    const datasetSource = gamesList === state.scores ? "state.scores" : "custom";

    // Real archived odds fallback: live completed scores often carry no ML.
    // Use ESPN Core open/close records already in the local odds archive
    // (including the bundled real seed) before marking a game unpaired.
    const validMl = (v) => {
      const n = Number(v);
      return Number.isFinite(n) && n !== 0 && Math.abs(n) >= 100 && Math.abs(n) <= 1000000 ? n : null;
    };
    const archiveLookup = new Map();
    const hostStateForArchive = _host && typeof _host.getState === "function" ? _host.getState() : null;
    const memoryArchive = (typeof globalThis !== "undefined" && globalThis.OddsArchive && typeof globalThis.OddsArchive.getMemoryRecords === "function")
      ? globalThis.OddsArchive.getMemoryRecords() : null;
    for (const list of [state._archiveRecords, hostStateForArchive && hostStateForArchive._archiveRecords, memoryArchive]) {
      if (!Array.isArray(list)) continue;
      for (const rec of list) {
        if (!rec || typeof rec !== "object" || rec.eventId === undefined || rec.eventId === null) continue;
        const primary = rec.primary && typeof rec.primary === "object" ? rec.primary : null;
        const books = Array.isArray(rec.books) ? rec.books : [];
        const b0 = books.find(x => x && (validMl(x.openHomeMl ?? x.homeMl) !== null && validMl(x.openAwayMl ?? x.awayMl) !== null)) || books[0] || null;
        const openH = validMl(rec.open && rec.open.homeMl) ?? validMl(b0 && b0.openHomeMl) ?? validMl(primary && primary.homeMl) ?? validMl(b0 && b0.homeMl);
        const openA = validMl(rec.open && rec.open.awayMl) ?? validMl(b0 && b0.openAwayMl) ?? validMl(primary && primary.awayMl) ?? validMl(b0 && b0.awayMl);
        if (openH === null || openA === null) continue;
        const closeH = validMl(rec.close && rec.close.homeMl) ?? validMl(b0 && b0.closeHomeMl) ?? openH;
        const closeA = validMl(rec.close && rec.close.awayMl) ?? validMl(b0 && b0.closeAwayMl) ?? openA;
        const score = (rec.hasOpenClose ? 4 : 0) + (validMl(rec.close && rec.close.homeMl) !== null ? 2 : 0) + (/open-close/i.test(String(rec.archiveKind || "")) ? 1 : 0) + ((Number(rec.capturedAtMs) || 0) / 1e15);
        const key = String(rec.eventId);
        const prev = archiveLookup.get(key);
        if (!prev || score > prev.score) archiveLookup.set(key, { score, openH, openA, closeH: closeH ?? openH, closeA: closeA ?? openA });
      }
    }

    // Pinnacle closes from the sharp feed fill missing market closes and give
    // the residual model its sharp prior without adding another API call.
    const SF = getSharpFeedClient();
    const sharpCloseEvents = [];
    if (SF && typeof SF.matchSharpEventToGame === "function") {
      const sfState = _host && typeof _host.getState === "function" ? _host.getState() : state;
      const rawFeed = options && options.sharpFeed ? options.sharpFeed : (sfState && sfState.sharpFeed);
      const rawEvents = Array.isArray(rawFeed) ? rawFeed : (rawFeed && Array.isArray(rawFeed.events) ? rawFeed.events : []);
      for (const raw of rawEvents) {
        if (!raw || typeof raw !== "object") continue;
        const ev = raw.eventKey && raw.closing && (raw.home || raw.homeTeam) && raw.sport
          ? raw
          : (typeof SF.normalizeSharpEvent === "function" ? SF.normalizeSharpEvent(raw) : null);
        if (!ev || !ev.closing) continue;
        if (validMl(ev.closing.homeMl) === null || validMl(ev.closing.awayMl) === null) continue;
        sharpCloseEvents.push(ev);
      }
    }
    const PIN_CLOSE_MAX_DIFF_MS = 12 * 3600 * 1000;
    const pinnacleCloseForGame = (g) => {
      if (!SF || !sharpCloseEvents.length || !g) return null;
      const gs = Number(g.startTimestamp) || 0;
      if (!(gs > 0)) return null;
      const candidates = [];
      for (const ev of sharpCloseEvents) {
        if (!SF.matchSharpEventToGame(ev, g)) continue;
        const evMs = Number(ev.startMs);
        if (!Number.isFinite(evMs) || evMs <= 0) continue;
        const diff = Math.abs(evMs - gs);
        if (diff <= PIN_CLOSE_MAX_DIFF_MS) candidates.push({ ev, diff });
      }
      if (!candidates.length) return null;
      candidates.sort((a, b) => a.diff - b.diff);
      const best = candidates[0];
      // Reject ambiguous matches when two Pinnacle events for the same teams
      // sit within an hour of each other (for example a back-to-back series)
      // and publish different closing prices.
      if (candidates.length > 1 && (candidates[1].diff - best.diff) < 3600000) {
        const sameQuote = validMl(candidates[1].ev.closing && candidates[1].ev.closing.homeMl) === validMl(best.ev.closing && best.ev.closing.homeMl) &&
          validMl(candidates[1].ev.closing && candidates[1].ev.closing.awayMl) === validMl(best.ev.closing && best.ev.closing.awayMl);
        if (!sameQuote) return null;
      }
      return best.ev;
    };

    const wfElo = new Map(), wfGlicko = new Map(), wfStats = new Map();
    const equityCurve = [{ label: "Start", flatUnits: 0, kellyPct: 0 }];
    const bySport = new Map();
    const byLeague = new Map();
    const pairedBrierDiffs = [];
    const evaluatedGames = [];
    const separateRows = [];
    const sharpPairedBrierDiffs = [], sharpPairedLogLossDiffs = [], sharpGameClvValues = [];
    let brierSum = 0, mktBrierSum = 0, mktBrierCount = 0, mktLogLossSum = 0, logLossSum = 0, pairedModelBrierSum = 0, totalGames = 0;
    const wfModelPreds = [], wfOutcomes = [], wfMarketPreds = [], wfMarketOutcomes = [], wfPairedModelPreds = [];
    let bets = 0, wins = 0, flatProfit = 0, grossWinU = 0, grossLossU = 0, edgeSum = 0, kellyBankroll = 100, peakKelly = 100, maxDdPct = 0, clvSum = 0, clvCount = 0; const unitReturns = [], clvValues = [], clvRecords = [];
    const evBuckets = ["0–3%", "3–6%", "6–10%", "10%+"].map(label => ({ label, n: 0, wins: 0, profit: 0, clvSum: 0, clvN: 0 }));
    const sitStats = {
      weather: { bets: 0, wins: 0, profit: 0 },
      altitude: { bets: 0, wins: 0, profit: 0 },
      qbInjury: { bets: 0, wins: 0, profit: 0 }
    };
    const minEdge = Number(minEdgePct) || 0;
    const archiveRecordCount = Array.isArray(state._archiveRecords) ? state._archiveRecords.length
      : (Array.isArray(memoryArchive) ? memoryArchive.length : 0);
    const datasetSignature = backtestDatasetSignature(completed, {
      pregameSnapshots: state.pregameSnapshots,
      bbWeight: state.settings.bbWeight,
      kellyMult: state.settings.kellyMult,
      archiveCount: archiveRecordCount,
      minEdge,
      sharpFeed: (() => {
        const sf = _host && typeof _host.getState === "function" ? _host.getState() : state;
        return sf && sf.sharpFeed ? sf.sharpFeed : (options && options.sharpFeed ? options.sharpFeed : null);
      })()
    });
    let _ah = 2166136261 >>> 0;
    for (const [ek, ev] of Array.from(archiveLookup.entries()).sort((a, b) => String(a[0]).localeCompare(String(b[0])))) {
      const s = `${ek}|${ev.openH}|${ev.openA}|${ev.closeH}|${ev.closeA};`;
      for (let i = 0; i < s.length; i++) { _ah ^= s.charCodeAt(i); _ah = Math.imul(_ah, 16777619); }
    }
    const _btCacheKey = `${datasetSignature}|minEdge=${minEdge}|slip=${slippageHaircutPct}|fdr=${fdrAlpha}|trials=${numTestedHypotheses}|arch=${archiveLookup.size}:${_ah >>> 0}|sharp=${sharpCloseEvents.length}`;
    if (!(options && options.force) && _wfBacktestCache.has(_btCacheKey)) return _wfBacktestCache.get(_btCacheKey);

    for (const g of completed) {
      const sport = g.sport || "other";
      const hKey = `${sport}:${normalizeTeamKey(g.homeFull || g.home)}`;
      const aKey = `${sport}:${normalizeTeamKey(g.awayFull || g.away)}`;
      const eloH = wfElo.get(hKey) ?? 1500, eloA = wfElo.get(aKey) ?? 1500;
      const gH = wfGlicko.get(hKey) || { r: 1500, rd: 220, vol: 0.06 };
      const gA = wfGlicko.get(aKey) || { r: 1500, rd: 220, vol: 0.06 };
      const hSt = wfStats.get(hKey) || { pf: 0, pa: 0, n: 0 };
      const aSt = wfStats.get(aKey) || { pf: 0, pa: 0, n: 0 };

      // Neutral-site games (bowls, cups, tournaments) must not get home-field advantage.
      const sportHfa = g.neutralSite ? 0 : getSportHfa(sport);
      const eloProbH = clampProb(1 / (1 + Math.pow(10, -((eloH + sportHfa) - eloA) / 400)));
      const SCALE = 173.7178, phiA = gA.rd / SCALE, phiH = gH.rd / SCALE;
      const gPhi = 1 / Math.sqrt(1 + (3 * (phiA * phiA + phiH * phiH)) / (Math.PI * Math.PI));
      const gHfa = sportHfa * 0.005756;
      const glickoProbH = clampProb(1 / (1 + Math.exp(-gPhi * (((gH.r - gA.r) / SCALE) + gHfa))));
      const gamma = SPORT_PYTH_EXP[sport] || 2.0;
      const pythH = hSt.n > 0 ? Math.pow(Math.max(1, hSt.pf), gamma) / (Math.pow(Math.max(1, hSt.pf), gamma) + Math.pow(Math.max(1, hSt.pa), gamma)) : 0.5;
      const pythA = aSt.n > 0 ? Math.pow(Math.max(1, aSt.pf), gamma) / (Math.pow(Math.max(1, aSt.pf), gamma) + Math.pow(Math.max(1, aSt.pa), gamma)) : 0.5;
      const pythProbH = clampProb((pythH - pythH * pythA) / Math.max(1e-6, pythH + pythA - 2 * pythH * pythA));

      const modelOnlyH = clampProb(1 / (1 + Math.exp(-(0.42 * safeLogit(eloProbH) + 0.43 * safeLogit(glickoProbH) + 0.15 * safeLogit(pythProbH)))));
      const snap = state.pregameSnapshots?.[g.id];
      const archiveOdds = archiveLookup.get(String(g.id)) || null;
      const snapOpenHome = snap && Number.isFinite(Number(snap.openHomeMl)) && Number(snap.openHomeMl) !== 0 ? Number(snap.openHomeMl) : null;
      const snapOpenAway = snap && Number.isFinite(Number(snap.openAwayMl)) && Number(snap.openAwayMl) !== 0 ? Number(snap.openAwayMl) : null;
      const evalHomeMl = snapOpenHome !== null && snapOpenAway !== null
        ? snapOpenHome
        : (archiveOdds ? archiveOdds.openH : (g.hasRealMl ? validMl(g.homeMl) : null));
      const evalAwayMl = snapOpenHome !== null && snapOpenAway !== null
        ? snapOpenAway
        : (archiveOdds ? archiveOdds.openA : (g.hasRealMl ? validMl(g.awayMl) : null));
      const sharpEv = pinnacleCloseForGame(g);
      const pinCloseHomeMl = sharpEv ? validMl(sharpEv.closing && sharpEv.closing.homeMl) : null;
      const pinCloseAwayMl = sharpEv ? validMl(sharpEv.closing && sharpEv.closing.awayMl) : null;
      const sharpHomeProb = pinCloseHomeMl !== null && pinCloseAwayMl !== null
        ? clampProb(noVigTwoWay(pinCloseAwayMl, pinCloseHomeMl)[1]) : null;
      const closeHomeMl = validMl(snap && snap.closeHomeMl) ?? (archiveOdds ? archiveOdds.closeH : null) ?? pinCloseHomeMl ?? evalHomeMl;
      const closeAwayMl = validMl(snap && snap.closeAwayMl) ?? (archiveOdds ? archiveOdds.closeA : null) ?? pinCloseAwayMl ?? evalAwayMl;
      const hasValidMl = Boolean(evalHomeMl !== null && evalAwayMl !== null);
      let [nvAway, nvHome] = hasValidMl ? noVigTwoWay(evalAwayMl, evalHomeMl) : [0.5, 0.5];
      if (hasValidMl) {
        const emp = empiricalDeVig(g, [evalAwayMl, evalHomeMl]);
        if (emp) { nvAway = clampProb(emp.probs[0]); nvHome = clampProb(emp.probs[1]); }
      }
      // Model features use only the pregame open quote. The closing line is a
      // benchmark, never a feature. Pinnacle closes backfilled from self-hosted mirror
      // sharp feed pair games that have no open/archive quote.
      const openMarketProb = hasValidMl ? clampProb(nvHome) : null;
      const marketNvHome = sharpHomeProb !== null ? clampProb(sharpHomeProb) : openMarketProb;
      const hasMarket = marketNvHome !== null && marketNvHome !== undefined;
      const anchoredBlend = typeof marketAnchoredBlend === "function" ? marketAnchoredBlend : blendLogitProbability;
      const blendedH = openMarketProb !== null ? anchoredBlend(openMarketProb, modelOnlyH, state.settings.bbWeight, 0.03) : modelOnlyH;
      const actualH = Number(g.homeScore) > Number(g.awayScore) ? 1 : 0;

      const leagueLabel = String(g.league || "Unknown").toUpperCase();
      const leagueKey = `${sport}|${leagueLabel}`;
      const sharpClvPct = hasValidMl && sharpHomeProb !== null ? Number(((sharpHomeProb - nvHome) * 100).toFixed(4)) : null;
      evaluatedGames.push({
        id: g.id ?? null, sport, league: leagueLabel, startTimestamp: g.startTimestamp || null,
        homeWon: actualH, modelHomeProb: blendedH,
        marketHomeProb: hasMarket ? clampProb(marketNvHome) : null,
        openMarketHomeProb: openMarketProb,
        marketSource: sharpHomeProb !== null ? "pinnacle-close" : (openMarketProb !== null ? "pregame-open" : null),
        sharpHomeProb,
        neutralSite: Boolean(g.neutralSite),
        pinnacleCloseHomeMl: pinCloseHomeMl, pinnacleCloseAwayMl: pinCloseAwayMl,
        sharpClvPct,
        glicko2HomeProb: glickoProbH,
        eloHomeProb: eloProbH,
        // Glicko-2 + MOV-Elo only shadow signal (no GBDT / no Pythagorean).
        eloOnlyHomeProb: clampProb(1 / (1 + Math.exp(-(0.5 * safeLogit(eloProbH) + 0.5 * safeLogit(glickoProbH)))))
      });
      separateRows.push({
        league: leagueLabel, sport, ts: g.startTimestamp || 0, outcome: actualH,
        modelProb: modelOnlyH, marketProb: hasMarket ? clampProb(marketNvHome) : null
      });
      let leagueAcc = byLeague.get(leagueKey);
      if (!leagueAcc) {
        leagueAcc = {
          key: leagueKey, sport, league: leagueLabel, games: 0, brierSum: 0,
          pairedModelBrierSum: 0, pairedMarketBrierSum: 0, pairedGames: 0, brierDiffs: [],
          bets: 0, wins: 0, profit: 0, unitReturns: [], clvValues: []
        };
        byLeague.set(leagueKey, leagueAcc);
      }
      const gameModelBrier = Math.pow(blendedH - actualH, 2);
      if (sharpHomeProb !== null) {
        const sharpBrier = Math.pow(sharpHomeProb - actualH, 2);
        const sharpLogLoss = -(actualH * Math.log(sharpHomeProb) + (1 - actualH) * Math.log(1 - sharpHomeProb));
        sharpPairedBrierDiffs.push(sharpBrier - gameModelBrier);
        sharpPairedLogLossDiffs.push(sharpLogLoss - -(actualH * Math.log(blendedH) + (1 - actualH) * Math.log(1 - blendedH)));
      }
      if (sharpClvPct !== null && Number.isFinite(sharpClvPct)) sharpGameClvValues.push(sharpClvPct);
      totalGames++;
      brierSum += gameModelBrier;
      leagueAcc.games++;
      leagueAcc.brierSum += gameModelBrier;
      wfModelPreds.push(blendedH); wfOutcomes.push(actualH);
      if (hasMarket) {
        const gameMarketBrier = Math.pow(marketNvHome - actualH, 2);
        pairedModelBrierSum += gameModelBrier;
        mktBrierSum += gameMarketBrier;
        leagueAcc.pairedModelBrierSum += gameModelBrier;
        leagueAcc.pairedMarketBrierSum += gameMarketBrier;
        leagueAcc.pairedGames++;
        leagueAcc.brierDiffs.push(gameMarketBrier - gameModelBrier);
        pairedBrierDiffs.push(gameMarketBrier - gameModelBrier);
        wfMarketPreds.push(clampProb(marketNvHome)); wfMarketOutcomes.push(actualH); wfPairedModelPreds.push(blendedH);
        mktBrierCount++;
        const nvH = clampProb(marketNvHome);
        mktLogLossSum += -(actualH * Math.log(nvH) + (1 - actualH) * Math.log(1 - nvH));
      }
      logLossSum += -(actualH * Math.log(blendedH) + (1 - actualH) * Math.log(1 - blendedH));

      // Evaluate simulated +EV bet at the taken (open snapshot) price, then CLV vs close.
      if (hasValidMl && hSt.n >= 1 && aSt.n >= 1) {
        const refNvHome = (closeAwayMl && closeHomeMl) ? noVigTwoWay(closeAwayMl, closeHomeMl)[1] : nvHome;
        const refNvAway = 1 - refNvHome;
        const evH = expectedValue(blendedH, evalHomeMl) * 100;
        const evA = expectedValue(1 - blendedH, evalAwayMl) * 100;
        const pickHome = evH >= evA;
        const pickEv = pickHome ? evH : evA;
        const pickProb = pickHome ? blendedH : (1 - blendedH);
        const pickOdds = pickHome ? evalHomeMl : evalAwayMl;
        const pickNv = pickHome ? nvHome : nvAway;
        const edgePct = (pickProb - pickNv) * 100;

        if (pickEv > 0 && edgePct >= minEdge) {
          bets++;
          const won = pickHome ? (actualH === 1) : (actualH === 0);
          if (won) wins++;
          const evBucket = evBuckets[pickEv < 3 ? 0 : pickEv < 6 ? 1 : pickEv < 10 ? 2 : 3];
          evBucket.n++; if (won) evBucket.wins++;
          const dec = Math.max(1.01, decimalFromAmerican(pickOdds) * (1 - slippageHaircutPct));
          const uPnl = won ? (dec - 1) : -1;
          evBucket.profit += uPnl;
          flatProfit += uPnl;
          unitReturns.push(uPnl);
          leagueAcc.bets++;
          if (won) leagueAcc.wins++;
          leagueAcc.profit += uPnl;
          leagueAcc.unitReturns.push(uPnl);
          edgeSum += edgePct;
          if (uPnl > 0) grossWinU += uPnl; else grossLossU += Math.abs(uPnl);
          const kFrac = clamp(kellyFraction(pickProb, pickOdds, state.settings.kellyMult), 0, 0.05);
          kellyBankroll *= (1 + kFrac * uPnl);
          if (closeHomeMl && closeAwayMl) {
            // CLV = fair probability at the close minus fair probability at the
            // taken snapshot price (open when present).
            const [takenNvA, takenNvH] = noVigTwoWay(evalAwayMl, evalHomeMl);
            const closeNv = pickHome ? refNvHome : refNvAway;
            const takenNv = pickHome ? takenNvH : takenNvA;
            if (Number.isFinite(closeNv) && Number.isFinite(takenNv)) {
              const betClvPct = (closeNv - takenNv) * 100;
              evBucket.clvSum += betClvPct; evBucket.clvN++;
              clvSum += betClvPct;
              clvCount++;
              clvValues.push(betClvPct);
              leagueAcc.clvValues.push(betClvPct);
              clvRecords.push({
                gameId: g.id,
                matchup: `${g.away}@${g.home}`,
                side: pickHome ? "HOME" : "AWAY",
                betMl: pickOdds,
                closeMl: pickHome ? closeHomeMl : closeAwayMl,
                clvPct: Number(betClvPct.toFixed(2)),
                won
              });
            }
          }
          if (kellyBankroll > peakKelly) peakKelly = kellyBankroll;
          maxDdPct = Math.max(maxDdPct, ((peakKelly - kellyBankroll) / Math.max(1e-6, peakKelly)) * 100);

          const spAcc = bySport.get(sport) || { sport, bets: 0, wins: 0, profit: 0 };
          spAcc.bets++; if (won) spAcc.wins++; spAcc.profit += uPnl;
          bySport.set(sport, spAcc);
          const w = g.weather || {};
          const windNum = (w.windMph === null || w.windMph === undefined || w.windMph === "") ? null : Number(w.windMph);
          const tempNum = (w.tempF === null || w.tempF === undefined || w.tempF === "") ? null : Number(w.tempF);
          if (!w.isIndoor && ((windNum !== null && Number.isFinite(windNum) && windNum >= 12) || (tempNum !== null && Number.isFinite(tempNum) && tempNum <= 35) || w.precip)) {
            sitStats.weather.bets++; if (won) sitStats.weather.wins++; sitStats.weather.profit += uPnl;
          }
          if (w.isHighAltitude) {
            sitStats.altitude.bets++; if (won) sitStats.altitude.wins++; sitStats.altitude.profit += uPnl;
          }
          if (g.hasStarterShock || (Array.isArray(g.situationalFlags) && g.situationalFlags.some(f => /QB|SP|G\s/i.test(f)))) {
            sitStats.qbInjury.bets++; if (won) sitStats.qbInjury.wins++; sitStats.qbInjury.profit += uPnl;
          }

          equityCurve.push({
            label: `${g.away}@${g.home}`,
            flatUnits: Number(flatProfit.toFixed(2)),
            kellyPct: Number((kellyBankroll - 100).toFixed(2))
          });
        }
      }

      // Strictly post-outcome updates (no look-ahead leakage)
      const shift = 20 * (actualH - eloProbH);
      wfElo.set(hKey, eloH + shift);
      wfElo.set(aKey, eloA - shift);
      wfGlicko.set(hKey, glicko2Step(gH, gA, actualH));
      wfGlicko.set(aKey, glicko2Step(gA, gH, 1 - actualH));
      wfStats.set(hKey, { pf: hSt.pf + Number(g.homeScore), pa: hSt.pa + Number(g.awayScore), n: hSt.n + 1 });
      wfStats.set(aKey, { pf: aSt.pf + Number(g.awayScore), pa: aSt.pa + Number(g.homeScore), n: aSt.n + 1 });
    }

    let sharpeRatio = null, sortinoRatio = null;
    if (unitReturns.length >= 3) {
      const meanR = flatProfit / unitReturns.length;
      let varSum = 0, downVarSum = 0, downCount = 0;
      for (const r of unitReturns) {
        varSum += (r - meanR) * (r - meanR);
        if (r < 0) { downVarSum += r * r; downCount++; }
      }
      const sdR = Math.sqrt(varSum / Math.max(1, unitReturns.length - 1));
      const downSd = downCount > 0 ? Math.sqrt(downVarSum / downCount) : 0;
      if (sdR > 1e-9) sharpeRatio = Number(((meanR / sdR) * Math.sqrt(unitReturns.length)).toFixed(2));
      if (downSd > 1e-9) sortinoRatio = Number(((meanR / downSd) * Math.sqrt(unitReturns.length)).toFixed(2));
    }
    const profitFactor = grossLossU > 0 ? Number((grossWinU / grossLossU).toFixed(2)) : (grossWinU > 0 ? 99.0 : null);
    const computeTwoSidedTTest = (arr) => {
      if (!Array.isArray(arr) || arr.length < 3) return { tStat: null, pValue: null, stdErr: null, ci95: [null, null] };
      const m = arr.length;
      const mean = arr.reduce((s, v) => s + v, 0) / m;
      let vSum = 0;
      for (const v of arr) vSum += (v - mean) * (v - mean);
      const sd = Math.sqrt(vSum / Math.max(1, m - 1));
      if (sd <= 1e-9) return { tStat: null, pValue: null, stdErr: 0, ci95: [Number(mean.toFixed(4)), Number(mean.toFixed(4))] };
      const stdErr = sd / Math.sqrt(m);
      const tStat = mean / stdErr;
      const pVal = Math.max(0, Math.min(1, 2 * (1 - normalCdfPrecise(Math.abs(tStat)))));
      return {
        tStat: Number(tStat.toFixed(2)),
        pValue: Number(pVal.toFixed(4)),
        stdErr: Number(stdErr.toFixed(4)),
        ci95: [Number((mean - 1.96 * stdErr).toFixed(4)), Number((mean + 1.96 * stdErr).toFixed(4))]
      };
    };
    const roiSig = computeTwoSidedTTest(unitReturns);
    const clvSig = computeTwoSidedTTest(clvValues);
    const brierSkillSig = computeTwoSidedTTest(pairedBrierDiffs);
    const sharpPairedBrierSig = computeTwoSidedTTest(sharpPairedBrierDiffs);
    const sharpPairedLogLossSig = computeTwoSidedTTest(sharpPairedLogLossDiffs);
    const sharpGameClvSig = computeTwoSidedTTest(sharpGameClvValues);
    const meanOrNull = (arr) => arr.length ? Number((arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(6)) : null;
    const leagueRows = Array.from(byLeague.values()).map(acc => {
      const roiSigL = computeTwoSidedTTest(acc.unitReturns);
      const clvSigL = computeTwoSidedTTest(acc.clvValues);
      const brierSigL = computeTwoSidedTTest(acc.brierDiffs);
      const pairedGames = acc.pairedGames;
      const modelPairedBrier = pairedGames ? acc.pairedModelBrierSum / pairedGames : null;
      const marketPairedBrier = pairedGames ? acc.pairedMarketBrierSum / pairedGames : null;
      const bssPct = pairedGames >= 3 && acc.pairedMarketBrierSum > 0 && modelPairedBrier !== null
        ? Number(((1 - modelPairedBrier / marketPairedBrier) * 100).toFixed(1))
        : null;
      const avgClv = acc.clvValues.length
        ? acc.clvValues.reduce((s, v) => s + v, 0) / acc.clvValues.length
        : null;
      return {
        key: acc.key,
        sport: acc.sport,
        league: acc.league,
        games: acc.games,
        pairedGames,
        bets: acc.bets,
        wins: acc.wins,
        winRatePct: acc.bets ? Number(((acc.wins / acc.bets) * 100).toFixed(1)) : 0,
        roiPct: acc.bets ? Number(((acc.profit / acc.bets) * 100).toFixed(1)) : 0,
        avgClvPct: avgClv !== null ? Number(avgClv.toFixed(2)) : null,
        clvCount: acc.clvValues.length,
        brier: acc.games ? Number((acc.brierSum / acc.games).toFixed(4)) : null,
        pairedModelBrier: modelPairedBrier !== null ? Number(modelPairedBrier.toFixed(4)) : null,
        marketBrier: marketPairedBrier !== null ? Number(marketPairedBrier.toFixed(4)) : null,
        bssPct,
        roiTStat: roiSigL.tStat,
        roiPValue: roiSigL.pValue,
        roiCi95: roiSigL.ci95,
        clvTStat: clvSigL.tStat,
        clvPValue: clvSigL.pValue,
        brierSkillTStat: brierSigL.tStat,
        brierSkillPValue: brierSigL.pValue,
        brierSkillMean: (pairedGames && modelPairedBrier !== null && marketPairedBrier !== null)
          ? Number((marketPairedBrier - modelPairedBrier).toFixed(4))
          : null,
        sampleGate: {
          minGames: 30, minBets: 10, games: acc.games, bets: acc.bets,
          passed: acc.games >= 30 && acc.bets >= 10
        },
        evaluationScope: "walk-forward-chronological",
        leakageGuard: "predictions-before-outcome-update",
        roiFdrQValue: null, roiFdrSignificant: false,
        clvFdrQValue: null, clvFdrSignificant: false,
        brierFdrQValue: null, brierFdrSignificant: false
      };
    }).sort((a, b) => (b.games - a.games) || (b.bets - a.bets) || a.league.localeCompare(b.league));
    const hypotheses = [
      { id: "overall:roi", label: "Overall ROI", family: "overall", pValue: roiSig.pValue },
      { id: "overall:clv", label: "Overall CLV", family: "overall", pValue: clvSig.pValue },
      { id: "overall:brier_skill", label: "Overall Brier skill vs market", family: "overall", pValue: brierSkillSig.pValue }
    ];
    for (const row of leagueRows) {
      // Small-sample leagues stay visible in byLeague but do not enter the BH family.
      if (!row.sampleGate || !row.sampleGate.passed) continue;
      if (row.roiPValue !== null && row.roiPValue !== undefined) {
        hypotheses.push({ id: `league:${row.key}:roi`, label: `${row.league} ROI (${row.sport})`, family: "league_roi", pValue: row.roiPValue });
      }
      if (row.clvPValue !== null && row.clvPValue !== undefined) {
        hypotheses.push({ id: `league:${row.key}:clv`, label: `${row.league} CLV (${row.sport})`, family: "league_clv", pValue: row.clvPValue });
      }
      if (row.brierSkillPValue !== null && row.brierSkillPValue !== undefined) {
        hypotheses.push({ id: `league:${row.key}:brier_skill`, label: `${row.league} Brier skill (${row.sport})`, family: "league_brier", pValue: row.brierSkillPValue });
      }
    }
    const fdrControl = (() => {
      const bh = typeof globalThis !== "undefined" ? globalThis.BacktestHarness : null;
      if (bh && typeof bh.evaluateHypothesisFdr === "function") {
        return bh.evaluateHypothesisFdr(hypotheses, fdrAlpha);
      }
      return localEvaluateHypothesisFdr(hypotheses, fdrAlpha);
    })();
    const hypothesisById = new Map((Array.isArray(fdrControl.hypotheses) ? fdrControl.hypotheses : []).map(h => [h.id, h]));
    const overallRoi = hypothesisById.get("overall:roi") || null;
    const overallClv = hypothesisById.get("overall:clv") || null;
    const overallBrier = hypothesisById.get("overall:brier_skill") || null;
    const overallHypothesisCount = Array.isArray(fdrControl.hypotheses)
      ? fdrControl.hypotheses.filter(h => h && h.family === "overall").length
      : 0;
    const baseTestCount = overallHypothesisCount || 3;
    fdrControl.baseTests = baseTestCount;
    fdrControl.roi = overallRoi;
    fdrControl.clv = overallClv;
    fdrControl.brierSkill = overallBrier;
    fdrControl.roiSignificant = Boolean(overallRoi && overallRoi.isSignificant);
    fdrControl.clvSignificant = Boolean(overallClv && overallClv.isSignificant);
    fdrControl.brierSkillSignificant = Boolean(overallBrier && overallBrier.isSignificant);
    for (const row of leagueRows) {
      const roiH = hypothesisById.get(`league:${row.key}:roi`) || null;
      const clvH = hypothesisById.get(`league:${row.key}:clv`) || null;
      const brierH = hypothesisById.get(`league:${row.key}:brier_skill`) || null;
      row.roiFdrQValue = roiH ? roiH.qValue : null;
      row.roiFdrSignificant = Boolean(roiH && roiH.isSignificant);
      row.clvFdrQValue = clvH ? clvH.qValue : null;
      row.clvFdrSignificant = Boolean(clvH && clvH.isSignificant);
      row.brierFdrQValue = brierH ? brierH.qValue : null;
      row.brierFdrSignificant = Boolean(brierH && brierH.isSignificant);
    }
    const calcEce = (preds, outs, numBins = 10) => {
      if (!Array.isArray(preds) || !preds.length || !Array.isArray(outs) || preds.length !== outs.length) return null;
      return SU.ece(preds, outs, numBins);
    };
    const wfEce = calcEce(wfModelPreds, wfOutcomes);
    const wfMarketEce = calcEce(wfMarketPreds, wfMarketOutcomes);
    const dsrMetrics = (() => {
      const bh = typeof globalThis !== "undefined" ? globalThis.BacktestHarness : null;
      if (bh && typeof bh.calculateDeflatedSharpe === "function") {
        return bh.calculateDeflatedSharpe(unitReturns, numTestedHypotheses);
      }
      return {
        sharpe: null, psr: null, dsr: null, skewness: 0, kurtosis: 3,
        adjustedBenchmarkSr: null, observations: unitReturns.length,
        trials: numTestedHypotheses, sharpeBasis: "per-bet",
        unavailableReason: "BacktestHarness not loaded"
      };
    })();
    const modelWeightUsed = Number.isFinite(Number(state.settings?.bbWeight)) ? clamp(Number(state.settings.bbWeight), 0, 1) : 0.15;
    const betMean = unitReturns.length ? unitReturns.reduce((s, v) => s + v, 0) / unitReturns.length : 0;
    const betSd = unitReturns.length > 1 ? Math.sqrt(unitReturns.reduce((s, v) => s + (v - betMean) ** 2, 0) / (unitReturns.length - 1)) : null;
    const powerGate = SU && typeof SU.powerGate === "function"
      ? SU.powerGate({ n: bets, sd: betSd, targetEffect: Number(options?.targetRoiEdge) || 0.02, minN: 0 })
      : null;
    const separateBacktests = BR && typeof BR.evaluateSeparateBacktests === "function" ? BR.evaluateSeparateBacktests(separateRows, { weight: modelWeightUsed }) : null;
    const leagueWeightFit = BR && typeof BR.fitLeagueBlendWeights === "function" ? BR.fitLeagueBlendWeights(separateRows, {}) : null;
    const leagueReliability = BR && typeof BR.perLeagueReliability === "function"
      ? BR.perLeagueReliability(separateRows.filter(r => r.marketProb !== null).map(r => ({ league: r.league, sport: r.sport, pred: r.modelProb, outcome: r.outcome })), { minGames: 30, targetBrierEffect: 0.01 })
      : { leagues: [] };
    const soccerBacktest = BR && typeof BR.runSoccerThreeWayBacktest === "function" ? BR.runSoccerThreeWayBacktest(completed, {}) : null;
    const _btResult = {
      totalGames,
      brierDecomposition: (BR && typeof BR.murphyDecomposition === "function") ? {
        model: BR.murphyDecomposition(wfModelPreds, wfOutcomes, { bins: 10 }),
        market: BR.murphyDecomposition(wfMarketPreds, wfMarketOutcomes, { bins: 10 }),
        modelPaired: BR.murphyDecomposition(wfPairedModelPreds, wfMarketOutcomes, { bins: 10 })
      } : null,
      pairedGames: evaluatedGames.filter(ev => ev && ev.marketHomeProb !== null).length,
      unpairedGames: evaluatedGames.filter(ev => ev && ev.marketHomeProb === null).length,
      bets,
      wins,
      winRatePct: bets ? Number(((wins / bets) * 100).toFixed(1)) : 0,
      flatRoiPct: bets ? Number(((flatProfit / bets) * 100).toFixed(1)) : 0,
      kellyRoiPct: Number((kellyBankroll - 100).toFixed(1)),
      maxDdPct: bets ? Number(maxDdPct.toFixed(1)) : 0,
      avgClvPct: clvCount ? Number((clvSum / clvCount).toFixed(2)) : null,
      clvCount,
      roiTStat: roiSig.tStat,
      roiPValue: roiSig.pValue,
      roiFdrSignificant: fdrControl.roiSignificant,
      roiFdrQValue: fdrControl.roi ? fdrControl.roi.qValue : null,
      roiStdErr: roiSig.stdErr,
      roiCi95: roiSig.ci95,
      clvTStat: clvSig.tStat,
      clvPValue: clvSig.pValue,
      clvFdrSignificant: fdrControl.clvSignificant,
      clvFdrQValue: fdrControl.clv ? fdrControl.clv.qValue : null,
      clvStdErr: clvSig.stdErr,
      clvCi95: clvSig.ci95,
      brierSkillTStat: brierSkillSig.tStat,
      brierSkillPValue: brierSkillSig.pValue,
      brierSkillMean: pairedBrierDiffs.length ? Number(((mktBrierSum - pairedModelBrierSum) / pairedBrierDiffs.length).toFixed(4)) : null,
      brierSkillCi95: brierSkillSig.ci95,
      brierSkillFdrSignificant: fdrControl.brierSkillSignificant,
      brierSkillFdrQValue: fdrControl.brierSkill ? fdrControl.brierSkill.qValue : null,
      clvRecords,
      evaluatedGames,
      sharpeRatio,
      sortinoRatio,
      dsrMetrics,
      fdrControl,
      datasetSignature,
      datasetSource,
      generatedAt: Date.now(),
      executionModel: {
        slippageHaircutPct,
        appliedTo: "flatRoiPct+kellyRoiPct+maxDdPct+profitFactor+equityCurve+dsrMetrics",
        note: "Decimal payout is reduced by (1 - slippageHaircutPct) before unit PnL."
      },
      profitFactor,
      avgEdgePct: bets ? Number((edgeSum / bets).toFixed(2)) : 0,
      brier: totalGames ? Number((brierSum / totalGames).toFixed(4)) : null,
      logLoss: totalGames ? Number((logLossSum / totalGames).toFixed(4)) : null,
      ece: wfEce,
      bssPct: (mktBrierCount >= 3 && mktBrierSum > 0) ? Number(((1 - (pairedModelBrierSum / mktBrierCount) / (mktBrierSum / mktBrierCount)) * 100).toFixed(1)) : null,
      evaluationScope: "walk-forward-chronological",
      clvSource: "Pinnacle close when matched from sharp feed, else ESPN closing odds proxy",
      sharpPairedGames: sharpPairedBrierDiffs.length,
      sharpPairedBrierImprovementMean: meanOrNull(sharpPairedBrierDiffs),
      sharpPairedBrierCi95: sharpPairedBrierSig.ci95,
      sharpPairedBrierPValue: sharpPairedBrierSig.pValue,
      sharpPairedLogLossImprovementMean: meanOrNull(sharpPairedLogLossDiffs),
      sharpPairedLogLossCi95: sharpPairedLogLossSig.ci95,
      sharpPairedLogLossPValue: sharpPairedLogLossSig.pValue,
      sharpGameClvMeanPct: sharpGameClvValues.length ? Number((sharpGameClvValues.reduce((s, v) => s + v, 0) / sharpGameClvValues.length).toFixed(4)) : null,
      sharpGameClvCi95: sharpGameClvSig.ci95,
      sharpGameClvPValue: sharpGameClvSig.pValue,
      sharpGameClvN: sharpGameClvValues.length,
      sharpClvAvailable: sharpPairedBrierDiffs.length > 0 || sharpGameClvValues.length > 0,
      marketBaseline: {
        brier: mktBrierCount > 0 ? Number((mktBrierSum / mktBrierCount).toFixed(4)) : null,
        logLoss: mktBrierCount > 0 ? Number((mktLogLossSum / mktBrierCount).toFixed(4)) : null,
        ece: wfMarketEce,
        games: mktBrierCount,
        note: "De-vigged Pinnacle close when matched from the sharp feed, else de-vigged pregame/close market odds; no in-sample fit"
      },
      sampleGate: {
        minGames: 200, minBets: 100, games: totalGames, bets, powerGate,
        passed: totalGames >= 200 && bets >= 100 && (!powerGate || powerGate.passed),
        gateBasis: "statistical-power-2pct-ROI-80pct"
      },
      sampleWarnings: [
        ...(totalGames < 200 ? [`Sample ${totalGames} games is below the 200-game evaluation gate.`] : []),
        ...(bets < 100 ? [`Sample ${bets} bets is below the 100-bet evaluation floor.`] : []),
        ...(powerGate && bets > 0 && !powerGate.passed ? [`ROI is underpowered: ${powerGate.text}. Treat Brier/CLV as headline evidence.`] : [])
      ],
      separateBacktests,
      leagueWeightFit,
      leagueReliability,
      soccerBacktest,
      equityCurve,
      situationalCalibration: (() => {
        const calcBucket = (b) => {
          const roiPct = b.bets ? Number(((b.profit / b.bets) * 100).toFixed(1)) : 0;
          const winRatePct = b.bets ? Number(((b.wins / b.bets) * 100).toFixed(1)) : 0;
          const scale = b.bets >= 5 ? Number(clamp(1.0 + (roiPct / 100) * 0.5, 0.7, 1.3).toFixed(2)) : 1.0;
          return { bets: b.bets, wins: b.wins, winRatePct, roiPct, recommendedScale: scale };
        };
        const res = {
          weather: calcBucket(sitStats.weather),
          altitude: calcBucket(sitStats.altitude),
          qbInjury: calcBucket(sitStats.qbInjury)
        };
        // Shadow recommendation only. Never write backtest scales into live state.
        return res;
      })(),
      evBuckets: evBuckets.map(b => ({
        label: b.label, n: b.n,
        winRatePct: b.n ? Number(((b.wins / b.n) * 100).toFixed(1)) : null,
        roiPct: b.n ? Number(((b.profit / b.n) * 100).toFixed(1)) : null,
        avgClvPct: b.clvN ? Number((b.clvSum / b.clvN).toFixed(2)) : null,
        clvN: b.clvN
      })),
      bySport: Array.from(bySport.values()).sort((a, b) => b.bets - a.bets),
      byLeague: leagueRows,
      widerFdr: {
        method: fdrControl.method,
        alpha: fdrControl.alpha,
        tests: fdrControl.tests,
        baseTests: baseTestCount,
        leagueHypotheses: Math.max(0, Number(fdrControl.tests || 0) - baseTestCount),
        significantCount: Number(fdrControl.significantCount) || 0,
        families: fdrControl.families || [],
        applied: true
      }
    };
    if (_wfBacktestCache.size >= 6) _wfBacktestCache.delete(_wfBacktestCache.keys().next().value);
    _wfBacktestCache.set(_btCacheKey, _btResult);
    return _btResult;
  }

  async function fetchEspnHistoricalBacktest(daysBack = 14, minEdgePct = 2.0) {
    const btn = document.getElementById("btnRunEspnBacktest");
    if (btn) { btn.disabled = true; btn.textContent = `Fetching ${daysBack}d ESPN...`; }
    setTerminalProgress(10, `Fetching ${daysBack} days of historical ESPN scoreboards...`, true);
    try {
      const allLeagues = _host.ALL_ESPN_LEAGUES || [];
      const espnTargets = (state.sportCat === "all" ? allLeagues : allLeagues.filter(l => l.sportCat === state.sportCat))
        .filter(l => l && toFeedSport(l.sportCat) !== "esports" && toFeedSport(l.league) !== "lol");
      const dates = [];
      for (let d = 1; d <= daysBack; d++) dates.push(yyyymmddOffset(-d));
      const tasks = [];
      for (const cfg of espnTargets) {
        const base = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard`;
        for (const dt of dates) tasks.push({ cfg, url: `${base}?dates=${dt}&limit=${ESPN_SCOREBOARD_LIMIT}` });
      }
      const dsConc = Math.max(2, Math.min(12, Number(state.dataSettings?.maxConcurrency) || 12));
      const dsTimeout = Math.max(2000, Math.min(15000, Number(state.dataSettings?.requestTimeoutMs) || 6500));
      const fetched = [];
      let done = 0;
      await mapWithConcurrency(tasks, dsConc, async ({ cfg, url }) => {
        try {
          const json = await fetchJsonWithTimeout(url, dsTimeout);
          const parsed = parseEspnScoreboard(json, cfg.sportCat, cfg.label, cfg.league);
          if (parsed.length) fetched.push(...parsed);
        } catch (_) {}
        done++;
        if (done % 15 === 0) setTerminalProgress(15 + Math.round((done / tasks.length) * 65), `Backtest fetch ${done}/${tasks.length}...`, true);
      });
      if (fetched.length) {
        // Backfill Core v2 historical open/close odds for completed games missing embedded odds
        const needHistOdds = fetched.filter(g => isGameConcluded(g) && (!g.hasRealMl || !state.pregameSnapshots?.[g.id]?.openHomeMl)).slice(0, 60);
        if (needHistOdds.length) {
          setTerminalProgress(82, `Fetching historical Core v2 odds (${needHistOdds.length} games)...`, true);
          await mapWithConcurrency(needHistOdds, Math.min(6, dsConc), async (g) => {
            const cfg = {
              sport: g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport,
              league: g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase(),
              label: g.league
            };
            const bookOdds = await fetchEspnEventOdds(g, cfg);
            if (bookOdds.length) {
              g.allOdds = bookOdds;
              const cons = typeof aggregateMultiBookProviders === "function" ? aggregateMultiBookProviders(bookOdds) : null;
              if (cons) g.oddsConsensus = { ...cons, isSynthetic: true };
              const primary = bookOdds.find(b => b.providerId === "58") || bookOdds[0];
              if (Number.isFinite(primary.homeMl) && Number.isFinite(primary.awayMl)) {
                g.homeMl = primary.homeMl; g.awayMl = primary.awayMl; g.hasRealMl = true;
              }
              g.homeSpread = primary.spread ?? g.homeSpread;
              g.overUnder = primary.overUnder ?? g.overUnder;
              if (Number.isFinite(primary.openHomeMl) && Number.isFinite(primary.openAwayMl)) {
                const closeH = Number.isFinite(primary.closeHomeMl) ? primary.closeHomeMl : primary.homeMl;
                const closeA = Number.isFinite(primary.closeAwayMl) ? primary.closeAwayMl : primary.awayMl;
                const [oNvA, oNvH] = (closeH && closeA) ? noVigMultiWay([primary.openAwayMl, primary.openHomeMl]) : [null, null];
                const [cNvA, cNvH] = (closeH && closeA) ? noVigMultiWay([closeA, closeH]) : [null, null];
                state.pregameSnapshots[g.id] = {
                  league: g.league || "",
                  sport: g.sport || "",
                  matchup: `${g.awayFull || g.away} @ ${g.homeFull || g.home}`,
                  startTimestamp: g.startTimestamp || 0,
                  openHomeMl: primary.openHomeMl, openAwayMl: primary.openAwayMl,
                  openSpread: primary.openSpread ?? null,
                  openTotal: primary.openTotal ?? null,
                  closeHomeMl: closeH, closeAwayMl: closeA,
                  closeSpread: primary.closeSpread ?? primary.spread ?? g.homeSpread ?? null,
                  closeTotal: primary.closeTotal ?? primary.overUnder ?? g.overUnder ?? null,
                  closeTs: Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : Date.now(),
                  frozen: true,
                  openSource: "ESPN Core v2",
                  clv: (oNvH !== null && cNvH !== null) ? {
                    frozen: true,
                    awayClvPct: Number(((cNvA - oNvA) * 100).toFixed(2)),
                    homeClvPct: Number(((cNvH - oNvH) * 100).toFixed(2)),
                    spreadMove: (primary.openSpread !== null && primary.closeSpread !== null) ? Number((primary.closeSpread - primary.openSpread).toFixed(2)) : null,
                    totalMove: (primary.openTotal !== null && primary.closeTotal !== null) ? Number((primary.closeTotal - primary.openTotal).toFixed(2)) : null
                  } : null,
                  capturedAt: g.startTimestamp || Date.now()
                };
              }
            }
          });
        }
        state.scores = dedupeGamesList([...state.scores, ...fetched]);
        seedRatingsFromGames(state.scores);
        if (typeof refreshDixonColesModelsAsync === "function") {
          try { await refreshDixonColesModelsAsync(["soccer", "hockey"], state.scores); } catch (_) {}
        }
        runEspnCalibration({ log: true });
      }
      setTerminalProgress(90, "Running zero-leakage walk-forward backtest...", true);
      state.backtestResults = runEspnWalkForwardBacktest(state.scores, minEdgePct);
      saveDataCache();
      renderAll();
      setTerminalProgress(100, `Backtest complete (${state.backtestResults.totalGames}G, ${state.backtestResults.bets} bets)`, true);
      logTerminal("ENGINE", `ESPN Backtest (${daysBack}d): ${state.backtestResults.totalGames}G, ${state.backtestResults.bets} bets, Flat ROI ${state.backtestResults.flatRoiPct}%, CLV ${state.backtestResults.avgClvPct}%.`);
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = "Run ESPN Backtest"; }
    }
  }




  const ESPN_CDN_SLUG_MAP = {
    "nba": "nba",
    "wnba": "wnba",
    "mens-college-basketball": "mens-college-basketball",
    "womens-college-basketball": "womens-college-basketball",
    "nfl": "nfl",
    "college-football": "college-football",
    "nhl": "nhl",
    "mlb": "mlb",
    "pga": "golf",
    "lpga": "golf",
    "liv": "golf",
    "atp": "tennis",
    "wta": "tennis",
    "ufc": "mma",
    "f1": "f1"
  };

  function getEspnCdnSlug(cfg) {
    const lg = String(cfg?.league || "").toLowerCase();
    if (ESPN_CDN_SLUG_MAP[lg]) return ESPN_CDN_SLUG_MAP[lg];
    if (cfg?.sport === "soccer") return `soccer/${lg}`;
    return lg || cfg?.sport || "nba";
  }

  function normalizeCdnScoreboardPayload(cdnJson) {
    if (!cdnJson || typeof cdnJson !== "object") return null;
    if (Array.isArray(cdnJson.events) && cdnJson.events.length) return cdnJson;
    if (cdnJson.content?.sbData && Array.isArray(cdnJson.content.sbData.events)) {
      return cdnJson.content.sbData;
    }
    if (Array.isArray(cdnJson.sports)) {
      const events = [];
      for (const sp of cdnJson.sports) {
        for (const lg of (sp.leagues || [])) {
          if (Array.isArray(lg.events)) events.push(...lg.events);
        }
      }
      if (events.length) return { events };
    }
    return null;
  }

  async function fetchEspnScoreboardWithFallback(cfg, { dates = "", limit = 200, timeoutMs = 6500 } = {}) {
    if (isEspnEsports(cfg)) return null;
    const qs = new URLSearchParams();
    if (limit) qs.set("limit", String(limit));
    if (dates) qs.set("dates", String(dates));
    const siteUrl = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard?${qs.toString()}`;
    try {
      const json = await fetchJsonWithTimeout(siteUrl, timeoutMs);
      if (json && ((Array.isArray(json.events) && json.events.length > 0) || Array.isArray(json.leagues))) {
        return json;
      }
    } catch (_) {}
    // Non-team sports have no usable CDN/header scoreboard; skip CORS failures.
    if (isEspnFeedlessSport(cfg.sportCat) || isEspnFeedlessSport(cfg.sport)) return null;

    // Supplemental Fallback 1: CDN API (?xhr=1)
    try {
      const cdnSlug = getEspnCdnSlug(cfg);
      const cdnUrl = `https://cdn.espn.com/core/${cdnSlug}/scoreboard?xhr=1${dates ? `&dates=${encodeURIComponent(dates)}` : ""}`;
      const cdnJson = await fetchJsonWithTimeout(cdnUrl, timeoutMs);
      const norm = normalizeCdnScoreboardPayload(cdnJson);
      if (norm?.events?.length) {
        logTerminal("PARSE", `${cfg.label} Scoreboard recovered via CDN API (${norm.events.length} events).`);
        return norm;
      }
    } catch (_) {}

    // Supplemental Fallback 2: Personalized Multi-Sport Header
    try {
      const hdrUrl = `https://site.web.api.espn.com/apis/personalized/v2/scoreboard/header?sport=${encodeURIComponent(cfg.sport)}&region=us&tz=America/Chicago`;
      const hdrJson = await fetchJsonWithTimeout(hdrUrl, timeoutMs);
      const norm = normalizeCdnScoreboardPayload(hdrJson);
      if (norm?.events?.length) {
        logTerminal("PARSE", `${cfg.label} Scoreboard recovered via Personalized Header API (${norm.events.length} events).`);
        return norm;
      }
    } catch (_) {}

    return null;
  }

  async function fetchEspnGameSummaryWithFallback(game, cfg, timeoutMs = 6500) {
    const sp = game?.espnSport || cfg?.sport || game?.sport;
    const lg = game?.espnLeague || cfg?.league || String(game?.league || "").toLowerCase();
    const evId = game?.espnEventId || game?.id;
    if (isEspnFeedlessSport(sp) || toFeedSport(lg) === "lol") return null;
    try {
      const sumJson = await fetchJsonWithTimeout(`https://site.api.espn.com/apis/site/v2/sports/${sp}/${lg}/summary?event=${evId}`, timeoutMs);
      if (sumJson && (sumJson.boxscore || sumJson.header || sumJson.injuries)) return sumJson;
    } catch (_) {}

    // Supplemental Fallback: CDN API full game package
    try {
      const cdnSlug = getEspnCdnSlug({ sport: sp, league: lg });
      const cdnGame = await fetchJsonWithTimeout(`https://cdn.espn.com/core/${cdnSlug}/game?xhr=1&gameId=${encodeURIComponent(evId)}`, timeoutMs);
      const pkg = cdnGame?.gamepackageJSON || cdnGame?.content?.gamepackageJSON || cdnGame;
      if (pkg && (pkg.boxscore || pkg.header || pkg.winprobability)) return pkg;
    } catch (_) {}

    return null;
  }

  async function fetchEspnCoreCalendar(cfg, timeoutMs = 5500) {
    const urls = [
      `https://sports.core.api.espn.com/v2/sports/${cfg.sport}/leagues/${cfg.league}/calendar/whitelist`,
      `https://sports.core.api.espn.com/v2/sports/${cfg.sport}/leagues/${cfg.league}/calendar`
    ];
    for (const u of urls) {
      try {
        const json = await fetchJsonWithTimeout(u, timeoutMs);
        const raw = json?.eventDate?.dates || json?.sections?.flatMap(s => s.entries || []) || json?.items || [];
        if (Array.isArray(raw) && raw.length) return raw;
      } catch (_) {}
    }
    return [];
  }

  async function fetchEspnTeams(sportCat, cfg, timeoutMs = 5500) {
    try {
      const url = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/teams?limit=100`;
      const json = await fetchJsonWithTimeout(url, timeoutMs);
      const teams = json?.sports?.[0]?.leagues?.[0]?.teams || json?.teams || [];
      return teams.map(item => {
        const t = item?.team || item || {};
        return {
          sport: sportCat,
          league: cfg.label.toUpperCase(),
          id: String(t.id || ""),
          team: t.abbreviation || t.shortDisplayName || t.displayName || "",
          teamFull: t.displayName || t.name || t.abbreviation || "",
          record: t.record?.items?.[0]?.summary || ""
        };
      }).filter(x => x.teamFull);
    } catch (_) {
      return [];
    }
  }

  async function fetchEspnTeamHistory(sportCat, cfg, teamId, timeoutMs = 5500, options = {}) {
    const wantResult = Boolean(options && options.result === true);
    if (!teamId) return wantResult ? { ok: false, data: null } : null;
    try {
      const json = await fetchJsonWithTimeout(`https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/teams/${teamId}/history`, timeoutMs);
      return wantResult ? { ok: true, data: json || null } : (json || null);
    } catch (_) {
      return wantResult ? { ok: false, data: null } : null;
    }
  }

  async function fetchEspnLeagueStatistics(cfg, season = null, timeoutMs = 5500, options = {}) {
    const wantResult = Boolean(options && options.result === true);
    if (ESPN_NO_STATS_LEAGUES.includes(toFeedSport(cfg?.league))) return wantResult ? { ok: true, data: [] } : [];
    const q = season ? `?season=${encodeURIComponent(season)}` : "";
    try {
      const json = await fetchJsonWithTimeout(`https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/statistics${q}`, timeoutMs);
      const data = json?.stats?.categories || json?.statistics?.categories || json?.categories || [];
      return wantResult ? { ok: true, data } : data;
    } catch (_) {
      return wantResult ? { ok: false, data: [] } : [];
    }
  }

  async function fetchEspnLeaders(cfg, timeoutMs = 5500) {
    const urls = [
      `https://site.web.api.espn.com/apis/common/v3/sports/${cfg.sport}/${cfg.league}/leaders`,
      `https://sports.core.api.espn.com/v3/sports/${cfg.sport}/${cfg.league}/leaders`,
      `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/statistics`
    ];
    for (const u of urls) {
      try {
        const json = await fetchJsonWithTimeout(u, timeoutMs);
        const cats = json?.leaders?.categories || json?.stats?.categories || json?.categories || [];
        if (Array.isArray(cats) && cats.length) return cats;
      } catch (_) {}
    }
    return [];
  }

  async function fetchEspnNowNews(limit = 20, timeoutMs = 5500, options = {}) {
    const wantResult = Boolean(options && options.result === true);
    try {
      const json = await fetchJsonWithTimeout(`https://now.core.api.espn.com/v1/sports/news?limit=${limit}`, timeoutMs);
      const items = json?.feed || json?.articles || [];
      const data = items.slice(0, limit).map(it => ({
        id: String(it.id || it.dataSourceIdentifier || Math.random()),
        headline: it.headline || it.title || "ESPN Update",
        description: it.description || "",
        published: it.published || it.lastModified || "",
        link: it.links?.web?.href || "",
        category: it.categories?.[0]?.description || it.categories?.[0]?.sportId || "Sports"
      }));
      return wantResult ? { ok: true, data } : data;
    } catch (_) {
      return wantResult ? { ok: false, data: [] } : [];
    }
  }

  const PLAYER_STATS_SYNC_DB = "player_stats_bg_sync";
  const PLAYER_STATS_SYNC_STORE = "playerStats";
  const PLAYER_STATS_FRESH_MS = 24 * 60 * 60 * 1000;
  const PLAYER_STATS_PRUNE_MS = 7 * 24 * 60 * 60 * 1000;

  function openPlayerStatsSyncDb() {
    return new Promise((resolve) => {
      if (typeof indexedDB === "undefined" || !indexedDB) { resolve(null); return; }
      let req;
      try { req = indexedDB.open(PLAYER_STATS_SYNC_DB, 1); } catch (_) { resolve(null); return; }
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(PLAYER_STATS_SYNC_STORE)) db.createObjectStore(PLAYER_STATS_SYNC_STORE, { keyPath: "athleteId" });
        } catch (_) {}
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    });
  }

  function readAllPlayerStatsSync(db) {
    return new Promise((resolve) => {
      if (!db) { resolve(new Map()); return; }
      try {
        const tx = db.transaction(PLAYER_STATS_SYNC_STORE, "readonly");
        const store = tx.objectStore(PLAYER_STATS_SYNC_STORE);
        const req = store.getAll();
        req.onsuccess = () => {
          const m = new Map();
          for (const r of (req.result || [])) if (r && r.athleteId != null) m.set(String(r.athleteId), r);
          resolve(m);
        };
        req.onerror = () => resolve(new Map());
      } catch (_) { resolve(new Map()); }
    });
  }

  function putPlayerStatSync(db, rec) {
    return new Promise((resolve) => {
      if (!db || !rec) { resolve(); return; }
      try {
        const tx = db.transaction(PLAYER_STATS_SYNC_STORE, "readwrite");
        const store = tx.objectStore(PLAYER_STATS_SYNC_STORE);
        store.put(rec);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch (_) { resolve(); }
    });
  }

  function batchPutPlayerStatsSync(db, recs) {
    return new Promise((resolve) => {
      if (!db || !Array.isArray(recs) || !recs.length) { resolve(); return; }
      try {
        const tx = db.transaction(PLAYER_STATS_SYNC_STORE, "readwrite");
        const store = tx.objectStore(PLAYER_STATS_SYNC_STORE);
        for (const rec of recs) if (rec) store.put(rec);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch (_) { resolve(); }
    });
  }

  async function prunePlayerStatsSync(db, cutoffMs) {
    if (!db) return;
    const all = await readAllPlayerStatsSync(db);
    const toDelete = [];
    for (const [id, rec] of all) {
      if (!rec || !rec.lastSync || Number(rec.lastSync) < cutoffMs) toDelete.push(id);
    }
    if (!toDelete.length) return;
    try {
      const tx = db.transaction(PLAYER_STATS_SYNC_STORE, "readwrite");
      const store = tx.objectStore(PLAYER_STATS_SYNC_STORE);
      for (const id of toDelete) store.delete(id);
      await new Promise((resolve) => { tx.oncomplete = resolve; tx.onerror = resolve; tx.onabort = resolve; });
    } catch (_) {}
  }

  async function backgroundSyncPlayerStats(targets, options) {
    const opts = options || {};
    const signal = opts.signal || null;
    const concurrency = Math.max(3, Math.min(5, Number(opts.concurrency) || 4));
    const pauseMs = Number.isFinite(Number(opts.pauseMs)) ? Number(opts.pauseMs) : 250;
    const progressEl = (typeof document !== "undefined") ? document.getElementById("playerStatsSyncProgress") : null;
    const pauseBtn = (typeof document !== "undefined") ? document.getElementById("btnPausePlayerStatsSync") : null;
    const resumeBtn = (typeof document !== "undefined") ? document.getElementById("btnResumePlayerStatsSync") : null;
    const setProgress = (text) => {
      const msg = String(text || "");
      const frac = msg.match(/(\d+)\s*\/\s*(\d+)/);
      const pct = frac && Number(frac[2]) > 0 ? Math.round((Number(frac[1]) / Number(frac[2])) * 100) : (/^Complete/i.test(msg) ? 100 : 0);
      if (progressEl) {
        progressEl.textContent = msg;
        if (typeof progressEl.setAttribute === "function") progressEl.setAttribute("aria-valuenow", String(Math.max(0, Math.min(100, pct))));
      }
      if (typeof opts.onProgress === "function") try { opts.onProgress(msg); } catch (_) {}
    };
    // dedup by athleteId
    const seen = new Set();
    const list = [];
    for (const t of (Array.isArray(targets) ? targets : [])) {
      const id = String(t && (t.espnAthleteId || t.athleteId || t.athleteKey || t.player || t.cleanPlayer) || "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      list.push(Object.assign({}, t, { _athleteId: id }));
    }
    function _tipOffMs(t) {
      const v = t && (t.tipOff || t.startTimestamp || t.gameTimeMs || t.gameDateTime || t.startTime);
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) return n < 1e12 ? n * 1000 : n;
      if (typeof v === "string") { const d = Date.parse(v); if (Number.isFinite(d)) return d; }
      if (v instanceof Date) return v.getTime();
      return 0;
    }
    // sort by tip-off
    list.sort((a, b) => _tipOffMs(a) - _tipOffMs(b));
    const db = (opts.db && typeof opts.db.transaction === "function") ? opts.db : await openPlayerStatsSyncDb();
    const existing = await readAllPlayerStatsSync(db);
    const now = Date.now();
    const freshCutoff = now - PLAYER_STATS_FRESH_MS;
    const stale = list.filter((t) => {
      const rec = existing.get(t._athleteId);
      return !rec || !rec.lastSync || Number(rec.lastSync) < freshCutoff;
    });
    // prune >7 days
    try { await prunePlayerStatsSync(db, now - PLAYER_STATS_PRUNE_MS); } catch (_) {}
    setProgress(stale.length ? `Syncing 0 / ${stale.length}…` : "Complete: 0 / 0");
    let paused = false;
    let abort = false;
    // Pause is enabled only while running and not paused; Resume only while running and paused.
    const syncButtons = (running, pausedNow) => {
      if (pauseBtn) pauseBtn.disabled = !running || pausedNow;
      if (resumeBtn) resumeBtn.disabled = !running || !pausedNow;
    };
    syncButtons(true, false);
    if (pauseBtn) pauseBtn.onclick = () => { paused = true; syncButtons(true, true); setProgress(`Paused ${done} / ${stale.length}`); };
    if (resumeBtn) resumeBtn.onclick = () => { paused = false; syncButtons(true, false); setProgress(`Syncing ${done} / ${stale.length}…`); };
    const checkAbort = () => abort || (signal && signal.aborted);
    let done = 0, errors = 0, synced = 0, skippedNoId = 0, httpErrors = 0, unresolved = 0;
    let cursor = 0;
    const writeBuffer = [];
    const batchSize = Math.max(1, Math.min(10, concurrency * 2));
    let writeChain = Promise.resolve();
    const flushWrites = () => {
      if (!writeBuffer.length) return writeChain;
      const batch = writeBuffer.splice(0, writeBuffer.length);
      writeChain = writeChain.then(() => batchPutPlayerStatsSync(db, batch)).catch(() => {});
      return writeChain;
    };
    const enqueueWrite = (rec) => {
      writeBuffer.push(rec);
      if (writeBuffer.length >= batchSize) return flushWrites();
      return writeChain;
    };
    const worker = async () => {
      while (cursor < stale.length) {
        if (checkAbort()) break;
        while (paused && !checkAbort()) await new Promise((r) => setTimeout(r, 50));
        if (checkAbort()) break;
        const idx = cursor++;
        const t = stale[idx];
        const rawHint = String(t.espnAthleteId || t.athleteId || "").trim();
        const hintId = isValidEspnAthleteId(rawHint) ? rawHint : "";
        let attempt = 0, ok = false, outcome = null, skipNoId = false, unresolvedOnly = false;
        while (!ok && attempt < 4 && !checkAbort()) {
          outcome = null;
          try {
            if (typeof refreshEspnSinglePlayer === "function") {
              await refreshEspnSinglePlayer(t.cleanPlayer || t.player, t.sport, t.league, t.team, hintId, { skipCache: false, batchLogs: true, onOutcome: (o) => { outcome = o; } });
            }
            if (outcome === null || outcome === "synced") { ok = true; break; }
            if (outcome === "skippedNoId") { skipNoId = true; break; }
            if (outcome === "unresolved") { unresolvedOnly = true; break; }
            attempt++;
            await new Promise((r) => setTimeout(r, Math.min(15000, 250 * Math.pow(2, attempt))));
          } catch (_) {
            outcome = "httpError";
            attempt++;
            const delay = Math.min(30000, 250 * Math.pow(2, attempt));
            await new Promise((r) => setTimeout(r, delay));
          }
        }
        if (ok) synced++;
        else if (skipNoId) skippedNoId++;
        else if (unresolvedOnly) unresolved++;
        else if (outcome === "httpError") httpErrors++;
        else errors++;
        // A negative lookup is not written: the next page load may resolve it once.
        if (!skipNoId && !unresolvedOnly) { try { await enqueueWrite({ athleteId: t._athleteId, lastSync: Date.now(), data: null }); } catch (_) {} }
        done++;
        setProgress(`Syncing ${done} / ${stale.length}…${(httpErrors + errors) ? ` (${httpErrors + errors} err)` : ""}`);
        await new Promise((r) => setTimeout(r, pauseMs));
      }
    };
    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, stale.length)) }, () => worker());
    await Promise.all(workers);
    // final flush
    try { await flushWrites(); } catch (_) {}
    if (checkAbort()) setProgress(`Aborted ${done} / ${stale.length}`);
    else setProgress(`Complete: ${done} / ${stale.length}`);
    syncButtons(false, false);
    try { if (db && typeof db.close === "function") db.close(); } catch (_) {}
    try {
      logTerminal("PARSE", `Player stats sync: ${synced} synced, ${skippedNoId} skippedNoId, ${httpErrors} httpErrors${unresolved ? `, ${unresolved} unresolved` : ""}${errors ? `, ${errors} errors` : ""}.`);
    } catch (_) {}
    if (typeof opts.onComplete === "function") try { opts.onComplete({ total: list.length, synced, skippedNoId, httpErrors, unresolved, skippedFresh: list.length - stale.length, errors }); } catch (_) {}
    return { total: list.length, synced, skippedNoId, httpErrors, unresolved, skippedFresh: list.length - stale.length, errors };
  }

  // Auto-start background ESPN player stats sync for all active evaluated props
  // once the boot sync reaches Synced. Targets are deduped by athlete id and
  // sorted by tip-off inside backgroundSyncPlayerStats.
  let _autoStatsSyncPromise = null;
  async function autoSyncPlayerStatsFromProps(propsList, stateRef) {
    if (_autoStatsSyncPromise) return _autoStatsSyncPromise;
    const st = stateRef && typeof stateRef === "object" ? stateRef : (typeof state !== "undefined" ? state : null);
    if (st && st.dataSettings && st.dataSettings.enableEspnStats === false) return null;
    const list = Array.isArray(propsList) ? propsList : [];
    const targets = [];
    const seenPlayers = new Map();
    for (const p of list) {
      if (!p || typeof p !== "object" || p.tierHidden === true) continue;
      const name = String(p.player || "").trim();
      const id = String(p.espnAthleteId || p.athleteId || "").trim();
      if (!name) continue;
      // Include rows without a numeric ESPN athlete ID (Pinnacle props, unresolved
      // rows): the sync resolves them by name + team + league. Dedupe by player key
      // and prefer a numeric ID when another book row has one.
      const playerKey = (typeof canonicalPlayerKey === "function" ? canonicalPlayerKey(name) : name.toLowerCase()) || name.toLowerCase();
      const hasId = isValidEspnAthleteId(id);
      const prev = seenPlayers.get(playerKey);
      if (prev) {
        if (hasId && !isValidEspnAthleteId(prev.espnAthleteId)) { prev.athleteId = id; prev.espnAthleteId = id; }
        if (!prev.team && p.team) prev.team = p.team;
        continue;
      }
      const athleteKey = hasId ? id : `name:${String(p.sport || "")}:${playerKey}`;
      const target = { athleteId: athleteKey, espnAthleteId: hasId ? id : "", player: name, cleanPlayer: name, team: p.team || "", sport: p.sport || "", league: p.league || "", tipOff: p.startTimestamp || p.gameTimeMs || p.gameDateTime || 0 };
      seenPlayers.set(playerKey, target);
      targets.push(target);
    }
    if (!targets.length) return null;
    const run = backgroundSyncPlayerStats(targets, {
      onComplete: async () => {
        try { await flushPendingGameLogRecords(); } catch (_) {}
        let QE = null;
        try {
          QE = (typeof globalThis !== "undefined" && globalThis.QuantEngine) || (typeof window !== "undefined" && window.QuantEngine) || null;
          // Keep the Resolved ESPN Profiles counter in sync with the auto-synced profiles.
          const rs = QE && QE.ratingStore ? QE.ratingStore.playerStats : null;
          const vals = rs && typeof rs.values === "function" ? Array.from(rs.values()) : [];
          const resolvedCount = vals.filter(v => v && v.espnResolved).length;
          if (resolvedCount > 0 && st && st.providerSync) st.providerSync.espnStats = { status: "ok", detail: `${resolvedCount}/${vals.length || resolvedCount}` };
          if (QE && typeof QE.evaluateAllPropsAsync === "function") await QE.evaluateAllPropsAsync();
          else if (QE && typeof QE.evaluateAllProps === "function") QE.evaluateAllProps();
        } catch (_) {}
        try { if (typeof renderAll === "function") renderAll(); else if (typeof globalThis !== "undefined" && typeof globalThis.renderAll === "function") globalThis.renderAll(); } catch (_) {}
        try { if (typeof globalThis !== "undefined" && typeof globalThis.saveDataCache === "function") globalThis.saveDataCache(); else if (typeof window !== "undefined" && typeof window.saveDataCache === "function") window.saveDataCache(); } catch (_) {}
      }
    }).finally(() => { _autoStatsSyncPromise = null; });
    _autoStatsSyncPromise = run;
    return run;
  }

  if (typeof globalThis !== "undefined") {
    globalThis.EspnMultiBookAggregator = { aggregateMultiBookProviders, devigTwoWayPower, americanToImpliedProbRaw };
    globalThis.backgroundSyncPlayerStats = backgroundSyncPlayerStats;
    globalThis.startPlayerStatsBackgroundSync = backgroundSyncPlayerStats;
    globalThis.autoSyncPlayerStatsFromProps = autoSyncPlayerStatsFromProps;
    globalThis.PlayerStatsBackgroundSync = { sync: backgroundSyncPlayerStats, autoSyncFromProps: autoSyncPlayerStatsFromProps, openDb: openPlayerStatsSyncDb };
  }

  if (typeof window !== "undefined") {
    try { window.backgroundSyncPlayerStats = backgroundSyncPlayerStats; } catch (_) {}
    try { window.startPlayerStatsBackgroundSync = backgroundSyncPlayerStats; } catch (_) {}
    try { window.autoSyncPlayerStatsFromProps = autoSyncPlayerStatsFromProps; } catch (_) {}
  }

  return Object.freeze({
    configure,
    americanToImpliedProbRaw,
    devigTwoWayPower,
    aggregateMultiBookProviders,
    isValidHttpUrl,
    toHttpsUrl,
    espnRefCache,
    shortJsonCache,
    fetchJsonWithTimeout,
    runWithRequestSlot,
    getRequestLimiterStats,
    resetRequestLimiterStats,
    resetRateLimitState,
    getRateLimitStats,
    mapWithConcurrency,
    fetchEspnPaginated,
    fetchEspnProviders,
    resolveHomeSpreadFromEspnOdds,
    resolveEspnRef,
    extractEspnMlOdds,
    fetchEspnEventOdds,
    americanFromDecimal,
    parseEspnPropBetDetail,
    fetchEspnPropBets,
    fetchEspnFutures,
    extractEspnScoreNumber,
    parseEspnGolfTournaments,
    fetchEspnStandings,
    parseEspnScoreboard,
    parseEspnBoxScoreJson,
    parseEspnTeamBoxStatsJson,
    normalizeEspnInjuryStatus,
    rebuildTeamInjuriesFromStore,
    parseEspnSummaryInjuriesAndLineups,
    parseEspnLeagueInjuriesJson,
    normalizeEspnLeagueSlug,
    extractEspnAthleteId,
    playerNameSearchVariants, cleanPlayerLookupName,
    hydrateAthleteIdCache,
    getCachedAthleteId,
    rememberAthleteId,
    ATHLETE_ID_CACHE_TTL_MS,
    parseEspnAthleteStatsJson,
    parseEspnGameLogJson,
    refreshEspnSinglePlayer,
    refreshAllTrackedPlayers,
    backgroundSyncPlayerStats,
    autoSyncPlayerStatsFromProps,
    selectPropHydrationTargets,
    isActiveTwoSidedProp,
    isGameLogCacheFresh,
    teamFinishedGameAfter,
    GAME_LOG_CACHE_TTL_MS,
    runEspnWalkForwardBacktest,
    fetchEspnHistoricalBacktest,
    fetchEspnScoreboardWithFallback,
    fetchEspnGameSummaryWithFallback,
    fetchEspnCoreCalendar,
    fetchEspnTeams,
    fetchEspnTeamHistory,
    fetchEspnLeagueStatistics,
    fetchJsonWithRetry,
    fetchEspnLeaders,
    fetchEspnNowNews
  });
});
