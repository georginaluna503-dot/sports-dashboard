"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const importWorker = (file) => import(pathToFileURL(path.join(root, "sportsdata-worker", file)).href);

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const START = "2026-12-19T00:30:00.000Z";

function matchupFixture(overrides = {}) {
  return {
    id: 77,
    startTime: START,
    type: "matchup",
    hasMarkets: true,
    isLive: false,
    league: { name: "NBA" },
    participants: [
      { id: 1, alignment: "home", name: "Boston Celtics" },
      { id: 2, alignment: "away", name: "Los Angeles Lakers" }
    ],
    ...overrides
  };
}

function marketsFixture() {
  return [
    { key: "s;0;m", type: "moneyline", period: 0, prices: [{ designation: "home", price: -195 }, { designation: "away", price: 165 }] },
    { key: "s;0;s;-4.5", type: "spread", period: 0, prices: [{ designation: "home", price: -110, points: -4.5 }, { designation: "away", price: -110, points: 4.5 }] },
    { key: "s;0;ou;225.5", type: "total", period: 0, prices: [{ designation: "over", price: -108, points: 225.5 }, { designation: "under", price: -112, points: 225.5 }] },
    { key: "s;0;alt;s;-2.5", type: "spread", isAlternate: true, prices: [{ designation: "home", price: -150, points: -2.5 }, { designation: "away", price: 130, points: 2.5 }] },
    { key: "s;1;m", type: "moneyline", period: 1, prices: [{ designation: "home", price: -105 }, { designation: "away", price: -105 }] },
    { key: "s;0;tt;110.5", type: "team-total", period: 0, prices: [{ designation: "over", price: -110, points: 110.5 }] },
    { key: "s;0;ou;24.5", type: "total", period: 0, matchupId: 501, prices: [{ participantId: 1, price: -115, points: 24.5 }, { participantId: 2, price: -105, points: 24.5 }] },
    { key: "s;0;ou;41.5", type: "total", period: 0, matchupId: 502, prices: [{ participantId: 1, price: 110, points: 41.5 }, { participantId: 2, price: -130, points: 41.5 }] }
  ];
}

function relatedPropsFixture() {
  return [
    { id: 501, type: "special", units: "Points", special: { description: "Total Points by Test Player" } },
    { id: 502, type: "special", units: "PointsReboundsAssist", special: { description: "Test Guard (PRA)" } }
  ];
}

function espnEventFixture(overrides = {}) {
  return {
    id: "401900001",
    date: START,
    status: { type: { state: "pre" } },
    competitions: [{
      status: { type: { state: "pre" } },
      competitors: [
        { homeAway: "home", team: { displayName: "Boston Celtics", abbreviation: "BOS" } },
        { homeAway: "away", team: { displayName: "Los Angeles Lakers", abbreviation: "LAL" } }
      ],
      odds: [{
        provider: { id: "58", name: "ESPN BET" },
        homeTeamOdds: { moneyLine: -195 },
        awayTeamOdds: { moneyLine: 165 },
        spread: -4.5,
        overUnder: 225.5
      }],
      ...(overrides.comp || {})
    }],
    ...(overrides.event || {})
  };
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}

function htmlResponse(html, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => html };
}

function makeCollectFetch(calls) {
  return async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, headers: init.headers || {} });
    if (u.includes("espn.test")) return jsonResponse({ events: [espnEventFixture()] });
    if (u.includes("/sports") && !u.includes("/matchups")) return jsonResponse([{ id: 4, name: "Basketball" }]);
    if (u.endsWith("/sports/4/matchups/highlighted")) return jsonResponse([matchupFixture()]);
    if (u.includes("/matchups/77/markets/related/straight")) return jsonResponse(marketsFixture());
    if (u.includes("/matchups/77/related")) return jsonResponse(relatedPropsFixture());
    return jsonResponse({ error: "unexpected url" }, 404);
  };
}

test("worker provider constants keep sportsdata-mcp Pinnacle flow", async () => {
  const P = await importWorker("providers.mjs");
  assert.equal(P.PINNACLE_BASE_URL, "https://guest.api.arcadia.pinnacle.com/0.1");
  assert.equal(P.PINNACLE_HEADERS.origin, "https://www.pinnacle.com");
  assert.match(P.PINNACLE_HEADERS["x-api-key"], /^[A-Za-z0-9]+$/);
  assert.ok(P.DEFAULT_ESPN_LEAGUES.some(l => l.sport === "basketball" && l.league === "nba"));
  assert.equal(P.parseEspnLeagues("basketball/nba:NBA,hockey/nhl").length, 2);
  assert.equal(P.parseEspnLeagues("bad").length, P.DEFAULT_ESPN_LEAGUES.length);
  assert.equal(P.DEFAULT_MAX_FETCH_REQUESTS, 20);
  assert.equal(P.DEFAULT_ESPN_MAX_LEAGUES_PER_RUN, 3);
  assert.equal(P.DEFAULT_PINNACLE_MAX_SPORTS, 5);
  assert.equal(P.DEFAULT_PINNACLE_MAX_MATCHUPS, 14);
  assert.equal(P.requestBudget({ MAX_FETCH_REQUESTS: "9" }), 9);
  assert.equal(P.requestBudget({ MAX_FETCH_REQUESTS: "1" }), 4);
});

test("selectPinnacleSports respects requested order, aliases and exclusion rules", async () => {
  const P = await importWorker("providers.mjs");
  const sports = [
    { id: 1, name: "Soccer", matchupCount: 5 },
    { id: 2, name: "Padel Tennis", matchupCount: 5 },
    { id: 3, name: "Basketball", matchupCount: 5 },
    { id: 4, name: "Baseball", matchupCount: 5 },
    { id: 5, name: "Field Hockey", matchupCount: 5 },
    { id: 6, name: "Tennis", matchupCount: 5 },
    { id: 7, name: "Mixed Martial Arts", matchupCount: 5 },
    { id: 8, name: "Boxing", matchupCount: 5 },
    { id: 9, name: "Football", matchupCount: 5 },
    { id: 10, name: "Hockey", matchupCount: 5 },
    { id: 11, name: "Table Tennis", matchupCount: 5 },
    { id: 12, name: "Cricket", matchupCount: 0 }
  ];
  const byNames = P.selectPinnacleSports(sports, {
    wantedNames: ["Basketball", "Baseball", "Soccer", "Football", "Hockey", "Tennis", "MMA", "Boxing", "Field Hockey", "Cricket"],
    maxSports: 12
  });
  assert.deepEqual(byNames.map(s => s.name), [
    "Basketball", "Baseball", "Soccer", "Football", "Hockey", "Tennis", "Mixed Martial Arts", "Boxing"
  ], "configured order must win and excluded or zero-matchup sports must be dropped");
  const capped = P.selectPinnacleSports(sports, { wantedNames: ["Tennis", "Basketball", "Soccer"], maxSports: 2 });
  assert.deepEqual(capped.map(s => s.name), ["Tennis", "Basketball"]);
  const byIds = P.selectPinnacleSports(sports, { wantedIds: [8, 3, 7], maxSports: 5 });
  assert.deepEqual(byIds.map(s => s.id), [8, 3, 7]);
  const defaults = P.selectPinnacleSports(sports, { maxSports: 20 });
  assert.ok(!defaults.some(s => /field hockey|padel tennis|table tennis|cricket/i.test(s.name)));
  assert.ok(defaults.some(s => s.name === "Mixed Martial Arts"));
});

test("collectPinnacleSharp skips derivative leagues and puts major leagues first", async () => {
  const P = await importWorker("providers.mjs");
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith("/sports")) {
      return jsonResponse([
        { id: 4, name: "Basketball", matchupCount: 3 },
        { id: 5, name: "Field Hockey", matchupCount: 3 },
        { id: 6, name: "Tennis", matchupCount: 0 },
        { id: 7, name: "Table Tennis", matchupCount: 3 }
      ]);
    }
    if (u.endsWith("/sports/4/matchups/highlighted")) {
      return jsonResponse([
        matchupFixture({ id: 101, league: { name: "Australia - NBL" }, startTime: "2026-12-18T13:00:00.000Z" }),
        matchupFixture({ id: 102, league: { name: "Player Props" }, startTime: "2026-12-18T12:30:00.000Z" }),
        matchupFixture({ id: 103, league: { name: "NBA" }, startTime: "2026-12-18T20:00:00.000Z" })
      ]);
    }
    if (u.includes("/matchups/101/markets/related/straight") || u.includes("/matchups/103/markets/related/straight")) {
      return jsonResponse(marketsFixture());
    }
    if (u.includes("/matchups/101/related") || u.includes("/matchups/103/related")) {
      return jsonResponse([]);
    }
    return jsonResponse({ error: "unexpected" }, 404);
  };
  const env = {
    PINNACLE_BASE_URL: "https://pinnacle.test/0.1",
    PINNACLE_SPORTS: "Basketball,Field Hockey,Tennis,Table Tennis",
    PINNACLE_MAX_MATCHUPS: "1"
  };
  const limited = await P.collectPinnacleSharp({ env, fetchImpl, nowMs: NOW, maxRequests: 10 });
  assert.deepEqual(limited.errors, []);
  assert.deepEqual(limited.rows.map(r => r.eventKey), ["pinnacle:103"], "major league must win the only market slot");
  const highlighted = calls.filter(u => u.includes("/matchups/highlighted"));
  assert.deepEqual(highlighted.map(u => u.replace("https://pinnacle.test/0.1/sports/", "").replace("/matchups/highlighted", "")), ["4"], "excluded and zero-matchup sports must not be fetched");
  assert.ok(!calls.some(u => u.includes("/matchups/102/")), "derivative Player Props league must be excluded");
  assert.ok(!calls.some(u => u.includes("/matchups/101/")), "minor league must lose the single slot to the major league");

  calls.length = 0;
  const both = await P.collectPinnacleSharp({ env: { ...env, PINNACLE_MAX_MATCHUPS: "2" }, fetchImpl, nowMs: NOW, maxRequests: 10 });
  assert.deepEqual(both.rows.map(r => r.eventKey).sort(), ["pinnacle:101", "pinnacle:103"]);
  assert.ok(!calls.some(u => u.includes("/matchups/102/")));
});

test("parseAmericanPrice and parseLine handle odds and lines", async () => {
  const P = await importWorker("providers.mjs");
  assert.equal(P.parseAmericanPrice(-110), -110);
  assert.equal(P.parseAmericanPrice("+145"), 145);
  assert.equal(P.parseAmericanPrice(2.5), 150);
  assert.equal(P.parseAmericanPrice(1.5), -200);
  assert.equal(P.parseAmericanPrice(0), null);
  assert.equal(P.parseAmericanPrice("abc"), null);
  assert.equal(P.parseLine("225.5"), 225.5);
  assert.equal(P.parseLine(null), null);
  assert.equal(P.normalizeSportName("Basketball"), "basketball");
  assert.equal(P.normalizeSportName("Ice Hockey"), "hockey");
});

test("parsePinnacleMarkets reads period 0 moneyline, spread and total only", async () => {
  const P = await importWorker("providers.mjs");
  const row = P.parsePinnacleMarkets(marketsFixture(), matchupFixture(), NOW, { sport: "Basketball" });
  assert.ok(row);
  assert.equal(row.eventKey, "pinnacle:77");
  assert.equal(row.provider, "Pinnacle");
  assert.equal(row.sport, "basketball");
  assert.equal(row.home, "Boston Celtics");
  assert.equal(row.away, "Los Angeles Lakers");
  assert.equal(row.startMs, Date.parse(START));
  assert.equal(row.capturedAt, NOW);
  assert.equal(row.homeMl, -195);
  assert.equal(row.awayMl, 165);
  assert.equal(row.spread, -4.5);
  assert.equal(row.spreadOdds, -110);
  assert.equal(row.awaySpreadOdds, -110);
  assert.equal(row.total, 225.5);
  assert.equal(row.overOdds, -108);
  assert.equal(row.underOdds, -112);
  assert.equal(row.source, "sportsdata-mcp Pinnacle Arcadia");
});

test("parsePinnacleMarkets supports participantId sides, key sides and three-way draw", async () => {
  const P = await importWorker("providers.mjs");
  const m = matchupFixture({ league: { name: "EPL" }, participants: [{ id: 10, alignment: "home", name: "Arsenal" }, { id: 20, alignment: "away", name: "Chelsea" }] });
  const markets = [
    { key: "s;0;m", type: "moneyline", prices: [{ participantId: 10, price: 120 }, { participantId: 20, price: 230 }, { designation: "draw", price: 260 }] },
    { key: "s;0;s;-0.5;home", type: "spread", prices: [{ participantId: 10, price: -115, points: -0.5 }, { participantId: 20, price: -105, points: 0.5 }] },
    { key: "s;0;ou;2.5", type: "total", prices: [{ designation: "over", price: 105 }, { designation: "under", price: -125 }] }
  ];
  const row = P.parsePinnacleMarkets(markets, m, NOW, { sport: "Soccer" });
  assert.equal(row.sport, "soccer");
  assert.equal(row.homeMl, 120);
  assert.equal(row.awayMl, 230);
  assert.equal(row.drawMl, 260);
  assert.equal(row.spread, -0.5);
  assert.equal(row.total, 2.5);
  assert.equal(P.parsePinnacleMarkets([], m, NOW), null);
  assert.equal(P.parsePinnacleMarkets([{ key: "s;0;s;-1", type: "spread", status: "closed", prices: [{ designation: "home", price: -110, points: -1 }] }], m, NOW), null);
});

test("parseEspnScoreboard keeps only future pregame events with odds", async () => {
  const P = await importWorker("providers.mjs");
  const cfg = { sport: "basketball", league: "nba", label: "NBA" };
  const events = [
    espnEventFixture(),
    espnEventFixture({ event: { id: "past", date: "2026-12-17T00:00:00Z" } }),
    espnEventFixture({ event: { id: "live" }, comp: { status: { type: { state: "in" } } } }),
    espnEventFixture({ event: { id: "no-odds" }, comp: { odds: [] } })
  ];
  const rows = P.parseEspnScoreboard({ events }, cfg, NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].eventKey, "espn:401900001");
  assert.equal(rows[0].providerId, "58");
  assert.equal(rows[0].providerName, "ESPN BET");
  assert.equal(rows[0].sport, "basketball");
  assert.equal(rows[0].league, "NBA");
  assert.equal(rows[0].home, "Boston Celtics");
  assert.equal(rows[0].away, "Los Angeles Lakers");
  assert.equal(rows[0].homeMl, -195);
  assert.equal(rows[0].awayMl, 165);
  assert.equal(rows[0].spread, -4.5);
  assert.equal(rows[0].total, 225.5);
  assert.equal(rows[0].isPregame, true);
});

test("computeClvPct uses no-vig probabilities", async () => {
  const P = await importWorker("providers.mjs");
  const clv = P.computeClvPct({ homeMl: -150, awayMl: 130 }, { homeMl: -180, awayMl: 160 });
  assert.equal(typeof clv.homeClvPct, "number");
  assert.ok(clv.homeClvPct > 4 && clv.homeClvPct < 5);
  assert.ok(clv.awayClvPct < -4 && clv.awayClvPct > -5);
  assert.equal(Math.round((clv.homeClvPct + clv.awayClvPct) * 100) / 100, 0);
  assert.equal(P.computeClvPct(null, {}), null);
});

