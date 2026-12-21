/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-refresh-store.js — Refresh Data Owners (UMD)
 *
 * Developer Notes:
 * - Creates one narrow owner per refresh data slice: scores, props,
 *   providers, feeds, cache and auto-refresh.
 * - Sync modules receive only the owner objects they need, not the whole
 *   dashboard state and not a generic all-purpose store.
 * - Writes go through the owning slice so each field has one owner.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiRefreshStore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createRefreshStore(ctx) {
    const { state, dedupeProvidersList, dedupeFuturesList } = ctx;
    const dedupeProviders = typeof dedupeProvidersList === "function"
      ? dedupeProvidersList
      : (list) => [...new Map((list || []).filter(Boolean).map(p => [String(p.id), p])).values()];
    const dedupeFutures = typeof dedupeFuturesList === "function"
      ? dedupeFuturesList
      : (list) => [...new Map((list || []).filter(Boolean).map(f => [`${f.sport}|${f.marketName}`, f])).values()];
    const scopeKey = (row) => {
      if (!row || typeof row !== "object") return "";
      const sport = String(row.sport || row.sportCat || "").toLowerCase();
      const league = String(row.league || "").toLowerCase();
      return sport && league ? `${sport}|${league}` : "";
    };
    const coveredSet = (fresh, coveredScopes) => {
      const set = new Set();
      for (const item of (Array.isArray(coveredScopes) ? coveredScopes : fresh)) {
        const key = typeof item === "string" ? String(item).toLowerCase().replace(":", "|") : scopeKey(item);
        if (key) set.add(key);
      }
      return set;
    };
    const keepUncovered = (list, covered, sportCat) => (list || []).filter(row => {
      if (!row) return false;
      const key = scopeKey(row);
      if (key && covered.has(key)) return false;
      if (covered.size > 0) return true;
      return Boolean(sportCat && sportCat !== "all");
    });

    const scores = Object.freeze({
      getScores: () => state.scores || [],
      setScores: (list) => { state.scores = list; },
      setGolfTournaments: (list) => { state.golfTournaments = list; },
      getDataSource: () => state.dataSource,
      setDataSource: (value) => { state.dataSource = value; },
      setLastUpdated: (value) => { state.lastUpdated = value; }
    });

    const props = Object.freeze({
      getProps: () => state.props || [],
      setProps: (list) => { state.props = list; },
      getBetBetterProps: () => state.betBetterProps || [],
      setBetBetterProps: (list) => { state.betBetterProps = list; }
    });

    const providers = Object.freeze({
      getProviders: () => state.providers || [],
      setProviders: (list) => { state.providers = list; },
      getFutures: () => state.futures || [],
      setFutures: (list) => { state.futures = list; },
      mergeProviders: (list, sportCat = "all", coveredScopes = null) => {
        const fresh = Array.isArray(list) ? list : [];
        const covered = coveredSet(fresh, coveredScopes);
        if (!fresh.length && !covered.size) return false;
        const prev = keepUncovered(state.providers || [], covered, sportCat);
        state.providers = dedupeProviders([...fresh, ...prev]);
        return true;
      },
      mergeFutures: (list, sportCat = "all", coveredScopes = null) => {
        const fresh = Array.isArray(list) ? list : [];
        const covered = coveredSet(fresh, coveredScopes);
        if (!fresh.length && !covered.size) return false;
        const prev = keepUncovered(state.futures || [], covered, sportCat);
        state.futures = dedupeFutures([...fresh, ...prev]);
        return true;
      },
      getProviderSync: () => state.providerSync || {},
      setProviderSync: (map) => { state.providerSync = map; },
      setProviderSyncEntry: (key, value) => { state.providerSync[key] = value; }
    });

    const feeds = Object.freeze({
      getStandings: () => state.standings || [],
      setStandings: (list) => { state.standings = list; },
      getTeamHistory: () => state.teamHistory || {},
      setTeamHistory: (map) => { state.teamHistory = map; },
      getLeagueStats: () => state.leagueStats || {},
      setLeagueStats: (map) => { state.leagueStats = map; },
      setLeagueStatsEntry: (key, value) => { state.leagueStats = { ...(state.leagueStats || {}), [key]: value }; },
      setTeamHistoryEntry: (key, value) => { state.teamHistory = { ...(state.teamHistory || {}), [key]: value }; },
      getNews: () => state.news || [],
      setNews: (list) => { state.news = list; },
      getSlowFeedCache: () => state.slowFeedCache || {},
      setSlowFeedCache: (map) => { state.slowFeedCache = map || {}; },
      markSlowFeedCached: (group, key, at) => {
        const cur = state.slowFeedCache && typeof state.slowFeedCache === "object" ? state.slowFeedCache : {};
        if (at === undefined) { state.slowFeedCache = { ...cur, [group]: key }; return; }
        if (key === null || key === undefined || key === "") { state.slowFeedCache = { ...cur, [group]: at }; return; }
        const prev = cur[group] && typeof cur[group] === "object" && !Array.isArray(cur[group]) ? cur[group] : {};
        state.slowFeedCache = { ...cur, [group]: { ...prev, [String(key)]: at } };
      }
    });

    const cache = Object.freeze({
      getBetBetterRankings: () => state.betBetterRankings || [],
      setBetBetterRankings: (list) => { state.betBetterRankings = list; },
      setBetBetterPredictions: (list) => { state.betBetterPredictions = list; },
      getPregameSnapshots: () => state.pregameSnapshots || {},
      setPregameSnapshots: (map) => { state.pregameSnapshots = map; },
      getBetLedger: () => state.betLedger || [],
      setBetLedger: (list) => { state.betLedger = list; },
      getSharpFeed: () => state.sharpFeed || null,
      setSharpFeed: (value) => { state.sharpFeed = value || null; },
      setBacktestResults: (value) => { state.backtestResults = value; }
    });

    const autoRefresh = Object.freeze({
      getAutoRefreshOn: () => Boolean(state.autoRefreshOn),
      setAutoRefreshOn: (value) => { state.autoRefreshOn = value; },
      getAutoRefreshTimer: () => state.autoRefreshTimer,
      setAutoRefreshTimer: (value) => { state.autoRefreshTimer = value; },
      getAutoRefreshSec: () => Number(state.dataSettings?.autoRefreshSec) || 60
    });

    const settings = Object.freeze({
      getSportCat: () => state.sportCat,
      getLeagueFilter: () => state.leagueFilter || "ALL",
      getDataSettings: () => state.dataSettings || {}
    });

    return Object.freeze({ scores, props, providers, feeds, cache, autoRefresh, settings });
  }

  return Object.freeze({ createRefreshStore });
});
