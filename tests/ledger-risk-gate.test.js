"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const Gate = require("../ledger-risk-gate.js");
const root = path.join(__dirname, "..");
const NOW = 1_800_000_000_000;

function marketEntry(overrides = {}) {
  return {
    type: "MARKET",
    sport: "basketball",
    league: "NBA",
    gameId: "g1",
    eventId: "g1",
    matchup: "LAL @ BOS",
    selection: "LAL ML",
    side: "AWAY",
    odds: 165,
    modelProb: 0.42,
    evPct: 6.1,
    stakeUnits: 2,
    sportsbook: "DraftKings",
    status: "OPEN",
    quote: { providerTimestamp: NOW - 30000, capturedAt: NOW - 5000, synchronizedPair: true },
    ...overrides
  };
}

function propEntry(overrides = {}) {
  return {
    type: "PROP",
    sport: "basketball",
    league: "NBA",
    gameId: "g-prop",
    player: "Jayson Tatum",
    market: "Points",
    line: 27.5,
    side: "OVER",
    odds: -110,
    modelProb: 0.58,
    evPct: 4.2,
    stakeUnits: 2,
    sportsbook: "PrizePicks",
    status: "OPEN",
    sourceQuoteAt: NOW - 30000,
    ...overrides
  };
}

function evaluate(entry, ledger = [], options = {}) {
  return Gate.evaluateLedgerEntryRisk(entry, ledger, { nowMs: NOW, ...options });
}

function openRow(overrides = {}) {
  return { id: "open-1", status: "OPEN", stakeUnits: 1, sport: "basketball", league: "NBA", gameId: "g-open", sportsbook: "DraftKings", ...overrides };
}

