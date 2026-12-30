// Sharp feed API and durable store on Neon Functions.
// Neon Postgres is the primary durable store for Pinnacle sharp data. The
// Render sharp worker stays the collector; this Function mirrors its latest
// feed, boot snapshot, CLV and baselines into Postgres and serves the
// dashboard from Neon. No Cloudflare D1 is used.
import { Pool } from "pg";
import { attachDatabasePool } from "@neon/functions";

const VERSION = "1.0.0";
const SERVICE_NAME = "sportsdata-sharpfeed-neon";
const DEFAULT_UPSTREAM = "https://sportsdata-sharp-render-worker.onrender.com";
const FEED_STALE_AFTER_MS = 5 * 60 * 1000;
const PAYLOAD_FRESH_MS = 60 * 1000;
const BODY_MAX_BYTES = 4 * 1024 * 1024;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
attachDatabasePool(pool);
let schemaReady: Promise<void> | null = null;

function upstreamBase(): string {
  return String(process.env.SHARP_UPSTREAM_URL || process.env.RENDER_SHARP_URL || DEFAULT_UPSTREAM).trim().replace(/\/+$/, "");
}

function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = pool.query(`
      CREATE SCHEMA IF NOT EXISTS sharp;
      CREATE TABLE IF NOT EXISTS sharp.payloads (
        name TEXT PRIMARY KEY,
        schema TEXT NOT NULL DEFAULT '',
        generated_at BIGINT NOT NULL DEFAULT 0,
        payload_json JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE IF NOT EXISTS sharp.runs (
        id BIGSERIAL PRIMARY KEY,
        started_at BIGINT NOT NULL,
        finished_at BIGINT NOT NULL,
        ok BOOLEAN NOT NULL DEFAULT FALSE,
        errors TEXT NOT NULL DEFAULT '',
        counts_json JSONB NOT NULL DEFAULT '{}'::jsonb
      );
      CREATE TABLE IF NOT EXISTS sharp.player_baselines (
        baseline_key TEXT PRIMARY KEY,
        updated_at BIGINT NOT NULL DEFAULT 0,
        payload_json JSONB NOT NULL
      );
    `).then(() => undefined).catch((err) => {
      schemaReady = null;
      throw err;
    });
  }
  return schemaReady;
}

const CORS_BASE: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, accept, if-none-match, x-collector-token, x-neon-trigger-invocation-id",
  "access-control-expose-headers": "etag, x-feed-stale, x-feed-age-ms, retry-after"
};

function json(data: Any, status = 200, extraHeaders: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...CORS_BASE,
      ...extraHeaders
    }
  });
}

function optionsResponse(): Response {
  return new Response("", { status: 204, headers: CORS_BASE });
}

