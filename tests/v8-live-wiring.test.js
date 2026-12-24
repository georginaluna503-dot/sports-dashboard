"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppUi, dispatch, waitFor, settle, ledgerRows } = require("./app-ui-harness.js");

const root = path.join(__dirname, "..");

function loadEngine(opts = {}) {
  const state = {
    scores: [], props: [], betBetterProps: [], providers: [], futures: [], games: [],
    betLedger: opts.betLedger || [], pregameSnapshots: opts.pregameSnapshots || {}, marketSteamHistory: {},
    oddsHistory: [], settings: {
      bbWeight: 0.65, kellyMult: 0.25, minEdge: -100,
      probCal: { temperature: 1, bias: 0 }, propCal: { temperature: 1, bias: 0 },
      ...(opts.settings || {})
    },
    filters: { sportsbook: "PRIMARY", minEdge: 0, ...(opts.filters || {}) },
    dataSettings: { maxConcurrency: 4, requestTimeoutMs: 1000, corsProxyUrl: "", enableEspnCore: false },
    sportCat: "all"
  };
  const sandbox = {
    console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, Promise,
    Error, TypeError, RangeError, isNaN, isFinite, parseFloat, parseInt,
    setTimeout, clearTimeout, Float64Array, Int32Array, Uint8Array,
    URLSearchParams: globalThis.URLSearchParams, AbortController: globalThis.AbortController, URL: globalThis.URL,
    fetch: async () => { throw new Error("Unexpected network call in engine test"); }
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const files = [
    "kelly-optimizer.js", "import-export.js", "sport-models.js", "calibration.js",
    "stats-utils.js", "prop-calibration.js", "ml-ratings.js", "engine-math.js", "sim-tennis.js",
    "engine-soccer.js", "sim-models.js", "betting-math.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js",
    "engine-props.js", "market-integrity.js", "engine-evaluation.js", "ledger-controller.js",
    "quant-engine.js", "espn-historical-odds.js"
  ];
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
  }
  const QE = sandbox.window.QuantEngine;
  QE.configure({ getState: () => state, log: () => {}, fmtGameDateTime: () => "", dedupeGamesList: x => x });
  sandbox.window.EspnHistoricalOdds.configure({ getState: () => state, log: () => {} });
  return { QE, state, sandbox };
}

function basketballGame(overrides = {}) {
  const g = {
    id: "g-live-1", espnEventId: "g-live-1", sport: "basketball", league: "NBA",
    away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
    startTimestamp: Date.now() + 2 * 3600000, status: "Scheduled", completed: false,
    source: "ESPN", homeMl: -150, awayMl: 130, homeSpread: -4.5, overUnder: 224.5,
    homeSpreadOdds: -110, awaySpreadOdds: -105, bookName: "ESPN BET",
    oddsUpdatedAt: Date.now(),
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -105, overUnder: 224.5 },
      { providerId: "41", providerName: "DraftKings", homeMl: -140, awayMl: 120, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -115, overUnder: 225.5 }
    ],
    ...overrides
  };
  const quoteTs = Number.isFinite(Number(g.oddsUpdatedAt)) && Number(g.oddsUpdatedAt) > 0
    ? Number(g.oddsUpdatedAt) : Date.now() - 30000;
  if (Array.isArray(g.allOdds)) {
    g.allOdds = g.allOdds.map(b => (b && typeof b === "object"
      ? { sourceQuoteAt: quoteTs, ...b } : b));
  }
  return g;
}

test("live game Monte Carlo uses Halton QMC by default with deterministic output and legacy PRNG fallback", () => {
  const { QE } = loadEngine();
  const base = {
    awayName: "Los Angeles Lakers", homeName: "Boston Celtics", sportCat: "basketball",
    leagueCode: "NBA", projTotal: 224.5, expectedMargin: 4.5, baseSigma: 12.1,
    spreadNum: -4.5, mktTotal: 224.5, trials: 800, seedKey: "v8-live-qmc"
  };
  const qmc = QE.runGameMonteCarloSimulator(base);
  const qmcAgain = QE.runGameMonteCarloSimulator(base);
  const legacy = QE.runGameMonteCarloSimulator({ ...base, useQmc: false });
  assert.equal(qmc.samplingMethod, "HALTON_QMC");
  assert.equal(qmc.qmcDimensions, 8);
  assert.deepEqual(qmcAgain, qmc, "QMC simulation must be deterministic for a fixed seed key");
  assert.equal(legacy.samplingMethod, "PRNG_ANTITHETIC");
  assert.equal(legacy.qmcDimensions, null);
  assert.ok(
    qmc.mcHome !== legacy.mcHome || qmc.mcWinProbHome !== legacy.mcWinProbHome || qmc.mcOverProb !== legacy.mcOverProb,
    "QMC path must produce different live output from the PRNG fallback"
  );
  assert.ok(qmc.mcWinProbHome > 0.5 && qmc.mcWinProbHome < 0.95);

  const fb = QE.simulateFbSimCore({
    featH: { pyth: 0.62 }, featA: { pyth: 0.42 }, eloH: 1580, eloA: 1470,
    leagueCode: "NFL", projTotal: 47.5, expectedMargin: 3.5, trials: 600, seedKey: "v8-live-fb"
  });
  assert.equal(fb.samplingMethod, "HALTON_QMC");
  const bball = QE.simulateBasketSim({
    featH: { pyth: 0.62 }, featA: { pyth: 0.42 }, leagueCode: "NBA",
    projTotal: 224.5, expectedMargin: 4.5, trials: 600, seedKey: "v8-live-bb"
  });
  assert.equal(bball.samplingMethod, "HALTON_QMC");

  let fairSum = 0, maxDev = 0;
  for (let s = 0; s < 10; s++) {
    const r = QE.runGameMonteCarloSimulator({
      awayName: "Away", homeName: "Home", sportCat: "basketball", leagueCode: "NBA",
      projTotal: 224.5, expectedMargin: 0, baseSigma: 12.1, spreadNum: 0, mktTotal: 224.5,
      trials: 400, seedKey: `v8-qmc-fair-${s}`
    });
    fairSum += r.mcWinProbHome;
    maxDev = Math.max(maxDev, Math.abs(r.mcWinProbHome - 0.5));
  }
  assert.ok(Math.abs(fairSum / 10 - 0.5) < 0.035, `QMC fair-game mean drifted: ${fairSum / 10}`);
  assert.ok(maxDev < 0.12, `QMC single-seed deviation too high: ${maxDev}`);
});

