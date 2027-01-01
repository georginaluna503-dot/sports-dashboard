"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const SBR = require("../sbr-odds.js");
const EHO = require("../espn-historical-odds.js");
const { createOddsSyncTools } = require("../app-ui-odds-sync.js");

const NOW = Date.UTC(2026, 11, 17, 18, 0, 0);
const KICKOFF = NOW + 2 * 3600 * 1000;
const QUOTE_MS = NOW - 30 * 1000;
const HOME = "Boston Celtics";
const AWAY = "Los Angeles Lakers";

function optionMaps() {
  return {
    83: { 101: HOME, 102: AWAY },
    401: { 301: HOME, 302: AWAY },
    402: { 201: "Over 224.5", 202: "Under 224.5" }
  };
}

function sampleLines() {
  const tim = String(QUOTE_MS) + ".000000";
  return [
    { mtid: 83, eid: 9001, boid: 101, paid: 4, sequence: 1, ap: -150, pri: 1.6667, adj: 0, tim },
    { mtid: 83, eid: 9001, boid: 102, paid: 4, sequence: 1, ap: 130, pri: 2.3, adj: 0, tim },
    { mtid: 401, eid: 9001, boid: 301, paid: 4, sequence: 1, ap: -110, pri: 1.9091, adj: -4.5, tim },
    { mtid: 401, eid: 9001, boid: 302, paid: 4, sequence: 1, ap: -105, pri: 1.9524, adj: 4.5, tim },
    { mtid: 402, eid: 9001, boid: 201, paid: 4, sequence: 1, ap: -110, pri: 1.9091, adj: 224.5, tim },
    { mtid: 402, eid: 9001, boid: 202, paid: 4, sequence: 1, ap: -110, pri: 1.9091, adj: 224.5, tim },
    { mtid: 83, eid: 9001, boid: 101, paid: 8, sequence: 1, ap: -145, pri: 1.6897, adj: 0, tim },
    { mtid: 83, eid: 9001, boid: 102, paid: 8, sequence: 1, ap: 125, pri: 2.25, adj: 0, tim },
    { mtid: 401, eid: 9001, boid: 301, paid: 8, sequence: 1, ap: -108, pri: 1.9259, adj: -4.5, tim },
    { mtid: 401, eid: 9001, boid: 302, paid: 8, sequence: 1, ap: -108, pri: 1.9259, adj: 4.5, tim },
    { mtid: 402, eid: 9001, boid: 201, paid: 8, sequence: 1, ap: -105, pri: 1.9524, adj: 223.5, tim },
    { mtid: 402, eid: 9001, boid: 202, paid: 8, sequence: 1, ap: -115, pri: 1.8696, adj: 223.5, tim }
  ];
}

function gameFixture(overrides = {}) {
  return {
    id: "g1",
    sport: "basketball",
    league: "NBA",
    home: "BOS",
    homeFull: HOME,
    away: "LAL",
    awayFull: AWAY,
    startTimestamp: KICKOFF,
    source: "ESPN",
    allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -160, awayMl: 140, spread: -4, overUnder: 223.5, sourceQuoteAt: QUOTE_MS }],
    homeMl: -160,
    awayMl: 140,
    homeSpread: -4,
    overUnder: 223.5,
    ...overrides
  };
}

