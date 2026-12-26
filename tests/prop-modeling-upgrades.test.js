"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadEngine(customState = {}) {
  const state = {
    scores: [], props: [], futures: [], providers: [], betBetterRankings: [], betBetterPredictions: [],
    standings: [], teamHistory: {}, leagueStats: {}, pregameSnapshots: {}, marketSteamHistory: {},
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.15, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1, minWinProbPct: 50, strongHitRatePct: 60, mcTrials: 200 },
    ...customState
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, Float64Array, Int32Array
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js",
    "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js",
    "market-integrity.js", "engine-evaluation.js", "quant-engine.js"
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
  return { QE, state };
}

describe("Player prop modeling upgrades", () => {
  it("normalizes punctuation, suffixes and common nicknames to one player key", () => {
    const { QE } = loadEngine();
    assert.equal(QE.canonicalPlayerKey("P.J. Washington"), QE.canonicalPlayerKey("PJ Washington"));
    assert.equal(QE.canonicalPlayerKey("Nic Claxton"), QE.canonicalPlayerKey("Nicolas Claxton"));
    assert.equal(QE.canonicalPlayerKey("Jaren Jackson Jr."), QE.canonicalPlayerKey("Jaren Jackson"));
    assert.equal(QE.canonicalPlayerKey("Player Name III"), QE.canonicalPlayerKey("Player Name"));
    assert.notEqual(QE.canonicalPlayerKey("Nic Claxton"), QE.canonicalPlayerKey("Nicolas Batum"));
  });

  it("uses Negative Binomial for Points and combo counting props", () => {
    const { QE } = loadEngine();
    assert.equal(QE.selectPropDistribution("Points", "AUTO", 24.5, "basketball"), "NEGBIN");
    assert.equal(QE.selectPropDistribution("PRA", "AUTO", 40.5, "basketball"), "NEGBIN");
    assert.equal(QE.selectPropDistribution("Points + Rebounds", "AUTO", 30.5, "basketball"), "NEGBIN");
    assert.equal(QE.selectPropDistribution("Rebounds", "AUTO", 8.5, "basketball"), "NEGBIN");
  });

  it("falls back to a de-vigged MARKET_PRIOR projection for priced props with no player logs", () => {
    const { QE } = loadEngine();
    const [row] = QE.buildEvaluatedProps([{
      id: "market-prior-1", player: "No Logs", team: "CLE", sport: "basketball", league: "NBA",
      market: "Points", line: 24.5, lineDisplay: "24.5", overOdds: -110, underOdds: -110,
      sportsbook: "DraftKings", matchup: "SA @ CLE", quoteTs: Date.now()
    }]);
    assert.equal(row.missingModelData, false);
    assert.equal(row.marketPrior, true);
    assert.equal(row.modelSource, "MARKET_PRIOR");
    assert.equal(row.baselineSource, "MARKET_PRIOR");
    assert.notEqual(row.playRec, "MISSING MODEL DATA");
    assert.ok(Number.isFinite(row.projection) && Math.abs(row.projection - 24.5) < 0.75, `Expected projection near line, got ${row.projection}`);
    assert.ok(Number.isFinite(row.chosenProb) && Math.abs(row.chosenProb - 0.5) < 0.03, `Expected near no-vig 50%, got ${row.chosenProb}`);
    assert.ok(Number.isFinite(row.evPct) && row.evPct <= 0.5 && row.evPct > -10, `Expected no positive edge at -110 vig, got ${row.evPct}`);
    assert.equal(row.signal, "PASS");
    assert.equal(row.propKelly, 0);
  });

  it("shifts the MARKET_PRIOR projection with a skewed de-vigged line and keeps one-sided no-price rows missing", () => {
    const { QE } = loadEngine();
    const [skewed, oneSided] = QE.buildEvaluatedProps([
      {
        id: "mp-skew", player: "Skew Player", team: "CLE", sport: "basketball", league: "NBA",
        market: "Points", line: 20.5, lineDisplay: "20.5", overOdds: -170, underOdds: 145,
        sportsbook: "DraftKings", matchup: "SA @ CLE", quoteTs: Date.now()
      },
      {
        id: "mp-one", player: "One Side", team: "CLE", sport: "basketball", league: "NBA",
        market: "Points", line: 0.5, lineDisplay: "Yes", overOdds: 620, underOdds: null,
        allowedWagerTypes: "over", sportsbook: "DraftKings", matchup: "SA @ CLE", quoteTs: Date.now()
      }
    ]);
    assert.equal(skewed.marketPrior, true);
    assert.ok(skewed.projection > 20.5, `Favorite over line should project above the line, got ${skewed.projection}`);
    assert.ok(skewed.chosenProb > 0.55 && skewed.chosenProb < 0.75);
    assert.equal(oneSided.missingModelData, true);
    assert.equal(oneSided.marketPrior, false);
    assert.equal(oneSided.playRec, "MISSING MODEL DATA");
  });

  it("uses the season-average baseline when game logs are thin and flags SEASON_AVG", () => {
    const { QE } = loadEngine();
    QE.recordPlayerStatSample({
      player: "Thin Logs", team: "CLE", sport: "basketball", league: "NBA",
      marketKey: "Points", value: 21.4, source: "ESPN Season Avg", isSeasonAvg: true,
      gamesPlayed: 12, espnAthleteId: "999", espnResolved: true, sampleKey: "avg|999|cur|PTS"
    });
    const [row] = QE.buildEvaluatedProps([{
      id: "thin-1", player: "Thin Logs", team: "CLE", sport: "basketball", league: "NBA",
      market: "Points", line: 20.5, lineDisplay: "20.5", overOdds: -110, underOdds: -110,
      sportsbook: "DraftKings", matchup: "SA @ CLE", quoteTs: Date.now()
    }]);
    assert.equal(row.missingModelData, false);
    assert.equal(row.marketPrior, false);
    assert.equal(row.baselineSource, "SEASON_AVG");
    assert.equal(row.espnCalibrated, true);
    assert.ok(Number.isFinite(row.projection));
  });

  it("caches athlete IDs for 7 days and searches with nickname variants", () => {
    const EHO = require("../espn-historical-odds.js");
    assert.ok(EHO.playerNameSearchVariants("Nic Claxton (combo)").includes("Nicholas Claxton"));
    assert.ok(EHO.playerNameSearchVariants("P.J. Washington").includes("PJ Washington"));
    const t0 = 1_700_000_000_000;
    EHO.rememberAthleteId("Nic Claxton", "BKN", "4065648", "Nic Claxton", t0);
    assert.equal(EHO.getCachedAthleteId("Nicolas Claxton", "Brooklyn Nets", t0 + 1000), "4065648");
    assert.equal(EHO.getCachedAthleteId("Nic Claxton", "BKN", t0 + EHO.ATHLETE_ID_CACHE_TTL_MS - 1), "4065648");
    assert.equal(EHO.getCachedAthleteId("Nic Claxton", "BKN", t0 + EHO.ATHLETE_ID_CACHE_TTL_MS + 1), null);
    assert.equal(EHO.ATHLETE_ID_CACHE_TTL_MS, 7 * 24 * 60 * 60 * 1000);
  });

  it("falls back to local math when the web worker dies or postMessage throws", async () => {
    const WorkerClient = require("../quant-worker-client.js");
    let localCalls = 0;
    const QE = {
      simulateCorrelatedPropsCopula: () => ({ jointWinProb: 0.5, localCalls: ++localCalls }),
      fitDixonColesForSport: () => ({ via: "local" })
    };
    class BrokenWorker {
      postMessage() { setTimeout(() => { if (this.onerror) this.onerror(new Error("worker crashed")); }, 0); }
      terminate() {}
    }
    const client = WorkerClient.createQuantWorkerClient({ Worker: BrokenWorker, getQE: () => QE });
    const first = await client.copula({ legs: [], opts: { trials: 200 } });
    assert.equal(first.jointWinProb, 0.5);
    assert.equal(first.localCalls, 1);
    assert.equal(client.isWorkerBroken(), true);
    const second = await client.dixonColes({ sportCat: "soccer", games: [], opts: {} });
    assert.deepEqual(second, { via: "local" });

    class ThrowWorker {
      postMessage() { throw new Error("clone failed"); }
      terminate() {}
    }
    const client2 = WorkerClient.createQuantWorkerClient({ Worker: ThrowWorker, getQE: () => QE });
    const third = await client2.copula({ legs: [], opts: { trials: 200 } });
    assert.equal(third.jointWinProb, 0.5);
    assert.equal(client2.isWorkerBroken(), true);
  });

  it("ships throttle-safe data sync defaults", () => {
    const SM = require("../sport-models.js");
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    assert.equal(SM.DEFAULT_MC_TRIALS, 2000);
    assert.match(html, /id="dsConcurrency"[^>]*value="6"/);
    assert.match(html, /id="dsTimeoutMs"[^>]*value="12000"/);
    assert.match(html, /id="dsMcTrials"[^>]*value="2000"/);
  });
});

