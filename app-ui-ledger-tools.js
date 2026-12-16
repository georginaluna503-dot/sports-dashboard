/* ═══════════════════════════════════════════════════════════════════════
 * app-ui-ledger-tools.js — LedgerController Host Bridge (UMD)
 *
 * Developer Notes:
 * - Extracted from app-ui.js/app-ui-events-data.js. Owns the LedgerController
 *   reference and configures it once from narrow host dependencies.
 * - Returns init() and autoGradeBetLedger(); callers never hold the controller.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.AppUiLedgerTools = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createLedgerTools(ctx) {
    const {
      getState,
      ratingStore,
      isGameConcluded,
      impliedProb,
      canonicalPlayerKey,
      normalizePlayerStatKey,
      evaluateAllMatchups,
      findPropByIdAnyStore,
      saveDataCache,
      renderAll,
      renderBetLedger,
      downloadJsonFile,
      logTerminal,
      getEngineVersion
    } = ctx;

    const controller = (typeof window !== "undefined" && window.LedgerController) ? window.LedgerController : null;

    function init() {
      if (!controller) return;
      if (typeof controller.configure === "function") {
        controller.configure({
          getState,
          ratingStore,
          isGameConcluded,
          impliedProb,
          canonicalPlayerKey,
          canonicalPropMarketKey: normalizePlayerStatKey,
          evaluateAllMatchups,
          findPropByIdAnyStore,
          saveDataCache,
          renderAll,
          renderBetLedger,
          downloadJsonFile,
          logTerminal,
          getEngineVersion
        });
      }
      if (typeof controller.init === "function") controller.init();
    }

    function autoGradeBetLedger() {
      return controller ? controller.autoGradeBetLedger() : 0;
    }

    function recoverLedgerWal(options) {
      return controller && typeof controller.recoverLedgerWal === "function"
        ? controller.recoverLedgerWal(options) : 0;
    }

    return Object.freeze({ init, autoGradeBetLedger, recoverLedgerWal });
  }

  return Object.freeze({ createLedgerTools });
});
