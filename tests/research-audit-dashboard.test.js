"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadAppUi, dispatch, waitReady } = require("./app-ui-harness.js");

function auditPick(i) {
  const baseDay = Date.UTC(2026, 10, 1) + i * 86400000;
  const predictionAt = baseDay + 12 * 3600000;
  const kickoffAt = predictionAt + 3600000;
  const outcomeAvailableAt = kickoffAt + 2 * 3600000;
  const providerTimestamp = predictionAt - 60000;
  const capturedAt = predictionAt - 30000;
  return {
    id: `led-mkt-ui-${i}`,
    createdAt: new Date(predictionAt).toISOString(),
    type: "MARKET",
    eventId: `event-ui-${i}`,
    gameId: `event-ui-${i}`,
    engineVersion: "test-v1",
    predictionAt,
    kickoffAt,
    outcomeAvailableAt,
    side: i % 2 === 0 ? "HOME" : "AWAY",
    modelProb: 0.65,
    marketProbability: 0.5,
    odds: -110,
    stakeUnits: 1,
    status: "WIN",
    outcome: 1,
    quote: {
      eventId: `event-ui-${i}`,
      book: "test-book",
      market: "moneyline-two-way",
      synchronizedPair: true,
      homeOdds: -110,
      awayOdds: -110,
      capturedAt,
      providerTimestamp
    },
    inputs: [{ source: "test-book", availableAt: providerTimestamp, capturedAt }]
  };
}

test("Lab evaluates saved moneyline ledger picks and exports a replayable audit bundle", async () => {
  const harness = loadAppUi();
  await waitReady(harness);
  const { sandbox, getEl, createdElements, urlBlobs } = harness;
  const state = sandbox.window.__QUANT_STATE__;
  state.betLedger = Array.from({ length: 35 }, (_, i) => auditPick(i));
  state.researchAudit = null;
  state.terminalLogs = [];

  dispatch(getEl("btnRunResearchAudit"), "click", {});
  const bundle = state.researchAudit;
  assert.ok(bundle, "Evaluate button must store an audit bundle in state");
  assert.equal(bundle.schema, "sports-research-audit-v1");
  assert.equal(bundle.evaluation.accepted, 35);
  assert.equal(bundle.evaluation.rejected.length, 0);
  assert.equal(bundle.evaluation.dateBlocks, 35);
  assert.ok(bundle.evaluation.pairedBrierImprovementCi95[0] > 0);
  assert.equal(bundle.release.researchReleaseReady, false);
  assert.ok(state.terminalLogs.some(l => /Saved moneyline research audit: 35\/35 accepted/.test(l.message)));

  const summary = getEl("researchAuditSummary").innerHTML;
  for (const label of ["Accepted", "Rejected", "Model / Market Brier", "Model / Market Log-Loss", "Date Blocks", "95% CI", "Audit hash chain"]) {
    assert.ok(summary.includes(label), `Lab audit summary must show ${label}`);
  }
  assert.ok(summary.includes("valid"), "audit panel must show a valid hash chain after evaluation");
  assert.ok(bundle.hashChain && bundle.hashChain.algorithm === "SHA-256");
  assert.equal(sandbox.window.ResearchAudit.verifyBundle(bundle).valid, true);

  state.betLedger.push({
    id: "legacy-no-provenance", type: "MARKET", status: "WIN", outcome: 1,
    gameId: "event-legacy", side: "HOME", modelProb: 0.55, odds: -110
  });
  dispatch(getEl("btnRunResearchAudit"), "click", {});
  assert.equal(state.researchAudit.evaluation.accepted, 35);
  assert.equal(state.researchAudit.evaluation.rejected.length, 1);
  assert.match(getEl("researchAuditSummary").innerHTML, /legacy-no-provenance/);

  createdElements.length = 0;
  urlBlobs.length = 0;
  state.terminalLogs = [];
  dispatch(getEl("btnExportResearchAudit"), "click", {});
  const anchor = createdElements.at(-1);
  assert.match(anchor.download, /^research-audit-bundle-\d{4}-\d{2}-\d{2}\.json$/);
  assert.equal(anchor.clickCount, 1);
  assert.equal(urlBlobs[0].type, "application/json");
  const downloaded = JSON.parse(urlBlobs[0].textContent);
  assert.equal(downloaded.schema, "sports-research-audit-v1");
  assert.equal(downloaded.evaluation.accepted, 35);
  assert.equal(downloaded.evaluation.rejected.length, 1);
  assert.equal(downloaded.settings.scope, "saved-ledger-moneyline-predictions");
  assert.equal(downloaded.release.researchReleaseReady, false);
  assert.equal(downloaded.hashChain.algorithm, "SHA-256");
  assert.equal(downloaded.hashChain.recordCount, downloaded.records.length);
  assert.equal(sandbox.window.ResearchAudit.verifyBundle(downloaded).valid, true);
  assert.ok(state.terminalLogs.some(l => /SHA-256 chain head/.test(l.message)));
  assert.deepEqual(
    JSON.parse(JSON.stringify(sandbox.window.ResearchAudit.replayBundle(downloaded))),
    downloaded.evaluation
  );
  assert.ok(state.terminalLogs.some(l => /Exported replayable research audit bundle/.test(l.message)));
});
