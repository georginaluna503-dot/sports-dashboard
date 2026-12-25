"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const BT = require("../backtest-harness.js");
const { encryptLegacySecretV1 } = require("./legacy-secret-fixture.js");

const root = path.join(__dirname, "..");

function loadDataFeeds(customState = {}, storage = new Map()) {
  const localStorage = {
    getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
    setItem: (k, v) => { storage.set(String(k), String(v)); },
    removeItem: (k) => { storage.delete(String(k)); }
  };
  const state = {
    scores: [], props: [], betBetterProps: [], futures: [], providers: [],
    pregameSnapshots: {}, marketSteamHistory: {}, betLedger: [],
    settings: {}, dataSettings: {}, filters: {}, betBetterFeeds: {},
    ...customState
  };
  const host = {
    getState: () => state,
    CACHE_KEY: "test-cache",
    SPORT_CONFIG: {},
    BETBETTER_BASE: "https://betbetter.world",
    BETBETTER_LEAGUES: [],
    BETBETTER_SPORTS: [],
    SHORT_CACHE_TTL_MS: 30000,
    getQE: () => ({
      ratingStore: {
        playerStats: new Map(), injuries: new Map(), lineups: new Map(), teamEfficiency: new Map(),
        elo: new Map(), glicko2: new Map(), teamStats: new Map(), propTeamSignals: new Map(), spforgeAgg: new Map(), betBetterSrs: new Map(),
        calibration: { probCal: null, bySport: {}, sigmaBySport: {} }, dcParams: {}
      },
      clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
      clampProb: (v) => Math.min(0.999, Math.max(0.001, Number(v) || 0)),
      canonicalTeamKey: (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""),
      canonicalPlayerKey: (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""),
      normalizePlayerStatKey: (m) => String(m || "").toLowerCase(),
      rebuildSpforgeAgg: () => {},
      parseAmericanOdds: (v, fallback) => {
        const n = Number(v);
        return Number.isFinite(n) && n !== 0 ? n : fallback;
      },
      getStatDispersionCV: () => 0.2,
      noVigTwoWay: () => [null, null],
      noVigMultiWay: () => [null, null, null],
      impliedProb: () => null,
      resetEngine: () => {}
    }),
    getEHO: () => ({ extractEspnScoreNumber: (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; }, rebuildTeamInjuriesFromStore: () => {} }),
    log: () => {},
    renderProviderSyncBadge: () => {},
    renderAll: () => {},
    setSyncStatus: () => {},
    syncDataSettingsForm: () => {},
    initDashboardData: () => {},
    resetUiState: () => {}
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, setTimeout, clearTimeout, Promise, Error,
    Uint8Array, TextEncoder, TextDecoder, atob: globalThis.atob, btoa: globalThis.btoa,
    crypto: globalThis.crypto,
    performance: { now: () => Date.now() },
    localStorage,
    BackupCrypto: require("../backup-crypto.js"),
    indexedDB: undefined
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sandbox);
  const DF = sandbox.window.DataFeeds;
  DF.configure(host);
  return { DF, state, storage };
}

test("durable ledger survives cache clear and loads when score cache is absent", () => {
  const { DF, state, storage } = loadDataFeeds({
    betLedger: [{ id: "durable-1", type: "MARKET", status: "OPEN" }],
    scores: [{ id: "g1", sport: "basketball", league: "NBA", away: "A", home: "B" }]
  });
  DF.saveDataCache();
  assert.deepEqual(JSON.parse(storage.get("sports-dashboard-ledger-v1")).map(b => b.id), ["durable-1"]);

  // A missing score cache must still hydrate the durable ledger mirror.
  storage.delete("test-cache");
  state.betLedger = [];
  assert.equal(DF.loadDataCache(), false);
  assert.deepEqual(state.betLedger.map(b => b.id), ["durable-1"]);

  // Legacy cached ledger entries cannot override the durable mirror.
  storage.set("test-cache", JSON.stringify({
    savedAt: Date.now(), scores: [{ id: "g1", sport: "basketball" }],
    betLedger: [{ id: "legacy-cache" }]
  }));
  DF.loadDataCache();
  assert.deepEqual(state.betLedger.map(b => b.id), ["durable-1"]);

  // Clearing feed cache retains user audit history and the durable mirror.
  return DF.clearDataCache().then(() => {
    assert.deepEqual(state.betLedger.map(b => b.id), ["durable-1"]);
    assert.equal(state.scores.length, 0);
    assert.ok(storage.has("sports-dashboard-ledger-v1"));
  });
});

