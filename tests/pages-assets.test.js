"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { collectRuntimeRefs, listRuntimeFiles, stagePagesSite } = require("../scripts/stage-pages-site.js");

const root = path.join(__dirname, "..");

test("Pages staging covers every index, service worker and worker runtime file", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sports-pages-"));
  try {
    const staged = stagePagesSite({ outDir: tmp });
    const refs = collectRuntimeRefs(root);
    assert.ok(staged.length > 50, "staging must include the full runtime shell");
    for (const rel of refs) {
      assert.ok(staged.includes(rel), `staging list is missing runtime asset ${rel}`);
      assert.ok(fs.existsSync(path.join(tmp, rel)), `staged site is missing ${rel}`);
    }

    const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
    assert.ok(staged.includes("app.bundle.js"), "staged site must include the generated app bundle");
    assert.ok(staged.includes("quant-worker.bundle.js"), "staged site must include the generated worker bundle");
    for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)) {
      const rel = m[1].split(/[?#]/)[0].replace(/^\.\//, "");
      assert.ok(fs.existsSync(path.join(tmp, rel)), `index.html script is not staged: ${m[1]}`);
    }
    const sw = fs.readFileSync(path.join(root, "sw.js"), "utf8");
    const shell = sw.match(/const SHELL_ASSETS\s*=\s*\[([\s\S]*?)\];/)[1];
    for (const m of shell.matchAll(/"([^"]+)"/g)) {
      const ref = m[1];
      if (ref === "./") continue;
      const rel = ref.split(/[?#]/)[0].replace(/^\.\//, "");
      assert.ok(fs.existsSync(path.join(tmp, rel)), `service worker shell asset is not staged: ${ref}`);
    }
    for (const required of ["index.html", "performance.html", "manifest.webmanifest", "sw.js", "quant-worker.js", "reports/calibration-report.json"]) {
      assert.ok(staged.includes(required), `staged site must include ${required}`);
    }
    assert.ok(!staged.includes("playwright.config.js"), "test config must stay out of the public site");
    assert.ok(!staged.some(f => f.startsWith("tests/") || f.startsWith(".github/")), "test and workflow files must stay out of the public site");
    assert.deepEqual(listRuntimeFiles(root), staged, "staging list must stay deterministic");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Pages workflow uses the shared staging script instead of a copied file list", () => {
  const workflow = fs.readFileSync(path.join(root, ".github", "workflows", "pages.yml"), "utf8");
  assert.match(workflow, /node scripts\/stage-pages-site\.js --out _site/);
  assert.ok(!/cp index\.html manifest\.webmanifest sw\.js/.test(workflow), "workflow must not duplicate the runtime asset list");
});
