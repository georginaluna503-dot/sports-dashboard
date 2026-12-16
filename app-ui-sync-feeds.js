/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-sync-feeds.js — Supplemental Feed Pipeline (UMD)
 *
 * Developer Notes:
 * - Runs completed box scores, league injuries, providers/futures,
 *   BetBetter, PrizePicks, news, standings and team history sync.
 * - Returns live providers/futures to the refresh orchestrator.
 * - Reads and writes refresh data only through the refresh store.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiSyncFeeds = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createSyncFeedsTools(ctx) {
    const {
      SPORT_CONFIG,
      canonicalTeamKey,
      dedupePropsList,
      fetchBetBetterFeeds,
      fetchEspnFutures,
      fetchEspnGameSummaryWithFallback,
      fetchEspnLeagueStatistics,
      fetchEspnNowNews,
      fetchEspnProviders,
      fetchEspnStandings,
      fetchEspnTeamHistory,
      fetchJsonWithTimeout,
      fetchPrizePicksLiveViaProxy,
      logTerminal,
      mapWithConcurrency,
      parseEspnBoxScoreJson,
      parseEspnLeagueInjuriesJson,
      parseEspnTeamBoxStatsJson,
      feedsStore,
      propsStore,
      scoresStore,
      settingsStore,
      recordSummaryMetrics
    } = ctx;

    async function runSupplementalFeeds({ espnTargets, gamesToEnrich, dsConc, dsTimeout }) {
      const settings = settingsStore.getDataSettings();
      // Parse box scores from most-recent completed ESPN games with a per-league quota
      const completedSorted = scoresStore.getScores()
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
            if (typeof recordSummaryMetrics === "function" && sumJson) {
              try {
                const feats = await recordSummaryMetrics(g.espnEventId || g.id, sumJson, g.sport);
                if (feats) g.advancedSummary = feats;
              } catch (_) {}
            }
            if (count > 0 || teamEffCount > 0) logTerminal("PARSE", `Completed Box ${g.away}@${g.home}: ${count} player, ${teamEffCount} team stats extracted.`);
          } catch (_) {}
        }),
        (async () => {
          if (!settings.enableEspnSite) return;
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
          if (!settings.enableEspnCore) return;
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
              propsStore.setProps(dedupePropsList([...ppLive, ...propsStore.getProps()]));
            }
          }
        })(),
        (async () => {
          if (typeof fetchEspnNowNews === "function") {
            const newsItems = await fetchEspnNowNews(12, dsTimeout);
            if (Array.isArray(newsItems) && newsItems.length) feedsStore.setNews(newsItems);
          }
        })(),
        (async () => {
          if (!settings.enableEspnSite || typeof fetchEspnStandings !== "function") return;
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
                feedsStore.getLeagueStats()[`${cfg.sportCat}:${cfg.league}`] = { updatedAt: Date.now(), categories: lgStats.slice(0, 8) };
              }
            } catch (_) {}
          });
          if (collected.length) {
            const sportCat = settingsStore.getSportCat();
            const prev = sportCat !== "all" ? feedsStore.getStandings().filter(s => s.sport !== sportCat) : [];
            feedsStore.setStandings([...collected, ...prev]);
            logTerminal("PARSE", `Standings synced: ${collected.length} team rows.`);
          }
          if (typeof fetchEspnTeamHistory === "function" && gamesToEnrich.length) {
            const histTasks = [];
            const seenHist = new Set();
            for (const g of gamesToEnrich.slice(0, 10)) {
              const cfg = { sport: g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport, league: g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase() };
              for (const [tid, tname] of [[g.homeId, g.homeFull || g.home], [g.awayId, g.awayFull || g.away]]) {
                const hk = `${g.sport}:${canonicalTeamKey(tname)}`;
                if (tid && !feedsStore.getTeamHistory()[hk] && !seenHist.has(hk)) {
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
                feedsStore.getTeamHistory()[hk] = { winPct: (w + 0.5 * d) / tot, games: tot, summary: recStr, updatedAt: Date.now() };
              }
            });
          }
        })()
      ]);
      return { liveProviders, liveFutures };
    }

    return Object.freeze({ runSupplementalFeeds });
  }

  return Object.freeze({ createSyncFeedsTools });
});
