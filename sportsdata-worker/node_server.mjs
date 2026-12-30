#!/usr/bin/env node
// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/node_server.mjs — self-hosted mirror for the sharp feed
 *
 * Runs the same Pinnacle collector and D1 store SQL as the Cloudflare
 * sportsdata-sharp-feed Worker, backed by SQLite on a local disk. Used by the
 * optional Render web service (render.yaml).
 * ═══════════════════════════════════════════════════════════════════════ */

import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createSqliteD1 } from "./sqlite_store.mjs";
import {
  attachPropsToSharpEvents, buildOddsFeedFromSharpRows, buildSharpFeedFromRows, clampInt, collectPinnacleSharp, requestBudget
} from "./providers.mjs";
import { createD1Store } from "./store.mjs";
import { closeOpenClvSignals, getClvSummary, recordClvSignal } from "./clv.mjs";
import {
  applyFrozenPropCloses, freezePropClosesFromQuotes, gradeSettledPropPositions, ingestPropConsensus,
  recordPropTake, snapshotPropQuotes, summarizePropClvPositions, summarizePropCloseRows
} from "./prop-clv.mjs";
import { getForwardPicks, recordForwardPicks } from "./forward-picks.mjs";
import { collectSbrData, resolveSbrConfig } from "./sbr-client.mjs";
import { handleSbrProxy } from "./sbr-proxy.mjs";
import { createSbrStore } from "./sbr-store.mjs";
import { evaluatePropsPayload, PROPS_EVAL_SCHEMA } from "./props.mjs";
import { SERVICE_VERSION } from "./version.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const NODE_SERVICE_NAME = "sportsdata-render-worker";
export const NODE_SERVICE_VERSION = SERVICE_VERSION;
export const DEFAULT_FEED_LOOKBACK_DAYS = 14;
export const DEFAULT_RETENTION_DAYS = 14;
export const DEFAULT_SHARP_WORKER_FALLBACK_URL = "https://sportsdata-sharp-feed.georginaluna503.workers.dev";
export const PROPS_EVAL_MAX_BODY_BYTES = 4 * 1024 * 1024;

const MIGRATIONS = [
  "0001_init.sql",
  "0002_collector_run_warnings.sql",
  "0003_cleanup_pre_fix_minor_pinnacle_rows.sql",
  "0004_quote_state.sql",
  "0005_sharp_props.sql",
  "0006_source_quote_at.sql",
  "0007_clv_positions.sql",
  "0008_away_spread_odds.sql",
  "0009_sharp_props_source_quote_at.sql",
  "0010_clv_lines.sql",
  "0011_sbr.sql",
  "0012_forward_predictions.sql",
  "0013_prop_clv_positions.sql",
  "0014_player_baselines.sql",
  "0015_prop_close_alias.sql",
  "0016_prop_quotes_closes.sql",
  "0017_boot_snapshots.sql"
];

// Snapshot two-sided pregame prop quotes every 5 minutes. Closes are frozen
// on every collector tick because games start continuously.
export const PROP_QUOTE_SNAPSHOT_INTERVAL_MS = 5 * 60 * 1000;
let lastPropQuoteSnapshotBucket = -1;

const CORS_HEADERS = Object.freeze({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, if-none-match",
  "access-control-expose-headers": "etag"
});

export function applyMigrations(db, migrationsDir = join(HERE, "migrations")) {
  for (const file of MIGRATIONS) {
    const sql = readFileSync(join(migrationsDir, file), "utf8");
    try {
      db.exec(sql);
    } catch (err) {
      // Fresh databases get the column from 0001; older ones need 0002.
      if (!/duplicate column/i.test(String(err?.message || err))) throw err;
    }
  }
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

export function sharpWorkerFallbackBase(env = {}) {
  const configured = env?.SHARP_WORKER_FALLBACK_URL ?? env?.SHARP_FALLBACK_URL;
  const raw = configured === undefined ? DEFAULT_SHARP_WORKER_FALLBACK_URL : configured;
  const value = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!value || /^(off|none|disabled|false|0)$/i.test(value)) return "";
  return value;
}

function sharpWorkerFallbackConfigured(env = {}, options = {}) {
  if (options?.fallbackDisabled) return false;
  return Boolean(options?.fetchImpl || String(env?.SHARP_WORKER_FALLBACK_URL ?? env?.SHARP_FALLBACK_URL ?? "").trim());
}