function makeFetch(calls, opts = {}) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, init, body });
    if (opts.fail) throw new Error("network blocked");
    const q = body.query;
    const respond = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
    if (/query \{ events\(/.test(q) || /calendarEventsByEventGroup\(/.test(q)) {
      let events;
      if (opts.eventsByLid) {
        const lidMatch = q.match(/lid: \[([^\]]+)\]/);
        const lids = lidMatch ? lidMatch[1].split(",").map(s => Number(s.trim())) : Object.keys(opts.eventsByLid).map(Number);
        events = lids.flatMap(lid => opts.eventsByLid[lid] || []);
      } else {
        const dt = opts.eventDtSeconds ? Math.floor(KICKOFF / 1000) : KICKOFF;
        events = opts.events || [{ eid: 9001, dt, lid: 5, league: { nam: "NBA" } }];
      }
      return respond({ events, calendarEventsByEventGroup: events });
    }
    if (/sportsbooks\(/.test(q)) return respond({ sportsbooks: [{ sbid: 1, paid: 4, nam: "FanDuel" }, { sbid: 2, paid: 8, nam: "Pinnacle" }] });
    if (/mtid: 83\) \{ boid/.test(q)) {
      const eidMatch = q.match(/bettingOptionsByEvent\(eid: (\d+), mtid: 83\)/);
      const custom = opts.optionsByEid && eidMatch && opts.optionsByEid[Number(eidMatch[1])];
      if (custom) return respond({ bettingOptionsByEvent: custom });
      return respond({ bettingOptionsByEvent: [{ boid: 101, nam: HOME, partid: 1 }, { boid: 102, nam: AWAY, partid: 2 }] });
    }
    if (/mtid: 401\) \{ boid/.test(q)) return respond({ bettingOptionsByEvent: [{ boid: 301, nam: HOME, partid: 1 }, { boid: 302, nam: AWAY, partid: 2 }] });
    if (/mtid: 402\) \{ boid/.test(q)) return respond({ bettingOptionsByEvent: [{ boid: 201, nam: "Over 224.5", partid: 3 }, { boid: 202, nam: "Under 224.5", partid: 4 }] });
    if (/currentLines\(/.test(q)) return respond({ currentLines: opts.lines || sampleLines() });
    throw new Error("unexpected query " + q);
  };
}

test("query builders use inline literal arguments", () => {
  assert.equal(
    SBR.buildCurrentLinesQuery([9001, 9002], [1, 2, 3], [4, 8]),
    "query { currentLines(eid: [9001, 9002], mtid: [1, 2, 3], paid: [4, 8]) }"
  );
  assert.match(SBR.buildBettingOptionsQuery(9001, 83), /bettingOptionsByEvent\(eid: 9001, mtid: 83\)/);
  assert.match(SBR.buildSportsbooksQuery(), /sportsbooks\(sitid: 5, did: 1, enabled: true\)/);
  assert.match(SBR.buildEventsQuery(1000, 2000, [5, 16], 50), /events\(dt: \{between: \[1000, 2000\]\}, lid: \[5, 16\], limit: 50\)/);
  assert.match(SBR.buildCalendarEventsQuery(12, 1000, 2000, 50), /calendarEventsByEventGroup\(egid: 12, dt: \{between: \[1000, 2000\]\}, limit: 50\)/);
});

test("live market IDs and default book IDs match the current SBR API", () => {
  assert.deepEqual(SBR.LEAGUE_MARKET_IDS.NBA, { moneyline: 83, spread: 401, total: 402 });
  assert.deepEqual(SBR.LEAGUE_MARKET_IDS.NHL, { moneyline: 125, spread: 411, total: 412 });
  for (const id of [36, 123, 130, 131]) assert.ok(SBR.DEFAULT_PAIDS.includes(id));
  assert.match(
    SBR.buildCurrentLinesQuery([9001], [125, 411, 412], [123]),
    /currentLines\(eid: \[9001\], mtid: \[125, 411, 412\], paid: \[123\]\)/
  );
});

test("team matching handles dotted city abbreviations like N.Y. and L.A.", () => {
  assert.equal(SBR.normalizeName("N.Y. Rangers"), "new york rangers");
  assert.equal(SBR.normalizeName("L.A. Clippers"), "los angeles clippers");
  assert.equal(SBR.normalizeName("N.J. Devils"), "new jersey devils");
  assert.equal(SBR.classifySelection("N.Y. Giants", "New York Giants", "Cleveland Browns"), "home");
  assert.equal(SBR.classifySelection("Cleveland", "New York Giants", "Cleveland Browns"), "away");
  assert.equal(SBR.classifySelection("N.Y. Jets", "Arizona Cardinals", "New York Jets"), "away");
  assert.equal(SBR.classifySelection("L.A. Clippers", "Miami Heat", "Los Angeles Clippers"), "away");
  assert.equal(SBR.classifySelection("L.A. Lakers", "Los Angeles Lakers", "Minnesota Timberwolves"), "home");
  assert.equal(SBR.classifySelection("N.Y. Rangers", "New York Rangers", "Nashville Predators"), "home");
  assert.equal(SBR.classifySelection("N.Y. Islanders", "Vegas Golden Knights", "New York Islanders"), "away");
  assert.equal(SBR.classifySelection("Detroit +1.5", "Philadelphia Flyers", "Detroit Red Wings"), "away");
  assert.equal(SBR.classifySelection("Vegas -1.5", "Vegas Golden Knights", "New York Islanders"), "home");
  assert.equal(SBR.classifySelection("Toronto 0", "Toronto Raptors", "Golden State Warriors"), "home");
  assert.equal(SBR.classifySelection("Philadelphia 76ers -1.5", "Philadelphia 76ers", "Miami Heat"), "home");
  assert.equal(SBR.teamMatchScore("LA Clippers", "Los Angeles Clippers"), 1);
});

test("parseSbrBookRows keeps both NHL spread sides for city-only option names", () => {
  const tim = String(QUOTE_MS) + ".000000";
  const lines = [
    { mtid: 125, eid: 9001, boid: 4028, paid: 8, sequence: 1, ap: 145, pri: 1.6897, adj: 0, tim },
    { mtid: 125, eid: 9001, boid: 3835, paid: 8, sequence: 1, ap: -165, pri: 1.6061, adj: 0, tim },
    { mtid: 411, eid: 9001, boid: 4047, paid: 8, sequence: 1, ap: -180, pri: 1.5556, adj: 1.5, tim },
    { mtid: 411, eid: 9001, boid: 15263, paid: 8, sequence: 1, ap: 157, pri: 2.57, adj: -1.5, tim },
    { mtid: 412, eid: 9001, boid: 358, paid: 8, sequence: 1, ap: -125, pri: 1.8, adj: 5.5, tim },
    { mtid: 412, eid: 9001, boid: 359, paid: 8, sequence: 1, ap: 109, pri: 2.09, adj: 5.5, tim }
  ];
  const rows = SBR.parseSbrBookRows(lines, {
    bookNames: { 8: "BetOnline" },
    marketIds: SBR.LEAGUE_MARKET_IDS.NHL,
    optionsByMtid: {
      125: { 4028: "Detroit", 3835: "Philadelphia" },
      411: { 4047: "Detroit +1.5", 15263: "Philadelphia -1.5" },
      412: { 358: "Over 5.5", 359: "Under 5.5" }
    },
    homeName: "Philadelphia Flyers",
    awayName: "Detroit Red Wings",
    nowMs: NOW
  });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].providerName, "BetOnline");
  assert.equal(rows[0].awayMl, 145);
  assert.equal(rows[0].homeMl, -165);
  assert.equal(rows[0].spread, -1.5);
  assert.equal(rows[0].homeSpreadOdds, 157);
  assert.equal(rows[0].awaySpreadOdds, -180);
  assert.equal(rows[0].overUnder, 5.5);
});

