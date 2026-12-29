"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");
const { loadAppUi, dispatch } = require("./app-ui-harness");

const root = path.join(__dirname, "..");

function loadDataFeeds(customState = {}) {
  const state = {
    scores: [], props: [], futures: [], providers: [],
    pregameSnapshots: {}, settings: {}, dataSettings: {}, filters: {},
    betBetterFeeds: {}, betLedger: [],
    ...customState
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, Promise, setTimeout, clearTimeout
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sandbox);
  const DF = sandbox.window.DataFeeds;
  DF.configure({ getState: () => state, log: () => {}, getQE: () => ({}) });
  return { DF, state };
}

function sharpEvent(id, start, t0, overrides = {}) {
  return {
    id,
    sport: "basketball",
    league: "NBA",
    awayFull: "Los Angeles Lakers",
    homeFull: "Boston Celtics",
    startTimestamp: start,
    statusState: "pre",
    status: "Scheduled",
    completed: false,
    sharpBenchmark: {
      provider: "Pinnacle",
      source: "sportsdata-worker",
      capturedAt: t0,
      fresh: true,
      opening: { capturedAt: t0 - 3600000, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
      closing: null,
      latest: { capturedAt: t0, homeMl: -180, awayMl: 160, spread: -4.5, total: 225.5 }
    },
    ...overrides
  };
}

test("sharp-only snapshots record Pinnacle open/latest and freeze a pregame close", () => {
  const { DF, state } = loadDataFeeds();
  const t0 = 1797000000000;
  const kickoff = t0 + 3600000;
  const pre = sharpEvent("sharp-1", kickoff, t0);
  assert.equal(DF.recordClientOddsSnapshots([pre], t0), 1);
  let snap = state.pregameSnapshots["sharp-1"];
  assert.ok(snap);
  assert.equal(snap.openSource, "Sharp Feed");
  assert.equal(snap.openHomeMl, null);
  assert.equal(snap.sharp.provider, "Pinnacle");
  assert.equal(snap.sharp.openHomeMl, -150);
  assert.equal(snap.sharp.latestHomeMl, -180);
  assert.equal(snap.sharp.latestTotal, 225.5);
  assert.equal(snap.frozen, false);

  const live = sharpEvent("sharp-1", kickoff, t0 + 600000, {
    statusState: "in",
    status: "In Progress",
    sharpBenchmark: {
      provider: "Pinnacle",
      source: "sportsdata-worker",
      capturedAt: t0 + 600000,
      fresh: false,
      opening: { capturedAt: t0 - 3600000, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
      closing: null,
      latest: { capturedAt: kickoff + 120000, homeMl: -900, awayMl: 600, spread: -9.5, total: 230 }
    }
  });
  assert.equal(DF.recordClientOddsSnapshots([live], t0 + 600000), 1);
  snap = state.pregameSnapshots["sharp-1"];
  assert.equal(snap.frozen, true);
  assert.equal(snap.sharp.latestHomeMl, -900);
  // Post-start latest (start + 120s) is not frozen as the closing line.
  assert.equal(snap.sharp.closeHomeMl, null);
  assert.equal(snap.sharp.clv.homeClvPct, null);
  const recs = DF.getClientClvRecords();
  assert.equal(recs.length, 1);
  assert.equal(recs[0].sharpCloseHomeMl, null);
  assert.equal(recs[0].sharpHomeClvPct, null);
  assert.equal(recs[0].sharpFrozen, false);
  assert.equal(DF.getClientClvSummary().sharpGames, 0);
});

test("sharp CLV freezes pregame latest, computes no-vig CLV and exposes records/summary", () => {
  const { DF, state } = loadDataFeeds();
  const t0 = 1797000000000;
  const kickoff = t0 + 3600000;
  const pre = sharpEvent("sharp-2", kickoff, t0);
  DF.recordClientOddsSnapshots([pre], t0);

  // Feed latest still has the pregame timestamp when the game goes live.
  const live = sharpEvent("sharp-2", kickoff, t0 + 600000, {
    statusState: "in",
    status: "In Progress",
    sharpBenchmark: {
      provider: "Pinnacle",
      source: "sportsdata-worker",
      capturedAt: t0 + 600000,
      fresh: false,
      opening: { capturedAt: t0 - 3600000, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
      closing: null,
      latest: { capturedAt: t0 + 30000, homeMl: -190, awayMl: 170, spread: -4.5, total: 226.5 }
    }
  });
  DF.recordClientOddsSnapshots([live], t0 + 600000);
  const snap = state.pregameSnapshots["sharp-2"];
  assert.equal(snap.frozen, true);
  assert.equal(snap.sharp.closeHomeMl, -190);
  assert.equal(snap.sharp.closeAwayMl, 170);
  assert.equal(snap.sharp.closeSpread, -4.5);
  assert.equal(snap.sharp.closeTotal, 226.5);
  assert.ok(snap.sharp.clv.homeClvPct > 4 && snap.sharp.clv.homeClvPct < 9);
  assert.ok(snap.sharp.clv.awayClvPct < -4 && snap.sharp.clv.awayClvPct > -9);

  const recs = DF.getClientClvRecords();
  assert.equal(recs.length, 1);
  const rec = recs[0];
  assert.equal(rec.gameId, "sharp-2");
  assert.equal(rec.sharpProvider, "Pinnacle");
  assert.equal(rec.sharpOpenHomeMl, -150);
  assert.equal(rec.sharpOpenAwayMl, 130);
  assert.equal(rec.sharpCloseHomeMl, -190);
  assert.equal(rec.sharpCloseAwayMl, 170);
  assert.equal(rec.sharpHomeClvPct, snap.sharp.clv.homeClvPct);
  assert.equal(rec.sharpAwayClvPct, snap.sharp.clv.awayClvPct);
  assert.equal(rec.sharpFrozen, true);
  assert.equal(rec.openHomeMl, null);
  assert.equal(rec.awayClvPct, null);

  const summary = DF.getClientClvSummary();
  assert.equal(summary.totalGames, 1);
  assert.equal(summary.sharpGames, 1);
  assert.equal(summary.sharpFrozenClosingLines, 1);
  assert.ok(summary.avgAbsSharpMlMovePct > 4 && summary.avgAbsSharpMlMovePct < 9);
  assert.equal(summary.avgAbsMlMovePct, 0);
});

test("sharp benchmark entering the CLV archive adds a Pinnacle row without duplicates", async () => {
  const { DF } = loadDataFeeds();
  const t0 = 1797000000000;
  const kickoff = t0 + 3600000;
  const ev = sharpEvent("sharp-archive-1", kickoff, t0, {
    allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -195, awayMl: 165, spread: -4.5, overUnder: 225.5 }]
  });
  await DF.recordPointInTimeOddsSnapshot(ev, t0);
  let rows = await DF.getClvArchiveRows({ eventId: "sharp-archive-1" });
  const pinn = rows.filter(r => r.providerId === "pinnacle");
  assert.equal(pinn.length, 1);
  assert.equal(pinn[0].providerName, "Pinnacle");
  assert.equal(pinn[0].source, "sportsdata-worker");
  assert.equal(pinn[0].homeMl, -180);
  assert.equal(pinn[0].awayMl, 160);
  assert.equal(pinn[0].spread, -4.5);
  assert.equal(pinn[0].total, 225.5);
  assert.equal(pinn[0].kind, "tick");

  const closed = sharpEvent("sharp-archive-1", kickoff, kickoff + 600000, {
    statusState: "post",
    status: "Final",
    completed: true,
    allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -200, awayMl: 170, spread: -5, overUnder: 227 }],
    sharpBenchmark: {
      provider: "Pinnacle",
      source: "sportsdata-worker",
      capturedAt: kickoff + 600000,
      fresh: false,
      opening: { capturedAt: t0 - 3600000, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
      closing: { capturedAt: kickoff - 60000, homeMl: -190, awayMl: 170, spread: -4.5, total: 226.5 },
      latest: { capturedAt: kickoff - 60000, homeMl: -190, awayMl: 170, spread: -4.5, total: 226.5 }
    }
  });
  await DF.recordPointInTimeOddsSnapshot(closed, kickoff + 600000);
  rows = await DF.getClvArchiveRows({ eventId: "sharp-archive-1" });
  const closes = rows.filter(r => r.providerId === "pinnacle" && r.kind === "close");
  assert.equal(closes.length, 1);
  assert.equal(closes[0].homeMl, -190);
  assert.equal(closes[0].awayMl, 170);
  assert.equal(closes[0].frozen, true);

  const existing = sharpEvent("sharp-archive-2", kickoff, t0, {
    allOdds: [
      { providerId: "pinnacle", providerName: "Pinnacle", homeMl: -185, awayMl: 165, spread: -4.5, overUnder: 225.5 },
      { providerId: "58", providerName: "ESPN BET", homeMl: -195, awayMl: 165, spread: -4.5, overUnder: 225.5 }
    ]
  });
  await DF.recordPointInTimeOddsSnapshot(existing, t0);
  const rows2 = await DF.getClvArchiveRows({ eventId: "sharp-archive-2" });
  const existingPinn = rows2.filter(r => r.providerId === "pinnacle");
  assert.equal(existingPinn.length, 1);
  assert.equal(existingPinn[0].homeMl, -185);
});

