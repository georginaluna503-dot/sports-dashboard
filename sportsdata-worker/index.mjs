// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/index.mjs — Cloudflare Worker scheduled odds collector
 * and Pinnacle sharp benchmark feed for CLV.
 *
 * Ports the sportsdata-mcp Pinnacle Arcadia provider flow to Workers JS,
 * serves a remote MCP endpoint (/mcp) with sportsdata-mcp tools, and hosts the
 * SBR GraphQL proxy (POST /sbr and POST /) in the same Worker. The Python MCP
 * server cannot run directly in Workers; this Worker keeps the same public
 * guest API endpoints and headers, adds a scheduled ESPN odds collector, and
 * stores snapshots in D1.
 *
 * Endpoints:
 *   GET  /v1/health
 *   GET  /v1/sharp-feed?since=&sport=&provider=&limit=
 *   GET  /v1/sharp-history?eventKey=&provider=&since=&limit=
 *   GET  /v1/odds-snapshots?since=&eventKey=&sport=&limit=
 *   POST /v1/collect            (requires x-collector-token = COLLECTOR_TOKEN)
 *   POST /v1/props/evaluate     Player props evaluation using shared quant-engine.js
 *   POST /mcp (or /v1/mcp)      Streamable HTTP MCP endpoint (sportsdata-mcp tools)
 *   POST /sbr (or POST /)       SBR GraphQL proxy (requires allowed Origin and x-proxy-token)
 *
 * ESPN data is fetched by the browser and stored in IndexedDB. Scheduled ESPN
 * collection is opt-in with ESPN_COLLECTION_ENABLED=true. The browser keeps
 * its local IndexedDB polling/CLV archive and local prop math fallback when
 * this Worker is not configured or unavailable.
 * ═══════════════════════════════════════════════════════════════════════ */

import {
  attachPropsToSharpEvents, buildOddsFeed, buildOddsFeedFromRows, buildSharpFeed, buildSharpFeedFromRows, clampInt,
  collectEspnOdds, collectPinnacleSharp, DEFAULT_ESPN_LEAGUES, parseEspnLeagues, planEspnLeagueRun, requestBudget
} from "./providers.mjs";
import { createD1Store, createFailoverStore, createMemoryStore } from "./store.mjs";
import { closeOpenClvSignals, getClvSummary, recordClvSignal } from "./clv.mjs";
import { recordPropTake, summarizePropClvPositions } from "./prop-clv.mjs";
import { handleMcpRequest, listMcpTools, MCP_ENDPOINT, MCP_SERVER_INFO } from "./mcp.mjs";
import { handleSbrProxy, isSbrProxyConfigured, SBR_PROXY_PATH } from "./sbr-proxy.mjs";
import { evaluatePropsPayload, PROPS_EVAL_SCHEMA } from "./props.mjs";
import { SERVICE_NAME, SERVICE_VERSION } from "./version.mjs";

export { SERVICE_NAME, SERVICE_VERSION };
export const DEFAULT_RETENTION_DAYS = 14;
export const DEFAULT_FEED_LOOKBACK_DAYS = 14;
export const PROPS_EVAL_MAX_BODY_BYTES = 4 * 1024 * 1024;
export const PROPS_EVAL_RATE_LIMIT = 400;
export const PROPS_EVAL_RATE_WINDOW_MS = 60 * 1000;
export const PROPS_EVAL_MAX_INFLIGHT = 2;
// A CPU-killed invocation never runs its finally block, so its in-flight token
// would otherwise block a slot. A 0.8 s stale window lets the first 1 s busy
// retry recover a slot instead of wasting another retry on the same kill.
export const PROPS_EVAL_INFLIGHT_STALE_MS = 800;

const propsRateBuckets = new Map();
const propsInflightStarts = new Map();
let propsInflightSeq = 0;

/** Reset in-memory abuse counters. Used by tests. */
export function resetPropsAbuseState() {
  propsRateBuckets.clear();
  propsInflightStarts.clear();
  propsInflightSeq = 0;
}

function prunePropsInflight(nowMs) {
  for (const [token, startedAt] of propsInflightStarts) {
    if (nowMs - startedAt > PROPS_EVAL_INFLIGHT_STALE_MS) propsInflightStarts.delete(token);
  }
}

function prunePropsRateBuckets(nowMs) {
  if (propsRateBuckets.size < 1024) return;
  for (const [key, bucket] of propsRateBuckets) {
    if (!bucket || nowMs >= bucket.resetAt) propsRateBuckets.delete(key);
  }
  if (propsRateBuckets.size > 4096) propsRateBuckets.clear();
}

function propsClientKey(request) {
  const cf = String(request.headers.get("cf-connecting-ip") || "").trim();
  if (cf) return cf;
  const forwarded = String(request.headers.get("x-forwarded-for") || "").split(",")[0].trim();
  return forwarded || "anonymous";
}

