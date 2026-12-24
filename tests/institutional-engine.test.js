"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const SU = require("../stats-utils.js");
if (!globalThis.StatsUtils) globalThis.StatsUtils = SU;
const QE = require("../quant-engine.js");
const IE = require("../institutional-engine.js");
const MI = require("../market-integrity.js");
const MG = require("../model-governance.js");
const FT = require("../forward-test.js");
const BH = require("../backtest-harness.js");
const EHO = require("../espn-historical-odds.js");
const LC = require("../ledger-controller.js");
const { createKellyOptimizer } = require("../kelly-optimizer.js");
const { loadAppUi } = require("./app-ui-harness.js");

const baseSettings = { bbWeight: 0.25, kellyMult: 0.25, minEdge: 2 };
const baseDataSettings = { mcTrials: 250, minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60 };

function liveState(overrides = {}) {
  return {
    scores: [], props: [], betLedger: [], standings: [], pregameSnapshots: {},
    settings: { ...baseSettings }, dataSettings: { ...baseDataSettings },
    filters: { sportsbook: "PRIMARY" }, teamHistory: {}, leagueStats: {},
    betBetterPredictions: [], betBetterRankings: [], lastUpdated: 0,
    ...overrides
  };
}

function liveGame(id, overrides = {}) {
  const ts = Date.now() - 30000;
  return {
    id, sport: "basketball", league: "NBA", away: "LAL", awayFull: "Los Angeles Lakers",
    home: "BOS", homeFull: "Boston Celtics", startTimestamp: Date.now() + 3600000,
    status: "Scheduled", completed: false, homeMl: -190, awayMl: 160,
    homeSpread: -4.5, overUnder: 225.5, hasRealMl: true, oddsUpdatedAt: ts,
    allOdds: [
      { providerName: "DraftKings", homeMl: -190, awayMl: 160, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110, sourceQuoteAt: ts },
      { providerName: "ESPN BET", homeMl: -200, awayMl: 170, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -112, sourceQuoteAt: ts }
    ],
    ...overrides
  };
}

test("institutional facade loads in Node and the wired browser app", () => {
  assert.equal(IE.version, "1.0.0-institutional");
  assert.equal(QE.InstitutionalEngine, IE);
  for (const key of ["portfolioKelly", "observedConsensus", "shadowChallenge", "forwardAudit", "bundleVerification"]) {
    assert.equal(IE.capabilities[key], true, `${key} must be available`);
  }
  const harness = loadAppUi();
  const win = harness.sandbox.window;
  assert.equal(win.InstitutionalEngine, win.QuantEngine.InstitutionalEngine);
  assert.equal(win.InstitutionalEngine.version, "1.0.0-institutional");
  assert.equal(typeof win.InstitutionalEngine.assessPortfolio, "function");
});

