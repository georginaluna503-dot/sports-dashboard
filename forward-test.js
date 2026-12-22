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
    if (!clv || clvN <= 0) reasons.push("CLV 95% CI unavailable");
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

  function hashParams(params) {
    return RA.computeHashChain([params && typeof params === "object" ? params : {}]).links[0].recordHash;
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
    if (f.paramsHash && log.paramsHash && f.paramsHash !== log.paramsHash && opts.allowParamsMismatch !== true) {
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
    const paramsMatch = log.paramsHash === expectedParamsHash;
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
      if (r && r.paramsHash && log.paramsHash && r.paramsHash !== log.paramsHash) { pregameValid = false; errors.push(`record-${i}-params-mismatch`); }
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
      if (takenOdds !== null && SU.validAmericanOdds(takenOdds)) {
        pricedBets += 1;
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
        const takenP = SU.impliedProb(takenOdds), closeP = SU.impliedProb(closeOdds);
        if (takenP !== null && closeP !== null) clvValues.push((closeP - takenP) * 100);
      } else if (y === 1) wins += 1; else losses += 1;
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
    freezeParams, hashParams, createLog, createFreeze, appendPrediction, appendCandidates,
    verifyLog, evaluateLog, buildAuditBundle, loadLog, saveLog, classifyEvidence, closingOddsForSide,
    candidatesFromEvaluated, outcomeForRecord, refreshChain
  });
});
