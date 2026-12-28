"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { createMemoryStore } = require("../sportsdata-worker/store.mjs");
const PC = require("../sportsdata-worker/prop-clv.mjs");
const SU = require("../stats-utils.js");

test("prop_quotes and prop_closes migration defines both tables and lookup index", () => {
  const sql = fs.readFileSync(path.join(__dirname, "../sportsdata-worker/migrations/0016_prop_quotes_closes.sql"), "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS prop_quotes/);
  assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_prop_quotes_lookup/);
  assert.match(sql, /ON prop_quotes\(event_id, player_key, market, line, quoted_ts\)/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS prop_closes/);
  assert.match(sql, /PRIMARY KEY \(event_id, player_key, market, line, book\)/);
});

test("Power and Shin de-vig remove the overround and agree near even prices", () => {
  const power = PC.powerNoVigOver(-110, -110);
  const shin = PC.shinNoVigOver(-110, -110);
  assert.ok(Math.abs(power - 0.5) < 1e-6);
  assert.ok(Math.abs(shin - 0.5) < 1e-4);
  const fair = PC.fairCloseOverProb(-150, 130);
  assert.ok(fair > 0.55 && fair < 0.65, `expected fair over in 0.55-0.65, got ${fair}`);
  const fairUnder = 1 - fair;
  assert.ok(Math.abs(fair + fairUnder - 1) < 1e-9);
});

test("snapshotPropQuotes keeps two-sided props within 24h and puts Pinnacle first", () => {
  const now = 1_800_000_000_000;
  const props = [
    { eventId: "e1", player: "Jayson Tatum Jr.", market: "3PTM", line: 2.5, overOdds: -110, underOdds: -110, sportsbook: "DraftKings", startMs: now + 3600000, quoteTs: now - 60000 },
    { eventId: "e1", player: "Jayson Tatum Jr.", market: "3PTM", line: 2.5, overOdds: -105, underOdds: -115, sportsbook: "Pinnacle", startMs: now + 3600000, quoteTs: now - 60000 },
    { eventId: "e1", player: "One Sided", market: "Points", line: 20.5, overOdds: -110, underOdds: null, sportsbook: "DraftKings", startMs: now + 3600000, quoteTs: now - 60000 },
    { eventId: "e2", player: "Too Late", market: "Points", line: 20.5, overOdds: -110, underOdds: -110, sportsbook: "DraftKings", startMs: now + 30 * 3600000, quoteTs: now - 60000 }
  ];
  const { rows, counts } = PC.snapshotPropQuotes(props, { nowMs: now });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].book, "pinnacle");
  assert.equal(rows[0].playerKey, "jayson tatum");
  assert.equal(rows[0].market, "threes");
  assert.equal(counts.accepted, 2);
});

test("freezePropClosesFromQuotes stores the last pregame quote immutably and matches CLV", async () => {
  const now = 1_800_000_000_000;
  const start = now - 60000;
  const store = createMemoryStore();
  await store.savePropQuotes([
    { eventId: "evt1", playerKey: "jayson tatum", market: "points", line: 27.5, book: "pinnacle", overOdds: -140, underOdds: 120, startTs: start, quotedTs: start - 3600000 },
    { eventId: "evt1", playerKey: "jayson tatum", market: "points", line: 27.5, book: "pinnacle", overOdds: -115, underOdds: -105, startTs: start, quotedTs: start - 60000 }
  ]);
  const frozen = await PC.freezePropClosesFromQuotes(store, { nowMs: now });
  assert.equal(frozen.frozen, 1);
  const closes = await store.getPropCloses();
  assert.equal(closes.length, 1);
  assert.ok(Math.abs(closes[0].fairOver + closes[0].fairUnder - 1) < 1e-6);
  assert.equal(closes[0].overOdds, -115, "must freeze the latest pregame quote");
  assert.equal(closes[0].closedTs, start);
  // Closing a started game again must not overwrite the frozen row.
  const again = await PC.freezePropClosesFromQuotes(store, { nowMs: now + 600000 });
  assert.equal(again.frozen, 0);
  assert.equal(await store.countPropClosesByMarket().then(r => r[0].count), 1);

  await store.savePropClvPositions([{
    positionKey: "evt1|jayson tatum|points|27.5", eventId: "evt1", normalizedPlayer: "jayson tatum",
    marketKey: "points", line: 27.5, takeSide: "over", takeProb: 0.5
  }]);
  const applied = await PC.applyFrozenPropCloses(store, { nowMs: now });
  assert.equal(applied.applied, 1);
  const [pos] = await store.getPropClvPositions();
  assert.ok(Math.abs(pos.propCloseProb - closes[0].fairOver) < 1e-9);
  assert.equal(pos.closeAnchor, "pinnacle");
});

