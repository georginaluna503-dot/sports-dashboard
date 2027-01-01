// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * engine-props.js — Prop Evaluation Pipeline (UMD)
 *
 * Developer Notes:
 * - Split out of engine-evaluation.js to keep the evaluation module focused
 *   on matchup pricing. Owns injury usage shocks, book counting, prop data
 *   quality labels, and usage redistribution wiring.
 * - Prop evaluation is split into context, model, market/decision, and
 *   portfolio/line-shopping helpers.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EngineProps = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";
  const _MATH = (typeof globalThis !== "undefined" && globalThis.EngineMath)
    || (typeof require === "function" ? require("./engine-math.js") : null);
  const _PRICING = (typeof globalThis !== "undefined" && globalThis.EnginePropPricing)
    || (typeof require === "function" ? require("./engine-prop-pricing.js") : null);
  function applyTierPricing(rows, options = {}, stateRef = null) {
    if (!_PRICING || typeof _PRICING.priceTieredProps !== "function") return rows;
    const diag = {};
    const res = _PRICING.priceTieredProps(rows, { ...options, diagnostics: diag });
    if (stateRef) { const prev = stateRef._propTierDiagnostics; if (!prev || !(Number(prev.normalized) > Number(diag.normalized))) stateRef._propTierDiagnostics = diag; }
    return res;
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

  function createPropEvaluation(ctx) {
  const hasFiniteValue = _MATH.hasNum;
  const {
    DEFAULT_MC_TRIALS,
    resolveMcTrialBudget,
    bayesianPropShrinkage,
    computePropDownsideAdjustment,
    blendLogitProbability,
    buildScoreLookupIndex,
    calibratePropProbability,
    canonicalPlayerKey,
    canonicalTeamKey,
    clamp,
    clampProb,
    computePlayerCompositeValue,
    computePropOverUnderProb,
    selectPropDistribution,
    computeSituationalModifiers,
    expectedValue,
    findGameInIndex,
    getEmpiricalBinConfidence,
    getLeagueScoringBaseline,
    getPlayerStatProfile,
    getPropCalibrationUncertainty,
    getStatDispersionCV,
    getTeamFeature,
    impliedProb,
    noVigTwoWay,
    normalizePlayerStatKey,
    probToAmerican,
    quantKellySizing,
    ratingStore,
    resolveGameTimeForProp,
    resolveGameTimestampForProp,
    runPropPosterior,
    runPropMonteCarlo,
    SHARP_BOOK_RANK,
    shinNoVig,
    solvePortfolioKelly,
    solvePortfolioKellyAsync,
    simulateCorrelatedPropsCopula,
    simulateCorrelatedPropsCopulaAsync,
    applyTeammateUsageRedistribution,
    teamNamesMatch,
    normalizeInjuryStatus,
    getLedgerExecutionFeedback,
    snapshotEngineState,
    logMath,
    state
  } = ctx;
  const logProps = typeof logMath === "function" ? logMath : () => {};
  const COMBO_COMPONENT_KEYS = Object.freeze({
    pra: ["points", "rebounds", "assists"],
    pts_rebs: ["points", "rebounds"],
    pts_asts: ["points", "assists"],
    rebs_asts: ["rebounds", "assists"],
    blks_stls: ["blocks", "steals"],
    goal_assist: ["goals", "assists"],
    rush_rec_yards: ["rushing_yards", "receiving_yards"]
  });
  const ONE_SIDED_SCORER_RE = /\b(?:first|last|anytime)\s+(?:goal\s*scor(?:er)?|goalscorer|td|touchdown(?:\s+scorer)?)\b/i;
  // Shared quote freshness cutoff for the verdict, badge and blocked bucket.
  // Keep in sync with PROP_STALE_QUOTE_MAX_MIN in stats-utils.js.
  const PROP_STALE_QUOTE_MAX_MIN = 120;
  function recordPropDropFunnel(source, rawCount, rows) {
    const list = Array.isArray(rows) ? rows : [];
    const counts = { source: String(source || "local"), workerFetched: Math.max(0, Number(rawCount) || 0), normalized: 0, eventMatched: 0, priced: 0, blocked: 0, hiddenPinnacle: 0, activeEvaluated: 0, playableOver: 0, playableUnder: 0, leansOver: 0, leansUnder: 0, tierCounts: { DIRECT_2SIDED: 0, SYNTHETIC_2SIDED: 0, SHARP_ANCHORED: 0, LADDER_MODEL: 0 }, blockedByReason: {} };
    for (const p of list) {
      if (!p || typeof p !== "object") continue;
      counts.normalized++;
      if (p.eventId || p.gameId || p.espnEventId || p.canonicalKey) counts.eventMatched++;
      if (p.tierHidden === true) { counts.hiddenPinnacle++; continue; }
      counts.activeEvaluated++;
      if (p.tierPlayable === true && p.propTier) {
        counts.priced++;
        if (counts.tierCounts[p.propTier] !== undefined) counts.tierCounts[p.propTier]++;
        const side = (p.signal === "OVER" || p.signal === "UNDER") ? p.signal : p.tierSide;
        if (side === "OVER") counts.playableOver++; else if (side === "UNDER") counts.playableUnder++;
        if (side && p.signal !== side) { if (side === "OVER") counts.leansOver++; else counts.leansUnder++; }
      } else if (p.tierBlocked === true) {
        counts.blocked++;
        const reason = p.tierBlockReason || "NO_TWO_SIDED_PRICE";
        counts.blockedByReason[reason] = (counts.blockedByReason[reason] || 0) + 1;
      }
    }
    if (state) {
      state._propDropFunnel = counts;
      const pipe = state.propsPipeline && typeof state.propsPipeline === "object" ? state.propsPipeline : null;
      if (pipe && Number.isFinite(Number(pipe.dedupRaw))) { counts.dedupRaw = Number(pipe.dedupRaw); counts.dedupedCount = Number(pipe.dedupedCount); counts.duplicatesRemoved = Number(pipe.duplicatesRemoved); }
    }
    const td = state && state._propTierDiagnostics && typeof state._propTierDiagnostics === "object" ? state._propTierDiagnostics : null;
    if (td) { counts.quarantined = Number(td.quarantined) || 0; counts.quarantineReasons = td.quarantineReasons || {}; counts.pinnacleFunnel = td.pinnacleFunnel || null; }
    const tc = counts.tierCounts;
    const br = Object.entries(counts.blockedByReason).map(([k, v]) => `${k} ${v}`).join(", ") || "none";
    const pf = counts.pinnacleFunnel;
    const pinTxt = pf ? ` · Pinnacle pinPropsTotal ${pf.pinPropsTotal} → pinEventMatched ${pf.pinEventMatched} → pinAthleteMatched ${pf.pinAthleteMatched} → pinMarketMatched ${pf.pinMarketMatched} → anchoredCount ${Number(pf.anchoredCount) || 0} → syntheticCount ${Number(pf.syntheticCount) || 0}` : "";
    const dedupeTxt = Number.isFinite(Number(counts.dedupRaw)) ? ` · dedupe ${counts.dedupRaw} raw → ${counts.dedupedCount} deduped → ${counts.duplicatesRemoved} duplicates removed` : "";
    const msg = `Prop drop funnel (${counts.source}): workerFetched ${counts.workerFetched}${dedupeTxt} → normalized ${counts.normalized} → eventMatched ${counts.eventMatched} → priced ${counts.priced} (Direct ${tc.DIRECT_2SIDED}, Sharp ${tc.SHARP_ANCHORED}, Synthetic ${tc.SYNTHETIC_2SIDED}, Ladder ${tc.LADDER_MODEL}) → blocked ${counts.blocked} (${br}) → activeEvaluated ${counts.activeEvaluated} (OVER ${counts.playableOver} / UNDER ${counts.playableUnder}, leans ${counts.leansOver}/${counts.leansUnder}, hiddenPinnacle ${counts.hiddenPinnacle})${pinTxt}`;
    try { logProps(msg, "info"); } catch (_) {}
    try { if (typeof console !== "undefined" && typeof console.info === "function") console.info("[PropFunnel]", msg); } catch (_) {}
    return counts;
  }

  function dedupePropsForEval(rawProps) {
    if (!_PRICING || typeof _PRICING.dedupePropPool !== "function") return Array.isArray(rawProps) ? rawProps : [];
    const res = _PRICING.dedupePropPool(rawProps);
    if (state) {
      const prev = state.propsPipeline && typeof state.propsPipeline === "object" ? state.propsPipeline : {};
      state.propsPipeline = { ...prev, dedupRaw: res.rawCount, dedupedCount: res.dedupedCount, duplicatesRemoved: res.duplicatesRemoved };
    }
    try { logProps(`Prop dedupe: ${res.rawCount} raw -> ${res.dedupedCount} deduped -> ${res.duplicatesRemoved} duplicates removed`, "info"); } catch (_) {}
    return res.rows;
  }
  function safeEvaluateSingleProp(p, env) {
    try { return evaluateSingleProp(p, env); }
    catch (err) {
      const ev = String((p && (p.eventId || p.gameId || p.espnEventId || p.id)) || "unknown");
      const ck = String((p && (p.canonicalKey || p.id || p.player)) || "unknown");
      try { logProps(`Prop eval failed eventId=${ev} canonicalKey=${ck}: ${err && err.message ? err.message : err}`, "warn"); } catch (_) {}
      return Object.assign({}, p, {
        propTier: null, tierPlayable: false, tierBlocked: true, tierHidden: false, tierBlockReason: "NO_EDGE_PASS",
        primaryBlockReason: "NO_EDGE_PASS", signal: "PASS", sideLean: null, paperLean: null, paperBlocked: true,
        evalError: String((err && err.message) || err || "error")
      });
    }
  }

  function propGameIdentity(p) {
    if (!p) return "";
    const explicit = p.gameId || p.matchup || p.game;
    if (explicit) return String(explicit);
    return `${p.team || ""}|${p.startTimestamp || p.dateIso || p.date || ""}`;
  }

  function propLineIdentity(p, line) {
    return `${propGameIdentity(p)}|${canonicalPlayerKey(p && p.player)}|${normalizePlayerStatKey(p && p.market, p && p.sport)}|${Number(line)}`;
  }

  function getPropPeriodScale(marketName = "") {
    const m = String(marketName || "");
    if (/(?:^|[\s\-–—(])(?:1st|2nd|3rd|4th|first|second|third|fourth)\s+quarter\b|\b[1-4]q\b/i.test(m)) return 0.25;
    if (/(?:^|[\s\-–—(])(?:1st|2nd|first|second)\s+half\b|\b[12]h\b/i.test(m)) return 0.5;
    return 1;
  }

  function scaleProfileForPeriod(profile, scale) {
    if (!profile || scale === 1) return profile;
    const sc = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) ? Number((Number(v) * scale).toFixed(4)) : v;
    return {
      ...profile,
      avg: sc(profile.avg),
      sd: sc(profile.sd),
      curSeasonAvg: sc(profile.curSeasonAvg),
      lastSeasonAvg: sc(profile.lastSeasonAvg),
      rSpecific: sc(profile.rSpecific),
      recentVals: Array.isArray(profile.recentVals) ? profile.recentVals.map(sc) : profile.recentVals
    };
  }

  function computeInjuryUsageShock(playerKey, teamKey, market = "", sport = "", outByTeam = null, roleOnly = false) {
    if (!teamKey || !outByTeam) return 1.0;
    let outs = outByTeam.get(teamKey);
    if (!outs && typeof teamNamesMatch === "function") {
      for (const [k, list] of outByTeam.entries()) {
        if (teamNamesMatch(k, teamKey)) { outs = list; break; }
      }
    }
    if (!outs || !outs.length) return 1.0;
    let totalImpact = 0, qbOut = false;
    const mktU = String(market || "").toUpperCase();
    const sp = String(sport || "other").toLowerCase();
    for (const o of outs) {
      if (o.pk === playerKey) continue;
      totalImpact += o.impact;
      if (sp === "football" && /QB/i.test(o.pos || "")) qbOut = true;
    }
    if (qbOut && /REC|YDS|TD/i.test(mktU) && !/RUSH/i.test(mktU)) return 0.90;
    if (qbOut && /RUSH|ATT/i.test(mktU)) return 1.06;
    // Generic teammate-out usage is applied once by applyTeammateUsageRedistribution.
    if (roleOnly) return 1.0;
    const elas = /REB|BOARD/i.test(mktU) ? 0.30 : (/AST|PASS/i.test(mktU) ? 0.42 : 0.45);
    return clamp(1 + Math.min(0.12, totalImpact * elas), 0.88, 1.12);
  }

  function computePropLineContext(lineProps) {
    const propBookCounts = new Map();
    for (const rp of lineProps) {
      if (!rp || !rp.player || !Number.isFinite(Number(rp.line))) continue;
      const bKey = propLineIdentity(rp, rp.line);
      if (!propBookCounts.has(bKey)) propBookCounts.set(bKey, new Set());
      propBookCounts.get(bKey).add(String(rp.sportsbook || rp.source || "Unknown"));
    }
    const sharpAnchorMap = new Map();
    for (const p of lineProps) {
      if (!p || !p.player || !Number.isFinite(Number(p.line))) continue;
      const bKey = String(p.sportsbook || "").toLowerCase();
      const rank = SHARP_BOOK_RANK[bKey] || 99;
      if (rank >= 99) continue;
      // Prevent stale/future sharp rows from acting as live anchors.
      const _ts = Number(p.quoteTs || p.oddsUpdatedAt || p.sourceQuoteAt || 0);
      if (_ts > 0) {
        const _ms = _ts < 1e12 ? _ts * 1000 : _ts;
        if (_ms - Date.now() > 60 * 1000) continue;
        if (Date.now() - _ms > 30 * 60 * 1000) continue;
      }
      const hasO = p.overOdds !== null && p.overOdds !== undefined && p.overOdds !== "" && Number.isFinite(Number(p.overOdds)) && Number(p.overOdds) !== 0;
      const hasU = p.underOdds !== null && p.underOdds !== undefined && p.underOdds !== "" && Number.isFinite(Number(p.underOdds)) && Number(p.underOdds) !== 0;
      if (!hasO || !hasU) continue;
      const k = propLineIdentity(p, p.line);
      const cur = sharpAnchorMap.get(k);
      if (!cur || rank < cur.rank) {
        const [pwr] = noVigTwoWay(p.overOdds, p.underOdds);
        const [shn] = shinNoVig([p.overOdds, p.underOdds]);
        sharpAnchorMap.set(k, { rank, nvOver: 0.5 * (pwr + shn), book: p.sportsbook });
      }
    }
    return { propBookCounts, sharpAnchorMap };
  }

  function preparePropEvaluationContext(rawProps, options = {}) {
    const useFullSim = typeof options.fullSim === "boolean" ? options.fullSim : rawProps.length <= 1500;
    const scoreIdx = buildScoreLookupIndex(state.scores);
    const outByTeam = new Map();
    if (ratingStore.injuries.size > 0) {
      for (const [injPk, injObj] of ratingStore.injuries.entries()) {
        const sc = String(injObj?.statusCode || injObj?.status || "").toLowerCase();
        const norm = typeof normalizeInjuryStatus === "function" ? normalizeInjuryStatus(injObj?.statusCode || injObj?.status || "") : null;
        const tier = norm ? norm.tier : (/^(out|out_first_half|injured_list|suspended)$/.test(sc) ? "OUT" : (sc === "doubtful" ? "DOUBTFUL" : "NONE"));
        if (tier !== "OUT" && tier !== "DOUBTFUL") continue;
        const tk = canonicalTeamKey(injObj.team || "");
        if (!tk) continue;
        const pStat = ratingStore.playerStats.get(injPk);
        const rawImp = pStat ? clamp(computePlayerCompositeValue(pStat) / 30, 0.04, 0.28) : 0.08;
        const impact = tier === "DOUBTFUL" ? rawImp * 0.5 : rawImp;
        if (!outByTeam.has(tk)) outByTeam.set(tk, []);
        outByTeam.get(tk).push({ pk: injPk, impact, pos: injObj.position || pStat?.position || "", teamName: injObj.team || tk });
      }
    }
    let propBookCounts, sharpAnchorMap;
    if (Array.isArray(options.propBookCounts) && Array.isArray(options.sharpAnchors)) {
      // Worker chunks receive the full-slate line context from the client so a
      // split game keeps the same book count and sharp anchor as local.
      propBookCounts = new Map();
      for (const entry of options.propBookCounts) {
        if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
        propBookCounts.set(entry[0], Math.max(1, Math.floor(Number(entry[1]) || 1)));
      }
      sharpAnchorMap = new Map();
      for (const entry of options.sharpAnchors) {
        if (!Array.isArray(entry) || typeof entry[0] !== "string" || !entry[1] || typeof entry[1] !== "object") continue;
        sharpAnchorMap.set(entry[0], {
          rank: Number.isFinite(Number(entry[1].rank)) ? Number(entry[1].rank) : 99,
          nvOver: Number(entry[1].nvOver),
          book: String(entry[1].book || "")
        });
      }
    } else {
      ({ propBookCounts, sharpAnchorMap } = computePropLineContext(rawProps));
    }
    const teammateInjuries = [];
    if (ratingStore.injuries.size > 0) {
      for (const [injPk, injObj] of ratingStore.injuries.entries()) {
        const w = typeof normalizeInjuryStatus === "function" ? normalizeInjuryStatus(injObj?.statusCode || injObj?.status || "").weight : 0;
        if (!(w > 0)) continue;
        const injTeam = injObj?.team || "";
        teammateInjuries.push({ pk: injPk, playerKey: canonicalPlayerKey(injObj?.player || ""), w, teamRaw: injTeam, teamKey: canonicalTeamKey(injTeam) });
      }
    }
    return {
      useFullSim, scoreIdx, outByTeam, propBookCounts, sharpAnchorMap, teammateInjuries,
      teammateTeamCache: new Map(), sitModCache: new Map(), profileCache: new Map(),
      leagueBaselineCache: new Map(), teamFeatureCache: new Map(), gameTimeCache: new Map()
    };
  }

  function getCachedTeammateUse(env, projection, p, resolvedTeam, pkSelf) {
    const baseProj = Number(projection);
    if (!Number.isFinite(baseProj) || baseProj <= 0 || !env.teammateInjuries || !env.teammateInjuries.length) {
      return { adjustedProjection: baseProj, usageBoostPct: 0, scratchedTeammates: 0 };
    }
    const teamStr = String(resolvedTeam || "");
    const tk = canonicalTeamKey(teamStr);
    if (!tk) return { adjustedProjection: baseProj, usageBoostPct: 0, scratchedTeammates: 0 };
    let list = env.teammateTeamCache.get(teamStr);
    if (!list) {
      list = [];
      for (const it of env.teammateInjuries) {
        if (it.teamKey === tk || (typeof teamNamesMatch === "function" && teamNamesMatch(it.teamRaw, teamStr))) list.push(it);
      }
      env.teammateTeamCache.set(teamStr, list);
    }
    if (!list.length) return { adjustedProjection: baseProj, usageBoostPct: 0, scratchedTeammates: 0 };
    let missingShare = 0, scratchedTeammates = 0;
    for (const it of list) {
      if (it.pk === pkSelf || (it.playerKey && it.playerKey === pkSelf)) continue;
      scratchedTeammates++;
      missingShare += 0.045 * it.w;
    }
    const usageBoostPct = clamp(missingShare * 0.65, 0, 0.18);
    const isEfficiencyStat = /pct|percent|%|average|avg\b|era|whip/i.test(String(p.market || ""));
    const adjustedProjection = isEfficiencyStat ? baseProj : Number((baseProj * (1 + usageBoostPct)).toFixed(3));
    return { adjustedProjection, usageBoostPct: Number((usageBoostPct * 100).toFixed(2)), scratchedTeammates };
  }

  function getCachedLeagueBaseline(env, sport, league) {
    const key = `${sport || ""}|${league || ""}`;
    if (env.leagueBaselineCache.has(key)) return env.leagueBaselineCache.get(key);
    const val = getLeagueScoringBaseline(sport, league);
    env.leagueBaselineCache.set(key, val);
    return val;
  }

  function getCachedTeamFeature(env, sport, teamName, league) {
    const key = `${sport || ""}|${teamName || ""}|${league || ""}`;
    if (env.teamFeatureCache.has(key)) return env.teamFeatureCache.get(key);
    const val = teamName ? getTeamFeature(sport, teamName, league) : null;
    env.teamFeatureCache.set(key, val);
    return val;
  }

  function getCachedSituationalModifiers(env, game, sport) {
    const key = `${game.id || game.espnEventId || `${game.away || ""}@${game.home || ""}`}|${sport || ""}`;
    if (env.sitModCache.has(key)) return env.sitModCache.get(key);
    const val = computeSituationalModifiers(game, sport);
    env.sitModCache.set(key, val);
    return val;
  }

  // Find the projection whose model over-probability matches the de-vigged
  // market probability. Used only as a MARKET_PRIOR fallback when no player
  // game-log profile exists, so a priced prop is never dropped.
  function marketImpliedProjection({ line, sd, targetOver, market, sport }) {
    const target = clampProb(Number(targetOver));
    const safeSd = Math.max(0.35, Number(sd) || 1);
    let lo = Math.max(0.01, line - 3 * safeSd);
    let hi = Math.max(lo + 0.02, line + 3 * safeSd);
    for (let i = 0; i < 32; i++) {
      const mid = (lo + hi) / 2;
      const over = computePropOverUnderProb({ line, projection: mid, sd: safeSd, market, sport }).overProb;
      if (over < target) lo = mid; else hi = mid;
    }
    return Number(((lo + hi) / 2).toFixed(2));
  }

  function getHealthyMinutes(vals) {
    const nums = (Array.isArray(vals) ? vals : []).map(Number).filter(Number.isFinite);
    if (!nums.length) return [];
    const sorted = [...nums].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const floor = Number.isFinite(median) ? median * 0.5 : 0;
    return nums.filter(v => v >= floor);
  }
  function computePropProjMin(p, profile, periodScale, minProfile) {
    const mp = minProfile || scaleProfileForPeriod(getPlayerStatProfile(p.player, "MIN", p.sport), periodScale);
    const healthy = getHealthyMinutes(mp?.recentVals || []);
    const seasonAvgRaw = Number.isFinite(Number(mp?.curSeasonAvg)) ? Number(mp.curSeasonAvg) : (Number.isFinite(Number(mp?.avg)) ? Number(mp.avg) : null);
    if (healthy.length < 3) return seasonAvgRaw !== null ? Number(seasonAvgRaw.toFixed(1)) : null;
    const l5 = healthy.slice(-Math.min(5, healthy.length));
    const l10 = healthy.slice(-Math.min(10, healthy.length));
    const l5Avg = l5.reduce((a, b) => a + b, 0) / Math.max(1, l5.length);
    const l10Avg = l10.reduce((a, b) => a + b, 0) / Math.max(1, l10.length);
    const seasonAvg = seasonAvgRaw !== null ? seasonAvgRaw : (healthy.reduce((a, b) => a + b, 0) / healthy.length);
    return Number((0.5 * l5Avg + 0.3 * l10Avg + 0.2 * seasonAvg).toFixed(1));
  }
  function computePropRateShrink(p, profile, minProfile, periodScale) {
    const mp = minProfile || scaleProfileForPeriod(getPlayerStatProfile(p.player, "MIN", p.sport), periodScale);
    const sp = profile || null;
    const statVals = Array.isArray(sp?.recentVals) ? sp.recentVals.map(Number) : [];
    const minVals = Array.isArray(mp?.recentVals) ? mp.recentVals.map(Number) : [];
    const n = Math.min(statVals.length, minVals.length);
    if (n < 1) return 1;
    const alignedStat = statVals.slice(-n);
    const alignedMin = minVals.slice(-n);
    const sortedMin = [...alignedMin].filter(Number.isFinite).sort((a, b) => a - b);
    const median = sortedMin.length ? sortedMin[Math.floor(sortedMin.length / 2)] : NaN;
    const floor = Number.isFinite(median) ? median * 0.5 : 0;
    let sumStat = 0, sumMin = 0, count = 0;
    for (let i = 0; i < n; i++) {
      const s = alignedStat[i], m = alignedMin[i];
      if (!Number.isFinite(s) || !Number.isFinite(m) || m < floor) continue;
      sumStat += s; sumMin += m; count++;
    }
    if (count < 1) return 1;
    const rawRate = sumStat / Math.max(1, sumMin);
    let priorRate = rawRate;
    if (Number.isFinite(Number(sp?.curSeasonAvg)) && Number.isFinite(Number(mp?.curSeasonAvg)) && Number(mp.curSeasonAvg) > 0) priorRate = Number(sp.curSeasonAvg) / Number(mp.curSeasonAvg);
    const rateShrink = (count * rawRate + 5 * priorRate) / (count + 5);
    return Number(Math.min(1, Math.max(0, rateShrink)).toFixed(3));
  }
  function parseQuoteTimestampMs(raw) {
    if (raw === null || raw === undefined || raw === "") return 0;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
    const s = String(raw).trim();
    if (!s) return 0;
    if (/^\d{10,13}$/.test(s)) { const n = Number(s); return n < 1e12 ? n * 1000 : n; }
    let iso = s;
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(iso)) iso = `${iso.replace(" ", "T")}Z`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) && ms > 0 ? ms : 0;
  }
  function resolvePropRowContext(p, env) {
    const periodScale = getPropPeriodScale(p.market);
    const comboMarketKeys = new Set(["pra", "pts_rebs", "pts_asts", "rebs_asts", "blks_stls", "goal_assist", "rush_rec_yards"]);
    const isComboMarket = comboMarketKeys.has(normalizePlayerStatKey(p.market, p.sport));
    const profileKey = `${p.player || ""}|${p.market || ""}|${p.sport || ""}|${periodScale}`;
    const minProfile = scaleProfileForPeriod(getPlayerStatProfile(p.player, "MIN", p.sport), periodScale);
    let profile;
    if (env.profileCache.has(profileKey)) profile = env.profileCache.get(profileKey);
    else {
      profile = scaleProfileForPeriod(getPlayerStatProfile(p.player, p.market, p.sport), periodScale);
      env.profileCache.set(profileKey, profile);
    }
    const line = Number(p.line);
    // Require at least 5 historical games before the game-log model can price
    // a prop. A season-average profile from ESPN carries gamesPlayed, so a
    // regular with 5+ games stays eligible even when per-game logs are thin.
    const historyGames = Math.max(Number(profile?.recentVals?.length) || 0, Number(profile?.gamesPlayed) || 0);
    const hasSeasonAvg = Boolean(profile && profile.curSeasonAvg !== null && profile.curSeasonAvg !== undefined && Number(profile.gamesPlayed) >= 5);
    const hasProfile = Boolean(profile && (historyGames >= 5 || hasSeasonAvg));
    const lowSample = Boolean(profile && !hasProfile);
    let projection, sd, rSpecific = null, overHits = 0, underHits = 0, totalRecent = 0, hitRateOverPct = null, hitRateUnderPct = null;
    let projectionMean = null, projectionMedian = null, skewAdjustment = 0;
    let marketPrior = false, marketPriorOver = null;
    const cv = getStatDispersionCV(p.market, p.sport);

    const pk = canonicalPlayerKey(p.player);
    const resolvedTeam = (p.team && p.team !== p.league && !/^Team\s+/i.test(p.team)) ? p.team : (profile?.team || p.team);
    const inj = ratingStore.injuries.get(pk) || null;
    const lin = ratingStore.lineups.get(pk) || null;
    const teamInj = ratingStore.teamInjuries.get(canonicalTeamKey(resolvedTeam || "")) || { outCount: 0, doubtfulCount: 0 };
    const injCode = String(inj?.statusCode || "").toLowerCase();
    const injNorm = typeof normalizeInjuryStatus === "function" ? normalizeInjuryStatus(inj?.statusCode || inj?.status || "") : null;
    const propInjRaw = String(p.injuryStatus || p.injury || p.injuryCode || p.playerStatus || "").trim();
    const propInjNorm = propInjRaw && typeof normalizeInjuryStatus === "function" ? normalizeInjuryStatus(propInjRaw) : null;
    const injTierRank = { OUT: 3, DOUBTFUL: 2, QUESTIONABLE: 1, NONE: 0 };
    const effInjTier = [injNorm && injNorm.tier, propInjNorm && propInjNorm.tier].filter(Boolean).sort((a, b) => (injTierRank[b] || 0) - (injTierRank[a] || 0))[0] || "NONE";
    const isOut = p.isOut === true || (effInjTier === "OUT") || (!injNorm && !propInjNorm && /^(out|out_first_half|injured_list|suspended)$/.test(injCode));
    const isDoubtful = p.isDoubtful === true || (effInjTier === "DOUBTFUL") || (!injNorm && !propInjNorm && injCode === "doubtful");
    const isQuestionable = p.isQuestionable === true || (effInjTier === "QUESTIONABLE") || (!injNorm && !propInjNorm && /^(questionable|game_time_decision|day_to_day|gtd)$/.test(injCode)) || /^(q|gtd|questionable|game[\s_-]*time[\s_-]*decision|day[\s_-]*to[\s_-]*day)$/i.test(propInjRaw);
    const rowInjuryStatus = isOut ? "OUT" : (isDoubtful ? "DOUBTFUL" : (isQuestionable ? "QUESTIONABLE" : ""));
    const injMult = isOut ? 0.0 : (isDoubtful ? 0.93 : (isQuestionable ? 0.975 : 1.0));
    const bookEntry = env.propBookCounts.get(propLineIdentity(p, line));
    const propBookCount = bookEntry instanceof Set ? bookEntry.size : Math.max(1, Number(bookEntry) || 1);
    let oddsTs = parseQuoteTimestampMs(p.quoteTs) || parseQuoteTimestampMs(p.oddsUpdatedAt) || parseQuoteTimestampMs(p.sourceQuoteAt) || 0;
    const rawQuoteAgeMin = oddsTs > 0 ? (Date.now() - oddsTs) / 60000 : null;
    // Treat small clock skew (<= 5 min) as fresh; never flag sane quotes as future.
    const CLOCK_SKEW_TOLERANCE_MIN = 1;
    const quoteAgeExactMin = rawQuoteAgeMin !== null && rawQuoteAgeMin < 0 && rawQuoteAgeMin >= -CLOCK_SKEW_TOLERANCE_MIN ? 0 : rawQuoteAgeMin;
    const quoteAgeMin = quoteAgeExactMin === null ? null : Math.round(quoteAgeExactMin);
    const sourceRaw = String(p.sportsbook || p.source || "ESPN BET");
    const dataSourceLabel = sourceRaw === "BetBetter"
      ? (p.importedBb ? "BetBetter (imported JSON)" : "BetBetter (public feed)")
      : (sourceRaw === "PrizePicks" ? (p.importedPp ? "PrizePicks (imported JSON)" : "PrizePicks (public/import feed)")
        : (/^pinnacle/i.test(sourceRaw) ? "Pinnacle sharp feed" : `${sourceRaw} (public feed)`));
    const weakSingleBook = propBookCount < 2;
    const weakStaleQuote = quoteAgeExactMin === null || quoteAgeExactMin > 2 || quoteAgeExactMin < 0 || (propBookCount < 2 && (quoteAgeExactMin === null || quoteAgeExactMin > 360 || (Number.isFinite(Number(p.sampleCount)) && Number(p.sampleCount) <= 2)));
    const evQuality = isOut ? "OUT" : (weakSingleBook ? "WEAK_SINGLE_BOOK" : (weakStaleQuote ? "WEAK_STALE_QUOTE" : "OK"));
    const quoteQualityLabel = quoteAgeExactMin === null
      ? "WEAK: quote age unknown"
      : (quoteAgeExactMin < 0 ? "WEAK: quote time in future" : (weakStaleQuote ? `WEAK: quote ${quoteAgeMin} min old` : "OK"));
    const evQualityLabel = isOut ? "OUT" : (weakSingleBook ? `WEAK: ${propBookCount} book${propBookCount === 1 ? "" : "s"}` : quoteQualityLabel);
    let teammateUse = { usageBoostPct: 0, scratchedTeammates: 0 };
    const usageShock = (!isOut && teamInj.outCount > 0)
      ? computeInjuryUsageShock(pk, canonicalTeamKey(resolvedTeam || ""), p.market, p.sport, env.outByTeam, true)
      : 1.0;

    const tkProp = canonicalTeamKey(resolvedTeam || "");
    const matchedGame = findGameInIndex(env.scoreIdx, p.gameId, p.sport, p.matchup, tkProp);
    let isHomePlayer = false, oppTeamName = "", oppDefMult = 1.0, paceMult = 1.0, homeMult = 1.0;
    const starterMult = lin?.role === "starter" ? 1.02 : 1.0;
    if (matchedGame) {
      const hKeyG = canonicalTeamKey(matchedGame.homeFull || matchedGame.home);
      const aKeyG = canonicalTeamKey(matchedGame.awayFull || matchedGame.away);
      isHomePlayer = tkProp && (tkProp === hKeyG || tkProp === canonicalTeamKey(matchedGame.home));
      oppTeamName = isHomePlayer ? (matchedGame.awayFull || matchedGame.away) : (matchedGame.homeFull || matchedGame.home);
      const oppFeat = oppTeamName ? getCachedTeamFeature(env, p.sport, oppTeamName, p.league) : null;
      if (oppFeat && oppFeat.games >= 2) oppDefMult = clamp(1 + 0.35 * (oppFeat.def - 1), 0.85, 1.15);
      const lgAvg2 = getCachedLeagueBaseline(env, p.sport, p.league).avg * 2;
      if (Number.isFinite(Number(matchedGame.overUnder)) && matchedGame.overUnder > 0 && lgAvg2 > 0) {
        paceMult = clamp(1 + 0.20 * ((Number(matchedGame.overUnder) / lgAvg2) - 1), 0.92, 1.08);
      }
      homeMult = isHomePlayer ? 1.015 : 0.985;
    }
    const isCountingStat = /point|pts|assist|ast|pass|rush|rec|yard|goal|shot|pra/i.test(String(p.market || ""));
    const downside = typeof computePropDownsideAdjustment === "function"
      ? computePropDownsideAdjustment({ sport: p.sport, market: p.market, homeSpread: matchedGame?.homeSpread ?? null, isHomePlayer, recentVals: profile?.recentVals || [] })
      : { multiplier: 1, blowoutMult: 1, foulTroubleMult: 1, lowMinuteFraction: 0, reason: "unavailable" };
    const propSit = matchedGame ? getCachedSituationalModifiers(env, matchedGame, p.sport) : { totalMult: 1.0, passMult: 1.0 };
    const isPassOrRec = /pass|rec|comp|att|td/i.test(String(p.market || ""));
    const sitPropMult = isCountingStat ? (propSit.totalMult * (isPassOrRec ? propSit.passMult : 1.0)) : 1.0;
    const contextMult = isOut ? 1.0 : clamp(oppDefMult * paceMult * homeMult * starterMult * injMult * usageShock * downside.multiplier * sitPropMult, 0.75, 1.25);

    if (hasProfile) {
      const bayes = bayesianPropShrinkage({ line, profile, sport: p.sport, market: p.market, lineDisplay: p.lineDisplay, allowedWagerTypes: p.allowedWagerTypes });
      const rawBayes = bayes.bayesMean * contextMult;
      const rawMean = (Number.isFinite(bayes.meanBayesMean) ? bayes.meanBayesMean : bayes.bayesMean) * contextMult;
      const rawMedian = (Number.isFinite(bayes.medianBayesMean) ? bayes.medianBayesMean : bayes.bayesMean) * contextMult;
      skewAdjustment = Number(bayes.skewAdjustment) || 0;
      const bbProjNum = hasFiniteValue(p.bbProjection) ? Number(p.bbProjection) : NaN;
      const hasBbProj = Number.isFinite(bbProjNum) && bbProjNum > 0;
      projection = Number((hasBbProj ? (0.70 * rawBayes + 0.30 * bbProjNum) : rawBayes).toFixed(2));
      projectionMean = Number((hasBbProj ? (0.70 * rawMean + 0.30 * bbProjNum) : rawMean).toFixed(2));
      projectionMedian = Number((hasBbProj ? (0.70 * rawMedian + 0.30 * bbProjNum) : rawMedian).toFixed(2));
      if (typeof applyTeammateUsageRedistribution === "function") {
        teammateUse = getCachedTeammateUse(env, projection, p, resolvedTeam, pk);
        projection = Number(Number(teammateUse.adjustedProjection).toFixed(2));
      }
      const priorSd = Math.max(0.4, Math.abs(line) * cv);
      const empSd = Number.isFinite(profile.sd) && profile.sd > 0 ? profile.sd : priorSd;
      const wSd = Math.min(20, profile.count) / (Math.min(20, profile.count) + 4);
      sd = Math.max(0.35, Math.sqrt(wSd * empSd * empSd + (1 - wSd) * priorSd * priorSd));
      rSpecific = profile.rSpecific;
      const recent = Array.isArray(profile.recentVals) && profile.recentVals.length ? profile.recentVals : [];
      if (recent.length) {
        totalRecent = recent.length;
        overHits = recent.filter(v => v > line).length;
        underHits = recent.filter(v => v < line).length;
        const decided = Math.max(1, overHits + underHits);
        let wOver = 0, wUnder = 0;
        for (let ri = 0; ri < recent.length; ri++) {
          const age = recent.length - 1 - ri;
          const rw = Math.exp(-0.10 * age);
          if (recent[ri] > line) wOver += rw;
          else if (recent[ri] < line) wUnder += rw;
        }
        const wDecided = Math.max(1e-6, wOver + wUnder);
        hitRateOverPct = Number(((0.5 * (overHits / decided) + 0.5 * (wOver / wDecided)) * 100).toFixed(1));
        hitRateUnderPct = Number(((0.5 * (underHits / decided) + 0.5 * (wUnder / wDecided)) * 100).toFixed(1));
      } else {
        const baseP = computePropOverUnderProb({ line, projection, sd, market: p.market, sport: p.sport }).overProb;
        hitRateOverPct = Number((baseP * 100).toFixed(1));
        hitRateUnderPct = Number(((1 - baseP) * 100).toFixed(1));
      }
    } else {
      const altShift = p.oddsType === "goblin" ? 1.035 : (p.oddsType === "demon" ? 0.965 : 1.0);
      sd = Math.max(0.45, Math.abs(line) * cv);
      const hasBookTwoWay = hasValidPropPrice(p.overOdds) && hasValidPropPrice(p.underOdds) && Number(line) > 0;
      const bbWinNumRaw = hasFiniteValue(p.bbWinProb) ? Number(p.bbWinProb) : NaN;
      const hasBbProbRaw = p.source === "BetBetter" && Number.isFinite(bbWinNumRaw) && bbWinNumRaw > 0 && bbWinNumRaw < 1;
      if (hasFiniteValue(p.bbProjection)) {
        projection = Number(Number(p.bbProjection).toFixed(2));
      } else if (hasBookTwoWay && !hasBbProbRaw) {
        const [pwrOver] = noVigTwoWay(p.overOdds, p.underOdds);
        const [shinOver] = shinNoVig([p.overOdds, p.underOdds]);
        marketPriorOver = clampProb(0.5 * (Number(pwrOver) + Number(shinOver)));
        projection = marketImpliedProjection({ line, sd, targetOver: marketPriorOver, market: p.market, sport: p.sport });
        marketPrior = true;
      } else {
        projection = Number((line * altShift).toFixed(2));
      }
      if (typeof applyTeammateUsageRedistribution === "function") {
        teammateUse = getCachedTeammateUse(env, projection, p, resolvedTeam, pk);
        projection = Number(Number(teammateUse.adjustedProjection).toFixed(2));
      }
      if (hasFiniteValue(p.bbHitRate)) {
        hitRateOverPct = p.bbSignal === "UNDER" ? Number((100 - Number(p.bbHitRate)).toFixed(1)) : Number(p.bbHitRate);
        hitRateUnderPct = Number((100 - hitRateOverPct).toFixed(1));
      } else {
        const baseP = computePropOverUnderProb({ line, projection, sd, market: p.market, sport: p.sport }).overProb;
        hitRateOverPct = Number((baseP * 100).toFixed(1));
        hitRateUnderPct = Number(((1 - baseP) * 100).toFixed(1));
      }
      // Rate sanity cap: NHL goal rates above 1.5/gm cannot feed Poisson lambda.
      if (/hockey/i.test(String(p.sport || "")) && /goal/i.test(String(p.market || "")) && Number.isFinite(projection)) projection = Math.min(Number(projection), 1.5);
      projectionMean = projectionMean === null ? projection : projectionMean;
      projectionMedian = projectionMedian === null ? projection : projectionMedian;
    }
    let resolvedStartTs = Number(p.startTimestamp) > 0 ? Number(p.startTimestamp) : 0;
    if (matchedGame && !resolvedStartTs && Number(matchedGame.startTimestamp) > 0) resolvedStartTs = Number(matchedGame.startTimestamp);
    const gameTimeKey = matchedGame
      ? `g|${matchedGame.id || matchedGame.espnEventId || `${matchedGame.away || ""}@${matchedGame.home || ""}`}|${p.sport || ""}`
      : `p|${p.startTimestamp || 0}|${p.date || ""}|${p.gameDateTime || ""}|${p.matchup || ""}|${resolvedTeam || ""}|${p.sport || ""}`;
    let gameTime;
    if (env.gameTimeCache.has(gameTimeKey)) gameTime = env.gameTimeCache.get(gameTimeKey);
    else {
      gameTime = resolveGameTimeForProp({ ...p, team: resolvedTeam }, env.scoreIdx);
      env.gameTimeCache.set(gameTimeKey, gameTime);
    }
    if (!resolvedStartTs) resolvedStartTs = resolveGameTimestampForProp({ ...p, team: resolvedTeam }, env.scoreIdx) || 0;
    const comboKey = normalizePlayerStatKey(p.market, p.sport);
    const comboDeps = COMBO_COMPONENT_KEYS[comboKey] || null;
    const comboStatsRaw = (ratingStore.playerStats.get(canonicalPlayerKey(p.player))?.stats) || {};
    const missingComboComponent = Boolean(isComboMarket && (!profile || !comboDeps || comboDeps.some(k => !comboStatsRaw[k] || !(Number(comboStatsRaw[k].count) > 0))));
    return {
      profile, line, hasProfile, lowSample, marketPrior, marketPriorOver,
      missingComboComponent, isMilestone: isMilestoneProp(p),
      projection, projectionMean, projectionMedian, skewAdjustment, downsideMult: downside.multiplier, downsideReason: downside.reason,
      sd, rSpecific, overHits, underHits, totalRecent, hitRateOverPct, hitRateUnderPct, cv, pk,
      resolvedTeam, inj, lin, teamInj, isOut, isDoubtful, isQuestionable, rowInjuryStatus, injMult, propBookCount,
      quoteAgeMin, quoteAgeExactMin, sourceRaw, dataSourceLabel, weakSingleBook, weakStaleQuote, evQuality, evQualityLabel,
      teammateUse, usageShock, tkProp, matchedGame, isHomePlayer, oppTeamName, oppDefMult, paceMult,
      homeMult, starterMult, contextMult, gameTime, resolvedStartTs,
      projMin: computePropProjMin(p, profile, periodScale, minProfile), rateShrink: computePropRateShrink(p, profile, minProfile, periodScale), oppMult: Number(Number.isFinite(oppDefMult) ? clamp(oppDefMult, 0.85, 1.15).toFixed(3) : 1)
    };
  }

  function adjustKellyWithLedger(rawKellyPct, prob, odds, adj, posteriorSd = 0.04, marketProb = null) {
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

  function hasValidPropPrice(v) {
    return v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0;
  }
  // One-sided alt/milestone lines (for example 25+ Points) are not evaluated
  // because no dedicated milestone model exists; they also trigger false
  // cross-book duplicate warnings. Two-sided lines stay in scope.
  // Milestone/alt markers (25+ Points, Points Milestones, goblin/demon) are
  // skipped before the Props Worker plan and in local evaluation, even when
  // a feed happens to include both prices.
  function isOneSidedScorerMarketProp(p) {
    if (!p || typeof p !== "object") return false;
    const label = `${p.market || ""} ${p.lineDisplay || ""} ${p.selection || ""}`;
    if (!ONE_SIDED_SCORER_RE.test(label)) return false;
    return hasValidPropPrice(p.overOdds) !== hasValidPropPrice(p.underOdds);
  }
  function isMilestoneProp(p) {
    if (!p || typeof p !== "object") return false;
    const label = String(p.lineDisplay || "");
    const market = String(p.market || "");
    const oddsType = String(p.oddsType || "").toLowerCase();
    return /\+$/.test(label) || /milestone/i.test(market) || oddsType === "goblin" || oddsType === "demon" || isOneSidedScorerMarketProp(p);
  }
  function isSkippedOneSidedAlt(p) {
    if (!p || typeof p !== "object") return false;
    const hasO = hasValidPropPrice(p.overOdds);
    const hasU = hasValidPropPrice(p.underOdds);
    if (hasO === hasU) return false;
    return isMilestoneProp(p);
  }
  function skippedOneSidedRow(p) {
    return {
      ...p,
      signal: "PASS",
      playRec: "SKIP (one-sided alt)",
      sideLean: null,
      paperLean: null,
      paperBlocked: true,
      missingModelData: false,
      evPct: null,
      propKelly: 0,
      primaryBlockReason: "ONE_SIDED_MILESTONE",
      skippedOneSided: true,
      hasSharpAnchor: false,
      blockReasons: ["One-sided alt/milestone (no milestone model)"],
      blockReason: "One-sided alt/milestone (no milestone model)"
    };
  }

  function resolvePropModelProbability({ p, row, useFullSim }) {
    const probRes = computePropOverUnderProb({ line: row.line, projection: row.projection, sd: row.sd, market: p.market, sport: p.sport, rSpecific: row.rSpecific });
    const mcPlan = typeof resolveMcTrialBudget === "function" ? resolveMcTrialBudget(state.dataSettings?.mcTrials, "", {}) : null;
    const mcCount = Math.max(100, Math.min(2000, mcPlan ? mcPlan.mcTrials : (Number(state.dataSettings?.mcTrials) || DEFAULT_MC_TRIALS || 2000)));
    const seedKey = `${p.player}|${p.market}|${row.line}|${p.sport}`;
    const exactPmfPricing = probRes.exactPmf === true;
    // A prop cannot signal without two-sided prices, and an OUT player is forced
    // to PASS. Skip the expensive MC/posterior-grid ensemble when it cannot affect a decision.
    const hasOverOdds = hasValidPropPrice(p.overOdds);
    const hasUnderOdds = hasValidPropPrice(p.underOdds);
    const wagerTypes = String(p.allowedWagerTypes || "").toLowerCase();
    const overAllowed = wagerTypes !== "under";
    const underAllowed = wagerTypes !== "over";
    const canPriceProp = (hasOverOdds && overAllowed) || (hasUnderOdds && underAllowed);
    const skipEnsemble = row.isOut || !canPriceProp;
    const useMc = !exactPmfPricing && !skipEnsemble && (row.hasProfile || useFullSim);
    const usePosteriorGrid = !skipEnsemble && row.hasProfile && probRes.dist !== "POISSON_BINOMIAL";
    const mcPricingMethod = useMc ? "MONTE_CARLO" : (exactPmfPricing ? "EXACT_PMF" : "ANALYTIC");
    let mcOverProb = probRes.overProb, posteriorOverProb = probRes.overProb, posteriorCi = [row.projection - row.sd, row.projection + row.sd];
    if (useMc) {
      const mcRes = runPropMonteCarlo({ line: row.line, projection: row.projection, sd: row.sd, sport: p.sport, dist: probRes.dist, market: p.market || "", seedKey, trials: row.hasProfile ? mcCount : Math.min(200, mcCount), rSpecific: row.rSpecific });
      mcOverProb = mcRes.mcOverProb;
    }
    if (usePosteriorGrid) {
      const ctxRecentVals = (row.profile?.recentVals || []).map(v => Math.max(0, Number((v * row.contextMult).toFixed(2))));
      const posteriorRes = runPropPosterior({ line: row.line, bayesMean: row.projection, sd: row.sd, dist: probRes.dist, recentVals: ctxRecentVals, sport: p.sport, seedKey, market: p.market || "", rSpecific: row.rSpecific });
      posteriorOverProb = posteriorRes.posteriorOverProb;
      posteriorCi = [Number(posteriorRes.ciLow.toFixed(2)), Number(posteriorRes.ciHigh.toFixed(2))];
    }
    // The calibration temperature is fitted on computePropOverUnderProb output
    // (prop-calibration.js), so calibrate that analytic probability first.
    // Applying it to the full ensemble would use a mapping never fitted.
    const calibratedAnalyticOver = calibratePropProbability(probRes.overProb, p.sport);
    const bbWinNum = hasFiniteValue(p.bbWinProb) ? Number(p.bbWinProb) : NaN;
    const hasBbProb = p.source === "BetBetter" && Number.isFinite(bbWinNum) && bbWinNum > 0 && bbWinNum < 1;
    let rawEnsembleOver = row.hasProfile
      ? blendLogitProbability(calibratedAnalyticOver, blendLogitProbability(mcOverProb, posteriorOverProb, 0.45), 0.50)
      : blendLogitProbability(calibratedAnalyticOver, mcOverProb, 0.35);
    if (hasBbProb) {
      const bbOverP = p.bbSignal === "UNDER" ? clampProb(1 - bbWinNum) : clampProb(bbWinNum);
      rawEnsembleOver = row.hasProfile ? blendLogitProbability(rawEnsembleOver, bbOverP, 0.40) : bbOverP;
    }
    return { probRes, mcOverProb, posteriorOverProb, posteriorCi, calibratedAnalyticOver, hasBbProb, rawEnsembleOver, mcPricingMethod };
  }

  function resolvePropMarketProbability({ p, row, model, sharpAnchorMap }) {
    const hasOverOdds = hasValidPropPrice(p.overOdds);
    const hasUnderOdds = hasValidPropPrice(p.underOdds);
    const hasBothOdds = hasOverOdds && hasUnderOdds;
    let ownNvOver = model.rawEnsembleOver;
    if (hasBothOdds) {
      const [pwrOver] = noVigTwoWay(p.overOdds, p.underOdds);
      const [shinOver] = shinNoVig([p.overOdds, p.underOdds]);
      ownNvOver = 0.5 * (pwrOver + shinOver);
    }
    const sharpRef = sharpAnchorMap.get(propLineIdentity(p, row.line));
    const nvOver = (sharpRef && (p.sportsbook === "PrizePicks" || !hasBothOdds)) ? sharpRef.nvOver : ownNvOver;
    let blendedOver = (model.hasBbProb && !row.hasProfile && !p.hasBookOdds) ? model.rawEnsembleOver : blendLogitProbability(nvOver, model.rawEnsembleOver, state.settings.bbWeight);
    // Small overconfidence shrink: pull extreme probabilities (>75% or <25%)
    // slightly toward the no-vig market anchor before EV and Kelly sizing.
    if (blendedOver > 0.75 || blendedOver < 0.25) blendedOver = clampProb(0.92 * blendedOver + 0.08 * clampProb(nvOver));
    const blendedUnder = clampProb(1 - blendedOver);
    return { hasOverOdds, hasUnderOdds, hasBothOdds, ownNvOver, sharpRef, nvOver, blendedOver, blendedUnder };
  }

  function buildRecentHomeAwaySplit(profile, line) {
    const vals = (Array.isArray(profile?.recentVals) ? profile.recentVals : []).map(Number);
    const ha = Array.isArray(profile?.recentHomeAway) ? profile.recentHomeAway : [];
    const n = Math.min(10, vals.length);
    const offset = vals.length - n;
    const ln = Number(line);
    const home = { over: 0, n: 0 }, away = { over: 0, n: 0 };
    if (!Number.isFinite(ln)) return null;
    for (let i = 0; i < n; i++) {
      const side = ha[ha.length - n + i];
      const v = vals[offset + i];
      if ((side !== "home" && side !== "away") || !Number.isFinite(v)) continue;
      const bucket = side === "home" ? home : away;
      bucket.n++;
      if (v > ln) bucket.over++;
    }
    return home.n || away.n ? { home, away } : null;
  }

  function buildPropDecisionRow({ p, row, model, market, scoreIdx, ledgerFeedback = null }) {
    const {
      hasOverOdds, hasUnderOdds, hasBothOdds, nvOver, blendedOver, blendedUnder
    } = market;
    const minEvTh = Number.isFinite(Number(state.dataSettings?.minEvPct)) ? Number(state.dataSettings.minEvPct) : 1.5;
    const minProbTh = (Number.isFinite(Number(state.dataSettings?.minWinProbPct)) ? Number(state.dataSettings.minWinProbPct) : 52.5) / 100;
    const strongHitTh = Number.isFinite(Number(state.dataSettings?.strongHitRatePct)) ? Number(state.dataSettings.strongHitRatePct) : 60;

    const wagerTypes = String(p.allowedWagerTypes || "").toLowerCase();
    const overAllowed = wagerTypes !== "under" && hasOverOdds;
    const underAllowed = wagerTypes !== "over" && hasUnderOdds;
    const canPrice = overAllowed || underAllowed;
    // expectedValue() treats win probability as conditional on no push. Multiply
    // by the no-push mass so pushes do not count as losses or inflate EV.
    const noPushFactor = Math.max(0, Math.min(1, 1 - (Number(model.probRes?.pPush) || 0)));
    const evOverRaw = overAllowed ? expectedValue(blendedOver, p.overOdds) * noPushFactor : null;
    const evUnderRaw = underAllowed ? expectedValue(blendedUnder, p.underOdds) * noPushFactor : null;
    const evOver = Number.isFinite(evOverRaw) ? evOverRaw * 100 : null;
    const evUnder = Number.isFinite(evUnderRaw) ? evUnderRaw * 100 : null;

    const bestSideByEv = (overAllowed && underAllowed)
      ? ((evOver ?? -999) >= (evUnder ?? -999) ? "OVER" : "UNDER")
      : (underAllowed ? "UNDER" : "OVER");
    const bestSideProb = bestSideByEv === "OVER" ? blendedOver : blendedUnder;
    const bestSideOdds = bestSideByEv === "OVER" ? (overAllowed ? Number(p.overOdds) : null) : (underAllowed ? Number(p.underOdds) : null);
    const hasChosenPrice = hasValidPropPrice(bestSideOdds);
    const bestSideEv = (canPrice && hasChosenPrice) ? (bestSideByEv === "OVER" ? evOver : evUnder) : null;
    const bestSideImp = impliedProb(hasChosenPrice ? bestSideOdds : null);
    const bestSideEdgePct = (canPrice && hasChosenPrice && Number.isFinite(bestSideImp)) ? (bestSideProb - bestSideImp) * 100 : null;
    const propProbOk = (canPrice && hasChosenPrice && Number.isFinite(bestSideEdgePct))
      ? (Number(bestSideOdds) > 0 ? (bestSideEdgePct >= 1.0) : (bestSideProb >= minProbTh || bestSideEdgePct >= 1.5))
      : false;

    let signal = "PASS";
    let sideLean = bestSideByEv;
    let chosenProb = bestSideProb;
    let bestEv = bestSideEv;
    const hasSharpAnchor = Boolean(market.sharpRef);
    // Single-book WEAK quotes cannot be promoted to PLAY/STRONG unless a sharp
    // anchor exists; they stay capped at LEAN/WATCH.
    const singleBookBlocked = Boolean(row.weakSingleBook) && !hasSharpAnchor;
    if (canPrice && hasChosenPrice && Number.isFinite(bestSideEv) && bestSideEv >= minEvTh && propProbOk && !singleBookBlocked) {
      signal = bestSideByEv;
    }
    const effHitForRec = sideLean === "UNDER" ? row.hitRateUnderPct : row.hitRateOverPct;
    const strongHitOk = row.totalRecent > 0 ? (effHitForRec >= strongHitTh) : (chosenProb >= 0.62);
    const leanHitOk = row.totalRecent > 0 ? (effHitForRec >= 52) : true;
    let playRec = (!canPrice || !hasChosenPrice)
      ? "NO PRICE"
      : (signal === "PASS"
        ? (chosenProb >= 0.525 && leanHitOk && (bestEv ?? -1) >= 0 ? `LEAN ${sideLean}` : "SKIP")
        : ((chosenProb >= 0.59 && strongHitOk && (bestEv ?? -1) >= minEvTh + 1.0) ? `STRONG ${signal}` : `PLAY ${signal}`));

    const chosenOdds = hasChosenPrice ? (sideLean === "OVER" ? Number(p.overOdds) : Number(p.underOdds)) : null;
    const breakEvenRaw = impliedProb(chosenOdds);
    const breakEvenProb = (breakEvenRaw !== null && Number.isFinite(breakEvenRaw)) ? breakEvenRaw : null;
    const injSdPenalty = row.isDoubtful ? 0.06 : (row.isQuestionable ? 0.03 : 0);
    const zProb = (row.projection - row.line) / Math.max(0.35, row.sd);
    const phiZ = Math.exp(-0.5 * zProb * zProb) / Math.sqrt(2 * Math.PI);
    const postSd = clamp(((model.posteriorCi[1] - model.posteriorCi[0]) / (3.29 * Math.max(0.35, row.sd))) * phiZ, 0.01, 0.25) + injSdPenalty;
    // Parameter-risk Kelly: widen posterior SD from actual out-of-sample prop
    // sample size and calibration error when prop calibration is active.
    const propUnc = typeof getPropCalibrationUncertainty === "function" ? getPropCalibrationUncertainty(ratingStore, p.sport) : null;
    const posteriorSdInput = propUnc && propUnc.applied
      ? { baseSd: Number.isFinite(postSd) ? Math.max(0.01, postSd) : 0.04, sampleSize: propUnc.sampleSize, calibrationError: propUnc.calibrationError }
      : (Number.isFinite(postSd) ? postSd : 0.04);
    // Stale quotes shrink the effective probability before sizing (same haircut as portfolio solver).
    const staleProbHaircut = row.quoteAgeMin !== null && row.quoteAgeMin !== undefined && Number(row.quoteAgeMin) > 0
      ? Math.min(0.025, Number(row.quoteAgeMin) * 0.0004) : 0;
    const pForSizing = clampProb(chosenProb - staleProbHaircut);
    const chosenMarketProb = sideLean === "OVER" ? nvOver : clampProb(1 - nvOver);
    let { kellyPct: propKelly } = (canPrice && hasChosenPrice)
      ? quantKellySizing(pForSizing, chosenOdds, posteriorSdInput, state.settings.kellyMult, chosenMarketProb)
      : { kellyPct: 0 };
    const ledgerAdj = lookupLedgerAdjustment(ledgerFeedback, p.sport, [p.market, "prop"]);
    if (propKelly > 0 && (Number(ledgerAdj.edgeHaircutProb) > 0 || Number(ledgerAdj.kellyMultiplierDampener) < 1)) {
      const adjustedKelly = adjustKellyWithLedger(propKelly, chosenProb, chosenOdds, ledgerAdj, posteriorSdInput, chosenMarketProb);
      if (adjustedKelly < propKelly) propKelly = adjustedKelly;
    }
    if (row.isOut) { signal = "PASS"; playRec = "OUT / SKIP"; propKelly = 0; }
    if (row.isQuestionable || row.isDoubtful) { signal = "PASS"; if (canPrice && hasChosenPrice) playRec = row.isDoubtful ? "WATCH (doubtful)" : "WATCH (Q)"; propKelly = 0; }
    // Below 5 historical games the projection is not trustworthy: tag LOW
    // SAMPLE and never emit an OVER/UNDER signal.
    if (row.lowSample) { signal = "PASS"; if (canPrice && hasChosenPrice) playRec = "LOW SAMPLE (n<5)"; propKelly = 0; }
    const isFutureQuoteRow = row.quoteAgeExactMin !== null && row.quoteAgeExactMin !== undefined && Number(row.quoteAgeExactMin) < 0;
    const isStaleQuoteRow = row.quoteAgeExactMin !== null && row.quoteAgeExactMin !== undefined && Number(row.quoteAgeExactMin) > PROP_STALE_QUOTE_MAX_MIN;
    const staleQuoteBlocked = isFutureQuoteRow || isStaleQuoteRow || (row.quoteAgeExactMin === null && row.weakStaleQuote === true);
    if (isFutureQuoteRow) { signal = "PASS"; if (canPrice && hasChosenPrice) playRec = "STALE (future quote)"; propKelly = 0; }
    else if (isStaleQuoteRow) { signal = "PASS"; if (canPrice && hasChosenPrice) playRec = "STALE QUOTE"; propKelly = 0; }
    const hasExternalProjection = p.bbProjection !== null && p.bbProjection !== undefined && p.bbProjection !== "" && Number.isFinite(Number(p.bbProjection)) && Number(p.bbProjection) > 0;
    const hasMarketPrior = row.marketPrior === true;
    const missingModelData = Boolean(row.missingComboComponent) || (!row.hasProfile && !hasExternalProjection && !model.hasBbProb && !hasMarketPrior);
    if (missingModelData) { signal = "PASS"; if (canPrice && hasChosenPrice) playRec = "MISSING MODEL DATA"; propKelly = 0; }
    const isOneSidedMilestone = Boolean(row.isMilestone) || isMilestoneProp(p);
    const isOneSidedScorer = isOneSidedScorerMarketProp(p);
    const isOneSided = p.isOneSided === true || (p.underOdds == null && p.noOdds == null) || p.blockedReason === 'One-sided milestone' || p.blockedReason === 'No two-sided price' || !hasBothOdds || isOneSidedMilestone;
    // Never promote one-sided milestone/scorer rows with weak quote/book/anchor/future quote.
    if (isOneSidedMilestone && (isOneSidedScorer || row.weakSingleBook || row.weakStaleQuote || isFutureQuoteRow || row.hasSharpAnchor !== true)) {
      signal = "PASS";
      playRec = "SKIP (one-sided alt)";
      propKelly = 0;
    }
    // Flag extreme one-sided longshot EVs instead of promoting to PLAY OVER.
    if (isOneSidedMilestone && signal !== "PASS" && Number.isFinite(bestSideEv) && Math.abs(bestSideEv * 100) > 100) {
      signal = "PASS";
      if (canPrice && hasChosenPrice) playRec = "DATA ANOMALY — REVIEW";
      propKelly = 0;
    }
    const lowSampleFlag = Boolean(row.lowSample || row.marketPrior || missingModelData);
    // One mutually exclusive primary block reason per dropped row, in the
    // fixed funnel priority order (see stats-utils.js PROP_FUNNEL_BLOCK_ORDER).
    let primaryBlockReason = null;
    if (signal !== "OVER" && signal !== "UNDER") {
      if (row.isOut || row.isDoubtful) primaryBlockReason = "BLOCKED_INJURED";
      else if (isOneSidedMilestone && (isOneSidedScorer || row.weakSingleBook || row.weakStaleQuote || isFutureQuoteRow || row.hasSharpAnchor !== true)) primaryBlockReason = "ONE_SIDED_MILESTONE";
      else if (!canPrice || !hasChosenPrice) primaryBlockReason = "NO_TWO_SIDED_PRICE";
      else if (row.missingComboComponent) primaryBlockReason = "MISSING_COMBO_COMPONENT";
      else if (missingModelData) primaryBlockReason = "MISSING_MODEL_DATA";
      else if (row.lowSample) primaryBlockReason = "LOW_SAMPLE";
      else if (staleQuoteBlocked) primaryBlockReason = "STALE_OR_FUTURE_QUOTE";
      else if (row.weakSingleBook) primaryBlockReason = "SINGLE_BOOK_LEAN";
      else if (row.weakStaleQuote) primaryBlockReason = "STALE_OR_FUTURE_QUOTE";
      else primaryBlockReason = "NO_EDGE_PASS";
    }
    const propStatusBadge = row.isOut ? "OUT"
      :       (staleQuoteBlocked ? "STALE"
        : (row.weakSingleBook ? "LEAN (single book)"
          : (lowSampleFlag ? "LOW SAMPLE"
            : ((signal === "OVER" || signal === "UNDER") ? "PLAYABLE" : "WATCH"))));
    const modelRawOver = clampProb(Number(model.rawEnsembleOver));
    const marketFairOver = clampProb(Number(nvOver));
    const modelRawProb = sideLean === "UNDER" ? clampProb(1 - modelRawOver) : modelRawOver;
    const marketFairProb = sideLean === "UNDER" ? clampProb(1 - marketFairOver) : marketFairOver;
    const blockReasons = [];
    if (row.isOut) blockReasons.push("Player out");
    if (row.missingComboComponent) blockReasons.push("Combo component missing");
    if (missingModelData) blockReasons.push("Missing model data");
    if (!canPrice || !hasChosenPrice) blockReasons.push("No two-sided price");
    if (row.weakSingleBook) blockReasons.push("Single book");
    if (row.weakStaleQuote) blockReasons.push("Stale quote");
    if (!market.sharpRef) blockReasons.push("No sharp anchor");
    if (signal === "PASS" && !row.isOut && !missingModelData && canPrice && hasChosenPrice) {
      if (Number.isFinite(bestSideEv) && bestSideEv < minEvTh) blockReasons.push("Edge below threshold");
      else if (!Number.isFinite(bestSideEv)) blockReasons.push("No edge");
      if (!propProbOk) blockReasons.push("Win prob below threshold");
    }
    const blockReason = blockReasons.length ? blockReasons[0] : null;
    const paperLean = (canPrice && hasChosenPrice && !row.isOut && !row.isQuestionable && !row.isDoubtful && !staleQuoteBlocked && !(Boolean(row.weakSingleBook) && !hasSharpAnchor)) ? sideLean : null;
    const paperBlocked = blockReasons.length > 0 || signal === "PASS";
    const injuryBadge = row.isOut
      ? { label: "OUT", cls: "bg-rose-500/20 text-rose-300 border border-rose-500/30", title: row.inj?.injuryType || "Out" }
      : (row.isDoubtful
        ? { label: "DOUBT", cls: "bg-amber-500/20 text-amber-300 border border-amber-500/30", title: row.inj?.injuryType || "Doubtful" }
        : (row.isQuestionable
          ? { label: "Q", cls: "bg-amber-500/15 text-amber-300 border border-amber-500/25", title: row.inj?.injuryType || "Questionable" }
          : null));
    const lineupBadge = row.lin?.role === "starter"
      ? { label: row.lin.status === "confirmed" ? "STARTER" : "EXP START", cls: "bg-sky-500/15 text-sky-300 border border-sky-500/25" }
      : null;
    const edgePct = (canPrice && hasChosenPrice && Number.isFinite(breakEvenProb)) ? Number(((chosenProb - breakEvenProb) * 100).toFixed(1)) : null;
    const confidenceLabel = p.bbConfidence || (chosenProb >= 0.62 ? "Strong" : (chosenProb >= 0.57 ? "Good" : (chosenProb >= 0.53 ? "Lean" : "Toss-Up")));
    const effectiveFairOdds = (hasFiniteValue(p.bbFairOdds) && Number(p.bbFairOdds) !== 0) ? Number(p.bbFairOdds) : probToAmerican(chosenProb);
    const displayPlayRec = (missingModelData || row.isOut || row.isQuestionable || row.isDoubtful || row.missingComboComponent || isOneSidedMilestone || staleQuoteBlocked) ? playRec : (p.bbVerdict || playRec);

    const modelPct = getEmpiricalBinConfidence(chosenProb);
    const effectiveHitRate = sideLean === "UNDER" ? row.hitRateUnderPct : row.hitRateOverPct;
    const sampleLabel = row.totalRecent > 0
      ? `${sideLean === "UNDER" ? row.underHits : row.overHits}/${row.totalRecent} ${sideLean === "UNDER" ? "U" : "O"}`
      : (row.profile ? `n=${row.profile.count}` : "Market Prior");

    const pWithTeam = row.resolvedTeam !== p.team ? { ...p, team: row.resolvedTeam } : p;
    const resolvedStartTs = row.resolvedStartTs || (Number(pWithTeam.startTimestamp) > 0 ? Number(pWithTeam.startTimestamp) : resolveGameTimestampForProp(pWithTeam, scoreIdx));
    const hasModelData = !missingModelData;
    return {
      ...pWithTeam, missingModelData, missingComboComponent: Boolean(row.missingComboComponent), isOut: Boolean(row.isOut), isDoubtful: Boolean(row.isDoubtful), isQuestionable: Boolean(row.isQuestionable), injuryStatus: row.rowInjuryStatus || pWithTeam.injuryStatus || null, weakSingleBook: Boolean(row.weakSingleBook), weakStaleQuote: Boolean(row.weakStaleQuote), staleQuoteBlocked: Boolean(staleQuoteBlocked), quoteAgeExactMin: row.quoteAgeExactMin, isMilestone: isOneSidedMilestone, resolvedGameId: row.matchedGame?.id || "", resolvedEspnEventId: row.matchedGame?.espnEventId || null, actionable: !missingModelData && !row.isOut && !row.isDoubtful && !row.isQuestionable && signal !== "PASS", startTimestamp: resolvedStartTs || pWithTeam.startTimestamp || 0, gameDateTime: row.gameTime || resolveGameTimeForProp(pWithTeam, scoreIdx), espnResolved: Boolean(row.profile?.espnResolved),
      gamesPlayed: hasModelData ? (row.profile?.gamesPlayed || 0) : 0, seasonAvg: hasModelData ? (row.profile ? (row.profile.curSeasonAvg ?? row.profile.avg ?? row.projection) : (hasExternalProjection ? Number(p.bbProjection) : null)) : null, lastSeasonAvg: hasModelData ? (row.profile?.lastSeasonAvg ?? null) : null,
      hasModelProjection: Boolean(row.hasProfile || hasExternalProjection || hasMarketPrior),
      marketPrior: hasMarketPrior, marketPriorOver: row.marketPriorOver,
      baselineSource: hasMarketPrior ? "MARKET_PRIOR" : (row.hasProfile ? (((row.profile?.recentVals || []).length < 5 && (row.profile?.curSeasonAvg !== null && row.profile?.curSeasonAvg !== undefined)) ? "SEASON_AVG" : "GAME_LOGS") : (hasExternalProjection ? "EXTERNAL" : "MISSING")),
      projection: row.projection, projectionMean: row.projectionMean !== null && row.projectionMean !== undefined ? row.projectionMean : null, projectionMedian: row.projectionMedian !== null && row.projectionMedian !== undefined ? row.projectionMedian : null, skewAdjustment: row.skewAdjustment || 0, downsideMult: Number(row.downsideMult) || 1, downsideReason: row.downsideReason || "none", sd: Number(row.sd.toFixed(2)), dist: hasModelData ? model.probRes.dist : null, equation: hasModelData ? model.probRes.equation : null,
      pricingMethod: model.mcPricingMethod, modelSource: hasMarketPrior ? "MARKET_PRIOR" : (row.hasProfile ? "ESPN_PROFILE" : (hasExternalProjection ? "EXTERNAL_PROJECTION" : (model.hasBbProb ? "BETBETTER_PROB" : "NONE"))), exactPmf: model.probRes.exactPmf === true,
      pPush: model.probRes.pPush, pOverRaw: model.probRes.pOverRaw, pUnderRaw: model.probRes.pUnderRaw,
      ledgerEdgeHaircutProb: Number(ledgerAdj.edgeHaircutProb) || 0, ledgerKellyDampener: Number.isFinite(Number(ledgerAdj.kellyMultiplierDampener)) ? Number(ledgerAdj.kellyMultiplierDampener) : 1, ledgerFeedbackStatus: ledgerAdj.status || "default",
      mcOverProb: model.mcOverProb, posteriorOverProb: model.posteriorOverProb, posteriorCi: model.posteriorCi, propKelly, posteriorSd: Number((Number.isFinite(postSd) ? postSd : 0.04).toFixed(4)), posteriorSdInput, breakEvenProb, edgePct: hasModelData ? edgePct : null, confidenceLabel: hasModelData ? confidenceLabel : null,
      nvOver, marketFairProb: (isOneSided ? null : (Number.isFinite(marketFairProb) ? Number(marketFairProb.toFixed(6)) : null)), marketFairOver: (isOneSided ? null : (Number.isFinite(nvOver) ? Number(clampProb(Number(nvOver)).toFixed(6)) : null)), marketFairUnder: (isOneSided ? null : (Number.isFinite(nvOver) ? Number(clampProb(1 - Number(nvOver)).toFixed(6)) : null)), modelRawProb: hasModelData ? Number(modelRawProb.toFixed(6)) : null, lowSample: Boolean(row.lowSample), propStatusBadge, rSpecific: row.rSpecific, offeredLine: row.line, espnCalibrated: row.hasProfile, playRec: displayPlayRec, fairOdds: hasModelData ? effectiveFairOdds : null,
      blendedOver: hasModelData ? blendedOver : null, blendedUnder: hasModelData ? blendedUnder : null, fairOverProb: (isOneSided ? null : (Number.isFinite(marketFairProb) ? marketFairProb : null)), fairUnderProb: (isOneSided ? null : (Number.isFinite(marketFairProb) ? 1 - marketFairProb : null)), blendedOverProb: (isOneSided ? null : (hasModelData ? blendedOver : null)), blendedUnderProb: (isOneSided ? null : (hasModelData ? blendedUnder : null)), mktFairOver: (isOneSided ? null : (Number.isFinite(nvOver) ? Number(clampProb(Number(nvOver)).toFixed(6)) : null)), mktFairUnder: (isOneSided ? null : (Number.isFinite(nvOver) ? Number(clampProb(1 - Number(nvOver)).toFixed(6)) : null)), chosenProb: hasModelData ? chosenProb : null, modelPct: hasModelData ? modelPct : null, hitRate: hasModelData ? effectiveHitRate : null, sampleLabel: hasModelData ? sampleLabel : "", signal, sideLean, isOneSided,
      propBookCount: row.propBookCount, quoteAgeMin: row.quoteAgeMin, evQuality: row.evQuality, evQualityLabel: row.evQualityLabel, weakEv: !row.isOut && (row.weakSingleBook || row.weakStaleQuote), hasSharpAnchor: Boolean(market.sharpRef), primaryBlockReason, blockReason, blockReasons, paperLean, paperBlocked, dataSourceLabel: row.dataSourceLabel, teammateUsageBoostPct: Number(row.teammateUse.usageBoostPct) || 0, scratchedTeammates: Number(row.teammateUse.scratchedTeammates) || 0,
      contextMeta: { oppDefMult: Number(row.oppDefMult.toFixed(3)), paceMult: Number(row.paceMult.toFixed(3)), homeMult: Number(row.homeMult.toFixed(3)), starterMult: Number(row.starterMult.toFixed(3)), injMult: Number(row.injMult.toFixed(3)), usageBoost: Number(row.usageShock.toFixed(3)), usageRedistributionPct: Number(row.teammateUse.usageBoostPct) || 0, oppTeam: row.oppTeamName }, injuryBadge, lineupBadge, evPct: hasModelData && Number.isFinite(bestEv) ? Number(bestEv.toFixed(1)) : null, recentVals: row.profile?.recentVals || [], recentHomeAway: Array.isArray(row.profile?.recentHomeAway) ? row.profile.recentHomeAway : [], homeAwaySplit: buildRecentHomeAwaySplit(row.profile, row.line),
      projMin: row.projMin ?? null, rateShrink: row.rateShrink, oppMult: row.oppMult
    };
  }

  function buildPropPortfolioInputs(evaluated) {
    return evaluated.filter(p => p.signal !== "PASS" && p.propKelly > 0).map(p => ({
      id: p.id, gameId: p.gameId, sport: p.sport, market: p.market, player: p.player, team: p.team, type: "PROP",
      prob: p.chosenProb, odds: p.sideLean === "OVER" ? p.overOdds : p.underOdds,
      ev: p.evPct / 100, posteriorSd: p.posteriorSdInput ?? (Number.isFinite(Number(p.posteriorSd)) ? Number(p.posteriorSd) : 0.04),
      quoteAgeMin: p.quoteAgeMin,
      liquidityScale: Math.max(0.4, Math.min(1, 0.55 + 0.15 * (Number(p.propBookCount) || 1)))
    }));
  }
  function applyPropPortfolioAllocations(evaluated, allocations) {
    const portOut = new Map((Array.isArray(allocations) ? allocations : []).map(b => [b.id, b.portfolioKellyPct]));
    for (const p of evaluated) {
      // Keep the smaller of uncertainty-shrunk single-bet Kelly and portfolio Kelly.
      if (portOut.has(p.id)) p.propKelly = Number(Math.min(p.propKelly, portOut.get(p.id)).toFixed(2));
    }
  }
  function applyPropLineShopping(evaluated) {
    // Cross-book line shopping deltas (same player + market + line across books)
    const bookGroups = new Map();
    for (const p of evaluated) {
      const k = propLineIdentity(p, p.line);
      if (!bookGroups.has(k)) bookGroups.set(k, []);
      bookGroups.get(k).push(p);
    }
    for (const grp of bookGroups.values()) {
      if (grp.length < 2) continue;
      for (const p of grp) {
        const isUnder = p.sideLean === "UNDER";
        const myOdds = Number(isUnder ? p.underOdds : p.overOdds);
        if (!Number.isFinite(myOdds) || myOdds === 0) continue;
        let bestOdds = myOdds, bestBook = p.sportsbook || "ESPN BET";
        for (const q of grp) {
          const qOdds = Number(isUnder ? q.underOdds : q.overOdds);
          if (Number.isFinite(qOdds) && qOdds !== 0 && qOdds > bestOdds) {
            bestOdds = qOdds;
            bestBook = q.sportsbook || "ESPN BET";
          }
        }
        p.bestBook = bestBook;
        p.bestBookOdds = bestOdds;
        const centsFromEven = (o) => { const n = Number(o); if (!Number.isFinite(n) || n === 0) return null; return n >= 100 ? n - 100 : n + 100; };
        const myCents = centsFromEven(myOdds), bestCents = centsFromEven(bestOdds);
        p.lineShopDeltaCents = (myCents !== null && bestCents !== null && bestCents > myCents) ? Number((bestCents - myCents).toFixed(1)) : 0;
      }
    }
  }
  function applyPropPortfolioAndLineShopping(evaluated, ledgerFeedback = null, allocations = null) {
    const portInputs = buildPropPortfolioInputs(evaluated);
    const resolved = Array.isArray(allocations)
      ? allocations
      : solvePortfolioKelly(portInputs, 0.25, state.settings.kellyMult, { ledgerFeedback });
    applyPropPortfolioAllocations(evaluated, resolved);
    applyPropLineShopping(evaluated);
  }
  async function applyPropPortfolioAndLineShoppingAsync(evaluated, ledgerFeedback = null) {
    const portInputs = buildPropPortfolioInputs(evaluated);
    let allocations = null;
    if (portInputs.length && typeof solvePortfolioKellyAsync === "function") {
      try {
        allocations = await solvePortfolioKellyAsync(portInputs, 0.25, state.settings.kellyMult, { ledgerFeedback });
      } catch (_) { allocations = null; }
    }
    applyPropPortfolioAndLineShopping(evaluated, ledgerFeedback, Array.isArray(allocations) ? allocations : null);
  }
  function buildSameGameCopulaLeg(p) {
    return {
      line: p.line, projection: p.projection, sd: p.sd, market: p.market || "", sport: p.sport || "",
      side: p.sideLean || "OVER", gameId: p.gameId, player: p.player || "", team: p.team || "",
      dist: p.dist || "AUTO", rSpecific: p.rSpecific
    };
  }
  function isSameGameCopulaEligible(p) {
    return Boolean(p && p.gameId && !p.missingModelData && Number.isFinite(Number(p.line)) && Number.isFinite(Number(p.projection)) && (p.signal !== "PASS" || p.sideLean === "OVER" || p.sideLean === "UNDER"));
  }
  function planSameGameCopula(evaluated, options = {}) {
    const groups = new Map();
    for (const p of evaluated) {
      if (!isSameGameCopulaEligible(p)) continue;
      const gid = String(p.gameId);
      if (!groups.has(gid)) groups.set(gid, []);
      const grp = groups.get(gid);
      if (grp.length < 12) grp.push(p);
    }
    const maxGroupsRaw = Number(options.maxCopulaGroups);
    const maxGroups = Number.isFinite(maxGroupsRaw) && maxGroupsRaw > 0 ? Math.min(24, Math.floor(maxGroupsRaw)) : 12;
    const trialsRaw = Number(options.copulaTrials ?? state?.dataSettings?.copulaTrials);
    const trials = Number.isFinite(trialsRaw) && trialsRaw > 0 ? Math.max(200, Math.min(4000, Math.floor(trialsRaw))) : 1000;
    const targets = [];
    for (const [gameId, grp] of groups) {
      if (grp.length < 2) continue;
      if (targets.length >= maxGroups) break;
      targets.push({ gameId, grp, legs: grp.map(buildSameGameCopulaLeg) });
    }
    return { targets, trials };
  }
  function buildSameGameCopulaSummary(gameId, legs, res, trials) {
    const numOrNull = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);
    return {
      gameId, legCount: legs.length,
      jointWinProb: numOrNull(res.jointWinProb), independentProb: numOrNull(res.independentProb), copulaLiftPct: numOrNull(res.copulaLiftPct),
      copulaFamily: res.copulaFamily || null, df: res.df ?? null, correlationSource: res.correlationSource || null,
      empiricalPairs: Number(res.empiricalPairs) || 0, totalPairs: Number(res.totalPairs) || 0,
      trials, generatedAt: Date.now()
    };
  }
  function commitSameGameCopulaSummary(summaries, gameId, grp, summary) {
    summaries[gameId] = summary;
    for (const p of grp) p.sgpCopula = { ...summary };
  }
  function attachSameGameCopulaSync(evaluated, options = {}) {
    const { targets, trials } = planSameGameCopula(evaluated, options);
    const summaries = {};
    if (typeof simulateCorrelatedPropsCopula !== "function") return summaries;
    for (const { gameId, grp, legs } of targets) {
      let res = null;
      try {
        res = simulateCorrelatedPropsCopula(legs, { trials, df: 6, seedKey: `sgp:${gameId}` });
      } catch (_) { res = null; }
      if (!res) continue;
      commitSameGameCopulaSummary(summaries, gameId, grp, buildSameGameCopulaSummary(gameId, legs, res, trials));
    }
    return summaries;
  }
  async function attachSameGameCopula(evaluated, options = {}) {
    const { targets, trials } = planSameGameCopula(evaluated, options);
    const summaries = {};
    for (const { gameId, grp, legs } of targets) {
      let res = null;
      try {
        res = typeof simulateCorrelatedPropsCopulaAsync === "function"
          ? await simulateCorrelatedPropsCopulaAsync(legs, { trials, df: 6, seedKey: `sgp:${gameId}` })
          : (typeof simulateCorrelatedPropsCopula === "function"
            ? simulateCorrelatedPropsCopula(legs, { trials, df: 6, seedKey: `sgp:${gameId}` })
            : null);
      } catch (_) { res = null; }
      if (!res) continue;
      commitSameGameCopulaSummary(summaries, gameId, grp, buildSameGameCopulaSummary(gameId, legs, res, trials));
    }
    return summaries;
  }

  function mergeCopulaSummaries(rows) {
    const prev = state && state.sgpCopulaByGame && typeof state.sgpCopulaByGame === "object" ? state.sgpCopulaByGame : {};
    let next = null;
    for (const p of rows) {
      if (!p || !p.sgpCopula || !p.gameId) continue;
      if (!next) next = { ...prev };
      next[String(p.gameId)] = { ...p.sgpCopula };
    }
    return next || prev;
  }

  function isRejectedGameLineProp(p) {
    if (!p || typeof p !== "object") return false;
    const re = /^(spreads?|h2h|moneyline|totals?)$/i;
    const fields = [p.market, p.marketType, p.market_type, p.type, p.betType, p.bet_type, p.stat, p.statType, p.stat_type, p.prop_type, p.category];
    return fields.some(f => { const v = String(f ?? "").trim(); return Boolean(v) && re.test(v); });
  }
  function filterValidProps(rawProps) {
    return (Array.isArray(rawProps) ? rawProps : []).filter(p => p && !isRejectedGameLineProp(p) && p.player && p.line !== null && p.line !== "" && Number.isFinite(Number(p.line)));
  }

  function evaluateSingleProp(p, env) {
    const row = resolvePropRowContext(p, env);
    const model = resolvePropModelProbability({ p, row, useFullSim: env.useFullSim });
    const market = resolvePropMarketProbability({ p, row, model, sharpAnchorMap: env.sharpAnchorMap });
    return buildPropDecisionRow({ p, row, model, market, scoreIdx: env.scoreIdx, ledgerFeedback: env.ledgerFeedback });
  }

  // Canonical market enum. A key outside this set means the feed market name
  // has no alias yet and should be added to normalizePlayerStatKey.
  const KNOWN_PROP_MARKET_KEYS = new Set([
    "points", "rebounds", "assists", "threes", "blocks", "steals", "turnovers", "passing_yards", "passing_tds",
    "rushing_yards", "receiving_yards", "receptions", "strikeouts", "home_runs", "hits", "total_bases",
    "shots_on_goal", "shots_on_target", "saves", "goals", "aces", "double_faults", "first_serve_pct", "break_points",
    "winners", "significant_strikes", "takedowns", "knockdowns", "control_time", "landed_punches", "birdies",
    "eagles", "strokes_gained", "gir_pct", "driving_distance", "avg_finish", "laps_led", "fastest_laps",
    "positions_gained", "kills", "deaths", "cs_per_min", "acs", "pra", "pts_rebs", "pts_asts", "rebs_asts",
    "blks_stls", "goal_assist", "rush_rec_yards", "quarters_3pt", "quarters_5pt"
  ]);
  let lastUnmappedMarketLogSig = "";
  function logUnmappedMarketDiagnostics(rows) {
    const counts = new Map();
    for (const r of Array.isArray(rows) ? rows : []) {
      if (!r) continue;
      const mk = normalizePlayerStatKey(r.market, r.sport);
      const mapped = KNOWN_PROP_MARKET_KEYS.has(mk);
      if (mapped && r.modelSource !== "MARKET_PRIOR" && !r.missingModelData) continue;
      const tag = !mapped ? "unmapped" : (r.missingModelData ? "missing" : "no-logs");
      const pair = `${String(r.league || r.sport || "?").toUpperCase()} · ${String(r.market || "?")} [${tag}]`;
      counts.set(pair, (counts.get(pair) || 0) + 1);
    }
    if (!counts.size) return [];
    const top = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 10)
      .map(([pair, count]) => ({ pair, count }));
    if (state) state.propsJoinDiagnostics = { topUnmapped: top, at: Date.now() };
    const sig = top.map(t => `${t.pair}=${t.count}`).join("|");
    if (sig !== lastUnmappedMarketLogSig) {
      lastUnmappedMarketLogSig = sig;
      logProps(`PROP JOIN top 10 (league · market): ${top.map(t => `${t.pair} (${t.count})`).join("; ")}`);
    }
    return top;
  }
  function buildEvaluatedProps(rawProps) {
    rawProps = dedupePropsForEval(filterValidProps(rawProps));
    const env = preparePropEvaluationContext(rawProps);
    env.ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
    const evaluated = rawProps.map(p => safeEvaluateSingleProp(p, env));
    logUnmappedMarketDiagnostics(evaluated);
    attachSameGameCopulaSync(evaluated);
    applyPropPortfolioAndLineShopping(evaluated, env.ledgerFeedback);
    applyTierPricing(evaluated, { hidePinnacle: Boolean(state.hidePinnacleOdds), minEvPct: state.dataSettings?.minEvPct, nowMs: Date.now() }, state);
    recordPropDropFunnel("local", rawProps.length, evaluated);
    return evaluated;
  }

  async function buildEvaluatedPropsAsync(rawProps, options = {}) {
    const list = dedupePropsForEval(filterValidProps(rawProps));
    if (!list.length) return [];
    const sliceBudgetMs = Math.max(2, Number(options.sliceBudgetMs) || 8);
    const now = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
    const env = preparePropEvaluationContext(list, options);
    env.ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
    const evaluated = new Array(list.length);
    let sliceStart = now();
    for (let i = 0; i < list.length; i++) {
      evaluated[i] = isMilestoneProp(list[i]) ? skippedOneSidedRow(list[i]) : safeEvaluateSingleProp(list[i], env);
      if (now() - sliceStart >= sliceBudgetMs) {
        await _MATH.yieldToMain();
        if (typeof options.shouldCancel === "function" && options.shouldCancel()) return null;
        sliceStart = now();
      }
    }
    if (list.length > 250) await _MATH.yieldToMain();
    if (typeof options.shouldCancel === "function" && options.shouldCancel()) return null;
    logUnmappedMarketDiagnostics(evaluated);
    if (options.skipCopula !== true) await attachSameGameCopula(evaluated, options);
    if (options.skipPortfolio !== true) await applyPropPortfolioAndLineShoppingAsync(evaluated, env.ledgerFeedback);
    applyTierPricing(evaluated, { hidePinnacle: Boolean(options.hidePinnacle || state.hidePinnacleOdds), minEvPct: state.dataSettings?.minEvPct, nowMs: Date.now() }, state);
    recordPropDropFunnel(options.workerChunk ? "worker-chunk" : "local", rawProps.length, evaluated);
    return evaluated;
  }

  function evaluateAllProps() {
    state.props = buildEvaluatedProps(state.props);
    state.betBetterProps = buildEvaluatedProps(state.betBetterProps || []);
  }

  function resolvePropsWorkerEndpoint() {
    const ds = state && state.dataSettings && typeof state.dataSettings === "object" ? state.dataSettings : {};
    const raw = String(ds.propsWorkerUrl || ds.sharpFeedUrl || "").trim();
    if (!raw) return "";
    let base = raw;
    if (/\/v1\/props\/evaluate\/?$/i.test(base)) return base.replace(/\/$/, "");
    base = base.replace(/\/(?:v1\/sharp-feed|sbr-proxy|sbr)\/?$/i, "").replace(/\/v1\/?$/i, "").replace(/\/+$/, "");
    return base ? `${base}/v1/props/evaluate` : "";
  }

  const PROPS_WORKER_MAX_BODY_BYTES = 4 * 1024 * 1024;
  // Workers Free gives each invocation about 10 ms of CPU. Light chunks stay
  // near 5-8 ms, so a 130-prop cap keeps request counts near 130-170 per
  // refresh. Profile-bearing posterior props cost more CPU and are weighted
  // below; the client also splits any CPU-killed chunk.
  const PROPS_WORKER_MAX_PROPS_PER_CALL = 130;
  const PROPS_WORKER_MODEL_EXTRA_COST = 1;
  // Profile-bearing props can run Monte Carlo trials plus the posterior grid.
  // They cost several times more CPU than a light prop, so weight them in the
  // chunk plan and keep each request near the Workers Free 10 ms CPU budget.
  const PROPS_WORKER_GRID_MODEL_EXTRA_COST = 8;
  const PROPS_WORKER_CONJUGATE_MODEL_EXTRA_COST = 2;
  const PROPS_WORKER_MAX_COST_PER_CALL = 160;
  // Client-side guard so retries/splits never burn through the Worker's
  // 400 request/minute rate limit and trigger a long retry-after stall.
  const PROPS_WORKER_RATE_GUARD = 396;
  const PROPS_WORKER_RATE_WINDOW_MS = 60 * 1000;
  const propsWorkerRequestTimes = [];
  const PROPS_WORKER_SNAPSHOT_RESERVE_BYTES = 1536 * 1024;
  const PROPS_WORKER_PROP_FIELDS = Object.freeze([
    "id", "player", "team", "sport", "league", "market", "line", "lineDisplay",
    "overOdds", "underOdds", "allowedWagerTypes", "oddsType", "sportsbook", "source",
    "quoteTs", "oddsUpdatedAt", "sourceQuoteAt", "importedBb", "importedPp", "hasBookOdds",
    "bbProjection", "bbHitRate", "bbSignal", "bbWinProb", "bbFairOdds", "bbConfidence", "bbVerdict",
    "gameId", "matchup", "game", "date", "dateIso", "startTimestamp", "gameDateTime"
  ]);
  const PROPS_WORKER_COMBO_DEPS = Object.freeze({
    pra: ["points", "rebounds", "assists"],
    pts_rebs: ["points", "rebounds"],
    pts_asts: ["points", "assists"],
    rebs_asts: ["rebounds", "assists"],
    blks_stls: ["blocks", "steals"],
    goal_assist: ["goals", "assists"],
    rush_rec_yards: ["rushing_yards", "receiving_yards"]
  });
  const PROPS_WORKER_COMPOSITE_STATS = Object.freeze({
    basketball: ["points", "rebounds", "assists", "steals", "blocks", "threes", "turnovers"],
    football: ["passing_yards", "passing_tds", "rushing_yards", "receiving_yards", "receptions", "points"],
    hockey: ["goals", "assists", "shots_on_goal", "saves", "points"],
    baseball: ["hits", "home_runs", "total_bases", "strikeouts", "points"],
    soccer: ["goals", "assists", "shots_on_target", "saves", "points"],
    tennis: ["aces", "winners", "break_points", "first_serve_pct", "double_faults", "points"],
    mma: ["significant_strikes", "landed_punches", "takedowns", "knockdowns", "control_time", "points"],
    boxing: ["significant_strikes", "landed_punches", "takedowns", "knockdowns", "control_time", "points"],
    golf: ["birdies", "eagles", "strokes_gained", "gir_pct", "driving_distance"],
    racing: ["avg_finish", "laps_led", "fastest_laps", "positions_gained"],
    esports: ["kills", "assists", "cs_per_min", "acs", "deaths", "points"]
  });
  const workerBodyBytes = (text) => (typeof TextEncoder === "function" ? new TextEncoder().encode(text).byteLength : text.length);
  function propWorkerValid(p) {
    return Boolean(p && p.player && p.line !== null && p.line !== "" && Number.isFinite(Number(p.line)));
  }
  function slimPropForWorker(p) {
    const out = {};
    for (const field of PROPS_WORKER_PROP_FIELDS) if (p[field] !== undefined) out[field] = p[field];
    return out;
  }
  function workerValidEntries(rawProps) {
    const out = [];
    for (let idx = 0; idx < (Array.isArray(rawProps) ? rawProps.length : 0); idx++) {
      const p = rawProps[idx];
      if (propWorkerValid(p)) out.push({ idx, p });
    }
    return out;
  }
  function buildSlimWorkerLeagueStats(rawLeagueStats, rawProps) {
    const src = rawLeagueStats && typeof rawLeagueStats === "object" ? rawLeagueStats : {};
    const keys = Object.keys(src);
    const wanted = new Set();
    for (const p of rawProps) {
      if (!p) continue;
      const sc = String(p.sport || "other").toLowerCase();
      const exact = `${sc}:${String(p.league || "").toLowerCase()}`;
      if (Object.prototype.hasOwnProperty.call(src, exact)) wanted.add(exact);
      else {
        const first = keys.find(k => k.startsWith(`${sc}:`));
        if (first) wanted.add(first);
      }
    }
    const out = {};
    for (const k of wanted) {
      const candidate = src[k];
      const cats = Array.isArray(candidate?.categories) ? candidate.categories : [];
      out[k] = {
        categories: cats.map(cat => ({
          name: cat?.name,
          displayName: cat?.displayName,
          leaders: (Array.isArray(cat?.leaders) ? cat.leaders : []).slice(0, 8).map(ld => ({ value: ld?.value }))
        }))
      };
    }
    return out;
  }
  function buildPropsWorkerBase(propsRaw, bbRaw, options) {
    const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
    const settings = state.settings && typeof state.settings === "object" ? state.settings : {};
    const ds = state.dataSettings && typeof state.dataSettings === "object" ? state.dataSettings : {};
    const allProps = [...(Array.isArray(propsRaw) ? propsRaw : []), ...(Array.isArray(bbRaw) ? bbRaw : [])];
    const neededStats = new Map();
    const comboComponentStats = new Map();
    for (const p of allProps) {
      if (!p || !p.player) continue;
      const pk = canonicalPlayerKey(p.player);
      if (!pk) continue;
      if (!neededStats.has(pk)) neededStats.set(pk, new Set());
      const mk = normalizePlayerStatKey(p.market, p.sport);
      if (!mk) continue;
      neededStats.get(pk).add(mk);
      neededStats.get(pk).add("min");
      for (const dep of (PROPS_WORKER_COMBO_DEPS[mk] || [])) { neededStats.get(pk).add(dep); if (!comboComponentStats.has(pk)) comboComponentStats.set(pk, new Set()); comboComponentStats.get(pk).add(dep); }
    }
    const propPlayerKeys = new Set(neededStats.keys());
    const teams = new Set(), sports = new Set();
    const addTeam = (name, sport) => {
      const tk = canonicalTeamKey(name || "");
      if (tk) teams.add(tk);
      const sc = String(sport || "").toLowerCase();
      if (sc) sports.add(sc);
    };
    const scoreIdx = buildScoreLookupIndex(Array.isArray(state.scores) ? state.scores : []);
    const matchedGames = new Map();
    for (const p of allProps) {
      if (!p) continue;
      addTeam(p.team, p.sport);
      const matched = findGameInIndex(scoreIdx, p.gameId, p.sport, p.matchup, canonicalTeamKey(p.team || ""));
      if (!matched) continue;
      matchedGames.set(String(matched.id || matched.espnEventId || `${matched.away || ""}@${matched.home || ""}`), matched);
      addTeam(matched.homeFull || matched.home, matched.sport || p.sport);
      addTeam(matched.awayFull || matched.away, matched.sport || p.sport);
    }
    const injuryMap = ratingStore.injuries instanceof Map ? ratingStore.injuries : new Map();
    const relevantInjuries = [];
    const injuredPks = new Set();
    for (const [k, inj] of injuryMap.entries()) {
      const pk = String(k).split("|").pop();
      const injPk = inj && inj.player ? canonicalPlayerKey(inj.player) : "";
      const tk = canonicalTeamKey((inj && inj.team) || "");
      const keep = propPlayerKeys.has(pk) || (injPk && propPlayerKeys.has(injPk)) || (tk && teams.has(tk));
      if (!keep) continue;
      relevantInjuries.push([k, inj]);
      if (pk) injuredPks.add(pk);
      if (injPk) injuredPks.add(injPk);
    }
    const psMap = ratingStore.playerStats instanceof Map ? ratingStore.playerStats : new Map();
    for (const [k, entry] of psMap.entries()) {
      const pk = String(k).split("|").pop();
      if (!entry) continue;
      if (neededStats.has(pk) || injuredPks.has(pk)) {
        if (!neededStats.has(pk)) neededStats.set(pk, new Set());
        const wanted = neededStats.get(pk);
        if (injuredPks.has(pk)) {
          for (const comp of (PROPS_WORKER_COMPOSITE_STATS[String(entry.sport || "").toLowerCase()] || [])) wanted.add(comp);
        }
        if (neededStats.has(pk) && !injuredPks.has(pk)) addTeam(entry.team, entry.sport);
      }
    }
    const playerStats = [];
    for (const [k, entry] of psMap.entries()) {
      const pk = String(k).split("|").pop();
      const wanted = neededStats.get(pk);
      if (!wanted || !entry) continue;
      const stats = {};
      for (const [sk, sv] of Object.entries(entry.stats || {})) {
        if (!wanted.has(sk) || !sv) continue;
        // Game-keyed residuals are only used by the cross-market copula, which
        // runs on the client after merge. Omitting them cuts heavy snapshots
        // from ~130 KB to ~20 KB and lowers parse/restore CPU.
        stats[sk] = {
          avg: sv.avg, sd: sv.sd, count: sv.count,
          curSeasonAvg: sv.curSeasonAvg, lastSeasonAvg: sv.lastSeasonAvg,
          rSpecific: sv.rSpecific, recentVals: sv.recentVals,
          source: sv.source
        };
        // Combo markets need the shared game keys so Worker and client sum the
        // exact same game logs; other markets stay slim (no keyedVals).
        const _cc = comboComponentStats.get(pk);
        if (_cc && _cc.has(sk) && sv.keyedVals && typeof sv.keyedVals === "object") {
          const _kv = {}; let _n = 0;
          for (const [ek, ev] of Object.entries(sv.keyedVals)) { if (Number.isFinite(Number(ev))) { _kv[ek] = Number(ev); if (++_n >= 24) break; } }
          if (_n) stats[sk].keyedVals = _kv;
        }
      }
      if (!Object.keys(stats).length) continue;
      playerStats.push([k, {
        player: entry.player, team: entry.team, sport: entry.sport, league: entry.league,
        espnAthleteId: entry.espnAthleteId, espnResolved: Boolean(entry.espnResolved),
        gamesPlayed: entry.gamesPlayed, stats
      }]);
    }
    const entriesOf = (m) => (m instanceof Map ? Array.from(m.entries()) : Array.isArray(m) ? m : []);
    const keepTeam = ([k]) => {
      const suffix = String(k).split("|").pop();
      return teams.has(suffix);
    };
    const keepPlayer = ([k]) => propPlayerKeys.has(String(k).split("|").pop());
    const slimStandings = (Array.isArray(state.standings) ? state.standings : [])
      .filter(r => r && sports.has(String(r.sport || "").toLowerCase()))
      .map(r => ({ sport: r.sport, league: r.league, games: r.games, wins: r.wins, losses: r.losses, ties: r.ties, pf: r.pf }));
    return {
      options: {
        copulaTrials: num(options.copulaTrials ?? ds.copulaTrials, undefined),
        maxCopulaGroups: num(options.maxCopulaGroups, undefined),
        sliceBudgetMs: num(options.sliceBudgetMs, 25)
      },
      engineState: {
        calibration: ratingStore.calibration,
        dcParams: ratingStore.dcParams,
        teamStats: entriesOf(ratingStore.teamStats).filter(keepTeam),
        propTeamSignals: entriesOf(ratingStore.propTeamSignals).filter(keepTeam),
        playerStats,
        standingsMap: entriesOf(ratingStore.standingsMap).filter(keepTeam),
        injuries: relevantInjuries,
        teamInjuries: entriesOf(ratingStore.teamInjuries).filter(keepTeam),
        lineups: entriesOf(ratingStore.lineups).filter(keepPlayer),
        teamEfficiency: entriesOf(ratingStore.teamEfficiency).filter(keepTeam),
        situationalScales: ratingStore.situationalScales
      },
      state: {
        scores: Array.from(matchedGames.values()),
        standings: slimStandings,
        leagueStats: buildSlimWorkerLeagueStats(state.leagueStats, allProps),
        teamHistory: {},
        betBetterPredictions: [],
        betBetterRankings: [],
        pregameSnapshots: {},
        betLedger: Array.isArray(state.betLedger) ? state.betLedger : [],
        filters: { sportsbook: (state.filters && state.filters.sportsbook) || "PRIMARY" },
        settings: { bbWeight: num(settings.bbWeight, 0.15), kellyMult: num(settings.kellyMult, 0.25), minEdge: num(settings.minEdge, 2) },
        dataSettings: {
          mcTrials: num(ds.mcTrials, undefined),
          copulaTrials: num(ds.copulaTrials, undefined),
          minEvPct: num(ds.minEvPct, 1.5),
          minWinProbPct: num(ds.minWinProbPct, 52.5),
          strongHitRatePct: num(ds.strongHitRatePct, 60)
        }
      }
    };
  }
  function workerPropNeedsModel(p) {
    if (p && p.missingModelData === false) return true;
    try {
      if (typeof getPlayerStatProfile === "function") {
        const prof = getPlayerStatProfile(p && p.player, p && p.market, p && p.sport);
        if (prof && Number(prof.count) >= 2) return true;
      }
    } catch (_) {}
    return false;
  }
  function workerPropPosteriorCost(p) {
    if (!p) return 0;
    try {
      const hasOver = hasValidPropPrice(p.overOdds);
      const hasUnder = hasValidPropPrice(p.underOdds);
      const wagerTypes = String(p.allowedWagerTypes || "").toLowerCase();
      const canPrice = (hasOver && wagerTypes !== "under") || (hasUnder && wagerTypes !== "over");
      if (!canPrice) return 0;
      const pk = canonicalPlayerKey(p.player);
      const inj = ratingStore.injuries instanceof Map ? ratingStore.injuries.get(pk) : null;
      const injNorm = inj && typeof normalizeInjuryStatus === "function" ? normalizeInjuryStatus(inj.statusCode || inj.status || "") : null;
      if (injNorm && injNorm.tier === "OUT") return 0;
      const prof = typeof getPlayerStatProfile === "function" ? getPlayerStatProfile(p.player, p.market, p.sport) : null;
      if (!prof || !(Number(prof.count) >= 2)) return 0;
      const dist = typeof selectPropDistribution === "function"
        ? selectPropDistribution(p.market, "AUTO", Number(p.line), p.sport)
        : "NORMAL";
      // Exact Poisson-Binomial pricing skips MC and the posterior grid entirely.
      if (dist === "POISSON_BINOMIAL") return 0;
      // Normal conjugate models still run MC trials but no posterior grid.
      if (dist === "NORMAL") return PROPS_WORKER_CONJUGATE_MODEL_EXTRA_COST;
      const lineBonus = Math.min(4, Math.floor(Math.abs(Number(p.line) || 0) / 12));
      return PROPS_WORKER_GRID_MODEL_EXTRA_COST + lineBonus;
    } catch (_) {
      return 0;
    }
  }
  function buildPropsWorkerPlan(propsRaw, bbRaw) {
    const propBudget = PROPS_WORKER_MAX_BODY_BYTES - PROPS_WORKER_SNAPSHOT_RESERVE_BYTES;
    const workerCost = (p) => {
      const model = workerPropNeedsModel(p);
      const posterior = workerPropPosteriorCost(p);
      return 1 + Math.max(model ? PROPS_WORKER_MODEL_EXTRA_COST : 0, posterior);
    };
    const propsEntries = workerValidEntries(propsRaw).filter(e => !isMilestoneProp(e.p)).map(e => {
      const p = slimPropForWorker(e.p);
      return {
        idx: e.idx, p, bytes: JSON.stringify(p).length + 1,
        cost: workerCost(e.p),
        group: propGameIdentity(e.p) || `p|${e.idx}`
      };
    });
    const bbEntries = workerValidEntries(bbRaw).filter(e => !isMilestoneProp(e.p)).map(e => {
      const p = slimPropForWorker(e.p);
      return { idx: e.idx, p, bytes: JSON.stringify(p).length + 1, cost: workerCost(e.p) };
    });
    const groups = new Map(), groupOrder = [];
    for (const e of propsEntries) {
      if (!groups.has(e.group)) { groups.set(e.group, []); groupOrder.push(e.group); }
      groups.get(e.group).push(e);
    }
    const plan = [];
    let cur = [], curCount = 0, curCost = 0, curBytes = 0;
    const flush = () => {
      if (!cur.length) return;
      plan.push({ props: cur, bb: [] });
      cur = []; curCount = 0; curCost = 0; curBytes = 0;
    };
    const tryPush = (e) => {
      if (cur.length && (curCount + 1 > PROPS_WORKER_MAX_PROPS_PER_CALL || curCost + e.cost > PROPS_WORKER_MAX_COST_PER_CALL || curBytes + e.bytes > propBudget)) flush();
      cur.push(e); curCount += 1; curCost += e.cost; curBytes += e.bytes;
    };
    // Flatten in game order, but split at prop boundaries. The client passes
    // full-slate line context and recomputes the global same-game copula later,
    // so leftover capacity is used instead of flushed into extra requests.
    for (const g of groupOrder) {
      for (const e of groups.get(g)) {
        if (e.bytes > propBudget) return null;
        tryPush(e);
      }
    }
    flush();
    if (bbEntries.length) {
      const bbCount = bbEntries.length;
      const bbCost = bbEntries.reduce((s, e) => s + e.cost, 0);
      const bbBytes = bbEntries.reduce((s, e) => s + e.bytes, 0);
      if (bbCount > PROPS_WORKER_MAX_PROPS_PER_CALL || bbCost > PROPS_WORKER_MAX_COST_PER_CALL || bbBytes > propBudget) return null;
      let target = null;
      for (const chunk of plan) {
        const cCount = chunk.props.length + chunk.bb.length;
        const cCost = chunk.props.reduce((s, e) => s + e.cost, 0) + chunk.bb.reduce((s, e) => s + e.cost, 0);
        const cBytes = chunk.props.reduce((s, e) => s + e.bytes, 0) + chunk.bb.reduce((s, e) => s + e.bytes, 0);
        if (cCount + bbCount <= PROPS_WORKER_MAX_PROPS_PER_CALL && cCost + bbCost <= PROPS_WORKER_MAX_COST_PER_CALL && cBytes + bbBytes <= propBudget) {
          target = chunk;
          break;
        }
      }
      if (target) {
        target.bb.push(...bbEntries);
      } else {
        let curBb = [], curBbCost = 0, curBbBytes = 0;
        const flushBb = () => {
          if (!curBb.length) return;
          plan.push({ props: [], bb: curBb });
          curBb = []; curBbCost = 0; curBbBytes = 0;
        };
        for (const e of bbEntries) {
          if (e.bytes > propBudget) return null;
          if (curBb.length && (curBb.length >= PROPS_WORKER_MAX_PROPS_PER_CALL || curBbCost + e.cost > PROPS_WORKER_MAX_COST_PER_CALL || curBbBytes + e.bytes > propBudget)) flushBb();
          curBb.push(e); curBbCost += e.cost; curBbBytes += e.bytes;
        }
        flushBb();
      }
    }
    if (!plan.length) plan.push({ props: [], bb: [] });
    return { plan };
  }
  async function evaluatePropsViaCloudWorker(propsRaw, bbRaw, options) {
    const endpoint = resolvePropsWorkerEndpoint();
    const fetchImpl = typeof fetch === "function" ? fetch : null;
    if (!endpoint || !fetchImpl) return null;
    if (typeof navigator !== "undefined" && navigator && navigator.onLine === false) return null;
    const prepared = buildPropsWorkerPlan(propsRaw, bbRaw);
    if (!prepared) {
      logProps("Props worker payload too large even after snapshot trimming; using local fallback", "warn");
      return null;
    }
    const { plan } = prepared;
    const validPropsCount = plan.reduce((s, c) => s + c.props.length, 0);
    const validBbCount = plan.reduce((s, c) => s + c.bb.length, 0);
    // Nothing to price: skip the network round trip and let the local path
    // return empty lists.
    if (!validPropsCount && !validBbCount) return null;
    const fullSimProps = typeof options.fullSim === "boolean" ? options.fullSim : validPropsCount <= 1500;
    const fullSimBb = typeof options.fullSim === "boolean" ? options.fullSim : validBbCount <= 1500;
    const propsLineContext = computePropLineContext(Array.isArray(propsRaw) ? propsRaw : []);
    const bbLineContext = computePropLineContext(Array.isArray(bbRaw) ? bbRaw : []);
    const pickLineContext = (lineContext, rawList, entries) => {
      const bookCounts = [], sharpAnchors = [];
      if (!entries.length) return { bookCounts, sharpAnchors };
      const keys = new Set();
      for (const e of entries) { const p = rawList[e.idx]; if (p) keys.add(propLineIdentity(p, p.line)); }
      for (const k of keys) {
        const bc = lineContext.propBookCounts.get(k);
        if (bc instanceof Set) bookCounts.push([k, bc.size]);
        const sa = lineContext.sharpAnchorMap.get(k);
        if (sa) sharpAnchors.push([k, sa]);
      }
      return { bookCounts, sharpAnchors };
    };
    const sleep = (ms) => new Promise(resolve => {
      if (typeof setTimeout === "function") setTimeout(resolve, Math.max(0, ms)); else resolve();
    });
    const timeoutMs = 15000;
    const clockMs = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
    const evalStartedAt = clockMs();
    let requestCount = 0;
    /** @type {any} */ let firstFailure = null;
    try {
      const responses = [];
      const sendChunk = async (chunk) => {
        const chunkPropsRaw = chunk.props.map(e => propsRaw[e.idx]);
        const chunkBbRaw = chunk.bb.map(e => bbRaw[e.idx]);
        const base = buildPropsWorkerBase(chunkPropsRaw, chunkBbRaw, options);
        const chunkContext = pickLineContext(propsLineContext, propsRaw, chunk.props);
        const chunkBbContext = pickLineContext(bbLineContext, bbRaw, chunk.bb);
        const payload = {
          ...base,
          options: {
            ...base.options,
            fullSim: fullSimProps && fullSimBb, fullSimProps, fullSimBb,
            skipPortfolio: true, skipCopula: true,
            propBookCounts: chunkContext.bookCounts, sharpAnchors: chunkContext.sharpAnchors,
            bbPropBookCounts: chunkBbContext.bookCounts, bbSharpAnchors: chunkBbContext.sharpAnchors
          },
          props: chunk.props.map(e => e.p),
          betBetterProps: chunk.bb.map(e => e.p)
        };
        const body = JSON.stringify(payload);
        if (workerBodyBytes(body) > PROPS_WORKER_MAX_BODY_BYTES) throw new Error(`payload too large (${workerBodyBytes(body)} bytes)`);
        const nowMs = Date.now();
        while (propsWorkerRequestTimes.length && nowMs - propsWorkerRequestTimes[0] >= PROPS_WORKER_RATE_WINDOW_MS) propsWorkerRequestTimes.shift();
        if (propsWorkerRequestTimes.length >= PROPS_WORKER_RATE_GUARD) {
          const guardErr = /** @type {any} */ (new Error(`Worker request budget guard (${propsWorkerRequestTimes.length} requests in 60 s)`));
          guardErr.rateBudget = true;
          throw guardErr;
        }
        propsWorkerRequestTimes.push(nowMs);
        requestCount += 1;
        const controller = typeof AbortController === "function" ? new AbortController() : null;
        const timer = controller ? setTimeout(() => { try { controller.abort(); } catch (_) {} }, timeoutMs) : null;
        try {
          const res = await fetchImpl(endpoint, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body,
            signal: controller ? controller.signal : undefined
          });
          if (!res || !res.ok) {
            let detail = "";
            try {
              const txt = await res.text();
              const match = txt && txt.match(/"error"\s*:\s*"([^"]+)"/);
              if (match) detail = ` (${match[1]})`;
            } catch (_) {}
            const retryAfterRaw = res && res.headers && typeof res.headers.get === "function" ? res.headers.get("retry-after") : null;
            const err = /** @type {any} */ (new Error(`HTTP ${res ? res.status : "error"}${detail}`));
            err.status = res ? res.status : 0;
            err.retryAfterSec = Number(retryAfterRaw);
            throw err;
          }
          const data = await res.json();
          if (!data || data.schema !== "sports-props-eval-v2") throw new Error("invalid schema");
          if (!Array.isArray(data.props) || !Array.isArray(data.betBetterProps)) throw new Error("missing prop arrays");
          if (data.props.length !== chunk.props.length || data.betBetterProps.length !== chunk.bb.length) throw new Error("prop count mismatch");
          responses.push({ data, chunk });
        } finally {
          if (timer) clearTimeout(timer);
        }
      };
      const recordFailure = (err, chunk) => {
        if (firstFailure) return;
        firstFailure = {
          msg: err?.message || String(err),
          n: chunk.props.length + chunk.bb.length,
          model: chunk.props.filter(e => e.cost > 1).length + chunk.bb.filter(e => e.cost > 1).length
        };
      };
      const busyDelayMs = (err) => {
        const sec = Number(err?.retryAfterSec);
        if (Number.isFinite(sec) && sec >= 0) return Math.min(4000, Math.max(0, Math.round(sec * 1000)));
        return 1000;
      };
      // Workers Free kills a request that uses too much CPU (503, often surfaced
      // as a CORS-less TypeError). Retry brief busy slots, retry tiny chunks, and
      // split larger failed chunks. Rate-limit 429s and the local request-budget
      // guard fall back to local math right away instead of sleeping for a reset.
      const runChunk = async (chunk, depth = 0) => {
        let busyRetries = 0, transientRetries = 0;
        for (;;) {
          try {
            await sendChunk(chunk);
            return;
          } catch (err) {
            recordFailure(err, chunk);
            const status = Number(err && err.status) || 0;
            const msg = String(err?.message || "");
            if (err?.rateBudget || (status === 429 && /rate limit/i.test(msg) && !/busy/i.test(msg))) throw err;
            if (status === 429) {
              if (busyRetries < 3) {
                busyRetries += 1;
                await sleep(busyDelayMs(err));
                continue;
              }
              throw err;
            }
            if (status >= 400 && status < 500 && status !== 413) throw err;
            const total = chunk.props.length + chunk.bb.length;
            if (total <= 1) {
              if (transientRetries < 1) {
                transientRetries += 1;
                await sleep(800);
                continue;
              }
              throw err;
            }
            if (depth >= 6) throw err;
            if (chunk.props.length > 1) {
              const mid = Math.ceil(chunk.props.length / 2);
              await runChunk({ props: chunk.props.slice(0, mid), bb: chunk.bb }, depth + 1);
              await runChunk({ props: chunk.props.slice(mid), bb: [] }, depth + 1);
              return;
            }
            if (chunk.bb.length > 1) {
              const mid = Math.ceil(chunk.bb.length / 2);
              await runChunk({ props: chunk.props, bb: chunk.bb.slice(0, mid) }, depth + 1);
              await runChunk({ props: [], bb: chunk.bb.slice(mid) }, depth + 1);
              return;
            }
            if (chunk.props.length === 1 && chunk.bb.length === 1) {
              await runChunk({ props: chunk.props, bb: [] }, depth + 1);
              await runChunk({ props: [], bb: chunk.bb }, depth + 1);
              return;
            }
            throw err;
          }
        }
      };
      for (const chunk of plan) await runChunk(chunk);
      const mergedProps = Array.isArray(propsRaw) ? propsRaw.slice() : [];
      const mergedBb = Array.isArray(bbRaw) ? bbRaw.slice() : [];
      for (const { data, chunk } of responses) {
        data.props.forEach((row, i) => { const entry = chunk.props[i]; mergedProps[entry.idx] = { ...propsRaw[entry.idx], ...row }; });
        data.betBetterProps.forEach((row, i) => { const entry = chunk.bb[i]; mergedBb[entry.idx] = { ...bbRaw[entry.idx], ...row }; });
      }
      const propsCopula = await attachSameGameCopula(mergedProps, options);
      const bbCopula = await attachSameGameCopula(mergedBb, options);
      const sgp = { ...propsCopula, ...bbCopula };
      const total = mergedProps.length + mergedBb.length;
      const evalMs = Math.round(clockMs() - evalStartedAt);
      logProps(`Props evaluated in Cloudflare Worker (${total} props across ${requestCount} request${requestCount === 1 ? "" : "s"} in ${evalMs} ms)`, "info");
      return { props: mergedProps, betBetterProps: mergedBb, sgpCopulaByGame: Object.keys(sgp).length ? sgp : null, appliedPortfolio: false, workerRequests: requestCount, workerMs: evalMs };
    } catch (err) {
      const baseMsg = err && err.name === "AbortError" ? "timeout" : (err?.message || err);
      const retryInfo = requestCount ? ` after ${requestCount} request${requestCount === 1 ? "" : "s"}` : "";
      const firstInfo = firstFailure && firstFailure.msg !== baseMsg
        ? `; first failed chunk: ${firstFailure.msg} (${firstFailure.n} props, ${firstFailure.model} model)`
        : "";
      logProps(`Props worker unavailable (${baseMsg}${retryInfo}${firstInfo}); using local fallback`, "warn");
      return null;
    }
  }

  async function evaluateAllPropsAsync(options = {}) {
    const propsRef = state.props;
    const bbRef = state.betBetterProps;
    const propsRaw = propsRef || [];
    const bbRaw = bbRef || [];
    const workerRes = await evaluatePropsViaCloudWorker(propsRaw, bbRaw, options);
    if (workerRes) {
      if (state.props !== propsRef || state.betBetterProps !== bbRef) {
        return {
          props: workerRes.props.length, betBetterProps: workerRes.betBetterProps.length, source: "worker",
          fetched: propsRaw.length + bbRaw.length,
          active: (state.props || []).length + (state.betBetterProps || []).length,
          requests: Number(workerRes.workerRequests) || 0, ms: Number(workerRes.workerMs) || 0
        };
      }
      workerRes.props = workerRes.props.map(p => (isMilestoneProp(p) ? skippedOneSidedRow(p) : p));
      workerRes.betBetterProps = workerRes.betBetterProps.map(p => (isMilestoneProp(p) ? skippedOneSidedRow(p) : p));
      if (!workerRes.appliedPortfolio) {
        const ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
        await applyPropPortfolioAndLineShoppingAsync(workerRes.props, ledgerFeedback);
        await applyPropPortfolioAndLineShoppingAsync(workerRes.betBetterProps, ledgerFeedback);
      }
      if (_PRICING && typeof _PRICING.dedupePropPool === "function") {
        const wd = _PRICING.dedupePropPool(workerRes.props);
        workerRes.props = wd.rows;
        const prevPipe = state.propsPipeline && typeof state.propsPipeline === "object" ? state.propsPipeline : {};
        state.propsPipeline = { ...prevPipe, dedupRaw: propsRaw.length + bbRaw.length, dedupedCount: wd.dedupedCount, duplicatesRemoved: Math.max(0, propsRaw.length + bbRaw.length - (wd.dedupedCount + workerRes.betBetterProps.length)) };
        try { logProps(`Prop dedupe (worker): ${propsRaw.length + bbRaw.length} raw -> ${wd.dedupedCount} deduped -> ${state.propsPipeline.duplicatesRemoved} duplicates removed`, "info"); } catch (_) {}
      }
      applyTierPricing(workerRes.props, { hidePinnacle: Boolean(state.hidePinnacleOdds), minEvPct: state.dataSettings?.minEvPct, nowMs: Date.now() }, state);
      applyTierPricing(workerRes.betBetterProps, { hidePinnacle: Boolean(state.hidePinnacleOdds), minEvPct: state.dataSettings?.minEvPct, nowMs: Date.now() }, state);
      recordPropDropFunnel("worker", propsRaw.length + bbRaw.length, [...workerRes.props, ...workerRes.betBetterProps]);
      state.props = workerRes.props;
      state.betBetterProps = workerRes.betBetterProps;
      state.sgpCopulaByGame = workerRes.sgpCopulaByGame && typeof workerRes.sgpCopulaByGame === "object"
        ? workerRes.sgpCopulaByGame
        : mergeCopulaSummaries([...workerRes.props, ...workerRes.betBetterProps]);
      return {
        props: workerRes.props.length, betBetterProps: workerRes.betBetterProps.length, source: "worker",
        fetched: propsRaw.length + bbRaw.length,
        active: workerRes.props.length + workerRes.betBetterProps.length,
        requests: Number(workerRes.workerRequests) || 0, ms: Number(workerRes.workerMs) || 0
      };
    }
    const opts = /** @type {any} */ (options);
    const listOptions = (isBb) => {
      /** @type {any} */
      const next = { ...opts };
      delete next.propBookCounts; delete next.sharpAnchors;
      delete next.bbPropBookCounts; delete next.bbSharpAnchors;
      delete next.fullSimProps; delete next.fullSimBb;
      const bc = isBb ? opts.bbPropBookCounts : opts.propBookCounts;
      const sa = isBb ? opts.bbSharpAnchors : opts.sharpAnchors;
      if (Array.isArray(bc)) next.propBookCounts = bc;
      if (Array.isArray(sa)) next.sharpAnchors = sa;
      const fs = isBb ? opts.fullSimBb : opts.fullSimProps;
      if (typeof fs === "boolean") next.fullSim = fs;
      return next;
    };
    const props = await buildEvaluatedPropsAsync(propsRaw, listOptions(false));
    if (props === null) return null;
    if (state.props !== propsRef) return null;
    const betBetterProps = await buildEvaluatedPropsAsync(bbRaw, listOptions(true));
    if (betBetterProps === null) return null;
    if (state.props !== propsRef || state.betBetterProps !== bbRef) {
      return {
        props: props.length, betBetterProps: betBetterProps.length, source: "local",
        fetched: propsRaw.length + bbRaw.length,
        active: (state.props || []).length + (state.betBetterProps || []).length
      };
    }
    state.props = props;
    state.betBetterProps = betBetterProps;
    state.sgpCopulaByGame = mergeCopulaSummaries([...props, ...betBetterProps]);
    return {
      props: props.length, betBetterProps: betBetterProps.length, source: "local",
      fetched: propsRaw.length + bbRaw.length,
      active: props.length + betBetterProps.length
    };
  }
    return Object.freeze({
      computeInjuryUsageShock,
      buildEvaluatedProps,
      evaluateAllProps,
      buildEvaluatedPropsAsync,
      evaluateAllPropsAsync
    });
  }

  return Object.freeze({ createPropEvaluation, lookupLedgerAdjustment });
});