test("SBR data settings persist encrypted without scores, through cache clear, and from a legacy cache", async () => {
  const { DF, state, storage } = loadDataFeeds({
    dataSettings: { sbrProxyToken: "secret-token-1", sbrProxyUrl: "https://w.example/sbr", enableSbr: true },
    scores: []
  });
  await DF.persistSecureSecrets();
  DF.saveDataCache();
  const settingsKey = DF.getDataSettingsKey();
  const secretKey = DF.getSecretStorageKey("sbrProxyToken");
  assert.equal(settingsKey, "test-cache__data_settings");
  assert.equal(secretKey, "test-cache__secret_sbr_token");
  assert.equal(JSON.parse(storage.get(settingsKey)).sbrProxyToken, undefined, "plaintext token must not be in the settings key");
  assert.equal(JSON.parse(storage.get(settingsKey)).sbrProxyUrl, "https://w.example/sbr");
  const envelope = JSON.parse(storage.get(secretKey));
  assert.equal(envelope.format, "sports-dashboard-secret-v2");
  assert.equal(envelope.scheme, "local-key");
  assert.equal(envelope.cipher, "AES-GCM-256");
  assert.equal(envelope.kdf, undefined, "new token envelopes must not use a fixed passphrase KDF");
  assert.equal(storage.get(secretKey).includes("secret-token-1"), false);
  const reloaded = loadDataFeeds({ dataSettings: { sbrProxyUrl: "https://w.example/sbr", enableSbr: true } }, storage);
  await reloaded.DF.hydrateSecureSecrets();
  assert.equal(reloaded.state.dataSettings.sbrProxyToken, "secret-token-1", "v2 token must decrypt with the per-install key");

  await new Promise((resolve) => setTimeout(resolve, 500));
  assert.equal((storage.get("test-cache") || "{}").includes("secret-token-1"), false, "cache payload must redact tokens");

  storage.delete("test-cache");
  state.dataSettings = {};
  assert.equal(DF.loadDataCache(), false);
  await DF.hydrateSecureSecrets();
  assert.equal(state.dataSettings.sbrProxyToken, "secret-token-1", "token must load from the encrypted store without cached games");
  assert.equal(state.dataSettings.sbrProxyUrl, "https://w.example/sbr");
  await DF.clearDataCache();
  assert.ok(storage.has(settingsKey), "Clear Cache must keep the dedicated data settings key");
  assert.ok(storage.has(secretKey), "Clear Cache must keep the encrypted token");
  await DF.hydrateSecureSecrets();
  assert.equal(state.dataSettings.sbrProxyToken, "secret-token-1");

  // A legacy cache with no games migrates its plaintext token to the encrypted store and scrubs it.
  storage.delete(settingsKey);
  storage.delete(secretKey);
  state.dataSettings = {};
  storage.set("test-cache", JSON.stringify({ savedAt: Date.now(), scores: [], dataSettings: { sbrProxyToken: "legacy-token" } }));
  assert.equal(DF.loadDataCache(), false);
  assert.equal(state.dataSettings.sbrProxyToken, "legacy-token");
  assert.equal(storage.get("test-cache").includes("legacy-token"), false, "legacy cache plaintext must be scrubbed");
  assert.equal(JSON.parse(storage.get(settingsKey)).sbrProxyToken, undefined);
  await DF.hydrateSecureSecrets();
  assert.equal(state.dataSettings.sbrProxyToken, "legacy-token");
  assert.equal(JSON.parse(storage.get(secretKey)).format, "sports-dashboard-secret-v2");
  assert.equal(JSON.parse(storage.get(secretKey)).kdf, undefined, "v2 envelope must not carry legacy passphrase metadata");
  assert.equal(storage.get(settingsKey).includes("legacy-token"), false);

  // An existing v1 encrypted token is locked, not decrypted, and stays intact until replaced.
  const v1 = await encryptLegacySecretV1("v1-old-token");
  storage.set(secretKey, JSON.stringify(v1));
  state.dataSettings = {};
  const locked = loadDataFeeds({}, storage);
  await locked.DF.hydrateSecureSecrets();
  assert.equal(String(locked.state.dataSettings.sbrProxyToken || ""), "", "old-format token must not load as a value");
  assert.equal(locked.state.secretLocks.sbrProxyToken.locked, true);
  assert.equal(locked.state.secretLocks.sbrProxyToken.reason, "old-format");
  assert.equal(storage.get(secretKey), JSON.stringify(v1), "old envelope must stay intact until re-entered");
  locked.state.dataSettings.sbrProxyToken = "v1-new-token";
  await locked.DF.persistSecureSecrets({ unlockTyped: true });
  const replacedRaw = storage.get(secretKey);
  assert.equal(JSON.parse(replacedRaw).format, "sports-dashboard-secret-v2");
  assert.equal(replacedRaw.includes("v1-new-token"), false);
  const replacedAgain = loadDataFeeds({}, storage);
  await replacedAgain.DF.hydrateSecureSecrets();
  assert.equal(replacedAgain.state.dataSettings.sbrProxyToken, "v1-new-token");
});

