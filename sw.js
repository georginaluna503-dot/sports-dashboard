// @ts-check
/* Lightweight PWA Service Worker — Offline Shell, Vendor & Font Cache */
const CACHE_NAME = "quant-sports-v1.26.0";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./vendor/tailwind-3.4.17.js",
  "./vendor/chart.umd.min.js",
  "./kelly-optimizer.js",
  "./import-export.js",
  "./sport-models.js",
  "./calibration.js",
  "./stats-utils.js?v=1.26.0",
  "./sharp-clv-evaluator.js?v=1.26.0",
  "./prop-calibration.js?v=1.26.0",
  "./ml-ratings.js",
  "./engine-math.js",
  "./sim-tennis.js",
  "./engine-soccer.js",
  "./sim-models.js",
  "./betting-math.js",
  "./backtest-report.js?v=1.26.0",
  "./uncertainty.js?v=1.26.0",
  "./prop-correlations.js?v=1.26.0",
  "./archive-analytics.js?v=1.26.0",
  "./model-governance.js?v=1.26.0",
  "./live-edge.js?v=1.26.0",
  "./pick-attribution.js?v=1.26.0",
  "./watchlist-alerts.js?v=1.26.0",
  "./odds-archive-utils.js?v=1.26.0",
  "./odds-archive-store.js?v=1.26.0",
  "./engine-features.js",
  "./engine-prop-distributions.js",
  "./engine-simulation.js",
  "./engine-golf.js",
  "./engine-props.js?v=1.26.0",
  "./market-integrity.js?v=1.26.0",
  "./engine-evaluation.js?v=1.26.0",
  "./quant-engine.js?v=1.26.0",
  "./quant-worker-client.js?v=1.26.0",
  "./espn-historical-odds.js?v=1.26.0",
  "./sbr-odds.js?v=1.26.0",
  "./sharp-feed.js?v=1.26.0",
  "./sportsdataverse.js?v=1.26.0",
  "./data-feeds.js?v=1.26.0",
  "./odds-archive.js?v=1.26.0",
  "./compliance-credits.js",
  "./backtest-harness.js?v=1.26.0",
  "./research-audit.js?v=1.26.0",
  "./forward-test.js?v=1.26.0",
  "./renderer-core.js?v=1.26.0",
  "./market-display.js?v=1.26.0",
  "./app-renderers-markets.js?v=1.26.0",
  "./app-renderers-scores.js",
  "./app-renderers-betbetter.js",
  "./app-renderers-lab.js?v=1.26.0",
  "./app-renderers-ledger.js?v=1.26.0",
  "./app-renderers-intel.js?v=1.26.0",
  "./app-renderers.js",
  "./prosumer-visuals.js",
  "./dashboard-i18n.js",
  "./backup-crypto.js?v=1.26.0",
  "./ledger-risk-gate.js?v=1.26.0",
  "./ledger-controller.js",
  "./institutional-engine.js?v=1.26.0",
  "./app-ui-state.js?v=1.26.0",
  "./app-ui-status.js",
  "./app-ui-live.js?v=1.26.0",
  "./app-ui-ledger-tools.js",
  "./app-ui-render.js?v=1.26.0",
  "./app-ui-actions.js",
  "./app-ui-refresh-store.js",
  "./app-ui-scoreboard-sync.js",
  "./app-ui-odds-sync.js",
  "./app-ui-sync-feeds.js",
  "./app-ui-hydrate.js?v=1.26.0",
  "./app-ui-auto-refresh.js",
  "./app-ui-refresh.js?v=1.26.0",
  "./app-ui-settings.js",
  "./app-ui-modals.js?v=1.26.0",
  "./app-ui-events-core.js",
  "./app-ui-events-controls.js?v=1.26.0",
  "./app-ui-events-io.js",
  "./app-ui-events-data.js?v=1.26.0",
  "./app-ui-intel.js?v=1.26.0",
  "./app-ui-research.js?v=1.26.0",
  "./app-ui.js?v=1.26.0",
  "./app-ui-backup.js?v=1.26.0",
  "./app-ui-simple.js?v=1.26.0",
  "./app-ui-mobile.js?v=1.26.0",
  "./fonts/PaperMono[wght].woff2"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => Promise.all(SHELL_ASSETS.map((asset) => cache.add(asset).catch(() => {})))).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith("quant-sports-") && k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  let url;
  try {
    url = new URL(req.url);
  } catch (_) {
    return;
  }
  // Live sports/odds APIs are never cached.
  if (url.origin !== self.location.origin) return;

  const revalidate = () => fetch(req, { cache: "no-cache" }).then((res) => {
    if (res && res.ok && res.type === "basic") {
      const clone = res.clone();
      caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
    }
    return res;
  });

  const isHtml = req.mode === "navigate" || /\.html($|\?)/.test(url.pathname) || url.pathname === "/";
  event.respondWith((async () => {
    // Keep HTML fresh so a new deploy loads at once; fall back to cache offline.
    if (isHtml) {
      try { return await revalidate(); } catch (_) {
        const fallback = await caches.match(req);
        return fallback || new Response("Offline: resource unavailable", { status: 503 });
      }
    }
    // Serve cached static assets first for fast, stable warm starts. A new
    // service worker install refreshes the shell cache; only misses hit the
    // network. This avoids flooding the network with revalidation requests.
    const cached = await caches.match(req);
    if (cached) return cached;
    try {
      return await revalidate();
    } catch (_) {
      return new Response("Offline: resource unavailable", { status: 503 });
    }
  })());
});

self.addEventListener("periodicsync", (event) => {
  if (event.tag !== "clv-snapshot-sync") return;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      const ts = (typeof Date !== "undefined" && typeof Date.now === "function") ? Date.now() : 0;
      for (const client of clients) client.postMessage({ type: "CLV_CLOSING_SNAPSHOT_TICK", ts });
    })
  );
});
