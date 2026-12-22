"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { loadAppUi, waitReady, gameFixture, propFixture } = require("./app-ui-harness");
const seed = require("../espn-archive-seed.js");

const root = path.join(__dirname, "..");

describe("Intelligence UI wiring & navigation", () => {
  it("ships the Intelligence tab, mobile nav, versioned scripts and renderer hooks", () => {
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    const render = fs.readFileSync(path.join(root, "app-ui-render.js"), "utf8");
    const modals = fs.readFileSync(path.join(root, "app-ui-modals.js"), "utf8");
    const markets = fs.readFileSync(path.join(root, "app-renderers-markets.js"), "utf8");
    for (const id of [
      "tab-intel", "intelSectionMarket", "intelSectionModels", "intelSectionLive", "intelSectionWatchlist",
      "intelSectionExplain", "intelSectionProps", "intelSectionArchive", "intelLeadershipBox", "intelDevigBox",
      "intelConflictsBox", "intelShadowBox", "intelReliabilityBox", "intelLiveBox", "intelWatchlistBox",
      "intelExplainBox", "intelPropCorrBox", "intelArchiveBox", "intelArchiveStatus", "intelWatchlistStatus",
      "ledgerRoiBand", "ledgerClvBand", "ledgerSampleGate", "riskViewSampleGate", "btRoiUncertainty",
      "mobileBottomNav", "fileIntelArchiveImport"
    ]) assert.ok(html.includes(`id="${id}"`), `index.html must include #${id}`);
    assert.ok(html.includes('data-tab="intel"'), "Intelligence nav button required");
    assert.ok(html.includes('data-mobile-tab="intel"'), "mobile nav must include Intelligence");
    assert.ok(html.includes('data-intel-section="archive"'), "intel subnav required");
    const bundle = fs.readFileSync(path.join(root, "app.bundle.js"), "utf8");
    assert.ok(html.includes("./app.bundle.js?v="));
    assert.ok(bundle.includes("/* === app-renderers-intel.js === */"));
    assert.ok(bundle.includes("/* === app-ui-intel.js === */"));
    assert.ok(bundle.includes("/* === odds-archive-store.js === */"));
    assert.ok(html.includes("#mobileBottomNav"), "mobile bottom nav CSS required");
    assert.ok(render.includes('"lab", "ledger", "sources", "intel"'), "intel tab must be toggled in renderer");
    assert.ok(render.includes('state.activeTab === "intel"'));
    for (const cls of ["btn-watch-game", "btn-explain-market"]) assert.ok(modals.includes(cls));
    for (const cls of ["btn-watch-prop", "btn-explain-prop"]) assert.ok(modals.includes(cls));
    assert.ok(markets.includes("btn-explain-market") && markets.includes("btn-explain-prop"));
    assert.ok(markets.includes("data-explain-game-id") && markets.includes("data-explain-prop-id"));
  });

  it("boots the app, renders every Intelligence section and keeps failures isolated", async () => {
    const app = loadAppUi();
    assert.equal(await waitReady(app), true, "app should finish booting");
    const { sandbox } = app;
    assert.equal(typeof sandbox.AppUiIntel, "object");
    assert.equal(typeof sandbox.AppRenderersIntel, "object");
    const state = sandbox.__QUANT_STATE__;
    state.activeTab = "intel";
    state.scores = [gameFixture()];
    state.props = [propFixture()];
    sandbox.renderAll();
    assert.equal(app.getEl("tab-intel").classList.contains("hidden"), false);
    assert.match(app.getEl("intelLeadershipBox").innerHTML, /Book Leadership/);
    assert.match(app.getEl("intelDevigBox").innerHTML, /De-vig/);
    assert.match(app.getEl("intelConflictsBox").innerHTML, /Cross-Market Conflict/);
    assert.match(app.getEl("intelShadowBox").innerHTML, /Champion \/ Challenger/);
    assert.match(app.getEl("intelReliabilityBox").innerHTML, /Reliability Gates/);
    assert.match(app.getEl("intelLiveBox").innerHTML, /Live Win Probability/);
    assert.match(app.getEl("intelWatchlistBox").innerHTML, /Watchlist &amp; Local Alerts/);
    assert.match(app.getEl("intelExplainBox").innerHTML, /Why This Pick/);
    assert.match(app.getEl("intelPropCorrBox").innerHTML, /Empirical Prop Correlations/);
    assert.match(app.getEl("intelArchiveBox").innerHTML, /Archive Retention/);
    assert.match(app.getEl("intelLastRendered").textContent, /Updated/);
    const sections = [["models", "intelSectionModels"], ["live", "intelSectionLive"], ["watchlist", "intelSectionWatchlist"], ["explain", "intelSectionExplain"], ["props", "intelSectionProps"], ["archive", "intelSectionArchive"], ["market", "intelSectionMarket"]];
    for (const [key, id] of sections) {
      sandbox.AppUiIntel.setSection(key);
      assert.equal(state.activeTab, "intel");
      assert.equal(state.intelSection, key);
      assert.equal(app.getEl(id).classList.contains("hidden"), false, `${id} should be visible for ${key}`);
      for (const [, otherId] of sections) if (otherId !== id) assert.equal(app.getEl(otherId).classList.contains("hidden"), true, `${otherId} should hide for ${key}`);
    }
  });

  it("labels local-only Book Leadership and shows sport-suffixed NCAA de-vig rows without wrapping", async () => {
    const app = loadAppUi();
    assert.equal(await waitReady(app), true);
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    state.activeTab = "intel";
    state.sharpFeed = { transitionCount: 41926, events: [] };
    const group = (samples) => ({ samples, powerK: 1.07, meanHold: 0.0385, medianHold: 0.0385, reliable: true });
    state.intelAnalytics = {
      profile: {
        global: group(305),
        books: {},
        leagues: {
          "basketball|NCAA": { ...group(52), label: "NCAA" },
          "football|NCAA": { ...group(18), label: "NCAA" },
          "basketball|NCAAB": { ...group(5), label: "NCAAB" }
        }
      },
      leadership: {
        eventCount: 930, transitionCount: 47, openCloseEventCount: 0,
        thresholds: { minEvents: 8 }, books: [{ book: "Pinnacle", quotes: 197, events: 106, leadRate: 1, leadMoves: 47, transitions: 47, followRate: 0, closingAgreeRate: null, closingMoves: 0, weight: 1.96, tier: "LEADER" }]
      }
    };
    sandbox.renderAll();
    const leadership = app.getEl("intelLeadershipBox").innerHTML;
    assert.match(leadership, /Local archive only: 930 events · 47 transitions/);
    assert.match(leadership, /41,926 single-book transitions/);
    assert.match(leadership, /do not identify a leading book and are not used here/);
    const devig = app.getEl("intelDevigBox").innerHTML;
    assert.match(devig, /NCAA \(basketball\)/);
    assert.match(devig, /NCAA \(football\)/);
    assert.ok(devig.includes('<span class="whitespace-nowrap font-semibold text-white">NCAAB</span>'), "NCAAB must stay on one line");
    assert.equal(devig.includes("NCAAB (basketball)"), false, "unique league labels must not get a sport suffix");
  });

  it("watches games/props locally, routes Why buttons and shows attribution", async () => {
    const app = loadAppUi();
    assert.equal(await waitReady(app), true);
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    state.scores = [gameFixture()];
    state.props = [propFixture()];
    state.activeTab = "markets";
    state.settings.minEdge = -100; // show all fixtures regardless of the positive default edge filter
    sandbox.renderAll();
    assert.ok(app.getEl("marketsTableBody").innerHTML.includes("btn-explain-market"), "market rows must expose Why buttons");
    assert.ok(app.getEl("marketsTableBody").innerHTML.includes("data-explain-game-id"), "Why button must carry game id");

    const w1 = sandbox.AppUiIntel.toggleWatchGame("g-modal-1");
    assert.equal(w1.added, true);
    assert.equal(state.watchlist.length, 1);
    assert.ok(app.storage.getItem("sa_watchlist_v1").includes("g-modal-1"), "watchlist persists to localStorage");
    const w2 = sandbox.AppUiIntel.toggleWatchGame("g-modal-1");
    assert.equal(w2.added, false);
    assert.equal(state.watchlist.length, 0);
    sandbox.AppUiIntel.toggleWatchProp("prop-1");
    assert.equal(state.watchlist.length, 1);
    assert.equal(state.watchlist[0].kind, "prop");
    sandbox.AppUiIntel.removeWatchKey("prop:prop-1");
    assert.equal(state.watchlist.length, 0);
    sandbox.AppUiIntel.toggleWatchProp("prop-1");
    sandbox.AppUiIntel.clearWatchlist();
    assert.equal(state.watchlist.length, 0);

    sandbox.AppUiIntel.showExplain("prop", "prop-1");
    assert.equal(state.intelExplain.kind, "prop");
    assert.equal(state.intelExplain.id, "prop-1");
    assert.equal(state.activeTab, "intel");
    assert.equal(state.intelSection, "explain");
    assert.match(app.getEl("intelExplainBox").innerHTML, /Jayson Tatum|not in the current evaluation/);

    // Delegated click from a market row Why button routes through AppUiIntel.
    state.activeTab = "markets";
    sandbox.renderAll();
    const ev = {
      target: { closest: (sel) => (sel === ".btn-explain-market" ? { dataset: { explainGameId: "g-modal-1" } } : null) },
      stopPropagation() {}
    };
    const handlers = app.getEl("marketsTableBody").listeners.get("click") || [];
    assert.ok(handlers.length > 0, "markets table must have a click handler");
    for (const fn of handlers) fn(ev);
    assert.equal(state.intelExplain.kind, "market");
    assert.equal(state.intelExplain.id, "g-modal-1");
    assert.equal(state.intelSection, "explain");
  });

  it("shows the same-game copula summary as group context in the prop attribution view", async () => {
    const app = loadAppUi();
    assert.equal(await waitReady(app), true);
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    const copula = { gameId: "sgp-game-1", legCount: 3, jointWinProb: 0.41, independentProb: 0.3, copulaLiftPct: 36.7, copulaFamily: "STUDENT_T", trials: 1000 };
    state.props = [
      propFixture({ id: "sgp-prop-1", gameId: "sgp-game-1", sgpCopula: copula }),
      propFixture({ id: "plain-prop-1", gameId: "other-game-1" })
    ];
    sandbox.AppUiIntel.showExplain("prop", "sgp-prop-1");
    const html = app.getEl("intelExplainBox").innerHTML;
    assert.match(html, /Same-game copula \(group context\)/, "prop attribution must label the copula as group context");
    assert.match(html, /NEUTRAL/, "copula context must render as a neutral factor");
    assert.match(html, /3 legs/);
    assert.match(html, /Joint 41\.0% vs indep 30\.0%/);
    assert.match(html, /Lift \+36\.7%/);
    assert.match(html, /STUDENT_T/);
    assert.match(html, /1000 trials/);
    sandbox.AppUiIntel.showExplain("prop", "plain-prop-1");
    const plainHtml = app.getEl("intelExplainBox").innerHTML;
    assert.match(plainHtml, /Jayson Tatum/);
    assert.ok(!/Same-game copula/i.test(plainHtml), "props without a copula summary must not show one");
  });

  it("evaluates watchlist alerts on every render, not only on the Intelligence tab", async () => {
    const app = loadAppUi();
    assert.equal(await waitReady(app), true);
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    state.activeTab = "markets";
    state.scores = [gameFixture()];
    sandbox.renderAll();
    sandbox.AppUiIntel.toggleWatchGame("g-modal-1");
    assert.equal(state.watchlist.length, 1);
    state.activeTab = "markets";
    state.scores = [gameFixture({ homeSpread: -6, overUnder: 227 })];
    sandbox.renderAll();
    assert.equal(state.activeTab, "markets");
    assert.ok(Array.isArray(state._lastAlerts) && state._lastAlerts.length > 0, "alerts must evaluate on non-Intel tabs");
    assert.ok(state._lastAlerts.some(a => a.type === "line_move"), "spread/total move alert expected");
    state.activeTab = "intel";
    state.intelSection = "watchlist";
    sandbox.renderAll();
    assert.match(app.getEl("intelWatchlistBox").innerHTML, /Spread moved/);
  });

  it("attributes the actual best market and uses true spread no-vig probability", async () => {
    const app = loadAppUi();
    assert.equal(await waitReady(app), true);
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    state.scores = [gameFixture({ id: "spread-only", hasRealMl: false, homeMl: null, awayMl: null, homeSpread: -4.5, homeSpreadOdds: -110, awaySpreadOdds: -110, overUnder: 225.5, allOdds: [], sport: "basketball", league: "NBA" })];
    state.activeTab = "intel";
    sandbox.renderAll();
    const row = (state._lastEvaluatedMarkets || []).find(m => m.id === "spread-only");
    assert.ok(row, "spread-only game must be evaluated");
    assert.equal(row.hasMlLine, false);
    assert.equal(row.bestIsSpread, true);
    assert.equal(row.spRecNoVig, 0.5, "true no-vig spread probability must be returned on the row");
    sandbox.AppUiIntel.showExplain("market", row.id);
    const html = app.getEl("intelExplainBox").innerHTML;
    assert.match(html, /Spread \+4\.5/, "attribution title must describe the spread pick");
    assert.match(html, /Market No-Vig/);
    assert.match(html, /50\.0%/, "spread attribution must use de-vig 50.0%, not raw implied 52.4%");
    assert.ok(!/52\.4%/.test(html), "raw implied price must not be labelled no-vig");
  });

  it("imports, retains, prunes, exports archives and exposes ledger uncertainty bands", async () => {
    const app = loadAppUi();
    assert.equal(await waitReady(app), true);
    const { sandbox } = app;
    const state = sandbox.__QUANT_STATE__;
    const now = Date.now();
    const records = seed.records.slice(0, 25).map((r, i) => {
      const c = JSON.parse(JSON.stringify(r));
      c.archiveId = `ui-imp-${i}`; c.eventId = `ui-imp-event-${i}`; c.capturedAtMs = now - (i === 0 ? 45 : 1) * 86400000;
      return c;
    });
    const added = await sandbox.AppUiIntel.importArchivePayload({ records });
    assert.equal(added, 25);
    assert.match(app.getEl("intelArchiveStatus").textContent, /Imported 25 new record/);
    assert.ok(state.intelAnalytics && state.intelAnalytics.sampleRecords === 25, "analytics must refresh after import");
    const bad = await sandbox.AppUiIntel.importArchivePayload(null);
    assert.equal(bad, null);
    assert.match(app.getEl("intelArchiveStatus").textContent, /Import failed/);

    app.getEl("inputArchiveMaxAgeDays").value = "30";
    app.getEl("inputArchiveMaxRecords").value = "5";
    app.getEl("chkArchiveAutoPrune").checked = true;
    sandbox.AppUiIntel.saveRetentionFromInputs();
    assert.equal(state.dataSettings.archiveRetention.maxAgeDays, 30);
    assert.equal(state.dataSettings.archiveRetention.maxRecords, 5);
    const pruned = await sandbox.AppUiIntel.pruneArchiveNow();
    assert.ok(pruned.removed >= 20, "age + cap pruning must trim imported records");
    assert.equal(pruned.remaining, 5);
    assert.match(app.getEl("intelArchiveStatus").textContent, /Pruned/);
    const quota = await sandbox.AppUiIntel.refreshQuota(false);
    assert.equal(quota.records, 5);
    state.intelSection = "archive";
    state.activeTab = "intel";
    sandbox.renderAll();
    assert.match(app.getEl("intelArchiveBox").innerHTML, /5 \/ 5|Archive Retention/);
    const exported = await sandbox.AppUiIntel.exportArchiveJson();
    assert.equal(exported.records.length, 5);
    assert.equal(app.createdElements.some(el => el.download && /odds-archive-/.test(el.download)), true, "export must trigger a JSON download");
    // Emptying the archive must clear active de-vig/leadership state and cached analytics.
    assert.ok(state.intelAnalytics && state.intelAnalytics.sampleRecords === 5);
    await sandbox.OddsArchive.clearArchive();
    await sandbox.AppUiIntel.refreshAnalyticsFromArchive(false);
    assert.equal(sandbox.ArchiveAnalytics.getActiveProfile(), null);
    assert.equal(sandbox.ArchiveAnalytics.getActiveLeadership(), null);
    assert.equal(state.intelAnalytics, null, "controller must clear cached analytics when the archive empties");
    assert.equal(state._archiveRecords.length, 0);
    sandbox.renderAll();
    assert.match(app.getEl("intelArchiveBox").innerHTML, /Archive Retention/);

    state.activeTab = "ledger";
    state.betLedger = Array.from({ length: 10 }, (_, i) => ({
      id: `b-${i}`, sport: "basketball", league: "NBA", type: "ML", market: "Moneyline", odds: -110,
      status: i % 2 ? "LOSS" : "WIN", stakeUnits: 1, pnlUnits: i % 2 ? -1 : 1.2, clvPct: i % 2 ? -2 : 3
    }));
    sandbox.renderAll();
    assert.match(app.getEl("ledgerRoiBand").textContent, /±.*n=10/);
    assert.match(app.getEl("ledgerClvBand").textContent, /±.*n=10/);
    assert.match(app.getEl("ledgerSampleGate").textContent, /SMALL \(n=10\/100, power FAILED/);
    assert.match(app.getEl("riskViewSampleGate").textContent, /SMALL \(n=10\/100, power FAILED/);
  });
});
