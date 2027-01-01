"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const SBR = require("../sbr-odds.js");
const EHO = require("../espn-historical-odds.js");
const { loadAppUi, waitReady, waitFor, dispatch, settle, gameFixture } = require("./app-ui-harness.js");

const NOW = Date.UTC(2026, 11, 17, 18, 0, 0);
const KICKOFF = NOW + 2 * 3600 * 1000;
const QUOTE_MS = NOW - 30 * 1000;

test("SBR canonical book and league names match the spec aliases", () => {
  assert.equal(SBR.canonicalBookName("draftkings (sbr)"), "DraftKings");
  assert.equal(SBR.canonicalBookName("DraftKings (Dataverse)"), "DraftKings");
  assert.equal(SBR.canonicalBookName("fd"), "FanDuel");
  assert.equal(SBR.canonicalBookName("mgm"), "BetMGM");
  assert.equal(SBR.canonicalBookName("czr"), "Caesars");
  assert.equal(SBR.canonicalBookName("William Hill"), "Caesars");
  assert.equal(SBR.canonicalBookName("bet 365"), "Bet 365");
  assert.equal(SBR.canonicalBookName("espnbet"), "ESPN BET");
  assert.equal(SBR.canonicalBookName("pinnacle odds"), "Pinnacle");
  assert.equal(SBR.canonicalBookName("pin"), "Pinnacle");
  assert.equal(SBR.canonicalLeagueKey("England - Premier League", "soccer"), "EPL");
  assert.equal(SBR.canonicalLeagueKey("Italy - Serie A", "soccer"), "SERIE A");
  assert.equal(SBR.canonicalLeagueKey("France - Ligue 1", "soccer"), "LIGUE 1");
  assert.equal(SBR.canonicalLeagueKey("NCAA Women's Basketball", ""), "NCAAW");
  assert.equal(SBR.canonicalLeagueKey("NCAA Men's Basketball", ""), "NCAAB");
  assert.equal(SBR.canonicalLeagueKey("NCAA Football", ""), "NCAAF");
});

test("SBR config strips trailing slashes, migrates bad proxy URLs and rejects non-https hosts", () => {
  const stripped = SBR.normalizeConfig({ sbrProxyUrl: "https://worker.example/sbr/", sbrWorkerUrl: "https://worker.example//", requestTimeoutMs: 2000 });
  assert.equal(stripped.proxyUrl, "https://worker.example/sbr");
  assert.equal(stripped.workerUrl, "https://worker.example");
  assert.equal(stripped.endpoint, SBR.DEFAULT_ENDPOINT);
  const unsafe = SBR.normalizeConfig({ sbrProxyUrl: "http://evil.example/sbr" });
  assert.equal(unsafe.proxyUrl, "", "non-https non-localhost proxy URLs must be rejected");
  const local = SBR.normalizeConfig({ sbrWorkerUrl: "http://localhost:8787/" });
  assert.equal(local.workerUrl, "http://localhost:8787", "localhost http is allowed for local dev");
  const migrated = SBR.normalizeConfig({ sbrProxyUrl: "https://sportsdata-sharp-feed.georginaluna503.workers.dev" });
  assert.equal(migrated.proxyUrl, "https://sportsdata-render-worker.onrender.com/sbr");
  assert.equal(migrated.workerUrl, "https://sportsdata-render-worker.onrender.com");
});

test("SBR book rows keep canonical names and raw provenance", () => {
  const tim = String(QUOTE_MS) + ".000000";
  const lines = [
    { mtid: 83, eid: 9001, boid: 101, paid: 4, sequence: 1, ap: -150, pri: 1.6667, adj: 0, tim },
    { mtid: 83, eid: 9001, boid: 102, paid: 4, sequence: 1, ap: 130, pri: 2.3, adj: 0, tim }
  ];
  const rows = SBR.parseSbrBookRows(lines, {
    bookNames: { 4: "DraftKings (SBR)" },
    optionsByMtid: { 83: { 101: "Boston Celtics", 102: "Los Angeles Lakers" } },
    homeName: "Boston Celtics", awayName: "Los Angeles Lakers", nowMs: NOW
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].providerName, "DraftKings");
  assert.equal(rows[0].bookRaw, "DraftKings (SBR)");
  assert.equal(rows[0].source, "sbr");
});

