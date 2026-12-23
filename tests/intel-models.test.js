"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const U = require("../uncertainty.js");
const AA = require("../archive-analytics.js");
const MG = require("../model-governance.js");
const LE = require("../live-edge.js");
const PA = require("../pick-attribution.js");
const WA = require("../watchlist-alerts.js");
const PC = require("../prop-correlations.js");
const PCAL = require("../prop-calibration.js");
const MI = require("../market-integrity.js");
const OA = require("../odds-archive.js");
const seed = require("../espn-archive-seed.js");

function snapRecord(eventId, capturedAtMs, books) {
  return {
    archiveId: `${eventId}-${capturedAtMs}`, eventId, source: "TestBook", sport: "basketball", league: "NBA",
    matchup: "Away @ Home", startTimestamp: capturedAtMs, capturedAtMs, books
  };
}
function quote(book, homeMl, awayMl) {
  return { book, homeMl, awayMl, sourceQuoteAt: 1797000000000 };
}

describe("Intelligence modules — uncertainty & archive analytics", () => {
  it("uncertainty bands widen for small samples and gate small n", () => {
    const small = U.proportionBand(0.58, 10);
    const large = U.proportionBand(0.58, 400);
    assert.equal(small.method, "wilson");
    assert.ok(small.low >= 0 && small.high <= 1);
    assert.ok(small.halfWidth > large.halfWidth, "smaller n must have wider band");
    assert.ok(small.low < 0.58 && small.high > 0.58);
    const ci = U.meanCi95([1.2, -1, 0.4, 0.8]);
    assert.equal(ci.method, "t");
    assert.ok(ci.halfWidth > 0);
    assert.equal(U.meanCi95([]).mean, null);
    assert.equal(U.meanCi95([1, 1, 1]).halfWidth, 0);
    const roi = U.roiCi95([0.2, -1, 0.5, 0.1, -1, 0.3]);
    assert.equal(roi.n, 6);
    assert.ok(roi.low < roi.mean && roi.high > roi.mean);
    assert.equal(U.sampleGate(12, 30).passed, false);
    assert.match(U.sampleGate(12, 30).text, /SMALL \(n=12\/30\)/);
    assert.equal(U.sampleGate(40, 30).passed, true);
  });

  it("fits empirical power de-vig and obeys fallback/sample gates", () => {
    const base = 1797000000000;
    const recs = [];
    for (let i = 0; i < 30; i++) {
      const r = snapRecord(`ev-${i}`, base + i * 60000, [quote("BookA", -150, 130), quote("BookB", -155, 132)]);
      r.source = i % 2 ? "BookA" : "BookB";
      recs.push(r);
    }
    const prof = AA.fitDevigProfile(recs);
    assert.equal(prof.global.reliable, true);
    assert.equal(prof.global.samples, 60);
    assert.ok(prof.global.powerK > 0 && Number.isFinite(prof.global.powerK));
    assert.equal(prof.global.holdUnit, "percent");
    const before = AA.getActiveProfile();
    AA.setActiveProfile(prof);
    const res = AA.empiricalNoVig([-150, 130], prof, { book: "BookA", sport: "basketball", league: "NBA" });
    assert.equal(res.source, "book-league");
    assert.equal(res.samples, 30);
    const sum = res.probs[0] + res.probs[1];
    assert.ok(Math.abs(sum - 1) < 1e-9, "empirical de-vig probabilities must sum to 1");
    const bookOnly = AA.empiricalNoVig([-150, 130], prof, { book: "BookA" });
    assert.equal(bookOnly.source, "book");
    assert.equal(AA.lookupDevigGroup(prof, { book: "BookA", sport: "basketball", league: "NBA" }).source, "book-league");
    // Fewer than minSamples quotes never produce an active group.
    const tiny = AA.fitDevigProfile(recs.slice(0, 3));
    assert.equal(tiny.global.reliable, false);
    assert.ok(Object.values(tiny.books).every(b => b.reliable === false));
    AA.setActiveProfile(tiny);
    const fb = AA.empiricalNoVig([-110, -110], tiny, { book: "BookA", sport: "basketball", league: "NBA" });
    assert.equal(fb.source, "fallback");
    assert.ok(Math.abs(fb.probs[0] - 0.5) < 1e-9);
    AA.setActiveProfile(before);
  });

  it("rejects negative-hold quotes so impossible de-vig groups never pass", () => {
    const base = 1797000000000;
    const bad = [];
    for (let i = 0; i < 25; i++) {
      bad.push(snapRecord(`neg-${i}`, base + i * 60000, [quote("BadBook", 200, 250)]));
    }
    const prof = AA.fitDevigProfile(bad);
    assert.equal(prof.samples, 0, "negative-hold quotes must be excluded from the fit");
    assert.equal(prof.global, null);
    assert.equal(prof.reliable, false);
    const res = AA.empiricalNoVig([-110, -110], prof, { book: "BadBook" });
    assert.equal(res.source, "fallback");
  });

  it("scores book leadership only from observed move transitions, not tautological close agreement", () => {
    const base = 1797000000000;
    const t = (min) => base + min * 60000;
    const recs = [
      snapRecord("E1", t(0), [quote("BookA", -150, 130), quote("BookB", -150, 130)]),
      snapRecord("E1", t(1), [quote("BookA", -175, 145), quote("BookB", -150, 130)]),
      snapRecord("E1", t(2), [quote("BookA", -175, 145), quote("BookB", -165, 138)]),
      snapRecord("E1", t(45), [quote("BookA", -130, 110), quote("BookB", -165, 138)]),
      snapRecord("E1", t(46), [quote("BookA", -130, 110), quote("BookB", -140, 120)]),
      snapRecord("E1", t(90), [quote("BookA", -180, 150), quote("BookB", -140, 120)]),
      snapRecord("E1", t(91), [quote("BookA", -180, 150), quote("BookB", -170, 142)])
    ];
    const event2 = recs.map(r => ({ ...r, archiveId: `${r.archiveId}-2`, eventId: "E2", startTimestamp: r.startTimestamp + 3 * 3600000, capturedAtMs: r.capturedAtMs + 3 * 3600000 }));
    const allRecs = recs.concat(event2);
    const lead = AA.computeBookLeadership(allRecs, { minEvents: 2, minQuotes: 2 });
    const a = lead.byBook.booka;
    const b = lead.byBook.bookb;
    assert.ok(lead.transitionCount >= 3, "snapshot moves must produce transitions");
    assert.equal(a.leadMoves, 6);
    assert.equal(a.followMoves, 0);
    assert.equal(b.leadMoves, 0);
    assert.equal(b.followMoves, 6);
    assert.equal(a.tier, "LEADER");
    assert.equal(b.tier, "FOLLOWER");
    assert.ok(a.weight > 1 && b.weight < 1);
    assert.ok(a.weight >= 0.5 && a.weight <= 2);
    // Bundled seed has only DraftKings open/close snapshots and zero observed transitions;
    // it must not invent leadership weights or a LEADER tier.
    const seedLead = AA.computeBookLeadership(seed.records);
    assert.equal(seedLead.transitionCount, 0);
    assert.equal(seedLead.reliableBooks, 0);
    assert.ok(seedLead.books.every(bk => bk.weight === 1 && bk.tier === "UNRATED"));
  });

  it("excludes null and Unspecified Book quotes from book leadership scoring", () => {
    const base = 1797000000000;
    const t = (min) => base + min * 60000;
    const recs = [
      snapRecord("U1", t(0), [quote("Unspecified Book", -150, 130), quote("Pinnacle", -150, 130)]),
      snapRecord("U1", t(1), [quote("Unspecified Book", -175, 145), quote("Pinnacle", -150, 130)]),
      snapRecord("U1", t(2), [quote("Unspecified Book", -175, 145), quote("Pinnacle", -165, 138)]),
      snapRecord("U1", t(45), [quote("Unspecified Book", -130, 110), quote("Pinnacle", -165, 138)]),
      snapRecord("U1", t(46), [quote("Unspecified Book", -130, 110), quote("Pinnacle", -140, 120)]),
      snapRecord("U1", t(90), [quote(null, -180, 150), quote("Pinnacle", -140, 120)]),
      snapRecord("U1", t(91), [quote(null, -180, 150), quote("Pinnacle", -170, 142)])
    ];
    const lead = AA.computeBookLeadership(recs, { minEvents: 2, minQuotes: 2 });
    assert.equal(Object.keys(lead.byBook).includes("unspecified_book"), false, "Unspecified Book must never enter leadership tables");
    assert.equal(lead.books.some(b => /unspecified|null|undefined/i.test(String(b.book))), false);
    assert.ok(lead.byBook.pinnacle, "attributed books still score");
    assert.equal(lead.weights.unspecified_book, undefined, "unattributed quotes get no leadership weight");
  });

  it("detects cross-market conflicts and keeps heuristic cues non-fatal", () => {
    const game = {
      id: "conf-1", sport: "basketball", league: "NBA",
      homeMl: -400, awayMl: 300, homeSpread: 6.5, overUnder: 220,
      allOdds: [{ providerName: "BookA", homeMl: -400, awayMl: 300, spread: 6.5, overUnder: 220, sourceQuoteAt: 1797000000000 }]
    };
    const res = AA.detectCrossMarketConflicts(game);
    assert.ok(res.conflicts.length > 0, "ML/spread mismatch must be flagged");
    assert.ok(res.conflicts.every(c => c.schema && c.severity && c.message));
    const report = AA.buildCrossMarketReport([game], [], { nowMs: 1797000000000 + 30000 });
    assert.equal(report.gamesChecked, 1);
    assert.ok(report.errorCount + report.warnCount + report.infoCount >= 1);
    assert.deepEqual(AA.detectCrossMarketConflicts({}).conflicts, []);
  });

  it("weights multi-book consensus toward higher-leadership books", () => {
    const now = 1797000000000;
    const mk = (id, homeMl, awayMl) => ({ bookId: id, marketKey: "g|ML", sourceQuoteAt: now - 10000, odds: [homeMl, awayMl] });
    const plain = MI.observedConsensus([mk("A", -140, 120), mk("B", -120, 100)], { now });
    const weighted = MI.observedConsensus([mk("A", -140, 120), mk("B", -120, 100)], { now, bookWeights: { A: 2, B: 0.5 } });
    assert.ok(plain && weighted);
    assert.equal(plain.leadershipWeighted, undefined);
    assert.equal(weighted.leadershipWeighted, true);
    assert.ok(weighted.consensusProbs[0] > plain.consensusProbs[0], "higher weight on strong home favorite must raise home consensus");
    assert.deepEqual(weighted.leadershipWeights, { A: 2, B: 0.5 });
    assert.ok(Math.abs(weighted.consensusProbs[0] + weighted.consensusProbs[1] - 1) < 1e-9);
  });
});

