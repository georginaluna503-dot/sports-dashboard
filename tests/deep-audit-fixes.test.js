"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const SU = require("../stats-utils.js");
const { dispatch, settle, waitReady, loadAppUi, gameFixture, propFixture } = require("./app-ui-harness.js");

const now = () => Date.now();

async function ready(options = {}) {
  const app = loadAppUi(options);
  assert.equal(await waitReady(app), true);
  return app;
}

describe("Deep audit fixes", () => {
  it("logs a prop from the + Log button without also opening the prop modal", async () => {
    const app = await ready();
    const { sandbox, getEl } = app;
    const state = sandbox.__QUANT_STATE__;
    state.viewMode = "pro";
    state.betLedger = [];
    state.props = [propFixture({ id: "prop-1", gameId: "g-1", overOdds: -110, underOdds: null, sourceQuoteAt: now() - 20000 })];
    getEl("propModal").classList.add("hidden");

    const logBtn = { dataset: { logPropId: "prop-1" } };
    const propRow = { dataset: { propId: "prop-1" } };
    const event = {
      target: {
        closest: (sel) => {
          if (sel === ".btn-log-prop") return logBtn;
          if (sel === ".prop-row") return propRow;
          return null;
        }
      },
      stopPropagation() {}
    };
    dispatch(getEl("propsTableBody"), "click", event);
    await settle(10);

    assert.equal(state.betLedger.length, 1, "the + Log click must write exactly one ledger row");
    assert.equal(state.betLedger[0].type, "PROP");
    assert.match(getEl("propModalTitle").textContent, /^$/, "the + Log click must not open the prop modal");
    assert.equal(getEl("propModal").classList.contains("hidden"), true);
  });

  it("uses quoteTs for PrizePicks ledger timestamps and maps resolved ESPN games for auto-grading", async () => {
    const app = await ready();
    const { sandbox, getEl } = app;
    const state = sandbox.__QUANT_STATE__;
    const QE = sandbox.QuantEngine;
    state.viewMode = "pro";
    state.betLedger = [];
    const quoteTs = now() - 20000;
    state.props = [propFixture({
      id: "pp-ts", gameId: "ppgame:123", resolvedGameId: "g-espn", espnEventId: "espn-9",
      overOdds: -110, underOdds: null, sourceQuoteAt: undefined, quoteTs, sportsbook: "PrizePicks", source: "PrizePicks"
    })];

    const logBtn = { dataset: { logPropId: "pp-ts" } };
    dispatch(getEl("propsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-log-prop" ? logBtn : null) },
      stopPropagation() {}
    });
    assert.equal(state.betLedger.length, 1);
    const entry = state.betLedger[0];
    assert.equal(entry.sourceQuoteAt, quoteTs, "PrizePicks quoteTs must become sourceQuoteAt");
    assert.equal(entry.gameId, "g-espn");
    assert.equal(entry.espnEventId, "espn-9");

    const pk = QE.canonicalPlayerKey("Jayson Tatum");
    const mkt = QE.canonicalPropMarketKey ? QE.canonicalPropMarketKey("Points") : QE.normalizePlayerStatKey("Points");
    QE.ratingStore.playerStats.set(`basketball|${pk}`, {
      stats: { [mkt]: { keyedVals: { "espn-9": 30 } } }
    });
    state.scores = [gameFixture({
      id: "g-espn", espnEventId: "espn-9", sport: "basketball", league: "NBA",
      completed: true, status: "Final", statusState: "post", homeScore: 110, awayScore: 100
    })];
    dispatch(getEl("btnAutoGradeLedger"), "click", {});
    const graded = state.betLedger.find(b => b.id === entry.id);
    assert.equal(graded.status, "WIN", "PP prop must auto-grade through the resolved ESPN event id");
    assert.equal(graded.actualValue, 30);
  });

  it("clears simple-view prop cards when filters leave zero rows", async () => {
    const app = await ready();
    const { sandbox, getEl } = app;
    const state = sandbox.__QUANT_STATE__;
    state.viewMode = "simple";
    state.activeTab = "props";
    state.sportCat = "all";
    state.leagueFilter = "ALL";
    state.filters.propBook = "ALL";
    state.filters.propMarket = "ALL";
    state.filters.propSignal = "ALL";
    state.filters.propSearch = "";
    state.props = [propFixture({ id: "p-visible" })];
    sandbox.renderAll();
    assert.match(getEl("simplePicksPanel").innerHTML, /Jayson Tatum/);

    state.filters.propSearch = "no-such-player-xyz";
    sandbox.renderAll();
    assert.deepEqual(state._lastFilteredProps, [], "empty filter result must replace the old filtered list");
    assert.doesNotMatch(getEl("simplePicksPanel").innerHTML, /Jayson Tatum/);
    assert.match(getEl("simplePicksPanel").innerHTML, /No player props match this view yet/);
  });

  it("keeps concluded imported/archive games across a scoreboard refresh", async () => {
    const app = await ready();
    const { sandbox } = app;
    const DFmod = sandbox.window.DataFeeds;
    const store = {
      scores: [
        { id: "imported-done", sport: "basketball", league: "NBA", espnLeague: "nba", home: "BOS", away: "LAL", statusState: "post", completed: true, source: "ESPN Imported", startTimestamp: now() - 86400000 },
        { id: "nba-stale", sport: "basketball", league: "NBA", espnLeague: "nba", home: "BOS", away: "LAL", statusState: "pre", completed: false, startTimestamp: now() + 3600000 }
      ],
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
      fetchEspnScoreboardWithFallback: async () => ({ league: "nba" }),
      fetchJsonWithTimeout: async () => ({ league: "nba" }),
      isGameConcluded: (g) => g.completed === true || g.statusState === "post",
      logTerminal: () => {},
      mapWithConcurrency: async (items, _n, fn) => { for (const it of items) await fn(it); },
      parseEspnGolfTournaments: () => [],
      parseEspnScoreboard: () => [{ id: "nba-fresh", sport: "basketball", league: "NBA", espnLeague: "nba", home: "BOS", away: "LAL", statusState: "pre", completed: false, startTimestamp: now() + 3600000 }],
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
    assert.ok(ids.includes("nba-fresh"));
    assert.ok(ids.includes("imported-done"), "concluded imported row must survive refresh");
    assert.equal(ids.includes("nba-stale"), false, "stale non-concluded NBA row is still replaced");
  });

  it("escapes feed totals in live, calendar and odds modal HTML", async () => {
    const app = await ready();
    const { sandbox, getEl } = app;
    const state = sandbox.__QUANT_STATE__;
    state.viewMode = "pro";
    const payload = '<img src=x onerror="window.__xss=1">';
    const liveGame = gameFixture({
      id: "xss-live", overUnder: payload, homeSpread: payload, allOdds: [], statusState: "in", isLive: true, completed: false,
      startTimestamp: now() - 600000, status: "Q1 5:00"
    });
    const soonGame = gameFixture({
      id: "xss-soon", overUnder: payload, homeSpread: payload, allOdds: [], statusState: "pre", completed: false,
      startTimestamp: now() + 1800000
    });
    state.scores = [liveGame, soonGame];
    state.activeTab = "live";
    sandbox.renderAll();
    const liveHtml = getEl("liveScoresTableBody").innerHTML + getEl("playingSoonTableBody").innerHTML;
    assert.doesNotMatch(liveHtml, /<img src=x/i, "live/soon tables must escape overUnder");
    assert.ok(liveHtml.includes("&lt;img src=x"), "escaped total text should render");

    state.activeTab = "calendar";
    sandbox.renderAll();
    const calHtml = getEl("calendarGridContainer").innerHTML;
    assert.doesNotMatch(calHtml, /<img src=x/i, "calendar cards must escape totals and spreads");
    assert.ok(calHtml.includes("&lt;img src=x"));

    state.scores = [liveGame];
    sandbox.AppUI.openOddsModal("xss-live");
    const modalHtml = getEl("oddsModalBody").innerHTML;
    assert.doesNotMatch(modalHtml, /<img src=x/i, "odds modal must escape book totals");
    assert.ok(modalHtml.includes("&lt;img src=x"));
  });

  it("sanitizes imported games and clamps/whitelists backup settings without prototype pollution", async () => {
    const app = await ready();
    const { sandbox, getEl } = app;
    const state = sandbox.__QUANT_STATE__;
    assert.equal(typeof sandbox.AppUiActions.createActionTools, "function");
    let stored = [];
    const actions = sandbox.AppUiActions.createActionTools({
      applyDashboardLanguage: () => {},
      scoresStore: { getScores: () => stored, setScores: (v) => { stored = v; } },
      state
    });
    const maliciousGame = JSON.parse('{"id":"evil","sport":"basketball","league":"NBA","away":"A","home":"B","overUnder":{"x":1},"homeMl":"-150","__proto__":{"polluted":"yes"}}');
    actions.mergeImportedGamesIntoScores([maliciousGame, { id: "plain", sport: "basketball", league: "NBA", away: "A", home: "B" }]);
    const clean = stored.find(g => g.id === "evil");
    const plain = stored.find(g => g.id === "plain");
    assert.ok(clean && plain);
    assert.equal(clean.overUnder, null, "object-valued total must be coerced to null");
    assert.equal(clean.homeMl, -150);
    assert.equal(Object.prototype.hasOwnProperty.call(clean, "__proto__"), false);
    assert.equal(clean.polluted, undefined);
    assert.equal(Object.getPrototypeOf(clean), Object.getPrototypeOf(plain), "imported game prototype must stay plain");

    state.dataSettings.sbrProxyToken = "keep-me";
    const input = getEl("backupFileInput");
    input.files = [{
      name: "malicious.json",
      text: async () => '{"dataSettings":{"autoRefreshSec":99999,"cacheTtlMin":0,"sbrProxyToken":"hacked","__proto__":{"polluted":"yes"}},"settings":{"kellyMult":5,"__proto__":{"polluted":"yes"}},"scores":[{"id":"evil-backup","sport":"basketball","league":"NBA","away":"A","home":"B","overUnder":"<img src=x onerror=1>","__proto__":{"polluted":"yes"}}]}'
    }];
    dispatch(input, "change", { target: input });
    await settle(30);
    assert.equal(state.dataSettings.autoRefreshSec, 600, "out-of-range refresh interval clamps to the max");
    assert.equal(state.dataSettings.cacheTtlMin, 1, "out-of-range cache TTL clamps to the min");
    assert.equal(state.dataSettings.sbrProxyToken, "keep-me", "backup must not overwrite the proxy token");
    assert.equal(state.settings.kellyMult, 1, "out-of-range Kelly multiplier clamps to the max");
    assert.equal(state.settings.polluted, undefined);
    assert.equal(state.dataSettings.polluted, undefined);
    assert.equal(Object.getPrototypeOf(state.settings), Object.getPrototypeOf(state.filters), "backup must not swap settings prototypes");
    assert.equal(Object.getPrototypeOf(state.dataSettings), Object.getPrototypeOf(state.filters), "backup must not swap dataSettings prototypes");
    const imported = state.scores.find(g => g.id === "evil-backup");
    assert.ok(imported);
    assert.equal(imported.overUnder, null);
  });

  it("sorts drawdown by outcome time in both the risk gate and risk view", async () => {
    const app = await ready();
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    const win = { id: "win", status: "WIN", pnlUnits: 10, outcomeAvailableAt: 2000, createdAt: "2026-01-01T00:00:02Z" };
    const loss = { id: "loss", status: "LOSS", pnlUnits: -10, outcomeAvailableAt: 1000, createdAt: "2026-01-01T00:00:01Z" };
    state.betLedger = [win, loss];
    const viewA = sandbox.RendererCore.getPortfolioRiskView();
    state.betLedger = [loss, win];
    const viewB = sandbox.RendererCore.getPortfolioRiskView();
    assert.equal(viewA.drawdown.maxPct, 10);
    assert.equal(viewB.drawdown.maxPct, 10, "array order must not change max drawdown");
    assert.equal(viewA.drawdown.currentPct, viewB.drawdown.currentPct);

    const ts = now() - 1000;
    const entry = {
      type: "PROP", sport: "basketball", league: "NBA", gameId: "g1", player: "P", market: "Points", line: 20.5,
      odds: -110, stakeUnits: 1, modelProb: 0.58, evPct: 4.2, sourceQuoteAt: ts, sportsbook: "DraftKings"
    };
    const gateA = sandbox.LedgerRiskGate.evaluateLedgerEntryRisk(entry, [win, loss], { nowMs: now() });
    const gateB = sandbox.LedgerRiskGate.evaluateLedgerEntryRisk(entry, [loss, win], { nowMs: now() });
    assert.equal(gateA.metrics.maxDrawdownPct, 10);
    assert.equal(gateB.metrics.maxDrawdownPct, 10, "array order must not change risk-gate drawdown");
    assert.equal(gateA.metrics.currentDrawdownPct, 0);
    assert.equal(gateB.metrics.currentDrawdownPct, 0);
  });

  it("keeps pairedDiffCi ci95 aligned with the t-based low/high interval", () => {
    const res = SU.pairedDiffCi([0.2, 0.1, 0.0, 0.15, 0.05]);
    assert.equal(res.n, 5);
    assert.deepEqual(res.ci95, [res.low, res.high]);
    assert.ok(res.low < res.mean - SU.Z95 * res.se - 1e-6, "small samples use the wider t critical value");
  });

  it("hardens the forward log render, freeze params and capture validation", async () => {
    const app = await ready();
    const { sandbox, getEl } = app;
    const state = sandbox.__QUANT_STATE__;
    const FT = sandbox.ForwardTest;

    const params = FT.freezeParams({ bbWeight: 0.25, minEdge: 2, kellyMult: 0.25, engineVersion: "1", sportsbook: "DraftKings", mcTrials: 800 });
    assert.equal(params.sportsbook, "DraftKings");
    assert.equal(params.mcTrials, 800);
    const nested = FT.freezeParams({ settings: { bbWeight: 0.25 }, filters: { sportsbook: "ESPN BET" }, dataSettings: { mcTrials: 600 } });
    assert.equal(nested.sportsbook, "ESPN BET");
    assert.equal(nested.mcTrials, 600);

    state.filters.sportsbook = "PRIMARY";
    state.dataSettings.mcTrials = 500;
    const current = sandbox.AppUiResearch.currentFreezeParams(state, FT);
    assert.equal(current.sportsbook, "PRIMARY");
    assert.equal(current.mcTrials, 500);

    state.forwardLog = {
      schema: "sports-forward-freeze-v1",
      paramsFrozen: params,
      paramsHash: FT.hashParams(params),
      records: [{ eventId: "bad-time", matchup: "A @ B", predictionAt: "not-a-time", kickoffAt: "also-bad", modelProbability: 0.5, marketProbability: 0.5 }],
      hashChain: null
    };
    sandbox.AppUiResearch.renderForwardBox();
    const html = getEl("intelForwardBox").innerHTML;
    assert.match(html, /invalid time/);
    assert.doesNotMatch(html, /Invalid time value/);

    const ts = now();
    state.forwardLog = null;
    const cur = sandbox.AppUiResearch.currentFreezeParams(state, FT);
    const log = FT.createLog({ params: cur, now: ts });
    log.paramsFrozen.bbWeight = 0.99;
    assert.equal(FT.verifyLog(log).chainValid, true);
    assert.equal(FT.verifyLog(log).valid, false);
    state.forwardLog = log;
    state._lastEvaluatedMarkets = [{
      id: "fwd-tampered", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
      startTimestamp: ts + 3600000, statusState: "pre", completed: false,
      mlHomeProb: 0.62, nvHome: 0.55, effHomeMl: -150, effAwayMl: 130,
      sourceQuoteAt: ts - 1000, bookName: "ESPN BET"
    }];
    assert.equal(sandbox.AppUiResearch.capture(ts), 0, "a log with invalid frozen params must reject captures");
    assert.equal(state.forwardLog.records.length, 0);
  });

  it("prices allowed single-sided BetBetter props and isolates book counts per game", async () => {
    const app = await ready();
    const { sandbox } = app;
    const QE = sandbox.QuantEngine;
    const fresh = now() - 1000;
    const base = {
      player: "Single Side", team: "BOS", sport: "basketball", league: "NBA", market: "Points", line: 24.5,
      quoteTs: fresh, allowedWagerTypes: "under_or_over", sportsbook: "BetBetter", source: "BetBetter", importedBb: true
    };
    const [under] = QE.buildEvaluatedProps([{ ...base, id: "bb-under", overOdds: null, underOdds: -110, bbSignal: "UNDER", bbWinProb: 0.62 }]);
    assert.equal(under.sideLean, "UNDER");
    assert.notEqual(under.playRec, "NO PRICE");
    assert.ok(under.evPct > 0);
    assert.ok(under.propKelly > 0);
    assert.ok(under.breakEvenProb > 0.51 && under.breakEvenProb < 0.54);

    const [over] = QE.buildEvaluatedProps([{ ...base, id: "bb-over", player: "Single Side Over", overOdds: -110, underOdds: null, bbSignal: "OVER", bbWinProb: 0.62 }]);
    assert.equal(over.sideLean, "OVER");
    assert.notEqual(over.playRec, "NO PRICE");
    assert.ok(over.evPct > 0);

    const lineBase = { player: "Cross Game Player", sport: "basketball", league: "NBA", market: "Points", line: 20.5, overOdds: -110, underOdds: -110, quoteTs: fresh };
    const rows = QE.buildEvaluatedProps([
      { ...lineBase, id: "g1-pp", gameId: "g1", matchup: "A @ B", sportsbook: "PrizePicks" },
      { ...lineBase, id: "g2-dk", gameId: "g2", matchup: "C @ D", sportsbook: "DraftKings" },
      { ...lineBase, id: "g2-fd", gameId: "g2", matchup: "C @ D", sportsbook: "FanDuel" }
    ]);
    assert.equal(rows.find(r => r.id === "g1-pp").propBookCount, 1, "same player/line in another game must not count as a second book");
    assert.equal(rows.find(r => r.id === "g1-pp").evQuality, "WEAK_SINGLE_BOOK");
    assert.equal(rows.find(r => r.id === "g2-dk").propBookCount, 2);
    assert.equal(rows.find(r => r.id === "g2-dk").evQuality, "OK");
  });

  it("blocks future simple-view quotes", async () => {
    const app = await ready();
    const { sandbox, getEl } = app;
    const state = sandbox.__QUANT_STATE__;
    state.viewMode = "simple";
    state.activeTab = "props";
    state.sportCat = "all";
    state.leagueFilter = "ALL";
    state.filters.propBook = "ALL";
    state.filters.propMarket = "ALL";
    state.filters.propSignal = "ALL";
    state.filters.propSearch = "";
    const futureProp = propFixture({
      id: "future", player: "Future Quote", missingModelData: false, weakEv: false, signal: "OVER", propKelly: 1,
      quoteAgeMin: null, sourceQuoteAt: now() + 10 * 60000, quoteTs: undefined
    });
    state.props = [futureProp];
    sandbox.renderAll();
    const cardHtml = getEl("simplePicksPanel").innerHTML;
    assert.match(cardHtml, /FUTURE QUOTE/);
    assert.match(cardHtml, /data-simple-log-prop="future"[^>]*disabled/);
  });
});
