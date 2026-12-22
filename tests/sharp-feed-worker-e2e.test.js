"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { loadAppUi, waitReady, dispatch } = require("./app-ui-harness");

const root = path.join(__dirname, "..");
const SCE = require(path.join(root, "sharp-clv-evaluator.js"));
const importWorker = (file) => import(pathToFileURL(path.join(root, "sportsdata-worker", file)).href);

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) };
}
function htmlResponse(html, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => html };
}

function validPinnacleFetch({ startTime, homeMl, awayMl }) {
  return async (url) => {
    const u = String(url);
    if (u.includes("/sports") && !u.includes("/matchups")) return jsonResponse([{ id: 4, name: "Basketball" }]);
    if (u.endsWith("/sports/4/matchups/highlighted")) {
      return jsonResponse([{
        id: 77, startTime, type: "matchup", hasMarkets: true, isLive: false,
        league: { name: "NBA" },
        participants: [
          { id: 1, alignment: "home", name: "Boston Celtics" },
          { id: 2, alignment: "away", name: "Los Angeles Lakers" }
        ]
      }]);
    }
    if (u.includes("/matchups/77/markets/related/straight")) {
      return jsonResponse([
        { key: "s;0;m", type: "moneyline", period: 0, prices: [{ designation: "home", price: homeMl }, { designation: "away", price: awayMl }] },
        { key: "s;0;s;-4.5", type: "spread", period: 0, prices: [{ designation: "home", price: -110, points: -4.5 }, { designation: "away", price: -110, points: 4.5 }] },
        { key: "s;0;ou;225.5", type: "total", period: 0, prices: [{ designation: "over", price: -108, points: 225.5 }, { designation: "under", price: -112, points: 225.5 }] }
      ]);
    }
    if (u.includes("/matchups/77/related")) return jsonResponse([]);
    return jsonResponse({ error: "unexpected url" }, 404);
  };
}

