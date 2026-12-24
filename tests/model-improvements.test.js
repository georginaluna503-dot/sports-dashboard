"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const ROOT = path.join(__dirname, "..");

const BM = require(path.join(ROOT, "betting-math.js"));
const QE = require(path.join(ROOT, "quant-engine.js"));
const BH = require(path.join(ROOT, "backtest-harness.js"));
const BR = require(path.join(ROOT, "backtest-report.js"));
const EHO = require(path.join(ROOT, "espn-historical-odds.js"));
const OA = require(path.join(ROOT, "odds-archive.js"));
const OAU = require(path.join(ROOT, "odds-archive-utils.js"));

function binaryGames(n = 10) {
  const teams = ["BOS", "LAL", "MIA", "DEN", "GSW", "PHX", "MIL", "NYK"];
  return Array.from({ length: n }, (_, i) => {
    const homeWon = i % 2 === 0;
    const home = teams[i % teams.length], away = teams[(i + 3) % teams.length];
    const ts = 1700000000000 + i * 86400000;
    return {
      id: `mi-${i}`, sport: "basketball", league: "NBA",
      home, away, homeTeam: home, awayTeam: away,
      homeScore: homeWon ? 112 : 96, awayScore: homeWon ? 96 : 112,
      openHomeOdds: -110, openAwayOdds: -110,
      closeHomeOdds: -120, closeAwayOdds: 100,
      dateMs: ts, startTimestamp: ts, status: "Final", completed: true, source: "ESPN"
    };
  });
}

test("adaptive model weight shrinks for thin history and keeps the base weight without a store", () => {
  assert.equal(BM.adaptiveModelWeight(0.15, { storeHasData: false }), 0.15);
  const cold = BM.adaptiveModelWeight(0.15, { storeHasData: true, homeGames: 0, awayGames: 0, homeRd: 350, awayRd: 350 });
  const deep = BM.adaptiveModelWeight(0.15, { storeHasData: true, homeGames: 40, awayGames: 40, homeRd: 70, awayRd: 80 });
  assert.ok(cold > 0 && cold < deep && deep <= 0.15, `expected 0 < ${cold} < ${deep} <= 0.15`);
});

test("quant engine lowers the model weight for teams with little history", () => {
  const state = { scores: [], props: [], standings: [], settings: { bbWeight: 0.15, kellyMult: 0.25, minEdge: 2 }, dataSettings: {} };
  QE.configure({ getState: () => state });
  QE.resetEngine();
  assert.equal(QE.modelWeightForMatchup(0.15, { sport: "basketball", homeTeam: "BOS", awayTeam: "LAL" }), 0.15, "an empty store keeps the base weight");
  const games = binaryGames(6);
  QE.prepareEngine({ scores: games, props: [], recalibrate: false, reset: true });
  const thin = QE.modelWeightForMatchup(0.15, { sport: "basketball", homeTeam: "BOS", awayTeam: "LAL" });
  assert.ok(thin > 0 && thin < 0.15, `expected a reduced weight for thin history, got ${thin}`);
});

test("backtest applies warm-up exclusion, consensus market probabilities and de-vig method options", () => {
  const games = binaryGames(10);
  const full = BH.runMatchupBacktest(games, { evThreshold: -5, minGamesGate: 1, minBetsGate: 1 });
  assert.equal(full.count, 10);
  assert.equal(full.warmupGames, 0);
  assert.ok(full.evaluatedGames.every(g => g.modelWeight > 0 && g.modelWeight <= 0.15));

  const warm = BH.runMatchupBacktest(games, { evThreshold: -5, minGamesGate: 1, minBetsGate: 1, warmupDays: 4 });
  assert.equal(warm.warmupGames, 4);
  assert.equal(warm.count, 6);
  assert.equal(warm.scoredGames, 6);
  assert.equal(warm.evaluatedGames.length, 6);
  assert.ok(warm.evaluatedGames[0].startTimestamp >= games[0].startTimestamp + 4 * 86400000);

  const withConsensus = games.map((g, i) => i === games.length - 1 ? { ...g, closeMarketProb: 0.71 } : g);
  const cons = BH.runMatchupBacktest(withConsensus, { evThreshold: -5, minGamesGate: 1, minBetsGate: 1 });
  assert.ok(Math.abs(cons.evaluatedGames[cons.evaluatedGames.length - 1].marketHomeProb - 0.71) < 1e-9, "consensus close probability must be used when present");

  for (const devigMethod of ["shin", "power"]) {
    const res = BH.runMatchupBacktest(games, { evThreshold: -5, minGamesGate: 1, minBetsGate: 1, devigMethod });
    assert.equal(res.devigMethod, devigMethod);
    assert.ok(Number.isFinite(res.brier) && res.count === 10);
  }
});

