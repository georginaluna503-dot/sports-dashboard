"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const MD = require("../market-display.js");
const { createStubElement } = require("./app-ui-harness.js");

const ROOT = path.join(__dirname, "..");

function loadRenderHarness(stateOverrides = {}) {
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
    filters: { propBook: "ALL", propMarket: "ALL", propSignal: "ALL", propSearch: "" },
    tableSort: { markets: { col: null, dir: "desc" }, props: { col: "time", dir: "asc" } },
    pregameSnapshots: {},
    settings: { bbWeight: 0.25, kellyMult: 0.25, minEdge: 2 },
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
  for (const f of ["market-display.js", "renderer-core.js", "app-renderers-markets.js"]) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, f), "utf8"), sandbox);
  }
  const QE = { ratingStore: { playerStats: new Map() }, getPortfolioRiskPolicy: () => null };
  sandbox.window.RendererCore.configure({
    getState: () => state,
    getQE: () => QE,
    getAllEspnLeagues: () => [{ sportCat: "basketball", league: "nba", label: "NBA" }],
    getSportConfig: () => ({ basketball: { label: "Basketball" } }),
    escapeHtml: (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    fmtOdds: (o) => (o === null || o === undefined ? "—" : (Number(o) > 0 ? `+${o}` : `${o}`)),
    fmtSpread: (v) => (v === null || v === undefined ? "—" : (Number(v) > 0 ? `+${v}` : `${v}`)),
    getGameTimeMs: () => 0,
    fmtGameDateTime: () => "Dec 16 · 7:00 PM",
    parseSafeDate: () => null,
    cmpNullableNum: () => 0,
    cmpNullableOdds: () => 0,
    logTerminal: () => {},
    openOddsModalForGameId: () => {}
  });
  return { state, getEl, sandbox, AR: sandbox.window.AppRenderersMarkets };
}

