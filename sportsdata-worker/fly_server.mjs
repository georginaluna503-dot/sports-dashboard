#!/usr/bin/env node
// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/fly_server.mjs — Fly.io mirror for the sharp feed
 *
 * Runs the same Pinnacle collector and D1 store SQL as the Cloudflare
 * sportsdata-sharp-feed Worker, backed by SQLite on a Fly volume. The
 * Cloudflare Worker proxies /v1/sharp-feed here when D1 hits its daily
 * free-tier row-read limit or when SHARP_FEED_SOURCE=fly is set.
 * ═══════════════════════════════════════════════════════════════════════ */

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { createSqliteD1 } from "./fly_sqlite.mjs";
import {
  buildOddsFeedFromSharpRows, buildSharpFeedFromRows, clampInt, collectPinnacleSharp, requestBudget
} from "./providers.mjs";
import { createD1Store } from "./store.mjs";
import { closeOpenClvSignals, getClvSummary, recordClvSignal } from "./clv.mjs";
import { SERVICE_NAME, SERVICE_VERSION } from "./version.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const FLY_SERVICE_NAME = `${SERVICE_NAME}-fly`;
export const FLY_SERVICE_VERSION = SERVICE_VERSION;
export const DEFAULT_FEED_LOOKBACK_DAYS = 14;
export const DEFAULT_RETENTION_DAYS = 14;

const MIGRATIONS = [
  "0001_init.sql",
  "0002_collector_run_warnings.sql",
  "0003_cleanup_pre_fix_minor_pinnacle_rows.sql",
  "0004_quote_state.sql",
  "0005_sharp_props.sql",
  "0006_source_quote_at.sql",
  "0007_clv_positions.sql",
  "0008_away_spread_odds.sql"
];