test("buildSharpFeed builds opening, latest, closing and CLV", async () => {
  const P = await importWorker("providers.mjs");
  const start = NOW + 3600000;
  const base = { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "Los Angeles Lakers", home: "Boston Celtics", startMs: start, source: "sportsdata-mcp Pinnacle Arcadia" };
  const snaps = [
    { ...base, capturedAt: NOW - 7200000, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
    { ...base, capturedAt: NOW - 1800000, homeMl: -170, awayMl: 150, spread: -4, total: 225 },
    { ...base, capturedAt: NOW - 60000, homeMl: -180, awayMl: 160, spread: -4.5, total: 225.5 }
  ];
  const pregame = P.buildSharpFeed(snaps, { nowMs: NOW });
  assert.equal(pregame.length, 1);
  const ev = pregame[0];
  assert.equal(ev.started, false);
  assert.equal(ev.closing, null);
  assert.equal(ev.homeClvPct, null);
  assert.equal(ev.opening.homeMl, -150);
  assert.equal(ev.latest.homeMl, -180);
  assert.equal(ev.snapshots, 3);
  const afterStart = P.buildSharpFeed(snaps, { nowMs: start + 600000 });
  assert.equal(afterStart[0].started, true);
  assert.equal(afterStart[0].closing.homeMl, -180);
  assert.equal(afterStart[0].closing.capturedAt, NOW - 60000);
  assert.ok(afterStart[0].homeClvPct > 4);
  assert.equal(afterStart[0].spreadMove, -1);
  assert.equal(afterStart[0].totalMove, 1);
  assert.equal(P.buildSharpFeed(snaps, { nowMs: NOW, sport: "hockey" }).length, 0);
  assert.equal(P.buildSharpFeed(snaps, { nowMs: NOW, provider: "pinnacle" }).length, 1);
});

test("buildOddsFeed groups ESPN snapshots", async () => {
  const P = await importWorker("providers.mjs");
  const start = NOW + 3600000;
  const base = { eventKey: "espn:1", providerId: "58", providerName: "ESPN BET", sport: "basketball", league: "NBA", away: "Lakers", home: "Celtics", startMs: start };
  const feed = P.buildOddsFeed([
    { ...base, capturedAt: NOW - 1000, homeMl: -180, awayMl: 150, spread: -4, total: 224.5 },
    { ...base, capturedAt: NOW, homeMl: -195, awayMl: 165, spread: -4.5, total: 225.5 }
  ], { nowMs: NOW });
  assert.equal(feed.length, 1);
  assert.equal(feed[0].opening.homeMl, -180);
  assert.equal(feed[0].latest.homeMl, -195);
  assert.equal(feed[0].closing, null);
  assert.equal(feed[0].providerName, "ESPN BET");
  assert.equal(P.buildOddsFeed([], { nowMs: NOW }).length, 0);
});

test("memory store dedupes, filters, records runs and prunes", async () => {
  const S = await importWorker("store.mjs");
  const store = S.createMemoryStore();
  const row = { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", away: "LAL", home: "BOS", startMs: NOW + 3600000, capturedAt: NOW, homeMl: -195, awayMl: 165 };
  assert.equal(await store.saveSharpSnapshots([row]), 1);
  assert.equal(await store.saveSharpSnapshots([{ ...row, capturedAt: NOW + 60000 }]), 0);
  const sharpRows = await store.getSharpSnapshots({ sinceMs: NOW - 1, provider: "pinnacle" });
  assert.equal(sharpRows.length, 1, "unchanged quotes must not add snapshot rows");
  assert.equal(sharpRows[0].capturedAt, NOW + 60000, "unchanged sharp quote must refresh its last-seen timestamp");
  assert.equal((await store.getSharpSnapshots({ eventKey: "other" })).length, 0);
  const odds = { eventKey: "espn:1", providerId: "58", providerName: "ESPN BET", capturedAt: NOW, homeMl: -195 };
  assert.equal(await store.saveOddsSnapshots([odds]), 1);
  assert.equal(await store.saveOddsSnapshots([{ ...odds, capturedAt: NOW + 60000 }]), 0);
  const oddsRows = await store.getOddsSnapshots({ providerId: "58" });
  assert.equal(oddsRows.length, 1, "unchanged odds quotes must not add snapshot rows");
  assert.equal(oddsRows[0].capturedAt, NOW + 60000, "unchanged odds quote must refresh its last-seen timestamp");
  const run = await store.recordRun({ startedAt: NOW, finishedAt: NOW + 1, oddsCount: 1, sharpCount: 1, errors: "", warnings: "ESPN NBA: HTTP 403", ok: true });
  assert.equal(run.id, 1);
  assert.equal(run.warnings, "ESPN NBA: HTTP 403");
  assert.equal((await store.getLatestRun()).ok, true);
  assert.equal((await store.getLatestRun()).warnings, "ESPN NBA: HTTP 403");
  assert.ok(await store.prune(NOW + 60001) >= 2);
  assert.equal((await store.getSharpSnapshots({})).length, 0);
});

test("D1 store skips unchanged quote writes across minutes", async () => {
  const S = await importWorker("store.mjs");
  const states = new Map();
  let batchCalls = 0;
  let snapshotInserts = 0;
  let touchUpdates = 0;
  const d1 = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (/FROM quote_state/.test(sql)) {
                return { results: [...states.values()].map(v => ({ provider: v.provider, event_key: v.eventKey, signature: v.signature })) };
              }
              return { results: [] };
            },
            async run() { return { meta: { changes: 1, last_row_id: 1 } }; }
          };
        }
      };
    },
    async batch(statements) {
      batchCalls++;
      for (const statement of statements) {
        const args = statement.args;
        const sql = statement.sql;
        if (/INTO quote_state/.test(sql)) {
          states.set(`${args[0]}|${args[1]}|${args[2]}`, { provider: args[1], eventKey: args[2], signature: args[3] });
        }
        if (/INSERT OR IGNORE INTO sharp_snapshots/.test(sql)) snapshotInserts++;
        if (/UPDATE sharp_snapshots SET captured_at/.test(sql)) touchUpdates++;
      }
      return statements.map(() => ({ meta: { changes: 1 } }));
    }
  };
  // Fake bound objects expose sql/args directly for this stateful test.
  const originalPrepare = d1.prepare;
  d1.prepare = (sql) => {
    const stmt = originalPrepare(sql);
    return {
      bind(...args) {
        const bound = stmt.bind(...args);
        return { ...bound, sql, args };
      }
    };
  };
  const store = S.createD1Store(d1);
  const base = { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", startMs: NOW + 3600000, source: "s", homeMl: -195, awayMl: 165, spread: -4.5, total: 225.5 };
  assert.equal(await store.saveOddsSnapshots([]), 0);
  assert.equal(batchCalls, 0);
  assert.equal(await store.saveSharpSnapshots([{ ...base, capturedAt: NOW }]), 1);
  assert.equal(batchCalls, 1);
  assert.equal(snapshotInserts, 1);
  assert.equal(await store.saveSharpSnapshots([{ ...base, capturedAt: NOW + 60000 }]), 0, "unchanged quote must not write another row");
  assert.equal(snapshotInserts, 1, "unchanged quote must not insert a snapshot row");
  assert.equal(touchUpdates, 1, "unchanged quote must refresh the latest row timestamp");
  assert.equal(batchCalls, 2, "unchanged quote uses a timestamp/quote_state touch batch");
  assert.equal(await store.saveSharpSnapshots([{ ...base, capturedAt: NOW + 120000, homeMl: -205 }]), 1, "changed price must write a row");
  assert.equal(snapshotInserts, 2);
  assert.equal(batchCalls, 3);
});

test("failover store uses the fallback only after a primary error", async () => {
  const S = await importWorker("store.mjs");
  const memory = S.createMemoryStore();
  let primaryWrites = 0;
  const primary = {
    kind: "d1",
    async saveSharpSnapshots() { primaryWrites++; throw new Error("D1 down"); },
    async saveOddsSnapshots() { return 0; },
    async getSharpSnapshots() { throw new Error("D1 down"); },
    async getOddsSnapshots() { return []; },
    async getSharpFeedRows() { throw new Error("D1 down"); },
    async getOddsFeedRows() { return []; },
    async recordRun(run) { throw new Error("D1 down"); },
    async getLatestRun() { throw new Error("D1 down"); },
    async prune() { throw new Error("D1 down"); }
  };
  const store = S.createFailoverStore(primary, memory);
  assert.equal(store.kind, "d1-failover");
  const row = { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", away: "LAL", home: "BOS", startMs: NOW + 3600000, capturedAt: NOW, homeMl: -195, awayMl: 165 };
  assert.equal(await store.saveSharpSnapshots([row]), 1);
  assert.equal(primaryWrites, 1);
  assert.equal((await store.getSharpSnapshots({ sinceMs: 0 })).length, 1);
  const run = await store.recordRun({ startedAt: NOW, finishedAt: NOW + 1, oddsCount: 0, sharpCount: 1, errors: "", warnings: "", ok: true });
  assert.equal(run.id, 1);
  assert.equal((await store.getLatestRun()).sharpCount, 1);
});

test("D1 store binds snapshot rows, maps rows and prunes", async () => {
  const S = await importWorker("store.mjs");
  const calls = [];
  let batchStatements = [];
  const d1 = {
    prepare(sql) {
      const stmt = { sql, args: [] };
      return {
        bind(...args) { stmt.args = args; return { ...this, stmt }; },
        async all() {
          calls.push(stmt);
          if (/FROM sharp_snapshots/.test(sql)) {
            return { results: [{ event_key: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", start_ms: NOW + 3600000, captured_at: NOW, source: "s", home_ml: -195, away_ml: 165, is_closing: 0 }] };
          }
          return { results: [{ event_key: "espn:1", provider_id: "58", provider_name: "ESPN BET", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", start_ms: NOW + 3600000, captured_at: NOW, home_ml: -195, away_ml: 165, is_pregame: 1, is_closing: 0 }] };
        },
        async first() {
          calls.push(stmt);
          return { id: 4, started_at: NOW, finished_at: NOW + 1, odds_count: 2, sharp_count: 1, errors: "", warnings: "ESPN NBA: HTTP 403", ok: 1 };
        },
        async run() {
          calls.push(stmt);
          return { meta: { changes: 1, last_row_id: 7 } };
        }
      };
    },
    async batch(statements) { batchStatements = statements; return statements.map(() => ({ meta: { changes: 1 } })); }
  };
  assert.throws(() => S.createD1Store({}), /DB is required/);
  const store = S.createD1Store(d1);
  assert.equal(store.kind, "d1");
  const row = { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", startMs: NOW + 3600000, capturedAt: NOW, sourceQuoteAt: NOW - 1000, source: "sportsdata-mcp Pinnacle Arcadia", homeMl: -195, awayMl: 165, drawMl: null, spread: -4.5, spreadOdds: -110, awaySpreadOdds: -112, total: 225.5, overOdds: -108, underOdds: -112, isClosing: false };
  assert.equal(await store.saveSharpSnapshots([row]), 1);
  assert.equal(batchStatements.length, 2, "snapshot insert and quote_state upsert share one batch");
  assert.equal(batchStatements[1].stmt.args[0], "sharp");
  const sharpArgs = batchStatements[0].stmt.args;
  assert.equal(sharpArgs.length, 20);
  assert.equal(sharpArgs[0], "pinnacle:77");
  assert.equal(sharpArgs[1], "Pinnacle");
  assert.equal(sharpArgs[8], NOW - 1000, "source_quote_at is persisted next to captured_at");
  assert.equal(sharpArgs[9], "sportsdata-mcp Pinnacle Arcadia");
  assert.equal(sharpArgs[10], -195);
  assert.equal(sharpArgs[13], -4.5);
  assert.equal(sharpArgs[15], -112, "away spread price is persisted for spread CLV");
  assert.equal(sharpArgs[16], 225.5);
  const odds = { eventKey: "espn:1", providerId: "58", providerName: "ESPN BET", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", startMs: NOW + 3600000, capturedAt: NOW, sourceQuoteAt: NOW - 500, homeMl: -195, awayMl: 165, spread: -4.5, total: 225.5, isPregame: true };
  assert.equal(await store.saveOddsSnapshots([odds]), 1);
  assert.equal(batchStatements[0].stmt.args.length, 17);
  assert.equal(batchStatements[0].stmt.args[9], NOW - 500);
  batchStatements = [];
  const propEvent = {
    eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
    startMs: NOW + 3600000, capturedAt: NOW, sourceQuoteAt: NOW - 250, propsFetched: true,
    props: [{ player: "Test Player", market: "Total Points", line: 24.5, overOdds: -115, underOdds: -105, capturedAt: NOW, sourceQuoteAt: NOW - 300 }]
  };
  assert.equal(await store.saveSharpProps([propEvent]), 1);
  assert.match(batchStatements[0].stmt.sql, /DELETE FROM sharp_props/);
  assert.match(batchStatements[1].stmt.sql, /source_quote_at/);
  assert.equal(batchStatements[1].stmt.args[8], NOW - 300, "prop source quote time is persisted");
  batchStatements = [];
  assert.equal(await store.saveSharpProps([{ ...propEvent, props: [], propsFetched: true }]), 0);
  assert.equal(batchStatements.length, 0, "an empty or failed prop fetch must not delete stored props");
  const sharp = await store.getSharpSnapshots({ sinceMs: 0, provider: "Pinnacle", limit: 5 });
  assert.equal(sharp.length, 1);
  assert.equal(sharp[0].eventKey, "pinnacle:77");
  assert.equal(sharp[0].homeMl, -195);
  assert.equal(sharp[0].isClosing, false);
  const oddsRows = await store.getOddsSnapshots({ sinceMs: 0, eventKey: "espn:1" });
  assert.equal(oddsRows[0].providerName, "ESPN BET");
  assert.equal(oddsRows[0].isPregame, true);
  const run = await store.recordRun({ startedAt: NOW, finishedAt: NOW + 1, oddsCount: 2, sharpCount: 1, errors: "", warnings: "ESPN NBA: HTTP 403", ok: true });
  assert.equal(run.id, 7);
  assert.equal(run.warnings, "ESPN NBA: HTTP 403");
  const insertCall = calls.find(c => /INSERT INTO collector_runs/.test(c.sql));
  assert.match(insertCall.sql, /errors, warnings, ok\)/);
  assert.equal(insertCall.args.length, 7);
  assert.equal(insertCall.args[4], "");
  assert.equal(insertCall.args[5], "ESPN NBA: HTTP 403");
  assert.equal(insertCall.args[6], 1);
  const latest = await store.getLatestRun();
  assert.equal(latest.ok, true);
  assert.equal(latest.warnings, "ESPN NBA: HTTP 403");
  assert.equal(latest.sharpCount, 1);
  assert.ok(calls.some(c => /SELECT id[\s\S]*warnings[\s\S]*FROM collector_runs ORDER BY id DESC/.test(c.sql)));
  assert.ok(await store.prune(NOW - 1000) >= 3);
  assert.ok(calls.some(c => /DELETE FROM sharp_snapshots/.test(c.sql)));
  assert.ok(calls.some(c => /ORDER BY captured_at DESC/.test(c.sql) && c.args[c.args.length - 1] === 5));
});

test("collectOnce runs ESPN and Pinnacle collectors with provider headers", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const store = S.createMemoryStore();
  const calls = [];
  const env = {
    PINNACLE_BASE_URL: "https://pinnacle.test/0.1",
    ESPN_SITE_BASE_URL: "https://espn.test",
    ESPN_LEAGUES: "basketball/nba",
    PROVIDER_TIMEOUT_MS: "4000"
  };
  const res = await W.collectOnce(env, { store, fetchImpl: makeCollectFetch(calls), nowMs: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.oddsCount, 1);
  assert.equal(res.sharpCount, 1);
  assert.equal(res.requests, 5);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
  const pinCalls = calls.filter(c => c.url.includes("pinnacle.test"));
  assert.equal(pinCalls.length, 4);
  for (const c of pinCalls) {
    assert.equal(c.headers["x-api-key"], "CmX2KcMrXuFmNg6YFbmTxE0y9CIrOi0R");
    assert.equal(c.headers.origin, "https://www.pinnacle.com");
    assert.match(c.headers.referer, /pinnacle\.com/);
  }
  const espnCalls = calls.filter(c => c.url.includes("espn.test"));
  assert.equal(espnCalls.length, 1);
  assert.equal(espnCalls[0].headers["user-agent"], "sportsdata-mcp (+https://github.com/DanielTomaro13/sportsdata-mcp)");
  assert.equal(espnCalls[0].headers.accept, "application/json, text/plain, */*");
  assert.equal((await store.getSharpSnapshots({})).length, 1);
  assert.equal((await store.getOddsSnapshots({})).length, 1);
  assert.equal((await store.getLatestRun()).ok, true);
  const again = await W.collectOnce(env, { store, fetchImpl: makeCollectFetch(calls), nowMs: NOW });
  assert.equal(again.oddsCount, 0);
  assert.equal(again.sharpCount, 0);
});

test("collectOnce keeps ESPN and old sharp snapshots when Pinnacle returns an HTML challenge", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const old = { eventKey: "pinnacle:old", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", startMs: NOW + 7200000, capturedAt: NOW - 300000, source: "sportsdata-mcp Pinnacle Arcadia", homeMl: -200, awayMl: 170 };
  const store = S.createMemoryStore({ sharp: [old] });
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {} });
    const u = String(url);
    if (u.includes("espn.test")) return jsonResponse({ events: [espnEventFixture()] });
    if (u.includes("/sports")) return htmlResponse("<!DOCTYPE html><html><title>Just a moment...</title></html>", 200);
    return jsonResponse({}, 404);
  };
  const env = { PINNACLE_BASE_URL: "https://pinnacle.test/0.1", ESPN_SITE_BASE_URL: "https://espn.test", ESPN_LEAGUES: "basketball/nba" };
  const res = await W.collectOnce(env, { store, fetchImpl, nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.partial, true);
  assert.equal(res.oddsCount, 1);
  assert.equal(res.sharpCount, 0);
  assert.ok(res.errors.some(e => /Pinnacle sports/.test(e)));
  assert.ok(res.errors.some(e => /non-JSON|HTML challenge/i.test(e)));
  assert.deepEqual(res.warnings, []);
  const sharp = await store.getSharpSnapshots({});
  assert.equal(sharp.length, 1);
  assert.equal(sharp[0].eventKey, "pinnacle:old");
  assert.equal(sharp[0].homeMl, -200);
  const feedRes = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed"), { ...env, DB: undefined }, { store, nowMs: NOW });
  assert.equal(feedRes.status, 200);
  const feed = await feedRes.json();
  assert.equal(feed.count, 1);
  assert.equal(feed.events[0].eventKey, "pinnacle:old");
});

test("collectOnce records errors without throwing when all providers fail", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const store = S.createMemoryStore();
  const fetchImpl = async () => htmlResponse("<html>blocked</html>", 403);
  const res = await W.collectOnce({ ESPN_LEAGUES: "basketball/nba", PINNACLE_BASE_URL: "https://pinnacle.test/0.1" }, { store, fetchImpl, nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.partial, false);
  assert.equal(res.oddsCount, 0);
  assert.equal(res.sharpCount, 0);
  assert.ok(res.errors.some(e => /Pinnacle sports/.test(e) && /403/.test(e)));
  assert.ok(res.warnings.some(e => /ESPN NBA/.test(e) && /403/.test(e)));
  assert.equal(res.errors.some(e => /ESPN NBA/.test(e)), false);
  const latest = await store.getLatestRun();
  assert.equal(latest.ok, false);
  assert.match(latest.errors, /Pinnacle sports/);
  assert.match(latest.warnings, /ESPN NBA/);
});

test("ESPN 403 blocks are non-fatal and keep Pinnacle rows", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const store = S.createMemoryStore();
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("espn.test") || u.includes("site.api.espn.com") || u.includes("site.web.api.espn.com")) return htmlResponse("<!DOCTYPE html><html><body>Access Denied</body></html>", 403);
    if (u.includes("/sports") && !u.includes("/matchups")) return jsonResponse([{ id: 4, name: "Basketball" }]);
    if (u.endsWith("/sports/4/matchups/highlighted")) return jsonResponse([matchupFixture()]);
    if (u.includes("/matchups/77/markets/related/straight")) return jsonResponse(marketsFixture());
    if (u.includes("/matchups/77/related")) return jsonResponse(relatedPropsFixture());
    return jsonResponse({ error: "unexpected url" }, 404);
  };
  const env = {
    PINNACLE_BASE_URL: "https://pinnacle.test/0.1",
    ESPN_SITE_BASE_URL: "https://espn.test",
    ESPN_LEAGUES: "basketball/nba,hockey/nhl"
  };
  const res = await W.collectOnce(env, { store, fetchImpl, nowMs: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.partial, false);
  assert.equal(res.oddsCount, 0);
  assert.equal(res.sharpCount, 1);
  assert.deepEqual(res.errors, []);
  assert.equal(res.warnings.length, 2);
  assert.ok(res.warnings.every(w => /ESPN (NBA|NHL): HTTP 403/.test(w)));
  const latest = await store.getLatestRun();
  assert.equal(latest.ok, true);
  assert.match(latest.warnings, /ESPN NBA/);
  assert.match(latest.warnings, /ESPN NHL/);
  assert.equal((await store.getSharpSnapshots({})).length, 1);
  const health = await W.handleRequest(new Request("https://worker.test/v1/health"), env, { store, nowMs: NOW });
  const hb = await health.json();
  assert.equal(hb.lastRun.ok, true);
  assert.match(hb.lastRun.warnings, /ESPN NBA/);
});

test("collectEspnOdds uses site.api.espn.com with MCP headers and falls back to the next host", async () => {
  const P = await importWorker("providers.mjs");
  const calls = [];
  let blockPrimary = false;
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, headers: init.headers || {} });
    if (u.startsWith("https://site.api.espn.com/")) {
      if (blockPrimary) return htmlResponse("<!DOCTYPE html><html><body>Access Denied</body></html>", 403);
      return jsonResponse({ events: [espnEventFixture()] });
    }
    if (u.startsWith("https://site.web.api.espn.com/")) return jsonResponse({ events: [espnEventFixture()] });
    return jsonResponse({}, 404);
  };
  const env = { ESPN_LEAGUES: "basketball/nba" };
  const ok = await P.collectEspnOdds({ env, fetchImpl, nowMs: NOW });
  assert.equal(ok.rows.length, 1);
  assert.equal(ok.requests, 1);
  assert.equal(calls[0].url, "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard");
  assert.equal(calls[0].headers["user-agent"], "sportsdata-mcp (+https://github.com/DanielTomaro13/sportsdata-mcp)");
  assert.equal(calls[0].headers.accept, "application/json, text/plain, */*");

  calls.length = 0;
  blockPrimary = true;
  const fallback = await P.collectEspnOdds({ env, fetchImpl, nowMs: NOW });
  assert.equal(fallback.rows.length, 1);
  assert.deepEqual(fallback.errors, []);
  assert.deepEqual(fallback.warnings, []);
  assert.equal(fallback.requests, 2);
  assert.deepEqual(calls.map(c => c.url), [
    "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard",
    "https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard"
  ]);
});

function richCollectFetch(calls) {
  return async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.includes("espn.test")) {
      const m = u.match(/sports\/([^/]+)\/([^/]+)\/scoreboard/);
      const league = m ? `${m[1]}-${m[2]}` : "x";
      return jsonResponse({ events: [espnEventFixture({ event: { id: `4019-${league}` } })] });
    }
    if (u.includes("/sports") && !u.includes("/matchups")) {
      return jsonResponse([
        { id: 1, name: "Basketball" },
        { id: 2, name: "Baseball" },
        { id: 3, name: "Soccer" },
        { id: 4, name: "Football" },
        { id: 5, name: "Hockey" }
      ]);
    }
    const mm = u.match(/\/sports\/(\d+)\/matchups\/highlighted$/);
    if (mm) {
      const sid = Number(mm[1]);
      return jsonResponse([1, 2, 3, 4].map(i => matchupFixture({ id: sid * 100 + i })));
    }
    if (/\/matchups\/\d+\/markets\/related\/straight$/.test(u)) return jsonResponse(marketsFixture());
    if (/\/matchups\/\d+\/related$/.test(u)) return jsonResponse(relatedPropsFixture());
    return jsonResponse({ error: "unexpected url" }, 404);
  };
}