test("soccer RPS benchmarks against closing three-way odds and scores a market-anchored blend", () => {
  const teams = ["Arsenal", "Chelsea", "Liverpool", "Everton", "Tottenham", "Newcastle"];
  const baseTs = 1700000000000;
  const games = Array.from({ length: 16 }, (_, i) => {
    const home = teams[i % teams.length], away = teams[(i + 2) % teams.length];
    return {
      id: `soc-${i}`, sport: "soccer", league: "EPL", home, away, homeTeam: home, awayTeam: away,
      homeScore: i % 3, awayScore: (i + 1) % 2,
      dateMs: baseTs + i * 7 * 86400000, startTimestamp: baseTs + i * 7 * 86400000,
      closeHomeOdds: 130, closeAwayOdds: 220, closeDrawOdds: 230
    };
  });
  const withMarket = BR.runSoccerThreeWayBacktest(games, {});
  assert.ok(withMarket.games > 0);
  assert.equal(withMarket.marketBenchmarkGames, withMarket.games, "every scored game has closing three-way prices");
  assert.ok(Number.isFinite(withMarket.marketMeanRps));
  assert.ok(Number.isFinite(withMarket.blendedMeanRps));
  assert.ok(Number.isFinite(withMarket.marketSkillVsMarket));
  assert.ok(Number.isFinite(withMarket.blendedSkillVsBaseline));
  assert.equal(withMarket.marketBlendWeight, 0.15);

  const noMarketGames = games.map(({ closeDrawOdds, ...rest }) => rest);
  const noMarket = BR.runSoccerThreeWayBacktest(noMarketGames, {});
  assert.equal(noMarket.marketBenchmarkGames, 0);
  assert.equal(noMarket.marketMeanRps, null);
  assert.equal(noMarket.meanRps, withMarket.meanRps, "the pure Dixon-Coles score must not change when market prices are absent or present");
});

test("report seed mapping keeps non-live multi-book consensus, dispersion and spread consistency", () => {
  const reportScript = require(path.join(ROOT, "scripts", "generate-calibration-report.js"));
  const record = {
    archiveId: "mi-1", eventId: "ev-1", sport: "basketball", league: "NBA",
    matchup: "Away Team @ Home Team", startTimestamp: 1796167800000,
    homeScore: 110, awayScore: 100,
    open: { homeMl: -120, awayMl: 100, spread: -3.5, total: 220.5 },
    close: { homeMl: -130, awayMl: 110, spread: -4, total: 221.5 },
    books: [
      { book: "DraftKings", homeMl: -130, awayMl: 110, openHomeMl: -120, openAwayMl: 100 },
      { book: "ESPN BET", homeMl: -140, awayMl: 118, openHomeMl: -125, openAwayMl: 105 },
      { book: "DraftKings - Live Odds", homeMl: -100000, awayMl: 4000, openHomeMl: -50000, openAwayMl: 3000 }
    ]
  };
  const [mapped] = reportScript.seededGames({ records: [record] });
  assert.equal(mapped.bookCount, 2, "live duplicate books must not count as a second market price");
  assert.ok(mapped.openMarketProb > 0 && mapped.openMarketProb < 1);
  assert.ok(mapped.closeMarketProb > 0 && mapped.closeMarketProb < 1);
  assert.ok(mapped.bookDispersionBps > 0, "two real books with different prices must show dispersion");
  assert.ok(Number.isFinite(mapped.spreadImpliedProb));
  assert.ok(Number.isFinite(mapped.mlSpreadGapPp));

  const singleBook = { ...record, books: [record.books[0]] };
  const [single] = reportScript.seededGames({ records: [singleBook] });
  assert.equal(single.openMarketProb, null, "a single priced book falls back to the configured de-vig method");
  assert.equal(single.bookCount, 1);
});