test("SBR quote freshness blocks future and stale quotes", () => {
  const fresh = SBR.evaluateSbrQuoteFreshness(NOW - 30000, NOW);
  assert.equal(fresh.stale, false);
  assert.equal(fresh.quoteTs, NOW - 30000);
  const future = SBR.evaluateSbrQuoteFreshness(NOW + 6 * 60000, NOW);
  assert.equal(future.stale, true);
  assert.equal(future.future, true);
  const old = SBR.evaluateSbrQuoteFreshness(NOW - 121 * 60000, NOW);
  assert.equal(old.stale, true);
  assert.equal(SBR.evaluateSbrQuoteFreshness("2026-12-17T17:30:00Z", NOW).stale, false, "ISO timestamps must normalize to epoch ms");
});

test("applySbrOddsEvents matches swapped home/away games and inverts lines", () => {
  const game = gameFixture({ startTimestamp: KICKOFF, allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -160, awayMl: 140, spread: -4, overUnder: 223.5, sourceQuoteAt: QUOTE_MS }] });
  const events = [{
    home: "Los Angeles Lakers", away: "Boston Celtics", startMs: KICKOFF, league: "NBA",
    books: [{ providerName: "DraftKings (SBR)", homeMl: -150, awayMl: 130, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -105, overUnder: 224.5, sourceQuoteAt: QUOTE_MS }]
  }];
  const res = SBR.applySbrOddsEvents(events, [game], { aggregateMultiBookProviders: EHO.aggregateMultiBookProviders });
  assert.equal(res.matched, 1);
  assert.equal(res.updated, 1);
  const row = game.allOdds.find(b => b.providerName === "DraftKings" && b.source === "sbr");
  assert.ok(row, "SBR book must be merged under its canonical name");
  assert.equal(row.homeMl, 130, "event away moneyline becomes the game home moneyline");
  assert.equal(row.awayMl, -150);
  assert.equal(row.spread, 4.5, "spread must invert when the event sides are swapped");
  assert.equal(row.homeSpreadOdds, -105);
  assert.equal(row.awaySpreadOdds, -110);
  assert.equal(row.bookRaw, "DraftKings (SBR)");
  assert.equal(row.swappedSide, true);
});

test("buildSbrPropRows marks stale props, canonicalizes leagues and attaches models", () => {
  const game = gameFixture({ league: "NBA", startTimestamp: KICKOFF });
  const raw = [{
    player: "Jayson Tatum", market: "Points", line: 27.5, overOdds: 700, underOdds: null,
    home: "Boston Celtics", away: "Los Angeles Lakers", startMs: KICKOFF, league: "nba",
    eventKey: "evt-1", sourceQuoteAt: NOW + 10 * 60000
  }];
  const models = [{ eventKey: "evt-1", home: "Boston Celtics", away: "Los Angeles Lakers", startMs: KICKOFF, league: "NBA", consensus: 0.61 }];
  const rows = SBR.buildSbrPropRows(raw, [game], { nowMs: NOW, models });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].quoteTs, NOW + 10 * 60000);
  assert.equal(rows[0].staleQuoteBlocked, true, "future quotes must be blocked");
  assert.equal(rows[0].underOdds, null, "one-sided props keep a null side");
  assert.equal(rows[0].league, "NBA");
  assert.equal(rows[0].sbrModel.consensus, 0.61);
});

