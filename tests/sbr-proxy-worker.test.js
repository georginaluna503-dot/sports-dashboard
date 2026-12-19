"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const WORKER_URL = pathToFileURL(path.join(__dirname, "..", "sportsdata-worker", "sbr-proxy.mjs")).href;
const LEGACY_ENTRY_URL = pathToFileURL(path.join(__dirname, "..", "sbr-proxy-worker", "index.mjs")).href;
const PRIMARY = "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service";
const FALLBACK_1 = "https://ms.virginia.us-east-1.oddstrader.com/odds-v2/odds-v2-service";
const FALLBACK_2 = "https://www.oddstrader.com/odds-v2/odds-v2-service";
const ORIGIN = "https://app.example";
const TOKEN = "worker-secret-token";
const ENV = { SBR_PROXY_TOKEN: TOKEN, ALLOWED_ORIGINS: `${ORIGIN},https://localhost:8787` };
const CONFIG = { env: ENV };

let workerPromise = null;
function loadWorker() {
  if (!workerPromise) workerPromise = import(WORKER_URL);
  return workerPromise;
}

function post(body, opts = {}) {
  const headers = { "content-type": "application/json", ...(opts.headers || {}) };
  if (opts.origin !== null) headers.origin = opts.origin === undefined ? ORIGIN : opts.origin;
  if (opts.token !== null) headers["x-proxy-token"] = opts.token === undefined ? TOKEN : opts.token;
  return new Request("https://sbr-proxy.example.workers.dev/", {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

test("legacy sbr-proxy-worker entry exports only the default handler", async () => {
  const entry = await import(LEGACY_ENTRY_URL);
  assert.deepEqual(Object.keys(entry), ["default"], "Cloudflare entry modules must not export named helpers");
  assert.equal(typeof entry.default.fetch, "function");
  const prevFetch = globalThis.fetch;
  globalThis.fetch = async () => jsonResponse({ data: { events: [] } });
  try {
    const res = await entry.default.fetch(post({ query: "query { events }", endpoint: PRIMARY }), ENV);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Worker answers CORS preflight only for allowed origins and echoes that origin", async () => {
  const worker = await loadWorker();
  const res = await worker.default.fetch(new Request("https://sbr-proxy.example.workers.dev/", {
    method: "OPTIONS",
    headers: { origin: ORIGIN }
  }), ENV);
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(res.headers.get("vary"), "Origin");
  assert.match(res.headers.get("access-control-allow-methods") || "", /POST/);
  assert.match(res.headers.get("access-control-allow-headers") || "", /content-type/i);
  assert.match(res.headers.get("access-control-allow-headers") || "", /x-proxy-token/i);

  const disallowed = await worker.handleSbrProxy(new Request("https://sbr-proxy.example.workers.dev/", {
    method: "OPTIONS",
    headers: { origin: "https://evil.example" }
  }), async () => jsonResponse({}), CONFIG);
  assert.equal(disallowed.status, 403);
  assert.equal(disallowed.headers.get("access-control-allow-origin"), null);

  const missingOrigin = await worker.default.fetch(new Request("https://sbr-proxy.example.workers.dev/", { method: "OPTIONS" }), ENV);
  assert.equal(missingOrigin.status, 403);
});

test("Worker fails closed when SBR_PROXY_TOKEN or ALLOWED_ORIGINS is missing or wildcard", async () => {
  const worker = await loadWorker();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return jsonResponse({ data: {} }); };
  for (const env of [
    {},
    { SBR_PROXY_TOKEN: TOKEN },
    { ALLOWED_ORIGINS: ORIGIN },
    { SBR_PROXY_TOKEN: TOKEN, ALLOWED_ORIGINS: "*" },
    { SBR_PROXY_TOKEN: "   ", ALLOWED_ORIGINS: ORIGIN }
  ]) {
    const res = await worker.handleSbrProxy(post({ query: "query { events }", endpoint: PRIMARY }), fetchImpl, { env });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.match(body.errors[0].message, /SBR_PROXY_TOKEN/);
    assert.match(body.errors[0].message, /ALLOWED_ORIGINS/);
    assert.equal(res.headers.get("access-control-allow-origin"), null);
  }
  assert.equal(calls, 0, "unconfigured worker must not call upstream");
});

test("Worker rejects missing or disallowed origins unless allowMissingOrigin is explicitly enabled", async () => {
  const worker = await loadWorker();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return jsonResponse({ data: { ok: true } }); };
  const body = { query: "query { events }", endpoint: PRIMARY };

  let res = await worker.handleSbrProxy(post(body, { origin: "https://evil.example" }), fetchImpl, CONFIG);
  assert.equal(res.status, 403);
  assert.equal(res.headers.get("access-control-allow-origin"), null);
  assert.match((await res.json()).errors[0].message, /Origin not allowed/);

  res = await worker.handleSbrProxy(post(body, { origin: null }), fetchImpl, CONFIG);
  assert.equal(res.status, 403);
  assert.match((await res.json()).errors[0].message, /Origin header is required/);
  assert.equal(calls, 0);

  // Explicit opt-in is supported for non-browser callers and never echoes a missing origin.
  res = await worker.handleSbrProxy(post(body, { origin: null }), fetchImpl, { env: {}, token: TOKEN, allowedOrigins: ORIGIN, allowMissingOrigin: true });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), null);
  assert.equal(calls, 1);
});