test("one collectOnce run stays within MAX_FETCH_REQUESTS", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const env = {
    PINNACLE_BASE_URL: "https://pinnacle.test/0.1",
    ESPN_SITE_BASE_URL: "https://espn.test",
    MAX_FETCH_REQUESTS: "9"
  };
  const calls = [];
  const res = await W.collectOnce(env, { store: S.createMemoryStore(), fetchImpl: richCollectFetch(calls), nowMs: NOW });
  assert.ok(calls.length <= 9, `expected <= 9 fetches, got ${calls.length}`);
  assert.equal(res.requests, calls.length);
  assert.equal(calls.filter(u => u.includes("espn.test")).length, 3);
  assert.equal(calls.filter(u => u.includes("pinnacle.test")).length, 5);
  assert.equal(res.oddsCount, 3);
  assert.equal(res.sharpCount, 0);
  assert.equal(res.ok, true);
  assert.equal(res.warnings.length, 0);

  const pinCalls = [];
  const pinRes = await W.collectOnce(
    { PINNACLE_BASE_URL: "https://pinnacle.test/0.1", MAX_FETCH_REQUESTS: "20" },
    { store: S.createMemoryStore(), fetchImpl: richCollectFetch(pinCalls), nowMs: NOW, includeOdds: false }
  );
  assert.equal(pinCalls.length, 20);
  assert.equal(pinRes.requests, 20);
  assert.equal(pinRes.sharpCount, 7);
  assert.equal(pinRes.ok, true);

  const c4 = [];
  const res4 = await W.collectOnce(
    { ...env, MAX_FETCH_REQUESTS: "4" },
    { store: S.createMemoryStore(), fetchImpl: richCollectFetch(c4), nowMs: NOW }
  );
  assert.ok(c4.length <= 4);
  assert.equal(res4.requests, c4.length);
  assert.equal(c4.filter(u => u.includes("espn.test")).length, 1);
  assert.equal(c4.filter(u => u.includes("pinnacle.test")).length, 2);
  assert.equal(res4.oddsCount, 1);
  assert.equal(res4.sharpCount, 0);
});

test("ESPN league rotation covers all configured leagues across runs", async () => {
  const P = await importWorker("providers.mjs");
  const env = {
    ESPN_LEAGUES: "basketball/nba,basketball/wnba,basketball/mens-college-basketball,football/nfl,football/college-football,hockey/nhl,baseball/mlb,soccer/eng.1,soccer/uefa.champions"
  };
  const key = l => `${l.sport}/${l.league}`;
  const windows = [0, 1, 2].map(i => P.planEspnLeagueRun(env, NOW + i * 5 * 60000).map(key));
  assert.ok(windows.every(w => w.length === 3));
  assert.equal(new Set(windows.flat()).size, 9);
  assert.deepEqual(P.planEspnLeagueRun(env, NOW + 3 * 5 * 60000).map(key), windows[0]);
  const small = { ESPN_LEAGUES: env.ESPN_LEAGUES, ESPN_MAX_LEAGUES_PER_RUN: "2" };
  const covered = new Set();
  for (let i = 0; i < 5; i++) {
    for (const l of P.planEspnLeagueRun(small, NOW + i * 5 * 60000).map(key)) covered.add(l);
  }
  assert.equal(covered.size, 9);
});

test("collectOnce keeps partial Pinnacle rows when one market fails", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.includes("/sports") && !u.includes("/matchups")) return jsonResponse([{ id: 4, name: "Basketball" }]);
    if (u.endsWith("/sports/4/matchups/highlighted")) return jsonResponse([matchupFixture({ id: 77 }), matchupFixture({ id: 88 })]);
    if (u.includes("/matchups/77/markets/related/straight")) return jsonResponse(marketsFixture());
    if (u.includes("/matchups/88/markets/related/straight")) return htmlResponse("<html>error</html>", 500);
    return jsonResponse({}, 404);
  };
  const store = S.createMemoryStore();
  const env = { PINNACLE_BASE_URL: "https://pinnacle.test/0.1", MAX_FETCH_REQUESTS: "6" };
  const res = await W.collectOnce(env, { store, fetchImpl, nowMs: NOW, includeOdds: false });
  assert.equal(res.ok, false);
  assert.equal(res.partial, true);
  assert.equal(res.oddsCount, 0);
  assert.equal(res.sharpCount, 1);
  assert.ok(res.errors.some(e => /Pinnacle markets 88/.test(e)));
  assert.equal((await store.getSharpSnapshots({})).length, 1);
});

test("collectOnce keeps ESPN rows when the Pinnacle fetch throws", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const store = S.createMemoryStore();
  const fetchImpl = async (url) => {
    if (String(url).includes("espn.test")) return jsonResponse({ events: [espnEventFixture()] });
    throw new Error("network down");
  };
  const env = {
    PINNACLE_BASE_URL: "https://pinnacle.test/0.1",
    ESPN_SITE_BASE_URL: "https://espn.test",
    ESPN_LEAGUES: "basketball/nba"
  };
  const res = await W.collectOnce(env, { store, fetchImpl, nowMs: NOW });
  assert.equal(res.ok, false);
  assert.equal(res.partial, true);
  assert.equal(res.oddsCount, 1);
  assert.equal(res.sharpCount, 0);
  assert.ok(res.errors.some(e => /Pinnacle sports.*network down/.test(e)));
});

test("handleRequest serves health, feeds, history, odds, auth and options", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const start = NOW + 3600000;
  const store = S.createMemoryStore({
    sharp: [
      { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "Los Angeles Lakers", home: "Boston Celtics", startMs: start, capturedAt: NOW - 60000, source: "sportsdata-mcp Pinnacle Arcadia", homeMl: -195, awayMl: 165, spread: -4.5, total: 225.5 },
      { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "Los Angeles Lakers", home: "Boston Celtics", startMs: start, capturedAt: NOW, source: "sportsdata-mcp Pinnacle Arcadia", homeMl: -205, awayMl: 175, spread: -4.5, total: 226.5 }
    ],
    odds: [{ eventKey: "espn:1", providerId: "58", providerName: "ESPN BET", sport: "basketball", league: "NBA", away: "Lakers", home: "Celtics", startMs: start, capturedAt: NOW, homeMl: -205, awayMl: 175, spread: -4.5, total: 226.5 }]
  });
  const env = { COLLECTOR_TOKEN: "secret-token" };
  const health = await W.handleRequest(new Request("https://worker.test/v1/health"), env, { store, nowMs: NOW });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), "*");
  const hb = await health.json();
  assert.equal(hb.ok, true);
  assert.equal(hb.storage, "memory");
  assert.equal(hb.durable, false);
  assert.equal(hb.service, "sportsdata-sharp-feed");
  assert.ok(hb.endpoints.includes("/v1/sharp-feed"));
  assert.ok(hb.endpoints.includes("POST /sbr"));
  assert.equal(hb.sbrProxy.configured, false);
  assert.deepEqual(hb.sbrProxy.requires, ["SBR_PROXY_TOKEN", "ALLOWED_ORIGINS"]);

  const feed = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed"), env, { store, nowMs: NOW });
  const fb = await feed.json();
  assert.equal(fb.schema, "sports-sharp-feed-v1");
  assert.equal(fb.count, 1);
  assert.equal(fb.events[0].opening.homeMl, -195);
  assert.equal(fb.events[0].latest.homeMl, -205);
  assert.equal(fb.events[0].snapshots, 2);

  const histMissing = await W.handleRequest(new Request("https://worker.test/v1/sharp-history"), env, { store, nowMs: NOW });
  assert.equal(histMissing.status, 400);
  const hist = await W.handleRequest(new Request("https://worker.test/v1/sharp-history?eventKey=pinnacle:77"), env, { store, nowMs: NOW });
  assert.equal((await hist.json()).count, 2);

  const odds = await W.handleRequest(new Request("https://worker.test/v1/odds-snapshots?sport=basketball"), env, { store, nowMs: NOW });
  const ob = await odds.json();
  assert.equal(ob.schema, "sports-odds-collector-v1");
  assert.equal(ob.count, 1);
  assert.equal(ob.events[0].providerName, "ESPN BET");

  const opt = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed", { method: "OPTIONS" }), env, { store, nowMs: NOW });
  assert.equal(opt.status, 204);

  const noToken = await W.handleRequest(new Request("https://worker.test/v1/collect", { method: "POST" }), {}, { store, nowMs: NOW });
  assert.equal(noToken.status, 503);
  const wrong = await W.handleRequest(new Request("https://worker.test/v1/collect", { method: "POST", headers: { "x-collector-token": "nope" } }), env, { store, nowMs: NOW });
  assert.equal(wrong.status, 401);
  const calls = [];
  const ok = await W.handleRequest(new Request("https://worker.test/v1/collect", { method: "POST", headers: { "x-collector-token": "secret-token" } }), { ...env, PINNACLE_BASE_URL: "https://pinnacle.test/0.1", ESPN_SITE_BASE_URL: "https://espn.test", ESPN_LEAGUES: "basketball/nba" }, { store, nowMs: NOW, fetchImpl: makeCollectFetch(calls) });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).ok, true);

  assert.equal((await W.handleRequest(new Request("https://worker.test/nope"), env, { store, nowMs: NOW })).status, 404);
});

test("runScheduled and default export wire cron to waitUntil", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const store = S.createMemoryStore();
  const calls = [];
  let waited = null;
  const ctx = { waitUntil: (p) => { waited = p; } };
  const env = { PINNACLE_BASE_URL: "https://pinnacle.test/0.1", ESPN_SITE_BASE_URL: "https://espn.test", ESPN_LEAGUES: "basketball/nba" };
  const run = W.runScheduled({ scheduledTime: NOW }, env, ctx, { store, fetchImpl: makeCollectFetch(calls) });
  assert.equal(waited, run);
  const res = await run;
  assert.equal(res.ok, true);
  assert.equal(res.oddsCount, 1);
  assert.equal(res.sharpCount, 1);
  assert.equal(typeof W.default.scheduled, "function");
  assert.equal(typeof W.default.fetch, "function");
  assert.equal(W.DEFAULT_RETENTION_DAYS, 14);
  const Entry = await importWorker("worker.mjs");
  assert.deepEqual(Object.keys(Entry), ["default"], "the Worker entry exports only the default handler");
  assert.equal(typeof Entry.default.fetch, "function");
  assert.equal(typeof Entry.default.scheduled, "function");
  const wrangler = fs.readFileSync(path.join(root, "sportsdata-worker", "wrangler.jsonc"), "utf8");
  assert.match(wrangler, /"main":\s*"worker\.mjs"/);
});

test("feed cache serves repeat reads without another store query", async () => {
  const W = await importWorker("index.mjs");
  let calls = 0;
  const store = {
    kind: "memory",
    async getSharpFeedRows() { calls++; return []; },
    async getLatestRun() { return null; }
  };
  const cacheMap = new Map();
  globalThis.caches = {
    default: {
      async match(request) { return cacheMap.get(request.url) || null; },
      async put(request, response) { cacheMap.set(request.url, response); }
    }
  };
  try {
    const env = { FEED_CACHE_TTL_SECONDS: "30" };
    const first = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=5"), env, { store, nowMs: NOW });
    assert.equal(first.status, 200);
    const second = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=5"), env, { store, nowMs: NOW });
    assert.equal(second.status, 200);
    assert.equal(calls, 1, "cached feed must not read D1 again inside the TTL");
    assert.equal(second.headers.get("cache-control"), "public, max-age=30");
  } finally {
    delete globalThis.caches;
  }
});

test("failover bindings, migrations and Fly fallback files are wired", async () => {
  const W = await importWorker("index.mjs");
  const noop = () => {};
  const store = W.createStore({ DB: { prepare: noop }, DB_FALLBACK: { prepare: noop } });
  assert.equal(store.kind, "d1-failover");
  const workerConfig = fs.readFileSync(path.join(root, "sportsdata-worker", "wrangler.jsonc"), "utf8");
  assert.match(workerConfig, /DB_FALLBACK/);
  assert.match(workerConfig, /FEED_CACHE_TTL_SECONDS/);
  assert.ok(fs.existsSync(path.join(root, "sportsdata-worker", "migrations", "0004_quote_state.sql")));
  const pyConfig = fs.readFileSync(path.join(root, "sportsdataverse-py", "wrangler.jsonc"), "utf8");
  assert.match(pyConfig, /DB_FALLBACK/);
  const fallbackConfig = fs.readFileSync(path.join(root, "sportsdataverse-py", "wrangler.fallback.jsonc"), "utf8");
  assert.match(fallbackConfig, /sportsdataverse-py-fallback/);
  assert.ok(fs.existsSync(path.join(root, "sportsdataverse-py", "fly.toml")));
  assert.ok(fs.existsSync(path.join(root, "sportsdataverse-py", "Dockerfile")));
  assert.ok(fs.existsSync(path.join(root, "sportsdataverse-py", "fallback_server.py")));
});

