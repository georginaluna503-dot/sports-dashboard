/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-status.js — Terminal Log, Progress Bar & Sync Status Badge (UMD)
 *
 * Developer Notes:
 * - Extracted from app-ui.js. Owns terminal log sequencing/rendering,
 *   progress bar updates, the provider sync badge and sync status pill.
 * - Receives live state, league config and escapeHtml as narrow dependencies.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiStatus = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createStatusTools(ctx) {
    const {
      state,
      ALL_ESPN_LEAGUES,
      escapeHtml
    } = ctx;

    let _termLogSeq = 0;
    let _termRenderScheduled = false;
    let _termLastRenderAt = 0;
    let _lastRenderedTermSeq = 0;

    function renderProviderSyncBadge() {
      const el = document.getElementById("providerSyncBadge");
      if (!el) return;
      const ps = state.providerSync;
      const chip = (label, item) => {
        const cls = item.status === "ok"
          ? "text-emerald-400"
          : item.status === "warn"
            ? "text-amber-400"
            : item.status === "syncing"
              ? "text-sky-400"
              : "text-slate-400";
        const statusText = item.status === "ok" ? "OK" : (item.status === "warn" ? "WARN" : (item.status === "syncing" ? "SYNC" : "IDLE"));
        return `<span class="${cls}" title="${escapeHtml(label)}: ${escapeHtml(item.detail)}">${statusText} ${escapeHtml(label)}: ${escapeHtml(item.detail)}</span>`;
      };
      const espnLoadedLeagues = new Set((state.scores || []).filter(g => /ESPN/i.test(String(g.source || ""))).map(g => `${g.sport}:${g.espnLeague || g.league}`)).size;
      const espnFallbackPct = Math.min(100, Math.round((espnLoadedLeagues / Math.max(1, ALL_ESPN_LEAGUES.length)) * 100));
      const espnItem = (ps.espnSite?.detail && /%/.test(ps.espnSite.detail)) ? ps.espnSite : { status: espnLoadedLeagues > 0 ? "ok" : (ps.espnSite?.status || "idle"), detail: `${espnFallbackPct}% (${espnLoadedLeagues}/${ALL_ESPN_LEAGUES.length})` };
      const hasBbCached = (state.betBetterRankings?.length || 0) > 0 || (state.betBetterProps?.length || 0) > 0 || (state.betBetterPredictions?.length || 0) > 0;
      const bbItem = (ps.betbetter?.detail && /%/.test(ps.betbetter.detail)) ? ps.betbetter : { status: hasBbCached ? "ok" : "warn", detail: hasBbCached ? `Cached (${state.betBetterRankings?.length || 0} SRS)` : "0% (ESPN Fallback)" };
      const SU = (typeof StatsUtils !== "undefined" && StatsUtils) || (typeof window !== "undefined" && window.StatsUtils) || (typeof globalThis !== "undefined" && globalThis.StatsUtils) || null;
      const propSummary = state.propsSummary || (SU && typeof SU.buildPropsSummary === "function" ? SU.buildPropsSummary(state) : null);
      const propsItem = propSummary
        ? { status: (ps.propsEval && ps.propsEval.status === "warn") ? "warn" : "ok", detail: (SU && typeof SU.formatPropsStatusDetail === "function") ? SU.formatPropsStatusDetail(propSummary) : `${Number(propSummary.uiVisible) || 0} visible / ${Number(propSummary.activeEvaluated) || 0} active` }
        : (ps.propsEval || { status: "idle", detail: "Local fallback" });
      const commonV3Detail = SU && typeof SU.formatCommonV3Status === "function"
        ? SU.formatCommonV3Status(ps, ctx.ratingStore && ctx.ratingStore.playerStats)
        : (ps.espnStats?.detail || "Idle");
      const statsItem = { ...(ps.espnStats || { status: "idle", detail: "Idle" }), detail: commonV3Detail };
      el.innerHTML = [
        chip("ESPN", espnItem),
        chip("Core v2", ps.espnCore),
        chip("Stats", statsItem),
        chip("BetBetter", bbItem),
        chip("Props", propsItem)
      ].join('<span class="text-slate-600"> | </span>');
      // Re-derive the top banner health line from this same provider sync store.
      try { if (typeof window !== "undefined" && window.AppUiSimple && typeof window.AppUiSimple.renderStatus === "function") window.AppUiSimple.renderStatus(); } catch (_) {}
    }

    // Secondary props badge is independent of the primary header sync badge.
    function setPropsSyncBadge(kind) {
      const pill = document.getElementById("propsSyncPill");
      if (!pill) return;
      const s = String(kind || "idle");
      if (!s || s === "idle") { pill.classList.add("hidden"); return; }
      pill.classList.remove("hidden", "bg-indigo-500/15", "text-indigo-300", "bg-emerald-500/15", "text-emerald-300", "ring-indigo-500/30", "ring-emerald-500/30");
      if (s === "ready" || s === "error" || s === "warn") { pill.classList.add("bg-emerald-500/15", "text-emerald-300", "ring-emerald-500/30"); pill.textContent = s === "ready" ? "Props ready" : "Props settled"; }
      else { pill.classList.add("bg-indigo-500/15", "text-indigo-300", "ring-indigo-500/30"); pill.textContent = "Props: loading…"; }
    }

    function setSyncDetail(text) {
      const el = document.getElementById("syncDetailText");
      if (!el) return;
      el.textContent = String(text || "");
    }

    // Explicit sync lifecycle: IDLE, SYNCING_CORE, ENRICHING_PROFILES, READY, DEGRADED, ERROR.
    // The enrichment phase keeps a subtle pill visible while background ESPN Core
    // player-profile requests still run after the first render.
    function setSyncPhase(phase) {
      const next = String(phase || "IDLE").toUpperCase();
      if (state) state.syncPhase = next;
      const pill = document.getElementById("syncEnrichPill");
      if (pill && pill.classList) {
        pill.classList.toggle("hidden", next !== "ENRICHING_PROFILES");
        if (next === "ENRICHING_PROFILES") pill.textContent = "Refreshing player profiles…";
      }
      return next;
    }

    function setSyncStatus(mode, text, detail) {
      if (detail !== undefined) setSyncDetail(detail);
      const dot = document.getElementById("syncStatusDot");
      const lbl = document.getElementById("syncStatusText");
      if (!dot || !lbl) return;
      dot.className = mode === "syncing"
        ? "h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse"
        : mode === "ok"
          ? "h-1.5 w-1.5 rounded-full bg-emerald-400"
          : mode === "warn"
            ? "h-1.5 w-1.5 rounded-full bg-rose-400"
            : "h-1.5 w-1.5 rounded-full bg-slate-400";
      lbl.textContent = text;
      const pill = document.getElementById("syncStatusPill");
      if (pill) pill.title = String(text || "");
    }

    function renderTerminal(forceReset = false) {
      const box = document.getElementById("terminalOutput");
      if (!box) return;
      if (forceReset || !state.terminalLogs.length) {
        box.innerHTML = "";
        _lastRenderedTermSeq = 0;
      }
      const tagColors = {
        REQ: "bg-sky-500/20 text-sky-300",
        RES: "bg-indigo-500/20 text-indigo-300",
        PARSE: "bg-emerald-500/20 text-emerald-300",
        CACHE: "bg-amber-500/20 text-amber-300",
        ENGINE: "bg-purple-500/20 text-purple-300",
        PERF: "bg-cyan-500/20 text-cyan-300",
        MODEL: "bg-violet-500/20 text-violet-300",
        DATA: "bg-teal-500/20 text-teal-300",
        DB: "bg-lime-500/20 text-lime-300",
        WARN: "bg-rose-500/20 text-rose-300"
      };
      const newEntries = state.terminalLogs.filter(e => (e.seq || 0) > _lastRenderedTermSeq);
      if (!newEntries.length) return;
      const frag = document.createDocumentFragment();
      for (const entry of newEntries) {
        const cls = tagColors[entry.tag] || ((entry.level === "warn" || entry.level === "error") ? tagColors.WARN : "bg-slate-800 text-slate-300");
        const div = document.createElement("div");
        div.className = "break-words";
        div.innerHTML = `<span class="text-slate-500">${escapeHtml(entry.ts)}</span> <span class="rounded px-1 py-0.5 text-[10px] font-bold ${cls}">${escapeHtml(entry.tag)}</span> <span class="text-slate-200">${escapeHtml(entry.message)}</span>`;
        frag.appendChild(div);
        _lastRenderedTermSeq = entry.seq || _lastRenderedTermSeq;
      }
      box.appendChild(frag);
      while (box.childElementCount > 200) box.removeChild(box.firstElementChild);
      box.scrollTop = box.scrollHeight;
    }

    function logTerminal(tag, message, level = "info") {
      const ts = new Date().toLocaleTimeString("en-US", { hour12: false });
      state.terminalLogs.push({ seq: ++_termLogSeq, ts, tag, message, level });
      if (state.terminalLogs.length > 200) state.terminalLogs.shift();
      if (_termRenderScheduled) return;
      _termRenderScheduled = true;
      const run = () => { _termRenderScheduled = false; _termLastRenderAt = Date.now(); renderTerminal(); };
      if (typeof setTimeout === "function") {
        const delay = Math.max(0, 100 - (Date.now() - _termLastRenderAt));
        setTimeout(run, delay);
      } else {
        run();
      }
    }
    function setTerminalProgress(pct, label = "", active = true) {
      const wrap = document.getElementById("terminalProgressWrap");
      const bar = document.getElementById("terminalProgressBar");
      const lbl = document.getElementById("terminalProgressLabel");
      const pctEl = document.getElementById("terminalProgressPct");
      if (!wrap) return;
      if (!active) { wrap.classList.add("hidden"); return; }
      wrap.classList.remove("hidden");
      const c = Math.max(0, Math.min(100, Math.round(pct)));
      if (bar) bar.style.width = `${c}%`;
      if (lbl && label) lbl.textContent = label;
      if (pctEl) pctEl.textContent = `${c}%`;
      if (c >= 100) setTimeout(() => wrap.classList.add("hidden"), 1500);
    }

    return Object.freeze({
      logTerminal,
      setTerminalProgress,
      renderTerminal,
      renderProviderSyncBadge,
      setSyncStatus,
      setSyncDetail,
      setPropsSyncBadge,
      setSyncPhase
    });
  }

  return Object.freeze({ createStatusTools });
});
