// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/props.mjs — Player props evaluation endpoint module
 *
 * Reuses the dashboard quant-engine.js so Worker and client math stay in one
 * place. Requests are serialized because quant-engine keeps module-level
 * rating state and host bindings. The client falls back to local evaluation
 * when this endpoint is unavailable.
 * ═══════════════════════════════════════════════════════════════════════ */

import QE from "../quant-engine.js";
import SU from "../stats-utils.js";

export const PROPS_EVAL_SCHEMA = "sports-props-eval-v2";
export const PROPS_EVAL_MAX_PROPS = 5000;

let _queue = Promise.resolve();

function runSerialized(fn) {
  const next = _queue.then(fn, fn);
  _queue = next.then(() => undefined, () => undefined);
  return next;
}

function toMap(raw) {
  if (raw instanceof Map) return new Map(raw);
  if (Array.isArray(raw)) return new Map(raw);
  if (raw && typeof raw === "object") return new Map(Object.entries(raw));
  return new Map();
}

function reviveSnapshot(raw) {
  if (!raw || typeof raw !== "object") return null;
  const processedGames = raw.processedGames instanceof Set
    ? new Set(raw.processedGames)
    : new Set(Array.isArray(raw.processedGames) ? raw.processedGames : (raw.processedGames && typeof raw.processedGames === "object" ? Object.keys(raw.processedGames) : []));
  return {
    ...raw,
    elo: toMap(raw.elo),
    glicko2: toMap(raw.glicko2),
    processedGames,
    teamStats: toMap(raw.teamStats),
    propTeamSignals: toMap(raw.propTeamSignals),
    playerStats: toMap(raw.playerStats),
    spforgeAgg: toMap(raw.spforgeAgg),
    betBetterSrs: toMap(raw.betBetterSrs),
    standingsMap: toMap(raw.standingsMap),
    injuries: toMap(raw.injuries),
    teamInjuries: toMap(raw.teamInjuries),
    lineups: toMap(raw.lineups),
    teamEfficiency: toMap(raw.teamEfficiency),
    espnPredictor: toMap(raw.espnPredictor)
  };
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeBookCounts(raw) {
  if (!Array.isArray(raw)) return undefined;
  const out = [];
  for (const entry of raw.slice(0, 6000)) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
    const n = Number(entry[1]);
    if (!Number.isFinite(n)) continue;
    out.push([entry[0], Math.max(1, Math.min(50, Math.floor(n)))]);
  }
  return out;
}

function sanitizeSharpAnchors(raw) {
  if (!Array.isArray(raw)) return undefined;
  const out = [];
  for (const entry of raw.slice(0, 6000)) {
    if (!Array.isArray(entry) || typeof entry[0] !== "string" || !entry[1] || typeof entry[1] !== "object") continue;
    const anchor = entry[1];
    const rank = Number(anchor.rank);
    const nvOver = Number(anchor.nvOver);
    if (!Number.isFinite(rank) || !Number.isFinite(nvOver)) continue;
    out.push([entry[0], {
      rank: Math.max(0, Math.min(99, Math.floor(rank))),
      nvOver: Math.max(0, Math.min(1, nvOver)),
      book: String(anchor.book || "").slice(0, 80)
    }]);
  }
  return out;
}

function sanitizeOptions(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  if (src.copulaTrials !== undefined) out.copulaTrials = Math.floor(clampNumber(src.copulaTrials, 200, 4000, 1000));
  if (src.maxCopulaGroups !== undefined) out.maxCopulaGroups = Math.floor(clampNumber(src.maxCopulaGroups, 1, 24, 12));
  if (src.sliceBudgetMs !== undefined) out.sliceBudgetMs = Math.floor(clampNumber(src.sliceBudgetMs, 2, 100, 25));
  else out.sliceBudgetMs = 25;
  if (typeof src.fullSim === "boolean") out.fullSim = src.fullSim;
  if (typeof src.fullSimProps === "boolean") out.fullSimProps = src.fullSimProps;
  if (typeof src.fullSimBb === "boolean") out.fullSimBb = src.fullSimBb;
  if (src.skipPortfolio === true) out.skipPortfolio = true;
  if (src.skipCopula === true) out.skipCopula = true;
  const bookCounts = sanitizeBookCounts(src.propBookCounts);
  const sharpAnchors = sanitizeSharpAnchors(src.sharpAnchors);
  const bbBookCounts = sanitizeBookCounts(src.bbPropBookCounts);
  const bbSharpAnchors = sanitizeSharpAnchors(src.bbSharpAnchors);
  if (bookCounts) out.propBookCounts = bookCounts;
  if (sharpAnchors) out.sharpAnchors = sharpAnchors;
  if (bbBookCounts) out.bbPropBookCounts = bbBookCounts;
  if (bbSharpAnchors) out.bbSharpAnchors = bbSharpAnchors;
  return out;
}