test("parseSbrBookRows returns complete rows for live-shaped currentLines", () => {
  const tim = String(QUOTE_MS) + ".000000";
  const paids = [8, 9, 10, 16, 28, 29, 36, 44, 82, 84, 123, 130, 131];
  const lines = [];
  for (const paid of paids) {
    lines.push(
      { mtid: 83, eid: 9001, boid: 101, paid, sequence: 1, ap: -150, pri: 1.6667, adj: 0, tim },
      { mtid: 83, eid: 9001, boid: 102, paid, sequence: 1, ap: 130, pri: 2.3, adj: 0, tim },
      { mtid: 401, eid: 9001, boid: 301, paid, sequence: 1, ap: -110, pri: 1.9091, adj: -4.5, tim },
      { mtid: 401, eid: 9001, boid: 302, paid, sequence: 1, ap: -105, pri: 1.9524, adj: 4.5, tim },
      { mtid: 402, eid: 9001, boid: 201, paid, sequence: 1, ap: -110, pri: 1.9091, adj: 224.5, tim },
      { mtid: 402, eid: 9001, boid: 202, paid, sequence: 1, ap: -110, pri: 1.9091, adj: 224.5, tim }
    );
  }
  const rows = SBR.parseSbrBookRows(lines, {
    bookNames: { 8: "BetOnline" },
    optionsByMtid: optionMaps(),
    homeName: HOME,
    awayName: AWAY,
    nowMs: NOW
  });
  assert.equal(rows.length, paids.length);
  for (const row of rows) {
    assert.equal(row.homeMl, -150);
    assert.equal(row.awayMl, 130);
    assert.equal(row.spread, -4.5);
    assert.equal(row.homeSpreadOdds, -110);
    assert.equal(row.awaySpreadOdds, -105);
    assert.equal(row.overUnder, 224.5);
  }
  assert.equal(rows.find(r => r.sbrPaid === 8).providerName, "BetOnline");
  assert.equal(rows.find(r => r.sbrPaid === 36).providerName, "Caesars");
  assert.equal(rows.find(r => r.sbrPaid === 36).bookRaw, "William Hill");
  assert.equal(rows.find(r => r.sbrPaid === 123).providerName, "BetAnything");
  assert.equal(rows.find(r => r.sbrPaid === 130).providerName, "Bet105");
  assert.equal(rows.find(r => r.sbrPaid === 131).providerName, "SportsBetting");
});

test("default book names cover live SBR ids and catalog names take precedence", () => {
  const ids = [36, 123, 130, 131];
  const lines = ids.flatMap(paid => [
    { mtid: 83, eid: 9001, boid: 101, paid, sequence: 1, ap: -150, pri: 1.6667, adj: 0, tim: String(QUOTE_MS) + ".000000" },
    { mtid: 83, eid: 9001, boid: 102, paid, sequence: 1, ap: 130, pri: 2.3, adj: 0, tim: String(QUOTE_MS) + ".000000" }
  ]);
  assert.deepEqual(SBR.DEFAULT_BOOK_NAMES, { 36: "William Hill", 123: "BetAnything", 130: "Bet105", 131: "SportsBetting" });
  const rows = SBR.parseSbrBookRows(lines, { optionsByMtid: optionMaps(), homeName: HOME, awayName: AWAY, nowMs: NOW });
  assert.deepEqual(ids.map(id => rows.find(r => r.sbrPaid === id).providerName),
    ["Caesars", "BetAnything", "Bet105", "SportsBetting"]);
  const withCatalog = SBR.parseSbrBookRows(lines, {
    bookNames: { 123: "BetAnything (Catalog)" }, optionsByMtid: optionMaps(), homeName: HOME, awayName: AWAY, nowMs: NOW
  });
  assert.equal(withCatalog.find(r => r.sbrPaid === 123).providerName, "BetAnything (Catalog)");
  assert.equal(withCatalog.find(r => r.sbrPaid === 36).providerName, "Caesars");
});

