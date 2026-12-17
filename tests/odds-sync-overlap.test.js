"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createOddsSyncTools } = require("../app-ui-odds-sync.js");

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

function makeContext(overrides = {}) {
  const warnings = [];
  const ctx = {
    SPORT_CONFIG: {},
    fetchEspnEventOdds: async () => [],
    fetchEspnPropBets: async () => [],
    fetchEspnGameSummaryWithFallback: async () => ({}),
    fetchJsonWithTimeout: async () => { throw new Error("fallback fetch not expected"); },
    isGameConcluded: () => false,
    isGameLive: () => false,
    logTerminal: (tag, msg) => { if (tag === "WARN") warnings.push(String(msg)); },
    mapWithConcurrency: async (items, concurrency, fn) => {
      const out = new Array(items.length);
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (cursor < items.length) {
          const idx = cursor++;
          out[idx] = await fn(items[idx], idx);
        }
      }));
      return out;
    },
    parseEspnBoxScoreJson: () => 1,
    parseEspnTeamBoxStatsJson: () => 1,
    parseEspnSummaryInjuriesAndLineups: () => ({ injCount: 0, lineupCount: 0 }),
    settingsStore: { getDataSettings: () => ({ enableEspnCore: true }) },
    recordSummaryMetrics: async () => null,
    ...overrides
  };
  return { ctx, warnings };
}

test("odds enrichment overlaps each game summary fetch with event odds and waits for both", async () => {
  const events = [];
  let releaseOdds, releaseSummary;
  const oddsGate = new Promise(resolve => { releaseOdds = resolve; });
  const summaryGate = new Promise(resolve => { releaseSummary = resolve; });
  let seenPool = 0;
  const prop = { id: "p1", player: "A", market: "Points", line: 20, sportsbook: "ESPN BET" };
  const { ctx } = makeContext({
    mapWithConcurrency: async (items, concurrency, fn) => {
      seenPool = concurrency;
      const out = new Array(items.length);
      let cursor = 0;
      await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
        while (cursor < items.length) {
          const idx = cursor++;
          out[idx] = await fn(items[idx], idx);
        }
      }));
      return out;
    },
    fetchEspnGameSummaryWithFallback: async (g, cfg, timeoutMs) => {
      events.push("summary-start");
      assert.equal(timeoutMs, 1000);
      await summaryGate;
      events.push("summary-end");
      return { header: { id: g.id } };
    },
    fetchEspnEventOdds: async () => {
      events.push("odds-start");
      await oddsGate;
      events.push("odds-end");
      return [{ providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5, overUnder: 224.5 }];
    },
    fetchEspnPropBets: async (g, cfg, pids) => {
      events.push("props-start");
      assert.deepEqual(pids, ["58"]);
      return [prop];
    }
  });
  const tools = createOddsSyncTools(ctx);
  const game = {
    id: "g1", espnEventId: "g1", sport: "basketball", league: "NBA",
    away: "LAL", home: "BOS", homeMl: -140, awayMl: 120, homeSpread: -4, overUnder: 223
  };

  const pending = tools.enrichGamesWithOddsAndProps([game], 1000, 3);
  await delay(15);
  assert.ok(events.includes("summary-start"), "summary fetch must start while odds are pending");
  assert.ok(events.includes("odds-start"));
  assert.ok(!events.includes("odds-end") && !events.includes("summary-end"));
  assert.ok(events.indexOf("summary-start") < events.indexOf("odds-start"), "summary request must start before the odds request blocks");

  releaseOdds();
  await delay(15);
  assert.ok(events.includes("props-start"), "prop bets must start after event odds resolve");
  assert.ok(events.indexOf("odds-end") < events.indexOf("props-start"));
  let settled = false;
  pending.then(() => { settled = true; });
  await delay(15);
  assert.equal(settled, false, "game enrichment must wait for the summary fetch before it completes");

  releaseSummary();
  const props = await pending;
  assert.deepEqual(props.map(p => p.id), ["p1"]);
  assert.equal(seenPool, 3, "odds pool must use the maxConcurrency value passed by refresh");
  assert.equal(game.allOdds.length, 1);
  assert.equal(game.homeMl, -150);
  assert.ok(events.indexOf("summary-start") < events.indexOf("odds-end"), "summary fetch must overlap the event odds fetch");
  assert.ok(events.indexOf("props-start") < events.indexOf("summary-end"), "prop fetch must start while the summary fetch is still pending");
});

test("games with no event odds skip fallback prop provider requests and still load the summary", async () => {
  const events = [];
  const { ctx } = makeContext({
    fetchEspnGameSummaryWithFallback: async () => { events.push("summary"); return {}; },
    fetchEspnEventOdds: async () => { events.push("odds"); return []; },
    fetchEspnPropBets: async () => { events.push("props"); return [{ id: "should-not-load" }]; }
  });
  const tools = createOddsSyncTools(ctx);
  const game = { id: "g_no_odds", sport: "basketball", league: "NBA", away: "LAL", home: "BOS" };
  const props = await tools.enrichGamesWithOddsAndProps([game], 1000, 2);
  assert.deepEqual(props, []);
  assert.ok(events.includes("summary"), "summary must still load when odds are absent");
  assert.ok(!events.includes("props"), "prop providers must not be queried without discovered event odds");
  assert.equal(game.allOdds, undefined);
});

test("event odds failure still tries fallback prop providers", async () => {
  const seenPids = [];
  const prop = { id: "p_fallback", player: "C", market: "Assists", line: 5, sportsbook: "DraftKings" };
  const { ctx } = makeContext({
    fetchEspnGameSummaryWithFallback: async () => ({}),
    fetchEspnEventOdds: async (g, cfg, options) => {
      if (options?.onMeta) options.onMeta({ rawCount: 0, parsedCount: 0, failed: true });
      return [];
    },
    fetchEspnPropBets: async (g, cfg, pids) => { seenPids.push(...pids); return [prop]; }
  });
  const tools = createOddsSyncTools(ctx);
  const game = { id: "g_odds_fail", sport: "basketball", league: "NBA", away: "LAL", home: "BOS" };
  const props = await tools.enrichGamesWithOddsAndProps([game], 1000, 2);
  assert.deepEqual(seenPids, ["100", "58", "41"], "odds network failure must keep the old fallback prop lookup");
  assert.deepEqual(props.map(p => p.id), ["p_fallback"]);
});

test("summary fetch failure logs a warning and keeps event odds and prop rows", async () => {
  const events = [];
  const prop = { id: "p2", player: "B", market: "Rebounds", line: 7, sportsbook: "ESPN BET" };
  const { ctx, warnings } = makeContext({
    fetchEspnGameSummaryWithFallback: () => { throw new Error("summary offline"); },
    fetchEspnEventOdds: async () => [{ providerId: "41", providerName: "DraftKings", homeMl: -120, awayMl: 100, spread: -2, overUnder: 210 }],
    fetchEspnPropBets: async () => [prop]
  });
  const tools = createOddsSyncTools(ctx);
  const game = { id: "g2", sport: "basketball", league: "NBA", away: "MIA", home: "NYK" };
  const props = await tools.enrichGamesWithOddsAndProps([game], 1000, 2);
  assert.deepEqual(props.map(p => p.id), ["p2"]);
  assert.equal(game.allOdds.length, 1);
  assert.equal(game.allOdds[0].providerName, "DraftKings");
  assert.ok(warnings.some(w => w.includes("Box Score g2 skipped") && w.includes("summary offline")));
});
