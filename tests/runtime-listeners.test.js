"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadAppUi, waitReady, settle, waitFor, gameFixture } = require("./app-ui-harness");

const root = path.join(__dirname, "..");
const SW_CACHE_NAME = fs.readFileSync(path.join(root, "sw.js"), "utf8").match(/const CACHE_NAME = "([^"]+)"/)[1];

function loadServiceWorker(options = {}) {
  const listeners = new Map();
  const added = [];
  const deleted = [];
  const opened = [];
  const puts = [];
  const state = { skipWaitingCalls: 0, claimCalls: 0, fetchImpl: options.fetchImpl || options.fetch, cached: options.cached || null };

  const cache = {
    add: async (asset) => {
      added.push(asset);
      if (options.failAsset && options.failAsset(asset)) throw new Error(`Failed to fetch ${asset}`);
    },
    put: async (req, res) => { puts.push({ req, res }); }
  };
  const caches = {
    open: async (name) => { opened.push(name); return cache; },
    keys: async () => (options.keys || []).slice(),
    delete: async (key) => { deleted.push(key); return true; },
    match: async () => state.cached
  };
  class Response {
    constructor(body, init = {}) {
      this.body = body;
      this.status = init.status || 200;
      this.ok = this.status >= 200 && this.status < 300;
    }
  }
  const self = {
    location: { origin: "https://app.example" },
    addEventListener(type, fn) { listeners.set(type, fn); },
    skipWaiting: async () => { state.skipWaitingCalls += 1; },
    clients: { claim: async () => { state.claimCalls += 1; } }
  };
  const sandbox = {
    self, caches, Response, URL, Promise, console, Math, Error,
    fetch: (req) => state.fetchImpl(req)
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "sw.js"), "utf8"), sandbox, { filename: "sw.js" });
  return { listeners, state, added, deleted, opened, puts, Response };
}

function fetchEvent(url, method = "GET") {
  const ev = { request: { url, method }, responded: undefined };
  ev.respondWith = (promise) => { ev.responded = promise; };
  return ev;
}

