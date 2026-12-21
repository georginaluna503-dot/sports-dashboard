const fs = require("node:fs");
const { test, expect } = require("@playwright/test");

test.describe("Dashboard End-to-End Regression", () => {
  test("opens the Help dialog and closes it with Escape", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await page.route("**/*", route => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.hostname === "127.0.0.1" || reqUrl.hostname === "localhost") return route.continue();
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });
    await page.goto("/");
    await page.click("#btnHeaderMenu");
    await page.click("#btnOpenHelp");
    await expect(page.locator("#helpPanel")).toBeVisible();
    await expect(page.locator("#helpPanel")).toContainText("How to use this dashboard");
    await expect(page.locator("#helpPanel")).toContainText("Common words");
    await expect(page.locator("#helpPanel")).not.toContainText("Simple view");
    await page.keyboard.press("Escape");
    await expect(page.locator("#helpPanel")).toBeHidden();
    await expect(page.locator("#btnOpenHelp")).toHaveAttribute("aria-expanded", "false");
    expect(errors).toEqual([]);
  });

  test("loads without console errors, sorts chronologically, and exposes info buttons", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await page.route("**/*", route => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.hostname === "127.0.0.1" || reqUrl.hostname === "localhost") return route.continue();
      return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    });

    await page.goto("/");
    await expect(page.locator("body")).not.toHaveClass(/simple-view/);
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
    const emptyRoute = route => route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
    await page.route("**/sports.core.api.espn.com/**", route => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ items: [], count: 0, pageIndex: 1, pageSize: 100, pageCount: 0 }) }));
    await page.route("**/site.web.api.espn.com/**", emptyRoute);
    await page.route("**/betbetter.world/**", emptyRoute);

    await page.goto("/");
    await page.waitForFunction(() => {
      const st = window.__QUANT_STATE__;
      return Boolean(st && st.lastSyncSummary && st.isRefreshing === false);
    }, null, { timeout: 20000 });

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
      st.props = [{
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

  test("loads ESPN player props in the Props tab without propBets 404s for unlinked games", async ({ page }) => {
    const pageErrors = [];
    const consoleErrors = [];
    const propBetsRequests = [];
    const propBetsResponses = [];
    const eventOddsResponses = [];
    page.on("pageerror", err => pageErrors.push(err.message));
    page.on("console", msg => { if (msg.type() === "error") consoleErrors.push(msg.text()); });
    page.on("response", res => {
      if (res.url().includes("/propBets")) propBetsResponses.push({ url: res.url(), status: res.status() });
      const oddsMatch = res.url().match(/\/events\/(\d+)\/competitions\/\d+\/odds(?:\?|$)/);
      if (oddsMatch) eventOddsResponses.push({ eventId: oddsMatch[1], status: res.status() });
    });

    const kickoff = new Date(Date.now() + 2 * 3600_000).toISOString();
    const makeEvent = (id, away, home, awayAbbr, homeAbbr) => ({
      id,
      date: kickoff,
      shortName: `${awayAbbr} @ ${homeAbbr}`,
      competitions: [{
        id,
        date: kickoff,
        status: { type: { state: "pre", completed: false, shortDetail: "7:00 PM EST", description: "Scheduled", detail: "7:00 PM EST" } },
        venue: { fullName: "Test Arena", indoor: true },
        competitors: [
          { homeAway: "home", team: { id: "2", abbreviation: homeAbbr, displayName: home }, records: [{ summary: "20-5" }] },
          { homeAway: "away", team: { id: "13", abbreviation: awayAbbr, displayName: away }, records: [{ summary: "14-11" }] }
        ],
        odds: [{ details: `${homeAbbr} -4.5`, overUnder: 225.5, homeTeamOdds: { moneyLine: -180, spreadOdds: -110 }, awayTeamOdds: { moneyLine: 150, spreadOdds: -110 } }]
      }]
    });
    const linkedEventId = "401910133";
    const unlinkedEventId = "401910144";
    const scoreboard = {
      leagues: [],
      events: [
        makeEvent(linkedEventId, "Los Angeles Lakers", "Boston Celtics", "LAL", "BOS"),
        makeEvent(unlinkedEventId, "New York Knicks", "Philadelphia 76ers", "NYK", "PHI")
      ]
    };
    const oddsBody = (withLink) => ({
      count: 1,
      pageIndex: 1,
      pageSize: 100,
      pageCount: 1,
      items: [{
        provider: { id: "100", name: "DraftKings" },
        details: "BOS -4.5",
        overUnder: 225.5,
        spread: 4.5,
        homeTeamOdds: { moneyLine: -180, spreadOdds: -110, favorite: true },
        awayTeamOdds: { moneyLine: 150, spreadOdds: -110, favorite: false },
        overOdds: -110,
        underOdds: -110,
        ...(withLink ? { propBets: { $ref: `http://sports.core.api.espn.com/v2/sports/basketball/leagues/nba/events/${linkedEventId}/competitions/${linkedEventId}/odds/100/propBets?lang=en&region=us` } } : {})
      }]
    });
    const propBetsBody = {
      count: 2,
      pageIndex: 1,
      pageSize: 1000,
      pageCount: 1,
      items: [
        {
          id: "e2e-prop-1",
          athlete: { id: "1234", displayName: "Jayson Tatum", team: { displayName: "Boston Celtics" } },
          propType: "Total Points",
          currentTarget: { value: 27.5, displayValue: "27.5" },
          odds: { over: -115, under: -105 }
        },
        {
          id: "e2e-prop-2",
          athlete: { id: "1235", displayName: "Jaylen Brown", team: { displayName: "Boston Celtics" } },
          propType: "Total Rebounds",
          currentTarget: { value: 7.5, displayValue: "7.5" },
          odds: { over: -110, under: -110 }
        }
      ]
    };

    const json = (route, body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    await page.route("**/*", async route => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.hostname === "127.0.0.1" || reqUrl.hostname === "localhost") return route.continue();
      if (reqUrl.hostname === "site.api.espn.com") {
        if (reqUrl.pathname.endsWith("/scoreboard")) {
          return json(route, reqUrl.pathname.includes("/basketball/nba/") ? scoreboard : { leagues: [], events: [] });
        }
        return json(route, {});
      }
      if (reqUrl.hostname === "sports.core.api.espn.com") {
        if (reqUrl.pathname.endsWith("/propBets")) {
          propBetsRequests.push(route.request().url());
          const eventId = (reqUrl.pathname.match(/\/events\/(\d+)\//) || [])[1];
          if (eventId === linkedEventId) return json(route, propBetsBody);
          return json(route, { error: "not found" }, 404);
        }
        const oddsMatch = reqUrl.pathname.match(/\/events\/(\d+)\/competitions\/\d+\/odds$/);
        if (oddsMatch) return json(route, oddsBody(oddsMatch[1] === linkedEventId));
        return json(route, { items: [], count: 0, pageIndex: 1, pageSize: 100, pageCount: 0 });
      }
      return json(route, {});
    });

    await page.goto("/");
    await page.waitForFunction(() => {
      const st = window.__QUANT_STATE__;
      return Boolean(st && Array.isArray(st.props) && st.props.some(p => String(p.gameId) === "401910133"));
    }, null, { timeout: 20000 });
    await page.waitForFunction(() => Boolean(window.__QUANT_STATE__ && window.__QUANT_STATE__.isRefreshing === false), null, { timeout: 20000 });

    await page.click('[data-tab="props"]');
    await page.fill("#searchProps", "LAL @ BOS");
    await expect(page.locator("#propsCountBadge")).toHaveText("2 props");
    const rows = page.locator("#propsTableBody tr.prop-row");
    await expect(rows).toHaveCount(2);
    const tatumRow = rows.filter({ hasText: "Jayson Tatum" });
    const brownRow = rows.filter({ hasText: "Jaylen Brown" });
    await expect(tatumRow).toHaveCount(1);
    await expect(tatumRow).toContainText("LAL @ BOS");
    await expect(tatumRow).toContainText("DraftKings");
    await expect(tatumRow).toContainText("Total Points");
    await expect(brownRow).toHaveCount(1);
    await expect(brownRow).toContainText("Total Rebounds");

    const linkedOdds = eventOddsResponses.filter(r => r.eventId === linkedEventId);
    const unlinkedOdds = eventOddsResponses.filter(r => r.eventId === unlinkedEventId);
    expect(linkedOdds.length).toBeGreaterThan(0);
    expect(unlinkedOdds.length).toBeGreaterThan(0);
    expect([...linkedOdds, ...unlinkedOdds].every(r => r.status === 200)).toBe(true);
    const unlinkedBooks = await page.evaluate(() => {
      const game = (window.__QUANT_STATE__.scores || []).find(g => g.id === "401910144");
      return game && Array.isArray(game.allOdds) ? game.allOdds.map(b => ({ providerId: b.providerId, providerName: b.providerName })) : null;
    });
    expect(unlinkedBooks).not.toBeNull();
    expect(unlinkedBooks.some(b => b.providerId === "100" && b.providerName === "DraftKings")).toBe(true);

    expect(propBetsRequests.length).toBeGreaterThan(0);
    expect(propBetsRequests.every(url => url.includes(`/events/${linkedEventId}/`))).toBe(true);
    expect(propBetsResponses.length).toBeGreaterThan(0);
    expect(propBetsResponses.every(r => r.status === 200)).toBe(true);
    expect(propBetsResponses.some(r => r.url.includes(`/events/${unlinkedEventId}/`))).toBe(false);
    expect(pageErrors).toEqual([]);
    expect(consoleErrors).toEqual([]);
  });
});