function takePropsRateLimit(key, nowMs) {
  prunePropsRateBuckets(nowMs);
  let bucket = propsRateBuckets.get(key);
  if (!bucket || nowMs >= bucket.resetAt) {
    bucket = { count: 0, resetAt: nowMs + PROPS_EVAL_RATE_WINDOW_MS };
    propsRateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  const allowed = bucket.count <= PROPS_EVAL_RATE_LIMIT;
  return {
    allowed,
    limit: PROPS_EVAL_RATE_LIMIT,
    remaining: Math.max(0, PROPS_EVAL_RATE_LIMIT - bucket.count),
    resetAt: bucket.resetAt,
    retryAfter: Math.max(1, Math.ceil((bucket.resetAt - nowMs) / 1000))
  };
}

// A busy rejection does no evaluation work, so it must not spend rate budget.
// Refund the count and report the restored remaining value in the response.
function refundPropsRateLimit(key, nowMs) {
  const bucket = propsRateBuckets.get(key);
  if (!bucket || nowMs >= bucket.resetAt || bucket.count <= 0) return 0;
  bucket.count -= 1;
  return Math.max(0, PROPS_EVAL_RATE_LIMIT - bucket.count);
}

async function readBodyLimited(request, maxBytes) {
  const rawLength = request.headers.get("content-length");
  if (rawLength !== null && rawLength !== "") {
    const declared = Number(rawLength);
    if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, status: 413, error: "Request body too large" };
  }
  try {
    if (request.body && typeof request.body.getReader === "function") {
      const reader = request.body.getReader();
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        total += value.byteLength || value.length || 0;
        if (total > maxBytes) {
          try { await reader.cancel(); } catch (_) {}
          return { ok: false, status: 413, error: "Request body too large" };
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(total);
      let offset = 0;
      for (const chunk of chunks) {
        const arr = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        bytes.set(arr, offset);
        offset += arr.byteLength;
      }
      return { ok: true, text: new TextDecoder().decode(bytes) };
    }
    const text = await request.text();
    const size = new TextEncoder().encode(text).byteLength;
    if (size > maxBytes) return { ok: false, status: 413, error: "Request body too large" };
    return { ok: true, text };
  } catch (_) {
    return { ok: false, status: 400, error: "Unable to read request body" };
  }
}

const CORS_HEADERS = Object.freeze({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, accept, if-none-match, mcp-session-id, mcp-protocol-version, last-event-id, x-collector-token",
  "access-control-expose-headers": "etag, mcp-session-id, mcp-protocol-version, retry-after, x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset, x-feed-stale, x-feed-age-ms",
  "access-control-max-age": "86400"
});

async function bootJsonResponse(request, body, etag, inm) {
  // Cloudflare negotiates gzip/brotli at the edge; keep the Worker body plain JSON
  // so the runtime never double-encodes it.
  const baseHeaders = { ...CORS_HEADERS, "cache-control": "public, max-age=30, stale-while-revalidate=120", "etag": etag, "vary": "accept-encoding" };
  if (inm && inm === etag) return new Response(null, { status: 304, headers: baseHeaders });
  return new Response(body, { status: 200, headers: { ...baseHeaders, "content-type": "application/json; charset=utf-8" } });
}

function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...CORS_HEADERS,
      ...(extraHeaders && typeof extraHeaders === "object" ? extraHeaders : {})
    }
  });
}

function constantTimeEqual(supplied, expected) {
  const a = String(supplied || "");
  const b = String(expected || "");
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

async function sha256Hex(text) {
  try {
    if (typeof crypto !== "undefined" && crypto && typeof crypto.subtle?.digest === "function") {
      const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(String(text || "")));
      return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
    }
  } catch (_) {}
  let hash = 0;
  const str = String(text || "");
  for (let i = 0; i < str.length; i++) hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
  return Math.abs(hash).toString(16);
}

function parseSince(raw, fallback) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n < 1e12 ? n * 1000 : n;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : fallback;
}

function sharpFallbackBase(env = {}) {
  const value = String(env?.SHARP_FALLBACK_URL ?? env?.SHARP_WORKER_FALLBACK_URL ?? "").trim().replace(/\/+$/, "");
  if (!value || /^(off|none|disabled|false|0)$/i.test(value)) return "";
  return value;
}

// Cloudflare D1 is retired for sharp data. When NEON_SHARP_URL is set, all
// sharp/CLV/boot routes proxy to the Neon sharpfeed Function. The SBR proxy,
// MCP tool endpoints, and POST /v1/props/evaluate run in this Worker so the
// shared quant-engine and the props response schema stay in sync with the
// dashboard bundle.
async function proxyNeonSharp(request, url, env, fetchImpl) {
  const base = String(env?.NEON_SHARP_URL || "").trim().replace(/\/+$/, "");
  if (!base || typeof fetchImpl !== "function") return null;
  const targetPath = url.pathname === "/" ? "/v1/health" : url.pathname;
  const headers = new Headers();
  for (const name of ["accept", "content-type", "if-none-match", "x-collector-token"]) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  let bodyText;
  if (request.method !== "GET" && request.method !== "HEAD") {
    try { bodyText = await request.clone().text(); } catch (_) { bodyText = undefined; }
  }
  try {
    const res = await fetchImpl(`${base}${targetPath}${url.search}`, { method: request.method, headers, body: bodyText });
    if (!res) return null;
    const outHeaders = new Headers();
    try {
      for (const [k, v] of res.headers) {
        if (/^(content-type|cache-control|etag|vary|x-feed-stale|x-feed-age-ms)$/i.test(k)) outHeaders.set(k, v);
      }
    } catch (_) {}
    outHeaders.set("access-control-allow-origin", "*");
    outHeaders.set("x-sharp-proxy", "cloudflare-to-neon");
    const body = typeof res.arrayBuffer === "function" ? await res.arrayBuffer() : await res.text();
    return new Response(body, { status: res.status || 200, headers: outHeaders });
  } catch (_) {
    return null;
  }
}