test("live prop pricing uses exact PMF output and skips Monte Carlo variance", () => {
  const { QE } = loadEngine();
  const poisson = QE.computePropOverUnderProb({ line: 2.5, projection: 2.5, sd: Math.sqrt(2.5), market: "Threes", sport: "basketball" });
  assert.equal(poisson.exactPmf, true);
  assert.equal(poisson.zeroMonteCarloError, true);
  assert.equal(poisson.distributionUsed, "Poisson_ExactPMF");
  assert.ok(Math.abs((poisson.pOverRaw + poisson.pUnderRaw + poisson.pPush) - 1) < 1e-6);
  assert.ok(Math.abs(poisson.overProb - (poisson.pOverRaw / (1 - poisson.pPush))) < 1e-6);
  const exact = QE.evalExactDiscretePropLine(2.5, 2.5, 2.5, "poisson");
  assert.ok(Math.abs(poisson.overProb - exact.pOverConditionalNoPush) < 1e-9);

  // Under-dispersed NegBin: the old engine floored variance at 1.2 * mean.
  const nb = QE.computePropOverUnderProb({ line: 4.5, projection: 5, sd: 1, market: "Rebounds", sport: "basketball" });
  const poissonRef = QE.computePropOverUnderProb({ line: 4.5, projection: 5, sd: Math.sqrt(5), market: "Rebounds", sport: "basketball", distOverride: "POISSON" });
  const oldNbOver = 1 - QE.negBinomialCDF(4, 5, 5 * 1.2);
  assert.equal(nb.distributionUsed, "NegativeBinomial_ExactPMF");
  assert.ok(Math.abs(nb.overProb - oldNbOver) > 1e-3, `Expected true variance NegBin (${nb.overProb}) to differ from old 1.2x floor (${oldNbOver})`);
  assert.ok(
    Math.abs(nb.overProb - poissonRef.overProb) < Math.abs(oldNbOver - poissonRef.overProb),
    "Under-dispersed NegBin should be closer to Poisson than the old floored variance"
  );

  const prop = {
    id: "pk-exact-1", gameId: "g-exact-prop", sport: "basketball", league: "NBA",
    player: "Jayson Tatum", team: "BOS", teamFull: "Boston Celtics", matchup: "LAL @ BOS",
    market: "Points", line: 27.5, overOdds: -110, underOdds: -110,
    sportsbook: "DraftKings", source: "ESPN", projection: 28.6, sd: 6.6, quoteTs: Date.now()
  };
  const [row] = QE.buildEvaluatedProps([prop]);
  assert.equal(row.pricingMethod, "EXACT_PMF");
  assert.equal(row.exactPmf, true);
  const analytic = QE.computePropOverUnderProb({ line: row.line, projection: row.projection, sd: row.sd, market: "Points", sport: "basketball" });
  assert.ok(Math.abs(row.mcOverProb - analytic.overProb) < 1e-9, "Live row must use exact analytic probability with zero MC error");
  assert.ok(Math.abs(row.pOverRaw - analytic.pOverRaw) < 1e-8);
});

test("live copula uses Ledoit-Wolf shrunk empirical correlation weights", () => {
  const { QE } = loadEngine();
  for (let i = 1; i <= 8; i++) {
    QE.recordPlayerStatSample({
      player: "Player Gamma", team: "LAL", sport: "basketball", league: "NBA",
      marketKey: "Points", value: 20 + i * 2, sampleKey: `gl${i}`
    });
    QE.recordPlayerStatSample({
      player: "Player Delta", team: "LAL", sport: "basketball", league: "NBA",
      marketKey: "Assists", value: 4 + i, sampleKey: `gl${i}`
    });
  }
  const res = QE.simulateCorrelatedPropsCopula([
    { player: "Player Gamma", team: "LAL", gameId: "gl99", sport: "basketball", market: "Points", line: 24.5, projection: 28, sd: 5, side: "OVER" },
    { player: "Player Delta", team: "LAL", gameId: "gl99", sport: "basketball", market: "Assists", line: 6.5, projection: 9, sd: 2.5, side: "OVER" }
  ], { trials: 500, seedKey: "v8-lw-copula" });
  assert.equal(res.correlationSource, "EMPIRICAL_SHRINKAGE");
  assert.equal(res.empiricalEstimator, "ledoit_wolf_shrinkage");
  assert.equal(res.empiricalPairs, 1);
  assert.equal(res.empiricalCorrelations.length, 1);
  const pair = res.empiricalCorrelations[0];
  assert.equal(pair.sampleSize, 8);
  assert.equal(pair.source, "empirical_ledoit_wolf");
  assert.ok(Math.abs(pair.shrinkageWeight - (8 / 20)) < 1e-9);
  // Perfect logs -> empiricalRho clamped to 0.95, prior 0.18, weight 0.4.
  const expectedRho = 0.4 * 0.95 + 0.6 * 0.18;
  const oldRho = (8 / 18) * 0.95 + (10 / 18) * 0.18;
  assert.ok(Math.abs(pair.rho - expectedRho) < 0.002, `Expected LW rho ${expectedRho}, got ${pair.rho}`);
  assert.ok(Math.abs(pair.rho - oldRho) > 0.02, "New LW weight must differ from old n/(n+10) shrinkage");
});