test("compact feed rows keep older events past the 5,000 raw-row cap", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const P = await importWorker("providers.mjs");
  const startA = NOW - 600000;
  const startB = NOW + 3600000;
  const baseA = { eventKey: "pinnacle:old", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "Away A", home: "Home A", startMs: startA, source: "s" };
  const baseB = { eventKey: "pinnacle:new", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "Away B", home: "Home B", startMs: startB, source: "s" };
  const rawSharp = [
    { ...baseA, capturedAt: NOW - 7200000, homeMl: -150, awayMl: 130 },
    { ...baseA, capturedAt: NOW - 1200000, homeMl: -170, awayMl: 150 }
  ];
  for (let i = 0; i < 5002; i++) rawSharp.push({ ...baseB, capturedAt: NOW - 600000 + i, homeMl: -200 - (i % 5), awayMl: 170 + (i % 5) });
  const baseOA = { eventKey: "espn:old", providerId: "58", providerName: "ESPN BET", sport: "basketball", league: "NBA", away: "Away A", home: "Home A", startMs: startA };
  const baseOB = { ...baseOA, eventKey: "espn:new", away: "Away B", home: "Home B", startMs: startB };
  const rawOdds = [
    { ...baseOA, capturedAt: NOW - 7200000, homeMl: -150, awayMl: 130 },
    { ...baseOA, capturedAt: NOW - 1200000, homeMl: -170, awayMl: 150 }
  ];
  for (let i = 0; i < 5002; i++) rawOdds.push({ ...baseOB, capturedAt: NOW - 600000 + i, homeMl: -200, awayMl: 170 });
  const store = S.createMemoryStore({ sharp: rawSharp, odds: rawOdds });
  const sinceMs = NOW - 14 * 86400000;
  const sharpRows = await store.getSharpFeedRows({ sinceMs, limit: 200, nowMs: NOW });
  assert.ok(sharpRows.length <= 6, `compact sharp rows must stay bounded, got ${sharpRows.length}`);
  const sharpEvents = P.buildSharpFeedFromRows(sharpRows, { nowMs: NOW, sinceMs, limit: 200 });
  assert.equal(sharpEvents.length, 2);
  const oldEv = sharpEvents.find(e => e.eventKey === "pinnacle:old");
  assert.equal(oldEv.opening.homeMl, -150);
  assert.equal(oldEv.latest.homeMl, -170);
  assert.equal(oldEv.closing.homeMl, -170);
  assert.equal(oldEv.snapshots, 2);
  const rawFeed = P.buildSharpFeed(await store.getSharpSnapshots({ sinceMs, limit: 5000 }), { nowMs: NOW, sinceMs, limit: 200 });
  assert.equal(rawFeed.length, 1, "raw-row cap drops the older event");
  const sharpRes = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed"), {}, { store, nowMs: NOW });
  const sb = await sharpRes.json();
  assert.equal(sb.count, 2);
  assert.ok(sb.events.some(e => e.eventKey === "pinnacle:old"));
  const oddsRows = await store.getOddsFeedRows({ sinceMs, limit: 200, nowMs: NOW });
  assert.ok(oddsRows.length <= 6, `compact odds rows must stay bounded, got ${oddsRows.length}`);
  const oddsEvents = P.buildOddsFeedFromRows(oddsRows, { nowMs: NOW, sinceMs, limit: 200 });
  assert.equal(oddsEvents.length, 2);
  assert.equal(oddsEvents.find(e => e.eventKey === "espn:old").opening.homeMl, -150);
  const oddsRes = await W.handleRequest(new Request("https://worker.test/v1/odds-snapshots"), {}, { store, nowMs: NOW });
  assert.equal((await oddsRes.json()).count, 2);
});

test("sharp feed puts upcoming events first and keeps them inside a small limit", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const P = await importWorker("providers.mjs");
  const base = { provider: "Pinnacle", sport: "basketball", league: "NBA", away: "A", home: "H", source: "s" };
  const oldPast = { ...base, eventKey: "pinnacle:old", startMs: NOW - 4 * 3600000, capturedAt: NOW - 60000, homeMl: -150, awayMl: 130 };
  const recentPast = { ...base, eventKey: "pinnacle:recent", startMs: NOW - 3600000, capturedAt: NOW - 60000, homeMl: -160, awayMl: 140 };
  const laterUpcoming = { ...base, eventKey: "pinnacle:later", startMs: NOW + 4 * 3600000, capturedAt: NOW - 60000, homeMl: -170, awayMl: 150 };
  const soonUpcoming = { ...base, eventKey: "pinnacle:soon", startMs: NOW + 3600000, capturedAt: NOW - 60000, homeMl: -180, awayMl: 160 };
  const store = S.createMemoryStore({ sharp: [oldPast, recentPast, laterUpcoming, soonUpcoming] });
  const sinceMs = NOW - 14 * 86400000;
  const rows = await store.getSharpFeedRows({ sinceMs, limit: 2, nowMs: NOW });
  const events = P.buildSharpFeedFromRows(rows, { nowMs: NOW, sinceMs, limit: 2 });
  assert.deepEqual(events.map(e => e.eventKey), ["pinnacle:soon", "pinnacle:later"]);
  const res = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=2"), {}, { store, nowMs: NOW });
  assert.equal(res.status, 200);
  const feed = await res.json();
  assert.deepEqual(feed.events.map(e => e.eventKey), ["pinnacle:soon", "pinnacle:later"]);
  const res3 = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=3"), {}, { store, nowMs: NOW });
  const feed3 = await res3.json();
  assert.deepEqual(feed3.events.map(e => e.eventKey), ["pinnacle:soon", "pinnacle:later", "pinnacle:recent"]);
  const mcpRes = await W.handleRequest(mcpPost({
    jsonrpc: "2.0", id: 12, method: "tools/call", params: { name: "sharp_feed", arguments: { limit: 2 } }
  }), {}, { store, nowMs: NOW });
  const mcpJson = await mcpRes.json();
  assert.deepEqual(mcpJson.result.structuredContent.events.map(e => e.eventKey), ["pinnacle:soon", "pinnacle:later"]);
});

test("compact feed builder rejects a closing row captured after kickoff", async () => {
  const P = await importWorker("providers.mjs");
  const start = NOW + 3600000;
  const base = { eventKey: "pinnacle:1", provider: "Pinnacle", sport: "soccer", league: "EPL", away: "A", home: "H", startMs: start, source: "s" };
  const rows = [
    { ...base, capturedAt: NOW - 7200000, homeMl: -150, awayMl: 130, drawMl: 240, isFirst: true, totalCount: 3 },
    { ...base, capturedAt: start + 60000, homeMl: -200, awayMl: 180, drawMl: 260, isLast: true, totalCount: 3 },
    { ...base, capturedAt: start + 60000, homeMl: -200, awayMl: 180, drawMl: 260, isClose: true, totalCount: 3 }
  ];
  const ev = P.buildSharpFeedFromRows(rows, { nowMs: start + 120000 });
  assert.equal(ev.length, 1);
  assert.equal(ev[0].started, true);
  assert.equal(ev[0].closing, null);
  assert.equal(ev[0].homeClvPct, null);
  const pre = P.buildSharpFeedFromRows(rows, { nowMs: start - 60000 });
  assert.equal(pre[0].started, false);
  assert.equal(pre[0].closing, null);
});

test("D1 store builds compact role queries and maps feed rows", async () => {
  const S = await importWorker("store.mjs");
  const calls = [];
  const d1 = {
    prepare(sql) {
      const stmt = { sql, args: [] };
      return {
        bind(...args) {
          stmt.args = args;
          return {
            async all() {
              calls.push(stmt);
              if (/FROM sharp_snapshots/.test(sql)) {
                return { results: [
                  { event_key: "pinnacle:1", provider: "Pinnacle", sport: "soccer", league: "EPL", away: "A", home: "H", start_ms: NOW + 3600000, captured_at: NOW - 7200000, source: "s", home_ml: -150, away_ml: 130, draw_ml: 240, spread: -0.5, spread_odds: -110, total: 2.5, over_odds: -105, under_odds: -115, is_closing: 0, is_first: 1, is_last: 0, is_close: 0, total_count: 20 },
                  { event_key: "pinnacle:1", provider: "Pinnacle", sport: "soccer", league: "EPL", away: "A", home: "H", start_ms: NOW + 3600000, captured_at: NOW - 60000, source: "s", home_ml: -180, away_ml: 160, draw_ml: 260, spread: -0.5, spread_odds: -105, total: 2.5, over_odds: -110, under_odds: -110, is_closing: 0, is_first: 0, is_last: 1, is_close: 1, total_count: 20 }
                ] };
              }
              return { results: [
                { event_key: "espn:1", provider_id: "58", provider_name: "ESPN BET", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", start_ms: NOW + 3600000, captured_at: NOW - 60000, home_ml: -195, away_ml: 165, draw_ml: null, spread: -4.5, total: 225.5, is_pregame: 1, is_closing: 0, is_first: 1, is_last: 1, is_close: 1, total_count: 8 }
              ] };
            },
            async run() { return { meta: { changes: 0 } }; }
          };
        }
      };
    }
  };
  const store = S.createD1Store(d1);
  const sharpRows = await store.getSharpFeedRows({ sinceMs: 1000, eventKey: "pinnacle:1", provider: "pinnacle", sport: "Soccer", limit: 7, nowMs: NOW });
  const sharpSql = calls[0];
  assert.match(sharpSql.sql, /ROW_NUMBER\(\) OVER/);
  assert.match(sharpSql.sql, /COUNT\(\*\) OVER/);
  assert.match(sharpSql.sql, /event_rank/);
  assert.match(sharpSql.sql, /lower\(provider\) = \?/);
  assert.match(sharpSql.sql, /lower\(sport\) = \?/);
  assert.match(sharpSql.sql, /event_key = \?/);
  assert.match(sharpSql.sql, /LIMIT \?/);
  assert.match(sharpSql.sql, /ORDER BY sort_group ASC, sort_value ASC/);
  assert.deepEqual(sharpSql.args, [1000, "pinnacle:1", "pinnacle", "soccer", NOW, NOW, 7]);
  assert.equal(sharpRows.length, 2);
  assert.equal(sharpRows[0].isFirst, true);
  assert.equal(sharpRows[0].isLast, false);
  assert.equal(sharpRows[0].isClose, false);
  assert.equal(sharpRows[0].totalCount, 20);
  assert.equal(sharpRows[0].drawMl, 240);
  assert.equal(sharpRows[0].spreadOdds, -110);
  assert.equal(sharpRows[1].isClose, true);
  const oddsRows = await store.getOddsFeedRows({ sinceMs: 1000, eventKey: "espn:1", providerId: "58", sport: "Basketball", limit: 3, nowMs: NOW });
  const oddsSql = calls[1];
  assert.match(oddsSql.sql, /FROM odds_snapshots/);
  assert.match(oddsSql.sql, /ROW_NUMBER\(\) OVER/);
  assert.match(oddsSql.sql, /provider_id = \?/);
  assert.match(oddsSql.sql, /ORDER BY sort_group ASC, sort_value ASC/);
  assert.deepEqual(oddsSql.args, [1000, "espn:1", "58", "basketball", NOW, NOW, 3]);
  assert.equal(oddsRows.length, 1);
  assert.equal(oddsRows[0].providerName, "ESPN BET");
  assert.equal(oddsRows[0].isFirst, true);
  assert.equal(oddsRows[0].isLast, true);
  assert.equal(oddsRows[0].isClose, true);
  assert.equal(oddsRows[0].totalCount, 8);
  assert.equal(oddsRows[0].isPregame, true);
});

test("minute cron runs sharp each minute and ESPN only every fifth minute", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const env = { PINNACLE_BASE_URL: "https://pinnacle.test/0.1", ESPN_SITE_BASE_URL: "https://espn.test", ESPN_LEAGUES: "basketball/nba" };
  const minute7 = Date.UTC(2026, 11, 18, 12, 7, 0);
  const calls7 = [];
  const res7 = await W.runScheduled({ scheduledTime: minute7, cron: "* * * * *" }, env, null, { store: S.createMemoryStore(), fetchImpl: makeCollectFetch(calls7) });
  assert.equal(res7.oddsCount, 0);
  assert.equal(res7.sharpCount, 1);
  assert.ok(calls7.some(c => c.url.includes("pinnacle.test")));
  assert.ok(!calls7.some(c => c.url.includes("espn.test")));
  const minute10 = Date.UTC(2026, 11, 18, 12, 10, 0);
  const calls10 = [];
  const res10 = await W.runScheduled({ scheduledTime: minute10, cron: "* * * * *" }, env, null, { store: S.createMemoryStore(), fetchImpl: makeCollectFetch(calls10) });
  assert.equal(res10.oddsCount, 1);
  assert.equal(res10.sharpCount, 1);
  assert.ok(calls10.some(c => c.url.includes("espn.test")));
  const wrangler = fs.readFileSync(path.join(root, "sportsdata-worker", "wrangler.jsonc"), "utf8");
  assert.match(wrangler, /"crons":\s*\["\* \* \* \* \*"\]/);
  assert.match(wrangler, /"MAX_FETCH_REQUESTS":\s*"20"/);
  assert.match(wrangler, /"ESPN_MAX_LEAGUES_PER_RUN":\s*"3"/);
  assert.match(wrangler, /"PINNACLE_MAX_MATCHUPS":\s*"14"/);
});

