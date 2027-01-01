"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const P = require("../engine-prop-pricing.js");
const SU = require("../stats-utils.js");
const PCV = require("../app-prop-clv.js");
const importWorker = (file) => import(pathToFileURL(path.join(root, "sportsdata-worker", file)).href);

const now = Date.now();
const baseRow = (over = {}) => ({
  id: `r-${Math.random()}`, player: "Jayson Tatum", espnAthleteId: "3133603", eventId: "evt-1",
  sport: "basketball", league: "NBA", market: "Points", line: 24.5, lineDisplay: "24.5",
  overOdds: -110, underOdds: -110, sportsbook: "DraftKings", quoteTs: now - 60000,
  startTimestamp: now + 3600000, missingModelData: true, ...over
});

test("v1.9.0-quant version, canonical key aliases, and line rounding", () => {
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  assert.ok(html.includes("Version: QuantEngine v2.0.13-quant"));
  assert.ok(fs.readFileSync(path.join(root, "quant-engine.js"), "utf8").includes('version: "2.0.13-quant"'));
  assert.equal(P.normalizeAthlete("Jaren Jackson Jr."), "jaren-jackson");
  assert.equal(P.normalizeAthlete("Nikola Jokić"), "nikola-jokic");
  assert.equal(P.canonicalMarket("Points"), "PTS");
  assert.equal(P.canonicalMarket("Rebounds"), "REB");
  assert.equal(P.canonicalMarket("3-Pointers Made"), "3PM");
  assert.equal(P.canonicalMarket("Passing Yards"), "PASS_YDS");
  assert.equal(P.canonicalMarket("Anytime Touchdown Scorer"), "ATD");
  assert.equal(P.canonicalMarket("Strikeouts"), "SO");
  assert.equal(P.lineKey(24.4), "24.5");
  assert.equal(P.lineKey(2), "2.0");
  const k = P.canonicalKeyOf(baseRow());
  assert.equal(k.canonicalKey, "evt-1|id:3133603|PTS|24.5");
});

