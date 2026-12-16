/* ═══════════════════════════════════════════════════════════════════════
 * renderer-core.js — Shared Host Bindings & Helpers for Renderer Domains
 *
 * Developer Notes:
 * - Owns the mutable host configuration (`configure(host)`) and dynamic
 *   proxies into QuantEngine / EspnHistoricalOdds.
 * - Domain renderer modules import these helpers from window.RendererCore
 *   (or require("./renderer-core.js") in Node). app-renderers.js composes
 *   their public API.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.RendererCore = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function safeHref(raw) {
    try {
      const u = new URL(String(raw || ""), (typeof location !== "undefined" && location.href) ? location.href : "https://localhost/");
      return (u.protocol === "http:" || u.protocol === "https:") ? u.href : null;
    } catch (_) { return null; }
  }

  let _host = {
    getState: () => ({}),
    getQE: () => (typeof globalThis !== "undefined" && globalThis.QuantEngine) ? globalThis.QuantEngine : {},
    getEHO: () => (typeof globalThis !== "undefined" && globalThis.EspnHistoricalOdds) ? globalThis.EspnHistoricalOdds : {},
    getSportConfig: () => ({}),
    getAllEspnLeagues: () => [],
    escapeHtml: (s) => String(s ?? ""),
    fmtGameDateTime: () => "",
    fmtOdds: (o) => String(o ?? "—"),
    fmtSpread: (s) => String(s ?? "—"),
    getGameTimeMs: () => 0,
    getSportEmoji: () => "🏆",
    logTerminal: () => {},
    openOddsModalForGameId: () => {},
    parseSafeDate: (d) => new Date(d),
    cmpNullableNum: (a, b, dir = 1) => 0,
    cmpNullableOdds: (a, b, dir = 1) => 0
  };

  function configure(host) {
    _host = Object.assign({}, _host, host || {});
  }

  const getState = () => _host.getState();
  const getQE = () => _host.getQE();
  const getEHO = () => _host.getEHO();
  const escapeHtml = (...a) => _host.escapeHtml(...a);
  const fmtGameDateTime = (...a) => _host.fmtGameDateTime(...a);
  const fmtOdds = (...a) => _host.fmtOdds(...a);
  const fmtSpread = (...a) => _host.fmtSpread(...a);
  const getGameTimeMs = (...a) => _host.getGameTimeMs(...a);
  const getSportEmoji = (...a) => _host.getSportEmoji(...a);
  const logTerminal = (...a) => _host.logTerminal(...a);
  const openOddsModalForGameId = (...a) => _host.openOddsModalForGameId(...a);
  const parseSafeDate = (...a) => _host.parseSafeDate(...a);
  const cmpNullableNum = (...a) => _host.cmpNullableNum(...a);
  const cmpNullableOdds = (...a) => _host.cmpNullableOdds(...a);
  const getAllEspnLeagues = (...a) => _host.getAllEspnLeagues(...a);
  const getSportConfig = (...a) => _host.getSportConfig(...a);

  // Dynamic proxies into QuantEngine & EspnHistoricalOdds
  const clamp = (...a) => getQE().clamp(...a);
  const clampProb = (...a) => getQE().clampProb(...a);
  const impliedProb = (...a) => getQE().impliedProb(...a);
  const probToAmerican = (...a) => getQE().probToAmerican(...a);
  const noVigTwoWay = (...a) => getQE().noVigTwoWay(...a);
  const blendLogitProbability = (...a) => getQE().blendLogitProbability(...a);
  const spreadCoverProb = (...a) => getQE().spreadCoverProb(...a);
  const calibrateProbability = (...a) => getQE().calibrateProbability(...a);
  const getEmpiricalWeights = (...a) => getQE().getEmpiricalWeights(...a);
  const getEmpiricalBinConfidence = (...a) => getQE().getEmpiricalBinConfidence(...a);
  const getEloState = (...a) => getQE().getEloState(...a);
  const getTeamFeature = (...a) => getQE().getTeamFeature(...a);
  const normalizeTeamKey = (...a) => getQE().normalizeTeamKey(...a);
  const canonicalTeamKey = (...a) => getQE().canonicalTeamKey(...a);
  const teamsMatchFuzzy = (...a) => getQE().teamsMatchFuzzy(...a);
  const parseRecordWinPct = (...a) => getQE().parseRecordWinPct(...a);
  const buildScoreLookupIndex = (...a) => getQE().buildScoreLookupIndex(...a);
  const isGameConcluded = (...a) => getQE().isGameConcluded(...a);
  const isPropGameConcluded = (...a) => getQE().isPropGameConcluded(...a);
  const resolveGameTimeForProp = (...a) => getQE().resolveGameTimeForProp(...a);
  const resolveGameTimestampForProp = (...a) => getQE().resolveGameTimestampForProp ? getQE().resolveGameTimestampForProp(...a) : 0;
  const infoBtnGame = (gameId) => `<button type="button" data-info-game-id="${escapeHtml(gameId || "")}" class="btn-game-info inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-sky-500/40 bg-sky-500/15 text-[10px] font-bold text-sky-300 hover:bg-sky-500/30 transition" title="View game model &amp; sportsbook odds" aria-label="Game info">i</button>`;
  const infoBtnProp = (propId) => `<button type="button" data-info-prop-id="${escapeHtml(propId || "")}" class="btn-prop-info inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-indigo-500/40 bg-indigo-500/15 text-[10px] font-bold text-indigo-300 hover:bg-indigo-500/30 transition" title="View prop model breakdown" aria-label="Prop info">i</button>`;
  const evaluateAllMatchups = (...a) => getQE().evaluateAllMatchups(...a);
  const evaluateGolfTournament = (...a) => getQE().evaluateGolfTournament(...a);
  const runEspnWalkForwardBacktest = (...a) => getEHO().runEspnWalkForwardBacktest(...a);

  function formatPlayRecBadge(p) {
    const rec = String(p.playRec || (p.signal === "PASS" ? "SKIP" : `PLAY ${p.signal}`));
    const isStrong = rec.startsWith("STRONG");
    const isOver = rec.includes("OVER");
    const isUnder = rec.includes("UNDER");
    const isLean = rec.startsWith("LEAN");
    let cls = "bg-slate-800 text-slate-400";
    if (isOver && !isLean) cls = isStrong ? "bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/60" : "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40";
    else if (isUnder && !isLean) cls = isStrong ? "bg-rose-500/25 text-rose-200 ring-1 ring-rose-400/60" : "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/40";
    else if (isLean) cls = "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/35";
    const safeProbPct = Number.isFinite(Number(p.chosenProb)) ? (Number(p.chosenProb) * 100).toFixed(0) : "50";
    const safeHitPct = Number.isFinite(Number(p.hitRate)) ? Number(p.hitRate).toFixed(0) : "50";
    const sub = rec === "OUT / SKIP"
      ? "Player Out"
      : (rec === "SKIP"
        ? "No +EV edge"
        : `${safeProbPct}% Prob · ${safeHitPct}% Hit`);
    return `<div class="inline-flex flex-col items-center gap-0.5"><span class="inline-flex items-center rounded-full px-2.5 py-0.5 text-[10px] font-bold ${cls}">${escapeHtml(rec)}</span><span class="text-[10px] text-slate-400 tabular-nums">${sub}</span></div>`;
  }

  function getChartThemeColors() {
    const isLight = typeof document !== "undefined" && document.body?.classList?.contains("light-theme");
    return isLight
      ? { legend: "#000000", ticks: "#111827", grid: "rgba(0,0,0,0.10)" }
      : { legend: "#cbd5e1", ticks: "#94a3b8", grid: "rgba(51,65,85,0.4)" };
  }
  function applyChartTheme(ch) {
    if (!ch || !ch.options) return;
    const tc = getChartThemeColors();
    if (ch.options.plugins?.legend?.labels) ch.options.plugins.legend.labels.color = tc.legend;
    for (const ax of Object.values(ch.options.scales || {})) {
      if (ax?.ticks) ax.ticks.color = tc.ticks;
      if (ax?.grid && ax.grid.display !== false) ax.grid.color = tc.grid;
    }
  }

  function getCurrentBacktestSignature() {
    const state = getState() || {};
    const qe = getQE() || {};
    if (typeof qe.backtestDatasetSignature !== "function") return null;
    const minEdgeEl = typeof document !== "undefined" ? document.getElementById("selectBacktestMinEdge") : null;
    const minEdge = Number(minEdgeEl?.value || 2);
    return qe.backtestDatasetSignature(state.scores || [], {
      pregameSnapshots: state.pregameSnapshots,
      bbWeight: state.settings?.bbWeight,
      kellyMult: state.settings?.kellyMult,
      minEdge
    });
  }

  function getPortfolioRiskSummary(btOverride = null) {
    const state = getState() || {};
    const qe = getQE() || {};
    const ledger = Array.isArray(state.betLedger) ? state.betLedger : [];
    let openPositions = [];
    try {
      openPositions = typeof qe.openPositionsFromLedger === "function"
        ? qe.openPositionsFromLedger(ledger)
        : [];
    } catch (_) { openPositions = []; }
    const policy = typeof qe.getPortfolioRiskPolicy === "function" ? qe.getPortfolioRiskPolicy() : null;
    const capRaw = Number(policy?.maxGrossExposure);
    const maxGrossExposure = Number.isFinite(capRaw) && capRaw > 0 ? capRaw : 0.25;
    const haltRaw = Number(policy?.haltResidualThreshold);
    const haltResidualThreshold = Number.isFinite(haltRaw) && haltRaw >= 0 ? haltRaw : 0.001;
    const openExposure = openPositions.reduce((sum, p) => sum + (Number(p?.stakeFraction) || 0), 0);
    const residualExposure = Math.max(0, maxGrossExposure - openExposure);
    const openExposurePct = openExposure * 100;
    const maxGrossPct = maxGrossExposure * 100;
    const residualPct = residualExposure * 100;
    const halted = residualExposure <= haltResidualThreshold;
    const bt = btOverride || state.backtestResults || {};
    const dsrRaw = bt.dsrMetrics && bt.dsrMetrics.dsr;
    const dsr = dsrRaw !== null && dsrRaw !== undefined && Number.isFinite(Number(dsrRaw)) ? Number(dsrRaw) : null;
    const slipRaw = bt.executionModel && bt.executionModel.slippageHaircutPct;
    const slippagePct = slipRaw !== null && slipRaw !== undefined && Number.isFinite(Number(slipRaw)) ? Number(slipRaw) : null;
    const currentSignature = bt.datasetSource === "state.scores" ? getCurrentBacktestSignature() : null;
    const stale = Boolean(bt.datasetSignature && currentSignature && bt.datasetSignature !== currentSignature);
    return { openCount: openPositions.length, openExposurePct, maxGrossPct, residualPct, halted, dsr, slippagePct, stale };
  }

  function formatPortfolioRiskSummary(r = {}) {
    const openExposurePct = Number.isFinite(Number(r.openExposurePct)) ? Number(r.openExposurePct) : 0;
    const residualPct = Number.isFinite(Number(r.residualPct)) ? Number(r.residualPct) : 0;
    const openCount = Number(r.openCount) || 0;
    const halted = Boolean(r.halted);
    const staleTxt = r.stale ? " · STALE" : "";
    const dsrRaw = r.dsr;
    const dsr = dsrRaw !== null && dsrRaw !== undefined && Number.isFinite(Number(dsrRaw)) ? Number(dsrRaw) : null;
    const slipRaw = r.slippagePct;
    const slip = slipRaw !== null && slipRaw !== undefined && Number.isFinite(Number(slipRaw)) ? Number(slipRaw) : null;
    return {
      openText: `${openExposurePct.toFixed(2)}%${openCount ? ` · ${openCount} open` : ""}${halted ? " · HALTED" : ""}`,
      residualText: `${residualPct.toFixed(2)}%${halted ? " · HALTED" : ""}`,
      dsrText: dsr !== null ? `${(dsr * 100).toFixed(1)}%${staleTxt}` : "—",
      slippageText: slip !== null ? `${(slip * 100).toFixed(2)}%${staleTxt}` : "—",
      staleText: staleTxt
    };
  }

  return Object.freeze({
    configure,
    getState,
    getQE,
    getEHO,
    escapeHtml,
    fmtGameDateTime,
    fmtOdds,
    fmtSpread,
    getGameTimeMs,
    getSportEmoji,
    logTerminal,
    openOddsModalForGameId,
    parseSafeDate,
    cmpNullableNum,
    cmpNullableOdds,
    getAllEspnLeagues,
    getSportConfig,
    clamp,
    clampProb,
    impliedProb,
    probToAmerican,
    noVigTwoWay,
    blendLogitProbability,
    spreadCoverProb,
    calibrateProbability,
    getEmpiricalWeights,
    getEmpiricalBinConfidence,
    getEloState,
    getTeamFeature,
    normalizeTeamKey,
    canonicalTeamKey,
    teamsMatchFuzzy,
    parseRecordWinPct,
    buildScoreLookupIndex,
    isGameConcluded,
    isPropGameConcluded,
    resolveGameTimeForProp,
    resolveGameTimestampForProp,
    infoBtnGame,
    infoBtnProp,
    evaluateAllMatchups,
    evaluateGolfTournament,
    runEspnWalkForwardBacktest,
    formatPlayRecBadge,
    getChartThemeColors,
    applyChartTheme,
    getCurrentBacktestSignature,
    getPortfolioRiskSummary,
    formatPortfolioRiskSummary,
    safeHref
  });
});
