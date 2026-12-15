/* ═══════════════════════════════════════════════════════════════════════
 * calibration.js — Calibration Records, Scope/Target Labels & KPI Rendering
 *
 * Developer Notes:
 * - Owns the default calibration records used by ratingStore init and reset.
 * - Owns the evaluation-scope enum and all user-facing scope and target
 *   labels. UI modules read labels from here; do not copy them.
 * - renderCalibrationKpis() takes the probCal record and a document, so it
 *   runs in the browser and in headless tests without source slicing.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.Calibration = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const DEFAULT_SOURCE_LABEL = "Baseline";

  const EVALUATION_SCOPES = Object.freeze({
    BASELINE: "baseline",
    IN_SAMPLE: "in-sample-not-held-out",
    OUT_OF_SAMPLE: "out-of-sample-chronological-holdout"
  });

  const CALIBRATION_TARGETS = Object.freeze({
    HOME_WIN: "home-win",
    SOCCER_POINTS_SHARE: "expected-points-share",
    HOME_WIN_OR_POINTS_SHARE: "home-win-or-expected-points-share"
  });

  const SCOPE_INFO = Object.freeze({
    [EVALUATION_SCOPES.BASELINE]: Object.freeze({ shortLabel: "Baseline", label: "Baseline", outOfSample: false }),
    [EVALUATION_SCOPES.IN_SAMPLE]: Object.freeze({ shortLabel: "In-sample", label: "In-sample", outOfSample: false }),
    [EVALUATION_SCOPES.OUT_OF_SAMPLE]: Object.freeze({ shortLabel: "OOS", label: "Out-of-sample (70/30)", outOfSample: true })
  });

  const TARGET_LABELS = Object.freeze({
    [CALIBRATION_TARGETS.SOCCER_POINTS_SHARE]: "Soccer points share",
    [CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE]: "Home win | Soccer points share"
  });

  function getScopeInfo(scope) {
    return SCOPE_INFO[scope] || SCOPE_INFO[EVALUATION_SCOPES.BASELINE];
  }

  function getScopeLabel(scope, { short = false } = {}) {
    const info = getScopeInfo(scope);
    return short ? info.shortLabel : info.label;
  }

  function isOutOfSampleScope(scope) {
    return getScopeInfo(scope).outOfSample;
  }

  function getTargetLabel(target) {
    return TARGET_LABELS[target] || "Home win";
  }

  function finiteCalibrationNumber(value, fallback) {
    if (value === null || value === undefined || value === "") return fallback;
    const n = Number(value);
    return Number.isFinite(n) ? n : fallback;
  }

  function getCalibrationTemp(value, fallback = 1.0) {
    const n = finiteCalibrationNumber(value, fallback);
    return n > 0 ? n : fallback;
  }

  function getCalibrationBias(value, fallback = 0.0) {
    return finiteCalibrationNumber(value, fallback);
  }

  function createProbCalRecord(overrides = {}) {
    const defaults = {
      temp: 1.0,
      bias: 0.0,
      brierCal: null,
      eceCal: null,
      brierInSample: null,
      eceInSample: null,
      tempInSample: 1.0,
      biasInSample: 0.0,
      sampleCount: 0,
      espnCount: 0,
      fitCount: 0,
      holdoutCount: 0,
      sourceLabel: DEFAULT_SOURCE_LABEL,
      evaluationScope: EVALUATION_SCOPES.BASELINE,
      target: CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE,
      bins: []
    };
    return { ...defaults, ...(overrides || {}) };
  }

  function createPropCalRecord(overrides = {}) {
    const defaults = {
      temp: 1.0,
      bias: 0.0,
      brierCal: null,
      eceCal: null,
      sampleCount: 0,
      sourceLabel: "Unfitted (Need >=30 held-out props)",
      bins: []
    };
    return { ...defaults, ...(overrides || {}) };
  }

  function createDefaultCalibration() {
    return {
      elo: { logLossSum: 0, correct: 0, count: 0 },
      glicko2: { logLossSum: 0, correct: 0, count: 0 },
      lightgbm: { logLossSum: 0, correct: 0, count: 0 },
      probCal: createProbCalRecord(),
      propCal: createPropCalRecord(),
      propBySport: {},
      bySport: {},
      sigmaBySport: {}
    };
  }

  function renderCalibrationKpis(probCal, doc) {
    const cal = probCal || {};
    const scopeInfo = getScopeInfo(cal.evaluationScope);
    const brier = cal.brierCal === null || cal.brierCal === undefined ? null : Number(cal.brierCal);
    const ece = cal.eceCal === null || cal.eceCal === undefined ? null : Number(cal.eceCal);
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    const brierEl = targetDoc && typeof targetDoc.getElementById === "function" ? targetDoc.getElementById("kpiBrier") : null;
    if (brierEl) brierEl.textContent = Number.isFinite(brier) ? brier.toFixed(4) : "—";
    const eceEl = targetDoc && typeof targetDoc.getElementById === "function" ? targetDoc.getElementById("kpiEce") : null;
    if (eceEl) eceEl.textContent = Number.isFinite(ece) ? `${cal.sourceLabel || DEFAULT_SOURCE_LABEL} · ${scopeInfo.shortLabel} · ECE ${(ece * 100).toFixed(1)}%` : "ECE: —";
  }

  return Object.freeze({
    DEFAULT_SOURCE_LABEL,
    EVALUATION_SCOPES,
    CALIBRATION_TARGETS,
    SCOPE_INFO,
    getScopeInfo,
    getScopeLabel,
    isOutOfSampleScope,
    getTargetLabel,
    finiteCalibrationNumber,
    getCalibrationTemp,
    getCalibrationBias,
    createProbCalRecord,
    createPropCalRecord,
    createDefaultCalibration,
    renderCalibrationKpis
  });
});