async function fetchSharpWorkerJson(url, env, options = {}) {
  const base = sharpWorkerFallbackBase(env);
  if (!base) return null;
  const fetchImpl = options?.fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (typeof fetchImpl !== "function") return null;
  const target = `${base}${url.pathname}${url.search}`;
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeoutMs = clampInt(env?.SHARP_FALLBACK_TIMEOUT_MS, 500, 30000, 6000);
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetchImpl(target, { method: "GET", headers: { accept: "application/json", "x-sharp-fallback-hop": "render-to-cloudflare" }, signal: controller?.signal });
    if (!res || !res.ok) return null;
    if (typeof res.json === "function") {
      const parsed = await res.json();
      return parsed && typeof parsed === "object" ? parsed : null;
    }
    if (typeof res.text === "function") {
      const text = await res.text();
      if (!text) return null;
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === "object" ? parsed : null;
    }
    return null;
  } catch (_) {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function proxySharpWorker(url, env, options = {}) {
  if (options?.fallbackDisabled) return null;
  const base = sharpWorkerFallbackBase(env);
  if (!base) return null;
  const body = await fetchSharpWorkerJson(url, env, options);
  if (!body) return null;
  return {
    status: 200,
    body: { ...body, fallback: true, fallbackSource: base },
    headers: { "x-sharp-fallback": "render-to-sharp-worker" }
  };
}

async function healthPayload(env, store, nowMs, sbrStore = null) {
  const lastRun = await store.getLatestRun();
  let sbrStatus = null;
  if (sbrStore && typeof sbrStore.getSbrStatus === "function") {
    try { sbrStatus = await sbrStore.getSbrStatus(); } catch (_) { sbrStatus = null; }
  }
  const sbrConfig = resolveSbrConfig(env || {});
  let propClv = null;
  if (store && typeof store.getPropClvPositions === "function") {
    try { propClv = summarizePropClvPositions(await store.getPropClvPositions({ limit: 100000 }), nowMs); } catch (_) { propClv = null; }
  }
  let propQuoteCount = null;
  let propCloses = null;
  try {
    if (store && typeof store.countPropQuotes === "function") propQuoteCount = await store.countPropQuotes();
    if (store && typeof store.getPropCloses === "function") propCloses = summarizePropCloseRows(await store.getPropCloses({ limit: 100000 }));
  } catch (_) { /* prop quote tables may be missing on older databases */ }
  return {
    ok: lastRun ? lastRun.ok !== false : true,
    service: NODE_SERVICE_NAME,
    version: NODE_SERVICE_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    storage: "sqlite",
    durable: true,
    fallback: true,
    fallbackConfigured: Boolean(sharpWorkerFallbackBase(env)),
    sharpWorkerFallbackUrl: sharpWorkerFallbackBase(env) || null,
    propsEvaluation: {
      enabled: true,
      endpoint: "POST /v1/props/evaluate",
      runtime: "render",
      maxProps: 5000,
      maxBodyBytes: PROPS_EVAL_MAX_BODY_BYTES
    },
    feedCacheTtlSeconds: clampInt(env?.FEED_CACHE_TTL_SECONDS, 0, 300, 30),
    lastRun,
    providers: {
      pinnacle: {
        source: "sportsdata-mcp Pinnacle Arcadia port",
        baseUrl: env?.PINNACLE_BASE_URL || "https://guest.api.arcadia.pinnacle.com/0.1"
      },
      espn: { enabled: false },
      sbr: {
        enabled: sbrConfig.enabled,
        includeProps: sbrConfig.includeProps,
        endpoint: sbrConfig.endpoint,
        leagues: sbrConfig.leagues.map(l => l.key),
        ...(sbrStatus || {})
      }
    },
    sbr: {
      enabled: sbrConfig.enabled,
      includeProps: sbrConfig.includeProps,
      endpoint: sbrConfig.endpoint,
      ...(sbrStatus || {})
    },
    propClv,
    propQuotes: propQuoteCount,
    propCloses,
    endpoints: [
      "/v1/health", "/v1/snapshot/boot", "/v1/sharp-feed", "/v1/sharp-history", "/v1/odds-snapshots", "/v1/clv/summary",
      "POST /v1/clv/signals", "GET /v1/forward/picks", "POST /v1/forward/picks", "/v1/sbr/pipeline", "/v1/sbr/odds", "/v1/sbr/props", "/v1/sbr/calibration", "/v1/sbr/models", "POST /v1/sbr/collect",
      "/v1/prop-clv/positions", "POST /v1/prop-clv/takes", "/v1/player-baselines", "POST /v1/player-baselines", "POST /v1/props/evaluate"
    ]
  };
}

export async function handleNodeRequest(method, url, env, store, nowMs = Date.now(), body = null, options = {}) {
  const path = String(url.pathname || "/").replace(/\/+$/, "") || "/";
  const verb = String(method || "GET").toUpperCase();
  const sbrStore = options && options.sbrStore ? options.sbrStore : null;
  if (verb === "OPTIONS") return { status: 204, body: null };
  if (path === "/v1/props" || path.startsWith("/v1/props/")) {
    if (path !== "/v1/props/evaluate") return { status: 404, body: { error: "Not found" } };
    if (verb !== "POST") return { status: 405, body: { error: "Method not allowed" }, headers: { allow: "POST" } };
    if (options?.contentType !== undefined && !String(options.contentType || "").toLowerCase().includes("application/json")) {
      return { status: 415, body: { error: "Content-Type must be application/json" } };
    }
    try {
      const result = await evaluatePropsPayload(body, { QE: options?.QE, source: NODE_SERVICE_NAME });
      return { status: 200, body: result };
    } catch (err) {
      const status = Number(err?.status) >= 400 && Number(err?.status) <= 599 ? Number(err.status) : 500;
      return { status, body: { schema: PROPS_EVAL_SCHEMA, error: String(err?.message || err) } };
    }
  }
  if (verb === "POST" && path === "/v1/sbr/collect") {
    const expected = String(env?.COLLECTOR_TOKEN || "").trim();
    if (!expected) return { status: 503, body: { error: "COLLECTOR_TOKEN is not configured" } };
    if (!sbrStore) return { status: 503, body: { error: "SBR store is unavailable" } };
    const supplied = String(options?.collectorToken || "");
    if (supplied !== expected) return { status: 401, body: { error: "Unauthorized" } };
    const result = await collectSbrOnce(env, sbrStore, nowMs, options?.fetchImpl || fetch);
    return { status: 200, body: result };
  }
  if (verb === "POST" && path === "/v1/forward/picks") {
    const rawPicks = body && Array.isArray(body.picks) ? body.picks : (body && typeof body === "object" ? [body] : []);
    return recordForwardPicks(store, rawPicks, nowMs);
  }
  if (verb === "POST" && (path === "/v1/clv/signals" || path === "/v1/clv/signal")) {
    const rawList = Array.isArray(body?.signals) ? body.signals : (body && typeof body === "object" ? [body] : []);
    if (!rawList.length) return { status: 400, body: { error: "signals array is required" } };
    if (rawList.length > 250) return { status: 400, body: { error: "at most 250 signals per request" } };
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
    return { status: 200, body: { ok: true, recorded, skipped: results.length - recorded, results: results.slice(0, 12), clv: await getClvSummary(store, nowMs) } };
  }
  if (verb === "POST" && path === "/v1/prop-clv/takes") {
    const rawList = Array.isArray(body?.takes) ? body.takes : (body && typeof body === "object" ? [body] : []);
    if (!rawList.length) return { status: 400, body: { error: "takes array is required" } };
    if (rawList.length > 250) return { status: 400, body: { error: "at most 250 takes per request" } };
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
    return { status: 200, body: { ok: true, recorded, skipped: results.length - recorded, results: results.slice(0, 12), clv: await getClvSummary(store, nowMs) } };
  }
  if (verb === "POST" && path === "/v1/player-baselines") {
    const rawList = Array.isArray(body?.baselines) ? body.baselines : (body && typeof body === "object" ? [body] : []);
    if (!rawList.length) return { status: 400, body: { error: "baselines array is required" } };
    if (rawList.length > 1000) return { status: 400, body: { error: "at most 1000 baselines per request" } };
    if (typeof store.savePlayerBaselines !== "function") return { status: 503, body: { error: "player baseline store is unavailable" } };
    const saved = await store.savePlayerBaselines(rawList.map(row => ({ ...row, updatedAt: Number(row?.updatedAt) || nowMs })));
    return { status: 200, body: { ok: true, saved, updatedAt: new Date(nowMs).toISOString() } };
  }
  if (verb !== "GET") return { status: 405, body: { error: "Method not allowed" } };

  if (path === "/v1/clv/summary") {
    try {
      return { status: 200, body: await getClvSummary(store, nowMs) };
    } catch (err) {
      const proxied = await proxySharpWorker(url, env, options);
      if (proxied) return proxied;
      throw err;
    }
  }

  if (path === "/v1/prop-clv/positions") {
    if (typeof store.getPropClvPositions !== "function") return { status: 503, body: { error: "prop CLV table is unavailable" } };
    const limit = clampInt(url.searchParams.get("limit"), 1, 5000, 500);
    const eventId = String(url.searchParams.get("eventId") || url.searchParams.get("eventKey") || "").trim();
    const settledOnly = String(url.searchParams.get("settled") || "") === "1" || String(url.searchParams.get("settled") || "").toLowerCase() === "true";
          const positions = await store.getPropClvPositions({ limit, eventId: eventId || undefined, settledOnly });
      const all = eventId || settledOnly ? await store.getPropClvPositions({ limit: 100000 }) : positions;
      let propCloses = null;
      try {
        if (typeof store.getPropCloses === "function") propCloses = summarizePropCloseRows(await store.getPropCloses({ limit: 100000 }));
      } catch (_) { propCloses = null; }
      return {
        status: 200,
        body: {
          schema: "sports-prop-clv-positions-v1",
          generatedAt: new Date(nowMs).toISOString(),
          count: positions.length,
          summary: summarizePropClvPositions(all, nowMs),
          propCloses,
          positions
        }
      };
  }

  if (path === "/v1/player-baselines") {
    if (typeof store.getPlayerBaselines !== "function") return { status: 503, body: { error: "player baseline store is unavailable" } };
    const limit = clampInt(url.searchParams.get("limit"), 1, 5000, 1000);
    const player = String(url.searchParams.get("player") || "").trim();
    const league = String(url.searchParams.get("league") || "").trim();
    const sport = String(url.searchParams.get("sport") || "").trim();
    const sinceMs = url.searchParams.get("since") ? parseSince(url.searchParams.get("since"), 0) : 0;
    const baselines = await store.getPlayerBaselines({ limit, player: player || undefined, league: league || undefined, sport: sport || undefined, sinceMs });
    return {
      status: 200,
      body: {
        schema: "sports-player-baselines-v1",
        generatedAt: new Date(nowMs).toISOString(),
        count: baselines.length,
        baselines
      }
    };
  }

  if (path === "/v1/forward/picks") {
    const limit = clampInt(url.searchParams.get("limit"), 1, 2000, 500);
    const sinceMs = url.searchParams.get("since") ? parseSince(url.searchParams.get("since"), 0) : 0;
    const eventKey = String(url.searchParams.get("eventKey") || url.searchParams.get("eventId") || "").trim();
    try {
      const local = await getForwardPicks(store, { limit, sinceMs, eventKey: eventKey || undefined, nowMs });
      if (sharpWorkerFallbackConfigured(env, options) && local?.body && Number(local.body.count || 0) === 0) {
        const proxied = await proxySharpWorker(url, env, options);
        if (proxied) return proxied;
      }
      return local;
    } catch (err) {
      const proxied = await proxySharpWorker(url, env, options);
      if (proxied) return proxied;
      throw err;
    }
  }

  if (path === "/" || path === "/v1/health") {
    try {
      return { status: 200, body: await healthPayload(env, store, nowMs, sbrStore) };
    } catch (err) {
      const proxied = await proxySharpWorker(url, env, options);
      if (proxied) return proxied;
      throw err;
    }
  }

  if (path === "/v1/sbr/pipeline" || path === "/v1/sbr/status") {
    if (!sbrStore) return { status: 503, body: { error: "SBR store is unavailable" } };
    const pipeline = await sbrStore.getSbrPipeline({ nowMs });
    if (path === "/v1/sbr/status") return { status: 200, body: { ...pipeline, schema: "sports-sbr-status-v1" } };
    return { status: 200, body: pipeline };
  }

  if (path === "/v1/sbr/odds") {
    if (!sbrStore) return { status: 503, body: { error: "SBR store is unavailable" } };
    const league = String(url.searchParams.get("league") || "").trim();
    const sport = String(url.searchParams.get("sport") || "").trim().toLowerCase();
    const eventKey = String(url.searchParams.get("eventKey") || "").trim();
    const limit = clampInt(url.searchParams.get("limit"), 1, 500, 100);
    const result = await sbrStore.getSbrOdds({ league, sport, eventKey, limit });
    return { status: 200, body: { ...result, generatedAt: new Date(nowMs).toISOString() } };
  }

  if (path === "/v1/sbr/props") {
    if (!sbrStore) return { status: 503, body: { error: "SBR store is unavailable" } };
    const league = String(url.searchParams.get("league") || "").trim();
    const sport = String(url.searchParams.get("sport") || "").trim().toLowerCase();
    const eventKey = String(url.searchParams.get("eventKey") || "").trim();
    const player = String(url.searchParams.get("player") || "").trim();
    const limit = clampInt(url.searchParams.get("limit"), 1, 1000, 200);
    const sinceMs = parseSince(url.searchParams.get("since"), nowMs - 2 * 86400000);
    const result = await sbrStore.getSbrProps({ league, sport, eventKey, player, limit, sinceMs });
    return { status: 200, body: { ...result, generatedAt: new Date(nowMs).toISOString() } };
  }

  if (path === "/v1/sbr/calibration") {
    if (!sbrStore) return { status: 503, body: { error: "SBR store is unavailable" } };
    const league = String(url.searchParams.get("league") || "").trim();
    const limit = clampInt(url.searchParams.get("limit"), 1, 2000, 500);
    const sinceMs = parseSince(url.searchParams.get("since"), nowMs - 2 * 86400000);
    const result = await sbrStore.getSbrCalibration({ league, sinceMs, limit, nowMs });
    return { status: 200, body: result };
  }

  if (path === "/v1/sbr/models") {
    if (!sbrStore) return { status: 503, body: { error: "SBR store is unavailable" } };
    const league = String(url.searchParams.get("league") || "").trim();
    const sport = String(url.searchParams.get("sport") || "").trim().toLowerCase();
    const limit = clampInt(url.searchParams.get("limit"), 1, 500, 100);
    const result = await sbrStore.getSbrModels({ league, sport, limit, nowMs });
    return { status: 200, body: result };
  }

  const feedFreshness = (events) => {
    let latest = 0;
    for (const e of (Array.isArray(events) ? events : [])) { const ts = Number(e && (e.sourceQuoteAt ?? e.latest?.sourceQuoteAt)); if (Number.isFinite(ts) && ts > latest) latest = ts; }
    const ageMs = events.length && latest > 0 ? Math.max(0, nowMs - latest) : null;
    return { latestQuoteAt: latest || null, ageMs, stale: Boolean(events.length && (ageMs === null || ageMs > 5 * 60 * 1000)) };
  };
  if (path === "/v1/snapshot/boot") {
    let payload = null;
    let cached = null;
    try { cached = typeof store.getLatestBootSnapshot === "function" ? await store.getLatestBootSnapshot() : null; } catch (_) { cached = null; }
    const cacheAge = cached && Number.isFinite(Number(cached.builtAt)) ? nowMs - Number(cached.builtAt) : Infinity;
    if (cached && cached.payload && cacheAge < 60000) payload = cached.payload;
    else {
      const sinceMs = nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000;
      let sharpEvents = [], oddsEvents = [], clv = null, latestRun = null;
      try {
        const rows = await store.getSharpFeedRows({ sinceMs, sport: "", provider: "", limit: 200, nowMs });
        sharpEvents = buildSharpFeedFromRows(rows, { nowMs, sinceMs, sport: "", provider: "", limit: 200 });
        try {
          if (typeof store.getSharpProps === "function" && sharpEvents.length) attachPropsToSharpEvents(sharpEvents, await store.getSharpProps({ sinceMs }));
        } catch (_) {}
        oddsEvents = buildOddsFeedFromSharpRows(rows.filter(r => String(r.provider || "").toLowerCase() === "pinnacle"), { nowMs, sinceMs, sport: "", eventKey: "", limit: 200 });
      } catch (_) {}
      try { clv = await getClvSummary(store, nowMs); } catch (_) { clv = null; }
      try { latestRun = typeof store.getLatestRun === "function" ? await store.getLatestRun() : null; } catch (_) { latestRun = null; }
      const freshCount = sharpEvents.filter(e => { const ts = Number(e.sourceQuoteAt ?? e.latest?.sourceQuoteAt); return Number.isFinite(ts) && ts > 0 && nowMs - ts <= 300000; }).length;
      const sharpTransitionCount = sharpEvents.reduce((n, e) => n + Math.max(0, (Number(e.snapshots) || 1) - 1), 0);
      const fresh = feedFreshness(sharpEvents);
      payload = {
        schema: "sports-boot-snapshot-v1", generatedAt: new Date(nowMs).toISOString(), generatedAtMs: nowMs,
        count: sharpEvents.length + oddsEvents.length, sharpCount: sharpEvents.length, oddsCount: oddsEvents.length,
        freshCount, sharpTransitionCount, stale: fresh.stale, ageMs: fresh.ageMs, latestQuoteAt: fresh.latestQuoteAt, sharpEvents, oddsEvents, clv, latestRun,
        health: { ok: true, version: NODE_SERVICE_VERSION, storage: "sqlite", generatedAtMs: nowMs, sharpCount: sharpEvents.length, oddsCount: oddsEvents.length, freshCount, sharpTransitionCount, latestRunOk: latestRun ? Boolean(latestRun.ok) : null }
      };
      if (Number(payload?.count || 0) === 0 && sharpWorkerFallbackConfigured(env, options)) {
        const proxied = await proxySharpWorker(url, env, options);
        if (proxied) return proxied;
      }
      try { if (typeof store.saveBootSnapshot === "function") await store.saveBootSnapshot(payload, nowMs); } catch (_) {}
    }
    const bodyText = JSON.stringify(payload);
    const etag = `"${createHash("sha256").update(bodyText).digest("hex").slice(0, 32)}"`;
    return { status: 200, body: payload, headers: { etag, "cache-control": "public, max-age=30, stale-while-revalidate=120", vary: "accept-encoding", "x-feed-stale": payload && payload.stale ? "true" : "false", "x-feed-age-ms": payload && payload.ageMs !== null && payload.ageMs !== undefined ? String(payload.ageMs) : "unknown" } };
  }

  if (path === "/v1/sharp-feed") {
    try {
      const sinceMs = parseSince(url.searchParams.get("since"), nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
      const limit = clampInt(url.searchParams.get("limit"), 1, 500, 200);
      const sport = String(url.searchParams.get("sport") || "").trim().toLowerCase();
      const provider = String(url.searchParams.get("provider") || "").trim();
      const rows = await store.getSharpFeedRows({ sinceMs, sport, provider, limit, nowMs });
      const events = buildSharpFeedFromRows(rows, { nowMs, sinceMs, sport, provider, limit });
      if (typeof store.getSharpProps === "function" && events.length) {
        const propRows = await store.getSharpProps({ sinceMs, provider: provider || undefined });
        attachPropsToSharpEvents(events, propRows);
      }
      if (!events.length && sharpWorkerFallbackConfigured(env, options)) {
        const proxied = await proxySharpWorker(url, env, options);
        if (proxied) return proxied;
      }
      const snapshotCount = events.reduce((n, e) => n + Math.max(1, Number(e.snapshots) || 1), 0);
      const transitionCount = events.reduce((n, e) => n + Math.max(0, (Number(e.snapshots) || 1) - 1), 0);
      const freshCount = events.filter(e => { const ts = Number(e.sourceQuoteAt ?? e.latest?.sourceQuoteAt); return Number.isFinite(ts) && ts > 0 && nowMs - ts <= 300000; }).length;
      const fresh = feedFreshness(events);
      return {
        status: 200,
        body: {
          schema: "sports-sharp-feed-v1",
          generatedAt: new Date(nowMs).toISOString(),
          source: "sportsdata-render-worker (self-hosted mirror)",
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
        },
        headers: { "x-feed-stale": fresh.stale ? "true" : "false", "x-feed-age-ms": fresh.ageMs === null ? "unknown" : String(fresh.ageMs) }
      };
    } catch (err) {
      const proxied = await proxySharpWorker(url, env, options);
      if (proxied) return proxied;
      throw err;
    }
  }

  if (path === "/v1/sharp-history") {
    const eventKey = String(url.searchParams.get("eventKey") || "").trim();
    if (!eventKey) return { status: 400, body: { error: "eventKey is required" } };
    try {
      const sinceMs = parseSince(url.searchParams.get("since"), nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
      const limit = clampInt(url.searchParams.get("limit"), 1, 500, 200);
      const provider = String(url.searchParams.get("provider") || "").trim();
      const snapshots = await store.getSharpSnapshots({ sinceMs, eventKey, provider: provider || undefined, limit });
      if (!snapshots.length && sharpWorkerFallbackConfigured(env, options)) {
        const proxied = await proxySharpWorker(url, env, options);
        if (proxied) return proxied;
      }
      return {
        status: 200,
        body: {
          schema: "sports-sharp-history-v1",
          generatedAt: new Date(nowMs).toISOString(),
          eventKey,
          count: snapshots.length,
          snapshots
        }
      };
    } catch (err) {
      const proxied = await proxySharpWorker(url, env, options);
      if (proxied) return proxied;
      throw err;
    }
  }

  if (path === "/v1/odds-snapshots") {
    try {
      const sinceMs = parseSince(url.searchParams.get("since"), nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
      const limit = clampInt(url.searchParams.get("limit"), 1, 500, 200);
      const sport = String(url.searchParams.get("sport") || "").trim().toLowerCase();
      const eventKey = String(url.searchParams.get("eventKey") || "").trim();
      // This mirror collects Pinnacle only, so the odds feed is built from the
      // Pinnacle sharp snapshots. The ESPN odds table here stays empty.
      const rows = await store.getSharpFeedRows({ sinceMs, eventKey: eventKey || undefined, sport, provider: "pinnacle", limit, nowMs });
      const events = buildOddsFeedFromSharpRows(rows, { nowMs, sinceMs, sport, eventKey: eventKey || undefined, limit });
      if (!events.length && sharpWorkerFallbackConfigured(env, options)) {
        const proxied = await proxySharpWorker(url, env, options);
        if (proxied) return proxied;
      }
      return {
        status: 200,
        body: {
          schema: "sports-odds-collector-v1",
          generatedAt: new Date(nowMs).toISOString(),
          source: "sportsdata-render-worker (self-hosted mirror, Pinnacle odds)",
          provider: "Pinnacle",
          fallback: false,
          count: events.length,
          events
        }
      };
    } catch (err) {
      const proxied = await proxySharpWorker(url, env, options);
      if (proxied) return proxied;
      throw err;
    }
  }

  return { status: 404, body: { error: "Not found" } };
}

export async function collectSbrOnce(env, sbrStore, nowMs = Date.now(), fetchImpl = fetch) {
  const startedAt = nowMs;
  try {
    const result = await collectSbrData({ env, fetchImpl, nowMs });
    if (result.skipped) {
      return { ok: false, skipped: result.skipped, events: 0, lines: 0, props: 0, requests: 0, errors: [], warnings: [] };
    }
    const run = {
      startedAt,
      finishedAt: Math.max(nowMs, Date.now()),
      ok: result.ok,
      events: result.stats.events,
      lines: result.stats.lines,
      props: result.stats.props,
      requests: result.stats.requests,
      errors: (result.stats.errors || []).join("; ").slice(0, 2000),
      warnings: (result.stats.warnings || []).join("; ").slice(0, 2000)
    };
    let saved = { savedEvents: 0, savedLines: 0, savedProps: 0 };
    try { saved = await sbrStore.saveSbrSnapshot(result, { nowMs, run }); } catch (err) { result.stats.errors = [...(result.stats.errors || []), `store sbr save: ${err?.message || err}`]; }
    return {
      ok: result.ok,
      events: result.stats.events,
      lines: result.stats.lines,
      props: result.stats.props,
      requests: result.stats.requests,
      saved,
      errors: result.stats.errors || [],
      warnings: result.stats.warnings || []
    };
  } catch (err) {
    const error = String(err?.message || err);
    try {
      await sbrStore.saveSbrSnapshot({ events: [], lines: [], props: [] }, { nowMs, run: { startedAt, finishedAt: Date.now(), ok: false, errors: `sbr: ${error}` } });
    } catch (_) { /* best effort run log */ }
    return { ok: false, events: 0, lines: 0, props: 0, requests: 0, errors: [`sbr: ${error}`], warnings: [] };
  }
}

export async function collectSharpOnce(env, store, nowMs = Date.now(), fetchImpl = fetch, sbrStore = null) {
  const errors = [];
  const warnings = [];
  let saved = 0;
  let savedProps = 0;
  try {
    const result = await collectPinnacleSharp({
      env, fetchImpl, nowMs, maxRequests: requestBudget(env)
    });
    errors.push(...(result.errors || []));
    warnings.push(...(result.warnings || []));
    try {
      saved = await store.saveSharpSnapshots(result.rows || []);
    } catch (err) {
      errors.push(`store sharp save: ${err?.message || err}`);
    }
    if (typeof store.saveSharpProps === "function") {
      try {
        savedProps = await store.saveSharpProps(result.rows || []);
      } catch (err) {
        errors.push(`store sharp props save: ${err?.message || err}`);
      }
    }
  } catch (err) {
    errors.push(`collector: ${err?.message || err}`);
  }

  // Freeze closed CLV positions server-side at start_time from the last
  // pre-kickoff snapshot, even when no browser tab is open.
  let clvClosed = 0;
  try {
    const clvRes = await closeOpenClvSignals(store, nowMs);
    clvClosed = Number(clvRes.closed) || 0;
  } catch (err) {
    warnings.push(`clv close: ${err?.message || err}`);
  }

  const retentionDays = clampInt(env?.RETENTION_DAYS, 1, 90, DEFAULT_RETENTION_DAYS);
  const pruneEveryMin = clampInt(env?.PRUNE_INTERVAL_MINUTES, 1, 1440, 60);
  let sbrSummary = null;
  if (sbrStore && String(env?.SBR_ENABLED ?? "0").trim() === "1") {
    try {
      sbrSummary = await collectSbrOnce(env, sbrStore, nowMs, fetchImpl);
      for (const e of sbrSummary.errors || []) errors.push(`sbr: ${e}`);
      for (const w of sbrSummary.warnings || []) warnings.push(`sbr: ${w}`);
    } catch (err) {
      errors.push(`sbr collector: ${err?.message || err}`);
    }
  }

  // Retail player props consensus CLV: ingest pregame quotes (open/take/close),
  // then grade settled positions from ESPN box scores once games finish.
  let propClv = null;
  let propGraded = null;
  if (store && typeof store.getPropClvPositions === "function" && typeof store.savePropClvPositions === "function") {
    try {
      const props = [];
      if (sbrStore && typeof sbrStore.getSbrProps === "function") {
        try {
          const sbrProps = await sbrStore.getSbrProps({ limit: 1000, sinceMs: nowMs - 3 * 86400000 });
          props.push(...(Array.isArray(sbrProps?.props) ? sbrProps.props : []));
        } catch (err) { warnings.push(`prop clv sbr read: ${err?.message || err}`); }
      }
      if (typeof store.getSharpProps === "function") {
        try {
          const sharpProps = await store.getSharpProps({ sinceMs: nowMs - 3 * 86400000 });
          props.push(...(Array.isArray(sharpProps) ? sharpProps : []));
        } catch (err) { warnings.push(`prop clv sharp read: ${err?.message || err}`); }
      }
      propClv = await ingestPropConsensus(store, props, { nowMs });
      // Freeze real pregame closing lines in prop_quotes/prop_closes so props
      // can be graded on CLV instead of sitting at 0/7500.
      const intervalMs = Math.max(60000, clampInt(env?.PROP_QUOTE_SNAPSHOT_INTERVAL_MS, 60000, 3600000, PROP_QUOTE_SNAPSHOT_INTERVAL_MS));
      const bucket = Math.floor(nowMs / intervalMs);
      let snap = null;
      if (bucket !== lastPropQuoteSnapshotBucket && typeof store.savePropQuotes === "function") {
        lastPropQuoteSnapshotBucket = bucket;
        snap = snapshotPropQuotes(props, { nowMs });
        if (snap.rows.length) await store.savePropQuotes(snap.rows);
      }
      const frozen = await freezePropClosesFromQuotes(store, { nowMs });
      if (frozen.frozen > 0) await applyFrozenPropCloses(store, { nowMs });
      if (propClv) {
        propClv.quotes = snap ? snap.counts : undefined;
        propClv.propCloses = frozen;
      }
      const maxEvents = clampInt(env?.PROP_CLV_GRADE_EVENTS, 0, 20, 4);
      if (maxEvents > 0) propGraded = await gradeSettledPropPositions(store, { fetchImpl, env, nowMs, maxEvents });
    } catch (err) {
      warnings.push(`prop clv: ${err?.message || err}`);
    }
  }

  // Freeze closes even when no new retail quotes are present so a started
  // game always closes on the last pregame snapshot.
  let propFrozen = null;
  try {
    propFrozen = await freezePropClosesFromQuotes(store, { nowMs });
    // A close frozen without fresh retail quotes still has to reach the CLV
    // positions so the dashboard counter moves off 0/7500.
    if (propFrozen && propFrozen.frozen > 0) await applyFrozenPropCloses(store, { nowMs });
  } catch (err) {
    warnings.push(`prop close: ${err?.message || err}`);
  }

  if (Math.floor(nowMs / 60000) % pruneEveryMin === 0) {
    try {
      await store.prune(nowMs - retentionDays * 86400000);
    } catch (err) {
      errors.push(`store prune: ${err?.message || err}`);
    }
    if (sbrStore && typeof sbrStore.prune === "function") {
      try { await sbrStore.prune(nowMs - retentionDays * 86400000); } catch (err) { warnings.push(`sbr prune: ${err?.message || err}`); }
    }
  }

  const run = {
    startedAt: nowMs,
    finishedAt: Math.max(nowMs, Date.now()),
    oddsCount: 0,
    sharpCount: saved,
    errors: errors.slice(0, 12).join("; ").slice(0, 2000),
    warnings: warnings.slice(0, 12).join("; ").slice(0, 2000),
    ok: errors.length === 0
  };
  try {
    await store.recordRun(run);
  } catch (err) {
    errors.push(`store run log: ${err?.message || err}`);
  }
  return {
    ok: run.ok,
    sharpCount: saved,
    sharpPropCount: savedProps,
    sbrCount: sbrSummary ? Number(sbrSummary.events) || 0 : 0,
    sbrPropCount: sbrSummary ? Number(sbrSummary.props) || 0 : 0,
    sbrLineCount: sbrSummary ? Number(sbrSummary.lines) || 0 : 0,
    clvClosed,
    propClv,
    propFrozen,
    propGraded,
    sbr: sbrSummary,
    errors: errors.slice(0, 12),
    warnings: warnings.slice(0, 12)
  };
}

export function createSharpNodeServer({ env = process.env, store, sbrStore = null, nowMs = () => Date.now() } = {}) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const method = String(req.method || "GET").toUpperCase();
      const path = url.pathname.replace(/\/+$/, "") || "/";
      let body = null;
      let rawText = "";
      if (method === "POST") {
        const maxBodyBytes = path === "/v1/props/evaluate" ? PROPS_EVAL_MAX_BODY_BYTES : 512 * 1024;
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buf.length;
          if (size > maxBodyBytes) { res.writeHead(413, { ...CORS_HEADERS, "content-type": "application/json" }); res.end(JSON.stringify({ error: "Request body too large" })); return; }
          chunks.push(buf);
        }
        rawText = Buffer.concat(chunks).toString("utf8");
      }
      if (path === "/sbr" || path === "/sbr-proxy" || (path === "/" && method === "POST")) {
        const request = new Request(url, {
          method,
          headers: req.headers,
          body: method === "POST" ? rawText : undefined
        });
        const response = await handleSbrProxy(request, fetch, { env });
        const headers = { ...CORS_HEADERS };
        response.headers.forEach((value, key) => { headers[key] = value; });
        if (headers["access-control-allow-origin"] === "*") delete headers["access-control-allow-origin"];
        const text = await response.text();
        res.writeHead(response.status, headers);
        res.end(text);
        return;
      }
      if (method === "POST" && rawText.trim()) {
        try { body = JSON.parse(rawText); } catch (_) { res.writeHead(400, { ...CORS_HEADERS, "content-type": "application/json" }); res.end(JSON.stringify({ error: "Invalid JSON body" })); return; }
      }
      const out = await handleNodeRequest(method, url, env, store, nowMs(), body, {
        sbrStore,
        collectorToken: req.headers["x-collector-token"],
        contentType: req.headers["content-type"] || "",
        fallbackDisabled: Boolean(req.headers["x-sharp-fallback-hop"]),
        fetchImpl: fetch
      });
      const outHeaders = out.headers && typeof out.headers === "object" ? out.headers : {};
      const headers = { ...CORS_HEADERS, "cache-control": "no-store", ...outHeaders };
      if (out.body === null || (headers.etag && String(req.headers["if-none-match"] || "") === String(headers.etag))) {
        res.writeHead(out.body === null ? out.status : 304, headers);
        res.end();
        return;
      }
      const text = JSON.stringify(out.body);
      if (path === "/v1/snapshot/boot" && /\bgzip\b/i.test(String(req.headers["accept-encoding"] || ""))) {
        const gz = gzipSync(Buffer.from(text));
        res.writeHead(out.status, { ...headers, "content-type": "application/json; charset=utf-8", "content-encoding": "gzip" });
        res.end(gz);
        return;
      }
      res.writeHead(out.status, { ...headers, "content-type": "application/json; charset=utf-8" });
      res.end(text);
    } catch (err) {
      const text = JSON.stringify({ error: String(err?.message || err) });
      res.writeHead(500, { ...CORS_HEADERS, "content-type": "application/json; charset=utf-8" });
      res.end(text);
    }
  });
}

