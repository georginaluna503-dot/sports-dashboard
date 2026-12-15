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
    const { state } = ctx;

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
      setNews: (list) => { state.news = list; }
    });

    const cache = Object.freeze({
      getBetBetterRankings: () => state.betBetterRankings || [],
      setBetBetterRankings: (list) => { state.betBetterRankings = list; },
      setBetBetterPredictions: (list) => { state.betBetterPredictions = list; },
      getPregameSnapshots: () => state.pregameSnapshots || {},
      setPregameSnapshots: (map) => { state.pregameSnapshots = map; },
      getBetLedger: () => state.betLedger || [],
      setBetLedger: (list) => { state.betLedger = list; },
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
      getDataSettings: () => state.dataSettings || {}
    });

    return Object.freeze({ scores, props, providers, feeds, cache, autoRefresh, settings });
  }

  return Object.freeze({ createRefreshStore });
});
