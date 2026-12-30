/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-terminal-buffer.js — Persistent WARN/ERR Ring Buffer (UMD)
 *
 * Developer Notes:
 * - Keeps a bounded 200-entry WARN/ERROR ring that INFO chatter cannot evict.
 * - Collapses repeats with a count, persists last 50 entries to sessionStorage.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) { module.exports = factory(); }
  else { root.AppUiTerminalBuffer = factory(); }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  const MAX_ENTRIES = 200;
  const SESSION_KEEP = 50;
  const SESSION_KEY = "sa_terminal_warn_buffer_v1";
  const BUILD_KEY = "sa_terminal_warn_build_v1";
  let ring = [];
  let pinned = new Set();
  function currentBuild() {
    try {
      if (typeof window !== "undefined" && window && window.__APP_BUILD__) return String(window.__APP_BUILD__);
      if (typeof globalThis !== "undefined" && globalThis && globalThis.__APP_BUILD__) return String(globalThis.__APP_BUILD__);
    } catch (_) {}
    return "";
  }
  function loadSession() {
    try {
      if (typeof sessionStorage === "undefined" || !sessionStorage) return [];
      const build = currentBuild();
      const storedBuild = sessionStorage.getItem(BUILD_KEY);
      if (build && storedBuild && storedBuild !== build) {
        sessionStorage.removeItem(SESSION_KEY);
        sessionStorage.removeItem(BUILD_KEY);
        ring = [];
        pinned = new Set();
      }
      const raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) {
        if (build) sessionStorage.setItem(BUILD_KEY, build);
        return [];
      }
      const list = JSON.parse(raw);
      if (!Array.isArray(list)) return [];
      ring = list.filter(e => e && e.message).slice(-MAX_ENTRIES).map(e => ({
        key: String(e.key || `${e.tag}|${e.message}`), ts: e.ts || "", tag: e.tag || "WARN",
        message: String(e.message), level: e.level === "error" ? "error" : "warn",
        count: Math.max(1, Number(e.count) || 1), pinned: Boolean(e.pinned)
      }));
      for (const e of ring) if (e.pinned) pinned.add(e.key);
      if (build) sessionStorage.setItem(BUILD_KEY, build);
      return ring;
    } catch (_) { return []; }
  }
  function persist() {
    try {
      if (typeof sessionStorage === "undefined" || !sessionStorage) return;
      sessionStorage.setItem(SESSION_KEY, JSON.stringify(ring.slice(-SESSION_KEEP)));
      const build = currentBuild();
      if (build) sessionStorage.setItem(BUILD_KEY, build);
    } catch (_) {}
  }
  function normalizeMessage(message) {
    return String(message || "").replace(/\s+/g, " ").trim();
  }
  function push(entry) {
    if (!entry || (entry.level !== "warn" && entry.level !== "error")) return null;
    const tag = String(entry.tag || "WARN"), message = String(entry.message || ""), level = entry.level === "error" ? "error" : "warn";
    const key = `${tag}|${level}|${normalizeMessage(message)}`;
    // Collapse repeats anywhere in the ring, not only at the tail. The DOM row
    // then updates its ×N badge in place instead of appending a duplicate row.
    let existing = null;
    for (let i = ring.length - 1; i >= 0; i--) {
      if (ring[i].key === key) { existing = ring[i]; break; }
    }
    if (existing) {
      existing.count += 1;
      existing.ts = entry.ts || existing.ts;
      existing.pinned = existing.pinned || pinned.has(key);
      persist();
      return existing;
    }
    const rec = { key, ts: entry.ts || "", tag, message, level, count: 1, pinned: pinned.has(key) };
    ring.push(rec);
    while (ring.length > MAX_ENTRIES) {
      const idx = ring.findIndex(e => !e.pinned && !pinned.has(e.key));
      if (idx >= 0) ring.splice(idx, 1);
      else ring.shift();
    }
    persist();
    return rec;
  }
  function list() { return ring.slice(); }
  function byKey(key) {
    const k = String(key || "");
    for (let i = ring.length - 1; i >= 0; i--) if (ring[i].key === k) return ring[i];
    return null;
  }
  function resolvePinKey(entry) {
    if (typeof entry === "string") entry = { key: entry, message: " " };
    if (!entry || !entry.message) return "";
    return String(entry.key || `${entry.tag || "WARN"}|${entry.level === "error" ? "error" : "warn"}|${entry.message}`);
  }
  function setPinned(entry, on) {
    const key = resolvePinKey(entry);
    if (!key) return false;
    if (on) {
      pinned.add(key);
      for (const e of ring) if (e.key === key) e.pinned = true;
    } else {
      pinned.delete(key);
      for (const e of ring) if (e.key === key) e.pinned = false;
    }
    persist();
    return Boolean(on);
  }
  function addPinned(entry) {
    const key = resolvePinKey(entry);
    if (!key) return false;
    return setPinned(key, !pinned.has(key));
  }
  function isPinned(key) { return pinned.has(String(key || "")); }
  function pinnedEntries() {
    const out = [];
    const seen = new Set();
    for (const e of ring) if (pinned.has(e.key)) { out.push(e); seen.add(e.key); }
    return { entries: out, seen };
  }
  function clear() { ring = []; pinned = new Set(); try { if (typeof sessionStorage !== "undefined" && sessionStorage) { sessionStorage.removeItem(SESSION_KEY); sessionStorage.removeItem(BUILD_KEY); } } catch (_) {} }
  function count() { return ring.length; }
  function totalOccurrences() { return ring.reduce((n, e) => n + (e.count || 1), 0); }

  return Object.freeze({ MAX_ENTRIES, SESSION_KEEP, SESSION_KEY, loadSession, push, list, byKey, addPinned, setPinned, isPinned, pinnedEntries, clear, count, totalOccurrences });
});
