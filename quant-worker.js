// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * quant-worker.js — Same-Origin Quant Web Worker
 *
 * Developer Notes:
 * - Runs heavy deterministic work off the main thread: Dixon-Coles fitting,
 *   Student-t prop copula trials, portfolio Kelly, and walk-forward backtests.
 * - Loads the same UMD modules as the dashboard in dependency order.
 * - Exports a pure handler factory when required from Node for tests.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root) {
  "use strict";

  const WORKER_TASKS = Object.freeze([
    "ping",
    "dixon-coles",
    "copula",
    "portfolio-kelly",
    "walk-forward-backtest"
  ]);

  const WORKER_SCRIPTS = Object.freeze([
    "./sport-models.js",
    "./stats-utils.js",
    "./engine-math.js",
    "./sim-tennis.js",
    "./engine-soccer.js",
    "./sim-models.js",
    "./betting-math.js",
    "./calibration.js",
    "./prop-calibration.js",
    "./ml-ratings.js",
    "./backtest-report.js",
    "./prop-correlations.js",
    "./kelly-optimizer.js",
    "./engine-features.js",
    "./engine-prop-distributions.js",
    "./engine-simulation.js",
    "./engine-golf.js",
    "./engine-props.js",
    "./market-integrity.js",
    "./engine-evaluation.js",
    "./quant-engine.js",
    "./backtest-harness.js",
    "./espn-historical-odds.js"
  ]);

  /**
   * @param {{ QE?: any, EHO?: any }} [deps]
   */
  function createQuantWorkerHandler(deps = {}) {
    const getQE = () => deps.QE || (root && root.QuantEngine) || null;
    const getEHO = () => deps.EHO || (root && root.EspnHistoricalOdds) || null;

    /**
     * @param {string} task
     * @param {any} [payload]
     */
    function run(task, payload = {}) {
      const type = String(task || "").trim().toLowerCase();
      const body = payload && typeof payload === "object" ? payload : {};
      if (type === "ping") {
        return { pong: true, worker: "quant-worker", version: "1.0.0", tasks: WORKER_TASKS.slice() };
      }
      if (type === "dixon-coles" || type === "dixoncoles") {
        const qe = getQE();
        if (!qe || typeof qe.fitDixonColesForSport !== "function") throw new Error("QuantEngine.fitDixonColesForSport is unavailable in worker");
        return qe.fitDixonColesForSport(body.sportCat, Array.isArray(body.games) ? body.games : [], body.opts || {});
      }
      if (type === "copula" || type === "student-t-copula" || type === "student_t_copula") {
        const qe = getQE();
        if (!qe || typeof qe.simulateCorrelatedPropsCopula !== "function") throw new Error("QuantEngine.simulateCorrelatedPropsCopula is unavailable in worker");
        const opts = body.opts && typeof body.opts === "object"
          ? body.opts
          : { trials: body.trials, df: body.df, seedKey: body.seedKey };
        return qe.simulateCorrelatedPropsCopula(Array.isArray(body.legs) ? body.legs : [], opts);
      }
      if (type === "portfolio-kelly" || type === "portfolio") {
        const qe = getQE();
        if (!qe || typeof qe.solvePortfolioKelly !== "function") throw new Error("QuantEngine.solvePortfolioKelly is unavailable in worker");
        const mult = Number.isFinite(Number(body.mult)) ? Number(body.mult) : undefined;
        const exposure = body.maxGrossExposure === null || body.maxGrossExposure === undefined
          ? null
          : Number(body.maxGrossExposure);
        return qe.solvePortfolioKelly(
          Array.isArray(body.bets) ? body.bets : [],
          exposure,
          mult,
          body.options || null
        );
      }
      if (type === "walk-forward-backtest" || type === "backtest") {
        const eho = getEHO();
        if (!eho || typeof eho.runEspnWalkForwardBacktest !== "function") throw new Error("EspnHistoricalOdds.runEspnWalkForwardBacktest is unavailable in worker");
        if (body.hostState && typeof eho.configure === "function") {
          eho.configure({ getState: () => body.hostState });
        }
        const minEdge = Number.isFinite(Number(body.minEdgePct)) ? Number(body.minEdgePct) : 2.0;
        return eho.runEspnWalkForwardBacktest(
          Array.isArray(body.games) ? body.games : [],
          minEdge,
          body.options || {}
        );
      }
      throw new Error(`Unknown quant worker task: ${type}`);
    }

    /**
     * @param {{ id?: string | number, task?: string, type?: string, action?: string, payload?: any, wrapPortfolioMeta?: boolean } | string} message
     */
    function handleMessage(message) {
      if (typeof message === "string") {
        const result = run(message, {});
        return { id: null, ok: true, result };
      }
      const msg = message && typeof message === "object" ? message : {};
      const id = msg.id === undefined ? null : msg.id;
      try {
        const task = msg.task || msg.type || msg.action || "";
        const result = run(task, msg.payload || {});
        const allocations = /** @type {any} */ (result);
        const qpMeta = allocations && allocations.qpMeta && typeof allocations.qpMeta === "object" ? allocations.qpMeta : null;
        if (msg.wrapPortfolioMeta && Array.isArray(result) && /^portfolio/.test(String(task).trim().toLowerCase())) {
          return {
            id, ok: true,
            result: { __quantPortfolioEnvelope: true, allocations: result, qpMeta }
          };
        }
        return { id, ok: true, result };
      } catch (err) {
        return { id, ok: false, error: err && err.message ? err.message : String(err) };
      }
    }

    return { run, handleMessage, tasks: WORKER_TASKS.slice() };
  }

  const api = Object.freeze({
    WORKER_TASKS,
    WORKER_SCRIPTS,
    createQuantWorkerHandler
  });

  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.QuantWorkerCore = api;

  // Worker entry point. Node tests require this file and never enter this branch.
  if (typeof importScripts === "function" && root && typeof root.postMessage === "function") {
    try {
      for (const script of WORKER_SCRIPTS) importScripts(script);
      const handler = createQuantWorkerHandler({
        QE: root.QuantEngine || null,
        EHO: root.EspnHistoricalOdds || null
      });
      root.onmessage = (event) => {
        const response = handler.handleMessage(event && event.data);
        root.postMessage(response);
      };
    } catch (err) {
      root.onmessage = (event) => {
        const msg = event && event.data && typeof event.data === "object" ? event.data : {};
        root.postMessage({ id: msg.id ?? null, ok: false, error: `Worker bootstrap failed: ${err && err.message ? err.message : String(err)}` });
      };
    }
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this));
