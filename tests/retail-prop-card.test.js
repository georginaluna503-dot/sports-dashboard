"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadAppUi, propFixture } = require("./app-ui-harness");

test("retail prop card shows single-book LEAN, Mkt/Model/Blended and last-10 home/away strip", () => {
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  state.viewMode = "simple";
  state.activeTab = "props";
  const prop = propFixture({
    id: "sp-single",
    line: 27.5,
    recentVals: [30, 25, 29, 31, 24, 28, 26, 30, 27, 32],
    recentHomeAway: ["home", "away", "home", "away", "home", "away", "home", "away", "home", "away"],
    marketFairProb: 0.5, modelRawProb: 0.56, chosenProb: 0.54,
    weakSingleBook: true, weakEv: true, evQualityLabel: "WEAK: 1 book", hasSharpAnchor: false,
    primaryBlockReason: "SINGLE_BOOK_LEAN", propStatusBadge: "LEAN (single book)",
    signal: "PASS", sideLean: "OVER"
  });
  state.props = [prop];
  state._lastFilteredProps = [prop];
  harness.sandbox.AppUiSimple.render();
  const html = harness.getEl("simplePicksPanel").innerHTML;
  assert.match(html, /data-simple-card="prop"/);
  assert.match(html, /LEAN \(single book\)/);
  assert.match(html, /Mkt Fair 50\.0% \/ 50\.0% · Model 56\.0% · Blended 54\.0%/);
  assert.match(html, /data-simple-last10="1"/);
  assert.match(html, /6\/10/);
  assert.match(html, /H 2\/5 · A 4\/5/);
});
