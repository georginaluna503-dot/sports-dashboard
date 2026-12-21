/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-backup.js — Encrypted Backup Export, Persistent Storage & Status
 *
 * Developer Notes:
 * - Standalone UI module loaded after app-ui.js. Adds passphrase-encrypted
 *   dashboard backups (ledger, archive, snapshots, settings) without adding
 *   lines to the slim app-ui composition root.
 * - Encrypted imports ride the existing #backupFileInput listener in
 *   app-ui-events-io.js, which decrypts and verifies integrity before restore.
 * - Passphrases are read from the DOM only at export/import time.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root) {
  "use strict";

  let _initialized = false;

  function getState() {
    try { return (typeof window !== "undefined" && window.__QUANT_STATE__) || {}; } catch (_) { return {}; }
  }

  function getBackupCrypto() {
    try {
      return (typeof window !== "undefined" && window.BackupCrypto)
        || (typeof globalThis !== "undefined" && globalThis.BackupCrypto) || null;
    } catch (_) { return null; }
  }

  function getOddsArchive() {
    try {
      return (typeof window !== "undefined" && window.OddsArchive)
        || (typeof globalThis !== "undefined" && globalThis.OddsArchive) || null;
    } catch (_) { return null; }
  }

  function setText(id, text) {
    try {
      const el = typeof document !== "undefined" && document.getElementById ? document.getElementById(id) : null;
      if (el) el.textContent = text;
    } catch (_) {}
  }

  function setFeedback(text) { setText("dsSettingsFeedback", text); }

  function downloadJson(filename, payload) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    if (document.body && typeof document.body.appendChild === "function") document.body.appendChild(a);
    a.click();
    if (typeof a.remove === "function") a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 1000);
  }

  async function buildBackupPayload() {
    const state = getState();
    const payload = {
      schemaVersion: "1.4.0-quant",
      exportedAt: new Date().toISOString(),
      dataSettings: (({ sbrProxyToken, sportsdataverseToken, ...rest }) => rest)(state.dataSettings || {}),
      settings: state.settings || {},
      pregameSnapshots: state.pregameSnapshots || {},
      marketSteamHistory: state.marketSteamHistory || {},
      scores: Array.isArray(state.scores) ? state.scores.slice(-1500) : [],
      betBetterProps: Array.isArray(state.betBetterProps) ? state.betBetterProps : [],
      prizePicksProps: Array.isArray(state.props)
        ? state.props.filter(p => p && p.sportsbook === "PrizePicks") : [],
      betLedger: Array.isArray(state.betLedger) ? state.betLedger : []
    };
    const archive = getOddsArchive();
    if (archive && typeof archive.exportArchive === "function") {
      try {
        const exported = await archive.exportArchive();
        if (exported && typeof exported === "object") payload.oddsArchive = exported;
      } catch (_) {}
    }
    return payload;
  }

  async function requestPersistentStorage() {
    const nav = typeof navigator !== "undefined" ? navigator : null;
    const storage = nav && nav.storage ? nav.storage : null;
    if (!storage || typeof storage.persist !== "function") {
      setText("backupStorageStatus", "Persistent storage: unavailable in this browser.");
      return false;
    }
    try {
      let already = false;
      if (typeof storage.persisted === "function") {
        try { already = Boolean(await storage.persisted()); } catch (_) { already = false; }
      }
      const granted = already || Boolean(await storage.persist());
      setText("backupStorageStatus", granted
        ? "Persistent storage: granted. Browser storage is less likely to be evicted."
        : "Persistent storage: not granted. Browser may evict local data; export backups.");
      return granted;
    } catch (err) {
      setText("backupStorageStatus", `Persistent storage request failed: ${err && err.message ? err.message : err}`);
      return false;
    }
  }

  async function exportEncryptedBackup() {
    const BC = getBackupCrypto();
    if (!BC || typeof BC.encryptBackup !== "function") {
      setFeedback("Encrypted backup is unavailable: Web Crypto is not supported in this browser.");
      return null;
    }
    const passEl = typeof document !== "undefined" ? document.getElementById("backupPassphrase") : null;
    const passphrase = passEl && passEl.value ? String(passEl.value) : "";
    try {
      const payload = await buildBackupPayload();
      const envelope = await BC.encryptBackup(payload, passphrase);
      const dayTag = new Date().toISOString().slice(0, 10);
      const filename = `sports-analytics-backup-${dayTag}.enc.json`;
      downloadJson(filename, envelope);
      setFeedback(`Exported encrypted dashboard backup (${dayTag}).`);
      return envelope;
    } catch (err) {
      setFeedback(`Encrypted backup error: ${err && err.message ? err.message : err}`);
      return null;
    }
  }

  function init() {
    if (_initialized) return api;
    _initialized = true;
    try {
      const expBtn = document.getElementById("btnExportEncryptedBackup");
      if (expBtn && typeof expBtn.addEventListener === "function") {
        expBtn.addEventListener("click", () => { void exportEncryptedBackup(); });
      }
      const reqBtn = document.getElementById("btnRequestPersistentStorage");
      if (reqBtn && typeof reqBtn.addEventListener === "function") {
        reqBtn.addEventListener("click", () => { void requestPersistentStorage(); });
      }
    } catch (_) {}
    void requestPersistentStorage();
    return api;
  }

  const api = Object.freeze({
    init,
    buildBackupPayload,
    exportEncryptedBackup,
    requestPersistentStorage
  });
  if (typeof root !== "undefined" && root) root.AppUiBackup = api;
  if (typeof document !== "undefined") {
    try {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
      else init();
    } catch (_) { init(); }
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