test("parseSbrBookRows groups lines by book into ESPN-compatible rows", () => {
  const rows = SBR.parseSbrBookRows(sampleLines(), {
    bookNames: { 4: "FanDuel", 8: "Pinnacle" },
    optionsByMtid: optionMaps(),
    homeName: HOME,
    awayName: AWAY,
    nowMs: NOW
  });
  assert.equal(rows.length, 2);
  const fd = rows.find(r => r.providerId === "sbr:4");
  assert.ok(fd);
  assert.equal(fd.providerName, "FanDuel");
  assert.equal(fd.provider, "SBR");
  assert.equal(fd.homeMl, -150);
  assert.equal(fd.awayMl, 130);
  assert.equal(fd.spread, -4.5);
  assert.equal(fd.homeSpreadOdds, -110);
  assert.equal(fd.awaySpreadOdds, -105);
  assert.equal(fd.overUnder, 224.5);
  assert.equal(fd.sourceQuoteAt, QUOTE_MS);
  assert.equal(fd.closeHomeMl, -150);
  const pin = rows.find(r => r.providerId === "sbr:8");
  assert.equal(pin.providerName, "Pinnacle");
  assert.equal(pin.overUnder, 223.5);
  assert.equal(pin.homeMl, -145);
});

test("mergeBooksIntoGame keeps ESPN rows, replaces old SBR rows, and recomputes consensus", () => {
  const rows = SBR.parseSbrBookRows(sampleLines(), {
    bookNames: { 4: "FanDuel", 8: "Pinnacle" },
    optionsByMtid: optionMaps(),
    homeName: HOME,
    awayName: AWAY,
    nowMs: NOW
  });
  const game = gameFixture();
  const updated = SBR.mergeBooksIntoGame(game, rows, { aggregateMultiBookProviders: EHO.aggregateMultiBookProviders });
  assert.equal(updated, 1);
  assert.equal(game.allOdds.length, 3);
  assert.equal(game.allOdds[0].providerId, "58");
  assert.equal(game.homeMl, -160, "ESPN primary quote must stay unchanged");
  assert.ok(game.oddsConsensus);
  assert.equal(game.oddsConsensus.providerCount, 3);
  assert.equal(game.oddsConsensus.sbrIncluded, true);
  assert.equal(game.sbrBookCount, 2);

  SBR.mergeBooksIntoGame(game, rows, { aggregateMultiBookProviders: EHO.aggregateMultiBookProviders });
  assert.equal(game.allOdds.length, 3, "re-merging must replace earlier SBR rows");
  assert.equal(game.allOdds.filter(b => String(b.providerId).startsWith("sbr:")).length, 2);
});

test("mergeBooksIntoGame seeds primary odds from SBR when no ESPN odds exist", () => {
  const rows = SBR.parseSbrBookRows(sampleLines(), {
    bookNames: { 4: "FanDuel" }, optionsByMtid: optionMaps(), homeName: HOME, awayName: AWAY, nowMs: NOW
  });
  const game = { id: "g-no-espn", homeMl: null, awayMl: null, homeSpread: null, overUnder: null, allOdds: [] };
  assert.equal(SBR.mergeBooksIntoGame(game, rows, { aggregateMultiBookProviders: EHO.aggregateMultiBookProviders }), 1);
  assert.equal(game.homeMl, -150);
  assert.equal(game.awayMl, 130);
  assert.equal(game.homeSpread, -4.5);
  assert.equal(game.overUnder, 224.5);
  assert.equal(game.bookName, "FanDuel");
});

test("enrichGamesWithSbrOdds matches a game and merges SBR multi-book lines", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const logs = [];
  const game = gameFixture();
  const stats = await SBR.enrichGamesWithSbrOdds([game], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql",
    requestTimeoutMs: 2000
  }, {
    fetch: makeFetch(calls),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders,
    log: (tag, msg) => logs.push({ tag, msg })
  });
  assert.equal(stats.ok, true);
  assert.equal(stats.matched, 1);
  assert.equal(stats.updated, 1);
  assert.equal(game.allOdds.length, 3);
  assert.equal(game.allOdds[1].providerName, "FanDuel");
  assert.equal(game.allOdds[2].providerName, "Pinnacle");
  assert.equal(calls[0].url, "https://sbr.example/graphql");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].body.query.includes("variables"), false);
  assert.ok(calls.some(c => /currentLines\(eid: \[9001\], mtid: \[83, 401, 402\]/.test(c.body.query)));
  assert.ok(logs.some(l => l.tag === "PARSE" && /SBR multi-book odds/.test(l.msg)));
});

test("enrichGamesWithSbrOdds normalizes SBR event timestamps supplied in seconds", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const game = gameFixture();
  const stats = await SBR.enrichGamesWithSbrOdds([game], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql",
    requestTimeoutMs: 2000
  }, {
    fetch: makeFetch(calls, { eventDtSeconds: true }),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
  });
  assert.equal(stats.ok, true);
  assert.equal(stats.matched, 1, "seconds-based event times must match millisecond kickoff times");
  assert.equal(stats.updated, 1);
  assert.equal(game.allOdds.length, 3);
});