test("evaluateMarket rejects malformed quotes and returns verified consensus and executable lines", () => {
  const now = 1800000000000;
  const mk = (bookId, odds) => ({ bookId, marketKey: "g1|ML|FULL|2WAY", sourceQuoteAt: now - 1000, odds });
  const valid = IE.evaluateMarket([mk("A", [-110, -110]), mk("B", [-105, -115])], { now, maxAgeMs: 120000 });
  assert.equal(valid.available, true);
  assert.equal(valid.validQuoteCount, 2);
  assert.equal(valid.consensus.verifiedObserved, true);
  assert.equal(valid.consensus.bookCount, 2);
  assert.equal(valid.executable.home.bookId, "B");
  assert.equal(valid.executable.away.bookId, "A");
  assert.equal(valid.coherence.isCoherent, true);

  for (const badOdds of [[-110], [-110, null], [-10000, -10000]]) {
    const res = IE.evaluateMarket([mk("Bad", badOdds)], { now, maxAgeMs: 120000 });
    assert.equal(res.consensus, null, `${JSON.stringify(badOdds)} must not form consensus`);
    assert.equal(res.executable.home, null, `${JSON.stringify(badOdds)} must not produce a HOME line`);
    assert.equal(res.executable.away, null, `${JSON.stringify(badOdds)} must not produce an AWAY line`);
  }
  const mixed = IE.evaluateMarket([mk("A", [-120, 100]), mk("B", [-105, null])], { now });
  assert.equal(mixed.consensus, null);
  assert.equal(MI.validateMarketCoherence([{ odds: [-120, 100] }, { odds: [-105, null] }]).isCoherent, false);

  const game = {
    id: "g_market", sport: "basketball",
    allOdds: [
      { providerName: "Book A", homeMl: -130, awayMl: 110, sourceQuoteAt: now - 2000 },
      { providerName: "Book B", homeMl: -120, awayMl: 100, sourceQuoteAt: now - 2000 }
    ]
  };
  const fromGame = IE.evaluateMarket(game, { now, maxAgeMs: 120000 });
  assert.equal(fromGame.consensus.bookCount, 2);
  assert.equal(fromGame.expectedOutcomes, 2);

  const underround = IE.evaluateMarket([mk("A", [102, 102]), mk("B", [102, 102])], { now, minHold: 0.02 });
  assert.ok(underround.executable.home, "minHold must relax the executable-line threshold");
  assert.ok(underround.consensus, "valid underround inside minHold tolerance must form consensus");

  const mixedKeys = IE.evaluateMarket([
    { ...mk("A", [-110, -110]), marketKey: "g1|ML|FULL|2WAY" },
    { ...mk("B", [-105, -115]), marketKey: "g1|SPREAD|FULL|2WAY" }
  ], { now });
  assert.equal(mixedKeys.coherence.isCoherent, false);
  assert.equal(mixedKeys.consensus, null);
  assert.equal(mixedKeys.executable.home, null);
  assert.equal(mixedKeys.executable.away, null);

  const empty = IE.evaluateMarket([], { now });
  assert.equal(empty.coherence.isCoherent, false);
  assert.equal(empty.consensus, null);
  assert.equal(empty.executable.home, null);

  const gameTsOnly = {
    id: "g_ts", sport: "basketball", oddsUpdatedAt: now - 2000,
    allOdds: [
      { providerName: "Book A", homeMl: -130, awayMl: 110 },
      { providerName: "Book B", homeMl: -120, awayMl: 100 }
    ]
  };
  const fromTs = IE.evaluateMarket(gameTsOnly, { now, maxAgeMs: 120000 });
  assert.equal(fromTs.consensus.bookCount, 2, "game oddsUpdatedAt must timestamp book quotes");
  assert.ok(fromTs.executable.home);
});

test("assessPortfolio applies ledger open exposure and same-game caps", () => {
  const state = liveState({
    betLedger: [{ id: "open-g1", status: "OPEN", sport: "basketball", gameId: "g1", stakeUnits: 10 }]
  });
  QE.configure({ getState: () => state });
  const bet = {
    id: "new-g1", sport: "basketball", gameId: "g1", ev: 0.08, prob: 0.6,
    odds: 110, quoteAgeMin: 1, sizingEligible: true
  };
  const res = IE.assessPortfolio([bet], { useLedgerFeedback: false });
  assert.equal(res.available, true);
  assert.equal(res.allocations.length, 1);
  assert.equal(res.openExposurePct, 10);
  assert.equal(res.meta.openGameExposurePct.g1, 10);
  assert.ok(res.allocations[0].portfolioKellyPct <= 2.0001,
    `same-game cap after 10u open must leave <=2%, got ${res.allocations[0].portfolioKellyPct}`);
  assert.ok(res.allocations[0].portfolioKellyPct + 10 <= 12.0001);

  const otherGame = IE.assessPortfolio([{ ...bet, id: "new-other", gameId: "g2" }], { useLedgerFeedback: false });
  assert.ok(otherGame.allocations[0].portfolioKellyPct > res.allocations[0].portfolioKellyPct,
    "open exposure in g1 must not cap a g2 bet");

  const explicit = IE.assessPortfolio([bet], {
    useLedgerFeedback: false,
    openPositions: [{ stakeUnits: 24.5, gameId: "prior" }]
  });
  assert.equal(explicit.effectiveMaxGrossExposurePct, 0.5);
  assert.ok(explicit.allocations[0].portfolioKellyPct <= 0.5);

  const halted = IE.assessPortfolio([bet], {
    useLedgerFeedback: false,
    openPositions: [{ stakeUnits: 30, gameId: "prior" }]
  });
  assert.equal(halted.halted, true);
  assert.equal(halted.allocations[0].portfolioKellyPct, 0);
});

