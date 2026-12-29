"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { loadAppUi, dispatch, waitFor } = require("./app-ui-harness");

const root = path.join(__dirname, "..");
const SD = require(path.join(root, "sportsdataverse.js"));
const SCE = require(path.join(root, "sharp-clv-evaluator.js"));

function dbRow(overrides = {}) {
  return {
    gameId: "espn:77",
    source: "espn",
    sport: "basketball",
    league: "nba",
    leagueLabel: "NBA",
    name: "NYK @ BOS",
    startMs: Date.UTC(2026, 11, 21, 19, 30),
    status: "pre",
    completed: false,
    homeTeam: { id: "2", name: "Boston Celtics", shortName: "Celtics" },
    awayTeam: { id: "18", name: "New York Knicks", shortName: "Knicks" },
    market: {
      provider: "ESPN BET",
      moneyline: { home: -180, away: 160, draw: null, openHome: -150, openAway: 130, openDraw: null },
      spread: { line: -4.5, homeOdds: -110, awayOdds: -110, openLine: -3.5, openHomeOdds: -110, openAwayOdds: -110 },
      total: { line: 225.5, overOdds: -110, underOdds: -110, openLine: 224.5, openOverOdds: -110, openUnderOdds: -110 }
    },
    capturedAt: Date.UTC(2026, 11, 21, 18, 0),
    ...overrides
  };
}

function dashboardGame(overrides = {}) {
  return {
    id: "g-1",
    sport: "basketball",
    league: "NBA",
    espnLeague: "nba",
    espnSport: "basketball",
    away: "NYK",
    awayFull: "New York Knicks",
    home: "BOS",
    homeFull: "Boston Celtics",
    startTimestamp: Date.UTC(2026, 11, 21, 19, 30),
    statusState: "pre",
    completed: false,
    allOdds: [],
    ...overrides
  };
}

test("SportsDataverse URL builders normalize base URLs and reject bad ones", () => {
  assert.equal(SD.buildModelingDataUrl("https://dv.example", { limit: 50 }), "https://dv.example/v1/modeling-data?limit=50");
  assert.equal(SD.buildModelingDataUrl("https://dv.example/", { league: "nba", limit: 99999 }), "https://dv.example/v1/modeling-data?league=nba&limit=5000");
  assert.equal(SD.buildModelingDataUrl("https://dv.example/v1/health", { limit: 10 }), "https://dv.example/v1/modeling-data?limit=10");
  assert.equal(SD.buildModelingDataUrl("", { limit: 10 }), "");
  assert.equal(SD.buildSnapshotUrl("https://dv.example"), "https://dv.example/api/snapshot");
  assert.equal(SD.buildSnapshotUrl("https://dv.example/v1/health"), "https://dv.example/api/snapshot");
  assert.equal(SD.buildSnapshotUrl("https://dv.example/v1/snapshot.json"), "https://dv.example/api/snapshot");
  assert.equal(SD.buildSnapshotUrl(""), "");
  assert.equal(SD.buildClearUrl("https://dv.example/v1/"), "https://dv.example/v1/clear");
  assert.equal(SD.buildClearUrl("https://dv.example/v1/clear"), "https://dv.example/v1/clear");
  assert.equal(SD.buildClearUrl(""), "");
  assert.throws(() => SD.buildClearUrl("ftp://dv.example"), /http/);
  assert.throws(() => SD.buildClearUrl("not a url"), /http/);
});