test("enrichGamesWithSbrOdds picks the nearest event inside the time window", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const game = gameFixture();
  const events = [
    { eid: 9002, dt: KICKOFF + 24 * 3600 * 1000, lid: 5, league: { nam: "NBA" } },
    { eid: 9003, dt: KICKOFF + 3 * 3600 * 1000, lid: 5, league: { nam: "NBA" } },
    { eid: 9001, dt: KICKOFF - 3600 * 1000, lid: 5, league: { nam: "NBA" } }
  ];
  const stats = await SBR.enrichGamesWithSbrOdds([game], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql",
    requestTimeoutMs: 2000
  }, {
    fetch: makeFetch(calls, { events }),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
  });
  assert.equal(stats.ok, true);
  assert.equal(stats.matched, 1);
  assert.ok(calls.some(c => /currentLines\(eid: \[9001\]/.test(c.body.query)), "nearest event must be used");
  assert.ok(!calls.some(c => /eid: 9002, mtid: 83/.test(c.body.query)), "out-of-window events must not fetch options");
  assert.ok(!calls.some(c => /eid: 9003, mtid: 83/.test(c.body.query)), "farther in-window events must not fetch options");
});

test("enrichGamesWithSbrOdds queries SBR events per league so distant games cannot crowd out others", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const nba = gameFixture();
  const farTime = Date.parse("2027-02-19T17:00:00Z");
  const mlb = gameFixture({
    id: "g-mlb", sport: "baseball", league: "MLB", espnLeague: "mlb",
    home: "BOS", homeFull: "Boston Red Sox", away: "NYY", awayFull: "New York Yankees",
    startTimestamp: farTime, date: "2027-02-19T17:00:00Z"
  });
  const eventsByLid = {
    5: [{ eid: 9001, dt: KICKOFF, lid: 5, league: { nam: "NBA" } }],
    3: []
  };
  const stats = await SBR.enrichGamesWithSbrOdds([nba, mlb], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql",
    requestTimeoutMs: 2000
  }, {
    fetch: makeFetch(calls, { eventsByLid }),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
  });
  assert.equal(stats.ok, true);
  assert.equal(stats.matched, 1);
  assert.equal(nba.allOdds.length, 3, "NBA game must still match when distant MLB games exist");
  assert.equal(mlb.allOdds.length, 1, "game with no SBR event keeps ESPN odds only");
  const eventQueries = calls.map(c => c.body.query).filter(q => /events\(/.test(q));
  assert.ok(eventQueries.some(q => /lid: \[5\]/.test(q)), "NBA events query must target NBA only");
  assert.ok(eventQueries.some(q => /lid: \[3\]/.test(q)), "MLB events query must target MLB only");
  assert.ok(eventQueries.every(q => /lid: \[\d+\]/.test(q)), "each events query must request a single league");
});

test("enrichGamesWithSbrOdds splits long SBR event ranges into 7-day windows", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const day = 24 * 3600 * 1000;
  const near = gameFixture();
  const laterTime = KICKOFF + 10 * day;
  const later = gameFixture({
    id: "g2", home: "NYK", homeFull: "New York Knicks", away: "MIA", awayFull: "Miami Heat",
    startTimestamp: laterTime
  });
  const eventsByLid = {
    5: [
      { eid: 9001, dt: KICKOFF, lid: 5, league: { nam: "NBA" } },
      { eid: 9002, dt: laterTime, lid: 5, league: { nam: "NBA" } }
    ]
  };
  const optionsByEid = {
    9002: [{ boid: 101, nam: "Miami Heat", partid: 1 }, { boid: 102, nam: "New York Knicks", partid: 2 }]
  };
  const lines = [...sampleLines(), ...sampleLines().map(l => ({ ...l, eid: 9002 }))];
  const stats = await SBR.enrichGamesWithSbrOdds([near, later], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql",
    requestTimeoutMs: 2000
  }, {
    fetch: makeFetch(calls, { eventsByLid, optionsByEid, lines }),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
  });
  assert.equal(stats.ok, true);
  assert.equal(stats.events, 2, "duplicate events across windows must be deduped");
  assert.equal(stats.matched, 2);
  assert.ok(near.allOdds.some(b => b.providerId === "sbr:4"));
  assert.ok(later.allOdds.some(b => b.providerId === "sbr:4"));
  const eventQueries = calls.map(c => c.body.query).filter(q => /events\(/.test(q));
  assert.equal(eventQueries.length, 2);
  for (const q of eventQueries) {
    const m = q.match(/between: \[(\d+), (\d+)\]/);
    assert.ok(m, "events query must include a between range");
    assert.ok(Number(m[2]) - Number(m[1]) <= 7 * day, "each events window must be at most 7 days");
  }
});

