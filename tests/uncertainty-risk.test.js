"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const BM = require("../betting-math.js");
const KO = require("../kelly-optimizer.js");
const PC = require("../prop-correlations.js");
const BT = require("../backtest-harness.js");

function optimizer(deps = {}) {
  return KO.createKellyOptimizer({
    projectCorrelationToPSD(matrix) { return { matrix, projected: false, minEigBefore: 1 }; },
    projectCappedSimplex(values, indices, caps, limit, out) {
      let total = 0;
      for (const i of indices) { out[i] = Math.max(0, Math.min(values[i], caps[i])); total += out[i]; }
      if (total > limit) for (const i of indices) out[i] *= limit / total;
    },
    ...deps
  });
}

test("posterior SD grows for thin samples and calibration error", () => {
  assert.equal(BM.resolvePosteriorSd(0.04), 0.04);
  assert.equal(BM.resolvePosteriorSd(0.12), 0.12);
  const thin = BM.resolvePosteriorSd({ sampleSize: 8, calibrationError: 0.02, baseSd: 0.04 });
  const thick = BM.resolvePosteriorSd({ sampleSize: 400, calibrationError: 0.02, baseSd: 0.04 });
  const noisy = BM.resolvePosteriorSd({ sampleSize: 400, calibrationError: 0.12, baseSd: 0.04 });
  assert.ok(thin > thick, "thin samples must widen posterior SD");
  assert.ok(noisy > thick, "calibration error must widen posterior SD");
  assert.ok(thin <= 0.35 && thick >= 0.04);

  const thinKelly = BM.quantKellySizing(0.62, -110, { sampleSize: 8, calibrationError: 0.03 }, 0.25, 0.5);
  const thickKelly = BM.quantKellySizing(0.62, -110, { sampleSize: 400, calibrationError: 0.03 }, 0.25, 0.5);
  assert.ok(thinKelly.kellyPct < thickKelly.kellyPct, "thin-sample Kelly must size smaller");
  assert.ok(thinKelly.shrinkWeight > thickKelly.shrinkWeight);
});

test("portfolio Kelly uses sample size and calibration error for variance", () => {
  const base = { sport: "basketball", gameId: "g1", ev: 0.08, prob: 0.6, odds: 110, quoteAgeMin: 1, sizingEligible: true };
  const thin = optimizer().solvePortfolioKelly([{ ...base, sampleSize: 8, calibrationError: 0.04 }]);
  const thick = optimizer().solvePortfolioKelly([{ ...base, sampleSize: 500, calibrationError: 0.01 }]);
  assert.ok(thin.length === 1 && thick.length === 1);
  assert.ok(thin[0].portfolioKellyPct < thick[0].portfolioKellyPct, "thin-sample bet must size smaller");
  assert.deepEqual(optimizer().solvePortfolioKelly([{ ...base, posteriorSd: "0.04" }]), []);
  assert.deepEqual(optimizer().solvePortfolioKelly([{ ...base, posteriorSd: -1 }]), []);
});

test("cross-market empirical correlation reads keyedVals and shrinks toward prior", () => {
  const playerStats = new Map([[
    "basketball|p1",
    { stats: { Points: { keyedVals: { g1: 30, g2: 22, g3: 28, g4: 35, g5: 18, g6: 26 } }, Rebounds: { keyedVals: { g1: 12, g2: 8, g3: 11, g4: 14, g5: 6, g6: 10 } } } }
  ]]);
  const res = PC.estimateCrossMarketCorrelation(
    { sport: "basketball", player: "P1", market: "Points" },
    { sport: "basketball", player: "P1", market: "Rebounds" },
    { ratingStore: { playerStats }, structuralPrior: 0.1, minSharedGames: 5, shrinkageK: 10 }
  );
  assert.equal(res.empirical, true);
  assert.equal(res.nShared, 6);
  assert.ok(res.rho > 0.3 && res.rho < 1, `shrunk rho should stay positive, got ${res.rho}`);
  assert.ok(res.rho > 0.1, "shrunk rho must stay above the structural prior");
  const fallback = PC.estimateCrossMarketCorrelation(
    { sport: "basketball", team: "BOS", market: "Spread" },
    { sport: "basketball", team: "BOS", market: "Total" },
    { ratingStore: { playerStats }, structuralPrior: 0.2 }
  );
  assert.equal(fallback.empirical, false);
  assert.equal(fallback.rho, 0.2);

  const teamStats = new Map([[
    "basketball|bos",
    { keyedVals: { Spread: { g1: -3, g2: -5, g3: -2, g4: -6, g5: -4 }, Total: { g1: 220, g2: 228, g3: 214, g4: 232, g5: 224 } } }
  ]]);
  const teamRes = PC.estimateCrossMarketCorrelation(
    { sport: "basketball", team: "BOS", market: "Spread" },
    { sport: "basketball", team: "BOS", market: "Total" },
    { ratingStore: { teamStats }, structuralPrior: 0.1, minSharedGames: 4 }
  );
  assert.equal(teamRes.empirical, true);
  assert.equal(teamRes.nShared, 5);
});

