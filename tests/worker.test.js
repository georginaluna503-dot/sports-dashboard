"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const WorkerCore = require("../quant-worker.js");
const WorkerClient = require("../quant-worker-client.js");

function fakeDeps() {
  const calls = [];
  const QE = {
    fitDixonColesForSport: (sport, games, opts) => { calls.push(["dixon", sport, games.length, opts]); return { sport, games: games.length }; },
    simulateCorrelatedPropsCopula: (legs, opts) => { calls.push(["copula", legs.length, opts]); return { jointWinProb: 0.42, legs: legs.length }; },
    solvePortfolioKelly: (bets, exposure, mult, options) => { calls.push(["portfolio", bets.length, exposure, mult]); return [{ id: bets[0]?.id, portfolioKellyPct: 1.5 }]; }
  };
  const EHO = {
    configure: (cfg) => { calls.push(["configure", Boolean(cfg.getState)]); },
    runEspnWalkForwardBacktest: (games, minEdge, opts) => { calls.push(["backtest", games.length, minEdge, opts]); return { totalGames: games.length, bets: 1 }; }
  };
  return { QE, EHO, calls };
}

describe("Quant web worker", () => {
  it("dispatches all heavy tasks and returns structured responses", () => {
    const { QE, EHO, calls } = fakeDeps();
    const handler = WorkerCore.createQuantWorkerHandler({ QE, EHO });
    assert.equal(handler.run("ping").pong, true);
    const dixon = handler.handleMessage({ id: 1, task: "dixon-coles", payload: { sportCat: "soccer", games: [{ id: "g1" }], opts: { xi: 0.01 } } });
    assert.deepEqual(dixon, { id: 1, ok: true, result: { sport: "soccer", games: 1 } });
    const copula = handler.handleMessage({ id: 2, task: "copula", payload: { legs: [{}, {}], opts: { trials: 500, df: 6 } } });
    assert.equal(copula.ok, true);
    assert.equal(copula.result.jointWinProb, 0.42);
    const port = handler.handleMessage({ id: 3, task: "portfolio-kelly", payload: { bets: [{ id: "b1" }], maxGrossExposure: 0.25, mult: 0.2 } });
    assert.equal(port.ok, true);
    assert.equal(port.result[0].portfolioKellyPct, 1.5);
    const backtest = handler.handleMessage({ id: 4, task: "walk-forward-backtest", payload: { games: [{ id: "g1" }, { id: "g2" }], minEdgePct: 3, hostState: { scores: [] } } });
    assert.equal(backtest.ok, true);
    assert.equal(backtest.result.totalGames, 2);
    assert.ok(calls.some(c => c[0] === "dixon"));
    assert.ok(calls.some(c => c[0] === "copula"));
    assert.ok(calls.some(c => c[0] === "portfolio"));
    assert.ok(calls.some(c => c[0] === "backtest"));
  });

  it("returns errors without throwing for unknown tasks and missing modules", () => {
    const handler = WorkerCore.createQuantWorkerHandler({ QE: null, EHO: null });
    const unknown = handler.handleMessage({ id: "x", task: "nope" });
    assert.equal(unknown.ok, false);
    assert.match(unknown.error, /Unknown quant worker task/);
    const missing = handler.handleMessage({ id: "y", task: "dixon-coles", payload: {} });
    assert.equal(missing.ok, false);
    assert.match(missing.error, /unavailable in worker/);
  });

  it("uses a same-origin worker when available and falls back locally", async () => {
    const { QE, EHO } = fakeDeps();
    let posted = null;
    class FakeWorker {
      constructor(url) { this.url = url; }
      postMessage(msg) {
        posted = msg;
        const res = WorkerCore.createQuantWorkerHandler({ QE, EHO }).handleMessage(msg);
        this.onmessage({ data: res });
      }
      terminate() { this.terminated = true; }
    }
    const client = WorkerClient.createQuantWorkerClient({ Worker: FakeWorker, getQE: () => QE, getEHO: () => EHO });
    assert.equal(client.available, true);
    const res = await client.copula({ legs: [{}, {}], opts: { trials: 300 } });
    assert.equal(res.jointWinProb, 0.42);
    assert.equal(posted.task, "copula");
    client.terminate();

    const local = WorkerClient.createQuantWorkerClient({ Worker: null, getQE: () => QE, getEHO: () => EHO });
    assert.equal(local.available, false);
    const localRes = await local.dixonColes({ sportCat: "soccer", games: [{}], opts: {} });
    assert.deepEqual(localRes, { sport: "soccer", games: 1 });
  });

  it("preserves portfolio qpMeta across a structured-clone worker boundary", async () => {
    const allocations = [{ id: "b1", portfolioKellyPct: 0.5 }];
    Object.defineProperty(allocations, "qpMeta", {
      value: { solver: "FISTA-ConvexQP-PSD", ledgerFeedbackApplied: true, openExposurePct: 1.25 },
      enumerable: false
    });
    const QE = { solvePortfolioKelly: () => allocations };
    let posted = null;
    class CloneWorker {
      postMessage(msg) {
        posted = structuredClone(msg);
        const res = WorkerCore.createQuantWorkerHandler({ QE }).handleMessage(posted);
        this.onmessage({ data: structuredClone(res) });
      }
      terminate() {}
    }
    const client = WorkerClient.createQuantWorkerClient({ Worker: CloneWorker, getQE: () => QE });
    const res = await client.portfolioKelly({ bets: [{ id: "b1" }], maxGrossExposure: 0.25, mult: 0.2, options: {} });
    assert.equal(posted.wrapPortfolioMeta, true);
    assert.equal(res[0].portfolioKellyPct, 0.5);
    assert.deepEqual(res.qpMeta, { solver: "FISTA-ConvexQP-PSD", ledgerFeedbackApplied: true, openExposurePct: 1.25 });
  });

  it("is wired into the shell with the aligned cache version", () => {
    const root = path.join(__dirname, "..");
    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
    const appUi = fs.readFileSync(path.join(root, "app-ui.js"), "utf8");
    assert.ok(html.includes("./quant-worker-client.js?v=1.26.0"));
    assert.ok(sw.includes("./quant-worker-client.js?v=1.26.0"));
    assert.ok(sw.includes('const CACHE_NAME = "quant-sports-v1.26.0"'));
    assert.ok(appUi.includes("QuantWorkerClient?.init"));
    assert.match(WorkerClient.DEFAULT_WORKER_URL, /^\.\/quant-worker\.js\?v=1\.26\.0$/);
  });
});