describe("MarketDisplay multi-book helpers", () => {
  it("converts American odds and computes power no-vig fair odds", () => {
    assert.ok(Math.abs(MD.americanToImplied(-110) - 0.5238095) < 1e-6);
    assert.ok(Math.abs(MD.americanToImplied(150) - 0.4) < 1e-9);
    assert.equal(MD.americanToImplied(0), null);
    assert.equal(MD.americanToImplied(99), null);
    assert.equal(MD.fairOddsFromProb(0.5), 100);
    assert.equal(MD.fairOddsFromProb(0.6), -150);
    assert.equal(MD.fairOddsFromProb(0.4), 150);
    assert.equal(MD.formatAmericanOdds(130), "+130");
    assert.equal(MD.formatAmericanOdds(-140), "-140");
    assert.equal(MD.formatSpreadLine(-3.5), "-3.5");
    assert.equal(MD.formatSpreadLine(0), "PK");
    assert.equal(MD.formatPercent(0.58), "58.0%");

    const even = MD.devigTwoWay(-110, -110);
    assert.ok(even);
    assert.ok(Math.abs(even.first - 0.5) < 1e-9);
    assert.ok(Math.abs(even.second - 0.5) < 1e-9);
    const uneven = MD.devigTwoWay(-150, 130);
    assert.ok(uneven);
    assert.ok(uneven.first + uneven.second > 0.999999 && uneven.first + uneven.second < 1.000001);
    assert.ok(uneven.first > 0.5 && uneven.second < 0.5);
    const three = MD.devigMultiWay([-140, 250, 300]);
    assert.ok(three);
    assert.ok(Math.abs(three.probs.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  });

  it("extracts valid book rows, supports aliases, skips malformed rows and merges duplicate names", () => {
    const rows = MD.extractBookLines([
      null,
      undefined,
      "bad",
      [],
      {},
      { providerName: "Empty Book" },
      { providerName: "Bad Odds", homeMl: 80, awayMl: 0, spread: "n/a" },
      { providerName: "DraftKings", homeMl: -140, awayMl: 120, spread: -3.5, homeSpreadOdds: -110, overUnder: 224.5 },
      { bookName: "ESPN BET", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5 },
      {
        provider: { name: "FanDuel" },
        homeTeamOdds: { moneyLine: -145, spreadOdds: -105 },
        awayTeamOdds: { moneyLine: 125, spreadOdds: -115 },
        pointSpread: { home: { close: { line: -4, odds: "-105" } } },
        total: { over: { close: { line: 225.5, odds: -110 } }, under: { close: { line: 225.5, odds: -110 } } }
      },
      { providerName: "DraftKings", overUnder: 224.5 }
    ]);
    assert.deepEqual(rows.map(r => r.name), ["DraftKings", "ESPN BET", "FanDuel"]);
    const dk = rows[0];
    assert.equal(dk.homeMl, -140);
    assert.equal(dk.awayMl, 120);
    assert.equal(dk.spread, -3.5);
    assert.equal(dk.overUnder, 224.5);
    assert.equal(dk.awaySpreadOdds, null);
    assert.equal(dk.sourceLabel, "DraftKings (public feed)");
    const fd = rows[2];
    assert.equal(fd.homeMl, -145);
    assert.equal(fd.spread, -4);
    assert.equal(fd.homeSpreadOdds, -105);
    assert.equal(fd.awaySpreadOdds, -115);
    assert.equal(fd.overOdds, -110);
    assert.equal(fd.underOdds, -110);
  });

  it("summarizes multi-book game lines, ranges, fair odds, dispersion and consensus labels", () => {
    const game = {
      id: "g1",
      sport: "basketball",
      home: "BOS",
      away: "LAL",
      allOdds: [
        { providerId: "41", providerName: "DraftKings", homeMl: -140, awayMl: 120, spread: -3.5, homeSpreadOdds: -110, awaySpreadOdds: -110, overUnder: 224.5, overOdds: -110, underOdds: -110, sourceQuoteAt: 1000 },
        { providerId: "58", providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5, homeSpreadOdds: -105, awaySpreadOdds: -115, overUnder: 225.5, overOdds: -105, underOdds: -115, sourceQuoteAt: 1000 },
        { providerId: "88", providerName: "FanDuel", homeMl: -145, awayMl: 125, spread: -4, homeSpreadOdds: -108, awaySpreadOdds: -112, overUnder: 225.5, overOdds: -112, underOdds: -108, sourceQuoteAt: 1000 }
      ]
    };
    const s = MD.summarizeGameBooks(game);
    assert.equal(s.ok, true);
    assert.equal(s.bookCount, 3);
    assert.equal(s.validBookCount, 3);
    assert.deepEqual(s.sourceBooks, ["DraftKings", "ESPN BET", "FanDuel"]);
    assert.equal(s.bestMoneyline.home.odds, -140);
    assert.equal(s.bestMoneyline.home.book, "DraftKings");
    assert.equal(s.bestMoneyline.away.odds, 130);
    assert.equal(s.bestMoneyline.away.book, "ESPN BET");
    assert.equal(s.worstLines.homeMl.odds, -150);
    assert.equal(s.worstLines.awayMl.odds, 120);
    assert.ok(s.bestMoneyline.home.fairProb > 0.5 && s.bestMoneyline.home.fairProb < 0.7);
    assert.ok(s.bestMoneyline.away.fairProb > 0.3 && s.bestMoneyline.away.fairProb < 0.5);
    assert.ok(Math.abs(s.bestMoneyline.home.fairProb + s.bestMoneyline.away.fairProb - 1) < 1e-9);
    assert.equal(s.bestMoneyline.home.fairOdds, MD.fairOddsFromProb(s.bestMoneyline.home.fairProb));
    assert.equal(s.fairSource, "de-vig");

    assert.equal(s.bestSpread.home.line, -3.5);
    assert.equal(s.bestSpread.home.book, "DraftKings");
    assert.equal(s.bestSpread.away.line, 4.5);
    assert.equal(s.bestSpread.away.book, "ESPN BET");
    assert.equal(s.ranges.spread.min, -4.5);
    assert.equal(s.ranges.spread.max, -3.5);
    assert.equal(s.ranges.spread.range, 1);
    assert.equal(s.bestTotal.over.line, 224.5);
    assert.equal(s.bestTotal.over.book, "DraftKings");
    assert.equal(s.bestTotal.under.line, 225.5);
    assert.equal(s.bestTotal.under.book, "FanDuel");
    assert.equal(s.bestTotal.under.odds, -108);
    assert.equal(s.ranges.total.range, 1);
    assert.ok(s.bestTotal.fairOverOdds !== null && s.bestTotal.fairUnderOdds !== null);
    assert.ok(s.dispersionBps > 0);
    assert.equal(s.priceSpread.spreadLineRange, 1);
    assert.equal(s.priceSpread.totalLineRange, 1);
    assert.ok(s.priceSpread.moneylineImpliedRangePct > 0);
    assert.equal(s.consensusLabel, "Multi-book consensus (public quotes)");
    const formatted = MD.formatMarketBookSummary(s);
    assert.ok(formatted);
    assert.match(formatted, /Best Home ML -140/);
    assert.match(formatted, /DraftKings/);
    assert.match(formatted, /fair/);
    assert.match(formatted, /3 books/);
    assert.ok(!/sharp|pinnacle/i.test(formatted), "Formatted summary must not claim sharp/Pinnacle consensus");
    assert.ok(!/sharp|pinnacle/i.test(JSON.stringify({ label: s.consensusLabel, text: formatted })));
  });

  it("uses evaluated consensus metadata for fair odds, dispersion and best executable prices", () => {
    const game = {
      id: "g2",
      allOdds: [
        { providerName: "DraftKings", homeMl: -140, awayMl: 120, spread: -3.5, overUnder: 224.5 },
        { providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5, overUnder: 225.5 }
      ]
    };
    const evaluatedRow = {
      consensusMeta: {
        verifiedObserved: true,
        synthetic: false,
        source: "observed_multi_book_consensus",
        shortLabel: "Observed consensus",
        bookCount: 2,
        consensusHomeProb: 0.58,
        consensusAwayProb: 0.42,
        dispersionBps: 42,
        bestExecutableHomeMl: -140,
        bestExecutableAwayMl: 130,
        bestHomeBook: "DraftKings",
        bestAwayBook: "ESPN BET"
      }
    };
    const s = MD.summarizeGameBooks(game, evaluatedRow);
    assert.equal(s.consensusLabel, "Observed multi-book consensus");
    assert.equal(s.verifiedObserved, true);
    assert.equal(s.dispersionBps, 42);
    assert.equal(s.fairSource, "consensus");
    assert.equal(s.bestMoneyline.home.fairProb, 0.58);
    assert.equal(s.bestMoneyline.home.fairOdds, -138);
    assert.equal(s.bestMoneyline.home.book, "DraftKings");
    assert.equal(s.bestMoneyline.away.fairProb, 0.42);
    assert.equal(s.bestMoneyline.away.book, "ESPN BET");

    // A synthetic legacy label must not be repeated as a sharp/Pinnacle claim.
    const synthetic = MD.summarizeGameBooks(game, {
      consensusMeta: {
        synthetic: true,
        bookCount: 2,
        label: "Synthetic sharp consensus (not live Pinnacle)",
        dispersionBps: 12
      }
    });
    assert.equal(synthetic.consensusLabel, "Multi-book consensus (public quotes)");
    assert.equal(synthetic.synthetic, true);
    const synthText = MD.formatMarketBookSummary(synthetic);
    assert.ok(!/sharp|pinnacle/i.test(String(synthText)));
  });

  it("handles single-book and malformed/all-invalid quote lists honestly", () => {
    const single = MD.summarizeGameBooks({
      id: "g3",
      allOdds: [{ providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5, overUnder: 224.5 }]
    });
    assert.equal(single.ok, true);
    assert.equal(single.bookCount, 1);
    assert.equal(single.consensusLabel, "Single book");
    assert.ok(single.bestMoneyline.home.fairOdds !== null);
    assert.equal(single.dispersionBps, 0);
    const singleText = MD.formatMarketBookSummary(single);
    assert.match(singleText, /1 book/);
    assert.ok(!/sharp|pinnacle/i.test(singleText));

    const malformed = MD.summarizeGameBooks({
      id: "g4",
      allOdds: [null, {}, { providerName: "Bad", homeMl: 42, awayMl: 12 }, { book: "NoPrices" }]
    });
    assert.equal(malformed.ok, false);
    assert.equal(malformed.bookCount, 0);
    assert.equal(malformed.validBookCount, 0);
    assert.equal(malformed.consensusLabel, null);
    assert.equal(MD.formatMarketBookSummary(malformed), null);
    assert.equal(MD.formatMarketBookSummary(null), null);
    assert.equal(MD.formatMarketBookSummary(MD.summarizeGameBooks({ allOdds: [] })), null);
  });

  it("groups player props across books with source labels, best lines and fair odds", () => {
    const prop = {
      id: "prop-1", player: "Jayson Tatum", market: "Points", sideLean: "OVER",
      gameId: "g-1", matchup: "LAL @ BOS", sportsbook: "DraftKings", dataSourceLabel: "DraftKings (public feed)"
    };
    const allProps = [
      { ...prop, sportsbook: "DraftKings", line: 27.5, overOdds: -115, underOdds: -105, dataSourceLabel: "DraftKings (public feed)" },
      { ...prop, id: "prop-2", sportsbook: "ESPN BET", line: 27.5, overOdds: -110, underOdds: -110, dataSourceLabel: "ESPN BET (public feed)" },
      { ...prop, id: "prop-3", sportsbook: "PrizePicks", line: 28.5, overOdds: null, underOdds: null, dataSourceLabel: "PrizePicks (imported JSON)" },
      { ...prop, id: "prop-4", sportsbook: "BetBetter", line: 26.5, overOdds: -105, underOdds: -115, dataSourceLabel: "BetBetter (imported JSON)" },
      { ...prop, id: "prop-other-player", player: "Jaylen Brown", sportsbook: "DraftKings", line: 23.5, overOdds: -110, underOdds: -110 },
      { ...prop, id: "prop-other-market", market: "Rebounds", sportsbook: "DraftKings", line: 27.5, overOdds: -110, underOdds: -110 },
      { ...prop, id: "prop-other-game", gameId: "g-2", sportsbook: "DraftKings", line: 20.5, overOdds: -110, underOdds: -110 },
      null,
      {},
      { ...prop, id: "prop-empty", sportsbook: "EmptyBook", line: null, overOdds: null, underOdds: null }
    ];
    const s = MD.summarizePropBooks(prop, allProps);
    assert.equal(s.ok, true);
    assert.equal(s.bookCount, 4);
    assert.deepEqual(s.books.map(b => b.book), ["DraftKings", "ESPN BET", "PrizePicks", "BetBetter"]);
    assert.deepEqual(s.sources, [
      "DraftKings (public feed)",
      "ESPN BET (public feed)",
      "PrizePicks (imported JSON)",
      "BetBetter (imported JSON)"
    ]);
    assert.equal(s.bestOver.line, 26.5);
    assert.equal(s.bestOver.book, "BetBetter");
    assert.equal(s.bestOver.odds, -105);
    assert.equal(s.bestUnder.line, 28.5);
    assert.equal(s.bestUnder.book, "PrizePicks");
    assert.equal(s.bestUnder.odds, null);
    assert.equal(s.best.side, "OVER");
    assert.equal(s.best.book, "BetBetter");
    assert.equal(s.ranges.line.min, 26.5);
    assert.equal(s.ranges.line.max, 28.5);
    assert.equal(s.ranges.line.range, 2);
    assert.equal(s.priceSpread.lineRange, 2);
    assert.ok(s.fairOverOdds !== null && s.fairUnderOdds !== null);
    assert.ok(Math.abs(s.fairOverProb + s.fairUnderProb - 1) < 1e-9);
    assert.equal(s.fairBook, "DraftKings");
    assert.ok(!/sharp|pinnacle/i.test(String(s.consensusLabel)));

    const under = MD.summarizePropBooks({ ...prop, sideLean: "UNDER" }, allProps);
    assert.equal(under.best.side, "UNDER");
    assert.equal(under.best.line, 28.5);
    assert.equal(under.best.book, "PrizePicks");

    const formatted = MD.formatPropBookSummary(s);
    assert.match(formatted, /Best OVER 26\.5 \(-105\) at BetBetter/);
    assert.match(formatted, /Fair O\/U/);
    assert.match(formatted, /Line range 26\.5 to 28\.5/);
    assert.match(formatted, /4 books/);
    assert.match(formatted, /Sources: /);
    assert.match(formatted, /PrizePicks \(imported JSON\)/);
    assert.ok(!/sharp|pinnacle/i.test(formatted));

    assert.equal(MD.formatPropBookSummary(null), null);
    assert.equal(MD.formatPropBookSummary(MD.summarizePropBooks(null, [])), null);
    assert.equal(MD.summarizePropBooks(prop, []).bookCount, 0);
  });

  it("renders the multi-book summary and prop book sources in market and prop rows", () => {
    const { AR, getEl, state } = loadRenderHarness();
    const row = {
      id: "g-render-1", league: "NBA", sport: "basketball", away: "LAL", home: "BOS",
      awayFull: "Los Angeles Lakers", homeFull: "Boston Celtics",
      gameDateTime: "Dec 16 · 7:00 PM", bookName: "DraftKings",
      allOdds: [
        { providerName: "DraftKings", homeMl: -140, awayMl: 120, spread: -3.5, homeSpreadOdds: -110, overUnder: 224.5, sourceQuoteAt: 1000 },
        { providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5, awaySpreadOdds: -115, overUnder: 225.5, sourceQuoteAt: 1000 }
      ],
      sim: { simAwayScore: 110, simHomeScore: 115, mktTotal: 224.5 },
      mlAwayProb: 0.42, mlHomeProb: 0.58, mlRecProb: 0.58, effAwayMl: 120, effHomeMl: -140,
      effNvAway: 0.42, effNvHome: 0.58, effHomeSpread: -3.5, spHomeCov: 0.56, spAwayCov: 0.44,
      gameOuSide: "OVER", gameOuProb: 0.54, awayOuSide: "OVER", homeOuSide: "OVER",
      impliedAwayTot: 110.5, impliedHomeTot: 115.0, awayOuProb: 0.52, homeOuProb: 0.55,
      bestEdgePct: 3.4, bestEv: 4.1, bestKelly: 1.25, weakEv: false, evQualityLabel: "OK",
      consensusMeta: { synthetic: true, label: "Synthetic consensus (not live Pinnacle)", shortLabel: "Synthetic consensus (not live Pinnacle)", bookCount: 2, dispersionBps: 18 }
    };
    AR.renderMarketsTable([row]);
    const html = getEl("marketsTableBody").innerHTML;
    assert.ok(html.includes('data-book-summary="1"'), "market row must include multi-book summary");
    assert.match(html, /Best BOS ML/);
    assert.match(html, /DraftKings/);
    assert.match(html, /fair /);
    assert.match(html, /ML price range/);
    assert.match(html, /2 books/);
    assert.match(html, /Multi-book consensus \(public quotes\)/);
    // Existing hooks and legacy warning labels remain intact.
    assert.ok(html.includes("market-row"));
    assert.ok(html.includes('data-log-market-id="g-render-1"'));
    assert.ok(html.includes("Synthetic consensus (not live Pinnacle)"));
    const summaryPart = html.split('data-book-summary="1"')[1].split("</div>")[0];
    assert.ok(!/sharp|pinnacle/i.test(summaryPart), "new summary line must not claim sharp/Pinnacle consensus");

    const prop = {
      id: "prop-render-1", league: "NBA", sport: "basketball", player: "Jayson Tatum",
      matchup: "LAL @ BOS", gameId: "g-render-1", gameDateTime: "Dec 16 · 7:00 PM",
      espnResolved: true, gamesPlayed: 22, seasonAvg: 27.4, sd: 5.1, recentVals: [29, 25, 31],
      market: "Points", line: 27.5, overOdds: -115, underOdds: -105, sportsbook: "DraftKings",
      dataSourceLabel: "DraftKings (public feed)", projection: 28.1, dist: "Normal",
      chosenProb: 0.58, sideLean: "OVER", confidenceLabel: "Good", blendedOver: 0.58, blendedUnder: 0.42,
      hitRate: 64, sampleLabel: "14/22 O", signal: "OVER", evPct: 4.2, bestBook: "BetBetter",
      bestBookOdds: -105, lineShopDeltaCents: 4.5, propBookCount: 2, quoteAgeMin: 2, weakEv: false
    };
    state.props = [
      prop,
      { ...prop, id: "prop-render-2", sportsbook: "BetBetter", line: 26.5, overOdds: -105, underOdds: -115, dataSourceLabel: "BetBetter (imported JSON)" }
    ];
    AR.renderPropsTable([prop]);
    const propsHtml = getEl("propsTableBody").innerHTML;
    assert.ok(propsHtml.includes('data-prop-books="1"'), "prop row must include cross-book summary");
    // Best OVER/UNDER match the row's exact line (27.5), never another line's price.
    assert.match(propsHtml, /Best OVER 27\.5 \(-115\) · DraftKings/);
    assert.match(propsHtml, /Fair O\/U/);
    assert.match(propsHtml, /1 book/);
    assert.ok(!/Best OVER 26\.5/.test(propsHtml), "must not reuse a different line's best OVER price");
    assert.ok(propsHtml.includes("DraftKings (public feed)"), "existing data source label must remain");
    assert.ok(!propsHtml.includes("ESPN BET (public feed)"), "DraftKings row must not append ESPN BET provenance");
    assert.ok(propsHtml.includes('data-log-prop-id="prop-render-1"'));
  });
});