test("applySbrSnapshot merges odds, props and modeling rows without touching primary quotes", () => {
  const game = gameFixture({ startTimestamp: KICKOFF });
  const snapshot = {
    odds: [{
      home: "Boston Celtics", away: "Los Angeles Lakers", startMs: KICKOFF, league: "NBA",
      books: [{ providerName: "FanDuel", homeMl: -145, awayMl: 125, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -105, overUnder: 224.5 }]
    }],
    props: [{
      player: "Jayson Tatum", market: "Points", line: 27.5, overOdds: -110, underOdds: -110,
      home: "Boston Celtics", away: "Los Angeles Lakers", startMs: KICKOFF, league: "NBA",
      eventKey: "evt-1", sourceQuoteAt: NOW - 30000
    }],
    models: [{ eventKey: "evt-1", home: "Boston Celtics", away: "Los Angeles Lakers", startMs: KICKOFF, league: "NBA", edge: 0.03 }]
  };
  const res = SBR.applySbrSnapshot(snapshot, [game], { nowMs: NOW });
  assert.equal(res.matched, 1);
  assert.equal(res.updated, 1);
  assert.equal(res.props.length, 1);
  assert.equal(res.modelsMatched, 1);
  assert.equal(game.sbrModel.edge, 0.03);
  assert.equal(game.homeMl, -195, "primary ESPN quote must stay intact");
  assert.ok(game.allOdds.some(b => b.providerName === "FanDuel"));
});

test("fetchSbrBundle calls endpoints in parallel, validates envelopes, retries only retryable failures and counts attempts", async () => {
  const store = new Map();
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); }
  };
  const prevReset = SBR.resetWorkerUsage();
  void prevReset;
  SBR.resetWorkerUsage();
  try {
    const calls = [];
    const fetchImpl = async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.endsWith("/v1/sbr/odds")) return { ok: true, status: 200, json: async () => ({ data: [{ id: "ev1" }, null, "bad"] }) };
      if (u.endsWith("/v1/sbr/props")) return { ok: true, status: 200, json: async () => ({ items: [{ id: "pr1" }] }) };
      if (u.endsWith("/v1/sbr/models")) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: false, status: 500, json: async () => ({}) };
    };
    const bundle = await SBR.fetchSbrBundle(
      { enableSbr: true, sbrWorkerUrl: "https://worker.example/", sbrProxyUrl: "https://worker.example/sbr/" },
      { fetch: fetchImpl }
    );
    assert.deepEqual(calls.slice().sort(), [
      "https://worker.example/v1/sbr/models",
      "https://worker.example/v1/sbr/odds",
      "https://worker.example/v1/sbr/props"
    ]);
    assert.ok(calls.every(u => !u.includes("//v1")), "no double slashes in endpoint URLs");
    assert.equal(bundle.status, "Degraded");
    assert.equal(bundle.okCount, 2);
    assert.equal(bundle.counts.odds, 1);
    assert.equal(bundle.counts.props, 1);
    assert.equal(bundle.counts.models, 0);
    assert.equal(bundle.droppedMalformed, 2);
    assert.equal(bundle.endpointStatuses.models.status, 404, "404 must not retry");
    assert.equal(calls.length, 3);
    assert.equal(SBR.getWorkerUsage().used, 3, "each HTTP attempt increments usage");

    // Retry on 503: one retry after 2s, usage counts both attempts.
    const retryCalls = [];
    const retryFetch = async (url) => {
      const u = String(url);
      retryCalls.push(u);
      if (u.endsWith("/v1/sbr/odds")) {
        return retryCalls.filter(x => x.endsWith("/v1/sbr/odds")).length === 1
          ? { ok: false, status: 503, json: async () => ({}) }
          : { ok: true, status: 200, json: async () => ({ odds: [{ id: "ev1" }] }) };
      }
      return { ok: true, status: 200, json: async () => ({ data: [{ id: "ok" }] }) };
    };
    const retried = await SBR.fetchSbrBundle(
      { enableSbr: true, sbrWorkerUrl: "https://worker.example" },
      { fetch: retryFetch }
    );
    assert.equal(retried.status, "Synced");
    assert.equal(retried.endpointStatuses.odds.attempts, 2);
    assert.equal(retried.endpointStatuses.odds.firstStatus, 503);
    assert.equal(retryCalls.filter(x => x.endsWith("/v1/sbr/odds")).length, 2);
  } finally {
    if (prevStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prevStorage;
    SBR.resetWorkerUsage();
  }
});

