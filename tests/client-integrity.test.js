const test = require("node:test");
const assert = require("node:assert/strict");
const { createKellyOptimizer } = require("../kelly-optimizer.js");
const BT = require("../backtest-harness.js");

function optimizer() {
  return createKellyOptimizer({
    projectCorrelationToPSD(matrix) {
      return { matrix, projected: false, minEigBefore: 1 };
    },
    projectCappedSimplex(values, indices, caps, limit, out) {
      let total = 0;
      for (const i of indices) {
        out[i] = Math.max(0, Math.min(values[i], caps[i]));
        total += out[i];
      }
      if (total > limit) {
        for (const i of indices) out[i] *= limit / total;
      }
    }
  });
}
const bet = {
  sport: "basketball", gameId: "a",
  ev: 0.2, prob: 0.6, odds: 100, quoteAgeMin: 0
};

test("cross-game risk appears in portfolio reporting", () => {
  const out = optimizer().solvePortfolioKelly([
    bet, { ...bet, gameId: "b" }
  ]);
  assert.ok(out.qpMeta.crossGameVariance > 0);
  assert.ok(Number.isFinite(out.qpMeta.portfolioVolPct));
  assert.equal(out.qpMeta.riskMetricScope, "model-implied; not realized historical Sharpe");
  assert.equal(out.qpMeta.unknownQuoteAgePolicy, "maximum-existing-haircut");
  assert.ok(out.reduce((s, b) => s + b.portfolioKellyPct, 0) <= 25);
});

test("zero Kelly and explicit missing model inputs produce no positions", () => {
  assert.deepEqual(optimizer().solvePortfolioKelly([bet], 0.25, 0), []);
  assert.deepEqual(optimizer().solvePortfolioKelly([
    { ...bet, missingModelData: true }
  ]), []);
  assert.deepEqual(optimizer().solvePortfolioKelly([
    { ...bet, missingMarketData: true }
  ]), []);
});

test("unknown age is more conservative than a fresh quote", () => {
  const fresh = optimizer().solvePortfolioKelly([bet])[0];
  const unknown = optimizer().solvePortfolioKelly([
    { ...bet, quoteAgeMin: null }
  ])[0];
  assert.ok(unknown.portfolioKellyPct < fresh.portfolioKellyPct);
});

test("zero posterior SD is preserved; malformed SD is rejected", () => {
  const wideOddsBet = { ...bet, prob: 0.85, odds: 2000 };
  const exact = optimizer().solvePortfolioKelly([
    { ...wideOddsBet, posteriorSd: 0 }
  ]);
  const fallback = optimizer().solvePortfolioKelly([wideOddsBet]);
  assert.ok(exact[0].portfolioKellyPct > fallback[0].portfolioKellyPct);
  for (const posteriorSd of [-1, NaN, "0.04"]) {
    assert.deepEqual(optimizer().solvePortfolioKelly([
      { ...bet, posteriorSd }
    ]), []);
  }
});

test("only synchronized pregame snapshots supply missing open odds", () => {
  const games = [{ id: "1", startTimestamp: 10000 }];
  const quote = {
    homeMl: -110, awayMl: 100, capturedAt: 9000,
    book: "example", market: "moneyline"
  };
  const good = BT.attachLocalSnapshotOdds(games, { "1": { open: quote } });
  assert.equal(good.snapshotOddsMatched, 1);
  for (const bad of [
    { ...quote, capturedAt: 10000 },
    { ...quote, capturedAt: "0" },
    { ...quote, capturedAt: undefined },
    { ...quote, providerTimestamp: 9500 },
    { ...quote, book: "" },
    { ...quote, market: "spread" }
  ]) {
    const result = BT.attachLocalSnapshotOdds(games, { "1": { open: bad } });
    assert.equal(result.snapshotOddsMatched, 0);
    assert.equal(result.rejectedSnapshotPairs, 1);
    assert.equal(result.games[0].openHomeOdds, undefined);
  }
});

test("closing quote needs isClosing and must follow open capture", () => {
  const games = [{ id: "1", startTimestamp: 10000 }];
  const open = {
    homeMl: -110, awayMl: 100, capturedAt: 9000,
    book: "example", market: "moneyline"
  };
  const close = {
    homeMl: -120, awayMl: 105, capturedAt: 9500,
    book: "example", market: "moneyline", isClosing: true
  };
  const good = BT.attachLocalSnapshotOdds(games, { "1": { open, close } });
  assert.equal(good.games[0].closeHomeOdds, -120);
  for (const bad of [
    { ...close, isClosing: false },
    { ...close, capturedAt: 8500 },
    { ...close, book: "other-book" }
  ]) {
    const result = BT.attachLocalSnapshotOdds(games, { "1": { open, close: bad } });
    assert.equal(result.games[0].closeHomeOdds, undefined);
    assert.equal(result.rejectedSnapshotPairs, 1);
  }
});

