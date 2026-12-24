/* ═══════════════════════════════════════════════════════════════════════
 * odds-archive-store.js — IndexedDB + Memory Record Store (UMD)
 *
 * Developer Notes:
 * - Owns only raw record persistence: an in-memory fallback ring (for tests
 *   and private mode) plus a queued IndexedDB writer.
 * - No summary, no meta, no DOM. odds-archive.js coordinates state.
 * ═══════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OddsArchiveStore = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const DB_NAME = "sports_dashboard_odds_archive_v1";
  const DB_VERSION = 1;
  const STORE = "quote_records";
  const MEMORY_LIMIT = 20000;

  function createStore(options = {}) {
    const dbName = options.dbName || DB_NAME;
    const dbVersion = options.dbVersion || DB_VERSION;
    const storeName = options.storeName || STORE;
    const memoryLimit = Math.max(1, Number(options.memoryLimit) || MEMORY_LIMIT);
    let memory = [];
    let memoryIds = new Set();
    let dbConn = null;
    let dbPromise = null;
    let writeChain = Promise.resolve();

    function hasIndexedDb() { return typeof indexedDB !== "undefined" && Boolean(indexedDB); }

    function openDb() {
      if (dbConn) return Promise.resolve(dbConn);
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve) => {
        if (!hasIndexedDb()) { resolve(null); return; }
        try {
          const req = indexedDB.open(dbName, dbVersion);
          req.onupgradeneeded = (ev) => {
            const db = ev.target.result;
            if (!db.objectStoreNames.contains(storeName)) {
              const store = db.createObjectStore(storeName, { keyPath: "archiveId" });
              store.createIndex("by_event", "eventId", { unique: false });
              store.createIndex("by_sport", "sport", { unique: false });
              store.createIndex("by_captured", "capturedAtMs", { unique: false });
            }
          };
          req.onsuccess = (ev) => {
            const db = ev.target.result;
            db.onversionchange = () => { try { db.close(); } catch (_) {} dbConn = null; dbPromise = null; };
            dbConn = db;
            resolve(db);
          };
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        } catch (_) { resolve(null); }
      }).finally(() => { if (!dbConn) dbPromise = null; });
      return dbPromise;
    }

    function persistRecords(records) {
      if (!Array.isArray(records) || !records.length) return;
      if (!hasIndexedDb()) return;
      const batch = records.slice();
      writeChain = writeChain.then(async () => {
        const db = await openDb();
        if (!db) return;
        await new Promise((resolve) => {
          try {
            const tx = db.transaction([storeName], "readwrite");
            const store = tx.objectStore(storeName);
            for (const r of batch) store.put(r);
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
          } catch (_) { resolve(); }
        });
      }).catch(() => {});
    }

    function flush() {
      return writeChain.catch(() => {});
    }

    async function readAll(eventId = null) {
      if (!hasIndexedDb()) return [];
      const db = await openDb();
      if (!db) return [];
      return await new Promise((resolve) => {
        try {
          const tx = db.transaction([storeName], "readonly");
          const store = tx.objectStore(storeName);
          const req = eventId ? store.index("by_event").getAll(eventId) : store.getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve([]);
        } catch (_) { resolve([]); }
      });
    }

    async function deleteIds(ids) {
      const list = (Array.isArray(ids) ? ids : []).filter(Boolean).map(String);
      if (!list.length) return 0;
      await flush();
      for (const id of list) {
        if (memoryIds.has(id)) memoryIds.delete(id);
      }
      if (memory.some(r => list.includes(r.archiveId))) memory = memory.filter(r => !list.includes(r.archiveId));
      if (hasIndexedDb()) {
        const db = await openDb();
        if (db) {
          await new Promise((resolve) => {
            try {
              const tx = db.transaction([storeName], "readwrite");
              const store = tx.objectStore(storeName);
              for (const id of list) store.delete(id);
              tx.oncomplete = () => resolve();
              tx.onerror = () => resolve();
              tx.onabort = () => resolve();
            } catch (_) { resolve(); }
          });
        }
      }
      return list.length;
    }

    async function clearAll() {
      await flush();
      memory = [];
      memoryIds = new Set();
      if (hasIndexedDb()) {
        const db = await openDb();
        if (db) {
          await new Promise((resolve) => {
            try {
              const tx = db.transaction([storeName], "readwrite");
              tx.objectStore(storeName).clear();
              tx.oncomplete = () => resolve();
              tx.onerror = () => resolve();
              tx.onabort = () => resolve();
            } catch (_) { resolve(); }
          });
        }
      }
    }

    function memoryAdd(rec) {
      if (!rec || !rec.archiveId) return false;
      if (!memoryIds.has(rec.archiveId)) {
        memoryIds.add(rec.archiveId);
        memory.push(rec);
        if (memory.length > memoryLimit) {
          const old = memory.shift();
          if (old) memoryIds.delete(old.archiveId);
        }
      }
      return true;
    }
    function memoryList() { return memory.slice(); }
    function memoryClear() { memory = []; memoryIds = new Set(); }

    return {
      openDb, persistRecords, flush, readAll, deleteIds, clearAll,
      memoryAdd, memoryList, memoryClear,
      memoryCount: () => memory.length
    };
  }

  return Object.freeze({ DB_NAME, DB_VERSION, STORE, MEMORY_LIMIT, createStore });
});
