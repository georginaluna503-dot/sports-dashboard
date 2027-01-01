"use strict";

// Offline contract tests for saved feed shapes. No network calls are made.
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const EHO = require("../espn-historical-odds.js");
const SBR = require("../sbr-odds.js");
const MD = require("../market-display.js");

const ROOT = path.join(__dirname, "..");
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, "tests", "fixtures", "feeds", name), "utf8"));

function configureEho() {
  const state = {
    scores: [], props: [], futures: [], providers: [], betBetterRankings: [], betBetterPredictions: [],
    standings: [], teamHistory: {}, leagueStats: {}, pregameSnapshots: {}, filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.25, kellyMult: 0.25, minEdge: 2 },
    dataSettings: { minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 250 }
  };
  const sandbox = {
    window: {}, document: { getElementById: () => null, querySelectorAll: () => [], createElement: () => ({ style: {} }) },
    console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, isNaN, isFinite, parseFloat, parseInt,
    setTimeout, clearTimeout
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of ["kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js", "ml-ratings.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), sandbox, { filename: f });
  }
  for (const f of ["engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js", "betting-math.js", "backtest-report.js", "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js", "quant-engine.js", "archive-analytics.js", "espn-historical-odds.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), sandbox, { filename: f });
  }
  const E = sandbox.window.EspnHistoricalOdds;
  E.configure({ getState: () => state, log: () => {} });
  return { E, state, sandbox };
}

describe("Saved feed contract tests (offline)", () => {
  it("ESPN scoreboard fixture keeps game, score, state, and quote fields", () => {
    const parsed = EHO.parseEspnScoreboard(fixture("espn-scoreboard-nba.json"), "basketball", "NBA", "nba");
    assert.equal(parsed.length, 1);
    const g = parsed[0];
    assert.equal(g.id, "401700001");
    assert.equal(g.home, "NYK");
    assert.equal(g.away, "BOS");
    assert.equal(g.homeScore, 108);
    assert.equal(g.awayScore, 112);
    assert.equal(g.completed, true);
    assert.equal(g.statusState, "post");
    assert.equal(g.sport, "basketball");
    assert.equal(g.league, "NBA");
    assert.equal(g.homeMl, -150);
    assert.equal(g.awayMl, 130);
    assert.equal(g.homeSpread, -3.5);
    assert.equal(g.overUnder, 224.5);
    assert.equal(g.homeSpreadOdds, -110);
    assert.equal(g.awaySpreadOdds, -110);
    assert.equal(g.oddsConsensus.providerCount, 1);
    assert.equal(g.oddsConsensus.bestHomeBook, "ESPN BET");
    assert.equal(g.oddsConsensus.bestExecutableHomeMl, -150);
    assert.equal(g.oddsConsensus.consensusHomeProb > g.oddsConsensus.consensusAwayProb, true);
  });

  it("ESPN Core odds fixture aggregates multi-book consensus without sharp-book claims", () => {
    const odds = fixture("espn-core-odds-nba.json");
    const agg = EHO.aggregateMultiBookProviders(odds.items);
    assert.ok(agg);
    assert.equal(agg.providerCount, 3);
    assert.ok(agg.consensusHomeProb > 0.5 && agg.consensusHomeProb < 0.75);
    assert.ok(Math.abs(agg.consensusHomeProb + agg.consensusAwayProb - 1) < 1e-9);
    assert.equal(agg.bestExecutableHomeMl, -140);
    assert.equal(agg.bestHomeBook, "DraftKings");
    assert.equal(agg.bestExecutableAwayMl, 130);
    assert.equal(agg.bestAwayBook, "ESPN BET");
    assert.ok(agg.dispersionBps > 0);

    const md = MD.summarizeGameBooks({
      id: "401700001", sport: "basketball", home: "NYK", away: "BOS",
      allOdds: odds.items.map((b) => ({
        providerName: b.provider.name,
        homeMl: b.homeTeamOdds.moneyLine, awayMl: b.awayTeamOdds.moneyLine,
        spread: b.pointSpread.home.close.line,
        homeSpreadOdds: b.homeTeamOdds.spreadOdds, awaySpreadOdds: b.awayTeamOdds.spreadOdds,
        overUnder: b.total.over.close.line, overOdds: b.total.over.close.odds, underOdds: b.total.under.close.odds
      }))
    });
    assert.equal(md.ok, true);
    assert.equal(md.bookCount, 3);
    assert.equal(md.bestMoneyline.home.book, "DraftKings");
    assert.equal(md.bestMoneyline.away.book, "ESPN BET");
    assert.equal(md.ranges.spread.range, 1);
    assert.doesNotMatch(String(md.consensusLabel), /pinnacle|sharp/i);
  });

  it("SBR lines fixture parses complete book rows with provider quote time", () => {
    const f = fixture("sbr-lines-nba.json");
    const NOW = 1_800_000_000_000;
    const rows = SBR.parseSbrBookRows(f.lines, {
      bookNames: f.books,
      optionsByMtid: { ...f.optionsByMtid, 83: { ...f.optionsByMtid["83"], ...f.optionsExtra["83"] } },
      homeName: "New York Knicks", awayName: "Boston Celtics", nowMs: NOW
    });
    assert.equal(rows.length, 2);
    const betonline = rows.find((r) => r.providerName === "BetOnline");
    assert.ok(betonline);
    assert.equal(betonline.homeMl, -150);
    assert.equal(betonline.awayMl, 130);
    assert.equal(betonline.spread, -4.5);
    assert.equal(betonline.homeSpreadOdds, -110);
    assert.equal(betonline.awaySpreadOdds, -105);
    assert.equal(betonline.overUnder, 224.5);
    assert.equal(betonline.sourceQuoteAt, NOW);
    const wh = rows.find((r) => r.bookRaw === "William Hill");
    assert.ok(wh && wh.providerName === "Caesars" && wh.homeMl === -145 && wh.awayMl === 125);
    assert.equal(wh.spread, null, "moneyline-only provider must not invent spread prices");
  });

  it("ESPN propBets fixture parses paired over/under odds, team, and quote age", async () => {
    const { E } = configureEho();
    const f = fixture("espn-prop-bets-nba.json");
    const game = { id: "g_contract", away: "SA", home: "CLE", homeFull: "Cleveland Cavaliers", startTimestamp: Date.parse("2026-12-16T23:00:00Z") };
    const cfg = { sport: "basketball", label: "NBA", league: "nba" };
    const prop = await E.parseEspnPropBetDetail(f.items[0], game, cfg, "100", "DraftKings", 0, { underItem: f.items[1] });
    assert.equal(prop.player, "James Harden");
    assert.equal(prop.team, "Cleveland Cavaliers");
    assert.equal(prop.market, "Total Points");
    assert.equal(prop.line, 17.5);
    assert.equal(prop.overOdds, -113);
    assert.equal(prop.underOdds, 102);
    assert.equal(prop.sportsbook, "DraftKings");
    assert.equal(prop.allowedWagerTypes, "under_or_over");
    assert.equal(prop.sourceQuoteAt, Date.parse("2026-12-16T03:26:00Z"));
    assert.equal(prop.quoteTs, Date.parse("2026-12-16T03:26:00Z"));
  });
});
