"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const MI = require(path.join(root, "market-integrity.js"));
const MG = require(path.join(root, "model-governance.js"));

function loadEngine(customState = {}) {
  const state = {
    scores: [], props: [], futures: [], providers: [], betBetterRankings: [], betBetterPredictions: [],
    standings: [], teamHistory: {}, leagueStats: {}, pregameSnapshots: {}, marketSteamHistory: {},
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.25, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1.5, minWinProbPct: 52.5, strongHitRatePct: 60, mcTrials: 150 },
    ...customState
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js",
    "betting-math.js", "engine-features.js", "engine-prop-distributions.js", "engine-simulation.js",
    "engine-golf.js", "engine-props.js", "market-integrity.js", "engine-evaluation.js", "quant-engine.js"
  ]) {
    vm.runInContext(fs.readFileSync(path.join(root, f), "utf8"), sandbox);
  }
  const QE = sandbox.window.QuantEngine;
  QE.configure({
    getState: () => state,
    log: () => {},
    fmtGameDateTime: (ts) => (ts ? new Date(ts).toISOString() : "Date TBD"),
    dedupeGamesList: (list) => list
  });
  return { QE, state, sandbox };
}

describe("Sharp-anchor soft-book lag gate", () => {
  it("flags a soft book only when it lags sharp no-vig by more than hold + 0.5%", () => {
    const now = 1797000000000;
    const game = {
      sharpBenchmark: {
        fresh: true, provider: "Pinnacle", capturedAt: now - 15000,
        latest: { homeMl: -150, awayMl: 120, capturedAt: now - 15000 }
      },
      allOdds: [
        { providerName: "Pinnacle", sharp: true, homeMl: -150, awayMl: 120, sourceQuoteAt: now - 15000 },
        { providerName: "DraftKings", homeMl: 100, awayMl: -125, sourceQuoteAt: now - 10000 }
      ]
    };
    const res = MI.softBookLagForGame(game, { nowMs: now });
    assert.equal(res.available, true);
    assert.equal(res.fresh, true);
    assert.equal(res.flagged, true);
    assert.equal(res.side, "HOME");
    assert.ok(res.homeLagPct > res.thresholdPct);
    assert.ok(res.thresholdPct >= 5.5, "threshold includes vig plus 0.5% slippage");

    const tight = {
      ...game,
      allOdds: [
        game.allOdds[0],
        { providerName: "DraftKings", homeMl: -145, awayMl: 125, sourceQuoteAt: now - 10000 }
      ]
    };
    const noFlag = MI.softBookLagForGame(tight, { nowMs: now });
    assert.equal(noFlag.flagged, false);
    assert.equal(noFlag.reason, "within-vig-plus-slippage");

    const stale = MI.softBookLagForGame(game, { nowMs: now + 600000 });
    assert.equal(stale.available, true);
    assert.equal(stale.fresh, false);
    assert.equal(stale.flagged, false);

    const staleSoft = {
      ...game,
      allOdds: [game.allOdds[0], { ...game.allOdds[1], sourceQuoteAt: now - 600000 }]
    };
    const noSoft = MI.softBookLagForGame(staleSoft, { nowMs: now });
    assert.equal(noSoft.fresh, true);
    assert.equal(noSoft.flagged, false);
    assert.equal(noSoft.reason, "stale-soft-book-quote");

    const defaultClock = MI.softBookLagForGame(game);
    assert.equal(defaultClock.fresh, false, "omitting nowMs must still reject old quotes against the real clock");
  });

  it("blocks standalone moneyline plays when a fresh sharp anchor has no soft-book lag", () => {
    const { QE } = loadEngine();
    const now = Date.now();
    const game = {
      id: "sharp-gate-1", sport: "basketball", league: "NBA", home: "BOS", away: "LAL",
      homeFull: "Boston Celtics", awayFull: "Los Angeles Lakers",
      startTimestamp: now + 3600000, statusState: "pre",
      allOdds: [
        { providerName: "Pinnacle", sharp: true, homeMl: -150, awayMl: 120, spread: -3.5, homeSpreadOdds: -110, awaySpreadOdds: -110, sourceQuoteAt: now - 10000 },
        { providerName: "DraftKings", homeMl: -148, awayMl: 122, spread: -3.5, homeSpreadOdds: -110, awaySpreadOdds: -110, sourceQuoteAt: now - 10000 }
      ],
      sharpBenchmark: {
        fresh: true, provider: "Pinnacle", capturedAt: now - 10000,
        latest: { homeMl: -150, awayMl: 120, spread: -3.5, capturedAt: now - 10000 }
      }
    };
    const rows = QE.evaluateAllMatchups([game]);
    assert.equal(rows.length, 1);
    const m = rows[0];
    assert.equal(m.sharpValueGate.applied, true);
    assert.equal(m.sharpValueGate.passed, false);
    assert.equal(m.mlSignal, "PASS");
    assert.equal(m.mlKelly, 0);
    assert.ok(m.contextSignals && m.contextSignals.rest && m.contextSignals.travel);
  });

  it("extracts rest, travel, confirmed lineups and timestamped scratches without inventing missing data", () => {
    const now = 1797000000000;
    const lineups = new Map([
      ["pk1", { player: "Starter One", team: "Boston Celtics", sport: "basketball", role: "starter", status: "confirmed" }],
      ["pk2", { player: "Starter Two", team: "Los Angeles Lakers", sport: "basketball", role: "starter", status: "confirmed" }]
    ]);
    const injuries = new Map([
      ["inj1", { player: "Scratch Guy", team: "Boston Celtics", statusCode: "out", updatedAt: now - 3600000 }]
    ]);
    const res = MI.contextSignalsForGame({
      homeFull: "Boston Celtics", awayFull: "Los Angeles Lakers", sport: "basketball",
      awayTravelMiles: 2600, awayTimezoneShift: 3
    }, { restH: 24, restA: 72, ratingStore: { lineups, injuries, playerStats: new Map() }, nowMs: now });
    assert.equal(res.rest.homeBackToBack, true);
    assert.equal(res.rest.awayBackToBack, false);
    assert.equal(res.rest.edgeHours, -48);
    assert.equal(res.lineups.homeConfirmedStarters, 1);
    assert.equal(res.lineups.awayConfirmedStarters, 1);
    assert.equal(res.injuries.homeOut, 1);
    assert.equal(res.injuries.timestampsAvailable, true);
    assert.equal(res.travel.available, true);
    assert.ok(res.flags.includes("HOME_B2B"));
    assert.ok(res.flags.includes("TIMESTAMPED_SCRATCH"));
    const missing = MI.contextSignalsForGame({ home: "A", away: "B", sport: "basketball" }, { restH: null, restA: null });
    assert.equal(missing.travel.available, false);
    assert.equal(missing.lineups.confirmed, false);
    assert.equal(missing.rest.homeHours, null);
  });
});

