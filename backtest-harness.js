(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./quant-engine.js"));
  } else {
    root.BacktestHarness = factory(root.QuantEngine);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function (QE) {
  "use strict";

  function toDecimal(american) {
    const a = Number(american);
    if (!Number.isFinite(a) || a === 0) return NaN;
    return a > 0 ? 1 + a / 100 : 1 + 100 / Math.abs(a);
  }
  function toImpliedProb(american) {
    const a = Number(american);
    if (!Number.isFinite(a) || a === 0) return 0.5;
    return a > 0 ? 100 / (a + 100) : Math.abs(a) / (Math.abs(a) + 100);
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  function brierScore(preds, outcomes) {
    if (!preds.length) return null;
    let sum = 0;
    for (let i = 0; i < preds.length; i++) {
      const d = preds[i] - outcomes[i];
      sum += d * d;
    }
    return sum / preds.length;
  }

  function logLoss(preds, outcomes) {
    if (!preds.length) return null;
    let sum = 0;
    for (let i = 0; i < preds.length; i++) {
      const p = clamp(preds[i], 1e-6, 1 - 1e-6);
      const y = outcomes[i];
      sum -= y * Math.log(p) + (1 - y) * Math.log(1 - p);
    }
    return sum / preds.length;
  }

  function expectedCalibrationError(preds, outcomes, numBins = 5) {
    if (!preds.length) return null;
    const bins = Array.from({ length: numBins }, () => ({ count: 0, predSum: 0, outSum: 0 }));
    for (let i = 0; i < preds.length; i++) {
      const p = clamp(preds[i], 0, 1);
      const idx = Math.min(numBins - 1, Math.floor(p * numBins));
      bins[idx].count++;
      bins[idx].predSum += p;
      bins[idx].outSum += outcomes[i];
    }
    let ece = 0;
    for (const b of bins) {
      if (b.count > 0) {
        ece += (b.count / preds.length) * Math.abs(b.predSum / b.count - b.outSum / b.count);
      }
    }
    return ece;
  }

  /**
   * Walk-forward matchup & closing-line backtest.
   * Each entry in `historicalGames` has:
   *   { id, sport, league, homeTeam, awayTeam, homeScore, awayScore,
   *     openHomeOdds, openAwayOdds, closeHomeOdds, closeAwayOdds, dateMs }
   */
  function runMatchupBacktest(historicalGames, opts = {}) {
    const evThreshold = Number.isFinite(opts.evThreshold) ? opts.evThreshold : 0.015;
    const sorted = [...(historicalGames || [])].sort((a, b) => Number(a.dateMs ?? a.startTimestamp ?? 0) - Number(b.dateMs ?? b.startTimestamp ?? 0));
    if (!sorted.length) {
      return {
        count: 0, brier: null, logLoss: null, marketBrier: null, marketLogLoss: null, ece: null, marketEce: null, bets: 0, roi: 0, avgClv: 0, bssPct: null,
        evaluationScope: "walk-forward-chronological",
        clvSource: "ESPN closing odds proxy (not sharp-book CLV)",
        sharpClvAvailable: false,
        marketBaseline: { brier: null, logLoss: null, ece: null, games: 0, note: "De-vigged ESPN closing odds; no in-sample fit" },
        sampleGate: { minGames: 200, minBets: 30, games: 0, bets: 0, passed: false },
        warnings: ["No completed games with valid open and close odds."]
      };
    }

    const state = {
      scores: [],
      props: [],
      standings: [], // DEVELOPER: current standings are future information
      selectedBook: "pinnacle",
      bankroll: 1000,
      kellyMult: 0.25,
      pregameSnapshots: {}
    };

    if (QE && typeof QE.configure === "function") {
      QE.configure({ getState: () => state });
    }
    if (QE && typeof QE.resetEngine === "function") QE.resetEngine();

    const modelPreds = [];
    const marketPreds = [];
    const outcomes = [];
    const pairedModelPreds = [];
    const pairedOutcomes = [];
    let skippedClose = 0;
    let bets = 0;
    let clvBets = 0;
    let totalStaked = 0;
    let totalProfit = 0;
    let clvSum = 0;

    for (let i = 0; i < sorted.length; i++) {
      const g = sorted[i];
      const gDateMs = Number(g.dateMs ?? g.startTimestamp);
      if (!Number.isFinite(gDateMs) || !Number.isFinite(Number(g.homeScore)) || !Number.isFinite(Number(g.awayScore)) || Number(g.homeScore) === Number(g.awayScore) || ["soccer", "golf", "racing"].includes(g.sport) || !Number.isFinite(toDecimal(g.openHomeOdds)) || !Number.isFinite(toDecimal(g.openAwayOdds))) continue;
      const homeWon = Number(g.homeScore) > Number(g.awayScore) ? 1 : 0;

      // Build prior history strictly from concluded games BEFORE gDateMs (walk-forward)
      const priorGames = sorted.slice(0, i).filter(pg => {
        const pgAvail = Number(pg.availableAt ?? pg.endTimestamp ?? (Number(pg.dateMs ?? pg.startTimestamp ?? 0) + 86400000));
        return Number.isFinite(pgAvail) && pgAvail < gDateMs;
      }).map(pg => ({
        ...pg,
        sport: pg.sport || "basketball",
        league: pg.league || "nba",
        home: pg.homeTeam,
        away: pg.awayTeam,
        startTimestamp: pg.dateMs || 0,
        completed: true,
        status: "STATUS_FINAL",
        isFinal: true
      }));
      state.scores = priorGames;

      const openNV = QE.noVigTwoWay(g.openHomeOdds, g.openAwayOdds);
      const closeNV = QE.noVigTwoWay(g.closeHomeOdds, g.closeAwayOdds);
      const baseProbHome = Array.isArray(openNV) && Number.isFinite(openNV[0]) ? openNV[0] : 0.5;

      if (QE && typeof QE.prepareEngine === "function") {
        QE.prepareEngine({ scores: priorGames, props: [], recalibrate: false, reset: true });
      } else if (QE && typeof QE.buildTeamAndPropFeatureStore === "function") {
        QE.buildTeamAndPropFeatureStore(priorGames, [], state.standings);
      }

      const sim = QE.runEnsembleSimulationForMatchup({
        awayName: g.awayTeam,
        homeName: g.homeTeam,
        sportCat: g.sport || "basketball",
        leagueCode: g.league || "nba",
        baseProbHome,
        spreadNum: g.spreadNum ?? null,
        gameObj: {
          id: g.id,
          startTimestamp: g.dateMs || 0,
          homeOdds: g.openHomeOdds,
          awayOdds: g.openAwayOdds
        }
      });

      const pModel = clamp(sim && Number.isFinite(sim.probHome) ? sim.probHome : baseProbHome, 0.01, 0.99);
      const hasValidClose = Number.isFinite(toDecimal(g.closeHomeOdds)) && Number.isFinite(toDecimal(g.closeAwayOdds));
      const pClose = hasValidClose ? clamp(Array.isArray(closeNV) && Number.isFinite(closeNV[0]) ? closeNV[0] : baseProbHome, 0.01, 0.99) : null;

      modelPreds.push(pModel);
      outcomes.push(homeWon);
      if (hasValidClose) {
        marketPreds.push(pClose);
        pairedModelPreds.push(pModel);
        pairedOutcomes.push(homeWon);
      } else {
        skippedClose++;
      }

      // Evaluate bet at opening line vs closing no-vig fair prob (CLV)
      const openHomeOdds = g.openHomeOdds;
      const openAwayOdds = g.openAwayOdds;
      const evHome = QE.expectedValue(pModel, openHomeOdds);
      const evAway = QE.expectedValue(1 - pModel, openAwayOdds);

      const openNoVigHome = Array.isArray(openNV) && Number.isFinite(openNV[0]) ? openNV[0] : toImpliedProb(openHomeOdds);
      if (evHome >= evThreshold && evHome >= evAway) {
        bets++;
        const dec = toDecimal(openHomeOdds);
        totalStaked += 1;
        totalProfit += homeWon ? dec - 1 : -1;
        if (hasValidClose) { clvBets++; clvSum += pClose - openNoVigHome; }
      } else if (evAway >= evThreshold) {
        bets++;
        const dec = toDecimal(openAwayOdds);
        totalStaked += 1;
        totalProfit += !homeWon ? dec - 1 : -1;
        if (hasValidClose) { clvBets++; clvSum += (1 - pClose) - (1 - openNoVigHome); }
      }
    }

    const n = outcomes.length;
    const brier = brierScore(modelPreds, outcomes);
    const marketBrier = brierScore(marketPreds, pairedOutcomes);
    const logLossVal = logLoss(modelPreds, outcomes);
    const marketLogLoss = logLoss(marketPreds, pairedOutcomes);
    const ece = expectedCalibrationError(modelPreds, outcomes, 5);
    const marketEce = expectedCalibrationError(marketPreds, pairedOutcomes, 5);
    const pairedBrier = brierScore(pairedModelPreds, pairedOutcomes);
    const minGames = Number.isFinite(Number(opts.minGamesGate)) ? Number(opts.minGamesGate) : 200;
    const minBets = Number.isFinite(Number(opts.minBetsGate)) ? Number(opts.minBetsGate) : 30;
    const warnings = [];
    if (n < minGames) warnings.push(`Sample ${n} games is below the ${minGames}-game evaluation gate.`);
    if (bets < minBets) warnings.push(`Sample ${bets} bets is below the ${minBets}-bet evaluation gate.`);
    if (skippedClose > 0) warnings.push(`${skippedClose} game(s) lack valid close odds and are excluded from the market baseline and CLV.`);
    return {
      count: n,
      brier,
      marketBrier,
      logLoss: logLossVal,
      marketLogLoss,
      ece,
      marketEce,
      bets,
      clvGames: clvBets,
      roi: totalStaked > 0 ? totalProfit / totalStaked : 0,
      avgClv: clvBets > 0 ? clvSum / clvBets : 0,
      bssPct: (pairedBrier !== null && marketBrier > 0) ? Number(((1 - pairedBrier / marketBrier) * 100).toFixed(1)) : null,
      evaluationScope: "walk-forward-chronological",
      lookaheadGuard: "prior games require availableAt/endTimestamp before kickoff",
      clvSource: "ESPN closing odds proxy (not sharp-book CLV)",
      sharpClvAvailable: false,
      marketBaseline: { brier: marketBrier, logLoss: marketLogLoss, ece: marketEce, games: marketPreds.length, note: "De-vigged ESPN closing odds; no in-sample fit" },
      sampleGate: { minGames, minBets, games: n, bets, passed: n >= minGames && bets >= minBets },
      warnings
    };
  }

  /**
   * Walk-forward player prop calibration backtest comparing Empirical Bayes
   * variance shrinkage vs. raw unshrunk empirical standard deviation.
   * Each entry in `historicalProps`:
   *   { player, sport, stat, line, actual, history: number[] }
   */
  function runPropBacktest(historicalProps, opts = {}) {
    const cv = Number.isFinite(opts.cv) ? opts.cv : 0.22;
    const predsEB = [];
    const predsRaw = [];
    const outcomes = [];

    for (const p of historicalProps || []) {
      if (!Number.isFinite(p.actual) || !Number.isFinite(p.line) || p.actual === p.line) continue;
      const hist = (p.history || []).filter(Number.isFinite);
      if (hist.length < 2) continue;

      const mean = hist.reduce((s, x) => s + x, 0) / hist.length;
      const variance = hist.reduce((s, x) => s + (x - mean) * (x - mean), 0) / Math.max(1, hist.length - 1);
      const empSd = Math.max(0.25, Math.sqrt(variance));
      const priorSd = Math.max(0.35, Math.abs(p.line) * cv);
      const nEff = hist.length;
      const wSd = nEff / (nEff + 4);
      const shrunkSd = Math.sqrt(wSd * empSd * empSd + (1 - wSd) * priorSd * priorSd);

      const probEB = QE.computePropOverUnderProb({ line: p.line, projection: mean, sd: shrunkSd, market: p.stat || "points", sport: p.sport || "basketball", distOverride: "NORMAL" });
      const probRaw = QE.computePropOverUnderProb({ line: p.line, projection: mean, sd: empSd, market: p.stat || "points", sport: p.sport || "basketball", distOverride: "NORMAL" });
      const overHit = p.actual > p.line ? 1 : 0;

      predsEB.push(clamp((probEB.overProb ?? probEB.pOver ?? 0.5), 0.01, 0.99));
      predsRaw.push(clamp((probRaw.overProb ?? probRaw.pOver ?? 0.5), 0.01, 0.99));
      outcomes.push(overHit);
    }

    return {
      count: outcomes.length,
      brierEB: brierScore(predsEB, outcomes),
      brierRaw: brierScore(predsRaw, outcomes),
      logLossEB: logLoss(predsEB, outcomes),
      logLossRaw: logLoss(predsRaw, outcomes),
      eceEB: expectedCalibrationError(predsEB, outcomes, 5)
    };
  }

  function formatEspnDateYmd(daysOffset = 0) {
    const d = new Date(Date.now() + daysOffset * 86400000);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}${m}${day}`;
  }

  async function fetchJsonSafe(url, timeoutMs = 6500) {
    if (typeof fetch !== "function") throw new Error("Global fetch unavailable");
    const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const res = await fetch(url, ctrl ? { signal: ctrl.signal } : undefined);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function parseEspnScoreboardGames(json, sportCat, leagueSlug) {
    const events = Array.isArray(json?.events) ? json.events : [];
    const out = [];
    for (const ev of events) {
      const comp = ev?.competitions?.[0];
      if (!comp || !Array.isArray(comp.competitors) || comp.competitors.length < 2) continue;
      const completed = Boolean(comp.status?.type?.completed || ev?.status?.type?.completed);
      if (!completed) continue;
      const homeComp = comp.competitors.find(c => c.homeAway === "home") || comp.competitors[0];
      const awayComp = comp.competitors.find(c => c.homeAway === "away") || comp.competitors[1];
      const homeScore = Number(homeComp?.score?.value ?? homeComp?.score);
      const awayScore = Number(awayComp?.score?.value ?? awayComp?.score);
      if (!Number.isFinite(homeScore) || !Number.isFinite(awayScore)) continue;
      const odds0 = Array.isArray(comp.odds) && comp.odds[0] ? comp.odds[0] : null;
      const closeHomeOdds = Number(odds0?.homeTeamOdds?.moneyLine);
      const closeAwayOdds = Number(odds0?.awayTeamOdds?.moneyLine);
      const openHomeOdds = Number(odds0?.homeTeamOdds?.open?.moneyLine);
      const openAwayOdds = Number(odds0?.awayTeamOdds?.open?.moneyLine);
      out.push({
        id: String(ev.id || `${leagueSlug}_${out.length}`),
        sport: sportCat,
        league: leagueSlug,
        homeTeam: homeComp?.team?.abbreviation || homeComp?.team?.displayName || "",
        homeFull: homeComp?.team?.displayName || homeComp?.team?.shortDisplayName || "",
        awayTeam: awayComp?.team?.abbreviation || awayComp?.team?.displayName || "",
        awayFull: awayComp?.team?.displayName || awayComp?.team?.shortDisplayName || "",
        homeScore,
        awayScore,
        // Do not substitute the closing price for a missing open: that would add
        // CLV = 0 noise to the backtest. Games without an ESPN open are excluded.
        openHomeOdds: Number.isFinite(openHomeOdds) && openHomeOdds !== 0 ? openHomeOdds : undefined,
        openAwayOdds: Number.isFinite(openAwayOdds) && openAwayOdds !== 0 ? openAwayOdds : undefined,
        closeHomeOdds: Number.isFinite(closeHomeOdds) ? closeHomeOdds : undefined,
        closeAwayOdds: Number.isFinite(closeAwayOdds) ? closeAwayOdds : undefined,
        dateMs: Date.parse(ev.date || comp.date || "") || Date.now(),
        startTimestamp: Date.parse(ev.date || comp.date || "") || Date.now(),
        completed: true,
        status: "Final",
        source: "ESPN"
      });
    }
    return out;
  }

  function parseEspnStandingsRows(json) {
    const rows = [];
    const groups = Array.isArray(json?.children) ? json.children : (json?.standings ? [json] : []);
    for (const grp of groups) {
      const entries = grp?.standings?.entries || [];
      for (const e of entries) {
        const stats = {};
        for (const s of (e.stats || [])) {
          if (s?.name) stats[s.name] = Number(s.value);
        }
        const wins = Number.isFinite(stats.wins) ? stats.wins : 0;
        const losses = Number.isFinite(stats.losses) ? stats.losses : 0;
        const games = Math.max(1, Number.isFinite(stats.gamesPlayed) ? stats.gamesPlayed : (wins + losses));
        const pf = Number.isFinite(stats.pointsFor) ? stats.pointsFor / games : (Number.isFinite(stats.avgPointsFor) ? stats.avgPointsFor : 0);
        const pa = Number.isFinite(stats.pointsAgainst) ? stats.pointsAgainst / games : (Number.isFinite(stats.avgPointsAgainst) ? stats.avgPointsAgainst : 0);
        rows.push({
          team: e?.team?.abbreviation || e?.team?.displayName || "",
          teamFull: e?.team?.displayName || "",
          wins,
          losses,
          winPct: Number.isFinite(stats.winPercent) ? stats.winPercent : (wins / games),
          pf,
          pa,
          diff: pf - pa,
          games
        });
      }
    }
    return rows.filter(r => r.team);
  }

  async function fetchEspnBacktestDataset({
    sport = "basketball",
    league = "nba",
    daysBack = 14,
    timeoutMs = 6500,
    season = null,
    athleteIds = []
  } = {}) {
    const startYmd = formatEspnDateYmd(-Math.max(1, Number(daysBack) || 14));
    const endYmd = formatEspnDateYmd(-1);
    const sbUrl = `https://site.api.espn.com/apis/site/v2/sports/${sport}/${league}/scoreboard?dates=${startYmd}-${endYmd}&limit=100`;
    const stSeason = season ? `?season=${encodeURIComponent(season)}` : "";
    const stUrl = `https://site.api.espn.com/apis/v2/sports/${sport}/${league}/standings${stSeason}`;
    const [sbRes, stRes] = await Promise.allSettled([
      fetchJsonSafe(sbUrl, timeoutMs),
      fetchJsonSafe(stUrl, timeoutMs)
    ]);
    const games = sbRes.status === "fulfilled" ? parseEspnScoreboardGames(sbRes.value, sport, league) : [];
    const standings = stRes.status === "fulfilled" ? parseEspnStandingsRows(stRes.value) : [];
    const props = [];
    for (const athId of (athleteIds || []).slice(0, 12)) {
      try {
        const logUrl = `https://sports.core.api.espn.com/v2/sports/${sport}/leagues/${league}/athletes/${athId}/statisticslog`;
        const logJson = await fetchJsonSafe(logUrl, timeoutMs);
        const entries = logJson?.entries || [];
        const vals = [];
        for (const ent of entries) {
          const v = Number(ent?.statistics?.[0]?.value ?? ent?.value);
          if (Number.isFinite(v) && v >= 0) vals.push(v);
        }
        if (vals.length >= 6) {
          const hist = vals.slice(1, 11);
          const mean = hist.reduce((a, b) => a + b, 0) / hist.length;
          props.push({
            player: String(athId),
            sport,
            stat: "points",
            line: Math.round(mean * 2) / 2,
            actual: vals[0],
            history: hist
          });
        }
      } catch (_) {}
    }
    return { games, standings, props, source: "ESPN", fetchedAt: Date.now() };
  }

  function loadEspnDatasetFromFile(filePath) {
    if (typeof require !== "function") throw new Error("File loading requires Node.js");
    const fs = require("fs");
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (err) {
      throw new Error(`Invalid JSON in dataset file (${filePath}): ${err.message}`);
    }
    return {
      games: Array.isArray(raw?.games) ? raw.games : (Array.isArray(raw?.scores) ? raw.scores : []),
      standings: Array.isArray(raw?.standings) ? raw.standings : [],
      props: Array.isArray(raw?.props) ? raw.props : [],
      source: raw?.source || "ESPN Cached Snapshot"
    };
  }

  function runFullSuite(customData = null) {
    if (!customData || (!Array.isArray(customData.games) && !Array.isArray(customData.props))) {
      return {
        error: "No ESPN historical dataset provided. Synthetic data is disabled; pass real ESPN data or call runEspnBacktest().",
        matchups: null,
        props: null
      };
    }
    const games = Array.isArray(customData.games) ? customData.games : [];
    const standings = Array.isArray(customData.standings) ? customData.standings : [];
    const props = Array.isArray(customData.props) ? customData.props : [];
    const matchupRes = games.length ? runMatchupBacktest(games, { standings }) : { count: 0, note: "No completed ESPN games" };
    const propRes = props.length ? runPropBacktest(props) : { count: 0, note: "No ESPN prop logs" };
    const cal = (typeof QE.runEspnCalibration === "function" && games.length)
      ? QE.prepareEngine({ scores: games, props, reset: true, recalibrate: true, log: false })
      : null;
    return { source: customData.source || "ESPN", matchups: matchupRes, props: propRes, calibration: cal?.calibration || null };
  }

  async function runEspnBacktest(options = {}) {
    const data = options.cacheFile
      ? loadEspnDatasetFromFile(options.cacheFile)
      : await fetchEspnBacktestDataset(options);
    return runFullSuite(data);
  }

  const api = {
    parseEspnScoreboardGames,
    brierScore,
    logLoss,
    expectedCalibrationError,
    runMatchupBacktest,
    runPropBacktest,
    fetchEspnBacktestDataset,
    loadEspnDatasetFromFile,
    runEspnBacktest,
    runFullSuite
  };

  if (typeof require === "function" && typeof module !== "undefined" && require.main === module) {
    const args = process.argv.slice(2);
    const cacheIdx = args.indexOf("--espn-cache");
    const liveIdx = args.indexOf("--live");
    if (cacheIdx !== -1 && args[cacheIdx + 1]) {
      const res = runFullSuite(loadEspnDatasetFromFile(args[cacheIdx + 1]));
      console.log("ESPN BACKTEST RESULTS:", JSON.stringify(res, null, 2));
    } else if (liveIdx !== -1) {
      runEspnBacktest({ daysBack: 14 }).then(res => {
        console.log("LIVE ESPN BACKTEST RESULTS:", JSON.stringify(res, null, 2));
      }).catch(err => {
        console.error("ESPN fetch unavailable (zero synthetic fallback):", err.message);
        process.exitCode = 1;
      });
    } else {
      console.log("Usage: node backtest-harness.js --espn-cache <espn-snapshot.json> | --live (synthetic data disabled)");
    }
  }

  return api;
});
