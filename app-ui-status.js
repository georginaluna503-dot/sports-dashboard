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
    const { state, ALL_ESPN_LEAGUES, escapeHtml } = ctx;
    const TB = (typeof globalThis !== "undefined" && globalThis.AppUiTerminalBuffer) || (typeof window !== "undefined" && window.AppUiTerminalBuffer) || (typeof require === "function" ? (() => { try { return require("./app-ui-terminal-buffer.js"); } catch (_) { return null; } })() : null);
    let _termLogSeq = 0;
    let _termRenderScheduled = false;
    let _termLastRenderAt = 0;
    let _lastRenderedTermSeq = 0;
    let _termFullRenderNeeded = false;
    const _warnFallback = [], _pinnedFallback = new Set();
    if (TB && typeof TB.loadSession === "function") TB.loadSession();
    if (state && !state.terminalFilter) state.terminalFilter = "all";
    function logKey(entry) { return `${entry && entry.tag || "WARN"}|${entry && entry.level === "error" ? "error" : "warn"}|${entry && entry.message || ""}`; }
    function warnEntries() { return TB ? TB.list() : _warnFallback.slice(); }
    // Trim INFO lines first so WARN/ERROR lines never rotate off the 200-line cap.
    function trimTerminalLogs() { while (state.terminalLogs.length > 200) { const idx = state.terminalLogs.findIndex(e => !(e && (e.level === "warn" || e.level === "error"))); if (idx >= 0) state.terminalLogs.splice(idx, 1); else state.terminalLogs.shift(); } }
    function syncWarnBadge() {
      const n = TB ? TB.count() : _warnFallback.length;
      if (state) state.terminalWarnCount = n;
      const badge = typeof document !== "undefined" && document.getElementById ? document.getElementById("terminalErrorBadge") : null;
      if (badge) {
        badge.textContent = n ? String(n) : "";
        if (badge.classList) badge.classList.toggle("hidden", !n);
        else badge.hidden = !n;
      }
      const cnt = typeof document !== "undefined" && document.getElementById ? document.getElementById("terminalWarnCount") : null;
      if (cnt) cnt.textContent = n ? String(n) : "";
    }
    function updateTerminalFilterUi() {
      const f = (state && state.terminalFilter) || "all";
      if (typeof document === "undefined" || !document.querySelectorAll) return;
      document.querySelectorAll("[data-terminal-filter]").forEach(btn => {
        const on = btn.getAttribute && btn.getAttribute("data-terminal-filter") === f;
        if (btn.setAttribute) btn.setAttribute("aria-pressed", on ? "true" : "false");
        if (btn.classList) { btn.classList.toggle("bg-sky-500/20", on); btn.classList.toggle("text-sky-200", on); btn.classList.toggle("text-slate-400", !on); }
      });
    }
    let _termUiBound = false;
    function ensureTerminalUiBound() {
      if (_termUiBound || typeof document === "undefined" || typeof document.addEventListener !== "function") return;
      _termUiBound = true;
      document.addEventListener("click", (e) => {
        const t = e && e.target; if (!t || typeof t.closest !== "function") return;
        const fb = t.closest("[data-terminal-filter]");
        if (fb) { setTerminalFilter(fb.getAttribute("data-terminal-filter")); return; }
        const pin = t.closest("[data-terminal-pin]");
        if (pin) { const pk = pin.getAttribute("data-terminal-pin"); if (TB && typeof TB.setPinned === "function") { TB.setPinned(pk, pin.getAttribute("data-terminal-pinned") !== "1"); renderTerminal(true); } else { toggleTerminalPin(pk); } return; }
      });
    }
    if (TB && typeof TB.count === "function" && state) state.terminalWarnCount = TB.count();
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
      const _espnM = String(espnItem && espnItem.detail || "").match(/(\d+)\s*\/\s*(\d+)/); if (_espnM && Number(_espnM[1]) < Number(_espnM[2]) && espnItem) espnItem.status = "warn";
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
      ensureTerminalUiBound(); updateTerminalFilterUi();
      const filter = (state && state.terminalFilter) || "all";
      const tagColors = {
        REQ: "bg-sky-500/20 text-sky-300", RES: "bg-indigo-500/20 text-indigo-300", PARSE: "bg-emerald-500/20 text-emerald-300",
        CACHE: "bg-amber-500/20 text-amber-300", ENGINE: "bg-purple-500/20 text-purple-300", PERF: "bg-cyan-500/20 text-cyan-300",
        MODEL: "bg-violet-500/20 text-violet-300", DATA: "bg-teal-500/20 text-teal-300", DB: "bg-lime-500/20 text-lime-300", WARN: "bg-rose-500/20 text-rose-300"
      };
      let list = [];
      if (filter === "warn") {
        // The WARN/ERR ring holds unique keys with ×count, so render it from
        // scratch each time. This keeps exactly N DOM rows for N unique keys.
        list = warnEntries().map(e => ({ ...e, seq: 0 }));
        box.innerHTML = ""; _lastRenderedTermSeq = 0; _termFullRenderNeeded = false;
      } else if (filter === "pinned") {
        const rings = warnEntries().filter(e => TB ? TB.isPinned(e.key) : _pinnedFallback.has(e.key));
        const infos = (state.terminalLogs || []).filter(e => e && (e.level === "warn" || e.level === "error") && (TB ? TB.isPinned(logKey(e)) : _pinnedFallback.has(logKey(e)))).map(e => ({ ...e, key: logKey(e), count: 1 }));
        list = [...rings, ...infos];
        if (forceReset || box.childElementCount) { box.innerHTML = ""; _lastRenderedTermSeq = 0; }
      } else {
        const needFull = forceReset || _termFullRenderNeeded || !state.terminalLogs.length;
        if (needFull) {
          box.innerHTML = ""; _lastRenderedTermSeq = 0; _termFullRenderNeeded = false; list = state.terminalLogs.slice();
          // Re-attach auto-pinned WARN/ERR lines restored from the pinned buffer when the rolling log no longer holds them.
          const seenWarn = new Set(list.filter(e => e && (e.level === "warn" || e.level === "error")).map(logKey));
          const keepPinned = TB && typeof TB.pinnedWarnings === "function" ? TB.pinnedWarnings() : [];
          for (const w of keepPinned) if (w && !seenWarn.has(w.key)) list.unshift({ ...w, seq: 0 });
        } else list = state.terminalLogs.filter(e => (e.seq || 0) > _lastRenderedTermSeq);
      }
      if (!list.length) return;
      const frag = document.createDocumentFragment();
      for (const entry of list) {
        const cls = tagColors[entry.tag] || ((entry.level === "warn" || entry.level === "error") ? tagColors.WARN : "bg-slate-800 text-slate-300");
        const key = filter === "all" ? logKey(entry) : entry.key;
        const pinned = (TB ? TB.isPinned(key) : _pinnedFallback.has(key)) || entry.pinned === true || entry.level === "warn" || entry.level === "error";
        const div = document.createElement("div");
        div.className = "break-words";
        if (!div.dataset) div.dataset = {};
        div.dataset.pinned = pinned ? "1" : "0";
        const rep = Number(entry.count) > 1 ? ` <span class="text-rose-300 font-bold">×${Number(entry.count)}</span>` : "";
        div.innerHTML = `<button type="button" data-terminal-pin="${escapeHtml(key)}" data-terminal-pinned="${pinned ? "1" : "0"}" title="Pin log entry" class="mr-0.5 rounded px-0.5 text-[10px] ${pinned ? "text-amber-300" : "text-slate-600 hover:text-slate-300"}">${pinned ? "UNPIN" : "PIN"}</button><span class="text-slate-500">${escapeHtml(entry.ts)}</span> <span class="rounded px-1 py-0.5 text-[10px] font-bold ${cls}">${escapeHtml(entry.tag)}</span> <span class="text-slate-200">${escapeHtml(entry.message)}</span>${rep}`;
        frag.appendChild(div);
        if ((entry.seq || 0) > _lastRenderedTermSeq) _lastRenderedTermSeq = entry.seq;
      }
      box.appendChild(frag);
      while (box.childElementCount > 200) {
        const victim = Array.from(box.children).find(c => !c.dataset || c.dataset.pinned !== "1");
        if (!victim) break;
        box.removeChild(victim);
      }
      box.scrollTop = box.scrollHeight;
    }

    function setTerminalFilter(filter) {
      const next = ["all", "warn", "pinned"].includes(String(filter)) ? String(filter) : "all";
      if (state) state.terminalFilter = next;
      renderTerminal(true);
    }
    function toggleTerminalPin(key) {
      const k = String(key || ""); if (!k) return;
      if (TB) TB.addPinned({ key: k }); else { if (_pinnedFallback.has(k)) _pinnedFallback.delete(k); else _pinnedFallback.add(k); }
      renderTerminal(true);
    }
    function clearTerminalLogs() {
      state.terminalLogs = [];
      if (TB) TB.clear(); else _warnFallback.length = 0;
      _lastRenderedTermSeq = 0; syncWarnBadge(); renderTerminal(true);
    }
    function logTerminal(tag, message, level = "info") {
      const ts = new Date().toLocaleTimeString("en-US", { hour12: false });
      const entry = { seq: ++_termLogSeq, ts, tag, message, level, count: 1 };
      const isWarn = level === "warn" || level === "error";
      if (isWarn) {
        const key = logKey(entry);
        let existing = null;
        for (let i = state.terminalLogs.length - 1; i >= 0; i--) {
          const e = state.terminalLogs[i];
          if (e && (e.level === "warn" || e.level === "error") && logKey(e) === key) { existing = e; break; }
        }
        if (existing) {
          existing.count = (Number(existing.count) || 1) + 1;
          existing.ts = ts;
          existing.seq = entry.seq;
          _termFullRenderNeeded = true;
        } else {
          state.terminalLogs.push(entry);
          trimTerminalLogs();
        }
        if (TB) TB.push(entry); else {
          let found = null;
          for (let i = _warnFallback.length - 1; i >= 0; i--) if (_warnFallback[i].key === key) { found = _warnFallback[i]; break; }
          if (found) found.count++;
          else { _warnFallback.push({ ...entry, key, count: 1 }); if (_warnFallback.length > 200) _warnFallback.shift(); }
        }
        syncWarnBadge();
      } else {
        state.terminalLogs.push(entry);
        trimTerminalLogs();
      }
      if (_termRenderScheduled) return;
      _termRenderScheduled = true;
      const run = () => { _termRenderScheduled = false; _termLastRenderAt = Date.now(); renderTerminal(); };
      if (typeof setTimeout === "function") {
        const delay = Math.max(0, 100 - (Date.now() - _termLastRenderAt));
        setTimeout(run, delay);
      } else { run(); }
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
      setSyncPhase,
      setTerminalFilter,
      toggleTerminalPin,
      clearTerminalLogs,
      getTerminalWarnBuffer: () => warnEntries().slice(),
      getTerminalWarnCount: () => (TB ? TB.count() : _warnFallback.length),
      syncTerminalWarnBadge: syncWarnBadge
    });
  }

  return Object.freeze({ createStatusTools });
});
