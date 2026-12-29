// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * engine-simulation.js — Game Monte Carlo & Ensemble Simulation (UMD)
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. Shares the engine LruMap cache and cache stats via ctx.
 * - Reads the live engine version via ctx.getEngineVersion() for cache keys.
 * - Soccer model math lives in engine-soccer.js; this module only blends it.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EngineSimulation = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  function createSimulation(ctx) {
  const {
    DEFAULT_MC_TRIALS,
    resolveMcTrialBudget,
    SPORT_MODELS,
    _SIM,
    _SOCCER,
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
    getActiveEnsembleWeights,
    getMarketShrinkWeight,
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
    shrinkMatchupTowardMarket,
    sigmoid,
    state,
    toPointsShare
  } = ctx;
  if (!_SOCCER || typeof _SOCCER.dcProbabilities !== "function") {
    throw new Error("engine-simulation.js requires engine-soccer.js via ctx._SOCCER");
  }
  const {
    dcLowScoreWeight, dcTeamLambdas, dcProbabilities,
    marb0r0Lambdas, marb0r0Probabilities, footballd3Lambdas, footballd3Probabilities,
    blendSoccerDraw, blendSoccerPointsShare,
    pointsShareFromWinProb, pointsShareFromTwoWayProb
  } = _SOCCER;
  const soccerPointsFromWin = pointsShareFromWinProb || toPointsShare;
  const soccerPointsFromTwoWay = pointsShareFromTwoWayProb || toPointsShare;

  function tennisPointToGameProb(p) { return _SIM.tennisPointToGameProb(p); }
  function tennisTiebreakProb(p) { return _SIM.tennisTiebreakProb(p); }
  function tennisGameToSetProb(pG, pTb) { return _SIM.tennisGameToSetProb(pG, pTb); }
  function tennisMatchProbFromPoint(pPoint, bestOf5 = false) { return _SIM.tennisMatchProbFromPoint(pPoint, bestOf5); }
  function tennisPointProbFromMatch(targetProb, bestOf5 = false) { return _SIM.tennisPointProbFromMatch(targetProb, bestOf5); }
  function log5WinProb(pA, pB) { return _SIM.log5WinProb(pA, pB); }
  function simulateFootballSim(opts) { return _SIM.simulateFootballSim(opts, { fitDixonColesForSport, normalizeTeamKey }); }
  function simulateFbSimCore(opts) { return _SIM.simulateFbSimCore({ ...(opts || {}), useQmc: opts?.useQmc !== false }); }
  function simulateBasketSim(opts) { return _SIM.simulateBasketSim({ ...(opts || {}), useQmc: opts?.useQmc !== false }, { getLeagueScoringBaseline }); }
  function simulateZenGM(opts) { return _SIM.simulateZenGM({ ...(opts || {}), useQmc: opts?.useQmc !== false }, { SPORT_MODELS }); }
  function runGameMonteCarloSimulator(opts) { return _SIM.runGameMonteCarloSimulator({ ...(opts || {}), useQmc: opts?.useQmc !== false }, { getLeagueScoringBaseline, fitDixonColesForSport, normalizeTeamKey, SPORT_MODELS }); }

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
      const hasTemp = w.tempF !== null && w.tempF !== undefined && w.tempF !== "" && Number.isFinite(Number(w.tempF));
      if (hasTemp && Number(w.tempF) <= 35 && /^(football|baseball|soccer)$/.test(sp)) {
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
      const index = _injShockIndex();
      const addTeamShocks = (rec, side) => {
        if (!rec) return;
        for (const item of rec.items) {
          let shock = 0;
          if (sp === "football" && item.pos === "QB") shock = 0.22 * item.wSc;
          else if (sp === "baseball" && /^(P|SP)$/.test(item.pos)) shock = 0.10 * item.wSc;
          else if (sp === "hockey" && item.pos === "G") shock = 0.12 * item.wSc;
          if (shock > 0) { if (side === "H") { hShock += shock; flags.push(`Home ${item.pos} ${item.sc.toUpperCase()}`); } else { aShock += shock; flags.push(`Away ${item.pos} ${item.sc.toUpperCase()}`); } }
        }
      };
      addTeamShocks(teamInjuryShock(index, gameObj?.homeFull || gameObj?.home || "", hKey), "H");
      addTeamShocks(teamInjuryShock(index, gameObj?.awayFull || gameObj?.away || "", aKey), "A");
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

  function hashSimCacheParts(parts = []) {
    let h = 2166136261 >>> 0;
    const s = parts.join("|");
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h.toString(36);
  }

  // Pre-index key-starter injury shocks once per snapshot so every game does
  // not scan the entire injury map and call teamNamesMatch twice per athlete.
  let _injShockCache = null;
  function _injuryContentSig(inj) {
    if (!inj || !inj.size) return "0";
    let s = "";
    for (const [k, v] of inj) s += `${k}:${v?.statusCode || v?.status || ""}:${v?.team || ""};`;
    return s;
  }
  function _injShockIndex() {
    const inj = ratingStore.injuries;
    const injSig = _injuryContentSig(inj);
    if (_injShockCache && _injShockCache.ref === inj && _injShockCache.size === inj.size && _injShockCache.psSize === ratingStore.playerStats.size && _injShockCache.injSig === injSig) return _injShockCache;
    const byTeam = new Map(), lookup = new Map();
    for (const [pk, entry] of inj.entries()) {
      const sc = String(entry?.statusCode || entry?.status || "").toLowerCase();
      const norm = typeof normalizeInjuryStatus === "function" ? normalizeInjuryStatus(entry?.statusCode || entry?.status || "") : null;
      const tier = norm ? norm.tier : (/^(out|out_first_half|injured_list|suspended)$/.test(sc) ? "OUT" : (sc === "doubtful" ? "DOUBTFUL" : "NONE"));
      if (tier !== "OUT" && tier !== "DOUBTFUL") continue;
      const teamName = entry?.team || "";
      const tk = canonicalTeamKey(teamName);
      if (!tk) continue;
      let rec = byTeam.get(tk);
      if (!rec) { rec = { name: teamName, items: [] }; byTeam.set(tk, rec); }
      rec.items.push({ pk, sc, tier, pos: String(entry.position || ratingStore.playerStats.get(pk)?.position || "").toUpperCase(), wSc: tier === "DOUBTFUL" ? 0.5 : 1.0 });
    }
    _injShockCache = { ref: inj, injSig, size: inj.size, psSize: ratingStore.playerStats.size, byTeam, lookup };
    return _injShockCache;
  }
  function teamInjuryShock(index, teamName, teamKey) {
    if (!teamName && !teamKey) return null;
    const lk = teamName || teamKey;
    if (index.lookup.has(lk)) return index.lookup.get(lk);
    let rec = index.byTeam.get(teamKey) || null;
    if (!rec && typeof teamNamesMatch === "function") { for (const [tk, cand] of index.byTeam) { if (teamNamesMatch(cand.name, teamName)) { rec = cand; break; } } }
    index.lookup.set(lk, rec);
    return rec;
  }

  // Hash the shared standings/predictions/scores/content signatures once per
  // evaluation pass instead of once per game (removes an O(games^2) hot loop).
  let _sigMemo = null;
  function _sharedSimSignatures() {
    const standings = state.standings || [], preds = state.betBetterPredictions || [], scores = state.scores || [];
    const version = getEngineVersion();
    const injSig = _injuryContentSig(ratingStore.injuries);
    if (_sigMemo && _sigMemo.version === version && _sigMemo.standings === standings && _sigMemo.preds === preds && _sigMemo.scores === scores && _sigMemo.standingsLen === standings.length && _sigMemo.predsLen === preds.length && _sigMemo.scoresLen === scores.length && _sigMemo.injSig === injSig) return _sigMemo;
    const standingsSig = hashSimCacheParts(standings.map(s => `${s?.sport || ""},${s?.team || s?.teamFull || ""},${s?.wins ?? ""},${s?.losses ?? ""},${s?.ties ?? ""},${s?.winPct ?? ""},${s?.homeWinPct ?? ""},${s?.awayWinPct ?? ""},${s?.lastTenWinPct ?? ""},${s?.streakNum ?? ""},${s?.pf ?? ""},${s?.pa ?? ""}`).sort());
    const predsSig = hashSimCacheParts(preds.map(p => `${p?.sportCat || ""},${p?.home || p?.home_team || ""},${p?.away || p?.away_team || ""},${p?.win_prob ?? p?.prob ?? ""}`).sort());
    const scoresSig = hashSimCacheParts(scores.slice(-200).map(g => `${g?.id || ""},${g?.statusState || ""},${g?.completed ? 1 : 0},${g?.homeScore ?? ""},${g?.awayScore ?? ""},${g?.startTimestamp ?? ""}`).sort());
    _sigMemo = { version, standings, preds, scores, standingsLen: standings.length, predsLen: preds.length, scoresLen: scores.length, injSig, standingsSig, predsSig, scoresSig, contentSig: _cacheContentSignature() };
    return _sigMemo;
  }
  function resetSignatureCache() { _sigMemo = null; _injShockCache = null; }
  function buildMatchupCacheKey({
    sportCat, leagueCode, aNorm, hNorm, isNeutral, parsedBaseProb, baseProbIsWinProb,
    parsedSpreadNum, gameObj, simTrials, mcTrials, rosterScratch, pregameAdv
  }) {
    const wKey = gameObj?.weather ? `${gameObj.weather.tempF ?? ""}_${gameObj.weather.windMph ?? ""}_${gameObj.weather.precip ? 1 : 0}_${gameObj.weather.isIndoor ? 1 : 0}_${gameObj.weather.isHighAltitude ? 1 : 0}` : "";
    const gameSig = `${gameObj?.id || ""}:${gameObj?.startTimestamp ?? ""}:${gameObj?.date ?? ""}:${gameObj?.statusState || ""}:${gameObj?.completed ? 1 : 0}:${gameObj?.homeScore ?? ""}:${gameObj?.awayScore ?? ""}:${gameObj?.neutralSite ? 1 : 0}`;
    const shared = _sharedSimSignatures();
    return `${shared.version}|${sportCat}|${leagueCode || ""}|${aNorm}|${hNorm}|${isNeutral ? 1 : 0}|${Number.isFinite(parsedBaseProb) ? parsedBaseProb.toFixed(4) : "na"}|${baseProbIsWinProb ? "wp" : "ps"}|${Number.isFinite(parsedSpreadNum) ? parsedSpreadNum : "na"}|${gameObj?.overUnder ?? "na"}|${gameObj?.awayRecord || ""}|${gameObj?.homeRecord || ""}|${wKey}|${gameSig}|${shared.standingsSig}|${shared.predsSig}|${shared.scoresSig}|${shared.contentSig}|${simTrials}:${mcTrials}|${Number(rosterScratch.eloDeltaHome) || 0}|${pregameAdv && pregameAdv.signature ? pregameAdv.signature : "no-pregame-adv"}`;
  }

  function teamIdentityKeys(names) {
    const out = new Set();
    for (const raw of (Array.isArray(names) ? names : [names])) {
      if (raw === null || raw === undefined) continue;
      const s = String(raw).trim();
      if (!s) continue;
      const c = canonicalTeamKey(s);
      if (c) out.add(c);
      const n = normalizeTeamKey(s);
      if (n) out.add(n);
    }
    return out;
  }
  function identityKeysOverlap(a, b) {
    for (const k of a) if (b.has(k)) return true;
    return false;
  }
  function isCompletedScoreGame(g) {
    if (!g || typeof g !== "object") return false;
    if (g.completed === true) return true;
    const st = String(g.statusState || g.status || "").toLowerCase();
    return st === "post" || st === "final" || st === "completed" || /\b(final|completed)\b/.test(st);
  }
  /**
   * Build pregame rolling rich inputs from completed games only. Only games
   * that finished before the target kickoff count, so no same-game boxscore or
   * play-by-play can leak into the prediction.
   */
  const _pregamePriorCache = new WeakMap();
  function _pregamePriorFor(scores, sportCat, targetLeague) {
    const list = Array.isArray(scores) ? scores : [];
    let cache = _pregamePriorCache.get(list);
    if (!cache || cache.len !== list.length) { cache = { len: list.length, byKey: new Map() }; _pregamePriorCache.set(list, cache); }
    const key = `${sportCat}|${targetLeague}`;
    let prior = cache.byKey.get(key);
    if (prior) return prior;
    prior = [];
    for (const g of list) {
      if (!g || typeof g !== "object" || !isCompletedScoreGame(g)) continue;
      const tsRaw = Number(g.startTimestamp ?? g.dateMs ?? g.completedAt ?? g.endTimestamp);
      const ts = Number.isFinite(tsRaw) && tsRaw > 0 ? tsRaw : null;
      if (ts === null) continue;
      if (g.sport && String(g.sport).toLowerCase() !== sportCat) continue;
      if (g.league && targetLeague && String(g.league).toLowerCase() !== targetLeague) continue;
      const adv = g.advancedSummary && typeof g.advancedSummary === "object" ? g.advancedSummary : null;
      if (!adv) continue;
      prior.push({
        g, adv, ts, id: String(g.id ?? g.espnEventId ?? ""),
        gHome: teamIdentityKeys([g.homeFull, g.home, g.homeTeam, g.homeName]),
        gAway: teamIdentityKeys([g.awayFull, g.away, g.awayTeam, g.awayName])
      });
    }
    prior.sort((a, b) => b.ts - a.ts);
    cache.byKey.set(key, prior);
    return prior;
  }
  function computePregameRollingAdvanced({ awayName, homeName, sportCat, leagueCode, gameObj, scores }) {
    const empty = { soccer: null, basketball: null, signature: "none" };
    if (sportCat !== "soccer" && sportCat !== "basketball") return empty;
    const targetId = gameObj?.id === null || gameObj?.id === undefined ? "" : String(gameObj.id);
    const targetTsRaw = Number(gameObj?.startTimestamp ?? gameObj?.dateMs ?? gameObj?.kickoffAt);
    const targetTs = Number.isFinite(targetTsRaw) && targetTsRaw > 0 ? targetTsRaw : null;
    if (targetTs === null) return empty;
    const homeKeys = teamIdentityKeys([homeName, gameObj?.homeFull, gameObj?.home, gameObj?.homeTeam]);
    const awayKeys = teamIdentityKeys([awayName, gameObj?.awayFull, gameObj?.away, gameObj?.awayTeam]);
    if (!homeKeys.size || !awayKeys.size) return empty;
    const targetLeague = String(leagueCode || gameObj?.league || "").toLowerCase();
    const homeSamples = { xgFor: [], xgAgainst: [], pace: [] };
    const awaySamples = { xgFor: [], xgAgainst: [], pace: [] };
    const prior = _pregamePriorFor(scores, sportCat, targetLeague);
    const maxGames = 10;
    for (const item of prior) {
      if (item.ts >= targetTs) continue;
      const g = item.g, adv = item.adv;
      if (targetId && item.id === targetId) continue;
      const gHome = item.gHome, gAway = item.gAway;
      const matchesHome = identityKeysOverlap(homeKeys, gHome);
      const matchesAway = identityKeysOverlap(awayKeys, gAway);
      const targetHomeAsAway = identityKeysOverlap(homeKeys, gAway);
      const targetAwayAsHome = identityKeysOverlap(awayKeys, gHome);
      if ((sportCat === "soccer" ? homeSamples.xgFor.length : homeSamples.pace.length) >= maxGames && (sportCat === "soccer" ? awaySamples.xgFor.length : awaySamples.pace.length) >= maxGames) break;
      if (sportCat === "soccer") {
        const xgH = Number(adv.homeExpectedGoals), xgA = Number(adv.awayExpectedGoals);
        if (!Number.isFinite(xgH) || !Number.isFinite(xgA) || xgH < 0 || xgA < 0) continue;
        if (matchesHome && homeSamples.xgFor.length < maxGames) { homeSamples.xgFor.push(xgH); homeSamples.xgAgainst.push(xgA); }
        if (targetHomeAsAway && homeSamples.xgFor.length < maxGames) { homeSamples.xgFor.push(xgA); homeSamples.xgAgainst.push(xgH); }
        if (matchesAway && awaySamples.xgFor.length < maxGames) { awaySamples.xgFor.push(xgA); awaySamples.xgAgainst.push(xgH); }
        if (targetAwayAsHome && awaySamples.xgFor.length < maxGames) { awaySamples.xgFor.push(xgH); awaySamples.xgAgainst.push(xgA); }
      } else {
        const paceRaw = adv.basketballPlayByPlay && adv.basketballPlayByPlay.pacePossessions !== undefined
          ? Number(adv.basketballPlayByPlay.pacePossessions) : Number(adv.empiricalPacePossessions);
        if (!Number.isFinite(paceRaw) || paceRaw <= 30 || paceRaw >= 160) continue;
        if ((matchesHome || targetHomeAsAway) && homeSamples.pace.length < maxGames) homeSamples.pace.push(paceRaw);
        if ((matchesAway || targetAwayAsHome) && awaySamples.pace.length < maxGames) awaySamples.pace.push(paceRaw);
      }
    }
    const mean = (arr) => arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null;
    if (sportCat === "soccer") {
      if (homeSamples.xgFor.length && awaySamples.xgFor.length) {
        const homeFor = mean(homeSamples.xgFor), homeAgainst = mean(homeSamples.xgAgainst);
        const awayFor = mean(awaySamples.xgFor), awayAgainst = mean(awaySamples.xgAgainst);
        const nEff = Math.min(homeSamples.xgFor.length, awaySamples.xgFor.length);
        const weight = clamp(nEff / (nEff + 6), 0, 0.4);
        const soccer = {
          homeXg: 0.5 * (homeFor + awayAgainst),
          awayXg: 0.5 * (awayFor + homeAgainst),
          homeXgFor: homeFor, homeXgAgainst: homeAgainst,
          awayXgFor: awayFor, awayXgAgainst: awayAgainst,
          homeGames: homeSamples.xgFor.length, awayGames: awaySamples.xgFor.length,
          weight, source: "pregame-rolling-xg"
        };
        return { soccer, basketball: null, signature: `soc:${homeFor.toFixed(3)},${homeAgainst.toFixed(3)},${awayFor.toFixed(3)},${awayAgainst.toFixed(3)},${homeSamples.xgFor.length},${awaySamples.xgFor.length}` };
      }
    } else {
      if (homeSamples.pace.length && awaySamples.pace.length) {
        const homePace = mean(homeSamples.pace), awayPace = mean(awaySamples.pace);
        const pace = 0.5 * (homePace + awayPace);
        const nEff = Math.min(homeSamples.pace.length, awaySamples.pace.length);
        const weight = clamp(nEff / (nEff + 6), 0, 0.4);
        const basketball = {
          pace, homePace, awayPace, homeGames: homeSamples.pace.length, awayGames: awaySamples.pace.length,
          weight, source: "pregame-rolling-pace"
        };
        return { soccer: null, basketball, signature: `bb:${homePace.toFixed(2)},${awayPace.toFixed(2)},${homeSamples.pace.length},${awaySamples.pace.length}` };
      }
    }
    return empty;
  }

  function resolveTeamStrengthContext({
    awayName, homeName, sportCat, leagueCode, gameObj, recA, recH, aNorm, hNorm,
    aKey, hKey, isNeutral, rosterScratch, base
  }) {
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
    // Inflate effective Glicko-2 uncertainty early in a season when the rating
    // has only a few games behind it, so thin data cannot create strong confidence.
    const earlyH = Number.isFinite(stH?.games) && stH.games > 0 && stH.games < 6 ? (6 - stH.games) * 20 : 0;
    const earlyA = Number.isFinite(stA?.games) && stA.games > 0 && stA.games < 6 ? (6 - stA.games) * 20 : 0;
    const g2RdH = Math.min(350, g2H.rd + earlyH), g2RdA = Math.min(350, g2A.rd + earlyA);
    const SCALE = 173.7178, phiA = g2RdA / SCALE, phiH = g2RdH / SCALE;
    const gPhi = 1 / Math.sqrt(1 + (3 * (phiA * phiA + phiH * phiH)) / (Math.PI * Math.PI));
    const glickoHomeAdj = isNeutral ? 0 : 0.14;
    const glickoProbHome = clampProb(1 / (1 + Math.exp(-gPhi * (((g2rH - g2rA) / SCALE) + glickoHomeAdj + effAdj.logitAdj * 0.5))));
    const pH = clampProb(featH.pyth), pA = clampProb(featA.pyth);
    const pythProbHome = clampProb((pH - pH * pA) / Math.max(1e-6, pH + pA - 2 * pH * pA));
    const injNetH = (ratingStore.teamInjuries.get(hKey)?.outCount || 0) + 0.5 * (ratingStore.teamInjuries.get(hKey)?.doubtfulCount || 0);
    const injNetA = (ratingStore.teamInjuries.get(aKey)?.outCount || 0) + 0.5 * (ratingStore.teamInjuries.get(aKey)?.doubtfulCount || 0);
    const treeFeats = [(eloH - eloA) / 400, (g2rH - g2rA) / 400, (g2RdA - g2RdH) / 200, featH.atk - featA.atk, pH - pA, featA.def - featH.def, clamp((restH - restA) / 72, -1, 1)];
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
    const marketShrinkWeight = typeof getMarketShrinkWeight === "function" ? getMarketShrinkWeight(ratingStore?.calibration, sportCat) : 0;
    const metaForTotals = typeof getActiveEnsembleWeights === "function" ? getActiveEnsembleWeights(ratingStore?.calibration, sportCat) : null;
    const fittedMktW = metaForTotals && metaForTotals.applied && Number.isFinite(Number(metaForTotals.marketWeight))
      ? clamp(Number(metaForTotals.marketWeight), 0.25, 0.95) : null;
    const liveMktW = fittedMktW !== null
      ? clamp(fittedMktW + 0.08 + 0.18 * marketShrinkWeight, 0.55, 0.94)
      : clamp(0.76 + 0.18 * marketShrinkWeight, 0.55, 0.94);
    const preMktW = fittedMktW !== null
      ? clamp(fittedMktW - 0.05 + 0.20 * marketShrinkWeight, 0.35, 0.90)
      : clamp(0.55 + 0.20 * marketShrinkWeight, 0.35, 0.90);
    let projTotal = /^(basketball|football|baseball|hockey|soccer)$/.test(sportCat)
      ? (hasLivePointTotal ? (liveMktW * mktTotal + (1 - liveMktW) * envTotal * sitMod.totalMult) : (preMktW * mktTotal + (1 - preMktW) * envTotal) * sitMod.totalMult)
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
    const spreadMargin = NaN;
    return {
      stA, stH, histA, histH, wpA, wpH, eloA, eloH, g2A, g2H, g2rA, g2rH,
      rawFeatA, rawFeatH, featA, featH, hfaElo, restH, restA, restAdj, splitH, splitA,
      splitAdj, l10Adj, streakAdj, effAdj, eloProbHome, glickoProbHome, pH, pA, pythProbHome,
      injNetH, injNetA, outWeightH, outWeightA, treeFeats, lgbProbHome, spforgeAdj, spforgeLogitAdj,
      srsH, srsA, srsLogitAdj, staticSigma, baseSigma, rawOu, isRoundOrGamesOu,
      hasLivePointTotal, mktTotal, envTotal, sitMod, projTotal, liveMktW, marketShrinkWeight, propSig, propMarginAdj,
      injMarginAdj, envMargin, spreadMargin
    };
  }

  function resolveTennisModel({ gameObj, leagueCode, effBaseProbHome, glickoProbHome, spforgeLogitAdj, hasBaseProb = true }) {
    const leagueTxt = `${gameObj?.league || leagueCode || ""} ${gameObj?.name || ""}`;
    const calTennis = ratingStore.calibration?.tennis || null;
    const inferred = typeof _SIM.inferTennisFormat === "function"
      ? _SIM.inferTennisFormat({
          league: gameObj?.league || leagueCode || "",
          name: gameObj?.name || "",
          bestOf: gameObj?.bestOf,
          calibration: calTennis,
          surface: gameObj?.surface || gameObj?.courtSurface || gameObj?.venueSurface || "",
          gender: gameObj?.gender || gameObj?.sex || "",
          tour: gameObj?.tour || "",
          tournament: gameObj?.tournament || "",
          eventName: gameObj?.eventName || "",
          note: gameObj?.note || ""
        })
      : null;
    const explicitBestOf = Number(gameObj?.bestOf);
    const isMajorTennis = inferred ? inferred.isMajor : /wimbledon|roland garros|french open|australian open|us open|grand slam/i.test(leagueTxt);
    const isWomenTennis = inferred ? inferred.isWomen : /women|wta/i.test(leagueTxt);
    const isDoubles = Boolean(inferred?.isDoubles);
    // Grand Slam men's matches are Best of 5 when the feed omits bestOf.
    const bestOf5Tennis = inferred ? inferred.bestOf5 : (explicitBestOf === 5 || (explicitBestOf !== 3 && isMajorTennis && !isWomenTennis && !isDoubles));
    const finalSetSuperTb = inferred ? inferred.finalSetSuperTiebreak : !isMajorTennis;
    const serveEdge = inferred && Number.isFinite(Number(inferred.serveEdge)) ? Number(inferred.serveEdge) : 0.07;
    const targetMatchLogit = hasBaseProb
      ? (0.55 * safeLogit(effBaseProbHome) + 0.45 * safeLogit(glickoProbHome) + spforgeLogitAdj * 0.18)
      : (safeLogit(glickoProbHome) + spforgeLogitAdj * 0.18);
    const modelTargetMatchProb = clampProb(sigmoid(targetMatchLogit));
    let targetMatchProb = modelTargetMatchProb;
    let marketShrink = null;
    const readMarket = () => {
      const pairs = [
        [gameObj?.homeMl, gameObj?.awayMl],
        [gameObj?.openHomeMl, gameObj?.openAwayMl],
        [gameObj?.closeHomeMl, gameObj?.closeAwayMl]
      ];
      for (const [hRaw, aRaw] of pairs) {
        const hMl = Number(hRaw), aMl = Number(aRaw);
        if (!Number.isFinite(hMl) || !Number.isFinite(aMl) || hMl === 0 || aMl === 0) continue;
        const impH = hMl > 0 ? 100 / (hMl + 100) : -hMl / (-hMl + 100);
        const impA = aMl > 0 ? 100 / (aMl + 100) : -aMl / (-aMl + 100);
        const sumImp = impH + impA;
        if (!(sumImp > 0)) continue;
        return { fairHome: clampProb(impH / sumImp), overround: Math.max(0, sumImp - 1) };
      }
      return null;
    };
    const market = readMarket();
    if (market) {
      if (typeof shrinkMatchupTowardMarket === "function") {
        marketShrink = shrinkMatchupTowardMarket(modelTargetMatchProb, market.fairHome, {
          overround: market.overround,
          sampleSize: Number(calTennis?.sampleCount) || 0,
          baseMarketWeight: 0.58,
          maxLogitGap: 0.62
        });
        targetMatchProb = marketShrink.blendedProb;
      } else {
        const mktLogit = safeLogit(market.fairHome);
        const rawGap = safeLogit(modelTargetMatchProb) - mktLogit;
        targetMatchProb = clampProb(sigmoid(mktLogit + clamp(0.42 * rawGap, -0.62, 0.62)));
      }
    }
    const tennisChain = (p) => (typeof _SIM.tennisTwoServerMatchProb === "function"
      ? _SIM.tennisTwoServerMatchProb(p, bestOf5Tennis, finalSetSuperTb, serveEdge)
      : tennisMatchProbFromPoint(p, bestOf5Tennis));
    let tLo = 0.001, tHi = 0.999;
    for (let ti = 0; ti < 64; ti++) {
      const mid = 0.5 * (tLo + tHi);
      if (tennisChain(mid) < targetMatchProb) tLo = mid; else tHi = mid;
    }
    const pPointH = 0.5 * (tLo + tHi);
    const tennisDetail = typeof _SIM.tennisTwoServerMatchDetail === "function"
      ? _SIM.tennisTwoServerMatchDetail(pPointH, bestOf5Tennis, finalSetSuperTb, serveEdge)
      : Object.freeze({ pPointHome: pPointH, pSetHome: null, pFinalSetHome: null, pTiebreakHome: null, pMatchHome: tennisChain(pPointH), finalSetSuperTiebreak: finalSetSuperTb, bestOf5: bestOf5Tennis, serveEdge });
    return {
      sportModelProbHome: tennisDetail.pMatchHome,
      tennisDetail,
      formatMeta: {
        isMajor: isMajorTennis, isWomen: isWomenTennis,
        bestOf5: bestOf5Tennis, finalSetSuperTiebreak: finalSetSuperTb,
        serveEdge,
        tour: inferred?.tour ?? null, gender: inferred?.gender ?? null, surface: inferred?.surface ?? null,
        segmentKey: inferred?.segmentKey ?? null, isDoubles,
        priorServeEdge: inferred?.prior?.serveEdge ?? null,
        marketProb: market ? Number(market.fairHome.toFixed(4)) : null,
        marketOverround: market ? Number(market.overround.toFixed(4)) : null,
        marketShrink: marketShrink ? {
          blendedProb: Number(marketShrink.blendedProb.toFixed(5)),
          marketWeight: marketShrink.marketWeight,
          rawLogitGap: marketShrink.rawLogitGap,
          cappedLogitGap: marketShrink.cappedLogitGap,
          wasGapCapped: marketShrink.wasGapCapped
        } : null
      }
    };
  }

  function resolveDcGrid({ sportCat, lamH, lamA, rhoDC, mktTotal, varH, varA, totLine, baseAvg }) {
    if (sportCat === "soccer" || sportCat === "hockey") {
      return dcProbabilities(lamH, lamA, rhoDC, { maxGoals: 9, mktTotal: totLine });
    }
    // Baseball keeps the negative-binomial run grid.
    let pWinH = 0, pTie = 0, pTot = 0, pOverGrid = 0, pPushGrid = 0;
    const cap = 16;
    for (let h = 0; h <= cap; h++) {
      const ph = negBinPMF(h, lamH, varH);
      for (let a = 0; a <= cap; a++) {
        const pa = negBinPMF(a, lamA, varA);
        const cellP = ph * pa;
        pTot += cellP;
        if (h > a) pWinH += cellP; else if (h === a) pTie += cellP;
        if ((h + a) > totLine + 1e-6) pOverGrid += cellP;
        else if (Math.abs((h + a) - totLine) < 1e-6) pPushGrid += cellP;
      }
    }
    const denom = Math.max(1e-9, pTot);
    const overProb = pTot > 0 ? clampProb(pOverGrid / Math.max(1e-6, pTot - pPushGrid)) : null;
    return {
      pWinHome: pWinH / denom, pWinAway: 1 - (pWinH + pTie) / denom, pDraw: pTie / denom,
      pTot, pointsShareHome: clampProb((pWinH + 0.5 * pTie) / denom),
      overProb, underProb: overProb !== null ? clampProb(1 - overProb) : null
    };
  }

  function resolveHockeyBaseballModel({
    sportCat, dcFit, base, hNorm, aNorm, preHome, preAway, isNeutral,
    projTotal, mktTotal, pythProbHome, pH, pA, eloProbHome, spModelCfg
  }) {
    const lambs = dcTeamLambdas({ dcFit, hNorm, aNorm, preHome, preAway, base, isNeutral, sportCat });
    const lamH = lambs.lamH, lamA = lambs.lamA;
    const rhoDC = (lambs.rho !== null && lambs.rho !== undefined && Number.isFinite(Number(lambs.rho)))
      ? Number(lambs.rho)
      : (dcFit?.rho ?? spModelCfg.rhoDefault ?? (sportCat === "soccer" ? -0.11 : -0.06));
    const mcRho = (sportCat === "soccer" || sportCat === "hockey") ? rhoDC : null;
    const nbAlpha = spModelCfg.overdispersionAlpha || 0.14;
    const varH = lamH * (1 + nbAlpha * lamH);
    const varA = lamA * (1 + nbAlpha * lamA);
    const totLine = Number.isFinite(Number(mktTotal)) && Number(mktTotal) > 0 ? Number(mktTotal) : base.avg * 2;
    const grid = resolveDcGrid({ sportCat, lamH, lamA, rhoDC, mktTotal, varH, varA, totLine, baseAvg: base.avg });
    const dcOverProb = Number.isFinite(grid.overProb) ? grid.overProb : null;
    const dcUnderProb = Number.isFinite(grid.underProb) ? grid.underProb : null;
    const pythOrLog5 = sportCat === "baseball" ? log5WinProb(pH, pA) : pythProbHome;
    let sportModelProbHome;
    if (sportCat === "hockey") {
      // NHL 3-on-3 OT + shootout edge tilted by Elo differential and slight home-ice last-change edge.
      // Use the per-sport registry value so the analytic grid and Monte Carlo share one prior.
      const otEdgeCfg = Number(spModelCfg.otHomeEdge);
      const otHomeEdge = Number.isFinite(otEdgeCfg) ? clamp(otEdgeCfg, 0.5, 0.6) : 0.515;
      const otWinHome = clampProb(otHomeEdge + 0.32 * (eloProbHome - 0.5));
      const regOtProb = grid.pWinHome + otWinHome * grid.pDraw;
      sportModelProbHome = clampProb(0.65 * regOtProb + 0.35 * pythOrLog5);
    } else {
      sportModelProbHome = grid.pTot > 0 ? clampProb(0.65 * grid.pointsShareHome + 0.35 * pythOrLog5) : 0.5;
    }
    return { sportModelProbHome, dcLamH: lamH, dcLamA: lamA, mcRho, dcOverProb, dcUnderProb, dcDrawProb: null };
  }

  function resolveSoccerModel({
    gameObj, awayName, homeName, base, simTrials, featH, featA, eloH, eloA,
    g2H, g2A, hfaElo, glickoProbHome, pythProbHome, lamH, lamA, rhoDC,
    mktTotal, projTotal, pythOrLog5
  }) {
    const totLine = Number.isFinite(Number(mktTotal)) && Number(mktTotal) > 0 ? Number(mktTotal) : base.avg * 2;
    const dc = dcProbabilities(lamH, lamA, rhoDC, { maxGoals: 9, mktTotal: totLine });
    const { marbLamH, marbLamA } = marb0r0Lambdas({ featH, featA, baseAvg: base.avg });
    const marb = marb0r0Probabilities(marbLamH, marbLamA);
    const d3Rates = footballd3Lambdas({ pythProbHome, glickoProbHome, projTotal, marbLamH, marbLamA });
    const d3 = footballd3Probabilities(d3Rates.d3LamH, d3Rates.d3LamA);
    const fbSimSoc = simulateFootballSim({
      featH, featA, eloH, eloA, baseAvg: base.avg,
      mktTotal: totLine,
      rho: rhoDC, lamH, lamA,
      trials: simTrials,
      seedKey: `${gameObj?.id || ""}|footballsim|${awayName}@${homeName}`
    });
    const zenSoc = simulateZenGM({
      sportCat: "soccer", featH, featA, eloH, eloA, g2H, g2A, hfaElo,
      mktTotal: totLine,
      rho: rhoDC, lamH, lamA, trials: simTrials,
      seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}`
    });
    const dcDraw = dc.pTot > 0 ? dc.pDraw : clampProb((marb.pDraw + d3.pDraw + (fbSimSoc.pDraw ?? 0)) / 3);
    const dcDrawProb = blendSoccerDraw({
      dcDraw, marbDraw: marb.pDraw, d3Draw: d3.pDraw,
      footballsimDraw: fbSimSoc.pDraw, zenDraw: zenSoc?.pDraw ?? fbSimSoc.pDraw
    });
    const fbSocShare = fbSimSoc.pointsShareHome;
    const zenSocShare = zenSoc?.pointsShareHome ?? fbSocShare;
    const shareBlend = blendSoccerPointsShare({
      dcShareHome: dc.pointsShareHome,
      marbShareHome: marb.pointsShareHome,
      d3ShareHome: d3.pointsShareHome,
      footballsimShareHome: fbSocShare,
      zenShareHome: zenSocShare,
      pythWinProbHome: pythOrLog5,
      drawProb: dcDrawProb
    });
    const soccerModels = {
      homeMetric: "EXPECTED_POINTS_SHARE",
      dcHome: Number((dc.pointsShareHome * 100).toFixed(1)),
      dcDraw: Number((dcDraw * 100).toFixed(1)),
      marbHome: Number((marb.pointsShareHome * 100).toFixed(1)),
      marbDraw: Number((marb.pDraw * 100).toFixed(1)),
      d3Home: Number((d3.pointsShareHome * 100).toFixed(1)),
      d3Draw: Number((d3.pDraw * 100).toFixed(1)),
      footballsimHome: Number((fbSocShare * 100).toFixed(1)),
      footballsimDraw: Number((fbSimSoc.pDraw * 100).toFixed(1)),
      zenHome: Number((zenSocShare * 100).toFixed(1)),
      zenDraw: Number(((zenSoc?.pDraw ?? fbSimSoc.pDraw) * 100).toFixed(1)),
      blendWinHome: Number((shareBlend.winProbHome * 100).toFixed(1)),
      xG: `${fbSimSoc.xGAway}-${fbSimSoc.xGHome}`
    };
    return {
      sportModelProbHome: shareBlend.pointsShareHome,
      soccerModels, dcOverProb: dc.overProb, dcUnderProb: dc.underProb, dcDrawProb
    };
  }

  function resolveBasketballModel({
    featH, featA, base, expectedMargin, isNeutral, restH, restA, hasLivePointTotal,
    mktTotal, envTotal, projTotal, leagueCode, simTrials, gameObj, awayName, homeName,
    eloH, eloA, g2H, g2A, hfaElo, baseSigma, pH, pA, totalMarketWeight = 0.76
  }) {
    // Pace-adjusted Net Efficiency + basket-simulation + ZenGM + Pythagorean Log5
    const b2bCfg = Number(SPORT_MODELS.basketball?.b2bMarginPts);
    const b2bMarginPts = Number.isFinite(b2bCfg) ? b2bCfg : -1.8;
    const b2bPts = (restH <= 30 ? b2bMarginPts : 0) - (restA <= 30 ? b2bMarginPts : 0);
    const netEffMargin = ((featH.atk - featH.def) - (featA.atk - featA.def)) * base.avg * 0.5 + (isNeutral ? 0 : base.homeAdv) + b2bPts;
    const effSimMargin = 0.65 * expectedMargin + 0.35 * netEffMargin;
    const paceFactor = clamp(0.25 * (featH.atk + featH.def + featA.atk + featA.def), 0.90, 1.10);
    const nextProjTotal = hasLivePointTotal ? (totalMarketWeight * mktTotal + (1 - totalMarketWeight) * (envTotal * (0.5 + 0.5 * paceFactor))) : (projTotal * paceFactor);
    const bSim = simulateBasketSim({
      featH, featA, leagueCode, projTotal: nextProjTotal, expectedMargin: effSimMargin, restH, restA,
      trials: simTrials,
      seedKey: `${gameObj?.id || ""}|basketsim|${awayName}@${homeName}`
    });
    const zenB = simulateZenGM({ sportCat: "basketball", featH, featA, eloH, eloA, g2H, g2A, hfaElo, trials: simTrials, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
    const baseBballP = clampProb(0.60 * normalCDF(effSimMargin, 0, baseSigma) + 0.40 * log5WinProb(pH, pA));
    return {
      sportModelProbHome: clampProb(0.55 * baseBballP + 0.28 * bSim.pHome + 0.17 * (zenB ? zenB.pHome : baseBballP)),
      effSimMargin, projTotal: nextProjTotal
    };
  }

  function resolveFootballModel({
    featH, featA, eloH, eloA, leagueCode, projTotal, expectedMargin, simTrials,
    gameObj, awayName, homeName, g2H, g2A, hfaElo, baseSigma, pythProbHome
  }) {
    // fbsimcore drive/play state-machine + ZenGM + Gaussian margin
    const fbCore = simulateFbSimCore({
      featH, featA, eloH, eloA, leagueCode, projTotal, expectedMargin,
      trials: simTrials,
      seedKey: `${gameObj?.id || ""}|fbsimcore|${awayName}@${homeName}`
    });
    const zenF = simulateZenGM({ sportCat: "football", featH, featA, eloH, eloA, g2H, g2A, hfaElo, trials: simTrials, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
    const baseFbP = clampProb(0.65 * normalCDF(expectedMargin, 0, baseSigma) + 0.35 * pythProbHome);
    return clampProb(0.50 * baseFbP + 0.32 * fbCore.pHome + 0.18 * (zenF ? zenF.pHome : baseFbP));
  }

  function resolveOtherModel({
    sportCat, gameObj, effBaseProbHome, glickoProbHome, spforgeLogitAdj, spforgeAdj,
    eloH, eloA, expectedMargin, baseSigma, pythProbHome, hasBaseProb = true
  }) {
    if (sportCat === "racing") {
      // Plackett-Luce pairwise logistic strength (RoPillay / Yamauchi)
      const thH = (eloH - 1500) / 173.7178, thA = (eloA - 1500) / 173.7178;
      const sideProb = sigmoid((thH - thA) + spforgeLogitAdj);
      return hasBaseProb ? blendLogitProbability(effBaseProbHome, sideProb, 0.50) : clampProb(sideProb);
    }
    if (sportCat === "esports") {
      // Bradley-Terry map win prob -> Bo3 / Bo5 series (Downey112/mpl-my-s18-ml-predictor)
      const baseLogit = hasBaseProb
        ? (0.55 * safeLogit(effBaseProbHome) + 0.45 * safeLogit(glickoProbHome))
        : safeLogit(glickoProbHome);
      const pMapH = clampProb(sigmoid(baseLogit + spforgeLogitAdj) * 0.85 + 0.075);
      const isBo5 = Number(gameObj?.bestOf) === 5;
      return Number(gameObj?.bestOf) === 1 ? pMapH : isBo5
        ? clampProb(Math.pow(pMapH, 3) * (1 + 3 * (1 - pMapH) + 6 * Math.pow(1 - pMapH, 2)))
        : clampProb(pMapH * pMapH * (3 - 2 * pMapH));
    }
    if (sportCat === "mma" || sportCat === "boxing") {
      // Symmetric logit differential (tobioj/UFC-MMA-Predictor)
      const baseLogit = hasBaseProb
        ? (0.55 * safeLogit(effBaseProbHome) + 0.45 * safeLogit(glickoProbHome))
        : safeLogit(glickoProbHome);
      return clampProb(sigmoid(baseLogit + spforgeLogitAdj));
    }
    if (sportCat === "golf") {
      // Strokes-Gained normal round differential (abodesy14/stRokes_gained)
      const sgDiff = (hasBaseProb ? safeLogit(effBaseProbHome) * 0.9 : 0) + safeLogit(glickoProbHome) * 1.1 + spforgeAdj * 0.65;
      return clampProb(normalCDF(sgDiff, 0, 2.75));
    }
    return clampProb(0.65 * normalCDF(expectedMargin, 0, baseSigma) + 0.35 * pythProbHome);
  }

  function computeBetBetterAdjustment({ sportCat, aNorm, hNorm, dcDrawProb, sportModelProbHome, baseSigma, srsH, srsA }) {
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
    if (!bbPredMatch) return { bbPredLogitAdj, bbModelUsed };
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
      // BetBetter win probability is converted to points share for soccer.
      const bbTargetShare = sportCat === "soccer" ? soccerPointsFromTwoWay(bbProbNorm, dcDrawProb) : bbProbNorm;
      bbPredLogitAdj = clamp(0.18 * (safeLogit(bbTargetShare) - safeLogit(sportModelProbHome)), -0.35, 0.35);
      bbModelUsed = true;
    } else if (Number.isFinite(bbAwaySc) && Number.isFinite(bbHomeSc) && (bbAwaySc + bbHomeSc) > 0) {
      const bbScoreProbH = clampProb(normalCDF(bbHomeSc - bbAwaySc, 0, baseSigma));
      const bbScoreShare = sportCat === "soccer" ? soccerPointsFromTwoWay(bbScoreProbH, dcDrawProb) : bbScoreProbH;
      bbPredLogitAdj = clamp(0.18 * (safeLogit(bbScoreShare) - safeLogit(sportModelProbHome)), -0.35, 0.35);
      bbModelUsed = true;
    }
    return { bbPredLogitAdj, bbModelUsed };
  }

  function computeProjectedScores({
    sportCat, ensembleHome, ensembleAway, lockedMargin, base, projTotal, rawOu, dcLamH, dcLamA,
    gameObj = null, tennisFormat = null
  }) {
    let rawHome, rawAway, simHomeScore, simAwayScore;
    if (sportCat === "tennis" || sportCat === "esports") {
      const bestOf5 = sportCat === "tennis" && tennisFormat
        ? Boolean(tennisFormat.bestOf5)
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
    return { rawHome, rawAway, simHomeScore, simAwayScore };
  }

  function runEnsembleSimulationForMatchup({ awayName, homeName, sportCat, leagueCode, baseProbHome, spreadNum, gameObj, baseProbIsWinProb = false }) {
    const base = getLeagueScoringBaseline(sportCat, leagueCode);
    const trialPlan = typeof resolveMcTrialBudget === "function"
      ? resolveMcTrialBudget(state.dataSettings?.mcTrials, sportCat, SPORT_MODELS)
      : { simTrials: clamp(Math.round(Number(state.dataSettings?.mcTrials)) || Number(DEFAULT_MC_TRIALS) || 2000, 120, 2000), mcTrials: clamp(Math.round(Number(state.dataSettings?.mcTrials)) || Number(DEFAULT_MC_TRIALS) || 2000, 150, 2000) };
    // Live default 2000-trial budget is far above the Monte Carlo standard
    // error needed for pregame matchup pricing; cap it for interactive syncs
    // while keeping explicit lower user/test budgets unchanged.
    const highDefaultBudget = Number(state.dataSettings?.mcTrials) > 1000;
    const simTrials = highDefaultBudget ? Math.min(trialPlan.simTrials, sportCat === "basketball" ? 160 : 900) : trialPlan.simTrials;
    const mcTrials = highDefaultBudget ? Math.min(trialPlan.mcTrials, 900) : trialPlan.mcTrials;
    const recA = parseRecordWinPct(gameObj?.awayRecord), recH = parseRecordWinPct(gameObj?.homeRecord);
    const parsedSpreadNum = (spreadNum === null || spreadNum === undefined || spreadNum === "") ? NaN : Number(spreadNum);
    const parsedBaseProb = (baseProbHome === null || baseProbHome === undefined || baseProbHome === "") ? NaN : Number(baseProbHome);
    const hasBaseProb = Number.isFinite(parsedBaseProb);
    const effBaseProbHome = hasBaseProb ? clampProb(parsedBaseProb) : 0.53;
    const aNorm = normalizeTeamKey(awayName), hNorm = normalizeTeamKey(homeName);
    const aKey = `${sportCat}:${aNorm}`, hKey = `${sportCat}:${hNorm}`;
    const isNeutral = Boolean(gameObj?.neutralSite);
    const rosterScratch = typeof computeRosterScratchEloDelta === "function"
      ? computeRosterScratchEloDelta(sportCat, awayName, homeName)
      : { eloDeltaHome: 0, spreadDeltaHome: 0, awayScratches: 0, homeScratches: 0 };
    const pregameAdv = computePregameRollingAdvanced({ awayName, homeName, sportCat, leagueCode, gameObj, scores: state.scores });
    const simCacheKey = buildMatchupCacheKey({
      sportCat, leagueCode, aNorm, hNorm, isNeutral, parsedBaseProb, baseProbIsWinProb,
      parsedSpreadNum, gameObj, simTrials, mcTrials, rosterScratch, pregameAdv
    });
    if (matchupSimCache.has(simCacheKey)) {
      _cacheStats.hits++;
      return matchupSimCache.get(simCacheKey);
    }
    _cacheStats.misses++;

    const teamCtx = resolveTeamStrengthContext({
      awayName, homeName, sportCat, leagueCode, gameObj, recA, recH, aNorm, hNorm,
      aKey, hKey, isNeutral, rosterScratch, base
    });
    const {
      featH, featA, eloH, eloA, g2H, g2A, hfaElo, restH, restA, restAdj, eloProbHome, glickoProbHome,
      pH, pA, pythProbHome, lgbProbHome, spforgeAdj, spforgeLogitAdj, srsH, srsA, srsLogitAdj,
      baseSigma, rawOu, hasLivePointTotal, mktTotal, envTotal, sitMod, projTotal
    } = teamCtx;
    // Margin with the parsed spread anchor.
    const spreadAnchorMargin = Number.isFinite(parsedSpreadNum) ? -parsedSpreadNum : probit(effBaseProbHome) * baseSigma;
    const lockedExpectedMargin = Number((Number.isFinite(parsedSpreadNum) ? (0.62 * spreadAnchorMargin + 0.38 * teamCtx.envMargin) : teamCtx.envMargin).toFixed(2));
    const preHome = Math.max(base.minTeam, (projTotal + lockedExpectedMargin) * 0.5);
    const preAway = Math.max(base.minTeam, (projTotal - lockedExpectedMargin) * 0.5);

    let sportModelProbHome, dcLamH = null, dcLamA = null, mcRho = null, dcOverProb = null, dcUnderProb = null, dcDrawProb = null, soccerModels = null, tennisDetail = null;
    let effSimMargin = lockedExpectedMargin, simProjTotal = projTotal, tennisFormat = null;
    const richInputsUsed = { soccerExpectedGoals: false, basketballPlayByPlay: false, xgSource: null, source: null, gamesUsed: null, pregameOnly: true };

    if (sportCat === "tennis") {
      const tennis = resolveTennisModel({ gameObj, leagueCode, effBaseProbHome, glickoProbHome, spforgeLogitAdj, hasBaseProb });
      sportModelProbHome = tennis.sportModelProbHome;
      tennisDetail = tennis.tennisDetail;
      tennisFormat = tennis.formatMeta;
    } else if (sportCat === "racing" || sportCat === "esports" || sportCat === "mma" || sportCat === "boxing" || sportCat === "golf") {
      sportModelProbHome = resolveOtherModel({
        sportCat, gameObj, effBaseProbHome, glickoProbHome, spforgeLogitAdj, spforgeAdj,
        eloH, eloA, expectedMargin: lockedExpectedMargin, baseSigma, pythProbHome, hasBaseProb
      });
    } else if (sportCat === "soccer" || sportCat === "hockey" || sportCat === "baseball") {
      const dcFit = (sportCat === "soccer" || sportCat === "hockey") ? (ratingStore.dcParams?.[sportCat] || fitDixonColesForSport(sportCat, state.scores)) : null;
      const spModelCfg = SPORT_MODELS[sportCat] || {};
      if (sportCat === "soccer") {
        const lambs = dcTeamLambdas({
          dcFit, hNorm, aNorm, preHome, preAway, base, isNeutral, sportCat,
          leagueKey: gameObj?.league || leagueCode || ""
        });
        dcLamH = lambs.lamH; dcLamA = lambs.lamA;
        const preSoccer = pregameAdv.soccer;
        if (preSoccer && preSoccer.weight > 0) {
          // Blend prior completed-game rolling xG (never this game's boxscore) into Dixon-Coles lambdas.
          const w = preSoccer.weight;
          dcLamH = clamp((1 - w) * dcLamH + w * preSoccer.homeXg, 0.2, 4.2);
          dcLamA = clamp((1 - w) * dcLamA + w * preSoccer.awayXg, 0.2, 4.2);
          richInputsUsed.soccerExpectedGoals = true;
          richInputsUsed.xgSource = "ESPN prior-game boxscores (rolling)";
          richInputsUsed.gamesUsed = { home: preSoccer.homeGames, away: preSoccer.awayGames };
          richInputsUsed.xgWeight = Number(w.toFixed(4));
          richInputsUsed.source = "soccer-pregame-rolling-xg";
        }
        const rhoDC = (lambs.rho !== null && lambs.rho !== undefined && Number.isFinite(Number(lambs.rho)))
          ? Number(lambs.rho)
          : (dcFit?.rho ?? spModelCfg.rhoDefault ?? -0.11);
        mcRho = rhoDC;
        const pythOrLog5 = pythProbHome;
        const soccer = resolveSoccerModel({
          gameObj, awayName, homeName, base, simTrials, featH, featA, eloH, eloA,
          g2H, g2A, hfaElo, glickoProbHome, pythProbHome,
          lamH: dcLamH, lamA: dcLamA, rhoDC, mktTotal, projTotal, pythOrLog5
        });
        sportModelProbHome = soccer.sportModelProbHome;
        soccerModels = soccer.soccerModels;
        dcOverProb = soccer.dcOverProb;
        dcUnderProb = soccer.dcUnderProb;
        dcDrawProb = soccer.dcDrawProb;
      } else {
        const hb = resolveHockeyBaseballModel({
          sportCat, dcFit, base, hNorm, aNorm, preHome, preAway, isNeutral,
          projTotal, mktTotal, pythProbHome, pH, pA, eloProbHome, spModelCfg
        });
        sportModelProbHome = hb.sportModelProbHome;
        dcLamH = hb.dcLamH; dcLamA = hb.dcLamA; mcRho = hb.mcRho;
        dcOverProb = hb.dcOverProb; dcUnderProb = hb.dcUnderProb; dcDrawProb = hb.dcDrawProb;
      }
    } else if (sportCat === "basketball") {
      const bb = resolveBasketballModel({
        featH, featA, base, expectedMargin: lockedExpectedMargin, isNeutral, restH, restA,
        hasLivePointTotal, mktTotal, envTotal, projTotal, leagueCode, simTrials, gameObj,
        awayName, homeName, eloH, eloA, g2H, g2A, hfaElo, baseSigma, pH, pA,
        totalMarketWeight: teamCtx.liveMktW
      });
      sportModelProbHome = bb.sportModelProbHome;
      effSimMargin = bb.effSimMargin;
      simProjTotal = bb.projTotal;
      const preBb = pregameAdv.basketball;
      if (preBb && preBb.weight > 0) {
        // Prior completed-game pace (never this game's play-by-play) shifts the projected total modestly.
        const shift = clamp((preBb.pace / 100 - 1) * preBb.weight * 0.5, -0.06, 0.06);
        simProjTotal = clamp(simProjTotal * (1 + shift), Math.max(120, simProjTotal * 0.80), Math.min(320, simProjTotal * 1.20));
        richInputsUsed.basketballPlayByPlay = true;
        richInputsUsed.gamesUsed = { home: preBb.homeGames, away: preBb.awayGames };
        richInputsUsed.paceWeight = Number(preBb.weight.toFixed(4));
        richInputsUsed.source = "basketball-pregame-rolling-pace";
      }
    } else if (sportCat === "football") {
      sportModelProbHome = resolveFootballModel({
        featH, featA, eloH, eloA, leagueCode, projTotal, expectedMargin: lockedExpectedMargin,
        simTrials, gameObj, awayName, homeName, g2H, g2A, hfaElo, baseSigma, pythProbHome
      });
    } else {
      sportModelProbHome = resolveOtherModel({
        sportCat, gameObj, effBaseProbHome, glickoProbHome, spforgeLogitAdj, spforgeAdj,
        eloH, eloA, expectedMargin: lockedExpectedMargin, baseSigma, pythProbHome, hasBaseProb
      });
    }
    if (sportCat === "baseball" || sportCat === "hockey") {
      const zenOther = simulateZenGM({ sportCat, featH, featA, eloH, eloA, g2H, g2A, hfaElo, trials: simTrials, seedKey: `${gameObj?.id || ""}|zengm|${awayName}@${homeName}` });
      if (zenOther) sportModelProbHome = clampProb(0.82 * sportModelProbHome + 0.18 * zenOther.pHome);
    }

    const mcGameSim = runGameMonteCarloSimulator({
      awayName, homeName, sportCat, leagueCode,
      projTotal: simProjTotal, expectedMargin: effSimMargin, baseSigma,
      lamH: dcLamH, lamA: dcLamA, rho: mcRho,
      spreadNum: parsedSpreadNum, mktTotal,
      trials: mcTrials,
      seedKey: `${gameObj?.id || ""}|${sportCat}|${awayName}@${homeName}`
    });
    const metaShrinkW = typeof getMarketShrinkWeight === "function" ? getMarketShrinkWeight(ratingStore?.calibration, sportCat) : 0;
    const activeMetaW = typeof getActiveEnsembleWeights === "function" ? getActiveEnsembleWeights(ratingStore?.calibration, sportCat) : null;
    if (mcGameSim) {
      // Soccer model blends use expected points share; other sports use win probability.
      const mcModelProb = sportCat === "soccer" && Number.isFinite(Number(mcGameSim.mcPointsShareHome))
        ? Number(mcGameSim.mcPointsShareHome)
        : mcGameSim.mcWinProbHome;
      const metaMcWeight = activeMetaW && activeMetaW.applied ? Number(activeMetaW.mcBlendWeight) : 0.35;
      const mcWeight = clamp((Number.isFinite(metaMcWeight) ? metaMcWeight : 0.35) * (1 - 0.35 * metaShrinkW), 0.15, 0.55);
      sportModelProbHome = blendLogitProbability(sportModelProbHome, mcModelProb, mcWeight);
      if (sportCat === "soccer" && soccerModels) {
        soccerModels.mcHome = Number((Number(mcModelProb) * 100).toFixed(1));
        soccerModels.mcWinHome = Number((Number(mcGameSim.mcWinProbHome) * 100).toFixed(1));
        soccerModels.mcDraw = Number((Number(mcGameSim.mcDrawProb) * 100).toFixed(1));
      }
      if (dcOverProb === null && Number.isFinite(mcGameSim.mcOverProb)) {
        dcOverProb = mcGameSim.mcOverProb;
        dcUnderProb = clampProb(1 - dcOverProb);
      }
    }

    const empW = getEmpiricalWeights();
    // Soccer uses an expected-points-share target. LGB win probability is
    // converted to the same scale. When an out-of-sample meta model is active,
    // use its fitted Elo/Glicko/Pythagorean weights instead of static priors.
    const soccerDrawForShare = sportCat === "soccer" && Number.isFinite(dcDrawProb) ? dcDrawProb : 0;
    const lgbShareHome = sportCat === "soccer" ? soccerPointsFromWin(lgbProbHome, soccerDrawForShare) : lgbProbHome;
    const useMetaWeights = Boolean(activeMetaW && activeMetaW.applied && Array.isArray(activeMetaW.weights) && activeMetaW.weights.length >= 3);
    const wElo = useMetaWeights ? activeMetaW.weights[0] : empW.wElo;
    const wGlicko = useMetaWeights ? activeMetaW.weights[1] : empW.wGlicko;
    const wThird = useMetaWeights ? activeMetaW.weights[2] : empW.wLgb;
    const thirdShareHome = useMetaWeights
      ? (sportCat === "soccer" ? soccerPointsFromWin(pythProbHome, soccerDrawForShare) : pythProbHome)
      : lgbShareHome;
    const ratingComposite = clampProb(1 / (1 + Math.exp(-(wElo * safeLogit(eloProbHome) + wGlicko * safeLogit(glickoProbHome) + wThird * safeLogit(thirdShareHome)))));
    const bb = computeBetBetterAdjustment({ sportCat, aNorm, hNorm, dcDrawProb, sportModelProbHome, baseSigma, srsH, srsA });
    const bbPredLogitAdj = bb.bbPredLogitAdj, bbModelUsed = bb.bbModelUsed;

    const outerW = getOuterBlendWeights(sportCat, Number.isFinite(parsedSpreadNum) || Number.isFinite(parsedBaseProb));
    const effectiveBaseW = clamp(outerW.wBase + (1 - outerW.wBase) * 0.65 * metaShrinkW, outerW.wBase, 0.90);
    const modelWeightSum = Math.max(1e-6, outerW.wRating + outerW.wSport);
    const modelOnlyRaw = clampProb(1 / (1 + Math.exp(-((outerW.wRating / modelWeightSum) * safeLogit(ratingComposite) + (outerW.wSport / modelWeightSum) * safeLogit(sportModelProbHome) + 0.15 * srsLogitAdj + bbPredLogitAdj + sitMod.logitAdj))));
    const modelCalibrated = calibrateProbability(modelOnlyRaw, sportCat);
    const baseForEnsemble = hasBaseProb
      ? (sportCat === "soccer" && baseProbIsWinProb ? soccerPointsFromTwoWay(effBaseProbHome, dcDrawProb) : effBaseProbHome)
      : null;
    const ensembleHome = baseForEnsemble !== null
      ? clampProb(1 / (1 + Math.exp(-(effectiveBaseW * safeLogit(baseForEnsemble) + (1 - effectiveBaseW) * safeLogit(modelCalibrated)))))
      : modelCalibrated;
    const ensembleAway = clampProb(1 - ensembleHome);

    // Lock expectedMargin & projected scores to final calibrated ensemble probability + spread anchor.
    // For soccer, ensembleHome is an expected points share; probit is a strength-to-margin link here.
    const probImpliedMargin = probit(ensembleHome) * baseSigma;
    const lockedMargin = Number((Number.isFinite(parsedSpreadNum) ? (0.55 * probImpliedMargin + 0.45 * lockedExpectedMargin) : probImpliedMargin).toFixed(2));
    const scores = computeProjectedScores({
      sportCat, ensembleHome, ensembleAway, lockedMargin, base, projTotal: simProjTotal,
      rawOu, dcLamH, dcLamA, gameObj, tennisFormat
    });

    const subModels = hasBaseProb ? [effBaseProbHome, eloProbHome, glickoProbHome, lgbProbHome, sportModelProbHome] : [eloProbHome, glickoProbHome, lgbProbHome, sportModelProbHome];
    const modelComponents = [eloProbHome, glickoProbHome, lgbProbHome, sportModelProbHome];
    const modelDispersion = Math.sqrt(modelComponents.reduce((acc, p) => acc + Math.pow(p - ensembleHome, 2), 0) / modelComponents.length);
    const posteriorSd = Number(clamp(Math.max(0.02, modelDispersion), 0.02, 0.20).toFixed(4));
    const favoredHome = ensembleHome >= 0.5;
    const aligned = subModels.filter(p => (p >= 0.5) === favoredHome).length;
    const dispersion = Math.sqrt(subModels.reduce((acc, p) => acc + Math.pow(p - ensembleHome, 2), 0) / subModels.length);
    const empConf = getEmpiricalBinConfidence(ensembleHome);
    const modelPct = Number(clamp(0.65 * empConf + 0.35 * ((aligned / subModels.length) * 100 - dispersion * 30), 50, 99).toFixed(1));
    const favoredSide = ensembleHome >= 0.5 ? "home" : "away";

    const simResult = {
      hasLivePointTotal, totalSource: hasLivePointTotal ? "BOOK" : "BASELINE_ESTIMATE",
      simAwayScore: scores.simAwayScore, simHomeScore: scores.simHomeScore,
      rawAway: scores.rawAway, rawHome: scores.rawHome,
      expectedMargin: lockedMargin, marginSigma: baseSigma, rosterScratch, mktTotal, restH, restA, restAdj,
      totalSigma: base.totalSigma,       probHome: ensembleHome, probAway: ensembleAway,
      modelOnlyProbHome: modelCalibrated, posteriorSd, pregameRichInputs: pregameAdv.signature,
      richInputsUsed,
      probHomeSemantics: sportCat === "soccer" ? "EXPECTED_POINTS_SHARE" : "WIN_PROBABILITY",
      dcOverProb, dcUnderProb, dcDrawProb, soccerModels, tennis: tennisDetail, tennisFormat,
      bbModelUsed, mcGameSim, situational: sitMod, modelPct, favoredSide,
      modelFamily: (SPORT_MODELS[sportCat] || SPORT_MODELS.other).family
    };
    matchupSimCache.set(simCacheKey, simResult);
    return simResult;
  }

    const qmcSrc = (_SIM && typeof _SIM.createHaltonQmcSampler === "function")
      ? _SIM
      : (typeof globalThis !== "undefined" ? globalThis.HaltonQmcEngine : null);
    const qmcExports = (qmcSrc && typeof qmcSrc.createHaltonQmcSampler === "function")
      ? {
        radicalInverse: qmcSrc.radicalInverse,
        acklamNormalQuantile: qmcSrc.acklamNormalQuantile,
        createHaltonQmcSampler: qmcSrc.createHaltonQmcSampler
      }
      : {};
    return Object.freeze({
      simulateFootballSim,
      simulateFbSimCore,
      simulateBasketSim,
      simulateZenGM,
      runGameMonteCarloSimulator,
      computeSituationalModifiers,
      runEnsembleSimulationForMatchup,
      resetSignatureCache,
      ...qmcExports
    });
  }

  return Object.freeze({ createSimulation });
});
