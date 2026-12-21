/* ═══════════════════════════════════════════════════════════════════════
 * backup-crypto.js — Backup Integrity & Encrypted Local Backup (UMD)
 *
 * Developer Notes:
 * - Canonical JSON + SHA-256 integrity protects plain JSON backups from
 *   silent edits. Legacy backups without an `integrity` block still import.
 * - Encrypted backups use Web Crypto PBKDF2-SHA256 (>=150,000 iterations)
 *   and AES-GCM-256 with a fresh random salt and IV per export.
 * - No private key or passphrase leaves the browser. Passphrases are never
 *   stored or logged.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    let statsUtils = null;
    try { statsUtils = require("./stats-utils.js"); } catch (_) { statsUtils = null; }
    module.exports = factory(statsUtils);
  } else {
    root.BackupCrypto = factory(root.StatsUtils || null);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(_SU) {
  "use strict";

  const FORMAT = "sports-dashboard-encrypted-backup-v1";
  const SECRET_FORMAT = "sports-dashboard-secret-v1";
  const VERSION = 1;
  const KDF = "PBKDF2-SHA256";
  const CIPHER = "AES-GCM-256";
  const INTEGRITY_ALGORITHM = "SHA-256";
  const INTEGRITY_SCHEMA = "sports-dashboard-backup-v2";
  const MIN_PASSPHRASE_LENGTH = 8;
  const MIN_ITERATIONS = 150000;
  const MAX_ITERATIONS = 5000000;
  const DEFAULT_ITERATIONS = 210000;
  const SALT_BYTES = 16;
  const IV_BYTES = 12;

  const SHA256_K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ]);

  function isPlainObject(v) {
    return Boolean(v) && typeof v === "object" && !Array.isArray(v);
  }

  function canonicalize(value) {
    if (value === null) return null;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (typeof value !== "object") return typeof value === "undefined" ? null : value;
    if (Array.isArray(value)) return value.map(canonicalize);
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = canonicalize(value[key]);
    }
    return out;
  }

  function canonicalJson(value) {
    return JSON.stringify(canonicalize(value));
  }

  function utf8Bytes(text) {
    if (typeof TextEncoder === "function") return new TextEncoder().encode(String(text));
    if (typeof Buffer !== "undefined") return Uint8Array.from(Buffer.from(String(text), "utf8"));
    throw new Error("TextEncoder is unavailable in this environment.");
  }

  function utf8Text(bytes) {
    if (typeof TextDecoder === "function") return new TextDecoder().decode(bytes);
    if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("utf8");
    throw new Error("TextDecoder is unavailable in this environment.");
  }

  const rotr = _SU && typeof _SU.rotr32 === "function" ? _SU.rotr32 : (x, n) => (x >>> n) | (x << (32 - n));

  function sha256BytesHex(bytes) {
    const input = bytes instanceof Uint8Array ? bytes : utf8Bytes(bytes);
    const len = input.length;
    const paddedLen = ((len + 9 + 63) >> 6) << 6;
    const data = new Uint8Array(paddedLen);
    data.set(input);
    data[len] = 0x80;
    const bitLen = len * 8;
    const hi = Math.floor(bitLen / 0x100000000);
    const lo = bitLen >>> 0;
    data[paddedLen - 8] = (hi >>> 24) & 0xff;
    data[paddedLen - 7] = (hi >>> 16) & 0xff;
    data[paddedLen - 6] = (hi >>> 8) & 0xff;
    data[paddedLen - 5] = hi & 0xff;
    data[paddedLen - 4] = (lo >>> 24) & 0xff;
    data[paddedLen - 3] = (lo >>> 16) & 0xff;
    data[paddedLen - 2] = (lo >>> 8) & 0xff;
    data[paddedLen - 1] = lo & 0xff;
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) {
        const j = off + i * 4;
        w[i] = ((data[j] << 24) | (data[j + 1] << 16) | (data[j + 2] << 8) | data[j + 3]) >>> 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
        const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (S0 + maj) >>> 0;
        h = g; g = f; f = e; e = (d + temp1) >>> 0;
        d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
      }
      h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map(x => x.toString(16).padStart(8, "0")).join("");
  }

  function getCrypto() {
    let c = (typeof globalThis !== "undefined" && globalThis.crypto)
      || (typeof window !== "undefined" && window.crypto)
      || null;
    if ((!c || !c.subtle) && typeof require === "function") {
      try {
        const nodeCrypto = require("node:crypto");
        if (nodeCrypto && nodeCrypto.webcrypto) c = nodeCrypto.webcrypto;
      } catch (_) {}
    }
    if (!c || !c.subtle) throw new Error("Web Crypto API is unavailable in this browser.");
    return c;
  }

  function randomBytes(length) {
    const c = getCrypto();
    if (typeof c.getRandomValues !== "function") throw new Error("Secure random generation is unavailable in this browser.");
    const bytes = new Uint8Array(length);
    c.getRandomValues(bytes);
    return bytes;
  }

  function bytesToBase64(bytes) {
    let binary = "";
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    if (typeof btoa === "function") return btoa(binary);
    if (typeof Buffer !== "undefined") return Buffer.from(bytes).toString("base64");
    throw new Error("Base64 encoding is unavailable in this environment.");
  }

  function base64ToBytes(text) {
    const raw = String(text || "").trim();
    if (!raw || !/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 !== 0) {
      throw new Error("Invalid encrypted backup encoding.");
    }
    try {
      if (typeof atob === "function") {
        const bin = atob(raw);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      }
      if (typeof Buffer !== "undefined") return Uint8Array.from(Buffer.from(raw, "base64"));
    } catch (_) {
      throw new Error("Invalid encrypted backup encoding.");
    }
    throw new Error("Base64 decoding is unavailable in this environment.");
  }

  function stripIntegrity(backup) {
    const copy = { ...backup };
    delete copy.integrity;
    return copy;
  }

  function payloadHashHex(payload) {
    return sha256BytesHex(canonicalJson(payload));
  }

  function sha256Hex(text) {
    return Promise.resolve(sha256BytesHex(String(text)));
  }

  async function subtleSha256Hex(text) {
    const subtle = getCrypto().subtle;
    const digest = await subtle.digest("SHA-256", utf8Bytes(String(text)));
    return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
  }

  function integrityBlockFor(payloadHash) {
    return { algorithm: INTEGRITY_ALGORITHM, schema: INTEGRITY_SCHEMA, payloadHash };
  }

  function attachIntegrity(backup) {
    if (!isPlainObject(backup)) throw new Error("Backup must be a JSON object.");
    const payload = stripIntegrity(backup);
    return { ...payload, integrity: integrityBlockFor(payloadHashHex(payload)) };
  }

  function verifyPlainBackup(backup) {
    if (!isPlainObject(backup)) {
      return { ok: false, legacy: false, error: "Expected backup JSON object." };
    }
    if (backup.format === FORMAT) {
      return { ok: false, legacy: false, encrypted: true, error: "Encrypted backup must be decrypted before verification." };
    }
    if (backup.integrity === undefined) {
      return { ok: true, legacy: true, encrypted: false, payloadHash: null, expectedHash: null, error: null };
    }
    const integrity = backup.integrity;
    if (!isPlainObject(integrity) || integrity.algorithm !== INTEGRITY_ALGORITHM || typeof integrity.payloadHash !== "string" || !/^[0-9a-f]{64}$/i.test(integrity.payloadHash)) {
      return { ok: false, legacy: false, encrypted: false, error: "Backup integrity metadata is missing or invalid." };
    }
    const actualHash = payloadHashHex(stripIntegrity(backup));
    const expectedHash = integrity.payloadHash.toLowerCase();
    if (actualHash !== expectedHash) {
      return {
        ok: false, legacy: false, encrypted: false, payloadHash: actualHash, expectedHash,
        error: "Backup integrity check failed: payload hash does not match."
      };
    }
    return { ok: true, legacy: false, encrypted: false, payloadHash: actualHash, expectedHash, error: null };
  }

  function requirePassphrase(passphrase, forDecrypt = false) {
    if (typeof passphrase !== "string" || passphrase.length === 0) {
      throw new Error(forDecrypt ? "Passphrase is required to decrypt this backup." : "Passphrase is required to encrypt this backup.");
    }
    if (passphrase.length < MIN_PASSPHRASE_LENGTH) {
      throw new Error(`Passphrase must be at least ${MIN_PASSPHRASE_LENGTH} characters.`);
    }
  }

  async function deriveAesKey(passphrase, saltBytes, iterations) {
    const subtle = getCrypto().subtle;
    const baseKey = await subtle.importKey("raw", utf8Bytes(passphrase), { name: "PBKDF2" }, false, ["deriveKey"]);
    return subtle.deriveKey(
      { name: "PBKDF2", salt: saltBytes, iterations, hash: "SHA-256" },
      baseKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  function validIntegrityEnvelope(envelope) {
    const integrity = envelope && envelope.integrity;
    return isPlainObject(integrity)
      && integrity.algorithm === INTEGRITY_ALGORITHM
      && typeof integrity.payloadHash === "string"
      && /^[0-9a-f]{64}$/i.test(integrity.payloadHash);
  }

  async function encryptBackup(backup, passphrase) {
    requirePassphrase(passphrase, false);
    if (!isPlainObject(backup)) throw new Error("Backup must be a JSON object.");
    const payload = stripIntegrity(backup);
    const payloadHash = await subtleSha256Hex(canonicalJson(payload));
    const signedPayload = { ...payload, integrity: integrityBlockFor(payloadHash) };
    const salt = randomBytes(SALT_BYTES);
    const iv = randomBytes(IV_BYTES);
    const key = await deriveAesKey(passphrase, salt, DEFAULT_ITERATIONS);
    const subtle = getCrypto().subtle;
    const ciphertext = await subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      utf8Bytes(JSON.stringify(signedPayload))
    );
    return {
      format: FORMAT,
      version: VERSION,
      kdf: KDF,
      cipher: CIPHER,
      iterations: DEFAULT_ITERATIONS,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
      integrity: integrityBlockFor(payloadHash)
    };
  }

  function validateEnvelope(envelope) {
    if (!isPlainObject(envelope)) throw new Error("Encrypted backup must be a JSON object.");
    if (envelope.format !== FORMAT) throw new Error("Unsupported encrypted backup format.");
    if (Number(envelope.version) !== VERSION) throw new Error("Unsupported encrypted backup version.");
    if (envelope.kdf !== KDF) throw new Error("Unsupported encrypted backup key derivation method.");
    const iterations = Number(envelope.iterations);
    if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
      throw new Error(`Unsupported encrypted backup iteration count (must be between ${MIN_ITERATIONS} and ${MAX_ITERATIONS}).`);
    }
    if (typeof envelope.salt !== "string" || typeof envelope.iv !== "string" || typeof envelope.ciphertext !== "string") {
      throw new Error("Encrypted backup is missing required fields.");
    }
    if (!validIntegrityEnvelope(envelope)) {
      throw new Error("Encrypted backup integrity metadata is missing or invalid.");
    }
    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ciphertext = base64ToBytes(envelope.ciphertext);
    if (salt.length < SALT_BYTES) throw new Error("Encrypted backup salt is too short.");
    if (iv.length !== IV_BYTES) throw new Error("Encrypted backup IV has an invalid length.");
    if (ciphertext.length < 17) throw new Error("Encrypted backup ciphertext is invalid.");
    return { iterations, salt, iv, ciphertext, expectedHash: envelope.integrity.payloadHash.toLowerCase() };
  }

  async function decryptBackup(envelope, passphrase) {
    requirePassphrase(passphrase, true);
    const { iterations, salt, iv, ciphertext, expectedHash } = validateEnvelope(envelope);
    let plaintext;
    try {
      const key = await deriveAesKey(passphrase, salt, iterations);
      const subtle = getCrypto().subtle;
      const decrypted = await subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
      plaintext = utf8Text(new Uint8Array(decrypted));
    } catch (_) {
      throw new Error("Could not decrypt backup: wrong passphrase or corrupted data.");
    }
    let payload;
    try {
      payload = JSON.parse(plaintext);
    } catch (_) {
      throw new Error("Decrypted backup is not valid JSON.");
    }
    if (!isPlainObject(payload)) throw new Error("Decrypted backup must be a JSON object.");
    const actualHash = await subtleSha256Hex(canonicalJson(stripIntegrity(payload)));
    if (actualHash !== expectedHash) {
      throw new Error("Encrypted backup integrity check failed: payload hash does not match.");
    }
    const plainCheck = verifyPlainBackup(payload);
    if (!plainCheck.ok) throw new Error(plainCheck.error || "Encrypted backup integrity check failed.");
    if (payload.integrity && payload.integrity.payloadHash.toLowerCase() !== expectedHash) {
      throw new Error("Encrypted backup integrity check failed: payload hash does not match.");
    }
    return payload;
  }

  function isEncryptedBackup(value) {
    return isPlainObject(value) && value.format === FORMAT;
  }

  function validateSecretEnvelope(envelope) {
    if (!isPlainObject(envelope)) throw new Error("Encrypted secret must be a JSON object.");
    if (envelope.format !== SECRET_FORMAT) throw new Error("Unsupported encrypted secret format.");
    if (Number(envelope.version) !== VERSION) throw new Error("Unsupported encrypted secret version.");
    if (envelope.kdf !== KDF) throw new Error("Unsupported encrypted secret key derivation method.");
    const iterations = Number(envelope.iterations);
    if (!Number.isInteger(iterations) || iterations < MIN_ITERATIONS || iterations > MAX_ITERATIONS) {
      throw new Error("Unsupported encrypted secret iteration count.");
    }
    if (typeof envelope.salt !== "string" || typeof envelope.iv !== "string" || typeof envelope.ciphertext !== "string") {
      throw new Error("Encrypted secret is missing required fields.");
    }
    const salt = base64ToBytes(envelope.salt);
    const iv = base64ToBytes(envelope.iv);
    const ciphertext = base64ToBytes(envelope.ciphertext);
    if (salt.length < SALT_BYTES) throw new Error("Encrypted secret salt is too short.");
    if (iv.length !== IV_BYTES) throw new Error("Encrypted secret IV has an invalid length.");
    if (ciphertext.length < 17) throw new Error("Encrypted secret ciphertext is invalid.");
    return { iterations, salt, iv, ciphertext };
  }

  async function encryptSecret(plaintext, passphrase) {
    requirePassphrase(passphrase, false);
    const text = String(plaintext === null || plaintext === undefined ? "" : plaintext);
    if (!text) throw new Error("Secret value is empty.");
    const salt = randomBytes(SALT_BYTES);
    const iv = randomBytes(IV_BYTES);
    const key = await deriveAesKey(passphrase, salt, DEFAULT_ITERATIONS);
    const subtle = getCrypto().subtle;
    const ciphertext = await subtle.encrypt({ name: "AES-GCM", iv }, key, utf8Bytes(text));
    return {
      format: SECRET_FORMAT,
      version: VERSION,
      kdf: KDF,
      cipher: CIPHER,
      iterations: DEFAULT_ITERATIONS,
      salt: bytesToBase64(salt),
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(ciphertext))
    };
  }

  async function decryptSecret(envelope, passphrase) {
    requirePassphrase(passphrase, true);
    const { iterations, salt, iv, ciphertext } = validateSecretEnvelope(envelope);
    try {
      const key = await deriveAesKey(passphrase, salt, iterations);
      const subtle = getCrypto().subtle;
      const decrypted = await subtle.decrypt({ name: "AES-GCM", iv }, key, ciphertext);
      return utf8Text(new Uint8Array(decrypted));
    } catch (_) {
      throw new Error("Could not decrypt stored secret: wrong passphrase or corrupted data.");
    }
  }

  return Object.freeze({
    FORMAT, SECRET_FORMAT, VERSION, KDF, CIPHER, INTEGRITY_ALGORITHM, INTEGRITY_SCHEMA,
    MIN_PASSPHRASE_LENGTH, MIN_ITERATIONS, DEFAULT_ITERATIONS, SALT_BYTES, IV_BYTES,
    canonicalJson, sha256Hex, attachIntegrity, verifyPlainBackup,
    encryptBackup, decryptBackup, isEncryptedBackup, payloadHashHex,
    encryptSecret, decryptSecret
  });
});
