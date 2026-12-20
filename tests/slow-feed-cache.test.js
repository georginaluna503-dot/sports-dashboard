"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createSyncFeedsTools } = require("../app-ui-sync-feeds.js");
const { createRefreshStore } = require("../app-ui-refresh-store.js");
const { loadAppUi, waitFor, gameFixture } = require("./app-ui-harness.js");

const target = { sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" };
const nhlTarget = { sportCat: "hockey", sport: "hockey", league: "nhl", label: "NHL" };
const nflTarget = { sportCat: "football", sport: "football", league: "nfl", label: "NFL" };
const game = {
  id: "g1", sport: "basketball", league: "NBA",
  homeId: "1", homeFull: "Boston Celtics", awayId: "2", awayFull: "Los Angeles Lakers"
};
const OLD = Date.now() - 60 * 60 * 1000;
const BOS_KEY = "basketball:boston_celtics";
const LAL_KEY = "basketball:los_angeles_lakers";

function makeState(stamp) {
  return {
    providers: [
      { id: "prov-old", sport: "basketball", league: "NBA" },
      { id: "prov-nhl", sport: "hockey", league: "NHL" }
    ],
    futures: [
      { id: "fut-old", sport: "basketball", league: "NBA", marketName: "Old" },
      { id: "fut-nhl", sport: "hockey", league: "NHL", marketName: "Old NHL" }
    ],
    news: [{ id: "news-old" }],
    standings: [
      { sport: "basketball", league: "NBA", team: "Old Team", rank: 2 },
      { sport: "hockey", league: "NHL", team: "Old NHL Team", rank: 3 }
    ],
    leagueStats: {
      "basketball:nba": { updatedAt: stamp, categories: [{ name: "Old" }] },
      "hockey:nhl": { updatedAt: stamp, categories: [{ name: "Old NHL" }] }
    },
    teamHistory: {
      [BOS_KEY]: { winPct: 0.5, games: 10, summary: "5-5", updatedAt: stamp },
      [LAL_KEY]: { winPct: 0.4, games: 10, summary: "4-6", updatedAt: stamp }
    },
    slowFeedCache: {
      providers: { "basketball:nba": stamp, "hockey:nhl": stamp },
      futures: { "basketball:nba": stamp, "hockey:nhl": stamp },
      standings: { "basketball:nba": stamp, "hockey:nhl": stamp },
      leagueStats: { "basketball:nba": stamp, "hockey:nhl": stamp },
      injuries: { "basketball:nba": stamp, "hockey:nhl": stamp },
      teamHistory: { [BOS_KEY]: stamp, [LAL_KEY]: stamp },
      news: stamp
    }
  };
}

function makeTools(state, overrides = {}) {
  const { feeds, providers } = createRefreshStore({ state });
  const noop = () => {};
  const defaults = {
    SPORT_CONFIG: { basketball: { sport: "basketball", league: "nba" }, hockey: { sport: "hockey", league: "nhl" } },
    canonicalTeamKey: (s) => String(s || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_"),
    dedupePropsList: (list) => list,
    dedupeProvidersList: (list) => [...new Map(list.filter(Boolean).map(p => [String(p.id), p])).values()],
    dedupeFuturesList: (list) => [...new Map(list.filter(Boolean).map(f => [`${f.sport}|${f.marketName}`, f])).values()],
    fetchBetBetterFeeds: async () => ({}),
    fetchEspnFutures: async () => [{ id: "fut-title", sport: "basketball", league: "NBA", marketName: "Title" }],
    fetchEspnGameSummaryWithFallback: async () => ({}),
    fetchEspnLeagueStatistics: async () => [{ name: "Points", value: 1 }],
    fetchEspnNowNews: async () => [{ id: "news-new" }],
    fetchEspnProviders: async () => [{ id: "prov-new", name: "New Book", sport: "basketball", league: "NBA" }],
    fetchEspnStandings: async () => [{ sport: "basketball", league: "NBA", team: "New Team", rank: 1 }],
    fetchEspnTeamHistory: async () => ({ team: { record: { items: [{ summary: "20-5" }] } } }),
    fetchJsonWithTimeout: async () => ({}),
    fetchPrizePicksLiveViaProxy: async () => [],
    logTerminal: noop,
    mapWithConcurrency: async (items, _limit, fn) => { await Promise.all(items.map(fn)); },
    parseEspnBoxScoreJson: () => 0,
    parseEspnLeagueInjuriesJson: () => 0,
    parseEspnTeamBoxStatsJson: () => 0,
    feedsStore: feeds,
    providersStore: providers,
    propsStore: { getProps: () => [], setProps: noop },
    scoresStore: { getScores: () => [] },
    settingsStore: {
      getDataSettings: () => ({ enableEspnCore: true, enableEspnSite: true, cacheTtlMin: 15 }),
      getSportCat: () => "all"
    },
    recordSummaryMetrics: async () => null,
    renderAll: noop,
    saveDataCache: noop,
    ...overrides
  };
  return createSyncFeedsTools(defaults);
}

test("fresh per-league cache skips network and keeps saved data", async () => {
  const now = Date.now();
  const state = makeState(now);
  const calls = [];
  const spy = (name, data) => async () => { calls.push(name); return data; };
  const tools = makeTools(state, {
    fetchEspnProviders: spy("providers", []),
    fetchEspnFutures: spy("futures", []),
    fetchEspnNowNews: spy("news", []),
    fetchEspnStandings: spy("standings", []),
    fetchEspnLeagueStatistics: spy("league", []),
    fetchEspnTeamHistory: spy("history", {}),
    fetchJsonWithTimeout: spy("injuries", {})
  });
  const result = await tools.runSupplementalFeeds({ espnTargets: [target], gamesToEnrich: [game], dsConc: 2, dsTimeout: 50 });
  assert.deepEqual(calls, []);
  assert.deepEqual(result, { liveProviders: [], liveFutures: [] });
  assert.deepEqual(state.providers.map(p => p.id), ["prov-old", "prov-nhl"]);
  assert.deepEqual(state.futures.map(f => f.marketName), ["Old", "Old NHL"]);
  assert.deepEqual(state.news.map(n => n.id), ["news-old"]);
  assert.deepEqual(state.standings.map(s => s.team), ["Old Team", "Old NHL Team"]);
  assert.deepEqual(state.leagueStats["basketball:nba"].categories, [{ name: "Old" }]);
  assert.equal(state.teamHistory[BOS_KEY].summary, "5-5");
  assert.equal(state.slowFeedCache.news, now);
  assert.equal(state.slowFeedCache.providers["basketball:nba"], now);
  assert.equal(state.slowFeedCache.teamHistory[LAL_KEY], now);
});

test("expired cache serves old data and refreshes in background without overlap", async () => {
  const state = makeState(OLD);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const calls = { core: 0, news: 0, standings: 0, league: 0, history: 0, save: 0, render: 0 };
  const tools = makeTools(state, {
    settingsStore: {
      getDataSettings: () => ({ enableEspnCore: true, enableEspnSite: true, cacheTtlMin: 1 }),
      getSportCat: () => "all"
    },
    fetchEspnProviders: async () => { calls.core += 1; await gate; return [{ id: "prov-new", sport: "basketball", league: "NBA" }]; },
    fetchEspnFutures: async () => { calls.core += 1; await gate; return [{ id: "fut-new", sport: "basketball", league: "NBA", marketName: "New" }]; },
    fetchEspnNowNews: async () => { calls.news += 1; await gate; return [{ id: "news-new" }]; },
    fetchEspnStandings: async () => { calls.standings += 1; await gate; return [{ sport: "basketball", league: "NBA", team: "New Team", rank: 1 }]; },
    fetchEspnLeagueStatistics: async () => { calls.league += 1; await gate; return [{ name: "New" }]; },
    fetchEspnTeamHistory: async () => { calls.history += 1; await gate; return { team: { record: { items: [{ summary: "20-5" }] } } }; },
    saveDataCache: () => { calls.save += 1; },
    renderAll: () => { calls.render += 1; }
  });
  const args = { espnTargets: [target], gamesToEnrich: [game], dsConc: 2, dsTimeout: 50 };
  const result = await tools.runSupplementalFeeds(args);
  assert.deepEqual(result, { liveProviders: [], liveFutures: [] });
  assert.ok(calls.core && calls.news && calls.standings && calls.league && calls.history, "stale feeds must refresh");
  assert.deepEqual(state.news.map(n => n.id), ["news-old"]);
  assert.equal(state.slowFeedCache.news, OLD);
  assert.equal(calls.render, 0);
  const before = { ...calls };
  await tools.runSupplementalFeeds(args);
  assert.deepEqual(calls, before, "background refresh must not overlap itself");
  release();
  assert.equal(await waitFor(() => calls.render === 1, 500), true);
  assert.equal(calls.save, 1);
  assert.deepEqual(state.providers.map(p => p.id), ["prov-new", "prov-nhl"]);
  assert.deepEqual(state.futures.map(f => f.marketName), ["New", "Old NHL"]);
  assert.deepEqual(state.news.map(n => n.id), ["news-new"]);
  assert.deepEqual(state.standings.map(s => s.team), ["New Team", "Old NHL Team"]);
  assert.deepEqual(state.leagueStats["basketball:nba"].categories, [{ name: "New" }]);
  assert.equal(state.teamHistory[LAL_KEY].summary, "20-5");
  assert.ok(state.slowFeedCache.news > OLD);
  assert.ok(state.slowFeedCache.providers["basketball:nba"] > OLD);
  assert.ok(state.slowFeedCache.standings["basketball:nba"] > OLD);
  assert.ok(state.slowFeedCache.teamHistory[LAL_KEY] > OLD);
});

test("background feed refresh waits for the refresh gate before it starts", async () => {
  const state = makeState(OLD);
  let releaseGate;
  const backgroundGate = new Promise(resolve => { releaseGate = resolve; });
  const calls = { news: 0, render: 0 };
  const tools = makeTools(state, {
    settingsStore: {
      getDataSettings: () => ({ enableEspnCore: false, enableEspnSite: false, cacheTtlMin: 1 }),
      getSportCat: () => "all"
    },
    fetchEspnNowNews: async () => { calls.news += 1; return [{ id: "news-new" }]; },
    renderAll: () => { calls.render += 1; },
    saveDataCache: () => {}
  });
  const result = await tools.runSupplementalFeeds({ espnTargets: [], gamesToEnrich: [], dsConc: 2, dsTimeout: 50, backgroundGate });
  assert.deepEqual(result, { liveProviders: [], liveFutures: [] });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls.news, 0, "background feeds must wait while the gate is closed");
  assert.equal(calls.render, 0);
  assert.deepEqual(state.news.map(n => n.id), ["news-old"]);
  releaseGate();
  assert.equal(await waitFor(() => calls.news === 1 && calls.render === 1, 500), true, "background feeds must start after the gate opens");
  assert.deepEqual(state.news.map(n => n.id), ["news-new"]);
});

test("queues new feed groups behind an active background refresh without overlap", async () => {
  const state = makeState(OLD);
  const settings = { enableEspnCore: false, enableEspnSite: false, cacheTtlMin: 1 };
  let releaseNews;
  const newsGate = new Promise(resolve => { releaseNews = resolve; });
  const calls = { core: 0, news: 0, standings: 0, league: 0, render: 0, save: 0 };
  const tools = makeTools(state, {
    settingsStore: { getDataSettings: () => settings, getSportCat: () => "all" },
    fetchEspnProviders: async () => { calls.core += 1; return [{ id: "prov-new", sport: "basketball", league: "NBA" }]; },
    fetchEspnFutures: async () => [{ id: "fut-basketball", sport: "basketball", league: "NBA", marketName: "New" }],
    fetchEspnNowNews: async () => { calls.news += 1; await newsGate; return [{ id: "news-new" }]; },
    fetchEspnStandings: async () => { calls.standings += 1; return [{ sport: "basketball", league: "NBA", team: "New Team", rank: 1 }]; },
    fetchEspnLeagueStatistics: async () => { calls.league += 1; return [{ name: "New" }]; },
    renderAll: () => { calls.render += 1; },
    saveDataCache: () => { calls.save += 1; }
  });
  const args = { espnTargets: [target], gamesToEnrich: [], dsConc: 2, dsTimeout: 50 };
  await tools.runSupplementalFeeds(args);
  assert.deepEqual([calls.news, calls.core, calls.standings], [1, 0, 0]);
  settings.enableEspnCore = true;
  settings.enableEspnSite = true;
  await tools.runSupplementalFeeds(args);
  assert.deepEqual([calls.news, calls.core, calls.standings], [1, 0, 0], "queued groups must wait for the active refresh");
  releaseNews();
  assert.equal(await waitFor(() => calls.render === 2 && calls.save === 2, 500), true, "queued groups must finish after the active refresh");
  assert.deepEqual([calls.news, calls.core, calls.standings, calls.league], [1, 1, 1, 1]);
  assert.deepEqual(state.providers.map(p => p.id), ["prov-new", "prov-nhl"]);
  assert.deepEqual(state.futures.map(f => f.marketName), ["New", "Old NHL"]);
  assert.deepEqual(state.news.map(n => n.id), ["news-new"]);
  assert.deepEqual(state.standings.map(s => s.team), ["New Team", "Old NHL Team"]);
  for (const key of ["providers", "futures", "standings", "leagueStats"]) {
    assert.ok(state.slowFeedCache[key]["basketball:nba"] > OLD, `${key} cache time must advance`);
  }
  assert.ok(state.slowFeedCache.news > OLD);
});

test("missing slow feed cache fetches in the foreground and records per-unit cache times", async () => {
  const state = {
    providers: [], futures: [], news: [], standings: [], leagueStats: {}, teamHistory: {}, slowFeedCache: {}
  };
  let saveCalls = 0, renderCalls = 0;
  const tools = makeTools(state, {
    saveDataCache: () => { saveCalls += 1; },
    renderAll: () => { renderCalls += 1; }
  });
  const before = Date.now();
  const result = await tools.runSupplementalFeeds({ espnTargets: [target], gamesToEnrich: [game], dsConc: 2, dsTimeout: 50 });
  assert.deepEqual(result.liveProviders.map(p => p.id), ["prov-new"]);
  assert.deepEqual(result.liveFutures.map(f => f.marketName), ["Title"]);
  assert.deepEqual(state.news.map(n => n.id), ["news-new"]);
  assert.equal(state.teamHistory[BOS_KEY].summary, "20-5");
  assert.equal(state.teamHistory[LAL_KEY].summary, "20-5");
  for (const key of ["providers", "futures", "standings", "leagueStats", "injuries"]) {
    assert.ok(state.slowFeedCache[key]["basketball:nba"] >= before, `${key} cache time must be recorded`);
  }
  assert.ok(state.slowFeedCache.teamHistory[BOS_KEY] >= before);
  assert.ok(state.slowFeedCache.teamHistory[LAL_KEY] >= before);
  assert.ok(state.slowFeedCache.news >= before);
  assert.equal(renderCalls, 0, "cold fetch must not schedule a background refresh");
  assert.equal(saveCalls, 0);
});

test("successful empty news is cached and skipped until the TTL expires", async () => {
  const state = { providers: [], futures: [], news: [], standings: [], leagueStats: {}, teamHistory: {}, slowFeedCache: {} };
  let newsCalls = 0;
  const tools = makeTools(state, {
    settingsStore: {
      getDataSettings: () => ({ enableEspnCore: false, enableEspnSite: false, cacheTtlMin: 15 }),
      getSportCat: () => "all"
    },
    fetchEspnNowNews: async () => { newsCalls += 1; return []; }
  });
  const args = { espnTargets: [], gamesToEnrich: [], dsConc: 2, dsTimeout: 50 };
  await tools.runSupplementalFeeds(args);
  assert.equal(newsCalls, 1);
  assert.deepEqual(state.news, []);
  assert.ok(state.slowFeedCache.news > 0, "empty success must record a cache time");
  await tools.runSupplementalFeeds(args);
  assert.equal(newsCalls, 1, "fresh empty news must skip the network");
});

test("failed news refresh keeps old news and cache time", async () => {
  const state = makeState(OLD);
  let newsCalls = 0;
  const tools = makeTools(state, {
    settingsStore: {
      getDataSettings: () => ({ enableEspnCore: false, enableEspnSite: false, cacheTtlMin: 1 }),
      getSportCat: () => "all"
    },
    fetchEspnNowNews: async () => { newsCalls += 1; throw new Error("news down"); },
    renderAll: () => {},
    saveDataCache: () => {}
  });
  await tools.runSupplementalFeeds({ espnTargets: [], gamesToEnrich: [], dsConc: 2, dsTimeout: 50 });
  assert.equal(await waitFor(() => newsCalls === 1, 300), true);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual(state.news.map(n => n.id), ["news-old"]);
  assert.equal(state.slowFeedCache.news, OLD, "failed fetch must not advance the cache time");
});

test("new team fetches history even when the team-history group is fresh", async () => {
  const now = Date.now();
  const state = makeState(now);
  delete state.teamHistory[LAL_KEY];
  delete state.slowFeedCache.teamHistory[LAL_KEY];
  const historyCalls = [];
  const tools = makeTools(state, {
    fetchEspnTeamHistory: async (_sport, _cfg, teamId) => {
      historyCalls.push(String(teamId));
      return { team: { record: { items: [{ summary: "20-5" }] } } };
    }
  });
  await tools.runSupplementalFeeds({ espnTargets: [target], gamesToEnrich: [game], dsConc: 2, dsTimeout: 50 });
  assert.deepEqual(historyCalls, ["2"], "only the missing team must fetch");
  assert.equal(state.teamHistory[LAL_KEY].summary, "20-5");
  assert.equal(state.teamHistory[BOS_KEY].summary, "5-5");
  assert.ok(state.slowFeedCache.teamHistory[LAL_KEY] >= now);
  assert.equal(state.slowFeedCache.teamHistory[BOS_KEY], now);
});

test("partial league failure keeps failed league data and retries only that league", async () => {
  const state = makeState(OLD);
  const calls = { providers: {}, futures: {}, standings: {}, league: {} };
  const bump = (bucket, league) => { bucket[league] = (bucket[league] || 0) + 1; };
  let nhlFails = true;
  const tools = makeTools(state, {
    settingsStore: {
      getDataSettings: () => ({ enableEspnCore: true, enableEspnSite: true, cacheTtlMin: 1 }),
      getSportCat: () => "all"
    },
    fetchEspnProviders: async (_sportCat, cfg) => {
      bump(calls.providers, cfg.league);
      if (cfg.league === "nhl" && nhlFails) throw new Error("nhl down");
      return [{ id: `prov-${cfg.league}`, sport: cfg.sportCat, league: cfg.label }];
    },
    fetchEspnFutures: async (_sportCat, cfg) => {
      bump(calls.futures, cfg.league);
      if (cfg.league === "nhl" && nhlFails) throw new Error("nhl down");
      return [{ id: `fut-${cfg.league}`, sport: cfg.sportCat, league: cfg.label, marketName: `New ${cfg.label}` }];
    },
    fetchEspnStandings: async (sportCat, cfg) => {
      bump(calls.standings, cfg.league);
      if (cfg.league === "nhl" && nhlFails) throw new Error("nhl down");
      return [{ sport: sportCat, league: cfg.label, team: `New ${cfg.label} Team`, rank: 1 }];
    },
    fetchEspnLeagueStatistics: async (cfg) => {
      bump(calls.league, cfg.league);
      if (cfg.league === "nhl" && nhlFails) throw new Error("nhl down");
      return [{ name: `New ${cfg.label}` }];
    },
    renderAll: () => {},
    saveDataCache: () => {}
  });
  const args = { espnTargets: [target, nhlTarget], gamesToEnrich: [], dsConc: 2, dsTimeout: 50 };
  await tools.runSupplementalFeeds(args);
  assert.equal(await waitFor(() => state.slowFeedCache.providers["basketball:nba"] > OLD, 500), true);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.ok(state.slowFeedCache.providers["basketball:nba"] > OLD);
  assert.equal(state.slowFeedCache.providers["hockey:nhl"], OLD);
  assert.equal(state.slowFeedCache.standings["hockey:nhl"], OLD);
  assert.equal(state.slowFeedCache.leagueStats["hockey:nhl"], OLD);
  assert.deepEqual(state.providers.map(p => p.id), ["prov-nba", "prov-nhl"]);
  assert.deepEqual(state.futures.map(f => f.marketName), ["New NBA", "Old NHL"]);
  assert.deepEqual(state.standings.map(s => s.team), ["New NBA Team", "Old NHL Team"]);
  assert.deepEqual(state.leagueStats["basketball:nba"].categories, [{ name: "New NBA" }]);
  assert.deepEqual(state.leagueStats["hockey:nhl"].categories, [{ name: "Old NHL" }]);
  const nbaCounts = { p: calls.providers.nba, f: calls.futures.nba, s: calls.standings.nba, l: calls.league.nba };
  nhlFails = false;
  await tools.runSupplementalFeeds(args);
  assert.equal(await waitFor(() => state.slowFeedCache.providers["hockey:nhl"] > OLD, 500), true);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.deepEqual({ p: calls.providers.nba, f: calls.futures.nba, s: calls.standings.nba, l: calls.league.nba }, nbaCounts, "fresh NBA must not refetch");
  assert.deepEqual(state.providers.map(p => p.id), ["prov-nhl", "prov-nba"]);
  assert.deepEqual(state.futures.map(f => f.marketName), ["New NHL", "New NBA"]);
  assert.deepEqual(state.standings.map(s => s.team), ["New NHL Team", "New NBA Team"]);
  assert.deepEqual(state.leagueStats["hockey:nhl"].categories, [{ name: "New NHL" }]);
});

test("queued background work keeps its sport scope and preserves other sports", async () => {
  const state = makeState(OLD);
  state.providers.push({ id: "prov-nfl", sport: "football", league: "NFL" });
  state.futures.push({ id: "fut-nfl", sport: "football", league: "NFL", marketName: "Old NFL" });
  state.standings.push({ sport: "football", league: "NFL", team: "Old NFL Team", rank: 4 });
  state.leagueStats["football:nfl"] = { updatedAt: OLD, categories: [{ name: "Old NFL" }] };
  state.slowFeedCache.providers["football:nfl"] = OLD;
  state.slowFeedCache.futures["football:nfl"] = OLD;
  state.slowFeedCache.standings["football:nfl"] = OLD;
  state.slowFeedCache.leagueStats["football:nfl"] = OLD;
  const settings = { enableEspnCore: false, enableEspnSite: false, cacheTtlMin: 1 };
  let releaseNews;
  const newsGate = new Promise(resolve => { releaseNews = resolve; });
  const calls = { providers: [], futures: [], standings: [], league: [] };
  const tools = makeTools(state, {
    settingsStore: { getDataSettings: () => settings, getSportCat: () => "all" },
    fetchEspnProviders: async (_sportCat, cfg) => { calls.providers.push(cfg.league); return [{ id: `prov-${cfg.league}`, sport: cfg.sportCat, league: cfg.label }]; },
    fetchEspnFutures: async (_sportCat, cfg) => { calls.futures.push(cfg.league); return [{ id: `fut-${cfg.league}`, sport: cfg.sportCat, league: cfg.label, marketName: `New ${cfg.label}` }]; },
    fetchEspnStandings: async (sportCat, cfg) => { calls.standings.push(cfg.league); return [{ sport: sportCat, league: cfg.label, team: `New ${cfg.label} Team`, rank: 1 }]; },
    fetchEspnLeagueStatistics: async (cfg) => { calls.league.push(cfg.league); return [{ name: `New ${cfg.label}` }]; },
    fetchEspnNowNews: async () => { await newsGate; return [{ id: "news-new" }]; },
    renderAll: () => {},
    saveDataCache: () => {}
  });
  await tools.runSupplementalFeeds({ espnTargets: [target], gamesToEnrich: [], dsConc: 2, dsTimeout: 50 });
  settings.enableEspnCore = true;
  settings.enableEspnSite = true;
  await tools.runSupplementalFeeds({ espnTargets: [nflTarget], gamesToEnrich: [], dsConc: 2, dsTimeout: 50 });
  assert.deepEqual(calls.providers, [], "queued football work must wait");
  releaseNews();
  assert.equal(await waitFor(() => calls.providers.length === 1 && calls.standings.length === 1, 500), true);
  assert.deepEqual(calls.providers, ["nfl"]);
  assert.deepEqual(calls.futures, ["nfl"]);
  assert.deepEqual(calls.standings, ["nfl"]);
  assert.deepEqual(calls.league, ["nfl"]);
  assert.deepEqual(state.providers.map(p => p.id), ["prov-nfl", "prov-old", "prov-nhl"]);
  assert.deepEqual(state.futures.map(f => f.marketName), ["New NFL", "Old", "Old NHL"]);
  assert.deepEqual(state.standings.map(s => s.team), ["New NFL Team", "Old Team", "Old NHL Team"]);
  assert.deepEqual(state.leagueStats["football:nfl"].categories, [{ name: "New NFL" }]);
  assert.ok(state.slowFeedCache.providers["football:nfl"] > OLD);
  assert.equal(state.slowFeedCache.providers["basketball:nba"], OLD, "basketball was not in the queued scope");
});

test("null fetch results are failures and keep old data and cache times", async () => {
  const state = makeState(OLD);
  const tools = makeTools(state, {
    settingsStore: {
      getDataSettings: () => ({ enableEspnCore: true, enableEspnSite: true, cacheTtlMin: 1 }),
      getSportCat: () => "all"
    },
    fetchEspnProviders: async () => null,
    fetchEspnFutures: async () => null,
    fetchEspnNowNews: async () => null,
    fetchEspnStandings: async () => null,
    fetchEspnLeagueStatistics: async () => null,
    fetchEspnTeamHistory: async () => null,
    fetchJsonWithTimeout: async () => null,
    renderAll: () => {},
    saveDataCache: () => {}
  });
  await tools.runSupplementalFeeds({ espnTargets: [target], gamesToEnrich: [game], dsConc: 2, dsTimeout: 50 });
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.deepEqual(state.providers.map(p => p.id), ["prov-old", "prov-nhl"]);
  assert.deepEqual(state.futures.map(f => f.marketName), ["Old", "Old NHL"]);
  assert.deepEqual(state.news.map(n => n.id), ["news-old"]);
  assert.deepEqual(state.standings.map(s => s.team), ["Old Team", "Old NHL Team"]);
  assert.equal(state.teamHistory[BOS_KEY].summary, "5-5");
  for (const key of ["providers", "futures", "standings", "leagueStats", "injuries"]) {
    assert.equal(state.slowFeedCache[key]["basketball:nba"], OLD, `${key} stamp must not advance on null failure`);
  }
  assert.equal(state.slowFeedCache.teamHistory[BOS_KEY], OLD);
  assert.equal(state.slowFeedCache.news, OLD);
});

test("store write failure does not advance the cache time", async () => {
  const state = makeState(OLD);
  state.slowFeedCache.news = Date.now();
  const { feeds } = createRefreshStore({ state });
  let standingsCalls = 0;
  const failingFeeds = { ...feeds, setStandings: () => { throw new Error("storage full"); } };
  const tools = makeTools(state, {
    feedsStore: failingFeeds,
    settingsStore: {
      getDataSettings: () => ({ enableEspnCore: false, enableEspnSite: true, cacheTtlMin: 1 }),
      getSportCat: () => "all"
    },
    fetchEspnStandings: async () => { standingsCalls += 1; return [{ sport: "basketball", league: "NBA", team: "New Team", rank: 1 }]; },
    renderAll: () => {},
    saveDataCache: () => {}
  });
  await tools.runSupplementalFeeds({ espnTargets: [target], gamesToEnrich: [], dsConc: 2, dsTimeout: 50 });
  assert.equal(await waitFor(() => standingsCalls === 1, 300), true);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(state.slowFeedCache.standings["basketball:nba"], OLD, "failed store write must not stamp fresh");
  assert.equal(state.slowFeedCache.leagueStats["basketball:nba"], OLD, "later stages must not stamp after a store failure");
  assert.deepEqual(state.standings.map(s => s.team), ["Old Team", "Old NHL Team"]);
});

test("empty team-history success clears old history and records a fresh stamp", async () => {
  const state = makeState(OLD);
  state.slowFeedCache.news = Date.now();
  const tools = makeTools(state, {
    settingsStore: {
      getDataSettings: () => ({ enableEspnCore: false, enableEspnSite: true, cacheTtlMin: 1 }),
      getSportCat: () => "all"
    },
    fetchEspnTeamHistory: async () => ({}),
    renderAll: () => {},
    saveDataCache: () => {}
  });
  await tools.runSupplementalFeeds({ espnTargets: [target], gamesToEnrich: [game], dsConc: 2, dsTimeout: 50 });
  assert.equal(await waitFor(() => state.slowFeedCache.teamHistory[BOS_KEY] > OLD, 500), true);
  assert.equal(state.teamHistory[BOS_KEY].winPct, null);
  assert.equal(state.teamHistory[BOS_KEY].games, 0);
  assert.equal(state.teamHistory[BOS_KEY].summary, "");
  assert.ok(state.slowFeedCache.teamHistory[LAL_KEY] > OLD);
});

test("covered scopes override sportCat and accept cache-style keys", () => {
  const state = {
    providers: [
      { id: "old-nba", sport: "basketball", league: "NBA" },
      { id: "old-nfl", sport: "football", league: "NFL" }
    ],
    futures: [
      { id: "fut-nba", sport: "basketball", league: "NBA", marketName: "Old NBA" },
      { id: "fut-nfl", sport: "football", league: "NFL", marketName: "Old NFL" }
    ]
  };
  const { providers } = createRefreshStore({ state });
  providers.mergeProviders([{ id: "new-nba", sport: "basketball", league: "NBA" }], "football", ["basketball:nba"]);
  assert.deepEqual(state.providers.map(p => p.id), ["new-nba", "old-nfl"]);
  providers.mergeFutures([{ id: "new-nba", sport: "basketball", league: "NBA", marketName: "New NBA" }], "football", [{ sport: "basketball", league: "NBA" }]);
  assert.deepEqual(state.futures.map(f => f.id), ["new-nba", "fut-nfl"]);
});

test("slow feed cache times persist with full feeds and reload", async () => {
  const harness = loadAppUi();
  await waitFor(() => harness.getEl("refreshBtnText").textContent === "Refresh ESPN", 1200);
  const { sandbox, storage } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.scores = [gameFixture()];
  const stamp = 1797000000000;
  state.slowFeedCache = { news: stamp, providers: { "basketball:nba": stamp } };
  state.providers = Array.from({ length: 75 }, (_, i) => ({ id: `p${i}`, sport: "basketball", league: "NBA" }));
  state.futures = Array.from({ length: 59 }, (_, i) => ({ id: `f${i}`, sport: "basketball", league: "NBA", marketName: `M${i}` }));
  state.standings = Array.from({ length: 1133 }, (_, i) => ({ sport: "basketball", league: "NBA", team: `T${i}`, rank: i + 1 }));
  sandbox.window.DataFeeds.saveDataCache();
  const readSaved = () => {
    try { return JSON.parse(storage.getItem("apexquant_espn_dashboard_v3") || "null"); } catch (_) { return null; }
  };
  assert.equal(await waitFor(() => readSaved()?.slowFeedCache?.news === stamp, 1500), true);
  const saved = readSaved();
  assert.equal(saved.providers.length, 75, "fresh providers must not be truncated");
  assert.equal(saved.futures.length, 59, "fresh futures must not be truncated");
  assert.equal(saved.standings.length, 1133, "fresh standings must not be truncated");
  state.slowFeedCache = {};
  assert.equal(sandbox.window.DataFeeds.loadDataCache(), true);
  assert.equal(state.slowFeedCache.news, stamp);
  assert.equal(state.slowFeedCache.providers["basketball:nba"], stamp);
});

test("slow HTTP cache respects cacheTtlMin and bypass writes fresh data", async () => {
  const EHO = require("../espn-historical-odds.js");
  const DF = require("../data-feeds.js");
  const state = { dataSettings: { cacheTtlMin: 1, requestTimeoutMs: 500, corsProxyUrl: "", maxConcurrency: 4 } };
  EHO.configure({ getState: () => state, log: () => {} });
  DF.configure({ getState: () => state, log: () => {} });
  assert.equal(DF.resolveCacheTtlForUrl("https://site.api.espn.com/apis/v2/sports/basketball/nba/standings", 30000), 60000);
  const origFetch = global.fetch, origNow = Date.now;
  let now = 1000000, calls = 0;
  global.fetch = async () => {
    calls += 1;
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ n: calls }) };
  };
  Date.now = () => now;
  try {
    const url = "https://example.test/standings";
    assert.equal((await EHO.fetchJsonWithTimeout(url, 500)).n, 1);
    now += 61000;
    assert.equal((await EHO.fetchJsonWithTimeout(url, 500)).n, 2, "expired slow TTL must hit the network");
    now += 1000;
    assert.equal((await EHO.fetchJsonWithTimeout(url, 500, false)).n, 3, "bypass must fetch fresh data");
    assert.equal((await EHO.fetchJsonWithTimeout(url, 500)).n, 3, "bypass must refresh the cached copy");
    assert.equal(calls, 3);
  } finally {
    global.fetch = origFetch;
    Date.now = origNow;
  }
});