test("live Kelly paths apply ledger execution feedback haircuts", () => {
  const game = basketballGame({
    id: "g-ledger", espnEventId: "g-ledger", homeMl: -140, awayMl: 140,
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -140, awayMl: 140, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -105, overUnder: 224.5 },
      { providerId: "41", providerName: "DraftKings", homeMl: -140, awayMl: 140, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -115, overUnder: 225.5 }
    ]
  });
  const fresh = loadEngine();
  const [freshRow] = fresh.QE.evaluateAllMatchups([game]);
  assert.ok(freshRow.bestKelly > 0, `Expected positive fresh Kelly, got ${freshRow.bestKelly}`);
  assert.equal(freshRow.ledgerFeedbackStatus, "default");

  const withLedger = loadEngine({ betLedger: ledgerRows("MARKET") });
  const [ledgerRow] = withLedger.QE.evaluateAllMatchups([game]);
  assert.equal(ledgerRow.ledgerFeedbackStatus, "active_feedback");
  assert.ok(ledgerRow.ledgerEdgeHaircutProb > 0);
  assert.ok(ledgerRow.ledgerKellyDampener < 1);
  assert.ok(ledgerRow.bestKelly < freshRow.bestKelly, `Ledger feedback must lower live Kelly (${ledgerRow.bestKelly} < ${freshRow.bestKelly})`);

  // Prop path: exact pricing plus ledger haircut on live prop Kelly.
  const prop = {
    id: "pp-ledger-1", gameId: "g-prop-ledger", sport: "basketball", league: "NBA",
    player: "Jayson Tatum", team: "BOS", teamFull: "Boston Celtics", matchup: "LAL @ BOS",
    market: "Points", line: 27.5, overOdds: -110, underOdds: -110,
    sportsbook: "BetBetter", source: "BetBetter", importedBb: true,
    bbProjection: 30.8, bbWinProb: 0.64, quoteTs: Date.now()
  };
  const twin = {
    ...prop, id: "pp-ledger-2", sportsbook: "DraftKings", source: "ESPN", importedBb: false,
    bbProjection: null, bbWinProb: null
  };
  const freshPropEngine = loadEngine();
  const freshProps = freshPropEngine.QE.buildEvaluatedProps([prop, twin]);
  const freshProp = freshProps.find(r => r.id === "pp-ledger-1");
  assert.ok(freshProp.propKelly > 0, `Expected positive fresh prop Kelly, got ${freshProp.propKelly}`);
  assert.equal(freshProp.pricingMethod, "EXACT_PMF");

  const ledgerPropEngine = loadEngine({ betLedger: ledgerRows("PROP", "Points") });
  const ledgerProps = ledgerPropEngine.QE.buildEvaluatedProps([prop, twin]);
  const ledgerProp = ledgerProps.find(r => r.id === "pp-ledger-1");
  assert.equal(ledgerProp.ledgerFeedbackStatus, "active_feedback");
  assert.ok(ledgerProp.ledgerEdgeHaircutProb > 0);
  assert.ok(ledgerProp.ledgerKellyDampener < 1);
  assert.ok(ledgerProp.propKelly < freshProp.propKelly, `Ledger feedback must lower live prop Kelly (${ledgerProp.propKelly} < ${freshProp.propKelly})`);

  // Portfolio wrapper: auto-reads state.betLedger, and explicit fourth-arg ledger array is supported.
  const bet = { id: "pf-1", gameId: "g-pf", sport: "basketball", type: "MARKET", prob: 0.62, odds: -110, ev: 0.15 };
  const emptyPf = loadEngine();
  const freshPort = emptyPf.QE.solvePortfolioKelly([bet], 0.25, 0.25);
  assert.equal(freshPort.length, 1);
  const autoLedgerPf = loadEngine({ betLedger: ledgerRows("MARKET") });
  const ledgerPort = autoLedgerPf.QE.solvePortfolioKelly([bet], 0.25, 0.25);
  assert.equal(ledgerPort[0].ledgerFeedbackStatus, "active_feedback");
  assert.ok(ledgerPort[0].portfolioKellyPct < freshPort[0].portfolioKellyPct);
  const explicitPort = emptyPf.QE.solvePortfolioKelly([bet], 0.25, 0.25, ledgerRows("MARKET"));
  assert.equal(explicitPort[0].ledgerFeedbackStatus, "active_feedback");
  assert.ok(Math.abs(explicitPort[0].portfolioKellyPct - ledgerPort[0].portfolioKellyPct) < 1e-9);

  // Cached default-list evaluation must invalidate when the ledger changes.
  const cacheEng = loadEngine();
  cacheEng.state.scores = [basketballGame({
    id: "g-cache-ledger", espnEventId: "g-cache-ledger", homeMl: -140, awayMl: 140,
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -140, awayMl: 140, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -105, overUnder: 224.5 },
      { providerId: "41", providerName: "DraftKings", homeMl: -140, awayMl: 140, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -115, overUnder: 225.5 }
    ]
  })];
  const cacheFresh = cacheEng.QE.evaluateAllMatchups();
  assert.equal(cacheFresh.length, 1);
  assert.ok(cacheFresh[0].bestKelly > 0);
  cacheEng.state.betLedger = ledgerRows("MARKET");
  const cacheAfter = cacheEng.QE.evaluateAllMatchups();
  assert.equal(cacheAfter[0].ledgerFeedbackStatus, "active_feedback");
  assert.ok(cacheAfter[0].bestKelly < cacheFresh[0].bestKelly, "Ledger change must invalidate the matchup evaluation cache");
});