test("fetchModelingData prefers snapshot.json and falls back to legacy modeling-data", async () => {
  let seen = null;
  const payload = await SD.fetchModelingData({
    url: "https://dv.example",
    limit: 25,
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, json: async () => ({ schema: "sportsdataverse-snapshot-v1", count: 1, snapshots: [{}], games: [dbRow()] }) };
    }
  });
  assert.equal(seen.url, "https://dv.example/api/snapshot");
  assert.equal(seen.init.method, "GET");
  assert.equal(seen.init.cache, "no-store");
  assert.equal(payload.games.length, 1);
  assert.equal(payload.snapshotUsed, true);
  assert.ok(payload.fetchedAt > 0);

  const legacySeen = [];
  const legacy = await SD.fetchModelingData({
    url: "https://dv.example",
    limit: 25,
    fetchImpl: async (url) => {
      legacySeen.push(url);
      if (url.endsWith("/api/snapshot")) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ count: 1, games: [dbRow()] }) };
    }
  });
  assert.deepEqual(legacySeen, ["https://dv.example/api/snapshot", "https://dv.example/v1/modeling-data?limit=25"]);
  assert.equal(legacy.snapshotUsed, false);

  await assert.rejects(() => SD.fetchModelingData({ url: "https://dv.example", fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) }), /HTTP 503/);
  await assert.rejects(() => SD.fetchModelingData({ url: "https://dv.example", fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ nope: true }) }) }), /invalid payload/);
  await assert.rejects(() => SD.fetchModelingData({ url: "https://dv.example", fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad"); } }) }), /non-JSON/);
  await assert.rejects(() => SD.fetchModelingData({ url: "" }), /empty/);
});

test("fetchModelingData retries the fallback Worker URL after a primary failure", async () => {
  const seen = [];
  const payload = await SD.fetchModelingData({
    url: "https://primary.example",
    fallbackUrl: "https://fallback.example",
    limit: 25,
    fetchImpl: async (url) => {
      seen.push(url);
      if (url.startsWith("https://primary.example")) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ count: 1, games: [dbRow()] }) };
    }
  });
  assert.deepEqual(seen, [
    "https://primary.example/api/snapshot",
    "https://primary.example/v1/modeling-data?limit=25",
    "https://fallback.example/api/snapshot"
  ]);
  assert.equal(payload.fallbackUsed, true);
  assert.equal(payload.sourceUrl, "https://fallback.example/api/snapshot");
  assert.equal(payload.snapshotUsed, true);
  assert.equal(payload.games.length, 1);

  const direct = await SD.fetchModelingData({
    url: "https://primary.example",
    limit: 25,
    fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ count: 1, games: [] }) })
  });
  assert.equal(direct.fallbackUsed, undefined);
  await assert.rejects(() => SD.fetchModelingData({
    url: "https://primary.example", fallbackUrl: "https://fallback.example",
    fetchImpl: async () => ({ ok: false, status: 502, json: async () => ({}) })
  }), /HTTP 502.*fallback: Sportsdataverse feed HTTP 502/);
});

test("clearDatabase posts the collector token and maps auth errors", async () => {
  let seen = null;
  const res = await SD.clearDatabase({
    url: "https://dv.example",
    token: "tok",
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, json: async () => ({ ok: true, cleared: true, snapshots: 2, runs: 1 }) };
    }
  });
  assert.equal(seen.url, "https://dv.example/v1/clear");
  assert.equal(seen.init.method, "POST");
  assert.equal(seen.init.headers["x-collector-token"], "tok");
  assert.equal(res.snapshots, 2);
  await assert.rejects(() => SD.clearDatabase({ url: "https://dv.example", token: "tok", fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({ error: "not configured" }) }) }), /COLLECTOR_TOKEN is not set/);
  await assert.rejects(() => SD.clearDatabase({ url: "https://dv.example", token: "bad", fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ error: "Unauthorized" }) }) }), /rejected/);
  await assert.rejects(() => SD.clearDatabase({ url: "https://dv.example", token: "tok", fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ cleared: false }) }) }), /invalid payload/);
  await assert.rejects(() => SD.clearDatabase({ url: "https://dv.example", token: "" }), /token is empty/);
  await assert.rejects(() => SD.clearDatabase({ url: "", token: "tok" }), /empty/);
});

