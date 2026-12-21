"use strict";

const { test, expect } = require("@playwright/test");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript",
  ".css": "text/css",
  ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

test("new bundle and CSS reach users while the old worker is active, then the new worker cleans up", async ({ browser }) => {
  const origIndex = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const origSw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const origBundle = fs.readFileSync(path.join(root, "app.bundle.js"), "utf8");
  const bundledVersion = origIndex.match(/app\.bundle\.js\?v=([^"]+)/)[1];
  let deploy = { version: "v1test", marker: "v1", css: "v1-css" };
  const hits = [];
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://127.0.0.1");
    const p = decodeURIComponent(u.pathname);
    hits.push(p + u.search);
    if (p === "/" || p === "/index.html") {
      res.writeHead(200, { "content-type": MIME[".html"], "cache-control": "no-store" });
      return res.end(origIndex.replaceAll(bundledVersion, deploy.version));
    }
    if (p === "/sw.js") {
      res.writeHead(200, { "content-type": MIME[".js"], "cache-control": "no-store" });
      return res.end(origSw.replace(`const DEFAULT_VERSION = "${bundledVersion}";`, `const DEFAULT_VERSION = "${deploy.version}";`));
    }
    if (p === "/app.bundle.js") {
      res.writeHead(200, { "content-type": MIME[".js"], "cache-control": "no-store" });
      return res.end(`globalThis.__TEST_DEPLOY__ = "${deploy.marker}";\n` + origBundle.replaceAll(bundledVersion, deploy.version));
    }
    if (p === "/styles.css") {
      res.writeHead(200, { "content-type": MIME[".css"], "cache-control": "no-store" });
      return res.end(`body { --deploy-css: "${deploy.css}"; }\n`);
    }
    const file = path.resolve(root, p.replace(/^\/+/, ""));
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404);
      return res.end("not found");
    }
    res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/index.html`;
  const context = await browser.newContext();
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.abort());
  const pageErrors = [];
  try {
    let page = await context.newPage();
    page.on("pageerror", (e) => pageErrors.push(String(e.message || e)));
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => !!window.__APP_BUILD__ && !!navigator.serviceWorker?.controller, null, { timeout: 30000 });
    expect(await page.evaluate(() => ({ build: window.__APP_BUILD__, marker: window.__TEST_DEPLOY__, controller: navigator.serviceWorker.controller.scriptURL.split("/").pop() }))).toEqual({
      build: "v1test", marker: "v1", controller: "sw.js?v=v1test"
    });

    // CSS update without a build bump must bypass the stale cached copy.
    expect(await page.evaluate(async () => (await fetch("styles.css")).text())).toContain("v1-css");
    deploy.css = "v2-css";
    expect(await page.evaluate(async () => (await fetch("styles.css")).text())).toContain("v2-css");

    // Deploy a new build while the old worker is still active.
    hits.length = 0;
    deploy = { version: "v2test", marker: "v2", css: "v2-css" };
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => !!window.__APP_BUILD__ && !!window.__QUANT_STATE__, null, { timeout: 30000 });
    expect(await page.evaluate(() => ({ build: window.__APP_BUILD__, marker: window.__TEST_DEPLOY__ }))).toEqual({ build: "v2test", marker: "v2" });
    expect(hits).toContain("/app.bundle.js?v=v2test");
    await expect.poll(() => page.evaluate(async () => {
      const cache = await caches.open("quant-sports-vv2test");
      return !!(await cache.match(location.origin + "/app.bundle.js?v=v2test"));
    })).toBe(true);

    // A later reload with the old worker still active must not hang or go stale.
    await page.reload({ waitUntil: "domcontentloaded", timeout: 15000 });
    await page.waitForFunction(() => !!window.__APP_BUILD__ && !!window.__QUANT_STATE__, null, { timeout: 30000 });
    expect(await page.evaluate(() => window.__TEST_DEPLOY__)).toBe("v2");

    // Closing the controlled tab lets the waiting worker activate and remove old caches.
    await page.close();
    page = await context.newPage();
    page.on("pageerror", (e) => pageErrors.push(String(e.message || e)));
    await page.goto(base, { waitUntil: "domcontentloaded" });
    await page.waitForFunction(() => !!window.__APP_BUILD__ && !!window.__QUANT_STATE__, null, { timeout: 30000 });
    await expect.poll(() => page.evaluate(() => ({
      controller: navigator.serviceWorker.controller ? navigator.serviceWorker.controller.scriptURL.split("/").pop() : null,
      keys: null
    }))).toEqual({ controller: "sw.js?v=v2test", keys: null });
    await expect.poll(() => page.evaluate(async () => (await caches.keys()).join(","))).toBe("quant-sports-vv2test");
    expect(await page.evaluate(() => ({ build: window.__APP_BUILD__, marker: window.__TEST_DEPLOY__ }))).toEqual({ build: "v2test", marker: "v2" });
    expect(pageErrors).toEqual([]);
  } finally {
    await context.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
