/* ═══════════════════════════════════════════════════════════════════════
 * app-renderers-lab.js — Data Sources, Backtest, Lab & Charts Renderers (UMD)
 * Domain renderer split from app-renderers.js. Host access and shared helpers
 * come from renderer-core.js; app-renderers.js composes the public API.
 * ═══════════════════════════════════════════════════════════════════════ */
// @ts-check
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./renderer-core.js"), require("./calibration.js"));
  } else {
    root.AppRenderersLab = factory(root.RendererCore, root.Calibration);
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(core, calibration) {
  "use strict";
  const { getState, getQE, escapeHtml, hasNum, numOrNull, mlProbView, spreadView, setText, fmtOdds, fmtSpread, getAllEspnLeagues, getSportConfig, noVigTwoWay, getEmpiricalWeights, isGameConcluded, runEspnWalkForwardBacktest, getChartThemeColors, applyChartTheme, getCurrentBacktestSignature, getPortfolioRiskSummary, formatPortfolioRiskSummary, logTerminal, betBetterPredictionsInScope, computeSharpHealth } = core;
  const _CAL = calibration;
  const auditVerifyCache = new WeakMap();
  let _nodeAuditApi = null;
  try {
    if (typeof module === "object" && module.exports) _nodeAuditApi = require("./research-audit.js");
  } catch (_) {}
  function getResearchAuditApi() {
    if (typeof window !== "undefined" && window.ResearchAudit) return window.ResearchAudit;
    if (typeof globalThis !== "undefined" && globalThis.ResearchAudit) return globalThis.ResearchAudit;
    return _nodeAuditApi;
  }

  function getArchiveApi() {
    if (typeof window !== "undefined" && window.OddsArchive) return window.OddsArchive;
    if (typeof globalThis !== "undefined" && globalThis.OddsArchive) return globalThis.OddsArchive;
    return null;
  }

  let chartProbOutcome = null;
  let chartModelVsMarket = null;
  let chartSportEdges = null;
  let chartCalibration = null;
  let chartBacktestEquity = null;
  const BACKTEST_RECOMPUTE_DELAY_MS = 350;
  let backtestRecomputeTimer = null;
  let backtestRecomputeGeneration = 0;
  let backtestPending = false;

  function renderDataSourcesTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    const grid = document.getElementById("dataSourcesStatusGrid");
    const tbody = document.getElementById("dataSourcesEndpointBody");
    if (!grid || !tbody) return;
    const ps = state.providerSync || {};
    const espnDone = (state.scores || []).filter(g => isGameConcluded(g) && /ESPN/i.test(String(g.source || ""))).length;
    const ppCount = (state.props || []).filter(p => /PrizePicks/i.test(String(p.source || p.sportsbook || ""))).length;
    const bbCount = (state.betBetterProps || []).length;
    const activeBbPreds = betBetterPredictionsInScope(state.betBetterPredictions || [], state, state.scores || []).length;
    const pipe = state.propsPipeline && typeof state.propsPipeline === "object" ? state.propsPipeline : null;
    const fmtStage = (n) => (Number(n) || 0).toLocaleString("en-US");
    const SU = (typeof StatsUtils !== "undefined" && StatsUtils) || (typeof window !== "undefined" && window.StatsUtils) || (typeof globalThis !== "undefined" && globalThis.StatsUtils) || null;
    const propSummary = state.propsSummary || (SU && typeof SU.buildPropsSummary === "function" ? SU.buildPropsSummary(state) : null);
    const pipelineText = propSummary && SU && typeof SU.formatPropsSummaryLine === "function"
      ? SU.formatPropsSummaryLine(propSummary)
      : (pipe
        ? `${fmtStage(pipe.fetched)} fetched · ${fmtStage(pipe.active ?? state.props.length)} active · ${fmtStage(pipe.cached)} cached (cap ${fmtStage(pipe.cap || 3000)})`
        : `${fmtStage(state.props.length)} active · cache stages pending`);
    const fmtN = (n) => Number(n || 0).toLocaleString("en-US");
    const sharpUrl = String(state.dataSettings?.sharpFeedUrl || "").trim();
    const sharpEnabled = state.dataSettings?.enableSharpFeed !== false;
    const sharpCount = (state.scores || []).filter(g => g && g.sharpBenchmark).length;
    const sharpStatus = !sharpEnabled ? "idle" : (sharpUrl ? (ps.sharpFeed?.status || "idle") : "idle");
    const sharpSample = state.sharpClvSample && typeof state.sharpClvSample === "object" ? state.sharpClvSample : null;
    const serverSharpClv = state.sharpFeed?.clv?.sharp && typeof state.sharpFeed.clv.sharp === "object" ? state.sharpFeed.clv.sharp : null;
    const serverPlayerClv = state.sharpFeed?.clv?.playerProps && typeof state.sharpFeed.clv.playerProps === "object" ? state.sharpFeed.clv.playerProps : null;
    const sharpClvSource = (serverSharpClv && (!sharpSample || (Number(serverSharpClv.n) || 0) >= (Number(sharpSample.n) || 0))) ? serverSharpClv : (sharpSample || serverSharpClv);
    const sharpTarget = (sharpClvSource && Number(sharpClvSource.targetGames) > 0) ? Number(sharpClvSource.targetGames) : 7500;
    const sharpClvOpen = sharpClvSource === serverSharpClv && serverSharpClv ? Math.max(0, Number(serverSharpClv.open) || 0) : 0;
    const sharpClvProgress = `${sharpClvSource ? Number(sharpClvSource.n) || 0 : 0}/${sharpTarget}${sharpClvOpen ? ` (${sharpClvOpen} open)` : ""}`;
    const sharpDetailRaw = !sharpEnabled ? "Disabled" : (sharpUrl ? (ps.sharpFeed?.detail || "Idle") : "Browser fallback");
    const sharpDetail = /sharp CLV \d+\/\d+/.test(sharpDetailRaw) ? sharpDetailRaw.replace(/sharp CLV \d+\/\d+/, `sharp CLV ${sharpClvProgress}`) : sharpDetailRaw;
    const localFrozenCount = Math.max(0, Number(state._frozenPropSnapshotCount) || 0, Number((typeof globalThis !== "undefined" && globalThis.AppPropClv && typeof globalThis.AppPropClv.getCount === "function") ? globalThis.AppPropClv.getCount() : 0) || 0);
    const playerClvN = Math.max(Number(serverPlayerClv && serverPlayerClv.n) || 0, localFrozenCount);
    const playerClvText = ` · player props consensus CLV ${playerClvN}/${Number(serverPlayerClv && serverPlayerClv.targetGames) || 7500}`;
    const propCloseInfo = (state.syncHealth?.worker && state.syncHealth.worker.propCloses) || null;
    const propCloseFamilies = Array.isArray(propCloseInfo?.byMarketFamily) ? propCloseInfo.byMarketFamily.slice(0, 4).map(f => `${f.market}: ${fmtN(f.count)}`).join(", ") : "";
    const propCloseText = propCloseInfo ? ` · prop closes ${fmtN(propCloseInfo.count)}${propCloseFamilies ? ` (${propCloseFamilies})` : ""}` : "";
    const commonV3Detail = SU && typeof SU.formatCommonV3Status === "function"
      ? SU.formatCommonV3Status(ps, ratingStore.playerStats)
      : (ps.espnStats?.detail || "Idle");
    const propClvLast = state._lastPropFreeze && typeof state._lastPropFreeze === "object" ? state._lastPropFreeze : null;
    const propClvCheckText = ` · last prop CLV check: ${propClvLast && propClvLast.at ? new Date(propClvLast.at).toLocaleTimeString("en-US", { hour12: false }) : "—"} · queued: ${Number(propClvLast && propClvLast.frozen) || 0}`;
    const sharpSub = (sharpUrl
      ? `${sharpCount} games with Pinnacle benchmark · sharp CLV ${sharpClvProgress} · scheduled collector`
      : `No worker URL · browser polling + local CLV archive fallback · sharp CLV ${sharpClvProgress}`) + playerClvText + propCloseText + propClvCheckText;
    const propsUrl = String(state.dataSettings?.propsWorkerUrl || state.dataSettings?.sharpFeedUrl || "").trim();
    const propsSync = ps.propsEval || {};
    const propsLoadedCount = Number(propSummary && (propSummary.activeEvaluated ?? propSummary.uiVisible)) || (state.props || []).length || 0;
    const propsDetail = propsUrl ? ((propsSync.detail && propsSync.detail !== "Idle") ? propsSync.detail : (propsLoadedCount > 0 ? `Worker props loaded (${fmtStage(propsLoadedCount)})` : "Idle")) : "Local fallback";
    const propsStatus = propsUrl ? (propsSync.status === "syncing" ? "syncing" : ((propsSync.status && propsSync.status !== "idle") ? propsSync.status : (propsLoadedCount > 0 ? "ok" : "idle"))) : "idle";
    const propsSub = (propsUrl
      ? "Shared quant-engine · chunked requests · retries before local fallback"
      : "No worker URL · props run in the browser (local fallback)") + ` · ${pipelineText}` + propClvCheckText;
    const dvUrl = String(state.dataSettings?.sportsdataverseUrl || "").trim();
    const dvEnabled = state.dataSettings?.enableSportsdataverse !== false;
    const dvLock = state.secretLocks?.sportsdataverseToken && state.secretLocks.sportsdataverseToken.locked ? state.secretLocks.sportsdataverseToken : null;
    const dvLockOld = Boolean(dvLock && dvLock.reason === "old-format");
    const dvLockText = dvLock ? (dvLockOld ? "Old-format token locked · re-enter the Sportsdataverse token in Data Providers" : "Stored token locked · re-enter the Sportsdataverse token in Data Providers") : "";
    const dvCount = (state.scores || []).filter(g => g && g.dataverseBenchmark).length;
    const dvSample = state.dataverseClvSample && typeof state.dataverseClvSample === "object" ? state.dataverseClvSample : null;
    const dvTarget = dvSample && Number(dvSample.targetGames) > 0 ? Number(dvSample.targetGames) : 7500;
    const dvProgress = `${dvSample ? Number(dvSample.n) || 0 : 0}/${dvTarget}`;
    const dvStatus = dvLock ? "warn" : (!dvEnabled ? "idle" : (dvUrl ? (ps.sportsdataverse?.status || "idle") : "idle"));
    const dvDetail = dvLock ? dvLockText : (!dvEnabled ? "Disabled" : (dvUrl ? (ps.sportsdataverse?.detail || "Idle") : "Not configured"));
    const dvMean = dvSample && Number(dvSample.n) > 0 && Number.isFinite(Number(dvSample.meanPct)) ? ` · mean ${Number(dvSample.meanPct) >= 0 ? "+" : ""}${Number(dvSample.meanPct).toFixed(2)}%` : "";
    const dvGate = dvSample && Number(dvSample.n) > 0 ? ` · ${dvSample.gate}` : "";
    const dvSub = dvUrl ? `${dvCount} games with ESPN retail lines · retail CLV ${dvProgress}${dvMean}${dvGate} · frozen pregame closes` : "No worker URL · retail CLV and clear controls off";
    const sbrEnabled = state.dataSettings?.enableSbr === true;
    const sbrWorkerUrl = String(state.dataSettings?.sbrWorkerUrl || state.dataSettings?.sbrProxyUrl || "").trim().replace(/\/sbr\/?$/i, "");
    const sbrHasToken = Boolean(String(state.dataSettings?.sbrProxyToken || "").trim());
    const sbrLock = state.secretLocks?.sbrProxyToken && state.secretLocks.sbrProxyToken.locked ? state.secretLocks.sbrProxyToken : null;
    const sbrLockOld = Boolean(sbrLock && sbrLock.reason === "old-format");
    const sbrProxyConfigured = state.syncHealth?.worker?.sbrProxy?.configured;
    const sbrResult = (state.syncHealth && state.syncHealth.sbrResult && typeof state.syncHealth.sbrResult === "object") ? state.syncHealth.sbrResult : null;
    const sbrSnap = (state.sbrSnapshot && typeof state.sbrSnapshot === "object") ? state.sbrSnapshot : null;
    const sbrStatusName = String((sbrResult && sbrResult.status) || (sbrSnap && sbrSnap.status) || "");
    const sbrEndpointStatuses = (sbrResult && (sbrResult.endpointStatuses || sbrResult.statuses)) || (sbrSnap && sbrSnap.endpointStatuses) || null;
    const sbrCounts = (sbrResult && sbrResult.counts) || (sbrSnap && sbrSnap.counts) || null;
    const sbrCached = Boolean((sbrResult && sbrResult.cached) || (sbrSnap && sbrSnap.cached));
    const sbrEndpointText = sbrEndpointStatuses ? ["odds", "props", "models"].map(k => {
      const s = sbrEndpointStatuses[k];
      if (!s) return `${k}: —`;
      if (s.ok) return `${k}: OK/${Math.round(Number(s.ms) || 0)}ms`;
      return `${k}: ${s.timeout ? "timeout" : (s.status ? String(s.status) : "error")}`;
    }).join(" · ") : "";
    const sbrFetchedAt = Number((sbrResult && sbrResult.fetchedAt) || (sbrSnap && sbrSnap.fetchedAt) || state.syncHealth?.sbrSyncedAt || 0);
    const sbrAgeText = sbrFetchedAt > 0 ? (() => { const m = Math.max(0, Math.round((Date.now() - sbrFetchedAt) / 60000)); return m < 1 ? "<1m" : `${m}m`; })() : "";
    const sbrCountText = sbrCounts ? `matched ${Number(sbrResult && sbrResult.matched) || 0} · odds ${Number(sbrCounts.odds) || 0} · props ${Number(sbrCounts.props) || 0} · models ${Number(sbrCounts.models) || 0} · dropped ${Number(sbrCounts.droppedMalformed) || 0}` : "";
    const sbrStateWord = sbrStatusName === "Synced" ? "Synced" : (sbrStatusName === "Degraded" ? "Degraded" : ((sbrStatusName === "Error" || sbrStatusName === "Unreachable") ? "Error" : "Idle"));
    let sbrStatus = "idle";
    let sbrDetail = "Disabled · enable SBR for moneyline odds and player props";
    let sbrSub = "SportsbookReview GraphQL · moneyline odds + player props · /v1/sbr/models for modeling";
    if (sbrLock) {
      sbrStatus = "warn";
      sbrDetail = sbrLockOld ? "Old-format token locked · re-enter the SBR token in Data Providers, or skip SBR sync" : "Stored token locked · re-enter the SBR token in Data Providers, or skip SBR sync";
    } else if (sbrEnabled) {
      if (sbrProxyConfigured === false) { sbrStatus = "warn"; sbrDetail = "Worker SBR proxy is not configured"; }
      else if (sbrStatusName) {
        sbrStatus = sbrStatusName === "Synced" ? "ok" : "warn";
        sbrDetail = `${sbrStateWord}${sbrEndpointText ? ` · ${sbrEndpointText}` : ""}`;
        sbrSub = `${sbrCached ? `cached ${sbrAgeText} ago` : "live this sync"} · ${sbrCountText || (ps.sbrWorker?.detail || "no rows yet")}`;
      } else if (!sbrHasToken && !(ps.sbrWorker && ps.sbrWorker.status && ps.sbrWorker.status !== "idle")) {
        sbrStatus = "idle";
        sbrDetail = sbrWorkerUrl ? "Idle · Passphrase required for GraphQL fallback · public Render worker feed active" : "Idle · Passphrase required · click Sync SBR";
      } else {
        sbrStatus = ps.sbrWorker?.status || "idle";
        sbrDetail = ps.sbrWorker?.detail || (sbrWorkerUrl ? "Idle · Render worker · public SBR feed" : "Idle · waiting for first sync");
        if (sbrCounts) sbrSub = `${sbrCached ? `cached ${sbrAgeText} ago` : "live this sync"} · ${sbrCountText}`;
      }
    }
    const sbrDataSourcesDetail = sbrStatusName
      ? `${sbrStateWord}${sbrAgeText ? ` (${sbrAgeText} ago)` : ""} · ${sbrCountText || "no rows"}`
      : sbrDetail;
    const sbrApi = (typeof window !== "undefined" && window.SbrOdds) || (typeof globalThis !== "undefined" && globalThis.SbrOdds) || null;
    const sbrUsage = sbrApi && typeof sbrApi.getWorkerUsage === "function" ? sbrApi.getWorkerUsage() : { day: "", used: 0, limit: 100000, remaining: 100000 };
    const sbrNum = (n) => Number(n).toLocaleString("en-US");
    const sbrRemain = `${sbrNum(sbrUsage.remaining)} remaining`;
    const sbrUsageDetail = `${sbrNum(sbrUsage.used)} / ${sbrNum(sbrUsage.limit)} worker calls used today (${sbrUsage.day || "today"})`;
    const sbrWorkerStatus = sbrLock ? "warn" : (!sbrEnabled ? "idle" : (sbrUsage.remaining > 0 ? "ok" : "warn"));
    const cards = [
      { title: "ESPN Site API v2", status: ps.espnSite?.status || "idle", detail: ps.espnSite?.detail || "Idle", sub: `${state.scores.length} games (${espnDone} completed for calibration)` },
      { title: "ESPN Core API v2", status: ps.espnCore?.status || "idle", detail: ps.espnCore?.detail || "Idle", sub: `${state.providers.length} sportsbooks · ${state.futures.length} futures` },
      { title: "ESPN Common API v3", status: ps.espnStats?.status || "idle", detail: commonV3Detail, sub: `${ratingStore.playerStats.size} player profiles (current + prior season)` },
      { title: "BetBetter Modeling API", status: ps.betbetter?.status || "idle", detail: ps.betbetter?.detail || "Idle", sub: `${(state.betBetterRankings || []).length} SRS teams · ${bbCount} props · ${activeBbPreds} active pred` },
      { title: "SportsbookReview GraphQL (SBR)", status: sbrStatus, detail: sbrDetail, sub: sbrSub },
      { title: "SBR Worker / Proxy", status: sbrWorkerStatus, detail: `${sbrRemain} · ${sbrUsageDetail}`, sub: sbrWorkerUrl ? `${sbrWorkerUrl} · /v1/sbr/odds + /v1/sbr/props` : "Render worker public SBR feed · GraphQL proxy fallback" },
      { title: "Neon Sharp Feed", status: sharpStatus, detail: sharpDetail, sub: sharpSub },
      { title: "Sportsdataverse Python Worker", status: dvStatus, detail: dvDetail, sub: dvSub },
      { title: "Cloudflare Props Worker", status: propsStatus, detail: propsDetail, sub: propsSub },
      { title: "PrizePicks Local JSON", status: ppCount > 0 ? "ok" : "idle", detail: `${ppCount} props`, sub: "Chunked O(N) parser · sport-scoped team IDs" },
      { title: "IndexedDB Cache", status: state.lastUpdated ? "ok" : "idle", detail: state.lastUpdated ? new Date(state.lastUpdated).toLocaleTimeString() : "Empty", sub: "Offline persistence (SportsAnalyticsDB)" }
    ];
    grid.innerHTML = cards.map(c => {
      const badgeCls = c.status === "ok" ? "bg-emerald-500/15 text-emerald-300" : c.status === "warn" ? "bg-amber-500/15 text-amber-300" : "bg-slate-800 text-slate-300";
      return `
        <div class="rounded-xl border border-[#2F3139] bg-slate-950/60 p-3">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-semibold text-white">${escapeHtml(c.title)}</span>
            <span class="rounded-full px-2 py-0.5 text-[10px] font-semibold ${badgeCls}">${escapeHtml(c.detail)}</span>
          </div>
          <div class="mt-1.5 text-[11px] text-slate-400">${escapeHtml(c.sub)}</div>
        </div>`;
    }).join("");

    const rows = [
      ["ESPN Site v2", "site.api.espn.com/apis/site/v2/sports/{sport}/{league}/scoreboard & summary", "Live + upcoming 7d slates, completed games (-3d) for ESPN calibration", ps.espnSite?.detail || "Idle"],
      ["ESPN Core v2", "sports.core.api.espn.com/v2/.../odds, propBets, providers, futures", "Multi-book moneylines, spreads, totals, prop odds & futures", ps.espnCore?.detail || "Idle"],
      ["ESPN Common v3", "site.web.api.espn.com/apis/common/v3/.../gamelog & stats", "Current & prior-season player averages, EWMA & dispersion", commonV3Detail],
      ["BetBetter API", "betbetter.world/{league}/best-bets, prop-bets, predicted-scores, power-rankings", "SRS power ratings, projected scores & BetBetter player props", ps.betbetter?.detail || "Idle"],
      ["SportsbookReview GraphQL (SBR)", "https://jimtje.github.io/sportsbookreview-gql/ · ms.virginia.us-east-1.bookmakersreview.com", "Multi-book moneyline odds + player props via Render /v1/sbr/odds, /v1/sbr/props and /v1/sbr/models", sbrDetail],
      ["SBR Worker / Proxy", sbrWorkerUrl || "https://sportsdata-render-worker.onrender.com (public SBR feed)", "SBR odds/props request budget from this browser and shared proxy limit", `${sbrRemain} · ${sbrUsageDetail}`],
      ["Neon Sharp Feed", sharpUrl || "sharpfeed Neon Function (/v1/sharp-feed)", "Pinnacle sharp benchmark for CLV; browser polling remains fallback", ps.sharpFeed?.detail || (sharpUrl ? "Idle" : "Browser fallback")],
      ["Sportsdataverse Python Worker", dvUrl ? `${dvUrl.replace(/\/+$/, "")}/v1/modeling-data` : "sportsdataverse-py (cron + /v1/modeling-data, /v1/edge, /v1/clear)", "ESPN retail open/close Neon snapshots for retail CLV and missing-odds edge fallback", dvDetail],
      ["Cloudflare Props Worker", propsUrl ? `${propsUrl.replace(/\/+$/, "")}/v1/props/evaluate` : "Local browser prop math (fallback)", "Chunked prop evaluation on the shared quant-engine; local math is the fallback", propsDetail],
      ["PrizePicks JSON", "Local file upload / paste (projections JSON)", "Player prop lines with league-scoped team_data.data.id resolution", `${ppCount} props`]
    ];
    const se = state.tableSort.sourcesEndpoints, seDir = se.dir === "asc" ? 1 : -1;
    const colIdx = se.col === "endpoint" ? 1 : se.col === "role" ? 2 : se.col === "status" ? 3 : 0;
    rows.sort((a, b) => seDir * String(a[colIdx]).localeCompare(String(b[colIdx])));
    tbody.innerHTML = rows.map(r => `
      <tr class="hover:bg-slate-800/30">
        <td class="px-4 py-2.5 font-semibold text-white">${escapeHtml(r[0])}</td>
        <td class="px-3 py-2.5 font-mono text-[11px] text-sky-300">${escapeHtml(r[1])}</td>
        <td class="px-3 py-2.5 text-slate-300">${escapeHtml(r[2])}</td>
        <td class="px-4 py-2.5 text-right text-slate-300 tabular-nums">${escapeHtml(r[3])}</td>
      </tr>`).join("");

    const syncBody = document.getElementById("syncStatusPanelBody");
    const syncSummary = document.getElementById("syncStatusSummary");
    if (syncBody || syncSummary) {
      const sh = state.syncHealth && typeof state.syncHealth === "object" ? state.syncHealth : {};
      const workerH = sh.worker && typeof sh.worker === "object" ? sh.worker : null;
      const workerD1 = workerH && workerH.d1 && typeof workerH.d1 === "object" ? workerH.d1 : workerH;
      const dvH = sh.dataverse && typeof sh.dataverse === "object" ? sh.dataverse : null;
      const sharpEvents = Array.isArray(state.sharpFeed?.events) ? state.sharpFeed.events : [];
      const pinnacleProps = sharpEvents.reduce((n, e) => n + (Array.isArray(e?.props) ? e.props.length : 0), 0);
      const atText = (ms) => {
        const n = Number(ms);
        if (!Number.isFinite(n) || n <= 0) return "—";
        const age = Math.max(0, Math.round((Date.now() - n) / 60000));
        return `${new Date(n).toLocaleTimeString("en-US", { hour12: false })} (${age < 1 ? "<1m" : `${age}m`} ago)`;
      };
      const stateText = (s) => s === "ok" ? "Synced" : s === "warn" ? "Needs attention" : s === "syncing" ? "Syncing" : "Idle";
      const sharpBase = ps.sharpFeed?.status || (sharpEvents.length ? "ok" : "idle");
      const feedFresh = Number(state.sharpFeed?.freshCount);
      const feedTransitions = Number(state.sharpFeed?.transitionCount);
      const sharpHealth = computeSharpHealth({
        worker: workerH, events: sharpEvents,
        freshCount: Number.isFinite(feedFresh) ? feedFresh : undefined,
        transitionCount: Number.isFinite(feedTransitions) ? feedTransitions : undefined,
        feedStatus: sharpEnabled ? (sharpBase === "syncing" ? "" : (ps.sharpFeed?.status === "warn" || ps.sharpFeed?.status === "error" ? ps.sharpFeed.status : "ok")) : "ok",
        checkEmpty: sharpEnabled, nowMs: Date.now()
      });
      state.syncHealth = { ...(sh || {}), sharp: sharpHealth };
      const sharpTransitions = sharpHealth.transitions;
      const sharpFresh = sharpHealth.freshCount;
      const sharpPanelStatus = !sharpEnabled ? "idle" : (sharpBase === "syncing" ? "idle" : sharpHealth.status);
      const sharpMatched = Number(state.sharpFeed?.matched);
      const sharpPanelDetail = !sharpEnabled ? "Disabled" : `${sharpHealth.code !== "OK" ? `${sharpHealth.code}: ${sharpHealth.reasons.join(", ")} · ` : ""}${sharpEvents.length} events · ${sharpFresh} fresh · ${sharpTransitions} logged transitions${Number.isFinite(sharpMatched) ? ` · ${sharpMatched} matched` : ""}${Number.isFinite(sharpHealth.oldestQuoteAgeMin) ? ` · oldest quote ${sharpHealth.oldestQuoteAgeMin}m · newest ${sharpHealth.newestQuoteAgeMin}m` : ""} · ${pinnacleProps > 0 ? `${pinnacleProps} Pinnacle player props` : "0 Pinnacle player props"} · sharp CLV ${sharpClvProgress}${playerClvText}${propCloseText} · Pinnacle match funnel: ${(() => { const pf = state._propDropFunnel && state._propDropFunnel.pinnacleFunnel; return pf ? `${pf.pinPropsTotal}→${pf.pinEventMatched}→${pf.pinAthleteMatched}→${pf.pinMarketMatched}→${Number(pf.anchoredCount)||0}→${Number(pf.syntheticCount)||0}` : "—"; })()}${propClvCheckText}`;
      const snapshotCount = Object.keys(state.pregameSnapshots || {}).length;
      const archiveCount = Array.isArray(state._archiveRecords) ? state._archiveRecords.length : 0;
      const sourceRows = [
        { kind: "Source", name: "ESPN Site API v2", status: ps.espnSite?.status || "idle", last: atText(state.lastUpdated), detail: `${ps.espnSite?.detail || "Idle"} · ${state.scores.length} games` },
        { kind: "Source", name: "ESPN Core API v2", status: ps.espnCore?.status || "idle", last: atText(state.lastUpdated), detail: `${ps.espnCore?.detail || "Idle"} · ${state.providers.length} sportsbooks · ${state.futures.length} futures` },
        { kind: "Source", name: "ESPN Common API v3", status: ps.espnStats?.status || "idle", last: atText(state.lastUpdated), detail: `${commonV3Detail} · ${ratingStore.playerStats.size} player profiles` },
        { kind: "Source", name: "BetBetter Modeling API", status: ps.betbetter?.status || "idle", last: atText(state.lastUpdated), detail: `${ps.betbetter?.detail || "Idle"} · ${bbCount} props · ${activeBbPreds} active predictions` },
        { kind: "Source", name: "Sportsbook Review (SBR) Odds", status: sbrStatus, last: atText(sbrFetchedAt || state.syncHealth?.sbrSyncedAt || state.lastUpdated), detail: sbrDataSourcesDetail },
        { kind: "Source", name: "Pinnacle Sharp Feed", status: sharpPanelStatus, last: atText(state.sharpFeed?.receivedAt || Date.parse(state.sharpFeed?.generatedAt || "")), detail: sharpPanelDetail, sharedHealth: sharpHealth },
        { kind: "Source", name: "Neon Sharpfeed Function", status: workerH ? (workerH.ok ? "ok" : "warn") : "idle", last: atText(workerH ? (Date.parse(workerH.generatedAt || "") || workerH.lastRun?.finishedAt) : 0), detail: workerH ? `${workerH.service || "sportsdata-sharp-feed"} v${workerH.version || "?"} · storage ${workerD1?.storage || "—"} · last run ${workerH.lastRun?.ok ? "ok" : "warn"}${!workerH.ok ? ` · reason: ${workerH.lastRun?.error || workerH.error || sharpHealth.reasons.join(", ") || "health check failed"}` : ""}` : "Health not checked · click Check Sync Health" },
        { kind: "Source", name: "Sportsdataverse Python Worker", status: dvLock ? "warn" : (!dvEnabled ? "idle" : (ps.sportsdataverse?.status || "idle")), last: atText(dvH?.lastRun?.finishedAt), detail: dvH ? `${dvLock ? `${dvLockText} · ` : ""}storage ${dvH.storage || "—"} · last run ${dvH.lastRun?.ok ? "ok" : "warn"} · ${Number(dvH.lastRun?.gameCount) || 0} games · ${Number(dvH.lastRun?.leaguesOk) || 0} leagues ok` : `${dvDetail}${dvUrl ? " · health not checked" : ""}` },
        { kind: "Source", name: "Cloudflare Props Worker", status: propsStatus, last: atText(state.lastUpdated), detail: `${propsDetail} · ${pipelineText}` },
        { kind: "Source", name: "PrizePicks Local JSON", status: ppCount > 0 ? "ok" : "idle", last: "—", detail: `${ppCount} props imported` }
      ];
      const databaseRows = [
        { kind: "Database", name: "Browser IndexedDB (SportsAnalyticsDB)", status: state.lastUpdated ? "ok" : "idle", last: atText(state.lastUpdated), detail: `${((Number(state.lastIdbBytes) || 0) / 1024).toFixed(1)} KB IndexedDB cache (all local stores) · ${state.scores.length} games · props ${pipelineText}` },
        { kind: "Database", name: "Browser localStorage", status: state.lastUpdated ? "ok" : "idle", last: atText(state.lastUpdated), detail: `${(state.betLedger || []).length} ledger picks · settings and token envelopes` },
        { kind: "Database", name: "Neon Postgres (sharp feed)", status: workerH ? ((workerD1?.ok !== false) && sharpHealth.status !== "warn" ? "ok" : "warn") : "idle", last: atText(workerD1?.lastRun?.finishedAt || 0), detail: workerH ? `storage ${workerD1?.storage || "—"} · durable ${workerD1?.durable ? "yes" : "no"} · last run ${workerD1?.lastRun ? (workerD1.lastRun.ok !== false ? "ok" : "warn") : "none"} · sharp ${sharpHealth.code}${sharpHealth.code !== "OK" ? ` · reason: ${sharpHealth.reasons.join(", ") || "needs attention"}` : ""}` : "Health not checked" },
        { kind: "Database", name: "Local CLV & odds archive", status: snapshotCount + archiveCount > 0 ? "ok" : "idle", last: atText(state.lastUpdated), detail: `${snapshotCount} pregame snapshots · ${archiveCount} archived odds records` }
      ];
      const allRows = [...sourceRows, ...databaseRows];
      const count = (kind, st) => allRows.filter(r => r.kind === kind && r.status === st).length;
      const attentionText = (n) => `${n} ${n === 1 ? "needs" : "need"} attention`;
      if (syncSummary) {
        const srcSyncing = count("Source", "syncing"), dbSyncing = count("Database", "syncing");
        syncSummary.innerHTML = `<span class="text-emerald-300">Sources: ${count("Source", "ok") + srcSyncing} synced${srcSyncing ? ` (${srcSyncing} syncing)` : ""}${count("Source", "warn") ? `, ${attentionText(count("Source", "warn"))}` : ""}${count("Source", "idle") ? `, ${count("Source", "idle")} idle` : ""}</span> · <span class="text-emerald-300">Databases: ${count("Database", "ok") + dbSyncing} synced${dbSyncing ? ` (${dbSyncing} syncing)` : ""}${count("Database", "warn") ? `, ${attentionText(count("Database", "warn"))}` : ""}${count("Database", "idle") ? `, ${count("Database", "idle")} idle` : ""}</span> · <span class="${pinnacleProps > 0 ? "text-emerald-300" : "text-amber-300"}">Pinnacle player props: ${pinnacleProps}${pinnacleProps === 0 ? " (missing)" : ""}</span>${sharpEnabled ? ` · Sharp health: <span class="${sharpHealth.status === "ok" ? "text-emerald-300" : "text-amber-300"}">${sharpHealth.code}</span>${sharpHealth.code !== "OK" ? ` (reason: ${escapeHtml(sharpHealth.reasons.join(", ") || "needs attention")})` : ""}` : ""} · health checked ${sh.checkedAt ? atText(sh.checkedAt) : "not yet"}`;
      }
      if (syncBody) {
        const renderRows = (title, list) => `<div class="mb-3"><div class="mb-1 text-[10px] font-bold uppercase tracking-wider text-sky-400">${title}</div><table class="w-full text-left text-[11px] tabular-nums"><thead class="border-b border-[#2F3139] text-[10px] uppercase text-slate-500"><tr><th class="px-2 py-1.5">Resource</th><th class="px-2 py-1.5">Status</th><th class="px-2 py-1.5">Last sync</th><th class="px-2 py-1.5">Detail</th></tr></thead><tbody>${list.map(r => `<tr class="border-b border-slate-800/50"><td class="px-2 py-2 font-semibold text-white">${escapeHtml(r.name)}</td>            <td class="px-2 py-2"><span class="rounded-full px-2 py-0.5 text-[10px] font-semibold ${r.status === "ok" ? "bg-emerald-500/15 text-emerald-300" : (r.status === "warn" || r.status === "error") ? "bg-amber-500/15 text-amber-300" : "bg-slate-800 text-slate-300"}">${escapeHtml(r.status === "error" ? "ERROR" : stateText(r.status))}</span></td><td class="px-2 py-2 text-slate-400">${escapeHtml(r.last)}</td><td class="px-2 py-2 text-slate-300">${escapeHtml(r.detail)}</td></tr>`).join("")}</tbody></table></div>`;
        syncBody.innerHTML = renderRows("Data sources", sourceRows) + renderRows("Databases & local stores", databaseRows);
      }
    }
  }

  function getBacktestRecomputeState() {
    const state = getState() || {};
    const bt = state.backtestResults;
    const hasScores = Array.isArray(state.scores) && state.scores.length > 0;
    const currentSignature = getCurrentBacktestSignature();
    const btStale = Boolean(bt && bt.datasetSource === "state.scores" && bt.datasetSignature && currentSignature && bt.datasetSignature !== currentSignature);
    const emptyCached = Boolean(bt && bt.totalGames === 0 && hasScores);
    const missingFdr = Boolean(bt && bt.datasetSource !== "custom" && Number(bt.bets) > 0 && !bt.fdrControl);
    return { state, bt, hasScores, needsRecompute: !bt || emptyCached || btStale || missingFdr };
  }

  function cancelScheduledBacktest() {
    if (backtestRecomputeTimer) {
      clearTimeout(backtestRecomputeTimer);
      backtestRecomputeTimer = null;
    }
    backtestRecomputeGeneration++;
    backtestPending = false;
  }

  function readBacktestMinEdge() {
    return Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
  }

  function runBacktestNow(minEdge = readBacktestMinEdge()) {
    const state = getState() || {};
    const bt = runEspnWalkForwardBacktest(state.scores, minEdge);
    if (bt && bt.totalGames > 0) state.backtestResults = bt;
    return bt;
  }

  function scheduleBacktestRecompute(options = {}) {
    const deferRaw = Number(options.deferMs);
    const delay = Number.isFinite(deferRaw) && deferRaw >= 0 ? deferRaw : BACKTEST_RECOMPUTE_DELAY_MS;
    if (backtestRecomputeTimer) clearTimeout(backtestRecomputeTimer);
    backtestPending = true;
    const generation = ++backtestRecomputeGeneration;
    const tick = () => {
      if (generation !== backtestRecomputeGeneration) return;
      backtestRecomputeTimer = null;
      const current = getBacktestRecomputeState();
      if (current.state.isRefreshing) {
        backtestRecomputeTimer = setTimeout(tick, Math.max(50, delay));
        return;
      }
      if (!current.needsRecompute || !current.hasScores) {
        backtestPending = false;
        paintBacktestPanel(current.bt);
        return;
      }
      try {
        const bt = runBacktestNow(readBacktestMinEdge());
        backtestPending = false;
        paintBacktestPanel(bt);
      } catch (err) {
        backtestPending = false;
        const warnEl = document.getElementById("btSampleWarning");
        if (warnEl) warnEl.textContent = `Backtest update failed: ${err?.message || err}`;
        if (typeof logTerminal === "function") logTerminal("BACKTEST", `Backtest update failed: ${err?.message || err}`, "warn");
      }
    };
    backtestRecomputeTimer = setTimeout(tick, delay);
  }

  function renderBacktestPanel(options = {}) {
    const defer = Boolean(options && options.sync === false);
    const current = getBacktestRecomputeState();
    if (current.needsRecompute) {
      if (defer) {
        if (current.hasScores) scheduleBacktestRecompute(options);
        paintBacktestPanel(current.bt);
        return current.bt;
      }
      cancelScheduledBacktest();
      const bt = runBacktestNow(readBacktestMinEdge());
      paintBacktestPanel(bt);
      return bt;
    }
    cancelScheduledBacktest();
    paintBacktestPanel(current.bt);
    return current.bt;
  }

  function paintBacktestPanel(bt) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    const hasBt = Boolean(bt && typeof bt === "object");
    if (!hasBt) bt = {};
    const risk = getPortfolioRiskSummary(bt);
    const riskText = formatPortfolioRiskSummary(risk);
    const staleSuffix = risk.stale ? " · STALE" : "";
    const setTxt = setText;
    setTxt("btOpenExposure", riskText.openText);
    setTxt("btGamesBets", backtestPending && !hasBt
      ? "Updating..."
      : (hasBt && bt.totalGames !== undefined
        ? `${bt.totalGames} / ${bt.bets ?? 0}${bt.sampleGate && !bt.sampleGate.passed ? " · SMALL SAMPLE" : ""}`
        : "—"));
    const btWarnEl = document.getElementById("btSampleWarning");
    if (btWarnEl) {
      const notes = [...(bt.sampleWarnings || []), ...(bt.warnings || [])];
      if (backtestPending) notes.push("Backtest update queued for the latest scores.");
      if (hasBt && !bt.sharpClvAvailable) notes.push("CLV uses the ESPN closing price proxy, not a sharp-book close.");
      const bd = bt.brierDecomposition;
      if (bd && bd.modelPaired && bd.marketPaired && Number(bd.modelPaired.n) > 0) {
        const f4 = (v) => (v === null || v === undefined ? "—" : Number(v).toFixed(4));
        const mp = bd.modelPaired, mk = bd.marketPaired;
        notes.push(`Murphy Brier decomposition (paired n=${mp.n}): model reliability ${f4(mp.reliability)} − resolution ${f4(mp.resolution)} + uncertainty ${f4(mp.uncertainty)} = ${f4(mp.check)}; market reliability ${f4(mk.reliability)} − resolution ${f4(mk.resolution)} + uncertainty ${f4(mk.uncertainty)} = ${f4(mk.check)}.`);
      }
      btWarnEl.textContent = notes.join(" ");
    }
    setTxt("btWinRate", bt.bets ? `${bt.winRatePct}%` : "—");
    setTxt("btFlatRoi", bt.bets ? `${bt.flatRoiPct >= 0 ? "+" : ""}${bt.flatRoiPct}%` : "—");
    setTxt("btKellyRoi", bt.bets ? `${bt.kellyRoiPct >= 0 ? "+" : ""}${bt.kellyRoiPct}%` : "—");
    setTxt("btMaxDd", bt.bets ? (Number(bt.maxDdPct) > 0 ? `-${bt.maxDdPct}%` : "0.0%") : "—");
    const fdr = bt.fdrControl && typeof bt.fdrControl === "object" ? bt.fdrControl : null;
    const fdrAlpha = fdr && Number.isFinite(Number(fdr.alpha)) ? Number(fdr.alpha) : 0.05;
    const fmtP = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? Number(v).toFixed(4) : "—";
    const fdrDecisionCore = (key, fallbackFlag, fallbackQ) => {
      const entry = fdr && fdr[key] && typeof fdr[key] === "object" ? fdr[key] : null;
      const sig = entry && typeof entry.isSignificant === "boolean" ? entry.isSignificant : fallbackFlag;
      if (typeof sig !== "boolean") return "";
      const qRaw = entry && entry.qValue !== null && entry.qValue !== undefined && Number.isFinite(Number(entry.qValue))
        ? Number(entry.qValue)
        : (fallbackQ !== null && fallbackQ !== undefined && Number.isFinite(Number(fallbackQ)) ? Number(fallbackQ) : null);
      const qTxt = qRaw !== null ? ` q=${qRaw.toFixed(4)}` : "";
      return `FDR ${sig ? "PASS" : "FAIL"}${qTxt}, alpha=${fdrAlpha}`;
    };
    const clvFdrCore = fdrDecisionCore("clv", bt.clvFdrSignificant, bt.clvFdrQValue);
    const clvHasT = bt.clvTStat !== null && bt.clvTStat !== undefined;
    const clvSigTxt = clvHasT
      ? ` (t=${bt.clvTStat >= 0 ? "+" : ""}${bt.clvTStat}, p=${fmtP(bt.clvPValue)}${clvFdrCore ? `, ${clvFdrCore}` : ""})`
      : (clvFdrCore ? ` · CLV ${clvFdrCore}` : "");
    const clvValueTxt = bt.avgClvPct !== null && bt.avgClvPct !== undefined
      ? `${bt.avgClvPct >= 0 ? "+" : ""}${bt.avgClvPct}%${clvSigTxt}`
      : (hasBt ? `N/A (No Open)${clvSigTxt}` : "—");
    setTxt("btAvgClv", clvValueTxt);
    const roiFdrCore = fdrDecisionCore("roi", bt.roiFdrSignificant, bt.roiFdrQValue);
    const roiHasT = bt.roiTStat !== null && bt.roiTStat !== undefined;
    const roiSigTxt = roiHasT
      ? ` · ROI t=${bt.roiTStat >= 0 ? "+" : ""}${bt.roiTStat} (p=${fmtP(bt.roiPValue)}${roiFdrCore ? `, ${roiFdrCore}` : ""})`
      : (roiFdrCore ? ` · ROI ${roiFdrCore}` : "");
    const mb = bt.marketBaseline || null;
    const eceTxt = (bt.ece !== null && bt.ece !== undefined && Number.isFinite(Number(bt.ece))) ? ` · ECE ${(Number(bt.ece) * 100).toFixed(1)}% (walk-forward)` : "";
    const mktTxt = mb && mb.brier !== null && mb.brier !== undefined
      ? ` · mkt Brier ${mb.brier} / LL ${mb.logLoss}${mb.ece !== null && mb.ece !== undefined ? ` / ECE ${(Number(mb.ece) * 100).toFixed(1)}%` : ""} (${mb.games ?? "—"}G)${mb.ece !== null && mb.ece !== undefined ? " [market paired subset]" : ""}`
      : "";
    const brierCore = bt.brier !== null && bt.brier !== undefined
      ? `${bt.brier} / ${bt.logLoss}${eceTxt}${mktTxt}${bt.bssPct !== null && bt.bssPct !== undefined ? ` (BSS ${bt.bssPct >= 0 ? "+" : ""}${bt.bssPct}%)` : ""}${bt.profitFactor !== null && bt.profitFactor !== undefined ? ` · PF ${bt.profitFactor}` : ""}${roiSigTxt}`
      : (roiSigTxt ? roiSigTxt.replace(/^ · /, "") : "—");
    setTxt("btBrierLogLoss", brierCore);
    const dsr = bt.dsrMetrics || null;
    const dsrVal = dsr && dsr.dsr !== null && dsr.dsr !== undefined && Number.isFinite(Number(dsr.dsr)) ? Number(dsr.dsr) : null;
    setTxt("btDsr", dsrVal !== null
      ? `${(dsrVal * 100).toFixed(1)}% · SR/bet ${dsr.sharpe ?? "—"} · ${dsr.observations ?? bt.bets} bets${staleSuffix}`
      : (dsr && dsr.unavailableReason ? "— (DSR unavailable)" : (dsr && dsr.observations >= 5 ? "— (zero variance)" : (dsr && dsr.observations ? `— (${dsr.observations} bets; need ≥5)` : "—"))));
    setTxt("btSlippage", riskText.slippageText);
    const _U = (typeof window !== "undefined" && window.Uncertainty) ? window.Uncertainty : (typeof globalThis !== "undefined" ? globalThis.Uncertainty : null);
    if (_U && typeof _U.sampleGate === "function") {
      const _ci = Array.isArray(bt.roiCi95) ? bt.roiCi95 : null;
      const _ciOk = _ci && _ci.length === 2 && _ci.every(v => v !== null && v !== undefined && Number.isFinite(Number(v)));
      const _gate = bt.sampleGate && typeof bt.sampleGate === "object" ? bt.sampleGate : null;
      const _pg = _gate && _gate.powerGate;
      const _g = _gate
        ? { text: `${_gate.passed ? "PASS" : "SMALL"} (${_gate.games ?? bt.totalGames ?? 0}/${_gate.minGames ?? 200} games, ${_gate.bets ?? bt.bets ?? 0}/${_gate.minBets ?? 100} bets)${_pg && _pg.text ? `; ROI power ${_pg.passed ? "PASS" : "FAIL"} — ${_pg.text}` : ""}` }
        : _U.sampleGate(bt.bets || 0, 100, { powerGate: _pg || null });
      const _ciTxt = _ciOk ? (Math.abs(_ci[1] - _ci[0]) < 1e-9 ? " · ROI 95% CI n too small (0% variance)" : ` · ROI 95% CI ${_ci[0] * 100 >= 0 ? "+" : ""}${(_ci[0] * 100).toFixed(1)}% to ${_ci[1] * 100 >= 0 ? "+" : ""}${(_ci[1] * 100).toFixed(1)}% (±${((_ci[1] - _ci[0]) * 50).toFixed(1)}%)`) : "";
      const bootFmt = (arr, pct) => {
        if (!Array.isArray(arr) || arr.length !== 2 || !arr.every(v => v !== null && v !== undefined && Number.isFinite(Number(v)))) return null;
        const scale = pct ? 100 : 1, suffix = pct ? "%" : "";
        const f = (v) => `${v >= 0 ? "+" : ""}${(v * scale).toFixed(2)}${suffix}`;
        return `${f(arr[0])} to ${f(arr[1])}`;
      };
      const _bootParts = [];
      const _roiBoot = bootFmt(bt.roiBootstrapCi95, true);
      const _clvBoot = bootFmt(bt.clvBootstrapCi95, false);
      const _sharpeBoot = bootFmt(bt.sharpeBootstrapCi95, false);
      if (_roiBoot) _bootParts.push(`ROI ${_roiBoot}`);
      if (_clvBoot) _bootParts.push(`CLV ${_clvBoot}`);
      if (_sharpeBoot) _bootParts.push(`Sharpe ${_sharpeBoot}`);
      const _bootTxt = _bootParts.length ? ` · Block-bootstrap 95% CIs: ${_bootParts.join(" · ")}${bt.bootstrapMeta ? ` (${bt.bootstrapMeta.reps} reps, block ${bt.bootstrapMeta.blockSize})` : ""}` : "";
      setTxt("btRoiUncertainty", `Sample gate: ${_g.text} · Brier and CLV are the headline evidence · units are approximate t-based bands${_ciTxt}${_bootTxt}`);
    } else setTxt("btRoiUncertainty", "—");
    try { if (hasBt && typeof window !== "undefined" && window.AppUiResearch?.paintBacktestExtras) window.AppUiResearch.paintBacktestExtras(bt); } catch (_) {}

    const tbody = document.getElementById("backtestSportBody");
    if (tbody) {
      const bts = state.tableSort.backtestSport, bDir = bts.dir === "asc" ? 1 : -1;
      const sportRows = [...(bt.bySport || [])].sort((a, b) => {
        if (bts.col === "sport") return bDir * String(a.sport || "").localeCompare(String(b.sport || ""));
        if (bts.col === "bets") return bDir * ((a.bets || 0) - (b.bets || 0));
        if (bts.col === "winRate") return bDir * ((a.wins / Math.max(1, a.bets)) - (b.wins / Math.max(1, b.bets)));
        return bDir * ((a.profit / Math.max(1, a.bets)) - (b.profit / Math.max(1, b.bets)));
      });
      tbody.innerHTML = sportRows.length ? sportRows.map(r => {
        const wr = ((r.wins / Math.max(1, r.bets)) * 100).toFixed(1);
        const roi = ((r.profit / Math.max(1, r.bets)) * 100).toFixed(1);
        return `<tr class="hover:bg-slate-800/30"><td class="px-3 py-2 font-semibold text-white uppercase">${escapeHtml(r.sport)}</td><td class="px-2 py-2 text-right text-slate-300">${r.bets}</td><td class="px-2 py-2 text-right text-sky-300">${wr}%</td><td class="px-3 py-2 text-right font-semibold ${Number(roi) >= 0 ? "text-emerald-400" : "text-rose-400"}">${Number(roi) >= 0 ? "+" : ""}${roi}%</td></tr>`;
      }).join("") : `<tr><td colspan="4" class="px-3 py-6 text-center text-slate-500">Click "Run ESPN Backtest" to evaluate historical ESPN slates.</td></tr>`;
    }

    const fdrSummaryEl = document.getElementById("btWiderFdrSummary");
    if (fdrSummaryEl) {
      const hyps = fdr && Array.isArray(fdr.hypotheses) ? fdr.hypotheses : [];
      if (hyps.length) {
        const sigCount = Number.isFinite(Number(fdr.significantCount))
          ? Number(fdr.significantCount)
          : hyps.filter(h => h && h.isSignificant).length;
        const leagueHyp = hyps.filter(h => String((h && h.family) || "").startsWith("league_")).length;
        fdrSummaryEl.textContent = `Wider BH-FDR: ${hyps.length} hypotheses (overall ROI/CLV/Brier skill + ${leagueHyp} league tests), ${sigCount} significant at alpha=${fdrAlpha}.`;
      } else {
        fdrSummaryEl.textContent = "Wider BH-FDR: run a fresh backtest to include overall Brier skill and per-league hypotheses.";
      }
    }
    const leagueBody = document.getElementById("backtestLeagueBody");
    if (leagueBody) {
      const leagueRows = Array.isArray(bt.byLeague) ? bt.byLeague.slice() : [];
      leagueBody.innerHTML = leagueRows.length ? leagueRows.map(r => {
        const roi = Number(r.roiPct);
        const roiCls = Number.isFinite(roi) ? (roi >= 0 ? "text-emerald-400" : "text-rose-400") : "text-slate-400";
        const clvTxt = r.avgClvPct !== null && r.avgClvPct !== undefined && Number.isFinite(Number(r.avgClvPct))
          ? `${Number(r.avgClvPct) >= 0 ? "+" : ""}${Number(r.avgClvPct).toFixed(2)}%` : "—";
        const pairedModel = r.pairedModelBrier !== null && r.pairedModelBrier !== undefined ? r.pairedModelBrier : r.brier;
        const brierTxt = (pairedModel !== null && pairedModel !== undefined)
          ? `${Number(pairedModel).toFixed(4)} / ${r.marketBrier !== null && r.marketBrier !== undefined ? Number(r.marketBrier).toFixed(4) : "—"} (n=${Number(r.pairedGames) || 0})` : "—";
        const bssTxt = r.bssPct !== null && r.bssPct !== undefined ? `${Number(r.bssPct) >= 0 ? "+" : ""}${Number(r.bssPct).toFixed(1)}%` : "—";
        const qRoi = r.roiFdrQValue !== null && r.roiFdrQValue !== undefined ? Number(r.roiFdrQValue).toFixed(4) : "—";
        const qBrier = r.brierFdrQValue !== null && r.brierFdrQValue !== undefined ? Number(r.brierFdrQValue).toFixed(4) : "—";
        const gate = Boolean(r.sampleGate && r.sampleGate.passed);
        const ciRaw = Array.isArray(r.roiCi95) ? r.roiCi95 : null;
        const ciOk = ciRaw && ciRaw.length === 2 && ciRaw.every(v => v !== null && v !== undefined && Number.isFinite(Number(v)));
        const ciDegenerate = ciOk && Math.abs(ciRaw[1] - ciRaw[0]) < 1e-9;
        const ciTxt = ciOk ? (ciDegenerate ? "95% CI n too small (0% variance)" : `95% CI ${ciRaw[0] * 100 >= 0 ? "+" : ""}${(ciRaw[0] * 100).toFixed(1)}%–${ciRaw[1] * 100 >= 0 ? "+" : ""}${(ciRaw[1] * 100).toFixed(1)}% (±${((ciRaw[1] - ciRaw[0]) * 50).toFixed(1)}%)`) : "";
        return `<tr class="hover:bg-slate-800/30"><td class="px-3 py-2 font-semibold text-white">${escapeHtml(r.league || "")} <span class="text-[10px] font-normal uppercase text-slate-500">${escapeHtml(r.sport || "")}</span></td><td class="px-2 py-2 text-right text-slate-300">${Number(r.games) || 0}</td><td class="px-2 py-2 text-right text-slate-300">${Number(r.bets) || 0}</td><td class="px-2 py-2 text-right font-semibold ${roiCls}">${Number.isFinite(roi) ? `${roi >= 0 ? "+" : ""}${roi.toFixed(1)}%` : "—"}${ciTxt ? `<div class="text-[10px] font-normal text-slate-400 tabular-nums">${ciTxt}</div>` : ""}</td><td class="px-2 py-2 text-right text-amber-300">${escapeHtml(clvTxt)}</td><td class="px-2 py-2 text-right text-indigo-300">${escapeHtml(brierTxt)}</td><td class="px-2 py-2 text-right text-sky-300">${escapeHtml(bssTxt)}</td><td class="px-3 py-2 text-right text-[10px] text-slate-400">${escapeHtml(qRoi)} / ${escapeHtml(qBrier)}</td><td class="px-3 py-2 text-right"><span class="rounded px-1.5 py-0.5 text-[10px] font-semibold ${gate ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"}">${gate ? "PASS" : "SMALL"}</span></td></tr>`;
      }).join("") : '<tr><td colspan="9" class="px-3 py-6 text-center text-slate-500">No per-league walk-forward rows yet. Run the ESPN backtest or fetch a historical dataset.</td></tr>';
    }

    const clvBody = document.getElementById("espnClvRecordsBody");
    const clvBadge = document.getElementById("espnClvRecordsBadge");
    if (clvBody) {
      const df = (typeof globalThis !== "undefined" && globalThis.DataFeeds) ? globalThis.DataFeeds : null;
      const hasVal = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));
      const sharpClvOf = (sh) => {
        if (!sh || typeof sh !== "object") return {};
        if (df && typeof df.computeSharpClv === "function") {
          const out = df.computeSharpClv(sh);
          if (out) return out;
        }
        return sh.clv || {};
      };
      const fmtClv = (v) => hasVal(v) ? `${Number(v) >= 0 ? "+" : ""}${Number(v)}%` : "—";
      const scoreMap = new Map((state.scores || []).map(s => [String(s.id), s]));
      const clvRecs = Object.entries(state.pregameSnapshots || {}).filter(([, s]) => {
        // Exclude legacy records whose "open" was captured at or after kickoff.
        if (!s || !s.frozen) return true;
        if (s.openSource === "ESPN Core v2") return true;
        const openTs = Number(s.openTs || s.capturedAt || 0);
        const startTs = Number(s.startTimestamp || 0);
        return !(startTs > 0 && openTs >= startTs - 60000);
      }).map(([id, s]) => {
        const g = scoreMap.get(String(id));
        const oA = s.openAwayMl ?? null, oH = s.openHomeMl ?? null, oD = s.openDrawMl ?? null;
        const cA = s.closeAwayMl ?? null, cH = s.closeHomeMl ?? null, cD = s.closeDrawMl ?? null;
        const clv = s.clv || (df && typeof df.computeSnapshotClv === "function" ? df.computeSnapshotClv(s) : null) || ((oA && oH && cA && cH) ? (() => {
          const [onA, onH] = noVigTwoWay(oA, oH);
          const [cnA, cnH] = noVigTwoWay(cA, cH);
          return { awayClvPct: Number(((cnA - onA) * 100).toFixed(2)), homeClvPct: Number(((cnH - onH) * 100).toFixed(2)) };
        })() : {});
        const sMove = (s.openSpread !== null && s.openSpread !== undefined && s.closeSpread !== null && s.closeSpread !== undefined && Number.isFinite(Number(s.openSpread)) && Number.isFinite(Number(s.closeSpread)))
          ? Math.round((Number(s.closeSpread) - Number(s.openSpread)) * 100) / 100 : null;
        const sh = s.sharp && typeof s.sharp === "object" ? s.sharp : null;
        const shClv = sh ? sharpClvOf(sh) : {};
        const sharp = sh ? {
          oA: sh.openAwayMl ?? null, oH: sh.openHomeMl ?? null, oD: sh.openDrawMl ?? null,
          cA: sh.closeAwayMl ?? null, cH: sh.closeHomeMl ?? null, cD: sh.closeDrawMl ?? null,
          oSp: sh.openSpread ?? null, cSp: sh.closeSpread ?? null,
          sMove: (hasVal(sh.openSpread) && hasVal(sh.closeSpread)) ? Math.round((Number(sh.closeSpread) - Number(sh.openSpread)) * 100) / 100 : null,
          homeClvPct: shClv.homeClvPct ?? null, awayClvPct: shClv.awayClvPct ?? null, drawClvPct: shClv.drawClvPct ?? null,
          frozen: Boolean(hasVal(sh.closeHomeMl) || hasVal(sh.closeAwayMl) || hasVal(sh.closeDrawMl))
        } : null;
        return {
          id, league: s.league || g?.league || "ESPN",
          matchup: s.matchup || (g ? `${g.awayFull || g.away} @ ${g.homeFull || g.home}` : `Game #${id}`),
          startTimestamp: Number(s.startTimestamp || g?.startTimestamp || 0),
          oA, oH, oD, cA, cH, cD,
          oSp: s.openSpread ?? null, cSp: s.closeSpread ?? null,
          sMove,
          awayClvPct: clv.awayClvPct ?? null,
          homeClvPct: clv.homeClvPct ?? null,
          drawClvPct: clv.drawClvPct ?? null,
          frozen: Boolean(s.frozen),
          openSource: s.openSource || "ESPN",
          sharp
        };
      }).sort((a, b) => (a.startTimestamp || 0) - (b.startTimestamp || 0));
      if (clvBadge) clvBadge.textContent = `${clvRecs.length} records`;
      clvBody.innerHTML = clvRecs.length ? clvRecs.slice(0, 120).map(r => {
        const espnClv = r.homeClvPct !== null
          ? `<span class="${r.homeClvPct >= 0 ? "text-emerald-400" : "text-slate-300"}">${r.homeClvPct >= 0 ? "+" : ""}${r.homeClvPct}%</span> / <span class="${r.awayClvPct >= 0 ? "text-emerald-400" : "text-slate-300"}">${r.awayClvPct >= 0 ? "+" : ""}${r.awayClvPct}%</span>${r.drawClvPct !== null ? ` / <span class="${r.drawClvPct >= 0 ? "text-emerald-400" : "text-slate-300"}">${r.drawClvPct >= 0 ? "+" : ""}${r.drawClvPct}%</span>` : ""}`
          : "—";
        const sharpOpen = r.sharp
          ? `<div class="mt-1 text-[10px] text-amber-300">Pinnacle: ${fmtOdds(r.sharp.oA)} / ${fmtOdds(r.sharp.oH)}${r.sharp.oD !== null ? ` / ${fmtOdds(r.sharp.oD)}` : ""}${r.sharp.oSp !== null ? ` · ${fmtSpread(r.sharp.oSp)}` : ""}</div>` : "";
        const sharpClose = r.sharp
          ? `<div class="mt-1 text-[10px] text-amber-300">Pinnacle: ${fmtOdds(r.sharp.cA)} / ${fmtOdds(r.sharp.cH)}${r.sharp.cD !== null ? ` / ${fmtOdds(r.sharp.cD)}` : ""}${r.sharp.cSp !== null ? ` · ${fmtSpread(r.sharp.cSp)}` : ""}</div>` : "";
        const sharpMove = r.sharp && r.sharp.sMove !== null
          ? `<div class="text-[10px] font-normal text-amber-300">Pinnacle ${r.sharp.sMove > 0 ? "+" : ""}${r.sharp.sMove}</div>` : "";
        const sharpClv = r.sharp && (r.sharp.homeClvPct !== null || r.sharp.awayClvPct !== null || r.sharp.drawClvPct !== null)
          ? `<div class="mt-1 text-[10px] text-amber-300">Pinnacle H ${fmtClv(r.sharp.homeClvPct)} / A ${fmtClv(r.sharp.awayClvPct)}${r.sharp.drawClvPct !== null ? ` / D ${fmtClv(r.sharp.drawClvPct)}` : ""} · ${r.sharp.frozen ? "CLOSE" : "LIVE"}</div>` : "";
        return `
        <tr class="hover:bg-slate-800/30">
          <td class="px-3 py-2"><span class="mr-1.5 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${escapeHtml(r.league)}</span><span class="font-semibold text-white">${escapeHtml(r.matchup)}</span></td>
          <td class="px-3 py-2 text-slate-300">${fmtOdds(r.oA)} / ${fmtOdds(r.oH)}${r.oD !== null ? ` / ${fmtOdds(r.oD)}` : ""}${r.oSp !== null ? ` · <span class="text-indigo-300">${fmtSpread(r.oSp)}</span>` : ""}${sharpOpen}</td>
          <td class="px-3 py-2 text-slate-200">${fmtOdds(r.cA)} / ${fmtOdds(r.cH)}${r.cD !== null ? ` / ${fmtOdds(r.cD)}` : ""}${r.cSp !== null ? ` · <span class="text-indigo-300">${fmtSpread(r.cSp)}</span>` : ""}${sharpClose}</td>
          <td class="px-3 py-2 text-right font-semibold ${r.sMove !== null && r.sMove !== 0 ? "text-amber-300" : "text-slate-400"}">${r.sMove !== null ? `${r.sMove > 0 ? "+" : ""}${r.sMove}` : "—"}${sharpMove}</td>
          <td class="px-3 py-2 text-right font-semibold">${espnClv}${sharpClv}</td>
          <td class="px-3 py-2 text-right text-[10px]"><span class="rounded px-1.5 py-0.5 font-semibold ${r.frozen ? "bg-emerald-500/15 text-emerald-300" : "bg-sky-500/15 text-sky-300"}">${r.frozen ? "FROZEN" : "OPEN"}</span> <span class="text-slate-400">${escapeHtml(r.openSource)}</span>${r.sharp ? `<div class="mt-1 text-amber-300">Pinnacle ${r.sharp.frozen ? "CLOSE" : "LIVE"}</div>` : ""}</td>
        </tr>`;
      }).join("") : `<tr><td colspan="6" class="px-3 py-6 text-center text-slate-500">Sync ESPN or connect Pinnacle Sharp to capture open/close CLV records.</td></tr>`;
    }

    if (typeof Chart !== "undefined" && state.activeTab === "lab") {
      const canvas = document.getElementById("chartBacktestEquity");
      if (canvas && typeof Chart === "function") {
        const pts = bt.equityCurve || [];
        const btLabels = pts.map((_, idx) => idx === 0 ? "Start" : `#${idx}`);
        const flatData = pts.map(p => p.flatUnits);
        const kellyData = pts.map(p => p.kellyPct);
        if (chartBacktestEquity) {
          chartBacktestEquity.data.labels = btLabels;
          chartBacktestEquity.data.datasets[0].data = flatData;
          chartBacktestEquity.data.datasets[1].data = kellyData;
          applyChartTheme(chartBacktestEquity);
      chartBacktestEquity.update("none");
        } else {
        chartBacktestEquity = new Chart(canvas.getContext("2d"), {
          type: "line",
          data: {
            labels: pts.map((_, idx) => idx === 0 ? "Start" : `#${idx}`),
            datasets: [
              { label: "Flat 1u Profit (u)", data: pts.map(p => p.flatUnits), borderColor: "#34d399", backgroundColor: "rgba(52,211,153,0.15)", tension: 0.25, pointRadius: 1.5 },
              { label: "Kelly Bankroll Δ (%)", data: pts.map(p => p.kellyPct), borderColor: "#38bdf8", backgroundColor: "rgba(56,189,248,0.12)", tension: 0.25, pointRadius: 1.5 }
            ]
          },
          options: {
            responsive: true, maintainAspectRatio: false,
            plugins: { legend: { labels: { color: "#cbd5e1", font: { size: 11 } } } },
            scales: { x: { ticks: { color: "#94a3b8", font: { size: 10 } }, grid: { display: false } }, y: { ticks: { color: "#94a3b8", font: { size: 10 } }, grid: { color: "rgba(51,65,85,0.35)" } } }
          }
        });
        }
      }
    }
  }

  function renderResearchAuditPanel() {
    const host = document.getElementById("researchAuditSummary");
    if (!host) return;
    const state = getState();
    const audit = getResearchAuditApi();
    if (!audit || typeof audit.recordsFromLedger !== "function" || typeof audit.evaluate !== "function") {
      host.textContent = "research-audit.js is not loaded.";
      return;
    }
    let records = [], evaluation = null;
    try {
      records = audit.recordsFromLedger(state.betLedger || [], state.scores || [], { now: Date.now() });
      evaluation = audit.evaluate(records);
    } catch (err) {
      host.textContent = `Research audit error: ${err?.message || err}`;
      return;
    }
    if (!records.length) {
      const emptyMsg = "No saved MARKET ledger picks yet. Log a moneyline pick on the Markets tab first; only settled picks with source-timestamped quote provenance are accepted.";
      host.innerHTML = `<div class="rounded-xl border border-slate-700 bg-slate-950/60 p-3 text-xs text-slate-400">${emptyMsg}</div>`;
      if (typeof Node === "undefined") host.textContent = emptyMsg;
      return;
    }
    const fmtNum = (v, digits = 4) => (v !== null && v !== undefined && Number.isFinite(Number(v)))
      ? Number(v).toFixed(digits) : "—";
    const ci = Array.isArray(evaluation.pairedBrierImprovementCi95) ? evaluation.pairedBrierImprovementCi95 : [null, null];
    const ciText = ci[0] !== null && ci[1] !== null
      ? `[${fmtNum(ci[0])}, ${fmtNum(ci[1])}]`
      : "Insufficient date blocks";
    const rejected = Array.isArray(evaluation.rejected) ? evaluation.rejected : [];
    const savedBundle = state.researchAudit && state.researchAudit.schema === audit.SCHEMA ? state.researchAudit : null;
    let chainInfo = null;
    if (savedBundle && typeof audit.verifyBundle === "function") {
      if (auditVerifyCache.has(savedBundle)) {
        chainInfo = auditVerifyCache.get(savedBundle);
      } else {
        try {
          chainInfo = audit.verifyBundle(savedBundle);
        } catch (_) {
          chainInfo = { valid: false, errors: ["verification-error"], headHash: null };
        }
        auditVerifyCache.set(savedBundle, chainInfo);
      }
    }
    const bundleStale = Boolean(savedBundle && savedBundle.evaluation &&
      JSON.stringify(savedBundle.evaluation) !== JSON.stringify(evaluation));
    const chainValid = Boolean(chainInfo && chainInfo.valid);
    const chainLabel = !chainValid ? "invalid / tampered" : (bundleStale ? "valid for saved bundle (ledger changed — re-run Evaluate)" : "valid");
    const chainCls = !chainValid ? "text-rose-300" : (bundleStale ? "text-amber-300" : "text-emerald-300");
    const chainHtml = savedBundle && savedBundle.hashChain
      ? `<span>Audit hash chain: <strong class="${chainCls}">${chainLabel}</strong>${chainInfo && chainInfo.headHash ? ` · head ${escapeHtml(String(chainInfo.headHash).slice(0, 16))}…` : ""}${chainInfo && chainInfo.errors && chainInfo.errors.length ? ` · ${escapeHtml(chainInfo.errors.slice(0, 3).join(", "))}` : ""}</span>`
      : '<span>Audit hash chain: <strong class="text-slate-400">not built</strong> — click Evaluate or Export to build the SHA-256 chain.</span>';
    const rejectionRows = rejected.slice(0, 8).map(r => {
      const reasons = Array.isArray(r.reasons) ? r.reasons.join(", ") : String(r.reasons || "rejected");
      return `<li><span class="text-slate-300">${escapeHtml(r.id || "unknown")}</span>: ${escapeHtml(reasons)}</li>`;
    }).join("");
    host.innerHTML = `
      <div class="grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-3 lg:grid-cols-6">
        <div class="rounded-xl bg-slate-950/60 p-2.5"><div class="text-[10px] uppercase text-slate-400">Accepted</div><div class="mt-0.5 text-sm font-bold text-emerald-300">${evaluation.accepted} / ${evaluation.supplied}</div></div>
        <div class="rounded-xl bg-slate-950/60 p-2.5"><div class="text-[10px] uppercase text-slate-400">Rejected</div><div class="mt-0.5 text-sm font-bold ${rejected.length ? "text-amber-300" : "text-slate-300"}">${rejected.length}</div></div>
        <div class="rounded-xl bg-slate-950/60 p-2.5"><div class="text-[10px] uppercase text-slate-400">Model / Market Brier</div><div class="mt-0.5 text-sm font-bold text-sky-300">${fmtNum(evaluation.modelBrier)} / ${fmtNum(evaluation.marketBrier)}</div></div>
        <div class="rounded-xl bg-slate-950/60 p-2.5"><div class="text-[10px] uppercase text-slate-400">Model / Market Log-Loss</div><div class="mt-0.5 text-sm font-bold text-indigo-300">${fmtNum(evaluation.modelLogLoss)} / ${fmtNum(evaluation.marketLogLoss)}</div></div>
        <div class="rounded-xl bg-slate-950/60 p-2.5"><div class="text-[10px] uppercase text-slate-400">Date Blocks</div><div class="mt-0.5 text-sm font-bold text-white">${evaluation.dateBlocks}${evaluation.sufficientDateBlocks ? " · gate passed" : " · below gate"}</div></div>
        <div class="rounded-xl bg-slate-950/60 p-2.5"><div class="text-[10px] uppercase text-slate-400">Paired Brier Improvement</div><div class="mt-0.5 text-sm font-bold ${evaluation.pairedBrierImprovement !== null && evaluation.pairedBrierImprovement > 0 ? "text-emerald-300" : "text-slate-300"}">${fmtNum(evaluation.pairedBrierImprovement)}</div><div class="text-[10px] text-slate-500">95% CI ${escapeHtml(ciText)}</div></div>
      </div>
      <div class="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <span>Positive Brier evidence: <strong class="${evaluation.positiveBrierEvidence ? "text-emerald-300" : "text-amber-300"}">${evaluation.positiveBrierEvidence ? "yes" : "no"}</strong> · Research release ready: <strong class="text-amber-300">no (release gates fail closed)</strong></span>
        <span>Scope: ${escapeHtml(evaluation.scope || "frozen-binary-moneyline-predictions")}</span>
      </div>
      <div class="mt-1 text-[11px] text-slate-400">${chainHtml}</div>
      ${rejectionRows ? `<details class="mt-2 text-[11px] text-slate-400"><summary class="cursor-pointer text-amber-300">Rejected picks (${rejected.length})</summary><ul class="mt-1.5 list-disc space-y-0.5 pl-5">${rejectionRows}</ul></details>` : ""}
    `;
    if (typeof Node === "undefined") {
      host.textContent = `Accepted: ${evaluation.accepted} / ${evaluation.supplied} | Rejected: ${rejected.length} | Model / Market Brier: ${fmtNum(evaluation.modelBrier)} / ${fmtNum(evaluation.marketBrier)} | Model / Market Log-Loss: ${fmtNum(evaluation.modelLogLoss)} / ${fmtNum(evaluation.marketLogLoss)} | Date Blocks: ${evaluation.dateBlocks} | Paired Brier Improvement: ${fmtNum(evaluation.pairedBrierImprovement)} | 95% CI: ${ciText} | Positive Brier evidence: ${evaluation.positiveBrierEvidence ? "yes" : "no"} | Research release ready: no`;
    }
  }

  function renderArchiveHealthPanel() {
    const api = getArchiveApi();
    const state = getState() || {};
    if (!document.getElementById("archiveHealthSummary")) return;
    const summary = api && typeof api.getSummary === "function"
      ? api.getSummary()
      : { recordCount: 0, eventCount: 0, bookQuoteCount: 0, lastSyncAt: null, lastSyncResult: null, topLeagues: [] };
    let health = null;
    if (api && typeof api.computeDataHealth === "function") {
      try {
        health = api.computeDataHealth(state.scores || [], summary, {
          nowMs: Date.now(),
          pregameSnapshots: state.pregameSnapshots || {},
          providerSync: state.providerSync || {}
        });
      } catch (_) { health = null; }
    }
    if (!health) {
      health = {
        score: 0, grade: "F", status: "degraded", games: (state.scores || []).length,
        gamesWithOdds: 0, gamesWithMl: 0, gamesWithSpread: 0, gamesWithTotal: 0,
        bookQuotes: 0, staleBooks: 0, booksMissingTimestamp: 0, freshQuotePct: 0,
        archive: { records: Number(summary.recordCount) || 0, events: Number(summary.eventCount) || 0 },
        flags: ["Odds archive module not loaded"]
      };
    }
    const set = setText;
    set("archiveHealthScore", `${health.score}/100 · ${health.grade} (${health.status})`);
    set("archiveHealthCoverage", `${health.gamesWithMl}/${health.games} ML · ${health.gamesWithSpread} spread · ${health.gamesWithTotal} O/U`);
    set("archiveHealthFreshness", `${Number(health.freshQuotePct || 0).toFixed(0)}% fresh${(health.staleBooks + health.booksMissingTimestamp) ? ` · ${health.staleBooks} stale / ${health.booksMissingTimestamp} no-ts` : ""}`);
    set("archiveRecordsCount", String(health.archive.records));
    set("archiveEventsCount", String(health.archive.events));
    let syncTxt = "Never";
    if (summary.lastSyncAt) {
      const d = new Date(summary.lastSyncAt);
      syncTxt = Number.isFinite(d.getTime()) ? d.toLocaleString() : "Recorded";
      const r = summary.lastSyncResult || {};
      if (r.archivedRecords !== undefined || r.fetchedGames !== undefined) {
        syncTxt += ` · ${Number(r.fetchedGames) || 0}G / ${Number(r.archivedRecords) || 0} rec${Number(r.errorCount) ? ` / ${r.errorCount} err` : ""}`;
      }
    }
    set("archiveLastSync", syncTxt);
    const flagsEl = document.getElementById("archiveHealthFlags");
    if (flagsEl) flagsEl.textContent = (health.flags && health.flags.length) ? health.flags.join(" · ") : "No data health issues detected.";
    const leagueBody = document.getElementById("archiveLeagueBody");
    if (leagueBody) {
      const leagues = Array.isArray(summary.topLeagues) ? summary.topLeagues : [];
      leagueBody.innerHTML = leagues.length
        ? leagues.map(l => `<tr class="hover:bg-slate-800/30"><td class="px-3 py-2 font-semibold text-white">${escapeHtml(l.league || "")}</td><td class="px-3 py-2 text-slate-300">${escapeHtml(l.sport || "")}</td><td class="px-3 py-2 text-right text-sky-300">${Number(l.records) || 0}</td><td class="px-3 py-2 text-right text-slate-300">${Number(l.bookQuotes) || 0}</td></tr>`).join("")
        : '<tr><td colspan="4" class="px-3 py-5 text-center text-slate-500">No archived odds yet. Live polls or an ESPN archive sync will populate this table.</td></tr>';
    }
  }

  function renderCalibrationFallback(bins) {
    const host = document.getElementById("calibrationSvgFallback");
    const canvas = document.getElementById("chartCalibration");
    const pv = typeof window !== "undefined" ? window.ProsumerVisuals : null;
    if (typeof Chart !== "undefined") {
      if (host) host.classList.add("hidden");
      if (canvas) canvas.classList.remove("hidden");
      return;
    }
    if (!host || !pv || typeof pv.renderCalibrationSVG !== "function") return;
    host.innerHTML = pv.renderCalibrationSVG((Array.isArray(bins) ? bins : []).filter(b => b && Number(b.count) > 0));
    host.classList.remove("hidden");
    if (canvas) canvas.classList.add("hidden");
  }

  function renderLab(options = {}) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    renderBacktestPanel({ sync: Boolean(options && options.syncBacktest === true), deferMs: options?.deferMs });
    renderResearchAuditPanel();
    renderArchiveHealthPanel();
    const empW = getEmpiricalWeights(), cal = ratingStore.calibration.probCal || {};
    const calTargetLabel = _CAL.getTargetLabel(cal.target);
    const calScopeInfo = _CAL.getScopeInfo(cal.evaluationScope);
    const calScopeLabel = calScopeInfo.label;
    // Show the post-shrinkage values the engine actually applies.
    const appliedCal = _CAL.getActiveCalibrationParams(ratingStore.calibration);
    const calTempText = appliedCal.temp.toFixed(3);
    const calBiasText = `${appliedCal.bias >= 0 ? "+" : ""}${appliedCal.bias.toFixed(3)}`;
    const calLogLoss = (cal.logLossCal !== null && cal.logLossCal !== undefined && Number.isFinite(Number(cal.logLossCal))) ? Number(cal.logLossCal).toFixed(4) : "—";
    const calBrier = (cal.brierCal !== null && cal.brierCal !== undefined && Number.isFinite(Number(cal.brierCal))) ? Number(cal.brierCal).toFixed(4) : "—";
    const labRow = (label, value, cls = "text-slate-200") => `<div class="flex items-start justify-between gap-3 rounded-lg bg-slate-950/60 px-3 py-2"><span class="shrink-0 text-slate-300">${label}</span><span class="min-w-0 break-words text-right font-semibold ${cls} tabular-nums">${value}</span></div>`;
    document.getElementById("labWeightsBox").innerHTML = `
      ${labRow("MOV-Elo Weight", `${(empW.wElo * 100).toFixed(1)}%`, "text-sky-400")}
      ${labRow("Glicko-2 Weight", `${(empW.wGlicko * 100).toFixed(1)}%`, "text-indigo-400")}
      ${labRow("GBDT + XGBoost Weight", `${(empW.wLgb * 100).toFixed(1)}%`, "text-emerald-400")}
      ${labRow("Calibration Temp / Bias", `T=${calTempText} / b=${calBiasText}`, "text-amber-400")}
      ${Math.abs(Number(appliedCal.bias) || 0) > 0.15 ? `<div class="mt-1 rounded border border-amber-500/40 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300">|b| > 0.15 bias warning: T=${calTempText} / b=${calBiasText} exceeds 0.15 — home/favorite residual intercept bias.</div>` : ""}
      ${labRow("Market-Prior Blend α", `${Math.round((Number(state?.settings?.bbWeight) || 0) * 100)}% (alpha)`, "text-sky-400")}
      ${labRow("Calibration Active", appliedCal.applied ? "Yes (OOS gate passed)" : "No (baseline / gate not passed)", appliedCal.applied ? "text-emerald-300" : "text-slate-300")}
      ${labRow("Calibration Brier", calBrier, "text-sky-300")}
      ${labRow("Calibration Log-Loss", calLogLoss, "text-sky-300")}
      ${labRow("Calibration Source", `${escapeHtml(cal.sourceLabel || _CAL.DEFAULT_SOURCE_LABEL)} (IRLS)`, "text-slate-200")}
      ${labRow("Calibration Target", escapeHtml(calTargetLabel), "text-amber-300")}
      ${labRow("Evaluation Scope", escapeHtml(calScopeLabel), calScopeInfo.outOfSample ? "text-emerald-300" : "text-slate-300")}
      ${labRow("Per-Sport Calibration", Object.entries(ratingStore.calibration.bySport || {}).map(([k]) => { const p = _CAL.getActiveCalibrationParams(ratingStore.calibration, k); const code = ({ basketball: "BKB", baseball: "BSB", hockey: "HOC", tennis: "TEN", soccer: "SOC", football: "FOO" })[String(k).toLowerCase()] || String(k).slice(0, 3).toUpperCase(); return `${code}:T=${p.temp.toFixed(2)}/b=${p.bias >= 0 ? "+" : ""}${p.bias.toFixed(2)}`; }).join(" · ") || "Global Fallback", "text-cyan-300")}
      ${labRow("Sim Engines", "footballsim · fbsimcore · basket-sim · ZenGM", "text-fuchsia-300")}
      ${labRow("Active Engine", `v${escapeHtml(window.QuantEngine?.version || "2.0.12-quant")} · Per-Sport Cal · Convex QP (PSD)`, "text-violet-300")}
    `;
    const btForBuckets = state.backtestResults && typeof state.backtestResults === "object" ? state.backtestResults : {};
    const evBucketData = Array.isArray(btForBuckets.evBuckets) ? btForBuckets.evBuckets : [];
    const evBucketRows = ["0–3%", "3–6%", "6–10%", "10%+"].map(b => {
      const r = evBucketData.find(x => x && x.label === b) || { n: 0 };
      const wr = r.n && r.winRatePct !== null && r.winRatePct !== undefined ? `${Number(r.winRatePct).toFixed(1)}%` : "—";
      const roi = r.n && r.roiPct !== null && r.roiPct !== undefined ? `${Number(r.roiPct) >= 0 ? "+" : ""}${Number(r.roiPct).toFixed(1)}%` : "—";
      const clv = r.n && r.avgClvPct !== null && r.avgClvPct !== undefined ? `${Number(r.avgClvPct) >= 0 ? "+" : ""}${Number(r.avgClvPct).toFixed(2)}%` : "—";
      return `<tr><td class="px-2 py-1">${b}</td><td class="px-2 py-1">${Number(r.n) || 0}</td><td class="px-2 py-1">${wr}</td><td class="px-2 py-1">${roi}</td><td class="px-2 py-1">${clv}</td></tr>`;
    }).join("");
    const evBucketSum = evBucketData.reduce((s, r) => s + (Number(r && r.n) || 0), 0);
    const evBucketNote = evBucketData.length ? `<div class="mt-1 text-[10px] text-slate-500">ESPN walk-forward bets · n=${evBucketSum} (matches backtest bets ${Number(btForBuckets.bets) || 0})</div><div class="mt-1 text-[10px] text-amber-300/90" data-ev-outlier-note="1">10%+ EV bucket: small sample, winner's curse risk. Verify the line and injury status before betting. Use the Max EV % filter to inspect or exclude ≥10% outliers; default backtest is unchanged.</div>` : `<div class="mt-1 text-[10px] text-slate-500">No backtest bets yet — run the ESPN backtest to populate EV buckets.</div>`;
    const scorecard = `<div class="mt-3 rounded-lg border border-slate-800 bg-slate-950/60 p-2"><div class="mb-1 text-xs font-semibold text-slate-300">EV-bucket table</div><table class="w-full text-[10px]"><thead><tr><th class="px-2 py-1 text-left">EV</th><th>n</th><th>WR</th><th>ROI</th><th>avg CLV</th></tr></thead><tbody>${evBucketRows}</tbody></table>${evBucketNote}<div class="mt-2 text-xs font-semibold text-slate-300">Prop Market Scorecard</div><div class="text-[10px] text-slate-400">SMALL SAMPLE until n >= 100</div></div>`;
    const host = document.getElementById("labWeightsBox");
    if (host && typeof host.insertAdjacentHTML === "function") host.insertAdjacentHTML("beforeend", scorecard);
    else if (host) host.innerHTML = `${host.innerHTML || ""}${scorecard}`;
    renderCalibrationFallback(cal.bins || []);
  }

  function renderCharts(markets) {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    if (typeof Chart === "undefined") return;
    if (state.activeTab !== "markets" && state.activeTab !== "lab") return;
    try {
    if (state.activeTab === "markets") {
    const probSlice = markets.slice(0, 10);
    const probLabels = probSlice.map(m => `${m.away}@${m.home}`);
    const mlProbsFor = (m) => {
      const view = mlProbView(m);
      return { pH: view.home, pA: view.away };
    };
    const spreadProbsFor = (m) => {
      const view = spreadView(m);
      if (view.line === null || m.missingModelData) return { line: null, pHome: null, pAway: null, modelHome: null, modelAway: null, marketHome: null, marketAway: null };
      return {
        line: view.line, pHome: view.finalHome ?? view.modelHome, pAway: view.finalAway ?? view.modelAway,
        modelHome: view.modelHome, modelAway: view.modelAway, marketHome: view.marketHome, marketAway: view.marketAway
      };
    };
    const winWinnerProbs = probSlice.map(m => {
      const { pH, pA } = mlProbsFor(m);
      const vals = [pH, pA].filter(v => v !== null && Number.isFinite(v));
      return vals.length ? Number((Math.max(...vals) * 100).toFixed(1)) : null;
    });
    const drawProbs = probSlice.map(m => (!m.missingModelData && m.sport === "soccer" && hasNum(m.mlDrawProb)) ? Number((Number(m.mlDrawProb) * 100).toFixed(1)) : null);
    const spreadCoverProbs = probSlice.map(m => {
      const sp = spreadProbsFor(m);
      const vals = [sp.pHome, sp.pAway].filter(v => v !== null && Number.isFinite(v));
      return vals.length ? Number((Math.max(...vals) * 100).toFixed(1)) : null;
    });
    const probMeta = probSlice.map(m => {
      const { pH, pA } = mlProbsFor(m);
      const favHome = pH !== null && (pA === null || pH >= pA);
      const favTeam = (pH === null && pA === null) ? "—" : (favHome ? m.home : m.away);
      const sp = spreadProbsFor(m);
      const spVals = [sp.pHome, sp.pAway].filter(v => v !== null && Number.isFinite(v));
      const hasSp = sp.line !== null && spVals.length > 0;
      const spHomeFav = sp.pHome !== null && (sp.pAway === null || sp.pHome >= sp.pAway);
      const spTeam = hasSp ? (spHomeFav ? m.home : m.away) : "";
      const spLine = hasSp ? fmtSpread(spHomeFav ? Number(sp.line) : -Number(sp.line)) : "";
      const spModel = hasSp ? (spHomeFav ? sp.modelHome : sp.modelAway) : null;
      const spMkt = hasSp ? (spHomeFav ? sp.marketHome : sp.marketAway) : null;
      const spDetail = hasSp ? `${spModel !== null ? `Model ${(spModel * 100).toFixed(1)}%` : "Model —"} · ${spMkt !== null ? `Mkt ${(spMkt * 100).toFixed(1)}%` : "Mkt —"}` : "";
      return { favTeam, away: m.away, home: m.home, pA: pA !== null ? (pA * 100).toFixed(1) : "—", pH: pH !== null ? (pH * 100).toFixed(1) : "—", hasDraw: m.sport === "soccer", spLabel: hasSp ? `${spTeam} ${spLine}` : "No Spread", spDetail };
    });

    const probCanvas = document.getElementById("chartProbOutcome");
    if (probCanvas && typeof Chart === "function") {
      if (chartProbOutcome) {
        chartProbOutcome.data.labels = probLabels;
        chartProbOutcome.data.datasets[0].data = winWinnerProbs;
        chartProbOutcome.data.datasets[1].data = drawProbs;
        chartProbOutcome.data.datasets[2].data = spreadCoverProbs;
        chartProbOutcome.$probMeta = probMeta;
        applyChartTheme(chartProbOutcome);
      chartProbOutcome.update("none");
      } else {
        chartProbOutcome = new Chart(probCanvas.getContext("2d"), {
          type: "bar",
          data: {
            labels: probLabels,
            datasets: [
              { label: "More Probable Winner %", data: winWinnerProbs, backgroundColor: "rgba(56, 189, 248, 0.85)", borderRadius: 4 },
              { label: "Draw Prob % (Soccer)", data: drawProbs, backgroundColor: "rgba(251, 191, 36, 0.8)", borderRadius: 4 },
              { label: "Most Probable Spread Cover %", data: spreadCoverProbs, backgroundColor: "rgba(129, 140, 248, 0.8)", borderRadius: 4 }
            ]
          },
          options: {
            responsive: true, maintainAspectRatio: false,
            plugins: {
              legend: { labels: { color: "#cbd5e1", font: { size: 11 } } },
              tooltip: {
                callbacks: {
                  label: (ctx) => {
                    const meta = (ctx.chart.$probMeta || [])[ctx.dataIndex];
                    if (!meta) return `${ctx.dataset.label}: ${ctx.parsed.y}%`;
                    if (ctx.datasetIndex === 0) return `More Probable Winner: ${meta.favTeam} (${ctx.parsed.y}%) [${meta.away} ${meta.pA}% vs ${meta.home} ${meta.pH}%]`;
                    if (ctx.datasetIndex === 1) return meta.hasDraw ? `Draw Probability: ${ctx.parsed.y}%` : "Draw Probability: N/A (Non-draw sport)";
                    return `Most Probable Spread: ${meta.spLabel} (${ctx.parsed.y ?? "—"}%)${meta.spDetail ? ` · ${meta.spDetail}` : ""}`;
                  }
                }
              }
            },
            scales: { x: { ticks: { color: "#94a3b8", font: { size: 10 } }, grid: { display: false } }, y: { min: 0, max: 100, ticks: { color: "#94a3b8", font: { size: 10 }, callback: v => `${v}%` }, grid: { color: "rgba(51,65,85,0.4)" } } }
          }
        });
        chartProbOutcome.$probMeta = probMeta;
      }
    }

    const labels = markets.slice(0, 8).map(m => `${m.away}@${m.home}`);
    const modelProbs = markets.slice(0, 8).map(m => {
      if (m.missingModelData) return null;
      const p = numOrNull(m.mlRecProb);
      return p !== null ? Number((p * 100).toFixed(1)) : null;
    });
    const mktProbs = markets.slice(0, 8).map(m => {
      const hasMlPrices = hasNum(m.effAwayMl) && hasNum(m.effHomeMl);
      const p = hasMlPrices ? numOrNull(m.mlNoVig) : null;
      return p !== null ? Number((p * 100).toFixed(1)) : null;
    });

    if (chartModelVsMarket) {
      chartModelVsMarket.data.labels = labels;
      chartModelVsMarket.data.datasets[0].data = modelProbs;
      chartModelVsMarket.data.datasets[1].data = mktProbs;
      applyChartTheme(chartModelVsMarket);
      chartModelVsMarket.update("none");
    } else {
    const ctx1 = document.getElementById("chartModelVsMarket")?.getContext?.("2d");
    if (ctx1)
    chartModelVsMarket = new Chart(ctx1, {
      type: "bar",
      data: {
        labels,
        datasets: [
          { label: "Model Prob %", data: modelProbs, backgroundColor: "rgba(56, 189, 248, 0.8)", borderRadius: 4 },
          { label: "No-Vig Market %", data: mktProbs, backgroundColor: "rgba(100, 116, 139, 0.55)", borderRadius: 4 }
        ]
      },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { labels: { color: getChartThemeColors().legend, font: { size: 11 } } } },
        scales: { x: { ticks: { color: getChartThemeColors().ticks, font: { size: 10 } }, grid: { display: false } }, y: { min: 0, max: 100, ticks: { color: getChartThemeColors().ticks, font: { size: 10 } }, grid: { color: getChartThemeColors().grid } } }
      }
    });
    }

    const sportKeys = Object.keys(SPORT_CONFIG);
    const avgAgreement = sportKeys.map(sk => { const sub = markets.filter(m => m.sport === sk); return sub.length ? Number((sub.reduce((a, b) => a + b.sim.modelPct, 0) / sub.length).toFixed(1)) : 0; });
    const sportLabels = sportKeys.map(k => SPORT_CONFIG[k].label);
    if (chartSportEdges) {
      chartSportEdges.data.labels = sportLabels;
      chartSportEdges.data.datasets[0].data = avgAgreement;
      applyChartTheme(chartSportEdges);
      chartSportEdges.update("none");
    } else {
    const ctx2 = document.getElementById("chartSportEdges")?.getContext?.("2d");
    if (ctx2)
    chartSportEdges = new Chart(ctx2, {
      type: "bar",
      data: { labels: sportLabels, datasets: [{ label: "Avg Model % Agreement", data: avgAgreement, backgroundColor: "rgba(129, 140, 248, 0.8)", borderRadius: 6 }] },
      options: {
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { labels: { color: getChartThemeColors().legend, font: { size: 11 } } } },
        scales: { x: { ticks: { color: getChartThemeColors().ticks, font: { size: 11 } }, grid: { display: false } }, y: { min: 0, max: 100, ticks: { color: getChartThemeColors().ticks, font: { size: 10 } }, grid: { color: getChartThemeColors().grid } } }
      }
    });
    }

    }
    if (typeof Chart !== "function") return;
    if (state.activeTab === "lab") {
    const bins = (ratingStore.calibration.probCal.bins || []).filter(b => b.count > 0);
    const ctx3 = document.getElementById("chartCalibration")?.getContext?.("2d");
    if (ctx3) {
      const tc = getChartThemeColors();
      if (chartCalibration) chartCalibration.destroy();
      chartCalibration = new Chart(ctx3, {
        type: "line",
        data: {
          labels: bins.map(b => b.rangeLabel),
          datasets: [
            { label: "Calibrated Pred %", data: bins.map(b => Number((b.avgCal * 100).toFixed(1))), borderColor: "#2563eb", backgroundColor: "rgba(37,99,235,0.18)", tension: 0.25 },
            { label: "Empirical Win %", data: bins.map(b => Number((b.actualWinRate * 100).toFixed(1))), borderColor: "#16a34a", backgroundColor: "rgba(22,163,74,0.18)", tension: 0.25 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { labels: { color: tc.legend, font: { size: 11 } } } },
          scales: { x: { ticks: { color: tc.ticks, font: { size: 10 } }, grid: { color: tc.grid } }, y: { min: 0, max: 100, ticks: { color: tc.ticks, font: { size: 10 } }, grid: { color: tc.grid } } }
        }
      });
    }
    }
    } catch (_) {}
  }

  return Object.freeze({ renderDataSourcesTab, renderBacktestPanel, renderResearchAuditPanel, renderLab, renderCharts });
});
