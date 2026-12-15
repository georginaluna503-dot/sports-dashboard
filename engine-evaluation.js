/* ═══════════════════════════════════════════════════════════════════════
 * engine-evaluation.js — Matchup, Prop & Golf Evaluation Pipeline (UMD)
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. Owns the default-list evaluation cache.
 * - Reads the live engine version via ctx.getEngineVersion() for cache keys.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EngineEvaluation = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createEvaluation(ctx) {
  const {
    DEFAULT_MC_TRIALS,
    resolveMcTrialBudget,
    _CAL,
    _cacheContentSignature,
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
    decimalFromAmerican,
    expectedValue,
    findGameInIndex,
    fmtGameDateTime,
    getEmpiricalBinConfidence,
    getEngineVersion,
    getLeagueScoringBaseline,
    getPlayerStatProfile,
    getStatDispersionCV,
    getTeamFeature,
    impliedProb,
    isGameConcluded,
    mulberry32,
    noVigMultiWay,
    noVigTwoWay,
    normalCDF,
    normalizePlayerStatKey,
    parseAmericanOdds,
    probToAmerican,
    quantKellySizing,
    ratingStore,
    resolveGameTimeForProp,
    resolveGameTimestampForProp,
    runEnsembleSimulationForMatchup,
    runMcmcPropPosterior,
    runPropMonteCarlo,
    safeLogit,
    sampleStandardNormal,
    seededHash,
    SHARP_BOOK_RANK,
    shinNoVig,
    sigmoid,
    solvePortfolioKelly,
    spreadCoverProb,
    state,
    toPointsShare
  } = ctx;
  function computeInjuryUsageShock(playerKey, teamKey, market = "", sport = "", outByTeam = null) {
    if (!teamKey || !outByTeam) return 1.0;
    const outs = outByTeam.get(teamKey);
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
    const elas = /REB|BOARD/i.test(mktU) ? 0.30 : (/AST|PASS/i.test(mktU) ? 0.42 : 0.45);
    return clamp(1 + Math.min(0.12, totalImpact * elas), 0.88, 1.12);
  }

  function buildEvaluatedProps(rawProps) {
    rawProps = (Array.isArray(rawProps) ? rawProps : []).filter(p => p && p.player && p.line !== null && p.line !== "" && Number.isFinite(Number(p.line)));
    const useFullSim = rawProps.length <= 1500;
    const scoreIdx = buildScoreLookupIndex(state.scores);
    const outByTeam = new Map();
    if (ratingStore.injuries.size > 0) {
      for (const [injPk, injObj] of ratingStore.injuries.entries()) {
        const sc = String(injObj?.statusCode || "").toLowerCase();
        if (!/^(out|out_first_half|injured_list|suspended|doubtful)$/.test(sc)) continue;
        const tk = canonicalTeamKey(injObj.team || "");
        if (!tk) continue;
        const pStat = ratingStore.playerStats.get(injPk);
        const rawImp = pStat ? clamp(computePlayerCompositeValue(pStat) / 30, 0.04, 0.28) : 0.08;
        const impact = sc === "doubtful" ? rawImp * 0.5 : rawImp;
        if (!outByTeam.has(tk)) outByTeam.set(tk, []);
        outByTeam.get(tk).push({ pk: injPk, impact, pos: injObj.position || pStat?.position || "" });
      }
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
      const k = `${canonicalPlayerKey(p.player)}|${normalizePlayerStatKey(p.market, p.sport)}|${Number(p.line)}`;
      const cur = sharpAnchorMap.get(k);
      if (!cur || rank < cur.rank) {
        const [pwr] = noVigTwoWay(p.overOdds, p.underOdds);
        const [shn] = shinNoVig([p.overOdds, p.underOdds]);
        sharpAnchorMap.set(k, { rank, nvOver: 0.5 * (pwr + shn), book: p.sportsbook });
      }
    }
    const evaluated = rawProps.map(p => {
      const profile = getPlayerStatProfile(p.player, p.market, p.sport), line = Number(p.line);
      const hasProfile = Boolean(profile && profile.count >= 2);
      let projection, sd, rSpecific = null, overHits = 0, underHits = 0, totalRecent = 0, hitRateOverPct = 50.0, hitRateUnderPct = 50.0;
      const cv = getStatDispersionCV(p.market, p.sport);

      const pk = canonicalPlayerKey(p.player);
      const resolvedTeam = (p.team && p.team !== p.league && !/^Team\s+/i.test(p.team)) ? p.team : (profile?.team || p.team);
      const inj = ratingStore.injuries.get(pk) || null;
      const lin = ratingStore.lineups.get(pk) || null;
      const teamInj = ratingStore.teamInjuries.get(canonicalTeamKey(resolvedTeam || "")) || { outCount: 0, doubtfulCount: 0 };
      const injCode = String(inj?.statusCode || "").toLowerCase();
      const isOut = /^(out|out_first_half|injured_list|suspended)$/.test(injCode);
      const isDoubtful = injCode === "doubtful";
      const isQuestionable = /^(questionable|game_time_decision|day_to_day)$/.test(injCode);
      const injMult = isOut ? 0.0 : (isDoubtful ? 0.93 : (isQuestionable ? 0.975 : 1.0));
      const usageShock = (!isOut && teamInj.outCount > 0)
        ? computeInjuryUsageShock(pk, canonicalTeamKey(resolvedTeam || ""), p.market, p.sport, outByTeam)
        : 1.0;

      const tkProp = canonicalTeamKey(resolvedTeam || "");
      const matchedGame = findGameInIndex(scoreIdx, p.gameId, p.sport, p.matchup, tkProp);
      let isHomePlayer = false, oppTeamName = "", oppDefMult = 1.0, paceMult = 1.0, homeMult = 1.0;
      const starterMult = lin?.role === "starter" ? 1.02 : 1.0;
      if (matchedGame) {
        const hKeyG = canonicalTeamKey(matchedGame.homeFull || matchedGame.home);
        const aKeyG = canonicalTeamKey(matchedGame.awayFull || matchedGame.away);
        isHomePlayer = tkProp && (tkProp === hKeyG || tkProp === canonicalTeamKey(matchedGame.home));
        oppTeamName = isHomePlayer ? (matchedGame.awayFull || matchedGame.away) : (matchedGame.homeFull || matchedGame.home);
        const oppFeat = oppTeamName ? getTeamFeature(p.sport, oppTeamName, p.league) : null;
        if (oppFeat && oppFeat.games >= 2) oppDefMult = clamp(1 + 0.35 * (oppFeat.def - 1), 0.88, 1.12);
        const lgAvg2 = getLeagueScoringBaseline(p.sport, p.league).avg * 2;
        if (Number.isFinite(Number(matchedGame.overUnder)) && matchedGame.overUnder > 0 && lgAvg2 > 0) {
          paceMult = clamp(1 + 0.20 * ((Number(matchedGame.overUnder) / lgAvg2) - 1), 0.92, 1.08);
        }
        homeMult = isHomePlayer ? 1.015 : 0.985;
      }
      const absSpread = Math.abs(Number(matchedGame?.homeSpread) || 0);
      const isCountingStat = /point|pts|assist|ast|pass|rush|rec|yard|goal|shot|pra/i.test(String(p.market || ""));
      const blowoutMult = (absSpread >= 12.5 && isCountingStat && /^(basketball|football)$/.test(p.sport || "")) ? 0.965 : 1.0;
      const propSit = matchedGame ? computeSituationalModifiers(matchedGame, p.sport) : { totalMult: 1.0, passMult: 1.0 };
      const isPassOrRec = /pass|rec|comp|att|td/i.test(String(p.market || ""));
      const sitPropMult = isCountingStat ? (propSit.totalMult * (isPassOrRec ? propSit.passMult : 1.0)) : 1.0;
      const contextMult = isOut ? 1.0 : clamp(oppDefMult * paceMult * homeMult * starterMult * injMult * usageShock * blowoutMult * sitPropMult, 0.75, 1.25);

      if (hasProfile) {
        const bayes = bayesianPropShrinkage({ line, profile, sport: p.sport, market: p.market });
        const rawBayes = bayes.bayesMean * contextMult;
        const bbProjNum = Number(p.bbProjection);
        projection = Number((Number.isFinite(bbProjNum) && bbProjNum > 0 ? (0.70 * rawBayes + 0.30 * bbProjNum) : rawBayes).toFixed(2));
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
        projection = Number.isFinite(Number(p.bbProjection)) ? Number(Number(p.bbProjection).toFixed(2)) : Number((line * altShift).toFixed(2));
        sd = Math.max(0.45, Math.abs(line) * cv);
        if (Number.isFinite(Number(p.bbHitRate))) {
          hitRateOverPct = p.bbSignal === "UNDER" ? Number((100 - Number(p.bbHitRate)).toFixed(1)) : Number(p.bbHitRate);
          hitRateUnderPct = Number((100 - hitRateOverPct).toFixed(1));
        } else {
          const baseP = computePropOverUnderProb({ line, projection, sd, market: p.market, sport: p.sport }).overProb;
          hitRateOverPct = Number((baseP * 100).toFixed(1));
          hitRateUnderPct = Number(((1 - baseP) * 100).toFixed(1));
        }
      }

      const mcPlan = typeof resolveMcTrialBudget === "function" ? resolveMcTrialBudget(state.dataSettings?.mcTrials, "", {}) : null;
      const mcCount = Math.max(100, Math.min(2000, mcPlan ? mcPlan.mcTrials : (Number(state.dataSettings?.mcTrials) || DEFAULT_MC_TRIALS || 450)));
      const probRes = computePropOverUnderProb({ line, projection, sd, market: p.market, sport: p.sport, rSpecific });
      const seedKey = `${p.player}|${p.market}|${line}|${p.sport}`;
      let mcOverProb = probRes.overProb, mcmcOverProb = probRes.overProb, mcmcCi = [projection - sd, projection + sd], mcmcRhat = 1.000;
      if (hasProfile || useFullSim) {
        const mcRes = runPropMonteCarlo({ line, projection, sd, sport: p.sport, dist: probRes.dist, market: p.market || "", seedKey, trials: hasProfile ? mcCount : Math.min(200, mcCount) });
        mcOverProb = mcRes.mcOverProb;
        if (hasProfile && probRes.dist !== "POISSON_BINOMIAL") {
          const ctxRecentVals = (profile?.recentVals || []).map(v => Math.max(0, Number((v * contextMult).toFixed(2))));
          const mcmcRes = runMcmcPropPosterior({ line, bayesMean: projection, sd, dist: probRes.dist, recentVals: ctxRecentVals, sport: p.sport, seedKey });
          mcmcOverProb = mcmcRes.converged ? mcmcRes.mcmcOverProb : probRes.overProb;
          mcmcRhat = mcmcRes.rHat || 1.000;
          mcmcCi = [Number(mcmcRes.ciLow.toFixed(2)), Number(mcmcRes.ciHigh.toFixed(2))];
        }
      }

      // The calibration temperature is fitted on computePropOverUnderProb output
      // (prop-calibration.js), so calibrate that analytic probability first.
      // Applying it to the full ensemble would use a mapping never fitted.
      const calibratedAnalyticOver = calibratePropProbability(probRes.overProb, p.sport);
      const hasBbProb = p.source === "BetBetter" && Number.isFinite(Number(p.bbWinProb));
      let rawEnsembleOver = hasProfile
        ? blendLogitProbability(calibratedAnalyticOver, blendLogitProbability(mcOverProb, mcmcOverProb, 0.45), 0.50)
        : blendLogitProbability(calibratedAnalyticOver, mcOverProb, 0.35);
      if (hasBbProb) {
        const bbOverP = p.bbSignal === "UNDER" ? clampProb(1 - Number(p.bbWinProb)) : clampProb(Number(p.bbWinProb));
        rawEnsembleOver = hasProfile ? blendLogitProbability(rawEnsembleOver, bbOverP, 0.40) : bbOverP;
      }

      const hasOverOdds = p.overOdds !== null && p.overOdds !== undefined && p.overOdds !== "" && Number.isFinite(Number(p.overOdds)) && Number(p.overOdds) !== 0;
      const hasUnderOdds = p.underOdds !== null && p.underOdds !== undefined && p.underOdds !== "" && Number.isFinite(Number(p.underOdds)) && Number(p.underOdds) !== 0;
      const hasBothOdds = hasOverOdds && hasUnderOdds;
      let ownNvOver = rawEnsembleOver;
      if (hasBothOdds) {
        const [pwrOver] = noVigTwoWay(p.overOdds, p.underOdds);
        const [shinOver] = shinNoVig([p.overOdds, p.underOdds]);
        ownNvOver = 0.5 * (pwrOver + shinOver);
      }
      const sharpRef = sharpAnchorMap.get(`${canonicalPlayerKey(p.player)}|${normalizePlayerStatKey(p.market, p.sport)}|${line}`);
      const nvOver = (sharpRef && (p.sportsbook === "PrizePicks" || !hasBothOdds)) ? sharpRef.nvOver : ownNvOver;
      const blendedOver = (hasBbProb && !hasProfile && !p.hasBookOdds) ? rawEnsembleOver : blendLogitProbability(nvOver, rawEnsembleOver, state.settings.bbWeight);
      const blendedUnder = clampProb(1 - blendedOver);

      const minEvTh = Number.isFinite(Number(state.dataSettings?.minEvPct)) ? Number(state.dataSettings.minEvPct) : 1.5;
      const minProbTh = (Number.isFinite(Number(state.dataSettings?.minWinProbPct)) ? Number(state.dataSettings.minWinProbPct) : 52.5) / 100;
      const strongHitTh = Number.isFinite(Number(state.dataSettings?.strongHitRatePct)) ? Number(state.dataSettings.strongHitRatePct) : 60;

      const overOnly = String(p.allowedWagerTypes || "").toLowerCase() === "over";
      const evOverRaw = hasBothOdds ? expectedValue(blendedOver, p.overOdds) : null;
      const evUnderRaw = (!overOnly && hasBothOdds) ? expectedValue(blendedUnder, p.underOdds) : null;
      const evOver = Number.isFinite(evOverRaw) ? evOverRaw * 100 : null;
      const evUnder = Number.isFinite(evUnderRaw) ? evUnderRaw * 100 : null;

      const bestSideByEv = hasBothOdds
        ? ((overOnly || (evOver ?? -999) >= (evUnder ?? -999)) ? "OVER" : "UNDER")
        : (blendedOver >= 0.5 ? "OVER" : "UNDER");
      const bestSideProb = bestSideByEv === "OVER" ? blendedOver : blendedUnder;
      const bestSideOdds = bestSideByEv === "OVER" ? (hasOverOdds ? Number(p.overOdds) : null) : (hasUnderOdds ? Number(p.underOdds) : null);
      const bestSideEv = hasBothOdds ? (bestSideByEv === "OVER" ? evOver : evUnder) : null;
      const bestSideImp = impliedProb(bestSideOdds);
      const bestSideEdgePct = (hasBothOdds && Number.isFinite(bestSideImp)) ? (bestSideProb - bestSideImp) * 100 : null;
      const propProbOk = (hasBothOdds && Number.isFinite(bestSideEdgePct))
        ? (Number(bestSideOdds) > 0 ? (bestSideEdgePct >= 1.0) : (bestSideProb >= minProbTh || bestSideEdgePct >= 1.5))
        : false;

      let signal = "PASS";
      let sideLean = bestSideByEv;
      let chosenProb = bestSideProb;
      let bestEv = bestSideEv;
      if (hasBothOdds && Number.isFinite(bestSideEv) && bestSideEv >= minEvTh && propProbOk) {
        signal = bestSideByEv;
      }
      const effHitForRec = sideLean === "UNDER" ? hitRateUnderPct : hitRateOverPct;
      const strongHitOk = totalRecent > 0 ? (effHitForRec >= strongHitTh) : (chosenProb >= 0.62);
      const leanHitOk = totalRecent > 0 ? (effHitForRec >= 52) : true;
      let playRec = !hasBothOdds
        ? "NO PRICE"
        : (signal === "PASS"
          ? (chosenProb >= 0.525 && leanHitOk && (bestEv ?? -1) >= 0 ? `LEAN ${sideLean}` : "SKIP")
          : ((chosenProb >= 0.59 && strongHitOk && (bestEv ?? -1) >= minEvTh + 1.0) ? `STRONG ${signal}` : `PLAY ${signal}`));

      const chosenOdds = sideLean === "OVER" ? (hasOverOdds ? Number(p.overOdds) : null) : (hasUnderOdds ? Number(p.underOdds) : null);
      const breakEvenProb = hasBothOdds ? impliedProb(chosenOdds) : null;
      const injSdPenalty = isDoubtful ? 0.06 : (isQuestionable ? 0.03 : 0);
      const zProb = (projection - line) / Math.max(0.35, sd);
      const phiZ = Math.exp(-0.5 * zProb * zProb) / Math.sqrt(2 * Math.PI);
      const postSd = clamp(((mcmcCi[1] - mcmcCi[0]) / (3.29 * Math.max(0.35, sd))) * phiZ, 0.01, 0.25) + injSdPenalty;
      let { kellyPct: propKelly, tailLossEstimate } = hasBothOdds
        ? quantKellySizing(chosenProb, chosenOdds, Number.isFinite(postSd) ? postSd : 0.04, state.settings.kellyMult)
        : { kellyPct: 0, tailLossEstimate: 0 };
      if (isOut) { signal = "PASS"; playRec = "OUT / SKIP"; propKelly = 0; tailLossEstimate = 0; }
      const hasExternalProjection = p.bbProjection !== null && p.bbProjection !== undefined && p.bbProjection !== "" && Number.isFinite(Number(p.bbProjection)) && Number(p.bbProjection) > 0;
      const missingModelData = !hasProfile && !hasExternalProjection && !hasBbProb;
      if (missingModelData) { signal = "PASS"; playRec = "MISSING MODEL DATA"; propKelly = 0; tailLossEstimate = 0; }
      const injuryBadge = isOut
        ? { label: "OUT", cls: "bg-rose-500/20 text-rose-300 border border-rose-500/30", title: inj?.injuryType || "Out" }
        : (isDoubtful
          ? { label: "DOUBT", cls: "bg-amber-500/20 text-amber-300 border border-amber-500/30", title: inj?.injuryType || "Doubtful" }
          : (isQuestionable
            ? { label: "Q", cls: "bg-amber-500/15 text-amber-300 border border-amber-500/25", title: inj?.injuryType || "Questionable" }
            : null));
      const lineupBadge = lin?.role === "starter"
        ? { label: lin.status === "confirmed" ? "STARTER" : "EXP START", cls: "bg-sky-500/15 text-sky-300 border border-sky-500/25" }
        : null;
      const edgePct = (hasBothOdds && Number.isFinite(breakEvenProb)) ? Number(((chosenProb - breakEvenProb) * 100).toFixed(1)) : null;
      const confidenceLabel = p.bbConfidence || (chosenProb >= 0.62 ? "Strong" : (chosenProb >= 0.57 ? "Good" : (chosenProb >= 0.53 ? "Lean" : "Toss-Up")));
      const effectiveFairOdds = Number.isFinite(Number(p.bbFairOdds)) ? Number(p.bbFairOdds) : probToAmerican(chosenProb);
      const displayPlayRec = (missingModelData || isOut) ? playRec : (p.bbVerdict || playRec);

      const modelPct = getEmpiricalBinConfidence(chosenProb);
      const effectiveHitRate = sideLean === "UNDER" ? hitRateUnderPct : hitRateOverPct;
      const sampleLabel = totalRecent > 0
        ? `${sideLean === "UNDER" ? underHits : overHits}/${totalRecent} ${sideLean === "UNDER" ? "U" : "O"}`
        : (profile ? `n=${profile.count}` : "Market Prior");

      const pWithTeam = resolvedTeam !== p.team ? { ...p, team: resolvedTeam } : p;
      const resolvedStartTs = Number(pWithTeam.startTimestamp) > 0 ? Number(pWithTeam.startTimestamp) : resolveGameTimestampForProp(pWithTeam, scoreIdx);
      return {
        ...pWithTeam, missingModelData, actionable: !missingModelData && !isOut && signal !== "PASS", startTimestamp: resolvedStartTs || pWithTeam.startTimestamp || 0, gameDateTime: resolveGameTimeForProp(pWithTeam, scoreIdx), espnResolved: Boolean(profile?.espnResolved),
        gamesPlayed: profile?.gamesPlayed || 0, seasonAvg: profile?.curSeasonAvg ?? profile?.avg ?? projection, lastSeasonAvg: profile?.lastSeasonAvg ?? null,
        projection, sd: Number(sd.toFixed(2)), dist: probRes.dist, equation: probRes.equation,
        mcOverProb, mcmcOverProb, mcmcCi, mcmcRhat, propKelly, tailLossEstimate, breakEvenProb, edgePct, confidenceLabel,
        nvOver, rSpecific, offeredLine: line, espnCalibrated: hasProfile, playRec: displayPlayRec, fairOdds: effectiveFairOdds,
        blendedOver, blendedUnder, chosenProb, modelPct, hitRate: effectiveHitRate, sampleLabel, signal, sideLean,
        contextMeta: { oppDefMult: Number(oppDefMult.toFixed(3)), paceMult: Number(paceMult.toFixed(3)), homeMult: Number(homeMult.toFixed(3)), starterMult: Number(starterMult.toFixed(3)), injMult: Number(injMult.toFixed(3)), usageBoost: Number(usageShock.toFixed(3)), oppTeam: oppTeamName }, injuryBadge, lineupBadge, evPct: Number.isFinite(bestEv) ? Number(bestEv.toFixed(1)) : null, recentVals: profile?.recentVals || []
      };
    });
    const portInputs = evaluated.filter(p => p.signal !== "PASS" && p.propKelly > 0).map(p => ({
      id: p.id, gameId: p.gameId, sport: p.sport, market: p.market, player: p.player, team: p.team,
      prob: p.chosenProb, odds: p.sideLean === "OVER" ? p.overOdds : p.underOdds,
      ev: p.evPct / 100, posteriorSd: 0.04
    }));
    const portOut = new Map(solvePortfolioKelly(portInputs, 0.25, state.settings.kellyMult).map(b => [b.id, b.portfolioKellyPct]));
    for (const p of evaluated) {
      if (portOut.has(p.id)) p.propKelly = portOut.get(p.id);
    }
    // Cross-book line shopping deltas (same player + market + line across books)
    const bookGroups = new Map();
    for (const p of evaluated) {
      const k = `${canonicalPlayerKey(p.player)}|${String(p.market || "").toUpperCase()}|${p.line}`;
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
        const impMy = impliedProb(myOdds), impBest = impliedProb(bestOdds);
        p.lineShopDeltaCents = (bestOdds > myOdds && Number.isFinite(impMy) && Number.isFinite(impBest)) ? Math.round((impMy - impBest) * 1000) / 10 : 0;
      }
    }
    return evaluated;
  }

  function evaluateAllProps() {
    state.props = buildEvaluatedProps(state.props);
    state.betBetterProps = buildEvaluatedProps(state.betBetterProps || []);
  }
  function pickSportsbookLineForGame(g) {
    const books = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds : [];
    const sel = state.filters.sportsbook || "PRIMARY";
    if (!books.length) return { bookName: g.bookName || "ESPN BET", homeMl: g.homeMl, awayMl: g.awayMl, drawMl: g.drawMl, spread: g.homeSpread, homeSpreadOdds: g.homeSpreadOdds ?? null, awaySpreadOdds: g.awaySpreadOdds ?? null, overUnder: g.overUnder };
    if (sel === "BEST") {
      // Pick book with best combined valid ML price (fallback to first book if none have both MLs)
      const validMlBooks = books.filter(b => Number.isFinite(Number(b?.homeMl)) && Number(b.homeMl) !== 0 && Number.isFinite(Number(b?.awayMl)) && Number(b.awayMl) !== 0);
      const pool = validMlBooks.length ? validMlBooks : books;
      let best = pool[0];
      for (const b of pool) {
        const curScore = (decimalFromAmerican(b.homeMl) || 0) + (decimalFromAmerican(b.awayMl) || 0);
        const bestScore = (decimalFromAmerican(best.homeMl) || 0) + (decimalFromAmerican(best.awayMl) || 0);
        if (curScore > bestScore) best = b;
      }
      return { bookName: `${best.providerName} (Best)`, ...best };
    }
    if (sel !== "PRIMARY") {
      const match = books.find(b => String(b.providerName || "").toLowerCase() === sel.toLowerCase());
      if (match) return { bookName: match.providerName, ...match };
    }
    const primary = books.find(b => b.providerId === "58") || books[0];
    return { bookName: primary.providerName, ...primary };
  }

  let _matchupsEvalCache = { key: "", rows: [] };
  function evaluateGolfTournament(tournament, { trials = 1600 } = {}) {
    if (!tournament || !Array.isArray(tournament.players) || !tournament.players.length) {
      return { ...(tournament || {}), evaluatedPlayers: [] };
    }
    const players = tournament.players.slice(0, 160);
    const n = players.length;
    const isDone = Boolean(tournament.completed);
    const curRnd = Math.max(1, Number(tournament.currentRound) || 1);
    const remRounds = isDone ? 0 : Math.max(0.5, 4 - (curRnd - 1) * 0.85);
    const sigmaTotal = isDone ? 0.01 : Math.sqrt(remRounds) * 2.85;
    const cutRank = Math.min(n, 65);

    const baseMean = new Float64Array(n);
    const sgRound = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const pl = players[i];
      const pKey = `golf:${canonicalTeamKey(pl.name)}`;
      const elo = ratingStore.elo.get(pKey) ?? (1540 - Math.min(120, (pl.order || i + 1) * 1.4));
      const sgPerRnd = clamp((elo - 1500) / 140, -1.8, 2.2);
      sgRound[i] = sgPerRnd;
      const curPar = Number.isFinite(Number(pl.toPar)) ? Number(pl.toPar) : 0;
      baseMean[i] = curPar - sgPerRnd * remRounds;
    }

    const winHits = new Float64Array(n);
    const top5Hits = new Int32Array(n);
    const top10Hits = new Int32Array(n);
    const cutHits = new Int32Array(n);
    const sumProj = new Float64Array(n);

    if (isDone) {
      const idxOrder = Array.from({ length: n }, (_, i) => i).sort((a, b) => (players[a].toPar - players[b].toPar) || (players[a].order - players[b].order));
      for (let r = 0; r < n; r++) {
        const idx = idxOrder[r];
        if (r === 0) winHits[idx] = trials;
        if (r < 5) top5Hits[idx] = trials;
        if (r < 10) top10Hits[idx] = trials;
        if (r < cutRank) cutHits[idx] = trials;
        sumProj[idx] = (Number(players[idx].toPar) || 0) * trials;
      }
    } else {
      const rng = mulberry32(seededHash(`golf|${tournament.id}|${curRnd}|${n}`));
      const simScores = new Float64Array(n);
      const prevZ = new Float64Array(n);
      const orderArr = Array.from({ length: n }, (_, i) => i);
      for (let tr = 0; tr < trials; tr++) {
        const anti = (tr % 2 === 1);
        for (let i = 0; i < n; i++) {
          if (!anti) prevZ[i] = sampleStandardNormal(rng);
          const z = anti ? -prevZ[i] : prevZ[i];
          const sc = baseMean[i] + z * sigmaTotal;
          simScores[i] = sc;
          sumProj[i] += sc;
        }
        orderArr.sort((a, b) => simScores[a] - simScores[b]);
        winHits[orderArr[0]] += 1;
        for (let r = 0; r < n; r++) {
          const idx = orderArr[r];
          if (r < 5) top5Hits[idx]++;
          if (r < 10) top10Hits[idx]++;
          if (r < cutRank) cutHits[idx]++;
        }
      }
    }

    const evaluatedPlayers = players.map((pl, i) => {
      const winProb = clampProb(winHits[i] / trials);
      const top5Prob = clampProb(top5Hits[i] / trials);
      const top10Prob = clampProb(top10Hits[i] / trials);
      const makeCutProb = curRnd >= 3 && !/CUT|WD|DQ/i.test(String(pl.pos || pl.statusText || "")) ? 0.995 : clampProb(cutHits[i] / trials);
      const projToPar = Number((sumProj[i] / trials).toFixed(1));
      return {
        ...pl,
        winProbPct: Number((winProb * 100).toFixed(1)),
        top5ProbPct: Number((top5Prob * 100).toFixed(1)),
        top10ProbPct: Number((top10Prob * 100).toFixed(1)),
        makeCutProbPct: Number((makeCutProb * 100).toFixed(1)),
        projToPar,
        projToParDisplay: projToPar === 0 ? "E" : (projToPar > 0 ? `+${projToPar}` : `${projToPar}`),
        projSgRound: Number(sgRound[i].toFixed(2)),
        fairWinOdds: probToAmerican(winProb)
      };
    }).sort((a, b) => (b.winProbPct - a.winProbPct) || (a.projToPar - b.projToPar));

    return { ...tournament, evaluatedPlayers };
  }

  function evaluateAllMatchups(gamesList = state.scores) {
    const isDefaultList = gamesList === state.scores;
    const cal = ratingStore.calibration.probCal || {};
    const cacheKey = isDefaultList ? `${getEngineVersion()}|${state.scores.length}|${(state.standings||[]).length}|${state.lastUpdated}|${state.settings.bbWeight}|${state.settings.kellyMult}|${state.filters.sportsbook}|${state.dataSettings?.mcTrials ?? DEFAULT_MC_TRIALS ?? 450}|${state.dataSettings.minEvPct}|${state.dataSettings.minWinProbPct}|${cal.temp}|${cal.bias}|${cal.sampleCount}|${(state.betBetterPredictions||[]).length}|${(state.betBetterRankings||[]).length}|${_cacheContentSignature()}` : "";
    if (isDefaultList && _matchupsEvalCache.key === cacheKey && _matchupsEvalCache.rows.length) {
      return _matchupsEvalCache.rows;
    }
    const evaluated = (gamesList || []).filter(g => g && !isGameConcluded(g)).map(g => {
      const validName = n => Boolean(n && !/^(TBD|TBA|Unknown|Team\s*\d*)$/i.test(String(n).trim()));
      const missingModelData = !validName(g.homeFull || g.home) || !validName(g.awayFull || g.away) || canonicalTeamKey(g.homeFull || g.home) === canonicalTeamKey(g.awayFull || g.away);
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
      let sharpBaseProbHome = nvHome;
      if (Array.isArray(g.allOdds) && g.allOdds.length > 1) {
        let wSum = 0, logitSum = 0;
        for (const bk of g.allOdds) {
          const bH = Number(bk?.homeMl), bA = Number(bk?.awayMl);
          if (!Number.isFinite(bH) || !Number.isFinite(bA) || bH === 0 || bA === 0) continue;
          const rank = SHARP_BOOK_RANK[String(bk.providerName || "").toLowerCase()] || 10;
          const w = 1 / Math.max(1, rank);
          const [, pwrH] = noVigTwoWay(bA, bH);
          const [, shnH] = shinNoVig([bA, bH]);
          const pCons = clampProb(0.5 * (pwrH + shnH));
          const pConsShare = g.sport === "soccer" && soccer3Way ? toPointsShare(pCons, soccer3Way.pD3) : pCons;
          wSum += w;
          logitSum += w * safeLogit(pConsShare);
        }
        if (wSum > 0) sharpBaseProbHome = clampProb(sigmoid(logitSum / wSum));
      }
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
      const [nvSpAway, nvSpHome] = noVigTwoWay(aSpOdds, hSpOdds);
      const hasSpreadLine = Number.isFinite(hSpOdds) && hSpOdds !== 0 && Number.isFinite(aSpOdds) && aSpOdds !== 0 && effHomeSpread !== null && effHomeSpread !== undefined && effHomeSpread !== "" && Number.isFinite(Number(effHomeSpread));
      const analyticSpHomeCov = hasSpreadLine ? (spreadCoverProb(Number(effHomeSpread), g.sport, sim.expectedMargin, sim.mktTotal) ?? 0.5) : 0.5;
      const rawSpHomeCov = (hasSpreadLine && Number.isFinite(sim.mcGameSim?.mcSpreadCoverHome))
        ? clampProb(0.65 * analyticSpHomeCov + 0.35 * sim.mcGameSim.mcSpreadCoverHome)
        : analyticSpHomeCov;
      const spHomeCov = hasSpreadLine ? blendLogitProbability(nvSpHome, rawSpHomeCov, state.settings.bbWeight) : 0.5;
      const spAwayCov = hasSpreadLine ? clampProb(1 - spHomeCov) : 0.5;
      const spHomeEv = hasSpreadLine ? expectedValue(spHomeCov, hSpOdds) * 100 : -99;
      const spAwayEv = hasSpreadLine ? expectedValue(spAwayCov, aSpOdds) * 100 : -99;
      const spRecHome = spHomeEv >= spAwayEv;
      const spRecTeam = spRecHome ? g.home : g.away, spRecLine = hasSpreadLine ? (spRecHome ? Number(effHomeSpread) : -Number(effHomeSpread)) : null;
      const spRecOdds = spRecHome ? hSpOdds : aSpOdds, spRecNoVig = spRecHome ? nvSpHome : nvSpAway;
      const spRecProb = spRecHome ? spHomeCov : spAwayCov;
      const spEv = hasSpreadLine ? Math.max(spHomeEv, spAwayEv) : -99;

      // Team Over/Under Recommendations (score-correlation adjusted + integer push exclusion)
      const scoreRho = /^(basketball|football)$/.test(g.sport) ? 0.15 : 0.05;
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

      const mlKelly = (hasMlLine && Number.isFinite(Number(mlRecOdds))) ? quantKellySizing(mlRecProb, mlRecOdds, 0.035, state.settings.kellyMult).kellyPct : 0;
      const bestIsSpread = hasSpreadLine && (!hasMlLine || spEv > mlEv);
      const bestEdgePct = bestIsSpread ? (spRecProb - spRecNoVig) * 100 : (hasMlLine ? (mlRecProb - mlNoVig) * 100 : -99);
      const bestEv = hasSpreadLine ? (hasMlLine ? Math.max(mlEv, spEv) : spEv) : (hasMlLine ? mlEv : -99);
      const bestKelly = bestIsSpread
        ? quantKellySizing(spRecProb, spRecOdds, 0.035, state.settings.kellyMult).kellyPct
        : (hasMlLine ? quantKellySizing(mlRecProb, mlRecOdds, 0.035, state.settings.kellyMult).kellyPct : 0);

      const mlOverroundPct = hasMlLine ? Number(((impliedProb(effAwayMl) + impliedProb(effHomeMl) + (soccer3Way ? impliedProb(drawMlVal) : 0) - 1) * 100).toFixed(1)) : 0;
      const highVigWarning = hasMlLine && mlOverroundPct > 12;
      if (g.id && Number.isFinite(Number(effHomeMl)) && Number.isFinite(Number(effAwayMl))) {
        if (!state.pregameSnapshots) state.pregameSnapshots = {};
        const snap = state.pregameSnapshots[g.id];
        if (!snap) {
          state.pregameSnapshots[g.id] = {
            openHomeMl: effHomeMl, openAwayMl: effAwayMl, openSpread: effHomeSpread,
            closeHomeMl: effHomeMl, closeAwayMl: effAwayMl, closeSpread: effHomeSpread,
            modelProbHome: mlHomeProb, capturedAt: Date.now()
          };
        } else if (!g.completed && (!g.statusState || g.statusState === "pre")) {
          snap.closeHomeMl = effHomeMl; snap.closeAwayMl = effAwayMl; snap.closeSpread = effHomeSpread;
          snap.modelProbHome = mlHomeProb;
        }
      }
      return {
        ...g, missingModelData, actionable: !missingModelData && (hasMlLine || hasSpreadLine), dataValidityLabel: missingModelData ? "MISSING MATCHUP DATA" : "MODEL ESTIMATE", hasMlLine, hasSpreadLine, hasGameOu, totalIsEstimate: !hasGameOu, bookName: line.bookName, mlOverroundPct, highVigWarning, gameDateTime: fmtGameDateTime(g.startTimestamp, g.date, g.status),
        sim, nvHome, nvAway, effNvHome, effNvAway, mlHomeProb, mlAwayProb, effHomeMl, effAwayMl, drawMlVal, mlRecTeam, mlRecOdds, mlRecProb, mlNoVig, mlEv, mlEdgePct, mlSignal, mlIsUnderdog, mlDrawProb, effNvDraw,
        effHomeSpread, hSpOdds, aSpOdds, spHomeCov, spAwayCov, spRecTeam, spRecLine, spRecOdds, spRecProb, spEv,
        impliedHomeTot, impliedAwayTot, homeOuSide, awayOuSide, homeOuProb, awayOuProb, projGameTotal, gameOverProb, gameUnderProb, gameOuSide, gameOuProb,
        bestEdgePct, bestEv, singleKelly: bestKelly, bestKelly, mlKelly, mlRecSide
      };
    });
    for (const m of evaluated) {
      if (m.missingModelData) { m.mlSignal="PASS"; m.mlEv=m.spEv=m.bestEv=m.bestEdgePct=-99; m.bestKelly=m.singleKelly=0; m.actionable=false; }
      m.teamTotalSource="DERIVED_ESTIMATE_NOT_PRICED_MARKET";
    }
    const mktPortInputs = evaluated.filter(m => m.bestEv > 0 && m.bestKelly > 0).map(m => {
      const bestIsSpread = m.spRecLine !== null && m.spEv > m.mlEv;
      return {
        id: m.id, gameId: m.id, sport: m.sport, market: bestIsSpread ? "SPREAD" : "ML",
        team: bestIsSpread ? m.spRecTeam : m.mlRecTeam,
        prob: bestIsSpread ? m.spRecProb : m.mlRecProb,
        odds: bestIsSpread ? m.spRecOdds : m.mlRecOdds,
        ev: m.bestEv / 100, posteriorSd: 0.035
      };
    });
    const mktPortOut = new Map(solvePortfolioKelly(mktPortInputs, 0.25, state.settings.kellyMult).map(b => [b.id, b.portfolioKellyPct]));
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
