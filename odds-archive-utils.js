/* ═══════════════════════════════════════════════════════════════════════
 * odds-archive-utils.js — Pure Helpers, Sanitizers & Data Health (UMD)
 *
 * Developer Notes:
 * - Pure functions shared by odds-archive.js. No IndexedDB, no localStorage,
 *   no timers. computeDataHealth() accepts its state/summary via parameters
 *   so it stays deterministic and testable.
 * ═══════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.OddsArchiveUtils = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SCHEMA = "sports-odds-archive-v1";
  const META_KEY = "sports-dashboard-odds-archive-meta-v1";
  const DB_NAME = "sports_dashboard_odds_archive_v1";
  const DB_VERSION = 1;
  const STORE = "quote_records";
  const MEMORY_LIMIT = 4000;
  const RECENT_ID_LIMIT = 20000;
  const MAX_BOOKS_PER_RECORD = 16;
  const DEFAULT_MAX_QUOTE_AGE_MS = 5 * 60 * 1000;
  const SOURCE_LIVE = "ESPN Live Poll";
  const SOURCE_ESPN_ARCHIVE = "ESPN Core v2 Archive";
  const SOURCE_SCOREBOARD_ARCHIVE = "ESPN Scoreboard Archive";
  const DEFAULT_RETENTION = Object.freeze({ maxAgeDays: 180, maxRecords: 5000 });

  let _statsUtils = null;
  function getStatsUtils() {
    if (!_statsUtils) _statsUtils = (typeof globalThis !== "undefined" && globalThis.StatsUtils) || (typeof require === "function" ? require("./stats-utils.js") : null);
    return _statsUtils;
  }
  function finiteNumber(v) {
    const su = getStatsUtils();
    if (su && typeof su.finite === "function") return su.finite(v);
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function validOdds(v) {
    const su = getStatsUtils();
    if (su && typeof su.validOdds === "function") return su.validOdds(v);
    const n = finiteNumber(v);
    return n !== null && Math.abs(n) >= 100 ? n : null;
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
    const drawMl = validOdds(raw.drawMl ?? raw.drawOdds?.moneyLine);
    const openDrawMl = validOdds(raw.openDrawMl ?? raw.openDrawOdds ?? raw.open?.draw?.american);
    const closeDrawMl = validOdds(raw.closeDrawMl ?? raw.closeDrawOdds ?? raw.close?.draw?.american);
    const closeSpread = finiteNumber(raw.closeSpread);
    const closeTotal = finiteNumber(raw.closeTotal ?? raw.closeOverUnder);
    const sourceQuoteAt = parseTimestamp(raw.sourceQuoteAt ?? raw.quoteTs ?? raw.providerTimestamp ?? raw.lastUpdate ?? raw.updatedAt ?? null);
    if (homeMl === null && awayMl === null && drawMl === null && spread === null && total === null &&
        openHomeMl === null && closeHomeMl === null && openDrawMl === null && closeDrawMl === null) return null;
    return {
      book,
      providerId: providerIdRaw === null || providerIdRaw === undefined ? null : String(providerIdRaw),
      homeMl, awayMl, drawMl, spread, total, overUnder: total,
      openHomeMl, openAwayMl, openDrawMl, openSpread, openTotal,
      closeHomeMl, closeAwayMl, closeDrawMl, closeSpread, closeTotal,
      sourceQuoteAt
    };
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

  function fallbackYyyymmddOffset(days = 0, nowMs = Date.now()) {
    const d = new Date(nowMs + Number(days || 0) * 86400000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}${m}${day}`;
  }

  function normalizeRetention(opts = {}) {
    const o = opts && typeof opts === "object" ? opts : {};
    const ageRaw = finiteNumber(o.maxAgeDays);
    const recordsRaw = finiteNumber(o.maxRecords);
    const maxAgeDays = ageRaw === null ? DEFAULT_RETENTION.maxAgeDays : Math.max(0, Math.min(3650, Math.floor(ageRaw)));
    const maxRecords = recordsRaw === null ? DEFAULT_RETENTION.maxRecords : Math.max(0, Math.min(1000000, Math.floor(recordsRaw)));
    return { maxAgeDays, maxRecords };
  }

  function sanitizeImportedRecord(raw) {
    if (!raw || typeof raw !== "object") return null;
    if (raw.schema && raw.schema !== SCHEMA) return null;
    const archiveId = typeof raw.archiveId === "string" ? raw.archiveId.trim() : "";
    if (!archiveId || archiveId.length > 240) return null;
    const rec = clone(raw);
    rec.archiveId = archiveId;
    rec.schema = SCHEMA;
    if (!rec.eventId) rec.eventId = `${rec.sport || "unknown"}|${rec.league || "unknown"}|${rec.archiveId}`;
    rec.eventId = String(rec.eventId).slice(0, 200);
    let captured = finiteNumber(rec.capturedAtMs);
    if (captured === null || captured <= 0) captured = parseTimestamp(rec.capturedAt) ?? parseTimestamp(rec.startTimestamp);
    if (captured === null || captured <= 0) return null;
    rec.capturedAtMs = captured;
    rec.sport = String(rec.sport || "unknown").toLowerCase().slice(0, 40);
    rec.league = String(rec.league || "Unknown").toUpperCase().slice(0, 60);
    rec.source = String(rec.source || "Imported Archive").slice(0, 80);
    rec.archiveKind = String(rec.archiveKind || "imported").slice(0, 60);
    rec.matchup = String(rec.matchup || "").slice(0, 200);
    rec.startTimestamp = finiteNumber(rec.startTimestamp);
    rec.isPregame = Boolean(rec.isPregame);
    rec.completed = Boolean(rec.completed);
    rec.homeScore = finiteNumber(rec.homeScore);
    rec.awayScore = finiteNumber(rec.awayScore);
    rec.providerCount = finiteNumber(rec.providerCount) ?? 0;
    rec.dispersionBps = finiteNumber(rec.dispersionBps) ?? 0;
    const rawBooks = Array.isArray(rec.books) ? rec.books : [];
    rec.books = rawBooks.filter(b => b && typeof b === "object").slice(0, MAX_BOOKS_PER_RECORD).map(b => {
      const out = { ...b };
      out.book = String(b.book || b.providerName || b.bookName || b.name || "Unknown").slice(0, 100);
      for (const k of ["homeMl", "awayMl", "drawMl", "openHomeMl", "openAwayMl", "openDrawMl", "closeHomeMl", "closeAwayMl", "closeDrawMl"]) {
        out[k] = validOdds(b[k]);
      }
      for (const k of ["spread", "total", "openSpread", "openTotal", "closeSpread", "closeTotal"]) {
        out[k] = finiteNumber(b[k]);
      }
      out.overUnder = out.total;
      out.sourceQuoteAt = parseTimestamp(b.sourceQuoteAt);
      return out;
    });
    // Trust the stored book count for summary parity; cap the array to avoid abuse.
    const rawPrimary = rec.primary && typeof rec.primary === "object" ? rec.primary : {};
    rec.primary = {
      homeMl: validOdds(rawPrimary.homeMl),
      awayMl: validOdds(rawPrimary.awayMl),
      drawMl: validOdds(rawPrimary.drawMl),
      spread: finiteNumber(rawPrimary.spread),
      total: finiteNumber(rawPrimary.total)
    };
    const rawOpen = rec.open && typeof rec.open === "object" ? rec.open : null;
    rec.open = rawOpen ? { homeMl: validOdds(rawOpen.homeMl), awayMl: validOdds(rawOpen.awayMl), drawMl: validOdds(rawOpen.drawMl), spread: finiteNumber(rawOpen.spread), total: finiteNumber(rawOpen.total) } : null;
    const rawClose = rec.close && typeof rec.close === "object" ? rec.close : null;
    rec.close = rawClose ? { homeMl: validOdds(rawClose.homeMl), awayMl: validOdds(rawClose.awayMl), drawMl: validOdds(rawClose.drawMl), spread: finiteNumber(rawClose.spread), total: finiteNumber(rawClose.total) } : null;
    rec.hasOpenClose = typeof rec.hasOpenClose === "boolean" ? rec.hasOpenClose : Boolean(rec.open && rec.close && rec.open.homeMl !== null && rec.open.awayMl !== null && rec.close.homeMl !== null && rec.close.awayMl !== null);
    return rec;
  }

  function applyRecordToSummary(s, rec, eventIds) {
    s.recordCount += 1;
    if (!eventIds.has(rec.eventId)) {
      eventIds.add(rec.eventId);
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
    const ts = Number(rec.capturedAtMs) || 0;
    if (s.oldestCapturedAtMs === null || ts < s.oldestCapturedAtMs) s.oldestCapturedAtMs = ts;
    if (s.newestCapturedAtMs === null || ts > s.newestCapturedAtMs) s.newestCapturedAtMs = ts;
  }

  function buildSummaryFromRecords(records, prevSummary = null) {
    const s = emptySummary();
    const eventIds = new Set();
    for (const rec of (Array.isArray(records) ? records : [])) {
      if (!rec || typeof rec !== "object" || !rec.archiveId) continue;
      applyRecordToSummary(s, rec, eventIds);
    }
    if (prevSummary && typeof prevSummary === "object") {
      s.lastSyncAt = prevSummary.lastSyncAt ?? null;
      s.lastSyncResult = prevSummary.lastSyncResult && typeof prevSummary.lastSyncResult === "object" ? { ...prevSummary.lastSyncResult } : null;
      s.updatedAt = prevSummary.updatedAt ?? null;
    }
    s.updatedAt = s.updatedAt ?? (s.recordCount ? Date.now() : null);
    return s;
  }

  function computeDataHealth(games = [], summary = null, options = {}, ctx = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const nowMs = finiteNumber(opts.nowMs) !== null ? Number(opts.nowMs) : Date.now();
    const maxQuoteAgeMsRaw = finiteNumber(opts.maxQuoteAgeMs);
    const maxQuoteAgeMs = maxQuoteAgeMsRaw !== null && maxQuoteAgeMsRaw >= 0 ? maxQuoteAgeMsRaw : DEFAULT_MAX_QUOTE_AGE_MS;
    const list = Array.isArray(games) ? games.filter(g => g && typeof g === "object") : [];
    const state = opts.state || (ctx && ctx.state) || {};
    const summaryData = summary && typeof summary === "object" ? summary : emptySummary();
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

  return Object.freeze({
    SCHEMA, META_KEY, DB_NAME, DB_VERSION, STORE, MEMORY_LIMIT, RECENT_ID_LIMIT,
    MAX_BOOKS_PER_RECORD, DEFAULT_MAX_QUOTE_AGE_MS, SOURCE_LIVE, SOURCE_ESPN_ARCHIVE,
    SOURCE_SCOREBOARD_ARCHIVE, DEFAULT_RETENTION,
    finiteNumber, validOdds, parseTimestamp, roundTo, clone, emptySummary,
    normalizeBook, recordIdFor, fallbackYyyymmddOffset, normalizeRetention,
    sanitizeImportedRecord, applyRecordToSummary, buildSummaryFromRecords, computeDataHealth
  });
});
