"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const BC = require("../backup-crypto.js");
const { encryptLegacySecretV1 } = require("./legacy-secret-fixture.js");

const root = path.join(__dirname, "..");

function createFakeIndexedDB() {
  const dbs = new Map();
  let upgradeCalls = 0;
  function makeDb(name) {
    const rec = dbs.get(name);
    return {
      objectStoreNames: { contains: (storeName) => rec.stores.has(storeName) },
      createObjectStore: (storeName) => { rec.stores.set(storeName, new Map()); return {}; },
      transaction: (storeName) => {
        const tx = { oncomplete: null, onerror: null, onabort: null };
        const data = rec.stores.get(storeName);
        return {
          get oncomplete() { return tx.oncomplete; },
          set oncomplete(fn) { tx.oncomplete = fn; },
          get onerror() { return tx.onerror; },
          set onerror(fn) { tx.onerror = fn; },
          get onabort() { return tx.onabort; },
          set onabort(fn) { tx.onabort = fn; },
          objectStore: () => ({
            get: (key) => {
              const req = {};
              setTimeout(() => { req.result = data.get(key); if (req.onsuccess) req.onsuccess(); }, 0);
              return req;
            },
            put: (value, key) => {
              data.set(key, value);
              setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 0);
              return {};
            }
          })
        };
      }
    };
  }
  return {
    open(name) {
      const req = {};
      setTimeout(() => {
        let rec = dbs.get(name);
        const isNew = !rec;
        if (!rec) {
          rec = { stores: new Map() };
          dbs.set(name, rec);
          upgradeCalls += 1;
        }
        req.result = makeDb(name);
        if (isNew && typeof req.onupgradeneeded === "function") req.onupgradeneeded();
        if (typeof req.onsuccess === "function") req.onsuccess();
      }, 0);
      return req;
    },
    inspect(name, storeName) { return dbs.get(name)?.stores.get(storeName); },
    get upgradeCalls() { return upgradeCalls; }
  };
}

function loadDataFeeds({ storage = new Map(), state: customState = {}, fakeIDB }) {
  const localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: (k) => { storage.delete(String(k)); }
  };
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
    getQE: () => ({ clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)), clampProb: (v) => v }),
    getEHO: () => ({}),
    log: () => {},
    renderProviderSyncBadge: () => {},
    renderAll: () => {},
    setSyncStatus: () => {},
    syncDataSettingsForm: () => {},
    initDashboardData: () => {},
    resetUiState: () => {}
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, Error,
    isNaN, isFinite, parseFloat, parseInt, setTimeout, clearTimeout, Promise,
    Uint8Array, TextEncoder, TextDecoder, atob: globalThis.atob, btoa: globalThis.btoa,
    crypto: globalThis.crypto,
    performance: { now: () => Date.now() },
    localStorage,
    BackupCrypto: BC,
    indexedDB: fakeIDB
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sandbox);
  const DF = sandbox.window.DataFeeds;
  DF.configure(host);
  return { DF, state, storage, sandbox };
}

test("loadDataCache prefers the newer durable ledger mirror over the cached ledger", () => {
  const storage = new Map();
  storage.set("test-cache", JSON.stringify({
    savedAt: 1,
    scores: [{ id: "g" }],
    betLedger: [
      { id: "bet-1", stake: 10, status: "pending" },
      { id: "bet-2", stake: 20, status: "pending" }
    ]
  }));
  storage.set("sports-dashboard-ledger-v1", JSON.stringify([
    { id: "bet-1", stake: 10, status: "won" },
    { id: "bet-3", stake: 30, status: "pending" }
  ]));
  const { DF, state } = loadDataFeeds({ storage });
  assert.equal(DF.loadDataCache(), true);
  assert.deepEqual(state.betLedger.map((b) => b.id), ["bet-1", "bet-3"]);
  assert.equal(state.betLedger.find((b) => b.id === "bet-1").status, "won", "durable mirror must replace the stale cached ledger");
});

test("loadDataCache falls back to the cached ledger when no durable mirror exists", () => {
  const storage = new Map();
  storage.set("test-cache", JSON.stringify({
    savedAt: 1,
    scores: [{ id: "g" }],
    betLedger: [{ id: "cached-1", stake: 10, status: "pending" }]
  }));
  const { DF, state } = loadDataFeeds({ storage });
  assert.equal(DF.loadDataCache(), true);
  assert.deepEqual(state.betLedger.map((b) => b.id), ["cached-1"]);
  assert.equal(DF.loadDurableLedger(), null);
});