test("kelly optimizer uses empirical correlation when supplied", () => {
  const a = { sport: "basketball", gameId: "g1", team: "BOS", market: "Spread", side: "HOME" };
  const b = { sport: "basketball", gameId: "g1", team: "BOS", market: "Total", side: "OVER" };
  const structural = optimizer().estimateBetCorrelation(a, b);
  const empirical = optimizer({
    empiricalCorrelation: () => ({ rho: 0.77, empirical: true, nShared: 12 })
  }).estimateBetCorrelation(a, b);
  assert.notEqual(empirical, structural);
  assert.equal(empirical, 0.77);
  const fallback = optimizer({
    empiricalCorrelation: () => ({ rho: 0.77, empirical: false, nShared: 2 })
  }).estimateBetCorrelation(a, b);
  assert.equal(fallback, structural);
});

test("block bootstrap CIs are deterministic and cover the sample mean", () => {
  const values = [0.04, -0.02, 0.06, 0.01, -0.03, 0.05, 0.02, 0.03, -0.01, 0.07, 0.0, 0.04];
  const a = BT.blockBootstrapCi(values, (s) => s.reduce((x, y) => x + y, 0) / s.length, { reps: 300, blockSize: 3, seed: 7 });
  const b = BT.blockBootstrapCi(values, (s) => s.reduce((x, y) => x + y, 0) / s.length, { reps: 300, blockSize: 3, seed: 7 });
  assert.deepEqual(a, b);
  assert.equal(a.reps, 300);
  assert.equal(a.blockSize, 3);
  assert.ok(a.ci95[0] <= a.ci95[1]);
  const mean = values.reduce((x, y) => x + y, 0) / values.length;
  assert.ok(a.ci95[0] <= mean && mean <= a.ci95[1], "CI must cover the sample mean");
  const empty = BT.blockBootstrapCi([], (s) => 0, {});
  assert.deepEqual(empty.ci95, [null, null]);
});

test("matchup backtest emits deterministic bootstrap CIs", () => {
  const teams = ["BOS", "LAL", "MIA", "DEN", "GSW", "PHX", "MIL", "NYK"];
  const games = Array.from({ length: 8 }, (_, i) => {
    const homeWon = i % 2 === 0;
    const home = teams[i % teams.length], away = teams[(i + 3) % teams.length];
    return {
      id: `boot-${i}`, sport: "basketball", league: "NBA", home, away, homeTeam: home, awayTeam: away,
      homeScore: homeWon ? 112 : 96, awayScore: homeWon ? 96 : 112,
      openHomeOdds: -110, openAwayOdds: -110, closeHomeOdds: -120, closeAwayOdds: 100,
      dateMs: 1700000000000 + i * 86400000, startTimestamp: 1700000000000 + i * 86400000,
      status: "Final", completed: true, source: "ESPN"
    };
  });
  const opts = { evThreshold: -5, minGamesGate: 1, minBetsGate: 1, bootstrapReps: 120, bootstrapBlockSize: 2, bootstrapSeed: 99 };
  const a = BT.runMatchupBacktest(games, opts);
  const b = BT.runMatchupBacktest(games, opts);
  assert.deepEqual(a.roiBootstrapCi95, b.roiBootstrapCi95);
  assert.deepEqual(a.clvBootstrapCi95, b.clvBootstrapCi95);
  assert.deepEqual(a.sharpeBootstrapCi95, b.sharpeBootstrapCi95);
  assert.equal(a.bootstrapMeta.method, "moving-block-bootstrap");
  assert.equal(a.bootstrapMeta.reps, 120);
  assert.equal(a.bootstrapMeta.blockSize, 2);
  assert.ok(Array.isArray(a.roiBootstrapCi95) && a.roiBootstrapCi95.length === 2);
  assert.ok(Array.isArray(a.clvBootstrapCi95) && a.clvBootstrapCi95.length === 2);
  assert.ok(Array.isArray(a.sharpeBootstrapCi95) && a.sharpeBootstrapCi95.length === 2);
  const empty = BT.runMatchupBacktest([], {});
  assert.deepEqual(empty.roiBootstrapCi95, [null, null]);
  assert.equal(empty.bootstrapMeta, null);
});