function mcpPost(body, path = "/mcp") {
  return new Request(`https://worker.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: typeof body === "string" ? body : JSON.stringify(body)
  });
}

test("MCP endpoint completes initialize, notification and tools/list", async () => {
  const W = await importWorker("index.mjs");
  const initRes = await W.handleRequest(mcpPost({
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test-client", version: "1.0" } }
  }), {}, { nowMs: NOW });
  assert.equal(initRes.status, 200);
  assert.equal(initRes.headers.get("access-control-allow-origin"), "*");
  assert.match(initRes.headers.get("content-type") || "", /application\/json/);
  const init = await initRes.json();
  assert.equal(init.jsonrpc, "2.0");
  assert.equal(init.id, 1);
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.equal(init.result.serverInfo.name, "sportsdata-mcp");
  assert.match(init.result.serverInfo.version, /worker/);
  assert.equal(init.result.capabilities.tools.listChanged, false);
  assert.match(init.result.instructions, /sportsdata-mcp/);

  const notif = await W.handleRequest(mcpPost({ jsonrpc: "2.0", method: "notifications/initialized" }), {}, { nowMs: NOW });
  assert.equal(notif.status, 202);
  assert.equal(await notif.text(), "");

  const listRes = await W.handleRequest(mcpPost({ jsonrpc: "2.0", id: 2, method: "tools/list" }), {}, { nowMs: NOW });
  assert.equal(listRes.status, 200);
  const list = await listRes.json();
  const tools = list.result.tools;
  const names = tools.map(t => t.name);
  assert.equal(new Set(names).size, names.length, "tool names must be unique");
  assert.ok(names.length >= 100, `expected the ported catalogue, got ${names.length}`);
  for (const name of [
    "list_available_groups", "list_tools_by_capability", "collector_health",
    "sharp_feed", "sharp_history", "odds_snapshots",
    "pinnacle_sports", "pinnacle_matchup_markets", "espn_scoreboard", "espn_game_summary",
    "espn_site_call", "espn_core_call", "espn_web_call", "espn_cdn_call",
    "nhl_scores", "nhl_boxscore", "mlb_schedule", "mlb_boxscore", "nba_scoreboard_today"
  ]) {
    assert.ok(names.includes(name), `missing tool ${name}`);
  }
  const byName = new Map(tools.map(t => [t.name, t]));
  assert.deepEqual(byName.get("pinnacle_matchup_markets").inputSchema.required, ["matchupId"]);
  assert.equal(byName.get("pinnacle_sports").annotations.readOnlyHint, true);
  assert.ok(byName.get("espn_cdn_call").inputSchema.properties.operation.enum.includes("scoreboard"));
  assert.deepEqual(byName.get("sharp_history").inputSchema.required, ["eventKey"]);
  assert.ok(byName.get("mlb_meta").inputSchema.properties.type.enum.includes("positions"));

  const initFallback = await W.handleRequest(mcpPost({
    jsonrpc: "2.0", id: 3, method: "initialize", params: { protocolVersion: "2024-01-01" }
  }), {}, { nowMs: NOW });
  assert.equal((await initFallback.json()).result.protocolVersion, "2025-06-18");
  const initLatest = await W.handleRequest(mcpPost({
    jsonrpc: "2.0", id: 4, method: "initialize", params: { protocolVersion: "2025-11-25" }
  }), {}, { nowMs: NOW });
  assert.equal((await initLatest.json()).result.protocolVersion, "2025-11-25");

  const health = await (await W.handleRequest(new Request("https://worker.test/v1/health"), {}, { nowMs: NOW })).json();
  assert.ok(health.endpoints.includes("POST /mcp"));
  assert.equal(health.mcp.endpoint, "/mcp");
  assert.equal(health.mcp.transport, "streamable-http");
  assert.equal(health.mcp.tools, names.length);
  assert.equal(health.mcp.server.name, "sportsdata-mcp");
});

test("MCP tools/call executes ported sportsdata-mcp provider tools", async () => {
  const W = await importWorker("index.mjs");
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), headers: init.headers || {}, method: init.method });
    return jsonResponse({ fixture: true, source: "test" });
  };
  const call = async (name, args, env = {}) => {
    const res = await W.handleRequest(mcpPost({
      jsonrpc: "2.0", id: 9, method: "tools/call", params: { name, arguments: args }
    }), env, { fetchImpl, nowMs: NOW });
    assert.equal(res.status, 200);
    return (await res.json()).result;
  };

  let result = await call("pinnacle_matchup_markets", { matchupId: 77 }, { PINNACLE_BASE_URL: "https://pinnacle.test/0.1" });
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(result.content[0].text), { fixture: true, source: "test" });
  assert.deepEqual(result.structuredContent, { fixture: true, source: "test" });
  assert.equal(calls.at(-1).url, "https://pinnacle.test/0.1/matchups/77/markets/related/straight");
  assert.equal(calls.at(-1).method, "GET");
  assert.equal(calls.at(-1).headers["x-api-key"], "CmX2KcMrXuFmNg6YFbmTxE0y9CIrOi0R");
  assert.equal(calls.at(-1).headers.origin, "https://www.pinnacle.com");

  await call("pinnacle_sports", {}, { PINNACLE_BASE_URL: "https://pinnacle.test/0.1", PINNACLE_API_KEY: "test-key" });
  assert.equal(calls.at(-1).url, "https://pinnacle.test/0.1/sports");
  assert.equal(calls.at(-1).headers["x-api-key"], "test-key");

  await call("espn_scoreboard", { sport: "basketball", league: "nba", dates: "20261219" });
  assert.equal(calls.at(-1).url, "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=20261219");
  assert.match(calls.at(-1).headers["user-agent"], /sportsdata-mcp/);
  assert.equal(calls.at(-1).headers.origin, undefined);

  await call("espn_news", { sport: "football", league: "nfl" });
  assert.equal(calls.at(-1).url, "https://site.api.espn.com/apis/site/v2/sports/football/nfl/news?limit=50");

  await call("espn_site_call", {
    operation: "team_roster",
    path_params: { sport: "basketball", league: "nba", teamId: "2" },
    query_params: { enable: "roster" }
  });
  assert.equal(calls.at(-1).url, "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/2/roster?enable=roster");

  await call("espn_cdn_call", {
    operation: "scoreboard",
    path_params: { league: "nfl" },
    query_params: { dates: "20261219" }
  });
  assert.equal(calls.at(-1).url, "https://cdn.espn.com/core/nfl/scoreboard?xhr=1&dates=20261219");

  await call("espn_core_call", {
    operation: "event_odds",
    path_params: { sport: "football", league: "nfl", eventId: "401", competitionId: "401" }
  });
  assert.equal(calls.at(-1).url, "https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/events/401/competitions/401/odds");

  await call("nhl_scores", {});
  assert.equal(calls.at(-1).url, "https://api-web.nhle.com/v1/score/now");
  assert.match(calls.at(-1).headers["user-agent"], /sportsdata-mcp/);

  await call("nhl_boxscore", { gameId: 2024020001 });
  assert.equal(calls.at(-1).url, "https://api-web.nhle.com/v1/gamecenter/2024020001/boxscore");

  await call("mlb_schedule", { sportId: 1, teamId: 147 });
  assert.equal(calls.at(-1).url, "https://statsapi.mlb.com/api/v1/schedule?sportId=1&teamId=147");
  await call("mlb_leagues", { leagueIds: "103,104", seasons: [2025, 2026] });
  assert.equal(calls.at(-1).url, "https://statsapi.mlb.com/api/v1/league?sportId=1&leagueIds=103%2C104&seasons=2025%2C2026");
  await call("mlb_live_feed", { gamePk: 746123 });
  assert.equal(calls.at(-1).url, "https://statsapi.mlb.com/api/v1.1/game/746123/feed/live");

  await call("nba_scoreboard_today", {});
  assert.equal(calls.at(-1).url, "https://cdn.nba.com/static/json/liveData/scoreboard/todaysScoreboard_00.json");
  assert.match(calls.at(-1).headers["user-agent"], /Mozilla\/5\.0/);
  assert.equal(calls.at(-1).headers["sec-fetch-mode"], "cors");
  assert.equal(calls.at(-1).headers["x-nba-stats-origin"], "stats");
  assert.equal(calls.at(-1).headers.connection, undefined);
});

test("MCP tools/call serves worker feeds, collector health and discovery tools", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const start = NOW + 3600000;
  const store = S.createMemoryStore({
    sharp: [
      { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "Los Angeles Lakers", home: "Boston Celtics", startMs: start, capturedAt: NOW - 60000, source: "sportsdata-mcp Pinnacle Arcadia", homeMl: -195, awayMl: 165, spread: -4.5, total: 225.5 },
      { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "Los Angeles Lakers", home: "Boston Celtics", startMs: start, capturedAt: NOW, source: "sportsdata-mcp Pinnacle Arcadia", homeMl: -205, awayMl: 175, spread: -4.5, total: 226.5 }
    ],
    odds: [
      { eventKey: "espn:1", providerId: "58", providerName: "ESPN BET", sport: "basketball", league: "NBA", away: "Lakers", home: "Celtics", startMs: start, capturedAt: NOW, homeMl: -205, awayMl: 175, spread: -4.5, total: 226.5 }
    ]
  });
  const call = async (name, args) => {
    const res = await W.handleRequest(mcpPost({
      jsonrpc: "2.0", id: 11, method: "tools/call", params: { name, arguments: args }
    }, "/v1/mcp"), {}, { store, nowMs: NOW });
    assert.equal(res.status, 200);
    return await res.json();
  };

  const feed = await call("sharp_feed", { sport: "basketball" });
  assert.equal(feed.result.isError, undefined);
  assert.equal(feed.result.structuredContent.schema, "sports-sharp-feed-v1");
  assert.equal(feed.result.structuredContent.count, 1);
  assert.equal(feed.result.structuredContent.events[0].opening.homeMl, -195);
  assert.equal(feed.result.structuredContent.events[0].latest.homeMl, -205);

  const history = await call("sharp_history", { eventKey: "pinnacle:77" });
  assert.equal(history.result.structuredContent.schema, "sports-sharp-history-v1");
  assert.equal(history.result.structuredContent.count, 2);

  const odds = await call("odds_snapshots", { sport: "basketball" });
  assert.equal(odds.result.structuredContent.schema, "sports-odds-collector-v1");
  assert.equal(odds.result.structuredContent.count, 1);
  assert.equal(odds.result.structuredContent.events[0].providerName, "ESPN BET");

  const health = await call("collector_health", {});
  assert.equal(health.result.structuredContent.storage, "memory");
  assert.equal(health.result.structuredContent.mcp.endpoint, "/mcp");
  assert.match(health.result.structuredContent.mcp.server.name, /sportsdata-mcp/);

  const groups = await call("list_available_groups", {});
  const gd = groups.result.structuredContent;
  assert.equal(gd.source.project, "sportsdata-mcp");
  assert.equal(gd.source.license, "MIT");
  assert.ok(gd.groups.some(g => g.id === "pinnacle.sports" && g.provider === "pinnacle"));
  assert.ok(gd.groups.some(g => g.id === "espn.scores" && g.provider === "espn"));
  assert.ok(gd.groups.some(g => g.id === "nhl.game"));
  assert.ok(gd.groups.some(g => g.id === "mlb.game"));
  assert.ok(gd.groups.some(g => g.id === "nba.public.cdn"));
  assert.ok(gd.groups.some(g => g.id === "worker.data" && g.provider === "sportsdata-worker"));
  assert.equal(gd.toolCount, 110);

  const capability = await call("list_tools_by_capability", { capability: "sport.event_markets" });
  assert.ok(capability.result.structuredContent.tools.some(t => t.tool === "pinnacle_matchup_markets" && t.provider === "pinnacle"));
  const allCapabilities = await call("list_tools_by_capability", {});
  assert.ok(Object.keys(allCapabilities.result.structuredContent.capabilities).length > 5);

  const missing = await call("sharp_history", {});
  assert.equal(missing.error.code, -32602);
  const unknown = await call("not_a_real_tool", {});
  assert.equal(unknown.error.code, -32602);
  const badOperation = await call("espn_site_call", { operation: "no_such_operation" });
  assert.equal(badOperation.error.code, -32602);
  const badPath = await call("espn_site_call", { operation: "team_roster", path_params: { sport: "basketball", league: "nba" } });
  assert.equal(badPath.error.code, -32602);
  const badEnum = await call("mlb_meta", { type: "not_a_lookup" });
  assert.equal(badEnum.error.code, -32602);
  const badArgs = await call("sharp_feed", []);
  assert.equal(badArgs.error.code, -32602);
});

test("MCP endpoint returns JSON-RPC errors, CORS and safe method handling", async () => {
  const W = await importWorker("index.mjs");
  let res = await W.handleRequest(new Request("https://worker.test/mcp"), {}, { nowMs: NOW });
  assert.equal(res.status, 405);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.match(res.headers.get("allow") || "", /POST/);
  assert.equal((await res.json()).error.code, -32000);

  res = await W.handleRequest(new Request("https://worker.test/mcp", { method: "DELETE" }), {}, { nowMs: NOW });
  assert.equal(res.status, 204);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");

  res = await W.handleRequest(new Request("https://worker.test/mcp", { method: "OPTIONS" }), {}, { nowMs: NOW });
  assert.equal(res.status, 204);
  assert.match(res.headers.get("access-control-allow-headers") || "", /mcp-protocol-version/);
  assert.match(res.headers.get("access-control-allow-methods") || "", /DELETE/);

  res = await W.handleRequest(new Request("https://worker.test/mcp", { method: "PUT" }), {}, { nowMs: NOW });
  assert.equal(res.status, 405);

  res = await W.handleRequest(mcpPost("{bad json"), {}, { nowMs: NOW });
  assert.equal(res.status, 400);
  const parseError = await res.json();
  assert.equal(parseError.error.code, -32700);
  assert.equal(parseError.id, null);

  res = await W.handleRequest(mcpPost({ jsonrpc: "2.0", id: 1, method: "nope" }), {}, { nowMs: NOW });
  assert.equal((await res.json()).error.code, -32601);

  res = await W.handleRequest(mcpPost({ jsonrpc: "1.0", id: 1, method: "ping" }), {}, { nowMs: NOW });
  assert.equal((await res.json()).error.code, -32600);

  res = await W.handleRequest(mcpPost([]), {}, { nowMs: NOW });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error.code, -32600);

  res = await W.handleRequest(mcpPost([
    { jsonrpc: "2.0", id: 2, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" }
  ]), {}, { nowMs: NOW });
  const batch = await res.json();
  assert.equal(Array.isArray(batch), true);
  assert.equal(batch.length, 1);
  assert.deepEqual(batch[0].result, {});

  res = await W.handleRequest(mcpPost([{ jsonrpc: "2.0", method: "notifications/initialized" }]), {}, { nowMs: NOW });
  assert.equal(res.status, 202);

  res = await W.handleRequest(mcpPost({
    jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "nhl_scores", arguments: {} }
  }), {}, { nowMs: NOW, fetchImpl: async () => htmlResponse("<html>blocked</html>") });
  const failed = (await res.json()).result;
  assert.equal(failed.isError, true);
  assert.match(failed.content[0].text, /non-JSON|blocked|challenge/i);
  assert.equal(failed.structuredContent, undefined);

  res = await W.handleRequest(mcpPost({
    jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "pinnacle_sports", arguments: {} }
  }), {}, { nowMs: NOW, fetchImpl: async () => ({ ok: false, status: 403, text: async () => "Forbidden" }) });
  const forbidden = (await res.json()).result;
  assert.equal(forbidden.isError, true);
  assert.match(forbidden.content[0].text, /HTTP 403/);

  res = await W.handleRequest(mcpPost({
    jsonrpc: "2.0", id: 5, method: "ping", params: { pad: "x".repeat(300 * 1024) }
  }), {}, { nowMs: NOW });
  assert.equal(res.status, 413);
  assert.equal((await res.json()).error.code, -32600);

  res = await W.handleRequest(mcpPost({
    jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "list_available_groups" }
  }), {}, { nowMs: NOW });
  assert.equal((await res.json()).result.structuredContent.toolCount, 110);
});

test("combined Worker serves the SBR proxy at /sbr and POST / with token and origin checks", async () => {
  const W = await importWorker("index.mjs");
  const origin = "https://dashboard.example";
  const env = { SBR_PROXY_TOKEN: "sbr-secret", ALLOWED_ORIGINS: `${origin},http://localhost:3001` };
  const upstream = "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service";
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ data: { currentLines: [] } }), {
      status: 200,
      headers: { "content-type": "application/json" }
    });
  };
  const sbrPost = (path, opts = {}) => {
    const headers = { ...(opts.headers || {}) };
    if (opts.origin !== null) headers.origin = opts.origin === undefined ? origin : opts.origin;
    if (opts.token !== null) headers["x-proxy-token"] = opts.token === undefined ? "sbr-secret" : opts.token;
    const method = opts.method || "POST";
    const init = { method, headers };
    if (method !== "GET" && method !== "HEAD") {
      init.body = opts.body === undefined ? JSON.stringify({ query: "query { currentLines }", endpoint: upstream }) : opts.body;
    }
    return new Request(`https://worker.test${path}`, init);
  };
  const preflight = (path, requestOrigin) => new Request(`https://worker.test${path}`, {
    method: "OPTIONS",
    headers: { origin: requestOrigin }
  });

  for (const path of ["/sbr", "/sbr-proxy", "/"]) {
    const pre = await W.handleRequest(preflight(path, origin), env, { fetchImpl, nowMs: NOW });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get("access-control-allow-origin"), origin);
    assert.equal(pre.headers.get("vary"), "Origin");
    assert.match(pre.headers.get("access-control-allow-headers") || "", /x-proxy-token/i);
  }
  const evilPre = await W.handleRequest(preflight("/sbr", "https://evil.example"), env, { fetchImpl, nowMs: NOW });
  assert.equal(evilPre.status, 403);
  assert.equal(evilPre.headers.get("access-control-allow-origin"), null);

  for (const path of ["/sbr", "/sbr-proxy", "/"]) {
    const res = await W.handleRequest(sbrPost(path), env, { fetchImpl, nowMs: NOW });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
    assert.deepEqual(await res.json(), { data: { currentLines: [] } });
  }
  assert.equal(calls.length, 3);
  assert.ok(calls.every(c => c.url === upstream));
  assert.ok(calls.every(c => c.init.headers.origin === "https://www.bookmakersreview.com"));
  assert.ok(calls.every(c => JSON.stringify(c.body) === JSON.stringify({ query: "query { currentLines }" })));

  const wrongToken = await W.handleRequest(sbrPost("/sbr", { token: "wrong-token" }), env, { fetchImpl, nowMs: NOW });
  assert.equal(wrongToken.status, 401);
  assert.equal(wrongToken.headers.get("access-control-allow-origin"), origin);
  const missingOrigin = await W.handleRequest(sbrPost("/sbr", { origin: null }), env, { fetchImpl, nowMs: NOW });
  assert.equal(missingOrigin.status, 403);
  assert.equal(calls.length, 3, "rejected SBR requests must not reach upstream");

  const getSbr = await W.handleRequest(sbrPost("/sbr", { method: "GET", body: undefined, token: null }), env, { fetchImpl, nowMs: NOW });
  assert.equal(getSbr.status, 405);
  assert.match(getSbr.headers.get("allow") || "", /POST/);

  const unconfigured = await W.handleRequest(sbrPost("/sbr"), {}, { fetchImpl, nowMs: NOW });
  assert.equal(unconfigured.status, 503);
  assert.match((await unconfigured.json()).errors[0].message, /SBR_PROXY_TOKEN/);
  assert.equal(calls.length, 3);

  const health = await W.handleRequest(new Request("https://worker.test/"), env, { nowMs: NOW });
  assert.equal(health.status, 200);
  const hb = await health.json();
  assert.equal(hb.sbrProxy.configured, true);
  assert.ok(hb.endpoints.includes("POST /sbr"));
  assert.equal(hb.mcp.endpoint, "/mcp");
});

test("ESPN_COLLECTION_ENABLED=false keeps ESPN off while Pinnacle still collects", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const env = {
    ESPN_COLLECTION_ENABLED: "false",
    PINNACLE_BASE_URL: "https://pinnacle.test/0.1",
    ESPN_SITE_BASE_URL: "https://espn.test",
    ESPN_LEAGUES: "basketball/nba"
  };
  const calls = [];
  const store = S.createMemoryStore();
  const res = await W.collectOnce(env, { store, fetchImpl: makeCollectFetch(calls), nowMs: NOW });
  assert.equal(res.ok, true);
  assert.equal(res.oddsCount, 0);
  assert.equal(res.sharpCount, 1);
  assert.equal(calls.some(c => c.url.includes("espn.test")), false);
  const scheduledCalls = [];
  const scheduled = await W.runScheduled({ scheduledTime: NOW, cron: "* * * * *" }, env, null, { store: S.createMemoryStore(), fetchImpl: makeCollectFetch(scheduledCalls) });
  assert.equal(scheduled.oddsCount, 0);
  assert.equal(scheduled.sharpCount, 1);
  assert.equal(scheduledCalls.some(c => c.url.includes("espn.test")), false);
  const health = await W.handleRequest(new Request("https://worker.test/v1/health"), env, { store, nowMs: NOW });
  const hb = await health.json();
  assert.equal(hb.providers.espn.enabled, false);
  assert.ok(hb.endpoints.includes("POST /v1/props/evaluate"));
});