test("browser tokens use a non-extractable IndexedDB key with v2 AES-GCM envelopes", async () => {
  const fakeIDB = createFakeIndexedDB();
  const storage = new Map();
  const first = loadDataFeeds({ storage, fakeIDB, state: { dataSettings: { sbrProxyToken: "tok-1" } } });
  await first.DF.persistSecureSecrets();
  const secretKey = first.DF.getSecretStorageKey("sbrProxyToken");
  const raw1 = storage.get(secretKey);
  const env1 = JSON.parse(raw1);
  assert.equal(env1.format, "sports-dashboard-secret-v2");
  assert.equal(env1.version, 2);
  assert.equal(env1.scheme, "indexeddb-key");
  assert.equal(env1.cipher, "AES-GCM-256");
  assert.equal(env1.kdf, undefined);
  assert.equal(env1.salt, undefined);
  assert.equal(env1.iterations, undefined);
  assert.equal(raw1.includes("tok-1"), false);
  const keyMap = fakeIDB.inspect("SportsAnalyticsSecretsDB", "secretKeys");
  const storedKey = keyMap.get("browser_token_key_v2");
  assert.equal(storedKey.type, "secret");
  assert.equal(storedKey.extractable, false, "the browser token key must not be extractable");
  assert.equal(storedKey.algorithm.name, "AES-GCM");
  assert.equal(storedKey.algorithm.length, 256);
  assert.equal(storage.has("apexquant_browser_secret_key_v2"), false, "no local key material is used when IndexedDB works");

  // A fresh page load decrypts with the stored CryptoKey.
  const second = loadDataFeeds({ storage, fakeIDB });
  await second.DF.hydrateSecureSecrets();
  assert.equal(second.state.dataSettings.sbrProxyToken, "tok-1");

  // A new write uses a fresh IV and ciphertext.
  second.state.dataSettings.sbrProxyToken = "tok-2";
  await second.DF.persistSecureSecrets();
  const env2 = JSON.parse(storage.get(secretKey));
  assert.equal(env2.scheme, "indexeddb-key");
  assert.notEqual(env2.iv, env1.iv);
  assert.notEqual(env2.ciphertext, env1.ciphertext);
  assert.equal(storage.get(secretKey).includes("tok-2"), false);
  assert.equal(fakeIDB.upgradeCalls, 1, "the secret key database is created once");
});

test("v2 envelopes are bound to their token field and fail closed when moved", async () => {
  const fakeIDB = createFakeIndexedDB();
  const storage = new Map();
  const first = loadDataFeeds({ storage, fakeIDB, state: { dataSettings: { sbrProxyToken: "tok-sbr" } } });
  await first.DF.persistSecureSecrets();
  const sbrRaw = storage.get(first.DF.getSecretStorageKey("sbrProxyToken"));
  const dvKey = first.DF.getSecretStorageKey("sportsdataverseToken");
  storage.set(dvKey, sbrRaw);

  const second = loadDataFeeds({ storage, fakeIDB });
  await second.DF.hydrateSecureSecrets();
  assert.equal(second.state.dataSettings.sbrProxyToken, "tok-sbr");
  assert.equal(String(second.state.dataSettings.sportsdataverseToken || ""), "", "a copied envelope must not decrypt for another token field");
  assert.equal(storage.get(dvKey), sbrRaw, "a failed envelope stays intact until the user enters a replacement");
});

test("legacy v1 tokens are locked without the old passphrase and replaced by a re-entered token", async () => {
  const source = fs.readFileSync(path.join(root, "data-feeds.js"), "utf8");
  assert.equal(source.includes("Sportsbook_Review"), false, "the app must not contain the old fixed passphrase");
  assert.equal(source.includes("LEGACY_V1_PASSPHRASE"), false);
  assert.equal(source.includes("secret-v1"), false, "data-feeds must not decrypt old v1 token envelopes");
  const fakeIDB = createFakeIndexedDB();
  const storage = new Map();
  const loader = loadDataFeeds({ storage, fakeIDB });
  const secretKey = loader.DF.getSecretStorageKey("sbrProxyToken");
  const legacy = await encryptLegacySecretV1("old-token");
  storage.set(secretKey, JSON.stringify(legacy));

  const first = loadDataFeeds({ storage, fakeIDB });
  await first.DF.hydrateSecureSecrets();
  assert.equal(String(first.state.dataSettings.sbrProxyToken || ""), "", "an old-format token must not load as a secret value");
  assert.equal(first.state.secretLocks.sbrProxyToken.locked, true);
  assert.equal(first.state.secretLocks.sbrProxyToken.reason, "old-format");
  assert.equal(storage.get(secretKey), JSON.stringify(legacy), "the old envelope stays intact until the user enters a replacement");

  // If replacement encryption fails, the lock and old ciphertext must stay intact.
  const realCrypto = first.sandbox.crypto;
  first.sandbox.crypto = null;
  first.state.dataSettings.sbrProxyToken = "new-token";
  await first.DF.persistSecureSecrets({ unlockTyped: true });
  assert.equal(first.state.secretLocks.sbrProxyToken.locked, true, "a failed replacement encryption must keep the lock");

  assert.equal(storage.get(secretKey), JSON.stringify(legacy), "a failed replacement encryption must keep the old envelope");
  first.sandbox.crypto = realCrypto;
  const realSetItem = first.sandbox.localStorage.setItem;
  first.sandbox.localStorage.setItem = (k, v) => { if (String(k).includes("__secret_")) throw new Error("quota full"); realSetItem(k, v); };
  const writeResult = await first.DF.persistSecureSecrets({ unlockTyped: true });
  assert.equal(writeResult, false, "a storage write failure must report failure");
  assert.equal(first.state.secretLocks.sbrProxyToken.locked, true, "a storage write failure must keep the lock");
  assert.equal(storage.get(secretKey), JSON.stringify(legacy), "a storage write failure must keep the old envelope");
  first.sandbox.localStorage.setItem = realSetItem;
  const retryResult = await first.DF.persistSecureSecrets({ unlockTyped: true });
  assert.equal(retryResult, true);
  const replaced = JSON.parse(storage.get(secretKey));
  assert.equal(replaced.format, "sports-dashboard-secret-v2");
  assert.equal(replaced.scheme, "indexeddb-key");
  assert.equal(storage.get(secretKey).includes("new-token"), false);
  assert.equal(first.state.secretLocks.sbrProxyToken, undefined, "a typed token must clear the lock");

  const second = loadDataFeeds({ storage, fakeIDB });
  await second.DF.hydrateSecureSecrets();
  assert.equal(second.state.dataSettings.sbrProxyToken, "new-token");
  assert.equal(second.state.secretLocks.sbrProxyToken, undefined);
});