test("direct optimizer keeps per-game cap when open positions use percentage fields", () => {
  const optimizer = createKellyOptimizer({
    projectCorrelationToPSD: (matrix) => ({ matrix, projected: false, minEigBefore: 1 }),
    projectCappedSimplex: (values, indices, caps, limit, out) => {
      let total = 0;
      for (const i of indices) { out[i] = Math.max(0, Math.min(values[i], caps[i])); total += out[i]; }
      if (total > limit && total > 0) { const scale = limit / total; for (const i of indices) out[i] *= scale; }
    }
  });
  const bets = [
    { id: "a", sport: "basketball", gameId: "g1", ev: 0.08, prob: 0.6, odds: 110, quoteAgeMin: 1, sizingEligible: true },
    { id: "b", sport: "basketball", gameId: "g1", ev: 0.07, prob: 0.6, odds: 110, quoteAgeMin: 1, sizingEligible: true }
  ];
  const res = optimizer.solvePortfolioKelly(bets, 0.25, 0.25, {
    openPositions: [{ portfolioKellyPct: 5, gameId: "g1", sport: "basketball" }]
  });
  const total = res.reduce((sum, b) => sum + b.portfolioKellyPct, 0);
  assert.ok(total > 0 && total <= 7.0001, `new g1 exposure must fit the remaining 7% cap, got ${total}`);
  assert.equal(res.qpMeta.openGameExposurePct.g1, 5);
  assert.deepEqual(optimizer.normalizeOpenPosition({ stakeUnits: 2.5 }), { stakeFraction: 0.025 });
  assert.equal(optimizer.normalizeOpenPosition({ stakeUnits: 2.5, gameId: "g1", sport: "NBA" }).gameId, "g1");
});

test("backtest restores the live QuantEngine host and emits governance rows", () => {
  const live = liveState({
    scores: [liveGame("live-g")],
    betLedger: [{ id: "live-open", status: "OPEN", sport: "basketball", gameId: "g1", stakeUnits: 30 }]
  });
  QE.configure({ getState: () => live });
  QE.ratingStore.playerStats.set("sentinel-player", { samples: { points: [1, 2, 3] } });
  QE.ratingStore.injuries.set("sentinel-injury", { statusCode: "OUT" });
  QE.ratingStore.calibration.probCal = { temp: 1.23, marker: "keep-live-calibration" };
  QE.ratingStore.situationalScales.weather = 0.91;
  const teams = ["BOS", "LAL", "MIA", "DEN", "GSW", "PHX", "MIL", "NYK"];
  const games = Array.from({ length: 10 }, (_, i) => {
    const homeWon = i % 2 === 0;
    const home = teams[i % teams.length], away = teams[(i + 3) % teams.length];
    return {
      id: `bt-${i}`, sport: "basketball", league: "NBA",
      home, away, homeTeam: home, awayTeam: away,
      homeScore: homeWon ? 112 : 96, awayScore: homeWon ? 96 : 112,
      openHomeOdds: -110, openAwayOdds: -110, closeHomeOdds: -120, closeAwayOdds: 100,
      dateMs: 1700000000000 + i * 86400000, startTimestamp: 1700000000000 + i * 86400000,
      status: "Final", completed: true, source: "ESPN"
    };
  });
  const result = BH.runMatchupBacktest(games, {
    evThreshold: -5, minGamesGate: 1, minBetsGate: 1
  });
  assert.equal(QE.getHostConfig().getState(), live, "live host state must be restored");
  assert.deepEqual(QE.ratingStore.playerStats.get("sentinel-player"), { samples: { points: [1, 2, 3] } });
  assert.deepEqual(QE.ratingStore.injuries.get("sentinel-injury"), { statusCode: "OUT" });
  assert.deepEqual(QE.ratingStore.calibration.probCal, { temp: 1.23, marker: "keep-live-calibration" });
  assert.equal(QE.ratingStore.situationalScales.weather, 0.91);
  assert.ok(Array.isArray(result.evaluatedGames) && result.evaluatedGames.length === games.length);
  const rows = MG.rowsFromBacktest(result);
  assert.equal(rows.length, result.evaluatedGames.length);
  assert.ok(rows.every(r => r.homeWon === 0 || r.homeWon === 1));
  const [halted] = QE.solvePortfolioKelly([{
    id: "post-bt", sport: "basketball", gameId: "g2", ev: 0.08, prob: 0.6, odds: 110, quoteAgeMin: 1, sizingEligible: true
  }], 0.25, 0.25);
  assert.equal(halted.portfolioKellyPct, 0, "live open exposure must still halt sizing after a backtest");
  assert.doesNotThrow(() => QE.evaluateAllMatchups([liveGame("live-after-bt")]));
});

