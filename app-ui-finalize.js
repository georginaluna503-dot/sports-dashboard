/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-finalize.js — Finalize Timing Spans & Idle Scheduling (UMD)
 *
 * Developer Notes:
 * - Times finalize sub-spans (merge, dedupe, kpi, idbWrite, domRender, clvMatch).
 * - Defers non-critical post-sync work in short idle slices.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); }
  else { root.AppUiFinalize = factory(); }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  const clock = () => (typeof performance !== "undefined" && typeof performance.now === "function") ? performance.now() : Date.now();
  const SPAN_KEYS = ["merge", "dedupe", "kpi", "idbWrite", "domRender", "clvMatch"];

  function start() {
    const spans = {};
    for (const k of SPAN_KEYS) spans[k] = 0;
    const api = {
      spans,
      run(name, fn) {
        const t = clock();
        try { return fn(); } finally { if (Object.prototype.hasOwnProperty.call(spans, name)) spans[name] += Math.max(0, clock() - t); }
      },
      async runAsync(name, fn) {
        const t = clock();
        try { return await fn(); } finally { if (Object.prototype.hasOwnProperty.call(spans, name)) spans[name] += Math.max(0, clock() - t); }
      },
      snapshot() {
        const out = {};
        for (const k of SPAN_KEYS) out[k] = Math.round(Math.max(0, spans[k]));
        return out;
      }
    };
    return api;
  }

  function scheduleIdle(fn, timeoutMs = 900) {
    if (typeof fn !== "function") return;
    if (typeof requestIdleCallback === "function") {
      try { requestIdleCallback((deadline) => { try { fn(deadline && typeof deadline.timeRemaining === "function" ? deadline.timeRemaining() : 8); } catch (_) {} }, { timeout: timeoutMs }); return; } catch (_) {}
    }
    const t = typeof setTimeout === "function" ? setTimeout : null;
    if (t) { t(() => { try { fn(8); } catch (_) {} }, 0); return; }
    try { fn(8); } catch (_) {}
  }

  // Run independent tasks one per idle slice so no slice blocks the UI.
  function runDeferred(tasks, timeoutMs = 1200) {
    const queue = (Array.isArray(tasks) ? tasks : []).filter(t => typeof t === "function");
    let ran = 0;
    const step = () => {
      if (!queue.length) return;
      const task = queue.shift();
      scheduleIdle(() => { try { task(); } catch (_) {} ran += 1; step(); }, timeoutMs);
    };
    step();
    return { get ran() { return ran; }, get pending() { return queue.length; } };
  }

  function formatSpans(spans) {
    const s = spans || {};
    return SPAN_KEYS.map(k => `finalize.${k} ${Math.max(0, Math.round(Number(s[k]) || 0))} ms`).join(" · ");
  }

  return Object.freeze({ SPAN_KEYS, start, scheduleIdle, runDeferred, formatSpans });
});
