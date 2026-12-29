// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * neon-sync.js — Client data sync to Neon Postgres + Object Storage
 *
 * Collects the dashboard's client-side state, IndexedDB stores and safe
 * localStorage values, then posts one snapshot to the Neon clientsync
 * Function. Syncs are debounced and run on idle time so they do not compete
 * with active data fetching or prop evaluation.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(root);
  else /** @type {any} */ (root).NeonSync = factory(root);
})(typeof globalThis !== "undefined" ? globalThis : this, function(root) {
  "use strict";

  const CLIENT_ID_KEY = "sa_neon_sync_client_id";
  const SYNC_TIMEOUT_MS = 30000;
  const SENSITIVE_LOCAL_KEY = /(secret|token|passphrase|password|apikey|api_key|proxy_token|collector)/i;
  const KNOWN_IDB = [
    "SportsAnalyticsDB",
    "sports_dashboard_pit_v1",
    "sports_dashboard_odds_archive_v1",
    "apexquant_athlete_ids",
    "player_stats_bg_sync"
  ];
  const SECRET_IDB = /secret/i;
  let initialized = false;
  let syncTimer = null;
  let inFlight = null;
  let lastStatus = { status: "idle", detail: "Idle", lastSyncAt: 0 };

  function getConfig() {
    try {
      return (root && root.__NEON_CONFIG__) || (typeof window !== "undefined" && window.__NEON_CONFIG__) || {};
    } catch (_) { return {}; }
  }

  function getState() {
    try { return (root && root.__QUANT_STATE__) || (typeof window !== "undefined" && window.__QUANT_STATE__) || null; }
    catch (_) { return null; }
  }

  function setStatus(status, detail) {
    const state = getState();
    const previous = (state && state.neonSync) || lastStatus;
    lastStatus = {
      status,
      detail: String(detail || ""),
      lastSyncAt: status === "ok" ? Date.now() : (previous && previous.lastSyncAt) || 0
    };
    if (state) state.neonSync = { ...lastStatus };
    try { if (typeof root.dispatchEvent === "function" && typeof CustomEvent === "function") root.dispatchEvent(new CustomEvent("neon-sync-status", { detail: { status, detail } })); } catch (_) {}
  }

  function getClientId() {
    try {
      const existing = root.localStorage && root.localStorage.getItem(CLIENT_ID_KEY);
      if (existing) return String(existing);
      let id = "";
      try {
        if (root.crypto && typeof root.crypto.randomUUID === "function") id = root.crypto.randomUUID();
      } catch (_) {}
      if (!id) id = "client-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
      root.localStorage && root.localStorage.setItem(CLIENT_ID_KEY, id);
      return id;
    } catch (_) {
      return "client-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    }
  }

  function readWebStorage(storage) {
    const out = {};
    try {
      const ls = storage || root.localStorage;
      if (!ls) return out;
      for (let i = 0; i < ls.length; i++) {
        const key = ls.key(i);
        if (!key || key === CLIENT_ID_KEY || SENSITIVE_LOCAL_KEY.test(key)) continue;
        const value = ls.getItem(key);
        if (value !== null && value.length <= 500000) out[key] = value;
      }
    } catch (_) {}
    return out;
  }

  function readLocalStorage() { return readWebStorage(root.localStorage); }
  function readSessionStorage() { return readWebStorage(root.sessionStorage); }

  function idbGetAll(store) {
    return new Promise((resolve) => {
      try {
        if (typeof store.getAll !== "function") { resolve([]); return; }
        const req = store.getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch (_) { resolve([]); }
    });
  }

  function idbKeys(store) {
    return new Promise((resolve) => {
      try {
        if (typeof store.getAllKeys !== "function") { resolve([]); return; }
        const req = store.getAllKeys();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch (_) { resolve([]); }
    });
  }

  function readOneDb(dbName) {
    return new Promise((resolve) => {
      if (typeof indexedDB === "undefined") { resolve(null); return; }
      let req;
      try { req = indexedDB.open(dbName); } catch (_) { resolve(null); return; }
      let created = false;
      req.onupgradeneeded = () => { created = true; };
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
      req.onsuccess = async () => {
        const db = req.result;
        if (created || !db.objectStoreNames || !db.objectStoreNames.length) {
          try { db.close(); } catch (_) {}
          resolve(null);
          return;
        }
        const stores = Array.from(db.objectStoreNames);
        const out = {};
        try {
          const tx = db.transaction(stores, "readonly");
          for (const storeName of stores) {
            const store = tx.objectStore(storeName);
            const values = await idbGetAll(store);
            if (store.keyPath) {
              out[storeName] = values;
            } else {
              const keys = await idbKeys(store);
              out[storeName] = values.map((value, index) => ({ key: keys[index], value }));
            }
          }
        } catch (_) {}
        try { db.close(); } catch (_) {}
        resolve(Object.keys(out).length ? out : null);
      };
    });
  }

  async function readAllIndexedDb() {
    const out = {};
    if (typeof indexedDB === "undefined") return out;
    let names = KNOWN_IDB.slice();
    try {
      if (typeof indexedDB.databases === "function") {
        const dbs = await indexedDB.databases();
        const existing = (dbs || []).map(d => d && d.name).filter(n => typeof n === "string");
        // Sync every non-secret dashboard database, plus known legacy names.
        const all = Array.from(new Set([...existing, ...KNOWN_IDB]));
        names = all.filter(n => !SECRET_IDB.test(n));
      }
    } catch (_) {}
    for (const name of names) {
      if (SECRET_IDB.test(name)) continue;
      const data = await readOneDb(name);
      if (data) out[name] = data;
    }
    return out;
  }

  async function collectPayload() {
    const payload = {
      schema: "dashboard-client-sync-v1",
      collectedAt: new Date().toISOString(),
      client: {
        userAgent: typeof navigator !== "undefined" ? String(navigator.userAgent || "") : "",
        language: typeof navigator !== "undefined" ? String(navigator.language || "") : "",
        href: typeof location !== "undefined" ? String(location.href || "") : ""
      },
      localStorage: readLocalStorage(),
      sessionStorage: readSessionStorage(),
      indexedDb: await readAllIndexedDb()
    };
    try {
      const backup = root.AppUiBackup || (typeof window !== "undefined" && window.AppUiBackup);
      if (backup && typeof backup.buildBackupPayload === "function") {
        const data = await backup.buildBackupPayload();
        if (data && typeof data === "object") Object.assign(payload, data);
      }
    } catch (_) {}
    const state = getState();
    if (state && typeof state === "object") {
      if (!payload.scores && Array.isArray(state.scores)) payload.scores = state.scores;
      if (!payload.betLedger && Array.isArray(state.betLedger)) payload.betLedger = state.betLedger;
      if (!payload.pregameSnapshots && state.pregameSnapshots) payload.pregameSnapshots = state.pregameSnapshots;
    }
    return payload;
  }

  async function syncNow() {
    if (inFlight) return inFlight;
    const config = getConfig();
    const base = String(config.clientsyncUrl || "").trim().replace(/\/+$/, "");
    if (!base || typeof fetch !== "function") {
      setStatus("idle", "Neon clientsync URL is not configured");
      return null;
    }
    inFlight = (async () => {
      setStatus("syncing", "Syncing client data to Neon...");
      const clientId = getClientId();
      const capturedAt = Date.now();
      const payload = await collectPayload();
      const body = JSON.stringify({ clientId, capturedAt, payload });
      const ctrl = typeof AbortController === "function" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), SYNC_TIMEOUT_MS) : null;
      try {
        const res = await fetch(base + "/api/sync", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body,
          signal: ctrl ? ctrl.signal : undefined
        });
        const json = await res.json().catch(() => null);
        if (!res || !res.ok || !json || json.ok !== true) {
          throw new Error((json && json.error) || `Neon clientsync HTTP ${res ? res.status : "error"}`);
        }
        const detail = `${Number(json.byteSize) || body.length} bytes · snapshot ${json.id}${json.deduped ? " (unchanged)" : ""}`;
        setStatus("ok", detail);
        return json;
      } catch (err) {
        const message = err && err.name === "AbortError" ? `timeout after ${SYNC_TIMEOUT_MS}ms` : (err && err.message ? err.message : String(err));
        setStatus("warn", message);
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
      }
    })().finally(() => { inFlight = null; });
    return inFlight;
  }

  function scheduleSync(delayMs = 4000) {
    if (syncTimer) clearTimeout(syncTimer);
    const run = () => { void syncNow().catch(() => {}); };
    const delay = Math.max(0, Number(delayMs) || 0);
    if (typeof root.requestIdleCallback === "function") {
      syncTimer = setTimeout(() => {
        syncTimer = null;
        try { root.requestIdleCallback(() => run(), { timeout: 5000 }); } catch (_) { run(); }
      }, delay);
    } else {
      syncTimer = setTimeout(() => { syncTimer = null; run(); }, delay);
    }
    return true;
  }

  function getStatus() {
    const state = getState();
    return state && state.neonSync ? { ...state.neonSync } : { ...lastStatus };
  }

  function init() {
    if (initialized) return api;
    initialized = true;
    if (typeof document === "undefined") return api;
    if (typeof setTimeout === "function") setTimeout(() => scheduleSync(1500), 5000);
    // Periodic sync catches ledger/settings/import changes that do not refresh feeds.
    if (typeof setInterval === "function") {
      const timer = setInterval(() => {
        try {
          if (document.visibilityState === "hidden") return;
          if (typeof navigator !== "undefined" && navigator.onLine === false) return;
          scheduleSync(1500);
        } catch (_) {}
      }, 5 * 60 * 1000);
      const anyTimer = /** @type {any} */ (timer);
      if (anyTimer && typeof anyTimer.unref === "function") anyTimer.unref();
    }
    try {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") scheduleSync(0);
      });
    } catch (_) {}
    try {
      root.addEventListener("online", () => scheduleSync(1500));
      root.addEventListener("pagehide", () => { try { scheduleSync(0); } catch (_) {} });
    } catch (_) {}
    return api;
  }

  const api = Object.freeze({ init, getConfig, getClientId, collectPayload, syncNow, scheduleSync, getStatus });
  if (typeof root !== "undefined" && root) root.NeonSync = api;
  if (typeof document !== "undefined") {
    try {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
      else init();
    } catch (_) { init(); }
  } else {
    init();
  }
  return api;
});