async function upstreamJson(path: string, init: Any = {}, timeoutMs = 14000): Promise<Any> {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl?.abort("upstream-timeout"), timeoutMs) : null;
  try {
    const res = await fetch(`${upstreamBase()}${path}`, {
      method: init.method || "GET",
      headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: ctrl ? ctrl.signal : undefined
    });
    const text = await res.text();
    let parsed: Any = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
    return { ok: res.ok, status: res.status, body: parsed, text };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function savePayload(name: string, payload: Any, generatedAtMs?: number): Promise<void> {
  await ensureSchema();
  const generated = Number.isFinite(Number(generatedAtMs))
    ? Number(generatedAtMs)
    : (Number.isFinite(Number(payload?.generatedAtMs)) ? Number(payload.generatedAtMs) : (Date.parse(String(payload?.generatedAt || "")) || Date.now()));
  await pool.query(
    `INSERT INTO sharp.payloads (name, schema, generated_at, payload_json, updated_at)
     VALUES ($1, $2, $3, $4::jsonb, NOW())
     ON CONFLICT (name) DO UPDATE SET
       schema = EXCLUDED.schema, generated_at = EXCLUDED.generated_at,
       payload_json = EXCLUDED.payload_json, updated_at = NOW()`,
    [name, String(payload?.schema || ""), generated, JSON.stringify(payload ?? {})]
  );
}

async function loadPayload(name: string): Promise<Any | null> {
  await ensureSchema();
  const rows = await pool.query("SELECT generated_at, updated_at, payload_json FROM sharp.payloads WHERE name = $1", [name]);
  const r = rows.rows[0];
  if (!r) return null;
  const payload = typeof r.payload_json === "string" ? JSON.parse(r.payload_json) : r.payload_json;
  return { payload, generatedAt: Number(r.generated_at) || 0, updatedAt: r.updated_at ? new Date(r.updated_at).getTime() : 0 };
}

async function ensureFreshPayload(name: string, path: string, maxAgeMs = PAYLOAD_FRESH_MS): Promise<{ payload: Any; generatedAt: number; stale: boolean; source: string } | null> {
  const now = Date.now();
  let stored: Any = null;
  try { stored = await loadPayload(name); } catch { stored = null; }
  const age = stored ? now - (stored.updatedAt || stored.generatedAt || 0) : Infinity;
  if (stored && stored.payload && age >= 0 && age <= maxAgeMs) {
    return { payload: stored.payload, generatedAt: stored.generatedAt || stored.updatedAt, stale: false, source: "neon-postgres" };
  }
  try {
    const up = await upstreamJson(path);
    if (up.ok && up.body && typeof up.body === "object") {
      await savePayload(name, up.body);
      return { payload: up.body, generatedAt: Number(up.body.generatedAtMs) || Date.parse(String(up.body.generatedAt || "")) || now, stale: false, source: "upstream" };
    }
  } catch (_) { /* fall through to stored */ }
  if (stored && stored.payload) {
    return { payload: stored.payload, generatedAt: stored.generatedAt || stored.updatedAt || 0, stale: true, source: "neon-postgres-stale" };
  }
  return null;
}

function feedFreshness(events: Any[], nowMs: number): { latestQuoteAt: number | null; ageMs: number | null; stale: boolean; freshCount: number } {
  const list = Array.isArray(events) ? events : [];
  let latest = 0;
  let freshCount = 0;
  for (const e of list) {
    const ts = Number(e && (e.sourceQuoteAt ?? e.latest?.sourceQuoteAt));
    if (Number.isFinite(ts) && ts > latest) latest = ts;
  }
  for (const e of list) {
    const ts = Number(e && (e.sourceQuoteAt ?? e.latest?.sourceQuoteAt));
    if (Number.isFinite(ts) && ts > 0 && nowMs - ts <= 300000) freshCount += 1;
  }
  const ageMs = list.length && latest > 0 ? Math.max(0, nowMs - latest) : null;
  return { latestQuoteAt: latest || null, ageMs, stale: Boolean(list.length && (ageMs === null || ageMs > FEED_STALE_AFTER_MS)), freshCount };
}

async function refreshClvSummary(): Promise<Any | null> {
  try {
    const up = await upstreamJson("/v1/clv/summary");
    if (up.ok && up.body && typeof up.body === "object") {
      await savePayload("clv-summary", up.body);
      return up.body;
    }
  } catch (_) {}
  return null;
}

function parseSince(raw: Any, fallback: number): number {
  if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) { const n = Number(s); return n < 1e12 ? n * 1000 : n; }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : fallback;
}

