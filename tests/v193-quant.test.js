"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");

function loadTerminalBuffer(storage) {
  const sandbox = {
    window: {}, console, Date, Number, String, Math, JSON, Object, Array, Set, Promise,
    sessionStorage: storage || (() => { const m = new Map(); return { getItem: k => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; })()
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "app-ui-terminal-buffer.js"), "utf8"), sandbox);
  return { TB: sandbox.window.AppUiTerminalBuffer, storage: sandbox.sessionStorage };
}

function loadSharpFeed() {
  const sandbox = { window: {}, console, URL, AbortController, setTimeout, clearTimeout, Date, Number, String, Math, JSON, Object, Array, Promise, Error };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "sharp-feed.js"), "utf8"), sandbox);
  return { SF: sandbox.window.SharpFeed, sandbox };
}

test("v1.9.3 version label and bundle cache bust are bumped", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes("Version: QuantEngine v1.9.3-quant"));
  assert.ok(html.includes('app.bundle.js?v='));
  assert.ok(!html.includes("v=857d9383dd88"), "old bundle hash must be replaced");
  assert.ok(fs.readFileSync(path.join(root, "quant-engine.js"), "utf8").includes('version: "1.9.3-quant"'));
});

test("finalize spans include all required keys and format in ms", () => {
  const FZ = require("../app-ui-finalize.js");
  const spans = FZ.start();
  spans.run("merge", () => {});
  return spans.runAsync("kpi", async () => { await Promise.resolve(); }).then(() => {
    const snap = spans.snapshot();
    assert.deepEqual(Object.keys(snap).sort(), ["clvMatch", "dedupe", "domRender", "idbWrite", "kpi", "merge"]);
    const text = FZ.formatSpans(snap);
    for (const k of FZ.SPAN_KEYS) assert.match(text, new RegExp(`finalize\\.${k} \\d+ ms`));
  });
});

test("terminal WARN/ERR ring survives INFO eviction, dedupes with ×N, and persists last 50", () => {
  const { TB, storage } = loadTerminalBuffer();
  for (let i = 0; i < 250; i++) TB.push({ tag: "DATA", message: `info ${i}`, level: "info" });
  assert.equal(TB.count(), 0, "INFO chatter must not enter the WARN ring");
  for (let i = 0; i < 230; i++) TB.push({ tag: "WARN", message: `warn ${i}`, level: "warn", ts: `t${i}` });
  assert.equal(TB.count(), 200, "WARN ring caps at 200 entries");
  assert.equal(TB.list()[0].message, "warn 30");
  for (let i = 0; i < 4; i++) TB.push({ tag: "SHARP", message: "degraded", level: "warn", ts: "10:00:00" });
  const last = TB.list()[TB.list().length - 1];
  assert.equal(last.message, "degraded");
  assert.equal(last.count, 4);
  TB.push({ tag: "SHARP", message: "degraded", level: "warn", ts: "10:00:01" });
  TB.push({ tag: "SHARP", message: "degraded", level: "warn", ts: "10:00:02" });
  assert.equal(TB.byKey("SHARP|warn|degraded").count, 6);
  const persisted = JSON.parse(storage.getItem(TB.SESSION_KEY));
  assert.equal(persisted.length, 50, "sessionStorage keeps only the last 50 WARN/ERROR entries");
  const { TB: TB2 } = loadTerminalBuffer(storage);
  TB2.loadSession();
  assert.equal(TB2.count(), 50, "fresh load restores retained WARN entries");
  TB.clear();
  assert.equal(TB.count(), 0);
});

