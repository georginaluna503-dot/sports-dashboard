"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadQuantEngine(customState = {}) {
  const root = path.join(__dirname, "..");
  const state = {
    scores: [],
    props: [],
    futures: [],
    providers: [],
    betBetterRankings: [],
    betBetterPredictions: [],
    standings: [],
    teamHistory: {},
    leagueStats: {},
    pregameSnapshots: {},
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 250 },
    ...customState
  };

  const sandbox = {
    window: {},
    console,
    Math,
    Date,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    RegExp,
    JSON,
    isNaN,
    isFinite,
    parseFloat,
    parseInt
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "kelly-optimizer.js"), "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "sport-models.js"), "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "calibration.js"), "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "stats-utils.js"), "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "prop-calibration.js"), "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "ml-ratings.js"), "utf8"), sandbox);
  for (const f of ["engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js", "backtest-report.js", "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js", "quant-engine.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox);
  }
  const QE = sandbox.window.QuantEngine;
  QE.configure({
    getState: () => state,
    log: () => {},
    fmtGameDateTime: (ts) => (ts ? new Date(ts).toISOString() : "Date TBD"),
    dedupeGamesList: (list) => list
  });
  return { QE, state, sandbox, root };
}

describe("QuantEngine Regression Suite", () => {
  it("exposes SPORT_MODELS registry and LRU caches", () => {
    const { QE } = loadQuantEngine();
    assert.ok(QE.SPORT_MODELS.basketball);
    assert.ok(QE.SPORT_MODELS.baseball);
    assert.ok(QE.SPORT_MODELS.soccer);
    assert.equal(QE.SPORT_MODELS.baseball.family, "negbin_pythagorean_log5");
  });

  it("uses per-sport hockey overtime and baseball dispersion registry values in Monte Carlo", () => {
    const { sandbox } = loadQuantEngine();
    const SIM = sandbox.SimModels;
    assert.ok(SIM && typeof SIM.runGameMonteCarloSimulator === "function");
    const baseOpts = {
      awayName: "Away", homeName: "Home", sportCat: "hockey", leagueCode: "NHL",
      projTotal: 6, expectedMargin: 0, baseSigma: 1.85, lamH: 3, lamA: 3, rho: 0,
      mktTotal: 6, trials: 2000, seedKey: "hockey-ot-config"
    };
    const lowOt = SIM.runGameMonteCarloSimulator(baseOpts, { SPORT_MODELS: { hockey: { otHomeEdge: 0.515, otDecisionProb: 0.6 } } });
    const highOt = SIM.runGameMonteCarloSimulator(baseOpts, { SPORT_MODELS: { hockey: { otHomeEdge: 0.58, otDecisionProb: 0.6 } } });
    assert.ok(highOt.mcWinProbHome > lowOt.mcWinProbHome, "hockey OT home edge must raise the home win probability");
    const bbOpts = {
      awayName: "Away", homeName: "Home", sportCat: "baseball", leagueCode: "MLB",
      projTotal: 9, expectedMargin: 0, baseSigma: 2.95, lamH: 4.5, lamA: 4.5, rho: null,
      mktTotal: 8.5, trials: 2000, seedKey: "baseball-dispersion"
    };
    const lowDisp = SIM.runGameMonteCarloSimulator(bbOpts, { SPORT_MODELS: { baseball: { overdispersionAlpha: 0 } } });
    const highDisp = SIM.runGameMonteCarloSimulator(bbOpts, { SPORT_MODELS: { baseball: { overdispersionAlpha: 0.6 } } });
    assert.notEqual(highDisp.mcOverProb, lowDisp.mcOverProb, "baseball dispersion registry value must affect the run distribution");
    assert.ok(Number.isFinite(highDisp.mcHome) && highDisp.mcHome > 0);
  });

  it("de-vigs 2-way and 3-way soccer markets accurately via noVigMultiWay", () => {
    const { QE } = loadQuantEngine();
    const [pA, pH] = QE.noVigMultiWay([-110, -110]);
    assert.ok(Math.abs(pA - 0.5) < 1e-6);
    assert.ok(Math.abs(pH - 0.5) < 1e-6);

    const [sA, sD, sH] = QE.noVigMultiWay([240, 230, 120]);
    assert.ok(Math.abs(sA + sD + sH - 1.0) < 1e-5);
    assert.ok(sH > sD && sH > sA);
  });

  it("computes overdispersed Negative Binomial PMF for MLB", () => {
    const { QE } = loadQuantEngine();
    const p4 = QE.negBinPMF(4, 4.5, 9.2);
    assert.ok(Number.isFinite(p4) && p4 > 0 && p4 < 1);
  });

  it("caps portfolio Kelly gross exposure at maxGrossExposure", () => {
    const { QE } = loadQuantEngine();
    const bets = Array.from({ length: 10 }, (_, i) => ({
      id: `b${i}`,
      gameId: `g${i}`,
      sport: "basketball",
      market: "Points",
      player: `Player ${i}`,
      team: `T${i}`,
      prob: 0.64,
      odds: -110,
      ev: 0.22,
      posteriorSd: 0.03
    }));
    const sized = QE.solvePortfolioKelly(bets, 0.25, 0.25);
    const totalPct = sized.reduce((acc, b) => acc + (b.portfolioKellyPct || 0), 0);
    assert.ok(totalPct <= 25.01, `Expected <= 25%, got ${totalPct}`);
    assert.ok(totalPct > 0);
  });

  it("freezes closing lines in pregameSnapshots when game is live or completed", () => {
    const { QE, state } = loadQuantEngine({
      scores: [
        {
          id: "g_live",
          sport: "basketball",
          league: "NBA",
          away: "LAL",
          home: "BOS",
          awayFull: "Los Angeles Lakers",
          homeFull: "Boston Celtics",
          startTimestamp: Date.now() - 1800_000,
          status: "Q3 5:12",
          statusState: "in",
          completed: false,
          awayMl: 250,
          homeMl: -310,
          homeSpread: -7.5,
          overUnder: 224.5
        }
      ],
      pregameSnapshots: {
        g_live: {
          openHomeMl: -150,
          openAwayMl: 130,
          openSpread: -3.0,
          closeHomeMl: -155,
          closeAwayMl: 135,
          closeSpread: -3.5,
          capturedAt: Date.now() - 7200_000
        }
      }
    });
    const evaluated = QE.evaluateAllMatchups(state.scores);
    assert.equal(evaluated.length, 1);
    assert.equal(state.pregameSnapshots.g_live.closeHomeMl, -155);
    assert.equal(state.pregameSnapshots.g_live.closeSpread, -3.5);
  });

  it("resolves numeric game startTimestamp on evaluated props for chronological sorting", () => {
    const tEarly = Date.now() + 3600_000;
    const tLate = Date.now() + 7200_000;
    const { QE, state } = loadQuantEngine({
      scores: [
        { id: "g1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", startTimestamp: tLate, status: "Scheduled", completed: false },
        { id: "g2", sport: "basketball", league: "NBA", away: "MIA", home: "NYK", startTimestamp: tEarly, status: "Scheduled", completed: false }
      ],
      props: [
        { id: "p1", gameId: "g1", sport: "basketball", league: "NBA", player: "Player Late", team: "LAL", matchup: "LAL @ BOS", market: "Points", line: 24.5, overOdds: -110, underOdds: -110 },
        { id: "p2", gameId: "g2", sport: "basketball", league: "NBA", player: "Player Early", team: "MIA", matchup: "MIA @ NYK", market: "Points", line: 21.5, overOdds: -110, underOdds: -110 }
      ]
    });
    QE.evaluateAllProps();
    assert.equal(state.props.find(p => p.id === "p1").startTimestamp, tLate);
    assert.equal(state.props.find(p => p.id === "p2").startTimestamp, tEarly);
    const sorted = [...state.props].sort((a, b) => a.startTimestamp - b.startTimestamp);
    assert.equal(sorted[0].id, "p2");
    assert.equal(sorted[1].id, "p1");
  });

  it("rejects synthetic datasets in BacktestHarness", () => {
    const { sandbox, root } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "backtest-harness.js"), "utf8"), sandbox);
    const BH = sandbox.window.BacktestHarness;
    const res = BH.runFullSuite(null);
    assert.equal(res.error ? true : false, true);
    assert.match(res.error, /Synthetic data is disabled/i);
  });

  it("models situational weather, altitude, and QB injury shocks via computeSituationalModifiers", () => {
    const { QE } = loadQuantEngine();
    QE.ratingStore.injuries.set("patrickmahomes", { team: "Kansas City Chiefs", position: "QB", statusCode: "out" });

    const windyColdNfl = QE.computeSituationalModifiers({
      sport: "football",
      home: "KC",
      homeFull: "Kansas City Chiefs",
      away: "BUF",
      awayFull: "Buffalo Bills",
      weather: { tempF: 18, windMph: 22, precip: true, isIndoor: false, isHighAltitude: false }
    }, "football");
    assert.ok(windyColdNfl.totalMult < 0.90, `expected <0.90 totalMult, got ${windyColdNfl.totalMult}`);
    assert.ok(windyColdNfl.passMult < 0.85, `expected <0.85 passMult, got ${windyColdNfl.passMult}`);
    assert.ok(windyColdNfl.logitAdj < -0.15, `expected negative home QB out logitAdj, got ${windyColdNfl.logitAdj}`);
    assert.ok(windyColdNfl.flags.some(f => /Wind 22mph/i.test(f)));
    assert.ok(windyColdNfl.flags.some(f => /Home QB OUT/i.test(f)));

    const indoorNfl = QE.computeSituationalModifiers({
      sport: "football",
      home: "DET",
      away: "MIN",
      weather: { tempF: 18, windMph: 25, precip: true, isIndoor: true, isHighAltitude: false }
    }, "football");
    assert.equal(indoorNfl.totalMult, 1.0);
    assert.equal(indoorNfl.passMult, 1.0);

    const coorsMlb = QE.computeSituationalModifiers({
      sport: "baseball",
      home: "COL",
      away: "LAD",
      weather: { isIndoor: false, isHighAltitude: true }
    }, "baseball");
    assert.ok(coorsMlb.totalMult >= 1.11, `expected Coors altitude boost, got ${coorsMlb.totalMult}`);
  });

  it("estimates prop/game correlations and shrinks correlated portfolio Kelly stakes", () => {
    const { QE } = loadQuantEngine();
    const qbPass = { gameId: "nfl_1", sport: "football", team: "KC", player: "Patrick Mahomes", market: "Pass Yards", side: "OVER", ev: 0.06, prob: 0.57, odds: -110 };
    const wrRec = { gameId: "nfl_1", sport: "football", team: "KC", player: "Travis Kelce", market: "Receiving Yards", side: "OVER", ev: 0.06, prob: 0.57, odds: -110 };
    const sameOpp = { gameId: "nfl_1", sport: "football", team: "KC", player: "Patrick Mahomes", market: "Pass Yards", side: "UNDER", ev: 0.06, prob: 0.57, odds: -110 };
    const otherGame = { gameId: "nfl_2", sport: "football", team: "BUF", player: "Josh Allen", market: "Pass Yards", side: "OVER", ev: 0.06, prob: 0.57, odds: -110 };

    const rQbWr = QE.estimateBetCorrelation(qbPass, wrRec);
    const rSameOpp = QE.estimateBetCorrelation(qbPass, sameOpp);
    const rCrossGame = QE.estimateBetCorrelation(qbPass, otherGame);

    assert.ok(rQbWr > 0.35, `expected positive QB-WR correlation, got ${rQbWr}`);
    assert.equal(rSameOpp, -0.95);
    assert.ok(rCrossGame > 0 && rCrossGame < 0.05, `expected small macro same-sport corr, got ${rCrossGame}`);

    const corrAlloc = QE.solvePortfolioKelly([qbPass, wrRec], 0.50, 0.25);
    const indepAlloc = QE.solvePortfolioKelly([qbPass, { ...wrRec, gameId: "nfl_other_game" }], 0.50, 0.25);
    const corrSum = corrAlloc.reduce((s, x) => s + x.portfolioKellyPct, 0);
    const indepSum = indepAlloc.reduce((s, x) => s + x.portfolioKellyPct, 0);
    assert.ok(corrSum < indepSum, `expected correlated sum (${corrSum}) < independent sum (${indepSum})`);
  });

  it("computes walk-forward ROI/CLV t-stats, p-values, and per-bet CLV records", () => {
    const { sandbox, state, root } = loadQuantEngine();
    // Stub browser globals expected by espn-historical-odds.js
    sandbox.window.fetch = async () => ({ ok: false, status: 404 });
    sandbox.fetch = sandbox.window.fetch;
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, "backtest-harness.js"), "utf8"), sandbox);

    const games = [];
    const snaps = {};
    const baseTs = Date.now() - 10 * 86400_000;
    for (let i = 0; i < 8; i++) {
      const id = `wf_${i}`;
      games.push({
        id,
        sport: "basketball",
        league: "NBA",
        away: i % 2 === 0 ? "LAL" : "MIA",
        home: i % 2 === 0 ? "BOS" : "NYK",
        awayFull: i % 2 === 0 ? "Los Angeles Lakers" : "Miami Heat",
        homeFull: i % 2 === 0 ? "Boston Celtics" : "New York Knicks",
        startTimestamp: baseTs + i * 86400_000,
        completed: true,
        homeScore: (i % 3 !== 0) ? 114 : 102,
        awayScore: (i % 3 !== 0) ? 101 : 108,
        hasRealMl: true, source: "ESPN",
        // Taken price must differ from the close, otherwise every CLV is 0
        // and the t-statistic is undefined (zero variance).
        homeMl: 130 + (i % 3) * 10,
        awayMl: -150 - (i % 3) * 10
      });
      snaps[id] = {
        openHomeMl: 145 + (i % 3) * 10,
        openAwayMl: -175,
        closeHomeMl: 130,
        closeAwayMl: -150,
        frozen: true
      };
    }
    state.pregameSnapshots = snaps;
    sandbox.window.EspnHistoricalOdds.configure({ getState: () => state });
    const bt = sandbox.window.EspnHistoricalOdds.runEspnWalkForwardBacktest(games, -50);
    assert.equal(bt.totalGames, 8);
    assert.ok(bt.bets >= 4, `expected >=4 bets, got ${bt.bets}`);
    assert.ok(Number.isFinite(bt.roiTStat), `expected finite roiTStat, got ${bt.roiTStat}`);
    assert.ok(bt.roiPValue >= 0 && bt.roiPValue <= 1, `expected valid roiPValue, got ${bt.roiPValue}`);
    assert.ok(Number.isFinite(bt.clvTStat), `expected finite clvTStat, got ${bt.clvTStat}`);
    assert.ok(Number.isFinite(bt.roiStdErr), `expected finite roiStdErr, got ${bt.roiStdErr}`);
    assert.ok(Array.isArray(bt.roiCi95) && bt.roiCi95.length === 2 && bt.roiCi95[0] <= bt.roiCi95[1]);
    assert.ok(Number.isFinite(bt.clvStdErr), `expected finite clvStdErr, got ${bt.clvStdErr}`);
    assert.ok(Array.isArray(bt.clvCi95) && bt.clvCi95.length === 2 && bt.clvCi95[0] <= bt.clvCi95[1]);
    assert.ok(Array.isArray(bt.clvRecords) && bt.clvRecords.length === bt.clvCount);
    assert.equal(bt.fdrControl.method, "benjamini-hochberg");
    assert.ok(bt.fdrControl.tests >= 3, "wider FDR must include overall + per-league hypotheses");
    assert.equal(bt.fdrControl.baseTests, 3);
    assert.equal(bt.widerFdr.baseTests, 3);
    assert.equal(bt.widerFdr.baseTests + bt.widerFdr.leagueHypotheses, bt.fdrControl.tests, "wider FDR counts must add up to the full hypothesis family");
    assert.ok(Array.isArray(bt.byLeague) && bt.byLeague.length >= 1, "per-league walk-forward rows are required");
    assert.equal(bt.byLeague[0].evaluationScope, "walk-forward-chronological");
    assert.ok(bt.byLeague[0].leakageGuard);
    assert.ok(bt.widerFdr && bt.widerFdr.applied === true && bt.widerFdr.tests === bt.fdrControl.tests);
    const expectedWider = sandbox.window.BacktestHarness.evaluateHypothesisFdr(bt.fdrControl.hypotheses, 0.05);
    const expectedRoi = expectedWider.byId["overall:roi"];
    const expectedClv = expectedWider.byId["overall:clv"];
    assert.equal(bt.fdrControl.roi.isSignificant, expectedRoi.isSignificant);
    assert.equal(bt.fdrControl.clv.isSignificant, expectedClv.isSignificant);
    assert.equal(bt.roiFdrSignificant, expectedRoi.isSignificant);
    assert.equal(bt.clvFdrSignificant, expectedClv.isSignificant);
    assert.equal(bt.roiFdrQValue, expectedRoi.qValue);
    assert.equal(bt.clvFdrQValue, expectedClv.qValue);
    const customAlpha = sandbox.window.EspnHistoricalOdds.runEspnWalkForwardBacktest(games, -50, { fdrAlpha: 0.01 });
    assert.equal(customAlpha.fdrControl.alpha, 0.01);
    assert.equal(bt.executionModel.slippageHaircutPct, 0.005);
    assert.equal(bt.datasetSource, "custom");
    const sigBase = bt.datasetSignature;
    const sigOdds = sandbox.window.QuantEngine.backtestDatasetSignature(
      games.map(g => ({ ...g, homeMl: Number(g.homeMl) - 100 })),
      { pregameSnapshots: snaps, bbWeight: state.settings.bbWeight, kellyMult: state.settings.kellyMult, minEdge: -50 }
    );
    const sigWeight = sandbox.window.QuantEngine.backtestDatasetSignature(
      games, { pregameSnapshots: snaps, bbWeight: 0.5, kellyMult: state.settings.kellyMult, minEdge: -50 }
    );
    assert.notEqual(sigBase, sigOdds, "Signature must change when moneylines change");
    assert.notEqual(sigBase, sigWeight, "Signature must change when model blend settings change");
    assert.equal(bt.dsrMetrics.sharpeBasis, "per-bet");
    assert.equal(bt.dsrMetrics.observations, bt.bets);
    assert.ok(bt.bets >= 5, `expected >=5 bets for DSR coverage, got ${bt.bets}`);
    assert.ok(Number.isFinite(bt.dsrMetrics.dsr), `expected finite DSR, got ${bt.dsrMetrics.dsr}`);
    const noSlip = sandbox.window.EspnHistoricalOdds.runEspnWalkForwardBacktest(games, -50, { slippageHaircutPct: 0 });
    const highSlip = sandbox.window.EspnHistoricalOdds.runEspnWalkForwardBacktest(games, -50, { slippageHaircutPct: 0.02 });
    assert.ok(highSlip.flatRoiPct < noSlip.flatRoiPct, `Slippage must lower ROI (${highSlip.flatRoiPct} vs ${noSlip.flatRoiPct})`);
  });

  it("computes cross-book line shopping deltas via buildEvaluatedProps", () => {
    const { QE } = loadQuantEngine();
    const props = [
      { id: "p1", sport: "basketball", league: "NBA", player: "Nikola Jokic", team: "DEN", matchup: "DEN @ LAL", market: "Points", line: 26.5, overOdds: -130, underOdds: -130, sportsbook: "ESPN BET" },
      { id: "p2", sport: "basketball", league: "NBA", player: "Nikola Jokic", team: "DEN", matchup: "DEN @ LAL", market: "Points", line: 26.5, overOdds: -105, underOdds: -105, sportsbook: "DraftKings" }
    ];
    const out = QE.buildEvaluatedProps(props);
    const p1 = out.find(p => p.id === "p1");
    assert.ok(p1);
    const p2 = out.find(p => p.id === "p2");
    assert.ok(p1.bestBook && p2.bestBook);
    assert.ok(Math.max(p1.lineShopDeltaCents || 0, p2.lineShopDeltaCents || 0) > 0);
  });

  it("round-trips Bet Ledger CSV via ImportExportUtils", () => {
    const ie = require("../import-export.js");
    const sample = [{
      id: "led-1", createdAt: "2026-12-11T12:00:00Z", type: "MARKET",
      sport: "basketball", league: "NBA", gameId: "401", matchup: "BOS @ NYK",
      selection: "BOS ML", side: "HOME", line: null, odds: -135, fairOdds: -150,
      modelProb: 0.6, evPct: 4.5, stakeUnits: 1.5, sportsbook: "DraftKings",
      status: "WIN", pnlUnits: 1.11, closingOdds: -145, clvPct: 1.8
    }];
    const csv = ie.formatLedgerCsv(sample);
    const parsed = ie.parseLedgerCsv(csv);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].selection, "BOS ML");
    assert.equal(parsed[0].odds, -135);
    assert.equal(parsed[0].pnlUnits, 1.11);
  });

  it("includes situationalCalibration in runEspnWalkForwardBacktest", () => {
    const { sandbox, state } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "espn-historical-odds.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    EHO.configure({ getState: () => state });
    const games = [
      { id: "s1", source: "ESPN", sport: "football", league: "NFL", home: "BUF", away: "MIA", homeFull: "Buffalo Bills", awayFull: "Miami Dolphins", homeScore: 24, awayScore: 10, completed: true, startTimestamp: 1700000000000, homeMl: -130, awayMl: 110, weather: { windMph: 22, tempF: 28, isIndoor: false } },
      { id: "s2", source: "ESPN", sport: "baseball", league: "MLB", home: "COL", away: "LAD", homeFull: "Colorado Rockies", awayFull: "Los Angeles Dodgers", homeScore: 8, awayScore: 6, completed: true, startTimestamp: 1700100000000, homeMl: 140, awayMl: -160, weather: { isHighAltitude: true } }
    ];
    const bt = EHO.runEspnWalkForwardBacktest(games, 0);
    assert.ok(bt.situationalCalibration);
    assert.ok(typeof bt.situationalCalibration.weather.recommendedScale === "number");
    assert.ok(typeof bt.situationalCalibration.altitude.recommendedScale === "number");
    assert.equal(bt.fdrControl.method, "benjamini-hochberg", "FDR must work without BacktestHarness loaded");
    assert.equal(bt.fdrControl.tests, 3, "only overall hypotheses enter BH when every league fails the sample gate");
    assert.equal(bt.byLeague.length, 2, "each league gets its own walk-forward row");
    assert.ok(bt.byLeague.every(r => r.sampleGate && r.sampleGate.passed === false), "tiny leagues must fail the sample gate");
    assert.ok(bt.byLeague.every(r => r.roiFdrQValue === null && r.clvFdrQValue === null && r.brierFdrQValue === null), "gated-out leagues must not get FDR q-values");
  });

  it("extracts player stats from boxscore.players and team efficiency from boxscore.teams", () => {
    const { QE, state, sandbox, root } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    EHO.configure({
      getState: () => state,
      ratingStore: QE.ratingStore,
      canonicalTeamKey: QE.canonicalTeamKey,
      normalizeTeamKey: QE.normalizeTeamKey,
      canonicalPlayerKey: QE.canonicalPlayerKey,
      parseStatNumericValue: QE.parseStatNumericValue,
      recordPlayerStatSample: QE.recordPlayerStatSample,
      buildTeamAndPropFeatureStore: QE.buildTeamAndPropFeatureStore,
      log: () => {}
    });
    const sampleSummary = {
      header: { id: "401999111" },
      predictor: { homeTeam: { gameProjection: 64.5 } },
      boxscore: {
        players: [{
          team: { displayName: "Boston Celtics", abbreviation: "BOS" },
          statistics: [{
            labels: ["PTS", "REB", "AST"],
            athletes: [{ athlete: { id: "42", displayName: "Jayson Tatum" }, stats: ["31", "9", "5"] }]
          }]
        }],
        teams: [{
          team: { displayName: "Boston Celtics", abbreviation: "BOS" },
          statistics: [
            { name: "fieldGoalPct", displayValue: "51.4" },
            { name: "threePointFieldGoalPct", displayValue: "41.2" },
            { name: "turnovers", displayValue: "10" },
            { name: "totalRebounds", displayValue: "46" }
          ]
        }, {
          team: { displayName: "Miami Heat", abbreviation: "MIA" },
          statistics: [
            { name: "fieldGoalPct", displayValue: "43.1" },
            { name: "threePointFieldGoalPct", displayValue: "33.0" },
            { name: "turnovers", displayValue: "15" },
            { name: "totalRebounds", displayValue: "38" }
          ]
        }]
      }
    };
    const pCount = EHO.parseEspnBoxScoreJson(sampleSummary, "basketball", "NBA");
    const tCount = EHO.parseEspnTeamBoxStatsJson(sampleSummary, "basketball", "NBA");
    assert.equal(pCount, 3);
    assert.equal(tCount, 2);
    assert.ok(QE.ratingStore.teamEfficiency.has("basketball|bostonceltics"));
    assert.ok(QE.ratingStore.espnPredictor.get("basketball|401999111").homeProb > 0.64);
  });

  it("removes home-field advantage on neutralSite games and applies team efficiency/splits", () => {
    const { QE } = loadQuantEngine();
    const baseGame = { id: "g_hfa", sport: "basketball", league: "NBA", home: "BOS", homeFull: "Boston Celtics", away: "MIA", awayFull: "Miami Heat", homeMl: -110, awayMl: -110, hasRealMl: true, neutralSite: false };
    const neutGame = { ...baseGame, id: "g_neut", neutralSite: true };
    const res = QE.evaluateAllMatchups([baseGame, neutGame]);
    const evalHome = res.find(r => r.id === "g_hfa");
    const evalNeut = res.find(r => r.id === "g_neut");
    assert.ok(evalHome?.sim && evalNeut?.sim && evalHome.sim.probHome > evalNeut.sim.probHome, "Neutral site should remove home-court advantage");
  });

  it("P0-1: solves equal-mean/var portfolio Kelly to 0.25 each and guards aliased projectCappedSimplex", () => {
    const { QE } = loadQuantEngine();
    assert.throws(() => {
      const arr = [0.6, 0.6];
      QE.projectCappedSimplex(arr, [0, 1], [0.5, 0.5], 1.0, arr);
    }, /must differ/);
    const out1 = new Array(4).fill(0);
    QE.projectCappedSimplex([0.4, 0.4, 0.4, 0.4], [0, 1, 2, 3], [0.5, 0.5, 0.5, 0.5], 1.0, out1);
    assert.ok(Math.abs(out1.reduce((a, b) => a + b, 0) - 1.0) < 1e-9);
    for (const w of out1) assert.ok(Math.abs(w - 0.25) < 1e-9);
    const out2 = new Array(4).fill(0);
    QE.projectCappedSimplex([0.9, 0.3, 0.3, 0.3], [0, 1, 2, 3], [0.5, 0.5, 0.5, 0.5], 1.0, out2);
    assert.ok(Math.abs(out2[0] - 0.5) < 1e-9);
    assert.ok(Math.abs(out2.reduce((a, b) => a + b, 0) - 1.0) < 1e-9);
    const legs = [1, 2, 3, 4].map(i => ({
      id: `leg_${i}`, gameId: `g_${i}`, sport: "basketball", player: `P${i}`, market: "Points",
      prob: 0.70, odds: 100, ev: 0.40, posteriorSd: 0.01
    }));
    const res = QE.solvePortfolioKelly(legs, 1.0, 1.0);
    const weights = res.map(r => r.portfolioKellyPct / 100);
    assert.ok(weights.every(w => Math.abs(w - weights[0]) < 1e-6));
  });

  it("P0-2: includes market in computePropOverUnderProb cache key", () => {
    const { QE } = loadQuantEngine();
    const a = QE.computePropOverUnderProb({ line: 2.5, projection: 2.5, sd: 1.2, market: "FG Made", sport: "basketball" });
    const b = QE.computePropOverUnderProb({ line: 2.5, projection: 2.5, sd: 1.2, market: "Quarters with 2+", sport: "basketball" });
    assert.notEqual(a.overProb, b.overProb);
  });

  it("P0-3: returns null for missing odds and prices only the available side when one side lacks a price", () => {
    const { QE } = loadQuantEngine();
    assert.equal(QE.impliedProb(null), null);
    assert.equal(QE.decimalFromAmerican(null), null);
    QE.recordPlayerStatSample({ player: "Test Player", sport: "basketball", league: "NBA", marketKey: "Points", value: 26, sampleKey: "g1" });
    QE.recordPlayerStatSample({ player: "Test Player", sport: "basketball", league: "NBA", marketKey: "Points", value: 28, sampleKey: "g2" });
    const [oneSide] = QE.buildEvaluatedProps([{
      id: "p_one_side", player: "Test Player", team: "BOS", sport: "basketball", league: "NBA",
      market: "Points", line: 24.5, overOdds: -110, underOdds: null, sportsbook: "TestBook"
    }]);
    assert.equal(oneSide.underOdds, null, "missing under price must stay null");
    assert.notEqual(oneSide.playRec, "NO PRICE", "available over side must still be priced");
    assert.ok(oneSide.breakEvenProb > 0.51 && oneSide.breakEvenProb < 0.54);
    const [noPrice] = QE.buildEvaluatedProps([{
      id: "p_no_side", player: "Test Player", team: "BOS", sport: "basketball", league: "NBA",
      market: "Points", line: 24.5, overOdds: null, underOdds: null, sportsbook: "TestBook"
    }]);
    assert.equal(noPrice.evPct, null);
    assert.equal(noPrice.propKelly, 0);
    assert.equal(noPrice.edgePct, null);
    assert.equal(noPrice.playRec, "NO PRICE");
  });

  it("keeps missing ESPN spread prices null instead of fabricating -110", async () => {
    const { state, sandbox, root } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    EHO.configure({ getState: () => state, log: () => {} });

    // Scoreboard parser: spread line exists, spread prices are missing.
    const scoreboard = {
      events: [{
        id: "401700001", date: "2025-01-15T00:30:00Z", name: "BOS at NYK", shortName: "BOS @ NYK",
        status: { type: { state: "pre", completed: false, description: "Scheduled" } },
        competitions: [{
          id: "401700001",
          competitors: [
            { id: "18", homeAway: "home", team: { id: "18", abbreviation: "NYK", displayName: "New York Knicks", name: "New York Knicks" }, score: "0", records: [{ summary: "20-10" }] },
            { id: "2", homeAway: "away", team: { id: "2", abbreviation: "BOS", displayName: "Boston Celtics", name: "Boston Celtics" }, score: "0", records: [{ summary: "22-8" }] }
          ],
          status: { type: { state: "pre", completed: false, description: "Scheduled", shortDetail: "Scheduled", detail: "Scheduled" }, displayClock: "0:00", period: 0 },
          odds: [{ provider: { id: "58", name: "ESPN BET" }, homeTeamOdds: { moneyLine: -150 }, awayTeamOdds: { moneyLine: 130 }, spread: -3.5, overUnder: 224.5 }]
        }]
      }]
    };
    const parsed = EHO.parseEspnScoreboard(scoreboard, "basketball", "NBA", "nba");
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].homeSpread, -3.5);
    assert.equal(parsed[0].homeSpreadOdds, null);
    assert.equal(parsed[0].awaySpreadOdds, null);

    // Core v2 odds fetcher: missing prices stay null, real prices are kept.
    sandbox.AbortController = AbortController;
    sandbox.setTimeout = setTimeout;
    sandbox.clearTimeout = clearTimeout;
    sandbox.URL = URL;
    sandbox.fetch = async () => ({
      ok: true, status: 200,
      json: async () => ({
        items: [
          {
            provider: { id: "58", name: "ESPN BET" },
            homeTeamOdds: { moneyLine: -150 }, awayTeamOdds: { moneyLine: 130 },
            pointSpread: { home: { close: { line: -3.5 } }, away: { close: { line: 3.5 } } }, overUnder: 224.5
          },
          {
            provider: { id: "41", name: "DraftKings" },
            homeTeamOdds: { moneyLine: -150, spreadOdds: -105 }, awayTeamOdds: { moneyLine: 130, spreadOdds: -115 },
            pointSpread: { home: { close: { line: -3.5 } }, away: { close: { line: 3.5 } } }, overUnder: 224.5,
            propBets: { $ref: "http://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/401700001/competitions/401700001/odds/41/propBets" }
          }
        ]
      })
    });
    const books = await EHO.fetchEspnEventOdds(
      { id: "401700001", espnEventId: "401700001", espnCompId: "401700001", home: "NYK", away: "BOS", sport: "basketball", homeSpread: -3.5 },
      { sport: "basketball", league: "nba" }
    );
    assert.equal(books.length, 2);
    assert.equal(books[0].spread, -3.5);
    assert.equal(books[0].homeSpreadOdds, null);
    assert.equal(books[0].awaySpreadOdds, null);
    assert.equal(books[1].homeSpreadOdds, -105);
    assert.equal(books[1].awaySpreadOdds, -115);
    assert.equal(books[0].hasPropBets, false);
    assert.equal(books[1].hasPropBets, true);
  });

  it("P0-4: clears injuries, teamInjuries, and lineups in resetEngine", () => {
    const { QE } = loadQuantEngine();
    QE.ratingStore.injuries.set("k1", { player: "A" });
    QE.ratingStore.injuries.set("k2", { player: "B" });
    QE.ratingStore.teamInjuries.set("basketball:bos", { outCount: 1, doubtfulCount: 0 });
    QE.ratingStore.lineups.set("l1", { player: "C" });
    QE.resetEngine();
    assert.equal(QE.ratingStore.injuries.size, 0);
    assert.equal(QE.ratingStore.teamInjuries.size, 0);
    assert.equal(QE.ratingStore.lineups.size, 0);
  });

  it("P0-5: computes zero CLV on symmetric -110/-110 open and close in BacktestHarness", () => {
    const { QE, sandbox, root } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "backtest-harness.js"), "utf8"), sandbox);
    const BH = sandbox.window.BacktestHarness;
    const games = [
      { id: "g1", sport: "basketball", home: "BOS", away: "MIA", homeScore: 110, awayScore: 100, openHomeOdds: -110, openAwayOdds: -110, closeHomeOdds: -110, closeAwayOdds: -110, startTimestamp: 1000, source: "ESPN" },
      { id: "g2", sport: "basketball", home: "LAL", away: "DEN", homeScore: 105, awayScore: 102, openHomeOdds: -110, openAwayOdds: -110, closeHomeOdds: -110, closeAwayOdds: -110, startTimestamp: 2000, source: "ESPN" }
    ];
    const res = BH.runMatchupBacktest(games, { evThreshold: -1 });
    assert.ok(Math.abs(res.avgClv) < 1e-9, `Expected avgClv ~ 0, got ${res.avgClv}`);
  });

  it("P0-8: getEmpiricalBinConfidence does not inflate 0.50 above 50", () => {
    const { QE } = loadQuantEngine();
    assert.ok(QE.getEmpiricalBinConfidence(0.5) <= 50);
  });

  it("P1-13: parseEspnPropBetDetail preserves team & espnAthleteId with null missing odds", async () => {
    const { QE, state, sandbox, root } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    EHO.configure({
      getState: () => state, ratingStore: QE.ratingStore,
      canonicalTeamKey: QE.canonicalTeamKey, normalizeTeamKey: QE.normalizeTeamKey,
      canonicalPlayerKey: QE.canonicalPlayerKey, parseStatNumericValue: QE.parseStatNumericValue,
      recordPlayerStatSample: QE.recordPlayerStatSample, buildTeamAndPropFeatureStore: QE.buildTeamAndPropFeatureStore,
      log: () => {}
    });
    const prop = await EHO.parseEspnPropBetDetail(
      { id: "99", athlete: { id: "3945274", displayName: "Jayson Tatum" }, team: { displayName: "Boston Celtics" }, type: { text: "Points" }, currentTarget: { displayValue: "27.5" } },
      { id: "g1", away: "MIA", home: "BOS", homeFull: "Boston Celtics", league: "NBA" },
      { sport: "basketball", label: "NBA", league: "nba" },
      "58", "ESPN BET", 0
    );
    assert.equal(prop.team, "Boston Celtics");
    assert.equal(prop.espnAthleteId, "3945274");
    assert.equal(prop.overOdds, null);
    assert.equal(prop.underOdds, null);
  });

  it("P1-13: refreshEspnSinglePlayer disambiguates by teamHint and rejects ambiguous multi-match without teamHint", async () => {
    const { QE, state, sandbox, root } = loadQuantEngine();
    const fetchedUrls = [];
    sandbox.AbortController = AbortController;
    sandbox.setTimeout = setTimeout;
    sandbox.clearTimeout = clearTimeout;
    sandbox.URL = URL;
    sandbox.encodeURIComponent = encodeURIComponent;
    sandbox.fetch = async (url) => {
      fetchedUrls.push(String(url));
      if (String(url).includes("/apis/common/v3/search")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              { id: "111", displayName: "Josh Allen", sport: "football", league: "nfl", team: { displayName: "Buffalo Bills", abbreviation: "BUF" } },
              { id: "222", displayName: "Josh Allen", sport: "football", league: "nfl", team: { displayName: "Jacksonville Jaguars", abbreviation: "JAX" } }
            ]
          })
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    };
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    EHO.configure({
      getState: () => state, ratingStore: QE.ratingStore,
      canonicalTeamKey: QE.canonicalTeamKey, normalizeTeamKey: QE.normalizeTeamKey,
      canonicalPlayerKey: QE.canonicalPlayerKey, parseStatNumericValue: QE.parseStatNumericValue,
      recordPlayerStatSample: QE.recordPlayerStatSample, buildTeamAndPropFeatureStore: QE.buildTeamAndPropFeatureStore,
      log: () => {}
    });

    // Without teamHint: ambiguous -> should NOT hit athlete #111 or #222 gamelog
    const noTeamRes = await EHO.refreshEspnSinglePlayer("Josh Allen", "football", "NFL", "");
    assert.equal(noTeamRes, false);
    assert.ok(fetchedUrls.some(u => u.includes("/apis/common/v3/search")));
    assert.equal(fetchedUrls.some(u => u.includes("/athletes/")), false);

    // With teamHint: should resolve athlete #222 (Jacksonville Jaguars)
    fetchedUrls.length = 0;
    await EHO.refreshEspnSinglePlayer("Josh Allen", "football", "NFL", "Jacksonville Jaguars");
    assert.ok(fetchedUrls.some(u => u.includes("/athletes/222/")));
    assert.equal(fetchedUrls.some(u => u.includes("/athletes/111/")), false);
  });

  it("P1-13b: refreshEspnSinglePlayer reads prior season from ESPN filters and skips missing prior seasons", async () => {
    const { QE, state, sandbox, root } = loadQuantEngine();
    const calls = [];
    sandbox.AbortController = AbortController;
    sandbox.setTimeout = setTimeout;
    sandbox.clearTimeout = clearTimeout;
    sandbox.URL = URL;
    sandbox.encodeURIComponent = encodeURIComponent;
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    sandbox.fetch = async (url) => {
      const u = String(url);
      calls.push(u);
      if (u.includes("/athletes/777/gamelog?season=2026")) {
        return ok({ labels: ["G"], seasonTypes: [{ categories: [{ labels: ["G"], events: [{ eventId: "e1", stats: ["2"] }] }] }] });
      }
      if (u.includes("/athletes/777/gamelog")) {
        return ok({ filters: [{ name: "season", value: "2027", options: [{ value: "2027", displayValue: "2026-27" }, { value: "2026", displayValue: "2025-26" }] }] });
      }
      if (u.includes("/athletes/888/gamelog")) {
        return ok({ filters: [{ name: "season", value: "2027", options: [{ value: "2027", displayValue: "2026-27" }] }] });
      }
      return ok({});
    };
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    EHO.configure({
      getState: () => state, ratingStore: QE.ratingStore,
      canonicalTeamKey: QE.canonicalTeamKey, normalizeTeamKey: QE.normalizeTeamKey,
      canonicalPlayerKey: QE.canonicalPlayerKey, parseStatNumericValue: QE.parseStatNumericValue,
      recordPlayerStatSample: QE.recordPlayerStatSample, buildTeamAndPropFeatureStore: QE.buildTeamAndPropFeatureStore,
      log: () => {}
    });
    const withPrior = await EHO.refreshEspnSinglePlayer("Prior Player", "hockey", "NHL", "New York Rangers", "777");
    assert.equal(withPrior, true);
    assert.ok(calls.some(u => u.includes("/athletes/777/gamelog?season=2026")));
    assert.equal(calls.some(u => u.includes("/athletes/777/gamelog?season=2025")), false);
    calls.length = 0;
    const noPrior = await EHO.refreshEspnSinglePlayer("Rookie Player", "hockey", "NHL", "New York Rangers", "888");
    assert.equal(noPrior, false);
    assert.ok(calls.some(u => u.includes("/athletes/888/gamelog")));
    assert.equal(calls.some(u => u.includes("/athletes/888/gamelog?season=")), false);
  });

  it("parseEspnPropBetDetail extracts line from current.target and odds from alternateDisplayValue", async () => {
    const { QE, state, sandbox, root } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    EHO.configure({
      getState: () => state, ratingStore: QE.ratingStore,
      canonicalTeamKey: QE.canonicalTeamKey, normalizeTeamKey: QE.normalizeTeamKey,
      canonicalPlayerKey: QE.canonicalPlayerKey, parseStatNumericValue: QE.parseStatNumericValue,
      recordPlayerStatSample: QE.recordPlayerStatSample, buildTeamAndPropFeatureStore: QE.buildTeamAndPropFeatureStore,
      log: () => {}
    });
    const prop = await EHO.parseEspnPropBetDetail(
      {
        id: "101",
        athlete: { id: "3945274", displayName: "Jayson Tatum" },
        team: { displayName: "Boston Celtics" },
        type: { text: "Points" },
        current: {
          target: { displayValue: "28.5" },
          over: { alternateDisplayValue: "-115" },
          under: { alternateDisplayValue: "-105" }
        }
      },
      { id: "g1", away: "MIA", home: "BOS", homeFull: "Boston Celtics", league: "NBA" },
      { sport: "basketball", label: "NBA", league: "nba" },
      "58", "ESPN BET", 0
    );
    assert.ok(prop);
    assert.equal(prop.line, 28.5);
    assert.equal(prop.overOdds, -115);
    assert.equal(prop.underOdds, -105);
  });

  it("buildEvaluatedProps does not build sharpAnchorMap from one-sided sharp props", () => {
    const { QE, state } = loadQuantEngine({
      props: [
        { id: "dk-one", player: "Nikola Jokic", team: "Denver Nuggets", matchup: "DEN @ LAL", sport: "basketball", league: "NBA", market: "Points", line: 28.5, overOdds: -250, underOdds: null, sportsbook: "DraftKings" },
        { id: "pp-one", player: "Nikola Jokic", team: "Denver Nuggets", matchup: "DEN @ LAL", sport: "basketball", league: "NBA", market: "Points", line: 28.5, overOdds: null, underOdds: null, sportsbook: "PrizePicks" }
      ]
    });
    QE.recordPlayerStatSample({ player: "Nikola Jokic", sport: "basketball", league: "NBA", marketKey: "Points", value: 30, sampleKey: "g1" });
    QE.recordPlayerStatSample({ player: "Nikola Jokic", sport: "basketball", league: "NBA", marketKey: "Points", value: 27, sampleKey: "g2" });
    const out = QE.buildEvaluatedProps([
      ...state.props,
      { id: "pp-two", sportsbook: "PrizePicks", player: "Nikola Jokic", team: "Denver Nuggets", matchup: "DEN @ LAL", sport: "basketball", league: "NBA", market: "Points", line: 28.5, overOdds: -110, underOdds: -110 }
    ]);
    assert.equal(out.length, 3);
    assert.equal(out[1].playRec, "NO PRICE", "a prop with no prices stays unpriced");
    const ppTwo = out.find(p => p.id === "pp-two");
    assert.ok(Math.abs(ppTwo.nvOver - 0.5) < 1e-6, "one-sided sharp prop must not seed sharpAnchorMap");
  });

  it("uses EMPIRICAL_SHRINKAGE in simulateCorrelatedPropsCopula when shared keyed game logs exist", () => {
    const { QE } = loadQuantEngine();
    for (let i = 1; i <= 7; i++) {
      QE.recordPlayerStatSample({
        player: "Player Alpha", team: "LAL", sport: "basketball", league: "NBA",
        marketKey: "Points", value: 20 + i * 2, sampleKey: `g${i}`
      });
      QE.recordPlayerStatSample({
        player: "Player Beta", team: "LAL", sport: "basketball", league: "NBA",
        marketKey: "Assists", value: 4 + i, sampleKey: `g${i}`
      });
    }
    const res = QE.simulateCorrelatedPropsCopula([
      { player: "Player Alpha", team: "LAL", gameId: "g99", sport: "basketball", market: "Points", line: 24.5, projection: 26, sd: 5, side: "OVER" },
      { player: "Player Beta", team: "LAL", gameId: "g99", sport: "basketball", market: "Assists", line: 6.5, projection: 7.5, sd: 2.5, side: "OVER" }
    ], { trials: 500, seedKey: "emp-copula-test" });
    assert.equal(res.correlationSource, "EMPIRICAL_SHRINKAGE");
    assert.equal(res.empiricalPairs, 1);
    assert.ok(res.jointWinProb > res.independentProb);
  });

  it("gates runEspnPropCalibration at >= 30 held-out prop samples and fits when met", () => {
    const { QE } = loadQuantEngine();
    // Below threshold: 1 player with 8 games => 4 held-out samples (< 30)
    for (let i = 1; i <= 8; i++) {
      QE.recordPlayerStatSample({
        player: "Solo Scorer", team: "BOS", sport: "basketball", league: "NBA",
        marketKey: "Points", value: 18 + (i % 4) * 3, sampleKey: `solo-${i}`
      });
    }
    const unfitted = QE.runEspnPropCalibration({ log: false });
    assert.ok(unfitted.sampleCount < 30);
    assert.equal(unfitted.temp, 1.0);
    assert.equal(QE.calibratePropProbability(0.62, "basketball"), 0.62);

    // Seed 9 more players x 10 games (4 held-out each => 36+ total held-out samples)
    for (let p = 1; p <= 9; p++) {
      for (let g = 1; g <= 10; g++) {
        QE.recordPlayerStatSample({
          player: `Prop Player ${p}`, team: "BOS", sport: "basketball", league: "NBA",
          marketKey: "Points", value: 15 + ((g + p) % 6) * 2.5, sampleKey: `pp-${p}-${g}`
        });
      }
    }
    const fitted = QE.runEspnPropCalibration({ log: false });
    assert.ok(fitted.sampleCount >= 30);
    assert.match(fitted.sourceLabel, /^Held-Out Props/);
    assert.ok(Number.isFinite(fitted.brierCal));
    assert.equal(fitted.sampleGate.passed, true, "Held-out prop calibration must pass the production gate");
    assert.ok(fitted.holdoutCount >= 10, "Production prop calibration must be scored on held-out predictions");
    assert.match(fitted.evaluationScope, /^out-of-sample/);
    assert.ok(Number.isFinite(fitted.logLossCal));
  });

  it("models Student-t copula tail dependence by default and increases extreme joint tail probability over Gaussian", () => {
    const { QE } = loadQuantEngine();
    const tailLegs = [
      { player: "Tail A", team: "LAL", gameId: "g-tail", sport: "basketball", market: "Points", line: 34.5, projection: 24, sd: 6, side: "OVER" },
      { player: "Tail B", team: "BOS", gameId: "g-tail", sport: "basketball", market: "Points", line: 34.5, projection: 24, sd: 6, side: "OVER" }
    ];
    const tRes = QE.simulateCorrelatedPropsCopula(tailLegs, { trials: 12000, df: 3, seedKey: "tail-test" });
    const gRes = QE.simulateCorrelatedPropsCopula(tailLegs, { trials: 12000, df: null, seedKey: "tail-test" });
    assert.equal(tRes.copulaFamily, "STUDENT_T");
    assert.equal(tRes.df, 3);
    assert.equal(gRes.copulaFamily, "GAUSSIAN");
    assert.ok(tRes.jointWinProb > gRes.jointWinProb, `Expected Student-t tail joint prob (${tRes.jointWinProb}) > Gaussian (${gRes.jointWinProb})`);
    assert.ok(Math.abs(tRes.legWinProbs[0] - tRes.targetLegWinProbs[0]) < 0.015);
  });

  it("audit v3: guards solvePortfolioKelly, excludes ties/soccer/missing-open-odds in BacktestHarness, and honors explicit bestOf", () => {
    const { QE, sandbox, root } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "backtest-harness.js"), "utf8"), sandbox);
    const BH = sandbox.window.BacktestHarness;

    assert.equal(QE.solvePortfolioKelly([{ id: "1", prob: 0.6, odds: -110, ev: 0.1 }], 0.25, 0).length, 0);
    assert.equal(QE.solvePortfolioKelly([{ id: "1", prob: 0.6, odds: -110, ev: 0.1 }], 0.25, NaN).length, 0);

    const bhRes = BH.runMatchupBacktest([
      { id: "tie", sport: "football", home: "KC", away: "BUF", homeScore: 20, awayScore: 20, openHomeOdds: -110, openAwayOdds: -110, dateMs: 1000 },
      { id: "soc", sport: "soccer", home: "ARS", away: "CHE", homeScore: 2, awayScore: 1, openHomeOdds: 120, openAwayOdds: 210, dateMs: 2000 },
      { id: "no-open", sport: "basketball", home: "BOS", away: "MIA", homeScore: 110, awayScore: 100, closeHomeOdds: -120, closeAwayOdds: 100, dateMs: 3000 }
    ]);
    assert.equal(bhRes.count, 0);

    const propRes = BH.runPropBacktest([
      { player: "Test", market: "Points", sport: "basketball", line: 20, actual: 20, history: [18, 22, 19, 21] }
    ]);
    assert.equal(propRes.count, 0);

    const tBo3 = QE.runEnsembleSimulationForMatchup({
      awayName: "Player A", homeName: "Player B", sportCat: "tennis", leagueCode: "Wimbledon",
      baseProbHome: 0.6, gameObj: { id: "t1", name: "Wimbledon Women", bestOf: 3 }
    });
    const tBo5 = QE.runEnsembleSimulationForMatchup({
      awayName: "Player A", homeName: "Player B", sportCat: "tennis", leagueCode: "Wimbledon",
      baseProbHome: 0.6, gameObj: { id: "t2", name: "Wimbledon Men", bestOf: 5 }
    });
    // Both series lengths must preserve the same match-level input probability.
    // The old code mapped a fixed point probability, so Bo5 always amplified the edge.
    assert.ok(Math.abs(tBo5.probHome - tBo3.probHome) < 0.02, `Expected Bo3 and Bo5 to agree, got ${tBo3.probHome} vs ${tBo5.probHome}`);
    assert.ok(tBo3.probHome > 0.5, `Expected the 0.60 tennis input to stay a favorite, got ${tBo3.probHome}`);
    // Prove the Bo5 path uses its own chain. For one target match probability,
    // Bo3 and Bo5 need different point probabilities, and each inverse must
    // round-trip through its own chain only.
    const SIM = require(path.join(__dirname, "..", "sim-models.js"));
    const target = 0.75;
    const pPoint3 = SIM.tennisPointProbFromMatch(target, false);
    const pPoint5 = SIM.tennisPointProbFromMatch(target, true);
    assert.ok(Math.abs(pPoint5 - pPoint3) > 1e-3, `Bo5 must use a different point probability, got ${pPoint3} vs ${pPoint5}`);
    assert.ok(Math.abs(SIM.tennisMatchProbFromPoint(pPoint3, false) - target) < 1e-3, "Bo3 inverse must round-trip through the Bo3 chain");
    assert.ok(Math.abs(SIM.tennisMatchProbFromPoint(pPoint5, true) - target) < 1e-3, "Bo5 inverse must round-trip through the Bo5 chain");
    assert.ok(Math.abs(SIM.tennisMatchProbFromPoint(pPoint5, false) - target) > 5e-3, "Bo5 point probability must not be reused with the Bo3 chain");
  });

  it("fits Dixon-Coles soccer model via MlRatings without ReferenceError on canonicalTeamKey or getLeagueScoringBaseline", () => {
    const now = Date.now();
    const { QE } = loadQuantEngine({
      scores: [
        { id: "s1", sport: "soccer", league: "EPL", home: "ARS", away: "CHE", homeFull: "Arsenal", awayFull: "Chelsea", homeScore: 2, awayScore: 1, status: "Final", completed: true, startTimestamp: now - 86400000 * 4, source: "ESPN" },
        { id: "s2", sport: "soccer", league: "EPL", home: "MCI", away: "LIV", homeFull: "Manchester City", awayFull: "Liverpool", homeScore: 1, awayScore: 1, status: "Final", completed: true, startTimestamp: now - 86400000 * 3, source: "ESPN" },
        { id: "s3", sport: "soccer", league: "EPL", home: "CHE", away: "MCI", homeFull: "Chelsea", awayFull: "Manchester City", homeScore: 0, awayScore: 2, status: "Final", completed: true, startTimestamp: now - 86400000 * 2, source: "ESPN" },
        { id: "s4", sport: "soccer", league: "EPL", home: "LIV", away: "ARS", homeFull: "Liverpool", awayFull: "Arsenal", homeScore: 2, awayScore: 2, status: "Final", completed: true, startTimestamp: now - 86400000 * 1, source: "ESPN" }
      ]
    });
    const dc = QE.fitDixonColesForSport("soccer");
    assert.ok(dc && dc.atkMap.size >= 4);
    const sim = QE.runEnsembleSimulationForMatchup({
      awayName: "Chelsea", homeName: "Arsenal", sportCat: "soccer", leagueCode: "EPL",
      baseProbHome: 0.5, gameObj: { id: "s5", sport: "soccer", home: "ARS", away: "CHE", homeFull: "Arsenal", awayFull: "Chelsea" }
    });
    assert.ok(Number.isFinite(sim.probHome));
  });

  it("anchors Dixon-Coles recency and caches historical cutoffs separately", () => {
    const now = 1700000000000;
    const mk = (id, league, home, away, hs, as, daysAgo) => ({
      id, sport: "soccer", league, home, away, homeFull: home, awayFull: away,
      homeScore: hs, awayScore: as, status: "Final", completed: true,
      startTimestamp: now - daysAgo * 86400000, source: "ESPN"
    });
    const epl = ["Arsenal", "Chelsea", "Liverpool", "Man City"];
    const laliga = ["Real Madrid", "Barcelona", "Atletico", "Sevilla"];
    const games = [];
    for (let i = 0; i < 6; i++) games.push(mk(`epl_old_${i}`, "EPL", epl[i % 4], epl[(i + 1) % 4], i % 3, (i + 1) % 2, 20 - i));
    for (let i = 0; i < 6; i++) games.push(mk(`laliga_old_${i}`, "La Liga", laliga[i % 4], laliga[(i + 1) % 4], (i + 2) % 3, i % 2, 14 - i));
    for (let i = 0; i < 2; i++) games.push(mk(`epl_new_${i}`, "EPL", epl[i], epl[(i + 2) % 4], 2, 1, 4 - i));
    for (let i = 0; i < 2; i++) games.push(mk(`laliga_new_${i}`, "La Liga", laliga[i], laliga[(i + 2) % 4], 1, 1, 2 - i));

    const cutoff = now - 5.5 * 86400000;
    const { QE } = loadQuantEngine({ scores: games });
    const hist = QE.fitDixonColesForSport("soccer", games, { asOfTimestamp: cutoff });
    assert.ok(hist, "Historical Dixon-Coles fit must exist");
    assert.equal(hist.gamesCount, 12, "Historical fit must exclude future games");
    assert.equal(hist.asOfTimestamp, cutoff);
    assert.equal(QE.ratingStore.dcParams.soccer, undefined, "Historical cutoffs must not pollute the live DC cache");
    assert.equal(hist.byLeague.epl.gamesCount, 6);
    assert.equal(hist.byLeague["la liga"].gamesCount, 6);
    assert.ok(Number.isFinite(hist.byLeague.epl.rho) && Number.isFinite(hist.byLeague["la liga"].rho));
    assert.ok(hist.byLeague.epl.mu0 < 1.5, "League mu0 is a log scoring rate, not raw goals");

    const live = QE.fitDixonColesForSport("soccer", games);
    assert.ok(live && live.gamesCount === 16);
    assert.equal(live.asOfTimestamp, now - 1 * 86400000, "Live recency must anchor to the latest game timestamp");
    assert.equal(QE.ratingStore.dcParams.soccer?.cacheKey, live.cacheKey);
    assert.equal(QE.fitDixonColesForSport("soccer", games).gamesCount, 16);
  });

  it("uses the model draw for a soccer game without a 3-way market and sums the 3-way to 1", () => {
    const now = Date.now();
    const scheduled = {
      id: "g_soc_nodraw",
      sport: "soccer",
      league: "EPL",
      home: "ARS",
      away: "CHE",
      homeFull: "Arsenal",
      awayFull: "Chelsea",
      startTimestamp: now + 7200000,
      status: "Scheduled",
      statusState: "pre",
      completed: false,
      hasRealMl: true,
      homeMl: -150,
      awayMl: 130
    };
    const { QE } = loadQuantEngine({
      scores: [
        { id: "s1", sport: "soccer", league: "EPL", home: "ARS", away: "CHE", homeFull: "Arsenal", awayFull: "Chelsea", homeScore: 2, awayScore: 1, status: "Final", completed: true, startTimestamp: now - 86400000 * 4, source: "ESPN" },
        { id: "s2", sport: "soccer", league: "EPL", home: "MCI", away: "LIV", homeFull: "Manchester City", awayFull: "Liverpool", homeScore: 1, awayScore: 1, status: "Final", completed: true, startTimestamp: now - 86400000 * 3, source: "ESPN" },
        { id: "s3", sport: "soccer", league: "EPL", home: "CHE", away: "MCI", homeFull: "Chelsea", awayFull: "Manchester City", homeScore: 0, awayScore: 2, status: "Final", completed: true, startTimestamp: now - 86400000 * 2, source: "ESPN" },
        { id: "s4", sport: "soccer", league: "EPL", home: "LIV", away: "ARS", homeFull: "Liverpool", awayFull: "Arsenal", homeScore: 2, awayScore: 2, status: "Final", completed: true, startTimestamp: now - 86400000 * 1, source: "ESPN" },
        scheduled
      ]
    });
    const row = QE.evaluateAllMatchups([scheduled])[0];
    assert.ok(row, "Expected one evaluated soccer matchup");

    const sum = row.mlHomeProb + row.mlAwayProb + row.mlDrawProb;
    assert.ok(Math.abs(sum - 1) < 1e-9, `Expected the 3-way probabilities to sum to 1, got ${sum}`);

    // The draw must be the model estimate, not the old fixed 26% prior.
    const sim = row.sim;
    const expectedDraw = QE.clampProb(0.65 * sim.dcDrawProb + 0.35 * (sim.mcGameSim?.mcDrawProb ?? sim.dcDrawProb));
    assert.ok(Math.abs(row.mlDrawProb - expectedDraw) < 1e-9, `Expected the model draw ${expectedDraw}, got ${row.mlDrawProb}`);
    assert.ok(Math.abs(expectedDraw - 0.26) > 0.005, "The test game must produce a draw away from the old 26% prior");
    assert.ok(Math.abs(row.mlDrawProb - 0.26) > 0.005, "The draw must not be the old 26% prior");

    // The old code replaced the raw no-vig home probability with 0.74*p+0.13.
    // The new code keeps it raw and converts it with the model draw.
    const [, rawHome] = QE.noVigTwoWay(scheduled.awayMl, scheduled.homeMl);
    assert.ok(Math.abs(row.nvHome - rawHome) < 1e-9, `The raw no-vig home probability changed from ${rawHome} to ${row.nvHome}`);
    const nvHomeShare = QE.clampProb((1 - row.mlDrawProb) * row.nvHome + 0.5 * row.mlDrawProb);
    const ctxAdj = Number(row.contextModelLogitAdj) || 0;
    const pureRaw = sim.modelOnlyProbHome;
    const pureAdjusted = ctxAdj !== 0 && pureRaw > 0 && pureRaw < 1
      ? QE.clampProb(1 / (1 + Math.exp(-(Math.log(pureRaw / (1 - pureRaw)) + ctxAdj))))
      : pureRaw;
    const adaptiveW = QE.modelWeightForMatchup(0.15, { sport: "soccer", homeTeam: "Arsenal", awayTeam: "Chelsea", league: "EPL" });
    assert.ok(adaptiveW > 0 && adaptiveW <= 0.15, "thin soccer history must lower the model weight");
    const expectedShare = QE.marketAnchoredBlend(nvHomeShare, pureAdjusted, adaptiveW, 0.03);
    const expectedHome = expectedShare - 0.5 * row.mlDrawProb;
    assert.ok(Math.abs(row.mlHomeProb - expectedHome) < 1e-6, `Expected the model-draw home conversion ${expectedHome}, got ${row.mlHomeProb}`);
  });

  it("blends the 3-way market draw with the model draw and sums the 3-way to 1", () => {
    const now = Date.now();
    const scheduled = {
      id: "g_soc_3way",
      sport: "soccer",
      league: "EPL",
      home: "ARS",
      away: "CHE",
      homeFull: "Arsenal",
      awayFull: "Chelsea",
      startTimestamp: now + 7200000,
      status: "Scheduled",
      statusState: "pre",
      completed: false,
      hasRealMl: true,
      homeMl: -150,
      awayMl: 130,
      drawMl: 240
    };
    const { QE } = loadQuantEngine({
      scores: [
        { id: "s1", sport: "soccer", league: "EPL", home: "ARS", away: "CHE", homeFull: "Arsenal", awayFull: "Chelsea", homeScore: 2, awayScore: 1, status: "Final", completed: true, startTimestamp: now - 86400000 * 4, source: "ESPN" },
        { id: "s2", sport: "soccer", league: "EPL", home: "MCI", away: "LIV", homeFull: "Manchester City", awayFull: "Liverpool", homeScore: 1, awayScore: 1, status: "Final", completed: true, startTimestamp: now - 86400000 * 3, source: "ESPN" },
        { id: "s3", sport: "soccer", league: "EPL", home: "CHE", away: "MCI", homeFull: "Chelsea", awayFull: "Manchester City", homeScore: 0, awayScore: 2, status: "Final", completed: true, startTimestamp: now - 86400000 * 2, source: "ESPN" },
        { id: "s4", sport: "soccer", league: "EPL", home: "LIV", away: "ARS", homeFull: "Liverpool", awayFull: "Arsenal", homeScore: 2, awayScore: 2, status: "Final", completed: true, startTimestamp: now - 86400000 * 1, source: "ESPN" },
        scheduled
      ]
    });
    const row = QE.evaluateAllMatchups([scheduled])[0];
    assert.ok(row, "Expected one evaluated soccer matchup");

    const sum = row.mlHomeProb + row.mlAwayProb + row.mlDrawProb;
    assert.ok(Math.abs(sum - 1) < 1e-9, `Expected the 3-way probabilities to sum to 1, got ${sum}`);

    // The draw must blend the 3-way market with the model estimate.
    const sim = row.sim;
    const modelDraw = QE.clampProb(0.65 * sim.dcDrawProb + 0.35 * (sim.mcGameSim?.mcDrawProb ?? sim.dcDrawProb));
    const [, rawDraw] = QE.noVigMultiWay([scheduled.awayMl, scheduled.drawMl, scheduled.homeMl]);
    const adaptiveDrawW = QE.modelWeightForMatchup(0.15, { sport: "soccer", homeTeam: "Arsenal", awayTeam: "Chelsea", league: "EPL" });
    const expectedDraw = QE.marketAnchoredBlend(rawDraw, modelDraw, adaptiveDrawW, 0.03);
    assert.ok(Math.abs(row.mlDrawProb - expectedDraw) < 1e-9, `Expected the blended draw ${expectedDraw}, got ${row.mlDrawProb}`);
  });

  it("sets the soccer calibration target and out-of-sample scope used by the UI labels", () => {
    const now = Date.now();
    const teams = ["ARS", "CHE", "MCI", "LIV", "TOT", "MUN"];
    const scores = [];
    for (let i = 0; i < 60; i++) {
      const home = teams[i % teams.length], away = teams[(i + 1 + (i % 3)) % teams.length];
      scores.push({
        id: `cal_s${i}`, sport: "soccer", league: "EPL",
        home, away, homeFull: home, awayFull: away,
        homeScore: (i * 7) % 4, awayScore: (i * 3) % 3,
        status: "Final", completed: true,
        startTimestamp: now - 86400000 * (60 - i), source: "ESPN"
      });
    }
    const { QE } = loadQuantEngine({ scores });
    const cal = QE.runEspnCalibration({ log: false });
    assert.equal(cal.target, "home-win-or-expected-points-share");
    assert.equal(cal.evaluationScope, "out-of-sample-chronological-holdout");
    assert.ok(cal.fitCount >= 20 && cal.holdoutCount >= 10, `Expected a 60/40 split, got fit ${cal.fitCount} / holdout ${cal.holdoutCount}`);
    assert.ok(Number.isFinite(cal.brierCal) && Number.isFinite(cal.eceCal));
    assert.ok(!/OOS/.test(cal.sourceLabel), "The source label must not repeat the scope");

    // The out-of-sample label must match the bins and the fitted temperature.
    assert.ok(Number.isFinite(cal.temp) && Number.isFinite(cal.bias), "Temp and bias must be finite");
    assert.ok(Number.isFinite(cal.brierInSample) && Number.isFinite(cal.eceInSample), "In-sample metrics must be finite");
    const binCount = (cal.bins || []).reduce((acc, b) => acc + (Number(b.count) || 0), 0);
    assert.equal(binCount, cal.holdoutCount, `Expected bins to cover the ${cal.holdoutCount} holdout samples, got ${binCount}`);
    const bySport = QE.ratingStore.calibration.bySport;
    assert.ok(bySport?.soccer, "Expected per-sport soccer calibration");
    assert.equal(bySport.soccer.evaluationScope, "out-of-sample-chronological-holdout");
  });

  it("reports in-sample calibration counts honestly when no holdout exists", () => {
    const now = Date.now();
    const teams = ["ARS", "CHE", "MCI", "LIV", "TOT", "MUN"];
    const scores = [];
    for (let i = 0; i < 30; i++) {
      const home = teams[i % teams.length], away = teams[(i + 1 + (i % 3)) % teams.length];
      scores.push({
        id: `cal_in_${i}`, sport: "soccer", league: "EPL",
        home, away, homeFull: home, awayFull: away,
        homeScore: (i * 7) % 4, awayScore: (i * 3) % 3,
        status: "Final", completed: true,
        startTimestamp: now - 86400000 * (30 - i), source: "ESPN"
      });
    }
    const { QE } = loadQuantEngine({ scores });
    const cal = QE.runEspnCalibration({ log: false });
    assert.equal(cal.evaluationScope, "in-sample-not-held-out", "30 samples give only 9 holdout games, below the 10-game minimum");
    assert.equal(cal.sampleGate.passed, false, "In-sample calibration must fail the production gate");
    assert.equal(cal.temp, 1, "A failed gate must not apply a temperature in production");
    assert.equal(cal.bias, 0, "A failed gate must not apply a bias in production");
    assert.equal(cal.sampleCount, 30);
    assert.equal(cal.fitCount, 30, "In-sample calibration fits all samples, not just the 70% split");
    assert.equal(cal.holdoutCount, 0, "In-sample calibration has no holdout");
    const binCount = (cal.bins || []).reduce((acc, b) => acc + (Number(b.count) || 0), 0);
    assert.equal(binCount, 30, "In-sample bins cover all fitted samples");
    const sp = QE.ratingStore.calibration.bySport?.soccer;
    assert.ok(sp, "Expected per-sport soccer calibration");
    assert.equal(sp.evaluationScope, "in-sample-not-held-out");
    assert.equal(sp.fitCount, 30);
    assert.equal(sp.holdoutCount, 0);
  });

  it("handles corrupt saved calibration values without flattening probabilities or throwing", () => {
    const { QE } = loadQuantEngine();
    QE.ratingStore.calibration.probCal = { sampleCount: 40, temp: "bad", bias: "bad", evaluationScope: "out-of-sample-chronological-holdout", sampleGate: { passed: true } };
    const params = QE.getActiveCalibrationParams();
    assert.equal(params.temp, 1);
    assert.equal(params.bias, 0);
    assert.ok(Math.abs(QE.calibrateProbability(0.6) - 0.6) < 1e-9, "Corrupt calibration must not flatten 0.6 to 0.5");

    QE.ratingStore.calibration.probCal = { sampleCount: "bad", temp: 1.4, bias: 0.1 };
    const missingCount = QE.getActiveCalibrationParams();
    assert.equal(missingCount.temp, 1);
    assert.equal(missingCount.bias, 0);
    assert.ok(Math.abs(QE.calibrateProbability(0.6) - 0.6) < 1e-9);

    for (const badTemp of [0, -2]) {
      QE.ratingStore.calibration.probCal = { sampleCount: 40, temp: badTemp, bias: 0.1 };
      const p = QE.getActiveCalibrationParams();
      assert.equal(p.temp, 1, `Non-positive temp ${badTemp} must fall back to 1`);
      assert.ok(Number.isFinite(p.bias));
    }

    QE.ratingStore.calibration.probCal = { sampleCount: 40, temp: 1.4, bias: 0.1, evaluationScope: "out-of-sample-chronological-holdout", sampleGate: { passed: true } };
    QE.ratingStore.calibration.bySport = { soccer: { sampleCount: 30, temp: "bad", bias: null, evaluationScope: "out-of-sample-chronological-holdout", sampleGate: { passed: true } } };
    const sportParams = QE.getActiveCalibrationParams("soccer");
    assert.ok(Number.isFinite(sportParams.temp) && Number.isFinite(sportParams.bias));
    assert.ok(sportParams.temp > 1 && sportParams.temp < 1.4);
  });

  it("keeps 3-way probabilities within bounds and sums to 1 at extreme inputs", () => {
    const { QE } = loadQuantEngine();
    const cases = [
      [1, 0, 0], [0, 1, 0], [0, 0, 1],
      [0.9999, 0.00005, 0.00005],
      [0.999, 0.0005, 0.0005],
      [0.5, 0.5, 0],
      [NaN, 0.4, 0.6],
      [0, 0, 0]
    ];
    for (const raw of cases) {
      const out = QE.normalizeBoundedThreeWay(...raw);
      const sum = out.reduce((a, b) => a + b, 0);
      assert.ok(Math.abs(sum - 1) < 1e-12, `Expected sum 1 for ${raw}, got ${sum}`);
      for (const p of out) {
        assert.ok(p >= 0.0015 - 1e-12 && p <= 0.9985 + 1e-12, `Out of bounds for ${raw}: ${p}`);
      }
    }
    const normal = [0.5, 0.3, 0.2];
    QE.normalizeBoundedThreeWay(...normal).forEach((p, i) => {
      assert.ok(Math.abs(p - normal[i]) < 1e-12, "Normal probabilities must be preserved");
    });
  });

  it("normalizes ESPN Box and GameLog sampleKeys into shared keyedVals eventIds for empirical copula", () => {
    const { QE } = loadQuantEngine();
    for (let i = 1; i <= 6; i++) {
      QE.recordPlayerStatSample({
        player: "Box Player", team: "NYK", sport: "basketball", league: "NBA",
        marketKey: "Points", value: 18 + i * 2, sampleKey: `40170${i}|PTS`
      });
      QE.recordPlayerStatSample({
        player: "Log Player", team: "NYK", sport: "basketball", league: "NBA",
        marketKey: "Assists", value: 3 + i, sampleKey: `gl|2026|40170${i}|AST`
      });
    }
    const res = QE.simulateCorrelatedPropsCopula([
      { player: "Box Player", team: "NYK", gameId: "401799", sport: "basketball", market: "Points", line: 22.5, projection: 24, sd: 5, side: "OVER" },
      { player: "Log Player", team: "NYK", gameId: "401799", sport: "basketball", market: "Assists", line: 5.5, projection: 6.5, sd: 2, side: "OVER" }
    ], { trials: 1000, seedKey: "box-gl-sync" });
    assert.equal(res.correlationSource, "EMPIRICAL_SHRINKAGE");
    assert.equal(res.empiricalPairs, 1);
  });

  it("preserves calibrated marginSigma in spreadCoverProb and returns null for unpriced spreads", () => {
    const { QE: qe } = loadQuantEngine();
    qe.ratingStore.calibration.sigmaBySport.basketball = { sigma: 16.0, sampleCount: 40 };
    // With margin = 0 and spread = -3.5, larger calibrated sigma (16 vs 10.8) raises underdog cover / shifts favorite cover toward 0.5
    const pCal = qe.spreadCoverProb(-3.5, "basketball", 0, 224);
    qe.ratingStore.calibration.sigmaBySport.basketball = { sigma: 8.0, sampleCount: 40 };
    const pTight = qe.spreadCoverProb(-3.5, "basketball", 0, 224);
    assert.ok(pCal > pTight, `Expected calibrated sigma=16 (${pCal}) > sigma=8 (${pTight}) at totalPts=224`);
    qe.ratingStore.calibration.sigmaBySport.basketball = { sigma: 16.0 };
    assert.equal(qe.getCalibratedMarginSigma("basketball", 10.8), 10.8, "Missing sampleCount must use the static sigma");

    const ehoCode = fs.readFileSync(path.join(__dirname, "..", "espn-historical-odds.js"), "utf8");
    assert.ok(!ehoCode.includes("return Number(homeMl) < Number(awayMl) ? -2.5 : 2.5"), "Must not synthesize ±2.5 spread from ML");
  });

  it("enforces a strict out-of-sample gate on deeper matchup GBDT models", () => {
    const { QE } = loadQuantEngine();
    const teams = ["BOS", "NYK", "LAL", "MIA", "DEN", "GSW", "MIL", "PHX"];
    const base = 1700000000000;
    const games = Array.from({ length: 40 }, (_, i) => {
      const home = teams[i % teams.length];
      const away = teams[(i + 3) % teams.length];
      const hs = 96 + ((i * 7) % 24);
      const as = 94 + ((i * 5) % 22);
      return {
        id: `gbdt_${i}`, sport: "basketball", league: "NBA",
        home, away, homeFull: home, awayFull: away,
        homeScore: hs === as ? hs + 1 : hs, awayScore: as,
        status: "Final", completed: true,
        startTimestamp: base + i * 86400000, source: "ESPN"
      };
    });
    const prep = QE.prepareEngine({ scores: games, props: [], recalibrate: false, reset: true });
    assert.ok(QE.ratingStore.lgbSamples.length >= 30, "GBDT training needs at least 30 samples");
    const val = prep.gbdtValidation;
    assert.ok(val && Number.isFinite(val.baseLogLoss), "GBDT validation diagnostics must be exposed");
    for (const key of ["lightgbm", "xgboost"]) {
      const cand = val.candidates[key];
      assert.equal(typeof cand.accepted, "boolean");
      if (cand.accepted) {
        assert.ok(cand.improvementBps > 1, `${key} must beat the baseline by more than 1 basis point`);
        assert.ok(cand.valLogLoss < val.baseLogLoss - 1e-4);
        const trees = key === "lightgbm" ? QE.ratingStore.lgbTrees : QE.ratingStore.xgbTrees;
        assert.ok(Array.isArray(trees) && trees.length > 0);
      } else {
        assert.ok(cand.valLogLoss === null || cand.valLogLoss >= val.baseLogLoss - 1e-4);
      }
    }
    const ML = require("../ml-ratings.js");
    const samples = Array.from({ length: 60 }, (_, i) => ({
      feats: [i % 2 ? 1 : -1, (i % 5) / 5 - 0.4, (i % 3) / 3],
      y: i % 2 ? 1 : 0
    }));
    const valSamples = Array.from({ length: 20 }, (_, i) => ({
      feats: [i % 2 ? 1 : -1, (i % 5) / 5 - 0.4, (i % 3) / 3],
      y: i % 2 ? 1 : 0
    }));
    const trees = QE.trainLightGBMModel(samples, 28, 0.08, 1.2, valSamples);
    assert.ok(Array.isArray(trees) && trees.length > 0, "Boosted model must return trees on separable data");
    assert.ok(trees.some(t => t.left || t.right), "Boosted trees must split");
    assert.ok(Number.isFinite(ML.evalLgbTree(trees[0], samples[0].feats)));
  });

  it("labels grid posterior and exact Poisson-Binomial paths without fake sampler diagnostics", () => {
    const { QE } = loadQuantEngine();
    const posterior = QE.runPropPosterior({
      line: 20, bayesMean: 21, sd: 4, dist: "POISSON",
      recentVals: [19, 22, 21, 20, 18, 23], sport: "basketball", seedKey: "posterior-diag-test"
    });
    assert.equal(posterior.method, "GRID_QUADRATURE");
    assert.equal("rHat" in posterior, false, "Grid path must not report hardcoded R-hat");
    assert.equal("ess" in posterior, false, "Grid path must not report hardcoded ESS");
    assert.equal("converged" in posterior, false, "Grid path must not report a fake convergence flag");
    assert.ok(posterior.postMean > 15 && posterior.postMean < 27);
    const pb = QE.runPropPosterior({
      line: 2.5, bayesMean: 2.1, sd: 0.8, dist: "POISSON_BINOMIAL",
      market: "3-PT Made", sport: "basketball", seedKey: "pb-exact-test"
    });
    assert.equal(pb.method, "EXACT_DP_POISSON_BINOMIAL");
    assert.equal("converged" in pb, false, "Exact-DP path must not report a fake convergence flag");
    assert.equal("rHat" in pb, false, "Exact-DP path must not report sampler diagnostics");
    assert.equal("ess" in pb, false, "Exact-DP path must not report sampler diagnostics");
    assert.ok(pb.posteriorOverProb > 0 && pb.posteriorOverProb < 1);
    const pbAnalytic = QE.computePropOverUnderProb({ line: 2.5, projection: 2.1, sd: 0.8, market: "3-PT Made", sport: "basketball", distOverride: "POISSON_BINOMIAL" });
    assert.equal(pb.posteriorOverProb, pbAnalytic.overProb, "Exact-DP branch must use the queried market's trial structure");
    const pbQuarters = QE.runPropPosterior({
      line: 2.5, bayesMean: 2.1, sd: 0.8, dist: "POISSON_BINOMIAL",
      market: "Quarters with 1+", sport: "basketball", seedKey: "pb-exact-test"
    });
    const pbQuartersAnalytic = QE.computePropOverUnderProb({ line: 2.5, projection: 2.1, sd: 0.8, market: "Quarters with 1+", sport: "basketball", distOverride: "POISSON_BINOMIAL" });
    assert.equal(pbQuarters.posteriorOverProb, pbQuartersAnalytic.overProb);
    assert.notEqual(pb.posteriorOverProb, pbQuarters.posteriorOverProb, "Different markets must produce different exact-DP probabilities");
  });

  it("matches independent dense theta-space quadrature for POISSON, NEGBIN, and LOGNORMAL posteriors", () => {
    const { QE } = loadQuantEngine();
    const lg = (z) => {
      const c = [0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313, -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
      if (z < 0.5) return Math.log(Math.PI) - Math.log(Math.abs(Math.sin(Math.PI * z))) - lg(1 - z);
      const z1 = z - 1;
      let x = c[0];
      for (let i = 1; i < c.length; i++) x += c[i] / (z1 + i);
      const t = z1 + 7.5;
      return 0.5 * Math.log(2 * Math.PI) + (z1 + 0.5) * Math.log(t) - t + Math.log(x);
    };
    const cases = [
      { dist: "POISSON", line: 0.5, bayesMean: 1.15, sd: 0.75, recentVals: [1, 0, 2, 1, 0, 1, 3, 0], seedKey: "quad-poisson" },
      { dist: "NEGBIN", line: 5.5, bayesMean: 6.4, sd: 2.2, recentVals: [7, 5, 8, 4, 6, 9, 3, 6], seedKey: "quad-negbin" },
      { dist: "LOGNORMAL", line: 245.5, bayesMean: 262, sd: 48, recentVals: [288, 241, 305, 226, 270, 250, 312], seedKey: "quad-lognormal" },
      // Near-zero posterior with mass below the old 0.02 floor.
      { dist: "POISSON", line: 0.5, bayesMean: 0.4, sd: 0.3, recentVals: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0], seedKey: "quad-poisson-zero" },
      // Wide LOGNORMAL posterior with only two observations (sparse fine grid in the old code).
      { dist: "LOGNORMAL", line: 566.5, bayesMean: 739.2, sd: 106.7, recentVals: [795, 683], seedKey: "quad-lognormal-wide" },
      { dist: "LOGNORMAL", line: 222.5, bayesMean: 424.7, sd: 155.8, recentVals: [431, 388], seedKey: "quad-lognormal-wide2" },
      // Whole line: the over probability must exclude the push outcome.
      { dist: "POISSON", line: 2, bayesMean: 2.4, sd: 1.0, recentVals: [2, 3, 1, 2, 0, 4, 2, 3], seedKey: "quad-poisson-whole" },
      // NEGBIN with r-specific variance, fractional line.
      { dist: "NEGBIN", line: 3.5, bayesMean: 4.2, sd: 1.8, recentVals: [4, 3, 5, 2, 4, 3, 6, 2], rSpecific: 6, seedKey: "quad-negbin-rspecific" },
      // NEGBIN whole line: over probability excludes the push outcome.
      { dist: "NEGBIN", line: 4, bayesMean: 4.2, sd: 1.8, recentVals: [4, 3, 5, 2, 4, 3, 6, 2], rSpecific: 6, seedKey: "quad-negbin-whole" },
      // Narrow LOGNORMAL posteriors (observed relative sd 4.8% and 2.4%): the peak is
      // narrower than a coarse scan spacing, so the grid must adapt to the posterior width.
      { dist: "LOGNORMAL", line: 62, bayesMean: 62, sd: 3, recentVals: [61, 63, 62], seedKey: "quad-lognormal-narrow-5pct" },
      { dist: "LOGNORMAL", line: 62, bayesMean: 62, sd: 1.5, recentVals: [61, 63, 62], seedKey: "quad-lognormal-narrow-2pct" },
      // One-observation wide LOGNORMAL posterior: long left tail in log(theta) with a steep right side.
      { dist: "LOGNORMAL", line: 453, bayesMean: 394.72, sd: 150.57, recentVals: [520], seedKey: "quad-lognormal-one-obs-wide" },
      // Sparse whole-line POISSON: an adaptive panel must not be accepted early on the flat left shoulder.
      { dist: "POISSON", line: 5, bayesMean: 5.03, sd: 1.05, recentVals: [1, 5, 2], seedKey: "quad-poisson-sparse-whole" }
    ];
    for (const c of cases) {
      const priorMean = Math.max(0.05, c.bayesMean);
      const priorSd = Math.max(0.5, c.sd * 1.5);
      const obs = c.recentVals.slice(-12);
      const obsSd = Math.max(0.35, c.sd);
      const obsVar = Math.max(0.15, obsSd * obsSd);
      const logPost = (th) => {
        const d = (th - priorMean) / priorSd;
        let lp = -0.5 * d * d;
        if (c.dist === "POISSON") {
          for (const y of obs) { const k = Math.round(y); lp += k * Math.log(th) - th - lg(k + 1); }
        } else if (c.dist === "NEGBIN") {
          const v = Number(c.rSpecific) > 0 ? Math.max(th * 1.000001, th + (th * th) / c.rSpecific) : Math.max(th * 1.000001, obsSd * obsSd);
          const r = Math.max(0.05, (th * th) / (v - th));
          const p = r / (r + th);
          for (const y of obs) {
            const k = Math.round(y);
            lp += lg(k + r) - lg(k + 1) - lg(r) + r * Math.log(p) + k * Math.log(1 - p);
          }
        } else {
          const sig2 = Math.log(1 + obsVar / (th * th));
          const muL = Math.log(th) - 0.5 * sig2;
          for (const y of obs) {
            const ly = Math.log(Math.max(0.05, y));
            lp += -0.5 * ((ly - muL) * (ly - muL)) / sig2 - ly - 0.5 * Math.log(sig2);
          }
        }
        return lp;
      };
      // Dense log-spaced theta grid with the theta Jacobian, so weights are g(u) du = p(theta) dtheta.
      // Trapezoid endpoints are half-weighted; the grid starts at 1e-6 to cover near-zero posteriors.
      const lo = Math.log(1e-6);
      const hi = Math.log(Math.max(priorMean, ...obs, 1) * 3 + priorSd * 8 + obsSd * 8 + 20);
      const N = 4000;
      const ths = new Float64Array(N), ws = new Float64Array(N);
      let maxLp = -Infinity;
      const lps = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        const th = Math.exp(lo + (hi - lo) * i / (N - 1));
        ths[i] = th;
        lps[i] = logPost(th);
        if (lps[i] > maxLp) maxLp = lps[i];
      }
      let wSum = 0, meanSum = 0;
      for (let i = 0; i < N; i++) {
        ws[i] = Math.exp(lps[i] - maxLp) * ths[i];
        if (i === 0 || i === N - 1) ws[i] *= 0.5;
        wSum += ws[i];
        meanSum += ws[i] * ths[i];
      }
      const ncdf = (z) => {
        const t = 1 / (1 + 0.2316419 * Math.abs(z));
        const d = 0.3989422804014327 * Math.exp(-0.5 * z * z);
        const p = d * t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
        return z >= 0 ? 1 - p : p;
      };
      const kFloor = Math.floor(c.line), kInt = Math.round(c.line);
      const isWhole = Math.abs(c.line - kInt) < 1e-9;
      const rSpec = Number(c.rSpecific) > 0 ? Number(c.rSpecific) : 0;
      // Independent predictive tail: direct PMF recurrences for POISSON/NEGBIN
      // and a normal CDF approximation for LOGNORMAL (no engine helpers).
      const refTail = (th) => {
        const s = Math.max(1e-6, th), sdSafe = Math.max(0.35, c.sd);
        if (c.dist === "POISSON") {
          const m = Math.max(1e-6, s);
          let pmf = Math.exp(-m), tail = kFloor < 0 ? 1 : 0, pmfAt = kInt === 0 ? pmf : 0;
          for (let k = 1; k < 4000; k++) {
            pmf *= m / k;
            if (k > kFloor) tail += pmf;
            if (k === kInt) pmfAt = pmf;
            if (k > kFloor && k > kInt && pmf < 1e-17) break;
          }
          tail = Math.min(1, Math.max(0, tail));
          return isWhole ? tail / Math.max(1e-6, 1 - pmfAt) : tail;
        }
        if (c.dist === "NEGBIN") {
          const muV = Math.max(0.01, s);
          const varNB = rSpec > 0 ? Math.max(muV * 1.000001, muV + (muV * muV) / rSpec) : Math.max(muV * 1.000001, sdSafe * sdSafe);
          const m = Math.max(1e-4, s);
          const v = Math.max(m * 1.000001, varNB);
          const r = Math.max(0.05, (m * m) / (v - m));
          const p = r / (r + m), q = 1 - p;
          let pmf = Math.exp(r * Math.log(p)), tail = kFloor < 0 ? 1 : 0, pmfAt = kInt === 0 ? pmf : 0;
          for (let k = 1; k < 8000; k++) {
            pmf *= ((r + k - 1) / k) * q;
            if (k > kFloor) tail += pmf;
            if (k === kInt) pmfAt = pmf;
            if (k > kFloor && k > kInt && pmf < 1e-17) break;
          }
          tail = Math.min(1, Math.max(0, tail));
          return isWhole ? tail / Math.max(1e-6, 1 - pmfAt) : tail;
        }
        const m = Math.max(1e-4, s), v = Math.max(1e-4, sdSafe * sdSafe);
        const sig2 = Math.log(1 + v / (m * m));
        const muL = Math.log(m) - 0.5 * sig2;
        const z = (muL - Math.log(c.line)) / Math.sqrt(sig2);
        return Math.min(1, Math.max(0, ncdf(z)));
      };
      let refOver = 0;
      for (let i = 0; i < N; i++) {
        if (!(ws[i] > 0)) continue;
        refOver += (ws[i] / wSum) * refTail(ths[i]);
      }
      // Reference quantiles invert the dense CDF with interpolation in log(theta).
      const refQuantile = (q) => {
        let cum = 0;
        for (let i = 0; i < N; i++) {
          const wi = ws[i] / wSum;
          if (!(wi > 0)) continue;
          const prev = cum;
          cum += wi;
          if (cum >= q) {
            if (i === 0) return ths[0];
            const frac = Math.max(0, Math.min(1, (q - prev) / wi));
            const u0 = Math.log(ths[i - 1]), u1 = Math.log(ths[i]);
            return Math.exp(u0 + (u1 - u0) * frac);
          }
        }
        return ths[N - 1];
      };
      const refLow = refQuantile(0.05), refHigh = refQuantile(0.95);
      const refMean = meanSum / wSum;
      const got = QE.runPropPosterior({
        line: c.line, bayesMean: c.bayesMean, sd: c.sd, dist: c.dist,
        recentVals: c.recentVals, sport: "basketball", seedKey: c.seedKey,
        rSpecific: rSpec > 0 ? rSpec : null
      });
      assert.equal(got.method, "GRID_QUADRATURE");
      const meanRelErr = Math.abs(got.postMean - refMean) / refMean;
      assert.ok(meanRelErr < 0.0025, `${c.dist} posterior mean ${got.postMean} must match quadrature ${refMean.toFixed(4)} (rel err ${meanRelErr})`);
      assert.ok(Math.abs(got.posteriorOverProb - refOver) < 0.002, `${c.dist} over prob ${got.posteriorOverProb} must match quadrature ${refOver.toFixed(4)}`);
      assert.ok(got.ciLow <= got.postMean && got.postMean <= got.ciHigh, `${c.dist} credible interval must contain the posterior mean`);
      const lowRelErr = Math.abs(got.ciLow - refLow) / refLow;
      const highRelErr = Math.abs(got.ciHigh - refHigh) / refHigh;
      assert.ok(lowRelErr < 0.02, `${c.dist} ciLow ${got.ciLow} must match quadrature ${refLow.toFixed(4)} (rel err ${lowRelErr})`);
      assert.ok(highRelErr < 0.02, `${c.dist} ciHigh ${got.ciHigh} must match quadrature ${refHigh.toFixed(4)} (rel err ${highRelErr})`);
    }
  });

  it("caches deterministic posterior grid and Monte Carlo results and keeps them stable after reset", () => {
    const { QE } = loadQuantEngine();
    const input = {
      line: 4.5, bayesMean: 5.2, sd: 2.1, dist: "NEGBIN",
      recentVals: [4, 5, 3, 6, 7, 2, 5, 4], sport: "basketball",
      seedKey: "cache-test|Assists|4.5|basketball", market: "Assists"
    };
    const first = QE.runPropPosterior(input);
    const firstOver = first.posteriorOverProb, firstMean = first.postMean;
    assert.deepEqual(QE.runPropPosterior(input), first, "Repeated posterior grid inputs must reuse the same result");
    const mutatedPosterior = QE.runPropPosterior(input);
    mutatedPosterior.posteriorOverProb = 0.123;
    mutatedPosterior.postMean = -999;
    const afterPosteriorMutation = QE.runPropPosterior(input);
    assert.equal(afterPosteriorMutation.posteriorOverProb, firstOver, "Mutating a posterior grid result must not poison the cache");
    assert.equal(afterPosteriorMutation.postMean, firstMean);
    const mcInput = { line: 1.5, projection: 1.8, sd: 0.9, sport: "hockey", dist: "POISSON", seedKey: "cache-test|Goals|1.5|hockey", market: "Goals", trials: 450 };
    const mcFirst = QE.runPropMonteCarlo(mcInput);
    const mcOver = mcFirst.mcOverProb;
    assert.deepEqual(QE.runPropMonteCarlo(mcInput), mcFirst, "Repeated Monte Carlo inputs must reuse the same result");
    const mutatedMc = QE.runPropMonteCarlo(mcInput);
    mutatedMc.mcOverProb = 0.777;
    assert.equal(QE.runPropMonteCarlo(mcInput).mcOverProb, mcOver, "Mutating a Monte Carlo result must not poison the cache");
    const cdfInput = { line: 4.5, projection: 5.2, sd: 2.1, market: "Assists", sport: "basketball", distOverride: "NEGBIN" };
    const cdfFirst = QE.computePropOverUnderProb(cdfInput);
    const cdfOver = cdfFirst.overProb;
    cdfFirst.overProb = 0.111;
    assert.equal(QE.computePropOverUnderProb(cdfInput).overProb, cdfOver, "Mutating a CDF result must not poison the cache");
    QE.resetEngine();
    assert.deepEqual(QE.runPropPosterior(input), first, "Clearing caches must not change deterministic posterior grid output");
  });

  it("adds ROI/CLV standard errors, t-stats, and 95% confidence intervals to matchup backtests", () => {
    const { sandbox, root } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "backtest-harness.js"), "utf8"), sandbox);
    const BH = sandbox.window.BacktestHarness;
    const teams = ["BOS", "LAL", "MIA", "DEN", "GSW", "PHX", "MIL", "NYK"];
    const games = Array.from({ length: 8 }, (_, i) => {
      const home = teams[i % teams.length], away = teams[(i + 3) % teams.length];
      const hs = 100 + (i % 4) * 3, as = 97 + (i % 3) * 2;
      return {
        id: `bt_inf_${i}`, sport: "basketball", league: "NBA", home, away, homeTeam: home, awayTeam: away,
        homeScore: hs === as ? hs + 1 : hs, awayScore: as,
        openHomeOdds: -110 - (i % 3) * 10, openAwayOdds: -110 + (i % 2) * 20,
        closeHomeOdds: -120 - (i % 4) * 5, closeAwayOdds: 105 + (i % 3) * 10,
        dateMs: 1700000000000 + i * 3 * 86400000, startTimestamp: 1700000000000 + i * 3 * 86400000,
        status: "Final", completed: true, source: "ESPN"
      };
    });
    const res = BH.runMatchupBacktest(games, { evThreshold: -5, minGamesGate: 1, minBetsGate: 1 });
    assert.ok(res.bets >= 3, `Expected at least 3 bets, got ${res.bets}`);
    assert.ok(Number.isFinite(res.roiStdErr) && Number.isFinite(res.roiTStat), "ROI inference must be finite");
    assert.ok(res.roiPValue >= 0 && res.roiPValue <= 1);
    assert.ok(Array.isArray(res.roiCi95) && res.roiCi95.length === 2 && res.roiCi95[0] <= res.roiCi95[1]);
    assert.ok(Number.isFinite(res.clvStdErr) && Number.isFinite(res.clvTStat), "CLV inference must be finite");
    assert.ok(Array.isArray(res.clvCi95) && res.clvCi95.length === 2 && res.clvCi95[0] <= res.clvCi95[1]);
  });

  it("improves sport simulators with DC low-score weights, Poisson ZenGM soccer, and OT resolution", () => {
    const { QE } = loadQuantEngine();
    const SM = require(path.join(__dirname, "..", "sport-models.js"));
    assert.equal(SM.DEFAULT_MC_TRIALS, 2000);
    assert.equal(SM.SPORT_MODELS.basketball.mcTrialCap, 300);
    assert.equal(SM.SPORT_MODELS.hockey.otDecisionProb, 0.60);
    assert.equal(QE.DEFAULT_MC_TRIALS, 2000);
    assert.deepEqual(SM.resolveMcTrialBudget(1000, "basketball"), { simTrials: 300, mcTrials: 1000 });
    assert.deepEqual(SM.resolveMcTrialBudget(1000, "soccer"), { simTrials: 1000, mcTrials: 1000 });
    assert.deepEqual(SM.resolveMcTrialBudget(undefined, "soccer"), { simTrials: 2000, mcTrials: 2000 });
    const featH = { atk: 1.15, def: 0.95, pyth: 0.56 };
    const featA = { atk: 0.95, def: 1.10, pyth: 0.46 };

    const simRho0 = QE.simulateFootballSim({ featH, featA, eloH: 1550, eloA: 1450, mktTotal: 2.65, rho: 0, trials: 1500, seedKey: "dc-check" });
    const simRhoNeg = QE.simulateFootballSim({ featH, featA, eloH: 1550, eloA: 1450, mktTotal: 2.65, rho: -0.18, trials: 1500, seedKey: "dc-check" });
    assert.ok(simRhoNeg.pDraw > simRho0.pDraw, `Negative rho must raise draw weight (${simRhoNeg.pDraw} vs ${simRho0.pDraw})`);
    assert.ok(Math.abs(simRhoNeg.pHome + simRhoNeg.pDraw + simRhoNeg.pAway - 1) < 0.01, "Weighted footballsim outcomes must sum to 1");

    const zen = QE.simulateZenGM({
      sportCat: "soccer", featH, featA, eloH: 1550, eloA: 1450,
      g2H: { r: 1550 }, g2A: { r: 1450 }, hfaElo: 45, trials: 1200, seedKey: "zen-soccer-check"
    });
    assert.ok(zen && zen.sport === "soccer");
    assert.ok(zen.pDraw > 0.15 && zen.pDraw < 0.40, `Expected soccer draw rate, got ${zen.pDraw}`);
    assert.ok(zen.pHome > zen.pAway, "Stronger home side must have higher win probability");
    assert.ok(Math.abs(zen.pHome + zen.pDraw + zen.pAway - 1) < 0.01, "ZenGM soccer outcomes must sum to 1");
    assert.ok(zen.avgHome > zen.avgAway, "Stronger home side must score more goals");

    const hockey = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "hockey", leagueCode: "NHL",
      projTotal: 6, expectedMargin: 0.2, baseSigma: 1.85, lamH: 3, lamA: 3,
      spreadNum: -1, mktTotal: 6, trials: 1200, seedKey: "hockey-ot-check"
    });
    assert.ok(hockey.mcOtPct > 8, `Expected hockey OT games, got ${hockey.mcOtPct}%`);
    assert.ok(hockey.mcDrawProb < 0.01, "Hockey ties must be resolved in OT/shootout");
    assert.ok(hockey.mcWinProbHome > 0.45 && hockey.mcWinProbHome < 0.55);
    assert.ok(hockey.mcHome + hockey.mcAway > 5.5 && hockey.mcHome + hockey.mcAway < 6.5, "Hockey averages must resolve tied games");
    assert.ok(Number.isFinite(hockey.mcSpreadCoverHome) && Number.isFinite(hockey.mcOverProb), "Hockey spread and total must stay finite when shootouts occur");

    const baseball = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "baseball", leagueCode: "MLB",
      projTotal: 8.8, expectedMargin: 0.2, baseSigma: 2.95, lamH: 4.5, lamA: 4.5,
      trials: 1200, seedKey: "baseball-extras-check"
    });
    assert.ok(baseball.mcOtPct > 4, `Expected baseball extra-inning games, got ${baseball.mcOtPct}%`);
    assert.ok(baseball.mcDrawProb < 0.01, "Baseball ties must be resolved in extra innings");

    const soccer = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "soccer", leagueCode: "EPL",
      projTotal: 2.65, expectedMargin: 0.2, baseSigma: 1.3, lamH: 1.5, lamA: 1.15,
      trials: 1200, seedKey: "soccer-draw-check"
    });
    assert.ok(soccer.mcDrawProb > 0.15, "Soccer must keep draws");
    assert.ok(soccer.derivatives && Number.isFinite(soccer.derivatives.dnbHomeProb));
  });

  it("computes super-tiebreak, two-server set, MC derivatives, and institutional helpers", () => {
    const { QE } = loadQuantEngine();
    const SIM = require(path.join(__dirname, "..", "sim-models.js"));
    assert.ok(Math.abs(SIM.tennisSuperTiebreakProb(0.5, 10) - 0.5) < 1e-9);
    assert.ok(SIM.tennisSuperTiebreakProb(0.6, 10) > 0.6);
    assert.ok(SIM.tennisSuperTiebreakProb(0.4, 10) < 0.4);
    assert.ok(Math.abs(SIM.tennisTwoServerSetProb(0.5, 0.5, false) - 0.5) < 1e-9);
    assert.ok(SIM.tennisTwoServerSetProb(0.65, 0.55, false) > 0.5);
    assert.ok(Number.isFinite(SIM.tennisTwoServerSetProb(0.65, 0.55, true)));

    const bbDeriv = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "basketball", leagueCode: "NBA",
      projTotal: 224, expectedMargin: 6, baseSigma: 11.5, spreadNum: -6, mktTotal: 224,
      trials: 400, seedKey: "deriv-bb-check"
    });
    const d = bbDeriv.derivatives;
    assert.ok(d);
    assert.equal(d.teamTotalHomeLine, 115);
    assert.equal(d.teamTotalAwayLine, 109);
    assert.ok(d.teamTotalHomeOverProb > 0.001 && d.teamTotalHomeOverProb < 0.999);
    assert.ok(d.firstHalfHomeWinProb > 0.5);
    assert.ok(d.dnbHomeProb > 0.5);

    const hockeyDeriv = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "hockey", leagueCode: "NHL",
      projTotal: 6, expectedMargin: 0.2, baseSigma: 1.85, lamH: 3, lamA: 3,
      spreadNum: -1, mktTotal: 6, trials: 400, seedKey: "deriv-hockey-check"
    });
    assert.equal(hockeyDeriv.derivatives.teamTotalHomeLine, 3.5);
    assert.ok(Number.isFinite(hockeyDeriv.derivatives.firstHalfHomeWinProb));
    assert.ok(Number.isFinite(hockeyDeriv.derivatives.dnbHomeProb));

    const cons = QE.computeSyntheticPinnacleConsensus([
      { book: "Pinnacle", homeOdds: -120, awayOdds: 110 },
      { book: "DraftKings", homeOdds: -115, awayOdds: -105 }
    ], { pinnacle: 5 });
    assert.ok(cons && cons.bookCount === 2);
    assert.ok(Math.abs(cons.consensusProbs.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.ok(cons.marketDispersionSd >= 0 && cons.effectiveHold > 0);
    const mixed = QE.computeSyntheticPinnacleConsensus([
      { book: "Pinnacle", odds: [-120, 110] },
      { book: "ThreeWay", odds: [-115, -105, 300] }
    ]);
    assert.equal(mixed.bookCount, 1, "Only books sharing the consensus dimension count");
    assert.ok(Math.abs(mixed.consensusProbs.reduce((a, b) => a + b, 0) - 1) < 1e-9);
    assert.equal(QE.computeSyntheticPinnacleConsensus([]), null);
    assert.equal(QE.computeSyntheticPinnacleConsensus([{ book: "X", homeOdds: null, awayOdds: -110 }]), null);

    const now = 10000000;
    const homeSteam = QE.detectMarketSteamMove([
      { ts: now - 600000, homeProb: 0.5 }, { ts: now, homeProb: 0.53 }
    ]);
    assert.equal(homeSteam.steamDetected, true);
    assert.equal(homeSteam.direction, "HOME_STEAM");
    assert.ok(Math.abs(homeSteam.deltaImpliedProb - 0.03) < 1e-9);
    const awaySteam = QE.detectMarketSteamMove([
      { ts: now - 600000, homeProb: 0.5 }, { ts: now, homeProb: 0.46 }
    ]);
    assert.equal(awaySteam.direction, "AWAY_STEAM");
    const neutral = QE.detectMarketSteamMove([
      { ts: now - 600000, homeProb: 0.5 }, { ts: now, homeProb: 0.505 }
    ]);
    assert.equal(neutral.steamDetected, false);
    assert.equal(neutral.direction, "NEUTRAL");
    const nullProb = QE.detectMarketSteamMove([
      { ts: now - 600000, homeOdds: -110, homeProb: null }, { ts: now, homeOdds: -150 }
    ]);
    assert.equal(nullProb.steamDetected, true);
    assert.equal(QE.detectMarketSteamMove([
      { ts: now - 7200000, homeProb: 0.5 }, { ts: now, homeProb: 0.53 }
    ]).steamDetected, false);

    const asianFull = QE.expectedValueAsianQuarterLine({ pFullWin: 0.5, pFullLoss: 0.5, odds: -110 });
    assert.ok(Math.abs(asianFull + 0.045454545) < 1e-6);
    const asianPush = QE.expectedValueAsianQuarterLine({ pFullWin: 0.45, pPush: 0.10, pFullLoss: 0.45, odds: -110 });
    assert.ok(Math.abs(asianPush - (0.45 * (100 / 110) - 0.45)) < 1e-9);
    assert.equal(QE.expectedValueAsianQuarterLine({ pFullWin: 0.5, pFullLoss: 0.5, odds: null }), null);

    QE.recordPlayerStatSample({ player: "Star Guard", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Points", value: 30, sampleKey: "rg1" });
    QE.recordPlayerStatSample({ player: "Star Guard", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Points", value: 28, sampleKey: "rg2" });
    QE.recordPlayerStatSample({ player: "Role Player", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Points", value: 8, sampleKey: "rg1" });
    QE.rebuildSpforgeAgg();
    QE.ratingStore.injuries.set(QE.canonicalPlayerKey("Star Guard"), { team: "BOS", statusCode: "OUT" });
    const scratch = QE.computeRosterScratchEloDelta("basketball", "Boston Celtics", "LAL");
    assert.equal(scratch.awayScratches, 1, "Team abbreviation and full name must match");
    assert.equal(scratch.homeScratches, 0);
    assert.ok(scratch.eloDeltaHome > 0);
    assert.ok(scratch.spreadDeltaHome > 0);

    QE.ratingStore.injuries.set(QE.canonicalPlayerKey("Injured Wing"), { team: "BOS", statusCode: "INJURED" });
    const boost = QE.applyTeammateUsageRedistribution({ projection: 20, player: "Scorer", team: "Boston Celtics", sport: "basketball", market: "Points" });
    assert.equal(boost.scratchedTeammates, 2, "Team abbreviation and full name must match for usage boosts");
    assert.ok(boost.usageBoostPct > 0);
    assert.ok(boost.adjustedProjection > 20);
    const eff = QE.applyTeammateUsageRedistribution({ projection: 45.5, player: "Scorer", team: "Boston Celtics", sport: "basketball", market: "FG%" });
    assert.equal(eff.adjustedProjection, 45.5);
    assert.ok(eff.usageBoostPct > 0);

    QE.ratingStore.injuries.clear();
    QE.ratingStore.injuries.set("bkn-star", { team: "BKN", statusCode: "OUT" });
    assert.equal(QE.computeRosterScratchEloDelta("basketball", "Brooklyn Nets", "New York Knicks").awayScratches, 1);
    QE.ratingStore.injuries.clear();
    QE.ratingStore.injuries.set("okc-star", { team: "OKC", statusCode: "OUT" });
    assert.equal(QE.computeRosterScratchEloDelta("basketball", "Oklahoma City Thunder", "Denver Nuggets").awayScratches, 1);
    QE.ratingStore.injuries.clear();
    QE.ratingStore.injuries.set("phx-star", { team: "PHX", statusCode: "OUT" });
    assert.ok(QE.applyTeammateUsageRedistribution({ projection: 20, player: "Scorer", team: "Phoenix Suns", sport: "basketball", market: "Points" }).usageBoostPct > 0);
  });

  it("discounts stale quotes, lowers illiquid prop caps, and never floors negative post-haircut edge", () => {
    const { QE } = loadQuantEngine();
    const base = { ev: 0.05, prob: 0.55, odds: 100, sport: "basketball", gameId: "g-kelly-1", quoteAgeMin: 0 };
    const fresh = QE.solvePortfolioKelly([{ ...base }], 0.25, 0.25)[0];
    const stale = QE.solvePortfolioKelly([{ ...base, quoteAgeMin: 60 }], 0.25, 0.25)[0];
    const illiquid = QE.solvePortfolioKelly([{ ...base, player: "P", liquidityScale: 0.25 }], 0.25, 0.25)[0];
    assert.ok(fresh.portfolioKellyPct > stale.portfolioKellyPct, "Stale quote haircut must lower the stake");
    assert.ok(fresh.portfolioKellyPct > illiquid.portfolioKellyPct, "Liquidity penalty must lower the prop stake");
    const neg = QE.solvePortfolioKelly([{ ev: 0.0002, prob: 0.5001, odds: 100, sport: "basketball", gameId: "g-kelly-2", quoteAgeMin: 60 }], 0.25, 0.25)[0];
    assert.equal(neg.portfolioKellyPct, 0, "Post-haircut negative edge must produce zero stake");
  });

  it("pairs antithetic normal streams across trials, not across home and away shocks", () => {
    const repoRoot = path.join(__dirname, "..");
    const realMath = require(path.join(repoRoot, "engine-math.js"));
    const loadSimModels = (rngValue) => {
      const stubMath = {
        ...realMath,
        mulberry32: () => () => rngValue,
        sampleStandardNormal: () => 1
      };
      const sandbox = {
        window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
        isNaN, isFinite, parseFloat, parseInt,
        EngineMath: stubMath, SimTennis: {}, EngineSoccer: {}
      };
      sandbox.window = sandbox;
      vm.createContext(sandbox);
      vm.runInContext(fs.readFileSync(path.join(repoRoot, "sim-models.js"), "utf8"), sandbox);
      return sandbox.SimModels;
    };

    const football = loadSimModels(0.55).simulateFbSimCore({
      featH: { atk: 1, def: 1 }, featA: { atk: 1, def: 1 }, eloH: 1500, eloA: 1500,
      leagueCode: "NFL", projTotal: 70, expectedMargin: 0, trials: 2, seedKey: "anti-test"
    });
    assert.ok(football.avgAway > 30, "Away pace must not be forced opposite to home pace");
    assert.ok(football.avgHome < 45, "Home pace must be paired across trials, not doubled in every trial");
    assert.ok(football.overProb > 0.1 && football.overProb < 0.9, "Home and away pace shocks must vary independently");

    const basketball = loadSimModels(0.5).runGameMonteCarloSimulator({
      awayName: "A", homeName: "H", sportCat: "basketball", leagueCode: "NBA",
      projTotal: 224, expectedMargin: 0, baseSigma: 10.8, mktTotal: 224, trials: 150, seedKey: "anti-test"
    });
    assert.ok(Math.abs(basketball.mcHome - basketball.mcAway) < 5,
      "Basketball game MC must keep home and away rate shocks independent");
    assert.ok(basketball.mcOverProb > 0.1 && basketball.mcOverProb < 0.9,
      "Basketball totals must use paired trial shocks, not alternating within-trial signs");
  });

  it("exposes Halton QMC, empirical prop correlation, exact PMF, and the global upgrade bridge", () => {
    const { QE, sandbox } = loadQuantEngine();
    assert.equal(sandbox.InDashboardUpgradesBridge, QE.InDashboardUpgrades);
    assert.ok(sandbox.HaltonQmcEngine && typeof sandbox.HaltonQmcEngine.createHaltonQmcSampler === "function");
    assert.ok(sandbox.ExactPropPmfEvaluator && typeof sandbox.ExactPropPmfEvaluator.evalExactDiscretePropLine === "function");
    assert.ok(sandbox.EmpiricalPropCorrelation && typeof sandbox.EmpiricalPropCorrelation.computeEmpiricalPropCorrelation === "function");
    assert.equal(QE.InDashboardUpgrades.version, "1.0.0-in-dashboard-institutional");

    assert.equal(QE.radicalInverse(1, 2), 0.5);
    assert.equal(QE.radicalInverse(2, 2), 0.25);
    assert.equal(QE.radicalInverse(3, 2), 0.75);
    assert.equal(QE.acklamNormalQuantile(0.5), 0);
    assert.ok(Math.abs(QE.acklamNormalQuantile(0.975) - 1.959964) < 1e-4);
    assert.ok(Math.abs(QE.acklamNormalQuantile(0.025) + 1.959964) < 1e-4);
    const sampler = QE.createHaltonQmcSampler(42, 4);
    const u0 = sampler.sampleUniformVector(0);
    const u1 = sampler.sampleUniformVector(1);
    assert.equal(u0.length, 4);
    assert.ok(u0.every(v => v > 0 && v < 1));
    assert.notDeepEqual(u0, u1);
    const sums = [0, 0, 0, 0];
    for (let i = 0; i < 1024; i++) {
      const v = sampler.sampleUniformVector(i);
      for (let d = 0; d < 4; d++) sums[d] += v[d];
    }
    for (const s of sums) assert.ok(Math.abs(s / 1024 - 0.5) < 0.01, `Halton mean should be near 0.5, got ${s / 1024}`);
    const pair = sampler.sampleAntitheticNormalPair(2, 1);
    assert.ok(Math.abs(pair[0] + pair[1]) < 1e-12);
    assert.ok(pair[0] !== 0);
    const bridgeSampler = QE.InDashboardUpgrades.getHaltonSampler(7, 2);
    assert.equal(bridgeSampler.sampleUniformVector(0).length, 2);

    const poisson = QE.evalExactDiscretePropLine(2.5, 2.5, 1.5, "poisson");
    assert.equal(poisson.distributionUsed, "Poisson_ExactPMF");
    assert.equal(poisson.zeroMonteCarloError, true);
    assert.ok(Math.abs(poisson.pOverRaw - 0.7127025048) < 1e-6);
    assert.ok(Math.abs(poisson.pOverRaw + poisson.pUnderRaw + poisson.pPush - 1) < 1e-9);
    const whole = QE.evalExactDiscretePropLine(2.5, 2.5, 2, "poisson");
    assert.ok(Math.abs(whole.pPush - 0.2565156207) < 1e-6);
    assert.ok(Math.abs(whole.pOverRaw - 0.4561868841) < 1e-6);
    assert.ok(Math.abs(whole.pOverConditionalNoPush - whole.pOverRaw / (1 - whole.pPush)) < 1e-9);
    const logn = QE.evalExactDiscretePropLine(3, 2, 2.5, "lognormal");
    assert.equal(logn.distributionUsed, "LogNormal_ExactCDF");
    assert.equal(logn.pPush, 0);
    assert.ok(logn.pOverRaw > 0.55 && logn.pUnderRaw > 0.4);
    assert.ok(Math.abs(logn.pOverRaw + logn.pUnderRaw - 1) < 1e-9);
    const norm = QE.evalExactDiscretePropLine(20, 25, 20.5, "normal");
    assert.equal(norm.distributionUsed, "Normal_ExactCDF");
    assert.ok(Math.abs(norm.pOverRaw - 0.4601721627) < 1e-5);
    assert.ok(Math.abs(norm.pUnderRaw - 0.5398278373) < 1e-5);
    assert.equal(QE.evalExactDiscretePropLine(2.1, 1.5, 2.5, "poisson_binomial"), null);
    const pb = QE.InDashboardUpgrades.evaluateSinglePropExact(2.1, 1.5, 2, "poisson_binomial", "3-PT Made", "basketball");
    assert.equal(pb.distributionUsed, "PoissonBinomial_ExactDP");
    assert.ok(pb.pPush > 0);
    assert.ok(Math.abs(pb.pOverRaw + pb.pUnderRaw + pb.pPush - 1) < 1e-9);
    assert.ok(pb.pOverConditionalNoPush > pb.pOverRaw);
    assert.ok(pb.pUnderConditionalNoPush > pb.pUnderRaw);
    assert.ok(Math.abs(pb.pOverConditionalNoPush + pb.pUnderConditionalNoPush - 1) < 1e-9);

    const logs = Array.from({ length: 12 }, (_, i) => ({ pts: 10 + i, ast: 2 * (10 + i) }));
    const corr = sandbox.window.PropCalibration.computeEmpiricalPropCorrelation(logs, "pts", "ast", 0.1);
    assert.equal(corr.source, "empirical_ledoit_wolf");
    assert.equal(corr.sampleSize, 12);
    assert.ok(Math.abs(corr.empiricalRho - 0.95) < 1e-9);
    assert.ok(corr.rho > 0.1 && corr.rho < 0.95);
    assert.ok(Number.isFinite(corr.standardError));
    const sparse = sandbox.window.PropCalibration.computeEmpiricalPropCorrelation(logs.slice(0, 2), "pts", "ast", 0.2);
    assert.equal(sparse.source, "prior_fallback");
    assert.equal(sparse.rho, 0.2);
    assert.equal(sparse.sampleSize, 2);
    const flat = sandbox.window.PropCalibration.computeEmpiricalPropCorrelation(logs.map((_, i) => ({ pts: 1, ast: i })), "pts", "ast", 0.1);
    assert.equal(flat.source, "degenerate_variance");
    assert.equal(flat.sampleSize, 12);
    assert.equal(flat.rho, 0.1);
    const bridgeCorr = QE.InDashboardUpgrades.getEmpiricalPropCorrelation(logs, "pts", "ast", -0.2);
    assert.ok(bridgeCorr.rho > -0.2 && bridgeCorr.rho < 0.486);
  });

  it("aggregates multi-book consensus with best executable lines and ledger feedback haircuts through the bridge", () => {
    const { QE, sandbox, root, state } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, "ledger-controller.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    assert.ok(sandbox.EspnMultiBookAggregator);
    assert.ok(sandbox.LedgerExecutionFeedback);
    assert.ok(typeof EHO.aggregateMultiBookProviders === "function");
    assert.ok(typeof sandbox.window.LedgerController.computeLedgerExecutionFeedback === "function");

    const providers = [
      { provider: { name: "Book A" }, homeTeamOdds: { moneyLine: -150, spreadOdds: -110 }, awayTeamOdds: { moneyLine: 130, spreadOdds: -110 }, spread: -3, overUnder: 220 },
      { providerName: "Book B", homeMl: -140, awayMl: 120, spread: -3, overUnder: 221 },
      { provider: { name: "Book C" }, homeTeamOdds: { moneyLine: null, spreadOdds: -105 }, awayTeamOdds: { moneyLine: null }, spread: null, overUnder: null },
      { provider: { name: "Book EVEN" }, homeTeamOdds: { moneyLine: "EVEN" }, awayTeamOdds: { moneyLine: -110 }, spread: "PK" }
    ];
    const agg = QE.InDashboardUpgrades.getMultiBookConsensus(providers);
    assert.equal(agg.providerCount, 3);
    assert.equal(agg.books.length, 4);
    assert.equal(agg.books[2].spread, null);
    assert.equal(agg.books[2].homeMl, null);
    assert.equal(agg.books[3].homeMl, 100);
    assert.equal(agg.books[3].spread, 0);
    assert.equal(agg.bestExecutableHomeMl, 100);
    assert.equal(agg.bestExecutableAwayMl, 130);
    assert.equal(agg.bestHomeBook, "Book EVEN");
    assert.equal(agg.bestAwayBook, "Book A");
    assert.ok(agg.books[0].pHomeFair > agg.books[0].pAwayFair);
    assert.ok(Math.abs(agg.books[0].pHomeFair + agg.books[0].pAwayFair - 1) < 1e-9);
    assert.ok(agg.dispersionBps > 0);
    assert.ok(Math.abs(agg.consensusHomeProb + agg.consensusAwayProb - 1) < 1e-9);
    assert.equal(QE.InDashboardUpgrades.getMultiBookConsensus([]), null);
    const eq = EHO.devigTwoWayPower(0.6, 0.6);
    assert.ok(Math.abs(eq.pHome - 0.5) < 1e-9);
    assert.equal(EHO.americanToImpliedProbRaw("EVEN"), 0.5);
    assert.equal(EHO.americanToImpliedProbRaw(null), null);

    const rows = Array.from({ length: 12 }, (_, i) => ({
      id: `l${i}`, sport: "basketball", type: "MARKET", odds: -120, closingOdds: -110,
      modelProb: 0.58, status: i % 2 ? "WIN" : "LOSS"
    }));
    const fb = sandbox.window.LedgerController.computeLedgerExecutionFeedback(rows);
    const bucket = fb.buckets["basketball::market"];
    assert.equal(bucket.sampleSize, 12);
    assert.equal(bucket.status, "active_feedback");
    assert.ok(bucket.avgRealizedClv < 0);
    assert.ok(bucket.edgeHaircutProb > 0);
    assert.ok(bucket.kellyMultiplierDampener < 1 && bucket.kellyMultiplierDampener >= 0.35);
    assert.ok(Number.isFinite(bucket.realizedBrier));
    const adjusted = QE.InDashboardUpgrades.applyLedgerFeedbackHaircut(0.05, 10, "basketball", "market", rows);
    assert.equal(adjusted.feedbackMeta.status, "active_feedback");
    assert.ok(adjusted.netEdge < 0.05 && adjusted.netEdge > 0);
    assert.ok(adjusted.netStake < 10 && adjusted.netStake > 0);
    assert.ok(Math.abs(adjusted.netEdge - (0.05 - bucket.edgeHaircutProb)) < 1e-9);
    assert.ok(Math.abs(adjusted.netStake - 10 * bucket.kellyMultiplierDampener) < 1e-9);

    const thin = QE.InDashboardUpgrades.applyLedgerFeedbackHaircut(0.05, 10, "basketball", "market", rows.slice(0, 3));
    assert.equal(thin.feedbackMeta.status, "insufficient_sample");
    assert.equal(thin.netEdge, 0.05);
    assert.equal(thin.netStake, 10);
    assert.equal(thin.feedbackMeta.kellyMultiplierDampener, 1);

    const altRows = Array.from({ length: 8 }, (_, i) => ({
      sport: "football", betType: "Spread", takenImpliedProb: 0.52, closingImpliedProb: 0.50,
      modelProb: 0.57, result: i % 2 ? "WIN" : "LOSS"
    }));
    const altFb = sandbox.window.LedgerController.computeLedgerExecutionFeedback(altRows);
    const alt = altFb.getHaircutFor("football", "spread");
    assert.equal(alt.sampleSize, 8);
    assert.ok(alt.edgeHaircutProb > 0);
    assert.ok(alt.kellyMultiplierDampener < 1);
    assert.equal(EHO.aggregateMultiBookProviders([{ provider: { name: "NoOdds" }, spread: -3 }]), null);
  });

  it("computes the async matchup cache key before chunked evaluation starts", async () => {
    const games = Array.from({ length: 5 }, (_, i) => ({
      id: `g_async_${i}`, sport: "basketball", league: "NBA",
      away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
      startTimestamp: Date.now() + 3600_000, status: "Scheduled", completed: false,
      source: "ESPN", hasRealMl: true, homeMl: -150, awayMl: 130, homeSpread: -4.5, overUnder: 224.5
    }));
    const { QE, state } = loadQuantEngine({ scores: games });
    state.settings.bbWeight = 0.65;
    const pending = QE.evaluateAllMatchupsAsync(state.scores, { force: true, threshold: 2, sliceBudgetMs: 2 });
    state.settings.bbWeight = 0.45;
    const rows = await pending;
    assert.equal(rows.length, 5);
    const after = QE.evaluateAllMatchups(state.scores);
    assert.notEqual(after, rows, "Async evaluation must not serve old-settings rows under the new-settings cache key");
  });

  it("notifies the pending progressive callback when async matchup evaluation replaces it", async () => {
    const games = Array.from({ length: 5 }, (_, i) => ({
      id: `g_async_cb_${i}`, sport: "basketball", league: "NBA",
      away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
      startTimestamp: Date.now() + 3600_000, status: "Scheduled", completed: false,
      source: "ESPN", hasRealMl: true, homeMl: -150, awayMl: 130, homeSpread: -4.5, overUnder: 224.5
    }));
    const { QE, state } = loadQuantEngine({ scores: games });
    let onDoneCalls = 0;
    const first = QE.evaluateAllMatchupsProgressive({ threshold: 2, onDone: () => { onDoneCalls++; }, sliceBudgetMs: 2 });
    assert.equal(first.pending, true, "Progressive evaluation must run async above the threshold");
    const rows = await QE.evaluateAllMatchupsAsync(state.scores, { force: true, threshold: 2, sliceBudgetMs: 2 });
    assert.equal(rows.length, 5);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(onDoneCalls, 1, "Async refresh must notify the pending progressive callback");
    const after = QE.evaluateAllMatchupsProgressive({ threshold: 2 });
    assert.equal(after.ready, true, "Progressive render must use the fresh async cache");
    assert.equal(after.pending, false);
  });

  it("clears a failed progressive matchup job and reports the failure to the UI callback", async () => {
    const games = Array.from({ length: 5 }, (_, i) => ({
      id: `g_async_fail_${i}`, sport: "basketball", league: "NBA",
      away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
      startTimestamp: Date.now() + 3600_000, status: "Scheduled", completed: false,
      source: "ESPN", hasRealMl: true, homeMl: -150, awayMl: 130, homeSpread: -4.5, overUnder: 224.5
    }));
    Object.defineProperty(games[2], "sport", { configurable: true, get() { throw new Error("boom"); } });
    const { QE, state } = loadQuantEngine({ scores: games });
    const calls = [];
    const first = QE.evaluateAllMatchupsProgressive({ threshold: 2, onDone: (...args) => { calls.push(args); }, sliceBudgetMs: 2 });
    assert.equal(first.pending, true);
    await new Promise(r => setTimeout(r, 20));
    assert.equal(calls.length, 1, "Failed progressive job must invoke onDone");
    assert.equal(calls[0][2], true, "onDone must receive the failure flag");
    const after = QE.evaluateAllMatchupsProgressive({ threshold: 2 });
    assert.equal(after.ready, true, "Failed key must not stay pending or retry in a loop");
    assert.equal(after.pending, false);
    assert.equal(state.scores.length, 5);
  });

  it("does not overwrite newer props with a stale async prop evaluation", async () => {
    const props = Array.from({ length: 251 }, (_, i) => ({
      id: `p_async_${i}`, sport: "basketball", league: "NBA", player: `Player ${i}`,
      team: "LAL", matchup: "LAL @ BOS", market: "Points", line: 24.5,
      overOdds: null, underOdds: null, sportsbook: "ESPN BET"
    }));
    const { QE, state } = loadQuantEngine({ props });
    const pending = QE.evaluateAllPropsAsync({ sliceBudgetMs: 2 });
    const newerProps = [{ ...props[0], id: "p_newer", player: "Newer Player" }];
    state.props = newerProps;
    const result = await pending;
    assert.equal(result, null, "Stale async prop evaluation must return null");
    assert.equal(state.props, newerProps, "Async prop evaluation must not overwrite newer props");
    assert.equal(state.props.length, 1);
  });
});

describe("Prop lines and market audit", () => {
  it("LruMap exposes size, keys and delete so expired JSON cache entries can refresh", () => {
    const { QE } = loadQuantEngine();
    const cache = new QE.LruMap(2);
    cache.set("a", 1);
    cache.set("b", 2);
    assert.equal(cache.size, 2);
    assert.equal(cache.delete("a"), true);
    assert.equal(cache.size, 1);
    assert.deepEqual([...cache.keys()], ["b"]);
    cache.set("c", 3);
    cache.set("d", 4);
    assert.deepEqual([...cache.keys()], ["c", "d"]);
  });

  function loadPropEHO() {
    const { QE, state, sandbox, root } = loadQuantEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    EHO.configure({
      getState: () => state, ratingStore: QE.ratingStore,
      canonicalTeamKey: QE.canonicalTeamKey, normalizeTeamKey: QE.normalizeTeamKey,
      canonicalPlayerKey: QE.canonicalPlayerKey, parseStatNumericValue: QE.parseStatNumericValue,
      recordPlayerStatSample: QE.recordPlayerStatSample, buildTeamAndPropFeatureStore: QE.buildTeamAndPropFeatureStore,
      log: () => {}
    });
    return { EHO, QE, state, sandbox, root };
  }

  it("parses flat ESPN Core v2 paired prop odds, team, and provider quote time", async () => {
    const { EHO } = loadPropEHO();
    const game = { id: "g_flat", away: "SA", home: "CLE", homeFull: "Cleveland Cavaliers", startTimestamp: Date.now() };
    const cfg = { sport: "basketball", label: "NBA", league: "nba" };
    const base = {
      athlete: { id: "3992", displayName: "James Harden", team: { displayName: "Cleveland Cavaliers" } },
      type: { id: "1", name: "Total Points" },
      current: { target: { value: 17.5, displayValue: "17.5" } },
      lastUpdated: "2026-12-16T03:26:00Z",
      odds: { american: { value: "-113", open: "-110" }, decimal: { value: "1.88", open: "1.90" } }
    };
    const underItem = { ...base, id: "2", odds: { american: { value: "+102" }, decimal: { value: "2.02" } } };
    const prop = await EHO.parseEspnPropBetDetail({ ...base, id: "1" }, game, cfg, "100", "DraftKings", 0, { underItem });
    assert.equal(prop.line, 17.5);
    assert.equal(prop.lineDisplay, "17.5");
    assert.equal(prop.overOdds, -113);
    assert.equal(prop.underOdds, 102);
    assert.equal(prop.team, "Cleveland Cavaliers");
    assert.equal(prop.allowedWagerTypes, "under_or_over");
    assert.equal(prop.sourceQuoteAt, Date.parse("2026-12-16T03:26:00Z"));
    assert.equal(prop.quoteTs, Date.parse("2026-12-16T03:26:00Z"));
  });

  it("parses ESPN milestones and binary props with display lines and no fake home-team fallback", async () => {
    const { EHO } = loadPropEHO();
    const game = { id: "g_ms", away: "SA", home: "CLE", homeFull: "Cleveland Cavaliers", startTimestamp: Date.now() };
    const cfg = { sport: "basketball", label: "NBA", league: "nba" };
    const athlete = { id: "3992", displayName: "James Harden" };
    const milestone = await EHO.parseEspnPropBetDetail({
      id: "3", athlete, type: { id: "227", name: "Points Milestones" },
      current: { target: { value: 18, displayValue: "18+" } },
      lastUpdated: "2026-12-16T03:26:00Z", odds: { american: { value: "+620" }, decimal: { value: "7.20" } }
    }, game, cfg, "100", "DraftKings", 1);
    assert.equal(milestone.line, 17.5);
    assert.equal(milestone.lineDisplay, "18+");
    assert.equal(milestone.overOdds, 620);
    assert.equal(milestone.underOdds, null);
    assert.equal(milestone.allowedWagerTypes, "over");
    assert.equal(milestone.team, "", "Missing athlete team must not inherit the home team");

    const binary = await EHO.parseEspnPropBetDetail({
      id: "4", athlete, type: { id: "79", name: "To Record a Double Double" },
      current: {}, lastUpdated: "2026-12-16T03:26:00Z", odds: { american: { value: "+620" } }
    }, game, cfg, "100", "DraftKings", 2);
    assert.equal(binary.line, 0.5);
    assert.equal(binary.lineDisplay, "Yes");
    assert.equal(binary.overOdds, 620);
    assert.equal(binary.underOdds, null);
    assert.equal(binary.allowedWagerTypes, "over");
  });

  it("groups paired and duplicate ESPN propBets in one fetch", async () => {
    const { EHO, sandbox } = loadPropEHO();
    sandbox.AbortController = AbortController;
    sandbox.setTimeout = setTimeout;
    sandbox.clearTimeout = clearTimeout;
    sandbox.URL = URL;
    sandbox.encodeURIComponent = encodeURIComponent;
    const athleteRef = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/seasons/2027/athletes/3992?lang=en&region=us";
    const teamRef = "https://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/seasons/2027/teams/5?lang=en&region=us";
    const jsonRes = (data) => ({ ok: true, status: 200, json: async () => data });
    const items = [
      { athlete: { $ref: athleteRef }, type: { id: "1", name: "Total Points" }, current: { target: { value: 17.5, displayValue: "17.5" } }, odds: { american: { value: "-113" } }, lastUpdated: "2026-12-16T03:26:00Z" },
      { athlete: { $ref: athleteRef }, type: { id: "1", name: "Total Points" }, current: { target: { value: 17.5, displayValue: "17.5" } }, odds: { american: { value: "-105" } }, lastUpdated: "2026-12-16T03:27:00Z" },
      { athlete: { $ref: athleteRef }, type: { id: "79", name: "To Record a Double Double" }, current: {}, odds: { american: { value: "+900" } }, lastUpdated: "2026-12-16T03:26:00Z" },
      { athlete: { $ref: athleteRef }, type: { id: "79", name: "To Record a Double Double" }, current: {}, odds: { american: { value: "+1000" } }, lastUpdated: "2026-12-16T03:28:00Z" },
      { athlete: { $ref: athleteRef }, type: { id: "227", name: "Points Milestones" }, current: { target: { value: 18, displayValue: "18+" } }, odds: { american: { value: "+150" } }, lastUpdated: "2026-12-16T03:26:00Z" }
    ];
    const fetched = [];
    sandbox.fetch = async (rawUrl) => {
      const u = String(rawUrl);
      fetched.push(u);
      if (u.includes("/propBets")) return jsonRes({ count: items.length, pageCount: 1, items });
      if (u.includes("/athletes/3992")) return jsonRes({ id: "3992", displayName: "James Harden", team: { $ref: teamRef } });
      if (u.includes("/teams/5")) return jsonRes({ id: "5", displayName: "Cleveland Cavaliers" });
      throw new Error(`Unexpected fetch ${u}`);
    };
    const game = { id: "g_fetch", espnEventId: "g_fetch", espnCompId: "g_fetch", away: "SA", home: "CLE", startTimestamp: Date.now(), allOdds: [{ providerId: "100", providerName: "DraftKings" }] };
    const props = await EHO.fetchEspnPropBets(game, { sport: "basketball", league: "nba", label: "NBA" }, ["100"]);
    assert.equal(props.length, 3, "Pair and duplicate rows must collapse to one row per market");
    assert.equal(fetched.filter(u => u.includes("/propBets")).length, 1);
    assert.ok(fetched.find(u => u.includes("/propBets")).includes("limit=1000"), "prop pages must use the larger page size");
    const total = props.find(p => p.market === "Total Points");
    assert.equal(total.overOdds, -113);
    assert.equal(total.underOdds, -105);
    assert.equal(total.team, "Cleveland Cavaliers");
    assert.equal(total.sportsbook, "DraftKings");
    assert.equal(total.quoteTs, Date.parse("2026-12-16T03:27:00Z"));
    const binary = props.find(p => p.market === "To Record a Double Double");
    assert.equal(binary.overOdds, 1000, "Duplicate binary rows keep the best available price");
    assert.equal(binary.lineDisplay, "Yes");
    assert.equal(binary.sourceQuoteAt, Date.parse("2026-12-16T03:28:00Z"));
    const milestone = props.find(p => p.market === "Points Milestones");
    assert.equal(milestone.line, 17.5);
    assert.equal(milestone.lineDisplay, "18+");
    assert.equal(milestone.allowedWagerTypes, "over");
  });

  it("prices over-only markets while keeping regular one-sided markets at NO PRICE", () => {
    const { QE } = loadQuantEngine();
    for (let i = 0; i < 6; i++) {
      QE.recordPlayerStatSample({ player: "Milestone Man", sport: "basketball", league: "NBA", marketKey: "Points", value: 22 + i, sampleKey: `ms-${i}` });
    }
    const out = QE.buildEvaluatedProps([{
      id: "over_only", player: "Milestone Man", team: "CLE", sport: "basketball", league: "NBA",
      market: "Points Milestones", line: 17.5, lineDisplay: "18+", overOdds: -110, underOdds: null,
      allowedWagerTypes: "over", sportsbook: "DraftKings", matchup: "SA @ CLE", quoteTs: Date.now()
    }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].lineDisplay, "18+");
    assert.equal(out[0].sideLean, "OVER");
    assert.notEqual(out[0].playRec, "NO PRICE");
    assert.ok(out[0].breakEvenProb > 0.51 && out[0].breakEvenProb < 0.54, `Expected break-even near 52.4%, got ${out[0].breakEvenProb}`);
    assert.ok(Number.isFinite(out[0].evPct));
    assert.equal(out[0].propKelly, 0);
  });

  it("scales quarter-scoped prop projections and hit rates to the quarter period", () => {
    const { QE } = loadQuantEngine();
    const vals = [18, 20, 22, 24, 26, 28, 30, 32];
    vals.forEach((v, i) => QE.recordPlayerStatSample({
      player: "Quarter Man", sport: "basketball", league: "NBA", marketKey: "Points", value: v, sampleKey: `q-${i}`
    }));
    const base = { player: "Quarter Man", team: "CLE", sport: "basketball", league: "NBA", overOdds: -110, underOdds: -110, sportsbook: "DraftKings", matchup: "SA @ CLE", quoteTs: Date.now() };
    const out = QE.buildEvaluatedProps([
      { ...base, id: "full", market: "Total Points", line: 24.5, lineDisplay: "24.5" },
      { ...base, id: "q1", market: "Points Milestones - 1st Quarter", line: 5.5, lineDisplay: "6+", allowedWagerTypes: "over" }
    ]);
    const full = out.find(p => p.id === "full"), q1 = out.find(p => p.id === "q1");
    assert.ok(full.projection >= 24 && full.projection <= 26, `Expected full-game projection near 25, got ${full.projection}`);
    assert.ok(q1.projection >= 5 && q1.projection <= 7.5, `Expected 1Q projection near a quarter of full-game, got ${q1.projection}`);
    assert.ok(q1.projection < full.projection * 0.35, "1Q projection must be period-scaled, not full-game");
    assert.ok(q1.chosenProb < 0.85, `1Q over probability must not be near-certain, got ${q1.chosenProb}`);
    assert.equal(q1.lineDisplay, "6+");
  });

  it("does not show fabricated probability or EV for markets without model data", () => {
    const { QE } = loadQuantEngine();
    const out = QE.buildEvaluatedProps([{
      id: "bin_missing", player: "No Logs", team: "CLE", sport: "basketball", league: "NBA",
      market: "To Record a Double Double", line: 0.5, lineDisplay: "Yes", overOdds: 620, underOdds: null,
      allowedWagerTypes: "over", sportsbook: "DraftKings", matchup: "SA @ CLE", quoteTs: Date.now()
    }]);
    assert.equal(out.length, 1);
    assert.equal(out[0].missingModelData, true);
    assert.equal(out[0].lineDisplay, "Yes");
    assert.equal(out[0].playRec, "MISSING MODEL DATA");
    assert.equal(out[0].chosenProb, null);
    assert.equal(out[0].evPct, null);
    assert.equal(out[0].hitRate, null);
    assert.equal(out[0].seasonAvg, null);
    assert.equal(out[0].fairOdds, null);
    assert.equal(out[0].propKelly, 0);
    assert.ok(out[0].breakEvenProb > 0.13 && out[0].breakEvenProb < 0.14);
  });

  it("measures line-shopping cents from even money (-110 to -105 is +5 cents)", () => {
    const { QE } = loadQuantEngine();
    const base = { player: "Shop Man", team: "CLE", sport: "basketball", league: "NBA", market: "Points", line: 24.5, matchup: "SA @ CLE", gameId: "g_shop" };
    const out = QE.buildEvaluatedProps([
      { ...base, id: "espn", sportsbook: "ESPN BET", overOdds: -110, underOdds: -110 },
      { ...base, id: "dk", sportsbook: "DraftKings", overOdds: -105, underOdds: -105 }
    ]);
    const espn = out.find(p => p.id === "espn");
    const dk = out.find(p => p.id === "dk");
    assert.equal(espn.bestBook, "DraftKings");
    assert.equal(espn.lineShopDeltaCents, 5);
    assert.equal(dk.lineShopDeltaCents, 0);
  });

  it("uses model spread cover probability instead of 50% when spread odds are missing", () => {
    const { QE } = loadQuantEngine();
    const marketGame = (overrides = {}) => ({
      id: "g_spread_no_odds", sport: "basketball", league: "NBA",
      away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
      startTimestamp: Date.now() + 3600000, status: "Scheduled", completed: false,
      homeMl: -190, awayMl: 160, homeSpread: -4.5, overUnder: 225.5,
      homeSpreadOdds: -110, awaySpreadOdds: -110, ...overrides
    });
    const [row] = QE.evaluateAllMatchups([marketGame({ homeSpreadOdds: null, awaySpreadOdds: null })]);
    assert.equal(row.hasSpreadLine, false);
    assert.equal(row.effHomeSpread, -4.5);
    assert.ok(Number.isFinite(row.spModelHomeCov) && Number.isFinite(row.spModelAwayCov), "model spread cover probabilities must be finite without spread odds");
    assert.ok(Math.abs(row.spModelHomeCov - 0.5) > 1e-6 && Math.abs(row.spModelAwayCov - 0.5) > 1e-6, "missing spread odds must not yield a 50/50 placeholder");
    assert.ok(Math.abs(row.spModelHomeCov + row.spModelAwayCov - 1) < 1e-6);
    assert.equal(row.spMarketHomeCov, null);
    assert.equal(row.spMarketAwayCov, null);
    assert.equal(row.spHomeCov, row.spModelHomeCov);
    assert.equal(row.spAwayCov, row.spModelAwayCov);
    assert.equal(row.spRecNoVig, null);
    assert.equal(row.spRecLine, null);
    assert.equal(row.spEv, -99);
    assert.ok(Math.abs(row.spRecProb - Math.max(row.spModelHomeCov, row.spModelAwayCov)) < 1e-9);
  });

  it("keeps market distinct from model and avoids a 0.5/0.53 prior when moneyline odds are missing", () => {
    const { QE } = loadQuantEngine();
    const g = {
      id: "g_ml_no_odds", sport: "basketball", league: "NBA",
      away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
      startTimestamp: Date.now() + 3600000, status: "Scheduled", completed: false,
      homeMl: null, awayMl: null, homeSpread: -4.5, overUnder: 225.5,
      homeSpreadOdds: -110, awaySpreadOdds: -110
    };
    const [row] = QE.evaluateAllMatchups([g]);
    assert.equal(row.hasMlLine, false);
    assert.equal(row.hasSpreadLine, true);
    assert.equal(row.effNvHome, null);
    assert.equal(row.effNvAway, null);
    assert.equal(row.mlNoVig, null);
    assert.equal(row.mlEdgePct, null);
    assert.equal(row.mlEv, -99);
    assert.ok(Number.isFinite(row.mlHomeProb) && Number.isFinite(row.mlAwayProb));
    assert.ok(Math.abs(row.mlHomeProb + row.mlAwayProb - 1) < 1e-6);
    assert.ok(Math.abs(row.mlHomeProb - 0.5) > 1e-6, "missing ML odds must not produce a 50/50 model probability");
    assert.ok(Math.abs(row.mlHomeProb - row.sim.modelOnlyProbHome) < 1e-9, "missing ML odds must keep the pure model probability");
    assert.ok(Number.isFinite(row.spMarketHomeCov) && Number.isFinite(row.spMarketAwayCov), "available spread odds must still provide market probabilities");
    assert.ok(Number.isFinite(row.spModelHomeCov) && Number.isFinite(row.spModelAwayCov), "spread model probabilities must stay separate from market values");
  });

  it("returns null game total probabilities when O/U is missing and keeps spread-implied team totals", () => {
    const { QE } = loadQuantEngine();
    const g = {
      id: "g_ou_missing", sport: "basketball", league: "NBA",
      away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
      startTimestamp: Date.now() + 3600000, status: "Scheduled", completed: false,
      homeMl: -190, awayMl: 160, homeSpread: -4.5, overUnder: null,
      homeSpreadOdds: null, awaySpreadOdds: null
    };
    const [row] = QE.evaluateAllMatchups([g]);
    assert.equal(row.hasGameOu, false);
    assert.equal(row.totalIsEstimate, true);
    assert.equal(row.gameOuProb, null);
    assert.equal(row.gameOverProb, null);
    assert.equal(row.gameUnderProb, null);
    assert.equal(row.gameOuSide, null);
    assert.ok(row.impliedHomeTot > row.impliedAwayTot, "team totals must still use the spread line when spread odds are missing");
    assert.ok(Math.abs((row.impliedHomeTot - row.impliedAwayTot) - 4.5) < 0.2);
  });

  it("does not carry model spread probabilities when matchup data is missing", () => {
    const { QE } = loadQuantEngine();
    const g = {
      id: "g_missing_model", sport: "basketball", league: "NBA",
      away: "TBD", awayFull: "TBD", home: "TBD", homeFull: "TBD",
      startTimestamp: Date.now() + 3600000, status: "Scheduled", completed: false,
      homeMl: null, awayMl: null, homeSpread: -4.5, overUnder: null,
      homeSpreadOdds: null, awaySpreadOdds: null
    };
    const [row] = QE.evaluateAllMatchups([g]);
    assert.equal(row.missingModelData, true);
    assert.equal(row.spModelHomeCov, null);
    assert.equal(row.spModelAwayCov, null);
    assert.equal(row.spHomeCov, null);
    assert.equal(row.spAwayCov, null);
    assert.equal(row.spRecLine, null);
    assert.equal(row.bestEdgePct, -99);
  });
});

describe("Shared request limiter", () => {
  function loadLimiterEHO(fetchImpl, dataSettings = { maxConcurrency: 3, requestTimeoutMs: 500 }) {
    const { QE, state, sandbox, root } = loadQuantEngine();
    state.dataSettings = { ...state.dataSettings, ...dataSettings };
    Object.assign(sandbox, {
      fetch: fetchImpl, AbortController, URL, URLSearchParams: globalThis.URLSearchParams,
      setTimeout, clearTimeout, encodeURIComponent
    });
    vm.runInContext(fs.readFileSync(path.join(root, "espn-historical-odds.js"), "utf8"), sandbox);
    const EHO = sandbox.window.EspnHistoricalOdds;
    EHO.configure({ getState: () => state, log: () => {} });
    return { EHO, state };
  }

  it("caps active requests at maxConcurrency and records shared queue stats", async () => {
    let active = 0, peak = 0;
    const pending = [];
    const fetchImpl = (url, init) => new Promise((resolve, reject) => {
      active += 1;
      peak = Math.max(peak, active);
      let settled = false;
      const finish = (fn, value) => { if (settled) return; settled = true; active -= 1; fn(value); };
      const release = () => finish(resolve, { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ url: String(url) }) });
      if (init?.signal?.aborted) {
        finish(reject, Object.assign(new Error("aborted"), { name: "AbortError" }));
        return;
      }
      pending.push({ release });
      if (init?.signal) init.signal.addEventListener("abort", () => finish(reject, Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    });
    const { EHO, state } = loadLimiterEHO(fetchImpl, { maxConcurrency: 3, requestTimeoutMs: 500 });
    EHO.resetRequestLimiterStats();
    const pendingCalls = Array.from({ length: 5 }, (_, i) => EHO.fetchJsonWithTimeout(`https://example.test/limiter/${i}`, 500));
    await new Promise(r => setTimeout(r, 20));
    assert.equal(active, 3, "only maxConcurrency fetches may run together");
    assert.equal(pending.length, 3);
    let stats = EHO.getRequestLimiterStats();
    assert.equal(stats.limit, 3);
    assert.equal(stats.active, 3);
    assert.equal(stats.queued, 2);
    assert.equal(stats.peak, 3);
    assert.equal(stats.requests, 3);
    assert.equal(stats.maxQueue, 2);
    while (pending.length) {
      pending.shift().release();
      await new Promise(r => setTimeout(r, 10));
    }
    const results = await Promise.all(pendingCalls);
    assert.equal(results.length, 5);
    assert.ok(results.every((r, i) => r.url === `https://example.test/limiter/${i}`));
    assert.equal(peak, 3, "active fetch count must never exceed maxConcurrency");
    stats = EHO.getRequestLimiterStats();
    assert.equal(stats.active, 0);
    assert.equal(stats.queued, 0);
    assert.equal(stats.requests, 5);
    state.dataSettings.maxConcurrency = 1;
    assert.equal(EHO.getRequestLimiterStats().limit, 2, "limiter must clamp low maxConcurrency values");
    state.dataSettings.maxConcurrency = -5;
    assert.equal(EHO.getRequestLimiterStats().limit, 2, "negative maxConcurrency must clamp like scoreboard sync");
    state.dataSettings.maxConcurrency = 0;
    assert.equal(EHO.getRequestLimiterStats().limit, 12, "zero maxConcurrency must use the default limit");
    state.dataSettings.maxConcurrency = 99;
    assert.equal(EHO.getRequestLimiterStats().limit, 12, "limiter must clamp high maxConcurrency values");
  });

  it("releases limiter slots when a task rejects", async () => {
    const { EHO } = loadLimiterEHO(async () => { throw new Error("unexpected fetch"); }, { maxConcurrency: 2, requestTimeoutMs: 200 });
    EHO.resetRequestLimiterStats();
    await assert.rejects(EHO.runWithRequestSlot(async () => { throw new Error("slot task failed"); }), /slot task failed/);
    let stats = EHO.getRequestLimiterStats();
    assert.equal(stats.active, 0, "a rejected task must release its limiter slot");
    assert.equal(stats.queued, 0);
    assert.equal(stats.requests, 1);
    const value = await EHO.runWithRequestSlot(async () => 42);
    assert.equal(value, 42, "the next request must acquire the released slot");
    stats = EHO.getRequestLimiterStats();
    assert.equal(stats.active, 0);
    assert.equal(stats.requests, 2);
  });

  it("resolves each provider id once across leagues and concurrent calls", async () => {
    const detailCalls = [];
    const fetchImpl = async (rawUrl) => {
      const u = String(rawUrl);
      const ok = (data) => ({ ok: true, status: 200, headers: { get: () => null }, json: async () => data });
      if (/\/providers\?/.test(u)) {
        const origin = u.match(/^(https:\/\/sports\.core\.api\.espn\.com\/v2\/sports\/[^/]+\/leagues\/[^/]+)/)[1];
        return ok({ count: 2, pageCount: 1, items: [
          { $ref: `${origin}/providers/100?lang=en&region=us` },
          { $ref: `${origin}/providers/58?lang=en&region=us` }
        ] });
      }
      const m = u.match(/\/providers\/(\d+)/);
      if (m) {
        detailCalls.push(m[1]);
        await new Promise(r => setTimeout(r, 5));
        return ok({ id: m[1], name: m[1] === "100" ? "Draft Kings" : "ESPN BET" });
      }
      throw new Error(`Unexpected fetch ${u}`);
    };
    const { EHO } = loadLimiterEHO(fetchImpl, { maxConcurrency: 8, requestTimeoutMs: 500 });
    const [nba, nfl, nhl] = await Promise.all([
      EHO.fetchEspnProviders("basketball", { sport: "basketball", league: "nba", label: "NBA" }),
      EHO.fetchEspnProviders("football", { sport: "football", league: "nfl", label: "NFL" }),
      EHO.fetchEspnProviders("hockey", { sport: "hockey", league: "nhl", label: "NHL" })
    ]);
    assert.equal(nba.length, 2);
    assert.equal(nfl.length, 2);
    assert.equal(nhl.length, 2);
    assert.equal(nba[0].name, "Draft Kings");
    assert.equal(nhl[1].name, "ESPN BET");
    assert.deepEqual(detailCalls.sort(), ["100", "58"], "each provider detail must be fetched once across all leagues");
  });

  it("does not start a request timeout while the request waits in the shared queue", async () => {
    const pending = [];
    const fetchImpl = (url, init) => new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => { if (settled) return; settled = true; fn(value); };
      if (init?.signal?.aborted) {
        finish(reject, Object.assign(new Error("aborted"), { name: "AbortError" }));
        return;
      }
      pending.push({ release: () => finish(resolve, { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ url: String(url) }) }) });
      if (init?.signal) init.signal.addEventListener("abort", () => finish(reject, Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
    });
    const { EHO } = loadLimiterEHO(fetchImpl, { maxConcurrency: 2, requestTimeoutMs: 500 });
    const p1 = EHO.fetchJsonWithTimeout("https://example.test/wait/1", 500);
    const p2 = EHO.fetchJsonWithTimeout("https://example.test/wait/2", 500);
    await new Promise(r => setTimeout(r, 10));
    const queuedAt = Date.now();
    const p3 = EHO.fetchJsonWithTimeout("https://example.test/wait/3", 45);
    await new Promise(r => setTimeout(r, 80));
    assert.equal(pending.length, 2, "third request must wait while both slots are busy");
    const first = pending.shift(), second = pending.shift();
    first.release();
    second.release();
    await new Promise(r => setTimeout(r, 10));
    assert.equal(pending.length, 1, "third request must start after earlier requests release slots");
    assert.ok(Date.now() - queuedAt >= 80, "queued request must survive longer than its timeout while waiting");
    pending.shift().release();
    const r3 = await p3;
    assert.equal(r3.url, "https://example.test/wait/3");
    await Promise.all([p1, p2]);
  });
});
