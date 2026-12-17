/* ═══════════════════════════════════════════════════════════════════════
 * institutional-engine.js — Unified Institutional Analytics Facade (UMD)
 *
 * Developer Notes:
 * - Composes existing engine modules; it does not duplicate pricing math.
 * - Exposes portfolio risk sizing, observed market consensus, shadow model
 *   governance, forward log verification and research-audit bundle checks.
 * - Browser global: window.InstitutionalEngine. QuantEngine exposes the
 *   same object through a live getter.
 * ═══════════════════════════════════════════════════════════════════════ */
// @ts-check
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(
      require("./quant-engine.js"),
      require("./market-integrity.js"),
      require("./model-governance.js"),
      require("./forward-test.js"),
      require("./research-audit.js")
    );
  } else {
    root.InstitutionalEngine = factory(
      root.QuantEngine,
      root.MarketIntegrity,
      root.ModelGovernance,
      root.ForwardTest,
      root.ResearchAudit
    );
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(QE, MI, MG, FT, RA) {
  "use strict";

  const VERSION = "1.0.0-institutional";
  const DEFAULT_POLICY = Object.freeze({
    maxGrossExposure: 0.25,
    haltResidualThreshold: 0.001,
    maxGameExposure: 0.12,
    maxSingleBet: 0.08,
    maxIlliquidPropBet: 0.045,
    advisoryCaps: Object.freeze({ singleBet: 0.03, sameGame: 0.05, league: 0.10, book: 0.15 })
  });
  const isObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  const finite = (v) => (v === null || v === undefined || v === "" || typeof v === "boolean") ? null
    : (Number.isFinite(Number(v)) ? Number(v) : null);

  const capabilities = Object.freeze({
    portfolioKelly: Boolean(QE && typeof QE.solvePortfolioKelly === "function"),
    observedConsensus: Boolean(MI && typeof MI.observedConsensus === "function"),
    shadowChallenge: Boolean(MG && typeof MG.runShadowChallenge === "function"),
    forwardAudit: Boolean(FT && typeof FT.buildAuditBundle === "function"),
    bundleVerification: Boolean(RA && typeof RA.verifyBundle === "function")
  });

  function getPolicy() {
    if (QE && typeof QE.getPortfolioRiskPolicy === "function") {
      const p = QE.getPortfolioRiskPolicy();
      if (isObject(p)) return { ...p, advisoryCaps: { ...(p.advisoryCaps || DEFAULT_POLICY.advisoryCaps) } };
    }
    return { ...DEFAULT_POLICY, advisoryCaps: { ...DEFAULT_POLICY.advisoryCaps } };
  }

  function buildPortfolioSolveArgs(bets, options) {
    const opts = isObject(options) ? options : {};
    const policy = getPolicy();
    const gross = opts.maxGrossExposure !== undefined ? finite(opts.maxGrossExposure) : policy.maxGrossExposure;
    const mult = opts.kellyMult !== undefined ? finite(opts.kellyMult)
      : (opts.mult !== undefined ? finite(opts.mult) : null);
    const solveOpts = {};
    if (Array.isArray(opts.openPositions)) solveOpts.openPositions = opts.openPositions;
    else if (opts.useLedgerOpenPositions === false) solveOpts.openPositions = [];
    if (opts.ledgerFeedback) solveOpts.ledgerFeedback = opts.ledgerFeedback;
    if (opts.useLedgerFeedback === false) solveOpts.useLedgerFeedback = false;
    if (opts.bankroll !== undefined && finite(opts.bankroll) !== null && Number(opts.bankroll) > 0) solveOpts.bankroll = Number(opts.bankroll);
    return {
      policy, solveOpts,
      betsList: Array.isArray(bets) ? bets : [],
      gross: gross === null ? null : gross,
      mult: mult === null ? undefined : mult
    };
  }
  function formatPortfolioResult(allocations, policy) {
    const meta = allocations && allocations.qpMeta ? allocations.qpMeta : {};
    const newExposurePct = allocations.reduce((sum, b) => sum + (Number(b && b.portfolioKellyPct) || 0), 0);
    return {
      available: true,
      version: VERSION,
      policy,
      allocationCount: allocations.length,
      totalNewExposurePct: Number(newExposurePct.toFixed(4)),
      openExposurePct: meta.openExposurePct ?? null,
      effectiveMaxGrossExposurePct: meta.effectiveMaxGrossExposurePct ?? null,
      halted: Boolean(meta.allocationHalted) || allocations.some(b => b && b.allocationHaltedReason),
      allocations,
      meta: { ...meta }
    };
  }
  function assessPortfolio(bets = [], options = {}) {
    if (!capabilities.portfolioKelly) {
      return { available: false, reason: "quant-engine-unavailable", allocations: [], policy: getPolicy() };
    }
    const req = buildPortfolioSolveArgs(bets, options);
    let allocations = [];
    try {
      allocations = QE.solvePortfolioKelly(req.betsList, req.gross, req.mult, req.solveOpts);
    } catch (err) {
      return { available: false, reason: "solver-error", error: String(err && err.message || err), allocations: [], policy: req.policy };
    }
    return formatPortfolioResult(allocations, req.policy);
  }
  async function assessPortfolioAsync(bets = [], options = {}) {
    if (!capabilities.portfolioKelly) {
      return { available: false, reason: "quant-engine-unavailable", allocations: [], policy: getPolicy() };
    }
    const req = buildPortfolioSolveArgs(bets, options);
    let allocations = [];
    try {
      if (typeof QE.solvePortfolioKellyAsync === "function") {
        allocations = await QE.solvePortfolioKellyAsync(req.betsList, req.gross, req.mult, req.solveOpts);
      } else {
        allocations = QE.solvePortfolioKelly(req.betsList, req.gross, req.mult, req.solveOpts);
      }
    } catch (err) {
      return { available: false, reason: "solver-error", error: String(err && err.message || err), allocations: [], policy: req.policy };
    }
    return formatPortfolioResult(Array.isArray(allocations) ? allocations : [], req.policy);
  }

  function gameToQuotes(game, options) {
    const opts = isObject(options) ? options : {};
    const all = Array.isArray(game && game.allOdds) ? game.allOdds : [];
    const sport = String(game && game.sport || "").toLowerCase();
    const threeWay = opts.expectedOutcomes === 3 ||
      (sport === "soccer" && all.some(b => finite(b && b.drawMl) !== null));
    const expectedOutcomes = threeWay ? 3 : 2;
    const marketKey = opts.marketKey || `${(game && game.id) || "game"}|ML|${threeWay ? "3WAY" : "2WAY"}`;
    const quotes = [];
    for (const b of all) {
      if (!b || typeof b !== "object") continue;
      const bookId = String(b.providerId || b.providerName || b.book || (b.provider && b.provider.name) || "").trim();
      if (!bookId) continue;
      const home = finite(b.homeMl), away = finite(b.awayMl);
      const draw = finite(b.drawMl);
      const odds = threeWay ? [home, draw, away] : [home, away];
      if (odds.some(v => v === null || Math.abs(v) < 100)) continue;
      quotes.push({
        bookId,
        marketKey,
        sourceQuoteAt: b.sourceQuoteAt ?? b.quoteTs ?? b.lastUpdated ?? b.updatedAt ?? game.oddsUpdatedAt ?? game.oddsTs ?? game.updatedAt ?? null,
        odds
      });
    }
    return { quotes, expectedOutcomes };
  }

  function evaluateMarket(input, options = {}) {
    const opts = isObject(options) ? options : {};
    if (!capabilities.observedConsensus) {
      return { available: false, reason: "market-integrity-unavailable", consensus: null };
    }
    let quotes = [];
    let expectedOutcomes = Number.isInteger(opts.expectedOutcomes) && opts.expectedOutcomes >= 2 ? opts.expectedOutcomes : null;
    if (Array.isArray(input)) {
      quotes = input;
    } else if (isObject(input)) {
      const converted = gameToQuotes(input, opts);
      quotes = converted.quotes;
      if (expectedOutcomes === null) expectedOutcomes = converted.expectedOutcomes;
    }
    if (expectedOutcomes === null) {
      const firstValid = quotes.find(q => q && Array.isArray(q.odds) && q.odds.length >= 2);
      expectedOutcomes = firstValid && firstValid.odds.length === 3 ? 3 : 2;
    }
    const now = finite(opts.now) ?? Date.now();
    const maxAgeMs = finite(opts.maxAgeMs) ?? 120000;
    const minHold = finite(opts.minHold) ?? 0.005;
    const sanitized = MI.sanitizeMarketLines(quotes, { expectedOutcomes, minHold });
    const marketKeys = new Set(sanitized.map(q => String(q.marketKey ?? "").trim()).filter(Boolean));
    const mixedMarkets = marketKeys.size > 1;
    const coherence = mixedMarkets
      ? { isCoherent: false, reason: "Mixed market keys", syntheticOverround: null }
      : MI.validateMarketCoherence(sanitized.map(q => ({ bookId: q.bookId, odds: q.odds, marketKey: q.marketKey })));
    const consensusOpts = { now, maxAgeMs, expectedOutcomes, minHold };
    for (const key of ["minSkewMs", "minBooks", "latencyHalfLifeSec", "bookWeights"]) {
      if (opts[key] !== undefined) consensusOpts[key] = opts[key];
    }
    const consensus = coherence.isCoherent ? MI.observedConsensus(sanitized, consensusOpts) : null;
    const executable = mixedMarkets ? { home: null, away: null, draw: null } : {
      home: MI.selectBestExecutableLine(sanitized, "HOME", maxAgeMs, now, minHold),
      away: MI.selectBestExecutableLine(sanitized, "AWAY", maxAgeMs, now, minHold),
      draw: expectedOutcomes === 3 ? MI.selectBestExecutableLine(sanitized, "DRAW", maxAgeMs, now, minHold) : null
    };
    return {
      available: true,
      version: VERSION,
      inputCount: quotes.length,
      validQuoteCount: sanitized.length,
      rejectedCount: Math.max(0, quotes.length - sanitized.length),
      expectedOutcomes,
      consensus,
      coherence,
      executable,
      label: consensus ? consensus.label : "Consensus unavailable: verified complete fresh quotes required"
    };
  }

  function runShadowChallenge(input, options = {}) {
    if (!capabilities.shadowChallenge) {
      return { available: false, reason: "model-governance-unavailable", promotion: null };
    }
    let rows = input;
    if (isObject(input) && !Array.isArray(input.rows)) {
      if (Array.isArray(input.evaluatedGames) || Array.isArray(input.evaluatedRows)) {
        rows = typeof MG.rowsFromBacktest === "function" ? MG.rowsFromBacktest(input) : [];
      }
    }
    return { available: true, version: VERSION, ...MG.runShadowChallenge(rows, options) };
  }

  function verifyForwardLog(log) {
    if (!FT || typeof FT.verifyLog !== "function") {
      return { available: false, valid: false, errors: ["forward-test-unavailable"] };
    }
    return { available: true, ...FT.verifyLog(log) };
  }

  function buildForwardAudit(log, games, settings = {}, evidence = {}, options = {}) {
    if (!capabilities.forwardAudit) {
      return { available: false, error: "forward-test-unavailable", bundle: null };
    }
    try {
      return {
        available: true,
        bundle: FT.buildAuditBundle(log, games, settings, evidence, options)
      };
    } catch (err) {
      return { available: false, error: String(err && err.message || err), bundle: null };
    }
  }

  function verifyBundle(bundle) {
    if (!capabilities.bundleVerification) {
      return { available: false, valid: false, errors: ["research-audit-unavailable"] };
    }
    return { available: true, ...RA.verifyBundle(bundle) };
  }

  const api = {
    version: VERSION,
    capabilities,
    getPolicy,
    assessPortfolio,
    assessPortfolioAsync,
    evaluateMarket,
    runShadowChallenge,
    verifyForwardLog,
    buildForwardAudit,
    verifyBundle
  };

  if (typeof globalThis !== "undefined") globalThis.InstitutionalEngine = api;
  if (typeof window !== "undefined") window.InstitutionalEngine = api;
  return Object.freeze(api);
});
