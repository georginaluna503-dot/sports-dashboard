"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadAppUi, waitReady, dispatch, settle, waitFor } = require("./app-ui-harness");

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, headers: { get: () => "application/json" }, json: async () => body, text: async () => JSON.stringify(body) };
}

test("sync panel lists every data source and database and marks missing Pinnacle props", async () => {
  const harness = loadAppUi();
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.lastUpdated = Date.now() - 60000;
  state.lastIdbBytes = 4096;
  state.scores = [{ id: "g1" }];
  state.props = [{ id: "p1" }];
  state.sharpFeed = {
    source: "https://sportsdata-sharp-fallback.fly.dev",
    receivedAt: Date.now() - 5000,
    events: [{ eventKey: "pinnacle:1", props: [] }]
  };
  const d1Finished = Date.now() - 3600000;
  state.syncHealth = {
    checkedAt: Date.now(),
    worker: { ok: true, service: "sportsdata-sharp-feed", version: "1.2.0", storage: "sqlite", durable: true, sharpFeedSource: "fly", generatedAt: new Date().toISOString(), lastRun: { ok: true, sharpCount: 2 }, d1: { storage: "d1", durable: true, ok: true, lastRun: { ok: true, finishedAt: d1Finished, sharpCount: 11 } }, sbrProxy: { configured: true } },
    fly: { ok: true, storage: "sqlite", lastRun: { ok: true, finishedAt: Date.now() - 3000, sharpCount: 2 } },
    dataverse: { ok: true, storage: "sqlite", lastRun: { ok: true, finishedAt: Date.now() - 4000, gameCount: 22, leaguesOk: 3 } },
    sbrResult: null
  };
  state.providerSync.espnSite = { status: "ok", detail: "100% (26/26)" };
  state.providerSync.sharpFeed = { status: "ok", detail: "9 matched · 9 fresh · Pinnacle" };
  state.dataSettings.enableSbr = true;
  state.dataSettings.sbrProxyToken = "";
  sandbox.window.AppRenderers.renderDataSourcesTab();
  const body = getEl("syncStatusPanelBody").innerHTML;
  const summary = getEl("syncStatusSummary").innerHTML;
  for (const name of [
    "ESPN Site API v2", "ESPN Core API v2", "ESPN Common API v3", "BetBetter Modeling API",
    "Sportsbook Review (SBR) Odds", "Pinnacle Sharp Feed (Fly mirror)", "Cloudflare Sharp Worker",
    "Sportsdataverse Python Worker", "Cloudflare Props Worker", "PrizePicks Local JSON",
    "Browser IndexedDB (SportsAnalyticsDB)", "Browser localStorage", "Fly SQLite (sharp mirror)",
    "Cloudflare D1 (sharp Worker)", "Sportsdataverse D1/SQLite", "Local CLV"
  ]) {
    assert.ok(body.includes(name), `sync panel must list ${name}`);
  }
  assert.match(body, /0 Pinnacle player props/);
  assert.match(body, /Passphrase required/);
  assert.match(body, /storage sqlite/);
  assert.ok(body.includes("storage d1"), "the D1 row must show D1 storage, not the Fly mirror storage");
  assert.match(body, /Cloudflare D1 \(sharp Worker\)<\/td>[\s\S]*?last run ok/, "the D1 row must show its own last run");
  assert.ok(body.includes(new Date(d1Finished).toLocaleTimeString("en-US", { hour12: false })), "the D1 row must show the D1 last-run time, not health-check time");
  assert.match(summary, /Pinnacle player props: 0 \(missing\)/);
  assert.match(summary, /Sources:/);
  assert.match(summary, /Databases:/);

  state.secretLocks = {
    sbrProxyToken: { locked: true, reason: "old-format", at: Date.now() },
    sportsdataverseToken: { locked: true, reason: "old-format", at: Date.now() }
  };
  sandbox.window.AppRenderers.renderDataSourcesTab();
  sandbox.window.AppUiSettings.createSettingsTools({ state }).syncDataSettingsForm();
  const lockedBody = getEl("syncStatusPanelBody").innerHTML;
  assert.match(lockedBody, /Old-format token locked · re-enter the SBR token in Data Providers, or skip SBR sync/);
  assert.match(lockedBody, /Old-format token locked · re-enter the Sportsdataverse token in Data Providers/);
  assert.match(getEl("sbrTokenLockNotice").textContent, /old format and is locked/i);
  assert.equal(getEl("sbrTokenLockNotice").classList.contains("hidden"), false);
  assert.match(getEl("dsSportsdataverseTokenLockNotice").textContent, /old format and is locked/i);
  assert.equal(getEl("dsSportsdataverseTokenLockNotice").classList.contains("hidden"), false);
});

