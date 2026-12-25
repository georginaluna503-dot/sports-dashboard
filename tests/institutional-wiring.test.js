"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadEngine(customState = {}) {
  const state = {
    scores: [], props: [], futures: [], providers: [],
    betBetterRankings: [], betBetterPredictions: [], standings: [],
    teamHistory: {}, leagueStats: {}, pregameSnapshots: {}, marketSteamHistory: {},
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 250 },
    ...customState
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, Float64Array, Int32Array
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js", "ml-ratings.js",
    "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js", "backtest-report.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js",
    "quant-engine.js"
  ]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
  }
  const QE = sandbox.window.QuantEngine;
  QE.configure({
    getState: () => state,
    log: () => {},
    fmtGameDateTime: (ts) => (ts ? new Date(ts).toISOString() : "Date TBD"),
    dedupeGamesList: (list) => list
  });
  return { QE, state, sandbox };
}

function game(overrides = {}) {
  const g = {
    id: "g_base", sport: "basketball", league: "NBA",
    away: "LAL", awayFull: "Los Angeles Lakers",
    home: "BOS", homeFull: "Boston Celtics",
    startTimestamp: Date.now() + 3600000,
    status: "Scheduled", completed: false,
    homeMl: -190, awayMl: 160, homeSpread: -4.5, overUnder: 225.5,
    homeSpreadOdds: -110, awaySpreadOdds: -110,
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

describe("Institutional wiring suite", () => {
  it("uses observed source-timed consensus for moneyline and same-spread consensus", () => {
    const { QE } = loadEngine();
    const gMulti = game({
      id: "g_multi",
      allOdds: [
        { providerName: "DraftKings", homeMl: -190, awayMl: 160, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110 },
        { providerName: "ESPN BET", homeMl: -200, awayMl: 170, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -112 }
      ]
    });
    const [row] = QE.evaluateAllMatchups([gMulti]);
    assert.equal(row.consensusMeta.synthetic, false);
    assert.equal(row.consensusMeta.verifiedObserved, true);
    assert.equal(row.consensusMeta.bookCount, 2);
    assert.match(row.consensusMeta.label, /Observed multi-book consensus/);
    assert.ok(row.spreadConsensusMeta && row.spreadConsensusMeta.bookCount === 2);
    assert.equal(row.spreadConsensusMeta.synthetic, false);
    assert.equal(row.spreadConsensusMeta.verifiedObserved, true);
    assert.equal(row.sizingEligible, true);
    assert.equal(row.actionable, true);
    assert.equal(row.evQuality, "OK");
    assert.equal(row.weakEv, false);

    const direct = require(path.join(root, "market-integrity.js")).observedConsensus([
      { bookId: "DraftKings", marketKey: "g_multi|ML|FULL|2WAY", sourceQuoteAt: gMulti.allOdds[0].sourceQuoteAt, odds: [-190, 160] },
      { bookId: "ESPN BET", marketKey: "g_multi|ML|FULL|2WAY", sourceQuoteAt: gMulti.allOdds[1].sourceQuoteAt, odds: [-200, 170] }
    ]);
    assert.ok(direct && direct.verifiedObserved);
    assert.ok(Math.abs(row.consensusMeta.marketDispersionSd - direct.marketDispersionSd) < 1e-9);
    assert.ok(Math.abs(row.consensusMeta.consensusHomeProb - direct.consensusProbs[0]) < 1e-12);

    const a = QE.evaluateAllMatchups([game({
      id: "g_cons_a", homeMl: -130, awayMl: 115,
      allOdds: [
        { providerName: "DraftKings", homeMl: -150, awayMl: 130, spread: -3, homeSpreadOdds: -110, awaySpreadOdds: -110 },
        { providerName: "ESPN BET", homeMl: -130, awayMl: 115, spread: -3, homeSpreadOdds: -110, awaySpreadOdds: -110 }
      ]
    })])[0];
    const b = QE.evaluateAllMatchups([game({
      id: "g_cons_b", homeMl: -260, awayMl: 220,
      allOdds: [
        { providerName: "DraftKings", homeMl: -260, awayMl: 220, spread: -3, homeSpreadOdds: -110, awaySpreadOdds: -110 },
        { providerName: "ESPN BET", homeMl: -230, awayMl: 190, spread: -3, homeSpreadOdds: -110, awaySpreadOdds: -110 }
      ]
    })])[0];
    assert.ok(b.mlHomeProb > a.mlHomeProb + 0.01, "A sharper home price must raise the model home probability");
  });

  it("marks single-book and stale lines as weak in matchup and prop evaluation", () => {
    const { QE, state } = loadEngine({ lastUpdated: Date.now() });
    const [single] = QE.evaluateAllMatchups([game({ id: "g_single" })]);
    assert.equal(single.consensusMeta.bookCount, 0);
    assert.equal(single.consensusMeta.verifiedObserved, false);
    assert.match(single.consensusMeta.label, /Consensus unavailable/);
    assert.equal(single.sizingEligible, false);
    assert.equal(single.mlSignal, "PASS");
    assert.equal(single.evQuality, "WEAK_SINGLE_BOOK");
    assert.equal(single.weakEv, true);

    state.lastUpdated = Date.now() - 45 * 60000;
    const staleTs = Date.now() - 45 * 60000;
    const [stale] = QE.evaluateAllMatchups([game({
      id: "g_stale",
      allOdds: [
        { providerName: "DraftKings", homeMl: -190, awayMl: 160, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110, sourceQuoteAt: staleTs },
        { providerName: "ESPN BET", homeMl: -200, awayMl: 170, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -112, sourceQuoteAt: staleTs }
      ]
    })]);
    assert.ok(stale.quoteAgeMin >= 44.9 && stale.quoteAgeMin <= 45.2);
    assert.equal(stale.sourceQuoteVerified, true);
    assert.equal(stale.sizingEligible, false);
    assert.equal(stale.evQuality, "WEAK_STALE_QUOTE");
    assert.equal(stale.weakEv, true);

    const prop = {
      id: "pp1", gameId: "g_single", sport: "basketball", league: "NBA",
      player: "Jayson Tatum", team: "BOS", teamFull: "Boston Celtics", matchup: "LAL @ BOS",
      market: "Points", line: 27.5, overOdds: -110, underOdds: -110,
      sportsbook: "PrizePicks", source: "PrizePicks", importedPp: true
    };
    state.lastUpdated = Date.now();
    const freshRows = QE.buildEvaluatedProps([prop, { ...prop, id: "dk1", sportsbook: "DraftKings", source: "ESPN" }]);
    const fresh = freshRows.find(r => r.id === "pp1");
    assert.equal(fresh.propBookCount, 2);
    assert.equal(fresh.evQuality, "WEAK_STALE_QUOTE", "missing quote time must stay weak even with two books");
    assert.equal(fresh.weakEv, true);
    assert.equal(fresh.dataSourceLabel, "PrizePicks (imported JSON)");

    const bb = QE.buildEvaluatedProps([{
      ...prop, id: "bb1", player: "LeBron James", sportsbook: "BetBetter", source: "BetBetter",
      importedBb: true, team: "LAL", teamFull: "Los Angeles Lakers"
    }])[0];
    assert.equal(bb.weakEv, true);
    assert.equal(bb.evQuality, "WEAK_SINGLE_BOOK");
    assert.equal(bb.dataSourceLabel, "BetBetter (imported JSON)");

    const stalePropTs = Date.now() - 45 * 60000;
    const staleProps = QE.buildEvaluatedProps([
      { ...prop, quoteTs: stalePropTs },
      { ...prop, id: "dk1", sportsbook: "DraftKings", quoteTs: Date.now() }
    ]);
    assert.equal(staleProps.find(r => r.id === "pp1").evQuality, "WEAK_STALE_QUOTE");
    assert.equal(staleProps.find(r => r.id === "pp1").quoteAgeMin, 45);
    const noTsProp = QE.buildEvaluatedProps([{ ...prop, id: "nots", quoteTs: undefined }])[0];
    assert.equal(noTsProp.quoteAgeMin, null, "Missing prop quote timestamp must not inherit score refresh time");
    assert.equal(noTsProp.weakEv, true, "Missing quote time must be flagged weak");
    const futureTs = Date.now() + 10 * 60000;
    const futureProp = QE.buildEvaluatedProps([
      { ...prop, quoteTs: futureTs },
      { ...prop, id: "dk1", sportsbook: "DraftKings", quoteTs: Date.now() }
    ]).find(r => r.id === "pp1");
    assert.equal(futureProp.evQuality, "WEAK_STALE_QUOTE", "Future quote time must be flagged weak");
    assert.ok(futureProp.quoteAgeMin < 0);
  });

  it("prices basketball quarter spreads with expectedValueAsianQuarterLine", () => {
    const { QE } = loadEngine();
    const [quarter] = QE.evaluateAllMatchups([game({
      id: "g_quarter", homeMl: -170, awayMl: 145, homeSpread: -3.25, overUnder: 221.5
    })]);
    assert.equal(quarter.spEvMethod, "asian_quarter");
    assert.ok(quarter.spQuarterEv && Number.isFinite(quarter.spQuarterEv.homeEvPct));
    assert.ok(Number.isFinite(quarter.spQuarterEv.awayEvPct));
    assert.ok(Math.abs(quarter.spHomeEv - quarter.spQuarterEv.homeEvPct) < 0.01);
    assert.ok(Math.abs(quarter.spAwayEv - quarter.spQuarterEv.awayEvPct) < 0.01);

    const [standard] = QE.evaluateAllMatchups([game({ id: "g_std", homeSpread: -3.5 })]);
    assert.equal(standard.spEvMethod, "standard");
    assert.equal(standard.spQuarterEv, null);
  });

  it("feeds roster-scratch Elo into the simulation and matches alias team names", () => {
    const { QE } = loadEngine();
    const args = {
      awayName: "Los Angeles Lakers", homeName: "Boston Celtics", sportCat: "basketball",
      leagueCode: "NBA", baseProbHome: 0.5, spreadNum: -3,
      gameObj: { id: "g_scratch", startTimestamp: Date.now() + 3600000 }
    };
    QE.resetEngine();
    const baseSim = QE.runEnsembleSimulationForMatchup(args);
    QE.resetEngine();
    QE.ratingStore.injuries.set("lal-star", { team: "LAL", statusCode: "OUT", position: "SF" });
    const injSim = QE.runEnsembleSimulationForMatchup(args);
    assert.ok(injSim.rosterScratch.eloDeltaHome > 0, "Away injury must add Elo to the home side");
    assert.ok(injSim.probHome > baseSim.probHome, "Scratch Elo delta must raise the home win probability");

    QE.resetEngine();
    QE.ratingStore.injuries.set("kc-qb", { team: "KC", statusCode: "OUT", position: "QB" });
    const fb = QE.runEnsembleSimulationForMatchup({
      awayName: "Buffalo Bills", homeName: "Kansas City Chiefs", sportCat: "football",
      leagueCode: "NFL", baseProbHome: 0.5, spreadNum: -2.5,
      gameObj: { id: "g_fb", startTimestamp: Date.now() + 3600000 }
    });
    assert.ok(fb.situational.flags.some(f => /Home QB OUT/i.test(f)), `Expected alias-matched QB OUT flag, got ${fb.situational.flags.join(",")}`);
  });

  it("applies teammate usage redistribution to prop projections", () => {
    const { QE } = loadEngine({
      scores: [game({ id: "g_p", startTimestamp: Date.now() + 3600000 })]
    });
    const prop = {
      id: "pr1", gameId: "g_p", sport: "basketball", league: "NBA",
      player: "Jayson Tatum", team: "BOS", teamFull: "Boston Celtics",
      matchup: "LAL @ BOS", market: "Points", line: 27.5,
      overOdds: -110, underOdds: -110, sportsbook: "DraftKings"
    };
    QE.resetEngine();
    const before = QE.buildEvaluatedProps([prop])[0];
    assert.equal(before.teammateUsageBoostPct, 0);
    assert.ok(Math.abs(before.projection - 27.5) < 0.6, `Market prior projection must sit near the 27.5 line, got ${before.projection}`);
    QE.ratingStore.injuries.set("jaylenbrown", { team: "BOS", statusCode: "OUT", player: "Jaylen Brown" });
    const after = QE.buildEvaluatedProps([prop])[0];
    assert.ok(after.teammateUsageBoostPct > 0, "Scratched teammate must raise usage boost");
    assert.ok(after.projection > before.projection, "Usage boost must raise the projection");
    assert.equal(after.scratchedTeammates, 1);
    assert.equal(after.contextMeta.usageRedistributionPct, after.teammateUsageBoostPct);
    const aliasProp = { ...prop, id: "pr1_alias", team: "Boston Celtics" };
    const aliasEval = QE.buildEvaluatedProps([aliasProp])[0];
    assert.equal(aliasEval.scratchedTeammates, 1, "An abbreviation injury team must match the full prop team name");
    assert.equal(aliasEval.teammateUsageBoostPct, after.teammateUsageBoostPct);
  });

  it("records odds history and detects steam moves during evaluation", () => {
    const now = Date.now();
    const { QE, state } = loadEngine({
      marketSteamHistory: {
        g_steam: {
          openHomeMl: -150, openAwayMl: 130, openSpread: -3,
          closeHomeMl: -150, closeAwayMl: 130, closeSpread: -3,
          capturedAt: now - 600000,
          history: [
            { ts: now - 480000, homeProb: 0.30 },
            { ts: now - 60000, homeProb: 0.50, booksMoved: 2 }
          ]
        }
      }
    });
    const [row] = QE.evaluateAllMatchups([game({ id: "g_steam", homeMl: -150, awayMl: 130, homeSpread: -3 })]);
    assert.equal(row.steamDetected, true);
    assert.equal(row.steamDirection, "HOME_STEAM");
    assert.ok(row.steamDeltaProb > 0.015);
    assert.ok(Array.isArray(state.marketSteamHistory.g_steam.history));
    assert.ok(state.marketSteamHistory.g_steam.history.length >= 2);
    assert.equal(state.pregameSnapshots.g_steam, undefined, "Steam bookkeeping must stay out of settlement snapshots");
    // Market steam must not trigger from a model-probability change with unchanged odds.
    const { QE: QE2 } = loadEngine();
    const gId = "g_no_steam";
    QE2.resetEngine();
    const first = QE2.evaluateAllMatchups([game({ id: gId, homeMl: -150, awayMl: 130, homeSpread: -3 })])[0];
    assert.equal(first.steamDetected, false);
    QE2.ratingStore.injuries.set("bos-star", { team: "BOS", statusCode: "OUT", position: "SF" });
    const second = QE2.evaluateAllMatchups([game({ id: gId, homeMl: -150, awayMl: 130, homeSpread: -3 })])[0];
    assert.equal(second.steamDetected, false, "Injury-driven model change with identical odds must not count as market steam");
    assert.equal(second.steamBooksMoved, 0);
  });

  it("marks spread EV weak when listed books post different spreads", () => {
    const { QE } = loadEngine();
    const [row] = QE.evaluateAllMatchups([game({
      id: "g_mixed_spread",
      allOdds: [
        { providerName: "DraftKings", homeMl: -190, awayMl: 160, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110 },
        { providerName: "ESPN BET", homeMl: -200, awayMl: 170, spread: -3.5, homeSpreadOdds: -108, awaySpreadOdds: -112 }
      ]
    })]);
    assert.equal(row.spreadConsensusMeta, null);
    assert.equal(row.weakEv, true);
    assert.equal(row.evQuality, "WEAK_SINGLE_BOOK");
    assert.match(row.evQualityLabel, /spread quote single-book/);
  });

  it("adds walk-forward, CLV and sample-gate labels to backtest and calibration records", () => {
    const { QE, state, sandbox } = loadEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "backtest-harness.js"), "utf8"), sandbox, { filename: "backtest-harness.js" });
    const BH = sandbox.window.BacktestHarness;
    const games = [
      { id: "bt1", sport: "basketball", home: "BOS", away: "MIA", homeScore: 110, awayScore: 100, openHomeOdds: -110, openAwayOdds: -110, closeHomeOdds: -140, closeAwayOdds: 120, startTimestamp: 1000, source: "ESPN" },
      { id: "bt2", sport: "basketball", home: "LAL", away: "DEN", homeScore: 102, awayScore: 105, openHomeOdds: -120, openAwayOdds: 100, closeHomeOdds: -110, closeAwayOdds: -110, startTimestamp: 2000, source: "ESPN" }
    ];
    const res = BH.runMatchupBacktest(games, { evThreshold: -1 });
    assert.equal(res.evaluationScope, "walk-forward-chronological");
    assert.match(res.clvSource, /proxy/i);
    assert.equal(res.sharpClvAvailable, false);
    assert.equal(res.sampleGate.passed, false);
    assert.ok(res.sampleGate.minGames === 200 && res.sampleGate.minBets === 100);
    assert.ok(Array.isArray(res.warnings) && res.warnings.length >= 1);
    assert.ok(res.marketBaseline && Number.isFinite(res.marketBaseline.brier));
    assert.ok(Number.isFinite(res.marketBaseline.logLoss));
    assert.ok(Number.isFinite(res.marketBaseline.ece));
    assert.ok(Number.isFinite(res.ece));
    assert.ok(Number.isFinite(res.bssPct));

    const propCal = QE.runEspnPropCalibration({ log: false });
    assert.equal(propCal.evaluationScope, "baseline");
    assert.equal(propCal.sampleGate.passed, false);
    assert.equal(state.props.length, 0);
  });

  it("scores local calibration snapshots with ECE and log-loss against the market baseline", () => {
    const { sandbox } = loadEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "backtest-harness.js"), "utf8"), sandbox, { filename: "backtest-harness.js" });
    const BH = sandbox.window.BacktestHarness;
    assert.equal(BH.brierScore([0.5, 0.5], [1, 0]), 0.25);
    assert.ok(Math.abs(BH.logLoss([0.5, 0.5], [1, 0]) - Math.log(2)) < 1e-12);
    assert.ok(Math.abs(BH.expectedCalibrationError([0.8, 0.8], [1, 0], 5) - 0.3) < 1e-9);
    assert.equal(BH.expectedCalibrationError([0.5, 0.5], [1, 0], 5), 0);

    const teams = ["BOS", "LAL", "MIA", "DEN", "GSW", "PHX", "MIL", "NYK"];
    const games = Array.from({ length: 10 }, (_, i) => {
      const home = teams[i % teams.length], away = teams[(i + 3) % teams.length];
      const hs = 100 + (i * 5) % 18, as = 96 + (i * 3) % 15;
      return {
        id: `cal_${i}`, sport: "basketball", league: "NBA",
        home, away, homeTeam: home, awayTeam: away,
        homeScore: hs === as ? hs + 1 : hs, awayScore: as,
        openHomeOdds: -110 - (i % 3) * 10, openAwayOdds: -110 + (i % 2) * 20,
        closeHomeOdds: -120 - (i % 4) * 5, closeAwayOdds: 105 + (i % 3) * 10,
        dateMs: 1700000000000 + i * 3 * 86400000,
        startTimestamp: 1700000000000 + i * 3 * 86400000,
        status: "Final", completed: true, source: "ESPN"
      };
    });
    const res = BH.runMatchupBacktest(games, { evThreshold: -1, minGamesGate: 5, minBetsGate: 1 });
    assert.equal(res.count, 10);
    for (const key of ["brier", "logLoss", "ece", "marketBrier", "marketLogLoss", "marketEce"]) {
      assert.ok(Number.isFinite(res[key]), `${key} must be finite`);
    }
    assert.equal(res.marketBaseline.games, 10);
    assert.equal(res.sampleGate.passed, false, "10 bets cannot pass the 2% ROI statistical-power gate");
    assert.ok(res.sampleGate.powerGate && res.sampleGate.powerGate.passed === false);
    assert.ok(res.separateBacktests && res.separateBacktests.pairedN === 10, "Separate model-only/market-informed backtests must run");
    assert.ok(res.separateBacktests.modelOnlyVsMarket && res.separateBacktests.modelOnlyVsMarket.brierImprovement, "Paired Brier CI must be present");
    assert.ok(Number.isFinite(res.bssPct));
    assert.ok(res.warnings.some(w => /underpowered/i.test(w)), "Small ROI samples must warn that they are underpowered");

    const suite = BH.runFullSuite({ games, props: [], source: "local-espn-snapshot" });
    assert.equal(suite.source, "local-espn-snapshot");
    assert.equal(suite.matchups.count, 10);
    assert.ok(suite.calibration, "Local snapshot suite must produce a calibration record");
    assert.equal(suite.calibration.sampleCount, 10);
    assert.equal(suite.calibration.target, "home-win-or-expected-points-share");
    assert.equal(suite.calibration.sampleGate.passed, false, "10 games stay below the 30-game calibration gate");
    assert.equal(suite.calibration.evaluationScope, "in-sample-not-held-out");
    assert.ok(Number.isFinite(suite.calibration.brierCal) && Number.isFinite(suite.calibration.eceCal));
  });

  it("keeps split-module APIs (sim-tennis, sim-models, engine-golf) working", () => {
    const tennis = require(path.join(root, "sim-tennis.js"));
    const sim = require(path.join(root, "sim-models.js"));
    const golf = require(path.join(root, "engine-golf.js"));
    assert.ok(Math.abs(tennis.tennisSuperTiebreakProb(0.5, 10) - 0.5) < 1e-9);
    assert.equal(typeof sim.tennisSuperTiebreakProb, "function");
    assert.ok(Math.abs(sim.tennisSuperTiebreakProb(0.6, 10) - tennis.tennisSuperTiebreakProb(0.6, 10)) < 1e-12);
    assert.equal(typeof golf.createGolfEvaluation, "function");

    const { QE } = loadEngine();
    const out = QE.evaluateGolfTournament({
      id: "t1", currentRound: 2,
      players: [{ name: "Player A", toPar: -2, order: 1 }, { name: "Player B", toPar: 1, order: 2 }]
    }, { trials: 200 });
    assert.equal(out.evaluatedPlayers.length, 2);
    const totalWin = out.evaluatedPlayers.reduce((sum, p) => sum + p.winProbPct, 0);
    assert.ok(Math.abs(totalWin - 100) < 0.3, `Golf win probabilities must sum to 100, got ${totalWin}`);
  });

  it("applies stale-quote Kelly haircut and liquidity caps through live matchup and prop evaluation", () => {
    const { QE } = loadEngine();
    const now = Date.now();
    const books = [
      { providerId: "58", providerName: "ESPN BET", homeMl: 105, awayMl: -105, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110 },
      { providerName: "DraftKings", homeMl: 105, awayMl: -105, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110 }
    ];
    QE.resetEngine();
    const fresh = QE.evaluateAllMatchups([game({ id: "g_kelly_live", allOdds: books, oddsUpdatedAt: now })])[0];
    QE.resetEngine();
    const stale = QE.evaluateAllMatchups([game({ id: "g_kelly_live", allOdds: books, oddsUpdatedAt: now - 60 * 60000 })])[0];
    assert.ok(fresh.quoteAgeMin >= 0 && fresh.quoteAgeMin < 1);
    assert.ok(stale.quoteAgeMin >= 59.9 && stale.quoteAgeMin <= 60.2);
    assert.equal(fresh.sizingEligible, true);
    assert.equal(stale.sizingEligible, false);
    assert.ok(fresh.bestEv > 0 && fresh.bestKelly > 0, "Fresh prime-edge game must size above zero");
    assert.ok(stale.bestKelly < fresh.bestKelly, `Stale quote must remove matchup Kelly (${stale.bestKelly} vs ${fresh.bestKelly})`);
    assert.equal(stale.bestKelly, 0);

    const prop = {
      id: "pk1", gameId: "g_prop_kelly", sport: "basketball", league: "NBA",
      player: "Jayson Tatum", team: "BOS", teamFull: "Boston Celtics", matchup: "LAL @ BOS",
      market: "Points", line: 27.5, overOdds: -110, underOdds: -110,
      sportsbook: "PrizePicks", importedPp: true, bbProjection: 31.0, bbWinProb: 0.64
    };
    const twin = { ...prop, id: "pk2", sportsbook: "DraftKings", quoteTs: now };
    QE.resetEngine();
    const freshProp = QE.buildEvaluatedProps([{ ...prop, quoteTs: now }, twin])[0];
    QE.resetEngine();
    const staleProp = QE.buildEvaluatedProps([{ ...prop, quoteTs: now - 60 * 60000 }, twin])[0];
    assert.ok(freshProp.propKelly > 0, "Fresh prop with small edge must size above zero");
    assert.ok(staleProp.propKelly < freshProp.propKelly, "Stale prop quote must reduce Kelly");
    assert.ok(staleProp.propKelly < freshProp.propKelly, "Stale haircut must shrink the prop stake");
  });

  it("applies teammate usage redistribution once on profile-backed projections", () => {
    const { QE } = loadEngine({
      scores: [game({ id: "g_profile_usage", startTimestamp: Date.now() + 3600000 })]
    });
    QE.resetEngine();
    for (let i = 1; i <= 10; i++) {
      QE.recordPlayerStatSample({
        player: "Jayson Tatum", team: "BOS", sport: "basketball", league: "NBA",
        marketKey: "Points", value: 24 + (i % 5) * 2, sampleKey: `usage-${i}`
      });
    }
    const prop = {
      id: "pr_usage", gameId: "g_profile_usage", sport: "basketball", league: "NBA",
      player: "Jayson Tatum", team: "BOS", teamFull: "Boston Celtics",
      matchup: "LAL @ BOS", market: "Points", line: 27.5,
      overOdds: -110, underOdds: -110, sportsbook: "DraftKings"
    };
    const before = QE.buildEvaluatedProps([prop])[0];
    QE.ratingStore.injuries.set("jaylenbrown", { team: "BOS", statusCode: "OUT", player: "Jaylen Brown" });
    const after = QE.buildEvaluatedProps([prop])[0];
    assert.ok(after.teammateUsageBoostPct > 0);
    assert.equal(after.contextMeta.usageBoost, 1, "Generic injury usage shock must not stack with redistribution");
    const ratio = after.projection / before.projection;
    const expected = 1 + after.teammateUsageBoostPct / 100;
    assert.ok(Math.abs(ratio - expected) < 0.002, `Projection ratio ${ratio} must match one usage boost ${expected}`);
  });

  it("keeps tennis inversion, first-half conversion, and MC derivative math consistent", () => {
    const SIM = require(path.join(root, "sim-models.js"));
    const { QE } = loadEngine();
    const t90 = SIM.tennisPointProbFromMatch(0.90, false);
    assert.ok(Math.abs(SIM.tennisMatchProbFromPoint(t90, false) - 0.90) < 0.01);
    const hi = SIM.tennisPointProbFromMatch(0.995, false);
    const lo = SIM.tennisPointProbFromMatch(0.005, false);
    assert.ok(hi > 0.55 && hi < 0.75, `Expected extreme match prob to invert inside the curve, got ${hi}`);
    assert.ok(Math.abs(hi + lo - 1) < 0.002, "Symmetric target probabilities must invert symmetrically");

    assert.ok(Math.abs(SIM.tennisTwoServerMatchProb(0.5, false, true, 0.07) - 0.5) < 0.002, "Equal two-server players must be a coin flip");
    assert.ok(Math.abs(SIM.tennisTwoServerMatchProb(0.3, false, true, 0.07) + SIM.tennisTwoServerMatchProb(0.7, false, true, 0.07) - 1) < 0.003,
      "Two-server tennis match probabilities must be symmetric");
    let tLo = 0.001, tHi = 0.999;
    const twoServerTarget = 0.72;
    for (let ti = 0; ti < 60; ti++) {
      const mid = 0.5 * (tLo + tHi);
      if (SIM.tennisTwoServerMatchProb(mid, false, true, 0.07) < twoServerTarget) tLo = mid; else tHi = mid;
    }
    const ppTwo = 0.5 * (tLo + tHi);
    assert.ok(Math.abs(SIM.tennisTwoServerMatchProb(ppTwo, false, true, 0.07) - twoServerTarget) < 0.002, "Two-server inversion must round-trip");
    const ppTwoInverse = SIM.tennisPointProbFromTwoServerMatch(twoServerTarget, false, true, 0.07);
    assert.ok(Math.abs(ppTwoInverse - ppTwo) < 1e-6, "Two-server inverse helper must match the bisection result");
    const singleInverse = SIM.tennisPointProbFromMatch(twoServerTarget, false);
    assert.ok(Math.abs(singleInverse - ppTwoInverse) > 1e-4, "Single-server and two-server inverses must differ");
    const detail = SIM.tennisTwoServerMatchDetail(ppTwo, false, true, 0.07);
    assert.ok(Math.abs(detail.pMatchHome - twoServerTarget) < 0.002);
    assert.ok(detail.pSetHome > 0.5 && detail.pTiebreakHome > 0.5, "Favorite must win more than half of sets and deciding tiebreaks");
    assert.ok(Math.abs(detail.pTiebreakHome - SIM.tennisSuperTiebreakProb(ppTwo, 10)) < 1e-12);
    assert.equal(detail.finalSetSuperTiebreak, true);
    const tennisSim = QE.runEnsembleSimulationForMatchup({
      awayName: "Player B", homeName: "Player A", sportCat: "tennis", leagueCode: "ATP",
      baseProbHome: 0.68, baseProbIsWinProb: true, gameObj: { id: "tennis-detail-atp", league: "ATP", bestOf: 3 }
    });
    assert.ok(tennisSim.tennis && Number.isFinite(tennisSim.tennis.pMatchHome), "Tennis simulation must expose match detail");
    assert.equal(tennisSim.tennis.bestOf5, false);
    assert.equal(tennisSim.tennis.finalSetSuperTiebreak, true);
    assert.ok(tennisSim.tennis.pSetHome > 0.5 && tennisSim.tennis.pTiebreakHome > 0.5);
    const wimbledonSim = QE.runEnsembleSimulationForMatchup({
      awayName: "Player B", homeName: "Player A", sportCat: "tennis", leagueCode: "Wimbledon",
      baseProbHome: 0.68, baseProbIsWinProb: true, gameObj: { id: "tennis-detail-wim", league: "Wimbledon", bestOf: 5 }
    });
    assert.equal(wimbledonSim.tennis.bestOf5, true);
    assert.equal(wimbledonSim.tennis.finalSetSuperTiebreak, false, "Grand slam final sets use advantage, not a super tiebreak");

    const bb = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "basketball", leagueCode: "NBA",
      projTotal: 224, expectedMargin: 6, baseSigma: 11.5, spreadNum: -6, mktTotal: 224,
      trials: 2000, seedKey: "math-consistency-check"
    });
    const d = bb.derivatives;
    assert.equal(d.teamTotalHomeLine + d.teamTotalAwayLine, 224);
    assert.ok(d.firstHalfHomeWinProb > 0.5 && d.firstHalfHomeWinProb < bb.mcWinProbHome,
      `First-half win prob ${d.firstHalfHomeWinProb} must sit between 0.5 and full-game ${bb.mcWinProbHome}`);
    assert.ok(Math.abs(d.dnbHomeProb - bb.mcWinProbHome) < 1e-9);

    const soccerNoTotal = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "soccer", leagueCode: "EPL",
      projTotal: NaN, expectedMargin: 0, baseSigma: 1.3, lamH: 1.5, lamA: 1.2,
      trials: 1200, seedKey: "no-total-basis-check"
    });
    assert.equal(soccerNoTotal.derivatives.teamTotalHomeLine, null);
    assert.equal(soccerNoTotal.derivatives.teamTotalHomeOverProb, null);
    assert.ok(soccerNoTotal.mcDrawProb > 0.15);
  });

  it("shrinks tennis match probability toward the market with a bounded logit gap", () => {
    const { QE } = loadEngine();
    const base = {
      awayName: "Player B", homeName: "Player A", sportCat: "tennis", leagueCode: "ATP",
      baseProbHome: 0.72, baseProbIsWinProb: true
    };
    const noMarket = QE.runEnsembleSimulationForMatchup({
      ...base, gameObj: { id: "tennis-no-market", league: "ATP", bestOf: 3 }
    });
    const withMarket = QE.runEnsembleSimulationForMatchup({
      ...base, gameObj: { id: "tennis-away-market", league: "ATP", bestOf: 3, homeMl: 400, awayMl: -550 }
    });
    assert.ok(withMarket.tennisFormat.marketShrink, "Tennis must expose market shrinkage metadata");
    assert.ok(withMarket.tennisFormat.marketShrink.blendedProb < 0.72);
    assert.ok(withMarket.probHome < noMarket.probHome - 0.005,
      `Market anchor must pull the final probability down (${withMarket.probHome} vs ${noMarket.probHome})`);
    assert.equal(withMarket.tennisFormat.tour, "atp");
    assert.equal(withMarket.tennisFormat.surface, "hard");
    assert.ok(withMarket.tennisFormat.serveEdge >= 0.02 && withMarket.tennisFormat.serveEdge <= 0.14);
    assert.ok(QE.SPORT_MODELS.tennis.tourSurfacePriors.atp.grass.baseServePoint > 0.66);
  });

  it("keeps team-total lines, DC-weighted MC, 1H margin, and 3-way soccer consensus internally consistent", () => {
    const { QE } = loadEngine();
    const tt = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "soccer", leagueCode: "EPL",
      projTotal: 2.94, expectedMargin: 1, baseSigma: 1.3, lamH: 1.97, lamA: 0.97,
      spreadNum: -1, mktTotal: 2.94, trials: 8000, seedKey: "tt-line-consistency"
    });
    const line = tt.derivatives.teamTotalHomeLine;
    assert.equal(line, 2, "Reported team-total line is rounded to one decimal");
    let over = 0, push = 0, ph = Math.exp(-1.97);
    for (let k = 0; k <= 15; k++) {
      if (k > line) over += ph; else if (Math.abs(k - line) < 1e-9) push += ph;
      ph *= 1.97 / (k + 1);
    }
    const analytic = over / (1 - push);
    assert.ok(Math.abs(tt.derivatives.teamTotalHomeOverProb - analytic) < 0.02,
      `MC team-total over ${tt.derivatives.teamTotalHomeOverProb} must match line ${line} analytic ${analytic}`);
    const awayLine = tt.derivatives.teamTotalAwayLine;
    assert.equal(awayLine, 1, "Away team-total line is rounded to one decimal");
    let overA = 0, pushA = 0, phA = Math.exp(-0.97);
    for (let k = 0; k <= 15; k++) {
      if (k > awayLine) overA += phA; else if (Math.abs(k - awayLine) < 1e-9) pushA += phA;
      phA *= 0.97 / (k + 1);
    }
    const analyticA = overA / (1 - pushA);
    assert.ok(Math.abs(tt.derivatives.teamTotalAwayOverProb - analyticA) < 0.025,
      `MC away team-total over ${tt.derivatives.teamTotalAwayOverProb} must match line ${awayLine} analytic ${analyticA}`);

    const SIM = require(path.join(root, "sim-models.js"));
    const vsStrongDef = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 1.0 }, featA: { atk: 1.0, def: 0.8 },
      eloH: 1500, eloA: 1500, mktTotal: 2.65, rho: -0.1, trials: 800, seedKey: "xG-def-direction"
    });
    const vsWeakDef = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 1.0 }, featA: { atk: 1.0, def: 1.3 },
      eloH: 1500, eloA: 1500, mktTotal: 2.65, rho: -0.1, trials: 800, seedKey: "xG-def-direction"
    });
    assert.ok(vsWeakDef.xGHome > vsStrongDef.xGHome + 0.15,
      `Weaker opponent defense must raise home xG (${vsWeakDef.xGHome} vs ${vsStrongDef.xGHome})`);
    assert.ok(Math.abs(vsWeakDef.xGHome + vsWeakDef.xGAway - 2.65) < 0.15,
      `Match total xG must stay anchored to mktTotal (${vsWeakDef.xGHome + vsWeakDef.xGAway})`);
    assert.ok(Math.abs(vsStrongDef.xGHome + vsStrongDef.xGAway - 2.65) < 0.15,
      `Strong-defense match total xG must stay anchored (${vsStrongDef.xGHome + vsStrongDef.xGAway})`);
    const vsStrongHomeDef = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 0.8 }, featA: { atk: 1.0, def: 1.0 },
      eloH: 1500, eloA: 1500, mktTotal: 2.65, rho: -0.1, trials: 800, seedKey: "xG-away-def-direction"
    });
    const vsWeakHomeDef = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 1.3 }, featA: { atk: 1.0, def: 1.0 },
      eloH: 1500, eloA: 1500, mktTotal: 2.65, rho: -0.1, trials: 800, seedKey: "xG-away-def-direction"
    });
    assert.ok(vsWeakHomeDef.xGAway > vsStrongHomeDef.xGAway + 0.15,
      `Weaker home defense must raise away xG (${vsWeakHomeDef.xGAway} vs ${vsStrongHomeDef.xGAway})`);
    const highTotal = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 1.0 }, featA: { atk: 1.0, def: 1.0 },
      eloH: 1500, eloA: 1500, mktTotal: 3.2, rho: -0.1, trials: 600, seedKey: "xG-total-anchor"
    });
    const lowTotal = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 1.0 }, featA: { atk: 1.0, def: 1.0 },
      eloH: 1500, eloA: 1500, mktTotal: 2.2, rho: -0.1, trials: 600, seedKey: "xG-total-anchor"
    });
    assert.ok(Math.abs(highTotal.xGHome + highTotal.xGAway - 3.2) < 0.2,
      `High mktTotal must anchor total xG (${highTotal.xGHome + highTotal.xGAway})`);
    assert.ok(Math.abs(lowTotal.xGHome + lowTotal.xGAway - 2.2) < 0.2,
      `Low mktTotal must anchor total xG (${lowTotal.xGHome + lowTotal.xGAway})`);

    const dc0 = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "soccer", leagueCode: "EPL",
      projTotal: 2.6, expectedMargin: 0.3, baseSigma: 1.3, lamH: 1.45, lamA: 1.15,
      rho: 0, trials: 8000, seedKey: "dc-weight-check"
    });
    const dcN = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "soccer", leagueCode: "EPL",
      projTotal: 2.6, expectedMargin: 0.3, baseSigma: 1.3, lamH: 1.45, lamA: 1.15,
      rho: -0.11, trials: 8000, seedKey: "dc-weight-check"
    });
    assert.ok(dcN.mcDrawProb > dc0.mcDrawProb + 0.008,
      `Negative Dixon-Coles rho must raise draw probability (${dcN.mcDrawProb} vs ${dc0.mcDrawProb})`);
    assert.ok(Math.abs(dcN.mcHome - dc0.mcHome) < 0.3, "DC weighting must not shift mean home goals much");
    assert.ok(Math.abs(dcN.mcAway - dc0.mcAway) < 0.3, "DC weighting must not shift mean away goals much");

    const hockey = QE.runGameMonteCarloSimulator({
      awayName: "A", homeName: "B", sportCat: "hockey", leagueCode: "NHL",
      projTotal: 6.2, expectedMargin: 0.6, baseSigma: 2.0, lamH: 3.4, lamA: 2.8,
      trials: 4000, seedKey: "hockey-1h-check"
    });
    assert.ok(hockey.derivatives.firstHalfHomeWinProb > 0.5 && hockey.derivatives.firstHalfHomeWinProb < hockey.mcWinProbHome,
      "Hockey first-half win probability must use the regulation margin and sit between 0.5 and full-game win probability");

    QE.resetEngine();
    const books3 = [
      { providerId: "58", providerName: "ESPN BET", homeMl: 150, drawMl: 230, awayMl: 190, spread: -0.5, homeSpreadOdds: -110, awaySpreadOdds: -110 },
      { providerName: "DraftKings", homeMl: 160, drawMl: 225, awayMl: 185, spread: -0.5, homeSpreadOdds: -110, awaySpreadOdds: -110 }
    ];
    const [soccerRow] = QE.evaluateAllMatchups([game({
      id: "g_soccer_consensus", sport: "soccer", league: "EPL", away: "CHE", awayFull: "Chelsea",
      home: "ARS", homeFull: "Arsenal", drawMl: 230, allOdds: books3, oddsUpdatedAt: Date.now(),
      homeSpread: -0.5, overUnder: 2.6, homeSpreadOdds: -110, awaySpreadOdds: -110
    })]);
    assert.equal(soccerRow.consensusMeta.synthetic, false);
    assert.equal(soccerRow.consensusMeta.verifiedObserved, true);
    assert.match(soccerRow.consensusMeta.label, /Observed multi-book consensus/);
    assert.ok(soccerRow.consensusMeta.effectiveHold > 0.025 && soccerRow.consensusMeta.effectiveHold < 0.08,
      `Soccer 3-way consensus hold must be realistic, got ${soccerRow.consensusMeta.effectiveHold}`);
  });

  it("separates soccer win probability from expected points share in MC and ensemble outputs", () => {
    const { QE } = loadEngine();
    const SIM = require(path.join(root, "sim-models.js"));
    const mc = QE.runGameMonteCarloSimulator({
      awayName: "Chelsea", homeName: "Arsenal", sportCat: "soccer", leagueCode: "EPL",
      projTotal: 2.6, expectedMargin: 0.4, baseSigma: 1.3, lamH: 1.45, lamA: 1.15,
      rho: -0.11, trials: 4000, seedKey: "soccer-prob-separation"
    });
    assert.ok(Math.abs(mc.mcWinProbHome + mc.mcWinProbAway + mc.mcDrawProb - 1) < 0.002,
      "Soccer win/draw/away probabilities must sum to 1");
    assert.ok(Math.abs(mc.mcPointsShareHome - (mc.mcWinProbHome + 0.5 * mc.mcDrawProb)) < 0.002,
      "Points share must equal win probability plus half the draw probability");
    assert.ok(mc.mcPointsShareHome > mc.mcWinProbHome + 0.05, "Soccer points share must differ clearly from win probability");
    assert.ok(Math.abs(mc.mcPointsShareHome + mc.mcPointsShareAway - 1) < 0.002);

    const sim = QE.runEnsembleSimulationForMatchup({
      awayName: "Chelsea", homeName: "Arsenal", sportCat: "soccer", leagueCode: "EPL",
      baseProbHome: 0.56, baseProbIsWinProb: false, spreadNum: -0.5,
      gameObj: { id: "soccer-share-separation", league: "EPL", overUnder: 2.6 }
    });
    assert.equal(sim.probHomeSemantics, "EXPECTED_POINTS_SHARE");
    assert.equal(sim.soccerModels.homeMetric, "EXPECTED_POINTS_SHARE");
    assert.ok(Math.abs(sim.mcGameSim.mcPointsShareHome - (sim.mcGameSim.mcWinProbHome + 0.5 * sim.mcGameSim.mcDrawProb)) < 0.002);
    assert.ok(Number.isFinite(sim.soccerModels.mcHome) && Number.isFinite(sim.soccerModels.mcWinHome));
    assert.ok(sim.soccerModels.mcHome > sim.soccerModels.mcWinHome, "Soccer model metadata must keep share above win probability");
    assert.ok(Math.abs(sim.soccerModels.mcHome - sim.mcGameSim.mcPointsShareHome * 100) < 0.11);
    assert.ok(Math.abs(sim.soccerModels.mcWinHome - sim.mcGameSim.mcWinProbHome * 100) < 0.11);

    const fb = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 1.0 }, featA: { atk: 1.0, def: 1.0 },
      eloH: 1500, eloA: 1500, mktTotal: 2.65, rho: -0.1, trials: 800, seedKey: "points-share-alias"
    });
    assert.ok(Math.abs(fb.pointsShareHome - (fb.pHome + 0.5 * fb.pDraw)) < 1e-9);
    assert.ok(Math.abs(fb.winProbHome - fb.pHome) < 1e-9);
  });

  it("honors explicit FootballSim lambdas, converts BetBetter soccer probabilities, and infers Grand Slam tennis modes", () => {
    const { QE, state } = loadEngine();
    const SIM = require(path.join(root, "sim-models.js"));
    const explicit = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 1.0 }, featA: { atk: 1.0, def: 1.0 },
      eloH: 1500, eloA: 1500, mktTotal: 2.65, lamH: 2.4, lamA: 0.4, rho: -0.1,
      trials: 1200, seedKey: "explicit-lam-test"
    });
    assert.ok(explicit.xGHome > explicit.xGAway * 3, `Explicit lambdas must set the xG ratio (${explicit.xGHome} vs ${explicit.xGAway})`);
    assert.ok(explicit.pHome > explicit.pAway + 0.3, "Explicit lambdas must drive scoring, not only DC weights");
    assert.ok(Math.abs(explicit.xGHome + explicit.xGAway - 2.65) < 0.2, "Explicit-lambda total xG stays anchored to mktTotal");

    const baseArgs = {
      awayName: "Chelsea", homeName: "Arsenal", sportCat: "soccer", leagueCode: "EPL",
      baseProbHome: 0.56, baseProbIsWinProb: false, spreadNum: -0.5,
      gameObj: { id: "bb-soccer-scale", league: "EPL", overUnder: 2.6 }
    };
    state.betBetterPredictions = [];
    QE.resetEngine();
    const base = QE.runEnsembleSimulationForMatchup({ ...baseArgs });
    const draw = base.mcGameSim.mcDrawProb;
    const impliedWin = (base.probHome - 0.5 * draw) / (1 - draw);
    const runWithBb = (winProb) => {
      state.betBetterPredictions = [{ sportCat: "soccer", home: "Arsenal", away: "Chelsea", home_win_prob: winProb }];
      QE.resetEngine();
      return QE.runEnsembleSimulationForMatchup({ ...baseArgs });
    };
    const matching = runWithBb(impliedWin);
    const low = runWithBb(0.10);
    const high = runWithBb(0.90);
    assert.equal(matching.bbModelUsed, true);
    assert.ok(Math.abs(matching.probHome - base.probHome) < 0.01,
      `Matching win probability converted to share must barely move soccer share (${matching.probHome} vs ${base.probHome})`);
    assert.ok(low.probHome < base.probHome - 0.02 && high.probHome > base.probHome + 0.015,
      "BetBetter win probabilities must move soccer points share in the right direction");

    QE.resetEngine();
    state.betBetterPredictions = [];
    const wimbledon = QE.runEnsembleSimulationForMatchup({
      awayName: "Player B", homeName: "Player A", sportCat: "tennis", leagueCode: "Wimbledon",
      baseProbHome: 0.68, baseProbIsWinProb: true, gameObj: { id: "wimbledon-infer", league: "Wimbledon" }
    });
    assert.equal(wimbledon.tennis.bestOf5, true, "Men's Grand Slam without bestOf must infer Best of 5");
    assert.equal(wimbledon.tennis.finalSetSuperTiebreak, false);
    const wtaWimbledon = QE.runEnsembleSimulationForMatchup({
      awayName: "Player B", homeName: "Player A", sportCat: "tennis", leagueCode: "WTA",
      baseProbHome: 0.68, baseProbIsWinProb: true, gameObj: { id: "wta-wimbledon-infer", league: "Wimbledon", name: "Wimbledon Women" }
    });
    assert.equal(wtaWimbledon.tennis.bestOf5, false, "Women's Grand Slam must stay Best of 3");
    assert.equal(wtaWimbledon.tennis.finalSetSuperTiebreak, false);
  });

  it("owns soccer lambdas, probabilities, and points share in engine-soccer", () => {
    const soccer = require(path.join(root, "engine-soccer.js"));
    for (const fn of [
      "soccerTeamLambdas", "dcProbabilities", "dcTeamLambdas", "marb0r0Lambdas", "footballd3Lambdas",
      "poissonOutcomeProbabilities", "marb0r0Probabilities", "footballd3Probabilities",
      "pointsShareFromWinProb", "pointsShareFromTwoWayProb", "winProbFromPointsShare", "blendSoccerDraw", "blendSoccerPointsShare"
    ]) assert.equal(typeof soccer[fn], "function", `engine-soccer must export ${fn}`);
    const featH = { atk: 1.25, def: 0.9, pyth: 0.6 };
    const featA = { atk: 1.0, def: 1.05, pyth: 0.45 };
    const base = soccer.soccerTeamLambdas({ featH, featA, eloH: 1560, eloA: 1480, mktTotal: 2.65, rho: -0.09 });
    const highTotal = soccer.soccerTeamLambdas({ featH, featA, eloH: 1560, eloA: 1480, mktTotal: 3.4, rho: -0.09 });
    assert.ok(base.lamH > base.lamA && base.lamA > 0.5 && Math.abs(base.lamH + base.lamA - 2.65) < 1e-6);
    assert.ok(highTotal.lamH + highTotal.lamA > base.lamH + base.lamA);
    assert.equal(base.rho, -0.09);
    const dc = soccer.dcProbabilities(base.lamH, base.lamA, base.rho, { mktTotal: 2.65 });
    assert.ok(dc.pDraw > 0 && dc.pHome > 0 && dc.pAway > 0);
    assert.ok(Math.abs(dc.pHome + dc.pDraw + dc.pAway - 1) < 1e-9);
    assert.ok(Math.abs(dc.pointsShareHome - (dc.pHome + 0.5 * dc.pDraw)) < 1e-9);
    assert.ok(Math.abs(soccer.winProbFromPointsShare(dc.pointsShareHome, dc.pDraw) - dc.pHome) < 1e-9);
    assert.ok(Math.abs(soccer.pointsShareFromTwoWayProb(dc.pHome / (1 - dc.pDraw), dc.pDraw) - dc.pointsShareHome) < 1e-9);
    assert.ok(Math.abs(soccer.pointsShareFromWinProb(dc.pHome, dc.pDraw) - dc.pointsShareHome) < 1e-9);
  });

  it("runs local stored snapshot backtests with timestamped snapshot odds and separate ledger prices", () => {
    const { sandbox } = loadEngine();
    vm.runInContext(fs.readFileSync(path.join(root, "backtest-harness.js"), "utf8"), sandbox, { filename: "backtest-harness.js" });
    const BH = sandbox.window.BacktestHarness;
    const baseGames = [
      { id: "ls1", sport: "basketball", league: "NBA", homeTeam: "BOS", awayTeam: "LAL", homeScore: 110, awayScore: 102, startTimestamp: 1700000000000, status: "Final", completed: true, source: "ESPN" },
      { id: "ls2", sport: "basketball", league: "NBA", homeTeam: "MIA", awayTeam: "DEN", homeScore: 98, awayScore: 105, startTimestamp: 1700086400000, status: "Final", completed: true, source: "ESPN" },
      { id: "ls3", sport: "basketball", league: "NBA", homeTeam: "GSW", awayTeam: "PHX", homeScore: 120, awayScore: 115, startTimestamp: 1700172800000, status: "Final", completed: true, source: "ESPN" }
    ];
    const snaps = {
      ls1: {
        openHomeMl: -140, openAwayMl: 120, openTs: 1699996400000, openSource: "ESPN Live Poll",
        closeHomeMl: -160, closeAwayMl: 135, closeTs: 1699999400000, frozen: true
      },
      ls2: {
        openHomeMl: 150, openAwayMl: -175, openTs: 1700082800000, openSource: "ESPN Live Poll",
        closeHomeMl: 165, closeAwayMl: -190, closeTs: 1700085800000, frozen: true
      }
    };
    const ledger = [
      { gameId: "ls3", side: "HOME", odds: -120, closingOdds: -135, stakeUnits: 1, status: "WIN", pnlUnits: 0.83, clvPct: 2.1 },
      { gameId: "ls3", side: "AWAY", odds: 100, closingOdds: 115, stakeUnits: 1, status: "LOSS", pnlUnits: -1, clvPct: -1.4 }
    ];
    const suite = BH.runLocalStoredBacktest({ games: baseGames, pregameSnapshots: snaps, betLedger: ledger, source: "local-stored" });
    assert.equal(suite.matchups.count, 2);
    assert.equal(suite.localCoverage.snapshotOddsMatched, 2);
    assert.equal(suite.localCoverage.ledgerOddsMatched, 0);
    assert.equal(suite.localCoverage.rejectedSnapshotPairs, 0);
    assert.equal(suite.localCoverage.ledgerEntries, 2);
    assert.equal(suite.ledger.settled, 2);
    assert.equal(suite.ledger.wins, 1);
    assert.equal(suite.ledger.losses, 1);
    assert.ok(Math.abs(suite.ledger.avgClvPct - 0.35) < 1e-9);
    assert.equal(suite.calibration.sampleCount, 3, "ESPN-sourced local games should feed calibration");
  });

  it("renders dashes for null tennis and legacy probability fields in the odds modal", () => {
    const Modals = require(path.join(root, "app-ui-modals.js"));
    const prevDoc = global.document;
    const els = {
      oddsModalTitle: { textContent: "" }, oddsModalSub: { textContent: "" },
      oddsModalBody: { innerHTML: "" },
      oddsModal: { classList: { remove() {}, add() {} } }
    };
    global.document = { getElementById: (id) => els[id] };
    try {
      const g = {
        id: "g_null_modal", sport: "tennis", league: "ATP", away: "B", home: "A",
        startTimestamp: Date.now(), status: "Scheduled", allOdds: [], homeMl: null, awayMl: null,
        homeSpread: null, overUnder: null
      };
      const state = { scores: [g], tableSort: { oddsModal: { col: "book", dir: "asc" } }, pregameSnapshots: {} };
      const tools = Modals.createModalTools({
        applyDashboardLanguage() {}, state, escapeHtml: (v) => String(v),
        fmtGameDateTime: () => "date", fmtOdds: (v) => String(v), fmtSpread: (v) => String(v),
        noVigTwoWay: () => [0.5, 0.5], oddsModal: els.oddsModal, logTerminal() {},
        evaluateAllMatchups: () => [{
          sim: {
            mcGameSim: {
              trials: 100, mcAway: 1, mcHome: 1, mcOtPct: 0, mcWinProbHome: null,
              mcWinProbAway: null, mcDrawProb: null, mcSpreadCoverHome: null, mcOverProb: null
            },
            tennis: {
              bestOf5: false, finalSetSuperTiebreak: true, pSetHome: null,
              pFinalSetHome: null, pTiebreakHome: undefined, pMatchHome: null, serveEdge: null
            },
            situational: { flags: [] }
          }
        }]
      });
      tools.openOddsModalForGameId("g_null_modal");
      const html = els.oddsModalBody.innerHTML;
      assert.ok(html.includes("Tennis Markov Model"));
      assert.ok(html.includes("—"), "Null tennis fields must render as dashes");
      assert.ok(!/>0\.0%|>100\.0%| 0\.0%| 100\.0%/.test(html), "Null fields must not render as 0% or 100%");
    } finally {
      if (prevDoc === undefined) delete global.document; else global.document = prevDoc;
    }
  });
});
