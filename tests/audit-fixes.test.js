"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function loadEngine(customState = {}) {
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
    pregameSnapshots: {}, marketSteamHistory: {},
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 250 },
    ...customState
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of ["kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js", "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js", "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js", "quant-engine.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox);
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

function loadLedger() {
  const sandbox = { window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, JSON };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "ledger-risk-gate.js"), "utf8"), sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "ledger-controller.js"), "utf8"), sandbox);
  return { LC: sandbox.window.LedgerController, sandbox };
}

function loadDataFeeds(customState = {}) {
  const state = {
    scores: [], props: [], futures: [], providers: [], pregameSnapshots: {},
    settings: {}, dataSettings: {}, filters: {}, betBetterFeeds: {},
    ...customState
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sandbox);
  const DF = sandbox.window.DataFeeds;
  DF.configure({
    getState: () => state,
    log: () => {},
    getQE: () => ({ clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)) })
  });
  return { DF, state, sandbox };
}

function makeIdbMock() {
  let puts = 0;
  let tx = null;
  const store = {
    put: () => { puts += 1; queueMicrotask(() => tx?.oncomplete?.()); },
    delete: () => { queueMicrotask(() => tx?.oncomplete?.()); }
  };
  const db = {
    objectStoreNames: { contains: () => true },
    createObjectStore: () => store,
    transaction: () => { tx = { objectStore: () => store }; return tx; }
  };
  const indexedDB = {
    open: () => {
      const req = { result: db };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    }
  };
  return { indexedDB, getPuts: () => puts };
}

function makeDocument() {
  const listeners = new Map();
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        id,
        dataset: {},
        value: "",
        files: [],
        addEventListener: (ev, fn) => listeners.set(`${id}:${ev}`, fn),
        click: () => {}
      });
    }
    return elements.get(id);
  };
  return { document: { getElementById: getEl, body: {} }, listeners };
}

const impliedProb = (o) => {
  const n = Number(o);
  return (!Number.isFinite(n) || n === 0) ? null : (n > 0 ? 100 / (n + 100) : Math.abs(n) / (Math.abs(n) + 100));
};
const isGameConcluded = (g) => Boolean(g && (g.completed || /\b(FINAL|COMPLETED|FT|POST)\b/i.test(String(g.status || ""))));