test("Worker rejects missing or wrong proxy tokens and keeps CORS on auth errors", async () => {
  const worker = await loadWorker();
  let calls = 0;
  const fetchImpl = async () => { calls += 1; return jsonResponse({ data: {} }); };
  const body = { query: "query { events }", endpoint: PRIMARY };
  for (const opts of [{ token: null }, { token: "" }, { token: "wrong-token" }, { token: `${TOKEN}-extra` }]) {
    const res = await worker.handleSbrProxy(post(body, opts), fetchImpl, CONFIG);
    assert.equal(res.status, 401);
    assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
    assert.equal(res.headers.get("vary"), "Origin");
    assert.match((await res.json()).errors[0].message, /proxy token/i);
  }
  assert.equal(calls, 0, "bad token must never reach upstream");
});

test("Worker forwards {query} to the primary endpoint and returns JSON with echoed CORS", async () => {
  const worker = await loadWorker();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return jsonResponse({ data: { currentLines: [] } });
  };
  const res = await worker.handleSbrProxy(
    post({ query: "query { currentLines }", endpoint: PRIMARY, fallbacks: [FALLBACK_1] }),
    fetchImpl,
    CONFIG
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(res.headers.get("vary"), "Origin");
  assert.match(res.headers.get("content-type") || "", /application\/json/);
  assert.deepEqual(await res.json(), { data: { currentLines: [] } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, PRIMARY);
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.origin, "https://www.bookmakersreview.com");
  assert.equal(calls[0].init.headers["sec-fetch-mode"], "cors");
  assert.match(calls[0].init.headers["user-agent"], /Mozilla\/5\.0/);
  assert.deepEqual(calls[0].body, { query: "query { currentLines }" });
});