async function proxySharpFallback(url, env, fetchImpl, disabled = false) {
  if (disabled) return null;
  const base = sharpFallbackBase(env);
  if (!base || typeof fetchImpl !== "function") return null;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 6000) : null;
  try {
    const res = await fetchImpl(`${base}${url.pathname}${url.search}`, {
      method: "GET",
      headers: { accept: "application/json", "x-sharp-fallback-hop": "cloudflare-to-render" },
      signal: controller?.signal
    });
    if (!res || !res.ok) return null;
    let payload = null;
    if (typeof res.json === "function") payload = await res.json();
    else if (typeof res.text === "function") {
      const text = await res.text();
      payload = text ? JSON.parse(text) : null;
    }
    if (!payload || typeof payload !== "object") return null;
    return jsonResponse({ ...payload, fallback: true, fallbackSource: base }, 200);
  } catch (_) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createStore(env = {}, deps = {}) {
  if (deps.store) return deps.store;
  const primary = env && env.DB ? createD1Store(env.DB) : createMemoryStore();
  const secondary = deps.fallbackStore || (env && env.DB_FALLBACK ? createD1Store(env.DB_FALLBACK) : null);
  return createFailoverStore(primary, secondary);
}

function feedCacheTtl(env = {}) {
  return clampInt(env?.FEED_CACHE_TTL_SECONDS, 0, 300, 30);
}

async function cachedFeedResponse(request, env, ttlSeconds, build) {
  const cache = ttlSeconds > 0 && typeof caches !== "undefined" && caches && caches.default ? caches.default : null;
  if (!cache) return build();
  const key = new Request(request.url, { method: "GET" });
  try {
    const hit = await cache.match(key);
    if (hit) return hit;
  } catch (_) {}
  const response = await build();
  if (response && response.ok) {
    try {
      const headers = new Headers(response.headers);
      headers.set("cache-control", `public, max-age=${ttlSeconds}`);
      await cache.put(key, new Response(response.clone().body, { status: response.status, headers }));
    } catch (_) {}
  }
  return response;
}

/** ESPN collection is disabled by default in deployments; tests without the flag keep it on. */
export function espnCollectionEnabled(env = {}) {
  return String(env?.ESPN_COLLECTION_ENABLED ?? "").trim().toLowerCase() !== "false";
}

export async function collectOnce(env = {}, deps = {}) {
  const nowMs = Number.isFinite(Number(deps.nowMs)) ? Number(deps.nowMs) : Date.now();
  const fetchImpl = deps.fetchImpl || (typeof fetch === "function" ? fetch : null);
  const store = createStore(env, deps);
  const includeOdds = deps.includeOdds !== false && espnCollectionEnabled(env);
  const includeSharp = deps.includeSharp !== false;
  const errors = [];
  const warnings = [];
  let oddsRows = [];
  let sharpRows = [];
  let requests = 0;

  if (!fetchImpl) {
    errors.push("fetch is unavailable");
  } else {
    // Split one invocation's fetch budget between ESPN and Pinnacle so the run
    // stays inside the Workers Free limit (50 external subrequests; redirects
    // also count). Pinnacle keeps at least 3 calls when it is enabled.
    const totalBudget = requestBudget(env);
    const plannedLeagues = includeOdds ? planEspnLeagueRun(env, nowMs) : [];
    const pinnacleReserve = includeSharp ? 3 : 0;
    const espnBudget = Math.min(plannedLeagues.length, totalBudget, Math.max(0, totalBudget - pinnacleReserve));
    const pinnacleBudget = Math.max(0, totalBudget - espnBudget);
    const tasks = [];
    if (includeOdds && espnBudget > 0) {
      tasks.push(collectEspnOdds({
        env, fetchImpl, nowMs, maxRequests: espnBudget,
        leagues: plannedLeagues.slice(0, espnBudget)
      }).then(r => ({ kind: "odds", r })));
    }
    if (includeSharp) {
      tasks.push(collectPinnacleSharp({ env, fetchImpl, nowMs, maxRequests: pinnacleBudget }).then(r => ({ kind: "sharp", r })));
    }
    for (const settled of await Promise.allSettled(tasks)) {
      if (settled.status === "fulfilled") {
        const { kind, r } = settled.value;
        const rows = Array.isArray(r?.rows) ? r.rows : [];
        if (kind === "odds") oddsRows = oddsRows.concat(rows);
        else sharpRows = sharpRows.concat(rows);
        if (Array.isArray(r?.errors)) errors.push(...r.errors);
        if (Array.isArray(r?.warnings)) warnings.push(...r.warnings);
        requests += Number(r?.requests) || 0;
      } else {
        errors.push(`collector: ${settled.reason?.message || settled.reason}`);
      }
    }
  }

  let savedOdds = 0, savedSharp = 0, savedProps = 0;
  try { savedOdds = await store.saveOddsSnapshots(oddsRows); } catch (err) { errors.push(`store odds save: ${err?.message || err}`); }
  try { savedSharp = await store.saveSharpSnapshots(sharpRows); } catch (err) { errors.push(`store sharp save: ${err?.message || err}`); }
  if (typeof store.saveSharpProps === "function") {
    try { savedProps = await store.saveSharpProps(sharpRows); } catch (err) { errors.push(`store sharp props save: ${err?.message || err}`); }
  }
  let clvClosed = 0;
  try {
    const clvRes = await closeOpenClvSignals(store, nowMs);
    clvClosed = Number(clvRes.closed) || 0;
  } catch (err) { warnings.push(`clv close: ${err?.message || err}`); }

  const retentionDays = clampInt(env.RETENTION_DAYS, 1, 90, DEFAULT_RETENTION_DAYS);
  const pruneEveryMin = clampInt(env.PRUNE_INTERVAL_MINUTES, 1, 1440, 60);
  const shouldPrune = deps.forcePrune === true || (Math.floor(nowMs / 60000) % pruneEveryMin === 0);
  if (shouldPrune) {
    try { await store.prune(nowMs - retentionDays * 86400000); } catch (err) { errors.push(`store prune: ${err?.message || err}`); }
  }

  const finishedAt = Math.max(nowMs, Date.now());
  const run = {
    startedAt: nowMs,
    finishedAt,
    oddsCount: savedOdds,
    sharpCount: savedSharp,
    errors: errors.slice(0, 12).join("; ").slice(0, 2000),
    warnings: warnings.slice(0, 12).join("; ").slice(0, 2000),
    ok: errors.length === 0
  };
  try { await store.recordRun(run); } catch (err) { errors.push(`store run log: ${err?.message || err}`); }

  try {
    const boot = await buildBootSnapshot(env, store, finishedAt, deps);
    if (typeof store.saveBootSnapshot === "function") await store.saveBootSnapshot(boot, finishedAt);
  } catch (_) {}

  return {
    ok: run.ok,
    partial: !run.ok && (savedOdds + savedSharp) > 0,
    startedAt: nowMs,
    finishedAt,
    oddsCount: savedOdds,
    sharpCount: savedSharp,
    sharpPropCount: savedProps,
    clvClosed,
    requests,
    errors,
    warnings
  };
}

