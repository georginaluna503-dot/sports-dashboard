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
    pregameSnapshots: {},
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
  for (const f of ["kelly-optimizer.js", "sport-models.js", "calibration.js", "prop-calibration.js", "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js", "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "engine-evaluation.js", "quant-engine.js"]) {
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
  DF.configure({ getState: () => state, log: () => {} });
  return { DF, state };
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
    let matchup = {
      id: "g1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
      matchup: "LAL @ BOS", mlRecSide: "AWAY", mlRecOdds: 165, mlRecProb: 0.42,
      mlEv: 6.1, mlKelly: 0.9, bookName: "ESPN BET", missingModelData: false
    };
    const state = {
      scores: [{ id: "g1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS" }],
      betLedger: [],
      pregameSnapshots: {}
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
});