async function refreshAll(nowMs: number): Promise<Any> {
  await ensureSchema();
  const startedAt = nowMs;
  const errors: string[] = [];
  const counts: Record<string, number> = {};
  const jobs: Array<{ name: string; path: string }> = [
    { name: "sharp-feed", path: "/v1/sharp-feed?limit=200" },
    { name: "boot-snapshot", path: "/v1/snapshot/boot" },
    { name: "odds-snapshots", path: "/v1/odds-snapshots?limit=200" },
    { name: "clv-summary", path: "/v1/clv/summary" },
    { name: "prop-clv-positions", path: "/v1/prop-clv/positions?limit=500" }
  ];
  for (const job of jobs) {
    try {
      const up = await upstreamJson(job.path);
      if (!up.ok || !up.body || typeof up.body !== "object") {
        if (job.name === "sharp-feed") {
          const boot = await loadPayload("boot-snapshot").catch(() => null);
          const sharpEvents = boot?.payload?.sharpEvents;
          if (Array.isArray(sharpEvents)) {
            const derived = { schema: "sports-sharp-feed-v1", generatedAt: boot.payload.generatedAt || new Date().toISOString(), source: "neon-sharpfeed (derived from boot snapshot)", count: sharpEvents.length, events: sharpEvents };
            await savePayload("sharp-feed", derived, boot.generatedAt);
            counts[job.name] = sharpEvents.length;
            continue;
          }
        }
        errors.push(`${job.name}: HTTP ${up.status}`);
        continue;
      }
      await savePayload(job.name, up.body);
      const body = up.body;
      counts[job.name] = Number(body.count ?? body.events?.length ?? body.positions?.length ?? body.n ?? 0) || 0;
    } catch (err: Any) {
      errors.push(`${job.name}: ${String(err?.message || err)}`);
    }
  }
  try {
    const bl = await upstreamJson("/v1/player-baselines?limit=5000");
    if (bl.ok && Array.isArray(bl.body?.baselines)) {
      const rows = bl.body.baselines.slice(0, 5000);
      for (const row of rows) {
        const key = String(row?.baselineKey || "").trim();
        if (!key) continue;
        await pool.query(
          `INSERT INTO sharp.player_baselines (baseline_key, updated_at, payload_json) VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (baseline_key) DO UPDATE SET updated_at = EXCLUDED.updated_at, payload_json = EXCLUDED.payload_json`,
          [key.toLowerCase(), Number(row?.updatedAt) || nowMs, JSON.stringify(row)]
        );
      }
      counts["player-baselines"] = rows.length;
    }
  } catch (err: Any) { errors.push(`player-baselines: ${String(err?.message || err)}`); }
  const finishedAt = Date.now();
  const ok = errors.length === 0;
  await pool.query(
    "INSERT INTO sharp.runs (started_at, finished_at, ok, errors, counts_json) VALUES ($1,$2,$3,$4,$5::jsonb)",
    [startedAt, finishedAt, ok, errors.slice(0, 12).join("; ").slice(0, 2000), JSON.stringify(counts)]
  );
  return { ok, startedAt, finishedAt, counts, errors, storage: "neon-postgres", upstream: upstreamBase() };
}

async function health(): Promise<Any> {
  await ensureSchema();
  let lastRun: Any = null;
  let storageError: string | null = null;
  let payloads: Any[] = [];
  try {
    const runRows = await pool.query("SELECT id, started_at, finished_at, ok, errors, counts_json FROM sharp.runs ORDER BY id DESC LIMIT 1");
    const r = runRows.rows[0];
    if (r) {
      lastRun = {
        id: Number(r.id), startedAt: Number(r.started_at), finishedAt: Number(r.finished_at), ok: Boolean(r.ok),
        errors: String(r.errors || ""), counts: typeof r.counts_json === "string" ? JSON.parse(r.counts_json) : (r.counts_json || {})
      };
    }
    const pRows = await pool.query("SELECT name, generated_at, updated_at FROM sharp.payloads ORDER BY name");
    payloads = pRows.rows.map((p: Any) => ({ name: p.name, generatedAt: Number(p.generated_at) || 0, updatedAt: p.updated_at ? new Date(p.updated_at).getTime() : 0 }));
    const baseRows = await pool.query("SELECT COUNT(*)::int AS n FROM sharp.player_baselines");
    payloads.push({ name: "player-baselines-rows", count: Number(baseRows.rows[0]?.n || 0) });
  } catch (err: Any) { storageError = String(err?.message || err); }
  return {
    ok: !storageError && (!lastRun || lastRun.ok !== false),
    service: SERVICE_NAME,
    version: VERSION,
    generatedAt: new Date().toISOString(),
    storage: "neon-postgres",
    durable: true,
    sharpFeedSource: "neon-postgres",
    sharpFallbackConfigured: false,
    upstreamConfigured: Boolean(upstreamBase()),
    upstream: upstreamBase().replace(/^https:\/\//, ""),
    feedCacheTtlSeconds: 30,
    lastRun,
    d1: { storage: "neon-postgres", durable: true, ok: !storageError, lastRun, payloads, ...(storageError ? { error: storageError.slice(0, 200) } : {}) },
    providers: {
      pinnacle: { source: "Render sharp collector mirrored into Neon Postgres", baseUrl: "https://guest.api.arcadia.pinnacle.com/0.1" },
      espn: { enabled: false }
    },
    endpoints: [
      "/v1/health", "/v1/snapshot/boot", "/v1/sharp-feed", "/v1/sharp-history", "/v1/odds-snapshots",
      "/v1/clv/summary", "POST /v1/clv/signals", "/v1/prop-clv/positions", "POST /v1/prop-clv/takes",
      "POST /v1/prop-clv/snapshots", "/v1/player-baselines", "POST /v1/player-baselines",
      "POST /v1/props/evaluate", "POST /v1/collect"
    ]
  };
}

async function readBodyLimited(request: Request, maxBytes: number): Promise<{ ok: boolean; text: string; status?: number }> {
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > maxBytes) return { ok: false, text: "", status: 413 };
    return { ok: true, text: raw };
  } catch (_) {
    return { ok: false, text: "", status: 400 };
  }
}