function makeFakeIdb() {
  const dbs = new Map();
  const indexedDB = {
    open(name, version = 1) {
      const req = { result: null };
      queueMicrotask(() => {
        let db = dbs.get(name);
        const oldVersion = db ? db.version : 0;
        if (!db) {
          db = {
            version: 0,
            stores: new Map(),
            objectStoreNames: { contains: (n) => db.stores.has(n) },
            createObjectStore: (n) => { const s = new Map(); db.stores.set(n, s); return s; },
            transaction: (storeName) => {
              const tx = { oncomplete: null, onerror: null, onabort: null };
              const store = db.stores.get(storeName);
              if (!store) throw new Error(`missing object store ${storeName}`);
              tx.objectStore = () => ({
                get: (k) => { const r = {}; queueMicrotask(() => { r.result = store.get(k); r.onsuccess?.(); }); return r; },
                put: (v, k) => { store.set(k, v); queueMicrotask(() => tx.oncomplete?.()); },
                delete: (k) => { store.delete(k); queueMicrotask(() => tx.oncomplete?.()); }
              });
              return tx;
            }
          };
          dbs.set(name, db);
        }
        req.result = db;
        if (version > oldVersion) {
          db.version = version;
          req.onupgradeneeded?.({ target: req });
        }
        req.onsuccess?.({ target: req });
      });
      return req;
    }
  };
  return indexedDB;
}

test("SBR snapshot store never overwrites non-empty cached rows with an empty failure", async () => {
  const rootDir = path.join(__dirname, "..");
  const storage = new Map();
  const state = {
    scores: [], props: [], betBetterProps: [], futures: [], providers: [],
    pregameSnapshots: {}, marketSteamHistory: {}, betLedger: [], settings: {},
    dataSettings: {}, filters: {}, betBetterFeeds: {}, secretLocks: {}
  };
  const host = {
    getState: () => state, CACHE_KEY: "sbr-test-cache", SPORT_CONFIG: {},
    BETBETTER_BASE: "https://betbetter.world", BETBETTER_LEAGUES: [], BETBETTER_SPORTS: [],
    SHORT_CACHE_TTL_MS: 30000,
    getQE: () => ({ ratingStore: { playerStats: new Map(), injuries: new Map(), lineups: new Map(), teamEfficiency: new Map(), elo: new Map(), glicko2: new Map(), teamStats: new Map(), propTeamSignals: new Map(), spforgeAgg: new Map(), betBetterSrs: new Map(), calibration: { probCal: null, bySport: {}, sigmaBySport: {} }, dcParams: {} }, clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)), clampProb: (v) => Math.min(0.999, Math.max(0.001, Number(v) || 0)), canonicalTeamKey: (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""), canonicalPlayerKey: (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""), normalizePlayerStatKey: (m) => String(m || "").toLowerCase(), rebuildSpforgeAgg: () => {}, parseAmericanOdds: (v, f) => (Number.isFinite(Number(v)) && Number(v) !== 0 ? Number(v) : f), getStatDispersionCV: () => 0.2, noVigTwoWay: () => [null, null], noVigMultiWay: () => [null, null, null], impliedProb: () => null, resetEngine: () => {} }),
    getEHO: () => ({ extractEspnScoreNumber: (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; }, rebuildTeamInjuriesFromStore: () => {} }),
    log: () => {}, renderProviderSyncBadge: () => {}, renderAll: () => {}, setSyncStatus: () => {},
    syncDataSettingsForm: () => {}, initDashboardData: () => {}, resetUiState: () => {}
  };
  const sandbox = {
    console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, Promise, Error,
    isNaN, isFinite, parseFloat, parseInt, setTimeout, clearTimeout, Uint8Array, TextEncoder, TextDecoder,
    atob: globalThis.atob, btoa: globalThis.btoa, crypto: globalThis.crypto,
    performance: { now: () => Date.now() },
    localStorage: { getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null), setItem: (k, v) => storage.set(String(k), String(v)), removeItem: (k) => storage.delete(String(k)) },
    BackupCrypto: require("../backup-crypto.js"),
    indexedDB: makeFakeIdb()
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(rootDir, "data-feeds.js"), "utf8"), sandbox);
  const DF = sandbox.window.DataFeeds;
  DF.configure(host);

  const good = { fetchedAt: NOW, status: "Synced", odds: [{ id: "ev1" }], props: [{ id: "pr1" }], models: [{ id: "mo1" }], counts: { odds: 1, props: 1, models: 1 }, endpointStatuses: { odds: { ok: true, ms: 100 } } };
  const first = await DF.idbWriteSbrSnapshot(good);
  assert.equal(first.written, true);
  const emptyFailure = await DF.idbWriteSbrSnapshot({ fetchedAt: NOW + 1000, status: "Error", odds: [], props: [], models: [], counts: { odds: 0, props: 0, models: 0 }, endpointStatuses: {} });
  assert.equal(emptyFailure.written, false, "empty worker failure must not replace cached rows");
  assert.equal(emptyFailure.kept, true);
  const kept = await DF.idbReadSbrSnapshot();
  assert.equal(kept.status, "Synced");
  assert.equal(kept.counts.odds, 1);
  assert.equal(kept.endpointStatuses.odds.ok, true);
  const cleared = await DF.idbClearSbrSnapshot();
  assert.equal(cleared, true);
  assert.equal(await DF.idbReadSbrSnapshot(), null);
});