function buildHostState(payload) {
  const src = payload.state && typeof payload.state === "object" ? payload.state : {};
  const pickObj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  const pickArr = (v) => (Array.isArray(v) ? v : []);
  const settings = pickObj(src.settings);
  const dataSettings = pickObj(src.dataSettings);
  // Whitelist non-secret engine settings. Never forward worker URLs or tokens.
  const safeSettings = {
    bbWeight: clampNumber(settings.bbWeight, 0, 1, 0.25),
    kellyMult: clampNumber(settings.kellyMult, 0, 1, 0.25),
    minEdge: clampNumber(settings.minEdge, -100, 25, 2)
  };
  const safeData = {
    mcTrials: dataSettings.mcTrials === undefined ? undefined : Math.floor(clampNumber(dataSettings.mcTrials, 20, 2000, 450)),
    copulaTrials: dataSettings.copulaTrials === undefined ? undefined : Math.floor(clampNumber(dataSettings.copulaTrials, 200, 4000, 1000)),
    minEvPct: clampNumber(dataSettings.minEvPct, -50, 50, 1.5),
    minWinProbPct: clampNumber(dataSettings.minWinProbPct, 0, 100, 52.5),
    strongHitRatePct: clampNumber(dataSettings.strongHitRatePct, 0, 100, 60)
  };
  const filters = pickObj(src.filters);
  return {
    scores: pickArr(src.scores),
    props: pickArr(payload.props),
    betBetterProps: pickArr(payload.betBetterProps),
    betBetterPredictions: pickArr(src.betBetterPredictions),
    betBetterRankings: pickArr(src.betBetterRankings),
    pregameSnapshots: pickObj(src.pregameSnapshots),
    standings: pickArr(src.standings),
    leagueStats: pickObj(src.leagueStats),
    teamHistory: pickObj(src.teamHistory),
    betLedger: pickArr(src.betLedger),
    settings: safeSettings,
    dataSettings: safeData,
    filters: { sportsbook: String(filters.sportsbook || "PRIMARY") },
    lastUpdated: Number.isFinite(Number(src.lastUpdated)) ? Number(src.lastUpdated) : 0
  };
}

/**
 * Evaluate props with the shared quant engine inside the Worker.
 * @param {any} payload
 * @param {{ QE?: any, source?: string }} [deps]
 */
export async function evaluatePropsPayload(payload, deps = {}) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    const err = /** @type {any} */ (new Error("Request body must be a JSON object"));
    err.status = 400;
    throw err;
  }
  const rawProps = Array.isArray(payload.props) ? payload.props : [];
  const rawBb = Array.isArray(payload.betBetterProps) ? payload.betBetterProps : [];
  if (!Array.isArray(payload.props) && !Array.isArray(payload.betBetterProps)) {
    const err = /** @type {any} */ (new Error("props or betBetterProps must be an array"));
    err.status = 400;
    throw err;
  }
  if (rawProps.length + rawBb.length > PROPS_EVAL_MAX_PROPS) {
    const err = /** @type {any} */ (new Error(`Too many props; maximum is ${PROPS_EVAL_MAX_PROPS}`));
    err.status = 413;
    throw err;
  }
  const qe = deps.QE || QE;
  if (!qe || typeof qe.evaluateAllPropsAsync !== "function") {
    throw new Error("QuantEngine.evaluateAllPropsAsync is unavailable in worker");
  }
  const snapshot = reviveSnapshot(payload.engineState);
  const hostState = buildHostState(payload);
  const options = sanitizeOptions(payload.options);

  return runSerialized(async () => {
    qe.configure({
      getState: () => hostState,
      log: () => {},
      fmtGameDateTime: (ts, isoStr = "", fallbackStatus = "") => fallbackStatus || "Scheduled",
      dedupeGamesList: (list = []) => list
    });
    if (snapshot && typeof qe.restoreEngineState === "function") {
      qe.restoreEngineState(snapshot, { clone: false });
    } else if (typeof qe.resetEngine === "function") {
      qe.resetEngine();
    }
    const startedAt = Date.now();
    const result = await qe.evaluateAllPropsAsync(options);
    if (result === null || result === undefined) {
      const err = /** @type {any} */ (new Error("Prop evaluation was cancelled or superseded"));
      err.status = 409;
      throw err;
    }
    const props = Array.isArray(hostState.props) ? hostState.props : [];
    const betBetterProps = Array.isArray(hostState.betBetterProps) ? hostState.betBetterProps : [];
    // Bias diagnostic: mean(model_prob - market_fair_prob) separately for all
    // rows, OVER leans and UNDER leans, grouped by market family.
    let biasDiagnostic = null;
    try {
      biasDiagnostic = SU && typeof SU.computePropBiasDiagnostic === "function"
        ? SU.computePropBiasDiagnostic([...props, ...betBetterProps])
        : null;
      if (biasDiagnostic && biasDiagnostic.flagged && biasDiagnostic.flagged.length) {
        console.warn("prop bias diagnostic flagged:", JSON.stringify(biasDiagnostic.flagged));
      }
    } catch (_) { biasDiagnostic = null; }
    return {
      schema: PROPS_EVAL_SCHEMA,
      source: String(deps.source || "cloudflare-worker"),
      generatedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt,
      counts: { props: props.length, betBetterProps: betBetterProps.length },
      biasDiagnostic,
      props,
      betBetterProps,
      sgpCopulaByGame: hostState.sgpCopulaByGame && typeof hostState.sgpCopulaByGame === "object" ? hostState.sgpCopulaByGame : null
    };
  });
}
