/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-state.js — Dashboard State Defaults, Constants & Pure Helpers (UMD)
 *
 * Developer Notes:
 * - Extracted from app-ui.js. Owns the initial state object, sport/league
 *   configuration, BetBetter feed constants and formatting/sorting helpers.
 * - Returns live state plus helpers; no DOM listeners or engine calls live here.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiState = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const CACHE_KEY = "apexquant_espn_dashboard_v3";
  const SHORT_CACHE_TTL_MS = 30000;
  const ESPN_SCOREBOARD_LIMIT = 200;
  const NEON_CFG = (typeof globalThis !== "undefined" && globalThis.__NEON_CONFIG__) || (typeof window !== "undefined" && window.__NEON_CONFIG__) || {};
  const DEFAULT_SHARPFEED_URL = String(NEON_CFG.sharpfeedUrl || "https://br-damp-sun-bngcps21-sharpfeed.compute.c-10.us-east-2.aws.neon.tech").replace(/\/+$/, "");
  const DEFAULT_SPORTSDATAVERSE_URL = String(NEON_CFG.sportsdataverseUrl || "https://br-damp-sun-bngcps21-sportsdataverse.compute.c-10.us-east-2.aws.neon.tech").replace(/\/+$/, "");

  const SPORT_CONFIG = {
    basketball: { sport: "basketball", league: "nba", label: "NBA", badge: "NBA" },
    football:   { sport: "football",   league: "nfl", label: "NFL", badge: "NFL" },
    hockey:     { sport: "hockey",     league: "nhl", label: "NHL", badge: "NHL" },
    baseball:   { sport: "baseball",   league: "mlb", label: "MLB", badge: "MLB" },
    soccer:     { sport: "soccer",     league: "eng.1", label: "EPL", badge: "EPL" },
    tennis:     { sport: "tennis",     league: "atp", label: "ATP", badge: "ATP" },
    mma:        { sport: "mma",        league: "ufc", label: "UFC", badge: "UFC" },
    boxing:     { sport: "boxing",     league: "boxing", label: "Boxing", badge: "BOX" },
    golf:       { sport: "golf",       league: "pga", label: "PGA", badge: "PGA" },
    racing:     { sport: "racing",     league: "f1",  label: "F1",  badge: "F1" },
    esports:    { sport: "esports",    league: "lol", label: "Esports", badge: "ESP" }
  };

  const ALL_ESPN_LEAGUES = [
    { sportCat: "basketball", sport: "basketball", league: "nba", label: "NBA" },
    { sportCat: "basketball", sport: "basketball", league: "wnba", label: "WNBA" },
    { sportCat: "basketball", sport: "basketball", league: "mens-college-basketball", label: "NCAAB" },
    { sportCat: "basketball", sport: "basketball", league: "womens-college-basketball", label: "NCAAW" },
    { sportCat: "football", sport: "football", league: "nfl", label: "NFL" },
    { sportCat: "football", sport: "football", league: "college-football", label: "NCAAF" },
    { sportCat: "hockey", sport: "hockey", league: "nhl", label: "NHL" },
    { sportCat: "baseball", sport: "baseball", league: "mlb", label: "MLB" },
    { sportCat: "soccer", sport: "soccer", league: "eng.1", label: "EPL" },
    { sportCat: "soccer", sport: "soccer", league: "uefa.champions", label: "UCL" },
    { sportCat: "soccer", sport: "soccer", league: "uefa.europa", label: "UEL" },
    { sportCat: "soccer", sport: "soccer", league: "uefa.europa.conf", label: "UECL" },
    { sportCat: "soccer", sport: "soccer", league: "uefa.nations", label: "UNL" },
    { sportCat: "soccer", sport: "soccer", league: "esp.1", label: "La Liga" },
    { sportCat: "soccer", sport: "soccer", league: "ger.1", label: "Bundesliga" },
    { sportCat: "soccer", sport: "soccer", league: "ita.1", label: "Serie A" },
    { sportCat: "soccer", sport: "soccer", league: "fra.1", label: "Ligue 1" },
    { sportCat: "soccer", sport: "soccer", league: "usa.1", label: "MLS" },
    { sportCat: "soccer", sport: "soccer", league: "mex.1", label: "Liga MX" },
    { sportCat: "tennis", sport: "tennis", league: "atp", label: "ATP" },
    { sportCat: "tennis", sport: "tennis", league: "wta", label: "WTA" },
    { sportCat: "mma", sport: "mma", league: "ufc", label: "UFC" },
    { sportCat: "golf", sport: "golf", league: "pga", label: "PGA" },
    { sportCat: "golf", sport: "golf", league: "lpga", label: "LPGA" },
    { sportCat: "racing", sport: "racing", league: "f1", label: "F1" },
    { sportCat: "racing", sport: "racing", league: "nascar-premier", label: "NASCAR" },
    { sportCat: "esports", sport: "esports", league: "lol", label: "Esports" }
  ];

  const KNOWN_ESPN_ATHLETE_IDS = {
    "jaysontatum": { id: "4065648", sport: "basketball", league: "nba" },
    "giannisantetokounmpo": { id: "3032977", sport: "basketball", league: "nba" },
    "lebronjames": { id: "1966", sport: "basketball", league: "nba" },
    "nikolajokic": { id: "3112335", sport: "basketball", league: "nba" },
    "joshallen": { id: "3918298", sport: "football", league: "nfl" },
    "patrickmahomes": { id: "3139477", sport: "football", league: "nfl" },
    "connormcdavid": { id: "3895074", sport: "hockey", league: "nhl" },
    "austonmatthews": { id: "4024123", sport: "hockey", league: "nhl" },
    "aaronjudge": { id: "33192", sport: "baseball", league: "mlb" },
    "shoheiohtani": { id: "39832", sport: "baseball", league: "mlb" },
    "bukayosaka": { id: "4331777", sport: "soccer", league: "eng.1" },
    "colepalmer": { id: "4585948", sport: "soccer", league: "eng.1" }
  };

  const BETBETTER_BASE = "https://betbetter.world";
  const BETBETTER_LEAGUES = [
    { path: "afl", sportCat: "football", league: "AFL" },
    { path: "mlb", sportCat: "baseball", league: "MLB" },
    { path: "nba", sportCat: "basketball", league: "NBA" },
    { path: "nfl", sportCat: "football", league: "NFL" },
    { path: "nhl", sportCat: "hockey", league: "NHL" },
    { path: "ncaaf", sportCat: "football", league: "NCAAF" },
    { path: "nrl", sportCat: "football", league: "NRL" },
    { path: "ufc", sportCat: "mma", league: "UFC" },
    { path: "wnba", sportCat: "basketball", label: "WNBA", league: "WNBA" },
    { path: "cricket", sportCat: "other", league: "Cricket" },
    { path: "tennis/atp", sportCat: "tennis", league: "ATP" },
    { path: "tennis/wta", sportCat: "tennis", league: "WTA" },
    { path: "soccer/epl", sportCat: "soccer", league: "EPL" },
    { path: "soccer/la-liga", sportCat: "soccer", league: "La Liga" },
    { path: "soccer/serie-a", sportCat: "soccer", league: "Serie A" },
    { path: "soccer/bundesliga", sportCat: "soccer", league: "Bundesliga" },
    { path: "soccer/ligue-1", sportCat: "soccer", league: "Ligue 1" },
    { path: "soccer/world-cup", sportCat: "soccer", league: "World Cup" }
  ];
  const BETBETTER_SPORTS = [
    { path: "afl", sportCat: "football", label: "AFL" },
    { path: "mlb", sportCat: "baseball", label: "MLB" },
    { path: "nba", sportCat: "basketball", label: "NBA" },
    { path: "nfl", sportCat: "football", label: "NFL" },
    { path: "nhl", sportCat: "hockey", label: "NHL" },
    { path: "ncaaf", sportCat: "football", label: "NCAAF" },
    { path: "ncaab", sportCat: "basketball", label: "NCAAB" },
    { path: "nrl", sportCat: "football", label: "NRL" },
    { path: "cricket", sportCat: "other", label: "Cricket" },
    { path: "wnba", sportCat: "basketball", label: "WNBA" },
    { path: "soccer", sportCat: "soccer", label: "SOCCER" }
  ];

  function createInitialState() {
    return {
      activeTab: "markets",
      propsEvalDeferred: false,
      propsEvalVersion: "props-eval-v4",
      cachedPropsEvalVersion: null,
      intelSection: "market",
      intelExplain: null,
      intelAnalytics: null,
      intelShadowResult: null,
      intelQuota: null,
      intelNotifyEnabled: false,
      liveEdgeByGame: {},
      watchlist: [],
      _lastEvaluatedMarkets: [],
      _archiveRecords: [],
      sportCat: "all",
      leagueFilter: "ALL",
      terminalVisible: false,
      syncPhase: "IDLE",
      theme: (() => { try { return localStorage.getItem("sports_analytics_theme") === "light" ? "light" : "dark"; } catch (_) { return "dark"; } })(),
      lang: (() => { try { return localStorage.getItem("sa_dashboard_lang") || "en"; } catch (_) { return "en"; } })(),
      mobileView: Boolean(typeof window !== "undefined" && window.__FORCE_MOBILE_VIEW__) || (() => { try { return localStorage.getItem("sa_mobile_view") === "1"; } catch (_) { return false; } })(),
      viewMode: (() => { try { const v = localStorage.getItem("sa_view_mode"); return (v === "simple" || v === "analyst" || v === "quant" || v === "pro") ? (v === "pro" ? "quant" : v) : "analyst"; } catch (_) { return "analyst"; } })(),
      scores: [],
      props: [],
      betBetterProps: [],
      betLedger: [],
      lastIdbBytes: 0,
      providers: [],
      futures: [],
      terminalLogs: [],
      dataSource: "Initializing",
      providerSync: {
        espnSite: { status: "idle", detail: "Idle" },
        espnCore: { status: "idle", detail: "Idle" },
        espnStats: { status: "idle", detail: "Idle" },
        betbetter: { status: "idle", detail: "Idle" },
        sbrWorker: { status: "idle", detail: "Render worker · public SBR feed" },
        sharpFeed: { status: "idle", detail: "Neon Sharp Feed" },
        sportsdataverse: { status: "idle", detail: "Idle · snapshot first" },
        propsEval: { status: "idle", detail: "Local fallback" }
      },
      sharpClvSample: null,
      sharpFeed: null,
      syncHealth: { checkedAt: 0, worker: null, dataverse: null, sbrSyncedAt: 0, sbrResult: null },
      secretLocks: {},
      dataverseClvSample: null,
      betBetterRankings: [],
      betBetterPredictions: [],
      golfTournaments: [],
      standings: [],
      teamHistory: {},
      leagueStats: {},
      news: [],
      slowFeedCache: {},
      selectedGolfTournamentId: null,
      calendarDateFilter: "ALL",
      calendarStatusFilter: "ALL",
      calendarSearch: "",
      recapSearch: "",
      standingsLeagueFilter: "ALL",
      golfSearch: "",
      golfSort: "winProb",
      lastUpdated: 0,
      autoRefreshTimer: null,
      autoRefreshOn: false,
      settings: { bbWeight: 0.15, kellyMult: 0.25, minEdge: -100 },
      dataSettings: {
        enableEspnSite: true,
        enableEspnCore: true,
        enableEspnStats: true,
        enableBetBetter: true,
        enablePrizePicks: true,
        enableSbr: true,
        enableSharpFeed: true,
        sharpFeedUrl: DEFAULT_SHARPFEED_URL,
        enableSportsdataverse: true,
        sportsdataverseUrl: DEFAULT_SPORTSDATAVERSE_URL,
        sportsdataverseFallbackUrl: "https://sportsdataverse-py.georginaluna503.workers.dev",
        sportsdataverseToken: "",
        cacheTtlMin: 15,
        autoRefreshSec: 60,
        espnLookbackDays: 3,
        espnUpcomingDays: 7,
        maxConcurrency: 6,
        requestTimeoutMs: 12000,
        sbrEndpoint: (window.SbrOdds && window.SbrOdds.DEFAULT_ENDPOINT) || "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service",
        sbrWorkerUrl: (window.SbrOdds && window.SbrOdds.WORKER_DEFAULT_URL) || "https://sportsdata-render-worker.onrender.com",
        sbrProxyUrl: "https://sportsdata-render-worker.onrender.com/sbr",
        sbrProxyToken: "",
        minEvPct: 1.5,
        minWinProbPct: 52.5,
        strongHitRatePct: 60,
        mcTrials: Number(window.SportModels?.DEFAULT_MC_TRIALS) || 2000,
        betBetterBaseUrl: "https://betbetter.world",
        corsProxyUrl: "",
        archiveRetention: { maxAgeDays: 180, maxRecords: 5000 },
        archiveAutoPrune: true
      },
      calibrationMode: "ESPN",
      backtestResults: null,
      pregameSnapshots: {},
      marketSteamHistory: {},
      researchAudit: null,
      filters: { marketSearch: "", oddsLeague: "ALL", playingSoonOnly: false, minWinProb: 0, maxEvPct: "", teamOu: "ALL", sourcePreview: "ESPN_SITE", propSearch: "", propSignal: "ALL", propMarket: "ALL", propBook: "ALL", propPaperMode: true, propQueue: "PLAYABLE", propTier: "ALL", propEvent: "ALL", propTeam: "ALL", propGroup: "none", propOdds: "ALL", sportsbook: "PRIMARY", sortMarkets: "TIME_ASC", sortProps: "TIME_ASC", bbSearch: "", bbType: "ALL", bbSignal: "ALL" },
      propsSummary: null,
      _frozenPropSnapshotCount: (() => { try { return Number(localStorage.getItem("sa_prop_clv_count")) || 0; } catch (_) { return 0; } })(),
      hidePinnacleOdds: (() => { try { return typeof localStorage !== "undefined" && localStorage.getItem("sa_hide_pinnacle_odds_explicit") === "1" && localStorage.getItem("sa_hide_pinnacle_odds") === "1"; } catch (_) { return false; } })(),
      propsPage: 1,
      propsPageSize: 200,
      showAllMarkets: false,
      ppImportHideBar: false,
      tableSort: {
        markets: { col: null, dir: "desc" },
        props: { col: "time", dir: "asc" },
        odds: { col: "time", dir: "asc" },
        futures: { col: "noVigProb", dir: "desc" },
        bbGames: { col: "time", dir: "asc" },
        bbProps: { col: "time", dir: "asc" },
        bbSrs: { col: "rating", dir: "desc" },
        sourcesEndpoints: { col: "source", dir: "asc" },
        backtestSport: { col: "roi", dir: "desc" },
        oddsModal: { col: "book", dir: "asc" },
        liveScores: { col: "time", dir: "asc" },
        playingSoon: { col: "startsIn", dir: "asc" }
      },
      liveAutoRefresh: true,
      liveLastUpdated: 0
    };
  }

  function escapeHtml(str = "") {
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function getSportEmoji(cat) {
    return cat === "all" ? "ALL" : (SPORT_CONFIG[cat]?.badge || "ALL");
  }
  function fmtOdds(o) {
    if (o === null || o === undefined || o === "") return "—";
    const n = Number(o);
    if (!Number.isFinite(n) || n === 0) return "—";
    if (n === -100 || n === 100) return "+100";
    return n > 0 ? `+${n}` : `${n}`;
  }
  function fmtSpread(s) {
    if (s === null || s === undefined || s === "") return "—";
    const n = Number(s);
    if (!Number.isFinite(n)) return "—";
    if (Math.abs(n) < 1e-6) return "PK";
    return n > 0 ? `+${n}` : `${n}`;
  }
  function parseOddsSortable(v) {
    if (v === null || v === undefined || v === "") return NaN;
    if (typeof v === "string" && /\b(EVEN|PK)\b/i.test(v)) return 100;
    const n = Number(String(v).trim().replace(/^\+/, ""));
    return (Number.isFinite(n) && n !== 0) ? n : NaN;
  }
  function cmpNullableOdds(a, b, dir) {
    const na = parseOddsSortable(a), nb = parseOddsSortable(b);
    const fa = Number.isFinite(na), fb = Number.isFinite(nb);
    if (!fa && !fb) return 0;
    if (!fa) return 1;
    if (!fb) return -1;
    return dir * (na - nb);
  }
  function cmpNullableNum(a, b, dir) {
    const na = (a === null || a === undefined || a === "") ? NaN : Number(a);
    const nb = (b === null || b === undefined || b === "") ? NaN : Number(b);
    const fa = Number.isFinite(na), fb = Number.isFinite(nb);
    if (!fa && !fb) return 0;
    if (!fa) return 1;
    if (!fb) return -1;
    return dir * (na - nb);
  }
  function parseSafeDate(ts, isoStr = "") {
    if (Number.isFinite(Number(ts)) && Number(ts) > 0) return new Date(Number(ts));
    const s = String(isoStr || "").trim();
    if (!s) return null;
    const norm = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00` : s;
    const d = new Date(norm);
    return isNaN(d.getTime()) ? null : d;
  }
  function getGameTimeMs(g, fallback = Number.MAX_SAFE_INTEGER) {
    const ts = Number(g?.startTimestamp);
    if (Number.isFinite(ts) && ts > 0) return ts < 1e12 ? ts * 1000 : ts;
    let raw = g?.dateIso || g?.commence_time || g?.start_time || g?.gameTimeUtc || g?.game_time_utc || g?.startTimeUtc || g?.game_time || g?.date_time || g?.date || g?.gameDateTime;
    if (!raw && g?.date_utc) {
      const tm = String(g.time_utc || "").trim();
      raw = `${g.date_utc}T${tm ? (tm.length <= 5 ? `${tm}:00` : tm) : "12:00:00"}Z`;
    }
    if (raw && raw !== "Upcoming" && raw !== "Date TBD") {
      if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw < 1e12 ? raw * 1000 : raw;
      const s = String(raw).trim();
      if (/^\d{10,13}$/.test(s)) {
        const n = Number(s);
        return n < 1e12 ? n * 1000 : n;
      }
      const norm = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T12:00:00` : s.replace(" · ", " ");
      const parsed = Date.parse(norm);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    return fallback;
  }
  const _fmtGameDateTimeCache = new Map();
  function fmtGameDateTime(ts, isoStr = "", fallbackStatus = "") {
    const cacheKey = `${ts ?? ""}|${isoStr ?? ""}|${fallbackStatus ?? ""}`;
    const hit = _fmtGameDateTimeCache.get(cacheKey);
    if (hit !== undefined) return hit;
    const d = parseSafeDate(ts, isoStr);
    let out;
    if (!d) out = fallbackStatus || "Date TBD";
    else {
      const datePart = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
      const timePart = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
      out = `${datePart} · ${timePart}`;
    }
    if (_fmtGameDateTimeCache.size > 2500) _fmtGameDateTimeCache.clear();
    _fmtGameDateTimeCache.set(cacheKey, out);
    return out;
  }
  function debounce(fn, delayMs = 100) {
    let timer = null;
    return function(...args) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; fn.apply(this, args); }, delayMs);
    };
  }
  function yyyymmddOffset(daysOffset = 0) {
    const d = new Date(Date.now() + daysOffset * 86400000);
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  }

  function createStateTools() {
    return Object.freeze({
      state: createInitialState(),
      CACHE_KEY,
      SHORT_CACHE_TTL_MS,
      ESPN_SCOREBOARD_LIMIT,
      SPORT_CONFIG,
      ALL_ESPN_LEAGUES,
      KNOWN_ESPN_ATHLETE_IDS,
      BETBETTER_BASE,
      BETBETTER_LEAGUES,
      BETBETTER_SPORTS,
      escapeHtml,
      getSportEmoji,
      fmtOdds,
      fmtSpread,
      parseOddsSortable,
      cmpNullableOdds,
      cmpNullableNum,
      parseSafeDate,
      getGameTimeMs,
      fmtGameDateTime,
      debounce,
      yyyymmddOffset
    });
  }

  return Object.freeze({ createStateTools });
});
