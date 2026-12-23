// @ts-check
/* Lightweight PWA Service Worker — Versioned Subresource Shell Cache
 * HTML/navigation requests are not intercepted (new deploys load directly from
 * the network). Only the content-hashed subresource shell is precached; offline
 * navigation is intentionally not supported. */
const DEFAULT_VERSION = "b61bc918355e";
const SW_VERSION = (() => {
  try {
    const raw = new URL(self.location.href).searchParams.get("v") || "";
    return /^[a-z0-9._-]+$/i.test(raw) ? raw : DEFAULT_VERSION;
  } catch (_) { return DEFAULT_VERSION; }
})();
const CACHE_NAME = "quant-sports-v" + SW_VERSION;
const APP_BUNDLE_URL = "./app.bundle.js?v=" + SW_VERSION;
const SHELL_ASSETS = [
  "./manifest.webmanifest",
  "./vendor/tailwind-3.4.17.js",
  "./vendor/chart.umd.min.js",
  APP_BUNDLE_URL,
  "./fonts/PaperMono[wght].woff2"
];

self.addEventListener("install", (event) => {
  // Precache only the small, content-hashed subresource shell. The new worker
  // activates on the normal lifecycle (when old tabs close), so an update can
  // never block or hang the tab that is still controlled by the old worker.
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => Promise.all(SHELL_ASSETS.map(async (asset) => {
      try {
        const request = new Request(new URL(asset, self.location.href).href, { cache: "reload" });
        await cache.add(request);
      } catch (_) {}
    })))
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

  // HTML and navigation requests are never intercepted. The browser fetches
  // them from the network directly, so new HTML, inline CSS and bundle URLs
  // reach users on the first reload even while an old worker is still active.
  // This also avoids a stalled navigation when a newer worker is waiting.
  const isHtml = req.mode === "navigate" || /\.html($|\?)/.test(url.pathname) || url.pathname === "/";
  if (isHtml) return;

  // Fetch a clean GET request instead of passing the original Request through
  // fetch(). Responses are never cloned or cached at runtime; only the small
  // install-time shell above is cached.
  const cacheKey = new Request(url.href, { method: "GET" });
  const revalidate = () => fetch(new Request(url.href, { method: "GET", cache: "no-cache" }));

  // Only the content-hashed bundle for this exact service-worker build is
  // immutable enough to serve cache-first. Unversioned files (CSS, vendor,
  // fonts) and assets from another build always go network-first so new
  // updates reach users even while an older service worker controls the page.
  const isCurrentBuild = url.searchParams.get("v") === SW_VERSION;
  event.respondWith((async () => {
    if (isCurrentBuild) {
      const cached = await caches.match(cacheKey);
      if (cached) return cached;
    }
    try {
      return await revalidate();
    } catch (_) {
      const fallback = await caches.match(cacheKey);
      return fallback || new Response("Offline: resource unavailable", { status: 503 });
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