test("Worker challenge, feed freshness and browser CLV display work end to end", async () => {
  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const now = Date.now();
  const kickoffMs = now + 3600000;
  const startTime = new Date(kickoffMs).toISOString();
  const eventKey = "pinnacle:77";

  // 1. An old snapshot survives a Pinnacle HTML challenge.
  const oldSnapshot = {
    eventKey, provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "Los Angeles Lakers", home: "Boston Celtics", startMs: kickoffMs,
    capturedAt: now - 300000, source: "sportsdata-mcp Pinnacle Arcadia",
    homeMl: -150, awayMl: 130, spread: -4.5, total: 225.5
  };
  const store = S.createMemoryStore({ sharp: [oldSnapshot] });
  const env = {
    PINNACLE_BASE_URL: "https://pinnacle.test/0.1",
    ESPN_COLLECTION_ENABLED: "false",
    PROVIDER_TIMEOUT_MS: "4000"
  };
  const challenge = await W.collectOnce(env, {
    store,
    nowMs: now - 200000,
    fetchImpl: async (url) => String(url).includes("/sports")
      ? htmlResponse("<!DOCTYPE html><html><title>Just a moment...</title></html>", 403)
      : jsonResponse({}, 404)
  });
  assert.equal(challenge.ok, false);
  assert.equal(challenge.sharpCount, 0);
  assert.ok(challenge.errors.some(e => /Pinnacle sports/.test(e) && /403|challenge/i.test(e)));
  assert.equal((await store.getSharpSnapshots({})).length, 1, "challenge must keep the older sharp snapshot");

  const staleFeedRes = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=500"), env, { store, nowMs: now });
  assert.equal(staleFeedRes.status, 200);
  const staleFeed = await staleFeedRes.json();
  assert.equal(staleFeed.count, 1);
  assert.equal(staleFeed.events[0].capturedAt, now - 300000);

  // 2. Fresh Pinnacle snapshots from two collects form opening and latest lines.
  const first = await W.collectOnce(env, {
    store, nowMs: now - 120000,
    fetchImpl: validPinnacleFetch({ startTime, homeMl: -150, awayMl: 130 })
  });
  assert.equal(first.ok, true);
  assert.equal(first.sharpCount, 1);
  const second = await W.collectOnce(env, {
    store, nowMs: now - 30000,
    fetchImpl: validPinnacleFetch({ startTime, homeMl: -180, awayMl: 160 })
  });
  assert.equal(second.ok, true);
  assert.equal(second.sharpCount, 1);

  const freshFeedRes = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=500"), env, { store, nowMs: now });
  const freshFeed = await freshFeedRes.json();
  const freshEvent = freshFeed.events.find(e => e.eventKey === eventKey);
  assert.ok(freshEvent, "Worker feed must include the collected Pinnacle event");
  assert.equal(freshEvent.opening.homeMl, -150);
  assert.equal(freshEvent.latest.homeMl, -180);
  assert.equal(freshEvent.closing, null, "pregame feed must not invent a closing line");
  assert.equal(freshEvent.capturedAt, now - 30000);

  // 3. Browser sync with the Worker URL enabled consumes the feed and adds a fresh Pinnacle row.
  const app = loadAppUi({
    fetch: async (url) => {
      const u = String(url);
      if (u.startsWith("https://worker.example/v1/sharp-feed")) {
        return { ok: true, status: 200, headers: { get: () => null }, json: async () => freshFeed, text: async () => JSON.stringify(freshFeed) };
      }
      return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}), text: async () => "" };
    }
  });
  assert.equal(await waitReady(app), true);
  const { sandbox, getEl } = app;
  const state = sandbox.window.__QUANT_STATE__;
  state.dataSettings.enableSharpFeed = true;
  state.dataSettings.sharpFeedUrl = "https://worker.example";
  state.dataSettings.enableSbr = false;
  state.dataSettings.enableEspnCore = false;

  const game = {
    id: "worker-sharp-e2e", sport: "basketball", league: "NBA",
    away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
    startTimestamp: kickoffMs, statusState: "pre", status: "Scheduled", completed: false,
    homeMl: null, awayMl: null, homeSpread: null, overUnder: null, allOdds: []
  };
  const providerUpdates = [];
  const tools = sandbox.window.AppUiOddsSync.createOddsSyncTools({
    SPORT_CONFIG: {},
    fetchEspnEventOdds: async () => [],
    fetchEspnGameSummaryWithFallback: async () => ({}),
    fetchEspnPropBets: async () => [],
    fetchJsonWithTimeout: async () => ({}),
    isGameConcluded: (g) => Boolean(g && g.completed),
    isGameLive: () => false,
    logTerminal: () => {},
    mapWithConcurrency: async (list, _n, fn) => Promise.all(list.map(fn)),
    parseEspnBoxScoreJson: () => ({}),
    parseEspnSummaryInjuriesAndLineups: () => ({ injCount: 0, lineupCount: 0 }),
    parseEspnTeamBoxStatsJson: () => {},
    settingsStore: { getDataSettings: () => state.dataSettings },
    aggregateMultiBookProviders: () => null,
    recordSummaryMetrics: async () => null,
    runWithRequestSlot: async (fn) => fn(),
    providersStore: { setProviderSyncEntry: (key, value) => providerUpdates.push({ key, value }) },
    renderProviderSyncBadge: () => {},
    sbrOdds: null,
    sharpFeed: sandbox.window.SharpFeed
  });
  await tools.enrichGamesOddsOnly([game]);
  assert.ok(app.fetchCalls.some(c => /worker\.example\/v1\/sharp-feed/.test(c.url)), "enabled Worker URL must be fetched");
  assert.ok(providerUpdates.some(u => u.key === "sharpFeed" && /1 matched · 1 fresh/.test(u.value.detail)), JSON.stringify(providerUpdates));
  assert.equal(game.sharpBenchmark.fresh, true);
  assert.equal(game.sharpBenchmark.provider, "Pinnacle");
  assert.ok(game.allOdds.some(b => b.providerName === "Pinnacle" && b.sharpSource === "sportsdata-worker"));

  const DF = sandbox.window.DataFeeds;
  DF.recordClientOddsSnapshots([game], now);
  let snap = state.pregameSnapshots[game.id];
  assert.equal(snap.sharp.openHomeMl, -150);
  assert.equal(snap.sharp.latestHomeMl, -180);
  assert.equal(snap.frozen, false);

  // 4. After kickoff the Worker feed freezes a pre-start close, and the modal shows Pinnacle CLV.
  const afterStartMs = kickoffMs + 600000;
  const closingFeedRes = await W.handleRequest(new Request("https://worker.test/v1/sharp-feed?limit=500"), env, { store, nowMs: afterStartMs });
  const closingFeed = await closingFeedRes.json();
  const closingEvent = closingFeed.events.find(e => e.eventKey === eventKey);
  assert.ok(closingEvent, "closing feed must keep the recent Pinnacle event");
  assert.equal(closingEvent.closing.homeMl, -180, "Worker closing line must use the last pre-start snapshot");
  assert.equal(closingEvent.closing.capturedAt, now - 30000);
  assert.ok(closingEvent.homeClvPct > 4 && closingEvent.homeClvPct < 5, `Worker CLV ${closingEvent.homeClvPct}`);

  const liveGame = { ...game, statusState: "in", status: "In Progress", completed: false };
  const sharp = sandbox.window.SharpFeed.applySharpBenchmarkToGames([liveGame], closingFeed, { nowMs: afterStartMs });
  assert.equal(sharp.matched, 1);
  assert.equal(sharp.applied, 0, "live games must not receive an executable sharp row");
  assert.equal(liveGame.sharpBenchmark.fresh, false);
  assert.equal(liveGame.sharpBenchmark.closing.homeMl, -180);

  DF.recordClientOddsSnapshots([liveGame], afterStartMs);
  snap = state.pregameSnapshots[game.id];
  assert.equal(snap.frozen, true);
  assert.equal(snap.sharp.closeHomeMl, -180);
  assert.ok(snap.sharp.clv.homeClvPct > 4 && snap.sharp.clv.homeClvPct < 5, `Browser sharp CLV ${snap.sharp.clv.homeClvPct}`);
  const summary = DF.getClientClvSummary();
  assert.equal(summary.sharpGames, 1);
  assert.ok(summary.avgAbsSharpMlMovePct > 4 && summary.avgAbsSharpMlMovePct < 5);

  state.scores = [liveGame];
  state.props = []; state.betBetterProps = []; state.betBetterPredictions = []; state.betBetterRankings = [];
  state.standings = []; state.futures = [];
  state.activeTab = "markets";
  sandbox.window.renderAll();
  dispatch(getEl("marketsTableBody"), "click", {
    target: { closest: (sel) => (sel === ".btn-game-info" ? { dataset: { infoGameId: game.id } } : null) },
    stopPropagation() {}
  });
  const modalHtml = getEl("oddsModalBody").innerHTML;
  assert.match(modalHtml, /Sharp CLV Record \(Pinnacle · [^)]+ · FROZEN CLOSE\)/);
  assert.match(modalHtml, /Home CLV \+4\.\d+%/);
  assert.match(modalHtml, /\+160 \/ -180/);

  // 5. Build CLV rows from the closing feed plus the chosen side, score them,
  // and show the sharp CLV sample progress in the calibration report box.
  const clvRows = sandbox.window.SharpFeed.buildSharpClvRows(closingFeed.events, [{ ...liveGame, mlRecSide: "HOME" }]);
  assert.equal(clvRows.length, 1);
  assert.equal(clvRows[0].stage, undefined);
  assert.equal(clvRows[0].side, "home");
  const sample = SCE.evaluateSharpClv(clvRows);
  assert.equal(sample.n, 1);
  assert.equal(sample.targetGames, 7500);
  assert.ok(sample.meanPct > 4.4 && sample.meanPct < 4.7, `sharp CLV sample mean ${sample.meanPct}`);
  state.sharpClvSample = sample;
  sandbox.window.AppUiResearch.renderReport({
    generatedAt: "2026-12-21",
    dataset: { games: 834, pairedGames: 500, soccerGames: 234 },
    defaults: {}, baseline: {}, separateBacktests: {}, soccerThreeWayRps: {}, bankrollMonteCarlo: {},
    evidence: { status: "NO PROVEN EDGE", proven: false, pairedGames: 500, minGames: 500, reasons: ["sample gate"] }
  });
  const reportHtml = getEl("calibrationReportBox").innerHTML;
  assert.match(reportHtml, /SHARP CLV SAMPLE/);
  assert.match(reportHtml, /n 1\/7500 games/);
  assert.match(reportHtml, /SAMPLE_INCOMPLETE/);
});
