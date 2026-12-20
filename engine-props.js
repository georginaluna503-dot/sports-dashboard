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
    blendLogitProbability,
    buildScoreLookupIndex,
    calibratePropProbability,
    canonicalPlayerKey,
    canonicalTeamKey,
    clamp,
    clampProb,
    computePlayerCompositeValue,
    computePropOverUnderProb,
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
    runMcmcPropPosterior,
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

  function preparePropEvaluationContext(rawProps) {
    const useFullSim = rawProps.length <= 1500;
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
    const propBookCounts = new Map();
    for (const rp of rawProps) {
      if (!rp || !rp.player || !Number.isFinite(Number(rp.line))) continue;
      const bKey = propLineIdentity(rp, rp.line);
      if (!propBookCounts.has(bKey)) propBookCounts.set(bKey, new Set());
      propBookCounts.get(bKey).add(String(rp.sportsbook || rp.source || "Unknown"));
    }
    const sharpAnchorMap = new Map();
    for (const p of rawProps) {
      if (!p || !p.player || !Number.isFinite(Number(p.line))) continue;
      const bKey = String(p.sportsbook || "").toLowerCase();
      const rank = SHARP_BOOK_RANK[bKey] || 99;
      if (rank >= 99) continue;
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

  function resolvePropRowContext(p, env) {
    const periodScale = getPropPeriodScale(p.market);
    const profileKey = `${p.player || ""}|${p.market || ""}|${p.sport || ""}|${periodScale}`;
    let profile;
    if (env.profileCache.has(profileKey)) profile = env.profileCache.get(profileKey);
    else {
      profile = scaleProfileForPeriod(getPlayerStatProfile(p.player, p.market, p.sport), periodScale);
      env.profileCache.set(profileKey, profile);
    }
    const line = Number(p.line);
    const hasProfile = Boolean(profile && profile.count >= 2);
    let projection, sd, rSpecific = null, overHits = 0, underHits = 0, totalRecent = 0, hitRateOverPct = null, hitRateUnderPct = null;
    const cv = getStatDispersionCV(p.market, p.sport);

    const pk = canonicalPlayerKey(p.player);
    const resolvedTeam = (p.team && p.team !== p.league && !/^Team\s+/i.test(p.team)) ? p.team : (profile?.team || p.team);
    const inj = ratingStore.injuries.get(pk) || null;
    const lin = ratingStore.lineups.get(pk) || null;
    const teamInj = ratingStore.teamInjuries.get(canonicalTeamKey(resolvedTeam || "")) || { outCount: 0, doubtfulCount: 0 };
    const injCode = String(inj?.statusCode || "").toLowerCase();
    const injNorm = typeof normalizeInjuryStatus === "function" ? normalizeInjuryStatus(inj?.statusCode || inj?.status || "") : null;
    const isOut = injNorm ? injNorm.tier === "OUT" : /^(out|out_first_half|injured_list|suspended)$/.test(injCode);
    const isDoubtful = injNorm ? injNorm.tier === "DOUBTFUL" : injCode === "doubtful";
    const isQuestionable = injNorm ? injNorm.tier === "QUESTIONABLE" : /^(questionable|game_time_decision|day_to_day)$/.test(injCode);
    const injMult = isOut ? 0.0 : (isDoubtful ? 0.93 : (isQuestionable ? 0.975 : 1.0));
    const propBookCount = (env.propBookCounts.get(propLineIdentity(p, line))?.size) || 1;
    let oddsTs = Number(p.quoteTs || p.oddsUpdatedAt || p.sourceQuoteAt || 0) || 0;
    if (oddsTs > 0 && oddsTs < 1e12) oddsTs *= 1000;
    const quoteAgeExactMin = oddsTs > 0 ? (Date.now() - oddsTs) / 60000 : null;
    const quoteAgeMin = quoteAgeExactMin === null ? null : Math.round(quoteAgeExactMin);
    const sourceRaw = String(p.sportsbook || p.source || "ESPN BET");
    const dataSourceLabel = sourceRaw === "BetBetter"
      ? (p.importedBb ? "BetBetter (imported JSON)" : "BetBetter (public feed)")
      : (sourceRaw === "PrizePicks" ? (p.importedPp ? "PrizePicks (imported JSON)" : "PrizePicks (public/import feed)") : `${sourceRaw} (public feed)`);
    const weakSingleBook = propBookCount < 2;
    const weakStaleQuote = quoteAgeExactMin === null || quoteAgeExactMin > 2 || quoteAgeExactMin < 0;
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
      if (oppFeat && oppFeat.games >= 2) oppDefMult = clamp(1 + 0.35 * (oppFeat.def - 1), 0.88, 1.12);
      const lgAvg2 = getCachedLeagueBaseline(env, p.sport, p.league).avg * 2;
      if (Number.isFinite(Number(matchedGame.overUnder)) && matchedGame.overUnder > 0 && lgAvg2 > 0) {
        paceMult = clamp(1 + 0.20 * ((Number(matchedGame.overUnder) / lgAvg2) - 1), 0.92, 1.08);
      }
      homeMult = isHomePlayer ? 1.015 : 0.985;
    }
    const absSpread = Math.abs(Number(matchedGame?.homeSpread) || 0);
    const isCountingStat = /point|pts|assist|ast|pass|rush|rec|yard|goal|shot|pra/i.test(String(p.market || ""));
    const blowoutMult = (absSpread >= 12.5 && isCountingStat && /^(basketball|football)$/.test(p.sport || "")) ? 0.965 : 1.0;
    const propSit = matchedGame ? getCachedSituationalModifiers(env, matchedGame, p.sport) : { totalMult: 1.0, passMult: 1.0 };
    const isPassOrRec = /pass|rec|comp|att|td/i.test(String(p.market || ""));
    const sitPropMult = isCountingStat ? (propSit.totalMult * (isPassOrRec ? propSit.passMult : 1.0)) : 1.0;
    const contextMult = isOut ? 1.0 : clamp(oppDefMult * paceMult * homeMult * starterMult * injMult * usageShock * blowoutMult * sitPropMult, 0.75, 1.25);

    if (hasProfile) {
      const bayes = bayesianPropShrinkage({ line, profile, sport: p.sport, market: p.market });
      const rawBayes = bayes.bayesMean * contextMult;
      const bbProjNum = hasFiniteValue(p.bbProjection) ? Number(p.bbProjection) : NaN;
      projection = Number((Number.isFinite(bbProjNum) && bbProjNum > 0 ? (0.70 * rawBayes + 0.30 * bbProjNum) : rawBayes).toFixed(2));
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
      projection = hasFiniteValue(p.bbProjection) ? Number(Number(p.bbProjection).toFixed(2)) : Number((line * altShift).toFixed(2));
      if (typeof applyTeammateUsageRedistribution === "function") {
        teammateUse = getCachedTeammateUse(env, projection, p, resolvedTeam, pk);
        projection = Number(Number(teammateUse.adjustedProjection).toFixed(2));
      }
      sd = Math.max(0.45, Math.abs(line) * cv);
      if (hasFiniteValue(p.bbHitRate)) {
        hitRateOverPct = p.bbSignal === "UNDER" ? Number((100 - Number(p.bbHitRate)).toFixed(1)) : Number(p.bbHitRate);
        hitRateUnderPct = Number((100 - hitRateOverPct).toFixed(1));
      } else {
        const baseP = computePropOverUnderProb({ line, projection, sd, market: p.market, sport: p.sport }).overProb;
        hitRateOverPct = Number((baseP * 100).toFixed(1));
        hitRateUnderPct = Number(((1 - baseP) * 100).toFixed(1));
      }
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
    return {
      profile, line, hasProfile,
      projection, sd, rSpecific, overHits, underHits, totalRecent, hitRateOverPct, hitRateUnderPct, cv, pk,
      resolvedTeam, inj, lin, teamInj, isOut, isDoubtful, isQuestionable, injMult, propBookCount,
      quoteAgeMin, sourceRaw, dataSourceLabel, weakSingleBook, weakStaleQuote, evQuality, evQualityLabel,
      teammateUse, usageShock, tkProp, matchedGame, isHomePlayer, oppTeamName, oppDefMult, paceMult,
      homeMult, starterMult, contextMult, gameTime, resolvedStartTs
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

  function resolvePropModelProbability({ p, row, useFullSim }) {
    const probRes = computePropOverUnderProb({ line: row.line, projection: row.projection, sd: row.sd, market: p.market, sport: p.sport, rSpecific: row.rSpecific });
    const mcPlan = typeof resolveMcTrialBudget === "function" ? resolveMcTrialBudget(state.dataSettings?.mcTrials, "", {}) : null;
    const mcCount = Math.max(100, Math.min(2000, mcPlan ? mcPlan.mcTrials : (Number(state.dataSettings?.mcTrials) || DEFAULT_MC_TRIALS || 450)));
    const seedKey = `${p.player}|${p.market}|${row.line}|${p.sport}`;
    const exactPmfPricing = probRes.exactPmf === true;
    // A prop cannot signal without two-sided prices, and an OUT player is forced
    // to PASS. Skip the expensive MC/MCMC ensemble when it cannot affect a decision.
    const hasOverOdds = hasValidPropPrice(p.overOdds);
    const hasUnderOdds = hasValidPropPrice(p.underOdds);
    const wagerTypes = String(p.allowedWagerTypes || "").toLowerCase();
    const overAllowed = wagerTypes !== "under";
    const underAllowed = wagerTypes !== "over";
    const canPriceProp = (hasOverOdds && overAllowed) || (hasUnderOdds && underAllowed);
    const skipEnsemble = row.isOut || !canPriceProp;
    const useMc = !exactPmfPricing && !skipEnsemble && (row.hasProfile || useFullSim);
    const useMcmc = !skipEnsemble && row.hasProfile && probRes.dist !== "POISSON_BINOMIAL";
    const mcPricingMethod = useMc ? "MONTE_CARLO" : (exactPmfPricing ? "EXACT_PMF" : "ANALYTIC");
    let mcOverProb = probRes.overProb, mcmcOverProb = probRes.overProb, mcmcCi = [row.projection - row.sd, row.projection + row.sd], mcmcRhat = 1.000;
    if (useMc) {
      const mcRes = runPropMonteCarlo({ line: row.line, projection: row.projection, sd: row.sd, sport: p.sport, dist: probRes.dist, market: p.market || "", seedKey, trials: row.hasProfile ? mcCount : Math.min(200, mcCount), rSpecific: row.rSpecific });
      mcOverProb = mcRes.mcOverProb;
    }
    if (useMcmc) {
      const ctxRecentVals = (row.profile?.recentVals || []).map(v => Math.max(0, Number((v * row.contextMult).toFixed(2))));
      const mcmcRes = runMcmcPropPosterior({ line: row.line, bayesMean: row.projection, sd: row.sd, dist: probRes.dist, recentVals: ctxRecentVals, sport: p.sport, seedKey, market: p.market || "", rSpecific: row.rSpecific });
      mcmcOverProb = mcmcRes.converged ? mcmcRes.mcmcOverProb : probRes.overProb;
      mcmcRhat = mcmcRes.rHat || 1.000;
      mcmcCi = [Number(mcmcRes.ciLow.toFixed(2)), Number(mcmcRes.ciHigh.toFixed(2))];
    }
    // The calibration temperature is fitted on computePropOverUnderProb output
    // (prop-calibration.js), so calibrate that analytic probability first.
    // Applying it to the full ensemble would use a mapping never fitted.
    const calibratedAnalyticOver = calibratePropProbability(probRes.overProb, p.sport);
    const bbWinNum = hasFiniteValue(p.bbWinProb) ? Number(p.bbWinProb) : NaN;
    const hasBbProb = p.source === "BetBetter" && Number.isFinite(bbWinNum) && bbWinNum > 0 && bbWinNum < 1;
    let rawEnsembleOver = row.hasProfile
      ? blendLogitProbability(calibratedAnalyticOver, blendLogitProbability(mcOverProb, mcmcOverProb, 0.45), 0.50)
      : blendLogitProbability(calibratedAnalyticOver, mcOverProb, 0.35);
    if (hasBbProb) {
      const bbOverP = p.bbSignal === "UNDER" ? clampProb(1 - bbWinNum) : clampProb(bbWinNum);
      rawEnsembleOver = row.hasProfile ? blendLogitProbability(rawEnsembleOver, bbOverP, 0.40) : bbOverP;
    }
    return { probRes, mcOverProb, mcmcOverProb, mcmcCi, mcmcRhat, calibratedAnalyticOver, hasBbProb, rawEnsembleOver, mcPricingMethod };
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
    const blendedOver = (model.hasBbProb && !row.hasProfile && !p.hasBookOdds) ? model.rawEnsembleOver : blendLogitProbability(nvOver, model.rawEnsembleOver, state.settings.bbWeight);
    const blendedUnder = clampProb(1 - blendedOver);
    return { hasOverOdds, hasUnderOdds, hasBothOdds, ownNvOver, sharpRef, nvOver, blendedOver, blendedUnder };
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
    if (canPrice && hasChosenPrice && Number.isFinite(bestSideEv) && bestSideEv >= minEvTh && propProbOk) {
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
    const postSd = clamp(((model.mcmcCi[1] - model.mcmcCi[0]) / (3.29 * Math.max(0.35, row.sd))) * phiZ, 0.01, 0.25) + injSdPenalty;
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
    const hasExternalProjection = p.bbProjection !== null && p.bbProjection !== undefined && p.bbProjection !== "" && Number.isFinite(Number(p.bbProjection)) && Number(p.bbProjection) > 0;
    const missingModelData = !row.hasProfile && !hasExternalProjection && !model.hasBbProb;
    if (missingModelData) { signal = "PASS"; playRec = "MISSING MODEL DATA"; propKelly = 0; }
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
    const displayPlayRec = (missingModelData || row.isOut) ? playRec : (p.bbVerdict || playRec);

    const modelPct = getEmpiricalBinConfidence(chosenProb);
    const effectiveHitRate = sideLean === "UNDER" ? row.hitRateUnderPct : row.hitRateOverPct;
    const sampleLabel = row.totalRecent > 0
      ? `${sideLean === "UNDER" ? row.underHits : row.overHits}/${row.totalRecent} ${sideLean === "UNDER" ? "U" : "O"}`
      : (row.profile ? `n=${row.profile.count}` : "Market Prior");

    const pWithTeam = row.resolvedTeam !== p.team ? { ...p, team: row.resolvedTeam } : p;
    const resolvedStartTs = row.resolvedStartTs || (Number(pWithTeam.startTimestamp) > 0 ? Number(pWithTeam.startTimestamp) : resolveGameTimestampForProp(pWithTeam, scoreIdx));
    const hasModelData = !missingModelData;
    return {
      ...pWithTeam, missingModelData, resolvedGameId: row.matchedGame?.id || "", resolvedEspnEventId: row.matchedGame?.espnEventId || null, actionable: !missingModelData && !row.isOut && signal !== "PASS", startTimestamp: resolvedStartTs || pWithTeam.startTimestamp || 0, gameDateTime: row.gameTime || resolveGameTimeForProp(pWithTeam, scoreIdx), espnResolved: Boolean(row.profile?.espnResolved),
      gamesPlayed: hasModelData ? (row.profile?.gamesPlayed || 0) : 0, seasonAvg: hasModelData ? (row.profile ? (row.profile.curSeasonAvg ?? row.profile.avg ?? row.projection) : (hasExternalProjection ? Number(p.bbProjection) : null)) : null, lastSeasonAvg: hasModelData ? (row.profile?.lastSeasonAvg ?? null) : null,
      hasModelProjection: Boolean(row.hasProfile || hasExternalProjection),
      projection: row.projection, sd: Number(row.sd.toFixed(2)), dist: hasModelData ? model.probRes.dist : null, equation: hasModelData ? model.probRes.equation : null,
      pricingMethod: model.mcPricingMethod, exactPmf: model.probRes.exactPmf === true,
      pPush: model.probRes.pPush, pOverRaw: model.probRes.pOverRaw, pUnderRaw: model.probRes.pUnderRaw,
      ledgerEdgeHaircutProb: Number(ledgerAdj.edgeHaircutProb) || 0, ledgerKellyDampener: Number.isFinite(Number(ledgerAdj.kellyMultiplierDampener)) ? Number(ledgerAdj.kellyMultiplierDampener) : 1, ledgerFeedbackStatus: ledgerAdj.status || "default",
      mcOverProb: model.mcOverProb, mcmcOverProb: model.mcmcOverProb, mcmcCi: model.mcmcCi, mcmcRhat: model.mcmcRhat, propKelly, posteriorSd: Number((Number.isFinite(postSd) ? postSd : 0.04).toFixed(4)), posteriorSdInput, breakEvenProb, edgePct: hasModelData ? edgePct : null, confidenceLabel: hasModelData ? confidenceLabel : null,
      nvOver, rSpecific: row.rSpecific, offeredLine: row.line, espnCalibrated: row.hasProfile, playRec: displayPlayRec, fairOdds: hasModelData ? effectiveFairOdds : null,
      blendedOver: hasModelData ? blendedOver : null, blendedUnder: hasModelData ? blendedUnder : null, chosenProb: hasModelData ? chosenProb : null, modelPct: hasModelData ? modelPct : null, hitRate: hasModelData ? effectiveHitRate : null, sampleLabel: hasModelData ? sampleLabel : "", signal, sideLean,
      propBookCount: row.propBookCount, quoteAgeMin: row.quoteAgeMin, evQuality: row.evQuality, evQualityLabel: row.evQualityLabel, weakEv: !row.isOut && (row.weakSingleBook || row.weakStaleQuote), dataSourceLabel: row.dataSourceLabel, teammateUsageBoostPct: Number(row.teammateUse.usageBoostPct) || 0, scratchedTeammates: Number(row.teammateUse.scratchedTeammates) || 0,
      contextMeta: { oppDefMult: Number(row.oppDefMult.toFixed(3)), paceMult: Number(row.paceMult.toFixed(3)), homeMult: Number(row.homeMult.toFixed(3)), starterMult: Number(row.starterMult.toFixed(3)), injMult: Number(row.injMult.toFixed(3)), usageBoost: Number(row.usageShock.toFixed(3)), usageRedistributionPct: Number(row.teammateUse.usageBoostPct) || 0, oppTeam: row.oppTeamName }, injuryBadge, lineupBadge, evPct: hasModelData && Number.isFinite(bestEv) ? Number(bestEv.toFixed(1)) : null, recentVals: row.profile?.recentVals || []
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
    return Boolean(p && p.gameId && !p.missingModelData && Number.isFinite(Number(p.line)) && Number.isFinite(Number(p.projection)) && p.signal !== "PASS");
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

  function filterValidProps(rawProps) {
    return (Array.isArray(rawProps) ? rawProps : []).filter(p => p && p.player && p.line !== null && p.line !== "" && Number.isFinite(Number(p.line)));
  }

  function evaluateSingleProp(p, env) {
    const row = resolvePropRowContext(p, env);
    const model = resolvePropModelProbability({ p, row, useFullSim: env.useFullSim });
    const market = resolvePropMarketProbability({ p, row, model, sharpAnchorMap: env.sharpAnchorMap });
    return buildPropDecisionRow({ p, row, model, market, scoreIdx: env.scoreIdx, ledgerFeedback: env.ledgerFeedback });
  }

  function buildEvaluatedProps(rawProps) {
    rawProps = filterValidProps(rawProps);
    const env = preparePropEvaluationContext(rawProps);
    env.ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
    const evaluated = rawProps.map(p => evaluateSingleProp(p, env));
    attachSameGameCopulaSync(evaluated);
    applyPropPortfolioAndLineShopping(evaluated, env.ledgerFeedback);
    return evaluated;
  }

  async function buildEvaluatedPropsAsync(rawProps, options = {}) {
    const list = filterValidProps(rawProps);
    if (!list.length) return [];
    const sliceBudgetMs = Math.max(2, Number(options.sliceBudgetMs) || 8);
    const now = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
    const env = preparePropEvaluationContext(list);
    env.ledgerFeedback = typeof getLedgerExecutionFeedback === "function" ? getLedgerExecutionFeedback() : null;
    const evaluated = new Array(list.length);
    let sliceStart = now();
    for (let i = 0; i < list.length; i++) {
      evaluated[i] = evaluateSingleProp(list[i], env);
      if (now() - sliceStart >= sliceBudgetMs) {
        await _MATH.yieldToMain();
        if (typeof options.shouldCancel === "function" && options.shouldCancel()) return null;
        sliceStart = now();
      }
    }
    if (list.length > 250) await _MATH.yieldToMain();
    if (typeof options.shouldCancel === "function" && options.shouldCancel()) return null;
    await attachSameGameCopula(evaluated, options);
    await applyPropPortfolioAndLineShoppingAsync(evaluated, env.ledgerFeedback);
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

  function serializeEngineSnapshot(snapshot) {
    if (!snapshot || typeof snapshot !== "object") return null;
    const entries = (m) => (m instanceof Map ? Array.from(m.entries()) : Array.isArray(m) ? m : []);
    return {
      ...snapshot,
      elo: entries(snapshot.elo),
      glicko2: entries(snapshot.glicko2),
      processedGames: snapshot.processedGames instanceof Set ? Array.from(snapshot.processedGames) : Array.isArray(snapshot.processedGames) ? snapshot.processedGames : [],
      teamStats: entries(snapshot.teamStats),
      propTeamSignals: entries(snapshot.propTeamSignals),
      playerStats: entries(snapshot.playerStats),
      spforgeAgg: entries(snapshot.spforgeAgg),
      betBetterSrs: entries(snapshot.betBetterSrs),
      standingsMap: entries(snapshot.standingsMap),
      injuries: entries(snapshot.injuries),
      teamInjuries: entries(snapshot.teamInjuries),
      lineups: entries(snapshot.lineups),
      teamEfficiency: entries(snapshot.teamEfficiency),
      espnPredictor: entries(snapshot.espnPredictor)
    };
  }

  function buildPropsWorkerPayload(propsRaw, bbRaw, options) {
    const num = (v, fallback) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
    const settings = state.settings && typeof state.settings === "object" ? state.settings : {};
    const ds = state.dataSettings && typeof state.dataSettings === "object" ? state.dataSettings : {};
    return {
      props: propsRaw,
      betBetterProps: bbRaw,
      options: {
        copulaTrials: num(options.copulaTrials ?? ds.copulaTrials, undefined),
        maxCopulaGroups: num(options.maxCopulaGroups, undefined),
        sliceBudgetMs: num(options.sliceBudgetMs, 25)
      },
      engineState: typeof snapshotEngineState === "function" ? serializeEngineSnapshot(snapshotEngineState()) : null,
      state: {
        scores: Array.isArray(state.scores) ? state.scores : [],
        standings: Array.isArray(state.standings) ? state.standings : [],
        leagueStats: state.leagueStats && typeof state.leagueStats === "object" ? state.leagueStats : {},
        teamHistory: state.teamHistory && typeof state.teamHistory === "object" ? state.teamHistory : {},
        betBetterPredictions: Array.isArray(state.betBetterPredictions) ? state.betBetterPredictions : [],
        betBetterRankings: Array.isArray(state.betBetterRankings) ? state.betBetterRankings : [],
        pregameSnapshots: state.pregameSnapshots && typeof state.pregameSnapshots === "object" ? state.pregameSnapshots : {},
        betLedger: Array.isArray(state.betLedger) ? state.betLedger : [],
        filters: { sportsbook: (state.filters && state.filters.sportsbook) || "PRIMARY" },
        settings: { bbWeight: num(settings.bbWeight, 0.25), kellyMult: num(settings.kellyMult, 0.25), minEdge: num(settings.minEdge, 2) },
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

  async function evaluatePropsViaCloudWorker(propsRaw, bbRaw, options) {
    const endpoint = resolvePropsWorkerEndpoint();
    const fetchImpl = typeof fetch === "function" ? fetch : null;
    if (!endpoint || !fetchImpl) return null;
    if (typeof navigator !== "undefined" && navigator && navigator.onLine === false) return null;
    let body;
    try { body = JSON.stringify(buildPropsWorkerPayload(propsRaw, bbRaw, options)); }
    catch (err) { logProps(`Props worker payload failed; using local fallback: ${err?.message || err}`, "warn"); return null; }
    const bodyBytes = typeof TextEncoder === "function" ? new TextEncoder().encode(body).byteLength : body.length;
    const maxBodyBytes = 4 * 1024 * 1024;
    if (bodyBytes > maxBodyBytes) {
      logProps(`Props worker payload too large (${bodyBytes} bytes); using local fallback`, "warn");
      return null;
    }
    const timeoutMs = 12000;
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => { try { controller.abort(); } catch (_) {} }, timeoutMs) : null;
    try {
      const res = await fetchImpl(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body,
        signal: controller ? controller.signal : undefined
      });
      if (!res || !res.ok) throw new Error(`HTTP ${res ? res.status : "error"}`);
      const data = await res.json();
      if (!data || data.schema !== "sports-props-eval-v1") throw new Error("invalid schema");
      const expectedProps = filterValidProps(propsRaw).length;
      const expectedBb = filterValidProps(bbRaw).length;
      if (!Array.isArray(data.props) || !Array.isArray(data.betBetterProps)) throw new Error("missing prop arrays");
      if (data.props.length !== expectedProps || data.betBetterProps.length !== expectedBb) throw new Error("prop count mismatch");
      logProps(`Props evaluated in Cloudflare Worker (${data.props.length + data.betBetterProps.length} props)`, "info");
      return data;
    } catch (err) {
      const msg = err && err.name === "AbortError" ? "timeout" : (err?.message || err);
      logProps(`Props worker unavailable (${msg}); using local fallback`, "warn");
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function evaluateAllPropsAsync(options = {}) {
    const propsRef = state.props;
    const bbRef = state.betBetterProps;
    const propsRaw = propsRef || [];
    const bbRaw = bbRef || [];
    const workerRes = await evaluatePropsViaCloudWorker(propsRaw, bbRaw, options);
    if (workerRes) {
      if (state.props !== propsRef || state.betBetterProps !== bbRef) return null;
      state.props = workerRes.props;
      state.betBetterProps = workerRes.betBetterProps;
      state.sgpCopulaByGame = workerRes.sgpCopulaByGame && typeof workerRes.sgpCopulaByGame === "object"
        ? workerRes.sgpCopulaByGame
        : mergeCopulaSummaries([...workerRes.props, ...workerRes.betBetterProps]);
      return { props: workerRes.props.length, betBetterProps: workerRes.betBetterProps.length, source: "worker" };
    }
    const props = await buildEvaluatedPropsAsync(propsRaw, options);
    if (props === null) return null;
    if (state.props !== propsRef) return null;
    const betBetterProps = await buildEvaluatedPropsAsync(bbRaw, options);
    if (betBetterProps === null) return null;
    if (state.props !== propsRef || state.betBetterProps !== bbRef) return null;
    state.props = props;
    state.betBetterProps = betBetterProps;
    state.sgpCopulaByGame = mergeCopulaSummaries([...props, ...betBetterProps]);
    return { props: props.length, betBetterProps: betBetterProps.length, source: "local" };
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
