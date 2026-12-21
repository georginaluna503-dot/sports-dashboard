"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createStubElement } = require("./app-ui-harness");

function loadRenderersHarness(stateOverrides = {}) {
  const root = path.join(__dirname, "..");
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, createStubElement(id));
    return elements.get(id);
  };

  const state = {
    sportCat: "all",
    leagueFilter: "ALL",
    scores: [],
    props: [],
    betBetterProps: [],
    betBetterPredictions: [],
    betBetterRankings: [],
    futures: [],
    providers: [],
    propsPage: 1,
    propsPageSize: 50,
    showAllMarkets: false,
    filters: { propBook: "ALL", propMarket: "ALL", bbType: "ALL", bbSignal: "ALL", bbSearch: "" },
    tableSort: {
      markets: { col: null, dir: "desc" },
      props: { col: "time", dir: "asc" },
      odds: { col: "time", dir: "asc" },
      futures: { col: "noVigProb", dir: "desc" },
      bbGames: { col: "time", dir: "asc" },
      bbProps: { col: "time", dir: "asc" },
      bbSrs: { col: "rating", dir: "desc" },
      backtestSport: { col: "bets", dir: "desc" }
    },
    pregameSnapshots: {},
    ...stateOverrides
  };

  const sandbox = {
    window: {},
    document: {
      getElementById: getEl,
      querySelectorAll: () => [],
      createElement: () => createStubElement()
    },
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
    parseInt,
    setTimeout,
    clearTimeout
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
  for (const f of ["renderer-core.js", "prosumer-visuals.js", "app-renderers-markets.js", "app-renderers-scores.js", "app-renderers-betbetter.js", "app-renderers-lab.js", "app-renderers-ledger.js", "app-renderers.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox);
  }

  const QE = sandbox.window.QuantEngine;
  QE.configure({
    getState: () => state,
    log: () => {},
    fmtGameDateTime: (ts) => (ts ? new Date(ts).toISOString() : "Date TBD"),
    dedupeGamesList: (l) => l
  });

  const AR = sandbox.window.AppRenderers;
  AR.configure({
    getState: () => state,
    getQE: () => QE,
    getAllEspnLeagues: () => [{ sportCat: "basketball", league: "nba", label: "NBA" }],
    getSportConfig: () => ({ basketball: { label: "Basketball" } }),
    escapeHtml: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    fmtOdds: (o) => (Number(o) > 0 ? `+${o}` : `${o ?? "—"}`),
    fmtSpread: (v) => (v === null || v === undefined ? "—" : (Number(v) > 0 ? `+${v}` : `${v}`)),
    getGameTimeMs: (g, fb = Number.MAX_SAFE_INTEGER) => (Number(g?.startTimestamp) > 0 ? Number(g.startTimestamp) : fb),
    fmtGameDateTime: (ts) => (ts ? new Date(ts).toISOString() : "Date TBD"),
    parseSafeDate: (ts) => (ts ? new Date(ts) : null),
    cmpNullableNum: (a, b, dir) => dir * ((Number(a) || 0) - (Number(b) || 0)),
    cmpNullableOdds: (a, b, dir) => dir * ((Number(a) || 0) - (Number(b) || 0)),
    renderAll: () => {}
  });

  return { AR, QE, state, getEl, sandbox, html: fs.readFileSync(path.join(root, "index.html"), "utf8") };
}

describe("UI & HTML Regression Suite", () => {
  it("removes score projections from moneylines/spreads while keeping Golf Proj Score", () => {
    const { html } = loadRenderersHarness();
    const mktHead = html.split('id="marketsThead"')[1].split("</thead>")[0];
    const mktThs = mktHead.match(/<th\b/g) || [];
    assert.equal(mktThs.length, 8);
    assert.ok(!mktHead.includes("Proj Score"));

    const bbHead = html.split('id="bbGamesThead"')[1].split("</thead>")[0];
    const bbThs = bbHead.match(/<th\b/g) || [];
    assert.equal(bbThs.length, 7);
    assert.ok(!bbHead.includes("Projected Score"));

    assert.ok(html.includes('Proj Score</th>'), "Golf Proj Score must remain");
  });

  it("defaults sortProps to TIME_ASC in index.html", () => {
    const { html } = loadRenderersHarness();
    assert.ok(html.includes('<option value="TIME_ASC" selected>Sort: Date &amp; Time (Earliest)</option>'));
  });

  it("renders Markets table rows with info buttons and Top Probable panels without score column", () => {
    const { AR, getEl } = loadRenderersHarness();
    AR.renderMarketsTable([{
      id: "g1",
      league: "NBA",
      sport: "basketball",
      away: "LAL",
      home: "BOS",
      awayFull: "Los Angeles Lakers",
      homeFull: "Boston Celtics",
      gameDateTime: "Fri, Dec 11 · 7:00 PM",
      bookName: "ESPN BET",
      allOdds: [{}],
      sim: { simAwayScore: 110, simHomeScore: 115, mktTotal: 225.5, modelPct: 61.2 },
      mlAwayProb: 0.39,
      mlHomeProb: 0.61,
      mlRecProb: 0.61,
      effAwayMl: 155,
      effHomeMl: -180,
      effNvAway: 0.38,
      effNvHome: 0.62,
      effHomeSpread: -4.5,
      spHomeCov: 0.56,
      spAwayCov: 0.44,
      gameOuSide: "OVER",
      gameOuProb: 0.54,
      awayOuSide: "OVER",
      homeOuSide: "OVER",
      impliedAwayTot: 110.5,
      impliedHomeTot: 115.0,
      awayOuProb: 0.52,
      homeOuProb: 0.55,
      bestEdgePct: 3.4,
      bestEv: 4.1,
      bestKelly: 1.25
    }]);

    const tbodyHtml = getEl("marketsTableBody").innerHTML;
    assert.ok(tbodyHtml.includes('data-info-game-id="g1"'));
    assert.ok(tbodyHtml.includes("btn-game-info"));
    assert.ok(!tbodyHtml.includes("LAL 110"));
    assert.ok(getEl("topProbableMoneylinesBody").innerHTML.includes("btn-game-info"));
    assert.ok(getEl("topProbableSpreadsBody").innerHTML.includes("btn-game-info"));
  });

  it("renders Props table rows with prop info buttons", () => {
    const { AR, getEl } = loadRenderersHarness();
    AR.renderPropsTable([{
      id: "prop_1",
      league: "NBA",
      sport: "basketball",
      player: "Jayson Tatum",
      matchup: "LAL @ BOS",
      gameDateTime: "Fri, Dec 11 · 7:00 PM",
      espnResolved: true,
      gamesPlayed: 22,
      seasonAvg: 27.4,
      sd: 5.1,
      recentVals: [29, 25, 31],
      market: "Points",
      line: 26.5,
      overOdds: -115,
      underOdds: -105,
      sportsbook: "ESPN BET",
      projection: 28.1,
      dist: "Normal",
      chosenProb: 0.58,
      sideLean: "OVER",
      confidenceLabel: "Good",
      blendedOver: 0.58,
      blendedUnder: 0.42,
      hitRate: 64,
      sampleLabel: "14/22 O",
      signal: "OVER",
      evPct: 4.2
    }]);

    const propsHtml = getEl("propsTableBody").innerHTML;
    assert.ok(propsHtml.includes('data-info-prop-id="prop_1"'));
    assert.ok(propsHtml.includes("btn-prop-info"));
  });

  it("renders BetBetter props safely even when optional evaluation fields are missing", () => {
    const { AR, getEl } = loadRenderersHarness({
      betBetterProps: [{
        id: "bb_p1",
        league: "EPL",
        sport: "soccer",
        player: "Bukayo Saka",
        selection: "Bukayo Saka Over 0.5 Shots on Target",
        game: "ARS vs CHE",
        market: "Shots on Target",
        line: 0.5,
        bbWinProbabilityPct: 62.5,
        bbFairOdds: -165,
        bbConfidence: "High",
        bbVerdict: "PLAY"
      }]
    });
    AR.renderBetBetterPage([]);
    const bbPropsHtml = getEl("betBetterPropsBody").innerHTML;
    assert.ok(bbPropsHtml.includes('data-info-prop-id="bb_p1"'));
    assert.ok(bbPropsHtml.includes("btn-prop-info"));
    assert.ok(!bbPropsHtml.includes("NaN"));
  });

  it("renders Backtest panel with ROI/CLV t-stats, p-values, and ESPN CLV records table", () => {
    const { AR, getEl } = loadRenderersHarness({
      backtestResults: {
        totalGames: 40,
        bets: 18,
        wins: 11,
        winRatePct: 61.1,
        flatRoiPct: 12.4,
        kellyRoiPct: 18.2,
        maxDdPct: 4.5,
        avgClvPct: 2.35,
        clvCount: 18,
        clvTStat: 2.41,
        clvPValue: 0.0159,
        clvFdrSignificant: true,
        clvFdrQValue: 0.0318,
        roiTStat: 1.98,
        roiPValue: 0.0677,
        roiFdrSignificant: false,
        roiFdrQValue: 0.0677,
        fdrControl: {
          method: "benjamini-hochberg", alpha: 0.05, tests: 2,
          roi: { pValue: 0.0677, qValue: 0.0677, rank: 2, criticalThreshold: 0.05, isSignificant: false },
          clv: { pValue: 0.0159, qValue: 0.0318, rank: 1, criticalThreshold: 0.025, isSignificant: true },
          roiSignificant: false, clvSignificant: true
        },
        sharpeRatio: 2.1,
        dsrMetrics: { dsr: 0.42, sharpe: 0.18, observations: 18, sharpeBasis: "per-bet" },
        executionModel: { slippageHaircutPct: 0.005 },
        profitFactor: 1.85,
        brier: 0.2145,
        logLoss: 0.618,
        ece: 0.051,
        marketBaseline: { brier: 0.22, logLoss: 0.63, ece: 0.06, games: 40 },
        bssPct: 4.2,
        bySport: [{ sport: "basketball", bets: 18, wins: 11, profit: 2.23 }],
        equityCurve: [{ label: "Start", flatUnits: 0, kellyPct: 0 }]
      },
      betLedger: [{ id: "open-1", status: "OPEN", stakeUnits: 2.5 }],
      pregameSnapshots: {
        g_clv_1: {
          league: "NBA",
          matchup: "LAL @ BOS",
          startTimestamp: Date.now() + 3600_000,
          openAwayMl: 145,
          openHomeMl: -165,
          closeAwayMl: 160,
          closeHomeMl: -185,
          openSpread: -3.5,
          closeSpread: -4.5,
          frozen: true,
          openSource: "ESPN Core v2"
        }
      }
    });

    AR.renderBacktestPanel();
    assert.ok(getEl("btAvgClv").textContent.includes("+2.35%"));
    assert.ok(getEl("btAvgClv").textContent.includes("t=+2.41"));
    assert.ok(getEl("btAvgClv").textContent.includes("p=0.0159, FDR PASS q=0.0318, alpha=0.05"), getEl("btAvgClv").textContent);
    assert.ok(getEl("btBrierLogLoss").textContent.includes("ROI t=+1.98"));
    assert.ok(getEl("btBrierLogLoss").textContent.includes("p=0.0677, FDR FAIL q=0.0677, alpha=0.05"), getEl("btBrierLogLoss").textContent);
    assert.ok(getEl("btDsr").textContent.includes("42.0%"));
    assert.ok(getEl("btDsr").textContent.includes("SR/bet 0.18"));
    assert.equal(getEl("btSlippage").textContent, "0.50%");
    assert.equal(getEl("btOpenExposure").textContent, "2.50% · 1 open");
    const btText = getEl("btBrierLogLoss").textContent;
    assert.ok(btText.includes("ECE 5.1%"), `Expected model ECE in Backtest panel, got ${btText}`);
    assert.ok(btText.includes("mkt Brier 0.22 / LL 0.63 / ECE 6.0% (40G)"), `Expected market baseline metrics, got ${btText}`);
    const clvHtml = getEl("espnClvRecordsBody").innerHTML;
    assert.ok(clvHtml.includes("LAL @ BOS"));
    assert.ok(clvHtml.includes("FROZEN"));
    assert.ok(clvHtml.includes("ESPN Core v2"));
  });

  it("renders per-league walk-forward validation and the wider FDR summary", () => {
    const { AR, getEl } = loadRenderersHarness({
      backtestResults: {
        totalGames: 80, bets: 25, wins: 14, winRatePct: 56, flatRoiPct: 4.2, kellyRoiPct: 6.0, maxDdPct: 3.1,
        avgClvPct: 1.2, clvCount: 25, clvTStat: 1.2, clvPValue: 0.24, roiTStat: 1.1, roiPValue: 0.27,
        brier: 0.21, logLoss: 0.61, bssPct: 2.5, sharpeRatio: 1.1, profitFactor: 1.2,
        fdrControl: {
          method: "benjamini-hochberg", alpha: 0.05, tests: 6, significantCount: 0,
          hypotheses: [
            { id: "overall:roi", family: "overall", isSignificant: false },
            { id: "overall:clv", family: "overall", isSignificant: false },
            { id: "overall:brier_skill", family: "overall", isSignificant: false },
            { id: "league:basketball|NBA:roi", family: "league_roi", isSignificant: false },
            { id: "league:basketball|NBA:clv", family: "league_clv", isSignificant: false },
            { id: "league:basketball|NBA:brier_skill", family: "league_brier", isSignificant: false }
          ]
        },
        bySport: [], equityCurve: [],
        byLeague: [{
          key: "basketball|NBA", sport: "basketball", league: "NBA", games: 50, bets: 15, winRatePct: 60,
          roiPct: 5.5, avgClvPct: 1.4, clvCount: 15, brier: 0.208, marketBrier: 0.215, bssPct: 3.2,
          roiFdrQValue: 0.61, brierFdrQValue: 0.44,
          sampleGate: { minGames: 30, minBets: 10, passed: true },
          evaluationScope: "walk-forward-chronological", leakageGuard: "predictions-before-outcome-update"
        }]
      },
      betLedger: [],
      pregameSnapshots: {}
    });
    AR.renderBacktestPanel();
    const fdrText = getEl("btWiderFdrSummary").textContent;
    assert.ok(fdrText.includes("6 hypotheses"), fdrText);
    assert.ok(fdrText.includes("3 league tests"), fdrText);
    const leagueHtml = getEl("backtestLeagueBody").innerHTML;
    assert.ok(leagueHtml.includes("NBA"), leagueHtml);
    assert.ok(leagueHtml.includes("+5.5%"), leagueHtml);
    assert.ok(leagueHtml.includes("0.6100 / 0.4400"), leagueHtml);
    assert.ok(leagueHtml.includes("PASS"), leagueHtml);
  });

  it("renders the portfolio risk view with exposure buckets and drawdown throttle", () => {
    const { AR, getEl } = loadRenderersHarness({
      settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
      betLedger: [
        { id: "settled-loss-1", status: "LOSS", stakeUnits: 11, pnlUnits: -11 },
        { id: "open-1", status: "OPEN", sport: "basketball", league: "NBA", gameId: "g1", matchup: "LAL @ BOS", type: "MARKET", market: "ML", sportsbook: "DraftKings", stakeUnits: 3 },
        { id: "open-2", status: "OPEN", sport: "basketball", league: "NBA", gameId: "g1", matchup: "LAL @ BOS", type: "PROP", market: "Points", sportsbook: "PrizePicks", stakeUnits: 2.5 },
        { id: "open-3", status: "OPEN", sport: "football", league: "NFL", gameId: "g2", matchup: "BUF @ MIA", type: "MARKET", market: "ML", sportsbook: "ESPN BET", stakeUnits: 1 }
      ]
    });
    AR.renderBetLedger();
    assert.match(getEl("riskViewStatus").textContent, /REDUCE/);
    assert.ok(getEl("riskViewKellyThrottle").textContent.includes("0.13x (0.25x × 0.5)"), getEl("riskViewKellyThrottle").textContent);
    assert.ok(getEl("riskViewDrawdown").textContent.includes("-11.00% now / -11.00% max"), getEl("riskViewDrawdown").textContent);
    assert.equal(getEl("riskViewMaxSingle").textContent, "3.00%");
    assert.equal(getEl("riskViewMaxGame").textContent, "5.50%");
    assert.ok(getEl("riskViewWarnings").textContent.includes("Same-game exposure 5.50% exceeds 5% correlation cap"));
    assert.equal(getEl("ledgerOpenExposure").textContent, "6.50% · 3 open");
    const bucketHtml = getEl("riskBucketBody").innerHTML;
    for (const token of ["SPORT", "LEAGUE", "GAME", "BOOK", "MARKET", "basketball", "NBA", "LAL @ BOS", "DraftKings", "MARKET · ML"]) {
      assert.ok(bucketHtml.includes(token), `risk buckets must include ${token}`);
    }
    assert.ok(!bucketHtml.includes("NaN"));
  });

  it("risk view normalizes stakeFraction and portfolioKellyPct like the portfolio summary", () => {
    const { AR, getEl } = loadRenderersHarness({
      settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
      betLedger: [
        { id: "frac-1", status: "OPEN", sport: "basketball", league: "NBA", gameId: "g1", matchup: "LAL @ BOS", type: "MARKET", market: "ML", sportsbook: "DraftKings", stakeFraction: 0.02 },
        { id: "pct-1", status: "OPEN", sport: "basketball", league: "NBA", gameId: "g2", matchup: "MIA @ NYK", type: "MARKET", market: "ML", sportsbook: "FanDuel", portfolioKellyPct: 10 }
      ]
    });
    AR.renderBetLedger();
    assert.equal(getEl("ledgerOpenExposure").textContent, "12.00% · 2 open");
    assert.equal(getEl("riskViewStatus").textContent, "NORMAL");
    assert.equal(getEl("riskViewMaxSingle").textContent, "10.00%");
    assert.equal(getEl("riskViewMaxGame").textContent, "10.00%");
    const warnings = getEl("riskViewWarnings").textContent;
    assert.ok(warnings.includes("Single-bet exposure 10.00% exceeds 3% advisory limit."), warnings);
    assert.ok(warnings.includes("Same-game exposure 10.00% exceeds 5% correlation cap."), warnings);
    const bucketHtml = getEl("riskBucketBody").innerHTML;
    assert.ok(bucketHtml.includes("12.00%"), "league/book totals must include normalized stake fields");
    assert.ok(!bucketHtml.includes("NaN"));
  });

  it("risk view groups same-game exposure by matchup when gameId is empty", () => {
    const { AR, getEl } = loadRenderersHarness({
      settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
      betLedger: [
        { id: "e1", status: "OPEN", sport: "football", league: "NFL", gameId: "", matchup: "BUF @ MIA", type: "MARKET", market: "ML", sportsbook: "ESPN BET", stakeUnits: 3 },
        { id: "e2", status: "OPEN", sport: "football", league: "NFL", gameId: "", matchup: "KC @ DEN", type: "MARKET", market: "ML", sportsbook: "DraftKings", stakeUnits: 3 }
      ]
    });
    AR.renderBetLedger();
    assert.equal(getEl("riskViewMaxGame").textContent, "3.00%");
    assert.ok(!getEl("riskViewWarnings").textContent.includes("Same-game exposure"), getEl("riskViewWarnings").textContent);
    assert.ok(getEl("riskBucketBody").innerHTML.includes("KC @ DEN"));
    assert.ok(getEl("riskBucketBody").innerHTML.includes("BUF @ MIA"));
  });

  it("shows FDR FAIL decisions in the Lab for a zero-bet backtest", () => {
    const BH = require(path.join(__dirname, "..", "backtest-harness.js"));
    const fdr = BH.evaluateBacktestFdr(null, null, 0.05);
    const { AR, getEl } = loadRenderersHarness({
      backtestResults: {
        totalGames: 261,
        bets: 0,
        winRatePct: 0,
        flatRoiPct: 0,
        kellyRoiPct: 0,
        maxDdPct: 0,
        avgClvPct: null,
        clvCount: 0,
        clvTStat: null,
        clvPValue: null,
        clvFdrSignificant: fdr.clvSignificant,
        clvFdrQValue: fdr.clv.qValue,
        roiTStat: null,
        roiPValue: null,
        roiFdrSignificant: fdr.roiSignificant,
        roiFdrQValue: fdr.roi.qValue,
        fdrControl: fdr,
        brier: 0.2145,
        logLoss: 0.618,
        bssPct: 4.2,
        profitFactor: null,
        bySport: [],
        equityCurve: []
      },
      betLedger: [],
      pregameSnapshots: {}
    });

    AR.renderBacktestPanel();
    assert.equal(getEl("btAvgClv").textContent, "N/A (No Open) · CLV FDR FAIL q=1.0000, alpha=0.05");
    assert.ok(
      getEl("btBrierLogLoss").textContent.includes("· ROI FDR FAIL q=1.0000, alpha=0.05"),
      getEl("btBrierLogLoss").textContent
    );

    const zeroGames = loadRenderersHarness({
      backtestResults: {
        totalGames: 0,
        bets: 0,
        winRatePct: 0,
        flatRoiPct: 0,
        kellyRoiPct: 0,
        maxDdPct: 0,
        avgClvPct: null,
        clvCount: 0,
        clvTStat: null,
        clvPValue: null,
        clvFdrSignificant: fdr.clvSignificant,
        clvFdrQValue: fdr.clv.qValue,
        roiTStat: null,
        roiPValue: null,
        roiFdrSignificant: fdr.roiSignificant,
        roiFdrQValue: fdr.roi.qValue,
        fdrControl: fdr,
        brier: null,
        logLoss: null,
        bssPct: null,
        profitFactor: null,
        bySport: [],
        equityCurve: []
      },
      betLedger: [],
      pregameSnapshots: {}
    });
    zeroGames.AR.renderBacktestPanel();
    assert.equal(zeroGames.getEl("btAvgClv").textContent, "N/A (No Open) · CLV FDR FAIL q=1.0000, alpha=0.05");
    assert.equal(zeroGames.getEl("btBrierLogLoss").textContent, "ROI FDR FAIL q=1.0000, alpha=0.05");
  });

  it("hides legacy CLV records captured after kickoff", () => {
    const { AR, getEl } = loadRenderersHarness({
      backtestResults: {
        totalGames: 0, bets: 0, winRatePct: 0, flatRoiPct: 0, kellyRoiPct: 0, maxDdPct: 0,
        avgClvPct: null, clvCount: 0, clvTStat: null, clvPValue: null, roiTStat: null, roiPValue: null,
        brier: null, logLoss: null, bssPct: null, sharpeRatio: null, profitFactor: null,
        bySport: [], equityCurve: []
      },
      pregameSnapshots: {
        bad: {
          league: "NBA", matchup: "BAD @ GAME", startTimestamp: 1000000, openTs: 2000000,
          capturedAt: 2000000, frozen: true, openSource: "ESPN Live Poll",
          openAwayMl: 550, openHomeMl: -800, closeAwayMl: 550, closeHomeMl: -800
        },
        good: {
          league: "NBA", matchup: "GOOD @ GAME", startTimestamp: 1000000, openTs: 500000,
          capturedAt: 500000, frozen: true, openSource: "ESPN Live Poll",
          openAwayMl: 145, openHomeMl: -165, closeAwayMl: 160, closeHomeMl: -185
        }
      }
    });
    AR.renderBacktestPanel();
    const html = getEl("espnClvRecordsBody").innerHTML;
    assert.ok(html.includes("GOOD @ GAME"));
    assert.ok(!html.includes("BAD @ GAME"));
  });

  it("does not expose standalone mobile.html or Mobile Version link in index.html", () => {
    const root = path.resolve(__dirname, "..");
    const idxHtml = fs.readFileSync(path.join(root, "index.html"), "utf8");
    assert.equal(fs.existsSync(path.join(root, "mobile.html")), false);
    assert.equal(idxHtml.includes("linkMobileVersion"), false);
    assert.equal(idxHtml.includes("./mobile.html"), false);
  });

  it("includes PaperMono webfont, light-theme switch, PWA manifest, and Bet Ledger tab", () => {
    const html = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
    assert.ok(html.includes("PaperMono"), "index.html should declare PaperMono webfont");
    assert.ok(html.includes('id="btnToggleTheme"'), "index.html should expose theme toggle button");
    assert.ok(html.includes('href="./manifest.webmanifest"'), "index.html should link PWA manifest");
    assert.ok(html.includes('id="tab-ledger"'), "index.html should include Bet Ledger tab");
    assert.ok(html.includes('id="propsVirtualScrollWrap"'), "index.html should include virtualized props scroll container");
  });

  it("syncs Lab-computed DSR and slippage into the portfolio strip", () => {
    const { AR, sandbox, getEl } = loadRenderersHarness({
      backtestResults: null,
      betLedger: [{ id: "open-1", status: "OPEN", stakeUnits: 1.5 }]
    });
    sandbox.window.EspnHistoricalOdds = {
      runEspnWalkForwardBacktest: () => ({
        totalGames: 10, bets: 8, winRatePct: 50, flatRoiPct: 1, kellyRoiPct: 2, maxDdPct: 1,
        avgClvPct: null, clvCount: 0, brier: null, logLoss: null, bssPct: null,
        sharpeRatio: null, profitFactor: null, bySport: [], equityCurve: [],
        dsrMetrics: { dsr: 0.55, sharpe: 0.22, observations: 8, sharpeBasis: "per-bet" },
        executionModel: { slippageHaircutPct: 0.005 }
      })
    };
    AR.renderBacktestPanel();
    assert.equal(getEl("btDsr").textContent, "55.0% · SR/bet 0.22 · 8 bets");
    assert.equal(getEl("btOpenExposure").textContent, "1.50% · 1 open");
    AR.renderMarketsTable([]);
    assert.equal(getEl("portfolioBacktestDsr").textContent, "55.0%");
    assert.equal(getEl("portfolioSlippage").textContent, "0.50%");
    assert.equal(typeof sandbox.window.RendererCore.renderPortfolioRiskSummary, "undefined");
    assert.equal(typeof sandbox.window.RendererCore.formatPortfolioRiskSummary, "function");
  });

  it("defers stale backtest recompute during refresh and finishes after unlock", async () => {
    const { AR, sandbox, state, getEl } = loadRenderersHarness({
      scores: [{ id: "g1", source: "ESPN", completed: true, homeScore: 2, awayScore: 1 }],
      isRefreshing: true,
      backtestResults: {
        datasetSource: "state.scores",
        datasetSignature: "old-signature",
        totalGames: 8, bets: 5, winRatePct: 50, flatRoiPct: 1, kellyRoiPct: 2, maxDdPct: 1,
        bySport: [], equityCurve: [],
        dsrMetrics: { dsr: 0.42, sharpe: 0.18, observations: 8, sharpeBasis: "per-bet" }
      }
    });
    let calls = 0;
    sandbox.window.EspnHistoricalOdds = {
      runEspnWalkForwardBacktest: () => {
        calls++;
        return {
          datasetSource: "state.scores", datasetSignature: "new-signature",
          totalGames: 9, bets: 6, winRatePct: 50, flatRoiPct: 1, kellyRoiPct: 2, maxDdPct: 1,
          bySport: [], equityCurve: [],
          dsrMetrics: { dsr: 0.55, sharpe: 0.22, observations: 6, sharpeBasis: "per-bet" }
        };
      }
    };
    AR.renderBacktestPanel({ sync: false, deferMs: 10 });
    assert.equal(calls, 0, "Refresh must not run the backtest synchronously");
    assert.equal(getEl("btGamesBets").textContent, "8 / 5");
    assert.match(getEl("btSampleWarning").textContent, /queued/i);
    await new Promise(r => setTimeout(r, 30));
    assert.equal(calls, 0, "Backtest must wait while the refresh lock is active");
    state.isRefreshing = false;
    await new Promise(r => setTimeout(r, 100));
    assert.equal(calls, 1, "Backtest should run once after refresh ends");
    assert.equal(state.backtestResults.totalGames, 9);
    assert.ok(getEl("btDsr").textContent.includes("55.0%"));
  });

  it("keeps the Lab responsive by deferring backtest recompute", async () => {
    const { AR, sandbox, state, getEl } = loadRenderersHarness({
      scores: [{ id: "g1", source: "ESPN", completed: true, homeScore: 2, awayScore: 1 }],
      backtestResults: null
    });
    let calls = 0;
    sandbox.window.EspnHistoricalOdds = {
      runEspnWalkForwardBacktest: () => {
        calls++;
        return { totalGames: 1, bets: 0, bySport: [], equityCurve: [] };
      }
    };
    AR.renderLab({ deferMs: 10 });
    assert.equal(calls, 0, "Lab must paint before recomputing the backtest");
    assert.equal(getEl("btGamesBets").textContent, "Updating...");
    await new Promise(r => setTimeout(r, 40));
    assert.equal(calls, 1);
    assert.equal(state.backtestResults.totalGames, 1);
  });

  it("recomputes an empty cached backtest and labels zero-variance DSR", () => {
    const { AR, sandbox, state, getEl } = loadRenderersHarness({
      backtestResults: {
        totalGames: 0, bets: 0, winRatePct: 0, flatRoiPct: 0, kellyRoiPct: 0, maxDdPct: 0,
        avgClvPct: null, clvCount: 0, brier: null, logLoss: null, bssPct: null,
        sharpeRatio: null, profitFactor: null, bySport: [], equityCurve: []
      },
      scores: [{ id: "g1", source: "ESPN", completed: true, homeScore: 2, awayScore: 1 }]
    });
    sandbox.window.EspnHistoricalOdds = {
      runEspnWalkForwardBacktest: () => ({
        totalGames: 1, bets: 5, winRatePct: 60, flatRoiPct: 1, kellyRoiPct: 2, maxDdPct: 0,
        avgClvPct: null, clvCount: 0, brier: null, logLoss: null, bssPct: null,
        sharpeRatio: null, profitFactor: null, bySport: [], equityCurve: [],
        dsrMetrics: { dsr: null, sharpe: null, observations: 5, sharpeBasis: "per-bet" }
      })
    };
    AR.renderBacktestPanel();
    assert.equal(state.backtestResults.totalGames, 1);
    assert.equal(getEl("btDsr").textContent, "— (zero variance)");
  });

  it("refreshes cached state and legacy backtest results that lack FDR decisions", () => {
    const legacyShapes = [
      { datasetSource: "state.scores", datasetSignature: "legacy-signature", totalGames: 1, bets: 1, bySport: [], equityCurve: [] },
      { totalGames: 8, bets: 5, bySport: [], equityCurve: [] }
    ];
    for (const legacy of legacyShapes) {
      const { AR, sandbox, state } = loadRenderersHarness({
        scores: [{ id: "g1", source: "ESPN", completed: true, homeScore: 2, awayScore: 1 }],
        backtestResults: legacy
      });
      let calls = 0;
      sandbox.window.EspnHistoricalOdds = {
        runEspnWalkForwardBacktest: () => {
          calls++;
          return {
            datasetSource: "state.scores", datasetSignature: "new-signature",
            totalGames: 1, bets: 1, bySport: [], equityCurve: [],
            fdrControl: { method: "benjamini-hochberg", alpha: 0.05, tests: 2, roi: { isSignificant: false, qValue: 1 }, clv: { isSignificant: false, qValue: 1 } }
          };
        }
      };
      AR.renderBacktestPanel();
      assert.equal(calls, 1, "Cached backtest without FDR must recompute");
      assert.ok(state.backtestResults.fdrControl);
    }
  });

  it("marks a halted residual cap and stale backtest metrics", () => {
    const { AR, getEl } = loadRenderersHarness({
      scores: [{ id: "g1", source: "ESPN", completed: true, homeScore: 2, awayScore: 1 }],
      betLedger: [{ id: "open-1", status: "OPEN", stakeUnits: 24.95 }],
      backtestResults: {
        datasetSource: "state.scores",
        datasetSignature: "old-signature",
        dsrMetrics: { dsr: 0.37, sharpe: 0.21, observations: 24, sharpeBasis: "per-bet" },
        executionModel: { slippageHaircutPct: 0.005 }
      }
    });
    AR.renderMarketsTable([]);
    assert.equal(getEl("portfolioOpenExposure").textContent, "24.95% · 1 open · HALTED");
    assert.equal(getEl("portfolioResidualCap").textContent, "0.05% · HALTED");
    assert.equal(getEl("portfolioBacktestDsr").textContent, "37.0% · STALE");
    assert.equal(getEl("portfolioSlippage").textContent, "0.50% · STALE");
  });

  it("counts a missing ledger stake as 1u of open exposure", () => {
    const { AR, getEl } = loadRenderersHarness({
      betLedger: [{ id: "open-default", status: "OPEN" }]
    });
    AR.renderMarketsTable([]);
    assert.equal(getEl("portfolioOpenExposure").textContent, "1.00% · 1 open");
    assert.equal(getEl("portfolioResidualCap").textContent, "24.00%");
  });

  it("renders portfolio open exposure, DSR, and slippage in Markets and Ledger", () => {
    const { AR, getEl } = loadRenderersHarness({
      betLedger: [{ id: "open-1", status: "OPEN", stakeUnits: 3 }],
      backtestResults: {
        dsrMetrics: { dsr: 0.37, sharpe: 0.21, observations: 24, sharpeBasis: "per-bet" },
        executionModel: { slippageHaircutPct: 0.005 }
      }
    });
    AR.renderMarketsTable([]);
    assert.equal(getEl("portfolioOpenExposure").textContent, "3.00% · 1 open");
    assert.equal(getEl("portfolioResidualCap").textContent, "22.00%");
    assert.equal(getEl("portfolioBacktestDsr").textContent, "37.0%");
    assert.equal(getEl("portfolioSlippage").textContent, "0.50%");
    AR.renderBetLedger();
    assert.equal(getEl("ledgerOpenExposure").textContent, "3.00% · 1 open");
    assert.equal(getEl("ledgerResidualCap").textContent, "22.00%");
    assert.equal(getEl("ledgerBacktestDsr").textContent, "37.0%");
    assert.equal(getEl("ledgerSlippage").textContent, "0.50%");
  });

  it("renders Bet Ledger metrics and rows via renderBetLedger", () => {
    const { AR, state, getEl } = loadRenderersHarness();
    state.betLedger = [{
      id: "led-test-1", createdAt: "2026-12-11T12:00:00Z", type: "MARKET",
      sport: "basketball", league: "NBA", gameId: "g1", matchup: "LAL @ BOS",
      selection: "BOS ML", side: "HOME", odds: -120, modelProb: 0.58, evPct: 3.8,
      stakeUnits: 1.0, sportsbook: "DraftKings", status: "WIN", pnlUnits: 0.83, clvPct: 1.5
    }];
    AR.renderBetLedger();
    assert.equal(getEl("ledgerTotalCount").textContent, "1");
    assert.equal(getEl("ledgerRecord").textContent, "1-0-0");
    assert.ok(getEl("ledgerTableBody").innerHTML.includes("BOS ML"));
  });

  it("toggles tab-ledger visibility in app-ui-render.js and renders null ledger metrics as em-dash", () => {
    const appUiSrc = fs.readFileSync(path.join(__dirname, "..", "app-ui-render.js"), "utf8");
    assert.ok(appUiSrc.includes('"lab", "ledger", "sources"'), "app-ui-render.js must toggle tab-ledger visibility");
    const { AR, state, getEl } = loadRenderersHarness();
    state.betLedger = [{
      id: "led-null-1", createdAt: "2026-12-12T10:00:00Z", type: "PROP",
      sport: "basketball", league: "NBA", gameId: "g2", matchup: "MIA @ BOS",
      selection: "Tatum OVER 27.5 Points", side: "OVER", odds: -115, modelProb: null, evPct: null,
      stakeUnits: 1.0, sportsbook: "ESPN BET", status: "OPEN", pnlUnits: null, clvPct: null
    }];
    AR.renderBetLedger();
    assert.equal(getEl("ledgerExpectedEv").textContent, "—");
    assert.equal(getEl("ledgerAvgClv").textContent, "—");
    assert.ok(getEl("ledgerTableBody").innerHTML.includes("—"));
  });

  it("surfaces EST and MISSING MATCHUP DATA provenance badges in renderMarketsTable and loads LedgerController", () => {
    const { AR, getEl } = loadRenderersHarness();
    AR.renderMarketsTable([
      {
        id: "g-est", sport: "basketball", league: "NBA",
        away: "LAL", home: "BOS", awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics",
        gameDateTime: "Sat, Dec 12 · 7:00 PM", bookName: "ESPN BET", allOdds: [{}],
        sim: { mktTotal: 224.5 }, totalIsEstimate: true, missingModelData: false,
        mlRecProb: 0.55, effAwayMl: 110, effHomeMl: -130, effNvAway: 0.46, effNvHome: 0.54,
        effHomeSpread: -2.5, spHomeCov: 0.54, spAwayCov: 0.46,
        gameOuSide: "OVER", gameOuProb: 0.53, awayOuSide: "OVER", homeOuSide: "OVER",
        impliedAwayTot: 111.0, impliedHomeTot: 113.5, awayOuProb: 0.52, homeOuProb: 0.53,
        bestEdgePct: 2.1, bestEv: 2.5, bestKelly: 0.8
      },
      {
        id: "g-missing", sport: "basketball", league: "NBA",
        away: "TBD", home: "TBD", awayFull: "TBD", homeFull: "TBD",
        gameDateTime: "Sat, Dec 12 · 9:00 PM", bookName: "ESPN BET", allOdds: [{}],
        sim: { mktTotal: 220.0 }, totalIsEstimate: false, missingModelData: true,
        mlRecProb: 0.5, effAwayMl: null, effHomeMl: null, effNvAway: 0.5, effNvHome: 0.5,
        effHomeSpread: null, spHomeCov: 0.5, spAwayCov: 0.5,
        gameOuSide: "OVER", gameOuProb: 0.5, awayOuSide: "OVER", homeOuSide: "OVER",
        impliedAwayTot: 110.0, impliedHomeTot: 110.0, awayOuProb: 0.5, homeOuProb: 0.5,
        bestEdgePct: -99, bestEv: -99, bestKelly: 0
      }
    ]);
    const html = getEl("marketsTableBody").innerHTML;
    assert.ok(html.includes(">EST<"), "Expected EST badge for estimated total");
    assert.ok(html.includes("MISSING MATCHUP DATA"), "Expected MISSING MATCHUP DATA badge");

    const lcSandbox = { window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, JSON };
    lcSandbox.window = lcSandbox;
    vm.createContext(lcSandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "ledger-controller.js"), "utf8"), lcSandbox);
    assert.equal(typeof lcSandbox.window.LedgerController.autoGradeBetLedger, "function");
  });

  it("auto-grades PROP bets in LedgerController using playerStats.stats[mk].keyedVals", () => {
    const { QE, state } = loadRenderersHarness({
      scores: [{ id: "401755", sport: "basketball", home: "BOS", away: "MIA", homeScore: 112, awayScore: 104, completed: true, status: "Final" }],
      betLedger: [{ id: "b-prop-1", type: "PROP", gameId: "401755", sport: "basketball", player: "Jayson Tatum", market: "Points", line: 26.5, side: "OVER", odds: -110, stakeUnits: 1, status: "OPEN" }]
    });
    QE.recordPlayerStatSample({
      player: "Jayson Tatum", team: "BOS", sport: "basketball", league: "NBA",
      marketKey: "Points", value: 31, sampleKey: "401755|PTS"
    });
    const lcSandbox = { window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, JSON };
    lcSandbox.window = lcSandbox;
    vm.createContext(lcSandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "ledger-controller.js"), "utf8"), lcSandbox);
    const LC = lcSandbox.window.LedgerController;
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
    const graded = LC.autoGradeBetLedger();
    assert.equal(graded, 1);
    assert.equal(state.betLedger[0].status, "WIN");
    assert.equal(state.betLedger[0].actualValue, 31);
  });

  it("renders the Lab calibration target and scope labels and the KPI scope", () => {
    const { AR, QE, getEl, sandbox } = loadRenderersHarness();
    const CAL = sandbox.window.Calibration;
    sandbox.window.EspnHistoricalOdds = { runEspnWalkForwardBacktest: () => ({}) };
    QE.ratingStore.calibration.probCal = {
      target: "home-win-or-expected-points-share",
      evaluationScope: "out-of-sample-chronological-holdout",
      temp: 0.9,
      bias: 0.05,
      sourceLabel: "ESPN (60G · 1S)",
      brierCal: 0.21,
      eceCal: 0.04,
      fitCount: 42,
      holdoutCount: 18,
      bins: []
    };
    AR.renderLab();
    const lab = getEl("labWeightsBox").innerHTML;
    assert.ok(lab.includes("Calibration Target") && lab.includes("Home win | Soccer points share"), "Expected the Lab target label");
    assert.ok(lab.includes("Evaluation Scope") && lab.includes(CAL.getScopeLabel(CAL.EVALUATION_SCOPES.OUT_OF_SAMPLE)), "Expected the Lab scope label");
    assert.ok(lab.includes("text-emerald-300"), "Expected the out-of-sample scope highlight");

    // The KPI renderer comes from the Calibration module, not a source slice.
    CAL.renderCalibrationKpis(QE.ratingStore.calibration.probCal, { getElementById: getEl });
    const kpi = getEl("kpiEce").textContent;
    assert.ok(kpi.includes("OOS"), `Expected the KPI scope OOS, got ${kpi}`);
    assert.ok(kpi.includes("ECE 4.0%"), `Expected the KPI ECE, got ${kpi}`);
    assert.equal(getEl("kpiBrier").textContent, "0.2100");
  });

  it("shows the applied post-shrinkage calibration values in the Lab", () => {
    const { AR, QE, getEl, sandbox } = loadRenderersHarness();
    sandbox.window.EspnHistoricalOdds = { runEspnWalkForwardBacktest: () => ({}) };
    QE.ratingStore.calibration.probCal = {
      sampleCount: 40, temp: 1.4, bias: 0.1,
      evaluationScope: "out-of-sample-chronological-holdout",
      sampleGate: { passed: true },
      sourceLabel: "ESPN (40G · 1S)"
    };
    QE.ratingStore.calibration.bySport = { soccer: { sampleCount: 30, temp: 1.5, bias: 0.2, evaluationScope: "out-of-sample-chronological-holdout", sampleGate: { passed: true } } };
    const applied = QE.getActiveCalibrationParams();
    assert.equal(applied.temp, 1.2667);
    assert.equal(applied.bias, 0.0667);
    AR.renderLab();
    const lab = getEl("labWeightsBox").innerHTML;
    assert.ok(lab.includes("T=1.267 / b=+0.067"), `Expected applied shrinkage params, got ${lab}`);
    assert.ok(!lab.includes("T=1.400"), "The Lab must not show the raw pre-shrinkage temperature");
    const appliedSoccer = QE.getActiveCalibrationParams("soccer");
    const soccerBias = `${appliedSoccer.bias >= 0 ? "+" : ""}${appliedSoccer.bias.toFixed(2)}`;
    assert.ok(lab.includes(`SOC:T=${appliedSoccer.temp.toFixed(2)}/b=${soccerBias}`), "Expected the applied per-sport temperature and bias");
  });

  it("renders the Lab and KPI with old calibration data without throwing", () => {
    const { AR, QE, getEl, sandbox } = loadRenderersHarness();
    const CAL = sandbox.window.Calibration;
    sandbox.window.EspnHistoricalOdds = { runEspnWalkForwardBacktest: () => ({}) };
    QE.ratingStore.calibration.probCal = {};
    AR.renderLab();
    const lab = getEl("labWeightsBox").innerHTML;
    assert.ok(lab.includes("T=1.000") && lab.includes("b=+0.000"), "Expected finite calibration fallbacks");
    assert.ok(lab.includes("Baseline"), "Expected the baseline source and scope");

    CAL.renderCalibrationKpis({}, { getElementById: getEl });
    assert.equal(getEl("kpiBrier").textContent, "—");
    assert.equal(getEl("kpiEce").textContent, "ECE: —");

    QE.ratingStore.calibration.probCal = { sampleCount: 40, evaluationScope: "out-of-sample-chronological-holdout", sampleGate: { passed: true }, temp: -2, bias: 0.05, sourceLabel: "ESPN" };
    AR.renderLab();
    const badTempLab = getEl("labWeightsBox").innerHTML;
    assert.ok(badTempLab.includes("T=1.000") && badTempLab.includes("b=+0.033"), "Non-positive saved temp must display neutral T=1.000 with applied bias");
  });

  it("configures LedgerController with normalizePlayerStatKey and boots without ReferenceError", () => {
    const ledgerSrc = fs.readFileSync(path.join(__dirname, "..", "app-ui-ledger-tools.js"), "utf8");
    assert.ok(ledgerSrc.includes("canonicalPropMarketKey: normalizePlayerStatKey"), "Expected LedgerController to receive normalizePlayerStatKey");
    assert.ok(!/\n\s*canonicalPropMarketKey\s*,/.test(ledgerSrc), "Bare undeclared canonicalPropMarketKey must not appear in app-ui-ledger-tools.js");
  });

  it("marks WEAK lines, steam moves, quote age and quarter-line EV in the UI", () => {
    const { AR, getEl } = loadRenderersHarness();
    AR.renderMarketsTable([{
      id: "g_weak", league: "NBA", sport: "basketball", away: "LAL", home: "BOS",
      awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics",
      gameDateTime: "Fri, Dec 11 · 7:00 PM", bookName: "ESPN BET", allOdds: [{}],
      sim: { simAwayScore: 110, simHomeScore: 115, mktTotal: 225.5, modelPct: 61.2 },
      mlAwayProb: 0.39, mlHomeProb: 0.61, mlRecProb: 0.61, effAwayMl: 155, effHomeMl: -180,
      effNvAway: 0.38, effNvHome: 0.62, effHomeSpread: -3.25, spHomeCov: 0.56, spAwayCov: 0.44,
      gameOuSide: "OVER", gameOuProb: 0.54, awayOuSide: "OVER", homeOuSide: "OVER",
      impliedAwayTot: 110.5, impliedHomeTot: 115.0, awayOuProb: 0.52, homeOuProb: 0.55,
      bestEdgePct: 3.4, bestEv: 4.1, bestKelly: 1.25,
      weakEv: true, evQualityLabel: "WEAK: single book", quoteAgeMin: 45,
      consensusMeta: { synthetic: true, label: "Single-book line (no consensus)", bookCount: 1 },
      steamDetected: true, steamDirection: "HOME_STEAM", spEvMethod: "asian_quarter"
    }]);
    const mkt = getEl("marketsTableBody").innerHTML;
    assert.ok(mkt.includes("WEAK EV"), "Expected WEAK EV badge on weak matchup lines");
    assert.ok(mkt.includes("WEAK: single book"));
    assert.ok(mkt.includes("STEAM HOME"));
    assert.ok(mkt.includes("quote 45m old"));
    assert.ok(mkt.includes("¼ EV"), "Expected Asian quarter-line EV badge");
    assert.ok(mkt.includes("Single book"));
    assert.ok(!mkt.includes("Synthetic consensus (not live Pinnacle)") || mkt.includes("Single book"));
  });

  it("shows not-live-Pinnacle wording on synthetic multi-book lines and hides WEAK badges for OUT props", () => {
    const { AR, getEl } = loadRenderersHarness();
    AR.renderMarketsTable([{
      id: "g_multi", league: "NBA", sport: "basketball", away: "LAL", home: "BOS",
      awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics",
      gameDateTime: "Fri, Dec 11 · 7:00 PM", bookName: "ESPN BET", allOdds: [{}, {}],
      sim: { simAwayScore: 110, simHomeScore: 115, mktTotal: 225.5, modelPct: 61.2 },
      mlAwayProb: 0.39, mlHomeProb: 0.61, mlRecProb: 0.61, effAwayMl: 155, effHomeMl: -180,
      effNvAway: 0.38, effNvHome: 0.62, effHomeSpread: -3.5, spHomeCov: 0.56, spAwayCov: 0.44,
      gameOuSide: "OVER", gameOuProb: 0.54, awayOuSide: "OVER", homeOuSide: "OVER",
      impliedAwayTot: 110.5, impliedHomeTot: 115.0, awayOuProb: 0.52, homeOuProb: 0.55,
      bestEdgePct: 3.4, bestEv: 4.1, bestKelly: 1.25,
      weakEv: false, evQualityLabel: "OK",
      consensusMeta: { synthetic: true, label: "Synthetic sharp consensus (not live Pinnacle)", bookCount: 2, dispersionBps: 42, marketDispersionSd: 0.0042 }
    }]);
    const mkt = getEl("marketsTableBody").innerHTML;
    assert.ok(mkt.includes("Synthetic consensus (not live Pinnacle)"));
    assert.ok(mkt.includes("Dispersion 42 bps"));
    assert.ok(!mkt.includes("WEAK EV"));

    AR.renderPropsTable([{
      id: "prop_out", league: "NBA", sport: "basketball", player: "Jayson Tatum",
      matchup: "LAL @ BOS", gameDateTime: "Fri, Dec 11 · 7:00 PM", espnResolved: true,
      gamesPlayed: 22, seasonAvg: 27.4, sd: 5.1, recentVals: [29, 25, 31],
      market: "Points", line: 26.5, overOdds: -115, underOdds: -105, sportsbook: "PrizePicks",
      projection: 28.1, dist: "Normal", chosenProb: 0.58, sideLean: "OVER", confidenceLabel: "Good",
      blendedOver: 0.58, blendedUnder: 0.42, hitRate: 64, sampleLabel: "14/22 O", signal: "PASS", evPct: 4.2,
      isOut: true, evQuality: "OUT", evQualityLabel: "OUT", weakEv: true, propBookCount: 1, quoteAgeMin: 12,
      injuryBadge: { label: "OUT", cls: "bg-rose-500/20 text-rose-300", title: "Player is OUT" },
      dataSourceLabel: "PrizePicks (imported JSON)"
    }]);
    const propsHtml = getEl("propsTableBody").innerHTML;
    assert.ok(propsHtml.includes("OUT"));
    assert.ok(!propsHtml.includes("WEAK"));
  });

  it("shows prop data source, book count, quote age and WEAK EV badges", () => {
    const { AR, getEl } = loadRenderersHarness();
    AR.renderPropsTable([{
      id: "prop_weak", league: "NBA", sport: "basketball", player: "Jayson Tatum",
      matchup: "LAL @ BOS", gameDateTime: "Fri, Dec 11 · 7:00 PM", espnResolved: true,
      gamesPlayed: 22, seasonAvg: 27.4, sd: 5.1, recentVals: [29, 25, 31],
      market: "Points", line: 26.5, overOdds: -115, underOdds: -105, sportsbook: "PrizePicks",
      projection: 28.1, dist: "Normal", chosenProb: 0.58, sideLean: "OVER", confidenceLabel: "Good",
      blendedOver: 0.58, blendedUnder: 0.42, hitRate: 64, sampleLabel: "14/22 O", signal: "OVER", evPct: 4.2,
      weakEv: true, evQualityLabel: "WEAK: single book", propBookCount: 1, quoteAgeMin: 12,
      dataSourceLabel: "PrizePicks (imported JSON)", teammateUsageBoostPct: 2.9
    }]);
    const propsHtml = getEl("propsTableBody").innerHTML;
    assert.ok(propsHtml.includes("WEAK"));
    assert.ok(propsHtml.includes("WEAK: single book"));
    assert.ok(propsHtml.includes("PrizePicks (imported JSON)"));
    assert.ok(propsHtml.includes("1 book"));
    assert.ok(propsHtml.includes("quote 12m old"));
    assert.ok(propsHtml.includes("usage +2.9%"));
  });

  it("renders prop display lines, binary Yes lines, and neutral missing fields without NaN", () => {
    const { AR, getEl } = loadRenderersHarness();
    AR.renderPropsTable([
      {
        id: "prop_ms", league: "NBA", sport: "basketball", player: "James Harden",
        matchup: "SA @ CLE", gameDateTime: "Dec 16", espnResolved: true,
        gamesPlayed: 24, seasonAvg: 20.5, sd: 4.2, recentVals: [17, 18, 19, 16, 20],
        market: "Points Milestones", line: 17.5, lineDisplay: "18+", overOdds: -113, underOdds: null,
        sportsbook: "DraftKings", projection: 20.2, dist: "Normal", chosenProb: 0.62, sideLean: "OVER",
        confidenceLabel: "Good", blendedOver: 0.62, blendedUnder: 0.38, hitRate: 60, sampleLabel: "3/5 O",
        signal: "OVER", evPct: 3.1
      },
      {
        id: "prop_bin", league: "NBA", sport: "basketball", player: "James Harden",
        matchup: "SA @ CLE", gameDateTime: "Dec 16", espnResolved: false,
        gamesPlayed: 24, seasonAvg: null, sd: null, recentVals: [],
        market: "To Record a Double Double", line: 0.5, lineDisplay: "Yes", overOdds: 620, underOdds: null,
        sportsbook: "DraftKings", projection: 0.52, dist: "Normal", chosenProb: null, sideLean: "OVER",
        confidenceLabel: "", hitRate: null, sampleLabel: "", evPct: 186.6, mcOverProb: 0.4, posteriorOverProb: 0.4,
        missingModelData: true, playRec: "MISSING MODEL DATA"
      }
    ]);
    const propsHtml = getEl("propsTableBody").innerHTML;
    assert.ok(propsHtml.includes('Line: <span class="font-semibold text-white">18+</span>'));
    assert.ok(propsHtml.includes('Line: <span class="font-semibold text-white">Yes</span>'));
    assert.ok(!propsHtml.includes('Line: <span class="font-semibold text-white">17.5</span>'));
    assert.ok(propsHtml.includes("Avg —"));
    assert.ok(propsHtml.includes("MISSING MODEL DATA"));
    assert.ok(!propsHtml.includes("0.52"), "Missing model data must not display a line-prior projection");
    assert.ok(!propsHtml.includes("186.6"), "Missing model data must not display a fabricated EV");
    assert.ok(!propsHtml.includes("NaN"));
    assert.ok(!propsHtml.includes("undefined"));
  });

  it("renders BetBetter lineDisplay and avoids fabricated probabilities", () => {
    const { AR, getEl } = loadRenderersHarness({
      betBetterProps: [{
        id: "bb_plus", league: "EPL", sport: "soccer", player: "Plus Player",
        selection: "Plus Player 2+ Shots on Target", game: "ARS vs CHE",
        market: "Shots on Target", line: 1.5, lineDisplay: "2+",
        source: "BetBetter", sportsbook: "BetBetter", bbSignal: "OVER",
        bbWinProbabilityPct: null, bbFairOdds: null, fairOdds: null,
        chosenProb: null, projection: null, propKelly: null, hitRate: null
      }]
    });
    AR.renderBetBetterPage([]);
    const bbPropsHtml = getEl("betBetterPropsBody").innerHTML;
    assert.ok(bbPropsHtml.includes("Shots on Target (2+)"));
    assert.ok(!bbPropsHtml.includes("NaN"));
    assert.ok(!bbPropsHtml.includes("undefined"));
    assert.ok(bbPropsHtml.includes("— OVER"), "Missing probability must stay neutral, not 50.0%");
    assert.ok(!bbPropsHtml.includes("50.0%"), "Missing probability must not default to 50.0%");
  });

  it("dedupes BetBetter game rows and hides line-fallback projections", () => {
    const start = Date.now() + 3600000;
    const pred = {
      sportCat: "basketball", league: "NBA", away: "Los Angeles Lakers", home: "Boston Celtics",
      game: "Los Angeles Lakers @ Boston Celtics", team: "Boston Celtics", win_prob: 0.6, startTimestamp: start
    };
    const propBase = {
      league: "EPL", sport: "soccer", game: "ARS vs CHE", market: "Shots", line: 24.5, lineDisplay: "24.5",
      source: "BetBetter", sportsbook: "BetBetter", bbSignal: "OVER", bbWinProbabilityPct: 55,
      chosenProb: 0.55, missingModelData: false, signal: "OVER", sideLean: "OVER", propKelly: null, hitRate: null, evPct: null
    };
    const { AR, getEl } = loadRenderersHarness({
      betBetterPredictions: [pred, { ...pred }],
      betBetterProps: [
        { ...propBase, id: "bb_fake", player: "Fake Player", selection: "Fake Player Over 24.5 Shots", projection: 24.5, hasModelProjection: false, bbProjection: null, seasonAvg: null },
        { ...propBase, id: "bb_real", player: "Real Player", selection: "Real Player Over 24.5 Shots", projection: 27.2, hasModelProjection: true, bbProjection: 27.2, seasonAvg: 26.8 }
      ]
    });
    AR.renderBetBetterPage([]);
    const gamesHtml = getEl("betBetterPredBody").innerHTML;
    assert.equal((gamesHtml.match(/<tr/g) || []).length, 1, "Duplicate BetBetter game rows must collapse to one");
    assert.equal((getEl("bbTopProbableMoneylinesBody").innerHTML.match(/bb-game-row/g) || []).length, 1, "Top probable list must not repeat a game");
    const propsHtml = getEl("betBetterPropsBody").innerHTML;
    assert.ok(propsHtml.includes("27.20"), "Real model projection must display");
    assert.ok(!propsHtml.includes("24.50"), "Line fallback must not display as a projection");
  });

  it("ships the model card, data-limit notices and accessibility basics", () => {
    const { html } = loadRenderersHarness();
    assert.ok(html.includes('href="#mainContentCol"'), "Expected a skip link to main content");
    assert.ok(html.includes(":focus-visible"), "Expected visible keyboard focus styles");
    assert.ok(html.includes('role="log"'), "Expected terminal log landmark");
    assert.ok(html.includes('scope="col"'), "Expected table header scope attributes");
    assert.ok(html.includes('aria-modal="true"'), "Expected modal dialogs to declare aria-modal");
    assert.ok(!/tabindex="0"[A-Za-z]/.test(html), "Sortable table headers must close the opening tag before header text");
    const thOpen = (html.match(/<th\b/g) || []).length;
    const thClosed = (html.match(/<th\b[^>]*>/g) || []).length;
    assert.equal(thClosed, thOpen, "Every <th> opening tag must be well-formed");
    assert.ok(html.includes("Data limits:"), "Expected public-data limit notices");
    assert.ok(html.includes('id="btSampleWarning"'), "Expected a backtest sample warning area");
    const card = fs.readFileSync(path.join(__dirname, "..", "MODEL_CARD.md"), "utf8");
    assert.ok(card.includes("client-side analytics and paper-trading tool"));
    assert.ok(card.includes("synthetic"));
    assert.ok(card.includes("Pinnacle sharp CLV"));
    assert.ok(card.includes("not official book opening/closing lines"));
    const core = fs.readFileSync(path.join(__dirname, "..", "app-ui-events-core.js"), "utf8");
    assert.ok(core.includes("addEventListener(\"keydown\""), "Expected keyboard sort handling");
  });

  it("shows model and market spread probabilities and dashes instead of 50% placeholders", () => {
    const { AR, getEl } = loadRenderersHarness();
    const baseRow = {
      sport: "basketball", league: "NBA", away: "LAL", home: "BOS", awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics",
      gameDateTime: "Sat, Dec 12 · 7:00 PM", bookName: "ESPN BET", allOdds: [{}], sim: { mktTotal: 224.5 },
      totalIsEstimate: true, missingModelData: false,
      mlHomeProb: 0.61, mlAwayProb: 0.39, mlRecProb: 0.61, effHomeMl: -180, effAwayMl: 155, effNvHome: 0.62, effNvAway: 0.38,
      effHomeSpread: -4.5, spModelHomeCov: 0.436, spModelAwayCov: 0.564, spMarketHomeCov: null, spMarketAwayCov: null, spHomeCov: 0.436, spAwayCov: 0.564,
      gameOuSide: null, gameOuProb: null, awayOuSide: "OVER", homeOuSide: "OVER", impliedAwayTot: 110.5, impliedHomeTot: 115.0, awayOuProb: 0.52, homeOuProb: 0.55,
      bestEdgePct: 4.2, bestEv: 6.1, bestKelly: 1.2
    };
    AR.renderMarketsTable([
      { ...baseRow, id: "g_sp_model" },
      {
        id: "g_no_prob", sport: "basketball", league: "NBA", away: "TBD", home: "TBD", awayFull: "TBD", homeFull: "TBD",
        gameDateTime: "Sat, Dec 12 · 9:00 PM", bookName: "ESPN BET", allOdds: [{}], sim: { mktTotal: 220.0 },
        totalIsEstimate: false, missingModelData: true,
        mlHomeProb: 0.5, mlAwayProb: 0.5, mlRecProb: 0.5, effHomeMl: null, effAwayMl: null, effNvHome: 0.5, effNvAway: 0.5,
        effHomeSpread: null, spHomeCov: 0.5, spAwayCov: 0.5, gameOuSide: "OVER", gameOuProb: 0.5,
        awayOuSide: "OVER", homeOuSide: "OVER", impliedAwayTot: 110.0, impliedHomeTot: 110.0, awayOuProb: 0.5, homeOuProb: 0.5,
        bestEdgePct: -99, bestEv: -99, bestKelly: 0
      }
    ]);
    const html = getEl("marketsTableBody").innerHTML;
    const topSp = getEl("topProbableSpreadsBody").innerHTML;
    assert.ok(html.includes("Model 43.6%") && html.includes("Model 56.4%"), "Spread cells must show model cover probabilities without spread odds");
    assert.ok(html.includes("Mkt —"), "Missing market spread probability must show a dash");
    assert.ok(topSp.includes("Model 56.4%") && topSp.includes("Mkt —"), "Top spread card must show model and missing market values");
    assert.ok(!html.includes("50.0%"), "Missing odds/data must not render placeholder 50.0%");
    assert.ok(!html.includes("NaN") && !html.includes("undefined"));

    AR.renderMarketsTable([{ ...baseRow, id: "g_ml_model_only", effHomeMl: null, effAwayMl: null, effNvHome: null, effNvAway: null, mlHomeProb: 0.57, mlAwayProb: 0.43, mlRecProb: 0.57, spModelHomeCov: 0.58, spModelAwayCov: 0.42, spMarketHomeCov: null, spMarketAwayCov: null, spHomeCov: 0.58, spAwayCov: 0.42, gameOuProb: 0.54, awayOuProb: 0.53, homeOuProb: 0.56 }]);
    const mlHtml = getEl("marketsTableBody").innerHTML;
    assert.ok(mlHtml.includes("Model 57.0%") && mlHtml.includes("Model 43.0%"));
    assert.ok(mlHtml.includes("Mkt —"), "Missing ML market probability must show a dash");
    assert.ok(!mlHtml.includes("50.0%"), "Missing ML odds must not fall back to 50.0%");
    assert.ok(!mlHtml.includes("NaN") && !mlHtml.includes("undefined"));
  });

  it("renders BetBetter spreads with model and market values and no 50% missing hit-rate fallback", () => {
    const { AR, getEl } = loadRenderersHarness();
    AR.renderBetBetterPage([{
      id: "g_bb_sp", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics",
      gameDateTime: "Sat, Dec 12 · 7:00 PM", bookName: "ESPN BET", allOdds: [{}],
      sim: { simAwayScore: 110, simHomeScore: 115, mktTotal: 225.5 }, totalIsEstimate: true, missingModelData: false,
      awayMl: null, homeMl: null, mlHomeProb: 0.61, mlAwayProb: 0.39, mlRecProb: 0.61, mlRecTeam: "BOS", mlRecSide: "HOME", mlRecOdds: -180,
      effNvHome: null, effNvAway: null, mlNoVig: null, mlEdgePct: null, mlEv: -99, mlKelly: 0,
      effHomeSpread: -4.5, spModelHomeCov: 0.436, spModelAwayCov: 0.564, spMarketHomeCov: null, spMarketAwayCov: null, spHomeCov: 0.436, spAwayCov: 0.564,
      spRecTeam: "LAL", spRecLine: null, spRecProb: 0.564, spRecNoVig: null, spEv: -99,
      gameOuSide: null, gameOuProb: null, awayOuSide: "OVER", homeOuSide: "OVER", impliedAwayTot: 110.5, impliedHomeTot: 115.0, awayOuProb: 0.52, homeOuProb: 0.55,
      bestEdgePct: -99, bestEv: -99, bestKelly: 0
    }]);
    const html = getEl("betBetterPredBody").innerHTML;
    assert.ok(html.includes("Model 56.4%") && html.includes("Mkt —"), "BetBetter spread must show model and dash for missing market");
    assert.ok(!html.includes("50.0%"), "Missing hit rate or odds must not show 50.0%");
    assert.equal(getEl("bbKpiHitRate").textContent, "—", "Missing hit rate must be neutral, not 0% or 50%");
    assert.ok(!html.includes("NaN") && !html.includes("undefined"));
  });

  it("cleans cached BetBetter selection labels and marks locked picks", () => {
    const { AR, getEl } = loadRenderersHarness({
      betBetterProps: [{
        id: "bb_locked", league: "NHL", sport: "hockey", player: "Boone Jenner",
        selection: "Boone Jenner OVER Yes Anytime Goal Scorer", game: "DET @ WSH",
        market: "Anytime Goal Scorer", line: 0.5, lineDisplay: "Yes", bbSignal: "OVER",
        locked: true, bbWinProbabilityPct: null,
        bbVerdict: "As of Dec 17, 2026, Bet Better's model rates Boone Jenner a chance to score. Confidence: HIGH."
      }]
    });
    AR.renderBetBetterPage([]);
    const html = getEl("betBetterPropsBody").innerHTML;
    assert.ok(html.includes("Boone Jenner"));
    assert.ok(html.includes("Anytime Goal Scorer (Yes)"));
    assert.ok(!html.includes("OVER Yes"), "raw selection text must not render");
    assert.ok(html.includes("LOCKED"));
    assert.ok(!html.includes("Confidence: HIGH"), "long verdict paragraph must not render in the badge");
    assert.ok(html.includes("bb-prob-bar"));
    assert.ok(html.includes('style="width:0%"'), "missing probability bar must be empty");
    assert.ok(!html.includes("NaN") && !html.includes("undefined"));
  });

  it("renders percentage bars for BetBetter props with probabilities", () => {
    const { AR, getEl } = loadRenderersHarness({
      betBetterProps: [{
        id: "bb_prob", league: "NHL", sport: "hockey", player: "Leo Carlsson",
        selection: "Leo Carlsson — Points (1.5)", game: "VAN @ ANA", market: "Points",
        line: 1.5, lineDisplay: "1.5", bbSignal: null, bbWinProbabilityPct: 77.1,
        bbConfidence: "HIGH", sideLean: "OVER", missingModelData: true
      }]
    });
    AR.renderBetBetterPage([]);
    const html = getEl("betBetterPropsBody").innerHTML;
    assert.ok(html.includes("77.1%"));
    assert.ok(html.includes("bb-prob-bar"));
    assert.ok(html.includes('style="width:77.1%"'), "bar width must match the displayed probability");
  });

  it("fills top probable lists from linked evaluated markets when cached predictions lack probabilities", () => {
    const future = Date.now() + 3600000;
    const { AR, getEl } = loadRenderersHarness({
      betBetterPredictions: [{
        sportCat: "basketball", league: "NBA", away: "Los Angeles Lakers", home: "Boston Celtics",
        game: "Los Angeles Lakers @ Boston Celtics", gameTimeUtc: new Date(future).toISOString(),
        startTimestamp: future, home_win_prob: null
      }]
    });
    AR.renderBetBetterPage([{
      id: "g_link", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
      awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics", startTimestamp: future,
      missingModelData: false, sim: { simAwayScore: 110, simHomeScore: 115, mktTotal: 225.5 },
      mlHomeProb: 0.61, mlAwayProb: 0.39, mlRecProb: 0.49, mlRecTeam: "BOS",
      effHomeMl: -180, effAwayMl: 155, effNvHome: 0.62, effNvAway: 0.38,
      effHomeSpread: -4.5, spModelHomeCov: 0.436, spModelAwayCov: 0.564,
      spHomeCov: 0.436, spAwayCov: 0.564, spMarketHomeCov: null, spMarketAwayCov: null,
      spRecTeam: "LAL", spRecLine: null, spRecProb: 0.564
    }]);
    const mlHtml = getEl("bbTopProbableMoneylinesBody").innerHTML;
    assert.equal((mlHtml.match(/bb-game-row/g) || []).length, 1, "top moneyline list must use the linked evaluated market once");
    assert.ok(mlHtml.includes("Boston Celtics"));
    assert.ok(mlHtml.includes("Model 61.0%"));
    assert.ok(mlHtml.includes("Mkt 62.0%"));
    const spHtml = getEl("bbTopProbableSpreadsBody").innerHTML;
    assert.equal((spHtml.match(/bb-game-row/g) || []).length, 1, "top spread list must use the linked evaluated market once");
    assert.ok(spHtml.includes("Model 56.4%"));
  });

  it("shows clear empty states for top probable lists when no linked model data exists", () => {
    const { AR, getEl } = loadRenderersHarness({
      betBetterPredictions: [{
        sportCat: "basketball", league: "NBA", away: "Los Angeles Lakers", home: "Boston Celtics",
        game: "Los Angeles Lakers @ Boston Celtics", startTimestamp: Date.now() + 3600000, home_win_prob: null
      }]
    });
    AR.renderBetBetterPage([]);
    const mlHtml = getEl("bbTopProbableMoneylinesBody").innerHTML;
    const spHtml = getEl("bbTopProbableSpreadsBody").innerHTML;
    assert.ok(mlHtml.includes('data-empty-state="top-moneylines"'));
    assert.ok(mlHtml.includes("No linked model moneyline probabilities yet"));
    assert.ok(spHtml.includes('data-empty-state="top-spreads"'));
    assert.ok(spHtml.includes("No linked model spread cover probabilities yet"));
    assert.ok(!mlHtml.includes("50.0%") && !spHtml.includes("50.0%"));
  });

  it("renders Pinnacle sharp lines and draw CLV in the Lab CLV table", () => {
    const startTs = Date.UTC(2026, 11, 20, 0, 0);
    const { AR, getEl } = loadRenderersHarness({
      backtestResults: { totalGames: 1, bets: 0, bySport: [], byLeague: [], equityCurve: [] },
      scores: [{ id: "soccer-sharp", league: "EPL", sport: "soccer", awayFull: "Arsenal", homeFull: "Chelsea", startTimestamp: startTs }],
      pregameSnapshots: {
        "soccer-sharp": {
          league: "EPL", sport: "soccer", matchup: "Arsenal @ Chelsea", startTimestamp: startTs,
          openSource: "Sharp Feed", frozen: true, openTs: startTs - 3600000, closeTs: startTs + 600000,
          openAwayMl: null, openHomeMl: null, openSpread: null, openTotal: null,
          sharp: {
            provider: "Pinnacle", source: "sportsdata-worker",
            openAwayMl: 230, openHomeMl: 120, openDrawMl: 260, openSpread: -0.5, openTotal: 2.5,
            closeAwayMl: 250, closeHomeMl: 100, closeDrawMl: 280, closeSpread: -0.5, closeTotal: 2.5,
            clv: { homeClvPct: 2.34, awayClvPct: -3.12, drawClvPct: -1.11, spreadMove: 0, totalMove: 0 }
          }
        }
      }
    });
    AR.renderBacktestPanel();
    const html = getEl("espnClvRecordsBody").innerHTML;
    assert.ok(html.includes("Arsenal @ Chelsea"));
    assert.ok(html.includes("Pinnacle:"));
    assert.ok(html.includes("260"));
    assert.ok(html.includes("280"));
    assert.ok(html.includes("Pinnacle H +2.34% / A -3.12% / D -1.11%"));
    assert.ok(html.includes("CLOSE"));
  });

  it("excludes settled rows without pnlUnits from ROI and uses the 1u stake fallback consistently", () => {
    const { AR, state, getEl, sandbox } = loadRenderersHarness({
      betLedger: [
        { id: "win-null-stake", createdAt: "2026-12-11T12:00:00Z", type: "MARKET", selection: "BOS ML", stakeUnits: null, status: "WIN", pnlUnits: 0.91, clvPct: 2 },
        { id: "win-no-pnl", createdAt: "2026-12-11T13:00:00Z", type: "MARKET", selection: "LAL ML", stakeUnits: 1, status: "WIN", pnlUnits: null, clvPct: null }
      ]
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "uncertainty.js"), "utf8"), sandbox);
    AR.renderBetLedger();
    assert.equal(getEl("ledgerRecord").textContent, "2-0-0");
    assert.equal(getEl("ledgerRealizedRoi").textContent, "+91.0%");
    assert.equal(getEl("ledgerNetUnits").textContent, "+0.91u");
    assert.match(getEl("ledgerRoiBand").textContent, /n=1; 1 settled lack pnlUnits/);
    assert.match(getEl("ledgerTableBody").innerHTML, />1\.00u</);
    assert.match(getEl("riskViewSampleGate").textContent, /1 settled lack pnlUnits/);
  });

  it("grades recap model badges only from frozen pregame model probability", () => {
    const baseGame = {
      league: "NBA", sport: "basketball", away: "LAL", awayFull: "Lakers", home: "BOS", homeFull: "Celtics",
      completed: true, status: "Final", homeMl: -200, awayMl: 170, startTimestamp: 1700000000000
    };
    const { AR, state, getEl } = loadRenderersHarness({
      scores: [
        { ...baseGame, id: "with-prob", homeScore: 110, awayScore: 100 },
        { ...baseGame, id: "no-prob", homeScore: 110, awayScore: 100 },
        { ...baseGame, id: "missing-score", homeScore: null, awayScore: null }
      ],
      pregameSnapshots: { "no-prob": {} },
      marketSteamHistory: { "with-prob": { modelProbHome: 0.6 } }
    });
    AR.renderRecapAndStandingsTab();
    let html = getEl("matchRecapContainer").innerHTML;
    assert.match(html, /Model Hit/);
    assert.doesNotMatch(html, /Elo Hit|Upset/);
    assert.doesNotMatch(html, /data-game-id="missing-score"/);
    const noProbCard = html.split('data-game-id="no-prob"')[1].split("data-game-id=")[0];
    assert.doesNotMatch(noProbCard, /Model (Hit|Miss)/, "market odds and final Elo must not stand in for pregame model probability");

    state.scores = [{ ...baseGame, id: "with-prob", homeScore: 100, awayScore: 110 }];
    state.marketSteamHistory = { "with-prob": { modelProbHome: 0.6 } };
    AR.renderRecapAndStandingsTab();
    html = getEl("matchRecapContainer").innerHTML;
    assert.match(html, /Model Miss/);
  });
});
