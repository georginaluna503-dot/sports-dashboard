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
      ensembleWeights: null, marketWeight: null, marketShrinkWeight: 0, marketSkill: null, mcBlendWeight: 0.35, metaModel: null,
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
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.OUT_OF_SAMPLE), "Out-of-sample (60/40)");
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.IN_SAMPLE, { short: true }), "In-sample");
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.IN_SAMPLE), "In-sample");
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.BASELINE, { short: true }), "Baseline");
    assert.equal(C.getScopeLabel(C.EVALUATION_SCOPES.BASELINE), "Baseline");
    assert.equal(C.getScopeLabel("unknown-scope"), "Baseline");
    assert.equal(C.getScopeLabel(undefined, { short: true }), "Baseline");
    assert.equal(C.getScopeInfo(C.EVALUATION_SCOPES.OUT_OF_SAMPLE).outOfSample, true);
    assert.equal(C.getScopeInfo(C.EVALUATION_SCOPES.IN_SAMPLE).outOfSample, false);
    assert.equal(C.getScopeInfo(undefined).outOfSample, false);
  });

  it("owns the target labels", () => {
    assert.equal(C.getTargetLabel(C.CALIBRATION_TARGETS.HOME_WIN_OR_POINTS_SHARE), "Home win | Soccer points share");
    assert.equal(C.getTargetLabel(C.CALIBRATION_TARGETS.SOCCER_POINTS_SHARE), "Soccer points share");
    assert.equal(C.getTargetLabel(C.CALIBRATION_TARGETS.HOME_WIN), "Home win");
    assert.equal(C.getTargetLabel("other"), "Home win");
    assert.equal(C.getTargetLabel(undefined), "Home win");
  });

  it("validates saved temperatures and biases before applying shrinkage", () => {
    const check = (temp, bias, expectedTemp, expectedBias) => {
      const calibration = C.createDefaultCalibration();
      calibration.probCal = C.createProbCalRecord({
        sampleCount: 40, temp, bias,
        evaluationScope: C.EVALUATION_SCOPES.OUT_OF_SAMPLE,
        sampleGate: { passed: true }
      });
      const applied = C.getActiveCalibrationParams(calibration);
      assert.equal(applied.temp, expectedTemp, `temp ${String(temp)}`);
      assert.equal(applied.bias, expectedBias, `bias ${String(bias)}`);
    };
    const w = Math.min(1, 40 / 100) * (40 / 55);
    for (const badTemp of [0, -2, "bad", null, undefined, ""]) {
      check(badTemp, 0, 1, 0);
    }
    const shrunkValidTemp = Number((w * 1.25 + (1 - w) * 1).toFixed(4));
    const shrunkBias = (b) => Number((w * b).toFixed(4));
    check("1.25", "0.1", shrunkValidTemp, shrunkBias(0.1));
    check(1.4, "bad", 1.1164, 0);
    check(1.4, undefined, 1.1164, 0);
    check(1.4, -0.2, 1.1164, shrunkBias(-0.2));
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

  it("computes the applied shrinkage parameters and calibrated probabilities", () => {
    const calibration = C.createDefaultCalibration();
    calibration.probCal = C.createProbCalRecord({
      sampleCount: 40, temp: 1.4, bias: 0.1,
      evaluationScope: C.EVALUATION_SCOPES.OUT_OF_SAMPLE,
      sampleGate: { passed: true }
    });
    const applied = C.getActiveCalibrationParams(calibration);
    assert.equal(applied.temp, 1.1164);
    assert.equal(applied.bias, 0.0291);
    assert.equal(applied.count, 40);
    assert.equal(applied.sport, "global");

    calibration.bySport = { soccer: { sampleCount: 30, temp: 1.5, bias: 0.2, evaluationScope: C.EVALUATION_SCOPES.OUT_OF_SAMPLE, sampleGate: { passed: true } } };
    const soccer = C.getActiveCalibrationParams(calibration, "soccer");
    assert.equal(soccer.temp, 1.1931);
    assert.equal(soccer.bias, 0.0633);
    assert.equal(soccer.sport, "soccer");

    const empty = C.createDefaultCalibration();
    const neutral = C.getActiveCalibrationParams(empty);
    assert.equal(neutral.temp, 1);
    assert.equal(neutral.bias, 0);
    assert.ok(Math.abs(C.calibrateProbability(empty, 0.6) - 0.6) < 1e-12, "No samples must leave the probability unchanged");
    const expected = 1 / (1 + Math.exp(-(applied.temp * Math.log(0.6 / 0.4) + applied.bias)));
    assert.ok(Math.abs(C.calibrateProbability(calibration, 0.6) - expected) < 1e-12);

    const inSample = C.createDefaultCalibration();
    inSample.probCal = C.createProbCalRecord({
      sampleCount: 40, temp: 1.4, bias: 0.1,
      evaluationScope: C.EVALUATION_SCOPES.IN_SAMPLE,
      sampleGate: { passed: false }
    });
    const notApplied = C.getActiveCalibrationParams(inSample);
    assert.equal(notApplied.applied, false);
    assert.equal(notApplied.temp, 1);
    assert.equal(notApplied.bias, 0);
    assert.ok(Math.abs(C.calibrateProbability(inSample, 0.6) - 0.6) < 1e-12, "In-sample calibration must not be applied in production");

    empty.sigmaBySport = { basketball: { sigma: 12, sampleCount: 40 } };
    assert.equal(C.getCalibratedMarginSigma(empty, "basketball", 10), 11.333);
    assert.equal(C.getCalibratedMarginSigma(empty, "basketball", 10) > 10, true);
    empty.sigmaBySport.basketball = { sigma: 12 };
    assert.equal(C.getCalibratedMarginSigma(empty, "basketball", 10), 10);

    // A valid per-sport record must not be discarded when the pooled global
    // record is missing or failed its gate.
    const sportOnly = C.createDefaultCalibration();
    sportOnly.bySport = {
      basketball: C.createProbCalRecord({
        sampleCount: 30, temp: 1.4, bias: 0.2, holdoutCount: 12,
        evaluationScope: C.EVALUATION_SCOPES.OUT_OF_SAMPLE,
        sampleGate: { passed: true }
      })
    };
    const bbOnly = C.getActiveCalibrationParams(sportOnly, "basketball");
    assert.equal(bbOnly.applied, true);
    assert.equal(bbOnly.sport, "basketball");
    assert.equal(bbOnly.temp, 1.0213);
    assert.equal(bbOnly.bias, 0.0107);
    assert.equal(bbOnly.count, 30);
    assert.equal(bbOnly.holdoutCount, 12);
    const expectedBb = 1 / (1 + Math.exp(-(bbOnly.temp * Math.log(0.6 / 0.4) + bbOnly.bias)));
    assert.ok(Math.abs(C.calibrateProbability(sportOnly, 0.6, "basketball") - expectedBb) < 1e-12);
    const hockeyNone = C.getActiveCalibrationParams(sportOnly, "hockey");
    assert.equal(hockeyNone.applied, false);
    assert.equal(hockeyNone.temp, 1);
    assert.equal(hockeyNone.bias, 0);
  });

  it("shrinks extreme standalone probabilities while the holdout sample is under 100", () => {
    assert.equal(C.regularizeExtremeProbability(0.6, 0), 0.6, "mid probabilities stay unchanged");
    assert.ok(C.regularizeExtremeProbability(0.8, 0) < 0.8, "extreme probabilities shrink with no holdout");
    assert.ok(C.regularizeExtremeProbability(0.8, 40) > C.regularizeExtremeProbability(0.8, 0), "more holdout means less shrinkage");
    assert.equal(C.regularizeExtremeProbability(0.8, 100), 0.8, "no extreme shrinkage at 100+ holdout games");
    assert.ok(C.regularizeExtremeProbability(0.2, 0) > 0.2);
  });

  it("normalizes 3-way probabilities into the bounded simplex", () => {
    for (const raw of [[1, 0, 0], [0, 1, 0], [0, 0, 1], [0.9999, 0.00005, 0.00005], [0, 0, 0]]) {
      const out = C.normalizeBoundedThreeWay(...raw);
      assert.ok(Math.abs(out.reduce((a, b) => a + b, 0) - 1) < 1e-12);
      for (const p of out) assert.ok(p >= 0.0015 - 1e-12 && p <= 0.9985 + 1e-12);
    }
    const normal = [0.5, 0.3, 0.2];
    C.normalizeBoundedThreeWay(...normal).forEach((p, i) => assert.ok(Math.abs(p - normal[i]) < 1e-12));
  });

  it("fits calendar records inside the module and keeps old calibration when no ESPN games arrive", () => {
    const ratingStore = { calibration: C.createDefaultCalibration() };
    const deps = {
      ratingStore,
      scores: [{
        id: "g1", sport: "basketball", league: "NBA", home: "BOS", away: "LAL",
        homeFull: "Boston Celtics", awayFull: "Los Angeles Lakers",
        homeScore: 110, awayScore: 100, status: "Final", completed: true,
        startTimestamp: 1000, source: "ESPN"
      }],
      isGameConcluded: (g) => Boolean(g.completed),
      normalizeTeamKey: (s) => String(s).toLowerCase().replace(/\s+/g, ""),
      getSportHfa: () => 60,
      sportPythExp: { basketball: 13.91 },
      getLeagueScoringBaseline: () => ({ avg: 110, homeAdv: 3 }),
      toPointsShare: (p) => p,
      poissonPMF: () => 0,
      glicko2Step: (p) => p,
      fitCalibrationTemperature: () => ({ temp: 1.1, bias: 0.02 }),
      computeReliabilityBins: () => ({ brierCal: 0.2, eceCal: 0.03, bins: [{ rangeLabel: "50-60%", count: 1 }] })
    };
    const result = C.runEspnCalibration(deps);
    assert.equal(result.changed, true);
    assert.equal(ratingStore.calibration.probCal, result.probCal);
    assert.equal(result.probCal.temp, 1.0, "In-sample calibration must keep neutral production temp");
    assert.equal(result.probCal.bias, 0.0, "In-sample calibration must keep neutral production bias");
    assert.equal(result.probCal.tempInSample, 1.1);
    assert.equal(result.probCal.biasInSample, 0.02);
    assert.equal(result.probCal.sampleGate.passed, false);
    assert.equal(result.probCal.sampleCount, 1);
    assert.equal(result.probCal.espnCount, 1);
    assert.equal(result.probCal.fitCount, 1);
    assert.equal(result.probCal.holdoutCount, 0);
    assert.equal(result.probCal.evaluationScope, C.EVALUATION_SCOPES.IN_SAMPLE);
    assert.equal(result.probCal.sourceLabel, "ESPN Archive + Live (1G · 0S)");

    const kept = C.runEspnCalibration({ ratingStore, scores: [], isGameConcluded: () => true });
    assert.equal(kept.changed, false);
    assert.equal(kept.probCal, result.probCal);
  });

  it("reports neutral active metrics when the holdout gate fails", () => {
    const ratingStore = { calibration: C.createDefaultCalibration() };
    const deps = {
      ratingStore,
      scores: [{
        id: "g1", sport: "basketball", league: "NBA", home: "BOS", away: "LAL",
        homeFull: "Boston Celtics", awayFull: "Los Angeles Lakers",
        homeScore: 110, awayScore: 100, status: "Final", completed: true,
        startTimestamp: 1000, source: "ESPN"
      }],
      isGameConcluded: (g) => Boolean(g.completed),
      normalizeTeamKey: (s) => String(s).toLowerCase().replace(/\s+/g, ""),
      getSportHfa: () => 60,
      sportPythExp: { basketball: 13.91 },
      getLeagueScoringBaseline: () => ({ avg: 110, homeAdv: 3 }),
      toPointsShare: (p) => p,
      poissonPMF: () => 0,
      glicko2Step: (p) => p,
      fitCalibrationTemperature: () => ({ temp: 1.1, bias: 0.02 }),
      computeReliabilityBins: (_samples, temp) => ({ brierCal: temp === 1 ? 0.25 : 0.10, eceCal: temp === 1 ? 0.05 : 0.02, bins: [] })
    };
    const result = C.runEspnCalibration(deps);
    assert.equal(result.probCal.sampleGate.passed, false);
    assert.equal(result.probCal.temp, 1.0);
    assert.equal(result.probCal.brierCal, 0.25, "failed gate must report neutral active Brier, not fitted Brier");
    assert.equal(result.probCal.eceCal, 0.05);
    assert.equal(result.probCal.brierInSample, 0.10);
  });

  it("runs tennis calibration and infers Grand Slam formats from local stored odds and set scores", () => {
    const tennis = require("../sim-tennis.js");
    const sim = require("../sim-models.js");
    function mulberry32(seed) {
      let a = seed;
      return () => {
        a |= 0; a = (a + 0x6D2B79F5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    const rng = mulberry32(42), prior = C.DEFAULT_TENNIS_SERVE_EDGE, trueEdge = 0.12;
    const amFromProb = (p) => p >= 0.5 ? -Math.round(100 * p / (1 - p)) : Math.round(100 * (1 - p) / p);
    const games = [], snaps = {};
    for (let i = 0; i < 160; i++) {
      const major = i % 3 === 0, bestOf5 = major;
      const pPoint = 0.35 + 0.30 * ((i * 37) % 100) / 100;
      const detail = tennis.tennisTwoServerMatchDetail(pPoint, bestOf5, !major, trueEdge);
      const market = tennis.tennisTwoServerMatchDetail(pPoint, bestOf5, !major, prior);
      const homeWon = rng() < detail.pMatchHome;
      const opts = bestOf5 ? [[3, 0], [0, 3], [3, 1], [1, 3], [3, 2], [2, 3]] : [[2, 0], [0, 2], [2, 1], [1, 2]];
      const probs = opts.map(([h, a]) => tennis.tennisMatchSetScoreProb(detail.pSetHome, detail.pFinalSetHome, bestOf5, h, a));
      let u = rng() * probs.reduce((x, y) => x + y, 0), idx = 0;
      for (; idx < opts.length - 1; idx++) { u -= probs[idx]; if (u <= 0) break; }
      let [h, a] = opts[idx];
      if ((h > a) !== homeWon) [h, a] = [a, h];
      const id = `tennis_${i}`;
      games.push({
        id, sport: "tennis", league: major ? "ATP" : (i % 2 ? "ATP" : "WTA"),
        name: major ? "Wimbledon" : "ATP Tour", home: "Player A", away: "Player B",
        homeScore: h, awayScore: a, status: "Final", completed: true,
        startTimestamp: 1700000000000 + i * 86400000, source: "ESPN"
      });
      snaps[id] = { openHomeMl: amFromProb(market.pMatchHome), openAwayMl: amFromProb(1 - market.pMatchHome) };
    }
    const rec = C.runTennisCalibration({
      scores: games, pregameSnapshots: snaps, tennis: sim,
      dedupeGamesList: (x) => x, isGameConcluded: (g) => g.completed, normalizeTeamKey: (s) => s
    });
    assert.equal(rec.sampleCount, 160);
    assert.equal(rec.setScoreCount, 160);
    assert.equal(rec.evaluationScope, C.EVALUATION_SCOPES.OUT_OF_SAMPLE);
    assert.ok(rec.serveEdgeInSample >= 0.02 && rec.serveEdgeInSample <= 0.14);
    assert.ok(rec.serveEdge >= 0.02 && rec.serveEdge <= 0.14);
    assert.equal(rec.sampleGate.minSamples, 12);
    assert.equal(rec.sampleGate.minHoldout, 5);
    assert.equal(rec.grandSlam.wimbledon.bestOf5, true);
    assert.equal(rec.grandSlam.wimbledon.finalSetSuperTiebreak, false);

    const storeCal = { tennis: rec };
    const active = C.getActiveTennisCalibration(storeCal);
    assert.equal(active.applied, rec.sampleGate.passed);
    assert.ok(Number.isFinite(active.serveEdge));
    const menFormat = tennis.inferTennisFormat({ league: "ATP", name: "Wimbledon", calibration: rec });
    assert.equal(menFormat.bestOf5, true);
    assert.equal(menFormat.calibratedFormat, true);
    const womenFormat = tennis.inferTennisFormat({ league: "WTA", name: "Wimbledon Women", calibration: rec });
    assert.equal(womenFormat.bestOf5, false);
    assert.ok(Math.abs(womenFormat.serveEdge - rec.serveEdge) < 1e-9);
  });

  it("applies the fitted tennis serve edge only when holdout log-loss improves", () => {
    const prior = C.DEFAULT_TENNIS_SERVE_EDGE;
    let inverseCalls = 0;
    const tennis = {
      tennisPointProbFromTwoServerMatch(target) {
        inverseCalls++;
        return target;
      },
      tennisTwoServerMatchProb(p) { return p; },
      tennisTwoServerMatchDetail(p, bestOf5, finalSetSuperTb, edge) {
        return {
          pPointHome: p, pSetHome: p + edge, pFinalSetHome: p + edge,
          pTiebreakHome: p, pMatchHome: p,
          finalSetSuperTiebreak: Boolean(finalSetSuperTb),
          bestOf5: Boolean(bestOf5), serveEdge: edge
        };
      },
      tennisMatchSetScoreProb(pSetHome, pFinalSetHome, bestOf5, homeSets, awaySets) {
        if (bestOf5) return 0.5;
        const pHome = Math.max(0.01, Math.min(0.99, pSetHome));
        return homeSets > awaySets ? pHome : 1 - pHome;
      }
    };
    const base = 1700000000000;
    const makeGames = (n, homeSetWins, startMs, prefix, bestOf = 3) => {
      const games = [], snaps = {};
      const winSets = bestOf === 5 ? 3 : 2;
      for (let i = 0; i < n; i++) {
        const id = `${prefix}_${i}`;
        games.push({
          id, sport: "tennis", league: "ATP", name: "ATP Tour",
          home: "Player A", away: "Player B",
          homeScore: homeSetWins ? winSets : 0, awayScore: homeSetWins ? 0 : winSets,
          bestOf, status: "Final", completed: true,
          startTimestamp: startMs + i * 86400000, source: "ESPN"
        });
        snaps[id] = { openHomeMl: -110, openAwayMl: -110 };
      }
      return { games, snaps };
    };
    const run = (fitHomeWins, holdoutHomeWins, holdoutBestOf5 = false) => {
      const fit = makeGames(112, fitHomeWins, base, "fit", 3);
      const hold = makeGames(48, holdoutHomeWins, base + 112 * 86400000, "hold", holdoutBestOf5 ? 5 : 3);
      return C.runTennisCalibration({
        scores: fit.games.concat(hold.games),
        pregameSnapshots: { ...fit.snaps, ...hold.snaps },
        tennis,
        dedupeGamesList: (x) => x,
        isGameConcluded: (g) => g.completed,
        normalizeTeamKey: (s) => s
      });
    };

    const improved = run(true, true);
    assert.equal(improved.sampleCount, 160);
    assert.equal(improved.evaluationScope, C.EVALUATION_SCOPES.OUT_OF_SAMPLE);
    assert.equal(improved.sampleGate.passed, true);
    assert.ok(improved.serveEdgeInSample > prior + 0.01, `Expected a higher fitted edge, got ${improved.serveEdgeInSample}`);
    assert.ok(improved.serveEdge > prior, "The applied edge must move above the prior");
    assert.ok(improved.logLossHoldout < improved.priorLogLossHoldout);
    assert.ok(inverseCalls > 0, "The fit must use the two-server inversion");

    const notImproved = run(true, false);
    assert.equal(notImproved.sampleCount, 160);
    assert.equal(notImproved.evaluationScope, C.EVALUATION_SCOPES.OUT_OF_SAMPLE);
    assert.equal(notImproved.sampleGate.passed, false, "A non-improving holdout must fail the gate");
    assert.equal(notImproved.serveEdge, prior, "The applied edge must stay at the prior");
    assert.ok(notImproved.serveEdgeInSample > prior + 0.01, `Expected a higher fitted edge, got ${notImproved.serveEdgeInSample}`);
    assert.ok(notImproved.logLossHoldout >= notImproved.priorLogLossHoldout);
    const active = C.getActiveTennisCalibration({ tennis: notImproved });
    assert.equal(active.applied, false);
    assert.equal(active.serveEdge, prior);

    // Tie case: the fitted edge has the same holdout loss as the prior edge.
    // The old +0.001 tolerance would pass this; the strict gate must not.
    const tied = run(true, true, true);
    assert.equal(tied.sampleCount, 160);
    assert.equal(tied.evaluationScope, C.EVALUATION_SCOPES.OUT_OF_SAMPLE);
    assert.equal(tied.sampleGate.passed, false, "A tied holdout must fail the strict gate");
    assert.equal(tied.serveEdge, prior, "A tied holdout must keep the prior edge");
    assert.equal(tied.logLossHoldout, tied.priorLogLossHoldout, "The tie case must have equal holdout losses");
    assert.ok(tied.serveEdgeInSample > prior + 0.01, `Expected a higher fitted edge, got ${tied.serveEdgeInSample}`);
  });

  it("computes paired gate diagnostics and shrinks tennis probabilities toward the market", () => {
    const shortDiag = C.computeCalibrationGateDiagnostics([0.2, 0.2], [0.1, 0.1]);
    assert.equal(shortDiag.n, 2);
    assert.equal(shortDiag.meanDiff, null);
    assert.equal(shortDiag.statisticallySignificant, false);

    const diag = C.computeCalibrationGateDiagnostics(new Array(20).fill(0.36), new Array(20).fill(0.16), { alpha: 0.05 });
    assert.ok(diag.meanDiff <= -0.199 && diag.meanDiff >= -0.201);
    assert.equal(diag.seDiff, 0);
    assert.ok(diag.ci95[1] < 0, "A constant improvement must have an upper CI below zero");
    assert.equal(diag.statisticallySignificant, true);
    assert.ok(diag.minDetectableBrierDiff80Power >= 0);

    const tied = C.computeCalibrationGateDiagnostics([0.2, 0.4, 0.1, 0.3], [0.2, 0.4, 0.1, 0.3]);
    assert.equal(tied.meanDiff, 0);
    assert.equal(tied.statisticallySignificant, false);

    const miss = C.shrinkMatchupTowardMarket(0.7, null);
    assert.equal(miss.blendedProb, 0.7);
    assert.equal(miss.marketWeight, 0);
    const shr = C.shrinkMatchupTowardMarket(0.8, 0.5, { overround: 0, sampleSize: 40, baseMarketWeight: 0.58 });
    assert.ok(shr.blendedProb > 0.5 && shr.blendedProb < 0.8);
    assert.ok(shr.marketWeight >= 0.25 && shr.marketWeight <= 0.88);
    assert.ok(shr.rawLogitGap > 0);
    const capped = C.shrinkMatchupTowardMarket(0.99, 0.01, { overround: 0, maxLogitGap: 0.3 });
    assert.equal(capped.wasGapCapped, true);
    assert.ok(Math.abs(capped.cappedLogitGap) <= 0.3);
  });

  it("adds Dixon-Coles low-score tau to calibration soccer draw estimates", () => {
    const poissonPMF = (k, lam) => Math.exp(-lam) * Math.pow(lam, k) / [1, 1, 2, 6, 24, 120, 720, 5040, 40320][k];
    const h = { n: 10, pf: 15, pa: 10 };
    const a = { n: 10, pf: 12, pa: 13 };
    const independent = C.estimateSoccerDrawProb(h, a, 1.35, poissonPMF, { rho: 0 });
    const dc = C.estimateSoccerDrawProb(h, a, 1.35, poissonPMF, { rho: -0.11 });
    assert.ok(dc > independent, `Negative rho must raise draws (${dc} vs ${independent})`);
    assert.ok(dc > 0 && dc < 1);
  });

  it("uses tour/surface priors and walk-forward tennis calibration without outcome or postgame-odds leakage", () => {
    const tennis = require("../sim-tennis.js");
    const atpWimbledon = tennis.classifyTennisContext({ league: "ATP", name: "Wimbledon" });
    assert.equal(atpWimbledon.tour, "atp");
    assert.equal(atpWimbledon.surface, "grass");
    assert.equal(atpWimbledon.bestOf5, true);
    const tournamentOnly = tennis.classifyTennisContext({ league: "ATP", tournament: "Wimbledon" });
    assert.equal(tournamentOnly.surface, "grass");
    assert.equal(tournamentOnly.bestOf5, true);
    const wta = tennis.classifyTennisContext({ league: "WTA", name: "Wimbledon Women" });
    assert.equal(wta.gender, "women");
    assert.equal(wta.bestOf5, false);
    const fmt = tennis.inferTennisFormat({ league: "ATP", name: "Wimbledon" });
    assert.equal(fmt.bestOf5, true);
    assert.ok(Math.abs(fmt.serveEdge - 0.082) < 1e-12, "Uncalibrated ATP grass must use the tour/surface prior");

    const start = 1700000000000;
    const games = [{
      id: "wta_bo5_score", sport: "tennis", league: "WTA", name: "Wimbledon Women",
      home: "Player A", away: "Player B", homeScore: 3, awayScore: 2,
      status: "Final", completed: true, startTimestamp: start, source: "ESPN"
    }];
    const post = C.runTennisCalibration({
      scores: games,
      pregameSnapshots: { wta_bo5_score: { openHomeMl: -110, openAwayMl: -110, snapshotTimestamp: start + 3600000 } },
      tennis,
      dedupeGamesList: (x) => x,
      isGameConcluded: (g) => g.completed,
      normalizeTeamKey: (s) => s
    });
    assert.equal(post.grandSlam.wimbledon.bestOf5, false, "Women's Grand Slam must stay Best of 3");
    assert.equal(post.oddsMatchCount, 0, "Post-start snapshot odds must be rejected");
    assert.equal(post.sampleCount, 0);
    assert.equal(post.evaluationScope, C.EVALUATION_SCOPES.BASELINE);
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
