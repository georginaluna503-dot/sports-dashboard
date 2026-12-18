(function (root, factory) {
  "use strict";
  let statsUtils = null;
  if (typeof module === "object" && module.exports) {
    try { statsUtils = require("./stats-utils.js"); } catch (_) { statsUtils = null; }
  } else {
    statsUtils = root.StatsUtils || null;
  }
  const api = factory(statsUtils);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ResearchAudit = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (_SU) {
  "use strict";

  const SCHEMA = "sports-research-audit-v1";
  const DAY = 86400000;
  const DEFAULT_MAX_QUOTE_AGE_MS = 1800000;
  const DEFAULT_MIN_BLOCKS = 30;
  const DEFAULT_BOOTSTRAP_TRIALS = 2000;
  const MIN_BOOTSTRAP_TRIALS = 200;
  const MAX_BOOTSTRAP_TRIALS = 10000;
  const finite = Number.isFinite;
  const probability = p => finite(p) && p > 0 && p < 1;
  const timestamp = t => finite(t) && t > 0;
  const HASH_CHAIN_ALGORITHM = "SHA-256";
  const GENESIS_HASH = "0".repeat(64);
  const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function utf8Bytes(str) {
    const out = [];
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      let code = s.charCodeAt(i);
      if (code >= 0xD800 && code <= 0xDBFF && i + 1 < s.length) {
        const next = s.charCodeAt(i + 1);
        if (next >= 0xDC00 && next <= 0xDFFF) {
          code = 0x10000 + ((code - 0xD800) << 10) + (next - 0xDC00);
          i++;
        }
      }
      if (code < 0x80) out.push(code);
      else if (code < 0x800) out.push(0xC0 | (code >> 6), 0x80 | (code & 63));
      else if (code < 0x10000) out.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
      else out.push(0xF0 | (code >> 18), 0x80 | ((code >> 12) & 63), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63));
    }
    return out;
  }

  function rotr32(x, n) {
    return _SU && typeof _SU.rotr32 === "function" ? _SU.rotr32(x, n) : ((x >>> n) | (x << (32 - n)));
  }

  function sha256Hex(input) {
    const msg = utf8Bytes(input);
    const bitLen = msg.length * 8;
    msg.push(0x80);
    while (msg.length % 64 !== 56) msg.push(0);
    const hi = Math.floor(bitLen / 0x100000000);
    const lo = bitLen >>> 0;
    msg.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255,
      (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
    let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
    const w = new Array(64);
    for (let offset = 0; offset < msg.length; offset += 64) {
      for (let i = 0; i < 16; i++) {
        const j = offset + i * 4;
        w[i] = ((msg[j] << 24) | (msg[j + 1] << 16) | (msg[j + 2] << 8) | msg[j + 3]) | 0;
      }
      for (let i = 16; i < 64; i++) {
        const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
        const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let i = 0; i < 64; i++) {
        const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
        const ch = (e & f) ^ (~e & g);
        const temp1 = (h + s1 + ch + SHA256_K[i] + w[i]) | 0;
        const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const temp2 = (s0 + maj) | 0;
        h = g; g = f; f = e; e = (d + temp1) | 0;
        d = c; c = b; b = a; a = (temp1 + temp2) | 0;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7]
      .map(v => (v >>> 0).toString(16).padStart(8, "0")).join("");
  }

  function canonicalJson(value) {
    if (value === null || value === undefined) return "null";
    const t = typeof value;
    if (t === "number") return finite(value) ? JSON.stringify(value) : "null";
    if (t === "string" || t === "boolean") return JSON.stringify(value);
    if (Array.isArray(value)) return "[" + value.map(v => canonicalJson(v)).join(",") + "]";
    if (t === "object") {
      const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
      return "{" + keys.map(k => JSON.stringify(k) + ":" + canonicalJson(value[k])).join(",") + "}";
    }
    return "null";
  }

  function computeHashChain(records) {
    const list = Array.isArray(records) ? records : [];
    const links = [];
    let previousHash = GENESIS_HASH;
    for (let i = 0; i < list.length; i++) {
      const recordHash = sha256Hex(previousHash + "|" + canonicalJson(list[i]));
      links.push({ index: i, previousHash, recordHash });
      previousHash = recordHash;
    }
    return {
      algorithm: HASH_CHAIN_ALGORITHM,
      genesisHash: GENESIS_HASH,
      recordCount: list.length,
      links,
      headHash: previousHash
    };
  }

  function hashBundlePayload(bundle, headHash) {
    const payload = {
      schema: bundle.schema,
      records: bundle.records,
      settings: bundle.settings,
      evidence: bundle.evidence,
      options: bundle.options,
      evaluation: bundle.evaluation,
      release: bundle.release
    };
    return sha256Hex(String(headHash) + "|" + canonicalJson(payload));
  }

  function decimalOdds(a) {
    if (!finite(a) || Math.abs(a) < 100) return null;
    return a >= 100 ? 1 + a / 100 : 1 + 100 / Math.abs(a);
  }

  function validateRecord(r, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const reasons = [];
    if (!r || typeof r !== "object") return ["invalid-record"];

    for (const field of [
      "predictionAt", "kickoffAt", "outcomeAvailableAt"
    ]) {
      if (!timestamp(r[field])) reasons.push("missing-" + field);
    }
    if (timestamp(r.predictionAt) && timestamp(r.kickoffAt) &&
        r.predictionAt >= r.kickoffAt) reasons.push("not-pregame");
    if (timestamp(r.outcomeAvailableAt) && timestamp(r.kickoffAt) &&
        r.outcomeAvailableAt <= r.kickoffAt) {
      reasons.push("invalid-outcome-availability");
    }

    for (const field of ["id", "eventId", "engineVersion"]) {
      if (typeof r[field] !== "string" || !r[field].trim()) {
        reasons.push("missing-" + field);
      }
    }
    if (!probability(r.modelProbability)) reasons.push("invalid-model-probability");
    if (!probability(r.marketProbability)) reasons.push("invalid-market-probability");
    if (r.outcome !== 0 && r.outcome !== 1) reasons.push("invalid-binary-outcome");
    if (r.market !== "moneyline-two-way") reasons.push("unsupported-market");
    if (!["HOME", "AWAY"].includes(r.side)) reasons.push("invalid-side");
    if (r.missingModelData === true) reasons.push("missing-model-data");

    const inputs = r.inputs;
    if (!Array.isArray(inputs) || !inputs.length) {
      reasons.push("missing-input-provenance");
    } else {
      for (const input of inputs) {
        if (!input || typeof input.source !== "string" ||
            !input.source.trim() || !timestamp(input.availableAt) ||
            !timestamp(input.capturedAt)) {
          reasons.push("invalid-input-provenance");
          continue;
        }
        if (input.availableAt > input.capturedAt ||
            input.capturedAt > r.predictionAt) {
          reasons.push("post-decision-input");
        }
      }
    }

    const q = r.quote;
    if (!q || typeof q !== "object") {
      reasons.push("missing-quote");
    } else {
      if (typeof q.book !== "string" || !q.book.trim() ||
          q.market !== r.market || q.eventId !== r.eventId ||
          q.synchronizedPair !== true ||
          decimalOdds(q.homeOdds) === null ||
          decimalOdds(q.awayOdds) === null) {
        reasons.push("invalid-quote-pair");
      }
      if (!timestamp(q.capturedAt) || q.capturedAt > r.predictionAt) {
        reasons.push("post-decision-or-missing-quote");
      }
      // Capture time does not establish provider quote freshness.
      if (!timestamp(q.providerTimestamp) ||
          q.providerTimestamp > q.capturedAt) {
        reasons.push("unknown-or-invalid-provider-time");
      } else {
        const maxAgeMs = finite(opts.maxQuoteAgeMs) &&
          opts.maxQuoteAgeMs >= 0 ? opts.maxQuoteAgeMs : DEFAULT_MAX_QUOTE_AGE_MS;
        if (r.predictionAt - q.providerTimestamp > maxAgeMs) {
          reasons.push("stale-quote");
        }
      }
    }
    return [...new Set(reasons)];
  }

  function rng(seed) {
    let s = seed >>> 0;
    return function () {
      s += 0x6D2B79F5;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function loss(p, y) {
    return -(y * Math.log(p) + (1 - y) * Math.log(1 - p));
  }

  function percentile(sorted, p) {
    const x = (sorted.length - 1) * p;
    const lo = Math.floor(x), hi = Math.ceil(x);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (x - lo);
  }

  function evaluate(records = [], options = {}) {
    if (!Array.isArray(records)) throw new TypeError("records must be an array");
    const opts = options && typeof options === "object" ? options : {};
    const accepted = [], rejected = [];
    const seenIds = new Set(), seenEventDecisions = new Set();

    for (const r of records) {
      const reasons = validateRecord(r, opts);
      if (!reasons.length) {
        const key = JSON.stringify([r.eventId, r.market]);
        if (seenIds.has(r.id)) reasons.push("duplicate-id");
        if (seenEventDecisions.has(key)) reasons.push("duplicate-event-decision");
        if (!reasons.length) {
          seenIds.add(r.id);
          seenEventDecisions.add(key);
        }
      }
      if (reasons.length) rejected.push({ id: r && r.id, reasons });
      else accepted.push(r);
    }

    const groups = new Map();
    let modelBrier = 0, marketBrier = 0;
    let modelLogLoss = 0, marketLogLoss = 0;
    for (const r of accepted) {
      const mb = Math.pow(r.modelProbability - r.outcome, 2);
      const qb = Math.pow(r.marketProbability - r.outcome, 2);
      modelBrier += mb;
      marketBrier += qb;
      modelLogLoss += loss(r.modelProbability, r.outcome);
      marketLogLoss += loss(r.marketProbability, r.outcome);
      const day = Math.floor(r.predictionAt / DAY);
      if (!groups.has(day)) groups.set(day, { sum: 0, count: 0 });
      const group = groups.get(day);
      group.sum += qb - mb; // Positive means model improvement.
      group.count++;
    }

    const n = accepted.length;
    const blocks = [...groups.values()];
    const minBlocks = Number.isInteger(opts.minBlocks) &&
      opts.minBlocks >= 2 ? opts.minBlocks : DEFAULT_MIN_BLOCKS;
    const requested = Number.isInteger(opts.bootstrapTrials)
      ? opts.bootstrapTrials : DEFAULT_BOOTSTRAP_TRIALS;
    const trials = Math.min(
      MAX_BOOTSTRAP_TRIALS, Math.max(MIN_BOOTSTRAP_TRIALS, requested)
    );
    let ci95 = [null, null];

    if (blocks.length >= minBlocks) {
      const random = rng(Number.isInteger(opts.seed) ? opts.seed : 1701);
      const samples = [];
      for (let trial = 0; trial < trials; trial++) {
        let sum = 0, count = 0;
        for (let b = 0; b < blocks.length; b++) {
          const block = blocks[Math.floor(random() * blocks.length)];
          sum += block.sum;
          count += block.count;
        }
        samples.push(sum / count);
      }
      samples.sort((a, b) => a - b);
      ci95 = [percentile(samples, 0.025), percentile(samples, 0.975)];
    }

    const improvement = n ? (marketBrier - modelBrier) / n : null;
    return {
      schema: SCHEMA,
      scope: "frozen-binary-moneyline-predictions",
      supplied: records.length,
      accepted: n,
      rejected,
      dateBlocks: blocks.length,
      modelBrier: n ? modelBrier / n : null,
      marketBrier: n ? marketBrier / n : null,
      modelLogLoss: n ? modelLogLoss / n : null,
      marketLogLoss: n ? marketLogLoss / n : null,
      pairedBrierImprovement: improvement,
      pairedBrierImprovementCi95: ci95,
      uncertaintyMethod: "UTC-date-cluster-percentile-bootstrap",
      sufficientDateBlocks: blocks.length >= minBlocks,
      positiveBrierEvidence: ci95[0] !== null && ci95[0] > 0,
      limitations: [
        "Does not establish live/replay parity or execution quality.",
        "Date clustering does not model dependence across dates.",
        "No correction for repeated strategy selection or multiple testing.",
        "A block-count gate is not a statistical power guarantee.",
        "Market probability provenance must be independently reproduced."
      ]
    };
  }

  function releaseGates(evidence = {}) {
    const ev = evidence && typeof evidence === "object" ? evidence : {};
    const required = [
      "testsPassed",
      "browserVerified",
      "offlineReplayVerified",
      "liveReplayParityVerified",
      "riskControlsVerified",
      "untouchedHoldoutVerified",
      "marketProbabilityReproduced",
      "provenanceReviewed"
    ];
    const missing = required.filter(key => ev[key] !== true);
    if (typeof ev.commit !== "string" ||
        !/^[a-f0-9]{40}$/i.test(ev.commit)) missing.push("pinnedCommit");
    return {
      researchReleaseReady: missing.length === 0,
      missing,
      note: "Evidence declarations require independent verification."
    };
  }

  function createBundle(records, settings = {}, evidence = {}, options = {}) {
    if (!Array.isArray(records)) throw new TypeError("records must be an array");
    // JSON-compatible data only; NaN/Infinity must not silently become null.
    const json = JSON.stringify({ records, settings, evidence, options },
      function (key, value) {
        if (typeof value === "number" && !finite(value)) {
          throw new TypeError("Non-finite bundle value: " + key);
        }
        if (typeof value === "function" || typeof value === "undefined" ||
            typeof value === "symbol") {
          throw new TypeError("Non-JSON bundle value: " + key);
        }
        return value;
      });
    const data = JSON.parse(json);
    const base = {
      schema: SCHEMA,
      ...data,
      evaluation: evaluate(data.records, data.options),
      release: releaseGates(data.evidence)
    };
    const chain = computeHashChain(data.records);
    const bundleHash = hashBundlePayload(base, chain.headHash);
    return {
      ...base,
      hashChain: {
        algorithm: chain.algorithm,
        genesisHash: chain.genesisHash,
        recordCount: chain.recordCount,
        links: chain.links,
        headHash: chain.headHash,
        bundleHash
      }
    };
  }

  function verifyBundle(bundle) {
    const errors = [];
    if (!bundle || typeof bundle !== "object" || bundle.schema !== SCHEMA) {
      return {
        valid: false, algorithm: HASH_CHAIN_ALGORITHM, errors: ["unsupported-audit-bundle-schema"],
        recordCount: 0, headHash: null, expectedHeadHash: null, bundleHash: null,
        expectedBundleHash: null, chainValid: false, evaluationMatches: false
      };
    }
    const records = Array.isArray(bundle.records) ? bundle.records : null;
    if (!records) errors.push("bundle-records-missing");
    const chain = bundle.hashChain && typeof bundle.hashChain === "object" ? bundle.hashChain : null;
    if (!chain) errors.push("missing-hash-chain");
    if (!records || !chain) {
      return {
        valid: false, algorithm: HASH_CHAIN_ALGORITHM, errors: [...new Set(errors)],
        recordCount: records ? records.length : 0,
        headHash: chain && chain.headHash ? chain.headHash : null, expectedHeadHash: null,
        bundleHash: chain && chain.bundleHash ? chain.bundleHash : null, expectedBundleHash: null,
        chainValid: false, evaluationMatches: false
      };
    }
    if (chain.algorithm !== HASH_CHAIN_ALGORITHM) errors.push("unsupported-hash-algorithm");
    if (chain.genesisHash !== GENESIS_HASH) errors.push("invalid-genesis-hash");
    if (chain.recordCount !== records.length) errors.push("record-count-mismatch");
    const expected = computeHashChain(records);
    let linksMatch = Array.isArray(chain.links) && chain.links.length === records.length;
    if (!linksMatch) errors.push("hash-chain-link-count-mismatch");
    else {
      for (let i = 0; i < expected.links.length; i++) {
        const got = chain.links[i] || {};
        const want = expected.links[i];
        if (got.index !== want.index || got.previousHash !== want.previousHash || got.recordHash !== want.recordHash) {
          errors.push(`record-${i}-hash-mismatch`);
          linksMatch = false;
          break;
        }
      }
    }
    if (chain.headHash !== expected.headHash) {
      errors.push("head-hash-mismatch");
      linksMatch = false;
    }
    const expectedBundleHash = hashBundlePayload(bundle, expected.headHash);
    if (chain.bundleHash !== expectedBundleHash) errors.push("bundle-hash-mismatch");
    let evaluationMatches = false;
    try {
      evaluationMatches = canonicalJson(evaluate(records, bundle.options)) === canonicalJson(bundle.evaluation);
    } catch (_) { evaluationMatches = false; }
    if (!evaluationMatches) errors.push("evaluation-mismatch");
    const chainValid = linksMatch && chain.algorithm === HASH_CHAIN_ALGORITHM &&
      chain.genesisHash === GENESIS_HASH && chain.recordCount === records.length;
    return {
      valid: errors.length === 0,
      algorithm: HASH_CHAIN_ALGORITHM,
      errors: [...new Set(errors)],
      recordCount: records.length,
      headHash: chain.headHash ?? null,
      expectedHeadHash: expected.headHash,
      bundleHash: chain.bundleHash ?? null,
      expectedBundleHash,
      chainValid,
      evaluationMatches
    };
  }

  function replayBundle(bundle) {
    if (!bundle || bundle.schema !== SCHEMA) {
      throw new Error("Unsupported audit bundle schema");
    }
    if (!Array.isArray(bundle.records)) {
      throw new TypeError("bundle records must be an array");
    }
    return evaluate(bundle.records, bundle.options);
  }

  function parseAuditTime(v) {
    if (typeof v === "number" && finite(v) && v > 0) return v;
    if (typeof v === "string" && v.trim()) {
      const ms = Date.parse(v);
      return finite(ms) && ms > 0 ? ms : null;
    }
    return null;
  }

  function finiteOrNull(v) {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return finite(n) ? n : null;
  }

  function twoWayMarketProbability(homeOdds, awayOdds) {
    const decHome = decimalOdds(homeOdds);
    const decAway = decimalOdds(awayOdds);
    if (decHome === null || decAway === null) return null;
    const pHome = 1 / decHome, pAway = 1 / decAway;
    const sum = pHome + pAway;
    if (!(sum > 0)) return null;
    return { home: pHome / sum, away: pAway / sum };
  }

  /**
   * Build frozen audit records from saved MARKET ledger picks and game scores.
   * Missing provenance stays missing (null / empty); the evaluator rejects it.
   */
  function recordsFromLedger(ledger, scores = [], options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const now = finite(opts.now) && opts.now > 0 ? opts.now : Date.now();
    const scoreList = Array.isArray(scores) ? scores : [];
    const scoreByKey = new Map();
    for (const g of scoreList) {
      if (!g || typeof g !== "object") continue;
      if (g.id !== undefined && g.id !== null) scoreByKey.set(String(g.id), g);
      if (g.espnEventId !== undefined && g.espnEventId !== null) {
        scoreByKey.set("espn:" + String(g.espnEventId), g);
      }
    }
    const lookupScore = b => {
      if (!b) return null;
      return scoreByKey.get(String(b.gameId ?? "")) ||
        scoreByKey.get("espn:" + String(b.eventId ?? "")) ||
        scoreByKey.get("espn:" + String(b.espnEventId ?? "")) || null;
    };
    const isConcluded = g => {
      if (!g) return false;
      if (g.completed === true) return true;
      const st = String(g.statusState || g.status || "").toLowerCase();
      return st === "post" || st === "final" || st === "completed" || /\b(final|completed)\b/.test(st);
    };
    const records = [];
    const list = Array.isArray(ledger) ? ledger : [];
    for (let i = 0; i < list.length; i++) {
      const b = list[i];
      if (!b || typeof b !== "object") continue;
      if (String(b.type || "").toUpperCase() !== "MARKET") continue;
      const g = lookupScore(b);
      const quoteIn = b.quote && typeof b.quote === "object" ? b.quote : null;
      const side = typeof b.side === "string" ? b.side.trim().toUpperCase() : null;
      const rawMarket = quoteIn && typeof quoteIn.market === "string" && quoteIn.market.trim()
        ? quoteIn.market.trim()
        : (typeof b.market === "string" && b.market.trim() ? b.market.trim() : null);
      const market = rawMarket && /^(moneyline|ml|moneyline-two-way)$/i.test(rawMarket)
        ? "moneyline-two-way"
        : (rawMarket || (String(b.sport || g?.sport || "").toLowerCase() === "soccer"
          ? "moneyline-three-way" : "moneyline-two-way"));
      const eventIdRaw = b.eventId ?? b.gameId ?? quoteIn?.eventId ?? null;
      const eventId = eventIdRaw === null || eventIdRaw === undefined || eventIdRaw === ""
        ? null : String(eventIdRaw);
      const predictionAt = parseAuditTime(b.predictionAt) ?? parseAuditTime(b.createdAt);
      const kickoffAt = parseAuditTime(b.kickoffAt) ?? parseAuditTime(g?.startTimestamp);
      let outcome = b.outcome === 0 || b.outcome === 1 ? b.outcome : null;
      const status = String(b.status || "").toUpperCase();
      if (outcome === null && status === "WIN") outcome = 1;
      if (outcome === null && status === "LOSS") outcome = 0;
      if (outcome === null && side && (side === "HOME" || side === "AWAY") && isConcluded(g)) {
        const hs = Number(g.homeScore), as = Number(g.awayScore);
        if (finite(hs) && finite(as) && hs !== as) {
          outcome = side === "HOME" ? (hs > as ? 1 : 0) : (as > hs ? 1 : 0);
        }
      }
      let outcomeAvailableAt = parseAuditTime(b.outcomeAvailableAt) ??
        parseAuditTime(g?.outcomeAvailableAt) ?? parseAuditTime(g?.completedAt) ??
        parseAuditTime(g?.endTimestamp) ?? parseAuditTime(g?.statusUpdatedAt);
      if (outcomeAvailableAt === null && outcome !== null && isConcluded(g)) {
        outcomeAvailableAt = now;
      }
      let quote = null;
      if (quoteIn) {
        quote = {
          eventId: typeof quoteIn.eventId === "string" && quoteIn.eventId.trim()
            ? quoteIn.eventId : (quoteIn.eventId === null || quoteIn.eventId === undefined ? null : String(quoteIn.eventId)),
          book: typeof quoteIn.book === "string" ? quoteIn.book : null,
          market: typeof quoteIn.market === "string" ? quoteIn.market : null,
          synchronizedPair: quoteIn.synchronizedPair === true,
          homeOdds: finiteOrNull(quoteIn.homeOdds),
          awayOdds: finiteOrNull(quoteIn.awayOdds),
          capturedAt: parseAuditTime(quoteIn.capturedAt),
          providerTimestamp: parseAuditTime(quoteIn.providerTimestamp)
        };
      }
      let inputs = [];
      if (Array.isArray(b.inputs) && b.inputs.length) {
        inputs = b.inputs.map(inp => (inp && typeof inp === "object" ? {
          source: typeof inp.source === "string" ? inp.source : null,
          availableAt: parseAuditTime(inp.availableAt),
          capturedAt: parseAuditTime(inp.capturedAt)
        } : { source: null, availableAt: null, capturedAt: null }));
      } else if (quote && (quote.providerTimestamp !== null || quote.capturedAt !== null)) {
        inputs = [{
          source: quote.book || "ledger-quote",
          availableAt: quote.providerTimestamp,
          capturedAt: quote.capturedAt ?? quote.providerTimestamp
        }];
      }
      let marketProbability = finiteOrNull(b.marketProbability);
      if (marketProbability === null && quote) {
        const nv = twoWayMarketProbability(quote.homeOdds, quote.awayOdds);
        if (nv) {
          marketProbability = side === "HOME" ? nv.home : (side === "AWAY" ? nv.away : null);
        }
      }
      const engineVersionRaw = b.engineVersion;
      const engineVersion = typeof engineVersionRaw === "string" && engineVersionRaw.trim()
        ? engineVersionRaw.trim()
        : (typeof engineVersionRaw === "number" && finite(engineVersionRaw) ? String(engineVersionRaw) : null);
      records.push({
        id: b.id === null || b.id === undefined ? null : String(b.id),
        eventId,
        engineVersion,
        predictionAt,
        kickoffAt,
        outcomeAvailableAt,
        market,
        side,
        modelProbability: finiteOrNull(b.modelProbability ?? b.modelProb),
        marketProbability,
        outcome,
        missingModelData: b.missingModelData === true,
        inputs,
        quote
      });
    }
    return records;
  }

  function createLedgerBundle(ledger, scores = [], settings = {}, evidence = {}, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const { now, ...bundleOptions } = opts;
    const records = recordsFromLedger(ledger, scores, { now });
    return createBundle(records, settings, evidence, bundleOptions);
  }

  return {
    SCHEMA, validateRecord, evaluate, releaseGates, createBundle, replayBundle, verifyBundle,
    computeHashChain, sha256Hex, HASH_CHAIN_ALGORITHM, GENESIS_HASH,
    recordsFromLedger, createLedgerBundle
  };
});