test("Data Providers settings sync, save and reset the sharp feed fields", () => {
  const app = loadAppUi();
  const { sandbox, getEl } = app;
  const state = sandbox.window.__QUANT_STATE__;
  assert.equal(state.dataSettings.enableSharpFeed, true);
  assert.equal(state.dataSettings.sharpFeedUrl, "https://br-damp-sun-bngcps21-sharpfeed.compute.c-10.us-east-2.aws.neon.tech");
  assert.equal(state.providerSync.sharpFeed.detail, "Neon Sharp Feed");

  getEl("dsEnableSharpFeed").checked = false;
  getEl("dsSharpFeedUrl").value = "  https://w.example  ";
  dispatch(getEl("btnSaveDataSettings"), "click");
  assert.equal(state.dataSettings.enableSharpFeed, false);
  assert.equal(state.dataSettings.sharpFeedUrl, "https://w.example");

  dispatch(getEl("btnResetDataSettings"), "click");
  assert.equal(state.dataSettings.enableSharpFeed, true);
  assert.equal(state.dataSettings.sharpFeedUrl, "https://br-damp-sun-bngcps21-sharpfeed.compute.c-10.us-east-2.aws.neon.tech");
  assert.equal(getEl("dsEnableSharpFeed").checked, true);
  assert.equal(getEl("dsSharpFeedUrl").value, "https://br-damp-sun-bngcps21-sharpfeed.compute.c-10.us-east-2.aws.neon.tech");

  getEl("dsEnableSharpFeed").checked = false;
  getEl("dsSharpFeedUrl").value = "https://w2.example";
  dispatch(getEl("btnSaveDataSettings"), "click");
  assert.equal(state.dataSettings.sharpFeedUrl, "https://w2.example");
  dispatch(getEl("btnResetDataSettings"), "click");
  assert.equal(getEl("dsEnableSharpFeed").checked, true);
  assert.equal(getEl("dsSharpFeedUrl").value, "https://br-damp-sun-bngcps21-sharpfeed.compute.c-10.us-east-2.aws.neon.tech");
});