test("props funnel is sequential and assigns one primary block reason per dropped row", () => {
  const state = {
    props: [
      { id: "one", overOdds: 620, underOdds: null, lineDisplay: "25+", market: "Points Milestones", missingModelData: true },
      { id: "noprice", overOdds: -110, underOdds: null, market: "Points" },
      { id: "missing", overOdds: -110, underOdds: -110, market: "Points", missingModelData: true },
      { id: "low", overOdds: -110, underOdds: -110, market: "Points", lowSample: true },
      { id: "single", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 1, weakSingleBook: true },
      { id: "stale", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2, weakStaleQuote: true },
      { id: "noedge", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2, signal: "PASS" },
      { id: "play", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2, signal: "OVER" }
    ],
    propsPipeline: { rawCoreV2: 100, active: 8 }
  };
  const funnel = SU.computePropsFunnel(state);
  assert.equal(funnel.fetchedRaw, 100);
  assert.equal(funnel.activeEvaluated, 8);
  assert.equal(funnel.twoSided, 6);
  assert.equal(funnel.modeled, 5);
  assert.equal(funnel.multiBook, 3);
  assert.equal(funnel.playable, 1);
  assert.deepEqual(funnel.dropReasons, {
    ONE_SIDED_MILESTONE: 1, NO_TWO_SIDED_PRICE: 1, MISSING_MODEL_DATA: 1, LOW_SAMPLE: 1,
    SINGLE_BOOK_LEAN: 1, STALE_OR_FUTURE_QUOTE: 1, ANCHOR_CHECK_REQUIRED: 0, NO_EDGE_PASS: 1
  });
  for (const key of SU.PROP_FUNNEL_BLOCK_ORDER) {
    assert.equal(typeof SU.primaryPropBlockReason({ overOdds: -110, underOdds: -110 }), "string");
    assert.ok(SU.PROP_FUNNEL_BLOCK_ORDER.includes(key));
  }
});

test("bias diagnostic reports mean(model - fair) for all, OVER leans and UNDER leans", () => {
  const rows = [
    { market: "Points", sideLean: "OVER", modelRawProb: 0.62, marketFairProb: 0.50 },
    { market: "Points", sideLean: "OVER", modelRawProb: 0.64, marketFairProb: 0.50 },
    { market: "Points", sideLean: "OVER", modelRawProb: 0.63, marketFairProb: 0.50 },
    { market: "Points", sideLean: "UNDER", modelRawProb: 0.40, marketFairProb: 0.50 },
    { market: "Points", sideLean: "OVER", modelRawProb: 0.61, marketFairProb: 0.50 },
    { market: "Rebounds", sideLean: "UNDER", modelRawProb: 0.48, marketFairProb: 0.50 }
  ];
  const res = SU.computePropBiasDiagnostic(rows);
  assert.equal(res.rows, 6);
  const points = res.families.find(f => f.family === "points");
  assert.ok(Math.abs(points.over.meanDiff - 0.125) < 0.001);
  assert.ok(Math.abs(points.under.meanDiff - -0.10) < 0.001);
  assert.equal(points.n, 5);
  assert.ok(res.flagged.some(f => f.family === "points"));
});

test("frozen prop closes count as consensus CLV samples without waiting for takes", () => {
  const positions = [
    { positionKey: "k1", openProb: 0.5, propCloseProb: 0.56, takeProb: null, marketKey: "points", league: "NBA" },
    { positionKey: "k2", openProb: 0.5, propCloseProb: 0.48, takeProb: null, marketKey: "points", league: "NBA" },
    { positionKey: "k3", openProb: 0.52, propCloseProb: 0.52, takeProb: 0.54, takeSide: "over", marketKey: "assists", league: "NBA" }
  ];
  const summary = PC.summarizePropClvPositions(positions, 1796167800000);
  assert.equal(summary.n, 3, "open-to-close rows must move the counter off 0/7500");
  assert.equal(summary.taken, 1);
  assert.ok(summary.meanPct > 0 && summary.meanPct < 10);
  const byMarket = PC.summarizePropClvByMarket(positions);
  assert.equal(byMarket.find(r => r.marketKey === "points").clvN, 2);
  assert.equal(byMarket.find(r => r.marketKey === "assists").clvN, 1);
});

