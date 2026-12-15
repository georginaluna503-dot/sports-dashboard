"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { loadAppUi, gameFixture, ledgerRows } = require("./app-ui-harness.js");

function loadUpgradeStack() {
  const { sandbox } = loadAppUi();
  return { sandbox, state: sandbox.window.__QUANT_STATE__ };
}

describe("In-Dashboard Institutional Upgrades Hot-Path Suite", () => {
  it("resolves fresh multi-book consensus inside PIT snapshots without mutating games", async () => {
    const { sandbox, state } = loadUpgradeStack();
    const { DataFeeds: DF, DashboardPitStore: PIT, EspnMultiBookAggregator: Agg } = sandbox.window;
    const kickoff = Date.now() + 4 * 3600 * 1000;
    const event = gameFixture({
      id: "evt_nba_001",
      startTimestamp: kickoff
    });
    const expected = Agg.aggregateMultiBookProviders(event.allOdds);
    const snap = await PIT.recordPointInTimeOddsSnapshot(event);
    assert.ok(snap);
    assert.equal(snap.isPreMatch, true);
    assert.equal(snap.spread, -4.5);
    assert.equal(snap.providerCount, expected.providerCount);
    assert.equal(snap.dispersionBps, expected.dispersionBps);
    assert.ok(snap.dispersionBps > 0, "PIT snapshot must store multi-book dispersion");
    assert.equal(event.oddsConsensus, undefined, "PIT snapshot must resolve consensus without mutating input");
    const traj = await PIT.getEventPitTrajectory("evt_nba_001");
    assert.ok(traj && traj.snapshotCount >= 1);

    const stale = { providerCount: 2, dispersionBps: 0 };
    const liveGame = gameFixture({
      id: "evt_nba_client",
      startTimestamp: kickoff,
      oddsConsensus: stale,
      providerCount: 2,
      dispersionBps: 0
    });
    DF.recordClientOddsSnapshots([liveGame], Date.now());
    assert.equal(liveGame.oddsConsensus, stale, "Snapshot path must not mutate caller game consensus");
    assert.ok(state.pregameSnapshots.evt_nba_client);
    const clientTraj = await PIT.getEventPitTrajectory("evt_nba_client");
    assert.ok(clientTraj && clientTraj.closer.providerCount === expected.providerCount && clientTraj.closer.dispersionBps > 0);

    const unpriced = gameFixture({
      id: "evt_nba_unpriced",
      startTimestamp: kickoff,
      allOdds: [
        { provider: { name: "BookX" }, spread: -3 },
        { provider: { name: "BookY" }, spread: -2.5 },
        { provider: { name: "BookZ" }, spread: -3.5 }
      ],
      oddsConsensus: stale,
      providerCount: 2,
      dispersionBps: 99
    });
    const unpricedSnap = await PIT.recordPointInTimeOddsSnapshot(unpriced);
    assert.equal(unpricedSnap.providerCount, 3);
    assert.equal(unpricedSnap.dispersionBps, 0, "Unpriceable current odds must invalidate stale consensus dispersion");
  });

  it("routes multi-book consensus and best executable lines through the aggregator", () => {
    const { sandbox } = loadUpgradeStack();
    const { QuantEngine: QE, EspnMultiBookAggregator: Agg } = sandbox.window;
    assert.ok(Agg);
    const books = gameFixture().allOdds;
    const agg = Agg.aggregateMultiBookProviders(books);
    const viaBridge = QE.InDashboardUpgrades.getMultiBookConsensus(books);
    assert.ok(agg);
    assert.equal(agg.providerCount, 2);
    assert.ok(Math.abs(agg.consensusHomeProb + agg.consensusAwayProb - 1) < 1e-9);
    assert.equal(agg.bestExecutableHomeMl, -190);
    assert.equal(agg.bestHomeBook, "DraftKings");
    assert.equal(agg.bestExecutableAwayMl, 170);
    assert.equal(agg.bestAwayBook, "Pinnacle");
    assert.ok(agg.dispersionBps > 0);
    assert.equal(viaBridge.providerCount, agg.providerCount);
    assert.equal(viaBridge.bestExecutableHomeMl, agg.bestExecutableHomeMl);
    assert.equal(viaBridge.bestExecutableAwayMl, agg.bestExecutableAwayMl);
  });

  it("uses Ledoit-Wolf empirical correlation directly and through the bridge", () => {
    const { sandbox } = loadUpgradeStack();
    const { QuantEngine: QE, PropCalibration: PC } = sandbox.window;
    const pairedLogs = [
      { pts: 28, ast: 9 }, { pts: 32, ast: 11 }, { pts: 21, ast: 5 }, { pts: 35, ast: 12 },
      { pts: 19, ast: 4 }, { pts: 30, ast: 10 }, { pts: 25, ast: 7 }, { pts: 29, ast: 9 }
    ];
    const res = PC.computeEmpiricalPropCorrelation(pairedLogs, "pts", "ast", 0.15, 8);
    assert.equal(res.source, "empirical_ledoit_wolf");
    assert.equal(res.sampleSize, 8);
    assert.ok(Math.abs(res.shrinkageWeight - 0.5) < 1e-9);
    assert.ok(res.empiricalRho > 0.85);
    assert.ok(res.rho > 0.50 && res.rho < 0.85);
    const bridgeRes = QE.InDashboardUpgrades.getEmpiricalPropCorrelation(pairedLogs, "pts", "ast", 0.15, 8);
    assert.ok(Math.abs(bridgeRes.rho - res.rho) < 1e-12);
  });

  it("exposes deterministic antithetic Halton normal pairs", () => {
    const { sandbox } = loadUpgradeStack();
    const { QuantEngine: QE, HaltonQmcEngine } = sandbox.window;
    assert.ok(HaltonQmcEngine);
    const pair = QE.drawHaltonNormalPair(2, 2026, 1);
    assert.ok(Math.abs(pair[0] + pair[1]) < 1e-12);
    assert.ok(pair[0] !== 0);
    assert.deepEqual(QE.drawHaltonNormalPair(2, 2026, 1), pair);
    assert.deepEqual(QE.drawHaltonNormalPair(2, 0, 1), QE.drawHaltonNormalPair(2, 1337, 1));
  });

  it("keeps Poisson-Binomial exact mass on the flat result shape", () => {
    const { sandbox } = loadUpgradeStack();
    const { QuantEngine: QE } = sandbox.window;
    const pb = QE.computePropOverUnderProb({
      line: 2, projection: 2.1, sd: 0.8,
      market: "3-PT Made", sport: "basketball", distOverride: "POISSON_BINOMIAL"
    });
    assert.equal(pb.exactPmf, true);
    assert.equal(pb.zeroMonteCarloError, true);
    assert.equal(pb.distributionUsed, "PoissonBinomial_ExactDP");
    assert.ok(pb.pPush > 0);
    assert.ok(Math.abs(pb.pOverRaw + pb.pUnderRaw + pb.pPush - 1) < 1e-7);
    assert.ok(Math.abs(pb.pOverConditionalNoPush + pb.pUnderConditionalNoPush - 1) < 1e-9);
  });

  it("applies ledger execution feedback to the direct bridge and portfolio Kelly hot path", () => {
    const { sandbox } = loadUpgradeStack();
    const { QuantEngine: QE, LedgerController: LC } = sandbox.window;
    const rows = ledgerRows("MARKET", "spread");
    const fb = LC.computeLedgerExecutionFeedback(rows, 8);
    const adj = fb.getHaircutFor("basketball", "spread");
    assert.equal(adj.status, "active_feedback");
    assert.ok(adj.edgeHaircutProb > 0.015);
    assert.ok(adj.kellyMultiplierDampener < 1);
    const bridgeAdj = QE.InDashboardUpgrades.applyLedgerFeedbackHaircut(0.05, 10, "basketball", "spread", rows);
    assert.equal(bridgeAdj.feedbackMeta.status, "active_feedback");
    assert.ok(Math.abs(bridgeAdj.netEdge - (0.05 - adj.edgeHaircutProb)) < 1e-9);
    assert.ok(Math.abs(bridgeAdj.netStake - 10 * adj.kellyMultiplierDampener) < 1e-9);

    const bet = { id: "pf-1", gameId: "g-pf", sport: "basketball", type: "MARKET", prob: 0.62, odds: -110, ev: 0.15 };
    const fresh = QE.solvePortfolioKelly([bet], 0.25, 0.25);
    assert.equal(fresh.length, 1);
    assert.ok(fresh[0].portfolioKellyPct > 0);
    const withFeedback = QE.solvePortfolioKelly([bet], 0.25, 0.25, ledgerRows("MARKET"));
    assert.equal(withFeedback.length, 1);
    assert.equal(withFeedback[0].ledgerFeedbackStatus, "active_feedback");
    assert.ok(withFeedback[0].portfolioKellyPct < fresh[0].portfolioKellyPct);
  });
});
