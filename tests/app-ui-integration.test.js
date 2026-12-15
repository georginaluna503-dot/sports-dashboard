"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function createStubElement(id = "") {
  const classes = new Set();
  const listeners = new Map();
  return {
    id,
    dataset: {},
    style: {},
    value: "ALL",
    checked: false,
    disabled: false,
    options: [],
    files: [],
    innerHTML: "",
    textContent: "",
    className: "",
    listeners,
    classList: {
      add(...cls) { cls.forEach(c => classes.add(c)); },
      remove(...cls) { cls.forEach(c => classes.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c); else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains(c) { return classes.has(c); }
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    appendChild() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    closest() { return null; },
    click() {},
    focus() {},
    remove() {},
    scrollIntoView() {}
  };
}

function dispatch(el, type, event = {}) {
  const fns = el?.listeners?.get(type) || [];
  assert.ok(fns.length > 0, `expected a ${type} listener on #${el?.id}`);
  for (const fn of fns) fn(event);
}

function loadAppUi() {
  const elements = new Map();
  const intervals = [];
  const documentListeners = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, createStubElement(id));
    return elements.get(id);
  };
  const document = {
    getElementById: getEl,
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: () => createStubElement(),
    createDocumentFragment: () => ({ appendChild() {} }),
    addEventListener(ev, fn) {
      if (!documentListeners.has(ev)) documentListeners.set(ev, []);
      documentListeners.get(ev).push(fn);
    },
    listeners: documentListeners,
    body: createStubElement("body"),
    documentElement: createStubElement("html")
  };
  const sandbox = {
    console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON, Promise,
    Error, TypeError, RangeError, isNaN, isFinite, parseFloat, parseInt,
    setTimeout: (fn, ms, ...args) => { const t = setTimeout(fn, ms, ...args); if (t.unref) t.unref(); return t; },
    clearTimeout,
    setInterval: (fn, ms, ...args) => { intervals.push({ fn, ms }); const t = setInterval(fn, ms, ...args); if (t.unref) t.unref(); return t; },
    clearInterval,
    Float64Array, Int32Array,
    Uint8Array, TextEncoder, TextDecoder,
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    Blob: class Blob { constructor(parts) { this.parts = parts; } },
    document,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: {},
    fetch: () => Promise.resolve({ ok: false, status: 503, json: async () => ({}), text: async () => "" }),
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id)
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const files = [
    "kelly-optimizer.js", "import-export.js", "sport-models.js", "calibration.js",
    "prop-calibration.js", "ml-ratings.js", "sim-models.js",
    "engine-math.js", "betting-math.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-evaluation.js",
    "quant-engine.js", "espn-historical-odds.js", "data-feeds.js",
    "compliance-credits.js", "backtest-harness.js",
    "renderer-core.js", "app-renderers-markets.js", "app-renderers-scores.js",
    "app-renderers-betbetter.js", "app-renderers-lab.js", "app-renderers-ledger.js",
    "app-renderers.js", "dashboard-i18n.js", "ledger-controller.js",
    "app-ui-render.js", "app-ui-actions.js", "app-ui-refresh.js",
    "app-ui-settings.js", "app-ui-modals.js",
    "app-ui-events-core.js", "app-ui-events-data.js", "app-ui.js"
  ];
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
  }
  return { sandbox, getEl, document, intervals };
}

function gameFixture() {
  return {
    id: "g-modal-1",
    sport: "basketball",
    league: "NBA",
    away: "LAL",
    awayFull: "Los Angeles Lakers",
    home: "BOS",
    homeFull: "Boston Celtics",
    startTimestamp: Date.UTC(2026, 11, 16, 0, 30),
    status: "Scheduled",
    completed: false,
    hasRealMl: true,
    homeMl: -195,
    awayMl: 165,
    homeSpread: -4.5,
    overUnder: 225.5,
    weather: { isIndoor: true },
    allOdds: [
      { providerName: "DraftKings", awayMl: 160, homeMl: -190, spread: -4.5, homeSpreadOdds: -110, overUnder: 225.5 },
      { providerName: "Pinnacle", awayMl: 170, homeMl: -200, spread: -5, homeSpreadOdds: -105, overUnder: 224.5 }
    ]
  };
}