test("enrichGamesWithSbrOdds ignores events outside the 12-hour window", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const game = gameFixture();
  const events = [{ eid: 9002, dt: KICKOFF + 24 * 3600 * 1000, lid: 5, league: { nam: "NBA" } }];
  const stats = await SBR.enrichGamesWithSbrOdds([game], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql",
    requestTimeoutMs: 2000
  }, {
    fetch: makeFetch(calls, { events }),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
  });
  assert.equal(stats.ok, true);
  assert.equal(stats.matched, 0);
  assert.equal(game.allOdds.length, 1, "ESPN odds must stay unchanged");
  assert.ok(!calls.some(c => /bettingOptionsByEvent/.test(c.body.query)));
});

test("enrichGamesWithSbrOdds ignores lines without an eid", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const game = gameFixture();
  const orphan = { mtid: 83, boid: 101, paid: 20, sequence: 1, ap: -120, pri: 1.8333, adj: 0, tim: String(QUOTE_MS) + ".000000" };
  const stats = await SBR.enrichGamesWithSbrOdds([game], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql",
    requestTimeoutMs: 2000
  }, {
    fetch: makeFetch(calls, { lines: [...sampleLines(), orphan] }),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
  });
  assert.equal(stats.ok, true);
  assert.equal(stats.updated, 1);
  assert.equal(game.allOdds.length, 3, "an SBR line without eid must not be attached to a matched game");
  assert.ok(!game.allOdds.some(b => b.providerId === "sbr:20"));
});

test("enrichGamesWithSbrOdds posts to the Worker proxy URL with query and endpoint", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const game = gameFixture();
  const stats = await SBR.enrichGamesWithSbrOdds([game], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql",
    sbrProxyUrl: "https://sbr-proxy.example.workers.dev/",
    sbrProxyToken: "  proxy-secret-token  "
  }, {
    fetch: makeFetch(calls),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
  });
  assert.equal(stats.ok, true);
  assert.equal(stats.updated, 1);
  assert.ok(calls.length > 0);
  assert.ok(calls.every(c => c.url === "https://sbr-proxy.example.workers.dev"), "proxy URL trailing slash must be stripped");
  assert.ok(calls.every(c => c.body.endpoint === "https://sbr.example/graphql"));
  assert.ok(calls.every(c => typeof c.body.query === "string"));
  assert.ok(calls.every(c => c.init.headers["x-proxy-token"] === "proxy-secret-token"), "proxy requests must send trimmed x-proxy-token");
  assert.ok(calls.every(c => c.init.headers["content-type"] === "application/json"));
  assert.equal(game.allOdds.length, 3);
});

test("direct SBR GraphQL calls never send the proxy token header even with a sharp feed URL", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const game = gameFixture();
  const stats = await SBR.enrichGamesWithSbrOdds([game], {
    enableSbr: true,
    sbrEndpoint: "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service",
    sharpFeedUrl: "https://third-party-sharp.example.workers.dev",
    sbrProxyToken: "proxy-secret-token"
  }, {
    fetch: makeFetch(calls),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
  });
  assert.equal(stats.ok, true);
  assert.ok(calls.length > 0);
  assert.ok(calls.every(c => /bookmakersreview\.com/.test(c.url)), "a sharp feed URL must not become an SBR proxy");
  assert.ok(calls.every(c => !("x-proxy-token" in c.init.headers)), "token must only go to the configured proxy URL");
});

test("enrichGamesWithSbrOdds is a no-op when disabled and non-fatal on network failure", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const game = gameFixture();
  const disabled = await SBR.enrichGamesWithSbrOdds([game], { enableSbr: false }, { fetch: makeFetch(calls) });
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.skipped, "disabled");
  assert.equal(calls.length, 0);

  const logs = [];
  const failed = await SBR.enrichGamesWithSbrOdds([game], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql"
  }, {
    fetch: makeFetch([], { fail: true }),
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders,
    log: (tag, msg) => logs.push({ tag, msg })
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.errors, 1);
  assert.equal(game.allOdds.length, 1, "ESPN odds must stay untouched on SBR failure");
  assert.ok(logs.some(l => l.tag === "WARN" && /SBR odds skipped/.test(l.msg)));
});

