/* ═══════════════════════════════════════════════════════════════════════
 * forward-test.js — Pre-Registered Pregame Prediction Log (UMD)
 *
 * Developer Notes:
 * - Freezes model parameters and logs timestamped predictions strictly
 *   before kickoff. Records are hash-chained with the same SHA-256 chain
 *   implementation used by research-audit.js.
 * - Pregame records cannot be edited after append: appending recomputes the
 *   chain and verifyLog detects tampering.
 * - Exports to the repository's sports-research-audit-v1 bundle schema.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./stats-utils.js"), require("./research-audit.js"));
  } else {
    root.ForwardTest = factory(root.StatsUtils, root.ResearchAudit);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(SU, RA) {
  "use strict";
  if (!SU) throw new Error("forward-test.js requires stats-utils.js");
  if (!RA || typeof RA.computeHashChain !== "function") throw new Error("forward-test.js requires research-audit.js");

  const SCHEMA = "sports-forward-freeze-v1";
  const STORAGE_KEY = "sa_forward_predictions_v1";
  const MARKET = "moneyline-two-way";
  const EVIDENCE_MIN_GAMES = 500;
  const GATE_CLV_MIN_BETS = 300;
  const GATE_LOG_LOSS_MIN_BETS = 300;
  const GATE_ROI_MIN_BETS = 1000;
  const GATE_SLIPPAGE_PCT = 0.5;
  const GATE_FDR_ALPHA = 0.05;
  const GATE_DSR_THRESHOLD = 0.95;

  function roundOrNull(v, digits = 6) {
    const n = SU.finite(v);
    return n === null ? null : Number(n.toFixed(digits));
  }

  /** Never call the model proven unless the sample floor passes, the paired
   * Brier improvement 95% CI sits strictly above zero, and the CLV 95% CI sits
   * strictly above zero. */
  function classifyEvidence(input = {}) {
    const n = Math.max(0, Math.floor(SU.finite(input.pairedGames) ?? 0));
    const floorRaw = SU.finite(input.minGames);
    const floor = Math.max(1, Math.floor(floorRaw ?? EVIDENCE_MIN_GAMES));
    const ci = input.brierImprovement && typeof input.brierImprovement === "object" ? input.brierImprovement : {};
    const lowRaw = SU.finite(ci.low ?? (Array.isArray(ci.ci95) ? ci.ci95[0] : null));
    const highRaw = SU.finite(ci.high ?? (Array.isArray(ci.ci95) ? ci.ci95[1] : null));
    const mean = SU.finite(ci.mean);
    const clv = input.clv && typeof input.clv === "object" ? input.clv : null;
    const clvN = clv ? Math.max(0, Math.floor(SU.finite(clv.n) ?? 0)) : 0;
    const clvLowRaw = clv ? SU.finite(clv.low ?? clv.ciLow ?? (Array.isArray(clv.ci95) ? clv.ci95[0] : null)) : null;
    const clvHighRaw = clv ? SU.finite(clv.high ?? clv.ciHigh ?? (Array.isArray(clv.ci95) ? clv.ci95[1] : null)) : null;
    const clvMean = clv ? SU.finite(clv.mean ?? clv.meanPct) : null;
    const reasons = [];
    if (n < floor) reasons.push(`paired sample ${n}/${floor} games`);
    // Shared check for the Brier and CLV confidence gates.
    const gateReason = (label, low, high, avg, opts = {}) => {
      if (low === null || high === null) return `${label} 95% CI unavailable`;
      if (high < low) return `${label} 95% CI is invalid (high below low)`;
      if (low > 0) {
        const meanOk = avg === null ? Boolean(opts.allowMissingMean) : avg > 0;
        return meanOk ? null : (opts.badMeanText || `${label} mean is missing or not positive`);
      }
      if (high < 0) return opts.belowZeroText || `${label} 95% CI is entirely below zero`;
      return `${label} 95% CI [${low.toFixed(4)}, ${high.toFixed(4)}] ${opts.zeroText || "includes zero"}`;
    };
    const brierReason = gateReason("paired Brier improvement", lowRaw, highRaw, mean, {
      belowZeroText: "model trails the market: paired Brier improvement 95% CI is entirely below zero"
    });
    if (brierReason) reasons.push(brierReason);
    const clvCiAvailable = clvLowRaw !== null && clvHighRaw !== null;
    if (!clvCiAvailable) reasons.push("CLV 95% CI unavailable");
    else {
      const clvReason = gateReason("CLV", clvLowRaw, clvHighRaw, clvMean, {
        allowMissingMean: true,
        belowZeroText: "negative CLV: 95% CI is entirely below zero",
        zeroText: "is not above zero",
        badMeanText: "CLV 95% CI low is positive but the mean is missing or not positive"
      });
      if (clvReason) reasons.push(clvReason);
    }
    const proven = reasons.length === 0;
    return {
      status: proven ? "PROVEN EDGE" : "NO PROVEN EDGE",
      label: proven ? "PROVEN EDGE" : "NO PROVEN EDGE",
      proven,
      pairedGames: n,
      minGames: floor,
      remainingGames: Math.max(0, floor - n),
      sampleGatePassed: n >= floor,
      brierImprovementMean: roundOrNull(mean),
      brierImprovementCiLow: roundOrNull(lowRaw),
      brierImprovementCiHigh: roundOrNull(highRaw),
      clvN,
      clvCiLow: roundOrNull(clvLowRaw),
      clvCiHigh: roundOrNull(clvHighRaw),
      ciExcludesZero: lowRaw !== null && highRaw !== null && (lowRaw > 0 || highRaw < 0),
      positiveEdge: lowRaw !== null && lowRaw > 0,
      clvPositive: clvLowRaw !== null && clvLowRaw > 0,
      reasons
    };
  }

  function closingOddsForSide(game, side) {
    if (!game || typeof game !== "object") return null;
    const homeCandidates = [game.closeHomeMl, game.closeHomeOdds, game.closingHomeMl, game.closingHomeOdds];
    const awayCandidates = [game.closeAwayMl, game.closeAwayOdds, game.closingAwayMl, game.closingAwayOdds];
    for (const raw of (side === "AWAY" ? awayCandidates : homeCandidates)) {
      const n = SU.finite(raw);
      if (n !== null && SU.validAmericanOdds(n)) return n;
    }
    return null;
  }

  function sharpCloseProb(close, side) {
    if (!close || typeof close !== "object") return null;
    const homeMl = SU.finite(close.homeMl ?? close.closeHomeMl ?? close.closingHomeMl);
    const awayMl = SU.finite(close.awayMl ?? close.closeAwayMl ?? close.closingAwayMl);
    const drawMl = SU.finite(close.drawMl);
    const hp = SU.impliedProb(homeMl), ap = SU.impliedProb(awayMl), dp = SU.impliedProb(drawMl);
    if (hp === null || ap === null) return null;
    const sum = hp + ap + (dp === null ? 0 : dp);
    if (!(sum > 0)) return null;
    const s = String(side || "HOME").toUpperCase();
    if (s === "AWAY") return ap / sum;
    if (s === "DRAW") return dp === null ? null : dp / sum;
    return hp / sum;
  }

  function bhAdjust(pValues, alpha = GATE_FDR_ALPHA) {
    const list = Array.isArray(pValues) ? pValues : [];
    const n = list.length;
    const a = SU.clamp(SU.finite(alpha) ?? GATE_FDR_ALPHA, 0, 1);
    const indexed = list.map((p, idx) => {
      const num = SU.finite(p);
      return { p: num === null ? 1 : SU.clamp(num, 0, 1), idx };
    }).sort((x, y) => x.p - y.p || x.idx - y.idx);
    let maxRank = -1;
    if (a > 0) for (let i = 0; i < n; i++) if (indexed[i].p <= ((i + 1) / n) * a) maxRank = i;
    const qs = new Array(n);
    let running = 1;
    for (let i = n - 1; i >= 0; i--) {
      running = Math.min(running, (indexed[i].p * n) / (i + 1));
      qs[i] = SU.clamp(running, 0, 1);
    }
    const out = new Array(n);
    for (let i = 0; i < n; i++) {
      out[indexed[i].idx] = {
        pValue: indexed[i].p,
        qValue: Number(qs[i].toFixed(5)),
        rank: i + 1,
        criticalThreshold: Number((((i + 1) / n) * a).toFixed(5)),
        isSignificant: i <= maxRank
      };
    }
    return out;
  }

  function calculateDeflatedSharpe(returns, numTrials = 1) {
    const arr = (Array.isArray(returns) ? returns : []).filter(Number.isFinite);
    const n = arr.length;
    const empty = { sharpe: null, psr: null, dsr: null, skewness: 0, kurtosis: 3, adjustedBenchmarkSr: null, observations: n, trials: 0, sharpeBasis: "per-bet" };
    if (n < 5) return empty;
    const mean = arr.reduce((a, b) => a + b, 0) / n;
    let varSum = 0, m3 = 0, m4 = 0;
    for (const x of arr) { const d = x - mean; varSum += d * d; m3 += d * d * d; m4 += d * d * d * d; }
    const variance = varSum / (n - 1);
    if (!(variance > 1e-18)) return empty;
    const sd = Math.sqrt(variance);
    const sr = mean / sd;
    const skew = (m3 / n) / Math.pow(sd, 3);
    const kurt = (m4 / n) / Math.pow(sd, 4);
    const trialRaw = SU.finite(numTrials);
    const trials = trialRaw !== null && trialRaw >= 1 ? Math.floor(trialRaw) : 1;
    const srVariance = (1 - skew * sr + ((kurt - 1) / 4) * sr * sr) / (n - 1);
    if (!Number.isFinite(srVariance) || srVariance <= 1e-18) {
      return { ...empty, sharpe: Number(sr.toFixed(3)), skewness: Number(skew.toFixed(3)), kurtosis: Number(kurt.toFixed(3)), trials };
    }
    const srSd = Math.sqrt(srVariance);
    const emc = 0.5772156649;
    let expectedMaxSr = 0;
    if (trials > 1) {
      const z1 = SU.normalInv(1 - 1 / trials);
      const z2 = SU.normalInv(1 - 1 / (trials * Math.E));
      if (Number.isFinite(z1) && Number.isFinite(z2)) expectedMaxSr = srSd * ((1 - emc) * z1 + emc * z2);
    }
    return {
      sharpe: Number(sr.toFixed(3)),
      psr: Number(SU.normalCdfPrecise(sr / srSd).toFixed(4)),
      dsr: Number(SU.normalCdfPrecise((sr - expectedMaxSr) / srSd).toFixed(4)),
      skewness: Number(skew.toFixed(3)),
      kurtosis: Number(kurt.toFixed(3)),
      adjustedBenchmarkSr: Number(expectedMaxSr.toFixed(3)),
      observations: n,
      trials,
      sharpeBasis: "per-bet"
    };
  }

  /** Apply the three forward gates in order and return the paper/stake policy. */
  function classifyThreeGates(input = {}) {
    const settled = Math.max(0, Math.floor(SU.finite(input.settled) ?? 0));
    const clv = input.sharpClv && typeof input.sharpClv === "object" ? input.sharpClv : {};
    const ll = input.logLoss && typeof input.logLoss === "object" ? input.logLoss : {};
    const roi = input.roi && typeof input.roi === "object" ? input.roi : {};
    const fdr = input.fdr && typeof input.fdr === "object" ? input.fdr : {};
    const dsr = input.dsr && typeof input.dsr === "object" ? input.dsr : {};
    const clvFloor = Math.max(1, Math.floor(SU.finite(input.minClvBets) ?? GATE_CLV_MIN_BETS));
    const llFloor = Math.max(1, Math.floor(SU.finite(input.minLogLossBets) ?? GATE_LOG_LOSS_MIN_BETS));
    const roiFloor = Math.max(1, Math.floor(SU.finite(input.minRoiBets) ?? GATE_ROI_MIN_BETS));
    const alpha = SU.clamp(SU.finite(input.fdrAlpha) ?? GATE_FDR_ALPHA, 0, 1);
    const dsrThreshold = SU.finite(input.dsrThreshold) ?? GATE_DSR_THRESHOLD;
    const clvN = Math.max(0, Math.floor(SU.finite(clv.n) ?? 0));
    const clvLow = SU.finite(clv.ciLow), clvHigh = SU.finite(clv.ciHigh), clvMean = SU.finite(clv.meanPct);
    const clvReasons = [];
    if (clvN < clvFloor) clvReasons.push(`${clvN}/${clvFloor} fresh executable bets`);
    if (clvLow === null || clvHigh === null) clvReasons.push("95% CI unavailable");
    else if (clvHigh < clvLow) clvReasons.push("95% CI invalid");
    else if (!(clvLow > 0)) clvReasons.push(`95% CI [${clvLow.toFixed(2)}%, ${clvHigh.toFixed(2)}%] is not strictly above zero`);
    const clvPassed = clvReasons.length === 0;
    const gate1 = {
      id: "sharp-clv", order: 1, label: "Sharp CLV", passed: clvPassed,
      status: clvPassed ? "PASS" : "HOLD",
      text: clvPassed
        ? `PASS · n=${clvN}, mean ${clvMean === null ? "—" : clvMean.toFixed(2)}%, 95% CI low ${clvLow.toFixed(2)}% after 0.5% slippage`
        : `HOLD · ${clvReasons.join("; ")}`,
      sample: { n: clvN, min: clvFloor }, ciLow: roundOrNull(clvLow, 4), ciHigh: roundOrNull(clvHigh, 4), meanPct: roundOrNull(clvMean, 4)
    };
    const llN = Math.max(0, Math.floor(SU.finite(ll.n) ?? 0));
    const llLow = SU.finite(ll.ciLow), llHigh = SU.finite(ll.ciHigh), llMean = SU.finite(ll.mean);
    const llReasons = [];
    if (llN < llFloor) llReasons.push(`${llN}/${llFloor} paired settled bets`);
    if (llLow === null || llHigh === null) llReasons.push("95% CI unavailable");
    else if (llHigh < llLow) llReasons.push("95% CI invalid");
    else if (!(llLow > 0)) llReasons.push(`95% CI [${llLow.toFixed(4)}, ${llHigh.toFixed(4)}] is not strictly above zero`);
    const llPassed = llReasons.length === 0;
    const gate2 = {
      id: "log-loss", order: 2, label: "Log-loss vs Pinnacle close", passed: llPassed,
      status: llPassed ? "PASS" : "HOLD",
      text: llPassed
        ? `PASS · n=${llN}, log-loss improvement ${llMean === null ? "—" : llMean.toFixed(4)}, 95% CI low ${llLow.toFixed(4)}`
        : `HOLD · ${llReasons.join("; ")}`,
      sample: { n: llN, min: llFloor }, ciLow: roundOrNull(llLow, 6), ciHigh: roundOrNull(llHigh, 6), mean: roundOrNull(llMean, 6)
    };
    const roiN = Math.max(0, Math.floor(SU.finite(roi.n) ?? 0));
    const roiLow = SU.finite(roi.ciLow), roiHigh = SU.finite(roi.ciHigh), roiMean = SU.finite(roi.meanPct);
    const qValue = SU.finite(fdr.qValue);
    const dsrValue = SU.finite(dsr.dsr);
    const dsrPassed = dsrValue !== null && dsrValue >= dsrThreshold;
    const roiReasons = [];
    if (settled < roiFloor || roiN < roiFloor) roiReasons.push(`${Math.max(settled, roiN)}/${roiFloor} settled bets`);
    if (roiLow === null || roiHigh === null) roiReasons.push("ROI 95% CI unavailable");
    else if (roiHigh < roiLow) roiReasons.push("ROI 95% CI invalid");
    else if (!(roiLow > 0)) roiReasons.push(`ROI 95% CI [${roiLow.toFixed(2)}%, ${roiHigh.toFixed(2)}%] is not strictly above zero`);
    if (qValue === null) roiReasons.push("BH-FDR q unavailable");
    else if (qValue > alpha) roiReasons.push(`BH-FDR q ${qValue.toFixed(4)} > ${alpha}`);
    if (dsrValue === null) roiReasons.push("DSR unavailable");
    else if (!dsrPassed) roiReasons.push(`DSR ${dsrValue.toFixed(3)} < ${dsrThreshold}`);
    const gate3 = {
      id: "roi-fdr-dsr", order: 3, label: "ROI + BH-FDR + DSR", passed: roiReasons.length === 0,
      status: roiReasons.length === 0 ? "PASS" : "HOLD",
      text: roiReasons.length === 0
        ? `PASS · n=${roiN}, ROI ${roiMean === null ? "—" : roiMean.toFixed(2)}% after slippage, 95% CI low ${roiLow.toFixed(2)}%, q=${qValue.toFixed(4)}, DSR=${dsrValue.toFixed(3)}`
        : `HOLD · ${roiReasons.join("; ")}`,
      sample: { n: roiN, settled, min: roiFloor }, ciLow: roundOrNull(roiLow, 4), ciHigh: roundOrNull(roiHigh, 4), qValue: roundOrNull(qValue, 5), dsr: roundOrNull(dsrValue, 4)
    };
    const early = gate1.passed && gate2.passed;
    const proven = early && gate3.passed;
    const paperOnly = !early;
    const stakePolicy = {
      mode: proven ? "proven-repeatable" : (early ? "early-test-stakes" : "paper-only"),
      paperOnly,
      liveStakeX: 0,
      liveStakeRangeX: early ? [0.10, 0.25] : [0, 0],
      maxKelly: early ? 0.25 : 0,
      note: proven
        ? "All three gates pass. Keep manual review; small Kelly sizing only."
        : (early
          ? "Gates 1 and 2 pass. Eligible for tiny test stakes (0.10-0.25x Kelly) after manual review; track fill price vs quoted price."
          : "Before any CI clears zero: paper mode, 0.00x live stakes.")
    };
    const reasons = [gate1, gate2, gate3].filter(g => !g.passed).map(g => `${g.label}: ${g.text.replace(/^HOLD · /, "")}`);
    return {
      status: proven ? "PROVEN EDGE" : "NO PROVEN EDGE",
      label: proven ? "PROVEN EDGE" : "NO PROVEN EDGE",
      proven,
      earlyEvidenceEligible: early,
      order: ["sharp-clv", "log-loss", "roi-fdr-dsr"],
      gates: [gate1, gate2, gate3],
      stakePolicy,
      slippagePct: GATE_SLIPPAGE_PCT,
      fdrAlpha: alpha,
      reasons
    };
  }

  function metricsForRows(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const clvVals = list.map(r => r.sharpClvPct).filter(v => v !== null && Number.isFinite(v));
    const llDiffs = list.map(r => r.sharpLogLossDiff).filter(v => v !== null && Number.isFinite(v));
    const brierDiffs = list.map(r => r.sharpBrierDiff).filter(v => v !== null && Number.isFinite(v));
    const roiReturns = list.map(r => r.roiReturn).filter(v => v !== null && Number.isFinite(v));
    const clvCi = SU.meanCi95(clvVals), clvP = SU.pairedDiffCi(clvVals);
    const llCi = SU.pairedDiffCi(llDiffs), brCi = SU.pairedDiffCi(brierDiffs);
    const roiCi = SU.meanCi95(roiReturns), roiP = SU.pairedDiffCi(roiReturns);
    return {
      settled: list.length,
      _roiReturns: roiReturns,
      sharpClv: { n: clvCi.n, meanPct: roundOrNull(clvCi.mean, 4), ciLow: roundOrNull(clvCi.low, 4), ciHigh: roundOrNull(clvCi.high, 4), pValue: clvP.pValue },
      logLoss: { n: llCi.n, mean: roundOrNull(llCi.mean, 6), ciLow: roundOrNull(llCi.low, 6), ciHigh: roundOrNull(llCi.high, 6), pValue: llCi.pValue },
      brier: { n: brCi.n, mean: roundOrNull(brCi.mean, 6), ciLow: roundOrNull(brCi.low, 6), ciHigh: roundOrNull(brCi.high, 6), pValue: brCi.pValue },
      roi: { n: roiCi.n, meanPct: roundOrNull(roiCi.mean === null ? null : roiCi.mean * 100, 2), ciLow: roundOrNull(roiCi.low === null ? null : roiCi.low * 100, 2), ciHigh: roundOrNull(roiCi.high === null ? null : roiCi.high * 100, 2), pValue: roiP.pValue }
    };
  }

  function sliceRows(rows, id) {
    if (id === "sport:nhl") return rows.filter(r => /nhl/i.test(String(r.league || "")) || r.sport === "hockey");
    if (id === "sport:nba") return rows.filter(r => /nba/i.test(String(r.league || "")) && !/wnba/i.test(String(r.league || "")));
    if (id === "sport:soccer") return rows.filter(r => r.sport === "soccer");
    if (id === "market:ml") return rows.filter(r => r.market === MARKET);
    if (id === "market:spread") return rows.filter(r => /spread/i.test(String(r.market || "")));
    if (id === "market:props") return rows.filter(r => /prop/i.test(String(r.market || "")));
    if (id === "market:soft-book-lag") return rows.filter(r => r.track === "soft-book-lag");
    if (id === "track:model") return rows.filter(r => r.track === "model");
    if (id === "track:model-only") return rows.filter(r => r.track === "model-only");
    if (id === "track:sharp-anchor-lag") return rows.filter(r => r.track === "sharp-anchor-lag");
    return [];
  }

  const FORWARD_SLICES = [
    { id: "sport:nhl", kind: "sport", label: "NHL" },
    { id: "sport:nba", kind: "sport", label: "NBA" },
    { id: "sport:soccer", kind: "sport", label: "Soccer" },
    { id: "market:ml", kind: "market", label: "Moneyline" },
    { id: "market:spread", kind: "market", label: "Spread" },
    { id: "market:props", kind: "market", label: "Props" },
    { id: "market:soft-book-lag", kind: "market", label: "Soft-Book Lag" },
    { id: "track:model", kind: "track", label: "Forward Model (blended)" },
    { id: "track:model-only", kind: "track", label: "Model-Only (pure)" },
    { id: "track:sharp-anchor-lag", kind: "track", label: "Sharp-Anchor Lag" }
  ];

  function evaluateGatesForRows(rows, opts = {}) {
    const allRows = Array.isArray(rows) ? rows : [];
    const overallMetrics = metricsForRows(allRows);
    const sliceDefs = Array.isArray(opts.slices) && opts.slices.length ? opts.slices : FORWARD_SLICES;
    const sliceEvals = sliceDefs.map(def => ({ def, rows: sliceRows(allRows, def.id) }));
    sliceEvals.forEach(s => { s.metrics = metricsForRows(s.rows); });
    const familyPs = [overallMetrics.roi.pValue, ...sliceEvals.map(s => s.metrics.roi.pValue)];
    const adjusted = bhAdjust(familyPs, SU.finite(opts.fdrAlpha) ?? GATE_FDR_ALPHA);
    const alpha = SU.clamp(SU.finite(opts.fdrAlpha) ?? GATE_FDR_ALPHA, 0, 1);
    const leagueCount = new Set(allRows.map(r => String(r.league || "").toUpperCase()).filter(Boolean)).size;
    const trials = Math.max(1, familyPs.length, leagueCount);
    const gateFor = (metrics, idx) => {
      const fdr = { alpha, pValue: metrics.roi.pValue, qValue: adjusted[idx] ? adjusted[idx].qValue : null, familySize: familyPs.length };
      const dsr = calculateDeflatedSharpe(metrics._roiReturns, trials);
      const gates = classifyThreeGates({
        settled: metrics.settled, sharpClv: metrics.sharpClv, logLoss: metrics.logLoss, roi: metrics.roi,
        fdr, dsr, minClvBets: opts.minClvBets, minLogLossBets: opts.minLogLossBets, minRoiBets: opts.minRoiBets,
        fdrAlpha: alpha, dsrThreshold: opts.dsrThreshold
      });
      return { metrics, fdr, dsr, gates };
    };
    const overall = gateFor(overallMetrics, 0);
    const slices = sliceEvals.map((s, i) => {
      const g = gateFor(s.metrics, i + 1);
      return {
        id: s.def.id, kind: s.def.kind, label: s.def.label,
        n: s.metrics.settled,
        sharpClv: s.metrics.sharpClv, logLoss: s.metrics.logLoss, roi: s.metrics.roi,
        fdr: g.fdr, dsr: g.dsr, gates: g.gates
      };
    });
    return { overall, slices };
  }

  function freezeParams(input = {}) {
    const rawInput = input && typeof input === "object" ? input : {};
    const s = rawInput.settings && typeof rawInput.settings === "object" ? rawInput.settings : rawInput;
    const params = {};
    const bbWeight = SU.finite(s.bbWeight);
    const minEdge = SU.finite(s.minEdge);
    const kellyMult = SU.finite(s.kellyMult);
    if (bbWeight !== null) params.bbWeight = bbWeight;
    if (minEdge !== null) params.minEdge = minEdge;
    if (kellyMult !== null) params.kellyMult = kellyMult;
    const mcTrials = SU.finite(s.mcTrials ?? rawInput.dataSettings?.mcTrials);
    if (mcTrials !== null) params.mcTrials = mcTrials;
    const sportsbookRaw = s.sportsbook ?? rawInput.filters?.sportsbook;
    if (sportsbookRaw !== undefined && sportsbookRaw !== null && String(sportsbookRaw).trim() !== "") params.sportsbook = String(sportsbookRaw).trim();
    if (s.engineVersion !== undefined) params.engineVersion = String(s.engineVersion);
    if (s.calibrationTemp !== undefined && SU.finite(s.calibrationTemp) !== null) params.calibrationTemp = Number(s.calibrationTemp);
    if (s.calibrationBias !== undefined && SU.finite(s.calibrationBias) !== null) params.calibrationBias = Number(s.calibrationBias);
    const calBySportRaw = rawInput.calibrationBySport;
    if (calBySportRaw && typeof calBySportRaw === "object") {
      const cleaned = {};
      for (const key of Object.keys(calBySportRaw).sort()) {
        const row = calBySportRaw[key];
        if (!row || typeof row !== "object") continue;
        const temp = SU.finite(row.temp), bias = SU.finite(row.bias);
        if (temp !== null && bias !== null) cleaned[key] = { temp: Number(temp), bias: Number(bias) };
      }
      if (Object.keys(cleaned).length) params.calibrationBySport = cleaned;
    }
    if (typeof s.engineFingerprint === "string" && s.engineFingerprint.trim()) params.engineFingerprint = s.engineFingerprint.trim();
    return params;
  }

  // Freeze hash covers strategy config + engine code hash only. Live T/b
  // calibration values change as games settle, so hashing them would make
  // the frozen log fail verification and lose its settled count.
  function freezeHashParams(params) {
    const p = params && typeof params === "object" ? { ...params } : {};
    delete p.calibrationTemp;
    delete p.calibrationBias;
    delete p.calibrationBySport;
    return p;
  }
  function hashParamsLegacy(params) {
    return RA.computeHashChain([params && typeof params === "object" ? params : {}]).links[0].recordHash;
  }
  function hashParams(params) {
    return hashParamsLegacy(freezeHashParams(params));
  }
  function hashesEquivalent(a, b, params) {
    if (!a || !b || a === b) return true;
    return (a === hashParams(params) && b === hashParamsLegacy(params)) ||
      (b === hashParams(params) && a === hashParamsLegacy(params));
  }

  function refreshChain(log) {
    if (!log || typeof log !== "object") return null;
    const records = Array.isArray(log.records) ? log.records : [];
    const chain = RA.computeHashChain(records);
    log.hashChain = {
      algorithm: chain.algorithm,
      genesisHash: chain.genesisHash,
      recordCount: chain.recordCount,
      links: chain.links,
      headHash: chain.headHash
    };
    return log.hashChain;
  }

  function createLog(opts = {}) {
    const now = SU.finite(opts.now) ?? Date.now();
    const params = freezeParams(opts.params || {});
    const log = {
      schema: SCHEMA,
      createdAt: now,
      paramsFrozen: params,
      paramsHash: hashParams(params),
      records: [],
      hashChain: null
    };
    refreshChain(log);
    return log;
  }

  function createFreeze(input = {}, opts = {}) {
    const now = SU.finite(opts.now) ?? SU.finite(input.predictionAt) ?? Date.now();
    const predictionAt = SU.finite(input.predictionAt) ?? now;
    const kickoffAt = SU.finite(input.kickoffAt ?? input.startTimestamp);
    const eventId = input.eventId === null || input.eventId === undefined ? "" : String(input.eventId).trim();
    const side = String(input.side || "HOME").toUpperCase();
    const modelProbability = SU.finite(input.modelProbability);
    const marketProbability = SU.finite(input.marketProbability);
    const errors = [];
    if (!eventId) errors.push("missing-event-id");
    if (kickoffAt === null) errors.push("missing-kickoff");
    else if (predictionAt >= kickoffAt) errors.push("not-pregame");
    if (modelProbability === null || modelProbability <= 0 || modelProbability >= 1) errors.push("invalid-model-probability");
    if (marketProbability === null || marketProbability <= 0 || marketProbability >= 1) errors.push("invalid-market-probability");
    if (side !== "HOME" && side !== "AWAY") errors.push("invalid-side");
    if (errors.length) return { ok: false, errors, reason: errors[0] };
    const params = freezeParams(input.params || opts.params || {});
    const paramsHash = hashParams(params);
    const engineVersion = String(input.engineVersion || params.engineVersion || "unknown");
    const rawSourceQuoteAt = SU.finite(input.sourceQuoteAt ?? input.providerTimestamp);
    const quoteBook = input.quoteBook || input.book || null;
    const homeOdds = SU.finite(input.homeOdds);
    const awayOdds = SU.finite(input.awayOdds);
    const quoteTimeVerified = rawSourceQuoteAt !== null && rawSourceQuoteAt > 0 && rawSourceQuoteAt <= predictionAt && input.quoteTimeVerified !== false;
    const validOdds = Boolean(quoteBook && SU.validAmericanOdds(homeOdds) && SU.validAmericanOdds(awayOdds));
    const quote = validOdds ? {
      eventId,
      book: String(quoteBook),
      market: MARKET,
      synchronizedPair: input.synchronizedPair !== false,
      homeOdds, awayOdds,
      capturedAt: predictionAt,
      // Never claim a provider timestamp that the feed did not supply. Unverified
      // quotes stay explicitly null and fail the audit freshness check.
      providerTimestamp: quoteTimeVerified ? rawSourceQuoteAt : null,
      providerTimeVerified: quoteTimeVerified,
      quoteTimeBasis: quoteTimeVerified ? "provider-timestamp" : "capture-observation"
    } : null;
    const defaultSource = quoteTimeVerified
      ? String(input.source || quoteBook || "ESPN public feed")
      : String(input.source || (validOdds ? `${quoteBook} (odds observed at capture; provider timestamp unavailable)` : "ESPN public feed"));
    const inputs = Array.isArray(input.inputs) && input.inputs.length
      ? input.inputs.map(x => ({
        source: String(x && x.source || defaultSource),
        availableAt: SU.finite(x && x.availableAt) ?? (quoteTimeVerified ? rawSourceQuoteAt : predictionAt),
        capturedAt: SU.finite(x && x.capturedAt) ?? predictionAt
      }))
      : [{
        source: defaultSource,
        availableAt: quoteTimeVerified ? rawSourceQuoteAt : predictionAt,
        capturedAt: predictionAt
      }];
    const record = {
      id: `${eventId}|${MARKET}|${side}|${predictionAt}`,
      kind: "forward-prediction",
      eventId,
      league: String(input.league || "").toUpperCase(),
      sport: String(input.sport || "").toLowerCase(),
      matchup: String(input.matchup || ""),
      side,
      market: MARKET,
      engineVersion,
      modelProbability: SU.clampProb(modelProbability),
      marketProbability: SU.clampProb(marketProbability),
      kickoffAt,
      predictionAt,
      paramsHash,
      params,
      quoteTimeVerified,
      quote,
      inputs,
      outcome: null,
      outcomeAvailableAt: null
    };
    return { ok: true, record };
  }

  function appendPrediction(log, freeze, opts = {}) {
    if (!log || log.schema !== SCHEMA || !Array.isArray(log.records)) return { added: false, reason: "invalid-log" };
    const f = freeze && freeze.ok === true && freeze.record ? freeze.record : freeze;
    if (!f || typeof f !== "object") return { added: false, reason: "invalid-freeze" };
    if (f.paramsHash && log.paramsHash && !hashesEquivalent(f.paramsHash, log.paramsHash, log.paramsFrozen || f.params) && opts.allowParamsMismatch !== true) {
      return { added: false, reason: "frozen-params-mismatch" };
    }
    if (f.predictionAt >= f.kickoffAt) return { added: false, reason: "not-pregame" };
    // Never repair a tampered or incomplete chain by appending to it. Existing
    // records must verify against the stored hash chain first.
    if (log.records.length > 0 || log.hashChain) {
      const existing = verifyLog(log);
      if (!existing.chainValid) return { added: false, reason: "existing-log-invalid", errors: existing.errors };
    }
    const key = `${f.eventId}|${f.market}`;
    if (log.records.some(r => `${r.eventId}|${r.market}` === key)) return { added: false, reason: "duplicate-game-decision" };
    const record = {
      ...f,
      paramsHash: log.paramsHash || f.paramsHash,
      params: { ...(f.params || {}) },
      quote: f.quote ? { ...f.quote } : null,
      inputs: Array.isArray(f.inputs) ? f.inputs.map(x => ({ ...x })) : []
    };
    log.records.push(record);
    refreshChain(log);
    return { added: true, record, recordCount: log.records.length, headHash: log.hashChain.headHash };
  }

  function appendCandidates(log, candidates, opts = {}) {
    const out = { added: 0, skipped: [], records: [] };
    const frozenParams = opts.params || (log && log.paramsFrozen) || {};
    const seenBatchKeys = new Set();
    for (const c of (Array.isArray(candidates) ? candidates : [])) {
      const batchKey = `${c && c.eventId !== undefined && c.eventId !== null ? c.eventId : ""}|${MARKET}`;
      if (seenBatchKeys.has(batchKey)) { out.skipped.push({ eventId: c && c.eventId, reason: "duplicate-game-decision" }); continue; }
      seenBatchKeys.add(batchKey);
      const freeze = createFreeze(c, { now: opts.now, params: frozenParams });
      if (!freeze.ok) { out.skipped.push({ eventId: c && c.eventId, reason: freeze.reason }); continue; }
      const res = appendPrediction(log, freeze, opts);
      if (res.added) { out.added++; out.records.push(res.record); }
      else out.skipped.push({ eventId: c && c.eventId, reason: res.reason });
    }
    return out;
  }

  function verifyLog(log) {
    const errors = [];
    if (!log || typeof log !== "object" || log.schema !== SCHEMA) {
      return { valid: false, errors: ["unsupported-forward-log-schema"], recordCount: 0, headHash: null, chainValid: false, paramsMatch: false };
    }
    const records = Array.isArray(log.records) ? log.records : [];
    if (!Array.isArray(log.records)) errors.push("records-missing");
    const expectedParamsHash = hashParams(log.paramsFrozen || {});
    const paramsMatch = log.paramsHash === expectedParamsHash || log.paramsHash === hashParamsLegacy(log.paramsFrozen || {});
    if (!paramsMatch) errors.push("frozen-params-hash-mismatch");
    const expected = RA.computeHashChain(records);
    const chain = log.hashChain;
    let chainValid = Boolean(chain && chain.algorithm === expected.algorithm && chain.genesisHash === expected.genesisHash && chain.recordCount === records.length && chain.headHash === expected.headHash);
    if (!chainValid) errors.push("hash-chain-invalid");
    if (chain && Array.isArray(chain.links) && chain.links.length === records.length) {
      for (let i = 0; i < records.length; i++) {
        const got = chain.links[i] || {}, want = expected.links[i];
        if (got.index !== want.index || got.previousHash !== want.previousHash || got.recordHash !== want.recordHash) {
          chainValid = false; errors.push(`record-${i}-hash-mismatch`); break;
        }
      }
    } else if (records.length) {
      chainValid = false; errors.push("hash-link-count-mismatch");
    }
    let pregameValid = true;
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (!r || !(r.predictionAt < r.kickoffAt)) { pregameValid = false; errors.push(`record-${i}-not-pregame`); }
      if (r && r.paramsHash && log.paramsHash && !hashesEquivalent(r.paramsHash, log.paramsHash, log.paramsFrozen || {})) { pregameValid = false; errors.push(`record-${i}-params-mismatch`); }
    }
    return {
      valid: errors.length === 0, errors: [...new Set(errors)],
      recordCount: records.length, headHash: chain && chain.headHash || null,
      chainValid, paramsMatch, pregameValid, paramsHash: log.paramsHash || null
    };
  }

  function isFinalGame(g) {
    if (!g) return false;
    if (g.completed === true) return true;
    const st = String(g.statusState || g.status || "").toLowerCase();
    return st === "post" || st === "final" || st === "completed" || /\b(final|completed)\b/.test(st);
  }

  function outcomeForRecord(record, game) {
    if (!record || !game || !isFinalGame(game)) return null;
    const hs = SU.finite(game.homeScore), as = SU.finite(game.awayScore);
    if (hs === null || as === null) return null;
    if (record.side === "HOME") return hs > as ? 1 : (hs < as ? 0 : null);
    if (record.side === "AWAY") return as > hs ? 1 : (as < hs ? 0 : null);
    return null;
  }

  const TTK_BUCKETS = Object.freeze([">24h", "6-24h", "2-6h", "<2h"]);
  function timeToKickoffBucket(ms) {
    const n = SU.finite(ms);
    if (n === null) return "<2h";
    if (n > 24 * 3600000) return ">24h";
    if (n >= 6 * 3600000) return "6-24h";
    if (n >= 2 * 3600000) return "2-6h";
    return "<2h";
  }
  function _diagAcc(map, key) {
    if (!map.has(key)) map.set(key, { key, n: 0, clvSum: 0, clvN: 0, llEdgeSum: 0, llEdgeN: 0, beatCloseSum: 0, beatCloseN: 0, modelLlSum: 0, marketLlSum: 0 });
    return map.get(key);
  }
  function _diagFinalize(map, order = null) {
    const list = order ? order.map(k => map.get(k)).filter(Boolean) : [...map.values()].sort((a, b) => b.n - a.n || a.key.localeCompare(b.key));
    if (order) for (const k of map.keys()) if (!order.includes(k)) list.push(map.get(k));
    return list.map(a => ({
      key: a.key, n: a.n,
      meanSharpClvPct: a.clvN ? roundOrNull(a.clvSum / a.clvN, 4) : null,
      meanLogLossEdge: a.llEdgeN ? roundOrNull(a.llEdgeSum / a.llEdgeN, 4) : null,
      beatClosePct: a.beatCloseN ? roundOrNull((a.beatCloseSum / a.beatCloseN) * 100, 2) : null,
      modelLogLoss: a.n ? roundOrNull(a.modelLlSum / a.n, 4) : null,
      marketLogLoss: a.n ? roundOrNull(a.marketLlSum / a.n, 4) : null,
      clvN: a.clvN
    }));
  }

  function evaluateLog(log, games, opts = {}) {
    const list = Array.isArray(games) ? games : [];
    const byId = new Map();
    for (const g of list) {
      if (!g || g.id === undefined || g.id === null) continue;
      byId.set(String(g.id), g);
      if (g.espnEventId !== undefined && g.espnEventId !== null) byId.set(String(g.espnEventId), g);
    }
    const records = log && Array.isArray(log.records) ? log.records : [];
    const settled = [];
    let pending = 0, invalid = 0, pushes = 0;
    for (const r of records) {
      if (!r || !(r.predictionAt < r.kickoffAt)) { invalid++; continue; }
      const game = byId.get(String(r.eventId));
      const outcome = outcomeForRecord(r, game);
      if (outcome === null) {
        const hs = SU.finite(game && game.homeScore), as = SU.finite(game && game.awayScore);
        if (game && isFinalGame(game) && hs !== null && as !== null && hs === as) {
          // A tied final is a push: stake returned, excluded from Brier and CLV.
          pushes += 1;
          continue;
        }
        pending++; continue;
      }
      settled.push({ record: r, game, outcome });
    }
    const brierDiffs = [], llDiffs = [], clvValues = [];
    const gateRows = [];
    const slipPct = SU.finite(opts.slippagePct) ?? GATE_SLIPPAGE_PCT;
    const slipFrac = SU.clamp(slipPct, 0, 100) / 100;
    const pinnacleCloses = opts.pinnacleCloses || null;
    const pinCloseFor = (record) => {
      if (!pinnacleCloses) return null;
      const key = String(record.eventId);
      if (typeof pinnacleCloses.get === "function") return pinnacleCloses.get(key) || null;
      return pinnacleCloses[key] || null;
    };
    const diagBuckets = new Map(), diagLeagues = new Map();
    let modelBrier = 0, marketBrier = 0, modelLogLoss = 0, marketLogLoss = 0;
    let n = 0;
    let wins = 0, losses = 0, pricedBets = 0, flatProfitUnits = 0;
    const homeWinByEvent = new Map();
    for (const s of settled) {
      const r = s.record, y = s.outcome;
      const mp = SU.clampProb(r.modelProbability);
      const marketP = SU.clampProb(r.marketProbability);
      modelBrier += SU.brier(y, mp); marketBrier += SU.brier(y, marketP);
      modelLogLoss += SU.logLoss(y, mp); marketLogLoss += SU.logLoss(y, marketP);
      brierDiffs.push(SU.brier(y, marketP) - SU.brier(y, mp));
      llDiffs.push(SU.logLoss(y, marketP) - SU.logLoss(y, mp));
      const eventKey = String(r.eventId);
      if (!homeWinByEvent.has(eventKey)) {
        const hs = SU.finite(s.game && s.game.homeScore);
        const as = SU.finite(s.game && s.game.awayScore);
        homeWinByEvent.set(eventKey, hs !== null && as !== null && hs > as ? 1 : 0);
      }
      // Flat 1u record from the frozen quote odds for the recorded side.
      const side = String(r.side || "HOME").toUpperCase();
      const quote = r.quote && typeof r.quote === "object" ? r.quote : null;
      const takenOdds = SU.finite(side === "AWAY" ? quote?.awayOdds : quote?.homeOdds);
      const pinClose = pinCloseFor(r);
      const pinCloseProb = sharpCloseProb(pinClose, side);
      const takenP = takenOdds !== null && SU.validAmericanOdds(takenOdds) ? SU.impliedProb(takenOdds) : null;
      const freshExecutable = r.quoteTimeVerified === true && takenP !== null;
      const diagKeys = [timeToKickoffBucket(Number(r.kickoffAt) - Number(r.predictionAt)), String(r.league || "UNKNOWN").toUpperCase()];
      const diagCloseProb = pinCloseProb !== null ? pinCloseProb : SU.impliedProb(closingOddsForSide(s.game, side));
      const sharpClvRow = diagCloseProb !== null && takenP !== null ? (diagCloseProb - takenP) * 100 : null;
      const llEdgeRow = diagCloseProb !== null ? SU.logLoss(y, diagCloseProb) - SU.logLoss(y, mp) : null;
      for (const [map, key] of [[diagBuckets, diagKeys[0]], [diagLeagues, diagKeys[1]]]) {
        const acc = _diagAcc(map, key);
        acc.n++; acc.modelLlSum += SU.logLoss(y, mp); acc.marketLlSum += SU.logLoss(y, marketP);
        if (sharpClvRow !== null) { acc.clvSum += sharpClvRow; acc.clvN++; }
        if (llEdgeRow !== null) { acc.llEdgeSum += llEdgeRow; acc.llEdgeN++; }
        if (sharpClvRow !== null) { acc.beatCloseN++; if (sharpClvRow > 0) acc.beatCloseSum++; }
      }
      let roiReturn = null;
      if (takenOdds !== null && SU.validAmericanOdds(takenOdds)) {
        pricedBets += 1;
        const decRaw = SU.decimalFromAmerican(takenOdds) ?? 1;
        const dec = Math.max(1.01, decRaw * (1 - slipFrac));
        roiReturn = y === 1 ? dec - 1 : -1;
        if (y === 1) {
          wins += 1;
          flatProfitUnits += (SU.decimalFromAmerican(takenOdds) ?? 1) - 1;
        } else {
          losses += 1;
          flatProfitUnits -= 1;
        }
        // CLV compares the taken implied probability with the closing implied
        // probability. Missing closing fields stay null and are excluded.
        const closeOdds = closingOddsForSide(s.game, side);
        const closeP = SU.impliedProb(closeOdds);
        if (takenP !== null && closeP !== null) clvValues.push((closeP - takenP) * 100);
      } else if (y === 1) wins += 1; else losses += 1;
      const mpGate = SU.clampProb(r.modelProbability);
      gateRows.push({
        sport: String(r.sport || "").toLowerCase(), league: String(r.league || "").toUpperCase(),
        market: r.market || MARKET, track: "model", freshExecutable,
        sharpClvPct: freshExecutable && pinCloseProb !== null && takenP !== null ? (pinCloseProb - takenP) * 100 - slipPct : null,
        sharpLogLossDiff: pinCloseProb !== null ? SU.logLoss(y, pinCloseProb) - SU.logLoss(y, mpGate) : null,
        sharpBrierDiff: pinCloseProb !== null ? SU.brier(y, pinCloseProb) - SU.brier(y, mpGate) : null,
        roiReturn
      });
      n++;
    }
    const homeWins = [...homeWinByEvent.values()].reduce((sum, v) => sum + v, 0);
    const brierImprovement = SU.pairedDiffCi(brierDiffs);
    const logLossImprovement = SU.pairedDiffCi(llDiffs);
    const brierSd = brierImprovement.n > 1 && brierImprovement.se !== null ? brierImprovement.se * Math.sqrt(brierImprovement.n) : null;
    const clvCi = SU.meanCi95(clvValues);
    const flatRoiPct = pricedBets > 0 ? (flatProfitUnits / pricedBets) * 100 : null;
    const winRate = n > 0 ? wins / n : null;
    const minGames = Math.max(1, Math.floor(SU.finite(opts.minGames) ?? EVIDENCE_MIN_GAMES));
    const evidence = classifyEvidence({
      pairedGames: n,
      brierImprovement,
      clv: { n: clvCi.n, low: clvCi.low, high: clvCi.high, mean: clvCi.mean },
      minGames
    });
    const gatesOut = evaluateGatesForRows(gateRows, opts);
    const og = gatesOut.overall;
    return {
      logged: records.length,
      settled: n,
      pending,
      invalid,
      homeWins,
      modelBrier: n ? Number((modelBrier / n).toFixed(6)) : null,
      marketBrier: n ? Number((marketBrier / n).toFixed(6)) : null,
      modelLogLoss: n ? Number((modelLogLoss / n).toFixed(6)) : null,
      marketLogLoss: n ? Number((marketLogLoss / n).toFixed(6)) : null,
      pairedBrierImprovement: brierImprovement,
      pairedLogLossImprovement: logLossImprovement,
      flatStake: {
        stakeUnitsPerBet: 1,
        settled: n,
        pricedBets,
        wins,
        losses,
        pushes,
        winRate: roundOrNull(winRate, 4),
        profitUnits: roundOrNull(flatProfitUnits, 4),
        roiPct: roundOrNull(flatRoiPct, 2)
      },
      wins,
      losses,
      pushes,
      winRate: roundOrNull(winRate, 4),
      flatProfitUnits: roundOrNull(flatProfitUnits, 4),
      flatRoiPct: roundOrNull(flatRoiPct, 2),
      clv: {
        closingAvailable: clvValues.length > 0,
        n: clvCi.n,
        meanPct: roundOrNull(clvCi.mean, 4),
        ciLow: roundOrNull(clvCi.low, 4),
        ciHigh: roundOrNull(clvCi.high, 4)
      },
      avgClvPct: roundOrNull(clvCi.mean, 4),
      sampleProgress: {
        pairedGames: n,
        minGames,
        remaining: Math.max(0, minGames - n),
        passed: n >= minGames,
        fraction: minGames > 0 ? Math.min(1, n / minGames) : 1,
        label: `${n}/${minGames} paired games`
      },
      evidence,
      sharpClv: {
        n: og.metrics.sharpClv.n,
        meanPct: og.metrics.sharpClv.meanPct,
        ciLow: og.metrics.sharpClv.ciLow,
        ciHigh: og.metrics.sharpClv.ciHigh,
        slippagePct: slipPct,
        freshExecutableOnly: true
      },
      pinnacleLogLoss: og.metrics.logLoss,
      pinnacleBrier: og.metrics.brier,
      roiAfterSlippage: {
        n: og.metrics.roi.n,
        meanPct: og.metrics.roi.meanPct,
        ciLow: og.metrics.roi.ciLow,
        ciHigh: og.metrics.roi.ciHigh,
        pValue: og.metrics.roi.pValue,
        fdr: og.fdr,
        dsr: og.dsr,
        slippagePct: slipPct
      },
      gates: og.gates,
      diagnostics: {
        readOnly: true,
        byTimeToKickoff: _diagFinalize(diagBuckets, TTK_BUCKETS),
        byLeague: _diagFinalize(diagLeagues)
      },
      stakePolicy: og.gates.stakePolicy,
      slices: gatesOut.slices,
      powerGate: SU.powerGate({ n, sd: brierSd, targetEffect: SU.finite(opts.targetBrierEffect) ?? 0.005, minN: 30 }),
      verification: verifyLog(log)
    };
  }

  /**
   * Convert the forward log into research-audit.js records and build the
   * repository's hash-chained sports-research-audit-v1 bundle.
   */
  function buildAuditBundle(log, games, settings = {}, evidence = {}, options = {}) {
    if (!log || log.schema !== SCHEMA) throw new TypeError("Invalid forward log");
    const verify = verifyLog(log);
    if (!verify.valid) throw new Error(`Forward log chain invalid: ${verify.errors.join(", ")}`);
    const list = Array.isArray(games) ? games : [];
    const byId = new Map();
    for (const g of list) {
      if (!g || g.id === undefined || g.id === null) continue;
      byId.set(String(g.id), g);
      if (g.espnEventId !== undefined && g.espnEventId !== null) byId.set(String(g.espnEventId), g);
    }
    const settledAt = SU.finite(options.now) ?? Date.now();
    const records = [];
    let unsettledSkipped = 0;
    for (const r of log.records) {
      const g = byId.get(String(r.eventId));
      const outcome = outcomeForRecord(r, g);
      if (outcome === null) { unsettledSkipped++; continue; }
      const outAt = SU.finite(g && (g.outcomeAvailableAt ?? g.completedAt ?? g.endTimestamp)) ?? settledAt;
      records.push({
        id: r.id,
        eventId: r.eventId,
        engineVersion: r.engineVersion || "unknown",
        predictionAt: r.predictionAt,
        kickoffAt: r.kickoffAt,
        outcomeAvailableAt: outAt > r.kickoffAt ? outAt : Math.max(settledAt, r.kickoffAt + 1),
        market: MARKET,
        side: r.side,
        modelProbability: r.modelProbability,
        marketProbability: r.marketProbability,
        outcome,
        missingModelData: false,
        inputs: r.inputs,
        quote: r.quote
      });
    }
    if (!records.length) throw new Error("No settled forward predictions yet; cannot build an outcome audit bundle.");
    return RA.createBundle(records, { forwardFrozenParams: log.paramsFrozen, paramsHash: log.paramsHash, ...(settings || {}) }, {
      ...(evidence || {}),
      unsettledSkipped,
      forwardQuoteTimeNote: "Verified provider timestamps are kept as supplied. Unverified ESPN scoreboard quotes carry providerTimestamp=null, use the capture observation time only for input provenance, and fail the audit evaluator freshness gate (unknown-or-invalid-provider-time)."
    }, options || {});
  }

  function loadLog(storage, key = STORAGE_KEY) {
    try {
      if (!storage || typeof storage.getItem !== "function") return null;
      const raw = storage.getItem(key);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.schema !== SCHEMA || !Array.isArray(parsed.records)) return null;
      // Do not rebuild a missing hash chain on load; verifyLog must report it.
      return parsed;
    } catch (_) { return null; }
  }

  function saveLog(storage, log, key = STORAGE_KEY) {
    try {
      if (!storage || typeof storage.setItem !== "function" || !log) return false;
      if (!log.hashChain) refreshChain(log);
      storage.setItem(key, JSON.stringify(log));
      return true;
    } catch (_) { return false; }
  }

  /** Build forward-test candidates from evaluated matchup rows (pre-game only). */
  function candidatesFromEvaluated(evaluatedRows, nowMs = Date.now()) {
    const out = [];
    for (const row of (Array.isArray(evaluatedRows) ? evaluatedRows : [])) {
      if (!row || typeof row !== "object") continue;
      const kickoffAt = SU.finite(row.startTimestamp ?? row.dateMs);
      if (kickoffAt === null || kickoffAt <= nowMs) continue;
      if (row.sport === "soccer") continue; // binary audit schema; soccer uses three-way RPS backtest
      if (row.completed === true || row.statusState === "post" || row.statusState === "in") continue;
      const eventId = String(row.id ?? row.gameId ?? "").trim();
      if (!eventId) continue;
      const homeName = String(row.home || "").trim(), awayName = String(row.away || "").trim();
      if (!homeName || !awayName) continue;
      if (/\bTBA\b/i.test(homeName) || /\bTBA\b/i.test(awayName) || /\bTBD\b/i.test(homeName) || /\bTBD\b/i.test(awayName)) continue;
      // Pair the HOME side with the home model and home market probabilities only.
      // Never mix an AWAY recommendation probability with the HOME market price.
      const modelProbability = SU.finite(row.mlHomeProb);
      const marketProbability = SU.finite(row.nvHome);
      if (modelProbability === null || marketProbability === null) continue;
      const homeMl = SU.finite(row.effHomeMl ?? row.homeMl);
      const awayMl = SU.finite(row.effAwayMl ?? row.awayMl);
      if (homeMl === null || awayMl === null || !SU.validAmericanOdds(homeMl) || !SU.validAmericanOdds(awayMl)) continue;
      const sourceQuoteAt = SU.finite(row.sourceQuoteAt);
      const now = nowMs;
      // Only explicit provider timestamps count. Rows flagged unverified by the
      // evaluator (or derived from capture time) are never upgraded here.
      const hasProviderTime = sourceQuoteAt !== null && sourceQuoteAt > 0 && sourceQuoteAt <= now && row.sourceQuoteVerified !== false;
      out.push({
        eventId,
        league: row.league || "",
        sport: row.sport || "",
        matchup: `${awayName} @ ${homeName}`,
        side: "HOME",
        modelProbability,
        marketProbability,
        kickoffAt,
        predictionAt: now,
        quoteBook: row.bookName || "ESPN consensus",
        homeOdds: homeMl, awayOdds: awayMl,
        sourceQuoteAt: hasProviderTime ? sourceQuoteAt : null,
        quoteTimeVerified: hasProviderTime,
        source: hasProviderTime
          ? "ESPN public feed"
          : "ESPN scoreboard (odds observed at capture; provider timestamp unavailable)"
      });
    }
    return out;
  }

  return Object.freeze({
    SCHEMA, STORAGE_KEY, MARKET, EVIDENCE_MIN_GAMES,
    GATE_CLV_MIN_BETS, GATE_LOG_LOSS_MIN_BETS, GATE_ROI_MIN_BETS, GATE_SLIPPAGE_PCT, GATE_FDR_ALPHA, GATE_DSR_THRESHOLD,
    freezeParams, hashParams, hashParamsLegacy, createLog, createFreeze, appendPrediction, appendCandidates,
    verifyLog, evaluateLog, buildAuditBundle, loadLog, saveLog, classifyEvidence, classifyThreeGates, closingOddsForSide,
    sharpCloseProb, bhAdjust, calculateDeflatedSharpe, evaluateGatesForRows, timeToKickoffBucket,
    candidatesFromEvaluated, outcomeForRecord, refreshChain
  });
});
