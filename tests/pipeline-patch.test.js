"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");
const FT = require("../forward-test.js");
const DF = require("../data-feeds.js");

function loadDataFeeds() {
  const state = {
    scores: [], props: [], futures: [], providers: [], pregameSnapshots: {},
    settings: {}, dataSettings: {}, filters: {}, betBetterFeeds: {}, betLedger: []
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, setTimeout, clearTimeout
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.fetch = async () => { throw new Error("Unexpected network call in data-feeds test"); };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sandbox);
  const api = sandbox.window.DataFeeds;
  api.configure({
    getState: () => state,
    log: () => {},
    getQE: () => ({
      clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v))),
      clampProb: (v) => Math.min(1, Math.max(0, Number(v))),
      canonicalTeamKey: (s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""),
      canonicalPlayerKey: (s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""),
      normalizePlayerStatKey: (m) => String(m || "").toLowerCase(),
      getStatDispersionCV: () => 0.25,
      parseAmericanOdds: (s) => {
        const n = Number(String(s).replace(/[^0-9.+-]/g, ""));
        return Number.isFinite(n) && n !== 0 ? n : null;
      },
      probToAmerican: (p) => (p >= 0.5 ? -Math.round(100 * p / (1 - p)) : Math.round(100 * (1 - p) / p)),
      noVigTwoWay: () => ({ p1: 0.5, p2: 0.5 }),
      impliedProb: () => 0.5
    })
  });
  return { DF: api, state };
}