test("stored old burst defaults migrate once to 6-way concurrency, 12000 ms timeout and 2000 MC trials and keep later choices", () => {
  const { DF, state, storage } = loadDataFeeds({ dataSettings: { maxConcurrency: 12, requestTimeoutMs: 6500, mcTrials: 450, sbrProxyToken: "tok" } });
  const settingsKey = DF.getDataSettingsKey();
  storage.set(settingsKey, JSON.stringify({ maxConcurrency: 12, requestTimeoutMs: 6500, mcTrials: 450, sbrProxyToken: "tok" }));
  state.dataSettings = { maxConcurrency: 12, requestTimeoutMs: 6500, mcTrials: 450, sbrProxyToken: "tok" };
  assert.equal(DF.hydrateDataSettingsFromStorage(), true);
  assert.equal(state.dataSettings.maxConcurrency, 6);
  assert.equal(state.dataSettings.requestTimeoutMs, 12000);
  assert.equal(state.dataSettings.mcTrials, 2000);
  assert.equal(state.dataSettings.sbrProxyToken, "tok");
  const stored = JSON.parse(storage.get(settingsKey));
  assert.equal(stored.maxConcurrency, 6, "migration must save 6 so the cached-settings pass keeps it");
  assert.equal(stored.requestTimeoutMs, 12000);
  assert.equal(stored.mcTrials, 2000);
  assert.equal(storage.get("apexquant_max_concurrency_6_migrated"), "1");
  // A cached-settings pass copies the old burst defaults back before the stored settings run again.
  state.dataSettings.maxConcurrency = 8;
  state.dataSettings.requestTimeoutMs = 6500;
  state.dataSettings.mcTrials = 450;
  DF.hydrateDataSettingsFromStorage();
  assert.equal(state.dataSettings.maxConcurrency, 6);
  assert.equal(state.dataSettings.requestTimeoutMs, 12000);
  assert.equal(state.dataSettings.mcTrials, 2000);
  // A choice saved after the migration must stay as chosen.
  state.dataSettings.maxConcurrency = 8;
  state.dataSettings.requestTimeoutMs = 8000;
  state.dataSettings.mcTrials = 800;
  DF.persistDataSettings();
  state.dataSettings = {};
  DF.hydrateDataSettingsFromStorage();
  assert.equal(state.dataSettings.maxConcurrency, 8, "a later user choice must not be migrated again");
  assert.equal(state.dataSettings.requestTimeoutMs, 8000);
  assert.equal(state.dataSettings.mcTrials, 800);
});