test("applyDataverseBenchmarkToGames matches games, fills missing odds, and computes retail CLV", () => {
  const games = [dashboardGame()];
  const stats = SD.applyDataverseBenchmarkToGames(games, { count: 1, games: [dbRow()], snapshots: [{}, {}] });
  assert.equal(stats.matched, 1);
  assert.equal(stats.filledOdds, 1);
  assert.equal(stats.games, 1);
  assert.equal(stats.storedGames, 1);
  assert.equal(stats.snapshots, 2);
  const b = games[0].dataverseBenchmark;
  assert.equal(b.gameId, "espn:77");
  assert.equal(b.provider, "ESPN BET");
  assert.equal(b.closing.homeMl, -180);
  assert.equal(b.opening.homeMl, -150);
  assert.equal(b.marketFrozen, false);
  assert.equal(games[0].homeMl, -180);
  assert.equal(games[0].awayMl, 160);
  assert.equal(games[0].homeSpread, -4.5);
  assert.equal(games[0].overUnder, 225.5);
  assert.equal(games[0].oddsSource, "sportsdataverse-py");
  assert.equal(games[0].allOdds.length, 1);
  assert.equal(games[0].allOdds[0].providerId, "sportsdataverse");
  assert.equal(games[0].allOdds[0].sourceQuoteAt, Date.UTC(2026, 11, 21, 18, 0));
  assert.equal(games[0].hasRealMl, true);

  const existing = dashboardGame({ homeMl: -120, awayMl: 100, allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -120, awayMl: 100 }] });
  const existingStats = SD.applyDataverseBenchmarkToGames([existing], { games: [dbRow()] });
  assert.equal(existingStats.filledOdds, 0);
  assert.equal(existing.homeMl, -120);
  assert.equal(existing.allOdds.length, 1);
  const spreadOnly = dashboardGame({ allOdds: [{ providerId: "58", providerName: "ESPN BET", spread: -2.5, homeSpreadOdds: -110, awaySpreadOdds: -110 }] });
  const spreadStats = SD.applyDataverseBenchmarkToGames([spreadOnly], { games: [dbRow()] });
  assert.equal(spreadStats.filledOdds, 1, "books without a usable moneyline must not block the D1 fallback");
  assert.equal(spreadOnly.allOdds.length, 1);
  assert.equal(spreadOnly.allOdds[0].providerId, "sportsdataverse");
  assert.equal(spreadOnly.homeMl, -180);
  assert.equal(SD.applyDataverseBenchmarkToGames([dashboardGame({ id: "g-2", startTimestamp: Date.UTC(2026, 11, 25) })], { games: [dbRow()] }).matched, 0);

  const tickRow = dbRow({ ticks: [[1700000000000, -150, 130, null, -3.5, -110, -110, 220.5, -110, -110]] });
  const tickGame = dashboardGame();
  const tickStats = SD.applyDataverseBenchmarkToGames([tickGame], { games: [tickRow] });
  assert.equal(tickStats.tickCount, 1);
  assert.equal(tickGame.dataverseBenchmark.lineTicks.length, 1);
  assert.equal(tickGame.dataverseBenchmark.lineTicks[0].capturedAt, 1700000000000);
  assert.equal(tickGame.dataverseBenchmark.lineTicks[0].homeMl, -150);
  assert.equal(tickGame.dataverseBenchmark.lineTicks[0].spread, -3.5);
  assert.equal(tickGame.dataverseBenchmark.lineTicks[0].total, 220.5);

  const picks = [{ id: "g-1", mlRecSide: "HOME", mlHomeProb: 0.62, mlAwayProb: 0.38 }];
  assert.equal(SD.buildRetailClvRows(games, picks).length, 0, "pregame rows are not frozen closes");
  const finished = [dashboardGame()];
  SD.applyDataverseBenchmarkToGames(finished, { games: [dbRow({ status: "post", completed: true, marketFrozen: true })] });
  const rows = SD.buildRetailClvRows(finished, picks);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].eventKey, "espn:77");
  assert.equal(rows[0].side, "home");
  const sample = SD.evaluateRetailClv(rows);
  assert.equal(sample.schema, "sportsdataverse-retail-clv-v1");
  assert.equal(sample.n, 1);
  assert.ok(sample.meanPct > 4 && sample.meanPct < 5, `home CLV ${sample.meanPct}`);
  assert.equal(sample.targetGames, 7500);
  assert.equal(sample.gate, "SAMPLE_INCOMPLETE");
  assert.equal(sample.evidence, "NO PROVEN EDGE");
  assert.match(sample.source, /sportsdataverse-py/);
  const sharp = SCE.evaluateSharpClv([{ eventKey: "espn:77", side: "home", startMs: 1, opening: { homeMl: -150, awayMl: 130 }, closing: { homeMl: -180, awayMl: 160 } }]);
  assert.equal(sample.meanPct, sharp.meanPct);

  const full = SD.evaluateRetailClv(rows, { targetGames: 1 });
  assert.equal(full.targetMet, true);
  assert.equal(full.gate, "FAIL");
  assert.equal(SD.buildRetailClvRows(finished, []).length, 0, "no pick and no model probabilities yields no side");
  const withProb = [dashboardGame({ id: "g-1", mlHomeProb: 0.6, mlAwayProb: 0.4, dataverseBenchmark: finished[0].dataverseBenchmark })];
  assert.equal(SD.buildRetailClvRows(withProb, []).length, 1, "game model probabilities supply the side when picks are absent");
});

