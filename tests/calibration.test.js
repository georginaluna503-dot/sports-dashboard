"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const C = require("../calibration.js");

describe("Calibration module", () => {
  it("owns the default probCal and propCal records with fresh nested state", () => {
    const a = C.createDefaultCalibration();
    const b = C.createDefaultCalibration();
    assert.deepEqual(a.probCal, {
      temp: 1.0, bias: 0.0, brierCal: null, eceCal: null,
      brierInSample: null, eceInSample: null,
      tempInSample: 1.0, biasInSample: 0.0,
      sampleCount: 0, espnCount: 0, fitCount: 0, holdoutCount: 0,
      sourceLabel: "Baseline",
      evaluationScope: C.EVALUATION_SCOPES.BASELINE,
      target: C.CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE,
      bins: []
    });
    assert.deepEqual(a.propCal, {
      temp: 1.0, bias: 0.0, brierCal: null, eceCal: null,
      sampleCount: 0, sourceLabel: "Unfitted (Need >=30 held-out props)", bins: []
    });
    assert.deepEqual(a.elo, { logLossSum: 0, correct: 0, count: 0 });
    assert.deepEqual(a.glicko2, { logLossSum: 0, correct: 0, count: 0 });
    assert.deepEqual(a.lightgbm, { logLossSum: 0, correct: 0, count: 0 });
    assert.deepEqual(a.bySport, {});
    assert.deepEqual(a.sigmaBySport, {});
    assert.deepEqual(a.propBySport, {});

    a.probCal.bins.push({ count: 1 });
    a.probCal.sampleCount = 5;
    a.elo.count = 3;
    assert.equal(b.probCal.bins.length, 0, "Default bins must not be shared");
    assert.equal(b.probCal.sampleCount, 0);
    assert.equal(b.elo.count, 0);
    assert.notEqual(a.probCal, b.probCal);
  });

  it("builds a probCal record from defaults plus overrides", () => {
    const record = C.createProbCalRecord({
      evaluationScope: C.EVALUATION_SCOPES.OUT_OF_SAMPLE,
      target: C.CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE,
      temp: 0.92, bias: -0.03, fitCount: 42, holdoutCount: 18,
      bins: [{ count: 18 }]
    });
    assert.equal(record.evaluationScope, "out-of-sample-chronological-holdout");
    assert.equal(record.temp, 0.92);
    assert.equal(record.bias, -0.03);
    assert.equal(record.fitCount, 42);
    assert.equal(record.holdoutCount, 18);
    assert.equal(record.tempInSample, 1.0, "Unspecified fields keep their defaults");
    assert.equal(record.sourceLabel, "Baseline");
    assert.equal(record.bins.length, 1);
    assert.notEqual(record.bins, C.createProbCalRecord().bins);
  });

  it("owns the scope enum, scope labels and the out-of-sample flag", () => {
    assert.equal(C.EVALUATION_SCOPES.BASELINE, "baseline");
    assert.equal(C.EVALUATION_SCOPES.IN_SAMPLE, "in-sample-not-held-out");
    assert.equal(C.EVALUATION_SCOPES.OUT_OF_SAMPLE, "out-of-sample-chronological-holdout");

    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.OUT_OF_SAMPLE, { short: true }), "OOS");
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.OUT_OF_SAMPLE), "Out-of-sample (70/30)");
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.IN_SAMPLE, { short: true }), "In-sample");
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.IN_SAMPLE), "In-sample");
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.BASELINE, { short: true }), "Baseline");
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.BASELINE), "Baseline");
    assert.equal(C.getScopeLabel("unknown-scope"), "Baseline");
    assert.equal(C.getScopeLabel(undefined, { short: true }), "Baseline");

    assert.equal(C.isOutOfSampleScope(C.EVALUATION_SCOPES.OUT_OF_SAMPLE), true);
    assert.equal(C.isOutOfSampleScope(C.EVALUATION_SCOPES.IN_SAMPLE), false);
    assert.equal(C.isOutOfSampleScope(C.EVALUATION_SCOPES.BASELINE), false);
    assert.equal(C.isOutOfSampleScope(undefined), false);
  });

  it("owns the target labels", () => {
    assert.equal(C.getTargetLabel(C.CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE), "Home win | Soccer points share");
    assert.equal(C.getTargetLabel(C.CALIBRATION_TARGETS.SOCCER_POINTS_SHARE), "Soccer points share");
    assert.equal(C.getTargetLabel(C.CALIBRATION_TARGETS.HOME_WIN), "Home win");
    assert.equal(C.getTargetLabel("other"), "Home win");
    assert.equal(C.getTargetLabel(undefined), "Home win");
  });

  it("validates saved temperatures and biases for both engine and UI", () => {
    assert.equal(C.getCalibrationTemp(0), 1);
    assert.equal(C.getCalibrationTemp(-2), 1);
    assert.equal(C.getCalibrationTemp("bad"), 1);
    assert.equal(C.getCalibrationTemp(null), 1);
    assert.equal(C.getCalibrationTemp(undefined), 1);
    assert.equal(C.getCalibrationTemp(""), 1);
    assert.equal(C.getCalibrationTemp(1.25), 1.25);
    assert.equal(C.getCalibrationTemp("1.25"), 1.25);
    assert.equal(C.getCalibrationTemp(0, 0.8), 0.8);
    assert.equal(C.getCalibrationBias("bad"), 0);
    assert.equal(C.getCalibrationBias(-0.2), -0.2);
    assert.equal(C.getCalibrationBias("0.1"), 0.1);
    assert.equal(C.getCalibrationBias(undefined, 0.05), 0.05);
    assert.equal(C.finiteCalibrationNumber("bad", 4), 4);
    assert.equal(C.finiteCalibrationNumber("12", 4), 12);
  });

  it("renders the KPI calibration text for fitted and old data", () => {
    const els = {};
    const doc = { getElementById: (id) => (els[id] ||= { textContent: "" }) };

    C.renderCalibrationKpis({
      evaluationScope: C.EVALUATION_SCOPES.OUT_OF_SAMPLE,
      sourceLabel: "ESPN (60G · 1S)", brierCal: 0.21, eceCal: 0.04
    }, doc);
    assert.equal(els.kpiBrier.textContent, "0.2100");
    assert.equal(els.kpiEce.textContent, "ESPN (60G · 1S) · OOS · ECE 4.0%");

    C.renderCalibrationKpis({
      evaluationScope: C.EVALUATION_SCOPES.IN_SAMPLE,
      sourceLabel: "ESPN (12G · 1S)", brierCal: 0.3, eceCal: 0.05
    }, doc);
    assert.equal(els.kpiBrier.textContent, "0.3000");
    assert.equal(els.kpiEce.textContent, "ESPN (12G · 1S) · In-sample · ECE 5.0%");

    C.renderCalibrationKpis({}, doc);
    assert.equal(els.kpiBrier.textContent, "—");
    assert.equal(els.kpiEce.textContent, "ECE: —");

    C.renderCalibrationKpis({ brierCal: NaN, eceCal: Infinity, evaluationScope: C.EVALUATION_SCOPES.IN_SAMPLE }, doc);
    assert.equal(els.kpiBrier.textContent, "—");
    assert.equal(els.kpiEce.textContent, "ECE: —");

    C.renderCalibrationKpis(null, doc);
    assert.equal(els.kpiBrier.textContent, "—");
    assert.equal(els.kpiEce.textContent, "ECE: —");

    // Missing document or missing output elements must not throw.
    C.renderCalibrationKpis(undefined, null);
    C.renderCalibrationKpis({}, {});
    C.renderCalibrationKpis({}, { getElementById: () => null });
  });

  it("loads as a browser global and by require", () => {
    const sandbox = { window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, JSON };
    sandbox.window = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "calibration.js"), "utf8"), sandbox);
    const browserC = sandbox.window.Calibration;
    assert.ok(browserC, "Expected window.Calibration");
    assert.equal(browserC.getScopeLabel(browserC.EVALUATION_SCOPES.OUT_OF_SAMPLE, { short: true }), "OOS");
    assert.equal(browserC.getTargetLabel(browserC.CALIBRATION_TARGETS.SOCCER_POINTS_SHARE), "Soccer points share");
    assert.ok(Object.isFrozen(browserC));
    assert.ok(Object.isFrozen(browserC.EVALUATION_SCOPES));
    assert.ok(Object.isFrozen(browserC.SCOPE_INFO));
    assert.ok(Object.isFrozen(C));
  });
});