test("DIRECT, SYNTHETIC, SHARP_ANCHORED, LADDER_MODEL and market-consensus fallback price correctly", () => {
  const rows = [
    baseRow({ id: "d1" }),
    // synthetic: separate books with one side each
    baseRow({ id: "s1", player: "Syn Player", espnAthleteId: "1", sportsbook: "DraftKings", overOdds: -105, underOdds: null }),
    baseRow({ id: "s2", player: "Syn Player", espnAthleteId: "1", sportsbook: "FanDuel", overOdds: null, underOdds: -107 }),
    // sharp anchored: Pinnacle both sides, retail over only
    baseRow({ id: "p1", player: "Sharp Player", espnAthleteId: "2", sportsbook: "Pinnacle", overOdds: -120, underOdds: 100 }),
    baseRow({ id: "p2", player: "Sharp Player", espnAthleteId: "2", sportsbook: "DraftKings", overOdds: 140, underOdds: null }),
    // ladder milestone using the matched two-sided line
    baseRow({ id: "l1", player: "Ladder Player", espnAthleteId: "3", market: "Points", line: 24.5, lineDisplay: "24.5", sportsbook: "DraftKings" }),
    baseRow({ id: "l2", player: "Ladder Player", espnAthleteId: "3", market: "Points Milestones", line: 25, lineDisplay: "25+", overOdds: 250, underOdds: null, sportsbook: "DraftKings", oddsType: "goblin" })
  ];
  P.priceTieredProps(rows, { nowMs: now, minEvPct: 1.5 });
  const byId = Object.fromEntries(rows.map(r => [r.id, r]));
  assert.equal(byId.d1.propTier, "DIRECT_2SIDED");
  assert.equal(byId.d1.tierPlayable, true);
  assert.equal(byId.d1.benchmarkTag, "BENCHMARK: market-consensus");
  assert.equal(byId.d1.missingModelData, false);
  assert.equal(byId.s1.propTier, "SYNTHETIC_2SIDED");
  assert.match(byId.s1.tierLegs, /^SYNTHETIC: .* O \/ .* U$/);
  assert.ok(byId.s1.tierHoldPct >= 95 && byId.s1.tierHoldPct <= 115);
  assert.equal(byId.p2.propTier, "SHARP_ANCHORED");
  assert.ok(Number.isFinite(byId.p2.tierEvPct));
  assert.equal(byId.l2.propTier, "LADDER_MODEL");
  assert.ok(byId.l2.tierFairOverProb > 0 && byId.l2.tierFairOverProb < 1);
  assert.match(byId.l2.tierLegs, /^Ladder \(/);
  // Hide Pinnacle disables Pinnacle legs and SHARP_ANCHORED cleanly.
  const hidden = [baseRow({ id: "h1", player: "Sharp Player", espnAthleteId: "2", sportsbook: "Pinnacle", overOdds: -120, underOdds: 100 }), baseRow({ id: "h2", player: "Sharp Player", espnAthleteId: "2", sportsbook: "DraftKings", overOdds: 140, underOdds: null })];
  P.priceTieredProps(hidden, { nowMs: now, hidePinnacle: true });
  assert.ok(!hidden.some(r => r.propTier === "SHARP_ANCHORED" || /pinnacle/i.test(String(r.tierLegs || ""))));
  assert.equal(hidden[0].tierHidden, true);
});

test("funnel sums blocked and playable across pricing tiers", () => {
  const rows = [
    baseRow({ id: "a", propTier: "DIRECT_2SIDED", tierPlayable: true, tierBlocked: false, tierSide: "OVER", signal: "PASS" }),
    baseRow({ id: "b", propTier: "SYNTHETIC_2SIDED", tierPlayable: true, tierBlocked: false, tierSide: "UNDER", signal: "PASS" }),
    baseRow({ id: "c", tierPlayable: false, tierBlocked: true, tierBlockReason: "NO_TWO_SIDED_PRICE", overOdds: -110, underOdds: null, missingModelData: true }),
    baseRow({ id: "d", tierPlayable: false, tierBlocked: true, tierBlockReason: "MISSING_MODEL_DATA" })
  ];
  const summary = SU.buildPropsSummary({ props: rows, propsPipeline: { active: 4 } }, rows);
  assert.equal(summary.playableOver, 1);
  assert.equal(summary.playableUnder, 1);
  assert.equal(summary.blocked, 2);
  assert.equal(summary.blocked + summary.playableOver + summary.playableUnder, 4);
  assert.equal(summary.tierCounts.DIRECT_2SIDED, 1);
  assert.equal(summary.tierCounts.SYNTHETIC_2SIDED, 1);
});

test("pregame prop snapshot freeze, ring buffer, CLV math and D1 mirror endpoint", async () => {
  PCV.resetCacheForTests();
  const props = [
    baseRow({ id: "f1", propTier: "DIRECT_2SIDED", tierPlayable: true, tierBlocked: false, tierFairOverProb: 0.55, tierFairUnderProb: 0.45, overOdds: -115, underOdds: -105, tierLegs: "DIRECT: DraftKings O/U" }),
    baseRow({ id: "bad", propTier: "DIRECT_2SIDED", tierPlayable: true, tierBlocked: false, tierFairOverProb: 0.5, tierFairUnderProb: 0.5, quoteTs: null, quotedAt: null, sourceQuoteAt: null, oddsUpdatedAt: null })
  ];
  const prev = [{ id: "evt-1", status: "Scheduled", statusState: "pre" }];
  const scores = [{ id: "evt-1", status: "In Progress", statusState: "in_progress" }];
  const res = PCV.observeScores(prev, scores, props, { nowMs: now, state: {} });
  assert.equal(res.frozen, 1, "only the snapshot with a provider timestamp is frozen");
  assert.ok(PCV.getCount() >= 1);
  const snap = PCV.lookupSnapshot("evt-1|id:3133603|PTS|24.5");
  assert.equal(snap.fairOverProb, 0.55);
  assert.equal(snap.bookCount, 1);
  const clv = PCV.clvFromPick("OVER", -110, 0.55);
  assert.ok(clv > 0, "positive CLV when close fair beats entry implied");
  const state = { betLedger: [{ type: "PROP", side: "OVER", odds: -110, canonicalKey: "evt-1|id:3133603|PTS|24.5" }] };
  assert.equal(PCV.applyFrozenToLedger(state, [snap]), 1);
  assert.equal(state.betLedger[0].closeFairProb, 0.55);
  assert.ok(state.betLedger[0].clvPct > 0);

  const W = await importWorker("index.mjs");
  const S = await importWorker("store.mjs");
  const store = S.createMemoryStore();
  const response = await W.handleRequest(new Request("https://worker.test/v1/prop-clv/snapshots", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ snapshots: [snap] })
  }), {}, { store, nowMs: now });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.saved, 1);
  assert.equal(body.clv.playerProps.n, 1, "frozen snapshot drives the live CLV counter");
});

test("URL propTier filter and tier pills render with clean URL sync", async () => {
  const { loadAppUi, settle } = require("./app-ui-harness");
  const harness = loadAppUi();
  const state = harness.sandbox.__QUANT_STATE__;
  const ux = harness.sandbox.AppUiUx;
  const sb = harness.sandbox;
  sb.location = { search: "?tab=props&propTier=SYNTHETIC_2SIDED", pathname: "/sports-dashboard/", hash: "" };
  let written = "";
  sb.history = { replaceState: (_a, _b, url) => { written = url; } };
  assert.equal(ux.applyUrlParams(), true);
  assert.equal(state.filters.propTier, "SYNTHETIC_2SIDED");
  ux.syncUrlFromState();
  assert.ok(written.includes("propTier=SYNTHETIC_2SIDED"));
  const AR = sb.AppRenderers || harness.sandbox.AppRenderers;
  AR.renderPropMarketPills(new Map([["Points", 1]]), 1, { playableOver: 1, playableUnder: 0, tierCounts: { DIRECT_2SIDED: 1, SYNTHETIC_2SIDED: 2, SHARP_ANCHORED: 0, LADDER_MODEL: 3 } }, true);
  const html = harness.getEl("propTierPills").innerHTML;
  assert.ok(html.includes("All Playable"));
  assert.ok(html.includes("Synthetic 2-Sided (2)"));
  assert.ok(html.includes("Milestone Ladder (3)"));
  await settle(5);
});
