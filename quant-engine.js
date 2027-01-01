// @ts-check
// sports-dashboard conservative audit patch v2
/* ═══════════════════════════════════════════════════════════════════════
 * quant-engine.js — Core Quantitative Modeling & Portfolio Engine (UMD)
 *
 * Developer Notes:
 * - Architecture: Orchestrates Elo/Glicko-2, Dixon-Coles, LightGBM/XGBoost,
 *   Monte Carlo simulators, and fractional Kelly portfolio sizing. Delegates
 *   extracted domains to SportModels, Calibration, PropCalibration, MlRatings,
 *   SimModels, EngineMath, EngineBettingMath, EngineFeatures,
 *   EnginePropDistributions, EngineSimulation, and EngineEvaluation. Load those
 *   modules before quant-engine.js in index.html and test sandboxes.
 * - Invariants: 100% client-side; zero synthetic data; missing sportsbook odds
 *   stay null (never fabricate -110); missing matchup/player data sets
 *   missingModelData=true and forces signal="PASS", kelly=0.
 * - Copula Tail Modeling: simulateCorrelatedPropsCopula() defaults to a
 *   Student-t copula (df=6) using exact regularized incomplete-beta t-quantiles
 *   and chi-squared radial scaling (pass df: null for Gaussian fallback).
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.QuantEngine = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  const _SM = (typeof globalThis !== "undefined" && globalThis.SportModels)
    || (typeof window !== "undefined" && window.SportModels)
    || (typeof require === "function" ? require("./sport-models.js") : null);
  const DEFAULT_MC_TRIALS = _SM && Number.isFinite(Number(_SM.DEFAULT_MC_TRIALS)) ? Number(_SM.DEFAULT_MC_TRIALS) : 2000;
  const resolveMcTrialBudget = _SM ? _SM.resolveMcTrialBudget : null;
  const _PC = (typeof globalThis !== "undefined" && globalThis.PropCalibration)
    || (typeof window !== "undefined" && window.PropCalibration)
    || (typeof require === "function" ? require("./prop-calibration.js") : null);
  const _ML = (typeof globalThis !== "undefined" && globalThis.MlRatings)
    || (typeof window !== "undefined" && window.MlRatings)
    || (typeof require === "function" ? require("./ml-ratings.js") : null);
  const _SIM = (typeof globalThis !== "undefined" && globalThis.SimModels)
    || (typeof window !== "undefined" && window.SimModels)
    || (typeof require === "function" ? require("./sim-models.js") : null);
  const _CAL = (typeof globalThis !== "undefined" && globalThis.Calibration)
    || (typeof window !== "undefined" && window.Calibration)
    || (typeof require === "function" ? require("./calibration.js") : null);
  const _SU = (typeof globalThis !== "undefined" && globalThis.StatsUtils)
    || (typeof window !== "undefined" && window.StatsUtils)
    || (typeof require === "function" ? require("./stats-utils.js") : null);
  const isValidCompletedGame = _SU && typeof _SU.isValidCompletedGame === "function"
    ? _SU.isValidCompletedGame
    : (g) => Boolean(g && g.completed === true);

  const _MATH = (typeof globalThis !== "undefined" && globalThis.EngineMath)
    || (typeof window !== "undefined" && window.EngineMath)
    || (typeof require === "function" ? require("./engine-math.js") : null);
  const _SOCCER = (typeof globalThis !== "undefined" && globalThis.EngineSoccer)
    || (typeof window !== "undefined" && window.EngineSoccer)
    || (typeof require === "function" ? require("./engine-soccer.js") : null);
  const _BET = (typeof globalThis !== "undefined" && globalThis.EngineBettingMath)
    || (typeof window !== "undefined" && window.EngineBettingMath)
    || (typeof require === "function" ? require("./betting-math.js") : null);
  const _FEAT = (typeof globalThis !== "undefined" && globalThis.EngineFeatures)
    || (typeof window !== "undefined" && window.EngineFeatures)
    || (typeof require === "function" ? require("./engine-features.js") : null);
  const _PROPS = (typeof globalThis !== "undefined" && globalThis.EnginePropDistributions)
    || (typeof window !== "undefined" && window.EnginePropDistributions)
    || (typeof require === "function" ? require("./engine-prop-distributions.js") : null);
  const _SIMD = (typeof globalThis !== "undefined" && globalThis.EngineSimulation)
    || (typeof window !== "undefined" && window.EngineSimulation)
    || (typeof require === "function" ? require("./engine-simulation.js") : null);
  const _EVAL = (typeof globalThis !== "undefined" && globalThis.EngineEvaluation)
    || (typeof window !== "undefined" && window.EngineEvaluation)
    || (typeof require === "function" ? require("./engine-evaluation.js") : null);

  // External host bindings (configured by dashboard; safe defaults for headless/Node tests)
  /** @type {any} */
  let _host = {
    getState: () => ({
      scores: [], props: [], betBetterProps: [], betBetterPredictions: [],
      betBetterRankings: [], pregameSnapshots: {},
      settings: { bbWeight: 0.15, kellyMult: 0.25, minEdge: 2 },
      dataSettings: { mcTrials: DEFAULT_MC_TRIALS, minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60 },
      filters: { sportsbook: "PRIMARY" },
      lastUpdated: 0
    }),
    log: () => {},
    fmtGameDateTime: (ts, isoStr = "", fallbackStatus = "") => fallbackStatus || "Scheduled",
    dedupeGamesList: (list = []) => list
  };

  const defaultHostState = _host.getState();
  _host.getState = () => defaultHostState;

  /** @type {any} */
  const state = new Proxy({}, {
    get(_, prop) { return _host.getState()[prop]; },
    set(_, prop, val) { _host.getState()[prop] = val; return true; }
  });
  function logMath(msg, level = "info") { _host.log("ENGINE", msg, level); }
  function fmtGameDateTime(ts, isoStr = "", fallbackStatus = "") { return _host.fmtGameDateTime(ts, isoStr, fallbackStatus); }
  function dedupeGamesList(list = []) { return _host.dedupeGamesList(list); }

  function configure(opts = {}) {
    if (opts && typeof opts === "object") _host = { ..._host, ...opts };
  }
  function getHostConfig() { return { ..._host }; }

  // Sport-specific key and dispersion helpers are owned by SportModels.
  function canonicalTeamKey(name = "") { return _SM.canonicalTeamKey(name); }
  function normalizeTeamKey(name = "") { return _SM.normalizeTeamKey(name); }
  function getStatDispersionCV(market = "", sport = "") { return _SM.getStatDispersionCV(market, sport); }

  const {
    seededHash, mulberry32, sampleStandardNormal, samplePoisson, sampleGamma, sampleNegBin, poissonBinomialPMF
  } = _MATH;
  /* ───────────────────────────────────────────────────────────────
   * 3. PATCHED MODELING ENGINE V1.1
   * ─────────────────────────────────────────────────────────────── */
  const LruMap = _MATH.LruMap;
  const matchupSimCache = new LruMap(2048);
  let _engineVersion = 1;
  const _cacheStats = { hits: 0, misses: 0 };

  const SPORT_MODELS = _SM ? _SM.SPORT_MODELS : Object.freeze({});
  const SPORT_PYTH_EXP = _SM ? _SM.SPORT_PYTH_EXP : Object.freeze({});
  const DEFAULT_LGB_TREES = _SM ? _SM.DEFAULT_LGB_TREES : [];

  const ratingStore = {
    elo: new Map(), glicko2: new Map(), processedGames: new Set(),
    calibration: _CAL.createDefaultCalibration(),
    lgbSamples: [], lgbTrees: null, xgbTrees: null, gbdtValidation: null, dcParams: {}, teamStats: new Map(), propTeamSignals: new Map(), playerStats: new Map(), spforgeAgg: new Map(), betBetterSrs: new Map(), standingsMap: new Map(), injuries: new Map(), teamInjuries: new Map(), lineups: new Map(), teamEfficiency: new Map(), espnPredictor: new Map(), situationalScales: { weather: 1.0, altitude: 1.0, qbInjury: 1.0 }
  };

  const {
    clamp, sigmoid, clampProb, safeLogit, normalCDF, normalCdfPrecise, probit, logGamma, poissonPMF, poissonCDF,
    negBinPMF, negBinomialCDF, logNormalCDF, choleskyDecompose
  } = _MATH;
  const TEAM_ABBR_ALIASES = { gsw: "gs", gs: "gs", nop: "no", no: "no", nyk: "ny", ny: "ny", sas: "sa", sa: "sa", uta: "uta", utah: "uta", was: "was", wsh: "was", lac: "lac", lal: "lal", la: "lal", tbl: "tbl", tb: "tbl", njd: "njd", nj: "njd", sjs: "sjs", sj: "sjs", bkn: "bkn", brk: "bkn", phx: "phx", pho: "phx", cha: "cha", cho: "cha", okc: "okc" };
  function normalizeTeamAbbr(raw) {
    const key = normalizeTeamKey(raw);
    return TEAM_ABBR_ALIASES[key] || key;
  }
  function canonicalTeamAbbr(raw) { return normalizeTeamAbbr(raw); }
  function normalizeTeamAlias(raw) { return normalizeTeamAbbr(raw); }
  function canonicalTeamAlias(raw) { return normalizeTeamAbbr(raw); }
  function teamsMatchFuzzy(a, b) {
    const na = normalizeTeamAbbr(a), nb = normalizeTeamAbbr(b);
    if (!na || !nb) return false;
    return na === nb || na.includes(nb) || nb.includes(na);
  }
  function getSportHfa(sportCat) {
    return (SPORT_MODELS[sportCat] || SPORT_MODELS.other).hfaElo;
  }
  // Pre-index completed games per team so rest-day lookups are not O(games^2).
  const _restIndexCache = new WeakMap();
  function _restTimesForTeam(teamName, gamesList) {
    const list = gamesList || [];
    let idx = _restIndexCache.get(list);
    if (!idx || idx.len !== list.length) {
      const raw = [];
      for (const g of list) {
        if (!g || !isGameConcluded(g)) continue;
        const gm = Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : Date.parse(g.date || "");
        if (!Number.isFinite(gm)) continue;
        const hN = normalizeTeamKey(g.homeFull || g.home), aN = normalizeTeamKey(g.awayFull || g.away);
        raw.push({ gm, names: [hN, aN].filter(Boolean) });
      }
      idx = { len: list.length, raw, byTeam: new Map() };
      _restIndexCache.set(list, idx);
    }
    const tk = normalizeTeamKey(teamName);
    if (!tk) return [];
    let times = idx.byTeam.get(tk);
    if (!times) {
      times = [];
      for (const r of idx.raw) {
        for (const n of r.names) {
          if (n === tk || n.includes(tk) || tk.includes(n)) { times.push(r.gm); break; }
        }
      }
      times.sort((a, b) => a - b);
      idx.byTeam.set(tk, times);
    }
    return times;
  }
  function findLastRestHours(teamName, beforeTs, gamesList = state.scores) {
    const targetMs = Number(beforeTs) > 0 ? Number(beforeTs) : Date.now();
    const cutoff = targetMs - 6 * 3600000;
    const times = _restTimesForTeam(teamName, gamesList);
    let lo = 0, hi = times.length - 1, bestMs = -Infinity;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (times[mid] < cutoff) { bestMs = times[mid]; lo = mid + 1; } else hi = mid - 1; }
    if (!Number.isFinite(bestMs)) return 72;
    return clamp((targetMs - bestMs) / 3600000, 12, 240);
  }

  function getEloState(teamKey) { if (!ratingStore.elo.has(teamKey)) ratingStore.elo.set(teamKey, 1500); return ratingStore.elo.get(teamKey); }
  function getGlicko2State(teamKey) { if (!ratingStore.glicko2.has(teamKey)) ratingStore.glicko2.set(teamKey, { r: 1500, rd: 220, vol: 0.06 }); return ratingStore.glicko2.get(teamKey); }
  function glicko2Step(player, opp, score) { return _ML.glicko2Step(player, opp, score); }
  function evalLgbTree(node, feats) { return _ML.evalLgbTree(node, feats); }
  function trainXGBoostModel(samples = [], nEstimators = 28, lr = 0.08, lambdaReg = 1.5, alphaReg = 0.25, gamma = 0.02, valSamples = null, options = {}) { return _ML.trainXGBoostModel(samples, nEstimators, lr, lambdaReg, alphaReg, gamma, valSamples, options); }
  function trainLightGBMModel(samples = [], nEstimators = 28, lr = 0.08, lambdaReg = 1.2, valSamples = null, options = {}) { return _ML.trainLightGBMModel(samples, nEstimators, lr, lambdaReg, valSamples, options); }
  function fitDixonColesForSport(sportCat, games = state.scores, opts = {}) { return _ML.fitDixonColesForSport(sportCat, games, { ratingStore, canonicalTeamKey, normalizeTeamKey, isGameConcluded, getLeagueScoringBaseline }, opts); }

  /* Betting math is owned by betting-math.js; blendLogitProbability binds state defaults here. */
  const {
    parseAmericanOdds, impliedProb, decimalFromAmerican, probToAmerican,
    noVigMultiWay, noVigTwoWay, shinNoVig, toPointsShare, adaptiveModelWeight,
    expectedValueAsianQuarterLine, computeSyntheticPinnacleConsensus, detectMarketSteamMove
  } = _BET;
  function blendLogitProbability(mktProb, modProb, w = state.settings?.bbWeight) {
    return _BET.blendLogitProbability(mktProb, modProb, w);
  }
  // Lower the model weight when either team has thin history or high Glicko RD.
  // An empty rating store keeps the configured base weight for isolated calls.
  /** @param {any} baseWeight @param {any} [opts] */
  function modelWeightForMatchup(baseWeight, opts = {}) {
    const o = opts && typeof opts === "object" ? opts : {};
    const store = ratingStore;
    const hasStore = Boolean(store && ((store.teamStats && store.teamStats.size > 0) || (store.glicko2 && store.glicko2.size > 0)));
    if (!hasStore) return adaptiveModelWeight(baseWeight, { storeHasData: false });
    const homeName = o.homeTeam || o.homeName || "";
    const awayName = o.awayTeam || o.awayName || "";
    if (!homeName || !awayName) return adaptiveModelWeight(baseWeight, { storeHasData: false });
    const sportTag = String(o.sport || "other");
    const gamesOf = (n) => {
      const rec = store.teamStats && store.teamStats.get(`${sportTag}|${canonicalTeamKey(n)}`);
      return rec && Number.isFinite(Number(rec.games)) ? Number(rec.games) : 0;
    };
    const rdOf = (n) => {
      const rec = store.glicko2 && store.glicko2.get(`${sportTag}:${normalizeTeamKey(n)}`);
      return rec && Number.isFinite(Number(rec.rd)) ? Number(rec.rd) : 350;
    };
    return adaptiveModelWeight(baseWeight, {
      storeHasData: true,
      homeGames: gamesOf(homeName), awayGames: gamesOf(awayName),
      homeRd: rdOf(homeName), awayRd: rdOf(awayName)
    });
  }
  function marketAnchoredBlend(mktProb, modProb, w = state.settings?.bbWeight, maxShift = 0.03) {
    return _BET.marketAnchoredBlend(mktProb, modProb, w, maxShift);
  }
  function spreadCoverProb(teamSpread, sportCat, expectedMargin = 0, totalPts = null) {
    if (teamSpread === null || teamSpread === undefined || teamSpread === "") return null;
    const num = parseFloat(String(teamSpread).replace(/[^+\-0-9.]/g, ""));
    if (!Number.isFinite(num)) return null;
    const spCfg = SPORT_MODELS[sportCat] || SPORT_MODELS.other;
    const baseSigma = sportCat === "tennis" ? (Math.abs(num) <= 2.5 ? 1.35 : 4.2)
      : sportCat === "esports" ? (Math.abs(num) <= 2.5 ? 1.35 : 5.5)
      : sportCat === "mma" ? (Math.abs(num) <= 3.5 ? 2.4 : 4.5)
      : (spCfg.baseSigma || 6.0);
    let marginSigma = getCalibratedMarginSigma(sportCat, baseSigma);
    if (Number.isFinite(Number(totalPts)) && Number(totalPts) > 0 && spCfg.refTotal) {
      marginSigma = marginSigma * clamp(Math.sqrt(Number(totalPts) / spCfg.refTotal), 0.88, 1.15);
    }
    const isIntSpread = Math.abs(num - Math.round(num)) < 1e-6;
    let contProb;
    if (isIntSpread) {
      const pWin = 1 - normalCDF(-num + 0.5, expectedMargin, marginSigma);
      const pPush = Math.max(0, normalCDF(-num + 0.5, expectedMargin, marginSigma) - normalCDF(-num - 0.5, expectedMargin, marginSigma));
      contProb = pWin / Math.max(1e-6, 1 - pPush);
    } else contProb = 1 - normalCDF(-num, expectedMargin, marginSigma);
    if (sportCat !== "football" || !Array.isArray(spCfg.keyNumbers)) return clampProb(contProb);
    const keyNumbers = spCfg.keyNumbers;
    let adj = 0;
    for (const kn of keyNumbers) {
      const dist = kn.k + num; if (Math.abs(dist) > 1.0) continue;
      const density = normalCDF(kn.k + 0.5, expectedMargin, marginSigma) - normalCDF(kn.k - 0.5, expectedMargin, marginSigma);
      const refDensity = 1 / (marginSigma * Math.sqrt(2 * Math.PI));
      const weight = Math.min(1.8, Math.max(0.4, density / refDensity));
      if (dist > 1e-6) adj += 0.5 * kn.excess * weight * (1 - 0.5 * Math.min(1, dist));
      else if (dist < -1e-6) adj -= 0.5 * kn.excess * weight * (1 - 0.5 * Math.min(1, -dist));
    }
    return clampProb(contProb + adj);
  }
  const { expectedValue } = _BET;
  const _betKellyFraction = _BET.kellyFraction, _betQuantKellySizing = _BET.quantKellySizing;
  function kellyFraction(prob, odds, mult = state.settings.kellyMult) {
    return _betKellyFraction(prob, odds, mult);
  }
  function quantKellySizing(prob, odds, posteriorSd = 0.04, mult = state.settings.kellyMult, marketProb = null) {
    return _betQuantKellySizing(prob, odds, posteriorSd, mult, marketProb);
  }
  const { jacobiEigenSymmetric, projectCorrelationToPSD, projectCappedSimplex } = _BET;
  let _kellyOpt = null;
  let _kellyOptModule = null;
  function getKellyOptimizer() {
    if (_kellyOpt) return _kellyOpt;
    let mod = (typeof window !== "undefined" && window.KellyOptimizer) ? window.KellyOptimizer : ((typeof globalThis !== "undefined" && globalThis.KellyOptimizer) ? globalThis.KellyOptimizer : null);
    if (!mod && typeof require === "function") {
      try { mod = require("./kelly-optimizer.js"); } catch (_) {}
    }
    if (mod) _kellyOptModule = mod;
    if (mod && typeof mod.createKellyOptimizer === "function") {
      let empiricalCorrelation = null;
      const pcMod = getOptionalEngineModule("PropCorrelations", "./prop-correlations.js");
      if (pcMod && typeof pcMod.createCrossMarketCorrelationResolver === "function") {
        empiricalCorrelation = pcMod.createCrossMarketCorrelationResolver({
          ratingStore,
          canonicalPlayerKey,
          canonicalTeamKey,
          normalizePlayerStatKey
        });
      }
      _kellyOpt = mod.createKellyOptimizer({
        canonicalPlayerKey,
        canonicalTeamKey,
        projectCorrelationToPSD,
        projectCappedSimplex,
        empiricalCorrelation
      });
    }
    return _kellyOpt;
  }
  function getPortfolioRiskPolicy() {
    const opt = getKellyOptimizer();
    const mod = _kellyOptModule;
    const pick = (key, fallback) => {
      const raw = Number(opt?.[key] ?? mod?.[key]);
      return Number.isFinite(raw) && raw >= 0 ? raw : fallback;
    };
    return {
      maxGrossExposure: pick("DEFAULT_MAX_GROSS_EXPOSURE", 0.25) || 0.25,
      haltResidualThreshold: pick("HALT_RESIDUAL_THRESHOLD", 0.001),
      maxGameExposure: pick("DEFAULT_MAX_GAME_EXPOSURE", 0.12),
      maxSingleBet: pick("DEFAULT_MAX_SINGLE_BET", 0.08),
      maxIlliquidPropBet: pick("DEFAULT_MAX_ILLIQUID_PROP_EXPOSURE", 0.045),
      advisoryCaps: { ...(mod?.ADVISORY_CAPS || { singleBet: 0.03, sameGame: 0.05, league: 0.10, book: 0.15 }) }
    };
  }
  function normalizeOpenPosition(entry) {
    const opt = getKellyOptimizer();
    if (opt && typeof opt.normalizeOpenPosition === "function") return opt.normalizeOpenPosition(entry);
    if (_kellyOptModule && typeof _kellyOptModule.normalizeOpenPosition === "function") return _kellyOptModule.normalizeOpenPosition(entry);
    return null;
  }
  function estimateBetCorrelation(a, b) {
    const opt = getKellyOptimizer();
    return opt ? opt.estimateBetCorrelation(a, b) : 0.0;
  }
  function getLedgerExecutionFeedback(rows = state.betLedger) {
    if (!Array.isArray(rows) || !rows.length) return null;
    const g = typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : null);
    let fn = null;
    if (g && g.LedgerController && typeof g.LedgerController.computeLedgerExecutionFeedback === "function") fn = g.LedgerController.computeLedgerExecutionFeedback;
    else if (g && g.LedgerExecutionFeedback && typeof g.LedgerExecutionFeedback.computeLedgerExecutionFeedback === "function") fn = g.LedgerExecutionFeedback.computeLedgerExecutionFeedback;
    if (!fn) {
      const lc = getOptionalEngineModule("LedgerController", "./ledger-controller.js");
      if (lc && typeof lc.computeLedgerExecutionFeedback === "function") fn = lc.computeLedgerExecutionFeedback;
    }
    return typeof fn === "function" ? fn(rows) : null;
  }
  function getOptionalMultiBookConsensus(providers) {
    const g = typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : null);
    let fn = null;
    if (g && g.EspnMultiBookAggregator && typeof g.EspnMultiBookAggregator.aggregateMultiBookProviders === "function") fn = g.EspnMultiBookAggregator.aggregateMultiBookProviders;
    else if (g && g.EspnHistoricalOdds && typeof g.EspnHistoricalOdds.aggregateMultiBookProviders === "function") fn = g.EspnHistoricalOdds.aggregateMultiBookProviders;
    if (!fn) {
      const eho = getOptionalEngineModule("EspnHistoricalOdds", "./espn-historical-odds.js");
      if (eho && typeof eho.aggregateMultiBookProviders === "function") fn = eho.aggregateMultiBookProviders;
    }
    return typeof fn === "function" ? fn(providers) : null;
  }
  const hasFiniteScoreValue = _MATH.hasNum;
  /** @param {any} [games] @param {any} [context] */
  function backtestDatasetSignature(games, context = {}) {
    /** @type {any} */
    const ctx = context && typeof context === "object" ? context : {};
    const snaps = ctx.pregameSnapshots && typeof ctx.pregameSnapshots === "object" ? ctx.pregameSnapshots : {};
    const rows = (Array.isArray(games) ? games : [])
      .filter(g => g && isGameConcluded(g) && /ESPN/i.test(String(g.source || "")) &&
        hasFiniteScoreValue(g.homeScore) && hasFiniteScoreValue(g.awayScore) &&
        Number(g.homeScore) !== Number(g.awayScore))
      .map(g => {
        const s = snaps[g.id] || null;
        const snapPart = s ? `${s.openHomeMl ?? ""},${s.openAwayMl ?? ""},${s.closeHomeMl ?? ""},${s.closeAwayMl ?? ""},${s.frozen ? 1 : 0}` : "";
        return `${g.id || ""}|${g.startTimestamp || 0}|${g.homeScore}|${g.awayScore}|${g.homeMl ?? ""}|${g.awayMl ?? ""}|${g.hasRealMl ? 1 : 0}|${snapPart}`;
      })
      .sort();
    const rawSharp = ctx.sharpFeed && Array.isArray(ctx.sharpFeed.events) ? ctx.sharpFeed.events : (Array.isArray(ctx.sharpEvents) ? ctx.sharpEvents : []);
    const sharpPart = rawSharp
      .filter(ev => ev && ev.closing)
      .map(ev => `${ev.eventKey || ""}|${ev.closing.homeMl ?? ""}|${ev.closing.awayMl ?? ""}|${ev.startMs ?? ""}`)
      .sort()
      .join(";");
    const meta = `schema=3|bb=${ctx.bbWeight ?? ""}|kelly=${ctx.kellyMult ?? ""}|archive=${ctx.archiveCount ?? 0}|minEdge=${ctx.minEdge ?? ""}|sharp=${sharpPart}`;
    let h = 2166136261 >>> 0;
    const s = `${meta};${rows.join(";")}`;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return `${rows.length}:${h >>> 0}`;
  }
  function openPositionsFromLedger(ledgerEntries) {
    return (Array.isArray(ledgerEntries) ? ledgerEntries : [])
      .filter(b => b && typeof b === "object" && String(b.status || "OPEN").toUpperCase() === "OPEN")
      .map(b => {
        const normalized = normalizeOpenPosition(b);
        if (!normalized) return null;
        const out = { id: b.id, gameId: b.gameId, stakeFraction: normalized.stakeFraction };
        if (b.sport) out.sport = String(b.sport).toLowerCase();
        return out;
      })
      .filter(Boolean);
  }
  function resolvePortfolioSolveOptions(optionsOrLedger = null) {
    let ledgerFeedback = null;
    let openPositions = null;
    let ledgerRows = state.betLedger;
    let bankroll;
    if (Array.isArray(optionsOrLedger)) {
      ledgerRows = optionsOrLedger;
      ledgerFeedback = getLedgerExecutionFeedback(optionsOrLedger);
    } else if (optionsOrLedger && typeof optionsOrLedger === "object") {
      if (Array.isArray(optionsOrLedger.openPositions)) openPositions = optionsOrLedger.openPositions;
      const bankrollRaw = Number(optionsOrLedger.bankroll);
      if (Number.isFinite(bankrollRaw) && bankrollRaw > 0) bankroll = bankrollRaw;
      if (optionsOrLedger.ledgerFeedback) ledgerFeedback = optionsOrLedger.ledgerFeedback;
      else if (optionsOrLedger.useLedgerFeedback === false) ledgerFeedback = null;
      else ledgerFeedback = getLedgerExecutionFeedback(state.betLedger);
    } else {
      ledgerFeedback = getLedgerExecutionFeedback(state.betLedger);
    }
    if (!openPositions) openPositions = openPositionsFromLedger(ledgerRows);
    /** @type {any} */
    const options = { ledgerFeedback, openPositions };
    if (bankroll !== undefined) options.bankroll = bankroll;
    return options;
  }
  function solvePortfolioKelly(bets = [], maxGrossExposure = null, mult = state.settings.kellyMult, optionsOrLedger = null) {
    const opt = getKellyOptimizer();
    if (!opt) return [];
    if (maxGrossExposure === null || maxGrossExposure === undefined || maxGrossExposure === "") {
      maxGrossExposure = getPortfolioRiskPolicy().maxGrossExposure;
    }
    return opt.solvePortfolioKelly(bets, maxGrossExposure, mult, resolvePortfolioSolveOptions(optionsOrLedger));
  }

  /* Calibration math is owned by calibration.js; these wrappers bind ratingStore. */
  function getActiveCalibrationParams(sportCat = null) {
    return _CAL.getActiveCalibrationParams(ratingStore.calibration, sportCat);
  }
  // Cache keys must change when injury or efficiency CONTENT changes, not only
  // when the collection size changes.
  function _cacheContentSignature() {
    const hashMap = (map, fields) => {
      if (!map || !map.size) return "0";
      let h = 2166136261 >>> 0;
      for (const [k, v] of map) {
        const s = `${k}|${fields.map(f => v?.[f] ?? "").join(",")}`;
        for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
      }
      return `${map.size}:${h >>> 0}`;
    };
    const hashArray = (arr, fields) => {
      if (!Array.isArray(arr) || !arr.length) return "0";
      const parts = arr.map(v => fields ? fields.map(f => v?.[f] ?? "").join(",") : JSON.stringify(v));
      parts.sort();
      let h = 2166136261 >>> 0;
      for (const s of parts) { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } }
      return `${arr.length}:${h >>> 0}`;
    };
    return `${hashMap(ratingStore.injuries, ["statusCode", "injuryType", "team", "position"])}`
      + `|${hashMap(ratingStore.teamInjuries, ["outCount", "doubtfulCount", "questionableCount", "probableCount"])}`
      + `|${hashMap(ratingStore.teamEfficiency, ["fgPct", "threePct", "turnovers", "rebounds", "yardsPerPlay", "totalYards", "shotsOnGoal", "possessionPct"])}`
      + `|${hashMap(ratingStore.standingsMap, ["wins", "losses", "ties", "winPct", "homeWinPct", "awayWinPct", "lastTenWinPct", "streakNum", "games"])}`
      + `|${hashMap(ratingStore.teamStats, ["avgFor", "avgAgainst", "atk", "def", "pyth", "games"])}`
      + `|${hashMap(ratingStore.betBetterSrs, ["rating", "record", "pf", "pa"])}`
      + `|${hashArray(state.standings || [], ["sport", "league", "team", "teamFull", "wins", "losses", "ties", "winPct", "homeWinPct", "awayWinPct", "lastTenWinPct", "streakNum", "pf", "pa"])}`
      + `|${hashArray(state.betBetterPredictions || [], ["sportCat", "league", "home", "away", "home_team", "away_team", "win_prob", "prob", "edge", "pick"])}`
      + `|${hashArray(state.betBetterRankings || [], ["sportCat", "league", "team", "rating", "record", "pf", "pa"])}`;
  }
  function getCalibratedMarginSigma(sportCat, staticSigma) {
    return _CAL.getCalibratedMarginSigma(ratingStore.calibration, sportCat, staticSigma);
  }
  function getActiveEnsembleWeights(sportCat = null) {
    return _CAL.getActiveEnsembleWeights(ratingStore.calibration, sportCat);
  }
  function getMarketShrinkWeight(sportCat = null) {
    return _CAL.getMarketShrinkWeight(ratingStore.calibration, sportCat);
  }
  function calibrateProbability(rawProb, sportCat = null) {
    return _CAL.calibrateProbability(ratingStore.calibration, rawProb, sportCat);
  }
  function fitCalibrationTemperature(samples) { return _ML.fitCalibrationTemperature(samples); }
  function computeReliabilityBins(samples, temp = 1.0, bias = 0.0, numBins = 10) { return _ML.computeReliabilityBins(samples, temp, bias, numBins); }
  function getEmpiricalBinConfidence(prob) { return _ML.getEmpiricalBinConfidence(prob, ratingStore); }

  let _archiveCalGamesCache = null;
  function getArchiveSeedCalibrationGames() {
    const seed = (typeof globalThis !== "undefined" && globalThis.ESPN_ARCHIVE_SEED)
      || (typeof window !== "undefined" && window.ESPN_ARCHIVE_SEED) || null;
    if (!seed || !Array.isArray(seed.records) || !seed.records.length) return [];
    if (_archiveCalGamesCache && _archiveCalGamesCache.length) return _archiveCalGamesCache;
    const games = [], seen = new Set();
    for (const r of seed.records) {
      if (!r || r.completed !== true) continue;
      const hs = Number(r.homeScore), as = Number(r.awayScore);
      if (!Number.isFinite(hs) || !Number.isFinite(as)) continue;
      const at = String(r.matchup || "").indexOf(" @ ");
      if (at <= 0) continue;
      const away = String(r.matchup).slice(0, at).trim(), home = String(r.matchup).slice(at + 3).trim();
      if (!away || !home) continue;
      const id = String(r.eventId || (`seed_${r.archiveId}`));
      if (seen.has(id)) continue;
      seen.add(id);
      const open = r.open || {}, close = r.close || {}, primary = r.primary || {};
      const ts = Number(r.startTimestamp) || 0;
      games.push({
        id, espnEventId: String(r.eventId || ""), sport: r.sport || "other", league: r.league || "",
        home, away, homeFull: home, awayFull: away,
        homeScore: hs, awayScore: as,
        status: "Final", completed: true, startTimestamp: ts,
        date: ts > 0 ? new Date(ts).toISOString() : "",
        source: "ESPN", neutralSite: Boolean(r.neutralSite),
        homeMl: primary.homeMl ?? null, awayMl: primary.awayMl ?? null,
        openHomeMl: open.homeMl ?? null, openAwayMl: open.awayMl ?? null,
        closeHomeMl: close.homeMl ?? null, closeAwayMl: close.awayMl ?? null,
        openHomeOdds: open.homeMl ?? null, openAwayOdds: open.awayMl ?? null,
        closeHomeOdds: close.homeMl ?? null, closeAwayOdds: close.awayMl ?? null
      });
    }
    _archiveCalGamesCache = games;
    return games;
  }

  function runEspnCalibration({ log = true } = {}) {
    const prevTennisCal = ratingStore.calibration.tennis;
    let tennisCal = prevTennisCal;
    if (_CAL.runTennisCalibration) {
      tennisCal = _CAL.runTennisCalibration({
        scores: state.scores || [],
        pregameSnapshots: state.pregameSnapshots || {},
        betLedger: state.betLedger || [],
        dedupeGamesList, isGameConcluded, isValidCompletedGame, normalizeTeamKey,
        tennis: _SIM || null, existing: prevTennisCal
      });
      ratingStore.calibration.tennis = tennisCal;
    }
    const tennisCalChanged = JSON.stringify(tennisCal) !== JSON.stringify(prevTennisCal);
    const archiveGames = getArchiveSeedCalibrationGames();
    const calibrationScores = archiveGames.length
      ? [...(state.scores || []), ...archiveGames]
      : (state.scores || []);
    const result = _CAL.runEspnCalibration({
      scores: calibrationScores,
      ratingStore,
      dedupeGamesList,
      isGameConcluded,
      isValidCompletedGame,
      normalizeTeamKey,
      getSportHfa,
      sportPythExp: SPORT_PYTH_EXP,
      getLeagueScoringBaseline,
      toPointsShare,
      pointsShareFromWinProb: _SOCCER ? _SOCCER.pointsShareFromWinProb : null,
      poissonPMF,
      glicko2Step,
      fitCalibrationTemperature,
      computeReliabilityBins,
      fitMetaModel: _ML.fitMetaModel,
      blendEnsembleComponents: _ML.blendEnsembleComponents,
      pregameSnapshots: state.pregameSnapshots || {},
      betLedger: state.betLedger || [],
      tennis: _SIM || null
    });
    if (!result.changed) {
      if (tennisCalChanged) _engineVersion++;
      return result.probCal;
    }
    _engineVersion++;
    runEspnPropCalibration({ log: false });
    const probCal = result.probCal;
    if (log) {
      const brier = probCal.brierCal !== null && probCal.brierCal !== undefined ? Number(probCal.brierCal).toFixed(4) : "--";
      const appliedCal = getActiveCalibrationParams();
      const appliedTemp = appliedCal && Number.isFinite(Number(appliedCal.temp)) ? Number(appliedCal.temp) : Number(probCal.temp);
      logMath(`Calibrated via ${probCal.sourceLabel} [${probCal.evaluationScope}]: T=${appliedTemp.toFixed(3)}, Brier=${brier}`, "ok");
    }
    return probCal;
  }

  function runEspnPropCalibration({ log = true } = {}) {
    if (!_PC?.runEspnPropCalibration) return ratingStore.calibration.propCal;
    const cal = _PC.runEspnPropCalibration({
      ratingStore, computePropOverUnderProb, getStatDispersionCV,
      fitCalibrationTemperature, computeReliabilityBins
    });
    if (log && cal?.sampleCount >= 30) {
      logMath(`Prop Calibrated via ${cal.sourceLabel}: T=${cal.temp.toFixed(3)}, Brier=${cal.brierCal !== null ? cal.brierCal.toFixed(4) : "--"}`, "ok");
    }
    return cal;
  }

  function calibratePropProbability(rawProb, sportCat = null) {
    if (_PC?.calibratePropProbability) return _PC.calibratePropProbability(rawProb, sportCat, ratingStore);
    return clampProb(rawProb);
  }

  function applyPriorSeasonRatings(priorRatings = []) {
    // Seed Elo/Glicko from the previous completed season's standings before
    // replaying in-window games. Only teams keyed by sport+name are seeded;
    // duplicate entries (e.g. a club in both a domestic league and a cup)
    // keep the row with more games. No in-window information is used.
    if (!Array.isArray(priorRatings) || !priorRatings.length) return 0;
    const unique = new Map();
    for (const row of priorRatings) {
      if (!row || typeof row !== "object") continue;
      const sport = String(row.sport || "").toLowerCase();
      const teamName = row.teamFull || row.team || "";
      const norm = normalizeTeamKey(teamName);
      const winPct = Number(row.winPct);
      const games = Number(row.games);
      if (!sport || !norm || !Number.isFinite(winPct) || !Number.isFinite(games) || games < 8) continue;
      const key = `${sport}:${row.league || ""}:${norm}`;
      const prev = unique.get(key);
      if (!prev || games > prev.games) unique.set(key, { sport, key, winPct, games });
    }
    let seeded = 0;
    for (const row of unique.values()) {
      const offset = clamp((row.winPct - 0.5) * 400, -180, 180);
      const rating = Number((1500 + offset).toFixed(1));
      const rd = Number(clamp(260 - 120 * Math.min(1, row.games / 40), 120, 260).toFixed(1));
      if (!ratingStore.elo.has(row.key)) ratingStore.elo.set(row.key, rating);
      if (!ratingStore.glicko2.has(row.key)) ratingStore.glicko2.set(row.key, { r: rating, rd, vol: 0.06 });
      seeded++;
    }
    return seeded;
  }

  function seedRatingsFromGames(games = [], options = {}) {
    _engineVersion++;
    ratingStore.elo.clear(); ratingStore.glicko2.clear(); ratingStore.processedGames.clear();
    ratingStore.lgbSamples = []; ratingStore.lgbTrees = null; ratingStore.xgbTrees = null; ratingStore.gbdtValidation = null;
    for (const key of ["elo", "glicko2", "lightgbm"]) ratingStore.calibration[key] = {logLossSum:0, correct:0, count:0};
    applyPriorSeasonRatings(options && options.priorRatings);
    const ordered = [...games].sort((a, b) => (Number(a.startTimestamp) || 0) - (Number(b.startTimestamp) || 0));
    // Lightweight per-team history for walk-forward features. Rebuilding the
    // full feature store for every game made seeding O(n^2); this matches the
    // decayed teamStats formula while adding only O(team games) per team.
    const teamStatHistory = new Map();
    const lastGameTsByTeam = new Map();
    const computeLocalTeamFeature = (sport, name, ts) => {
      const sportTag = sport || "other";
      const tk = `${sportTag}|${canonicalTeamKey(name)}`;
      const rec = teamStatHistory.get(tk);
      const leagueAvg = rec ? getLeagueScoringBaseline(sportTag, rec.league || "").avg : getLeagueScoringBaseline(sportTag, "").avg;
      if (!rec || !rec.entries.length) return { avgFor: leagueAvg, avgAgainst: leagueAvg, atk: 1.0, def: 1.0, pyth: 0.5, games: 0 };
      let wSum = 0, wFor = 0, wAgainst = 0, count = 0;
      for (const e of rec.entries) {
        if (!(e.ts < ts)) continue;
        const daysAgo = e.ts > 0 ? Math.max(0, (ts - e.ts) / 86400000) : 7;
        const w = Math.exp(-0.005 * Math.min(180, daysAgo));
        wSum += w; wFor += w * e.pf; wAgainst += w * e.pa; count += 1;
      }
      if (!count || !(wSum > 0)) return { avgFor: leagueAvg, avgAgainst: leagueAvg, atk: 1.0, def: 1.0, pyth: 0.5, games: 0 };
      const shrink = count / (count + 4);
      const shrunkFor = shrink * (wFor / Math.max(1e-6, wSum)) + (1 - shrink) * leagueAvg;
      const shrunkAgainst = shrink * (wAgainst / Math.max(1e-6, wSum)) + (1 - shrink) * leagueAvg;
      const gamma = (sportTag === "basketball" && /WNBA|NCAAB|NCAAW|MBB|WBB|COLLEGE/i.test(rec.league || "")) ? 11.5 : (SPORT_PYTH_EXP[sportTag] || 2.0);
      const fPow = Math.pow(Math.max(0.1, shrunkFor), gamma), aPow = Math.pow(Math.max(0.1, shrunkAgainst), gamma);
      const loR = sportTag === "soccer" ? 0.55 : 0.45, hiR = sportTag === "soccer" ? 1.75 : 2.1;
      return {
        avgFor: shrunkFor, avgAgainst: shrunkAgainst,
        atk: clamp(shrunkFor / leagueAvg, loR, hiR), def: clamp(shrunkAgainst / leagueAvg, loR, hiR),
        pyth: fPow / (fPow + aPow), games: count
      };
    };
    const localRestHours = (sport, name, ts) => {
      const last = lastGameTsByTeam.get(`${sport || "other"}:${normalizeTeamKey(name)}`);
      if (!Number.isFinite(last) || !(last < ts - 6 * 3600000)) return 72;
      return clamp((ts - last) / 3600000, 12, 240);
    };
    for (const g of ordered) {
      if (!isGameConcluded(g)) continue;
      const ts = Number(g.startTimestamp) || Date.parse(g.date || "");
      if (!Number.isFinite(ts) || ts <= 0) continue;
      const sportTag = g.sport || "other";
      const aNorm = normalizeTeamKey(g.awayFull || g.away), hNorm = normalizeTeamKey(g.homeFull || g.home);
      const aKey = `${sportTag}:${g.league || ""}:${aNorm}`, hKey = `${sportTag}:${g.league || ""}:${hNorm}`;
      const gameKey = `${sportTag}|${g.id || `${aNorm}@${hNorm}`}|${ts}`;
      if (!aNorm || !hNorm || ratingStore.processedGames.has(gameKey)) continue;
      if (!hasFiniteScoreValue(g.awayScore) || !hasFiniteScoreValue(g.homeScore)) continue;
      const aNum = Number(g.awayScore), hNum = Number(g.homeScore);
      ratingStore.processedGames.add(gameKey);

      const eloA = getEloState(aKey), eloH = getEloState(hKey), gA = getGlicko2State(aKey), gH = getGlicko2State(hKey);
      const lowerWins = g.sport === "golf" || g.sport === "racing";
      const actualH = lowerWins ? (hNum < aNum ? 1 : (hNum > aNum ? 0 : 0.5)) : (hNum > aNum ? 1 : (hNum < aNum ? 0 : 0.5));
      const sportHfa = g.neutralSite ? 0 : getSportHfa(g.sport);
      const expH = clampProb(1 / (1 + Math.pow(10, (eloA - (eloH + sportHfa)) / 400)));
      const SCALE = 173.7178, phiA = gA.rd / SCALE, phiH = gH.rd / SCALE;
      const gPhi = 1 / Math.sqrt(1 + (3 * (phiA * phiA + phiH * phiH)) / (Math.PI * Math.PI));
      // Neutral-site games (bowls, cups, tournaments) get no Glicko HFA either.
      const glickoHfa = g.neutralSite ? 0 : 0.14;
      const glickoExpH = clampProb(1 / (1 + Math.exp(-gPhi * (((gH.r - gA.r) / SCALE) + glickoHfa))));
      // Add this game to the team history after computing walk-forward
      // features for it (entries at ts are excluded by the strict < ts test).
      for (const [tk, pf, pa] of [[`${sportTag}|${canonicalTeamKey(g.homeFull || g.home)}`, hNum, aNum], [`${sportTag}|${canonicalTeamKey(g.awayFull || g.away)}`, aNum, hNum]]) {
        if (!teamStatHistory.has(tk)) teamStatHistory.set(tk, { league: g.league || "", entries: [] });
        teamStatHistory.get(tk).entries.push({ ts, pf, pa });
      }
      const tFeatA = computeLocalTeamFeature(sportTag, g.awayFull || g.away, ts), tFeatH = computeLocalTeamFeature(sportTag, g.homeFull || g.home, ts);
      const restWH = localRestHours(sportTag, g.homeFull || g.home, ts);
      const restWA = localRestHours(sportTag, g.awayFull || g.away, ts);
      lastGameTsByTeam.set(`${sportTag}:${normalizeTeamKey(g.homeFull || g.home)}`, ts);
      lastGameTsByTeam.set(`${sportTag}:${normalizeTeamKey(g.awayFull || g.away)}`, ts);
      const walkFeats = [(eloH - eloA) / 400, (gH.r - gA.r) / 400, (gA.rd - gH.rd) / 200, tFeatH.atk - tFeatA.atk, tFeatH.pyth - tFeatA.pyth, tFeatA.def - tFeatH.def, clamp((restWH - restWA) / 72, -1, 1)];
      const lgbExpH = blendLogitProbability(predictLightGBM(walkFeats), predictXGBoost(walkFeats), 0.5);
      if (actualH !== 0.5) {
        ratingStore.calibration.elo.logLossSum += -(actualH * Math.log(expH) + (1 - actualH) * Math.log(1 - expH));
        ratingStore.calibration.elo.correct += ((expH >= 0.5) === (actualH === 1)) ? 1 : 0; ratingStore.calibration.elo.count += 1;
        ratingStore.calibration.glicko2.logLossSum += -(actualH * Math.log(glickoExpH) + (1 - actualH) * Math.log(1 - glickoExpH));
        ratingStore.calibration.glicko2.correct += ((glickoExpH >= 0.5) === (actualH === 1)) ? 1 : 0; ratingStore.calibration.glicko2.count += 1;
        ratingStore.calibration.lightgbm.logLossSum += -(actualH * Math.log(lgbExpH) + (1 - actualH) * Math.log(1 - lgbExpH));
        ratingStore.calibration.lightgbm.correct += ((lgbExpH >= 0.5) === (actualH === 1)) ? 1 : 0; ratingStore.calibration.lightgbm.count += 1;
      }
      ratingStore.elo.set(hKey, Number((eloH + 20 * (actualH - expH)).toFixed(1)));
      ratingStore.elo.set(aKey, Number((eloA + 20 * ((1 - actualH) - (1 - expH))).toFixed(1)));
      ratingStore.glicko2.set(hKey, glicko2Step(gH, gA, actualH));
      ratingStore.glicko2.set(aKey, glicko2Step(gA, gH, 1 - actualH));
      if (actualH !== 0.5) {
        ratingStore.lgbSamples.push({ feats: walkFeats, y: actualH });
        if (ratingStore.lgbSamples.length > 2500) ratingStore.lgbSamples.shift();
      }
    }

    const standingsRows = Array.isArray(options && options.standings) ? options.standings : (Array.isArray(state.standings) ? state.standings : []);
    let standingsSeeded = 0;
    for (const row of standingsRows) {
      if (!row || typeof row !== "object") continue;
      const sportTag = String(row.sport || row.sportCat || "basketball").toLowerCase();
      const teamName = row.teamFull || row.team || "";
      const norm = normalizeTeamKey(teamName);
      if (!norm) continue;
      let wp = Number(row.winPct);
      if (!Number.isFinite(wp)) continue;
      if (wp > 1) wp = wp / 100;
      const key = `${sportTag}:${row.league || ""}:${norm}`;
      if (ratingStore.elo.has(key)) continue;
      const offset = clamp((wp - 0.5) * 400, -180, 180);
      ratingStore.elo.set(key, Number((1500 + offset).toFixed(1)));
      standingsSeeded++;
    }

    buildTeamAndPropFeatureStore(games, state.props, state.standings, { asOfTimestamp: options && options.asOfTimestamp });
    rebuildSpforgeAgg();
    const modelCache = options && options.modelCache && typeof options.modelCache === "object" ? options.modelCache : null;
    const retrainEvery = Math.max(1, Math.floor(Number(options && options.lgbRetrainEvery) || 1));
    if (ratingStore.lgbSamples.length >= 30) {
      const sampleLen = ratingStore.lgbSamples.length;
      const canReuse = Boolean(modelCache && Array.isArray(modelCache.lgbTrees) && Array.isArray(modelCache.xgbTrees) &&
        Number.isFinite(Number(modelCache.samplesLen)) && Number(modelCache.samplesLen) <= sampleLen &&
        retrainEvery > 1 && (sampleLen - Number(modelCache.samplesLen)) < retrainEvery);
      if (canReuse) {
        ratingStore.lgbTrees = modelCache.lgbTrees;
        ratingStore.xgbTrees = modelCache.xgbTrees;
        ratingStore.gbdtValidation = modelCache.gbdtValidation;
        return;
      }
      const splitIdx = Math.floor(ratingStore.lgbSamples.length * 0.8);
      const trainSet = ratingStore.lgbSamples.slice(0, splitIdx);
      const valSet = ratingStore.lgbSamples.slice(splitIdx);
      const evalLogLoss = (trees) => {
        let ll = 0;
        for (const s of valSet) {
          let m = trees === DEFAULT_LGB_TREES ? 0.08 : 0; for (const t of trees) m += evalLgbTree(t, s.feats);
          const p = clampProb(1 / (1 + Math.exp(-m)));
          ll += -(s.y * Math.log(p) + (1 - s.y) * Math.log(1 - p));
        }
        return ll / Math.max(1, valSet.length);
      };
      const baseLl = evalLogLoss(DEFAULT_LGB_TREES);
      const weightedTrain = trainSet.map((s, idx) => ({ ...s, w: Math.exp(-0.005 * (trainSet.length - 1 - idx)) }));
      const candLgb = trainLightGBMModel(weightedTrain, 28, 0.08, 1.2, valSet);
      const candXgb = trainXGBoostModel(weightedTrain, 28, 0.08, 1.5, 0.25, 0.02, valSet);
      // Strict out-of-sample gate: accept a candidate only when it beats the
      // default ensemble by more than 1e-4 nats (at least 1 basis point).
      const gateCandidate = (trees) => {
        if (!Array.isArray(trees) || !trees.length) return { accepted: false, valLogLoss: null, improvementBps: null };
        const valLogLoss = evalLogLoss(trees);
        return {
          accepted: valLogLoss < baseLl - 1e-4,
          valLogLoss: Number(valLogLoss.toFixed(6)),
          improvementBps: Number(((baseLl - valLogLoss) * 10000).toFixed(2))
        };
      };
      const lgbGate = gateCandidate(candLgb);
      const xgbGate = gateCandidate(candXgb);
      ratingStore.lgbTrees = lgbGate.accepted ? candLgb : DEFAULT_LGB_TREES;
      ratingStore.xgbTrees = xgbGate.accepted ? candXgb : DEFAULT_LGB_TREES;
      ratingStore.gbdtValidation = {
        baseLogLoss: Number(baseLl.toFixed(6)),
        candidates: { lightgbm: lgbGate, xgboost: xgbGate }
      };
      if (modelCache) {
        modelCache.samplesLen = sampleLen;
        modelCache.lgbTrees = ratingStore.lgbTrees;
        modelCache.xgbTrees = ratingStore.xgbTrees;
        modelCache.gbdtValidation = ratingStore.gbdtValidation;
      }
    }
  }


  function resetEngine() {
    try { if (typeof resetSignatureCache === "function") resetSignatureCache(); } catch (_) {}
    _evalModule.resetCaches();
    ratingStore.elo.clear();
    ratingStore.glicko2.clear();
    ratingStore.processedGames.clear();
    Object.assign(ratingStore.calibration, _CAL.createDefaultCalibration());
    ratingStore.lgbSamples = [];
    ratingStore.lgbTrees = null;
    ratingStore.xgbTrees = null;
    ratingStore.gbdtValidation = null;
    ratingStore.injuries.clear();
    ratingStore.teamInjuries.clear();
    ratingStore.lineups.clear();
    ratingStore.teamEfficiency?.clear?.();
    ratingStore.espnPredictor?.clear?.();
    ratingStore.dcParams = {};
    _dcFitCacheKey = ""; _dcFitPromise = null; _dcFitResult = null;
    ratingStore.teamStats.clear();
    ratingStore.standingsMap.clear();
    ratingStore.propTeamSignals.clear();
    ratingStore.playerStats.clear();
    try { if (typeof resetFeatureStoreCache === "function") resetFeatureStoreCache(); } catch (_) {}
    ratingStore.spforgeAgg.clear();
    ratingStore.betBetterSrs.clear();
    _MATH.clearCaches();
    _propsModule.clearCaches();
    matchupSimCache.clear();
    _cacheStats.hits = 0;
    _cacheStats.misses = 0;
    _engineVersion++;
  }
  function getCacheStats() {
    return {
      engineVersion: _engineVersion,
      matchupSimEntries: matchupSimCache.map.size,
      hits: _cacheStats.hits,
      misses: _cacheStats.misses
    };
  }

  function cloneEngineValue(v) {
    if (v === null || typeof v !== "object") return v;
    if (typeof structuredClone === "function") { try { return structuredClone(v); } catch (_) {} }
    try { return JSON.parse(JSON.stringify(v)); } catch (_) { return v; }
  }
  function cloneEngineMap(m) {
    return new Map([...m.entries()].map(([k, v]) => [k, cloneEngineValue(v)]));
  }
  function snapshotEngineState() {
    return {
      elo: cloneEngineMap(ratingStore.elo), glicko2: cloneEngineMap(ratingStore.glicko2),
      processedGames: new Set(ratingStore.processedGames), calibration: cloneEngineValue(ratingStore.calibration),
      lgbSamples: cloneEngineValue(ratingStore.lgbSamples), lgbTrees: cloneEngineValue(ratingStore.lgbTrees),
      xgbTrees: cloneEngineValue(ratingStore.xgbTrees), gbdtValidation: cloneEngineValue(ratingStore.gbdtValidation),
      dcParams: cloneEngineValue(ratingStore.dcParams), teamStats: cloneEngineMap(ratingStore.teamStats),
      propTeamSignals: cloneEngineMap(ratingStore.propTeamSignals), playerStats: cloneEngineMap(ratingStore.playerStats),
      spforgeAgg: cloneEngineMap(ratingStore.spforgeAgg), betBetterSrs: cloneEngineMap(ratingStore.betBetterSrs),
      standingsMap: cloneEngineMap(ratingStore.standingsMap), injuries: cloneEngineMap(ratingStore.injuries),
      teamInjuries: cloneEngineMap(ratingStore.teamInjuries), lineups: cloneEngineMap(ratingStore.lineups),
      teamEfficiency: cloneEngineMap(ratingStore.teamEfficiency), espnPredictor: cloneEngineMap(ratingStore.espnPredictor),
      situationalScales: cloneEngineValue(ratingStore.situationalScales)
    };
  }
  function restoreEngineState(snapshot, options = {}) {
    if (!snapshot || typeof snapshot !== "object") return false;
    // Worker requests revive a fresh JSON snapshot per call, so they can skip
    // the defensive clone and save CPU on the Workers Free budget.
    const keepClone = options.clone !== false;
    const restoreValue = (v) => (keepClone ? cloneEngineValue(v) : v);
    const restoreMap = (target, source) => {
      if (!(source instanceof Map)) return;
      target.clear();
      for (const [k, v] of source) target.set(k, restoreValue(v));
    };
    restoreMap(ratingStore.elo, snapshot.elo); restoreMap(ratingStore.glicko2, snapshot.glicko2);
    ratingStore.processedGames.clear();
    for (const id of (snapshot.processedGames || [])) ratingStore.processedGames.add(id);
    ratingStore.calibration = restoreValue(snapshot.calibration) || _CAL.createDefaultCalibration();
    ratingStore.lgbSamples = restoreValue(snapshot.lgbSamples) || [];
    ratingStore.lgbTrees = restoreValue(snapshot.lgbTrees);
    ratingStore.xgbTrees = restoreValue(snapshot.xgbTrees);
    ratingStore.gbdtValidation = restoreValue(snapshot.gbdtValidation);
    ratingStore.dcParams = restoreValue(snapshot.dcParams) || {};
    restoreMap(ratingStore.teamStats, snapshot.teamStats); restoreMap(ratingStore.propTeamSignals, snapshot.propTeamSignals);
    restoreMap(ratingStore.playerStats, snapshot.playerStats); restoreMap(ratingStore.spforgeAgg, snapshot.spforgeAgg);
    restoreMap(ratingStore.betBetterSrs, snapshot.betBetterSrs); restoreMap(ratingStore.standingsMap, snapshot.standingsMap);
    restoreMap(ratingStore.injuries, snapshot.injuries); restoreMap(ratingStore.teamInjuries, snapshot.teamInjuries);
    restoreMap(ratingStore.lineups, snapshot.lineups); restoreMap(ratingStore.teamEfficiency, snapshot.teamEfficiency);
    restoreMap(ratingStore.espnPredictor, snapshot.espnPredictor);
    ratingStore.situationalScales = restoreValue(snapshot.situationalScales) || { weather: 1.0, altitude: 1.0, qbInjury: 1.0 };
    if (_evalModule && typeof _evalModule.resetCaches === "function") _evalModule.resetCaches();
    if (_MATH && typeof _MATH.clearCaches === "function") _MATH.clearCaches();
    if (_propsModule && typeof _propsModule.clearCaches === "function") _propsModule.clearCaches();
    matchupSimCache.clear();
    _engineVersion++;
    return true;
  }
  function prepareEngine({ scores = null, props = null, recalibrate = true, reset = false, log = false, asOfTimestamp = null, priorRatings = null, modelCache = null, lgbRetrainEvery = 1 } = {}) {
    if (reset) resetEngine();
    else matchupSimCache.clear();
    const sc = Array.isArray(scores) ? scores : (state.scores || []);
    const pr = Array.isArray(props) ? props : (state.props || []);
    const deduped = dedupeGamesList(sc);
    state.scores = deduped;
    state.props = pr;
    const prior = Array.isArray(priorRatings) ? priorRatings : (state.preseasonRatings || state.priorRatings || []);
    seedRatingsFromGames(deduped, { asOfTimestamp, priorRatings: prior, modelCache, lgbRetrainEvery });
    if (recalibrate) runEspnCalibration({ log });
    return {
      games: deduped.length,
      props: pr.length,
      lgbSamples: ratingStore.lgbSamples.length,
      lgbTrees: ratingStore.lgbTrees ? ratingStore.lgbTrees.length : 0,
      xgbTrees: ratingStore.xgbTrees ? ratingStore.xgbTrees.length : 0,
      gbdtValidation: ratingStore.gbdtValidation,
      calibration: ratingStore.calibration.probCal
    };
  }


  function buildScoreLookupIndex(scores = []) {
    const byId = new Map();
    const bySportTeam = new Map();
    const bySportMatchup = new Map();
    for (const s of scores) {
      if (!s) continue;
      if (s.id) byId.set(String(s.id), s);
      const sp = s.sport || "";
      const aFull = canonicalTeamKey(s.awayFull || s.away);
      const hFull = canonicalTeamKey(s.homeFull || s.home);
      const aShort = canonicalTeamKey(s.away);
      const hShort = canonicalTeamKey(s.home);
      for (const tk of [aFull, hFull, aShort, hShort]) {
        if (tk && !bySportTeam.has(`${sp}|${tk}`)) bySportTeam.set(`${sp}|${tk}`, s);
      }
      if (aShort && hShort) bySportMatchup.set(`${sp}|${canonicalTeamKey(`${s.away}@${s.home}`)}`, s);
    }
    return { byId, bySportTeam, bySportMatchup };
  }
  function findGameInIndex(idx, gameId, sport, matchup = "", teamKey = "") {
    if (!idx) return null;
    if (gameId && idx.byId.has(String(gameId))) return idx.byId.get(String(gameId));
    if (matchup) {
      const mHit = idx.bySportMatchup.get(`${sport || ""}|${canonicalTeamKey(matchup)}`);
      if (mHit) return mHit;
    }
    if (teamKey) return idx.bySportTeam.get(`${sport || ""}|${teamKey}`) || null;
    return null;
  }
  function isGameConcluded(g) {
    if (!g) return false;
    if (g.completed) return true;
    if (/^(post|final|completed)$/i.test(String(g.statusState || "").trim())) return true;
    return /\b(FINAL|COMPLETED|FT|FULL TIME|ENDED|POST)\b/i.test(String(g.status || ""));
  }
  function isPropGameConcluded(p, scoreIdx = null) {
    const tk = canonicalTeamKey(p.team || "");
    const g = scoreIdx
      ? findGameInIndex(scoreIdx, p.gameId, p.sport, p.matchup, tk)
      : (state.scores.find(s => s.id === p.gameId)
        || state.scores.find(s => s.sport === p.sport && canonicalTeamKey(`${s.away}@${s.home}`) === canonicalTeamKey(p.matchup))
        || (tk ? state.scores.find(s => s.sport === p.sport && (canonicalTeamKey(s.away) === tk || canonicalTeamKey(s.home) === tk)) : null));
    return g ? isGameConcluded(g) : false;
  }
  function resolveGameTimestampForProp(p, scoreIdx = null) {
    const tk = canonicalTeamKey(p.team || "");
    const g = scoreIdx
      ? findGameInIndex(scoreIdx, p.gameId, p.sport, p.matchup, tk)
      : (state.scores.find(s => s.id === p.gameId)
        || state.scores.find(s => s.sport === p.sport && canonicalTeamKey(`${s.away}@${s.home}`) === canonicalTeamKey(p.matchup))
        || (tk ? state.scores.find(s => s.sport === p.sport && (canonicalTeamKey(s.away) === tk || canonicalTeamKey(s.home) === tk)) : null));
    if (g && Number(g.startTimestamp) > 0) return Number(g.startTimestamp);
    if (g && g.date) {
      const parsed = Date.parse(g.date);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    if (Number(p.startTimestamp) > 0) return Number(p.startTimestamp);
    if (p.date) {
      const parsed = Date.parse(p.date);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return 0;
  }
  function resolveGameTimeForProp(p, scoreIdx = null) {
    const tk = canonicalTeamKey(p.team || "");
    const g = scoreIdx
      ? findGameInIndex(scoreIdx, p.gameId, p.sport, p.matchup, tk)
      : (state.scores.find(s => s.id === p.gameId)
        || state.scores.find(s => s.sport === p.sport && canonicalTeamKey(`${s.away}@${s.home}`) === canonicalTeamKey(p.matchup))
        || (tk ? state.scores.find(s => s.sport === p.sport && (canonicalTeamKey(s.away) === tk || canonicalTeamKey(s.home) === tk)) : null));
    if (g) return fmtGameDateTime(g.startTimestamp, g.date, g.status);
    if ((Number(p.startTimestamp) > 0) || p.date) return fmtGameDateTime(p.startTimestamp, p.date, "Scheduled");
    return p.gameDateTime && !/TBD/i.test(p.gameDateTime) ? p.gameDateTime : "Date TBD";
  }

  
  /* Domain modules receive the live engine state and helper bindings. They are built
     after the core bindings exist so every dependency refers to the same objects. */
  const _featuresModule = _FEAT.createFeatures({
    state, canonicalTeamKey, DEFAULT_LGB_TREES, ratingStore, clamp, clampProb,
    evalLgbTree, SPORT_PYTH_EXP, bumpEngineVersion: () => { _engineVersion++; },
    teamNamesMatch: _MATH.teamNamesMatch, normalizeInjuryStatus: _MATH.normalizeInjuryStatus
  });
  const {
    canonicalPlayerKey, normalizePlayerStatKey, parseStatNumericValue, recordPlayerStatSample,
    stripLeaderSamplesFromPlayerStats,
    getPlayerStatProfile, getPropSignalForMatchup, buildTeamAndPropFeatureStore,
    resetFeatureStoreCache,
    getTeamFeature, getTeamEfficiencyAdj, computePlayerCompositeValue, computeRosterScratchEloDelta,
    rebuildSpforgeAgg, getSpforgeTeamAggAdjustment, predictLightGBM, predictXGBoost, getEmpiricalWeights,
    getOuterBlendWeights, resolveLeagueStatsAvg, getLeagueScoringBaseline, parseRecordWinPct
  } = _featuresModule;

  const _propsModule = _PROPS.createPropDistributions({
    _PC, ratingStore, logMath, seededHash, mulberry32, sampleStandardNormal, samplePoisson,
    sampleGamma, sampleNegBin, poissonBinomialPMF, clamp, clampProb, normalCDF, probit, logGamma,
    poissonPMF, poissonCDF, negBinPMF, negBinomialCDF, logNormalCDF, projectCorrelationToPSD,
    canonicalTeamKey, canonicalPlayerKey, normalizePlayerStatKey, LruMap, choleskyDecompose,
    teamNamesMatch: _MATH.teamNamesMatch, normalizeInjuryStatus: _MATH.normalizeInjuryStatus,
    studentTQuantile: _MATH.studentTQuantile
  });
  const {
    selectPropDistribution, applyTeammateUsageRedistribution, computePropOverUnderProb, evalExactDiscretePropLine, bayesianPropShrinkage, computePropDownsideAdjustment,
    runPropPosterior, runPropMonteCarlo, simulateCorrelatedPropsCopula, computeConjugatePropPosterior
  } = _propsModule;

  const _simModule = _SIMD.createSimulation({
    DEFAULT_MC_TRIALS, resolveMcTrialBudget, SPORT_MODELS, _SIM, _SOCCER, _cacheContentSignature, _cacheStats, blendLogitProbability, calibrateProbability,
    canonicalTeamKey, clamp, clampProb, findLastRestHours, fitDixonColesForSport, getCalibratedMarginSigma,
    teamNamesMatch: _MATH.teamNamesMatch, normalizeInjuryStatus: _MATH.normalizeInjuryStatus, computeRosterScratchEloDelta,
    getEloState, getEmpiricalBinConfidence, getEmpiricalWeights, getEngineVersion: () => _engineVersion,
    getActiveEnsembleWeights, getMarketShrinkWeight,
    getGlicko2State, getLeagueScoringBaseline, getOuterBlendWeights, getPropSignalForMatchup,
    getSpforgeTeamAggAdjustment, getSportHfa, getTeamEfficiencyAdj, getTeamFeature, matchupSimCache,
    negBinPMF, normalCDF, normalizeTeamKey, parseRecordWinPct, poissonPMF, predictLightGBM, predictXGBoost,
    probit, ratingStore, safeLogit, shrinkMatchupTowardMarket: _CAL.shrinkMatchupTowardMarket, sigmoid, state, toPointsShare
  });
  const {
    computeSituationalModifiers, runEnsembleSimulationForMatchup, simulateFootballSim,
    simulateFbSimCore, simulateBasketSim, simulateZenGM, runGameMonteCarloSimulator,
    radicalInverse, acklamNormalQuantile, createHaltonQmcSampler, resetSignatureCache
  } = _simModule;

  const _evalModule = _EVAL.createEvaluation({
    DEFAULT_MC_TRIALS, resolveMcTrialBudget, _CAL, _SOCCER, _cacheContentSignature,     bayesianPropShrinkage, computePropDownsideAdjustment, blendLogitProbability, marketAnchoredBlend, modelWeightForMatchup, buildScoreLookupIndex,
    calibratePropProbability, canonicalPlayerKey, canonicalTeamKey, clamp, clampProb, computePlayerCompositeValue,
    computePropOverUnderProb, selectPropDistribution, computeSituationalModifiers, decimalFromAmerican, expectedValue, findGameInIndex,
    fmtGameDateTime, getEmpiricalBinConfidence, getEngineVersion: () => _engineVersion, getLeagueScoringBaseline,
    getPlayerStatProfile, getStatDispersionCV, getTeamFeature, impliedProb, isGameConcluded, isValidCompletedGame, mulberry32,
    getPropCalibrationUncertainty: _PC ? _PC.getPropCalibrationUncertainty : null,
    noVigMultiWay, noVigTwoWay, normalCDF, normalizePlayerStatKey, parseAmericanOdds, probToAmerican,
    quantKellySizing, ratingStore, resolveGameTimeForProp, resolveGameTimestampForProp,
    runEnsembleSimulationForMatchup, runPropPosterior, runPropMonteCarlo, safeLogit, sampleStandardNormal,
    seededHash, SHARP_BOOK_RANK: _SM ? _SM.SHARP_BOOK_RANK : {},
    shinNoVig, sigmoid, solvePortfolioKelly, solvePortfolioKellyAsync, spreadCoverProb, state, toPointsShare,
    simulateCorrelatedPropsCopula, simulateCorrelatedPropsCopulaAsync,
    applyTeammateUsageRedistribution, computeSyntheticPinnacleConsensus, expectedValueAsianQuarterLine,
    aggregateMultiBookProviders: getOptionalMultiBookConsensus,
    getLedgerExecutionFeedback,
    snapshotEngineState,
    logMath,
    resetSignatureCache,
    detectMarketSteamMove, teamNamesMatch: _MATH.teamNamesMatch, normalizeInjuryStatus: _MATH.normalizeInjuryStatus
  });
  const {
    computeInjuryUsageShock, buildEvaluatedProps, evaluateAllProps, buildEvaluatedPropsAsync, evaluateAllPropsAsync,
    pickSportsbookLineForGame, evaluateGolfTournament, evaluateAllMatchups,
    evaluateAllMatchupsProgressive, whenMatchupsEvalIdle, evaluateAllMatchupsAsync
  } = _evalModule;

  function getOptionalEngineModule(globalName, modulePath) {
    const g = typeof globalThis !== "undefined" ? globalThis : null;
    if (g && g[globalName]) return g[globalName];
    if (typeof require === "function") {
      try { return require(modulePath); } catch (_) {}
    }
    return null;
  }
  function getQuantWorkerClient() {
    if (typeof window !== "undefined" && window.QuantWorker) return window.QuantWorker;
    if (typeof globalThis !== "undefined" && globalThis.QuantWorker) return globalThis.QuantWorker;
    return null;
  }
  /**
   * Collect only the rating-store series the worker task needs so results match
   * the local engine without sending the whole store across the boundary.
   * @param {any[]} [items]
   */
  function workerRatingState(items = []) {
    const playerKeys = new Set(), teamKeys = new Set();
    for (const item of (Array.isArray(items) ? items : [])) {
      if (!item || typeof item !== "object") continue;
      if (item.player) { const pk = canonicalPlayerKey(item.player); if (pk) playerKeys.add(pk); }
      if (item.team) { const tk = canonicalTeamKey(item.team); if (tk) teamKeys.add(tk); }
    }
    const collect = (map, keys) => {
      if (!map || typeof map.entries !== "function" || !keys.size) return [];
      const wanted = Array.from(keys);
      const out = [];
      for (const [k, v] of map.entries()) {
        const key = String(k);
        if (wanted.some(w => key === w || key.endsWith(`|${w}`))) out.push([key, v]);
      }
      return out;
    };
    return {
      playerStats: collect(ratingStore.playerStats, playerKeys),
      teamStats: collect(ratingStore.teamStats, teamKeys),
      teamEfficiency: collect(ratingStore.teamEfficiency, teamKeys)
    };
  }
  function workerLeagueState() {
    return {
      standings: Array.isArray(state.standings) ? state.standings : [],
      leagueStats: state.leagueStats && typeof state.leagueStats === "object" ? state.leagueStats : {}
    };
  }
  /**
   * Offload heavy deterministic tasks to quant-worker.js with a local fallback.
   * @param {string} sportCat
   * @param {any[]} [games]
   * @param {any} [opts]
   */
  async function fitDixonColesForSportAsync(sportCat, games = state.scores, opts = {}) {
    const worker = getQuantWorkerClient();
    if (worker && typeof worker.dixonColes === "function") {
      try {
        return await worker.dixonColes({ sportCat, games: games || [], opts: opts || {}, engineState: workerLeagueState() });
      } catch (_) { /* fall back to the synchronous fit */ }
    }
    if (typeof setTimeout === "function") await new Promise((resolve) => setTimeout(resolve, 0));
    return fitDixonColesForSport(sportCat, games, opts);
  }
  /**
   * Refit soccer and hockey Dixon-Coles models off the main thread and store them.
   * @param {string[]} [sports]
   * @param {any[]} [games]
   * @param {any} [opts]
   * @returns {Promise<Record<string, any>>}
   */
  let _dcFitCacheKey = "", _dcFitPromise = null, _dcFitResult = null;
  async function refreshDixonColesModelsAsync(sports = ["soccer", "hockey"], games = state.scores, opts = {}) {
    const gameList = Array.isArray(games) ? games : [];
    const sportList = (Array.isArray(sports) ? sports : []).slice().sort().join(",");
    let h = 2166136261 >>> 0;
    for (const g of gameList) {
      const s = `${g && g.id || ""}|${g && g.sport || ""}|${g && g.homeScore != null ? g.homeScore : ""}|${g && g.awayScore != null ? g.awayScore : ""}|${g && g.startTimestamp || 0}|${g && g.completed ? 1 : 0};`;
      for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    }
    let optsKey = ""; try { optsKey = JSON.stringify(opts || {}); } catch (_) { optsKey = ""; }
    const key = `${sportList}|${gameList.length}:${h >>> 0}|${optsKey}`;
    if (key === _dcFitCacheKey) {
      if (_dcFitResult) return _dcFitResult;
      if (_dcFitPromise) return _dcFitPromise;
    }
    const job = (async () => {
      /** @type {Record<string, any>} */
      const fitted = {};
      for (const sport of (Array.isArray(sports) ? sports : [])) {
        if (sport !== "soccer" && sport !== "hockey") continue;
        const model = await fitDixonColesForSportAsync(sport, games, opts);
        if (!model) continue;
        ratingStore.dcParams[sport] = model;
        fitted[sport] = model;
      }
      if (Object.keys(fitted).length) _engineVersion++;
      return fitted;
    })();
    _dcFitCacheKey = key; _dcFitPromise = job; _dcFitResult = null;
    try {
      const res = await job;
      if (_dcFitCacheKey === key) { _dcFitResult = res; _dcFitPromise = null; }
      return res;
    } catch (err) {
      if (_dcFitCacheKey === key) { _dcFitCacheKey = ""; _dcFitPromise = null; }
      throw err;
    }
  }
  /**
   * @param {any[]} [legs]
   * @param {{trials?: number, df?: number|null, seedKey?: string}} [opts]
   */
  async function simulateCorrelatedPropsCopulaAsync(legs = [], opts = {}) {
    const worker = getQuantWorkerClient();
    if (worker && typeof worker.copula === "function") {
      try {
        return await worker.copula({ legs: legs || [], opts: opts || {}, engineState: workerRatingState(legs) });
      } catch (_) { /* fall back to the synchronous copula */ }
    }
    return simulateCorrelatedPropsCopula(legs, opts);
  }
  /**
   * Convert portfolio options to plain structured-clone-safe data.
   * Ledger feedback methods are replaced by their serializable bucket map.
   * @param {any} options
   */
  function cloneSafePortfolioOptions(options) {
    if (!options || typeof options !== "object") return null;
    /** @type {any} */
    const clean = {};
    if (Array.isArray(options.openPositions)) {
      clean.openPositions = options.openPositions.map((p) => (p && typeof p === "object" ? { ...p } : p));
    }
    if (options.useLedgerFeedback === true || options.useLedgerFeedback === false) clean.useLedgerFeedback = options.useLedgerFeedback;
    const fb = options.ledgerFeedback;
    if (fb && typeof fb === "object") {
      if (fb.buckets && typeof fb.buckets === "object") {
        clean.ledgerFeedback = { buckets: fb.buckets, generatedAtMs: Number.isFinite(Number(fb.generatedAtMs)) ? Number(fb.generatedAtMs) : null };
      } else if (typeof fb.getHaircutFor !== "function") {
        clean.ledgerFeedback = fb;
      }
    }
    if (typeof options.bankroll === "number" && Number.isFinite(options.bankroll)) clean.bankroll = options.bankroll;
    return Object.keys(clean).length ? clean : null;
  }
  /**
   * @param {any[]} [bets]
   * @param {number|null} [maxGrossExposure]
   * @param {number} [mult]
   * @param {any} [options]
   */
  async function solvePortfolioKellyAsync(bets = [], maxGrossExposure = null, mult = state.settings.kellyMult, options = null) {
    const worker = getQuantWorkerClient();
    if (worker && typeof worker.portfolioKelly === "function") {
      try {
        return await worker.portfolioKelly({
          bets: bets || [], maxGrossExposure, mult,
          options: cloneSafePortfolioOptions(resolvePortfolioSolveOptions(options)),
          engineState: workerRatingState(bets)
        });
      } catch (_) { /* fall back to the synchronous solver */ }
    }
    return solvePortfolioKelly(bets, maxGrossExposure, mult, options);
  }
  /**
   * @param {any[]} [gamesList]
   * @param {number} [minEdgePct]
   * @param {any} [options]
   */
  async function runWalkForwardBacktestAsync(gamesList = state.scores, minEdgePct = 2.0, options = {}) {
    const worker = getQuantWorkerClient();
    if (worker && typeof worker.walkForwardBacktest === "function") {
      const hostState = {
        scores: state.scores || [], props: state.props || [], pregameSnapshots: state.pregameSnapshots || {},
        betLedger: state.betLedger || [], settings: state.settings || {}, dataSettings: state.dataSettings || {},
        filters: state.filters || {}, sportCat: state.sportCat || "all"
      };
      try {
        return await worker.walkForwardBacktest({ games: gamesList || [], minEdgePct, options: options || {}, hostState });
      } catch (_) { /* fall back to the synchronous backtest */ }
    }
    const eho = getOptionalEngineModule("EspnHistoricalOdds", "./espn-historical-odds.js");
    if (!eho || typeof eho.runEspnWalkForwardBacktest !== "function") throw new Error("EspnHistoricalOdds is unavailable");
    return eho.runEspnWalkForwardBacktest(gamesList, minEdgePct, options);
  }

  const _haltonPairSamplers = new Map();
  function drawHaltonNormalPair(trialIndex, seed = 1337, dimension = 0) {
    const qmcSrc = (_SIM && typeof _SIM.createHaltonQmcSampler === "function")
      ? _SIM
      : (typeof globalThis !== "undefined" && globalThis.HaltonQmcEngine ? globalThis.HaltonQmcEngine : null);
    if (!qmcSrc || typeof qmcSrc.createHaltonQmcSampler !== "function") return [0, 0];
    const seedRaw = Number(seed);
    const seedKey = (Number.isFinite(seedRaw) ? (seedRaw >>> 0) : 0) || 1337;
    const dim = Math.max(0, Math.floor(Number(dimension) || 0));
    const cacheKey = `${seedKey}:${dim}`;
    let sampler = _haltonPairSamplers.get(cacheKey);
    if (!sampler) {
      sampler = qmcSrc.createHaltonQmcSampler(seedKey, Math.max(8, dim + 1));
      _haltonPairSamplers.set(cacheKey, sampler);
      if (_haltonPairSamplers.size > 16) _haltonPairSamplers.delete(_haltonPairSamplers.keys().next().value);
    }
    return sampler.sampleAntitheticNormalPair(Math.max(0, Math.floor(Number(trialIndex) || 0)), dim);
  }

  const InDashboardUpgradesBridge = Object.freeze({
    version: "1.0.0-in-dashboard-institutional",
    evaluateSinglePropExact(mean, variance, line, distType = "auto", market = "", sport = "") {
      const dtype = String(distType || "auto").trim().toLowerCase();
      if (dtype === "poisson_binomial" || dtype === "poissonbinomial" || dtype === "pb") {
        const varianceNum = Number(variance);
        const sd = Number.isFinite(varianceNum) && varianceNum > 0 ? Math.sqrt(varianceNum) : Math.max(0.5, Math.abs(Number(line) || 0) * 0.16);
        const res = computePropOverUnderProb({ line, projection: mean, sd, market, sport, distOverride: "POISSON_BINOMIAL" });
        const pPush = Math.max(0, Math.min(1, Number(res.pushProb) || 0));
        const pOverCond = Math.max(0, Math.min(1, Number(res.overProb) || 0));
        const pUnderCond = Math.max(0, Math.min(1, Number(res.underProb) || 0));
        const nonPush = Math.max(0, 1 - pPush);
        return {
          pOverRaw: pOverCond * nonPush,
          pUnderRaw: pUnderCond * nonPush,
          pPush,
          pOverConditionalNoPush: pOverCond,
          pUnderConditionalNoPush: pUnderCond,
          distributionUsed: "PoissonBinomial_ExactDP",
          zeroMonteCarloError: true
        };
      }
      const fn = typeof evalExactDiscretePropLine === "function"
        ? evalExactDiscretePropLine
        : (typeof globalThis !== "undefined" && globalThis.ExactPropPmfEvaluator ? globalThis.ExactPropPmfEvaluator.evalExactDiscretePropLine : null);
      return typeof fn === "function" ? fn(mean, variance, line, dtype) : null;
    },
    getHaltonSampler(seed, dims) {
      const fn = (_SIM && typeof _SIM.createHaltonQmcSampler === "function") ? _SIM.createHaltonQmcSampler
        : (typeof globalThis !== "undefined" && globalThis.HaltonQmcEngine ? globalThis.HaltonQmcEngine.createHaltonQmcSampler : null);
      return typeof fn === "function" ? fn(seed, dims) : null;
    },
    getMultiBookConsensus(providers) {
      const eho = getOptionalEngineModule("EspnHistoricalOdds", "./espn-historical-odds.js");
      if (eho && typeof eho.aggregateMultiBookProviders === "function") return eho.aggregateMultiBookProviders(providers);
      const g = typeof globalThis !== "undefined" ? globalThis : null;
      if (g && g.EspnMultiBookAggregator && typeof g.EspnMultiBookAggregator.aggregateMultiBookProviders === "function") {
        return g.EspnMultiBookAggregator.aggregateMultiBookProviders(providers);
      }
      return null;
    },
    getEmpiricalPropCorrelation(logs, statA, statB, priorRho, shrinkageIntensity) {
      if (_PC && typeof _PC.computeEmpiricalPropCorrelation === "function") {
        return _PC.computeEmpiricalPropCorrelation(logs, statA, statB, priorRho, shrinkageIntensity);
      }
      const g = typeof globalThis !== "undefined" ? globalThis : null;
      if (g && g.EmpiricalPropCorrelation && typeof g.EmpiricalPropCorrelation.computeEmpiricalPropCorrelation === "function") {
        return g.EmpiricalPropCorrelation.computeEmpiricalPropCorrelation(logs, statA, statB, priorRho, shrinkageIntensity);
      }
      return { rho: Number(priorRho) || 0, source: "fallback" };
    },
    applyLedgerFeedbackHaircut(rawEdgeProb, rawKellyStake, sport, market, ledgerRows) {
      const lc = getOptionalEngineModule("LedgerController", "./ledger-controller.js");
      let fb = null;
      if (lc && typeof lc.computeLedgerExecutionFeedback === "function" && Array.isArray(ledgerRows)) {
        fb = lc.computeLedgerExecutionFeedback(ledgerRows);
      } else if (Array.isArray(ledgerRows)) {
        const g = typeof globalThis !== "undefined" ? globalThis : null;
        if (g && g.LedgerExecutionFeedback && typeof g.LedgerExecutionFeedback.computeLedgerExecutionFeedback === "function") {
          fb = g.LedgerExecutionFeedback.computeLedgerExecutionFeedback(ledgerRows);
        }
      }
      if (fb) {
        const adj = fb.getHaircutFor(sport, market);
        const netEdge = Math.max(0, Number(rawEdgeProb || 0) - adj.edgeHaircutProb);
        const netStake = Math.max(0, Number(rawKellyStake || 0) * adj.kellyMultiplierDampener);
        return { netEdge, netStake, feedbackMeta: adj };
      }
      return { netEdge: Number(rawEdgeProb || 0), netStake: Number(rawKellyStake || 0), feedbackMeta: null };
    }
  });
  if (typeof globalThis !== "undefined") globalThis.InDashboardUpgradesBridge = InDashboardUpgradesBridge;

  return Object.freeze({
    version: "2.0.12-quant",
    backtestDatasetSignature,
    openPositionsFromLedger,
    getPortfolioRiskPolicy,
    normalizeOpenPosition,
    configure,
    getHostConfig,
    get InstitutionalEngine() {
      return (typeof globalThis !== "undefined" && globalThis.InstitutionalEngine)
        || (typeof window !== "undefined" && window.InstitutionalEngine) || null;
    },
    InDashboardUpgrades: InDashboardUpgradesBridge,
    evalExactDiscretePropLine,
    radicalInverse,
    acklamNormalQuantile,
    createHaltonQmcSampler,
    drawHaltonNormalPair,
    ratingStore,
    DEFAULT_MC_TRIALS,
    LruMap,
    SPORT_MODELS,
    getCacheStats,
    clamp,
    sigmoid,
    clampProb,
    normalizeBoundedThreeWay: _CAL.normalizeBoundedThreeWay,
    safeLogit,
    normalCDF,
    normalCdfPrecise,
    probit,
    logGamma,
    poissonPMF,
    poissonCDF,
    negBinPMF,
    negBinomialCDF,
    logNormalCDF,
    poissonBinomialPMF,
    canonicalTeamKey,
    normalizeTeamKey,
    canonicalPlayerKey,
    normalizePlayerStatKey,
    parseStatNumericValue,
    teamsMatchFuzzy,
    TEAM_ABBR_ALIASES,
    normalizeTeamAbbr,
    canonicalTeamAbbr,
    normalizeTeamAlias,
    canonicalTeamAlias,
    getStatDispersionCV,
    getSportHfa,
    resolveLeagueStatsAvg,
    getLeagueScoringBaseline,
    parseRecordWinPct,
    parseAmericanOdds,
    impliedProb,
    decimalFromAmerican,
    probToAmerican,
    noVigMultiWay,
    noVigTwoWay,
    shinNoVig,
    blendLogitProbability,
    marketAnchoredBlend,
    adaptiveModelWeight,
    modelWeightForMatchup,
    spreadCoverProb,
    expectedValue,
    expectedValueAsianQuarterLine,
    computeSyntheticPinnacleConsensus,
    detectMarketSteamMove,
    computeRosterScratchEloDelta,
    applyTeammateUsageRedistribution,
    kellyFraction,
    quantKellySizing,
    jacobiEigenSymmetric,
    projectCorrelationToPSD,
    projectCappedSimplex,
    choleskyDecompose,
    simulateCorrelatedPropsCopula,
    computeInjuryUsageShock,
    computeSituationalModifiers,
    estimateBetCorrelation,
    getLedgerExecutionFeedback,
    solvePortfolioKelly,
    selectPropDistribution,
    computePropOverUnderProb,
    bayesianPropShrinkage,
    computePropDownsideAdjustment,
    computeConjugatePropPosterior,
    runPropPosterior,
    runPropMonteCarlo,
    runGameMonteCarloSimulator,
    simulateFootballSim,
    simulateFbSimCore,
    simulateBasketSim,
    simulateZenGM,
    getEloState,
    getGlicko2State,
    glicko2Step,
    trainXGBoostModel,
    trainLightGBMModel,
    fitDixonColesForSport,
    recordPlayerStatSample,
    stripEspnLeaderSamplesFromPlayerStats: stripLeaderSamplesFromPlayerStats,
    getPlayerStatProfile,
    rebuildSpforgeAgg,
    buildTeamAndPropFeatureStore,
    getTeamFeature,
    getEmpiricalWeights,
    getActiveCalibrationParams,
    getActiveEnsembleWeights,
    getMarketShrinkWeight,
    getPropCalibrationUncertainty: _PC ? _PC.getPropCalibrationUncertainty : null,
    fitMetaModel: _ML.fitMetaModel,
    fitEnsembleWeights: _ML.fitEnsembleWeights,
    getCalibratedMarginSigma,
    computeCalibrationGateDiagnostics: _CAL.computeCalibrationGateDiagnostics,
    shrinkMatchupTowardMarket: _CAL.shrinkMatchupTowardMarket,
    estimateSoccerDrawProb: _CAL.estimateSoccerDrawProb,
    calibrateProbability,
    fitCalibrationTemperature,
    computeReliabilityBins,
    getEmpiricalBinConfidence,
    fitDixonColesForSportAsync,
    refreshDixonColesModelsAsync,
    simulateCorrelatedPropsCopulaAsync,
    solvePortfolioKellyAsync,
    runWalkForwardBacktestAsync,
    runEspnCalibration,
    runEspnPropCalibration,
    calibratePropProbability,
    seedRatingsFromGames,
    runEnsembleSimulationForMatchup,
    resetEngine,
    snapshotEngineState,
    restoreEngineState,
    prepareEngine,
    buildScoreLookupIndex,
    findGameInIndex,
    isGameConcluded,
    isValidCompletedGame,
    isPropGameConcluded,
    resolveGameTimeForProp,
    resolveGameTimestampForProp,
    buildEvaluatedProps,
    evaluateAllProps,
    buildEvaluatedPropsAsync,
    evaluateAllPropsAsync,
    pickSportsbookLineForGame,
    evaluateGolfTournament,
    evaluateAllMatchups,
    evaluateAllMatchupsProgressive,
    whenMatchupsEvalIdle,
    evaluateAllMatchupsAsync
  });
});