test("Check Sync Health fetches worker, Fly mirror and Sportsdataverse health and updates the panel", async () => {
  const calls = [];
  const harness = loadAppUi({
    fetch: async (url) => {
      const u = String(url);
      calls.push(u);
      if (u === "https://sportsdata-sharp-feed.georginaluna503.workers.dev/v1/health") {
        return jsonResponse({
          ok: true, service: "sportsdata-sharp-feed", version: "1.2.0", storage: "sqlite", durable: true,
          sharpFeedSource: "fly", generatedAt: new Date().toISOString(),
          lastRun: { id: 7, ok: true, sharpCount: 3 }, sbrProxy: { configured: true },
          d1: { storage: "d1", durable: true, ok: true, lastRun: { id: 1318, ok: true, finishedAt: Date.now() - 5000, sharpCount: 11 } },
          sharpMirror: { active: true, storage: "sqlite", generatedAt: new Date().toISOString(), lastRun: { id: 7, ok: true, sharpCount: 3 } }
        });
      }
      if (u === "https://sportsdata-sharp-fallback.fly.dev/v1/health") {
        return jsonResponse({ ok: true, storage: "sqlite", generatedAt: new Date().toISOString(), lastRun: { id: 7, ok: true, finishedAt: Date.now() - 1000, sharpCount: 3 } });
      }
      if (u === "https://sportsdataverse-py-fallback.fly.dev/v1/health") {
        return jsonResponse({ ok: true, storage: "sqlite", lastRun: { ok: true, finishedAt: Date.now() - 2000, gameCount: 22, leaguesOk: 3 } });
      }
      return jsonResponse({}, 404);
    }
  });
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.sharpFeed = { source: "https://sportsdata-sharp-fallback.fly.dev", receivedAt: Date.now(), events: [] };
  dispatch(getEl("btnRefreshSyncHealth"), "click");
  await waitFor(() => state.syncHealth && state.syncHealth.checkedAt > 0, 800);
  assert.ok(calls.some(u => u.includes("sportsdata-sharp-feed") && u.endsWith("/v1/health")));
  assert.ok(calls.some(u => u.includes("sportsdata-sharp-fallback.fly.dev/v1/health")));
  assert.ok(calls.some(u => u.includes("sportsdataverse-py-fallback.fly.dev/v1/health")));
  assert.equal(state.syncHealth.worker.storage, "sqlite");
  assert.equal(state.syncHealth.worker.d1.storage, "d1");
  assert.equal(state.syncHealth.fly.storage, "sqlite");
  assert.equal(state.syncHealth.dataverse.lastRun.gameCount, 22);
  const body = getEl("syncStatusPanelBody").innerHTML;
  assert.match(body, /sportsdata-sharp-feed v1\.2\.0/);
  assert.match(body, /22 games · 3 leagues ok/);
  assert.ok(body.includes("storage d1"), "the D1 row must not show the Fly mirror's sqlite storage");
  assert.match(body, /Cloudflare D1 \(sharp Worker\)<\/td>[\s\S]*?last run ok/);
});