test("retail CLV skips mixed two-way and three-way rows", () => {
  const mixed = SD.evaluateRetailClv([{ eventKey: "espn:x", side: "home", opening: { homeMl: -150, awayMl: 130, drawMl: null }, closing: { homeMl: -180, awayMl: 160, drawMl: 250 } }]);
  assert.equal(mixed.n, 0);
  assert.equal(mixed.dropped.invalid, 1);
  const threeWay = SD.evaluateRetailClv([{ eventKey: "espn:y", side: "draw", opening: { homeMl: 120, awayMl: 230, drawMl: 260 }, closing: { homeMl: 100, awayMl: 250, drawMl: 280 } }]);
  assert.equal(threeWay.n, 1);
  assert.ok(threeWay.meanPct < 0);
  const dup = SD.evaluateRetailClv([
    { eventKey: "espn:z", side: "home", opening: { homeMl: -150, awayMl: 130 }, closing: { homeMl: -180, awayMl: 160 } },
    { eventKey: "espn:z", side: "home", opening: { homeMl: -150, awayMl: 130 }, closing: { homeMl: -180, awayMl: 160 } }
  ]);
  assert.equal(dup.n, 1);
  assert.equal(dup.dropped.duplicate, 1);
});

function loadOddsSync(overrides = {}) {
  const sandbox = { window: {}, console, setTimeout, clearTimeout, Date, Number, String, Math, JSON, Object, Array, Promise, Set, Map, URL, AbortController };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "app-ui-odds-sync.js"), "utf8"), sandbox);
  const entries = {};
  const logs = [];
  const clvSeen = [];
  const settings = { enableSharpFeed: false, sharpFeedUrl: "", enableSportsdataverse: true, sportsdataverseUrl: "https://dv.example", requestTimeoutMs: 4000, maxConcurrency: 2, enableSbr: false, enableEspnCore: false, ...(overrides.settings || {}) };
  const tools = sandbox.window.AppUiOddsSync.createOddsSyncTools({
    SPORT_CONFIG: { basketball: { sport: "basketball", league: "nba", label: "NBA" } },
    fetchEspnEventOdds: async () => [],
    fetchEspnGameSummaryWithFallback: async () => ({}),
    fetchEspnPropBets: async () => [],
    fetchJsonWithTimeout: async () => ({}),
    parseEspnBoxScoreJson: () => ({}),
    parseEspnSummaryInjuriesAndLineups: () => ({}),
    parseEspnTeamBoxStatsJson: () => ({}),
    recordSummaryMetrics: async () => {},
    runWithRequestSlot: (fn) => fn(),
    isGameLive: () => false,
    mapWithConcurrency: async (items, _limit, fn) => Promise.all(items.map(fn)),
    isGameConcluded: (g) => Boolean(g.completed),
    settingsStore: { getDataSettings: () => settings },
    providersStore: { setProviderSyncEntry: (k, v) => { entries[k] = v; } },
    renderProviderSyncBadge: () => {},
    logTerminal: (kind, msg) => logs.push({ kind, msg }),
    sharpFeed: "sharpFeed" in overrides ? overrides.sharpFeed : { fetchSharpFeed: async () => ({ events: [] }), applySharpBenchmarkToGames: () => ({ matched: 0, applied: 0 }) },
    sportsDataverse: "sportsDataverse" in overrides ? overrides.sportsDataverse : {
      mergeModelingData: (games, opts) => SD.mergeModelingData(games, {
        ...opts,
        fetchImpl: overrides.fetchModeling || (async () => ({ ok: true, status: 200, json: async () => ({ count: 1, snapshots: [], games: [dbRow({ status: "post", completed: true, marketFrozen: true })] }) }))
      })
    },
    evaluateAllMatchups: () => [{ id: "g-1", mlRecSide: "HOME", mlHomeProb: 0.62, mlAwayProb: 0.38 }],
    onDataverseClvSample: (s) => clvSeen.push(s),
    aggregateMultiBookProviders: () => null,
    ...(overrides.tools || {})
  });
  return { tools, entries, logs, clvSeen };
}

