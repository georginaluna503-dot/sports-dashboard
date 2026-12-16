const { test, expect } = require("@playwright/test");
const axeSource = require("fs").readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

async function open(page) {
  await page.route(/espn\.com|betbetter\.world/, (route) => route.abort());
  await page.goto("/index.html");
  await page.waitForSelector("[data-tab='markets']");
  await page.waitForTimeout(1500);
}

const profiles = [
  ["desktop", { viewport: { width: 1440, height: 900 } }],
  ["mobile", { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }]
];

for (const [name, opts] of profiles) {
  test.describe(name, () => {
    test.use(opts);

    test("no serious or critical accessibility violations (offline state)", async ({ page }) => {
      await open(page);
      await page.evaluate(axeSource);
      const found = await page.evaluate(() => axe.run(document, {
        runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"] }
      }).then((r) => r.violations.filter((v) => ["serious", "critical"].includes(v.impact)).map((v) => v.id + " x" + v.nodes.length)));
      expect(found).toEqual([]);
    });

    test("tab bar exposes tab semantics", async ({ page }) => {
      await open(page);
      await expect(page.locator("nav[role='tablist'] [role='tab']").first()).toBeVisible();
      await expect(page.locator("[role='tab'][aria-selected='true']")).toHaveCount(1);
    });
  });
}

test.describe("touch targets", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("visible controls are at least 44px tall on touch screens", async ({ page }) => {
    await open(page);
    const small = await page.evaluate(() => Array.from(document.querySelectorAll("button,select,[role='tab']"))
      .filter((e) => e.offsetParent !== null && e.getBoundingClientRect().height > 0)
      .filter((e) => e.getBoundingClientRect().height < 43.5).map((e) => e.id || e.textContent.trim().slice(0, 20)));
    expect(small).toEqual([]);
  });
});