describe("App UI integration (DOM stub)", () => {
  it("loads the full script stack and opens/sorts/closes the odds modal from a market row click", async () => {
    const { sandbox, getEl, document } = loadAppUi();
    assert.equal(typeof sandbox.window.renderAll, "function");
    assert.equal(typeof sandbox.window.AppUI.renderKpi, "function");
    await new Promise((resolve) => setTimeout(resolve, 30));

    const state = sandbox.window.__QUANT_STATE__;
    state.scores = [gameFixture()];
    state.props = [];
    state.activeTab = "markets";
    sandbox.window.renderAll();

    const infoBtn = { dataset: { infoGameId: "g-modal-1" } };
    dispatch(getEl("marketsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-game-info" ? infoBtn : null) },
      stopPropagation() {}
    });

    assert.match(getEl("oddsModalTitle").textContent, /LAL @ BOS/);
    assert.ok(getEl("oddsModalBody").innerHTML.includes("DraftKings"), "odds modal must render book rows");
    assert.equal(getEl("oddsModal").classList.contains("hidden"), false, "odds modal must open");

    dispatch(getEl("oddsModalBody"), "click", {
      target: {
        closest: (sel) => (sel === "#oddsModalThead th[data-sort-col]" ? { dataset: { sortCol: "homeMl" } } : null)
      }
    });
    assert.equal(state.tableSort.oddsModal.col, "homeMl", "odds modal sort must bind state.tableSort.oddsModal");
    assert.ok(getEl("oddsModalBody").innerHTML.includes("Pinnacle"), "sorted odds modal must re-render");

    dispatch(document, "keydown", { key: "Escape" });
    assert.equal(getEl("oddsModal").classList.contains("hidden"), true, "Escape must close the odds modal");
    dispatch(getEl("oddsModalBody"), "click", {
      target: {
        closest: (sel) => (sel === "#oddsModalThead th[data-sort-col]" ? { dataset: { sortCol: "awayMl" } } : null)
      }
    });
    assert.equal(state.tableSort.oddsModal.col, "homeMl", "Closed modal must clear the active game id");

    dispatch(getEl("marketsTableBody"), "click", {
      target: { closest: (sel) => (sel === ".btn-game-info" ? infoBtn : null) },
      stopPropagation() {}
    });
    assert.equal(getEl("oddsModal").classList.contains("hidden"), false, "odds modal must reopen");
    dispatch(getEl("oddsModal"), "click", { target: getEl("oddsModal") });
    assert.equal(getEl("oddsModal").classList.contains("hidden"), true, "Backdrop click must close the odds modal");
  });

  it("runs the live refresh click and countdown interval without throwing", async () => {
    const { sandbox, getEl, intervals } = loadAppUi();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const state = sandbox.window.__QUANT_STATE__;
    state.liveAutoRefresh = true;
    state.activeTab = "live";
    state.autoRefreshOn = false;
    const countdown = intervals.find((i) => i.ms === 1000);
    assert.ok(countdown, "expected the 1s live countdown interval to be registered");
    assert.doesNotThrow(() => countdown.fn());
    assert.equal(getEl("liveCountdownBadge").textContent, "Next: 59s");

    const btn = getEl("btnRefreshLiveScores");
    assert.doesNotThrow(() => dispatch(btn, "click"));
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(btn.textContent, "Refresh Live", "live refresh button must reset after the refresh finishes");
    assert.equal(btn.disabled, false);
  });

  it("renders every dashboard tab without throwing", async () => {
    const { sandbox } = loadAppUi();
    await new Promise((resolve) => setTimeout(resolve, 30));
    const state = sandbox.window.__QUANT_STATE__;
    state.scores = [gameFixture()];
    state.props = [];
    state.betBetterProps = [];
    state.betBetterPredictions = [];
    state.betBetterRankings = [];
    state.standings = [];
    state.futures = [];
    state.betLedger = [];
    const tabs = ["live", "markets", "props", "betbetter", "calendar", "recap", "golf", "futures", "lab", "ledger", "sources"];
    for (const tab of tabs) {
      state.activeTab = tab;
      assert.doesNotThrow(() => sandbox.window.renderAll(), `renderAll failed for tab=${tab}`);
    }
  });
});
