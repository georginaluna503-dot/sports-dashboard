"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");

function makeSandbox(extra = {}) {
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, ...extra
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  return sandbox;
}

describe("Shared helper contracts and standalone fallbacks", () => {
  it("stats-utils works before engine-math loads and then uses the shared math helpers", () => {
    const sandbox = makeSandbox();
    vm.runInContext(fs.readFileSync(path.join(root, "stats-utils.js"), "utf8"), sandbox);
    const SU = sandbox.StatsUtils;
    assert.equal(SU.clamp(5, 0, 1), 1);
    assert.equal(SU.clamp(-2, 0, 1), 0);
    assert.equal(SU.hasNum("2"), true);
    assert.equal(SU.hasNum(""), false);
    assert.ok(Math.abs(SU.logit(0.5)) < 1e-12);
    assert.equal(SU.validOdds(-110), -110);
    assert.equal(SU.validOdds(50), null);
    assert.ok(Math.abs(SU.validImpliedProb(-110) - 110 / 210) < 1e-12);
    assert.ok(Math.abs(SU.normalCdfPrecise(0) - 0.5) < 1e-9);
    assert.equal(SU.resolveCacheTtlForUrl("https://x/injuries", 30000, { cacheTtlMin: 2 }, 30000), 120000);

    vm.runInContext(fs.readFileSync(path.join(root, "engine-math.js"), "utf8"), sandbox);
    assert.equal(SU.clamp(5, 0, 1), 1);
    assert.ok(Math.abs(SU.normalCdfPrecise(1.96) - sandbox.EngineMath.normalCdfPrecise(1.96)) < 1e-12);
    assert.equal(SU.hasNum("2"), true);
  });

  it("data-feeds keeps URL-tiered cache TTLs without stats-utils loaded", () => {
    const sandbox = makeSandbox();
    vm.runInContext(fs.readFileSync(path.join(root, "data-feeds.js"), "utf8"), sandbox);
    const DF = sandbox.DataFeeds;
    const state = { dataSettings: {} };
    DF.configure({ getState: () => state, log: () => {} });
    assert.equal(DF.resolveCacheTtlForUrl("https://x/injuries", 30000), 1800000);
    assert.equal(DF.resolveCacheTtlForUrl("https://x/gamelog", 30000), 600000);
    assert.equal(DF.resolveCacheTtlForUrl("https://x/odds", 30000), 90000);
    assert.equal(DF.resolveCacheTtlForUrl("https://x/scoreboard", 30000), 25000);
    assert.equal(DF.resolveCacheTtlForUrl("https://x/other", 30000), 30000);
    assert.equal(DF.resolveCacheTtlForUrl("https://x/injuries", 120000), 120000);
    state.dataSettings = { cacheTtlMin: 2 };
    assert.equal(DF.resolveCacheTtlForUrl("https://x/injuries", 30000), 120000);
  });

  it("odds-archive-utils works without stats-utils loaded", () => {
    const sandbox = makeSandbox();
    vm.runInContext(fs.readFileSync(path.join(root, "odds-archive-utils.js"), "utf8"), sandbox);
    const U = sandbox.OddsArchiveUtils;
    assert.equal(U.finiteNumber("3.5"), 3.5);
    assert.equal(U.finiteNumber("x"), null);
    assert.equal(U.finiteNumber(true), null);
    assert.equal(U.validOdds(-110), -110);
    assert.equal(U.validOdds(50), null);
  });

  it("engine modules delegate shared helpers to their owners", () => {
    const KO = require("../kelly-optimizer.js");
    const BM = require("../betting-math.js");
    const EP = require("../engine-props.js");
    const QE = require("../quant-engine.js");
    const SU = require("../stats-utils.js");
    const RC = require("../renderer-core.js");
    assert.equal(BM.resolvePosteriorSd, KO.resolvePosteriorSd);
    assert.equal(typeof EP.lookupLedgerAdjustment, "function");
    assert.equal(EP.lookupLedgerAdjustment(null, "basketball", ["Points"]).status, "default");
    const adj = EP.lookupLedgerAdjustment(
      { getHaircutFor: () => ({ edgeHaircutProb: 0.1, kellyMultiplierDampener: 0.8, status: "applied" }) },
      "basketball", ["points"]
    );
    assert.equal(adj.status, "applied");
    assert.equal(QE.normalCdfPrecise(0), SU.normalCdfPrecise(0));
    assert.equal(RC.hasNum("2"), true);
    assert.equal(RC.escapeHtmlStrict("<a href='x'>"), "&lt;a href=&#39;x&#39;&gt;");
  });

  it("hydrate owns the shared Dixon-Coles prewarm helper", async () => {
    const hydrate = require("../app-ui-hydrate.js");
    assert.equal(typeof hydrate.prewarmDixonColesModelsForScores, "function");
    const previous = globalThis.QuantEngine;
    let call = null;
    globalThis.QuantEngine = {
      refreshDixonColesModelsAsync: async (sports, scores) => {
        call = { sports, scores };
        return { ok: true };
      }
    };
    try {
      const res = await hydrate.prewarmDixonColesModelsForScores([{ id: "g1" }]);
      assert.deepEqual(res, { ok: true });
      assert.deepEqual([...call.sports], ["soccer", "hockey"]);
      assert.equal(call.scores.length, 1);
    } finally {
      if (previous === undefined) delete globalThis.QuantEngine;
      else globalThis.QuantEngine = previous;
    }
  });
});
