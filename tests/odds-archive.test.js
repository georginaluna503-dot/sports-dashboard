"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const OA = require("../odds-archive.js");
const { loadAppUi, waitReady, dispatch, waitFor } = require("./app-ui-harness.js");

function createStorage() {
  const map = new Map();
  return {
    map,
    getItem(k) { return map.has(String(k)) ? map.get(String(k)) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); }
  };
}

function liveGame(overrides = {}) {
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  return {
    id: "g-live-1",
    sport: "basketball",
    league: "NBA",
    away: "LAL",
    awayFull: "Los Angeles Lakers",
    home: "BOS",
    homeFull: "Boston Celtics",
    startTimestamp: now + 3600000,
    status: "Scheduled",
    homeMl: -150,
    awayMl: 130,
    homeSpread: -3.5,
    overUnder: 224.5,
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -3.5, overUnder: 224.5, sourceQuoteAt: now - 10000 },
      { providerId: "dk", providerName: "DraftKings", homeMl: -145, awayMl: 125, spread: -3, overUnder: 225.5, sourceQuoteAt: now - 15000 }
    ],
    ...overrides
  };
}

test("local odds archive records timestamped multi-book snapshots, dedupes and persists summary", async () => {
  const storage = createStorage();
  const state = { scores: [], pregameSnapshots: {}, providerSync: {} };
  OA.configure({ storage, getState: () => state });
  await OA.clearArchive();
  const t0 = Date.UTC(2026, 11, 15, 12, 0, 0);
  const game = liveGame();
  assert.equal(OA.recordGames([game], t0, "ESPN Live Poll"), 1);
  assert.equal(OA.recordGames([game], t0 + 500, "ESPN Live Poll"), 0, "same-second poll bucket must dedupe");
  assert.equal(OA.recordGames([game], t0 + 60000, "ESPN Live Poll"), 1);

  const summary = OA.getSummary();
  assert.equal(summary.recordCount, 2);
  assert.equal(summary.eventCount, 1);
  assert.equal(summary.bookQuoteCount, 4);
  assert.deepEqual(summary.sources, ["ESPN Live Poll"]);
  assert.equal(summary.topLeagues[0].league, "NBA");
  assert.equal(summary.topLeagues[0].records, 2);

  const exported = await OA.exportArchive();
  assert.equal(exported.schema, "sports-odds-archive-v1");
  assert.equal(exported.records.length, 2);
  assert.equal(exported.records[0].books.length, 2);
  assert.equal(exported.records[0].primary.homeMl, -150);
  assert.equal(exported.records[0].open, null, "live polls without a known opener must not fabricate an open price");
  assert.equal(exported.records[0].close, null, "live polls must not mislabel a current quote as a closing price");
  assert.equal(exported.records[0].hasOpenClose, false);
  assert.equal(exported.records[0].books[0].book, "ESPN BET");
  assert.equal(exported.records[0].isPregame, true);
  assert.equal(exported.records[1].capturedAtMs, t0 + 60000);

  const meta = JSON.parse(storage.getItem(OA.META_KEY));
  assert.equal(meta.schema, "sports-odds-archive-v1");
  assert.equal(meta.summary.recordCount, 2);
  assert.equal(meta.recentIds.length, 2);
});