test("props summary blocked count is sequential and mutually exclusive", () => {
  const props = [
    { id: "one", overOdds: 620, underOdds: null, lineDisplay: "25+", market: "Points Milestones", missingModelData: true },
    { id: "noprice", overOdds: -110, underOdds: null, market: "Points" },
    { id: "missing", overOdds: -110, underOdds: -110, market: "Points", missingModelData: true },
    { id: "low", overOdds: -110, underOdds: -110, market: "Points", lowSample: true },
    { id: "single", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 1, weakSingleBook: true },
    { id: "stale", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2, weakStaleQuote: true },
    { id: "noedge", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2, signal: "PASS" },
    { id: "play", overOdds: -110, underOdds: -110, market: "Points", propBookCount: 2, signal: "OVER" }
  ];
  const state = { props, propsPipeline: { rawCoreV2: 100, active: 8 } };
  const summary = SU.buildPropsSummary(state, props);
  assert.equal(summary.blocked, 7, "blocked must equal active minus playable, not overlapping reasons");
  assert.equal(summary.activeEvaluated, 8);
  assert.equal(summary.blocked, Object.values(summary.primaryBlockReasonCounts).reduce((a, b) => a + b, 0));
  assert.ok(summary.blocked <= summary.activeEvaluated);
  assert.equal(summary.primaryBlockReasonCounts.SINGLE_BOOK_LEAN, 1);
  assert.equal(summary.primaryBlockReasonCounts.ONE_SIDED_MILESTONE, 1);
});

test("prop_closes ignores post-start quotes and stays immutable on refreeze", async () => {
  const start = 1_800_000_000_000;
  const store = createMemoryStore();
  await store.savePropQuotes([
    { eventId: "evt-late", playerKey: "luka doncic", market: "points", line: 30.5, book: "pinnacle", overOdds: -120, underOdds: 100, startTs: start, quotedTs: start - 300000 },
    { eventId: "evt-late", playerKey: "luka doncic", market: "points", line: 30.5, book: "pinnacle", overOdds: -200, underOdds: 170, startTs: start, quotedTs: start + 1000 }
  ]);
  const frozen = await PC.freezePropClosesFromQuotes(store, { nowMs: start + 60000 });
  assert.equal(frozen.frozen, 1);
  const closes = await store.getPropCloses();
  assert.equal(closes[0].overOdds, -120, "a quote after start_ts must never become prop_close");
  await store.savePropQuotes([
    { eventId: "evt-late", playerKey: "luka doncic", market: "points", line: 30.5, book: "pinnacle", overOdds: -110, underOdds: -110, startTs: start, quotedTs: start - 1000 }
  ]);
  const again = await PC.freezePropClosesFromQuotes(store, { nowMs: start + 120000 });
  assert.equal(again.frozen, 0);
  assert.equal((await store.getPropCloses())[0].overOdds, -120, "prop_closes INSERT OR IGNORE must keep the first frozen row");
});

test("bias diagnostic adds mean(projection - line) by family and a prior-season starter audit", () => {
  const rows = [
    { marketKey: "points", sideLean: "OVER", modelRawProb: 0.60, marketFairProb: 0.52, projection: 27.0, line: 24.5, lastSeasonAvg: 30.0, seasonAvg: 28.0, lineupBadge: { label: "STARTER" } },
    { marketKey: "PTS", sideLean: "OVER", modelRawProb: 0.58, marketFairProb: 0.52, projection: 25.0, line: 24.5, lastSeasonAvg: 28.0, seasonAvg: 26.0, contextMeta: { starterMult: 1.02 } },
    { marketKey: "rebounds", sideLean: "UNDER", modelRawProb: 0.44, marketFairProb: 0.50, projection: 7.0, line: 8.5, lastSeasonAvg: 9.0, seasonAvg: 8.2 },
    { marketKey: "threes", sideLean: "UNDER", modelRawProb: 0.47, marketFairProb: 0.50, projection: 2.0, line: 2.5 }
  ];
  const res = SU.computePropBiasDiagnostic(rows);
  const points = res.families.find(f => f.family === "points");
  assert.equal(res.families.find(f => f.family === "PTS"), undefined, "PTS alias must merge into point family");
  assert.equal(points.n, 2);
  assert.ok(Math.abs(points.meanProjLineDiff - 1.5) < 1e-6);
  assert.ok(Math.abs(points.overProjLineDiff - 1.5) < 1e-6);
  const threes = res.families.find(f => f.family === "threes");
  assert.ok(Math.abs(threes.underProjLineDiff - -0.5) < 1e-6);
  assert.ok(Math.abs(threes.overProjLineDiff) < 1e-9, "OVER projection mean is 0 for an UNDER-only family");
  assert.equal(res.projection.n, 4);
  assert.equal(res.priorSeasonShrinkage.n, 3);
  assert.equal(res.priorSeasonShrinkage.starters.n, 2);
  assert.ok(res.priorSeasonShrinkage.starters.meanProjectionMinusPrior < 0, "active starters must show prior-season shrinkage");
  assert.equal(res.priorSeasonShrinkage.nonStarters.n, 1);
});