test("cache stores the prop evaluation schema version for hydration checks", async () => {
  const { DF, state, storage } = loadDataFeeds({
    propsEvalVersion: "props-eval-v2",
    scores: [{ id: "g1", sport: "basketball", league: "NBA", away: "A", home: "B" }]
  });
  DF.saveDataCache();
  await new Promise(r => setTimeout(r, 520));
  const saved = JSON.parse(storage.get("test-cache"));
  assert.equal(saved.propsEvalVersion, "props-eval-v2");
  assert.equal(saved.scores.length, 1, "saved cache must keep its scored games");
  state.cachedPropsEvalVersion = null;
  const loaded = DF.loadDataCache();
  assert.equal(loaded, true, "cache with a valid scored game must load");
  assert.equal(state.cachedPropsEvalVersion, "props-eval-v2");
  delete saved.propsEvalVersion;
  storage.set("test-cache", JSON.stringify(saved));
  state.cachedPropsEvalVersion = "props-eval-v2";
  DF.loadDataCache();
  assert.equal(state.cachedPropsEvalVersion, null, "legacy cache must force prop re-evaluation");
});

test("BetBetter source quote time is separate from local receipt time", () => {
  const { DF } = loadDataFeeds();
  const providerTs = Date.now() - 90000;
  const props = DF.parseBetBetterProps([{
    player: "Test Player", market: "Points", line: 20.5, sport: "basketball",
    league: "NBA", selection: "Test Player OVER 20.5 Points", overOdds: -110, underOdds: -110,
    sourceQuoteAt: new Date(providerTs).toISOString()
  }], { sport: "basketball", league: "NBA", sportCat: "basketball", label: "NBA" });
  assert.equal(props.length, 1);
  assert.equal(props[0].sourceQuoteAt, providerTs);
  assert.equal(props[0].quoteTs, providerTs);
  assert.ok(props[0].receivedAt >= providerTs);
  assert.ok(props[0].parsedAt >= providerTs);
  assert.notEqual(props[0].quoteTs, props[0].receivedAt);

  const noSource = DF.parseBetBetterProps([{
    player: "No Timestamp", market: "Points", line: 20.5, sport: "basketball",
    league: "NBA", selection: "No Timestamp OVER 20.5 Points", overOdds: -110, underOdds: -110
  }], { sport: "basketball", league: "NBA", sportCat: "basketball", label: "NBA" });
  assert.equal(noSource.length, 1);
  assert.equal(noSource[0].sourceQuoteAt, null);
  assert.equal(noSource[0].quoteTs, null);
  assert.ok(Number.isFinite(noSource[0].receivedAt));
});

test("BetBetter parser keeps decimal odds, milestone display lines, and binary over-only markets", () => {
  const { DF } = loadDataFeeds();
  const cfg = { sport: "soccer", league: "EPL", sportCat: "soccer", label: "EPL" };
  const props = DF.parseBetBetterProps([
    { selection: "Plus Player 2+ Shots on Target", odds: "1.91", updated_at: "2026-12-16T12:00:00Z" },
    { player: "Line Player", market: "Points", selection: "Line Player Over 25 Points", line: "25+", over_odds: "+150", under_odds: "2.20" },
    { selection: "Test Player To Record a Double Double", odds: "+620" }
  ], cfg);
  assert.equal(props.length, 3);
  const plus = props.find(p => p.player === "Plus Player");
  assert.equal(plus.line, 1.5);
  assert.equal(plus.lineDisplay, "2+");
  assert.equal(plus.overOdds, -110);
  assert.equal(plus.underOdds, null);
  assert.equal(plus.hasBookOdds, true);
  assert.equal(plus.sourceQuoteAt, Date.parse("2026-12-16T12:00:00Z"));
  const linePlus = props.find(p => p.player === "Line Player");
  assert.equal(linePlus.line, 24.5);
  assert.equal(linePlus.lineDisplay, "25+");
  assert.equal(linePlus.overOdds, 150);
  assert.equal(linePlus.underOdds, 120);
  const binary = props.find(p => p.player === "Test Player");
  assert.equal(binary.line, 0.5);
  assert.equal(binary.lineDisplay, "Yes");
  assert.equal(binary.overOdds, 620);
  assert.equal(binary.allowedWagerTypes, "over");
});