async function proxyUpstreamRaw(path: string, method: string, bodyText: string | null, timeoutMs = 15000): Promise<Response> {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl?.abort("upstream-timeout"), timeoutMs) : null;
  try {
    const res = await fetch(`${upstreamBase()}${path}`, {
      method,
      headers: { accept: "application/json", ...(bodyText ? { "content-type": "application/json" } : {}) },
      body: bodyText || undefined,
      signal: ctrl ? ctrl.signal : undefined
    });
    const text = await res.text();
    const headers: Record<string, string> = { ...CORS_BASE, "cache-control": "no-store" };
    const ct = res.headers.get("content-type");
    if (ct) headers["content-type"] = ct;
    return new Response(text, { status: res.status, headers });
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export default async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const query = new URLSearchParams(url.search || "");
  if (method === "OPTIONS") return optionsResponse();
  try {
    if (method === "GET" && (path === "/" || path === "/v1/health")) {
      return json(await health());
    }

    if (path === "/v1/collect" || path === "/v1/refresh") {
      if (method !== "POST") return json({ error: "Method not allowed" }, 405);
      const configured = String(process.env.COLLECTOR_TOKEN || "").trim();
      const trigger = request.headers.get("x-neon-trigger-invocation-id");
      if (configured && !trigger && request.headers.get("x-collector-token") !== configured) return json({ error: "Unauthorized" }, 401);
      return json(await refreshAll(Date.now()));
    }

    if (method === "GET" && path === "/v1/sharp-feed") {
      const got = await ensureFreshPayload("sharp-feed", "/v1/sharp-feed?limit=200");
      if (!got) return json({ error: "Sharp feed is unavailable", upstream: upstreamBase() }, 502);
      const nowMs = Date.now();
      const payload = { ...got.payload };
      const sinceMs = parseSince(query.get("since"), nowMs - 14 * 86400000);
      const sport = String(query.get("sport") || "").trim().toLowerCase();
      const provider = String(query.get("provider") || "").trim().toLowerCase();
      const limit = Math.max(1, Math.min(500, Number(query.get("limit")) || 500));
      let events = Array.isArray(payload.events) ? payload.events.slice() : [];
      if (sport) events = events.filter((e: Any) => String(e?.sport || "").toLowerCase() === sport);
      if (provider) events = events.filter((e: Any) => String(e?.provider || "").toLowerCase().includes(provider));
      events = events.filter((e: Any) => {
        const ts = Number(e?.latest?.capturedAt || e?.closing?.capturedAt || e?.opening?.capturedAt || 0);
        return !ts || ts >= sinceMs;
      }).slice(0, limit);
      const fresh = feedFreshness(events, nowMs);
      const snapshotCount = events.reduce((n: number, e: Any) => n + Math.max(1, Number(e?.snapshots) || 1), 0);
      const transitionCount = events.reduce((n: number, e: Any) => n + Math.max(0, (Number(e?.snapshots) || 1) - 1), 0);
      const out = {
        ...payload,
        schema: "sports-sharp-feed-v1",
        generatedAt: new Date(got.generatedAt || nowMs).toISOString(),
        source: "neon-sharpfeed (Postgres mirror of Render collector)",
        fallback: false,
        storage: "neon-postgres",
        stale: got.stale || fresh.stale,
        ageMs: fresh.ageMs,
        latestQuoteAt: fresh.latestQuoteAt,
        count: events.length,
        snapshotCount,
        transitionCount,
        freshCount: fresh.freshCount,
        events
      };
      return json(out, 200, {
        "cache-control": "public, max-age=30, stale-while-revalidate=120",
        "x-feed-stale": out.stale ? "true" : "false",
        "x-feed-age-ms": out.ageMs === null || out.ageMs === undefined ? "unknown" : String(out.ageMs)
      });
    }

    if (method === "GET" && path === "/v1/snapshot/boot") {
      const got = await ensureFreshPayload("boot-snapshot", "/v1/snapshot/boot");
      if (!got) return json({ error: "Boot snapshot is unavailable", upstream: upstreamBase() }, 502);
      const nowMs = Date.now();
      const etag = `"${(await sha256Hex(JSON.stringify({ g: got.generatedAt, p: got.payload }))).slice(0, 32)}"`;
      const inm = String(request.headers.get("if-none-match") || "").replace(/^W\//, "");
      const payload = { ...got.payload };
      const fresh = feedFreshness(payload.sharpEvents || [], nowMs);
      payload.schema = "sports-boot-snapshot-v1";
      payload.stale = got.stale || fresh.stale;
      payload.ageMs = fresh.ageMs;
      payload.latestQuoteAt = fresh.latestQuoteAt;
      payload.freshCount = fresh.freshCount;
      payload.storage = "neon-postgres";
      const headers: Record<string, string> = {
        ...CORS_BASE,
        etag,
        "cache-control": "public, max-age=30, stale-while-revalidate=120",
        vary: "accept-encoding",
        "x-feed-stale": payload.stale ? "true" : "false",
        "x-feed-age-ms": payload.ageMs === null || payload.ageMs === undefined ? "unknown" : String(payload.ageMs)
      };
      if (inm && inm === etag) return new Response(null, { status: 304, headers });
      const body = JSON.stringify(payload);
      return new Response(body, { status: 200, headers: { ...headers, "content-type": "application/json; charset=utf-8" } });
    }

    if (method === "GET" && path === "/v1/odds-snapshots") {
      const got = await ensureFreshPayload("odds-snapshots", "/v1/odds-snapshots?limit=200");
      if (!got) return json({ error: "Odds snapshots are unavailable" }, 502);
      return json({ ...got.payload, storage: "neon-postgres", stale: got.stale });
    }

    if (method === "GET" && path === "/v1/clv/summary") {
      const got = await ensureFreshPayload("clv-summary", "/v1/clv/summary");
      if (!got) return json({ error: "CLV summary is unavailable" }, 502);
      return json({ ...got.payload, storage: "neon-postgres", stale: got.stale });
    }

    if (method === "GET" && path === "/v1/prop-clv/positions") {
      const got = await ensureFreshPayload("prop-clv-positions", "/v1/prop-clv/positions?limit=500");
      if (!got) return json({ error: "Prop CLV positions are unavailable" }, 502);
      const payload = { ...got.payload, storage: "neon-postgres", stale: got.stale };
      const limit = Math.max(1, Math.min(5000, Number(query.get("limit")) || 500));
      if (Array.isArray(payload.positions)) payload.positions = payload.positions.slice(0, limit);
      return json(payload);
    }

    if (method === "POST" && (path === "/v1/clv/signals" || path === "/v1/clv/signal" || path === "/v1/prop-clv/takes" || path === "/v1/prop-clv/snapshots")) {
      const read = await readBodyLimited(request, BODY_MAX_BYTES);
      if (!read.ok) return json({ error: read.status === 413 ? "Request body too large" : "Unable to read request body" }, read.status || 400);
      const proxied = await proxyUpstreamRaw(path, "POST", read.text, 15000);
      if (path.startsWith("/v1/clv/")) await refreshClvSummary();
      else {
        await refreshClvSummary();
        try {
          const pc = await upstreamJson("/v1/prop-clv/positions?limit=500");
          if (pc.ok && pc.body) await savePayload("prop-clv-positions", pc.body);
        } catch (_) {}
      }
      return proxied;
    }

    if (path === "/v1/player-baselines") {
      await ensureSchema();
      if (method === "POST") {
        let body: Any = null;
        try { body = await request.json(); } catch { body = null; }
        const rawList = Array.isArray(body?.baselines) ? body.baselines : (body && typeof body === "object" ? [body] : []);
        if (!rawList.length) return json({ error: "baselines array is required" }, 400);
        if (rawList.length > 1000) return json({ error: "at most 1000 baselines per request" }, 400);
        const nowMs = Date.now();
        const rows = rawList.map((row: Any) => ({ ...row, updatedAt: Number(row?.updatedAt) || nowMs }));
        for (const row of rows) {
          const key = String(row?.baselineKey || "").trim().toLowerCase();
          if (!key) continue;
          await pool.query(
            `INSERT INTO sharp.player_baselines (baseline_key, updated_at, payload_json) VALUES ($1, $2, $3::jsonb)
             ON CONFLICT (baseline_key) DO UPDATE SET updated_at = EXCLUDED.updated_at, payload_json = EXCLUDED.payload_json`,
            [key, Number(row.updatedAt), JSON.stringify(row)]
          );
        }
        try { await upstreamJson("/v1/player-baselines", { method: "POST", body: { baselines: rows } }, 8000); } catch (_) {}
        return json({ ok: true, saved: rows.length, updatedAt: new Date(nowMs).toISOString(), storage: "neon-postgres" });
      }
      if (method === "GET") {
        const limit = Math.max(1, Math.min(5000, Number(query.get("limit")) || 1000));
        const player = String(query.get("player") || "").trim().toLowerCase();
        const league = String(query.get("league") || "").trim().toLowerCase();
        const sport = String(query.get("sport") || "").trim().toLowerCase();
        const sinceMs = parseSince(query.get("since"), 0);
        let baselines: Any[] = [];
        try {
          const rows = await pool.query("SELECT payload_json FROM sharp.player_baselines ORDER BY updated_at DESC LIMIT $1", [limit]);
          baselines = rows.rows.map((r: Any) => (typeof r.payload_json === "string" ? JSON.parse(r.payload_json) : r.payload_json)).filter(Boolean);
        } catch (_) { baselines = []; }
        if (!baselines.length) {
          const got = await ensureFreshPayload("player-baselines", "/v1/player-baselines?limit=5000");
          baselines = Array.isArray(got?.payload?.baselines) ? got.payload.baselines : [];
        }
        if (player) baselines = baselines.filter((b: Any) => String(b?.player || b?.normalizedPlayer || "").toLowerCase().includes(player));
        if (league) baselines = baselines.filter((b: Any) => String(b?.league || "").toLowerCase() === league);
        if (sport) baselines = baselines.filter((b: Any) => String(b?.sport || "").toLowerCase() === sport);
        if (sinceMs) baselines = baselines.filter((b: Any) => Number(b?.updatedAt || 0) >= sinceMs);
        return json({ schema: "sports-player-baselines-v1", generatedAt: new Date().toISOString(), count: baselines.length, baselines, storage: "neon-postgres" });
      }
      return json({ error: "Method not allowed" }, 405);
    }

    if (method === "POST" && path === "/v1/props/evaluate") {
      const read = await readBodyLimited(request, BODY_MAX_BYTES);
      if (!read.ok) return json({ error: read.status === 413 ? "Request body too large" : "Unable to read request body" }, read.status || 400);
      return proxyUpstreamRaw("/v1/props/evaluate", "POST", read.text, 25000);
    }

    // Upstream-only routes: sharp history, forward picks, SBR status, etc.
    if (path === "/v1/sharp-history" || path === "/v1/forward/picks") {
      if (method === "GET") {
        const up = await upstreamJson(path + (url.search || ""));
        if (!up.ok || !up.body) return json({ error: "Upstream request failed", status: up.status }, 502);
        return json(up.body);
      }
      if (method === "POST" && path === "/v1/forward/picks") {
        const read = await readBodyLimited(request, BODY_MAX_BYTES);
        if (!read.ok) return json({ error: "Unable to read request body" }, read.status || 400);
        return proxyUpstreamRaw(path, "POST", read.text, 10000);
      }
      return json({ error: "Method not allowed" }, 405);
    }

    return json({ error: "Not found" }, 404);
  } catch (err: Any) {
    console.error("sharpfeed function error", err);
    return json({ error: "Internal server error", detail: process.env.NODE_ENV === "development" ? String(err?.message || err) : undefined }, 500);
  }
}