test("Worker default fetch uses env settings for token and origin", async () => {
  const worker = await loadWorker();
  const prevFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => {
    called += 1;
    return jsonResponse({ data: { events: [] } });
  };
  try {
    const res = await worker.default.fetch(post({ query: "query { events }", endpoint: PRIMARY }), ENV);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
    assert.equal(called, 1);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("Worker fails over on HTTP errors, network errors, and GraphQL errors without data", async () => {
  const worker = await loadWorker();
  const calls = [];
  const responses = [
    () => jsonResponse({ errors: [{ message: "upstream overloaded" }] }),
    () => new Response("down", { status: 503 }),
    () => { throw new Error("network blocked"); },
    () => jsonResponse({ data: { events: [] } })
  ];
  const fetchImpl = async (url) => {
    calls.push(url);
    return responses[calls.length - 1]();
  };
  const fallback3 = "https://ms.virginia.us-east-1.oddstrader.com/odds-v2/odds-v2-service/odds-v2-service";
  const res = await worker.handleSbrProxy(
    post({ query: "query { events }", endpoint: PRIMARY, fallbacks: [FALLBACK_1, FALLBACK_2, fallback3] }),
    fetchImpl,
    CONFIG
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.deepEqual(await res.json(), { data: { events: [] } });
  assert.deepEqual(calls, [PRIMARY, FALLBACK_1, FALLBACK_2, fallback3]);
});

test("Worker skips a non-SBR endpoint when a valid fallback remains", async () => {
  const worker = await loadWorker();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return jsonResponse({ data: { ok: true } });
  };
  const res = await worker.handleSbrProxy(
    post({ query: "query { events }", endpoint: "https://sbr.example/graphql", fallbacks: [FALLBACK_2] }),
    fetchImpl,
    CONFIG
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { data: { ok: true } });
  assert.deepEqual(calls, [FALLBACK_2]);
});

test("Worker rejects requests with no allowed endpoint", async () => {
  const worker = await loadWorker();
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return jsonResponse({ data: {} });
  };
  const res = await worker.handleSbrProxy(
    post({ query: "query { events }", endpoint: "https://example.com/graphql", fallbacks: ["http://ms.virginia.us-east-1.oddstrader.com/odds-v2/odds-v2-service"] }),
    fetchImpl,
    CONFIG
  );
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.equal(called, 0);
});

test("Worker rejects bad input and wrong methods with CORS headers", async () => {
  const worker = await loadWorker();
  let res = await worker.handleSbrProxy(post({ query: "   ", endpoint: PRIMARY }), async () => jsonResponse({ data: {} }), CONFIG);
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  res = await worker.handleSbrProxy(post("{not json"), async () => jsonResponse({ data: {} }), CONFIG);
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  res = await worker.default.fetch(new Request("https://sbr-proxy.example.workers.dev/", {
    method: "GET",
    headers: { origin: ORIGIN, "x-proxy-token": TOKEN }
  }), ENV);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.match(res.headers.get("allow") || "", /POST/);
  res = await worker.handleSbrProxy(post({ query: "x".repeat(70 * 1024), endpoint: PRIMARY }), async () => jsonResponse({ data: {} }), CONFIG);
  assert.equal(res.status, 413);
});

test("Worker returns 502 with CORS when every endpoint fails", async () => {
  const worker = await loadWorker();
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return new Response("down", { status: 500 });
  };
  const res = await worker.handleSbrProxy(
    post({ query: "query { events }", endpoint: PRIMARY, fallbacks: [FALLBACK_1, PRIMARY, "https://evil.example/x"] }),
    fetchImpl,
    CONFIG
  );
  assert.equal(res.status, 502);
  assert.equal(res.headers.get("access-control-allow-origin"), ORIGIN);
  assert.deepEqual(calls, [PRIMARY, FALLBACK_1], "duplicate and disallowed fallbacks must be skipped");
  const body = await res.json();
  assert.equal(body.errors[0].message, "SBR GraphQL request failed on all endpoints.");
  assert.equal(body.attempts.length, 2);
});

test("Worker enforces a total deadline across fallback endpoints below the client timeout", async () => {
  const worker = await loadWorker();
  assert.ok(worker.WORKER_TOTAL_TIMEOUT_MS > 0 && worker.WORKER_TOTAL_TIMEOUT_MS < 6500, "worker deadline must stay under the default client timeout");
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(url);
    return await new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    });
  };
  const start = Date.now();
  const res = await worker.handleSbrProxy(
    post({ query: "query { events }", endpoint: PRIMARY, fallbacks: [FALLBACK_1, FALLBACK_2] }),
    fetchImpl,
    { env: ENV, totalTimeoutMs: 60 }
  );
  const elapsed = Date.now() - start;
  assert.equal(res.status, 502);
  assert.ok(elapsed < 1000, `worker total deadline must cap fallback retries, got ${elapsed}ms`);
  assert.equal(calls.length, 1, "deadline must stop further endpoint attempts");
});