export const FEED_STALE_AFTER_MS = 5 * 60 * 1000;

// A transient upstream 503 must serve the last stored D1 state with an explicit
// stale flag and age instead of reporting live fresh data.
export function feedFreshness(events, nowMs) {
  const list = Array.isArray(events) ? events : [];
  let latest = 0;
  for (const e of list) {
    const ts = Number(e && (e.sourceQuoteAt ?? e.latest?.sourceQuoteAt));
    if (Number.isFinite(ts) && ts > latest) latest = ts;
  }
  const ageMs = list.length && latest > 0 ? Math.max(0, nowMs - latest) : null;
  return { latestQuoteAt: latest || null, ageMs, stale: Boolean(list.length && (ageMs === null || ageMs > FEED_STALE_AFTER_MS)) };
}

export async function buildBootSnapshot(env = {}, store = null, nowMs = Date.now(), deps = {}) {
  const s = store || createStore(env, deps);
  const sinceMs = nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000;
  let sharpEvents = [];
  let oddsEvents = [];
  try {
    const feedRows = typeof s.getSharpFeedRows === "function"
      ? await s.getSharpFeedRows({ sinceMs, sport: "", provider: "", limit: 200, nowMs })
      : null;
    sharpEvents = feedRows
      ? buildSharpFeedFromRows(feedRows, { nowMs, sinceMs, sport: "", provider: "", limit: 200 })
      : buildSharpFeed(await s.getSharpSnapshots({ sinceMs, limit: 5000 }), { nowMs, sinceMs, sport: "", provider: "", limit: 200 });
  } catch (_) { sharpEvents = []; }
  try {
    const oddsRows = typeof s.getOddsFeedRows === "function"
      ? await s.getOddsFeedRows({ sinceMs, sport: "", limit: 200, nowMs })
      : null;
    oddsEvents = oddsRows
      ? buildOddsFeedFromRows(oddsRows, { nowMs, sinceMs, sport: "", eventKey: "", limit: 200 })
      : buildOddsFeed(await s.getOddsSnapshots({ sinceMs, limit: 5000 }), { nowMs, sinceMs, sport: "", eventKey: "", limit: 200 });
  } catch (_) { oddsEvents = []; }
  let clv = null;
  try { clv = await getClvSummary(s, nowMs); } catch (_) { clv = null; }
  let latestRun = null;
  try { latestRun = await s.getLatestRun(); } catch (_) { latestRun = null; }
  const freshCount = sharpEvents.filter(e => { const ts = Number(e.sourceQuoteAt ?? e.latest?.sourceQuoteAt); return Number.isFinite(ts) && ts > 0 && nowMs - ts <= 300000; }).length;
  const sharpTransitionCount = sharpEvents.reduce((n, e) => n + Math.max(0, (Number(e.snapshots) || 1) - 1), 0);
  const fresh = feedFreshness(sharpEvents, nowMs);
  return {
    schema: "sports-boot-snapshot-v1",
    generatedAt: new Date(nowMs).toISOString(),
    generatedAtMs: nowMs,
    count: sharpEvents.length + oddsEvents.length,
    sharpCount: sharpEvents.length,
    oddsCount: oddsEvents.length,
    freshCount,
    sharpTransitionCount,
    stale: fresh.stale,
    ageMs: fresh.ageMs,
    latestQuoteAt: fresh.latestQuoteAt,
    sharpEvents,
    oddsEvents,
    clv,
    latestRun,
    health: { ok: true, version: SERVICE_VERSION, storage: "d1", generatedAtMs: nowMs, sharpCount: sharpEvents.length, oddsCount: oddsEvents.length, freshCount, sharpTransitionCount, latestRunOk: latestRun ? Boolean(latestRun.ok) : null }
  };
}

export function runScheduled(controller, env, ctx, deps = {}) {
  const scheduledTime = Number(controller?.scheduledTime);
  const nowMs = Number.isFinite(scheduledTime) && scheduledTime > 0 ? scheduledTime : deps.nowMs;
  const cron = String(controller?.cron || "");
  const timeMs = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  // Minute cron refreshes sharp quotes so snapshots stay inside the 2-minute
  // executable window. ESPN odds run every fifth minute to cap D1 writes.
  const minuteOdds = cron === "* * * * *" ? new Date(timeMs).getUTCMinutes() % 5 === 0 : true;
  const includeOdds = espnCollectionEnabled(env) && (typeof deps.includeOdds === "boolean" ? deps.includeOdds : minuteOdds);
  const run = collectOnce(env, { ...deps, nowMs, includeOdds, includeSharp: deps.includeSharp !== false });
  if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(run);
  return run;
}

