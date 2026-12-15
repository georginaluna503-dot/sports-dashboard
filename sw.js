/* Lightweight PWA Service Worker — Offline Shell, Vendor & Font Cache */
const CACHE_NAME = "quant-sports-v1.9.2";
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
  "./sim-models.js",
  "./quant-engine.js",
  "./espn-historical-odds.js",
  "./data-feeds.js",
  "./app-renderers.js",
  "./dashboard-i18n.js",
  "./ledger-controller.js",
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
