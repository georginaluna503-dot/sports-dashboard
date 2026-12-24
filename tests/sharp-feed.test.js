"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadSharpFeed() {
  const sandbox = { window: {}, console, URL, AbortController, setTimeout, clearTimeout, Date, Number, String, Math, JSON, Object, Array, Promise };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "sharp-feed.js"), "utf8"), sandbox);
  return sandbox.window.SharpFeed;
}

function game(overrides = {}) {
  return {
    id: "g-1",
    sport: "basketball",
    league: "NBA",
    away: "LAL",
    awayFull: "Los Angeles Lakers",
    home: "BOS",
    homeFull: "Boston Celtics",
    startTimestamp: Date.UTC(2026, 11, 19, 0, 30),
    status: "Scheduled",
    statusState: "pre",
    completed: false,
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", book: "ESPN BET", homeMl: -195, awayMl: 165, spread: -4.5, overUnder: 225.5, sourceQuoteAt: Date.UTC(2026, 11, 18, 11, 59) }
    ],
    ...overrides
  };
}

function feedEvent(overrides = {}) {
  const now = Date.UTC(2026, 11, 18, 12, 0);
  return {
    eventKey: "pinnacle:77",
    provider: "Pinnacle",
    sport: "basketball",
    league: "NBA",
    away: "Los Angeles Lakers",
    home: "Boston Celtics",
    startMs: Date.UTC(2026, 11, 19, 0, 30),
    capturedAt: now - 30000,
    sourceQuoteAt: now - 30000,
    source: "sportsdata-mcp Pinnacle Arcadia",
    latest: { capturedAt: now - 30000, homeMl: -205, awayMl: 175, spread: -4.5, spreadOdds: -110, total: 226.5, overOdds: -108, underOdds: -112 },
    opening: { capturedAt: now - 7200000, homeMl: -180, awayMl: 155, spread: -4, total: 225 },
    closing: null,
    ...overrides
  };
}

test("buildSharpFeedUrl appends the feed path and rejects bad input", () => {
  const S = loadSharpFeed();
  assert.equal(S.buildSharpFeedUrl("https://w.example.workers.dev"), "https://w.example.workers.dev/v1/sharp-feed");
  assert.equal(S.buildSharpFeedUrl("https://w.example.workers.dev/"), "https://w.example.workers.dev/v1/sharp-feed");
  assert.equal(S.buildSharpFeedUrl("https://w.example/v1"), "https://w.example/v1/sharp-feed");
  assert.equal(S.buildSharpFeedUrl("https://w.example/v1/sharp-feed"), "https://w.example/v1/sharp-feed");
  assert.equal(S.buildSharpFeedUrl("/worker"), "/worker/v1/sharp-feed");
  assert.equal(S.buildSharpFeedUrl(""), "");
  assert.throws(() => S.buildSharpFeedUrl("ftp://w.example"), /http/);
  assert.throws(() => S.buildSharpFeedUrl("not a url"), /http/);
});

test("fetchSharpFeed returns JSON and throws on network or payload failures", async () => {
  const S = loadSharpFeed();
  let seen = null;
  const ok = await S.fetchSharpFeed({
    url: "https://w.example",
    fetchImpl: async (url, init) => {
      seen = { url, init };
      return { ok: true, status: 200, json: async () => ({ events: [feedEvent()] }) };
    }
  });
  assert.equal(seen.url, "https://w.example/v1/sharp-feed");
  assert.equal(seen.init.method, "GET");
  assert.equal(seen.init.cache, "no-store");
  assert.equal(ok.events.length, 1);
  assert.ok(ok.fetchedAt > 0);
  const arr = await S.fetchSharpFeed({ url: "https://w.example", fetchImpl: async () => ({ ok: true, status: 200, json: async () => [feedEvent()] }) });
  assert.equal(arr.events.length, 1);
  await assert.rejects(() => S.fetchSharpFeed({ url: "https://w.example", fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) }), /HTTP 503/);
  await assert.rejects(() => S.fetchSharpFeed({ url: "https://w.example", fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ nope: true }) }) }), /invalid payload/);
  await assert.rejects(() => S.fetchSharpFeed({ url: "https://w.example", fetchImpl: async () => ({ ok: true, status: 200, json: async () => { throw new Error("bad"); } }) }), /non-JSON/);
  await assert.rejects(() => S.fetchSharpFeed({ url: "" }), /empty/);
});

