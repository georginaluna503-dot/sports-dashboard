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
      // Exclude obviously malformed tuples; retain valid underrounds.
      if (!(sum > 0.5 && sum < 1.5)) {
        rejected.push(bookId);
        continue;
      }

      const record = { ...q, bookId, marketKey, ts,
        probs: p.map(x => x / sum), hold: sum - 1 };
      const prior = unique.get(bookId);
      if (!prior || record.ts > prior.ts) unique.set(bookId, record);
    }

    const books = [...unique.values()];
    const keys = new Set(books.map(q => q.marketKey));
    if (keys.size !== 1 || books.length < minBooks) return null;

    // Do not select a convenient subset of mutually stale quotes.
    const times = books.map(q => q.ts);
    if (Math.max(...times) - Math.min(...times) > maxSkewMs) return null;

    const consensusProbs = Array.from({ length: expectedOutcomes },
      (_, i) => books.reduce((s, q) => s + q.probs[i], 0) / books.length);
    const dispersion = consensusProbs.map((mean, i) =>
      Math.sqrt(books.reduce((s, q) => s + (q.probs[i] - mean) ** 2, 0)
        / books.length));

    return {
      consensusProbs,
      bookCount: books.length,
      bookIds: books.map(q => q.bookId),
      marketKey: books[0].marketKey,
      sourceQuoteAt: Math.min(...times),
      quoteSkewMs: Math.max(...times) - Math.min(...times),
      marketDispersionSd: Math.max(...dispersion),
      effectiveHold: books.reduce((s, q) => s + q.hold, 0) / books.length,
      isSynthetic: false,
      verifiedObserved: true,
      rejectedBookIds: rejected,
      label: "Observed multi-book consensus"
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
    timestamp, probability, sourceAgeMinutes, observedConsensus, priorHistory
  });
});