test("Pinnacle closes fill missing market rows in the walk-forward backtest", () => {
  const baseTs = Date.now() - 6 * 86400000;
  const games = [];
  for (let i = 0; i < 4; i++) {
    games.push({
      id: `pc_${i}`, sport: "basketball", league: "NBA",
      away: "Los Angeles Lakers", awayFull: "Los Angeles Lakers",
      home: "Boston Celtics", homeFull: "Boston Celtics",
      startTimestamp: baseTs + i * 86400000, completed: true, hasRealMl: false,
      homeScore: 112 + i, awayScore: 104, source: "ESPN"
    });
  }
  const sharpEvents = games.map((g, i) => ({
    eventKey: `pinnacle:pc_${i}`, provider: "Pinnacle", sport: "basketball", league: "NBA",
    away: "Los Angeles Lakers", home: "Boston Celtics",
    startMs: g.startTimestamp,
    opening: { homeMl: -150, awayMl: 130 },
    closing: { homeMl: -170 - i * 5, awayMl: 145 + i * 5, capturedAt: g.startTimestamp - 60000 }
  }));
  const state = liveState({ scores: games, sharpFeed: { events: sharpEvents } });
  QE.configure({ getState: () => state });
  EHO.configure({ getState: () => state, log: () => {} });
  const bt = EHO.runEspnWalkForwardBacktest(games, -50);
  assert.equal(bt.evaluatedGames.length, 4);
  assert.ok(bt.evaluatedGames.every(r => r.marketHomeProb !== null && r.marketHomeProb > 0 && r.marketHomeProb < 1),
    "Pinnacle close must supply marketHomeProb when ESPN open/close is missing");
  assert.ok(bt.evaluatedGames.every(r => Number.isFinite(r.sharpHomeProb) && r.sharpHomeProb > 0 && r.sharpHomeProb < 1));
  const rows = MG.rowsFromBacktest(bt);
  assert.equal(rows.length, 4);
  assert.ok(rows.every(r => r.sharpHomeProb !== null && r.marketHomeProb !== null));
  assert.equal(bt.sharpPairedGames, 4);
  assert.ok(Array.isArray(bt.sharpPairedBrierCi95));
  assert.ok(Array.isArray(bt.sharpPairedLogLossCi95));
});

test("walk-forward model features never use the closing line as a market anchor", () => {
  const baseTs = Date.now() - 6 * 86400000;
  const makeState = (closingHome, closingAway) => {
    const games = [];
    for (let i = 0; i < 4; i++) {
      games.push({
        id: `leak_${i}`, sport: "basketball", league: "NBA",
        away: "Los Angeles Lakers", awayFull: "Los Angeles Lakers",
        home: "Boston Celtics", homeFull: "Boston Celtics",
        startTimestamp: baseTs + i * 86400000, completed: true, hasRealMl: false,
        homeScore: 112 + i, awayScore: 104, source: "ESPN"
      });
    }
    const sharpEvents = games.map((g, i) => ({
      eventKey: `pinnacle:leak_${i}`, provider: "Pinnacle", sport: "basketball", league: "NBA",
      away: "Los Angeles Lakers", home: "Boston Celtics", startMs: g.startTimestamp,
      closing: { homeMl: closingHome - i, awayMl: closingAway + i, capturedAt: g.startTimestamp - 60000 }
    }));
    return liveState({ scores: games, sharpFeed: { events: sharpEvents } });
  };
  const stateA = makeState(-200, 170);
  QE.configure({ getState: () => stateA });
  EHO.configure({ getState: () => stateA, log: () => {} });
  const a = EHO.runEspnWalkForwardBacktest(stateA.scores, -50);
  const stateB = makeState(170, -200);
  QE.configure({ getState: () => stateB });
  EHO.configure({ getState: () => stateB, log: () => {} });
  const b = EHO.runEspnWalkForwardBacktest(stateB.scores, -50);
  assert.deepEqual(a.evaluatedGames.map(r => r.modelHomeProb), b.evaluatedGames.map(r => r.modelHomeProb),
    "model probabilities must stay model-only when no pregame open quote exists, even if the Pinnacle close changes");
  assert.notDeepEqual(a.evaluatedGames.map(r => r.marketHomeProb), b.evaluatedGames.map(r => r.marketHomeProb));
  assert.ok(a.evaluatedGames.every(r => r.openMarketHomeProb === null && r.marketSource === "pinnacle-close"));
});