test("live line selection uses aggregate multi-book consensus and best executable lines", () => {
  const game = basketballGame({ id: "g-lines", espnEventId: "g-lines" });
  const primaryEngine = loadEngine({ filters: { sportsbook: "PRIMARY" } });
  const primaryPick = primaryEngine.QE.pickSportsbookLineForGame(game);
  assert.equal(primaryPick.bookName, "ESPN BET");
  assert.equal(primaryPick.homeMl, -150);
  assert.equal(primaryPick.awayMl, 130);
  assert.equal(primaryPick.oddsConsensus.providerCount, 2);
  assert.equal(primaryPick.oddsConsensus.bestExecutableHomeMl, -140);
  assert.equal(primaryPick.oddsConsensus.bestExecutableAwayMl, 130);
  assert.equal(primaryPick.oddsConsensus.bestHomeBook, "DraftKings");
  assert.equal(primaryPick.oddsConsensus.bestAwayBook, "ESPN BET");
  assert.ok(primaryPick.oddsConsensus.consensusHomeProb > 0.5 && primaryPick.oddsConsensus.consensusHomeProb < 0.75);

  const [primaryRow] = primaryEngine.QE.evaluateAllMatchups([game]);
  assert.equal(primaryRow.effHomeMl, -150);
  assert.equal(primaryRow.effAwayMl, 130);
  assert.equal(primaryRow.oddsConsensusMeta.providerCount, 2);
  assert.equal(primaryRow.consensusMeta.multiBookConsensusHomeProb, primaryRow.oddsConsensusMeta.consensusHomeProb);
  assert.equal(primaryRow.bestExecutableHomeMl, -140);
  assert.equal(primaryRow.bestExecutableAwayMl, 130);
  assert.equal(primaryRow.homeMlBook, "DraftKings");
  assert.equal(primaryRow.awayMlBook, "ESPN BET");

  const bestEngine = loadEngine({ filters: { sportsbook: "BEST" } });
  const bestPick = bestEngine.QE.pickSportsbookLineForGame(game);
  assert.equal(bestPick.homeMl, -140);
  assert.equal(bestPick.awayMl, 130);
  assert.equal(bestPick.homeMlBook, "DraftKings");
  assert.equal(bestPick.awayMlBook, "ESPN BET");
  assert.equal(bestPick.homeSpreadOdds, -105);
  assert.equal(bestPick.awaySpreadOdds, -105);
  assert.equal(bestPick.isLineShoppingBest, true);
  assert.equal(bestPick.bookName, "Best Lines (DraftKings / ESPN BET)");

  const [bestRow] = bestEngine.QE.evaluateAllMatchups([game]);
  assert.equal(bestRow.effHomeMl, -140);
  assert.equal(bestRow.effAwayMl, 130);
  assert.equal(bestRow.homeMlBook, "DraftKings");
  assert.equal(bestRow.awayMlBook, "ESPN BET");
  assert.equal(bestRow.oddsConsensusMeta.providerCount, 2);
  assert.equal(bestRow.oddsConsensusMeta.bestExecutableHomeMl, -140);
  assert.equal(bestRow.oddsConsensusMeta.bestExecutableAwayMl, 130);

  // A stale cached g.oddsConsensus must not override the current allOdds list.
  const staleGame = basketballGame({
    id: "g-stale-consensus", espnEventId: "g-stale-consensus",
    oddsConsensus: { ...primaryPick.oddsConsensus },
    homeMl: -250, awayMl: 210,
    allOdds: [
      { providerId: "58", providerName: "ESPN BET", homeMl: -250, awayMl: 210, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -105, overUnder: 224.5 },
      { providerId: "41", providerName: "DraftKings", homeMl: -240, awayMl: 200, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -115, overUnder: 225.5 }
    ]
  });
  const stalePick = primaryEngine.QE.pickSportsbookLineForGame(staleGame);
  assert.equal(stalePick.bestExecutableHomeMl, -240);
  assert.equal(stalePick.bestExecutableAwayMl, 210);
  assert.equal(stalePick.homeMlBook, "DraftKings");
  assert.equal(stalePick.awayMlBook, "ESPN BET");
  assert.equal(stalePick.oddsConsensus.bestExecutableHomeMl, -240);
  assert.ok(stalePick.oddsConsensus.consensusHomeProb > primaryPick.oddsConsensus.consensusHomeProb + 0.05);
  const [staleRow] = primaryEngine.QE.evaluateAllMatchups([staleGame]);
  assert.equal(staleRow.oddsConsensusMeta.bestExecutableHomeMl, -240);
  assert.equal(staleRow.oddsConsensusMeta.bestExecutableAwayMl, 210);

  // Single-book BEST path still exposes line-shopping metadata.
  const singleBest = loadEngine({ filters: { sportsbook: "BEST" } });
  const singleGame = basketballGame({
    id: "g-single-best", espnEventId: "g-single-best",
    allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -105, overUnder: 224.5 }]
  });
  const singlePick = singleBest.QE.pickSportsbookLineForGame(singleGame);
  assert.equal(singlePick.isLineShoppingBest, true);
  assert.equal(singlePick.homeMlBook, "ESPN BET");
  assert.equal(singlePick.homeMlBookId, "58");
  assert.equal(singlePick.homeMl, -150);
  assert.equal(singlePick.homeSpreadOdds, -110);
  assert.equal(singlePick.awaySpreadOdds, -105);
});