test("prepareEngine seeds Elo and Glicko from prior-season ratings before replaying games", () => {
  const state = { scores: [], props: [], standings: [], settings: { bbWeight: 0.15, kellyMult: 0.25, minEdge: 2 }, dataSettings: {} };
  QE.configure({ getState: () => state });
  const priorRatings = [
    { sport: "basketball", league: "NBA", team: "BOS", teamFull: "Boston Celtics", season: 2026, games: 82, winPct: 0.75 },
    { sport: "basketball", league: "NBA", team: "LAL", teamFull: "Los Angeles Lakers", season: 2026, games: 82, winPct: 0.25 },
    // A cup duplicate with fewer games must not overwrite the domestic row.
    { sport: "basketball", league: "CUP", team: "BOS", teamFull: "Boston Celtics", season: 2026, games: 4, winPct: 0.1 }
  ];
  QE.prepareEngine({ scores: [], props: [], recalibrate: false, reset: true, priorRatings });
  const eloEntries = Array.from(QE.ratingStore.elo.entries());
  const glickoEntries = Array.from(QE.ratingStore.glicko2.entries());
  const bosElo = eloEntries.find(([k]) => /boston/i.test(k));
  const lalElo = eloEntries.find(([k]) => /lakers/i.test(k));
  const bosG = glickoEntries.find(([k]) => /boston/i.test(k));
  assert.ok(bosElo && lalElo && bosG, "prior-season teams must be present in rating stores");
  assert.ok(bosElo[1] > 1500 && lalElo[1] < 1500, "winning prior season must rate above a losing one");
  assert.ok(bosElo[1] - lalElo[1] > 100, "strong and weak prior teams must be separated");
  assert.ok(bosG[1].rd < 220, "prior-season games must reduce starting Glicko uncertainty");

  // Replaying a game must start from the seeded rating, not a fresh 1500.
  const games = binaryGames(1);
  QE.prepareEngine({ scores: games, props: [], recalibrate: false, reset: true, priorRatings });
  const bosAfter = Array.from(QE.ratingStore.elo.entries()).find(([k]) => /boston/i.test(k));
  assert.ok(bosAfter && bosAfter[1] !== 1500, "seeded rating must survive the game replay");
});

test("backtest de-vig A/B scores the same model-only probability under standard, shin and power on a holdout", () => {
  const games = binaryGames(10).map((g, i) => ({
    ...g,
    openHomeOdds: i % 2 ? 105 : -115,
    openAwayOdds: i % 2 ? -125 : -105,
    closeHomeOdds: i % 2 ? 110 : -120,
    closeAwayOdds: i % 2 ? -130 : 100
  }));
  const res = BH.runMatchupBacktest(games, { evThreshold: -5, minGamesGate: 1, minBetsGate: 1, devigAB: true, lgbRetrainEvery: 1 });
  assert.ok(res.devigAB, "devigAB section must be present");
  assert.equal(res.devigAB.trainGames, 7);
  assert.equal(res.devigAB.holdoutGames, 3);
  assert.equal(res.devigAB.method, "walk-forward-model-informed-chronological-70-30-holdout");
  assert.ok(Number.isFinite(res.devigAB.powerK));
  for (const method of ["standard", "shin", "power"]) {
    const m = res.devigAB.methods[method];
    assert.ok(m, `missing method ${method}`);
    assert.equal(m.n, 3);
    assert.equal(m.closeGames, 3);
    assert.ok(Number.isFinite(m.modelInformedBrier));
    assert.ok(Number.isFinite(m.modelInformedLogLoss));
    assert.ok(Number.isFinite(m.marketCloseBrier));
  }
  assert.ok(Number.isFinite(res.devigAB.modelOnlyBrier));
});