test("fetchSharpFeed sends an explicit limit query when requested", async () => {
  const S = loadSharpFeed();
  let seenUrl = "";
  const res = await S.fetchSharpFeed({
    url: "https://w.example", limit: 500,
    fetchImpl: async (url) => { seenUrl = url; return { ok: true, status: 200, json: async () => ({ events: [] }) }; }
  });
  assert.equal(seenUrl, "https://w.example/v1/sharp-feed?limit=500");
  assert.equal(res.events.length, 0);
  await S.fetchSharpFeed({
    url: "https://w.example", limit: 9999,
    fetchImpl: async (url) => { seenUrl = url; return { ok: true, status: 200, json: async () => ({ events: [] }) }; }
  });
  assert.equal(seenUrl, "https://w.example/v1/sharp-feed?limit=500", "limit must clamp to the Worker cap");
});

test("fetchSharpFeed falls back to the Cloudflare Worker when the Fly primary fails", async () => {
  const S = loadSharpFeed();
  const calls = [];
  const res = await S.fetchSharpFeed({
    url: "https://sportsdata-sharp-fallback.fly.dev",
    fallbackUrl: "https://sportsdata-sharp-feed.georginaluna503.workers.dev",
    limit: 5,
    fetchImpl: async (url) => {
      calls.push(url);
      if (/fly\.dev/.test(url)) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ events: [feedEvent()] }) };
    }
  });
  assert.deepEqual(calls, [
    "https://sportsdata-sharp-fallback.fly.dev/v1/sharp-feed?limit=5",
    "https://sportsdata-sharp-feed.georginaluna503.workers.dev/v1/sharp-feed?limit=5"
  ]);
  assert.equal(res.viaCloudflareFallback, true);
  assert.equal(res.events.length, 1);
  assert.match(res.primaryError, /HTTP 503/);
});

test("normalizeSharpEvent and team matching handle aliases", () => {
  const S = loadSharpFeed();
  const ev = S.normalizeSharpEvent(feedEvent({ sport: "Basketball" }));
  assert.equal(ev.sport, "basketball");
  assert.equal(ev.latest.homeMl, -205);
  assert.equal(ev.opening.homeMl, -180);
  assert.equal(ev.capturedAt, ev.latest.capturedAt);
  assert.equal(S.normalizeSharpEvent({ home: "", away: "X", sport: "basketball", latest: { homeMl: -110 } }), null);
  assert.equal(S.teamNamesMatch("LA Clippers", "Los Angeles Clippers"), true);
  assert.equal(S.teamNamesMatch("Boston Celtics", "Celtics"), true);
  assert.equal(S.teamNamesMatch("Boston Celtics", "Los Angeles Lakers"), false);
  assert.equal(S.teamNamesMatch("Manchester United", "Manchester City"), false);
  assert.equal(S.canonicalTeamKey("New York Knicks"), S.canonicalTeamKey("NY Knicks"));
});

test("applySharpBenchmarkToGames adds a fresh Pinnacle row and metadata", () => {
  const S = loadSharpFeed();
  const nowMs = Date.UTC(2026, 11, 18, 12, 0);
  const g = game();
  const stats = S.applySharpBenchmarkToGames([g], { generatedAt: "2026-12-18T12:00:00Z", events: [feedEvent()] }, {
    nowMs,
    aggregateMultiBookProviders: (rows) => ({ providerCount: rows.length, bookCount: rows.length, homeMl: -205, awayMl: 175 })
  });
  assert.equal(stats.matched, 1);
  assert.equal(stats.applied, 1);
  assert.equal(stats.events, 1);
  assert.equal(stats.provider, "Pinnacle");
  assert.equal(g.sharpBenchmark.fresh, true);
  assert.equal(g.sharpBenchmark.source, "sportsdata-mcp Pinnacle Arcadia");
  assert.equal(g.sharpBenchmark.opening.homeMl, -180);
  assert.equal(g.sharpBenchmark.latest.total, 226.5);
  const pinn = g.allOdds.find(b => b.providerName === "Pinnacle");
  assert.ok(pinn);
  assert.equal(pinn.providerId, "pinnacle");
  assert.equal(pinn.sharp, true);
  assert.equal(pinn.sharpSource, "sportsdata-worker");
  assert.equal(pinn.sourceQuoteAt, nowMs - 30000);
  assert.equal(pinn.homeMl, -205);
  assert.equal(pinn.overUnder, 226.5);
  assert.equal(g.allOdds.length, 2);
  assert.equal(g.oddsConsensus.sharpIncluded, true);
  assert.equal(g.oddsConsensus.providerCount, 2);
});

