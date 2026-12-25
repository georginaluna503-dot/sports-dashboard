/* ═══════════════════════════════════════════════════════════════════════
 * sport-models.js — Sport Parameter Registry & PRNG/Normalization Primitives
 *
 * Developer Notes:
 * - Holds SPORT_MODELS, SPORT_PYTH_EXP, SHARP_BOOK_RANK, DEFAULT_LGB_TREES,
 *   canonicalTeamKey, getStatDispersionCV, and deterministic Mulberry32 PRNG.
 * - Must load before quant-engine.js and ml-ratings.js.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SportModels = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  let _engineMath = null;
  function getEngineMath() {
    if (!_engineMath) {
      _engineMath = (typeof globalThis !== "undefined" && globalThis.EngineMath)
        || (typeof window !== "undefined" && window.EngineMath)
        || (typeof require === "function" ? require("./engine-math.js") : null);
    }
    return _engineMath;
  }

  const DEFAULT_MC_TRIALS = 2000;

  const SPORT_MODELS = Object.freeze({
    basketball: {
      family: "pace_efficiency_mc",
      hfaElo: 58, pythExp: 13.91, collegePythExp: 11.5,
      baseSigma: 10.8, refTotal: 226.5, b2bPenaltyElo: -24, b2bMarginPts: -1.8, mcTrialCap: 300
    },
    football: {
      family: "drive_state_key_numbers",
      hfaElo: 52, pythExp: 2.37,
      baseSigma: 12.6, refTotal: 45.5,
      keyNumbers: [
        { k: 3, excess: 0.048 }, { k: -3, excess: 0.048 },
        { k: 7, excess: 0.030 }, { k: -7, excess: 0.030 },
        { k: 10, excess: 0.016 }, { k: -10, excess: 0.016 },
        { k: 14, excess: 0.012 }, { k: -14, excess: 0.012 }
      ]
    },
    soccer: {
      family: "dixon_coles_bivariate_poisson",
      hfaElo: 45, pythExp: 1.35,
      baseSigma: 1.32, refTotal: 2.65, rhoDefault: -0.11
    },
    hockey: {
      family: "dixon_coles_ot_shootout",
      hfaElo: 38, pythExp: 2.05,
      baseSigma: 1.85, refTotal: 6.0, rhoDefault: -0.06, otHomeEdge: 0.515, otDecisionProb: 0.60
    },
    baseball: {
      family: "negbin_pythagorean_log5",
      hfaElo: 26, pythExp: 1.83,
      baseSigma: 2.95, refTotal: 8.8, overdispersionAlpha: 0.14
    },
    tennis:  {
      family: "hierarchical_markov_chain", hfaElo: 0, pythExp: 2.0, baseSigma: 1.35,
      defaultServeHoldPointProb: 0.64,
      defaultServeEdge: 0.07,
      tourSurfacePriors: {
        atp: {
          hard:        { baseServePoint: 0.648, serveEdge: 0.070, gamesPerSet: 9.85, holdRate: 0.815 },
          indoor_hard: { baseServePoint: 0.662, serveEdge: 0.076, gamesPerSet: 10.15, holdRate: 0.840 },
          clay:        { baseServePoint: 0.618, serveEdge: 0.058, gamesPerSet: 9.35, holdRate: 0.755 },
          grass:       { baseServePoint: 0.676, serveEdge: 0.082, gamesPerSet: 10.45, holdRate: 0.865 }
        },
        wta: {
          hard:        { baseServePoint: 0.578, serveEdge: 0.052, gamesPerSet: 9.15, holdRate: 0.665 },
          indoor_hard: { baseServePoint: 0.588, serveEdge: 0.055, gamesPerSet: 9.25, holdRate: 0.685 },
          clay:        { baseServePoint: 0.556, serveEdge: 0.046, gamesPerSet: 8.95, holdRate: 0.620 },
          grass:       { baseServePoint: 0.604, serveEdge: 0.060, gamesPerSet: 9.45, holdRate: 0.715 }
        },
        challenger: {
          hard:        { baseServePoint: 0.632, serveEdge: 0.064, gamesPerSet: 9.65, holdRate: 0.785 },
          indoor_hard: { baseServePoint: 0.644, serveEdge: 0.068, gamesPerSet: 9.85, holdRate: 0.805 },
          clay:        { baseServePoint: 0.604, serveEdge: 0.054, gamesPerSet: 9.20, holdRate: 0.730 },
          grass:       { baseServePoint: 0.658, serveEdge: 0.074, gamesPerSet: 10.10, holdRate: 0.830 }
        },
        itf_men: {
          hard:        { baseServePoint: 0.618, serveEdge: 0.058, gamesPerSet: 9.45, holdRate: 0.755 },
          clay:        { baseServePoint: 0.592, serveEdge: 0.050, gamesPerSet: 9.05, holdRate: 0.705 },
          grass:       { baseServePoint: 0.640, serveEdge: 0.066, gamesPerSet: 9.80, holdRate: 0.795 }
        },
        itf_women: {
          hard:        { baseServePoint: 0.562, serveEdge: 0.048, gamesPerSet: 9.00, holdRate: 0.635 },
          clay:        { baseServePoint: 0.542, serveEdge: 0.042, gamesPerSet: 8.80, holdRate: 0.595 },
          grass:       { baseServePoint: 0.584, serveEdge: 0.054, gamesPerSet: 9.25, holdRate: 0.675 }
        }
      }
    },
    mma:     { family: "logit_finish_variance",     hfaElo: 0, pythExp: 2.0, baseSigma: 2.4 },
    boxing:  { family: "logit_round_variance",      hfaElo: 0, pythExp: 2.0, baseSigma: 4.5 },
    golf:    { family: "strokes_gained_normal",     hfaElo: 0, pythExp: 2.0, baseSigma: 3.2 },
    racing:  { family: "plackett_luce",             hfaElo: 0, pythExp: 2.0, baseSigma: 2.2 },
    esports: { family: "bradley_terry_series",      hfaElo: 0, pythExp: 2.0, baseSigma: 1.35 },
    other:   { family: "gaussian_elo_ensemble",     hfaElo: 35, pythExp: 2.0, baseSigma: 6.0 }
  });

  const SPORT_PYTH_EXP = Object.freeze({
    baseball: 1.83, hockey: 2.05, basketball: 13.91, football: 2.37, soccer: 1.35,
    tennis: 2.0, mma: 2.0, boxing: 2.0, golf: 2.0, racing: 2.0, esports: 2.0, other: 2.0
  });

  const SHARP_BOOK_RANK = Object.freeze({
    pinnacle: 1, "pinnacle odds": 1, novig: 2, prophetx: 3, draftkings: 4, fanduel: 5,
    betmgm: 6, caesars: 7, bovada: 8, "espn bet": 9
  });

  const DEFAULT_LGB_TREES = [
    { feat: 0, thresh: 0.05, left: { feat: 1, thresh: -0.08, leftVal: -0.22, rightVal: -0.04 }, right: { feat: 1, thresh: 0.12, leftVal: 0.08, rightVal: 0.26 } },
    { feat: 1, thresh: 0.0, left: { feat: 2, thresh: 0.15, leftVal: -0.14, rightVal: -0.05 }, right: { feat: 2, thresh: -0.15, leftVal: 0.06, rightVal: 0.18 } },
    { feat: 3, thresh: 0.5, left: { feat: 0, thresh: 0.0, leftVal: -0.08, rightVal: 0.04 }, right: { feat: 0, thresh: 0.0, leftVal: 0.02, rightVal: 0.11 } },
    { feat: 4, thresh: 0.0, leftVal: -0.06, rightVal: 0.06 }
  ];

  function resolveMcTrialBudget(configured, sportCat = "", models = SPORT_MODELS) {
    const n = Number(configured);
    const base = Number.isFinite(n) && n > 0 ? n : DEFAULT_MC_TRIALS;
    const budget = Math.max(120, Math.min(2000, Math.round(base)));
    const capRaw = sportCat === "basketball" ? Number(models?.basketball?.mcTrialCap) : NaN;
    const simCap = Number.isFinite(capRaw) && capRaw > 0 ? capRaw : budget;
    return { simTrials: Math.min(budget, Math.max(120, Math.round(simCap))), mcTrials: Math.max(150, Math.min(2000, budget)) };
  }

  const teamKeyCache = new Map();
  function canonicalTeamKey(name = "") {
    const raw = String(name || "");
    const hit = teamKeyCache.get(raw);
    if (hit !== undefined) return hit;
    const val = raw.toLowerCase().replace(/\b(the|fc|sc|cf|afc|club)\b/g, "").replace(/[^a-z0-9]/g, "");
    if (teamKeyCache.size >= 5000) teamKeyCache.clear();
    teamKeyCache.set(raw, val);
    return val;
  }

  function normalizeTeamKey(name = "") { return canonicalTeamKey(name); }

  function getStatDispersionCV(market = "", sport = "") {
    const m = String(market || "").toLowerCase();
    const sc = String(sport || "").toLowerCase();
    if (/quarters with|double-double|triple-double/.test(m)) return 0.65;
    if (/points|pts|pra/.test(m) && !/3|three|kicking/.test(m)) return sc === "hockey" ? 0.55 : 0.24;
    if (/rebounds|assists|reb|ast|pass|tackle|dribble|clearance/.test(m)) return 0.34;
    if (/passing\s*yards/.test(m)) return 0.22;
    if (/rushing\s*yards|receiving\s*yards/.test(m)) return 0.42;
    if (/strikeouts|shots|saves|threes|3-pt|3pm|dunk/.test(m)) return 0.48;
    if (/goals|home\s*runs|touchdowns|td/.test(m)) return 0.72;
    if (/kill|k\/d|punch/.test(m)) return sc === "esports" ? 0.31 : 0.27;
    if (/fantasy/.test(m)) return 0.26;
    return 0.30;
  }

  // Deterministic PRNG primitives are owned by EngineMath.
  function seededHash(str = "") { return getEngineMath().seededHash(str); }
  function mulberry32(seed) { return getEngineMath().mulberry32(seed); }
  function sampleStandardNormal(rng) { return getEngineMath().sampleStandardNormal(rng); }

  return {
    DEFAULT_MC_TRIALS,
    resolveMcTrialBudget,
    SPORT_MODELS,
    SPORT_PYTH_EXP,
    SHARP_BOOK_RANK,
    DEFAULT_LGB_TREES,
    canonicalTeamKey,
    normalizeTeamKey,
    getStatDispersionCV,
    seededHash,
    mulberry32,
    sampleStandardNormal
  };
});