test("Pinnacle sync row shows the server fresh count once and keeps sharp CLV progress", async () => {
  const harness = loadAppUi();
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  const now = Date.now();
  state.lastUpdated = now - 60000;
  state.scores = [{ id: "g1" }];
  state.props = [];
  state.sharpFeed = {
    source: "https://sportsdata-sharp-fallback.fly.dev",
    receivedAt: now - 5000,
    freshCount: 7,
    transitionCount: 41926,
    matched: 108,
    events: [{ eventKey: "pinnacle:1", props: [], latest: { capturedAt: now - 1000, sourceQuoteAt: now - 900000 } }],
    clv: { sharp: { n: 0, targetGames: 7500, open: 42 } }
  };
  state.providerSync.sharpFeed = { status: "ok", detail: "108 matched · 1 fresh · Pinnacle · sharp CLV 0/7500" };
  state.syncHealth = { checkedAt: now, worker: { ok: true, service: "sportsdata-sharp-feed", version: "1.2.0", lastRun: { ok: true }, d1: { storage: "d1", durable: true, ok: true, lastRun: null } }, fly: { ok: true, storage: "sqlite", lastRun: { ok: true, finishedAt: now - 1000 } }, dataverse: null, sbrResult: null };
  sandbox.window.AppRenderers.renderDataSourcesTab();
  const body = getEl("syncStatusPanelBody").innerHTML;
  const row = body.match(/Pinnacle Sharp Feed \(Fly mirror\)<\/td>[\s\S]*?<\/tr>/);
  assert.ok(row, "Pinnacle sync row must render");
  assert.match(row[0], /1 events · 7 fresh · 41926 logged transitions · 108 matched/);
  assert.match(row[0], /sharp CLV 0\/7500 \(42 open\)/);
  assert.equal(/1 fresh/.test(row[0]), false, "the old provider sync detail must not add a second fresh count");
});

test("D1 row shows no last sync when D1 has no recorded run", async () => {
  const harness = loadAppUi();
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.syncHealth = {
    checkedAt: Date.now(),
    worker: { ok: true, service: "sportsdata-sharp-feed", version: "1.2.0", storage: "sqlite", durable: true, sharpFeedSource: "fly", generatedAt: new Date().toISOString(), lastRun: { ok: true }, d1: { storage: "d1", durable: true, ok: true, lastRun: null } },
    fly: { ok: true, storage: "sqlite", lastRun: { ok: true, finishedAt: Date.now() - 2000 } },
    dataverse: null, sbrResult: null
  };
  sandbox.window.AppRenderers.renderDataSourcesTab();
  const body = getEl("syncStatusPanelBody").innerHTML;
  const d1Row = body.match(/Cloudflare D1 \(sharp Worker\)<\/td>[\s\S]*?<\/tr>/);
  assert.ok(d1Row, "D1 row must render");
  assert.match(d1Row[0], /<td class="px-2 py-2 text-slate-400">—<\/td>/, "D1 row must not show health-check time when D1 has no run");
  assert.match(d1Row[0], /last run none/);
});

test("Sync SBR Now opens a passphrase prompt, syncs with the typed passphrase and stores it encrypted", async () => {
  let captured = null;
  const harness = loadAppUi({
    beforeAppUi(sandbox) {
      const real = sandbox.window.SbrOdds;
      sandbox.window.SbrOdds = {
        ...real,
        enrichGamesWithSbrOdds: async (games, settings, helpers) => {
          captured = { games, settings, helpers };
          return { ok: true, matched: 2, updated: 1, requests: 4, workerRequests: 4, workerRemaining: 99 };
        }
      };
    }
  });
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.scores = [{ id: "g1", sport: "basketball", league: "NBA", home: "BOS", away: "LAL", startTimestamp: Date.now() + 3600000, completed: false }];
  dispatch(getEl("btnSyncSbr"), "click");
  assert.equal(getEl("sbrPassModal").classList.contains("hidden"), false, "the passphrase prompt must open");
  assert.equal(getEl("sbrPassModal").classList.contains("flex"), true);
  assert.equal(getEl("sbrPassCountdown").textContent, "Skips automatically in 15s");
  getEl("sbrPassInput").value = "secret-pass-42";
  dispatch(getEl("btnSbrPassSync"), "click");
  await waitFor(() => captured !== null, 800);
  await settle(30);
  assert.equal(captured.settings.enableSbr, true);
  assert.equal(captured.settings.sbrProxyToken, "secret-pass-42");
  assert.equal(state.dataSettings.enableSbr, true);
  assert.equal(state.dataSettings.sbrProxyToken, "secret-pass-42");
  assert.equal(getEl("dsSbrToken").value, "secret-pass-42");
  assert.equal(getEl("sbrPassModal").classList.contains("hidden"), true, "prompt must close after Sync SBR");
  assert.equal(getEl("sbrPassInput").value, "", "prompt must clear the typed passphrase");
  assert.equal(state.providerSync.sbrWorker.status, "ok");
  assert.match(state.providerSync.sbrWorker.detail, /2 matched · 1 updated · 4 calls/);
  assert.match(getEl("sbrSyncFeedback").textContent, /SBR sync complete: 2 matched · 1 updated · 4 calls/);
  assert.equal(state.syncHealth.sbrResult.matched, 2);
  const rawSecret = harness.storage.map.get("apexquant_espn_dashboard_v3__secret_sbr_token") || "";
  assert.equal(JSON.parse(rawSecret).format, "sports-dashboard-secret-v2");
  assert.equal(rawSecret.includes("secret-pass-42"), false, "stored token must stay encrypted");
  const body = getEl("syncStatusPanelBody").innerHTML;
  assert.ok(body.includes("2 matched · 1 updated · 4 calls"));
  assert.equal(body.includes("secret-pass-42"), false, "the sync panel must never print the passphrase");
});

