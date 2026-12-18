"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const WORKER_URL = pathToFileURL(path.join(__dirname, "..", "sbr-proxy-worker", "index.mjs")).href;
const PRIMARY = "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service";
const FALLBACK_1 = "https://ms.virginia.us-east-1.oddstrader.com/odds-v2/odds-v2-service";
const FALLBACK_2 = "https://www.oddstrader.com/odds-v2/odds-v2-service";

let workerPromise = null;
function loadWorker() {
  if (!workerPromise) workerPromise = import(WORKER_URL);
  return workerPromise;
}

function post(body) {
  return new Request("https://sbr-proxy.example.workers.dev/", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

test("Worker answers CORS preflight requests", async () => {
  const worker = await loadWorker();
  const res = await worker.default.fetch(new Request("https://sbr-proxy.example.workers.dev/", { method: "OPTIONS" }));
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("access-control-allow-methods") || "", /POST/);
  assert.match(res.headers.get("access-control-allow-headers") || "", /content-type/i);
});

test("Worker forwards {query} to the primary endpoint and returns JSON with CORS", async () => {
  const worker = await loadWorker();
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return jsonResponse({ data: { currentLines: [] } });
  };
  const res = await worker.handleSbrProxy(post({ query: "query { currentLines }", endpoint: PRIMARY, fallbacks: [FALLBACK_1] }), fetchImpl);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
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
    fetchImpl
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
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
    fetchImpl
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
    fetchImpl
  );
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(called, 0);
});

test("Worker rejects bad input and wrong methods with CORS headers", async () => {
  const worker = await loadWorker();
  let res = await worker.handleSbrProxy(post({ query: "   ", endpoint: PRIMARY }), async () => jsonResponse({ data: {} }));
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  res = await worker.handleSbrProxy(post("{not json"), async () => jsonResponse({ data: {} }));
  assert.equal(res.status, 400);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  res = await worker.default.fetch(new Request("https://sbr-proxy.example.workers.dev/", { method: "GET" }));
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("allow") || "", /POST/);
  res = await worker.handleSbrProxy(post({ query: "x".repeat(70 * 1024), endpoint: PRIMARY }), async () => jsonResponse({ data: {} }));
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
    fetchImpl
  );
  assert.equal(res.status, 502);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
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
    { totalTimeoutMs: 60 }
  );
  const elapsed = Date.now() - start;
  assert.equal(res.status, 502);
  assert.ok(elapsed < 1000, `worker total deadline must cap fallback retries, got ${elapsed}ms`);
  assert.equal(calls.length, 1, "deadline must stop further endpoint attempts");
});