test("applySharpBenchmarkToGames keeps stale, live and concluded quotes as metadata only", () => {
  const S = loadSharpFeed();
  const nowMs = Date.UTC(2026, 11, 18, 12, 0);
  const stale = game({ id: "stale" });
  S.applySharpBenchmarkToGames([stale], { events: [feedEvent({ capturedAt: nowMs - 180000, sourceQuoteAt: nowMs - 180000, latest: { ...feedEvent().latest, capturedAt: nowMs - 180000, sourceQuoteAt: nowMs - 180000 } })] }, { nowMs });
  assert.equal(stale.sharpBenchmark.fresh, false);
  assert.equal(stale.allOdds.length, 1);
  assert.equal(stale.allOdds[0].providerName, "ESPN BET");
  const live = game({ id: "live", statusState: "in", status: "In Progress" });
  S.applySharpBenchmarkToGames([live], { events: [feedEvent()] }, { nowMs });
  assert.equal(live.sharpBenchmark.fresh, false);
  assert.equal(live.allOdds.length, 1);
  const done = game({ id: "done", completed: true, statusState: "post" });
  S.applySharpBenchmarkToGames([done], { events: [feedEvent()] }, { nowMs });
  assert.equal(done.sharpBenchmark.fresh, false);
  assert.equal(done.allOdds.length, 1);
  const started = game({ id: "started", startTimestamp: nowMs - 1000 });
  S.applySharpBenchmarkToGames([started], { events: [feedEvent()] }, { nowMs });
  assert.equal(started.sharpBenchmark.fresh, false);
});

test("applySharpBenchmarkToGames removes old sharp rows and keeps missing spread odds", () => {
  const S = loadSharpFeed();
  const nowMs = Date.UTC(2026, 11, 18, 12, 0);
  const g = game({
    allOdds: [
      { providerId: "pinnacle", providerName: "Pinnacle", homeMl: -200, awayMl: 170, homeSpreadOdds: -105, awaySpreadOdds: -115, sourceQuoteAt: nowMs - 1000 },
      { providerId: "58", providerName: "ESPN BET", homeMl: -195, awayMl: 165 }
    ]
  });
  const ev = feedEvent({ latest: { capturedAt: nowMs - 1000, homeMl: -205, awayMl: 175, spread: -4.5, total: 226.5 } });
  const stats = S.applySharpBenchmarkToGames([g], { events: [ev] }, { nowMs });
  assert.equal(stats.applied, 1);
  assert.equal(g.allOdds.filter(b => b.providerName === "Pinnacle").length, 1);
  const pinn = g.allOdds.find(b => b.providerName === "Pinnacle");
  assert.equal(pinn.homeSpreadOdds, -105);
  assert.equal(pinn.awaySpreadOdds, -115);
  assert.equal(g.allOdds.length, 2);
});

test("applySharpBenchmarkToGames leaves unrelated games untouched", () => {
  const S = loadSharpFeed();
  const nowMs = Date.UTC(2026, 11, 18, 12, 0);
  const other = game({ id: "other", sport: "hockey", awayFull: "New York Rangers", homeFull: "Boston Bruins" });
  const wrongTime = game({ id: "late", startTimestamp: Date.UTC(2026, 11, 22, 0, 30) });
  const stats = S.applySharpBenchmarkToGames([other, wrongTime], { events: [feedEvent()] }, { nowMs });
  assert.equal(stats.matched, 0);
  assert.equal(stats.applied, 0);
  assert.equal(other.sharpBenchmark, undefined);
  assert.equal(other.allOdds.length, 1);
  assert.equal(wrongTime.sharpBenchmark, undefined);
});

function loadOddsSync() {
  let rootDir = root;
  const sandbox = { window: {}, console, setTimeout, clearTimeout, Date, Number, String, Math, JSON, Object, Array, Promise, Set, Map };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(rootDir, "app-ui-odds-sync.js"), "utf8"), sandbox);
  return sandbox.window.AppUiOddsSync;
}

