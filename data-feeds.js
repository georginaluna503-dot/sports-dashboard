// @ts-check
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(root);
  } else {
    root.DataFeeds = factory(root);
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function (root) {
  "use strict";
  // observed-market-integrity-v1

  /** @type {any} */
  let _host = {
    getState: () => ({ settings: {}, dataSettings: {}, filters: {}, scores: [], props: [], betLedger: [], futures: [], providers: [], pregameSnapshots: {}, betBetterFeeds: {} }),
    CACHE_KEY: "apexquant_espn_dashboard_v3",
    SPORT_CONFIG: {},
    BETBETTER_BASE: "https://betbetter.world",
    BETBETTER_LEAGUES: [],
    BETBETTER_SPORTS: [],
    SHORT_CACHE_TTL_MS: 30000,
    getQE: () => root.QuantEngine || {},
    getEHO: () => root.EspnHistoricalOdds || {},
    log: () => {},
    renderProviderSyncBadge: () => {},
    renderAll: () => {},
    setSyncStatus: () => {},
    syncDataSettingsForm: () => {},
    initDashboardData: () => {},
    resetUiState: () => {}
  };

  const OWNER_SETTERS = {
    scores: "scores", props: "props", providers: "providers", futures: "providers",
    golfTournaments: "scores", standings: "feeds", teamHistory: "feeds", leagueStats: "feeds",
    news: "feeds", slowFeedCache: "feeds", dataSource: "scores", lastUpdated: "scores", betBetterProps: "props",
    betBetterRankings: "cache", betBetterPredictions: "cache", pregameSnapshots: "cache",
    betLedger: "cache", backtestResults: "cache"
  };
  /** @type {any} */
  const state = new Proxy({}, {
    get: (_, p) => _host.getState()[p],
    set: (_, p, v) => {
      const ownerName = OWNER_SETTERS[p];
      const owner = ownerName && _host.refreshStores?.[ownerName];
      const key = String(p);
      const setter = owner && owner[`set${key[0].toUpperCase()}${key.slice(1)}`];
      if (typeof setter === "function") setter(v);
      else _host.getState()[p] = v;
      return true;
    }
  });
  function setProviderSyncEntry(key, value) {
    const owner = _host.refreshStores?.providers;
    if (owner) owner.setProviderSyncEntry(key, value);
    else state.providerSync[key] = value;
  }

  function configure(opts = {}) {
    _host = { ..._host, ...opts };
  }

  const getQE = () => _host.getQE();
  const getEHO = () => _host.getEHO();
  const getCacheKey = () => _host.CACHE_KEY || "apexquant_espn_dashboard_v3";
  const SPORT_CONFIG = new Proxy({}, { get: (_, p) => _host.SPORT_CONFIG[p], ownKeys: () => Object.keys(_host.SPORT_CONFIG), getOwnPropertyDescriptor: (_, p) => Object.getOwnPropertyDescriptor(_host.SPORT_CONFIG, p) });
  const logTerminal = (tag, msg, level) => _host.log(tag, msg, level);
  const renderProviderSyncBadge = () => _host.renderProviderSyncBadge();
  const renderAll = () => _host.renderAll();
  const setSyncStatus = (mode, text) => _host.setSyncStatus(mode, text);

  const clamp = (...a) => getQE().clamp(...a);
  const clampProb = (...a) => getQE().clampProb(...a);
  const canonicalTeamKey = (...a) => getQE().canonicalTeamKey(...a);
  const canonicalPlayerKey = (...a) => getQE().canonicalPlayerKey(...a);
  const rebuildSpforgeAgg = (...a) => getQE().rebuildSpforgeAgg(...a);
  const normalizePlayerStatKey = (...a) => getQE().normalizePlayerStatKey(...a);
  const getStatDispersionCV = (...a) => getQE().getStatDispersionCV(...a);
  const parseAmericanOdds = (...a) => getQE().parseAmericanOdds(...a);
  const probToAmerican = (...a) => getQE().probToAmerican(...a);
  const noVigTwoWay = (...a) => getQE().noVigTwoWay(...a);
  const noVigMultiWay = (...a) => getQE().noVigMultiWay(...a);
  const impliedProb = (...a) => getQE().impliedProb(...a);
  const getPlayerStatProfile = (...a) => getQE().getPlayerStatProfile(...a);
  const getTeamFeature = (...a) => getQE().getTeamFeature(...a);
  const getLeagueScoringBaseline = (...a) => getQE().getLeagueScoringBaseline(...a);
  const prepareEngine = (...a) => getQE().prepareEngine(...a);
  const evaluateAllProps = (...a) => getQE().evaluateAllProps(...a);
  const evaluateAllMatchups = (...a) => getQE().evaluateAllMatchups(...a);
  const seedRatingsFromGames = (...a) => getQE().seedRatingsFromGames(...a);
  const runEspnCalibration = (...a) => getQE().runEspnCalibration(...a);
  const buildEvaluatedProps = (...a) => getQE().buildEvaluatedProps(...a);
  /** @type {any} */
  const ratingStore = new Proxy({}, { get: (_, p) => getQE().ratingStore?.[p] });
  const BETBETTER_BASE = "https://betbetter.world";
  const getBetBetterBase = () => _host.BETBETTER_BASE || BETBETTER_BASE;
  const getBetBetterLeagues = () => Array.isArray(_host.BETBETTER_LEAGUES) ? _host.BETBETTER_LEAGUES : [];
  const getBetBetterSports = () => Array.isArray(_host.BETBETTER_SPORTS) ? _host.BETBETTER_SPORTS : [];
  const SHORT_CACHE_TTL_MS = 30000;
  function resolveCacheTtlForUrl(url, fallbackTtlMs) {
    const SU = root.StatsUtils || (typeof require === "function" ? require("./stats-utils.js") : null);
    if (SU && typeof SU.resolveCacheTtlForUrl === "function") return SU.resolveCacheTtlForUrl(url, fallbackTtlMs, state.dataSettings, SHORT_CACHE_TTL_MS);
    // Standalone fallback when stats-utils.js is not loaded in the sandbox.
    if (Number.isFinite(fallbackTtlMs) && fallbackTtlMs !== SHORT_CACHE_TTL_MS) return fallbackTtlMs;
    const u = String(url || "").toLowerCase();
    const ttlMin = Number(state.dataSettings && state.dataSettings.cacheTtlMin);
    const slowTtl = Number.isFinite(ttlMin) && ttlMin > 0 ? Math.min(1800000, ttlMin * 60000) : 1800000;
    if (/\/injuries|\/standings|\/teams/.test(u)) return slowTtl;
    if (/\/gamelog|\/athlete|\/roster/.test(u)) return 600000;
    if (/\/odds|prizepicks|betbetter/.test(u)) return 90000;
    if (/\/scoreboard|\/summary/.test(u)) return 25000;
    return fallbackTtlMs || SHORT_CACHE_TTL_MS;
  }
  const shortJsonCache = new Map();

  const isValidHttpUrl = (...a) => getEHO().isValidHttpUrl(...a);
  const fetchJsonWithTimeout = (...a) => getEHO().fetchJsonWithTimeout(...a);
  const mapWithConcurrency = (...a) => getEHO().mapWithConcurrency(...a);
  const extractEspnScoreNumber = (...a) => getEHO().extractEspnScoreNumber(...a);
  const rebuildTeamInjuriesFromStore = (...a) => getEHO().rebuildTeamInjuriesFromStore(...a);
  const parseOddsSortable = (v) => {
    const n = Number(String(v ?? "").replace(/[^0-9+\-.]/g, ""));
    return Number.isFinite(n) ? n : 0;
  };
  async function fetchTextWithTimeout(url, timeoutMs = 7000) {
    const ttlMs = resolveCacheTtlForUrl(url, SHORT_CACHE_TTL_MS);
    if (shortJsonCache.has(url)) {
      const cached = shortJsonCache.get(url);
      if (Date.now() - cached.ts < ttlMs) return cached.data;
    }
    const withSlot = getEHO().runWithRequestSlot;
    const runLimited = typeof withSlot === "function" ? withSlot : (fn) => fn();
    logTerminal("REQ", `GET ${url}`);
    const txt = await runLimited(async () => {
      const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort("timeout"), timeoutMs);
      try {
        if (!isValidHttpUrl(url)) throw new Error("Invalid URL scheme");
        const rawProxy = String(state.dataSettings?.corsProxyUrl || "").trim();
        const proxy = (rawProxy && isValidHttpUrl(rawProxy)) ? rawProxy : "";
        let res;
        try {
          res = await fetch(url, { signal: ctrl.signal });
          if ((res.status === 403 || res.status === 429) && proxy && !url.startsWith(proxy)) {
            res = await fetch(`${proxy}${encodeURIComponent(url)}`, { signal: ctrl.signal });
          }
        } catch (netErr) {
          if (netErr?.name !== "AbortError" && proxy && !url.startsWith(proxy)) {
            res = await fetch(`${proxy}${encodeURIComponent(url)}`, { signal: ctrl.signal });
          } else {
            throw netErr;
          }
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return await res.text();
      } finally {
        clearTimeout(timer);
      }
    });
    if (shortJsonCache.size >= 200) { const ok = shortJsonCache.keys().next().value; if (ok !== undefined) shortJsonCache.delete(ok); }
    shortJsonCache.set(url, { ts: Date.now(), data: txt });
    return txt;
  }

  function parseSimpleCsv(csvText = "") {
    const lines = String(csvText || "").replace(/^\uFEFF/, "").split(/\r?\n/).map(ln => ln.trim()).filter(ln => ln && !ln.startsWith("#"));
    if (lines.length < 2) return [];
    const splitRow = (row) => {
      const out = []; let cur = "", inQ = false;
      for (let i = 0; i < row.length; i++) {
        const ch = row[i];
        if (ch === '"' && row[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') inQ = !inQ;
        else if (ch === "," && !inQ) { out.push(cur.trim()); cur = ""; }
        else cur += ch;
      }
      out.push(cur.trim());
      return out;
    };
    const headers = splitRow(lines[0]).map(h => h.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, ""));
    return lines.slice(1).map(ln => {
      const cols = splitRow(ln);
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = cols[idx] ?? ""; });
      return obj;
    });
  }

  function extractBetBetterArray(json) {
    if (Array.isArray(json)) return json;
    if (!json || typeof json !== "object") return [];
    for (const k of ["picks", "best_bets", "bestBets", "prop_bets", "propBets", "props", "player_props", "playerProps", "predictions", "games", "data", "items", "results", "rows", "records"]) {
      if (Array.isArray(json[k])) return json[k];
    }
    if (json.data && typeof json.data === "object" && !Array.isArray(json.data)) {
      for (const k of ["picks", "best_bets", "bestBets", "prop_bets", "propBets", "props", "player_props", "predictions", "games", "items", "results", "rows"]) {
        if (Array.isArray(json.data[k])) return json.data[k];
      }
    }
    return [];
  }

  function parseBetBetterFairOdds(rawOdds) {
    if (rawOdds === null || rawOdds === undefined || rawOdds === "") return null;
    const s = String(rawOdds).trim();
    const num = Number(s.replace(/[^0-9.+\-]/g, ""));
    if (!Number.isFinite(num)) return null;
    // Decimal odds (e.g. 1.65, 2.40) when not prefixed with + or - and between 1.01 and 25
    if (!/^[+\-]/.test(s) && num > 1.01 && num < 25) {
      return num >= 2 ? Math.round((num - 1) * 100) : Math.round(-100 / (num - 1));
    }
    return parseAmericanOdds(s, null);
  }

  function parseBetBetterLineSpec(raw) {
    if (raw === null || raw === undefined || raw === "") return { line: NaN, lineDisplay: null };
    const s = String(raw).trim();
    if (!s) return { line: NaN, lineDisplay: null };
    const plus = s.match(/^(\d+(?:\.\d+)?)\s*\+\s*$/);
    if (plus) {
      const n = parseFloat(plus[1]);
      return Number.isFinite(n) && n > 0 ? { line: Math.max(0.5, n - 0.5), lineDisplay: `${n}+` } : { line: NaN, lineDisplay: null };
    }
    const n = parseFloat(s.replace(/^\+/, ""));
    return Number.isFinite(n) ? { line: n, lineDisplay: String(n) } : { line: NaN, lineDisplay: null };
  }

  const BETBETTER_GAME_LINE_RE = /^(game|game lines?|moneyline|ml|3-way moneyline|head to head|draw no bet|spread|run lines?|puck lines?|handicap|totals?|total (?:goals|points|runs|sets|games)\b.*|over\/under|ou|both teams to score|btts|match result|1x2|double chance|to qualify|outright)$/i;
  // Game-line / team markets must never enter the Player Props store or ALL queue.
  const PROP_REJECT_MARKET_RE = /^(spreads?|h2h|moneyline|totals?)$/i;
  function bbTeamIdMatch(a, b) {
    const ka = canonicalTeamKey(a), kb = canonicalTeamKey(b);
    if (!ka || !kb) return false;
    if (ka === kb) return true;
    const shorter = ka.length <= kb.length ? ka : kb, longer = shorter === ka ? kb : ka;
    return shorter.length >= 3 && longer.startsWith(shorter);
  }
  function isRejectedGameLineProp(p) {
    if (!p || typeof p !== "object") return false;
    const fields = [p.market, p.marketType, p.market_type, p.type, p.betType, p.bet_type, p.stat, p.statType, p.stat_type, p.prop_type, p.category];
    for (const f of fields) {
      const v = String(f ?? "").trim();
      if (v && PROP_REJECT_MARKET_RE.test(v)) return true;
    }
    return false;
  }

  function cleanBetBetterMarketLabel(raw) {
    const s = String(raw || "").trim();
    if (!s || !/_/.test(s)) return s;
    const key = s.toLowerCase().replace(/[^a-z0-9+]+/g, "_").replace(/^_+|_+$/g, "");
    const map = {
      player_rush_yds: "Rushing Yards", rushing_yards: "Rushing Yards", rush_yards: "Rushing Yards",
      player_rec_yds: "Receiving Yards", receiving_yards: "Receiving Yards", rec_yards: "Receiving Yards",
      player_pass_yds: "Passing Yards", passing_yards: "Passing Yards", pass_yards: "Passing Yards",
      player_pass_tds: "Passing TDs", passing_tds: "Passing TDs",
      player_rush_tds: "Rushing TDs", rushing_tds: "Rushing TDs",
      player_rec_tds: "Receiving TDs", receiving_tds: "Receiving TDs",
      player_receptions: "Receptions", receptions: "Receptions",
      player_anytime_td: "Anytime TD", anytime_td: "Anytime TD"
    };
    if (map[key]) return map[key];
    const tokens = key.replace(/^player_/, "").split("_").filter(Boolean).map(tok => {
      if (tok === "yds" || tok === "yd") return "Yards";
      if (tok === "tds") return "TDs";
      if (tok === "td") return "TD";
      if (tok === "pts") return "Points";
      if (tok === "reb" || tok === "rebs") return "Rebounds";
      if (tok === "ast" || tok === "asts") return "Assists";
      if (tok === "stl") return "Steals";
      if (tok === "blk") return "Blocks";
      if (tok === "fg") return "FG";
      if (tok === "3pt") return "3PT";
      return tok.charAt(0).toUpperCase() + tok.slice(1);
    });
    return tokens.join(" ") || s;
  }

  /** @param {any} [opts] */
  function formatBetBetterSelectionLabel(opts = {}) {
    const { player, market, lineDisplay, side, isBinary, line } = opts || {};
    const pl = String(player || "").trim();
    const mk = cleanBetBetterMarketLabel(market) || "Prop";
    const ldRaw = (lineDisplay !== null && lineDisplay !== undefined && String(lineDisplay).trim() !== "") ? String(lineDisplay).trim() : (Number.isFinite(Number(line)) ? String(Number(line)) : "");
    const sd = /^(OVER|UNDER)$/i.test(String(side || "")) ? String(side).toUpperCase() : "";
    if (isBinary || /^(yes|no)$/i.test(ldRaw)) {
      const yn = /^(yes|no)$/i.test(ldRaw) ? ldRaw.charAt(0).toUpperCase() + ldRaw.slice(1).toLowerCase() : (sd === "UNDER" ? "No" : "Yes");
      return `${pl ? `${pl} \u2014 ` : ""}${mk} (${yn})`;
    }
    if (pl && sd) return `${pl} ${sd}${ldRaw ? ` ${ldRaw}` : ""} ${mk}`.replace(/\s+/g, " ").trim();
    if (pl) return `${pl} \u2014 ${mk}${ldRaw ? ` (${ldRaw})` : ""}`;
    return `${mk}${ldRaw ? ` (${ldRaw})` : ""}`;
  }

  function parseBetBetterSelection(selectionRaw, it = {}) {
    const sel = String(selectionRaw || "").trim();
    let player = String(it.player || it.player_name || it.athlete || it.name || "").trim();
    let market = String(it.market || it.stat || it.stat_type || it.prop_type || it.category || "").trim();
    const explicitLine = parseBetBetterLineSpec(it.line ?? it.prop_line ?? it.threshold ?? it.value);
    let line = explicitLine.line;
    let lineDisplay = explicitLine.lineDisplay;
    let side = String(it.pick ?? it.side ?? it.signal ?? "").toUpperCase();
    if (!/^(OVER|UNDER)$/.test(side)) side = null;
    let isBinary = false;

    if (sel) {
      // Pattern 1: "Player Name Over/Under 25.5 Points"
      const ouMatch = sel.match(/^(.+?)\s+(Over|Under|O|U)\s+(\d+(?:\.\d+)?)\s*(.*)$/i);
      if (ouMatch) {
        if (!player) player = ouMatch[1].trim();
        if (!side) side = /^U/i.test(ouMatch[2]) ? "UNDER" : "OVER";
        if (!Number.isFinite(line)) { line = parseFloat(ouMatch[3]); lineDisplay = String(line); }
        if (!market) market = (ouMatch[4] || "").trim() || "Prop";
      } else {
        // Pattern 2: "Player Name 2+ Shots on Target" or "Player Name Anytime Goalscorer"
        const plusMatch = sel.match(/^(.+?)\s+(\d+)\+\s*(.+)$/);
        if (plusMatch) {
          if (!player) player = plusMatch[1].trim();
          if (!side) side = "OVER";
          if (!Number.isFinite(line)) {
            const n = parseInt(plusMatch[2], 10);
            line = Math.max(0.5, n - 0.5);
            lineDisplay = `${n}+`;
          }
          if (!market) market = plusMatch[3].trim();
        } else {
          const binMatch = sel.match(/^(.+?)\s+(Anytime Goal ?Scorer|To Score(?: Anytime)?|To Record .*|First Goal ?Scorer|Yes|No)$/i);
          if (binMatch) {
            if (!player) player = binMatch[1].trim();
            if (!side) side = /^no$/i.test(binMatch[2]) ? "UNDER" : "OVER";
            if (!Number.isFinite(line)) { line = 0.5; isBinary = true; lineDisplay = /^no$/i.test(binMatch[2]) ? "No" : "Yes"; }
            if (!market) market = binMatch[2].trim();
          } else {
            if (!player) player = sel;
            if (!market) market = sel;
          }
        }
      }
    }
    const binaryMarketText = /\b(anytime goalscorer|anytime goal scorer|to score(?: anytime)?|first goalscorer|first goal scorer|to record\b.*|yes\/no)\b/i;
    if (binaryMarketText.test(market || "") || binaryMarketText.test(sel)) isBinary = true;
    if (!side && it.verdict) {
      const vUp = String(it.verdict).toUpperCase();
      if (/\bUNDER\b/.test(vUp)) side = "UNDER";
      else if (/\bOVER\b/.test(vUp)) side = "OVER";
    }
    // Only verified binary markets may use the 0.5 yes/no threshold. Items
    // without a parseable line are skipped instead of receiving a made-up line.
    if (!Number.isFinite(line) && isBinary) line = 0.5;
    if (isBinary) {
      if (!side) side = /\bno\b/i.test(market || "") && !/\byes\b/i.test(market || "") ? "UNDER" : "OVER";
      lineDisplay = side === "UNDER" ? "No" : "Yes";
    }
    return { player, market: cleanBetBetterMarketLabel(market) || "Prop", line, lineDisplay, side, isBinary, selection: sel };
  }

  function parseBetBetterTimestamp(raw) {
    if (raw === undefined || raw === null || raw === "") return null;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw) || raw <= 0) return null;
      return raw < 1e12 ? raw * 1000 : raw;
    }
    const s = String(raw).trim();
    if (!s) return null;
    if (/^\d{10,13}$/.test(s)) {
      const n = Number(s);
      return n < 1e12 ? n * 1000 : n;
    }
    const ms = Date.parse(s);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  function parseBetBetterStartTime(it = {}) {
    let ts = parseBetBetterTimestamp(it.startTimestamp ?? it.commence_time ?? it.start_time ?? it.gameTimeUtc ?? it.game_time_utc ?? it.startTimeUtc ?? it.game_time ?? it.date_time ?? it.date);
    if (!ts && it.date_utc) {
      const tm = String(it.time_utc || "").trim();
      const t = tm ? (tm.length <= 5 ? `${tm}:00` : tm) : "12:00:00";
      ts = parseBetBetterTimestamp(`${it.date_utc}T${t}Z`);
    }
    return ts;
  }

  function parseBetBetterProps(items = [], cfg) {
    const out = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (!it || typeof it !== "object") continue;
      const kindStr = String(it.type || it.bet_type || it.market_type || it.category || "").toLowerCase();
      const hasExplicitPlayer = Boolean(it.player || it.player_name || it.athlete);
      const itemMarketRaw = String(it.market || it.stat || it.stat_type || it.prop_type || "").trim();
      const gameLineMarket = BETBETTER_GAME_LINE_RE.test(itemMarketRaw);
      if (!hasExplicitPlayer && (gameLineMarket || /^(game|moneyline|ml|spread|total|game_line|best_bet|game_lines)$/.test(kindStr))) continue;
      const parsedSel = parseBetBetterSelection(it.selection || it.pick_text || it.title || "", it);
      const player = parsedSel.player;
      const market = parsedSel.market;
      const line = parsedSel.line;
      if (!player || !market || !Number.isFinite(line)) continue;
      // Player Props must never ingest team/game lines (spreads, h2h, totals).
      if (PROP_REJECT_MARKET_RE.test(String(market || "").trim()) || isRejectedGameLineProp(it)) continue;
      const locked = it.locked === true || String(it.locked || "").toLowerCase() === "true";

      const proj = parseFloat(it.projection ?? it.predicted ?? it.model_projection ?? it.proj ?? it.expected ?? it.mean ?? it.fair_value);
      const gameStr = String(it.game || it.matchup || "").trim();
      const team = String(it.team || it.team_abbr || "").trim();
      const opp = String(it.opponent || it.opp || "").trim();
      const bbSignal = parsedSel.side;

      const bbFairOdds = parseBetBetterFairOdds(it.fairOdds ?? it.fair_odds);
      const rawSingleOdds = parseBetBetterFairOdds(it.odds ?? it.book_odds);
      let overOdds = parseBetBetterFairOdds(it.over_odds ?? it.overOdds);
      let underOdds = parseBetBetterFairOdds(it.under_odds ?? it.underOdds);
      const hasBookOdds = Number.isFinite(rawSingleOdds) || Number.isFinite(overOdds) || Number.isFinite(underOdds);
      if (!Number.isFinite(overOdds) && !Number.isFinite(underOdds)) {
        overOdds = null; underOdds = null;
        if (Number.isFinite(rawSingleOdds)) {
          if (bbSignal === "UNDER") underOdds = rawSingleOdds;
          else overOdds = rawSingleOdds;
        }
      } else {
        if (!Number.isFinite(overOdds)) overOdds = null;
        if (!Number.isFinite(underOdds)) underOdds = null;
      }

      const rawHit = parseFloat(it.hit_rate ?? it.hitRate ?? it.l10_hit_rate ?? it.l5_hit_rate);
      const bbHitRate = Number.isFinite(rawHit) ? (rawHit <= 1 ? Number((rawHit * 100).toFixed(1)) : Number(rawHit.toFixed(1))) : null;
      const rawProbStr = String(it.winProbabilityPct ?? it.win_probability_pct ?? it.win_prob_pct ?? it.modelProbabilityPct ?? it.model_probability_pct ?? it.win_prob ?? it.prob ?? it.probability ?? "").replace(/%/g, "");
      const rawProb = parseFloat(rawProbStr);
      const bbWinProb = Number.isFinite(rawProb) ? clampProb(rawProb > 1 ? rawProb / 100 : rawProb) : null;
      const bbWinProbabilityPct = Number.isFinite(bbWinProb) ? Number((bbWinProb * 100).toFixed(1)) : null;
      const bbConfidence = it.confidence !== undefined && it.confidence !== null && String(it.confidence).trim() !== "" ? String(it.confidence).trim() : null;
      const rawVerdict = it.verdict !== undefined && it.verdict !== null && String(it.verdict).trim() !== "" ? String(it.verdict).trim() : "";
      const isShortVerdict = Boolean(rawVerdict && rawVerdict.length <= 32 && !/[.!?]\s/.test(rawVerdict));
      const bbVerdict = isShortVerdict ? rawVerdict : null;
      const bbVerdictText = rawVerdict && !isShortVerdict ? rawVerdict : null;
      const bbEdge = parseFloat(it.edge ?? it.ev ?? it.ev_pct);
      const matchup = gameStr || (opp ? `${team || cfg.league} vs ${opp}` : (team || cfg.league));
      const selSlug = canonicalPlayerKey(parsedSel.selection || market);
      const bbQuoteAt = parseBetBetterTimestamp(it.sourceQuoteAt ?? it.updatedAt ?? it.updated_at ?? it.lastUpdated ?? it.last_updated ?? it.timestamp ?? it.createdAt ?? it.created_at ?? cfg?.updatedUtc);
      const selectionLabel = formatBetBetterSelectionLabel({ player, market, lineDisplay: parsedSel.lineDisplay || (Number.isFinite(line) ? String(line) : ""), side: bbSignal, isBinary: parsedSel.isBinary, line });
      const startTimestamp = parseBetBetterStartTime(it);

      out.push({
        id: `bb_${cfg.league}_${canonicalPlayerKey(player)}_${selSlug}_${line}_${String(bbSignal || "").toUpperCase()}`,
        sport: cfg.sportCat,
        league: cfg.league,
        player,
        team,
        opp,
        game: gameStr || matchup,
        selection: selectionLabel,
        matchup,
        market,
        line,
        lineDisplay: parsedSel.lineDisplay || null,
        locked,
        allowedWagerTypes: (parsedSel.isBinary && parsedSel.side === "OVER") ? "over" : "under_or_over",
        projection: Number.isFinite(proj) ? proj : line,
        hasModelProjection: Number.isFinite(proj),
        bbProjection: Number.isFinite(proj) ? proj : null,
        bbHitRate,
        bbWinProb,
        bbWinProbabilityPct,
        bbFairOdds,
        bbConfidence,
        bbVerdict,
        bbVerdictText,
        bbEdge: Number.isFinite(bbEdge) ? bbEdge : null,
        bbSignal: /^(OVER|UNDER)$/.test(bbSignal) ? bbSignal : null,
        importedBb: Boolean(cfg.imported),
        sd: Math.max(0.5, Math.abs(line) * getStatDispersionCV(market, cfg.sportCat)),
        overOdds,
        underOdds,
        hasBookOdds,
        sportsbook: "BetBetter",
        source: "BetBetter",
        receivedAt: Date.now(),
        parsedAt: Date.now(),
        sourceQuoteAt: bbQuoteAt,
        quoteTs: bbQuoteAt,
        startTimestamp,
        dateIso: String(it.gameTimeUtc ?? it.commence_time ?? it.start_time ?? it.game_time ?? it.date_time ?? it.date ?? "").trim() || null,
        gameDateTime: it.gameTimeUtc || it.game_time || it.commence_time || it.date || "Upcoming"
      });
    }
    return out;
  }

  const BETBETTER_BROWSER_BLOCKED_LEAGUE_PATHS = Object.freeze(["tennis/atp", "tennis/wta", "soccer/world-cup"]);

  async function fetchBetBetterFeeds({ log = true, evaluate = true } = {}) {
    if (!state.dataSettings.enableBetBetter) {
      setProviderSyncEntry("betbetter", { status: "idle", detail: "Disabled" });
      renderProviderSyncBadge();
      return { okHits: 0, srsCount: 0, propsCount: 0, predsCount: 0 };
    }
    const bbBase = String(state.dataSettings.betBetterBaseUrl || getBetBetterBase()).replace(/\/+$/, "");
    const bbConc = Math.max(2, Math.min(12, Number(state.dataSettings.maxConcurrency) || 6));
    const bbTimeout = Math.max(2000, Math.min(15000, Number(state.dataSettings.requestTimeoutMs) || 6500));
    setProviderSyncEntry("betbetter", { status: "syncing", detail: "Fetching..." });
    renderProviderSyncBadge();
    const hasProxy = Boolean(String(state.dataSettings?.corsProxyUrl || "").trim());
    // In a browser with no CORS proxy, BetBetter power-ranking CSV files and
    // dead league paths fail CORS/404. Skip them and log one honest warning.
    const browserNoCors = typeof window !== "undefined" && typeof document !== "undefined" && !hasProxy;
    const allBbLeagues = getBetBetterLeagues();
    const allBbSports = getBetBetterSports();
    const scopedLeagues = state.sportCat === "all" ? allBbLeagues : allBbLeagues.filter(l => l.sportCat === state.sportCat);
    const targetLeagues = scopedLeagues.filter(l => !(browserNoCors && BETBETTER_BROWSER_BLOCKED_LEAGUE_PATHS.includes(l.path)));
    const targetSports = state.sportCat === "all" ? allBbSports : allBbSports.filter(s => s.sportCat === state.sportCat);
    const skippedBrowserFeeds = [];
    if (browserNoCors) {
      const skippedPaths = scopedLeagues.filter(l => BETBETTER_BROWSER_BLOCKED_LEAGUE_PATHS.includes(l.path)).map(l => l.path);
      if (skippedPaths.length) skippedBrowserFeeds.push(`league paths ${skippedPaths.join(", ")}`);
      if (targetSports.length) skippedBrowserFeeds.push("power-rankings CSV");
    }

    const bbProps = [];
    const bbRankings = [];
    const bbPreds = [];
    let okHits = 0;
    let netFails = 0;
    let corsAborted = false;

    await mapWithConcurrency(targetLeagues, bbConc, async (cfg) => {
      if (corsAborted) return;
      try {
        const onBbErr = (err) => {
          const msg = String(err?.message || "");
          if (err?.name === "TypeError" || /Failed to fetch|NetworkError|Load failed/i.test(msg)) {
            netFails++;
            if (!hasProxy && okHits === 0 && netFails >= 3 && !corsAborted) {
              corsAborted = true;
              logTerminal("WARN", "BetBetter blocked by browser CORS (set CORS Proxy URL in Data Settings or import JSON).", "warn");
            }
          }
          return null;
        };
        const [bestRes, propRes] = await Promise.all([
          fetchJsonWithTimeout(`${bbBase}/${cfg.path}/best-bets?format=json&v=3.6`, bbTimeout).catch(onBbErr),
          fetchJsonWithTimeout(`${bbBase}/${cfg.path}/prop-bets?format=json&v=3.6`, bbTimeout).catch(onBbErr)
        ]);
        if (corsAborted) return;
        let gotBestForLeague = false;
        if (bestRes) {
          okHits++;
          const arr = extractBetBetterArray(bestRes);
          if (arr.length) gotBestForLeague = true;
          for (const b of arr) bbPreds.push({ ...b, sportCat: cfg.sportCat, league: cfg.league, kind: "best-bet" });
        }
        let gotPropsForLeague = false;
        if (propRes) {
          okHits++;
          const parsed = parseBetBetterProps(extractBetBetterArray(propRes), { ...cfg, updatedUtc: propRes.updatedUtc || null });
          if (parsed.length) { bbProps.push(...parsed); gotPropsForLeague = true; }
        }
        if (!bestRes || !propRes || !gotBestForLeague || !gotPropsForLeague) {
          const picksRes = await fetchJsonWithTimeout(`${bbBase}/${cfg.path}/picks?format=json&v=3.6`, bbTimeout).catch(() => null);
          if (picksRes) {
            okHits++;
            const arr = extractBetBetterArray(picksRes);
            if (!gotPropsForLeague) {
              const parsedPicks = parseBetBetterProps(arr, { ...cfg, updatedUtc: picksRes.updatedUtc || null });
              if (parsedPicks.length) bbProps.push(...parsedPicks);
            }
            if (!gotBestForLeague) {
              for (const b of arr) {
                const kt = String(b?.type || b?.bet_type || "").toLowerCase();
                if (!b?.player && !b?.player_name && (!kt || /^(game|moneyline|ml|spread|total|game_line|best_bet)$/.test(kt))) {
                  bbPreds.push({ ...b, sportCat: cfg.sportCat, league: cfg.league, kind: "best-bet" });
                }
              }
            }
          }
        }
      } catch (_) {}
    });

    if (!corsAborted) await mapWithConcurrency(targetSports, bbConc, async (cfg) => {
      if (corsAborted) return;
      try {
        const [predRes, srsCsv] = await Promise.all([
          fetchJsonWithTimeout(`${bbBase}/predicted-scores/${cfg.path}?format=json&v=3.6`, bbTimeout).catch(() => null),
          browserNoCors ? Promise.resolve(null) : fetchTextWithTimeout(`${bbBase}/power-rankings/${cfg.path}?format=csv&v=3.6`, bbTimeout).catch(() => null)
        ]);
        let predArr = predRes ? extractBetBetterArray(predRes) : [];
        if (predRes) okHits++;
        if (!predArr.length) {
          const predCsv = await fetchTextWithTimeout(`${bbBase}/predicted-scores/${cfg.path}?format=csv&v=3.6`, bbTimeout).catch(() => null);
          if (predCsv && !/^<!doctype|<html/i.test(predCsv.trim())) {
            okHits++;
            predArr = parseSimpleCsv(predCsv);
          }
        }
        for (const p of predArr) bbPreds.push({ ...p, sportCat: cfg.sportCat, league: cfg.label, kind: "predicted-score" });
        if (srsCsv && !/^<!doctype|<html/i.test(srsCsv.trim())) {
          okHits++;
          const rows = parseSimpleCsv(srsCsv);
          for (const r of rows) {
            const team = r.team || r.team_name || r.name || "";
            const rating = parseFloat(r.srs ?? r.rating ?? r.power_rating ?? r.score);
            if (!team || !Number.isFinite(rating)) continue;
            const key = `${cfg.sportCat}:${cfg.label.toUpperCase()}:${canonicalTeamKey(team)}`;
            const fallbackKey = `${cfg.sportCat}:${canonicalTeamKey(team)}`;
            const winsN = parseInt(r.wins ?? r.w ?? "", 10), lossesN = parseInt(r.losses ?? r.l ?? "", 10), drawsN = parseInt(r.draws ?? r.d ?? "0", 10) || 0;
            const record = r.record || r.w_l || r.wl || (Number.isFinite(winsN) && Number.isFinite(lossesN) ? `${winsN}-${lossesN}${drawsN > 0 ? `-${drawsN}` : ""}` : "—");
            const entry = {
              sportCat: cfg.sportCat, league: cfg.label,
              rank: parseInt(r.rank || r.rk || "0", 10) || (bbRankings.length + 1),
              team, rating: Number(rating.toFixed(2)),
              record,
              pf: r.pf || r.ppg || r.pts_for || r.avg_for || "—",
              pa: r.pa || r.papg || r.pts_against || r.avg_against || "—"
            };
            ratingStore.betBetterSrs.set(key, entry);
            if (!ratingStore.betBetterSrs.has(fallbackKey)) ratingStore.betBetterSrs.set(fallbackKey, entry);
            bbRankings.push(entry);
          }
        }
      } catch (_) {}
    });

    const keptImportedBb = (state.betBetterProps || []).filter(p => p.importedBb);
    if (bbProps.length || keptImportedBb.length) {
      state.betBetterProps = dedupePropsList([...keptImportedBb, ...bbProps]).slice(0, 5000);
      if (evaluate) state.betBetterProps = buildEvaluatedProps(state.betBetterProps);
      const nonBbProps = (state.props || []).filter(p => p.sportsbook !== "BetBetter");
      state.props = dedupePropsList([...nonBbProps, ...state.betBetterProps]);
    }
    if (bbRankings.length) {
      const seenSrs = new Map();
      for (const r of bbRankings) seenSrs.set(`${r.sportCat}:${r.league}:${canonicalTeamKey(r.team)}`, r);
      state.betBetterRankings = Array.from(seenSrs.values());
    }
    if (bbPreds.length) {
      const seenPred = new Map();
      for (const p of bbPreds) {
        let rawA = p.away || p.away_team || p.visitor || "";
        let rawH = p.home || p.home_team || "";
        if ((!rawA || !rawH) && (p.game || p.matchup)) {
          const parts = String(p.game || p.matchup).split(/\s+(?:@|vs\.?)\s+/i);
          if (parts.length === 2) { rawA = parts[0].trim(); rawH = parts[1].trim(); }
        }
        const kA = canonicalTeamKey(rawA), kH = canonicalTeamKey(rawH);
        const pairKey = (kA && kH) ? [kA, kH].sort().join("|") : canonicalTeamKey(p.matchup || p.game || p.team || "");
        let key = `${p.sportCat}|${String(p.league || "").toUpperCase()}|${pairKey}`;
        if (!seenPred.has(key) && rawA && rawH) {
          for (const [prevKey, prevVal] of seenPred.entries()) {
            if (prevVal.sportCat !== p.sportCat || String(prevVal.league || "").toUpperCase() !== String(p.league || "").toUpperCase()) continue;
            const prevA = prevVal.away || prevVal.away_team || prevVal.visitor || "";
            const prevH = prevVal.home || prevVal.home_team || "";
            if (bbTeamIdMatch(prevA, rawA) && bbTeamIdMatch(prevH, rawH)) { key = prevKey; break; }
          }
        }
        const enriched = sanitizeCachedBetBetterPrediction(p) || p;
        if (!seenPred.has(key)) {
          seenPred.set(key, enriched);
        } else {
          const prev = seenPred.get(key);
          seenPred.set(key, {
            ...prev,
            ...enriched,
            startTimestamp: enriched.startTimestamp || prev.startTimestamp || null,
            away_score: enriched.away_score ?? prev.away_score,
            home_score: enriched.home_score ?? prev.home_score,
            win_prob: enriched.win_prob ?? prev.win_prob,
            pick: enriched.pick ?? prev.pick ?? enriched.selection ?? prev.selection,
            edge: enriched.edge ?? prev.edge ?? enriched.ev ?? prev.ev
          });
        }
      }
      state.betBetterPredictions = Array.from(seenPred.values());
    }

    const totalBbTargets = Math.max(1, targetLeagues.length * 2 + targetSports.length * (browserNoCors ? 1 : 2));
    const bbPct = Math.min(100, Math.round((okHits / totalBbTargets) * 100));
    const totalBbPropsCount = (state.betBetterProps || []).length;
    const activeBbPreds = (typeof root !== "undefined" && root.StatsUtils && typeof root.StatsUtils.betBetterPredictionsInScope === "function")
      ? root.StatsUtils.betBetterPredictionsInScope(state.betBetterPredictions || [], state, state.scores || []).length
      : (state.betBetterPredictions || []).length;
    setProviderSyncEntry("betbetter", okHits > 0
      ? { status: "ok", detail: `${bbPct}% (${state.betBetterRankings.length} SRS · ${totalBbPropsCount}P · ${activeBbPreds} pred)` }
      : (totalBbPropsCount > 0
        ? { status: "ok", detail: `Imported (${totalBbPropsCount}P · ESPN Fallback)` }
        : { status: "warn", detail: "0% (ESPN Fallback)" }));
    if (log && skippedBrowserFeeds.length) {
      logTerminal("WARN", `BetBetter skipped browser-blocked feeds (${skippedBrowserFeeds.join("; ")}); set a CORS Proxy URL for full data.`, "warn");
    }
    if (log) logTerminal(okHits > 0 ? "RES" : "WARN", `BetBetter sync: ${okHits} feeds, ${bbRankings.length} SRS teams, ${bbProps.length} props, ${bbPreds.length} predictions.`, okHits > 0 ? "ok" : "warn");
    renderProviderSyncBadge();
    return { okHits, srsCount: bbRankings.length, propsCount: bbProps.length, predsCount: bbPreds.length };
  }

  /* ───────────────────────────────────────────────────────────────
   * 6. FALLBACK DATASET (USED ONLY WHEN LIVE FEEDS RETURN 0 EVENTS)
   * ─────────────────────────────────────────────────────────────── */

  /* ───────────────────────────────────────────────────────────────
   * 7. EVALUATE PROPS & MARKETS (WITH TEAM OVER/UNDER RECS)
   * ─────────────────────────────────────────────────────────────── */
  /* ───────────────────────────────────────────────────────────────
   * 7B. PRIZEPICKS RELAY FETCHER & PROJECTIONS PARSER
   * ─────────────────────────────────────────────────────────────── */
  function getPeriodScaleFactor(period = "FULL") {
    if (period === "1Q") return 0.25;
    if (period === "1H") return 0.5;
    if (period === "F5") return 5 / 9;
    return 1.0;
  }

  function parsePrizePicksPrice(rawOdds, rawMultiplier, hasExplicitOdds) {
    if (hasExplicitOdds && rawOdds !== null && rawOdds !== undefined && rawOdds !== "") {
      const s = String(rawOdds).trim();
      if (!s) return null;
      if (/\b(EVEN|PK)\b/i.test(s)) return 100;
      const n = parseFloat(s.replace(/^\+/, ""));
      if (!Number.isFinite(n) || n === 0) return null;
      if (/^[+\-]/.test(s) || Math.abs(n) >= 100) return n;
      if (n > 1.01 && n < 25) return n >= 2 ? Math.round((n - 1) * 100) : Math.round(-100 / (n - 1));
      return null;
    }
    // A standard 1x payout multiplier is not a price; only use non-unit multipliers.
    const m = parseFloat(rawMultiplier);
    if (Number.isFinite(m) && m > 1.01 && m < 25) return m >= 2 ? Math.round((m - 1) * 100) : Math.round(-100 / (m - 1));
    return null;
  }

  function mapPrizePicksLeagueToSport(lg = "") {
    const s = String(lg || "").toLowerCase().trim();
    if (/nba|wnba|ncaab|wcbb|cbb|basketball/.test(s)) return "basketball";
    if (/nfl|ncaaf|cfb|football/.test(s)) return "football";
    if (/nhl|hockey/.test(s)) return "hockey";
    if (/mlb|baseball/.test(s)) return "baseball";
    if (/soccer|epl|mls|ucl|la ?liga|bundesliga|serie ?a|liga ?mx|ligue ?1/.test(s)) return "soccer";
    if (/tennis|atp|wta/.test(s)) return "tennis";
    if (/boxing/.test(s)) return "boxing";
    if (/ufc|mma/.test(s)) return "mma";
    if (/pga|golf|lpga/.test(s)) return "golf";
    if (/f1|nascar|racing/.test(s)) return "racing";
    if (/lol|cs2|csgo|val|esports|cod/.test(s)) return "esports";
    return "basketball";
  }

  async function parsePrizePicksProjectionsAsync(raw, period = "FULL", onProgress = null) {
    if (!raw?.data || !Array.isArray(raw.data)) return [];
    const scale = getPeriodScaleFactor(period);
    const incList = Array.isArray(raw.included) ? raw.included : [];
    if (onProgress) onProgress(12, `Indexing ${incList.length.toLocaleString()} PrizePicks entities...`);

    const formatPpTeam = (mktRaw, nameRaw) => {
      const mkt = (mktRaw && !/^(none|null)$/i.test(String(mktRaw).trim())) ? String(mktRaw).trim() : "";
      const nm = (nameRaw && !/^(none|null)$/i.test(String(nameRaw).trim())) ? String(nameRaw).trim() : "";
      if (!mkt && !nm) return "";
      if (!mkt) return nm;
      if (!nm) return mkt;
      if (mkt.toLowerCase() === nm.toLowerCase() || mkt.toLowerCase().includes(nm.toLowerCase())) return mkt;
      if (nm.toLowerCase().startsWith(mkt.toLowerCase() + " ")) return nm;
      return `${mkt} ${nm}`.trim();
    };
    const ppidToSport = (ppid = "") => {
      const p = String(ppid || "").toUpperCase();
      if (p.startsWith("NFL_")) return "football";
      if (p.startsWith("NBA_") || p.startsWith("WNBA_") || p.startsWith("NCAAB_")) return "basketball";
      if (p.startsWith("NHL_")) return "hockey";
      if (p.startsWith("MLB_")) return "baseball";
      if (p.startsWith("SCR_")) return "soccer";
      return "";
    };
    const playersById = new Map(), playerTeamIdByPlayerId = new Map(), leaguesById = new Map(), statTypesById = new Map(), durationsById = new Map(), teamsById = new Map(), teamsBySportAbbr = new Map(), teamsByAbbr = new Map();
    for (let i = 0; i < incList.length; i++) {
      const x = incList[i];
      if (!x) continue;
      if (x.type === "new_player") {
        playersById.set(x.id, x.attributes);
        const tid = x.relationships?.team_data?.data?.id;
        if (tid) playerTeamIdByPlayerId.set(x.id, String(tid));
      } else if (x.type === "league") leaguesById.set(x.id, x.attributes);
      else if (x.type === "stat_type") statTypesById.set(x.id, x.attributes);
      else if (x.type === "duration") durationsById.set(x.id, x.attributes);
      else if (x.type === "team" && x.attributes) {
        const full = formatPpTeam(x.attributes.market, x.attributes.name);
        if (full) {
          teamsById.set(String(x.id), full);
          const abbr = String(x.attributes.abbreviation || "").toUpperCase();
          if (abbr) {
            const sp = ppidToSport(x.attributes.ppid);
            if (sp) teamsBySportAbbr.set(`${sp}|${abbr}`, full);
            if (!teamsByAbbr.has(abbr)) teamsByAbbr.set(abbr, full);
          }
        }
      }
    }

    const total = raw.data.length;
    const results = [];
    const CHUNK = 3000;
    let sliceStart = performance.now();

    for (let i = 0; i < total; i++) {
      const item = raw.data[i];
      if (item && item.type === "projection") {
        const attr = item.attributes || {};
        const rel = item.relationships || {};
        const pAttr = rel.new_player?.data?.id ? (playersById.get(rel.new_player.data.id) || {}) : {};
        const lgAttr = rel.league?.data?.id ? (leaguesById.get(rel.league.data.id) || {}) : {};
        const stAttr = rel.stat_type?.data?.id ? (statTypesById.get(rel.stat_type.data.id) || {}) : {};
        const durAttr = rel.duration?.data?.id ? (durationsById.get(rel.duration.data.id) || {}) : {};

        const leagueRaw = String(lgAttr.name || pAttr.league || attr.league_ppid || "NBA");
        const statName = String(stAttr.name || attr.stat_display_name || attr.stat_type || "");
        const isAlreadyScoped = /1H|2H|1Q|2Q|3Q|4Q|1P|2P|3P|1ST|2ND|3RD|4TH|HALF|QUARTER|INNING|PERIOD|MAP/i.test(`${leagueRaw} ${durAttr.name || ""} ${statName}`);
        const effScale = (period !== "FULL" && !isAlreadyScoped) ? scale : 1.0;
        const hasLineVal = attr.line_score !== null && attr.line_score !== undefined && attr.line_score !== "";
        const lineScore = hasLineVal ? Number(attr.line_score) * effScale : NaN;
        if (Number.isFinite(lineScore)) {
          const sport = mapPrizePicksLeagueToSport(leagueRaw);
          const startIso = attr.start_time || "";
          const ts = startIso ? Date.parse(startIso) : 0;
          const playerId = rel.new_player?.data?.id ? String(rel.new_player.data.id) : "";
          const team = pAttr.team || "UNK";
          const teamUpper = String(team).toUpperCase();
          const teamDataId = playerId ? playerTeamIdByPlayerId.get(playerId) : "";
          const pTeamName = (pAttr.team_name && !/^(none|null)$/i.test(String(pAttr.team_name).trim())) ? String(pAttr.team_name).trim() : "";
          const teamFull = (teamDataId && teamsById.get(teamDataId))
            || teamsBySportAbbr.get(`${sport}|${teamUpper}`)
            || (pTeamName && pTeamName.toUpperCase() !== teamUpper ? pTeamName : "")
            || teamsByAbbr.get(teamUpper)
            || team;
          const opp = attr.description || "";
          const market = stAttr.name || attr.stat_display_name || attr.stat_type || "Points";
          const oddsType = attr.odds_type || "standard";
          const ppOdds = parsePrizePicksPrice(attr.odds, attr.payout_multiplier, attr.odds !== null && attr.odds !== undefined && attr.odds !== "");
          results.push({
            id: `pp:${item.id}`,
            gameId: attr.game_id ? `ppgame:${attr.game_id}` : `ppgame:${team}`,
            startTimestamp: Number.isFinite(ts) ? ts : 0,
            date: startIso,
            sport,
            league: leagueRaw.toUpperCase(),
            player: pAttr.display_name || pAttr.name || "Unknown Player",
            team,
            teamFull,
            matchup: opp ? `${teamFull} · ${opp}` : teamFull,
            position: pAttr.position || "",
            market,
            line: Number(lineScore.toFixed(3)),
            overOdds: ppOdds,
            underOdds: null,
            oddsSource: ppOdds !== null ? "feed" : "hardcoded",
            isPickEmFixedPayout: true,
            oddsType,
            allowedWagerTypes: attr.allowed_wager_types || (oddsType === "demon" || oddsType === "goblin" ? "over" : "under_or_over"),
            sportsbook: "PrizePicks",
            isLiveBook: ppOdds !== null
          });
        }
      }
      if (i > 0 && i % CHUNK === 0 && (performance.now() - sliceStart) > 14) {
        if (onProgress) onProgress(15 + Math.round((i / total) * 65), `Parsing projections (${i.toLocaleString()} / ${total.toLocaleString()})...`);
        await new Promise(r => setTimeout(r, 0));
        sliceStart = performance.now();
      }
    }
    return results;
  }

  async function fetchPrizePicksLiveViaProxy(timeoutMs = 8000) {
    if (!state.dataSettings?.enablePrizePicks) return [];
    const proxy = String(state.dataSettings?.corsProxyUrl || "").trim();
    if (!proxy) return [];
    const targetUrl = "https://api.prizepicks.com/projections?per_page=1000&single_stat=true";
    try {
      const json = await fetchJsonWithTimeout(targetUrl, timeoutMs);
      const parsed = await parsePrizePicksProjectionsAsync(json, "FULL");
      if (parsed.length) {
        logTerminal("PARSE", `PrizePicks Live (CORS Proxy): ${parsed.length} projections synced.`);
      }
      return parsed;
    } catch (err) {
      logTerminal("WARN", `PrizePicks Live Proxy skipped (${err?.message || err}).`, "warn");
      return [];
    }
  }

  /* ───────────────────────────────────────────────────────────────
   * 8. CLIENT-SIDE DATABASE CACHE (IndexedDB + localStorage)
   * ─────────────────────────────────────────────────────────────── */
  const IDB_NAME = "SportsAnalyticsDB";
  const IDB_STORE = "cacheStore";
  const IDB_PLAYER_GAME_LOG_STORE = "playerGameLogs";
  const IDB_SBR_SNAPSHOT_STORE = "sbr_snapshot_v1";
  const IDB_SBR_SNAPSHOT_KEY = "sbr_snapshot_v1";
  const IDB_KEY = "dashboard_state_v1";

  let _idbConn = null;
  let _idbWriteChain = Promise.resolve(true);
  let _idbSaveTimer = null;
  let _lastIdbWrittenRaw = "";

  function openCacheDb() {
    if (_idbConn) return Promise.resolve(_idbConn);
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB unavailable")); return; }
      // Version 6 creates every shared store no matter which module opens the DB
      // first and purges the pre-v2.0.10 cache payload (stale tennis finals and
      // calibration persisted under the old cache schema).
      const req = indexedDB.open(IDB_NAME, 7);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
        // Player game-log cache shared with ESPN stat hydration (6-hour TTL).
        if (!db.objectStoreNames.contains(IDB_PLAYER_GAME_LOG_STORE)) db.createObjectStore(IDB_PLAYER_GAME_LOG_STORE, { keyPath: "playerKey" });
        if (!db.objectStoreNames.contains("propClvSnapshots")) db.createObjectStore("propClvSnapshots", { keyPath: "canonicalKey" });
        // Last good SBR worker snapshot, stored apart from the main dashboard cache.
        if (!db.objectStoreNames.contains(IDB_SBR_SNAPSHOT_STORE)) db.createObjectStore(IDB_SBR_SNAPSHOT_STORE);
        try {
          if (req.transaction && db.objectStoreNames.contains(IDB_STORE)) req.transaction.objectStore(IDB_STORE).delete(IDB_KEY);
        } catch (_) {}
      };
      req.onblocked = () => {
        if (_idbConn) { try { _idbConn.close(); } catch (_) {} _idbConn = null; }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => { try { db.close(); } catch (_) {} _idbConn = null; };
        db.onclose = () => { _idbConn = null; };
        _idbConn = db;
        resolve(db);
      };
      req.onerror = () => reject(req.error || new Error("IndexedDB open failed"));
    });
  }
  function sanitizeForIdb(obj) {
    try { return JSON.parse(JSON.stringify(obj)); } catch (_) { return null; }
  }
  function idbWritePayload(payload) {
    _idbWriteChain = _idbWriteChain.then(async () => {
      try {
        const raw = JSON.stringify(payload);
        if (!raw) return false;
        if (raw === _lastIdbWrittenRaw) return true;
        state.lastIdbBytes = raw.length;
        const db = await openCacheDb();
        // Store the serialized string directly. Parsing back to an object and
        // structured-cloning it again can block the UI for ~0.6s on large caches.
        await new Promise((resolve, reject) => {
          const tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).put(raw, IDB_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error || new Error("IDB write error"));
          tx.onabort = () => reject(tx.error || new Error("IDB write aborted"));
        });
        _lastIdbWrittenRaw = raw;
        return true;
      } catch (err) {
        _idbConn = null;
        logTerminal("WARN", `IndexedDB write error: ${err?.message || err}`, "warn");
        return false;
      }
    });
    return _idbWriteChain;
  }
  async function idbReadPayload() {
    try {
      const db = await openCacheDb();
      const result = await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, "readonly");
        const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error("IDB read error"));
        tx.onabort = () => reject(tx.error || new Error("IDB read aborted"));
      });
      if (typeof result === "string") {
        try { return JSON.parse(result); } catch (_) { return null; }
      }
      return result || null;
    } catch (_) {
      _idbConn = null;
      return null;
    }
  }
  function idbClearPayload() {
    if (_idbSaveTimer) { clearTimeout(_idbSaveTimer); _idbSaveTimer = null; }
    _lastIdbWrittenRaw = "";
    _idbWriteChain = _idbWriteChain.then(async () => {
      try {
        const db = await openCacheDb();
        await new Promise((resolve) => {
          const tx = db.transaction(IDB_STORE, "readwrite");
          tx.objectStore(IDB_STORE).delete(IDB_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        });
      } catch (_) { _idbConn = null; }
      return true;
    });
    return _idbWriteChain;
  }
  function sbrSnapshotRowCount(snap) {
    if (!snap || typeof snap !== "object") return 0;
    const count = (v) => (Array.isArray(v) ? v.length : (v && typeof v === "object" ? Number(v.odds) + Number(v.props) + Number(v.models) || 0 : 0));
    const counts = snap.counts && typeof snap.counts === "object"
      ? (Number(snap.counts.odds) || 0) + (Number(snap.counts.props) || 0) + (Number(snap.counts.models) || 0)
      : 0;
    return Math.max(counts, count(snap.odds) + count(snap.props) + count(snap.models));
  }
  async function idbReadSbrSnapshot() {
    try {
      const db = await openCacheDb();
      const result = await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_SBR_SNAPSHOT_STORE, "readonly");
        const req = tx.objectStore(IDB_SBR_SNAPSHOT_STORE).get(IDB_SBR_SNAPSHOT_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error || new Error("IDB SBR read error"));
        tx.onabort = () => reject(tx.error || new Error("IDB SBR read aborted"));
      });
      if (typeof result === "string") { try { return JSON.parse(result); } catch (_) { return null; } }
      return result && typeof result === "object" ? result : null;
    } catch (_) { return null; }
  }
  async function idbWriteSbrSnapshot(snapshot, options = {}) {
    if (!snapshot || typeof snapshot !== "object") return { written: false, kept: false, snapshot: null };
    try {
      const incomingRows = sbrSnapshotRowCount(snapshot);
      const prev = await idbReadSbrSnapshot();
      // Never replace a non-empty cached snapshot with an empty worker failure.
      if (incomingRows === 0 && !options.force && sbrSnapshotRowCount(prev) > 0) {
        return { written: false, kept: true, snapshot: prev };
      }
      const record = { ...snapshot, fetchedAt: Number(snapshot.fetchedAt) || Date.now() };
      const db = await openCacheDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_SBR_SNAPSHOT_STORE, "readwrite");
        tx.objectStore(IDB_SBR_SNAPSHOT_STORE).put(record, IDB_SBR_SNAPSHOT_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error("IDB SBR write error"));
        tx.onabort = () => reject(tx.error || new Error("IDB SBR write aborted"));
      });
      return { written: true, kept: false, snapshot: record };
    } catch (err) {
      _idbConn = null;
      logTerminal("WARN", `SBR snapshot write skipped: ${err?.message || err}`, "warn");
      return { written: false, kept: false, snapshot: null };
    }
  }
  async function idbClearSbrSnapshot() {
    try {
      const db = await openCacheDb();
      await new Promise((resolve) => {
        const tx = db.transaction(IDB_SBR_SNAPSHOT_STORE, "readwrite");
        tx.objectStore(IDB_SBR_SNAPSHOT_STORE).delete(IDB_SBR_SNAPSHOT_KEY);
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      });
    } catch (_) { _idbConn = null; }
    return true;
  }
  function dedupeGamesList(list = []) {
    const entries = [];
    const byId = new Map();
    const byTeam = new Map();
    const freshTs = (g) => Math.max(Number(g?.oddsUpdatedAt) || 0, Number(g?.lastUpdated) || 0, Number(g?.updatedAt) || 0);
    const mergeGame = (prev, next) => {
      const prevTs = freshTs(prev), nextTs = freshTs(next);
      const newer = nextTs >= prevTs ? next : prev;
      const older = newer === next ? prev : next;
      const merged = { ...older, ...newer };
      // Fill fields the newer row lacks without overwriting fresh status, score,
      // or market values with older data.
      for (const k of Object.keys(older)) {
        const ov = older[k], nv = merged[k];
        if (nv === undefined || nv === null || nv === "" || (Array.isArray(nv) && nv.length === 0)) {
          if (ov !== undefined && ov !== null && ov !== "") merged[k] = ov;
        }
      }
      if ((!Array.isArray(newer.allOdds) || !newer.allOdds.length) && Array.isArray(older.allOdds) && older.allOdds.length) {
        merged.allOdds = older.allOdds;
      }
      return merged;
    };
    for (const g of list) {
      if (!g) continue;
      const dateTag = String(g.date || "").slice(0, 10);
      const teamKey = `m:${g.sport}|${canonicalTeamKey(g.away)}@${canonicalTeamKey(g.home)}|${dateTag}`;
      const idKey = g.id ? String(g.id) : "";
      let idx = idKey ? byId.get(idKey) : undefined;
      if (idx === undefined) {
        const ti = byTeam.get(teamKey);
        if (ti !== undefined) {
          const cand = entries[ti];
          if (!idKey || !cand?.id || String(cand.id) === idKey) idx = ti;
        }
      }
      if (idx === undefined) {
        idx = entries.length;
        entries.push(g);
      } else {
        entries[idx] = mergeGame(entries[idx], g);
      }
      const stored = entries[idx];
      if (stored?.id) byId.set(String(stored.id), idx);
      if (!byTeam.has(teamKey)) byTeam.set(teamKey, idx);
    }
    return entries;
  }
  function dedupePropsList(list = []) {
    const map = new Map();
    for (const p of list) {
      if (!p || isRejectedGameLineProp(p)) continue;
      const isBbProp = p.source === "BetBetter" || p.sportsbook === "BetBetter";
      const mktKey = isBbProp ? `${canonicalPlayerKey(p.market || p.selection || "")}|${String(p.lineDisplay ?? p.line ?? "")}|${String(p.bbSignal || p.side || "").toUpperCase()}` : normalizePlayerStatKey(p.market, p.sport);
      const key = `${p.gameId || p.matchup}|${canonicalPlayerKey(p.player)}|${mktKey}|${p.line}|${p.sportsbook || "ESPN BET"}`;
      if (!map.has(key)) map.set(key, p);
    }
    return Array.from(map.values());
  }
  function dedupeProvidersList(list = []) {
    const map = new Map();
    for (const p of list) { if (p && p.id && !map.has(String(p.id))) map.set(String(p.id), p); }
    return Array.from(map.values());
  }
  function dedupeFuturesList(list = []) {
    const map = new Map();
    for (const f of list) { if (f && !map.has(`${f.sport}|${f.marketName}`)) map.set(`${f.sport}|${f.marketName}`, f); }
    return Array.from(map.values());
  }

  function sanitizeCachedGame(g) {
    if (!g || typeof g !== "object" || !g.id || !g.sport) return null;
    const out = {
      ...g,
      homeScore: extractEspnScoreNumber(g.homeScore),
      awayScore: extractEspnScoreNumber(g.awayScore),
      startTimestamp: Number.isFinite(Number(g.startTimestamp)) ? Number(g.startTimestamp) : 0,
      homeMl: (g.hasRealMl === true && g.homeMl !== null && g.homeMl !== undefined && Number.isFinite(Number(g.homeMl)) && Number(g.homeMl) !== 0) ? Number(g.homeMl) : null,
      awayMl: (g.hasRealMl === true && g.awayMl !== null && g.awayMl !== undefined && Number.isFinite(Number(g.awayMl)) && Number(g.awayMl) !== 0) ? Number(g.awayMl) : null,
      homeSpread: (function() {
        const raw = g.homeSpread;
        if (raw === null || raw === undefined || raw === "" || !Number.isFinite(Number(raw))) return null;
        const n = Number(raw);
        // Treat a 0 spread as real only when there is actual odds data; otherwise
        // it is a stale/missing value that must not masquerade as PK.
        if (n === 0 && !(g.hasRealMl === true) && !(Array.isArray(g.allOdds) && g.allOdds.length > 0)) return null;
        return n;
      })(),
      overUnder: (g.overUnder !== null && g.overUnder !== undefined && Number.isFinite(Number(g.overUnder)) && Number(g.overUnder) > 0) ? Number(g.overUnder) : null
    };
    if (String(out.sport || "").toLowerCase() === "tennis") {
      // Preserve the originating WTA/ATP tour from ESPN metadata when present.
      if (/^(atp|wta)$/i.test(String(out.espnLeague || ""))) out.league = String(out.espnLeague).toUpperCase();
      // Purge invalid cached tennis finals (future, TBD placeholder, or 0-0).
      const looksConcluded = out.completed === true || /^(post|final|completed|closed)$/i.test(String(out.statusState || "").trim()) || /\b(FINAL|COMPLETED|FULL TIME|ENDED)\b/i.test(String(out.status || ""));
      const SU = root.StatsUtils || (typeof require === "function" ? require("./stats-utils.js") : null);
      if (looksConcluded && SU && typeof SU.isValidCompletedGame === "function" && !SU.isValidCompletedGame(out)) return null;
    }
    return out;
  }
  function normalizeBetBetterProp(p) {
    if (!p || typeof p !== "object") return p;
    const isBb = p.source === "BetBetter" || p.sportsbook === "BetBetter" || String(p.id || "").startsWith("bb_");
    if (!isBb) return p;
    let player = String(p.player || "").trim();
    let market = cleanBetBetterMarketLabel(p.market);
    let line = Number(p.line);
    let lineDisplay = (p.lineDisplay !== null && p.lineDisplay !== undefined && String(p.lineDisplay).trim() !== "") ? String(p.lineDisplay).trim() : "";
    let side = /^(OVER|UNDER)$/i.test(String(p.bbSignal || p.side || "")) ? String(p.bbSignal || p.side).toUpperCase() : null;
    const rawSelection = String(p.selection || "").trim();
    // Repair older caches that saved the raw one-line selection into player/market.
    if (rawSelection && (!player || !market)) {
      const parsed = parseBetBetterSelection(rawSelection, { ...p, player, market, line });
      if (!player) player = parsed.player;
      if (!market) market = cleanBetBetterMarketLabel(parsed.market);
      if (!Number.isFinite(line)) line = parsed.line;
      if (!lineDisplay) lineDisplay = parsed.lineDisplay || "";
      if (!side) side = parsed.side;
    }
    const rawPlayerMatch = player.match(/^(.+?)\s+(OVER|UNDER)\s+(Yes|No|\d+(?:\.\d+)?\+?)\s+(.+)$/i);
    if (rawPlayerMatch) {
      const embeddedMarket = cleanBetBetterMarketLabel(rawPlayerMatch[4]);
      if (!market || embeddedMarket.toLowerCase().includes(market.toLowerCase()) || market.toLowerCase().includes(embeddedMarket.toLowerCase())) market = embeddedMarket;
      player = rawPlayerMatch[1].trim();
      if (!side) side = rawPlayerMatch[2].toUpperCase();
      if (!lineDisplay || lineDisplay === "0.5") lineDisplay = rawPlayerMatch[3];
    }
    const binaryMarketText = /\b(anytime goalscorer|anytime goal scorer|first goalscorer|first goal scorer|to score(?: anytime)?|to record\b.*)\b/i;
    const isBinary = p.allowedWagerTypes === "over" || /^(yes|no)$/i.test(lineDisplay) || binaryMarketText.test(market || "") || binaryMarketText.test(rawSelection);
    if (!Number.isFinite(line) && isBinary) line = 0.5;
    if (isBinary) {
      if (!side) side = /^(no)$/i.test(lineDisplay) ? "UNDER" : "OVER";
      lineDisplay = side === "UNDER" ? "No" : "Yes";
    } else if (!lineDisplay && Number.isFinite(line)) {
      lineDisplay = String(line);
    }
    const selection = formatBetBetterSelectionLabel({ player, market, lineDisplay, side, isBinary, line });
    const rawVerdict = String(p.bbVerdictText || p.bbVerdict || "").trim();
    const isShortVerdict = Boolean(rawVerdict && rawVerdict.length <= 32 && !/[.!?]\s/.test(rawVerdict));
    const bbVerdict = isShortVerdict ? rawVerdict : null;
    const bbVerdictText = rawVerdict && !isShortVerdict ? rawVerdict : null;
    const hasBbProb = p.bbWinProbabilityPct !== null && p.bbWinProbabilityPct !== undefined && p.bbWinProbabilityPct !== "" && Number.isFinite(Number(p.bbWinProbabilityPct));
    const hasBbFair = p.bbFairOdds !== null && p.bbFairOdds !== undefined && p.bbFairOdds !== "" && Number.isFinite(Number(p.bbFairOdds));
    // Legacy cached locked picks had raw "OVER Yes" selections and no price/probability.
    const legacyRawSelection = /\bOVER\s+(Yes|No)\b/i.test(rawSelection);
    const locked = p.locked === true || String(p.locked || "").toLowerCase() === "true" || (legacyRawSelection && !hasBbProb && !hasBbFair);
    const rawPlayRec = String(p.playRec || "").trim();
    const isLegacyVerdictPlayRec = rawPlayRec.length > 32 || /^As of\s/i.test(rawPlayRec) || /Confidence:\s*[A-Z-]+\.?$/i.test(rawPlayRec);
    const playRec = rawPlayRec && !isLegacyVerdictPlayRec ? rawPlayRec : null;
    return {
      ...p,
      player,
      market: market || "Prop",
      line,
      lineDisplay: lineDisplay || null,
      selection,
      bbVerdict,
      bbVerdictText,
      playRec,
      bbSignal: side || p.bbSignal || null,
      allowedWagerTypes: isBinary && side === "OVER" ? "over" : (p.allowedWagerTypes || "under_or_over"),
      locked,
      source: p.source || "BetBetter",
      sportsbook: p.sportsbook || "BetBetter"
    };
  }
  function sanitizeCachedProp(p) {
    if (!p || typeof p !== "object") return null;
    if (isRejectedGameLineProp(p)) return null;
    const isBb = p.source === "BetBetter" || p.sportsbook === "BetBetter" || String(p.id || "").startsWith("bb_");
    if (isBb && !p.importedBb) {
      const rawSel = String(p.selection || "").trim();
      const player = String(p.player || "").trim();
      // Older caches parsed game-line picks (Spread, Total Goals, ...) as player
      // props with the selection text copied into player. Drop those rows.
      if (BETBETTER_GAME_LINE_RE.test(String(p.market || "").trim()) && (rawSel === player || !player || /^(over|under|yes|no)$/i.test(rawSel))) return null;
    }
    const normalized = normalizeBetBetterProp(p);
    if (isRejectedGameLineProp(normalized)) return null;
    if (!normalized.player || !normalized.market || !Number.isFinite(Number(normalized.line))) return null;
    return { ...normalized, line: Number(normalized.line) };
  }
  function sanitizeCachedBetBetterPrediction(p) {
    if (!p || typeof p !== "object") return null;
    let away = String(p.away || p.away_team || p.visitor || "").trim();
    let home = String(p.home || p.home_team || "").trim();
    const gameRaw = String(p.game || p.matchup || "").trim();
    if ((!away || !home) && gameRaw) {
      const parts = gameRaw.split(/\s+(?:@|vs\.?)\s+/i);
      if (parts.length === 2) { away = away || parts[0].trim(); home = home || parts[1].trim(); }
    }
    const game = gameRaw || (away && home ? `${away} @ ${home}` : "");
    if (!away && !home && !game) return null;
    const ts = parseBetBetterStartTime(p);
    const existingTs = Number(p.startTimestamp);
    return {
      ...p,
      away,
      home,
      game,
      matchup: p.matchup || game,
      startTimestamp: ts || (Number.isFinite(existingTs) && existingTs > 0 ? existingTs : null),
      dateIso: String(p.dateIso || p.gameTimeUtc || p.game_time_utc || "").trim() || null
    };
  }
  const DATA_SETTINGS_SUFFIX = "__data_settings";
  const SECRET_STORAGE_SUFFIX = "__secret_";
  const TOKEN_FIELDS = Object.freeze(["sbrProxyToken", "sportsdataverseToken"]);
  const SECRET_FILE_NAMES = Object.freeze({ sbrProxyToken: "sbr_token", sportsdataverseToken: "sportsdataverse_token" });
  // Token envelopes use AES-GCM-256 with a random per-install key. The key is a
  // non-extractable CryptoKey kept in IndexedDB. When IndexedDB is not
  // available, a random per-install key in localStorage is used. No fixed
  // passphrase exists in the app. Old v1 envelopes are locked, not decrypted.
  const SECRET_V2_FORMAT = "sports-dashboard-secret-v2";
  const SECRET_V2_VERSION = 2;
  const SECRET_V2_CIPHER = "AES-GCM-256";
  const SECRET_KEY_DB = "SportsAnalyticsSecretsDB";
  const SECRET_KEY_STORE = "secretKeys";
  const SECRET_KEY_ID = "browser_token_key_v2";
  const SECRET_LOCAL_KEY_STORAGE = "apexquant_browser_secret_key_v2";
  const _persistedSecretValues = { sbrProxyToken: undefined, sportsdataverseToken: undefined };
  const _secretLocked = { sbrProxyToken: false, sportsdataverseToken: false };
  const _secretLockReasons = { sbrProxyToken: "", sportsdataverseToken: "" };
  /** @type {Promise<any>} */
  let _secretWriteChain = Promise.resolve();
  let _secretWarned = false;
  let _secretsHydrated = false;
  function getDataSettingsKey() {
    return `${getCacheKey()}${DATA_SETTINGS_SUFFIX}`;
  }
  function getSecretStorageKey(field) {
    return `${getCacheKey()}${SECRET_STORAGE_SUFFIX}${SECRET_FILE_NAMES[field] || field}`;
  }
  function getSecretWebCrypto() {
    const c = root && root.crypto;
    return c && c.subtle && typeof c.getRandomValues === "function" ? c : null;
  }
  function secretTextBytes(text) {
    if (typeof root.TextEncoder === "function") return new root.TextEncoder().encode(String(text));
    if (root.Buffer) return new Uint8Array(root.Buffer.from(String(text), "utf8"));
    throw new Error("TextEncoder is unavailable.");
  }
  function secretTextFromBytes(bytes) {
    if (typeof root.TextDecoder === "function") return new root.TextDecoder().decode(bytes);
    if (root.Buffer) return root.Buffer.from(bytes).toString("utf8");
    throw new Error("TextDecoder is unavailable.");
  }
  function secretBytesToBase64(bytes) {
    let bin = "";
    for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
    if (typeof root.btoa === "function") return root.btoa(bin);
    if (root.Buffer) return root.Buffer.from(bytes).toString("base64");
    throw new Error("Base64 encoding is unavailable.");
  }
  function secretBase64ToBytes(text) {
    const raw = String(text || "");
    if (typeof root.atob === "function") {
      const bin = root.atob(raw);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
      return out;
    }
    if (root.Buffer) return new Uint8Array(root.Buffer.from(raw, "base64"));
    throw new Error("Base64 decoding is unavailable.");
  }
  let _secretKeyDbPromise = null;
  function openSecretKeyDb() {
    if (_secretKeyDbPromise) return _secretKeyDbPromise;
    _secretKeyDbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") { reject(new Error("IndexedDB unavailable")); return; }
      const req = indexedDB.open(SECRET_KEY_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SECRET_KEY_STORE)) db.createObjectStore(SECRET_KEY_STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error("Secret key database open failed"));
      req.onblocked = () => reject(new Error("Secret key database is blocked."));
    });
    _secretKeyDbPromise.catch(() => { _secretKeyDbPromise = null; });
    return _secretKeyDbPromise;
  }
  async function readIdbInstallKey(create) {
    const db = await openSecretKeyDb();
    const existing = await new Promise((resolve, reject) => {
      const tx = db.transaction(SECRET_KEY_STORE, "readonly");
      const req = tx.objectStore(SECRET_KEY_STORE).get(SECRET_KEY_ID);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error("Secret key read failed"));
      tx.onabort = () => reject(tx.error || new Error("Secret key read aborted"));
    });
    if (existing && existing.type === "secret" && existing.algorithm && existing.algorithm.name === "AES-GCM") return existing;
    if (!create) throw new Error("Browser token key is missing.");
    const wc = getSecretWebCrypto();
    if (!wc) throw new Error("Web Crypto is unavailable.");
    const key = await wc.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    await new Promise((resolve, reject) => {
      const tx = db.transaction(SECRET_KEY_STORE, "readwrite");
      tx.objectStore(SECRET_KEY_STORE).put(key, SECRET_KEY_ID);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error("Secret key write failed"));
      tx.onabort = () => reject(tx.error || new Error("Secret key write aborted"));
    });
    return key;
  }
  async function readLocalInstallKey(create) {
    const wc = getSecretWebCrypto();
    if (!wc) throw new Error("Web Crypto is unavailable.");
    const stored = readStorage(SECRET_LOCAL_KEY_STORAGE);
    let raw = null;
    if (stored) {
      try { raw = secretBase64ToBytes(stored); } catch (_) { raw = null; }
    }
    if (!raw || raw.length !== 32) {
      if (!create) throw new Error("Browser token key is missing.");
      raw = new Uint8Array(32);
      wc.getRandomValues(raw);
      if (!writeStorage(SECRET_LOCAL_KEY_STORAGE, secretBytesToBase64(raw))) throw new Error("Could not save the browser token key.");
    }
    return wc.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
  }
  const _secretKeyCreatePromises = {};
  function getOrCreateInstallKey(scheme) {
    if (_secretKeyCreatePromises[scheme]) return _secretKeyCreatePromises[scheme];
    const p = scheme === "indexeddb-key" ? readIdbInstallKey(true) : readLocalInstallKey(true);
    _secretKeyCreatePromises[scheme] = p.catch((err) => { delete _secretKeyCreatePromises[scheme]; throw err; });
    return _secretKeyCreatePromises[scheme];
  }
  async function getStoredInstallKey(scheme) {
    if (scheme === "indexeddb-key") return readIdbInstallKey(false);
    if (scheme === "local-key") return readLocalInstallKey(false);
    throw new Error("Unsupported encrypted secret key scheme.");
  }
  function secretAad(field) {
    return secretTextBytes(`${SECRET_V2_FORMAT}:${field}`);
  }
  async function encryptStoredSecret(plain, field) {
    const wc = getSecretWebCrypto();
    if (!wc) throw new Error("Web Crypto is unavailable.");
    let scheme = "indexeddb-key";
    let key;
    try {
      key = await getOrCreateInstallKey(scheme);
    } catch (_) {
      scheme = "local-key";
      key = await getOrCreateInstallKey(scheme);
    }
    const iv = new Uint8Array(12);
    wc.getRandomValues(iv);
    const ciphertext = await wc.subtle.encrypt({ name: "AES-GCM", iv, additionalData: secretAad(field) }, key, secretTextBytes(plain));
    return {
      format: SECRET_V2_FORMAT,
      version: SECRET_V2_VERSION,
      scheme,
      cipher: SECRET_V2_CIPHER,
      iv: secretBytesToBase64(iv),
      ciphertext: secretBytesToBase64(new Uint8Array(ciphertext))
    };
  }
  async function decryptStoredSecret(envelope, field) {
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) throw new Error("Encrypted secret must be a JSON object.");
    if (envelope.format !== SECRET_V2_FORMAT) throw new Error("Unsupported encrypted secret format.");
    if (Number(envelope.version) !== SECRET_V2_VERSION) throw new Error("Unsupported encrypted secret version.");
    if (envelope.cipher !== SECRET_V2_CIPHER) throw new Error("Unsupported encrypted secret cipher.");
    if (envelope.scheme !== "indexeddb-key" && envelope.scheme !== "local-key") throw new Error("Unsupported encrypted secret key scheme.");
    if (typeof envelope.iv !== "string" || typeof envelope.ciphertext !== "string") throw new Error("Encrypted secret is missing required fields.");
    const iv = secretBase64ToBytes(envelope.iv);
    const ciphertext = secretBase64ToBytes(envelope.ciphertext);
    if (iv.length !== 12) throw new Error("Encrypted secret IV has an invalid length.");
    if (ciphertext.length < 17) throw new Error("Encrypted secret ciphertext is invalid.");
    const wc = getSecretWebCrypto();
    if (!wc) throw new Error("Web Crypto is unavailable.");
    const key = await getStoredInstallKey(envelope.scheme);
    try {
      const plain = await wc.subtle.decrypt({ name: "AES-GCM", iv, additionalData: secretAad(field) }, key, ciphertext);
      return secretTextFromBytes(new Uint8Array(plain));
    } catch (_) {
      throw new Error("Could not decrypt stored secret: wrong key or corrupted data.");
    }
  }
  function setSecretLock(field, reason) {
    const code = String(reason || "");
    _secretLocked[field] = Boolean(code);
    _secretLockReasons[field] = code;
    const locks = state.secretLocks && typeof state.secretLocks === "object" && !Array.isArray(state.secretLocks) ? { ...state.secretLocks } : {};
    if (code) locks[field] = { locked: true, reason: code, at: Date.now() };
    else delete locks[field];
    state.secretLocks = locks;
  }
  function redactDataSettings(source) {
    const out = {};
    const src = source && typeof source === "object" ? source : {};
    for (const key of Object.keys(src)) {
      if (TOKEN_FIELDS.includes(key)) continue;
      out[key] = src[key];
    }
    return out;
  }
  function readStorage(key) { try { return localStorage.getItem(key); } catch (_) { return null; } }
  function writeStorage(key, value) { try { localStorage.setItem(key, value); return true; } catch (_) { return false; } }
  function removeStorage(key) { try { localStorage.removeItem(key); return true; } catch (_) { return false; } }
  function adoptLegacyTokens(source) {
    if (!source || typeof source !== "object") return false;
    let adopted = false;
    for (const field of TOKEN_FIELDS) {
      const value = String(source[field] || "").trim();
      if (!value) continue;
      if (readStorage(getSecretStorageKey(field))) continue;
      if (!String(state.dataSettings[field] || "").trim()) {
        state.dataSettings[field] = value;
        adopted = true;
      }
    }
    return adopted;
  }
  function stripTokenFields(settings) {
    if (!settings || typeof settings !== "object") return false;
    let removed = false;
    for (const field of TOKEN_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(settings, field)) {
        delete settings[field];
        removed = true;
      }
    }
    return removed;
  }
  function assignSafeSettings(target, source) {
    if (!target || typeof target !== "object" || !source || typeof source !== "object" || Array.isArray(source)) return false;
    let changed = false;
    for (const key of Object.keys(source)) {
      if (key === "__proto__" || key === "prototype" || key === "constructor") continue;
      target[key] = source[key];
      changed = true;
    }
    return changed;
  }
  // Data settings live in a dedicated key so non-secret settings survive Clear
  // Cache. Worker tokens are never stored there in plaintext: each token is
  // saved as its own AES-GCM-256 envelope under a random per-install key.
  function persistDataSettings() {
    return writeStorage(getDataSettingsKey(), JSON.stringify(redactDataSettings(state.dataSettings)));
  }
  async function persistSecureSecrets(options = {}) {
    const unlockTyped = Boolean(options && options.unlockTyped);
    let lockCleared = false;
    let failed = false;
    for (const field of TOKEN_FIELDS) {
      const plain = String((state.dataSettings && state.dataSettings[field]) || "").trim();
      // An explicit Save with a non-empty token replaces a stored token that is
      // locked or in the old format. A blank Save keeps the old ciphertext intact.
      // Keep the lock until the new encrypted envelope is actually written.
      const unlockAttempt = Boolean(unlockTyped && _secretLocked[field] && plain);
      if (_secretLocked[field] && !unlockAttempt) continue;
      if (state.dataSettings && typeof state.dataSettings[field] === "string") state.dataSettings[field] = plain;
      if (_persistedSecretValues[field] === plain) continue;
      if (_persistedSecretValues[field] === undefined && !plain && readStorage(getSecretStorageKey(field))) continue;
      if (!plain) {
        if (!removeStorage(getSecretStorageKey(field))) failed = true;
        else _persistedSecretValues[field] = "";
        continue;
      }
      if (!getSecretWebCrypto()) {
        failed = true;
        if (!_secretWarned) {
          _secretWarned = true;
          logTerminal("WARN", "Token encryption is unavailable; stored tokens are not saved.", "warn");
        }
        continue;
      }
      try {
        const envelope = await encryptStoredSecret(plain, field);
        if (!writeStorage(getSecretStorageKey(field), JSON.stringify(envelope))) throw new Error("browser storage write failed");
        _persistedSecretValues[field] = plain;
        if (_secretLocked[field] || _secretLockReasons[field]) { setSecretLock(field, ""); lockCleared = true; }
      } catch (err) {
        failed = true;
        logTerminal("WARN", `Could not save encrypted stored token: ${err?.message || err}`, "warn");
      }
    }
    persistDataSettings();
    if (lockCleared && typeof _host.syncDataSettingsForm === "function") {
      try { _host.syncDataSettingsForm(); } catch (_) {}
    }
    return !failed;
  }
  function queueSecretPersistence(options = {}) {
    _secretWriteChain = _secretWriteChain.then(() => persistSecureSecrets(options), () => persistSecureSecrets(options));
    return _secretWriteChain;
  }
  function scrubCachedTokenFields() {
    try {
      const raw = localStorage.getItem(getCacheKey());
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && parsed.dataSettings && typeof parsed.dataSettings === "object" && stripTokenFields(parsed.dataSettings)) {
        localStorage.setItem(getCacheKey(), JSON.stringify(parsed));
      }
    } catch (_) {}
  }
  async function hydrateSecureSecrets() {
    if (!_secretsHydrated) {
      for (const field of TOKEN_FIELDS) {
        const raw = readStorage(getSecretStorageKey(field));
        if (!raw) {
          setSecretLock(field, "");
          _persistedSecretValues[field] = undefined;
          continue;
        }
        const label = field === "sbrProxyToken" ? "SBR" : "Sportsdataverse";
        try {
          const parsed = JSON.parse(raw);
          if (!parsed || typeof parsed !== "object" || parsed.format !== SECRET_V2_FORMAT) {
            throw Object.assign(new Error("old token format"), { code: "OLD_SECRET_FORMAT" });
          }
          const plain = String(await decryptStoredSecret(parsed, field) || "").trim();
          state.dataSettings[field] = plain;
          _persistedSecretValues[field] = plain;
          setSecretLock(field, "");
        } catch (err) {
          const oldFormat = Boolean(err && err.code === "OLD_SECRET_FORMAT");
          setSecretLock(field, oldFormat ? "old-format" : "decrypt-failed");
          _persistedSecretValues[field] = String(state.dataSettings[field] || "").trim();
          logTerminal("WARN", oldFormat
            ? `Stored ${label} token uses the old format and is locked. Re-enter the token in Data Providers to replace it, or skip SBR sync.`
            : `Stored ${label} token could not be decrypted and is locked. Re-enter the token in Data Providers to replace it.`, "warn");
        }
      }
      _secretsHydrated = true;
    }
    await persistSecureSecrets();
    scrubCachedTokenFields();
    if (typeof _host.syncDataSettingsForm === "function") _host.syncDataSettingsForm();
    return true;
  }
  function hydrateDataSettingsFromStorage() {
    try {
      const raw = localStorage.getItem(getDataSettingsKey());
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return false;
      const legacy = {};
      for (const field of TOKEN_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(parsed, field)) legacy[field] = parsed[field];
      }
      stripTokenFields(parsed);
      adoptLegacyTokens(legacy);
      let changed = assignSafeSettings(state.dataSettings, parsed);
      if (Object.keys(legacy).length) { changed = true; persistDataSettings(); }
      // One-time move from the old burst defaults (8/12 concurrency, 6500 ms
      // timeout, 450 MC trials) to throttle-safe defaults for ESPN gamelogs.
      const concKey = "apexquant_max_concurrency_6_migrated";
      if (!localStorage.getItem(concKey)) {
        let migrated = false;
        const oldConc = Number(state.dataSettings.maxConcurrency);
        if (oldConc === 8 || oldConc === 12) { state.dataSettings.maxConcurrency = 6; migrated = true; }
        if (Number(state.dataSettings.requestTimeoutMs) === 6500) { state.dataSettings.requestTimeoutMs = 12000; migrated = true; }
        if (Number(state.dataSettings.mcTrials) === 450) { state.dataSettings.mcTrials = 2000; migrated = true; }
        if (migrated) { changed = true; persistDataSettings(); }
        localStorage.setItem(concKey, "1");
      }
      let migrationChanged = false;
      // One-time SBR auto-enable: old implicit-default false becomes true once.
      const sbrEnableKey = "sbr_auto_enable_v2012";
      if (!localStorage.getItem(sbrEnableKey)) {
        if (state.dataSettings.enableSbr !== true) { state.dataSettings.enableSbr = true; migrationChanged = true; }
        localStorage.setItem(sbrEnableKey, "1");
      }
      const allowedSbrUrl = (raw) => {
        const t = String(raw || "").trim();
        if (/^https:\/\/[^\s/]+/i.test(t)) return true;
        return /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(t);
      };
      const defaultSbrWorker = "https://sportsdata-render-worker.onrender.com";
      const defaultSbrProxy = "https://sportsdata-render-worker.onrender.com/sbr";
      const defaultSbrEndpoint = "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service";
      const savedProxy = String(state.dataSettings.sbrProxyUrl || "").trim();
      const nextProxy = (!savedProxy || /sportsdata-sharp-feed\.georginaluna503\.workers\.dev/i.test(savedProxy) || !allowedSbrUrl(savedProxy))
        ? defaultSbrProxy : savedProxy.replace(/\/+$/, "");
      if (nextProxy !== state.dataSettings.sbrProxyUrl) { state.dataSettings.sbrProxyUrl = nextProxy; migrationChanged = true; }
      const savedWorker = String(state.dataSettings.sbrWorkerUrl || "").trim();
      const nextWorker = savedWorker && allowedSbrUrl(savedWorker) ? savedWorker.replace(/\/+$/, "") : defaultSbrWorker;
      if (nextWorker !== state.dataSettings.sbrWorkerUrl) { state.dataSettings.sbrWorkerUrl = nextWorker; migrationChanged = true; }
      const savedEndpoint = String(state.dataSettings.sbrEndpoint || "").trim();
      const nextEndpoint = savedEndpoint && allowedSbrUrl(savedEndpoint) ? savedEndpoint.replace(/\/+$/, "") : defaultSbrEndpoint;
      if (nextEndpoint !== state.dataSettings.sbrEndpoint) { state.dataSettings.sbrEndpoint = nextEndpoint; migrationChanged = true; }
      if (migrationChanged || Object.keys(legacy).length) { changed = true; persistDataSettings(); }
      if (changed) _host.syncDataSettingsForm();
      return changed;
    } catch (_) { return false; }
  }
  function hydrateSettingsFromCache(parsed) {
    if (!parsed || typeof parsed !== "object") return;
    if (parsed.settings && typeof parsed.settings === "object") {
      assignSafeSettings(state.settings, parsed.settings);
      const numOrNull = (v) => (v === null || v === undefined || v === "" || typeof v === "boolean" || !Number.isFinite(Number(v))) ? null : Number(v);
      const rawBb = numOrNull(state.settings.bbWeight);
      state.settings.bbWeight = rawBb !== null ? clamp(rawBb, 0, 0.15) : 0.15;
      const rawKelly = numOrNull(state.settings.kellyMult);
      state.settings.kellyMult = rawKelly !== null ? clamp(rawKelly, 0, 1) : 0.25;
      const rawMinEdge = numOrNull(state.settings.minEdge);
      // Older builds persisted the old 2% Strong Edge default in local cache.
      // Keep the UI landing default on All Matchups (-100); backtest and
      // Forward Test keep their own frozen 2% floor.
      state.settings.minEdge = (rawMinEdge === null || rawMinEdge === 2) ? -100 : clamp(rawMinEdge, -100, 25);
    }
    if (parsed.dataSettings && typeof parsed.dataSettings === "object") {
      adoptLegacyTokens(parsed.dataSettings);
      stripTokenFields(parsed.dataSettings);
      const changed = assignSafeSettings(state.dataSettings, parsed.dataSettings);
      if (changed) _host.syncDataSettingsForm();
    }
  }
  let _pendingIdbPayload = null, _pendingLsPayload = null;
  function flushPendingIdbWrite() {
    if (_idbSaveTimer) { clearTimeout(_idbSaveTimer); _idbSaveTimer = null; }
    _pendingLsPayload = null;
    if (_pendingIdbPayload) {
      const payload = _pendingIdbPayload;
      _pendingIdbPayload = null;
      return idbWritePayload(payload);
    }
    return Promise.resolve(false);
  }
  // Awaitable cache flush used by finalize so finalize.idbWrite measures the real write.
  function flushDataCache() {
    const p = flushPendingIdbWrite();
    return Promise.resolve(p).then((ok) => { if (ok) updateCacheUi(); return ok; });
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", () => {
      flushPendingIdbWrite();
      try { flushClvArchive(); } catch (_) {}
      try {
        if (_host.oddsArchive && typeof _host.oddsArchive.flushArchive === "function") _host.oddsArchive.flushArchive();
      } catch (_) {}
    });
  }

  function steamHistoryForCache(maxGames, maxHistory) {
    const src = state.marketSteamHistory && typeof state.marketSteamHistory === "object" ? state.marketSteamHistory : {};
    const entries = Object.entries(src).filter(([, v]) => v && typeof v === "object")
      .sort((a, b) => Number(b[1].capturedAt || b[1].closeTs || 0) - Number(a[1].capturedAt || a[1].closeTs || 0))
      .slice(0, maxGames);
    const out = {};
    for (const [id, v] of entries) {
      const copy = { ...v };
      if (Array.isArray(v.history)) copy.history = v.history.slice(-maxHistory);
      out[id] = copy;
    }
    return out;
  }

  function compactLeagueStatsForCache(src) {
    const out = {};
    for (const [key, val] of Object.entries(src && typeof src === "object" ? src : {})) {
      if (!val || typeof val !== "object") continue;
      const categories = (Array.isArray(val.categories) ? val.categories : []).slice(0, 8).map(cat => {
        const slim = { name: cat?.name || cat?.displayName || "" };
        if (Array.isArray(cat?.leaders)) {
          slim.leaders = cat.leaders.slice(0, 8).map(ld => {
            const row = { value: ld?.value };
            const team = ld?.team?.abbreviation || ld?.team?.displayName || ld?.team?.shortDisplayName || (typeof ld?.team === "string" ? ld.team : "");
            const athlete = ld?.athlete?.displayName || ld?.athlete?.shortDisplayName || (typeof ld?.athlete === "string" ? ld.athlete : "");
            if (team) row.team = team;
            if (athlete) row.athlete = athlete;
            return row;
          });
        }
        return slim;
      });
      out[key] = { updatedAt: val.updatedAt, categories };
    }
    return out;
  }

  const CACHE_KEYED_STATS = new Set(["points", "rebounds", "assists", "blocks", "steals", "goals", "rushing_yards", "receiving_yards", "min"]);
  function compactPlayerStatsForCache(entries, limit = 450) {
    const out = [];
    for (const kv of entries || []) {
      if (!Array.isArray(kv) || !kv[0] || !kv[1]) continue;
      const src = kv[1];
      const stats = {};
      for (const [statKey, stat] of Object.entries(src.stats || {})) {
        if (!stat || typeof stat !== "object") continue;
        const slim = {};
        for (const field of ["avg", "sd", "count", "curSeasonAvg", "lastSeasonAvg", "rSpecific", "source"]) {
          if (stat[field] !== undefined) slim[field] = stat[field];
        }
        if (Array.isArray(stat.recentVals)) slim.recentVals = stat.recentVals.slice(-8);
        if (CACHE_KEYED_STATS.has(statKey) && stat.keyedVals && typeof stat.keyedVals === "object") {
          const kv = {}; let kn = 0;
          for (const [ek, ev] of Object.entries(stat.keyedVals)) { if (Number.isFinite(Number(ev))) { kv[ek] = Number(ev); if (++kn >= 12) break; } }
          if (kn) slim.keyedVals = kv;
        }
        if (Object.keys(slim).length) stats[statKey] = slim;
      }
      out.push([kv[0], {
        player: src.player, team: src.team, sport: src.sport, league: src.league,
        espnAthleteId: src.espnAthleteId, espnResolved: Boolean(src.espnResolved),
        gamesPlayed: src.gamesPlayed, stats, lastSeen: src.lastSeen
      }]);
      if (out.length >= limit) break;
    }
    return out;
  }

  // Redundant raw payload blobs are never needed after evaluation. Cached rows
  // keep only compact normalized fields used for render and re-evaluation.
  const CACHE_PROP_DROP_KEYS = new Set([
    "equation", "dist", "exactPmf", "posteriorCi", "contextMeta", "raw", "rawProp", "rawEvent",
    "rawResponse", "payload", "event", "eventJson", "marketData", "bookOdds", "rawBooks",
    "sourceItem", "original", "ladderRows", "altLines", "propQuotes", "quoteSnapshot", "debug",
    "extras", "bookPrices", "allBooks", "distribution", "posterior", "mcmc", "samples", "quotes"
  ]);
  function compactPropsForCache(list, limit = 3000) {
    const rows = (Array.isArray(list) ? list : []).filter(p => p && typeof p === "object").slice();
    rows.sort((a, b) => {
      const ta = Number(a.startTimestamp) || Number.MAX_SAFE_INTEGER;
      const tb = Number(b.startTimestamp) || Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return (Number(b.evPct) || -999) - (Number(a.evPct) || -999);
    });
    return rows.slice(0, limit).map(p => {
      const copy = { ...p };
      for (const k of Object.keys(copy)) {
        if (CACHE_PROP_DROP_KEYS.has(k)) { delete copy[k]; continue; }
        if (k === "recentVals" && Array.isArray(copy[k])) { copy[k] = copy[k].slice(-8); continue; }
        const v = copy[k];
        if (v && typeof v === "object") {
          let sz = 0; try { sz = JSON.stringify(v).length; } catch (_) { sz = 9999; }
          if (sz > 240) delete copy[k];
          else if (Array.isArray(v) && v.length > 16) copy[k] = v.slice(0, 16);
        }
      }
      return copy;
    });
  }

  function compactSnapshotsForCache(src, maxEntries = 60) {
    const entries = Object.entries(src && typeof src === "object" ? src : {})
      .filter(([, v]) => v && typeof v === "object")
      .sort((a, b) => Number(b[1].capturedAt || b[1].closeTs || b[1].updatedAt || 0) - Number(a[1].capturedAt || a[1].closeTs || a[1].updatedAt || 0))
      .slice(0, maxEntries);
    const out = {};
    for (const [id, v] of entries) {
      const copy = { ...v };
      if (Array.isArray(v.history)) copy.history = v.history.slice(-20);
      out[id] = copy;
    }
    return out;
  }

  const DURABLE_LEDGER_KEY = "sports-dashboard-ledger-v1";
  function loadDurableLedger() {
    try {
      const raw = localStorage.getItem(DURABLE_LEDGER_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : null;
    } catch (_) { return null; }
  }

  function saveDataCache() {
    let durableLedgerSaved = false;
    // Persist non-secret settings now and queue encrypted token writes. Tokens
    // never enter the plain score cache payloads below.
    persistDataSettings();
    void queueSecretPersistence();
    try {
      // Keep a separate durable ledger mirror before cache writes.
      try {
        localStorage.setItem(DURABLE_LEDGER_KEY,
          JSON.stringify(Array.isArray(state.betLedger) ? state.betLedger : []));
        durableLedgerSaved = true;
      } catch (_) {}
      state.scores = dedupeGamesList(state.scores);
      state.props = dedupePropsList(state.props);
      state.providers = dedupeProvidersList(state.providers);
      state.futures = dedupeFuturesList(state.futures);
      state.betBetterProps = dedupePropsList((state.betBetterProps || []).map(sanitizeCachedProp).filter(Boolean));
      state.betBetterPredictions = (state.betBetterPredictions || []).map(sanitizeCachedBetBetterPrediction).filter(Boolean);
      if (state.betBetterProps.length) {
        state.props = dedupePropsList([...(state.props || []).filter(p => p.sportsbook !== "BetBetter" && p.source !== "BetBetter"), ...state.betBetterProps]);
      }
      const compactProps = compactPropsForCache(state.props, 3000);
      const compactBbProps = compactPropsForCache(state.betBetterProps, 500);
      { const prevPipe = state.propsPipeline && typeof state.propsPipeline === "object" ? state.propsPipeline : {};
        state.propsPipeline = { fetched: Number.isFinite(Number(prevPipe.fetched)) ? Number(prevPipe.fetched) : (state.props.length + (state.betBetterProps || []).length), active: state.props.length + (state.betBetterProps || []).length, rawCoreV2: Number.isFinite(Number(prevPipe.rawCoreV2)) ? Number(prevPipe.rawCoreV2) : null, cached: compactProps.length, cap: 3000 }; }
      const compactPlayers = compactPlayerStatsForCache(ratingStore.playerStats.entries(), 600);
      const compactLeagueStats = compactLeagueStatsForCache(state.leagueStats);
      const slimStandings = (state.standings || []).map(r => ({ sport: r.sport, league: r.league, team: r.team, teamFull: r.teamFull, wins: r.wins, losses: r.losses, ties: r.ties, winPct: r.winPct, homeWinPct: r.homeWinPct, awayWinPct: r.awayWinPct, lastTenWinPct: r.lastTenWinPct, streakNum: r.streakNum, pf: r.pf, pa: r.pa }));
      const slowKeys = Object.keys(state.slowFeedCache && typeof state.slowFeedCache === "object" ? state.slowFeedCache : {}).slice(0, 120);
      const slimSlowFeed = {}; for (const k of slowKeys) slimSlowFeed[k] = state.slowFeedCache[k];
      const idbPayload = {
        savedAt: Date.now(), dataSource: state.dataSource,
        propsEvalVersion: state.propsEvalVersion || "props-eval-v4",
        propsPipeline: state.propsPipeline || null,
        scores: state.scores.slice(-800), props: compactProps,
        betBetterProps: compactBbProps,
        betLedger: (state.betLedger || []).slice(),
        providers: (state.providers || []).slice(), futures: (state.futures || []).slice(),
        golfTournaments: (state.golfTournaments || []).slice(0, 12),
        standings: slimStandings,
        news: (state.news || []).slice(0, 80),
        slowFeedCache: slimSlowFeed,
        betBetterRankings: (state.betBetterRankings || []).slice(0, 500),
        betBetterPredictions: (state.betBetterPredictions || []).slice(0, 500),
        playerStats: compactPlayers,
        injuries: Array.from(ratingStore.injuries.entries()).slice(0, 600),
        lineups: Array.from(ratingStore.lineups.entries()).slice(0, 600),
        teamEfficiency: Array.from((ratingStore.teamEfficiency || new Map()).entries()).slice(0, 400),
        teamHistory: state.teamHistory || {},
        leagueStats: compactLeagueStats,
        calibration: {
          probCal: ratingStore.calibration?.probCal || null,
          bySport: ratingStore.calibration?.bySport || {},
          sigmaBySport: ratingStore.calibration?.sigmaBySport || {}
        },
        dcParams: Object.fromEntries(
          Object.entries(ratingStore.dcParams || {}).map(([sp, dc]) => [sp, {
            mu0: dc.mu0,
            homeAdv: dc.homeAdv,
            rho: dc.rho,
            atkMap: Array.from(dc.atkMap?.entries?.() || []),
            defMap: Array.from(dc.defMap?.entries?.() || [])
          }])
        ),
        pregameSnapshots: compactSnapshotsForCache(state.pregameSnapshots, 120),
        marketSteamHistory: steamHistoryForCache(400, 30),
        backtestResults: state.backtestResults,
        intelShadowResult: state.intelShadowResult || null,
        settings: state.settings,
        dataSettings: redactDataSettings(state.dataSettings)
      };
      // Keep the whole IndexedDB cache under 10 MB even after Props ready.
      const MAX_IDB_CACHE_BYTES = 9500000;
      let cacheBytes = 0;
      try { cacheBytes = JSON.stringify(idbPayload).length; } catch (_) { cacheBytes = 0; }
      if (cacheBytes > MAX_IDB_CACHE_BYTES && idbPayload.props.length) {
        for (let pass = 0; pass < 6 && cacheBytes > MAX_IDB_CACHE_BYTES && idbPayload.props.length > 1; pass++) {
          const ratio = Math.max(0.35, (MAX_IDB_CACHE_BYTES / cacheBytes) * 0.92);
          const keep = Math.max(1, Math.floor(idbPayload.props.length * ratio));
          if (keep >= idbPayload.props.length) break;
          idbPayload.props = idbPayload.props.slice(0, keep);
          try { cacheBytes = JSON.stringify(idbPayload).length; } catch (_) { break; }
        }
        idbPayload.propsPipeline = { ...idbPayload.propsPipeline, cached: idbPayload.props.length, cap: idbPayload.props.length < compactProps.length ? idbPayload.props.length : idbPayload.propsPipeline.cap };
      }
      if (cacheBytes > MAX_IDB_CACHE_BYTES) {
        idbPayload.pregameSnapshots = {}; idbPayload.marketSteamHistory = {}; idbPayload.teamHistory = {}; idbPayload.slowFeedCache = {};
        try { cacheBytes = JSON.stringify(idbPayload).length; } catch (_) {}
      }
      if (cacheBytes > MAX_IDB_CACHE_BYTES) {
        idbPayload.playerStats = idbPayload.playerStats.slice(0, 250); idbPayload.betLedger = idbPayload.betLedger.slice(-100);
        try { cacheBytes = JSON.stringify(idbPayload).length; } catch (_) {}
      }
      try { state.lastIdbBytes = Math.max(0, cacheBytes); } catch (_) {}
      const lsPayload = {
        ...idbPayload,
        scores: state.scores.slice(-200),
        props: idbPayload.props.slice(0, 140),
        betBetterProps: compactBbProps.slice(0, 80),
        betLedger: (state.betLedger || []).slice(-200),
        playerStats: compactPlayers.slice(0, 120),
        leagueStats: {},
        pregameSnapshots: compactSnapshotsForCache(idbPayload.pregameSnapshots, 60),
        marketSteamHistory: steamHistoryForCache(100, 10)
      };
      _pendingIdbPayload = idbPayload; _pendingLsPayload = lsPayload;
      if (_idbSaveTimer) clearTimeout(_idbSaveTimer);
      _idbSaveTimer = setTimeout(() => {
        if (_pendingLsPayload) { const ls = _pendingLsPayload; _pendingLsPayload = null; try { localStorage.setItem(getCacheKey(), JSON.stringify(ls)); } catch (_) {} }
        flushPendingIdbWrite().then(ok => {
          if (ok) {
            updateCacheUi();
            logTerminal("CACHE", `IndexedDB synced (${idbPayload.scores.length}G, ${idbPayload.props.length}P cached cap ${idbPayload.propsPipeline?.cap || 3000} of ${idbPayload.propsPipeline?.active ?? idbPayload.props.length} active / ${idbPayload.propsPipeline?.fetched ?? idbPayload.props.length} fetched, ${idbPayload.betBetterProps.length}BB, ${idbPayload.playerStats.length} players).`);
          }
        });
      }, 450);
      return durableLedgerSaved;
    } catch (e) {
      logTerminal("WARN", `Cache write skipped: ${e.message}`, "warn");
      return false;
    }
  }

  function loadDataCache() {
    try {
      hydrateDataSettingsFromStorage();
      const durableLedger = loadDurableLedger();
      if (Array.isArray(durableLedger)) {
        state.betLedger = durableLedger;
      }
      const raw = localStorage.getItem(getCacheKey());
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return false;
      // Hydrate settings even when no games are cached, then let the dedicated
      // settings key win over older cache data.
      const hadCacheTokens = Boolean(parsed.dataSettings && typeof parsed.dataSettings === "object" && (Object.prototype.hasOwnProperty.call(parsed.dataSettings, "sbrProxyToken") || Object.prototype.hasOwnProperty.call(parsed.dataSettings, "sportsdataverseToken")));
      hydrateSettingsFromCache(parsed);
      hydrateDataSettingsFromStorage();
      persistDataSettings();
      if (hadCacheTokens) scrubCachedTokenFields();
      if (Array.isArray(parsed.scores)) {
        state.scores = dedupeGamesList(parsed.scores.map(sanitizeCachedGame).filter(Boolean));
      }
      state.lastUpdated = parsed.savedAt || Date.now();
      state.cachedPropsEvalVersion = parsed.propsEvalVersion || null;
      state.dataSource = (parsed.dataSource || "Cached").replace(/\s*\(Cached\)$/, "") + " (Cached)";
      if (Array.isArray(parsed.playerStats)) { ratingStore.playerStats.clear(); for (const kv of parsed.playerStats) if (Array.isArray(kv) && kv[0] && kv[1]) ratingStore.playerStats.set(kv[0], kv[1]); rebuildSpforgeAgg(); }
      if (Array.isArray(parsed.injuries)) { ratingStore.injuries.clear(); for (const kv of parsed.injuries) if (Array.isArray(kv) && kv[0] && kv[1]) ratingStore.injuries.set(kv[0], kv[1]); rebuildTeamInjuriesFromStore(); }
      if (Array.isArray(parsed.lineups)) { ratingStore.lineups.clear(); for (const kv of parsed.lineups) if (Array.isArray(kv) && kv[0] && kv[1]) ratingStore.lineups.set(kv[0], kv[1]); }
      if (Array.isArray(parsed.teamEfficiency)) { if (!ratingStore.teamEfficiency) ratingStore.teamEfficiency = new Map(); ratingStore.teamEfficiency.clear(); for (const kv of parsed.teamEfficiency) if (Array.isArray(kv) && kv[0] && kv[1]) ratingStore.teamEfficiency.set(kv[0], kv[1]); }
      if (parsed.pregameSnapshots && typeof parsed.pregameSnapshots === "object") state.pregameSnapshots = parsed.pregameSnapshots;
      if (parsed.marketSteamHistory && typeof parsed.marketSteamHistory === "object") state.marketSteamHistory = parsed.marketSteamHistory;
      if (!Array.isArray(durableLedger) && Array.isArray(parsed.betLedger))
        state.betLedger = parsed.betLedger;
      if (parsed.backtestResults) state.backtestResults = parsed.backtestResults;
      if (parsed.intelShadowResult && typeof parsed.intelShadowResult === "object") state.intelShadowResult = parsed.intelShadowResult;
      if (Array.isArray(parsed.props)) state.props = dedupePropsList(parsed.props.map(sanitizeCachedProp).filter(Boolean));
      if (Array.isArray(parsed.betBetterProps)) state.betBetterProps = dedupePropsList(parsed.betBetterProps.map(sanitizeCachedProp).filter(Boolean));
      if (parsed.propsPipeline && typeof parsed.propsPipeline === "object") {
        state.propsPipeline = { ...parsed.propsPipeline, cached: Number.isFinite(Number(parsed.propsPipeline.cached)) ? Number(parsed.propsPipeline.cached) : (Array.isArray(parsed.props) ? parsed.props.length : 0), active: Number.isFinite(Number(parsed.propsPipeline.active)) ? Number(parsed.propsPipeline.active) : state.props.length };
      } else if (Array.isArray(parsed.props)) {
        state.propsPipeline = { fetched: Number.isFinite(Number(parsed.propsPipeline?.fetched)) ? Number(parsed.propsPipeline.fetched) : state.props.length, active: state.props.length, cached: parsed.props.length, cap: 3000 };
      }
      if (state.betBetterProps.length) state.props = dedupePropsList([...(state.props || []).filter(p => p.sportsbook !== "BetBetter"), ...state.betBetterProps]);
      if (Array.isArray(parsed.providers)) state.providers = parsed.providers;
      if (Array.isArray(parsed.futures)) state.futures = parsed.futures;
      if (Array.isArray(parsed.golfTournaments)) state.golfTournaments = parsed.golfTournaments;
      if (Array.isArray(parsed.standings)) state.standings = parsed.standings;
      if (Array.isArray(parsed.news)) state.news = parsed.news;
      if (parsed.slowFeedCache && typeof parsed.slowFeedCache === "object") state.slowFeedCache = parsed.slowFeedCache;
      if (Array.isArray(parsed.betBetterRankings)) {
        state.betBetterRankings = parsed.betBetterRankings;
        for (const r of state.betBetterRankings) {
          if (r?.sportCat && r?.team && Number.isFinite(r.rating)) {
            ratingStore.betBetterSrs.set(`${r.sportCat}:${String(r.league || "").toUpperCase()}:${canonicalTeamKey(r.team)}`, r);
            if (!ratingStore.betBetterSrs.has(`${r.sportCat}:${canonicalTeamKey(r.team)}`)) ratingStore.betBetterSrs.set(`${r.sportCat}:${canonicalTeamKey(r.team)}`, r);
          }
        }
      }
      if (Array.isArray(parsed.betBetterPredictions)) state.betBetterPredictions = parsed.betBetterPredictions.map(sanitizeCachedBetBetterPrediction).filter(Boolean);
      if (parsed.teamHistory && typeof parsed.teamHistory === "object") state.teamHistory = parsed.teamHistory;
      if (parsed.leagueStats && typeof parsed.leagueStats === "object") state.leagueStats = parsed.leagueStats;
      if (parsed.calibration && typeof parsed.calibration === "object") {
        if (parsed.calibration.probCal) ratingStore.calibration.probCal = parsed.calibration.probCal;
        if (parsed.calibration.bySport) ratingStore.calibration.bySport = parsed.calibration.bySport;
        if (parsed.calibration.sigmaBySport) ratingStore.calibration.sigmaBySport = parsed.calibration.sigmaBySport;
      }
      if (parsed.dcParams && typeof parsed.dcParams === "object") {
        ratingStore.dcParams = {};
        for (const [sp, dc] of Object.entries(parsed.dcParams)) {
          if (!dc) continue;
          ratingStore.dcParams[sp] = {
            mu0: dc.mu0,
            homeAdv: dc.homeAdv,
            rho: dc.rho,
            atkMap: new Map(Array.isArray(dc.atkMap) ? dc.atkMap : []),
            defMap: new Map(Array.isArray(dc.defMap) ? dc.defMap : [])
          };
        }
      }
      const hasAny = Boolean(
        (state.scores?.length) || (state.props?.length) || (state.betBetterProps?.length) ||
        (state.providers?.length) || (state.futures?.length) || (state.standings?.length) ||
        (state.news?.length) || (state.golfTournaments?.length) ||
        (state.betBetterRankings?.length) || (state.betBetterPredictions?.length) || (state.betLedger?.length) ||
        ratingStore.playerStats.size || ratingStore.injuries.size || ratingStore.lineups.size ||
        (ratingStore.teamEfficiency?.size || 0) || Object.keys(state.leagueStats || {}).length || Object.keys(state.teamHistory || {}).length ||
        Object.keys(state.marketSteamHistory || {}).length
      );
      if (!hasAny) return false;
      logTerminal("WARN", `IndexedDB unavailable; hydrated truncated localStorage fallback (${state.scores.length}G, ${state.props.length}P).`, "warn");
      return true;
    } catch (_) { return false; }
  }

  async function clearDataCache() {
    if (_idbSaveTimer) { clearTimeout(_idbSaveTimer); _idbSaveTimer = null; }
    _pendingIdbPayload = null; _pendingLsPayload = null;
    try { localStorage.removeItem(getCacheKey()); } catch (_) {}
    await idbClearPayload();
    if (typeof getQE().resetEngine === "function") {
      getQE().resetEngine();
    } else {
      ratingStore.elo.clear(); ratingStore.glicko2.clear(); ratingStore.teamStats.clear();
      ratingStore.propTeamSignals.clear(); ratingStore.spforgeAgg.clear();
      ratingStore.betBetterSrs.clear(); ratingStore.dcParams = {};
      ratingStore.lgbSamples = []; ratingStore.lgbTrees = null; ratingStore.xgbTrees = null;
      ratingStore.playerStats.clear(); ratingStore.processedGames.clear();
      ratingStore.injuries.clear(); ratingStore.lineups.clear(); ratingStore.teamInjuries.clear(); ratingStore.teamEfficiency?.clear?.(); ratingStore.espnPredictor?.clear?.();
    }
    if (getEHO().espnRefCache && typeof getEHO().espnRefCache.clear === "function") {
      getEHO().espnRefCache.clear();
    }
    // Feed-cache clearing must not delete user audit history.
    const retainedLedger = Array.isArray(state.betLedger) ? state.betLedger : [];
    state.scores = []; state.props = []; state.betBetterProps = [];
    state.betLedger = retainedLedger;
    state.providers = []; state.futures = [];
    state.betBetterRankings = []; state.betBetterPredictions = []; state.standings = []; state.golfTournaments = []; state.news = []; state.slowFeedCache = {}; state.teamHistory = {}; state.leagueStats = {}; state.backtestResults = null; state.pregameSnapshots = {};     state.marketSteamHistory = {}; state.lastIdbBytes = 0; state.liveLastUpdated = 0;
    _host.resetUiState();
    hydrateDataSettingsFromStorage();
    persistDataSettings();
    logTerminal("CACHE", "Client-side cache cleared. Fetching live ESPN data...", "warn");
    _host.initDashboardData(true);
  }

  function updateCacheUi() {
    try {
      const raw = localStorage.getItem(getCacheKey()) || "", bytes = Math.max(raw.length, state.lastIdbBytes || 0), kb = (bytes / 1024).toFixed(1);
      const ageMin = state.lastUpdated ? Math.max(0, Math.round((Date.now() - state.lastUpdated) / 60000)) : 0;
      document.getElementById("cacheStatusText").textContent = `IndexedDB: ${kb} KB · ${ageMin}m ago`;
      document.getElementById("cacheSizeBadge").textContent = bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${kb} KB`;
      const termSum = document.getElementById("termCacheSummary");
      const termCnt = document.getElementById("termCacheCounts");
      if (termSum) termSum.textContent = `IndexedDB: ${kb} KB`;
      const SU = (typeof StatsUtils !== "undefined" && StatsUtils) || (typeof window !== "undefined" && window.StatsUtils) || (typeof globalThis !== "undefined" && globalThis.StatsUtils) || null;
      const propSummary = state.propsSummary || (SU && typeof SU.buildPropsSummary === "function" ? SU.buildPropsSummary(state) : null);
      if (termCnt) termCnt.textContent = propSummary
        ? `${state.scores.length}G · ${Number(propSummary.uiVisible) || 0}P visible / ${Number(propSummary.activeEvaluated) || 0}P active / ${Number(propSummary.workerFetched) || 0}P fetched · ${propSummary.paperMode ? `${Number(propSummary.paperOver) || 0}O/${Number(propSummary.paperUnder) || 0}U lean` : `${Number(propSummary.playableOver) || 0}O/${Number(propSummary.playableUnder) || 0}U`} · ${state.providers.length}B · ${state.futures.length}F`
        : `${state.scores.length}G · ${state.props.length}P · ${state.providers.length}B · ${state.futures.length}F`;
    } catch (_) {}
  }


  function _snapImpliedProb(american) {
    const o = Number(american);
    if (!Number.isFinite(o) || o === 0) return NaN;
    return o > 0 ? 100 / (o + 100) : (-o) / (-o + 100);
  }
  function _snapNoVigPair(awayMl, homeMl) {
    const pA = _snapImpliedProb(awayMl), pH = _snapImpliedProb(homeMl);
    if (!Number.isFinite(pA) || !Number.isFinite(pH) || pA + pH <= 0) return [null, null];
    const sum = pA + pH;
    return [pA / sum, pH / sum];
  }
  function _sharpLineView(raw) {
    if (!raw || typeof raw !== "object") return null;
    const homeMl = finiteOpt(raw.homeMl ?? raw.homeOdds);
    const awayMl = finiteOpt(raw.awayMl ?? raw.awayOdds);
    const drawMl = finiteOpt(raw.drawMl ?? raw.drawOdds);
    const spread = finiteOpt(raw.spread ?? raw.homeSpread);
    const total = finiteOpt(raw.total ?? raw.overUnder);
    if (homeMl === null && awayMl === null && drawMl === null && spread === null && total === null) return null;
    return { homeMl, awayMl, drawMl, spread, total, capturedAt: finiteOpt(raw.capturedAt) };
  }
  function _sharpBenchmarkLine(sb) {
    if (!sb || typeof sb !== "object") return null;
    const latest = _sharpLineView(sb.latest && typeof sb.latest === "object" ? sb.latest : sb);
    if (!latest) return null;
    return {
      provider: String(sb.provider || "Pinnacle"),
      source: String(sb.source || "sportsdata-worker"),
      capturedAt: finiteOpt(sb.capturedAt) ?? latest.capturedAt,
      latest,
      opening: _sharpLineView(sb.opening),
      closing: _sharpLineView(sb.closing)
    };
  }
  function _snapNoVigMulti(awayMl, homeMl, drawMl) {
    const pA = _snapImpliedProb(awayMl), pH = _snapImpliedProb(homeMl), pD = _snapImpliedProb(drawMl);
    if (!Number.isFinite(pA) || !Number.isFinite(pH)) return null;
    const hasDraw = Number.isFinite(pD) && pD > 0;
    const sum = pA + pH + (hasDraw ? pD : 0);
    if (!(sum > 0)) return null;
    return { away: pA / sum, home: pH / sum, draw: hasDraw ? pD / sum : null };
  }
  function computeSharpClv(sharp) {
    if (!sharp || typeof sharp !== "object") return null;
    const open = _snapNoVigMulti(finiteOpt(sharp.openAwayMl), finiteOpt(sharp.openHomeMl), finiteOpt(sharp.openDrawMl));
    const close = _snapNoVigMulti(finiteOpt(sharp.closeAwayMl), finiteOpt(sharp.closeHomeMl), finiteOpt(sharp.closeDrawMl));
    const pct = (a, b) => (open && close && a !== null && b !== null) ? Number(((b - a) * 100).toFixed(2)) : null;
    const openSpread = finiteOpt(sharp.openSpread), closeSpread = finiteOpt(sharp.closeSpread);
    const openTotal = finiteOpt(sharp.openTotal), closeTotal = finiteOpt(sharp.closeTotal);
    return {
      awayClvPct: open && close ? pct(open.away, close.away) : null,
      homeClvPct: open && close ? pct(open.home, close.home) : null,
      drawClvPct: open && close ? pct(open.draw, close.draw) : null,
      spreadMove: (openSpread !== null && closeSpread !== null) ? Number((closeSpread - openSpread).toFixed(2)) : null,
      totalMove: (openTotal !== null && closeTotal !== null) ? Number((closeTotal - openTotal).toFixed(2)) : null
    };
  }
  function _isGameSnapshotFrozen(g, nowMs = Date.now()) {
    if (!g) return false;
    if (g.completed === true) return true;
    const st = String(g.statusState || g.status || "").toLowerCase();
    if (st === "in" || st === "post" || /\b(final|completed|live|in progress|halftime)\b/.test(st)) return true;
    const startTs = Number(g.startTimestamp || 0);
    return Number.isFinite(startTs) && startTs > 0 && nowMs >= startTs - 60000;
  }
  // A snapshot first captured at or after kickoff cannot have a pregame open,
  // unless ESPN reported the open explicitly. Such legacy records are excluded.
  function _isSnapshotUsable(s) {
    if (!s || !s.frozen) return false;
    if (!Number.isFinite(Number(s.startTimestamp)) ||
        Number(s.startTimestamp) <= 0) return false;
    if (!Number.isFinite(Number(s.closeTs)) ||
        Number(s.closeTs) <= 0) return false;
    if (s.openSource === "ESPN Core v2") return true;
    const openTs = Number(s.openTs || s.capturedAt || 0);
    const startTs = Number(s.startTimestamp || 0);
    return !(startTs > 0 && openTs >= startTs - 60000);
  }
  function computeSnapshotClv(snap) {
    if (!snap) return null;
    const openAwayMl = snap.openAwayMl ?? snap.open?.awayMl ?? null;
    const openHomeMl = snap.openHomeMl ?? snap.open?.homeMl ?? null;
    const openDrawMl = snap.openDrawMl ?? snap.open?.drawMl ?? null;
    const openSpread = snap.openSpread ?? snap.open?.homeSpread ?? null;
    const openTotal = snap.openTotal ?? snap.open?.overUnder ?? null;
    const closeAwayMl = snap.closeAwayMl ?? snap.close?.awayMl ?? snap.latest?.awayMl ?? openAwayMl;
    const closeHomeMl = snap.closeHomeMl ?? snap.close?.homeMl ?? snap.latest?.homeMl ?? openHomeMl;
    const closeDrawMl = snap.closeDrawMl ?? snap.close?.drawMl ?? snap.latest?.drawMl ?? openDrawMl;
    const closeSpread = snap.closeSpread ?? snap.close?.homeSpread ?? snap.latest?.homeSpread ?? openSpread;
    const closeTotal = snap.closeTotal ?? snap.close?.overUnder ?? snap.latest?.overUnder ?? openTotal;
    // Use the same normalization for open and close. A 3-way market needs all
    // three prices on both sides; never mix a 3-way close with a 2-way open.
    const openThree = _snapNoVigMulti(openAwayMl, openHomeMl, openDrawMl);
    const closeThree = _snapNoVigMulti(closeAwayMl, closeHomeMl, closeDrawMl);
    let openNvA = null, openNvH = null, openNvD = null, closeNvA = null, closeNvH = null, closeNvD = null;
    if (openThree && closeThree && openThree.draw !== null && closeThree.draw !== null) {
      openNvA = openThree.away; openNvH = openThree.home; openNvD = openThree.draw;
      closeNvA = closeThree.away; closeNvH = closeThree.home; closeNvD = closeThree.draw;
    } else {
      [openNvA, openNvH] = _snapNoVigPair(openAwayMl, openHomeMl);
      [closeNvA, closeNvH] = _snapNoVigPair(closeAwayMl, closeHomeMl);
    }
    return {
      frozen: Boolean(snap.frozen || snap.close),
      openDrawMl: openDrawMl ?? null,
      closeDrawMl: closeDrawMl ?? null,
      awayClvPct: (openNvA !== null && closeNvA !== null) ? Number(((closeNvA - openNvA) * 100).toFixed(2)) : null,
      homeClvPct: (openNvH !== null && closeNvH !== null) ? Number(((closeNvH - openNvH) * 100).toFixed(2)) : null,
      drawClvPct: (openNvD !== null && closeNvD !== null) ? Number(((closeNvD - openNvD) * 100).toFixed(2)) : null,
      spreadMove: (openSpread !== null && closeSpread !== null && Number.isFinite(Number(openSpread)) && Number.isFinite(Number(closeSpread)))
        ? Number((Number(closeSpread) - Number(openSpread)).toFixed(2)) : null,
      totalMove: (openTotal !== null && closeTotal !== null && Number.isFinite(Number(openTotal)) && Number.isFinite(Number(closeTotal)))
        ? Number((Number(closeTotal) - Number(openTotal)).toFixed(2)) : null
    };
  }
  function recordClientOddsSnapshots(games = null, nowMs = Date.now(), options = {}) {
    const state = _host.getState();
    const cacheOwner = _host.refreshStores?.cache;
    if (!state.pregameSnapshots || typeof state.pregameSnapshots !== "object") {
      if (cacheOwner) cacheOwner.setPregameSnapshots({});
      else state.pregameSnapshots = {};
    }
    const list = Array.isArray(games) ? games : (state.scores || []);
    const oddsValue = (v) => {
      if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
      const n = Number(v);
      return Number.isFinite(n) && n !== 0 ? n : null;
    };
    let recorded = 0;
    for (const g of list) {
      if (!g || !g.id) continue;
      const primaryBook = Array.isArray(g.allOdds) && g.allOdds.length ? (g.allOdds.find(b => b.providerId === "58") || g.allOdds[0]) : null;
      const awayMl = Number.isFinite(Number(g.awayMl)) && Number(g.awayMl) !== 0 ? Number(g.awayMl) : null;
      const homeMl = Number.isFinite(Number(g.homeMl)) && Number(g.homeMl) !== 0 ? Number(g.homeMl) : null;
      const drawMl = oddsValue(g.drawMl ?? primaryBook?.drawMl);
      const spread = (g.homeSpread !== null && g.homeSpread !== undefined && Number.isFinite(Number(g.homeSpread))) ? Number(g.homeSpread) : null;
      const total = (g.overUnder !== null && g.overUnder !== undefined && Number.isFinite(Number(g.overUnder))) ? Number(g.overUnder) : null;
      const espnOpenAwayMl = Number.isFinite(Number(g.openAwayMl ?? primaryBook?.openAwayMl)) && Number(g.openAwayMl ?? primaryBook?.openAwayMl) !== 0 ? Number(g.openAwayMl ?? primaryBook?.openAwayMl) : null;
      const espnOpenHomeMl = Number.isFinite(Number(g.openHomeMl ?? primaryBook?.openHomeMl)) && Number(g.openHomeMl ?? primaryBook?.openHomeMl) !== 0 ? Number(g.openHomeMl ?? primaryBook?.openHomeMl) : null;
      const espnOpenDrawMl = oddsValue(g.openDrawMl ?? primaryBook?.openDrawMl);
      const espnOpenSpread = (g.openSpread ?? primaryBook?.openSpread) !== null && (g.openSpread ?? primaryBook?.openSpread) !== undefined && Number.isFinite(Number(g.openSpread ?? primaryBook?.openSpread)) ? Number(g.openSpread ?? primaryBook?.openSpread) : null;
      const espnOpenTotal = (g.openTotal ?? primaryBook?.openTotal) !== null && (g.openTotal ?? primaryBook?.openTotal) !== undefined && Number.isFinite(Number(g.openTotal ?? primaryBook?.openTotal)) ? Number(g.openTotal ?? primaryBook?.openTotal) : null;
      const espnCloseAwayMl = Number.isFinite(Number(g.closeAwayMl ?? primaryBook?.closeAwayMl)) && Number(g.closeAwayMl ?? primaryBook?.closeAwayMl) !== 0 ? Number(g.closeAwayMl ?? primaryBook?.closeAwayMl) : awayMl;
      const espnCloseHomeMl = Number.isFinite(Number(g.closeHomeMl ?? primaryBook?.closeHomeMl)) && Number(g.closeHomeMl ?? primaryBook?.closeHomeMl) !== 0 ? Number(g.closeHomeMl ?? primaryBook?.closeHomeMl) : homeMl;
      const espnCloseDrawMl = oddsValue(g.closeDrawMl ?? primaryBook?.closeDrawMl) ?? drawMl;
      const espnCloseSpread = (g.closeSpread ?? primaryBook?.closeSpread) !== null && (g.closeSpread ?? primaryBook?.closeSpread) !== undefined && Number.isFinite(Number(g.closeSpread ?? primaryBook?.closeSpread)) ? Number(g.closeSpread ?? primaryBook?.closeSpread) : spread;
      const espnCloseTotal = (g.closeTotal ?? primaryBook?.closeTotal) !== null && (g.closeTotal ?? primaryBook?.closeTotal) !== undefined && Number.isFinite(Number(g.closeTotal ?? primaryBook?.closeTotal)) ? Number(g.closeTotal ?? primaryBook?.closeTotal) : total;

      const sharpLine = _sharpBenchmarkLine(g.sharpBenchmark);
      if (awayMl === null && homeMl === null && drawMl === null && spread === null && total === null && espnOpenHomeMl === null && !sharpLine) continue;
      const frozen = _isGameSnapshotFrozen(g, nowMs);
      const matchupName = (g.awayFull || g.away || g.homeFull || g.home) ? `${g.awayFull || g.away || "AWAY"} @ ${g.homeFull || g.home || "HOME"}` : "";
      const hasEspnOpen = espnOpenHomeMl !== null && espnOpenAwayMl !== null;
      const explicitCloseAway = Number(g.closeAwayMl ?? primaryBook?.closeAwayMl);
      const explicitCloseHome = Number(g.closeHomeMl ?? primaryBook?.closeHomeMl);
      const hasExplicitEspnClose = (g.closeAwayMl ?? primaryBook?.closeAwayMl) !== null && (g.closeAwayMl ?? primaryBook?.closeAwayMl) !== undefined
        && (g.closeHomeMl ?? primaryBook?.closeHomeMl) !== null && (g.closeHomeMl ?? primaryBook?.closeHomeMl) !== undefined
        && Number.isFinite(explicitCloseAway) && explicitCloseAway !== 0 && Number.isFinite(explicitCloseHome) && explicitCloseHome !== 0;
      const startTs = Number(g.startTimestamp || 0);
      const openSource = hasEspnOpen ? "ESPN Core v2" : ((awayMl !== null || homeMl !== null) ? "ESPN Live Poll" : "Sharp Feed");
      const sharpOpenTsRaw = sharpLine && sharpLine.opening ? finiteOpt(sharpLine.opening.capturedAt) : null;
      const sharpOpenPregame = sharpOpenTsRaw !== null && (startTs <= 0 || sharpOpenTsRaw < startTs - 60000);
      let snap = state.pregameSnapshots[g.id];
      // A game first seen after the start has no pregame ESPN open. Do not write
      // the in-play price as both open and close; skip unless ESPN or Sharp has one.
      if (!snap && frozen && !(hasEspnOpen && hasExplicitEspnClose) && !(sharpLine && sharpLine.opening)) continue;
      if (!snap) {
        snap = {
          league: g.league || "",
          sport: g.sport || "",
          matchup: matchupName,
          startTimestamp: Number(g.startTimestamp || 0) || 0,
          openAwayMl: espnOpenAwayMl ?? awayMl, openHomeMl: espnOpenHomeMl ?? homeMl,
          openDrawMl: espnOpenDrawMl ?? drawMl,
          openSpread: hasEspnOpen ? espnOpenSpread : (espnOpenSpread ?? spread),
          openTotal: hasEspnOpen ? espnOpenTotal : (espnOpenTotal ?? total),
          openTs: openSource === "Sharp Feed" && sharpOpenPregame ? sharpOpenTsRaw : nowMs,
          openSource,
          closeAwayMl: frozen ? espnCloseAwayMl : awayMl, closeHomeMl: frozen ? espnCloseHomeMl : homeMl,
          closeDrawMl: frozen ? espnCloseDrawMl : drawMl,
          closeSpread: frozen ? espnCloseSpread : spread, closeTotal: frozen ? espnCloseTotal : total, closeTs: nowMs,
          frozen,
          ticks: !frozen ? [{ ts: nowMs, awayMl, homeMl, drawMl, spread, total }] : [],
          capturedAt: nowMs
        };
        state.pregameSnapshots[g.id] = snap;
      } else {
        if (!Array.isArray(snap.ticks)) snap.ticks = [];
        if (matchupName && !snap.matchup) snap.matchup = matchupName;
        if (!snap.league && g.league) snap.league = g.league;
        if (!snap.sport && g.sport) snap.sport = g.sport;
        if (!snap.startTimestamp && Number(g.startTimestamp) > 0) snap.startTimestamp = Number(g.startTimestamp);
        if (hasEspnOpen && snap.openSource !== "ESPN Core v2") {
          snap.openAwayMl = espnOpenAwayMl; snap.openHomeMl = espnOpenHomeMl;
          snap.openDrawMl = espnOpenDrawMl;
          if (espnOpenSpread !== null) snap.openSpread = espnOpenSpread;
          if (espnOpenTotal !== null) snap.openTotal = espnOpenTotal;
          snap.openSource = "ESPN Core v2";
        } else if (snap.openSource !== "ESPN Core v2") {
          if (snap.openAwayMl === undefined || snap.openAwayMl === null) snap.openAwayMl = awayMl;
          if (snap.openHomeMl === undefined || snap.openHomeMl === null) snap.openHomeMl = homeMl;
          if (snap.openDrawMl === undefined || snap.openDrawMl === null) snap.openDrawMl = drawMl;
          if (snap.openSpread === undefined || snap.openSpread === null) snap.openSpread = spread;
          if (snap.openTotal === undefined || snap.openTotal === null) snap.openTotal = total;
        } else {
          // ESPN Core v2 marks an explicit open. Never label the current line as
          // the open when the provider did not supply that open field.
          if ((snap.openAwayMl === undefined || snap.openAwayMl === null) && espnOpenAwayMl !== null) snap.openAwayMl = espnOpenAwayMl;
          if ((snap.openHomeMl === undefined || snap.openHomeMl === null) && espnOpenHomeMl !== null) snap.openHomeMl = espnOpenHomeMl;
          if ((snap.openDrawMl === undefined || snap.openDrawMl === null) && espnOpenDrawMl !== null) snap.openDrawMl = espnOpenDrawMl;
          if ((snap.openSpread === undefined || snap.openSpread === null) && espnOpenSpread !== null) snap.openSpread = espnOpenSpread;
          if ((snap.openTotal === undefined || snap.openTotal === null) && espnOpenTotal !== null) snap.openTotal = espnOpenTotal;
        }
        if (!snap.openTs) snap.openTs = snap.capturedAt || nowMs;
        if (!snap.frozen && !frozen) {
          const changed = snap.closeAwayMl !== awayMl || snap.closeHomeMl !== homeMl || snap.closeDrawMl !== drawMl || snap.closeSpread !== spread || snap.closeTotal !== total;
          snap.closeAwayMl = awayMl; snap.closeHomeMl = homeMl; snap.closeDrawMl = drawMl; snap.closeSpread = spread; snap.closeTotal = total; snap.closeTs = nowMs;
          if (changed) {
            snap.ticks.push({ ts: nowMs, awayMl, homeMl, drawMl, spread, total });
            if (snap.ticks.length > 40) snap.ticks.splice(0, snap.ticks.length - 40);
          }
        } else if (frozen && (!snap.frozen || (hasEspnOpen && snap.closeSource !== "ESPN Core v2"))) {
          snap.frozen = true;
          const explicitCloseAway = Number.isFinite(Number(g.closeAwayMl ?? primaryBook?.closeAwayMl)) && Number(g.closeAwayMl ?? primaryBook?.closeAwayMl) !== 0 ? Number(g.closeAwayMl ?? primaryBook?.closeAwayMl) : null;
          const explicitCloseHome = Number.isFinite(Number(g.closeHomeMl ?? primaryBook?.closeHomeMl)) && Number(g.closeHomeMl ?? primaryBook?.closeHomeMl) !== 0 ? Number(g.closeHomeMl ?? primaryBook?.closeHomeMl) : null;
          const explicitCloseDraw = oddsValue(g.closeDrawMl ?? primaryBook?.closeDrawMl);
          const explicitCloseSpread = (g.closeSpread ?? primaryBook?.closeSpread) !== null && (g.closeSpread ?? primaryBook?.closeSpread) !== undefined && Number.isFinite(Number(g.closeSpread ?? primaryBook?.closeSpread)) ? Number(g.closeSpread ?? primaryBook?.closeSpread) : null;
          const explicitCloseTotal = (g.closeTotal ?? primaryBook?.closeTotal) !== null && (g.closeTotal ?? primaryBook?.closeTotal) !== undefined && Number.isFinite(Number(g.closeTotal ?? primaryBook?.closeTotal)) ? Number(g.closeTotal ?? primaryBook?.closeTotal) : null;
          if (explicitCloseAway !== null) snap.closeAwayMl = explicitCloseAway;
          if (explicitCloseHome !== null) snap.closeHomeMl = explicitCloseHome;
          if (explicitCloseDraw !== null) snap.closeDrawMl = explicitCloseDraw;
          if (explicitCloseSpread !== null) snap.closeSpread = explicitCloseSpread;
          if (explicitCloseTotal !== null) snap.closeTotal = explicitCloseTotal;
          if (hasEspnOpen) snap.closeSource = "ESPN Core v2";
          snap.closeTs = snap.closeTs || nowMs;
        }
      }
      if (sharpLine) {
        const provider = sharpLine.provider;
        const latest = sharpLine.latest;
        let sh = snap.sharp && typeof snap.sharp === "object" ? snap.sharp : null;
        if (!sh || sh.provider !== provider) {
          const open = sharpLine.opening || (!frozen ? latest : null);
          const close = sharpLine.closing || null;
          if (open || close) {
            sh = {
              provider, source: sharpLine.source,
              openAwayMl: open?.awayMl ?? null, openHomeMl: open?.homeMl ?? null,
              openDrawMl: open?.drawMl ?? null,
              openSpread: open?.spread ?? null, openTotal: open?.total ?? null,
              openTs: open?.capturedAt ?? sharpLine.capturedAt ?? null,
              latestAwayMl: latest.awayMl, latestHomeMl: latest.homeMl,
              latestDrawMl: latest.drawMl ?? null,
              latestSpread: latest.spread, latestTotal: latest.total,
              latestTs: latest.capturedAt ?? sharpLine.capturedAt ?? null,
              closeAwayMl: close?.awayMl ?? null, closeHomeMl: close?.homeMl ?? null,
              closeDrawMl: close?.drawMl ?? null,
              closeSpread: close?.spread ?? null, closeTotal: close?.total ?? null,
              closeTs: close?.capturedAt ?? null
            };
            snap.sharp = sh;
          }
        } else {
          if (sharpLine.opening) {
            if (sh.openHomeMl === null || sh.openHomeMl === undefined) sh.openHomeMl = sharpLine.opening.homeMl;
            if (sh.openAwayMl === null || sh.openAwayMl === undefined) sh.openAwayMl = sharpLine.opening.awayMl;
            if (sh.openDrawMl === null || sh.openDrawMl === undefined) sh.openDrawMl = sharpLine.opening.drawMl;
            if (sh.openSpread === null || sh.openSpread === undefined) sh.openSpread = sharpLine.opening.spread;
            if (sh.openTotal === null || sh.openTotal === undefined) sh.openTotal = sharpLine.opening.total;
            if (!sh.openTs) sh.openTs = sharpLine.opening.capturedAt ?? sharpLine.capturedAt ?? null;
          }
          const latestTs = latest.capturedAt ?? sharpLine.capturedAt ?? null;
          if (latestTs !== null && (!sh.latestTs || latestTs >= sh.latestTs)) {
            sh.latestAwayMl = latest.awayMl; sh.latestHomeMl = latest.homeMl;
            sh.latestDrawMl = latest.drawMl ?? null;
            sh.latestSpread = latest.spread; sh.latestTotal = latest.total;
            sh.latestTs = latestTs;
          }
          if (sharpLine.closing) {
            sh.closeAwayMl = sharpLine.closing.awayMl; sh.closeHomeMl = sharpLine.closing.homeMl;
            sh.closeDrawMl = sharpLine.closing.drawMl ?? null;
            sh.closeSpread = sharpLine.closing.spread; sh.closeTotal = sharpLine.closing.total;
            sh.closeTs = sharpLine.closing.capturedAt ?? sharpLine.capturedAt ?? null;
          }
        }
        if (sh) {
          if (!sh.openTs && !frozen) {
            sh.openAwayMl = sh.latestAwayMl; sh.openHomeMl = sh.latestHomeMl;
            sh.openDrawMl = sh.latestDrawMl ?? null;
            sh.openSpread = sh.latestSpread; sh.openTotal = sh.latestTotal;
            sh.openTs = sh.latestTs;
          }
          if (frozen && (sh.closeHomeMl === null || sh.closeHomeMl === undefined) && (sh.closeAwayMl === null || sh.closeAwayMl === undefined)) {
            const latestTsRaw = finiteOpt(sh.latestTs);
            const pregameLatest = startTs <= 0 || (latestTsRaw !== null && latestTsRaw <= startTs + 60000);
            if (pregameLatest) {
              sh.closeAwayMl = sh.latestAwayMl; sh.closeHomeMl = sh.latestHomeMl;
              sh.closeDrawMl = sh.latestDrawMl ?? null;
              sh.closeSpread = sh.latestSpread; sh.closeTotal = sh.latestTotal;
              sh.closeTs = latestTsRaw ?? nowMs;
            }
          }
          sh.clv = computeSharpClv(sh);
        }
      }
      snap.clv = computeSnapshotClv(snap);
      recorded++;
      try { recordPointInTimeOddsSnapshot(g, nowMs, { frozen, source: "ESPN Live Poll" }).catch(() => {}); } catch (_) {}
    }
    const snapEntries = Object.entries(state.pregameSnapshots);
    if (snapEntries.length > 400) {
      const cutoff = nowMs - 30 * 86400_000;
      const kept = snapEntries
        .filter(([, s]) => Number(s?.closeTs || s?.capturedAt || nowMs) >= cutoff)
        .sort((a, b) => Number(b[1]?.closeTs || b[1]?.capturedAt || 0) - Number(a[1]?.closeTs || a[1]?.capturedAt || 0))
        .slice(0, 600);
      if (cacheOwner) cacheOwner.setPregameSnapshots(Object.fromEntries(kept));
      else state.pregameSnapshots = Object.fromEntries(kept);
    }
    if (!(options && options.skipArchive) && _host.oddsArchive && typeof _host.oddsArchive.recordGames === "function") {
      try { _host.oddsArchive.recordGames(list, nowMs, "ESPN Live Poll"); } catch (_) {}
      try {
        const _intel = (typeof globalThis !== "undefined" && globalThis.AppUiIntel) || (typeof window !== "undefined" && window.AppUiIntel);
        if (_intel && typeof _intel.noteArchiveActivity === "function") _intel.noteArchiveActivity();
      } catch (_) {}
    }
    return recorded;
  }
  function getClientClvRecords() {
    const state = _host.getState();
    const scoreMap = new Map((state.scores || []).map(s => [String(s.id), s]));
    return Object.entries(state.pregameSnapshots || {}).filter(([, s]) => _isSnapshotUsable(s)).map(([id, s]) => {
      const g = scoreMap.get(String(id));
      const clv = s.clv || computeSnapshotClv(s) || {};
      const sh = s.sharp && typeof s.sharp === "object" ? s.sharp : null;
      const shClv = sh ? (sh.clv || computeSharpClv(sh)) : null;
      return {
        gameId: id,
        league: s.league || g?.league || "ESPN",
        sport: s.sport || g?.sport || "",
        matchup: s.matchup || (g ? `${g.awayFull || g.away} @ ${g.homeFull || g.home}` : `Game #${id}`),
        startTimestamp: Number(s.startTimestamp || g?.startTimestamp || 0),
        openAwayMl: s.openAwayMl ?? null,
        openHomeMl: s.openHomeMl ?? null,
        openDrawMl: s.openDrawMl ?? null,
        openSpread: s.openSpread ?? null,
        openTotal: s.openTotal ?? null,
        closeAwayMl: s.closeAwayMl ?? null,
        closeHomeMl: s.closeHomeMl ?? null,
        closeDrawMl: s.closeDrawMl ?? null,
        closeSpread: s.closeSpread ?? null,
        closeTotal: s.closeTotal ?? null,
        frozen: Boolean(s.frozen),
        openSource: s.openSource || "ESPN Live Poll",
        ticksCount: Array.isArray(s.ticks) ? s.ticks.length : 0,
        awayClvPct: clv.awayClvPct ?? null,
        homeClvPct: clv.homeClvPct ?? null,
        drawClvPct: clv.drawClvPct ?? null,
        spreadMove: clv.spreadMove ?? null,
        totalMove: clv.totalMove ?? null,
        sharpProvider: sh?.provider || null,
        sharpOpenHomeMl: sh?.openHomeMl ?? null,
        sharpOpenAwayMl: sh?.openAwayMl ?? null,
        sharpCloseHomeMl: sh?.closeHomeMl ?? null,
        sharpCloseAwayMl: sh?.closeAwayMl ?? null,
        sharpOpenDrawMl: sh?.openDrawMl ?? null,
        sharpCloseDrawMl: sh?.closeDrawMl ?? null,
        sharpHomeClvPct: shClv?.homeClvPct ?? null,
        sharpAwayClvPct: shClv?.awayClvPct ?? null,
        sharpDrawClvPct: shClv?.drawClvPct ?? null,
        sharpFrozen: Boolean(sh && (sh.closeHomeMl !== null && sh.closeHomeMl !== undefined || sh.closeAwayMl !== null && sh.closeAwayMl !== undefined))
      };
    }).sort((a, b) => (a.startTimestamp || 0) - (b.startTimestamp || 0));
  }
  function getClientClvSummary() {
    const state = _host.getState();
    const snaps = Object.values(state.pregameSnapshots || {});
    let totalGames = 0, frozenClosingLines = 0, gamesWithLineMovement = 0, absMoveSum = 0;
    let sharpGames = 0, sharpFrozenClosingLines = 0, sharpMoveSum = 0, sharpMoveCount = 0;
    for (const s of snaps) {
      if (!_isSnapshotUsable(s)) continue;
      totalGames++;
      if (s.frozen) frozenClosingLines++;
      const clv = s.clv || computeSnapshotClv(s);
      const maxAbs = clv ? Math.max(Math.abs(clv.awayClvPct || 0), Math.abs(clv.homeClvPct || 0), Math.abs(clv.drawClvPct || 0)) : 0;
      if (maxAbs > 0) { gamesWithLineMovement++; absMoveSum += maxAbs; }
      if (s.sharp && typeof s.sharp === "object") {
        const shClv = s.sharp.clv || computeSharpClv(s.sharp);
        if (shClv && (shClv.awayClvPct !== null || shClv.homeClvPct !== null)) {
          sharpGames++;
          if (s.sharp.closeHomeMl !== null && s.sharp.closeHomeMl !== undefined || s.sharp.closeAwayMl !== null && s.sharp.closeAwayMl !== undefined) sharpFrozenClosingLines++;
          const sharpAbs = Math.max(Math.abs(shClv.awayClvPct || 0), Math.abs(shClv.homeClvPct || 0), Math.abs(shClv.drawClvPct || 0));
          if (sharpAbs > 0) { sharpMoveSum += sharpAbs; sharpMoveCount++; }
        }
      }
    }
    return {
      totalGames,
      frozenClosingLines,
      gamesWithLineMovement,
      avgAbsMlMovePct: gamesWithLineMovement ? Number((absMoveSum / gamesWithLineMovement).toFixed(2)) : 0,
      sharpGames,
      sharpFrozenClosingLines,
      avgAbsSharpMlMovePct: sharpMoveCount ? Number((sharpMoveSum / sharpMoveCount).toFixed(2)) : 0
    };
  }

  /* ───────────────────────────────────────────────────────────────
   * 9. POINT-IN-TIME IDB SNAPSHOT STORE & RICH SUMMARY HARVEST
   * ─────────────────────────────────────────────────────────────── */
  const PIT_DB_NAME = "sports_dashboard_pit_v1";
  const PIT_DB_VERSION = 2;
  const CLV_ARCHIVE_STORE = "clv_archive";
  const CLV_ARCHIVE_MEMORY = [];
  const CLV_ARCHIVE_MEMORY_IDS = new Set();
  const CLV_ARCHIVE_MEMORY_MAX = 5000;
  /** @type {Promise<any>} */
  let _clvArchiveWriteChain = Promise.resolve(true);
  const PIT_MEMORY_FALLBACK = [];
  const PIT_SUMMARY_MEMORY = new Map();
  let _pitDbConn = null;
  let _pitDbOpenPromise = null;

  function openPitDatabase() {
    if (_pitDbConn) return Promise.resolve(_pitDbConn);
    if (_pitDbOpenPromise) return _pitDbOpenPromise;
    _pitDbOpenPromise = new Promise((resolve) => {
      if (typeof indexedDB === "undefined") { resolve(null); return; }
      try {
        const req = indexedDB.open(PIT_DB_NAME, PIT_DB_VERSION);
        req.onupgradeneeded = (ev) => {
          const db = ev.target.result;
          if (!db.objectStoreNames.contains("odds_snapshots")) {
            const store = db.createObjectStore("odds_snapshots", { keyPath: "snapshotId" });
            store.createIndex("by_event", "eventId", { unique: false });
            store.createIndex("by_event_time", ["eventId", "capturedAtMs"], { unique: false });
          }
          if (!db.objectStoreNames.contains("summary_metrics")) {
            const sStore = db.createObjectStore("summary_metrics", { keyPath: "eventId" });
            if (typeof sStore.createIndex === "function") sStore.createIndex("by_sport", "sport", { unique: false });
          }
          if (!db.objectStoreNames.contains(CLV_ARCHIVE_STORE)) {
            const cStore = db.createObjectStore(CLV_ARCHIVE_STORE, { keyPath: "archiveId" });
            if (typeof cStore.createIndex === "function") {
              cStore.createIndex("by_event", "eventId", { unique: false });
              cStore.createIndex("by_event_provider", ["eventId", "providerId"], { unique: false });
              cStore.createIndex("by_event_time", ["eventId", "capturedAtMs"], { unique: false });
            }
          }
        };
        req.onsuccess = (ev) => {
          const db = ev.target.result;
          db.onversionchange = () => { try { db.close(); } catch (_) {} _pitDbConn = null; _pitDbOpenPromise = null; };
          _pitDbConn = db;
          resolve(db);
        };
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      } catch (_) { resolve(null); }
    }).finally(() => { if (!_pitDbConn) _pitDbOpenPromise = null; });
    return _pitDbOpenPromise;
  }

  function finiteOpt(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function clvArchiveId(row) {
    return `${row.eventId}|${row.providerId}|${row.capturedAtMs}|${row.kind}`;
  }
  function normalizeClvArchiveRow(raw) {
    if (!raw || typeof raw !== "object") return null;
    const eventId = String(raw.eventId ?? "").trim();
    const providerId = String(raw.providerId ?? raw.bookId ?? raw.providerName ?? "consensus").trim() || "consensus";
    const capturedAtMs = finiteOpt(raw.capturedAtMs ?? raw.ts ?? raw.timestamp);
    if (!eventId || capturedAtMs === null) return null;
    const kind = String(raw.kind || (raw.frozen ? "close" : "tick")).toLowerCase() === "close" ? "close" : "tick";
    const row = {
      archiveId: String(raw.archiveId || ""),
      eventId,
      providerId,
      providerName: String(raw.providerName || raw.bookName || providerId),
      sport: String(raw.sport || "unknown"),
      league: String(raw.league || ""),
      matchup: String(raw.matchup || ""),
      capturedAtMs,
      kickoffMs: finiteOpt(raw.kickoffMs),
      kind,
      frozen: kind === "close" || raw.frozen === true,
      isPreMatch: raw.isPreMatch !== false,
      source: String(raw.source || "ESPN Live Poll"),
      homeMl: finiteOpt(raw.homeMl),
      awayMl: finiteOpt(raw.awayMl),
      spread: finiteOpt(raw.spread),
      total: finiteOpt(raw.total)
    };
    if (!row.archiveId) row.archiveId = clvArchiveId(row);
    return row;
  }
  function rememberClvArchiveRow(row) {
    if (!row || !row.archiveId || CLV_ARCHIVE_MEMORY_IDS.has(row.archiveId)) return false;
    CLV_ARCHIVE_MEMORY.push(row);
    CLV_ARCHIVE_MEMORY_IDS.add(row.archiveId);
    while (CLV_ARCHIVE_MEMORY.length > CLV_ARCHIVE_MEMORY_MAX) {
      const old = CLV_ARCHIVE_MEMORY.shift();
      if (old) CLV_ARCHIVE_MEMORY_IDS.delete(old.archiveId);
    }
    return true;
  }
  function appendClvArchiveRows(rows) {
    const unique = [];
    const seen = new Set();
    for (const raw of (Array.isArray(rows) ? rows : [])) {
      const row = normalizeClvArchiveRow(raw);
      if (!row || seen.has(row.archiveId)) continue;
      seen.add(row.archiveId);
      unique.push(row);
      rememberClvArchiveRow(row);
    }
    if (!unique.length) return Promise.resolve(0);
    _clvArchiveWriteChain = _clvArchiveWriteChain.then(async () => {
      const db = await openPitDatabase();
      if (!db) return unique.length;
      await new Promise((resolve) => {
        try {
          const tx = db.transaction([CLV_ARCHIVE_STORE], "readwrite");
          const store = tx.objectStore(CLV_ARCHIVE_STORE);
          for (const row of unique) store.put(row);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch (_) { resolve(); }
      });
      return unique.length;
    }).catch(() => 0);
    return _clvArchiveWriteChain;
  }
  function flushClvArchive() {
    return _clvArchiveWriteChain.then(() => true).catch(() => false);
  }
  async function getClvArchiveRows(filter = {}) {
    await flushClvArchive();
    /** @type {any} */
    const f = filter && typeof filter === "object" ? filter : {};
    const db = await openPitDatabase();
    let rows = [];
    if (db) {
      rows = await new Promise((resolve) => {
        try {
          const tx = db.transaction([CLV_ARCHIVE_STORE], "readonly");
          const store = tx.objectStore(CLV_ARCHIVE_STORE);
          const req = typeof store.getAll === "function" ? store.getAll() : null;
          if (!req) { resolve([]); return; }
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve([]);
        } catch (_) { resolve([]); }
      });
    }
    const byId = new Map();
    for (const raw of [...rows, ...CLV_ARCHIVE_MEMORY]) {
      const row = normalizeClvArchiveRow(raw);
      if (row) byId.set(row.archiveId, row);
    }
    const eventId = f.eventId !== undefined && f.eventId !== null && f.eventId !== "" ? String(f.eventId) : null;
    const providerId = f.providerId !== undefined && f.providerId !== null && f.providerId !== "" ? String(f.providerId) : null;
    const kind = f.kind ? String(f.kind).toLowerCase() : null;
    return Array.from(byId.values())
      .filter(r => (!eventId || r.eventId === eventId) && (!providerId || r.providerId === providerId) && (!kind || r.kind === kind))
      .sort((a, b) => a.capturedAtMs - b.capturedAtMs || String(a.archiveId).localeCompare(String(b.archiveId)));
  }
  async function exportClvArchive(format = "json") {
    const rows = await getClvArchiveRows();
    if (String(format || "json").toLowerCase() === "ndjson") {
      return rows.map(r => JSON.stringify(r)).join("\n") + (rows.length ? "\n" : "");
    }
    return JSON.stringify(rows);
  }
  async function importClvArchive(text) {
    const rawText = String(text ?? "").trim();
    if (!rawText) return { imported: 0, skipped: 0, total: 0 };
    let parsed = [];
    let total = 0;
    try {
      const json = JSON.parse(rawText);
      parsed = Array.isArray(json) ? json : (json && Array.isArray(json.rows) ? json.rows : []);
      total = parsed.length;
    } catch (_) {
      const lines = rawText.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
      total = lines.length;
      for (const line of lines) {
        try {
          const row = JSON.parse(line);
          if (row && typeof row === "object") parsed.push(row);
        } catch (_) {}
      }
    }
    const unique = [];
    const seen = new Set();
    for (const raw of parsed) {
      const row = normalizeClvArchiveRow(raw);
      if (!row || seen.has(row.archiveId)) continue;
      seen.add(row.archiveId);
      unique.push(row);
    }
    if (unique.length) await appendClvArchiveRows(unique);
    return { imported: unique.length, skipped: Math.max(0, total - unique.length), total };
  }
  function buildClvArchiveRows(eventObj, nowMs = Date.now(), options = {}) {
    if (!eventObj || !eventObj.id) return [];
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const kickoffRaw = Number(eventObj.startTimestamp);
    const kickoffMs = Number.isFinite(kickoffRaw) && kickoffRaw > 0
      ? kickoffRaw
      : (typeof eventObj.startTimestamp === "string" && Number.isFinite(Date.parse(eventObj.startTimestamp))
        ? Date.parse(eventObj.startTimestamp)
        : (eventObj.date && Number.isFinite(Date.parse(eventObj.date)) ? Date.parse(eventObj.date) : null));
    const statusState = String(eventObj.statusState || "").toLowerCase();
    const statusTxt = String(eventObj.status || "").toLowerCase();
    const concluded = Boolean(eventObj.completed) || statusState === "post" || /\b(final|completed|full time)\b/.test(statusTxt);
    const live = statusState === "in" || /\b(live|in progress|halftime|1st half|2nd half|ot)\b/.test(statusTxt);
    const isPreMatch = !concluded && !live && (Number.isFinite(kickoffMs) ? now < kickoffMs : true);
    const explicitClose = finiteOpt(eventObj.closeHomeMl) !== null || finiteOpt(eventObj.closeAwayMl) !== null || finiteOpt(eventObj.closeSpread) !== null || finiteOpt(eventObj.closeTotal) !== null;
    const frozen = options.frozen === true || eventObj.frozen === true || concluded || explicitClose;
    if (!frozen && !isPreMatch) return [];
    const archiveBooks = Array.isArray(eventObj.allOdds) ? eventObj.allOdds.slice() : [];
    const sharpLine = _sharpBenchmarkLine(eventObj.sharpBenchmark);
    if (sharpLine) {
      const hasPinnacle = archiveBooks.some(b => b && (/^pinnacle$/i.test(String(b.providerName || b.book || b.name || "")) || String(b.providerId || "").toLowerCase() === "pinnacle"));
      if (!hasPinnacle) {
        const latest = sharpLine.latest;
        const latestTs = finiteOpt(latest.capturedAt ?? sharpLine.capturedAt);
        const latestPregame = kickoffMs === null || (latestTs !== null && latestTs <= kickoffMs + 60000);
        const close = sharpLine.closing || (frozen && latestPregame ? latest : null);
        // Never archive an unverified post-start quote as a sharp closing line.
        if (!frozen || close) {
          archiveBooks.push({
            providerId: "pinnacle", providerName: sharpLine.provider, source: sharpLine.source, sharp: true,
            homeMl: latest.homeMl, awayMl: latest.awayMl, spread: latest.spread, overUnder: latest.total,
            closeHomeMl: close?.homeMl ?? null, closeAwayMl: close?.awayMl ?? null,
            closeSpread: close?.spread ?? null, closeTotal: close?.total ?? null,
            sourceQuoteAt: sharpLine.capturedAt
          });
        }
      }
    }
    const books = archiveBooks.length ? archiveBooks : [null];
    const eventSource = String(options.source || eventObj.source || "ESPN Live Poll");
    const rows = [];
    for (const b of books) {
      const book = b && typeof b === "object" ? b : {};
      const providerId = String(book.providerId ?? book.provider?.id ?? book.bookId ?? book.providerName ?? book.provider?.name ?? book.book ?? "consensus").trim() || "consensus";
      const providerName = String(book.providerName ?? book.provider?.name ?? book.name ?? providerId);
      const pick = (keys) => {
        for (const k of keys) {
          let v = book;
          for (const part of String(k).split(".")) v = v && typeof v === "object" ? v[part] : undefined;
          const n = finiteOpt(v);
          if (n !== null) return n;
        }
        return null;
      };
      const curHome = pick(["homeMl", "homeOdds", "homeTeamOdds.moneyLine"]);
      const curAway = pick(["awayMl", "awayOdds", "awayTeamOdds.moneyLine"]);
      const curSpread = pick(["spread", "homeSpread", "homeTeamOdds.spread", "homeTeamOdds.pointSpread.line"]);
      const curTotal = pick(["overUnder", "total", "overUnderOdds.line"]);
      const closeHome = pick(["closeHomeMl", "closeHomeOdds"]) ?? finiteOpt(eventObj.closeHomeMl) ?? curHome;
      const closeAway = pick(["closeAwayMl", "closeAwayOdds"]) ?? finiteOpt(eventObj.closeAwayMl) ?? curAway;
      const closeSpread = pick(["closeSpread", "closeHomeSpread"]) ?? finiteOpt(eventObj.closeSpread) ?? curSpread;
      const closeTotal = pick(["closeTotal", "closeOverUnder"]) ?? finiteOpt(eventObj.closeTotal) ?? curTotal;
      const homeMl = frozen ? closeHome : curHome;
      const awayMl = frozen ? closeAway : curAway;
      const spread = frozen ? closeSpread : curSpread;
      const total = frozen ? closeTotal : curTotal;
      if (homeMl === null && awayMl === null && spread === null && total === null) continue;
      const kind = frozen ? "close" : "tick";
      const row = normalizeClvArchiveRow({
        eventId: String(eventObj.id), providerId, providerName,
        sport: eventObj.sport || eventObj.league || "unknown", league: eventObj.league || "",
        matchup: (eventObj.awayFull || eventObj.away || eventObj.homeFull || eventObj.home) ? `${eventObj.awayFull || eventObj.away || "AWAY"} @ ${eventObj.homeFull || eventObj.home || "HOME"}` : "",
        capturedAtMs: now, kickoffMs, kind, frozen: kind === "close", isPreMatch,
        source: String(book.source || eventSource), homeMl, awayMl, spread, total
      });
      if (row) rows.push(row);
    }
    return rows;
  }

  function resolveEventConsensusHotPath(eventObj) {
    const empty = { consensus: null, providerCount: null, dispersionBps: null, fromCurrentOdds: false };
    if (!eventObj || typeof eventObj !== "object") return empty;
    const hasCurrentOdds = Array.isArray(eventObj.allOdds) && eventObj.allOdds.length > 1;
    let consensus = null;
    let aggregationAvailable = false;
    if (hasCurrentOdds) {
      const aggMod = (root && root.EspnMultiBookAggregator) || null;
      if (aggMod && typeof aggMod.aggregateMultiBookProviders === "function") {
        aggregationAvailable = true;
        try {
          const aggregated = aggMod.aggregateMultiBookProviders(eventObj.allOdds);
          if (aggregated) consensus = { ...aggregated, isSynthetic: true };
        } catch (_) { consensus = null; }
      }
    }
    if (!consensus && (!hasCurrentOdds || !aggregationAvailable)) {
      consensus = eventObj.oddsConsensus || eventObj.consensusMeta || null;
    }
    return {
      consensus,
      providerCount: finiteOpt(consensus?.providerCount ?? consensus?.bookCount),
      dispersionBps: finiteOpt(consensus?.dispersionBps),
      fromCurrentOdds: aggregationAvailable
    };
  }

  async function recordPointInTimeOddsSnapshot(eventObj, nowMs = Date.now(), options = {}) {
    if (!eventObj || !eventObj.id) return null;
    const consensusView = resolveEventConsensusHotPath(eventObj);
    const consensus = consensusView.consensus;
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const kickoffRaw = Number(eventObj.startTimestamp);
    const kickoffMs = Number.isFinite(kickoffRaw) && kickoffRaw > 0
      ? kickoffRaw
      : (typeof eventObj.startTimestamp === "string" && Number.isFinite(Date.parse(eventObj.startTimestamp))
        ? Date.parse(eventObj.startTimestamp)
        : (eventObj.date && Number.isFinite(Date.parse(eventObj.date)) ? Date.parse(eventObj.date) : null));
    const statusState = String(eventObj.statusState || "").toLowerCase();
    const statusTxt = String(eventObj.status || "").toLowerCase();
    const concluded = Boolean(eventObj.completed) || statusState === "post" || /\b(final|completed|full time)\b/.test(statusTxt);
    const live = statusState === "in" || /\b(live|in progress|halftime|1st half|2nd half|ot)\b/.test(statusTxt);
    const isPreMatch = !concluded && !live && (Number.isFinite(kickoffMs) ? now < kickoffMs : true);
    const primaryBook = Array.isArray(eventObj.allOdds) && eventObj.allOdds.length
      ? (eventObj.allOdds.find(b => b && (b.providerId === "58" || b.provider?.id === "58" || b.provider?.name === "ESPN BET")) || eventObj.allOdds[0])
      : null;
    const spread = finiteOpt(eventObj.spread ?? eventObj.homeSpread ?? primaryBook?.spread ?? primaryBook?.homeSpread ?? primaryBook?.homeTeamOdds?.spread ?? primaryBook?.homeTeamOdds?.pointSpread?.line);
    const total = finiteOpt(eventObj.total ?? eventObj.overUnder ?? primaryBook?.overUnder ?? primaryBook?.total);
    const homeMl = finiteOpt(eventObj.homeMl ?? eventObj.homeOdds ?? primaryBook?.homeMl ?? primaryBook?.homeOdds ?? primaryBook?.homeTeamOdds?.moneyLine);
    const awayMl = finiteOpt(eventObj.awayMl ?? eventObj.awayOdds ?? primaryBook?.awayMl ?? primaryBook?.awayOdds ?? primaryBook?.awayTeamOdds?.moneyLine);
    const providerCountRaw = consensusView.providerCount !== null
      ? consensusView.providerCount
      : (consensusView.fromCurrentOdds ? null : finiteOpt(eventObj.providerCount));
    const providerCount = providerCountRaw !== null && providerCountRaw > 0
      ? Math.round(providerCountRaw)
      : (Array.isArray(eventObj.allOdds) && eventObj.allOdds.length ? eventObj.allOdds.length : 1);
    const dispersionRaw = consensusView.fromCurrentOdds
      ? consensusView.dispersionBps
      : finiteOpt(consensusView.dispersionBps ?? eventObj.dispersionBps ?? eventObj.oddsConsensus?.dispersionBps ?? eventObj.consensusMeta?.dispersionBps);
    const snapshot = {
      snapshotId: `${eventObj.id}_${now}`,
      eventId: String(eventObj.id),
      sport: String(eventObj.sport || eventObj.league || "unknown"),
      capturedAtMs: now,
      kickoffMs: Number.isFinite(kickoffMs) ? kickoffMs : null,
      isPreMatch,
      spread,
      total,
      homeMl,
      awayMl,
      providerCount,
      dispersionBps: dispersionRaw !== null ? dispersionRaw : 0
    };
    const sharpLine = _sharpBenchmarkLine(eventObj.sharpBenchmark);
    if (sharpLine) {
      snapshot.sharpProvider = sharpLine.provider;
      snapshot.sharpHomeMl = sharpLine.latest.homeMl;
      snapshot.sharpAwayMl = sharpLine.latest.awayMl;
      snapshot.sharpCapturedAt = sharpLine.capturedAt;
    }
    if (!PIT_MEMORY_FALLBACK.some(r => r.snapshotId === snapshot.snapshotId)) {
      PIT_MEMORY_FALLBACK.push(snapshot);
      if (PIT_MEMORY_FALLBACK.length > 2500) PIT_MEMORY_FALLBACK.shift();
    }
    const archiveRows = buildClvArchiveRows(eventObj, now, options);
    if (archiveRows.length) { try { await appendClvArchiveRows(archiveRows); } catch (_) {} }
    const db = await openPitDatabase();
    if (!db) return snapshot;
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(["odds_snapshots"], "readwrite");
        tx.objectStore("odds_snapshots").put(snapshot);
        tx.oncomplete = () => resolve(snapshot);
        tx.onerror = () => resolve(snapshot);
        tx.onabort = () => resolve(snapshot);
      } catch (_) { resolve(snapshot); }
    });
  }

  async function getEventPitTrajectory(eventId, cutoffMs) {
    const idStr = String(eventId || "");
    const hasCutoff = cutoffMs !== null && cutoffMs !== undefined && cutoffMs !== "" && Number.isFinite(Number(cutoffMs));
    const maxTs = hasCutoff ? Number(cutoffMs) : Infinity;
    const db = await openPitDatabase();
    let rows = [];
    if (db) {
      rows = await new Promise((resolve) => {
        try {
          const tx = db.transaction(["odds_snapshots"], "readonly");
          const idx = tx.objectStore("odds_snapshots").index("by_event");
          const req = idx.getAll(idStr);
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve([]);
        } catch (_) { resolve([]); }
      });
    }
    const memRows = PIT_MEMORY_FALLBACK.filter(r => r.eventId === idStr);
    const byId = new Map();
    for (const r of [...rows, ...memRows]) if (r && r.snapshotId) byId.set(r.snapshotId, r);
    const valid = Array.from(byId.values())
      .filter(r => r.isPreMatch !== false && Number(r.capturedAtMs) <= maxTs)
      .sort((a, b) => a.capturedAtMs - b.capturedAtMs);
    if (!valid.length) return null;
    const opener = valid[0];
    const closer = valid[valid.length - 1];
    const dtHours = Math.max(1 / 60, (closer.capturedAtMs - opener.capturedAtMs) / 3600000);
    const openSpread = finiteOpt(opener.spread), closeSpread = finiteOpt(closer.spread);
    const openTotal = finiteOpt(opener.total), closeTotal = finiteOpt(closer.total);
    const spreadMove = (openSpread !== null && closeSpread !== null) ? closeSpread - openSpread : null;
    const totalMove = (openTotal !== null && closeTotal !== null) ? closeTotal - openTotal : null;
    return {
      eventId: idStr,
      snapshotCount: valid.length,
      opener,
      closer,
      spreadMove,
      totalMove,
      steamVelocitySpreadPerHour: spreadMove !== null ? spreadMove / dtHours : null
    };
  }

  function extractAdvancedSummaryFeatures(summaryJson, sport) {
    if (!summaryJson || typeof summaryJson !== "object") return null;
    const s = String(sport || "").toLowerCase();
    const out = {
      hasRichBoxscore: false,
      hasPlayByPlay: false,
      hasWinProbChart: false,
      empiricalPacePossessions: null,
      homeShotQualityXgProxy: null,
      awayShotQualityXgProxy: null,
      homeExpectedGoals: null,
      awayExpectedGoals: null,
      xgSource: null,
      basketballPlayByPlay: null,
      homeSuccessRate: null,
      awaySuccessRate: null,
      espnPreGameHomeWinProb: null,
      pickcenterBooks: []
    };
    if (Array.isArray(summaryJson.pickcenter) && summaryJson.pickcenter.length > 0) {
      out.pickcenterBooks = summaryJson.pickcenter.slice();
    }
    if (Array.isArray(summaryJson.winprobability) && summaryJson.winprobability.length > 0) {
      out.hasWinProbChart = true;
      const tick = summaryJson.winprobability.find(t => t && Number.isFinite(Number(t.homeWinPercentage)));
      let v = tick ? Number(tick.homeWinPercentage) : null;
      if (v !== null && v > 1 && v <= 100) v = v / 100;
      if (v !== null && v >= 0 && v <= 1) out.espnPreGameHomeWinProb = v;
    }
    const headerComp = summaryJson.header?.competitions?.[0] || summaryJson.header?.competition || null;
    const competitors = Array.isArray(headerComp?.competitors) ? headerComp.competitors : [];
    const homeComp = competitors.find(c => c && c.homeAway === "home");
    const awayComp = competitors.find(c => c && c.homeAway === "away");
    const teams = summaryJson.boxscore && Array.isArray(summaryJson.boxscore.teams) ? summaryJson.boxscore.teams : [];
    const teamIdOf = (entry) => (entry && entry.team && entry.team.id !== null && entry.team.id !== undefined) ? String(entry.team.id) : null;
    let homeId = homeComp?.team?.id !== null && homeComp?.team?.id !== undefined ? String(homeComp.team.id) : null;
    let awayId = awayComp?.team?.id !== null && awayComp?.team?.id !== undefined ? String(awayComp.team.id) : null;
    const homeEntry = (homeId && teams.find(t => teamIdOf(t) === homeId)) || teams[0] || null;
    const awayEntry = (awayId && teams.find(t => teamIdOf(t) === awayId)) || teams[1] || teams[0] || null;
    if (!homeId) homeId = teamIdOf(homeEntry);
    if (!awayId) awayId = teamIdOf(awayEntry);

    if (teams.length >= 2) {
      out.hasRichBoxscore = true;
      const parseStatMap = (teamEntry) => {
        const map = {};
        const statsArr = Array.isArray(teamEntry?.statistics) ? teamEntry.statistics : [];
        for (const st of statsArr) {
          if (!st) continue;
          const k = String(st.name || st.label || "").toLowerCase();
          if (!k) continue;
          const raw = String(st.displayValue ?? st.value ?? "");
          if (raw.includes("-") && /(fg|ft|3pt|fieldgoal|freethrow)/.test(k)) {
            const parts = raw.split("-").map(x => Number(x.trim()));
            if (parts.length >= 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
              map[k + "_made"] = parts[0];
              map[k + "_att"] = parts[1];
            }
          } else {
            const num = parseFloat(raw);
            if (Number.isFinite(num)) map[k] = num;
          }
        }
        return map;
      };
      const mHome = parseStatMap(homeEntry);
      const mAway = parseStatMap(awayEntry);
      if (s.includes("nba") || s.includes("basket") || s.includes("ncaab")) {
        const calcPoss = (m) => {
          const fga = Number(m["fieldgoalsmade-fieldgoalsattempted_att"] ?? m.fieldgoalattempts ?? m.fga ?? 0) || 0;
          const fta = Number(m["freethrowsmade-freethrowsattempted_att"] ?? m.freethrowattempts ?? m.fta ?? 0) || 0;
          const orb = Number(m.offensiverebounds ?? m.offensiverebounds ?? m.oreb ?? 0) || 0;
          const tov = Number(m.turnovers ?? m.to ?? 0) || 0;
          if (!(fga > 0)) return null;
          const poss = 0.96 * (fga + tov + 0.44 * fta - orb);
          return poss > 0 ? poss : null;
        };
        const p0 = calcPoss(mHome), p1 = calcPoss(mAway);
        if (p0 !== null && p1 !== null) out.empiricalPacePossessions = 0.5 * (p0 + p1);
      } else if (s.includes("soccer") || s.includes("epl") || s.includes("mls") || s.includes("ucl")) {
        const calcXgProxy = (m) => {
          const shots = Number(m.totalshots ?? m.shots ?? 0) || 0;
          const sot = Number(m.shotsontarget ?? m.shotsongoal ?? 0) || 0;
          const corners = Number(m.woncorners ?? m.corners ?? 0) || 0;
          const offTarget = Math.max(0, shots - sot);
          return (sot > 0 || shots > 0) ? Number((0.31 * sot + 0.045 * offTarget + 0.025 * corners).toFixed(3)) : null;
        };
        out.homeShotQualityXgProxy = calcXgProxy(mHome);
        out.awayShotQualityXgProxy = calcXgProxy(mAway);
        // Prefer real ESPN expected-goals (xG) when the boxscore supplies it.
        const findActualXg = (m) => {
          for (const key of Object.keys(m || {})) {
            if (/(expectedgoals|expected_goals|xg)/.test(key) && !/against|allowed|prevented/.test(key)) {
              const v = Number(m[key]);
              if (Number.isFinite(v) && v >= 0) return v;
            }
          }
          return null;
        };
        const xgH = findActualXg(mHome), xgA = findActualXg(mAway);
        if (xgH !== null && xgA !== null) {
          out.homeExpectedGoals = Number(xgH.toFixed(2));
          out.awayExpectedGoals = Number(xgA.toFixed(2));
          out.xgSource = "ESPN boxscore";
        }
      }
    }

    const plays = Array.isArray(summaryJson.plays) ? summaryJson.plays : [];
    if (plays.length > 10) {
      out.hasPlayByPlay = true;
      let hSucc = 0, hTot = 0, aSucc = 0, aTot = 0;
      for (const p of plays) {
        if (!p || typeof p !== "object") continue;
        const yardsRaw = Number(p.statYardage);
        const hasYards = p.statYardage !== null && p.statYardage !== undefined && p.statYardage !== "" && Number.isFinite(yardsRaw);
        const scoring = Boolean(p.scoringPlay);
        if (!hasYards && !scoring) continue;
        const down = Number(p.start && p.start.down) || 1;
        const dist = Number(p.start && p.start.distance) || 10;
        const needed = down === 1 ? 0.45 * dist : (down === 2 ? 0.60 * dist : dist);
        const success = (scoring || (hasYards && yardsRaw >= needed)) ? 1 : 0;
        const tId = p.team && p.team.id !== null && p.team.id !== undefined ? String(p.team.id) : null;
        if (tId && homeId && tId === homeId) { hTot += 1; hSucc += success; }
        else if (tId && awayId && tId === awayId) { aTot += 1; aSucc += success; }
      }
      if (hTot >= 10) out.homeSuccessRate = hSucc / hTot;
      if (aTot >= 10) out.awaySuccessRate = aSucc / aTot;
    }
    // Basketball play-by-play: possessions, pace and points per possession from real plays.
    if ((s.includes("basket") || s.includes("nba") || s.includes("ncaab")) && plays.length >= 3) {
      let possH = 0, possA = 0, lastSide = null, transitions = 0, scoringPlays = 0, matched = 0;
      for (const p of plays) {
        if (!p || typeof p !== "object") continue;
        const tId = p.team && p.team.id !== null && p.team.id !== undefined ? String(p.team.id) : null;
        const isHome = Boolean(tId && homeId && tId === homeId);
        const isAway = Boolean(tId && awayId && tId === awayId);
        if (!isHome && !isAway) continue;
        matched++;
        const sideNow = isHome ? "H" : "A";
        if (lastSide && lastSide !== sideNow) {
          if (lastSide === "H") possH++; else possA++;
          transitions++;
        }
        lastSide = sideNow;
        if (p.scoringPlay) scoringPlays++;
      }
      if (lastSide === "H") possH++; else if (lastSide === "A") possA++;
      const scoreOf = (c) => {
        const v = Number(c && (c.score?.value ?? c.score?.displayValue ?? c.score));
        return Number.isFinite(v) ? v : null;
      };
      const finalHome = scoreOf(homeComp), finalAway = scoreOf(awayComp);
      if (matched >= 3 && (possH + possA) > 0) {
        const pace = (possH + possA) / 2;
        out.basketballPlayByPlay = {
          plays: matched,
          possessionsHome: possH,
          possessionsAway: possA,
          pacePossessions: Number(pace.toFixed(1)),
          transitionChanges: transitions,
          scoringPlays,
          pointsHome: finalHome,
          pointsAway: finalAway,
          pppHome: finalHome !== null && possH > 0 ? Number((finalHome / possH).toFixed(3)) : null,
          pppAway: finalAway !== null && possA > 0 ? Number((finalAway / possA).toFixed(3)) : null,
          source: "ESPN summary plays"
        };
        if (out.empiricalPacePossessions === null) out.empiricalPacePossessions = Number(pace.toFixed(1));
      }
    }
    return out;
  }

  async function recordSummaryMetrics(eventId, summaryJson, sport = "") {
    if (!eventId) return null;
    const features = extractAdvancedSummaryFeatures(summaryJson, sport);
    if (!features) return null;
    const row = {
      eventId: String(eventId),
      sport: String(sport || summaryJson?.header?.competitions?.[0]?.sport?.slug || "unknown").toLowerCase(),
      capturedAtMs: Date.now(),
      features
    };
    PIT_SUMMARY_MEMORY.set(row.eventId, row);
    if (PIT_SUMMARY_MEMORY.size > 500) {
      const oldestKey = PIT_SUMMARY_MEMORY.keys().next().value;
      if (oldestKey !== undefined) PIT_SUMMARY_MEMORY.delete(oldestKey);
    }
    const db = await openPitDatabase();
    if (db) {
      await new Promise((resolve) => {
        try {
          const tx = db.transaction(["summary_metrics"], "readwrite");
          tx.objectStore("summary_metrics").put(row);
          tx.oncomplete = () => resolve();
          tx.onerror = () => resolve();
          tx.onabort = () => resolve();
        } catch (_) { resolve(); }
      });
    }
    return features;
  }

  async function getSummaryMetrics(eventId) {
    const idStr = String(eventId || "");
    if (!idStr) return null;
    const mem = PIT_SUMMARY_MEMORY.get(idStr);
    if (mem) return mem;
    const db = await openPitDatabase();
    if (db) {
      const row = await new Promise((resolve) => {
        try {
          const tx = db.transaction(["summary_metrics"], "readonly");
          const req = tx.objectStore("summary_metrics").get(idStr);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch (_) { resolve(null); }
      });
      if (row) {
        PIT_SUMMARY_MEMORY.set(idStr, row);
        if (PIT_SUMMARY_MEMORY.size > 500) {
          const oldestKey = PIT_SUMMARY_MEMORY.keys().next().value;
          if (oldestKey !== undefined) PIT_SUMMARY_MEMORY.delete(oldestKey);
        }
        return row;
      }
    }
    return null;
  }

  /**
   * Read back point-in-time summary features for completed games that do not
   * carry them (for example, rows loaded from the older cache schema).
   */
  async function hydrateSummaryMetrics(games) {
    const list = Array.isArray(games) ? games : [];
    let hydrated = 0;
    await Promise.all(list.map(async (g) => {
      if (!g || typeof g !== "object" || !g.completed) return;
      if (g.advancedSummary && typeof g.advancedSummary === "object") { hydrated++; return; }
      const id = g.espnEventId || g.id;
      if (!id) return;
      let row = null;
      try { row = await getSummaryMetrics(id); } catch (_) { row = null; }
      if (!row) return;
      const features = row.features && typeof row.features === "object" ? row.features : row;
      if (!features || typeof features !== "object") return;
      if (row.sport && g.sport && String(row.sport).toLowerCase() !== String(g.sport).toLowerCase()) return;
      g.advancedSummary = features;
      g.advancedSummarySource = "pit-summary-store-readback";
      hydrated++;
    }));
    return hydrated;
  }

  if (typeof globalThis !== "undefined") {
    globalThis.DashboardPitStore = {
      recordPointInTimeOddsSnapshot,
      getEventPitTrajectory,
      extractAdvancedSummaryFeatures,
      recordSummaryMetrics,
      getSummaryMetrics,
      hydrateSummaryMetrics,
      getClvArchiveRows,
      exportClvArchive,
      importClvArchive,
      flushClvArchive
    };
  }

  return Object.freeze({
    configure,
    recordPointInTimeOddsSnapshot,
    getEventPitTrajectory,
    extractAdvancedSummaryFeatures,
    recordSummaryMetrics,
    getSummaryMetrics,
    hydrateSummaryMetrics,
    getClvArchiveRows,
    exportClvArchive,
    importClvArchive,
    flushClvArchive,
    recordClientOddsSnapshots,
    computeSnapshotClv,
    getClientClvSummary,
    getClientClvRecords,
    computeSharpClv,
    fetchTextWithTimeout,
    resolveCacheTtlForUrl,
    parseSimpleCsv,
    extractBetBetterArray,
    parseBetBetterFairOdds,
    parseBetBetterSelection,
    parseBetBetterProps,
    fetchBetBetterFeeds,
    getPeriodScaleFactor,
    mapPrizePicksLeagueToSport,
    parsePrizePicksProjectionsAsync,
    fetchPrizePicksLiveViaProxy,
    openCacheDb,
    sanitizeForIdb,
    idbWritePayload,
    idbReadPayload,
    idbClearPayload,
    idbReadSbrSnapshot,
    idbWriteSbrSnapshot,
    idbClearSbrSnapshot,
    dedupeGamesList,
    dedupePropsList,
    dedupeProvidersList,
    dedupeFuturesList,
    sanitizeCachedGame,
    sanitizeCachedProp,
    sanitizeCachedBetBetterPrediction,
    hydrateSettingsFromCache,
    getDataSettingsKey,
    getSecretStorageKey,
    redactDataSettings,
    persistDataSettings,
    persistSecureSecrets,
    queueSecretPersistence,
    hydrateSecureSecrets,
    hydrateDataSettingsFromStorage,
    flushPendingIdbWrite,
    flushDataCache,
    loadDurableLedger,
    saveDataCache,
    loadDataCache,
    clearDataCache,
    updateCacheUi
  });
});
