"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");

function createStubElement(id = "") {
  const classes = new Set();
  const listeners = new Map();
  const children = [];
  const el = {
    id,
    tagName: "DIV",
    dataset: {},
    style: {},
    value: "",
    checked: false,
    disabled: false,
    options: [],
    files: [],
    innerHTML: "",
    textContent: "",
    className: "",
    listeners,
    children,
    childElementCount: 0,
    scrollTop: 0,
    scrollHeight: 0,
    clickCount: 0,
    focusCount: 0,
    scrollCount: 0,
    _attrs: new Map(),
    setAttribute(k, v) { el._attrs.set(String(k), String(v)); },
    getAttribute(k) { return el._attrs.has(String(k)) ? el._attrs.get(String(k)) : null; },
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
    removeEventListener(ev, fn) {
      const list = listeners.get(ev);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    appendChild(child) {
      children.push(child);
      el.childElementCount = children.length;
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx >= 0) children.splice(idx, 1);
      el.childElementCount = children.length;
      return child;
    },
    querySelector(sel) {
      return typeof el._querySelector === "function" ? el._querySelector(sel) : null;
    },
    querySelectorAll(sel) {
      return typeof el._querySelectorAll === "function" ? el._querySelectorAll(sel) : [];
    },
    closest() { return null; },
    click() {
      el.clickCount += 1;
      const fns = listeners.get("click") || [];
      const event = { target: el, currentTarget: el, stopPropagation() {} };
      for (const fn of fns) fn(event);
    },
    focus() { el.focusCount += 1; },
    remove() { el.removed = true; },
    scrollIntoView(opts) {
      el.scrollCount += 1;
      el.lastScroll = opts;
    },
    getContext() { return {}; }
  };
  return el;
}

function dispatch(el, type, event = {}) {
  const fns = el?.listeners?.get(type) || [];
  assert.ok(fns.length > 0, `expected a ${type} listener on #${el?.id || "element"}`);
  for (const fn of fns) fn(event);
}

const assert = require("node:assert/strict");

function settle(ms = 25) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(check, timeoutMs = 500, stepMs = 10) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (check()) return true;
    await settle(stepMs);
  }
  return Boolean(check());
}

function createStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(k); }
  };
}

function loadAppUi(options = {}) {
  const elements = new Map();
  const intervals = [];
  const timeouts = [];
  const documentListeners = new Map();
  const windowListeners = new Map();
  const queryResults = new Map(Object.entries(options.query || {}));
  const createdElements = [];
  const urlBlobs = [];
  const revokedUrls = [];
  const fetchCalls = [];
  const storage = createStorage(options.storage || {});

  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, createStubElement(id));
    return elements.get(id);
  };
  const document = {
    getElementById: getEl,
    querySelectorAll: (sel) => queryResults.get(sel) || [],
    querySelector: () => null,
    createTreeWalker: () => ({ nextNode: () => null }),
    createElement(tag) {
      const el = createStubElement();
      el.tagName = String(tag || "div").toUpperCase();
      createdElements.push(el);
      return el;
    },
    createDocumentFragment: () => createStubElement("fragment"),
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
    setTimeout: (fn, ms, ...args) => {
      const t = setTimeout(fn, ms, ...args);
      timeouts.push({ fn, ms });
      if (t.unref) t.unref();
      return t;
    },
    clearTimeout,
    setInterval: (fn, ms, ...args) => {
      intervals.push({ fn, ms });
      const t = setInterval(fn, ms, ...args);
      if (t.unref) t.unref();
      return t;
    },
    clearInterval,
    Float64Array, Int32Array, Uint8Array, TextEncoder, TextDecoder,
    crypto: globalThis.crypto, Buffer, atob: globalThis.atob, btoa: globalThis.btoa,
    performance: { now: () => Date.now() },
    URLSearchParams: globalThis.URLSearchParams,
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    AbortController: globalThis.AbortController,
    URL: class SpyURL extends globalThis.URL {
      static createObjectURL(blob) { urlBlobs.push(blob); return "blob:test"; }
      static revokeObjectURL(url) { revokedUrls.push(url); }
    },
    Blob: class Blob {
      constructor(parts = [], opts = {}) {
        this.parts = parts;
        this.type = opts.type || "";
        this.textContent = parts.map(String).join("");
      }
    },
    document,
    localStorage: storage,
    navigator: {},
    confirm: () => true,
    alert: () => {},
    fetch: (url, init) => {
      fetchCalls.push({ url: String(url), init });
      if (options.fetch) return options.fetch(url, init);
      return Promise.resolve({ ok: false, status: 404, headers: { get: () => null }, json: async () => ({}), text: async () => "" });
    },
    requestAnimationFrame: (fn) => {
      const t = setTimeout(fn, 0);
      if (t.unref) t.unref();
      return t;
    },
    cancelAnimationFrame: (id) => clearTimeout(id),
    addEventListener(ev, fn) {
      if (!windowListeners.has(ev)) windowListeners.set(ev, []);
      windowListeners.get(ev).push(fn);
    },
    listeners: windowListeners
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const files = [
    "kelly-optimizer.js", "import-export.js", "sport-models.js", "calibration.js",
    "stats-utils.js", "prop-calibration.js", "ml-ratings.js", "engine-math.js", "sim-tennis.js",
    "engine-soccer.js", "sim-models.js", "betting-math.js", "backtest-report.js", "uncertainty.js", "archive-analytics.js",
    "model-governance.js", "live-edge.js", "pick-attribution.js", "watchlist-alerts.js", "prop-correlations.js",
    "odds-archive-utils.js", "odds-archive-store.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js",
    "quant-engine.js", "espn-historical-odds.js", "sbr-odds.js", "sharp-feed.js", "sportsdataverse.js", "data-feeds.js", "odds-archive.js",
    "compliance-credits.js", "backtest-harness.js", "research-audit.js", "forward-test.js", "forward-gates-ui.js",
    "renderer-core.js", "market-display.js", "app-renderers-markets.js", "app-renderers-scores.js",
    "app-renderers-betbetter.js", "app-renderers-lab.js", "app-renderers-ledger.js", "app-renderers-intel.js",
    "app-renderers.js", "prosumer-visuals.js", "dashboard-i18n.js", "backup-crypto.js", "ledger-risk-gate.js", "ledger-controller.js",
    "institutional-engine.js",
    "app-ui-state.js", "app-ui-terminal-buffer.js", "app-ui-status.js", "app-ui-live.js", "app-ui-ledger-tools.js",
    "app-ui-render.js", "app-ui-actions.js", "app-ui-refresh-store.js", "app-ui-scoreboard-sync.js",
    "app-ui-boot-snapshot.js", "app-ui-odds-sync.js", "app-ui-sync-feeds.js", "app-ui-hydrate.js",
    "app-ui-finalize.js", "app-ui-auto-refresh.js", "app-ui-refresh.js",
    "app-ui-settings.js", "app-ui-sync-center.js", "app-ui-modals.js",
    "app-ui-events-core.js", "app-ui-events-controls.js", "app-ui-events-io.js",
    "app-ui-events-data.js", "app-ui-intel.js", "app-ui-research.js", "app-ui.js", "app-ui-backup.js", "app-ui-simple.js", "app-ui-mobile.js", "app-ui-ux.js"
  ];
  for (const f of files) {
    if (f === "app-ui.js" && typeof options.beforeAppUi === "function") options.beforeAppUi(sandbox);
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox, { filename: f });
  }
  return {
    sandbox, document, getEl, intervals, timeouts, storage, queryResults,
    createdElements, urlBlobs, revokedUrls, fetchCalls, windowListeners, documentListeners
  };
}

