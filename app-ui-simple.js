/* app-ui-simple.js — Simple View, Plain-Language Status & Help Panel
 *
 * Standalone UI module loaded after app-ui.js. Adds the retail-friendly
 * Simple/Pro view toggle, core pick cards, plain status line and help dialog
 * without adding lines to the slim app-ui composition root.
 */
(function(root) {
  "use strict";

  let _initialized = false;
  const VIEW_KEY = "sa_view_mode";
  const VALID_MODES = ["simple", "analyst", "quant"];
  const ADVANCED_TABS = new Set(["betbetter", "futures", "lab", "intel", "sources", "golf"]);
  const STYLE_ID = "simpleViewStyles";
  const STYLE_TEXT = [
    "body.simple-view [data-simple-hide=\"true\"],",
    "body.simple-view [data-advanced=\"true\"],",
    "body.simple-view .nav-tab[data-advanced-tab=\"true\"],",
    "body.simple-view #mobileBottomNav [data-advanced-tab=\"true\"] { display: none !important; }",
    "body.simple-view #dataTerminalPanel, body.simple-view #tab-golf { display: none !important; }",
    "body.simple-view #mobileBottomNav { grid-template-columns: repeat(4, minmax(0, 1fr)); }"
  ].join(" ");

  const _rc = () => (typeof globalThis !== "undefined" && globalThis.RendererCore) || (typeof require === "function" ? require("./renderer-core.js") : null);
  const esc = (v) => _rc().escapeHtmlStrict(v);
  const num = (v) => _rc().numOrNull(v);
  const pct = (v, d = 1) => _rc().pctText(v, d);
  const signedPct = (v) => { const n = num(v); if (n === null) return "—"; const x = Math.abs(n) < 0.05 ? 0 : n; return `${x >= 0 ? "+" : ""}${x.toFixed(1)}%`; };
  const fmtOdds = (v) => {
    const n = num(v);
    if (n === null || n === 0) return "—";
    if (n === -100 || n === 100) return "+100";
    return n > 0 ? `+${n}` : String(n);
  };
  const getState = () => {
    try { return (typeof window !== "undefined" && window.__QUANT_STATE__) || {}; } catch (_) { return {}; }
  };
  const el = (id) => _rc().getEl(id);

  function setText(id, text) {
    const node = el(id);
    if (node) node.textContent = text;
  }

  function quoteFreshness(row) {
    // Clock-skew tolerance: quotes within 5 minutes ahead are treated as fresh.
    const SKEW_MIN = 5;
    const norm = (m) => (m < 0 && m >= -SKEW_MIN ? 0 : m);
    const mins = num(row && row.quoteAgeMin);
    if (mins !== null) { const v = norm(mins); return { known: true, mins: v, text: v < 0 ? "future" : `${v < 1 ? "<1" : Math.round(v)} min` }; }
    const rawAt = row ? (row.sourceQuoteAt !== undefined && row.sourceQuoteAt !== null ? row.sourceQuoteAt : row.quoteUpdatedAt) : null;
    const at = num(rawAt);
    if (at === null || at <= 0) return { known: false, mins: null, text: "n/a" };
    const ms = at < 1e12 ? at * 1000 : at;
    const ageMin = norm((Date.now() - ms) / 60000);
    return { known: true, mins: ageMin, text: ageMin < 0 ? "future" : `${ageMin < 1 ? "<1" : Math.round(ageMin)} min` };
  }

  function quoteAge(row) {
    return quoteFreshness(row).text;
  }

  function unitSize(row, field) {
    const k = num(row && row[field]);
    return k !== null && k > 0 ? `${k.toFixed(2)}u` : "—";
  }

  function quoteWarning(row) {
    const q = quoteFreshness(row);
    if (!q.known) return { text: "NO QUOTE AGE", tone: "warn", blocked: true };
    if (q.mins < -5) return { text: "FUTURE QUOTE", tone: "warn", blocked: true };
    if (q.mins > 2) return { text: "STALE QUOTE", tone: "warn", blocked: true };
    return null;
  }

  function reportSnapshot() {
    try {
      return typeof window !== "undefined" && window.AppUiResearch && typeof window.AppUiResearch.getReport === "function" ? window.AppUiResearch.getReport() : null;
    } catch (_) { return null; }
  }

  function ledgerClvSummary(state) {
    const rows = Array.isArray(state.betLedger) ? state.betLedger : [];
    const values = [];
    for (const b of rows) {
      const status = String(b && b.status || "OPEN").toUpperCase();
      if (status !== "WIN" && status !== "LOSS" && status !== "PUSH") continue;
      const v = num(b && b.clvPct);
      if (v !== null) values.push(v);
    }
    if (!values.length) return { n: 0, avg: null, series: [] };
    let sum = 0;
    let count = 0;
    const series = [];
    for (const v of values) {
      sum += v;
      count += 1;
      series.push(sum / count);
    }
    return { n: values.length, avg: sum / values.length, series };
  }

  function clvSparkline(series) {
    if (!Array.isArray(series) || series.length < 2) return "";
    const w = 96, h = 24, pad = 2;
    const low = Math.min(0, ...series), high = Math.max(0, ...series);
    const span = high - low || 1;
    const x = (i) => pad + (i / (series.length - 1)) * (w - 2 * pad);
    const y = (v) => h - pad - ((v - low) / span) * (h - 2 * pad);
    const points = series.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const zero = y(0).toFixed(1);
    const tone = series[series.length - 1] >= 0 ? "#34d399" : "#fbbf24";
    return `<svg viewBox="0 0 ${w} ${h}" class="h-5 w-24 shrink-0 overflow-visible" role="img" aria-label="Running paper-trading CLV chart"><line x1="${pad}" y1="${zero}" x2="${w - pad}" y2="${zero}" stroke="#475569" stroke-width="1" stroke-dasharray="2 2"/><polyline fill="none" stroke="${tone}" stroke-width="1.5" points="${points}"/></svg>`;
  }

  function evidenceTracker(state) {
    const clv = ledgerClvSummary(state);
    const clvText = clv.n ? `${clv.avg >= 0 ? "+" : ""}${clv.avg.toFixed(2)}% avg CLV · n=${clv.n}` : "No logged CLV yet";
    const paper = `<div class="mt-1.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-700/40 pt-1.5 text-[10px] text-slate-400 sm:mt-2" data-simple-paper="true"><span>Paper CLV</span><span class="inline-flex items-center gap-2 tabular-nums"><span>${esc(clvText)}</span>${clvSparkline(clv.series)}</span></div>`;
    const report = reportSnapshot();
    if (!report) {
      return `<section class="mt-2 rounded-xl border border-amber-500/25 bg-amber-500/5 p-2 sm:p-2.5" data-simple-evidence="loading">
        <div class="flex flex-wrap items-center justify-between gap-1 text-[11px]"><strong class="text-amber-300">EVIDENCE: NO PROVEN EDGE</strong><span class="text-slate-400">Calibration report loading…</span></div>
        ${paper}
      </section>`;
    }
    const ev = report.evidence || {};
    const paired = num(ev.pairedGames) ?? num(report.dataset && report.dataset.pairedGames) ?? 0;
    const min = num(ev.minGames) ?? 500;
    const remaining = Math.max(0, min - paired);
    const progress = min > 0 ? Math.max(0, Math.min(100, Math.round((paired / min) * 100))) : 0;
    const proven = ev.proven === true && ev.status === "PROVEN EDGE";
    const evLabel = proven ? "PROVEN EDGE" : "NO PROVEN EDGE";
    const reasons = Array.isArray(ev.reasons) && ev.reasons.length ? ev.reasons.join("; ") : "";
    const rel = report.leagueReliability || {};
    const relMin = num(rel.minGames) ?? 30;
    const leagues = (Array.isArray(rel.leagues) ? rel.leagues : []).slice().sort((a, b) => (num(b && b.n) ?? 0) - (num(a && a.n) ?? 0));
    const leagueRows = leagues.map((lg) => {
      const n = num(lg.n) ?? 0;
      const target = num(lg.minGames) ?? relMin;
      const bar = target > 0 ? Math.max(0, Math.min(100, Math.round((n / target) * 100))) : 0;
      const ok = lg.reliable === true || n >= target;
      return `<div class="min-w-0" data-simple-league="${esc(lg.league)}"><div class="flex items-center justify-between gap-1 text-[10px]"><span class="truncate font-semibold text-slate-300">${esc(lg.league)}</span><span class="${ok ? "text-emerald-300" : "text-amber-300"}">${n}/${target} ${ok ? "ADEQUATE" : "THIN"}</span></div><div class="mt-0.5 h-1 overflow-hidden rounded-full bg-slate-800"><div class="h-full rounded-full ${ok ? "bg-emerald-400" : "bg-amber-400"}" style="width:${bar}%"></div></div></div>`;
    }).join("");
    const leagueBlock = leagueRows ? `<div class="mt-1.5 sm:mt-2" data-simple-league-gates="true"><div class="hidden text-[10px] font-semibold uppercase tracking-wider text-slate-500 sm:block">League sample gates</div><div class="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 sm:gap-y-1.5">${leagueRows}</div></div>` : "";
    const countText = `<span class="sm:hidden">${paired}/${min}${remaining > 0 ? ` · ${remaining} left` : " · sample met"}</span><span class="hidden sm:inline">${paired}/${min} paired games${remaining > 0 ? ` · ${remaining} more needed` : " · sample floor met"}</span>`;
    return `<section class="mt-2 rounded-xl border ${proven ? "border-emerald-500/30 bg-emerald-500/10" : "border-amber-500/25 bg-amber-500/5"} p-2 sm:p-2.5" data-simple-evidence="${esc(evLabel)}">
      <div class="flex flex-wrap items-center justify-between gap-1 text-[11px]"><strong class="${proven ? "text-emerald-300" : "text-amber-300"}"><span class="hidden sm:inline">EVIDENCE: </span>${esc(evLabel)}</strong><span class="text-slate-300 tabular-nums" data-simple-gate-count="true">${countText}</span></div>
      <div class="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-800 sm:mt-1.5" role="progressbar" aria-label="Paired game sample progress" aria-valuemin="0" aria-valuemax="${min}" aria-valuenow="${paired}"><div class="h-full rounded-full ${proven ? "bg-emerald-400" : "bg-amber-400"}" style="width:${progress}%"></div></div>
      ${reasons ? `<div class="mt-1 hidden text-[10px] leading-snug text-slate-400 sm:block">${esc(reasons)}</div>` : ""}
      ${leagueBlock}
      ${paper}
    </section>`;
  }

  function badge(text, tone) {
    const cls = tone === "ok"
      ? "bg-emerald-500/15 text-emerald-300 ring-emerald-500/30"
      : tone === "bad"
        ? "bg-rose-500/15 text-rose-300 ring-rose-500/30"
        : "bg-amber-500/15 text-amber-300 ring-amber-500/30";
    return `<span class="inline-flex rounded px-1.5 py-0.5 text-[10px] font-bold ring-1 ${cls}">${esc(text)}</span>`;
  }

  function marketWarning(m) {
    if (m.missingModelData) return { text: "MISSING DATA", tone: "bad", blocked: true };
    if (m.weakEv) return { text: m.evQualityLabel || "WEAK LINE", tone: "warn", blocked: true };
    const quote = quoteWarning(m);
    if (quote) return quote;
    const mlEdge = num(m.mlEdgePct);
    if (m.mlSignal === "PASS" || mlEdge === null || mlEdge <= 0) return { text: "NO EDGE", tone: "warn", blocked: true };
    return { text: "OK", tone: "ok", blocked: false };
  }

  function propWarning(p) {
    if (p.isOut) return { text: "OUT", tone: "bad", blocked: true };
    if (p.missingModelData) return { text: "MISSING MODEL", tone: "bad", blocked: true };
    const singleBook = p.weakSingleBook === true || p.primaryBlockReason === "SINGLE_BOOK_LEAN" || /single book/i.test(String(p.propStatusBadge || p.evQualityLabel || ""));
    if (singleBook && p.hasSharpAnchor !== true) return { text: "LEAN (single book)", tone: "warn", blocked: true };
    if (p.weakEv) return { text: p.evQualityLabel || "WEAK LINE", tone: "warn", blocked: true };
    const quote = quoteWarning(p);
    if (quote) return quote;
    if (p.signal === "PASS") return { text: "NO EDGE", tone: "warn", blocked: true };
    return { text: "OK", tone: "ok", blocked: false };
  }

  function last10Strip(p) {
    const all = Array.isArray(p.recentVals) ? p.recentVals.map(Number).filter(Number.isFinite) : [];
    const last10 = all.slice(-10);
    const lineNum = num(p.line);
    if (!last10.length || lineNum === null) return "";
    const overHits = last10.filter(v => v > lineNum).length;
    const bars = last10.map(v => {
      const cls = v > lineNum ? "bg-emerald-400" : (v < lineNum ? "bg-slate-600" : "bg-slate-400");
      return `<span class="inline-block w-1.5 rounded-sm ${cls}" style="height:10px" title="${esc(String(v))}"></span>`;
    }).join("");
    let split = p.homeAwaySplit && typeof p.homeAwaySplit === "object" ? p.homeAwaySplit : null;
    if (!split && Array.isArray(p.recentHomeAway) && p.recentHomeAway.length) {
      const offset = all.length - last10.length;
      const home = { over: 0, n: 0 }, away = { over: 0, n: 0 };
      for (let i = 0; i < last10.length; i++) {
        const side = p.recentHomeAway[all.length - last10.length + i];
        const v = all[offset + i];
        if (side === "home") { home.n++; if (v > lineNum) home.over++; }
        else if (side === "away") { away.n++; if (v > lineNum) away.over++; }
      }
      if (home.n || away.n) split = { home, away };
    }
    const splitTxt = split && ((split.home && split.home.n) || (split.away && split.away.n))
      ? `${split.home && split.home.n ? `H ${split.home.over}/${split.home.n}` : ""}${split.home && split.home.n && split.away && split.away.n ? " · " : ""}${split.away && split.away.n ? `A ${split.away.over}/${split.away.n}` : ""}`
      : "";
    return `<div class="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-400" data-simple-last10="1"><span class="flex items-end gap-0.5" title="Last ${last10.length} games vs line">${bars}</span><span class="rounded bg-slate-800 px-1 py-0.5 font-bold text-slate-200 tabular-nums">${overHits}/${last10.length}</span>${splitTxt ? `<span class="rounded bg-slate-800 px-1 py-0.5 tabular-nums" title="Home and away over-line split">${esc(splitTxt)}</span>` : ""}</div>`;
  }

  function filterMarkets(state) {
    const rows = Array.isArray(state._lastEvaluatedMarkets) ? state._lastEvaluatedMarkets.slice() : [];
    const sportCat = state.sportCat || "all";
    const league = String(state.leagueFilter || "ALL").toUpperCase();
    const minEdge = num(state.settings && state.settings.minEdge) ?? -100;
    return rows.filter((m) => {
      if (!m || typeof m !== "object") return false;
      if (sportCat !== "all" && m.sport !== sportCat) return false;
      if (league !== "ALL" && String(m.league || "").toUpperCase() !== league) return false;
      const edge = num(m.mlEdgePct);
      if (edge !== null && edge < minEdge && !m.missingModelData) return false;
      return true;
    }).sort((a, b) => (num(b.mlEdgePct) ?? -999) - (num(a.mlEdgePct) ?? -999)).slice(0, 24);
  }

  function filterProps(state) {
    const rows = Array.isArray(state._lastFilteredProps) ? state._lastFilteredProps.slice() : [];
    return rows.sort((a, b) => (num(b.evPct) ?? -999) - (num(a.evPct) ?? -999)).slice(0, 24);
  }

  function buildSimpleRows(state) {
    const tab = state.activeTab || "markets";
    if (tab === "props") return { kind: "props", rows: filterProps(state) };
    if (tab === "markets") return { kind: "markets", rows: filterMarkets(state) };
    return { kind: "other", rows: [] };
  }

  function field(label, value) {
    return `<div class="min-w-0"><div class="text-[9px] font-semibold uppercase tracking-wider text-slate-500">${esc(label)}</div><div class="truncate text-[11px] font-semibold text-slate-100 tabular-nums">${esc(value)}</div></div>`;
  }

  function actionButtons(detailAttr, logAttr, id, blocked, reason) {
    const logTitle = blocked ? ` title="${esc(reason || "Blocked by the risk gate")}"` : "";
    return `<div class="col-span-full flex flex-wrap gap-1.5 pt-1"><button type="button" ${detailAttr}="${esc(id)}" class="rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700">Details</button><button type="button" ${logAttr}="${esc(id)}"${logTitle}${blocked ? " disabled" : ""} class="rounded-lg border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-40">+ Log</button></div>`;
  }

  function marketCards(rows) {
    if (!rows.length) return `<div class="rounded-xl border border-dashed border-slate-700 px-4 py-8 text-center text-xs text-slate-400">No matchups match this view yet. Pick another sport or press Refresh ESPN.</div>`;
    return rows.map((m) => {
      const warn = marketWarning(m);
      const homeProb = num(m.mlHomeProb);
      const awayProb = num(m.mlAwayProb);
      const recProb = num(m.mlRecProb);
      const homePick = (homeProb ?? 0) >= (awayProb ?? 0);
      const pick = m.mlRecTeam || (m.missingModelData ? "No model data" : (homePick ? (m.homeFull || m.home) : (m.awayFull || m.away)));
      const prob = recProb ?? (homePick ? homeProb : awayProb) ?? Math.max(homeProb ?? 0, awayProb ?? 0);
      const odds = num(m.mlRecOdds) ?? (homePick ? m.effHomeMl : m.effAwayMl);
      const edge = num(m.mlEdgePct);
      const game = `${m.away || m.awayFull || "?"} @ ${m.home || m.homeFull || "?"}`;
      const mlSide = String(m.mlRecSide || "").toUpperCase();
      const book = (mlSide === "AWAY" ? m.awayMlBook : (mlSide === "HOME" ? m.homeMlBook : null)) || m.bookName || m.consensusMeta?.sourceBook || "ESPN BET";
      const logBlocked = warn.blocked || m.sizingEligible !== true || m.mlSignal === "PASS" || num(m.mlKelly) === null || num(m.mlKelly) <= 0;
      const logReason = warn.blocked ? warn.text : (m.sizingEligible !== true ? "Quote ineligible for sizing" : "No positive stake");
      return `<article class="rounded-xl border border-[#2F3139] bg-slate-950/60 p-3" data-simple-card="market" data-game-id="${esc(m.id)}">
        <div class="flex items-start justify-between gap-2"><div class="min-w-0"><div class="truncate text-xs font-bold text-white">${esc(game)}</div><div class="text-[10px] text-slate-400">${esc(m.league || "")} · ${esc(m.sport || "")}${m.gameDateTime ? ` · ${esc(m.gameDateTime)}` : ""}</div></div>${badge(warn.text, warn.tone)}</div>
        <div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">${field("Pick", pick)}${field("Line", "Moneyline")}${field("Odds", fmtOdds(odds))}${field("Book", book)}${field("Model prob", pct(prob))}${field("Edge", signedPct(edge))}${field("Quote age", quoteAge(m))}${field("Unit size", unitSize(m, "mlKelly"))}</div>
        ${actionButtons("data-simple-detail-game", "data-simple-log-market", m.id, logBlocked, logReason)}
      </article>`;
    }).join("");
  }

  function propCards(rows) {
    if (!rows.length) return `<div class="rounded-xl border border-dashed border-slate-700 px-4 py-8 text-center text-xs text-slate-400">No player props match this view yet. Press Refresh ESPN or import PrizePicks JSON.</div>`;
    return rows.map((p) => {
      const warn = propWarning(p);
      const side = p.sideLean || "OVER";
      const line = (p.lineDisplay !== null && p.lineDisplay !== undefined && p.lineDisplay !== "") ? p.lineDisplay : p.line;
      const odds = side === "UNDER" ? p.underOdds : p.overOdds;
      const value = (v) => (v === null || v === undefined ? "—" : v);
      return `<article class="rounded-xl border border-[#2F3139] bg-slate-950/60 p-3" data-simple-card="prop" data-prop-id="${esc(p.id)}">
        <div class="flex items-start justify-between gap-2"><div class="min-w-0"><div class="truncate text-xs font-bold text-white">${esc(p.player || "Player")} · ${esc(p.market || "Prop")}</div><div class="text-[10px] text-slate-400">${esc(p.matchup || "")}${p.league ? ` · ${esc(p.league)}` : ""}</div></div>${badge(warn.text, warn.tone)}</div>
        <div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">${field("Pick", side)}${field("Line", value(line))}${field("Odds", fmtOdds(odds))}${field("Book", p.sportsbook || "ESPN BET")}${field("Model prob", pct(p.chosenProb))}${field("Edge", signedPct(p.evPct))}${field("Quote age", quoteAge(p))}${field("Unit size", unitSize(p, "propKelly"))}</div>
        <div class="mt-1.5 text-[10px] tabular-nums text-slate-300" data-prop-prob-breakdown="1">${(p.isOneSided === true || (p.underOdds == null && p.noOdds == null) || p.blockedReason === 'One-sided milestone' || p.blockedReason === 'No two-sided price') ? "— / — (one-sided)" : `Mkt Fair O ${pct(p.marketFairOver ?? (Number.isFinite(p.marketFairUnder) ? 1 - p.marketFairUnder : (String(p.sideLean || "").toUpperCase() === "UNDER" && Number.isFinite(p.marketFairProb) ? 1 - p.marketFairProb : p.marketFairProb)))}${(Number.isFinite(p.marketFairUnder) || Number.isFinite(p.marketFairOver)) ? ` / U ${pct(Number.isFinite(p.marketFairUnder) ? p.marketFairUnder : 1 - Number(p.marketFairOver))}` : ""} · Model ${pct(p.modelRawProb)} · Blended ${pct(p.chosenProb)}`}</div>
        ${last10Strip(p)}
        ${actionButtons("data-simple-detail-prop", "data-simple-log-prop", p.id, warn.blocked || num(p.propKelly) === null || num(p.propKelly) <= 0, warn.blocked ? warn.text : "No positive stake")}
      </article>`;
    }).join("");
  }

  function renderStatus() {
    const state = getState();
    const sync = state.providerSync && typeof state.providerSync === "object" ? state.providerSync : {};
    const names = { espnSite: "ESPN scores", espnCore: "ESPN odds", espnStats: "ESPN stats", betbetter: "BetBetter", sbrWorker: "SBR odds", sharpFeed: "Sharp feed", sharpWorker: "Cloudflare Sharp Worker", pinnacle: "Pinnacle Sharp Feed", sportsdataverse: "Sportsdataverse" };
    const issues = Object.entries(sync)
      .filter(([, v]) => v && /^(warn|error|fail|failed|offline|degraded|degrad|attention|needs\s*attention)$/i.test(String(v.status || "").toLowerCase().replace(/\s+/g, " ")))
      .map(([k]) => names[k] || k);
    // Reflect partial ESPN feeds (e.g. 23/26) as degraded even when status is ok.
    for (const [k, v] of Object.entries(sync)) {
      if (!v || !/^espn/i.test(k)) continue;
      const detail = String(v.detail || "");
      const m = detail.match(/(\d+)\s*\/\s*(\d+)/);
      if (m && Number(m[1]) < Number(m[2]) && !issues.includes(names[k] || k)) issues.push(`${names[k] || k} ${m[1]}/${m[2]}`);
    }
    const sharpH = state.syncHealth && state.syncHealth.sharp;
    if (sharpH && sharpH.status === "warn" && !issues.includes(names.sharpFeed)) issues.push(names.sharpFeed);
    const workerH = state.syncHealth && state.syncHealth.worker;
    if (workerH && workerH.ok === false && !issues.includes("Neon Sharpfeed Function")) issues.push("Neon Sharpfeed Function");
    const parts = [];
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (offline) parts.push("Offline — showing saved data");
    if (state.isRefreshing) parts.push("Refreshing selected sport/league now…");
    const last = num(state.lastUpdated);
    if (last && last > 0) {
      const ageMin = (Date.now() - last) / 60000;
      parts.push(`Last good refresh ${new Date(last).toLocaleTimeString()}${ageMin > 10 ? " (stale >10 min — refresh when online)" : ""}`);
    } else if (!state.isRefreshing) {
      parts.push("No data loaded yet — press Refresh ESPN");
    }
    if (issues.length) parts.push(`Degraded: ${issues.join(", ")}`);
    else if (last && !state.isRefreshing && !offline) parts.push("All feeds OK");
    const text = parts.join(" · ");
    setText("retailStatusLine", text);
    return text;
  }

  function render() {
    const state = getState();
    ensureStyle();
    const mode = state.viewMode === "simple" ? "simple" : "pro";
    applyBodyMode(mode);
    try {
      const sh = el("startHerePanel");
      if (sh && sh.classList) sh.classList.toggle("hidden", getViewMode() !== "simple");
      const src = el("sourceHealthPanel");
      if (src && src.classList) {
        const txt = renderStatus();
        src.textContent = `Source health: ${txt}`;
        src.classList.toggle("hidden", false);
      }
    } catch (_) {}
    const host = el("simplePicksPanel");
    if (host) {
      const visible = mode === "simple" && (state.activeTab === "markets" || state.activeTab === "props");
      host.classList.toggle("hidden", !visible);
      if (visible) {
        const model = buildSimpleRows(state);
        const isProps = model.kind === "props";
        const title = isProps ? "Simple player prop picks" : "Simple picks";
        const sub = isProps
          ? "Core player prop fields only. Switch to Pro for all columns, correlations and archive tools."
          : "Core matchup fields only. Switch to Pro for model internals, charts, backtests and data settings.";
        host.innerHTML = `<div class="rounded-2xl border border-[#2F3139] bg-[#1E1F25] p-2.5 sm:p-4">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div><h2 class="text-sm font-bold text-white">${title}</h2><p class="mt-0.5 hidden text-xs text-slate-400 sm:block">${sub}</p></div>
            <div class="flex flex-wrap gap-1.5"><button type="button" data-simple-refresh="true" class="rounded-full border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25"><span class="hidden sm:inline">Refresh selected sport</span><span class="sm:hidden">Refresh</span></button><button type="button" data-simple-tab="pro" class="rounded-full border border-slate-600 bg-slate-800 px-3 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700"><span class="hidden sm:inline">Open Pro view</span><span class="sm:hidden">Pro</span></button></div>
          </div>
          <p id="simplePicksStatus" class="mt-1 text-[11px] text-slate-400" role="status"></p>
          <div class="mt-1.5 rounded-lg border border-slate-700/60 bg-slate-900/40 px-2.5 py-1.5 text-[10px] leading-snug text-slate-300" data-simple-guide="1" role="note" aria-label="How to read these picks"><strong class="text-sky-300">How to read:</strong> Green badge = OK to log. Amber/Red = blocked (reason shown). Edge = model vs market. Unit size = suggested stake. Quote age over 2 min = stale.</div>
          ${evidenceTracker(state)}
          <div class="mt-2.5 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">${isProps ? propCards(model.rows) : marketCards(model.rows)}</div>
        </div>`;
      }
    }
    const status = renderStatus();
    const inline = el("simplePicksStatus");
    if (inline) inline.textContent = status;
  }

  function normalizeMode(mode) {
    const m = String(mode || "").toLowerCase();
    if (m === "pro") return "quant";
    return VALID_MODES.includes(m) ? m : "analyst";
  }
  function applyBodyMode(mode) {
    const m = normalizeMode(mode);
    try {
      if (document.body && document.body.classList) {
        document.body.classList.remove("simple-view", "analyst-view", "quant-view");
        document.body.classList.add(`${m}-view`);
      }
    } catch (_) {}
    const btn = el("btnToggleViewMode");
    if (btn) {
      const label = m === "simple" ? "Switch to Quant" : "Switch to Simple";
      if (btn.textContent !== label) btn.textContent = label;
      if (btn.setAttribute) {
        btn.setAttribute("aria-pressed", m === "simple" ? "true" : "false");
      }
    }
    const bS = el("btnModeSimple"), bA = el("btnModeAnalyst"), bQ = el("btnModeQuant"), bP = el("btnModePro");
    const seg = (node, on) => {
      if (!node) return;
      if (node.setAttribute) node.setAttribute("aria-pressed", on ? "true" : "false");
      node.className = on
        ? "rounded-full bg-[#A8C7FA] px-3 py-1 text-[11px] font-semibold text-[#062E6F] shadow-sm transition"
        : "rounded-full px-3 py-1 text-[11px] font-semibold text-slate-300 transition hover:text-white";
    };
    seg(bS, m === "simple"); seg(bA, m === "analyst"); seg(bQ, m === "quant"); if (bP) seg(bP, m === "quant");
  }

  function ensureStyle() {
    try {
      if (typeof document === "undefined" || !document.head || !document.createElement) return;
      if (typeof document.getElementById === "function" && document.getElementById(STYLE_ID)) return;
      const style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = STYLE_TEXT;
      document.head.appendChild(style);
    } catch (_) {}
  }

  function setViewMode(mode, opts) {
    const next = normalizeMode(mode);
    const state = getState();
    state.viewMode = next;
    try { if (typeof localStorage !== "undefined") localStorage.setItem(VIEW_KEY, next); } catch (_) {}
    if (next === "simple" && ADVANCED_TABS.has(state.activeTab)) state.activeTab = "markets";
    applyBodyMode(next);
    try { if (window.AppUiUx && typeof window.AppUiUx.syncUrlFromState === "function") window.AppUiUx.syncUrlFromState(); } catch (_) {}
    if (!(opts && opts.skipRender) && typeof window !== "undefined" && typeof window.renderAll === "function") window.renderAll();
    else render();
    return next;
  }

  function getViewMode() {
    const state = getState();
    return normalizeMode(state.viewMode);
  }

  function setHelpOpen(open) {
    const panel = el("helpPanel");
    if (!panel || !panel.classList) return;
    panel.classList.toggle("hidden", !open);
    panel.classList.toggle("flex", open);
    const btn = el("btnOpenHelp");
    if (btn && btn.setAttribute) btn.setAttribute("aria-expanded", open ? "true" : "false");
    if (open) {
      const close = el("btnCloseHelp");
      if (close && typeof close.focus === "function") { try { close.focus(); } catch (_) {} }
    }
  }

  function clickProxy(selector, datasetKey, id) {
    try {
      if (typeof document === "undefined" || typeof document.querySelectorAll !== "function") return;
      const nodes = document.querySelectorAll(selector);
      for (const node of Array.from(nodes || [])) {
        if (node && node.dataset && String(node.dataset[datasetKey] ?? "") === String(id) && typeof node.click === "function") {
          node.click();
          return;
        }
      }
    } catch (_) {}
  }

  function handleClick(e) {
    const target = e && e.target && typeof e.target.closest === "function" ? e.target : null;
    if (!target) return;
    if (target.closest("#btnToggleViewMode") || target.closest("[data-simple-tab=\"pro\"]")) {
      setViewMode(getViewMode() === "simple" ? "pro" : "simple");
      return;
    }
    if (target.closest("#btnModeSimple")) { setViewMode("simple"); return; }
    if (target.closest("#btnModePro")) { setViewMode("pro"); return; }
    if (target.closest("#btnOpenHelp")) { setHelpOpen(true); return; }
    if (target.closest("#btnCloseHelp") || (e.target && e.target.id === "helpPanel")) { setHelpOpen(false); return; }
    if (target.closest("[data-help-toggle-view]")) { setViewMode(getViewMode() === "simple" ? "pro" : "simple"); return; }
    if (target.closest("[data-simple-refresh]")) {
      const refresh = el("btnRefreshData");
      if (refresh && typeof refresh.click === "function") refresh.click();
      return;
    }
    const detailGame = target.closest("[data-simple-detail-game]");
    if (detailGame) {
      const id = detailGame.dataset ? detailGame.dataset.simpleDetailGame : detailGame.getAttribute("data-simple-detail-game");
      if (window.AppUI && typeof window.AppUI.openOddsModal === "function") window.AppUI.openOddsModal(id);
      else clickProxy(".market-row .btn-game-info", "infoGameId", id);
      return;
    }
    const detailProp = target.closest("[data-simple-detail-prop]");
    if (detailProp) {
      const id = detailProp.dataset ? detailProp.dataset.simpleDetailProp : detailProp.getAttribute("data-simple-detail-prop");
      if (window.AppUI && typeof window.AppUI.openPropModal === "function") window.AppUI.openPropModal(id);
      else clickProxy(".prop-row .btn-prop-info", "infoPropId", id);
      return;
    }
    const logMarket = target.closest("[data-simple-log-market]");
    if (logMarket) {
      const id = logMarket.dataset ? logMarket.dataset.simpleLogMarket : logMarket.getAttribute("data-simple-log-market");
      if (window.LedgerController && typeof window.LedgerController.logMarketById === "function") window.LedgerController.logMarketById(id);
      else clickProxy(".btn-log-market", "logMarketId", id);
      return;
    }
    const logProp = target.closest("[data-simple-log-prop]");
    if (logProp) {
      const id = logProp.dataset ? logProp.dataset.simpleLogProp : logProp.getAttribute("data-simple-log-prop");
      if (window.LedgerController && typeof window.LedgerController.logPropById === "function") window.LedgerController.logPropById(id);
      else clickProxy(".btn-log-prop", "logPropId", id);
    }
  }

  function init() {
    if (_initialized) return api;
    _initialized = true;
    ensureStyle();
    try {
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("click", (e) => {
          if (getViewMode() !== "simple") return;
          const t = e && e.target;
          if (!t || typeof t.closest !== "function" || !t.closest('[data-sport="golf"]')) return;
          e.preventDefault();
          e.stopPropagation();
          setText("retailStatusLine", "Golf view is in Pro view. Switch to Pro to open it.");
        }, true);
        document.addEventListener("click", handleClick);
        document.addEventListener("keydown", (e) => { if (e && e.key === "Escape") setHelpOpen(false); });
      }
      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("online", () => renderStatus());
        window.addEventListener("offline", () => renderStatus());
      }
    } catch (_) {}
    try {
      if (typeof localStorage !== "undefined" && !localStorage.getItem("sa_onboarded")) {
        const p = el("onboardingPanel");
        if (p && p.classList) { p.classList.remove("hidden"); p.classList.add("flex"); }
      }
      const finish = el("btnOnboardingFinish"); const skip = el("btnOnboardingSkip");
      const closeOnboarding = () => {
        const p = el("onboardingPanel");
        if (p && p.classList) { p.classList.add("hidden"); p.classList.remove("flex"); }
        try { if (typeof localStorage !== "undefined") localStorage.setItem("sa_onboarded", "1"); } catch (_) {}
      };
      if (finish) finish.addEventListener("click", closeOnboarding);
      if (skip) skip.addEventListener("click", closeOnboarding);
    } catch (_) {}
    render();
    return api;
  }

  const api = Object.freeze({ init, render, renderStatus, setViewMode, getViewMode, setHelpOpen, buildSimpleRows, quoteAge, evidenceTracker });
  if (typeof root !== "undefined" && root) root.AppUiSimple = api;
  if (typeof document !== "undefined") {
    try {
      if (document.readyState === "loading" && typeof document.addEventListener === "function") document.addEventListener("DOMContentLoaded", init);
      else init();
    } catch (_) { init(); }
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
