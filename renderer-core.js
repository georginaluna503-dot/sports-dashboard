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

  const _SU = (typeof globalThis !== "undefined" && globalThis.StatsUtils) || ((typeof module === "object" && module.exports && typeof require === "function") ? require("./stats-utils.js") : null);
  const isValidCompletedGame = (game, nowMs) => (_SU && typeof _SU.isValidCompletedGame === "function" ? _SU.isValidCompletedGame(game, nowMs) : Boolean(game && game.completed === true));
  const canonicalRecapKey = (game) => (_SU && typeof _SU.canonicalRecapKey === "function" ? _SU.canonicalRecapKey(game) : String(game && game.id || ""));
  function betBetterPredictionsInScope(preds, state, games) {
    if (_SU && typeof _SU.betBetterPredictionsInScope === "function") return _SU.betBetterPredictionsInScope(preds, state, games);
    return Array.isArray(preds) ? preds : [];
  }
  function computeSharpHealth(input) {
    if (_SU && typeof _SU.computeSharpHealth === "function") return _SU.computeSharpHealth(input);
    return { status: "warn", code: "WARN", freshCount: 0, eventCount: 0, transitions: 0, reasons: ["health helper unavailable"] };
  }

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
    getSportEmoji: () => "ALL",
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

  // Shared renderer value, formatting and DOM helpers
  const hasNum = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
  const numOrNull = (v) => hasNum(v) ? Number(v) : null;
  const pctText = (v, digits = 1) => hasNum(v) ? `${(Math.abs(Number(v) * 100) < (0.5 * Math.pow(10, -digits)) ? 0 : Number(v) * 100).toFixed(digits)}%` : "—";
  const mlProbView = (m) => {
    const rec = m.missingModelData ? null : numOrNull(m.mlRecProb);
    const home = m.missingModelData ? null : (numOrNull(m.mlHomeProb) ?? rec);
    const away = m.missingModelData ? null : (numOrNull(m.mlAwayProb) ?? (rec !== null ? 1 - rec : null));
    const hasMlPrices = hasNum(m.effAwayMl) && hasNum(m.effHomeMl);
    const mktHome = hasMlPrices ? numOrNull(m.effNvHome) : null;
    const mktAway = hasMlPrices ? numOrNull(m.effNvAway) : null;
    const draw = (!m.missingModelData && m.sport === "soccer" && hasNum(m.mlDrawProb)) ? Number(m.mlDrawProb) : null;
    const mktDraw = (draw !== null && hasMlPrices) ? numOrNull(m.effNvDraw) : null;
    return { rec, home, away, draw, mktHome, mktAway, mktDraw };
  };
  const spreadView = (m) => {
    const line = numOrNull(m.effHomeSpread);
    const modelHome = m.missingModelData ? null : (numOrNull(m.spModelHomeCov) ?? numOrNull(m.spHomeCov));
    const modelAway = m.missingModelData ? null : (numOrNull(m.spModelAwayCov) ?? numOrNull(m.spAwayCov));
    const marketHome = numOrNull(m.spMarketHomeCov);
    const marketAway = numOrNull(m.spMarketAwayCov);
    const finalHome = m.missingModelData ? null : numOrNull(m.spHomeCov);
    const finalAway = m.missingModelData ? null : numOrNull(m.spAwayCov);
    return { line, modelHome, modelAway, marketHome, marketAway, finalHome, finalAway };
  };
  const cmpNumDir = (a, b, dir = 1) => {
    const an = hasNum(a) ? Number(a) : null, bn = hasNum(b) ? Number(b) : null;
    if (an === null && bn === null) return 0;
    if (an === null) return 1;
    if (bn === null) return -1;
    return dir * (an - bn);
  };
  const getEl = (id) => (typeof document !== "undefined" && document.getElementById ? document.getElementById(id) : null);
  const escapeHtmlStrict = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const setText = (id, txt) => { const el = getEl(id); if (el) el.textContent = txt; };
  const setHtml = (id, html) => { const el = getEl(id); if (el) el.innerHTML = html; };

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
  const normalizeTeamAbbr = (...a) => getQE().normalizeTeamAbbr(...a);
  const canonicalTeamAbbr = (...a) => getQE().canonicalTeamAbbr(...a);
  const normalizeTeamAlias = (...a) => getQE().normalizeTeamAlias(...a);
  const canonicalTeamAlias = (...a) => getQE().canonicalTeamAlias(...a);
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
    const rec = String(p.playRec || (p.signal === "PASS" ? "SKIP" : (p.signal ? `PLAY ${p.signal}` : "—")));
    const isStrong = rec.startsWith("STRONG");
    const isOver = rec.includes("OVER");
    const isUnder = rec.includes("UNDER");
    const isLean = rec.startsWith("LEAN");
    const isPaper = rec.startsWith("PAPER");
    let cls = "bg-slate-800 text-slate-400";
    if (isOver && !isLean && !isPaper) cls = isStrong ? "bg-emerald-500/25 text-emerald-200 ring-1 ring-emerald-400/60" : "bg-emerald-500/15 text-emerald-300 ring-1 ring-emerald-500/40";
    else if (isUnder && !isLean && !isPaper) cls = isStrong ? "bg-rose-500/25 text-rose-200 ring-1 ring-rose-400/60" : "bg-rose-500/15 text-rose-300 ring-1 ring-rose-500/40";
    else if (isLean || isPaper) cls = "bg-amber-500/15 text-amber-300 ring-1 ring-amber-500/35";
    const safeProbPct = (p.chosenProb !== null && p.chosenProb !== undefined && p.chosenProb !== "" && Number.isFinite(Number(p.chosenProb))) ? (Number(p.chosenProb) * 100).toFixed(0) : null;
    const safeHitPct = (p.hitRate !== null && p.hitRate !== undefined && p.hitRate !== "" && Number.isFinite(Number(p.hitRate))) ? Number(p.hitRate).toFixed(0) : null;
    const sub = rec === "OUT / SKIP"
      ? "Player Out"
      : (rec === "SKIP"
        ? "No +EV edge"
        : `${safeProbPct !== null ? `${safeProbPct}% Prob` : "— Prob"} · ${safeHitPct !== null ? `${safeHitPct}% Hit` : "— Hit"}`);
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
      archiveCount: Array.isArray(state._archiveRecords) ? state._archiveRecords.length : ((typeof globalThis !== "undefined" && globalThis.OddsArchive && typeof globalThis.OddsArchive.getMemoryRecords === "function" && Array.isArray(globalThis.OddsArchive.getMemoryRecords())) ? globalThis.OddsArchive.getMemoryRecords().length : 0),
      minEdge,
      sharpFeed: state.sharpFeed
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

  const RISK_VIEW_LIMITS = Object.freeze({
    singleBetPct: 3,
    sameGamePct: 5,
    leaguePct: 10,
    bookPct: 15,
    drawdownCautionPct: 5,
    drawdownReducePct: 10,
    drawdownHaltPct: 20
  });

  function settlementTimeMs(row) {
    if (!row || typeof row !== "object") return null;
    for (const raw of [row.outcomeAvailableAt, row.settledAt, row.settledAtMs, row.resolvedAt, row.updatedAt, row.capturedAt, row.createdAt]) {
      if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") continue;
      let ms = typeof raw === "number" ? raw : (/^\d{10,13}$/.test(String(raw).trim()) ? Number(raw) : Date.parse(String(raw)));
      if (!Number.isFinite(ms) || ms <= 0) continue;
      if (ms < 1e12) ms *= 1000;
      return ms;
    }
    return null;
  }

  function orderLedgerForDrawdown(ledger) {
    return ledger
      .map((row, index) => ({ row, index, ts: settlementTimeMs(row) }))
      .sort((a, b) => {
        const at = a.ts === null ? Infinity : a.ts;
        const bt = b.ts === null ? Infinity : b.ts;
        return at === bt ? a.index - b.index : at - bt;
      })
      .map(x => x.row);
  }

  function getPortfolioRiskView(btOverride = null) {
    const state = getState() || {};
    const qe = getQE() || {};
    const ledger = Array.isArray(state.betLedger) ? state.betLedger : [];
    const summary = getPortfolioRiskSummary(btOverride);
    const limits = RISK_VIEW_LIMITS;
    const openRows = ledger.filter(b => b && typeof b === "object" && String(b.status || "OPEN").toUpperCase() === "OPEN");
    const stakePctOf = (b) => {
      if (typeof qe.normalizeOpenPosition === "function") {
        try {
          const normalized = qe.normalizeOpenPosition(b);
          return normalized && Number.isFinite(Number(normalized.stakeFraction)) ? Number(normalized.stakeFraction) * 100 : 0;
        } catch (_) {}
      }
      const frac = b?.stakeFraction;
      const pct = b?.portfolioKellyPct;
      const units = b?.stakeUnits;
      if (frac !== null && frac !== undefined && frac !== "" && Number.isFinite(Number(frac)) && Number(frac) > 0) return Number(frac) * 100;
      if (pct !== null && pct !== undefined && pct !== "" && Number.isFinite(Number(pct)) && Number(pct) > 0) return Number(pct);
      if (units !== null && units !== undefined && units !== "" && Number.isFinite(Number(units)) && Number(units) > 0) return Number(units);
      const hasAny = [frac, pct, units].some(v => v !== null && v !== undefined && v !== "");
      return hasAny ? 0 : 1;
    };
    const buckets = { sport: new Map(), league: new Map(), game: new Map(), book: new Map(), market: new Map() };
    const add = (dim, key, label, stake) => {
      if (!buckets[dim].has(key)) buckets[dim].set(key, { key, label, count: 0, units: 0 });
      const row = buckets[dim].get(key);
      row.count += 1;
      row.units += stake;
    };
    let openUnits = 0;
    let maxSingle = 0;
    for (const b of openRows) {
      const stake = stakePctOf(b);
      if (!(stake > 0)) continue;
      openUnits += stake;
      if (stake > maxSingle) maxSingle = stake;
      const sport = String(b.sport || "unknown").toLowerCase();
      const league = String(b.league || "Unknown").toUpperCase();
      const gameKey = String(b.gameId || b.eventId || b.matchup || b.selection || "unknown");
      const gameLabel = String(b.matchup || b.selection || gameKey);
      const book = String(b.sportsbook || "Unknown book");
      const type = String(b.type || "MARKET").toUpperCase();
      const market = String(b.market || (type === "PROP" ? "Player Prop" : "Moneyline"));
      add("sport", sport, sport, stake);
      add("league", `${sport}|${league}`, league, stake);
      add("game", gameKey, gameLabel, stake);
      add("book", book, book, stake);
      add("market", `${type}|${market}`, `${type} · ${market}`, stake);
    }
    const dimensionRows = (dim, limit = 4) => Array.from(buckets[dim].values())
      .map(x => ({
        dimension: dim,
        key: x.key,
        label: x.label,
        count: x.count,
        exposureUnits: Number(x.units.toFixed(2)),
        exposurePct: Number(x.units.toFixed(2)),
        sharePct: openUnits > 0 ? Number(((x.units / openUnits) * 100).toFixed(1)) : 0
      }))
      .sort((a, b) => b.exposureUnits - a.exposureUnits)
      .slice(0, limit);
    const bucketRows = {
      sport: dimensionRows("sport"),
      league: dimensionRows("league"),
      game: dimensionRows("game", 5),
      book: dimensionRows("book"),
      market: dimensionRows("market")
    };
    const maxOf = (rows) => rows.reduce((m, r) => Math.max(m, r.exposureUnits), 0);
    const maxGamePct = maxOf(bucketRows.game);
    const maxLeaguePct = maxOf(bucketRows.league);
    const maxBookPct = maxOf(bucketRows.book);
    const maxMarketPct = maxOf(bucketRows.market);
    let realized = 0, peak = 100, maxDd = 0, currentDd = 0, settledCount = 0;
    for (const b of orderLedgerForDrawdown(ledger)) {
      const st = String((b && b.status) || "").toUpperCase();
      if (st !== "WIN" && st !== "LOSS" && st !== "PUSH") continue;
      settledCount += 1;
      const pnlRaw = b && b.pnlUnits;
      const pnl = pnlRaw !== null && pnlRaw !== undefined && pnlRaw !== "" && Number.isFinite(Number(pnlRaw)) ? Number(pnlRaw) : 0;
      realized += pnl;
      const equity = 100 + realized;
      if (equity > peak) peak = equity;
      const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
      if (dd > maxDd) maxDd = dd;
      currentDd = dd;
    }
    let riskStatus = "NORMAL";
    let throttleMultiplier = 1;
    if (summary.halted || currentDd >= limits.drawdownHaltPct) {
      riskStatus = "HALT";
      throttleMultiplier = 0;
    } else if (currentDd >= limits.drawdownReducePct) {
      riskStatus = "REDUCE";
      throttleMultiplier = 0.5;
    } else if (currentDd >= limits.drawdownCautionPct) {
      riskStatus = "CAUTION";
      throttleMultiplier = 0.75;
    }
    const rawKelly = Number(state.settings && state.settings.kellyMult);
    const baseKellyMult = Number.isFinite(rawKelly) && rawKelly > 0 ? rawKelly : 0.25;
    const effectiveKellyMult = Number((baseKellyMult * throttleMultiplier).toFixed(4));
    const warnings = [];
    if (maxSingle > limits.singleBetPct) warnings.push(`Single-bet exposure ${maxSingle.toFixed(2)}% exceeds ${limits.singleBetPct}% advisory limit.`);
    if (maxGamePct > limits.sameGamePct) warnings.push(`Same-game exposure ${maxGamePct.toFixed(2)}% exceeds ${limits.sameGamePct}% correlation cap.`);
    if (maxLeaguePct > limits.leaguePct) warnings.push(`League exposure ${maxLeaguePct.toFixed(2)}% exceeds ${limits.leaguePct}% advisory limit.`);
    if (maxBookPct > limits.bookPct) warnings.push(`Sportsbook exposure ${maxBookPct.toFixed(2)}% exceeds ${limits.bookPct}% advisory limit.`);
    if (summary.halted) warnings.push("Gross exposure cap reached: new Kelly allocations are halted.");
    else if (throttleMultiplier < 1) warnings.push(`Drawdown ${currentDd.toFixed(2)}% throttles Kelly to ${throttleMultiplier}x.`);
    return {
      openCount: summary.openCount,
      openExposurePct: Number((Number.isFinite(Number(summary.openExposurePct)) ? Number(summary.openExposurePct) : openUnits).toFixed(2)),
      maxGrossPct: summary.maxGrossPct,
      residualPct: summary.residualPct,
      capHalted: Boolean(summary.halted),
      riskStatus,
      throttleMultiplier,
      baseKellyMult,
      effectiveKellyMult,
      drawdown: {
        currentPct: Number(currentDd.toFixed(2)),
        maxPct: Number(maxDd.toFixed(2)),
        peakEquity: Number(peak.toFixed(2)),
        currentEquity: Number((100 + realized).toFixed(2)),
        realizedUnits: Number(realized.toFixed(2)),
        settledCount
      },
      maxSingleBetPct: Number(maxSingle.toFixed(2)),
      maxGamePct: Number(maxGamePct.toFixed(2)),
      maxLeaguePct: Number(maxLeaguePct.toFixed(2)),
      maxBookPct: Number(maxBookPct.toFixed(2)),
      maxMarketPct: Number(maxMarketPct.toFixed(2)),
      topBook: bucketRows.book[0] || null,
      buckets: bucketRows,
      warnings,
      limits
    };
  }

  return Object.freeze({
    configure,
    betBetterPredictionsInScope,
    computeSharpHealth,
    getState,
    getQE,
    getEHO,
    escapeHtml,
    hasNum,
    getEl,
    escapeHtmlStrict,
    numOrNull,
    pctText,
    mlProbView,
    spreadView,
    cmpNumDir,
    setText,
    setHtml,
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
    normalizeTeamAbbr,
    canonicalTeamAbbr,
    normalizeTeamAlias,
    canonicalTeamAlias,
    parseRecordWinPct,
    buildScoreLookupIndex,
    isGameConcluded,
    isValidCompletedGame,
    canonicalRecapKey,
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
    getPortfolioRiskView,
    safeHref
  });
});