function gameFixture(overrides = {}) {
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
      { providerName: "DraftKings", awayMl: 160, homeMl: -190, spread: -4.5, homeSpreadOdds: -110, overUnder: 225.5, sourceQuoteAt: Date.now() - 30000 },
      { providerName: "Pinnacle", awayMl: 170, homeMl: -200, spread: -5, homeSpreadOdds: -105, overUnder: 224.5, sourceQuoteAt: Date.now() - 30000 }
    ],
    ...overrides
  };
}

function propFixture(overrides = {}) {
  return {
    id: "prop-1",
    sport: "basketball",
    league: "NBA",
    player: "Jayson Tatum",
    team: "BOS",
    teamFull: "Boston Celtics",
    matchup: "LAL @ BOS",
    game: "LAL @ BOS",
    gameDateTime: "Dec 16",
    gamesPlayed: 24,
    market: "Points",
    line: 27.5,
    projection: 28.2,
    sd: 5.1,
    seasonAvg: 26.8,
    lastSeasonAvg: 26.5,
    recentVals: [30, 25, 29],
    chosenProb: 0.58,
    breakEvenProb: 0.524,
    mcOverProb: 0.61,
    posteriorOverProb: 0.6,
    posteriorCi: [26, 31],
    propKelly: 2.1,
    sideLean: "OVER",
    selection: "Jayson Tatum OVER 27.5 Points",
    sportsbook: "PrizePicks",
    source: "PrizePicks",
    signal: "OVER",
    hitRate: 65,
    evPct: 4.2,
    sourceQuoteAt: Date.now() - 30000,
    ...overrides
  };
}

function ledgerRows(type, market = "") {
  return Array.from({ length: 12 }, (_, i) => ({
    id: `ledger-${type}-${market}-${i}`,
    sport: "basketball",
    league: "NBA",
    type,
    market: market || undefined,
    player: type === "PROP" ? "Jayson Tatum" : "",
    odds: -120,
    closingOdds: -110,
    modelProb: 0.58,
    status: i % 2 === 0 ? "LOSS" : "WIN",
    outcome: i % 2 === 0 ? 0 : 1,
    stakeUnits: 1
  }));
}

async function waitReady(harness, timeoutMs = 800) {
  return waitFor(
    () => harness.getEl("refreshBtnText").textContent === "Refresh ESPN" && !harness.getEl("btnRefreshData").disabled,
    timeoutMs
  );
}

function queryButton(dataset = {}) {
  const el = createStubElement();
  Object.assign(el.dataset, dataset);
  return el;
}

module.exports = {
  createStubElement, dispatch, settle, waitFor, waitReady, loadAppUi, gameFixture, propFixture, ledgerRows, queryButton
};