test("flat client snapshots need trusted provenance and pregame timing", () => {
  const games = [{ id: "1", startTimestamp: 10000 }];
  const trusted = {
    openHomeMl: -110, openAwayMl: 100, openTs: 9000, openSource: "ESPN Live Poll",
    closeHomeMl: -120, closeAwayMl: 105, closeTs: 9500, frozen: true
  };
  const good = BT.attachLocalSnapshotOdds(games, { "1": trusted });
  assert.equal(good.snapshotOddsMatched, 1);
  assert.equal(good.games[0].openHomeOdds, -110);
  assert.equal(good.games[0].closeHomeOdds, -120);
  assert.equal(good.rejectedSnapshotPairs, 0);
  for (const bad of [
    { ...trusted, openTs: 10000 },
    { ...trusted, openTs: undefined, capturedAt: undefined },
    { ...trusted, openSource: "unknown" }
  ]) {
    const result = BT.attachLocalSnapshotOdds(games, { "1": bad });
    assert.equal(result.snapshotOddsMatched, 0);
    assert.ok(result.rejectedSnapshotPairs >= 1);
    assert.equal(result.games[0].openHomeOdds, undefined);
    assert.equal(result.games[0].closeHomeOdds, undefined);
  }
  const badClose = BT.attachLocalSnapshotOdds(games, {
    "1": { ...trusted, closeTs: 10000 }
  });
  assert.equal(badClose.snapshotOddsMatched, 1);
  assert.equal(badClose.games[0].closeHomeOdds, undefined);
  assert.equal(badClose.rejectedSnapshotPairs, 1);
  const core = BT.attachLocalSnapshotOdds(games, {
    "1": {
      openHomeMl: -110, openAwayMl: 100, openTs: 10000, openSource: "ESPN Core v2",
      closeHomeMl: -120, closeAwayMl: 105, closeTs: 10000, frozen: true
    }
  });
  assert.equal(core.snapshotOddsMatched, 1);
  assert.equal(core.games[0].closeHomeOdds, -120);
});

test("legacy latest quotes and separate ledger prices do not become a market", () => {
  const result = BT.attachLocalSnapshotOdds(
    [{ id: "1", startTimestamp: 10000 }],
    { "1": { latest: { homeMl: -110, awayMl: 100 } } },
    [
      { gameId: "1", side: "HOME", odds: -110 },
      { gameId: "1", side: "AWAY", odds: 100 }
    ]
  );
  assert.equal(result.games[0].openHomeOdds, undefined);
  assert.equal(result.games[0].closeHomeOdds, undefined);
  assert.equal(result.ledgerOddsMatched, 0);
});

test("prop history must be timestamped and available before prediction time", () => {
  assert.equal(BT.runPropBacktest([null, undefined, "bad"]).count, 0);
  const untimestamped = BT.runPropBacktest([
    { actual: 12, line: 10.5, history: [8, 9, 10] }
  ]);
  assert.equal(untimestamped.count, 0);
  const mixed = BT.runPropBacktest([
    {
      actual: 12, line: 10.5, predictionAt: 50000, eventId: "target-game",
      history: [
        { value: 8, eventId: "prior-1", observedAt: 10000, availableAt: 10000 },
        { value: 10, eventId: "prior-2", observedAt: 20000, availableAt: 20000 }
      ]
    },
    {
      actual: 12, line: 10.5, predictionAt: 50000, eventId: "target-game",
      history: [
        { value: 8, eventId: "prior-1", observedAt: 10000, availableAt: 10000 },
        { value: 9, eventId: "prior-2", observedAt: 60000, availableAt: 60000 },
        { value: 10, eventId: "prior-3", observedAt: 70000, availableAt: 70000 }
      ]
    }
  ]);
  assert.equal(mixed.count, 1);
  // Same-event observations and missing observation time are not prior evidence.
  const sameEvent = BT.runPropBacktest([
    {
      actual: 12, line: 10.5, predictionAt: 50000, eventId: "target-game",
      history: [
        { value: 8, eventId: "target-game", observedAt: 10000, availableAt: 10000 },
        { value: 10, eventId: "priorp", observedAt: 20000, availableAt: 20000 }
      ]
    }
  ]);
  assert.equal(sameEvent.count, 0);
  const noObserved = BT.runPropBacktest([
    {
      actual: 12, line: 10.5, predictionAt: 50000, eventId: "target-game",
      history: [
        { value: 8, eventId: "prior-1", availableAt: 10000 },
        { value: 10, eventId: "prior-2", availableAt: 20000 }
      ]
    }
  ]);
  assert.equal(noObserved.count, 0);
});