test("SBR sync failure does not store or enable the typed passphrase", async () => {
  const harness = loadAppUi({
    beforeAppUi(sandbox) {
      const real = sandbox.window.SbrOdds;
      sandbox.window.SbrOdds = {
        ...real,
        enrichGamesWithSbrOdds: async () => ({ ok: false, error: "HTTP 401 unauthorized", errors: 1, matched: 0, updated: 0, requests: 1 })
      };
    }
  });
  await waitReady(harness);
  const { getEl } = harness;
  const state = harness.sandbox.window.__QUANT_STATE__;
  state.dataSettings.enableSbr = false;
  state.dataSettings.sbrProxyToken = "previous-good-token";
  dispatch(getEl("btnSyncSbr"), "click");
  getEl("sbrPassInput").value = "wrong-pass";
  dispatch(getEl("btnSbrPassSync"), "click");
  await waitFor(() => /SBR sync failed/.test(getEl("sbrSyncFeedback").textContent), 800);
  await settle(30);
  assert.equal(state.dataSettings.enableSbr, false, "a failed sync must not enable SBR");
  assert.equal(state.dataSettings.sbrProxyToken, "previous-good-token", "a failed sync must keep the previous token");
  assert.equal(getEl("dsSbrToken").value, "", "the rejected passphrase must not be placed in the token field");
  assert.equal(harness.storage.map.has("apexquant_espn_dashboard_v3__secret_sbr_token"), false, "a failed sync must not store the passphrase");
  assert.match(getEl("sbrSyncFeedback").textContent, /passphrase was not saved/);
});

test("SBR sync reports when the validated passphrase could not be stored", async () => {
  const harness = loadAppUi({
    beforeAppUi(sandbox) {
      const real = sandbox.window.SbrOdds;
      sandbox.window.SbrOdds = {
        ...real,
        enrichGamesWithSbrOdds: async () => ({ ok: true, matched: 1, updated: 1, requests: 2 })
      };
    }
  });
  await waitReady(harness);
  const { getEl } = harness;
  const state = harness.sandbox.window.__QUANT_STATE__;
  const realSetItem = harness.storage.setItem;
  harness.storage.setItem = (k, v) => { if (String(k).includes("__secret_")) throw new Error("quota full"); realSetItem(k, v); };
  dispatch(getEl("btnSyncSbr"), "click");
  getEl("sbrPassInput").value = "good-but-unsaved";
  dispatch(getEl("btnSbrPassSync"), "click");
  await waitFor(() => /could not be saved/.test(getEl("sbrSyncFeedback").textContent), 800);
  assert.equal(state.providerSync.sbrWorker.status, "warn");
  assert.match(state.providerSync.sbrWorker.detail, /passphrase not saved/);
  assert.equal(harness.storage.map.has("apexquant_espn_dashboard_v3__secret_sbr_token"), false);
});

