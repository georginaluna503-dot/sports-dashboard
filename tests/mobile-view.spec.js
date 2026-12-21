const { test, expect } = require("@playwright/test");

async function mockExternalFeeds(page) {
  await page.route("**/*", route => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.hostname === "127.0.0.1" || reqUrl.hostname === "localhost") return route.continue();
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
}

async function injectMarket(page) {
  await page.waitForFunction(() => {
    const st = window.__QUANT_STATE__;
    return Boolean(st && st.lastSyncSummary && st.isRefreshing === false);
  }, null, { timeout: 20000 }).catch(() => {});
  await page.evaluate(() => {
    const st = window.__QUANT_STATE__;
    const now = Date.now();
    st.activeTab = "markets";
    st.sportCat = "all";
    st.leagueFilter = "ALL";
    st.settings.minEdge = -100;
    st.scores = [{
      id: "mobile-ok", sport: "basketball", league: "NBA", home: "BOS", homeFull: "Boston Celtics",
      away: "LAL", awayFull: "Los Angeles Lakers", startTimestamp: now + 3600000,
      status: "Scheduled", statusState: "pre", completed: false, hasRealMl: true,
      homeMl: -150, awayMl: 130, homeSpread: -4.5, overUnder: 225.5, weather: { isIndoor: true },
      allOdds: [{
        providerName: "ESPN BET", homeMl: -150, awayMl: 130, spread: -4.5,
        homeSpreadOdds: -110, overUnder: 225.5, sourceQuoteAt: now - 60000
      }]
    }];
    if (window.QuantEngine && typeof window.QuantEngine.evaluateAllProps === "function") window.QuantEngine.evaluateAllProps();
    window.renderAll();
  });
  const row = page.locator("#marketsTableBody .market-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(/Lakers|Celtics|LAL|BOS/);
  return row;
}

async function mobileLayoutMetrics(page) {
  return page.evaluate(() => {
    const nav = document.getElementById("mobileBottomNav");
    const navRect = nav.getBoundingClientRect();
    return {
      navWidth: navRect.width,
      navLeft: navRect.left,
      navRight: navRect.right,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth
    };
  });
}

test.describe("Phone layout", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("shows bottom quick navigation, full header tabs and dense markets without page overflow", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await mockExternalFeeds(page);
    await page.goto("/");

    await expect(page.locator("#btnToggleViewMode")).toHaveCount(0);
    await expect(page.locator("#simplePicksPanel")).toHaveCount(0);
    await expect(page.locator("body")).not.toHaveClass(/simple-view/);
    await expect(page.locator("#mobileTabDock")).toHaveCount(0);
    await expect(page.locator("#mobileBottomNav")).toBeVisible();
    await expect(page.locator('header nav[aria-label="Dashboard sections"]')).toBeVisible();

    const row = await injectMarket(page);
    await expect(row).toBeVisible();
    const metrics = await mobileLayoutMetrics(page);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.navWidth).toBeLessThanOrEqual(392);
    expect(errors).toEqual([]);
  });

  test("stays readable at 320x568 with no horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await mockExternalFeeds(page);
    await page.goto("/");
    await expect(page.locator("#mobileBottomNav")).toBeVisible();
    await expect(page.locator('header nav[aria-label="Dashboard sections"]')).toBeVisible();
    const row = await injectMarket(page);
    await expect(row).toBeVisible();
    const metrics = await mobileLayoutMetrics(page);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.navWidth).toBeLessThanOrEqual(322);
  });
});

test.describe("Forced Mobile View on desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("constrains bottom navigation and status to the 430px app shell", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await mockExternalFeeds(page);
    await page.goto("/");
    await page.click("#btnHeaderMenu");
    await page.click("#btnToggleMobileView");
    await expect(page.locator("body")).toHaveClass(/mobile-view/);
    const nav = page.locator("#mobileBottomNav");
    await expect(nav).toBeVisible();
    const layout = await page.evaluate(() => {
      const navEl = document.getElementById("mobileBottomNav");
      const statusEl = document.getElementById("statusBanner");
      const btns = Array.from(navEl.querySelectorAll("[data-mobile-tab]"));
      const navRect = navEl.getBoundingClientRect();
      const statusRect = statusEl.getBoundingClientRect();
      return {
        navWidth: navRect.width,
        navLeft: navRect.left,
        navRight: navRect.right,
        maxButtonWidth: Math.max(...btns.map(b => b.getBoundingClientRect().width)),
        statusWidth: statusRect.width,
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth
      };
    });
    expect(layout.navWidth).toBeLessThanOrEqual(432);
    expect(layout.navLeft).toBeGreaterThanOrEqual((1440 - 432) / 2);
    expect(layout.navRight).toBeLessThanOrEqual(1440 - (1440 - 432) / 2);
    expect(layout.maxButtonWidth).toBeLessThanOrEqual(110);
    expect(layout.statusWidth).toBeLessThanOrEqual(432);
    expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth + 1);
    expect(errors).toEqual([]);
  });
});
