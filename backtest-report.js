/* ═══════════════════════════════════════════════════════════════════════
 * backtest-report.js — Separate Backtests, Soccer RPS, Blend Fitting &
 *                      Per-League Reliability Curves (UMD)
 *
 * Developer Notes:
 * - Pure evaluation module used by the committed report script and Lab UI.
 * - Model-only means the model never sees market prices. Market-informed
 *   blends the model-only probability with the closing no-vig probability.
 * - Positive improvement = market loss minus model loss (model is better).
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./stats-utils.js"), require("./engine-soccer.js"));
  } else {
    root.BacktestReport = factory(root.StatsUtils, root.EngineSoccer);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(SU, ES) {
  "use strict";
  if (!SU) throw new Error("backtest-report.js requires stats-utils.js");

  const DEFAULT_MODEL_WEIGHT = 0.15;
  const DEFAULT_MIN_EDGE_PCT = 2.0;
  const BLEND_GRID = Object.freeze([0, 0.05, 0.1, 0.15, 0.2, 0.25, 0.3, 0.4, 0.5, 0.6]);

  const round = (v, d = 6) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(Number(v).toFixed(d)));

  function normalizePrediction(row) {
    if (!row || typeof row !== "object") return null;
    const y = SU.finite(row.outcome ?? row.homeWon ?? row.y);
    const model = SU.finite(row.modelProb ?? row.modelOnlyProb ?? row.pModel ?? row.modelHomeProb);
    const market = SU.finite(row.marketProb ?? row.marketHomeProb ?? row.pMarket ?? row.closeProb ?? row.nvHome);
    if (y !== 0 && y !== 1) return null;
    if (model === null || model <= 0 || model >= 1) return null;
    return {
      league: String(row.league || "UNKNOWN").toUpperCase(),
      sport: String(row.sport || "").toLowerCase(),
      ts: SU.finite(row.ts ?? row.startTimestamp ?? row.dateMs ?? row.kickoffAt) ?? 0,
      outcome: y,
      modelProb: SU.clampProb(model),
      marketProb: market !== null && market > 0 && market < 1 ? SU.clampProb(market) : null
    };
  }

  function summarizePredictions(preds, outcomes) {
    const p = (Array.isArray(preds) ? preds : []).map(SU.finite);
    const y = (Array.isArray(outcomes) ? outcomes : []).map(SU.finite);
    const pairs = [];
    for (let i = 0; i < Math.min(p.length, y.length); i++) {
      if (p[i] !== null && p[i] > 0 && p[i] < 1 && (y[i] === 0 || y[i] === 1)) pairs.push([SU.clampProb(p[i]), y[i]]);
    }
    if (!pairs.length) return { n: 0, brier: null, logLoss: null, ece: null };
    const ps = pairs.map(x => x[0]), ys = pairs.map(x => x[1]);
    return {
      n: pairs.length,
      brier: round(ps.reduce((s, pr, i) => s + SU.brier(ys[i], pr), 0) / ps.length),
      logLoss: round(ps.reduce((s, pr, i) => s + SU.logLoss(ys[i], pr), 0) / ps.length),
      ece: SU.ece(ps, ys, 5)
    };
  }

  function pairAgainstMarket(modelPreds, marketPreds, outcomes) {
    const m = (Array.isArray(modelPreds) ? modelPreds : []).map(SU.finite);
    const k = (Array.isArray(marketPreds) ? marketPreds : []).map(SU.finite);
    const y = (Array.isArray(outcomes) ? outcomes : []).map(SU.finite);
    const brierDiffs = [], logLossDiffs = [];
    const n = Math.min(m.length, k.length, y.length);
    for (let i = 0; i < n; i++) {
      if (m[i] === null || k[i] === null || m[i] <= 0 || m[i] >= 1 || k[i] <= 0 || k[i] >= 1) continue;
      if (y[i] !== 0 && y[i] !== 1) continue;
      brierDiffs.push(SU.brier(y[i], k[i]) - SU.brier(y[i], m[i]));
      logLossDiffs.push(SU.logLoss(y[i], k[i]) - SU.logLoss(y[i], m[i]));
    }
    const brier = SU.pairedDiffCi(brierDiffs);
    const ll = SU.pairedDiffCi(logLossDiffs);
    return {
      n: brierDiffs.length,
      brierImprovement: brier,
      logLossImprovement: ll,
      brierEvidencePositive: brier.low !== null && brier.low > 0,
      logLossEvidencePositive: ll.low !== null && ll.low > 0
    };
  }

  /**
   * Compare model-only and market-informed predictions against closing odds.
   * `rows` needs outcome, modelProb (no market input) and marketProb (closing).
   */
  function evaluateSeparateBacktests(rows, opts = {}) {
    const weight = SU.clamp(SU.finite(opts.weight) ?? DEFAULT_MODEL_WEIGHT, 0, 1);
    const clean = (Array.isArray(rows) ? rows : []).map(normalizePrediction).filter(Boolean);
    const paired = clean.filter(r => r.marketProb !== null);
    const outcomes = paired.map(r => r.outcome);
    const modelOnlyPreds = paired.map(r => r.modelProb);
    const marketPreds = paired.map(r => r.marketProb);
    const informedPreds = paired.map(r => SU.blendLogit(r.marketProb, r.modelProb, weight));
    const modelOnly = summarizePredictions(modelOnlyPreds, outcomes);
    const marketOnly = summarizePredictions(marketPreds, outcomes);
    const marketInformed = summarizePredictions(informedPreds, outcomes);
    const decomposition = {
      modelOnly: murphyDecomposition(modelOnlyPreds, outcomes, { bins: 10 }),
      marketInformed: murphyDecomposition(informedPreds, outcomes, { bins: 10 }),
      marketOnly: murphyDecomposition(marketPreds, outcomes, { bins: 10 })
    };
    const calibration = {
      bins: 5,
      modelOnly: reliabilityCurve(modelOnlyPreds, outcomes, { bins: 5 }),
      marketInformed: reliabilityCurve(informedPreds, outcomes, { bins: 5 }),
      marketOnly: reliabilityCurve(marketPreds, outcomes, { bins: 5 })
    };
    const modelOnlyVsMarket = pairAgainstMarket(modelOnlyPreds, marketPreds, outcomes);
    const informedVsMarket = pairAgainstMarket(informedPreds, marketPreds, outcomes);
    const informedVsModelOnly = pairAgainstMarket(informedPreds, modelOnlyPreds, outcomes);
    const powerGate = pairsPowerGate(modelOnlyVsMarket.brierImprovement, paired.length, opts.targetBrierEffect ?? 0.005);
    return {
      n: clean.length,
      pairedN: paired.length,
      blendWeight: weight,
      decomposition,
      modelOnly: { ...modelOnly, inputs: "no-market-input" },
      marketInformed: { ...marketInformed, inputs: `model blended with closing no-vig at weight ${weight}` },
      marketOnly: { ...marketOnly, inputs: "closing no-vig market baseline" },
      modelOnlyVsMarket,
      informedVsMarket,
      informedVsModelOnly,
      headToHead: {
        brierImprovementModelOnly: modelOnlyVsMarket.brierImprovement,
        brierImprovementMarketInformed: informedVsMarket.brierImprovement,
        logLossImprovementModelOnly: modelOnlyVsMarket.logLossImprovement,
        logLossImprovementMarketInformed: informedVsMarket.logLossImprovement,
        headline: "Brier and CLV are less noisy than ROI"
      },
      powerGate,
      calibration
    };
  }

  function pairsPowerGate(ci, n, targetEffect = 0.005) {
    const sd = ci && ci.n > 1 && ci.se !== null ? ci.se * Math.sqrt(ci.n) : null;
    return SU.powerGate({ n, sd, targetEffect, minN: 30 });
  }

  /**
   * Fit a per-league model weight by minimising log loss on the chronological
   * training split only, then score that fixed weight once on the untouched
   * chronological holdout. Never auto-applies weights.
   */
  function fitLeagueBlendWeights(rows, opts = {}) {
    const grid = Array.isArray(opts.grid) && opts.grid.length ? opts.grid.map(Number).filter(v => v >= 0 && v <= 1) : BLEND_GRID;
    const trainFraction = SU.clamp(SU.finite(opts.trainFraction) ?? 0.7, 0.3, 0.9);
    const minTrain = Math.max(5, Math.floor(SU.finite(opts.minTrain) ?? 20));
    const minHoldout = Math.max(2, Math.floor(SU.finite(opts.minHoldout) ?? 30));
    const clean = (Array.isArray(rows) ? rows : []).map((r, idx) => {
      const n = normalizePrediction(r);
      return n && n.marketProb !== null ? { ...n, idx } : null;
    }).filter(Boolean).filter(r => r.marketProb !== null);
    clean.sort((a, b) => (a.ts - b.ts) || (a.idx - b.idx));
    const groups = new Map();
    for (const r of clean) {
      if (!groups.has(r.league)) groups.set(r.league, []);
      groups.get(r.league).push(r);
    }
    const avgLoss = (list, w) => {
      if (!list.length) return null;
      let sum = 0;
      for (const r of list) sum += SU.logLoss(r.outcome, SU.blendLogit(r.marketProb, r.modelProb, w));
      return sum / list.length;
    };
    const byLeague = {};
    for (const [league, list] of groups.entries()) {
      const cut = Math.max(1, Math.min(list.length - 1, Math.floor(list.length * trainFraction)));
      const train = list.slice(0, cut), holdout = list.slice(cut);
      const eligible = train.length >= minTrain && holdout.length >= minHoldout;
      let fittedWeight = null;
      const trainLosses = {};
      const holdoutLosses = {};
      if (eligible) {
        let bestTrain = null;
        for (const w of grid) {
          const loss = avgLoss(train, w);
          trainLosses[String(w)] = round(loss);
          // Ties prefer the smaller model weight (more market anchor).
          if (bestTrain === null || loss < bestTrain.loss - 1e-9) bestTrain = { weight: w, loss };
        }
        fittedWeight = bestTrain ? bestTrain.weight : null;
        for (const w of grid) holdoutLosses[String(w)] = round(avgLoss(holdout, w));
      }
      const holdoutSelected = fittedWeight !== null ? avgLoss(holdout, fittedWeight) : null;
      const marketOnly = eligible ? avgLoss(holdout, 0) : null;
      const modelOnlyW = eligible && grid.includes(1) ? avgLoss(holdout, 1) : null;
      const trainMarketOnly = eligible ? avgLoss(train, 0) : null;
      const improves = Boolean(eligible && holdoutSelected !== null && marketOnly !== null && holdoutSelected < marketOnly - 1e-9);
      byLeague[league] = {
        league,
        samples: list.length,
        trainSamples: train.length,
        holdoutSamples: holdout.length,
        minTrain,
        minHoldout,
        reliable: eligible,
        fittedWeight,
        fittedOn: "train-only-log-loss",
        trainLogLoss: fittedWeight !== null ? round(avgLoss(train, fittedWeight)) : null,
        marketOnlyTrainLogLoss: trainMarketOnly === null ? null : round(trainMarketOnly),
        holdoutLogLoss: holdoutSelected === null ? null : round(holdoutSelected),
        marketOnlyHoldoutLogLoss: marketOnly === null ? null : round(marketOnly),
        modelOnlyHoldoutLogLoss: modelOnlyW === null ? null : round(modelOnlyW),
        improvesOverMarketOnly: improves,
        recommendedWeight: improves ? fittedWeight : 0,
        gridTrainLosses: trainLosses,
        gridHoldoutLosses: holdoutLosses,
        gridLosses: holdoutLosses,
        note: eligible
          ? "Weight chosen on train log loss; holdout scored once with that fixed weight."
          : `Needs at least ${minTrain} train and ${minHoldout} holdout games (has ${train.length}/${holdout.length}).`
      };
    }
    return {
      method: "chronological-70-30-train-fit-holdout-eval",
      defaultWeight: DEFAULT_MODEL_WEIGHT,
      appliedAutomatically: false,
      minTrain,
      minHoldout,
      grid,
      byLeague
    };
  }

  function oddsImplied(value) {
    const n = SU.finite(value);
    if (n === null || n === 0) return null;
    return n > 0 ? 100 / (n + 100) : Math.abs(n) / (Math.abs(n) + 100);
  }
  // Three-way Shin de-vig, ordered [home, draw, away]. Returns null on bad prices.
  function shinThreeWay(oddsArr) {
    if (!Array.isArray(oddsArr) || oddsArr.length !== 3) return null;
    const imp = oddsArr.map(oddsImplied);
    if (imp.some(v => v === null || !(v > 0) || !(v < 1))) return null;
    const sumImp = imp.reduce((a, b) => a + b, 0);
    if (!(sumImp > 0.5 && sumImp < 1.5)) return null;
    if (sumImp <= 1.0001) return imp.map(p => p / sumImp);
    let lo = 0, hi = 0.95;
    const f = (z) => imp.reduce((s, p) => s + (Math.sqrt(Math.max(1e-12, z * z + 4 * (1 - z) * (p * p / sumImp))) - z) / (2 * (1 - z)), 0) - 1;
    for (let i = 0; i < 32; i++) { const mid = 0.5 * (lo + hi); if (f(mid) > 0) lo = mid; else hi = mid; }
    const z = 0.5 * (lo + hi);
    const raw = imp.map(p => Math.max(1e-6, (Math.sqrt(Math.max(1e-12, z * z + 4 * (1 - z) * (p * p / sumImp))) - z) / (2 * (1 - z))));
    const tot = raw.reduce((a, b) => a + b, 0);
    return raw.map(p => p / tot);
  }

  /**
   * Walk-forward three-way Dixon-Coles backtest scored with ranked
   * probability score (RPS). Uses only prior completed games in the same
   * league to estimate team scoring rates and home advantage. When closing
   * three-way prices are present, the output also benchmarks the model against
   * the Shin de-vigged closing market and scores a market-anchored blend.
   */
  function runSoccerThreeWayBacktest(games, opts = {}) {
    if (!ES || typeof ES.dcProbabilities !== "function") throw new Error("engine-soccer.js is required for soccer RPS backtest");
    const rho = SU.finite(opts.rho) ?? -0.11;
    const minTeamGames = Math.max(0, Math.floor(SU.finite(opts.minTeamGames) ?? 0));
    const marketBlendWeight = SU.clamp(SU.finite(opts.marketBlendWeight) ?? 0.15, 0, 1);
    const BASE_GOALS = 1.35, SHRINK_GAMES = 4;
    const list = (Array.isArray(games) ? games : []).map((g, idx) => {
      const close = g && g.close && typeof g.close === "object" ? g.close : null;
      const closeH = SU.finite(g && (g.closeHomeOdds ?? g.closeHomeMl ?? (close && close.homeMl)));
      const closeA = SU.finite(g && (g.closeAwayOdds ?? g.closeAwayMl ?? (close && close.awayMl)));
      const closeD = SU.finite(g && (g.closeDrawOdds ?? g.closeDrawMl ?? g.drawOdds ?? g.drawMl ?? (close && close.drawMl)));
      return {
        g, idx,
        ts: SU.finite(g && (g.dateMs ?? g.startTimestamp ?? g.ts)),
        hs: SU.finite(g && g.homeScore), as: SU.finite(g && g.awayScore),
        sport: String(g && g.sport || "").toLowerCase(),
        league: String(g && g.league || "UNKNOWN").toUpperCase(),
        home: String(g && (g.homeTeam || g.homeFull || g.home || "")).trim().toLowerCase(),
        away: String(g && (g.awayTeam || g.awayFull || g.away || "")).trim().toLowerCase(),
        marketProbs: shinThreeWay([closeH, closeD, closeA])
      };
    }).filter(x => x.g && x.sport === "soccer" && x.ts !== null && x.hs !== null && x.as !== null && x.home && x.away && x.home !== x.away);
    list.sort((a, b) => (a.ts - b.ts) || (a.idx - b.idx));
    const leagues = new Map();
    const teams = new Map();
    const rpsValues = [], baseRpsValues = [], diffs = [];
    const marketRpsValues = [], blendedRpsValues = [], marketDiffs = [], blendedDiffs = [];
    const byLeagueMap = new Map();
    let skipped = 0;
    for (const item of list) {
      const { league, home, away, hs, as } = item;
      let lg = leagues.get(league);
      if (!lg) { lg = { matches: 0, homeGoals: 0, awayGoals: 0, homeWins: 0, draws: 0, awayWins: 0 }; leagues.set(league, lg); }
      const hKey = `${league}|${home}`, aKey = `${league}|${away}`;
      const hRec = teams.get(hKey) || { n: 0, homeN: 0, gf: 0, ga: 0 };
      const aRec = teams.get(aKey) || { n: 0, homeN: 0, gf: 0, ga: 0 };
      const outcomeIdx = hs > as ? 0 : (hs === as ? 1 : 2);
      if (lg.matches >= 1 && hRec.n >= minTeamGames && aRec.n >= minTeamGames) {
        // Bayesian shrinkage toward league-average scoring keeps early-season teams usable.
        const avgPerTeam = ((lg.homeGoals + lg.awayGoals) + 10 * BASE_GOALS) / (2 * (lg.matches + 5));
        const homeAdv = ((lg.homeGoals + 5 * 1.5) / (lg.matches + 5)) / Math.max(0.1, avgPerTeam);
        const rate = (rec, side) => {
          const goals = side === "for" ? rec.gf : rec.ga;
          return (goals + SHRINK_GAMES * BASE_GOALS) / Math.max(1, rec.n + SHRINK_GAMES);
        };
        const hAtt = rate(hRec, "for") / BASE_GOALS, hDef = rate(hRec, "against") / BASE_GOALS;
        const aAtt = rate(aRec, "for") / BASE_GOALS, aDef = rate(aRec, "against") / BASE_GOALS;
        const lamH = SU.clamp(avgPerTeam * homeAdv * hAtt * aDef, 0.15, 4.5);
        const lamA = SU.clamp(avgPerTeam * aAtt * hDef, 0.15, 4.5);
        const probs = ES.dcProbabilities(lamH, lamA, rho, { maxGoals: 9 });
        const p = [probs.pWinHome, probs.pDraw, probs.pWinAway];
        // Smoothed league base rates as a no-model baseline.
        const total = lg.matches + 3;
        const baseP = [(lg.homeWins + 1) / total, (lg.draws + 1) / total, (lg.awayWins + 1) / total];
        const rps = SU.rps3(p, outcomeIdx);
        const baseRps = SU.rps3(baseP, outcomeIdx);
        const marketP = item.marketProbs;
        let blendP = null;
        if (marketP) {
          const w = marketBlendWeight;
          blendP = marketP.map((mp, i) => (1 - w) * mp + w * p[i]);
          const bs = blendP.reduce((s, v) => s + v, 0);
          if (bs > 0) blendP = blendP.map(v => v / bs);
        }
        const marketRps = marketP ? SU.rps3(marketP, outcomeIdx) : null;
        const blendedRps = blendP ? SU.rps3(blendP, outcomeIdx) : null;
        if (marketRps !== null && rps !== null) marketDiffs.push(marketRps - rps);
        if (blendedRps !== null && marketRps !== null) blendedDiffs.push(marketRps - blendedRps);
        if (marketRps !== null) marketRpsValues.push(marketRps);
        if (blendedRps !== null) blendedRpsValues.push(blendedRps);
        if (rps !== null && baseRps !== null) {
          rpsValues.push(rps); baseRpsValues.push(baseRps); diffs.push(baseRps - rps);
          if (!byLeagueMap.has(league)) byLeagueMap.set(league, { league, games: 0, rpsSum: 0, baseRpsSum: 0 });
          const acc = byLeagueMap.get(league);
          acc.games++; acc.rpsSum += rps; acc.baseRpsSum += baseRps;
        }
      } else {
        skipped++;
      }
      lg.matches++;
      lg.homeGoals += hs; lg.awayGoals += as;
      if (hs > as) lg.homeWins++; else if (hs === as) lg.draws++; else lg.awayWins++;
      const hNext = teams.get(hKey) || { n: 0, homeN: 0, gf: 0, ga: 0 };
      hNext.n++; hNext.homeN++; hNext.gf += hs; hNext.ga += as; teams.set(hKey, hNext);
      const aNext = teams.get(aKey) || { n: 0, homeN: 0, gf: 0, ga: 0 };
      aNext.n++; aNext.gf += as; aNext.ga += hs; teams.set(aKey, aNext);
    }
    const n = rpsValues.length;
    const meanRps = n ? rpsValues.reduce((s, v) => s + v, 0) / n : null;
    const baselineMeanRps = n ? baseRpsValues.reduce((s, v) => s + v, 0) / n : null;
    const meanOf = (arr) => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null;
    const marketMeanRps = meanOf(marketRpsValues);
    const blendedMeanRps = meanOf(blendedRpsValues);
    const marketDiffCi = SU.pairedDiffCi(marketDiffs);
    const blendedDiffCi = SU.pairedDiffCi(blendedDiffs);
    const ci = SU.meanCi95(rpsValues);
    const diffCi = SU.pairedDiffCi(diffs);
    const byLeague = Array.from(byLeagueMap.values()).map(x => ({
      league: x.league, games: x.games,
      meanRps: round(x.rpsSum / x.games), baselineMeanRps: round(x.baseRpsSum / x.games),
      rpsSkill: round(x.baseRpsSum / x.games - x.rpsSum / x.games)
    })).sort((a, b) => b.games - a.games);
    return {
      method: "walk-forward-dixon-coles-three-way-rps",
      inputGames: list.length,
      games: n,
      skippedNoHistory: skipped,
      rho,
      meanRps: round(meanRps),
      baselineMeanRps: round(baselineMeanRps),
      rpsSkillVsBaseline: meanRps !== null && baselineMeanRps !== null ? round(baselineMeanRps - meanRps) : null,
      rpsSkillPct: meanRps !== null && baselineMeanRps > 0 ? round((1 - meanRps / baselineMeanRps) * 100, 2) : null,
      meanRpsCi95: ci.halfWidth === null ? [null, null] : [round(ci.low), round(ci.high)],
      pairedSkillCi: diffCi,
      marketBenchmarkGames: marketRpsValues.length,
      marketMeanRps: round(marketMeanRps),
      marketSkillVsMarket: meanRps !== null && marketMeanRps !== null ? round(marketMeanRps - meanRps) : null,
      marketPairedSkillCi: marketDiffCi,
      marketBlendWeight,
      blendedMeanRps: round(blendedMeanRps),
      blendedSkillVsMarket: blendedMeanRps !== null && marketMeanRps !== null ? round(marketMeanRps - blendedMeanRps) : null,
      blendedSkillVsBaseline: blendedMeanRps !== null && baselineMeanRps !== null ? round(baselineMeanRps - blendedMeanRps) : null,
      blendedPairedSkillCi: blendedDiffCi,
      marketBenchmarkNote: marketRpsValues.length
        ? "Closing three-way prices de-vigged with Shin; blend uses the configured model weight."
        : "No closing three-way (draw) prices in this dataset; baseline stays smoothed league base rates.",
      sampleGate: SU.powerGate({
        n, sd: diffCi.n > 1 && diffCi.se !== null ? diffCi.se * Math.sqrt(diffCi.n) : null,
        targetEffect: SU.finite(opts.targetRpsEffect) ?? 0.01, minN: 30
      }),
      byLeague,
      rpsNote: "RPS is strictly proper for ordered three-way outcomes (home, draw, away); lower is better."
    };
  }

  function reliabilityCurve(predictions, outcomes, opts = {}) {
    const bins = Math.max(2, Math.floor(SU.finite(opts.bins) ?? 5));
    const preds = (Array.isArray(predictions) ? predictions : []).map(SU.finite);
    const ys = (Array.isArray(outcomes) ? outcomes : []).map(SU.finite);
    const acc = Array.from({ length: bins }, (_, i) => ({ index: i, low: i / bins, high: (i + 1) / bins, n: 0, predSum: 0, wins: 0 }));
    for (let i = 0; i < Math.min(preds.length, ys.length); i++) {
      if (preds[i] === null || preds[i] <= 0 || preds[i] >= 1 || (ys[i] !== 0 && ys[i] !== 1)) continue;
      const idx = Math.min(bins - 1, Math.floor(SU.clampProb(preds[i]) * bins));
      acc[idx].n++; acc[idx].predSum += SU.clampProb(preds[i]); acc[idx].wins += ys[i] === 1 ? 1 : 0;
    }
    const outBins = acc.map(b => {
      if (!b.n) return { bin: `${Math.round(b.low * 100)}-${Math.round(b.high * 100)}%`, low: b.low, high: b.high, n: 0, predicted: null, observed: null, ciLow: null, ciHigh: null };
      const w = SU.wilsonInterval(b.wins, b.n);
      return {
        bin: `${Math.round(b.low * 100)}-${Math.round(b.high * 100)}%`,
        low: b.low, high: b.high, n: b.n,
        predicted: round(b.predSum / b.n, 4),
        observed: round(b.wins / b.n, 4),
        ciLow: round(w.low, 4), ciHigh: round(w.high, 4)
      };
    });
    const valid = outBins.filter(b => b.n > 0);
    const n = valid.reduce((s, b) => s + b.n, 0);
    const ece = n ? valid.reduce((s, b) => s + (b.n / n) * Math.abs(b.observed - b.predicted), 0) : null;
    return { n, bins: outBins, ece: round(ece, 4) };
  }

  function murphyDecomposition(preds, outcomes, opts = {}) {
    const p = (Array.isArray(preds) ? preds : []).map(SU.finite);
    const y = (Array.isArray(outcomes) ? outcomes : []).map(SU.finite);
    const bins = Math.max(5, Math.min(20, Math.floor(SU.finite(opts.bins) ?? 10)));
    const pairs = [];
    for (let i = 0; i < Math.min(p.length, y.length); i++) {
      if (p[i] !== null && p[i] > 0 && p[i] < 1 && (y[i] === 0 || y[i] === 1)) pairs.push([SU.clampProb(p[i]), y[i]]);
    }
    const n = pairs.length;
    if (!n) return { n: 0, bins, brier: null, reliability: null, resolution: null, uncertainty: null, check: null, identityGap: null };
    const brier = pairs.reduce((s, [pr, o]) => s + SU.brier(o, pr), 0) / n;
    const oBar = pairs.reduce((s, [, o]) => s + o, 0) / n;
    const uncertainty = oBar * (1 - oBar);
    const acc = Array.from({ length: bins }, (_, idx) => ({ idx, n: 0, pSum: 0, oSum: 0 }));
    for (const [pr, o] of pairs) {
      const idx = Math.min(bins - 1, Math.max(0, Math.floor(pr * bins)));
      const b = acc[idx];
      b.n++; b.pSum += pr; b.oSum += o;
    }
    let reliability = 0, resolution = 0;
    for (const b of acc) {
      if (!b.n) continue;
      const pMean = b.pSum / b.n, oMean = b.oSum / b.n;
      reliability += (b.n / n) * Math.pow(pMean - oMean, 2);
      resolution += (b.n / n) * Math.pow(oMean - oBar, 2);
    }
    const check = reliability - resolution + uncertainty;
    return {
      n, bins,
      brier: round(brier, 6), reliability: round(reliability, 6), resolution: round(resolution, 6),
      uncertainty: round(uncertainty, 6), check: round(check, 6),
      identityGap: round(brier - check, 6),
      baseRate: round(oBar, 6),
      note: "Murphy decomposition on fixed bins. identityGap is within-bin outcome variance."
    };
  }

  function perLeagueReliability(rows, opts = {}) {
    const minGames = Math.max(1, Math.floor(SU.finite(opts.minGames) ?? 30));
    const bins = Math.max(2, Math.floor(SU.finite(opts.bins) ?? 5));
    const targetBrierEffect = SU.finite(opts.targetBrierEffect) ?? 0.01;
    const clean = (Array.isArray(rows) ? rows : []).map(r => {
      if (!r || typeof r !== "object") return null;
      const pred = SU.finite(r.pred ?? r.modelProb ?? r.modelProbHome ?? r.p);
      const y = SU.finite(r.outcome ?? r.homeWon ?? r.y);
      if (pred === null || pred <= 0 || pred >= 1 || (y !== 0 && y !== 1)) return null;
      return { league: String(r.league || "UNKNOWN").toUpperCase(), sport: String(r.sport || "").toLowerCase(), pred: SU.clampProb(pred), outcome: y };
    }).filter(Boolean);
    const groups = new Map();
    for (const r of clean) {
      if (!groups.has(r.league)) groups.set(r.league, []);
      groups.get(r.league).push(r);
    }
    const leagues = Array.from(groups.entries()).map(([league, list]) => {
      const curve = reliabilityCurve(list.map(r => r.pred), list.map(r => r.outcome), { bins });
      const brierSd = Math.sqrt(Math.max(1e-12, list.reduce((s, r) => s + SU.brier(r.outcome, r.pred), 0) / Math.max(1, list.length)));
      const power = SU.powerGate({
        n: list.length, sd: brierSd, targetEffect: targetBrierEffect, minN: Math.max(minGames, 30)
      });
      const sampleOk = list.length >= minGames && curve.n >= minGames;
      const reliable = Boolean(sampleOk && power.passed);
      return {
        league, sport: list[0]?.sport || "", n: list.length, ece: curve.ece, bins: curve.bins,
        reliable, powerGate: power, sampleOk, targetBrierEffect,
        label: reliable ? "OK" : "THIN"
      };
    }).sort((a, b) => b.n - a.n);
    return {
      generatedBy: "perLeagueReliability", bins, minGames, targetBrierEffect,
      labelRule: "OK requires n >= minGames and 80% power for the target Brier effect; otherwise THIN.",
      leagues
    };
  }

  return Object.freeze({
    DEFAULT_MODEL_WEIGHT, DEFAULT_MIN_EDGE_PCT, BLEND_GRID,
    normalizePrediction, summarizePredictions, pairAgainstMarket, evaluateSeparateBacktests,
    fitLeagueBlendWeights, runSoccerThreeWayBacktest, reliabilityCurve, murphyDecomposition, perLeagueReliability
  });
});