test("ESPN draw odds are extracted, preserved in archive books and seeded as soccer 3-way prices", async () => {
  assert.equal(EHO.extractEspnMlOdds({ drawOdds: { moneyLine: 250 } }, "draw"), 250);
  assert.equal(EHO.extractEspnMlOdds({ close: { draw: { american: "+255" } } }, "draw"), 255);
  assert.equal(EHO.extractEspnMlOdds({ close: { draw: { decimal: 3.5 } } }, "draw"), 250);

  const book = OAU.normalizeBook({
    providerName: "DraftKings", homeMl: -110, awayMl: 100, drawMl: 250,
    openHomeMl: -120, openAwayMl: 110, openDrawMl: 260,
    closeHomeMl: -110, closeAwayMl: 100, closeDrawMl: 250
  });
  assert.equal(book.drawMl, 250);
  assert.equal(book.openDrawMl, 260);
  assert.equal(book.closeDrawMl, 250);
  const clean = OAU.sanitizeImportedRecord({
    archiveId: "mi-draw", capturedAtMs: 1700000000000, sport: "soccer", league: "EPL",
    primary: { homeMl: -110, awayMl: 100, drawMl: 250 },
    open: { homeMl: -120, awayMl: 110, drawMl: 260 },
    close: { homeMl: -110, awayMl: 100, drawMl: 250 },
    books: [{ book: "DraftKings", homeMl: -110, awayMl: 100, drawMl: 250, openDrawMl: 260, closeDrawMl: 250 }]
  });
  assert.equal(clean.primary.drawMl, 250);
  assert.equal(clean.open.drawMl, 260);
  assert.equal(clean.close.drawMl, 250);
  assert.equal(clean.books[0].closeDrawMl, 250);

  const reportScript = require(path.join(ROOT, "scripts", "generate-calibration-report.js"));
  const [mapped] = reportScript.seededGames({ records: [{
    archiveId: "mi-soc", eventId: "ev-soc", sport: "soccer", league: "EPL",
    matchup: "Away FC @ Home FC", startTimestamp: 1796167800000, homeScore: 1, awayScore: 1,
    open: { homeMl: 130, awayMl: 220, drawMl: 240 },
    close: { homeMl: 125, awayMl: 230, drawMl: 235 },
    books: [{ book: "DraftKings", homeMl: 125, awayMl: 230, drawMl: 235, openDrawMl: 240, closeDrawMl: 235 }]
  }] });
  assert.equal(mapped.openDrawOdds, 240);
  assert.equal(mapped.closeDrawOdds, 235);
});

test("seed builder fetches prior-season standings without using the current season", async () => {
  const script = require(path.join(ROOT, "scripts", "fetch-espn-archive-seed.js"));
  const json = (seasonYear, team, wins, losses) => ({
    season: { year: seasonYear },
    children: [{ standings: { entries: [{ team: { displayName: team, abbreviation: team.slice(0, 3) }, stats: [
      { name: "wins", value: wins }, { name: "losses", value: losses }, { name: "gamesPlayed", value: wins + losses },
      { name: "winPercent", value: wins / (wins + losses) }, { name: "avgPointsFor", value: 110 }, { name: "avgPointsAgainst", value: 102 }
    ] }] } }]
  });
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(url);
    const prior = /season=2026/.test(url);
    return { ok: true, status: 200, json: async () => prior ? json(2026, "Prior Team", 60, 22) : json(2027, "Current Team", 10, 5) };
  };
  const out = await script.fetchPriorStandings([{ sport: "basketball", league: "NBA" }], fakeFetch);
  assert.equal(out.errors.length, 0);
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].season, 2026);
  assert.equal(out.rows[0].teamFull, "Prior Team");
  assert.ok(out.rows[0].winPct > 0.7);
  assert.ok(calls.some(u => /standings\?season=2026/.test(u)), "must request the previous completed season");
  const payload = require(path.join(ROOT, "scripts", "fetch-espn-archive-seed.js")).buildSeedPayload(
    require(path.join(ROOT, "espn-archive-seed.js")).records.slice(0, 2),
    {},
    { days: 120, priorStandings: out.rows }
  );
  assert.equal(payload.preseasonRatings.length, 1);
  assert.equal(payload.preseasonRatings[0].season, 2026);
});