test("propsSummary is one consistent object for KPI split, status badge and funnel line", () => {
  const props = [
    { id: "play-over", overOdds: -110, underOdds: -110, propBookCount: 2, signal: "OVER", sideLean: "OVER", modelRawProb: 0.58, marketFairProb: 0.5, projection: 25, line: 24.5 },
    { id: "play-under", overOdds: -110, underOdds: -110, propBookCount: 2, signal: "UNDER", sideLean: "UNDER", modelRawProb: 0.42, marketFairProb: 0.5, projection: 8, line: 8.5 },
    { id: "one", overOdds: 620, underOdds: null, lineDisplay: "25+", market: "Points Milestones" },
    { id: "pass", overOdds: -110, underOdds: -110, propBookCount: 2, signal: "PASS", sideLean: "OVER" },
    { id: "single", overOdds: -110, underOdds: -110, propBookCount: 1, signal: "OVER" }
  ];
  const state = { props, propsPipeline: { rawCoreV2: 100, active: 5, fetched: 5 }, filters: { propPaperMode: false } };
  const summary = SU.buildPropsSummary(state, props);
  assert.equal(summary.activeEvaluated, 5);
  assert.equal(summary.playableOver, 1);
  assert.equal(summary.playableUnder, 1);
  assert.equal(summary.blocked, 3);
  assert.equal(summary.blocked + summary.playableOver + summary.playableUnder, summary.activeEvaluated, "blocked plus playable must equal active evaluated");
  const line = SU.formatPropsSummaryLine(summary);
  assert.match(line, /5 active evaluated/);
  assert.match(line, /1 OVER \/ 1 UNDER playable/);
  const status = SU.formatPropsStatusDetail(summary);
  assert.match(status, /5 visible \/ 5 active/);
  assert.match(status, /1 OVER \/ 1 UNDER/);
  assert.match(status, /3 blocked/);
  const kpi = SU.formatPropsKpiSplit(summary, false);
  assert.match(kpi, /1 OVER \/ 1 UNDER/);
  assert.match(kpi, /3 blocked/);
  // applyPropsSummaryToUi stores the exact same object and only changes visible rows.
  const doc = { getElementById: () => null };
  const applied = SU.applyPropsSummaryToUi(state, props.slice(0, 2), doc);
  assert.strictEqual(state.propsSummary, applied);
  assert.equal(applied.activeEvaluated, summary.activeEvaluated);
  assert.equal(applied.blocked, summary.blocked);
  assert.equal(applied.uiVisible, 2);
});

test("prop_closes accepts a quote at start_ts and rejects a quote 1ms after start_ts", async () => {
  const start = 1_800_000_000_000;
  const store = createMemoryStore();
  await store.savePropQuotes([
    { eventId: "evt-edge", playerKey: "anthony edwards", market: "points", line: 25.5, book: "pinnacle", overOdds: -105, underOdds: -115, startTs: start, quotedTs: start },
    { eventId: "evt-edge", playerKey: "anthony edwards", market: "points", line: 25.5, book: "pinnacle", overOdds: -300, underOdds: 250, startTs: start, quotedTs: start + 1 }
  ]);
  const frozen = await PC.freezePropClosesFromQuotes(store, { nowMs: start + 60000 });
  assert.equal(frozen.frozen, 1);
  const [close] = await store.getPropCloses();
  assert.equal(close.overOdds, -105, "quoted_ts === start_ts is the last valid pregame quote");
  assert.equal(close.closedTs, start);
});

test("Fly and Python SQLite stores enable WAL and a 5000ms busy timeout", () => {
  const fly = fs.readFileSync(path.join(__dirname, "../sportsdata-worker/fly_sqlite.mjs"), "utf8");
  const py = fs.readFileSync(path.join(__dirname, "../sportsdataverse-py/src/sqlite_store.py"), "utf8");
  assert.match(fly, /PRAGMA journal_mode = WAL/);
  assert.match(fly, /PRAGMA busy_timeout = 5000/);
  assert.match(py, /PRAGMA journal_mode=WAL/);
  assert.match(py, /PRAGMA busy_timeout=5000/);
});