function oddsSyncTools(overrides = {}) {
  const entries = {};
  const logs = [];
  const tools = loadOddsSync().createOddsSyncTools({
    SPORT_CONFIG: { basketball: { sport: "basketball", league: "nba", label: "NBA" } },
    fetchEspnEventOdds: async () => [],
    fetchEspnGameSummaryWithFallback: async () => ({}),
    fetchEspnPropBets: async () => [],
    fetchJsonWithTimeout: async () => ({}),
    parseEspnBoxScoreJson: () => ({}),
    parseEspnSummaryInjuriesAndLineups: () => ({ injuries: [], lineups: {} }),
    parseEspnTeamBoxStatsJson: () => ({}),
    recordSummaryMetrics: async () => {},
    runWithRequestSlot: (fn) => fn(),
    isGameLive: () => false,
    mapWithConcurrency: async (items, _limit, fn) => Promise.all(items.map(fn)),
    isGameConcluded: (g) => Boolean(g.completed),
    settingsStore: {
      getDataSettings: () => ({ enableSharpFeed: true, sharpFeedUrl: "https://w.example", requestTimeoutMs: 4000, maxConcurrency: 2, enableSbr: false, enableEspnCore: false, ...(overrides.settings || {}) })
    },
    providersStore: { setProviderSyncEntry: (k, v) => { entries[k] = v; } },
    renderProviderSyncBadge: () => {},
    logTerminal: (kind, msg) => logs.push({ kind, msg }),
    sharpFeed: "sharpFeed" in overrides ? overrides.sharpFeed : loadSharpFeed(),
    aggregateMultiBookProviders: (rows) => ({ providerCount: rows.length, bookCount: rows.length }),
    ...overrides.tools
  });
  return { tools, entries, logs };
}

test("mergeSharpFeed is a browser-fallback no-op when URL is empty or disabled", async () => {
  let fetches = 0;
  const stub = { fetchSharpFeed: async () => { fetches++; return { events: [feedEvent()] }; }, applySharpBenchmarkToGames: () => ({ matched: 1, applied: 1 }) };
  const empty = oddsSyncTools({ settings: { sharpFeedUrl: "" }, sharpFeed: stub });
  const g1 = game();
  await empty.tools.enrichGamesOddsOnly([g1]);
  assert.equal(fetches, 0);
  assert.equal(empty.entries.sharpFeed.status, "idle");
  assert.equal(empty.entries.sharpFeed.detail, "Browser fallback");
  assert.equal(g1.sharpBenchmark, undefined);
  assert.equal(g1.allOdds.length, 1);
  const disabled = oddsSyncTools({ settings: { enableSharpFeed: false, sharpFeedUrl: "https://w.example" }, sharpFeed: stub });
  await disabled.tools.enrichGamesOddsOnly([game()]);
  assert.equal(fetches, 0);
  assert.equal(disabled.entries.sharpFeed.status, "idle");
  assert.match(disabled.entries.sharpFeed.detail, /Disabled/);
});

test("mergeSharpFeed applies a fetched feed and falls back on failure", async () => {
  const nowMs = Date.UTC(2026, 11, 18, 12, 0);
  const realDateNow = Date.now;
  Date.now = () => nowMs;
  try {
    let cachedFeed = null;
    const ok = oddsSyncTools({
      sharpFeed: {
        fetchSharpFeed: async () => ({
          events: [feedEvent()], generatedAt: "2026-12-18T12:00:00.000Z",
          fallback: true, fallbackSource: "https://sharp-fallback.example",
          freshCount: 3, transitionCount: 4, snapshotCount: 5
        }),
        applySharpBenchmarkToGames: (games, _feed, opts) => loadSharpFeed().applySharpBenchmarkToGames(games, { events: [feedEvent()] }, opts)
      },
      tools: { cacheStore: { setSharpFeed: (value) => { cachedFeed = value; } } }
    });
    const g = game();
    await ok.tools.enrichGamesOddsOnly([g]);
    assert.equal(ok.entries.sharpFeed.status, "ok");
    assert.match(ok.entries.sharpFeed.detail, /1 matched/);
    assert.match(ok.entries.sharpFeed.detail, /3 fresh/, "provider detail must show the server fresh count, not the applied row count");
    assert.ok(g.allOdds.some(b => b.providerName === "Pinnacle" && b.sourceQuoteAt === nowMs - 30000));
    assert.ok(ok.logs.some(l => /Sharp feed: 1 matched/.test(l.msg)));
    assert.equal(cachedFeed.events.length, 1, "sharp feed events must be kept for the odds table");
    assert.equal(cachedFeed.provider, "Pinnacle");
    assert.equal(cachedFeed.fallback, true);
    assert.equal(cachedFeed.source, "https://sharp-fallback.example");
    assert.equal(cachedFeed.freshCount, 3, "server fresh count must be kept so the provider row cannot show two different fresh counts");
    assert.equal(cachedFeed.transitionCount, 4);
    assert.equal(cachedFeed.matched, 1);

    const broken = oddsSyncTools({
      sharpFeed: { fetchSharpFeed: async () => { throw new Error("blocked"); }, applySharpBenchmarkToGames: () => ({ matched: 0, applied: 0 }) }
    });
    const g2 = game({ id: "g-2" });
    await broken.tools.enrichGamesOddsOnly([g2]);
    assert.equal(broken.entries.sharpFeed.status, "warn");
    assert.equal(broken.entries.sharpFeed.detail, "Unavailable · browser fallback");
    assert.equal(g2.allOdds.length, 1);
    assert.equal(g2.sharpBenchmark, undefined);
    assert.ok(broken.logs.some(l => /browser polling fallback stays active/.test(l.msg)));
    assert.equal(broken.entries.sbrWorker, undefined);

    const missing = oddsSyncTools({ sharpFeed: null });
    await missing.tools.enrichGamesOddsOnly([game()]);
    assert.match(missing.entries.sharpFeed.detail, /Module unavailable/);
  } finally {
    Date.now = realDateNow;
  }
});

