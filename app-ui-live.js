/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-live.js — Live ESPN Scoreboard Refresh & Countdown State (UMD)
 *
 * Developer Notes:
 * - Extracted from app-ui.js. Owns the live refresh lock, countdown seconds
 *   and refresh interval. Receives the main refresh lock from AppUiRefresh.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiLive = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createLiveTools(ctx) {
    const {
      ALL_ESPN_LEAGUES,
      ESPN_SCOREBOARD_LIMIT,
      autoGradeBetLedger,
      fetchJsonWithTimeout,
      getActiveOddsModalGameId,
      getIsRefreshing,
      isGameLive,
      logTerminal,
      mapWithConcurrency,
      openOddsModalForGameId,
      parseEspnScoreboard,
      recordClientOddsSnapshots,
      renderLiveScoresTab,
      scoresStore,
      state
    } = ctx;

    let liveRefreshInFlight = false;
    let liveCountdownSec = 60;

    function getLiveCountdownSec() { return liveCountdownSec; }
    function setLiveCountdownSec(v) { liveCountdownSec = v; }
    function resetLiveCountdown() { liveCountdownSec = 60; }
    function getLiveRefreshIntervalSec() {
      return Math.max(15, Math.min(300, Number(state.dataSettings?.autoRefreshSec) || 60));
    }

    async function refreshLiveScoresFromEspn({ silent = false } = {}) {
      if (liveRefreshInFlight || getIsRefreshing() || state.dataSettings?.enableEspnSite === false) return;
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
          const byId = new Map(scoresStore.getScores().map(g => [g.id, g]));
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
          scoresStore.setScores(Array.from(byId.values()));
          recordClientOddsSnapshots(scoresStore.getScores());
          if (typeof autoGradeBetLedger === "function") autoGradeBetLedger();
          if (!silent) logTerminal("LIVE", `Live ESPN scoreboard refreshed (${fresh.filter(isGameLive).length} live games).`, "ok");
        }
        state.liveLastUpdated = Date.now();
        liveCountdownSec = getLiveRefreshIntervalSec();
        renderLiveScoresTab();
        const activeId = getActiveOddsModalGameId();
        if (activeId && !document.getElementById("oddsModal")?.classList.contains("hidden")) {
          openOddsModalForGameId(activeId);
        }
      } finally {
        liveRefreshInFlight = false;
        if (btn && !silent) { btn.disabled = false; btn.textContent = "Refresh Live"; }
      }
    }

    return Object.freeze({
      refreshLiveScoresFromEspn,
      getLiveCountdownSec,
      setLiveCountdownSec,
      resetLiveCountdown,
      getLiveRefreshIntervalSec
    });
  }

  return Object.freeze({ createLiveTools });
});