describe("Prop skew and minutes downside fixes", () => {
  it("trims upward mean-vs-median skew before Bayesian shrinkage", () => {
    const { QE } = loadEngine();
    const profile = { count: 10, avg: 24.3, recentVals: [45, 20, 21, 22, 20, 19, 23, 21, 22, 20] };
    const shrink = QE.bayesianPropShrinkage({ line: 21, profile, sport: "basketball", market: "Points" });
    assert.ok(shrink.skewAdjustment > 0, "outlier high game must be detected as upward skew");
    assert.equal(shrink.skewAdjusted, true);
    assert.ok(shrink.medianBayesMean < shrink.bayesMean, "median projection must sit below robust mean");
    assert.ok(shrink.bayesMean < shrink.meanBayesMean, "robust Bayesian mean must trim the upward mean bias");
  });

  it("applies blowout and foul-trouble minutes downside to counting stats only", () => {
    const { QE } = loadEngine();
    const blowout = QE.computePropDownsideAdjustment({ sport: "basketball", market: "Points", homeSpread: -14, isHomePlayer: true, recentVals: [1, 2, 3, 4, 28, 27, 29, 30, 26, 25] });
    assert.ok(blowout.multiplier < 1, "blowout and low-minute games must cut counting projection");
    assert.ok(blowout.blowoutMult < 1);
    assert.ok(blowout.foulTroubleMult < 1);
    const football = QE.computePropDownsideAdjustment({ sport: "football", market: "Passing Yards", homeSpread: 15, recentVals: [] });
    assert.ok(football.blowoutMult < 1);
    const eff = QE.computePropDownsideAdjustment({ sport: "basketball", market: "FG%", homeSpread: -14, recentVals: [1, 2, 3, 4, 20, 21] });
    assert.equal(eff.multiplier, 1, "efficiency stats must not get a counting-minutes haircut");
    assert.equal(QE.selectPropDistribution("Shots", "AUTO", 3.5, "hockey"), "NEGBIN");
    assert.equal(QE.selectPropDistribution("Passing Yards", "AUTO", 250.5, "football"), "LOGNORMAL");
  });
});