test("buildSharpClvRows builds one evaluator row shape from feed events and the chosen side", () => {
  const S = loadSharpFeed();
  const closingEvent = feedEvent({ closing: { capturedAt: Date.UTC(2026, 11, 18, 11, 59), homeMl: -180, awayMl: 160 } });
  const rows = S.buildSharpClvRows({ events: [closingEvent] }, [game({ mlRecSide: "HOME" })]);
  assert.deepEqual(JSON.parse(JSON.stringify(rows)), [{
    eventKey: "pinnacle:77",
    startMs: Date.UTC(2026, 11, 19, 0, 30),
    side: "home",
    opening: { homeMl: -180, awayMl: 155, drawMl: null },
    closing: { homeMl: -180, awayMl: 160, drawMl: null }
  }]);
  assert.equal(S.buildSharpClvRows({ events: [feedEvent()] }, [game({ mlRecSide: "HOME" })]).length, 0, "pregame feed without closing lines builds no rows");
  assert.equal(S.buildSharpClvRows({ events: [closingEvent] }, [game()]).length, 0, "game without a chosen side builds no row");
  const away = S.buildSharpClvRows({ events: [closingEvent] }, [game({ mlHomeProb: 0.42, mlAwayProb: 0.58 })]);
  assert.equal(away[0].side, "away", "model probabilities supply the chosen side when no recommendation exists");
  // Raw scoreboard games in the live app carry no pick fields. Evaluated
  // matchups supply the chosen side and win over any stale game field.
  const picked = S.buildSharpClvRows({ events: [closingEvent] }, [game()], [{ id: "g-1", mlRecSide: "AWAY", mlHomeProb: 0.4, mlAwayProb: 0.6 }]);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].side, "away");
  const overridden = S.buildSharpClvRows({ events: [closingEvent] }, [game({ mlRecSide: "HOME" })], new Map([["g-1", "AWAY"]]));
  assert.equal(overridden[0].side, "away");
});