test("actual odds and completed-summary fetch paths enrich live games and await summary metrics", async () => {
  const oddsItem = (providerId, homeMl, awayMl, homeSpreadOdds, awaySpreadOdds, overUnder) => ({
    provider: { $ref: `https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/providers/${providerId}` },
    homeTeamOdds: { moneyLine: homeMl, spreadOdds: homeSpreadOdds, open: { moneyLine: { american: homeMl - 5 } } },
    awayTeamOdds: { moneyLine: awayMl, spreadOdds: awaySpreadOdds, open: { moneyLine: { american: awayMl + 5 } } },
    spread: -4.5,
    overUnder,
    details: "BOS -4.5",
    moneyline: {
      home: { open: { odds: String(homeMl - 5) }, close: { odds: String(homeMl) } },
      away: { open: { odds: `+${awayMl + 5}` }, close: { odds: `+${awayMl}` } }
    },
    pointSpread: {
      home: { close: { line: "-4.5", odds: String(homeSpreadOdds) } },
      away: { close: { line: "4.5", odds: String(awaySpreadOdds) } }
    },
    total: { over: { open: { line: String(overUnder) }, close: { line: String(overUnder) } } },
    lastUpdated: new Date().toISOString()
  });

  const siteSummary = {
    header: { id: "777", competitions: [{ date: new Date().toISOString(), competitors: [
      { homeAway: "home", team: { displayName: "Boston Celtics", abbreviation: "BOS" }, score: "110" },
      { homeAway: "away", team: { displayName: "Los Angeles Lakers", abbreviation: "LAL" }, score: "104" }
    ] }] },
    boxscore: {
      players: [{ team: { displayName: "Boston Celtics", abbreviation: "BOS" }, statistics: [{
        labels: ["MIN", "PTS", "REB"],
        athletes: [{ athlete: { displayName: "Jayson Tatum", id: "123" }, stats: ["36", "30", "8"], starter: true }]
      }] }],
      teams: [{ team: { displayName: "Boston Celtics", abbreviation: "BOS" }, statistics: [
        { name: "fieldGoalPct", displayValue: "48.5" }, { name: "totalRebounds", displayValue: "44" }, { name: "turnovers", displayValue: "12" }
      ] }]
    },
    winprobability: [{ homeWinPercentage: 0.82 }]
  };

  const cdnSummary = {
    header: { id: "888", competitions: [{ date: new Date().toISOString(), competitors: [
      { homeAway: "home", team: { displayName: "Denver Nuggets", abbreviation: "DEN" }, score: "101" },
      { homeAway: "away", team: { displayName: "Golden State Warriors", abbreviation: "GSW" }, score: "98" }
    ] }] },
    boxscore: {
      players: [{ team: { displayName: "Denver Nuggets", abbreviation: "DEN" }, statistics: [{
        labels: ["MIN", "PTS", "REB"],
        athletes: [{ athlete: { displayName: "CDN Player", id: "999" }, stats: ["34", "26", "11"], starter: true }]
      }] }],
      teams: [{ team: { displayName: "Denver Nuggets", abbreviation: "DEN" }, statistics: [
        { name: "fieldGoalPct", displayValue: "47.0" }, { name: "totalRebounds", displayValue: "41" }
      ] }]
    },
    winprobability: [{ homeWinPercentage: 0.71 }]
  };

  const jsonRes = (body, status = 200) => Promise.resolve({
    ok: status >= 200 && status < 300, status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body)
  });

  const mockFetch = (url) => {
    const u = String(url);
    if (u.includes("/events/777/competitions/777/odds/58/propBets") || u.includes("/events/777/competitions/777/odds/41/propBets") || u.includes("/events/777/competitions/777/odds/100/propBets")) {
      return jsonRes({ count: 0, pageIndex: 1, pageSize: 100, pageCount: 1, items: [] });
    }
    if (u.includes("/events/777/competitions/777/odds?limit=")) {
      return jsonRes({
        count: 2, pageIndex: 1, pageSize: 100, pageCount: 1,
        items: [
          { $ref: "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/777/competitions/777/odds/1001" },
          { $ref: "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/777/competitions/777/odds/1002" }
        ]
      });
    }
    if (u.endsWith("/events/777/competitions/777/odds/1001")) return jsonRes(oddsItem("58", -150, 130, -110, -105, 224.5));
    if (u.endsWith("/events/777/competitions/777/odds/1002")) return jsonRes(oddsItem("41", -140, 120, -105, -115, 225.5));
    const provMatch = u.match(/\/providers\/(\d+)$/);
    if (provMatch) {
      const id = provMatch[1];
      return jsonRes({ id, name: id === "58" ? "ESPN BET" : id === "41" ? "DraftKings" : `Book ${id}` });
    }
    if (u.includes("site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=777")) return jsonRes(siteSummary);
    if (u.includes("site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=888")) {
      return jsonRes({ error: "not found" }, 404);
    }
    if (u.includes("cdn.espn.com/core/nba/game?xhr=1&gameId=888")) {
      return jsonRes({ gamepackageJSON: cdnSummary });
    }
    return jsonRes({ error: `unmatched ${u}` }, 404);
  };

  const harness = loadAppUi({ fetch: mockFetch });
  const sandbox = harness.sandbox;
  const QE = sandbox.window.QuantEngine;
  const EHO = sandbox.window.EspnHistoricalOdds;
  const DF = sandbox.window.DataFeeds;
  const SPORT_CONFIG = sandbox.window.AppUiState.createStateTools().SPORT_CONFIG;

  let oddsSummaryAwaited = false;
  const oddsTools = sandbox.window.AppUiOddsSync.createOddsSyncTools({
    SPORT_CONFIG,
    fetchEspnEventOdds: EHO.fetchEspnEventOdds,
    fetchEspnGameSummaryWithFallback: EHO.fetchEspnGameSummaryWithFallback,
    fetchEspnPropBets: EHO.fetchEspnPropBets,
    fetchJsonWithTimeout: EHO.fetchJsonWithTimeout,
    isGameConcluded: QE.isGameConcluded,
    isGameLive: () => false,
    logTerminal: () => {},
    mapWithConcurrency: EHO.mapWithConcurrency,
    parseEspnBoxScoreJson: EHO.parseEspnBoxScoreJson,
    parseEspnSummaryInjuriesAndLineups: EHO.parseEspnSummaryInjuriesAndLineups,
    parseEspnTeamBoxStatsJson: EHO.parseEspnTeamBoxStatsJson,
    settingsStore: { getDataSettings: () => ({ enableEspnCore: true }) },
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders,
    recordSummaryMetrics: async (id, json, sport) => {
      await new Promise(resolve => setTimeout(resolve, 20));
      const out = await DF.recordSummaryMetrics(id, json, sport);
      oddsSummaryAwaited = true;
      return out;
    }
  });

  const upcoming = basketballGame({ id: "777", espnEventId: "777", home: "BOS", away: "LAL", source: "ESPN" });
  const liveProps = await oddsTools.enrichGamesWithOddsAndProps([upcoming], 1200);
  assert.equal(liveProps.length, 0);
  assert.equal(oddsSummaryAwaited, true, "Summary metrics must be awaited by the live odds enrichment path");
  assert.equal(upcoming.allOdds.length, 2);
  assert.equal(upcoming.bookName, "ESPN BET");
  assert.equal(upcoming.homeMl, -150);
  assert.equal(upcoming.awayMl, 130);
  assert.equal(upcoming.homeSpread, -4.5);
  assert.equal(upcoming.homeSpreadOdds, -110);
  assert.equal(upcoming.awaySpreadOdds, -105);
  assert.equal(upcoming.overUnder, 224.5);
  assert.equal(upcoming.oddsConsensus.providerCount, 2);
  assert.equal(upcoming.oddsConsensus.isSynthetic, true);
  assert.ok(upcoming.oddsConsensus.consensusHomeProb > 0.5 && upcoming.oddsConsensus.consensusHomeProb < 0.75);
  assert.equal(upcoming.allOdds[0].providerName, "ESPN BET");
  assert.equal(upcoming.allOdds[1].providerName, "DraftKings");
  assert.ok(sandbox.window.DashboardPitStore && sandbox.window.DashboardPitStore.getSummaryMetrics);
  const oddsSummaryMetric = await sandbox.window.DashboardPitStore.getSummaryMetrics("777");
  assert.ok(oddsSummaryMetric, "Summary metric for event 777 must be stored");

  let feedsSummaryAwaited = false;
  const completed = {
    id: "888", espnEventId: "888", source: "ESPN", sport: "basketball", league: "NBA",
    home: "DEN", away: "GSW", homeFull: "Denver Nuggets", awayFull: "Golden State Warriors",
    completed: true, status: "Final", startTimestamp: Date.now() - 3600000
  };
  const completedNoSummary = {
    id: "999", espnEventId: "999", source: "ESPN", sport: "basketball", league: "NBA",
    home: "PHX", away: "SAC", homeFull: "Phoenix Suns", awayFull: "Sacramento Kings",
    completed: true, status: "Final", startTimestamp: Date.now() - 7200000
  };
  const scoresStore = { getScores: () => [completed, completedNoSummary] };
  const feedMetricIds = [];
  const feedsTools = sandbox.window.AppUiSyncFeeds.createSyncFeedsTools({
    SPORT_CONFIG,
    canonicalTeamKey: QE.canonicalTeamKey,
    dedupePropsList: x => x,
    fetchBetBetterFeeds: async () => ({}),
    fetchEspnFutures: async () => [],
    fetchEspnGameSummaryWithFallback: EHO.fetchEspnGameSummaryWithFallback,
    fetchEspnLeagueStatistics: async () => [],
    fetchEspnNowNews: async () => [],
    fetchEspnProviders: async () => [],
    fetchEspnStandings: async () => [],
    fetchEspnTeamHistory: async () => null,
    fetchJsonWithTimeout: EHO.fetchJsonWithTimeout,
    fetchPrizePicksLiveViaProxy: async () => [],
    logTerminal: () => {},
    mapWithConcurrency: EHO.mapWithConcurrency,
    parseEspnBoxScoreJson: EHO.parseEspnBoxScoreJson,
    parseEspnLeagueInjuriesJson: EHO.parseEspnLeagueInjuriesJson,
    parseEspnTeamBoxStatsJson: EHO.parseEspnTeamBoxStatsJson,
    feedsStore: { getLeagueStats: () => ({}), setNews: () => {}, getStandings: () => [], setStandings: () => {}, getTeamHistory: () => ({}) },
    propsStore: { setProps: () => {}, getProps: () => [] },
    scoresStore,
    settingsStore: { getDataSettings: () => ({ enableEspnCore: false, enableEspnSite: false }), getSportCat: () => "all" },
    recordSummaryMetrics: async (id, json, sport) => {
      await new Promise(resolve => setTimeout(resolve, 20));
      const out = await DF.recordSummaryMetrics(id, json, sport);
      feedsSummaryAwaited = true;
      feedMetricIds.push(String(id));
      return out;
    }
  });

  const feedResult = await feedsTools.runSupplementalFeeds({
    espnTargets: [], gamesToEnrich: [], dsConc: 2, dsTimeout: 1200
  });
  assert.equal(feedResult.liveProviders.length, 0);
  assert.equal(feedResult.liveFutures.length, 0);
  assert.equal(feedsSummaryAwaited, true, "Completed-summary fetch must await summary metrics");
  const urls = harness.fetchCalls.map(c => c.url);
  assert.ok(urls.some(u => u.includes("site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=888")), "Site summary endpoint must be requested first");
  assert.ok(urls.some(u => u.includes("cdn.espn.com/core/nba/game?xhr=1&gameId=888")), "CDN fallback must run after the site summary 404");
  const completedMetric = await sandbox.window.DashboardPitStore.getSummaryMetrics("888");
  assert.ok(completedMetric, "CDN fallback summary metric for event 888 must be stored");
  assert.ok(feedMetricIds.includes("888") && !feedMetricIds.includes("999"), "Only events with a summary payload should record metrics");
  assert.equal(await sandbox.window.DashboardPitStore.getSummaryMetrics("999"), null);
  assert.ok(urls.some(u => u.includes("summary?event=999")) && urls.some(u => u.includes("gameId=999")), "Missing-summary event must try site then CDN fallback");
  const playerStats = QE.ratingStore.playerStats;
  const cdnKey = QE.canonicalPlayerKey("CDN Player");
  const cdnEntry = playerStats.get(`basketball|${cdnKey}`) || playerStats.get(cdnKey);
  assert.ok(cdnEntry, "CDN fallback box score must be parsed into player stats");
  const pointsEntry = cdnEntry.stats && (cdnEntry.stats.Points || cdnEntry.stats.points);
  assert.ok(pointsEntry && pointsEntry.count >= 1, "CDN fallback player points sample must be recorded");
});

