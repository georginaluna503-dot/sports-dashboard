/* Lightweight PWA Service Worker — Offline Shell, Vendor & Font Cache */
const CACHE_NAME = "quant-sports-v1.11.0";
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
  "./prop-calibration.js",
  "./ml-ratings.js",
  "./engine-math.js",
  "./sim-tennis.js",
  "./engine-soccer.js",
  "./sim-models.js",
  "./betting-math.js",
  "./engine-features.js",
  "./engine-prop-distributions.js",
  "./engine-simulation.js",
  "./engine-golf.js",
  "./engine-props.js",
  "./engine-evaluation.js",
  "./quant-engine.js",
  "./espn-historical-odds.js",
  "./data-feeds.js",
  "./renderer-core.js",
  "./app-renderers-markets.js",
  "./app-renderers-scores.js",
  "./app-renderers-betbetter.js",
  "./app-renderers-lab.js",
  "./app-renderers-ledger.js",
  "./app-renderers.js",
  "./dashboard-i18n.js",
  "./ledger-controller.js",
  "./app-ui-state.js",
  "./app-ui-status.js",
  "./app-ui-live.js",
  "./app-ui-ledger-tools.js",
  "./app-ui-render.js",
  "./app-ui-actions.js",
  "./app-ui-refresh-store.js",
  "./app-ui-scoreboard-sync.js",
  "./app-ui-odds-sync.js",
  "./app-ui-sync-feeds.js",
  "./app-ui-hydrate.js",
  "./app-ui-auto-refresh.js",
  "./app-ui-refresh.js",
  "./app-ui-settings.js",
  "./app-ui-modals.js",
  "./app-ui-events-core.js",
  "./app-ui-events-controls.js",
  "./app-ui-events-io.js",
  "./app-ui-events-data.js",
  "./app-ui.js",
  "./compliance-credits.js",
  "./backtest-harness.js",
  "./fonts/PaperMono[wght].woff2",
  "./fonts/PaperMono-Regular.woff2",
  "./fonts/PaperMono-Medium.woff2",
  "./fonts/PaperMono-SemiBold.woff2",
  "./fonts/PaperMono-Bold.woff2",
  "./fonts/PaperMono-ExtraBold.woff2",
  "./fonts/PaperMono-Light.woff2",
  "./fonts/PaperMono-ExtraLight.woff2",
  "./fonts/PaperMono-Thin.woff2"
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

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || new Response("Offline: resource unavailable", { status: 503 })))
  );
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
