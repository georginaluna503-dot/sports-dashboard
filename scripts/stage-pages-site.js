#!/usr/bin/env node
"use strict";
/* Stages the static GitHub Pages site from one runtime file list.
 * The list is built from index.html, the service worker shell, runtime root
 * scripts, and the committed calibration report. The drift test imports this
 * module directly, so Pages staging, index.html and sw.js stay in sync. */
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

function cleanRef(raw) {
  let value = String(raw || "").trim();
  if (!value || value.startsWith("#") || value.startsWith("//") || /^[a-z][a-z0-9+.-]*:/i.test(value)) return null;
  value = value.split(/[?#]/)[0];
  while (value.startsWith("./")) value = value.slice(2);
  if (!value || value.startsWith("/") || value.split("/").includes("..")) return null;
  return value;
}

function collectRuntimeRefs(root = ROOT) {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
  const refs = new Set(["index.html", "performance.html", "manifest.webmanifest", "sw.js", "reports/calibration-report.json"]);
  for (const m of html.matchAll(/<(?:script|link|img)\b[^>]*\b(?:src|href)="([^"]+)"/g)) {
    const ref = cleanRef(m[1]);
    if (ref) refs.add(ref);
  }
  for (const m of html.matchAll(/url\(['"]?([^'")]+)['"]?\)/g)) {
    const ref = cleanRef(m[1]);
    if (ref) refs.add(ref);
  }
  const shell = sw.match(/const SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/);
  if (!shell) throw new Error("Could not read SHELL_ASSETS from sw.js");
  for (const m of shell[1].matchAll(/"([^"]+)"/g)) {
    const ref = cleanRef(m[1]);
    if (ref) refs.add(ref);
  }
  // The browser starts quant-worker.js from quant-worker-client.js at runtime.
  refs.add("quant-worker.js");
  return Array.from(refs).sort();
}

function listRuntimeFiles(root = ROOT) {
  const files = new Set(collectRuntimeRefs(root));
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js") || entry.name === "playwright.config.js") continue;
    files.add(entry.name);
  }
  return Array.from(files).sort();
}

function stagePagesSite(options = {}) {
  const root = path.resolve(options.root || ROOT);
  const outDir = path.resolve(options.outDir || path.join(root, "_site"));
  if (outDir === root || root.startsWith(outDir + path.sep)) {
    throw new Error("Refusing to stage into the repository root");
  }
  const files = listRuntimeFiles(root);
  fs.rmSync(outDir, { recursive: true, force: true });
  for (const rel of files) {
    const src = path.join(root, rel);
    if (!fs.existsSync(src) || !fs.statSync(src).isFile()) {
      throw new Error(`Missing runtime asset: ${rel}`);
    }
    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
  return files;
}

if (require.main === module) {
  const outIdx = process.argv.indexOf("--out");
  const out = outIdx >= 0 && process.argv[outIdx + 1] ? path.resolve(process.argv[outIdx + 1]) : undefined;
  const files = stagePagesSite({ outDir: out });
  console.log(`Staged ${files.length} runtime files for GitHub Pages.`);
}

module.exports = { cleanRef, collectRuntimeRefs, listRuntimeFiles, stagePagesSite };