test("odds sync merges SBR rows when enableSbr is on", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const logs = [];
  const syncEntries = {};
  let badgeRenders = 0;
  let slotCalls = 0;
  const prevFetch = globalThis.fetch;
  globalThis.fetch = makeFetch(calls);
  try {
    const ctx = {
      SPORT_CONFIG: {},
      fetchEspnEventOdds: async () => [{ providerId: "58", providerName: "ESPN BET", homeMl: -160, awayMl: 140, spread: -4, overUnder: 223.5 }],
      fetchEspnPropBets: async () => [],
      fetchEspnGameSummaryWithFallback: async () => ({}),
      fetchJsonWithTimeout: async () => ({}),
      isGameConcluded: () => false,
      isGameLive: () => false,
      logTerminal: (tag, msg) => logs.push({ tag, msg }),
      mapWithConcurrency: async (items, concurrency, fn) => {
        const out = [];
        for (let i = 0; i < items.length; i++) out.push(await fn(items[i], i));
        return out;
      },
      parseEspnBoxScoreJson: () => 0,
      parseEspnTeamBoxStatsJson: () => 0,
      parseEspnSummaryInjuriesAndLineups: () => ({ injCount: 0, lineupCount: 0 }),
      settingsStore: {
        getDataSettings: () => ({
          enableEspnCore: false,
          enableSbr: true,
          sbrEndpoint: "https://sbr.example/graphql",
          requestTimeoutMs: 2000
        })
      },
      aggregateMultiBookProviders: EHO.aggregateMultiBookProviders,
      recordSummaryMetrics: async () => null,
      providersStore: { setProviderSyncEntry: (key, value) => { syncEntries[key] = value; } },
      renderProviderSyncBadge: () => { badgeRenders += 1; },
      runWithRequestSlot: (fn) => { slotCalls += 1; return fn(); },
      sbrOdds: SBR
    };
    const tools = createOddsSyncTools(ctx);
    const game = gameFixture();
    const updated = await tools.enrichGamesOddsOnly([game]);
    assert.equal(updated, 1);
    assert.equal(game.allOdds.length, 3);
    assert.ok(game.allOdds.some(b => b.providerName === "FanDuel"));
    assert.ok(game.allOdds.some(b => b.providerName === "Pinnacle"));
    assert.ok(logs.some(l => l.tag === "PARSE" && /SBR multi-book odds/.test(l.msg)));
    assert.ok(slotCalls > 0, "SBR requests must use the shared request limiter slot");
    assert.ok(syncEntries.sbrWorker && /remaining/.test(syncEntries.sbrWorker.detail), "SBR worker sync entry must report remaining requests");
    assert.ok(syncEntries.sbrWorker.detail.includes("100,000 remaining") || /remaining/.test(syncEntries.sbrWorker.detail));
    assert.ok(badgeRenders >= 1);
  } finally {
    globalThis.fetch = prevFetch;
  }
});

test("odds sync sends propBets only to providers that link propBets", async () => {
  const propCalls = [];
  let hasLink = false;
  const ctx = {
    SPORT_CONFIG: {},
    fetchEspnEventOdds: async () => hasLink
      ? [
          { providerId: "100", providerName: "DraftKings", homeMl: -150, awayMl: 130, spread: -4, overUnder: 223.5, hasPropBets: false },
          { providerId: "58", providerName: "ESPN BET", homeMl: -145, awayMl: 125, spread: -4, overUnder: 224, hasPropBets: true }
        ]
      : [{ providerId: "100", providerName: "DraftKings", homeMl: -150, awayMl: 130, spread: -4, overUnder: 223.5, hasPropBets: false }],
    fetchEspnPropBets: async (_g, _cfg, pids) => { propCalls.push(pids); return []; },
    fetchEspnGameSummaryWithFallback: async () => ({}),
    fetchJsonWithTimeout: async () => ({}),
    isGameConcluded: () => false,
    isGameLive: () => false,
    logTerminal: () => {},
    mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
    parseEspnBoxScoreJson: () => 0,
    parseEspnTeamBoxStatsJson: () => 0,
    parseEspnSummaryInjuriesAndLineups: () => ({ injCount: 0, lineupCount: 0 }),
    settingsStore: { getDataSettings: () => ({ enableEspnCore: true, enableSbr: false }) },
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders,
    recordSummaryMetrics: async () => null,
    sbrOdds: SBR
  };
  const tools = createOddsSyncTools(ctx);
  await tools.enrichGamesWithOddsAndProps([gameFixture()], 1000, 2);
  assert.equal(propCalls.length, 0, "providers without a propBets link must not trigger propBets fetch");
  hasLink = true;
  await tools.enrichGamesWithOddsAndProps([gameFixture()], 1000, 2);
  assert.deepEqual(propCalls, [["58"]], "only providers with a propBets link should be fetched");
});

test("odds sync preserves cached markets when the primary book omits spread or total", async () => {
  const ctx = {
    SPORT_CONFIG: {},
    fetchEspnEventOdds: async () => [{ providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: null, overUnder: null }],
    fetchEspnPropBets: async () => [],
    fetchEspnGameSummaryWithFallback: async () => ({}),
    fetchJsonWithTimeout: async () => ({}),
    isGameConcluded: () => false,
    isGameLive: () => false,
    logTerminal: () => {},
    mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
    parseEspnBoxScoreJson: () => 0,
    parseEspnTeamBoxStatsJson: () => 0,
    parseEspnSummaryInjuriesAndLineups: () => ({ injCount: 0, lineupCount: 0 }),
    settingsStore: { getDataSettings: () => ({ enableEspnCore: false, enableSbr: false }) },
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders,
    recordSummaryMetrics: async () => null,
    sbrOdds: SBR
  };
  const tools = createOddsSyncTools(ctx);
  const game = gameFixture({ homeSpread: -4, overUnder: 223.5, homeMl: -160, awayMl: 140 });
  await tools.enrichGamesOddsOnly([game]);
  assert.equal(game.homeMl, -150);
  assert.equal(game.awayMl, 130);
  assert.equal(game.homeSpread, -4, "missing primary spread must not overwrite cached spread");
  assert.equal(game.overUnder, 223.5, "missing primary total must not overwrite cached total");
});

