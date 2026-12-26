"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createRefreshTools } = require("../app-ui-refresh.js");

test("refreshFromEspn overlaps odds enrichment with supplemental feeds, keeps merge order, and releases the lock after a stage error", async () => {
  const previousDocument = global.document;
  global.document = { getElementById: () => null };
  try {
    const events = [];
    const started = { odds: false, feeds: false };
    let releaseOdds, releaseFeeds;
    const oddsGate = new Promise(resolve => { releaseOdds = resolve; });
    const feedsGate = new Promise(resolve => { releaseFeeds = resolve; });
    const freshProp = {
      id: "fresh-g1", gameId: "g1", sportsbook: "ESPN BET", source: "ESPN",
      player: "A", market: "Points", line: 20, chosenProb: 0.6
    };
    const preservedPp = {
      id: "pp-1", gameId: "gPP", sportsbook: "PrizePicks", source: "PrizePicks",
      player: "B", market: "Rebounds", line: 7
    };
    const preservedCached = {
      id: "cached-g2", gameId: "g2", sportsbook: "ESPN BET", source: "ESPN",
      player: "C", market: "Assists", line: 5
    };
    const freshProvider = { id: "prov-espn", name: "ESPN BET", sport: "basketball" };
    const freshFuture = { id: "fut-nba", sport: "basketball", market: "Championship" };
    let props = [preservedPp, preservedCached];
    const providers = [];
    const futures = [];
    const trackedCalls = [];
    const terminalLogs = [];
    let limiterResets = 0;
    const state = { isRefreshing: false, lastSyncTimings: null };

    const ctx = {
      autoGradeBetLedger: () => events.push("grade"),
      buildTeamAndPropFeatureStore: () => events.push("features"),
      dedupeFuturesList: list => list,
      dedupePropsList: list => list,
      dedupeProvidersList: list => list,
      evaluateAllProps: () => events.push("evaluate-sync"),
      evaluateAllPropsAsync: async () => { events.push("evaluate"); },
      feedsSyncTools: {
        runSupplementalFeeds: async (options) => {
          started.feeds = true;
          events.push("feeds-start");
          if (options && typeof options.backgroundGate?.then === "function") options.backgroundGate.then(() => events.push("feed-gate"));
          const value = await feedsGate;
          events.push("feeds-end");
          return value;
        }
      },
      getClientClvSummary: () => ({ totalGames: 0 }),
      getRequestLimiterStats: () => { events.push("limiter-stats"); return { limit: 4, peak: 3, maxQueue: 2, requests: 17 }; },
      hydrateSummaryMetrics: async () => events.push("hydrate"),
      hydrateTools: {},
      logTerminal: (tag, msg) => { terminalLogs.push({ tag, msg }); if (tag === "PERF") events.push("perf"); },
      oddsSyncTools: {
        selectGamesForOddsEnrichment: () => [{ id: "g1" }],
        enrichGamesWithOddsAndProps: async (games, dsTimeout, dsConc) => {
          started.odds = true;
          events.push(`odds-start-${dsConc}`);
          events.push("odds-start");
          const value = await oddsGate;
          events.push("odds-end");
          return value;
        }
      },
      propsStore: {
        getProps: () => props,
        setProps: next => { props = next; events.push("setProps"); }
      },
      providersStore: {
        getProviderSync: () => ({}),
        setProviderSync: () => {},
        setProviderSyncEntry: () => events.push("provider-entry"),
        getProviders: () => providers,
        setProviders: next => { providers.splice(0, providers.length, ...next); events.push("set-providers"); },
        getFutures: () => futures,
        setFutures: next => { futures.splice(0, futures.length, ...next); events.push("set-futures"); }
      },
      recordClientOddsSnapshots: () => events.push("snapshots"),
      refreshAllTrackedPlayers: async list => {
        trackedCalls.push(list.map(p => p.id));
        events.push("tracked");
      },
      renderAll: () => events.push("render"),
      renderProviderSyncBadge: () => {},
      resetRequestLimiterStats: () => { limiterResets += 1; events.push("reset-limiter"); },
      runEspnCalibration: () => events.push("calibrate"),
      saveDataCache: () => events.push("save"),
      scoreboardSyncTools: {
        fetchFullScoreboards: async () => { events.push("scoreboard"); return { espnTargets: [], fetchedGames: [], dsConc: 4, dsTimeout: 1000 }; }
      },
      scoresStore: { getScores: () => [{ id: "g1" }], setLastUpdated: () => events.push("last-updated") },
      seedRatingsFromGames: () => events.push("seed"),
      setSyncStatus: () => {},
      setTerminalProgress: () => {},
      settingsStore: {
        getDataSettings: () => ({ enableEspnCore: true, enableEspnStats: true }),
        getSportCat: () => "all"
      },
      state
    };

    const tools = createRefreshTools(ctx);
    const refreshPromise = tools.refreshFromEspn();
    await new Promise(resolve => setTimeout(resolve, 25));
    const bothStartedBeforeEitherFinished = started.odds && started.feeds;
    releaseOdds([freshProp]);
    await new Promise(resolve => setTimeout(resolve, 25));
    releaseFeeds({ liveProviders: [freshProvider], liveFutures: [freshFuture] });
    await refreshPromise;
    await new Promise(resolve => setTimeout(resolve, 15));

    assert.ok(events.includes("feed-gate"), "refresh must pass a background gate to the feed stage");
    assert.ok(events.indexOf("feed-gate") > events.indexOf("setProps"), "background feeds must wait for merged props before paint");
    assert.equal(bothStartedBeforeEitherFinished, true, "odds enrichment and supplemental feeds must run together");
    assert.equal(limiterResets, 1, "shared request limiter stats must reset once before the parallel stages");
    assert.ok(events.indexOf("scoreboard") < events.indexOf("reset-limiter") && events.indexOf("reset-limiter") < events.indexOf("odds-start-4"), "limiter reset must sit between scoreboards and parallel stages");
    assert.equal(events.includes("feeds-start"), true);
    assert.ok(events.indexOf("hydrate") > events.indexOf("odds-end"), "summary hydration must wait for odds enrichment");
    assert.ok(events.indexOf("hydrate") > events.indexOf("feeds-end"), "summary hydration must wait for supplemental feeds");
    assert.ok(events.indexOf("setProps") > events.indexOf("hydrate"), "props merge must happen after both network stages");
    assert.ok(events.indexOf("render") > events.indexOf("setProps"), "first render happens before deferred stats hydration");
    assert.ok(events.indexOf("tracked") > events.indexOf("render"), "stats hydration runs after first paint, never blocking boot");
    assert.ok(events.indexOf("render") > events.indexOf("evaluate"), "prop evaluation and paint finish before deferred stats hydration");
    assert.ok(events.indexOf("limiter-stats") > events.indexOf("setProps"), "limiter stats are sampled after merged props");
    assert.ok(events.indexOf("evaluate") > events.indexOf("limiter-stats"), "limiter stats must be sampled before prop evaluation");
    assert.deepEqual(trackedCalls, [["fresh-g1", "pp-1", "cached-g2"]], "merged prop order must stay fresh first, then preserved rows");
    assert.deepEqual(providers.map(p => p.id), ["prov-espn"]);
    assert.deepEqual(futures.map(f => f.id), ["fut-nba"]);

    const timings = state.lastSyncTimings;
    assert.ok(timings, "refresh must record timings");
    assert.ok(Number.isFinite(timings.parallelStagesMs) && timings.parallelStagesMs >= 0);
    assert.ok(Number.isFinite(timings.oddsMs) && timings.oddsMs >= 0);
    assert.ok(Number.isFinite(timings.feedsMs) && timings.feedsMs >= 0);
    assert.ok(timings.parallelStagesMs <= timings.oddsMs + timings.feedsMs + 1, "parallel stage wall time must not exceed the sum of both stages");
    assert.equal(timings.requestLimit, 4);
    assert.equal(timings.requestPeak, 3);
    assert.equal(timings.requestQueueMax, 2);
    assert.equal(timings.requests, 17);
    assert.ok(Number.isFinite(timings.fetchMs) && Number.isFinite(timings.summariesMs) && Number.isFinite(timings.setupMs));
    assert.equal(tools.getIsRefreshing(), false);

    const eventsBeforeFailure = events.length;
    let releaseFeedsAfterFailure;
    const feedsAfterFailureGate = new Promise(resolve => { releaseFeedsAfterFailure = resolve; });
    ctx.oddsSyncTools.enrichGamesWithOddsAndProps = async () => { throw new Error("odds stage failed"); };
    ctx.feedsSyncTools.runSupplementalFeeds = async () => {
      await feedsAfterFailureGate;
      return { liveProviders: [], liveFutures: [] };
    };
    const failedRefresh = tools.refreshFromEspn();
    let failedRefreshSettled = false;
    failedRefresh.then(() => { failedRefreshSettled = true; });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(failedRefreshSettled, false, "refresh must wait for the other stage before clearing the lock after an error");
    releaseFeedsAfterFailure();
    await failedRefresh;
    assert.equal(state.isRefreshing, false);
    assert.equal(tools.getIsRefreshing(), false);
    assert.equal(limiterResets, 2, "each refresh must reset limiter stats before stages");
    assert.ok(terminalLogs.some(l => l.tag === "WARN" && String(l.msg).includes("odds stage failed")), "stage error must be logged");
    const afterFailure = events.slice(eventsBeforeFailure);
    assert.equal(afterFailure.some(e => e === "tracked" || e === "evaluate" || e === "render"), false, "failed refresh must skip merge, evaluation, and render");
  } finally {
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
  }
});
