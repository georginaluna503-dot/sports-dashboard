const { test, expect } = require("@playwright/test");

async function mockExternalFeeds(page) {
  await page.route("**/*", route => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.hostname === "127.0.0.1" || reqUrl.hostname === "localhost") return route.continue();
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
}

async function injectPick(page) {
  await page.evaluate(() => {
    const st = window.__QUANT_STATE__;
    st.activeTab = "markets";
    st._lastEvaluatedMarkets = [{
      id: "mobile-ok", sport: "basketball", league: "NBA", home: "BOS", homeFull: "Boston Celtics",
      away: "LAL", awayFull: "Los Angeles Lakers", gameDateTime: "Dec 18 · 7:00 PM",
      mlRecSide: "HOME", mlHomeProb: 0.62, mlAwayProb: 0.38, mlRecTeam: "Boston Celtics", mlRecProb: 0.62, mlRecOdds: -150,
      mlEdgePct: 4.2, mlKelly: 2.0, mlSignal: "PLAY", sizingEligible: true,
      effHomeMl: -150, effAwayMl: 130, homeMlBook: "ESPN BET", bookName: "ESPN BET",
      quoteAgeMin: 1, sourceQuoteAt: Date.now() - 60000
    }];
    window.AppUiSimple.render();
  });
  const card = page.locator('#simplePicksPanel [data-simple-card="market"]');
  await expect(card).toHaveCount(1);
  return card;
}

async function visibleCardHeightAboveNav(page) {
  return page.evaluate(() => {
    const card = document.querySelector('#simplePicksPanel [data-simple-card="market"]');
    const nav = document.getElementById("mobileBottomNav");
    const cardRect = card.getBoundingClientRect();
    const navRect = nav.getBoundingClientRect();
    return {
      cardTop: cardRect.top,
      visibleAboveNav: Math.min(cardRect.bottom, navRect.top) - cardRect.top,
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

  test("shows one mobile navigation surface and keeps the first pick playable above the fold", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await mockExternalFeeds(page);
    await page.goto("/");

    await expect(page.locator("body")).toHaveClass(/simple-view/);
    await expect(page.locator("#mobileTabDock")).toHaveCount(0);
    await expect(page.locator("#mobileBottomNav")).toBeVisible();
    await expect(page.locator('header nav[aria-label="Dashboard sections"]')).toBeHidden();
    await expect(page.locator("#statusBanner")).toBeHidden();
    await expect(page.locator("#simplePicksPanel")).toBeVisible();

    const card = await injectPick(page);
    await expect(card).toContainText("Unit size");
    await expect(card).toContainText("2.00u");
    const metrics = await visibleCardHeightAboveNav(page);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.navWidth).toBeLessThanOrEqual(392);
    expect(metrics.visibleAboveNav).toBeGreaterThanOrEqual(140);
    expect(errors).toEqual([]);
  });

  test("stays readable at 320x568 with no horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await mockExternalFeeds(page);
    await page.goto("/");
    await expect(page.locator("#mobileBottomNav")).toBeVisible();
    const card = await injectPick(page);
    await expect(card).toBeVisible();
    const metrics = await visibleCardHeightAboveNav(page);
    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth + 1);
    expect(metrics.navWidth).toBeLessThanOrEqual(322);
    expect(metrics.visibleAboveNav).toBeGreaterThanOrEqual(100);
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