test("odds sync merges Sportsdataverse retail benchmarks, fills odds, and scores CLV", async () => {
  const w = loadOddsSync();
  const g = dashboardGame();
  await w.tools.enrichGamesOddsOnly([g]);
  assert.ok(g.dataverseBenchmark, "retail benchmark attached");
  assert.equal(g.homeMl, -180);
  assert.equal(w.entries.sportsdataverse.status, "ok");
  assert.match(w.entries.sportsdataverse.detail, /1 matched · 1 filled odds · retail CLV 1\/7500/);
  assert.equal(w.clvSeen.length, 1);
  assert.equal(w.clvSeen[0].n, 1);
  assert.ok(w.logs.some(l => /Sportsdataverse: 1 matched, 1 odds filled/.test(l.msg)));
});

test("odds sync uses the fallback Worker URL when the primary fails", async () => {
  const seen = [];
  const w = loadOddsSync({
    settings: { sportsdataverseUrl: "https://primary.example", sportsdataverseFallbackUrl: "https://fallback.example" },
    fetchModeling: async (url) => {
      seen.push(String(url));
      if (String(url).startsWith("https://primary.example")) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ count: 1, snapshots: [], games: [dbRow({ status: "post", completed: true, marketFrozen: true })] }) };
    }
  });
  await w.tools.enrichGamesOddsOnly([dashboardGame()]);
  assert.equal(seen.length, 3);
  assert.equal(seen[0], "https://primary.example/api/snapshot");
  assert.equal(seen[1], "https://primary.example/v1/modeling-data?limit=5000");
  assert.equal(seen[2], "https://fallback.example/api/snapshot");
  assert.equal(w.entries.sportsdataverse.status, "ok");
  assert.match(w.entries.sportsdataverse.detail, /fallback Worker/);
  assert.match(w.entries.sportsdataverse.detail, /snapshot/);
});

test("Sportsdataverse merge is a no-op when disabled, unconfigured, or failing", async () => {
  let fetches = 0;
  const countingFetch = async () => { fetches++; return { ok: true, status: 200, json: async () => ({ games: [dbRow()] }) }; };
  const off = loadOddsSync({ settings: { enableSportsdataverse: false }, fetchModeling: countingFetch });
  await off.tools.enrichGamesOddsOnly([dashboardGame()]);
  assert.equal(fetches, 0);
  assert.equal(off.entries.sportsdataverse.detail, "Disabled");

  const empty = loadOddsSync({ settings: { sportsdataverseUrl: "" }, fetchModeling: countingFetch });
  await empty.tools.enrichGamesOddsOnly([dashboardGame()]);
  assert.equal(fetches, 0);
  assert.match(empty.entries.sportsdataverse.detail, /Not configured/);

  const broken = loadOddsSync({ fetchModeling: async () => { throw new Error("HTTP 500"); } });
  const g = dashboardGame();
  await broken.tools.enrichGamesOddsOnly([g]);
  assert.equal(broken.entries.sportsdataverse.status, "warn");
  assert.match(broken.entries.sportsdataverse.detail, /Unavailable/);
  assert.equal(g.dataverseBenchmark, undefined);
  assert.ok(broken.logs.some(l => /Sportsdataverse feed skipped/.test(l.msg)));
});

