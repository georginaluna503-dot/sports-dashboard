/* ═══════════════════════════════════════════════════════════════════════
 * app-ui.js — Dashboard State, ESPN/Feed Sync & UI Event Orchestration
 *
 * Developer Notes:
 * - Architecture: Owns `state`, localStorage/IndexedDB cache, ESPN/odds feed
 *   polling, modal wiring, and tab routing (`tab-ledger` included).
 *   View rendering is delegated to AppRenderers (`app-renderers.js`), i18n to
 *   DashboardI18n (`dashboard-i18n.js`), and Bet Ledger actions/import/export
 *   to LedgerController (`ledger-controller.js`). Feature logic lives in
 *   app-ui-render.js, app-ui-refresh.js, app-ui-actions.js, app-ui-settings.js,
 *   app-ui-modals.js, app-ui-events-core.js, and app-ui-events-data.js;
 *   this file keeps state setup, live refresh and module orchestration.
 * - Dependency wiring: every domain module receives the shared `uiCtx`
 *   object and destructures only the keys it declares; module results are
 *   added to `uiCtx` after creation.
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
  const CAL = window.Calibration;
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
      openOddsModalForGameId: (id) => openOddsModalForGameId(id),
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
  let liveCountdownSec = 60;
  const getLiveCountdownSec = () => liveCountdownSec;
  const setLiveCountdownSec = (v) => { liveCountdownSec = v; };
  let _LC = null;
  const setLedgerController = (v) => { _LC = v; };
  function autoGradeBetLedger() { return _LC ? _LC.autoGradeBetLedger() : 0; }
  const getActiveOddsModalGameId = () => activeOddsModalGameId;
  const setActiveOddsModalGameId = (v) => { activeOddsModalGameId = v; };
  const oddsModal = document.getElementById("oddsModal");
  const propModal = document.getElementById("propModal");
  const ppModal = document.getElementById("ppModal");
  /* Shared module context: every domain module receives this one object and
     reads only the keys it declares. Values produced by a module are added as
     soon as that module exists, so dependency lists are not duplicated here. */
  const uiCtx = {
    ALL_ESPN_LEAGUES, CAL, SPORT_CONFIG, buildScoreLookupIndex, cmpNullableNum, cmpNullableOdds, escapeHtml,
    evaluateAllMatchups, getGameTimeMs, getSportEmoji, isGameLive, isGamePlayingSoon, isPropGameConcluded,
    ratingStore, renderBetBetterPage, renderBetLedger, renderCalendarTab, renderCharts, renderDataSourcesTab,
    renderFuturesTab, renderGolfTab, renderLab, renderLiveScoresTab, renderMarketsTable, renderPropMarketPills,
    renderPropsTable, renderProviderSyncBadge, renderRecapAndStandingsTab, state, updateCacheUi,
    ESPN_SCOREBOARD_LIMIT, autoGradeBetLedger, buildTeamAndPropFeatureStore, canonicalTeamKey,
    dedupeFuturesList, dedupeGamesList, dedupePropsList, dedupeProvidersList, evaluateAllProps,
    fetchBetBetterFeeds, fetchEspnCoreCalendar, fetchEspnEventOdds, fetchEspnFutures,
    fetchEspnGameSummaryWithFallback, fetchEspnLeagueStatistics, fetchEspnNowNews, fetchEspnPropBets,
    fetchEspnProviders, fetchEspnScoreboardWithFallback, fetchEspnStandings, fetchEspnTeamHistory,
    fetchJsonWithTimeout, fetchPrizePicksLiveViaProxy, getClientClvSummary, getIsRefreshing: () => isRefreshing,
    hydrateSettingsFromCache, idbReadPayload, isGameConcluded, loadDataCache, logTerminal, mapWithConcurrency,
    parseEspnBoxScoreJson, parseEspnGolfTournaments, parseEspnLeagueInjuriesJson, parseEspnScoreboard,
    parseEspnSummaryInjuriesAndLineups, parseEspnTeamBoxStatsJson, rebuildSpforgeAgg,
    rebuildTeamInjuriesFromStore, recordClientOddsSnapshots, refreshAllTrackedPlayers, runEspnCalibration,
    sanitizeCachedGame, sanitizeCachedProp, saveDataCache, seedRatingsFromGames,
    setIsRefreshing: (v) => { isRefreshing = v; }, setSyncStatus, setTerminalProgress, yyyymmddOffset,
    fmtGameDateTime, fmtOdds, fmtSpread, scheduleAutoRefresh, oddsModal, ppModal, propModal, setActiveOddsModalGameId, noVigTwoWay,
    parsePrizePicksProjectionsAsync, BETBETTER_LEAGUES, clearDataCache, debounce, extractBetBetterArray,
    fetchEspnHistoricalBacktest, getLiveCountdownSec, getLiveRefreshIntervalSec, parseBetBetterProps,
    refreshLiveScoresFromEspn, renderBacktestPanel, renderTerminal, runEspnWalkForwardBacktest,
    setLiveCountdownSec, canonicalPlayerKey, clamp, getActiveOddsModalGameId, impliedProb,
    normalizePlayerStatKey, refreshEspnSinglePlayer, setLedgerController,
  };

  const _renderTools = window.AppUiRender.createRenderTools(uiCtx);
  const { applyDashboardLanguage, renderCalibrationKpis, renderAll } = _renderTools;
  Object.assign(uiCtx, { applyDashboardLanguage, renderAll });

  const _actionTools = window.AppUiActions.createActionTools(uiCtx);
  const { downloadJsonFile, mergeImportedGamesIntoScores, applyTheme, applyMobileViewState } = _actionTools;
  Object.assign(uiCtx, { downloadJsonFile, mergeImportedGamesIntoScores, applyTheme, applyMobileViewState });

  const _refreshTools = window.AppUiRefresh.createRefreshTools(uiCtx);
  const { refreshFromEspn, refreshOddsOnly, initDashboardData } = _refreshTools;
  Object.assign(uiCtx, { refreshFromEspn, refreshOddsOnly });

  function scheduleAutoRefresh() {
    if (state.autoRefreshTimer) { clearInterval(state.autoRefreshTimer); state.autoRefreshTimer = null; }
    const dot = document.getElementById("autoRefreshDot");
    const lbl = document.getElementById("autoRefreshLabel");
    if (state.autoRefreshOn) {
      const sec = Math.max(15, Math.min(600, Number(state.dataSettings?.autoRefreshSec) || 60));
      if (dot) dot.className = "h-2 w-2 rounded-full bg-emerald-400 animate-pulse";
      if (lbl) lbl.textContent = `Auto: ${sec}s`;
      state.autoRefreshTimer = setInterval(() => refreshFromEspn(), sec * 1000);
    } else {
      if (dot) dot.className = "h-2 w-2 rounded-full bg-slate-500";
      if (lbl) lbl.textContent = "Auto: Off";
    }
  }

  const _settingsTools = window.AppUiSettings.createSettingsTools(uiCtx);
  const { findPropByIdAnyStore, syncDataSettingsForm } = _settingsTools;
  Object.assign(uiCtx, { findPropByIdAnyStore, syncDataSettingsForm });

  const _modalTools = window.AppUiModals.createModalTools(uiCtx);
  const { openOddsModalForGameId, openPropModalById, ingestPrizePicksRaw } = _modalTools;
  Object.assign(uiCtx, { openOddsModalForGameId, openPropModalById, ingestPrizePicksRaw });

  /* ───────────────────────────────────────────────────────────────
   * 10. RENDERING
   * ─────────────────────────────────────────────────────────────── */
  function fmtOdds(o) { if (o === null || o === undefined || o === "") return "—"; const n = Number(o); return (!Number.isFinite(n) || n === 0) ? "—" : (n > 0 ? `+${n}` : `${n}`); }
  function fmtSpread(s) { if (s === null || s === undefined || s === "") return "—"; const n = Number(s); if (!Number.isFinite(n)) return "—"; if (Math.abs(n) < 1e-6) return "PK"; return n > 0 ? `+${n}` : `${n}`; }


  function getLiveRefreshIntervalSec() {
    return Math.max(15, Math.min(300, Number(state.dataSettings?.autoRefreshSec) || 60));
  }
  let liveRefreshInFlight = false;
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
  const _eventsCore = window.AppUiEventsCore.createCoreBindings(uiCtx);
  _eventsCore.bindEvents();

  const _eventsData = window.AppUiEventsData.createDataBindings(uiCtx);
  _eventsData.bindEvents();


  if (typeof window !== "undefined") {
    window.__QUANT_STATE__ = state;
    window.renderAll = renderAll;
    window.AppUI = window.AppUI || {};
    window.AppUI.renderKpi = renderCalibrationKpis;
  }
  initDashboardData(false);
})();