describe("LedgerRiskGate pure policy", () => {
  it("allows a valid market or prop entry with fresh verified timestamps", () => {
    const market = evaluate(marketEntry());
    assert.equal(market.allowed, true);
    assert.equal(market.blocked, false);
    assert.equal(market.hardBlocks.length, 0);
    assert.equal(market.advisoryWarnings.length, 0);
    assert.equal(market.riskWarnings.length, 0);
    assert.equal(market.metrics.quoteTimestampMs, NOW - 30000);
    assert.equal(market.metrics.quoteAgeMs, 30000);
    assert.equal(Gate.formatRiskGateReason(market), "Risk checks passed.");

    const prop = evaluate(propEntry());
    assert.equal(prop.allowed, true);
    assert.equal(prop.blocked, false);
  });

  it("hard-blocks missing model data even when override is requested", () => {
    for (const entry of [
      marketEntry({ missingModelData: true }),
      marketEntry({ modelProb: null }),
      marketEntry({ modelProb: 1.2 }),
      propEntry({ missingModelData: true }),
      propEntry({ modelProb: null })
    ]) {
      const res = evaluate(entry, [], { allowOverride: true });
      assert.equal(res.allowed, false);
      assert.equal(res.hardBlocked, true);
      assert.equal(res.overridden, false);
      assert.ok(res.hardBlocks.some((r) => r.code === "missing-model-data"));
      assert.match(Gate.formatRiskGateReason(res), /^Blocked: .*model/i);
    }
  });

  it("hard-blocks invalid odds, invalid or zero stakes, and non-positive prop edges", () => {
    for (const odds of [null, 0, 50, -99, "", true]) {
      const res = evaluate(marketEntry({ odds }), [], { allowOverride: true });
      assert.equal(res.allowed, false);
      assert.ok(res.hardBlocks.some((r) => r.code === "invalid-odds"));
    }
    for (const stakeUnits of [0, -1, null, NaN, ""]) {
      const res = evaluate(marketEntry({ stakeUnits }), [], { allowOverride: true });
      assert.equal(res.allowed, false);
      assert.ok(res.hardBlocks.some((r) => r.code === "invalid-stake"));
    }
    for (const evPct of [0, -2, null, NaN]) {
      const res = evaluate(propEntry({ evPct }), [], { allowOverride: true });
      assert.equal(res.allowed, false);
      assert.ok(res.hardBlocks.some((r) => r.code === "non-positive-edge"));
    }
  });

  it("hard-blocks stale, future, missing, and unverified provider timestamps without using capture time", () => {
    const stale = evaluate(marketEntry({ quote: { providerTimestamp: NOW - 120001, capturedAt: NOW - 1000 } }), [], { allowOverride: true });
    assert.equal(stale.allowed, false);
    assert.ok(stale.hardBlocks.some((r) => r.code === "stale-quote"));
    assert.match(Gate.formatRiskGateReason(stale), /stale/i);

    const boundary = evaluate(marketEntry({ quote: { providerTimestamp: NOW - 120000, capturedAt: NOW - 1000 } }));
    assert.equal(boundary.allowed, true, "exactly 120s old is still within the quote window");

    const future = evaluate(propEntry({ sourceQuoteAt: NOW + 60000 }), [], { allowOverride: true });
    assert.equal(future.allowed, false);
    assert.ok(future.hardBlocks.some((r) => r.code === "future-quote"));

    const missingMarket = evaluate(marketEntry({
      quote: { providerTimestamp: null, capturedAt: NOW - 1000 },
      sourceQuoteAt: NOW - 1000
    }), [], { allowOverride: true });
    assert.equal(missingMarket.allowed, false);
    assert.ok(missingMarket.hardBlocks.some((r) => r.code === "missing-provider-timestamp"), "capture/source fallback must not replace quote.providerTimestamp");

    const missingProp = evaluate(propEntry({ sourceQuoteAt: null }), [], { allowOverride: true });
    assert.equal(missingProp.allowed, false);
    assert.ok(missingProp.hardBlocks.some((r) => r.code === "missing-provider-timestamp"));

    const unverified = evaluate(propEntry({ quote: { providerTimestamp: NOW - 1000, providerTimeVerified: false }, sourceQuoteAt: NOW - 1000 }), [], { allowOverride: true });
    assert.equal(unverified.allowed, false);
    assert.ok(unverified.hardBlocks.some((r) => r.code === "unverified-provider-timestamp"));
  });

  it("hard-blocks gross exposure halt and projected gross-cap breaches, ignoring settled rows", () => {
    const haltLedger = Array.from({ length: 10 }, (_, i) => openRow({ id: `o-${i}`, gameId: `g-open-${i}`, league: `L${i}`, stakeUnits: 2.495 }));
    const halted = evaluate(marketEntry({ stakeUnits: 0.5 }), haltLedger, { allowOverride: true });
    assert.equal(halted.allowed, false);
    assert.ok(halted.hardBlocks.some((r) => r.code === "gross-exposure-halt"));
    assert.ok(Math.abs(halted.metrics.openExposurePct - 24.95) < 1e-6);
    assert.ok(halted.metrics.residualPct <= 0.1 + 1e-9);

    const capLedger = [openRow({ id: "o1", stakeUnits: 24, gameId: "g-other", league: "NFL", sportsbook: "OtherBook" })];
    const capped = evaluate(marketEntry({ stakeUnits: 2 }), capLedger, { allowOverride: true });
    assert.equal(capped.allowed, false);
    assert.ok(capped.hardBlocks.some((r) => r.code === "gross-exposure-cap"));
    assert.equal(capped.overridden, false);

    const fine = evaluate(marketEntry({ stakeUnits: 0.5 }), capLedger);
    assert.equal(fine.allowed, true);
    assert.ok(Math.abs(fine.metrics.openExposurePct - 24) < 1e-6);
    assert.ok(Math.abs(fine.metrics.projectedOpenExposurePct - 24.5) < 1e-6);

    const settled = Array.from({ length: 10 }, (_, i) => ({ id: `s-${i}`, status: i % 2 ? "WIN" : "LOSS", stakeUnits: 20, pnlUnits: 0 }));
    const ignoresSettled = evaluate(marketEntry({ stakeUnits: 1 }), settled);
    assert.equal(ignoresSettled.allowed, true);
    assert.equal(ignoresSettled.metrics.openExposurePct, 0);
  });

  it("normalizes open exposure across stakeFraction, portfolioKellyPct, stakeUnits, and missing stake", () => {
    const ledger = [
      { id: "frac", status: "OPEN", stakeFraction: 0.05, gameId: "a" },
      { id: "pct", status: "OPEN", portfolioKellyPct: 4, gameId: "b" },
      { id: "units", status: "OPEN", stakeUnits: 3, gameId: "c" },
      { id: "missing", status: "OPEN", gameId: "d" },
      { id: "zero", status: "OPEN", stakeUnits: 0, gameId: "e" }
    ];
    const res = evaluate(marketEntry({ stakeUnits: 1, gameId: "fresh" }), ledger);
    assert.equal(res.allowed, true);
    assert.ok(Math.abs(res.metrics.openExposurePct - 13) < 1e-6, `expected 5+4+3+1=13, got ${res.metrics.openExposurePct}`);
  });

  it("hard-blocks drawdown HALT and requires explicit override for CAUTION/REDUCE", () => {
    const halt = evaluate(marketEntry(), [{ id: "l1", status: "LOSS", pnlUnits: -20, stakeUnits: 20 }], { allowOverride: true });
    assert.equal(halt.allowed, false);
    assert.ok(halt.hardBlocks.some((r) => r.code === "drawdown-halt"));
    assert.equal(halt.metrics.currentDrawdownPct, 20);

    const reduce = evaluate(marketEntry(), [{ id: "l1", status: "LOSS", pnlUnits: -10, stakeUnits: 10 }]);
    assert.equal(reduce.allowed, false);
    assert.equal(reduce.hardBlocked, false);
    assert.equal(reduce.requiresOverride, true);
    assert.equal(reduce.throttleMultiplier, 0.5);
    assert.ok(reduce.advisoryWarnings.some((r) => r.code === "drawdown-reduce"));
    assert.match(Gate.formatRiskGateReason(reduce), /^Blocked — explicit override required: .*REDUCE/);
    const reduceOverride = evaluate(marketEntry(), [{ id: "l1", status: "LOSS", pnlUnits: -10, stakeUnits: 10 }], { allowOverride: true });
    assert.equal(reduceOverride.allowed, true);
    assert.equal(reduceOverride.overridden, true);
    assert.equal(reduceOverride.throttleMultiplier, 0.5);
    assert.ok(reduceOverride.riskWarnings.some((w) => /REDUCE/.test(w)));

    const caution = evaluate(marketEntry(), [{ id: "l1", status: "LOSS", pnlUnits: -5, stakeUnits: 5 }]);
    assert.equal(caution.allowed, false);
    assert.equal(caution.throttleMultiplier, 0.75);
    assert.ok(caution.advisoryWarnings.some((r) => r.code === "drawdown-caution"));
    assert.equal(evaluate(marketEntry()).throttleMultiplier, 1);
    assert.equal(halt.throttleMultiplier, 0);

    // Drawdown is from the running peak, not just net profit from 100.
    const peakDrawdown = evaluate(marketEntry(), [
      { id: "w", status: "WIN", pnlUnits: 10, stakeUnits: 5 },
      { id: "l", status: "LOSS", pnlUnits: -15, stakeUnits: 5 }
    ]);
    assert.ok(Math.abs(peakDrawdown.metrics.currentDrawdownPct - (15 / 110) * 100) < 1e-3);
    assert.ok(peakDrawdown.advisoryWarnings.some((r) => r.code === "drawdown-reduce"));
  });

  it("requires explicit override for single-bet, same-game, league, and book advisory caps", () => {
    const single = evaluate(marketEntry({ stakeUnits: 3.5 }), []);
    assert.equal(single.allowed, false);
    assert.equal(single.requiresOverride, true);
    assert.equal(single.hardBlocked, false);
    assert.ok(single.advisoryWarnings.some((r) => r.code === "single-bet-cap"));
    const singleOverride = evaluate(marketEntry({ stakeUnits: 3.5 }), [], { allowOverride: true });
    assert.equal(singleOverride.allowed, true);
    assert.equal(singleOverride.overridden, true);
    assert.equal(singleOverride.overrideUsed, true);
    assert.ok(singleOverride.riskWarnings.length >= 1);
    assert.match(Gate.formatRiskGateReason(singleOverride), /^Override used: /);

    const sameGame = evaluate(marketEntry({ gameId: "g1", league: "NBA", sportsbook: "BookA", stakeUnits: 2 }), [openRow({ gameId: "g1", league: "NBA", sportsbook: "BookA", stakeUnits: 4 })]);
    assert.equal(sameGame.allowed, false);
    assert.ok(sameGame.advisoryWarnings.some((r) => r.code === "same-game-cap"));
    assert.ok(!sameGame.advisoryWarnings.some((r) => r.code === "single-bet-cap"));

    const league = evaluate(
      marketEntry({ gameId: "g-new", league: "NBA", sportsbook: "BookB", stakeUnits: 2 }),
      [
        openRow({ gameId: "g-a", league: "NBA", sportsbook: "BookA", stakeUnits: 4.5 }),
        openRow({ gameId: "g-b", league: "NBA", sportsbook: "BookA", stakeUnits: 4.5 })
      ]
    );
    assert.equal(league.allowed, false);
    assert.ok(league.advisoryWarnings.some((r) => r.code === "league-cap"));
    assert.ok(!league.advisoryWarnings.some((r) => r.code === "book-cap"), "different book must not trigger book cap");

    const book = evaluate(
      marketEntry({ gameId: "g-new", league: "NFL", sportsbook: "BookA", stakeUnits: 2 }),
      [
        openRow({ gameId: "g-a", league: "NBA", sportsbook: "BookA", stakeUnits: 5 }),
        openRow({ gameId: "g-b", league: "NFL", sportsbook: "BookA", stakeUnits: 5 }),
        openRow({ gameId: "g-c", league: "MLB", sportsbook: "BookA", stakeUnits: 4 })
      ]
    );
    assert.equal(book.allowed, false);
    assert.ok(book.advisoryWarnings.some((r) => r.code === "book-cap"));
    const bookOverride = evaluate(
      marketEntry({ gameId: "g-new", league: "NFL", sportsbook: "BookA", stakeUnits: 2 }),
      [
        openRow({ gameId: "g-a", league: "NBA", sportsbook: "BookA", stakeUnits: 5 }),
        openRow({ gameId: "g-b", league: "NFL", sportsbook: "BookA", stakeUnits: 5 }),
        openRow({ gameId: "g-c", league: "MLB", sportsbook: "BookA", stakeUnits: 4 })
      ],
      { allowOverride: true }
    );
    assert.equal(bookOverride.allowed, true);
    assert.equal(bookOverride.overridden, true);
  });

  it("only honors strict boolean allowOverride and never overrides hard blocks", () => {
    const entry = marketEntry({ stakeUnits: 4 });
    assert.equal(evaluate(entry, [], { allowOverride: 1 }).allowed, false);
    assert.equal(evaluate(entry, [], { allowOverride: "true" }).allowed, false);
    assert.equal(evaluate(entry, [], { allowOverride: true }).allowed, true);

    const hardEntry = marketEntry({ stakeUnits: 4, quote: { providerTimestamp: null } });
    const hard = evaluate(hardEntry, [], { allowOverride: true });
    assert.equal(hard.allowed, false);
    assert.equal(hard.hardBlocked, true);
    assert.equal(hard.overridden, false);
    assert.equal(hard.riskWarnings.length, 0);
    assert.match(Gate.formatRiskGateReason(hard), /^Blocked: /);
  });

  it("uses policy thresholds when provided", () => {
    const policy = {
      maxGrossExposure: 0.30,
      haltResidualThreshold: 0.001,
      advisoryCaps: { singleBet: 0.04, sameGame: 0.06, league: 0.12, book: 0.20 }
    };
    const okAtFour = evaluate(marketEntry({ stakeUnits: 3.5 }), [], { policy });
    assert.equal(okAtFour.allowed, true, "policy single-bet cap is 4%");
    const blockedAtFour = evaluate(marketEntry({ stakeUnits: 4.5 }), [], { policy });
    assert.equal(blockedAtFour.allowed, false);
    assert.ok(blockedAtFour.advisoryWarnings.some((r) => r.code === "single-bet-cap"));
    assert.equal(blockedAtFour.limits.grossPct, 30);
  });
});