test("POST /v1/props/evaluate validates input and evaluates props with the shared engine", async () => {
  const W = await importWorker("index.mjs");
  W.resetPropsAbuseState();
  const reqHeaders = { "content-type": "application/json", "cf-connecting-ip": "203.0.113.10" };
  const get = await W.handleRequest(new Request("https://worker.test/v1/props/evaluate"), {}, { nowMs: NOW });
  assert.equal(get.status, 405);
  assert.equal(get.headers.get("allow"), "POST");
  const badJson = await W.handleRequest(new Request("https://worker.test/v1/props/evaluate", { method: "POST", headers: reqHeaders, body: "{bad" }), {}, { nowMs: NOW });
  assert.equal(badJson.status, 400);
  const badShape = await W.handleRequest(new Request("https://worker.test/v1/props/evaluate", { method: "POST", headers: reqHeaders, body: JSON.stringify({ options: {} }) }), {}, { nowMs: NOW });
  assert.equal(badShape.status, 400);
  const post = (body) => W.handleRequest(new Request("https://worker.test/v1/props/evaluate", {
    method: "POST", headers: reqHeaders, body: JSON.stringify(body)
  }), {}, { nowMs: NOW });
  const prop = { id: "p1", player: "Test Player", sport: "basketball", league: "NBA", team: "BOS", gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 20.5, overOdds: -110, underOdds: -110, sportsbook: "ESPN BET" };
  const res = await post({ props: [prop], betBetterProps: [], options: { sliceBudgetMs: 2 }, state: { scores: [], settings: {}, dataSettings: {} } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(res.headers.get("x-ratelimit-limit"), String(W.PROPS_EVAL_RATE_LIMIT));
  const body = await res.json();
  assert.equal(body.schema, "sports-props-eval-v1");
  assert.equal(body.counts.props, 1);
  assert.equal(body.counts.betBetterProps, 0);
  assert.equal(body.props.length, 1);
  assert.equal(body.props[0].player, "Test Player");
  assert.equal(body.props[0].missingModelData, false, "a priced prop with no logs uses MARKET_PRIOR instead of being dropped");
  assert.equal(body.props[0].marketPrior, true);
  assert.equal(body.props[0].modelSource, "MARKET_PRIOR");
  assert.equal(body.props[0].signal, "PASS");
  const tooMany = await post({ props: Array.from({ length: 5001 }, () => prop) });
  assert.equal(tooMany.status, 413);

  const skipped = await post({ props: [prop], betBetterProps: [], options: { sliceBudgetMs: 2, skipPortfolio: true, skipCopula: true, fullSimProps: true }, state: { scores: [], settings: {}, dataSettings: {} } });
  assert.equal(skipped.status, 200);
  const skippedBody = await skipped.json();
  assert.equal(skippedBody.counts.props, 1);
  assert.equal(skippedBody.props[0].missingModelData, false);
  assert.equal(skippedBody.props[0].marketPrior, true);
  assert.equal(skippedBody.props[0].bestBook, undefined, "skipPortfolio must leave global line shopping to the client");
  assert.equal(skippedBody.props[0].sgpCopula, undefined, "skipCopula must leave global same-game copula to the client");

});

test("props endpoint guards body size, content type, paths and request rate", async () => {
  const W = await importWorker("index.mjs");
  W.resetPropsAbuseState();
  const endpoint = "https://worker.test/v1/props/evaluate";
  const baseHeaders = { "content-type": "application/json", "cf-connecting-ip": "198.51.100.20" };
  const unknown = await W.handleRequest(new Request("https://worker.test/v1/props/other", { method: "POST", headers: baseHeaders, body: "{}" }), {}, { nowMs: NOW });
  assert.equal(unknown.status, 404);
  const wrongType = await W.handleRequest(new Request(endpoint, { method: "POST", headers: { "cf-connecting-ip": "198.51.100.21" }, body: "{}" }), {}, { nowMs: NOW });
  assert.equal(wrongType.status, 415);
  const bigBody = JSON.stringify({ props: [], padding: "x".repeat(W.PROPS_EVAL_MAX_BODY_BYTES) });
  const tooLarge = await W.handleRequest(new Request(endpoint, { method: "POST", headers: { ...baseHeaders, "cf-connecting-ip": "198.51.100.22" }, body: bigBody }), {}, { nowMs: NOW });
  assert.equal(tooLarge.status, 413);
  const tooManyProps = await W.handleRequest(new Request(endpoint, { method: "POST", headers: { ...baseHeaders, "cf-connecting-ip": "198.51.100.23" }, body: JSON.stringify({ props: Array.from({ length: 5001 }, () => ({ player: "P", market: "Points", line: 1.5 })) }) }), {}, { nowMs: NOW });
  assert.equal(tooManyProps.status, 413);
  const limitedHeaders = { ...baseHeaders, "cf-connecting-ip": "198.51.100.30" };
  for (let i = 0; i < W.PROPS_EVAL_RATE_LIMIT; i++) {
    const res = await W.handleRequest(new Request(endpoint, { method: "POST", headers: limitedHeaders, body: "{" }), {}, { nowMs: NOW });
    assert.equal(res.status, 400, `request ${i + 1} must pass the rate guard and fail JSON parsing`);
  }
  const blocked = await W.handleRequest(new Request(endpoint, { method: "POST", headers: limitedHeaders, body: "{" }), {}, { nowMs: NOW });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
  assert.equal(blocked.headers.get("x-ratelimit-remaining"), "0");
  const afterWindow = await W.handleRequest(new Request(endpoint, { method: "POST", headers: limitedHeaders, body: "{" }), {}, { nowMs: NOW + W.PROPS_EVAL_RATE_WINDOW_MS + 1 });
  assert.equal(afterWindow.status, 400, "rate window must reset after the window expires");
});

test("two 70-request prop refreshes inside one minute stay under the 400 request rate limit", async () => {
  const W = await importWorker("index.mjs");
  W.resetPropsAbuseState();
  const endpoint = "https://worker.test/v1/props/evaluate";
  const headers = { "content-type": "application/json", "cf-connecting-ip": "198.51.100.77" };
  const stubQE = {
    configure() {}, restoreEngineState() {}, resetEngine() {},
    evaluateAllPropsAsync: async () => ({})
  };
  const body = JSON.stringify({ props: [], betBetterProps: [] });
  for (let i = 0; i < 140; i++) {
    const res = await W.handleRequest(new Request(endpoint, { method: "POST", headers, body }), {}, { nowMs: NOW, QE: stubQE });
    assert.equal(res.status, 200, `request ${i + 1} must pass the rate guard`);
    if (i === 69) assert.equal(res.headers.get("x-ratelimit-remaining"), "330");
    if (i === 139) assert.equal(res.headers.get("x-ratelimit-remaining"), "260");
  }
});

test("busy prop evaluations refund rate budget and stale slots free after the short window", async () => {
  const W = await importWorker("index.mjs");
  W.resetPropsAbuseState();
  const endpoint = "https://worker.test/v1/props/evaluate";
  const headers = { "content-type": "application/json", "cf-connecting-ip": "198.51.100.88" };
  let started = 0;
  const makeGate = () => {
    let rel;
    const p = new Promise((resolve) => { rel = resolve; });
    return { p, rel: () => rel() };
  };
  let gate = makeGate();
  const stubQE = {
    configure() {}, restoreEngineState() {}, resetEngine() {},
    evaluateAllPropsAsync: async () => { started += 1; await gate.p; return {}; }
  };
  const body = JSON.stringify({ props: [], betBetterProps: [] });
  const post = (nowMs) => W.handleRequest(new Request(endpoint, { method: "POST", headers, body }), {}, { nowMs, QE: stubQE });
  const tick = () => new Promise(resolve => setImmediate(resolve));
  const waitStarted = async (n) => { for (let i = 0; i < 200 && started < n; i++) await tick(); };
  const r1 = post(NOW);
  const r2 = post(NOW);
  await waitStarted(2);
  const busy = await post(NOW + 100);
  assert.equal(busy.status, 429);
  assert.equal(busy.headers.get("retry-after"), "1");
  assert.equal(busy.headers.get("x-ratelimit-remaining"), "398", "a busy reject must not spend rate budget");
  gate.rel();
  const [res1, res2] = await Promise.all([r1, r2]);
  assert.equal(res1.status, 200);
  assert.equal(res2.status, 200);
  assert.equal(res2.headers.get("x-ratelimit-remaining"), "398");

  gate = makeGate();
  const hangStart = NOW + 1000;
  const h1 = post(hangStart);
  const h2 = post(hangStart);
  await waitStarted(4);
  const busyNow = await post(hangStart + 50);
  assert.equal(busyNow.status, 429, "both in-flight slots must be guarded inside the stale window");
  const h3 = post(hangStart + W.PROPS_EVAL_INFLIGHT_STALE_MS + 1);
  gate.rel();
  const [r3, r4, r5] = await Promise.all([h1, h2, h3]);
  assert.equal(r3.status, 200);
  assert.equal(r4.status, 200);
  assert.equal(r5.status, 200, "in-flight slots must free after the stale window");
});

test("migration 0003 removes only pre-fix minor-league Pinnacle rows", () => {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(":memory:");
  try {
    for (const file of ["0001_init.sql", "0002_collector_run_warnings.sql"]) {
      db.exec(fs.readFileSync(path.join(root, "sportsdata-worker", "migrations", file), "utf8"));
    }
    const cutoff = 1797705613183;
    const insert = db.prepare(`INSERT INTO sharp_snapshots
      (event_key, provider, sport, league, away, home, start_ms, captured_at, source, is_closing)
      VALUES (?, ?, ?, ?, 'Away', 'Home', ?, ?, 's', 0)`);
    const add = (eventKey, provider, sport, league, capturedAt) => {
      insert.run(eventKey, provider, sport, league, capturedAt, capturedAt);
    };
    const majors = [
      ["NBA", "basketball"], ["WNBA", "basketball"], ["NCAA", "basketball"],
      ["NCAAB", "basketball"], ["NCAAF", "football"], ["NCAA", "football"],
      ["NFL", "football"], ["NHL", "hockey"], ["MLB", "baseball"],
      ["Premier League", "soccer"], ["Champions League", "soccer"],
      ["Europa League", "soccer"], ["Conference League", "soccer"],
      ["Spain - La Liga", "soccer"], ["Italy - Serie A", "soccer"],
      ["France - Ligue 1", "soccer"], ["Germany - Bundesliga", "soccer"]
    ];
    majors.forEach(([league, sport], i) => add(`major:${i}`, "Pinnacle", sport, league, cutoff - 60000));
    add("pre-minor:1", "Pinnacle", "basketball", "Spain - Segunda FEB", cutoff - 60000);
    add("pre-minor:2", "Pinnacle", "basketball", "Argentina - La Liga", cutoff - 1);
    add("pre-minor:3", "Pinnacle", "basketball", "Germany - Bundesliga", cutoff - 60000);
    add("post-fix:1", "Pinnacle", "basketball", "Australia - NBL", cutoff);
    add("post-fix:2", "Pinnacle", "basketball", "Portugal - Proliga", cutoff + 60000);
    add("other-provider", "Other", "basketball", "Spain - Segunda FEB", cutoff - 60000);

    const cleanupSql = fs.readFileSync(path.join(root, "sportsdata-worker", "migrations", "0003_cleanup_pre_fix_minor_pinnacle_rows.sql"), "utf8");
    db.exec(cleanupSql);
    const remaining = new Set(db.prepare("SELECT event_key FROM sharp_snapshots").all().map(r => r.event_key));
    for (let i = 0; i < majors.length; i++) assert.ok(remaining.has(`major:${i}`), `major:${i} must stay`);
    for (const kept of ["post-fix:1", "post-fix:2", "other-provider"]) assert.ok(remaining.has(kept), `${kept} must stay`);
    for (const removed of ["pre-minor:1", "pre-minor:2", "pre-minor:3"]) assert.ok(!remaining.has(removed), `${removed} must be deleted`);
    assert.equal(remaining.size, majors.length + 3);

    db.exec(cleanupSql);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sharp_snapshots").get().n, majors.length + 3, "cleanup must be safe to rerun");
  } finally {
    db.close();
  }
});

test("sharp feed uses the Fly fallback when D1 hits the daily read limit", async () => {
  const W = await importWorker("index.mjs");
  const quota = "D1_ERROR: Your account has exceeded D1's free tier daily row read limit.";
  const failing = {
    kind: "d1",
    async getSharpFeedRows() { throw new Error(quota); },
    async getLatestRun() { return null; }
  };
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return { ok: true, status: 200, text: async () => JSON.stringify({ schema: "sports-sharp-feed-v1", count: 0, events: [] }) };
  };
  const env = { SHARP_FALLBACK_URL: "https://sharp-fallback.test", SHARP_FEED_SOURCE: "fly" };
  const res = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=5"), env, { store: failing, fetchImpl, nowMs: NOW });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.fallback, true);
  assert.equal(body.fallbackSource, "https://sharp-fallback.test");
  assert.deepEqual(calls, ["https://sharp-fallback.test/v1/sharp-feed?limit=5"]);
  assert.equal(res.headers.get("x-sharp-fallback"), "fly");

  const noFallback = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=5"), {}, { store: failing, nowMs: NOW });
  assert.equal(noFallback.status, 503, "D1 quota errors must return a clear 503, not an opaque Worker exception");
  const err = await noFallback.json();
  assert.match(err.error, /row read limit/);
  assert.ok(err.retryAt.endsWith("T00:00:00.000Z"));
  assert.ok(Number(noFallback.headers.get("retry-after")) > 0);
});

test("health and odds snapshots prefer the Fly mirror in fly mode", async () => {
  const W = await importWorker("index.mjs");
  const flyHealth = {
    ok: true, service: "sportsdata-sharp-feed-fly", version: "1.2.0",
    generatedAt: "2026-12-21T17:50:26.918Z", storage: "sqlite", durable: true, fallback: true,
    lastRun: { id: 11, startedAt: 1, finishedAt: 2, oddsCount: 0, sharpCount: 3, errors: "", warnings: "", ok: true }
  };
  const flyOdds = {
    schema: "sports-odds-collector-v1", generatedAt: "2026-12-21T17:50:26.514Z",
    source: "sportsdata-sharp-fallback (Fly.io mirror)", fallback: true, count: 0, events: []
  };
  const calls = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    calls.push(u);
    if (u.endsWith("/v1/health")) return { ok: true, status: 200, text: async () => JSON.stringify(flyHealth) };
    if (u.includes("/v1/odds-snapshots")) return { ok: true, status: 200, text: async () => JSON.stringify(flyOdds) };
    return { ok: false, status: 404, text: async () => "{}" };
  };
  let d1Reads = 0;
  const d1 = {
    kind: "d1",
    async getLatestRun() { d1Reads++; return { id: 1318, ok: true }; },
    async getOddsFeedRows() { d1Reads++; throw new Error("D1_ERROR: row read limit exceeded"); }
  };
  const env = { SHARP_FALLBACK_URL: "https://sharp-fallback.test", SHARP_FEED_SOURCE: "fly" };

  const healthRes = await W.handleRequest(new Request("https://worker.test/v1/health"), env, { store: d1, fetchImpl, nowMs: NOW });
  assert.equal(healthRes.status, 200);
  const hb = await healthRes.json();
  assert.equal(hb.service, "sportsdata-sharp-feed");
  assert.equal(hb.lastRun.id, 11);
  assert.equal(hb.lastRunSource, "fly");
  assert.equal(hb.sharpFeedSource, "fly");
  assert.equal(hb.storage, "sqlite");
  assert.equal(hb.sharpMirror.active, true);
  assert.equal(hb.sharpMirror.lastRun.id, 11);
  assert.equal(hb.sharpMirror.storage, "sqlite");
  assert.equal(hb.d1.storage, "d1", "health must expose the D1 store separately from the Fly mirror");
  assert.equal(hb.d1.lastRun.id, 1318);
  assert.equal(hb.d1.lastRunSource, "d1");
  assert.equal(hb.sbrProxy.configured, false);
  assert.equal(d1Reads, 1, "health reads the latest D1 run once for the D1 row");

  const oddsRes = await W.handleRequest(new Request("https://worker.test/v1/odds-snapshots?limit=1"), env, { store: d1, fetchImpl, nowMs: NOW });
  assert.equal(oddsRes.status, 200);
  const ob = await oddsRes.json();
  assert.equal(ob.schema, "sports-odds-collector-v1");
  assert.equal(ob.fallback, true);
  assert.equal(ob.fallbackSource, "https://sharp-fallback.test");
  assert.ok(calls.includes("https://sharp-fallback.test/v1/odds-snapshots?limit=1"));
  assert.equal(d1Reads, 1, "odds feed must not read D1 when the Fly mirror answers");

  const fallbackRes = await W.handleRequest(new Request("https://worker.test/v1/health"), {}, { store: { kind: "memory", async getLatestRun() { return null; } }, nowMs: NOW });
  const fb = await fallbackRes.json();
  assert.equal(fb.lastRunSource, "d1");
  assert.equal(fb.sharpMirror, null);
});

test("Fly collector records sharp prop count and run without throwing", async () => {
  const { collectSharpOnce } = await import("../sportsdata-worker/fly_server.mjs");
  const S = await importWorker("store.mjs");
  const store = S.createMemoryStore();
  const out = await collectSharpOnce(
    { PINNACLE_SPORTS: "Basketball", MAX_FETCH_REQUESTS: "3" },
    store, NOW,
    async () => ({ ok: false, status: 500, headers: { get: () => null }, text: async () => "down" })
  );
  assert.equal(out.sharpPropCount, 0);
  assert.ok(Array.isArray(out.errors));
  const run = await store.getLatestRun();
  assert.ok(run && run.startedAt === NOW, "the collector must still record its run");
});

test("Worker uses fresh D1 feed when the Fly mirror has 0 fresh quotes", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const freshAt = NOW - 1000;
  const store = S.createMemoryStore({ sharp: [{
    eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "LAL", home: "BOS", startMs: NOW + 3600000, capturedAt: freshAt, sourceQuoteAt: freshAt,
    source: "s", homeMl: -195, awayMl: 165
  }] });
  const fetchImpl = async (url) => String(url).includes("/v1/sharp-feed")
    ? { ok: true, status: 200, text: async () => JSON.stringify({ schema: "sports-sharp-feed-v1", freshCount: 0, count: 1, events: [{ eventKey: "pinnacle:88", capturedAt: NOW - 3600000, sourceQuoteAt: null }] }) }
    : { ok: false, status: 404, text: async () => "{}" };
  const env = { SHARP_FALLBACK_URL: "https://sharp-fallback.test", SHARP_FEED_SOURCE: "fly" };
  const res = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=5"), env, { store, fetchImpl, nowMs: NOW });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.fallback, false);
  assert.equal(body.freshCount, 1);
  assert.equal(body.events[0].eventKey, "pinnacle:77");
});

test("Worker falls back to D1 for CLV signals when the preferred mirror fails", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const base = {
    eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "LAL", home: "BOS", startMs: NOW + 3600000, source: "s", homeMl: -195, awayMl: 165,
    capturedAt: NOW - 1000, sourceQuoteAt: NOW - 1000
  };
  const store = S.createMemoryStore({ sharp: [base] });
  const env = { SHARP_FALLBACK_URL: "https://sharp-fallback.test", SHARP_FEED_SOURCE: "fly" };
  const res = await W.handleRequest(new Request("https://worker.test/v1/clv/signals", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ signals: [{ eventKey: "pinnacle:77", market: "moneyline", side: "home", source: "app-model", takenAt: NOW }] })
  }), env, { store, fetchImpl: async () => ({ ok: false, status: 503, text: async () => "{}" }), nowMs: NOW });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.recorded, 1);
  assert.equal(body.fallback, true);
  assert.equal(body.fallbackSource, "d1");
  assert.equal(body.flyUnavailable, true);
  assert.equal((await store.getClvSignals({})).length, 1);
});