test("data health grades odds coverage, quote freshness and archive coverage", () => {
  const now = Date.UTC(2026, 11, 15, 12, 0, 0);
  const freshGame = liveGame({
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -3.5, overUnder: 224.5, sourceQuoteAt: now - 30000 },
      { providerId: "dk", providerName: "DraftKings", homeMl: -145, awayMl: 125, spread: -3, overUnder: 225.5, sourceQuoteAt: now - 25000 }
    ]
  });
  const healthy = OA.computeDataHealth([freshGame], {
    recordCount: 3, eventCount: 2, bookQuoteCount: 6, lastSyncAt: now
  }, { nowMs: now });
  assert.equal(healthy.gamesWithMl, 1);
  assert.equal(healthy.gamesWithSpread, 1);
  assert.equal(healthy.gamesWithTotal, 1);
  assert.equal(healthy.multiBookGames, 1);
  assert.equal(healthy.staleBooks, 0);
  assert.equal(healthy.booksMissingTimestamp, 0);
  assert.equal(healthy.flags.length, 0);
  assert.equal(healthy.status, "healthy");
  assert.ok(healthy.score >= 85, `expected high health score, got ${healthy.score}`);
  assert.equal(healthy.grade, "A");

  const unhealthy = OA.computeDataHealth([{ id: "g-bare", homeMl: -110, awayMl: -110 }], {
    recordCount: 0, eventCount: 0, bookQuoteCount: 0
  }, { nowMs: now });
  assert.equal(unhealthy.booksMissingTimestamp, 1);
  assert.ok(unhealthy.flags.some(f => /missing provider timestamp/.test(f)), unhealthy.flags.join("; "));
  assert.ok(unhealthy.flags.some(f => /Local odds archive is empty/.test(f)), unhealthy.flags.join("; "));
  assert.ok(unhealthy.score < healthy.score);

  const staleGame = liveGame({
    allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, sourceQuoteAt: now - 200000 }]
  });
  const stale = OA.computeDataHealth([staleGame], { recordCount: 1, eventCount: 1, lastSyncAt: now }, {
    nowMs: now, maxQuoteAgeMs: 120000
  });
  assert.equal(stale.staleBooks, 1);
  assert.ok(stale.flags.some(f => /stale book quotes/.test(f)), stale.flags.join("; "));
});