test("Sync SBR Now has a Skip button and skips with no SBR calls or token change", async () => {
  let calls = 0;
  const harness = loadAppUi({
    beforeAppUi(sandbox) {
      const real = sandbox.window.SbrOdds;
      sandbox.window.SbrOdds = {
        ...real,
        enrichGamesWithSbrOdds: async () => { calls += 1; return { ok: true, matched: 1, updated: 1, requests: 1 }; }
      };
    }
  });
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.dataSettings.sbrProxyToken = "";
  dispatch(getEl("btnSyncSbr"), "click");
  assert.equal(getEl("sbrPassModal").classList.contains("hidden"), false);
  dispatch(getEl("btnSbrPassSkip"), "click");
  await settle(30);
  assert.equal(calls, 0);
  assert.equal(state.dataSettings.enableSbr, false, "Skip must not enable SBR");
  assert.equal(state.dataSettings.sbrProxyToken, "", "Skip must not store a passphrase");
  assert.equal(getEl("sbrPassModal").classList.contains("hidden"), true);
  assert.match(getEl("sbrSyncFeedback").textContent, /SBR sync skipped/);

  // Submitting an empty passphrase also skips cleanly.
  dispatch(getEl("btnSyncSbr"), "click");
  getEl("sbrPassInput").value = "   ";
  dispatch(getEl("btnSbrPassSync"), "click");
  await settle(30);
  assert.equal(calls, 0);
  assert.equal(getEl("sbrPassModal").classList.contains("hidden"), true);
  assert.match(getEl("sbrSyncFeedback").textContent, /skipped: no passphrase entered/);
});

test("SBR passphrase prompt times out after 15 seconds and skips SBR sync", async () => {
  let calls = 0;
  const harness = loadAppUi({
    beforeAppUi(sandbox) {
      const real = sandbox.window.SbrOdds;
      sandbox.window.SbrOdds = {
        ...real,
        enrichGamesWithSbrOdds: async () => { calls += 1; return { ok: true, matched: 1, updated: 1, requests: 1 }; }
      };
    }
  });
  await waitReady(harness);
  const { sandbox, getEl } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  assert.equal(sandbox.window.AppUiSyncCenter.SBR_PASS_TIMEOUT_MS, 15000);
  const realSetTimeout = sandbox.setTimeout;
  const realSetInterval = sandbox.setInterval;
  const realClearTimeout = sandbox.clearTimeout;
  const realClearInterval = sandbox.clearInterval;
  let timeoutMs = 0;
  let timeoutFn = null;
  let intervalFn = null;
  sandbox.setTimeout = (fn, ms, ...args) => {
    if (ms === 15000) { timeoutMs = ms; timeoutFn = fn; return 9001; }
    return realSetTimeout(fn, ms, ...args);
  };
  sandbox.setInterval = (fn, ms, ...args) => {
    if (ms === 1000) { intervalFn = fn; return 9002; }
    return realSetInterval(fn, ms, ...args);
  };
  sandbox.clearTimeout = (id) => { if (id !== 9001) realClearTimeout(id); };
  sandbox.clearInterval = (id) => { if (id !== 9002) realClearInterval(id); };

  dispatch(getEl("btnSyncSbr"), "click");
  assert.equal(timeoutMs, 15000, "passphrase prompt must use a 15 second timeout");
  assert.equal(typeof timeoutFn, "function");
  assert.equal(getEl("sbrPassModal").classList.contains("hidden"), false);
  // Countdown updates each second without storing any passphrase.
  intervalFn();
  assert.equal(getEl("sbrPassCountdown").textContent, "Skips automatically in 14s");
  timeoutFn();
  await settle(30);
  assert.equal(calls, 0);
  assert.equal(state.dataSettings.enableSbr, false);
  assert.equal(state.dataSettings.sbrProxyToken, "");
  assert.equal(getEl("sbrPassModal").classList.contains("hidden"), true, "timeout must close the prompt");
  assert.match(getEl("sbrSyncFeedback").textContent, /timed out after 15 seconds/);
});