const CORS_HEADERS = Object.freeze({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept"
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

function healthPayload(env, store, nowMs) {
  return store.getLatestRun().then((lastRun) => ({
    ok: lastRun ? lastRun.ok !== false : true,
    service: FLY_SERVICE_NAME,
    version: FLY_SERVICE_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    storage: "sqlite",
    durable: true,
    fallback: true,
    feedCacheTtlSeconds: clampInt(env?.FEED_CACHE_TTL_SECONDS, 0, 300, 30),
    lastRun,
    providers: {
      pinnacle: {
        source: "sportsdata-mcp Pinnacle Arcadia port",
        baseUrl: env?.PINNACLE_BASE_URL || "https://guest.api.arcadia.pinnacle.com/0.1"
      },
      espn: { enabled: false }
    },
    endpoints: ["/v1/health", "/v1/sharp-feed", "/v1/sharp-history", "/v1/odds-snapshots", "/v1/clv/summary", "POST /v1/clv/signals"]
  }));
}

export async function handleFlyRequest(method, url, env, store, nowMs = Date.now(), body = null) {
  const path = String(url.pathname || "/").replace(/\/+$/, "") || "/";
  const verb = String(method || "GET").toUpperCase();
  if (verb === "OPTIONS") return { status: 204, body: null };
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
        results.push(res);
      } catch (err) {
        results.push({ recorded: false, reason: String(err?.message || err) });
      }
    }
    return { status: 200, body: { ok: true, recorded, skipped: results.length - recorded, results: results.slice(0, 12), clv: await getClvSummary(store, nowMs) } };
  }
  if (verb !== "GET") return { status: 405, body: { error: "Method not allowed" } };

  if (path === "/v1/clv/summary") {
    return { status: 200, body: await getClvSummary(store, nowMs) };
  }

  if (path === "/" || path === "/v1/health") {
    return { status: 200, body: await healthPayload(env, store, nowMs) };
  }

  if (path === "/v1/sharp-feed") {
    const sinceMs = parseSince(url.searchParams.get("since"), nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
    const limit = clampInt(url.searchParams.get("limit"), 1, 500, 200);
    const sport = String(url.searchParams.get("sport") || "").trim().toLowerCase();
    const provider = String(url.searchParams.get("provider") || "").trim();
    const rows = await store.getSharpFeedRows({ sinceMs, sport, provider, limit, nowMs });
    const events = buildSharpFeedFromRows(rows, { nowMs, sinceMs, sport, provider, limit });
    if (typeof store.getSharpProps === "function" && events.length) {
      const propRows = await store.getSharpProps({ sinceMs, provider: provider || undefined });
      const byEvent = new Map();
      for (const p of propRows) {
        const key = `${String(p.provider || "Pinnacle").toLowerCase()}|${String(p.eventKey)}`;
        if (!byEvent.has(key)) byEvent.set(key, []);
        const list = byEvent.get(key);
        if (list.length < 400) list.push({ player: p.player, market: p.market, line: p.line, overOdds: p.overOdds, underOdds: p.underOdds, capturedAt: p.capturedAt });
      }
      for (const ev of events) {
        const key = `${String(ev.provider || "Pinnacle").toLowerCase()}|${String(ev.eventKey)}`;
        ev.props = byEvent.get(key) || [];
      }
    }
    const snapshotCount = events.reduce((n, e) => n + Math.max(1, Number(e.snapshots) || 1), 0);
    const transitionCount = events.reduce((n, e) => n + Math.max(0, (Number(e.snapshots) || 1) - 1), 0);
    const freshCount = events.filter(e => { const ts = Number(e.sourceQuoteAt ?? e.latest?.sourceQuoteAt); return Number.isFinite(ts) && ts > 0 && nowMs - ts <= 120000; }).length;
    return {
      status: 200,
      body: {
        schema: "sports-sharp-feed-v1",
        generatedAt: new Date(nowMs).toISOString(),
        source: "sportsdata-sharp-fallback (Fly.io mirror)",
        fallback: true,
        count: events.length,
        snapshotCount,
        transitionCount,
        freshCount,
        clv: await getClvSummary(store, nowMs),
        events
      }
    };
  }

  if (path === "/v1/sharp-history") {
    const eventKey = String(url.searchParams.get("eventKey") || "").trim();
    if (!eventKey) return { status: 400, body: { error: "eventKey is required" } };
    const sinceMs = parseSince(url.searchParams.get("since"), nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
    const limit = clampInt(url.searchParams.get("limit"), 1, 500, 200);
    const provider = String(url.searchParams.get("provider") || "").trim();
    const snapshots = await store.getSharpSnapshots({ sinceMs, eventKey, provider: provider || undefined, limit });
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
  }

  if (path === "/v1/odds-snapshots") {
    const sinceMs = parseSince(url.searchParams.get("since"), nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
    const limit = clampInt(url.searchParams.get("limit"), 1, 500, 200);
    const sport = String(url.searchParams.get("sport") || "").trim().toLowerCase();
    const eventKey = String(url.searchParams.get("eventKey") || "").trim();
    // This mirror collects Pinnacle only, so the odds feed is built from the
    // Pinnacle sharp snapshots. The ESPN odds table here stays empty.
    const rows = await store.getSharpFeedRows({ sinceMs, eventKey: eventKey || undefined, sport, provider: "pinnacle", limit, nowMs });
    const events = buildOddsFeedFromSharpRows(rows, { nowMs, sinceMs, sport, eventKey: eventKey || undefined, limit });
    return {
      status: 200,
      body: {
        schema: "sports-odds-collector-v1",
        generatedAt: new Date(nowMs).toISOString(),
        source: "sportsdata-sharp-fallback (Fly.io mirror, Pinnacle odds)",
        provider: "Pinnacle",
        fallback: true,
        count: events.length,
        events
      }
    };
  }

  return { status: 404, body: { error: "Not found" } };
}

export async function collectSharpOnce(env, store, nowMs = Date.now(), fetchImpl = fetch) {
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
  if (Math.floor(nowMs / 60000) % pruneEveryMin === 0) {
    try {
      await store.prune(nowMs - retentionDays * 86400000);
    } catch (err) {
      errors.push(`store prune: ${err?.message || err}`);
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
    clvClosed,
    errors: errors.slice(0, 12),
    warnings: warnings.slice(0, 12)
  };
}

export function createSharpFlyServer({ env = process.env, store, nowMs = () => Date.now() } = {}) {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const method = String(req.method || "GET").toUpperCase();
      let body = null;
      if (method === "POST") {
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          size += buf.length;
          if (size > 512 * 1024) { res.writeHead(413, { ...CORS_HEADERS, "content-type": "application/json" }); res.end(JSON.stringify({ error: "Request body too large" })); return; }
          chunks.push(buf);
        }
        const text = Buffer.concat(chunks).toString("utf8").trim();
        if (text) { try { body = JSON.parse(text); } catch (_) { res.writeHead(400, { ...CORS_HEADERS, "content-type": "application/json" }); res.end(JSON.stringify({ error: "Invalid JSON body" })); return; } }
      }
      const out = await handleFlyRequest(method, url, env, store, nowMs(), body);
      const headers = { ...CORS_HEADERS, "cache-control": "no-store" };
      if (out.body === null) {
        res.writeHead(out.status, headers);
        res.end();
        return;
      }
      const text = JSON.stringify(out.body);
      res.writeHead(out.status, { ...headers, "content-type": "application/json; charset=utf-8" });
      res.end(text);
    } catch (err) {
      const text = JSON.stringify({ error: String(err?.message || err) });
      res.writeHead(500, { ...CORS_HEADERS, "content-type": "application/json; charset=utf-8" });
      res.end(text);
    }
  });
}

export function startCollector(env, store, log = console.log) {
  if (String(env?.COLLECT_ENABLED ?? "1") === "0") return () => {};
  const seconds = clampInt(env?.COLLECT_INTERVAL_SECONDS, 10, 3600, 60);
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const summary = await collectSharpOnce(env, store, Date.now());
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
  const env = { ...process.env, ESPN_COLLECTION_ENABLED: "false" };
  const port = Number(process.env.PORT || 8080);
  const server = createSharpFlyServer({ env, store });
  server.listen(port, "0.0.0.0", () => {
    console.log(`sportsdata-sharp-fallback listening on 0.0.0.0:${port} with SQLite at ${sqlitePath}`);
  });
  startCollector(env, store);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((err) => {
    console.error("sportsdata-sharp-fallback startup failed:", err);
    process.exitCode = 1;
  });
}