test("browser sharp CLV uses three-way no-vig math matching the Worker", async () => {
  const { DF, state } = loadDataFeeds();
  const P = await import(pathToFileURL(path.join(root, "sportsdata-worker", "providers.mjs")).href);
  const t0 = 1797000000000;
  const kickoff = t0 + 3600000;
  assert.equal(typeof DF.computeSharpClv, "function");
  const open = { homeMl: 120, awayMl: 230, drawMl: 260 };
  const close = { homeMl: 100, awayMl: 250, drawMl: 280 };
  const workerClv = P.computeClvPct(open, close);
  const browserClv = DF.computeSharpClv({
    openHomeMl: open.homeMl, openAwayMl: open.awayMl, openDrawMl: open.drawMl,
    closeHomeMl: close.homeMl, closeAwayMl: close.awayMl, closeDrawMl: close.drawMl
  });
  assert.equal(browserClv.homeClvPct, workerClv.homeClvPct);
  assert.equal(browserClv.awayClvPct, workerClv.awayClvPct);
  assert.equal(browserClv.drawClvPct, workerClv.drawClvPct);
  assert.ok(browserClv.drawClvPct < 0);
  const twoWay = DF.computeSharpClv({ openHomeMl: -150, openAwayMl: 130, closeHomeMl: -180, closeAwayMl: 160 });
  assert.equal(twoWay.drawClvPct, null);

  const ev = sharpEvent("soccer-1", kickoff, t0, {
    sport: "soccer", league: "EPL", awayFull: "Arsenal", homeFull: "Chelsea",
    sharpBenchmark: {
      provider: "Pinnacle", source: "sportsdata-worker", capturedAt: t0, fresh: true,
      opening: { capturedAt: t0 - 3600000, homeMl: 120, awayMl: 230, drawMl: 260, spread: -0.5, total: 2.5 },
      closing: null,
      latest: { capturedAt: t0, homeMl: 100, awayMl: 250, drawMl: 280, spread: -0.5, total: 2.5 }
    }
  });
  DF.recordClientOddsSnapshots([ev], t0);
  let snap = state.pregameSnapshots["soccer-1"];
  assert.equal(snap.sharp.openDrawMl, 260);
  assert.equal(snap.sharp.latestDrawMl, 280);
  const liveEv = { ...ev, statusState: "in", status: "In Progress", sharpBenchmark: { ...ev.sharpBenchmark, capturedAt: t0 + 600000, fresh: false } };
  DF.recordClientOddsSnapshots([liveEv], t0 + 600000);
  snap = state.pregameSnapshots["soccer-1"];
  assert.equal(snap.sharp.closeDrawMl, 280);
  assert.equal(snap.sharp.clv.drawClvPct, workerClv.drawClvPct);
  const rec = DF.getClientClvRecords().find(r => r.gameId === "soccer-1");
  assert.equal(rec.sharpOpenDrawMl, 260);
  assert.equal(rec.sharpCloseDrawMl, 280);
  assert.equal(rec.sharpDrawClvPct, workerClv.drawClvPct);
});