test("ESPN archive keeps scoreboard-only games honest and excludes non-concluded games", async () => {
  const storage = createStorage();
  const t0 = Date.UTC(2026, 11, 15, 0, 0, 0);
  const nowMs = t0 + 86400000;
  OA.configure({
    storage,
    getState: () => ({ scores: [], dataSettings: {} }),
    ALL_ESPN_LEAGUES: [{ sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" }],
    SPORT_CONFIG: { basketball: { sport: "basketball", league: "nba" } },
    ESPN_SCOREBOARD_LIMIT: 50,
    yyyymmddOffset: () => "day0",
    fetchJsonWithTimeout: async () => ({ events: [] }),
    mapWithConcurrency: async (items, _limit, fn) => { for (const item of items) await fn(item); },
    parseEspnScoreboard: () => [
      {
        id: "sb-done", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
        startTimestamp: t0, completed: true, status: "Final", homeScore: 110, awayScore: 100,
        homeMl: -130, awayMl: 110, homeSpread: -2.5, overUnder: 215.5, source: "ESPN"
      },
      {
        id: "sb-scheduled", sport: "basketball", league: "NBA", away: "MIA", home: "NYK",
        startTimestamp: t0 + 7200000, completed: false, status: "Scheduled", homeMl: -120, awayMl: 100, source: "ESPN"
      }
    ],
    fetchEspnEventOdds: async () => [],
    aggregateMultiBookProviders: () => null,
    isGameConcluded: (g) => g.completed === true,
    setProgress: () => {},
    log: () => {},
    ingestArchiveGames: null
  });
  await OA.clearArchive();
  const res = await OA.fetchEspnArchive(1, { nowMs, category: "basketball" });
  assert.equal(res.fetchedGames, 2);
  assert.equal(res.concludedGames, 1);
  assert.equal(res.oddsGames, 0);
  assert.equal(res.archivedRecords, 1, "scheduled games must not enter the archive");
  const exported = await OA.exportArchive();
  assert.equal(exported.records.length, 1);
  const rec = exported.records[0];
  assert.equal(rec.eventId, "sb-done");
  assert.equal(rec.source, "ESPN Scoreboard Archive");
  assert.equal(rec.archiveKind, "espn-scoreboard-snapshot");
  assert.equal(rec.capturedAtMs, nowMs);
  assert.equal(rec.isPregame, false);
  assert.equal(rec.open, null);
  assert.equal(rec.close, null, "scoreboard current prices must not be mislabeled as closing odds");
  assert.equal(rec.hasOpenClose, false);
  assert.equal(rec.books.length, 1);
  assert.equal(rec.books[0].book, "ESPN Scoreboard");
  assert.equal(rec.primary.homeMl, -130);

  const res2 = await OA.fetchEspnArchive(1, { nowMs: nowMs + 5000, category: "basketball" });
  assert.equal(res2.archivedRecords, 0, "scoreboard snapshots must have a stable archive id across re-syncs");
  assert.equal(OA.getSummary().recordCount, 1);
});

test("ESPN archive backfill stores Core v2 open/close odds from mocked scoreboards without fabricating games", async () => {
  const storage = createStorage();
  const t0 = Date.UTC(2026, 11, 10, 0, 0, 0);
  const state = { sportCat: "basketball", dataSettings: { maxConcurrency: 2, requestTimeoutMs: 2000 }, pregameSnapshots: {}, scores: [] };
  let ingested = 0;
  const progress = [];
  OA.configure({
    storage,
    getState: () => state,
    ALL_ESPN_LEAGUES: [
      { sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" },
      { sportCat: "football", sport: "football", league: "nfl", label: "NFL" }
    ],
    SPORT_CONFIG: { basketball: { sport: "basketball", league: "nba" } },
    ESPN_SCOREBOARD_LIMIT: 50,
    yyyymmddOffset: (d) => `day${Math.abs(d)}`,
    fetchJsonWithTimeout: async (url) => {
      if (url.includes("dates=day1")) throw new Error("simulated network failure");
      return { events: [] };
    },
    mapWithConcurrency: async (items, _limit, fn) => { for (const item of items) await fn(item); },
    parseEspnScoreboard: (json, sportCat) => sportCat === "basketball"
      ? [{
          id: "e1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
          startTimestamp: t0, completed: true, status: "Final", homeScore: 110, awayScore: 100,
          source: "ESPN", hasRealMl: false
        }]
      : [],
    fetchEspnEventOdds: async (g) => [{
      providerId: "58", providerName: "ESPN BET",
      homeMl: -150, awayMl: 130, spread: -3.5, overUnder: 220.5,
      openHomeMl: -140, openAwayMl: 120, openSpread: -3, openTotal: 219.5,
      closeHomeMl: -150, closeAwayMl: 130, closeSpread: -3.5, closeTotal: 220.5,
      sourceQuoteAt: g.startTimestamp - 60000
    }],
    aggregateMultiBookProviders: (books) => ({ providerCount: books.length, dispersionBps: 10 }),
    isGameConcluded: (g) => g.completed === true,
    setProgress: (p, msg) => progress.push([p, msg]),
    log: () => {},
    ingestArchiveGames: (games) => { ingested = games.length; state.scores = games; }
  });
  await OA.clearArchive();

  const res = await OA.fetchEspnArchive(2, { category: "basketball", nowMs: t0 + 1000 });
  assert.equal(res.dates.length, 2);
  assert.equal(res.fetchedGames, 1);
  assert.equal(res.concludedGames, 1);
  assert.equal(res.oddsGames, 1);
  assert.equal(res.archivedRecords, 1);
  assert.equal(res.errorCount, 1);
  assert.equal(res.ok, true);
  assert.equal(ingested, 1);
  assert.ok(progress.length > 0);
  assert.equal(state.scores[0].homeMl, -150);
  assert.equal(state.scores[0].openHomeMl, -140);

  const exported = await OA.exportArchive();
  assert.equal(exported.records.length, 1);
  const rec = exported.records[0];
  assert.equal(rec.source, "ESPN Core v2 Archive");
  assert.equal(rec.archiveKind, "espn-core-open-close");
  assert.equal(rec.hasOpenClose, true);
  assert.equal(rec.open.homeMl, -140);
  assert.equal(rec.close.homeMl, -150);
  assert.equal(rec.isPregame, true);
  assert.equal(rec.capturedAtMs, t0);
  assert.equal(rec.books.length, 1);
  assert.equal(rec.primary.homeMl, -150);

  const summary = OA.getSummary();
  assert.equal(summary.lastSyncAt, t0 + 1000);
  assert.equal(summary.lastSyncResult.archivedRecords, 1);
  assert.equal(summary.topLeagues[0].league, "NBA");

  const res2 = await OA.fetchEspnArchive(2, { category: "basketball", nowMs: t0 + 2000 });
  assert.equal(res2.archivedRecords, 0, "re-syncing the same events must be idempotent");
  assert.equal(OA.getSummary().recordCount, 1);
});

test("sharp feed snapshots log opening/latest ticks and dedupe unchanged prices", async () => {
  const AA = require("../archive-analytics.js");
  const storage = createStorage();
  OA.configure({ storage });
  await OA.clearArchive();
  const ev = {
    eventKey: "pinnacle:99", provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "Away", home: "Home", startMs: 1797003600000, capturedAt: 1797000120000,
    opening: { homeMl: -150, awayMl: 130, spread: -4, total: 220, capturedAt: 1797000000000 },
    latest: { homeMl: -170, awayMl: 145, spread: -4.5, total: 221, capturedAt: 1797000120000 }
  };
  try {
    assert.equal(OA.recordSharpFeedSnapshots({ events: [ev] }, 1797000120000), 2);
    assert.equal(OA.recordSharpFeedSnapshots({ events: [ev] }, 1797000180000), 0, "unchanged prices must not add duplicate records");
    const recs = await OA.getRecords({ limit: 100 });
    assert.equal(recs.length, 2);
    const lead = AA.computeBookLeadership(recs, { minEvents: 2, minQuotes: 2 });
    assert.ok(lead.transitionCount >= 1, "opening to latest price change must produce a real transition");
  } finally {
    await OA.clearArchive();
  }
});

test("bundled ESPN archive seed contains real historical records and imports idempotently", async () => {
  const seed = require("../espn-archive-seed.js");
  assert.equal(seed.schema, "sports-odds-archive-v1");
  assert.ok(seed.records.length >= 100, `expected a meaningful seed, got ${seed.records.length}`);
  assert.ok(seed.provenance && /ESPN/.test(seed.provenance.source));
  const seedSource = fs.readFileSync(path.join(__dirname, "..", "espn-archive-seed.js"), "utf8");
  assert.ok(seedSource.split("\n").length <= seed.records.length + 40, "seed must stay compact (one JSON record per line)");
  assert.equal((seedSource.match(/^\s+\{"archiveId":/gm) || []).length, seed.records.length, "each seed record must serialize on one compact line");
  for (const r of seed.records) {
    assert.equal(r.archiveKind, "espn-core-open-close");
    assert.equal(r.source, "ESPN Core v2 Archive");
    assert.ok(Number.isFinite(r.capturedAtMs) && r.capturedAtMs > 0);
    assert.ok(r.archiveId && r.eventId && r.sport && r.league);
    assert.equal(r.completed, true);
    if (r.hasOpenClose) {
      assert.ok(r.open && r.open.homeMl !== null && r.open.awayMl !== null);
      assert.ok(r.close && r.close.homeMl !== null && r.close.awayMl !== null);
    }
    if (r.open && r.open.spread !== null) {
      assert.ok(r.books.some(b => b && b.openSpread !== null), `open spread must come from a book open line, not the closing line: ${r.archiveId}`);
    }
    if (r.open && r.open.total !== null) {
      assert.ok(r.books.some(b => b && b.openTotal !== null), `open total must come from a book open line, not the closing line: ${r.archiveId}`);
    }
    for (const b of r.books) {
      assert.ok(b && b.book && b.book !== "ESPN Consensus", "seed records must carry real book labels or ESPN Scoreboard");
      for (const v of [b.homeMl, b.awayMl, b.openHomeMl, b.closeHomeMl]) {
        if (v !== null) assert.ok(Math.abs(v) >= 100, `moneyline ${v} must be valid American odds`);
      }
    }
  }
  const storage = createStorage();
  OA.configure({ storage, getState: () => ({ scores: [] }) });
  await OA.clearArchive();
  const first = OA.importArchive(seed);
  assert.equal(first, seed.records.length);
  const summary = OA.getSummary();
  assert.equal(summary.recordCount, seed.records.length);
  assert.equal(summary.bookQuoteCount, seed.summary.bookQuoteCount);
  assert.equal(summary.recordsWithOpenClose, seed.summary.recordsWithOpenClose);
  assert.equal(summary.eventCount, seed.records.length);
  assert.equal(summary.lastSyncAt, seed.summary.lastSyncAt);
  assert.ok(summary.topLeagues.length >= 5);
  assert.equal(OA.importArchive(seed), 0, "seed import must be idempotent");
  assert.equal(OA.getSummary().recordCount, seed.records.length);
  const exported = await OA.exportArchive();
  assert.equal(exported.records.length, seed.records.length);
});

test("ESPN archive leaves missing open spread/total null and keeps ids stable without a start time", async () => {
  const storage = createStorage();
  const t0 = Date.UTC(2026, 11, 15, 0, 0, 0);
  const state = { scores: [], dataSettings: {}, pregameSnapshots: {} };
  const fetchedUrls = [];
  OA.configure({
    storage,
    getState: () => state,
    ALL_ESPN_LEAGUES: [
      { sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" },
      { sportCat: "esports", sport: "esports", league: "lol", label: "Esports" }
    ],
    SPORT_CONFIG: { basketball: { sport: "basketball", league: "nba" } },
    ESPN_SCOREBOARD_LIMIT: 50,
    yyyymmddOffset: () => "day0",
    fetchJsonWithTimeout: async (url) => { fetchedUrls.push(url); return { events: [] }; },
    mapWithConcurrency: async (items, _limit, fn) => { for (const item of items) await fn(item); },
    parseEspnScoreboard: () => [{
      id: "no-start-event", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
      startTimestamp: 0, completed: true, status: "Final", homeScore: 110, awayScore: 100,
      homeMl: -130, awayMl: 110, homeSpread: -2.5, overUnder: 215.5, source: "ESPN", hasRealMl: false
    }],
    fetchEspnEventOdds: async () => [{
      providerId: "58", providerName: "ESPN BET",
      homeMl: -150, awayMl: 130, spread: -3.5, overUnder: 220.5,
      openHomeMl: -140, openAwayMl: 120, openSpread: null, openTotal: null,
      closeHomeMl: -150, closeAwayMl: 130, closeSpread: -3.5, closeTotal: 220.5,
      sourceQuoteAt: null
    }],
    aggregateMultiBookProviders: () => null,
    isGameConcluded: (g) => g.completed === true,
    setProgress: () => {},
    log: () => {},
    ingestArchiveGames: null
  });
  await OA.clearArchive();
  const first = await OA.fetchEspnArchive(1, { category: "basketball", nowMs: t0 });
  assert.equal(first.archivedRecords, 1);
  const second = await OA.fetchEspnArchive(1, { category: "basketball", nowMs: t0 + 5000 });
  assert.equal(second.archivedRecords, 0, "Core records must keep a stable archive id even without a start time");
  const exported = await OA.exportArchive();
  assert.equal(exported.records.length, 1);
  const rec = exported.records[0];
  assert.equal(rec.source, "ESPN Core v2 Archive");
  assert.equal(rec.open.homeMl, -140);
  assert.equal(rec.open.spread, null, "missing open spread must stay null, not copy the closing spread");
  assert.equal(rec.open.total, null, "missing open total must stay null, not copy the closing total");
  assert.equal(rec.close.spread, -3.5);
  assert.equal(rec.close.total, 220.5);
  assert.ok(fetchedUrls.length > 0, "archive sync must request supported scoreboards");
  assert.ok(fetchedUrls.every(u => !u.includes("/esports/")), "unsupported esports scoreboards must be skipped instead of inflating error counts");
});

test("ESPN archive surfaces Core v2 lookup errors and reports odds lookup caps", async () => {
  const storage = createStorage();
  const state = { scores: [], dataSettings: {} };
  OA.configure({
    storage,
    getState: () => state,
    ALL_ESPN_LEAGUES: [{ sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" }],
    SPORT_CONFIG: { basketball: { sport: "basketball", league: "nba" } },
    ESPN_SCOREBOARD_LIMIT: 50,
    yyyymmddOffset: () => "day0",
    fetchJsonWithTimeout: async () => ({ events: [] }),
    mapWithConcurrency: async (items, _limit, fn) => { for (const item of items) await fn(item); },
    parseEspnScoreboard: () => [
      { id: "err-1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", startTimestamp: 1000, completed: true, status: "Final", homeMl: -130, awayMl: 110, homeSpread: -2.5, overUnder: 215.5, source: "ESPN", hasRealMl: true },
      { id: "err-2", sport: "basketball", league: "NBA", away: "MIA", home: "NYK", startTimestamp: 2000, completed: true, status: "Final", homeMl: -120, awayMl: 100, homeSpread: -1.5, overUnder: 211.5, source: "ESPN", hasRealMl: true }
    ],
    fetchEspnEventOdds: async (g, cfg, options) => { options.onError(new Error(`Core v2 timeout ${g.id}`)); return []; },
    aggregateMultiBookProviders: () => null,
    isGameConcluded: (g) => g.completed === true,
    setProgress: () => {},
    log: () => {},
    ingestArchiveGames: null
  });
  await OA.clearArchive();
  const res = await OA.fetchEspnArchive(1, { category: "basketball", nowMs: 5000, maxOddsGames: 1 });
  assert.equal(res.oddsLookups, 1);
  assert.equal(res.oddsLookupsSkipped, 1, "capped Core lookups must be reported");
  assert.equal(res.oddsGames, 0);
  assert.equal(res.errorCount, 1, "Core v2 lookup errors must reach the sync error count");
  assert.ok(res.errors.some(e => /Core v2 timeout err-1/.test(e)), res.errors.join("; "));
  assert.equal(res.archivedRecords, 2, "scoreboard odds remain archived as honest scoreboard snapshots");
  const exported = await OA.exportArchive();
  assert.ok(exported.records.every(r => r.source === "ESPN Scoreboard Archive"));
  assert.equal(OA.getSummary().lastSyncResult.oddsLookupsSkipped, 1);
});

test("concluded-game detection accepts post status state without a completed flag", () => {
  const QE = require("../quant-engine.js");
  assert.equal(QE.isGameConcluded({ completed: false, statusState: "post", status: "" }), true);
  assert.equal(QE.isGameConcluded({ completed: false, statusState: "in", status: "Halftime" }), false);
  assert.equal(QE.isGameConcluded({ completed: true, statusState: "in", status: "In Progress" }), true);
});

test("archive seed loader waits for idle, loads on demand and merges missing seed records", async () => {
  const seed = require("../espn-archive-seed.js");
  const storage = createStorage();
  OA.configure({ storage });
  await OA.clearArchive();
  const appended = [];
  const fakeScript = {};
  const idleCalls = [];
  const fakeWindow = { requestIdleCallback: (fn) => { idleCalls.push(fn); return 1; } };
  const prevWindow = global.window;
  const prevDocument = global.document;
  global.window = fakeWindow;
  global.document = {
    createElement: () => fakeScript,
    head: { appendChild: (el) => appended.push(el) }
  };
  try {
    assert.equal(OA.scheduleSeedImport("./espn-archive-seed.js?v=test"), true);
    assert.equal(idleCalls.length, 1, "seed load must wait for idle time");
    assert.equal(appended.length, 0, "the seed script must not load before idle runs");
    idleCalls[0]();
    assert.equal(appended.length, 1);
    assert.equal(fakeScript.src, "./espn-archive-seed.js?v=test");
    assert.equal(fakeScript.async, true);
    fakeWindow.ESPN_ARCHIVE_SEED = { records: [seed.records[0]] };
    fakeScript.onload();
    assert.equal(OA.getSummary().recordCount, 1);
    assert.equal(OA.scheduleSeedImport("./espn-archive-seed.js?v=test"), true, "the seed loader still runs when live records exist");
    assert.equal(idleCalls.length, 2);
    fakeWindow.ESPN_ARCHIVE_SEED = { records: [seed.records[0]] };
    idleCalls[1]();
    assert.equal(OA.getSummary().recordCount, 1, "a repeated seed load must stay idempotent");
    fakeWindow.ESPN_ARCHIVE_SEED = { records: [seed.records[0], seed.records[1]] };
    assert.equal(OA.scheduleSeedImport("./espn-archive-seed.js?v=test"), true);
    idleCalls[2]();
    assert.equal(OA.getSummary().recordCount, 2, "new seed records merge even when the archive already has records");
  } finally {
    if (prevWindow === undefined) delete global.window; else global.window = prevWindow;
    if (prevDocument === undefined) delete global.document; else global.document = prevDocument;
    await OA.clearArchive();
  }
});

test("seed refresh script parses options, rewrites blocked ESPN hosts and serializes compactly", async () => {
  const script = require("../scripts/fetch-espn-archive-seed.js");
  const defaults = script.parseArgs([]);
  assert.equal(defaults.days, 7);
  assert.equal(defaults.maxOddsGames, 500);
  assert.equal(defaults.category, "all");
  assert.equal(defaults.allowPartial, false);
  assert.equal(defaults.help, false);
  assert.equal(script.parseArgs(["--help"]).help, true);
  assert.equal(script.parseArgs(["--allow-partial"]).allowPartial, true);
  assert.equal(script.utcYyyymmddOffset(0, Date.UTC(2026, 11, 16, 1, 30, 0)), "20261216");
  assert.equal(script.utcYyyymmddOffset(-1, Date.UTC(2026, 0, 1, 1, 0, 0)), "20251231");
  assert.throws(() => script.assertCompleteSnapshot({ errorCount: 2 }), /Incomplete archive snapshot/);
  assert.throws(() => script.assertCompleteSnapshot({ errorCount: 0, oddsLookupsSkipped: 3 }), /Incomplete archive snapshot/);
  assert.deepEqual(script.assertCompleteSnapshot({ errorCount: 0, oddsLookupsSkipped: 0 }), []);
  assert.equal(script.assertCompleteSnapshot({ errorCount: 1 }, true).length, 1);
  assert.throws(() => script.parseArgs(["--days", "0"]), /--days/);
  assert.throws(() => script.parseArgs(["--days", "366"]), /--days/);
  assert.throws(() => script.parseArgs(["--max-odds-games", "0"]), /--max-odds-games/);
  assert.throws(() => script.parseArgs(["--bogus", "1"]), /Unknown option/);
  const parsed = script.parseArgs(["--days=3", "--max-odds-games", "25", "--category=basketball", "--out", "/tmp/seed.js"]);
  assert.equal(parsed.days, 3);
  assert.equal(parsed.maxOddsGames, 25);
  assert.equal(parsed.category, "basketball");
  assert.equal(parsed.out, path.resolve("/tmp/seed.js"));

  const calls = [];
  const restore = script.installFetchWrapper(async (url, init) => { calls.push({ url, init }); return { ok: true }; });
  try {
    await globalThis.fetch("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261215");
    await globalThis.fetch("http://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/providers/100");
  } finally { restore(); }
  assert.equal(calls[0].url, "https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261215");
  assert.equal(calls[1].url, "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/providers/100");
  assert.equal(calls[0].init.headers.get("Accept"), "application/json");
  assert.match(calls[0].init.headers.get("User-Agent"), /Mozilla/);

  const seed = require("../espn-archive-seed.js");
  const payload = script.buildSeedPayload(seed.records, seed.summary, { days: 7, fetchedAt: seed.exportedAt });
  assert.equal(payload.records.length, seed.records.length);
  assert.equal(payload.provenance.recordCount, seed.records.length);
  assert.equal(payload.provenance.openCloseCount, seed.summary.recordsWithOpenClose);
  assert.ok(payload.records.every(r => r.source === "ESPN Core v2 Archive" && r.archiveKind === "espn-core-open-close"));
  assert.throws(() => script.validateCoreRecords([]), /no Core v2 archive records/);
  assert.throws(() => script.validateCoreRecords([{ ...seed.records[0], archiveKind: "espn-scoreboard-snapshot" }]), /Core v2 only/);
  const text = script.serializeSeed(payload);
  assert.ok(text.split("\n").length <= payload.records.length + 40, "serialized seed must stay compact");
  assert.equal((text.match(/^\s+\{"archiveId":/gm) || []).length, payload.records.length);
  const mod = { exports: {} };
  new Function("module", "exports", text)(mod, mod.exports);
  assert.deepEqual(mod.exports.records, payload.records);
  assert.deepEqual(mod.exports.provenance, payload.provenance);
  assert.deepEqual(mod.exports.summary, payload.summary);
});

test("Lab archive controls render health, export archive JSON and recover from sync failures", async () => {
  const harness = loadAppUi();
  await waitReady(harness);
  const { sandbox, getEl, createdElements, urlBlobs } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  const OAui = sandbox.window.OddsArchive;
  const now = Date.now();
  OAui.recordGames([{
    id: "ui-archive-g1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
    startTimestamp: now + 3600000, homeMl: -150, awayMl: 130, homeSpread: -3.5, overUnder: 220.5,
    allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -3.5, overUnder: 220.5, sourceQuoteAt: now - 10000 }]
  }], now, "ESPN Live Poll");
  state.activeTab = "lab";
  sandbox.window.renderAll();
  assert.ok(getEl("archiveRecordsCount").textContent.includes("1"));
  assert.ok(getEl("archiveHealthScore").textContent.includes("/100"));
  assert.ok(getEl("archiveHealthCoverage").textContent.includes("ML"));

  createdElements.length = 0;
  urlBlobs.length = 0;
  state.terminalLogs = [];
  dispatch(getEl("btnExportOddsArchive"), "click");
  await waitFor(() => urlBlobs.length > 0, 600);
  const downloaded = JSON.parse(urlBlobs[0].textContent);
  assert.equal(downloaded.schema, "sports-odds-archive-v1");
  assert.ok(downloaded.records.length >= 1);
  const anchor = createdElements.find(e => String(e.download || "").startsWith("odds-archive-"));
  assert.ok(anchor, "archive export must create a download anchor");
  assert.match(anchor.download, /^odds-archive-\d{4}-\d{2}-\d{2}\.json$/);
  assert.ok(state.terminalLogs.some(l => /Exported \d+ archived odds records/.test(l.message)));

  state.sportCat = "basketball";
  getEl("selectArchiveDays").value = "1";
  const syncBtn = getEl("btnSyncEspnArchive");
  dispatch(syncBtn, "click");
  assert.equal(syncBtn.disabled, true, "archive sync button must disable while fetching");
  await waitFor(() => !syncBtn.disabled && syncBtn.textContent === "Sync ESPN Archive", 1500);
  assert.ok(state.terminalLogs.some(l => /ESPN archive sync/.test(l.message)));
  assert.ok(getEl("archiveSyncStatus").textContent.includes("ESPN archive sync"));
});
