"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadAppUi, waitReady, settle, waitFor, gameFixture } = require("./app-ui-harness");

const root = path.join(__dirname, "..");
const INDEX_HTML = fs.readFileSync(path.join(root, "index.html"), "utf8");
const SW_VERSION = INDEX_HTML.match(/navigator\.serviceWorker\.register\("\.\/sw\.js\?v=([^"]+)"\)/)[1];
const SW_CACHE_NAME = "quant-sports-v" + SW_VERSION;

function loadServiceWorker(options = {}) {
  const listeners = new Map();
  const added = [];
  const deleted = [];
  const opened = [];
  const puts = [];
  const state = { skipWaitingCalls: 0, claimCalls: 0, fetchCount: 0, fetchImpl: options.fetchImpl || options.fetch, cached: options.cached || null };

  const cache = {
    add: async (asset) => {
      const url = new URL(typeof asset === "string" ? asset : asset.url, "https://app.example");
      const key = "." + (url.pathname === "/" ? "/" : url.pathname) + url.search;
      added.push(key);
      if (options.failAsset && options.failAsset(key)) throw new Error(`Failed to fetch ${key}`);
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
    location: { origin: "https://app.example", href: `https://app.example/sw.js?v=${options.version || SW_VERSION}` },
    addEventListener(type, fn) { listeners.set(type, fn); },
    skipWaiting: async () => { state.skipWaitingCalls += 1; },
    clients: {
      claim: async () => { state.claimCalls += 1; },
      matchAll: async () => (options.clients || [])
    }
  };
  const sandbox = {
    self, caches, Response, Request, URL, Promise, console, Math, Date, Error,
    fetch: (req) => { state.fetchCount += 1; return state.fetchImpl(req); }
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
  it("service worker install caches the subresource shell and tolerates missing assets", async () => {
    const sw = loadServiceWorker({ failAsset: (asset) => asset.endsWith(".woff2") });
    const install = sw.listeners.get("install");
    assert.equal(typeof install, "function", "sw.js must register install");
    let waitPromise = null;
    install({ waitUntil(p) { waitPromise = p; } });
    assert.ok(waitPromise, "install must call waitUntil");
    await waitPromise;
    assert.equal(sw.state.skipWaitingCalls, 0, "worker activation must use the normal lifecycle");
    assert.ok(sw.opened.length >= 1 && sw.opened.every(n => n === SW_CACHE_NAME));
    assert.equal(sw.added.includes("./index.html"), false, "HTML must not be precached or intercepted");
    assert.ok(sw.added.includes("./manifest.webmanifest"));
    assert.ok(sw.added.includes("./vendor/tailwind-3.4.17.js"));
    assert.ok(sw.added.includes("./vendor/chart.umd.min.js"));
    assert.ok(sw.added.includes(`./app.bundle.js?v=${SW_VERSION}`));
    const idxHtml = INDEX_HTML;
    const scriptSrcs = [...idxHtml.matchAll(/<script\s+[^>]*src="([^"]+)"/g)].map(m => m[1]);
    assert.equal(scriptSrcs.length, 3, "index.html must load Tailwind, Chart and one app bundle");
    const shellScripts = sw.added.filter(a => /\.js(\?|$)/.test(a)).sort();
    assert.deepEqual(shellScripts, [...new Set(scriptSrcs)].sort(), "Service worker shell script URLs must match index.html script URLs");
    const bundleSrc = scriptSrcs.find(s => s.includes("app.bundle.js"));
    assert.ok(bundleSrc, "index.html must load the app bundle");
    assert.equal(new URL(bundleSrc, "https://app.example").searchParams.get("v"), SW_VERSION, "bundle version must match the service worker build");
    assert.ok(idxHtml.includes(`navigator.serviceWorker.register("./sw.js?v=${SW_VERSION}")`), "Service worker registration URL must match cache version");
    assert.equal(/<script[^>]+src="[^"]*espn-archive-seed\.js/.test(idxHtml), false, "the archive seed must load off the startup path");
    const externalTags = [...idxHtml.matchAll(/<script\s+([^>]*?)src="([^"]+)"/g)];
    const deferredTags = externalTags.filter(m => /\bdefer\b/.test(m[1])).map(m => m[2]);
    assert.ok(deferredTags.length >= externalTags.length - 1, "startup scripts must be deferred except the blocking Tailwind vendor script");
    assert.equal(deferredTags.includes("./vendor/tailwind-3.4.17.js"), false, "Tailwind must remain blocking for the inline config");
    assert.ok(sw.added.includes("./fonts/PaperMono[wght].woff2"));
    assert.ok(!sw.added.some(u => /PaperMono-(Regular|Medium|SemiBold|Bold|ExtraBold|Light|ExtraLight|Thin)\.woff2/.test(u)), "install must not preload static PaperMono weights");
    assert.ok(sw.added.length < 12, "install must precache the small shell, not every source file");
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

  it("service worker fetch stays network-first and falls back to the installed shell when offline", async () => {
    let networkMode = "ok";
    const sw = loadServiceWorker({
      fetchImpl: async (req) => {
        if (networkMode === "offline") throw new Error("network down");
        if (networkMode === "opaque") return { ok: false, type: "opaque" };
        return { ok: true, type: "basic", body: "fresh", url: req.url };
      }
    });
    const fetchHandler = sw.listeners.get("fetch");
    const url = "https://app.example/app-ui.js";

    // Network success: respond with the fresh response, never clone or cache at runtime.
    const okEv = fetchEvent(url);
    fetchHandler(okEv);
    assert.ok(okEv.responded, "same-origin GET must call respondWith");
    const okRes = await okEv.responded;
    await settle(5);
    assert.equal(okRes.body, "fresh");
    assert.equal(sw.puts.length, 0, "fetch handler must not clone or cache runtime responses");

    // Non-basic response is returned as-is without caching.
    networkMode = "opaque";
    const opaqueEv = fetchEvent(url);
    fetchHandler(opaqueEv);
    const opaqueRes = await opaqueEv.responded;
    await settle(5);
    assert.equal(opaqueRes.type, "opaque");
    assert.equal(sw.puts.length, 0);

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

  it("service worker serves fresh JS and CSS after a new build even when an old version is cached", async () => {
    const sw = loadServiceWorker({
      fetchImpl: async (req) => ({ ok: true, type: "basic", clone: () => ({ cloned: true, url: req.url }), url: req.url })
    });
    const fetchHandler = sw.listeners.get("fetch");
    const cachedOld = { ok: true, fromCache: true, body: "old-js" };

    // The current content-hashed bundle may be served from cache for speed.
    sw.state.cached = cachedOld;
    const currentEv = fetchEvent(`https://app.example/app.bundle.js?v=${SW_VERSION}`);
    fetchHandler(currentEv);
    const currentOut = await currentEv.responded;
    assert.equal(currentOut, cachedOld, "current build bundle can use the cache fast path");
    assert.equal(sw.state.fetchCount, 0);

    // A new build changes the bundle URL version. Even while the old service
    // worker is still active, that URL must go to the network, not the cache.
    sw.state.cached = cachedOld;
    const nextEv = fetchEvent("https://app.example/app.bundle.js?v=next-build");
    fetchHandler(nextEv);
    const nextOut = await nextEv.responded;
    assert.equal(nextOut.ok, true, "new build bundle must be fetched from the network");
    assert.notEqual(nextOut, cachedOld);
    assert.equal(sw.state.fetchCount, 1);

    // Unversioned JS/CSS stay network-first so updates reach users.
    sw.state.cached = cachedOld;
    const cssEv = fetchEvent("https://app.example/styles.css");
    fetchHandler(cssEv);
    const cssOut = await cssEv.responded;
    assert.notEqual(cssOut, cachedOld, "unversioned CSS must not stick to a stale cached copy");
    assert.equal(sw.state.fetchCount, 2);
    sw.state.cached = cachedOld;
    const jsEv = fetchEvent("https://app.example/app-ui.js");
    fetchHandler(jsEv);
    const jsOut = await jsEv.responded;
    assert.notEqual(jsOut, cachedOld, "unversioned JS must not stick to a stale cached copy");
    assert.equal(sw.state.fetchCount, 3);
    // HTML and navigation requests bypass the worker entirely so the browser
    // always fetches fresh markup (and inline CSS) directly from the network.
    const htmlEv = fetchEvent("https://app.example/index.html");
    fetchHandler(htmlEv);
    assert.equal(htmlEv.responded, undefined, "HTML must not be intercepted by the worker");
    const rootEv = fetchEvent("https://app.example/");
    fetchHandler(rootEv);
    assert.equal(rootEv.responded, undefined, "root navigation must not be intercepted");
    const navEv = fetchEvent("https://app.example/dashboard");
    navEv.request.mode = "navigate";
    fetchHandler(navEv);
    assert.equal(navEv.responded, undefined, "navigation mode must not be intercepted");
    assert.equal(sw.state.fetchCount, 3, "HTML bypass must not call the service worker fetch path");
  });

  it("service worker periodicsync posts CLV closing ticks to window clients", async () => {
    const posted = [];
    const sw = loadServiceWorker({ clients: [{ postMessage: (msg) => posted.push(msg) }] });
    const periodic = sw.listeners.get("periodicsync");
    assert.equal(typeof periodic, "function", "sw.js must register periodicsync");
    let waitPromise = null;
    periodic({ tag: "other-tag", waitUntil(p) { waitPromise = p; } });
    assert.equal(waitPromise, null, "Unrelated periodic sync tags must be ignored");
    periodic({ tag: "clv-snapshot-sync", waitUntil(p) { waitPromise = p; } });
    assert.ok(waitPromise, "CLV periodic sync must call waitUntil");
    await waitPromise;
    assert.equal(posted.length, 1);
    assert.equal(posted[0].type, "CLV_CLOSING_SNAPSHOT_TICK");
    assert.ok(Number.isFinite(posted[0].ts));
  });

  it("app-ui-live prioritises games starting within 15 minutes and ignores live/completed games", () => {
    const { loadAppUi } = require("./app-ui-harness");
    const harness = loadAppUi();
    const now = Date.UTC(2026, 11, 15, 12, 0, 0);
    const games = [
      { id: "soon", startTimestamp: now + 10 * 60000, completed: false, statusState: "pre", status: "Scheduled" },
      { id: "later", startTimestamp: now + 20 * 60000, completed: false, statusState: "pre", status: "Scheduled" },
      { id: "live", startTimestamp: now + 5 * 60000, completed: false, statusState: "in", status: "In Progress" },
      { id: "done", startTimestamp: now + 5 * 60000, completed: true, statusState: "post", status: "Final" },
      { id: "past", startTimestamp: now - 60000, completed: false, statusState: "pre", status: "Scheduled" }
    ];
    const live = harness.sandbox.window.AppUiLive.createLiveTools({
      ALL_ESPN_LEAGUES: [], ESPN_SCOREBOARD_LIMIT: 50, autoGradeBetLedger: () => {},
      fetchJsonWithTimeout: async () => ({}), getActiveOddsModalGameId: () => null,
      getIsRefreshing: () => false, isGameLive: (g) => g.statusState === "in",
      logTerminal: () => {}, mapWithConcurrency: async () => {}, openOddsModalForGameId: () => {},
      parseEspnScoreboard: () => [], recordClientOddsSnapshots: () => {}, renderLiveScoresTab: () => {},
      scoresStore: { getScores: () => games }, state: { dataSettings: {}, liveLastUpdated: 0 }
    });
    assert.deepEqual(live.getPriorityClosingGames(games, now).map(g => g.id), ["soon"]);
    assert.deepEqual(live.getPriorityClosingGames(undefined, now).map(g => g.id), ["soon"], "Default scores source must use scoresStore, not state.scores");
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
