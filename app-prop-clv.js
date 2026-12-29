/* ═══════════════════════════════════════════════════════════════════════
 * app-prop-clv.js — Automated Pregame Prop Consensus CLV (UMD)
 *
 * Freezes the latest valid pregame prop snapshot per canonicalKey when a
 * game moves PRE -> IN_PROGRESS. Snapshots live in IndexedDB (batched writes,
 * 7,500-row ring buffer) and mirror asynchronously to Cloudflare D1 through
 * the existing Worker. CLV = closeFairProb / entryImpliedProb - 1.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AppPropClv = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  const DB_NAME = "SportsAnalyticsDB";
  const DB_VERSION = 5;
  const STORE = "propClvSnapshots";
  const TARGET = 7500;
  const CACHE = new Map();
  let _idb = null;
  let _count = 0;
  let _loaded = false;

  function num(v) { if (v === null || v === undefined || v === "") return null; const n = Number(v); return Number.isFinite(n) ? n : null; }
  function validOdds(v) { const n = num(v); return n !== null && n !== 0 ? n : null; }
  function implied(odds) { const n = num(odds); if (n === null || n === 0) return null; return n > 0 ? 100 / (n + 100) : (-n) / (-n + 100); }
  function decimal(odds) { const n = num(odds); if (n === null || n === 0) return null; return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n); }
  function sharpBook(b) { return /pinnacle|sharp/i.test(String(b || "")); }
  function rowBook(r) { return String(r && (r.sportsbook || r.book || r.source) || "ESPN BET"); }
  function rowQuotedAt(r) {
    const raw = num(r && (r.quotedAt ?? r.quoteTs ?? r.sourceQuoteAt ?? r.oddsUpdatedAt ?? r.quoteTimestamp));
    if (raw === null || raw <= 0) return null;
    return raw < 1e12 ? raw * 1000 : raw;
  }
  function eventIdOf(r) { return String(r && (r.eventId || r.espnEventId || r.gameId || r.eventKey || r.game || "") || "").trim(); }
  function canonicalKeyOf(r) {
    if (r.canonicalKey) return String(r.canonicalKey);
    const mod = (typeof globalThis !== "undefined" && globalThis.EnginePropPricing) || (typeof require === "function" ? require("./engine-prop-pricing.js") : null);
    if (mod && typeof mod.canonicalKeyOf === "function") return mod.canonicalKeyOf(r).canonicalKey;
    return `${eventIdOf(r)}|name:${String(r.player || "").toLowerCase().replace(/\s+/g, "-")}|${String(r.market || "").toUpperCase()}|${(Math.round(Number(r.line || 0) * 2) / 2).toFixed(1)}`;
  }
  function statusOf(g) { return String(g && (g.statusState || g.status || g.state) || "").toLowerCase(); }
  function isLiveStatus(s) { return /in_progress|inprogress|live|halftime|halftime|playing/.test(String(s || "").toLowerCase()); }
  function isPreStatus(s) { const x = String(s || "").toLowerCase(); return x === "pre" || x === "scheduled" || x === "notstarted" || x === "not_started" || x === "pregame" || x === ""; }

  function openDb() {
    if (_idb) return Promise.resolve(_idb);
    return new Promise((resolve) => {
      if (typeof indexedDB === "undefined") { resolve(null); return; }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => { const db = req.result; if (!db.objectStoreNames.contains("cacheStore")) db.createObjectStore("cacheStore"); if (!db.objectStoreNames.contains("playerGameLogs")) db.createObjectStore("playerGameLogs", { keyPath: "playerKey" }); if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "canonicalKey" }); };
        req.onsuccess = () => { _idb = req.result; try { _idb.onversionchange = () => { _idb.close(); _idb = null; }; } catch (_) {} resolve(_idb); };
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
  }

  async function hydrate() {
    if (_loaded) return CACHE;
    _loaded = true;
    const db = await openDb();
    if (!db) return CACHE;
    try {
      const rows = await new Promise((resolve) => {
        const tx = db.transaction(STORE, "readonly"); const req = tx.objectStore(STORE).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []); req.onerror = () => resolve([]);
      });
      for (const r of rows) if (r && r.canonicalKey) CACHE.set(String(r.canonicalKey), r);
      _count = CACHE.size;
    } catch (_) {}
    return CACHE;
  }

  function persistBatch(rows) {
    const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
    if (!list.length) return Promise.resolve(0);
    for (const r of list) CACHE.set(String(r.canonicalKey), r);
    // Ring-buffer: keep the newest 7,500 snapshots by frozenAt.
    let all = Array.from(CACHE.values());
    if (all.length > TARGET) {
      all.sort((a, b) => (Number(b.frozenAt) || 0) - (Number(a.frozenAt) || 0));
      const keep = all.slice(0, TARGET);
      CACHE.clear();
      for (const r of keep) CACHE.set(String(r.canonicalKey), r);
    }
    _count = CACHE.size;
    try { if (typeof localStorage !== "undefined") localStorage.setItem("sa_prop_clv_count", String(_count)); } catch (_) {}
    // One IndexedDB transaction per store for the full batch (and ring trim).
    openDb().then((db) => {
      if (!db) return;
      try {
        const tx = db.transaction(STORE, "readwrite"); const store = tx.objectStore(STORE);
        for (const r of list) store.put(r);
        if (all.length > TARGET) {
          const keep = new Set(Array.from(CACHE.keys()));
          const keysReq = store.getAllKeys();
          keysReq.onsuccess = () => { for (const k of keysReq.result || []) if (!keep.has(String(k))) store.delete(k); };
        }
      } catch (_) {}
    }).catch(() => {});
    return Promise.resolve(list.length);
  }

  function mirrorToD1(snapshots, workerUrl) {
    const base = String(workerUrl || "").trim().replace(/\/+$/, "").replace(/\/(?:v1\/sharp-feed|v1\/props\/evaluate|v1)$/i, "");
    if (!base || typeof fetch !== "function" || !Array.isArray(snapshots) || !snapshots.length) return Promise.resolve(false);
    const body = JSON.stringify({ snapshots: snapshots.slice(0, 500) });
    try {
      return Promise.resolve(fetch(`${base}/v1/prop-clv/snapshots`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, body }))
        .then(res => Boolean(res && res.ok)).catch(() => false);
    } catch (_) { return Promise.resolve(false); }
  }

  function snapshotFromRows(key, rows, nowMs) {
    const books = new Set(); const legs = new Set();
    let bestOver = null, bestUnder = null, fairOver = null, fairUnder = null, quotedAt = 0, tier = null, eventId = "", league = "", startMs = null;
    for (const r of rows) {
      if (!r || r.isOut === true) continue;
      const book = rowBook(r);
      books.add(book);
      if (r.tierLegs) legs.add(String(r.tierLegs));
      if (!tier && r.propTier) tier = r.propTier;
      eventId = eventId || eventIdOf(r);
      league = league || String(r.league || r.sport || "");
      const qAt = rowQuotedAt(r) || 0; if (qAt > quotedAt) quotedAt = qAt;
      const st = num(r.startTimestamp); if (st && st > 0 && startMs === null) startMs = st < 1e12 ? st * 1000 : st;
      const fo = num(r.tierFairOverProb ?? r.fairOverProb);
      const fu = num(r.tierFairUnderProb ?? r.fairUnderProb);
      if (fo !== null && fo > 0 && fo < 1) fairOver = fo;
      if (fu !== null && fu > 0 && fu < 1) fairUnder = fu;
      const o = validOdds(r.overOdds), u = validOdds(r.underOdds);
      if (o !== null) { const d = decimal(o); if (d && (bestOver === null || d > decimal(bestOver))) bestOver = o; }
      if (u !== null) { const d = decimal(u); if (d && (bestUnder === null || d > decimal(bestUnder))) bestUnder = u; }
    }
    if (fairOver === null || fairOver <= 0 || fairOver >= 1) return null;
    if (fairUnder === null) fairUnder = 1 - fairOver;
    if (!eventId || !books.size) return null;
    const bookList = Array.from(books).sort();
    return {
      canonicalKey: key, eventId, league, tier, startMs,
      fairOverProb: Number(fairOver.toFixed(6)), fairUnderProb: Number(fairUnder.toFixed(6)),
      bestOverOdds: bestOver, bestUnderOdds: bestUnder,
      sourceBooks: bookList, bookCount: bookList.length,
      quotedAt: quotedAt || nowMs, frozenAt: nowMs,
      legs: Array.from(legs).slice(0, 2).join(" | ") || null
    };
  }

  function buildPregameSnapshots(props, opts = {}) {
    const src = Array.isArray(props) ? props : [];
    const nowMs = Number(opts.nowMs) || Date.now();
    const onlyEvents = opts.eventIds ? new Set(Array.from(opts.eventIds).map(String)) : null;
    const byKey = new Map();
    for (const r of src) {
      if (!r || typeof r !== "object" || r.isOut === true) continue;
      if (r.skippedOneSided || r.tierBlocked === true || r.tierHidden === true) continue;
      const ev = eventIdOf(r);
      if (!ev) continue;
      if (onlyEvents && !onlyEvents.has(ev)) continue;
      // Do not snapshot quotes missing provider timestamps.
      const qAt = rowQuotedAt(r);
      if (qAt === null) continue;
      // Exclude post-start quotes.
      const start = num(r.startTimestamp || (r.matchedGame && r.matchedGame.startTimestamp));
      if (start && start > 0 && qAt > (start < 1e12 ? start * 1000 : start)) continue;
      const key = canonicalKeyOf(r);
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push(r);
    }
    const out = [];
    for (const [key, rows] of byKey.entries()) {
      const snap = snapshotFromRows(key, rows, nowMs);
      if (snap) out.push(snap);
    }
    return out;
  }

  function freezeStarted(prevScores, scores, props, opts = {}) {
    const nowMs = Number(opts.nowMs) || Date.now();
    const prevById = new Map((Array.isArray(prevScores) ? prevScores : []).map(g => [String(g.id || g.espnEventId || g.eventId || ""), statusOf(g)]));
    const started = [];
    for (const g of (Array.isArray(scores) ? scores : [])) {
      const id = String(g.id || g.espnEventId || g.eventId || "");
      if (!id) continue;
      const cur = statusOf(g);
      const prev = prevById.get(id);
      if (isLiveStatus(cur) && (prev === undefined || isPreStatus(prev))) started.push(id);
    }
    // A game already live when props load still freezes its latest pregame snapshot.
    if (opts.includeLive === true) {
      for (const g of (Array.isArray(scores) ? scores : [])) {
        const id = String(g.id || g.espnEventId || g.eventId || "");
        if (id && isLiveStatus(statusOf(g)) && !started.includes(id)) started.push(id);
      }
    }
    const snapshots = started.length ? buildPregameSnapshots(props, { nowMs, eventIds: started }) : [];
    const fresh = snapshots.filter(s => !CACHE.has(s.canonicalKey));
    if (fresh.length) persistBatch(fresh);
    if (fresh.length && opts.workerUrl) void mirrorToD1(fresh, opts.workerUrl);
    if (opts.state) {
      opts.state._frozenPropSnapshotCount = _count;
      opts.state._lastPropFreeze = { at: nowMs, events: started.length, frozen: fresh.length, total: _count };
    }
    return { started: started.length, frozen: fresh.length, total: _count, snapshots: fresh };
  }

  function observeScores(prevScores, scores, props, opts = {}) { return freezeStarted(prevScores, scores, props, opts); }

  function clvFromPick(side, entryOdds, closeFairOver) {
    const entry = implied(entryOdds); const close = num(closeFairOver);
    if (entry === null || entry <= 0 || close === null || close <= 0 || close >= 1) return null;
    const closeSide = String(side || "").toUpperCase() === "UNDER" ? 1 - close : close;
    return Number(((closeSide / entry) - 1).toFixed(4));
  }
  function lookupSnapshot(canonicalKey) { return CACHE.get(String(canonicalKey)) || null; }
  function getCount() { return _count; }
  function getStats() { return { count: _count, target: TARGET }; }
  function applyFrozenToLedger(state, snapshots) {
    if (!state || !Array.isArray(state.betLedger) || !Array.isArray(snapshots) || !snapshots.length) return 0;
    const byKey = new Map(snapshots.map(s => [String(s.canonicalKey), s]));
    let n = 0;
    for (const b of state.betLedger) {
      if (!b || b.type !== "PROP") continue;
      const key = b.canonicalKey || canonicalKeyOf(b);
      const snap = byKey.get(String(key));
      if (!snap) continue;
      const clv = clvFromPick(b.side, b.odds, b.side === "UNDER" ? snap.fairUnderProb : snap.fairOverProb);
      b.canonicalKey = String(key);
      b.closeFairProb = b.side === "UNDER" ? snap.fairUnderProb : snap.fairOverProb;
      b.closeFrozenAt = snap.frozenAt;
      if (clv !== null) b.clvPct = Number((clv * 100).toFixed(2));
      n++;
    }
    return n;
  }
  function resetCacheForTests() { CACHE.clear(); _count = 0; _loaded = false; _idb = null; }

  // Hydrate the local count at load when IndexedDB is available.
  try { void hydrate().then(() => { try { if (typeof window !== "undefined" && window.__QUANT_STATE__) window.__QUANT_STATE__._frozenPropSnapshotCount = _count; } catch (_) {} }); } catch (_) {}

  return Object.freeze({
    buildPregameSnapshots, freezeStarted, observeScores, persistBatch, mirrorToD1,
    clvFromPick, lookupSnapshot, getCount, getStats, applyFrozenToLedger, hydrate, resetCacheForTests,
    isLiveStatus, isPreStatus, TARGET, STORE, DB_VERSION
  });
});
