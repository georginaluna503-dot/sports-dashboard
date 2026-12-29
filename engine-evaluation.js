// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * engine-evaluation.js — Matchup & Golf Evaluation Pipeline (UMD)
 *   (prop evaluation lives in engine-props.js)
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. Owns the default-list evaluation cache.
 * - Reads the live engine version via ctx.getEngineVersion() for cache keys.
 * - Matchup evaluation is split into market-line resolution, pricing helpers,
 *   snapshot/steam updates, and the per-game evaluator.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./engine-golf.js"), require("./engine-props.js"));
  } else {
    root.EngineEvaluation = factory(root.EngineGolf, root.EngineProps);
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(_GOLF, _PROPS) {
  "use strict";
  const _MATH = (typeof globalThis !== "undefined" && globalThis.EngineMath)
    || (typeof require === "function" ? require("./engine-math.js") : null);
  // observed-market-integrity-v1
  const MI = typeof module === "object" && module.exports
    ? require("./market-integrity.js")
    : (typeof globalThis !== "undefined" && globalThis.MarketIntegrity) ||
      (typeof window !== "undefined" && window.MarketIntegrity) || null;
  function observedConsensusFromQuotes(quotes, opts) {
    if (!MI || typeof MI.observedConsensus !== "function") return null;
    try { return MI.observedConsensus(quotes, opts); } catch (_) { return null; }
  }
  function observedQuoteAgeMinutes(value) {
    if (!MI || typeof MI.sourceAgeMinutes !== "function") return null;
    try { return MI.sourceAgeMinutes(value); } catch (_) { return null; }
  }
  function observedTimestamp(value) {
    if (!MI || typeof MI.timestamp !== "function") return null;
    try { return MI.timestamp(value); } catch (_) { return null; }
  }
  function softBookLagForGame(g, opts) {
    if (!MI || typeof MI.softBookLagForGame !== "function") return null;
    try { return MI.softBookLagForGame(g, opts); } catch (_) { return null; }
  }
  function marketDiscrepancyForGame(g, opts) {
    if (!MI || typeof MI.findMarketDiscrepancyForGame !== "function") return null;
    try { return MI.findMarketDiscrepancyForGame(g, opts); } catch (_) { return null; }
  }
  function contextSignalsForGame(g, opts) {
    if (!MI || typeof MI.contextSignalsForGame !== "function") return null;
    try { return MI.contextSignalsForGame(g, opts); } catch (_) { return null; }
  }
  const AA = typeof module === "object" && module.exports
    ? (() => { try { return require("./archive-analytics.js"); } catch (_) { return null; } })()
    : (typeof globalThis !== "undefined" && (globalThis.ArchiveAnalytics || (globalThis.window && globalThis.window.ArchiveAnalytics))) || null;
  function archiveDevig(odds, g, line) {
    if (!AA || typeof AA.empiricalNoVig !== "function") return null;
    try {
      const profile = typeof AA.getActiveProfile === "function" ? AA.getActiveProfile() : null;
      if (!profile) return null;
      const book = line?.bookName || line?.book || (Array.isArray(g?.allOdds) && g.allOdds[0] && (g.allOdds[0].providerName || g.allOdds[0].book)) || "";
      const res = AA.empiricalNoVig(odds, profile, { book, sport: g?.sport, league: g?.league });
      return res && res.source !== "fallback" && Array.isArray(res.probs) ? res : null;
    } catch (_) { return null; }
  }
  const UNATTRIBUTED_BOOK_RE = /^(?:unspecified(?:\s+book)?|unknown(?:\s+book)?|unattributed|null|undefined|none|n\/a|na|-|—|book)$/i;
  function isAttributedBookName(name) {
    const s = String(name ?? "").trim();
    return Boolean(s) && !UNATTRIBUTED_BOOK_RE.test(s);
  }
  function bookLabelOf(bk) {
    return String(bk?.providerName || bk?.book || bk?.bookName || bk?.provider || bk?.name || "").trim();
  }
  // In-play book rows (e.g. "DraftKings - Live Odds") are live prices on the
  // same event. Never blend them with pregame quotes in consensus or lines.
  function isLiveBookRow(bk) {
    return /\blive\b/i.test(bookLabelOf(bk));
  }
  function leadershipWeightsForBooks(books) {
    if (!AA || typeof AA.getActiveLeadership !== "function") return null;
    let lead = null;
    try { lead = AA.getActiveLeadership(); } catch (_) { return null; }
    if (!lead || !lead.weights) return null;
    const map = {};
    for (const bk of (Array.isArray(books) ? books : [])) {
      if (!bk) continue;
      const label = bookLabelOf(bk);
      if (!isAttributedBookName(label)) continue;
      const id = String(bk.providerId ?? bk.bookId ?? bk.providerName ?? bk.book ?? "").trim();
      if (!id) continue;
      map[id] = AA.bookWeightFor(label || id, lead);
    }
    return map;
  }

  // Bounded pregame context adjustment from rest, confirmed lineups and injury reports.
  function contextLogitAdjustment(ctx) {
    if (!ctx || typeof ctx !== "object") return 0;
    let adj = 0;
    const rest = ctx.rest, lineups = ctx.lineups, injuries = ctx.injuries;
    if (rest) {
      const homeFatigue = (rest.homeThreeInFour ? 1 : 0) + (rest.homeBackToBack ? 1 : 0);
      const awayFatigue = (rest.awayThreeInFour ? 1 : 0) + (rest.awayBackToBack ? 1 : 0);
      adj += Math.max(-0.12, Math.min(0.12, (awayFatigue - homeFatigue) * 0.05));
      const edge = Number(rest.edgeHours);
      if (Number.isFinite(edge)) adj += Math.max(-0.04, Math.min(0.04, (edge / 72) * 0.02));
    }
    if (lineups && lineups.confirmed) {
      const edge = Number(lineups.edge) || 0;
      adj += Math.max(-0.06, Math.min(0.06, edge * 0.015));
    }
    if (injuries) {
      const edge = Number(injuries.edge) || 0;
      adj += Math.max(-0.12, Math.min(0.12, edge * 0.025));
    }
    return Math.max(-0.20, Math.min(0.20, adj));
  }

  function createEvaluation(ctx) {
  const {
    DEFAULT_MC_TRIALS,
    _CAL,
    _SOCCER,
    _cacheContentSignature,
    blendLogitProbability,
    marketAnchoredBlend,
    modelWeightForMatchup,
    canonicalTeamKey,
    clamp,
    clampProb,
    decimalFromAmerican,
    expectedValue,
    fmtGameDateTime,
    getEngineVersion,
    impliedProb,
    isGameConcluded,
    mulberry32,
    noVigMultiWay,
    noVigTwoWay,
    normalCDF,
    parseAmericanOdds,
    probToAmerican,
    quantKellySizing,
    ratingStore,
    runEnsembleSimulationForMatchup,
    sampleStandardNormal,
    seededHash,
    solvePortfolioKelly,
    solvePortfolioKellyAsync,
    computeSyntheticPinnacleConsensus,
    aggregateMultiBookProviders,
    getLedgerExecutionFeedback,
    expectedValueAsianQuarterLine,
    detectMarketSteamMove,
    resetSignatureCache,
    spreadCoverProb,
    state,
    toPointsShare
  } = ctx;
  if (!_PROPS || typeof _PROPS.createPropEvaluation !== "function" || typeof _PROPS.lookupLedgerAdjustment !== "function") {
    throw new Error("engine-evaluation.js requires engine-props.js before it");
  }
  const lookupLedgerAdjustment = _PROPS.lookupLedgerAdjustment;
  if (!_GOLF || typeof _GOLF.createGolfEvaluation !== "function") {
    throw new Error("engine-evaluation.js requires engine-golf.js before it");
  }
  const _golfModule = _GOLF.createGolfEvaluation({
    ratingStore, canonicalTeamKey, clamp, clampProb, mulberry32, seededHash, sampleStandardNormal, probToAmerican
  });
  const _propModule = _PROPS.createPropEvaluation(ctx);
  const { computeInjuryUsageShock, buildEvaluatedProps, evaluateAllProps, buildEvaluatedPropsAsync, evaluateAllPropsAsync } = _propModule;
  const soccerPointsFromWin = _SOCCER && typeof _SOCCER.pointsShareFromWinProb === "function"
    ? _SOCCER.pointsShareFromWinProb
    : null;

  function resolveGameOddsConsensus(g, books) {
    const bookList = Array.isArray(books) ? books.filter(Boolean) : [];
    const canAggregate = typeof aggregateMultiBookProviders === "function";
    // Current book list is the source of truth; a cached g.oddsConsensus can be
    // stale after an odds refresh or historical backfill replaces g.allOdds.
    if (bookList.length > 1 && canAggregate) {
      try {
        const agg = aggregateMultiBookProviders(bookList);
        if (agg) return agg;
      } catch (_) {}
      return null;
    }
    const existing = g && g.oddsConsensus;
    if (existing && Number.isFinite(Number(existing.consensusHomeProb)) && Number(existing.providerCount) >= 2 && (bookList.length === 0 || !canAggregate)) return existing;
    return null;
  }

  function adjustKellyWithLedger(rawKellyPct, prob, odds, adj, posteriorSd = 0.035, marketProb = null) {
    if (!Number.isFinite(rawKellyPct) || rawKellyPct <= 0) return 0;
    const haircut = Math.max(0, Number(adj?.edgeHaircutProb) || 0);
    const dampRaw = Number(adj?.kellyMultiplierDampener);
    const dampener = Number.isFinite(dampRaw) ? clamp(dampRaw, 0, 1) : 1;
    if (haircut <= 0 && dampener >= 1) return rawKellyPct;
    const o = Number(odds);
    if (!Number.isFinite(o) || o === 0) return 0;
    const dec = o > 0 ? 1 + o / 100 : 1 + 100 / Math.abs(o);
    const b = dec - 1;
    if (!(b > 0)) return 0;
    const rawEdge = prob * b - (1 - prob);
    const netEdge = rawEdge - haircut;
    const pAdj = clampProb((netEdge + 1) / (b + 1));
    const sized = quantKellySizing(pAdj, odds, posteriorSd, state.settings.kellyMult, marketProb);
    const adjusted = Math.max(0, sized.kellyPct * dampener);
    return Number(Math.min(rawKellyPct, adjusted).toFixed(2));
  }

  function pickSportsbookLineForGame(g) {
    const rawBooks = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds : [];
    const pregameBooks = rawBooks.filter(bk => bk && !isLiveBookRow(bk) && !(state.hidePinnacleOdds && /^pinnacle(\s+odds)?$/i.test(String(bk.providerName || bk.book || "").trim())));
    const books = pregameBooks.length ? pregameBooks : rawBooks;
    const sel = state.filters.sportsbook || "PRIMARY";
    const agg = resolveGameOddsConsensus(g, books);
    if (!books.length) return { bookName: g.bookName || "ESPN BET", homeMl: g.homeMl, awayMl: g.awayMl, drawMl: g.drawMl, spread: g.homeSpread, homeSpreadOdds: g.homeSpreadOdds ?? null, awaySpreadOdds: g.awaySpreadOdds ?? null, overUnder: g.overUnder, sourceQuoteAt: g.sourceQuoteAt ?? null, oddsConsensus: agg };
    if (sel === "BEST") {
      // Best executable lines: home and away moneyline prices can come from different books.
      if (agg && Number.isFinite(Number(agg.bestExecutableHomeMl)) && Number.isFinite(Number(agg.bestExecutableAwayMl))) {
        const primary = books.find(b => b.providerId === "58") || books[0];
        const homeBookObj = books.find(b => String(b.providerName || b.book || "") === String(agg.bestHomeBook || "")) || null;
        const awayBookObj = books.find(b => String(b.providerName || b.book || "") === String(agg.bestAwayBook || "")) || null;
        const targetSpreadRaw = primary && primary.spread !== null && primary.spread !== undefined && Number.isFinite(Number(primary.spread))
          ? Number(primary.spread)
          : books.map(b => b.spread).find(v => v !== null && v !== undefined && Number.isFinite(Number(v)));
        const targetSpread = targetSpreadRaw !== null && targetSpreadRaw !== undefined && Number.isFinite(Number(targetSpreadRaw)) ? Number(targetSpreadRaw) : null;
        let homeSpreadOdds = primary?.homeSpreadOdds ?? null, awaySpreadOdds = primary?.awaySpreadOdds ?? null;
        let homeSpreadBook = primary?.providerName || null, awaySpreadBook = primary?.providerName || null;
        let bestHomeSp = -Infinity, bestAwaySp = -Infinity;
        for (const b of books) {
          if (targetSpread !== null && Number.isFinite(Number(b?.spread)) && Math.abs(Number(b.spread) - targetSpread) < 1e-6) {
            const hso = Number(b.homeSpreadOdds), aso = Number(b.awaySpreadOdds);
            if (Number.isFinite(hso) && hso !== 0 && hso > bestHomeSp) { bestHomeSp = hso; homeSpreadOdds = hso; homeSpreadBook = b.providerName || b.book || null; }
            if (Number.isFinite(aso) && aso !== 0 && aso > bestAwaySp) { bestAwaySp = aso; awaySpreadOdds = aso; awaySpreadBook = b.providerName || b.book || null; }
          }
        }
        const sameBook = agg.bestHomeBook && agg.bestAwayBook && agg.bestHomeBook === agg.bestAwayBook;
        const homeTs = observedTimestamp(homeBookObj?.sourceQuoteAt);
        const awayTs = observedTimestamp(awayBookObj?.sourceQuoteAt);
        const bestSourceQuoteAt = homeTs !== null && awayTs !== null
          ? Math.min(homeTs, awayTs) : null;
        return {
          ...primary,
          bookName: sameBook ? `${agg.bestHomeBook} (Best)` : `Best Lines (${agg.bestHomeBook || "?"} / ${agg.bestAwayBook || "?"})`,
          homeMl: Number(agg.bestExecutableHomeMl),
          awayMl: Number(agg.bestExecutableAwayMl),
          homeMlBook: agg.bestHomeBook || null,
          awayMlBook: agg.bestAwayBook || null,
          homeMlBookId: homeBookObj?.providerId || null,
          awayMlBookId: awayBookObj?.providerId || null,
          sourceQuoteAt: bestSourceQuoteAt,
          synchronizedPair: Boolean(sameBook && bestSourceQuoteAt !== null),
          spread: targetSpread,
          homeSpreadOdds,
          awaySpreadOdds,
          homeSpreadBook,
          awaySpreadBook,
          bestExecutableHomeMl: Number(agg.bestExecutableHomeMl),
          bestExecutableAwayMl: Number(agg.bestExecutableAwayMl),
          oddsConsensus: agg,
          isLineShoppingBest: true
        };
      }
      // Fallback: pick one book with the best combined valid ML price.
      const validMlBooks = books.filter(b => Number.isFinite(Number(b?.homeMl)) && Number(b.homeMl) !== 0 && Number.isFinite(Number(b?.awayMl)) && Number(b.awayMl) !== 0);
      const pool = validMlBooks.length ? validMlBooks : books;
      let best = pool[0];
      for (const b of pool) {
        const curScore = (decimalFromAmerican(b.homeMl) || 0) + (decimalFromAmerican(b.awayMl) || 0);
        const bestScore = (decimalFromAmerican(best.homeMl) || 0) + (decimalFromAmerican(best.awayMl) || 0);
        if (curScore > bestScore) best = b;
      }
      const primaryBook = books.find(b => b.providerId === "58") || books[0];
      const spreadRaw = primaryBook && primaryBook.spread !== null && primaryBook.spread !== undefined && Number.isFinite(Number(primaryBook.spread))
        ? Number(primaryBook.spread)
        : books.map(b => b.spread).find(v => v !== null && v !== undefined && Number.isFinite(Number(v)));
      const targetSpread = spreadRaw !== null && spreadRaw !== undefined && Number.isFinite(Number(spreadRaw)) ? Number(spreadRaw) : null;
      let homeSpreadOdds = primaryBook?.homeSpreadOdds ?? null, awaySpreadOdds = primaryBook?.awaySpreadOdds ?? null;
      let homeSpreadBook = primaryBook?.providerName || null, awaySpreadBook = primaryBook?.providerName || null;
      let bestHomeSp = -Infinity, bestAwaySp = -Infinity;
      for (const b of books) {
        if (targetSpread !== null && Number.isFinite(Number(b?.spread)) && Math.abs(Number(b.spread) - targetSpread) < 1e-6) {
          const hso = Number(b.homeSpreadOdds), aso = Number(b.awaySpreadOdds);
          if (Number.isFinite(hso) && hso !== 0 && hso > bestHomeSp) { bestHomeSp = hso; homeSpreadOdds = hso; homeSpreadBook = b.providerName || b.book || null; }
          if (Number.isFinite(aso) && aso !== 0 && aso > bestAwaySp) { bestAwaySp = aso; awaySpreadOdds = aso; awaySpreadBook = b.providerName || b.book || null; }
        }
      }
      const bestLabel = best.providerName || best.book || "Book";
      return {
        ...best, bookName: `${bestLabel} (Best)`,
        spread: targetSpread, homeSpreadOdds, awaySpreadOdds, homeSpreadBook, awaySpreadBook,
        oddsConsensus: agg, bestExecutableHomeMl: best.homeMl, bestExecutableAwayMl: best.awayMl,
        homeMlBook: best.providerName || best.book || null, awayMlBook: best.providerName || best.book || null,
        homeMlBookId: best.providerId || null, awayMlBookId: best.providerId || null,
        isLineShoppingBest: true
      };
    }
    const bestMeta = {
      bestExecutableHomeMl: agg ? (agg.bestExecutableHomeMl ?? null) : null,
      bestExecutableAwayMl: agg ? (agg.bestExecutableAwayMl ?? null) : null,
      homeMlBook: agg ? (agg.bestHomeBook ?? null) : null,
      awayMlBook: agg ? (agg.bestAwayBook ?? null) : null
    };
    if (sel !== "PRIMARY") {
      const match = books.find(b => String(b.providerName || "").toLowerCase() === sel.toLowerCase());
      if (match) return { bookName: match.providerName, ...match, oddsConsensus: agg, ...bestMeta };
    }
    const primary = books.find(b => b.providerId === "58") || books[0];
    return { bookName: primary.providerName, ...primary, oddsConsensus: agg, ...bestMeta };
  }

  function resolveMatchupMarketLines(g) {
    const line = pickSportsbookLineForGame(g);
    const effHomeMl = line.homeMl, effAwayMl = line.awayMl, effHomeSpread = line.spread;
    const hasMlLine = Number.isFinite(Number(effHomeMl)) && Number(effHomeMl) !== 0 && Number.isFinite(Number(effAwayMl)) && Number(effAwayMl) !== 0;
    const effHomeSpOdds = line.homeSpreadOdds, effAwaySpOdds = line.awaySpreadOdds;
    let [nvAway, nvHome] = hasMlLine ? noVigTwoWay(effAwayMl, effHomeMl) : [null, null];
    let soccer3Way = null;
    const drawMlVal = parseFloat(line.drawMl ?? g.drawMl);
    const hasDraw3 = g.sport === "soccer" && hasMlLine && Number.isFinite(drawMlVal) && drawMlVal !== 0;
    let devigInfo = { source: "fallback", powerK: null, samples: 0 };
    const empTwo = hasMlLine && !hasDraw3 ? archiveDevig([effAwayMl, effHomeMl], g, line) : null;
    if (empTwo) {
      nvAway = clampProb(empTwo.probs[0]);
      nvHome = clampProb(empTwo.probs[1]);
      devigInfo = { source: empTwo.source, powerK: empTwo.powerK ?? null, samples: empTwo.samples ?? 0, group: empTwo.group || null };
    }
    if (hasDraw3) {
      const empThree = archiveDevig([effAwayMl, drawMlVal, effHomeMl], g, line);
      const three = empThree ? empThree.probs : noVigMultiWay([effAwayMl, drawMlVal, effHomeMl]);
      const [pA3, pD3, pH3] = three;
      nvHome = clampProb(pH3 + 0.5 * pD3);
      nvAway = clampProb(pA3 + 0.5 * pD3);
      soccer3Way = { pH3, pD3, pA3 };
      if (empThree) devigInfo = { source: empThree.source, powerK: empThree.powerK ?? null, samples: empThree.samples ?? 0, group: empThree.group || null };
    }
    // Only real, complete, source-timestamped book tuples can form consensus.
    // Aggregate provider metadata remains available for best-line execution,
    // but it never supplies model or market probabilities.
    let sharpBaseProbHome = Number.isFinite(nvHome) ? nvHome : null;
    let mlConsensus = null;
    const allBooks = Array.isArray(g.allOdds) ? g.allOdds.filter(bk => bk && !isLiveBookRow(bk)) : [];
    const oddsConsensus = line.oddsConsensus || resolveGameOddsConsensus(g, allBooks);
    const mlQuotes = allBooks
      .filter(bk => bk && isAttributedBookName(bookLabelOf(bk)) && Number.isFinite(Number(bk.homeMl)) && Math.abs(Number(bk.homeMl)) >= 100 &&
        Number.isFinite(Number(bk.awayMl)) && Math.abs(Number(bk.awayMl)) >= 100)
      .map(bk => {
        const q = {
          book: bk.providerName || bk.book || "Book",
          bookId: String(bk.providerId ?? bk.bookId ?? bk.providerName ?? bk.book ?? "").trim(),
          providerName: bk.providerName || bk.book || "",
          marketKey: `${g.id}|ML|FULL|${g.sport === "soccer" ? "3WAY" : "2WAY"}`,
          sourceQuoteAt: bk.sourceQuoteAt,
          isSynthetic: bk.isSynthetic === true,
          odds: [bk.homeMl, bk.awayMl]
        };
        if (g.sport === "soccer") {
          const dMl = parseFloat(bk.drawMl);
          if (Number.isFinite(dMl) && Math.abs(dMl) >= 100) q.odds = [bk.homeMl, dMl, bk.awayMl];
        }
        return q;
      });
    const mlWeights = leadershipWeightsForBooks(allBooks);
    const mlConsOpts = { expectedOutcomes: g.sport === "soccer" ? 3 : 2 };
    if (mlWeights) mlConsOpts.bookWeights = mlWeights;
    const cons = observedConsensusFromQuotes(mlQuotes, mlConsOpts);
    if (cons && cons.bookCount >= 2) {
      const homeWinCons = clampProb(cons.consensusProbs[0]);
      const pHomeCons = homeWinCons;
      const pDrawCons = g.sport === "soccer" ? clampProb(cons.consensusProbs[1]) : null;
      const pAwayCons = clampProb(g.sport === "soccer" ? cons.consensusProbs[2] : cons.consensusProbs[1]);
      if (g.sport === "soccer") {
        sharpBaseProbHome = clampProb(soccerPointsFromWin
          ? soccerPointsFromWin(homeWinCons, pDrawCons)
          : clampProb(homeWinCons + 0.5 * pDrawCons));
      } else {
        sharpBaseProbHome = homeWinCons;
      }
      const dispSd = Number(cons.marketDispersionSd) || 0;
      mlConsensus = {
        ...cons,
        source: "observed_multi_book_consensus",
        synthetic: false,
        label: "Observed multi-book consensus",
        shortLabel: "Observed consensus",
        isSynthetic: false,
        verifiedObserved: true,
        bookCount: cons.bookCount,
        providerCount: cons.bookCount,
        consensusHomeProb: pHomeCons,
        consensusAwayProb: pAwayCons,
        consensusDrawProb: pDrawCons,
        consensusProbs: pDrawCons !== null ? [pHomeCons, pDrawCons, pAwayCons] : [pHomeCons, pAwayCons],
        probabilities: pDrawCons !== null ? { home: pHomeCons, draw: pDrawCons, away: pAwayCons } : { home: pHomeCons, away: pAwayCons },
        multiBookConsensusHomeProb: pHomeCons,
        marketDispersionSd: dispSd,
        dispersionStdProb: dispSd,
        dispersionBps: Math.round(dispSd * 10000),
        effectiveHold: Number.isFinite(Number(cons.effectiveHold)) ? Number(cons.effectiveHold) : null,
        sourceQuoteAt: cons.sourceQuoteAt,
        quoteSkewMs: cons.quoteSkewMs,
        bookIds: cons.bookIds,
        bestExecutableHomeMl: line.bestExecutableHomeMl ?? oddsConsensus?.bestExecutableHomeMl ?? null,
        bestExecutableAwayMl: line.bestExecutableAwayMl ?? oddsConsensus?.bestExecutableAwayMl ?? null,
        bestHomeBook: line.homeMlBook || oddsConsensus?.bestHomeBook || null,
        bestAwayBook: line.awayMlBook || oddsConsensus?.bestAwayBook || null
      };
    }
    const bestExecutableHomeMl = line.bestExecutableHomeMl ?? mlConsensus?.bestExecutableHomeMl ?? (oddsConsensus ? oddsConsensus.bestExecutableHomeMl : null);
    const bestExecutableAwayMl = line.bestExecutableAwayMl ?? mlConsensus?.bestExecutableAwayMl ?? (oddsConsensus ? oddsConsensus.bestExecutableAwayMl : null);
    const homeMlBook = line.homeMlBook || mlConsensus?.bestHomeBook || (oddsConsensus ? oddsConsensus.bestHomeBook : null) || null;
    const awayMlBook = line.awayMlBook || mlConsensus?.bestAwayBook || (oddsConsensus ? oddsConsensus.bestAwayBook : null) || null;
    return {
      line, effHomeMl, effAwayMl, effHomeSpread, hasMlLine, effHomeSpOdds, effAwaySpOdds,
      nvAway, nvHome, soccer3Way, drawMlVal, sharpBaseProbHome, mlConsensus, allBooks, devigInfo,
      oddsConsensus, bestExecutableHomeMl, bestExecutableAwayMl, homeMlBook, awayMlBook,
      sourceQuoteAt: line.sourceQuoteAt ?? null
    };
  }

  function computeQuarterSpreadEv({ lineNum, marginMu, marginSigma, hSpOdds, aSpOdds }) {
    const frac = Math.abs(Math.abs(lineNum) - Math.floor(Math.abs(lineNum)));
    if (Math.abs(frac - 0.25) >= 1e-6 && Math.abs(frac - 0.75) >= 1e-6) return null;
    const quarterEv = (sideLine, mu, odds) => {
      const magnitude = Math.abs(sideLine), sign = sideLine < 0 ? -1 : 1;
      const low = Math.floor(magnitude * 2) / 2;
      const l1 = sign * low, l2 = sign * (low + 0.5);
      let pFullWin = 0, pHalfWin = 0, pPush = 0, pHalfLoss = 0, pFullLoss = 0;
      for (let m = -60; m <= 60; m++) {
        const pm = normalCDF(m + 0.5, mu, marginSigma) - normalCDF(m - 0.5, mu, marginSigma);
        if (!(pm > 0)) continue;
        const r1 = m + l1 > 0 ? 1 : (m + l1 === 0 ? 0 : -1);
        const r2 = m + l2 > 0 ? 1 : (m + l2 === 0 ? 0 : -1);
        if (r1 === 1 && r2 === 1) pFullWin += pm;
        else if ((r1 === 1 && r2 === 0) || (r1 === 0 && r2 === 1)) pHalfWin += pm;
        else if ((r1 === 0 && r2 === -1) || (r1 === -1 && r2 === 0)) pHalfLoss += pm;
        else if (r1 === -1 && r2 === -1) pFullLoss += pm;
        else pPush += pm;
      }
      return expectedValueAsianQuarterLine({ pFullWin, pHalfWin, pPush, pHalfLoss, pFullLoss, odds });
    };
    const evHomeQ = quarterEv(lineNum, marginMu, hSpOdds);
    const evAwayQ = quarterEv(-lineNum, -marginMu, aSpOdds);
    if (!Number.isFinite(evHomeQ) && !Number.isFinite(evAwayQ)) return null;
    return {
      homeEv: Number.isFinite(evHomeQ) ? evHomeQ * 100 : null,
      awayEv: Number.isFinite(evAwayQ) ? evAwayQ * 100 : null,
      meta: (Number.isFinite(evHomeQ) && Number.isFinite(evAwayQ))
        ? { homeEvPct: Number((evHomeQ * 100).toFixed(3)), awayEvPct: Number((evAwayQ * 100).toFixed(3)), line: lineNum }
        : null
    };
  }

  function computeTeamAndGameTotals({ sim, hasSpreadLine, effHomeSpread }) {
    // Team Over/Under Recommendations (score-correlation adjusted + integer push exclusion)
    const scoreRho = /^(basketball|football)$/.test(sim.sport || "") ? 0.15 : 0.05;
    const teamSigma = sim.totalSigma / Math.sqrt(2 * (1 + scoreRho));
    const effSpreadForTot = (effHomeSpread !== null && effHomeSpread !== undefined && effHomeSpread !== "" && Number.isFinite(Number(effHomeSpread))) ? Number(effHomeSpread) : 0;
    const impliedHomeTot = Number(Math.max(0.1, (sim.mktTotal - effSpreadForTot) * 0.5).toFixed(1));
    const impliedAwayTot = Number(Math.max(0.1, (sim.mktTotal + effSpreadForTot) * 0.5).toFixed(1));
    const calcTeamOver = (tot, mu) => {
      if (Math.abs(tot - Math.round(tot)) < 1e-6) {
        const pWin = 1 - normalCDF(tot + 0.5, mu, teamSigma);
        const pPush = Math.max(0, normalCDF(tot + 0.5, mu, teamSigma) - normalCDF(tot - 0.5, mu, teamSigma));
        return clampProb(pWin / Math.max(1e-6, 1 - pPush));
      }
      return clampProb(1 - normalCDF(tot, mu, teamSigma));
    };
    const homeOverProb = calcTeamOver(impliedHomeTot, sim.rawHome);
    const awayOverProb = calcTeamOver(impliedAwayTot, sim.rawAway);
    const homeOuSide = homeOverProb >= 0.5 ? "OVER" : "UNDER";
    const awayOuSide = awayOverProb >= 0.5 ? "OVER" : "UNDER";
    const homeOuProb = homeOuSide === "OVER" ? homeOverProb : clampProb(1 - homeOverProb);
    const awayOuProb = awayOuSide === "OVER" ? awayOverProb : clampProb(1 - awayOverProb);
    const projGameTotal = Number((sim.rawAway + sim.rawHome).toFixed(1));
    const hasGameOu = sim.hasLivePointTotal === true && Number.isFinite(sim.mktTotal) && sim.mktTotal > 0;
    const isIntGameTot = hasGameOu && Math.abs(sim.mktTotal - Math.round(sim.mktTotal)) < 1e-6;
    const normGameOverProb = hasGameOu ? (isIntGameTot
      ? clampProb((1 - normalCDF(sim.mktTotal + 0.5, projGameTotal, sim.totalSigma)) / Math.max(1e-6, 1 - Math.max(0, normalCDF(sim.mktTotal + 0.5, projGameTotal, sim.totalSigma) - normalCDF(sim.mktTotal - 0.5, projGameTotal, sim.totalSigma))))
      : clampProb(1 - normalCDF(sim.mktTotal, projGameTotal, sim.totalSigma))) : null;
    const gameOverProb = hasGameOu
      ? (Number.isFinite(sim.dcOverProb) ? clampProb(0.65 * sim.dcOverProb + 0.35 * normGameOverProb) : normGameOverProb)
      : null;
    const gameUnderProb = gameOverProb !== null ? clampProb(1 - gameOverProb) : null;
    const gameOuSide = gameOverProb !== null ? (gameOverProb >= 0.5 ? "OVER" : "UNDER") : null;
    const gameOuProb = gameOverProb !== null ? (gameOuSide === "OVER" ? gameOverProb : gameUnderProb) : null;
    return {
      impliedHomeTot, impliedAwayTot, homeOuSide, awayOuSide, homeOuProb, awayOuProb,
      projGameTotal, hasGameOu, gameOverProb, gameUnderProb, gameOuSide, gameOuProb
    };
  }

  function updatePregameSnapshotAndSteam({ g, allBooks, hasMlLine, effHomeMl, effAwayMl, effHomeSpread, mlHomeProb }) {
    let steamInfo = { steamDetected: false, deltaImpliedProb: 0, direction: "NEUTRAL", booksMoved: 0 };
    if (!(g.id && Number.isFinite(Number(effHomeMl)) && Number.isFinite(Number(effAwayMl)))) return steamInfo;
    if (!state.marketSteamHistory) state.marketSteamHistory = {};
    let snap = state.marketSteamHistory[g.id];
    const tsNow = Date.now();
    // Market steam uses the de-vigged market probability from book quotes, never the model probability.
    const [mktNvAway, mktNvHome] = hasMlLine ? noVigTwoWay(effAwayMl, effHomeMl) : [null, null];
    const marketProbHome = Number.isFinite(mktNvHome) && mktNvHome > 0 ? clampProb(mktNvHome) : null;
    const booksNow = {};
    for (const bk of allBooks) {
      if (!bk) continue;
      const bkName = String(bk.providerName || bk.book || "Book");
      booksNow[bkName] = `${bk.homeMl ?? ""}|${bk.awayMl ?? ""}|${bk.spread ?? ""}`;
    }
    if (!snap) {
      snap = {
        openHomeMl: effHomeMl, openAwayMl: effAwayMl, openSpread: effHomeSpread,
        closeHomeMl: effHomeMl, closeAwayMl: effAwayMl, closeSpread: effHomeSpread,
        modelProbHome: mlHomeProb, capturedAt: tsNow, history: [], books: booksNow
      };
      state.marketSteamHistory[g.id] = snap;
    } else if (!g.completed && (!g.statusState || g.statusState === "pre")) {
      snap.closeHomeMl = effHomeMl; snap.closeAwayMl = effAwayMl; snap.closeSpread = effHomeSpread;
      // Do not erase a valid pregame model probability when a late poll has no ML.
      if (Number.isFinite(Number(mlHomeProb))) snap.modelProbHome = mlHomeProb;
    }
    if (!Array.isArray(snap.history)) snap.history = [];
    const prevBooks = snap.books && typeof snap.books === "object" ? snap.books : null;
    let booksMoved = 0;
    if (prevBooks) {
      for (const [bkName, sig] of Object.entries(booksNow)) {
        if (prevBooks[bkName] !== undefined && prevBooks[bkName] !== sig) booksMoved++;
      }
    }
    snap.books = booksNow;
    const lastHist = snap.history[snap.history.length - 1];
    const histProb = marketProbHome !== null ? Number(marketProbHome.toFixed(4)) : null;
    const marketMoved = histProb !== null && lastHist && Math.abs(Number(lastHist.homeProb) - histProb) >= 0.002;
    if (histProb !== null && (!lastHist || (tsNow - Number(lastHist.ts || 0)) >= 15000 || marketMoved || booksMoved > 0)) {
      snap.history.push({ ts: tsNow, homeProb: histProb, homeOdds: effHomeMl, booksMoved });
      if (snap.history.length > 60) snap.history.shift();
    }
    if (typeof detectMarketSteamMove === "function") {
      const st = detectMarketSteamMove(snap.history);
      if (st && st.steamDetected) steamInfo = { ...st, booksMoved: Math.max(booksMoved, Number(st.booksMoved) || 0) };
    }
    return steamInfo;
  }

  function evaluateSingleMatchup(g) {
    const validName = n => Boolean(n && !/^(TBD|TBA|Unknown|Team\s*\d*)$/i.test(String(n).trim()));
    const missingModelData = !validName(g.homeFull || g.home) || !validName(g.awayFull || g.away) || canonicalTeamKey(g.homeFull || g.home) === canonicalTeamKey(g.awayFull || g.away);
    const {
      line, effHomeMl, effAwayMl, effHomeSpread, hasMlLine, effHomeSpOdds, effAwaySpOdds,
      nvAway, nvHome, soccer3Way, drawMlVal, sharpBaseProbHome, mlConsensus, allBooks, devigInfo,
      oddsConsensus, bestExecutableHomeMl, bestExecutableAwayMl, homeMlBook, awayMlBook,
      sourceQuoteAt
    } = resolveMatchupMarketLines(g);
    const sharpSoftLag = softBookLagForGame(g);
    const softLineTag = marketDiscrepancyForGame(g);
    const sim = runEnsembleSimulationForMatchup({
      awayName: g.awayFull || g.away, homeName: g.homeFull || g.home,
      sportCat: g.sport, leagueCode: g.league, baseProbHome: sharpBaseProbHome, spreadNum: effHomeSpread,
      baseProbIsWinProb: g.sport === "soccer" && !soccer3Way,
      gameObj: { ...g, overUnder: line.overUnder }
    });
    const contextSignals = contextSignalsForGame(g, { restH: sim.restH, restA: sim.restA, ratingStore, scores: state.scores, startMs: g.startTimestamp ?? g.dateMs });
    const contextAdj = contextLogitAdjustment(contextSignals);
    const anchoredBlend = typeof marketAnchoredBlend === "function" ? marketAnchoredBlend : blendLogitProbability;
    // Soccer 3-way draw probability integration (Dixon-Coles + marb0r0/app1 + footballd3 + MC + 3-way Shin market)
    const isSoccer = g.sport === "soccer";
    const leagueKey = String(g.league || "").toUpperCase();
    const baseModelWeight = clamp(Number(state.settings?.bbWeight) || 0, 0, 0.15);
    const adaptiveBaseWeight = typeof modelWeightForMatchup === "function"
      ? modelWeightForMatchup(baseModelWeight, { sport: g.sport, homeTeam: g.homeFull || g.home, awayTeam: g.awayFull || g.away, league: g.league })
      : baseModelWeight;
    let gameModelWeight = adaptiveBaseWeight;
    try {
      const fit = state.backtestResults && state.backtestResults.leagueWeightFit;
      const rec = fit && fit.byLeague ? fit.byLeague[leagueKey] : null;
      if (rec && rec.reliable && Number(rec.holdoutSamples) >= 30) {
        const modelLl = Number(rec.modelOnlyHoldoutLogLoss);
        const marketLl = Number(rec.marketOnlyHoldoutLogLoss);
        if (Number.isFinite(modelLl) && Number.isFinite(marketLl) && modelLl > marketLl) {
          const recW = Number(rec.recommendedWeight);
          const capW = Number.isFinite(recW) ? clamp(recW, 0.05, 0.15) : 0.10;
          gameModelWeight = Math.min(adaptiveBaseWeight, capW);
        }
      }
    } catch (_) {}
    const modelDrawProb = isSoccer
      ? clampProb(0.65 * sim.dcDrawProb + 0.35 * (sim.mcGameSim?.mcDrawProb ?? sim.dcDrawProb))
      : 0;
    let mlDrawProb = isSoccer
      ? (soccer3Way ? anchoredBlend(soccer3Way.pD3, modelDrawProb, gameModelWeight, 0.03) : modelDrawProb)
      : 0;
    // A two-way soccer price is conditional on no draw. Convert it with the
    // model draw estimate before blending it with the points-share model.
    const hasMlMarket = hasMlLine && Number.isFinite(nvHome) && Number.isFinite(nvAway);
    const nvHomeShare = hasMlMarket ? (isSoccer ? (soccer3Way ? nvHome : toPointsShare(nvHome, mlDrawProb)) : nvHome) : null;
    const nvAwayShare = hasMlMarket ? (isSoccer ? (soccer3Way ? nvAway : toPointsShare(nvAway, mlDrawProb)) : nvAway) : null;
    // Blend the market with the pure model at the configured model weight.
    // sim.probHome already contains a market blend, so using it here
    // over-weighted the market and did not match the evaluated formula.
    const rawPureModelProb = Number.isFinite(sim.modelOnlyProbHome) ? sim.modelOnlyProbHome : sim.probHome;
    const pureModelProb = contextAdj !== 0 && rawPureModelProb > 0 && rawPureModelProb < 1
      ? clampProb(1 / (1 + Math.exp(-(Math.log(rawPureModelProb / (1 - rawPureModelProb)) + contextAdj))))
      : rawPureModelProb;
    const mlHomeShare = hasMlMarket ? anchoredBlend(nvHomeShare, pureModelProb, gameModelWeight, 0.03) : sim.probHome;
    const mlAwayShare = hasMlMarket ? clampProb(1 - mlHomeShare) : sim.probAway;
    let mlHomeProb = mlHomeShare, mlAwayProb = mlAwayShare;
    if (isSoccer) {
      const ratio = clamp((mlHomeShare - 0.5 * mlDrawProb) / Math.max(1e-6, 1 - mlDrawProb), 1e-4, 1 - 1e-4);
      mlHomeProb = clampProb((1 - mlDrawProb) * ratio);
      mlAwayProb = clampProb((1 - mlDrawProb) * (1 - ratio));
    }
    if (isSoccer) {
      [mlHomeProb, mlAwayProb, mlDrawProb] = _CAL.normalizeBoundedThreeWay(mlHomeProb, mlAwayProb, mlDrawProb);
    }
    const effNvHome = hasMlMarket ? (soccer3Way ? soccer3Way.pH3 : (isSoccer ? clampProb((1 - mlDrawProb) * nvHome) : nvHome)) : null;
    const effNvAway = hasMlMarket ? (soccer3Way ? soccer3Way.pA3 : (isSoccer ? clampProb((1 - mlDrawProb) * nvAway) : nvAway)) : null;
    const effNvDraw = (hasMlMarket && isSoccer) ? (soccer3Way ? soccer3Way.pD3 : mlDrawProb) : null;
    const mlHomeEv = (hasMlLine && Number.isFinite(mlHomeProb)) ? expectedValue(mlHomeProb, effHomeMl) * 100 : -99;
    const mlAwayEv = (hasMlLine && Number.isFinite(mlAwayProb)) ? expectedValue(mlAwayProb, effAwayMl) * 100 : -99;
    const mlDrawEv = (soccer3Way && Number.isFinite(drawMlVal) && drawMlVal !== 0) ? expectedValue(mlDrawProb, drawMlVal) * 100 : -99;
    let mlRecSide;
    if (Math.abs(mlHomeEv - mlAwayEv) > 1e-6) mlRecSide = mlHomeEv >= mlAwayEv ? "HOME" : "AWAY";
    else if (hasMlMarket && Number.isFinite(mlHomeProb) && Number.isFinite(mlAwayProb) && Number.isFinite(effNvHome) && Number.isFinite(effNvAway)) {
      mlRecSide = (mlHomeProb - effNvHome) >= (mlAwayProb - effNvAway) ? "HOME" : "AWAY";
    } else if (Number.isFinite(mlHomeProb) && Number.isFinite(mlAwayProb)) mlRecSide = mlHomeProb >= mlAwayProb ? "HOME" : "AWAY";
    else mlRecSide = "HOME";
    if (soccer3Way && mlDrawEv > Math.max(mlHomeEv, mlAwayEv) && mlDrawEv > 0) mlRecSide = "DRAW";
    const mlRecTeam = mlRecSide === "DRAW" ? "DRAW" : (mlRecSide === "HOME" ? g.home : g.away);
    const mlRecOdds = mlRecSide === "DRAW" ? drawMlVal : (mlRecSide === "HOME" ? effHomeMl : effAwayMl);
    const mlRecProb = mlRecSide === "DRAW" ? mlDrawProb : (mlRecSide === "HOME" ? mlHomeProb : mlAwayProb);
    const mlNoVig = mlRecSide === "DRAW" ? effNvDraw : (mlRecSide === "HOME" ? effNvHome : effNvAway);
    const mlEv = mlRecSide === "DRAW" ? mlDrawEv : (mlRecSide === "HOME" ? mlHomeEv : mlAwayEv);
    const mlEdgePct = (mlRecProb !== null && Number.isFinite(mlRecProb) && mlNoVig !== null && Number.isFinite(mlNoVig)) ? (mlRecProb - mlNoVig) * 100 : null;
    // Once a fresh sharp anchor is live, a standalone model edge cannot open a
    // moneyline play. The soft book must lag the sharp no-vig line by more than
    // that book's hold plus 0.5% slippage, on the chosen side.
    const sharpAnchorActive = Boolean(sharpSoftLag && sharpSoftLag.available && sharpSoftLag.fresh);
    const sharpSideOk = sharpAnchorActive && mlRecSide !== "DRAW" && sharpSoftLag.flagged && sharpSoftLag.side === mlRecSide;
    const sharpValueGate = sharpAnchorActive
      ? {
        applied: true,
        passed: Boolean(sharpSideOk),
        side: mlRecSide,
        flaggedSide: sharpSoftLag.side || null,
        lagPct: sharpSoftLag.lagPct ?? null,
        thresholdPct: sharpSoftLag.thresholdPct ?? null,
        softBook: sharpSoftLag.softBook || null,
        sharpBook: sharpSoftLag.sharpBook || null,
        reason: sharpSideOk
          ? `${sharpSoftLag.softBook || "Soft book"} lags ${sharpSoftLag.sharpBook || "sharp"} no-vig by ${sharpSoftLag.lagPct}pp > ${sharpSoftLag.thresholdPct}pp`
          : (sharpSoftLag.flagged
            ? `Soft-book lag is on ${sharpSoftLag.side}, not ${mlRecSide}`
            : (sharpSoftLag.reason === "no-soft-book-quote"
              ? "Fresh sharp anchor live; no DraftKings/ESPN BET quote to compare"
              : `No soft-book lag beyond vig + 0.5% (best lag ${sharpSoftLag.lagPct}pp vs threshold ${sharpSoftLag.thresholdPct}pp)`))
      }
      : { applied: false, passed: null, side: mlRecSide, flaggedSide: null, lagPct: sharpSoftLag?.lagPct ?? null, thresholdPct: sharpSoftLag?.thresholdPct ?? null, softBook: null, sharpBook: null, reason: sharpSoftLag ? (sharpSoftLag.reason || "sharp anchor not fresh") : "market-integrity module unavailable" };
    const minMlEvTh = Number.isFinite(Number(state.dataSettings?.minEvPct)) ? Number(state.dataSettings.minEvPct) : 1.5;
    const minMlProbTh = (Number.isFinite(Number(state.dataSettings?.minWinProbPct)) ? Number(state.dataSettings.minWinProbPct) : 52.5) / 100;
    const isUnderdogOrDraw = mlRecSide === "DRAW" || Number(mlRecOdds) > 0;
    const mlIsUnderdog = hasMlLine && mlRecSide !== "DRAW" && Number(mlRecOdds) > 0;
    const reqMlEv = (mlRecSide === "DRAW" || mlRecProb < 0.25) ? minMlEvTh * 1.5 : minMlEvTh;
    const passesProbFloor = isUnderdogOrDraw ? (mlEdgePct !== null && mlEdgePct >= 1.0) : (mlRecProb >= minMlProbTh || (mlEdgePct !== null && mlEdgePct >= 1.5));
    const isMlPlay = hasMlLine && mlRecOdds !== null && mlRecOdds !== undefined && mlEdgePct !== null && mlEv >= reqMlEv && mlEdgePct >= 0.5 && passesProbFloor && (!sharpValueGate.applied || sharpValueGate.passed);
    const mlSignal = isMlPlay ? ((mlEv >= reqMlEv + 2.5 && mlEdgePct >= 3.0) ? "STRONG PLAY" : "PLAY") : "PASS";

    const hSpOdds = parseAmericanOdds(effHomeSpOdds, null), aSpOdds = parseAmericanOdds(effAwaySpOdds, null);
    let [nvSpAway, nvSpHome] = noVigTwoWay(aSpOdds, hSpOdds);
    const hasSpreadLine = Number.isFinite(hSpOdds) && hSpOdds !== 0 && Number.isFinite(aSpOdds) && aSpOdds !== 0 && effHomeSpread !== null && effHomeSpread !== undefined && effHomeSpread !== "" && Number.isFinite(Number(effHomeSpread));
    let spreadConsensus = null;
    if (hasSpreadLine && allBooks.length > 1) {
      const spreadQuotes = allBooks
        .filter(bk => bk && isAttributedBookName(bookLabelOf(bk)) && bk.spread !== null && bk.spread !== undefined && Number.isFinite(Number(bk.spread)) && Math.abs(Number(bk.spread) - Number(effHomeSpread)) < 1e-6
          && Number.isFinite(Number(bk.homeSpreadOdds)) && Math.abs(Number(bk.homeSpreadOdds)) >= 100 && Number.isFinite(Number(bk.awaySpreadOdds)) && Math.abs(Number(bk.awaySpreadOdds)) >= 100)
        .map(bk => ({
          book: bk.providerName || bk.book || "Book",
          bookId: String(bk.providerId ?? bk.bookId ?? bk.providerName ?? bk.book ?? "").trim(),
          providerName: bk.providerName || bk.book || "",
          marketKey: `${g.id}|SPREAD|FULL|${Number(effHomeSpread)}`,
          sourceQuoteAt: bk.sourceQuoteAt,
          isSynthetic: bk.isSynthetic === true,
          odds: [bk.homeSpreadOdds, bk.awaySpreadOdds]
        }));
      const spWeights = leadershipWeightsForBooks(allBooks);
      const spCons = observedConsensusFromQuotes(spreadQuotes, spWeights ? { bookWeights: spWeights } : undefined);
      if (spCons && spCons.bookCount >= 2) {
        nvSpHome = clampProb(spCons.consensusProbs[0]);
        nvSpAway = clampProb(spCons.consensusProbs[1]);
        spreadConsensus = {
          ...spCons,
          isSynthetic: false,
          synthetic: false,
          verifiedObserved: true,
          label: "Observed multi-book spread consensus",
          shortLabel: "Observed spread consensus"
        };
      }
    }
    const hasSpreadData = effHomeSpread !== null && effHomeSpread !== undefined && effHomeSpread !== "" && Number.isFinite(Number(effHomeSpread));
    const analyticSpHomeCov = (hasSpreadData && !missingModelData)
      ? (spreadCoverProb(Number(effHomeSpread), g.sport, sim.expectedMargin, sim.mktTotal) ?? null)
      : null;
    const mcSpHomeCov = (hasSpreadData && !missingModelData && Number.isFinite(sim.mcGameSim?.mcSpreadCoverHome)) ? clampProb(sim.mcGameSim.mcSpreadCoverHome) : null;
    const rawSpHomeCov = analyticSpHomeCov !== null
      ? (mcSpHomeCov !== null ? clampProb(0.65 * analyticSpHomeCov + 0.35 * mcSpHomeCov) : analyticSpHomeCov)
      : mcSpHomeCov;
    const spModelHomeCov = rawSpHomeCov;
    const spModelAwayCov = rawSpHomeCov !== null ? clampProb(1 - rawSpHomeCov) : null;
    const spMarketHomeCov = hasSpreadLine && Number.isFinite(nvSpHome) ? clampProb(nvSpHome) : null;
    const spMarketAwayCov = hasSpreadLine && Number.isFinite(nvSpAway) ? clampProb(nvSpAway) : null;
    const spBothAvailable = spModelHomeCov !== null && spMarketHomeCov !== null;
    const spHomeCov = spBothAvailable
      ? anchoredBlend(spMarketHomeCov, spModelHomeCov, gameModelWeight, 0.03)
      : (spModelHomeCov !== null ? spModelHomeCov : spMarketHomeCov);
    const spAwayCov = spBothAvailable
      ? clampProb(1 - spHomeCov)
      : (spModelAwayCov !== null ? spModelAwayCov : spMarketAwayCov);
    let spHomeEv = (hasSpreadLine && spHomeCov !== null) ? expectedValue(spHomeCov, hSpOdds) * 100 : -99;
    let spAwayEv = (hasSpreadLine && spAwayCov !== null) ? expectedValue(spAwayCov, aSpOdds) * 100 : -99;
    let spQuarterEv = null;
    if (hasSpreadLine && (g.sport === "basketball" || g.sport === "football") && typeof expectedValueAsianQuarterLine === "function") {
      const lineNum = Number(effHomeSpread);
      const marginMu = Number.isFinite(Number(sim.expectedMargin)) ? Number(sim.expectedMargin) : 0;
      const marginSigma = Math.max(1, Number(sim.marginSigma) || 10);
      const qEv = computeQuarterSpreadEv({ lineNum, marginMu, marginSigma, hSpOdds, aSpOdds });
      if (qEv) {
        if (qEv.homeEv !== null) spHomeEv = qEv.homeEv;
        if (qEv.awayEv !== null) spAwayEv = qEv.awayEv;
        spQuarterEv = qEv.meta;
      }
    }
    const spRecHome = hasSpreadLine
      ? (spHomeEv >= spAwayEv)
      : ((spModelHomeCov !== null && spModelAwayCov !== null) ? (spModelHomeCov >= spModelAwayCov) : null);
    const spRecTeam = spRecHome === null ? "" : (spRecHome ? g.home : g.away);
    const spRecLine = (hasSpreadLine && spRecHome !== null) ? (spRecHome ? Number(effHomeSpread) : -Number(effHomeSpread)) : null;
    const spRecOdds = (hasSpreadLine && spRecHome !== null) ? (spRecHome ? hSpOdds : aSpOdds) : null;
    const spRecNoVig = (hasSpreadLine && spRecHome !== null) ? (spRecHome ? spMarketHomeCov : spMarketAwayCov) : null;
    const spRecProb = spRecHome === null ? null : (spRecHome ? spHomeCov : spAwayCov);
    const spEv = hasSpreadLine ? Math.max(spHomeEv, spAwayEv) : -99;

    const totals = computeTeamAndGameTotals({ sim: { ...sim, sport: g.sport }, hasSpreadLine, effHomeSpread });

    const ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
    const mlLedgerAdj = lookupLedgerAdjustment(ledgerFeedback, g.sport, ["moneyline", "ml", "market"]);
    const spreadLedgerAdj = lookupLedgerAdjustment(ledgerFeedback, g.sport, ["spread", "market"]);
    const simPosteriorSd = Number.isFinite(Number(sim.posteriorSd)) ? clamp(Number(sim.posteriorSd), 0.02, 0.20) : 0.035;
    const calParams = _CAL && typeof _CAL.getActiveCalibrationParams === "function" ? _CAL.getActiveCalibrationParams(ratingStore?.calibration, g.sport) : null;
    const calSportKey = String(g.sport || "").toLowerCase();
    const calSportRec = ratingStore?.calibration?.bySport?.[calSportKey] || null;
    const calGlobalRec = ratingStore?.calibration?.probCal || null;
    const calIsActive = (rec) => Boolean(rec && (typeof _CAL?.isCalibrationRecordActive === "function" ? _CAL.isCalibrationRecordActive(rec) : true));
    const calRec = calParams && calParams.applied
      ? (calParams.sport && calParams.sport !== "global" ? calSportRec : calGlobalRec)
      : (calIsActive(calSportRec) ? calSportRec : (calIsActive(calGlobalRec) ? calGlobalRec : null));
    const calErrRaw = Number(calRec?.eceCal ?? calRec?.calibrationError);
    const calErr = Number.isFinite(calErrRaw) && calErrRaw >= 0 ? calErrRaw : 0.05;
    const calSampleSize = Number(calParams?.holdoutCount || calParams?.count || 0);
    const posteriorSdInput = calParams && calParams.applied && calSampleSize > 0
      ? { baseSd: simPosteriorSd, sampleSize: calSampleSize, calibrationError: calErr }
      : simPosteriorSd;
    const hasMlModel = mlRecProb !== null && Number.isFinite(mlRecProb);
    const mlKellyRaw = (hasMlLine && hasMlModel && Number.isFinite(Number(mlRecOdds))) ? quantKellySizing(mlRecProb, mlRecOdds, posteriorSdInput, state.settings.kellyMult, mlNoVig).kellyPct : 0;
    const mlKelly = adjustKellyWithLedger(mlKellyRaw, mlRecProb, mlRecOdds, mlLedgerAdj, posteriorSdInput, mlNoVig);
    const bestIsSpread = hasSpreadLine && (!hasMlLine || spEv > mlEv);
    const bestEdgePct = bestIsSpread
      ? ((spRecProb !== null && spRecNoVig !== null) ? (spRecProb - spRecNoVig) * 100 : -99)
      : ((hasMlLine && hasMlModel && mlNoVig !== null && Number.isFinite(mlNoVig)) ? (mlRecProb - mlNoVig) * 100 : -99);
    const bestEv = hasSpreadLine ? (hasMlLine ? Math.max(mlEv, spEv) : spEv) : (hasMlLine ? mlEv : -99);
    const bestLedgerAdj = bestIsSpread ? spreadLedgerAdj : mlLedgerAdj;
    const spreadKellyRaw = (bestIsSpread && spRecProb !== null && spRecOdds !== null && Number.isFinite(Number(spRecOdds))) ? quantKellySizing(spRecProb, spRecOdds, posteriorSdInput, state.settings.kellyMult, spRecNoVig).kellyPct : 0;
    const bestKellyRaw = bestIsSpread
      ? spreadKellyRaw
      : ((hasMlLine && hasMlModel && Number.isFinite(Number(mlRecOdds))) ? quantKellySizing(mlRecProb, mlRecOdds, posteriorSdInput, state.settings.kellyMult, mlNoVig).kellyPct : 0);
    const bestKelly = adjustKellyWithLedger(bestKellyRaw, bestIsSpread ? spRecProb : mlRecProb, bestIsSpread ? spRecOdds : mlRecOdds, bestLedgerAdj, posteriorSdInput, bestIsSpread ? spRecNoVig : mlNoVig);

    const mlOverroundPct = hasMlLine ? Number(((impliedProb(effAwayMl) + impliedProb(effHomeMl) + (soccer3Way ? impliedProb(drawMlVal) : 0) - 1) * 100).toFixed(1)) : 0;
    const highVigWarning = hasMlLine && mlOverroundPct > 12;
    const validMlQuoteCount = allBooks.filter(bk => bk && Number.isFinite(Number(bk.homeMl)) && Number(bk.homeMl) !== 0 && Number.isFinite(Number(bk.awayMl)) && Number(bk.awayMl) !== 0).length;
    const validSpreadQuoteCount = hasSpreadLine ? allBooks.filter(bk => bk && bk.spread !== null && bk.spread !== undefined && Number.isFinite(Number(bk.spread)) && Math.abs(Number(bk.spread) - Number(effHomeSpread)) < 1e-6 && Number.isFinite(Number(bk.homeSpreadOdds)) && Number(bk.homeSpreadOdds) !== 0 && Number.isFinite(Number(bk.awaySpreadOdds)) && Number(bk.awaySpreadOdds) !== 0).length : 0;
    const consensusCount = Math.max(mlConsensus ? mlConsensus.bookCount : 0, spreadConsensus ? spreadConsensus.bookCount : 0, validMlQuoteCount, validSpreadQuoteCount);
    const listedBookCount = consensusCount || allBooks.length;
    const bookCount = listedBookCount || ((hasMlLine || hasSpreadLine) ? 1 : 0);
    const steamInfo = updatePregameSnapshotAndSteam({
      g, allBooks, hasMlLine, effHomeMl, effAwayMl, effHomeSpread, mlHomeProb
    });
    const quoteAgeMin = observedQuoteAgeMinutes(sourceQuoteAt);
    const sourceQuoteVerified = quoteAgeMin !== null;
    const sizingEligible = !missingModelData && sourceQuoteVerified &&
      quoteAgeMin <= 2 && (hasMlLine || hasSpreadLine);
    const weakSingleBook = bookCount === 1;
    const weakSpreadSingle = hasSpreadLine && allBooks.length > 1 && validSpreadQuoteCount <= 1 && !spreadConsensus;
    const weakStaleQuote = quoteAgeMin === null || quoteAgeMin > 2;
    const evQuality = !(hasMlLine || hasSpreadLine) ? "NO_LINE" : ((weakSingleBook || weakSpreadSingle) ? "WEAK_SINGLE_BOOK" : (weakStaleQuote ? "WEAK_STALE_QUOTE" : "OK"));
    const evQualityLabel = evQuality === "WEAK_SINGLE_BOOK" ? (weakSpreadSingle && !weakSingleBook ? "WEAK: spread quote single-book" : "WEAK: single book") : (evQuality === "WEAK_STALE_QUOTE" ? (quoteAgeMin === null ? "WEAK: quote time unverified" : `WEAK: quote ${quoteAgeMin.toFixed(1)} min old`) : (evQuality === "NO_LINE" ? "No line" : "OK"));
    // Soccer 3-way nvHome/nvAway are points shares (win + 0.5*draw). The
    // consensus probabilities are true outcome probabilities and must sum to 1,
    // so use the three-way win probabilities before the draw is attached.
    const singleHomeProb = soccer3Way ? clampProb(soccer3Way.pH3) : nvHome;
    const singleAwayProb = soccer3Way ? clampProb(soccer3Way.pA3) : nvAway;
    const singleDrawProb = soccer3Way ? clampProb(soccer3Way.pD3) : null;
    const verifiedMlBookCount = mlConsensus && mlConsensus.verifiedObserved ? mlConsensus.bookCount : 0;
    const unifiedConsensus = mlConsensus || {
      source: "unverified_or_single_book",
      synthetic: false,
      verifiedObserved: false,
      label: "Consensus unavailable: unverified or insufficient book quotes",
      shortLabel: "No observed consensus",
      isSynthetic: false,
      bookCount: verifiedMlBookCount,
      providerCount: verifiedMlBookCount,
      consensusHomeProb: singleHomeProb,
      consensusAwayProb: singleAwayProb,
      consensusDrawProb: singleDrawProb,
      consensusProbs: singleDrawProb !== null ? [singleHomeProb, singleDrawProb, singleAwayProb] : [singleHomeProb, singleAwayProb],
      probabilities: singleDrawProb !== null ? { home: singleHomeProb, draw: singleDrawProb, away: singleAwayProb } : { home: singleHomeProb, away: singleAwayProb },
      multiBookConsensusHomeProb: null,
      marketDispersionSd: 0,
      dispersionStdProb: 0,
      dispersionBps: 0,
      effectiveHold: null,
      sourceQuoteAt: null,
      bestExecutableHomeMl: bestExecutableHomeMl ?? null,
      bestExecutableAwayMl: bestExecutableAwayMl ?? null,
      bestHomeBook: homeMlBook || null,
      bestAwayBook: awayMlBook || null
    };
    const consensusMetaObj = {
      ...unifiedConsensus,
      synthetic: false,
      verifiedObserved: Boolean(mlConsensus && mlConsensus.verifiedObserved),
      bookCount: unifiedConsensus.bookCount || 0,
      providerCount: unifiedConsensus.providerCount ?? (unifiedConsensus.bookCount || 0),
      bestExecutableHomeMl: bestExecutableHomeMl ?? null,
      bestExecutableAwayMl: bestExecutableAwayMl ?? null,
      bestHomeBook: homeMlBook || null,
      bestAwayBook: awayMlBook || null
    };
    return {
      ...g, missingModelData, actionable: sizingEligible, sizingEligible, sourceQuoteVerified, sourceQuoteAt: sourceQuoteAt ?? null, engineVersion: String(getEngineVersion()), dataValidityLabel: missingModelData ? "MISSING MATCHUP DATA" : "MODEL ESTIMATE", hasMlLine, hasSpreadLine, hasGameOu: totals.hasGameOu, totalIsEstimate: !totals.hasGameOu, bookName: line.bookName, mlOverroundPct, highVigWarning, gameDateTime: fmtGameDateTime(g.startTimestamp, g.date, g.status),
      bookCount, quoteAgeMin, oddsSource: line.bookName || null, evQuality, evQualityLabel, weakEv: weakSingleBook || weakSpreadSingle || weakStaleQuote,
      consensusMeta: consensusMetaObj,
      oddsConsensusMeta: consensusMetaObj.bookCount >= 1 ? consensusMetaObj : null,
      bestExecutableHomeMl: bestExecutableHomeMl ?? null, bestExecutableAwayMl: bestExecutableAwayMl ?? null,
      homeMlBook: homeMlBook || null, awayMlBook: awayMlBook || null,
      ledgerEdgeHaircutProb: Number(bestLedgerAdj.edgeHaircutProb) || 0,
      ledgerKellyDampener: Number.isFinite(Number(bestLedgerAdj.kellyMultiplierDampener)) ? Number(bestLedgerAdj.kellyMultiplierDampener) : 1,
      ledgerFeedbackStatus: bestLedgerAdj.status || "default",
      spreadConsensusMeta: spreadConsensus ? { synthetic: false, verifiedObserved: true, bookCount: spreadConsensus.bookCount, marketDispersionSd: spreadConsensus.marketDispersionSd, sourceQuoteAt: spreadConsensus.sourceQuoteAt ?? null, quoteSkewMs: spreadConsensus.quoteSkewMs ?? null, label: spreadConsensus.label, shortLabel: spreadConsensus.shortLabel } : null,
      steamDetected: Boolean(steamInfo.steamDetected), steamDirection: steamInfo.direction || "NEUTRAL", steamDeltaProb: Number(steamInfo.deltaImpliedProb) || 0, steamBooksMoved: Number(steamInfo.booksMoved) || 0,
      spEvMethod: spQuarterEv ? "asian_quarter" : "standard", spQuarterEv,
      sim, posteriorSd: simPosteriorSd, posteriorSdInput, nvHome, nvAway, effNvHome, effNvAway, mlHomeProb, mlAwayProb, effHomeMl, effAwayMl, drawMlVal, mlRecTeam, mlRecOdds, mlRecProb, mlNoVig, mlEv, mlEdgePct, mlSignal, mlIsUnderdog, mlDrawProb, effNvDraw, devigInfo,
      softBookLag: sharpSoftLag, softLineTag, marketDiscrepancy: softLineTag, sharpValueGate, contextSignals, contextModelLogitAdj: contextAdj,
      effHomeSpread, hSpOdds, aSpOdds, spHomeCov, spAwayCov, spModelHomeCov, spModelAwayCov, spMarketHomeCov, spMarketAwayCov, spRecTeam, spRecLine, spRecOdds, spRecProb, spRecNoVig, spEv, spHomeEv, spAwayEv, bestIsSpread,
      impliedHomeTot: totals.impliedHomeTot, impliedAwayTot: totals.impliedAwayTot,
      homeOuSide: totals.homeOuSide, awayOuSide: totals.awayOuSide,
      homeOuProb: totals.homeOuProb, awayOuProb: totals.awayOuProb,
      projGameTotal: totals.projGameTotal, gameOverProb: totals.gameOverProb, gameUnderProb: totals.gameUnderProb,
      gameOuSide: totals.gameOuSide, gameOuProb: totals.gameOuProb,
      bestEdgePct, bestEv, singleKelly: bestKelly, bestKelly, mlKelly, mlRecSide
    };
  }

  let _matchupsEvalCache = { key: "", rows: [] };
  const { evaluateGolfTournament } = _golfModule;

  function gamesEvalSignature(gamesList) {
    let h = 2166136261 >>> 0;
    const mix = (str) => {
      for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    };
    const list = Array.isArray(gamesList) ? gamesList : [];
    for (const g of list) {
      if (!g) continue;
      try {
      const adv = g.advancedSummary && typeof g.advancedSummary === "object" ? g.advancedSummary : null;
      const advSig = adv ? `${adv.homeExpectedGoals ?? ""},${adv.awayExpectedGoals ?? ""},${adv.xgSource ?? ""},${adv.basketballPlayByPlay?.pacePossessions ?? adv.empiricalPacePossessions ?? ""},${adv.homeShotQualityXgProxy ?? ""},${adv.awayShotQualityXgProxy ?? ""}` : "";
      const sbx = g.sharpBenchmark && typeof g.sharpBenchmark === "object" ? g.sharpBenchmark : null;
      mix(`${g.id || ""}|${g.home || ""}|${g.away || ""}|${g.homeFull || ""}|${g.awayFull || ""}|${g.sport || ""}|${g.league || ""}|${g.homeMl ?? ""}|${g.awayMl ?? ""}|${g.drawMl ?? ""}|${g.homeSpread ?? ""}|${g.homeSpreadOdds ?? ""}|${g.awaySpreadOdds ?? ""}|${g.overUnder ?? ""}|${g.oddsUpdatedAt ?? ""}|${g.sourceQuoteAt ?? ""}|${g.completed ? 1 : 0}|${g.isLive ? 1 : 0}|${g.homeScore ?? ""}|${g.awayScore ?? ""}|${g.hasRealMl ? 1 : 0}|${sbx ? `${sbx.fresh ? 1 : 0},${sbx.capturedAt ?? ""},${sbx.latest?.homeMl ?? sbx.homeMl ?? ""},${sbx.latest?.awayMl ?? sbx.awayMl ?? ""}` : ""}|${advSig};`);
      const w = g.weather && typeof g.weather === "object" ? g.weather : {};
      mix(`meta:${g.startTimestamp ?? g.date ?? ""}|${g.neutralSite ? 1 : 0}|${g.status ?? ""}|${g.statusState ?? ""}|${g.period ?? ""}|${g.clock ?? ""}|${g.homeRecord ?? ""}|${g.awayRecord ?? ""}|${g.bookName ?? ""}|${g.openHomeMl ?? ""}|${g.openAwayMl ?? ""}|${g.openSpread ?? ""}|${g.openTotal ?? ""}|${g.closeHomeMl ?? ""}|${g.closeAwayMl ?? ""}|${g.closeSpread ?? ""}|${g.closeTotal ?? ""}|${w.tempF ?? ""}|${w.windMph ?? ""}|${w.precip ? 1 : 0}|${w.isIndoor ? 1 : 0}|${w.isHighAltitude ? 1 : 0}|${g.situation ? JSON.stringify(g.situation) : ""};`);
      const books = Array.isArray(g.allOdds) ? g.allOdds : [];
      for (const b of books) {
        if (!b) continue;
        mix(`${b.providerId ?? ""}|${b.providerName || b.book || ""}|${b.homeMl ?? ""}|${b.awayMl ?? ""}|${b.drawMl ?? ""}|${b.spread ?? ""}|${b.homeSpreadOdds ?? ""}|${b.awaySpreadOdds ?? ""}|${b.overUnder ?? ""}|${b.sourceQuoteAt ?? ""};`);
      }
      } catch (_) {
        let id = ""; try { id = String(g.id ?? ""); } catch (_e) {}
        mix(`unreadable:${id};`);
      }
    }
    return `${list.length}:${h >>> 0}`;
  }

  function buildMatchupCacheKey(gamesList, cal) {
    const isDefaultList = gamesList === state.scores;
    const ledgerSig = seededHash(JSON.stringify((state.betLedger || []).slice(-100).map(b => [
      b?.id, b?.sport, b?.market, b?.betType, b?.type, b?.modelProb, b?.takenImpliedProb, b?.impliedProb,
      b?.odds, b?.closingOdds, b?.closingImpliedProb, b?.clvPct, b?.status, b?.outcome,
      b?.stakeFraction, b?.portfolioKellyPct, b?.stakeUnits
    ])));
    const openLedgerSig = seededHash(JSON.stringify((state.betLedger || [])
      .filter(b => b && String(b.status || "OPEN").toUpperCase() === "OPEN")
      .map(b => [b?.id, b?.stakeFraction, b?.portfolioKellyPct, b?.stakeUnits])));
    const gamesSig = isDefaultList ? gamesEvalSignature(gamesList) : "";
    const cacheKey = isDefaultList ? `${getEngineVersion()}|${gamesSig}|${state.scores.length}|${(state.standings||[]).length}|${state.lastUpdated}|${state.settings.bbWeight}|${state.settings.kellyMult}|${state.filters.sportsbook}|${state.dataSettings?.mcTrials ?? DEFAULT_MC_TRIALS ?? 2000}|${state.dataSettings.minEvPct}|${state.dataSettings.minWinProbPct}|${cal.temp}|${cal.bias}|${cal.sampleCount}|${(state.betBetterPredictions||[]).length}|${(state.betBetterRankings||[]).length}|${ledgerSig}|${openLedgerSig}|${_cacheContentSignature()}` : "";
    return { isDefaultList, cacheKey };
  }

  function prepareEvaluatedMatchups(evaluated) {
    for (const m of evaluated) {
      if (m.missingModelData) { m.mlSignal="PASS"; m.mlEv=m.spEv=m.bestEv=m.bestEdgePct=-99; m.bestKelly=m.singleKelly=m.mlKelly=0; m.actionable=false; }
      if (m.sharpValueGate && m.sharpValueGate.applied && !m.sharpValueGate.passed) {
        m.mlSignal = "PASS";
        m.mlKelly = 0;
      }
      if (!m.sizingEligible) {
        m.mlSignal = "PASS";
        m.bestKelly = m.singleKelly = m.mlKelly = 0;
        m.actionable = false;
      }
      m.teamTotalSource="DERIVED_ESTIMATE_NOT_PRICED_MARKET";
    }
  }
  function buildMarketPortfolioInputs(evaluated) {
    return evaluated.filter(m => m.sizingEligible && m.bestEv > 0 && m.bestKelly > 0).map(m => {
      const bestIsSpread = m.spRecLine !== null && m.spEv > m.mlEv;
      return {
        id: m.id, gameId: m.id, sport: m.sport, market: bestIsSpread ? "SPREAD" : "ML",
        type: bestIsSpread ? "SPREAD" : "MARKET",
        team: bestIsSpread ? m.spRecTeam : m.mlRecTeam,
        prob: bestIsSpread ? m.spRecProb : m.mlRecProb,
        odds: bestIsSpread ? m.spRecOdds : m.mlRecOdds,
        ev: m.bestEv / 100, posteriorSd: m.posteriorSdInput ?? (Number.isFinite(Number(m.posteriorSd)) ? Number(m.posteriorSd) : 0.035),
        quoteAgeMin: m.quoteAgeMin,
        sizingEligible: true,
        liquidityScale: Math.max(0.4, Math.min(1, 0.55 + 0.15 * (Number(m.bookCount) || 1)))
      };
    });
  }
  function applyMarketPortfolioAllocations(evaluated, allocations) {
    const mktPortOut = new Map((Array.isArray(allocations) ? allocations : []).map(b => [b.id, b.portfolioKellyPct]));
    for (const m of evaluated) {
      if (mktPortOut.has(m.id)) m.bestKelly = mktPortOut.get(m.id);
    }
  }
  function finalizeEvaluatedMatchups(evaluated, allocations = null) {
    prepareEvaluatedMatchups(evaluated);
    const mktPortInputs = buildMarketPortfolioInputs(evaluated);
    const ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
    const resolved = Array.isArray(allocations)
      ? allocations
      : solvePortfolioKelly(mktPortInputs, 0.25, state.settings.kellyMult, { ledgerFeedback });
    applyMarketPortfolioAllocations(evaluated, resolved);
    return evaluated;
  }
  async function finalizeEvaluatedMatchupsAsync(evaluated) {
    prepareEvaluatedMatchups(evaluated);
    const mktPortInputs = buildMarketPortfolioInputs(evaluated);
    let allocations = null;
    if (mktPortInputs.length && typeof solvePortfolioKellyAsync === "function") {
      try {
        allocations = await solvePortfolioKellyAsync(mktPortInputs, 0.25, state.settings.kellyMult, {
          ledgerFeedback: typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null
        });
      } catch (_) { allocations = null; }
    }
    if (!Array.isArray(allocations)) {
      const ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
      allocations = solvePortfolioKelly(mktPortInputs, 0.25, state.settings.kellyMult, { ledgerFeedback });
    }
    applyMarketPortfolioAllocations(evaluated, allocations);
    return evaluated;
  }

  function evaluateAllMatchups(gamesList = state.scores, options = {}) {
    const cal = ratingStore.calibration.probCal || {};
    if (typeof resetSignatureCache === "function") { try { resetSignatureCache(); } catch (_) {} }
    if (typeof MI !== "undefined" && MI && typeof MI.resetContextIndexCache === "function") { try { MI.resetContextIndexCache(); } catch (_) {} }
    const { isDefaultList, cacheKey } = buildMatchupCacheKey(gamesList, cal);
    const force = Boolean(options && options.force);
    if (!force && isDefaultList && _matchupsEvalCache.key === cacheKey && _matchupsEvalCache.rows.length) {
      return _matchupsEvalCache.rows;
    }
    const evaluated = finalizeEvaluatedMatchups((gamesList || []).filter(g => g && !isGameConcluded(g)).map(evaluateSingleMatchup));
    if (isDefaultList && cacheKey) _matchupsEvalCache = { key: cacheKey, rows: evaluated };
    return evaluated;
  }

  let _matchupJobSeq = 0;
  let _matchupsEvalJob = null;
  let _matchupsEvalOnDone = null;
  let _matchupsEvalFailedKey = "";
  function matchupNow() {
    return (typeof performance !== "undefined" && typeof performance.now === "function") ? performance.now() : Date.now();
  }
  const _matchupsEvalWaiters = [];
  function flushMatchupsEvalWaiters() { while (_matchupsEvalWaiters.length) { const r = _matchupsEvalWaiters.shift(); try { r(); } catch (_) {} } }
  function whenMatchupsEvalIdle() { if (!_matchupsEvalJob) return Promise.resolve(); return new Promise((resolve) => _matchupsEvalWaiters.push(resolve)); }
  function notifyMatchupsEvalDone(generation, rows, cacheKey, failed) {
    if (generation !== _matchupJobSeq) return;
    _matchupsEvalJob = null;
    _matchupsEvalFailedKey = failed ? cacheKey : "";
    const cb = _matchupsEvalOnDone;
    _matchupsEvalOnDone = null;
    if (typeof cb === "function") { try { cb(rows, cacheKey, Boolean(failed)); } catch (_) {} }
    flushMatchupsEvalWaiters();
  }
  function cancelMatchupJob() {
    _matchupJobSeq++;
    _matchupsEvalJob = null;
    _matchupsEvalOnDone = null;
    flushMatchupsEvalWaiters();
  }
  function evaluateAllMatchupsProgressive(options = {}) {
    const gamesList = options.gamesList || state.scores;
    const cal = ratingStore.calibration.probCal || {};
    if (typeof resetSignatureCache === "function") { try { resetSignatureCache(); } catch (_) {} }
    if (typeof MI !== "undefined" && MI && typeof MI.resetContextIndexCache === "function") { try { MI.resetContextIndexCache(); } catch (_) {} }
    const { isDefaultList, cacheKey } = buildMatchupCacheKey(gamesList, cal);
    const force = Boolean(options.force);
    const hasCachedForKey = isDefaultList && _matchupsEvalCache.key === cacheKey && _matchupsEvalCache.rows.length > 0;
    if (!force && hasCachedForKey) {
      return { ready: true, pending: false, rows: _matchupsEvalCache.rows };
    }
    const active = (gamesList || []).filter(g => g && !isGameConcluded(g));
    const thresholdRaw = Number(options.threshold);
    const threshold = Number.isFinite(thresholdRaw) && thresholdRaw > 0 ? thresholdRaw : 80;
    if (!isDefaultList || active.length <= threshold) {
      cancelMatchupJob();
      return { ready: true, pending: false, rows: evaluateAllMatchups(gamesList, { force }) };
    }
    if (typeof options.onDone === "function") _matchupsEvalOnDone = options.onDone;
    // Never return rows from a different cache key. Stale rows caused tab and
    // sync counts to disagree (24/20 vs 62/44) until the next full evaluation.
    const stale = hasCachedForKey ? _matchupsEvalCache.rows : [];
    if (_matchupsEvalJob && _matchupsEvalJob.key === cacheKey) {
      return { ready: false, pending: true, rows: stale };
    }
    if (!force && _matchupsEvalFailedKey === cacheKey) {
      cancelMatchupJob();
      return { ready: true, pending: false, rows: stale };
    }
    const generation = ++_matchupJobSeq;
    _matchupsEvalJob = { key: cacheKey, generation, kind: "progressive" };
    const sliceBudgetMs = Math.max(2, Number(options.sliceBudgetMs) || 32);
    const job = async () => {
      const evaluated = new Array(active.length);
      let sliceStart = matchupNow();
      for (let i = 0; i < active.length; i++) {
        evaluated[i] = evaluateSingleMatchup(active[i]);
        if (matchupNow() - sliceStart >= sliceBudgetMs) {
          await _MATH.yieldToMain();
          if (generation !== _matchupJobSeq) return;
          sliceStart = matchupNow();
        }
      }
      await _MATH.yieldToMain();
      if (generation !== _matchupJobSeq) return;
      const rows = await finalizeEvaluatedMatchupsAsync(evaluated);
      if (generation !== _matchupJobSeq) return;
      _matchupsEvalCache = { key: cacheKey, rows };
      notifyMatchupsEvalDone(generation, rows, cacheKey, false);
    };
    Promise.resolve().then(job).catch(() => {
      if (generation !== _matchupJobSeq) return;
      notifyMatchupsEvalDone(generation, stale, cacheKey, true);
    });
    return { ready: false, pending: true, rows: stale };
  }

  async function evaluateAllMatchupsAsync(gamesList = state.scores, options = {}) {
    if (typeof resetSignatureCache === "function") { try { resetSignatureCache(); } catch (_) {} }
    if (typeof MI !== "undefined" && MI && typeof MI.resetContextIndexCache === "function") { try { MI.resetContextIndexCache(); } catch (_) {} }
    const cal = ratingStore.calibration.probCal || {};
    const { isDefaultList, cacheKey } = buildMatchupCacheKey(gamesList, cal);
    const doneKey = isDefaultList ? cacheKey : "";
    const force = Boolean(options && options.force);
    if (!force && isDefaultList && _matchupsEvalCache.key === cacheKey && _matchupsEvalCache.rows.length) {
      const generation = ++_matchupJobSeq;
      _matchupsEvalJob = null;
      notifyMatchupsEvalDone(generation, _matchupsEvalCache.rows, doneKey, false);
      return _matchupsEvalCache.rows;
    }
    const active = (gamesList || []).filter(g => g && !isGameConcluded(g));
    const thresholdRaw = Number(options.threshold);
    const threshold = Number.isFinite(thresholdRaw) && thresholdRaw > 0 ? thresholdRaw : 80;
    const generation = ++_matchupJobSeq;
    _matchupsEvalJob = { key: cacheKey, generation, kind: "async" };
    const sliceBudgetMs = Math.max(2, Number(options.sliceBudgetMs) || 8);
    try {
      const evaluated = new Array(active.length);
      let sliceStart = matchupNow();
      for (let i = 0; i < active.length; i++) {
        evaluated[i] = evaluateSingleMatchup(active[i]);
        if (active.length > threshold && matchupNow() - sliceStart >= sliceBudgetMs) {
          await _MATH.yieldToMain();
          if (generation !== _matchupJobSeq) return _matchupsEvalCache.rows || [];
          sliceStart = matchupNow();
        }
      }
      await _MATH.yieldToMain();
      if (generation !== _matchupJobSeq) return _matchupsEvalCache.rows || [];
      const rows = await finalizeEvaluatedMatchupsAsync(evaluated);
      if (generation !== _matchupJobSeq) return _matchupsEvalCache.rows || [];
      if (isDefaultList && cacheKey) _matchupsEvalCache = { key: cacheKey, rows };
      notifyMatchupsEvalDone(generation, rows, doneKey, false);
      return rows;
    } catch (err) {
      if (generation === _matchupJobSeq) notifyMatchupsEvalDone(generation, _matchupsEvalCache.rows || [], doneKey, true);
      throw err;
    }
  }

    function resetCaches() {
      if (typeof resetSignatureCache === "function") { try { resetSignatureCache(); } catch (_) {} }
      _matchupJobSeq++;
      _matchupsEvalJob = null;
      _matchupsEvalOnDone = null;
      _matchupsEvalFailedKey = "";
      _matchupsEvalCache = { key: "", rows: [] };
    }
    return Object.freeze({
      computeInjuryUsageShock,
      buildEvaluatedProps,
      evaluateAllProps,
      buildEvaluatedPropsAsync,
      evaluateAllPropsAsync,
      pickSportsbookLineForGame,
      evaluateGolfTournament,
      evaluateAllMatchups,
      evaluateAllMatchupsProgressive,
      whenMatchupsEvalIdle,
      evaluateAllMatchupsAsync,
      resetCaches
    });
  }

  return Object.freeze({ createEvaluation });
});
