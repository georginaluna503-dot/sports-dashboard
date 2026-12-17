"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function makeFakeIndexedDB() {
  const dbs = new Map();
  function makeStore(name, opts) {
    const data = new Map();
    const store = {
      name,
      keyPath: opts && opts.keyPath ? opts.keyPath : null,
      data,
      createIndex(idxName, keyPath) {
        return {
          name: idxName,
          keyPath,
          getAll(value) {
            const req = { result: [] };
            queueMicrotask(() => {
              req.result = [...data.values()].filter(row => {
                const key = Array.isArray(keyPath) ? keyPath.map(k => row[k]) : row[keyPath];
                return Array.isArray(value) ? JSON.stringify(key) === JSON.stringify(value) : key === value;
              });
              req.onsuccess?.();
            });
            return req;
          }
        };
      },
      put(value, key) {
        const k = key !== undefined ? key : (store.keyPath ? value[store.keyPath] : undefined);
        data.set(k, JSON.parse(JSON.stringify(value)));
      },
      get(key) { return data.get(key); },
      getAll() { return [...data.values()]; },
      delete(key) { data.delete(key); },
      clear() { data.clear(); }
    };
    return store;
  }
  function wrapStore(store, tx) {
    const done = () => queueMicrotask(() => tx.oncomplete?.());
    return {
      put(value, key) { store.put(value, key); done(); return {}; },
      get(key) {
        const req = { result: undefined };
        queueMicrotask(() => { req.result = store.get(key); req.onsuccess?.(); done(); });
        return req;
      },
      getAll() {
        const req = { result: [] };
        queueMicrotask(() => { req.result = store.getAll(); req.onsuccess?.(); done(); });
        return req;
      },
      delete(key) { store.delete(key); done(); return {}; },
      clear() { store.clear(); done(); return {}; }
    };
  }
  const indexedDB = {
    open(name, version = 1) {
      const req = { result: null };
      queueMicrotask(() => {
        let db = dbs.get(name);
        const oldVersion = db ? db.version : 0;
        if (!db) {
          db = {
            name,
            version: 0,
            stores: new Map(),
            objectStoreNames: { contains: (n) => db.stores.has(n) },
            createObjectStore: (n, opts) => {
              const s = makeStore(n, opts);
              db.stores.set(n, s);
              return s;
            },
            transaction: (names) => {
              const tx = { oncomplete: null, onerror: null, onabort: null };
              tx.objectStore = (n) => {
                const s = db.stores.get(n);
                if (!s) throw new Error(`missing object store ${n}`);
                return wrapStore(s, tx);
              };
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
  return {
    indexedDB,
    getStoreNames(name) {
      const db = dbs.get(name);
      return db ? [...db.stores.keys()] : [];
    },
    getRows(name, storeName) {
      const db = dbs.get(name);
      const store = db && db.stores.get(storeName);
      return store ? [...store.data.values()] : [];
    }
  };
}

function loadDataFeeds({ indexedDB, state: customState = {} } = {}) {
  const state = {
    scores: [], props: [], betBetterProps: [], futures: [], providers: [],
    pregameSnapshots: {}, marketSteamHistory: {}, betLedger: [],
    settings: {}, dataSettings: {}, filters: {}, betBetterFeeds: {},
    ...customState
  };
  const host = {
    getState: () => state,
    CACHE_KEY: "test-cache",
    SPORT_CONFIG: {},
    BETBETTER_BASE: "https://betbetter.world",
    BETBETTER_LEAGUES: [],
    BETBETTER_SPORTS: [],
    SHORT_CACHE_TTL_MS: 30000,
    getQE: () => ({
      ratingStore: {
        playerStats: new Map(), injuries: new Map(), lineups: new Map(), teamEfficiency: new Map(),
        elo: new Map(), glicko2: new Map(), teamStats: new Map(), propTeamSignals: new Map(),
        spforgeAgg: new Map(), betBetterSrs: new Map(),
        calibration: { probCal: null, bySport: {}, sigmaBySport: {} }, dcParams: {}
      },
      clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
      clampProb: (v) => Math.min(0.999, Math.max(0.001, Number(v) || 0)),
      canonicalTeamKey: (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""),
      canonicalPlayerKey: (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""),
      normalizePlayerStatKey: (m) => String(m || "").toLowerCase(),
      rebuildSpforgeAgg: () => {},
      parseAmericanOdds: (v, fallback) => {
        const n = Number(v);
        return Number.isFinite(n) && n !== 0 ? n : fallback;
      },
      getStatDispersionCV: () => 0.2,
      noVigTwoWay: () => [null, null],
      noVigMultiWay: () => [null, null, null],
      impliedProb: () => null,
      resetEngine: () => {}
    }),
    getEHO: () => ({ extractEspnScoreNumber: (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; }, rebuildTeamInjuriesFromStore: () => {} }),
    log: () => {},
    renderProviderSyncBadge: () => {},
    renderAll: () => {},
    setSyncStatus: () => {},
    syncDataSettingsForm: () => {},
    initDashboardData: () => {},
    resetUiState: () => {}
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, setTimeout, clearTimeout, Promise,
    performance: { now: () => Date.now() },
    indexedDB
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sandbox);
  const DF = sandbox.window.DataFeeds;
  DF.configure(host);
  return { DF, state, sandbox };
}

function eventFixture(overrides = {}) {
  const t0 = 1797000000000;
  return {
    id: "evt-clv-1",
    sport: "basketball",
    league: "NBA",
    awayFull: "Los Angeles Lakers",
    homeFull: "Boston Celtics",
    startTimestamp: t0 + 3600000,
    statusState: "pre",
    status: "Scheduled",
    completed: false,
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -3.5, overUnder: 224.5, sourceQuoteAt: t0 - 1000 },
      { providerId: "42", providerName: "Book B", homeMl: -145, awayMl: 125, spread: -3, overUnder: 225.5, sourceQuoteAt: t0 - 1000 }
    ],
    ...overrides
  };
}

test("archives per-provider pregame ticks and frozen closing lines without truncation", async () => {
  const fake = makeFakeIndexedDB();
  const { DF } = loadDataFeeds({ indexedDB: fake.indexedDB });
  const t0 = 1797000000000;
  const event = eventFixture();

  await DF.recordPointInTimeOddsSnapshot(event, t0);
  await DF.flushClvArchive();
  let rows = await DF.getClvArchiveRows({ eventId: "evt-clv-1" });
  assert.equal(rows.length, 2, "one tick per provider");
  assert.deepEqual(rows.map(r => r.providerId).sort(), ["42", "58"]);
  assert.ok(rows.every(r => r.kind === "tick" && r.frozen === false && r.capturedAtMs === t0));
  assert.equal(rows.find(r => r.providerId === "58").homeMl, -150);
  assert.equal(rows.find(r => r.providerId === "42").total, 225.5);

  // Same timestamp is idempotent.
  await DF.recordPointInTimeOddsSnapshot(event, t0);
  await DF.flushClvArchive();
  rows = await DF.getClvArchiveRows({ eventId: "evt-clv-1" });
  assert.equal(rows.length, 2, "duplicate event/provider/timestamp must not append twice");

  // A second pregame tick appends two more rows.
  const moved = eventFixture({
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -165, awayMl: 140, spread: -4, overUnder: 223.5 },
      { providerId: "42", providerName: "Book B", homeMl: -160, awayMl: 135, spread: -3.5, overUnder: 224.5 }
    ]
  });
  await DF.recordPointInTimeOddsSnapshot(moved, t0 + 600000);
  await DF.flushClvArchive();
  rows = await DF.getClvArchiveRows({ eventId: "evt-clv-1" });
  assert.equal(rows.length, 4);

  // Frozen closing line is stored separately with explicit close values.
  const closeEvent = eventFixture({
    statusState: "in", status: "In Progress",
    closeHomeMl: -180, closeAwayMl: 155, closeSpread: -4.5, closeTotal: 221.5
  });
  await DF.recordPointInTimeOddsSnapshot(closeEvent, t0 + 7200000, { frozen: true, source: "ESPN Live Poll" });
  await DF.flushClvArchive();
  rows = await DF.getClvArchiveRows({ eventId: "evt-clv-1" });
  const closes = rows.filter(r => r.kind === "close");
  assert.equal(closes.length, 2);
  assert.ok(closes.every(r => r.frozen === true && r.source === "ESPN Live Poll"));
  assert.equal(closes.find(r => r.providerId === "58").homeMl, -180);
  assert.equal(closes.find(r => r.providerId === "42").spread, -4.5);

  // The durable archive keeps every tick; it is not capped at 40 like snap.ticks.
  for (let i = 1; i <= 45; i++) {
    await DF.recordPointInTimeOddsSnapshot(eventFixture({
      allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -150 - i, awayMl: 130 + i, spread: -3.5, overUnder: 224.5 }]
    }), t0 + i * 60000);
  }
  await DF.flushClvArchive();
  const many = await DF.getClvArchiveRows({ eventId: "evt-clv-1", providerId: "58", kind: "tick" });
  assert.ok(many.length >= 45, `expected all ticks to survive, got ${many.length}`);
  assert.ok(fake.getStoreNames("sports_dashboard_pit_v1").includes("clv_archive"));
  assert.ok(fake.getStoreNames("sports_dashboard_pit_v1").includes("odds_snapshots"));
  assert.ok(fake.getStoreNames("sports_dashboard_pit_v1").includes("summary_metrics"));
});