test("Data Providers settings sync, save, reset, and clear the Sportsdataverse DB", async () => {
  const fetchCalls = [];
  const app = loadAppUi({
    fetch: async (url, init) => {
      fetchCalls.push({ url: String(url), init });
      if (String(url).endsWith("/v1/clear")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, cleared: true, snapshots: 2, runs: 1 }) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }
  });
  const { sandbox, getEl } = app;
  await waitFor(() => Boolean(sandbox.window.__QUANT_STATE__), 1000);
  const state = sandbox.window.__QUANT_STATE__;
  await waitFor(() => state.isRefreshing === false, 2000);
  assert.equal(state.dataSettings.enableSportsdataverse, true);
  assert.equal(state.dataSettings.sportsdataverseUrl, "https://br-damp-sun-bngcps21-sportsdataverse.compute.c-10.us-east-2.aws.neon.tech");
  assert.equal(state.dataSettings.sportsdataverseFallbackUrl, "https://sportsdataverse-py.georginaluna503.workers.dev");
  assert.equal(state.dataSettings.sportsdataverseToken, "");
  assert.match(state.providerSync.sportsdataverse.detail, /snapshot first|No games to match/);

  getEl("dsEnableSportsdataverse").checked = false;
  getEl("dsSportsdataverseUrl").value = "  https://dv.example  ";
  getEl("dsSportsdataverseFallbackUrl").value = "  https://fallback.example  ";
  getEl("dsSportsdataverseToken").value = "  dv-token  ";
  dispatch(getEl("btnSaveDataSettings"), "click");
  assert.equal(state.dataSettings.enableSportsdataverse, false);
  assert.equal(state.dataSettings.sportsdataverseUrl, "https://dv.example");
  assert.equal(state.dataSettings.sportsdataverseFallbackUrl, "https://fallback.example");
  assert.equal(state.dataSettings.sportsdataverseToken, "dv-token");
  const dvSecretKey = "apexquant_espn_dashboard_v3__secret_sportsdataverse_token";
  await waitFor(() => app.storage.map.has(dvSecretKey), 1500);
  const stored = JSON.parse(app.storage.map.get("apexquant_espn_dashboard_v3__data_settings") || "{}");
  assert.equal(stored.sportsdataverseToken, undefined, "plaintext Sportsdataverse token must not be stored in the settings key");
  assert.equal(app.storage.map.get(dvSecretKey).includes("dv-token"), false);
  const dvEnvelope = JSON.parse(app.storage.map.get(dvSecretKey));
  assert.equal(dvEnvelope.format, "sports-dashboard-secret-v2");
  assert.equal(dvEnvelope.scheme, "local-key");
  assert.equal(dvEnvelope.cipher, "AES-GCM-256");
  assert.equal(app.storage.map.get(dvSecretKey).includes("dv-token"), false);

  getEl("dsSportsdataverseToken").type = "password";
  dispatch(getEl("btnToggleSportsdataverseToken"), "click");
  assert.equal(getEl("dsSportsdataverseToken").type, "text");
  dispatch(getEl("btnToggleSportsdataverseToken"), "click");
  assert.equal(getEl("dsSportsdataverseToken").type, "password");

  dispatch(getEl("btnResetDataSettings"), "click");
  assert.equal(state.dataSettings.enableSportsdataverse, true);
  assert.equal(state.dataSettings.sportsdataverseUrl, "https://br-damp-sun-bngcps21-sportsdataverse.compute.c-10.us-east-2.aws.neon.tech");
  assert.equal(state.dataSettings.sportsdataverseFallbackUrl, "https://sportsdataverse-py.georginaluna503.workers.dev");
  assert.equal(state.dataSettings.sportsdataverseToken, "dv-token");
  assert.equal(getEl("dsSportsdataverseUrl").value, "https://br-damp-sun-bngcps21-sportsdataverse.compute.c-10.us-east-2.aws.neon.tech");
  assert.equal(getEl("dsSportsdataverseFallbackUrl").value, "https://sportsdataverse-py.georginaluna503.workers.dev");
  assert.equal(getEl("dsSportsdataverseToken").value, "dv-token");
  assert.equal(getEl("dsSportsdataverseToken").type, "password");
  assert.equal(getEl("dsSettingsFeedback").textContent, "Data settings reset to defaults.");

  getEl("dsSportsdataverseUrl").value = "";
  state.dataSettings.sportsdataverseUrl = "";
  dispatch(getEl("btnClearSportsdataverseDb"), "click");
  assert.match(getEl("dsSettingsFeedback").textContent, /Set the Sportsdataverse Worker URL/);
  assert.equal(fetchCalls.filter(c => c.url.endsWith("/v1/clear")).length, 0);

  state.scores = [dashboardGame({ dataverseBenchmark: { gameId: "espn:77" } })];
  state.dataverseClvSample = { n: 1, meanPct: 1 };
  getEl("dsSportsdataverseUrl").value = "https://dv.example";
  getEl("dsSportsdataverseToken").value = "dv-token";
  dispatch(getEl("btnClearSportsdataverseDb"), "click");
  await waitFor(() => /Sportsdataverse DB cleared/.test(getEl("dsSettingsFeedback").textContent), 800);
  const call = fetchCalls.find(c => c.url.endsWith("/v1/clear"));
  assert.ok(call, "clear must call POST /v1/clear");
  assert.equal(call.init.method, "POST");
  assert.equal(call.init.headers["x-collector-token"], "dv-token");
  assert.match(getEl("dsSettingsFeedback").textContent, /cleared \(2 snapshot\(s\), 1 run\(s\)\)/);
  assert.equal(state.dataverseClvSample, null);
  assert.equal(state.scores[0].dataverseBenchmark, undefined);
  assert.equal(state.providerSync.sportsdataverse.status, "ok");
  assert.ok(state.terminalLogs.some(l => /Sportsdataverse DB cleared/.test(l.message)));
});