test("walk-forward backtest uses taken snapshot odds, real CLV, and never mutates live scales", () => {
  const baseTs = Date.now() - 10 * 86400000;
  const games = [], snaps = {};
  for (let i = 0; i < 8; i++) {
    const id = `wf_${i}`;
    games.push({
      id, sport: "basketball", league: "NBA",
      away: i % 2 === 0 ? "LAL" : "MIA", home: i % 2 === 0 ? "BOS" : "NYK",
      awayFull: i % 2 === 0 ? "Los Angeles Lakers" : "Miami Heat",
      homeFull: i % 2 === 0 ? "Boston Celtics" : "New York Knicks",
      startTimestamp: baseTs + i * 86400000, completed: true, hasRealMl: true, source: "ESPN",
      homeScore: i % 3 !== 0 ? 114 : 102, awayScore: i % 3 !== 0 ? 101 : 108,
      homeMl: 130 + (i % 3) * 10, awayMl: -150 - (i % 3) * 10,
      weather: { windMph: 22, tempF: 28, isIndoor: false }
    });
    snaps[id] = {
      openHomeMl: 145 + (i % 3) * 10, openAwayMl: -175,
      closeHomeMl: 130, closeAwayMl: -150, frozen: true
    };
  }
  const state = liveState({
    scores: games, pregameSnapshots: snaps,
    settings: { ...baseSettings, minEdge: -50 }
  });
  QE.configure({ getState: () => state });
  EHO.configure({ getState: () => state, log: () => {} });
  const sentinel = { weather: 0.91, altitude: 0.92, qbInjury: 0.93 };
  Object.assign(QE.ratingStore.situationalScales, sentinel);
  const beforeScales = { ...QE.ratingStore.situationalScales };
  const bt = EHO.runEspnWalkForwardBacktest(games, -50);
  assert.ok(bt.bets >= 4);
  assert.ok(bt.situationalCalibration.weather.bets >= 5, "fixture must exercise the old scale mutation path");
  assert.deepEqual({ ...QE.ratingStore.situationalScales }, beforeScales,
    "backtest recommendations must not overwrite live situational scales");
  assert.deepEqual({ ...QE.ratingStore.situationalScales }, sentinel);
  assert.ok(bt.clvRecords.length > 0);
  assert.ok(bt.clvRecords.some(r => r.betMl !== r.closeMl),
    "CLV records must keep the taken snapshot price separate from the close");
  for (const r of bt.clvRecords) {
    if (r.side === "HOME") {
      assert.ok([145, 155, 165].includes(r.betMl), `HOME taken price should be snapshot open, got ${r.betMl}`);
      assert.equal(r.closeMl, 130);
    } else {
      assert.equal(r.betMl, -175);
      assert.equal(r.closeMl, -150);
    }
  }
});

