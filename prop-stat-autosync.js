/* prop-stat-autosync.js — Background incremental player-stat sync (IndexedDB)
 *
 * Runs after the primary sync reaches Synced. It scans every unique athlete in
 * the active evaluated props pool, skips game-log cache entries fresher than
 * 24h, syncs the rest soonest-tipoff first in small batches, and writes one
 * batched IndexedDB transaction per chunk (pruning entries older than 7 days).
 * It never blocks boot, never resets filters and never jumps CLEAR FAVORITES.
 */
(function(root) {
  "use strict";
  const DB_NAME = "SportsAnalyticsDB";
  const STORE = "playerGameLogs";
  const META_STORE = "cacheStore";
  const FRESH_MS = 24 * 60 * 60 * 1000;
  const PRUNE_MS = 7 * 24 * 60 * 60 * 1000;
  const CHUNK = 4;
  const BATCH_PAUSE_MS = 250;
  const BASE_BACKOFF_MS = 500;
  const MAX_BACKOFF_MS = 30000;

  let ctrl = null;
  const sleep = (ms) => new Promise(r => setTimeout(r, Math.max(0, ms)));

  function openDb() {
    return new Promise(resolve => {
      if (typeof indexedDB === "undefined" || !indexedDB) { resolve(null); return; }
      try {
        const req = indexedDB.open(DB_NAME, 3);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (db && db.objectStoreNames && !db.objectStoreNames.contains("cacheStore")) db.createObjectStore("cacheStore");
          if (db && db.objectStoreNames && !db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "playerKey" });
        };
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }

  async function readCachedFresh(nowMs) {
    const db = await openDb();
    if (!db) return { byKey: new Map(), byAthlete: new Map() };
    return new Promise(resolve => {
      const byKey = new Map(), byAthlete = new Map();
      try {
        const tx = db.transaction(STORE, "readonly");
        const req = tx.objectStore(STORE).getAll();
        req.onsuccess = () => {
          for (const rec of (Array.isArray(req.result) ? req.result : [])) {
            if (!rec) continue;
            const at = Number(rec.fetchedAt) || 0;
            if (!(at > 0) || nowMs - at > FRESH_MS) continue;
            if (rec.playerKey) byKey.set(String(rec.playerKey), at);
            if (rec.athleteId) byAthlete.set(String(rec.athleteId), at);
          }
          resolve({ byKey, byAthlete });
        };
        req.onerror = () => resolve({ byKey, byAthlete });
      } catch (_) { resolve({ byKey, byAthlete }); }
    });
  }

  function normName(name) {
    return String(name || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim();
  }

  function collectTargets(state) {
    const rows = Array.isArray(state && state.props) ? state.props : [];
    const byKey = new Map();
    for (const p of rows) {
      if (!p || typeof p !== "object" || p.isOut) continue;
      const player = String(p.player || "").trim();
      if (!player || /\+/.test(player) || /unknown player/i.test(player)) continue;
      const athleteId = p.espnAthleteId || p.athleteId || null;
      const key = athleteId ? `id:${athleteId}` : `name:${normName(player)}`;
      if (byKey.has(key)) {
        const prev = byKey.get(key);
        const ts = Number(p.startTimestamp) || 0;
        if (ts > 0 && (!prev.tipoff || ts < prev.tipoff)) prev.tipoff = ts;
        continue;
      }
      byKey.set(key, {
        key, player, athleteId: athleteId ? String(athleteId) : null,
        sport: p.sport || "basketball", league: p.league || "",
        team: p.team || "", tipoff: Number(p.startTimestamp) || 0,
        playerKey: normName(player).replace(/\s+/g, " ")
      });
    }
    // Soonest tip-off first; entries without a time go last.
    return Array.from(byKey.values()).sort((a, b) => (a.tipoff || Number.MAX_SAFE_INTEGER) - (b.tipoff || Number.MAX_SAFE_INTEGER));
  }

  function recordChunk(chunkRecords, nowMs) {
    return openDb().then(db => {
      if (!db) return false;
      return new Promise(resolve => {
        try {
          const tx = db.transaction([STORE, META_STORE], "readwrite");
          const meta = tx.objectStore(META_STORE);
          for (const rec of chunkRecords) meta.put({ at: nowMs, athleteId: rec.athleteId, playerKey: rec.playerKey, syncedAt: nowMs }, `statSync|${rec.key}`);
          // Prune stale entries older than 7 days in the same transaction.
          const gl = tx.objectStore(STORE);
          const allReq = gl.getAll();
          allReq.onsuccess = () => {
            for (const row of (Array.isArray(allReq.result) ? allReq.result : [])) {
              const at = Number(row && row.fetchedAt) || 0;
              if (at > 0 && nowMs - at > PRUNE_MS) { try { gl.delete(row.playerKey); } catch (_) {} }
            }
            const keysReq = meta.getAllKeys ? meta.getAllKeys() : null;
            if (keysReq) keysReq.onsuccess = () => {
              for (const k of (Array.isArray(keysReq.result) ? keysReq.result : [])) {
                if (!String(k).startsWith("statSync|")) continue;
                try { meta.delete(k); } catch (_) {}
              }
            };
            // Re-put this chunk's markers after cleanup.
            for (const rec of chunkRecords) meta.put({ at: nowMs, athleteId: rec.athleteId, playerKey: rec.playerKey, syncedAt: nowMs }, `statSync|${rec.key}`);
          };
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
          tx.onabort = () => resolve(false);
        } catch (_) { resolve(false); }
      });
    });
  }

  function setPillText(id, text, visible) {
    if (typeof document === "undefined") return;
    const el = document.getElementById(id);
    if (!el) return;
    if (el.classList) el.classList.toggle("hidden", !visible);
    el.textContent = text;
  }

  function renderPills() {
    if (typeof document === "undefined") return;
    const c = ctrl;
    const active = Boolean(c && c.running && !c.done);
    const fresh = c ? Math.min(c.total, c.fresh + c.resolved) : 0;
    const total = c ? c.total : 0;
    const stateTxt = !active ? (c && c.done ? "done" : "idle") : (c.paused ? "Paused" : "syncing");
    const text = `Player stats: ${fresh.toLocaleString()} / ${total.toLocaleString()} fresh · ${stateTxt}`;
    for (const id of ["propStatSyncPill", "providerStatSyncPill"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      if (el.classList) el.classList.remove("hidden");
      el.textContent = text;
    }
    const pauseDisabled = !active || c.paused;
    const resumeDisabled = !active || !c.paused;
    for (const id of ["btnPropStatSyncPause", "providerStatSyncPause"]) {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = pauseDisabled;
    }
    for (const id of ["btnPropStatSyncResume", "providerStatSyncResume"]) {
      const btn = document.getElementById(id);
      if (btn) btn.disabled = resumeDisabled;
    }
  }

  async function run(targets) {
    const c = ctrl;
    const eho = root.EspnHistoricalOdds || null;
    const fetcher = eho && typeof eho.refreshEspnSinglePlayer === "function" ? eho.refreshEspnSinglePlayer : null;
    const now0 = Date.now();
    const cached = await readCachedFresh(now0);
    const queue = [];
    let fresh = 0;
    for (const t of targets) {
      const hit = (t.athleteId && cached.byAthlete.has(t.athleteId)) || (t.playerKey && cached.byKey.has(t.playerKey));
      if (hit) { fresh++; continue; }
      queue.push(t);
    }
    c.total = targets.length; c.fresh = fresh; c.resolved = 0;
    renderPills();
    if (!fetcher || !queue.length) { c.running = false; c.done = true; renderPills(); return; }
    let backoff = BASE_BACKOFF_MS;
    for (let i = 0; i < queue.length; i += CHUNK) {
      if (c.aborted) break;
      while (c.paused && !c.aborted) await sleep(200);
      if (c.aborted) break;
      const chunk = queue.slice(i, i + CHUNK);
      const resolved = [];
      let failures = 0;
      await Promise.all(chunk.map(async (t) => {
        if (c.aborted) return;
        try {
          const ok = await fetcher(t.player, t.sport, t.league, t.team, t.athleteId, { skipCache: true, batchLogs: false });
          if (ok) resolved.push(t); else failures++;
        } catch (err) {
          failures++;
          if (/429|rate/i.test(String(err && err.message || ""))) backoff = Math.min(MAX_BACKOFF_MS, Math.max(backoff * 2, 1000));
        }
      }));
      c.resolved += resolved.length;
      renderPills();
      if (resolved.length) await recordChunk(resolved.map(t => ({ key: t.key, athleteId: t.athleteId, playerKey: t.playerKey })), Date.now());
      if (c.aborted) break;
      if (failures >= chunk.length) {
        await sleep(backoff);
        backoff = Math.min(MAX_BACKOFF_MS, backoff * 2);
      } else {
        backoff = BASE_BACKOFF_MS;
        await sleep(BATCH_PAUSE_MS);
      }
    }
    c.running = false;
    c.done = true;
    c.aborted = true;
    renderPills();
  }

  function start(state) {
    try {
      if (ctrl && ctrl.running) return;
      ctrl = { aborted: false, paused: false, running: true, done: false, total: 0, fresh: 0, resolved: 0 };
      renderPills();
      const targets = collectTargets(state || (typeof root !== "undefined" && root.__QUANT_STATE__) || {});
      run(targets).catch(() => { if (ctrl) { ctrl.running = false; ctrl.done = true; ctrl.aborted = true; renderPills(); } });
    } catch (_) {}
  }

  function pause() {
    if (!ctrl || !ctrl.running || ctrl.paused) return;
    ctrl.paused = true;
    renderPills();
  }
  function resume() {
    if (!ctrl || !ctrl.running || !ctrl.paused) return;
    ctrl.paused = false;
    renderPills();
  }
  function toggle() {
    if (!ctrl || !ctrl.running) return;
    if (ctrl.paused) resume(); else pause();
  }
  function getStatus() {
    return ctrl ? { running: ctrl.running, paused: ctrl.paused, done: ctrl.done, total: ctrl.total, fresh: Math.min(ctrl.total, ctrl.fresh + ctrl.resolved), resolved: ctrl.resolved } : { running: false, paused: false, done: false, total: 0, fresh: 0, resolved: 0 };
  }

  const api = Object.freeze({ start, pause, resume, toggle, getStatus, renderPills, collectTargets, _FRESH_MS: FRESH_MS, _PRUNE_MS: PRUNE_MS });
  if (typeof root !== "undefined" && root) root.AppPropStatSync = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