test("boot migrates SBR proxy URL, validates stored URLs and auto-enables SBR once", async () => {
  const settingsKey = "apexquant_espn_dashboard_v3__data_settings";
  const harness = loadAppUi({
    storage: {
      [settingsKey]: JSON.stringify({
        enableSbr: false,
        sbrProxyUrl: "https://sportsdata-sharp-feed.georginaluna503.workers.dev",
        sbrWorkerUrl: "http://evil.example",
        sbrEndpoint: "http://bad.example/graphql"
      })
    }
  });
  const { sandbox } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  await waitFor(() => state.dataSettings.sbrProxyUrl === "https://sportsdata-render-worker.onrender.com/sbr", 800);
  assert.equal(state.dataSettings.sbrProxyUrl, "https://sportsdata-render-worker.onrender.com/sbr");
  assert.equal(state.dataSettings.sbrWorkerUrl, "https://sportsdata-render-worker.onrender.com");
  assert.equal(state.dataSettings.sbrEndpoint, "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service");
  assert.equal(state.dataSettings.enableSbr, true, "old implicit-default false migrates to true once");
  assert.equal(harness.storage.getItem("sbr_auto_enable_v2012"), "1");
  const saved = JSON.parse(harness.storage.getItem(settingsKey));
  assert.equal(saved.sbrProxyUrl, "https://sportsdata-render-worker.onrender.com/sbr", "migration must persist");
  assert.equal(saved.enableSbr, true);
});

test("Providers tab shows per-endpoint SBR badges, counts, cached age and real state", async () => {
  const harness = loadAppUi();
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.dataSettings.enableSbr = true;
  state.dataSettings.sbrProxyToken = "";
  state.syncHealth = {
    ...(state.syncHealth || {}),
    sbrSyncedAt: Date.now() - 14 * 60000,
    sbrResult: {
      status: "Degraded", matched: 30,
      counts: { odds: 412, props: 96, models: 28, droppedMalformed: 2 },
      endpointStatuses: {
        odds: { ok: true, ms: 412 },
        props: { ok: false, status: 503, timeout: false },
        models: { ok: true, ms: 28 }
      },
      fetchedAt: Date.now() - 14 * 60000,
      cached: true
    }
  };
  state.sbrSnapshot = { fetchedAt: Date.now() - 14 * 60000, status: "Degraded", counts: state.syncHealth.sbrResult.counts, endpointStatuses: state.syncHealth.sbrResult.endpointStatuses, cached: true };
  state.providerSync.sbrWorker = { status: "warn", detail: "Degraded" };
  sandbox.window.AppRenderers.renderDataSourcesTab();
  const grid = getEl("dataSourcesStatusGrid").innerHTML;
  assert.match(grid, /SportsbookReview GraphQL \(SBR\)/);
  assert.match(grid, /Degraded · odds: OK\/412ms · props: 503 · models: OK\/28ms/);
  assert.match(grid, /cached 14m ago/);
  assert.match(grid, /matched 30 · odds 412 · props 96 · models 28 · dropped 2/);
  assert.match(grid, /SBR Worker \/ Proxy/);
  assert.match(grid, /worker calls used today/);
  const body = getEl("syncStatusPanelBody").innerHTML;
  const row = body.match(/Sportsbook Review \(SBR\) Odds<\/td>[\s\S]*?<\/tr>/);
  assert.ok(row, "SBR data source row must render");
  assert.match(row[0], /Degraded \(14m ago\) · matched 30 · odds 412 · props 96 · models 28 · dropped 2/);
  assert.match(row[0], /Needs attention/);
});

