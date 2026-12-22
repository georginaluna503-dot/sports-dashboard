"use strict";

// Test-only fixture builder for old sports-dashboard-secret-v1 envelopes.
// The application no longer creates or decrypts this format.
async function encryptLegacySecretV1(plaintext, passphrase = "Sportsbook_Review") {
  const { webcrypto } = require("node:crypto");
  const enc = new TextEncoder();
  const salt = webcrypto.getRandomValues(new Uint8Array(16));
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const baseKey = await webcrypto.subtle.importKey("raw", enc.encode(passphrase), { name: "PBKDF2" }, false, ["deriveKey"]);
  const key = await webcrypto.subtle.deriveKey(
    { name: "PBKDF2", salt, iterations: 210000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );
  const ciphertext = await webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, key, enc.encode(String(plaintext)));
  return {
    format: "sports-dashboard-secret-v1",
    version: 1,
    kdf: "PBKDF2-SHA256",
    cipher: "AES-GCM-256",
    iterations: 210000,
    salt: Buffer.from(salt).toString("base64"),
    iv: Buffer.from(iv).toString("base64"),
    ciphertext: Buffer.from(new Uint8Array(ciphertext)).toString("base64")
  };
}

module.exports = { encryptLegacySecretV1 };
