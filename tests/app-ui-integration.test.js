"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  dispatch, settle, loadAppUi, gameFixture
} = require("./app-ui-harness");

describe("App UI integration (DOM stub)", () => {
  it("loads the full script stack and opens/sorts/closes the odds modal from a market row click", async () => {
    const { sandbox, getEl, document } = loadAppUi();
    assert.equal(typeof sandbox.window.renderAll, "function");
    assert.equal(typeof sandbox.window.AppUI.renderKpi, "function");
    await settle(30);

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
    const { sandbox, getEl, intervals, fetchCalls } = loadAppUi();
    await settle(30);
    const state = sandbox.window.__QUANT_STATE__;
    state.liveAutoRefresh = true;
    state.activeTab = "live";
    state.autoRefreshOn = false;
    const countdown = intervals.find((i) => i.ms === 1000);
    assert.ok(countdown, "expected the 1s live countdown interval to be registered");
    assert.doesNotThrow(() => countdown.fn());
    assert.equal(getEl("liveCountdownBadge").textContent, "Next: 59s");

    const btn = getEl("btnRefreshLiveScores");
    const fetchBefore = fetchCalls.length;
    assert.doesNotThrow(() => dispatch(btn, "click"));
    await settle(50);
    assert.ok(fetchCalls.length > fetchBefore, "live refresh click must call the ESPN scoreboard endpoints");
    assert.equal(btn.textContent, "Refresh Live", "live refresh button must reset after the refresh finishes");
    assert.equal(btn.disabled, false);
  });

  it("renders every dashboard tab without throwing", async () => {
    const { sandbox } = loadAppUi();
    await settle(30);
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
