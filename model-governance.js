/* ═══════════════════════════════════════════════════════════════════════
 * model-governance.js — Champion / Challenger Shadow Evaluation (UMD)
 *
 * Developer Notes:
 * - Evaluates candidate model-blend configurations on chronological data in
 *   shadow mode. Nothing is promoted automatically: the result is a
 *   recommendation that requires full sample gates, paired holdout improvement,
 *   BH-FDR control and calibration limits.
 * - League/market segments are evaluated separately so one league's signal is
 *   not buried by pooled noise. A residual candidate uses the de-vigged sharp
 *   probability as prior and learns outcome − market residuals, then refits
 *   Platt calibration per sport/league.
 * - Paper-trading gates stay locked until out-of-sample log-loss improvement
 *   and sharp CLV both have 95% intervals strictly above zero.
 * - Pure module: no DOM, no network, no global state.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./stats-utils.js"));
  else root.ModelGovernance = factory(root.StatsUtils);
})(typeof globalThis !== "undefined" ? globalThis : this, function(SU) {
  "use strict";
  if (!SU || typeof SU.ece !== "function" || typeof SU.pairedDiffCi !== "function") {
    throw new Error("model-governance.js requires stats-utils.js");
  }
  const { clampProb, logit, sigmoid, finite } = SU;
  const brier = (y, p) => SU.brier(y, p);
  const logLoss = (y, p) => SU.logLoss(y, p);
  const ece = (preds, ys, bins = 10) => SU.ece(preds, ys, bins);
  function nf(v) { const n = finite(v); return n !== null && n > 0 && n < 1 ? n : null; }
  function clampNum(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  // Default blend weights keep the de-vigged market as the prior and allow a
  // small model adjustment (5-15% model weight).
  const DEFAULT_CANDIDATES = Object.freeze([
    { id: "market_anchor", label: "Market Anchor (10% model)", blendWeight: 0.10, shrinkToMarket: 0, calibration: "none" },
    { id: "market_anchor_15", label: "Market Anchor (15% model)", blendWeight: 0.15, shrinkToMarket: 0, calibration: "none" },
    { id: "balanced_shrunk", label: "Balanced Shrunk (15% model, 10% shrink)", blendWeight: 0.15, shrinkToMarket: 0.10, calibration: "none" },
    { id: "calibrated_15", label: "Calibrated 15% (Platt on train)", blendWeight: 0.15, shrinkToMarket: 0, calibration: "fit" },
    { id: "hier_temp_15", label: "Hierarchical L2 Temperature (15% model, sport T shrunk to global)", blendWeight: 0.15, shrinkToMarket: 0, calibration: "platt_hier" },
    { id: "lean_pinnacle_residual", label: "Lean Pinnacle-prior residual (rest/B2B + steam only)", mode: "residual_lean", blendWeight: 0, shrinkToMarket: 0, calibration: "platt_league" },
    { id: "residual_prior", label: "Residual on sharp prior + league Platt", mode: "residual", blendWeight: 0, shrinkToMarket: 0, calibration: "platt_league" }
  ]);
  const DEFAULT_INCUMBENT = Object.freeze({ id: "incumbent", label: "Incumbent (15% model)", blendWeight: 0.15, shrinkToMarket: 0, calibration: "none" });
  const RESIDUAL_CANDIDATE = DEFAULT_CANDIDATES.find(c => c.id === "residual_prior") || DEFAULT_CANDIDATES[DEFAULT_CANDIDATES.length - 1];
  const RESIDUAL_FEATURE_NAMES = Object.freeze([
    "modelLogitDiff", "restEdgeNorm", "b2bDiff", "travelNorm", "lineupDiff", "scratchDiff"
  ]);
  const LEAN_RESIDUAL_FEATURE_NAMES = Object.freeze([
    "restEdgeNorm", "b2bDiff", "steamLogitShift"
  ]);

  // Accept 0-1 probabilities plus 0-100 percentage values and numeric strings.
  function normProb(v) {
    let n = finite(v);
    if (n === null && typeof v === "string") {
      const t = v.trim().replace(/%$/, "");
      n = t !== "" && Number.isFinite(Number(t)) ? Number(t) : null;
      if (n !== null && /%$/.test(v.trim()) && n > 1) n = n / 100;
    }
    if (n === null) return null;
    if (n > 1 && n <= 100) n = n / 100;
    return nf(n);
  }
  function normOutcome(r) {
    const raw = r.homeWon ?? r.actualHomeWin ?? r.y ?? r.outcome ?? r.actual ?? r.won ?? r.homeWin ?? r.result;
    if (raw === true || raw === 1 || raw === "1" || raw === "home" || raw === "won" || raw === "win" || raw === "home_win") return 1;
    if (raw === false || raw === 0 || raw === "0" || raw === "away" || raw === "lost" || raw === "loss" || raw === "away_win") return 0;
    const n = finite(raw);
    return n === 0 || n === 1 ? n : null;
  }
  function normalizeRowsDetailed(input) {
    const rows = Array.isArray(input) ? input : (input && Array.isArray(input.rows) ? input.rows : []);
    const out = [];
    const rejectedSamples = [];
    const rejectCounts = {};
    const reject = (idx, r, reason) => {
      rejectCounts[reason] = (rejectCounts[reason] || 0) + 1;
      if (rejectedSamples.length < 3) {
        rejectedSamples.push({
          index: idx,
          id: r && typeof r === "object" ? String(r.id ?? r.eventId ?? r.gameId ?? idx) : null,
          reason,
          fields: r && typeof r === "object" ? Object.keys(r).slice(0, 12) : []
        });
      }
    };
    rows.forEach((r, idx) => {
      if (!r || typeof r !== "object") { reject(idx, r, "row is not an object"); return; }
      const y = normOutcome(r);
      const pMarket = normProb(r.marketHomeProb ?? r.marketProb ?? r.market ?? r.devigMarketProb ?? r.marketNoVigHomeProb ?? r.market_prob);
      const pModel = normProb(r.modelHomeProb ?? r.modelProb ?? r.model ?? r.model_prob ?? r.modelProbability);
      if (y === null) {
        const rawY = r.homeWon ?? r.actualHomeWin ?? r.y ?? r.outcome ?? r.actual ?? r.won ?? r.homeWin ?? r.result;
        reject(idx, r, `outcome not 0/1 (got ${rawY === undefined ? "missing" : JSON.stringify(rawY)})`);
        return;
      }
      if (pMarket === null && pModel === null) { reject(idx, r, "missing marketProb and modelProb"); return; }
      out.push({
        index: idx,
        startTimestamp: finite(r.startTimestamp ?? r.dateMs ?? r.ts) ?? 0,
        league: String(r.league || "UNKNOWN").toUpperCase(),
        sport: String(r.sport || "").toLowerCase(),
        market: String(r.market || r.marketType || "moneyline").toLowerCase(),
        homeWon: y,
        marketHomeProb: pMarket,
        modelHomeProb: pModel,
        sharpHomeProb: nf(r.sharpHomeProb ?? r.sharpProb ?? r.sharpNoVigHomeProb),
        sharpClvPct: finite(r.sharpClvPct ?? r.clvPct),
        source: String(r.source || ""),
        restEdgeHours: finite(r.restEdgeHours ?? r.context?.rest?.edgeHours),
        b2bDiff: finite(r.b2bDiff ?? r.backToBackDiff),
        pinnacleSteamLogit: finite(r.pinnacleSteamLogit ?? r.steamLogitShift ?? r.pinnacleSteam?.logitShift),
        pinnacleSteamDelta: finite(r.pinnacleSteamDelta ?? r.steamDeltaProb ?? r.steamDelta ?? r.pinnacleSteam?.deltaProb),
        steamDirection: String(r.steamDirection ?? r.pinnacleSteamDirection ?? r.pinnacleSteam?.direction ?? ""),
        eloOnlyHomeProb: nf(r.eloOnlyHomeProb ?? r.gbdtOffHomeProb ?? r.gbdtOffProb),
        glicko2HomeProb: nf(r.glicko2HomeProb), movEloHomeProb: nf(r.movEloHomeProb),
        travelMilesDiff: finite(r.travelMilesDiff ?? r.travelDiff),
        lineupDiff: finite(r.lineupDiff),
        lateScratchDiff: finite(r.lateScratchDiff),
        contextSignals: r.contextSignals && typeof r.contextSignals === "object" ? r.contextSignals : null
      });
    });
    out.sort((a, b) => (a.startTimestamp - b.startTimestamp) || (a.index - b.index));
    return { rows: out, rejectedSamples, rejectCounts, totalInputRows: rows.length };
  }
  function normalizeRows(input) {
    return normalizeRowsDetailed(input).rows;
  }

  function splitChronological(rows, trainFraction = 0.7) {
    const n = rows.length;
    if (!n) return { train: [], holdout: [] };
    const frac = Number.isFinite(Number(trainFraction)) ? Math.min(0.9, Math.max(0.2, Number(trainFraction))) : 0.7;
    const cut = Math.max(1, Math.min(n - 1, Math.floor(n * frac)));
    if (n < 2) return { train: rows.slice(), holdout: [] };
    return { train: rows.slice(0, cut), holdout: rows.slice(cut) };
  }

  function baseLogit(row, cand) {
    const pM = row.marketHomeProb, pMod = row.modelHomeProb;
    if (pM === null && pMod === null) return null;
    if (pM === null) return logit(pMod);
    if (pMod === null) return logit(pM);
    const w = Math.min(1, Math.max(0, finite(cand.blendWeight) ?? 0.15));
    const blended = (1 - w) * logit(pM) + w * logit(pMod);
    const shrink = Math.min(0.9, Math.max(0, finite(cand.shrinkToMarket) ?? 0));
    return shrink > 0 ? (1 - shrink) * blended + shrink * logit(pM) : blended;
  }

  function fitPlattData(data, opts = {}) {
    const l2 = Math.max(0, finite(opts.l2) ?? 0.01);
    const iterations = Math.max(20, Math.min(400, Math.floor(finite(opts.iterations) ?? 160)));
    let temp = 1, bias = 0;
    if (data.length < 12) return { temp: 1, bias: 0, fitSamples: data.length, fitted: false };
    const lr = 0.25;
    for (let it = 0; it < iterations; it++) {
      let gt = 0, gb = 0;
      for (const d of data) {
        const p = sigmoid(temp * d.z + bias);
        const err = p - d.y;
        gt += err * d.z;
        gb += err;
      }
      const n = data.length;
      gt = gt / n + l2 * (temp - 1);
      gb = gb / n + l2 * bias;
      temp = Math.max(0.25, Math.min(4, temp - lr * gt));
      bias = Math.max(-1.5, Math.min(1.5, bias - lr * gb));
    }
    return { temp: Number(temp.toFixed(4)), bias: Number(bias.toFixed(4)), fitSamples: data.length, fitted: true };
  }

  function fitPlatt(rows, cand, opts = {}) {
    const data = [];
    for (const r of rows) { const z = baseLogit(r, cand); if (z !== null) data.push({ z, y: r.homeWon }); }
    return fitPlattData(data, opts);
  }

  // ── Residual model on top of the de-vigged sharp prior ──────────────────
  function priorForRow(row) {
    return row.sharpHomeProb !== null ? row.sharpHomeProb : row.marketHomeProb;
  }

  function steamLogitShift(row) {
    const direct = finite(row.pinnacleSteamLogit ?? row.steamLogitShift);
    if (direct !== null) return clampNum(direct, -1.5, 1.5);
    const delta = finite(row.pinnacleSteamDelta ?? row.steamDeltaProb ?? row.steamDelta);
    if (delta !== null) {
      const dir = String(row.steamDirection || "").toUpperCase();
      const signed = dir === "AWAY" ? -Math.abs(delta) : (dir === "HOME" ? Math.abs(delta) : delta);
      return clampNum(signed * 4, -1.5, 1.5);
    }
    return 0;
  }

  function residualFeatures(row, mode = "full") {
    const pM = priorForRow(row), pMod = row.modelHomeProb;
    if (pM === null || (mode !== "lean" && pMod === null)) return null;
    const ctx = row.contextSignals && typeof row.contextSignals === "object" ? row.contextSignals : {};
    const restEdge = finite(ctx.rest?.edgeHours ?? row.restEdgeHours);
    const b2b = (ctx.rest?.homeBackToBack ? 1 : 0) - (ctx.rest?.awayBackToBack ? 1 : 0);
    const b2bDiff = finite(row.b2bDiff) ?? b2b;
    if (mode === "lean") {
      return [
        clampNum((restEdge ?? 0) / 72, -1.5, 1.5),
        clampNum(b2bDiff ?? 0, -1, 1),
        steamLogitShift(row)
      ];
    }
    const travel = finite(row.travelMilesDiff ?? ctx.travel?.milesEdge);
    const lineup = finite(row.lineupDiff ?? ctx.lineups?.edge);
    const scratches = finite(row.lateScratchDiff ?? ctx.injuries?.edge);
    return [
      clampNum(logit(pMod) - logit(pM), -3, 3),
      clampNum((restEdge ?? 0) / 72, -1.5, 1.5),
      clampNum(b2bDiff ?? 0, -1, 1),
      clampNum((travel ?? 0) / 3000, -1, 1),
      clampNum(lineup ?? 0, -3, 3),
      clampNum(scratches ?? 0, -3, 3)
    ];
  }

  function fitResidualModel(rows, opts = {}) {
    const featureMode = opts.residualFeatureMode === "lean" ? "lean" : "full";
    const featureNames = featureMode === "lean" ? LEAN_RESIDUAL_FEATURE_NAMES : RESIDUAL_FEATURE_NAMES;
    const allData = [];
    const sharpData = [];
    for (const r of rows) {
      const pM = priorForRow(r);
      const f = residualFeatures(r, featureMode);
      if (pM === null || f === null) continue;
      const point = { zM: logit(pM), f, y: r.homeWon };
      allData.push(point);
      if (r.sharpHomeProb !== null && r.sharpHomeProb !== undefined) sharpData.push(point);
    }
    // Anchor residual training on Pinnacle no-vig closes when enough sharp
    // pairs exist; fall back to the best available market prior otherwise.
    const data = sharpData.length >= 12 ? sharpData : allData;
    const weights = new Array(1 + featureNames.length).fill(0);
    if (data.length < 12) return { weights, featureNames: [...featureNames], fitSamples: data.length, fitted: false, l2: 0 };
    const l2 = Math.max(0, finite(opts.residualL2) ?? 0.08);
    const iterations = Math.max(60, Math.min(400, Math.floor(finite(opts.residualIterations) ?? 220)));
    const lr = 0.2;
    for (let it = 0; it < iterations; it++) {
      const g = new Array(weights.length).fill(0);
      for (const d of data) {
        let score = weights[0] + d.zM;
        for (let j = 0; j < d.f.length; j++) score += weights[j + 1] * d.f[j];
        const err = sigmoid(score) - d.y;
        g[0] += err;
        for (let j = 0; j < d.f.length; j++) g[j + 1] += err * d.f[j];
      }
      const n = data.length;
      weights[0] = clampNum(weights[0] - lr * (g[0] / n), -1.5, 1.5);
      for (let j = 1; j < weights.length; j++) {
        weights[j] = clampNum(weights[j] - lr * (g[j] / n + l2 * weights[j]), -1.5, 1.5);
      }
    }
    return {
      weights: weights.map(w => Number(w.toFixed(6))),
      featureNames: [...featureNames],
      featureMode,
      fitSamples: data.length, fitted: true, l2
    };
  }

  function residualBaseLogit(row, model) {
    const pM = priorForRow(row);
    if (pM === null) return null;
    let score = logit(pM);
    const featureMode = model && model.featureMode === "lean" ? "lean" : "full";
    const f = residualFeatures(row, featureMode);
    if (!model || !model.fitted || !f) return score;
    score += model.weights[0] || 0;
    for (let j = 0; j < f.length; j++) score += (model.weights[j + 1] || 0) * f[j];
    return clampNum(score, -8, 8);
  }

  function fitPlattByGroup(rows, residualModel, opts = {}, baseFn = null) {
    const minGroup = Math.max(12, Math.floor(finite(opts.plattMinGroup) ?? 40));
    // A league needs 100 holdout rows before its own T/b is trusted. Before
    // that, shrink league T/b strongly toward its sport (or global) fit.
    const fullLeagueN = Math.max(minGroup, Math.floor(finite(opts.plattFullLeagueN) ?? 100));
    const data = [];
    const baseLogitFn = typeof baseFn === "function" ? baseFn : (r) => residualBaseLogit(r, residualModel);
    for (const r of rows) {
      const z = baseLogitFn(r);
      if (z !== null) data.push({ z, y: r.homeWon, league: r.league, sport: r.sport });
    }
    const fitSubset = (list) => fitPlattData(list.map(d => ({ z: d.z, y: d.y })), opts);
    const global = fitSubset(data);
    const shrink = (child, parent, alpha) => {
      if (!child || !child.fitted) return child;
      const base = parent && parent.fitted ? parent : { temp: 1, bias: 0 };
      const a = clampNum(Number.isFinite(alpha) ? alpha : 0, 0, 1);
      return {
        ...child,
        temp: Number((base.temp + a * (child.temp - base.temp)).toFixed(4)),
        bias: Number((base.bias + a * (child.bias - base.bias)).toFixed(4)),
        rawTemp: child.temp,
        rawBias: child.bias,
        shrinkAlpha: Number(a.toFixed(3)),
        parent: parent && parent.fitted ? (parent === global ? "global" : "sport") : "prior"
      };
    };
    const groupsFor = (keyFn) => {
      const groups = new Map();
      for (const d of data) {
        const key = keyFn(d);
        if (!key) continue;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(d);
      }
      return groups;
    };
    const sports = {};
    for (const [key, list] of groupsFor(d => d.sport)) {
      if (list.length < minGroup) continue;
      const own = fitSubset(list);
      // Strong shrinkage toward global (T,b): with ~340 games, free per-sport
      // fits overfit badly. A sport needs ~2x fullLeagueN rows to move freely.
      const alpha = list.length / (list.length + 2 * fullLeagueN);
      sports[key] = shrink(own, global, alpha);
    }
    const leagues = {};
    for (const [key, list] of groupsFor(d => d.league)) {
      if (list.length < minGroup) continue;
      const own = fitSubset(list);
      const parent = sports[list[0]?.sport] || global;
      const alpha = Math.pow(clampNum(list.length / fullLeagueN, 0, 1), 2);
      leagues[key] = shrink(own, parent, alpha);
    }
    return {
      global,
      leagues,
      sports,
      minGroup,
      fullLeagueN,
      fitSamples: data.length
    };
  }

  function applyPlattGroup(z, row, cal) {
    if (z === null) return null;
    const lg = cal && cal.leagues ? cal.leagues[row.league] : null;
    const sp = cal && cal.sports ? cal.sports[row.sport] : null;
    const chosen = [lg, sp, cal && cal.global].find(c => c && c.fitted) || { temp: 1, bias: 0 };
    return sigmoid(chosen.temp * z + chosen.bias);
  }

  function evaluateCandidate(rows, cand, opts = {}) {
    const split = opts.split || splitChronological(rows, opts.trainFraction);
    const isLean = cand.mode === "residual_lean";
    const isResidual = cand.mode === "residual" || isLean;
    let cal;
    let predict;
    if (isResidual) {
      const residualModel = fitResidualModel(split.train, { ...opts, residualFeatureMode: isLean ? "lean" : "full" });
      const platt = fitPlattByGroup(split.train, residualModel, opts);
      cal = { type: isLean ? "lean-pinnacle-residual" : "residual-market-prior", residualModel, platt, temp: platt.global.temp, bias: platt.global.bias };
      predict = (row) => applyPlattGroup(residualBaseLogit(row, residualModel), row, platt);
    } else if (cand.calibration === "platt_hier") {
      // Hierarchical L2-regularized temperature scaling: per-sport T is shrunk
      // toward the global T. Nothing is written back to production calibration.
      const baseFn = (row) => baseLogit(row, cand);
      const platt = fitPlattByGroup(split.train, null, opts, baseFn);
      cal = { type: "hierarchical-temperature", platt, temp: platt.global.temp, bias: platt.global.bias };
      predict = (row) => applyPlattGroup(baseFn(row), row, platt);
    } else {
      cal = cand.calibration === "fit" ? fitPlatt(split.train, cand, opts) : { temp: 1, bias: 0, fitSamples: 0, fitted: false };
      predict = (row) => {
        const z = baseLogit(row, cand);
        if (z === null) return null;
        return sigmoid(cal.temp * z + cal.bias);
      };
    }
    const holdout = [];
    for (const r of split.holdout) {
      const p = predict(r);
      if (p !== null && Number.isFinite(p)) holdout.push({ row: r, p });
    }
    const minTotal = Math.max(2, Math.floor(finite(opts.minTotal) ?? 200));
    const minHoldout = Math.max(2, Math.floor(finite(opts.minHoldout) ?? 60));
    const preds = holdout.map(h => h.p);
    const ys = holdout.map(h => h.row.homeWon);
    const n = holdout.length;
    const metrics = {
      trainRows: split.train.length,
      holdoutRows: n,
      brier: n ? Number((holdout.reduce((s, h) => s + brier(h.row.homeWon, h.p), 0) / n).toFixed(4)) : null,
      logLoss: n ? Number((holdout.reduce((s, h) => s + logLoss(h.row.homeWon, h.p), 0) / n).toFixed(4)) : null,
      ece: ece(preds, ys, 10),
      calibration: isResidual
        ? { ...cal, residualModel: { fitted: cal.residualModel.fitted, fitSamples: cal.residualModel.fitSamples, weights: cal.residualModel.weights, featureNames: cal.residualModel.featureNames } }
        : { ...cal }
    };
    const gate = {
      passed: false,
      minTotal,
      minHoldout,
      totalRows: rows.length,
      holdoutRows: n,
      reasons: []
    };
    if (rows.length < minTotal) gate.reasons.push(`total sample ${rows.length} < ${minTotal}`);
    if (n < minHoldout) gate.reasons.push(`holdout sample ${n} < ${minHoldout}`);
    gate.samplesPassed = gate.reasons.length === 0;
    return { id: cand.id, label: cand.label || cand.id, config: { ...cand }, metrics, gate, _holdout: holdout };
  }

  function pairedStats(incumbentHoldout, candidateHoldout) {
    const incMap = new Map(incumbentHoldout.map(h => [h.row.index, h]));
    const diffs = [];
    for (const h of candidateHoldout) {
      const inc = incMap.get(h.row.index);
      if (!inc) continue;
      diffs.push(logLoss(h.row.homeWon, inc.p) - logLoss(h.row.homeWon, h.p));
    }
    const ci = SU.pairedDiffCi(diffs);
    if (!ci.n) return { n: 0, meanImprovement: null, se: null, tStat: null, pValue: null, ci95: [null, null] };
    const degenerate = ci.n < 2 || ci.se === null || ci.se <= 0 || ci.pValue === null;
    return {
      n: ci.n,
      meanImprovement: ci.mean === null ? null : Number(ci.mean.toFixed(5)),
      se: ci.se === null ? null : Number(ci.se.toFixed(5)),
      tStat: degenerate || ci.tStat === null ? null : Number(ci.tStat.toFixed(3)),
      pValue: degenerate ? null : Number(ci.pValue.toFixed(5)),
      ci95: ci.ci95.map(v => v === null ? null : Number(v.toFixed(5)))
    };
  }

  // Benjamini-Hochberg adjusted q-values; input array of {id, pValue}.
  function bhAdjust(entries) {
    const valid = entries.filter(e => e && Number.isFinite(e.pValue)).map(e => ({ ...e }));
    valid.sort((a, b) => a.pValue - b.pValue);
    const m = valid.length;
    let running = 1;
    for (let i = m - 1; i >= 0; i--) {
      const q = Math.min(running, (valid[i].pValue * m) / (i + 1));
      running = q;
      valid[i].qValue = Number(Math.min(1, q).toFixed(5));
    }
    const out = new Map(valid.map(v => [v.id, v.qValue]));
    return out;
  }

  function sharpClvSummary(rows) {
    const values = (Array.isArray(rows) ? rows : []).map(r => finite(r && r.sharpClvPct)).filter(v => v !== null);
    const ci = SU.meanCi95(values);
    return {
      n: ci.n,
      meanPct: ci.mean === null ? null : Number(ci.mean.toFixed(4)),
      ciLowPct: ci.low === null ? null : Number(ci.low.toFixed(4)),
      ciHighPct: ci.high === null ? null : Number(ci.high.toFixed(4))
    };
  }

  function buildPaperGate(candidate, rows) {
    const reasons = [];
    const ci = candidate && candidate.paired && Array.isArray(candidate.paired.ci95) ? candidate.paired.ci95 : [null, null];
    if (!candidate) reasons.push("no residual candidate evaluated");
    else {
      if (!(candidate.gate && candidate.gate.passed)) {
        const why = candidate.gate && Array.isArray(candidate.gate.reasons) && candidate.gate.reasons.length
          ? candidate.gate.reasons.join("; ") : "shadow gates not passed";
        reasons.push(why);
      }
      if (!(Number.isFinite(Number(ci[0])) && Number(ci[0]) > 0)) {
        reasons.push("out-of-sample log-loss improvement 95% CI is not strictly above zero");
      }
    }
    const clv = sharpClvSummary(rows);
    if (!(clv.n > 0)) reasons.push("sharp CLV sample is empty");
    else if (!(Number.isFinite(Number(clv.ciLowPct)) && Number(clv.ciLowPct) > 0)) {
      reasons.push("sharp-CLV 95% CI is not strictly above zero");
    }
    return {
      eligible: reasons.length === 0,
      paperOnly: true,
      modelWeightRange: [0, 0.15],
      kellyMode: "paper",
      oosLogLossImprovementCi: ci,
      oosLogLossMeanImprovement: candidate && candidate.paired ? candidate.paired.meanImprovement : null,
      sharpClv: clv,
      reasons
    };
  }

  function runShadowNormalized(rows, opts = {}, includeSegments = true) {
    const alpha = Number.isFinite(Number(opts.alpha)) ? Math.min(0.5, Math.max(0.001, Number(opts.alpha))) : 0.10;
    const eceMax = Number.isFinite(Number(opts.eceMax)) ? Number(opts.eceMax) : 0.06;
    const candidates = Array.isArray(opts.candidates) && opts.candidates.length ? opts.candidates : DEFAULT_CANDIDATES;
    const incumbent = Object.assign({}, DEFAULT_INCUMBENT, opts.incumbent || {});
    const split = splitChronological(rows, opts.trainFraction);
    const evalOpts = { ...opts, split };
    const incumbentRes = evaluateCandidate(rows, incumbent, evalOpts);
    const results = candidates.map(c => {
      const er = evaluateCandidate(rows, c, evalOpts);
      const paired = pairedStats(incumbentRes._holdout, er._holdout);
      return { ...er, paired };
    });
    const qMap = bhAdjust(results.map(r => ({ id: r.id, pValue: r.paired.pValue })));
    for (const r of results) {
      r.qValue = qMap.has(r.id) ? qMap.get(r.id) : null;
      const gate = r.gate;
      if (gate.samplesPassed) {
        if (!(r.metrics.logLoss < incumbentRes.metrics.logLoss)) gate.reasons.push("holdout log-loss did not beat incumbent");
        if (!(r.paired.meanImprovement > 0)) gate.reasons.push("paired log-loss improvement is not positive");
        if (r.qValue === null || r.qValue > alpha) gate.reasons.push(`FDR q=${r.qValue === null ? "n/a" : r.qValue} > ${alpha}`);
        const eceLimit = eceMax;
        if (r.metrics.ece === null || r.metrics.ece > eceLimit) gate.reasons.push(`holdout ECE ${r.metrics.ece} > ${eceLimit.toFixed(4)}`);
        gate.passed = gate.reasons.length === 0;
      }
    }
    const gated = results.filter(r => r.gate.passed).sort((a, b) => b.paired.meanImprovement - a.paired.meanImprovement);
    const champion = gated[0] || null;
    const promotion = {
      promote: Boolean(champion),
      championId: champion ? champion.id : null,
      reason: champion
        ? `${champion.label} beat the incumbent on chronological holdout (paired log-loss +${champion.paired.meanImprovement}, q=${champion.qValue}, ECE ${champion.metrics.ece}).`
        : (rows.length < (Math.max(2, Math.floor(finite(opts.minTotal) ?? 200)))
          ? `Hold: ${rows.length} labeled games is below the ${Math.max(2, Math.floor(finite(opts.minTotal) ?? 200))}-game gate.`
          : "Hold: no candidate passed all shadow gates (holdout log-loss, paired improvement, BH-FDR q and ECE)."),
      manualReviewRequired: true
    };
    const strip = (r) => ({
      id: r.id, label: r.label, config: r.config, metrics: r.metrics, gate: r.gate,
      paired: r.paired, qValue: r.qValue,
      holdoutPredictions: r._holdout.length
    });
    const residual = results.find(r => r.id === RESIDUAL_CANDIDATE.id) || results[0] || null;
    const segments = includeSegments ? evaluateSegments(rows, opts) : [];
    return {
      schema: "model-shadow-challenge-v1",
      generatedAt: Date.now(),
      method: "chronological-70-30-holdout-shadow-no-auto-promotion",
      totalRows: rows.length,
      skippedUnpairedRows: opts.__skippedUnpairedRows || 0,
      trainRows: split.train.length,
      holdoutRows: split.holdout.length,
      alpha,
      eceMax,
      incumbent: strip(incumbentRes),
      candidates: results.map(strip),
      promotion,
      paperGate: buildPaperGate(residual, rows),
      segments,
      note: "Shadow evaluation only. Production weights are not changed automatically. Paper mode only until both log-loss and sharp-CLV 95% CIs are strictly above zero."
    };
  }

  function evaluateSegments(rows, opts = {}) {
    const minRows = Math.max(5, Math.floor(finite(opts.minSegmentRows) ?? 20));
    const maxSegments = Math.max(1, Math.floor(finite(opts.maxSegments) ?? 24));
    const alpha = Number.isFinite(Number(opts.alpha)) ? Math.min(0.5, Math.max(0.001, Number(opts.alpha))) : 0.10;
    const groups = new Map();
    for (const r of rows) {
      const key = `${r.sport || "unknown"}|${r.league || "UNKNOWN"}|${r.market || "moneyline"}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const chosen = [...groups.entries()].filter(([, list]) => list.length >= minRows)
      .sort((a, b) => b[1].length - a[1].length).slice(0, maxSegments);
    const segOpts = {
      ...opts,
      // Keep the same sample floor as the pooled gate; small leagues stay HOLD.
      minTotal: Math.max(2, Math.floor(finite(opts.minSegmentTotal) ?? finite(opts.minTotal) ?? 200)),
      minHoldout: Math.max(2, Math.floor(finite(opts.minSegmentHoldout) ?? finite(opts.minHoldout) ?? 60)),
      candidates: [RESIDUAL_CANDIDATE]
    };
    delete segOpts.incumbent;
    const results = chosen.map(([key, list]) => {
      const res = runShadowNormalized(list, segOpts, false);
      const cand = res.candidates.find(c => c.id === RESIDUAL_CANDIDATE.id) || res.candidates[0] || null;
      const [sport, league, market] = key.split("|");
      return {
        key, sport, league, market,
        rows: list.length,
        trainRows: res.trainRows,
        holdoutRows: res.holdoutRows,
        incumbent: res.incumbent,
        candidate: cand,
        paired: cand ? cand.paired : null,
        gate: cand ? cand.gate : null,
        qValue: null,
        paperGate: buildPaperGate(cand, list),
        _list: list
      };
    });
    const qMap = bhAdjust(results.map(r => ({ id: r.key, pValue: r.candidate && r.candidate.paired ? r.candidate.paired.pValue : null })));
    for (const r of results) {
      r.qValue = qMap.has(r.key) ? qMap.get(r.key) : null;
      if (r.gate && r.gate.passed && r.qValue !== null && r.qValue > alpha) {
        r.gate.passed = false;
        r.gate.reasons.push(`segment FDR q=${r.qValue} > ${alpha}`);
      }
      r.paperGate = buildPaperGate(r.candidate, r._list);
      delete r._list;
    }
    return results;
  }

  function rowsSignature(rows) {
    let h = 2166136261 >>> 0;
    const mix = (str) => { for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } };
    for (const r of (Array.isArray(rows) ? rows : [])) {
      if (!r) continue;
      mix(`${r.league || ""}|${r.sport || ""}|${r.market || ""}|${r.startTimestamp ?? ""}|${r.homeWon}|${r.marketHomeProb ?? ""}|${r.modelHomeProb ?? ""}|${r.sharpHomeProb ?? ""}|${r.sharpClvPct ?? ""}|${r.restEdgeHours ?? ""}|${r.b2bDiff ?? ""};`);
    }
    return `r${rows.length}:${h >>> 0}`;
  }

  function runShadowChallenge(input, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const detailed = normalizeRowsDetailed(input);
    const normalizedRows = detailed.rows;
    const includeSegments = opts.includeSegments !== false;
    // A shadow challenge needs paired model and market probabilities on every row.
    const rows = normalizedRows.filter(r => r.marketHomeProb !== null && r.modelHomeProb !== null);
    const unpaired = normalizedRows.filter(r => r.marketHomeProb === null || r.modelHomeProb === null);
    const out = runShadowNormalized(rows, { ...opts, __skippedUnpairedRows: unpaired.length }, includeSegments);
    const samples = detailed.rejectedSamples.slice();
    for (const r of unpaired) {
      if (samples.length >= 3) break;
      samples.push({
        index: r.index, id: null,
        reason: r.marketHomeProb === null ? "unpaired: marketProb missing/outside 0-1" : "unpaired: modelProb missing/outside 0-1",
        fields: ["sport", "league", "market", "startTimestamp", "homeWon", "marketHomeProb", "modelHomeProb"]
      });
    }
    out.rejectionSamples = samples.slice(0, 3);
    out.rejectCounts = { ...detailed.rejectCounts, ...(unpaired.length ? { unpaired: unpaired.length } : {}) };
    out.totalInputRows = detailed.totalInputRows;
    out.skippedRejectedRows = Math.max(0, detailed.totalInputRows - normalizedRows.length);
    return out;
  }

  function runLeagueMarketEvaluation(input, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const normalized = normalizeRows(input);
    const rows = normalized.filter(r => r.marketHomeProb !== null && r.modelHomeProb !== null);
    return {
      schema: "league-market-shadow-v1",
      generatedAt: Date.now(),
      totalRows: rows.length,
      skippedUnpairedRows: normalized.length - rows.length,
      segments: evaluateSegments(rows, opts),
      paperGate: buildPaperGate((() => {
        const res = runShadowNormalized(rows, { ...opts, candidates: [RESIDUAL_CANDIDATE] }, false);
        return res.candidates[0] || null;
      })(), rows),
      note: "Each league/market is evaluated separately. Paper mode stays locked unless out-of-sample log-loss and sharp-CLV 95% CIs are both strictly above zero."
    };
  }

  function rowsFromBacktest(bt) {
    if (!bt || typeof bt !== "object") return [];
    const src = Array.isArray(bt.evaluatedGames) ? bt.evaluatedGames
      : (Array.isArray(bt.evaluatedRows) ? bt.evaluatedRows : []);
    return normalizeRows(src);
  }

  function isFinalGame(g) {
    if (!g) return false;
    if (g.completed === true) return true;
    const st = String(g.statusState || g.status || "").toLowerCase();
    return st === "post" || st === "final" || st === "completed" || /\b(final|completed|full time)\b/.test(st);
  }

  function devigHome(homeMl, awayMl) {
    const prob = (v) => {
      const n = finite(v);
      if (n === null || Math.abs(n) < 100) return null;
      return n > 0 ? 100 / (n + 100) : -n / (-n + 100);
    };
    const h = prob(homeMl), a = prob(awayMl);
    if (h === null || a === null || !(h > 0) || !(a > 0)) return null;
    const sum = h + a;
    if (!(sum > 0.5 && sum < 1.5)) return null;
    return h / sum;
  }

  function oddsFromSnapshot(snap, rec) {
    const close = rec && rec.close && typeof rec.close === "object" ? rec.close : null;
    const open = rec && rec.open && typeof rec.open === "object" ? rec.open : null;
    const primary = rec && rec.primary && typeof rec.primary === "object" ? rec.primary : null;
    const pairs = [
      [snap && snap.closeHomeMl, snap && snap.closeAwayMl],
      [close && close.homeMl, close && close.awayMl],
      [snap && snap.openHomeMl, snap && snap.openAwayMl],
      [open && open.homeMl, open && open.awayMl],
      [primary && primary.homeMl, primary && primary.awayMl]
    ];
    for (const [h, a] of pairs) {
      const p = devigHome(h, a);
      if (p !== null) return p;
    }
    return null;
  }

  /**
   * Build labeled shadow rows from live state without running a backtest:
   * completed recap/scoreboard games plus odds-archive records that carry a
   * final score and a pregame market price, paired with a pregame model
   * probability saved in pregameSnapshots/marketSteamHistory (or on the row).
   * Games without a saved pregame model probability stay unpaired and are
   * skipped rather than guessed after the result.
   */
  function rowsFromLiveState(state, opts = {}) {
    const s = state && typeof state === "object" ? state : {};
    const snaps = s.pregameSnapshots && typeof s.pregameSnapshots === "object" ? s.pregameSnapshots : {};
    const steam = s.marketSteamHistory && typeof s.marketSteamHistory === "object" ? s.marketSteamHistory : {};
    const snapshotFor = (id) => snaps[id] || steam[id] || snaps[String(id)] || steam[String(id)] || null;
    const picked = new Map();
    const consider = (raw) => {
      if (!raw || nf(raw.marketHomeProb) === null || nf(raw.modelHomeProb) === null) return;
      const key = `${raw.eventId ?? raw.id ?? ""}|${String(raw.market || "moneyline").toLowerCase()}`;
      const prior = picked.get(key);
      if (!prior || (nf(raw.sharpHomeProb) !== null && nf(prior.sharpHomeProb) === null)) picked.set(key, raw);
    };
    const games = Array.isArray(s.scores) ? s.scores : [];
    for (const g of games) {
      if (!g || typeof g !== "object" || !isFinalGame(g)) continue;
      const hs = finite(g.homeScore), as = finite(g.awayScore);
      if (hs === null || as === null || hs === as) continue;
      const id = g.id ?? g.espnEventId;
      if (id === undefined || id === null) continue;
      const snap = snapshotFor(id);
      const marketHomeProb = oddsFromSnapshot(snap, g);
      const modelHomeProb = nf(snap?.modelProbHome ?? g.modelProbHome ?? g.modelHomeProb ?? g.mlHomeProb ?? g.homeWinProb);
      consider({
        eventId: String(id), sport: g.sport, league: g.league || g.espnLeague,
        market: "moneyline", startTimestamp: g.startTimestamp ?? g.dateMs ?? g.date,
        homeWon: hs > as ? 1 : 0, marketHomeProb, modelHomeProb,
        sharpHomeProb: nf(snap?.sharpHomeProb ?? g.sharpHomeProb),
        sharpClvPct: finite(g.sharpClvPct),
        source: "live-snapshot",
        contextSignals: g.contextSignals || null
      });
    }
    const records = Array.isArray(s._archiveRecords) ? s._archiveRecords : [];
    for (const rec of records) {
      if (!rec || typeof rec !== "object" || !rec.completed) continue;
      const hs = finite(rec.homeScore), as = finite(rec.awayScore);
      if (hs === null || as === null || hs === as) continue;
      const id = rec.eventId ?? rec.archiveId;
      if (id === undefined || id === null) continue;
      const snap = snapshotFor(id);
      const marketHomeProb = oddsFromSnapshot(snap, rec);
      const modelHomeProb = nf(rec.modelProbHome ?? snap?.modelProbHome);
      consider({
        eventId: String(id), sport: rec.sport, league: rec.league,
        market: "moneyline", startTimestamp: rec.startTimestamp,
        homeWon: hs > as ? 1 : 0, marketHomeProb, modelHomeProb,
        sharpHomeProb: nf(rec.sharpHomeProb ?? snap?.sharpHomeProb),
        sharpClvPct: finite(rec.sharpClvPct),
        source: "odds-archive"
      });
    }
    return normalizeRows([...picked.values()]);
  }

  function _teamKey(v) {
    return String(v || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }
  function _metricRow(id, label, samples, note = "") {
    const n = samples.length;
    if (!n) return { id, label, sampleCount: 0, accuracy: null, brier: null, logLoss: null, note };
    let hits = 0, brierSum = 0, llSum = 0;
    for (const s of samples) {
      const p = clampProb(s.p);
      if ((p >= 0.5) === (s.y === 1)) hits++;
      brierSum += brier(s.y, p);
      llSum += logLoss(s.y, p);
    }
    return {
      id, label, sampleCount: n,
      accuracy: Number((hits / n).toFixed(4)),
      brier: Number((brierSum / n).toFixed(4)),
      logLoss: Number((llSum / n).toFixed(4)),
      note
    };
  }
  function gbdtOffProb(row) {
    if (!row || typeof row !== "object") return null;
    const direct = nf(row.eloOnlyHomeProb ?? row.gbdtOffHomeProb ?? row.gbdtOffProb);
    if (direct !== null) return direct;
    const g = nf(row.glicko2HomeProb), m = nf(row.movEloHomeProb);
    if (g !== null && m !== null) return sigmoid((logit(g) + logit(m)) / 2);
    return g !== null ? g : m;
  }

  /**
   * Read-only shadow comparison of the GBDT model against a Glicko-2 + MOV-Elo
   * only model on the same chronological split. Nothing is promoted.
   */
  function evaluateGbdtOffShadow(input, opts = {}) {
    const o = opts && typeof opts === "object" ? opts : {};
    const rows = normalizeRows(input);
    const pairedRows = [];
    for (const r of rows) {
      const off = gbdtOffProb(r);
      if (off !== null && r.marketHomeProb !== null && r.modelHomeProb !== null) pairedRows.push({ full: r, off });
    }
    if (pairedRows.length < 2) {
      return { schema: "gbdt-off-shadow-v1", generatedAt: Date.now(), available: false, readOnly: true, autoPromote: false, rows: pairedRows.length, note: "No rows with a Glicko-2/MOV-Elo only probability." };
    }
    const fullRows = pairedRows.map(p => p.full);
    const offRows = pairedRows.map(p => ({ ...p.full, modelHomeProb: p.off }));
    const split = splitChronological(fullRows, o.trainFraction);
    const evalOpts = { ...o, split };
    const incumbentCand = Object.assign({}, DEFAULT_INCUMBENT, { id: "incumbent", label: "Incumbent (15% model)" });
    const offCand = { id: "gbdt_off", label: "GBDT-off (Glicko-2 + MOV-Elo only)", blendWeight: 0.15, shrinkToMarket: 0, calibration: "none" };
    const inc = evaluateCandidate(fullRows, incumbentCand, evalOpts);
    const off = evaluateCandidate(offRows, offCand, evalOpts);
    const paired = pairedStats(inc._holdout, off._holdout);
    const delta = (a, b) => (a === null || a === undefined || b === null || b === undefined) ? null : Number((a - b).toFixed(4));
    return {
      schema: "gbdt-off-shadow-v1", generatedAt: Date.now(), available: true, readOnly: true, autoPromote: false,
      rows: pairedRows.length, trainRows: split.train.length, holdoutRows: split.holdout.length,
      incumbent: { id: inc.id, label: inc.label, metrics: inc.metrics },
      gbdtOff: { id: off.id, label: off.label, metrics: off.metrics },
      paired,
      deltas: {
        logLoss: delta(off.metrics.logLoss, inc.metrics.logLoss),
        ece: delta(off.metrics.ece, inc.metrics.ece),
        brier: delta(off.metrics.brier, inc.metrics.brier)
      },
      note: "Read-only shadow comparison on the same chronological split. Negative log-loss/ece delta means dropping GBDT helps. No automatic promotion."
    };
  }

  /**
   * Read-only benchmark rows for external models/datasets and the hierarchical
   * temperature challenger. Nothing is promoted; rows only report orthogonal
   * Brier / Log-Loss next to the Glicko-2 67.1% incumbent baseline.
   */
  function benchmarkExternalModels(input = {}) {
    const games = Array.isArray(input.games) ? input.games : [];
    const finalGames = games.filter(g => g && (g.completed === true || /post|final|completed|full time/i.test(String(g.statusState || g.status || ""))));
    const byTeam = new Map();
    for (const g of finalGames) {
      const hs = finite(g.homeScore), as = finite(g.awayScore);
      if (hs === null || as === null) continue;
      const rec = { g, hs, as };
      for (const t of [g.homeFull, g.home, g.homeTeam?.displayName, g.awayFull, g.away, g.awayTeam?.displayName]) {
        const k = _teamKey(t); if (k && !byTeam.has(k)) byTeam.set(k, rec);
      }
    }
    const bbSamples = [];
    for (const p of (Array.isArray(input.betBetterPredictions) ? input.betBetterPredictions : [])) {
      if (!p || typeof p !== "object") continue;
      let prob = finite(p.win_prob ?? p.winProb ?? p.winProbability ?? p.modelProbability ?? p.probability);
      if (prob === null) continue;
      if (prob > 1 && prob <= 100) prob = prob / 100;
      if (!(prob > 0 && prob < 1)) continue;
      let y = null;
      const pickKey = _teamKey(p.team || p.pick || p.selection);
      const rec = pickKey ? byTeam.get(pickKey) : null;
      if (rec) {
        const homeKeys = [rec.g.homeFull, rec.g.home, rec.g.homeTeam?.displayName, rec.g.awayFull, rec.g.away, rec.g.awayTeam?.displayName].map(_teamKey);
        const pickedHome = homeKeys.slice(0, 3).includes(pickKey);
        if (rec.hs !== rec.as) y = ((rec.hs > rec.as) === pickedHome) ? 1 : 0;
      } else if (p.won === true || p.hit === true || p.result === "WIN") y = 1;
      else if (p.won === false || p.hit === false || p.result === "LOSS") y = 0;
      if (y !== null) bbSamples.push({ y, p: prob });
    }
    const dvSamples = [];
    const sources = [...(Array.isArray(input.dataverseGames) ? input.dataverseGames : []), ...(Array.isArray(input.archiveRecords) ? input.archiveRecords : [])];
    const seen = new Set();
    for (const rec of sources) {
      if (!rec || typeof rec !== "object") continue;
      const bench = rec.dataverseBenchmark || rec;
      const hs = finite(rec.homeScore), as = finite(rec.awayScore);
      if (hs === null || as === null || hs === as) continue;
      const id = String(rec.gameId || rec.eventId || rec.id || `${rec.matchup || ""}|${rec.startTimestamp || ""}`);
      if (seen.has(id)) continue;
      seen.add(id);
      const line = (bench.closing || bench.close || bench) || {};
      const hMl = finite(line.homeMl ?? line.home), aMl = finite(line.awayMl ?? line.away);
      const pHome = hMl !== null && aMl !== null && Math.abs(hMl) >= 100 && Math.abs(aMl) >= 100 ? devigHome(hMl, aMl) : null;
      if (pHome === null) continue;
      dvSamples.push({ y: hs > as ? 1 : 0, p: pHome });
    }
    const rows = [];
    const shadowCandidates = input.shadowResult && Array.isArray(input.shadowResult.candidates) ? input.shadowResult.candidates : [];
    const shadowRow = (c, label) => {
      if (!c || !c.metrics) return;
      rows.push({
        id: c.id, label,
        sampleCount: c.metrics.holdoutRows ?? null, accuracy: null,
        brier: c.metrics.brier ?? null, logLoss: c.metrics.logLoss ?? null,
        ece: c.metrics.ece ?? null,
        note: c.metrics.calibration && Number.isFinite(Number(c.metrics.calibration.bias)) ? `b=${Number(c.metrics.calibration.bias).toFixed(4)}` : ""
      });
    };
    shadowRow(shadowCandidates.find(c => c.id === "market_anchor"), "Market Anchor (10% model) benchmark");
    shadowRow(shadowCandidates.find(c => c.id === "hier_temp_15"), "Hierarchical L2 temperature (shadow)");
    shadowRow(shadowCandidates.find(c => c.id === "lean_pinnacle_residual"), "Lean Pinnacle-prior residual (rest/B2B + steam)");
    const gbdtOff = input.gbdtOffShadow && input.gbdtOffShadow.available ? input.gbdtOffShadow : null;
    if (gbdtOff && gbdtOff.gbdtOff && gbdtOff.gbdtOff.metrics) {
      const gm = gbdtOff.gbdtOff.metrics;
      rows.push({
        id: "gbdt_off", label: "GBDT-off (Glicko-2 + MOV-Elo only)",
        sampleCount: gm.holdoutRows ?? gbdtOff.rows ?? null, accuracy: null,
        brier: gm.brier ?? null, logLoss: gm.logLoss ?? null, ece: gm.ece ?? null,
        note: `ΔLL ${gbdtOff.deltas && gbdtOff.deltas.logLoss !== null ? gbdtOff.deltas.logLoss : "—"} · ΔECE ${gbdtOff.deltas && gbdtOff.deltas.ece !== null ? gbdtOff.deltas.ece : "—"}`
      });
    }
    rows.push(_metricRow("betbetter", "BetBetter predictions", bbSamples, "settled predictions linked to final scores"));
    rows.push(_metricRow("sportsdataverse", "Sportsdataverse games", dvSamples, "de-vigged close vs final result"));
    const gk = input.glicko2 && Number(input.glicko2.count) > 0 ? input.glicko2 : null;
    const incumbentAccuracy = finite(input.incumbentAccuracy) ?? (gk ? Number((gk.correct / gk.count).toFixed(4)) : 0.671);
    const incumbent = {
      id: "incumbent", label: "Glicko-2 incumbent", accuracy: incumbentAccuracy,
      brier: finite(input.incumbentBrier), logLoss: finite(input.incumbentLogLoss)
    };
    for (const r of rows) {
      r.accuracyDelta = r.accuracy !== null && incumbent.accuracy !== null ? Number((r.accuracy - incumbent.accuracy).toFixed(4)) : null;
      r.brierDelta = r.brier !== null && incumbent.brier !== null ? Number((r.brier - incumbent.brier).toFixed(4)) : null;
      r.logLossDelta = r.logLoss !== null && incumbent.logLoss !== null ? Number((r.logLoss - incumbent.logLoss).toFixed(4)) : null;
      r.shadowOnly = true;
    }
    return { schema: "external-benchmark-v1", generatedAt: Date.now(), incumbent, rows, readOnly: true };
  }

  return Object.freeze({
    benchmarkExternalModels,
    DEFAULT_CANDIDATES,
    DEFAULT_INCUMBENT,
    RESIDUAL_CANDIDATE,
    LEAN_RESIDUAL_FEATURE_NAMES,
    DEFAULT_MODEL_WEIGHT: 0.15,
    normalizeRows,
    normalizeRowsDetailed,
    splitChronological,
    fitPlatt,
    evaluateCandidate,
    pairedStats,
    bhAdjust,
    fitResidualModel,
    evaluateGbdtOffShadow,
    residualBaseLogit,
    fitPlattByGroup,
    applyPlattGroup,
    buildPaperGate,
    runShadowChallenge,
    runLeagueMarketEvaluation,
    rowsFromBacktest,
    rowsFromLiveState,
    rowsSignature
  });
});
