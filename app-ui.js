/* ═══════════════════════════════════════════════════════════════════════
 * app-ui.js — Dashboard State, ESPN/Feed Sync & UI Event Orchestration
 *
 * Developer Notes:
 * - Architecture: Owns `state`, localStorage/IndexedDB cache, ESPN/odds feed
 *   polling, modal wiring, and tab routing (`tab-ledger` included).
 *   View rendering is delegated to AppRenderers (`app-renderers.js`), i18n to
 *   DashboardI18n (`dashboard-i18n.js`), and Bet Ledger actions/import/export
 *   to LedgerController (`ledger-controller.js`).
 * - Invariants: Never wipe cached ESPN props when liveProps.length === 0;
 *   preserve null EV/edge/odds (render as "—", never "+0.0%").
 * ═══════════════════════════════════════════════════════════════════════ */
(() => {
  "use strict";

  /* ───────────────────────────────────────────────────────────────
   * 1. APPLICATION STATE & CLIENT-SIDE CACHE
   * ─────────────────────────────────────────────────────────────── */
  const CACHE_KEY = "apexquant_espn_dashboard_v3";

  const SPORT_CONFIG = {
    basketball: { sport: "basketball", league: "nba", label: "NBA", emoji: "🏀" },
    football:   { sport: "football",   league: "nfl", label: "NFL", emoji: "🏈" },
    hockey:     { sport: "hockey",     league: "nhl", label: "NHL", emoji: "🏒" },
    baseball:   { sport: "baseball",   league: "mlb", label: "MLB", emoji: "⚾" },
    soccer:     { sport: "soccer",     league: "eng.1", label: "EPL", emoji: "⚽" },
    tennis:     { sport: "tennis",     league: "atp", label: "ATP", emoji: "🎾" },
    mma:        { sport: "mma",        league: "ufc", label: "UFC", emoji: "🥋" },
    boxing:     { sport: "boxing",     league: "boxing", label: "Boxing", emoji: "🥊" },
    golf:       { sport: "golf",       league: "pga", label: "PGA", emoji: "⛳" },
    racing:     { sport: "racing",     league: "f1",  label: "F1",  emoji: "🏎️" },
    esports:    { sport: "esports",    league: "lol", label: "Esports", emoji: "🎮" }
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

  function getSportEmoji(cat) {
    return cat === "all" ? "🏆" : (SPORT_CONFIG[cat]?.emoji || "🏆");
  }
  function renderProviderSyncBadge() {
    const el = document.getElementById("providerSyncBadge");
    if (!el) return;
    const ps = state.providerSync;
    const chip = (label, item) => {
      const cls = item.status === "ok"
        ? "text-emerald-400"
        : item.status === "warn"
          ? "text-amber-400"
          : item.status === "syncing"
            ? "text-sky-400"
            : "text-slate-400";
      const dot = item.status === "ok" ? "●" : item.status === "warn" ? "○" : item.status === "syncing" ? "◌" : "·";
      return `<span class="${cls}" title="${escapeHtml(label)}: ${escapeHtml(item.detail)}">${dot} ${escapeHtml(label)}: ${escapeHtml(item.detail)}</span>`;
    };
    const espnLoadedLeagues = new Set((state.scores || []).filter(g => /ESPN/i.test(String(g.source || ""))).map(g => `${g.sport}:${g.espnLeague || g.league}`)).size;
    const espnFallbackPct = Math.min(100, Math.round((espnLoadedLeagues / Math.max(1, ALL_ESPN_LEAGUES.length)) * 100));
    const espnItem = (ps.espnSite?.detail && /%/.test(ps.espnSite.detail)) ? ps.espnSite : { status: espnLoadedLeagues > 0 ? "ok" : (ps.espnSite?.status || "idle"), detail: `${espnFallbackPct}% (${espnLoadedLeagues}/${ALL_ESPN_LEAGUES.length})` };
    const hasBbCached = (state.betBetterRankings?.length || 0) > 0 || (state.betBetterProps?.length || 0) > 0 || (state.betBetterPredictions?.length || 0) > 0;
    const bbItem = (ps.betbetter?.detail && /%/.test(ps.betbetter.detail)) ? ps.betbetter : { status: hasBbCached ? "ok" : "warn", detail: hasBbCached ? `Cached (${state.betBetterRankings?.length || 0} SRS)` : "0% (ESPN Fallback)" };
    el.innerHTML = [
      chip("ESPN", espnItem),
      chip("Core v2", ps.espnCore),
      chip("Stats", ps.espnStats),
      chip("BetBetter", bbItem)
    ].join('<span class="text-slate-600"> | </span>');
  }

  function setSyncStatus(mode, text) {
    const dot = document.getElementById("syncStatusDot");
    const lbl = document.getElementById("syncStatusText");
    if (!dot || !lbl) return;
    dot.className = mode === "syncing"
      ? "h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse"
      : mode === "ok"
        ? "h-1.5 w-1.5 rounded-full bg-emerald-400"
        : mode === "warn"
          ? "h-1.5 w-1.5 rounded-full bg-rose-400"
          : "h-1.5 w-1.5 rounded-full bg-slate-400";
    lbl.textContent = text;
  }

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

  const state = {
    activeTab: "markets",
    sportCat: "all",
    leagueFilter: "ALL",
    terminalVisible: true,
    theme: (() => { try { return localStorage.getItem("sports_analytics_theme") === "light" ? "light" : "dark"; } catch (_) { return "dark"; } })(),
    lang: (() => { try { return localStorage.getItem("sa_dashboard_lang") || "en"; } catch (_) { return "en"; } })(),
    mobileView: Boolean(typeof window !== "undefined" && window.__FORCE_MOBILE_VIEW__) || (() => { try { return localStorage.getItem("sa_mobile_view") === "1"; } catch (_) { return false; } })(),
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
      betbetter: { status: "idle", detail: "Idle" }
    },
    betBetterRankings: [],
    betBetterPredictions: [],
    golfTournaments: [],
    standings: [],
    teamHistory: {},
    leagueStats: {},
    news: [],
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
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: {
      enableEspnSite: true,
      enableEspnCore: true,
      enableEspnStats: true,
      enableBetBetter: true,
      enablePrizePicks: true,
      cacheTtlMin: 15,
      autoRefreshSec: 60,
      espnLookbackDays: 3,
      espnUpcomingDays: 7,
      maxConcurrency: 8,
      requestTimeoutMs: 6500,
      minEvPct: 1.5,
      minWinProbPct: 52.5,
      strongHitRatePct: 60,
      mcTrials: 450,
      betBetterBaseUrl: "https://betbetter.world",
      corsProxyUrl: ""
    },
    calibrationMode: "ESPN",
    backtestResults: null,
    pregameSnapshots: {},
    filters: { marketSearch: "", playingSoonOnly: false, teamOu: "ALL", sourcePreview: "ESPN_SITE", propSearch: "", propSignal: "ALL", propMarket: "ALL", propBook: "ALL", sportsbook: "PRIMARY", sortMarkets: "TIME_ASC", sortProps: "TIME_ASC", bbSearch: "", bbType: "ALL", bbSignal: "ALL" },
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


  let activeOddsModalGameId = null;
  const parseOddsSortable = (v) => {
    if (v === null || v === undefined || v === "") return NaN;
    if (typeof v === "string" && /\b(EVEN|PK)\b/i.test(v)) return 100;
    const n = Number(String(v).trim().replace(/^\+/, ""));
    return (Number.isFinite(n) && n !== 0) ? n : NaN;
  };
  const cmpNullableOdds = (a, b, dir) => {
    const na = parseOddsSortable(a), nb = parseOddsSortable(b);
    const fa = Number.isFinite(na), fb = Number.isFinite(nb);
    if (!fa && !fb) return 0;
    if (!fa) return 1;
    if (!fb) return -1;
    return dir * (na - nb);
  };
  const cmpNullableNum = (a, b, dir) => {
    const na = (a === null || a === undefined || a === "") ? NaN : Number(a);
    const nb = (b === null || b === undefined || b === "") ? NaN : Number(b);
    const fa = Number.isFinite(na), fb = Number.isFinite(nb);
    if (!fa && !fb) return 0;
    if (!fa) return 1;
    if (!fb) return -1;
    return dir * (na - nb);
  };

  /* ───────────────────────────────────────────────────────────────
   * 2. VERBOSE DATA RETRIEVAL TERMINAL & HELPERS
   * ─────────────────────────────────────────────────────────────── */
  function escapeHtml(str = "") {
    return String(str).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  let _termLogSeq = 0;
  let _termRafId = null;
  function logTerminal(tag, message, level = "info") {
    const ts = new Date().toLocaleTimeString("en-US", { hour12: false });
    state.terminalLogs.push({ seq: ++_termLogSeq, ts, tag, message, level });
    if (state.terminalLogs.length > 200) state.terminalLogs.shift();
    if (!_termRafId && typeof requestAnimationFrame === "function") {
      _termRafId = requestAnimationFrame(() => { _termRafId = null; renderTerminal(); });
    } else if (typeof requestAnimationFrame !== "function") {
      renderTerminal();
    }
  }
  function logMath(msg, level = "info") { logTerminal("ENGINE", msg, level); }
  function setTerminalProgress(pct, label = "", active = true) {
    const wrap = document.getElementById("terminalProgressWrap");
    const bar = document.getElementById("terminalProgressBar");
    const lbl = document.getElementById("terminalProgressLabel");
    const pctEl = document.getElementById("terminalProgressPct");
    if (!wrap) return;
    if (!active) { wrap.classList.add("hidden"); return; }
    wrap.classList.remove("hidden");
    const c = Math.max(0, Math.min(100, Math.round(pct)));
    if (bar) bar.style.width = `${c}%`;
    if (lbl && label) lbl.textContent = label;
    if (pctEl) pctEl.textContent = `${c}%`;
    if (c >= 100) setTimeout(() => wrap.classList.add("hidden"), 1500);
  }
  let _lastRenderedTermSeq = 0;
  function renderTerminal(forceReset = false) {
    const box = document.getElementById("terminalOutput");
    if (!box) return;
    if (forceReset || !state.terminalLogs.length) {
      box.innerHTML = "";
      _lastRenderedTermSeq = 0;
    }
    const tagColors = {
      REQ: "bg-sky-500/20 text-sky-300",
      RES: "bg-indigo-500/20 text-indigo-300",
      PARSE: "bg-emerald-500/20 text-emerald-300",
      CACHE: "bg-amber-500/20 text-amber-300",
      ENGINE: "bg-purple-500/20 text-purple-300",
      WARN: "bg-rose-500/20 text-rose-300"
    };
    const newEntries = state.terminalLogs.filter(e => (e.seq || 0) > _lastRenderedTermSeq);
    if (!newEntries.length) return;
    const frag = document.createDocumentFragment();
    for (const entry of newEntries) {
      const cls = tagColors[entry.tag] || (entry.level === "warn" ? tagColors.WARN : "bg-slate-800 text-slate-300");
      const div = document.createElement("div");
      div.className = "break-words";
      div.innerHTML = `<span class="text-slate-500">${escapeHtml(entry.ts)}</span> <span class="rounded px-1 py-0.5 text-[10px] font-bold ${cls}">${escapeHtml(entry.tag)}</span> <span class="text-slate-200">${escapeHtml(entry.message)}</span>`;
      frag.appendChild(div);
      _lastRenderedTermSeq = entry.seq || _lastRenderedTermSeq;
    }
    box.appendChild(frag);
    while (box.childElementCount > 200) box.removeChild(box.firstElementChild);
    box.scrollTop = box.scrollHeight;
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
    const raw = g?.dateIso || g?.commence_time || g?.start_time || g?.game_time || g?.date_time || g?.date || g?.gameDateTime;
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
  function fmtGameDateTime(ts, isoStr = "", fallbackStatus = "") {
    const d = parseSafeDate(ts, isoStr);
    if (!d) return fallbackStatus || "Date TBD";
    const datePart = d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
    const timePart = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    return `${datePart} · ${timePart}`;
  }

  // Configure & bind modularized QuantEngine and EspnHistoricalOdds
  const QE = window.QuantEngine;
  const EHO = window.EspnHistoricalOdds;
  QE.configure({
    getState: () => state,
    log: (tag, msg, level) => logTerminal(tag, msg, level),
    fmtGameDateTime: (ts, isoStr, fallbackStatus) => fmtGameDateTime(ts, isoStr, fallbackStatus),
    dedupeGamesList: (list) => dedupeGamesList(list)
  });
  EHO.configure({
    getState: () => state,
    SPORT_CONFIG,
    ALL_ESPN_LEAGUES,
    KNOWN_ESPN_ATHLETE_IDS,
    SPORT_PYTH_EXP: { baseball: 1.83, hockey: 2.05, basketball: 13.91, football: 2.37, soccer: 1.35, tennis: 2.0, mma: 2.0, boxing: 2.0, golf: 2.0, racing: 2.0, esports: 2.0, other: 2.0 },
    log: (tag, msg, level) => logTerminal(tag, msg, level),
    setProgress: (pct, label, active) => setTerminalProgress(pct, label, active),
    renderProviderSyncBadge: () => renderProviderSyncBadge(),
    saveDataCache: () => saveDataCache(),
    renderAll: () => renderAll(),
    dedupeGamesList: (list) => dedupeGamesList(list),
    yyyymmddOffset: (d) => yyyymmddOffset(d),
    parseOddsSortable: (v) => parseOddsSortable(v)
  });

  const {
    ratingStore, LruMap, clamp, clampProb, safeLogit, normalCDF, probit,
    canonicalTeamKey, normalizeTeamKey, canonicalPlayerKey, normalizePlayerStatKey,
    parseStatNumericValue, teamsMatchFuzzy, getStatDispersionCV, getLeagueScoringBaseline,
    parseRecordWinPct, parseAmericanOdds, impliedProb, decimalFromAmerican, probToAmerican,
    noVigMultiWay, noVigTwoWay, shinNoVig, blendLogitProbability, expectedValue,
    kellyFraction, quantKellySizing, solvePortfolioKelly, getEloState,
    recordPlayerStatSample, getPlayerStatProfile, rebuildSpforgeAgg,
    buildTeamAndPropFeatureStore, getTeamFeature, getEmpiricalWeights,
    calibrateProbability, getEmpiricalBinConfidence, runEspnCalibration,
    seedRatingsFromGames, resetEngine, prepareEngine, buildScoreLookupIndex,
    findGameInIndex, isGameConcluded, isPropGameConcluded, resolveGameTimeForProp,
    buildEvaluatedProps, evaluateAllProps, pickSportsbookLineForGame, evaluateAllMatchups, evaluateGolfTournament
  } = QE;

  const {
    isValidHttpUrl, shortJsonCache, fetchJsonWithTimeout, mapWithConcurrency,
    fetchEspnProviders, fetchEspnEventOdds, fetchEspnPropBets, fetchEspnFutures,
    parseEspnScoreboard, parseEspnBoxScoreJson, parseEspnTeamBoxStatsJson, rebuildTeamInjuriesFromStore,
    parseEspnSummaryInjuriesAndLineups, parseEspnLeagueInjuriesJson,
    refreshEspnSinglePlayer, refreshAllTrackedPlayers,
    runEspnWalkForwardBacktest, fetchEspnHistoricalBacktest, parseEspnGolfTournaments, fetchEspnStandings,
    fetchEspnScoreboardWithFallback, fetchEspnGameSummaryWithFallback, fetchEspnCoreCalendar,
    fetchEspnTeams, fetchEspnTeamHistory, fetchEspnLeagueStatistics, fetchEspnLeaders, fetchEspnNowNews
  } = EHO;

  const ESPN_PAGE_LIMIT = 50;
  const ESPN_CORE_PER_PAGE = 100;
  const ESPN_SCOREBOARD_LIMIT = 200;
  const SHORT_CACHE_TTL_MS = 30000;

  function debounce(fn, delayMs = 100) {
    let timer = null;
    return function(...args) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { timer = null; fn.apply(this, args); }, delayMs);
    };
  }
  /* ───────────────────────────────────────────────────────────────
   * 5B. BETBETTER MODELING API (https://betbetter.world)
   * ─────────────────────────────────────────────────────────────── */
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


  const DF = window.DataFeeds;
  DF.configure({
    getState: () => state,
    CACHE_KEY,
    SPORT_CONFIG,
    BETBETTER_BASE,
    BETBETTER_LEAGUES,
    BETBETTER_SPORTS,
    SHORT_CACHE_TTL_MS,
    getQE: () => QE,
    getEHO: () => EHO,
    log: (tag, msg, level) => logTerminal(tag, msg, level),
    renderProviderSyncBadge: () => renderProviderSyncBadge(),
    renderAll: () => renderAll(),
    setSyncStatus: (mode, text) => setSyncStatus(mode, text),
    syncDataSettingsForm: () => syncDataSettingsForm(),
    initDashboardData: (forceRefresh) => initDashboardData(forceRefresh),
    resetUiState: () => { liveCountdownSec = 60; activeOddsModalGameId = null; }
  });

  const {
    fetchTextWithTimeout, parseSimpleCsv, extractBetBetterArray, parseBetBetterFairOdds,
    parseBetBetterSelection, parseBetBetterProps, fetchBetBetterFeeds,
    getPeriodScaleFactor, mapPrizePicksLeagueToSport,
    parsePrizePicksProjectionsAsync, fetchPrizePicksLiveViaProxy, openCacheDb, sanitizeForIdb, idbWritePayload,
    idbReadPayload, idbClearPayload, dedupeGamesList, dedupePropsList, dedupeProvidersList,
    dedupeFuturesList, sanitizeCachedGame, sanitizeCachedProp, hydrateSettingsFromCache,
    flushPendingIdbWrite, saveDataCache, loadDataCache, clearDataCache, updateCacheUi, recordClientOddsSnapshots, getClientClvSummary
  } = DF;
  /* ───────────────────────────────────────────────────────────────
   * 9. LIVE ESPN REFRESH PIPELINE (TODAY + YESTERDAY FOR CALIBRATION)
   * ─────────────────────────────────────────────────────────────── */
  function yyyymmddOffset(daysOffset = 0) {
    const d = new Date(Date.now() + daysOffset * 86400000);
    return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  }


  const AR = (typeof window !== "undefined" && window.AppRenderers) ? window.AppRenderers : {};
  if (typeof AR.configure === "function") {
    AR.configure({
      getState: () => state,
      getQE: () => QE,
      getEHO: () => EHO,
      getSportConfig: () => SPORT_CONFIG,
      getAllEspnLeagues: () => ALL_ESPN_LEAGUES,
      escapeHtml,
      fmtGameDateTime,
      fmtOdds,
      fmtSpread,
      getGameTimeMs,
      getSportEmoji,
      logTerminal,
      openOddsModalForGameId,
      parseSafeDate,
      cmpNullableNum,
      cmpNullableOdds,
      renderAll: () => renderAll()
    });
  }
  const isGameLive = (...a) => AR.isGameLive(...a);
  const isGamePlayingSoon = (...a) => AR.isGamePlayingSoon(...a);
  const renderMarketsTable = (...a) => AR.renderMarketsTable(...a);
  const renderPropMarketPills = (...a) => AR.renderPropMarketPills(...a);
  const renderPropsTable = (...a) => AR.renderPropsTable(...a);
  const renderBetLedger = (...a) => AR.renderBetLedger ? AR.renderBetLedger(...a) : null;
  const renderLiveScoresTab = (...a) => AR.renderLiveScoresTab(...a);
  const renderCalendarTab = (...a) => AR.renderCalendarTab(...a);
  const renderRecapAndStandingsTab = (...a) => AR.renderRecapAndStandingsTab(...a);
  const renderGolfTab = (...a) => AR.renderGolfTab(...a);
  const renderFuturesTab = (...a) => AR.renderFuturesTab(...a);
  const renderBetBetterPage = (...a) => AR.renderBetBetterPage(...a);
  const renderDataSourcesTab = (...a) => AR.renderDataSourcesTab(...a);
  const renderBacktestPanel = (...a) => AR.renderBacktestPanel(...a);
  const renderLab = (...a) => AR.renderLab(...a);
  const renderCharts = (...a) => AR.renderCharts(...a);

  let isRefreshing = false;
  function selectGamesForOddsEnrichment(scoresList) {
    const nowMs = Date.now();
    const activeUpcoming = (Array.isArray(scoresList) ? scoresList : [])
      .filter(g => !isGameConcluded(g) && /ESPN/i.test(String(g.source || "")))
      .sort((a, b) => {
        const la = isGameLive(a) ? 0 : 1, lb = isGameLive(b) ? 0 : 1;
        if (la !== lb) return la - lb;
        const ta = a.startTimestamp || Number.MAX_SAFE_INTEGER;
        const tb = b.startTimestamp || Number.MAX_SAFE_INTEGER;
        return ta - tb;
      });
    const perLeagueCount = new Map();
    const selected = [];
    for (const g of activeUpcoming) {
      const lgKey = `${g.sport}:${g.espnLeague || g.league}`;
      const isWithin24h = isGameLive(g) || (g.startTimestamp && (g.startTimestamp - nowMs) <= 24 * 3600 * 1000);
      const baseMax = /^(basketball|football|hockey|baseball)$/.test(g.sport) ? 24 : (g.sport === "soccer" ? 18 : 10);
      const maxPerLeague = isWithin24h ? Math.max(baseMax, 30) : (g.sport === "soccer" ? 18 : Math.min(baseMax, 10));
      const cnt = perLeagueCount.get(lgKey) || 0;
      if (cnt < maxPerLeague) { selected.push(g); perLeagueCount.set(lgKey, cnt + 1); }
    }
    return selected;
  }

  async function refreshFromEspn() {
    if (isRefreshing) return;
    isRefreshing = true;
    const btn = document.getElementById("btnRefreshData"), icon = document.getElementById("refreshIcon"), txt = document.getElementById("refreshBtnText");
    btn.disabled = true; icon.classList.add("animate-spin"); txt.textContent = "Refreshing...";
    setSyncStatus("syncing", "Syncing ESPN...");
    state.providerSync = {
      ...state.providerSync,
      espnSite: { status: "syncing", detail: "Fetching..." },
      espnCore: { status: "syncing", detail: "Fetching..." },
      espnStats: { status: "syncing", detail: "Pending..." }
    };
    renderProviderSyncBadge();
    try {

    const espnTargets = state.sportCat === "all" ? ALL_ESPN_LEAGUES : ALL_ESPN_LEAGUES.filter(l => l.sportCat === state.sportCat);
    setTerminalProgress(12, "Fetching ESPN scoreboards (today + next 7d upcoming & last 3d)...", true);
    const upDays = Math.max(1, Math.min(14, Number(state.dataSettings?.espnUpcomingDays) || 7));
    const backDays = Math.max(1, Math.min(7, Number(state.dataSettings?.espnLookbackDays) || 3));
    const calDates = [];
    for (let d = 1; d <= upDays; d++) calDates.push(yyyymmddOffset(d));
    for (let d = 1; d <= backDays; d++) calDates.push(yyyymmddOffset(-d));
    const fetchedGames = [];
    const fetchedGolfTournaments = [];
    let liveHits = 0;
    const scoreboardTasks = [];
    const uefaRange = `${yyyymmddOffset(-3)}-${yyyymmddOffset(45)}`;
    for (const cfg of espnTargets) {
      const base = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard`;
      scoreboardTasks.push({ cfg, url: `${base}?limit=${ESPN_SCOREBOARD_LIMIT}`, isToday: true });
      if (/^uefa\./.test(cfg.league)) {
        scoreboardTasks.push({ cfg, url: `${base}?dates=${uefaRange}&limit=${ESPN_SCOREBOARD_LIMIT}`, isToday: false });
      }
    }
    for (const d of calDates) {
      for (const cfg of espnTargets) {
        const base = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard`;
        scoreboardTasks.push({ cfg, url: `${base}?dates=${d}&limit=${ESPN_SCOREBOARD_LIMIT}`, isToday: false });
      }
    }
    const dsConc = Math.max(2, Math.min(12, Number(state.dataSettings?.maxConcurrency) || 8));
    const dsTimeout = Math.max(2000, Math.min(15000, Number(state.dataSettings?.requestTimeoutMs) || 6500));
    const calDateSet = new Set([yyyymmddOffset(0), ...calDates]);
    const extraCalendarTasks = [];
    const runScoreboardTask = async ({ cfg, url, isToday }) => {
      try {
        const json = (isToday && typeof fetchEspnScoreboardWithFallback === "function")
          ? await fetchEspnScoreboardWithFallback(cfg, { limit: ESPN_SCOREBOARD_LIMIT, timeoutMs: dsTimeout })
          : await fetchJsonWithTimeout(url, dsTimeout);
        const parsed = parseEspnScoreboard(json, cfg.sportCat, cfg.label, cfg.league);
        if (parsed.length) {
          fetchedGames.push(...parsed);
          if (isToday) liveHits++;
          logTerminal("PARSE", `${cfg.label} Scoreboard: ${parsed.length} games parsed.`);
        }
        if (cfg.sportCat === "golf" && typeof parseEspnGolfTournaments === "function") {
          const gTours = parseEspnGolfTournaments(json, cfg.sportCat, cfg.label, cfg.league);
          if (gTours.length) fetchedGolfTournaments.push(...gTours);
        }
        let rawCal = Array.isArray(json?.leagues?.[0]?.calendar) ? json.leagues[0].calendar : [];
        if (isToday && !rawCal.length && typeof fetchEspnCoreCalendar === "function") {
          rawCal = await fetchEspnCoreCalendar(cfg, dsTimeout);
        }
        if (isToday && Array.isArray(rawCal) && rawCal.length) {
          const todayKey = yyyymmddOffset(0);
          const nextCal = [];
          for (const rawDt of rawCal) {
            const startIso = typeof rawDt === "string" ? rawDt : (rawDt?.startDate || rawDt?.value || "");
            const endIso = typeof rawDt === "object" && rawDt?.endDate ? rawDt.endDate : startIso;
            const startYmd = startIso.slice(0, 10).replace(/-/g, "");
            const endYmd = endIso.slice(0, 10).replace(/-/g, "");
            const targetYmd = (/^\d{8}$/.test(startYmd) && startYmd < todayKey && /^\d{8}$/.test(endYmd) && endYmd >= todayKey) ? todayKey : startYmd;
            if (/^\d{8}$/.test(targetYmd) && targetYmd >= todayKey && !calDateSet.has(targetYmd)) {
              calDateSet.add(targetYmd);
              nextCal.push(targetYmd);
              if (nextCal.length >= 4) break;
            }
          }
          for (const ymd of nextCal) {
            extraCalendarTasks.push({ cfg, url: `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard?dates=${ymd}&limit=${ESPN_SCOREBOARD_LIMIT}` });
          }
        }
      } catch (err) {
        if (isToday) logTerminal("WARN", `${cfg.label} Scoreboard (${err.message}).`, "warn");
      }
    };
    const todayTasks = scoreboardTasks.filter(t => t.isToday);
    const otherDateTasks = scoreboardTasks.filter(t => !t.isToday);
    if (state.dataSettings.enableEspnSite) {
      await mapWithConcurrency(todayTasks, dsConc, runScoreboardTask);
      if (fetchedGames.length > 0) {
        const preservedToday = state.sportCat !== "all" ? (state.scores || []).filter(g => g.sport !== state.sportCat) : [];
        state.scores = dedupeGamesList([...fetchedGames, ...preservedToday]);
        state.dataSource = `Live ESPN (${liveHits} feeds)`;
        state.providerSync.espnSite = { status: "ok", detail: `${Math.round((liveHits / Math.max(1, espnTargets.length)) * 100)}% (${liveHits}/${espnTargets.length})` };
        seedRatingsFromGames(state.scores);
        recordClientOddsSnapshots(state.scores);
        renderProviderSyncBadge();
        renderAll();
        setSyncStatus("syncing", `Loaded ${state.scores.length} today's games — syncing upcoming...`);
      }
      await mapWithConcurrency(otherDateTasks, dsConc, runScoreboardTask);
    }
    if (state.dataSettings.enableEspnSite && extraCalendarTasks.length) {
      await mapWithConcurrency(extraCalendarTasks, dsConc, async ({ cfg, url }) => {
        try {
          const json = await fetchJsonWithTimeout(url, dsTimeout);
          const parsed = parseEspnScoreboard(json, cfg.sportCat, cfg.label, cfg.league);
          if (parsed.length) {
            fetchedGames.push(...parsed);
            logTerminal("PARSE", `${cfg.label} Next Matchday: ${parsed.length} games parsed.`);
          }
        } catch (_) {}
      });
    }
    const hasUclInFetched = fetchedGames.some(g => g.espnLeague === "uefa.champions" || g.league === "UCL");
    const uclRequested = espnTargets.some(c => c.league === "uefa.champions");
    if (!hasUclInFetched && uclRequested && state.dataSettings.enableEspnCore !== false) {
      try {
        const uclCoreUrl = `https://sports.core.api.espn.com/v2/sports/soccer/leagues/uefa.champions/events?dates=${yyyymmddOffset(-3)}-${yyyymmddOffset(30)}&limit=25`;
        const uclIdx = await fetchJsonWithTimeout(uclCoreUrl, dsTimeout);
        const refs = (uclIdx?.items || []).map(it => it?.$ref).filter(Boolean).slice(0, 18);
        await mapWithConcurrency(refs, 6, async (refUrl) => {
          try {
            const ev = await fetchJsonWithTimeout(refUrl, dsTimeout);
            const comp0 = ev?.competitions?.[0];
            if (comp0 && Array.isArray(comp0.competitors)) {
              await Promise.all(comp0.competitors.map(async (c) => {
                if (c?.team?.$ref && !c.team.displayName) {
                  try { c.team = await fetchJsonWithTimeout(c.team.$ref, dsTimeout); } catch (_) {}
                }
                if (c?.score?.$ref && c.score.value === undefined) {
                  try { c.score = await fetchJsonWithTimeout(c.score.$ref, dsTimeout); } catch (_) {}
                }
              }));
              if (comp0.status?.$ref && !comp0.status.type) {
                try { comp0.status = await fetchJsonWithTimeout(comp0.status.$ref, dsTimeout); } catch (_) {}
              }
              if (comp0.odds?.$ref) {
                try {
                  const oddsList = await fetchJsonWithTimeout(comp0.odds.$ref, dsTimeout);
                  const firstOddsRef = oddsList?.items?.[0]?.$ref;
                  if (firstOddsRef) {
                    const oObj = await fetchJsonWithTimeout(firstOddsRef, dsTimeout);
                    if (oObj) comp0.odds = [oObj];
                  } else if (Array.isArray(oddsList?.items) && oddsList.items.length) {
                    comp0.odds = oddsList.items;
                  }
                } catch (_) {}
              }
            }
            const parsed = parseEspnScoreboard({ events: [ev] }, "soccer", "UCL", "uefa.champions");
            if (parsed.length) fetchedGames.push(...parsed);
          } catch (_) {}
        });
      } catch (_) {}
    }

    const espnPct = Math.round((liveHits / Math.max(1, espnTargets.length)) * 100);
    state.providerSync.espnSite = liveHits > 0
      ? { status: "ok", detail: `${espnPct}% (${liveHits}/${espnTargets.length})` }
      : { status: "warn", detail: "0% (0 feeds)" };
    renderProviderSyncBadge();
    if (fetchedGames.length > 0) {
      const preservedGames = state.sportCat !== "all"
        ? (state.scores || []).filter(g => g.sport !== state.sportCat)
        : [];
      state.scores = dedupeGamesList([...fetchedGames, ...preservedGames]);
    }
    if (fetchedGolfTournaments.length > 0) {
      const byTour = new Map();
      for (const t of fetchedGolfTournaments) {
        const prev = byTour.get(t.id);
        if (!prev || (t.players?.length || 0) >= (prev.players?.length || 0)) byTour.set(t.id, t);
      }
      state.golfTournaments = Array.from(byTour.values());
    }
    state.dataSource = fetchedGames.length > 0
      ? `Live ESPN (${liveHits} feeds)`
      : (state.scores.length > 0 ? state.dataSource : "ESPN Offline (0 Live Events)");

    const gamesToEnrich = selectGamesForOddsEnrichment(state.scores);

    setTerminalProgress(45, "Fetching Core v2 moneylines, spreads & propBets...", true);
    const liveProps = [];
    await mapWithConcurrency(gamesToEnrich, 6, async (g) => {
      const cfg = {
        sport: g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport,
        league: g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase(),
        label: g.league
      };
      const bookOdds = await fetchEspnEventOdds(g, cfg);
      const discoveredPids = [];
      if (bookOdds.length) {
        g.allOdds = bookOdds;
        for (const b of bookOdds) if (b.providerId) discoveredPids.push(b.providerId);
        const primary = bookOdds.find(b => b.providerId === "58") || bookOdds[0];
        g.homeSpread = primary.spread; g.overUnder = primary.overUnder;
        g.homeMl = primary.homeMl; g.awayMl = primary.awayMl;
        g.openHomeMl = primary.openHomeMl ?? g.openHomeMl ?? null; g.openAwayMl = primary.openAwayMl ?? g.openAwayMl ?? null;
        g.openSpread = primary.openSpread ?? g.openSpread ?? null; g.openTotal = primary.openTotal ?? g.openTotal ?? null;
        g.closeHomeMl = primary.closeHomeMl ?? g.closeHomeMl ?? null; g.closeAwayMl = primary.closeAwayMl ?? g.closeAwayMl ?? null;
        g.closeSpread = primary.closeSpread ?? g.closeSpread ?? null; g.closeTotal = primary.closeTotal ?? g.closeTotal ?? null;
        g.homeSpreadOdds = primary.homeSpreadOdds; g.awaySpreadOdds = primary.awaySpreadOdds;
        g.bookName = primary.providerName;
      }
      const pidOrder = discoveredPids.length ? Array.from(new Set([...discoveredPids, "58", "41", "100"])) : ["58", "41", "100"];
      const [pb] = await Promise.all([
        state.dataSettings.enableEspnCore ? fetchEspnPropBets(g, cfg, pidOrder) : Promise.resolve([]),
        (typeof fetchEspnGameSummaryWithFallback === "function" ? fetchEspnGameSummaryWithFallback(g, cfg, dsTimeout) : fetchJsonWithTimeout(`https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/summary?event=${g.id}`, dsTimeout))
          .then(sumJson => {
            const count = parseEspnBoxScoreJson(sumJson, g.sport, cfg.label);
            if (typeof parseEspnTeamBoxStatsJson === "function") parseEspnTeamBoxStatsJson(sumJson, g.sport, cfg.label);
            const { injCount, lineupCount } = parseEspnSummaryInjuriesAndLineups(sumJson, g.sport);
            if (count > 0 || injCount > 0 || lineupCount > 0) {
              logTerminal("PARSE", `Summary ${g.away}@${g.home}: ${count} stats, ${injCount} injuries, ${lineupCount} starters.`);
            }
          })
          .catch(err => logTerminal("WARN", `Box Score ${g.id} skipped (${err.message}).`, "warn"))
      ]);
      liveProps.push(...pb);
    });

    if (liveProps.length > 0 || fetchedGames.length > 0) {
      const preservedMid = state.props.filter(p => (p.sportsbook === "PrizePicks" || p.sportsbook === "BetBetter") || (state.sportCat !== "all" && p.sport !== state.sportCat));
      if (state.dataSettings.enableEspnCore && liveProps.length > 0) {
        state.props = dedupePropsList([...liveProps, ...preservedMid]);
      }
      evaluateAllProps();
      renderAll();
    }
    // Parse box scores from most-recent completed ESPN games with a per-league quota
    const completedSorted = state.scores
      .filter(x => x.completed && /ESPN/i.test(String(x.source || "")))
      .sort((a, b) => (b.startTimestamp || 0) - (a.startTimestamp || 0));
    const compPerLeague = new Map();
    const completedToFetch = [];
    for (const g of completedSorted) {
      const lgKey = `${g.sport}:${g.espnLeague || g.league}`;
      const cnt = compPerLeague.get(lgKey) || 0;
      if (cnt < 3) {
        completedToFetch.push(g);
        compPerLeague.set(lgKey, cnt + 1);
      }
      if (completedToFetch.length >= 60) break;
    }
    // Run independent pipeline stages concurrently (completed box scores, league injuries, providers/futures, BetBetter)
    const liveProviders = [], liveFutures = [];
    await Promise.allSettled([
      mapWithConcurrency(completedToFetch, Math.min(6, dsConc), async (g) => {
        const sp = g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport;
        const lg = g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase();
        try {
          const sumJson = typeof fetchEspnGameSummaryWithFallback === "function" ? await fetchEspnGameSummaryWithFallback(g, { sport: sp, league: lg }, dsTimeout) : await fetchJsonWithTimeout(`https://site.api.espn.com/apis/site/v2/sports/${sp}/${lg}/summary?event=${g.id}`, dsTimeout);
          const count = parseEspnBoxScoreJson(sumJson, g.sport, g.league);
          const teamEffCount = typeof parseEspnTeamBoxStatsJson === "function" ? parseEspnTeamBoxStatsJson(sumJson, g.sport, g.league) : 0;
          if (count > 0 || teamEffCount > 0) logTerminal("PARSE", `Completed Box ${g.away}@${g.home}: ${count} player, ${teamEffCount} team stats extracted.`);
        } catch (_) {}
      }),
      (async () => {
        if (!state.dataSettings.enableEspnSite) return;
        const injTargets = espnTargets.filter(c => /^(basketball|football|hockey|baseball|soccer)$/.test(c.sportCat));
        let totalLeagueInj = 0;
        await mapWithConcurrency(injTargets, Math.min(6, dsConc), async (cfg) => {
          try {
            const injJson = await fetchJsonWithTimeout(`https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/injuries`, dsTimeout);
            totalLeagueInj += parseEspnLeagueInjuriesJson(injJson, cfg.sportCat);
          } catch (_) {}
        });
        if (totalLeagueInj > 0) logTerminal("PARSE", `League Injury Reports: ${totalLeagueInj} player statuses synced.`);
      })(),
      (async () => {
        if (!state.dataSettings.enableEspnCore) return;
        await mapWithConcurrency(espnTargets, Math.min(6, dsConc), async (cfg) => {
          const [provs, futs] = await Promise.all([fetchEspnProviders(cfg.sportCat, cfg), fetchEspnFutures(cfg.sportCat, cfg)]);
          liveProviders.push(...provs);
          liveFutures.push(...futs);
        });
      })(),
      fetchBetBetterFeeds({ log: true, evaluate: false }).catch(() => {}),
      (async () => {
        if (typeof fetchPrizePicksLiveViaProxy === "function") {
          const ppLive = await fetchPrizePicksLiveViaProxy(dsTimeout);
          if (Array.isArray(ppLive) && ppLive.length) {
            state.props = dedupePropsList([...ppLive, ...(state.props || [])]);
          }
        }
      })(),
      (async () => {
        if (typeof fetchEspnNowNews === "function") {
          const newsItems = await fetchEspnNowNews(12, dsTimeout);
          if (Array.isArray(newsItems) && newsItems.length) state.news = newsItems;
        }
      })(),
      (async () => {
        if (!state.dataSettings.enableEspnSite || typeof fetchEspnStandings !== "function") return;
        const stTargets = espnTargets.filter(c => /^(basketball|football|hockey|baseball|soccer)$/.test(c.sportCat)).slice(0, 12);
        const collected = [];
        await mapWithConcurrency(stTargets, Math.min(4, dsConc), async (cfg) => {
          try {
            const [rows, lgStats] = await Promise.all([
              fetchEspnStandings(cfg.sportCat, cfg),
              typeof fetchEspnLeagueStatistics === "function" ? fetchEspnLeagueStatistics(cfg, null, dsTimeout) : Promise.resolve([])
            ]);
            if (Array.isArray(rows) && rows.length) collected.push(...rows);
            if (Array.isArray(lgStats) && lgStats.length) {
              state.leagueStats[`${cfg.sportCat}:${cfg.league}`] = { updatedAt: Date.now(), categories: lgStats.slice(0, 8) };
            }
          } catch (_) {}
        });
        if (collected.length) {
          const prev = state.sportCat !== "all" ? (state.standings || []).filter(s => s.sport !== state.sportCat) : [];
          state.standings = [...collected, ...prev];
          logTerminal("PARSE", `Standings synced: ${collected.length} team rows.`);
        }
        if (typeof fetchEspnTeamHistory === "function" && gamesToEnrich.length) {
          const histTasks = [];
          const seenHist = new Set();
          for (const g of gamesToEnrich.slice(0, 10)) {
            const cfg = { sport: g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport, league: g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase() };
            for (const [tid, tname] of [[g.homeId, g.homeFull || g.home], [g.awayId, g.awayFull || g.away]]) {
              const hk = `${g.sport}:${canonicalTeamKey(tname)}`;
              if (tid && !state.teamHistory[hk] && !seenHist.has(hk)) {
                seenHist.add(hk);
                histTasks.push({ hk, cfg, tid });
              }
            }
            if (histTasks.length >= 12) break;
          }
          await mapWithConcurrency(histTasks, Math.min(4, dsConc), async ({ hk, cfg, tid }) => {
            const hJson = await fetchEspnTeamHistory(cfg.sport, cfg, tid, dsTimeout);
            const recStr = hJson?.team?.record?.items?.[0]?.summary || hJson?.record?.items?.[0]?.summary || "";
            const mRec = String(recStr).match(/(\d+)-(\d+)(?:-(\d+))?/);
            if (mRec) {
              const w = Number(mRec[1]), l = Number(mRec[2]), d = Number(mRec[3] || 0);
              const tot = Math.max(1, w + l + d);
              state.teamHistory[hk] = { winPct: (w + 0.5 * d) / tot, games: tot, summary: recStr, updatedAt: Date.now() };
            }
          });
        }
      })()
    ]);
    const coreBooksCount = liveProviders.length;
    const coreOddsGames = state.scores.filter(g => Array.isArray(g.allOdds) && g.allOdds.length && /ESPN/i.test(String(g.source || ""))).length;
    state.providerSync.espnCore = (coreBooksCount > 0 || coreOddsGames > 0 || liveProps.length > 0)
      ? { status: "ok", detail: `${coreBooksCount}B · ${liveProps.length}P` }
      : { status: "warn", detail: "0 lines" };
    if (liveProviders.length) state.providers = dedupeProvidersList([...liveProviders, ...(state.sportCat !== "all" ? (state.providers || []) : [])]);
    if (liveFutures.length) {
      const preservedFutures = state.sportCat !== "all" ? (state.futures || []).filter(f => f.sport !== state.sportCat) : [];
      state.futures = dedupeFuturesList([...liveFutures, ...preservedFutures]);
    }
    renderProviderSyncBadge();

    const preservedProps = state.props.filter(p => (p.sportsbook === "PrizePicks" || p.sportsbook === "BetBetter") || (state.sportCat !== "all" && p.sport !== state.sportCat));
    if (state.dataSettings.enableEspnCore && liveProps.length > 0) {
      state.props = dedupePropsList([...liveProps, ...preservedProps]);
    }
    if (state.dataSettings.enableEspnStats) await refreshAllTrackedPlayers(state.props);
    evaluateAllProps();
    buildTeamAndPropFeatureStore(state.scores, state.props);
    state.lastUpdated = Date.now();
    seedRatingsFromGames(state.scores);
    runEspnCalibration({ log: true });
    recordClientOddsSnapshots(state.scores);
    const clvSum = getClientClvSummary();
    if (clvSum.totalGames > 0) logTerminal("CLV", `Client snapshots: ${clvSum.totalGames}G tracked, ${clvSum.frozenClosingLines} closing lines frozen.`);
    if (typeof autoGradeBetLedger === "function") autoGradeBetLedger();
    saveDataCache();
    renderAll();

    setTerminalProgress(100, `ESPN Sync complete (${state.scores.length}G · ${state.props.length}P)`, true);
    setSyncStatus(state.scores.length > 0 ? "ok" : "warn", state.scores.length > 0 ? `Synced (${new Date().toLocaleTimeString()})` : "Sync: 0 live events");
    } catch (err) {
      logTerminal("WARN", `ESPN Sync error: ${err.message}`, "warn");
      setSyncStatus("warn", "Sync Error");
      setTerminalProgress(100, "Sync interrupted", true);
    } finally {
      btn.disabled = false; icon.classList.remove("animate-spin"); txt.textContent = "Refresh ESPN";
      isRefreshing = false;
    }
  }

  async function refreshOddsOnly() {
    if (isRefreshing) return;
    isRefreshing = true;
    const btn = document.getElementById("btnRefreshOdds"), txt = document.getElementById("refreshOddsText");
    if (btn) btn.disabled = true;
    if (txt) txt.textContent = "Refreshing Odds...";
    setSyncStatus("syncing", "Refreshing ML & Odds...");
    setTerminalProgress(15, "Refreshing ESPN Scoreboard & Core v2 ML/Odds...", true);
    try {
      const espnTargets = ALL_ESPN_LEAGUES;
      const freshGames = [];
      let liveHits = 0;
      const roUpDays = Math.max(1, Math.min(14, Number(state.dataSettings?.espnUpcomingDays) || 7));
      const roConc = Math.max(2, Math.min(12, Number(state.dataSettings?.maxConcurrency) || 8));
      const roTimeout = Math.max(2000, Math.min(15000, Number(state.dataSettings?.requestTimeoutMs) || 6500));
      const upcomingDates = [];
      for (let d = 1; d <= roUpDays; d++) upcomingDates.push(yyyymmddOffset(d));
      const oddsTasks = [];
      const roUefaRange = `${yyyymmddOffset(0)}-${yyyymmddOffset(45)}`;
      for (const cfg of espnTargets) {
        const base = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard`;
        oddsTasks.push({ cfg, url: `${base}?limit=${ESPN_SCOREBOARD_LIMIT}`, isToday: true });
        if (/^uefa\./.test(cfg.league)) {
          oddsTasks.push({ cfg, url: `${base}?dates=${roUefaRange}&limit=${ESPN_SCOREBOARD_LIMIT}`, isToday: false });
        }
      }
      for (const d of upcomingDates) {
        for (const cfg of espnTargets) {
          const base = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard`;
          oddsTasks.push({ cfg, url: `${base}?dates=${d}&limit=${ESPN_SCOREBOARD_LIMIT}`, isToday: false });
        }
      }
      const roGolfTours = [];
      if (state.dataSettings?.enableEspnSite !== false) await mapWithConcurrency(oddsTasks, roConc, async ({ cfg, url, isToday }) => {
        try {
          const json = (isToday && typeof fetchEspnScoreboardWithFallback === "function")
            ? await fetchEspnScoreboardWithFallback(cfg, { limit: ESPN_SCOREBOARD_LIMIT, timeoutMs: roTimeout })
            : await fetchJsonWithTimeout(url, roTimeout);
          const parsed = parseEspnScoreboard(json, cfg.sportCat, cfg.label, cfg.league);
          if (parsed.length) { freshGames.push(...parsed); if (isToday) liveHits++; }
          if (cfg.sportCat === "golf" && typeof parseEspnGolfTournaments === "function") {
            const gt = parseEspnGolfTournaments(json, cfg.sportCat, cfg.label, cfg.league);
            if (gt.length) roGolfTours.push(...gt);
          }
        } catch (_) {}
      });
      if (roGolfTours.length) {
        const byTour = new Map();
        for (const t of roGolfTours) {
          const prev = byTour.get(t.id);
          if (!prev || (t.players?.length || 0) >= (prev.players?.length || 0)) byTour.set(t.id, t);
        }
        state.golfTournaments = Array.from(byTour.values());
      }
      if (freshGames.length) {
        const preserved = state.scores.filter(g => isGameConcluded(g));
        state.scores = dedupeGamesList([...freshGames, ...preserved]);
      }
      setTerminalProgress(55, "Pulling multi-sportsbook lines (Core v2 /odds)...", true);
      const upcoming = selectGamesForOddsEnrichment(state.scores);
      let updatedBooks = 0;
      await mapWithConcurrency(upcoming, 6, async (g) => {
        const cfg = { sport: g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport, league: g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase(), label: g.league };
        const bookOdds = await fetchEspnEventOdds(g, cfg);
        if (bookOdds.length) {
          updatedBooks++;
          g.allOdds = bookOdds;
          const primary = bookOdds.find(b => b.providerId === "58") || bookOdds[0];
          g.homeSpread = primary.spread; g.overUnder = primary.overUnder;
          g.homeMl = primary.homeMl; g.awayMl = primary.awayMl;
          g.openHomeMl = primary.openHomeMl ?? g.openHomeMl ?? null; g.openAwayMl = primary.openAwayMl ?? g.openAwayMl ?? null;
          g.openSpread = primary.openSpread ?? g.openSpread ?? null; g.openTotal = primary.openTotal ?? g.openTotal ?? null;
          g.closeHomeMl = primary.closeHomeMl ?? g.closeHomeMl ?? null; g.closeAwayMl = primary.closeAwayMl ?? g.closeAwayMl ?? null;
          g.closeSpread = primary.closeSpread ?? g.closeSpread ?? null; g.closeTotal = primary.closeTotal ?? g.closeTotal ?? null;
          g.homeSpreadOdds = primary.homeSpreadOdds; g.awaySpreadOdds = primary.awaySpreadOdds;
          g.bookName = primary.providerName;
        }
      });
      state.lastUpdated = Date.now();
      if (liveHits > 0) {
        state.dataSource = `Live ESPN (${liveHits} feeds)`;
        state.providerSync.espnSite = { status: "ok", detail: `${liveHits} feeds` };
      }
      if (updatedBooks > 0) {
        state.providerSync.espnCore = { status: "ok", detail: `${state.providers.length}B · ${updatedBooks}G` };
      }
      evaluateAllProps();
      buildTeamAndPropFeatureStore(state.scores, state.props);
      seedRatingsFromGames(state.scores);
      runEspnCalibration({ log: true });
      recordClientOddsSnapshots(state.scores);
      if (typeof autoGradeBetLedger === "function") autoGradeBetLedger();
      renderProviderSyncBadge();
      saveDataCache();
      renderAll();
      setTerminalProgress(100, `ML & Odds refreshed (${liveHits} feeds · ${updatedBooks} games)`, true);
      setSyncStatus("ok", `Odds Updated (${new Date().toLocaleTimeString()})`);
      logTerminal("PARSE", `ML & Odds refresh complete: ${liveHits} scoreboards, ${updatedBooks} multi-book odds lines.`);
    } finally {
      if (btn) btn.disabled = false;
      if (txt) txt.textContent = "Refresh ML & Odds";
      isRefreshing = false;
    }
  }

  async function initDashboardData(forceRefresh = false) {
    let hasCache = false;
    if (!forceRefresh) {
      const idbData = await idbReadPayload();
      if (idbData && (idbData.scores?.length || idbData.props?.length || idbData.standings?.length || idbData.betBetterRankings?.length)) {
        state.scores = Array.isArray(idbData.scores) ? dedupeGamesList(idbData.scores.map(sanitizeCachedGame).filter(Boolean)) : [];
        state.props = Array.isArray(idbData.props) ? dedupePropsList(idbData.props.map(sanitizeCachedProp).filter(Boolean)) : [];
        state.betBetterProps = Array.isArray(idbData.betBetterProps) ? dedupePropsList(idbData.betBetterProps.map(sanitizeCachedProp).filter(Boolean)) : [];
        if (state.betBetterProps.length) state.props = dedupePropsList([...(state.props || []).filter(p => p.sportsbook !== "BetBetter"), ...state.betBetterProps]);
        hydrateSettingsFromCache(idbData);
        if (idbData.pregameSnapshots && typeof idbData.pregameSnapshots === "object") state.pregameSnapshots = idbData.pregameSnapshots;
        if (Array.isArray(idbData.betLedger)) state.betLedger = idbData.betLedger;
        if (idbData.backtestResults) state.backtestResults = idbData.backtestResults;
        state.providers = Array.isArray(idbData.providers) ? idbData.providers : [];
        state.futures = Array.isArray(idbData.futures) ? idbData.futures : [];
        state.betBetterRankings = Array.isArray(idbData.betBetterRankings) ? idbData.betBetterRankings : [];
        state.betBetterPredictions = Array.isArray(idbData.betBetterPredictions) ? idbData.betBetterPredictions : [];
        state.golfTournaments = Array.isArray(idbData.golfTournaments) ? idbData.golfTournaments : [];
        state.standings = Array.isArray(idbData.standings) ? idbData.standings : [];
        state.teamHistory = (idbData.teamHistory && typeof idbData.teamHistory === "object") ? idbData.teamHistory : {};
        state.leagueStats = (idbData.leagueStats && typeof idbData.leagueStats === "object") ? idbData.leagueStats : {};
        state.news = Array.isArray(idbData.news) ? idbData.news : [];
        if (idbData.calibration && typeof idbData.calibration === "object") {
          if (idbData.calibration.probCal) ratingStore.calibration.probCal = idbData.calibration.probCal;
          if (idbData.calibration.bySport) ratingStore.calibration.bySport = idbData.calibration.bySport;
          if (idbData.calibration.sigmaBySport) ratingStore.calibration.sigmaBySport = idbData.calibration.sigmaBySport;
        }
        if (idbData.dcParams && typeof idbData.dcParams === "object") {
          ratingStore.dcParams = {};
          for (const [sp, dc] of Object.entries(idbData.dcParams)) {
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
        for (const r of state.betBetterRankings) {
          if (r?.sportCat && r?.team && Number.isFinite(r.rating)) {
            ratingStore.betBetterSrs.set(`${r.sportCat}:${String(r.league || "").toUpperCase()}:${canonicalTeamKey(r.team)}`, r);
            if (!ratingStore.betBetterSrs.has(`${r.sportCat}:${canonicalTeamKey(r.team)}`)) ratingStore.betBetterSrs.set(`${r.sportCat}:${canonicalTeamKey(r.team)}`, r);
          }
        }
        state.lastUpdated = idbData.savedAt || Date.now();
        state.dataSource = (idbData.dataSource || "IndexedDB").replace(/\s*\(IndexedDB\)$/, "") + " (IndexedDB)";
        if (Array.isArray(idbData.playerStats)) {
          ratingStore.playerStats.clear();
          for (const kv of idbData.playerStats) if (Array.isArray(kv) && kv[0] && kv[1]) ratingStore.playerStats.set(kv[0], kv[1]);
          if (Array.isArray(idbData.injuries)) {
            ratingStore.injuries.clear();
            for (const [k, v] of idbData.injuries) ratingStore.injuries.set(k, v);
            rebuildTeamInjuriesFromStore();
          }
          if (Array.isArray(idbData.lineups)) {
            ratingStore.lineups.clear();
            for (const [k, v] of idbData.lineups) ratingStore.lineups.set(k, v);
          }
          if (Array.isArray(idbData.teamEfficiency)) {
            if (!ratingStore.teamEfficiency) ratingStore.teamEfficiency = new Map();
            ratingStore.teamEfficiency.clear();
            for (const [k, v] of idbData.teamEfficiency) ratingStore.teamEfficiency.set(k, v);
          }
          rebuildSpforgeAgg();
        }
        hasCache = true;
        logTerminal("CACHE", `Hydrated ${state.scores.length} games & ${state.props.length} props from IndexedDB.`);
      } else {
        hasCache = loadDataCache();
      }
    }
    if (!hasCache) {
      state.scores = [];
      state.props = [];
      state.providers = [];
      state.futures = [];
      state.dataSource = "Connecting to ESPN API...";
      state.lastUpdated = Date.now();
      renderAll();
      await refreshFromEspn();
      return;
    }
    evaluateAllProps();
    buildTeamAndPropFeatureStore(state.scores, state.props);
    seedRatingsFromGames(state.scores);
    runEspnCalibration({ log: false });
    const bookSel = document.getElementById("filterPropBook");
    if (bookSel) {
      const existingOpts = new Set(Array.from(bookSel.options).map(o => o.value));
      for (const p of state.props) {
        if (p?.sportsbook && !existingOpts.has(p.sportsbook)) {
          const opt = document.createElement("option");
          opt.value = p.sportsbook; opt.textContent = p.sportsbook;
          bookSel.appendChild(opt);
          existingOpts.add(p.sportsbook);
        }
      }
    }
    renderAll();
    // Always sync live ESPN APIs at launch after hydrating cache for instant first paint
    refreshFromEspn();
  }

  /* ───────────────────────────────────────────────────────────────
   * 10. RENDERING
   * ─────────────────────────────────────────────────────────────── */
  function fmtOdds(o) { if (o === null || o === undefined || o === "") return "—"; const n = Number(o); return (!Number.isFinite(n) || n === 0) ? "—" : (n > 0 ? `+${n}` : `${n}`); }
  function fmtSpread(s) { if (s === null || s === undefined || s === "") return "—"; const n = Number(s); if (!Number.isFinite(n)) return "—"; if (Math.abs(n) < 1e-6) return "PK"; return n > 0 ? `+${n}` : `${n}`; }


  const _I18N = (typeof window !== "undefined" && window.DashboardI18n) ? window.DashboardI18n : null;
  function applyDashboardLanguage(lang = state.lang) {
    if (_I18N?.applyDashboardLanguage) return _I18N.applyDashboardLanguage(lang, (c) => { state.lang = c; });
  }

  function renderCalibrationKpis() {
    const cal = ratingStore.calibration.probCal || {};
    const calScopeLabel = cal.evaluationScope === "out-of-sample-chronological-holdout" ? "OOS" : (cal.evaluationScope === "in-sample-not-held-out" ? "In-sample" : "Baseline");
    const brier = cal.brierCal === null || cal.brierCal === undefined ? null : Number(cal.brierCal);
    const ece = cal.eceCal === null || cal.eceCal === undefined ? null : Number(cal.eceCal);
    const brierEl = document.getElementById("kpiBrier");
    if (brierEl) brierEl.textContent = Number.isFinite(brier) ? brier.toFixed(4) : "—";
    const eceEl = document.getElementById("kpiEce");
    if (eceEl) eceEl.textContent = Number.isFinite(ece) ? `${cal.sourceLabel || "Baseline"} · ${calScopeLabel} · ECE ${(ece * 100).toFixed(1)}%` : "ECE: —";
  }

  function renderAll() {
    document.querySelectorAll(".sport-pill").forEach(btn => {
      const active = btn.dataset.sport === state.sportCat;
      btn.className = active
        ? "sport-pill shrink-0 whitespace-nowrap rounded-full bg-[#A8C7FA] px-3 py-1.5 text-[#062E6F] text-xs font-semibold transition"
        : "sport-pill shrink-0 whitespace-nowrap rounded-full bg-[#282A31] px-3 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-slate-800 hover:text-white";
    });
    const leagueBox = document.getElementById("leaguePills");
    if (leagueBox) {
      const visibleLeagues = state.sportCat === "all" ? ALL_ESPN_LEAGUES : ALL_ESPN_LEAGUES.filter(l => l.sportCat === state.sportCat);
      const btns = [{ label: "ALL", text: "All Leagues" }, ...visibleLeagues.map(l => ({ label: l.label, text: l.label }))];
      const golfStatPill = state.sportCat === "golf"
        ? `<button type="button" id="btnSubbarGolfStats" class="rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition ${state.activeTab === "golf" ? "bg-emerald-500 text-slate-950" : "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40 hover:bg-emerald-500/30"}">⛳ Golf Stats &amp; Sim</button>`
        : "";
      leagueBox.innerHTML = golfStatPill + btns.map(b => {
        const active = state.leagueFilter === b.label;
        return `<button type="button" data-league="${escapeHtml(b.label)}" class="league-pill rounded px-2 py-0.5 text-[11px] font-semibold transition ${active ? "bg-indigo-500 text-white" : "bg-slate-800/70 text-slate-400 hover:bg-slate-800 hover:text-slate-200"}">${escapeHtml(b.text)}</button>`;
      }).join("");
    }
    document.querySelectorAll(".nav-tab").forEach(btn => {
      const active = btn.dataset.tab === state.activeTab;
      btn.className = active
        ? "nav-tab shrink-0 whitespace-nowrap rounded-md bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white shadow-sm transition"
        : "nav-tab shrink-0 whitespace-nowrap rounded-md px-3 py-1.5 text-xs font-medium text-slate-400 transition hover:text-slate-200";
    });
    document.querySelectorAll("#mobileBottomNav [data-mobile-tab]").forEach(btn => {
      const active = btn.dataset.mobileTab === state.activeTab;
      btn.classList.toggle("text-sky-300", active);
      btn.classList.toggle("text-slate-300", !active);
    });
    ["live", "markets", "props", "betbetter", "calendar", "recap", "golf", "futures", "lab", "ledger", "sources"].forEach(t => document.getElementById(`tab-${t}`)?.classList.toggle("hidden", state.activeTab !== t));

    const emojiEl = document.getElementById("sportEmojiBox");
    if (emojiEl) emojiEl.textContent = getSportEmoji(state.sportCat);
    const mwEl = document.getElementById("inputModelWeight");
    if (mwEl) { mwEl.value = String(Math.round(state.settings.bbWeight * 100)); document.getElementById("lblModelWeight").textContent = `${mwEl.value}%`; }
    const kmEl = document.getElementById("inputKellyMult");
    if (kmEl) { kmEl.value = String(Math.round(state.settings.kellyMult * 100)); const lblKm = document.getElementById("lblKellyMult"); if (lblKm) lblKm.textContent = `${(Number.isFinite(Number(state.settings?.kellyMult)) ? Number(state.settings.kellyMult) : 0.25).toFixed(2)}x`; }
    const meEl = document.getElementById("selectMinEdge");
    if (meEl && meEl.value !== String(state.settings.minEdge)) meEl.value = String(state.settings.minEdge);
    const sbEl = document.getElementById("selectSportsbook");
    if (sbEl && state.filters.sportsbook && sbEl.value !== state.filters.sportsbook) sbEl.value = state.filters.sportsbook;
    document.getElementById("dataTerminalPanel")?.classList.toggle("hidden", !state.terminalVisible);
    document.getElementById("toggleTerminalLabel").textContent = state.terminalVisible ? "Hide Terminal" : "Show Terminal";
    document.getElementById("dataSourceBadge").textContent = state.dataSource;
    renderProviderSyncBadge();
    document.getElementById("statusMessage").textContent =
      `Showing ${state.sportCat === "all" ? "all 11 sports" : SPORT_CONFIG[state.sportCat]?.label || state.sportCat} · Last synced ${new Date(state.lastUpdated || Date.now()).toLocaleTimeString()}`;

    const evaluatedMarkets = evaluateAllMatchups();
    const filteredMarkets = evaluatedMarkets.filter(m => {
      if (state.sportCat !== "all" && m.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(m.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      if (state.filters.playingSoonOnly && !isGamePlayingSoon(m, 3) && !isGameLive(m)) return false;
      if (m.bestEdgePct < state.settings.minEdge) return false;
      const ouF = state.filters.teamOu || "ALL";
      if (ouF === "TEAM_REC" && Math.max(m.homeOuProb, m.awayOuProb) < 0.55) return false;
      if (ouF === "TEAM_OVER" && m.homeOuSide !== "OVER" && m.awayOuSide !== "OVER") return false;
      if (ouF === "TEAM_UNDER" && m.homeOuSide !== "UNDER" && m.awayOuSide !== "UNDER") return false;
      if (ouF === "GAME_REC" && m.gameOuProb < 0.55) return false;
      if (state.filters.marketSearch && state.filters.marketSearch.trim()) {
        const tokens = state.filters.marketSearch.trim().toLowerCase().split(/\s+/);
        const hay = `${m.away} ${m.awayFull} ${m.home} ${m.homeFull} ${m.league} ${m.espnLeague || ""} ${m.sport} ${SPORT_CONFIG[m.sport]?.label || ""} ${m.bookName || ""} ${m.mlRecTeam || ""} ${m.spRecTeam || ""}`.toLowerCase();
        if (!tokens.every(tok => hay.includes(tok))) return false;
      }
      return true;
    });
    const mSort = state.tableSort.markets;
    filteredMarkets.sort((a, b) => {
      const dir = mSort.dir === "asc" ? 1 : -1;
      if (mSort.col === "matchup") return dir * `${a.awayFull || a.away}@${a.homeFull || a.home}`.localeCompare(`${b.awayFull || b.away}@${b.homeFull || b.home}`);
      if (mSort.col === "projTotal") return dir * ((a.sim.simAwayScore + a.sim.simHomeScore) - (b.sim.simAwayScore + b.sim.simHomeScore));
      if (mSort.col === "mlOdds") return dir * (Math.max(a.mlHomeProb ?? a.mlRecProb, a.mlAwayProb ?? (1 - a.mlRecProb)) - Math.max(b.mlHomeProb ?? b.mlRecProb, b.mlAwayProb ?? (1 - b.mlRecProb)));
      if (mSort.col === "mlProb") return dir * (Math.max(a.mlHomeProb ?? a.mlRecProb, a.mlAwayProb ?? (1 - a.mlRecProb)) - Math.max(b.mlHomeProb ?? b.mlRecProb, b.mlAwayProb ?? (1 - b.mlRecProb)));
      if (mSort.col === "spread") return cmpNullableNum(a.effHomeSpread, b.effHomeSpread, dir);
      if (mSort.col === "spProb") return dir * (Math.max(a.spHomeCov ?? 0, a.spAwayCov ?? 0) - Math.max(b.spHomeCov ?? 0, b.spAwayCov ?? 0));
      if (mSort.col === "ouProb") return dir * (Math.max(a.awayOuProb, a.homeOuProb) - Math.max(b.awayOuProb, b.homeOuProb));
      if (mSort.col === "kelly") return dir * (a.bestKelly - b.bestKelly);
      if (mSort.col === "edge") return dir * (a.bestEdgePct - b.bestEdgePct);
      const mode = state.filters.sortMarkets;
      if (mode === "EDGE_DESC") return b.bestEdgePct - a.bestEdgePct;
      if (mode === "KELLY_DESC") return b.bestKelly - a.bestKelly;
      if (mode === "OU_PROB_DESC") return Math.max(b.gameOuProb, b.homeOuProb, b.awayOuProb) - Math.max(a.gameOuProb, a.homeOuProb, a.awayOuProb);
      if (mode === "TIME_ASC") return (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.league || "").localeCompare(String(b.league || "")) || String(a.away || "").localeCompare(String(b.away || ""));
      if (mode === "TIME_DESC") return (getGameTimeMs(b, 0) - getGameTimeMs(a, 0)) || String(a.league || "").localeCompare(String(b.league || "")) || String(a.away || "").localeCompare(String(b.away || ""));
      if (mode === "ML_ODDS_ASC") return cmpNullableOdds(a.mlRecOdds, b.mlRecOdds, 1);
      if (mode === "ML_ODDS_DESC") return cmpNullableOdds(a.mlRecOdds, b.mlRecOdds, -1);
      if (mode === "CAT_LEAGUE") {
        return String(a.sport).localeCompare(String(b.sport))
          || String(a.league).localeCompare(String(b.league))
          || (getGameTimeMs(a) - getGameTimeMs(b));
      }
      return (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.league || "").localeCompare(String(b.league || "")) || String(a.away || "").localeCompare(String(b.away || ""));
    });

    const bookSelAll = document.getElementById("filterPropBook");
    if (bookSelAll) {
      const existingOpts = new Set(Array.from(bookSelAll.options).map(o => o.value));
      for (const p of state.props) {
        if (p?.sportsbook && !existingOpts.has(p.sportsbook)) {
          const opt = document.createElement("option");
          opt.value = p.sportsbook; opt.textContent = p.sportsbook;
          bookSelAll.appendChild(opt);
          existingOpts.add(p.sportsbook);
        }
      }
    }
    const activeScoreIdx = buildScoreLookupIndex(state.scores);
    const baseBookSportProps = state.props.filter(p => {
      if (isPropGameConcluded(p, activeScoreIdx)) return false;
      if (state.sportCat !== "all" && p.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(p.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      if (state.filters.propBook !== "ALL" && (p.sportsbook || "ESPN BET") !== state.filters.propBook) return false;
      return true;
    });

    const marketCounts = new Map();
    for (const p of baseBookSportProps) {
      marketCounts.set(p.market, (marketCounts.get(p.market) || 0) + 1);
    }
    if (state.filters.propMarket !== "ALL" && !marketCounts.has(state.filters.propMarket)) {
      state.filters.propMarket = "ALL";
    }
    renderPropMarketPills(marketCounts, baseBookSportProps.length);

    const filteredProps = baseBookSportProps.filter(p => {
      if (state.filters.propSignal === "HIGH_HIT" && !(p.signal !== "PASS" && (p.hitRate >= 60 || (p.chosenProb >= 0.58 && p.evPct >= 2)))) return false;
      if (state.filters.propSignal === "OVER" && p.signal !== "OVER") return false;
      if (state.filters.propSignal === "UNDER" && p.signal !== "UNDER") return false;
      if (state.filters.propSignal === "ACTIONABLE" && p.signal === "PASS") return false;
      if (state.filters.propMarket !== "ALL" && p.market !== state.filters.propMarket) return false;
      if (state.filters.propSearch) {
        const q = state.filters.propSearch.toLowerCase();
        if (!`${p.player} ${p.team} ${p.matchup} ${p.market} ${p.league} ${p.sport} ${p.sportsbook || ""}`.toLowerCase().includes(q)) return false;
      }
      return true;
    });
    const pSort = state.tableSort.props;
    filteredProps.sort((a, b) => {
      const dir = pSort.dir === "asc" ? 1 : -1;
      if (pSort.col === "player") return dir * String(a.player).localeCompare(String(b.player));
      if (pSort.col === "espn") return dir * ((a.espnResolved ? 1 : 0) - (b.espnResolved ? 1 : 0));
      if (pSort.col === "avg") return dir * ((a.seasonAvg || 0) - (b.seasonAvg || 0));
      if (pSort.col === "line") return dir * ((a.line || 0) - (b.line || 0));
      if (pSort.col === "projection") return dir * ((a.projection || 0) - (b.projection || 0));
      if (pSort.col === "prob") return dir * (a.chosenProb - b.chosenProb);
      if (pSort.col === "hit") return dir * (a.hitRate - b.hitRate);
      if (pSort.col === "signal") return dir * String(a.signal).localeCompare(String(b.signal));
      const evNum = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v))) ? Number(v) : -Infinity;
      if (pSort.col === "time") return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || (evNum(b.evPct) - evNum(a.evPct)) || String(a.player).localeCompare(String(b.player)));
      if (pSort.col === "ev") return dir * (evNum(a.evPct) - evNum(b.evPct));
      const mode = state.filters.sortProps;
      if (mode === "TIME_ASC") return (getGameTimeMs(a) - getGameTimeMs(b)) || (evNum(b.evPct) - evNum(a.evPct)) || String(a.player).localeCompare(String(b.player));
      if (mode === "TIME_DESC") return (getGameTimeMs(b, 0) - getGameTimeMs(a, 0)) || (evNum(b.evPct) - evNum(a.evPct)) || String(a.player).localeCompare(String(b.player));
      if (mode === "EV_DESC") return evNum(b.evPct) - evNum(a.evPct);
      if (mode === "PROB_DESC") return b.chosenProb - a.chosenProb;
      if (mode === "HIT_DESC") return b.hitRate - a.hitRate;
      if (mode === "CAT_LEAGUE") return String(a.sport).localeCompare(String(b.sport)) || String(a.league).localeCompare(String(b.league)) || (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.player).localeCompare(String(b.player));
      return (getGameTimeMs(a) - getGameTimeMs(b)) || ((b.evPct || 0) - (a.evPct || 0)) || String(a.player).localeCompare(String(b.player));
    });

    const kpiSc = document.getElementById("kpiSportsCount"); if (kpiSc) kpiSc.textContent = `${new Set(ALL_ESPN_LEAGUES.map(l => l.sportCat)).size} sports · ${ALL_ESPN_LEAGUES.length} leagues`;
    document.getElementById("kpiGames").textContent = String(filteredMarkets.length);
    document.getElementById("kpiEvPicks").textContent = String(filteredMarkets.filter(m => Math.max(m.mlHomeProb ?? 0, m.mlAwayProb ?? 0) >= 0.55).length);
    const topWinProb = filteredMarkets.reduce((mx, m) => Math.max(mx, m.mlHomeProb ?? 0, m.mlAwayProb ?? 0), 0);
    document.getElementById("kpiTopEdge").textContent = topWinProb > 0 ? `Top Win Prob: ${(topWinProb * 100).toFixed(1)}%` : "Top Win Prob: —";
    document.getElementById("kpiProps").textContent = String(filteredProps.length);
    document.getElementById("kpiPropSplit").textContent = `${filteredProps.filter(p => p.signal === "OVER").length} OVER / ${filteredProps.filter(p => p.signal === "UNDER").length} UNDER`;

    renderCalibrationKpis();

    // Update Live tab nav badge cheaply; only render full DOM for the active tab
    const liveNavCount = (state.scores || []).filter(g => isGameLive(g)).length;
    const liveBadgeEl = document.getElementById("liveTabBadge");
    if (liveBadgeEl) liveBadgeEl.textContent = String(liveNavCount);
    const liveDotEl = document.getElementById("liveNavDot");
    if (liveDotEl) liveDotEl.className = liveNavCount ? "h-2 w-2 rounded-full bg-emerald-400 animate-pulse" : "h-2 w-2 rounded-full bg-slate-500";

    if (state.activeTab === "live") renderLiveScoresTab();
    else if (state.activeTab === "markets") { renderMarketsTable(filteredMarkets); renderCharts(filteredMarkets); }
    else if (state.activeTab === "props") renderPropsTable(filteredProps);
    else if (state.activeTab === "betbetter") renderBetBetterPage(filteredMarkets);
    else if (state.activeTab === "calendar") renderCalendarTab();
    else if (state.activeTab === "recap") renderRecapAndStandingsTab();
    else if (state.activeTab === "golf") renderGolfTab();
    else if (state.activeTab === "futures") renderFuturesTab();
    else if (state.activeTab === "lab") { renderLab(); renderCharts(filteredMarkets); }
    else if (state.activeTab === "ledger") renderBetLedger();
    else if (state.activeTab === "sources") { renderDataSourcesTab(); window.ComplianceCredits?.renderComplianceSection(document.getElementById("complianceCreditsSection")); }
    updateCacheUi();
    window.ComplianceCredits?.renderFooterBanner(document.getElementById("dashboardComplianceFooter"));
    applyDashboardLanguage(state.lang);
  }

  function getLiveRefreshIntervalSec() {
    return Math.max(15, Math.min(300, Number(state.dataSettings?.autoRefreshSec) || 60));
  }
  let liveRefreshInFlight = false;
  let liveCountdownSec = 60;
  async function refreshLiveScoresFromEspn({ silent = false } = {}) {
    if (liveRefreshInFlight || isRefreshing || state.dataSettings?.enableEspnSite === false) return;
    liveRefreshInFlight = true;
    const btn = document.getElementById("btnRefreshLiveScores");
    if (btn && !silent) { btn.disabled = true; btn.textContent = "Refreshing..."; }
    try {
      const dsConc = Math.max(2, Math.min(12, Number(state.dataSettings?.maxConcurrency) || 8));
      const dsTimeout = Math.max(2000, Math.min(15000, Number(state.dataSettings?.requestTimeoutMs) || 6500));
      const targets = ALL_ESPN_LEAGUES;
      const fresh = [];
      await mapWithConcurrency(targets, dsConc, async (cfg) => {
        try {
          const url = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard?limit=${ESPN_SCOREBOARD_LIMIT}`;
          const json = await fetchJsonWithTimeout(url, dsTimeout);
          const parsed = parseEspnScoreboard(json, cfg.sportCat, cfg.label, cfg.league);
          if (parsed.length) fresh.push(...parsed);
        } catch (_) {}
      });
      if (fresh.length) {
        const byId = new Map(state.scores.map(g => [g.id, g]));
        for (const fg of fresh) {
          const prev = byId.get(fg.id);
          if (prev) {
            byId.set(fg.id, {
              ...prev,
              homeScore: fg.homeScore,
              awayScore: fg.awayScore,
              status: fg.status,
              statusState: fg.statusState,
              isLive: fg.isLive,
              clock: fg.clock,
              period: fg.period,
              statusDetail: fg.statusDetail,
              situation: fg.situation,
              completed: fg.completed,
              homeSpread: fg.homeSpread ?? prev.homeSpread,
              overUnder: fg.overUnder ?? prev.overUnder,
              homeMl: fg.hasRealMl ? fg.homeMl : prev.homeMl,
              awayMl: fg.hasRealMl ? fg.awayMl : prev.awayMl
            });
          } else {
            byId.set(fg.id, fg);
          }
        }
        state.scores = Array.from(byId.values());
        recordClientOddsSnapshots(state.scores);
        if (typeof autoGradeBetLedger === "function") autoGradeBetLedger();
        if (!silent) logTerminal("LIVE", `Live ESPN scoreboard refreshed (${fresh.filter(isGameLive).length} live games).`, "ok");
      }
      state.liveLastUpdated = Date.now();
      liveCountdownSec = getLiveRefreshIntervalSec();
      renderLiveScoresTab();
      if (activeOddsModalGameId && !document.getElementById("oddsModal")?.classList.contains("hidden")) {
        openOddsModalForGameId(activeOddsModalGameId);
      }
    } finally {
      liveRefreshInFlight = false;
      if (btn && !silent) { btn.disabled = false; btn.textContent = "Refresh Live"; }
    }
  }


  /* ───────────────────────────────────────────────────────────────
   * 11. EVENT LISTENERS
   * ─────────────────────────────────────────────────────────────── */
  document.querySelectorAll(".sport-pill").forEach(btn => btn.addEventListener("click", () => {
    state.sportCat = btn.dataset.sport;
    state.leagueFilter = "ALL";
    if (state.sportCat === "golf" && (state.activeTab === "markets" || state.activeTab === "props")) {
      state.activeTab = "golf";
    } else if (state.sportCat !== "golf" && state.activeTab === "golf") {
      state.activeTab = "markets";
    }
    renderAll();
  }));
  document.getElementById("leaguePills").addEventListener("click", e => {
    if (e.target.closest("#btnSubbarGolfStats")) {
      state.activeTab = "golf";
      renderAll();
      return;
    }
    const btn = e.target.closest(".league-pill");
    if (!btn) return;
    state.leagueFilter = btn.dataset.league;
    renderAll();
  });
  document.querySelectorAll(".nav-tab").forEach(btn => btn.addEventListener("click", () => { state.activeTab = btn.dataset.tab; renderAll(); }));
  document.getElementById("calendarSearchInput")?.addEventListener("input", (e) => { state.calendarSearch = e.target.value; renderCalendarTab(); });
  document.getElementById("calendarDateSelect")?.addEventListener("change", (e) => { state.calendarDateFilter = e.target.value; renderCalendarTab(); });
  document.getElementById("calendarStatusSelect")?.addEventListener("change", (e) => { state.calendarStatusFilter = e.target.value; renderCalendarTab(); });
  document.getElementById("recapSearchInput")?.addEventListener("input", (e) => { state.recapSearch = e.target.value; renderRecapAndStandingsTab(); });
  document.getElementById("standingsLeagueSelect")?.addEventListener("change", (e) => { state.standingsLeagueFilter = e.target.value; renderRecapAndStandingsTab(); });
  document.getElementById("golfSearchInput")?.addEventListener("input", (e) => { state.golfSearch = e.target.value; renderGolfTab(); });
  document.getElementById("golfSortSelect")?.addEventListener("change", (e) => { state.golfSort = e.target.value; renderGolfTab(); });
  document.getElementById("golfTournamentPills")?.addEventListener("click", (e) => {
    const btn = e.target.closest(".golf-tour-pill");
    if (!btn) return;
    state.selectedGolfTournamentId = btn.dataset.golfId;
    renderGolfTab();
  });
  document.getElementById("btnRefreshData").addEventListener("click", () => refreshFromEspn());
  document.getElementById("btnRefreshBetBetter")?.addEventListener("click", async () => {
    const btn = document.getElementById("btnRefreshBetBetter"), txt = document.getElementById("refreshBetBetterText");
    if (btn) btn.disabled = true;
    if (txt) txt.textContent = "Syncing...";
    try {
      await fetchBetBetterFeeds({ log: true, evaluate: false });
      evaluateAllProps();
      buildTeamAndPropFeatureStore(state.scores, state.props);
      saveDataCache();
      renderAll();
    } finally {
      if (btn) btn.disabled = false;
      if (txt) txt.textContent = "Sync BetBetter";
    }
  });
  document.getElementById("btnRefreshOdds").addEventListener("click", () => refreshOddsOnly());

  const bindTableSort = (theadId, tableKey, onSortDone) => {
    const thead = document.getElementById(theadId);
    if (!thead) return;
    thead.addEventListener("click", e => {
      const th = e.target.closest("th[data-sort-col]");
      if (!th) return;
      const col = th.dataset.sortCol;
      const cur = state.tableSort[tableKey];
      if (cur.col === col) cur.dir = cur.dir === "asc" ? "desc" : "asc";
      else { cur.col = col; cur.dir = /^(matchup|player|book|team|market|source|endpoint|role|rank|pick|sport|sportLeague|clock|startsIn)$/.test(col) ? "asc" : "desc"; }
      thead.querySelectorAll("th[data-sort-col] .sort-ind").forEach(el => { el.textContent = ""; });
      const ind = th.querySelector(".sort-ind");
      if (ind) ind.textContent = cur.dir === "asc" ? "▲" : "▼";
      onSortDone();
    });
  };
  bindTableSort("marketsThead", "markets", () => renderAll());
  bindTableSort("propsThead", "props", () => { state.propsPage = 1; renderAll(); });
  bindTableSort("oddsThead", "odds", () => { renderFuturesTab(); applyDashboardLanguage(state.lang); });
  bindTableSort("futuresThead", "futures", () => { renderFuturesTab(); applyDashboardLanguage(state.lang); });
  bindTableSort("bbGamesThead", "bbGames", () => renderAll());
  bindTableSort("bbPropsThead", "bbProps", () => renderAll());
  bindTableSort("bbSrsThead", "bbSrs", () => renderAll());
  bindTableSort("sourcesEndpointsThead", "sourcesEndpoints", () => { renderDataSourcesTab(); applyDashboardLanguage(state.lang); });
  bindTableSort("backtestSportThead", "backtestSport", () => { renderBacktestPanel(); applyDashboardLanguage(state.lang); });
  bindTableSort("liveScoresThead", "liveScores", () => { renderLiveScoresTab(); applyDashboardLanguage(state.lang); });
  bindTableSort("playingSoonThead", "playingSoon", () => { renderLiveScoresTab(); applyDashboardLanguage(state.lang); });
  document.getElementById("playingSoonTableBody")?.addEventListener("click", e => {
    const row = e.target.closest(".live-score-row");
    if (row && row.dataset.gameId) openOddsModalForGameId(row.dataset.gameId);
  });
  document.getElementById("btnFilterPlayingSoon")?.addEventListener("click", e => {
    state.filters.playingSoonOnly = !state.filters.playingSoonOnly;
    e.currentTarget.className = state.filters.playingSoonOnly
      ? "rounded-lg border border-amber-500 bg-amber-500/20 px-2.5 py-1.5 text-xs font-semibold text-amber-300 transition"
      : "rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:border-amber-500/60 hover:text-amber-300 transition";
    renderAll();
  });
  document.getElementById("liveScoresTableBody")?.addEventListener("click", e => {
    const row = e.target.closest(".live-score-row");
    if (row && row.dataset.gameId) openOddsModalForGameId(row.dataset.gameId);
  });
  document.getElementById("btnRefreshLiveScores")?.addEventListener("click", () => { liveCountdownSec = getLiveRefreshIntervalSec(); refreshLiveScoresFromEspn({ silent: false }); });
  document.getElementById("chkLiveAutoRefresh")?.addEventListener("change", e => { state.liveAutoRefresh = Boolean(e.target.checked); });
  setInterval(() => {
    const cdEl = document.getElementById("liveCountdownBadge");
    if (!state.liveAutoRefresh) {
      if (cdEl) cdEl.textContent = "Paused";
      return;
    }
    if (state.activeTab !== "live" && !state.autoRefreshOn) {
      if (cdEl) cdEl.textContent = "Standby";
      return;
    }
    liveCountdownSec = Math.max(0, liveCountdownSec - 1);
    if (cdEl) cdEl.textContent = `Next: ${liveCountdownSec}s`;
    if (liveCountdownSec === 0) {
      liveCountdownSec = getLiveRefreshIntervalSec();
      refreshLiveScoresFromEspn({ silent: true });
    }
  }, 1000);
  document.getElementById("btnClearCache").addEventListener("click", () => clearDataCache());
  document.getElementById("selectCalibrationSource").addEventListener("change", e => {
    state.calibrationMode = e.target.value;
    runEspnCalibration({ log: true });
    saveDataCache(); renderAll();
  });
  document.getElementById("selectBacktestMinEdge")?.addEventListener("change", () => {
    const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
    state.backtestResults = runEspnWalkForwardBacktest(state.scores, minEdge);
    renderBacktestPanel();
  });
  document.getElementById("btnRunEspnBacktest")?.addEventListener("click", () => {
    const days = Number(document.getElementById("selectBacktestDays")?.value || 14);
    const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
    fetchEspnHistoricalBacktest(days, minEdge);
  });

  function downloadJsonFile(filename, payload) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  document.getElementById("btnImportBacktestDataset")?.addEventListener("click", () => {
    document.getElementById("btDatasetFileInput")?.click();
  });
  function mergeImportedGamesIntoScores(games = []) {
    const byId = new Map();
    for (const g of state.scores || []) {
      if (g && g.id) byId.set(String(g.id), g);
    }
    for (const g of games || []) {
      if (!g || typeof g !== "object") continue;
      const gid = String(g.id || `${g.league || "ESPN"}-${g.away || ""}-${g.home || ""}-${g.date || ""}`);
      byId.set(gid, { ...byId.get(gid), ...g, id: gid, source: g.source || "ESPN Imported" });
    }
    state.scores = Array.from(byId.values());
  }

  document.getElementById("btDatasetFileInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const raw = JSON.parse(await file.text());
      const games = Array.isArray(raw) ? raw : (Array.isArray(raw?.games) ? raw.games : []);
      if (!games.length) {
        logTerminal("WARN", `${file.name}: no games array found in backtest dataset JSON.`, "warn");
        return;
      }
      mergeImportedGamesIntoScores(games);
      const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
      state.backtestResults = runEspnWalkForwardBacktest(games, minEdge);
      runEspnCalibration({ log: true });
      evaluateAllProps();
      saveDataCache();
      renderAll();
      logTerminal("BACKTEST", `Imported historical dataset (${games.length} games from ${file.name}).`);
    } catch (err) {
      logTerminal("WARN", `Dataset import error: ${err?.message || err}`, "warn");
    } finally {
      e.target.value = "";
    }
  });
  document.getElementById("btnExportBacktestDataset")?.addEventListener("click", () => {
    const games = (state.scores || []).filter(g => /ESPN/i.test(String(g.source || "")));
    if (!games.length) {
      logTerminal("WARN", "No ESPN games loaded yet. Run ESPN Backtest, Refresh ESPN, or import a dataset first.", "warn");
      return;
    }
    const dayTag = new Date().toISOString().slice(0, 10);
    downloadJsonFile(`espn-historical-dataset-${dayTag}.json`, {
      schemaVersion: "1.4.0-quant",
      exportedAt: new Date().toISOString(),
      source: "ESPN",
      games
    });
    logTerminal("EXPORT", `Exported ${games.length} historical/slate ESPN games to JSON.`);
  });

  document.getElementById("btnExportDashboardBackup")?.addEventListener("click", () => {
    const dayTag = new Date().toISOString().slice(0, 10);
    const backup = {
      schemaVersion: "1.4.0-quant",
      exportedAt: new Date().toISOString(),
      dataSettings: state.dataSettings,
      settings: state.settings,
      pregameSnapshots: state.pregameSnapshots || {},
      scores: (state.scores || []).slice(-1500),
      betBetterProps: state.betBetterProps || [],
      prizePicksProps: (state.props || []).filter(p => p.sportsbook === "PrizePicks"),
      betLedger: state.betLedger || []
    };
    downloadJsonFile(`sports-analytics-backup-${dayTag}.json`, backup);
    const fb = document.getElementById("dsSettingsFeedback");
    if (fb) fb.textContent = `Exported dashboard backup JSON (${dayTag}).`;
    logTerminal("EXPORT", `Exported dashboard backup JSON (${Object.keys(backup.pregameSnapshots).length} snapshots).`);
  });
  document.getElementById("btnImportDashboardBackup")?.addEventListener("click", () => {
    document.getElementById("backupFileInput")?.click();
  });
  document.getElementById("backupFileInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fb = document.getElementById("dsSettingsFeedback");
    try {
      const parsed = JSON.parse(await file.text());
      if (!parsed || typeof parsed !== "object") throw new Error("Expected backup JSON object");
      if (parsed.dataSettings && typeof parsed.dataSettings === "object") {
        Object.assign(state.dataSettings, parsed.dataSettings);
        syncDataSettingsForm();
      }
      const importedSettings = (parsed.settings && typeof parsed.settings === "object")
        ? parsed.settings
        : (parsed.modelParams && typeof parsed.modelParams === "object" ? parsed.modelParams : null);
      if (importedSettings) {
        Object.assign(state.settings, importedSettings);
      }
      const importedSnaps = (parsed.pregameSnapshots && typeof parsed.pregameSnapshots === "object")
        ? parsed.pregameSnapshots
        : (parsed.clientOddsSnapshots && typeof parsed.clientOddsSnapshots === "object" ? parsed.clientOddsSnapshots : null);
      if (importedSnaps) {
        state.pregameSnapshots = { ...(state.pregameSnapshots || {}), ...importedSnaps };
      }
      if (Array.isArray(parsed.scores) && parsed.scores.length) {
        mergeImportedGamesIntoScores(parsed.scores);
      }
      if (Array.isArray(parsed.espnHistoricalDataset?.games) && parsed.espnHistoricalDataset.games.length) {
        mergeImportedGamesIntoScores(parsed.espnHistoricalDataset.games);
        const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
        state.backtestResults = runEspnWalkForwardBacktest(parsed.espnHistoricalDataset.games, minEdge);
      }
      if (Array.isArray(parsed.betBetterProps) && parsed.betBetterProps.length) {
        state.betBetterProps = dedupePropsList([...parsed.betBetterProps, ...(state.betBetterProps || [])]).slice(0, 5000);
        state.props = dedupePropsList([...(state.props || []).filter(p => p.sportsbook !== "BetBetter"), ...state.betBetterProps]);
      }
      if (Array.isArray(parsed.prizePicksProps) && parsed.prizePicksProps.length) {
        state.props = dedupePropsList([...parsed.prizePicksProps, ...(state.props || [])]);
      }
      if (Array.isArray(parsed.betLedger) && parsed.betLedger.length) {
        state.betLedger = parsed.betLedger;
      }
      evaluateAllProps();
      saveDataCache();
      renderAll();
      if (fb) fb.textContent = `Imported backup from ${file.name}.`;
      logTerminal("IMPORT", `Restored dashboard backup from ${file.name}.`);
    } catch (err) {
      if (fb) fb.textContent = `Backup import error: ${err?.message || err}`;
      logTerminal("WARN", `Backup import error: ${err?.message || err}`, "warn");
    } finally {
      e.target.value = "";
    }
  });
  document.getElementById("btnRunCalibration").addEventListener("click", () => {
    state.calibrationMode = "ESPN";
    document.getElementById("selectCalibrationSource").value = "ESPN";
    runEspnCalibration({ log: true }); saveDataCache(); renderAll();
  });
  document.getElementById("btnRefreshAllProps").addEventListener("click", () => {
    const scoped = state.props.filter(p => {
      if (state.sportCat !== "all" && p.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(p.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      if (state.filters.propBook !== "ALL" && (p.sportsbook || "ESPN BET") !== state.filters.propBook) return false;
      if (state.filters.propMarket !== "ALL" && p.market !== state.filters.propMarket) return false;
      return true;
    });
    refreshAllTrackedPlayers(scoped.length ? scoped : state.props, 40, true);
  });

  function applyTheme(theme = "dark", persist = true) {
    const mode = theme === "light" ? "light" : "dark";
    state.theme = mode;
    if (typeof document !== "undefined" && document.body) {
      document.body.classList.toggle("light-theme", mode === "light");
    }
    const icon = document.getElementById("themeToggleIcon");
    const lbl = document.getElementById("themeToggleLabel");
    if (icon) icon.textContent = mode === "light" ? "🌙" : "☀️";
    if (lbl) lbl.textContent = mode === "light" ? "Dark Mode" : "Light Mode";
    if (typeof Chart !== "undefined" && Chart.defaults) {
      Chart.defaults.color = mode === "light" ? "#111827" : "#94a3b8";
      Chart.defaults.borderColor = mode === "light" ? "rgba(0,0,0,0.10)" : "rgba(51,65,85,0.4)";
    }
    if (persist) {
      try { localStorage.setItem("sports_analytics_theme", mode); } catch (_) {}
    }
  }
  applyTheme(state.theme, false);
  document.getElementById("btnToggleTheme")?.addEventListener("click", () => {
    const next = state.theme === "light" ? "dark" : "light";
    applyTheme(next, true);
    renderAll();
  });

  function applyMobileViewState() {
    if (typeof document === "undefined" || !document.body) return;
    const activeMob = Boolean((typeof window !== "undefined" && window.__FORCE_MOBILE_VIEW__) || state.mobileView);
    document.body.classList.toggle("mobile-view", activeMob);
    const lbl = document.getElementById("mobileViewLabel");
    if (lbl) lbl.textContent = activeMob ? "Desktop View" : "Mobile View";
    const btn = document.getElementById("btnToggleMobileView");
    if (btn) {
      btn.classList.toggle("border-sky-500/50", activeMob);
      btn.classList.toggle("bg-sky-500/15", activeMob);
      btn.classList.toggle("text-sky-300", activeMob);
    }
    document.querySelectorAll("#mobileBottomNav [data-mobile-tab]").forEach(b => {
      const isAct = b.dataset.mobileTab === state.activeTab;
      b.classList.toggle("text-sky-300", isAct);
      b.classList.toggle("text-slate-300", !isAct);
    });
    if (typeof applyDashboardLanguage === "function") applyDashboardLanguage(state.lang);
  }
  applyMobileViewState();
  document.getElementById("btnToggleMobileView")?.addEventListener("click", () => {
    state.mobileView = !state.mobileView;
    try { localStorage.setItem("sa_mobile_view", state.mobileView ? "1" : "0"); } catch {}
    applyMobileViewState();
  });
  document.getElementById("selectLanguage")?.addEventListener("change", (e) => {
    const lang = e.target.value || "en";
    state.lang = lang;
    try { localStorage.setItem("sa_dashboard_lang", lang); } catch {}
    applyDashboardLanguage(lang);
  });
  document.getElementById("btnToggleTerminal").addEventListener("click", () => { state.terminalVisible = !state.terminalVisible; renderAll(); });
  document.getElementById("btnCloseTerminal").addEventListener("click", () => { state.terminalVisible = false; renderAll(); });
  document.getElementById("btnClearTerminal").addEventListener("click", () => { state.terminalLogs = []; renderTerminal(true); });

  document.getElementById("btnAutoRefresh").addEventListener("click", () => {
    state.autoRefreshOn = !state.autoRefreshOn;
    const dot = document.getElementById("autoRefreshDot"), lbl = document.getElementById("autoRefreshLabel");
    if (state.autoRefreshTimer) { clearInterval(state.autoRefreshTimer); state.autoRefreshTimer = null; }
    if (state.autoRefreshOn) {
      const sec = Math.max(15, Math.min(600, Number(state.dataSettings?.autoRefreshSec) || 60));
      dot.className = "h-2 w-2 rounded-full bg-emerald-400 animate-pulse"; lbl.textContent = `Auto: ${sec}s`;
      state.autoRefreshTimer = setInterval(() => refreshFromEspn(), sec * 1000);
    } else { dot.className = "h-2 w-2 rounded-full bg-slate-500"; lbl.textContent = "Auto: Off"; }
  });

  const debouncedSliderUpdate = debounce(() => { saveDataCache(); renderAll(); }, 90);
  document.getElementById("inputModelWeight").addEventListener("input", e => {
    state.settings.bbWeight = Number(e.target.value) / 100;
    document.getElementById("lblModelWeight").textContent = `${e.target.value}%`;
    debouncedSliderUpdate();
  });
  document.getElementById("inputKellyMult").addEventListener("input", e => {
    state.settings.kellyMult = Number(e.target.value) / 100;
    const lblKm = document.getElementById("lblKellyMult"); if (lblKm) lblKm.textContent = `${(Number.isFinite(Number(state.settings?.kellyMult)) ? Number(state.settings.kellyMult) : 0.25).toFixed(2)}x`;
    debouncedSliderUpdate();
  });
  document.getElementById("selectMinEdge").addEventListener("change", e => { state.settings.minEdge = Number(e.target.value); renderAll(); });
  document.getElementById("selectSportsbook").addEventListener("change", e => { state.filters.sportsbook = e.target.value; renderAll(); });
  const syncSearchMarketsClearBtn = () => {
    const inp = document.getElementById("searchMarkets");
    const clr = document.getElementById("btnClearSearchMarkets");
    if (clr && inp) clr.classList.toggle("hidden", !inp.value.length);
  };
  const debouncedMarketSearch = debounce(() => renderAll(), 120);
  document.getElementById("searchMarkets")?.addEventListener("input", e => {
    state.filters.marketSearch = e.target.value;
    syncSearchMarketsClearBtn();
    debouncedMarketSearch();
  });
  document.getElementById("searchMarkets")?.addEventListener("keydown", e => {
    if (e.key === "Escape" && e.target.value) {
      e.target.value = "";
      state.filters.marketSearch = "";
      syncSearchMarketsClearBtn();
      renderAll();
    }
  });
  document.getElementById("btnClearSearchMarkets")?.addEventListener("click", () => {
    const inp = document.getElementById("searchMarkets");
    if (inp) { inp.value = ""; inp.focus(); }
    state.filters.marketSearch = "";
    syncSearchMarketsClearBtn();
    renderAll();
  });
  const debouncedPropSearch = debounce(() => renderAll(), 120);
  document.getElementById("searchProps").addEventListener("input", e => { state.filters.propSearch = e.target.value; state.propsPage = 1; debouncedPropSearch(); });
  document.getElementById("filterPropSignal").addEventListener("change", e => { state.filters.propSignal = e.target.value; state.propsPage = 1; renderAll(); });
  document.getElementById("propMarketPills").addEventListener("click", e => {
    const btn = e.target.closest(".prop-market-pill");
    if (!btn) return;
    state.filters.propMarket = btn.dataset.market || "ALL";
    state.propsPage = 1;
    renderAll();
  });
  document.getElementById("btnToggleAllMarkets").addEventListener("click", () => {
    state.showAllMarkets = !state.showAllMarkets;
    renderAll();
  });
  document.getElementById("filterPropBook").addEventListener("change", e => { state.filters.propBook = e.target.value; state.propsPage = 1; renderAll(); });
  document.getElementById("filterTeamOu")?.addEventListener("change", e => { state.filters.teamOu = e.target.value || "ALL"; renderAll(); });
  document.getElementById("sortMarkets").addEventListener("change", e => {
    state.filters.sortMarkets = e.target.value;
    state.tableSort.markets.col = null;
    document.querySelectorAll("#marketsThead th[data-sort-col] .sort-ind").forEach(el => { el.textContent = ""; });
    renderAll();
  });
  document.getElementById("sortProps").addEventListener("change", e => {
    state.filters.sortProps = e.target.value;
    state.tableSort.props.col = null;
    document.querySelectorAll("#propsThead th[data-sort-col] .sort-ind").forEach(el => { el.textContent = ""; });
    state.propsPage = 1;
    renderAll();
  });
  document.getElementById("btnPropsPrev").addEventListener("click", () => { if (state.propsPage > 1) { state.propsPage--; renderAll(); } });
  document.getElementById("btnPropsNext").addEventListener("click", () => { state.propsPage++; renderAll(); });
  document.getElementById("filterFuturesMarket").addEventListener("change", () => { renderFuturesTab(); applyDashboardLanguage(state.lang); });
  document.getElementById("filterOddsProvider").addEventListener("change", () => { renderFuturesTab(); applyDashboardLanguage(state.lang); });
  const debouncedBbSearch = debounce(() => renderAll(), 120);
  document.getElementById("searchBetBetter")?.addEventListener("input", e => { state.filters.bbSearch = e.target.value; debouncedBbSearch(); });
  document.getElementById("filterBetBetterType")?.addEventListener("change", e => { state.filters.bbType = e.target.value; renderAll(); });
  document.querySelectorAll(".bb-nav-pill").forEach(btn => btn.addEventListener("click", () => { state.filters.bbType = btn.dataset.bbType || "ALL"; renderAll(); }));
  document.getElementById("filterBetBetterSignal")?.addEventListener("change", e => { state.filters.bbSignal = e.target.value; renderAll(); });
  document.getElementById("btnTabSyncBetBetter")?.addEventListener("click", () => document.getElementById("btnRefreshBetBetter")?.click());
  ["betBetterPredBody", "bbTopProbableMoneylinesBody", "bbTopProbableSpreadsBody"].forEach(cid => {
    document.getElementById(cid)?.addEventListener("click", e => {
      const infoBtn = e.target.closest(".btn-game-info");
      if (infoBtn && infoBtn.dataset.infoGameId) {
        e.stopPropagation();
        openOddsModalForGameId(infoBtn.dataset.infoGameId);
        return;
      }
      const row = e.target.closest(".bb-game-row");
      if (row && row.dataset.gameId) openOddsModalForGameId(row.dataset.gameId);
    });
  });
  document.getElementById("betBetterPropsBody")?.addEventListener("click", e => {
    const infoBtn = e.target.closest(".btn-prop-info");
    if (infoBtn && infoBtn.dataset.infoPropId) {
      e.stopPropagation();
      openPropModalById(infoBtn.dataset.infoPropId);
      return;
    }
    const row = e.target.closest(".bb-prop-row");
    if (row && row.dataset.propId) openPropModalById(row.dataset.propId);
  });

  async function ingestBetBetterPropsJson(rawInput, leaguePath) {
    const fb = document.getElementById("bbImportFeedback");
    try {
      const parsedJson = typeof rawInput === "string" ? JSON.parse(rawInput) : rawInput;
      const arr = extractBetBetterArray(parsedJson);
      if (!arr.length) {
        if (fb) fb.textContent = "Valid JSON, but no picks/props array found (expected { picks: [...] }).";
        return 0;
      }
      const cfg = BETBETTER_LEAGUES.find(l => l.path === leaguePath) || { path: leaguePath || "soccer/epl", sportCat: String(leaguePath || "").startsWith("soccer") ? "soccer" : "basketball", league: String(leaguePath || "EPL").split("/").pop().toUpperCase() };
      const parsed = parseBetBetterProps(arr, { ...cfg, imported: true });
      if (!parsed.length) {
        if (fb) fb.textContent = "No valid BetBetter prop picks could be parsed.";
        return 0;
      }
      state.betBetterProps = dedupePropsList([...parsed, ...(state.betBetterProps || [])]).slice(0, 5000);
      const nonBbProps = (state.props || []).filter(p => p.sportsbook !== "BetBetter");
      state.props = dedupePropsList([...nonBbProps, ...state.betBetterProps]);
      if (state.dataSettings.enableEspnStats) {
        await refreshAllTrackedPlayers(parsed, 24, false).catch(() => {});
      }
      evaluateAllProps();
      saveDataCache();
      renderProviderSyncBadge();
      renderAll();
      if (fb) fb.textContent = `Imported ${parsed.length} BetBetter props into BetBetter page!`;
      logTerminal("PARSE", `Imported ${parsed.length} BetBetter props (${cfg.league}) into BetBetter page.`);
      return parsed.length;
    } catch (err) {
      if (fb) fb.textContent = `Invalid JSON: ${err.message}`;
      return 0;
    }
  }

  document.getElementById("btnToggleBbImport")?.addEventListener("click", () => {
    document.getElementById("bbImportPanel")?.classList.toggle("hidden");
  });
  document.getElementById("btnImportBbProps")?.addEventListener("click", async () => {
    const txt = document.getElementById("bbPropsJsonInput")?.value?.trim();
    const lg = document.getElementById("bbImportLeague")?.value || "soccer/epl";
    if (!txt) {
      const fb = document.getElementById("bbImportFeedback");
      if (fb) fb.textContent = "Paste BetBetter JSON ({ picks: [...] }) or choose a JSON file first.";
      return;
    }
    await ingestBetBetterPropsJson(txt, lg);
  });
  document.getElementById("bbPropsFileInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fb = document.getElementById("bbImportFeedback");
    try {
      const txt = await file.text();
      const area = document.getElementById("bbPropsJsonInput");
      if (area) area.value = txt;
      const lg = document.getElementById("bbImportLeague")?.value || "soccer/epl";
      await ingestBetBetterPropsJson(txt, lg);
    } catch (err) {
      if (fb) fb.textContent = `File read error: ${err?.message || err}`;
    } finally {
      e.target.value = "";
    }
  });
  document.getElementById("btnClearBbImported")?.addEventListener("click", () => {
    state.betBetterProps = [];
    state.props = (state.props || []).filter(p => p.sportsbook !== "BetBetter");
    saveDataCache();
    renderProviderSyncBadge();
    renderAll();
    const fb = document.getElementById("bbImportFeedback");
    if (fb) fb.textContent = "Cleared BetBetter props.";
  });


  function findPropByIdAnyStore(propId) {
    return state.props.find(p => p.id === propId) || (state.betBetterProps || []).find(p => p.id === propId) || null;
  }

  function syncDataSettingsForm() {
    const ds = state.dataSettings;
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
    const setChk = (id, v) => { const el = document.getElementById(id); if (el) el.checked = Boolean(v); };
    setChk("dsEnableEspnSite", ds.enableEspnSite);
    setChk("dsEnableEspnCore", ds.enableEspnCore);
    setChk("dsEnableEspnStats", ds.enableEspnStats);
    setChk("dsEnableBetBetter", ds.enableBetBetter);
    setChk("dsEnablePrizePicks", ds.enablePrizePicks);
    setVal("dsCacheTtlMin", ds.cacheTtlMin);
    setVal("dsAutoRefreshSec", ds.autoRefreshSec);
    setVal("dsLookbackDays", ds.espnLookbackDays);
    setVal("dsUpcomingDays", ds.espnUpcomingDays);
    setVal("dsConcurrency", ds.maxConcurrency);
    setVal("dsTimeoutMs", ds.requestTimeoutMs);
    setVal("dsMinEvPct", ds.minEvPct);
    setVal("dsMinProbPct", ds.minWinProbPct);
    setVal("dsStrongHitPct", ds.strongHitRatePct);
    setVal("dsMcTrials", ds.mcTrials);
    setVal("dsBetBetterUrl", ds.betBetterBaseUrl);
    setVal("dsCorsProxyUrl", ds.corsProxyUrl || "");
  }
  syncDataSettingsForm();

  document.getElementById("btnSaveDataSettings")?.addEventListener("click", () => {
    const numVal = (id, def) => { const v = Number(document.getElementById(id)?.value); return Number.isFinite(v) ? v : def; };
    const chkVal = (id) => Boolean(document.getElementById(id)?.checked);
    Object.assign(state.dataSettings, {
      enableEspnSite: chkVal("dsEnableEspnSite"),
      enableEspnCore: chkVal("dsEnableEspnCore"),
      enableEspnStats: chkVal("dsEnableEspnStats"),
      enableBetBetter: chkVal("dsEnableBetBetter"),
      enablePrizePicks: chkVal("dsEnablePrizePicks"),
      cacheTtlMin: clamp(numVal("dsCacheTtlMin", 15), 1, 240),
      autoRefreshSec: clamp(numVal("dsAutoRefreshSec", 60), 15, 600),
      espnLookbackDays: clamp(numVal("dsLookbackDays", 3), 1, 7),
      espnUpcomingDays: clamp(numVal("dsUpcomingDays", 7), 1, 14),
      maxConcurrency: clamp(numVal("dsConcurrency", 8), 2, 12),
      requestTimeoutMs: clamp(numVal("dsTimeoutMs", 6500), 2000, 15000),
      minEvPct: clamp(numVal("dsMinEvPct", 1.5), 0, 20),
      minWinProbPct: clamp(numVal("dsMinProbPct", 52.5), 50, 80),
      strongHitRatePct: clamp(numVal("dsStrongHitPct", 60), 50, 90),
      mcTrials: clamp(numVal("dsMcTrials", 450), 100, 2000),
      betBetterBaseUrl: String(document.getElementById("dsBetBetterUrl")?.value || "https://betbetter.world").trim(),
      corsProxyUrl: String(document.getElementById("dsCorsProxyUrl")?.value || "").trim()
    });
    if (state.autoRefreshOn) {
      if (state.autoRefreshTimer) clearInterval(state.autoRefreshTimer);
      const sec = state.dataSettings.autoRefreshSec;
      state.autoRefreshTimer = setInterval(() => refreshFromEspn(), sec * 1000);
      const lbl = document.getElementById("autoRefreshLabel");
      if (lbl) lbl.textContent = `Auto: ${sec}s`;
    }
    evaluateAllProps();
    saveDataCache();
    renderAll();
    const fb = document.getElementById("dsSettingsFeedback");
    if (fb) fb.textContent = `Settings saved & applied at ${new Date().toLocaleTimeString()}.`;
  });

  document.getElementById("btnResetDataSettings")?.addEventListener("click", () => {
    Object.assign(state.dataSettings, {
      enableEspnSite: true, enableEspnCore: true, enableEspnStats: true, enableBetBetter: true, enablePrizePicks: true,
      cacheTtlMin: 15, autoRefreshSec: 60, espnLookbackDays: 3, espnUpcomingDays: 7, maxConcurrency: 8,
      requestTimeoutMs: 6500, minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 450, betBetterBaseUrl: "https://betbetter.world", corsProxyUrl: ""
    });
    syncDataSettingsForm();
    evaluateAllProps();
    saveDataCache();
    renderAll();
    const fb = document.getElementById("dsSettingsFeedback");
    if (fb) fb.textContent = "Data settings reset to defaults.";
  });

  document.getElementById("btnRecalibrateAllEspn")?.addEventListener("click", async () => {
    const fb = document.getElementById("dsSettingsFeedback");
    if (fb) fb.textContent = "Calibrating BetBetter & Imported Props with ESPN data and stats...";
    runEspnCalibration({ log: true });
    if (state.dataSettings.enableEspnStats) {
      await refreshAllTrackedPlayers(state.props, 30, false).catch(() => {});
      await refreshAllTrackedPlayers(state.betBetterProps || [], 30, false).catch(() => {});
    }
    evaluateAllProps();
    saveDataCache();
    renderAll();
    if (fb) fb.textContent = `ESPN calibration complete (${ratingStore.playerStats.size} player profiles).`;
  });

  const oddsModal = document.getElementById("oddsModal");
  function openOddsModalForGameId(gameId) {
    const g = state.scores.find(s => s.id === gameId);
    if (!g) return false;
    activeOddsModalGameId = gameId;
    document.getElementById("oddsModalTitle").textContent = `${g.away} @ ${g.home} — Sportsbook Odds`;
    document.getElementById("oddsModalSub").textContent = `${g.league} · ${fmtGameDateTime(g.startTimestamp, g.date, g.status)} · Core API v2`;
    const rawBooks = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds : [
      { providerName: "Scoreboard Embedded", awayMl: g.awayMl, homeMl: g.homeMl, spread: g.homeSpread, homeSpreadOdds: g.homeSpreadOdds || -110, overUnder: g.overUnder }
    ];
    const om = state.tableSort.oddsModal, omDir = om.dir === "asc" ? 1 : -1;
    const books = [...rawBooks].sort((a, b) => {
      if (om.col === "awayMl") return cmpNullableOdds(a.awayMl, b.awayMl, omDir);
      if (om.col === "homeMl") return cmpNullableOdds(a.homeMl, b.homeMl, omDir);
      if (om.col === "spread") return cmpNullableNum(a.spread, b.spread, omDir);
      if (om.col === "total") return cmpNullableNum(a.overUnder, b.overUnder, omDir);
      return omDir * String(a.providerName || "").localeCompare(String(b.providerName || ""));
    });
    const ind = col => om.col === col ? (om.dir === "asc" ? "▲" : "▼") : "";
    const snap = state.pregameSnapshots?.[g.id];
    const clvSnap = snap?.clv || null;
    const clvBox = (snap && (snap.openHomeMl || snap.openSpread !== null)) ? `
      <div class="mb-3 rounded-xl border border-amber-500/30 bg-slate-950/70 p-3 text-[11px] tabular-nums">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="font-bold uppercase tracking-wider text-amber-300">ESPN CLV Record (${escapeHtml(snap.openSource || "ESPN")}${snap.frozen ? " · FROZEN CLOSE" : " · LIVE"})</span>
          ${clvSnap && clvSnap.homeClvPct !== null ? `<span class="font-semibold ${clvSnap.homeClvPct >= 0 ? "text-emerald-300" : "text-sky-300"}">Home CLV ${clvSnap.homeClvPct >= 0 ? "+" : ""}${clvSnap.homeClvPct}% · Away CLV ${clvSnap.awayClvPct >= 0 ? "+" : ""}${clvSnap.awayClvPct}%</span>` : ""}
        </div>
        <div class="mt-1.5 flex flex-wrap gap-4 text-slate-300">
          <span>Open ML: <strong class="text-white">${fmtOdds(snap.openAwayMl)} / ${fmtOdds(snap.openHomeMl)}</strong></span>
          <span>Close/Cur ML: <strong class="text-white">${fmtOdds(snap.closeAwayMl)} / ${fmtOdds(snap.closeHomeMl)}</strong></span>
          <span>Spread: <strong class="text-indigo-300">${snap.openSpread !== null && snap.openSpread !== undefined ? fmtSpread(snap.openSpread) : "—"} → ${snap.closeSpread !== null && snap.closeSpread !== undefined ? fmtSpread(snap.closeSpread) : "—"}</strong></span>
        </div>
      </div>` : "";
    const simForModal = evaluateAllMatchups([g])[0];
    const sitFlags = simForModal?.sim?.situational?.flags || [];
    const sitBox = sitFlags.length ? `<div class="mb-3 rounded-xl border border-cyan-500/30 bg-slate-950/70 px-3 py-2 text-[11px] text-cyan-200"><span class="font-bold uppercase tracking-wider text-cyan-400">Situational Modifiers:</span> ${sitFlags.map(f => `<span class="ml-1.5 rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-semibold">${escapeHtml(f)}</span>`).join("")} (Total ${simForModal.sim.situational.totalMult}x)</div>` : "";
    const mcBox = simForModal?.sim?.mcGameSim ? `
      <div class="mb-3 rounded-xl border border-sky-500/30 bg-slate-950/70 p-3">
        <div class="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <span class="font-bold uppercase tracking-wider text-sky-400">Monte Carlo Game Simulator (${simForModal.sim.mcGameSim.trials} runs)</span>
          <span class="text-slate-300 tabular-nums">Sim Avg Score: <strong class="text-white">${escapeHtml(g.away)} ${simForModal.sim.mcGameSim.mcAway} - ${escapeHtml(g.home)} ${simForModal.sim.mcGameSim.mcHome}</strong>${simForModal.sim.mcGameSim.mcOtPct > 0 ? ` · OT ${simForModal.sim.mcGameSim.mcOtPct}%` : ""}</span>
        </div>
        <div class="mt-2 grid grid-cols-3 gap-2 text-[11px] tabular-nums">
          <div class="rounded bg-slate-900 px-2.5 py-1.5"><span class="text-slate-400">Win Prob:</span> <strong class="text-emerald-300">${escapeHtml(g.away)} ${((simForModal.mlAwayProb ?? (1 - simForModal.sim.mcGameSim.mcWinProbHome)) * 100).toFixed(1)}% · ${escapeHtml(g.home)} ${((simForModal.mlHomeProb ?? simForModal.sim.mcGameSim.mcWinProbHome) * 100).toFixed(1)}%</strong></div>
          <div class="rounded bg-slate-900 px-2.5 py-1.5"><span class="text-slate-400">MC Spread Cover:</span> <strong class="text-indigo-300">${simForModal.sim.mcGameSim.mcSpreadCoverHome !== null ? (simForModal.sim.mcGameSim.mcSpreadCoverHome * 100).toFixed(1) + "%" : "—"}</strong></div>
          <div class="rounded bg-slate-900 px-2.5 py-1.5"><span class="text-slate-400">MC Total Over:</span> <strong class="text-amber-300">${simForModal.sim.mcGameSim.mcOverProb !== null ? (simForModal.sim.mcGameSim.mcOverProb * 100).toFixed(1) + "%" : "—"}</strong></div>
        </div>
      </div>` : "";
    document.getElementById("oddsModalBody").innerHTML = `${clvBox}${sitBox}${mcBox}
      <table class="w-full text-left text-xs">
        <thead id="oddsModalThead" class="border-b border-[#2F3139] text-[11px] uppercase text-slate-400">
          <tr><th data-sort-col="book" class="cursor-pointer select-none py-2 hover:text-white">Sportsbook <span class="sort-ind">${ind("book")}</span></th><th data-sort-col="awayMl" class="cursor-pointer select-none py-2 text-right hover:text-white">${escapeHtml(g.away)} ML <span class="sort-ind">${ind("awayMl")}</span></th><th data-sort-col="homeMl" class="cursor-pointer select-none py-2 text-right hover:text-white">${escapeHtml(g.home)} ML <span class="sort-ind">${ind("homeMl")}</span></th><th data-sort-col="spread" class="cursor-pointer select-none py-2 text-right hover:text-white">Home Spread <span class="sort-ind">${ind("spread")}</span></th><th data-sort-col="total" class="cursor-pointer select-none py-2 text-right hover:text-white">Total O/U <span class="sort-ind">${ind("total")}</span></th></tr>
        </thead>
        <tbody class="divide-y divide-slate-800/70 tabular-nums">
          ${books.map(b => {
            const hasPair = Number.isFinite(Number(b.awayMl)) && Number(b.awayMl) !== 0 && Number.isFinite(Number(b.homeMl)) && Number(b.homeMl) !== 0;
            const [bNvA, bNvH] = hasPair ? noVigTwoWay(b.awayMl, b.homeMl) : [null, null];
            return `<tr><td class="py-2 font-semibold text-white">${escapeHtml(b.providerName)}</td><td class="py-2 text-right text-sky-300">${fmtOdds(b.awayMl)}${bNvA !== null ? ` <span class="text-[10px] text-slate-400">(${(bNvA * 100).toFixed(1)}%)</span>` : ""}</td><td class="py-2 text-right text-sky-300">${fmtOdds(b.homeMl)}${bNvH !== null ? ` <span class="text-[10px] text-slate-400">(${(bNvH * 100).toFixed(1)}%)</span>` : ""}</td><td class="py-2 text-right text-indigo-300">${fmtSpread(b.spread)} (${fmtOdds(b.homeSpreadOdds)})</td><td class="py-2 text-right text-emerald-300">${b.overUnder ?? "—"}</td></tr>`;
          }).join("")}
        </tbody>
      </table>`;
    oddsModal.classList.remove("hidden"); oddsModal.classList.add("flex");
    applyDashboardLanguage(state.lang);
  }
  document.getElementById("oddsModalBody")?.addEventListener("click", e => {
    const th = e.target.closest("#oddsModalThead th[data-sort-col]");
    if (!th || !activeOddsModalGameId) return;
    const col = th.dataset.sortCol;
    const cur = state.tableSort.oddsModal;
    if (cur.col === col) cur.dir = cur.dir === "asc" ? "desc" : "asc";
    else { cur.col = col; cur.dir = col === "book" ? "asc" : "desc"; }
    openOddsModalForGameId(activeOddsModalGameId);
  });
["marketsTableBody", "topProbableMoneylinesBody", "topProbableSpreadsBody", "espnOddsTableBody", "calendarGridContainer", "matchRecapContainer"].forEach(cid => {
    document.getElementById(cid)?.addEventListener("click", e => {
      const infoBtn = e.target.closest(".btn-game-info");
      if (infoBtn && infoBtn.dataset.infoGameId) {
        e.stopPropagation();
        openOddsModalForGameId(infoBtn.dataset.infoGameId);
        return;
      }
      const row = e.target.closest(".market-row, .odds-row");
      if (row && row.dataset.gameId) openOddsModalForGameId(row.dataset.gameId);
    });
  });
  document.getElementById("dashboardComplianceFooter")?.addEventListener("click", e => {
    if (e.target.closest("#btnOpenComplianceSources")) {
      state.activeTab = "sources";
      renderAll();
      document.getElementById("complianceCreditsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  });
  document.getElementById("btnCloseOddsModal")?.addEventListener("click", () => { activeOddsModalGameId = null; oddsModal.classList.add("hidden"); oddsModal.classList.remove("flex"); });

  // Virtualized Prop Table scroll listener (throttled via requestAnimationFrame)
  let _propsScrollRaf = false;
  document.getElementById("propsVirtualScrollWrap")?.addEventListener("scroll", () => {
    if (_propsScrollRaf || state.activeTab !== "props") return;
    _propsScrollRaf = true;
    const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
    raf(() => {
      _propsScrollRaf = false;
      if (Array.isArray(state._lastFilteredProps)) renderPropsTable(state._lastFilteredProps);
    });
  });

  const _LC = (typeof window !== "undefined" && window.LedgerController) ? window.LedgerController : null;
  if (_LC) {
    _LC.configure({
      getState: () => state,
      ratingStore,
      isGameConcluded,
      impliedProb,
      canonicalPlayerKey,
      canonicalPropMarketKey: normalizePlayerStatKey,
      evaluateAllMatchups,
      findPropByIdAnyStore,
      saveDataCache,
      renderAll,
      renderBetLedger,
      downloadJsonFile,
      logTerminal
    });
    _LC.init();
  }
  function autoGradeBetLedger() { return _LC ? _LC.autoGradeBetLedger() : 0; }

  const propModal = document.getElementById("propModal");
  const openPropModalById = (propId) => {
    const prop = findPropByIdAnyStore(propId); if (!prop) return;
    const projTxt = Number.isFinite(Number(prop.projection)) ? Number(prop.projection).toFixed(2) : "—";
    const sdTxt = Number.isFinite(Number(prop.sd)) ? prop.sd : "—";
    const avgTxt = Number.isFinite(Number(prop.seasonAvg)) ? Number(prop.seasonAvg).toFixed(1) : "—";
    const chosenPct = Number.isFinite(Number(prop.chosenProb)) ? (Number(prop.chosenProb) * 100).toFixed(1) : (Number.isFinite(Number(prop.bbWinProbabilityPct)) ? Number(prop.bbWinProbabilityPct).toFixed(1) : "50.0");
    const bePct = Number.isFinite(Number(prop.breakEvenProb)) ? (Number(prop.breakEvenProb) * 100).toFixed(1) : "52.4";
    const mcPct = Number.isFinite(Number(prop.mcOverProb)) ? `${(Number(prop.mcOverProb) * 100).toFixed(1)}%` : "—";
    const mcmcPct = Number.isFinite(Number(prop.mcmcOverProb)) ? `${(Number(prop.mcmcOverProb) * 100).toFixed(1)}%` : "—";
    const ciTxt = Array.isArray(prop.mcmcCi) && prop.mcmcCi.length >= 2 ? `[${prop.mcmcCi[0]}–${prop.mcmcCi[1]} · R̂=${prop.mcmcRhat || 1.0}]` : "";
    const eqTxt = prop.equation || `${prop.player || prop.selection || "Prop"} · ${prop.market || ""} ${prop.line ?? ""}`;
    document.getElementById("propModalTitle").textContent = `${prop.player || prop.selection} — ${prop.market} ${prop.line ?? ""}`;
    document.getElementById("propModalSub").textContent = `${prop.league || ""} · ${prop.matchup || prop.game || ""} · ${prop.gameDateTime || "Upcoming"} · GP: ${prop.gamesPlayed ?? 0}`;
    const bars = (prop.recentVals || []).map(v => `<span class="rounded px-1.5 py-0.5 text-[10px] font-bold ${v > prop.line ? "bg-emerald-500/20 text-emerald-400" : "bg-rose-500/20 text-rose-400"}">${v}</span>`).join("");
    document.getElementById("propModalBody").innerHTML = `
      <div class="rounded-lg border border-[#2F3139] bg-slate-950/70 p-3 font-mono text-[11px] text-sky-300">${escapeHtml(eqTxt)}</div>
      <div class="grid grid-cols-2 gap-2.5">
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Bayesian Projection</div><div class="text-sm font-bold text-white tabular-nums">${projTxt} (&sigma;=${sdTxt})</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Season / Last Season Avg</div><div class="text-sm font-bold text-slate-100 tabular-nums">${avgTxt} / ${Number.isFinite(Number(prop.lastSeasonAvg)) && prop.lastSeasonAvg !== null && prop.lastSeasonAvg !== "" ? Number(prop.lastSeasonAvg).toFixed(1) : "—"}</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Win Prob (${escapeHtml(prop.sideLean || "OVER")}) vs Break-Even</div><div class="text-sm font-bold text-sky-300 tabular-nums">${chosenPct}% vs ${bePct}%</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Monte Carlo Over %</div><div class="text-sm font-bold text-indigo-300 tabular-nums">${mcPct}</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">MCMC Posterior Over %</div><div class="text-sm font-bold text-emerald-300 tabular-nums">${mcmcPct} <span class="text-[10px] text-slate-400">${ciTxt}</span></div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Quant Kelly Stake</div><div class="text-sm font-bold text-amber-300 tabular-nums">${(Number.isFinite(Number(prop.propKelly)) ? Number(prop.propKelly) : 0).toFixed(2)}%</div></div>
        <div class="rounded-lg bg-slate-800/60 p-2.5"><div class="text-[10px] text-slate-400">Tail Loss Bound</div><div class="text-sm font-bold text-rose-300 tabular-nums">${(Number.isFinite(Number(prop.tailLossEstimate ?? prop.cvar95)) ? Number(prop.tailLossEstimate ?? prop.cvar95) : 0).toFixed(2)}%</div></div>
      </div>
      ${prop.source === "BetBetter" ? `<div class="rounded-lg border border-violet-500/30 bg-violet-950/30 p-2.5 text-[11px] text-violet-200 tabular-nums"><span class="font-semibold text-violet-300">BetBetter Model:</span> ${escapeHtml(prop.selection || prop.market || "Prop")} · Win Prob ${escapeHtml(String(prop.bbWinProbabilityPct ?? chosenPct))}% · Fair Odds ${fmtOdds(prop.bbFairOdds ?? prop.fairOdds)} · Confidence ${escapeHtml(prop.bbConfidence || prop.confidenceLabel || "—")} · Verdict ${escapeHtml(prop.bbVerdict || prop.playRec || "—")}</div>` : ""}
      ${prop.contextMeta ? `<div class="rounded-lg border border-[#2F3139] bg-slate-950/60 p-2.5 text-[11px] text-slate-300 tabular-nums"><span class="font-semibold text-sky-300">Context Multipliers:</span> OppDef ${prop.contextMeta.oppDefMult}x · Pace ${prop.contextMeta.paceMult}x · Home/Away ${prop.contextMeta.homeMult}x · Starter ${prop.contextMeta.starterMult}x · Inj/Usage ${((Number.isFinite(Number(prop.contextMeta.injMult)) ? Number(prop.contextMeta.injMult) : 1) * (Number.isFinite(Number(prop.contextMeta.usageBoost)) ? Number(prop.contextMeta.usageBoost) : 1)).toFixed(3)}x</div>` : ""}
      ${bars ? `<div><div class="mb-1.5 font-semibold text-slate-300">ESPN Game Log Samples (vs ${prop.line}):</div><div class="flex flex-wrap gap-1.5">${bars}</div></div>` : `<div class="text-[11px] text-slate-400">Click Sync Stats to pull live ESPN game log.</div>`}
    `;
    propModal.classList.remove("hidden"); propModal.classList.add("flex");
    applyDashboardLanguage(state.lang);
  };

  document.getElementById("propsTableBody").addEventListener("click", async e => {
    if (e.target.closest("#btnResetPropFilters")) {
      state.sportCat = "all"; state.leagueFilter = "ALL";
      state.filters.propSignal = "ALL"; state.filters.propMarket = "ALL"; state.filters.propBook = "ALL"; state.filters.propSearch = "";
      document.getElementById("filterPropSignal").value = "ALL";
      document.getElementById("filterPropBook").value = "ALL";
      document.getElementById("searchProps").value = "";
      state.propsPage = 1;
      renderAll();
      return;
    }
    const statusBtn = e.target.closest(".btn-espn-status");
    if (statusBtn) {
      e.stopPropagation();
      statusBtn.textContent = "Syncing...";
      await refreshEspnSinglePlayer(statusBtn.dataset.espnPlayer, statusBtn.dataset.espnSport, statusBtn.dataset.espnLeague, statusBtn.dataset.espnTeam, statusBtn.dataset.espnAthleteId);
      evaluateAllProps(); saveDataCache(); renderAll(); return;
    }
    const infoBtn = e.target.closest(".btn-prop-info");
    if (infoBtn && infoBtn.dataset.infoPropId) {
      e.stopPropagation();
      openPropModalById(infoBtn.dataset.infoPropId);
      return;
    }
    const row = e.target.closest(".prop-row"); if (!row) return;
    openPropModalById(row.dataset.propId);
  });
  document.getElementById("btnClosePropModal").addEventListener("click", () => { propModal.classList.add("hidden"); propModal.classList.remove("flex"); });

  // PrizePicks Modal, Loading Bar & Hide Controls
  const ppModal = document.getElementById("ppModal");
  const updatePpProgress = (pct, phaseText) => {
    const wrap = document.getElementById("ppProgressWrap");
    const floatWrap = document.getElementById("ppFloatingProgress");
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (wrap && !state.ppImportHideBar) wrap.classList.remove("hidden");
    if (document.getElementById("ppProgressBar")) document.getElementById("ppProgressBar").style.width = `${clamped}%`;
    if (document.getElementById("ppProgressPct")) document.getElementById("ppProgressPct").textContent = `${clamped}%`;
    if (document.getElementById("ppProgressPhase")) document.getElementById("ppProgressPhase").textContent = phaseText;
    if (floatWrap && ppModal.classList.contains("hidden") && !state.ppImportHideBar) floatWrap.classList.remove("hidden");
    if (document.getElementById("ppFloatBar")) document.getElementById("ppFloatBar").style.width = `${clamped}%`;
    if (document.getElementById("ppFloatPct")) document.getElementById("ppFloatPct").textContent = `${clamped}%`;
    if (document.getElementById("ppFloatPhase")) document.getElementById("ppFloatPhase").textContent = phaseText;
  };

  const ingestPrizePicksRaw = async (rawJson, sourceLabel) => {
    const fb = document.getElementById("ppFeedback");
    if (!state.dataSettings.enablePrizePicks) {
      if (fb) fb.textContent = "PrizePicks import is disabled in Data Providers settings.";
      return;
    }
    const period = document.getElementById("ppPeriodSelect")?.value || "FULL";
    state.ppImportHideBar = false;
    updatePpProgress(5, "Starting PrizePicks import...");
    let parsed = [];
    try {
      parsed = await parsePrizePicksProjectionsAsync(rawJson, period, updatePpProgress);
    } catch (err) {
      updatePpProgress(100, "Import failed.");
      if (fb) fb.textContent = `PrizePicks parse error: ${err?.message || err}`;
      logTerminal("WARN", `${sourceLabel}: PrizePicks parse error: ${err?.message || err}`, "warn");
      return;
    }
    if (!parsed.length) {
      updatePpProgress(100, "No projections found.");
      fb.textContent = "Valid JSON, but no PrizePicks projections found (expected { data, included }).";
      logTerminal("WARN", `${sourceLabel}: 0 PrizePicks projections parsed.`, "warn");
      return;
    }
    updatePpProgress(84, `Evaluating ${parsed.length.toLocaleString()} props...`);
    await new Promise(r => setTimeout(r, 0));
    state.props = dedupePropsList([...parsed, ...state.props]);
    evaluateAllProps();
    updatePpProgress(94, "Updating feature store & IndexedDB...");
    await new Promise(r => setTimeout(r, 0));
    buildTeamAndPropFeatureStore(state.scores, state.props);
    saveDataCache();
    state.filters.propBook = "PrizePicks";
    document.getElementById("filterPropBook").value = "PrizePicks";
    state.filters.propMarket = "ALL";
    state.propsPage = 1;
    updatePpProgress(100, `Imported ${parsed.length.toLocaleString()} projections!`);
    logTerminal("PARSE", `${sourceLabel}: imported ${parsed.length} PrizePicks projections (${period}) into IndexedDB cache.`);
    fb.textContent = `Imported ${parsed.length.toLocaleString()} PrizePicks projections into cache!`;
    renderAll();
    setTimeout(() => {
      document.getElementById("ppFloatingProgress")?.classList.add("hidden");
    }, 1800);
    refreshAllTrackedPlayers(parsed, 24).catch(() => {});
  };

  document.getElementById("btnOpenPrizePicks").addEventListener("click", () => {
    ppModal.classList.remove("hidden"); ppModal.classList.add("flex");
    document.getElementById("ppFloatingProgress")?.classList.add("hidden");
    applyDashboardLanguage(state.lang);
  });
  document.getElementById("btnClosePpModal").addEventListener("click", () => {
    ppModal.classList.add("hidden"); ppModal.classList.remove("flex");
  });
  document.getElementById("btnHidePpModal").addEventListener("click", () => {
    ppModal.classList.add("hidden"); ppModal.classList.remove("flex");
    const pct = document.getElementById("ppProgressPct")?.textContent || "";
    if (!state.ppImportHideBar && pct && pct !== "0%" && pct !== "100%") {
      document.getElementById("ppFloatingProgress")?.classList.remove("hidden");
    }
  });
  document.getElementById("btnHidePpProgress").addEventListener("click", () => {
    state.ppImportHideBar = true;
    document.getElementById("ppProgressWrap")?.classList.add("hidden");
  });
  document.getElementById("btnHidePpFloat").addEventListener("click", () => {
    state.ppImportHideBar = true;
    document.getElementById("ppFloatingProgress")?.classList.add("hidden");
  });
  document.getElementById("btnShowPpModal").addEventListener("click", () => {
    document.getElementById("ppFloatingProgress")?.classList.add("hidden");
    ppModal.classList.remove("hidden"); ppModal.classList.add("flex");
    applyDashboardLanguage(state.lang);
  });
  document.getElementById("ppFileInput")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const fb = document.getElementById("ppFeedback");
    try {
      const text = await file.text();
      await ingestPrizePicksRaw(JSON.parse(text), `File (${file.name})`);
    } catch (err) {
      if (fb) fb.textContent = `File parse error: ${err?.message || err}`;
    } finally {
      e.target.value = "";
    }
  });
  document.getElementById("btnParsePrizePicksJson").addEventListener("click", async () => {
    const raw = document.getElementById("ppRawJson").value.trim();
    const fb = document.getElementById("ppFeedback");
    if (!raw) { fb.textContent = "Paste PrizePicks JSON first."; return; }
    try {
      await ingestPrizePicksRaw(JSON.parse(raw), "Pasted JSON");
    } catch (err) {
      fb.textContent = `Invalid JSON: ${err.message}`;
    }
  });

  [oddsModal, propModal, ppModal].forEach(m => {
    m.addEventListener("click", e => { if (e.target === m) { if (m === oddsModal) activeOddsModalGameId = null; m.classList.add("hidden"); m.classList.remove("flex"); } });
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape") { activeOddsModalGameId = null; [oddsModal, propModal, ppModal].forEach(m => { m.classList.add("hidden"); m.classList.remove("flex"); }); }
  });


  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("error", (ev) => {
      try { logTerminal("WARN", `Runtime error: ${ev?.message || "Unknown error"}`, "warn"); } catch (_) {}
    });
    window.addEventListener("unhandledrejection", (ev) => {
      try { logTerminal("WARN", `Async error: ${ev?.reason?.message || ev?.reason || "Unhandled rejection"}`, "warn"); } catch (_) {}
    });
  }

  if (typeof window !== "undefined") {
    window.__QUANT_STATE__ = state;
    window.renderAll = renderAll;
    window.AppUI = window.AppUI || {};
    window.AppUI.renderKpi = renderCalibrationKpis;
    window.AppUI.renderStats = renderCalibrationKpis;
  }
  initDashboardData(false);
})();
