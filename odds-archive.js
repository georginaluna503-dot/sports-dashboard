/* ═══════════════════════════════════════════════════════════════════════
 * odds-archive.js — Local Odds Archive, Data Health & ESPN Backfill (UMD)
 *
 * Developer Notes:
 * - Orchestrator for the local odds archive. Pure helpers live in
 *   odds-archive-utils.js; IndexedDB/memory persistence lives in
 *   odds-archive-store.js. This file owns summary/meta state, record building,
 *   import/export, retention pruning, quota reporting and ESPN backfill.
 * - Live polls feed the archive through DataFeeds.recordClientOddsSnapshots.
 * - fetchEspnArchive() backfills completed games from public ESPN scoreboards
 *   and ESPN Core v2 event odds. It never fabricates prices for missing games.
 * - pruneArchive() enforces age/record caps and rebuilds the summary from the
 *   records that remain; getQuota() reports local storage pressure.
 * ═══════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./odds-archive-utils.js"), require("./odds-archive-store.js"));
  } else {
    root.OddsArchive = factory(root.OddsArchiveUtils, root.OddsArchiveStore);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (U, StoreModule) {
  "use strict";

  const SCHEMA = U.SCHEMA;
  const META_KEY = U.META_KEY;
  const RECENT_ID_LIMIT = U.RECENT_ID_LIMIT;
  const MAX_BOOKS_PER_RECORD = U.MAX_BOOKS_PER_RECORD;
  const SOURCE_LIVE = U.SOURCE_LIVE;
  const SOURCE_ESPN_ARCHIVE = U.SOURCE_ESPN_ARCHIVE;
  const SOURCE_SCOREBOARD_ARCHIVE = U.SOURCE_SCOREBOARD_ARCHIVE;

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
    ingestArchiveGames: null,
    onSeedImported: null
  };

  const _store = StoreModule.createStore();
  let _eventIds = new Set();
  let _recentIds = [];
  let _recentIdSet = new Set();
  let _summary = null;
  let _lastImportResult = null;

  function configure(opts = {}) {
    _host = Object.assign({}, _host, opts || {});
  }

  function getStorage() {
    try { if (_host && _host.storage) return _host.storage; } catch (_) {}
    try { if (typeof localStorage !== "undefined" && localStorage) return localStorage; } catch (_) {}
    return null;
  }

  function initState() {
    if (_summary) return;
    _summary = U.emptySummary();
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
      _summary = Object.assign(U.emptySummary(), meta.summary);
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

  function flushArchive() { return _store.flush(); }

  function isConcludedGame(g) {
    if (typeof _host.isGameConcluded === "function") {
      try { return Boolean(_host.isGameConcluded(g)); } catch (_) {}
    }
    if (!g) return false;
    if (g.completed === true) return true;
    const st = String(g.statusState || g.status || "").toLowerCase();
    return st === "post" || st === "final" || st === "completed" || /\b(final|completed|full time)\b/.test(st);
  }

  const normalizeBook = U.normalizeBook;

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

    const homeMl = U.validOdds(g.homeMl) ?? primaryBook?.homeMl ?? null;
    const awayMl = U.validOdds(g.awayMl) ?? primaryBook?.awayMl ?? null;
    const drawMl = U.validOdds(g.drawMl) ?? primaryBook?.drawMl ?? null;
    const spread = U.finiteNumber(g.homeSpread ?? g.spread) ?? primaryBook?.spread ?? null;
    const total = U.finiteNumber(g.overUnder ?? g.total) ?? primaryBook?.total ?? null;
    const openHomeMl = U.validOdds(g.openHomeMl ?? primaryBook?.openHomeMl) ?? U.validOdds(snap?.openHomeMl) ?? null;
    const openAwayMl = U.validOdds(g.openAwayMl ?? primaryBook?.openAwayMl) ?? U.validOdds(snap?.openAwayMl) ?? null;
    const openDrawMl = U.validOdds(g.openDrawMl ?? primaryBook?.openDrawMl) ?? U.validOdds(snap?.openDrawMl) ?? null;
    const openSpread = U.finiteNumber(g.openSpread ?? primaryBook?.openSpread) ?? U.finiteNumber(snap?.openSpread);
    const openTotal = U.finiteNumber(g.openTotal ?? primaryBook?.openTotal) ?? U.finiteNumber(snap?.openTotal);
    const closeHomeMl = U.validOdds(g.closeHomeMl ?? primaryBook?.closeHomeMl);
    const closeAwayMl = U.validOdds(g.closeAwayMl ?? primaryBook?.closeAwayMl);
    const closeDrawMl = U.validOdds(g.closeDrawMl ?? primaryBook?.closeDrawMl);
    const closeSpread = U.finiteNumber(g.closeSpread ?? primaryBook?.closeSpread);
    const closeTotal = U.finiteNumber(g.closeTotal ?? primaryBook?.closeTotal);
    const hasAnyPrice = homeMl !== null || awayMl !== null || drawMl !== null || spread !== null || total !== null ||
      openHomeMl !== null || openAwayMl !== null || openDrawMl !== null ||
      closeHomeMl !== null || closeAwayMl !== null || closeDrawMl !== null;
    if (!hasAnyPrice) return null;

    if (!books.length) {
      books = [{
        book: String(g.bookName || primaryBook?.book || (source === SOURCE_LIVE ? "Unspecified Book" : "ESPN Scoreboard")),
        providerId: primaryBook?.providerId ?? null,
        homeMl, awayMl, drawMl, spread, total, overUnder: total,
        openHomeMl, openAwayMl, openDrawMl, openSpread, openTotal,
        closeHomeMl, closeAwayMl, closeDrawMl, closeSpread, closeTotal,
        sourceQuoteAt: U.parseTimestamp(g.sourceQuoteAt ?? g.quoteTs ?? null)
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
    const open = (openHomeMl !== null || openAwayMl !== null || openDrawMl !== null || openSpread !== null || openTotal !== null)
      ? { homeMl: openHomeMl, awayMl: openAwayMl, drawMl: openDrawMl, spread: openSpread, total: openTotal }
      : null;
    const close = (closeHomeMl !== null || closeAwayMl !== null || closeDrawMl !== null || closeSpread !== null || closeTotal !== null)
      ? { homeMl: closeHomeMl, awayMl: closeAwayMl, drawMl: closeDrawMl, spread: closeSpread, total: closeTotal }
      : null;
    const hasOpenClose = Boolean(open && close && open.homeMl !== null && open.awayMl !== null &&
      close.homeMl !== null && close.awayMl !== null);
    const providerCount = U.finiteNumber(g.oddsConsensus?.providerCount ?? g.providerCount);
    const dispersionBps = U.finiteNumber(g.oddsConsensus?.dispersionBps ?? g.dispersionBps);
    const archiveId = options.archiveId || U.recordIdFor(eventId, capturedAtMs, archiveKind);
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
      primary: { homeMl, awayMl, drawMl, spread, total },
      open,
      close,
      hasOpenClose,
      books,
      status: String(g.status || ""),
      modelProbHome: U.finiteNumber(snap?.modelProbHome ?? g.modelProbHome ?? g.mlHomeProb),
      modelProbCapturedAt: U.parseTimestamp(snap?.capturedAt ?? g.sourceQuoteAt ?? null),
      completed: Boolean(g.completed),
      homeScore: U.finiteNumber(g.homeScore),
      awayScore: U.finiteNumber(g.awayScore),
      schema: SCHEMA
    };
  }

  function addToSummary(rec) {
    initState();
    U.applyRecordToSummary(_summary, rec, _eventIds);
    _summary.updatedAt = Date.now();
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
    _store.memoryAdd(rec);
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
      _store.persistRecords(added);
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
      const archiveId = U.recordIdFor(String(g.id), startTs, archiveKind);
      const rec = buildRecord(g, nowMs, source, { archiveKind, archiveId, capturedAtMs, isPregame: coreSourced });
      if (!rec) continue;
      if (storeRecord(rec)) added.push(rec);
    }
    if (added.length) {
      _store.persistRecords(added);
      persistMeta();
    }
    return added;
  }

  // Archive live Pinnacle sharp-feed snapshots so repeated syncs build real
  // move history for book-leadership weights. Opening and latest lines are
  // logged at their observed capture times; no prices are invented.
  function recordSharpFeedSnapshots(feed, nowMs = Date.now()) {
    initState();
    const events = Array.isArray(feed) ? feed : (feed && Array.isArray(feed.events) ? feed.events : []);
    if (!events.length) return 0;
    const added = [], seen = new Set();
    const saveLine = (ev, line, capturedAtMs, archiveKind) => {
      if (!ev || !line) return;
      const homeMl = U.validOdds(line.homeMl) ?? null;
      const awayMl = U.validOdds(line.awayMl) ?? null;
      const drawMl = U.validOdds(line.drawMl) ?? null;
      const spread = U.finiteNumber(line.spread);
      const total = U.finiteNumber(line.total);
      if (homeMl === null && awayMl === null && drawMl === null && spread === null && total === null) return;
      const eventKey = String(ev.eventKey || `${ev.provider || "Pinnacle"}:${ev.away || ""}@${ev.home || ""}`);
      const eventId = `sharp:${eventKey}`;
      const ts = Number.isFinite(Number(capturedAtMs)) && Number(capturedAtMs) > 0 ? Number(capturedAtMs) : nowMs;
      const sig = `${eventId}|${homeMl}|${awayMl}|${drawMl}|${spread}|${total}`;
      if (seen.has(sig)) return;
      seen.add(sig);
      const opening = ev.opening || null, closing = ev.closing || null;
      const book = {
        book: String(ev.provider || "Pinnacle"), providerName: String(ev.provider || "Pinnacle"), providerId: "pinnacle",
        homeMl, awayMl, drawMl, spread, total, overUnder: total,
        openHomeMl: U.validOdds(opening && opening.homeMl) ?? null, openAwayMl: U.validOdds(opening && opening.awayMl) ?? null,
        closeHomeMl: U.validOdds(closing && closing.homeMl) ?? null, closeAwayMl: U.validOdds(closing && closing.awayMl) ?? null,
        sourceQuoteAt: ts
      };
      const game = {
        id: eventId, sport: ev.sport || "unknown", league: ev.league || "Unknown",
        away: ev.away || "", awayFull: ev.away || "", home: ev.home || "", homeFull: ev.home || "",
        startTimestamp: ev.startMs ?? null, homeMl, awayMl, drawMl, homeSpread: spread, overUnder: total,
        allOdds: [book], source: "Pinnacle Sharp Feed", quoteTs: ts
      };
      const rec = buildRecord(game, nowMs, "Pinnacle Sharp Feed", {
        archiveKind, capturedAtMs: ts, archiveId: sig,
        isPregame: ev.startMs ? ts < Number(ev.startMs) - 60000 : true
      });
      if (rec && storeRecord(rec)) added.push(rec);
    };
    for (const ev of events) {
      if (!ev || typeof ev !== "object") continue;
      const opening = ev.opening && typeof ev.opening === "object" ? ev.opening : null;
      const latest = ev.latest && typeof ev.latest === "object" ? ev.latest : ev;
      if (opening && Number(opening.capturedAt) > 0) saveLine(ev, opening, Number(opening.capturedAt), "sharp-feed-opening");
      const latestTs = latest.capturedAt ?? ev.capturedAt ?? nowMs;
      saveLine(ev, latest, latestTs, "sharp-feed-latest");
    }
    if (added.length) {
      _store.persistRecords(added);
      persistMeta();
    }
    return added.length;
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
      leagueCounts: U.clone(s.leagueCounts),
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
    const rows = await _store.readAll(eventId);
    const byId = new Map();
    for (const r of rows) if (r && r.archiveId) byId.set(r.archiveId, r);
    for (const r of _store.memoryList()) {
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
    let rejected = 0;
    for (const raw of list) {
      const rec = U.sanitizeImportedRecord(raw);
      if (!rec) { rejected++; continue; }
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
      if (added.length) _store.persistRecords(added);
      persistMeta();
    }
    _lastImportResult = { at: Date.now(), total: list.length, added: added.length, rejected };
    return added.length;
  }
  function getLastImportResult() { return _lastImportResult ? { ..._lastImportResult } : null; }

  async function clearArchive() {
    await flushArchive();
    try {
      const ls = getStorage();
      if (ls) ls.removeItem(META_KEY);
    } catch (_) {}
    await _store.clearAll();
    _recentIds = [];
    _recentIdSet = new Set();
    _eventIds = new Set();
    _summary = U.emptySummary();
    _lastImportResult = null;
    return true;
  }

  function getMemoryRecords() {
    initState();
    return _store.memoryList().filter(r => r && r.archiveId).slice().sort((a, b) => (a.capturedAtMs || 0) - (b.capturedAtMs || 0));
  }

  async function pruneArchive(options = {}) {
    initState();
    const opts = options && typeof options === "object" ? options : {};
    const state = _host.getState ? (_host.getState() || {}) : {};
    const stateRetention = state.dataSettings && state.dataSettings.archiveRetention ? state.dataSettings.archiveRetention : {};
    const policy = U.normalizeRetention({
      maxAgeDays: opts.maxAgeDays !== undefined ? opts.maxAgeDays : stateRetention.maxAgeDays,
      maxRecords: opts.maxRecords !== undefined ? opts.maxRecords : stateRetention.maxRecords
    });
    const nowMs = U.finiteNumber(opts.nowMs) !== null ? Number(opts.nowMs) : Date.now();
    const dryRun = opts.dryRun === true;
    await flushArchive();
    const all = (await getRecords({ limit: 1000000 })).slice().sort((a, b) => (a.capturedAtMs || 0) - (b.capturedAtMs || 0));
    const cutoff = policy.maxAgeDays > 0 ? nowMs - policy.maxAgeDays * 86400000 : null;
    const ageRemoved = cutoff !== null ? all.filter(r => (r.capturedAtMs || 0) < cutoff) : [];
    let remaining = all.filter(r => !ageRemoved.includes(r));
    const countRemoved = [];
    if (policy.maxRecords > 0) {
      while (remaining.length > policy.maxRecords) countRemoved.push(remaining.shift());
    }
    const removeList = ageRemoved.concat(countRemoved);
    const base = {
      schema: "archive-prune-result-v1",
      ok: true,
      nowMs,
      dryRun,
      policy,
      scanned: all.length,
      removedByAge: ageRemoved.length,
      removedByCount: countRemoved.length,
      removed: removeList.length,
      remaining: all.length - removeList.length
    };
    if (!removeList.length || dryRun) return base;
    await _store.deleteIds(removeList.map(r => r.archiveId));
    _summary = U.buildSummaryFromRecords(remaining, _summary);
    _eventIds = new Set();
    _recentIds = [];
    _recentIdSet = new Set();
    for (const rec of remaining) {
      _eventIds.add(String(rec.eventId));
      rememberId(rec.archiveId);
    }
    persistMeta();
    return base;
  }

  async function getQuota(options = {}) {
    initState();
    const opts = options && typeof options === "object" ? options : {};
    const state = _host.getState ? (_host.getState() || {}) : {};
    const stateRetention = state.dataSettings && state.dataSettings.archiveRetention ? state.dataSettings.archiveRetention : {};
    const policy = U.normalizeRetention({
      maxAgeDays: opts.maxAgeDays !== undefined ? opts.maxAgeDays : stateRetention.maxAgeDays,
      maxRecords: opts.maxRecords !== undefined ? opts.maxRecords : stateRetention.maxRecords
    });
    const warnBytes = Math.max(1024, U.finiteNumber(opts.warnBytes) ?? 4 * 1024 * 1024);
    const metaLimitBytes = Math.max(warnBytes, U.finiteNumber(opts.metaLimitBytes) ?? 5 * 1024 * 1024);
    let metaBytes = 0;
    try {
      const ls = getStorage();
      const raw = ls ? ls.getItem(META_KEY) : null;
      metaBytes = raw ? raw.length * 2 : 0;
    } catch (_) { metaBytes = 0; }
    let storageUsage = null, storageQuota = null;
    try {
      if (typeof navigator !== "undefined" && navigator.storage && typeof navigator.storage.estimate === "function") {
        const est = await navigator.storage.estimate();
        if (est && Number.isFinite(Number(est.usage))) storageUsage = Number(est.usage);
        if (est && Number.isFinite(Number(est.quota))) storageQuota = Number(est.quota);
      }
    } catch (_) {}
    const s = getSummary();
    const estimatedBytes = Math.round(metaBytes + s.recordCount * 620);
    const metaPct = Number(((metaBytes / metaLimitBytes) * 100).toFixed(1));
    const overRecordCap = policy.maxRecords > 0 && s.recordCount > policy.maxRecords;
    const status = metaPct >= 90 ? "full" : (metaPct >= 80 || overRecordCap ? "warn" : "ok");
    return {
      schema: "archive-quota-v1",
      checkedAt: Date.now(),
      records: s.recordCount,
      events: s.eventCount,
      metaBytes,
      estimatedBytes,
      estimated: storageUsage === null,
      metaLimitBytes,
      warnBytes,
      metaPct,
      storageUsage,
      storageQuota,
      overRecordCap,
      policy,
      oldestCapturedAtMs: s.oldestCapturedAtMs,
      newestCapturedAtMs: s.newestCapturedAtMs,
      status
    };
  }

  function computeDataHealth(games = [], summary = null, options = {}) {
    const state = _host.getState ? (_host.getState() || {}) : {};
    return U.computeDataHealth(games, summary || getSummary(), options, { state });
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

  async function fetchEspnArchive(daysBack = 14, options = {}) {
    if (typeof _host.fetchJsonWithTimeout !== "function" || typeof _host.fetchEspnEventOdds !== "function") {
      throw new Error("Odds archive host fetchers are not configured");
    }
    const opts = options && typeof options === "object" ? options : {};
    const days = Math.max(1, Math.min(365, Math.floor(Number(daysBack) || 14)));
    const nowMs = U.finiteNumber(opts.nowMs) !== null ? Number(opts.nowMs) : Date.now();
    const state = _host.getState ? (_host.getState() || {}) : {};
    const category = opts.category || "all";
    const allLeagues = Array.isArray(_host.ALL_ESPN_LEAGUES) ? _host.ALL_ESPN_LEAGUES : [];
    // ESPN Site v2 has no scoreboard feed for esports (HTTP 400); skip it so sync error counts stay truthful.
    const scoreboardLeagues = allLeagues.filter(l => l && l.sportCat !== "esports");
    const targets = category === "all" ? scoreboardLeagues.slice() : scoreboardLeagues.filter(l => l.sportCat === category);
    const result = {
      ok: false, daysBack: days, dates: [], fetchedGames: 0, concludedGames: 0,
      archivedRecords: 0, oddsGames: 0, oddsLookups: 0, oddsLookupsSkipped: 0,
      errorCount: 0, errors: [], summary: null, pruned: null
    };
    if (!targets.length) {
      if (typeof _host.log === "function") _host.log("ARCHIVE", `No ESPN leagues configured for category "${category}".`, "warn");
      return result;
    }
    const offsetFn = typeof _host.yyyymmddOffset === "function"
      ? (d) => _host.yyyymmddOffset(d)
      : (d) => U.fallbackYyyymmddOffset(d, nowMs);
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
    const maxOddsGames = Number.isFinite(maxOddsGamesRaw) && maxOddsGamesRaw > 0 ? Math.floor(maxOddsGamesRaw) : 500;
    const needOddsAll = concluded.filter(g =>
      U.validOdds(g.homeMl) === null || U.validOdds(g.awayMl) === null ||
      !Array.isArray(g.allOdds) || !g.allOdds.length ||
      U.validOdds(g.openHomeMl) === null || U.validOdds(g.openAwayMl) === null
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
              if (U.validOdds(primary.homeMl) !== null && U.validOdds(primary.awayMl) !== null) {
                g.homeMl = primary.homeMl;
                g.awayMl = primary.awayMl;
                g.hasRealMl = true;
              }
              const sp = U.finiteNumber(primary.spread ?? primary.homeSpread);
              if (sp !== null) g.homeSpread = sp;
              const tot = U.finiteNumber(primary.overUnder ?? primary.total);
              if (tot !== null) g.overUnder = tot;
              const drawMl = U.validOdds(primary.drawMl);
              if (drawMl !== null) g.drawMl = drawMl;
              if (U.validOdds(primary.openHomeMl) !== null && U.validOdds(primary.openAwayMl) !== null) {
                g.openHomeMl = primary.openHomeMl;
                g.openAwayMl = primary.openAwayMl;
                // Keep missing open lines null; never copy the closing spread/total into the opener.
                const openSpread = U.finiteNumber(primary.openSpread);
                const openTotal = U.finiteNumber(primary.openTotal);
                if (openSpread !== null) g.openSpread = openSpread;
                if (openTotal !== null) g.openTotal = openTotal;
              }
              if (U.validOdds(primary.openDrawMl) !== null) g.openDrawMl = primary.openDrawMl;
              const closeH = U.validOdds(primary.closeHomeMl) ?? U.validOdds(primary.homeMl);
              const closeA = U.validOdds(primary.closeAwayMl) ?? U.validOdds(primary.awayMl);
              if (closeH !== null && closeA !== null) {
                g.closeHomeMl = closeH;
                g.closeAwayMl = closeA;
                g.closeSpread = U.finiteNumber(primary.closeSpread) ?? g.homeSpread ?? null;
                g.closeTotal = U.finiteNumber(primary.closeTotal) ?? g.overUnder ?? null;
              }
              const closeD = U.validOdds(primary.closeDrawMl) ?? U.validOdds(primary.drawMl);
              if (closeD !== null) g.closeDrawMl = closeD;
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
      return U.validOdds(g.homeMl) !== null || U.validOdds(g.awayMl) !== null ||
        U.finiteNumber(g.homeSpread ?? g.spread) !== null || U.finiteNumber(g.overUnder) !== null || Boolean(b);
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
    persistMeta();
    if (opts.autoPrune === true) {
      result.pruned = await pruneArchive({
        maxAgeDays: opts.maxAgeDays, maxRecords: opts.maxRecords, nowMs
      });
    }
    result.summary = getSummary();
    if (typeof _host.ingestArchiveGames === "function" && archiveCandidates.length) {
      try { _host.ingestArchiveGames(archiveCandidates, { source: SOURCE_ESPN_ARCHIVE }); } catch (_) {}
    }
    result.ok = result.fetchedGames > 0 || added.length > 0;
    try { _host.setProgress(100, `ESPN archive sync complete: ${added.length} records`, true); } catch (_) {}
    return result;
  }

  // The bundled seed is large (~943 KB). Load it after first paint and merge
  // missing records even when live poll data already exists, so completed
  // games gain real ESPN Core open/close odds without losing live records.
  function scheduleSeedImport(seedUrl = `./espn-archive-seed.js?v=${(typeof window !== "undefined" && window.__APP_BUILD__) || "1.26.0"}`) {
    try {
      initState();
      const root = typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null);
      if (!root || typeof document === "undefined") return false;
      const mergeSeed = () => {
        try {
          if (!root.ESPN_ARCHIVE_SEED) return false;
          const before = getSummary().recordCount;
          importArchive(root.ESPN_ARCHIVE_SEED);
          const added = Math.max(0, getSummary().recordCount - before);
          if (added > 0) {
            try { root.AppUiIntel?.refreshAnalyticsFromArchive?.(true); } catch (_) {}
          }
          try { if (typeof _host.onSeedImported === "function") _host.onSeedImported(root.ESPN_ARCHIVE_SEED, added); } catch (_) {}
          return added > 0;
        } catch (_) { return false; }
      };
      const run = () => {
        try {
          if (root.ESPN_ARCHIVE_SEED) { mergeSeed(); return; }
          const script = document.createElement("script");
          script.src = seedUrl;
          script.async = true;
          script.onload = () => { mergeSeed(); };
          script.onerror = () => {};
          (document.head || document.body || document.documentElement).appendChild(script);
        } catch (_) {}
      };
      if (typeof root.requestIdleCallback === "function") root.requestIdleCallback(run, { timeout: 4000 });
      else setTimeout(run, 1500);
      return true;
    } catch (_) { return false; }
  }

  return Object.freeze({
    SCHEMA,
    META_KEY,
    configure,
    recordGames,
    recordEspnArchiveGames,
    recordSharpFeedSnapshots,
    getSummary,
    getHealth,
    computeDataHealth,
    getRecords,
    getMemoryRecords,
    exportArchive,
    clearArchive,
    importArchive,
    getLastImportResult,
    pruneArchive,
    getQuota,
    fetchEspnArchive,
    flushArchive,
    scheduleSeedImport,
    parseTimestamp: U.parseTimestamp
  });
});