test("server CLV records spread with away spread price and rejects unpriced game props", async () => {
  const S = await importWorker("store.mjs");
  const { recordClvSignal } = await import("../sportsdata-worker/clv.mjs");
  const base = {
    eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "LAL", home: "BOS", startMs: NOW + 3600000, source: "s",
    homeMl: -195, awayMl: 165, spread: -4.5, total: 225.5, overOdds: -108, underOdds: -112
  };
  const store = S.createMemoryStore({ sharp: [
    { ...base, capturedAt: NOW - 3600000, sourceQuoteAt: NOW - 3600000, spreadOdds: -105, awaySpreadOdds: -115 },
    { ...base, capturedAt: NOW - 1000, sourceQuoteAt: NOW - 1000, spreadOdds: -115, awaySpreadOdds: -105 }
  ] });
  const res = await recordClvSignal(store, { eventKey: "pinnacle:77", market: "spread", side: "away", source: "app-model", takenAt: NOW }, NOW);
  assert.equal(res.recorded, true, res.reason);
  assert.ok(res.signal.takenProb > 0 && res.signal.takenProb < 1, "away spread prob must come from the away spread price");
  const gp = await recordClvSignal(store, { eventKey: "pinnacle:77", market: "game_prop", side: "over", source: "app-model", takenAt: NOW }, NOW);
  assert.equal(gp.recorded, false);
  assert.match(gp.reason, /outside sharp CLV scope/);
});

test("Worker D1 sharp feed attaches stored player props with source quote time", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const at = NOW - 1000;
  const store = S.createMemoryStore({
    sharp: [{
      eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
      away: "LAL", home: "BOS", startMs: NOW + 3600000, capturedAt: at, sourceQuoteAt: at,
      source: "s", homeMl: -195, awayMl: 165
    }],
    sharpProps: [{
      provider: "Pinnacle", eventKey: "pinnacle:77", sport: "basketball", league: "NBA",
      away: "LAL", home: "BOS", startMs: NOW + 3600000, capturedAt: at, sourceQuoteAt: at,
      player: "Test Player", market: "Total Points", line: 24.5, overOdds: -115, underOdds: -105
    }]
  });
  const res = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=5"), {}, { store, nowMs: NOW });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.events[0].props.length, 1);
  assert.equal(body.events[0].props[0].player, "Test Player");
  assert.equal(body.events[0].props[0].sourceQuoteAt, at);
});

test("spread CLV uses handicap line movement even when prices do not move", async () => {
  const S = await importWorker("store.mjs");
  const { recordClvSignal, closeOpenClvSignals } = await import("../sportsdata-worker/clv.mjs");
  const base = {
    eventKey: "pinnacle:88", provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "LAL", home: "BOS", startMs: NOW + 3600000, source: "s",
    homeMl: -110, awayMl: -110, spread: -4.5, spreadOdds: -110, awaySpreadOdds: -110,
    total: 220.5, overOdds: -110, underOdds: -110
  };
  const store = S.createMemoryStore({ sharp: [
    { ...base, capturedAt: NOW - 3600000, sourceQuoteAt: NOW - 3600000 },
    { ...base, capturedAt: NOW - 1000, sourceQuoteAt: NOW - 1000 }
  ] });
  const home = await recordClvSignal(store, { eventKey: "pinnacle:88", market: "spread", side: "home", source: "app-model", takenAt: NOW }, NOW);
  const away = await recordClvSignal(store, { eventKey: "pinnacle:88", market: "spread", side: "away", source: "app-model", takenAt: NOW }, NOW);
  assert.equal(home.recorded, true, home.reason);
  assert.equal(home.signal.takenLine, -4.5);
  assert.equal(away.signal.takenLine, 4.5);
  // Close line moves two points toward the home team with identical prices.
  await store.saveSharpSnapshots([{
    ...base, spread: -6.5, capturedAt: base.startMs - 500, sourceQuoteAt: base.startMs - 500
  }]);
  const closed = await closeOpenClvSignals(store, base.startMs + 1000);
  assert.equal(closed.closed, 2);
  const signals = await store.getClvSignals({});
  const closedHome = signals.find(s => s.side === "home");
  const closedAway = signals.find(s => s.side === "away");
  assert.ok(closedHome.clvPct > 0, `home -4.5 vs close -6.5 must earn positive line CLV, got ${closedHome.clvPct}`);
  assert.ok(closedAway.clvPct < 0, `away +4.5 vs close +6.5 must show negative line CLV, got ${closedAway.clvPct}`);
  assert.equal(closedHome.takenLine, -4.5);
});

test("Fly mirror odds feed serves Pinnacle sharp snapshots", async () => {
  const { handleFlyRequest } = await import("../sportsdata-worker/fly_server.mjs");
  const rows = [{
    eventKey: "pinnacle:1642215998", provider: "Pinnacle", sport: "hockey", league: "NHL",
    away: "Columbus Blue Jackets", home: "Philadelphia Flyers", startMs: NOW + 3600000, capturedAt: NOW - 5000,
    source: "sportsdata-mcp Pinnacle Arcadia", homeMl: -101, awayMl: -109, drawMl: null,
    spread: -1.5, spreadOdds: -267, total: 6, overOdds: -110, underOdds: -110,
    isFirst: 1, isLast: 1, isClose: 0, totalCount: 1
  }];
  const store = { async getSharpFeedRows() { return rows; } };
  const out = await handleFlyRequest("GET", new URL("https://fly.test/v1/odds-snapshots?limit=5"), {}, store, NOW);
  assert.equal(out.status, 200);
  assert.equal(out.body.schema, "sports-odds-collector-v1");
  assert.equal(out.body.provider, "Pinnacle");
  assert.equal(out.body.count, 1);
  const ev = out.body.events[0];
  assert.equal(ev.providerId, "pinnacle");
  assert.equal(ev.providerName, "Pinnacle");
  assert.equal(ev.eventKey, "pinnacle:1642215998");
  assert.equal(ev.home, "Philadelphia Flyers");
  assert.equal(ev.homeMl, -101);
  assert.equal(ev.awayMl, -109);
  assert.equal(ev.spread, -1.5);
  assert.equal(ev.total, 6);
  assert.equal(ev.latest.spreadOdds, -267);
  assert.equal(ev.latest.underOdds, -110);
});

test("parsePinnacleProps reads player props from related special matchups", async () => {
  const P = await importWorker("providers.mjs");
  const props = P.parsePinnacleProps(relatedPropsFixture(), marketsFixture(), matchupFixture(), NOW);
  assert.equal(props.length, 2);
  const quoted = P.parsePinnacleProps(relatedPropsFixture(), marketsFixture(), matchupFixture(), NOW, { sourceQuoteAt: NOW - 250 });
  assert.equal(quoted[0].sourceQuoteAt, NOW - 250, "props carry the markets quote time");
  const points = props.find(p => p.player === "Test Player");
  assert.equal(points.market, "Total Points");
  assert.equal(points.line, 24.5);
  assert.equal(points.overOdds, -115);
  assert.equal(points.underOdds, -105);
  const pra = props.find(p => p.player === "Test Guard");
  assert.equal(pra.market, "Points + Rebounds + Assists");
  assert.equal(pra.line, 41.5);
  assert.equal(pra.overOdds, 110);
  assert.equal(pra.underOdds, -130);

  // Live Pinnacle related entries use category "Game Props" for team markets
  // and may use units "Regular" for player markets described in words.
  const related = [
    { id: 601, type: "special", units: "Points", special: { category: "Game Props", description: "Total Points by Home Team" } },
    { id: 602, type: "special", units: "Regular", special: { category: "Player Props", description: "Total Shots on Goal by Test Skater" } },
    { id: 603, type: "special", units: "Regular", special: { category: "Player Props", description: "Test Guard Total Points" } }
  ];
  const markets = [
    { matchupId: 601, type: "total", period: 0, prices: [{ participantId: 1, points: 2.5, price: -110 }, { participantId: 2, points: 2.5, price: -110 }] },
    { matchupId: 602, type: "total", period: 0, prices: [{ participantId: 1, points: 2.5, price: 120 }, { participantId: 2, points: 2.5, price: -145 }] },
    { matchupId: 603, type: "total", period: 0, prices: [{ participantId: 1, points: 18.5, price: -115 }, { participantId: 2, points: 18.5, price: -105 }] }
  ];
  const live = P.parsePinnacleProps(related, markets, matchupFixture(), NOW);
  assert.equal(live.length, 2, "Game Props team markets must be skipped");
  const skater = live.find(p => p.player === "Test Skater");
  assert.equal(skater.market, "Total Shots on Goal");
  assert.equal(skater.overOdds, 120);
  const guard = live.find(p => p.player === "Test Guard");
  assert.equal(guard.market, "Total Points");
  assert.equal(guard.line, 18.5);
});

test("parsePinnacleProps keeps combo and one-sided player prop markets", async () => {
  const P = await importWorker("providers.mjs");
  const related = [
    { id: 801, type: "special", units: "Regular", special: { category: "Player Props", description: "Test Guard Points + Assists" } },
    { id: 802, type: "special", units: "Regular", special: { category: "Player Props", description: "Test Wing Points + Rebounds" } },
    { id: 803, type: "special", units: "Regular", special: { category: "Player Props", description: "Test Center Rebounds + Assists" } },
    { id: 804, type: "special", units: "Regular", special: { category: "Player Props", description: "Test Milestone Total Points" } }
  ];
  const markets = [
    { matchupId: 801, type: "total", period: 0, prices: [{ participantId: 1, designation: "over", points: 28.5, price: -115 }, { participantId: 2, designation: "under", points: 28.5, price: -105 }] },
    { matchupId: 802, type: "total", period: 0, prices: [{ participantId: 1, designation: "over", points: 30.5, price: -110 }, { participantId: 2, designation: "under", points: 30.5, price: -110 }] },
    { matchupId: 803, type: "total", period: 0, prices: [{ participantId: 1, designation: "over", points: 12.5, price: -110 }, { participantId: 2, designation: "under", points: 12.5, price: -110 }] },
    { matchupId: 804, type: "total", period: 0, prices: [{ participantId: 1, designation: "over", points: 24.5, price: -120 }] }
  ];
  const props = P.parsePinnacleProps(related, markets, matchupFixture(), NOW);
  assert.ok(props.find(p => p.player === "Test Guard" && p.market === "Points + Assists"), "combo description must strip the market from the player name");
  assert.ok(props.find(p => p.player === "Test Wing" && p.market === "Points + Rebounds"));
  assert.ok(props.find(p => p.player === "Test Center" && p.market === "Rebounds + Assists"));
  const milestone = props.find(p => p.player === "Test Milestone");
  assert.ok(milestone, "one-sided prop must be kept");
  assert.equal(milestone.market, "Total Points");
  assert.equal(milestone.overOdds, -120);
  assert.equal(milestone.underOdds, null);
});

test("parsePinnacleProps recognizes baseball, football and hockey player prop descriptions", async () => {
  const P = await import("../sportsdata-worker/providers.mjs");
  const related = [
    { id: 701, type: "special", units: "Regular", special: { category: "Player Props", description: "Total Home Runs by Batter One" } },
    { id: 702, type: "special", units: "Regular", special: { category: "Player Props", description: "Total Strikeouts by Pitcher One" } },
    { id: 703, type: "special", units: "Regular", special: { category: "Player Props", description: "Total Goals by Skater One" } },
    { id: 704, type: "special", units: "Regular", special: { category: "Player Props", description: "Total Sacks by Defender One" } },
    { id: 705, type: "special", units: "Regular", special: { category: "Player Props", description: "Total Shots by Player One" } }
  ];
  const markets = related.map(r => ({
    matchupId: r.id, type: "total", period: 0,
    prices: [{ participantId: 1, points: 1.5, price: -110 }, { participantId: 2, points: 1.5, price: -110 }]
  }));
  const props = P.parsePinnacleProps(related, markets, matchupFixture(), NOW);
  assert.deepEqual(props.map(p => `${p.player}|${p.market}`).sort(), [
    "Batter One|Home Runs", "Defender One|Sacks", "Pitcher One|Strikeouts", "Player One|Total Shots", "Skater One|Total Goals"
  ]);
});

test("Fly sharp feed attaches stored Pinnacle player props to events", async () => {
  const { handleFlyRequest } = await import("../sportsdata-worker/fly_server.mjs");
  const rows = [{
    eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "Los Angeles Lakers", home: "Boston Celtics", startMs: NOW + 3600000, capturedAt: NOW - 5000,
    source: "sportsdata-mcp Pinnacle Arcadia", homeMl: -195, awayMl: 165,
    isFirst: 1, isLast: 1, isClose: 0, totalCount: 1
  }];
  const store = {
    async getSharpFeedRows() { return rows; },
    async getSharpProps() { return [{ provider: "Pinnacle", eventKey: "pinnacle:77", player: "Test Player", market: "Total Points", line: 24.5, overOdds: -115, underOdds: -105, capturedAt: NOW - 5000 }]; }
  };
  const out = await handleFlyRequest("GET", new URL("https://fly.test/v1/sharp-feed?limit=5"), {}, store, NOW);
  assert.equal(out.status, 200);
  assert.equal(out.body.events.length, 1);
  assert.equal(out.body.events[0].props.length, 1);
  assert.equal(out.body.events[0].props[0].player, "Test Player");
  assert.equal(out.body.events[0].props[0].market, "Total Points");
  assert.equal(out.body.events[0].props[0].overOdds, -115);
});

test("memory store replaces sharp props per event and serves them by window", async () => {
  const S = await importWorker("store.mjs");
  const store = S.createMemoryStore();
  const saved = await store.saveSharpProps([{
    eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "Lakers", home: "Celtics", startMs: NOW + 3600000, capturedAt: NOW,
    props: [{ player: "Test Player", market: "Total Points", line: 24.5, overOdds: -115, underOdds: -105, capturedAt: NOW }]
  }]);
  assert.equal(saved, 1);
  const got = await store.getSharpProps({ sinceMs: NOW - 1000, eventKey: "pinnacle:77", provider: "Pinnacle" });
  assert.equal(got.length, 1);
  assert.equal(got[0].player, "Test Player");
  await store.saveSharpProps([{
    eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "Lakers", home: "Celtics", startMs: NOW + 3600000, capturedAt: NOW + 1000,
    props: [{ player: "New Player", market: "Total Assists", line: 6.5, overOdds: -110, underOdds: -110, capturedAt: NOW + 1000 }]
  }]);
  const replaced = await store.getSharpProps({ sinceMs: 0, eventKey: "pinnacle:77" });
  assert.equal(replaced.length, 1);
  assert.equal(replaced[0].player, "New Player");
  await store.saveSharpProps([{
    eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "Lakers", home: "Celtics", startMs: NOW + 3600000, capturedAt: NOW + 2000, props: [], propsFetched: true
  }]);
  const preserved = await store.getSharpProps({ sinceMs: 0, eventKey: "pinnacle:77" });
  assert.equal(preserved.length, 1, "an empty prop fetch must not delete stored props");
  assert.equal(preserved[0].player, "New Player");
});

test("SBR collection maps league keys and collects player prop odds from mocked responses", async () => {
  const { collectSbrOnce, applyMigrations } = await import("../sportsdata-worker/fly_server.mjs");
  const { createSqliteD1 } = await import("../sportsdata-worker/fly_sqlite.mjs");
  const S = await importWorker("sbr-store.mjs");
  const db = createSqliteD1(":memory:");
  applyMigrations(db);
  const sbrStore = S.createSbrStore(db);
  const queries = [];
  const unexpected = [];
  const gql = (data) => ({ ok: true, status: 200, json: async () => ({ data }) });
  const tim = String(NOW);
  const event = {
    eid: 4807334, dt: NOW + 6 * 3600 * 1000, lid: 5, seid: 89211, des: "Detroit @ Atlanta",
    league: { nam: "National Basketball Association" },
    participants: [
      { partid: 1159, ih: true, source: { nam: "Atlanta" } },
      { partid: 1164, ih: false, source: { nam: "Detroit" } }
    ]
  };
  const gameOptions = {
    83: [{ boid: 101, nam: "Atlanta" }, { boid: 102, nam: "Detroit" }],
    401: [{ boid: 301, nam: "Atlanta -2.5" }, { boid: 302, nam: "Detroit +2.5" }],
    402: [{ boid: 201, nam: "Over" }, { boid: 202, nam: "Under" }]
  };
  const propOptions = {
    586: [{ boid: 9997326, nam: "John Collins(Over 15.5)" }, { boid: 10012611, nam: "John Collins(Under 15.5)" }],
    587: [{ boid: 9989841, nam: "John Collins(Over 6.5)" }, { boid: 9989842, nam: "John Collins(Under 6.5)" }]
  };
  const fetchImpl = async (url, init = {}) => {
    const q = JSON.parse(init.body || "{}").query || "";
    queries.push(q);
    if (q.includes("sportsbooks(")) {
      return gql({ sportsbooks: [{ sbid: 19, paid: 8, nam: "SportsBetting" }, { sbid: 23, paid: 9, nam: "Bovada" }] });
    }
    if (q.includes("marketTypes(")) {
      return gql({ marketTypes: [{ mtid: 586, spid: 5, nam: "Player Total Points" }, { mtid: 587, spid: 5, nam: "Player Total Rebounds" }] });
    }
    if (q.includes("query { events(")) return gql({ events: [event] });
    if (q.includes("query { currentLines(")) {
      const lines = [];
      for (const [paid, homeMl, awayMl] of [[8, -140, 120], [9, -135, 115]]) {
        lines.push(
          { eid: 4807334, mtid: 83, boid: 101, paid, adj: null, ap: homeMl, pri: null, tim },
          { eid: 4807334, mtid: 83, boid: 102, paid, adj: null, ap: awayMl, pri: null, tim },
          { eid: 4807334, mtid: 401, boid: 301, paid, adj: -2.5, ap: -110, pri: null, tim },
          { eid: 4807334, mtid: 401, boid: 302, paid, adj: 2.5, ap: -110, pri: null, tim },
          { eid: 4807334, mtid: 402, boid: 201, paid, adj: 219, ap: -110, pri: null, tim },
          { eid: 4807334, mtid: 402, boid: 202, paid, adj: 219, ap: -110, pri: null, tim }
        );
      }
      return gql({ currentLines: lines });
    }
    if (q.includes("bettingOptionsByEvent(")) {
      const m = q.match(/mtid: (\d+)/);
      const mtid = m ? Number(m[1]) : null;
      return gql({ bettingOptionsByEvent: propOptions[mtid] || gameOptions[mtid] || [] });
    }
    if (q.includes("getPlayersBySeason(")) {
      return gql({ getPlayersBySeason: [{ pid: 226730, tmid: 1164, player: { pid: 226730, fn: "John", lnam: "Collins" } }] });
    }
    if (q.includes("currentLinesByPlayer(")) {
      return gql({ currentLinesByPlayer: [{
        fn: "John", lnam: "Collins", pid: 226730,
        lines: [
          { mtid: 586, eid: 4807334, boid: 9997326, paid: 8, partid: 15143, adj: 15.5, pri: 1.8696, ap: -115, tim },
          { mtid: 586, eid: 4807334, boid: 10012611, paid: 8, partid: 15144, adj: 15.5, pri: 1.9524, ap: -105, tim },
          { mtid: 587, eid: 4807334, boid: 9989841, paid: 8, partid: 15143, adj: 6.5, pri: 1.9091, ap: -110, tim },
          { mtid: 587, eid: 4807334, boid: 9989842, paid: 8, partid: 15144, adj: 6.5, pri: 1.9091, ap: -110, tim }
        ]
      }] });
    }
    unexpected.push(q);
    return gql({});
  };
  const env = {
    SBR_ENABLED: "1", SBR_LEAGUES: "NBA",
    SBR_ENDPOINT: "https://ms.test.bookmakersreview.com/odds-v2-service",
    SBR_MAX_PROP_EVENTS: "4", SBR_MAX_PROP_MARKET_TYPES: "6"
  };
  const out = await collectSbrOnce(env, sbrStore, NOW, fetchImpl);
  assert.equal(out.ok, true);
  assert.equal(out.events, 1);
  assert.equal(out.lines, 12);
  assert.equal(out.props, 2);
  assert.equal(out.requests, 11);
  assert.deepEqual(out.errors, []);
  assert.deepEqual(out.warnings, []);
  assert.deepEqual(unexpected, []);
  assert.ok(queries.some(q => q.includes("currentLinesByPlayer(")), "prop collection must fetch currentLinesByPlayer");

  const odds = await sbrStore.getSbrOdds({ league: "NBA" });
  assert.equal(odds.count, 1);
  assert.equal(odds.events[0].league, "NBA", "the full upstream league name must become the short key");
  assert.equal(odds.events[0].away, "Detroit");
  assert.equal(odds.events[0].home, "Atlanta");
  assert.equal(odds.events[0].books.length, 2);
  assert.equal(odds.events[0].consensus.moneyline.homeMl, -137.5);

  const props = await sbrStore.getSbrProps({ league: "NBA", sinceMs: NOW - 1 });
  assert.equal(props.count, 2);
  const points = props.props.find(p => p.market === "Player Total Points");
  assert.ok(points);
  assert.equal(points.player, "John Collins");
  assert.equal(points.line, 15.5);
  assert.equal(points.overOdds, -115);
  assert.equal(points.underOdds, -105);
  assert.equal(points.sportsbook, "SportsBetting");
  assert.equal(points.league, "NBA");
  const rebounds = props.props.find(p => p.market === "Player Total Rebounds");
  assert.ok(rebounds);
  assert.equal(rebounds.player, "John Collins");
  assert.equal(rebounds.line, 6.5);
  assert.equal(rebounds.overOdds, -110);
  assert.equal(rebounds.underOdds, -110);
  db.close();
});

