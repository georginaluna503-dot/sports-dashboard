// Client data sync API on Neon Functions.
// Stores every dashboard client snapshot in Neon Object Storage and keeps
// searchable metadata in Neon Postgres.
import { createHash } from "node:crypto";
import { Pool } from "pg";
import { attachDatabasePool } from "@neon/functions";
import { S3Client, PutObjectCommand, GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";

const VERSION = "1.0.0";
const SERVICE_NAME = "dashboard-clientsync-neon";
const BUCKET = "uploads";
const MAX_BODY_BYTES = 25 * 1024 * 1024;

let schemaReady: Promise<void> | null = null;
let s3: S3Client | null = null;
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
attachDatabasePool(pool);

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
      CREATE TABLE IF NOT EXISTS public.client_sync_snapshots (
        id BIGSERIAL PRIMARY KEY,
        client_id TEXT NOT NULL,
        captured_at_ms BIGINT NOT NULL,
        object_key TEXT NOT NULL,
        byte_size BIGINT NOT NULL DEFAULT 0,
        sha256 TEXT NOT NULL DEFAULT '',
        summary JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_client_sync_client_time
        ON public.client_sync_snapshots (client_id, captured_at_ms DESC);
    `).then(() => undefined).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

function corsHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "content-type, accept",
    ...extra
  };
}

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: corsHeaders(extra) });
}

function safeClientId(raw: unknown): string {
  const value = String(raw ?? "").trim();
  if (!value || value.length > 120 || !/^[a-zA-Z0-9._:-]+$/.test(value)) {
    throw Object.assign(new Error("clientId must be 1-120 letters, digits, dot, colon, underscore or hyphen"), { status: 400 });
  }
  return value;
}

function summarize(payload: Record<string, any>): Record<string, any> {
  const summary: Record<string, any> = {};
  for (const key of ["scores", "props", "betBetterProps", "prizePicksProps", "betLedger"]) {
    if (Array.isArray(payload[key])) summary[key] = payload[key].length;
  }
  for (const key of ["pregameSnapshots", "marketSteamHistory", "settings"]) {
    if (payload[key] && typeof payload[key] === "object" && !Array.isArray(payload[key])) summary[key] = Object.keys(payload[key]).length;
  }
  if (payload.oddsArchive && typeof payload.oddsArchive === "object") {
    const archive = payload.oddsArchive;
    summary.oddsArchive = Array.isArray(archive.records) ? archive.records.length : (Array.isArray(archive) ? archive.length : Object.keys(archive).length);
  }
  if (payload.indexedDb && typeof payload.indexedDb === "object") {
    summary.indexedDb = {};
    for (const [dbName, stores] of Object.entries(payload.indexedDb)) {
      if (stores && typeof stores === "object") {
        summary.indexedDb[dbName] = Object.fromEntries(Object.entries(stores as Record<string, unknown>).map(([store, rows]) => [store, Array.isArray(rows) ? rows.length : 0]));
      }
    }
  }
  if (payload.localStorage && typeof payload.localStorage === "object") {
    summary.localStorageKeys = Object.keys(payload.localStorage).length;
  }
  if (payload.sessionStorage && typeof payload.sessionStorage === "object") {
    summary.sessionStorageKeys = Object.keys(payload.sessionStorage).length;
  }
  return summary;
}

function rowMeta(row: any): any {
  const summary = typeof row.summary === "string" ? JSON.parse(row.summary) : (row.summary || {});
  return {
    id: Number(row.id), clientId: row.client_id, capturedAt: Number(row.captured_at_ms),
    objectKey: row.object_key, byteSize: Number(row.byte_size || 0), sha256: row.sha256,
    summary, createdAt: row.created_at
  };
}

async function health(): Promise<any> {
  await ensureSchema();
  let storageError: string | null = null;
  try { await pool.query("SELECT 1"); } catch (err: any) { storageError = String(err?.message || err); }
  let objectStorageOk = false;
  try {
    await getS3().send(new ListObjectsV2Command({ Bucket: BUCKET, MaxKeys: 1 }));
    objectStorageOk = true;
  } catch (_) { objectStorageOk = false; }
  return {
    ok: !storageError, service: SERVICE_NAME, version: VERSION, time: Date.now(),
    storage: "neon-postgres", objectStorage: { bucket: BUCKET, ok: objectStorageOk },
    ...(storageError ? { storageError } : {})
  };
}

export default async function handler(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (method === "OPTIONS") return new Response("", { status: 204, headers: corsHeaders() });
  try {
    if (path === "/" || path === "/health" || path === "/v1/health") {
      if (method !== "GET") return json({ error: "Method not allowed" }, 405);
      return json(await health());
    }
    if (path === "/api/sync") {
      await ensureSchema();
      if (method === "POST") {
        const length = Number(request.headers.get("content-length") || 0);
        if (length > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
        const body: any = await request.json().catch(() => null);
        if (!body || typeof body !== "object") return json({ error: "Invalid JSON body" }, 400);
        const clientId = safeClientId(body.clientId);
        const capturedAt = Number(body.capturedAt || Date.now());
        if (!Number.isFinite(capturedAt) || capturedAt <= 0) return json({ error: "capturedAt must be a positive timestamp" }, 400);
        const payload = body.payload && typeof body.payload === "object" ? body.payload : {};
        const raw = JSON.stringify(payload);
        const bytes = Buffer.byteLength(raw, "utf8");
        if (bytes > MAX_BODY_BYTES) return json({ error: "Payload too large" }, 413);
        const objectKey = `clients/${clientId}/${capturedAt}.json`;
        const sha256 = createHash("sha256").update(raw).digest("hex");
        const summary = summarize(payload);
        // Resource control: if the client data did not change, refresh the timestamp
        // on the latest row and skip a new Object Storage write.
        const latest = await pool.query(
          "SELECT id, client_id, captured_at_ms, object_key, byte_size, sha256, summary, created_at FROM public.client_sync_snapshots WHERE client_id = $1 ORDER BY captured_at_ms DESC, id DESC LIMIT 1",
          [clientId]
        );
        if (latest.rows[0] && latest.rows[0].sha256 === sha256) {
          const updated = await pool.query(
            "UPDATE public.client_sync_snapshots SET captured_at_ms = $1 WHERE id = $2 RETURNING id, client_id, captured_at_ms, object_key, byte_size, sha256, summary, created_at",
            [Math.round(capturedAt), latest.rows[0].id]
          );
          const meta = rowMeta(updated.rows[0]);
          return json({ ok: true, deduped: true, ...meta, clientId, capturedAt: meta.capturedAt }, 200);
        }
        await getS3().send(new PutObjectCommand({
          Bucket: BUCKET,
          Key: objectKey,
          Body: raw,
          ContentType: "application/json",
          CacheControl: "private, max-age=0, no-store"
        }));
        const inserted = await pool.query(
          "INSERT INTO public.client_sync_snapshots (client_id, captured_at_ms, object_key, byte_size, sha256, summary) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at",
          [clientId, Math.round(capturedAt), objectKey, bytes, sha256, JSON.stringify(summary)]
        );
        return json({
          ok: true, deduped: false, id: Number(inserted.rows[0].id), clientId, capturedAt: Math.round(capturedAt),
          objectKey, byteSize: bytes, sha256, summary, createdAt: inserted.rows[0].created_at
        }, 201);
      }
      if (method === "GET") {
        const clientId = safeClientId(url.searchParams.get("clientId"));
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 20) || 20));
        const rows = await pool.query(
          "SELECT id, client_id, captured_at_ms, object_key, byte_size, sha256, summary, created_at FROM public.client_sync_snapshots WHERE client_id = $1 ORDER BY captured_at_ms DESC, id DESC LIMIT $2",
          [clientId, limit]
        );
        return json({ ok: true, clientId, count: rows.rows.length, snapshots: rows.rows.map(rowMeta) });
      }
      return json({ error: "Method not allowed" }, 405);
    }
    if (path === "/api/sync/latest") {
      if (method !== "GET") return json({ error: "Method not allowed" }, 405);
      await ensureSchema();
      const clientId = safeClientId(url.searchParams.get("clientId"));
      const rows = await pool.query(
        "SELECT id, client_id, captured_at_ms, object_key, byte_size, sha256, summary, created_at FROM public.client_sync_snapshots WHERE client_id = $1 ORDER BY captured_at_ms DESC, id DESC LIMIT 1",
        [clientId]
      );
      if (!rows.rows[0]) return json({ error: "No sync snapshot for this client" }, 404);
      const meta = rowMeta(rows.rows[0]);
      const object = await getS3().send(new GetObjectCommand({ Bucket: BUCKET, Key: meta.objectKey }));
      const bytes = await object.Body!.transformToByteArray();
      const payload = JSON.parse(Buffer.from(bytes).toString("utf8"));
      return json({ ok: true, meta, payload });
    }
    if (path === "/api/sync/object") {
      if (method !== "GET") return json({ error: "Method not allowed" }, 405);
      await ensureSchema();
      const clientId = safeClientId(url.searchParams.get("clientId"));
      const key = String(url.searchParams.get("key") || "").trim();
      if (!key || !key.startsWith(`clients/${clientId}/`) || key.includes("..")) return json({ error: "Invalid object key" }, 400);
      const object = await getS3().send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
      const bytes = await object.Body!.transformToByteArray();
      return new Response(bytes, { status: 200, headers: { ...corsHeaders(), "content-type": "application/json; charset=utf-8", "cache-control": "private, no-store" } });
    }
    return json({ error: "Not found" }, 404);
  } catch (err: any) {
    console.error("clientsync function error", err);
    return json({ error: String(err?.message || err) || "Internal server error" }, err?.status || 500);
  }
}
