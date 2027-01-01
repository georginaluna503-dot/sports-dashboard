/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-scoreboard-sync.js — ESPN Scoreboard Sync (UMD)
 *
 * Developer Notes:
 * - Fetches today, upcoming and lookback scoreboards.
 * - Skips esports feeds, uses per-date scoreboards (ESPN 400s on soccer ranges), calendar discovery and UCL core fallback.
 * - Returns fetched games/live hits without starting odds enrichment.
 * - Reads and writes refresh data only through the refresh store.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiScoreboardSync = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createScoreboardSyncTools(ctx) {
    const {
      ALL_ESPN_LEAGUES,
      ESPN_SCOREBOARD_LIMIT,
      dedupeGamesList,
      fetchEspnCoreCalendar,
      fetchEspnScoreboardWithFallback,
      fetchJsonWithTimeout,
      isGameConcluded,
      logTerminal,
      mapWithConcurrency,
      parseEspnGolfTournaments,
      parseEspnScoreboard,
      providersStore,
      recordClientOddsSnapshots,
      renderProviderSyncBadge,
      seedRatingsFromGames,
      scoresStore,
      setSyncStatus,
      setTerminalProgress,
      settingsStore,
      yyyymmddOffset
    } = ctx;

    const supportedTargets = (list) => (Array.isArray(list) ? list : [])
      .filter(cfg => cfg && String(cfg.sportCat || "").toLowerCase() !== "esports" && String(cfg.league || "").toLowerCase() !== "lol");

    function buildScoreboardTasks(espnTargets, dates) {
      const tasks = [];
      for (const cfg of espnTargets) {
        const base = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard`;
        tasks.push({ cfg, url: `${base}?limit=${ESPN_SCOREBOARD_LIMIT}`, isToday: true });
      }
      for (const d of dates) {
        for (const cfg of espnTargets) {
          const base = `https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/scoreboard`;
          tasks.push({ cfg, url: `${base}?dates=${d}&limit=${ESPN_SCOREBOARD_LIMIT}`, isToday: false });
        }
      }
      return tasks;
    }

    function mergeGolfTournaments(tours) {
      if (!tours.length) return;
      const byTour = new Map();
      for (const t of tours) {
        const prev = byTour.get(t.id);
        if (!prev || (t.players?.length || 0) >= (prev.players?.length || 0)) byTour.set(t.id, t);
      }
      scoresStore.setGolfTournaments(Array.from(byTour.values()));
    }

    function readSyncSettings() {
      const settings = settingsStore.getDataSettings();
      return {
        settings,
        concurrency: Math.max(2, Math.min(12, Number(settings?.maxConcurrency) || 12)),
        timeoutMs: Math.max(2000, Math.min(15000, Number(settings?.requestTimeoutMs) || 6500)),
        upcomingDays: Math.max(1, Math.min(14, Number(settings?.espnUpcomingDays) || 7))
      };
    }

    const keepValidTennisFinal = (g) => String(g?.sport || "").toLowerCase() !== "tennis" || !isGameConcluded(g) || Boolean(globalThis.StatsUtils?.isValidCompletedGame?.(g));

    async function fetchFullScoreboards() {
      const scopedSport = settingsStore.getSportCat();
      const scopedLeague = String(settingsStore.getLeagueFilter ? settingsStore.getLeagueFilter() : "ALL").toUpperCase();
      const allTargets = (scopedSport === "all" ? ALL_ESPN_LEAGUES : ALL_ESPN_LEAGUES.filter(l => l.sportCat === scopedSport)).filter(l => scopedLeague === "ALL" || String(l.label || "").toUpperCase() === scopedLeague);
      const espnTargets = supportedTargets(allTargets);
      setTerminalProgress(12, "Fetching ESPN scoreboards (today + next 7d upcoming & last 3d)...", true);
      const { settings, concurrency: dsConc, timeoutMs: dsTimeout, upcomingDays: upDays } = readSyncSettings();
      const backDays = Math.max(1, Math.min(7, Number(settings?.espnLookbackDays) || 3));
      const calDates = [];
      // Include the browser-local current date: ESPN's undated "today" can lag behind it.
      for (let d = 0; d <= upDays; d++) calDates.push(yyyymmddOffset(d));
      for (let d = 1; d <= backDays; d++) calDates.push(yyyymmddOffset(-d));
      const fetchedGames = [];
      const fetchedGolfTournaments = [];
      let liveHits = 0;
      const failedLeagueKeys = new Set();
      const leagueKeyFor = (cfg) => `${cfg.sportCat}|${String(cfg.league || "").toLowerCase()}`;
      const gameLeagueKeys = (g) => {
        const out = [];
        if (g && g.sport) { if (g.espnLeague) out.push(`${g.sport}|${String(g.espnLeague).toLowerCase()}`); if (g.league) out.push(`${g.sport}|${String(g.league).toLowerCase()}`); }
        return out;
      };
      const mergeScoreboardGames = () => {
        const sportCat = settingsStore.getSportCat();
        const leagueFilter = String(settingsStore.getLeagueFilter ? settingsStore.getLeagueFilter() : "ALL").toUpperCase();
        const targetLabels = new Set(espnTargets.map(t => String(t.label || "").toUpperCase()));
        const targetLeagues = new Set(espnTargets.map(t => `${t.sportCat}|${String(t.league || "").toLowerCase()}`));
        const cached = scoresStore.getScores();
        const preserved = cached.filter(g => {
          if (!g || !keepValidTennisFinal(g)) return false;
          if (sportCat !== "all" && g.sport !== sportCat) return true;
          if (leagueFilter !== "ALL" && !targetLabels.has(String(g.league || "").toUpperCase()) && !gameLeagueKeys(g).some(k => targetLeagues.has(k))) return true;
          // Keep concluded rows (imports/archives); fresh copies win in dedupeGamesList.
          if (isGameConcluded(g)) return true;
          // Keep cached upcoming/live rows from leagues whose request failed.
          return gameLeagueKeys(g).some(k => failedLeagueKeys.has(k));
        });
        scoresStore.setScores(dedupeGamesList([...fetchedGames, ...preserved]));
      };
      const scoreboardTasks = buildScoreboardTasks(espnTargets, calDates);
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
          failedLeagueKeys.add(leagueKeyFor(cfg)); const msg = String(err && err.message ? err.message : err || "");
          // Expected cancellation/timeout aborts are not provider failures.
          if ((err && err.name === "AbortError") || /signal is aborted|aborted without reason|superseded/i.test(msg)) { logTerminal("PARSE", `${cfg.label} Scoreboard request cancelled (superseded).`); return; }
          if (isToday) logTerminal("WARN", `${cfg.label} Scoreboard (${msg}).`, "warn");
        }
      };
      const todayTasks = scoreboardTasks.filter(t => t.isToday);
      const otherDateTasks = scoreboardTasks.filter(t => !t.isToday);
      if (settings.enableEspnSite) {
        await mapWithConcurrency(todayTasks, dsConc, runScoreboardTask);
        if (fetchedGames.length > 0) {
          mergeScoreboardGames();
          scoresStore.setDataSource(`Live ESPN (${liveHits} feeds)`);
          providersStore.setProviderSyncEntry("espnSite", { status: "ok", detail: `${Math.round((liveHits / Math.max(1, espnTargets.length)) * 100)}% (${liveHits}/${espnTargets.length})` });
          seedRatingsFromGames(scoresStore.getScores());
          recordClientOddsSnapshots(scoresStore.getScores());
          renderProviderSyncBadge();
          setSyncStatus("syncing", `Loaded ${scoresStore.getScores().length} today's games — syncing upcoming...`);
        }
        await mapWithConcurrency(otherDateTasks, dsConc, runScoreboardTask);
      }
      if (settings.enableEspnSite && extraCalendarTasks.length) {
        await mapWithConcurrency(extraCalendarTasks, dsConc, async ({ cfg, url }) => {
          try {
            const json = await fetchJsonWithTimeout(url, dsTimeout);
            const parsed = parseEspnScoreboard(json, cfg.sportCat, cfg.label, cfg.league);
            if (parsed.length) {
              fetchedGames.push(...parsed);
              logTerminal("PARSE", `${cfg.label} Next Matchday: ${parsed.length} games parsed.`);
            }
          } catch (_) { failedLeagueKeys.add(leagueKeyFor(cfg)); }
        });
      }
      const hasUclInFetched = fetchedGames.some(g => g.espnLeague === "uefa.champions" || g.league === "UCL");
      const uclRequested = espnTargets.some(c => c.league === "uefa.champions");
      if (!hasUclInFetched && uclRequested && settings.enableEspnCore !== false) {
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
      providersStore.setProviderSyncEntry("espnSite", liveHits > 0
        ? { status: "ok", detail: `${espnPct}% (${liveHits}/${espnTargets.length})` }
        : { status: "warn", detail: "0% (0 feeds)" });
      renderProviderSyncBadge();
      if (fetchedGames.length > 0) mergeScoreboardGames();
      mergeGolfTournaments(fetchedGolfTournaments);
      scoresStore.setDataSource(fetchedGames.length > 0
        ? `Live ESPN (${liveHits} feeds)`
        : (scoresStore.getScores().length > 0 ? scoresStore.getDataSource() : "ESPN Offline (0 Live Events)"));

      return { espnTargets, fetchedGames, dsConc, dsTimeout };
    }

    async function fetchOddsScoreboards() {
      const scopedSport = settingsStore.getSportCat(); const scopedLeague = String(settingsStore.getLeagueFilter ? settingsStore.getLeagueFilter() : "ALL").toUpperCase(); const espnTargets = supportedTargets((scopedSport === "all" ? ALL_ESPN_LEAGUES : ALL_ESPN_LEAGUES.filter(l => l.sportCat === scopedSport)).filter(l => scopedLeague === "ALL" || String(l.label || "").toUpperCase() === scopedLeague)); const targetLabels = new Set(espnTargets.map(t => String(t.label || "").toUpperCase())); const targetLeagues = new Set(espnTargets.map(t => `${t.sportCat}|${String(t.league || "").toLowerCase()}`));
      const freshGames = [];
      const failedLeagueKeys = new Set();
      let liveHits = 0;
      const leagueKeyFor = (cfg) => `${cfg.sportCat}|${String(cfg.league || "").toLowerCase()}`;
      const gameLeagueKeys = (g) => {
        const out = [];
        if (g && g.sport) { if (g.espnLeague) out.push(`${g.sport}|${String(g.espnLeague).toLowerCase()}`); if (g.league) out.push(`${g.sport}|${String(g.league).toLowerCase()}`); }
        return out;
      };
      const { settings, concurrency: roConc, timeoutMs: roTimeout, upcomingDays: roUpDays } = readSyncSettings();
      const upcomingDates = [];
      // Include the browser-local current date: ESPN's undated "today" can lag behind it.
      for (let d = 0; d <= roUpDays; d++) upcomingDates.push(yyyymmddOffset(d));
      const oddsTasks = buildScoreboardTasks(espnTargets, upcomingDates);
      const roGolfTours = [];
      if (settings?.enableEspnSite !== false) await mapWithConcurrency(oddsTasks, roConc, async ({ cfg, url, isToday }) => {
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
        } catch (_) { failedLeagueKeys.add(leagueKeyFor(cfg)); }
      });
      mergeGolfTournaments(roGolfTours);
      if (freshGames.length) {
        const preserved = scoresStore.getScores().filter(g => { if (!g || !keepValidTennisFinal(g)) return false; if (scopedSport !== "all" && g.sport !== scopedSport) return true; if (scopedLeague !== "ALL" && !targetLabels.has(String(g.league || "").toUpperCase()) && !gameLeagueKeys(g).some(k => targetLeagues.has(k))) return true;
          if (isGameConcluded(g)) return true;
          return gameLeagueKeys(g).some(k => failedLeagueKeys.has(k));
        });
        scoresStore.setScores(dedupeGamesList([...freshGames, ...preserved]));
      }
      return { liveHits };
    }

    return Object.freeze({ fetchFullScoreboards, fetchOddsScoreboards });
  }

  return Object.freeze({ createScoreboardSyncTools });
});
