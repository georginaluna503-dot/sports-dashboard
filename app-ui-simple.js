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
  const ADVANCED_TABS = new Set(["betbetter", "calendar", "recap", "golf", "futures", "lab", "intel", "sources"]);
  const STYLE_ID = "simpleViewStyles";
  const STYLE_TEXT = [
    "body.simple-view [data-simple-hide=\"true\"],",
    "body.simple-view [data-advanced=\"true\"],",
    "body.simple-view .nav-tab[data-advanced-tab=\"true\"],",
    "body.simple-view #mobileBottomNav [data-advanced-tab=\"true\"] { display: none !important; }",
    "body.simple-view #dataTerminalPanel, body.simple-view #tab-golf { display: none !important; }",
    "body.simple-view #mobileBottomNav { grid-template-columns: repeat(4, minmax(0, 1fr)); }"
  ].join(" ");

  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]));
  const num = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
  const pct = (v, d = 1) => (num(v) === null ? "—" : `${(num(v) * 100).toFixed(d)}%`);
  const signedPct = (v) => (num(v) === null ? "—" : `${num(v) >= 0 ? "+" : ""}${num(v).toFixed(1)}%`);
  const fmtOdds = (v) => {
    const n = num(v);
    if (n === null || n === 0) return "—";
    return n > 0 ? `+${n}` : String(n);
  };
  const getState = () => {
    try { return (typeof window !== "undefined" && window.__QUANT_STATE__) || {}; } catch (_) { return {}; }
  };
  const el = (id) => (typeof document !== "undefined" && document.getElementById ? document.getElementById(id) : null);

  function setText(id, text) {
    const node = el(id);
    if (node) node.textContent = text;
  }

  function quoteAge(row) {
    const mins = num(row && row.quoteAgeMin);
    if (mins !== null) return `${mins < 1 ? "<1" : Math.round(mins)} min`;
    const at = num(row && (row.sourceQuoteAt || row.quoteUpdatedAt));
    if (at === null || at <= 0) return "n/a";
    const ms = at < 1e12 ? at * 1000 : at;
    const ageMin = Math.max(0, (Date.now() - ms) / 60000);
    return `${ageMin < 1 ? "<1" : Math.round(ageMin)} min`;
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
    const mlEdge = num(m.mlEdgePct);
    if (m.mlSignal === "PASS" || mlEdge === null || mlEdge <= 0) return { text: "NO EDGE", tone: "warn", blocked: true };
    const age = num(m.quoteAgeMin);
    if (age !== null && age > 2) return { text: "STALE QUOTE", tone: "warn", blocked: true };
    return { text: "OK", tone: "ok", blocked: false };
  }

  function propWarning(p) {
    if (p.isOut) return { text: "OUT", tone: "bad", blocked: true };
    if (p.missingModelData) return { text: "MISSING MODEL", tone: "bad", blocked: true };
    if (p.weakEv) return { text: p.evQualityLabel || "WEAK LINE", tone: "warn", blocked: true };
    if (p.signal === "PASS") return { text: "NO EDGE", tone: "warn", blocked: true };
    return { text: "OK", tone: "ok", blocked: false };
  }

  function filterMarkets(state) {
    const rows = Array.isArray(state._lastEvaluatedMarkets) ? state._lastEvaluatedMarkets.slice() : [];
    const sportCat = state.sportCat || "all";
    const league = String(state.leagueFilter || "ALL").toUpperCase();
    const minEdge = num(state.settings && state.settings.minEdge) ?? 2;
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
        <div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">${field("Pick", pick)}${field("Line", "Moneyline")}${field("Odds", fmtOdds(odds))}${field("Book", book)}${field("Model prob", pct(prob))}${field("Edge", signedPct(edge))}${field("Quote age", quoteAge(m))}${field("Source", m.consensusMeta?.bookCount > 1 ? "Observed multi-book" : "Single book")}</div>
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
        <div class="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">${field("Game", p.matchup || "—")}${field("Pick", side)}${field("Line", value(line))}${field("Odds", fmtOdds(odds))}${field("Book", p.sportsbook || "ESPN BET")}${field("Model prob", pct(p.chosenProb))}${field("Edge", signedPct(p.evPct))}${field("Quote age", quoteAge(p))}</div>
        ${actionButtons("data-simple-detail-prop", "data-simple-log-prop", p.id, warn.blocked || num(p.propKelly) === null || num(p.propKelly) <= 0, warn.blocked ? warn.text : "No positive stake")}
      </article>`;
    }).join("");
  }

  function renderStatus() {
    const state = getState();
    const sync = state.providerSync && typeof state.providerSync === "object" ? state.providerSync : {};
    const names = { espnSite: "ESPN scores", espnCore: "ESPN odds", espnStats: "ESPN stats", betbetter: "BetBetter", sbrWorker: "SBR odds" };
    const issues = Object.entries(sync)
      .filter(([, v]) => v && /^(warn|error|fail|failed|offline)$/i.test(String(v.status || "")))
      .map(([k]) => names[k] || k);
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
    if (issues.length) parts.push(`Feed issues: ${issues.join(", ")}`);
    else if (last && !state.isRefreshing && !offline) parts.push("All feeds OK");
    const text = parts.join(" · ");
    setText("retailStatusLine", text);
    return text;
  }

  function render() {
    const state = getState();
    ensureStyle();
    const mode = state.viewMode === "pro" ? "pro" : "simple";
    applyBodyMode(mode);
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
        host.innerHTML = `<div class="rounded-2xl border border-[#2F3139] bg-[#1E1F25] p-4">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <div><h2 class="text-sm font-bold text-white">${title}</h2><p class="mt-0.5 text-xs text-slate-400">${sub}</p></div>
            <div class="flex flex-wrap gap-1.5"><button type="button" data-simple-refresh="true" class="rounded-full border border-sky-500/40 bg-sky-500/15 px-3 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/25">Refresh selected sport</button><button type="button" data-simple-tab="pro" class="rounded-full border border-slate-600 bg-slate-800 px-3 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-700">Open Pro view</button></div>
          </div>
          <p id="simplePicksStatus" class="mt-2 text-[11px] text-slate-400" role="status"></p>
          <div class="mt-3 grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">${isProps ? propCards(model.rows) : marketCards(model.rows)}</div>
        </div>`;
      }
    }
    const status = renderStatus();
    const inline = el("simplePicksStatus");
    if (inline) inline.textContent = status;
  }

  function applyBodyMode(mode) {
    const simple = mode !== "pro";
    try { if (document.body && document.body.classList) document.body.classList.toggle("simple-view", simple); } catch (_) {}
    const btn = el("btnToggleViewMode");
    if (btn) {
      const label = simple ? "Switch to Pro" : "Switch to Simple";
      if (btn.textContent !== label) btn.textContent = label;
      if (btn.setAttribute) {
        btn.setAttribute("aria-pressed", simple ? "true" : "false");
        btn.setAttribute("title", simple ? "Simple view is on. Switch to Pro view." : "Pro view is on. Switch to Simple view.");
      }
    }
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
    const next = mode === "pro" ? "pro" : "simple";
    const state = getState();
    state.viewMode = next;
    try { if (typeof localStorage !== "undefined") localStorage.setItem(VIEW_KEY, next); } catch (_) {}
    if (next === "simple" && ADVANCED_TABS.has(state.activeTab)) state.activeTab = "markets";
    applyBodyMode(next);
    if (!(opts && opts.skipRender) && typeof window !== "undefined" && typeof window.renderAll === "function") window.renderAll();
    else render();
    return next;
  }

  function getViewMode() {
    const state = getState();
    return state.viewMode === "pro" ? "pro" : "simple";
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
    render();
    return api;
  }

  const api = Object.freeze({ init, render, renderStatus, setViewMode, getViewMode, setHelpOpen, buildSimpleRows, quoteAge });
  if (typeof root !== "undefined" && root) root.AppUiSimple = api;
  if (typeof document !== "undefined") {
    try {
      if (document.readyState === "loading" && typeof document.addEventListener === "function") document.addEventListener("DOMContentLoaded", init);
      else init();
    } catch (_) { init(); }
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
