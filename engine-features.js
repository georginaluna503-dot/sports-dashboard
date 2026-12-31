// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * engine-features.js — Player Stats, Team Features & Model Blending (UMD)
 *
 * Developer Notes:
 * - Extracted from quant-engine.js. Requires the shared engine context (state, ratingStore, math).
 * - buildTeamAndPropFeatureStore calls ctx.bumpEngineVersion() so simulation caches invalidate.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EngineFeatures = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  const _MATH = (typeof globalThis !== "undefined" && globalThis.EngineMath)
    || (typeof require === "function" ? require("./engine-math.js") : null);

  function createFeatures(ctx) {
  const {
    state,
    canonicalTeamKey,
    DEFAULT_LGB_TREES,
    ratingStore,
    clamp,
    clampProb,
    evalLgbTree,
    SPORT_PYTH_EXP,
    bumpEngineVersion,
    teamNamesMatch,
    normalizeInjuryStatus
  } = ctx;
  function computePlayerCompositeValue(entry) {
    const st = entry?.stats || {};
    const g = (k) => Number(st[k]?.avg) || 0;
    const sp = String(entry?.sport || "other").toLowerCase();
    if (sp === "basketball") {
      return g("points") + g("rebounds") * 0.45 + g("assists") * 0.65 + g("steals") * 0.9 + g("blocks") * 0.85 + g("threes") * 0.35 - g("turnovers") * 0.5;
    }
    if (sp === "football") {
      return g("passing_yards") * 0.04 + g("passing_tds") * 2.2 + g("rushing_yards") * 0.1 + g("receiving_yards") * 0.1 + g("receptions") * 0.45 + g("points") * 0.5;
    }
    if (sp === "hockey") {
      return g("goals") * 2.2 + g("assists") * 1.4 + g("shots_on_goal") * 0.35 + g("saves") * 0.08 + g("points") * 1.2;
    }
    if (sp === "baseball") {
      return g("hits") * 1.1 + g("home_runs") * 2.4 + g("total_bases") * 0.6 + g("strikeouts") * 0.35 + g("points") * 0.4;
    }
    if (sp === "soccer") {
      return g("goals") * 2.5 + g("assists") * 1.6 + g("shots_on_target") * 0.55 + g("saves") * 0.25 + g("points") * 0.8;
    }
    if (sp === "tennis") {
      return g("aces") * 0.35 + g("winners") * 0.25 + g("break_points") * 0.8 + g("first_serve_pct") * 0.05 - g("double_faults") * 0.4 + g("points") * 0.15;
    }
    if (sp === "mma" || sp === "boxing") {
      return g("significant_strikes") * 0.12 + g("landed_punches") * 0.1 + g("takedowns") * 1.4 + g("knockdowns") * 2.5 + g("control_time") * 0.25 + g("points") * 0.2;
    }
    if (sp === "golf") {
      return g("birdies") * 1.1 + g("eagles") * 2.5 + g("strokes_gained") * 1.8 + g("gir_pct") * 0.04 + g("driving_distance") * 0.01;
    }
    if (sp === "racing") {
      const fin = g("avg_finish");
      return (fin > 0 ? Math.max(0, 22 - fin) * 0.35 : 0) + g("laps_led") * 0.12 + g("fastest_laps") * 1.2 + g("positions_gained") * 0.45;
    }
    if (sp === "esports") {
      return g("kills") * 0.8 + g("assists") * 0.45 + g("cs_per_min") * 0.3 + g("acs") * 0.02 - g("deaths") * 0.5 + g("points") * 0.3;
    }
    return g("points") + g("goals") + g("assists") * 0.6;
  }
  function rebuildSpforgeAgg() {
    const agg = new Map();
    for (const entry of ratingStore.playerStats.values()) {
      const sport = String(entry.sport || "other").toLowerCase();
      const val = computePlayerCompositeValue(entry);
      if (!Number.isFinite(val) || val <= 0) continue;
      const keys = new Set();
      const tk = canonicalTeamKey(entry.team || "");
      const pk = canonicalPlayerKey(entry.player || "");
      if (tk) keys.add(`${sport}|${tk}`);
      if (pk && (/^(tennis|mma|boxing|golf|racing|esports)$/.test(sport) || !tk)) keys.add(`${sport}|p:${pk}`);
      for (const key of keys) {
        const acc = agg.get(key) || { sum: 0, n: 0 };
        acc.sum += val; acc.n += 1; agg.set(key, acc);
      }
    }
    ratingStore.spforgeAgg = new Map();
    for (const [k, { sum, n }] of agg) if (n > 0) ratingStore.spforgeAgg.set(k, sum / n);
  }
  function getSpforgeTeamAggAdjustment(sportCat, awayName, homeName) {
    const lookup = (name) => {
      const tk = canonicalTeamKey(name);
      const pk = canonicalPlayerKey(name);
      return ratingStore.spforgeAgg.get(`${sportCat}|${tk}`) ?? ratingStore.spforgeAgg.get(`${sportCat}|p:${pk}`);
    };
    const aVal = lookup(awayName);
    const hVal = lookup(homeName);
    if (aVal === undefined && hVal === undefined) return 0;
    const scaleMap = {
      basketball: 0.10, football: 0.05, soccer: 0.04, hockey: 0.12, baseball: 0.12,
      tennis: 0.14, mma: 0.15, boxing: 0.15, golf: 0.18, racing: 0.16, esports: 0.14
    };
    const maxMap = {
      basketball: 2.5, football: 2.2, soccer: 0.38, hockey: 0.65, baseball: 0.65,
      tennis: 0.60, mma: 0.85, boxing: 0.85, golf: 0.90, racing: 0.75, esports: 0.60
    };
    const scale = scaleMap[sportCat] || 0.12;
    const maxAdj = maxMap[sportCat] || 1.2;
    return Math.max(-maxAdj, Math.min(maxAdj, ((hVal || 0) - (aVal || 0)) * scale));
  }

  function predictLightGBM(feats) {
    let margin = ratingStore.lgbTrees ? 0 : 0.08; for (const t of (ratingStore.lgbTrees || DEFAULT_LGB_TREES)) margin += evalLgbTree(t, feats);
    return clampProb(1 / (1 + Math.exp(-margin)));
  }
  function predictXGBoost(feats) {
    let margin = ratingStore.xgbTrees ? 0 : 0.06; for (const t of (ratingStore.xgbTrees || DEFAULT_LGB_TREES)) margin += evalLgbTree(t, feats);
    return clampProb(1 / (1 + Math.exp(-margin)));
  }

  function getEmpiricalWeights() {
    const cE = ratingStore.calibration.elo, cG = ratingStore.calibration.glicko2, cL = ratingStore.calibration.lightgbm;
    if (cE.count < 3 || cG.count < 3 || cL.count < 3) return { wElo: 0.30, wGlicko: 0.38, wLgb: 0.32, sampleCount: Math.min(cE.count, cG.count, cL.count) };
    const temp = 0.5, sE = Math.exp(-(cE.logLossSum / cE.count) / temp), sG = Math.exp(-(cG.logLossSum / cG.count) / temp), sL = Math.exp(-(cL.logLossSum / cL.count) / temp);
    const sum = sE + sG + sL;
    const raw = [sE / sum, sG / sum, sL / sum];
    const losses = [cE.logLossSum / cE.count, cG.logLossSum / cG.count, cL.logLossSum / cL.count];
    let best = 0;
    for (let i = 1; i < losses.length; i++) if (losses[i] < losses[best]) best = i;
    // Strong L2 shrinkage toward the best single model stops small-sample
    // noise from spreading weight near-equally across three models.
    const shrink = 0.5;
    const w = raw.map((v, i) => v * (1 - shrink) + (i === best ? shrink : 0));
    return { wElo: w[0], wGlicko: w[1], wLgb: w[2], sampleCount: cE.count, bestSingle: ["elo", "glicko2", "lightgbm"][best] };
  }

  const SPORT_AVG_SCORE = { basketball: 113.5, football: 22.8, baseball: 4.45, hockey: 3.05, soccer: 1.35, tennis: 1.5, mma: 28.5, boxing: 115.0, golf: 70.3, racing: 10.0, esports: 1.5, other: 10.5 };
  function getOuterBlendWeights(sportCat, mktEmbedded) {
    let wBase = 0.34, wRating = 0.38, wSport = 0.28;
    if (mktEmbedded) { const shift = wSport * 0.45; wSport -= shift; wRating += shift; }
    const sum = wBase + wRating + wSport;
    return { wBase: wBase / sum, wRating: wRating / sum, wSport: wSport / sum };
  }
  function resolveLeagueStatsAvg(sportCat = "other", leagueCode = "", staticAvg = 10.0) {
    const sc = String(sportCat || "other").toLowerCase();
    const lgLow = String(leagueCode || "").toLowerCase();
    const lsMap = state.leagueStats;
    if (lsMap && typeof lsMap === "object") {
      const candidate = lsMap[`${sc}:${lgLow}`] || Object.entries(lsMap).find(([k]) => k.startsWith(`${sc}:`))?.[1];
      const cats = Array.isArray(candidate?.categories) ? candidate.categories : [];
      const scoringVals = [];
      for (const cat of cats) {
        const cName = String(cat?.name || cat?.displayName || "").toLowerCase();
        if (!/(point|score|goal|run|offen)/.test(cName)) continue;
        const leaders = Array.isArray(cat?.leaders) ? cat.leaders : [];
        for (const ld of leaders.slice(0, 8)) {
          const v = Number(ld?.value);
          if (Number.isFinite(v) && v >= staticAvg * 0.72 && v <= staticAvg * 1.32) scoringVals.push(v);
        }
      }
      if (scoringVals.length >= 3) {
        const mean = scoringVals.reduce((a, b) => a + b, 0) / scoringVals.length;
        return Number((0.70 * staticAvg + 0.30 * mean).toFixed(2));
      }
    }
    const stRows = (state.standings || []).filter(r => {
      const gCnt = Number.isFinite(Number(r?.games))
        ? Number(r.games)
        : (Number(r?.wins || 0) + Number(r?.losses || 0) + Number(r?.ties || 0));
      return String(r?.sport || "").toLowerCase() === sc &&
        (!lgLow || String(r?.league || "").toLowerCase() === lgLow) &&
        gCnt >= 4 && Number.isFinite(Number(r?.pf)) && Number(r.pf) > 0;
    });
    if (stRows.length >= 6) {
      const pfAvg = stRows.reduce((s, r) => s + Number(r.pf), 0) / stRows.length;
      if (pfAvg >= staticAvg * 0.75 && pfAvg <= staticAvg * 1.25) {
        return Number((0.72 * staticAvg + 0.28 * pfAvg).toFixed(2));
      }
    }
    return staticAvg;
  }

  function getLeagueScoringBaseline(sportCat = "other", leagueCode = "") {
    const sc = String(sportCat || "other").toLowerCase(), lg = String(leagueCode || "").toUpperCase();
    let base;
    if (sc === "basketball") {
      if (lg === "WNBA") base = { avg: 82.5, homeAdv: 2.0, marginScale: 5.5, minTeam: 52, totalSigma: 13.0 };
      else if (/EURO|ACB|BBL|NBL/.test(lg)) base = { avg: 81.5, homeAdv: 2.8, marginScale: 5.5, minTeam: 55, totalSigma: 12.5 };
      else if (/NCAAB|NCAAM|MBB|COLLEGE/.test(lg)) base = { avg: 72.5, homeAdv: 3.2, marginScale: 6.0, minTeam: 45, totalSigma: 12.5 };
      else if (/NCAAW|WBB/.test(lg)) base = { avg: 67.5, homeAdv: 2.8, marginScale: 6.0, minTeam: 40, totalSigma: 12.5 };
      else base = { avg: 113.5, homeAdv: 2.5, marginScale: 6.5, minTeam: 75, totalSigma: 14.5 };
    } else if (sc === "football") {
      if (/NCAAF|CFB|COLLEGE/.test(lg)) base = { avg: 27.5, homeAdv: 2.5, marginScale: 8.5, minTeam: 7, totalSigma: 16.5 };
      else base = { avg: 22.8, homeAdv: 2.1, marginScale: 7.5, minTeam: 6, totalSigma: 13.8 };
    } else if (sc === "baseball") base = { avg: 4.45, homeAdv: 0.22, marginScale: 1.6, minTeam: 1.5, totalSigma: 3.6 };
    else if (sc === "hockey") base = { avg: 3.05, homeAdv: 0.20, marginScale: 1.1, minTeam: 1.1, totalSigma: 2.1 };
    else if (sc === "soccer") base = { avg: 1.35, homeAdv: 0.24, marginScale: 0.75, minTeam: 0.25, totalSigma: 1.45 };
    else if (sc === "tennis") base = { avg: 1.15, homeAdv: 0.0, marginScale: 0.8, minTeam: 0, totalSigma: 1.1 };
    else if (sc === "mma") base = { avg: 28.5, homeAdv: 0.0, marginScale: 1.2, minTeam: 25, totalSigma: 2.5 };
    else if (sc === "boxing") base = { avg: 114.0, homeAdv: 0.0, marginScale: 4.0, minTeam: 100, totalSigma: 8.0 };
    else if (sc === "golf") base = { avg: 70.3, homeAdv: 0.0, marginScale: 1.8, minTeam: 62, totalSigma: 4.0 };
    else if (sc === "esports") base = { avg: 1.25, homeAdv: 0.0, marginScale: 0.7, minTeam: 0, totalSigma: 1.1 };
    else base = { avg: 10.0, homeAdv: 0.4, marginScale: 3.0, minTeam: 0, totalSigma: 8.0 };
    if (/^(basketball|football|baseball|hockey|soccer)$/.test(sc)) {
      base.avg = resolveLeagueStatsAvg(sc, lg, base.avg);
    }
    return base;
  }
  function parseRecordWinPct(recStr = "") {
    const m = String(recStr || "").match(/(\d+)\s*-\s*(\d+)(?:\s*-\s*(\d+))?/);
    if (!m) return null;
    const w = parseInt(m[1], 10), l = parseInt(m[2], 10), t = m[3] ? parseInt(m[3], 10) : 0, g = w + l + t;
    return g > 0 ? { winPct: (w + 0.5 * t + 3) / (g + 6) } : null;
  }

  // Key normalization runs once per prop and per stored stat. Memoize these
  // pure string functions to cut Worker CPU on large slates.
  const playerKeyCache = new Map();
  // Common nickname aliases so feed names (Nic Claxton) and ESPN names
  // (Nicolas Claxton) resolve to the same player key.
  const PLAYER_NICKNAME_ALIASES = Object.freeze({
    nic: "nicholas", nick: "nicholas", nicolas: "nicholas",
    mike: "michael", chris: "christopher", matt: "matthew", josh: "joshua",
    will: "william", bill: "william", billy: "william", dave: "david",
    dan: "daniel", joe: "joseph", tony: "anthony", rob: "robert",
    bob: "robert", bobby: "robert", jim: "james", jimmy: "james",
    steve: "steven", stephen: "steven", greg: "gregory", pat: "patrick",
    ben: "benjamin", sam: "samuel"
  });
  function canonicalPlayerKey(name = "") {
    const raw = String(name || "");
    const hit = playerKeyCache.get(raw);
    if (hit !== undefined) return hit;
    const tokens = raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, " ")
      .replace(/[^a-z0-9]/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    const val = tokens.map(t => PLAYER_NICKNAME_ALIASES[t] || t).join("");
    if (playerKeyCache.size >= 5000) playerKeyCache.clear();
    playerKeyCache.set(raw, val);
    return val;
  }
  const statKeyCache = new Map();
  function normalizePlayerStatKey(rawLabel = "", sportCat = "") {
    const cacheKey = `${rawLabel}\u0000${sportCat}`;
    const hit = statKeyCache.get(cacheKey);
    if (hit !== undefined) return hit;
    const val = computeNormalizePlayerStatKey(rawLabel, sportCat);
    if (statKeyCache.size >= 5000) statKeyCache.clear();
    statKeyCache.set(cacheKey, val);
    return val;
  }
  function computeNormalizePlayerStatKey(rawLabel = "", sportCat = "") {
    const s = String(rawLabel || "").trim().toLowerCase(), sc = String(sportCat || "").toLowerCase();
    if (!s) return "";
    if (/^(points_per_minute|points_per_36|rebounds_per_minute|assists_per_minute|usage_proxy)$/.test(s)) return s;
    if (/^(yards_per_target|catch_rate|yards_per_carry|yards_per_attempt|opportunity_rate)$/.test(s)) return s;
    if (/^(goals_per_shot|shots_per_90|goals_per_90)$/.test(s)) return s;
    if (/^quarters?\b.*\b(?:3|three)\s*[- ]?point(?:er)?s?\b/i.test(s)) return "quarters_3pt";
    if (/^quarters?\b.*\b(?:5|five)\s*[- ]?point(?:er)?s?\b/i.test(s)) return "quarters_5pt";
    if (/(?:\bpoints?\b|\bpts?\b)\s*[+&]\s*(?:\brebounds?\b|\brebs?\b)\s*[+&]\s*(?:\bassists?\b|\basts?\b)|\bpra\b|p\s*\+\s*r\s*\+\s*a|pts\+?rebs?\+?asts?|points?[_ ]rebounds?[_ ]assists?|pts[_ ]reb[_ ]ast/.test(s)) return "pra";
    if (/\bp\s*\+\s*r\s*\+\s*a\b/.test(s)) return "pra";
    if (/\bp\s*\+\s*r\b|\bpts?\s*\+\s*rebs?\b/.test(s)) return "pts_rebs";
    if (/\bp\s*\+\s*a\b|\bpts?\s*\+\s*asts?\b/.test(s)) return "pts_asts";
    if (/\ba\s*\+\s*r\b|\basts?\s*\+\s*rebs?\b/.test(s)) return "rebs_asts";
    if (/\bb\s*\+\s*s\b|\bblks?\s*\+\s*stls?\b/.test(s)) return "blks_stls";
    if (/pts\+?rebs?|points\s*[+&]\s*rebounds/.test(s)) return "pts_rebs";
    if (/pts\+?asts?|points\s*[+&]\s*assists/.test(s)) return "pts_asts";
    if (/rebs?\+?asts?|rebounds\s*[+&]\s*assists/.test(s)) return "rebs_asts";
    if (/blks?\+?stls?|blocks\s*[+&]\s*steals/.test(s)) return "blks_stls";
    if (/goal\s*[+&]\s*assist/.test(s)) return "goal_assist";
    if (/rush\s*[+&]\s*rec\s*yards/.test(s)) return "rush_rec_yards";
    // Full feed labels use commas and "and" (for example "Total Points,
    // Rebounds, and Assists" or "Total Assists and Rebounds"). Fold those
    // separators into "+" before the combo checks so a combo never falls
    // through to a single component key such as "points" or "rebounds".
    const comboText = s.replace(/\btotals?\b/g, " ").replace(/\band\b/g, " + ").replace(/[,&/]/g, " + ").replace(/\s+/g, " ").trim();
    if (comboText !== s) {
      const cTokens = comboText.split("+").map(t => t.trim());
      const hasPts = cTokens.some(t => /^(?:points?|pts?|p)$/.test(t));
      const hasReb = cTokens.some(t => /^(?:rebounds?|rebs?|r)$/.test(t));
      const hasAst = cTokens.some(t => /^(?:assists?|asts?|a)$/.test(t));
      const hasBlk = cTokens.some(t => /^(?:blocks?|blks?|b)$/.test(t));
      const hasStl = cTokens.some(t => /^(?:steals?|stls?|s)$/.test(t));
      if (hasPts && hasReb && hasAst) return "pra";
      if (hasPts && hasReb && !hasAst) return "pts_rebs";
      if (hasPts && hasAst && !hasReb) return "pts_asts";
      if (hasAst && hasReb && !hasPts) return "rebs_asts";
      if (hasBlk && hasStl) return "blks_stls";
    }
    if (/^pts$|pointspergame|avgpoints|\bpoints\b/.test(s)) return "points";
    if (/^reb$|reboundspergame|avgrebounds|totalrebounds|\brebounds\b/.test(s)) return "rebounds";
    if (/^ast$|assistspergame|avgassists|\bassists\b/.test(s)) return "assists";
    if (/^3ptm$|^3pm$|^3pt$|^3p$|^threes?(_made)?$|three\s*-?point|\bthree\s*pointers?\b|3-pt|3-point|\bthrees\b|threes_made/.test(s)) return "threes";
    if (/^blk$|blocked\s*shots|\bblocks\b/.test(s)) return "blocks";
    if (/^stl$|\bsteals\b/.test(s)) return "steals";
    if (/^to$|turnovers/.test(s)) return "turnovers";
    if (/passingyards|passing\s*yards|pass\s*yards|pass\s*yds/.test(s)) return "passing_yards";
    if (/passingtouchdowns|passing\s*tds?|pass\s*tds?/.test(s)) return "passing_tds";
    if (/rushingyards|rushing\s*yards|rush\s*yards|rush\s*yds/.test(s)) return "rushing_yards";
    if (/receivingyards|receiving\s*yards|rec\s*yards|rec\s*yds/.test(s)) return "receiving_yards";
    if (/^rec$|receptions/.test(s)) return "receptions";
    if (/^so$|^k$|strikeouts/.test(s)) return "strikeouts";
    if (/^hr$|homeruns|home\s*runs/.test(s)) return "home_runs";
    if (/^h$|hits/.test(s) && sc === "baseball") return "hits";
    if (/^tb$|total\s*bases/.test(s)) return "total_bases";
    if (/^sog$|^shots$|^total\s*shots$|shots?\s*on\s*goal|shots_on_goal/.test(s)) return "shots_on_goal";
    if (/^sot$|shots\s*on\s*target/.test(s)) return "shots_on_target";
    if (/^sv$|saves/.test(s)) return "saves";
    if (/^g$|goals/.test(s)) return "goals";
    if (/^a$/.test(s) && (sc === "hockey" || sc === "soccer")) return "assists";
    if (/aces/.test(s)) return "aces";
    if (/double\s*faults?/.test(s)) return "double_faults";
    if (/first\s*serve/.test(s)) return "first_serve_pct";
    if (/break\s*points?/.test(s)) return "break_points";
    if (/winners/.test(s)) return "winners";
    if (/significant\s*strikes?|sig\.?\s*str/.test(s)) return "significant_strikes";
    if (/takedowns?|td/.test(s) && (sc === "mma" || sc === "boxing")) return "takedowns";
    if (/knockdowns?|kd/.test(s)) return "knockdowns";
    if (/control\s*time/.test(s)) return "control_time";
    if (/punches/.test(s)) return "landed_punches";
    if (/birdies/.test(s)) return "birdies";
    if (/eagles/.test(s)) return "eagles";
    if (/strokes?\s*gained|sg/.test(s)) return "strokes_gained";
    if (/gir|greens?\s*in\s*reg/.test(s)) return "gir_pct";
    if (/driving\s*dist/.test(s)) return "driving_distance";
    if (/avg\.?\s*finish|finish\s*pos/.test(s)) return "avg_finish";
    if (/laps?\s*led/.test(s)) return "laps_led";
    if (/fastest\s*lap/.test(s)) return "fastest_laps";
    if (/positions?\s*gained/.test(s)) return "positions_gained";
    if (/^kills?$|kills/.test(s)) return "kills";
    if (/^deaths?$|deaths/.test(s)) return "deaths";
    if (/cs\s*per\s*min|creep\s*score/.test(s)) return "cs_per_min";
    if (/acs|combat\s*score/.test(s)) return "acs";
    return s.replace(/[^a-z0-9]+/g, "_");
  }
  function parseStatNumericValue(raw) {
    if (typeof raw === "number") return Number.isFinite(raw) ? raw : NaN;
    const str = String(raw ?? "").trim();
    if (!str || str === "--" || str === "—") return NaN;
    if (/^\d+:\d{2}$/.test(str)) { const [m, s] = str.split(":").map(Number); return Number((m + s / 60).toFixed(2)); }
    if (/^\d+[-/]\d+$/.test(str)) { const f = parseFloat(str.split(/[-/]/)[0]); return Number.isFinite(f) ? f : NaN; }
    const n = parseFloat(str.replace(/[^+\-0-9.]/g, ""));
    return Number.isFinite(n) ? n : NaN;
  }

  function recordPlayerStatSample({ player, team = "", sport = "other", league = "", marketKey, value, source = "ESPN API", isSeasonAvg = false, isPrevSeason = false, alreadyPerGame = false, gamesPlayed = null, espnAthleteId = null, espnResolved = false, sampleKey = "", homeAway = null }) {
    // Scoreboard leaders are season totals. They must never enter per-game profiles.
    if (String(source || "") === "ESPN Leader" || /^ldr\|/.test(String(sampleKey || ""))) return;
    const pk = canonicalPlayerKey(player), mk = normalizePlayerStatKey(marketKey, sport), val = Number(value);
    if (!pk || !mk || !Number.isFinite(val) || val < 0) return;
    if (!ratingStore.playerStats.has(pk)) {
      ratingStore.playerStats.set(pk, {
        player: String(player).trim(), team: String(team || "").trim(),
        sport: String(sport || "other").toLowerCase(), league: String(league || "").toUpperCase(),
        espnAthleteId: espnAthleteId || null, espnResolved: Boolean(espnResolved),
        gamesPlayed: Number.isFinite(Number(gamesPlayed)) ? Number(gamesPlayed) : 0, stats: {}, lastSeen: Date.now()
      });
    }
    const entry = ratingStore.playerStats.get(pk);
    if (team && !entry.team) entry.team = String(team).trim();
    if (espnAthleteId) entry.espnAthleteId = espnAthleteId;
    if (espnResolved) entry.espnResolved = true;
    if (!isPrevSeason && Number.isFinite(Number(gamesPlayed)) && Number(gamesPlayed) > 0) entry.gamesPlayed = Number(gamesPlayed);
    else if (isPrevSeason && !entry.gamesPlayed && Number.isFinite(Number(gamesPlayed)) && Number(gamesPlayed) > 0) entry.gamesPlayed = Number(gamesPlayed);
    if (!entry.stats[mk]) entry.stats[mk] = { sum: 0, sumSq: 0, count: 0, avg: 0, sd: 0, curSeasonAvg: null, lastSeasonAvg: null, rSpecific: null, recentVals: [], recentHomeAway: [], keyedVals: {}, source, seenKeys: [] };
    const st = entry.stats[mk];
    if (!Array.isArray(st.seenKeys)) st.seenKeys = [];
    if (!Array.isArray(st.recentVals)) st.recentVals = [];
    if (!Array.isArray(st.recentHomeAway)) st.recentHomeAway = [];
    if (!st.keyedVals || typeof st.keyedVals !== "object") st.keyedVals = {};
    if (isSeasonAvg && !sampleKey) sampleKey = `season-summary|${isPrevSeason ? "previous" : "current"}`;
    if (sampleKey) { if (Array.isArray(st.seenKeys) && st.seenKeys.includes(sampleKey)) return; if (!Array.isArray(st.seenKeys)) st.seenKeys = []; st.seenKeys.push(sampleKey); if (st.seenKeys.length > 80) st.seenKeys.shift(); }
    if (isSeasonAvg) {
      const seasonGp = Number.isFinite(Number(gamesPlayed)) && Number(gamesPlayed) > 0 ? Number(gamesPlayed) : 1;
      // ESPN "averages" categories are already per-game; only total categories
      // (e.g. NHL/MLB season totals) need division by games played.
      const seasonAvgVal = isSeasonAvg && !alreadyPerGame && seasonGp > 1 ? (val / seasonGp) : val;
      if (isPrevSeason) st.lastSeasonAvg = Number(seasonAvgVal.toFixed(2)); else st.curSeasonAvg = Number(seasonAvgVal.toFixed(2));
      const w = isPrevSeason ? 1 : (st.count === 0 ? 4 : 3);
      st.sum += seasonAvgVal * w; st.sumSq += (seasonAvgVal * seasonAvgVal) * w; st.count += w;
    } else {
      st.sum += val; st.sumSq += val * val; st.count += 1;
      st.recentVals.push(val); if (st.recentVals.length > 24) st.recentVals.shift();
      const normHA = homeAway === "home" || homeAway === "away" ? homeAway : null;
      if (!Array.isArray(st.recentHomeAway)) st.recentHomeAway = [];
      while (st.recentHomeAway.length < st.recentVals.length - 1) st.recentHomeAway.push(null);
      st.recentHomeAway.push(normHA);
      if (st.recentHomeAway.length > st.recentVals.length) st.recentHomeAway = st.recentHomeAway.slice(-st.recentVals.length);
      if (sampleKey && !isSeasonAvg && !String(sampleKey).startsWith("season-summary")) {
        const parts = String(sampleKey).split("|");
        const evKey = (parts[0] === "gl" && parts.length >= 3) ? parts[2] : parts[0];
        if (evKey) { st.keyedVals = st.keyedVals || {}; st.keyedVals[evKey] = val; }
      }
      if (!isPrevSeason && (!entry.gamesPlayed || entry.gamesPlayed < st.recentVals.length)) entry.gamesPlayed = st.recentVals.length;
    }
    const mean = st.sum / st.count;
    st.avg = Number(mean.toFixed(2));
    st.sd = Number(Math.sqrt(Math.max(0, (st.sumSq / st.count) - (mean * mean))).toFixed(2));
    if (st.recentVals.length >= 3 && mean > 0.05) {
      const nR = st.recentVals.length, rMean = st.recentVals.reduce((a, b) => a + b, 0) / nR;
      const rVar = st.recentVals.reduce((a, b) => a + Math.pow(b - rMean, 2), 0) / Math.max(1, nR - 1);
      const effVar = Math.max(rMean * 1.12, rVar);
      st.rSpecific = Number(Math.max(0.05, Math.min(80, (rMean * rMean) / Math.max(1e-4, effVar - rMean))).toFixed(3));
    }
    st.source = source; entry.lastSeen = Date.now();
  }

  function combineStatProfiles(parts = [], baseMeta = {}) {
    if (parts.some(p => !p || p.count <= 0)) return null;
    const compSeasonAvgs = parts.map(p => Number.isFinite(Number(p.curSeasonAvg)) ? Number(p.curSeasonAvg) : (Number.isFinite(Number(p.avg)) ? Number(p.avg) : NaN));
    if (compSeasonAvgs.some(v => !Number.isFinite(v))) return null;
    const avg = Number(parts.reduce((s, p) => s + (Number.isFinite(Number(p.avg)) ? Number(p.avg) : 0), 0).toFixed(2));
    const count = Math.min(...parts.map(p => p.count));
    const minLen = Math.min(...parts.map(p => (p.recentVals || []).length));
    const recentVals = [];
    for (let i = 0; i < minLen; i++) {
      recentVals.push(Number(parts.reduce((s, p) => s + p.recentVals[p.recentVals.length - minLen + i], 0).toFixed(2)));
    }
    // Compute combo SD from the aligned summed series so correlated components
    // (for example points+rebounds+assists) keep their covariance.
    let sd = Number(Math.sqrt(parts.reduce((s, p) => s + p.sd * p.sd, 0)).toFixed(2));
    if (recentVals.length >= 2) {
      const mean = recentVals.reduce((a, b) => a + b, 0) / recentVals.length;
      const variance = recentVals.reduce((a, v) => a + (v - mean) * (v - mean), 0) / (recentVals.length - 1);
      sd = Number(Math.sqrt(Math.max(0, variance)).toFixed(2));
    }
    const curSeasonAvg = compSeasonAvgs.reduce((s, v) => s + v, 0);
    const lastSeasonAvg = parts.every(p => p.lastSeasonAvg !== null && p.lastSeasonAvg !== undefined && Number.isFinite(Number(p.lastSeasonAvg)))
      ? parts.reduce((s, p) => s + Number(p.lastSeasonAvg), 0) : null;
    return { avg, sd, count, recentVals, curSeasonAvg: Number(curSeasonAvg.toFixed(2)), lastSeasonAvg: lastSeasonAvg === null ? null : Number(lastSeasonAvg.toFixed(2)), source: parts[0].source, ...baseMeta };
  }

  function combineComboStatProfile(components = [], baseMeta = {}) {
    if (!Array.isArray(components) || !components.length || components.some(c => !c || !(Number(c.count) > 0))) return null;
    if (components.some(c => c.avg === null || c.avg === undefined || !Number.isFinite(Number(c.avg)))) return null;
    const compSeasonAvgs = components.map(c => Number.isFinite(Number(c.curSeasonAvg)) ? Number(c.curSeasonAvg) : (Number.isFinite(Number(c.avg)) ? Number(c.avg) : NaN));
    if (compSeasonAvgs.some(v => !Number.isFinite(v))) return null;
    const keyed = components.map(c => (c && c.keyedVals && typeof c.keyedVals === "object") ? c.keyedVals : {});
    const common = Object.keys(keyed[0]).filter(k => keyed.every(kv => Object.prototype.hasOwnProperty.call(kv, k) && Number.isFinite(Number(kv[k]))));
    const recentVals = [];
    // Sum only components that share the same game-log event key. Never align
    // unrelated rows by array index and never fall back to a single stat.
    if (common.length >= 1) {
      const ordered = Object.keys(keyed[0]).filter(k => common.includes(k));
      for (const k of ordered) {
        recentVals.push(Number(components.reduce((sum, c, i) => sum + Number(keyed[i][k]), 0).toFixed(4)));
      }
    }
    if (!recentVals.length) return null;
    const avg = recentVals.reduce((a, b) => a + b, 0) / recentVals.length;
    let sd;
    if (recentVals.length >= 2) {
      const mean = avg;
      const variance = recentVals.reduce((a, v) => a + (v - mean) * (v - mean), 0) / (recentVals.length - 1);
      sd = Math.sqrt(Math.max(0, variance));
    } else {
      sd = Math.sqrt(components.reduce((s, c) => s + Math.pow(Number(c.sd) || 0, 2), 0));
    }
    let rSpecific = null;
    if (recentVals.length >= 3 && avg > 0.05) {
      const nR = recentVals.length, rMean = recentVals.reduce((a, b) => a + b, 0) / nR;
      const rVar = recentVals.reduce((a, b) => a + Math.pow(b - rMean, 2), 0) / Math.max(1, nR - 1);
      const effVar = Math.max(rMean * 1.12, rVar);
      rSpecific = Number(Math.max(0.05, Math.min(80, (rMean * rMean) / Math.max(1e-4, effVar - rMean))).toFixed(3));
    }
    const count = recentVals.length;
    const curSeasonAvg = compSeasonAvgs.reduce((s, v) => s + v, 0);
    const lastSeasonAvg = components.every(c => c.lastSeasonAvg !== null && c.lastSeasonAvg !== undefined && Number.isFinite(Number(c.lastSeasonAvg)))
      ? components.reduce((s, c) => s + Number(c.lastSeasonAvg), 0) : null;
    return { avg: Number(avg.toFixed(2)), sd: Number(sd.toFixed(2)), count, recentVals, rSpecific, curSeasonAvg: Number(curSeasonAvg.toFixed(2)), lastSeasonAvg: lastSeasonAvg === null ? null : Number(lastSeasonAvg.toFixed(2)), source: components[0].source, ...baseMeta };
  }

  // Legacy caches or external writers may store player entries under the raw
  // feed name. Normalize both sides of the lookup with canonicalPlayerKey so
  // "P.J. Washington", "PJ Washington", and "Jaren Jackson Jr." all join.
  let playerStatsCanonicalIndex = { size: -1, map: null, firstKey: null, lastKey: null };
  function findPlayerStatEntryByCanonicalKey(pk) {
    const store = ratingStore.playerStats;
    if (!store || typeof store.entries !== "function") return null;
    const keys = Array.from(store.keys());
    const firstKey = keys[0] || null, lastKey = keys[keys.length - 1] || null;
    const idx = playerStatsCanonicalIndex;
    if (!idx.map || idx.size !== store.size || idx.firstKey !== firstKey || idx.lastKey !== lastKey) {
      const map = new Map();
      for (const [k, v] of store.entries()) {
        const ck = canonicalPlayerKey(k);
        if (ck && !map.has(ck)) map.set(ck, v);
      }
      playerStatsCanonicalIndex = { size: store.size, map, firstKey, lastKey };
    }
    return playerStatsCanonicalIndex.map.get(pk) || null;
  }
  // Enforce the player-prop Avg invariant: for GP > 0, Avg must be at least
  // sum(L_window) / GP - 0.01. When a stale summary field violates it, fall
  // back to the mean of the full game-log array.
  function enforceSeasonAvgInvariant(profile) {
    if (!profile || typeof profile !== "object") return profile;
    const gp = Number(profile.gamesPlayed);
    if (!Number.isFinite(gp) || gp <= 0) return profile;
    const recent = Array.isArray(profile.recentVals) ? profile.recentVals.map(Number).filter(v => Number.isFinite(v) && v >= 0) : [];
    if (!recent.length) return profile;
    const windowSize = Math.min(10, recent.length);
    const windowVals = recent.slice(-windowSize);
    const sumWindow = windowVals.reduce((a, b) => a + b, 0);
    const threshold = sumWindow / gp - 0.01;
    const current = Number(profile.curSeasonAvg !== null && profile.curSeasonAvg !== undefined ? profile.curSeasonAvg : profile.avg);
    if (Number.isFinite(current) && current >= threshold - 1e-9) return profile;
    const gameLogMean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const rounded = Number(gameLogMean.toFixed(2));
    return { ...profile, curSeasonAvg: rounded, avg: (profile.avg === null || profile.avg === undefined || !Number.isFinite(Number(profile.avg))) ? rounded : profile.avg };
  }
  // Compute mean and sd from the exact same cleaned game-log array. Invalid
  // or negative observations are dropped; an empty array yields null Avg/sd
  // instead of a mathematically impossible 0.0 Avg with a non-zero sd.
  function sanitizeStatProfile(statEntry) {
    if (!statEntry || typeof statEntry !== "object") return statEntry;
    const raw = Array.isArray(statEntry.recentVals) ? statEntry.recentVals : [];
    if (!raw.length) {
      const avgNum = statEntry.avg === null || statEntry.avg === undefined || statEntry.avg === "" ? null : Number(statEntry.avg);
      if (avgNum !== null && Number.isFinite(avgNum) && avgNum <= 0) return { ...statEntry, avg: null, sd: null };
      return statEntry;
    }
    const vals = raw.map(Number).filter(v => Number.isFinite(v) && v >= 0);
    if (!vals.length) return { ...statEntry, recentVals: [], avg: null, sd: null, curSeasonAvg: null, lastSeasonAvg: null };
    const n = vals.length;
    const mean = vals.reduce((a, b) => a + b, 0) / n;
    const variance = n >= 2 ? vals.reduce((a, v) => a + (v - mean) * (v - mean), 0) / (n - 1) : 0;
    return { ...statEntry, recentVals: vals, avg: Number(mean.toFixed(2)), sd: Number(Math.sqrt(Math.max(0, variance)).toFixed(2)) };
  }
  function getPlayerStatProfile(playerName = "", marketName = "", sportCat = "") {
    const pk = canonicalPlayerKey(playerName), mk = normalizePlayerStatKey(marketName, sportCat);
    if (!pk || !mk) return null;
    let entry = ratingStore.playerStats.get(pk);
    if (!entry) {
      entry = findPlayerStatEntryByCanonicalKey(pk);
      if (entry) ratingStore.playerStats.set(pk, entry);
    }
    if (!entry || !entry.stats) return null;
    const baseMeta = { team: entry.team, sport: entry.sport, league: entry.league, espnResolved: Boolean(entry.espnResolved), gamesPlayed: entry.gamesPlayed || 0, espnAthleteId: entry.espnAthleteId || null };
    const COMBO_MARKETS = new Set(["pra", "pts_rebs", "pts_asts", "rebs_asts", "blks_stls", "goal_assist", "rush_rec_yards"]);
    if (COMBO_MARKETS.has(mk)) {
      const s = entry.stats || {};
      if (mk === "pra") return enforceSeasonAvgInvariant(combineComboStatProfile([s.points, s.rebounds, s.assists], baseMeta));
      if (mk === "pts_rebs") return enforceSeasonAvgInvariant(combineComboStatProfile([s.points, s.rebounds], baseMeta));
      if (mk === "pts_asts") return enforceSeasonAvgInvariant(combineComboStatProfile([s.points, s.assists], baseMeta));
      if (mk === "rebs_asts") return enforceSeasonAvgInvariant(combineComboStatProfile([s.rebounds, s.assists], baseMeta));
      if (mk === "blks_stls") return enforceSeasonAvgInvariant(combineComboStatProfile([s.blocks, s.steals], baseMeta));
      if (mk === "goal_assist") return enforceSeasonAvgInvariant(combineStatProfiles([s.goals, s.assists], baseMeta));
      if (mk === "rush_rec_yards") return enforceSeasonAvgInvariant(combineStatProfiles([s.rushing_yards, s.receiving_yards], baseMeta));
      return null;
    }
    let statEntry = entry.stats[mk];
    if (!statEntry || !(statEntry.count > 0)) {
      // Stored market keys may come from an older alias (e.g. 3PTM, shots).
      // Re-normalize stored keys so feed aliases join the canonical enum.
      for (const k of Object.keys(entry.stats)) {
        if (normalizePlayerStatKey(k, sportCat) === mk && entry.stats[k] && entry.stats[k].count > 0) { statEntry = entry.stats[k]; break; }
      }
    }
    if (statEntry && statEntry.count > 0) return enforceSeasonAvgInvariant({ ...sanitizeStatProfile(statEntry), ...baseMeta });
    const s = entry.stats;
    if (mk === "pra") return enforceSeasonAvgInvariant(combineComboStatProfile([s.points, s.rebounds, s.assists], baseMeta));
    if (mk === "pts_rebs") return enforceSeasonAvgInvariant(combineComboStatProfile([s.points, s.rebounds], baseMeta));
    if (mk === "pts_asts") return enforceSeasonAvgInvariant(combineComboStatProfile([s.points, s.assists], baseMeta));
    if (mk === "rebs_asts") return enforceSeasonAvgInvariant(combineComboStatProfile([s.rebounds, s.assists], baseMeta));
    if (mk === "blks_stls") return enforceSeasonAvgInvariant(combineComboStatProfile([s.blocks, s.steals], baseMeta));
    if (mk === "goal_assist") return enforceSeasonAvgInvariant(combineStatProfiles([s.goals, s.assists], baseMeta));
    if (mk === "rush_rec_yards") return enforceSeasonAvgInvariant(combineStatProfiles([s.rushing_yards, s.receiving_yards], baseMeta));
    return null;
  }

  function getPropSignalForMatchup(awayName, homeName) {
    const aKey = canonicalTeamKey(awayName), hKey = canonicalTeamKey(homeName);
    return {
      sigA: ratingStore.propTeamSignals.get(aKey)?.ratio || 1.0,
      sigH: ratingStore.propTeamSignals.get(hKey)?.ratio || 1.0
    };
  }
  /**
   * Remove old ESPN Leader season totals from cached player profiles. Older
   * IndexedDB caches recorded cumulative season leaders as game samples, which
   * inflated counting-stat projections (especially NHL goal milestones).
   */
  function stripLeaderSamplesFromPlayerStats() {
    let cleanedProfiles = 0;
    for (const entry of ratingStore.playerStats.values()) {
      if (!entry || !entry.stats || typeof entry.stats !== "object") continue;
      let touched = false;
      for (const key of Object.keys(entry.stats)) {
        const st = entry.stats[key];
        if (!st || typeof st !== "object") continue;
        const seen = Array.isArray(st.seenKeys) ? st.seenKeys.map(String) : [];
        const hasLeaderSeen = seen.some(k => k.startsWith("ldr|"));
        const hasLeaderKeyed = Boolean(st.keyedVals && Object.prototype.hasOwnProperty.call(st.keyedVals, "ldr"));
        if (!hasLeaderSeen && !hasLeaderKeyed && st.source !== "ESPN Leader") continue;
        touched = true;
        const leaderVal = hasLeaderKeyed ? Number(st.keyedVals.ldr) : NaN;
        const recent = (Array.isArray(st.recentVals) ? st.recentVals : [])
          .map(Number)
          .filter(v => Number.isFinite(v) && !(Number.isFinite(leaderVal) && v === leaderVal));
        const keptKeys = Object.keys(st.keyedVals || {}).filter(k => k !== "ldr");
        const stripped = { ...st };
        if (!recent.length) { delete entry.stats[key]; continue; }
        const n = recent.length;
        const mean = recent.reduce((a, b) => a + b, 0) / n;
        const variance = n >= 2 ? recent.reduce((a, v) => a + (v - mean) * (v - mean), 0) / (n - 1) : 0;
        stripped.recentVals = recent;
        stripped.count = n;
        stripped.sum = recent.reduce((a, b) => a + b, 0);
        stripped.sumSq = recent.reduce((a, b) => a + b * b, 0);
        stripped.avg = Number(mean.toFixed(2));
        stripped.sd = Number(Math.sqrt(Math.max(0, variance)).toFixed(2));
        stripped.seenKeys = seen.filter(k => !k.startsWith("ldr|")).slice(-80);
        if (keptKeys.length) {
          const kv = {};
          for (const k of keptKeys) kv[k] = st.keyedVals[k];
          stripped.keyedVals = kv;
        } else {
          delete stripped.keyedVals;
        }
        if (n >= 3 && mean > 0.05) {
          const rMean = mean;
          const rVar = recent.reduce((a, v) => a + (v - rMean) * (v - rMean), 0) / Math.max(1, n - 1);
          const effVar = Math.max(rMean * 1.12, rVar);
          stripped.rSpecific = Number(Math.max(0.05, Math.min(80, (rMean * rMean) / Math.max(1e-4, effVar - rMean))).toFixed(3));
        } else {
          stripped.rSpecific = null;
        }
        stripped.source = keptKeys.length ? "ESPN Box" : (st.source === "ESPN Leader" ? "ESPN Box" : st.source);
        entry.stats[key] = stripped;
      }
      if (touched) cleanedProfiles += 1;
    }
    return cleanedProfiles;
  }
  let _featureStoreCacheKey = "";
  function featureStoreInputKey(games, props, standings, options) {
    let h = 2166136261 >>> 0;
    const mix = (s) => { for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } };
    mix(`asOf=${options && options.asOfTimestamp ? Number(options.asOfTimestamp) : ""}|`);
    for (const g of (Array.isArray(games) ? games : [])) {
      if (!g || !g.completed) continue;
      const firstBook = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds[0] : null;
      mix(`${g.id || ""}|${g.awayFull || g.away || ""}|${g.homeFull || g.home || ""}|${g.awayScore ?? ""}|${g.homeScore ?? ""}|${g.startTimestamp || 0}|${g.homeSpread ?? ""}|${g.spread ?? ""}|${g.overUnder ?? ""}|${g.total ?? ""}|${firstBook ? `${firstBook.homeSpread ?? ""},${firstBook.spread ?? ""},${firstBook.overUnder ?? ""},${firstBook.total ?? ""}` : ""};`);
    }
    for (const p of (Array.isArray(props) ? props : [])) {
      if (!p) continue;
      mix(`${p.team || ""}|${p.line ?? ""}|${p.projection ?? ""};`);
    }
    for (const st of (Array.isArray(standings) ? standings : [])) {
      if (!st) continue;
      mix(`${st.sport || ""}|${st.teamFull || st.team || ""}|${st.wins ?? ""}|${st.losses ?? ""}|${st.ties ?? ""}|${st.winPct ?? ""};`);
    }
    return `${(Array.isArray(games) ? games.length : 0)}:${h >>> 0}`;
  }
  function buildTeamAndPropFeatureStore(games = state.scores, props = state.props, standings = state.standings, options = {}) {
    const _cacheKey = featureStoreInputKey(games, props, standings, options);
    if (!(options && options.force) && _cacheKey === _featureStoreCacheKey) return;
    _featureStoreCacheKey = _cacheKey;
    bumpEngineVersion();
    ratingStore.standingsMap.clear();
    for (const st of (standings || [])) {
      if (!st || !st.sport) continue;
      const hasStandingValue = _MATH.hasNum;
      const gp = (Number(st.wins) || 0) + (Number(st.losses) || 0) + (Number(st.ties) || 0);
      const hasWinPct = hasStandingValue(st.winPct);
      const wp = hasWinPct ? (Number(st.winPct) > 1 ? Number(st.winPct) / 100 : Number(st.winPct)) : NaN;
      const rec = {
        winPct: Number.isFinite(wp) ? clampProb(wp) : 0.5,
        pf: Number(st.pf) || 0,
        pa: Number(st.pa) || 0,
        avgPf: Number(st.avgPf) || 0,
        avgPa: Number(st.avgPa) || 0,
        diff: Number(st.diff) || 0,
        games: gp,
        homeWinPct: hasStandingValue(st.homeWinPct) ? clampProb(Number(st.homeWinPct)) : null,
        awayWinPct: hasStandingValue(st.awayWinPct) ? clampProb(Number(st.awayWinPct)) : null,
        lastTenWinPct: hasStandingValue(st.lastTenWinPct) ? clampProb(Number(st.lastTenWinPct)) : null,
        streakNum: hasStandingValue(st.streakNum) ? clamp(Number(st.streakNum), -15, 15) : 0
      };
      for (const nm of [st.teamFull, st.team]) {
        const k = canonicalTeamKey(nm || "");
        if (k) ratingStore.standingsMap.set(`${st.sport}|${k}`, rec);
      }
    }
    const asOfRaw = Number(options && options.asOfTimestamp);
    const nowMs = Number.isFinite(asOfRaw) && asOfRaw > 0 ? asOfRaw : Date.now();
    const stats = new Map(), marketSeries = new Map();
    const hasScoreValue = _MATH.hasNum;
    const firstFinite = (...vals) => { for (const v of vals) { if (hasScoreValue(v)) return Number(v); } return NaN; };
    const addMarketSeries = (tk, sport, gameId, homeSpread, total) => {
      if (!Number.isFinite(homeSpread) && !Number.isFinite(total)) return;
      const k = `${sport}|${tk}`;
      if (!marketSeries.has(k)) marketSeries.set(k, { spread: {}, total: {}, team_total: {} });
      const series = marketSeries.get(k);
      const isHome = marketSeries.get(k)._homeKey === tk;
      const gid = String(gameId || `${sport}|${tk}`);
      if (Number.isFinite(homeSpread)) {
        const ownSpread = isHome ? homeSpread : -homeSpread;
        series.spread[gid] = Number(ownSpread.toFixed(3));
      }
      if (Number.isFinite(total)) {
        series.total[gid] = Number(total.toFixed(3));
        if (Number.isFinite(homeSpread)) {
          const ownTotal = isHome ? (total - homeSpread) / 2 : (total + homeSpread) / 2;
          series.team_total[gid] = Number(ownTotal.toFixed(3));
        }
      }
    };
    for (const g of games) {
      if (!g.completed || !hasScoreValue(g.awayScore) || !hasScoreValue(g.homeScore)) continue;
      const aNum = Number(g.awayScore), hNum = Number(g.homeScore);
      if (!Number.isFinite(aNum) || !Number.isFinite(hNum)) continue;
      const aKey = canonicalTeamKey(g.awayFull || g.away), hKey = canonicalTeamKey(g.homeFull || g.home);
      if (!aKey || !hKey) continue;
      const sport = g.sport || "other", daysAgo = g.startTimestamp > 0 ? Math.max(0, (nowMs - g.startTimestamp) / 86400000) : 7;
      const w = Math.exp(-0.005 * Math.min(180, daysAgo));
      const addSample = (tk, pf, pa) => {
        const k = `${sport}|${tk}`;
        if (!stats.has(k)) stats.set(k, { wSum: 0, wFor: 0, wAgainst: 0, games: 0, league: g.league || "" });
        const rec = stats.get(k); rec.wSum += w; rec.wFor += w * pf; rec.wAgainst += w * pa; rec.games += 1;
      };
      addSample(hKey, hNum, aNum); addSample(aKey, aNum, hNum);
      const firstBook = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds[0] : {};
      const homeSpread = firstFinite(g.homeSpread, g.spread, firstBook.homeSpread, firstBook.spread);
      const total = firstFinite(g.overUnder, g.total, firstBook.overUnder, firstBook.total);
      for (const [tk, homeFlag] of [[hKey, true], [aKey, false]]) {
        const k = `${sport}|${tk}`;
        if (!marketSeries.has(k)) marketSeries.set(k, { spread: {}, total: {}, team_total: {} });
        marketSeries.get(k)._homeKey = homeFlag ? tk : "";
        addMarketSeries(tk, sport, g.id || `${g.startTimestamp || ""}|${hKey}|${aKey}`, homeSpread, total);
      }
    }
    ratingStore.teamStats.clear();
    for (const [k, rec] of stats.entries()) {
      const sport = k.split("|")[0], leagueAvg = getLeagueScoringBaseline(sport, rec.league || "").avg;
      const shrink = rec.games / (rec.games + 4);
      const shrunkFor = shrink * (rec.wFor / Math.max(1e-6, rec.wSum)) + (1 - shrink) * leagueAvg;
      const shrunkAgainst = shrink * (rec.wAgainst / Math.max(1e-6, rec.wSum)) + (1 - shrink) * leagueAvg;
      const gamma = (sport === "basketball" && /WNBA|NCAAB|NCAAW|MBB|WBB|COLLEGE/i.test(rec.league || "")) ? 11.5 : (SPORT_PYTH_EXP[sport] || 2.0);
      const fPow = Math.pow(Math.max(0.1, shrunkFor), gamma), aPow = Math.pow(Math.max(0.1, shrunkAgainst), gamma);
      const loR = sport === "soccer" ? 0.55 : 0.45, hiR = sport === "soccer" ? 1.75 : 2.1;
      ratingStore.teamStats.set(k, { avgFor: shrunkFor, avgAgainst: shrunkAgainst, atk: clamp(shrunkFor / leagueAvg, loR, hiR), def: clamp(shrunkAgainst / leagueAvg, loR, hiR), pyth: fPow / (fPow + aPow), games: rec.games, keyedVals: marketSeries.get(k) || {} });
    }
    ratingStore.propTeamSignals.clear();
    const propAgg = new Map();
    for (const p of (props || [])) {
      const line = Number(p.line), proj = Number(p.projection);
      if (!Number.isFinite(line) || line <= 0 || !Number.isFinite(proj)) continue;
      const ratio = clamp(proj / line, 0.85, 1.15);
      const w = Math.sqrt(Math.max(1, line));
      for (const k of [p.team ? canonicalTeamKey(p.team) : ""].filter(Boolean)) {
        const acc = propAgg.get(k) || { wSum: 0, wVal: 0 };
        acc.wVal += ratio * w; acc.wSum += w; propAgg.set(k, acc);
      }
    }
    for (const [k, acc] of propAgg) {
      ratingStore.propTeamSignals.set(k, { ratio: acc.wSum > 0 ? acc.wVal / acc.wSum : 1.0 });
    }
  }
  function getTeamFeature(sportCat, teamName, leagueCode = "") {
    const tk = `${sportCat}|${canonicalTeamKey(teamName)}`;
    const rec = ratingStore.teamStats.get(tk);
    const st = ratingStore.standingsMap.get(tk);
    const avg = leagueCode ? getLeagueScoringBaseline(sportCat, leagueCode).avg : (SPORT_AVG_SCORE[sportCat] || 10.0);
    if (rec && st && st.games >= 5 && rec.games < 8) {
      const wRec = rec.games / (rec.games + st.games * 0.45);
      const stDiffPg = st.games > 0 ? (st.diff / st.games) : 0;
      const stAtk = clamp(1 + (stDiffPg / Math.max(1, avg)) * 0.5, 0.65, 1.45);
      const stDef = clamp(1 - (stDiffPg / Math.max(1, avg)) * 0.5, 0.65, 1.45);
      return {
        avgFor: rec.avgFor,
        avgAgainst: rec.avgAgainst,
        atk: wRec * rec.atk + (1 - wRec) * stAtk,
        def: wRec * rec.def + (1 - wRec) * stDef,
        pyth: wRec * rec.pyth + (1 - wRec) * st.winPct,
        games: Math.max(rec.games, st.games),
        standingsWinPct: st.winPct
      };
    }
    if (rec) return st ? { ...rec, standingsWinPct: st.winPct } : rec;
    if (st && st.games > 0) {
      const stDiffPg = st.diff / st.games;
      return {
        avgFor: avg + stDiffPg * 0.5,
        avgAgainst: Math.max(0.5, avg - stDiffPg * 0.5),
        atk: clamp(1 + (stDiffPg / Math.max(1, avg)) * 0.5, 0.65, 1.45),
        def: clamp(1 - (stDiffPg / Math.max(1, avg)) * 0.5, 0.65, 1.45),
        pyth: st.winPct,
        games: st.games,
        standingsWinPct: st.winPct
      };
    }
    return { avgFor: avg, avgAgainst: avg, atk: 1.0, def: 1.0, pyth: 0.5, games: 0 };
  }

  function getTeamEfficiencyAdj(sportCat, homeName, awayName) {
    if (!ratingStore.teamEfficiency || !ratingStore.teamEfficiency.size) return { eloAdj: 0, logitAdj: 0 };
    const eH = ratingStore.teamEfficiency.get(`${sportCat}|${canonicalTeamKey(homeName)}`);
    const eA = ratingStore.teamEfficiency.get(`${sportCat}|${canonicalTeamKey(awayName)}`);
    if (!eH || !eA) return { eloAdj: 0, logitAdj: 0 };
    let score = 0;
    const diff = (field) => (Number.isFinite(eH[field]) && Number.isFinite(eA[field]) ? eH[field] - eA[field] : 0);
    if (sportCat === "basketball") {
      if (Number.isFinite(eH.fgPct) && Number.isFinite(eA.fgPct)) score += (eH.fgPct - eA.fgPct) * 0.015;
      if (Number.isFinite(eH.threePct) && Number.isFinite(eA.threePct)) score += (eH.threePct - eA.threePct) * 0.008;
      if (Number.isFinite(eH.turnovers) && Number.isFinite(eA.turnovers)) score += (eA.turnovers - eH.turnovers) * 0.020;
      if (Number.isFinite(eH.rebounds) && Number.isFinite(eA.rebounds)) score += (eH.rebounds - eA.rebounds) * 0.010;
      score += diff("efgPct") * 0.010 + diff("orbPct") * 0.004 + diff("ftr") * 0.04 - diff("tovPct") * 0.008;
      if (Number.isFinite(eH.ortg) && Number.isFinite(eA.ortg) && Number.isFinite(eH.drtg) && Number.isFinite(eA.drtg)) {
        score += ((eH.ortg - eH.drtg) - (eA.ortg - eA.drtg)) * 0.003;
      }
    } else if (sportCat === "football") {
      if (Number.isFinite(eH.yardsPerPlay) && Number.isFinite(eA.yardsPerPlay)) score += (eH.yardsPerPlay - eA.yardsPerPlay) * 0.08;
      else if (Number.isFinite(eH.totalYards) && Number.isFinite(eA.totalYards)) score += (eH.totalYards - eA.totalYards) * 0.0012;
      if (Number.isFinite(eH.turnovers) && Number.isFinite(eA.turnovers)) score += (eA.turnovers - eH.turnovers) * 0.08;
      score += diff("turnoverLuck") * 0.035 + diff("thirdDownPct") * 0.003 + diff("redZonePct") * 0.002;
    } else if (sportCat === "hockey") {
      if (Number.isFinite(eH.shotsOnGoal) && Number.isFinite(eA.shotsOnGoal)) score += (eH.shotsOnGoal - eA.shotsOnGoal) * 0.015;
      score += diff("shotShare") * 0.004 - diff("pdo") * 0.0015 + diff("faceoffPct") * 0.0015;
    } else if (sportCat === "soccer") {
      if (Number.isFinite(eH.shotsOnGoal) && Number.isFinite(eA.shotsOnGoal)) score += (eH.shotsOnGoal - eA.shotsOnGoal) * 0.04;
      if (Number.isFinite(eH.possessionPct) && Number.isFinite(eA.possessionPct)) score += (eH.possessionPct - eA.possessionPct) * 0.006;
      score += diff("shotShare") * 0.004 - diff("pdo") * 0.0012 + diff("passAccuracy") * 0.002;
    }
    const logitAdj = clamp(score, -0.22, 0.22);
    return { eloAdj: logitAdj * 95, logitAdj };
  }

  // Cache per-team scratch totals for one injury/roster snapshot; avoids scanning
  // every injury for every game during matchup evaluation.
  let _scratchTeamCache = { key: "", teams: new Map(), avg: new Map(), injRef: null, injByTeam: new Map(), injLookup: new Map() };
  function computeRosterScratchEloDelta(sportCat, awayName, homeName) {
    if (!ratingStore.injuries || !ratingStore.injuries.size) {
      return { eloDeltaHome: 0, spreadDeltaHome: 0, awayScratches: 0, homeScratches: 0 };
    }
    let firstInjKey = null; for (const k of ratingStore.injuries.keys()) { firstInjKey = String(k); break; }
    const cacheKey = `${sportCat}|${ratingStore.injuries.size}|${ratingStore.playerStats.size}|${ratingStore.spforgeAgg?.size || 0}`;
    if (_scratchTeamCache.key !== cacheKey || _scratchTeamCache.injRef !== ratingStore.injuries || _scratchTeamCache.injFirst !== firstInjKey) _scratchTeamCache = { key: cacheKey, teams: new Map(), avg: new Map(), injRef: null, injFirst: firstInjKey, injByTeam: new Map(), injLookup: new Map() };
    const avgCache = _scratchTeamCache.avg;
    const teamAvgVal = (teamName) => {
      if (avgCache.has(teamName)) return avgCache.get(teamName);
      const key = canonicalTeamKey(teamName);
      const direct = ratingStore.spforgeAgg?.get?.(`${sportCat}|${key}`);
      if (Number.isFinite(direct) && direct > 0) { avgCache.set(teamName, direct); return direct; }
      if (ratingStore.spforgeAgg?.size) {
        const prefix = `${sportCat}|`;
        for (const [aggKey, val] of ratingStore.spforgeAgg) {
          if (!aggKey.startsWith(prefix) || aggKey.startsWith(`${prefix}p:`)) continue;
          if (teamNamesMatch(aggKey.slice(prefix.length), teamName) && Number.isFinite(val) && val > 0) { avgCache.set(teamName, val); return val; }
        }
      }
      avgCache.set(teamName, 12.0); return 12.0;
    };
    if (_scratchTeamCache.injRef !== ratingStore.injuries) {
      const byTeam = new Map();
      for (const [pk, inj] of ratingStore.injuries.entries()) {
        const w = normalizeInjuryStatus(inj?.statusCode || inj?.status || "").weight;
        if (w <= 0) continue;
        const injTeam = inj?.team || "";
        const tk = canonicalTeamKey(injTeam);
        if (!tk) continue;
        let rec = byTeam.get(tk);
        if (!rec) { rec = { name: injTeam, items: [] }; byTeam.set(tk, rec); }
        rec.items.push({ pk, inj, w, injTeam });
      }
      _scratchTeamCache.injRef = ratingStore.injuries; _scratchTeamCache.injFirst = firstInjKey; _scratchTeamCache.injByTeam = byTeam; _scratchTeamCache.injLookup = new Map();
    }
    const scratchInjForTeam = (teamName) => {
      const lk = _scratchTeamCache.injLookup;
      if (lk.has(teamName)) return lk.get(teamName);
      let rec = _scratchTeamCache.injByTeam.get(canonicalTeamKey(teamName)) || null;
      if (!rec) { for (const cand of _scratchTeamCache.injByTeam.values()) { if (teamNamesMatch(cand.name, teamName)) { rec = cand; break; } } }
      lk.set(teamName, rec); return rec;
    };
    const teamScratch = (teamName) => {
      const teams = _scratchTeamCache.teams;
      if (teams.has(teamName)) return teams.get(teamName);
      let loss = 0, cnt = 0;
      const recInj = scratchInjForTeam(teamName);
      if (recInj) for (const item of recInj.items) {
        const pk = item.pk, inj = item.inj, injTeam = item.injTeam, w = item.w;
        const pEntry = ratingStore.playerStats.get(pk)
          || ratingStore.playerStats.get(canonicalPlayerKey(pk))
          || ratingStore.playerStats.get(canonicalPlayerKey(inj?.player || ""));
        const rawVal = pEntry ? computePlayerCompositeValue(pEntry) : 0;
        const pVal = Number.isFinite(rawVal) && rawVal > 0 ? rawVal : teamAvgVal(injTeam);
        const baseAvg = Math.max(4.0, teamAvgVal(injTeam));
        const starRatio = clamp(pVal / baseAvg, 0.5, 2.6);
        loss += w * starRatio * (sportCat === "basketball" ? 24 : (sportCat === "football" ? 20 : 14));
        cnt++;
      }
      const rec = { loss, cnt }; teams.set(teamName, rec); return rec;
    };
    const awayRec = teamScratch(awayName), homeRec = teamScratch(homeName);
    const lossA = awayRec.loss, lossH = homeRec.loss, cntA = awayRec.cnt, cntH = homeRec.cnt;
    const eloDeltaHome = clamp(lossA - lossH, -85, 85);
    const eloPerPt = sportCat === "basketball" ? 28 : (sportCat === "football" ? 26 : 45);
    return {
      eloDeltaHome: Number(eloDeltaHome.toFixed(2)),
      spreadDeltaHome: Number((eloDeltaHome / eloPerPt).toFixed(2)),
      awayScratches: cntA,
      homeScratches: cntH
    };
  }

    return Object.freeze({
      computePlayerCompositeValue,
      computeRosterScratchEloDelta,
      rebuildSpforgeAgg,
      getSpforgeTeamAggAdjustment,
      predictLightGBM,
      predictXGBoost,
      getEmpiricalWeights,
      getOuterBlendWeights,
      resolveLeagueStatsAvg,
      getLeagueScoringBaseline,
      parseRecordWinPct,
      canonicalPlayerKey,
      normalizePlayerStatKey,
      parseStatNumericValue,
      recordPlayerStatSample,
      stripLeaderSamplesFromPlayerStats,
      getPlayerStatProfile,
      getPropSignalForMatchup,
      buildTeamAndPropFeatureStore,
      resetFeatureStoreCache: () => { _featureStoreCacheKey = ""; },
      getTeamFeature,
      getTeamEfficiencyAdj
    });
  }

  return Object.freeze({ createFeatures });
});