function makeDom() {
  const listeners = new Map();
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) {
      const el = {
        id,
        textContent: "",
        innerHTML: "",
        value: "",
        checked: false,
        disabled: false,
        dataset: {},
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        addEventListener(ev, fn) { listeners.set(`${id}:${ev}`, fn); },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        click() {}
      };
      elements.set(id, el);
    }
    return elements.get(id);
  };
  const document = {
    getElementById: getEl,
    addEventListener() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
    body: getEl("body")
  };
  return { document, getEl, listeners };
}

function loadLedgerWithGate() {
  const dom = makeDom();
  const sandbox = { console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, isNaN, isFinite, parseFloat, parseInt, document: dom.document };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "ledger-risk-gate.js"), "utf8"), sandbox, { filename: "ledger-risk-gate.js" });
  vm.runInContext(fs.readFileSync(path.join(root, "ledger-controller.js"), "utf8"), sandbox, { filename: "ledger-controller.js" });
  return { LC: sandbox.window.LedgerController, dom };
}

function buildMarketHarness(overrides = {}) {
  const { LC, dom } = loadLedgerWithGate();
  const now = Date.now();
  const stake = overrides.stake ?? 2;
  const stale = overrides.stale === true;
  const missingTs = overrides.missingTs === true;
  const quoteTs = missingTs ? null : (stale ? now - 600000 : now - 30000);
  const game = {
    id: "g1", espnEventId: "espn-g1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS",
    startTimestamp: now + 3600000,
    allOdds: missingTs ? [] : [{ providerId: "58", providerName: "DraftKings", homeMl: -195, awayMl: 165, sourceQuoteAt: quoteTs }]
  };
  const matchup = {
    id: "g1", sport: "basketball", league: "NBA", away: "LAL", home: "BOS", matchup: "LAL @ BOS",
    mlRecSide: "AWAY", mlRecOdds: 165, mlRecProb: 0.42, mlNoVig: 0.39, mlEv: 6.1, mlKelly: stake,
    mlSignal: "PLAY", bookName: "DraftKings", homeMlBook: "DraftKings", awayMlBook: "DraftKings",
    effHomeMl: -195, effAwayMl: 165, sourceQuoteAt: quoteTs, engineVersion: "test-v1",
    sizingEligible: true, actionable: true, missingModelData: false, isLineShoppingBest: false
  };
  const state = {
    scores: [game], betLedger: [], pregameSnapshots: {}, marketSteamHistory: {},
    settings: { bbWeight: 0.25, kellyMult: 0.25, minEdge: 2 }
  };
  const logs = [];
  const props = new Map();
  LC.configure({
    getState: () => state,
    ratingStore: { playerStats: new Map() },
    isGameConcluded: () => false,
    impliedProb: (o) => o > 0 ? 100 / (o + 100) : Math.abs(o) / (Math.abs(o) + 100),
    canonicalPlayerKey: (x) => String(x),
    canonicalPropMarketKey: (x) => String(x),
    evaluateAllMatchups: () => [matchup],
    findPropByIdAnyStore: (id) => props.get(id) || null,
    saveDataCache: () => true,
    renderAll: () => {},
    renderBetLedger: () => {},
    downloadJsonFile: () => {},
    logTerminal: (tag, msg, level) => logs.push({ tag, msg, level })
  });
  LC.init();
  const clickMarket = () => dom.listeners.get("marketsTableBody:click")({
    target: { closest: (sel) => (sel === ".btn-log-market" ? { dataset: { logMarketId: "g1" } } : null) },
    stopPropagation: () => {}
  });
  const clickProp = (id) => dom.listeners.get("propsTableBody:click")({
    target: { closest: (sel) => (sel === ".btn-log-prop" ? { dataset: { logPropId: id } } : null) },
    stopPropagation: () => {}
  });
  return { LC, dom, state, logs, clickMarket, clickProp, props };
}

