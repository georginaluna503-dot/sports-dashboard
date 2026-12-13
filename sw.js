/* Lightweight PWA Service Worker — Offline Shell & Font Cache */
const CACHE_NAME = "quant-sports-v1.6.7";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./kelly-optimizer.js",
  "./import-export.js",
  "./sport-models.js",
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
  // Never intercept external live sports/odds APIs
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(req).then((cached) => {
      const networkFetch = fetch(req).then((res) => {
        if (res && res.ok && res.type === "basic") {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      }).catch(() => cached);
      return networkFetch.then((res) => res || cached || new Response("Offline: resource unavailable", { status: 503 }));
    })
  );
});