export function startCollector(env, store, log = console.log, sbrStore = null) {
  if (String(env?.COLLECT_ENABLED ?? "1") === "0") return () => {};
  const seconds = clampInt(env?.COLLECT_INTERVAL_SECONDS, 10, 3600, 60);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await collectSharpOnce(env, store, Date.now(), fetch, sbrStore);
      log("sportsdata-sharp-fallback collect: " + JSON.stringify(summary).slice(0, 1000));
    } catch (err) {
      console.error("sportsdata-sharp-fallback collect failed:", err);
    } finally {
      running = false;
    }
  };
  const first = setTimeout(tick, 500);
  const timer = setInterval(tick, seconds * 1000);
  return () => {
    clearTimeout(first);
    clearInterval(timer);
  };
}

async function main() {
  const sqlitePath = process.env.SQLITE_PATH || "/data/sportsdata-sharp.sqlite";
  const db = createSqliteD1(sqlitePath);
  applyMigrations(db);
  const store = createD1Store(db);
  const sbrStore = createSbrStore(db);
  const env = { ...process.env, ESPN_COLLECTION_ENABLED: "false" };
  const port = Number(process.env.PORT || 8080);
  const server = createSharpNodeServer({ env, store, sbrStore });
  server.listen(port, "0.0.0.0", () => {
    console.log(`sportsdata-sharp-fallback listening on 0.0.0.0:${port} with SQLite at ${sqlitePath}`);
  });
  startCollector(env, store, console.log, sbrStore);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error("sportsdata-sharp-fallback startup failed:", err);
    process.exitCode = 1;
  });
}
