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
    { key: "s;0;tt;110.5", type: "team-total", period: 0, prices: [{ designation: "over", price: -110, points: 110.5 }] }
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
    if (u.endsWith("/sports/4/matchups")) return jsonResponse([matchupFixture()]);
    if (u.includes("/matchups/77/markets/related/straight")) return jsonResponse(marketsFixture());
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
  assert.equal(await store.saveSharpSnapshots([row]), 0);
  assert.equal((await store.getSharpSnapshots({ sinceMs: NOW - 1, provider: "pinnacle" })).length, 1);
  assert.equal((await store.getSharpSnapshots({ eventKey: "other" })).length, 0);
  const odds = { eventKey: "espn:1", providerId: "58", providerName: "ESPN BET", capturedAt: NOW, homeMl: -195 };
  assert.equal(await store.saveOddsSnapshots([odds]), 1);
  assert.equal(await store.saveOddsSnapshots([odds]), 0);
  assert.equal((await store.getOddsSnapshots({ providerId: "58" })).length, 1);
  const run = await store.recordRun({ startedAt: NOW, finishedAt: NOW + 1, oddsCount: 1, sharpCount: 1, errors: "", warnings: "ESPN NBA: HTTP 403", ok: true });
  assert.equal(run.id, 1);
  assert.equal(run.warnings, "ESPN NBA: HTTP 403");
  assert.equal((await store.getLatestRun()).ok, true);
  assert.equal((await store.getLatestRun()).warnings, "ESPN NBA: HTTP 403");
  assert.ok(await store.prune(NOW + 1) >= 2);
  assert.equal((await store.getSharpSnapshots({})).length, 0);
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
  const row = { eventKey: "pinnacle:77", provider: "Pinnacle", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", startMs: NOW + 3600000, capturedAt: NOW, source: "sportsdata-mcp Pinnacle Arcadia", homeMl: -195, awayMl: 165, drawMl: null, spread: -4.5, spreadOdds: -110, total: 225.5, overOdds: -108, underOdds: -112, isClosing: false };
  assert.equal(await store.saveSharpSnapshots([row]), 1);
  assert.equal(batchStatements.length, 1);
  const sharpArgs = batchStatements[0].stmt.args;
  assert.equal(sharpArgs.length, 18);
  assert.equal(sharpArgs[0], "pinnacle:77");
  assert.equal(sharpArgs[1], "Pinnacle");
  assert.equal(sharpArgs[8], "sportsdata-mcp Pinnacle Arcadia");
  assert.equal(sharpArgs[9], -195);
  assert.equal(sharpArgs[12], -4.5);
  assert.equal(sharpArgs[14], 225.5);
  const odds = { eventKey: "espn:1", providerId: "58", providerName: "ESPN BET", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", startMs: NOW + 3600000, capturedAt: NOW, homeMl: -195, awayMl: 165, spread: -4.5, total: 225.5, isPregame: true };
  assert.equal(await store.saveOddsSnapshots([odds]), 1);
  assert.equal(batchStatements[0].stmt.args.length, 16);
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
  assert.equal(res.requests, 4);
  assert.deepEqual(res.errors, []);
  assert.deepEqual(res.warnings, []);
  const pinCalls = calls.filter(c => c.url.includes("pinnacle.test"));
  assert.equal(pinCalls.length, 3);
  for (const c of pinCalls) {
    assert.equal(c.headers["x-api-key"], "CmX2KcMrXuFmNg6YFbmTxE0y9CIrOi0R");
    assert.equal(c.headers.origin, "https://www.pinnacle.com");
    assert.match(c.headers.referer, /pinnacle\.com/);
  }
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
    if (u.includes("espn.test")) return htmlResponse("<!DOCTYPE html><html><body>Access Denied</body></html>", 403);
    if (u.includes("/sports") && !u.includes("/matchups")) return jsonResponse([{ id: 4, name: "Basketball" }]);
    if (u.endsWith("/sports/4/matchups")) return jsonResponse([matchupFixture()]);
    if (u.includes("/matchups/77/markets/related/straight")) return jsonResponse(marketsFixture());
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
    const mm = u.match(/\/sports\/(\d+)\/matchups$/);
    if (mm) {
      const sid = Number(mm[1]);
      return jsonResponse([1, 2, 3, 4].map(i => matchupFixture({ id: sid * 100 + i })));
    }
    if (/\/matchups\/\d+\/markets\/related\/straight$/.test(u)) return jsonResponse(marketsFixture());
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
  assert.equal(calls.filter(u => u.includes("pinnacle.test")).length, 6);
  assert.equal(res.oddsCount, 3);
  assert.equal(res.sharpCount, 1);
  assert.equal(res.ok, true);
  assert.equal(res.warnings.length, 0);

  const pinCalls = [];
  const pinRes = await W.collectOnce(
    { PINNACLE_BASE_URL: "https://pinnacle.test/0.1", MAX_FETCH_REQUESTS: "20" },
    { store: S.createMemoryStore(), fetchImpl: richCollectFetch(pinCalls), nowMs: NOW, includeOdds: false }
  );
  assert.equal(pinCalls.length, 20);
  assert.equal(pinRes.requests, 20);
  assert.equal(pinRes.sharpCount, 14);
  assert.equal(pinRes.ok, true);

  const c4 = [];
  const res4 = await W.collectOnce(
    { ...env, MAX_FETCH_REQUESTS: "4" },
    { store: S.createMemoryStore(), fetchImpl: richCollectFetch(c4), nowMs: NOW }
  );
  assert.ok(c4.length <= 4);
  assert.equal(res4.requests, c4.length);
  assert.equal(c4.filter(u => u.includes("espn.test")).length, 1);
  assert.equal(c4.filter(u => u.includes("pinnacle.test")).length, 3);
  assert.equal(res4.oddsCount, 1);
  assert.equal(res4.sharpCount, 1);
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
    if (u.endsWith("/sports/4/matchups")) return jsonResponse([matchupFixture({ id: 77 }), matchupFixture({ id: 88 })]);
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
  const sharpRows = await store.getSharpFeedRows({ sinceMs, limit: 200 });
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
  const oddsRows = await store.getOddsFeedRows({ sinceMs, limit: 200 });
  assert.ok(oddsRows.length <= 6, `compact odds rows must stay bounded, got ${oddsRows.length}`);
  const oddsEvents = P.buildOddsFeedFromRows(oddsRows, { nowMs: NOW, sinceMs, limit: 200 });
  assert.equal(oddsEvents.length, 2);
  assert.equal(oddsEvents.find(e => e.eventKey === "espn:old").opening.homeMl, -150);
  const oddsRes = await W.handleRequest(new Request("https://worker.test/v1/odds-snapshots"), {}, { store, nowMs: NOW });
  assert.equal((await oddsRes.json()).count, 2);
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
  const sharpRows = await store.getSharpFeedRows({ sinceMs: 1000, eventKey: "pinnacle:1", provider: "pinnacle", sport: "Soccer", limit: 7 });
  const sharpSql = calls[0];
  assert.match(sharpSql.sql, /ROW_NUMBER\(\) OVER/);
  assert.match(sharpSql.sql, /COUNT\(\*\) OVER/);
  assert.match(sharpSql.sql, /event_rank/);
  assert.match(sharpSql.sql, /lower\(provider\) = \?/);
  assert.match(sharpSql.sql, /lower\(sport\) = \?/);
  assert.match(sharpSql.sql, /event_key = \?/);
  assert.match(sharpSql.sql, /LIMIT \?/);
  assert.deepEqual(sharpSql.args, [1000, "pinnacle:1", "pinnacle", "soccer", 7]);
  assert.equal(sharpRows.length, 2);
  assert.equal(sharpRows[0].isFirst, true);
  assert.equal(sharpRows[0].isLast, false);
  assert.equal(sharpRows[0].isClose, false);
  assert.equal(sharpRows[0].totalCount, 20);
  assert.equal(sharpRows[0].drawMl, 240);
  assert.equal(sharpRows[0].spreadOdds, -110);
  assert.equal(sharpRows[1].isClose, true);
  const oddsRows = await store.getOddsFeedRows({ sinceMs: 1000, eventKey: "espn:1", providerId: "58", sport: "Basketball", limit: 3 });
  const oddsSql = calls[1];
  assert.match(oddsSql.sql, /FROM odds_snapshots/);
  assert.match(oddsSql.sql, /ROW_NUMBER\(\) OVER/);
  assert.match(oddsSql.sql, /provider_id = \?/);
  assert.deepEqual(oddsSql.args, [1000, "espn:1", "58", "basketball", 3]);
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
