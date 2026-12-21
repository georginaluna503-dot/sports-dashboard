const fs = require("node:fs");
const { test, expect } = require("@playwright/test");

async function mockExternalFeeds(page) {
  await page.route("**/*", route => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.hostname === "127.0.0.1" || reqUrl.hostname === "localhost") return route.continue();
    return route.fulfill({ status: 200, contentType: "application/json", body: "{}" });
  });
}

test.describe("Data Providers encrypted backup", () => {
  test("exports, verifies, and restores a passphrase-encrypted backup from Data Providers", async ({ page }) => {
    const errors = [];
    page.on("pageerror", err => errors.push(err.message));
    await mockExternalFeeds(page);
    await page.goto("/");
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