test("dashboard backups strip the Sportsdataverse collector token", async () => {
  const app = loadAppUi();
  const { sandbox } = app;
  await waitFor(() => Boolean(sandbox.window.__QUANT_STATE__), 1000);
  const state = sandbox.window.__QUANT_STATE__;
  state.dataSettings.sbrProxyToken = "sbr-secret";
  state.dataSettings.sportsdataverseToken = "dv-secret";
  state.dataSettings.sportsdataverseUrl = "https://dv.example";
  state.dataSettings.sbrProxyUrl = "https://sbr.example/sbr";
  const payload = await sandbox.window.AppUiBackup.buildBackupPayload();
  assert.equal(payload.dataSettings.sbrProxyToken, undefined);
  assert.equal(payload.dataSettings.sportsdataverseToken, undefined);
  assert.equal(payload.dataSettings.sportsdataverseUrl, "https://dv.example");
  sandbox.window.AppUiActions.mergeKnownSettings(state.dataSettings, { sportsdataverseToken: "evil", sportsdataverseUrl: "https://evil.example", sbrProxyToken: "evil", sbrProxyUrl: "https://evil.example/sbr" }, ["sbrProxyToken", "sbrProxyUrl", "sportsdataverseToken", "sportsdataverseUrl"]);
  assert.equal(state.dataSettings.sportsdataverseToken, "dv-secret");
  assert.equal(state.dataSettings.sportsdataverseUrl, "https://dv.example", "import must not redirect the stored token to another Worker");
  assert.equal(state.dataSettings.sbrProxyUrl, "https://sbr.example/sbr");
  assert.equal(state.dataSettings.sbrProxyToken, "sbr-secret");
});

test("snapshot freshness enforces the 10 minute limit and stale snapshots fall back", async () => {
  const now = Date.UTC(2026, 11, 21, 19, 0, 0);
  assert.equal(SD.SNAPSHOT_MAX_AGE_MS, 10 * 60 * 1000);
  assert.equal(SD.isSnapshotStale({ generatedAt: now - 600001 }, now), true);
  assert.equal(SD.isSnapshotStale({ generatedAt: now - 599999 }, now), false);
  assert.equal(SD.isSnapshotStale({}, now), false, "missing generatedAt is not treated as stale");
  const seen = [];
  const payload = await SD.fetchModelingData({
    url: "https://dv.example", timeoutMs: 4000, nowMs: now,
    fetchImpl: async (url) => {
      seen.push(url);
      if (url.endsWith("/api/snapshot")) {
        return { ok: true, status: 200, json: async () => ({ schema: "sportsdataverse-snapshot-v1", generatedAt: now - 700000, games: [dbRow()] }) };
      }
      return { ok: true, status: 200, json: async () => ({ count: 1, snapshots: [], games: [dbRow()] }) };
    }
  });
  assert.deepEqual(seen, ["https://dv.example/api/snapshot", "https://dv.example/v1/modeling-data?limit=500"]);
  assert.equal(payload.snapshotUsed, false, "stale snapshot must fall back to legacy/direct data");
});