test("mergeSharpFeed scores sharp-feed CLV rows in the worker and shows sample progress", async () => {
  const S = loadSharpFeed();
  const SCE = require(path.join(root, "sharp-clv-evaluator.js"));
  const closingEvent = feedEvent({ closing: { capturedAt: Date.UTC(2026, 11, 18, 11, 59), homeMl: -180, awayMl: 160 } });
  const calls = [];
  const samples = [];
  const w = oddsSyncTools({
    sharpFeed: {
      fetchSharpFeed: async () => ({ events: [closingEvent] }),
      applySharpBenchmarkToGames: (games, feed, opts) => S.applySharpBenchmarkToGames(games, feed, opts),
      buildSharpClvRows: S.buildSharpClvRows
    },
    tools: {
      evaluateAllMatchups: () => [{ id: "g-1", mlRecSide: "AWAY", mlHomeProb: 0.4, mlAwayProb: 0.6 }],
      quantWorker: { sharpClv: async (payload) => { calls.push(payload); return SCE.evaluateSharpClv(payload.rows); } },
      onSharpClvSample: (sample) => samples.push(sample)
    }
  });
  // Raw scoreboard game: no mlRecSide, no model probabilities.
  const g = game();
  await w.tools.enrichGamesOddsOnly([g]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].rows.length, 1);
  assert.equal(calls[0].rows[0].eventKey, "pinnacle:77");
  assert.equal(calls[0].rows[0].side, "away", "evaluated matchup pick supplies the side");
  assert.equal(samples.length, 1);
  assert.equal(samples[0].n, 1);
  assert.equal(samples[0].targetGames, 7500);
  assert.ok(samples[0].meanPct < -0.4 && samples[0].meanPct > -0.5, `away CLV ${samples[0].meanPct}`);
  assert.match(w.entries.sharpFeed.detail, /1 matched/);
  assert.match(w.entries.sharpFeed.detail, /sharp CLV 1\/7500/);
  assert.ok(w.logs.some(l => /Sharp CLV sample 1\/7500/.test(l.msg)), JSON.stringify(w.logs));
});

test("applySharpBenchmarkToGames removes a matched stale worker Pinnacle row and recomputes consensus", () => {
  const S = loadSharpFeed();
  const nowMs = Date.UTC(2026, 11, 18, 12, 0);
  const g = game({
    allOdds: [
      { providerId: "pinnacle", providerName: "Pinnacle", sharp: true, sharpSource: "sportsdata-worker", homeMl: -200, awayMl: 170, sourceQuoteAt: nowMs - 30000 },
      { providerId: "58", providerName: "ESPN BET", homeMl: -195, awayMl: 165 },
      { providerId: "sbr", providerName: "Pinnacle (SBR)", homeMl: -198, awayMl: 168 }
    ],
    oddsConsensus: { providerCount: 3, sharpIncluded: true }
  });
  const staleEv = feedEvent({ capturedAt: nowMs - 180000, sourceQuoteAt: nowMs - 180000, latest: { ...feedEvent().latest, capturedAt: nowMs - 180000, sourceQuoteAt: nowMs - 180000 } });
  const stats = S.applySharpBenchmarkToGames([g], { events: [staleEv] }, {
    nowMs,
    aggregateMultiBookProviders: (rows) => ({ providerCount: rows.length, homeMl: -195, awayMl: 165 })
  });
  assert.equal(stats.matched, 1);
  assert.equal(stats.applied, 0);
  assert.equal(g.sharpBenchmark.fresh, false);
  assert.equal(g.allOdds.length, 2);
  assert.ok(!g.allOdds.some(b => b.sharpSource === "sportsdata-worker"));
  assert.ok(g.allOdds.some(b => b.providerName === "ESPN BET"));
  assert.ok(g.allOdds.some(b => b.providerName === "Pinnacle (SBR)"));
  assert.equal(g.oddsConsensus.providerCount, 2);
  assert.ok(!g.oddsConsensus.sharpIncluded);
});

test("applySharpBenchmarkToGames uses feed awaySpreadOdds and keeps drawMl", () => {
  const S = loadSharpFeed();
  const nowMs = Date.UTC(2026, 11, 18, 12, 0);
  const g = game({ sport: "soccer", allOdds: [] });
  const ev = feedEvent({
    sport: "soccer",
    latest: { capturedAt: nowMs - 5000, homeMl: 120, awayMl: 230, drawMl: 260, spread: -0.5, spreadOdds: -115, awaySpreadOdds: -105, total: 2.5, overOdds: 105, underOdds: -125 },
    opening: { capturedAt: nowMs - 3600000, homeMl: 110, awayMl: 240, drawMl: 250, spread: -0.5, total: 2.5 }
  });
  const res = S.applySharpBenchmarkToGames([g], { events: [ev] }, { nowMs });
  assert.equal(res.applied, 1);
  const pinn = g.allOdds.find(b => b.sharpSource === "sportsdata-worker");
  assert.ok(pinn);
  assert.equal(pinn.awaySpreadOdds, -105);
  assert.equal(pinn.homeSpreadOdds, -115);
  assert.equal(pinn.drawMl, 260);
  assert.equal(g.sharpBenchmark.latest.drawMl, 260);
  assert.equal(g.sharpBenchmark.latest.awaySpreadOdds, -105);
});

