/* ═══════════════════════════════════════════════════════════════════════
 * odds-archive.js — Local Odds Archive, Data Health & ESPN Backfill (UMD)
 *
 * Developer Notes:
 * - Persists timestamped multi-book odds snapshots in a dedicated IndexedDB
 *   database (with an in-memory fallback for tests/private mode).
 * - Live polls feed the archive through DataFeeds.recordClientOddsSnapshots.
 * - fetchEspnArchive() backfills completed games from public ESPN scoreboards
 *   and ESPN Core v2 event odds. It never fabricates prices for missing games.
 * - computeDataHealth() grades current quote coverage, freshness and archive
 *   coverage as a pure function.
 * ═══════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OddsArchive = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SCHEMA = "sports-odds-archive-v1";
  const META_KEY = "sports-dashboard-odds-archive-meta-v1";
  const DB_NAME = "sports_dashboard_odds_archive_v1";
  const DB_VERSION = 1;
  const STORE = "quote_records";
  const MEMORY_LIMIT = 4000;
  const RECENT_ID_LIMIT = 3000;
  const MAX_BOOKS_PER_RECORD = 16;
  const DEFAULT_MAX_QUOTE_AGE_MS = 5 * 60 * 1000;
  const SOURCE_LIVE = "ESPN Live Poll";
  const SOURCE_ESPN_ARCHIVE = "ESPN Core v2 Archive";
  const SOURCE_SCOREBOARD_ARCHIVE = "ESPN Scoreboard Archive";

  let _host = {
    getState: () => ({}),
    ALL_ESPN_LEAGUES: [],
    SPORT_CONFIG: {},
    ESPN_SCOREBOARD_LIMIT: 50,
    yyyymmddOffset: null,
    fetchJsonWithTimeout: null,
    mapWithConcurrency: null,
    parseEspnScoreboard: null,
    fetchEspnEventOdds: null,
    aggregateMultiBookProviders: null,
    isGameConcluded: null,
    setProgress: () => {},
    log: () => {},
    renderAll: () => {},
    ingestArchiveGames: null
  };

  let _memory = [];
  let _memoryIds = new Set();
  let _recentIds = [];
  let _recentIdSet = new Set();
  let _eventIds = new Set();
  let _summary = null;
  let _dbConn = null;
  let _dbPromise = null;
  let _writeChain = Promise.resolve();

  function configure(opts = {}) {
    _host = Object.assign({}, _host, opts || {});
  }

  function finiteNumber(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function validOdds(v) {
    const n = finiteNumber(v);
    return n !== null && n !== 0 && Math.abs(n) >= 100 ? n : null;
  }

  function parseTimestamp(v) {
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      return v < 1e12 ? v * 1000 : v;
    }
    if (typeof v === "string" && v.trim()) {
      const s = v.trim();
      if (/^\d{10,13}$/.test(s)) {
        const n = Number(s);
        return n < 1e12 ? n * 1000 : n;
      }
      const ms = Date.parse(s);
      return Number.isFinite(ms) && ms > 0 ? ms : null;
    }
    return null;
  }

  function roundTo(n, digits = 2) {
    const f = Math.pow(10, digits);
    return Math.round((Number(n) + Number.EPSILON) * f) / f;
  }

  function clone(value) {
    if (value === null || value === undefined) return value;
    return JSON.parse(JSON.stringify(value));
  }

  function getStorage() {
    try {
      if (_host && _host.storage) return _host.storage;
    } catch (_) {}
    try {
      if (typeof localStorage !== "undefined" && localStorage) return localStorage;
    } catch (_) {}
    return null;
  }

  function emptySummary() {
    return {
      schema: SCHEMA,
      recordCount: 0,
      eventCount: 0,
      bookQuoteCount: 0,
      recordsWithOpenClose: 0,
      pregameRecords: 0,
      sourceCounts: {},
      sportCounts: {},
      leagueCounts: {},
      oldestCapturedAtMs: null,
      newestCapturedAtMs: null,
      lastSyncAt: null,
      lastSyncResult: null,
      updatedAt: null
    };
  }

  function initState() {
    if (_summary) return;
    _summary = emptySummary();
    let meta = null;
    try {
      const ls = getStorage();
      const raw = ls ? ls.getItem(META_KEY) : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && parsed.schema === SCHEMA && parsed.summary) meta = parsed;
      }
    } catch (_) { meta = null; }
    if (meta) {
      _summary = Object.assign(emptySummary(), meta.summary);
      if (!_summary.sourceCounts || typeof _summary.sourceCounts !== "object") _summary.sourceCounts = {};
      if (!_summary.sportCounts || typeof _summary.sportCounts !== "object") _summary.sportCounts = {};
      if (!_summary.leagueCounts || typeof _summary.leagueCounts !== "object") _summary.leagueCounts = {};
      _eventIds = new Set(Array.isArray(meta.eventIds) ? meta.eventIds.map(String) : []);
      _recentIds = Array.isArray(meta.recentIds) ? meta.recentIds.map(String) : [];
      _recentIdSet = new Set(_recentIds);
    }
  }

  function persistMeta() {
    initState();
    try {
      const ls = getStorage();
      if (!ls) return;
      ls.setItem(META_KEY, JSON.stringify({
        schema: SCHEMA,
        summary: _summary,
        eventIds: Array.from(_eventIds).slice(-6000),
        recentIds: _recentIds.slice(-RECENT_ID_LIMIT)
      }));
    } catch (_) {}
  }

  function openDb() {
    if (_dbConn) return Promise.resolve(_dbConn);
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve) => {
      if (typeof indexedDB === "undefined" || !indexedDB) { resolve(null); return; }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains(STORE)) {
            const store = db.createObjectStore(STORE, { keyPath: "archiveId" });
            store.createIndex("by_event", "eventId", { unique: false });
            store.createIndex("by_sport", "sport", { unique: false });
            store.createIndex("by_captured", "capturedAtMs", { unique: false });
          }
        };
        req.onsuccess = (ev) => {
          const db = ev.target.result;
          db.onversionchange = () => { try { db.close(); } catch (_) {} _dbConn = null; _dbPromise = null; };
          _dbConn = db;
          resolve(db);
        };
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch (_) { resolve(null); }
    }).finally(() => { if (!_dbConn) _dbPromise = null; });
    return _dbPromise;
  }

  function persistRecords(records) {
    if (!Array.isArray(records) || !records.length) return;
    if (typeof indexedDB === "undefined" || !indexedDB) return;
    const batch = records.slice();
    _writeChain = _writeChain.then(async () => {
      const db = await openDb();
      if (!db) return;
      await new Promise((resolve) => {
        try {
          const tx = db.transaction([STORE], "readwrite");
          const store = tx.objectStore(STORE);
          for (const r of batch) store.put(r);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch (_) { resolve(); }
      });
    }).catch(() => {});
  }

  function flushArchive() {
    return _writeChain.catch(() => {});
  }

  function normalizeBook(raw) {
    if (!raw || typeof raw !== "object") return null;
    const provider = raw.provider && typeof raw.provider === "object" ? raw.provider : {};
    const book = String(raw.providerName || raw.book || raw.bookName || raw.name || provider.name || "Unknown");
    const providerIdRaw = raw.providerId ?? provider.id ?? null;
    const homeMl = validOdds(raw.homeMl ?? raw.homeOdds ?? raw.homeTeamOdds?.moneyLine);
    const awayMl = validOdds(raw.awayMl ?? raw.awayOdds ?? raw.awayTeamOdds?.moneyLine);
    const spread = finiteNumber(raw.spread ?? raw.homeSpread ?? raw.homeTeamOdds?.spread ?? raw.homeTeamOdds?.pointSpread?.line);
    const total = finiteNumber(raw.overUnder ?? raw.total);
    const openHomeMl = validOdds(raw.openHomeMl ?? raw.openHomeOdds ?? raw.openHomeTeamOdds?.moneyLine);
    const openAwayMl = validOdds(raw.openAwayMl ?? raw.openAwayOdds ?? raw.openAwayTeamOdds?.moneyLine);
    const openSpread = finiteNumber(raw.openSpread ?? raw.openHomeSpread);
    const openTotal = finiteNumber(raw.openTotal ?? raw.openOverUnder);
    const closeHomeMl = validOdds(raw.closeHomeMl ?? raw.closeHomeOdds);
    const closeAwayMl = validOdds(raw.closeAwayMl ?? raw.closeAwayOdds);
    const closeSpread = finiteNumber(raw.closeSpread);
    const closeTotal = finiteNumber(raw.closeTotal ?? raw.closeOverUnder);
    const sourceQuoteAt = parseTimestamp(raw.sourceQuoteAt ?? raw.quoteTs ?? raw.providerTimestamp ?? raw.lastUpdate ?? raw.updatedAt ?? null);
    if (homeMl === null && awayMl === null && spread === null && total === null &&
        openHomeMl === null && closeHomeMl === null) return null;
    return {
      book,
      providerId: providerIdRaw === null || providerIdRaw === undefined ? null : String(providerIdRaw),
      homeMl, awayMl, spread, total, overUnder: total,
      openHomeMl, openAwayMl, openSpread, openTotal,
      closeHomeMl, closeAwayMl, closeSpread, closeTotal,
      sourceQuoteAt
    };
  }

  function isConcludedGame(g) {
    if (typeof _host.isGameConcluded === "function") {
      try { return Boolean(_host.isGameConcluded(g)); } catch (_) {}
    }
    if (!g) return false;
    if (g.completed === true) return true;
    const st = String(g.statusState || g.status || "").toLowerCase();
    return st === "post" || st === "final" || st === "completed" || /\b(final|completed|full time)\b/.test(st);
  }

  function recordIdFor(eventId, capturedAtMs, archiveKind) {
    const key = archiveKind === "espn-core-open-close"
      ? "espn"
      : (archiveKind === "espn-scoreboard-snapshot" ? "espn_sb" : "live");
    const bucket = key === "live"
      ? Math.floor((Number(capturedAtMs) || 0) / 1000)
      : Math.round(Number(capturedAtMs) || 0);
    return `${eventId}_${key}_${bucket}`;
  }

  function buildRecord(g, nowMs, source, options = {}) {
    if (!g || typeof g !== "object") return null;
    const eventId = g.id === null || g.id === undefined || g.id === "" ? "" : String(g.id);
    if (!eventId) return null;
    const state = _host.getState ? (_host.getState() || {}) : {};
    const snap = state.pregameSnapshots && typeof state.pregameSnapshots === "object" ? state.pregameSnapshots[eventId] : null;
    const allOddsRaw = Array.isArray(g.allOdds) ? g.allOdds : [];
    const primaryRaw = allOddsRaw.find(b => b && String(b.providerId) === "58") || allOddsRaw[0] || null;
    const primaryBook = primaryRaw ? normalizeBook(primaryRaw) : null;
    let books = allOddsRaw.map(normalizeBook).filter(Boolean).slice(0, MAX_BOOKS_PER_RECORD);

    const homeMl = validOdds(g.homeMl) ?? primaryBook?.homeMl ?? null;
    const awayMl = validOdds(g.awayMl) ?? primaryBook?.awayMl ?? null;
    const spread = finiteNumber(g.homeSpread ?? g.spread) ?? primaryBook?.spread ?? null;
    const total = finiteNumber(g.overUnder ?? g.total) ?? primaryBook?.total ?? null;
    const openHomeMl = validOdds(g.openHomeMl ?? primaryBook?.openHomeMl) ?? validOdds(snap?.openHomeMl) ?? null;
    const openAwayMl = validOdds(g.openAwayMl ?? primaryBook?.openAwayMl) ?? validOdds(snap?.openAwayMl) ?? null;
    const openSpread = finiteNumber(g.openSpread ?? primaryBook?.openSpread) ?? finiteNumber(snap?.openSpread);
    const openTotal = finiteNumber(g.openTotal ?? primaryBook?.openTotal) ?? finiteNumber(snap?.openTotal);
    const closeHomeMl = validOdds(g.closeHomeMl ?? primaryBook?.closeHomeMl);
    const closeAwayMl = validOdds(g.closeAwayMl ?? primaryBook?.closeAwayMl);
    const closeSpread = finiteNumber(g.closeSpread ?? primaryBook?.closeSpread);
    const closeTotal = finiteNumber(g.closeTotal ?? primaryBook?.closeTotal);
    const hasAnyPrice = homeMl !== null || awayMl !== null || spread !== null || total !== null ||
      openHomeMl !== null || openAwayMl !== null || closeHomeMl !== null || closeAwayMl !== null;
    if (!hasAnyPrice) return null;

    if (!books.length) {
      books = [{
        book: String(g.bookName || primaryBook?.book || (source === SOURCE_LIVE ? "Unspecified Book" : "ESPN Scoreboard")),
        providerId: primaryBook?.providerId ?? null,
        homeMl, awayMl, spread, total, overUnder: total,
        openHomeMl, openAwayMl, openSpread, openTotal,
        closeHomeMl, closeAwayMl, closeSpread, closeTotal,
        sourceQuoteAt: parseTimestamp(g.sourceQuoteAt ?? g.quoteTs ?? null)
      }];
    }

    const startTimestamp = Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : 0;
    const archiveKind = options.archiveKind || (source === SOURCE_ESPN_ARCHIVE ? "espn-core-open-close" : "live-poll");
    const capturedAtMs = Number.isFinite(Number(options.capturedAtMs)) && Number(options.capturedAtMs) > 0
      ? Number(options.capturedAtMs)
      : (Number.isFinite(Number(nowMs)) && Number(nowMs) > 0 ? Number(nowMs) : Date.now());
    const isPregame = options.isPregame !== undefined
      ? Boolean(options.isPregame)
      : (startTimestamp > 0 ? capturedAtMs < startTimestamp - 60000 : true);
    const open = (openHomeMl !== null || openAwayMl !== null || openSpread !== null || openTotal !== null)
      ? { homeMl: openHomeMl, awayMl: openAwayMl, spread: openSpread, total: openTotal }
      : null;
    const close = (closeHomeMl !== null || closeAwayMl !== null || closeSpread !== null || closeTotal !== null)
      ? { homeMl: closeHomeMl, awayMl: closeAwayMl, spread: closeSpread, total: closeTotal }
      : null;
    const hasOpenClose = Boolean(open && close && open.homeMl !== null && open.awayMl !== null &&
      close.homeMl !== null && close.awayMl !== null);
    const providerCount = finiteNumber(g.oddsConsensus?.providerCount ?? g.providerCount);
    const dispersionBps = finiteNumber(g.oddsConsensus?.dispersionBps ?? g.dispersionBps);
    const archiveId = options.archiveId || recordIdFor(eventId, capturedAtMs, archiveKind);
    const sport = String(g.sport || "unknown").toLowerCase();
    const league = String(g.league || "Unknown").toUpperCase();
    const matchup = (g.awayFull || g.away || g.homeFull || g.home)
      ? `${g.awayFull || g.away || "AWAY"} @ ${g.homeFull || g.home || "HOME"}`
      : "";
    return {
      archiveId,
      eventId,
      sport,
      league,
      matchup,
      startTimestamp: startTimestamp || null,
      capturedAtMs,
      source,
      archiveKind,
      isPregame,
      providerCount: providerCount !== null && providerCount > 0 ? Math.round(providerCount) : books.length,
      dispersionBps: dispersionBps !== null ? dispersionBps : 0,
      primary: { homeMl, awayMl, spread, total },
      open,
      close,
      hasOpenClose,
      books,
      status: String(g.status || ""),
      completed: Boolean(g.completed),
      homeScore: finiteNumber(g.homeScore),
      awayScore: finiteNumber(g.awayScore)
    };
  }

  function addToSummary(rec) {
    initState();
    const s = _summary;
    s.recordCount += 1;
    if (!_eventIds.has(rec.eventId)) {
      _eventIds.add(rec.eventId);
      s.eventCount += 1;
    }
    const bookCount = Array.isArray(rec.books) ? rec.books.length : 0;
    s.bookQuoteCount += bookCount;
    s.sourceCounts[rec.source] = (s.sourceCounts[rec.source] || 0) + 1;
    s.sportCounts[rec.sport] = (s.sportCounts[rec.sport] || 0) + 1;
    const lk = `${rec.sport}|${rec.league}`;
    const le = s.leagueCounts[lk] || { sport: rec.sport, league: rec.league, records: 0, bookQuotes: 0 };
    le.records += 1;
    le.bookQuotes += bookCount;
    s.leagueCounts[lk] = le;
    if (rec.hasOpenClose) s.recordsWithOpenClose += 1;
    if (rec.isPregame) s.pregameRecords += 1;
    if (s.oldestCapturedAtMs === null || rec.capturedAtMs < s.oldestCapturedAtMs) s.oldestCapturedAtMs = rec.capturedAtMs;
    if (s.newestCapturedAtMs === null || rec.capturedAtMs > s.newestCapturedAtMs) s.newestCapturedAtMs = rec.capturedAtMs;
    s.updatedAt = Date.now();
  }

  function rememberId(id) {
    if (!id || _recentIdSet.has(id)) return;
    _recentIdSet.add(id);
    _recentIds.push(id);
    if (_recentIds.length > RECENT_ID_LIMIT) {
      const dropped = _recentIds.shift();
      if (dropped) _recentIdSet.delete(dropped);
    }
  }

  function storeRecord(rec) {
    if (_recentIdSet.has(rec.archiveId)) return false;
    rememberId(rec.archiveId);
    addToSummary(rec);
    if (!_memoryIds.has(rec.archiveId)) {
      _memoryIds.add(rec.archiveId);
      _memory.push(rec);
      if (_memory.length > MEMORY_LIMIT) {
        const old = _memory.shift();
        if (old) _memoryIds.delete(old.archiveId);
      }
    }
    return true;
  }

  function recordGames(games = [], nowMs = Date.now(), source = SOURCE_LIVE, options = {}) {
    initState();
    const list = Array.isArray(games) ? games : [];
    const added = [];
    for (const g of list) {
      const rec = buildRecord(g, nowMs, source, options);
      if (!rec) continue;
      if (storeRecord(rec)) added.push(rec);
    }
    if (added.length) {
      persistRecords(added);
      persistMeta();
    }
    return added.length;
  }

  function recordEspnArchiveGames(games = [], nowMs = Date.now()) {
    initState();
    const list = Array.isArray(games) ? games : [];
    const added = [];
    for (const g of list) {
      if (!g || typeof g !== "object") continue;
      const startTs = Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : 0;
      const coreSourced = g.archiveOddsSource === "espn-core";
      const archiveKind = coreSourced ? "espn-core-open-close" : "espn-scoreboard-snapshot";
      const source = coreSourced ? SOURCE_ESPN_ARCHIVE : SOURCE_SCOREBOARD_ARCHIVE;
      const capturedAtMs = coreSourced ? (startTs || nowMs) : nowMs;
      // Key ids on event id plus start time so re-syncs stay idempotent even when start time is missing.
      const archiveId = recordIdFor(String(g.id), startTs, archiveKind);
      const rec = buildRecord(g, nowMs, source, {
        archiveKind,
        archiveId,
        capturedAtMs,
        isPregame: coreSourced
      });
      if (!rec) continue;
      if (storeRecord(rec)) added.push(rec);
    }
    if (added.length) {
      persistRecords(added);
      persistMeta();
    }
    return added;
  }

  function getSummary() {
    initState();
    const s = _summary;
    return {
      schema: SCHEMA,
      recordCount: s.recordCount,
      eventCount: s.eventCount,
      bookQuoteCount: s.bookQuoteCount,
      recordsWithOpenClose: s.recordsWithOpenClose,
      pregameRecords: s.pregameRecords,
      sourceCounts: { ...s.sourceCounts },
      sportCounts: { ...s.sportCounts },
      leagueCounts: clone(s.leagueCounts),
      oldestCapturedAtMs: s.oldestCapturedAtMs,
      newestCapturedAtMs: s.newestCapturedAtMs,
      lastSyncAt: s.lastSyncAt,
      lastSyncResult: s.lastSyncResult ? { ...s.lastSyncResult } : null,
      updatedAt: s.updatedAt,
      sources: Object.keys(s.sourceCounts),
      topLeagues: Object.values(s.leagueCounts)
        .map(x => ({ ...x }))
        .sort((a, b) => (b.records - a.records) || String(a.league).localeCompare(String(b.league)))
        .slice(0, 12)
    };
  }

  async function getRecords(options = {}) {
    initState();
    const eventId = options && options.eventId !== undefined && options.eventId !== null ? String(options.eventId) : null;
    const limitRaw = Number(options && options.limit);
    const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.floor(limitRaw) : 5000;
    let rows = [];
    if (typeof indexedDB !== "undefined" && indexedDB) {
      const db = await openDb();
      if (db) {
        rows = await new Promise((resolve) => {
          try {
            const tx = db.transaction([STORE], "readonly");
            const store = tx.objectStore(STORE);
            const req = eventId ? store.index("by_event").getAll(eventId) : store.getAll();
            req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
            req.onerror = () => resolve([]);
          } catch (_) { resolve([]); }
        });
      }
    }
    const byId = new Map();
    for (const r of rows) if (r && r.archiveId) byId.set(r.archiveId, r);
    for (const r of _memory) {
      if (!r || !r.archiveId) continue;
      if (eventId && r.eventId !== eventId) continue;
      byId.set(r.archiveId, r);
    }
    return Array.from(byId.values())
      .sort((a, b) => (a.capturedAtMs || 0) - (b.capturedAtMs || 0))
      .slice(-limit);
  }

  async function exportArchive() {
    const records = await getRecords({ limit: 100000 });
    return {
      schema: SCHEMA,
      exportedAt: new Date().toISOString(),
      summary: getSummary(),
      records
    };
  }

  function importArchive(payload, options = {}) {
    initState();
    const opts = options && typeof options === "object" ? options : {};
    const list = Array.isArray(payload)
      ? payload
      : (payload && Array.isArray(payload.records) ? payload.records : []);
    const added = [];
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const rec = clone(raw);
      if (!rec.archiveId || typeof rec.archiveId !== "string") continue;
      if (!rec.schema) rec.schema = SCHEMA;
      if (!rec.eventId) {
        rec.eventId = `${rec.sport || "unknown"}|${rec.league || "unknown"}|${rec.archiveId}`;
      }
      if (!Number.isFinite(Number(rec.capturedAtMs))) {
        const ts = parseTimestamp(rec.capturedAt);
        if (ts !== null) rec.capturedAtMs = ts;
      }
      rec.capturedAtMs = Number(rec.capturedAtMs) || 0;
      if (!Array.isArray(rec.books)) rec.books = [];
      if (opts.source && typeof opts.source === "string") rec.source = opts.source;
      if (storeRecord(rec)) added.push(rec);
    }
    const seedSummary = payload && !Array.isArray(payload) && payload.summary && typeof payload.summary === "object"
      ? payload.summary : null;
    if (seedSummary && opts.adoptSummary !== false) {
      const seedSync = Number(seedSummary.lastSyncAt) || 0;
      if (seedSync > 0 && (!_summary.lastSyncAt || seedSync > _summary.lastSyncAt)) {
        _summary.lastSyncAt = seedSync;
        _summary.lastSyncResult = seedSummary.lastSyncResult && typeof seedSummary.lastSyncResult === "object"
          ? Object.assign({}, seedSummary.lastSyncResult) : null;
      }
    }
    if (added.length || seedSummary) {
      if (added.length) persistRecords(added);
      persistMeta();
    }
    return added.length;
  }

  async function clearArchive() {
    // Let queued IndexedDB writes finish first so an old write cannot land after the clear.
    await flushArchive();
    try {
      const ls = getStorage();
      if (ls) ls.removeItem(META_KEY);
    } catch (_) {}
    _memory = [];
    _memoryIds = new Set();
    _recentIds = [];
    _recentIdSet = new Set();
    _eventIds = new Set();
    _summary = emptySummary();
    if (typeof indexedDB !== "undefined" && indexedDB) {
      const db = await openDb();
      if (db) {
        await new Promise((resolve) => {
          try {
            const tx = db.transaction([STORE], "readwrite");
            tx.objectStore(STORE).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => resolve();
            tx.onabort = () => resolve();
          } catch (_) { resolve(); }
        });
      }
    }
    return true;
  }

  function computeDataHealth(games = [], summary = null, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const nowMs = finiteNumber(opts.nowMs) !== null ? Number(opts.nowMs) : Date.now();
    const maxQuoteAgeMsRaw = finiteNumber(opts.maxQuoteAgeMs);
    const maxQuoteAgeMs = maxQuoteAgeMsRaw !== null && maxQuoteAgeMsRaw >= 0 ? maxQuoteAgeMsRaw : DEFAULT_MAX_QUOTE_AGE_MS;
    const list = Array.isArray(games) ? games.filter(g => g && typeof g === "object") : [];
    const state = _host.getState ? (_host.getState() || {}) : {};
    const summaryData = summary && typeof summary === "object" ? summary : getSummary();
    const pregameSnapshots = opts.pregameSnapshots || state.pregameSnapshots || {};
    const providerSync = opts.providerSync || state.providerSync || {};

    let gamesWithOdds = 0, gamesWithMl = 0, gamesWithSpread = 0, gamesWithTotal = 0, gamesComplete = 0, multiBookGames = 0;
    let bookQuotes = 0, missingTimestampCount = 0, staleQuoteCount = 0;
    let ageSumMs = 0, ageCount = 0, maxAgeMs = 0;
    for (const g of list) {
      const allOdds = Array.isArray(g.allOdds) ? g.allOdds.filter(b => b && typeof b === "object") : [];
      const primaryRaw = allOdds.find(b => String(b.providerId) === "58") || allOdds[0] || null;
      const primaryBook = primaryRaw ? normalizeBook(primaryRaw) : null;
      const homeMl = validOdds(g.homeMl) ?? primaryBook?.homeMl ?? null;
      const awayMl = validOdds(g.awayMl) ?? primaryBook?.awayMl ?? null;
      const spread = finiteNumber(g.homeSpread ?? g.spread) ?? primaryBook?.spread ?? null;
      const total = finiteNumber(g.overUnder ?? g.total) ?? primaryBook?.total ?? null;
      if (homeMl === null && awayMl === null && spread === null && total === null) continue;
      gamesWithOdds++;
      if (homeMl !== null && awayMl !== null) gamesWithMl++;
      if (spread !== null) gamesWithSpread++;
      if (total !== null) gamesWithTotal++;
      if (homeMl !== null && awayMl !== null && spread !== null && total !== null) gamesComplete++;
      if (allOdds.length >= 2) multiBookGames++;
      const rawBooks = allOdds.length ? allOdds : [{ sourceQuoteAt: g.sourceQuoteAt ?? g.quoteTs ?? null }];
      for (const raw of rawBooks) {
        bookQuotes++;
        const rawTs = raw.sourceQuoteAt ?? raw.quoteTs ?? raw.providerTimestamp ?? raw.lastUpdate ?? raw.updatedAt ??
          (allOdds.length ? null : (g.sourceQuoteAt ?? g.quoteTs ?? null));
        const ts = parseTimestamp(rawTs);
        if (ts === null || ts > nowMs + 5 * 60000) { missingTimestampCount++; continue; }
        const age = Math.max(0, nowMs - ts);
        ageSumMs += age;
        ageCount++;
        if (age > maxAgeMs) maxAgeMs = age;
        if (age > maxQuoteAgeMs) staleQuoteCount++;
      }
    }

    const snapshotEntries = Object.values(pregameSnapshots || {});
    const snapshotCount = snapshotEntries.length;
    const frozenSnapshotCount = snapshotEntries.filter(s => s && s.frozen).length;
    const providerErrorCount = Object.values(providerSync || {}).filter(v => v && v.status === "error").length;
    const archiveRecords = Number(summaryData.recordCount) || 0;
    const archiveEvents = Number(summaryData.eventCount) || 0;
    const archiveBooks = Number(summaryData.bookQuoteCount) || 0;
    const lastSyncAt = summaryData.lastSyncAt || null;
    const lastSyncResult = summaryData.lastSyncResult || null;

    const coverageRatio = list.length
      ? (0.45 * (gamesWithMl / list.length) + 0.25 * (gamesWithSpread / list.length) +
         0.20 * (gamesWithTotal / list.length) + 0.10 * (gamesComplete / list.length))
      : 0;
    const freshRatio = bookQuotes > 0
      ? Math.max(0, 1 - (staleQuoteCount + missingTimestampCount) / bookQuotes)
      : 0;
    const multiRatio = gamesWithOdds > 0 ? Math.min(1, multiBookGames / gamesWithOdds) : 0;
    const archiveScore = archiveRecords > 0
      ? Math.min(20, 8 + Math.min(6, archiveEvents * 1.2) + (lastSyncAt ? 6 : 0))
      : 0;
    const score = Math.round(Math.max(0, Math.min(100,
      coverageRatio * 40 + multiRatio * 20 + freshRatio * 20 + archiveScore
    )));
    const grade = score >= 85 ? "A" : score >= 70 ? "B" : score >= 55 ? "C" : score >= 40 ? "D" : "F";
    const flags = [];
    if (!list.length) flags.push("No games loaded");
    if (list.length && gamesWithOdds === 0) flags.push("No live odds on loaded games");
    else if (list.length && gamesWithOdds / list.length < 0.8) flags.push(`Only ${gamesWithOdds}/${list.length} games have odds`);
    if (gamesWithOdds > 0 && multiRatio < 0.5) flags.push("Low multi-book coverage");
    if (missingTimestampCount > 0) flags.push(`${missingTimestampCount} book quotes missing provider timestamp`);
    if (staleQuoteCount > 0) flags.push(`${staleQuoteCount} stale book quotes older than ${Math.max(1, Math.round(maxQuoteAgeMs / 60000))}m`);
    if (!archiveRecords) flags.push("Local odds archive is empty — sync ESPN archive");
    if (providerErrorCount > 0) flags.push(`${providerErrorCount} provider error(s)`);
    if (lastSyncResult && Number(lastSyncResult.errorCount) > 0) flags.push(`Last archive sync had ${lastSyncResult.errorCount} fetch error(s)`);
    const status = flags.length === 0 ? "healthy" : score >= 60 ? "watch" : "degraded";
    return {
      generatedAt: nowMs,
      games: list.length,
      gamesWithOdds,
      gamesWithoutOdds: Math.max(0, list.length - gamesWithOdds),
      gamesWithMl,
      gamesWithSpread,
      gamesWithTotal,
      gamesComplete,
      completePct: list.length ? roundTo((gamesComplete / list.length) * 100, 1) : 0,
      multiBookGames,
      multiBookPct: gamesWithOdds ? roundTo((multiBookGames / gamesWithOdds) * 100, 1) : 0,
      bookQuotes,
      booksMissingTimestamp: missingTimestampCount,
      staleBooks: staleQuoteCount,
      avgQuoteAgeSec: ageCount ? roundTo(ageSumMs / ageCount / 1000, 1) : null,
      maxQuoteAgeSec: ageCount ? roundTo(maxAgeMs / 1000, 1) : null,
      freshQuotePct: bookQuotes ? roundTo(freshRatio * 100, 1) : 0,
      maxQuoteAgeMs,
      snapshotCount,
      frozenSnapshotCount,
      providerErrorCount,
      archive: {
        records: archiveRecords,
        events: archiveEvents,
        books: archiveBooks,
        recordsWithOpenClose: Number(summaryData.recordsWithOpenClose) || 0,
        lastSyncAt,
        lastSyncResult,
        sources: summaryData.sources || Object.keys(summaryData.sourceCounts || {})
      },
      score,
      grade,
      status,
      flags
    };
  }

  function getHealth(options = {}) {
    const state = _host.getState ? (_host.getState() || {}) : {};
    return computeDataHealth(state.scores || [], getSummary(), {
      nowMs: options && options.nowMs !== undefined ? options.nowMs : Date.now(),
      pregameSnapshots: state.pregameSnapshots,
      providerSync: state.providerSync,
      ...(options || {})
    });
  }

  function fallbackYyyymmddOffset(days = 0, nowMs = Date.now()) {
    const d = new Date(nowMs + Number(days || 0) * 86400000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}${m}${day}`;
  }

  async function fetchEspnArchive(daysBack = 14, options = {}) {
    if (typeof _host.fetchJsonWithTimeout !== "function" || typeof _host.fetchEspnEventOdds !== "function") {
      throw new Error("Odds archive host fetchers are not configured");
    }
    const opts = options && typeof options === "object" ? options : {};
    const days = Math.max(1, Math.min(60, Math.floor(Number(daysBack) || 14)));
    const nowMs = finiteNumber(opts.nowMs) !== null ? Number(opts.nowMs) : Date.now();
    const state = _host.getState ? (_host.getState() || {}) : {};
    const category = opts.category || "all";
    const allLeagues = Array.isArray(_host.ALL_ESPN_LEAGUES) ? _host.ALL_ESPN_LEAGUES : [];
    // ESPN Site v2 has no scoreboard feed for esports (HTTP 400); skip it so sync error counts stay truthful.
    const scoreboardLeagues = allLeagues.filter(l => l && l.sportCat !== "esports");
    const targets = category === "all" ? scoreboardLeagues.slice() : scoreboardLeagues.filter(l => l.sportCat === category);
    const result = {
      ok: false, daysBack: days, dates: [], fetchedGames: 0, concludedGames: 0,
      archivedRecords: 0, oddsGames: 0, oddsLookups: 0, oddsLookupsSkipped: 0,
      errorCount: 0, errors: [], summary: null
    };
    if (!targets.length) {
      if (typeof _host.log === "function") _host.log("ARCHIVE", `No ESPN leagues configured for category "${category}".`, "warn");
      return result;
    }
    const offsetFn = typeof _host.yyyymmddOffset === "function"
      ? (d) => _host.yyyymmddOffset(d)
      : (d) => fallbackYyyymmddOffset(d, nowMs);
    const dates = [];
    for (let d = 0; d < days; d++) dates.push(offsetFn(-d));
    result.dates = dates;
    const scoreboardLimit = Number(_host.ESPN_SCOREBOARD_LIMIT) || 50;
    const tasks = [];
    for (const cfg of targets) {
      const base = `https://site.web.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard`;
      for (const dt of dates) tasks.push({ cfg, url: `${base}?dates=${dt}&limit=${scoreboardLimit}` });
    }
    const dsConcRaw = Number(state.dataSettings && state.dataSettings.maxConcurrency);
    const concurrency = Math.max(2, Math.min(12, Number.isFinite(dsConcRaw) && dsConcRaw > 0 ? dsConcRaw : 8));
    const timeoutRaw = Number(state.dataSettings && state.dataSettings.requestTimeoutMs);
    const timeoutMs = Math.max(2000, Math.min(15000, Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 6500));
    const errors = [];
    let errorTotal = 0;
    const gamesById = new Map();
    let done = 0;
    const mapConcurrent = typeof _host.mapWithConcurrency === "function"
      ? _host.mapWithConcurrency
      : async (items, _limit, fn) => { for (const item of items) await fn(item); };
    try { _host.setProgress(5, `ESPN archive: fetching ${days}d of scoreboards (${tasks.length} requests)...`, true); } catch (_) {}
    await mapConcurrent(tasks, concurrency, async (task) => {
      try {
        const json = await _host.fetchJsonWithTimeout(task.url, timeoutMs);
        if (typeof _host.parseEspnScoreboard === "function") {
          const parsed = _host.parseEspnScoreboard(json, task.cfg.sportCat, task.cfg.label, task.cfg.league);
          if (Array.isArray(parsed)) {
            for (const g of parsed) if (g && g.id) gamesById.set(String(g.id), g);
          }
        }
      } catch (err) {
        errorTotal++;
        if (errors.length < 20) errors.push(String(err && err.message ? err.message : err));
      }
      done++;
      if (done % 10 === 0) {
        const pct = 5 + Math.round((done / Math.max(1, tasks.length)) * 65);
        try { _host.setProgress(pct, `ESPN archive fetch ${done}/${tasks.length}...`, true); } catch (_) {}
      }
    });
    const fetchedGames = Array.from(gamesById.values());
    result.fetchedGames = fetchedGames.length;
    const concluded = fetchedGames.filter(g => isConcludedGame(g));
    result.concludedGames = concluded.length;
    const maxOddsGamesRaw = Number(opts.maxOddsGames);
    const maxOddsGames = Number.isFinite(maxOddsGamesRaw) && maxOddsGamesRaw > 0 ? Math.floor(maxOddsGamesRaw) : 120;
    const needOddsAll = concluded.filter(g =>
      validOdds(g.homeMl) === null || validOdds(g.awayMl) === null ||
      !Array.isArray(g.allOdds) || !g.allOdds.length ||
      validOdds(g.openHomeMl) === null || validOdds(g.openAwayMl) === null
    );
    const needOdds = needOddsAll.slice(0, maxOddsGames);
    result.oddsLookups = needOdds.length;
    result.oddsLookupsSkipped = Math.max(0, needOddsAll.length - needOdds.length);
    let oddsGames = 0;
    if (needOdds.length) {
      try { _host.setProgress(78, `ESPN archive: fetching Core v2 odds (${needOdds.length} games)...`, true); } catch (_) {}
      await mapConcurrent(needOdds, Math.min(6, concurrency), async (g) => {
        try {
          const cfg = {
            sport: g.espnSport || (_host.SPORT_CONFIG && _host.SPORT_CONFIG[g.sport] && _host.SPORT_CONFIG[g.sport].sport) || g.sport,
            league: g.espnLeague || (_host.SPORT_CONFIG && _host.SPORT_CONFIG[g.sport] && _host.SPORT_CONFIG[g.sport].league) || String(g.league || "").toLowerCase(),
            label: g.league
          };
          const bookOdds = await _host.fetchEspnEventOdds(g, cfg, {
            onError: (err) => {
              errorTotal++;
              if (errors.length < 20) errors.push(String(err && err.message ? err.message : err));
            }
          });
          if (Array.isArray(bookOdds) && bookOdds.length) {
            g.allOdds = bookOdds;
            if (typeof _host.aggregateMultiBookProviders === "function") {
              try {
                const cons = _host.aggregateMultiBookProviders(bookOdds);
                if (cons) g.oddsConsensus = Object.assign({}, cons, { isSynthetic: true });
              } catch (_) {}
            }
            const primary = bookOdds.find(b => b && String(b.providerId) === "58") || bookOdds[0] || null;
            if (primary) {
              if (validOdds(primary.homeMl) !== null && validOdds(primary.awayMl) !== null) {
                g.homeMl = primary.homeMl;
                g.awayMl = primary.awayMl;
                g.hasRealMl = true;
              }
              const sp = finiteNumber(primary.spread ?? primary.homeSpread);
              if (sp !== null) g.homeSpread = sp;
              const tot = finiteNumber(primary.overUnder ?? primary.total);
              if (tot !== null) g.overUnder = tot;
              if (validOdds(primary.openHomeMl) !== null && validOdds(primary.openAwayMl) !== null) {
                g.openHomeMl = primary.openHomeMl;
                g.openAwayMl = primary.openAwayMl;
                // Keep missing open lines null; never copy the closing spread/total into the opener.
                const openSpread = finiteNumber(primary.openSpread);
                const openTotal = finiteNumber(primary.openTotal);
                if (openSpread !== null) g.openSpread = openSpread;
                if (openTotal !== null) g.openTotal = openTotal;
              }
              const closeH = validOdds(primary.closeHomeMl) ?? validOdds(primary.homeMl);
              const closeA = validOdds(primary.closeAwayMl) ?? validOdds(primary.awayMl);
              if (closeH !== null && closeA !== null) {
                g.closeHomeMl = closeH;
                g.closeAwayMl = closeA;
                g.closeSpread = finiteNumber(primary.closeSpread) ?? g.homeSpread ?? null;
                g.closeTotal = finiteNumber(primary.closeTotal) ?? g.overUnder ?? null;
              }
              g.source = g.source || "ESPN";
              g.archiveOddsSource = "espn-core";
              oddsGames++;
            }
          }
        } catch (err) {
          errorTotal++;
          if (errors.length < 20) errors.push(String(err && err.message ? err.message : err));
        }
      });
    }
    result.oddsGames = oddsGames;
    const archiveCandidates = concluded.filter(g => {
      const rawPrimary = Array.isArray(g.allOdds) && g.allOdds.length
        ? (g.allOdds.find(x => x && String(x.providerId) === "58") || g.allOdds[0])
        : null;
      const b = rawPrimary ? normalizeBook(rawPrimary) : null;
      return validOdds(g.homeMl) !== null || validOdds(g.awayMl) !== null ||
        finiteNumber(g.homeSpread ?? g.spread) !== null || finiteNumber(g.overUnder) !== null || Boolean(b);
    });
    const added = recordEspnArchiveGames(archiveCandidates, nowMs);
    result.archivedRecords = added.length;
    result.errorCount = errorTotal;
    result.errors = errors;
    initState();
    _summary.lastSyncAt = nowMs;
    _summary.lastSyncResult = {
      at: nowMs,
      daysBack: days,
      fetchedGames: result.fetchedGames,
      concludedGames: result.concludedGames,
      archivedRecords: added.length,
      oddsGames,
      oddsLookups: result.oddsLookups,
      oddsLookupsSkipped: result.oddsLookupsSkipped,
      errorCount: errorTotal,
      dates: dates.length
    };
    result.summary = getSummary();
    persistMeta();
    if (typeof _host.ingestArchiveGames === "function" && archiveCandidates.length) {
      try { _host.ingestArchiveGames(archiveCandidates, { source: SOURCE_ESPN_ARCHIVE }); } catch (_) {}
    }
    result.ok = result.fetchedGames > 0 || added.length > 0;
    try { _host.setProgress(100, `ESPN archive sync complete: ${added.length} records`, true); } catch (_) {}
    return result;
  }

  return Object.freeze({
    SCHEMA,
    META_KEY,
    configure,
    recordGames,
    recordEspnArchiveGames,
    getSummary,
    getHealth,
    computeDataHealth,
    getRecords,
    exportArchive,
    clearArchive,
    importArchive,
    fetchEspnArchive,
    flushArchive,
    parseTimestamp
  });
});