test("ledger auto-grade skips missing stats, defaults missing stakes, and clears recovered WAL", () => {
  const map = new Map();
  const prevStorage = global.localStorage;
  global.localStorage = {
    getItem: (k) => map.has(String(k)) ? map.get(String(k)) : null,
    setItem: (k, v) => { map.set(String(k), String(v)); },
    removeItem: (k) => { map.delete(String(k)); }
  };
  try {
    let saveOk = true;
    const makeState = (betLedger) => liveState({
      betLedger,
      scores: [{ id: "g1", completed: true, status: "Final", sport: "basketball", homeScore: 110, awayScore: 100, startTimestamp: Date.now() - 7200000 }]
    });
    let state = makeState([]);
    const ratingStore = { playerStats: new Map() };
    LC.configure({
      getState: () => state, ratingStore, isGameConcluded: (g) => Boolean(g.completed),
      impliedProb: () => null, canonicalPlayerKey: (x) => String(x), canonicalPropMarketKey: (x) => String(x),
      saveDataCache: () => saveOk, renderAll: () => {}, logTerminal: () => {}
    });

    state = makeState([{
      id: "p-null", type: "PROP", player: "No Stats", team: "BOS", sport: "basketball",
      market: "Points", line: 24.5, side: "OVER", odds: -110, stakeUnits: 1, status: "OPEN"
    }]);
    ratingStore.playerStats.clear();
    ratingStore.playerStats.set("basketball|nostats", { stats: { Points: { keyedVals: { g1: null } } } });
    assert.equal(LC.autoGradeBetLedger(), 0, "a null stat must not grade as zero");
    assert.equal(state.betLedger[0].status, "OPEN");
    assert.equal(state.betLedger[0].actualValue, undefined);

    map.clear();
    state = makeState([{
      id: "m-nostake", type: "MARKET", sport: "basketball", gameId: "g1", side: "HOME", odds: -110, status: "OPEN"
    }]);
    assert.equal(LC.autoGradeBetLedger(), 1);
    assert.equal(state.betLedger[0].status, "WIN");
    assert.equal(state.betLedger[0].pnlUnits, 0.91, "missing stake must settle as 1u");
    assert.equal(LC.listWalEntries().length, 0);

    map.clear();
    const recovered = {
      id: "wal-recovered", type: "MARKET", sport: "basketball", gameId: "g1", side: "HOME", odds: -110, stakeUnits: 1, status: "OPEN"
    };
    map.set("sports_ledger_wal_v1", JSON.stringify([{
      id: "wal-old", ts: 1, type: "bet:patch",
      payload: { id: "wal-recovered", fromStatus: "OPEN", patch: { status: "WIN", outcome: 1, pnlUnits: 0.91 } }
    }]));
    state = makeState([recovered]);
    assert.equal(LC.autoGradeBetLedger(), 0);
    assert.equal(state.betLedger[0].status, "WIN");
    assert.equal(LC.listWalEntries().length, 0, "recovered WAL entries clear after a successful persist");
  } finally {
    if (prevStorage === undefined) delete global.localStorage; else global.localStorage = prevStorage;
  }
});

test("bridge resolves ledger feedback aliases for real UI MARKET rows", () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({
    id: `ui-mkt-${i}`, sport: "basketball", type: "MARKET", odds: -120, closingOdds: -110,
    modelProb: 0.58, status: i % 2 ? "WIN" : "LOSS"
  }));
  const fb = LC.computeLedgerExecutionFeedback(rows);
  assert.equal(fb.getHaircutFor("basketball", "moneyline").status, "active_feedback");
  assert.equal(fb.getHaircutFor("basketball", "spread").status, "active_feedback");
  const adj = QE.InDashboardUpgrades.applyLedgerFeedbackHaircut(0.05, 10, "basketball", "moneyline", rows);
  assert.equal(adj.feedbackMeta.status, "active_feedback");
  assert.ok(adj.netEdge < 0.05 && adj.netEdge > 0);
  assert.ok(adj.netStake < 10 && adj.netStake > 0);
});

test("shadow governance filters unpaired rows, enforces strict ECE, and rejects degenerate p-values", () => {
  const rows = [];
  for (let i = 0; i < 260; i++) {
    const p = 0.4 + 0.2 * ((i * 37) % 100) / 100;
    const y = ((i * 53) % 100) / 100 < p ? 1 : 0;
    rows.push({
      id: `g${i}`, sport: "basketball", league: i % 2 ? "NBA" : "NFL",
      startTimestamp: 1767225600000 + i * 3600000, homeWon: y,
      modelHomeProb: y ? 0.7 : 0.3, marketHomeProb: p
    });
  }
  const withUnpaired = rows.concat(Array.from({ length: 30 }, (_, i) => ({
    id: `u${i}`, sport: "basketball", league: "NBA", startTimestamp: 1767225600000 + i,
    homeWon: i % 2, modelHomeProb: 0.6, marketHomeProb: null
  })));
  const paired = MG.runShadowChallenge(withUnpaired);
  assert.equal(paired.totalRows, 260);
  assert.equal(paired.skippedUnpairedRows, 30);

  const eceRows = Array.from({ length: 260 }, (_, i) => {
    const y = (i % 10) < 7 ? 1 : 0;
    return {
      id: `ece-${i}`, sport: "basketball", league: "NBA", startTimestamp: 1767225600000 + i * 60000,
      homeWon: y, modelHomeProb: y ? 0.99 : 0.01, marketHomeProb: 0.5
    };
  });
  const strict = MG.runShadowChallenge(eceRows, {
    incumbent: { id: "raw", label: "Raw Model", blendWeight: 1, shrinkToMarket: 0, calibration: "none" },
    candidates: [{ id: "shrunk", label: "Highly Shrunk", blendWeight: 0.1, shrinkToMarket: 0, calibration: "none" }],
    eceMax: 0.06
  });
  const candidate = strict.candidates[0];
  assert.ok(candidate.metrics.ece > 0.06, `candidate ECE should exceed strict limit, got ${candidate.metrics.ece}`);
  assert.equal(candidate.gate.passed, false);
  assert.ok(candidate.gate.reasons.some(r => /holdout ECE/.test(r)),
    `strict ECE gate must reject candidate, reasons: ${candidate.gate.reasons.join("; ")}`);
  assert.equal(strict.promotion.promote, false);

  const one = MG.pairedStats([{ row: { index: 0, homeWon: 1 }, p: 0.5 }], [{ row: { index: 0, homeWon: 1 }, p: 0.6 }]);
  assert.equal(one.n, 1);
  assert.equal(one.pValue, null, "one paired row has no finite p-value");
  const constantA = [0, 1, 2, 3].map(i => ({ row: { index: i, homeWon: 1 }, p: 0.5 }));
  const constantB = [0, 1, 2, 3].map(i => ({ row: { index: i, homeWon: 1 }, p: 0.6 }));
  assert.equal(MG.pairedStats(constantA, constantB).pValue, null, "zero-SE improvement must not report p=0");
});