function loadEngineWithFetch(fetchImpl) {
  const state = {
    scores: [], props: [], betBetterProps: [], providers: [], futures: [],
    betBetterRankings: [], betBetterPredictions: [], standings: [], teamHistory: {},
    leagueStats: {}, pregameSnapshots: {}, marketSteamHistory: {}, oddsHistory: [],
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { maxConcurrency: 4, requestTimeoutMs: 1000, corsProxyUrl: "", enableEspnCore: true },
    sportCat: "all"
  };
  const sandbox = {
    console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, Promise,
    Error, TypeError, RangeError, isNaN, isFinite, parseFloat, parseInt,
    setTimeout, clearTimeout, Float64Array, Int32Array, Uint8Array,
    URLSearchParams: globalThis.URLSearchParams, AbortController: globalThis.AbortController, URL: globalThis.URL,
    fetch: fetchImpl
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const files = [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js",
    "prop-calibration.js", "ml-ratings.js", "engine-math.js", "sim-tennis.js",
    "engine-soccer.js", "sim-models.js", "betting-math.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js",
    "engine-props.js", "market-integrity.js", "engine-evaluation.js", "quant-engine.js",
    "espn-historical-odds.js"
  ];
  for (const f of files) vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
  sandbox.window.QuantEngine.configure({ getState: () => state, log: () => {}, fmtGameDateTime: () => "", dedupeGamesList: x => x });
  sandbox.window.EspnHistoricalOdds.configure({ getState: () => state, log: () => {} });
  return { sandbox, state, EHO: sandbox.window.EspnHistoricalOdds };
}

describe("Pipeline patch regressions", () => {
  it("rejects appends to a tampered forward log and does not heal missing chains on load", () => {
    const now = 1800000000000;
    const params = FT.freezeParams({ bbWeight: 0.25, minEdge: 2, kellyMult: 0.25, engineVersion: "1.7.0-quant" });
    const cand = (eventId) => ({
      eventId, league: "NBA", sport: "basketball", matchup: "LAL @ BOS", side: "HOME",
      modelProbability: 0.62, marketProbability: 0.55, kickoffAt: now + 3600000, predictionAt: now,
      quoteBook: "ESPN BET", homeOdds: -150, awayOdds: 130, sourceQuoteAt: now - 1000, source: "ESPN public feed"
    });
    const log = FT.createLog({ params, now });
    const first = FT.appendCandidates(log, [cand("fwd-1")], { now, params });
    assert.equal(first.added, 1);
    const tampered = JSON.parse(JSON.stringify(log));
    tampered.records[0].modelProbability = 0.99;
    const retry = FT.appendCandidates(tampered, [cand("fwd-2")], { now, params });
    assert.equal(retry.added, 0, "tampered log must not accept new records");
    assert.equal(retry.skipped[0].reason, "existing-log-invalid");
    assert.equal(FT.verifyLog(tampered).valid, false);

    const storage = { getItem: () => JSON.stringify({ ...log, hashChain: null }), setItem: () => {} };
    const loaded = FT.loadLog(storage);
    assert.equal(loaded.hashChain, null, "loadLog must not silently rebuild a missing chain");
    assert.equal(FT.verifyLog(loaded).valid, false);
    const fromLoaded = FT.appendCandidates(loaded, [cand("fwd-3")], { now, params });
    assert.equal(fromLoaded.added, 0);
    assert.equal(fromLoaded.skipped[0].reason, "existing-log-invalid");
  });

  it("handles same-batch forward duplicates without mixing recommendation and market sides", () => {
    const now = 1800000000000;
    const params = FT.freezeParams({ bbWeight: 0.25, minEdge: 2, kellyMult: 0.25, engineVersion: "1.7.0-quant" });
    const cand = {
      eventId: "fwd-dup", league: "NBA", sport: "basketball", matchup: "LAL @ BOS", side: "HOME",
      modelProbability: 0.6, marketProbability: 0.55, kickoffAt: now + 3600000, predictionAt: now,
      quoteBook: "ESPN BET", homeOdds: -150, awayOdds: 130, sourceQuoteAt: now - 1000
    };
    const log = FT.createLog({ params, now });
    const out = FT.appendCandidates(log, [cand, { ...cand }], { now, params });
    assert.equal(out.added, 1);
    assert.equal(out.skipped.length, 1);
    assert.equal(out.skipped[0].reason, "duplicate-game-decision");
    assert.equal(FT.verifyLog(log).valid, true);

    const rows = [{
      id: "mix", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
      startTimestamp: now + 3600000, mlRecProb: 0.62, mlRecSide: "AWAY", mlAwayProb: 0.38,
      mlHomeProb: null, nvHome: 0.55, effHomeMl: -150, effAwayMl: 130, sourceQuoteAt: now - 1000
    }];
    assert.equal(FT.candidatesFromEvaluated(rows, now).length, 0, "missing mlHomeProb must not pair with nvHome");
  });

  it("parses Core v2 live-shaped open spread and total display values", async () => {
    const oddsRef = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/401910117/competitions/401910117/odds/1001";
    const listUrl = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/401910117/competitions/401910117/odds?limit=";
    const oddsItem = {
      provider: { id: "58", name: "ESPN BET" },
      homeTeamOdds: {
        moneyLine: { american: "-543" },
        open: { moneyLine: { american: "-559" }, pointSpread: { alternateDisplayValue: "-11.5" } },
        close: { moneyLine: { american: "-543" } }
      },
      awayTeamOdds: {
        moneyLine: { american: "409" },
        open: { moneyLine: { american: "419" } },
        close: { moneyLine: { american: "409" } }
      },
      pointSpread: {
        home: { close: { line: "-11.5", odds: "-115" } },
        away: { close: { line: "11.5", odds: "-105" } }
      },
      total: { over: { close: { line: "217.5", odds: "-110" } } },
      open: { total: { alternateDisplayValue: "215.5" } },
      overUnder: 217.5
    };
    const fetchImpl = async (url) => {
      const u = String(url);
      let body = null;
      if (u.includes("/odds?limit=")) body = { count: 1, pageIndex: 1, pageSize: 100, pageCount: 1, items: [{ $ref: oddsRef }] };
      else if (u.endsWith("/odds/1001")) body = oddsItem;
      if (!body) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => body };
    };
    const { EHO } = loadEngineWithFetch(fetchImpl);
    const game = {
      id: "401910117", espnEventId: "401910117", espnCompId: "401910117", sport: "basketball",
      home: "BOS", away: "WSH", homeSpread: -11.5, overUnder: 217.5
    };
    const books = await EHO.fetchEspnEventOdds(game, { sport: "basketball", league: "nba" });
    assert.equal(books.length, 1);
    const b = books[0];
    assert.equal(b.openHomeMl, -559);
    assert.equal(b.openAwayMl, 419);
    assert.equal(b.closeHomeMl, -543);
    assert.equal(b.closeAwayMl, 409);
    assert.equal(b.openSpread, -11.5);
    assert.equal(b.openTotal, 215.5);
    assert.equal(b.closeSpread, -11.5);
    assert.equal(b.closeTotal, 217.5);
  });

  it("parses BetBetter selections without fabricated 0.5 lines and uses binary market names", () => {
    const { DF: api } = loadDataFeeds();
    const cfg = { sportCat: "soccer", league: "EPL", imported: false };
    const skipped = api.parseBetBetterProps([{
      player: "Mystery Player", market: "Shots", selection: "Mystery Player", game: "ARS vs CHE"
    }], cfg);
    assert.equal(skipped.length, 0, "unparseable non-binary prop must be skipped, not given line 0.5");

    const binary = api.parseBetBetterProps([{
      player: "Bukayo Saka", market: "Anytime Goalscorer", selection: "Bukayo Saka",
      game: "ARS vs CHE", fairOdds: "+140"
    }], cfg);
    assert.equal(binary.length, 1);
    assert.equal(binary[0].line, 0.5);
    assert.equal(binary[0].lineDisplay, "Yes");
    assert.equal(binary[0].allowedWagerTypes, "over");

    const explicit = api.parseBetBetterProps([{
      player: "Cole Palmer", market: "Shots on Target", selection: "Cole Palmer Over 2.5 Shots on Target",
      game: "CHE vs LIV", line: 2.5
    }], cfg);
    assert.equal(explicit.length, 1);
    assert.equal(explicit[0].line, 2.5);
    assert.equal(explicit[0].lineDisplay, "2.5");
  });

  it("dedupeGamesList keeps fresher status and merges cached odds and team/date identity", () => {
    const { DF: api } = loadDataFeeds();
    const older = {
      id: "g1", sport: "basketball", away: "LAL", home: "BOS", date: "2026-12-16T18:00:00Z",
      completed: false, status: "Scheduled", statusState: "pre", oddsUpdatedAt: 1000,
      allOdds: [{ providerId: "58" }, { providerId: "41" }]
    };
    const newer = {
      id: "g1", sport: "basketball", away: "LAL", home: "BOS", date: "2026-12-16T18:00:00Z",
      completed: false, status: "In Progress", statusState: "in", homeScore: 12, awayScore: 9,
      oddsUpdatedAt: 2000, allOdds: []
    };
    const merged = api.dedupeGamesList([older, newer]);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].statusState, "in");
    assert.equal(merged[0].status, "In Progress");
    assert.equal(merged[0].homeScore, 12);
    assert.equal(merged[0].oddsUpdatedAt, 2000);
    assert.equal(merged[0].allOdds.length, 2, "cached multi-book odds must survive a status-only refresh");

    const noId = {
      sport: "basketball", away: "LAL", home: "BOS", date: "2026-12-17T18:00:00Z",
      completed: false, status: "Scheduled", statusState: "pre", oddsUpdatedAt: 3000
    };
    const withId = { ...noId, id: "espn-fallback-1", oddsUpdatedAt: 2500 };
    const deduped = api.dedupeGamesList([withId, noId]);
    assert.equal(deduped.length, 1, "team/date fallback must dedupe rows carrying and missing an id");
    assert.equal(deduped[0].id, "espn-fallback-1");
    assert.equal(deduped[0].oddsUpdatedAt, 3000);
  });

  it("does not label the current spread/total as the ESPN Core v2 open when the open is missing", () => {
    const { DF: api, state } = loadDataFeeds();
    const t0 = 1797000000000;
    const base = {
      id: "core-open-test", sport: "basketball", league: "NBA", startTimestamp: t0 + 7200000,
      statusState: "post", completed: true, awayMl: 135, homeMl: -155,
      homeSpread: -3.5, overUnder: 221.5,
      openHomeMl: -130, openAwayMl: 110,
      closeAwayMl: 135, closeHomeMl: -155, closeSpread: -3.5, closeTotal: 221.5
    };
    api.recordClientOddsSnapshots([base], t0 + 8000000);
    let snap = state.pregameSnapshots["core-open-test"];
    assert.equal(snap.openSource, "ESPN Core v2");
    assert.equal(snap.openSpread, null, "missing Core open spread must stay null, not copy close");
    assert.equal(snap.openTotal, null, "missing Core open total must stay null, not copy close");
    assert.equal(snap.closeSpread, -3.5);
    assert.equal(snap.closeTotal, 221.5);

    api.recordClientOddsSnapshots([{
      ...base, id: "core-open-test-2", openSpread: -2.5, openTotal: 219.5
    }], t0 + 8000000);
    snap = state.pregameSnapshots["core-open-test-2"];
    assert.equal(snap.openSpread, -2.5);
    assert.equal(snap.openTotal, 219.5);
  });

  it("merges partial prop refreshes and preserves cached props for unreturned games", async () => {
    const harness = require("./app-ui-harness.js").loadAppUi();
    await require("./app-ui-harness.js").waitReady(harness);
    const { sandbox } = harness;
    const DFmod = sandbox.window.DataFeeds;
    const tools = sandbox.window.AppUiRefresh.createRefreshTools({ dedupePropsList: DFmod.dedupePropsList });
    const current = [
      { id: "espn-g1-old", gameId: "g1", sportsbook: "ESPN BET", source: "ESPN", player: "A", market: "Points", line: 20, lineDisplay: "20", chosenProb: 0.5 },
      { id: "espn-g2-cached", gameId: "g2", sportsbook: "ESPN BET", source: "ESPN", player: "B", market: "Points", line: 21, lineDisplay: "21", chosenProb: 0.55 },
      { id: "pp-1", sportsbook: "PrizePicks", source: "PrizePicks", player: "C", market: "Rebounds", line: 8, lineDisplay: "8" },
      { id: "bb-1", sportsbook: "BetBetter", source: "BetBetter", player: "D", market: "Assists", line: 5, lineDisplay: "5" }
    ];
    const fresh = [
      { id: "espn-g1-new", gameId: "g1", sportsbook: "ESPN BET", source: "ESPN", player: "A", market: "Points", line: 20, lineDisplay: "20", chosenProb: 0.62 }
    ];
    const merged = tools.mergeRefreshedProps(current, fresh, "all");
    const g1 = merged.filter(p => p.gameId === "g1");
    assert.equal(g1.length, 1);
    assert.equal(g1[0].id, "espn-g1-new", "fresh prop must replace cached stale row for the same key");
    assert.equal(g1[0].chosenProb, 0.62);
    assert.ok(merged.some(p => p.id === "espn-g2-cached"), "cached prop for an unreturned game must be kept");
    assert.ok(merged.some(p => p.id === "pp-1"));
    assert.ok(merged.some(p => p.id === "bb-1"));
  });

  it("clears stale multi-book odds and advances oddsUpdatedAt on a live scoreboard market change", async () => {
    const { loadAppUi } = require("./app-ui-harness.js");
    const harness = loadAppUi();
    const { sandbox } = harness;
    const prev = {
      id: "live-g1", sport: "basketball", league: "NBA", homeMl: -110, awayMl: -110,
      homeSpread: -1.5, overUnder: 219.5, status: "Scheduled", statusState: "pre", completed: false,
      oddsUpdatedAt: 123, sourceQuoteAt: 456,
      allOdds: [{ providerId: "58", homeMl: -200, sourceQuoteAt: 456 }],
      oddsConsensus: { consensusHomeProb: 0.7 }
    };
    const store = {
      scores: [prev],
      getScores() { return this.scores; },
      setScores(next) { this.scores = next; }
    };
    const live = sandbox.window.AppUiLive.createLiveTools({
      ALL_ESPN_LEAGUES: [{ sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" }],
      ESPN_SCOREBOARD_LIMIT: 50, autoGradeBetLedger: () => {},
      fetchJsonWithTimeout: async () => ({}), getActiveOddsModalGameId: () => null,
      getIsRefreshing: () => false, isGameLive: () => false, logTerminal: () => {},
      mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
      openOddsModalForGameId: () => {},
      parseEspnScoreboard: () => [{
        id: "live-g1", sport: "basketball", league: "NBA", homeMl: -120, awayMl: 100, hasRealMl: true,
        homeSpread: -2.5, overUnder: 220.5, status: "Scheduled", statusState: "pre", completed: false
      }],
      recordClientOddsSnapshots: () => {}, renderLiveScoresTab: () => {}, scoresStore: store,
      state: { dataSettings: {}, liveLastUpdated: 0 },
      evaluateAllMatchups: () => [], evaluateAllMatchupsAsync: async () => []
    });
    const recorded = await live.refreshLiveScoresFromEspn({ silent: true });
    assert.equal(recorded, true);
    const g = store.scores[0];
    assert.equal(g.homeMl, -120);
    assert.equal(g.homeSpread, -2.5);
    assert.equal(g.overUnder, 220.5);
    assert.ok(g.oddsUpdatedAt > 123, "oddsUpdatedAt must advance for any fresh market");
    assert.equal(g.allOdds, undefined, "stale multi-book list must be cleared after a fresh scoreboard move");
    assert.equal(g.oddsConsensus, undefined);
    assert.equal(g.sourceQuoteAt, null);
  });

  it("preserves cached games from failed leagues during a partial scoreboard refresh", async () => {
    const { loadAppUi } = require("./app-ui-harness.js");
    const harness = loadAppUi();
    const { sandbox } = harness;
    const DFmod = sandbox.window.DataFeeds;
    const cached = [
      { id: "nba-old", sport: "basketball", league: "NBA", espnLeague: "nba", home: "BOS", away: "LAL", statusState: "pre", completed: false, startTimestamp: Date.now() + 3600000 },
      { id: "nfl-cached", sport: "football", league: "NFL", espnLeague: "nfl", home: "BUF", away: "KC", statusState: "pre", completed: false, startTimestamp: Date.now() + 7200000 }
    ];
    const store = {
      scores: cached,
      getScores() { return this.scores; },
      setScores(next) { this.scores = next; },
      setDataSource() {},
      getDataSource() { return "test"; },
      setGolfTournaments() {}
    };
    const tools = sandbox.window.AppUiScoreboardSync.createScoreboardSyncTools({
      ALL_ESPN_LEAGUES: [
        { sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" },
        { sportCat: "football", sport: "football", league: "nfl", label: "NFL" }
      ],
      ESPN_SCOREBOARD_LIMIT: 50,
      dedupeGamesList: DFmod.dedupeGamesList,
      fetchEspnCoreCalendar: async () => [],
      fetchEspnScoreboardWithFallback: async (cfg) => {
        if (cfg.league === "nfl") throw new Error("NFL down");
        return { league: cfg.league };
      },
      fetchJsonWithTimeout: async (url) => {
        if (String(url).includes("/nfl/")) throw new Error("NFL down");
        return { league: "nba" };
      },
      isGameConcluded: (g) => g.completed === true || g.statusState === "post",
      logTerminal: () => {},
      mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
      parseEspnGolfTournaments: () => [],
      parseEspnScoreboard: (json, sportCat, label) => {
        if (json.league !== "nba") return [];
        return [{ id: "nba-fresh", sport: "basketball", league: "NBA", espnLeague: "nba", home: "BOS", away: "LAL", statusState: "pre", completed: false, startTimestamp: Date.now() + 3600000 }];
      },
      providersStore: { setProviderSyncEntry: () => {} },
      recordClientOddsSnapshots: () => {}, renderAll: () => {}, renderProviderSyncBadge: () => {},
      seedRatingsFromGames: () => {}, scoresStore: store, setSyncStatus: () => {}, setTerminalProgress: () => {},
      settingsStore: {
        getDataSettings: () => ({ enableEspnSite: true, enableEspnCore: false, maxConcurrency: 2, requestTimeoutMs: 1000, upcomingDays: 1, espnLookbackDays: 1 }),
        getSportCat: () => "all"
      },
      yyyymmddOffset: () => "20261216"
    });
    await tools.fetchFullScoreboards();
    const ids = store.scores.map(g => g.id);
    assert.ok(ids.includes("nba-fresh"), "fresh NBA game must be stored");
    assert.ok(ids.includes("nfl-cached"), "cached NFL game must stay when the NFL scoreboard request fails");
    assert.equal(ids.includes("nba-old"), false, "stale NBA row must be replaced by the fresh game");
  });

  it("scopes odds-only refresh to the selected league and preserves cached other leagues", async () => {
    const { loadAppUi } = require("./app-ui-harness.js");
    const { sandbox } = loadAppUi();
    const DFmod = sandbox.window.DataFeeds;
    const cached = [
      { id: "nba-old", sport: "basketball", league: "NBA", espnLeague: "nba", home: "BOS", away: "LAL", statusState: "pre", completed: false, startTimestamp: Date.now() + 3600000 },
      { id: "wnba-cached", sport: "basketball", league: "WNBA", espnLeague: "wnba", home: "NYL", away: "LVA", statusState: "pre", completed: false, startTimestamp: Date.now() + 3600000 },
      { id: "nfl-cached", sport: "football", league: "NFL", espnLeague: "nfl", home: "BUF", away: "KC", statusState: "pre", completed: false, startTimestamp: Date.now() + 7200000 }
    ];
    const store = {
      scores: cached,
      getScores() { return this.scores; },
      setScores(next) { this.scores = next; },
      setDataSource() {},
      getDataSource() { return "test"; },
      setGolfTournaments() {}
    };
    const urls = [];
    const tools = sandbox.window.AppUiScoreboardSync.createScoreboardSyncTools({
      ALL_ESPN_LEAGUES: [
        { sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" },
        { sportCat: "basketball", sport: "basketball", league: "wnba", label: "WNBA" },
        { sportCat: "football", sport: "football", league: "nfl", label: "NFL" }
      ],
      ESPN_SCOREBOARD_LIMIT: 50,
      dedupeGamesList: DFmod.dedupeGamesList,
      fetchEspnCoreCalendar: async () => [],
      fetchEspnScoreboardWithFallback: async (cfg) => ({ league: cfg.league }),
      fetchJsonWithTimeout: async (url) => { urls.push(String(url)); return { league: "nba" }; },
      isGameConcluded: (g) => g.completed === true || g.statusState === "post",
      logTerminal: () => {},
      mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
      parseEspnGolfTournaments: () => [],
      parseEspnScoreboard: (json) => (json.league === "nba" ? [{ id: "nba-fresh", sport: "basketball", league: "NBA", espnLeague: "nba", home: "BOS", away: "LAL", statusState: "pre", completed: false, startTimestamp: Date.now() + 3600000 }] : []),
      providersStore: { setProviderSyncEntry: () => {} },
      recordClientOddsSnapshots: () => {}, renderAll: () => {}, renderProviderSyncBadge: () => {},
      seedRatingsFromGames: () => {}, scoresStore: store, setSyncStatus: () => {}, setTerminalProgress: () => {},
      settingsStore: {
        getDataSettings: () => ({ enableEspnSite: true, enableEspnCore: false, maxConcurrency: 2, requestTimeoutMs: 1000, upcomingDays: 0, espnLookbackDays: 1 }),
        getSportCat: () => "basketball",
        getLeagueFilter: () => "NBA"
      },
      yyyymmddOffset: () => "20261218"
    });
    await tools.fetchOddsScoreboards();
    assert.ok(urls.length > 0, "odds refresh must request the selected league");
    assert.ok(urls.every(u => u.includes("/basketball/nba/")), `odds refresh must not request other leagues; got ${urls.join(", ")}`);
    const ids = store.scores.map(g => g.id);
    assert.ok(ids.includes("nba-fresh"));
    assert.equal(ids.includes("nba-old"), false, "old selected-league row is replaced");
    assert.ok(ids.includes("wnba-cached"), "cached other league in the same sport must stay");
    assert.ok(ids.includes("nfl-cached"), "cached other sport must stay");
  });

  it("fetches the browser-local current date so ESPN timezone lag cannot drop today's games", async () => {
    const { loadAppUi } = require("./app-ui-harness.js");
    const { sandbox } = loadAppUi();
    const DFmod = sandbox.window.DataFeeds;
    const urls = [];
    const store = {
      scores: [],
      getScores() { return this.scores; },
      setScores(next) { this.scores = next; },
      setDataSource() {},
      getDataSource() { return "test"; },
      setGolfTournaments() {}
    };
    const tools = sandbox.window.AppUiScoreboardSync.createScoreboardSyncTools({
      ALL_ESPN_LEAGUES: [{ sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" }],
      ESPN_SCOREBOARD_LIMIT: 50,
      dedupeGamesList: DFmod.dedupeGamesList,
      fetchEspnCoreCalendar: async () => [],
      fetchEspnScoreboardWithFallback: async () => ({ events: [] }),
      fetchJsonWithTimeout: async (url) => { urls.push(String(url)); return { events: [] }; },
      isGameConcluded: (g) => g.completed === true || g.statusState === "post",
      logTerminal: () => {},
      mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
      parseEspnGolfTournaments: () => [],
      parseEspnScoreboard: () => [],
      providersStore: { setProviderSyncEntry: () => {} },
      recordClientOddsSnapshots: () => {}, renderAll: () => {}, renderProviderSyncBadge: () => {},
      seedRatingsFromGames: () => {}, scoresStore: store, setSyncStatus: () => {}, setTerminalProgress: () => {},
      settingsStore: {
        getDataSettings: () => ({ enableEspnSite: true, enableEspnCore: false, maxConcurrency: 2, requestTimeoutMs: 1000, upcomingDays: 1, espnLookbackDays: 1 }),
        getSportCat: () => "all"
      },
      yyyymmddOffset: (d) => (d >= 0 ? `D${d}` : `M${Math.abs(d)}`)
    });
    await tools.fetchFullScoreboards();
    assert.ok(urls.some(u => /basketball\/nba\/scoreboard\?dates=D0&/.test(u)), `full refresh must request local today; got ${urls.join(", ")}`);
    urls.length = 0;
    await tools.fetchOddsScoreboards();
    assert.ok(urls.some(u => /basketball\/nba\/scoreboard\?dates=D0&/.test(u)), `odds refresh must request local today; got ${urls.join(", ")}`);
  });

  it("skips CSV comment headers in BetBetter power rankings", () => {
    const { DF: api } = loadDataFeeds();
    const rows = api.parseSimpleCsv("# Bet Better NHL power rankings — https://betbetter.world/power-rankings/nhl — CC BY 4.0\r\nrank,team,rating,wins,losses,draws,avg_for,avg_against,games\r\n1,Carolina Hurricanes,2.0,25,5,0,4.4,2.0,30\r\n");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].team, "Carolina Hurricanes");
    assert.equal(rows[0].rating, "2.0");
    assert.equal(rows[0].wins, "25");
  });

  it("skips BetBetter game lines, cleans prop labels, timestamps and locked picks", () => {
    const { DF: api } = loadDataFeeds();
    const cfg = { sportCat: "hockey", league: "NHL", updatedUtc: "2026-12-17T00:39:09Z" };
    const props = api.parseBetBetterProps([
      { game: "Calgary Flames @ Tampa Bay Lightning", gameTimeUtc: "2026-12-18T00:00:00Z", market: "Total Goals", selection: "Under", line: 6.5, winProbabilityPct: 52.1 },
      { game: "Brentford @ Ipswich Town", market: "Spread", selection: "Brentford", line: -1, winProbabilityPct: 49.6 },
      { game: "Brentford @ Ipswich Town", market: "Both Teams to Score", selection: "Yes", line: null, winProbabilityPct: 55 },
      { game: "Detroit Red Wings @ Washington Capitals", gameTimeUtc: "2026-12-18T00:00:00Z", market: "Anytime Goal Scorer", player: "Boone Jenner", locked: true, lockedPicks: 1 },
      { game: "A @ B", gameTimeUtc: "2026-12-18T00:00:00Z", market: "player_rush_yds", selection: "Test Rusher", line: 44.5, modelProbabilityPct: 50.4, confidence: "LEAN" }
    ], cfg);
    assert.equal(props.length, 2, "game-line markets with no player must not become player props");
    const boone = props.find(p => p.player === "Boone Jenner");
    assert.ok(boone, "locked binary player prop must remain");
    assert.equal(boone.selection, "Boone Jenner \u2014 Anytime Goal Scorer (Yes)");
    assert.equal(boone.lineDisplay, "Yes");
    assert.equal(boone.locked, true);
    assert.equal(boone.bbWinProbabilityPct, null, "locked pick must not invent a probability");
    assert.equal(boone.startTimestamp, Date.parse("2026-12-18T00:00:00Z"));
    assert.ok(boone.sourceQuoteAt > 0, "top-level BetBetter updatedUtc supplies quote time");
    const rusher = props.find(p => p.player === "Test Rusher");
    assert.equal(rusher.market, "Rushing Yards");
    assert.equal(rusher.bbWinProbabilityPct, 50.4, "modelProbabilityPct must be read");
    assert.equal(rusher.lineDisplay, "44.5");
    assert.equal(rusher.startTimestamp, Date.parse("2026-12-18T00:00:00Z"));
  });

  it("sanitizes legacy cached BetBetter labels, verdicts and timestamp fields", () => {
    const { DF: api } = loadDataFeeds();
    const cached = api.sanitizeCachedProp({
      id: "bb_old", source: "BetBetter", sportsbook: "BetBetter", player: "Boone Jenner",
      market: "Anytime Goal Scorer", selection: "Boone Jenner OVER Yes Anytime Goal Scorer",
      line: 0.5, lineDisplay: "Yes", bbSignal: "OVER",
      playRec: "As of Dec 17, 2026, Bet Better's model rates Boone Jenner a chance to score. Confidence: HIGH.",
      bbVerdict: "As of Dec 17, 2026, Bet Better's model rates Boone Jenner a chance to score. Confidence: HIGH."
    });
    assert.ok(cached);
    assert.equal(cached.selection, "Boone Jenner \u2014 Anytime Goal Scorer (Yes)");
    assert.equal(cached.lineDisplay, "Yes");
    assert.equal(cached.locked, true, "legacy raw OVER Yes row without a price is a locked pick");
    assert.equal(cached.bbVerdict, null, "long API verdict must not become a badge label");
    assert.equal(cached.playRec, null, "legacy verdict paragraph must be cleared from the badge field");
    assert.match(cached.bbVerdictText, /Confidence: HIGH/);

    const pred = api.sanitizeCachedBetBetterPrediction({ away_team: "Vancouver Canucks", home_team: "Anaheim Ducks", gameTimeUtc: "2026-12-17T02:00:00Z", pred_away_score: 2.6, pred_home_score: 3.6 });
    assert.equal(pred.away, "Vancouver Canucks");
    assert.equal(pred.home, "Anaheim Ducks");
    assert.equal(pred.game, "Vancouver Canucks @ Anaheim Ducks");
    assert.equal(pred.startTimestamp, Date.parse("2026-12-17T02:00:00Z"));

    const legacyGameLine = api.sanitizeCachedProp({
      id: "bb_fake_gl", source: "BetBetter", sportsbook: "BetBetter", player: "Under",
      market: "Total Goals", selection: "Under", line: 3.5, lineDisplay: "3.5"
    });
    assert.equal(legacyGameLine, null, "legacy cached game-line picks must not survive as player props");
  });

  it("skips esports feeds and invalid UEFA date-range scoreboards", async () => {
    const { loadAppUi } = require("./app-ui-harness.js");
    const { sandbox } = loadAppUi();
    const DFmod = sandbox.window.DataFeeds;
    const urls = [];
    const fallbackCfgs = [];
    const store = {
      scores: [],
      getScores() { return this.scores; },
      setScores(next) { this.scores = next; },
      setDataSource() {},
      getDataSource() { return "test"; },
      setGolfTournaments() {}
    };
    const tools = sandbox.window.AppUiScoreboardSync.createScoreboardSyncTools({
      ALL_ESPN_LEAGUES: [
        { sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" },
        { sportCat: "soccer", sport: "soccer", league: "uefa.champions", label: "UCL" },
        { sportCat: "esports", sport: "esports", league: "lol", label: "Esports" }
      ],
      ESPN_SCOREBOARD_LIMIT: 50,
      dedupeGamesList: DFmod.dedupeGamesList,
      fetchEspnCoreCalendar: async () => [],
      fetchEspnScoreboardWithFallback: async (cfg) => { fallbackCfgs.push(cfg.league); return { events: [] }; },
      fetchJsonWithTimeout: async (url) => { urls.push(String(url)); return { events: [] }; },
      isGameConcluded: () => false,
      logTerminal: () => {},
      mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
      parseEspnGolfTournaments: () => [],
      parseEspnScoreboard: () => [],
      providersStore: { setProviderSyncEntry: () => {} },
      recordClientOddsSnapshots: () => {}, renderAll: () => {}, renderProviderSyncBadge: () => {},
      seedRatingsFromGames: () => {}, scoresStore: store, setSyncStatus: () => {}, setTerminalProgress: () => {},
      settingsStore: {
        getDataSettings: () => ({ enableEspnSite: true, enableEspnCore: false, maxConcurrency: 2, requestTimeoutMs: 1000, upcomingDays: 1, espnLookbackDays: 1 }),
        getSportCat: () => "all"
      },
      yyyymmddOffset: (d) => (d >= 0 ? `D${d}` : `M${Math.abs(d)}`)
    });
    await tools.fetchFullScoreboards();
    await tools.fetchOddsScoreboards();
    assert.ok(fallbackCfgs.includes("nba") && fallbackCfgs.includes("uefa.champions"));
    assert.equal(fallbackCfgs.includes("lol"), false, "esports fallback scoreboard must not be requested");
    assert.equal(urls.some(u => /esports|\/lol\//.test(u)), false, `esports scoreboard must be skipped; got ${urls.join(", ")}`);
    assert.equal(urls.some(u => /dates=[^&]*-[^&]*/.test(u) && u.includes("uefa.champions")), false, "UEFA date-range scoreboard must not be requested");
    assert.ok(urls.some(u => /uefa\.champions\/scoreboard\?dates=D0&/.test(u)), "single-day UEFA scoreboard must still be requested");
  });

  it("skips dead ESPN feeds and caches propBets 404 misses", async () => {
    const calls = [];
    const fetchImpl = async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("/propBets")) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}), text: async () => "" };
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ items: [], events: [] }), text: async () => "{}" };
    };
    const { EHO } = loadEngineWithFetch(fetchImpl);
    const golf = { sport: "golf", league: "pga", label: "PGA", sportCat: "golf" };
    const lol = { sport: "esports", league: "lol", label: "Esports", sportCat: "esports" };
    assert.equal((await EHO.fetchEspnProviders("golf", golf)).length, 0);
    assert.equal((await EHO.fetchEspnProviders("esports", lol)).length, 0);
    assert.equal((await EHO.fetchEspnFutures("esports", lol)).length, 0);
    assert.equal((await EHO.fetchEspnEventOdds({ id: "1", sport: "esports" }, { sport: "esports", league: "lol" })).length, 0);
    assert.equal(await EHO.fetchEspnScoreboardWithFallback(lol), null);
    assert.equal(await EHO.fetchEspnGameSummaryWithFallback(
      { id: "1", sport: "tennis", espnSport: "tennis", espnLeague: "atp" },
      { sport: "tennis", league: "atp" }
    ), null);
    assert.equal(calls.length, 0, `dead feeds must not call fetch; got ${calls.join(", ")}`);

    const cfb = { sport: "football", league: "college-football", label: "CFB", sportCat: "football" };
    const cbb = { sport: "basketball", league: "mens-college-basketball", label: "CBB", sportCat: "basketball" };
    assert.equal((await EHO.fetchEspnPropBets({ id: "g1", espnEventId: "g1", sport: "football" }, cfb)).length, 0);
    assert.equal((await EHO.fetchEspnPropBets({ id: "g2", espnEventId: "g2", sport: "basketball" }, cbb)).length, 0);
    assert.equal(calls.length, 0, "college propBets must not call fetch");

    const nba = { sport: "basketball", league: "nba", label: "NBA", sportCat: "basketball" };
    const game = { id: "401999001", espnEventId: "401999001", espnCompId: "401999001", sport: "basketball", home: "BOS", away: "LAL" };
    assert.equal((await EHO.fetchEspnPropBets(game, nba, ["100"])).length, 0);
    assert.equal(calls.filter(u => u.includes("/propBets")).length, 1);
    assert.equal((await EHO.fetchEspnPropBets(game, nba, ["100"])).length, 0);
    assert.equal(calls.filter(u => u.includes("/propBets")).length, 1, "cached 404 miss must not request propBets again");

    calls.length = 0;
    const tennis = { sport: "tennis", league: "atp", label: "ATP", sportCat: "tennis" };
    assert.equal(await EHO.fetchEspnScoreboardWithFallback(tennis), null);
    assert.equal(calls.length, 1, `tennis should only try site scoreboard; got ${calls.join(", ")}`);
    assert.ok(calls[0].includes("site.api.espn.com") && calls[0].includes("/tennis/atp/scoreboard"));

    calls.length = 0;
    assert.equal((await EHO.fetchEspnLeagueStatistics({ sport: "basketball", league: "womens-college-basketball" }, null, 1000, { result: true })).data.length, 0);
    assert.equal((await EHO.fetchEspnLeagueStatistics({ sport: "baseball", league: "mlb" }, null, 1000, { result: true })).data.length, 0);
    assert.equal(calls.length, 0, "known-404 league statistics must not call fetch");
    await EHO.fetchEspnLeagueStatistics({ sport: "basketball", league: "nba" }, null, 1000, { result: true });
    assert.ok(calls.some(u => u.includes("/basketball/nba/statistics")), "supported league statistics must still fetch");
  });

  it("live scoreboard refresh skips esports feeds", async () => {
    const { loadAppUi } = require("./app-ui-harness.js");
    const { sandbox } = loadAppUi();
    const urls = [];
    const store = { scores: [], getScores() { return this.scores; }, setScores(next) { this.scores = next; } };
    const live = sandbox.window.AppUiLive.createLiveTools({
      ALL_ESPN_LEAGUES: [
        { sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" },
        { sportCat: "esports", sport: "esports", league: "lol", label: "Esports" }
      ],
      ESPN_SCOREBOARD_LIMIT: 50, autoGradeBetLedger: () => {},
      fetchJsonWithTimeout: async (url) => { urls.push(String(url)); return {}; },
      getActiveOddsModalGameId: () => null, getIsRefreshing: () => false, isGameLive: () => false,
      logTerminal: () => {}, mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
      openOddsModalForGameId: () => {}, parseEspnScoreboard: () => [],
      recordClientOddsSnapshots: () => {}, renderLiveScoresTab: () => {}, scoresStore: store,
      state: { dataSettings: {}, liveLastUpdated: 0 },
      evaluateAllMatchups: () => [], evaluateAllMatchupsAsync: async () => []
    });
    await live.refreshLiveScoresFromEspn({ silent: true });
    assert.ok(urls.some(u => u.includes("/basketball/nba/scoreboard")));
    assert.equal(urls.some(u => /esports|\/lol\//.test(u)), false, `live refresh must skip esports; got ${urls.join(", ")}`);
  });

  it("skips browser-CORS blocked BetBetter feeds unless a proxy is set", async () => {
    const logs = [];
    const calls = [];
    const state = {
      scores: [], props: [], betBetterProps: [], providers: [], futures: [], pregameSnapshots: {},
      settings: {}, dataSettings: { enableBetBetter: true }, filters: {}, betBetterFeeds: {}, betLedger: [],
      sportCat: "all", providerSync: {}, betBetterRankings: [], betBetterPredictions: [], standings: [],
      teamHistory: {}, leagueStats: {}, oddsHistory: [], marketSteamHistory: {}
    };
    const fetchMock = async (url) => {
      const u = String(url);
      calls.push(u);
      if (/\/(best-bets|prop-bets|picks)|predicted-scores/.test(u)) {
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ items: [] }), text: async () => "[]" };
      }
      return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}), text: async () => "" };
    };
    const makeSandbox = (withDocument) => {
      const sb = {
        console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, Promise, Error, TypeError,
        isNaN, isFinite, parseFloat, parseInt, setTimeout, clearTimeout, AbortController, URL, fetch: fetchMock
      };
      if (withDocument) sb.document = {};
      sb.window = sb;
      sb.globalThis = sb;
      vm.createContext(sb);
      vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sb);
      const api = sb.window.DataFeeds;
      api.configure({
        getState: () => state,
        log: (tag, msg, level) => logs.push({ tag, msg, level }),
        renderProviderSyncBadge: () => {},
        BETBETTER_LEAGUES: [
          { sportCat: "basketball", league: "NBA", label: "NBA", path: "nba" },
          { sportCat: "tennis", league: "ATP", label: "ATP", path: "tennis/atp" },
          { sportCat: "tennis", league: "WTA", label: "WTA", path: "tennis/wta" },
          { sportCat: "soccer", league: "World Cup", label: "WORLD CUP", path: "soccer/world-cup" }
        ],
        BETBETTER_SPORTS: [
          { sportCat: "basketball", label: "NBA", path: "nba" },
          { sportCat: "tennis", label: "ATP", path: "tennis/atp" }
        ],
        getEHO: () => ({
          isValidHttpUrl: (u) => /^https?:\/\//.test(String(u)),
          mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
          fetchJsonWithTimeout: async (url) => {
            const res = await fetchMock(url);
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return await res.json();
          }
        }),
        getQE: () => ({
          clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, Number(v))),
          clampProb: (v) => Math.min(1, Math.max(0, Number(v))),
          canonicalTeamKey: (s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""),
          canonicalPlayerKey: (s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""),
          normalizePlayerStatKey: (m) => String(m || "").toLowerCase(),
          getStatDispersionCV: () => 0.25,
          parseAmericanOdds: () => null,
          probToAmerican: () => 0,
          noVigTwoWay: () => ({ p1: 0.5, p2: 0.5 }),
          impliedProb: () => 0.5,
          ratingStore: { betBetterSrs: new Map() }
        })
      });
      return api;
    };
    const browserApi = makeSandbox(true);
    await browserApi.fetchBetBetterFeeds({ log: true, evaluate: false });
    assert.ok(calls.some(u => u.includes("/nba/best-bets")));
    assert.ok(calls.some(u => u.includes("predicted-scores/nba")));
    assert.equal(calls.some(u => /(tennis\/atp|tennis\/wta|soccer\/world-cup)\/(best-bets|prop-bets|picks)/.test(u)), false, `dead browser league paths must be skipped; got ${calls.join(", ")}`);
    assert.equal(calls.some(u => u.includes("/power-rankings/")), false, "browser power-rankings CSV must be skipped without a proxy");
    assert.ok(logs.some(l => l.tag === "WARN" && /BetBetter skipped browser-blocked feeds/.test(l.msg)), "skipped feeds must be reported");
    assert.ok(logs.some(l => /BetBetter sync:/.test(l.msg)));
    calls.length = 0;
    const nodeApi = makeSandbox(false);
    await nodeApi.fetchBetBetterFeeds({ log: true, evaluate: false });
    assert.ok(calls.some(u => u.includes("/tennis/atp/best-bets")));
    assert.ok(calls.some(u => u.includes("/power-rankings/nba")));
  });

  it("shows Cloudflare SBR Worker remaining requests on the Data Providers page", async () => {
    const { loadAppUi } = require("./app-ui-harness.js");
    const harness = loadAppUi();
    const { sandbox } = harness;
    const state = sandbox.window.__QUANT_STATE__;
    sandbox.window.SbrOdds.resetWorkerUsage();
    sandbox.window.SbrOdds.recordWorkerUsage(123);
    state.dataSettings.enableSbr = true;
    state.dataSettings.sbrProxyUrl = "https://sbr-proxy.example.workers.dev/";
    sandbox.window.AppRenderers.renderDataSourcesTab();
    const grid = harness.getEl("dataSourcesStatusGrid").innerHTML;
    const body = harness.getEl("dataSourcesEndpointBody").innerHTML;
    assert.match(grid, /Cloudflare SBR Worker/);
    assert.match(grid, /99,877 remaining/);
    assert.match(grid, /123 \/ 100,000/);
    assert.match(body, /Cloudflare SBR Worker/);
    assert.match(body, /99,877 remaining/);
    assert.ok(state.providerSync.sbrWorker, "state must initialize an SBR worker status entry");
    sandbox.window.SbrOdds.resetWorkerUsage();
  });

  it("client ESPN fetch falls back to site.web.api.espn.com on 403 and network errors", async () => {
    const calls = [];
    const failingFetch = async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.startsWith("https://site.api.espn.com/")) return { ok: false, status: 403, headers: { get: () => null }, json: async () => ({}) };
      if (u.startsWith("https://site.web.api.espn.com/")) return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ events: [{ id: "fallback-event" }], leagues: [] }) };
      return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
    };
    const { EHO } = loadEngineWithFetch(failingFetch);
    const scoreboardUrl = "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?limit=50";
    const json = await EHO.fetchJsonWithTimeout(scoreboardUrl, 1000, false);
    assert.equal(json.events[0].id, "fallback-event");
    assert.deepEqual(calls, [scoreboardUrl, scoreboardUrl.replace("site.api.espn.com", "site.web.api.espn.com")]);

    const corsCalls = [];
    const corsFetch = async (url) => {
      const u = String(url);
      corsCalls.push(u);
      if (u.startsWith("https://site.api.espn.com/")) throw new TypeError("Failed to fetch");
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ teams: [{ id: "1" }] }) };
    };
    const corsEngine = loadEngineWithFetch(corsFetch);
    const teams = await corsEngine.EHO.fetchJsonWithTimeout(
      "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams?limit=100",
      1000,
      false
    );
    assert.equal(teams.teams[0].id, "1");
    assert.deepEqual(corsCalls, [
      "https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams?limit=100",
      "https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba/teams?limit=100"
    ]);
  });

  it("live scoreboard refresh uses the scoreboard fallback helper", async () => {
    const { loadAppUi } = require("./app-ui-harness.js");
    const harness = loadAppUi();
    const { sandbox } = harness;
    const fallbackCalls = [];
    const store = { scores: [], getScores() { return this.scores; }, setScores(next) { this.scores = next; } };
    const live = sandbox.window.AppUiLive.createLiveTools({
      ALL_ESPN_LEAGUES: [{ sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" }],
      ESPN_SCOREBOARD_LIMIT: 50, autoGradeBetLedger: () => {},
      fetchJsonWithTimeout: async () => { throw new Error("direct fetch must not run when fallback helper is provided"); },
      fetchEspnScoreboardWithFallback: async (cfg, options) => { fallbackCalls.push({ cfg, options }); return { events: [{ id: "1" }] }; },
      getActiveOddsModalGameId: () => null, getIsRefreshing: () => false, isGameLive: () => false,
      logTerminal: () => {}, mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
      openOddsModalForGameId: () => {}, parseEspnScoreboard: () => [{
        id: "nba-live-1", sport: "basketball", league: "NBA", homeScore: 1, awayScore: 2,
        status: "In Progress", statusState: "in", completed: false
      }],
      recordClientOddsSnapshots: () => {}, renderLiveScoresTab: () => {}, scoresStore: store,
      state: { dataSettings: {}, liveLastUpdated: 0 },
      evaluateAllMatchups: () => [], evaluateAllMatchupsAsync: async () => []
    });
    const recorded = await live.refreshLiveScoresFromEspn({ silent: true });
    assert.equal(recorded, true);
    assert.equal(fallbackCalls.length, 1);
    assert.equal(fallbackCalls[0].cfg.league, "nba");
    assert.equal(fallbackCalls[0].options.limit, 50);
  });
});