test("Sync SBR Now tries the public Render worker first and skips the passphrase prompt on success", async () => {
  const bundle = {
    startedAt: Date.now(), fetchedAt: Date.now(), status: "Synced", okCount: 3, timingMs: 840,
    odds: [{
      home: "Boston Celtics", away: "Los Angeles Lakers", startMs: NOW + 3600000, league: "NBA",
      books: [{ providerName: "DraftKings", homeMl: -150, awayMl: 130, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -105, overUnder: 224.5 }]
    }],
    props: [{
      player: "Jayson Tatum", market: "Points", line: 27.5, overOdds: -110, underOdds: -110,
      home: "Boston Celtics", away: "Los Angeles Lakers", startMs: NOW + 3600000, league: "NBA",
      eventKey: "evt-1", sourceQuoteAt: Date.now() - 30000
    }],
    models: [{ eventKey: "evt-1", home: "Boston Celtics", away: "Los Angeles Lakers", startMs: NOW + 3600000, league: "NBA", consensus: 0.61 }],
    counts: { odds: 412, props: 96, models: 28, droppedMalformed: 2 },
    endpointStatuses: { odds: { ok: true, ms: 412 }, props: { ok: true, ms: 96 }, models: { ok: true, ms: 28 } }
  };
  let bundleCalls = 0;
  let enrichCalls = 0;
  const harness = loadAppUi({
    beforeAppUi(sandbox) {
      const real = sandbox.window.SbrOdds;
      sandbox.window.SbrOdds = {
        ...real,
        fetchSbrBundle: async () => { bundleCalls += 1; return bundle; },
        enrichGamesWithSbrOdds: async () => { enrichCalls += 1; return { ok: false, error: "should not be called" }; }
      };
    }
  });
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.dataSettings.enableSbr = true;
  state.dataSettings.sbrProxyToken = "";
  state.dataSettings.sbrWorkerUrl = "https://sportsdata-render-worker.onrender.com";
  state.dataSettings.sbrProxyUrl = "https://sportsdata-render-worker.onrender.com/sbr";
  state.scores = [{
    id: "g1", sport: "basketball", league: "NBA", home: "BOS", homeFull: "Boston Celtics",
    away: "LAL", awayFull: "Los Angeles Lakers", startTimestamp: NOW + 3600000, completed: false,
    allOdds: [], homeMl: -160, awayMl: 140, spread: -4, overUnder: 223.5
  }];
  bundle.odds[0].startMs = NOW + 3600000;
  bundle.props[0].startMs = NOW + 3600000;
  dispatch(getEl("btnSyncSbr"), "click");
  await waitFor(() => /Synced 412 odds, 96 props, 28 models in 840 ms/.test(getEl("sbrSyncFeedback").textContent), 1000);
  await settle(20);
  assert.equal(getEl("sbrPassModal").classList.contains("flex"), false, "public success must not open the passphrase prompt");
  assert.equal(state.dataSettings.sbrProxyToken, "", "public success must not store or request a passphrase");
  assert.ok(bundleCalls >= 1);
  void enrichCalls;
  assert.match(getEl("sbrSyncFeedback").textContent, /odds: OK\/412ms · props: OK\/96ms · models: OK\/28ms/);
  assert.equal(state.providerSync.sbrWorker.status, "ok");
  assert.match(state.providerSync.sbrWorker.detail, /Synced · matched 1 · odds 412 · props 96 · models 28 · dropped 2/);
  assert.equal(state.syncHealth.sbrResult.status, "Synced");
  assert.equal(state.syncHealth.sbrResult.counts.props, 96);
  assert.ok(state.scores[0].allOdds.some(b => b.providerName === "DraftKings"), "bundle odds must merge into games");
  assert.ok(state.props.some(p => p && String(p.id || "").startsWith("sbr:")), "bundle props must merge into props");
  assert.ok(state.scores[0].sbrModel && state.scores[0].sbrModel.consensus === 0.61, "models attach as sbrModel");
});

