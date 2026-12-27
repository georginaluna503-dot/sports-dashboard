// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * quant-worker.js — Same-Origin Quant Web Worker
 *
 * Developer Notes:
 * - Runs heavy deterministic work off the main thread: Dixon-Coles fitting,
 *   Student-t prop copula trials, portfolio Kelly, and walk-forward backtests.
 * - Loads the bundled worker dependencies (quant-worker.bundle.js) in one request.
 *   WORKER_SCRIPTS below is the single manifest parsed by the bundle build.
 * - Exports a pure handler factory when required from Node for tests.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root) {
  "use strict";

  const WORKER_TASKS = Object.freeze([
    "ping",
    "dixon-coles",
    "copula",
    "portfolio-kelly",
    "walk-forward-backtest",
    "sharp-clv"
  ]);

  const WORKER_BUNDLE = "./quant-worker.bundle.js";
  const WORKER_SCRIPTS = Object.freeze([
    "./sport-models.js",
    "./stats-utils.js",
    "./sharp-clv-evaluator.js",
    "./engine-math.js",
    "./sim-tennis.js",
    "./engine-soccer.js",
    "./sim-models.js",
    "./kelly-optimizer.js",
    "./betting-math.js",
    "./calibration.js",
    "./prop-calibration.js",
    "./ml-ratings.js",
    "./backtest-report.js",
    "./prop-correlations.js",
    "./ledger-controller.js",
    "./engine-features.js",
    "./engine-prop-distributions.js",
    "./engine-simulation.js",
    "./engine-golf.js",
    "./engine-prop-pricing.js",
    "./engine-props.js",
    "./market-integrity.js",
    "./archive-analytics.js",
    "./engine-evaluation.js",
    "./quant-engine.js",
    "./backtest-harness.js",
    "./espn-historical-odds.js"
  ]);

  /**
   * Seed the worker engine with the main-thread state a task depends on so
   * worker results match the local fallback. Maps arrive as entry arrays or Maps.
   * @param {any} qe
   * @param {any} engineState
   */
  function applyWorkerEngineState(qe, engineState) {
    if (!qe || !engineState || typeof engineState !== "object") return;
    const toMap = (raw) => {
      if (raw instanceof Map) return new Map(raw);
      if (Array.isArray(raw)) return new Map(raw);
      if (raw && typeof raw === "object") return new Map(Object.entries(raw));
      return null;
    };
    const rs = qe.ratingStore && typeof qe.ratingStore === "object" ? qe.ratingStore : null;
    if (rs) {
      for (const key of ["playerStats", "teamStats", "teamEfficiency"]) {
        if (!Object.prototype.hasOwnProperty.call(engineState, key)) continue;
        const map = toMap(engineState[key]);
        if (map) rs[key] = map;
      }
    }
    if ((Object.prototype.hasOwnProperty.call(engineState, "standings") || Object.prototype.hasOwnProperty.call(engineState, "leagueStats")) && typeof qe.configure === "function") {
      const hostState = {
        scores: [], props: [], betBetterProps: [], betBetterPredictions: [], betBetterRankings: [],
        pregameSnapshots: {}, betLedger: [],
        standings: Array.isArray(engineState.standings) ? engineState.standings : [],
        leagueStats: engineState.leagueStats && typeof engineState.leagueStats === "object" ? engineState.leagueStats : {},
        settings: { bbWeight: 0.15, kellyMult: 0.25, minEdge: 2 },
        dataSettings: {}, filters: { sportsbook: "PRIMARY" }
      };
      qe.configure({ getState: () => hostState });
    }
  }

  /**
   * @param {{ QE?: any, EHO?: any, SCE?: any }} [deps]
   */
  function createQuantWorkerHandler(deps = {}) {
    const getQE = () => deps.QE || (root && root.QuantEngine) || null;
    const getEHO = () => deps.EHO || (root && root.EspnHistoricalOdds) || null;
    const getSCE = () => deps.SCE || (root && root.SharpClvEvaluator) || null;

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
        applyWorkerEngineState(qe, body.engineState);
        return qe.fitDixonColesForSport(body.sportCat, Array.isArray(body.games) ? body.games : [], body.opts || {});
      }
      if (type === "copula" || type === "student-t-copula" || type === "student_t_copula") {
        const qe = getQE();
        if (!qe || typeof qe.simulateCorrelatedPropsCopula !== "function") throw new Error("QuantEngine.simulateCorrelatedPropsCopula is unavailable in worker");
        applyWorkerEngineState(qe, body.engineState);
        const opts = body.opts && typeof body.opts === "object"
          ? body.opts
          : { trials: body.trials, df: body.df, seedKey: body.seedKey };
        return qe.simulateCorrelatedPropsCopula(Array.isArray(body.legs) ? body.legs : [], opts);
      }
      if (type === "portfolio-kelly" || type === "portfolio") {
        const qe = getQE();
        if (!qe || typeof qe.solvePortfolioKelly !== "function") throw new Error("QuantEngine.solvePortfolioKelly is unavailable in worker");
        applyWorkerEngineState(qe, body.engineState);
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
      if (type === "sharp-clv" || type === "sharp-clv-sample") {
        const sce = getSCE();
        if (!sce || typeof sce.evaluateSharpClv !== "function") throw new Error("SharpClvEvaluator.evaluateSharpClv is unavailable in worker");
        // Accept rows directly or a sharp-feed payload with an events array.
        const rows = Array.isArray(body.rows) ? body.rows
          : (Array.isArray(body.games) ? body.games
            : (Array.isArray(body.events) ? body.events : []));
        return sce.evaluateSharpClv(rows, body.opts || body);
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

  function workerScriptUrl(script) {
    try {
      const version = new URL(root.location.href).searchParams.get("v");
      return version ? `${script}?v=${encodeURIComponent(version)}` : script;
    } catch (_) { return script; }
  }

  const api = Object.freeze({
    WORKER_TASKS,
    WORKER_BUNDLE,
    WORKER_SCRIPTS,
    workerScriptUrl,
    createQuantWorkerHandler
  });

  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.QuantWorkerCore = api;

  // Worker entry point. Node tests require this file and never enter this branch.
  if (typeof importScripts === "function" && root && typeof root.postMessage === "function") {
    try {
      importScripts(workerScriptUrl(WORKER_BUNDLE));
      const handler = createQuantWorkerHandler({
        QE: root.QuantEngine || null,
        EHO: root.EspnHistoricalOdds || null,
        SCE: root.SharpClvEvaluator || null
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