test("recordClientOddsSnapshots archives pregame ticks and a frozen close", async () => {
  const fake = makeFakeIndexedDB();
  const { DF } = loadDataFeeds({ indexedDB: fake.indexedDB });
  const t0 = 1797000000000;
  const kickoff = t0 + 3600000;
  const game = {
    id: "client-clv-1", sport: "basketball", league: "NBA",
    away: "LAL", home: "BOS", awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics",
    startTimestamp: kickoff, statusState: "pre", status: "Scheduled", completed: false,
    homeMl: -150, awayMl: 130, homeSpread: -3.5, overUnder: 224.5,
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -3.5, overUnder: 224.5 },
      { providerId: "42", providerName: "Book B", homeMl: -145, awayMl: 125, spread: -3, overUnder: 225.5 }
    ]
  };
  DF.recordClientOddsSnapshots([game], t0);
  await DF.flushClvArchive();
  let rows = await DF.getClvArchiveRows({ eventId: "client-clv-1" });
  assert.equal(rows.filter(r => r.kind === "tick").length, 2);

  DF.recordClientOddsSnapshots([{
    ...game, statusState: "in", status: "In Progress",
    homeMl: -180, awayMl: 155, homeSpread: -4.5, overUnder: 221.5,
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -180, awayMl: 155, spread: -4.5, overUnder: 221.5 },
      { providerId: "42", providerName: "Book B", homeMl: -175, awayMl: 150, spread: -4, overUnder: 222.5 }
    ]
  }], kickoff + 60000);
  await DF.flushClvArchive();
  rows = await DF.getClvArchiveRows({ eventId: "client-clv-1" });
  const closes = rows.filter(r => r.kind === "close");
  assert.equal(closes.length, 2);
  assert.ok(closes.every(r => r.frozen === true));
  assert.equal(closes.find(r => r.providerId === "58").homeMl, -180);
});