test("unified multi-book consensus drives probabilities, dispersion, labels, and metadata", () => {
  const { QE, sandbox } = loadEngine();
  const [row] = QE.evaluateAllMatchups([basketballGame({ id: "g-unified-consensus", espnEventId: "g-unified-consensus" })]);
  const cm = row.consensusMeta;
  assert.equal(row.oddsConsensusMeta, cm, "Both metadata fields must reference one consensus object");
  assert.equal(cm.source, "observed_multi_book_consensus");
  assert.equal(cm.synthetic, false);
  assert.equal(cm.verifiedObserved, true);
  assert.equal(cm.providerCount, 2);
  assert.equal(cm.bookCount, 2);
  assert.equal(cm.marketDispersionSd, cm.dispersionStdProb);
  assert.equal(cm.dispersionBps, Math.round(cm.marketDispersionSd * 10000));
  assert.equal(cm.multiBookConsensusHomeProb, cm.consensusHomeProb);
  assert.equal(cm.consensusProbs[0], cm.consensusHomeProb);
  assert.equal(cm.consensusProbs[1], cm.consensusAwayProb);
  assert.equal(cm.probabilities.home, cm.consensusHomeProb);
  assert.equal(cm.probabilities.away, cm.consensusAwayProb);
  assert.ok(Math.abs(cm.consensusHomeProb + cm.consensusAwayProb - 1) < 1e-9);
  assert.equal(cm.bestExecutableHomeMl, -140);
  assert.equal(cm.bestExecutableAwayMl, 130);
  assert.equal(cm.bestHomeBook, "DraftKings");
  assert.equal(cm.bestAwayBook, "ESPN BET");
  assert.match(cm.label, /Observed multi-book consensus/);
  assert.equal(cm.shortLabel, "Observed consensus");

  const observed = sandbox.window.MarketIntegrity.observedConsensus(gameBooksForUnifiedTest().map(b => ({
    bookId: b.providerId, marketKey: "g-unified-consensus|ML|FULL|2WAY",
    sourceQuoteAt: b.sourceQuoteAt, odds: [b.homeMl, b.awayMl]
  })), { expectedOutcomes: 2 });
  assert.ok(observed && observed.verifiedObserved);
  assert.ok(Math.abs(cm.consensusHomeProb - observed.consensusProbs[0]) < 1e-12);
  assert.ok(Math.abs(cm.marketDispersionSd - observed.marketDispersionSd) < 1e-12);

  const soccerBooks = [
    { providerId: "58", providerName: "ESPN BET", homeMl: 150, drawMl: 230, awayMl: 190, spread: -0.5, homeSpreadOdds: -110, awaySpreadOdds: -110 },
    { providerId: "41", providerName: "DraftKings", homeMl: 160, drawMl: 225, awayMl: 185, spread: -0.5, homeSpreadOdds: -110, awaySpreadOdds: -110 }
  ];
  const [soccerRow] = QE.evaluateAllMatchups([basketballGame({
    id: "g-unified-soccer", espnEventId: "g-unified-soccer", sport: "soccer", league: "EPL",
    away: "CHE", awayFull: "Chelsea", home: "ARS", homeFull: "Arsenal",
    drawMl: 230, allOdds: soccerBooks, homeSpread: -0.5, overUnder: 2.6,
    homeSpreadOdds: -110, awaySpreadOdds: -110
  })]);
  const scm = soccerRow.consensusMeta;
  assert.equal(soccerRow.oddsConsensusMeta, scm);
  assert.equal(scm.source, "observed_multi_book_consensus");
  assert.equal(scm.synthetic, false);
  assert.equal(scm.verifiedObserved, true);
  assert.equal(scm.bookCount, 2);
  assert.ok(scm.consensusDrawProb > 0.15 && scm.consensusDrawProb < 0.45);
  assert.ok(Math.abs(scm.consensusHomeProb + scm.consensusDrawProb + scm.consensusAwayProb - 1) < 1e-9);
  assert.equal(scm.consensusProbs[0], scm.consensusHomeProb);
  assert.equal(scm.consensusProbs[1], scm.consensusDrawProb);
  assert.equal(scm.consensusProbs[2], scm.consensusAwayProb);
  assert.equal(scm.probabilities.draw, scm.consensusDrawProb);
  assert.equal(scm.marketDispersionSd, scm.dispersionStdProb);
  assert.ok(scm.effectiveHold > 0.025 && scm.effectiveHold < 0.08, `Soccer effective hold must be realistic, got ${scm.effectiveHold}`);
});