describe("League/market shadow evaluation, residual model and live-archive fallback", () => {
  function makeRows() {
    const rows = [];
    for (let i = 0; i < 140; i++) {
      const league = i % 2 ? "NBA" : "EPL";
      const sport = i % 2 ? "basketball" : "soccer";
      const pMarket = 0.38 + 0.24 * ((i * 17) % 100) / 100;
      const y = ((i * 43) % 100) / 100 < pMarket ? 1 : 0;
      const pModel = Math.min(0.92, Math.max(0.08, pMarket + (y ? 0.07 : -0.07) * ((i % 5) / 4)));
      rows.push({
        id: `seg-${i}`, sport, league, market: "moneyline",
        startTimestamp: 1767225600000 + i * 3600000,
        homeWon: y, marketHomeProb: pMarket, modelHomeProb: pModel,
        sharpHomeProb: Math.min(0.95, Math.max(0.05, pMarket + 0.005)),
        sharpClvPct: 0.6 + (i % 7) * 0.2,
        restEdgeHours: (i % 9) - 4,
        contextSignals: { rest: { homeBackToBack: i % 11 === 0, awayBackToBack: i % 13 === 0, edgeHours: (i % 9) - 4 } }
      });
    }
    return rows;
  }

  it("fits the residual candidate on outcome-minus-market residuals with per-league Platt", () => {
    const rows = makeRows();
    const model = MG.fitResidualModel(rows.slice(0, 80));
    assert.equal(model.fitted, true);
    assert.equal(model.weights.length, 7);
    assert.ok(model.weights.every(Number.isFinite));
    const platt = MG.fitPlattByGroup(rows.slice(0, 80), model);
    assert.equal(platt.global.fitted, true);
    assert.ok(platt.leagues.NBA && platt.leagues.EPL, "Platt calibration is fitted per league");
    const row = rows[0];
    const z = MG.residualBaseLogit(row, model);
    const p = MG.applyPlattGroup(z, row, platt);
    assert.ok(Number.isFinite(z) && p > 0 && p < 1);
  });

  it("evaluates each league/market separately and keeps paper gates locked without sharp-CLV proof", () => {
    const rows = makeRows();
    const seg = MG.runLeagueMarketEvaluation(rows);
    assert.equal(seg.schema, "league-market-shadow-v1");
    const keys = seg.segments.map(s => s.key).sort();
    assert.deepEqual(keys, ["basketball|NBA|moneyline", "soccer|EPL|moneyline"]);
    for (const s of seg.segments) {
      assert.equal(s.rows, 70);
      assert.ok(s.incumbent && s.candidate);
      assert.equal(s.candidate.id, "residual_prior");
      assert.equal(s.paperGate.paperOnly, true);
      assert.equal(s.paperGate.kellyMode, "paper");
      assert.deepEqual([...s.paperGate.modelWeightRange], [0, 0.15]);
    }
    const shadow = MG.runShadowChallenge(rows);
    assert.ok(shadow.candidates.some(c => c.id === "residual_prior"));
    assert.equal(shadow.paperGate.paperOnly, true);
    assert.ok(Array.isArray(shadow.paperGate.reasons));
  });

  it("flags three games in four nights from the schedule and keeps missing inputs null", () => {
    const now = Date.parse("2026-12-24T00:00:00Z");
    const scores = [
      { completed: true, home: "Celtics", away: "Knicks", startTimestamp: now - 86400000 },
      { completed: true, home: "Celtics", away: "Heat", startTimestamp: now - 2 * 86400000 }
    ];
    const res = MI.contextSignalsForGame({ home: "Celtics", away: "Lakers", sport: "basketball", startTimestamp: now }, { restH: 24, restA: 120, scores });
    assert.equal(res.rest.homeGamesLast4Days, 2);
    assert.equal(res.rest.awayGamesLast4Days, 0);
    assert.equal(res.rest.homeThreeInFour, true);
    assert.equal(res.rest.awayThreeInFour, false);
    assert.ok(res.flags.includes("HOME_3IN4"));
    const missing = MI.contextSignalsForGame({ home: "Celtics", away: "Lakers", sport: "basketball", startTimestamp: now }, {});
    assert.equal(missing.rest.homeGamesLast4Days, null);
    assert.equal(missing.rest.homeThreeInFour, false);
  });

  it("builds live labeled rows from completed recap/archive games with saved pregame snapshots", () => {
    const ts = 1797000000000;
    const state = {
      scores: [
        {
          id: "done-1", sport: "basketball", league: "NBA", completed: true, statusState: "post",
          homeScore: 110, awayScore: 101, startTimestamp: ts
        },
        {
          id: "no-model", sport: "basketball", league: "NBA", completed: true,
          homeScore: 99, awayScore: 90, startTimestamp: ts
        },
        { id: "live-1", sport: "basketball", league: "NBA", statusState: "in", homeScore: 55, awayScore: 50 }
      ],
      pregameSnapshots: {
        "done-1": { modelProbHome: 0.61, closeHomeMl: -150, closeAwayMl: 130, capturedAt: ts - 60000 }
      },
      marketSteamHistory: {},
      _archiveRecords: [
        {
          eventId: "arch-1", sport: "soccer", league: "EPL", completed: true,
          homeScore: 2, awayScore: 1, startTimestamp: ts - 86400000,
          close: { homeMl: -120, awayMl: 100 }, modelProbHome: 0.55, sharpHomeProb: 0.57
        },
        {
          eventId: "arch-no-model", sport: "soccer", league: "EPL", completed: true,
          homeScore: 0, awayScore: 0, startTimestamp: ts - 90000000,
          close: { homeMl: -110, awayMl: -110 }
        }
      ]
    };
    const rows = MG.rowsFromLiveState(state);
    assert.equal(rows.length, 2, "only completed games with a saved pregame model probability and market price count");
    const live = rows.find(r => r.source === "live-snapshot");
    assert.ok(live && live.homeWon === 1 && Math.abs(live.modelHomeProb - 0.61) < 1e-9);
    assert.ok(live.marketHomeProb > 0.55 && live.marketHomeProb < 0.65);
    const arch = rows.find(r => r.source === "odds-archive");
    assert.ok(arch && arch.league === "EPL" && Math.abs(arch.sharpHomeProb - 0.57) < 1e-9);
  });
});