test("settings save rejects non-https SBR URLs and strips trailing slashes", async () => {
  const harness = loadAppUi();
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.dataSettings.sbrProxyUrl = "https://keep.example/sbr";
  getEl("dsSbrProxyUrl").value = "http://evil.example/sbr";
  dispatch(getEl("btnSaveDataSettings"), "click");
  await settle(20);
  assert.match(getEl("dsSettingsFeedback").textContent, /must use https:\/\//);
  assert.equal(state.dataSettings.sbrProxyUrl, "https://keep.example/sbr", "invalid URL must not be saved");
  getEl("dsSbrProxyUrl").value = "https://worker.example/sbr/";
  getEl("dsSbrWorkerUrl").value = "https://worker.example/";
  getEl("dsSbrEndpoint").value = "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service/";
  dispatch(getEl("btnSaveDataSettings"), "click");
  await settle(30);
  assert.equal(state.dataSettings.sbrProxyUrl, "https://worker.example/sbr");
  assert.equal(state.dataSettings.sbrWorkerUrl, "https://worker.example");
  assert.equal(state.dataSettings.sbrEndpoint, "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service");
});

test("odds provider filter lists canonical SBR books once and hides SBR Pinnacle with hidePinnacle", async () => {
  const harness = loadAppUi();
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.scores = [gameFixture({
    startTimestamp: Date.now() + 3600000,
    allOdds: [
      { providerName: "ESPN BET", homeMl: -160, awayMl: 140, spread: -4, overUnder: 223.5 },
      { providerName: "FanDuel", homeMl: -155, awayMl: 135, spread: -4.5, overUnder: 224.5 },
      { providerName: "Caesars", homeMl: -150, awayMl: 130, spread: -4.5, overUnder: 224.5 },
      { providerName: "Bet 365", homeMl: -150, awayMl: 130, spread: -4.5, overUnder: 224.5 },
      { providerName: "Pinnacle", homeMl: -145, awayMl: 125, spread: -5, overUnder: 223.5, source: "sbr" }
    ]
  })];
  state.sportCat = "all";
  state.leagueFilter = "ALL";
  state.filters.oddsLeague = "ALL";
  state.hidePinnacleOdds = false;
  sandbox.window.AppRenderers.renderFuturesTab();
  const html = getEl("filterOddsProvider").innerHTML;
  for (const name of ["ESPN BET", "FanDuel", "BetMGM", "Caesars", "Bet 365", "DraftKings", "Pinnacle Odds"]) {
    if (name === "BetMGM" || name === "DraftKings") continue;
    assert.ok(html.includes(name), `provider filter must include ${name}`);
  }
  assert.equal(html.includes(">Pinnacle<"), false, "Pinnacle must not appear twice");
  state.hidePinnacleOdds = true;
  sandbox.window.AppRenderers.renderFuturesTab();
  const hiddenHtml = getEl("filterOddsProvider").innerHTML;
  assert.equal(/Pinnacle/.test(hiddenHtml), false, "hidden Pinnacle must remove SBR Pinnacle quotes from the filter");
});
