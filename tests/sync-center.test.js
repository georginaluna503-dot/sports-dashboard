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
  state.syncHealth = {
    checkedAt: Date.now(),
    worker: { ok: true, service: "sportsdata-sharp-feed", version: "1.2.0", storage: "sqlite", durable: true, sharpFeedSource: "fly", generatedAt: new Date().toISOString(), lastRun: { ok: true, sharpCount: 2 }, sbrProxy: { configured: true } },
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
  assert.match(body, /0 Pinnacle player props \(missing: Pinnacle related feed exposes Game Props only\)/);
  assert.match(body, /Passphrase required/);
  assert.match(body, /storage sqlite/);
  assert.match(summary, /Pinnacle player props: 0 \(missing\)/);
  assert.match(summary, /Sources:/);
  assert.match(summary, /Databases:/);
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
          sharpMirror: { active: true, generatedAt: new Date().toISOString(), lastRun: { id: 7, ok: true, sharpCount: 3 } }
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
  assert.equal(state.syncHealth.fly.storage, "sqlite");
  assert.equal(state.syncHealth.dataverse.lastRun.gameCount, 22);
  const body = getEl("syncStatusPanelBody").innerHTML;
  assert.match(body, /sportsdata-sharp-feed v1\.2\.0/);
  assert.match(body, /22 games · 3 leagues ok/);
});

test("Sync SBR Now asks for a passphrase and syncs with it without printing it", async () => {
  const prompts = [];
  let captured = null;
  const harness = loadAppUi({
    beforeAppUi(sandbox) {
      sandbox.window.prompt = (msg) => { prompts.push(String(msg)); return "secret-pass-42"; };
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
  await waitFor(() => captured !== null, 800);
  await settle(20);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /passphrase/i);
  assert.equal(captured.settings.enableSbr, true);
  assert.equal(captured.settings.sbrProxyToken, "secret-pass-42");
  assert.equal(state.dataSettings.enableSbr, true);
  assert.equal(state.dataSettings.sbrProxyToken, "secret-pass-42");
  assert.equal(getEl("dsSbrToken").value, "secret-pass-42");
  assert.equal(state.providerSync.sbrWorker.status, "ok");
  assert.match(state.providerSync.sbrWorker.detail, /2 matched · 1 updated · 4 calls/);
  assert.match(getEl("sbrSyncFeedback").textContent, /SBR sync complete: 2 matched · 1 updated · 4 calls/);
  assert.equal(state.syncHealth.sbrResult.matched, 2);
  const body = getEl("syncStatusPanelBody").innerHTML;
  assert.ok(body.includes("2 matched · 1 updated · 4 calls"));
  assert.equal(body.includes("secret-pass-42"), false, "the sync panel must never print the passphrase");
});

test("Sync SBR Now cancels cleanly when the passphrase prompt is cancelled or empty", async () => {
  let calls = 0;
  let answer = null;
  const harness = loadAppUi({
    beforeAppUi(sandbox) {
      sandbox.window.prompt = () => answer;
      const real = sandbox.window.SbrOdds;
      sandbox.window.SbrOdds = {
        ...real,
        enrichGamesWithSbrOdds: async () => { calls += 1; return { ok: true, matched: 1, updated: 1, requests: 1 }; }
      };
    }
  });
  await waitReady(harness);
  const { getEl } = harness;
  dispatch(getEl("btnSyncSbr"), "click");
  await settle(20);
  assert.equal(calls, 0);
  assert.match(getEl("sbrSyncFeedback").textContent, /cancelled/);
  answer = "   ";
  dispatch(getEl("btnSyncSbr"), "click");
  await settle(20);
  assert.equal(calls, 0);
  assert.match(getEl("sbrSyncFeedback").textContent, /needs a passphrase/);
});
