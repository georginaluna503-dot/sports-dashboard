/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-events-data.js — Data Settings, Modal & PrizePicks Listeners (UMD)
 *
 * Developer Notes:
 * - Binds data settings, odds/prop/PP modal, table sorting and window error listeners.
 * - Receives live state, modal elements and active-game accessors through narrow deps.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiEventsData = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createDataBindings(ctx) {
    const {
      applyDashboardLanguage, autoRefreshStore, clamp, evaluateAllProps, getActiveOddsModalGameId,
      ingestPrizePicksRaw, logTerminal, oddsModal, openOddsModalForGameId, openPropModalById, ppModal, propModal,
      propsStore, ratingStore, refreshAllTrackedPlayers, refreshEspnSinglePlayer, renderAll, renderPropsTable, runEspnCalibration,
      queueSecretPersistence, saveDataCache, scheduleAutoRefresh, setActiveOddsModalGameId, state, syncDataSettingsForm,
    } = ctx;
    const defaultMcTrials = Number(window.SportModels?.DEFAULT_MC_TRIALS) || 450;

    function bindEvents() {
      syncDataSettingsForm();
      const sbrTokenInput = document.getElementById("dsSbrToken");
      const sbrTokenToggle = document.getElementById("btnToggleSbrToken");
      const setSbrTokenVisible = (visible) => {
        if (sbrTokenInput) sbrTokenInput.type = visible ? "text" : "password";
        if (sbrTokenToggle) sbrTokenToggle.textContent = visible ? "Hide" : "Show";
      };
      sbrTokenToggle?.addEventListener("click", () => {
        setSbrTokenVisible(sbrTokenInput?.type !== "text");
      });
      document.getElementById("btnCopySbrToken")?.addEventListener("click", async () => {
        const value = String(sbrTokenInput?.value || "").trim();
        const fb = document.getElementById("dsSettingsFeedback");
        if (!value) { if (fb) fb.textContent = "No SBR token to copy."; return; }
        try {
          if (!window.navigator?.clipboard?.writeText) throw new Error("clipboard unavailable");
          await window.navigator.clipboard.writeText(value);
          if (fb) fb.textContent = "SBR token copied to clipboard.";
        } catch (_) {
          try { sbrTokenInput?.select?.(); } catch (_) {}
          if (fb) fb.textContent = "Clipboard blocked. Token selected; copy it manually.";
        }
      });

      document.getElementById("btnSaveDataSettings")?.addEventListener("click", async () => {
        const numVal = (id, def) => { const v = Number(document.getElementById(id)?.value); return Number.isFinite(v) ? v : def; };
        const chkVal = (id) => Boolean(document.getElementById(id)?.checked);
        const urlVal = (id, def) => { const raw = String(document.getElementById(id)?.value || "").trim().replace(/\/+$/, ""); return raw || def; };
        const allowedUrl = (raw) => { try { const u = new URL(String(raw || "").trim()); if (u.protocol === "https:") return true; return u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"); } catch (_) { return false; } };
        const sbrDefaultWorker = window.SbrOdds?.WORKER_DEFAULT_URL || "https://sportsdata-render-worker.onrender.com";
        const sbrDefaultProxy = `${sbrDefaultWorker.replace(/\/+$/, "")}/sbr`, sbrDefaultEndpoint = window.SbrOdds?.DEFAULT_ENDPOINT || "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service";
        const rawProxy = String(document.getElementById("dsSbrProxyUrl")?.value || "").trim().replace(/\/+$/, "");
        const sbrEndpointVal = urlVal("dsSbrEndpoint", sbrDefaultEndpoint), sbrWorkerVal = urlVal("dsSbrWorkerUrl", sbrDefaultWorker);
        const sbrProxyVal = (!rawProxy || /sportsdata-sharp-feed\.georginaluna503\.workers\.dev/i.test(rawProxy)) ? sbrDefaultProxy : rawProxy;
        if (![sbrEndpointVal, sbrWorkerVal, sbrProxyVal].every(allowedUrl)) { const fb = document.getElementById("dsSettingsFeedback"); if (fb) fb.textContent = "SBR URLs must use https:// (localhost or 127.0.0.1 allowed for local dev). Settings were not saved."; return; }
        Object.assign(state.dataSettings, {
          enableEspnSite: chkVal("dsEnableEspnSite"),
          enableEspnCore: chkVal("dsEnableEspnCore"),
          enableEspnStats: chkVal("dsEnableEspnStats"),
          enableBetBetter: chkVal("dsEnableBetBetter"),
          enablePrizePicks: chkVal("dsEnablePrizePicks"),
          enableSbr: chkVal("dsEnableSbr"),
          enableSharpFeed: chkVal("dsEnableSharpFeed"),
          cacheTtlMin: clamp(numVal("dsCacheTtlMin", 15), 1, 240),
          autoRefreshSec: clamp(numVal("dsAutoRefreshSec", 60), 15, 600),
          espnLookbackDays: clamp(numVal("dsLookbackDays", 3), 1, 7),
          espnUpcomingDays: clamp(numVal("dsUpcomingDays", 7), 1, 14),
          maxConcurrency: clamp(numVal("dsConcurrency", 6), 2, 12),
          requestTimeoutMs: clamp(numVal("dsTimeoutMs", 12000), 2000, 15000),
          minEvPct: clamp(numVal("dsMinEvPct", 1.5), 0, 20),
          minWinProbPct: clamp(numVal("dsMinProbPct", 52.5), 50, 80),
          strongHitRatePct: clamp(numVal("dsStrongHitPct", 60), 50, 90),
          mcTrials: clamp(numVal("dsMcTrials", defaultMcTrials), 100, 2000),
          betBetterBaseUrl: String(document.getElementById("dsBetBetterUrl")?.value || "https://betbetter.world").trim(),
          corsProxyUrl: String(document.getElementById("dsCorsProxyUrl")?.value || "").trim(),
          sbrEndpoint: sbrEndpointVal, sbrWorkerUrl: sbrWorkerVal, sbrProxyUrl: sbrProxyVal, sbrProxyToken: String(document.getElementById("dsSbrToken")?.value || "").trim(), sharpFeedUrl: String(document.getElementById("dsSharpFeedUrl")?.value || "").trim(),
          enableSportsdataverse: chkVal("dsEnableSportsdataverse"), sportsdataverseUrl: String(document.getElementById("dsSportsdataverseUrl")?.value || "").trim(), sportsdataverseFallbackUrl: String(document.getElementById("dsSportsdataverseFallbackUrl")?.value || "").trim(), sportsdataverseToken: String(document.getElementById("dsSportsdataverseToken")?.value || "").trim()
        });
        const secretsSaved = typeof queueSecretPersistence === "function" ? await queueSecretPersistence({ unlockTyped: true }) : true;
        if (typeof syncDataSettingsForm === "function") syncDataSettingsForm();
        if (autoRefreshStore.getAutoRefreshOn()) scheduleAutoRefresh();
        evaluateAllProps(); saveDataCache(); renderAll();
        const fb = document.getElementById("dsSettingsFeedback");
        if (fb) fb.textContent = secretsSaved === false ? "Settings applied, but a token could not be saved in this browser. Check storage space and click Save & Apply again." : `Settings saved & applied at ${new Date().toLocaleTimeString()}.`;
      });

      document.getElementById("btnResetDataSettings")?.addEventListener("click", () => {
        // Keep the SBR and Sportsdataverse tokens so the user does not need to paste them again.
        const retainedSbrToken = String(state.dataSettings?.sbrProxyToken || "").trim();
        const retainedDvToken = String(state.dataSettings?.sportsdataverseToken || "").trim();
        Object.assign(state.dataSettings, {
          enableEspnSite: true, enableEspnCore: true, enableEspnStats: true, enableBetBetter: true, enablePrizePicks: true, enableSbr: true, enableSharpFeed: true,
          cacheTtlMin: 15, autoRefreshSec: 60, espnLookbackDays: 3, espnUpcomingDays: 7, maxConcurrency: 6,
          requestTimeoutMs: 12000, minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: defaultMcTrials, betBetterBaseUrl: "https://betbetter.world", corsProxyUrl: "", sbrEndpoint: (window.SbrOdds?.DEFAULT_ENDPOINT || "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service"), sbrWorkerUrl: (window.SbrOdds?.WORKER_DEFAULT_URL || "https://sportsdata-render-worker.onrender.com"), sbrProxyUrl: "https://sportsdata-render-worker.onrender.com/sbr", sbrProxyToken: retainedSbrToken, sharpFeedUrl: (window.__NEON_CONFIG__ && window.__NEON_CONFIG__.sharpfeedUrl) || "https://br-damp-sun-bngcps21-sharpfeed.compute.c-10.us-east-2.aws.neon.tech",
          enableSportsdataverse: true, sportsdataverseUrl: (window.__NEON_CONFIG__ && window.__NEON_CONFIG__.sportsdataverseUrl) || "https://br-damp-sun-bngcps21-sportsdataverse.compute.c-10.us-east-2.aws.neon.tech", sportsdataverseFallbackUrl: "https://sportsdataverse-py.georginaluna503.workers.dev", sportsdataverseToken: retainedDvToken
        });
        state.dataverseClvSample = null;
        if (state.providerSync) { state.providerSync.sportsdataverse = { status: "idle", detail: "Idle · snapshot first" }; state.providerSync.sharpFeed = { status: "idle", detail: "Neon Sharp Feed" }; }
        syncDataSettingsForm();
        if (autoRefreshStore.getAutoRefreshOn()) scheduleAutoRefresh();
        evaluateAllProps();
        saveDataCache();
        renderAll();
        const fb = document.getElementById("dsSettingsFeedback");
        if (fb) fb.textContent = "Data settings reset to defaults.";
      });

      document.getElementById("btnRecalibrateAllEspn")?.addEventListener("click", async () => {
        const fb = document.getElementById("dsSettingsFeedback");
        if (fb) fb.textContent = "Calibrating BetBetter & Imported Props with ESPN data and stats...";
        runEspnCalibration({ log: true });
        if (state.dataSettings.enableEspnStats) {
          await refreshAllTrackedPlayers(propsStore.getProps(), 30, false).catch(() => {});
          await refreshAllTrackedPlayers(propsStore.getBetBetterProps(), 30, false).catch(() => {});
        }
        evaluateAllProps();
        saveDataCache();
        renderAll();
        if (fb) fb.textContent = `ESPN calibration complete (${ratingStore.playerStats.size} player profiles).`;
      });

      document.getElementById("oddsModalBody")?.addEventListener("click", e => {
        const th = e.target.closest("#oddsModalThead th[data-sort-col]");
        if (!th || !getActiveOddsModalGameId()) return;
        const col = th.dataset.sortCol;
        const cur = state.tableSort.oddsModal;
        if (cur.col === col) cur.dir = cur.dir === "asc" ? "desc" : "asc";
        else { cur.col = col; cur.dir = col === "book" ? "asc" : "desc"; }
        openOddsModalForGameId(getActiveOddsModalGameId());
      });
    ["marketsTableBody", "topProbableMoneylinesBody", "topProbableSpreadsBody", "espnOddsTableBody", "calendarGridContainer", "matchRecapContainer"].forEach(cid => {
        document.getElementById(cid)?.addEventListener("click", e => {
          // LedgerController owns the + Log buttons; do not also open a modal.
          if (e.target.closest(".btn-log-market")) return;
          const whyMarket = e.target.closest(".btn-explain-market");
          if (whyMarket && whyMarket.dataset.explainGameId) {
            e.stopPropagation();
            window.AppUiIntel?.showExplain?.("market", whyMarket.dataset.explainGameId);
            return;
          }
          const whyProp = e.target.closest(".btn-explain-prop");
          if (whyProp && whyProp.dataset.explainPropId) {
            e.stopPropagation();
            window.AppUiIntel?.showExplain?.("prop", whyProp.dataset.explainPropId);
            return;
          }
          const infoBtn = e.target.closest(".btn-game-info");
          if (infoBtn && infoBtn.dataset.infoGameId) {
            e.stopPropagation();
            openOddsModalForGameId(infoBtn.dataset.infoGameId);
            return;
          }
          const row = e.target.closest(".market-row, .odds-row");
          if (row && row.dataset.gameId) openOddsModalForGameId(row.dataset.gameId);
        });
      });
      document.getElementById("dashboardComplianceFooter")?.addEventListener("click", e => {
        if (e.target.closest("#btnOpenComplianceSources")) {
          state.activeTab = "sources";
          renderAll();
          document.getElementById("complianceCreditsSection")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
      document.getElementById("btnCloseOddsModal")?.addEventListener("click", () => { setActiveOddsModalGameId(null); oddsModal.classList.add("hidden"); oddsModal.classList.remove("flex"); });

      // Virtualized Prop Table scroll listener (throttled via requestAnimationFrame)
      let _propsScrollRaf = false;
      document.getElementById("propsVirtualScrollWrap")?.addEventListener("scroll", () => {
        if (_propsScrollRaf || state.activeTab !== "props") return;
        _propsScrollRaf = true;
        const raf = typeof requestAnimationFrame === "function" ? requestAnimationFrame : (fn) => setTimeout(fn, 16);
        raf(() => {
          _propsScrollRaf = false;
          if (Array.isArray(state._lastFilteredProps)) renderPropsTable(state._lastFilteredProps);
        });
      });

      document.getElementById("propsTableBody").addEventListener("click", async e => {
        // Group by Match accordion toggle.
        const groupToggle = e.target.closest("[data-prop-group-toggle]");
        if (groupToggle) { e.stopPropagation(); const gk = groupToggle.dataset.propGroupToggle || ""; if (!(state._propGroupExpanded instanceof Set)) state._propGroupExpanded = new Set(); if (state._propGroupExpanded.has(gk)) state._propGroupExpanded.delete(gk); else state._propGroupExpanded.add(gk); renderAll(); return; }
        // LedgerController owns the + Log buttons; do not also open a modal.
        if (e.target.closest(".btn-log-prop")) return;
        const whyProp = e.target.closest(".btn-explain-prop");
        if (whyProp && whyProp.dataset.explainPropId) { e.stopPropagation(); window.AppUiIntel?.showExplain?.("prop", whyProp.dataset.explainPropId); return; }
        const whyMarket = e.target.closest(".btn-explain-market");
        if (whyMarket && whyMarket.dataset.explainGameId) { e.stopPropagation(); window.AppUiIntel?.showExplain?.("market", whyMarket.dataset.explainGameId); return; }
        if (e.target.closest("#btnResetPropFilters")) {
          state.sportCat = "all"; state.leagueFilter = "ALL";
          state.filters.propSignal = "ALL"; state.filters.propMarket = "ALL"; state.filters.propBook = "ALL"; state.filters.propSearch = ""; state.filters.propPaperMode = true; state.filters.propQueue = "PLAYABLE";
          state.filters.propEvent = "ALL"; state.filters.propTeam = "ALL"; state.filters.propOdds = "ALL"; state.filters.propGroup = "none"; state.filters.propTier = "ALL";
          { const evS = document.getElementById("filterPropEvent"); if (evS) evS.value = "ALL"; const tmS = document.getElementById("filterPropTeam"); if (tmS) tmS.value = "ALL";  }
          { const chkPaperReset = document.getElementById("chkPropPaperMode"); if (chkPaperReset) chkPaperReset.checked = true; document.getElementById("filterPropSignal").value = "ALL"; const qSel = document.getElementById("filterPropQueue"); if (qSel) qSel.value = "PLAYABLE"; }
          document.getElementById("filterPropBook").value = "ALL"; document.getElementById("searchProps").value = "";
          state.propsPage = 1;
          renderAll();
          return;
        }
        const statusBtn = e.target.closest(".btn-espn-status");
        if (statusBtn) {
          e.stopPropagation();
          statusBtn.textContent = "Syncing...";
          await refreshEspnSinglePlayer(statusBtn.dataset.espnPlayer, statusBtn.dataset.espnSport, statusBtn.dataset.espnLeague, statusBtn.dataset.espnTeam, statusBtn.dataset.espnAthleteId);
          evaluateAllProps(); saveDataCache(); renderAll(); return;
        }
        const infoBtn = e.target.closest(".btn-prop-info");
        if (infoBtn && infoBtn.dataset.infoPropId) {
          e.stopPropagation();
          openPropModalById(infoBtn.dataset.infoPropId);
          return;
        }
        const row = e.target.closest(".prop-row"); if (!row) return;
        openPropModalById(row.dataset.propId);
      });
      document.getElementById("btnClosePropModal").addEventListener("click", () => { propModal.classList.add("hidden"); propModal.classList.remove("flex"); });

      // PrizePicks Modal, Loading Bar & Hide Controls

      document.getElementById("btnOpenPrizePicks").addEventListener("click", () => {
        ppModal.classList.remove("hidden"); ppModal.classList.add("flex");
        document.getElementById("ppFloatingProgress")?.classList.add("hidden");
        applyDashboardLanguage(state.lang);
      });
      document.getElementById("btnClosePpModal").addEventListener("click", () => {
        ppModal.classList.add("hidden"); ppModal.classList.remove("flex");
      });
      document.getElementById("btnHidePpModal").addEventListener("click", () => {
        ppModal.classList.add("hidden"); ppModal.classList.remove("flex");
        const pct = document.getElementById("ppProgressPct")?.textContent || "";
        if (!state.ppImportHideBar && pct && pct !== "0%" && pct !== "100%") {
          document.getElementById("ppFloatingProgress")?.classList.remove("hidden");
        }
      });
      document.getElementById("btnHidePpProgress").addEventListener("click", () => {
        state.ppImportHideBar = true;
        document.getElementById("ppProgressWrap")?.classList.add("hidden");
      });
      document.getElementById("btnHidePpFloat").addEventListener("click", () => {
        state.ppImportHideBar = true;
        document.getElementById("ppFloatingProgress")?.classList.add("hidden");
      });
      document.getElementById("btnShowPpModal").addEventListener("click", () => {
        document.getElementById("ppFloatingProgress")?.classList.add("hidden");
        ppModal.classList.remove("hidden"); ppModal.classList.add("flex");
        applyDashboardLanguage(state.lang);
      });
      document.getElementById("ppFileInput")?.addEventListener("change", async (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        const fb = document.getElementById("ppFeedback");
        try {
          const text = await file.text();
          await ingestPrizePicksRaw(JSON.parse(text), `File (${file.name})`);
        } catch (err) {
          if (fb) fb.textContent = `File parse error: ${err?.message || err}`;
        } finally {
          e.target.value = "";
        }
      });
      document.getElementById("btnParsePrizePicksJson").addEventListener("click", async () => {
        const raw = document.getElementById("ppRawJson").value.trim();
        const fb = document.getElementById("ppFeedback");
        if (!raw) { fb.textContent = "Paste PrizePicks JSON first."; return; }
        try {
          await ingestPrizePicksRaw(JSON.parse(raw), "Pasted JSON");
        } catch (err) {
          fb.textContent = `Invalid JSON: ${err.message}`;
        }
      });

      [oddsModal, propModal, ppModal].forEach(m => {
        m.addEventListener("click", e => { if (e.target === m) { if (m === oddsModal) setActiveOddsModalGameId(null); m.classList.add("hidden"); m.classList.remove("flex"); } });
      });
      document.addEventListener("keydown", e => {
        if (e.key === "Escape") { setActiveOddsModalGameId(null); [oddsModal, propModal, ppModal].forEach(m => { m.classList.add("hidden"); m.classList.remove("flex"); }); }
      });


      if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
        window.addEventListener("error", (ev) => {
          try { logTerminal("WARN", `Runtime error: ${ev?.message || "Unknown error"}`, "warn"); } catch (_) {}
        });
        window.addEventListener("unhandledrejection", (ev) => {
          try { logTerminal("WARN", `Async error: ${ev?.reason?.message || ev?.reason || "Unhandled rejection"}`, "warn"); } catch (_) {}
        });
      }
    }

    return Object.freeze({ bindEvents });
  }

  return Object.freeze({ createDataBindings });
});