export async function handleRequest(request, env = {}, deps = {}) {
  const nowMs = Number.isFinite(Number(deps.nowMs)) ? Number(deps.nowMs) : Date.now();
  const store = createStore(env, deps);
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const method = String(request.method || "GET").toUpperCase();
  const fallbackFetch = deps.fetchImpl || (typeof fetch === "function" ? fetch : null);
  const fallbackHopBlocked = Boolean(request.headers?.get?.("x-sharp-fallback-hop"));

  // SBR proxy paths keep their own strict Origin allowlist CORS. The root path
  // accepts SBR POSTs so one Worker base URL works for both dashboard fields;
  // GET / stays the health endpoint.
  const isSbrPath = path === SBR_PROXY_PATH || path === "/sbr-proxy" || path === "/";
  if (isSbrPath && (path !== "/" || method === "POST" || method === "OPTIONS")) {
    const fetchImpl = deps.fetchImpl || fetch;
    return handleSbrProxy(request, fetchImpl, { env });
  }

  if (method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });

  // Neon is the sharp data backend. SBR proxy paths, MCP, and the props
  // evaluation endpoint stay local in this Worker.
  if (env && env.NEON_SHARP_URL && path !== "/mcp" && path !== "/v1/mcp" && path !== "/v1/props/evaluate") {
    const proxied = await proxyNeonSharp(request, url, env, fallbackFetch);
    if (proxied) return proxied;
  }

  try {
    if ((path === "/mcp" || path === "/v1/mcp") && method !== "OPTIONS") {
      return handleMcpRequest(request, env, { ...deps, store, nowMs });
    }

    if (method === "GET" && (path === "/" || path === "/v1/health")) {
      let lastRun = null;
      let readError = null;
      try { lastRun = await store.getLatestRun(); } catch (err) { readError = String(err?.message || err); }
      const durable = store.kind === "d1" || store.kind === "d1-failover";
      const d1Ok = !readError && (!lastRun || lastRun.ok !== false);
      return jsonResponse({
        ok: d1Ok,
        service: SERVICE_NAME,
        version: SERVICE_VERSION,
        generatedAt: new Date(nowMs).toISOString(),
        storage: store.kind,
        durable,
        fallbackConfigured: Boolean(env && env.DB_FALLBACK),
        sharpFallbackConfigured: Boolean(sharpFallbackBase(env)),
        sharpFallbackUrl: sharpFallbackBase(env) || null,
        sharpFeedSource: "d1",
        lastRunSource: "d1",
        d1: {
          storage: store.kind,
          durable,
          ok: d1Ok,
          lastRunSource: "d1",
          lastRun,
          ...(readError ? { error: readError.slice(0, 200) } : {})
        },
        feedCacheTtlSeconds: feedCacheTtl(env),
        lastRun,
        providers: {
          pinnacle: { source: "sportsdata-mcp Pinnacle Arcadia port", baseUrl: env.PINNACLE_BASE_URL || "https://guest.api.arcadia.pinnacle.com/0.1" },
          espn: { enabled: espnCollectionEnabled(env), leagues: parseEspnLeagues(env.ESPN_LEAGUES).map(l => `${l.sport}/${l.league}`) }
        },
        mcp: {
          endpoint: MCP_ENDPOINT,
          transport: "streamable-http",
          server: MCP_SERVER_INFO,
          tools: listMcpTools().length
        },
        sbrProxy: {
          endpoints: ["POST /", `POST ${SBR_PROXY_PATH}`],
          configured: isSbrProxyConfigured(env),
          requires: ["SBR_PROXY_TOKEN", "ALLOWED_ORIGINS"]
        },
        endpoints: ["/v1/health", "/v1/snapshot/boot", "/v1/sharp-feed", "/v1/sharp-history", "/v1/odds-snapshots", "/v1/clv/summary", "POST /v1/clv/signals", "/v1/prop-clv/positions", "POST /v1/prop-clv/takes", "POST /v1/prop-clv/snapshots", "/v1/player-baselines", "POST /v1/player-baselines", "POST /v1/collect", "POST /v1/props/evaluate", "POST /mcp", `POST ${SBR_PROXY_PATH}`]
      });
    }

    if (method === "POST" && path === "/v1/player-baselines") {
      let body = null;
      try { body = await request.json(); } catch (_) { body = null; }
      const rawList = Array.isArray(body?.baselines) ? body.baselines : (body && typeof body === "object" ? [body] : []);
      if (!rawList.length) return jsonResponse({ error: "baselines array is required" }, 400);
      if (rawList.length > 1000) return jsonResponse({ error: "at most 1000 baselines per request" }, 400);
      if (typeof store.savePlayerBaselines !== "function") return jsonResponse({ error: "player baseline store is unavailable" }, 503);
      const saved = await store.savePlayerBaselines(rawList.map(row => ({ ...row, updatedAt: Number(row?.updatedAt) || nowMs })));
      return jsonResponse({ ok: true, saved, updatedAt: new Date(nowMs).toISOString() });
    }

    if (method === "GET" && path === "/v1/player-baselines") {
      if (typeof store.getPlayerBaselines !== "function") return jsonResponse({ error: "player baseline store is unavailable" }, 503);
      const limit = Math.max(1, Math.min(5000, Number(url.searchParams.get("limit")) || 1000));
      const player = String(url.searchParams.get("player") || "").trim();
      const league = String(url.searchParams.get("league") || "").trim();
      const sport = String(url.searchParams.get("sport") || "").trim();
      const sinceMs = parseSince(url.searchParams.get("since"), 0);
      const baselines = await store.getPlayerBaselines({ limit, player: player || undefined, league: league || undefined, sport: sport || undefined, sinceMs });
      return jsonResponse({ schema: "sports-player-baselines-v1", generatedAt: new Date(nowMs).toISOString(), count: baselines.length, baselines });
    }

    if (method === "POST" && path === "/v1/prop-clv/snapshots") {
      let body = null;
      try { body = await request.json(); } catch (_) { body = null; }
      const rawList = Array.isArray(body?.snapshots) ? body.snapshots : [];
      if (!rawList.length) return jsonResponse({ error: "snapshots array is required" }, 400);
      if (rawList.length > 500) return jsonResponse({ error: "at most 500 snapshots per request" }, 400);
      if (typeof store.savePropClvPositions !== "function") return jsonResponse({ error: "prop CLV table is unavailable" }, 503);
      const rows = [];
      for (const s of rawList) {
        if (!s || !s.canonicalKey) continue;
        const parts = String(s.canonicalKey).split("|");
        rows.push({
          positionKey: String(s.canonicalKey), eventId: String(s.eventId || parts[0] || ""), eventKey: String(s.eventId || parts[0] || ""),
          league: s.league || null, startMs: Number.isFinite(Number(s.startMs)) ? Number(s.startMs) : null,
          normalizedPlayer: String(parts[1] || "").replace(/^name:/, ""), marketKey: String(parts[2] || "").toLowerCase(),
          line: Number(parts[3]) || 0, openProb: Number(s.fairOverProb), openOverOdds: s.bestOverOdds ?? null, openUnderOdds: s.bestUnderOdds ?? null,
          openAt: Number(s.quotedAt) || Number(s.frozenAt) || nowMs,
          closeProb: Number(s.fairOverProb), propCloseProb: Number(s.fairOverProb), closeOverOdds: s.bestOverOdds ?? null, closeUnderOdds: s.bestUnderOdds ?? null,
          closeAt: Number(s.frozenAt) || nowMs, propCloseAt: Number(s.frozenAt) || nowMs,
          closeAnchor: String((Array.isArray(s.sourceBooks) && s.sourceBooks[0]) || "consensus"), bookCount: Number(s.bookCount) || 0,
          books: Array.isArray(s.sourceBooks) ? s.sourceBooks : null, updatedAt: Number(s.frozenAt) || nowMs
        });
      }
      const saved = rows.length ? await store.savePropClvPositions(rows) : 0;
      return jsonResponse({ ok: true, saved, count: rows.length, clv: await getClvSummary(store, nowMs) });
    }

    if (method === "POST" && path === "/v1/prop-clv/takes") {
      let body = null;
      try { body = await request.json(); } catch (_) { body = null; }
      const rawList = Array.isArray(body?.takes) ? body.takes : (body && typeof body === "object" ? [body] : []);
      if (!rawList.length) return jsonResponse({ error: "takes array is required" }, 400);
      if (rawList.length > 250) return jsonResponse({ error: "at most 250 takes per request" }, 400);
      const results = [];
      let recorded = 0;
      for (const raw of rawList) {
        try {
          const res = await recordPropTake(store, raw, nowMs);
          if (res.recorded) recorded++;
          results.push(res);
        } catch (err) {
          results.push({ recorded: false, reason: String(err?.message || err) });
        }
      }
      return jsonResponse({ ok: true, recorded, skipped: results.length - recorded, results: results.slice(0, 12), clv: await getClvSummary(store, nowMs) });
    }

    if (method === "GET" && path === "/v1/prop-clv/positions") {
      if (typeof store.getPropClvPositions !== "function") return jsonResponse({ error: "prop CLV table is unavailable" }, 503);
      const limit = Math.max(1, Math.min(5000, Number(url.searchParams.get("limit")) || 500));
      const eventId = String(url.searchParams.get("eventId") || url.searchParams.get("eventKey") || "").trim();
      const settledOnly = ["1", "true"].includes(String(url.searchParams.get("settled") || "").toLowerCase());
      try {
        const positions = await store.getPropClvPositions({ limit, eventId: eventId || undefined, settledOnly });
        const all = eventId || settledOnly ? await store.getPropClvPositions({ limit: 100000 }) : positions;
        if (!positions.length && sharpFallbackBase(env)) {
          const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
          if (proxied) return proxied;
        }
        return jsonResponse({ schema: "sports-prop-clv-positions-v1", generatedAt: new Date(nowMs).toISOString(), count: positions.length, summary: summarizePropClvPositions(all, nowMs), positions });
      } catch (err) {
        const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
        if (proxied) return proxied;
        throw err;
      }
    }

    if (method === "GET" && path === "/v1/clv/summary") {
      try {
        return jsonResponse(await getClvSummary(store, nowMs));
      } catch (err) {
        const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
        if (proxied) return proxied;
        throw err;
      }
    }

    if (method === "POST" && (path === "/v1/clv/signals" || path === "/v1/clv/signal")) {
      let body = null;
      try { body = await request.json(); } catch (_) { body = null; }
      const rawList = Array.isArray(body?.signals) ? body.signals : (body && typeof body === "object" ? [body] : []);
      if (!rawList.length) return jsonResponse({ error: "signals array is required" }, 400);
      if (rawList.length > 250) return jsonResponse({ error: "at most 250 signals per request" }, 400);
      const results = [];
      let recorded = 0;
      for (const raw of rawList) {
        try {
          const res = await recordClvSignal(store, raw, nowMs);
          if (res.recorded) recorded++;
          if (String(raw?.kind || "").toLowerCase() === "player_consensus" && raw?.player && Number.isFinite(Number(raw?.line))) {
            try { await recordPropTake(store, raw, nowMs); } catch (_) {}
          }
          results.push(res);
        } catch (err) {
          results.push({ recorded: false, reason: String(err?.message || err) });
        }
      }
      return jsonResponse({ ok: true, recorded, skipped: results.length - recorded, results: results.slice(0, 12), clv: await getClvSummary(store, nowMs) });
    }

    if (method === "GET" && path === "/v1/sharp-feed") {
      return await cachedFeedResponse(request, env, feedCacheTtl(env), async () => {
        try {
          const sinceMs = parseSince(url.searchParams.get("since"), nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
          const limit = clampInt(url.searchParams.get("limit"), 1, 500, 200);
          const sport = String(url.searchParams.get("sport") || "").trim().toLowerCase();
          const provider = String(url.searchParams.get("provider") || "").trim();
          const feedRows = typeof store.getSharpFeedRows === "function"
            ? await store.getSharpFeedRows({ sinceMs, sport, provider, limit, nowMs })
            : null;
          const events = feedRows
            ? buildSharpFeedFromRows(feedRows, { nowMs, sinceMs, sport, provider, limit })
            : buildSharpFeed(await store.getSharpSnapshots({ sinceMs, provider: provider || undefined, limit: 5000 }), { nowMs, sinceMs, sport, provider, limit });
          if (typeof store.getSharpProps === "function" && events.length) {
            try {
              const propRows = await store.getSharpProps({ sinceMs, provider: provider || undefined });
              attachPropsToSharpEvents(events, propRows);
            } catch (_) { /* prop table missing or unreadable must not fail the sharp feed */ }
          }
          if (!events.length && sharpFallbackBase(env)) {
            const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
            if (proxied) return proxied;
          }
          const snapshotCount = events.reduce((n, e) => n + Math.max(1, Number(e.snapshots) || 1), 0);
          const transitionCount = events.reduce((n, e) => n + Math.max(0, (Number(e.snapshots) || 1) - 1), 0);
          const freshCount = events.filter(e => { const ts = Number(e.sourceQuoteAt ?? e.latest?.sourceQuoteAt); return Number.isFinite(ts) && ts > 0 && nowMs - ts <= 300000; }).length;
          const fresh = feedFreshness(events, nowMs);
          return jsonResponse({
            schema: "sports-sharp-feed-v1",
            generatedAt: new Date(nowMs).toISOString(),
            source: "sportsdata-worker (sportsdata-mcp Pinnacle Arcadia port)",
            fallback: false,
            count: events.length,
            snapshotCount,
            transitionCount,
            freshCount,
            stale: fresh.stale,
            ageMs: fresh.ageMs,
            latestQuoteAt: fresh.latestQuoteAt,
            clv: await getClvSummary(store, nowMs),
            events
          }, 200, { "x-feed-stale": fresh.stale ? "true" : "false", "x-feed-age-ms": fresh.ageMs === null ? "unknown" : String(fresh.ageMs) });
        } catch (err) {
          const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
          if (proxied) return proxied;
          throw err;
        }
      });
    }

    if (method === "GET" && path === "/v1/sharp-history") {
      const eventKey = String(url.searchParams.get("eventKey") || "").trim();
      if (!eventKey) return jsonResponse({ error: "eventKey is required" }, 400);
      try {
        const sinceMs = parseSince(url.searchParams.get("since"), nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
        const limit = clampInt(url.searchParams.get("limit"), 1, 500, 200);
        const provider = String(url.searchParams.get("provider") || "").trim();
        const snapshots = await store.getSharpSnapshots({ sinceMs, eventKey, provider: provider || undefined, limit });
        if (!snapshots.length && sharpFallbackBase(env)) {
          const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
          if (proxied) return proxied;
        }
        return jsonResponse({
          schema: "sports-sharp-history-v1",
          generatedAt: new Date(nowMs).toISOString(),
          eventKey,
          count: snapshots.length,
          snapshots
        });
      } catch (err) {
        const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
        if (proxied) return proxied;
        throw err;
      }
    }

    if (method === "GET" && path === "/v1/odds-snapshots") {
      return await cachedFeedResponse(request, env, feedCacheTtl(env), async () => {
        try {
          const sinceMs = parseSince(url.searchParams.get("since"), nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
          const limit = clampInt(url.searchParams.get("limit"), 1, 500, 200);
          const sport = String(url.searchParams.get("sport") || "").trim().toLowerCase();
          const eventKey = String(url.searchParams.get("eventKey") || "").trim();
          const feedRows = typeof store.getOddsFeedRows === "function"
            ? await store.getOddsFeedRows({ sinceMs, eventKey: eventKey || undefined, sport, limit, nowMs })
            : null;
          const events = feedRows
            ? buildOddsFeedFromRows(feedRows, { nowMs, sinceMs, sport, eventKey, limit })
            : buildOddsFeed(await store.getOddsSnapshots({ sinceMs, eventKey: eventKey || undefined, limit: 5000 }), { nowMs, sinceMs, sport, eventKey, limit });
          if (!events.length && sharpFallbackBase(env)) {
            const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
            if (proxied) return proxied;
          }
          return jsonResponse({
            schema: "sports-odds-collector-v1",
            generatedAt: new Date(nowMs).toISOString(),
            source: "sportsdata-worker scheduled ESPN odds collector",
            count: events.length,
            events
          });
        } catch (err) {
          const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
          if (proxied) return proxied;
          throw err;
        }
      });
    }

    if (method === "GET" && path === "/v1/snapshot/boot") {
      let payload = null;
      const cached = typeof store.getLatestBootSnapshot === "function"
        ? await store.getLatestBootSnapshot().catch(() => null)
        : null;
      const cacheAge = cached && Number.isFinite(Number(cached.builtAt)) ? nowMs - Number(cached.builtAt) : Infinity;
      if (cached && cached.payload && cacheAge < 60000) {
        payload = cached.payload;
      } else {
        payload = await buildBootSnapshot(env, store, nowMs, deps);
        if (Number(payload?.count || 0) === 0 && sharpFallbackBase(env)) {
          const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
          if (proxied) return proxied;
        }
        if (typeof store.saveBootSnapshot === "function") {
          try { await store.saveBootSnapshot(payload, nowMs); } catch (_) {}
        }
      }
      if (Number(payload?.count || 0) === 0 && sharpFallbackBase(env)) {
        const proxied = await proxySharpFallback(url, env, fallbackFetch, fallbackHopBlocked);
        if (proxied) return proxied;
      }
      const body = JSON.stringify(payload);
      const etag = `"${(await sha256Hex(body)).slice(0, 32)}"`;
      const inm = String(request.headers.get("if-none-match") || "").replace(/^W\//, "");
      const bootRes = await bootJsonResponse(request, body, etag, inm);
      try {
        const h = new Headers(bootRes.headers);
        h.set("x-feed-stale", payload && payload.stale ? "true" : "false");
        h.set("x-feed-age-ms", payload && payload.ageMs !== null && payload.ageMs !== undefined ? String(payload.ageMs) : "unknown");
        return new Response(bootRes.body, { status: bootRes.status, headers: h });
      } catch (_) { return bootRes; }
    }

    if (path === "/v1/props" || path.startsWith("/v1/props/")) {
      if (path !== "/v1/props/evaluate") return jsonResponse({ error: "Not found" }, 404);
      if (method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405, { allow: "POST" });
      const clientKey = propsClientKey(request);
      const rate = takePropsRateLimit(clientKey, nowMs);
      const rateHeaders = {
        "x-ratelimit-limit": String(rate.limit),
        "x-ratelimit-remaining": String(rate.remaining),
        "x-ratelimit-reset": String(Math.ceil(rate.resetAt / 1000))
      };
      if (!rate.allowed) {
        return jsonResponse({ error: "Rate limit exceeded" }, 429, { ...rateHeaders, "retry-after": String(rate.retryAfter) });
      }
      const contentType = String(request.headers.get("content-type") || "").toLowerCase();
      if (!contentType.includes("application/json")) {
        return jsonResponse({ error: "Content-Type must be application/json" }, 415, rateHeaders);
      }
      const bodyRead = await readBodyLimited(request, PROPS_EVAL_MAX_BODY_BYTES);
      if (!bodyRead.ok) return jsonResponse({ error: bodyRead.error || "Invalid request body" }, bodyRead.status || 400, rateHeaders);
      prunePropsInflight(nowMs);
      if (propsInflightStarts.size >= PROPS_EVAL_MAX_INFLIGHT) {
        const remaining = refundPropsRateLimit(clientKey, nowMs);
        return jsonResponse({ error: "Server busy; try again shortly" }, 429, { ...rateHeaders, "x-ratelimit-remaining": String(remaining), "retry-after": "1" });
      }
      const inflightToken = ++propsInflightSeq;
      propsInflightStarts.set(inflightToken, nowMs);
      try {
        let body = null;
        try { body = JSON.parse(bodyRead.text); } catch (_) { return jsonResponse({ error: "Invalid JSON body" }, 400, rateHeaders); }
        const result = await evaluatePropsPayload(body, { QE: deps.QE });
        return jsonResponse(result, 200, rateHeaders);
      } catch (err) {
        const status = Number(err?.status) >= 400 && Number(err?.status) <= 599 ? Number(err.status) : 500;
        return jsonResponse({ schema: PROPS_EVAL_SCHEMA, error: String(err?.message || err) }, status, rateHeaders);
      } finally {
        propsInflightStarts.delete(inflightToken);
      }
    }

    if (method === "POST" && path === "/v1/collect") {
      const expected = String(env?.COLLECTOR_TOKEN || "").trim();
      if (!expected) return jsonResponse({ error: "COLLECTOR_TOKEN is not configured" }, 503);
      const supplied = String(request.headers.get("x-collector-token") || "");
      if (!constantTimeEqual(supplied, expected)) return jsonResponse({ error: "Unauthorized" }, 401);
      const result = await collectOnce(env, { ...deps, store, nowMs });
      return jsonResponse(result, 200);
    }

    return jsonResponse({ error: "Not found" }, 404);
  } catch (err) {
    const message = String(err?.message || err);
    // D1 free-tier limits reset at midnight UTC. Report a clear 503 with the
    // retry time instead of an opaque Worker exception (HTTP 1101).
    if (/D1_ERROR|row read limit|row write limit|exceeded/i.test(message)) {
      const midnight = new Date(nowMs);
      midnight.setUTCHours(24, 0, 0, 0);
      const retryAfter = Math.max(1, Math.ceil((midnight.getTime() - nowMs) / 1000));
      return jsonResponse({ error: message, retryAt: midnight.toISOString() }, 503, { "retry-after": String(retryAfter) });
    }
    return jsonResponse({ error: message }, 500);
  }
}

export default {
  async scheduled(controller, env, ctx) {
    return runScheduled(controller, env, ctx);
  },
  async fetch(request, env, ctx) {
    return handleRequest(request, env, {});
  }
};
