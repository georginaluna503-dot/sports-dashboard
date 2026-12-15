/* ═══════════════════════════════════════════════════════════════════════
 * app-renderers.js — Public View & Chart Renderer Facade (UMD / Browser Global)
 *
 * Developer Notes:
 * - Composes the renderer domain modules and keeps the existing
 *   window.AppRenderers API unchanged.
 * - Shared host access lives in renderer-core.js. Domain modules:
 *   app-renderers-markets.js, app-renderers-scores.js,
 *   app-renderers-betbetter.js, app-renderers-lab.js,
 *   app-renderers-ledger.js.
 * - Load renderer-core.js and the domain modules before this file in
 *   index.html and Node test sandboxes.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(
      require("./renderer-core.js"),
      require("./app-renderers-markets.js"),
      require("./app-renderers-scores.js"),
      require("./app-renderers-betbetter.js"),
      require("./app-renderers-lab.js"),
      require("./app-renderers-ledger.js")
    );
  } else {
    root.AppRenderers = factory(
      root.RendererCore,
      root.AppRenderersMarkets,
      root.AppRenderersScores,
      root.AppRenderersBetBetter,
      root.AppRenderersLab,
      root.AppRenderersLedger
    );
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(core, markets, scores, betbetter, lab, ledger) {
  "use strict";

  function configure(host) {
    core.configure(host);
  }

  return Object.freeze({
    configure,
    isGameLive: scores.isGameLive,
    isGamePlayingSoon: scores.isGamePlayingSoon,
    renderMarketsTable: markets.renderMarketsTable,
    renderPropMarketPills: markets.renderPropMarketPills,
    renderPropsTable: markets.renderPropsTable,
    renderBetLedger: ledger.renderBetLedger,
    renderLiveScoresTab: scores.renderLiveScoresTab,
    renderCalendarTab: scores.renderCalendarTab,
    renderRecapAndStandingsTab: scores.renderRecapAndStandingsTab,
    renderGolfTab: scores.renderGolfTab,
    renderFuturesTab: scores.renderFuturesTab,
    renderBetBetterPage: betbetter.renderBetBetterPage,
    renderDataSourcesTab: lab.renderDataSourcesTab,
    renderBacktestPanel: lab.renderBacktestPanel,
    renderResearchAuditPanel: lab.renderResearchAuditPanel,
    renderLab: lab.renderLab,
    renderCharts: lab.renderCharts
  });
});
