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
      fetchEspnScoreboardWithFallback,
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
      saveDataCache,
      scoresStore,
      state,
      evaluateAllMatchups,
      evaluateAllMatchupsAsync
    } = ctx;
    const persistLiveCache = () => {
      if (typeof saveDataCache !== "function") return;
      try { saveDataCache(); } catch (_) {}
    };

    let liveRefreshInFlight = false;
    let liveCountdownSec = 60;

    function getLiveCountdownSec() { return liveCountdownSec; }
    function setLiveCountdownSec(v) { liveCountdownSec = v; }
    function resetLiveCountdown() { liveCountdownSec = 60; }
    function getLiveRefreshIntervalSec() {
      return Math.max(15, Math.min(300, Number(state.dataSettings?.autoRefreshSec) || 60));
    }
    function getPriorityClosingGames(scores = scoresStore.getScores(), nowMs = Date.now()) {
      if (!Array.isArray(scores)) return [];
      return scores.filter(g => {
        if (!g || g.completed || isGameLive(g)) return false;
        const startTs = Number(g.startTimestamp) || Date.parse(g.date || "");
        return Number.isFinite(startTs) && (startTs - nowMs) > 0 && (startTs - nowMs) <= 15 * 60 * 1000;
      });
    }

    async function refreshLiveScoresFromEspn({ silent = false } = {}) {
      if (liveRefreshInFlight || getIsRefreshing() || state.dataSettings?.enableEspnSite === false) return false;
      liveRefreshInFlight = true;
      const btn = document.getElementById("btnRefreshLiveScores");
      if (btn && !silent) { btn.disabled = true; btn.textContent = "Refreshing..."; }
      let recorded = false;
      try {
        const dsConc = Math.max(2, Math.min(12, Number(state.dataSettings?.maxConcurrency) || 8));
        const dsTimeout = Math.max(2000, Math.min(15000, Number(state.dataSettings?.requestTimeoutMs) || 6500));
        const targets = ALL_ESPN_LEAGUES.filter(cfg => cfg && String(cfg.sportCat || "").toLowerCase() !== "esports" && String(cfg.league || "").toLowerCase() !== "lol");
        const fresh = [];
        await mapWithConcurrency(targets, dsConc, async (cfg) => {
          try {
            const url = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard?limit=${ESPN_SCOREBOARD_LIMIT}`;
            const json = typeof fetchEspnScoreboardWithFallback === "function"
              ? await fetchEspnScoreboardWithFallback(cfg, { limit: ESPN_SCOREBOARD_LIMIT, timeoutMs: dsTimeout })
              : await fetchJsonWithTimeout(url, dsTimeout);
            const parsed = parseEspnScoreboard(json, cfg.sportCat, cfg.label, cfg.league);
            if (parsed.length) fresh.push(...parsed);
          } catch (_) {}
        });
        if (fresh.length) {
          const byId = new Map(scoresStore.getScores().map(g => [g.id, g]));
          const hasSpread = ((typeof globalThis !== "undefined" && globalThis.RendererCore) || (typeof require === "function" ? require("./renderer-core.js") : null)).hasNum;
          const hasTotal = (v) => hasSpread(v) && Number(v) > 0;
          for (const fg of fresh) {
            const prev = byId.get(fg.id);
            const hasFreshMarket = Boolean(fg.hasRealMl) || hasSpread(fg.homeSpread) || hasTotal(fg.overUnder);
            if (prev) {
              const marketChanged = hasFreshMarket && (Boolean(fg.hasRealMl) && (fg.homeMl !== prev.homeMl || fg.awayMl !== prev.awayMl)
                || (hasSpread(fg.homeSpread) && Number(fg.homeSpread) !== Number(prev.homeSpread))
                || (hasTotal(fg.overUnder) && Number(fg.overUnder) !== Number(prev.overUnder)));
              const next = {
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
                homeSpread: hasSpread(fg.homeSpread) ? fg.homeSpread : prev.homeSpread,
                overUnder: hasTotal(fg.overUnder) ? fg.overUnder : prev.overUnder,
                homeMl: fg.hasRealMl ? fg.homeMl : prev.homeMl,
                awayMl: fg.hasRealMl ? fg.awayMl : prev.awayMl,
                oddsUpdatedAt: hasFreshMarket ? Date.now() : prev.oddsUpdatedAt
              };
              if (marketChanged) {
                // Fresh scoreboard lines supersede cached multi-book lines; stale
                // books must not override the new top-level market in the engine.
                delete next.allOdds;
                delete next.oddsConsensus;
                next.sourceQuoteAt = fg.sourceQuoteAt ?? null;
              }
              byId.set(fg.id, next);
            } else {
              byId.set(fg.id, hasFreshMarket ? { ...fg, oddsUpdatedAt: fg.oddsUpdatedAt || Date.now() } : fg);
            }
          }
          const prevScoresForClv = scoresStore.getScores().map(g => ({ id: g.id, espnEventId: g.espnEventId, status: g.status, statusState: g.statusState }));
          scoresStore.setScores(Array.from(byId.values()));
          // PRE -> IN_PROGRESS freeze listener on the live scoreboard poll.
          try {
            const pc = (typeof globalThis !== "undefined" && globalThis.AppPropClv) || (typeof window !== "undefined" && window.AppPropClv) || null;
            if (pc && typeof pc.observeScores === "function") {
              const fr = pc.observeScores(prevScoresForClv, scoresStore.getScores(), Array.isArray(state.props) ? state.props : [], { includeLive: false, workerUrl: String((state.dataSettings && (state.dataSettings.propsWorkerUrl || state.dataSettings.sharpFeedUrl)) || ""), state });
              if (fr && fr.snapshots && fr.snapshots.length && typeof pc.applyFrozenToLedger === "function") pc.applyFrozenToLedger(state, fr.snapshots);
            }
          } catch (_) {}
          // Re-evaluate matchups on every live refresh so the odds history
          // grows and synthetic-consensus steam moves are detected.
          try {
            let evalRows = [];
            if (typeof evaluateAllMatchupsAsync === "function") {
              evalRows = (await evaluateAllMatchupsAsync(scoresStore.getScores(), { force: true })) || [];
            } else if (typeof evaluateAllMatchups === "function") {
              evalRows = evaluateAllMatchups(scoresStore.getScores()) || [];
            }
            const steamCount = evalRows.filter(r => r && r.steamDetected).length;
            if (steamCount > 0) logTerminal("STEAM", `${steamCount} game(s) show a rapid market move (synthetic consensus).`, "warn");
          } catch (_) {}
          recordClientOddsSnapshots(scoresStore.getScores());
          recorded = true;
          persistLiveCache();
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
        return recorded;
      } finally {
        liveRefreshInFlight = false;
        if (btn && !silent) { btn.disabled = false; btn.textContent = "Refresh Live"; }
      }
    }

    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState !== "visible") return;
        const closingSoon = getPriorityClosingGames();
        const staleMs = Date.now() - (Number(state.liveLastUpdated) || 0);
        if (closingSoon.length > 0 || staleMs >= getLiveRefreshIntervalSec() * 1000) {
          refreshLiveScoresFromEspn({ silent: true }).catch(() => {});
        }
      });
    }
    if (typeof navigator !== "undefined" && navigator.serviceWorker && typeof navigator.serviceWorker.addEventListener === "function") {
      navigator.serviceWorker.addEventListener("message", (ev) => {
        if (ev?.data?.type !== "CLV_CLOSING_SNAPSHOT_TICK") return;
        refreshLiveScoresFromEspn({ silent: true })
          .then((recorded) => { if (!recorded) { recordClientOddsSnapshots(scoresStore.getScores()); persistLiveCache(); } })
          .catch(() => {});
      });
    }

    return Object.freeze({
      refreshLiveScoresFromEspn,
      getPriorityClosingGames,
      getLiveCountdownSec,
      setLiveCountdownSec,
      resetLiveCountdown,
      getLiveRefreshIntervalSec
    });
  }

  return Object.freeze({ createLiveTools });
});