test("SBR store league filters accept short keys and full league names", async () => {
  const { applyMigrations } = await import("../sportsdata-worker/fly_server.mjs");
  const { createSqliteD1 } = await import("../sportsdata-worker/fly_sqlite.mjs");
  const S = await importWorker("sbr-store.mjs");
  const db = createSqliteD1(":memory:");
  applyMigrations(db);
  const sbrStore = S.createSbrStore(db);
  const startMs = NOW + 6 * 3600 * 1000;
  const event = (eid, league, sport, away, home) => ({
    eventKey: `sbr:${eid}`, eid, sport, league, away, home, startMs,
    sourceQuoteAt: NOW - 1000, bookCount: 1, books: [], consensus: {}
  });
  const line = (eid, league, sport, away, home, price) => ({
    eventKey: `sbr:${eid}`, eid, provider: "sbr:8", paid: 8, sport, league, away, home, startMs,
    market: "moneyline", side: "home", line: 0, price, sourceQuoteAt: NOW - 1000, capturedAt: NOW
  });
  const prop = (eid, league, sport, away, home, player, market, mtid, lineValue) => ({
    eventKey: `sbr:${eid}`, eid, provider: "sbr:8", paid: 8, sportsbook: "SportsBetting",
    player, market, mtid, line: lineValue, overOdds: -110, underOdds: -110,
    sport, league, away, home, startMs, sourceQuoteAt: NOW - 1000, capturedAt: NOW
  });
  await sbrStore.saveSbrSnapshot({
    events: [
      event(1, "NBA", "basketball", "Detroit", "Atlanta"),
      event(2, "National Football League", "football", "Bears", "Packers")
    ],
    lines: [
      line(1, "NBA", "basketball", "Detroit", "Atlanta", -140),
      line(2, "National Football League", "football", "Bears", "Packers", -110)
    ],
    props: [
      prop(1, "NBA", "basketball", "Detroit", "Atlanta", "John Collins", "Player Total Points", 586, 15.5),
      prop(2, "National Football League", "football", "Bears", "Packers", "Josh Allen", "Player Passing Yards", 843, 250.5)
    ]
  }, { nowMs: NOW });

  assert.equal((await sbrStore.getSbrOdds({ league: "NBA" })).count, 1);
  assert.equal((await sbrStore.getSbrOdds({ league: "National Basketball Association" })).count, 1);
  assert.equal((await sbrStore.getSbrOdds({ league: "NFL" })).count, 1, "a short key must match a stored full league name");
  assert.equal((await sbrStore.getSbrOdds({ league: "National Football League" })).count, 1);
  assert.equal((await sbrStore.getSbrOdds({ league: "MLB" })).count, 0);

  assert.equal((await sbrStore.getSbrProps({ league: "National Basketball Association", sinceMs: NOW - 1 })).count, 1);
  assert.equal((await sbrStore.getSbrProps({ league: "NFL", sinceMs: NOW - 1 })).count, 1);
  assert.equal((await sbrStore.getSbrProps({ league: "MLB", sinceMs: NOW - 1 })).count, 0);

  assert.equal((await sbrStore.getSbrModels({ league: "National Basketball Association", nowMs: NOW })).count, 1);
  assert.equal((await sbrStore.getSbrModels({ league: "NFL", nowMs: NOW })).count, 1);
  assert.equal((await sbrStore.getSbrModels({ league: "MLB", nowMs: NOW })).count, 0);

  assert.equal((await sbrStore.getSbrCalibration({ league: "National Basketball Association", sinceMs: NOW - 1, nowMs: NOW })).count, 1);
  assert.equal((await sbrStore.getSbrCalibration({ league: "NFL", sinceMs: NOW - 1, nowMs: NOW })).count, 1);
  assert.equal((await sbrStore.getSbrCalibration({ league: "MLB", sinceMs: NOW - 1, nowMs: NOW })).count, 0);
  db.close();
});

test("SBR worker endpoints serve pipeline, odds, props, calibration and models", async () => {
  const { handleFlyRequest, applyMigrations } = await import("../sportsdata-worker/fly_server.mjs");
  const { createSqliteD1 } = await import("../sportsdata-worker/fly_sqlite.mjs");
  const { createSbrStore } = await import("../sportsdata-worker/sbr-store.mjs");
  const db = createSqliteD1(":memory:");
  applyMigrations(db);
  const sbrStore = createSbrStore(db);
  const startMs = NOW + 6 * 3600 * 1000;
  const event = {
    eventKey: "sbr:4807334", eid: 4807334, sport: "basketball", league: "NBA",
    away: "Detroit", home: "Atlanta", startMs, sourceQuoteAt: NOW - 1000, bookCount: 2,
    books: [
      { providerId: "sbr:8", provider: "SBR", providerName: "SportsBetting", sbrPaid: 8, homeMl: -140, awayMl: 120, spread: -2.5, homeSpreadOdds: -110, awaySpreadOdds: -110, overUnder: 219, overOdds: -110, underOdds: -110, sourceQuoteAt: NOW - 1000 },
      { providerId: "sbr:9", provider: "SBR", providerName: "Bovada", sbrPaid: 9, homeMl: -135, awayMl: 115, spread: -2.5, homeSpreadOdds: -110, awaySpreadOdds: -110, overUnder: 219, overOdds: -110, underOdds: -110, sourceQuoteAt: NOW - 1000 }
    ],
    consensus: {
      moneyline: { homeProb: 0.56, awayProb: 0.44, homeMl: -137.5, awayMl: 117.5 },
      spread: { line: -2.5, homeSpreadOdds: -110, awaySpreadOdds: -110, homeProb: 0.5, awayProb: 0.5 },
      total: { line: 219, overOdds: -110, underOdds: -110, overProb: 0.5, underProb: 0.5 }
    }
  };
  const baseLine = {
    eventKey: "sbr:4807334", eid: 4807334, provider: "sbr:8", paid: 8, sport: "basketball", league: "NBA",
    away: "Detroit", home: "Atlanta", startMs, sourceQuoteAt: NOW - 1000, capturedAt: NOW
  };
  const lines = [
    { ...baseLine, market: "moneyline", side: "home", line: 0, price: -140 },
    { ...baseLine, market: "moneyline", side: "away", line: 0, price: 120 },
    { ...baseLine, market: "spread", side: "home", line: -2.5, price: -110 },
    { ...baseLine, market: "total", side: "over", line: 219, price: -110 },
    { ...baseLine, market: "total", side: "under", line: 219, price: -110 }
  ];
  const props = [{
    eventKey: "sbr:4807334", eid: 4807334, provider: "sbr:8", paid: 8, sportsbook: "SportsBetting",
    player: "John Collins", market: "Player Total Points", mtid: 586, line: 15.5, overOdds: -115, underOdds: -105,
    sport: "basketball", league: "NBA", away: "Detroit", home: "Atlanta", startMs,
    sourceQuoteAt: NOW - 1000, capturedAt: NOW
  }];
  await sbrStore.saveSbrSnapshot({ events: [event], lines, props }, {
    nowMs: NOW,
    run: { startedAt: NOW - 100, finishedAt: NOW, ok: true, events: 1, lines: 5, props: 1, requests: 11, errors: "", warnings: "" }
  });
  const get = (path) => handleFlyRequest("GET", new URL("https://fly.test" + path), {}, { store: {} }, NOW, null, { sbrStore });

  let res = await get("/v1/sbr/pipeline");
  assert.equal(res.status, 200);
  assert.equal(res.body.schema, "sports-sbr-pipeline-v1");
  assert.equal(res.body.events, 1);
  assert.equal(res.body.lines, 5);
  assert.equal(res.body.props, 1);
  assert.equal(res.body.bookRows, 2);
  assert.equal(res.body.upcomingEvents, 1);
  assert.deepEqual(res.body.leagues, [{ league: "NBA", events: 1, upcoming: 1 }]);
  assert.equal(res.body.lastRun.ok, true);
  assert.equal(res.body.lastRun.requests, 11);
  assert.deepEqual(res.body.stages.map(s => s.name), ["fetch-events", "fetch-lines", "fetch-props"]);
  assert.ok(res.body.stages.every(s => s.status === "ok"));
  res = await get("/v1/sbr/status");
  assert.equal(res.status, 200);
  assert.equal(res.body.schema, "sports-sbr-status-v1");
  assert.equal(res.body.events, 1);

  res = await get("/v1/sbr/odds?league=NBA");
  assert.equal(res.status, 200);
  assert.equal(res.body.schema, "sports-sbr-odds-v1");
  assert.equal(res.body.count, 1);
  assert.equal(res.body.events[0].league, "NBA");
  assert.equal(res.body.events[0].consensus.moneyline.homeMl, -137.5);
  assert.equal((await get("/v1/sbr/odds?league=National%20Basketball%20Association")).body.count, 1);
  assert.equal((await get("/v1/sbr/odds?league=NFL")).body.count, 0);
  assert.equal((await get("/v1/sbr/odds?sport=basketball&eventKey=sbr:4807334")).body.count, 1);

  res = await get("/v1/sbr/props?league=NBA");
  assert.equal(res.status, 200);
  assert.equal(res.body.schema, "sports-sbr-props-v1");
  assert.equal(res.body.count, 1);
  const prop = res.body.props[0];
  assert.equal(prop.player, "John Collins");
  assert.equal(prop.market, "Player Total Points");
  assert.equal(prop.line, 15.5);
  assert.equal(prop.overOdds, -115);
  assert.equal(prop.underOdds, -105);
  assert.equal((await get("/v1/sbr/props?league=National%20Basketball%20Association&player=collins")).body.count, 1);
  assert.equal((await get("/v1/sbr/props?league=NBA&player=nobody")).body.count, 0);

  res = await get("/v1/sbr/calibration?league=NBA");
  assert.equal(res.status, 200);
  assert.equal(res.body.schema, "sports-sbr-calibration-v1");
  assert.equal(res.body.count, 5);
  assert.equal(res.body.summary.records, 5);
  const homeMl = res.body.records.find(r => r.market === "moneyline" && r.side === "home");
  const awayMl = res.body.records.find(r => r.market === "moneyline" && r.side === "away");
  assert.equal(homeMl.bestPrice, -140, "negative moneyline best price must stay a normal American price");
  assert.equal(awayMl.bestPrice, 120);
  assert.ok(homeMl.consensusProb > 0.5);
  assert.equal((await get("/v1/sbr/calibration?league=National%20Basketball%20Association")).body.count, 5);
  assert.equal((await get("/v1/sbr/calibration?league=NFL")).body.count, 0);

  res = await get("/v1/sbr/models?league=NBA");
  assert.equal(res.status, 200);
  assert.equal(res.body.schema, "sports-sbr-models-v1");
  assert.equal(res.body.count, 1);
  const feature = res.body.features[0];
  assert.equal(feature.eventKey, "sbr:4807334");
  assert.equal(feature.league, "NBA");
  assert.equal(feature.propCount, 1);
  assert.equal(feature.moneyline.homeMl, -137.5);
  assert.equal(feature.fresh, true);
  assert.equal((await get("/v1/sbr/models?league=National%20Basketball%20Association")).body.count, 1);
  assert.equal((await get("/v1/sbr/models?league=NFL")).body.count, 0);

  res = await handleFlyRequest("GET", new URL("https://fly.test/v1/sbr/odds"), {}, { store: {} }, NOW, null, {});
  assert.equal(res.status, 503, "SBR endpoints need an SBR store");
  res = await handleFlyRequest("POST", new URL("https://fly.test/v1/sbr/collect"), {}, { store: {} }, NOW, null, { sbrStore });
  assert.equal(res.status, 503, "collect route needs COLLECTOR_TOKEN");
  res = await handleFlyRequest("POST", new URL("https://fly.test/v1/sbr/collect"), { COLLECTOR_TOKEN: "secret" }, { store: {} }, NOW, null, { sbrStore, collectorToken: "wrong" });
  assert.equal(res.status, 401);
  db.close();
});

test("Fly forward picks endpoint stores pregame picks and rejects post-kickoff backfill", async () => {
  const { handleFlyRequest, applyMigrations } = await import("../sportsdata-worker/fly_server.mjs");
  const { createSqliteD1 } = await import("../sportsdata-worker/fly_sqlite.mjs");
  const { createD1Store } = await importWorker("store.mjs");
  const db = createSqliteD1(":memory:");
  applyMigrations(db);
  const store = createD1Store(db);
  const kickoffAt = NOW + 3600000;
  const basePick = {
    eventId: "401900001", league: "NBA", sport: "basketball", matchup: "LAL @ BOS",
    side: "HOME", market: "moneyline-two-way", predictionAt: NOW - 60000, kickoffAt,
    paramsHash: "abc123", params: { bbWeight: 0.15, minEdge: 2 },
    modelProbability: 0.61, marketProbability: 0.57,
    quote: { homeOdds: -150, awayOdds: 130, book: "ESPN" },
    sharpEventKey: "pinnacle:77", sharpHomeMl: -155, sharpAwayMl: 135, sharpCapturedAt: NOW - 30000
  };
  let res = await handleFlyRequest("POST", new URL("https://fly.test/v1/forward/picks"), {}, store, NOW, { picks: [basePick] });
  assert.equal(res.status, 200);
  assert.equal(res.body.recorded, 1);
  assert.equal(res.body.skipped, 0);

  res = await handleFlyRequest("POST", new URL("https://fly.test/v1/forward/picks"), {}, store, NOW + 1000, { picks: [basePick] });
  assert.equal(res.body.recorded, 0, "the first write must win and never be overwritten");
  assert.equal(res.body.results[0].reason, "duplicate-game-decision");

  res = await handleFlyRequest("POST", new URL("https://fly.test/v1/forward/picks"), {}, store, kickoffAt, {
    picks: [{ ...basePick, eventId: "late-game" }]
  });
  assert.equal(res.body.recorded, 0);
  assert.equal(res.body.results[0].reason, "post-kickoff-retroactive-rejected");

  res = await handleFlyRequest("POST", new URL("https://fly.test/v1/forward/picks"), {}, store, NOW, {
    picks: [{ ...basePick, eventId: "late-sharp", sharpCapturedAt: kickoffAt + 1000 }]
  });
  assert.equal(res.body.recorded, 0);
  assert.equal(res.body.results[0].reason, "sharp-quote-after-kickoff-rejected");

  res = await handleFlyRequest("GET", new URL("https://fly.test/v1/forward/picks?eventKey=401900001"), {}, store, NOW);
  assert.equal(res.status, 200);
  assert.equal(res.body.schema, "sports-forward-picks-v1");
  assert.equal(res.body.count, 1);
  const saved = res.body.picks[0];
  assert.equal(saved.paramsHash, "abc123");
  assert.equal(saved.modelProbability, 0.61);
  assert.equal(saved.sharpHomeMl, -155);
  assert.ok(saved.receivedAt <= kickoffAt);
  assert.equal(saved.record.serverLogged, true);
  db.close();
});
