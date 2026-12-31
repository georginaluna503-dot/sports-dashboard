/* ═══════════════════════════════════════════════════════════════════════
 * app-renderers-betbetter.js — BetBetter Page Renderer (UMD)
 * Domain renderer split from app-renderers.js. Host access and shared helpers
 * come from renderer-core.js; app-renderers.js composes the public API.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./renderer-core.js"));
  } else {
    root.AppRenderersBetBetter = factory(root.RendererCore);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(core) {
  "use strict";
  const { getState, getQE, escapeHtml, hasNum, numOrNull, cmpNumDir, pctText, fmtGameDateTime, fmtOdds, fmtSpread, getGameTimeMs, getAllEspnLeagues, getSportConfig, clamp, clampProb, probToAmerican, blendLogitProbability, calibrateProbability, getEmpiricalBinConfidence, getEloState, getTeamFeature, normalizeTeamKey, canonicalTeamKey, teamsMatchFuzzy, parseRecordWinPct, buildScoreLookupIndex, isGameConcluded, isPropGameConcluded, resolveGameTimestampForProp, infoBtnGame, infoBtnProp, applyChartTheme, formatPlayRecBadge, setText, betBetterPredictionsInScope } = core;

  let chartBbProbOutcome = null;
  const bbDisplayPlayer = (p) => {
    const player = String(p?.player || "").trim();
    if (player) return player;
    const sel = String(p?.selection || "").trim();
    const m = sel.match(/^(.+?)\s+(?:OVER|UNDER)\s+(?:Yes|No|\d+(?:\.\d+)?\+?)\s+.*$/i);
    return m ? m[1].trim() : (sel || "—");
  };
  const bbDisplayMarket = (p) => String(p?.market || "").trim() || "Prop";
  const bbShortVerdict = (p) => {
    const s = String(p?.bbVerdict || "").trim();
    return s && s.length <= 32 && !/[.!?]\s/.test(s) ? s : "";
  };

  function buildBetBetterGamesView(evaluatedMarkets) {
    evaluatedMarkets = Array.isArray(evaluatedMarkets) ? evaluatedMarkets : [];
    const state = getState(), ratingStore = getQE().ratingStore;
    const q = (state.filters.bbSearch || "").toLowerCase();
    const sigF = state.filters.bbSignal || "ALL";
    const matchScope = (sp, lg) => {
      if (state.sportCat !== "all" && sp !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(lg || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      return true;
    };

    const rows = [];
    const marketsBySport = new Map();
    for (const m of evaluatedMarkets) {
      if (!m || !m.sport) continue;
      if (!marketsBySport.has(m.sport)) marketsBySport.set(m.sport, []);
      marketsBySport.get(m.sport).push(m);
    }
    const scopedPreds = betBetterPredictionsInScope(state.betBetterPredictions || [], state, state.scores || []);
    const livePreds = scopedPreds.filter(p => matchScope(p.sportCat, p.league));
    for (const p of livePreds) {
      let away = p.away || p.away_team || p.visitor || "";
      let home = p.home || p.home_team || "";
      if ((!away || !home) && (p.game || p.matchup)) {
        const parts = String(p.game || p.matchup).split(/\s+(?:@|vs\.?)\s+/i);
        if (parts.length === 2) { away = parts[0].trim(); home = parts[1].trim(); }
      }
      const matchup = (away && home) ? `${away} @ ${home}` : (p.matchup || p.game || p.team || "Matchup");
      let isSwapped = false;
      const linked = (marketsBySport.get(p.sportCat) || []).find(m => {
        if (m.sport !== p.sportCat) return false;
        if (away && home) {
          if (teamsMatchFuzzy(m.homeFull || m.home, home) && teamsMatchFuzzy(m.awayFull || m.away, away)) {
            isSwapped = false;
            return true;
          }
          if (teamsMatchFuzzy(m.homeFull || m.home, away) && teamsMatchFuzzy(m.awayFull || m.away, home)) {
            isSwapped = true;
            return true;
          }
          return false;
        }
        return (home && teamsMatchFuzzy(m.homeFull || m.home, home)) || (away && teamsMatchFuzzy(m.awayFull || m.away, away));
      });
      if (linked && isGameConcluded(linked)) continue;
      const startTs = linked?.startTimestamp || getGameTimeMs(p, 0);
      if (!linked && startTs > 0 && startTs < Date.now() - 6 * 3600 * 1000) continue;

      const displayAway = linked ? (linked.awayFull || linked.away) : away;
      const displayHome = linked ? (linked.homeFull || linked.home) : home;
      const displayMatchup = (displayAway && displayHome) ? `${displayAway} @ ${displayHome}` : matchup;

      let aSc = parseFloat(p.away_score ?? p.predicted_away ?? p.away_proj);
      let hSc = parseFloat(p.home_score ?? p.predicted_home ?? p.home_proj);
      if (isSwapped) { const tmp = aSc; aSc = hSc; hSc = tmp; }
      if (linked?.sim) {
        aSc = Number.isFinite(aSc) ? Number((0.45 * aSc + 0.55 * Number(linked.sim.simAwayScore)).toFixed(p.sportCat === "soccer" ? 1 : 0)) : linked.sim.simAwayScore;
        hSc = Number.isFinite(hSc) ? Number((0.45 * hSc + 0.55 * Number(linked.sim.simHomeScore)).toFixed(p.sportCat === "soccer" ? 1 : 0)) : linked.sim.simHomeScore;
      }
      if (p.sportCat === "soccer") {
        if (Number.isFinite(aSc)) aSc = Number(clamp(aSc, 0.2, 4.2).toFixed(1));
        if (Number.isFinite(hSc)) hSc = Number(clamp(hSc, 0.2, 4.2).toFixed(1));
      }
      const parsedBbProb = parseFloat(p.win_prob ?? p.prob);
      const linkedMlProb = (linked && !linked.missingModelData) ? numOrNull(linked.mlRecProb) : null;
      let rawMlProb = (Number.isFinite(parsedBbProb) && parsedBbProb > 0)
        ? (parsedBbProb > 1 ? parsedBbProb / 100 : parsedBbProb)
        : linkedMlProb;
      if (linked && rawMlProb !== null && Number.isFinite(parsedBbProb) && parsedBbProb > 0) {
        const pPick = p.team || p.pick || "";
        if (pPick && linked.mlRecTeam && !teamsMatchFuzzy(pPick, linked.mlRecTeam)) {
          if (teamsMatchFuzzy(pPick, displayAway) || teamsMatchFuzzy(pPick, displayHome)) {
            rawMlProb = 1 - rawMlProb;
          }
        }
      }
      const bbCalProb = rawMlProb !== null ? calibrateProbability(clampProb(rawMlProb), p.sportCat) : null;
      const normProb = (linkedMlProb !== null && bbCalProb !== null)
        ? blendLogitProbability(linkedMlProb, bbCalProb, 0.40)
        : (bbCalProb !== null ? bbCalProb : linkedMlProb);
      const edgeNum = parseFloat(p.edge ?? p.ev);
      const linkedEdge = (linked && hasNum(linked.bestEdgePct) && Number(linked.bestEdgePct) > -90) ? Number(linked.bestEdgePct) : null;
      let effEdge = null;
      if (normProb !== null) {
        if (linked && hasNum(linked.mlNoVig)) {
          const probEdge = (normProb - Number(linked.mlNoVig)) * 100;
          const secondaryEdge = Number.isFinite(edgeNum) ? edgeNum : linkedEdge;
          effEdge = Number((secondaryEdge !== null ? probEdge * 0.6 + secondaryEdge * 0.4 : probEdge).toFixed(1));
        } else if (Number.isFinite(edgeNum)) {
          effEdge = Number(edgeNum.toFixed(1));
        }
      }
      const empHit = normProb !== null ? getEmpiricalBinConfidence(normProb) : null;
      const hitRate = empHit !== null && normProb !== null ? Math.min(empHit, clampProb(normProb) * 100) : empHit;
      const hNorm = canonicalTeamKey(displayHome), aNorm = canonicalTeamKey(displayAway);
      const srsH = (ratingStore.betBetterSrs?.get(`${p.sportCat}:${String(p.league || "").toUpperCase()}:${hNorm}`) ?? ratingStore.betBetterSrs?.get(`${p.sportCat}:${hNorm}`))?.rating;
      const srsA = (ratingStore.betBetterSrs?.get(`${p.sportCat}:${String(p.league || "").toUpperCase()}:${aNorm}`) ?? ratingStore.betBetterSrs?.get(`${p.sportCat}:${aNorm}`))?.rating;
      const srsDiff = (Number.isFinite(srsH) && Number.isFinite(srsA)) ? Number((srsH - srsA).toFixed(2)) : null;
      const linkedHomeMl = (linked && !linked.missingModelData) ? numOrNull(linked.mlHomeProb) : null;
      const linkedAwayMl = (linked && !linked.missingModelData) ? numOrNull(linked.mlAwayProb) : null;
      const pickIsAway = Boolean(p.team && teamsMatchFuzzy(p.team, displayAway));
      const mlHomeProb = linkedHomeMl !== null ? linkedHomeMl : (normProb !== null ? (p.team ? (pickIsAway ? 1 - normProb : normProb) : normProb) : null);
      const mlAwayProb = linkedAwayMl !== null ? linkedAwayMl : (mlHomeProb !== null ? 1 - mlHomeProb : null);
      const mlIsDraw = Boolean(linked && linked.mlRecSide === "DRAW");
      const mlTeam = (mlHomeProb !== null && mlAwayProb !== null)
        ? (mlIsDraw ? "DRAW" : (mlHomeProb >= mlAwayProb ? displayHome : displayAway))
        : (linked?.mlRecTeam || p.team || displayHome || "Pick");
      const mlProb = (mlHomeProb !== null && mlAwayProb !== null) ? Math.max(mlHomeProb, mlAwayProb) : (mlHomeProb ?? mlAwayProb);
      const linkedMlMarket = Boolean(linked && hasNum(linked.effHomeMl) && hasNum(linked.effAwayMl));
      const mlMarketHome = linkedMlMarket ? numOrNull(linked.effNvHome) : null;
      const mlMarketAway = linkedMlMarket ? numOrNull(linked.effNvAway) : null;
      const spLineVal = linked ? numOrNull(linked.effHomeSpread) : null;
      const spModelHome = (linked && !linked.missingModelData) ? (numOrNull(linked.spModelHomeCov) ?? numOrNull(linked.spHomeCov)) : null;
      const spModelAway = (linked && !linked.missingModelData) ? (numOrNull(linked.spModelAwayCov) ?? numOrNull(linked.spAwayCov)) : null;
      const spMarketHome = linked ? numOrNull(linked.spMarketHomeCov) : null;
      const spMarketAway = linked ? numOrNull(linked.spMarketAwayCov) : null;
      const spFinalHome = (linked && !linked.missingModelData) ? (numOrNull(linked.spHomeCov) ?? spModelHome ?? spMarketHome) : null;
      const spFinalAway = (linked && !linked.missingModelData) ? (numOrNull(linked.spAwayCov) ?? spModelAway ?? spMarketAway) : null;
      const spHasProb = spLineVal !== null && (spFinalHome !== null || spFinalAway !== null);
      const spHomeFav = spFinalHome !== null && (spFinalAway === null || spFinalHome >= spFinalAway);
      const spLine = spHasProb ? (spHomeFav ? spLineVal : -spLineVal) : null;
      const spProb = spHasProb ? (spHomeFav ? spFinalHome : spFinalAway) : null;
      const spModelProb = spHasProb ? (spHomeFav ? spModelHome : spModelAway) : null;
      const spMktProb = spHasProb ? (spHomeFav ? spMarketHome : spMarketAway) : null;
      const spTeam = spHasProb ? (spHomeFav ? displayHome : displayAway) : "";
      const spreadTxt = spHasProb ? `${spTeam} ${fmtSpread(spLine)} · Model ${pctText(spModelProb)} · Mkt ${pctText(spMktProb)}` : (p.spread || "—");
      const totalTxt = linked
        ? (linked.sim?.mktTotal
          ? (linked.totalIsEstimate ? `No O/U (EST ${linked.sim.mktTotal})` : (hasNum(linked.gameOuProb) && linked.gameOuSide ? `O/U ${linked.sim.mktTotal}: ${linked.gameOuSide} ${pctText(linked.gameOuProb)}` : `O/U ${linked.sim.mktTotal}`))
          : "—")
        : (p.total ? `O/U ${p.total}` : "—");
      const pickTxt = (mlHomeProb !== null && mlAwayProb !== null)
        ? `Win: ${mlIsDraw ? "DRAW" : (mlHomeProb >= mlAwayProb ? displayHome : displayAway)} (${pctText(Math.max(mlHomeProb, mlAwayProb))})${linked && linked.sport === "soccer" && hasNum(linked.mlDrawProb) ? ` · Draw ${pctText(linked.mlDrawProb)}` : ""}`
        : `Win: ${p.team || displayHome || "—"} (—)`;

      rows.push({
        gameId: linked?.id || "",
        league: p.league || linked?.league || "",
        matchup: displayMatchup,
        startTimestamp: startTs > 0 ? startTs : Number.MAX_SAFE_INTEGER,
        gameDateTime: linked?.gameDateTime || (startTs > 0 ? fmtGameDateTime(startTs) : (p.game_time || p.date || "Upcoming")),
        awayScore: Number.isFinite(aSc) ? aSc : "—",
        homeScore: Number.isFinite(hSc) ? hSc : "—",
        awayName: linked?.away || away || "Away",
        homeName: linked?.home || home || "Home",
        awayMl: linked?.awayMl ?? p.away_ml ?? null,
        homeMl: linked?.homeMl ?? p.home_ml ?? null,
        sport: p.sportCat || linked?.sport || "",
        mlAwayProb,
        mlHomeProb,
        mlDrawProb: linked?.mlDrawProb ?? null,
        mlTeam,
        mlIsUnderdogPlay: false,
        mlProb,
        mlMarketHome,
        mlMarketAway,
        spRecTeam: spTeam,
        spRecLine: spLine,
        spProb,
        spModelProb,
        spMktProb,
        spreadTxt,
        totalVal: linked?.sim?.mktTotal ?? (parseFloat(p.total) || null),
        ouSide: linked?.gameOuSide ?? null,
        ouProb: linked?.gameOuProb ?? null,
        totalTxt,
        pickTxt,
        hitRate,
        edgePct: effEdge,
        srsDiff,
        isLiveBb: true
      });
    }

    if (!rows.length) {
      for (const m of evaluatedMarkets) {
        if (!matchScope(m.sport, m.league)) continue;
        const hNorm = canonicalTeamKey(m.homeFull || m.home), aNorm = canonicalTeamKey(m.awayFull || m.away);
        const srsH = (ratingStore.betBetterSrs?.get(`${m.sport}:${String(m.league || "").toUpperCase()}:${hNorm}`) ?? ratingStore.betBetterSrs?.get(`${m.sport}:${hNorm}`))?.rating;
        const srsA = (ratingStore.betBetterSrs?.get(`${m.sport}:${String(m.league || "").toUpperCase()}:${aNorm}`) ?? ratingStore.betBetterSrs?.get(`${m.sport}:${aNorm}`))?.rating;
        const srsDiff = (Number.isFinite(srsH) && Number.isFinite(srsA)) ? Number((srsH - srsA).toFixed(2)) : null;
        const mlRec = m.missingModelData ? null : numOrNull(m.mlRecProb);
        const mlHomeProb = m.missingModelData ? null : (numOrNull(m.mlHomeProb) ?? mlRec);
        const mlAwayProb = m.missingModelData ? null : (numOrNull(m.mlAwayProb) ?? (mlRec !== null ? 1 - mlRec : null));
        const mlProb = (mlHomeProb !== null || mlAwayProb !== null) ? Math.max(mlHomeProb ?? -1, mlAwayProb ?? -1) : null;
        const mlTeam = (mlHomeProb !== null && mlAwayProb !== null) ? (mlHomeProb >= mlAwayProb ? m.home : m.away) : (m.mlRecTeam || "—");
        const hasMlPrices = hasNum(m.effAwayMl) && hasNum(m.effHomeMl);
        const mlMarketHome = hasMlPrices ? numOrNull(m.effNvHome) : null;
        const mlMarketAway = hasMlPrices ? numOrNull(m.effNvAway) : null;
        const spLineVal = numOrNull(m.effHomeSpread);
        const spModelHome = m.missingModelData ? null : (numOrNull(m.spModelHomeCov) ?? numOrNull(m.spHomeCov));
        const spModelAway = m.missingModelData ? null : (numOrNull(m.spModelAwayCov) ?? numOrNull(m.spAwayCov));
        const spMarketHome = numOrNull(m.spMarketHomeCov);
        const spMarketAway = numOrNull(m.spMarketAwayCov);
        const spFinalHome = m.missingModelData ? null : (numOrNull(m.spHomeCov) ?? spModelHome ?? spMarketHome);
        const spFinalAway = m.missingModelData ? null : (numOrNull(m.spAwayCov) ?? spModelAway ?? spMarketAway);
        const spHasProb = spLineVal !== null && (spFinalHome !== null || spFinalAway !== null);
        const spHomeFav = spFinalHome !== null && (spFinalAway === null || spFinalHome >= spFinalAway);
        const spLine = spHasProb ? (spHomeFav ? spLineVal : -spLineVal) : null;
        const spProb = spHasProb ? (spHomeFav ? spFinalHome : spFinalAway) : null;
        const spModelProb = spHasProb ? (spHomeFav ? spModelHome : spModelAway) : null;
        const spMktProb = spHasProb ? (spHomeFav ? spMarketHome : spMarketAway) : null;
        const spTeam = spHasProb ? (spHomeFav ? m.home : m.away) : "";
        const spreadTxt = spHasProb ? `${spTeam} ${fmtSpread(spLine)} · Model ${pctText(spModelProb)} · Mkt ${pctText(spMktProb)}` : "—";
        const totalTxt = m.sim?.mktTotal
          ? (m.totalIsEstimate ? `No O/U (EST ${m.sim.mktTotal})` : (hasNum(m.gameOuProb) && m.gameOuSide ? `O/U ${m.sim.mktTotal}: ${m.gameOuSide} ${pctText(m.gameOuProb)}` : `O/U ${m.sim.mktTotal}`))
          : "—";
        const pickTxt = (mlHomeProb !== null && mlAwayProb !== null)
          ? `Win: ${mlHomeProb >= mlAwayProb ? m.home : m.away} (${pctText(Math.max(mlHomeProb, mlAwayProb))})${m.sport === "soccer" && hasNum(m.mlDrawProb) ? ` · Draw ${pctText(m.mlDrawProb)}` : ""}`
          : "Win: —";
        rows.push({
          gameId: m.id,
          league: m.league,
          matchup: `${m.awayFull || m.away} @ ${m.homeFull || m.home}`,
          startTimestamp: getGameTimeMs(m),
          gameDateTime: m.gameDateTime,
          awayScore: m.sim?.simAwayScore ?? null,
          homeScore: m.sim?.simHomeScore ?? null,
          awayName: m.away,
          homeName: m.home,
          awayMl: m.awayMl,
          homeMl: m.homeMl,
          sport: m.sport,
          mlAwayProb,
          mlHomeProb,
          mlDrawProb: m.mlDrawProb ?? null,
          mlTeam,
          mlIsUnderdogPlay: false,
          mlProb,
          mlMarketHome,
          mlMarketAway,
          spRecTeam: spTeam,
          spRecLine: spLine,
          spProb,
          spModelProb,
          spMktProb,
          spreadTxt,
          totalVal: m.sim?.mktTotal ?? null,
          ouSide: m.gameOuSide ?? null,
          ouProb: m.gameOuProb ?? null,
          totalTxt,
          pickTxt,
          hitRate: numOrNull(m.sim?.modelPct),
          edgePct: numOrNull(m.bestEdgePct),
          srsDiff,
          isLiveBb: false
        });
      }
    }

    const dedupedRows = new Map();
    for (const r of rows) {
      const key = r.gameId
        ? `${r.sport}|${r.gameId}`
        : `${r.sport}|${r.league}|${canonicalTeamKey(r.awayName)}|${canonicalTeamKey(r.homeName)}|${r.startTimestamp === Number.MAX_SAFE_INTEGER ? r.gameDateTime : r.startTimestamp}`;
      const score = (r.gameId ? 4 : 0) + (r.mlProb !== null ? 2 : 0) + (r.edgePct !== null ? 1 : 0) + (r.hitRate !== null ? 1 : 0) + (r.spreadTxt !== "—" ? 1 : 0);
      const prev = dedupedRows.get(key);
      if (!prev || score > prev.score) dedupedRows.set(key, { row: r, score });
    }
    const uniqueRows = Array.from(dedupedRows.values()).map(x => x.row);
    // Canonical team-ID matching: "Tennessee Volunteers" and "Tennessee" share
    // the same canonical team ID; match equal keys or a full-name prefix.
    const teamIdMatches = (a, b) => {
      const ka = String(canonicalTeamKey(a) || ""), kb = String(canonicalTeamKey(b) || "");
      if (!ka || !kb) return false;
      if (ka === kb) return true;
      const shorter = ka.length <= kb.length ? ka : kb, longer = shorter === ka ? kb : ka;
      return shorter.length >= 4 && longer.startsWith(shorter);
    };
    const sameEventTime = (a, b) => {
      const ta = Number(a.startTimestamp), tb = Number(b.startTimestamp);
      if (!Number.isFinite(ta) || !Number.isFinite(tb) || ta <= 0 || tb <= 0 || ta === Number.MAX_SAFE_INTEGER || tb === Number.MAX_SAFE_INTEGER) return true;
      return Math.abs(ta - tb) < 6 * 3600 * 1000;
    };
    const priceScore = (r) => (hasNum(r.awayMl) || hasNum(r.homeMl) ? 2 : 0) + (hasNum(r.mlMarketHome) || hasNum(r.mlMarketAway) ? 2 : 0) + (r.spreadTxt && r.spreadTxt !== "—" ? 1 : 0) + (hasNum(r.edgePct) ? 1 : 0);
    const aliasRows = [];
    for (const r of uniqueRows) {
      const dupIdx = aliasRows.findIndex(x =>
        x.sport === r.sport && String(x.league || "").toUpperCase() === String(r.league || "").toUpperCase() &&
        sameEventTime(x, r) && teamIdMatches(x.awayName, r.awayName) && teamIdMatches(x.homeName, r.homeName));
      if (dupIdx < 0) { aliasRows.push(r); continue; }
      if (priceScore(r) > priceScore(aliasRows[dupIdx])) aliasRows[dupIdx] = r;
    }
    const bbSort = state.tableSort.bbGames;
    return aliasRows.filter(r => {
      if (sigF === "ACTIONABLE" && r.mlProb < 0.55) return false;
      if (sigF === "HIGH_HIT" && r.hitRate < 58) return false;
      if (q && !`${r.league} ${r.matchup} ${r.pickTxt}`.toLowerCase().includes(q)) return false;
      return true;
    }).sort((a, b) => {
      const dir = bbSort.dir === "asc" ? 1 : -1;
      if (bbSort.col === "time") return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || ((b.edgePct || 0) - (a.edgePct || 0)));
      if (bbSort.col === "matchup") return dir * String(a.matchup).localeCompare(String(b.matchup));
      if (bbSort.col === "score") return dir * (((Number(a.awayScore) || 0) + (Number(a.homeScore) || 0)) - ((Number(b.awayScore) || 0) + (Number(b.homeScore) || 0)));
      if (bbSort.col === "mlProb") return dir * ((a.mlProb || 0) - (b.mlProb || 0));
      if (bbSort.col === "spread") return dir * ((a.spProb || 0) - (b.spProb || 0));
      if (bbSort.col === "pick") return dir * String(a.pickTxt).localeCompare(String(b.pickTxt));
      if (bbSort.col === "hitRate") return dir * ((a.hitRate || 0) - (b.hitRate || 0));
      if (bbSort.col === "edge") return dir * ((a.edgePct || 0) - (b.edgePct || 0));
      return (getGameTimeMs(a) - getGameTimeMs(b)) || ((b.edgePct || 0) - (a.edgePct || 0));
    });
  }

  function renderBetBetterPage(evaluatedMarkets = []) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    const typeF = state.filters.bbType || "ALL";
    const sigF = state.filters.bbSignal || "ALL";
    const q = (state.filters.bbSearch || "").toLowerCase();
    const matchScope = (sp, lg) => {
      if (state.sportCat !== "all" && sp !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(lg || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      return true;
    };
    const livePreds = betBetterPredictionsInScope(state.betBetterPredictions || [], state, state.scores || []).filter(p => matchScope(p.sportCat, p.league));

    document.querySelectorAll(".bb-nav-pill").forEach(btn => {
      const active = btn.dataset.bbType === typeF;
      btn.className = active
        ? "bb-nav-pill rounded-full bg-[#A8C7FA] px-3.5 py-1.5 text-xs font-semibold text-[#062E6F] transition"
        : "bb-nav-pill rounded-full bg-[#282A31] px-3.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white";
    });
    const bbTypeSel = document.getElementById("filterBetBetterType");
    if (bbTypeSel && bbTypeSel.value !== typeF) bbTypeSel.value = typeF;
    document.getElementById("bbTopProbableSection")?.classList.toggle("hidden", typeF !== "ALL" && typeF !== "GAMES");
    document.getElementById("bbGamesSection")?.classList.toggle("hidden", typeF !== "ALL" && typeF !== "GAMES");
    document.getElementById("bbPropsSection")?.classList.toggle("hidden", typeF !== "ALL" && typeF !== "PROPS");
    document.getElementById("bbSrsSection")?.classList.toggle("hidden", typeF !== "ALL" && typeF !== "SRS");

    const gameRows = buildBetBetterGamesView(evaluatedMarkets);
    const bbScoreIdx = buildScoreLookupIndex(state.scores);
    const liveBbProps = (state.betBetterProps || []).filter(p => !isPropGameConcluded(p, bbScoreIdx));
    const getBbConfScore = (p) => {
      const c = String(p.bbConfidence || "").trim();
      if (c) {
        const num = parseFloat(c.replace(/%/g, ""));
        if (Number.isFinite(num)) return num <= 1 ? num * 100 : num;
        if (/high|strong|lock|max/i.test(c)) return 80;
        if (/med|good|mod/i.test(c)) return 62;
        if (/lean/i.test(c)) return 55;
        if (/low|weak|long.?shot/i.test(c)) return 40;
      }
      return hasNum(p.hitRate) ? Number(p.hitRate) : null;
    };
    const propRows = liveBbProps.filter(p => {
      if (state.sportCat !== "all" && p.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(p.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      const shortVerdict = bbShortVerdict(p);
      const isBbActionable = shortVerdict ? !/^(PASS|SKIP|AVOID|NO|FOLD)/i.test(shortVerdict) : false;
      if (sigF === "ACTIONABLE" && p.signal === "PASS" && !isBbActionable) return false;
      if (sigF === "HIGH_HIT" && (getBbConfScore(p) ?? -1) < 58) return false;
      if (q && !`${p.player} ${p.selection || ""} ${p.game || ""} ${p.team} ${p.matchup} ${p.market} ${p.league}`.toLowerCase().includes(q)) return false;
      return true;
    }).map(p => {
      const resolvedTs = Number.isFinite(Number(p.startTimestamp)) && Number(p.startTimestamp) > 0
        ? Number(p.startTimestamp)
        : (resolveGameTimestampForProp(p, bbScoreIdx) || getGameTimeMs(p));
      const displayTime = (Number.isFinite(resolvedTs) && resolvedTs < Number.MAX_SAFE_INTEGER)
        ? fmtGameDateTime(resolvedTs, p.dateIso || "", p.gameDateTime || "Upcoming")
        : (p.gameDateTime || "Upcoming");
      return { ...p, startTimestamp: resolvedTs, displayDateTime: displayTime };
    }).sort((a, b) => {
      const ps = state.tableSort.bbProps, dir = ps.dir === "asc" ? 1 : -1;
      if (ps.col === "time") return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || ((b.evPct || 0) - (a.evPct || 0)));
      if (ps.col === "player") return dir * String(a.player || a.selection).localeCompare(String(b.player || b.selection));
      if (ps.col === "line") return cmpNumDir(a.line, b.line, dir);
      if (ps.col === "projection") return cmpNumDir(a.projection, b.projection, dir);
      if (ps.col === "prob") return cmpNumDir(a.chosenProb, b.chosenProb, dir);
      if (ps.col === "hit") return cmpNumDir(getBbConfScore(a), getBbConfScore(b), dir);
      if (ps.col === "signal") return dir * String(bbShortVerdict(a) || a.playRec || a.signal || "").localeCompare(String(bbShortVerdict(b) || b.playRec || b.signal || ""));
      if (ps.col === "ev") return cmpNumDir(a.evPct, b.evPct, dir);
      return (getGameTimeMs(a) - getGameTimeMs(b)) || ((b.evPct || 0) - (a.evPct || 0));
    });

    // Only real BetBetter SRS feed rows belong in this table. Elo-derived model
    // rows stay out so the pill, KPI, badge and provider status agree.
    const srsRows = (state.betBetterRankings || []).filter(r => {
      if (state.sportCat !== "all" && r.sportCat !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(r.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      if (q && !`${r.team} ${r.league}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const hasLiveBb = (state.betBetterPredictions?.length || 0) > 0 || liveBbProps.length > 0 || (state.betBetterRankings?.length || 0) > 0;
    const srcBadge = document.getElementById("betBetterSourceBadge");
    if (srcBadge) srcBadge.textContent = hasLiveBb ? "BetBetter: Live Feed" : "BetBetter: Model-Derived Fallback";

    // Hit rate uses only settled outcomes from completed games, never predicted
    // probabilities. If no prediction is settled yet, show a dash.
    const allScopedPreds = (state.betBetterPredictions || []).filter(p => matchScope(p.sportCat, p.league));
    let settledHits = 0, settledTotal = 0;
    for (const p of allScopedPreds) {
      const away = p.away || p.away_team || p.visitor || "";
      const home = p.home || p.home_team || "";
      const linked = (state.scores || []).find(s => s && isGameConcluded(s) && s.sport === p.sportCat &&
        ((home && teamsMatchFuzzy(s.homeFull || s.home, home)) || (away && teamsMatchFuzzy(s.awayFull || s.away, away))));
      if (!linked) continue;
      const hs = Number(linked.homeScore), as = Number(linked.awayScore);
      if (!Number.isFinite(hs) || !Number.isFinite(as)) continue;
      const pick = String(p.team || p.pick || "").trim();
      if (!pick) continue;
      const winner = hs === as ? "DRAW" : (hs > as ? (linked.homeFull || linked.home || "") : (linked.awayFull || linked.away || ""));
      const hit = winner === "DRAW" ? /draw|tie/i.test(pick) : teamsMatchFuzzy(pick, winner);
      settledTotal += 1;
      if (hit) settledHits += 1;
    }
    let avgHit = settledTotal > 0 ? `${(100 * settledHits / settledTotal).toFixed(1)}%` : "—";
    let topWinProbBb = null;
    const syncedPredCount = livePreds.length;
    document.getElementById("bbKpiGames").textContent = String(gameRows.length);
    document.getElementById("bbKpiGamesSub").textContent = `${gameRows.filter(g => (g.mlProb || 0) >= 0.55).length} favorites (≥55%)${syncedPredCount > gameRows.length ? ` · ${syncedPredCount} synced` : ""}`;
    document.getElementById("bbKpiProps").textContent = String(propRows.length);
    const _SUbb = (typeof StatsUtils !== "undefined" && StatsUtils) || (typeof window !== "undefined" && window.StatsUtils) || (typeof globalThis !== "undefined" && globalThis.StatsUtils) || null; document.getElementById("bbKpiPropSplit").textContent = `${propRows.filter(p => (_SUbb && typeof _SUbb.propPlayableSide === "function" ? _SUbb.propPlayableSide(p) === "OVER" : p.signal === "OVER")).length} OVER / ${propRows.filter(p => (_SUbb && typeof _SUbb.propPlayableSide === "function" ? _SUbb.propPlayableSide(p) === "UNDER" : p.signal === "UNDER")).length} UNDER`;
    if (settledTotal === 0) {
      const visibleRates = [
        ...gameRows.map(g => numOrNull(g.hitRate)),
        ...propRows.map(p => getBbConfScore(p))
      ].filter(v => v !== null && Number.isFinite(Number(v)));
      if (visibleRates.length) avgHit = `${(visibleRates.reduce((s, v) => s + Number(v), 0) / visibleRates.length).toFixed(1)}%`;
    }
    document.getElementById("bbKpiHitRate").textContent = avgHit;
    { const hitEl = document.getElementById("bbKpiHitRate"); if (hitEl && hitEl.setAttribute) hitEl.setAttribute("title", settledTotal > 0 ? `Settled outcomes only: ${settledHits}/${settledTotal} predictions hit` : "Average confidence of visible BetBetter rows"); }

    const bbMlTopEl = document.getElementById("bbTopProbableMoneylinesBody");
    const bbSpTopEl = document.getElementById("bbTopProbableSpreadsBody");
    const inBbScope = (sp, lg) => {
      if (state.sportCat !== "all" && sp !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(lg || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      return true;
    };
    const scopedEvaluated = (Array.isArray(evaluatedMarkets) ? evaluatedMarkets : [])
      .filter(m => m && inBbScope(m.sport, m.league) && !isGameConcluded(m));
    const topRowKey = (gameId, matchup) => gameId ? String(gameId) : `m:${String(matchup || "").toLowerCase()}`;
    const fullTeamName = (m, side) => side === "home" ? (m.homeFull || m.home || "Home") : (m.awayFull || m.away || "Away");
    if (bbMlTopEl) {
      const mlTop = [], seenMlTop = new Set();
      for (const g of gameRows) {
        const pH = numOrNull(g.mlHomeProb), pA = numOrNull(g.mlAwayProb);
        if (pH === null && pA === null) continue;
        const key = topRowKey(g.gameId, g.matchup);
        if (seenMlTop.has(key)) continue;
        seenMlTop.add(key);
        const homeFav = pH !== null && (pA === null || pH >= pA);
        mlTop.push({
          gameId: g.gameId, league: g.league, matchup: g.matchup,
          team: homeFav ? g.homeName : g.awayName,
          prob: homeFav ? (pH ?? pA) : (pA ?? pH),
          marketProb: homeFav ? g.mlMarketHome : g.mlMarketAway,
          drawProb: (g.sport === "soccer" && Number.isFinite(g.mlDrawProb)) ? g.mlDrawProb : null
        });
      }
      for (const m of (livePreds.length || (state.betBetterPredictions || []).length ? [] : scopedEvaluated)) {
        if (m.missingModelData) continue;
        const pH = numOrNull(m.mlHomeProb), pA = numOrNull(m.mlAwayProb);
        if (pH === null && pA === null) continue;
        const matchup = `${fullTeamName(m, "away")} @ ${fullTeamName(m, "home")}`;
        const key = topRowKey(m.id, matchup);
        if (seenMlTop.has(key)) continue;
        seenMlTop.add(key);
        const homeFav = pH !== null && (pA === null || pH >= pA);
        const hasMlPrices = hasNum(m.effAwayMl) && hasNum(m.effHomeMl);
        mlTop.push({
          gameId: m.id || "", league: m.league || "", matchup,
          team: homeFav ? fullTeamName(m, "home") : fullTeamName(m, "away"),
          prob: homeFav ? (pH ?? pA) : (pA ?? pH),
          marketProb: hasMlPrices ? (homeFav ? numOrNull(m.effNvHome) : numOrNull(m.effNvAway)) : null,
          drawProb: (m.sport === "soccer" && hasNum(m.mlDrawProb)) ? Number(m.mlDrawProb) : null
        });
      }
      const topBbMl = mlTop.sort((a, b) => b.prob - a.prob).slice(0, 6);
      // Top Win Prob must match the exact rendered Top Probable Moneylines list.
      topWinProbBb = topBbMl.length ? Math.max(...topBbMl.map(x => Number(x.prob) || 0)) : 0;
      document.getElementById("bbKpiTopEdge").textContent = topWinProbBb > 0 ? `Top Win Prob: ${(topWinProbBb * 100).toFixed(1)}%` : "Top Win Prob: —";
      const mlEmptyMsg = (gameRows.length || scopedEvaluated.length)
        ? "No linked model moneyline probabilities yet. Sync ESPN odds for these matchups, then refresh."
        : "No BetBetter matchups or linked model probabilities yet. Sync ESPN and BetBetter data, then refresh.";
      bbMlTopEl.innerHTML = topBbMl.length ? topBbMl.map((x, idx) => `
        <div data-game-id="${escapeHtml(x.gameId || "")}" class="bb-game-row flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 ${x.gameId ? "cursor-pointer hover:border-sky-500/40" : ""} transition tabular-nums">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <span class="text-[11px] font-bold text-slate-500">#${idx + 1}</span>
            <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-300">${escapeHtml(x.league)}</span>
            <div class="min-w-0">
              <div class="truncate font-semibold text-white">${escapeHtml(x.team)}</div>
              <div class="text-[10px] text-slate-400">${escapeHtml(x.matchup)}${Number.isFinite(x.drawProb) ? ` · Draw ${(x.drawProb * 100).toFixed(1)}%` : ""} · Model ${pctText(x.prob)} · Mkt ${pctText(x.marketProb)}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0"><span class="rounded-md bg-sky-500/20 px-2 py-0.5 font-bold text-sky-200 ring-1 ring-sky-400/30">${(x.prob * 100).toFixed(1)}%</span>${infoBtnGame(x.gameId)}</div>
        </div>
      `).join("") : `<div data-empty-state="top-moneylines" class="rounded-xl border border-slate-800/80 bg-slate-900/40 px-3 py-4 text-center text-slate-400">${escapeHtml(mlEmptyMsg)}</div>`;
    }
    if (topWinProbBb === null) {
      topWinProbBb = gameRows.reduce((mx, g) => { const pH = numOrNull(g.mlHomeProb), pA = numOrNull(g.mlAwayProb); const prob = (pH !== null && (pA === null || pH >= pA)) ? (pH ?? pA ?? 0) : (pA ?? pH ?? 0); return Math.max(mx, Number.isFinite(prob) ? prob : 0); }, 0);
      document.getElementById("bbKpiTopEdge").textContent = topWinProbBb > 0 ? `Top Win Prob: ${(topWinProbBb * 100).toFixed(1)}%` : "Top Win Prob: —";
    }
    if (bbSpTopEl) {
      const spTop = [], seenSpTop = new Set();
      for (const g of gameRows) {
        if (g.spRecLine === null || g.spRecLine === undefined || !hasNum(g.spProb)) continue;
        const key = topRowKey(g.gameId, g.matchup);
        if (seenSpTop.has(key)) continue;
        seenSpTop.add(key);
        spTop.push({
          gameId: g.gameId, league: g.league, matchup: g.matchup,
          team: g.spRecTeam, line: g.spRecLine, prob: Number(g.spProb),
          modelProb: g.spModelProb, marketProb: g.spMktProb
        });
      }
      for (const m of (livePreds.length || (state.betBetterPredictions || []).length ? [] : scopedEvaluated)) {
        if (m.missingModelData) continue;
        const matchup = `${fullTeamName(m, "away")} @ ${fullTeamName(m, "home")}`;
        const key = topRowKey(m.id, matchup);
        if (seenSpTop.has(key)) continue;
        const spLineVal = numOrNull(m.effHomeSpread);
        const spModelHome = numOrNull(m.spModelHomeCov) ?? numOrNull(m.spHomeCov);
        const spModelAway = numOrNull(m.spModelAwayCov) ?? numOrNull(m.spAwayCov);
        const spFinalHome = numOrNull(m.spHomeCov) ?? spModelHome ?? numOrNull(m.spMarketHomeCov);
        const spFinalAway = numOrNull(m.spAwayCov) ?? spModelAway ?? numOrNull(m.spMarketAwayCov);
        if (spLineVal === null || (spFinalHome === null && spFinalAway === null)) continue;
        const homeFav = spFinalHome !== null && (spFinalAway === null || spFinalHome >= spFinalAway);
        const prob = homeFav ? spFinalHome : spFinalAway;
        if (!hasNum(prob)) continue;
        seenSpTop.add(key);
        spTop.push({
          gameId: m.id || "", league: m.league || "", matchup,
          team: homeFav ? fullTeamName(m, "home") : fullTeamName(m, "away"),
          line: homeFav ? spLineVal : -spLineVal,
          prob: Number(prob),
          modelProb: homeFav ? spModelHome : spModelAway,
          marketProb: homeFav ? numOrNull(m.spMarketHomeCov) : numOrNull(m.spMarketAwayCov)
        });
      }
      const topBbSp = spTop.sort((a, b) => b.prob - a.prob).slice(0, 6);
      const spEmptyMsg = (gameRows.length || scopedEvaluated.length)
        ? "No linked model spread cover probabilities yet. Sync ESPN odds and BetBetter lines, then refresh."
        : "No BetBetter spread lines or linked model probabilities yet. Sync ESPN and BetBetter data, then refresh.";
      bbSpTopEl.innerHTML = topBbSp.length ? topBbSp.map((x, idx) => `
        <div data-game-id="${escapeHtml(x.gameId || "")}" class="bb-game-row flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-800/80 bg-slate-900/60 px-3 py-2 ${x.gameId ? "cursor-pointer hover:border-indigo-500/40" : ""} transition tabular-nums">
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <span class="text-[11px] font-bold text-slate-500">#${idx + 1}</span>
            <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-indigo-300">${escapeHtml(x.league)}</span>
            <div class="min-w-0">
              <div class="truncate font-semibold text-white">${escapeHtml(x.team)} <span class="text-indigo-300">${fmtSpread(x.line)}</span></div>
              <div class="text-[10px] text-slate-400">${escapeHtml(x.matchup)}</div>
              <div class="text-[10px] text-slate-400">Model ${pctText(x.modelProb)} · Mkt ${pctText(x.marketProb)}</div>
            </div>
          </div>
          <div class="flex items-center gap-1.5 shrink-0"><span class="rounded-md bg-indigo-500/20 px-2 py-0.5 font-bold text-indigo-200 ring-1 ring-indigo-400/30">${(x.prob * 100).toFixed(1)}%</span>${infoBtnGame(x.gameId)}</div>
        </div>
      `).join("") : `<div data-empty-state="top-spreads" class="rounded-xl border border-slate-800/80 bg-slate-900/40 px-3 py-4 text-center text-slate-400">${escapeHtml(spEmptyMsg)}</div>`;
    }
    if (typeof Chart !== "undefined") {
      const bbCanvas = document.getElementById("chartBbProbOutcome");
      if (bbCanvas && typeof Chart === "function") {
        const bbSlice = gameRows.slice(0, 10);
        const bbLabels = bbSlice.map(g => g.matchup.length > 26 ? g.matchup.slice(0, 26) + "…" : g.matchup);
        const bbWinData = bbSlice.map(g => {
          const pH = numOrNull(g.mlHomeProb), pA = numOrNull(g.mlAwayProb);
          const vals = [pH, pA].filter(v => v !== null);
          return vals.length ? Number((Math.max(...vals) * 100).toFixed(1)) : null;
        });
        const bbDrawData = bbSlice.map(g => (!g.missingModelData && g.sport === "soccer" && hasNum(g.mlDrawProb)) ? Number((Number(g.mlDrawProb) * 100).toFixed(1)) : null);
        const bbSpData = bbSlice.map(g => hasNum(g.spProb) ? Number((Number(g.spProb) * 100).toFixed(1)) : null);
        const bbMeta = bbSlice.map(g => {
          const pH = numOrNull(g.mlHomeProb), pA = numOrNull(g.mlAwayProb);
          const favTeam = (pH === null && pA === null) ? "—" : ((pH !== null && (pA === null || pH >= pA)) ? g.homeName : g.awayName);
          const hasSp = g.spRecLine !== null && g.spRecLine !== undefined;
          return {
            favTeam, away: g.awayName, home: g.homeName,
            pA: pA !== null ? (pA * 100).toFixed(1) : "—", pH: pH !== null ? (pH * 100).toFixed(1) : "—",
            hasDraw: g.sport === "soccer",
            spLabel: hasSp ? `${g.spRecTeam} ${fmtSpread(g.spRecLine)}` : "No Spread",
            spDetail: hasSp ? `Model ${pctText(g.spModelProb)} · Mkt ${pctText(g.spMktProb)}` : ""
          };
        });
        if (chartBbProbOutcome) {
          chartBbProbOutcome.data.labels = bbLabels;
          chartBbProbOutcome.data.datasets[0].data = bbWinData;
          chartBbProbOutcome.data.datasets[1].data = bbDrawData;
          chartBbProbOutcome.data.datasets[2].data = bbSpData;
          chartBbProbOutcome.$probMeta = bbMeta;
          applyChartTheme(chartBbProbOutcome);
      chartBbProbOutcome.update("none");
        } else {
          chartBbProbOutcome = new Chart(bbCanvas.getContext("2d"), {
            type: "bar",
            data: {
              labels: bbLabels,
              datasets: [
                { label: "More Probable Winner %", data: bbWinData, backgroundColor: "rgba(56, 189, 248, 0.85)", borderRadius: 4 },
                { label: "Draw Prob % (Soccer)", data: bbDrawData, backgroundColor: "rgba(251, 191, 36, 0.8)", borderRadius: 4 },
                { label: "Most Probable Spread Cover %", data: bbSpData, backgroundColor: "rgba(129, 140, 248, 0.8)", borderRadius: 4 }
              ]
            },
            options: {
              responsive: true, maintainAspectRatio: false,
              plugins: {
                legend: { labels: { color: "#cbd5e1", font: { size: 11 } } },
                tooltip: {
                  callbacks: {
                    label: (ctx) => {
                      const meta = (ctx.chart.$probMeta || [])[ctx.dataIndex];
                      if (!meta) return `${ctx.dataset.label}: ${ctx.parsed.y}%`;
                      if (ctx.datasetIndex === 0) return `More Probable Winner: ${meta.favTeam} (${ctx.parsed.y}%) [${meta.away} ${meta.pA}% vs ${meta.home} ${meta.pH}%]`;
                      if (ctx.datasetIndex === 1) return meta.hasDraw ? `Draw Probability: ${ctx.parsed.y}%` : "Draw Probability: N/A (Non-draw sport)";
                      return `Most Probable Spread: ${meta.spLabel} (${ctx.parsed.y ?? "—"}%)${meta.spDetail ? ` · ${meta.spDetail}` : ""}`;
                    }
                  }
                }
              },
              scales: { x: { ticks: { color: "#94a3b8", font: { size: 10 } }, grid: { display: false } }, y: { min: 0, max: 100, ticks: { color: "#94a3b8", font: { size: 10 }, callback: v => `${v}%` }, grid: { color: "rgba(51,65,85,0.4)" } } }
            }
          });
          chartBbProbOutcome.$probMeta = bbMeta;
        }
      }
    }
    document.getElementById("bbKpiSrs").textContent = String(srsRows.length);
    const setPillTxt = (id, v) => setText(id, String(v));
    setPillTxt("bbPillCountGames", gameRows.length);
    setPillTxt("bbPillCountProps", propRows.length);
    setPillTxt("bbPillCountSrs", srsRows.length);
    setPillTxt("bbPillCountAll", gameRows.length + propRows.length + srsRows.length);

    document.getElementById("bbGamesBadge").textContent = `${gameRows.length} matchups`;
    const predBody = document.getElementById("betBetterPredBody");
    if (predBody) {
      predBody.innerHTML = gameRows.length ? gameRows.map(g => `
        <tr data-game-id="${escapeHtml(g.gameId)}" class="bb-game-row ${g.gameId ? "cursor-pointer hover:bg-slate-800/40" : ""} transition tabular-nums">
          <td class="px-4 py-3">
            <div class="flex items-center gap-1.5">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-300">${escapeHtml(g.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(g.matchup)}</span>
              ${infoBtnGame(g.gameId)}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400">${g.isLiveBb ? "BetBetter Live" : "QuantEngine"}</div>
          </td>
          <td class="px-3 py-3 text-[11px] text-slate-300 whitespace-nowrap">${escapeHtml(g.gameDateTime)}</td>
          <td class="px-3 py-3">
            <div class="font-semibold text-sky-300">${escapeHtml(g.mlTeam)} (${hasNum(g.mlProb) ? pctText(g.mlProb) : "—"})</div>
            <div class="text-[11px] text-slate-400">${g.awayMl ? `${fmtOdds(g.awayMl)} / ${fmtOdds(g.homeMl)}` : "—"}</div>
            ${(numOrNull(g.mlAwayProb) !== null || numOrNull(g.mlHomeProb) !== null) ? `<div class="text-[10px] text-slate-400">${escapeHtml(g.awayName)} Model ${pctText(g.mlAwayProb)} · ${escapeHtml(g.homeName)} Model ${pctText(g.mlHomeProb)}</div><div class="text-[10px] text-slate-400">Mkt ${escapeHtml(g.awayName)} ${pctText(g.mlMarketAway)} · ${escapeHtml(g.homeName)} ${pctText(g.mlMarketHome)}</div>` : ""}
          </td>
          <td class="px-3 py-3 text-[11px]">
            <div class="text-indigo-300">${escapeHtml(g.spreadTxt)}</div>
            <div class="text-slate-400">${escapeHtml(g.totalTxt)}</div>
          </td>
          <td class="px-3 py-3"><span class="rounded-md bg-violet-500/15 px-2 py-0.5 font-semibold text-violet-200">${escapeHtml(g.pickTxt)}</span>${g.mlIsUnderdogPlay ? ` <span class="inline-flex items-center rounded bg-fuchsia-500/20 px-1.5 py-0.5 text-[10px] font-bold text-fuchsia-300 ring-1 ring-fuchsia-400/40">UNDERDOG</span>` : ""}</td>
          <td class="px-3 py-3 text-right font-semibold text-emerald-400">${hasNum(g.hitRate) ? `${Number(g.hitRate).toFixed(1)}%` : "—"}</td>
          <td class="px-4 py-3 text-right">
            <div class="font-semibold ${hasNum(g.edgePct) && Number(g.edgePct) >= 0 ? "text-emerald-400" : "text-slate-400"}">${hasNum(g.edgePct) && Number(g.edgePct) > -90 ? `${Number(g.edgePct) >= 0 ? "+" : ""}${Number(g.edgePct).toFixed(1)}%` : "—"}</div>
            <div class="text-[10px] text-slate-400">${g.srsDiff !== null ? `SRS ${g.srsDiff >= 0 ? "+" : ""}${g.srsDiff}` : "—"}</div>
          </td>
        </tr>`).join("") : `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400">No matchups match the current BetBetter filter.</td></tr>`;
    }

    document.getElementById("bbPropsBadge").textContent = `${propRows.length} props`;
    const propsBody = document.getElementById("betBetterPropsBody");
    if (propsBody) {
      propsBody.innerHTML = propRows.length ? propRows.map(p => {
        const hasChosenProb = hasNum(p.chosenProb);
        const safeChosenProb = hasChosenProb ? Number(p.chosenProb) : null;
        const hasBbWin = hasNum(p.bbWinProbabilityPct) && !p.espnCalibrated;
        const hasBbEv = hasNum(p.evPct);
        const safeEvPct = hasBbEv ? Number(p.evPct) : null;
        const hasRealProj = p.hasModelProjection === true || (p.hasModelProjection === undefined && (hasNum(p.bbProjection) || hasNum(p.seasonAvg)));
        const safeProjTxt = (!p.missingModelData && hasRealProj && hasNum(p.projection)) ? Number(p.projection).toFixed(2) : "—";
        const displayProbNum = hasBbWin ? Number(p.bbWinProbabilityPct) : (hasChosenProb && safeChosenProb !== null ? safeChosenProb * 100 : null);
        const displayProbPct = displayProbNum !== null ? displayProbNum.toFixed(1) : null;
        const displayFairOdds = hasNum(p.bbFairOdds) ? fmtOdds(p.bbFairOdds) : (hasNum(p.fairOdds) ? fmtOdds(p.fairOdds) : (hasChosenProb && safeChosenProb !== null ? fmtOdds(probToAmerican(safeChosenProb)) : "—"));
        const lineLabel = (p.lineDisplay !== null && p.lineDisplay !== undefined && String(p.lineDisplay).trim() !== "") ? String(p.lineDisplay).trim() : (hasNum(p.line) ? String(Number(p.line)) : "—");
        const displayPlayer = bbDisplayPlayer(p);
        const displayMarket = bbDisplayMarket(p);
        const isLocked = p.locked === true || String(p.locked || "").toLowerCase() === "true";
        const sideLabel = p.sideLean || p.bbSignal || (/^(yes|no)$/i.test(lineLabel) ? lineLabel : "—");
        const sideKey = String(p.sideLean || p.bbSignal || sideLabel).trim().toUpperCase();
        const probBarPct = displayProbNum !== null ? Math.min(100, Math.max(8, displayProbNum)) : 0;
        const probBarColor = sideKey === "OVER" || sideKey === "YES" ? "bg-emerald-400" : (sideKey === "UNDER" || sideKey === "NO" ? "bg-rose-400" : "bg-sky-400");
        const hasKelly = hasNum(p.propKelly);
        const confTxt = isLocked ? "—" : (p.bbConfidence ? escapeHtml(p.bbConfidence) : (hasNum(p.hitRate) ? `${Number(p.hitRate).toFixed(0)}%` : "—"));
        const verdictLabel = bbShortVerdict(p);
        const verdictBadge = isLocked
          ? `<span class="rounded-md border border-amber-500/30 bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300" title="BetBetter locks this pick. Side, line, and probability are not in the public feed.">LOCKED</span>`
          : (verdictLabel
            ? `<span class="rounded-md ${/PASS|SKIP|AVOID|NO/i.test(verdictLabel) ? "bg-slate-800 text-slate-400" : "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"} px-2 py-0.5 text-[11px] font-semibold"${p.bbVerdictText ? ` title="${escapeHtml(p.bbVerdictText)}"` : ""}>${escapeHtml(verdictLabel)}</span>`
            : formatPlayRecBadge(p));
        return `
        <tr data-prop-id="${escapeHtml(p.id)}" class="bb-prop-row cursor-pointer hover:bg-slate-800/40 transition tabular-nums">
          <td class="px-4 py-3">
            <div class="flex items-center gap-1.5">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-indigo-400">${escapeHtml(p.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(displayPlayer)}</span>
              ${infoBtnProp(p.id)}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400">${escapeHtml(p.game || p.matchup)} · ${p.espnCalibrated ? "ESPN Calibrated" : (p.importedBb ? "BetBetter Imported" : "BetBetter Model")}</div>
          </td>
          <td class="px-3 py-3 text-[11px] text-slate-300 whitespace-nowrap">${escapeHtml(p.displayDateTime || p.gameDateTime || "Upcoming")}</td>
          <td class="px-3 py-3">
            <div class="font-medium text-slate-200">${escapeHtml(displayMarket)} (${escapeHtml(lineLabel)})</div>
            <div class="text-[11px] text-violet-300">Fair Odds: ${displayFairOdds}</div>
          </td>
          <td class="px-3 py-3 text-right font-bold text-white">${safeProjTxt}</td>
          <td class="px-3 py-3">
            <div class="font-semibold text-sky-300 whitespace-nowrap">${displayProbPct !== null ? `${displayProbPct}%` : "—"} ${escapeHtml(sideLabel)}</div>
            <div class="mt-1 h-1.5 w-24 overflow-hidden rounded-full bg-slate-800" aria-hidden="true">
              <div class="bb-prob-bar h-full rounded-full ${probBarColor}" style="width:${probBarPct}%"></div>
            </div>
            ${isLocked ? `<div class="mt-0.5 text-[10px] text-amber-300">Locked pick · side/line not public</div>` : ""}
          </td>
          <td class="px-3 py-3 text-right"><div class="font-semibold text-emerald-400">${confTxt}</div><div class="text-[10px] text-slate-400">${escapeHtml(p.sampleLabel || "—")}</div></td>
          <td class="px-3 py-3 text-center">${verdictBadge}</td>
          <td class="px-4 py-3 text-right"><div class="font-semibold ${hasBbEv && safeEvPct >= 0 ? "text-emerald-400" : "text-slate-400"}">${hasBbEv ? `${safeEvPct >= 0 ? "+" : ""}${safeEvPct.toFixed(1)}%` : "—"}</div><div class="text-[10px] text-amber-300">${hasKelly ? `${Number(p.propKelly).toFixed(2)}% Kelly` : "—"}</div></td>
        </tr>`;
      }).join("") : `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">No BetBetter props loaded (isolated from PrizePicks). Click + Import BetBetter Props or Sync BetBetter Live.</td></tr>`;
    }

    const ss = state.tableSort.bbSrs, sDir = ss.dir === "asc" ? 1 : -1;
    srsRows.sort((a, b) => {
      if (ss.col === "rank") return sDir * ((a.rank || 0) - (b.rank || 0));
      if (ss.col === "team") return sDir * String(a.team).localeCompare(String(b.team));
      if (ss.col === "record") return sDir * ((parseRecordWinPct(a.record)?.winPct || 0) - (parseRecordWinPct(b.record)?.winPct || 0));
      if (ss.col === "pf") return sDir * ((parseFloat(a.pf) || 0) - (parseFloat(b.pf) || 0));
      return sDir * ((a.rating || 0) - (b.rating || 0));
    });
    const srsBody = document.getElementById("betBetterSrsBody");
    const badge = document.getElementById("betBetterCountBadge");
    if (badge) badge.textContent = `${srsRows.length} SRS`;
    if (srsBody) {
      srsBody.innerHTML = srsRows.length ? srsRows.map(r => `
        <tr class="hover:bg-slate-800/30">
          <td class="px-4 py-2 text-slate-300 tabular-nums"><span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-violet-300">${escapeHtml(r.league)}</span> #${r.rank}</td>
          <td class="px-3 py-2 font-medium text-white">${escapeHtml(r.team)}</td>
          <td class="px-3 py-2 text-slate-300 tabular-nums">${escapeHtml(r.record)}</td>
          <td class="px-3 py-2 text-right font-semibold ${r.rating >= 0 ? "text-emerald-400" : "text-rose-400"} tabular-nums">${r.rating > 0 ? "+" : ""}${r.rating.toFixed(2)}</td>
          <td class="px-4 py-2 text-right text-slate-400 tabular-nums">${escapeHtml(String(r.pf))} / ${escapeHtml(String(r.pa))}</td>
        </tr>`).join("") : `<tr><td colspan="5" class="px-4 py-6 text-center text-slate-400">No SRS power rankings available for this filter. The BetBetter feed returned 0 SRS teams, so ratings fall back to the dashboard Elo from Recap & Standings. Set a CORS Proxy URL for full SRS data.</td></tr>`;
    }
  }

  return Object.freeze({ renderBetBetterPage });
});