test("JSON and NDJSON export/import round-trip the durable archive", async () => {
  const fake = makeFakeIndexedDB();
  const { DF } = loadDataFeeds({ indexedDB: fake.indexedDB });
  const t0 = 1797000000000;
  await DF.recordPointInTimeOddsSnapshot(eventFixture(), t0);
  await DF.recordPointInTimeOddsSnapshot(eventFixture({
    id: "evt-clv-2", sport: "football", league: "NFL",
    allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -120, awayMl: 100, spread: -1.5, overUnder: 47.5 }]
  }), t0 + 1000);
  await DF.flushClvArchive();
  const original = await DF.getClvArchiveRows();
  assert.equal(original.length, 3);

  const json = await DF.exportClvArchive("json");
  const parsed = JSON.parse(json);
  assert.equal(parsed.length, 3);
  const ndjson = await DF.exportClvArchive("ndjson");
  const lines = ndjson.trim().split("\n").map(l => JSON.parse(l));
  assert.equal(lines.length, 3);

  const fake2 = makeFakeIndexedDB();
  const { DF: DF2 } = loadDataFeeds({ indexedDB: fake2.indexedDB });
  const importedJson = await DF2.importClvArchive(json);
  assert.equal(importedJson.imported, 3);
  assert.equal(importedJson.skipped, 0);
  assert.equal(importedJson.total, 3);
  const rowsJson = await DF2.getClvArchiveRows();
  assert.equal(rowsJson.length, 3);
  assert.deepEqual(rowsJson.map(r => r.archiveId).sort(), original.map(r => r.archiveId).sort());

  const fake3 = makeFakeIndexedDB();
  const { DF: DF3 } = loadDataFeeds({ indexedDB: fake3.indexedDB });
  const importedNdjson = await DF3.importClvArchive(ndjson);
  assert.equal(importedNdjson.imported, 3);
  assert.equal(importedNdjson.skipped, 0);
  assert.equal(importedNdjson.total, 3);
  const rowsNdjson = await DF3.getClvArchiveRows();
  assert.equal(rowsNdjson.length, 3);
  assert.equal(rowsNdjson.find(r => r.eventId === "evt-clv-2").providerId, "58");

  const mixed = await DF3.importClvArchive("not-json\n" + JSON.stringify({
    eventId: "evt-clv-3", providerId: "58", capturedAtMs: t0 + 5000, kind: "tick", homeMl: -110, awayMl: -110
  }));
  assert.equal(mixed.imported, 1);
  assert.equal(mixed.skipped, 1);
  assert.equal((await DF3.getClvArchiveRows({ eventId: "evt-clv-3" })).length, 1);
});

test("memory fallback keeps archive rows when IndexedDB is unavailable", async () => {
  const { DF } = loadDataFeeds({ indexedDB: undefined });
  const t0 = 1797000000000;
  await DF.recordPointInTimeOddsSnapshot(eventFixture(), t0);
  await DF.flushClvArchive();
  const rows = await DF.getClvArchiveRows({ eventId: "evt-clv-1" });
  assert.equal(rows.length, 2);
  const exported = await DF.exportClvArchive("json");
  assert.equal(JSON.parse(exported).length, 2);
});
