(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ResearchAudit = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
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
    return {
      schema: SCHEMA,
      ...data,
      evaluation: evaluate(data.records, data.options),
      release: releaseGates(data.evidence)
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

  return {
    validateRecord, evaluate, releaseGates, createBundle, replayBundle
  };
});
