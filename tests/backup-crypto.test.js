"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const BC = require("../backup-crypto.js");
const { loadAppUi, dispatch, waitFor, waitReady, settle } = require("./app-ui-harness.js");

const ROOT = path.join(__dirname, "..");

describe("BackupCrypto integrity and encrypted backups", () => {
  it("hashes canonical JSON with SHA-256 and verifies legacy and tampered backups", () => {
    const payload = { z: 1, a: { y: "🌍", x: [3, 1, 2] } };
    const canonical = BC.canonicalJson(payload);
    assert.equal(canonical, '{"a":{"x":[3,1,2],"y":"🌍"},"z":1}');
    const expected = crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
    assert.equal(BC.payloadHashHex(payload), expected);

    const signed = BC.attachIntegrity(payload);
    assert.equal(signed.integrity.algorithm, "SHA-256");
    assert.equal(signed.integrity.schema, "sports-dashboard-backup-v2");
    assert.equal(signed.integrity.payloadHash, expected);
    assert.equal(signed.z, 1);
    const verified = BC.verifyPlainBackup(signed);
    assert.equal(verified.ok, true);
    assert.equal(verified.legacy, false);

    const tampered = { ...signed, z: 2 };
    const bad = BC.verifyPlainBackup(tampered);
    assert.equal(bad.ok, false);
    assert.match(bad.error, /integrity check failed/i);

    const legacy = BC.verifyPlainBackup({ schemaVersion: "1.4.0-quant", betLedger: [] });
    assert.equal(legacy.ok, true);
    assert.equal(legacy.legacy, true);

    const badMeta = BC.verifyPlainBackup({ integrity: { algorithm: "MD5", payloadHash: "abc" } });
    assert.equal(badMeta.ok, false);
    assert.match(badMeta.error, /integrity metadata/i);

    assert.equal(BC.verifyPlainBackup(null).ok, false);
    const envError = BC.verifyPlainBackup({ format: BC.FORMAT });
    assert.equal(envError.ok, false);
    assert.equal(envError.encrypted, true);
  });

  it("handles unicode SHA-256 values through the async helper", async () => {
    for (const text of ["", "abc", "hello 🌍", "a".repeat(1000)]) {
      const got = await BC.sha256Hex(text);
      const want = crypto.createHash("sha256").update(text, "utf8").digest("hex");
      assert.equal(got, want);
    }
  });

  it("falls back to node:crypto webcrypto when global crypto is absent", async () => {
    const code = fs.readFileSync(path.join(ROOT, "backup-crypto.js"), "utf8");
    const mod = { exports: {} };
    const sandbox = {
      module: mod, exports: mod.exports, require, Buffer, TextEncoder, TextDecoder,
      Uint8Array, Uint32Array, Promise, console, Math, Date, Number, String, Array, Object, JSON, RegExp, Error
    };
    sandbox.globalThis = sandbox;
    vm.createContext(sandbox);
    vm.runInContext(code, sandbox, { filename: "backup-crypto.js" });
    const backup = { schemaVersion: "1.4.0-quant", betLedger: [{ id: "fallback-bet" }] };
    const env = await mod.exports.encryptBackup(backup, "fallback-pass");
    const decrypted = await mod.exports.decryptBackup(env, "fallback-pass");
    assert.equal(decrypted.betLedger[0].id, "fallback-bet");
  });

  it("encrypts and decrypts stored secrets with a passphrase", async () => {
    const env1 = await BC.encryptSecret("sbr-token-value", "Sportsbook_Review");
    const env2 = await BC.encryptSecret("sbr-token-value", "Sportsbook_Review");
    assert.equal(env1.format, "sports-dashboard-secret-v1");
    assert.equal(env1.kdf, "PBKDF2-SHA256");
    assert.equal(env1.cipher, "AES-GCM-256");
    assert.equal(env1.version, 1);
    assert.ok(env1.iterations >= 150000);
    assert.notEqual(env1.salt, env2.salt);
    assert.notEqual(env1.iv, env2.iv);
    assert.equal(JSON.stringify(env1).includes("sbr-token-value"), false);
    assert.equal(await BC.decryptSecret(env1, "Sportsbook_Review"), "sbr-token-value");
    await assert.rejects(() => BC.decryptSecret(env1, "Wrong_Passphrase"), /Could not decrypt stored secret/);
    await assert.rejects(() => BC.decryptSecret({ ...env1, ciphertext: "AAAA" }, "Sportsbook_Review"), /ciphertext|invalid|encoding/i);
    await assert.rejects(() => BC.encryptSecret("", "Sportsbook_Review"), /empty/);
    await assert.rejects(() => BC.encryptSecret("value", "short"), /at least 8/);
  });

  it("encrypts and decrypts a backup with PBKDF2-SHA256 and AES-GCM-256", async () => {
    const backup = {
      schemaVersion: "1.4.0-quant",
      betLedger: [{ id: "bet-1", stakeUnits: 1 }],
      dataSettings: { autoRefreshSec: 60 },
      pregameSnapshots: { g1: { openHomeMl: -110 } }
    };
    const env1 = await BC.encryptBackup(backup, "correct horse battery");
    const env2 = await BC.encryptBackup(backup, "correct horse battery");
    assert.equal(env1.format, "sports-dashboard-encrypted-backup-v1");
    assert.equal(env1.version, 1);
    assert.equal(env1.kdf, "PBKDF2-SHA256");
    assert.equal(env1.cipher, "AES-GCM-256");
    assert.ok(env1.iterations >= 150000);
    assert.ok(env1.salt && env1.iv && env1.ciphertext);
    assert.notEqual(env1.salt, env2.salt, "fresh random salt per export");
    assert.notEqual(env1.iv, env2.iv, "fresh random IV per export");
    assert.notEqual(env1.ciphertext, env2.ciphertext);
    assert.equal(env1.integrity.algorithm, "SHA-256");
    assert.match(env1.integrity.payloadHash, /^[0-9a-f]{64}$/);

    const decrypted = await BC.decryptBackup(env1, "correct horse battery");
    assert.deepEqual(decrypted.betLedger, backup.betLedger);
    assert.deepEqual(decrypted.dataSettings, backup.dataSettings);
    assert.deepEqual(decrypted.pregameSnapshots, backup.pregameSnapshots);
    assert.equal(BC.verifyPlainBackup(decrypted).ok, true);
    assert.equal(BC.isEncryptedBackup(env1), true);
    assert.equal(BC.isEncryptedBackup(backup), false);
  });

  it("rejects short, missing, and wrong passphrases and tampered envelopes", async () => {
    const backup = { schemaVersion: "1.4.0-quant", betLedger: [{ id: "a" }] };
    await assert.rejects(() => BC.encryptBackup(backup, ""), /passphrase is required/i);
    await assert.rejects(() => BC.encryptBackup(backup, "short"), /at least 8 characters/i);
    await assert.rejects(() => BC.encryptBackup(backup, 12345678), /passphrase/i);

    const env = await BC.encryptBackup(backup, "correct horse battery");
    await assert.rejects(() => BC.decryptBackup(env, ""), /passphrase is required/i);
    await assert.rejects(() => BC.decryptBackup(env, "wrong password"), /could not decrypt|wrong passphrase/i);
    await assert.rejects(() => BC.decryptBackup(env, "short"), /at least 8 characters/i);

    const wrongHash = JSON.parse(JSON.stringify(env));
    wrongHash.integrity.payloadHash = "0".repeat(64);
    await assert.rejects(() => BC.decryptBackup(wrongHash, "correct horse battery"), /integrity check failed|payload hash/i);

    const badFormat = { ...env, format: "other-format" };
    await assert.rejects(() => BC.decryptBackup(badFormat, "correct horse battery"), /unsupported encrypted backup format/i);

    const badIterations = { ...env, iterations: 1000 };
    await assert.rejects(() => BC.decryptBackup(badIterations, "correct horse battery"), /iteration count/i);

    const badMeta = { ...env, integrity: { algorithm: "SHA-256" } };
    await assert.rejects(() => BC.decryptBackup(badMeta, "correct horse battery"), /integrity metadata/i);

    // Flip a byte inside the decoded ciphertext so the GCM tag fails or base64 fails.
    const badCipher = JSON.parse(JSON.stringify(env));
    const raw = Buffer.from(badCipher.ciphertext, "base64");
    raw[raw.length - 1] ^= 0x01;
    badCipher.ciphertext = raw.toString("base64");
    await assert.rejects(() => BC.decryptBackup(badCipher, "correct horse battery"), /could not decrypt|invalid/i);

    const badBase64 = { ...env, ciphertext: "!!!" };
    await assert.rejects(() => BC.decryptBackup(badBase64, "correct horse battery"), /invalid encrypted backup encoding/i);
  });

  it("keeps plain export integrity checks while preserving legacy import compatibility", async () => {
    const harness = loadAppUi();
    await waitReady(harness);
    const sandbox = harness.sandbox;
    sandbox.BackupCrypto = BC;
    vm.runInContext(fs.readFileSync(path.join(ROOT, "app-ui-backup.js"), "utf8"), sandbox, { filename: "app-ui-backup.js" });
    const state = sandbox.__QUANT_STATE__;
    state.settings = { bbWeight: 0.25, kellyMult: 0.25, minEdge: 2 };
    state.dataSettings = { autoRefreshSec: 60 };
    state.pregameSnapshots = { g1: { openHomeMl: -110 } };
    state.betLedger = [{ id: "enc-bet", stakeUnits: 1.5 }];
    state.scores = [];
    state.props = [];
    state.betBetterProps = [];

    // Plain export attaches an integrity block that can be verified.
    dispatch(harness.getEl("btnExportDashboardBackup"), "click");
    const plainBlob = harness.urlBlobs[harness.urlBlobs.length - 1];
    const plainJson = JSON.parse(plainBlob.textContent);
    assert.equal(plainJson.betLedger.length, 1);
    assert.equal(BC.verifyPlainBackup(plainJson).ok, true);

    // Encrypted export downloads an envelope that decrypts with the passphrase.
    harness.getEl("backupPassphrase").value = "my-secret-pass";
    const env = await sandbox.AppUiBackup.exportEncryptedBackup();
    assert.ok(env && env.format === BC.FORMAT);
    assert.match(harness.getEl("dsSettingsFeedback").textContent, /^Exported encrypted dashboard backup/);
    const encBlob = harness.urlBlobs[harness.urlBlobs.length - 1];
    const downloaded = JSON.parse(encBlob.textContent);
    assert.equal(downloaded.format, BC.FORMAT);
    const decrypted = await BC.decryptBackup(downloaded, "my-secret-pass");
    assert.equal(decrypted.betLedger[0].id, "enc-bet");
    assert.ok(decrypted.oddsArchive && Array.isArray(decrypted.oddsArchive.records), "encrypted backup must include local odds archive");

    // Encrypted import restores data and clears the passphrase input.
    state.betLedger = [];
    state.settings.kellyMult = 0.25;
    harness.getEl("backupPassphrase").value = "my-secret-pass";
    const backupInput = harness.getEl("backupFileInput");
    backupInput.files = [{ name: "backup.enc.json", text: async () => JSON.stringify(downloaded) }];
    dispatch(backupInput, "change", { target: backupInput });
    await waitFor(() => /^Imported backup from backup\.enc\.json/.test(harness.getEl("dsSettingsFeedback").textContent), 1500);
    assert.equal(state.betLedger[0].id, "enc-bet");
    assert.equal(harness.getEl("backupPassphrase").value, "");

    // Missing passphrase gives a clear import error.
    state.betLedger = [];
    harness.getEl("backupPassphrase").value = "";
    backupInput.files = [{ name: "locked.enc.json", text: async () => JSON.stringify(downloaded) }];
    dispatch(backupInput, "change", { target: backupInput });
    await waitFor(() => /passphrase before importing an encrypted backup/i.test(harness.getEl("dsSettingsFeedback").textContent), 500);
    assert.match(harness.getEl("dsSettingsFeedback").textContent, /Backup import error: Enter the backup passphrase/);
    assert.equal(state.betLedger.length, 0);

    // Tampered plain backup is rejected before state changes.
    const tampered = JSON.parse(JSON.stringify(plainJson));
    tampered.betLedger = [{ id: "tampered" }];
    state.settings.kellyMult = 0.25;
    backupInput.files = [{ name: "tampered.json", text: async () => JSON.stringify(tampered) }];
    dispatch(backupInput, "change", { target: backupInput });
    await waitFor(() => /integrity check failed/i.test(harness.getEl("dsSettingsFeedback").textContent), 500);
    assert.equal(state.betLedger.length, 0);
    assert.equal(state.settings.kellyMult, 0.25);

    // Legacy backup without integrity still imports.
    backupInput.files = [{ name: "legacy.json", text: async () => JSON.stringify({ settings: { kellyMult: 0.15 } }) }];
    dispatch(backupInput, "change", { target: backupInput });
    await waitFor(() => /^Imported backup from legacy\.json/.test(harness.getEl("dsSettingsFeedback").textContent), 500);
    assert.equal(state.settings.kellyMult, 0.15);

    // Persistent storage status is updated when unsupported in the sandbox.
    assert.match(harness.getEl("backupStorageStatus").textContent, /Persistent storage: unavailable/);
    await settle(5);
  });
});