test("enrichGamesWithSbrOdds skips spread/total options for matched events without lines", async () => {
  SBR.resetSbrCaches();
  const calls = [];
  const game1 = gameFixture();
  const game2 = gameFixture({
    id: "g2", home: "NYK", homeFull: "New York Knicks", away: "MIA", awayFull: "Miami Heat",
    startTimestamp: KICKOFF + 3600 * 1000
  });
  const eventsByLid = {
    5: [
      { eid: 9001, dt: KICKOFF, lid: 5, league: { nam: "NBA" } },
      { eid: 9002, dt: KICKOFF + 3600 * 1000, lid: 5, league: { nam: "NBA" } }
    ]
  };
  const optionsByEid = {
    9001: [{ boid: 101, nam: HOME, partid: 1 }, { boid: 102, nam: AWAY, partid: 2 }],
    9002: [{ boid: 101, nam: "New York Knicks", partid: 1 }, { boid: 102, nam: "Miami Heat", partid: 2 }]
  };
  const baseFetch = makeFetch(calls, { eventsByLid, optionsByEid });
  let active = 0, maxActive = 0;
  const fetchImpl = async (url, init) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    try {
      await new Promise(resolve => setTimeout(resolve, 5));
      return await baseFetch(url, init);
    } finally { active -= 1; }
  };
  const stats = await SBR.enrichGamesWithSbrOdds([game1, game2], {
    enableSbr: true,
    sbrEndpoint: "https://sbr.example/graphql",
    requestTimeoutMs: 2000
  }, {
    fetch: fetchImpl,
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
  });
  assert.equal(stats.ok, true);
  assert.equal(stats.matched, 2);
  assert.equal(stats.updated, 1);
  assert.equal(game2.allOdds.length, 1, "matched event with no lines keeps ESPN odds only");
  assert.ok(calls.some(c => /eid: 9002, mtid: 83\)/.test(c.body.query)), "team matching still needs moneyline options");
  assert.ok(!calls.some(c => /eid: 9002, mtid: 401\)|eid: 9002, mtid: 402\)/.test(c.body.query)), "events without current lines must not fetch spread/total options");
  assert.ok(calls.some(c => /eid: 9001, mtid: 401\)/.test(c.body.query)) && calls.some(c => /eid: 9001, mtid: 402\)/.test(c.body.query)));
  assert.ok(maxActive >= 2 && maxActive <= 4, `SBR option requests must run in bounded parallel, peak=${maxActive}`);
});

test("worker usage counts proxy calls, shows remaining quota, and resets on a new UTC day", async () => {
  SBR.resetSbrCaches();
  SBR.resetWorkerUsage();
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(String(k)) ? store.get(String(k)) : null),
    setItem: (k, v) => { store.set(String(k), String(v)); },
    removeItem: (k) => { store.delete(String(k)); }
  };
  try {
    const fresh = SBR.getWorkerUsage();
    assert.equal(fresh.used, 0);
    assert.equal(fresh.limit, SBR.WORKER_DAILY_LIMIT);
    assert.equal(fresh.remaining, SBR.WORKER_DAILY_LIMIT);
    const calls = [];
    const game = gameFixture();
    const stats = await SBR.enrichGamesWithSbrOdds([game], {
      enableSbr: true,
      sbrEndpoint: "https://sbr.example/graphql",
      sbrProxyUrl: "https://sbr-proxy.example.workers.dev/",
      requestTimeoutMs: 2000
    }, {
      fetch: makeFetch(calls),
      aggregateMultiBookProviders: EHO.aggregateMultiBookProviders
    });
    assert.equal(stats.ok, true);
    assert.equal(stats.workerRequests, calls.length);
    assert.equal(stats.workerLimit, SBR.WORKER_DAILY_LIMIT);
    assert.equal(stats.workerRemaining, SBR.WORKER_DAILY_LIMIT - calls.length);
    const used = SBR.getWorkerUsage();
    assert.equal(used.used, calls.length);
    assert.equal(used.remaining, SBR.WORKER_DAILY_LIMIT - calls.length);
    assert.ok(calls.every(c => c.body.timeoutMs === 2000), "worker body carries the client timeout budget");
    const tomorrow = SBR.getWorkerUsage(Date.now() + 86400000);
    assert.equal(tomorrow.used, 0, "a new UTC day resets used count");
    assert.equal(tomorrow.remaining, SBR.WORKER_DAILY_LIMIT);
    const bumped = SBR.recordWorkerUsage(3);
    assert.equal(bumped.used, calls.length + 3);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
    SBR.resetWorkerUsage();
  }
});
