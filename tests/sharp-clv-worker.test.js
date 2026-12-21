"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SCE = require("../sharp-clv-evaluator.js");
const WorkerCore = require("../quant-worker.js");
const WorkerClient = require("../quant-worker-client.js");

const root = path.join(__dirname, "..");
const BASE_MS = 1796000000000;

function clvRow(i, overrides = {}) {
  return {
    eventKey: `pinnacle:${i}`,
    sport: "basketball",
    league: "NBA",
    startMs: BASE_MS + i * 60000,
    side: "home",
    opening: { homeMl: -150, awayMl: 130 },
    closing: { homeMl: -180, awayMl: 160 },
    ...overrides
  };
}

function rows(count, overrides = {}) {
  return Array.from({ length: count }, (_, i) => clvRow(i, overrides));
}

test("evaluateSharpClv calculates home CLV and reports sample progress toward 7500 games", () => {
  const out = SCE.evaluateSharpClv(rows(30));
  assert.equal(out.schema, "sports-sharp-clv-v1");
  assert.match(out.source, /sportsdata-sharp-feed/);
  assert.equal(out.targetGames, 7500);
  assert.equal(out.gamesSeen, 30);
  assert.equal(out.n, 30);
  assert.equal(out.remaining, 7470);
  assert.equal(out.targetMet, false);
  assert.equal(out.gate, "SAMPLE_INCOMPLETE");
  // De-vigged home probability moves from ~0.5798 to ~0.6257.
  assert.ok(out.meanPct > 4.4 && out.meanPct < 4.7, `mean CLV ${out.meanPct}`);
  assert.ok(out.ciLowPct > 4.4, "constant positive CLV keeps the lower bound above zero");
  assert.equal(out.positive, true);
  assert.equal(out.dropped.invalid, 0);
  assert.deepEqual(out.dropped, { duplicate: 0, invalid: 0, overCap: 0 });
});

test("evaluateSharpClv meets the 7500-game target and drops games past the cap", () => {
  const met = SCE.evaluateSharpClv(rows(7500));
  assert.equal(met.n, 7500);
  assert.equal(met.targetMet, true);
  assert.equal(met.remaining, 0);
  assert.equal(met.gate, "PASS");
  assert.equal(met.dropped.overCap, 0);

  const over = SCE.evaluateSharpClv(rows(7600));
  assert.equal(over.n, 7500);
  assert.equal(over.dropped.overCap, 100);
  assert.equal(over.targetMet, true);

  const short = SCE.evaluateSharpClv(rows(120), { targetGames: 100 });
  assert.equal(short.targetGames, 100);
  assert.equal(short.n, 100);
  assert.equal(short.dropped.overCap, 20);
  assert.equal(short.targetMet, true);
});

test("evaluateSharpClv drops duplicate events and unusable rows", () => {
  const list = [
    clvRow(1),
    clvRow(1),
    clvRow(2),
    clvRow(3),
    clvRow(4, { side: "home", closing: null }),
    clvRow(5, { side: "" }),
    { eventKey: "pinnacle:6", clvPct: 2.5 },
    { eventKey: "pinnacle:7", side: "away", opening: { homeMl: -150, awayMl: 130 }, closing: { homeMl: -180, awayMl: 160 } },
    { eventKey: "pinnacle:8", side: "draw", opening: { homeMl: 150, awayMl: 200, drawMl: 240 }, closing: { homeMl: 130, awayMl: 240, drawMl: 220 } },
    { eventKey: "pinnacle:9", side: "home", homeClvPct: 1.75 }
  ];
  const out = SCE.evaluateSharpClv(list, { targetGames: 7500 });
  assert.equal(out.n, 7, "keeps rows 1, 2, 3, 6, 7, 8, 9 and drops the invalid current row");
  assert.equal(out.dropped.duplicate, 1);
  assert.equal(out.dropped.invalid, 2, "missing closing and missing side are dropped");
  assert.equal(SCE.sideClvPct(list[7]), SCE.sideClvPct(clvRow(0)) * -1);
  assert.ok(SCE.sideClvPct(list[8]) > 0, "a drifting draw price gives positive draw CLV");
  assert.equal(SCE.sideClvPct(list[9]), 1.75);
});

test("sharp-clv worker task runs through the handler and client fallback", async () => {
  assert.ok(WorkerCore.WORKER_TASKS.includes("sharp-clv"));
  assert.ok(WorkerCore.WORKER_SCRIPTS.includes("./sharp-clv-evaluator.js"));
  const handler = WorkerCore.createQuantWorkerHandler({ SCE });
  const res = handler.handleMessage({ id: 1, task: "sharp-clv", payload: { rows: rows(12), targetGames: 10 } });
  assert.equal(res.ok, true);
  assert.equal(res.result.n, 10);
  assert.equal(res.result.dropped.overCap, 2);
  assert.equal(res.result.targetMet, true);

  const missing = WorkerCore.createQuantWorkerHandler({ SCE: null });
  const err = missing.handleMessage({ id: 2, task: "sharp-clv", payload: { rows: [] } });
  assert.equal(err.ok, false);
  assert.match(err.error, /SharpClvEvaluator/);

  let posted = null;
  class FakeWorker {
    postMessage(msg) {
      posted = msg;
      const out = WorkerCore.createQuantWorkerHandler({ SCE }).handleMessage(msg);
      this.onmessage({ data: out });
    }
    terminate() {}
  }
  const client = WorkerClient.createQuantWorkerClient({ Worker: FakeWorker, getSCE: () => SCE });
  const viaWorker = await client.sharpClv({ rows: rows(5), targetGames: 7500 });
  assert.equal(posted.task, "sharp-clv");
  assert.equal(viaWorker.n, 5);
  assert.equal(viaWorker.targetGames, 7500);

  const local = WorkerClient.createQuantWorkerClient({ Worker: null, getSCE: () => SCE });
  const viaLocal = await local.sharpClv({ rows: rows(5) });
  assert.equal(viaLocal.n, 5);
  assert.equal(viaLocal.source, SCE.SHARP_CLV_SOURCE);
});

test("sharp-feed evaluator is staged for the worker shell and typecheck", () => {
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const cfg = JSON.parse(fs.readFileSync(path.join(root, "jsconfig.json"), "utf8"));
  assert.ok(sw.includes("./sharp-clv-evaluator.js?v=1.26.0"));
  assert.ok(cfg.include.includes("sharp-clv-evaluator.js"));
  assert.equal(SCE.SHARP_CLV_TARGET_GAMES, 7500);
});
