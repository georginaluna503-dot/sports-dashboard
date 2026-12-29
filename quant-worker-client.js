// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * quant-worker-client.js — Main-Thread Client for quant-worker.js
 *
 * Developer Notes:
 * - Uses a same-origin Web Worker when available and falls back to a local
 *   synchronous call when Workers are blocked (tests, older browsers).
 * - Never throws on bootstrap; callers get a rejected Promise or local result.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root) {
  "use strict";

  const BUILD_VERSION = (root && root.__APP_BUILD__) || "1.26.0";
  const DEFAULT_WORKER_URL = "./quant-worker.js?v=" + BUILD_VERSION;

  /**
   * @param {{ Worker?: any, workerUrl?: string, getQE?: () => any, getEHO?: () => any, getSCE?: () => any, idleTimeoutMs?: number, maxPending?: number }} [deps]
   */
  function createQuantWorkerClient(deps = {}) {
    const WorkerCtor = deps.Worker || (root && root.Worker) || null;
    const workerUrl = deps.workerUrl || DEFAULT_WORKER_URL;
    const getQE = typeof deps.getQE === "function" ? deps.getQE : () => (root && root.QuantEngine) || null;
    const getEHO = typeof deps.getEHO === "function" ? deps.getEHO : () => (root && root.EspnHistoricalOdds) || null;
    const getSCE = typeof deps.getSCE === "function" ? deps.getSCE : () => (root && root.SharpClvEvaluator) || null;
    const idleTimeoutMs = deps.idleTimeoutMs === undefined ? 45000 : Math.max(0, Number(deps.idleTimeoutMs) || 0);
    const maxPending = Math.max(1, Math.floor(Number(deps.maxPending) || 128));
    let worker = null;
    let workerBroken = false;
    let seq = 0;
    let idleTimer = null;
    let workerSpawns = 0;
    let tasksCompleted = 0;
    /** @type {Map<number, { resolve: (v: any) => void, reject: (e: any) => void, task: string, payload: any }>} */
    const pending = new Map();

    // If the Worker dies, finish queued tasks on the main thread instead of
    // failing the caller. Later requests also run locally until terminate().
    function clearIdleTimer() {
      if (idleTimer) { try { clearTimeout(idleTimer); } catch (_) {} idleTimer = null; }
    }

    function stopWorker() {
      clearIdleTimer();
      try { worker && worker.terminate && worker.terminate(); } catch (_) {}
      worker = null;
    }

    function scheduleIdleStop() {
      clearIdleTimer();
      if (!idleTimeoutMs || !worker || pending.size > 0) return;
      idleTimer = setTimeout(() => {
        idleTimer = null;
        if (pending.size === 0 && worker) stopWorker();
      }, idleTimeoutMs);
      const anyTimer = /** @type {any} */ (idleTimer);
      if (anyTimer && typeof anyTimer.unref === "function") anyTimer.unref();
    }

    function fallbackPending() {
      clearIdleTimer();
      const entries = Array.from(pending.values());
      pending.clear();
      for (const entry of entries) {
        try { entry.resolve(unwrapPortfolioEnvelope(runLocal(entry.task, entry.payload))); }
        catch (err) { entry.reject(err); }
      }
    }

    function runLocal(task, payload = {}) {
      const type = String(task || "").trim().toLowerCase();
      const body = /** @type {any} */ (payload && typeof payload === "object" ? payload : {});
      if (type === "ping") return { pong: true, worker: "quant-worker", localFallback: true };
      if (type === "dixon-coles" || type === "dixoncoles") {
        const qe = getQE();
        if (!qe || typeof qe.fitDixonColesForSport !== "function") throw new Error("QuantEngine.fitDixonColesForSport is unavailable");
        return qe.fitDixonColesForSport(body.sportCat, Array.isArray(body.games) ? body.games : [], body.opts || {});
      }
      if (type === "copula" || type === "student-t-copula" || type === "student_t_copula") {
        const qe = getQE();
        if (!qe || typeof qe.simulateCorrelatedPropsCopula !== "function") throw new Error("QuantEngine.simulateCorrelatedPropsCopula is unavailable");
        const opts = body.opts && typeof body.opts === "object" ? body.opts : { trials: body.trials, df: body.df, seedKey: body.seedKey };
        return qe.simulateCorrelatedPropsCopula(Array.isArray(body.legs) ? body.legs : [], opts);
      }
      if (type === "portfolio-kelly" || type === "portfolio") {
        const qe = getQE();
        if (!qe || typeof qe.solvePortfolioKelly !== "function") throw new Error("QuantEngine.solvePortfolioKelly is unavailable");
        const mult = Number.isFinite(Number(body.mult)) ? Number(body.mult) : undefined;
        const exposure = body.maxGrossExposure === null || body.maxGrossExposure === undefined ? null : Number(body.maxGrossExposure);
        return qe.solvePortfolioKelly(Array.isArray(body.bets) ? body.bets : [], exposure, mult, body.options || null);
      }
      if (type === "sharp-clv" || type === "sharp-clv-sample") {
        const sce = getSCE();
        if (!sce || typeof sce.evaluateSharpClv !== "function") throw new Error("SharpClvEvaluator.evaluateSharpClv is unavailable");
        const rows = Array.isArray(body.rows) ? body.rows
          : (Array.isArray(body.games) ? body.games
            : (Array.isArray(body.events) ? body.events : []));
        return sce.evaluateSharpClv(rows, body.opts || body);
      }
      if (type === "walk-forward-backtest" || type === "backtest") {
        const eho = getEHO();
        if (!eho || typeof eho.runEspnWalkForwardBacktest !== "function") throw new Error("EspnHistoricalOdds.runEspnWalkForwardBacktest is unavailable");
        if (body.hostState && typeof eho.configure === "function") eho.configure({ getState: () => body.hostState });
        const minEdge = Number.isFinite(Number(body.minEdgePct)) ? Number(body.minEdgePct) : 2.0;
        return eho.runEspnWalkForwardBacktest(Array.isArray(body.games) ? body.games : [], minEdge, body.options || {});
      }
      throw new Error(`Unknown quant worker task: ${type}`);
    }

    function unwrapPortfolioEnvelope(result) {
      if (!result || typeof result !== "object" || result.__quantPortfolioEnvelope !== true) return result;
      const allocations = Array.isArray(result.allocations) ? result.allocations : [];
      if (result.qpMeta && typeof result.qpMeta === "object") {
        try {
          Object.defineProperty(allocations, "qpMeta", { value: result.qpMeta, enumerable: false, configurable: true });
        } catch (_) {}
      }
      return allocations;
    }

    function ensureWorker() {
      if (!WorkerCtor || workerBroken) return null;
      if (worker) { clearIdleTimer(); return worker; }
      try {
        clearIdleTimer();
        worker = new WorkerCtor(workerUrl);
        workerSpawns += 1;
        worker.onmessage = (event) => {
          const msg = event && event.data && typeof event.data === "object" ? event.data : {};
          const id = msg.id;
          if (id === undefined || id === null || !pending.has(id)) return;
          const entry = pending.get(id);
          pending.delete(id);
          tasksCompleted += 1;
          if (msg.ok) entry.resolve(unwrapPortfolioEnvelope(msg.result));
          else entry.reject(new Error(msg.error || "Quant worker task failed"));
          if (pending.size === 0) scheduleIdleStop();
        };
        worker.onerror = () => {
          workerBroken = true;
          stopWorker();
          fallbackPending();
        };
      } catch (_) {
        worker = null;
        clearIdleTimer();
        return null;
      }
      return worker;
    }

    /**
     * @param {string} task
     * @param {any} [payload]
     * @returns {Promise<any>}
     */
    function request(task, payload = {}) {
      return new Promise((resolve, reject) => {
        if (pending.size >= maxPending) { reject(new Error("Quant worker queue is full")); return; }
        const w = ensureWorker();
        if (!w) {
          try { resolve(unwrapPortfolioEnvelope(runLocal(task, payload))); } catch (err) { reject(err); }
          return;
        }
        clearIdleTimer();
        const id = ++seq;
        pending.set(id, { resolve, reject, task, payload });
        try {
          w.postMessage({ id, task, payload, wrapPortfolioMeta: /^portfolio/.test(String(task).trim().toLowerCase()) });
        } catch (err) {
          pending.delete(id);
          workerBroken = true;
          stopWorker();
          try { resolve(unwrapPortfolioEnvelope(runLocal(task, payload))); } catch (localErr) { reject(localErr || err); }
        }
      });
    }

    function terminate() {
      for (const entry of pending.values()) entry.reject(new Error("Quant worker terminated"));
      pending.clear();
      stopWorker();
      workerBroken = false;
    }

    function stats() {
      return { available: Boolean(WorkerCtor), workerAlive: Boolean(worker), workerBroken, pending: pending.size, maxPending, idleTimeoutMs, workerSpawns, tasksCompleted };
    }

    return {
      available: Boolean(WorkerCtor),
      workerUrl,
      request,
      runLocal,
      dixonColes: (payload = {}) => request("dixon-coles", payload),
      copula: (payload = {}) => request("copula", payload),
      portfolioKelly: (payload = {}) => request("portfolio-kelly", payload),
      walkForwardBacktest: (payload = {}) => request("walk-forward-backtest", payload),
      sharpClv: (payload = {}) => request("sharp-clv", payload),
      terminate,
      stats,
      isWorkerBroken: () => workerBroken
    };
  }

  function init(deps = {}) {
    const client = createQuantWorkerClient(deps);
    if (root) root.QuantWorker = client;
    if (root && root.AppUI) root.AppUI.quantWorker = client;
    return client;
  }

  const api = Object.freeze({ createQuantWorkerClient, init, DEFAULT_WORKER_URL });
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) {
    root.QuantWorkerClient = api;
    root.initQuantWorker = init;
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this));
