/* ═══════════════════════════════════════════════════════════════════════
 * engine-simulation.js — Game Monte Carlo & Ensemble Simulation (UMD)
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. Shares the engine LruMap cache and cache stats via ctx.
 * - Reads the live engine version via ctx.getEngineVersion() for cache keys.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EngineSimulation = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createSimulation(ctx) {
  const {
    DEFAULT_MC_TRIALS,
    resolveMcTrialBudget,
    SPORT_MODELS,
    _SIM,
    _cacheContentSignature,
    _cacheStats,
    blendLogitProbability,
    calibrateProbability,
    canonicalTeamKey,
    clamp,
    clampProb,
    teamNamesMatch,
    normalizeInjuryStatus,
    computeRosterScratchEloDelta,
    findLastRestHours,
    fitDixonColesForSport,
    getCalibratedMarginSigma,
    getEloState,
    getEmpiricalBinConfidence,
    getEmpiricalWeights,
    getEngineVersion,
    getGlicko2State,
    getLeagueScoringBaseline,
    getOuterBlendWeights,
    getPropSignalForMatchup,
    getSpforgeTeamAggAdjustment,
    getSportHfa,
    getTeamEfficiencyAdj,
    getTeamFeature,
    matchupSimCache,
    negBinPMF,
    normalCDF,
    normalizeTeamKey,
    parseRecordWinPct,
    poissonPMF,
    predictLightGBM,
    predictXGBoost,
    probit,
    ratingStore,
    safeLogit,
    sigmoid,
    state,
    toPointsShare
  } = ctx;
  function tennisPointToGameProb(p) { return _SIM.tennisPointToGameProb(p); }
  function tennisTiebreakProb(p) { return _SIM.tennisTiebreakProb(p); }
  function tennisGameToSetProb(pG, pTb) { return _SIM.tennisGameToSetProb(pG, pTb); }
  function tennisMatchProbFromPoint(pPoint, bestOf5 = false) { return _SIM.tennisMatchProbFromPoint(pPoint, bestOf5); }
  function tennisPointProbFromMatch(targetProb, bestOf5 = false) { return _SIM.tennisPointProbFromMatch(targetProb, bestOf5); }
  function log5WinProb(pA, pB) { return _SIM.log5WinProb(pA, pB); }
  function simulateFootballSim(opts) { return _SIM.simulateFootballSim(opts, { fitDixonColesForSport, normalizeTeamKey }); }
  function simulateFbSimCore(opts) { return _SIM.simulateFbSimCore(opts); }
  function simulateBasketSim(opts) { return _SIM.simulateBasketSim(opts, { getLeagueScoringBaseline }); }
  function simulateZenGM(opts) { return _SIM.simulateZenGM(opts, { SPORT_MODELS }); }
  function runGameMonteCarloSimulator(opts) { return _SIM.runGameMonteCarloSimulator(opts, { getLeagueScoringBaseline, fitDixonColesForSport, normalizeTeamKey, SPORT_MODELS }); }

  function computeSituationalModifiers(gameObj, sportCat = "other") {
    const sp = String(sportCat || gameObj?.sport || "other").toLowerCase();
    const w = gameObj?.weather || {};
    let totalMult = 1.0, passMult = 1.0, marginAdj = 0, logitAdj = 0;
    const flags = [];
    if (!w.isIndoor) {
      if (Number.isFinite(Number(w.windMph)) && Number(w.windMph) >= 10) {
        const wind = Number(w.windMph);
        if (sp === "football" && wind >= 12) {
          passMult *= clamp(1 - (wind - 10) * 0.008, 0.84, 1.0);
          totalMult *= clamp(1 - (wind - 12) * 0.004, 0.90, 1.0);
          flags.push(`Wind ${wind}mph`);
        } else if (sp === "baseball") {
          totalMult *= wind >= 15 ? 0.965 : 0.985;
          flags.push(`Wind ${wind}mph`);
        } else if (sp === "soccer" && wind >= 18) {
          totalMult *= 0.96;
          flags.push(`Wind ${wind}mph`);
        }
      }
      if (Number.isFinite(Number(w.tempF)) && Number(w.tempF) <= 35 && /^(football|baseball|soccer)$/.test(sp)) {
        const tf = Number(w.tempF);
        totalMult *= tf <= 20 ? 0.94 : 0.97;
        if (sp === "football") passMult *= 0.96;
        flags.push(`Cold ${tf}F`);
      }
      if (w.precip && /^(football|baseball|soccer)$/.test(sp)) {
        totalMult *= 0.955;
        if (sp === "football") passMult *= 0.93;
        flags.push("Precip");
      }
    }
    if (w.isHighAltitude) {
      if (sp === "baseball") {
        totalMult *= 1.12;
        flags.push("Altitude +12%");
      } else if (sp === "basketball" || sp === "football") {
        totalMult *= 1.02;
        marginAdj += 0.6;
        flags.push("Altitude");
      }
    }
    // Key starter shock (QB in football, Starting Pitcher in baseball, Starting Goalie in hockey)
    const hKey = canonicalTeamKey(gameObj?.homeFull || gameObj?.home || "");
    const aKey = canonicalTeamKey(gameObj?.awayFull || gameObj?.away || "");
    if (ratingStore.injuries.size > 0 && (hKey || aKey)) {
      let hShock = 0, aShock = 0;
      for (const [pk, inj] of ratingStore.injuries.entries()) {
        const sc = String(inj?.statusCode || inj?.status || "").toLowerCase();
        const norm = typeof normalizeInjuryStatus === "function" ? normalizeInjuryStatus(inj?.statusCode || inj?.status || "") : null;
        const tier = norm ? norm.tier : (/^(out|out_first_half|injured_list|suspended)$/.test(sc) ? "OUT" : (sc === "doubtful" ? "DOUBTFUL" : "NONE"));
        if (tier !== "OUT" && tier !== "DOUBTFUL") continue;
        const injTeamName = inj.team || "";
        const matchesHome = typeof teamNamesMatch === "function"
          ? teamNamesMatch(injTeamName, gameObj?.homeFull || gameObj?.home || "")
          : (canonicalTeamKey(injTeamName) && canonicalTeamKey(injTeamName) === hKey);
        const matchesAway = typeof teamNamesMatch === "function"
          ? teamNamesMatch(injTeamName, gameObj?.awayFull || gameObj?.away || "")
          : (canonicalTeamKey(injTeamName) && canonicalTeamKey(injTeamName) === aKey);
        if (!matchesHome && !matchesAway) continue;
        const tk = matchesHome ? hKey : aKey;
        const pos = String(inj.position || ratingStore.playerStats.get(pk)?.position || "").toUpperCase();
        const wSc = tier === "DOUBTFUL" ? 0.5 : 1.0;
        let shock = 0;
        if (sp === "football" && pos === "QB") shock = 0.22 * wSc;
        else if (sp === "baseball" && /^(P|SP)$/.test(pos)) shock = 0.10 * wSc;
        else if (sp === "hockey" && pos === "G") shock = 0.12 * wSc;
        if (shock > 0) {
          if (tk === hKey) { hShock += shock; flags.push(`Home ${pos} ${sc.toUpperCase()}`); }
          else { aShock += shock; flags.push(`Away ${pos} ${sc.toUpperCase()}`); }
        }
      }
      logitAdj += clamp(aShock - hShock, -0.35, 0.35);
    }
    const sc = ratingStore.situationalScales || { weather: 1.0, altitude: 1.0, qbInjury: 1.0 };
    const wScale = clamp(Number(sc.weather ?? 1.0), 0.5, 1.5);
    const aScale = clamp(Number(sc.altitude ?? 1.0), 0.5, 1.5);
    const qScale = clamp(Number(sc.qbInjury ?? 1.0), 0.5, 1.5);
    if (w.isHighAltitude) {
      totalMult = 1 + (totalMult - 1) * aScale;
      marginAdj *= aScale;
    } else if (flags.some(f => /Wind|Cold|Precip/i.test(f))) {
      totalMult = 1 + (totalMult - 1) * wScale;
      passMult = 1 + (passMult - 1) * wScale;
    }
    logitAdj *= qScale;
    return {
      totalMult: Number(clamp(totalMult, 0.82, 1.18).toFixed(4)),
      passMult: Number(clamp(passMult, 0.80, 1.05).toFixed(4)),
      marginAdj: Number(marginAdj.toFixed(2)),
      logitAdj: Number(logitAdj.toFixed(4)),
      flags
    };
  }

  function runEnsembleSimulationForMatchup({ awayName, homeName, sportCat, leagueCode, baseProbHome, spreadNum, gameObj, baseProbIsWinProb = false }) {
    const base = getLeagueScoringBaseline(sportCat, leagueCode);
    const trialPlan = typeof resolveMcTrialBudget === "function"
      ? resolveMcTrialBudget(state.dataSettings?.mcTrials, sportCat, SPORT_MODELS)
      : { simTrials: clamp(Math.round(Number(state.dataSettings?.mcTrials)) || Number(DEFAULT_MC_TRIALS) || 450, 120, 1500), mcTrials: clamp(Math.round(Number(state.dataSettings?.mcTrials)) || Number(DEFAULT_MC_TRIALS) || 450, 150, 2000) };
    const simTrials = trialPlan.simTrials;
    const mcTrials = trialPlan.mcTrials;
    const recA = parseRecordWinPct(gameObj?.awayRecord), recH = parseRecordWinPct(gameObj?.homeRecord);
    const parsedSpreadNum = (spreadNum === null || spreadNum === undefined || spreadNum === "") ? NaN : Number(spreadNum);
    const parsedBaseProb = (baseProbHome === null || baseProbHome === undefined || baseProbHome === "") ? NaN : Number(baseProbHome);
    const effBaseProbHome = Number.isFinite(parsedBaseProb) ? clampProb(parsedBaseProb) : 0.53;
    const aNorm = normalizeTeamKey(awayName), hNorm = normalizeTeamKey(homeName);
    const aKey = `${sportCat}:${aNorm}`, hKey = `${sportCat}:${hNorm}`;
    const wKey = gameObj?.weather ? `${gameObj.weather.tempF ?? ""}_${gameObj.weather.windMph ?? ""}_${gameObj.weather.precip ? 1 : 0}_${gameObj.weather.isIndoor ? 1 : 0}_${gameObj.weather.isHighAltitude ? 1 : 0}` : "";
    const isNeutral = Boolean(gameObj?.neutralSite);
    const rosterScratch = typeof computeRosterScratchEloDelta === "function"
      ? computeRosterScratchEloDelta(sportCat, awayName, homeName)
      : { eloDeltaHome: 0, spreadDeltaHome: 0, awayScratches: 0, homeScratches: 0 };
    const simCacheKey = `${getEngineVersion()}|${sportCat}|${leagueCode || ""}|${aNorm}|${hNorm}|${isNeutral ? 1 : 0}|${Number.isFinite(parsedBaseProb) ? parsedBaseProb.toFixed(4) : "na"}|${baseProbIsWinProb ? "wp" : "ps"}|${Number.isFinite(parsedSpreadNum) ? parsedSpreadNum : "na"}|${gameObj?.overUnder ?? "na"}|${gameObj?.awayRecord || ""}|${gameObj?.homeRecord || ""}|${wKey}|${_cacheContentSignature()}|${(state.betBetterPredictions || []).length}|${simTrials}:${mcTrials}|${gameObj?.id || ""}|${Number(rosterScratch.eloDeltaHome) || 0}`;
    if (matchupSimCache.has(simCacheKey)) {
      _cacheStats.hits++;
      return matchupSimCache.get(simCacheKey);
    }
    _cacheStats.misses++;
    const stA = ratingStore.standingsMap.get(`${sportCat}|${canonicalTeamKey(awayName)}`);
    const stH = ratingStore.standingsMap.get(`${sportCat}|${canonicalTeamKey(homeName)}`);
    const histA = state.teamHistory?.[`${sportCat}:${canonicalTeamKey(awayName)}`];
    const histH = state.teamHistory?.[`${sportCat}:${canonicalTeamKey(homeName)}`];
    const wpA = stA?.games >= 4 ? stA.winPct : (recA?.winPct ?? histA?.winPct);
    const wpH = stH?.games >= 4 ? stH.winPct : (recH?.winPct ?? histH?.winPct);
    const rawEloA = getEloState(aKey), rawEloH = getEloState(hKey);
    const eloA = (rawEloA === 1500 && Number.isFinite(wpA)) ? (1500 + (wpA - 0.5) * 340) : rawEloA;
    const eloH = (rawEloH === 1500 && Number.isFinite(wpH)) ? (1500 + (wpH - 0.5) * 340) : rawEloH;
    const g2A = getGlicko2State(aKey), g2H = getGlicko2State(hKey);
    const g2rA = (g2A.r === 1500 && Number.isFinite(wpA)) ? (1500 + (wpA - 0.5) * 310) : g2A.r;
    const g2rH = (g2H.r === 1500 && Number.isFinite(wpH)) ? (1500 + (wpH - 0.5) * 310) : g2H.r;

    const rawFeatA = getTeamFeature(sportCat, awayName, leagueCode), rawFeatH = getTeamFeature(sportCat, homeName, leagueCode);
    const featA = rawFeatA.games > 0 ? rawFeatA : { atk: recA ? 1 + 0.16 * (recA.winPct - 0.5) : 1, def: recA ? 1 - 0.16 * (recA.winPct - 0.5) : 1, pyth: recA ? recA.winPct : 0.5 };
    const featH = rawFeatH.games > 0 ? rawFeatH : { atk: recH ? 1 + 0.16 * (recH.winPct - 0.5) : 1, def: recH ? 1 - 0.16 * (recH.winPct - 0.5) : 1, pyth: recH ? recH.winPct : 0.5 };

    const hfaElo = isNeutral ? 0 : getSportHfa(sportCat);
    const restH = findLastRestHours(homeName, gameObj?.startTimestamp, state.scores);
    const restA = findLastRestHours(awayName, gameObj?.startTimestamp, state.scores);
    const restAdj = (/^(basketball|hockey|football|baseball|soccer)$/.test(sportCat))
      ? ((restH <= 30 ? -24 : restH >= 72 ? 8 : 0) - (restA <= 30 ? -24 : restA >= 72 ? 8 : 0))
      : 0;
    const splitH = !isNeutral ? (stH?.homeWinPct ?? parseRecordWinPct(gameObj?.homeSplitRecord)?.winPct) : null;
    const splitA = !isNeutral ? (stA?.awayWinPct ?? parseRecordWinPct(gameObj?.awaySplitRecord)?.winPct) : null;
    const splitAdj = (Number.isFinite(splitH) && Number.isFinite(splitA)) ? clamp((splitH - splitA) * 38, -22, 22) : 0;
    const l10Adj = (Number.isFinite(stH?.lastTenWinPct) && Number.isFinite(stA?.lastTenWinPct)) ? clamp((stH.lastTenWinPct - stA.lastTenWinPct) * 32, -18, 18) : 0;
    const streakAdj = clamp(((stH?.streakNum || 0) - (stA?.streakNum || 0)) * 2.2, -12, 12);
    const effAdj = getTeamEfficiencyAdj(sportCat, homeName, awayName);
    const eloProbHome = clampProb(1 / (1 + Math.pow(10, -((eloH + hfaElo + restAdj + splitAdj + l10Adj + streakAdj + effAdj.eloAdj + (Number(rosterScratch.eloDeltaHome) || 0)) - eloA) / 400)));
    const SCALE = 173.7178, phiA = g2A.rd / SCALE, phiH = g2H.rd / SCALE;
    const gPhi = 1 / Math.sqrt(1 + (3 * (phiA * phiA + phiH * phiH)) / (Math.PI * Math.PI));
    const glickoHomeAdj = isNeutral ? 0 : 0.14;
    const glickoProbHome = clampProb(1 / (1 + Math.exp(-gPhi * (((g2rH - g2rA) / SCALE) + glickoHomeAdj + effAdj.logitAdj * 0.5))));
    const pH = clampProb(featH.pyth), pA = clampProb(featA.pyth);
    const pythProbHome = clampProb((pH - pH * pA) / Math.max(1e-6, pH + pA - 2 * pH * pA));
    const injNetH = (ratingStore.teamInjuries.get(hKey)?.outCount || 0) + 0.5 * (ratingStore.teamInjuries.get(hKey)?.doubtfulCount || 0);
    const injNetA = (ratingStore.teamInjuries.get(aKey)?.outCount || 0) + 0.5 * (ratingStore.teamInjuries.get(aKey)?.doubtfulCount || 0);
    const treeFeats = [(eloH - eloA) / 400, (g2rH - g2rA) / 400, (g2A.rd - g2H.rd) / 200, featH.atk - featA.atk, pH - pA, featA.def - featH.def, clamp((restH - restA) / 72, -1, 1)];
    const lgbProbHome = blendLogitProbability(predictLightGBM(treeFeats), predictXGBoost(treeFeats), 0.5);

    const spforgeAdj = getSpforgeTeamAggAdjustment(sportCat, awayName, homeName);
    const spforgeLogitAdj = clamp(spforgeAdj / Math.max(1.2, base.marginScale * 1.8), -0.28, 0.28);
    const srsLg = String(leagueCode || "").toUpperCase();
    const srsH = (ratingStore.betBetterSrs?.get(`${sportCat}:${srsLg}:${hNorm}`) ?? ratingStore.betBetterSrs?.get(`${sportCat}:${hNorm}`))?.rating;
    const srsA = (ratingStore.betBetterSrs?.get(`${sportCat}:${srsLg}:${aNorm}`) ?? ratingStore.betBetterSrs?.get(`${sportCat}:${aNorm}`))?.rating;
    const srsLogitAdj = (Number.isFinite(srsH) && Number.isFinite(srsA)) ? clamp((srsH - srsA) / Math.max(1.5, base.marginScale * 3.5), -0.35, 0.35) : 0;
    const lgUpper = String(leagueCode || "").toUpperCase();
    const staticSigma = (sportCat === "basketball" && /WNBA|EURO|ACB|BBL|NBL/.test(lgUpper)) ? 9.6
      : (sportCat === "basketball" && /NCAAB|NCAAM|NCAAW|MBB|WBB|COLLEGE/.test(lgUpper)) ? 10.2
      : (sportCat === "football" && /NCAAF|CFB|COLLEGE/.test(lgUpper)) ? 14.2
      : ((SPORT_MODELS[sportCat] || SPORT_MODELS.other).baseSigma || 6.0);
    const baseSigma = getCalibratedMarginSigma(sportCat, staticSigma);
    const spreadMargin = Number.isFinite(parsedSpreadNum) ? -parsedSpreadNum : probit(effBaseProbHome) * baseSigma;
    const rawOu = Number(gameObj?.overUnder);
    const isRoundOrGamesOu = (sportCat === "mma" && rawOu <= 8) || (sportCat === "boxing" && rawOu <= 15) || (sportCat === "tennis" && rawOu > 5.5) || (sportCat === "golf") || (sportCat === "soccer" && (rawOu > 5.5 || rawOu < 1.2));
    const hasLivePointTotal = Number.isFinite(rawOu) && rawOu > 0 && !isRoundOrGamesOu;
    const mktTotal = hasLivePointTotal ? rawOu : base.avg * 2;
    const envTotal = base.avg * (featH.atk * featA.def + featA.atk * featH.def);
    const sitMod = computeSituationalModifiers({
      ...(gameObj || {}),
      home: gameObj?.home || homeName, away: gameObj?.away || awayName,
      homeFull: gameObj?.homeFull || homeName, awayFull: gameObj?.awayFull || awayName,
      sport: gameObj?.sport || sportCat
    }, sportCat);
    let projTotal = /^(basketball|football|baseball|hockey|soccer)$/.test(sportCat)
      ? (hasLivePointTotal ? (0.76 * mktTotal + 0.24 * envTotal * sitMod.totalMult) : (0.55 * mktTotal + 0.45 * envTotal) * sitMod.totalMult)
      : mktTotal;
    if (sportCat === "soccer") projTotal = clamp(projTotal, 1.4, 4.4);

    const propSig = getPropSignalForMatchup(awayName, homeName);
    const propMarginAdj = (propSig.sigH - propSig.sigA) * base.avg * 0.12;
    const injH = ratingStore.teamInjuries.get(hKey) || { outCount: 0, doubtfulCount: 0 };
    const injA = ratingStore.teamInjuries.get(aKey) || { outCount: 0, doubtfulCount: 0 };
    const outWeightH = injH.outCount + 0.5 * injH.doubtfulCount;
    const outWeightA = injA.outCount + 0.5 * injA.doubtfulCount;
    const injMarginAdj = clamp((outWeightA - outWeightH) * base.avg * 0.04, -0.5 * base.marginScale, 0.5 * base.marginScale);
    const envHomeAdv = isNeutral ? 0 : base.homeAdv * 0.65;
    const envMargin = ((featH.atk - featA.atk) * base.avg * 0.55) + envHomeAdv + (glickoProbHome - 0.5) * base.marginScale + spforgeAdj + propMarginAdj + injMarginAdj + sitMod.marginAdj;
    const expectedMargin = Number((Number.isFinite(parsedSpreadNum) ? (0.62 * spreadMargin + 0.38 * envMargin) : envMargin).toFixed(2));

    const preHome = Math.max(base.minTeam, (projTotal + expectedMargin) * 0.5);
    const preAway = Math.max(base.minTeam, (projTotal - expectedMargin) * 0.5);

    let sportModelProbHome, dcLamH = null, dcLamA = null, mcRho = null, dcOverProb = null, dcUnderProb = null, dcDrawProb = null, soccerModels = null, effSimMargin = expectedMargin;
    if (sportCat === "tennis") {
      // Markov Chain: Points -> Games -> Sets -> Match (alanakil/tennis_as_a_markov_chain)
      // Invert the chain so a 60% match-level input stays 60%, not ~70%. The old
      // fixed 0.14 point-probability compression amplified every favorite.
      const bestOf5Tennis = Number(gameObj?.bestOf) === 5;
      const targetMatchLogit = 0.55 * safeLogit(effBaseProbHome) + 0.45 * safeLogit(glickoProbHome) + spforgeLogitAdj * 0.18;
      const targetMatchProb = clampProb(sigmoid(targetMatchLogit));
      const leagueTxt = String(gameObj?.league || leagueCode || "");
      const finalSetSuperTb = !/wimbledon|roland garros|french open|australian open|us open|grand slam/i.test(leagueTxt);
      const tennisChain = (p) => (typeof _SIM.tennisTwoServerMatchProb === "function"
        ? _SIM.tennisTwoServerMatchProb(p, bestOf5Tennis, finalSetSuperTb)
        : tennisMatchProbFromPoint(p, bestOf5Tennis));
      let tLo = 0.001, tHi = 0.999;
      for (let ti = 0; ti < 64; ti++) {
        const mid = 0.5 * (tLo + tHi);
        if (tennisChain(mid) < targetMatchProb) tLo = mid; else tHi = mid;
      }
      const pPointH = 0.5 * (tLo + tHi);
      sportModelProbHome = tennisChain(pPointH);
    } else if (sportCat === "racing") {
      // Plackett-Luce pairwise logistic strength (RoPillay / Yamauchi)
      const thH = (eloH - 1500) / 173.7178, thA = (eloA - 1500) / 173.7178;
      sportModelProbHome = blendLogitProbability(effBaseProbHome, sigmoid((thH - thA) + spforgeLogitAdj), 0.50);
    } else if (sportCat === "esports") {
      // Bradley-Terry map win prob -> Bo3 / Bo5 series (Downey112/mpl-my-s18-ml-predictor)
      const pMapH = clampProb(sigmoid(0.55 * safeLogit(effBaseProbHome) + 0.45 * safeLogit(glickoProbHome) + spforgeLogitAdj) * 0.85 + 0.075);
      const isBo5 = Number(gameObj?.bestOf) === 5;
      sportModelProbHome = Number(gameObj?.bestOf) === 1 ? pMapH : isBo5
        ? clampProb(Math.pow(pMapH, 3) * (1 + 3 * (1 - pMapH) + 6 * Math.pow(1 - pMapH, 2)))
        : clampProb(pMapH * pMapH * (3 - 2 * pMapH));
    } else if (sportCat === "mma" || sportCat === "boxing") {
      // Symmetric logit differential (tobioj/UFC-MMA-Predictor)
      sportModelProbHome = clampProb(sigmoid(0.55 * safeLogit(effBaseProbHome) + 0.45 * safeLogit(glickoProbHome) + spforgeLogitAdj));
    } else if (sportCat === "golf") {
      // Strokes-Gained normal round differential (abodesy14/stRokes_gained)
      const sgDiff = (safeLogit(effBaseProbHome) * 0.9 + safeLogit(glickoProbHome) * 1.1 + spforgeAdj * 0.65);
      sportModelProbHome = clampProb(normalCDF(sgDiff, 0, 2.75));
    } else if (sportCat === "soccer" || sportCat === "hockey" || sportCat === "baseball") {
      const dcFit = (sportCat === "soccer" || sportCat === "hockey") ? (ratingStore.dcParams?.[sportCat] || fitDixonColesForSport(sportCat, state.scores)) : null;
      let lamH = preHome, lamA = preAway;
      if (dcFit && dcFit.atkMap.has(hNorm) && dcFit.atkMap.has(aNorm)) {
        const dcMu0 = Number.isFinite(dcFit.mu0) ? dcFit.mu0 : Math.log(base.avg);
        const maxLam = sportCat === "soccer" ? 4.2 : 6.5;
        const rawDcH = clamp(Math.exp(dcMu0 + dcFit.atkMap.get(hNorm) + dcFit.defMap.get(aNorm) + (isNeutral ? 0 : dcFit.homeAdv)), base.minTeam, maxLam);
        const rawDcA = clamp(Math.exp(dcMu0 + dcFit.atkMap.get(aNorm) + dcFit.defMap.get(hNorm)), base.minTeam, maxLam);
        lamH = clamp(0.55 * rawDcH + 0.45 * preHome, base.minTeam, maxLam);
        lamA = clamp(0.55 * rawDcA + 0.45 * preAway, base.minTeam, maxLam);
      }
      dcLamH = lamH; dcLamA = lamA;
      const spModelCfg = SPORT_MODELS[sportCat] || {};
      const rhoDC = dcFit?.rho ?? spModelCfg.rhoDefault ?? (sportCat === "soccer" ? -0.11 : -0.06);
      mcRho = (sportCat === "soccer" || sportCat === "hockey") ? rhoDC : null;
      const nbAlpha = spModelCfg.overdispersionAlpha || 0.14;
      const varH = lamH * (1 + nbAlpha * lamH);
      const varA = lamA * (1 + nbAlpha * lamA);
      let pWinH = 0, pTie = 0, pTot = 0, pOverGrid = 0, pPushGrid = 0;
      const cap = sportCat === "baseball" ? 16 : 9;
      const totLine = Number.isFinite(mktTotal) ? mktTotal : base.avg * 2;
      for (let h = 0; h <= cap; h++) {
        const ph = sportCat === "baseball" ? negBinPMF(h, lamH, varH) : poissonPMF(h, lamH);
        for (let a = 0; a <= cap; a++) {
          const tau = sportCat !== "baseball" ? _SIM.dcLowScoreWeight(h, a, lamH, lamA, rhoDC) : 1;
          const pa = sportCat === "baseball" ? negBinPMF(a, lamA, varA) : poissonPMF(a, lamA);
          const cellP = ph * pa * tau;
          pTot += cellP;
          if (h > a) pWinH += cellP; else if (h === a) pTie += cellP;
          if ((h + a) > totLine + 1e-6) pOverGrid += cellP;
          else if (Math.abs((h + a) - totLine) < 1e-6) pPushGrid += cellP;
        }
      }
      if (pTot > 0) {
        const denomOu = Math.max(1e-6, pTot - pPushGrid);
        dcOverProb = clampProb(pOverGrid / denomOu);
        dcUnderProb = clampProb(1 - dcOverProb);
      }
      const pythOrLog5 = sportCat === "baseball" ? log5WinProb(pH, pA) : pythProbHome;
      if (sportCat === "soccer") {
        // marb0r0/app1: Venue-split & form-weighted Poisson soccer model from ESPN team stats
        const marbLamH = clamp(base.avg * Math.pow(featH.atk, 0.72) * Math.pow(featA.def, 0.72) * 1.12, 0.25, 4.2);
        const marbLamA = clamp(base.avg * Math.pow(featA.atk, 0.72) * Math.pow(featH.def, 0.72) * 0.92, 0.25, 4.2);
        let mPH = 0, mPD = 0, mPA = 0;
        for (let h = 0; h <= 8; h++) {
          const ph = poissonPMF(h, marbLamH);
          for (let a = 0; a <= 8; a++) {
            const cp = ph * poissonPMF(a, marbLamA);
            if (h > a) mPH += cp; else if (h === a) mPD += cp; else mPA += cp;
          }
        }
        const mTot = Math.max(1e-6, mPH + mPD + mPA);
        mPH /= mTot; mPD /= mTot; mPA /= mTot;

        // footballd3: Goal-share + Pythagorean + Glicko-2 form Poisson predictor
        const d3ShareH = clampProb(0.55 * pythProbHome + 0.45 * glickoProbHome);
        const d3Total = clamp(0.6 * projTotal + 0.4 * (marbLamH + marbLamA), 1.4, 4.4);
        const d3LamH = clamp(d3Total * d3ShareH, 0.25, 4.2);
        const d3LamA = clamp(d3Total * (1 - d3ShareH), 0.25, 4.2);
        let d3PH = 0, d3PD = 0, d3PA = 0;
        for (let h = 0; h <= 8; h++) {
          const ph = poissonPMF(h, d3LamH);
          for (let a = 0; a <= 8; a++) {
            const cp = ph * poissonPMF(a, d3LamA) * (h === a ? (1 + 0.08 * Math.exp(-Math.abs(d3LamH - d3LamA))) : 1);
            if (h > a) d3PH += cp; else if (h === a) d3PD += cp; else d3PA += cp;
          }
        }
        const d3Tot = Math.max(1e-6, d3PH + d3PD + d3PA);
        d3PH /= d3Tot; d3PD /= d3Tot; d3PA /= d3Tot;

        const fbSimSoc = simulateFootballSim({
          featH, featA, eloH, eloA, baseAvg: base.avg,
          mktTotal: Number.isFinite(mktTotal) ? mktTotal : 2.65,
          rho: rhoDC, lamH, lamA,
          trials: simTrials,
          seedKey: `${gameObj?.id || ""}|footballsim|${awayName}@${homeName}`
        });
        const zenSoc = simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo, rho: rhoDC, lamH, lamA, trials: simTrials, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
        const dcShareH = pTot > 0 ? ((pWinH + 0.5 * pTie) / pTot) : 0.5;
        const dcDraw = pTot > 0 ? (pTie / pTot) : clampProb((mPD + d3PD + (fbSimSoc.pDraw ?? 0)) / 3);
        dcDrawProb = clampProb(0.34 * dcDraw + 0.22 * mPD + 0.18 * d3PD + 0.16 * fbSimSoc.pDraw + 0.10 * (zenSoc?.pDraw ?? fbSimSoc.pDraw));
        const soccerWinShareH = clampProb(0.34 * dcShareH + 0.22 * (mPH + 0.5 * mPD) + 0.18 * (d3PH + 0.5 * d3PD) + 0.16 * fbSimSoc.winShareHome + 0.10 * (zenSoc?.winShareHome ?? fbSimSoc.winShareHome));
        // Pyth is a win probability. Convert it to the same expected-points-share
        // scale as the other soccer components before blending.
        const pythShare = toPointsShare(pythOrLog5, dcDrawProb);
        sportModelProbHome = clampProb(0.72 * soccerWinShareH + 0.28 * pythShare);
        soccerModels = {
          homeMetric: "EXPECTED_POINTS_SHARE",
          dcHome: Number((dcShareH * 100).toFixed(1)),
          dcDraw: Number((dcDraw * 100).toFixed(1)),
          marbHome: Number(((mPH + 0.5 * mPD) * 100).toFixed(1)),
          marbDraw: Number((mPD * 100).toFixed(1)),
          d3Home: Number(((d3PH + 0.5 * d3PD) * 100).toFixed(1)),
          d3Draw: Number((d3PD * 100).toFixed(1)),
          footballsimHome: Number((fbSimSoc.winShareHome * 100).toFixed(1)),
          footballsimDraw: Number((fbSimSoc.pDraw * 100).toFixed(1)),
          zenHome: Number(((zenSoc?.winShareHome ?? fbSimSoc.winShareHome) * 100).toFixed(1)),
          zenDraw: Number(((zenSoc?.pDraw ?? fbSimSoc.pDraw) * 100).toFixed(1)),
          xG: `${fbSimSoc.xGAway}-${fbSimSoc.xGHome}`
        };
      } else if (sportCat === "hockey") {
        // NHL 3-on-3 OT + shootout edge tilted by Elo differential and slight home-ice last-change edge
        const otWinHome = clampProb(0.515 + 0.32 * (eloProbHome - 0.5));
        const regOtProb = pTot > 0 ? ((pWinH + otWinHome * pTie) / pTot) : 0.5;
        sportModelProbHome = clampProb(0.65 * regOtProb + 0.35 * pythOrLog5);
      } else {
        sportModelProbHome = pTot > 0 ? clampProb(0.65 * ((pWinH + 0.5 * pTie) / pTot) + 0.35 * pythOrLog5) : 0.5;
      }
    } else if (sportCat === "basketball") {
      // Pace-adjusted Net Efficiency + basket-simulation + ZenGM + Pythagorean Log5
      const b2bPts = (restH <= 30 ? -1.8 : 0) - (restA <= 30 ? -1.8 : 0);
      const netEffMargin = ((featH.atk - featH.def) - (featA.atk - featA.def)) * base.avg * 0.5 + (isNeutral ? 0 : base.homeAdv) + b2bPts;
      effSimMargin = 0.65 * expectedMargin + 0.35 * netEffMargin;
      const paceFactor = clamp(0.25 * (featH.atk + featH.def + featA.atk + featA.def), 0.90, 1.10);
      projTotal = hasLivePointTotal ? (0.76 * mktTotal + 0.24 * (envTotal * (0.5 + 0.5 * paceFactor))) : (projTotal * paceFactor);
      const bSim = simulateBasketSim({
        featH, featA, leagueCode, projTotal, expectedMargin: effSimMargin, restH, restA,
        trials: simTrials,
        seedKey: `${gameObj?.id || ""}|basketsim|${awayName}@${homeName}`
      });
      const zenB = simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo, trials: simTrials, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
      const baseBballP = clampProb(0.60 * normalCDF(effSimMargin, 0, baseSigma) + 0.40 * log5WinProb(pH, pA));
      sportModelProbHome = clampProb(0.55 * baseBballP + 0.28 * bSim.pHome + 0.17 * (zenB ? zenB.pHome : baseBballP));
    } else if (sportCat === "football") {
      // fbsimcore drive/play state-machine + ZenGM + Gaussian margin
      const fbCore = simulateFbSimCore({
        featH, featA, eloH, eloA, leagueCode, projTotal, expectedMargin,
        trials: simTrials,
        seedKey: `${gameObj?.id || ""}|fbsimcore|${awayName}@${homeName}`
      });
      const zenF = simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo, trials: simTrials, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
      const baseFbP = clampProb(0.65 * normalCDF(expectedMargin, 0, baseSigma) + 0.35 * pythProbHome);
      sportModelProbHome = clampProb(0.50 * baseFbP + 0.32 * fbCore.pHome + 0.18 * (zenF ? zenF.pHome : baseFbP));
    } else {
      sportModelProbHome = clampProb(0.65 * normalCDF(expectedMargin, 0, baseSigma) + 0.35 * pythProbHome);
    }
    if (sportCat === "baseball" || sportCat === "hockey") {
      const zenOther = simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo, trials: simTrials, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
      if (zenOther) sportModelProbHome = clampProb(0.82 * sportModelProbHome + 0.18 * zenOther.pHome);
    }

    const mcGameSim = runGameMonteCarloSimulator({
      awayName, homeName, sportCat, leagueCode,
      projTotal, expectedMargin: effSimMargin, baseSigma,
      lamH: dcLamH, lamA: dcLamA, rho: mcRho,
      spreadNum: parsedSpreadNum, mktTotal,
      trials: mcTrials,
      seedKey: `${gameObj?.id || ""}|${sportCat}|${awayName}@${homeName}`
    });
    if (mcGameSim) {
      sportModelProbHome = blendLogitProbability(sportModelProbHome, mcGameSim.mcWinProbHome, 0.35);
      if (dcOverProb === null && Number.isFinite(mcGameSim.mcOverProb)) {
        dcOverProb = mcGameSim.mcOverProb;
        dcUnderProb = clampProb(1 - dcOverProb);
      }
    }

    const empW = getEmpiricalWeights();
    // Soccer uses an expected-points-share target. Elo/Glicko are score
    // expectations; convert the LGB win probability to the same scale.
    const soccerDrawForShare = sportCat === "soccer" && Number.isFinite(dcDrawProb) ? dcDrawProb : 0;
    const lgbShareHome = sportCat === "soccer" ? toPointsShare(lgbProbHome, soccerDrawForShare) : lgbProbHome;
    const ratingComposite = clampProb(1 / (1 + Math.exp(-(empW.wElo * safeLogit(eloProbHome) + empW.wGlicko * safeLogit(glickoProbHome) + empW.wLgb * safeLogit(lgbShareHome)))));
    let bbPredLogitAdj = 0, bbModelUsed = Boolean(srsH || srsA);
    let bbPredSwapped = false;
    const bbPredMatch = (state.betBetterPredictions || []).find(p => {
      if (p.sportCat !== sportCat) return false;
      let rawA = p.away || p.away_team || p.visitor || "", rawH = p.home || p.home_team || "";
      if ((!rawA || !rawH) && (p.game || p.matchup)) {
        const parts = String(p.game || p.matchup).split(/\s+(?:@|vs\.?)\s+/i);
        if (parts.length === 2) { rawA = parts[0]; rawH = parts[1]; }
      }
      const pA = normalizeTeamKey(rawA), pH = normalizeTeamKey(rawH);
      if (pA && pH && pA === aNorm && pH === hNorm) { bbPredSwapped = false; return true; }
      if (pA && pH && pA === hNorm && pH === aNorm) { bbPredSwapped = true; return true; }
      return false;
    });
    if (bbPredMatch) {
      const explicitHomeProb = bbPredMatch.home_win_prob ?? bbPredMatch.prob_home;
      const bbProbRawNum = Number(String(explicitHomeProb ?? bbPredMatch.win_prob ?? bbPredMatch.winProbabilityPct ?? "").replace(/%/g, ""));
      let bbProbNorm = Number.isFinite(bbProbRawNum) ? (bbProbRawNum > 1 ? bbProbRawNum / 100 : bbProbRawNum) : NaN;
      if (Number.isFinite(bbProbNorm)) {
        if (explicitHomeProb !== undefined && explicitHomeProb !== null) {
          if (bbPredSwapped) bbProbNorm = 1 - bbProbNorm;
        } else if (bbPredMatch.team) {
          const pickNorm = normalizeTeamKey(bbPredMatch.team);
          if (pickNorm && pickNorm === aNorm) bbProbNorm = 1 - bbProbNorm;
        } else if (bbPredSwapped) {
          bbProbNorm = 1 - bbProbNorm;
        }
      }
      let bbAwaySc = Number(bbPredMatch.away_score ?? bbPredMatch.pred_away ?? bbPredMatch.predicted_away ?? bbPredMatch.away_proj);
      let bbHomeSc = Number(bbPredMatch.home_score ?? bbPredMatch.pred_home ?? bbPredMatch.predicted_home ?? bbPredMatch.home_proj);
      if (bbPredSwapped) { const tmp = bbAwaySc; bbAwaySc = bbHomeSc; bbHomeSc = tmp; }
      if (Number.isFinite(bbProbNorm) && bbProbNorm > 0.01 && bbProbNorm < 0.99) {
        bbPredLogitAdj = clamp(0.18 * (safeLogit(bbProbNorm) - safeLogit(sportModelProbHome)), -0.35, 0.35);
        bbModelUsed = true;
      } else if (Number.isFinite(bbAwaySc) && Number.isFinite(bbHomeSc) && (bbAwaySc + bbHomeSc) > 0) {
        const bbScoreProbH = clampProb(normalCDF(bbHomeSc - bbAwaySc, 0, baseSigma));
        bbPredLogitAdj = clamp(0.18 * (safeLogit(bbScoreProbH) - safeLogit(sportModelProbHome)), -0.35, 0.35);
        bbModelUsed = true;
      }
    }
    const outerW = getOuterBlendWeights(sportCat, Number.isFinite(parsedSpreadNum) || Number.isFinite(parsedBaseProb));
    const modelWeightSum = Math.max(1e-6, outerW.wRating + outerW.wSport);
    const modelOnlyRaw = clampProb(1 / (1 + Math.exp(-((outerW.wRating / modelWeightSum) * safeLogit(ratingComposite) + (outerW.wSport / modelWeightSum) * safeLogit(sportModelProbHome) + 0.15 * srsLogitAdj + bbPredLogitAdj + sitMod.logitAdj))));
    const modelCalibrated = calibrateProbability(modelOnlyRaw, sportCat);
    const baseForEnsemble = sportCat === "soccer" && baseProbIsWinProb ? toPointsShare(effBaseProbHome, dcDrawProb) : effBaseProbHome;
    const ensembleHome = clampProb(1 / (1 + Math.exp(-(outerW.wBase * safeLogit(baseForEnsemble) + (1 - outerW.wBase) * safeLogit(modelCalibrated)))));
    const ensembleAway = clampProb(1 - ensembleHome);

    // Lock expectedMargin & projected scores to final calibrated ensemble probability + spread anchor.
    // For soccer, ensembleHome is an expected points share; probit is a strength-to-margin link here.
    const probImpliedMargin = probit(ensembleHome) * baseSigma;
    const lockedMargin = Number((Number.isFinite(parsedSpreadNum) ? (0.55 * probImpliedMargin + 0.45 * expectedMargin) : probImpliedMargin).toFixed(2));
    let rawHome, rawAway, simHomeScore, simAwayScore;
    if (sportCat === "tennis" || sportCat === "esports") {
      const bestOf5 = sportCat === "tennis"
        ? Number(gameObj?.bestOf) === 5
        : Number(gameObj?.bestOf) === 5;
      const maxWin = bestOf5 ? 3 : 2;
      const pFav = Math.max(ensembleHome, ensembleAway);
      const loserSets = Math.min(maxWin - 1, Math.max(0, Math.round((1 - pFav) * (bestOf5 ? 2.5 : 1.6))));
      if (ensembleHome >= 0.5) {
        simHomeScore = maxWin; simAwayScore = loserSets;
      } else {
        simAwayScore = maxWin; simHomeScore = loserSets;
      }
      rawHome = simHomeScore; rawAway = simAwayScore;
    } else if (sportCat === "golf") {
      // Lower strokes win in golf
      const roundAvg = (Number.isFinite(rawOu) && rawOu >= 58 && rawOu <= 82) ? rawOu : base.avg;
      const gMargin = clamp(lockedMargin, -6.0, 6.0);
      rawHome = clamp(roundAvg - 0.5 * gMargin, base.minTeam, 82);
      rawAway = clamp(roundAvg + 0.5 * gMargin, base.minTeam, 82);
      simHomeScore = Number(rawHome.toFixed(1));
      simAwayScore = Number(rawAway.toFixed(1));
    } else if (sportCat === "racing") {
      // Lower finishing position wins in head-to-head racing matchups (P1..P20)
      const rMargin = clamp(lockedMargin, -8.0, 8.0);
      rawHome = clamp(8.5 - 0.5 * rMargin, 1, 20);
      rawAway = clamp(8.5 + 0.5 * rMargin, 1, 20);
      simHomeScore = Math.round(rawHome);
      simAwayScore = Math.round(rawAway);
      if (simHomeScore === simAwayScore) {
        if (rMargin >= 0) { if (simHomeScore > 1) simHomeScore -= 1; else simAwayScore += 1; }
        else { if (simAwayScore > 1) simAwayScore -= 1; else simHomeScore += 1; }
      }
    } else if (sportCat === "mma" || sportCat === "boxing") {
      const maxMargin = sportCat === "mma" ? 3.0 : 8.0;
      const fMargin = clamp(lockedMargin, -maxMargin, maxMargin);
      rawHome = Math.max(base.minTeam, (base.avg * 2 + fMargin) * 0.5);
      rawAway = Math.max(base.minTeam, (base.avg * 2 - fMargin) * 0.5);
      simHomeScore = Math.round(rawHome);
      simAwayScore = Math.round(rawAway);
      if (simHomeScore === simAwayScore) {
        if (fMargin >= 0) simHomeScore += 1;
        else simAwayScore += 1;
      }
    } else if (sportCat === "soccer" || sportCat === "hockey" || sportCat === "baseball") {
      const effMargin = sportCat === "soccer" ? clamp(lockedMargin, -2.2, 2.2) : lockedMargin;
      const mHome = Math.max(base.minTeam, (projTotal + effMargin) * 0.5);
      const mAway = Math.max(base.minTeam, (projTotal - effMargin) * 0.5);
      const dcW = sportCat === "soccer" ? 0.50 : 0.35;
      rawHome = dcLamH !== null ? Math.max(base.minTeam, dcW * dcLamH + (1 - dcW) * mHome) : mHome;
      rawAway = dcLamA !== null ? Math.max(base.minTeam, dcW * dcLamA + (1 - dcW) * mAway) : mAway;
      if (Math.abs(ensembleHome - 0.5) >= 0.025 && ((ensembleHome >= 0.5 && rawHome < rawAway) || (ensembleHome < 0.5 && rawAway < rawHome))) {
        const avgS = (rawHome + rawAway) * 0.5;
        const halfGap = Math.max(sportCat === "soccer" ? 0.05 : 0.15, Math.abs(effMargin) * 0.5);
        rawHome = ensembleHome >= 0.5 ? avgS + halfGap : Math.max(base.minTeam, avgS - halfGap);
        rawAway = ensembleHome >= 0.5 ? Math.max(base.minTeam, avgS - halfGap) : avgS + halfGap;
      }
      if (sportCat === "soccer") {
        rawHome = clamp(rawHome, 0.25, 3.8);
        rawAway = clamp(rawAway, 0.25, 3.8);
      }
      simHomeScore = Number(rawHome.toFixed(1));
      simAwayScore = Number(rawAway.toFixed(1));
      if ((sportCat === "hockey" || sportCat === "baseball") && simHomeScore === simAwayScore) {
        if (ensembleHome >= 0.5) simHomeScore = Number((simHomeScore + 0.1).toFixed(1));
        else simAwayScore = Number((simAwayScore + 0.1).toFixed(1));
      }
    } else {
      rawHome = Math.max(base.minTeam, (projTotal + lockedMargin) * 0.5);
      rawAway = Math.max(base.minTeam, (projTotal - lockedMargin) * 0.5);
      simHomeScore = Math.round(rawHome);
      simAwayScore = Math.round(rawAway);
      if (simHomeScore === simAwayScore) {
        if (lockedMargin >= 0) simHomeScore += 1;
        else simAwayScore += 1;
      }
    }

    const subModels = [effBaseProbHome, eloProbHome, glickoProbHome, lgbProbHome, sportModelProbHome];
    const favoredHome = ensembleHome >= 0.5;
    const aligned = subModels.filter(p => (p >= 0.5) === favoredHome).length;
    const dispersion = Math.sqrt(subModels.reduce((acc, p) => acc + Math.pow(p - ensembleHome, 2), 0) / subModels.length);
    const empConf = getEmpiricalBinConfidence(ensembleHome);
    const modelPct = Number(clamp(0.65 * empConf + 0.35 * ((aligned / subModels.length) * 100 - dispersion * 30), 50, 99).toFixed(1));
    const favoredSide = ensembleHome >= 0.5 ? "home" : "away";

    const simResult = { hasLivePointTotal, totalSource: hasLivePointTotal ? "BOOK" : "BASELINE_ESTIMATE", simAwayScore, simHomeScore, rawAway, rawHome, expectedMargin: lockedMargin, marginSigma: baseSigma, rosterScratch, mktTotal, totalSigma: base.totalSigma, probHome: ensembleHome, probAway: ensembleAway, probHomeSemantics: sportCat === "soccer" ? "EXPECTED_POINTS_SHARE" : "WIN_PROBABILITY", dcOverProb, dcUnderProb, dcDrawProb, soccerModels, bbModelUsed, mcGameSim, situational: sitMod, modelPct, favoredSide, modelFamily: (SPORT_MODELS[sportCat] || SPORT_MODELS.other).family };
    matchupSimCache.set(simCacheKey, simResult);
    return simResult;
  }

    return Object.freeze({
      simulateFootballSim,
      simulateFbSimCore,
      simulateBasketSim,
      simulateZenGM,
      runGameMonteCarloSimulator,
      computeSituationalModifiers,
      runEnsembleSimulationForMatchup
    });
  }

  return Object.freeze({ createSimulation });
});
