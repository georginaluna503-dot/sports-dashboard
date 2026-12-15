/* ═══════════════════════════════════════════════════════════════════════
 * calibration.js — Calibration Records, Math, Labels & KPI Rendering
 *
 * Developer Notes:
 * - Owns the default calibration records, validators, scope/target labels,
 *   KPI rendering, fitting (runEspnCalibration), application (active
 *   params, probability calibration, margin sigma), and 3-way normalization.
 * - QuantEngine binds ratingStore and passes its shared math helpers into
 *   runEspnCalibration; UI modules read applied values and labels from here.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.Calibration = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const DEFAULT_SOURCE_LABEL = "Baseline";
  const DEFAULT_TENNIS_SERVE_EDGE = 0.07;
  const TENNIS_SERVE_EDGE_MIN = 0.02;
  const TENNIS_SERVE_EDGE_MAX = 0.14;

  const EVALUATION_SCOPES = Object.freeze({
    BASELINE: "baseline",
    IN_SAMPLE: "in-sample-not-held-out",
    OUT_OF_SAMPLE: "out-of-sample-chronological-holdout"
  });

  const CALIBRATION_TARGETS = Object.freeze({
    HOME_WIN: "home-win",
    SOCCER_POINTS_SHARE: "expected-points-share",
    HOME_WIN_OR_POINTS_SHARE: "home-win-or-expected-points-share"
  });

  const SCOPE_INFO = Object.freeze({
    [EVALUATION_SCOPES.BASELINE]: Object.freeze({ shortLabel: "Baseline", label: "Baseline", outOfSample: false }),
    [EVALUATION_SCOPES.IN_SAMPLE]: Object.freeze({ shortLabel: "In-sample", label: "In-sample", outOfSample: false }),
    [EVALUATION_SCOPES.OUT_OF_SAMPLE]: Object.freeze({ shortLabel: "OOS", label: "Out-of-sample (70/30)", outOfSample: true })
  });

  const TARGET_LABELS = Object.freeze({
    [CALIBRATION_TARGETS.SOCCER_POINTS_SHARE]: "Soccer points share",
    [CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE]: "Home win | Soccer points share"
  });

  function clampNum(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function clampProbability(p) { return Number.isFinite(p) ? Math.min(0.9985, Math.max(0.0015, p)) : 0.5; }
  function logitProbability(p) { const c = clampProbability(p); return Math.log(c / (1 - c)); }

  function getScopeInfo(scope) {
    return SCOPE_INFO[scope] || SCOPE_INFO[EVALUATION_SCOPES.BASELINE];
  }

  function getScopeLabel(scope, { short = false } = {}) {
    const info = getScopeInfo(scope);
    return short ? info.shortLabel : info.label;
  }

  function getTargetLabel(target) {
    return TARGET_LABELS[target] || "Home win";
  }

  function finiteCalibrationNumber(value, fallback) {
    if (value === null || value === undefined || value === "") return fallback;
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function getCalibrationTemp(value, fallback = 1.0) {
    const n = finiteCalibrationNumber(value, fallback);
    return n > 0 ? n : fallback;
  }

  function getCalibrationBias(value, fallback = 0.0) {
    return finiteCalibrationNumber(value, fallback);
  }

  function createProbCalRecord(overrides = {}) {
    const defaults = {
      temp: 1.0,
      bias: 0.0,
      brierCal: null,
      eceCal: null,
      brierInSample: null,
      eceInSample: null,
      tempInSample: 1.0,
      biasInSample: 0.0,
      sampleCount: 0,
      espnCount: 0,
      fitCount: 0,
      holdoutCount: 0,
      sourceLabel: DEFAULT_SOURCE_LABEL,
      evaluationScope: EVALUATION_SCOPES.BASELINE,
      target: CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE,
      bins: []
    };
    return { ...defaults, ...(overrides || {}) };
  }

  function createPropCalRecord(overrides = {}) {
    const defaults = {
      temp: 1.0,
      bias: 0.0,
      brierCal: null,
      eceCal: null,
      sampleCount: 0,
      sourceLabel: "Unfitted (Need >=30 held-out props)",
      bins: []
    };
    return { ...defaults, ...(overrides || {}) };
  }

  function createTennisCalRecord(overrides = {}) {
    const defaults = {
      serveEdge: DEFAULT_TENNIS_SERVE_EDGE,
      serveEdgeInSample: DEFAULT_TENNIS_SERVE_EDGE,
      priorServeEdge: DEFAULT_TENNIS_SERVE_EDGE,
      logLossInSample: null,
      logLossHoldout: null,
      priorLogLossHoldout: null,
      sampleCount: 0,
      setScoreCount: 0,
      oddsMatchCount: 0,
      fitCount: 0,
      holdoutCount: 0,
      grandSlamMatches: 0,
      grandSlamObservedBestOf5: 0,
      grandSlam: {},
      evaluationScope: EVALUATION_SCOPES.BASELINE,
      sourceLabel: DEFAULT_SOURCE_LABEL,
      sampleGate: { minSamples: 12, minHoldout: 5, passed: false },
      bins: []
    };
    return { ...defaults, ...(overrides || {}) };
  }

  function createDefaultCalibration() {
    return {
      elo: { logLossSum: 0, correct: 0, count: 0 },
      glicko2: { logLossSum: 0, correct: 0, count: 0 },
      lightgbm: { logLossSum: 0, correct: 0, count: 0 },
      probCal: createProbCalRecord(),
      propCal: createPropCalRecord(),
      tennis: createTennisCalRecord(),
      propBySport: {},
      bySport: {},
      sigmaBySport: {}
    };
  }

  function getActiveTennisCalibration(calibration) {
    const rec = calibration && calibration.tennis ? calibration.tennis : null;
    if (!rec) {
      return { serveEdge: DEFAULT_TENNIS_SERVE_EDGE, applied: false, grandSlam: {}, record: null };
    }
    const active = isCalibrationRecordActive(rec);
    const rawEdge = Number(rec.serveEdge);
    const edge = active && Number.isFinite(rawEdge)
      ? clampNum(rawEdge, TENNIS_SERVE_EDGE_MIN, TENNIS_SERVE_EDGE_MAX)
      : DEFAULT_TENNIS_SERVE_EDGE;
    return {
      serveEdge: edge,
      applied: active,
      grandSlam: rec.grandSlam && typeof rec.grandSlam === "object" ? rec.grandSlam : {},
      record: rec
    };
  }

  function renderCalibrationKpis(probCal, doc) {
    const cal = probCal || {};
    const scopeInfo = getScopeInfo(cal.evaluationScope);
    const brier = cal.brierCal === null || cal.brierCal === undefined ? null : Number(cal.brierCal);
    const ece = cal.eceCal === null || cal.eceCal === undefined ? null : Number(cal.eceCal);
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    const brierEl = targetDoc && typeof targetDoc.getElementById === "function" ? targetDoc.getElementById("kpiBrier") : null;
    if (brierEl) brierEl.textContent = Number.isFinite(brier) ? brier.toFixed(4) : "—";
    const eceEl = targetDoc && typeof targetDoc.getElementById === "function" ? targetDoc.getElementById("kpiEce") : null;
    if (eceEl) eceEl.textContent = Number.isFinite(ece) ? `${cal.sourceLabel || DEFAULT_SOURCE_LABEL} · ${scopeInfo.shortLabel} · ECE ${(ece * 100).toFixed(1)}%` : "ECE: —";
  }

  /* ── Calibration application (shrinkage toward prior) ─────────────── */
  // Production adjustments are applied only when the record passed its sample
  // gate and was fitted on the out-of-sample holdout.
  function isCalibrationRecordActive(rec) {
    if (!rec) return false;
    const scopeOk = rec.evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE;
    const gateOk = Boolean(rec.sampleGate && rec.sampleGate.passed === true);
    return scopeOk && gateOk;
  }

  function getActiveCalibrationParams(calibration, sportCat = null) {
    const pc = calibration?.probCal, priorTemp = 1.0;
    const nG = Math.max(0, finiteCalibrationNumber(pc?.sampleCount, 0));
    if (!pc || nG <= 0 || !isCalibrationRecordActive(pc)) return { applied: false, temp: priorTemp, bias: 0.0, count: 0, sport: "global" };
    const wG = nG / (nG + 20);
    const gTempRaw = wG * getCalibrationTemp(pc.temp, priorTemp) + (1 - wG) * priorTemp;
    const gBias = wG * getCalibrationBias(pc.bias, 0.0);
    const spKey = sportCat ? String(sportCat).toLowerCase() : null;
    const spCal = spKey ? calibration.bySport?.[spKey] : null;
    const nS = spCal ? finiteCalibrationNumber(spCal.sampleCount, 0) : 0;
    if (spCal && nS >= 12 && isCalibrationRecordActive(spCal)) {
      const wS = nS / (nS + 15);
      const spTemp = getCalibrationTemp(spCal.temp, gTempRaw);
      const spBias = getCalibrationBias(spCal.bias, gBias);
      return {
        applied: true,
        temp: Number((wS * spTemp + (1 - wS) * gTempRaw).toFixed(4)),
        bias: Number((wS * spBias + (1 - wS) * gBias).toFixed(4)),
        count: nS,
        sport: spKey
      };
    }
    return { applied: true, temp: Number(gTempRaw.toFixed(4)), bias: Number(gBias.toFixed(4)), count: nG, sport: "global" };
  }

  function calibrateProbability(calibration, rawProb, sportCat = null) {
    const p = clampProbability(rawProb), cal = getActiveCalibrationParams(calibration, sportCat);
    return clampProbability(1 / (1 + Math.exp(-(cal.temp * logitProbability(p) + cal.bias))));
  }

  function getCalibratedMarginSigma(calibration, sportCat, staticSigma) {
    const sk = String(sportCat || "other").toLowerCase();
    const rec = calibration?.sigmaBySport?.[sk];
    const n = rec ? Number(rec.sampleCount) : 0;
    if (!rec || !Number.isFinite(rec.sigma) || !Number.isFinite(n) || n < 4) return staticSigma;
    const w = n / (n + 20);
    const bounded = clampNum(rec.sigma, staticSigma * 0.78, staticSigma * 1.25);
    return Number((w * bounded + (1 - w) * staticSigma).toFixed(3));
  }

  /* ── Bounded 3-way normalization (keeps sum 1 and stays in bounds) ── */
  function normalizeBoundedThreeWay(home, away, draw) {
    const lo = 0.0015, hi = 0.9985, n = 3;
    const vals = [home, away, draw].map(v => {
      const x = Number(v);
      return Number.isFinite(x) && x > 0 ? x : 0;
    });
    const sum = vals[0] + vals[1] + vals[2];
    if (!(sum > 0)) return [1 / n, 1 / n, 1 / n];
    const p = vals.map(v => v / sum);
    if (p.every(v => v >= lo && v <= hi)) return p;
    // Bounded simplex projection: find tau so sum(clamp(p_i - lo - tau, 0, hi - lo)) = 1 - n*lo.
    const upper = hi - lo, target = 1 - n * lo;
    const xs = p.map(v => v - lo);
    let loTau = -1, hiTau = Math.max(...xs) + 1;
    for (let it = 0; it < 80; it++) {
      const mid = 0.5 * (loTau + hiTau);
      let s = 0;
      for (const x of xs) s += clampNum(x - mid, 0, upper);
      if (s > target) loTau = mid; else hiTau = mid;
    }
    const tau = 0.5 * (loTau + hiTau);
    return xs.map(x => lo + clampNum(x - tau, 0, upper));
  }

  function estimateSoccerDrawProb(hStats, aStats, leagueAvg, poissonPMF) {
    // Crude walk-forward Poisson draw estimate used only by calibration fitting.
    const avg = Math.max(0.2, Number(leagueAvg) || 1.35);
    const rate = (stats, key) => stats?.n > 0 ? stats[key] / stats.n : avg;
    const lamH = clampNum((rate(hStats, "pf") * rate(aStats, "pa")) / avg, 0.2, 4.2);
    const lamA = clampNum((rate(aStats, "pf") * rate(hStats, "pa")) / avg, 0.2, 4.2);
    let draw = 0;
    for (let k = 0; k <= 8; k++) draw += poissonPMF(k, lamH) * poissonPMF(k, lamA);
    return clampProbability(draw);
  }

  /* ── Tennis serve-edge and Grand Slam inference calibration ───────── */
  function _tennisImpliedProb(american) {
    const a = Number(american);
    if (!Number.isFinite(a) || a === 0) return null;
    return a > 0 ? 100 / (a + 100) : Math.abs(a) / (Math.abs(a) + 100);
  }
  function _tennisNoVigHome(homeOdds, awayOdds) {
    const ih = _tennisImpliedProb(homeOdds), ia = _tennisImpliedProb(awayOdds);
    if (!Number.isFinite(ih) || !Number.isFinite(ia) || ih + ia <= 0) return null;
    return clampProbability(ih / (ih + ia));
  }
  function _tennisValidOddsPair(h, a) {
    const nH = Number(h), nA = Number(a);
    return Number.isFinite(nH) && nH !== 0 && Number.isFinite(nA) && nA !== 0;
  }
  function _pickTennisMatchOdds(g, pregameSnapshots, ledgerByGame) {
    const snaps = pregameSnapshots && typeof pregameSnapshots === "object" ? pregameSnapshots : {};
    const snap = snaps[g.id] || snaps[String(g.id)] || null;
    const candidates = [];
    if (snap) {
      candidates.push({ h: snap.openHomeMl, a: snap.openAwayMl, source: "Local snapshot open" });
      if (snap.open) candidates.push({ h: snap.open.homeMl, a: snap.open.awayMl, source: "Local snapshot open" });
      candidates.push({ h: snap.closeHomeMl, a: snap.closeAwayMl, source: "Local snapshot close" });
      if (snap.latest) candidates.push({ h: snap.latest.homeMl, a: snap.latest.awayMl, source: "Local snapshot latest" });
    }
    candidates.push({ h: g.openHomeMl, a: g.openAwayMl, source: "Game open" });
    candidates.push({ h: g.openHomeOdds, a: g.openAwayOdds, source: "Game open" });
    candidates.push({ h: g.closeHomeMl, a: g.closeAwayMl, source: "Game close" });
    candidates.push({ h: g.homeMl, a: g.awayMl, source: "Game odds" });
    const ledgerRows = ledgerByGame.get(String(g.id)) || [];
    for (const row of ledgerRows) {
      candidates.push({ h: row.homeMl, a: row.awayMl, source: "Bet ledger" });
      candidates.push({ h: row.homeOdds, a: row.awayOdds, source: "Bet ledger" });
    }
    let ledgerHome = null, ledgerAway = null;
    for (const row of ledgerRows) {
      const side = String(row.side || row.selection || "").toUpperCase();
      const odds = Number(row.odds);
      if (!Number.isFinite(odds) || odds === 0) continue;
      if (/^(HOME|AWAY)$/.test(side)) {
        if (side === "HOME") ledgerHome = odds; else ledgerAway = odds;
      }
    }
    if (_tennisValidOddsPair(ledgerHome, ledgerAway)) candidates.push({ h: ledgerHome, a: ledgerAway, source: "Bet ledger sides" });
    for (const c of candidates) {
      if (!_tennisValidOddsPair(c.h, c.a)) continue;
      const p = _tennisNoVigHome(c.h, c.a);
      if (p !== null) return { pMarketHome: p, source: c.source };
    }
    return null;
  }

  function runTennisCalibration(deps = {}) {
    const {
      scores = [], pregameSnapshots = {}, betLedger = [],
      normalizeTeamKey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""),
      isGameConcluded = (g) => Boolean(g && (g.completed || /\b(FINAL|COMPLETED)\b/i.test(String(g.status || "")))),
      dedupeGamesList = (list) => list,
      tennis = null,
      existing = null,
      priorServeEdge = DEFAULT_TENNIS_SERVE_EDGE,
      serveEdgeMin = TENNIS_SERVE_EDGE_MIN,
      serveEdgeMax = TENNIS_SERVE_EDGE_MAX
    } = deps;
    if (!tennis || typeof tennis.tennisTwoServerMatchProb !== "function"
      || typeof tennis.tennisTwoServerMatchDetail !== "function"
      || typeof tennis.tennisMatchSetScoreProb !== "function") {
      return existing || createTennisCalRecord();
    }
    const prior = clampNum(Number.isFinite(Number(priorServeEdge)) ? Number(priorServeEdge) : DEFAULT_TENNIS_SERVE_EDGE, serveEdgeMin, serveEdgeMax);
    const ledgerByGame = new Map();
    for (const entry of (Array.isArray(betLedger) ? betLedger : [])) {
      if (!entry || !entry.gameId) continue;
      const key = String(entry.gameId);
      if (!ledgerByGame.has(key)) ledgerByGame.set(key, []);
      ledgerByGame.get(key).push(entry);
    }
    const games = (dedupeGamesList(Array.isArray(scores) ? scores : []) || [])
      .filter(g => g && String(g.sport || "").toLowerCase() === "tennis" && isGameConcluded(g))
      .sort((a, b) => Number(a.startTimestamp || a.dateMs || 0) - Number(b.startTimestamp || b.dateMs || 0));

    const samples = [];
    const grandSlam = {};
    let setScoreCount = 0, oddsMatchCount = 0, grandSlamMatches = 0, grandSlamObservedBestOf5 = 0;
    for (const g of games) {
      const hs = Number(g.homeScore), as = Number(g.awayScore);
      if (!Number.isFinite(hs) || !Number.isFinite(as) || hs === as) continue;
      const winnerSets = Math.max(hs, as), loserSets = Math.min(hs, as);
      const hasSetScore = Number.isInteger(hs) && Number.isInteger(as)
        && winnerSets >= 2 && winnerSets <= 3 && loserSets >= 0 && loserSets < winnerSets
        && (winnerSets === 3 || loserSets <= 2);
      if (hasSetScore) setScoreCount++;
      const text = `${g.league || ""} ${g.name || ""} ${g.tour || ""}`;
      const majorName = typeof tennis.detectMajorTennisName === "function" ? tennis.detectMajorTennisName(text) : "";
      const isMajor = Boolean(majorName);
      const isWomen = /women|wta/i.test(text);
      const explicitBestOf = Number(g.bestOf);
      const observedLong = hasSetScore && (hs + as) >= 4;
      let bestOf5;
      if (explicitBestOf === 5) bestOf5 = true;
      else if (observedLong) bestOf5 = true;
      else if (explicitBestOf === 3 || isWomen) bestOf5 = false;
      else bestOf5 = isMajor;
      const finalSetSuperTb = !isMajor;
      if (isMajor) {
        grandSlamMatches++;
        if (observedLong || explicitBestOf === 5) grandSlamObservedBestOf5++;
        const rec = grandSlam[majorName] || {
          bestOf5: null, finalSetSuperTiebreak: false, sampleCount: 0,
          menMatches: 0, womenMatches: 0, observedBestOf5Matches: 0,
          explicitBestOf3: 0, evaluationScope: "in-sample-not-held-out"
        };
        rec.sampleCount++;
        if (isWomen) {
          rec.womenMatches++;
          rec.bestOf5 = false;
        } else {
          rec.menMatches++;
          if (explicitBestOf === 5 || observedLong) { rec.observedBestOf5Matches++; rec.bestOf5 = true; }
          else if (explicitBestOf === 3) { rec.explicitBestOf3++; if (rec.bestOf5 === null) rec.bestOf5 = false; }
          else if (rec.bestOf5 === null) rec.bestOf5 = true;
        }
        rec.finalSetSuperTiebreak = false;
        grandSlam[majorName] = rec;
      }
      const odds = _pickTennisMatchOdds(g, pregameSnapshots, ledgerByGame);
      if (odds) oddsMatchCount++;
      if (!hasSetScore || !odds) continue;
      const dateMs = Number(g.startTimestamp || g.dateMs) > 0 ? Number(g.startTimestamp || g.dateMs) : (Date.parse(g.date || "") || 0);
      samples.push({
        gameId: String(g.id || `${normalizeTeamKey(g.away || "")}@${normalizeTeamKey(g.home || "")}`),
        dateMs,
        pMarketHome: odds.pMarketHome,
        oddsSource: odds.source,
        homeWon: hs > as,
        homeSets: hs, awaySets: as, hasSetScore: true,
        bestOf5, finalSetSuperTb, isMajor, isWomen
      });
    }

    const grid = [];
    const steps = Math.max(1, Math.round((serveEdgeMax - serveEdgeMin) / 0.005));
    for (let i = 0; i <= steps; i++) grid.push(Number((serveEdgeMin + i * 0.005).toFixed(4)));
    const logLossFor = (sample, edge) => {
      // Stored market odds give the match-level target. Invert the single-server
      // point->match chain to get a point strength, then score the two-server
      // model (with candidate serveEdge) against the stored winner and set score.
      const pPoint = tennis.tennisPointProbFromMatch
        ? tennis.tennisPointProbFromMatch(sample.pMarketHome, sample.bestOf5)
        : Math.max(0.001, Math.min(0.999, 0.5 + (sample.pMarketHome - 0.5) * 0.25));
      const pMatch = tennis.tennisTwoServerMatchProb(pPoint, sample.bestOf5, sample.finalSetSuperTb, edge);
      const pSide = Math.max(1e-9, Math.min(1 - 1e-9, sample.homeWon ? pMatch : (1 - pMatch)));
      const matchLoss = -Math.log(pSide);
      if (!sample.hasSetScore) return matchLoss;
      const detail = tennis.tennisTwoServerMatchDetail(pPoint, sample.bestOf5, sample.finalSetSuperTb, edge);
      let prob = tennis.tennisMatchSetScoreProb(detail.pSetHome, detail.pFinalSetHome, sample.bestOf5, sample.homeSets, sample.awaySets);
      if (!(prob > 0)) prob = sample.homeWon ? detail.pMatchHome : (1 - detail.pMatchHome);
      const setLoss = -Math.log(Math.min(1, Math.max(1e-9, prob)));
      return 0.65 * matchLoss + 0.35 * setLoss;
    };
    const avgLogLoss = (rows, edge) => rows.length
      ? rows.reduce((sum, s) => sum + logLossFor(s, edge), 0) / rows.length
      : null;
    const fitEdgeOn = (rows) => {
      if (!rows.length) return { edge: prior, logLoss: null };
      let bestEdge = prior, bestLoss = Infinity;
      for (const edge of grid) {
        // Small prior penalty keeps small samples near the prior serve edge.
        const loss = avgLogLoss(rows, edge) + 0.15 * Math.pow(edge - prior, 2);
        if (loss < bestLoss) { bestLoss = loss; bestEdge = edge; }
      }
      return { edge: bestEdge, logLoss: avgLogLoss(rows, bestEdge) };
    };

    let evaluationScope = EVALUATION_SCOPES.BASELINE;
    let fitCount = 0, holdoutCount = 0;
    let fitEdge = prior, fitLoss = null, holdoutLoss = null, priorHoldoutLoss = null;
    let gatePassed = false;
    let applyEdge = prior;
    if (samples.length > 0) {
      const splitIdx = samples.length >= 12 ? Math.floor(samples.length * 0.7) : samples.length;
      const fitRows = splitIdx < samples.length && splitIdx >= 8 ? samples.slice(0, splitIdx) : samples;
      const holdRows = splitIdx < samples.length && splitIdx >= 8 ? samples.slice(splitIdx) : [];
      const fit = fitEdgeOn(fitRows);
      fitEdge = fit.edge; fitLoss = fit.logLoss;
      fitCount = fitRows.length; holdoutCount = holdRows.length;
      if (holdRows.length >= 5) {
        evaluationScope = EVALUATION_SCOPES.OUT_OF_SAMPLE;
        holdoutLoss = avgLogLoss(holdRows, fitEdge);
        priorHoldoutLoss = avgLogLoss(holdRows, prior);
        gatePassed = holdRows.length >= 5 && samples.length >= 12
          && Number.isFinite(holdoutLoss) && Number.isFinite(priorHoldoutLoss)
          && holdoutLoss <= priorHoldoutLoss + 0.001;
      } else {
        evaluationScope = EVALUATION_SCOPES.IN_SAMPLE;
      }
      if (gatePassed) {
        const w = samples.length / (samples.length + 30);
        applyEdge = clampNum(prior + w * (fitEdge - prior), serveEdgeMin, serveEdgeMax);
      }
    }
    const sourceLabel = samples.length
      ? `Local tennis (${samples.length} matches · ${setScoreCount} set scores)`
      : (existing?.sourceLabel || DEFAULT_SOURCE_LABEL);
    return createTennisCalRecord({
      serveEdge: Number(applyEdge.toFixed(4)),
      serveEdgeInSample: Number(fitEdge.toFixed(4)),
      priorServeEdge: prior,
      logLossInSample: fitLoss !== null ? Number(fitLoss.toFixed(5)) : null,
      logLossHoldout: holdoutLoss !== null ? Number(holdoutLoss.toFixed(5)) : null,
      priorLogLossHoldout: priorHoldoutLoss !== null ? Number(priorHoldoutLoss.toFixed(5)) : null,
      sampleCount: samples.length,
      setScoreCount, oddsMatchCount, fitCount, holdoutCount,
      grandSlamMatches, grandSlamObservedBestOf5, grandSlam,
      evaluationScope, sourceLabel,
      sampleGate: { minSamples: 12, minHoldout: 5, holdoutCount, passed: gatePassed }
    });
  }

  /* ── Calibration fitting (ESPN completed games, chronological) ────── */
  function runEspnCalibration(deps = {}) {
    const {
      scores = [],
      ratingStore,
      dedupeGamesList = (list) => list,
      isGameConcluded,
      normalizeTeamKey,
      getSportHfa,
      sportPythExp = {},
      getLeagueScoringBaseline,
      toPointsShare,
      pointsShareFromWinProb = null,
      poissonPMF,
      glicko2Step,
      fitCalibrationTemperature,
      computeReliabilityBins
    } = deps;
    const calibration = ratingStore?.calibration;
    if (!calibration) throw new Error("runEspnCalibration: ratingStore.calibration is required");

    const allCompleted = dedupeGamesList(scores || []).filter(
      g => isGameConcluded(g) && Number.isFinite(Number(g.homeScore)) && Number.isFinite(Number(g.awayScore))
    );
    const completed = allCompleted
      .filter(g => /ESPN/i.test(String(g.source || "")))
      .sort((a, b) => (a.startTimestamp || 0) - (b.startTimestamp || 0));
    const espnCount = completed.length;
    if (espnCount === 0 && (calibration.probCal?.sampleCount || 0) > 0) {
      return { probCal: calibration.probCal, changed: false };
    }

    const walkElo = new Map(), walkGlicko = new Map(), walkStats = new Map(), samples = [], marginBuckets = new Map();
    for (const g of completed) {
      const sport = g.sport || "other", hKey = `${sport}:${normalizeTeamKey(g.homeFull || g.home)}`, aKey = `${sport}:${normalizeTeamKey(g.awayFull || g.away)}`;
      const eloH = walkElo.get(hKey) ?? 1500, eloA = walkElo.get(aKey) ?? 1500;
      const gH = walkGlicko.get(hKey) || { r: 1500, rd: 220, vol: 0.06 }, gA = walkGlicko.get(aKey) || { r: 1500, rd: 220, vol: 0.06 };
      const hStats = walkStats.get(hKey) || { pf: 0, pa: 0, n: 0 }, aStats = walkStats.get(aKey) || { pf: 0, pa: 0, n: 0 };
      const hfaElo = g.neutralSite ? 0 : getSportHfa(sport);
      const eloProb = clampProbability(1 / (1 + Math.pow(10, -((eloH + hfaElo) - eloA) / 400)));
      const SCALE = 173.7178, phiA = gA.rd / SCALE, phiH = gH.rd / SCALE;
      const gPhi = 1 / Math.sqrt(1 + (3 * (phiA * phiA + phiH * phiH)) / (Math.PI * Math.PI));
      const gHfa = hfaElo * 0.005756;
      const glickoProb = clampProbability(1 / (1 + Math.exp(-gPhi * (((gH.r - gA.r) / SCALE) + gHfa))));
      const gamma = sportPythExp[sport] || 2.0;
      const pythH = hStats.n > 0 ? Math.pow(Math.max(1, hStats.pf), gamma) / (Math.pow(Math.max(1, hStats.pf), gamma) + Math.pow(Math.max(1, hStats.pa), gamma)) : 0.5;
      const pythA = aStats.n > 0 ? Math.pow(Math.max(1, aStats.pf), gamma) / (Math.pow(Math.max(1, aStats.pf), gamma) + Math.pow(Math.max(1, aStats.pa), gamma)) : 0.5;
      const pythProb = clampProbability((pythH - pythH * pythA) / Math.max(1e-6, pythH + pythA - 2 * pythH * pythA));
      // Soccer is fitted on the expected points share (win=1, draw=0.5, loss=0).
      // Elo/Glicko are already score expectations; convert the Pythagorean win
      // probability with the walk-forward scoring draw estimate.
      const lgBase = getLeagueScoringBaseline(sport, g.league || "");
      const soccerDrawEst = String(sport).toLowerCase() === "soccer"
        ? estimateSoccerDrawProb(hStats, aStats, lgBase.avg, poissonPMF)
        : 0;
      const pythForCal = String(sport).toLowerCase() === "soccer"
        ? (typeof pointsShareFromWinProb === "function"
          ? pointsShareFromWinProb(pythProb, soccerDrawEst)
          : toPointsShare(pythProb, soccerDrawEst))
        : pythProb;
      const rawProb = clampProbability(1 / (1 + Math.exp(-(0.45 * logitProbability(eloProb) + 0.45 * logitProbability(glickoProb) + 0.10 * logitProbability(pythForCal)))));
      const hSc = Number(g.homeScore), aSc = Number(g.awayScore);
      const actual = hSc > aSc ? 1 : (hSc < aSc ? 0 : 0.5);
      const tsMs = Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : Date.parse(g.date || "");
      const daysOld = Number.isFinite(tsMs) ? Math.max(0, (Date.now() - tsMs) / 86400000) : 0;
      const recencyW = Number.isFinite(tsMs) ? clampNum(Math.exp(-Math.LN2 * daysOld / 35), 0.25, 1.0) : 1.0;
      const skLow = String(sport || "other").toLowerCase();
      if (!marginBuckets.has(skLow)) marginBuckets.set(skLow, []);
      const ptsPerElo = hfaElo > 0 ? (lgBase.homeAdv / Math.max(1, hfaElo)) : 0;
      const expectedMargin = (eloH + hfaElo - eloA) * ptsPerElo;
      marginBuckets.get(skLow).push({ margin: hSc - aSc, expected: expectedMargin });
      samples.push({ rawProb, actual, sport, weight: recencyW });
      const shift = 20 * (actual - eloProb);
      walkElo.set(hKey, eloH + shift); walkElo.set(aKey, eloA - shift);
      walkGlicko.set(hKey, glicko2Step(gH, gA, actual)); walkGlicko.set(aKey, glicko2Step(gA, gH, 1 - actual));
      walkStats.set(hKey, { pf: hStats.pf + hSc, pa: hStats.pa + aSc, n: hStats.n + 1 });
      walkStats.set(aKey, { pf: aStats.pf + aSc, pa: aStats.pa + hSc, n: aStats.n + 1 });
    }
    const fit = fitCalibrationTemperature(samples), metrics = computeReliabilityBins(samples, fit.temp, fit.bias, 10);
    const splitIdx = Math.floor(samples.length * 0.7);
    const fitSamples = splitIdx >= 20 ? samples.slice(0, splitIdx) : [];
    const holdSamples = splitIdx >= 20 ? samples.slice(splitIdx) : [];
    let evalMetrics = metrics, evaluationScope = EVALUATION_SCOPES.IN_SAMPLE, holdFit = null;
    if (fitSamples.length >= 20 && holdSamples.length >= 10) {
      holdFit = fitCalibrationTemperature(fitSamples);
      evalMetrics = computeReliabilityBins(holdSamples, holdFit.temp, holdFit.bias, 10);
      evaluationScope = EVALUATION_SCOPES.OUT_OF_SAMPLE;
    }
    const bySport = {};
    const sportBuckets = new Map();
    const sportFitBuckets = new Map();
    const sportHoldBuckets = new Map();
    const bucketPush = (map, s) => {
      const sk = String(s.sport || "other").toLowerCase();
      if (!map.has(sk)) map.set(sk, []);
      map.get(sk).push(s);
    };
    for (const s of samples) bucketPush(sportBuckets, s);
    for (const s of fitSamples) bucketPush(sportFitBuckets, s);
    for (const s of holdSamples) bucketPush(sportHoldBuckets, s);
    for (const [sk, spSamples] of sportBuckets.entries()) {
      if (spSamples.length >= 12) {
        const spFit = fitCalibrationTemperature(spSamples);
        const spMet = computeReliabilityBins(spSamples, spFit.temp, spFit.bias, 10);
        const spFitSamples = sportFitBuckets.get(sk) || [];
        const spHoldSamples = sportHoldBuckets.get(sk) || [];
        let spTemp = spFit.temp, spBias = spFit.bias;
        let spEval = spMet, spScope = EVALUATION_SCOPES.IN_SAMPLE;
        if (spFitSamples.length >= 20 && spHoldSamples.length >= 10) {
          const spHoldFit = fitCalibrationTemperature(spFitSamples);
          spEval = computeReliabilityBins(spHoldSamples, spHoldFit.temp, spHoldFit.bias, 10);
          spTemp = spHoldFit.temp;
          spBias = spHoldFit.bias;
          spScope = EVALUATION_SCOPES.OUT_OF_SAMPLE;
        }
        const spPassed = spScope === EVALUATION_SCOPES.OUT_OF_SAMPLE && spHoldSamples.length >= 10 && spSamples.length >= 20;
        bySport[sk] = {
          temp: spPassed ? spTemp : 1.0, bias: spPassed ? spBias : 0.0,
          tempInSample: spFit.temp, biasInSample: spFit.bias,
          brierCal: spEval.brierCal, eceCal: spEval.eceCal, logLossCal: spEval.logLossCal ?? null,
          brierInSample: spMet.brierCal, eceInSample: spMet.eceCal, logLossInSample: spMet.logLossCal ?? null,
          sampleCount: spSamples.length,
          fitCount: spScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? spFitSamples.length : spSamples.length,
          holdoutCount: spScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? spHoldSamples.length : 0,
          evaluationScope: spScope,
          sampleGate: { minHoldout: 10, holdoutCount: spScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? spHoldSamples.length : 0, passed: spPassed }
        };
      }
    }
    const sigmaBySport = {};
    for (const [sk, rawMargins] of marginBuckets.entries()) {
      const rows = rawMargins.filter(x => x && Number.isFinite(x.margin) && Number.isFinite(x.expected));
      if (rows.length >= 4) {
        // Spread cover needs the residual around the model's expected margin.
        // The raw margin variance also contains team-strength and HFA effects.
        const residuals = rows.map(x => x.margin - x.expected);
        const meanR = residuals.reduce((a, b) => a + b, 0) / residuals.length;
        const varR = residuals.reduce((a, r) => a + Math.pow(r - meanR, 2), 0) / Math.max(1, residuals.length - 1);
        sigmaBySport[sk] = { sigma: Number(Math.sqrt(varR).toFixed(3)), meanResidual: Number(meanR.toFixed(3)), sampleCount: residuals.length };
      }
    }
    calibration.bySport = bySport;
    calibration.sigmaBySport = sigmaBySport;
    const sourceLabel = `ESPN (${espnCount}G · ${Object.keys(bySport).length}S)`;
    const gatePassed = evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE && holdSamples.length >= 10 && samples.length >= 30;
    const probCalTemp = gatePassed && holdFit ? holdFit.temp : 1.0;
    const probCalBias = gatePassed && holdFit ? holdFit.bias : 0.0;
    calibration.probCal = createProbCalRecord({
      evaluationScope,
      target: CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE,
      sampleGate: { minGames: 30, minHoldout: 10, games: samples.length, holdoutCount: evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? holdSamples.length : 0, passed: gatePassed },
      temp: probCalTemp, bias: probCalBias,
      tempInSample: fit.temp, biasInSample: fit.bias,
      brierCal: evalMetrics.brierCal, eceCal: evalMetrics.eceCal, logLossCal: evalMetrics.logLossCal ?? null,
      brierInSample: metrics.brierCal, eceInSample: metrics.eceCal, logLossInSample: metrics.logLossCal ?? null,
      sampleCount: samples.length, espnCount, sourceLabel,
      fitCount: evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? fitSamples.length : samples.length,
      holdoutCount: evaluationScope === EVALUATION_SCOPES.OUT_OF_SAMPLE ? holdSamples.length : 0,
      bins: evalMetrics.bins
    });
    return { probCal: calibration.probCal, changed: true };
  }

  return Object.freeze({
    DEFAULT_SOURCE_LABEL,
    EVALUATION_SCOPES,
    CALIBRATION_TARGETS,
    SCOPE_INFO,
    getScopeInfo,
    getScopeLabel,
    getTargetLabel,
    createProbCalRecord,
    createPropCalRecord,
    createTennisCalRecord,
    createDefaultCalibration,
    getActiveTennisCalibration,
    runTennisCalibration,
    DEFAULT_TENNIS_SERVE_EDGE,
    renderCalibrationKpis,
    isCalibrationRecordActive,
    getActiveCalibrationParams,
    calibrateProbability,
    getCalibratedMarginSigma,
    normalizeBoundedThreeWay,
    runEspnCalibration
  });
});