test("forward log counts actual home wins and builds a verifiable audit bundle", () => {
  const now = 1800000000000;
  const params = FT.freezeParams({ bbWeight: 0.25, minEdge: 2, kellyMult: 0.25, engineVersion: "1.7.0-quant" });
  const log = FT.createLog({ params, now });
  const dup = FT.appendCandidates(log, [
    { eventId: "away-win", sport: "basketball", league: "NBA", matchup: "BOS @ LAL", side: "AWAY", modelProbability: 0.6, marketProbability: 0.55, kickoffAt: now + 3600000, predictionAt: now, quoteBook: "ESPN BET", homeOdds: -130, awayOdds: 110, sourceQuoteAt: now - 1000, source: "ESPN public feed" },
    { eventId: "away-win", sport: "basketball", league: "NBA", matchup: "BOS @ LAL", side: "HOME", modelProbability: 0.4, marketProbability: 0.45, kickoffAt: now + 3600000, predictionAt: now, quoteBook: "ESPN BET", homeOdds: -130, awayOdds: 110, sourceQuoteAt: now - 1000, source: "ESPN public feed" },
    { eventId: "home-win", sport: "basketball", league: "NBA", matchup: "MIA @ BOS", side: "HOME", modelProbability: 0.7, marketProbability: 0.62, kickoffAt: now + 7200000, predictionAt: now, quoteBook: "ESPN BET", homeOdds: -150, awayOdds: 130, sourceQuoteAt: now - 1000, source: "ESPN public feed" }
  ], { now, params });
  assert.equal(dup.added, 2, "one decision per event and market must be logged");
  assert.equal(dup.skipped.length, 1);
  assert.equal(dup.skipped[0].reason, "duplicate-game-decision");
  const games = [
    { id: "away-win", completed: true, homeScore: 98, awayScore: 104, endTimestamp: now + 7200000 },
    { id: "home-win", completed: true, homeScore: 110, awayScore: 99, endTimestamp: now + 10000000 }
  ];
  const ev = FT.evaluateLog(log, games);
  assert.equal(ev.settled, 2);
  assert.equal(ev.homeWins, 1, "only the game won by the home team counts as a home win");
  assert.equal(IE.verifyForwardLog(log).valid, true);
  const built = IE.buildForwardAudit(log, games, { engineVersion: "1.7.0-quant" }, { now });
  assert.equal(built.available, true);
  assert.equal(built.bundle.records.length, 2);
  const verified = IE.verifyBundle(built.bundle);
  assert.equal(verified.valid, true);
  const tampered = JSON.parse(JSON.stringify(built.bundle));
  tampered.records[0].modelProbability = 0.99;
  assert.equal(IE.verifyBundle(tampered).valid, false);
  const badLog = JSON.parse(JSON.stringify(log));
  badLog.records[0].modelProbability = 0.99;
  assert.equal(IE.verifyForwardLog(badLog).valid, false);
});