describe("Intelligence modules — governance, live edge, attribution & props", () => {
  it("runs chronological 70/30 shadow challenge with gates and manual-only promotion", () => {
    const rows = [];
    for (let i = 0; i < 260; i++) {
      const p = 0.4 + 0.2 * ((i * 37) % 100) / 100;
      const y = ((i * 53) % 100) / 100 < p ? 1 : 0;
      rows.push({ id: `g${i}`, sport: "basketball", league: i % 2 ? "NBA" : "NFL", startTimestamp: 1767225600000 + i * 3600000, homeWon: y, modelHomeProb: y ? 0.7 : 0.3, marketHomeProb: p });
    }
    const res = MG.runShadowChallenge(rows);
    assert.equal(res.totalRows, 260);
    assert.equal(res.trainRows, 182);
    assert.equal(res.holdoutRows, 78);
    assert.equal(res.incumbent.id, "incumbent");
    assert.ok(res.candidates.length >= 3);
    assert.equal(typeof res.promotion.promote, "boolean");
    assert.equal(res.promotion.manualReviewRequired, true);
    for (const c of res.candidates) {
      assert.ok(c.metrics && Number.isFinite(c.metrics.logLoss));
      assert.ok(c.gate && Array.isArray(c.gate.reasons));
      assert.ok(c.qValue >= 0 && c.qValue <= 1);
    }
    const small = MG.runShadowChallenge(rows.slice(0, 80));
    assert.equal(small.promotion.promote, false);
    assert.equal(small.incumbent.gate.samplesPassed, false);
    const qMap = MG.bhAdjust([{ id: "a", pValue: 0.01 }, { id: "b", pValue: 0.04 }, { id: "c", pValue: 0.2 }]);
    assert.ok(qMap instanceof Map);
    assert.equal(qMap.size, 3);
    assert.ok([...qMap.values()].every(q => q >= 0 && q <= 1));
    assert.ok(qMap.get("a") <= qMap.get("b") && qMap.get("b") <= qMap.get("c"));
  });

  it("builds live win-prob curves, flags stale quotes and never fabricates missing feeds", () => {
    const now = 1797410000000;
    const summary = {
      header: { competitions: [{ competitors: [
        { homeAway: "home", score: "12", team: { abbreviation: "BOS" } },
        { homeAway: "away", score: "8", team: { abbreviation: "LAL" } }
      ] }] },
      plays: [
        { id: "p1", period: { number: 1 }, clock: { displayValue: "9:40" }, homeScore: 12, awayScore: 8 },
        { id: "p2", period: { number: 1 }, clock: { displayValue: "9:10" }, homeScore: 14, awayScore: 8 }
      ],
      winprobability: [
        { playId: "p2", homeWinPercentage: 0.68 },
        { playId: "p1", homeWinPercentage: 0.57 }
      ]
    };
    const curve = LE.buildWinProbabilityCurve(summary);
    assert.equal(curve.hasCurve, true);
    assert.equal(curve.count, 2);
    assert.equal(curve.curve[0].playId, "p1", "curve must sort chronologically");
    assert.equal(curve.latest.playId, "p2");
    assert.equal(curve.latest.homeWinProb, 0.68);
    const empty = LE.buildWinProbabilityCurve({});
    assert.equal(empty.hasCurve, false);
    assert.equal(empty.source, "none");
    const game = { id: "g1", sport: "basketball", allOdds: [{ providerName: "BookA", homeMl: -150, awayMl: 130, sourceQuoteAt: now - 10000 }] };
    const fresh = LE.extractLiveMarket(game, now, 120000);
    assert.equal(fresh.stale, false);
    assert.ok(fresh.noVigHome + fresh.noVigAway > 0.99);
    const stale = LE.extractLiveMarket(game, now + 600000, 120000);
    assert.equal(stale.stale, true);
    const edge = LE.computeLiveEdge({ homeWinProb: 0.68, homeMl: -150, awayMl: 130, sport: "basketball", stale: false });
    assert.equal(edge.hasModel, true);
    assert.equal(edge.hasMarket, true);
    assert.equal(edge.home.signal, "VALUE");
    const staleEdge = LE.computeLiveEdge({ homeWinProb: 0.68, homeMl: -150, awayMl: 130, stale: true });
    assert.equal(staleEdge.home.signal, "STALE");
    const noData = LE.computeLiveEdge({});
    assert.equal(noData.reason, "No win probability feed");
    const live = LE.summarizeLiveGame(summary, { ...game, ...fresh }, { nowMs: now, maxAgeMs: 120000 });
    assert.equal(live.schema, "live-edge-summary-v1");
    assert.equal(live.curveCount, 2);
    assert.equal(live.edge.hasMarket, true);
  });

  it("explains market and prop picks with factor attribution and missing-input warnings", () => {
    const m = PA.explainMarketPick({ matchup: "LAL @ BOS", league: "NBA", market: "Moneyline", side: "HOME", odds: -150, modelProb: 0.64, marketProb: 0.6, edgePct: 4, evPct: 6.5, bookCount: 3, quoteAgeMin: 2 });
    assert.ok(m.title && m.verdict);
    assert.ok(Array.isArray(m.factors) && m.factors.length >= 3);
    assert.equal(typeof m.inputsMissing, "object");
    const sparse = PA.explainMarketPick({ matchup: "A @ B", market: "Moneyline", side: "HOME" });
    assert.ok(Object.values(sparse.inputsMissing).some(Boolean), "missing inputs must be reported, not invented");
    const prop = PA.explainPropPick({ player: "Jayson Tatum", market: "Points", line: 27.5, side: "OVER", odds: -110, projection: 29.1, hitProb: 0.58, recentVals: [30, 25, 29, 31, 27], evPct: 4.2 });
    assert.equal(prop.kind, "prop");
    assert.ok(prop.factors.length >= 2);
  });

  it("reports the same-game copula summary as group-level prop context", () => {
    const base = { player: "Anfernee Simons", market: "Points", line: 27.5, side: "OVER", odds: -110, projection: 29.1, hitProb: 0.58 };
    const withCopula = PA.explainPropPick({
      ...base,
      sgpCopula: { gameId: "sgp-1", legCount: 3, jointWinProb: 0.41, independentProb: 0.3, copulaLiftPct: 36.7, copulaFamily: "STUDENT_T", trials: 1000 }
    });
    const copulaFactor = withCopula.factors.find(f => /same-game copula/i.test(f.label));
    assert.ok(copulaFactor, "same-game prop attribution must include a copula factor");
    assert.equal(copulaFactor.impact, "neutral", "copula is group-level context, not a per-pick edge");
    assert.match(copulaFactor.label, /group context/i);
    assert.match(copulaFactor.detail, /3 legs/);
    assert.match(copulaFactor.detail, /Joint 41\.0% vs indep 30\.0%/);
    assert.match(copulaFactor.detail, /Lift \+36\.7%/);
    assert.match(copulaFactor.detail, /STUDENT_T/);
    assert.match(copulaFactor.detail, /1000 trials/);
    const plain = PA.explainPropPick(base);
    assert.equal(plain.factors.some(f => /same-game copula/i.test(f.label)), false, "props without a copula summary must not get a copula factor");
    const partial = PA.explainPropPick({ ...base, sgpCopula: { legCount: 2 } });
    const partialFactor = partial.factors.find(f => /same-game copula/i.test(f.label));
    assert.ok(partialFactor);
    assert.ok(!/NaN|undefined/.test(partialFactor.detail), "missing copula fields must not produce invalid text");
    assert.match(partialFactor.detail, /2 legs/);
    assert.match(partialFactor.detail, /Joint — vs indep —/);
    assert.match(partialFactor.detail, /trials not provided/);
    assert.ok(!/0 trials/.test(partialFactor.detail), "missing trials must not be shown as 0 trials");
    assert.equal(PA.formatCopulaSummary({ legCount: 3, jointWinProb: 0.41, independentProb: 0.3, copulaLiftPct: 36.7, copulaFamily: "STUDENT_T", trials: 1000 }),
      "3 legs · Joint 41.0% vs indep 30.0% · Lift +36.7% · STUDENT_T · 1000 trials");
    assert.equal(PA.formatCopulaSummary({ legCount: 2 }), "2 legs · Joint — vs indep — · trials not provided");
    assert.equal(PA.formatCopulaSummary(null), "");
  });

  it("renders copula summaries in the prop modal without fabricated trials or labels", () => {
    const Modals = require("../app-ui-modals.js");
    const prevDoc = global.document;
    const prevPick = globalThis.PickAttribution;
    const els = {
      propModalTitle: { textContent: "" }, propModalSub: { textContent: "" }, propModalBody: { innerHTML: "" },
      propModal: { classList: { remove() {}, add() {} } }
    };
    global.document = { getElementById: (id) => els[id], addEventListener() {}, activeElement: null };
    globalThis.PickAttribution = PA;
    try {
      let prop = { id: "p1", player: "Anfernee Simons", market: "Points", line: 27.5, league: "NBA", sgpCopula: { legCount: 2 } };
      const tools = Modals.createModalTools({
        applyDashboardLanguage() {}, state: { watchlist: [] }, escapeHtml: (v) => String(v), fmtOdds: (v) => String(v),
        findPropByIdAnyStore: () => prop, propModal: els.propModal, logTerminal() {}
      });
      tools.openPropModalById("p1");
      const sparseHtml = els.propModalBody.innerHTML;
      assert.match(sparseHtml, /Same-game copula \(group context\):/);
      assert.match(sparseHtml, /2 legs · Joint — vs indep — · trials not provided/);
      assert.ok(!/undefined legs|0 trials|NaN/.test(sparseHtml), "missing copula fields must not invent labels or numbers");
      prop = { ...prop, sgpCopula: { legCount: 3, jointWinProb: 0.41, independentProb: 0.3, copulaLiftPct: 36.7, copulaFamily: "STUDENT_T", trials: 1000 } };
      tools.openPropModalById("p1");
      assert.match(els.propModalBody.innerHTML, /3 legs · Joint 41\.0% vs indep 30\.0% · Lift \+36\.7% · STUDENT_T · 1000 trials/);
    } finally {
      if (prevDoc === undefined) delete global.document; else global.document = prevDoc;
      if (prevPick === undefined) delete globalThis.PickAttribution; else globalThis.PickAttribution = prevPick;
    }
  });

  it("builds watchlist alerts for line moves, live games and stale quotes without storage", () => {
    const snap = WA.snapshotGame({ id: "g1", home: "BOS", away: "LAL", homeFull: "Boston Celtics", awayFull: "Los Angeles Lakers", league: "NBA", homeMl: -150, awayMl: 130, homeSpread: -4.5, overUnder: 225.5 });
    assert.equal(snap.kind, "game");
    assert.equal(snap.baseline.homeMl, -150);
    const res = WA.buildAlerts({
      watchlist: [snap],
      games: [{ id: "g1", home: "BOS", away: "LAL", league: "NBA", status: "In Progress", isLive: true, homeMl: -150, awayMl: 130, homeSpread: -5.5, overUnder: 226.5 }],
      props: [], evaluatedMarkets: [], nowMs: 1797000300000
    });
    const types = res.alerts.map(a => a.type);
    assert.ok(types.includes("live"));
    assert.equal(types.filter(t => t === "line_move").length, 2, "spread + total moves must each alert");
    assert.ok(res.alerts.some(a => /Spread moved/.test(a.message)));
    assert.ok(res.alerts.some(a => /Total moved/.test(a.message)));
    assert.equal(res.counts.error, 0);
    const missing = WA.buildAlerts({ watchlist: [snap], games: [], props: [], evaluatedMarkets: [] });
    assert.ok(missing.alerts.some(a => a.type === "missing"));
    // Engine rows expose bestEv/bestEdgePct/spRecTeam rather than evPct.
    const edgeRes = WA.buildAlerts({
      watchlist: [snap],
      games: [{ id: "g1", home: "BOS", away: "LAL", league: "NBA", status: "Scheduled", homeMl: -150, awayMl: 130, homeSpread: -4.5, overUnder: 225.5 }],
      props: [], evaluatedMarkets: [{ id: "g1", gameId: "g1", bestEv: 8.4, bestEdgePct: 5.1, mlEv: 3.1, bestIsSpread: true, spRecTeam: "BOS", spRecLine: -4.5, spRecOdds: -110 }]
    });
    const edge = edgeRes.alerts.find(a => a.type === "edge");
    assert.ok(edge, "model edge alert must fire from engine bestEv fields");
    assert.match(edge.message, /BOS/);
    assert.match(edge.message, /Spread -4\.5/);
    assert.equal(edge.detail.evPct, 8.4);
  });

  it("estimates shrunk empirical prop correlations from keyedVals and recentVals fallback", () => {
    const keyedValsPts = { e1: 30, e2: 25, e3: 28, e4: 31, e5: 27, e6: 29 };
    const keyedValsReb = { e1: 8, e2: 5, e3: 8, e4: 10, e5: 7, e6: 12 };
    const playerStats = new Map([["basketball|p1", { stats: { Points: { keyedVals: keyedValsPts }, Rebounds: { keyedVals: keyedValsReb } } }]]);
    const table = PC.estimatePropCorrelations({ playerStats, props: [] });
    assert.equal(table.sources.playerStats.pairs, 1);
    assert.equal(table.pairs.length, 1);
    const pair = table.pairs[0];
    assert.equal(pair.a, "points");
    assert.equal(pair.b, "rebounds");
    assert.ok(pair.rawR > 0 && pair.r > 0);
    assert.ok(pair.r < pair.rawR, "single-player r must be shrunk toward zero");
    assert.equal(pair.source, "playerStats");
    assert.equal(pair.sparse, true);
    const mat = PC.correlationMatrix(["Points", "Rebounds"], table);
    assert.equal(mat.matrix[0][0], 1);
    assert.equal(mat.matrix[0][1], mat.matrix[1][0]);
    // A single player with 20 overlapping games shrinks by 20/30, not 1/11.
    const bigPts = {}, bigReb = {};
    for (let i = 0; i < 20; i++) { bigPts[`g${i}`] = 20 + i; bigReb[`g${i}`] = 10 + i; }
    const bigMap = new Map([["basketball|p2", { stats: { Points: { keyedVals: bigPts }, Rebounds: { keyedVals: bigReb } } }]]);
    const bigPair = PC.estimatePropCorrelations({ playerStats: bigMap, props: [] }).pairs[0];
    assert.equal(bigPair.n, 20);
    assert.equal(bigPair.samples, 1);
    assert.equal(bigPair.meanOverlap, 20);
    assert.equal(bigPair.shrink, 0.667);
    assert.equal(bigPair.sparse, false);
    assert.ok(bigPair.r > bigPair.rawR * 0.6 && bigPair.r < bigPair.rawR, "20-game pair shrinks moderately toward zero");
    const fallback = PC.estimatePropCorrelations({ playerStats: null, props: [
      { player: "Jayson Tatum", market: "Points", recentVals: [30, 25, 28, 31, 27] },
      { player: "Jayson Tatum", market: "Rebounds", recentVals: [8, 5, 8, 10, 7] }
    ] });
    assert.equal(fallback.pairs.length, 1);
    assert.equal(fallback.pairs[0].source, "props.recentVals");
  });

  it("uses recentVals fallback in prop-calibration when keyedVals are short", () => {
    const rs = { playerStats: new Map([["basketball|p1", { stats: {
      Points: { recentVals: [30, 25, 28, 31, 27, 29] },
      Rebounds: { recentVals: [8, 5, 8, 10, 7, 12] }
    } }]]) };
    const res = PCAL.estimateEmpiricalLegCorrelation(
      { player: "Jayson Tatum", market: "Points", sport: "basketball" },
      { player: "Jayson Tatum", market: "Rebounds", sport: "basketball" },
      { ratingStore: rs, canonicalPlayerKey: () => "p1", normalizePlayerStatKey: (m) => m, structuralPrior: 0, minSharedGames: 5, shrinkageK: 10 }
    );
    assert.equal(res.empirical, true);
    assert.equal(res.source, "recentVals");
    assert.equal(res.nShared, 6);
    assert.ok(res.rho > 0);
  });

  it("prunes archive by age/cap and validates imports with quota reporting", async () => {
    await OA.clearArchive();
    const now = Date.now();
    const oldRec = JSON.parse(JSON.stringify(seed.records[0]));
    oldRec.archiveId = "import-old"; oldRec.eventId = "import-old-event"; oldRec.capturedAtMs = now - 40 * 86400000;
    const newRec = JSON.parse(JSON.stringify(seed.records[1]));
    newRec.archiveId = "import-new"; newRec.eventId = "import-new-event"; newRec.capturedAtMs = now - 1000;
    const added = OA.importArchive({ records: [oldRec, newRec, { archiveId: "bad" }, { archiveId: "neg", capturedAtMs: -5 }] });
    assert.equal(added, 2);
    const info = OA.getLastImportResult();
    assert.equal(info.added, 2);
    assert.equal(info.rejected, 2);
    assert.equal(OA.getMemoryRecords().length, 2);
    const quotaBefore = await OA.getQuota({ maxAgeDays: 30, maxRecords: 5000 });
    assert.equal(quotaBefore.records, 2);
    assert.equal(quotaBefore.status, "ok");
    const dry = await OA.pruneArchive({ maxAgeDays: 30, maxRecords: 5000, dryRun: true });
    assert.equal(dry.removed, 1);
    assert.equal(dry.remaining, 1);
    const pruned = await OA.pruneArchive({ maxAgeDays: 30, maxRecords: 5000 });
    assert.equal(pruned.removedByAge, 1);
    assert.equal(pruned.remaining, 1);
    assert.equal(OA.getMemoryRecords()[0].archiveId, "import-new");
    const capPruned = await OA.pruneArchive({ maxAgeDays: 0, maxRecords: 0 });
    assert.equal(capPruned.scanned, 1);
    const exportData = await OA.exportArchive();
    assert.equal(exportData.records.length, 1);
    await OA.clearArchive();
  });
});
