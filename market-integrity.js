/* observed-market-integrity-v1 */
(function(root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.MarketIntegrity = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function timestamp(v) {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v !== "number" && typeof v !== "string") return null;
    const n = typeof v === "number" ? v : Number(v);
    const ms = Number.isFinite(n) ? (n < 1e12 ? n * 1000 : n)
      : Date.parse(String(v));
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }

  function probability(v) {
    if (v === null || v === undefined || v === "") return null;
    const a = Number(v);
    if (!Number.isFinite(a) || Math.abs(a) < 100) return null;
    return a > 0 ? 100 / (a + 100) : -a / (-a + 100);
  }

  function sourceAgeMinutes(v, now = Date.now()) {
    const ts = timestamp(v);
    if (ts === null || ts > now) return null;
    return (now - ts) / 60000;
  }

  function sanitizeMarketLines(quotes, opts = {}) {
    const o = opts && typeof opts === "object" ? opts : {};
    const minHoldRaw = Number(o.minHold);
    const minHold = Number.isFinite(minHoldRaw) && minHoldRaw >= 0
      ? Math.min(0.05, minHoldRaw) : 0.005;
    const expectedRaw = Number(o.expectedOutcomes);
    const expected = Number.isInteger(expectedRaw) && expectedRaw >= 2 ? expectedRaw : null;
    const clean = [];
    for (const q of (Array.isArray(quotes) ? quotes : [])) {
      if (!q || typeof q !== "object" || q.isSynthetic === true) continue;
      const raw = Array.isArray(q.odds) ? q.odds : [];
      if (raw.length < 2 || (expected !== null && raw.length !== expected)) continue;
      const probs = raw.map(probability);
      if (probs.some(p => p === null || !(p > 0))) continue;
      const impliedSum = probs.reduce((a, b) => a + b, 0);
      // Reject corrupted high-hold tuples and un-synchronized negative-hold lines.
      if (!(impliedSum > 0.5 && impliedSum < 1.5) || impliedSum < 1 - minHold) continue;
      clean.push(q);
    }
    return clean;
  }

  function calculateLatencyHaircut(providerTs, quoteReceivedTs, halfLifeSec = 30) {
    const provider = timestamp(providerTs);
    const received = timestamp(quoteReceivedTs);
    const halfLife = Number(halfLifeSec);
    if (provider === null || received === null || !Number.isFinite(halfLife) || halfLife <= 0) return 1;
    if (received < provider) return 1;
    const ageSec = (received - provider) / 1000;
    return Math.pow(0.5, ageSec / halfLife);
  }

  function selectBestExecutableLine(quotes, side = "HOME", maxAgeMs = 120000, now = Date.now(), minHold = 0.005) {
    const nowMs = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const minHoldRaw = Number(minHold);
    const minHoldVal = Number.isFinite(minHoldRaw) && minHoldRaw >= 0 ? Math.min(0.05, minHoldRaw) : 0.005;
    const minImplied = 1 - minHoldVal;
    const ageRaw = Number(maxAgeMs);
    const maxAge = maxAgeMs !== null && maxAgeMs !== undefined && maxAgeMs !== "" &&
      Number.isFinite(ageRaw) && ageRaw >= 0 ? ageRaw : 120000;
    const sideKey = String(side ?? "").trim().toUpperCase();
    if (sideKey !== "HOME" && sideKey !== "AWAY" && sideKey !== "DRAW") return null;
    // Quote tuples are [HOME, AWAY] for 2-way markets and [HOME, DRAW, AWAY]
    // for 3-way markets.
    let best = null;
    for (const q of (Array.isArray(quotes) ? quotes : [])) {
      if (!q || typeof q !== "object" || q.isSynthetic === true) continue;
      const bookId = String(q.bookId ?? "").trim();
      if (!bookId) continue;
      const ts = timestamp(q.sourceQuoteAt);
      if (ts === null || ts > nowMs || nowMs - ts > maxAge) continue;
      const raw = Array.isArray(q.odds) ? q.odds : [];
      if (raw.length < 2 || raw.length > 3) continue;
      const probs = raw.map(probability);
      if (probs.some(p => p === null || !(p > 0))) continue;
      const impliedSum = probs.reduce((a, b) => a + b, 0);
      if (!(impliedSum > 0.5 && impliedSum < 1.5) || impliedSum < minImplied) continue;
      let targetIdx;
      if (sideKey === "HOME") targetIdx = 0;
      else if (sideKey === "DRAW") { if (raw.length < 3) continue; targetIdx = 1; }
      else targetIdx = raw.length >= 3 ? 2 : 1;
      const prob = probs[targetIdx];
      const decimalOdds = 1 / prob;
      if (!Number.isFinite(decimalOdds)) continue;
      if (!best || decimalOdds > best.decimalOdds) {
        best = {
          bookId,
          odds: Number(raw[targetIdx]),
          decimalOdds,
          sourceQuoteAt: ts,
          quoteAgeMs: nowMs - ts,
          side: sideKey,
          marketKey: q.marketKey != null ? String(q.marketKey) : ""
        };
      }
    }
    return best;
  }

  function validateMarketCoherence(books) {
    const list = Array.isArray(books) ? books.filter(b => b && typeof b === "object") : [];
    if (list.length < 2) return { isCoherent: false, reason: "Insufficient complete synchronized books", syntheticOverround: null };
    const marketKeys = new Set(list.map(b => String(b.marketKey ?? "").trim()).filter(Boolean));
    if (marketKeys.size > 1) return { isCoherent: false, reason: "Mixed market keys", syntheticOverround: null };
    const outcomeCount = list.reduce((max, b) => {
      const len = Array.isArray(b.odds) ? b.odds.length : 0;
      return len > max ? len : max;
    }, 0);
    if (outcomeCount < 2) return { isCoherent: false, reason: "Insufficient complete synchronized books", syntheticOverround: null };
    const bestDec = new Array(outcomeCount).fill(0);
    let validBooks = 0;
    for (const b of list) {
      const rawOdds = Array.isArray(b.odds) ? b.odds : [];
      if (rawOdds.length !== outcomeCount) continue;
      const decs = [];
      let complete = true;
      for (let i = 0; i < outcomeCount; i++) {
        const p = probability(rawOdds[i]);
        if (p === null || !(p > 0)) { complete = false; break; }
        decs.push(1 / p);
      }
      if (!complete) continue;
      validBooks++;
      for (let i = 0; i < outcomeCount; i++) {
        if (decs[i] > bestDec[i]) bestDec[i] = decs[i];
      }
    }
    if (validBooks < 2 || bestDec.some(d => !Number.isFinite(d) || d <= 1)) {
      return {
        isCoherent: false,
        reason: "Insufficient complete synchronized books",
        syntheticOverround: null
      };
    }
    const syntheticOverround = bestDec.reduce((sum, d) => sum + 1 / d, 0);
    if (syntheticOverround < 0.985) {
      return {
        isCoherent: false,
        reason: "Cross-market negative overround (synthetic arbitrage detected - quotes un-synchronized)",
        syntheticOverround
      };
    }
    return { isCoherent: true, syntheticOverround };
  }

  function observedConsensus(quotes, opts = {}) {
    const o = opts && typeof opts === "object" ? opts : {};
    const now = o.now ?? Date.now();
    const maxAgeRaw = o.maxAgeMs;
    const maxAgeMs = maxAgeRaw !== null && maxAgeRaw !== undefined && maxAgeRaw !== "" &&
      Number.isFinite(Number(maxAgeRaw)) && Number(maxAgeRaw) >= 0
      ? Number(maxAgeRaw) : 120000;
    const maxSkewRaw = o.maxSkewMs;
    const maxSkewMs = maxSkewRaw !== null && maxSkewRaw !== undefined && maxSkewRaw !== "" &&
      Number.isFinite(Number(maxSkewRaw)) && Number(maxSkewRaw) >= 0
      ? Number(maxSkewRaw) : 30000;
    const minBooks = Number.isInteger(o.minBooks) && o.minBooks >= 1
      ? o.minBooks : 2;
    const expectedOutcomes = Number.isInteger(o.expectedOutcomes) &&
      o.expectedOutcomes >= 2 ? o.expectedOutcomes : 2;
    const minHoldRaw = Number(o.minHold);
    const minHold = Number.isFinite(minHoldRaw) && minHoldRaw >= 0
      ? Math.min(0.05, minHoldRaw) : 0.005;
    const halfLifeRaw = Number(o.latencyHalfLifeSec);
    const latencyHalfLifeSec = Number.isFinite(halfLifeRaw) && halfLifeRaw > 0 ? halfLifeRaw : 30;
    const bookWeightsIn = o.bookWeights && typeof o.bookWeights === "object" ? o.bookWeights : null;
    const unique = new Map();
    const rejected = [];

    for (const q of (Array.isArray(quotes) ? quotes : [])) {
      if (!q || typeof q !== "object") {
        rejected.push("invalid");
        continue;
      }
      const bookId = String(q.bookId ?? "").trim();
      const marketKey = String(q.marketKey ?? "").trim();
      const ts = timestamp(q.sourceQuoteAt);
      const raw = Array.isArray(q.odds) ? q.odds : [];
      const p = raw.map(probability);

      if (!bookId || !marketKey || q.isSynthetic === true ||
          ts === null || ts > now || now - ts > maxAgeMs ||
          raw.length !== expectedOutcomes || p.some(x => x === null)) {
        rejected.push(bookId || "unknown");
        continue;
      }

      const sum = p.reduce((a, b) => a + b, 0);
      // Exclude malformed tuples and negative-hold lines. Small valid
      // underrounds inside minHold tolerance are retained.
      if (!(sum > 0.5 && sum < 1.5) || sum < 1 - minHold) {
        rejected.push(bookId);
        continue;
      }
      const receivedRaw = q.receivedAt ?? q.quoteReceivedAt ?? null;
      const latencyHaircut = receivedRaw === null || receivedRaw === undefined || receivedRaw === ""
        ? 1 : calculateLatencyHaircut(q.sourceQuoteAt, receivedRaw, latencyHalfLifeSec);

      const rawWeight = bookWeightsIn ? Number(bookWeightsIn[bookId]) : NaN;
      const leadershipWeight = Number.isFinite(rawWeight) && rawWeight > 0 ? Math.min(4, Math.max(0.25, rawWeight)) : 1;
      const record = { ...q, bookId, marketKey, ts, latencyHaircut, leadershipWeight,
        probs: p.map(x => x / sum), hold: sum - 1 };
      const prior = unique.get(bookId);
      if (!prior || record.ts > prior.ts) unique.set(bookId, record);
    }

    const books = [...unique.values()];
    const keys = new Set(books.map(q => q.marketKey));
    if (keys.size !== 1 || books.length < minBooks) return null;

    const coherence = validateMarketCoherence(books);
    if (!coherence.isCoherent) return null;

    // Do not select a convenient subset of mutually stale quotes.
    const times = books.map(q => q.ts);
    if (Math.max(...times) - Math.min(...times) > maxSkewMs) return null;

    const weightOf = (q) => {
      const lh = Number(q.latencyHaircut);
      return q.leadershipWeight * (Number.isFinite(lh) && lh > 0 ? lh : 1);
    };
    const weightSum = books.reduce((s, q) => s + weightOf(q), 0) || books.length;
    const consensusProbs = Array.from({ length: expectedOutcomes },
      (_, i) => books.reduce((s, q) => s + q.probs[i] * weightOf(q), 0) / weightSum);
    const dispersion = consensusProbs.map((mean, i) =>
      Math.sqrt(books.reduce((s, q) => s + weightOf(q) * ((q.probs[i] - mean) ** 2), 0)
        / weightSum));
    const leadershipWeighted = books.some(q => q.leadershipWeight !== 1);

    return {
      consensusProbs,
      bookCount: books.length,
      bookIds: books.map(q => q.bookId),
      marketKey: books[0].marketKey,
      sourceQuoteAt: Math.min(...times),
      quoteSkewMs: Math.max(...times) - Math.min(...times),
      marketDispersionSd: Math.max(...dispersion),
      effectiveHold: books.reduce((s, q) => s + q.hold * weightOf(q), 0) / weightSum,
      effectiveLatencyHaircut: Number((books.reduce((s, q) => s + q.latencyHaircut * weightOf(q), 0) / weightSum).toFixed(4)),
      isSynthetic: false,
      verifiedObserved: true,
      rejectedBookIds: rejected,
      label: "Observed multi-book consensus",
      ...(leadershipWeighted ? {
        leadershipWeighted: true,
        leadershipWeights: Object.fromEntries(books.map(q => [q.bookId, q.leadershipWeight]))
      } : {})
    };
  }

  function priorHistory(records, targetAt, targetEventId) {
    const target = timestamp(targetAt);
    if (target === null) return [];
    return (Array.isArray(records) ? records : []).filter(r => {
      if (!r || typeof r !== "object") return false;
      const observed = timestamp(r.observedAt);
      const available = timestamp(r.availableAt);
      return Number.isFinite(r.value) && observed !== null &&
        available !== null && observed < target && available < target &&
        String(r.eventId ?? "") !== String(targetEventId ?? "");
    }).sort((a, b) => timestamp(a.observedAt) - timestamp(b.observedAt))
      .map(r => r.value);
  }

  return Object.freeze({
    timestamp, probability, sourceAgeMinutes, sanitizeMarketLines,
    calculateLatencyHaircut, observedConsensus, priorHistory,
    selectBestExecutableLine, validateMarketCoherence
  });
});
