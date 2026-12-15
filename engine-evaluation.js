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
})(typeof globalThis !== "undefined" ? globalThis : this, function(_GOLF, _PROPS) {
  "use strict";

  function createEvaluation(ctx) {
  const {
    DEFAULT_MC_TRIALS,
    _CAL,
    _SOCCER,
    _cacheContentSignature,
    blendLogitProbability,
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
    computeSyntheticPinnacleConsensus,
    aggregateMultiBookProviders,
    getLedgerExecutionFeedback,
    expectedValueAsianQuarterLine,
    detectMarketSteamMove,
    spreadCoverProb,
    state,
    toPointsShare
  } = ctx;
  if (!_PROPS || typeof _PROPS.createPropEvaluation !== "function") {
    throw new Error("engine-evaluation.js requires engine-props.js before it");
  }
  if (!_GOLF || typeof _GOLF.createGolfEvaluation !== "function") {
    throw new Error("engine-evaluation.js requires engine-golf.js before it");
  }
  const _golfModule = _GOLF.createGolfEvaluation({
    ratingStore, canonicalTeamKey, clamp, clampProb, mulberry32, seededHash, sampleStandardNormal, probToAmerican
  });
  const _propModule = _PROPS.createPropEvaluation(ctx);
  const { computeInjuryUsageShock, buildEvaluatedProps, evaluateAllProps } = _propModule;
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

  function lookupLedgerAdjustment(feedback, sport, marketCandidates) {
    if (!feedback || typeof feedback.getHaircutFor !== "function") return { edgeHaircutProb: 0, kellyMultiplierDampener: 1, status: "default" };
    const sp = String(sport || "all").toLowerCase();
    const seen = new Set();
    for (const raw of (marketCandidates || [])) {
      if (raw === null || raw === undefined || raw === "") continue;
      const c = String(raw).toLowerCase();
      if (seen.has(c)) continue;
      seen.add(c);
      const adj = feedback.getHaircutFor(sp, c);
      if (adj && adj.status && adj.status !== "default") return adj;
    }
    return { edgeHaircutProb: 0, kellyMultiplierDampener: 1, status: "default" };
  }

  function adjustKellyWithLedger(rawKellyPct, prob, odds, adj, posteriorSd = 0.035) {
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
    const sized = quantKellySizing(pAdj, odds, posteriorSd, state.settings.kellyMult);
    const adjusted = Math.max(0, sized.kellyPct * dampener);
    return Number(Math.min(rawKellyPct, adjusted).toFixed(2));
  }

  function pickSportsbookLineForGame(g) {
    const books = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds : [];
    const sel = state.filters.sportsbook || "PRIMARY";
    const agg = resolveGameOddsConsensus(g, books);
    if (!books.length) return { bookName: g.bookName || "ESPN BET", homeMl: g.homeMl, awayMl: g.awayMl, drawMl: g.drawMl, spread: g.homeSpread, homeSpreadOdds: g.homeSpreadOdds ?? null, awaySpreadOdds: g.awaySpreadOdds ?? null, overUnder: g.overUnder, oddsConsensus: agg };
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
        return {
          ...primary,
          bookName: sameBook ? `${agg.bestHomeBook} (Best)` : `Best Lines (${agg.bestHomeBook || "?"} / ${agg.bestAwayBook || "?"})`,
          homeMl: Number(agg.bestExecutableHomeMl),
          awayMl: Number(agg.bestExecutableAwayMl),
          homeMlBook: agg.bestHomeBook || null,
          awayMlBook: agg.bestAwayBook || null,
          homeMlBookId: homeBookObj?.providerId || null,
          awayMlBookId: awayBookObj?.providerId || null,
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
    let [nvAway, nvHome] = hasMlLine ? noVigTwoWay(effAwayMl, effHomeMl) : [0.5, 0.5];
    let soccer3Way = null;
    const drawMlVal = parseFloat(line.drawMl ?? g.drawMl);
    if (g.sport === "soccer" && hasMlLine && Number.isFinite(drawMlVal) && drawMlVal !== 0) {
      const [pA3, pD3, pH3] = noVigMultiWay([effAwayMl, drawMlVal, effHomeMl]);
      nvHome = clampProb(pH3 + 0.5 * pD3);
      nvAway = clampProb(pA3 + 0.5 * pD3);
      soccer3Way = { pH3, pD3, pA3 };
    }
    // One unified multi-book consensus object drives probabilities, dispersion,
    // labels, and best executable lines. Primary source is the inverse-overround
    // weighted multi-book aggregate; the synthetic sharp consensus is the
    // fallback when the aggregate module is unavailable or cannot form a group.
    let sharpBaseProbHome = nvHome;
    let mlConsensus = null;
    const allBooks = Array.isArray(g.allOdds) ? g.allOdds : [];
    const oddsConsensus = line.oddsConsensus || resolveGameOddsConsensus(g, allBooks);
    const aggHasValid = Boolean(
      oddsConsensus && Number(oddsConsensus.providerCount) >= 2 &&
      Number.isFinite(Number(oddsConsensus.consensusHomeProb)) &&
      (g.sport !== "soccer" || (Number.isFinite(Number(oddsConsensus.consensusDrawProb)) && Number(oddsConsensus.consensusDrawProb) > 0))
    );
    if (aggHasValid) {
      const pHomeCons = clampProb(Number(oddsConsensus.consensusHomeProb));
      const pAwayCons = Number.isFinite(Number(oddsConsensus.consensusAwayProb)) ? clampProb(Number(oddsConsensus.consensusAwayProb)) : clampProb(1 - pHomeCons);
      const pDrawCons = g.sport === "soccer" ? clampProb(Number(oddsConsensus.consensusDrawProb)) : null;
      sharpBaseProbHome = clampProb(g.sport === "soccer"
        ? (soccerPointsFromWin ? soccerPointsFromWin(pHomeCons, pDrawCons) : pHomeCons + 0.5 * pDrawCons)
        : pHomeCons);
      const dispSdRaw = Number(oddsConsensus.dispersionStdProb ?? oddsConsensus.marketDispersionSd ?? (Number.isFinite(Number(oddsConsensus.dispersionBps)) ? Number(oddsConsensus.dispersionBps) / 10000 : NaN));
      const dispSd = Number.isFinite(dispSdRaw) ? dispSdRaw : 0;
      const dispBpsRaw = Number(oddsConsensus.dispersionBps);
      const dispBps = Number.isFinite(dispBpsRaw) ? dispBpsRaw : Math.round(dispSd * 10000);
      const effHold = Number.isFinite(Number(oddsConsensus.effectiveHold)) ? Number(oddsConsensus.effectiveHold) : null;
      mlConsensus = {
        ...oddsConsensus,
        source: "multi_book_ldw_devig",
        synthetic: true,
        label: "Multi-book consensus (LDW de-vig, synthetic, not live Pinnacle)",
        shortLabel: "Synthetic consensus (not live Pinnacle)",
        isSynthetic: true,
        bookCount: Number(oddsConsensus.providerCount),
        providerCount: Number(oddsConsensus.providerCount),
        consensusHomeProb: pHomeCons,
        consensusAwayProb: pAwayCons,
        consensusDrawProb: pDrawCons,
        consensusProbs: pDrawCons !== null ? [pHomeCons, pDrawCons, pAwayCons] : [pHomeCons, pAwayCons],
        probabilities: pDrawCons !== null ? { home: pHomeCons, draw: pDrawCons, away: pAwayCons } : { home: pHomeCons, away: pAwayCons },
        multiBookConsensusHomeProb: pHomeCons,
        marketDispersionSd: dispSd,
        dispersionStdProb: dispSd,
        dispersionBps: dispBps,
        effectiveHold: effHold,
        bestExecutableHomeMl: line.bestExecutableHomeMl ?? oddsConsensus.bestExecutableHomeMl ?? null,
        bestExecutableAwayMl: line.bestExecutableAwayMl ?? oddsConsensus.bestExecutableAwayMl ?? null,
        bestHomeBook: line.homeMlBook || oddsConsensus.bestHomeBook || null,
        bestAwayBook: line.awayMlBook || oddsConsensus.bestAwayBook || null
      };
    }
    if (!mlConsensus && allBooks.length > 1 && typeof computeSyntheticPinnacleConsensus === "function") {
      const quotes = allBooks
        .filter(bk => bk && Number.isFinite(Number(bk.homeMl)) && Number(bk.homeMl) !== 0 && Number.isFinite(Number(bk.awayMl)) && Number(bk.awayMl) !== 0)
        .map(bk => {
          const q = { book: bk.providerName || bk.book || "Book", homeOdds: bk.homeMl, awayOdds: bk.awayMl };
          if (g.sport === "soccer") {
            const dMl = parseFloat(bk.drawMl ?? line.drawMl ?? g.drawMl);
            if (Number.isFinite(dMl) && dMl !== 0) q.odds = [bk.homeMl, dMl, bk.awayMl];
          }
          return q;
        });
      const cons = computeSyntheticPinnacleConsensus(quotes);
      if (cons && cons.bookCount >= 2) {
        const homeWinCons = clampProb(cons.consensusProbs[0]);
        let pHomeCons = homeWinCons;
        let pAwayCons = clampProb(cons.consensusProbs[1]);
        let pDrawCons = null;
        if (g.sport === "soccer") {
          const pDrawRaw = cons.consensusProbs.length >= 3 ? cons.consensusProbs[1] : (soccer3Way ? soccer3Way.pD3 : 0);
          pDrawCons = (soccer3Way || cons.consensusProbs.length >= 3) ? clampProb(pDrawRaw) : null;
          pAwayCons = clampProb(cons.consensusProbs.length >= 3 ? cons.consensusProbs[2] : cons.consensusProbs[1]);
          sharpBaseProbHome = clampProb((soccer3Way || cons.consensusProbs.length >= 3)
            ? (soccerPointsFromWin ? soccerPointsFromWin(homeWinCons, pDrawCons) : clampProb(homeWinCons + 0.5 * pDrawCons))
            : homeWinCons);
        } else {
          sharpBaseProbHome = homeWinCons;
        }
        const dispSd = Number(cons.marketDispersionSd) || 0;
        mlConsensus = {
          ...cons,
          source: "synthetic_pinnacle_fallback",
          synthetic: true,
          label: "Synthetic sharp consensus (not live Pinnacle)",
          shortLabel: "Synthetic consensus (not live Pinnacle)",
          isSynthetic: true,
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
          bestExecutableHomeMl: line.bestExecutableHomeMl ?? oddsConsensus?.bestExecutableHomeMl ?? null,
          bestExecutableAwayMl: line.bestExecutableAwayMl ?? oddsConsensus?.bestExecutableAwayMl ?? null,
          bestHomeBook: line.homeMlBook || oddsConsensus?.bestHomeBook || null,
          bestAwayBook: line.awayMlBook || oddsConsensus?.bestAwayBook || null
        };
      }
    }
    const bestExecutableHomeMl = line.bestExecutableHomeMl ?? mlConsensus?.bestExecutableHomeMl ?? (oddsConsensus ? oddsConsensus.bestExecutableHomeMl : null);
    const bestExecutableAwayMl = line.bestExecutableAwayMl ?? mlConsensus?.bestExecutableAwayMl ?? (oddsConsensus ? oddsConsensus.bestExecutableAwayMl : null);
    const homeMlBook = line.homeMlBook || mlConsensus?.bestHomeBook || (oddsConsensus ? oddsConsensus.bestHomeBook : null) || null;
    const awayMlBook = line.awayMlBook || mlConsensus?.bestAwayBook || (oddsConsensus ? oddsConsensus.bestAwayBook : null) || null;
    return {
      line, effHomeMl, effAwayMl, effHomeSpread, hasMlLine, effHomeSpOdds, effAwaySpOdds,
      nvAway, nvHome, soccer3Way, drawMlVal, sharpBaseProbHome, mlConsensus, allBooks,
      oddsConsensus, bestExecutableHomeMl, bestExecutableAwayMl, homeMlBook, awayMlBook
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
    const effSpreadForTot = hasSpreadLine ? Number(effHomeSpread) : 0;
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
    const normGameOverProb = !hasGameOu ? 0.5 : (isIntGameTot
      ? clampProb((1 - normalCDF(sim.mktTotal + 0.5, projGameTotal, sim.totalSigma)) / Math.max(1e-6, 1 - Math.max(0, normalCDF(sim.mktTotal + 0.5, projGameTotal, sim.totalSigma) - normalCDF(sim.mktTotal - 0.5, projGameTotal, sim.totalSigma))))
      : clampProb(1 - normalCDF(sim.mktTotal, projGameTotal, sim.totalSigma)));
    const gameOverProb = (hasGameOu && Number.isFinite(sim.dcOverProb))
      ? clampProb(0.65 * sim.dcOverProb + 0.35 * normGameOverProb)
      : normGameOverProb;
    const gameUnderProb = clampProb(1 - gameOverProb);
    const gameOuSide = gameOverProb >= 0.5 ? "OVER" : "UNDER";
    const gameOuProb = gameOuSide === "OVER" ? gameOverProb : gameUnderProb;
    return {
      impliedHomeTot, impliedAwayTot, homeOuSide, awayOuSide, homeOuProb, awayOuProb,
      projGameTotal, hasGameOu, gameOverProb, gameUnderProb, gameOuSide, gameOuProb
    };
  }

  function updatePregameSnapshotAndSteam({ g, allBooks, hasMlLine, effHomeMl, effAwayMl, effHomeSpread, mlHomeProb }) {
    let steamInfo = { steamDetected: false, deltaImpliedProb: 0, direction: "NEUTRAL", booksMoved: 0 };
    if (!(g.id && Number.isFinite(Number(effHomeMl)) && Number.isFinite(Number(effAwayMl)))) return steamInfo;
    if (!state.pregameSnapshots) state.pregameSnapshots = {};
    let snap = state.pregameSnapshots[g.id];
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
      state.pregameSnapshots[g.id] = snap;
    } else if (!g.completed && (!g.statusState || g.statusState === "pre")) {
      snap.closeHomeMl = effHomeMl; snap.closeAwayMl = effAwayMl; snap.closeSpread = effHomeSpread;
      snap.modelProbHome = mlHomeProb;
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
      nvAway, nvHome, soccer3Way, drawMlVal, sharpBaseProbHome, mlConsensus, allBooks,
      oddsConsensus, bestExecutableHomeMl, bestExecutableAwayMl, homeMlBook, awayMlBook
    } = resolveMatchupMarketLines(g);
    const sim = runEnsembleSimulationForMatchup({
      awayName: g.awayFull || g.away, homeName: g.homeFull || g.home,
      sportCat: g.sport, leagueCode: g.league, baseProbHome: sharpBaseProbHome, spreadNum: effHomeSpread,
      baseProbIsWinProb: g.sport === "soccer" && !soccer3Way,
      gameObj: { ...g, overUnder: line.overUnder }
    });
    // Soccer 3-way draw probability integration (Dixon-Coles + marb0r0/app1 + footballd3 + MC + 3-way Shin market)
    const isSoccer = g.sport === "soccer";
    const modelDrawProb = isSoccer
      ? clampProb(0.65 * sim.dcDrawProb + 0.35 * (sim.mcGameSim?.mcDrawProb ?? sim.dcDrawProb))
      : 0;
    let mlDrawProb = isSoccer
      ? (soccer3Way ? blendLogitProbability(soccer3Way.pD3, modelDrawProb, state.settings.bbWeight) : modelDrawProb)
      : 0;
    // A two-way soccer price is conditional on no draw. Convert it with the
    // model draw estimate before blending it with the points-share model.
    const nvHomeShare = isSoccer ? (soccer3Way ? nvHome : toPointsShare(nvHome, mlDrawProb)) : nvHome;
    const nvAwayShare = isSoccer ? (soccer3Way ? nvAway : toPointsShare(nvAway, mlDrawProb)) : nvAway;
    const mlHomeShare = blendLogitProbability(nvHomeShare, sim.probHome, state.settings.bbWeight);
    const mlAwayShare = clampProb(1 - mlHomeShare);
    let mlHomeProb = mlHomeShare, mlAwayProb = mlAwayShare;
    if (isSoccer) {
      const ratio = clamp((mlHomeShare - 0.5 * mlDrawProb) / Math.max(1e-6, 1 - mlDrawProb), 1e-4, 1 - 1e-4);
      mlHomeProb = clampProb((1 - mlDrawProb) * ratio);
      mlAwayProb = clampProb((1 - mlDrawProb) * (1 - ratio));
    }
    if (isSoccer) {
      [mlHomeProb, mlAwayProb, mlDrawProb] = _CAL.normalizeBoundedThreeWay(mlHomeProb, mlAwayProb, mlDrawProb);
    }
    const effNvHome = soccer3Way ? soccer3Way.pH3 : (isSoccer ? clampProb((1 - mlDrawProb) * nvHome) : nvHome);
    const effNvAway = soccer3Way ? soccer3Way.pA3 : (isSoccer ? clampProb((1 - mlDrawProb) * nvAway) : nvAway);
    const effNvDraw = soccer3Way ? soccer3Way.pD3 : mlDrawProb;
    const mlHomeEv = hasMlLine ? expectedValue(mlHomeProb, effHomeMl) * 100 : -99;
    const mlAwayEv = hasMlLine ? expectedValue(mlAwayProb, effAwayMl) * 100 : -99;
    const mlDrawEv = (soccer3Way && Number.isFinite(drawMlVal) && drawMlVal !== 0) ? expectedValue(mlDrawProb, drawMlVal) * 100 : -99;
    let mlRecSide = Math.abs(mlHomeEv - mlAwayEv) > 1e-6 ? (mlHomeEv >= mlAwayEv ? "HOME" : "AWAY") : ((mlHomeProb - effNvHome) >= (mlAwayProb - effNvAway) ? "HOME" : "AWAY");
    if (soccer3Way && mlDrawEv > Math.max(mlHomeEv, mlAwayEv) && mlDrawEv > 0) mlRecSide = "DRAW";
    const mlRecTeam = mlRecSide === "DRAW" ? "DRAW" : (mlRecSide === "HOME" ? g.home : g.away);
    const mlRecOdds = mlRecSide === "DRAW" ? drawMlVal : (mlRecSide === "HOME" ? effHomeMl : effAwayMl);
    const mlRecProb = mlRecSide === "DRAW" ? mlDrawProb : (mlRecSide === "HOME" ? mlHomeProb : mlAwayProb);
    const mlNoVig = mlRecSide === "DRAW" ? effNvDraw : (mlRecSide === "HOME" ? effNvHome : effNvAway);
    const mlEv = mlRecSide === "DRAW" ? mlDrawEv : (mlRecSide === "HOME" ? mlHomeEv : mlAwayEv);
    const mlEdgePct = (mlRecProb - mlNoVig) * 100;
    const minMlEvTh = Number.isFinite(Number(state.dataSettings?.minEvPct)) ? Number(state.dataSettings.minEvPct) : 1.5;
    const minMlProbTh = (Number.isFinite(Number(state.dataSettings?.minWinProbPct)) ? Number(state.dataSettings.minWinProbPct) : 52.5) / 100;
    const isUnderdogOrDraw = mlRecSide === "DRAW" || Number(mlRecOdds) > 0;
    const mlIsUnderdog = hasMlLine && mlRecSide !== "DRAW" && Number(mlRecOdds) > 0;
    const reqMlEv = (mlRecSide === "DRAW" || mlRecProb < 0.25) ? minMlEvTh * 1.5 : minMlEvTh;
    const passesProbFloor = isUnderdogOrDraw ? (mlEdgePct >= 1.0) : (mlRecProb >= minMlProbTh || mlEdgePct >= 1.5);
    const isMlPlay = hasMlLine && mlRecOdds !== null && mlRecOdds !== undefined && mlEv >= reqMlEv && mlEdgePct >= 0.5 && passesProbFloor;
    const mlSignal = isMlPlay ? ((mlEv >= reqMlEv + 2.5 && mlEdgePct >= 3.0) ? "STRONG PLAY" : "PLAY") : "PASS";

    const hSpOdds = parseAmericanOdds(effHomeSpOdds, null), aSpOdds = parseAmericanOdds(effAwaySpOdds, null);
    let [nvSpAway, nvSpHome] = noVigTwoWay(aSpOdds, hSpOdds);
    const hasSpreadLine = Number.isFinite(hSpOdds) && hSpOdds !== 0 && Number.isFinite(aSpOdds) && aSpOdds !== 0 && effHomeSpread !== null && effHomeSpread !== undefined && effHomeSpread !== "" && Number.isFinite(Number(effHomeSpread));
    let spreadConsensus = null;
    if (hasSpreadLine && allBooks.length > 1 && typeof computeSyntheticPinnacleConsensus === "function") {
      const spreadQuotes = allBooks
        .filter(bk => bk && bk.spread !== null && bk.spread !== undefined && Number.isFinite(Number(bk.spread)) && Math.abs(Number(bk.spread) - Number(effHomeSpread)) < 1e-6
          && Number.isFinite(Number(bk.homeSpreadOdds)) && Number(bk.homeSpreadOdds) !== 0 && Number.isFinite(Number(bk.awaySpreadOdds)) && Number(bk.awaySpreadOdds) !== 0)
        .map(bk => ({ book: bk.providerName || bk.book || "Book", homeOdds: bk.homeSpreadOdds, awayOdds: bk.awaySpreadOdds }));
      const spCons = computeSyntheticPinnacleConsensus(spreadQuotes);
      if (spCons && spCons.bookCount >= 2) {
        nvSpHome = spCons.consensusProbs[0];
        nvSpAway = spCons.consensusProbs[1];
        spreadConsensus = { ...spCons, isSynthetic: true };
      }
    }
    const analyticSpHomeCov = hasSpreadLine ? (spreadCoverProb(Number(effHomeSpread), g.sport, sim.expectedMargin, sim.mktTotal) ?? 0.5) : 0.5;
    const rawSpHomeCov = (hasSpreadLine && Number.isFinite(sim.mcGameSim?.mcSpreadCoverHome))
      ? clampProb(0.65 * analyticSpHomeCov + 0.35 * sim.mcGameSim.mcSpreadCoverHome)
      : analyticSpHomeCov;
    const spHomeCov = hasSpreadLine ? blendLogitProbability(nvSpHome, rawSpHomeCov, state.settings.bbWeight) : 0.5;
    const spAwayCov = hasSpreadLine ? clampProb(1 - spHomeCov) : 0.5;
    let spHomeEv = hasSpreadLine ? expectedValue(spHomeCov, hSpOdds) * 100 : -99;
    let spAwayEv = hasSpreadLine ? expectedValue(spAwayCov, aSpOdds) * 100 : -99;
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
    const spRecHome = spHomeEv >= spAwayEv;
    const spRecTeam = spRecHome ? g.home : g.away, spRecLine = hasSpreadLine ? (spRecHome ? Number(effHomeSpread) : -Number(effHomeSpread)) : null;
    const spRecOdds = spRecHome ? hSpOdds : aSpOdds, spRecNoVig = spRecHome ? nvSpHome : nvSpAway;
    const spRecProb = spRecHome ? spHomeCov : spAwayCov;
    const spEv = hasSpreadLine ? Math.max(spHomeEv, spAwayEv) : -99;

    const totals = computeTeamAndGameTotals({ sim: { ...sim, sport: g.sport }, hasSpreadLine, effHomeSpread });

    const ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
    const mlLedgerAdj = lookupLedgerAdjustment(ledgerFeedback, g.sport, ["moneyline", "ml", "market"]);
    const spreadLedgerAdj = lookupLedgerAdjustment(ledgerFeedback, g.sport, ["spread", "market"]);
    const mlKellyRaw = (hasMlLine && Number.isFinite(Number(mlRecOdds))) ? quantKellySizing(mlRecProb, mlRecOdds, 0.035, state.settings.kellyMult).kellyPct : 0;
    const mlKelly = adjustKellyWithLedger(mlKellyRaw, mlRecProb, mlRecOdds, mlLedgerAdj, 0.035);
    const bestIsSpread = hasSpreadLine && (!hasMlLine || spEv > mlEv);
    const bestEdgePct = bestIsSpread ? (spRecProb - spRecNoVig) * 100 : (hasMlLine ? (mlRecProb - mlNoVig) * 100 : -99);
    const bestEv = hasSpreadLine ? (hasMlLine ? Math.max(mlEv, spEv) : spEv) : (hasMlLine ? mlEv : -99);
    const bestLedgerAdj = bestIsSpread ? spreadLedgerAdj : mlLedgerAdj;
    const bestKellyRaw = bestIsSpread
      ? quantKellySizing(spRecProb, spRecOdds, 0.035, state.settings.kellyMult).kellyPct
      : (hasMlLine ? quantKellySizing(mlRecProb, mlRecOdds, 0.035, state.settings.kellyMult).kellyPct : 0);
    const bestKelly = adjustKellyWithLedger(bestKellyRaw, bestIsSpread ? spRecProb : mlRecProb, bestIsSpread ? spRecOdds : mlRecOdds, bestLedgerAdj, 0.035);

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
    const quoteTs = Number(g.oddsUpdatedAt || g.oddsTs || 0);
    const quoteRefTs = quoteTs > 0 ? quoteTs : (Number(state.lastUpdated) || 0);
    const quoteAgeMin = quoteRefTs > 0 ? Math.max(0, Math.round((Date.now() - quoteRefTs) / 60000)) : null;
    const weakSingleBook = bookCount === 1;
    const weakSpreadSingle = hasSpreadLine && allBooks.length > 1 && validSpreadQuoteCount <= 1 && !spreadConsensus;
    const weakStaleQuote = quoteAgeMin !== null && quoteAgeMin > 30;
    const evQuality = !(hasMlLine || hasSpreadLine) ? "NO_LINE" : ((weakSingleBook || weakSpreadSingle) ? "WEAK_SINGLE_BOOK" : (weakStaleQuote ? "WEAK_STALE_QUOTE" : "OK"));
    const evQualityLabel = evQuality === "WEAK_SINGLE_BOOK" ? (weakSpreadSingle && !weakSingleBook ? "WEAK: spread quote single-book" : "WEAK: single book") : (evQuality === "WEAK_STALE_QUOTE" ? `WEAK: quote ${quoteAgeMin} min old` : (evQuality === "NO_LINE" ? "No line" : "OK"));
    const singleHomeProb = oddsConsensus && Number.isFinite(Number(oddsConsensus.consensusHomeProb)) ? Number(oddsConsensus.consensusHomeProb) : nvHome;
    const singleAwayProb = oddsConsensus && Number.isFinite(Number(oddsConsensus.consensusAwayProb)) ? Number(oddsConsensus.consensusAwayProb) : nvAway;
    const singleDrawProb = soccer3Way ? soccer3Way.pD3 : null;
    const unifiedConsensus = mlConsensus || {
      source: "single_book",
      synthetic: false,
      label: "Single-book line (no consensus)",
      shortLabel: "Single book",
      isSynthetic: false,
      bookCount,
      providerCount: oddsConsensus?.providerCount ?? bookCount,
      consensusHomeProb: singleHomeProb,
      consensusAwayProb: singleAwayProb,
      consensusDrawProb: singleDrawProb,
      consensusProbs: singleDrawProb !== null ? [singleHomeProb, singleDrawProb, singleAwayProb] : [singleHomeProb, singleAwayProb],
      probabilities: singleDrawProb !== null ? { home: singleHomeProb, draw: singleDrawProb, away: singleAwayProb } : { home: singleHomeProb, away: singleAwayProb },
      multiBookConsensusHomeProb: oddsConsensus && Number.isFinite(Number(oddsConsensus.consensusHomeProb)) ? Number(oddsConsensus.consensusHomeProb) : null,
      marketDispersionSd: 0,
      dispersionStdProb: 0,
      dispersionBps: 0,
      effectiveHold: oddsConsensus && Number.isFinite(Number(oddsConsensus.effectiveHold)) ? Number(oddsConsensus.effectiveHold) : null,
      bestExecutableHomeMl: bestExecutableHomeMl ?? null,
      bestExecutableAwayMl: bestExecutableAwayMl ?? null,
      bestHomeBook: homeMlBook || null,
      bestAwayBook: awayMlBook || null
    };
    const consensusMetaObj = {
      ...unifiedConsensus,
      bookCount: unifiedConsensus.bookCount || bookCount,
      providerCount: unifiedConsensus.providerCount ?? (unifiedConsensus.bookCount || bookCount),
      bestExecutableHomeMl: bestExecutableHomeMl ?? null,
      bestExecutableAwayMl: bestExecutableAwayMl ?? null,
      bestHomeBook: homeMlBook || null,
      bestAwayBook: awayMlBook || null
    };
    const hasMlConsensus = Boolean(consensusMetaObj.bookCount >= 2);
    return {
      ...g, missingModelData, actionable: !missingModelData && (hasMlLine || hasSpreadLine), dataValidityLabel: missingModelData ? "MISSING MATCHUP DATA" : "MODEL ESTIMATE", hasMlLine, hasSpreadLine, hasGameOu: totals.hasGameOu, totalIsEstimate: !totals.hasGameOu, bookName: line.bookName, mlOverroundPct, highVigWarning, gameDateTime: fmtGameDateTime(g.startTimestamp, g.date, g.status),
      bookCount, quoteAgeMin, oddsSource: line.bookName || null, evQuality, evQualityLabel, weakEv: weakSingleBook || weakSpreadSingle || weakStaleQuote,
      consensusMeta: consensusMetaObj,
      oddsConsensusMeta: consensusMetaObj.bookCount >= 1 ? consensusMetaObj : null,
      bestExecutableHomeMl: bestExecutableHomeMl ?? null, bestExecutableAwayMl: bestExecutableAwayMl ?? null,
      homeMlBook: homeMlBook || null, awayMlBook: awayMlBook || null,
      ledgerEdgeHaircutProb: Number(bestLedgerAdj.edgeHaircutProb) || 0,
      ledgerKellyDampener: Number.isFinite(Number(bestLedgerAdj.kellyMultiplierDampener)) ? Number(bestLedgerAdj.kellyMultiplierDampener) : 1,
      ledgerFeedbackStatus: bestLedgerAdj.status || "default",
      spreadConsensusMeta: spreadConsensus ? { synthetic: true, bookCount: spreadConsensus.bookCount, marketDispersionSd: spreadConsensus.marketDispersionSd } : null,
      steamDetected: Boolean(steamInfo.steamDetected), steamDirection: steamInfo.direction || "NEUTRAL", steamDeltaProb: Number(steamInfo.deltaImpliedProb) || 0, steamBooksMoved: Number(steamInfo.booksMoved) || 0,
      spEvMethod: spQuarterEv ? "asian_quarter" : "standard", spQuarterEv,
      sim, nvHome, nvAway, effNvHome, effNvAway, mlHomeProb, mlAwayProb, effHomeMl, effAwayMl, drawMlVal, mlRecTeam, mlRecOdds, mlRecProb, mlNoVig, mlEv, mlEdgePct, mlSignal, mlIsUnderdog, mlDrawProb, effNvDraw,
      effHomeSpread, hSpOdds, aSpOdds, spHomeCov, spAwayCov, spRecTeam, spRecLine, spRecOdds, spRecProb, spEv, spHomeEv, spAwayEv,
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

  function buildMatchupCacheKey(gamesList, cal) {
    const isDefaultList = gamesList === state.scores;
    const ledgerSig = seededHash(JSON.stringify((state.betLedger || []).slice(-100).map(b => [
      b?.sport, b?.market, b?.betType, b?.type, b?.modelProb, b?.takenImpliedProb, b?.impliedProb,
      b?.odds, b?.closingOdds, b?.closingImpliedProb, b?.clvPct, b?.status, b?.outcome
    ])));
    const cacheKey = isDefaultList ? `${getEngineVersion()}|${state.scores.length}|${(state.standings||[]).length}|${state.lastUpdated}|${state.settings.bbWeight}|${state.settings.kellyMult}|${state.filters.sportsbook}|${state.dataSettings?.mcTrials ?? DEFAULT_MC_TRIALS ?? 450}|${state.dataSettings.minEvPct}|${state.dataSettings.minWinProbPct}|${cal.temp}|${cal.bias}|${cal.sampleCount}|${(state.betBetterPredictions||[]).length}|${(state.betBetterRankings||[]).length}|${ledgerSig}|${_cacheContentSignature()}` : "";
    return { isDefaultList, cacheKey };
  }

  function evaluateAllMatchups(gamesList = state.scores) {
    const cal = ratingStore.calibration.probCal || {};
    const { isDefaultList, cacheKey } = buildMatchupCacheKey(gamesList, cal);
    if (isDefaultList && _matchupsEvalCache.key === cacheKey && _matchupsEvalCache.rows.length) {
      return _matchupsEvalCache.rows;
    }
    const evaluated = (gamesList || []).filter(g => g && !isGameConcluded(g)).map(evaluateSingleMatchup);
    for (const m of evaluated) {
      if (m.missingModelData) { m.mlSignal="PASS"; m.mlEv=m.spEv=m.bestEv=m.bestEdgePct=-99; m.bestKelly=m.singleKelly=0; m.actionable=false; }
      m.teamTotalSource="DERIVED_ESTIMATE_NOT_PRICED_MARKET";
    }
    const mktPortInputs = evaluated.filter(m => m.bestEv > 0 && m.bestKelly > 0).map(m => {
      const bestIsSpread = m.spRecLine !== null && m.spEv > m.mlEv;
      return {
        id: m.id, gameId: m.id, sport: m.sport, market: bestIsSpread ? "SPREAD" : "ML",
        type: bestIsSpread ? "SPREAD" : "MARKET",
        team: bestIsSpread ? m.spRecTeam : m.mlRecTeam,
        prob: bestIsSpread ? m.spRecProb : m.mlRecProb,
        odds: bestIsSpread ? m.spRecOdds : m.mlRecOdds,
        ev: m.bestEv / 100, posteriorSd: 0.035,
        quoteAgeMin: m.quoteAgeMin,
        liquidityScale: Math.max(0.4, Math.min(1, 0.55 + 0.15 * (Number(m.bookCount) || 1)))
      };
    });
    const ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
    const mktPortOut = new Map(solvePortfolioKelly(mktPortInputs, 0.25, state.settings.kellyMult, { ledgerFeedback }).map(b => [b.id, b.portfolioKellyPct]));
    for (const m of evaluated) {
      if (mktPortOut.has(m.id)) m.bestKelly = mktPortOut.get(m.id);
    }
    if (isDefaultList && cacheKey) _matchupsEvalCache = { key: cacheKey, rows: evaluated };
    return evaluated;
  }

    function resetCaches() { _matchupsEvalCache = { key: "", rows: [] }; }
    return Object.freeze({
      computeInjuryUsageShock,
      buildEvaluatedProps,
      evaluateAllProps,
      pickSportsbookLineForGame,
      evaluateGolfTournament,
      evaluateAllMatchups,
      resetCaches
    });
  }

  return Object.freeze({ createEvaluation });
});