describe("Runtime listeners (service worker and pagehide)", () => {
  it("service worker install caches the shell, tolerates missing assets and skips waiting", async () => {
    const sw = loadServiceWorker({ failAsset: (asset) => asset.endsWith(".woff2") });
    const install = sw.listeners.get("install");
    assert.equal(typeof install, "function", "sw.js must register install");
    let waitPromise = null;
    install({ waitUntil(p) { waitPromise = p; } });
    assert.ok(waitPromise, "install must call waitUntil");
    await waitPromise;
    assert.equal(sw.state.skipWaitingCalls, 1);
    assert.ok(sw.opened.length >= 1 && sw.opened.every(n => n === SW_CACHE_NAME));
    assert.ok(sw.added.includes("./index.html"));
    assert.ok(sw.added.includes("./app-ui-state.js"));
    assert.ok(sw.added.includes("./app-ui-live.js"));
    assert.ok(sw.added.includes("./app-ui-ledger-tools.js"));
    assert.ok(sw.added.includes("./app-ui-refresh-store.js"));
    assert.ok(sw.added.includes("./app-ui-scoreboard-sync.js"));
    assert.ok(sw.added.includes("./app-ui-odds-sync.js"));
    assert.ok(sw.added.includes("./app-ui-sync-feeds.js"));
    assert.ok(sw.added.includes("./app-ui-hydrate.js"));
    assert.ok(sw.added.includes("./app-ui-auto-refresh.js"));
    assert.ok(sw.added.includes("./app-ui-events-controls.js"));
    assert.ok(sw.added.includes("./app-ui-events-io.js"));
    assert.ok(sw.added.includes("./app-ui.js"));
    assert.ok(sw.added.includes("./fonts/PaperMono[wght].woff2"));
    assert.ok(sw.added.length > 20, "install must request every shell asset");
  });

  it("service worker activate deletes old quant-sports caches and claims clients", async () => {
    const sw = loadServiceWorker({
      keys: ["quant-sports-v0.9", SW_CACHE_NAME, "other-app-cache"]
    });
    const activate = sw.listeners.get("activate");
    assert.equal(typeof activate, "function", "sw.js must register activate");
    let waitPromise = null;
    activate({ waitUntil(p) { waitPromise = p; } });
    assert.ok(waitPromise, "activate must call waitUntil");
    await waitPromise;
    assert.deepEqual(sw.deleted, ["quant-sports-v0.9"]);
    assert.equal(sw.state.claimCalls, 1);
  });

  it("service worker fetch ignores non-GET, invalid and cross-origin requests", async () => {
    const sw = loadServiceWorker({ fetchImpl: async () => { throw new Error("should not fetch"); } });
    const fetchHandler = sw.listeners.get("fetch");
    assert.equal(typeof fetchHandler, "function", "sw.js must register fetch");

    const post = fetchEvent("https://app.example/api", "POST");
    fetchHandler(post);
    assert.equal(post.responded, undefined);

    const invalid = fetchEvent("not a valid url");
    fetchHandler(invalid);
    assert.equal(invalid.responded, undefined);

    const crossOrigin = fetchEvent("https://site.api.espn.com/scoreboard");
    fetchHandler(crossOrigin);
    assert.equal(crossOrigin.responded, undefined);
  });

  it("service worker fetch caches same-origin basic responses and falls back when offline", async () => {
    let networkMode = "ok";
    const sw = loadServiceWorker({
      fetchImpl: async (req) => {
        if (networkMode === "offline") throw new Error("network down");
        if (networkMode === "opaque") return { ok: false, type: "opaque" };
        const clone = { cloned: true, url: req.url };
        return { ok: true, type: "basic", clone: () => clone, url: req.url };
      }
    });
    const fetchHandler = sw.listeners.get("fetch");
    const url = "https://app.example/app-ui.js";

    // Network success: respond and put a clone into the shell cache.
    const okEv = fetchEvent(url);
    fetchHandler(okEv);
    assert.ok(okEv.responded, "same-origin GET must call respondWith");
    const okRes = await okEv.responded;
    await settle(5);
    assert.equal(okRes.ok, true);
    assert.equal(sw.puts.length, 1);
    assert.equal(sw.puts[0].req.url, url);
    assert.equal(sw.puts[0].res.cloned, true);

    // Non-basic or failed response must not be cached.
    networkMode = "opaque";
    const opaqueEv = fetchEvent(url);
    fetchHandler(opaqueEv);
    const opaqueRes = await opaqueEv.responded;
    await settle(5);
    assert.equal(opaqueRes.type, "opaque");
    assert.equal(sw.puts.length, 1);

    // Offline with a cached copy returns the cached copy.
    networkMode = "offline";
    const cachedResp = { ok: true, fromCache: true };
    sw.state.cached = cachedResp;
    const cachedEv = fetchEvent(url);
    fetchHandler(cachedEv);
    const cachedOut = await cachedEv.responded;
    assert.equal(cachedOut, cachedResp);

    // Offline with no cache returns the 503 fallback response.
    sw.state.cached = null;
    const offlineEv = fetchEvent(url);
    fetchHandler(offlineEv);
    const offlineOut = await offlineEv.responded;
    assert.equal(offlineOut.status, 503);
    assert.match(offlineOut.body, /Offline: resource unavailable/);
  });

  it("data-feeds flushes the pending IndexedDB cache write on pagehide and cancels the deferred save", async () => {
    const harness = loadAppUi();
    await waitReady(harness);
    const state = harness.sandbox.window.__QUANT_STATE__;
    const cacheKey = "apexquant_espn_dashboard_v3";
    const handlers = harness.windowListeners.get("pagehide") || [];
    assert.ok(handlers.length > 0, "data-feeds must register a pagehide listener");
    assert.equal(typeof harness.sandbox.window.DataFeeds.flushPendingIdbWrite, "function");

    harness.storage.map.delete(cacheKey);
    state.terminalLogs = [];
    state.scores = [gameFixture()];
    harness.sandbox.window.DataFeeds.saveDataCache();
    for (const fn of handlers) fn({ type: "pagehide" });

    await waitFor(
      () => state.terminalLogs.some(l => /IndexedDB write error: IndexedDB unavailable/.test(l.message)),
      250
    );
    assert.ok(
      state.terminalLogs.some(l => /IndexedDB write error: IndexedDB unavailable/.test(l.message)),
      "pagehide must flush the pending payload immediately instead of waiting for the 450ms timer"
    );

    await settle(480);
    assert.equal(
      harness.storage.map.has(cacheKey),
      false,
      "pagehide flush must clear the pending deferred localStorage write"
    );
  });
});
