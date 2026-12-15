/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-refresh.js — ESPN Sync, Odds Refresh & Dashboard Hydration (UMD)
 *
 * Developer Notes:
 * - Owns the main refresh lock and the auto-refresh timer schedule.
 * - Cache hydration, calibration, snapshots, and feature-store rebuild behavior is unchanged.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiRefresh = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createRefreshTools(ctx) {
    const {
      ALL_ESPN_LEAGUES,
      ESPN_SCOREBOARD_LIMIT,
      SPORT_CONFIG,
      autoGradeBetLedger,
      buildTeamAndPropFeatureStore,
      canonicalTeamKey,
      dedupeFuturesList,
      dedupeGamesList,
      dedupePropsList,
      dedupeProvidersList,
      evaluateAllProps,
      fetchBetBetterFeeds,
      fetchEspnCoreCalendar,
      fetchEspnEventOdds,
      fetchEspnFutures,
      fetchEspnGameSummaryWithFallback,
      fetchEspnLeagueStatistics,
      fetchEspnNowNews,
      fetchEspnPropBets,
      fetchEspnProviders,
      fetchEspnScoreboardWithFallback,
      fetchEspnStandings,
      fetchEspnTeamHistory,
      fetchJsonWithTimeout,
      fetchPrizePicksLiveViaProxy,
      getClientClvSummary,
      hydrateSettingsFromCache,
      idbReadPayload,
      isGameConcluded,
      isGameLive,
      loadDataCache,
      logTerminal,
      mapWithConcurrency,
      parseEspnBoxScoreJson,
      parseEspnGolfTournaments,
      parseEspnLeagueInjuriesJson,
      parseEspnScoreboard,
      parseEspnSummaryInjuriesAndLineups,
      parseEspnTeamBoxStatsJson,
      ratingStore,
      rebuildSpforgeAgg,
      rebuildTeamInjuriesFromStore,
      recordClientOddsSnapshots,
      refreshAllTrackedPlayers,
      renderAll,
      renderProviderSyncBadge,
      runEspnCalibration,
      sanitizeCachedGame,
      sanitizeCachedProp,
      saveDataCache,
      seedRatingsFromGames,
      setSyncStatus,
      setTerminalProgress,
      state,
      yyyymmddOffset
    } = ctx;
  let isRefreshing = false;
  const getIsRefreshing = () => isRefreshing;
  const setIsRefreshing = (v) => { isRefreshing = v; };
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
    if (getIsRefreshing()) return;
    setIsRefreshing(true);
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
      setIsRefreshing(false);
    }
  }

  async function refreshOddsOnly() {
    if (getIsRefreshing()) return;
    setIsRefreshing(true);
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
      setIsRefreshing(false);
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

    return Object.freeze({
      refreshFromEspn,
      refreshOddsOnly,
      initDashboardData,
      getIsRefreshing,
      scheduleAutoRefresh
    });
  }

  return Object.freeze({ createRefreshTools });
});
