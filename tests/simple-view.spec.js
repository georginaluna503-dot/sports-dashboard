const fs = require("node:fs");
const path = require("node:path");
const { test, expect } = require("@playwright/test");
const calibration = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "reports", "calibration-report.json"), "utf8"));

async function mockExternalFeeds(page) {
  await page.route("**/*", route => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.hostname === "127.0.0.1" || reqUrl.hostname === "localhost") return route.continue();
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
}

test.describe("Retail Simple view, help, status and encrypted backup", () => {
  test("defaults to Simple view, renders plain pick cards, status, help, and switches to Pro", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await mockExternalFeeds(page);
    await page.goto("/");

    await expect(page.locator("body")).toHaveClass(/simple-view/);
    await expect(page.locator("#btnToggleViewMode")).toHaveText("Switch to Pro");
    await expect(page.locator("#simplePicksPanel")).toBeVisible();
    await expect(page.locator("#simplePicksPanel")).toContainText("Simple picks");
    // Dense advanced UI is hidden in Simple view.
    await expect(page.locator("#navTab-betbetter")).toBeHidden();
    await expect(page.locator("#navTab-lab")).toBeHidden();
    await expect(page.locator("#searchMarkets")).toBeHidden();
    await expect(page.locator("#retailStatusLine")).not.toBeEmpty();
    await expect(page.locator('#simplePicksPanel [data-simple-evidence="NO PROVEN EDGE"]')).toBeVisible();
    const paired = calibration.evidence.pairedGames;
    const minGames = calibration.evidence.minGames;
    const remaining = Math.max(0, minGames - paired);
    await expect(page.locator("#simplePicksPanel [data-simple-gate-count]")).toContainText(`${paired}/${minGames} paired games`);
    await expect(page.locator("#simplePicksPanel [data-simple-gate-count]")).toContainText(remaining > 0 ? `${remaining} more needed` : "sample floor met");
    await expect(page.locator('#simplePicksPanel [role="progressbar"]')).toHaveAttribute("aria-valuenow", String(paired));
    await expect(page.locator('#simplePicksPanel [data-simple-league-gates]')).toContainText("League sample gates");
    const nhl = calibration.leagueReliability.leagues.find(l => l.league === "NHL");
    await expect(page.locator('#simplePicksPanel [data-simple-league="NHL"]')).toContainText(`${nhl.n}/${calibration.leagueReliability.minGames} ${nhl.reliable ? "OK" : "THIN"}`);

    // Inject evaluated market rows. Best spread edge/Kelly must not leak onto a moneyline card.
    await page.evaluate(() => {
      const st = window.__QUANT_STATE__;
      const now = Date.now();
      st.activeTab = "markets";
      st._lastEvaluatedMarkets = [
        {
          id: "simp-ok", sport: "basketball", league: "NBA", home: "BOS", homeFull: "Boston Celtics",
          away: "LAL", awayFull: "Los Angeles Lakers", gameDateTime: "Dec 18 · 7:00 PM",
          mlRecSide: "HOME", mlHomeProb: 0.62, mlAwayProb: 0.38, mlRecTeam: "Boston Celtics", mlRecProb: 0.62, mlRecOdds: -150,
          mlEdgePct: 4.2, mlKelly: 0.02, mlSignal: "PLAY", sizingEligible: true,
          effHomeMl: -150, effAwayMl: 130, bestEdgePct: 8.8, bestKelly: 3.2,
          homeMlBook: "ESPN BET", bookName: "ESPN BET", quoteAgeMin: 1, sourceQuoteAt: now - 60000
        },
        {
          id: "simp-weak", sport: "basketball", league: "NBA", home: "DEN", homeFull: "Denver Nuggets",
          away: "PHX", awayFull: "Phoenix Suns", gameDateTime: "Dec 18 · 9:00 PM",
          mlRecSide: "HOME", mlHomeProb: 0.55, mlAwayProb: 0.45, mlRecTeam: "Denver Nuggets", mlRecProb: 0.55, mlRecOdds: -120,
          mlEdgePct: 6.1, mlKelly: 0.01, mlSignal: "PLAY", sizingEligible: true,
          effHomeMl: -120, effAwayMl: 100, bestEdgePct: 6.1, bestKelly: 0.01,
          weakEv: true, evQualityLabel: "WEAK LINE", bookName: "ESPN BET", quoteAgeMin: 1, sourceQuoteAt: now - 60000
        },
        {
          id: "simp-spread-best", sport: "basketball", league: "NBA", home: "CHI", homeFull: "Chicago Bulls",
          away: "MIA", awayFull: "Miami Heat", gameDateTime: "Dec 18 · 8:00 PM",
          mlRecSide: "HOME", mlHomeProb: 0.52, mlAwayProb: 0.48, mlRecTeam: "Chicago Bulls", mlRecProb: 0.52, mlRecOdds: -110,
          mlEdgePct: 2.5, mlKelly: 0, mlSignal: "PASS", sizingEligible: true,
          effHomeMl: -110, effAwayMl: -110, bestEdgePct: 8.8, bestKelly: 3.2,
          homeMlBook: "DraftKings", bookName: "DraftKings", quoteAgeMin: 1, sourceQuoteAt: now - 60000
        },
        {
          id: "simp-noquote", sport: "basketball", league: "NBA", home: "SEA", homeFull: "Seattle Storm",
          away: "LV", awayFull: "Las Vegas Aces", gameDateTime: "Dec 18 · 10:00 PM",
          mlRecSide: "HOME", mlHomeProb: 0.61, mlAwayProb: 0.39, mlRecTeam: "Seattle Storm", mlRecProb: 0.61, mlRecOdds: -140,
          mlEdgePct: 4.0, mlKelly: 2, mlSignal: "PLAY", sizingEligible: true,
          effHomeMl: -140, effAwayMl: 120, bestEdgePct: 4.0, bestKelly: 2,
          homeMlBook: "ESPN BET", bookName: "ESPN BET", quoteAgeMin: null, sourceQuoteAt: null
        }
      ];
      window.AppUiSimple.render();
    });
    const cards = page.locator('#simplePicksPanel [data-simple-card="market"]');
    await expect(cards).toHaveCount(4);
    const okCard = cards.filter({ hasText: "LAL @ BOS" });
    await expect(okCard).toContainText("Boston Celtics");
    await expect(okCard).toContainText("-150");
    await expect(okCard).toContainText("ESPN BET");
    await expect(okCard).toContainText("Quote age");
    await expect(okCard).toContainText("+4.2%");
    await expect(okCard).not.toContainText("+8.8%");
    await expect(okCard).toContainText("OK");
    await expect(okCard).toContainText("Unit size");
    await expect(okCard).toContainText("0.02u");
    await expect(okCard.locator("[data-simple-log-market]")).toBeEnabled();

    const weakCard = cards.filter({ hasText: "PHX @ DEN" });
    await expect(weakCard).toContainText("WEAK LINE");
    await expect(weakCard.locator("[data-simple-log-market]")).toBeDisabled();
    const passCard = cards.filter({ hasText: "MIA @ CHI" });
    await expect(passCard).toContainText("NO EDGE");
    await expect(passCard).toContainText("+2.5%");
    await expect(passCard.locator("[data-simple-log-market]")).toBeDisabled();
    const noQuoteCard = cards.filter({ hasText: "LV @ SEA" });
    await expect(noQuoteCard).toContainText("NO QUOTE AGE");
    await expect(noQuoteCard).toContainText("n/a");
    await expect(noQuoteCard.locator("[data-simple-log-market]")).toBeDisabled();

    // Props tab shows simple prop cards and + Log writes directly to the ledger
    // even when the hidden dense table has no matching row.
    await page.evaluate(() => {
      const st = window.__QUANT_STATE__;
      const prop = {
        id: "simp-prop", sport: "basketball", league: "NBA", player: "Jayson Tatum", team: "BOS",
        gameId: "g-simp-prop", matchup: "LAL @ BOS", market: "Points", line: 27.5, lineDisplay: "27.5", sideLean: "OVER",
        overOdds: -115, underOdds: -105, sportsbook: "DraftKings", chosenProb: 0.58, missingModelData: false,
        evPct: 3.1, propKelly: 0.02, quoteAgeMin: 1, sourceQuoteAt: Date.now() - 60000
      };
      st.activeTab = "props";
      st.betLedger = [];
      st.props = [prop];
      st._lastFilteredProps = [prop];
      window.AppUiSimple.render();
    });
    await expect(page.locator("#simplePicksPanel")).toContainText("Simple player prop picks");
    const propCard = page.locator('#simplePicksPanel [data-simple-card="prop"]');
    await expect(propCard).toHaveCount(1);
    await expect(propCard).toContainText("Jayson Tatum");
    await expect(propCard).toContainText("DraftKings");
    await expect(propCard).toContainText("-115");
    await expect(propCard).toContainText("Unit size");
    await expect(propCard).toContainText("0.02u");
    await expect(propCard.locator("[data-simple-log-prop]")).toBeEnabled();
    await propCard.locator("[data-simple-log-prop]").click();
    await expect.poll(() => page.evaluate(() => {
      const rows = window.__QUANT_STATE__.betLedger || [];
      return rows.length ? { type: rows[0].type, selection: rows[0].selection } : null;
    })).toEqual({ type: "PROP", selection: "Jayson Tatum OVER 27.5 Points" });

    // A stale prop quote is blocked. The ledger CLV summary and sparkline render for 2+ values.
    await page.evaluate(() => {
      const st = window.__QUANT_STATE__;
      const stale = {
        id: "simp-prop-stale", sport: "basketball", league: "NBA", player: "Anthony Edwards", team: "MIN",
        gameId: "g-simp-stale", matchup: "MIN @ DEN", market: "Points", line: 25.5, lineDisplay: "25.5", sideLean: "OVER",
        overOdds: -110, underOdds: -110, sportsbook: "DraftKings", chosenProb: 0.58, missingModelData: false,
        evPct: 3.1, propKelly: 1.5, quoteAgeMin: 8
      };
      st.props = [stale];
      st._lastFilteredProps = [stale];
      st.betLedger = [{ status: "WIN", clvPct: 2.5 }, { status: "LOSS", clvPct: -0.5 }, { status: "OPEN", clvPct: 99 }];
      window.AppUiSimple.render();
    });
    const staleProp = page.locator('#simplePicksPanel [data-simple-card="prop"]');
    await expect(staleProp).toContainText("STALE QUOTE");
    await expect(staleProp.locator("[data-simple-log-prop]")).toBeDisabled();
    await expect(page.locator('#simplePicksPanel [data-simple-paper="true"]')).toContainText("+1.00% avg CLV · n=2");
    await expect(page.locator('#simplePicksPanel [data-simple-paper="true"] svg')).toBeVisible();

    // Golf stays out of Simple view until the user switches to Pro.
    await page.click('[data-sport="golf"]');
    await expect(page.locator("body")).toHaveClass(/simple-view/);
    await expect(page.locator("#tab-golf")).toBeHidden();
    await expect(page.locator("#simplePicksPanel")).toBeVisible();
    await expect(page.locator("#retailStatusLine")).toContainText("Golf view is in Pro view");
    await page.click('[data-sport="all"]');

    // Help dialog opens, explains terms, and closes with Escape.
    await page.click("#btnHeaderMenu");
    await page.click("#btnOpenHelp");
    await expect(page.locator("#helpPanel")).toBeVisible();
    await expect(page.locator("#helpPanel")).toContainText("How to use this dashboard");
    await expect(page.locator("#helpPanel")).toContainText("Common words");
    await expect(page.locator("#helpPanel")).toContainText("Switch Simple / Pro view");
    await page.keyboard.press("Escape");
    await expect(page.locator("#helpPanel")).toBeHidden();
    await expect(page.locator("#btnOpenHelp")).toHaveAttribute("aria-expanded", "false");

    // Switch to Pro, check persistence, and confirm advanced tabs are visible.
    await page.click("#btnHeaderMenu");
    await page.click("#btnToggleViewMode");
    await expect(page.locator("body")).not.toHaveClass(/simple-view/);
    await expect(page.locator("#btnToggleViewMode")).toHaveText("Switch to Simple");
    await expect(page.locator("#navTab-betbetter")).toBeVisible();
    await expect(page.locator("#navTab-lab")).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem("sa_view_mode"))).toBe("pro");
    await page.reload();
    await expect(page.locator("body")).not.toHaveClass(/simple-view/);
    await expect(page.locator("#btnToggleViewMode")).toHaveText("Switch to Simple");

    expect(errors).toEqual([]);
  });

  test("exports, verifies, and restores a passphrase-encrypted backup from Data Providers", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await mockExternalFeeds(page);
    await page.goto("/");
    await page.click("#btnHeaderMenu");
    await page.click("#btnToggleViewMode");
    await page.click('[data-tab="sources"]');
    await expect(page.locator("#backupPassphrase")).toBeVisible();
    await expect(page.locator("#btnExportEncryptedBackup")).toBeVisible();
    await expect(page.locator("#backupStorageStatus")).toContainText("Persistent storage:");
    await page.click("#btnRequestPersistentStorage");
    await expect(page.locator("#backupStorageStatus")).toContainText(/Persistent storage: (granted|not granted|unavailable)/);

    await page.evaluate(() => {
      const st = window.__QUANT_STATE__;
      st.betLedger = [{
        id: "e2e-enc-bet", type: "MARKET", status: "OPEN", stakeUnits: 1.5, sport: "basketball",
        league: "NBA", selection: "BOS ML", odds: -110, modelProb: 0.55, sportsbook: "ESPN BET"
      }];
      st.dataSettings.autoRefreshSec = 45;
      st.dataSettings.sbrProxyToken = "worker-secret-must-not-export";
    });

    // A short passphrase is rejected with a clear message and no download.
    await page.fill("#backupPassphrase", "short");
    await page.click("#btnExportEncryptedBackup");
    await expect(page.locator("#dsSettingsFeedback")).toContainText(/at least 8 characters/i);

    await page.fill("#backupPassphrase", "e2e-secret-pass");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click("#btnExportEncryptedBackup")
    ]);
    expect(download.suggestedFilename()).toMatch(/^sports-analytics-backup-\d{4}-\d{2}-\d{2}\.enc\.json$/);
    const raw = fs.readFileSync(await download.path(), "utf8");
    const envelope = JSON.parse(raw);
    expect(envelope.format).toBe("sports-dashboard-encrypted-backup-v1");
    expect(envelope.kdf).toBe("PBKDF2-SHA256");
    expect(envelope.cipher).toBe("AES-GCM-256");
    expect(envelope.integrity.algorithm).toBe("SHA-256");
    expect(raw).not.toContain("e2e-enc-bet");
    expect(raw).not.toContain("autoRefreshSec");
    expect(raw).not.toContain("worker-secret-must-not-export");

    const decrypted = await page.evaluate(async ({ env, pass }) => {
      const out = await window.BackupCrypto.decryptBackup(env, pass);
      return {
        ledgerId: out.betLedger && out.betLedger[0] && out.betLedger[0].id,
        autoRefreshSec: out.dataSettings && out.dataSettings.autoRefreshSec,
        hasToken: Boolean(out.dataSettings && out.dataSettings.sbrProxyToken),
        archive: Boolean(out.oddsArchive && Array.isArray(out.oddsArchive.records))
      };
    }, { env: envelope, pass: "e2e-secret-pass" });
    expect(decrypted).toEqual({ ledgerId: "e2e-enc-bet", autoRefreshSec: 45, hasToken: false, archive: true });

    // Clear state, then restore from the encrypted envelope through the import input.
    await page.evaluate(() => { window.__QUANT_STATE__.betLedger = []; });
    await page.fill("#backupPassphrase", "e2e-secret-pass");
    await page.setInputFiles("#backupFileInput", {
      name: "backup.enc.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(envelope))
    });
    await expect(page.locator("#dsSettingsFeedback")).toContainText("Imported backup from backup.enc.json");
    await expect.poll(() => page.evaluate(() => {
      const st = window.__QUANT_STATE__;
      return {
        ledgerId: st.betLedger && st.betLedger[0] && st.betLedger[0].id,
        autoRefreshSec: st.dataSettings && st.dataSettings.autoRefreshSec
      };
    })).toEqual({ ledgerId: "e2e-enc-bet", autoRefreshSec: 45 });
    await expect(page.locator("#backupPassphrase")).toHaveValue("");
    expect(errors).toEqual([]);
  });
});
