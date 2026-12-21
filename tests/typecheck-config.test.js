"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");

test("typecheck script and JSDoc config cover all marked modules", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  assert.equal(pkg.scripts.typecheck, "tsc -p jsconfig.json");
  assert.ok(pkg.devDependencies.typescript, "TypeScript must be a devDependency");

  const cfg = JSON.parse(fs.readFileSync(path.join(root, "jsconfig.json"), "utf8"));
  assert.equal(cfg.compilerOptions.allowJs, true);
  assert.equal(cfg.compilerOptions.noEmit, true);
  const included = new Set(cfg.include);
  for (const rel of included) {
    assert.ok(fs.existsSync(path.join(root, rel)), `missing jsconfig include: ${rel}`);
    if (!rel.endsWith(".js")) continue;
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    const header = src.split(/\r?\n/).slice(0, 30).map((line) => line.trim());
    assert.ok(header.some((line) => /^\/\/\s*@ts-check\b/.test(line)), `${rel} must carry a leading // @ts-check directive`);
  }
  const marked = fs.readdirSync(root)
    .filter((f) => f !== "app.bundle.js" && f !== "quant-worker.bundle.js" && f.endsWith(".js") && fs.readFileSync(path.join(root, f), "utf8").split(/\r?\n/).slice(0, 30).some((line) => /^\/\/\s*@ts-check\b/.test(line.trim())));
  const missing = marked.filter((f) => !included.has(f));
  assert.deepEqual(missing, [], "every module with // @ts-check must be in jsconfig include");
});