describe("Top-down Market Discrepancy / Soft Line scanner", () => {
  it("tags a retail book that lags a confirmed Pinnacle move and scores top-down CLV vs close", () => {
    const now = 1797000000000;
    const start = now + 3600000;
    const game = {
      id: "disc-1", sport: "basketball", league: "NBA", home: "BOS", away: "LAL",
      startTimestamp: start, statusState: "pre",
      sharpBenchmark: {
        provider: "Pinnacle", eventKey: "pin:1", fresh: true, sourceQuoteAt: now - 10000,
        opening: { homeMl: -110, awayMl: -110 },
        latest: { homeMl: -170, awayMl: 140 },
        closing: { homeMl: -200, awayMl: 170 }
      },
      allOdds: [
        { providerName: "Pinnacle", sharp: true, homeMl: -170, awayMl: 140, sourceQuoteAt: now - 10000 },
        { providerName: "DraftKings", homeMl: 100, awayMl: -120, sourceQuoteAt: now - 5000 },
        { providerName: "FanDuel", homeMl: -165, awayMl: 135, sourceQuoteAt: now - 5000 },
        { providerName: "DraftKings Live", isLive: true, homeMl: 130, awayMl: -155, sourceQuoteAt: now - 2000 },
        { providerName: "Caesars", isLive: true, homeMl: 120, awayMl: -145, sourceQuoteAt: now - 2000 }
      ]
    };
    const res = MI.scanMarketDiscrepancies([game], { nowMs: now });
    assert.equal(res.readOnly, true);
    assert.equal(res.opportunities.length, 1, "only the fresh pregame retail lag is tagged");
    const opp = res.opportunities[0];
    assert.equal(opp.tag, "Market Discrepancy / Soft Line");
    assert.equal(opp.book, "DraftKings");
    assert.equal(opp.side, "HOME");
    assert.ok(opp.movePct > 1, "Pinnacle move must be confirmed");
    assert.ok(opp.lagPct > opp.thresholdPct, "lag must exceed vig + 0.5% slippage");
    assert.ok(opp.thresholdPct >= 5 && opp.thresholdPct < 5.5, "threshold includes vig plus 0.5 percentage points");
    assert.equal(opp.detectedAt, now);

    const score = MI.scoreDiscrepancyClv(res.opportunities, [game]);
    assert.equal(score.topDown, true);
    assert.equal(score.separateFromRatingModel, true);
    assert.equal(score.n, 1);
    assert.ok(score.meanPct > 0, "soft line taken before Pinnacle close should show positive top-down CLV");
    assert.equal(score.beatClosePct, 100);

    const liveGame = { ...game, isLive: true };
    assert.equal(MI.scanMarketDiscrepancies([liveGame], { nowMs: now }).opportunities.length, 0);
    const finishedGame = { ...game, completed: true, statusState: "post" };
    assert.equal(MI.scanMarketDiscrepancies([finishedGame], { nowMs: now }).opportunities.length, 0);
    const noMove = { ...game, sharpBenchmark: { ...game.sharpBenchmark, latest: { homeMl: -112, awayMl: -108 } } };
    assert.equal(MI.scanMarketDiscrepancies([noMove], { nowMs: now }).opportunities.length, 0, "no confirmed Pinnacle move means no tag");
  });

  it("evaluated game rows expose a read-only softLineTag", () => {
    const { QE } = loadEngine();
    const now = Date.now();
    const game = {
      id: "disc-tag-1", sport: "basketball", league: "NBA", home: "BOS", away: "LAL",
      homeFull: "Boston Celtics", awayFull: "Los Angeles Lakers",
      startTimestamp: now + 3600000, statusState: "pre", hasRealMl: true, homeMl: -170, awayMl: 140,
      sharpBenchmark: {
        provider: "Pinnacle", eventKey: "pin:tag", fresh: true, sourceQuoteAt: now - 5000,
        opening: { homeMl: -110, awayMl: -110 }, latest: { homeMl: -170, awayMl: 140 }
      },
      allOdds: [
        { providerName: "Pinnacle", sharp: true, homeMl: -170, awayMl: 140, sourceQuoteAt: now - 5000 },
        { providerName: "DraftKings", homeMl: 100, awayMl: -120, sourceQuoteAt: now - 5000 }
      ]
    };
    const [m] = QE.evaluateAllMatchups([game]);
    assert.ok(m.softLineTag, "evaluated row must carry the tag");
    assert.equal(m.softLineTag.tag, "Market Discrepancy / Soft Line");
    assert.equal(m.softLineTag.book, "DraftKings");
    assert.equal(m.softLineTag.readOnly, true);
  });
});
