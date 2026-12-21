const { test, expect } = require("@playwright/test");

test.describe("Sharp feed CLV worker in the live browser app", () => {
  test("scores an evaluated pick from a closing sharp-feed event in the worker and shows progress", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    const kickoff = Date.now() + 10 * 60_000;
    const now = Date.now();
    const sharpFeedBody = {
      generatedAt: now,
      events: [{
        eventKey: "pinnacle:e2e-1",
        provider: "Pinnacle",
        sport: "basketball",
        league: "NBA",
        away: "Los Angeles Lakers",
        home: "Boston Celtics",
        startMs: kickoff,
        capturedAt: now - 30000,
        source: "sportsdata-mcp Pinnacle Arcadia",
        latest: { capturedAt: now - 30000, homeMl: -180, awayMl: 160, spread: -4.5, total: 226.5 },
        opening: { capturedAt: now - 7200000, homeMl: -150, awayMl: 130, spread: -4, total: 225 },
        closing: { capturedAt: now - 60000, homeMl: -180, awayMl: 160, spread: -4.5, total: 226.5 }
      }]
    };
    const sharpRequests = [];

    // Spy on the real Web Worker to prove the sharp-clv task runs there.
    await page.addInitScript(() => {
      window.__sharpWorkerSpy = { created: [], posted: [], replies: [] };
      const NativeWorker = window.Worker;
      if (!NativeWorker) return;
      window.Worker = class extends NativeWorker {
        constructor(url, opts) {
          super(url, opts);
          window.__sharpWorkerSpy.created.push(String(url));
          this.addEventListener("message", ev => {
            const d = ev.data || {};
            window.__sharpWorkerSpy.replies.push({ id: d.id, ok: d.ok, n: d.result && d.result.n, error: d.error || null });
          });
        }
        postMessage(msg) {
          window.__sharpWorkerSpy.posted.push({
            task: msg && msg.task,
            rows: msg && msg.payload && Array.isArray(msg.payload.rows) ? msg.payload.rows : null
          });
          return super.postMessage(msg);
        }
      };
    });

    await page.route("**/*", route => {
      const reqUrl = new URL(route.request().url());
      if (reqUrl.hostname === "127.0.0.1" || reqUrl.hostname === "localhost") return route.continue();
      const json = body => route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) });
      if (reqUrl.hostname === "sharp.example.test") {
        sharpRequests.push(route.request().url());
        return json(sharpFeedBody);
      }
      if (reqUrl.hostname === "site.api.espn.com") {
        return json(reqUrl.pathname.endsWith("/scoreboard") ? { leagues: [], events: [] } : {});
      }
      if (reqUrl.hostname === "sports.core.api.espn.com") {
        return json({ items: [], count: 0, pageIndex: 1, pageSize: 100, pageCount: 0 });
      }
      return json({});
    });

    await page.goto("/");
    // Wait for the first page-load sync to finish before injecting test state.
    await page.waitForFunction(() => {
      const st = window.__QUANT_STATE__;
      return Boolean(st && Array.isArray(st.scores) && st.lastSyncSummary && st.isRefreshing === false);
    }, null, { timeout: 25000 });
    await page.click("#btnHeaderMenu");
    await page.click("#btnToggleViewMode");
    await expect(page.locator("body")).not.toHaveClass(/simple-view/);

    // Inject a raw ESPN scoreboard game with no mlRecSide or model probabilities.
    await page.evaluate(({ kickoff }) => {
      const st = window.__QUANT_STATE__;
      st.scores = [{
        id: "e2e-sharp-1", sport: "basketball", league: "NBA", espnLeague: "nba", espnSport: "basketball",
        away: "LAL", awayFull: "Los Angeles Lakers", home: "BOS", homeFull: "Boston Celtics",
        startTimestamp: kickoff, date: new Date(kickoff).toISOString(),
        status: "In Progress", statusState: "in", completed: false, isLive: true,
        source: "ESPN", hasRealMl: true, homeMl: -180, awayMl: 160, homeSpread: -4.5, overUnder: 226.5,
        allOdds: []
      }];
      st.dataSettings.sharpFeedUrl = "https://sharp.example.test";
      st.dataSettings.enableSharpFeed = true;
      st.dataSettings.enableSbr = false;
      st.dataSettings.enableEspnCore = false;
      window.renderAll();
    }, { kickoff });

    // The header actions menu closes after each button click, so open it again.
    await page.click("#btnHeaderMenu");
    await page.click("#btnRefreshOdds");
    await page.waitForFunction(() => {
      const sample = window.__QUANT_STATE__ && window.__QUANT_STATE__.sharpClvSample;
      return Boolean(sample && sample.n === 1);
    }, null, { timeout: 25000 });
    await page.waitForFunction(() => window.__QUANT_STATE__.isRefreshing === false, null, { timeout: 25000 });

    const state = await page.evaluate(() => {
      const st = window.__QUANT_STATE__;
      const evaluated = window.QuantEngine.evaluateAllMatchups(st.scores) || [];
      return {
        spy: window.__sharpWorkerSpy,
        sample: st.sharpClvSample,
        provider: st.providerSync.sharpFeed,
        evaluatedSide: evaluated[0] ? String(evaluated[0].mlRecSide || "").toLowerCase() : null,
        rawGameHasPickFields: Object.prototype.hasOwnProperty.call(st.scores[0], "mlRecSide") || Object.prototype.hasOwnProperty.call(st.scores[0], "mlHomeProb")
      };
    });

    expect(sharpRequests.length).toBeGreaterThan(0);
    expect(sharpRequests[0]).toContain("/v1/sharp-feed");
    expect(state.spy.created.some(u => u.includes("quant-worker.js"))).toBe(true);
    const post = state.spy.posted.find(p => p.task === "sharp-clv");
    expect(post, "sharp-clv worker task must be posted").toBeTruthy();
    expect(post.rows).toHaveLength(1);
    expect(post.rows[0].eventKey).toBe("pinnacle:e2e-1");
    expect(post.rows[0].closing.homeMl).toBe(-180);
    // The chosen side comes from the evaluated matchup, not from raw game fields.
    expect(["home", "away"]).toContain(state.evaluatedSide);
    expect(post.rows[0].side).toBe(state.evaluatedSide);
    expect(state.spy.replies.some(r => r.ok === true && r.n === 1)).toBe(true);

    expect(state.sample.n).toBe(1);
    expect(state.sample.targetGames).toBe(7500);
    expect(state.sample.gate).toBe("SAMPLE_INCOMPLETE");
    expect(Math.abs(state.sample.meanPct)).toBeGreaterThan(4.4);
    expect(Math.abs(state.sample.meanPct)).toBeLessThan(4.7);
    expect(state.provider.detail).toMatch(/1 matched · \d+ fresh · Pinnacle · sharp CLV 1\/7500/);

    // Data Providers tab shows the sharp CLV sample progress.
    await page.click('[data-tab="sources"]');
    const sourcesGrid = page.locator("#dataSourcesStatusGrid");
    await expect(sourcesGrid).toContainText("Cloudflare Sharp Feed");
    await expect(sourcesGrid).toContainText("sharp CLV 1/7500");
    await expect(sourcesGrid).toContainText(/1 matched · \d+ fresh · Pinnacle · sharp CLV 1\/7500/);

    // Calibration report box in the Modeling Lab tab shows the sharp CLV sample progress.
    await page.click('[data-tab="lab"]');
    await page.click("#btnReloadCalibrationReport");
    const reportBox = page.locator("#calibrationReportBox");
    await expect(reportBox).toContainText("SHARP CLV SAMPLE");
    await expect(reportBox).toContainText("n 1/7500 games");
    await expect(reportBox).toContainText("mean CLV");
    await expect(reportBox).toContainText("SAMPLE_INCOMPLETE");

    expect(errors).toEqual([]);
  });
});