test("PrizePicks parser uses real odds, ignores 1x multipliers, and keeps 3-decimal scaled lines", async () => {
  const { DF } = loadDataFeeds();
  const included = [
    { type: "league", id: "lg1", attributes: { name: "NBA" } },
    { type: "stat_type", id: "st1", attributes: { name: "Points" } },
    { type: "duration", id: "du1", attributes: { name: "Full Game" } },
    { type: "new_player", id: "pl1", attributes: { display_name: "PP Player", team: "BOS", team_name: "Boston Celtics" } }
  ];
  const projection = (id, attrs, durId = "du1") => ({
    type: "projection", id, attributes: { start_time: "2026-12-16T18:00:00Z", description: "vs NYK", game_id: "g1", odds_type: "standard", ...attrs },
    relationships: { new_player: { data: { id: "pl1" } }, stat_type: { data: { id: "st1" } }, league: { data: { id: "lg1" } }, duration: { data: { id: durId } } }
  });
  const full = await DF.parsePrizePicksProjectionsAsync({ included, data: [
    projection("p1", { line_score: 24.5, odds: -119, payout_multiplier: 1 }),
    projection("p2", { line_score: 24.5, payout_multiplier: 1 })
  ] }, "FULL");
  assert.equal(full.length, 2);
  const withOdds = full.find(p => p.id === "pp:p1");
  assert.equal(withOdds.overOdds, -119);
  assert.equal(withOdds.oddsSource, "feed");
  assert.equal(withOdds.isLiveBook, true);
  const noOdds = full.find(p => p.id === "pp:p2");
  assert.equal(noOdds.overOdds, null);
  assert.equal(noOdds.oddsSource, "hardcoded");
  assert.equal(noOdds.isLiveBook, false);

  const firstQuarter = await DF.parsePrizePicksProjectionsAsync({
    included: [...included, { type: "duration", id: "du2", attributes: { name: "1st Quarter" } }],
    data: [
      projection("q1", { line_score: 24.5, description: "vs 1Q Opponent" }),
      projection("q2", { line_score: 6.5 }, "du2")
    ]
  }, "1Q");
  assert.equal(firstQuarter.find(p => p.id === "pp:q1").line, 6.125);
  assert.equal(firstQuarter.find(p => p.id === "pp:q2").line, 6.5, "Already-scoped quarter markets must not be scaled twice");
});

test("invalid ESPN dates are rejected instead of becoming contemporary games", () => {
  const json = {
    events: [
      { id: "bad-date", date: "not-a-date", competitions: [
        { date: "not-a-date", status: { type: { completed: true } }, competitors: [
          { homeAway: "home", team: { abbreviation: "BOS" }, score: { value: 110 } },
          { homeAway: "away", team: { abbreviation: "LAL" }, score: { value: 100 } }
        ] }
      ] },
      { id: "good-date", date: "2025-01-01T00:00:00Z", competitions: [
        { date: "2025-01-01T00:00:00Z", status: { type: { completed: true } }, competitors: [
          { homeAway: "home", team: { abbreviation: "BOS" }, score: { value: 110 } },
          { homeAway: "away", team: { abbreviation: "LAL" }, score: { value: 100 } }
        ] }
      ] }
    ]
  };
  const games = BT.parseEspnScoreboardGames(json, "basketball", "nba");
  assert.equal(games.length, 1);
  assert.equal(games[0].id, "good-date");
  assert.equal(games[0].startTimestamp, Date.parse("2025-01-01T00:00:00Z"));
});

test("pregame model probability history persists through cache save and load", async () => {
  const { DF, state, storage } = loadDataFeeds({
    scores: [{ id: "g1", sport: "basketball", league: "NBA", away: "A", home: "B" }],
    marketSteamHistory: {
      g1: {
        modelProbHome: 0.62, closeHomeMl: -150, closeAwayMl: 130,
        capturedAt: 1797000000000,
        history: Array.from({ length: 40 }, (_, i) => ({ ts: i, homeProb: 0.6 }))
      }
    }
  });
  DF.saveDataCache();
  await new Promise(r => setTimeout(r, 520));
  const saved = JSON.parse(storage.get("test-cache"));
  assert.equal(saved.marketSteamHistory.g1.modelProbHome, 0.62);
  assert.ok(saved.marketSteamHistory.g1.history.length <= 10, "localStorage copy must cap history length");
  state.marketSteamHistory = {};
  assert.equal(DF.loadDataCache(), true);
  assert.equal(state.marketSteamHistory.g1.modelProbHome, 0.62);
  assert.equal(state.marketSteamHistory.g1.closeHomeMl, -150);
});