test("known kickoff with missing sharp latest timestamp does not freeze an unverified close", () => {
  const { DF, state } = loadDataFeeds();
  const t0 = 1797000000000;
  const kickoff = t0 + 3600000;
  const seenAt = kickoff + 300000;
  const ev = sharpEvent("sharp-missing-ts", kickoff, seenAt, {
    statusState: "in", status: "In Progress",
    sharpBenchmark: {
      provider: "Pinnacle", source: "sportsdata-worker", capturedAt: null, fresh: false,
      opening: { capturedAt: t0, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
      closing: null,
      latest: { capturedAt: null, homeMl: -900, awayMl: 600, spread: -9.5, total: 230 }
    }
  });
  assert.equal(DF.recordClientOddsSnapshots([ev], seenAt), 1);
  const snap = state.pregameSnapshots["sharp-missing-ts"];
  assert.equal(snap.frozen, true);
  assert.equal(snap.sharp.latestHomeMl, -900);
  assert.equal(snap.sharp.closeHomeMl, null);
  assert.equal(snap.sharp.closeAwayMl, null);
  assert.equal(snap.sharp.clv.homeClvPct, null);
  assert.equal(snap.openTs, t0);

  const pre = sharpEvent("sharp-missing-ts-existing", kickoff, t0);
  DF.recordClientOddsSnapshots([pre], t0);
  const lateEv = sharpEvent("sharp-missing-ts-existing", kickoff, seenAt, {
    statusState: "in", status: "In Progress",
    sharpBenchmark: {
      provider: "Pinnacle", source: "sportsdata-worker", capturedAt: null, fresh: false,
      opening: { capturedAt: t0 - 3600000, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
      closing: null,
      latest: { capturedAt: null, homeMl: -900, awayMl: 600, spread: -9.5, total: 230 }
    }
  });
  DF.recordClientOddsSnapshots([lateEv], seenAt);
  const kept = state.pregameSnapshots["sharp-missing-ts-existing"];
  assert.equal(kept.frozen, true);
  assert.equal(kept.sharp.latestTs, t0, "unverified untimestamped line must not replace a trusted latest timestamp");
  assert.equal(kept.sharp.latestHomeMl, -180);
  assert.equal(kept.sharp.closeHomeMl, -180);
  assert.ok(kept.sharp.clv.homeClvPct > 4);
});

test("post-kickoff sharp-only snapshot uses Worker pregame opening and is usable", () => {
  const { DF, state } = loadDataFeeds();
  const t0 = 1797000000000;
  const kickoff = t0 + 3600000;
  const seenAt = kickoff + 300000;
  const ev = sharpEvent("sharp-late-seen", kickoff, seenAt, {
    statusState: "in", status: "In Progress",
    sharpBenchmark: {
      provider: "Pinnacle", source: "sportsdata-worker", capturedAt: seenAt, fresh: false,
      opening: { capturedAt: t0, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
      closing: null,
      latest: { capturedAt: kickoff - 120000, homeMl: -190, awayMl: 170, spread: -4.5, total: 226.5 }
    }
  });
  assert.equal(DF.recordClientOddsSnapshots([ev], seenAt), 1);
  const snap = state.pregameSnapshots["sharp-late-seen"];
  assert.equal(snap.frozen, true);
  assert.equal(snap.openSource, "Sharp Feed");
  assert.equal(snap.openTs, t0);
  assert.equal(snap.sharp.closeHomeMl, -190);
  assert.ok(snap.sharp.clv.homeClvPct > 4);
  const recs = DF.getClientClvRecords();
  assert.equal(recs.length, 1);
  assert.equal(recs[0].gameId, "sharp-late-seen");
  assert.equal(recs[0].sharpFrozen, true);
  assert.ok(recs[0].sharpHomeClvPct > 4);
  const summary = DF.getClientClvSummary();
  assert.equal(summary.totalGames, 1);
  assert.equal(summary.sharpGames, 1);
});

test("CLV archive never stores an unverified post-start sharp line as close", async () => {
  const { DF } = loadDataFeeds();
  const t0 = 1797000000000;
  const kickoff = t0 + 3600000;
  const unsafe = sharpEvent("sharp-archive-unsafe", kickoff, kickoff + 600000, {
    statusState: "post", status: "Final", completed: true,
    allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -200, awayMl: 170, spread: -5, overUnder: 227 }],
    sharpBenchmark: {
      provider: "Pinnacle", source: "sportsdata-worker", capturedAt: kickoff + 600000, fresh: false,
      opening: { capturedAt: t0 - 3600000, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
      closing: null,
      latest: { capturedAt: kickoff + 120000, homeMl: -900, awayMl: 600, spread: -9.5, total: 230 }
    }
  });
  await DF.recordPointInTimeOddsSnapshot(unsafe, kickoff + 600000);
  let rows = await DF.getClvArchiveRows({ eventId: "sharp-archive-unsafe" });
  assert.equal(rows.filter(r => r.providerId === "pinnacle" && r.kind === "close").length, 0);
  assert.equal(rows.filter(r => r.providerId === "pinnacle" && r.homeMl === -900).length, 0);

  const safe = sharpEvent("sharp-archive-safe", kickoff, kickoff + 600000, {
    statusState: "post", status: "Final", completed: true,
    allOdds: [{ providerId: "58", providerName: "ESPN BET", homeMl: -200, awayMl: 170, spread: -5, overUnder: 227 }],
    sharpBenchmark: {
      provider: "Pinnacle", source: "sportsdata-worker", capturedAt: kickoff + 600000, fresh: false,
      opening: { capturedAt: t0 - 3600000, homeMl: -150, awayMl: 130, spread: -3.5, total: 224.5 },
      closing: null,
      latest: { capturedAt: kickoff - 30000, homeMl: -190, awayMl: 170, spread: -4.5, total: 226.5 }
    }
  });
  await DF.recordPointInTimeOddsSnapshot(safe, kickoff + 600000);
  rows = await DF.getClvArchiveRows({ eventId: "sharp-archive-safe" });
  const closes = rows.filter(r => r.providerId === "pinnacle" && r.kind === "close");
  assert.equal(closes.length, 1);
  assert.equal(closes[0].homeMl, -190);
  assert.equal(closes[0].awayMl, 170);
});
