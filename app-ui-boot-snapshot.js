/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-boot-snapshot.js — Cold-Boot Snapshot Hydration (UMD)
 *
 * Developer Notes:
 * - Fetches /v1/snapshot/boot once per page with ETag reuse.
 * - Uses a fresh snapshot (<5 min) for sharp feed hydration; otherwise logs
 *   one structured WARN and falls back to the normal client fetch path.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); }
  else { root.AppUiBootSnapshot = factory(); }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  const ETAG_KEY = "sa_boot_snapshot_etag_v1";
  const WARNED_KEY = "sa_boot_snapshot_warned_v1";
  const MAX_AGE_MS = 5 * 60 * 1000;
  let _warned = false;
  let _started = false;

  function warnOnce(log, msg) {
    if (_warned) return;
    _warned = true;
    try { if (typeof sessionStorage !== "undefined" && sessionStorage) sessionStorage.setItem(WARNED_KEY, "1"); } catch (_) {}
    try { if (typeof log === "function") log("BOOT", msg, "warn"); } catch (_) {}
  }

  function feedFromPayload(payload) {
    const events = Array.isArray(payload && payload.sharpEvents) ? payload.sharpEvents : [];
    const oddsEvents = Array.isArray(payload && payload.oddsEvents) ? payload.oddsEvents : [];
    const snapshotCount = events.reduce((n, e) => n + Math.max(1, Number(e && e.snapshots) || 1), 0);
    const transitionCount = Number.isFinite(Number(payload && payload.sharpTransitionCount))
      ? Number(payload.sharpTransitionCount)
      : events.reduce((n, e) => n + Math.max(0, (Number(e && e.snapshots) || 1) - 1), 0);
    return {
      events,
      generatedAt: payload && payload.generatedAt || null,
      generatedAtMs: Number(payload && payload.generatedAtMs) || null,
      receivedAt: Date.now(),
      source: "boot-snapshot",
      fromBootSnapshot: true,
      fallback: false,
      provider: "Pinnacle",
      clv: payload && payload.clv || null,
      freshCount: Number.isFinite(Number(payload && payload.freshCount)) ? Number(payload.freshCount) : events.filter(e => e && e.fresh).length,
      transitionCount, snapshotCount, oddsCount: oddsEvents.length,
      matched: 0, applied: 0
    };
  }

  function start(deps) {
    if (_started) return deps && deps.state ? deps.state._bootSnapshotPromise : null;
    _started = true;
    const d = deps || {}, state = d.state || null, cacheStore = d.cacheStore || null, log = d.logTerminal || d.log;
    const sf = (typeof globalThis !== "undefined" && globalThis.SharpFeed) || (typeof window !== "undefined" && window.SharpFeed) || null;
    const baseUrl = String(d.url || "").trim();
    const t0 = (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());
    if (!sf || typeof sf.fetchBootSnapshot !== "function" || !baseUrl || typeof d.fetchImpl !== "function") {
      const p = Promise.resolve(null);
      if (state) state._bootSnapshotPromise = p;
      return p;
    }
    let etag = "";
    try { if (d.etagStore) etag = String(d.etagStore.getItem(ETAG_KEY) || ""); } catch (_) {}
    const promise = sf.fetchBootSnapshot({ url: baseUrl, fetchImpl: d.fetchImpl, etag, timeoutMs: Math.min(4000, Number(d.timeoutMs) || 3500) })
      .then((res) => {
        if (!res || !res.ok) throw Object.assign(new Error("invalid boot snapshot"), { code: "INVALID" });
        if (res.notModified) {
          const age = Number(Date.now() - (Number(state && state._bootSnapshotAt) || 0));
          if (!state || !state._bootSnapshotFeed || age > MAX_AGE_MS) return null;
          return state._bootSnapshotFeed;
        }
        if (res.etag) { try { if (d.etagStore) d.etagStore.setItem(ETAG_KEY, res.etag); } catch (_) {} }
        const ageMs = Number.isFinite(res.ageMs) ? res.ageMs : Infinity;
        if (!(ageMs <= MAX_AGE_MS)) {
          if (state) state.lastBootSnapshot = { ok: false, status: "stale", ageMs: Math.round(ageMs), ms: Math.round((typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()) - t0) };
          warnOnce(log, `BOOT_SNAPSHOT stale (age ${Number.isFinite(ageMs) ? Math.round(ageMs / 1000) + "s" : "unknown"}); using full client sync. [code=BOOT_SNAPSHOT_STALE]`);
          return null;
        }
        const feed = feedFromPayload(res.payload);
        if (state) {
          state._bootSnapshotFeed = feed; state._bootSnapshotAt = Date.now();
          state.lastBootSnapshot = { ok: true, status: "fresh", ageMs: Math.max(0, Math.round(ageMs)), sharpCount: feed.events.length, oddsCount: feed.oddsCount, ms: Math.round((typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()) - t0) };
        }
        try {
          if (cacheStore && typeof cacheStore.setSharpFeed === "function") {
            cacheStore.setSharpFeed({ events: feed.events, generatedAt: feed.generatedAt, receivedAt: feed.receivedAt, source: "boot-snapshot", fallback: false, provider: "Pinnacle", clv: feed.clv, freshCount: feed.freshCount, transitionCount: feed.transitionCount, snapshotCount: feed.snapshotCount, matched: 0, applied: 0 });
          }
        } catch (_) {}
        try { if (typeof log === "function") log("PARSE", `Boot snapshot hydrated in ${state && state.lastBootSnapshot ? state.lastBootSnapshot.ms : 0} ms: ${feed.events.length} sharp events, ${feed.oddsCount} odds events (age ${Math.max(0, Math.round(ageMs / 1000))}s).`); } catch (_) {}
        return feed;
      })
      .catch((err) => {
        const status = Number(err && err.status) || 0;
        const code = status ? `HTTP_${status}` : String(err && err.code || "UNAVAILABLE");
        if (state) state.lastBootSnapshot = { ok: false, status: code, ms: Math.round((typeof performance !== "undefined" && performance.now ? performance.now() : Date.now()) - t0) };
        warnOnce(log, `BOOT_SNAPSHOT unavailable (${code}); using full client sync. [code=BOOT_SNAPSHOT_UNAVAILABLE]`);
        return null;
      });
    if (state) state._bootSnapshotPromise = promise;
    return promise;
  }

  async function resolveFeed(deps) {
    const d = deps || {}, state = d.state || null;
    const sf = (typeof globalThis !== "undefined" && globalThis.SharpFeed) || (typeof window !== "undefined" && window.SharpFeed) || null;
    const boot = state && state._bootSnapshotPromise ? await state._bootSnapshotPromise.catch(() => null) : null;
    if (boot && Array.isArray(boot.events)) return boot;
    if (!sf || typeof sf.fetchSharpFeed !== "function") return null;
    return sf.fetchSharpFeed({ url: d.url, timeoutMs: d.timeoutMs, limit: 500, fallbackUrl: d.fallbackUrl });
  }

  return Object.freeze({ start, resolveFeed, feedFromPayload, ETAG_KEY, MAX_AGE_MS });
});
