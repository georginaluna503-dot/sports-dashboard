/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-odds-sync.js — Event Odds & Prop Enrichment (UMD)
 *
 * Developer Notes:
 * - Selects games for enrichment and applies multi-book odds to games.
 * - Fetches Core v2 event odds, prop bets and box-score summaries.
 * - Reads refresh data only through the refresh store.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiOddsSync = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createOddsSyncTools(ctx) {
    const {
      SPORT_CONFIG, fetchEspnEventOdds, fetchEspnGameSummaryWithFallback, fetchEspnPropBets, fetchJsonWithTimeout,
      isGameConcluded, isGameLive, logTerminal, mapWithConcurrency, parseEspnBoxScoreJson,
      parseEspnSummaryInjuriesAndLineups, parseEspnTeamBoxStatsJson, settingsStore, aggregateMultiBookProviders,
      recordSummaryMetrics, runWithRequestSlot, providersStore, cacheStore, renderProviderSyncBadge,
      sbrOdds, sharpFeed, sportsDataverse, quantWorker, onSharpClvSample, onDataverseClvSample,
      evaluateAllMatchups, oddsArchive, getState
    } = ctx;
    const MAX_ENRICH_GAMES = 120;
    function selectGamesForOddsEnrichment(scoresList) {
      const nowMs = Date.now();
      const liveRank = (g) => isGameLive(g) ? 0 : 1;
      const activeUpcoming = (Array.isArray(scoresList) ? scoresList : [])
        .filter(g => !isGameConcluded(g) && /ESPN/i.test(String(g.source || "")))
        .sort((a, b) => (liveRank(a) - liveRank(b)) || ((a.startTimestamp || Number.MAX_SAFE_INTEGER) - (b.startTimestamp || Number.MAX_SAFE_INTEGER)));
      const perLeagueCount = new Map(), buckets = new Map();
      for (const g of activeUpcoming) {
        const lgKey = `${g.sport}:${g.espnLeague || g.league}`;
        const isWithin24h = isGameLive(g) || (g.startTimestamp && (g.startTimestamp - nowMs) <= 24 * 3600 * 1000);
        const baseMax = /^(basketball|football|hockey|baseball)$/.test(g.sport) ? 24 : (g.sport === "soccer" ? 18 : 10);
        const maxPerLeague = isWithin24h ? Math.max(baseMax, 30) : (g.sport === "soccer" ? 18 : Math.min(baseMax, 10));
        const cnt = perLeagueCount.get(lgKey) || 0;
        if (cnt >= maxPerLeague) continue;
        if (!buckets.has(lgKey)) buckets.set(lgKey, []);
        buckets.get(lgKey).push(g);
        perLeagueCount.set(lgKey, cnt + 1);
      }
      const selected = [];
      while (selected.length < MAX_ENRICH_GAMES) {
        let added = false;
        for (const list of buckets.values()) {
          if (list.length && selected.length < MAX_ENRICH_GAMES) { selected.push(list.shift()); added = true; }
        }
        if (!added) break;
      }
      return selected;
    }
    function applyPrimaryBookOdds(g, bookOdds) {
      if (!bookOdds.length) return false;
      g.allOdds = bookOdds;
      g.oddsUpdatedAt = Date.now();
      const primary = bookOdds.find(b => b.providerId === "58") || bookOdds[0];
      g.homeSpread = primary.spread ?? g.homeSpread ?? null; g.overUnder = primary.overUnder ?? g.overUnder ?? null;
      g.homeMl = primary.homeMl ?? g.homeMl ?? null; g.awayMl = primary.awayMl ?? g.awayMl ?? null;
      g.drawMl = primary.drawMl ?? g.drawMl ?? null;
      g.openHomeMl = primary.openHomeMl ?? g.openHomeMl ?? null; g.openAwayMl = primary.openAwayMl ?? g.openAwayMl ?? null;
      g.openDrawMl = primary.openDrawMl ?? g.openDrawMl ?? null;
      g.openSpread = primary.openSpread ?? g.openSpread ?? null; g.openTotal = primary.openTotal ?? g.openTotal ?? null;
      g.closeHomeMl = primary.closeHomeMl ?? g.closeHomeMl ?? null; g.closeAwayMl = primary.closeAwayMl ?? g.closeAwayMl ?? null;
      g.closeDrawMl = primary.closeDrawMl ?? g.closeDrawMl ?? null;
      g.closeSpread = primary.closeSpread ?? g.closeSpread ?? null; g.closeTotal = primary.closeTotal ?? g.closeTotal ?? null;
      g.homeSpreadOdds = primary.homeSpreadOdds ?? g.homeSpreadOdds ?? null; g.awaySpreadOdds = primary.awaySpreadOdds ?? g.awaySpreadOdds ?? null;
      g.bookName = primary.providerName || g.bookName;
      if (typeof aggregateMultiBookProviders === "function") {
        const cons = aggregateMultiBookProviders(bookOdds);
        if (cons) g.oddsConsensus = { ...cons, isSynthetic: true };
      }
      return true;
    }

    function loadGameSummary(g, cfg, dsTimeout) {
      let summaryRequest;
      try {
        summaryRequest = typeof fetchEspnGameSummaryWithFallback === "function"
          ? fetchEspnGameSummaryWithFallback(g, cfg, dsTimeout)
          : fetchJsonWithTimeout(`https://site.api.espn.com/apis/site/v2/sports/${cfg.sport}/${cfg.league}/summary?event=${g.id}`, dsTimeout);
      } catch (err) {
        summaryRequest = Promise.reject(err);
      }
      return Promise.resolve(summaryRequest)
        .then(async sumJson => {
          const count = parseEspnBoxScoreJson(sumJson, g.sport, cfg.label);
          if (typeof parseEspnTeamBoxStatsJson === "function") parseEspnTeamBoxStatsJson(sumJson, g.sport, cfg.label);
          const { injCount, lineupCount } = parseEspnSummaryInjuriesAndLineups(sumJson, g.sport);
          if (typeof recordSummaryMetrics === "function" && sumJson) {
            try {
              const feats = await recordSummaryMetrics(g.espnEventId || g.id, sumJson, g.sport);
              // Rich inputs are only attached to completed games; upcoming games
              // must use prior completed games, never their own summary.
              if (feats && g.completed) g.advancedSummary = feats;
            } catch (_) {}
          }
          if (count > 0 || injCount > 0 || lineupCount > 0) {
            logTerminal("PARSE", `Summary ${g.away}@${g.home}: ${count} stats, ${injCount} injuries, ${lineupCount} starters.`);
          }
        })
        .catch(err => { logTerminal("WARN", `Box Score ${g.id} skipped (${err.message}).`, "warn"); return null; });
    }

    async function mergeSbrOdds(games) {
      const settings = settingsStore.getDataSettings() || {};
      if (!settings.enableSbr || !sbrOdds || typeof sbrOdds.enrichGamesWithSbrOdds !== "function") return null;
      try {
        const stats = await sbrOdds.enrichGamesWithSbrOdds(games, settings, {
          aggregateMultiBookProviders,
          isGameConcluded,
          log: logTerminal,
          runWithRequestSlot
        });
        if (providersStore && stats && typeof providersStore.setProviderSyncEntry === "function") {
          const usage = typeof sbrOdds.getWorkerUsage === "function" ? sbrOdds.getWorkerUsage() : null;
          const hasProxy = Boolean(String(settings.sbrProxyUrl || "").trim());
          const remaining = usage ? Number(usage.remaining) || 0 : Number(stats.workerRemaining) || 0;
          const status = stats.ok === false || (hasProxy && usage && usage.remaining <= 0) ? "warn" : "ok";
          providersStore.setProviderSyncEntry("sbrWorker", { status: hasProxy ? status : "idle", detail: `${remaining.toLocaleString("en-US")} remaining · ${Number(stats.requests) || 0} calls${hasProxy ? "" : " (direct)"}` });
          if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
        }
        return stats;
      } catch (err) {
        logTerminal("WARN", `SBR odds skipped (${err.message}).`, "warn");
        return null;
      }
    }

    async function mergeSharpFeed(games) {
      const settings = settingsStore.getDataSettings() || {};
      const setStatus = (status, detail) => {
        if (providersStore && typeof providersStore.setProviderSyncEntry === "function") providersStore.setProviderSyncEntry("sharpFeed", { status, detail });
        if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      };
      if (settings.enableSharpFeed === false) { setStatus("idle", "Disabled · browser fallback"); return null; }
      const url = String(settings.sharpFeedUrl || "").trim();
      if (!url) { setStatus("idle", "Browser fallback"); return null; }
      const stateScores = typeof getState === "function" ? (getState()?.scores || []) : [];
      const targetGames = Array.isArray(stateScores) && stateScores.length ? stateScores : (Array.isArray(games) ? games : []);
      if (!targetGames.length) { setStatus("idle", "No games to match"); return null; }
      if (!sharpFeed || typeof sharpFeed.fetchSharpFeed !== "function" || typeof sharpFeed.applySharpBenchmarkToGames !== "function") { setStatus("warn", "Module unavailable · browser fallback"); return null; }
      setStatus("syncing", "Fetching...");
      try {
        const timeoutMs = Math.max(2000, Math.min(15000, Number(settings.requestTimeoutMs) || 6500));
        const feed = await sharpFeed.fetchSharpFeed({ url, timeoutMs, limit: 500, fallbackUrl: /fly\.dev/i.test(url) ? "https://sportsdata-sharp-feed.georginaluna503.workers.dev" : "" });
        const stats = sharpFeed.applySharpBenchmarkToGames(targetGames, feed, { aggregateMultiBookProviders, nowMs: Date.now() });
        // Read-only top-down soft-line scanner: log timestamped discrepancies and
        // score them only against Pinnacle closing lines, separate from the model.
        try {
          const MI = (typeof window !== "undefined" && window.MarketIntegrity) || (typeof globalThis !== "undefined" && globalThis.MarketIntegrity) || null;
          if (MI && typeof MI.scanMarketDiscrepancies === "function") {
            const st = typeof getState === "function" ? getState() : null;
            const found = MI.scanMarketDiscrepancies(targetGames, { nowMs: Date.now() });
            const prev = st && Array.isArray(st.marketDiscrepancies) ? st.marketDiscrepancies : [];
            const seen = new Set(prev.map(o => o && o.id));
            const merged = [...prev, ...((found && found.opportunities) || []).filter(o => o && o.id && !seen.has(o.id))].slice(-500);
            if (st) st.marketDiscrepancies = merged;
            const summary = typeof MI.scoreDiscrepancyClv === "function" ? MI.scoreDiscrepancyClv(merged, targetGames) : null;
            if (st) st.marketDiscrepancyClv = summary;
            try {
              if (typeof localStorage !== "undefined" && localStorage) localStorage.setItem("sa_market_discrepancies_v1", JSON.stringify({ opportunities: merged, summary, savedAt: Date.now() }));
            } catch (_) {}
          }
        } catch (_) {}
        // Keep all feed events so the odds table can show Pinnacle lines with no ESPN game.
        if (cacheStore && typeof cacheStore.setSharpFeed === "function") {
          cacheStore.setSharpFeed({ events: Array.isArray(feed?.events) ? feed.events : [], generatedAt: feed?.generatedAt || null, receivedAt: Date.now(), source: String(feed?.fallbackSource || feed?.source || "sportsdata-sharp-feed"), fallback: Boolean(feed?.fallback), provider: String(stats?.provider || "Pinnacle"), clv: feed?.clv || null, freshCount: Number.isFinite(Number(feed?.freshCount)) ? Number(feed.freshCount) : null, transitionCount: Number.isFinite(Number(feed?.transitionCount)) ? Number(feed.transitionCount) : null, snapshotCount: Number.isFinite(Number(feed?.snapshotCount)) ? Number(feed.snapshotCount) : null, matched: Number(stats?.matched) || 0, applied: Number(stats?.applied) || 0 });
        }
        const matched = Number(stats?.matched) || 0;
        const applied = Number(stats?.applied) || 0;
        const provider = stats?.provider || "Pinnacle";
        try { if (oddsArchive && typeof oddsArchive.recordSharpFeedSnapshots === "function") { const addedSharp = oddsArchive.recordSharpFeedSnapshots(feed, Date.now()); if (addedSharp > 0) await globalThis.AppUiIntel?.refreshAnalyticsFromArchive?.(false); } } catch (_) {}
        let clvSample = null;
        let picks = [];
        if (typeof evaluateAllMatchups === "function") {
          try { picks = evaluateAllMatchups(targetGames) || []; } catch (_) { picks = []; }
        }
        const signalPayload = typeof sharpFeed.buildClvSignalPayload === "function" ? sharpFeed.buildClvSignalPayload(feed.events, targetGames, picks, { nowMs: Date.now(), source: "app-model", requireFreshQuote: false }) : [];
        if (signalPayload.length && typeof sharpFeed.postClvSignals === "function") void sharpFeed.postClvSignals(url, signalPayload, { fetchImpl: typeof fetch === "function" ? fetch : null, onClv: (clv) => {
          const st = typeof getState === "function" ? getState() : null;
          if (!st || !st.sharpFeed || !clv || typeof clv !== "object") return;
          const prev = st.sharpFeed.clv && typeof st.sharpFeed.clv === "object" ? st.sharpFeed.clv : null;
          const nextSharp = clv.sharp && typeof clv.sharp === "object" ? clv.sharp : null;
          const prevSharp = prev && prev.sharp && typeof prev.sharp === "object" ? prev.sharp : null;
          const keepPrev = nextSharp && prevSharp && (Number(prevSharp.n) || 0) > (Number(nextSharp.n) || 0);
          if (!keepPrev) st.sharpFeed.clv = prev ? { ...prev, ...clv } : clv;
          const bestSharp = keepPrev ? prevSharp : (nextSharp || prevSharp);
          if (bestSharp) {
            const progress = `${Number(bestSharp.n) || 0}/${Number(bestSharp.targetGames) || 7500}`;
            const entry = st.providerSync && st.providerSync.sharpFeed;
            if (entry && typeof entry.detail === "string" && /sharp CLV \d+\/\d+/.test(entry.detail)) {
              entry.detail = entry.detail.replace(/sharp CLV \d+\/\d+/, `sharp CLV ${progress}`);
            }
            try { if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge(); } catch (_) {}
          }
        } });
        const rows = typeof sharpFeed.buildSharpClvRows === "function" ? sharpFeed.buildSharpClvRows(feed.events, targetGames, picks) : [];
        if (quantWorker && typeof quantWorker.sharpClv === "function") {
          try {
            clvSample = await quantWorker.sharpClv({ rows: Array.isArray(rows) ? rows : [] });
            if (clvSample && typeof onSharpClvSample === "function") onSharpClvSample(clvSample);
          } catch (err) {
            if (typeof logTerminal === "function") logTerminal("WARN", `Sharp CLV sample skipped (${err?.message || err}).`, "warn");
          }
        }
        const serverClv = feed?.clv?.sharp && typeof feed.clv.sharp === "object" ? feed.clv.sharp : null;
        const bestClv = (serverClv && (!clvSample || (Number(serverClv.n) || 0) >= (Number(clvSample.n) || 0))) ? serverClv : (clvSample || serverClv);
        const clvProgress = bestClv ? `${Number(bestClv.n) || 0}/${Number(bestClv.targetGames) || 7500}` : "";
        const clvText = clvProgress ? ` · sharp CLV ${clvProgress}` : "";
        setStatus(matched > 0 ? "ok" : "warn", (matched > 0 ? `${matched} matched · ${Number.isFinite(Number(feed?.freshCount)) ? Math.max(0, Number(feed.freshCount)) : applied} fresh · ${provider}` : "0 matched · browser fallback") + clvText);
        if (typeof logTerminal === "function") {
          logTerminal(matched > 0 ? "RES" : "WARN", `Sharp feed: ${matched} matched, ${applied} fresh executable rows (${provider}).${clvProgress ? ` Sharp CLV sample ${clvProgress}.` : ""}`, matched > 0 ? undefined : "warn");
        }
        return stats;
      } catch (err) {
        setStatus("warn", "Unavailable · browser fallback");
        if (typeof logTerminal === "function") logTerminal("WARN", `Sharp feed skipped (${err?.message || err}); browser polling fallback stays active.`, "warn");
        return null;
      }
    }

    async function mergeSportsdataverse(games) {
      const settings = settingsStore.getDataSettings() || {};
      const setStatus = (status, detail) => {
        if (providersStore && typeof providersStore.setProviderSyncEntry === "function") {
          providersStore.setProviderSyncEntry("sportsdataverse", { status, detail });
        }
        if (typeof renderProviderSyncBadge === "function") renderProviderSyncBadge();
      };
      if (!sportsDataverse || typeof sportsDataverse.mergeModelingData !== "function") {
        setStatus("warn", "Module unavailable");
        return null;
      }
      return sportsDataverse.mergeModelingData(games, { settings, setStatus, evaluateAllMatchups, log: logTerminal, onClvSample: onDataverseClvSample, aggregateMultiBookProviders });
    }

    async function enrichGamesWithOddsAndProps(games, dsTimeout, concurrency) {
      const liveProps = [];
      await mergeSportsdataverse(games);
      const settings = settingsStore.getDataSettings();
      const requested = Number(concurrency ?? settings.maxConcurrency);
      const poolSize = Math.max(2, Math.min(12, Number.isFinite(requested) && requested > 0 ? requested : 6));
      await mapWithConcurrency(games, poolSize, async (g) => {
        const cfg = {
          sport: g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport,
          league: g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase(),
          label: g.league
        };
        const summaryPromise = loadGameSummary(g, cfg, dsTimeout);
        const alreadyPriced = Boolean(g && g._dataverseFilled);
        const oddsMeta = { rawCount: 0, parsedCount: 0, failed: false };
        const bookOdds = alreadyPriced ? [] : await fetchEspnEventOdds(g, cfg, { onMeta: meta => Object.assign(oddsMeta, meta) });
        const discoveredPids = [], propBetsPids = [];
        let hasPropBetsMeta = false;
        if (bookOdds.length) {
          for (const b of bookOdds) {
            if (!b.providerId) continue;
            discoveredPids.push(b.providerId);
            if (Object.prototype.hasOwnProperty.call(b, "hasPropBets")) {
              hasPropBetsMeta = true;
              if (b.hasPropBets) propBetsPids.push(b.providerId);
            }
          }
          applyPrimaryBookOdds(g, bookOdds);
        }
        const discoveredUnique = Array.from(new Set(discoveredPids.filter(Boolean)));
        const pidOrder = discoveredUnique.length ? discoveredUnique : ["100", "58", "41"];
        const propPidOrder = Array.from(new Set(propBetsPids));
        // Only skip fallback prop providers when event odds succeeded with zero raw items.
        // A failed or unparsed odds response must still try the fallback providers.
        const noEventOdds = discoveredUnique.length === 0 && !oddsMeta.failed && Number(oddsMeta.rawCount || 0) === 0 && Number(oddsMeta.parsedCount || 0) === 0;
        const noPropBets = hasPropBetsMeta && propPidOrder.length === 0;
        const propsRequest = settings.enableEspnCore && (alreadyPriced || (!noEventOdds && !noPropBets))
          ? fetchEspnPropBets(g, cfg, propPidOrder.length ? propPidOrder : pidOrder)
          : Promise.resolve([]);
        const [pb] = await Promise.all([
          propsRequest,
          summaryPromise
        ]);
        liveProps.push(...pb);
      });
      await mergeSbrOdds(games);
      await mergeSharpFeed(games);
      return liveProps;
    }

    async function enrichGamesOddsOnly(games) {
      let updatedBooks = 0;
      await mapWithConcurrency(games, 6, async (g) => {
        const cfg = {
          sport: g.espnSport || SPORT_CONFIG[g.sport]?.sport || g.sport,
          league: g.espnLeague || SPORT_CONFIG[g.sport]?.league || g.league.toLowerCase(),
          label: g.league
        };
        const bookOdds = await fetchEspnEventOdds(g, cfg);
        if (applyPrimaryBookOdds(g, bookOdds)) updatedBooks++;
      });
      await mergeSbrOdds(games);
      await mergeSharpFeed(games);
      await mergeSportsdataverse(games);
      return updatedBooks;
    }

    return Object.freeze({
      selectGamesForOddsEnrichment,
      enrichGamesWithOddsAndProps,
      enrichGamesOddsOnly
    });
  }

  return Object.freeze({ createOddsSyncTools });
});
