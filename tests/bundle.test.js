"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const build = require("../scripts/build-app-bundle.js");

const root = path.join(__dirname, "..");

test("startup bundle is current and index, service worker and build hash agree", () => {
  const out = build.computeOutputs();
  assert.deepEqual(build.checkOutputs().stale, [], "run npm run bundle:build after changing any runtime JS or vendor file");
  assert.match(out.version, /^[a-f0-9]{12}$/);
  assert.equal(out.scripts.length, 92, "all startup scripts must be bundled");
  assert.equal(out.scripts[0], "neon-config.js", "public Neon function URLs must load before app modules");
  assert.equal(out.scripts[1], "kelly-optimizer.js", "worker-safe dependency order must keep KellyOptimizer first among math modules");
  assert.equal(out.scripts[out.scripts.length - 1], "app-ui-ux.js", "UI UX layer must stay last");

  const bundle = fs.readFileSync(path.join(root, "app.bundle.js"), "utf8");
  assert.equal(bundle, out.bundle);
  new vm.Script(bundle, { filename: "app.bundle.js" });
  assert.ok(bundle.includes(`__APP_BUILD__ = "${out.version}"`));
  let previous = -1;
  for (const rel of out.scripts) {
    const marker = bundle.indexOf(`/* === ${rel} === */`);
    assert.ok(marker > previous, `bundle must contain ${rel} in startup order`);
    previous = marker;
  }

  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const scriptSrcs = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(scriptSrcs, [
    "./vendor/tailwind-3.4.17.js",
    "./vendor/chart.umd.min.js",
    `./app.bundle.js?v=${out.version}`
  ], "startup must load only Tailwind, Chart and the versioned bundle");
  assert.ok(/<script src="\.\/vendor\/tailwind-3\.4\.17\.js"/.test(html), "Tailwind must stay blocking for the inline config");
  assert.ok(html.includes(`<script defer src="./vendor/chart.umd.min.js"`));
  assert.ok(html.includes(`<script defer src="./app.bundle.js?v=${out.version}"></script>`));
  assert.ok(html.includes(`navigator.serviceWorker.register("./sw.js?v=${out.version}")`));
  assert.equal(sw.match(/const DEFAULT_VERSION = "([^"]+)";/)[1], out.version);
  assert.ok(sw.includes("APP_BUNDLE_URL = \"./app.bundle.js?v=\" + SW_VERSION"));

  assert.equal(out.workerScripts.length, 27, "all worker dependencies must be bundled");
  const workerBundle = fs.readFileSync(path.join(root, "quant-worker.bundle.js"), "utf8");
  assert.equal(workerBundle, out.workerBundle);
  new vm.Script(workerBundle, { filename: "quant-worker.bundle.js" });
  assert.ok(workerBundle.includes(`Worker build ${out.version}.`));
  let previousWorker = -1;
  for (const rel of out.workerScripts) {
    const marker = workerBundle.indexOf(`/* === ${rel} === */`);
    assert.ok(marker > previousWorker, `worker bundle must contain ${rel} in import order`);
    previousWorker = marker;
  }
  const workerSource = fs.readFileSync(path.join(root, "quant-worker.js"), "utf8");
  assert.ok(workerSource.includes("const WORKER_BUNDLE = \"./quant-worker.bundle.js\";"));
  assert.ok(workerSource.includes("importScripts(workerScriptUrl(WORKER_BUNDLE));"), "worker must import one versioned bundle");
  assert.equal(/for \(const script of WORKER_SCRIPTS\) importScripts/.test(workerSource), false, "worker must not fetch each dependency separately");

  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root, "scripts", "app-build.json"), "utf8")), {
    version: out.version,
    bundle: "app.bundle.js",
    scripts: out.scripts.length,
    workerBundle: "quant-worker.bundle.js",
    workerScripts: out.workerScripts.length
  });
});

test("build hash covers runtime JS, vendor files, manifest and fonts", () => {
  const rels = build.collectHashInputs().map((item) => item.rel);
  for (const rel of [
    "scripts/app-scripts.json", "quant-worker.js", "quant-worker-client.js", "espn-archive-seed.js",
    "engine-evaluation.js", "espn-historical-odds.js",
    "manifest.webmanifest", "fonts/PaperMono[wght].woff2", "vendor/tailwind-3.4.17.js", "vendor/chart.umd.min.js"
  ]) assert.ok(rels.includes(rel), `build hash must include ${rel}`);
  assert.equal(rels.includes("sw.js"), false, "sw.js default version is an output, not a hash input");
  assert.equal(rels.includes("app.bundle.js"), false, "the generated page bundle is not a hash input");
  assert.equal(rels.includes("quant-worker.bundle.js"), false, "the generated worker bundle is not a hash input");
});