test("canonical league labels and CLV payload freshness follow upstream quote time", () => {
  const S = loadSharpFeed();
  assert.equal(S.canonicalLeagueLabel("Russia - Kontinental Hockey League", "hockey"), "RUSSIA - KONTINENTAL HOCKEY LEAGUE");
  assert.equal(S.canonicalLeagueLabel("Italy - Super Cup", "soccer"), "ITALY - SUPER CUP");
  const now = Date.UTC(2026, 11, 18, 12, 0);
  const g = game({ startTimestamp: now + 3600000 });
  const stale = feedEvent({ startMs: now + 3600000, capturedAt: now - 1000, sourceQuoteAt: now - 600000, latest: { capturedAt: now - 1000, sourceQuoteAt: now - 600000, homeMl: -205, awayMl: 175 } });
  const missing = feedEvent({ eventKey: "pinnacle:78", startMs: now + 3600000, capturedAt: now - 1000, sourceQuoteAt: null, latest: { capturedAt: now - 1000, homeMl: -205, awayMl: 175 } });
  const fresh = feedEvent({ eventKey: "pinnacle:79", startMs: now + 3600000, capturedAt: now - 1000, sourceQuoteAt: now - 30000, latest: { capturedAt: now - 1000, sourceQuoteAt: now - 30000, homeMl: -205, awayMl: 175 } });
  const payload = S.buildClvSignalPayload({ events: [stale, missing, fresh] }, [g], [{ id: "g-1", pickSide: "HOME" }], { nowMs: now, source: "test" });
  assert.equal(payload.length, 1, "stale or missing upstream quote time must not create a CLV signal");
  assert.equal(payload[0].eventKey, "pinnacle:79");
  const lifecycle = S.buildClvSignalPayload({ events: [stale, missing, fresh] }, [g], [{ id: "g-1", pickSide: "HOME" }], { nowMs: now, source: "test", requireFreshQuote: false });
  assert.equal(lifecycle.length, 3, "server CLV lifecycle can record every matched pregame event because the server validates the taken line and kickoff");
});

test("matcher normalizes dots, league slugs and club aliases", () => {
  const S = loadSharpFeed();
  const now = Date.UTC(2026, 11, 18, 12, 0);
  const nbaGame = game({ league: "NBA", homeFull: "Los Angeles Lakers", home: "Lakers", awayFull: "Boston Celtics", away: "Celtics", startTimestamp: now + 3600000 });
  const nbaEv = { eventKey: "pinnacle:abbr", provider: "Pinnacle", sport: "basketball", league: "USA NBA", home: "L.A. Lakers", away: "BOS Celtics", startMs: now + 3600000, latest: { homeMl: -150, awayMl: 130 } };
  assert.equal(S.matchSharpEventToGame(S.normalizeSharpEvent(nbaEv), nbaGame), true, "dotted city names and league aliases must match");
  const uclGame = game({ sport: "soccer", league: "uefa.champions", homeFull: "Paris Saint-Germain", awayFull: "Galatasaray", startTimestamp: now + 3600000 });
  const uclEv = { eventKey: "pinnacle:ucl", provider: "Pinnacle", sport: "soccer", league: "UEFA Champions League", home: "Paris SG", away: "Galatasar", startMs: now + 3600000, latest: { homeMl: -250, awayMl: 600, drawMl: 400 } };
  assert.equal(S.matchSharpEventToGame(S.normalizeSharpEvent(uclEv), uclGame), true, "club aliases and UEFA slug must match");
});

test("matcher rejects loose cross-league team hits but keeps exact team pairs", () => {
  const S = loadSharpFeed();
  const looseGame = game({ league: "NBA", homeFull: "Celtics", home: "Celtics", awayFull: "Lakers", away: "Lakers" });
  const crossLeague = feedEvent({ league: "NHL", sport: "basketball" });
  assert.equal(S.matchSharpEventToGame(S.normalizeSharpEvent(crossLeague), looseGame), false, "loose substring team matches must agree on league");
  const exact = game({ league: "Unknown League" });
  const event = feedEvent({ league: "NBA" });
  assert.equal(S.matchSharpEventToGame(S.normalizeSharpEvent(event), exact), true, "exact full team names stay matched when a league label differs");
});

