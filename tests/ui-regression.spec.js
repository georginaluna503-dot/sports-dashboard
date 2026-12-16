const fs = require("node:fs");
const { test, expect } = require("@playwright/test");

test.describe("Dashboard End-to-End Regression", () => {
  test("loads without console errors, sorts chronologically, and exposes info buttons", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));

    await page.goto("/");
    await expect(page.locator("#marketsThead th")).toHaveCount(8);
    await expect(page.locator("#sortMarkets")).toHaveValue("TIME_ASC");

    // Switch to Props tab and verify chronological default
    await page.click('[data-tab="props"]');
    await expect(page.locator("#sortProps")).toHaveValue("TIME_ASC");

    // Switch to BetBetter tab and verify 7-column Games table (no Projected Score)
    await page.click('[data-tab="betbetter"]');
    await expect(page.locator("#bbGamesThead th")).toHaveCount(7);

    // Switch to Golf tab and verify Proj Score column is preserved
    await page.click('[data-sport="golf"]');
    await page.click("#btnSubbarGolfStats");
    await expect(page.locator("#tab-golf th", { hasText: "Proj Score" })).toBeVisible();

    // Lab archive health panel, bundled ESPN seed, and JSON export are wired.
    await page.click('[data-tab="lab"]');
    await expect(page.locator("#btnSyncEspnArchive")).toBeVisible();
    await expect(page.locator("#archiveHealthScore")).toBeVisible();
    await expect(page.locator("#archiveRecordsCount")).not.toHaveText("0");
    await expect(page.locator("#backtestLeagueBody")).toBeVisible();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click("#btnExportOddsArchive")
    ]);
    expect(download.suggestedFilename()).toMatch(/^odds-archive-\d{4}-\d{2}-\d{2}\.json$/);
    const exported = JSON.parse(fs.readFileSync(await download.path(), "utf8"));
    expect(exported.schema).toBe("sports-odds-archive-v1");
    expect(exported.records.length).toBeGreaterThan(100);
    expect(exported.records.every(r => r.source === "ESPN Core v2 Archive")).toBe(true);
    // Ledger portfolio risk view is wired.
    await page.click('[data-tab="ledger"]');
    await expect(page.locator("#riskViewStatus")).toBeVisible();
    await expect(page.locator("#riskBucketBody")).toBeVisible();

    expect(errors).toEqual([]);
  });

  test("ingests mocked ESPN & BetBetter payloads, opens game/prop info modals, and persists sort/filter", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));

    await page.route("**/site.api.espn.com/**", async route => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          events: [{
            id: "401999999",
            date: new Date(Date.now() + 7200_000).toISOString(),
            shortName: "LAL @ BOS",
            competitions: [{
              id: "401999999",
              date: new Date(Date.now() + 7200_000).toISOString(),
              status: { type: { state: "pre", completed: false, shortDetail: "7:00 PM EST" } },
              venue: { fullName: "TD Garden", indoor: true },
              competitors: [
                { homeAway: "home", team: { id: "2", abbreviation: "BOS", displayName: "Boston Celtics" }, records: [{ summary: "20-5" }] },
                { homeAway: "away", team: { id: "13", abbreviation: "LAL", displayName: "Los Angeles Lakers" }, records: [{ summary: "14-11" }] }
              ],
              odds: [{
                details: "BOS -5.5",
                overUnder: 226.5,
                homeTeamOdds: { moneyLine: -210, spreadOdds: -110 },
                awayTeamOdds: { moneyLine: 175, spreadOdds: -110 }
              }]
            }]
          }]
        })
      });
    });

    await page.goto("/");

    // Inject mocked game & prop into client state and trigger renderAll
    await page.evaluate(() => {
      const st = window.__QUANT_STATE__;
      if (!st) return;
      const now = Date.now();
      st.scores = [{
        id: "e2e_g1",
        sport: "basketball",
        league: "NBA",
        away: "LAL",
        awayFull: "Los Angeles Lakers",
        home: "BOS",
        homeFull: "Boston Celtics",
        startTimestamp: now + 3600_000,
        status: "Scheduled",
        completed: false,
        hasRealMl: true,
        homeMl: -195,
        awayMl: 165,
        homeSpread: -4.5,
        overUnder: 225.5,
        weather: { isIndoor: true }
      }];
      st.rawProps = [{
        id: "e2e_p1",
        gameId: "e2e_g1",
        sport: "basketball",
        league: "NBA",
        player: "Jayson Tatum",
        team: "BOS",
        matchup: "LAL @ BOS",
        market: "Points",
        line: 27.5,
        overOdds: -115,
        underOdds: -105,
        sportsbook: "ESPN BET"
      }];
      if (window.QuantEngine) {
        window.QuantEngine.evaluateAllProps();
      }
      if (typeof window.renderAll === "function") window.renderAll();
    });

    // Click game info button and verify modal opens & closes
    const gameInfoBtn = page.locator("#marketsTableBody .btn-game-info").first();
    await expect(gameInfoBtn).toBeVisible();
    await gameInfoBtn.click();
    await expect(page.locator("#oddsModal")).toBeVisible();
    await page.click("#btnCloseOddsModal");
    await expect(page.locator("#oddsModal")).toBeHidden();

    // Switch to Props tab, change sort, verify prop info modal
    await page.click('[data-tab="props"]');
    await page.selectOption("#sortProps", "EV_DESC");
    await expect(page.locator("#sortProps")).toHaveValue("EV_DESC");

    const propInfoBtn = page.locator("#propsTableBody .btn-prop-info").first();
    await expect(propInfoBtn).toBeVisible();
    await propInfoBtn.click();
    await expect(page.locator("#propModal")).toBeVisible();
    await page.click("#btnClosePropModal");
    await expect(page.locator("#propModal")).toBeHidden();

    // Verify sort persists after switching tabs and returning
    await page.click('[data-tab="markets"]');
    await page.click('[data-tab="props"]');
    await expect(page.locator("#sortProps")).toHaveValue("EV_DESC");

    expect(errors).toEqual([]);
  });
});