function gameBooksForUnifiedTest() {
  const ts = Date.now() - 30000;
  return [
    { providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -105, overUnder: 224.5, sourceQuoteAt: ts },
    { providerId: "41", providerName: "DraftKings", homeMl: -140, awayMl: 120, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -115, overUnder: 225.5, sourceQuoteAt: ts }
  ];
}

test("real refresh orchestrator enriches games, writes unified consensus metadata, and stores completed summaries", async () => {
  const now = Date.now();
  const boardDate = new Date(now + 3600000).toISOString();
  const finalDate = new Date(now - 3600000).toISOString();
  const nbaScoreboard = {
    leagues: [{ calendar: [] }],
    events: [
      {
        id: "777", date: boardDate, name: "LAL at BOS", shortName: "LAL @ BOS",
        status: { type: { state: "pre", completed: false, description: "Scheduled", shortDetail: "7:00 PM" } },
        competitions: [{
          id: "777", date: boardDate,
          status: { type: { state: "pre", completed: false, description: "Scheduled", shortDetail: "7:00 PM" } },
          competitors: [
            { homeAway: "home", team: { id: "2", displayName: "Boston Celtics", abbreviation: "BOS", shortDisplayName: "Celtics" }, score: "0", records: [], leaders: [] },
            { homeAway: "away", team: { id: "13", displayName: "Los Angeles Lakers", abbreviation: "LAL", shortDisplayName: "Lakers" }, score: "0", records: [], leaders: [] }
          ],
          odds: []
        }]
      },
      {
        id: "888", date: finalDate, name: "GSW at DEN", shortName: "GSW @ DEN",
        status: { type: { state: "post", completed: true, description: "Final", shortDetail: "Final" } },
        competitions: [{
          id: "888", date: finalDate,
          status: { type: { state: "post", completed: true, description: "Final", shortDetail: "Final" } },
          competitors: [
            { homeAway: "home", team: { id: "7", displayName: "Denver Nuggets", abbreviation: "DEN", shortDisplayName: "Nuggets" }, score: "101", records: [], leaders: [] },
            { homeAway: "away", team: { id: "9", displayName: "Golden State Warriors", abbreviation: "GSW", shortDisplayName: "Warriors" }, score: "98", records: [], leaders: [] }
          ],
          odds: []
        }]
      }
    ]
  };
  const oddsItem = (providerId, homeMl, awayMl, homeSpreadOdds, awaySpreadOdds, overUnder) => ({
    provider: { $ref: `https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/providers/${providerId}` },
    homeTeamOdds: { moneyLine: homeMl, spreadOdds: homeSpreadOdds, open: { moneyLine: { american: homeMl - 5 } } },
    awayTeamOdds: { moneyLine: awayMl, spreadOdds: awaySpreadOdds, open: { moneyLine: { american: awayMl + 5 } } },
    spread: -4.5, overUnder, details: "BOS -4.5",
    moneyline: {
      home: { open: { odds: String(homeMl - 5) }, close: { odds: String(homeMl) } },
      away: { open: { odds: `+${awayMl + 5}` }, close: { odds: `+${awayMl}` } }
    },
    pointSpread: {
      home: { close: { line: "-4.5", odds: String(homeSpreadOdds) } },
      away: { close: { line: "4.5", odds: String(awaySpreadOdds) } }
    },
    total: { over: { open: { line: String(overUnder) }, close: { line: String(overUnder) } } },
    lastUpdated: new Date().toISOString()
  });
  const makeSummary = (id, homeAbbr, homeName, awayAbbr, awayName, player) => ({
    header: { id, competitions: [{ date: boardDate, competitors: [
      { homeAway: "home", team: { displayName: homeName, abbreviation: homeAbbr }, score: "110" },
      { homeAway: "away", team: { displayName: awayName, abbreviation: awayAbbr }, score: "104" }
    ] }] },
    boxscore: {
      players: [{ team: { displayName: homeName, abbreviation: homeAbbr }, statistics: [{
        labels: ["MIN", "PTS", "REB"],
        athletes: [{ athlete: { displayName: player, id: `${id}01` }, stats: ["36", "30", "8"], starter: true }]
      }] }],
      teams: [{ team: { displayName: homeName, abbreviation: homeAbbr }, statistics: [
        { name: "fieldGoalPct", displayValue: "48.5" }, { name: "totalRebounds", displayValue: "44" }, { name: "turnovers", displayValue: "12" }
      ] }]
    },
    winprobability: [{ homeWinPercentage: 0.82 }]
  });
  const siteSummary = makeSummary("777", "BOS", "Boston Celtics", "LAL", "Los Angeles Lakers", "Jayson Tatum");
  const cdnSummary = makeSummary("888", "DEN", "Denver Nuggets", "GSW", "Golden State Warriors", "CDN Orchestrator Player");
  const jsonRes = (body, status = 200) => Promise.resolve({
    ok: status >= 200 && status < 300, status,
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body)
  });
  const mockFetch = (url) => {
    const u = String(url);
    if (u.includes("/scoreboard")) {
      if (u.includes("/basketball/nba/scoreboard?limit=200")) return jsonRes(nbaScoreboard);
      return jsonRes({ events: [], leagues: [{ calendar: [] }] });
    }
    if (u.includes("/propBets")) return jsonRes({ count: 0, pageCount: 1, items: [] });
    if (u.includes("/events/777/competitions/777/odds?limit=")) {
      return jsonRes({
        count: 2, pageCount: 1,
        items: [
          { $ref: "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/777/competitions/777/odds/1001" },
          { $ref: "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/777/competitions/777/odds/1002" }
        ]
      });
    }
    if (u.endsWith("/events/777/competitions/777/odds/1001")) return jsonRes(oddsItem("58", -150, 130, -110, -105, 224.5));
    if (u.endsWith("/events/777/competitions/777/odds/1002")) return jsonRes(oddsItem("41", -140, 120, -105, -115, 225.5));
    const provMatch = u.match(/\/providers\/(\d+)$/);
    if (provMatch) {
      const id = provMatch[1];
      return jsonRes({ id, name: id === "58" ? "ESPN BET" : id === "41" ? "DraftKings" : `Book ${id}` });
    }
    if (u.includes("summary?event=777")) return jsonRes(siteSummary);
    if (u.includes("summary?event=888")) return jsonRes({ error: "not found" }, 404);
    if (u.includes("cdn.espn.com/core/nba/game?xhr=1&gameId=888")) return jsonRes({ gamepackageJSON: cdnSummary });
    return jsonRes({ events: [], leagues: [{ calendar: [] }], items: [], categories: [], articles: [], projections: [], data: [], sports: [] });
  };

  const harness = loadAppUi({ fetch: mockFetch });
  const sandbox = harness.sandbox;
  const state = sandbox.window.__QUANT_STATE__;
  state.sportCat = "basketball";
  state.settings.minEdge = -100; // render all synced fixtures regardless of the positive default edge filter
  state.dataSettings = {
    ...state.dataSettings,
    enableEspnSite: true, enableEspnCore: true, enableEspnStats: false,
    enableBetBetter: false, enablePrizePicks: false,
    espnUpcomingDays: 1, espnLookbackDays: 1, maxConcurrency: 4, requestTimeoutMs: 1000
  };
  await settle(30);
  dispatch(harness.getEl("btnRefreshData"), "click");
  const finished = await waitFor(() => harness.getEl("refreshBtnText").textContent === "Refresh ESPN" && !harness.getEl("btnRefreshData").disabled, 5000);
  assert.equal(finished, true, "Real refresh orchestrator must finish");
  assert.ok(state.lastSyncTimings && Number.isFinite(state.lastSyncTimings.totalMs), "Refresh must record stage timings");
  assert.ok(Number.isFinite(state.lastSyncTimings.evaluateMs) && Number.isFinite(state.lastSyncTimings.fetchMs) && Number.isFinite(state.lastSyncTimings.setupMs), "Stage timing must separate fetch, setup and prop evaluation");
  assert.ok(Number.isFinite(state.lastSyncTimings.parallelStagesMs) && Number.isFinite(state.lastSyncTimings.oddsMs) && Number.isFinite(state.lastSyncTimings.feedsMs), "Stage timing must record parallel odds and feeds stages");
  assert.equal(state.lastSyncTimings.requestLimit, 4, "Shared request limiter must use the maxConcurrency setting");
  assert.ok(state.lastSyncTimings.requestPeak >= 1 && state.lastSyncTimings.requestPeak <= 4, "Shared request peak must stay within maxConcurrency");
  assert.ok(state.lastSyncTimings.requests > 0 && state.lastSyncTimings.requestQueueMax >= 0, "Refresh must record shared request limiter throughput");

  const urls = harness.fetchCalls.map(c => c.url);
  const summaryUrlIdx = urls.findIndex(u => u.includes("summary?event=777"));
  const oddsUrlIdx = urls.findIndex(u => u.includes("/events/777/competitions/777/odds?limit="));
  assert.ok(summaryUrlIdx >= 0 && oddsUrlIdx >= 0 && summaryUrlIdx < oddsUrlIdx, "Game summary fetch must start before event odds fetch for overlap");
  assert.ok(urls.some(u => u.includes("/events/777/competitions/777/odds?limit=")), "Refresh must call Core odds fetch");
  assert.ok(urls.some(u => u.includes("summary?event=777")), "Refresh must call site summary");
  assert.ok(urls.some(u => u.includes("summary?event=888")), "Refresh must try site summary for completed game");
  assert.ok(urls.some(u => u.includes("cdn.espn.com/core/nba/game?xhr=1&gameId=888")), "Refresh must fall back to CDN summary");

  const enriched = state.scores.find(g => String(g.espnEventId || g.id) === "777");
  assert.ok(enriched, "Refreshed upcoming game must exist in state");
  assert.equal(enriched.allOdds.length, 2);
  assert.equal(enriched.oddsConsensus.providerCount, 2);
  assert.equal(enriched.oddsConsensus.bestExecutableHomeMl, -140);
  assert.equal(enriched.homeMl, -150);
  const completedGame = state.scores.find(g => String(g.espnEventId || g.id) === "888");
  assert.equal(completedGame.completed, true);
  assert.ok(await sandbox.window.DashboardPitStore.getSummaryMetrics("777"), "Refresh must store 777 summary metrics");
  assert.ok(await sandbox.window.DashboardPitStore.getSummaryMetrics("888"), "Refresh must store 888 CDN summary metrics");

  const QE = sandbox.window.QuantEngine;
  const [row] = QE.evaluateAllMatchups(state.scores).filter(r => String(r.espnEventId || r.id) === "777");
  const cm = row.consensusMeta;
  assert.equal(row.oddsConsensusMeta, cm);
  assert.equal(cm.source, "observed_multi_book_consensus");
  assert.equal(cm.synthetic, false);
  assert.equal(cm.verifiedObserved, true);
  assert.equal(cm.providerCount, 2);
  assert.equal(cm.bookCount, 2);
  assert.equal(cm.marketDispersionSd, cm.dispersionStdProb);
  assert.equal(cm.dispersionBps, Math.round(cm.marketDispersionSd * 10000));
  assert.equal(cm.multiBookConsensusHomeProb, cm.consensusHomeProb);
  assert.equal(cm.consensusProbs[0], cm.consensusHomeProb);
  assert.equal(cm.probabilities.home, cm.consensusHomeProb);
  assert.ok(Math.abs(cm.consensusHomeProb + cm.consensusAwayProb - 1) < 1e-9);
  assert.equal(cm.bestExecutableHomeMl, -140);
  assert.equal(cm.bestExecutableAwayMl, 130);
  assert.match(cm.label, /Observed multi-book consensus/);
  assert.ok(cm.dispersionBps > 0, "Refresh fixture must have nonzero cross-book dispersion");
  assert.equal(row.sizingEligible, true);
  const marketsHtml = harness.getEl("marketsTableBody").innerHTML;
  assert.match(marketsHtml, /Observed consensus/);
  assert.ok(marketsHtml.includes(`Dispersion ${cm.dispersionBps} bps`), "Market rows must show dispersion from unified consensus metadata");
});