test("buildPinnaclePropRows maps event props to matched games and labels Pinnacle Odds", () => {
  const S = loadSharpFeed();
  const g = game();
  const ev = feedEvent({
    away: "Los Angeles Lakers", home: "Boston Celtics",
    props: [
      { player: "Test Player", market: "Total Points", line: 24.5, overOdds: -115, underOdds: -105, capturedAt: 123 },
      { player: "Test Guard", market: "Points + Rebounds + Assists", line: 41.5, overOdds: 110, underOdds: -130, capturedAt: 123 }
    ]
  });
  const feed = { events: [ev], fallback: true, source: "https://sportsdata-sharp-fallback.fly.dev" };
  const rows = S.buildPinnaclePropRows(feed, [g]);
  assert.equal(rows.length, 2);
  const points = rows.find(r => r.player === "Test Player");
  assert.equal(points.sportsbook, "Pinnacle Odds");
  assert.equal(points.gameId, "g-1");
  assert.equal(points.matchup, "LAL @ BOS");
  assert.equal(points.market, "Total Points");
  assert.equal(points.overOdds, -115);
  assert.equal(points.underOdds, -105);
  assert.equal(points.quoteTs, ev.sourceQuoteAt, "Pinnacle prop quote time must use the upstream quote timestamp, not worker capture time");
  assert.match(points.dataSourceLabel, /Fly mirror/);
  assert.ok(S.findSharpEventForGame(feed, g));
});

test("player props keep single-sided lines, normalize pre-shaped events and drop malformed rows", () => {
  const S = loadSharpFeed();
  const g = game();
  const ev = feedEvent({
    props: [
      { player: "Milestone Player", market: "Total Points", line: 20.5, overOdds: -120, underOdds: null, capturedAt: 123 },
      { player: "", market: "Total Assists", line: 5.5, overOdds: -110, underOdds: -110 },
      { player: "No Price", market: "Total Rebounds", line: 7.5, overOdds: null, underOdds: null }
    ]
  });
  const normalized = S.normalizeSharpEvent(ev);
  assert.equal(normalized.props.length, 1, "malformed and unpriced props must be dropped");
  assert.equal(normalized.props[0].player, "Milestone Player");
  assert.equal(normalized.props[0].overOdds, -120);
  assert.equal(normalized.props[0].underOdds, null);

  const rows = S.buildPinnaclePropRows({ events: [ev] }, [g]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].player, "Milestone Player");
  assert.equal(rows[0].line, 20.5);
  assert.equal(rows[0].overOdds, -120);
  assert.equal(rows[0].underOdds, null);
});

test("CLV payload includes a spread signal when opening and latest spread prices exist", () => {
  const S = loadSharpFeed();
  const now = Date.UTC(2026, 11, 18, 12, 0);
  const g = game({ startTimestamp: now + 3600000 });
  const ev = feedEvent({
    startMs: now + 3600000, capturedAt: now - 1000, sourceQuoteAt: now - 30000,
    opening: { capturedAt: now - 3600000, homeMl: -180, awayMl: 155, spread: -4, spreadOdds: -110, awaySpreadOdds: -110, total: 225 },
    latest: { capturedAt: now - 1000, sourceQuoteAt: now - 30000, homeMl: -205, awayMl: 175, spread: -4.5, spreadOdds: -112, awaySpreadOdds: -108, total: 226.5 }
  });
  const payload = S.buildClvSignalPayload({ events: [ev] }, [g], [{ id: "g-1", pickSide: "HOME" }], { nowMs: now, source: "test" });
  assert.equal(payload.length, 2);
  assert.equal(payload.filter(p => p.market === "moneyline").length, 1);
  assert.equal(payload.filter(p => p.market === "spread").length, 1);
  const spread = payload.find(p => p.market === "spread");
  assert.equal(spread.side, "home");
  assert.equal(spread.source, "test");
});

test("postClvSignals keeps Fly CLV totals when the Worker reports a degraded D1 fallback", async () => {
  const S = loadSharpFeed();
  let onClvCalls = 0;
  const res = await S.postClvSignals("https://w.example", [{ eventKey: "pinnacle:77", market: "moneyline", side: "home", source: "test" }], {
    fetchImpl: async () => ({ ok: true, json: async () => ({ flyUnavailable: true, clv: { sharp: { n: 1 } } }) }),
    onClv: () => { onClvCalls++; }
  });
  assert.equal(res, null);
  assert.equal(onClvCalls, 0, "degraded D1 summary must not overwrite Fly CLV totals");
});
