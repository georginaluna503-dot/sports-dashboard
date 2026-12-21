/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-sync-feeds.js — Supplemental Feed Pipeline (UMD)
 *
 * Developer Notes:
 * - Runs completed box scores, injuries, providers/futures, BetBetter,
 *   PrizePicks, news, standings, league stats and team history.
 * - Tracks slow-feed freshness per league and team, and caches successful
 *   empty results. Stale feeds refresh in the background without overlap.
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
      SPORT_CONFIG, canonicalTeamKey, dedupeFuturesList, dedupePropsList, dedupeProvidersList,
      fetchBetBetterFeeds, fetchEspnFutures, fetchEspnGameSummaryWithFallback, fetchEspnLeagueStatistics,
      fetchEspnNowNews, fetchEspnProviders, fetchEspnStandings, fetchEspnTeamHistory, fetchJsonWithTimeout,
      fetchPrizePicksLiveViaProxy, logTerminal, mapWithConcurrency, parseEspnBoxScoreJson,
      parseEspnLeagueInjuriesJson, parseEspnTeamBoxStatsJson, feedsStore, propsStore, providersStore,
      scoresStore, settingsStore, recordSummaryMetrics, renderAll, saveDataCache
    } = ctx;
    let backgroundState = null, queuedBackground = null;
    const isStamp = (at) => Number.isFinite(Number(at)) && Number(at) > 0;
    const isFreshAt = (at, now, ttlMs) => isStamp(at) && now - Number(at) < ttlMs;
    const groupStamps = (cache, group) => cache[group] && typeof cache[group] === "object" && !Array.isArray(cache[group]) ? cache[group] : {};
    const unitStamp = (cache, group, key) => groupStamps(cache, group)[key];
    const planUnit = (needed, hasData, stamp, now, ttlMs) => {
      const fresh = isFreshAt(stamp, now, ttlMs), known = isStamp(stamp);
      return { foreground: needed && !fresh && !hasData && !known, background: needed && !fresh && (hasData || known) };
    };
    const markFresh = (group, key, at = Date.now()) => { if (typeof feedsStore.markSlowFeedCached === "function") feedsStore.markSlowFeedCached(group, key, at); };
    const targetKey = (cfg) => `${cfg.sportCat}:${String(cfg.league || "").toLowerCase()}`;
    const scopeOfCfg = (cfg) => ({ sport: cfg.sportCat, league: cfg.label || cfg.league });
    const rowMatchesCfg = (row, cfg) => Boolean(row && row.sport === cfg.sportCat && [cfg.league, cfg.label].some(l => l && String(row.league || "").toLowerCase() === String(l).toLowerCase()));
    const callFeed = async (fn, args) => {
      try { const res = await fn(...args); if (res === null || res === undefined) return { ok: false, data: null }; return res && typeof res === "object" && !Array.isArray(res) && typeof res.ok === "boolean" ? res : { ok: true, data: res }; }
      catch (_) { return { ok: false, data: null }; }
    };
    const setStatsEntry = (key, entry) => typeof feedsStore.setLeagueStatsEntry === "function" ? feedsStore.setLeagueStatsEntry(key, entry) : (feedsStore.getLeagueStats()[key] = entry);
    const setHistoryEntry = (key, entry) => typeof feedsStore.setTeamHistoryEntry === "function" ? feedsStore.setTeamHistoryEntry(key, entry) : (feedsStore.getTeamHistory()[key] = entry);
    async function fetchCore(tasks, dsConc) {
      const providers = [], futures = [], providerScopes = [], futureScopes = [], providerStamps = [], futureStamps = [];
      await mapWithConcurrency(tasks, Math.min(6, dsConc), async ({ cfg, key, providers: wantP, futures: wantF }) => {
        const [pRes, fRes] = await Promise.all([
          wantP ? callFeed(fetchEspnProviders, [cfg.sportCat, cfg, { result: true }]) : Promise.resolve(null),
          wantF ? callFeed(fetchEspnFutures, [cfg.sportCat, cfg, { result: true }]) : Promise.resolve(null)
        ]);
        const at = Date.now();
        if (pRes && pRes.ok) { providers.push(...(Array.isArray(pRes.data) ? pRes.data : [])); providerScopes.push(scopeOfCfg(cfg)); providerStamps.push({ key, at }); }
        if (fRes && fRes.ok) { futures.push(...(Array.isArray(fRes.data) ? fRes.data : [])); futureScopes.push(scopeOfCfg(cfg)); futureStamps.push({ key, at }); }
      });
      return { providers, futures, providerScopes, futureScopes, providerStamps, futureStamps };
    }
    function storeCore(data, sportCat) {
      const hasP = data.providerScopes.length > 0, hasF = data.futureScopes.length > 0;
      let storedP = false, storedF = false;
      if (hasP) {
        if (typeof providersStore?.mergeProviders === "function") { providersStore.mergeProviders(data.providers, sportCat, data.providerScopes); storedP = true; }
        else if (data.providers.length && typeof providersStore?.setProviders === "function") { providersStore.setProviders(dedupeProvidersList([...data.providers, ...(sportCat !== "all" ? (providersStore.getProviders?.() || []) : [])])); storedP = true; }
        else if (!data.providers.length && !(providersStore?.getProviders?.() || []).some(row => data.providerScopes.some(cfg => rowMatchesCfg(row, cfg)))) storedP = true;
        if (storedP) for (const s of data.providerStamps) markFresh("providers", s.key, s.at);
      }
      if (hasF) {
        if (typeof providersStore?.mergeFutures === "function") { providersStore.mergeFutures(data.futures, sportCat, data.futureScopes); storedF = true; }
        else if (data.futures.length && typeof providersStore?.setFutures === "function") { providersStore.setFutures(dedupeFuturesList([...data.futures, ...(sportCat !== "all" ? (providersStore.getFutures?.() || []).filter(f => f.sport !== sportCat) : [])])); storedF = true; }
        else if (!data.futures.length && !(providersStore?.getFutures?.() || []).some(row => data.futureScopes.some(cfg => rowMatchesCfg(row, cfg)))) storedF = true;
        if (storedF) for (const s of data.futureStamps) markFresh("futures", s.key, s.at);
      }
      return storedP || storedF;
    }
    async function fetchNews(dsTimeout) {
      const res = await callFeed(fetchEspnNowNews, [12, dsTimeout, { result: true }]);
      if (!res.ok || typeof feedsStore.setNews !== "function") return false;
      feedsStore.setNews(Array.isArray(res.data) ? res.data : []);
      markFresh("news", null, Date.now());
      return true;
    }
    async function fetchStandings(tasks, dsConc, dsTimeout) {
      const rows = [], succeededStandings = [], succeededStats = [], succeededInjuries = [];
      let totalLeagueInj = 0;
      await mapWithConcurrency(tasks, Math.min(4, dsConc), async ({ cfg, key, standings, stats, injuries }) => {
        const [sRes, lRes, injJson] = await Promise.all([
          standings ? callFeed(fetchEspnStandings, [cfg.sportCat, cfg, { result: true }]) : Promise.resolve(null),
          stats ? callFeed(fetchEspnLeagueStatistics, [cfg, null, dsTimeout, { result: true }]) : Promise.resolve(null),
          injuries ? fetchJsonWithTimeout(`https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/injuries`, dsTimeout).catch(() => null) : Promise.resolve(null)
        ]);
        const at = Date.now();
        if (sRes && sRes.ok) { rows.push(...(Array.isArray(sRes.data) ? sRes.data : [])); succeededStandings.push({ cfg, key, at }); }
        if (lRes && lRes.ok) {
          const list = Array.isArray(lRes.data) ? lRes.data : [];
          const categories = list.slice(0, 8).map(cat => {
            const slim = { name: cat?.name || cat?.displayName || "" };
            if (Array.isArray(cat?.leaders)) {
              slim.leaders = cat.leaders.slice(0, 8).map(ld => {
                const row = { value: ld?.value };
                const team = ld?.team?.abbreviation || ld?.team?.displayName || ld?.team?.shortDisplayName || "";
                const athlete = ld?.athlete?.displayName || ld?.athlete?.shortDisplayName || "";
                if (team) row.team = team;
                if (athlete) row.athlete = athlete;
                return row;
              });
            }
            return slim;
          });
          succeededStats.push({ key, at, entry: { updatedAt: at, categories } });
        }
        if (injJson) { try { totalLeagueInj += parseEspnLeagueInjuriesJson(injJson, cfg.sportCat); succeededInjuries.push({ key, at }); } catch (_) {} }
      });
      if (succeededStandings.length) {
        const keep = feedsStore.getStandings().filter(row => !succeededStandings.some(s => rowMatchesCfg(row, s.cfg)));
        feedsStore.setStandings([...rows, ...keep]);
        for (const s of succeededStandings) markFresh("standings", s.key, s.at);
        if (rows.length) logTerminal("PARSE", `Standings synced: ${rows.length} team rows.`);
      }
      for (const s of succeededStats) { setStatsEntry(s.key, s.entry); markFresh("leagueStats", s.key, s.at); }
      for (const s of succeededInjuries) markFresh("injuries", s.key, s.at);
      if (totalLeagueInj > 0) logTerminal("PARSE", `League Injury Reports: ${totalLeagueInj} player statuses synced.`);
      return { standings: succeededStandings.length > 0, leagueStats: succeededStats.length > 0, injuries: succeededInjuries.length > 0 };
    }
    function buildHistoryTasks(gamesToEnrich, cache, history, now, ttlMs, site) {
      const fg = [], bg = [], seen = new Set();
      for (const g of gamesToEnrich.slice(0, 10)) {
        const cfg = { sport: g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport, league: g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase() };
        for (const [tid, tname] of [[g.homeId, g.homeFull || g.home], [g.awayId, g.awayFull || g.away]]) {
          const hk = `${g.sport}:${canonicalTeamKey(tname)}`;
          if (!tid || seen.has(hk)) continue;
          seen.add(hk);
          const plan = planUnit(Boolean(site), Boolean(history[hk]), unitStamp(cache, "teamHistory", hk), now, ttlMs);
          if (plan.foreground) fg.push({ hk, cfg, tid });
          else if (plan.background) bg.push({ hk, cfg, tid });
          if (fg.length + bg.length >= 12) break;
        }
        if (fg.length + bg.length >= 12) break;
      }
      return { fg, bg };
    }
    async function fetchHistory(tasks, dsConc, dsTimeout) {
      let succeeded = 0;
      await mapWithConcurrency(tasks, Math.min(4, dsConc), async ({ hk, cfg, tid }) => {
        const res = await callFeed(fetchEspnTeamHistory, [cfg.sport, cfg, tid, dsTimeout, { result: true }]);
        if (!res.ok) return;
        const at = Date.now(), hJson = res.data;
        const recStr = hJson?.team?.record?.items?.[0]?.summary || hJson?.record?.items?.[0]?.summary || "";
        const mRec = String(recStr).match(/(\d+)-(\d+)(?:-(\d+))?/);
        let entry = { winPct: null, games: 0, summary: "", updatedAt: at };
        if (mRec) {
          const w = Number(mRec[1]), l = Number(mRec[2]), d = Number(mRec[3] || 0), tot = Math.max(1, w + l + d);
          entry = { winPct: (w + 0.5 * d) / tot, games: tot, summary: recStr, updatedAt: at };
        }
        setHistoryEntry(hk, entry);
        markFresh("teamHistory", hk, at);
        succeeded++;
      });
      return succeeded > 0;
    }
    function mergeFlaggedTasks(target, incoming, active, flags) {
      const map = new Map(target.map(t => [t.key, t]));
      for (const t of incoming) {
        const act = active.find(a => a.key === t.key), add = {};
        let any = false;
        for (const f of flags) { add[f] = Boolean(t[f] && !(act && act[f])); if (add[f]) any = true; }
        if (!any) continue;
        const cur = map.get(t.key);
        if (cur) { for (const f of flags) cur[f] = cur[f] || add[f]; }
        else { const next = { cfg: t.cfg, key: t.key, ...add }; map.set(t.key, next); target.push(next); }
      }
    }
    function mergeHistoryTasks(target, incoming, active) {
      const seen = new Set([...active, ...target].map(t => t.hk));
      for (const t of incoming) { if (!seen.has(t.hk)) { seen.add(t.hk); target.push(t); } }
    }
    const hasBgWork = (tasks) => Boolean(tasks.core.length || tasks.standings.length || tasks.history.length || tasks.news);
    async function drainBackground() {
      try {
        while (backgroundState) {
          const { tasks, params } = backgroundState;
          let changed = false;
          await Promise.allSettled([
            (async () => { if (tasks.core.length && storeCore(await fetchCore(tasks.core, params.dsConc), params.sportCat)) changed = true; })(),
            (async () => { if (tasks.news && await fetchNews(params.dsTimeout)) changed = true; })(),
            (async () => { if (tasks.standings.length) { const r = await fetchStandings(tasks.standings, params.dsConc, params.dsTimeout); if (r.standings || r.leagueStats || r.injuries) changed = true; } })(),
            (async () => { if (tasks.history.length && await fetchHistory(tasks.history, params.dsConc, params.dsTimeout)) changed = true; })()
          ]);
          if (changed) { if (typeof saveDataCache === "function") saveDataCache(); if (typeof renderAll === "function") renderAll(); }
          backgroundState = queuedBackground;
          queuedBackground = null;
        }
      } finally { backgroundState = null; queuedBackground = null; }
    }
    function scheduleBackground(params, tasks) {
      const next = { core: (tasks.core || []).map(t => ({ ...t })), standings: (tasks.standings || []).map(t => ({ ...t })), history: (tasks.history || []).map(t => ({ ...t })), news: Boolean(tasks.news) };
      if (!backgroundState) { backgroundState = { tasks: next, params }; queuedBackground = null; drainBackground().catch(() => {}); return; }
      const queued = queuedBackground || { tasks: { core: [], standings: [], history: [], news: false }, params };
      mergeFlaggedTasks(queued.tasks.core, next.core, backgroundState.tasks.core, ["providers", "futures"]);
      mergeFlaggedTasks(queued.tasks.standings, next.standings, backgroundState.tasks.standings, ["standings", "stats", "injuries"]);
      mergeHistoryTasks(queued.tasks.history, next.history, backgroundState.tasks.history);
      if (next.news && !backgroundState.tasks.news) queued.tasks.news = true;
      queued.params = params;
      queuedBackground = hasBgWork(queued.tasks) ? queued : null;
    }
    async function runSupplementalFeeds({ espnTargets, gamesToEnrich, dsConc, dsTimeout, backgroundGate }) {
      const settings = settingsStore.getDataSettings();
      const ttlMs = (Number(settings.cacheTtlMin) || 15) * 60000, now = Date.now();
      const cache = feedsStore.getSlowFeedCache?.() || {};
      const targets = espnTargets || [], enrichGames = gamesToEnrich || [];
      const cachedProviders = providersStore?.getProviders?.() || [];
      const cachedFutures = providersStore?.getFutures?.() || [];
      const cachedNews = feedsStore.getNews?.() || [];
      const cachedStandings = feedsStore.getStandings() || [];
      const cachedStats = feedsStore.getLeagueStats() || {};
      const cachedHistory = feedsStore.getTeamHistory() || {};
      const site = Boolean(settings.enableEspnSite);
      const coreFg = [], coreBg = [];
      if (settings.enableEspnCore) for (const cfg of targets) {
        const key = targetKey(cfg);
        const p = planUnit(true, cachedProviders.some(row => rowMatchesCfg(row, cfg)), unitStamp(cache, "providers", key), now, ttlMs);
        const f = planUnit(true, cachedFutures.some(row => rowMatchesCfg(row, cfg)), unitStamp(cache, "futures", key), now, ttlMs);
        if (p.foreground || f.foreground) coreFg.push({ cfg, key, providers: p.foreground, futures: f.foreground });
        if (p.background || f.background) coreBg.push({ cfg, key, providers: p.background, futures: f.background });
      }
      const stFg = [], stBg = [];
      if (site) for (const cfg of targets.filter(c => /^(basketball|football|hockey|baseball|soccer)$/.test(c.sportCat))) {
        const key = targetKey(cfg);
        const s = planUnit(true, cachedStandings.some(row => rowMatchesCfg(row, cfg)), unitStamp(cache, "standings", key), now, ttlMs);
        const l = planUnit(true, Boolean(cachedStats[key]), unitStamp(cache, "leagueStats", key), now, ttlMs);
        const inj = planUnit(true, false, unitStamp(cache, "injuries", key), now, ttlMs);
        if (s.foreground || l.foreground || inj.foreground) stFg.push({ cfg, key, standings: s.foreground, stats: l.foreground, injuries: inj.foreground });
        if (s.background || l.background || inj.background) stBg.push({ cfg, key, standings: s.background, stats: l.background, injuries: inj.background });
      }
      const historyTasks = site && enrichGames.length ? buildHistoryTasks(enrichGames, cache, cachedHistory, now, ttlMs, site) : { fg: [], bg: [] };
      const newsPlan = planUnit(true, cachedNews.length > 0, cache.news, now, ttlMs);
      // Parse box scores from the 24 most-recent completed ESPN games
      const completedToFetch = scoresStore.getScores()
        .filter(x => x.completed && /ESPN/i.test(String(x.source || "")))
        .sort((a, b) => (b.startTimestamp || 0) - (a.startTimestamp || 0))
        .slice(0, 24);
      // Run independent pipeline stages concurrently
      const liveProviders = [], liveFutures = [];
      await Promise.allSettled([
        mapWithConcurrency(completedToFetch, Math.min(6, dsConc), async (g) => {
          const sp = g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport;
          const lg = g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase();
          try {
            const sumJson = typeof fetchEspnGameSummaryWithFallback === "function"
              ? await fetchEspnGameSummaryWithFallback(g, { sport: sp, league: lg }, dsTimeout)
              : await fetchJsonWithTimeout(`https://site.api.espn.com/apis/site/v2/sports/${sp}/${lg}/summary?event=${g.id}`, dsTimeout);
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
          if (!coreFg.length) return;
          const data = await fetchCore(coreFg, dsConc);
          storeCore(data, settingsStore.getSportCat());
          liveProviders.push(...data.providers);
          liveFutures.push(...data.futures);
        })(),
        fetchBetBetterFeeds({ log: true, evaluate: false }).catch(() => {}),
        (async () => {
          if (typeof fetchPrizePicksLiveViaProxy !== "function") return;
          const ppLive = await fetchPrizePicksLiveViaProxy(dsTimeout);
          if (Array.isArray(ppLive) && ppLive.length) propsStore.setProps(dedupePropsList([...ppLive, ...propsStore.getProps()]));
        })(),
        (async () => { if (newsPlan.foreground) await fetchNews(dsTimeout); })(),
        (async () => { if (stFg.length) await fetchStandings(stFg, dsConc, dsTimeout); })(),
        (async () => { if (historyTasks.fg.length) await fetchHistory(historyTasks.fg, dsConc, dsTimeout); })()
      ]);
      const bgTasks = { core: coreBg, standings: stBg, history: historyTasks.bg, news: newsPlan.background };
      if (hasBgWork(bgTasks)) {
        const bgParams = { dsConc, dsTimeout, sportCat: settingsStore.getSportCat() };
        const startBackground = () => scheduleBackground(bgParams, bgTasks);
        // A refresh passes a gate so slow feeds wait until the odds stage has
        // the request limiter to itself.
        if (backgroundGate && typeof backgroundGate.then === "function") backgroundGate.then(startBackground, startBackground);
        else startBackground();
      }
      return { liveProviders, liveFutures };
    }
    return Object.freeze({ runSupplementalFeeds });
  }

  return Object.freeze({ createSyncFeedsTools });
});