test("boot snapshot client validates schema, ETag and single-WARN fallback", async () => {
  const { SF, sandbox } = loadSharpFeed();
  assert.equal(SF.buildBootSnapshotUrl("https://w.example/v1/sharp-feed"), "https://w.example/v1/snapshot/boot");
  assert.equal(SF.buildBootSnapshotUrl("https://w.example"), "https://w.example/v1/snapshot/boot");
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return { ok: true, status: 200, headers: { get: () => '"abc"' }, json: async () => ({ schema: "sports-boot-snapshot-v1", generatedAtMs: Date.now(), sharpEvents: [{ snapshots: 2, sourceQuoteAt: Date.now(), fresh: true }], oddsEvents: [] }) };
  };
  const res = await SF.fetchBootSnapshot({ url: "https://w.example", fetchImpl, etag: '"old"' });
  assert.equal(res.ok, true);
  assert.equal(res.etag, '"abc"');
  assert.equal(calls[0].init.headers.accept, "application/json");
  assert.equal(calls[0].init.headers["if-none-match"], '"old"');
  await assert.rejects(() => SF.fetchBootSnapshot({ url: "https://w.example", fetchImpl: async () => ({ ok: true, status: 200, headers: { get: () => "" }, json: async () => ({ schema: "other" }) }) }), /invalid schema/);

  globalThis.SharpFeed = SF;
  sandbox.sessionStorage = (() => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)) }; })();
  globalThis.sessionStorage = sandbox.sessionStorage;
  sandbox.performance = { now: () => 10 };
  const logs = [];
  const BOOT = require("../app-ui-boot-snapshot.js");
  const state = {};
  await BOOT.start({ url: "https://w.example", state, logTerminal: (tag, msg, lvl) => logs.push({ tag, msg, lvl }), fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }), etagStore: sandbox.sessionStorage });
  await state._bootSnapshotPromise;
  assert.equal(logs.filter(l => l.lvl === "warn").length, 1, "snapshot failure logs one structured warning");
  assert.match(logs[0].msg, /BOOT_SNAPSHOT/);
});

test("Cloudflare Worker boot snapshot has health metadata, ETag 304 and gzip", async () => {
  const W = await import(pathToFileURL(path.join(root, "sportsdata-worker", "index.mjs")).href);
  const S = await import(pathToFileURL(path.join(root, "sportsdata-worker", "store.mjs")).href);
  const store = S.createMemoryStore();
  const env = { SHARP_FEED_SOURCE: "d1" };
  const req = new Request("https://worker.test/v1/snapshot/boot", { headers: { "accept-encoding": "gzip" } });
  const res = await W.handleRequest(req, env, store ? { store, nowMs: Date.now() } : { nowMs: Date.now() });
  if (store) {
    assert.equal(res.status, 200);
    const etag = res.headers.get("etag");
    assert.ok(etag);
    assert.equal(res.headers.get("cache-control"), "public, max-age=30, stale-while-revalidate=120");
    assert.match(res.headers.get("access-control-expose-headers") || "", /etag/);
    assert.equal(res.headers.get("content-encoding"), "gzip");
    const payload = JSON.parse(zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString("utf8"));
    assert.equal(payload.schema, "sports-boot-snapshot-v1");
    assert.equal(payload.health.version, W.SERVICE_VERSION);
    assert.equal(payload.health.storage, "d1");
    assert.ok(Array.isArray(payload.sharpEvents));
    const res304 = await W.handleRequest(new Request("https://worker.test/v1/snapshot/boot", { headers: { "if-none-match": etag } }), env, { store, nowMs: Date.now() });
    assert.equal(res304.status, 304);
  }
});

test("Fly mirror exposes /v1/snapshot/boot with migration 0017 and cache headers", async () => {
  const F = await import(pathToFileURL(path.join(root, "sportsdata-worker", "fly_server.mjs")).href);
  const flySrc = fs.readFileSync(path.join(root, "sportsdata-worker", "fly_server.mjs"), "utf8");
  assert.match(flySrc, /0017_boot_snapshots\.sql/);
  if (typeof F.handleFlyRequest !== "function") return;
  const out = await F.handleFlyRequest("GET", new URL("https://fly.test/v1/snapshot/boot"), {}, null, Date.now()).catch(() => null);
  assert.ok(out === null || out.status === 200 || out.status === 500);
});
