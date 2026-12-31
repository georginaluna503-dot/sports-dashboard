/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-events-io.js — Dataset, Backup & BetBetter Import Listeners (UMD)
 *
 * Developer Notes:
 * - Binds ESPN dataset import/export, dashboard backup import/export and
 *   BetBetter JSON import/clear listeners.
 * ═══════════════════════════════════════════════════════════════════════ */
// @ts-check
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiEventsIo = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  function createIoBindings(ctx) {
    const {
      BETBETTER_LEAGUES,
      cacheStore,
      dedupePropsList,
      downloadJsonFile,
      evaluateAllProps,
      extractBetBetterArray,
      logTerminal,
      mergeImportedGamesIntoScores,
      mergeKnownSettings,
      parseBetBetterProps,
      propsStore,
      refreshAllTrackedPlayers,
      renderAll,
      renderProviderSyncBadge,
      runEspnCalibration,
      runEspnWalkForwardBacktest,
      saveDataCache,
      scoresStore,
      state,
      syncDataSettingsForm
    } = ctx;

    function bindEvents() {
      document.getElementById("btnImportBacktestDataset")?.addEventListener("click", () => {
        document.getElementById("btDatasetFileInput")?.click();
      });

      document.getElementById("btDatasetFileInput")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        try {
          const raw = JSON.parse(await file.text());
          const games = Array.isArray(raw) ? raw : (Array.isArray(raw?.games) ? raw.games : []);
          if (!games.length) {
            logTerminal("WARN", `${file.name}: no games array found in backtest dataset JSON.`, "warn");
            return;
          }
          mergeImportedGamesIntoScores(games);
          const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
          cacheStore.setBacktestResults(runEspnWalkForwardBacktest(games, minEdge));
          runEspnCalibration({ log: true });
          evaluateAllProps();
          saveDataCache();
          renderAll();
          logTerminal("BACKTEST", `Imported historical dataset (${games.length} games from ${file.name}).`);
        } catch (err) {
          logTerminal("WARN", `Dataset import error: ${err?.message || err}`, "warn");
        } finally {
          e.target.value = "";
        }
      });
      document.getElementById("btnExportBacktestDataset")?.addEventListener("click", () => {
        const games = scoresStore.getScores().filter(g => /ESPN/i.test(String(g.source || "")));
        if (!games.length) {
          logTerminal("WARN", "No ESPN games loaded yet. Run ESPN Backtest, Refresh ESPN, or import a dataset first.", "warn");
          return;
        }
        const dayTag = new Date().toISOString().slice(0, 10);
        downloadJsonFile(`espn-historical-dataset-${dayTag}.json`, {
          schemaVersion: "1.4.0-quant",
          exportedAt: new Date().toISOString(),
          source: "ESPN",
          games
        });
                logTerminal("EXPORT", `Exported ${games.length} historical/slate ESPN games to JSON.`);
      });
            const getDataFeeds = () => (typeof window !== "undefined" ? window.DataFeeds : null);
      const saveTextFile = (name, text, mime) => {
        try {
          if (typeof Blob === "function" && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
            const url = URL.createObjectURL(new Blob([text], { type: mime }));
            const a = document.createElement("a");
            a.href = url; a.download = name; a.click();
            setTimeout(() => { try { URL.revokeObjectURL(url); } catch (_) {} }, 0);
            return true;
          }
        } catch (_) {}
        downloadJsonFile(name, text);
        return true;
      };
      const exportClv = async (format) => {
        const df = getDataFeeds();
        if (!df || typeof df.exportClvArchive !== "function") { logTerminal("WARN", "CLV archive export is unavailable.", "warn"); return; }
        try {
          const text = await df.exportClvArchive(format);
          const dayTag = new Date().toISOString().slice(0, 10);
          const isNd = format === "ndjson";
          const name = `clv-archive-${dayTag}.${isNd ? "ndjson" : "json"}`;
          saveTextFile(name, text || (isNd ? "" : "[]"), isNd ? "application/x-ndjson" : "application/json");
          const rows = isNd ? String(text || "").split(/\r?\n/).filter(Boolean).length : (() => { try { return JSON.parse(text || "[]").length; } catch (_) { return 0; } })();
          logTerminal("EXPORT", `Exported ${rows} CLV archive rows (${name}).`);
        } catch (err) { logTerminal("WARN", `CLV archive export error: ${err?.message || err}`, "warn"); }
      };
      document.getElementById("btnExportClvArchive")?.addEventListener("click", () => { void exportClv("json"); });
      document.getElementById("btnExportClvArchiveNdjson")?.addEventListener("click", () => { void exportClv("ndjson"); });
      document.getElementById("btnImportClvArchive")?.addEventListener("click", () => {
        document.getElementById("clvArchiveFileInput")?.click();
      });
      document.getElementById("clvArchiveFileInput")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const df = getDataFeeds();
        if (!df || typeof df.importClvArchive !== "function") { logTerminal("WARN", "CLV archive import is unavailable.", "warn"); return; }
        try {
          const res = await df.importClvArchive(await file.text());
          if (typeof df.flushClvArchive === "function") await df.flushClvArchive();
          logTerminal("IMPORT", `Imported ${res.imported || 0} CLV rows (${res.skipped || 0} skipped) from ${file.name}.`);
          renderAll();
        } catch (err) { logTerminal("WARN", `CLV archive import error: ${err?.message || err}`, "warn"); }
        finally { e.target.value = ""; }
      });
      document.getElementById("btnExportDashboardBackup")?.addEventListener("click", () => {
        const dayTag = new Date().toISOString().slice(0, 10);
        const raw = {
          schemaVersion: "1.4.0-quant",
          exportedAt: new Date().toISOString(),
          dataSettings: (({ sbrProxyToken, sportsdataverseToken, ...rest }) => rest)(state.dataSettings || {}),
          settings: state.settings,
          pregameSnapshots: cacheStore.getPregameSnapshots(), marketSteamHistory: state.marketSteamHistory || {},
          scores: scoresStore.getScores().slice(-1500),
          betBetterProps: propsStore.getBetBetterProps(),
          prizePicksProps: propsStore.getProps().filter(p => p.sportsbook === "PrizePicks"),
          betLedger: cacheStore.getBetLedger()
        };
        const BC = typeof window !== "undefined" ? window.BackupCrypto : null; const backup = BC && BC.attachIntegrity ? BC.attachIntegrity(raw) : raw;
        downloadJsonFile(`sports-analytics-backup-${dayTag}.json`, backup);
        const fb = document.getElementById("dsSettingsFeedback");
        if (fb) fb.textContent = `Exported dashboard backup JSON (${dayTag}).`;
        logTerminal("EXPORT", `Exported dashboard backup JSON (${Object.keys(backup.pregameSnapshots).length} snapshots).`);
      });
      document.getElementById("btnImportDashboardBackup")?.addEventListener("click", () => {
        document.getElementById("backupFileInput")?.click();
      });
      document.getElementById("backupFileInput")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const fb = document.getElementById("dsSettingsFeedback"); let restoreEncrypted = false;
        try {
          const rawParsed = JSON.parse(await file.text());
          if (!rawParsed || typeof rawParsed !== "object") throw new Error("Expected backup JSON object");
          const BC = typeof window !== "undefined" ? window.BackupCrypto : null; let parsed = rawParsed;
          if (!BC && rawParsed.format === "sports-dashboard-encrypted-backup-v1") throw new Error("Encrypted backup support is unavailable.");
          if (BC && BC.isEncryptedBackup && BC.isEncryptedBackup(rawParsed)) {
            const passEl = document.getElementById("backupPassphrase");
            const pass = passEl && passEl.value ? String(passEl.value) : "";
            if (!pass) throw new Error("Enter the backup passphrase before importing an encrypted backup.");
            parsed = await BC.decryptBackup(rawParsed, pass);
            restoreEncrypted = true;
          } else if (BC && BC.verifyPlainBackup) {
            const integrity = await BC.verifyPlainBackup(parsed);
            if (!integrity || !integrity.ok) throw new Error((integrity && integrity.error) || "Backup integrity check failed.");
          }
          if (parsed.dataSettings && typeof parsed.dataSettings === "object") {
            mergeKnownSettings(state.dataSettings, parsed.dataSettings, ["sbrProxyToken", "sbrWorkerUrl", "sbrProxyUrl", "sportsdataverseToken", "sportsdataverseUrl", "sportsdataverseFallbackUrl"]);
            syncDataSettingsForm();
          }
          const importedSettings = (parsed.settings && typeof parsed.settings === "object")
            ? parsed.settings
            : (parsed.modelParams && typeof parsed.modelParams === "object" ? parsed.modelParams : null);
          if (importedSettings) {
            mergeKnownSettings(state.settings, importedSettings);
          }
          const importedSnaps = (parsed.pregameSnapshots && typeof parsed.pregameSnapshots === "object")
            ? parsed.pregameSnapshots
            : (parsed.clientOddsSnapshots && typeof parsed.clientOddsSnapshots === "object" ? parsed.clientOddsSnapshots : null);
          if (importedSnaps) cacheStore.setPregameSnapshots({ ...(cacheStore.getPregameSnapshots() || {}), ...importedSnaps });
          if (parsed.marketSteamHistory && typeof parsed.marketSteamHistory === "object") state.marketSteamHistory = { ...(state.marketSteamHistory || {}), ...parsed.marketSteamHistory };
          if (Array.isArray(parsed.scores) && parsed.scores.length) {
            mergeImportedGamesIntoScores(parsed.scores);
          }
          if (Array.isArray(parsed.espnHistoricalDataset?.games) && parsed.espnHistoricalDataset.games.length) {
            mergeImportedGamesIntoScores(parsed.espnHistoricalDataset.games);
            const minEdge = Number(document.getElementById("selectBacktestMinEdge")?.value || 2);
            cacheStore.setBacktestResults(runEspnWalkForwardBacktest(parsed.espnHistoricalDataset.games, minEdge));
          }

          if (Array.isArray(parsed.betBetterProps) && parsed.betBetterProps.length) {
            propsStore.setBetBetterProps(dedupePropsList([...parsed.betBetterProps, ...propsStore.getBetBetterProps()]).slice(0, 5000));
            propsStore.setProps(dedupePropsList([...propsStore.getProps().filter(p => p.sportsbook !== "BetBetter"), ...propsStore.getBetBetterProps()]));
          }
          if (Array.isArray(parsed.prizePicksProps) && parsed.prizePicksProps.length) {
            propsStore.setProps(dedupePropsList([...parsed.prizePicksProps, ...propsStore.getProps()]));
          }
          if (Array.isArray(parsed.betLedger) && parsed.betLedger.length) {
            cacheStore.setBetLedger(parsed.betLedger);
          }
          try { if (parsed.oddsArchive) window.OddsArchive?.importArchive?.(parsed.oddsArchive); } catch (_) {}
          evaluateAllProps();
          saveDataCache();
          renderAll();
          if (restoreEncrypted) { const pe = document.getElementById("backupPassphrase"); if (pe) pe.value = ""; } if (fb) fb.textContent = `Imported backup from ${file.name}.`;
          logTerminal("IMPORT", `Restored dashboard backup from ${file.name}.`);
        } catch (err) {
          if (fb) fb.textContent = `Backup import error: ${err?.message || err}`;
          logTerminal("WARN", `Backup import error: ${err?.message || err}`, "warn");
        } finally {
          e.target.value = "";
        }
      });

      async function ingestBetBetterPropsJson(rawInput, leaguePath) {
        const fb = document.getElementById("bbImportFeedback");
        try {
          const parsedJson = typeof rawInput === "string" ? JSON.parse(rawInput) : rawInput;
          const arr = extractBetBetterArray(parsedJson);
          if (!arr.length) {
            if (fb) fb.textContent = "Valid JSON, but no picks/props array found (expected { picks: [...] }).";
            return 0;
          }
          const cfg = BETBETTER_LEAGUES.find(l => l.path === leaguePath) || { path: leaguePath || "soccer/epl", sportCat: String(leaguePath || "").startsWith("soccer") ? "soccer" : "basketball", league: String(leaguePath || "EPL").split("/").pop().toUpperCase() };
          const parsed = parseBetBetterProps(arr, { ...cfg, imported: true });
          if (!parsed.length) {
            if (fb) fb.textContent = "No valid BetBetter prop picks could be parsed.";
            return 0;
          }
          propsStore.setBetBetterProps(dedupePropsList([...parsed, ...propsStore.getBetBetterProps()]).slice(0, 5000));
          const nonBbProps = propsStore.getProps().filter(p => p.sportsbook !== "BetBetter");
          propsStore.setProps(dedupePropsList([...nonBbProps, ...propsStore.getBetBetterProps()]));
          if (state.dataSettings.enableEspnStats) {
            await refreshAllTrackedPlayers(parsed, 24, false).catch(() => {});
          }
          evaluateAllProps();
          saveDataCache();
          renderProviderSyncBadge();
          renderAll();
          if (fb) fb.textContent = `Imported ${parsed.length} BetBetter props into BetBetter page!`;
          logTerminal("PARSE", `Imported ${parsed.length} BetBetter props (${cfg.league}) into BetBetter page.`);
          return parsed.length;
        } catch (err) {
          if (fb) fb.textContent = `Invalid JSON: ${err.message}`;
          return 0;
        }
      }

      document.getElementById("btnToggleBbImport")?.addEventListener("click", () => {
        document.getElementById("bbImportPanel")?.classList.toggle("hidden");
      });
      document.getElementById("btnImportBbProps")?.addEventListener("click", async () => {
        const txt = document.getElementById("bbPropsJsonInput")?.value?.trim();
        const lg = document.getElementById("bbImportLeague")?.value || "soccer/epl";
        if (!txt) {
          const fb = document.getElementById("bbImportFeedback");
          if (fb) fb.textContent = "Paste BetBetter JSON ({ picks: [...] }) or choose a JSON file first.";
          return;
        }
        await ingestBetBetterPropsJson(txt, lg);
      });
      document.getElementById("bbPropsFileInput")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const fb = document.getElementById("bbImportFeedback");
        try {
          const txt = await file.text();
          const area = document.getElementById("bbPropsJsonInput");
          if (area) area.value = txt;
          const lg = document.getElementById("bbImportLeague")?.value || "soccer/epl";
          await ingestBetBetterPropsJson(txt, lg);
        } catch (err) {
          if (fb) fb.textContent = `File read error: ${err?.message || err}`;
        } finally {
          e.target.value = "";
        }
      });
      document.getElementById("btnClearBbImported")?.addEventListener("click", () => {
        propsStore.setBetBetterProps([]);
        propsStore.setProps(propsStore.getProps().filter(p => p.sportsbook !== "BetBetter"));
        saveDataCache();
        renderProviderSyncBadge();
        renderAll();
        const fb = document.getElementById("bbImportFeedback");
        if (fb) fb.textContent = "Cleared BetBetter props.";
      });
    }

    return Object.freeze({ bindEvents });
  }

  return Object.freeze({ createIoBindings });
});