describe("Audit fixes — odds, ledger, snapshots, backtest, export", () => {
  it("returns null no-vig probabilities when a price is missing", () => {
    const { QE } = loadEngine();
    const twoWay = QE.noVigTwoWay(-110, null);
    assert.equal(twoWay.length, 2);
    assert.equal(twoWay[0], null);
    assert.equal(twoWay[1], null);
    const shin = QE.shinNoVig([-110, null]);
    assert.equal(shin.length, 2);
    assert.equal(shin[0], null);
    assert.equal(shin[1], null);
    const nv = QE.noVigTwoWay(-110, -110);
    assert.ok(Math.abs(nv[0] - 0.5) < 1e-9 && Math.abs(nv[1] - 0.5) < 1e-9);
  });

  it("de-vigs asymmetric two-way odds with the power method", () => {
    const { QE } = loadEngine();
    const [fav, dog] = QE.noVigTwoWay(-150, 130);
    assert.ok(Math.abs(fav + dog - 1) < 1e-9, "No-vig probabilities must sum to 1");
    assert.ok(fav > dog, "The -150 favorite must stay above the +130 underdog");
    const qFav = impliedProb(-150), qDog = impliedProb(130);
    const naiveFav = qFav / (qFav + qDog);
    assert.ok(Math.abs(fav - naiveFav) > 1e-4, "Power de-vig must differ from proportional de-vig");
  });

  it("computes the Normal-Normal conjugate posterior and uses it for normal props", () => {
    const { QE } = loadEngine();
    const post = QE.computeConjugatePropPosterior(10, 2, 12, 4, 4);
    assert.ok(Math.abs(post.mean - 11.6) < 1e-12);
    assert.ok(Math.abs(post.sd - Math.sqrt(0.8)) < 1e-12);
    assert.ok(Math.abs(post.predictiveSd - Math.sqrt(4.8)) < 1e-12);

    const profile = { count: 4, avg: 22, recentVals: [22] };
    const shrink = QE.bayesianPropShrinkage({ line: 18, profile, sport: "basketball", market: "Points" });
    const kappa = 5.0;
    const obsWeight = 4 / (4 + kappa);
    const oldMean = obsWeight * 22 + (1 - obsWeight) * 18;
    assert.ok(Math.abs(shrink.bayesMean - oldMean) < 1e-12, "Conjugate mean must equal the weighted shrinkage mean");
    assert.ok(Math.abs(shrink.posteriorSd - Math.sqrt(1 / (1 + 4 / kappa))) < 1e-12);
    assert.ok(Math.abs(shrink.predictiveSd - Math.sqrt(1 / (1 + 4 / kappa) + kappa)) < 1e-12);

    const posterior = QE.runPropPosterior({
      line: 20, bayesMean: 21, sd: 4, dist: "NORMAL", recentVals: [19, 22, 21, 20], sport: "basketball", seedKey: "conj-test"
    });
    assert.equal(posterior.method, "conjugate");
    assert.equal("converged" in posterior, false, "Conjugate path must not report a fake convergence flag");
    assert.equal("rHat" in posterior, false, "Conjugate path must not report fake sampler diagnostics");
    assert.equal("ess" in posterior, false, "Conjugate path must not report fake sampler diagnostics");
    const priorMean = Math.max(0.05, 21), priorSd = Math.max(0.5, 4 * 1.5);
    const obsSd = Math.max(0.35, 4), obsMean = (19 + 22 + 21 + 20) / 4;
    const expected = QE.computeConjugatePropPosterior(priorMean, priorSd, obsMean, obsSd * obsSd, 4);
    const expectedOver = QE.clampProb(1 - QE.normalCDF(20, expected.mean, expected.predictiveSd));
    assert.ok(Math.abs(posterior.postMean - expected.mean) < 1e-12);
    assert.ok(Math.abs(posterior.posteriorOverProb - expectedOver) < 1e-12);
  });

  it("preserves a zero Kelly multiplier when hydrating cached settings", () => {
    const zero = loadDataFeeds({ settings: { kellyMult: 0 } });
    zero.DF.hydrateSettingsFromCache({ settings: { kellyMult: 0 } });
    assert.equal(zero.state.settings.kellyMult, 0, "A zero Kelly multiplier must survive hydration");
    const fresh = loadDataFeeds({ settings: {} });
    fresh.DF.hydrateSettingsFromCache({ settings: {} });
    assert.equal(fresh.state.settings.kellyMult, 0.25, "A missing Kelly multiplier must use the 0.25 default");
  });

  it("uses URL-tiered cache TTLs for feed fetches", () => {
    const { DF } = loadDataFeeds();
    assert.equal(DF.resolveCacheTtlForUrl("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries", 30000), 1800000);
    assert.equal(DF.resolveCacheTtlForUrl("https://site.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/1/gamelog", 30000), 600000);
    assert.equal(DF.resolveCacheTtlForUrl("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/odds", 30000), 90000);
    assert.equal(DF.resolveCacheTtlForUrl("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard", 30000), 25000);
    assert.equal(DF.resolveCacheTtlForUrl("https://site.api.espn.com/apis/site/v2/sports/basketball/nba/other", 30000), 30000);
    assert.equal(DF.resolveCacheTtlForUrl("https://example.com/injuries", 120000), 120000, "A custom TTL must pass through");
  });

  it("skips unchanged IndexedDB payloads and writes changed ones", async () => {
    const { DF, sandbox } = loadDataFeeds();
    const idb = makeIdbMock();
    sandbox.indexedDB = idb.indexedDB;
    await DF.idbWritePayload({ a: 1 });
    await DF.idbWritePayload({ a: 1 });
    assert.equal(idb.getPuts(), 1, "An unchanged payload must skip the IndexedDB put");
    await DF.idbWritePayload({ a: 2 });
    await DF.idbWritePayload({ a: 2 });
    assert.equal(idb.getPuts(), 2, "A changed payload must be written once");
  });

  it("invalidates the simulation cache when injury content changes at the same size", () => {
    const { QE } = loadEngine();
    QE.resetEngine();
    QE.ratingStore.injuries.set("patrickmahomes", { team: "Kansas City Chiefs", position: "QB", statusCode: "out" });
    const run = () => QE.runEnsembleSimulationForMatchup({
      awayName: "Buffalo Bills",
      homeName: "Kansas City Chiefs",
      sportCat: "football",
      leagueCode: "nfl",
      baseProbHome: 0.6,
      spreadNum: -2.5,
      gameObj: { id: "g-cache-1", startTimestamp: 1, overUnder: 48.5, weather: {} }
    });
    run();
    const before = QE.getCacheStats().misses;
    QE.ratingStore.injuries.set("patrickmahomes", { team: "Kansas City Chiefs", position: "QB", statusCode: "questionable" });
    const second = run();
    assert.equal(QE.getCacheStats().misses, before + 1, "A same-size injury status change must miss the cache");
    assert.ok(second && Number.isFinite(second.probHome));
  });

  it("calibrates the analytic prop probability, not the full ensemble", () => {
    const src = fs.readFileSync(path.join(root, "engine-props.js"), "utf8");
    assert.ok(src.includes("calibratePropProbability(probRes.overProb"), "calibration must be fitted on the analytic probability");
    assert.ok(!/rawEnsembleOver\s*=\s*calibratePropProbability\(rawEnsembleOver/.test(src), "ensemble must not be calibrated with an analytic-fit mapping");
  });

  it("exposes the moneyline recommendation side and Kelly to the ledger", () => {
    const { QE, state } = loadEngine({
      scores: [{
        id: "g1", sport: "basketball", league: "NBA", away: "LAL", awayFull: "Los Angeles Lakers",
        home: "BOS", homeFull: "Boston Celtics", startTimestamp: Date.now() + 7200000,
        status: "Scheduled", completed: false, hasRealMl: true, homeMl: -195, awayMl: 165,
        homeSpread: -4.5, overUnder: 225.5, weather: { isIndoor: true }
      }]
    });
    QE.prepareEngine();
    const m = QE.evaluateAllMatchups([state.scores[0]])[0];
    assert.ok(["HOME", "AWAY", "DRAW"].includes(m.mlRecSide));
    assert.ok(Number.isFinite(m.mlKelly));
    assert.equal(m.mlRecSide === "HOME" ? m.home : m.away, m.mlRecTeam);
  });

  it("computes positive CLV when the bet beats the closing price", () => {
    const { LC } = loadLedger();
    const state = {
      betLedger: [{ id: "b1", type: "MARKET", gameId: "g1", side: "HOME", odds: 150, stakeUnits: 1, status: "OPEN" }],
      scores: [{ id: "g1", homeScore: 2, awayScore: 1, completed: true, status: "Final", sport: "basketball" }],
      pregameSnapshots: { g1: { closeHomeMl: 100, closeAwayMl: -120 } }
    };
    LC.configure({
      getState: () => state,
      ratingStore: { playerStats: new Map() },
      isGameConcluded,
      impliedProb,
      canonicalPlayerKey: (x) => String(x),
      canonicalPropMarketKey: (x) => String(x),
      saveDataCache: () => {},
      renderAll: () => {},
      logTerminal: () => {}
    });
    LC.autoGradeBetLedger();
    assert.equal(state.betLedger[0].status, "WIN");
    assert.equal(state.betLedger[0].closingOdds, 100);
    assert.equal(state.betLedger[0].clvPct, 10);
  });

  it("grades a soccer draw as a LOSS on HOME/AWAY and a WIN on DRAW", () => {
    const { LC } = loadLedger();
    const state = {
      betLedger: [
        { id: "s1", type: "MARKET", gameId: "g1", side: "HOME", sport: "soccer", odds: -110, stakeUnits: 1, status: "OPEN" },
        { id: "s2", type: "MARKET", gameId: "g1", side: "DRAW", sport: "soccer", odds: 240, stakeUnits: 1, status: "OPEN" }
      ],
      scores: [{ id: "g1", homeScore: 1, awayScore: 1, completed: true, status: "Final", sport: "soccer" }],
      pregameSnapshots: {}
    };
    LC.configure({
      getState: () => state,
      ratingStore: { playerStats: new Map() },
      isGameConcluded,
      impliedProb,
      canonicalPlayerKey: (x) => String(x),
      canonicalPropMarketKey: (x) => String(x),
      saveDataCache: () => {},
      renderAll: () => {},
      logTerminal: () => {}
    });
    LC.autoGradeBetLedger();
    assert.equal(state.betLedger[0].status, "LOSS");
    assert.equal(state.betLedger[0].pnlUnits, -1);
    assert.equal(state.betLedger[1].status, "WIN");
    assert.equal(state.betLedger[1].pnlUnits, 2.4);
  });

  it("logs the model's recommended side and refuses a market with no price", () => {
    const { LC, sandbox } = loadLedger();
    const doc = makeDocument();
    sandbox.document = doc.document;
    const quoteTs = Date.now() - 30000;
    let matchup = {
      id: "g1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
      matchup: "LAL @ BOS", mlRecSide: "AWAY", mlRecOdds: 165, mlRecProb: 0.42,
      mlNoVig: 0.39, mlEv: 6.1, mlKelly: 0.9, mlSignal: "PLAY",
      bookName: "ESPN BET", homeMlBook: "ESPN BET", awayMlBook: "ESPN BET",
      effHomeMl: -195, effAwayMl: 165, sourceQuoteAt: quoteTs,
      engineVersion: "test-v1", sizingEligible: true, actionable: true,
      missingModelData: false, isLineShoppingBest: false
    };
    const state = {
      scores: [{
        id: "g1", espnEventId: "espn-g1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
        startTimestamp: Date.now() + 3600000,
        allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -195, awayMl: 165, sourceQuoteAt: quoteTs }]
      }],
      betLedger: [],
      pregameSnapshots: {},
      marketSteamHistory: {}
    };
    const logs = [];
    LC.configure({
      getState: () => state,
      ratingStore: { playerStats: new Map() },
      isGameConcluded: () => false,
      impliedProb,
      canonicalPlayerKey: (x) => String(x),
      canonicalPropMarketKey: (x) => String(x),
      evaluateAllMatchups: () => [matchup],
      findPropByIdAnyStore: () => null,
      saveDataCache: () => {},
      renderAll: () => {},
      renderBetLedger: () => {},
      downloadJsonFile: () => {},
      logTerminal: (tag, msg, level) => logs.push({ tag, msg, level })
    });
    LC.init();
    const click = () => doc.listeners.get("marketsTableBody:click")({
      target: { closest: (sel) => (sel === ".btn-log-market" ? { dataset: { logMarketId: "g1" } } : null) },
      stopPropagation: () => {}
    });

    click();
    assert.equal(state.betLedger.length, 1);
    assert.equal(state.betLedger[0].side, "AWAY");
    assert.equal(state.betLedger[0].odds, 165);
    assert.equal(state.betLedger[0].stakeUnits, 0.9);
    assert.ok(state.betLedger[0].selection.includes("LAL"));
    assert.equal(state.betLedger[0].eventId, "g1");
    assert.equal(state.betLedger[0].engineVersion, "test-v1");
    assert.equal(state.betLedger[0].quote.synchronizedPair, true);
    assert.equal(state.betLedger[0].quote.providerTimestamp, quoteTs);
    assert.ok(state.betLedger[0].marketProbability > 0 && state.betLedger[0].marketProbability < 1);

    // Ineligible, PASS, and zero-stake market picks must not enter the ledger.
    matchup = { ...matchup, sizingEligible: false };
    click();
    assert.equal(state.betLedger.length, 1, "Ineligible quote must not create a bet");
    matchup = { ...matchup, sizingEligible: true, mlSignal: "PASS" };
    click();
    assert.equal(state.betLedger.length, 1, "PASS signal must not create a bet");
    matchup = { ...matchup, mlSignal: "PLAY", mlKelly: 0 };
    click();
    assert.equal(state.betLedger.length, 1, "Zero Kelly must not become a 0.25u bet");
    matchup = { ...matchup, mlKelly: 0.9 };

    matchup = { ...matchup, mlRecOdds: null };
    click();
    assert.equal(state.betLedger.length, 1, "A missing price must not create a bet");
    assert.ok(logs.some(l => l.level === "warn" && /no valid moneyline price/i.test(l.msg)));

    logs.length = 0;
    matchup = { ...matchup, mlRecOdds: 165, missingModelData: true };
    click();
    assert.equal(state.betLedger.length, 1, "Missing model data must not create a bet");
    assert.ok(logs.some(l => l.level === "warn" && /missing matchup data/i.test(l.msg)));
  });

  it("does not create a CLV record for a game first seen in play", () => {
    const { DF, state } = loadDataFeeds();
    DF.recordClientOddsSnapshots([{
      id: "g9", sport: "basketball", league: "NBA", away: "A", home: "H",
      homeMl: -800, awayMl: 550, statusState: "in", status: "In Progress",
      startTimestamp: 1000000, completed: false, homeSpread: -12.5, overUnder: 210
    }], 2000000);
    assert.equal(state.pregameSnapshots.g9, undefined);
    assert.equal(DF.getClientClvRecords().length, 0);
    assert.equal(DF.getClientClvSummary().totalGames, 0);

    // Legacy records written before the fix are also excluded.
    state.pregameSnapshots.legacy = {
      openAwayMl: 550, openHomeMl: -800, closeAwayMl: 550, closeHomeMl: -800,
      frozen: true, openTs: 2000000, startTimestamp: 1000000, openSource: "ESPN Live Poll"
    };
    assert.equal(DF.getClientClvRecords().length, 0);
    assert.equal(DF.getClientClvSummary().totalGames, 0);
  });

  it("does not substitute the closing price for a missing ESPN open", () => {
    const BH = require(path.join(root, "backtest-harness.js"));
    const games = BH.parseEspnScoreboardGames({
      events: [{
        id: "401",
        date: "2025-01-01T00:00:00Z",
        competitions: [{
          status: { type: { completed: true } },
          competitors: [
            { homeAway: "home", team: { abbreviation: "BOS" }, score: { value: 110 } },
            { homeAway: "away", team: { abbreviation: "LAL" }, score: { value: 100 } }
          ],
          odds: [{ homeTeamOdds: { moneyLine: -150 }, awayTeamOdds: { moneyLine: 130 } }]
        }]
      }]
    }, "basketball", "nba");
    assert.equal(games.length, 1);
    assert.equal(games[0].openHomeOdds, undefined);
    assert.equal(games[0].openAwayOdds, undefined);
    assert.equal(games[0].closeHomeOdds, -150);
  });

  it("neutralises CSV formula injection and keeps numeric odds intact", () => {
    const IE = require(path.join(root, "import-export.js"));
    const selection = '=HYPERLINK("http://evil.example","click")';
    const csv = IE.formatLedgerCsv([{ id: "x", selection, odds: -110, status: "OPEN", stakeUnits: 1 }]);
    const row = csv.split("\n")[1];
    assert.ok(row.includes("'=HYPERLINK"), "formula cell must be prefixed");
    assert.ok(row.includes("-110"), "numeric odds must remain");
    assert.ok(!row.includes("'-110"), "numeric odds must not be prefixed");
    const back = IE.parseLedgerCsv(csv)[0];
    assert.equal(back.selection, selection);
    assert.equal(back.odds, -110);
  });

  it("exports and parses player, market key, actual value, and fair closing probability", () => {
    const IE = require(path.join(root, "import-export.js"));
    const csv = IE.formatLedgerCsv([{
      id: "x", selection: "Player A OVER 24.5 Points", player: "Player A",
      marketKey: "points", actualValue: 31, odds: -110, fairClosingProb: 0.5238,
      status: "WIN", stakeUnits: 1
    }]);
    const header = csv.split("\n")[0];
    for (const col of ["player", "marketKey", "actualValue", "fairClosingProb"]) {
      assert.ok(header.split(",").includes(col), `CSV header must include ${col}`);
    }
    const back = IE.parseLedgerCsv(csv)[0];
    assert.equal(back.player, "Player A");
    assert.equal(back.marketKey, "points");
    assert.equal(back.actualValue, 31);
    assert.equal(back.fairClosingProb, 0.5238);
  });

  it("renders fallback SVG visuals with ledger WIN/LOSS/PUSH statuses and drawdown", () => {
    const PV = require(path.join(root, "prosumer-visuals.js"));
    const equity = PV.renderEquityCurveSVG([
      { status: "WIN", stakeUnits: 1, pnlUnits: 2 },
      { status: "LOSS", stakeUnits: 1, pnlUnits: -1 },
      { status: "PUSH", stakeUnits: 1, pnlUnits: 0 },
      { status: "OPEN", stakeUnits: 1 }
    ], 100);
    assert.ok(equity.includes("End: 101.0u (+1.0u)"), "WIN and LOSS rows must update the equity curve");
    assert.ok(equity.includes("Max drawdown: 1.0%"), "drawdown must be calculated from the peak");
    assert.ok(!equity.includes("No settled ledger history"));
    const empty = PV.renderEquityCurveSVG([{ status: "OPEN", stakeUnits: 1 }], 100);
    assert.ok(empty.includes("No settled ledger history"));
    const cal = PV.renderCalibrationSVG([{ avgCal: 0, actualWinRate: 0.5, count: 2 }]);
    assert.ok(cal.includes("<circle"), "zero predicted probability must still render a calibration point");
    const dd = PV.renderDrawdownSVG([{ equity: 100 }, { equity: 110 }, { equity: 99 }, { equity: 105 }], { width: 420, height: 200 });
    assert.ok(dd.includes("<svg") && dd.includes("Max: 110") && dd.includes("Min: 99"));
    assert.ok(dd.includes("rgba(239,68,68,0.2)"), "drawdown SVG must draw the drawdown area");
    assert.ok(PV.renderDrawdownSVG([{ equity: 100 }]).includes("Insufficient"));
    const patchCal = PV.renderCalibrationSVG([{ predicted: 0.2, empirical: 0.3 }], { width: 420, height: 260 });
    assert.ok(patchCal.includes("Pred: 20.0%, Obs: 30.0%"));
  });

  it("controls false discovery rate with Benjamini-Hochberg step-up logic", () => {
    const BH = require(path.join(root, "backtest-harness.js"));
    const fdr = BH.controlFalseDiscoveryRate([0.013, 0.024, 0.049, 0.2], 0.05);
    assert.deepEqual(fdr.map(r => r.isSignificant), [true, true, false, false]);
    assert.equal(fdr[0].criticalThreshold, 0.0125);
    const reordered = BH.controlFalseDiscoveryRate([0.2, 0.013, 0.049, 0.024], 0.05);
    assert.equal(reordered[0].isSignificant, false);
    assert.equal(reordered[1].isSignificant, true);
    assert.equal(reordered[2].isSignificant, false);
    assert.equal(reordered[3].isSignificant, true);
    const bad = BH.controlFalseDiscoveryRate([NaN, 0.01, -2, 2], 0.05);
    assert.equal(bad[0].isSignificant, false);
    assert.equal(bad[1].isSignificant, true);
    assert.ok(Math.abs(fdr[0].qValue - 0.048) < 1e-12, `Expected q=0.048, got ${fdr[0].qValue}`);
    assert.ok(Math.abs(fdr[3].qValue - 0.2) < 1e-12, `Expected q=0.2, got ${fdr[3].qValue}`);
    assert.ok(fdr.every(r => r.qValue >= 0 && r.qValue <= 1));
    const nullFdr = BH.controlFalseDiscoveryRate([null, 0.01], 0.05);
    assert.equal(nullFdr[0].pValue, 1, "Missing p-values must not become zero");
    assert.equal(nullFdr[0].isSignificant, false);
    assert.equal(nullFdr[0].qValue, 1);
    assert.equal(nullFdr[1].isSignificant, true);
    assert.ok(Math.abs(nullFdr[1].qValue - 0.02) < 1e-12);
    assert.deepEqual(BH.controlFalseDiscoveryRate([]), []);
    assert.equal(BH.controlFalseDiscoveryRate([0.01], 0)[0].isSignificant, false);
    const decision = BH.evaluateBacktestFdr(0.0677, 0.0159, 0.05);
    assert.equal(decision.method, "benjamini-hochberg");
    assert.equal(decision.tests, 2);
    assert.equal(decision.clvSignificant, true);
    assert.equal(decision.roiSignificant, false);
    assert.equal(decision.clv.qValue, 0.0318);
    assert.equal(decision.roi.qValue, 0.0677);
  });

  it("shrinks covariance toward scaled identity with Ledoit-Wolf", () => {
    const BH = require(path.join(root, "backtest-harness.js"));
    const lw = BH.computeLedoitWolfShrinkage(
      [[2.5, 2.5], [2.5, 2.5]],
      [[1, 1], [2, 2], [-1, -1], [-2, -2]]
    );
    assert.ok(Math.abs(lw.optimalDelta - 0.18) < 1e-9, `Expected delta 0.18, got ${lw.optimalDelta}`);
    assert.ok(Math.abs(lw.regularizedMatrix[0][1] - 2.05) < 1e-9);
    assert.ok(Math.abs(lw.regularizedMatrix[0][0] - 2.5) < 1e-9);
    assert.equal(lw.regularizedMatrix[0][1], lw.regularizedMatrix[1][0]);
    assert.ok(lw.optimalDelta >= 0 && lw.optimalDelta <= 1);
    const nullFdr = BH.evaluateBacktestFdr(null, null, 0.05);
    assert.equal(nullFdr.roiSignificant, false);
    assert.equal(nullFdr.clvSignificant, false);
    assert.equal(nullFdr.roi.qValue, 1);
    assert.equal(nullFdr.clv.qValue, 1);
    const noData = BH.computeLedoitWolfShrinkage([[2, 1], [1, 2]], []);
    assert.equal(noData.optimalDelta, 0);
    assert.equal(noData.regularizedMatrix[0][1], 1);
    assert.deepEqual(BH.computeLedoitWolfShrinkage(null, null), { regularizedMatrix: [], optimalDelta: 0 });
  });

  it("keeps backward-compatible CSV helper names and the full schema", () => {
    const IE = require(path.join(root, "import-export.js"));
    const csv = IE.exportLedgerToCsv([{ id: "a", createdAt: "2026-01-01", selection: "X", odds: -110, status: "OPEN", stakeUnits: 1 }]);
    const header = csv.split("\n")[0];
    assert.ok(header.includes("selection") && header.includes("stakeUnits") && header.includes("fairClosingProb"));
    assert.equal(IE.sanitizeCsvValue("=SUM(A1)"), "'=SUM(A1)");
  });

  it("auto-grades combo props, sport-aware aliases, and rejects bad prop lines or sides", () => {
    const { QE, state } = loadEngine({
      scores: [
        { id: "g1", sport: "basketball", completed: true, status: "Final", homeScore: 110, awayScore: 100, endTimestamp: 1800000000000 },
        { id: "h1", sport: "hockey", completed: true, status: "Final", homeScore: 4, awayScore: 2, endTimestamp: 1800000005000 }
      ],
      betLedger: [
        { id: "combo", type: "PROP", gameId: "g1", sport: "basketball", player: "Jayson Tatum", market: "Pts + Rebs + Asts", line: 42.5, side: "OVER", odds: -110, stakeUnits: 1, status: "OPEN" },
        { id: "hockey", type: "PROP", gameId: "h1", sport: "hockey", player: "Connor McDavid", market: "A", line: 0.5, side: "OVER", odds: -110, stakeUnits: 1, status: "OPEN" },
        { id: "null-line", type: "PROP", gameId: "g1", sport: "basketball", player: "Jayson Tatum", market: "Points", line: null, side: "OVER", odds: -110, stakeUnits: 1, status: "OPEN" },
        { id: "bad-side", type: "PROP", gameId: "g1", sport: "basketball", player: "Jayson Tatum", market: "Points", line: 20.5, side: "", odds: -110, stakeUnits: 1, status: "OPEN" },
        { id: "partial-combo", type: "PROP", gameId: "g1", sport: "basketball", player: "Partial Player", market: "Points + Rebounds", line: 35.5, side: "OVER", odds: -110, stakeUnits: 1, status: "OPEN" }
      ],
      pregameSnapshots: {}
    });
    QE.recordPlayerStatSample({ player: "Jayson Tatum", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Points", value: 30, sampleKey: "g1|PTS" });
    QE.recordPlayerStatSample({ player: "Jayson Tatum", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Rebounds", value: 8, sampleKey: "g1|REB" });
    QE.recordPlayerStatSample({ player: "Jayson Tatum", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Assists", value: 5, sampleKey: "g1|AST" });
    QE.recordPlayerStatSample({ player: "Partial Player", team: "BOS", sport: "basketball", league: "NBA", marketKey: "Points", value: 30, sampleKey: "g1|PTS" });
    QE.recordPlayerStatSample({ player: "Connor McDavid", team: "EDM", sport: "hockey", league: "NHL", marketKey: "Assists", value: 2, sampleKey: "h1|AST" });
    const { LC } = loadLedger();
    LC.configure({
      getState: () => state,
      ratingStore: QE.ratingStore,
      isGameConcluded: QE.isGameConcluded,
      impliedProb: QE.impliedProb,
      canonicalPlayerKey: QE.canonicalPlayerKey,
      canonicalPropMarketKey: QE.normalizePlayerStatKey,
      saveDataCache: () => {},
      renderAll: () => {},
      logTerminal: () => {}
    });
    assert.equal(LC.autoGradeBetLedger(), 2);
    const byId = Object.fromEntries(state.betLedger.map(b => [b.id, b]));
    assert.equal(byId.combo.status, "WIN");
    assert.equal(byId.combo.actualValue, 43);
    assert.equal(byId.combo.outcomeAvailableAt, 1800000000000);
    assert.equal(byId.hockey.status, "WIN");
    assert.equal(byId.hockey.actualValue, 2);
    for (const id of ["null-line", "bad-side", "partial-combo"]) {
      assert.equal(byId[id].status, "OPEN", `${id} must stay open`);
    }
  });

  it("round-trips market, event ids, timestamps, and provenance through ledger CSV", () => {
    const IE = require(path.join(root, "import-export.js"));
    const quote = { book: "ESPN BET", homeOdds: -110, awayOdds: -110, capturedAt: 1700000000000 };
    const inputs = [{ source: "ESPN", availableAt: 1699999990000, capturedAt: 1700000000000 }];
    const csv = IE.formatLedgerCsv([{
      id: "csv-full", createdAt: "2026-12-01T00:00:00Z", type: "PROP", sport: "basketball",
      league: "NBA", gameId: "g1", eventId: "espn-1", espnEventId: "espn-1", market: "Pts + Rebs + Asts",
      selection: "Player A OVER 42.5", side: "OVER", line: 42.5, lineDisplay: "42.5", odds: -110,
      stakeUnits: 1, status: "WIN", pnlUnits: 0.91, sourceQuoteAt: 1700000000000,
      predictionAt: 1700000001000, kickoffAt: 1700003600000, outcomeAvailableAt: 1700010800000,
      engineVersion: "1.7.0-quant", quote, inputs
    }]);
    const back = IE.parseLedgerCsv(csv)[0];
    assert.equal(back.market, "Pts + Rebs + Asts");
    assert.equal(back.marketKey, "Pts + Rebs + Asts");
    assert.equal(back.eventId, "espn-1");
    assert.equal(back.espnEventId, "espn-1");
    assert.equal(back.lineDisplay, "42.5");
    assert.equal(back.predictionAt, 1700000001000);
    assert.equal(back.kickoffAt, 1700003600000);
    assert.equal(back.outcomeAvailableAt, 1700010800000);
    assert.equal(back.engineVersion, "1.7.0-quant");
    assert.deepEqual(back.quote, quote);
    assert.deepEqual(back.inputs, inputs);
    const legacy = IE.parseLedgerCsv(IE.formatLedgerCsv([{ id: "legacy", marketKey: "points", selection: "X", odds: -110, status: "OPEN", stakeUnits: 1 }]))[0];
    assert.equal(legacy.market, "points");
  });

  it("voids canceled games, holds postponed games, blocks extra-time soccer, and re-grades score/stat corrections", () => {
    const { LC } = loadLedger();
    const ratingStore = { playerStats: new Map() };
    const state = {
      betLedger: [
        { id: "mkt-cancel", type: "MARKET", gameId: "g-cancel", side: "HOME", sport: "basketball", odds: -110, stakeUnits: 2, status: "OPEN" },
        { id: "mkt-post", type: "MARKET", gameId: "g-post", side: "HOME", sport: "soccer", odds: -120, stakeUnits: 1, status: "OPEN" },
        { id: "mkt-aet", type: "MARKET", gameId: "g-aet", side: "DRAW", sport: "soccer", odds: 240, stakeUnits: 1, status: "OPEN" },
        { id: "mkt-corr", type: "MARKET", gameId: "g-final", side: "HOME", sport: "basketball", odds: -110, stakeUnits: 1, status: "LOSS", pnlUnits: -1, gradedBy: "auto" },
        { id: "prop-corr", type: "PROP", gameId: "g-final", sport: "basketball", player: "Test Player", market: "Points", line: 24.5, side: "OVER", odds: -110, stakeUnits: 1, status: "WIN", pnlUnits: 0.91, actualValue: 30, gradedBy: "auto" },
        { id: "manual-row", type: "MARKET", gameId: "g-final", side: "HOME", sport: "basketball", odds: -110, stakeUnits: 1, status: "LOSS", pnlUnits: -1, manual: true }
      ],
      scores: [
        { id: "g-cancel", sport: "basketball", statusState: "post", status: "Canceled", statusDetail: "Canceled", completed: false },
        { id: "g-post", sport: "soccer", statusState: "pre", status: "Postponed", statusDetail: "Postponed", completed: false },
        { id: "g-aet", sport: "soccer", statusState: "post", status: "FT-Pens", statusDetail: "FT-Pens", completed: true, homeScore: 2, awayScore: 1 },
        { id: "g-final", sport: "basketball", statusState: "post", status: "Final", completed: true, homeScore: 110, awayScore: 100, endTimestamp: 1800000000000 }
      ],
      pregameSnapshots: {}
    };
    ratingStore.playerStats.set("basketball|Test Player", { stats: { Points: { keyedVals: { "g-final": 20 } } } });
    LC.configure({
      getState: () => state,
      ratingStore,
      isGameConcluded,
      impliedProb,
      canonicalPlayerKey: (x) => String(x),
      canonicalPropMarketKey: (x) => String(x),
      saveDataCache: () => {},
      renderAll: () => {},
      logTerminal: () => {}
    });
    assert.equal(LC.autoGradeBetLedger(), 4);
    const byId = Object.fromEntries(state.betLedger.map(b => [b.id, b]));
    assert.equal(byId["mkt-cancel"].status, "VOID");
    assert.equal(byId["mkt-cancel"].pnlUnits, 0);
    assert.equal(byId["mkt-cancel"].settlementReason, "canceled-or-abandoned-game");
    assert.equal(byId["mkt-cancel"].settlementSource, "ESPN");
    assert.equal(byId["mkt-post"].status, "OPEN");
    assert.equal(byId["mkt-post"].pendingReason, "postponed");
    assert.equal(byId["mkt-post"].pnlUnits, undefined);
    assert.equal(byId["mkt-aet"].status, "OPEN", "extra-time soccer needs a regulation score before grading");
    assert.equal(byId["mkt-corr"].status, "WIN");
    assert.equal(byId["mkt-corr"].pnlUnits, 0.91);
    assert.ok(byId["mkt-corr"].regradedAt > 0);
    assert.equal(byId["mkt-corr"].gradeHistory[0].fromStatus, "LOSS");
    assert.equal(byId["mkt-corr"].gradeHistory[0].reason, "score-correction");
    assert.equal(byId["mkt-corr"].outcomeAvailableAt, 1800000000000);
    assert.equal(byId["prop-corr"].status, "LOSS");
    assert.equal(byId["prop-corr"].pnlUnits, -1);
    assert.equal(byId["prop-corr"].actualValue, 20);
    assert.equal(byId["prop-corr"].gradeHistory[0].reason, "stat-correction");
    assert.equal(byId["manual-row"].status, "LOSS");
    assert.equal(byId["manual-row"].gradeHistory, undefined);
    assert.equal(LC.autoGradeBetLedger(), 0, "a second pass with unchanged data must not churn");
    state.scores.find(g => g.id === "g-final").homeScore = 90;
    assert.equal(LC.autoGradeBetLedger(), 1);
    assert.equal(byId["mkt-corr"].status, "LOSS");
    assert.equal(byId["mkt-corr"].pnlUnits, -1);
    assert.equal(byId["mkt-corr"].gradeHistory.length, 2, "history appends on each correction");
  });
});