describe("LedgerController risk-gate integration", () => {
  it("blocks an advisory market breach, then logs with explicit checkbox override metadata", () => {
    const h = buildMarketHarness({ stake: 3.5 });
    h.clickMarket();
    assert.equal(h.state.betLedger.length, 0, "single-bet cap must block without override");
    assert.match(h.dom.getEl("ledgerRiskFeedback").textContent, /explicit override required/i);
    assert.ok(h.logs.some((l) => l.level === "warn" && /explicit override required/i.test(l.msg)));

    h.logs.length = 0;
    h.dom.getEl("chkRiskOverride").checked = true;
    h.clickMarket();
    assert.equal(h.state.betLedger.length, 1);
    const entry = h.state.betLedger[0];
    assert.equal(entry.riskOverride, true);
    assert.ok(Array.isArray(entry.riskWarnings) && entry.riskWarnings.length >= 1);
    assert.ok(entry.riskWarnings.some((w) => /Single-bet exposure/i.test(w)));
    assert.match(h.dom.getEl("ledgerRiskFeedback").textContent, /^Override used:/);
    assert.ok(h.logs.some((l) => l.level === "warn" && /Risk override used/i.test(l.msg)));
    assert.ok(h.logs.some((l) => l.level !== "warn" && /Logged LAL ML/i.test(l.msg)));
  });

  it("never overrides a stale or timestamp-missing market quote through the checkbox", () => {
    const stale = buildMarketHarness({ stale: true });
    stale.dom.getEl("chkRiskOverride").checked = true;
    stale.clickMarket();
    assert.equal(stale.state.betLedger.length, 0);
    assert.match(stale.dom.getEl("ledgerRiskFeedback").textContent, /^Blocked: .*stale/i);

    const missing = buildMarketHarness({ missingTs: true });
    missing.dom.getEl("chkRiskOverride").checked = true;
    missing.clickMarket();
    assert.equal(missing.state.betLedger.length, 0);
    assert.match(missing.dom.getEl("ledgerRiskFeedback").textContent, /^Blocked: .*timestamp/i);
  });

  it("gates prop + Log the same way: advisory override works, stale quote stays hard-blocked", () => {
    const h = buildMarketHarness({ stake: 3.5 });
    const prop = {
      id: "prop-1", sport: "basketball", league: "NBA", gameId: "g-prop", player: "Jayson Tatum", market: "Points",
      line: 27.5, lineDisplay: "27.5", matchup: "LAL @ BOS", sideLean: "OVER", overOdds: -110, underOdds: null,
      propKelly: 3.5, chosenProb: 0.58, evPct: 4.2, missingModelData: false,
      sourceQuoteAt: Date.now() - 30000, sportsbook: "DraftKings"
    };
    h.props.set("prop-1", prop);
    h.clickProp("prop-1");
    assert.equal(h.state.betLedger.length, 0);
    assert.match(h.dom.getEl("ledgerRiskFeedback").textContent, /explicit override required/i);

    h.dom.getEl("chkRiskOverride").checked = true;
    h.clickProp("prop-1");
    assert.equal(h.state.betLedger.length, 1);
    assert.equal(h.state.betLedger[0].type, "PROP");
    assert.equal(h.state.betLedger[0].riskOverride, true);
    assert.ok(h.state.betLedger[0].riskWarnings.some((w) => /Single-bet exposure/i.test(w)));

    h.state.betLedger = [];
    h.props.set("prop-stale", { ...prop, id: "prop-stale", sourceQuoteAt: Date.now() - 600000 });
    h.clickProp("prop-stale");
    assert.equal(h.state.betLedger.length, 0, "stale prop must remain hard-blocked even with override checked");
    assert.match(h.dom.getEl("ledgerRiskFeedback").textContent, /^Blocked: .*stale/i);

    h.props.set("prop-missing-model", { ...prop, id: "prop-missing-model", missingModelData: true });
    h.clickProp("prop-missing-model");
    assert.equal(h.state.betLedger.length, 0);
    assert.match(h.dom.getEl("ledgerRiskFeedback").textContent, /^Blocked: .*model/i);
  });

  it("applies the drawdown throttle to the logged stake when override is accepted", () => {
    const h = buildMarketHarness({ stake: 2 });
    h.state.betLedger = [{ id: "loss-1", status: "LOSS", pnlUnits: -10, stakeUnits: 10 }];
    h.dom.getEl("chkRiskOverride").checked = true;
    h.clickMarket();
    assert.equal(h.state.betLedger.length, 2);
    const loggedMarket = h.state.betLedger[1];
    assert.equal(loggedMarket.type, "MARKET");
    assert.equal(loggedMarket.stakeUnits, 1, "10% drawdown reduces a 2u stake to half");
    assert.equal(loggedMarket.riskThrottle, 0.5);
    assert.equal(loggedMarket.riskOverride, true);
    assert.ok(loggedMarket.riskWarnings.some((w) => /REDUCE/.test(w)));

    const propH = buildMarketHarness({ stake: 2 });
    propH.state.betLedger = [{ id: "loss-2", status: "LOSS", pnlUnits: -5, stakeUnits: 5 }];
    propH.props.set("prop-throttle", {
      id: "prop-throttle", sport: "basketball", league: "NBA", gameId: "g-prop", player: "Throttle Player", market: "Points",
      line: 20.5, lineDisplay: "20.5", matchup: "LAL @ BOS", sideLean: "OVER", overOdds: -110, underOdds: null,
      propKelly: 2, chosenProb: 0.58, evPct: 4.2, missingModelData: false,
      sourceQuoteAt: Date.now() - 30000, sportsbook: "DraftKings"
    });
    propH.dom.getEl("chkRiskOverride").checked = true;
    propH.clickProp("prop-throttle");
    assert.equal(propH.state.betLedger.length, 2);
    const loggedProp = propH.state.betLedger[1];
    assert.equal(loggedProp.type, "PROP");
    assert.equal(loggedProp.stakeUnits, 1.5, "5% drawdown reduces a 2u stake to 0.75x");
    assert.equal(loggedProp.riskThrottle, 0.75);
  });

  it("keeps zero-size and missing-price prop checks blocked with clear feedback", () => {
    const h = buildMarketHarness({ stake: 2 });
    h.props.set("prop-zero", {
      id: "prop-zero", sport: "basketball", league: "NBA", gameId: "g-prop", player: "Zero Stake", market: "Points",
      line: 20.5, sideLean: "OVER", overOdds: -110, propKelly: 0, chosenProb: 0.58, evPct: 4.2,
      sourceQuoteAt: Date.now() - 30000, sportsbook: "DraftKings"
    });
    h.clickProp("prop-zero");
    assert.equal(h.state.betLedger.length, 0);
    assert.match(h.dom.getEl("ledgerRiskFeedback").textContent, /^Blocked: .*stake/i);
    assert.ok(h.logs.some((l) => l.level === "warn" && /Cannot log Zero Stake/.test(l.msg)));
  });
});
