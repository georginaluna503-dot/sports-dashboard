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
    teamHistory: {}, leagueStats: {}, pregameSnapshots: {},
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
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "prop-calibration.js", "ml-ratings.js",
    "sim-tennis.js", "sim-models.js", "engine-math.js", "betting-math.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "engine-evaluation.js",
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
  return {
    id: "g_base", sport: "basketball", league: "NBA",
    away: "LAL", awayFull: "Los Angeles Lakers",
    home: "BOS", homeFull: "Boston Celtics",
    startTimestamp: Date.now() + 3600000,
    status: "Scheduled", completed: false,
    homeMl: -190, awayMl: 160, homeSpread: -4.5, overUnder: 225.5,
    homeSpreadOdds: -110, awaySpreadOdds: -110,
    ...overrides
  };
}

describe("Institutional wiring suite", () => {
  it("uses the synthetic sharp consensus for moneyline and same-spread consensus", () => {
    const { QE } = loadEngine();
    const gMulti = game({
      id: "g_multi",
      allOdds: [
        { providerName: "DraftKings", homeMl: -190, awayMl: 160, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110 },
        { providerName: "ESPN BET", homeMl: -200, awayMl: 170, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -112 }
      ]
    });
    const [row] = QE.evaluateAllMatchups([gMulti]);
    assert.equal(row.consensusMeta.synthetic, true);
    assert.equal(row.consensusMeta.bookCount, 2);
    assert.match(row.consensusMeta.label, /Synthetic sharp consensus/);
    assert.ok(row.spreadConsensusMeta && row.spreadConsensusMeta.bookCount === 2);
    assert.equal(row.evQuality, "OK");
    assert.equal(row.weakEv, false);

    const direct = QE.computeSyntheticPinnacleConsensus([
      { book: "DraftKings", homeOdds: -190, awayOdds: 160 },
      { book: "ESPN BET", homeOdds: -200, awayOdds: 170 }
    ]);
    assert.ok(Math.abs(row.consensusMeta.marketDispersionSd - direct.marketDispersionSd) < 1e-9);

    const a = QE.evaluateAllMatchups([game({
      id: "g_cons_a", homeMl: -160, awayMl: 140,
      allOdds: [
        { providerName: "DraftKings", homeMl: -150, awayMl: 130, spread: -3, homeSpreadOdds: -110, awaySpreadOdds: -110 },
        { providerName: "ESPN BET", homeMl: -160, awayMl: 140, spread: -3, homeSpreadOdds: -110, awaySpreadOdds: -110 }
      ]
    })])[0];
    const b = QE.evaluateAllMatchups([game({
      id: "g_cons_b", homeMl: -260, awayMl: 220,
      allOdds: [
        { providerName: "DraftKings", homeMl: -150, awayMl: 130, spread: -3, homeSpreadOdds: -110, awaySpreadOdds: -110 },
        { providerName: "ESPN BET", homeMl: -260, awayMl: 220, spread: -3, homeSpreadOdds: -110, awaySpreadOdds: -110 }
      ]
    })])[0];
    assert.ok(b.mlHomeProb > a.mlHomeProb + 0.01, "A sharper home price must raise the model home probability");
  });

  it("marks single-book and stale lines as weak in matchup and prop evaluation", () => {
    const { QE, state } = loadEngine({ lastUpdated: Date.now() });
    const [single] = QE.evaluateAllMatchups([game({ id: "g_single" })]);
    assert.equal(single.consensusMeta.bookCount, 1);
    assert.match(single.consensusMeta.label, /Single-book line/);
    assert.equal(single.evQuality, "WEAK_SINGLE_BOOK");
    assert.equal(single.weakEv, true);

    state.lastUpdated = Date.now() - 45 * 60000;
    const [stale] = QE.evaluateAllMatchups([game({
      id: "g_stale",
      allOdds: [
        { providerName: "DraftKings", homeMl: -190, awayMl: 160, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110 },
        { providerName: "ESPN BET", homeMl: -200, awayMl: 170, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -112 }
      ]
    })]);
    assert.equal(stale.quoteAgeMin, 45);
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
    assert.equal(fresh.evQuality, "OK");
    assert.equal(fresh.weakEv, false);
    assert.equal(fresh.dataSourceLabel, "PrizePicks (imported JSON)");

    const bb = QE.buildEvaluatedProps([{
      ...prop, id: "bb1", player: "LeBron James", sportsbook: "BetBetter", source: "BetBetter",
      importedBb: true, team: "LAL", teamFull: "Los Angeles Lakers"
    }])[0];
    assert.equal(bb.weakEv, true);
    assert.equal(bb.evQuality, "WEAK_SINGLE_BOOK");
    assert.equal(bb.dataSourceLabel, "BetBetter (imported JSON)");

    const staleTs = Date.now() - 45 * 60000;
    const staleProps = QE.buildEvaluatedProps([
      { ...prop, quoteTs: staleTs },
      { ...prop, id: "dk1", sportsbook: "DraftKings", quoteTs: Date.now() }
    ]);
    assert.equal(staleProps.find(r => r.id === "pp1").evQuality, "WEAK_STALE_QUOTE");
    assert.equal(staleProps.find(r => r.id === "pp1").quoteAgeMin, 45);
    const noTsProp = QE.buildEvaluatedProps([{ ...prop, id: "nots", quoteTs: undefined }])[0];
    assert.equal(noTsProp.quoteAgeMin, null, "Missing prop quote timestamp must not inherit score refresh time");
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
    assert.equal(before.projection, 27.5);
    QE.ratingStore.injuries.set("jaylenbrown", { team: "BOS", statusCode: "OUT", player: "Jaylen Brown" });
    const after = QE.buildEvaluatedProps([prop])[0];
    assert.ok(after.teammateUsageBoostPct > 0, "Scratched teammate must raise usage boost");
    assert.ok(after.projection > before.projection, "Usage boost must raise the projection");
    assert.equal(after.scratchedTeammates, 1);
    assert.equal(after.contextMeta.usageRedistributionPct, after.teammateUsageBoostPct);
  });

  it("records odds history and detects steam moves during evaluation", () => {
    const now = Date.now();
    const { QE, state } = loadEngine({
      pregameSnapshots: {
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
    assert.ok(Array.isArray(state.pregameSnapshots.g_steam.history));
    assert.ok(state.pregameSnapshots.g_steam.history.length >= 2);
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
    assert.ok(res.sampleGate.minGames === 200 && res.sampleGate.minBets === 30);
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
      { providerId: "58", providerName: "ESPN BET", homeMl: -105, awayMl: -105, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110 },
      { providerName: "DraftKings", homeMl: -220, awayMl: 180, spread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110 }
    ];
    QE.resetEngine();
    const fresh = QE.evaluateAllMatchups([game({ id: "g_kelly_live", allOdds: books, oddsUpdatedAt: now })])[0];
    QE.resetEngine();
    const stale = QE.evaluateAllMatchups([game({ id: "g_kelly_live", allOdds: books, oddsUpdatedAt: now - 60 * 60000 })])[0];
    assert.equal(fresh.quoteAgeMin, 0);
    assert.equal(stale.quoteAgeMin, 60);
    assert.ok(fresh.bestEv > 0 && fresh.bestKelly > 0, "Fresh prime-edge game must size above zero");
    assert.ok(stale.bestKelly < fresh.bestKelly, `Stale quote must reduce matchup Kelly (${stale.bestKelly} vs ${fresh.bestKelly})`);

    const prop = {
      id: "pk1", gameId: "g_prop_kelly", sport: "basketball", league: "NBA",
      player: "Jayson Tatum", team: "BOS", teamFull: "Boston Celtics", matchup: "LAL @ BOS",
      market: "Points", line: 27.5, overOdds: -110, underOdds: -110,
      sportsbook: "PrizePicks", importedPp: true, bbProjection: 28.6, bbWinProb: 0.55
    };
    const twin = { ...prop, id: "pk2", sportsbook: "DraftKings", quoteTs: now };
    QE.resetEngine();
    const freshProp = QE.buildEvaluatedProps([{ ...prop, quoteTs: now }, twin])[0];
    QE.resetEngine();
    const staleProp = QE.buildEvaluatedProps([{ ...prop, quoteTs: now - 60 * 60000 }, twin])[0];
    assert.ok(freshProp.propKelly > 0, "Fresh prop with small edge must size above zero");
    assert.ok(staleProp.propKelly < freshProp.propKelly, "Stale prop quote must reduce Kelly");
    assert.equal(staleProp.propKelly, 0, "Stale haircut removes a thin post-haircut prop edge");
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
    assert.ok(vsWeakDef.xGHome > vsStrongDef.xGHome + 0.3,
      `Weaker opponent defense must raise home xG (${vsWeakDef.xGHome} vs ${vsStrongDef.xGHome})`);
    const vsStrongHomeDef = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 0.8 }, featA: { atk: 1.0, def: 1.0 },
      eloH: 1500, eloA: 1500, mktTotal: 2.65, rho: -0.1, trials: 800, seedKey: "xG-away-def-direction"
    });
    const vsWeakHomeDef = SIM.simulateFootballSim({
      featH: { atk: 1.0, def: 1.3 }, featA: { atk: 1.0, def: 1.0 },
      eloH: 1500, eloA: 1500, mktTotal: 2.65, rho: -0.1, trials: 800, seedKey: "xG-away-def-direction"
    });
    assert.ok(vsWeakHomeDef.xGAway > vsStrongHomeDef.xGAway + 0.2,
      `Weaker home defense must raise away xG (${vsWeakHomeDef.xGAway} vs ${vsStrongHomeDef.xGAway})`);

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
    assert.equal(soccerRow.consensusMeta.synthetic, true);
    assert.ok(soccerRow.consensusMeta.effectiveHold > 0.025 && soccerRow.consensusMeta.effectiveHold < 0.08,
      `Soccer 3-way consensus hold must be realistic, got ${soccerRow.consensusMeta.effectiveHold}`);
  });
});
