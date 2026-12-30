"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

const root = path.join(__dirname, "..");
const importWorker = (file) => import(pathToFileURL(path.join(root, "sportsdata-worker", file)).href);

function loadQuantEngine(customState = {}) {
  const state = {
    scores: [], props: [], betBetterProps: [], futures: [], providers: [],
    betBetterRankings: [], betBetterPredictions: [], standings: [], teamHistory: {},
    leagueStats: {}, pregameSnapshots: {}, betLedger: [],
    filters: { sportsbook: "PRIMARY" },
    settings: { bbWeight: 0.65, kellyMult: 0.25, minEdge: -100 },
    dataSettings: { minEvPct: 1, minWinProbPct: 50, strongHitRatePct: 60, mcTrials: 120, copulaTrials: 200 },
    ...customState
  };
  const sandbox = {
    window: {}, console, Math, Date, Number, String, Array, Object, Map, Set, RegExp, JSON,
    isNaN, isFinite, parseFloat, parseInt, TextEncoder, setTimeout, clearTimeout
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const f of [
    "kelly-optimizer.js", "sport-models.js", "calibration.js", "stats-utils.js", "prop-calibration.js", "ledger-controller.js",
    "ml-ratings.js", "engine-math.js", "sim-tennis.js", "engine-soccer.js", "sim-models.js",
    "betting-math.js", "backtest-report.js", "prop-correlations.js", "engine-features.js",
    "engine-prop-distributions.js", "engine-simulation.js", "engine-golf.js", "engine-props.js",
    "market-integrity.js", "engine-evaluation.js", "quant-engine.js"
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

function nbaState() {
  return [
    {
      id: "g1", sport: "basketball", league: "NBA", away: "BOS", home: "LAL",
      awayFull: "Boston Celtics", homeFull: "Los Angeles Lakers",
      startTimestamp: Date.now() + 3600000, status: "Scheduled", completed: false,
      homeSpread: -3.5, overUnder: 224.5
    },
    {
      id: "g2", sport: "basketball", league: "NBA", away: "NYK", home: "CHI",
      awayFull: "New York Knicks", homeFull: "Chicago Bulls",
      startTimestamp: Date.now() + 7200000, status: "Scheduled", completed: false,
      homeSpread: 1.5, overUnder: 219.5
    }
  ];
}

function seedProfiles(QE) {
  for (let i = 0; i < 8; i++) {
    QE.recordPlayerStatSample({ player: "Batch Player", team: "Boston Celtics", sport: "basketball", league: "NBA", marketKey: "Points", value: 22 + (i % 5), sampleKey: `gl-${i}` });
    QE.recordPlayerStatSample({ player: "Side Player", team: "Los Angeles Lakers", sport: "basketball", league: "NBA", marketKey: "Assists", value: 5 + (i % 3), sampleKey: `gl-${i}` });
  }
}

describe("Cloudflare Worker props path", () => {
  it("trims the snapshot and sends more than 5000 live props in under-4MB batches", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    sandbox.fetch = null;
    const games = nbaState();
    state.scores = games;
    seedProfiles(QE);
    const bosKey = QE.canonicalTeamKey("Boston Celtics");
    const lalKey = QE.canonicalTeamKey("Los Angeles Lakers");
    const otherTeamKey = QE.canonicalTeamKey("Other Team");
    const batchPk = QE.canonicalPlayerKey("Batch Player");
    QE.ratingStore.injuries.set(`basketball|${batchPk}`, { player: "Batch Player", team: "Boston Celtics", status: "Out", statusCode: "out" });
    QE.ratingStore.injuries.set("hockey|unrelated", { player: "Unrelated Player", team: "Other Team", status: "Out", statusCode: "out" });
    QE.ratingStore.teamInjuries.set(`basketball|${bosKey}`, [{ player: "Batch Player", status: "Out" }]);
    QE.ratingStore.teamInjuries.set(`hockey|${otherTeamKey}`, [{ player: "Unrelated Player" }]);
    QE.ratingStore.teamStats.set(`basketball|${bosKey}`, { offRating: 1.1 });
    QE.ratingStore.teamStats.set(`hockey|${otherTeamKey}`, { offRating: 0.9 });
    QE.ratingStore.propTeamSignals.set(bosKey, { ratio: 1.05 });
    QE.ratingStore.propTeamSignals.set(otherTeamKey, { ratio: 0.95 });
    QE.ratingStore.standingsMap.set(bosKey, { winPct: 0.6 });
    QE.ratingStore.standingsMap.set(otherTeamKey, { winPct: 0.4 });
    QE.ratingStore.lineups.set(batchPk, { role: "starter", status: "confirmed" });
    QE.ratingStore.lineups.set("other-pk", { role: "starter" });
    QE.ratingStore.teamEfficiency.set(`basketball|${bosKey}`, { adj: 1 });
    QE.ratingStore.teamEfficiency.set(`hockey|${otherTeamKey}`, { adj: 1 });
    const unrelated = [];
    for (let i = 0; i < 150; i++) {
      unrelated.push([`unrelated${i}`, {
        player: `Unrelated ${i}`, team: "Other", sport: "hockey", league: "NHL", stats: {
          goals: { avg: i, sd: 2, count: 10, recentVals: [i], keyedVals: { old: i } }
        }
      }]);
    }
    for (const [k, v] of unrelated) QE.ratingStore.playerStats.set(k, v);
    const hugeLeagueStats = {};
    for (let i = 0; i < 40; i++) hugeLeagueStats[`hockey:big${i}`] = { categories: [{ name: "Goals", leaders: [{ value: 10 }, { value: 11 }, { value: 12 }] }], blob: "x".repeat(50000) };
    hugeLeagueStats["basketball:nba"] = { categories: [{ name: "Points", leaders: [{ value: 112 }, { value: 110 }, { value: 108 }] }], blob: "x".repeat(50000) };
    state.leagueStats = hugeLeagueStats;
    state.dataSettings = { ...state.dataSettings, propsWorkerUrl: "https://worker.test" };
    const props = [];
    for (let i = 0; i < 5200; i++) {
      const g = games[i % 2];
      props.push({
        id: `p_${i}`, player: "Batch Player", team: i % 2 ? "Los Angeles Lakers" : "Boston Celtics",
        sport: "basketball", league: "NBA", gameId: g.id, matchup: `${g.away} @ ${g.home}`,
        market: "Points", line: 24.5, lineDisplay: "24.5", overOdds: -110, underOdds: -110,
        sportsbook: "ESPN BET", extraUiField: "keep-me"
      });
    }
    state.props = props;
    const bodies = [];
    sandbox.fetch = async (url, init) => {
      assert.equal(url, "https://worker.test/v1/props/evaluate");
      const body = JSON.parse(init.body);
      bodies.push({ bytes: Buffer.byteLength(init.body), body });
      return {
        ok: true, status: 200,
        json: async () => ({
          schema: "sports-props-eval-v2",
          props: body.props.map(p => ({
            ...p, projection: 25, chosenProb: 0.6, sideLean: "OVER", signal: "OVER",
            evPct: 5, propKelly: 5, posteriorSd: 0.04, propBookCount: 2, quoteAgeMin: 1,
            workerTouched: true
          })),
          betBetterProps: body.betBetterProps.map(p => ({ ...p, workerTouched: true })),
          sgpCopulaByGame: {}
        })
      };
    };
    let portfolioCalls = 0;
    sandbox.window.QuantWorker = {
      portfolioKelly: async ({ bets }) => {
        portfolioCalls += 1;
        return bets.map(b => ({ id: b.id, portfolioKellyPct: 0.25 }));
      }
    };
    const res = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(res.source, "worker");
    assert.equal(res.props, 5200);
    assert.equal(res.requests, bodies.length, "result must report the Worker request count");
    assert.ok(Number.isFinite(res.ms) && res.ms >= 0, "result must report the Worker duration");
    assert.ok(bodies.length >= 2, "more than 5000 props must be split across Worker requests");
    for (const { bytes, body } of bodies) {
      assert.ok(bytes <= 4 * 1024 * 1024, `request body must stay under 4 MiB, got ${bytes}`);
      assert.ok(body.props.length + body.betBetterProps.length <= 130, `chunks must stay CPU-safe, got ${body.props.length + body.betBetterProps.length} props`);
      assert.ok(!body.props.some(p => p.extraUiField), "UI-only fields must not be sent to the Worker");
      const ps = body.engineState.playerStats;
      const es = body.engineState;
      assert.ok(ps.length <= 4, `snapshot must trim unrelated player stats, got ${ps.length}`);
      assert.ok(!JSON.stringify(ps).includes("Unrelated"), "unrelated profiles must be excluded");
      assert.ok(!JSON.stringify(ps).includes("keyedVals"), "worker snapshot must omit client-only game-keyed residuals");
      assert.equal(es.injuries.length, 1, "snapshot must keep only injuries for chunk players and teams");
      assert.ok(!JSON.stringify(es).includes("Unrelated Player"), "unrelated injuries must be excluded");
      assert.ok(!JSON.stringify(es).includes("Other Team"), "unrelated teams must be excluded");
      for (const field of ["teamStats", "propTeamSignals", "standingsMap", "teamInjuries", "teamEfficiency"]) {
        assert.ok(Array.isArray(es[field]), `${field} must be an entry array`);
        for (const [k] of es[field]) {
          const suffix = String(k).split("|").pop();
          assert.ok(suffix === bosKey || suffix === lalKey, `${field} kept unrelated team ${k}`);
        }
      }
      assert.ok(es.lineups.length >= 1, "snapshot must keep lineups for chunk players");
      for (const [k] of es.lineups) {
        assert.equal(String(k).split("|").pop(), batchPk, "snapshot must keep only prop player lineups");
      }
      assert.deepEqual(Object.keys(body.state.leagueStats), ["basketball:nba"]);
      assert.ok(body.state.scores.length >= 1 && body.state.scores.length <= 2, "each chunk must keep only the games its props need");
      assert.equal(body.options.skipPortfolio, true, "the client must solve the global portfolio once after merging");
      assert.equal(body.options.skipCopula, true, "the client must compute the global same-game copula after merging");
      assert.equal(body.options.fullSim, false, "large multi-batch runs must keep the local missing-profile pricing mode");
      assert.equal(body.options.fullSimProps, false);
      assert.equal(body.options.fullSimBb, true);
    }
    assert.ok(portfolioCalls >= 1, "client must solve the global portfolio after merging Worker batches");
    assert.equal(state.props.length, 5200);
    assert.equal(state.props[0].extraUiField, "keep-me", "original UI fields must survive the Worker merge");
    assert.equal(state.props[0].workerTouched, true);
    assert.equal(state.props[0].propKelly, 0.25);
  });

  it("matches local evaluation when using the trimmed snapshot through the real Worker payload", async () => {
    const { evaluatePropsPayload } = await importWorker("props.mjs");
    const game = nbaState()[0];
    const makeProps = () => [
      {
        id: "w1", player: "Batch Player", team: "Boston Celtics", sport: "basketball", league: "NBA",
        gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 24.5, lineDisplay: "24.5",
        overOdds: -110, underOdds: -110, sportsbook: "ESPN BET", quoteTs: Date.now(), extraUiField: "ui-only"
      },
      {
        id: "w2", player: "Side Player", team: "Los Angeles Lakers", sport: "basketball", league: "NBA",
        gameId: "g1", matchup: "BOS @ LAL", market: "Assists", line: 5.5, lineDisplay: "5.5",
        overOdds: -105, underOdds: -115, sportsbook: "DraftKings", quoteTs: Date.now()
      }
    ];
    const local = loadQuantEngine();
    local.state.scores = [game];
    seedProfiles(local.QE);
    local.state.props = makeProps();
    const localRes = await local.QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(localRes.source, "local");

    const remote = loadQuantEngine();
    remote.state.scores = [game];
    seedProfiles(remote.QE);
    remote.state.props = makeProps();
    remote.state.dataSettings = { ...remote.state.dataSettings, propsWorkerUrl: "https://worker.test" };
    const { QE: workerQE } = loadQuantEngine();
    let body = null;
    remote.sandbox.fetch = async (url, init) => {
      body = JSON.parse(init.body);
      const data = await evaluatePropsPayload(body, { QE: workerQE });
      return { ok: true, status: 200, json: async () => data };
    };
    const remoteRes = await remote.QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(remoteRes.source, "worker");
    assert.ok(body);
    assert.ok(!body.props.some(p => p.extraUiField));
    assert.ok(body.engineState.playerStats.length <= 4);
    assert.equal(body.options.fullSim, true, "small evaluations must keep the local full-sim pricing mode");
    assert.equal(body.options.skipPortfolio, true, "client applies the portfolio after the Worker result");
    assert.equal(remote.state.props.length, 2);
    for (const key of ["projection", "chosenProb", "evPct", "signal", "playRec", "sideLean", "breakEvenProb"]) {
      for (let i = 0; i < 2; i++) {
        assert.equal(remote.state.props[i][key], local.state.props[i][key], `${key} must match local for prop ${i}`);
      }
    }
    assert.equal(remote.state.props[0].extraUiField, "ui-only");
  });

  it("retries a busy 429 response without splitting or falling back to local", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    sandbox.fetch = null;
    const game = nbaState()[0];
    state.scores = [game];
    state.dataSettings = { ...state.dataSettings, propsWorkerUrl: "https://worker.test" };
    state.props = [0, 1].map(i => ({
      id: `busy_${i}`, player: `Busy Player ${i}`, team: "Boston Celtics", sport: "basketball", league: "NBA",
      gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 20.5, lineDisplay: "20.5",
      overOdds: -110, underOdds: -110, sportsbook: "ESPN BET", quoteTs: Date.now()
    }));
    const bodies = [];
    let calls = 0;
    sandbox.fetch = async (url, init) => {
      calls += 1;
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (calls === 1) {
        return {
          ok: false, status: 429,
          headers: { get: (name) => (String(name).toLowerCase() === "retry-after" ? "0" : null) },
          text: async () => JSON.stringify({ error: "Server busy; try again shortly" })
        };
      }
      return {
        ok: true, status: 200,
        json: async () => ({
          schema: "sports-props-eval-v2",
          props: body.props.map(p => ({ ...p, projection: 20, signal: "PASS", playRec: "SKIP", sideLean: "OVER", chosenProb: 0.5, evPct: 0, propKelly: 0 })),
          betBetterProps: [], sgpCopulaByGame: null
        })
      };
    };
    const res = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(res.source, "worker");
    assert.equal(calls, 2, "busy request must be retried once");
    assert.equal(bodies.length, 2);
    assert.ok(bodies.every(b => b.props.length === 2), "busy retry must not split the chunk");
    assert.equal(state.props.length, 2);
  });

  it("splits a failed transport chunk and still finishes through the Worker", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    sandbox.fetch = null;
    const game = nbaState()[0];
    state.scores = [game];
    state.dataSettings = { ...state.dataSettings, propsWorkerUrl: "https://worker.test" };
    state.props = [0, 1, 2, 3].map(i => ({
      id: `split_${i}`, player: `Split Player ${i}`, team: "Boston Celtics", sport: "basketball", league: "NBA",
      gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 20.5, lineDisplay: "20.5",
      overOdds: -110, underOdds: -110, sportsbook: "ESPN BET", quoteTs: Date.now()
    }));
    const successSizes = [];
    let calls = 0;
    sandbox.fetch = async (url, init) => {
      calls += 1;
      const body = JSON.parse(init.body);
      if (calls === 1) throw new TypeError("Failed to fetch");
      successSizes.push(body.props.length);
      return {
        ok: true, status: 200,
        json: async () => ({
          schema: "sports-props-eval-v2",
          props: body.props.map(p => ({ ...p, projection: 20, signal: "PASS", playRec: "SKIP", sideLean: "OVER", chosenProb: 0.5, evPct: 0, propKelly: 0 })),
          betBetterProps: [], sgpCopulaByGame: null
        })
      };
    };
    const res = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(res.source, "worker");
    assert.equal(calls, 3, "failed chunk must split into two smaller requests");
    assert.deepEqual(successSizes, [2, 2]);
    assert.equal(state.props.length, 4);
  });

  it("keeps split-game Worker results equal to local, including book count, sharp anchor, and copula", async () => {
    const { evaluatePropsPayload } = await importWorker("props.mjs");
    const game = nbaState()[0];
    const makeProps = () => {
      const props = [];
      for (let i = 0; i < 100; i++) {
        props.push({
          id: `book_${i}`, player: "Batch Player", team: "Boston Celtics", sport: "basketball", league: "NBA",
          gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 24.5, lineDisplay: "24.5",
          overOdds: -110 - (i % 3), underOdds: -110 + (i % 3), sportsbook: `Book ${i % 12}`, quoteTs: Date.now()
        });
      }
      props.push({
        id: "pinnacle", player: "Batch Player", team: "Boston Celtics", sport: "basketball", league: "NBA",
        gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 24.5, lineDisplay: "24.5",
        overOdds: -110, underOdds: -110, sportsbook: "Pinnacle", quoteTs: Date.now()
      });
      props.push({
        id: "prizepicks", player: "Batch Player", team: "Boston Celtics", sport: "basketball", league: "NBA",
        gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 24.5, lineDisplay: "24.5",
        overOdds: -110, underOdds: null, allowedWagerTypes: "over", sportsbook: "PrizePicks", quoteTs: Date.now()
      });
      return props;
    };
    const local = loadQuantEngine();
    local.state.scores = [game];
    seedProfiles(local.QE);
    local.state.props = makeProps();
    const localRes = await local.QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(localRes.source, "local");

    const remote = loadQuantEngine();
    remote.state.scores = [game];
    seedProfiles(remote.QE);
    remote.state.props = makeProps();
    remote.state.dataSettings = { ...remote.state.dataSettings, propsWorkerUrl: "https://worker.test" };
    const { QE: workerQE } = loadQuantEngine();
    const bodies = [];
    remote.sandbox.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      const data = await evaluatePropsPayload(body, { QE: workerQE });
      return { ok: true, status: 200, json: async () => data };
    };
    const remoteRes = await remote.QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(remoteRes.source, "worker");
    assert.equal(bodies.length, 8, "102 NEGBIN Points props must split across CPU-safe Worker chunks");
    for (const body of bodies) assert.ok(body.props.length <= 130, `each chunk must stay CPU-safe, got ${body.props.length}`);
    assert.equal(bodies[0].props.length, 14, "NEGBIN posterior props cost 11 each, so the first chunk holds 14");
    const tailBody = bodies[bodies.length - 1];
    assert.equal(tailBody.props[0].id, "book_98");
    assert.equal(tailBody.props[tailBody.props.length - 1].id, "prizepicks");
    assert.equal(tailBody.options.propBookCounts.length, 1);
    assert.equal(tailBody.options.propBookCounts[0][1], 14, "split chunk must keep the full-slate book count");
    assert.equal(tailBody.options.sharpAnchors.length, 1, "split chunk must keep the full-slate sharp anchor");
    for (let i = 0; i < local.state.props.length; i++) {
      for (const key of ["projection", "chosenProb", "evPct", "signal", "playRec", "sideLean", "breakEvenProb", "nvOver", "propBookCount"]) {
        assert.equal(remote.state.props[i][key], local.state.props[i][key], `${key} must match local for split prop ${i}`);
      }
      assert.equal(Boolean(remote.state.props[i].sgpCopula), Boolean(local.state.props[i].sgpCopula), `copula attachment must match local for split prop ${i}`);
      if (local.state.props[i].sgpCopula) {
        assert.equal(remote.state.props[i].sgpCopula.legCount, local.state.props[i].sgpCopula.legCount);
        assert.equal(remote.state.props[i].sgpCopula.jointWinProb, local.state.props[i].sgpCopula.jointWinProb);
      }
    }
    assert.equal(remote.state.sgpCopulaByGame.g1.legCount, local.state.sgpCopulaByGame.g1.legCount);
    assert.equal(remote.state.sgpCopulaByGame.g1.jointWinProb, local.state.sgpCopulaByGame.g1.jointWinProb);
  });

  it("ignores ESPN Leader season totals and cleans polluted cached profiles", () => {
    const { QE } = loadQuantEngine();
    QE.recordPlayerStatSample({
      player: "Leader Goal Man", team: "VAN", sport: "hockey", league: "NHL",
      marketKey: "Goals", value: 14, source: "ESPN Leader", sampleKey: "ldr|g1|Goals|1"
    });
    assert.equal(QE.getPlayerStatProfile("Leader Goal Man", "Goals Milestones", "hockey"), null);

    QE.ratingStore.playerStats.set("leaderpolluted", {
      player: "Leader Polluted", team: "VAN", sport: "hockey", league: "NHL",
      gamesPlayed: 10, espnResolved: true,
      stats: {
        goals: {
          avg: 12.1, sd: 2, count: 12, recentVals: [14, 14, 14, 14, 14, 1],
          keyedVals: { ldr: 14, "401893001": 1 }, seenKeys: ["ldr|g1|Goals|1", "ldr|g2|Goals|1", "401893001|G"],
          source: "ESPN Leader"
        }
      }
    });
    const cleaned = QE.stripEspnLeaderSamplesFromPlayerStats();
    assert.equal(cleaned, 1);
    const profile = QE.getPlayerStatProfile("Leader Polluted", "Goals Milestones", "hockey");
    assert.ok(profile);
    assert.equal(profile.avg, 1);
    assert.equal(profile.count, 1);
    assert.deepEqual(profile.recentVals, [1]);
    assert.equal(profile.keyedVals.ldr, undefined);

    QE.resetEngine();
    for (let i = 0; i < 8; i++) {
      QE.recordPlayerStatSample({
        player: "Milestone Man", team: "VAN", sport: "hockey", league: "NHL",
        marketKey: "Goals", value: i % 2, source: "ESPN Box", sampleKey: `g-${i}`
      });
    }
    const [row] = QE.buildEvaluatedProps([{
      id: "ms1", player: "Milestone Man", team: "VAN", sport: "hockey", league: "NHL",
      market: "Goals Milestones", line: 2.5, lineDisplay: "3+", overOdds: 7500, underOdds: null,
      allowedWagerTypes: "over", sportsbook: "DraftKings", matchup: "VAN @ SJ", quoteTs: Date.now()
    }]);
    assert.ok(row.projection < 1.5, `goals milestone projection must be per-game, got ${row.projection}`);
    assert.ok(row.evPct < 100, `goals milestone EV must not be inflated by season totals, got ${row.evPct}`);

    QE.resetEngine();
    for (let i = 0; i < 8; i++) {
      QE.recordPlayerStatSample({
        player: "Over Only Man", team: "VAN", sport: "hockey", league: "NHL",
        marketKey: "Goals", value: i % 2, source: "ESPN Box", sampleKey: `g-${i}`
      });
    }
    const [regularOver] = QE.buildEvaluatedProps([{
      id: "oo1", player: "Over Only Man", team: "VAN", sport: "hockey", league: "NHL",
      market: "Goals", line: 2.5, lineDisplay: "2.5", overOdds: 7500, underOdds: null,
      allowedWagerTypes: "over", sportsbook: "DraftKings", matchup: "VAN @ SJ", quoteTs: Date.now()
    }]);
    assert.ok(regularOver.projection > 1.0, `non-milestone over-only market must still shrink toward its line, got ${regularOver.projection}`);
  });

  it("weights profile-bearing posterior props so heavy chunks stay under the CPU budget", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    sandbox.fetch = null;
    const game = nbaState()[0];
    state.scores = [game];
    seedProfiles(QE);
    state.dataSettings = { ...state.dataSettings, propsWorkerUrl: "https://worker.test" };
    state.props = Array.from({ length: 20 }, (_, i) => ({
      id: `assist_${i}`, player: "Side Player", team: "Los Angeles Lakers", sport: "basketball", league: "NBA",
      gameId: "g1", matchup: "BOS @ LAL", market: "Assists", line: 5.5, lineDisplay: "5.5",
      overOdds: -110, underOdds: -110, sportsbook: "ESPN BET", quoteTs: Date.now()
    }));
    const bodies = [];
    sandbox.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      return {
        ok: true, status: 200,
        json: async () => ({
          schema: "sports-props-eval-v2",
          props: body.props.map(p => ({ ...p, projection: 5, chosenProb: 0.5, sideLean: "OVER", signal: "PASS", playRec: "SKIP", evPct: 0, propKelly: 0 })),
          betBetterProps: [], sgpCopulaByGame: null
        })
      };
    };
    const res = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(res.source, "worker");
    assert.equal(bodies.length, 2, "20 NEGBIN profile props must split into two CPU-safe chunks");
    assert.equal(bodies[0].props.length, 17, "first chunk must stop at the weighted cost cap");
    assert.equal(bodies[1].props.length, 3);
    assert.ok(!JSON.stringify(bodies[0].engineState).includes("keyedVals"));
  });

  it("falls back to local math when the Worker rejects a chunk, and reports request count on success", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    sandbox.fetch = null;
    const game = nbaState()[0];
    state.scores = [game];
    state.dataSettings = { ...state.dataSettings, propsWorkerUrl: "https://worker.test" };
    state.props = [0, 1].map(i => ({
      id: `fb_${i}`, player: `Fallback Player ${i}`, team: "Boston Celtics", sport: "basketball", league: "NBA",
      gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 20.5, lineDisplay: "20.5",
      overOdds: -110, underOdds: -110, sportsbook: "ESPN BET", quoteTs: Date.now()
    }));
    let calls = 0;
    sandbox.fetch = async () => {
      calls += 1;
      return { ok: false, status: 400, headers: { get: () => null }, text: async () => JSON.stringify({ error: "Bad request" }) };
    };
    const res = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(res.source, "local", "a fatal Worker error must fall back to local math");
    assert.equal(calls, 1, "a fatal 4xx must not retry or split");
    assert.equal(state.props.length, 2);
    assert.ok(state.props.every(p => Number.isFinite(Number(p.projection))), "local fallback must price every prop");

    sandbox.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      return {
        ok: true, status: 200,
        json: async () => ({
          schema: "sports-props-eval-v2",
          props: body.props.map(p => ({ ...p, projection: 20, signal: "PASS", playRec: "SKIP", sideLean: "OVER", chosenProb: 0.5, evPct: 0, propKelly: 0 })),
          betBetterProps: [], sgpCopulaByGame: null
        })
      };
    };
    const ok = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(ok.source, "worker");
    assert.equal(ok.requests, 1);
    assert.ok(Number.isFinite(ok.ms) && ok.ms >= 0);
  });

  it("falls back to local math at once on a rate-limit 429 without sleeping for the reset", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    sandbox.fetch = null;
    const game = nbaState()[0];
    state.scores = [game];
    state.dataSettings = { ...state.dataSettings, propsWorkerUrl: "https://worker.test" };
    state.props = [0, 1].map(i => ({
      id: `rl_${i}`, player: `Rate Player ${i}`, team: "Boston Celtics", sport: "basketball", league: "NBA",
      gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 20.5, lineDisplay: "20.5",
      overOdds: -110, underOdds: -110, sportsbook: "ESPN BET", quoteTs: Date.now()
    }));
    let calls = 0;
    sandbox.fetch = async () => {
      calls += 1;
      return {
        ok: false, status: 429,
        headers: { get: (name) => (String(name).toLowerCase() === "retry-after" ? "45" : null) },
        text: async () => JSON.stringify({ error: "Rate limit exceeded" })
      };
    };
    const t0 = Date.now();
    const res = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(res.source, "local", "rate limit must fall back to local math");
    assert.equal(calls, 1, "rate limit must not retry or split");
    assert.ok(Date.now() - t0 < 5000, "rate limit fallback must not sleep for retry-after");
    assert.ok(state.props.every(p => Number.isFinite(Number(p.projection))));
  });

  it("splits forced CPU-killed 130-prop chunks and keeps two 15,000-prop refreshes under 400 requests", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    sandbox.fetch = null;
    const game = nbaState()[0];
    state.scores = [game];
    state.dataSettings = { ...state.dataSettings, propsWorkerUrl: "https://worker.test" };
    state.dataSettings = { ...state.dataSettings, mcTrials: 80 };
    state.props = Array.from({ length: 15000 }, (_, i) => ({
      id: `bulk_${i}`, player: `Bulk Player ${i % 40}`, team: "Boston Celtics", sport: "basketball", league: "NBA",
      gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 20.5, lineDisplay: "20.5",
      overOdds: -110, underOdds: -110, sportsbook: "ESPN BET", quoteTs: Date.now()
    }));
    const attempts = [];
    let failNext = 0;
    sandbox.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      const n = body.props.length + body.betBetterProps.length;
      const forced = n === 130 && failNext > 0;
      if (forced) failNext -= 1;
      attempts.push({ n, forced });
      if (forced) throw new TypeError("Failed to fetch");
      return {
        ok: true, status: 200,
        json: async () => ({
          schema: "sports-props-eval-v2",
          props: body.props.map(p => ({ ...p, projection: 20, signal: "PASS", playRec: "SKIP", sideLean: "OVER", chosenProb: 0.5, evPct: 0, propKelly: 0 })),
          betBetterProps: body.betBetterProps.map(p => ({ ...p, projection: 20, signal: "PASS", playRec: "SKIP", sideLean: "OVER", chosenProb: 0.5, evPct: 0, propKelly: 0 })),
          sgpCopulaByGame: null
        })
      };
    };
    let total = 0;
    for (const kills of [6, 8]) {
      const before = attempts.length;
      failNext = kills;
      const res = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
      assert.equal(res.source, "worker", "forced CPU kills must not cause a local fallback");
      const round = attempts.slice(before);
      const forcedCount = round.filter(a => a.forced).length;
      assert.equal(forcedCount, kills, "all forced 130-prop failures must be exercised");
      assert.equal(res.requests, round.length, "result must count every attempt, including splits");
      const plan = Math.ceil(15000 / 130);
      assert.equal(round.length, plan + kills * 2, "each CPU-killed plan chunk adds its failed attempt plus two half-chunk requests");
      total += round.length;
      assert.ok(round.every(a => a.forced || a.n <= 130), "every chunk must stay at or under the 130-prop cap");
    }
    assert.ok(total <= 400, `two refreshes with forced kills must stay under 400 requests, got ${total}`);
    assert.equal(state.props.length, 15000);
    assert.ok(state.props.every(p => Number.isFinite(Number(p.projection))));
  });

  it("filters one-sided milestones before Worker dispatch and keeps them as skipped rows", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    sandbox.fetch = null;
    const game = nbaState()[0];
    state.scores = [game];
    state.dataSettings = { ...state.dataSettings, propsWorkerUrl: "https://worker.test" };
    const regular = [0, 1].map(i => ({
      id: `reg_${i}`, player: `Regular Player ${i}`, team: "Boston Celtics", sport: "basketball", league: "NBA",
      gameId: "g1", matchup: "BOS @ LAL", market: "Points", line: 20.5, lineDisplay: "20.5",
      overOdds: -110, underOdds: -110, sportsbook: "ESPN BET", quoteTs: Date.now()
    }));
    const milestones = Array.from({ length: 140 }, (_, i) => ({
      id: `ms_${i}`, player: `Milestone Player ${i}`, team: "Boston Celtics", sport: "basketball", league: "NBA",
      gameId: "g1", matchup: "BOS @ LAL", market: i % 2 ? "Points Milestones" : "Points", line: 24.5,
      lineDisplay: i % 2 ? "25+" : "25+", overOdds: 620, underOdds: null, sportsbook: "ESPN BET", quoteTs: Date.now()
    }));
    state.props = [...regular, ...milestones];
    const bodies = [];
    sandbox.fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      return {
        ok: true, status: 200,
        json: async () => ({
          schema: "sports-props-eval-v2",
          props: body.props.map(p => ({ ...p, projection: 20, chosenProb: 0.5, sideLean: "OVER", signal: "PASS", playRec: "SKIP", evPct: 0, propKelly: 0 })),
          betBetterProps: [], sgpCopulaByGame: null
        })
      };
    };
    const res = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(res.source, "worker");
    assert.equal(bodies.length, 1, "140 milestones must be dropped before chunk planning, not sent as extra requests");
    assert.equal(bodies[0].props.length, 2, "only the two regular props go to the Worker");
    assert.ok(bodies[0].props.every(p => !/milestone/i.test(p.market) && !/\+$/.test(String(p.lineDisplay || ""))));
    assert.equal(state.props.length, 142);
    const skipped = state.props.filter(p => p.id && p.id.startsWith("ms_"));
    assert.equal(skipped.length, 140);
    assert.ok(skipped.every(p => p.skippedOneSided === true && p.primaryBlockReason === "ONE_SIDED_MILESTONE"));
  });

  it("skips Worker requests when there are no valid props", async () => {
    const { QE, state, sandbox } = loadQuantEngine();
    sandbox.fetch = null;
    state.dataSettings = { ...state.dataSettings, propsWorkerUrl: "https://worker.test" };
    state.props = [{ id: "bad", player: "No Line", line: null }];
    let calls = 0;
    sandbox.fetch = async () => { calls += 1; throw new Error("must not call"); };
    const res = await QE.evaluateAllPropsAsync({ copulaTrials: 200 });
    assert.equal(calls, 0, "no network request is needed without valid props");
    assert.equal(res.source, "local");
  });
});
