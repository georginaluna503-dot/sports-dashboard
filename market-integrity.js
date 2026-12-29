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

  const UNATTRIBUTED_BOOK_RE = /^(?:unspecified(?:\s+book)?|unknown(?:\s+book)?|unattributed|null|undefined|none|n\/a|na|-|—)$/i;
  function isAttributedBook(name) {
    const s = String(name ?? "").trim();
    return Boolean(s) && !UNATTRIBUTED_BOOK_RE.test(s);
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
      const bookLabel = String(q.book || q.providerName || q.bookName || bookId || "").trim();
      const marketKey = String(q.marketKey ?? "").trim();
      const ts = timestamp(q.sourceQuoteAt);
      const raw = Array.isArray(q.odds) ? q.odds : [];
      const p = raw.map(probability);

      if (!bookId || !isAttributedBook(bookLabel) || !marketKey || q.isSynthetic === true ||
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
      rejectedUnattributedBooks: rejected.filter(id => !isAttributedBook(id)).length,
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

  const SOFT_BOOK_RE = /draftkings|draft kings|espn\s*bet/i;
  const SHARP_BOOK_RE = /pinnacle/i;

  function bookName(b) {
    return String((b && (b.providerName || b.bookName || b.book || b.name)) || "").trim();
  }

  function oddsProbability(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || Math.abs(n) < 100) return null;
    return n > 0 ? 100 / (n + 100) : -n / (-n + 100);
  }

  function devigPair(homeMl, awayMl) {
    const h = oddsProbability(homeMl), a = oddsProbability(awayMl);
    if (h === null || a === null || !(h > 0) || !(a > 0)) return null;
    const sum = h + a;
    if (!(sum > 0.5 && sum < 1.5)) return null;
    return { home: h / sum, away: a / sum, hold: Math.max(0, sum - 1) };
  }

  /**
   * Compare soft-book moneyline prices (DraftKings / ESPN BET) with a fresh,
   * timestamped sharp no-vig anchor (Pinnacle benchmark or Pinnacle row).
   * A side is flagged only when the soft implied probability is lower than the
   * sharp fair probability by more than the soft book hold + 0.5% slippage.
   */
  function softBookLagForGame(game, opts = {}) {
    const o = opts && typeof opts === "object" ? opts : {};
    const nowMs = Number.isFinite(Number(o.nowMs)) ? Number(o.nowMs) : Date.now();
    const maxAgeMs = Number.isFinite(Number(o.maxAgeMs)) ? Math.max(0, Number(o.maxAgeMs)) : 120000;
    const slippage = Number.isFinite(Number(o.slippage)) ? Math.max(0, Number(o.slippage)) : 0.005;
    if (!game || typeof game !== "object") return { available: false, fresh: false, flagged: false, side: null, reason: "missing-game" };

    let sharpBook = "", sharpTs = null, sharpHomeMl = null, sharpAwayMl = null;
    const sb = game.sharpBenchmark && typeof game.sharpBenchmark === "object" ? game.sharpBenchmark : null;
    const sbLine = sb && sb.latest && typeof sb.latest === "object" ? sb.latest : sb;
    const books = Array.isArray(game.allOdds) ? game.allOdds.filter(b => b && typeof b === "object") : [];
    if (sb && sb.fresh === false) {
      const sbFair = sbLine ? devigPair(sbLine.homeMl ?? sb.homeMl, sbLine.awayMl ?? sb.awayMl) : null;
      return { available: true, fresh: false, flagged: false, side: null, reason: "sharp-benchmark-not-fresh", sharpBook: String(sb.provider || "Pinnacle"), sharpQuoteAt: timestamp(sb.capturedAt ?? sbLine?.capturedAt ?? null), sharpProbs: sbFair ? { home: sbFair.home, away: sbFair.away } : null };
    }
    if (sb && sb.fresh === true && sbLine) {
      sharpBook = String(sb.provider || sb.book || "Pinnacle");
      sharpTs = timestamp(sb.capturedAt ?? sbLine.capturedAt ?? sb.receivedAt);
      sharpHomeMl = sbLine.homeMl ?? sbLine.homeOdds ?? sb.homeMl ?? null;
      sharpAwayMl = sbLine.awayMl ?? sbLine.awayOdds ?? sb.awayMl ?? null;
    }
    if (sharpHomeMl === null || sharpAwayMl === null) {
      const row = books.find(b => (b.sharp === true || b.sharpSource === "sportsdata-worker" || SHARP_BOOK_RE.test(bookName(b)) || /^pinnacle$/i.test(String(b.providerId || "")))
        && oddsProbability(b.homeMl) !== null && oddsProbability(b.awayMl) !== null);
      if (!row) return { available: false, fresh: false, flagged: false, side: null, reason: "no-sharp-anchor" };
      sharpBook = bookName(row) || "Pinnacle";
      sharpTs = timestamp(row.sourceQuoteAt ?? row.quoteTs ?? row.receivedAt);
      sharpHomeMl = row.homeMl; sharpAwayMl = row.awayMl;
    }
    const sharpFair = devigPair(sharpHomeMl, sharpAwayMl);
    if (!sharpFair) return { available: false, fresh: false, flagged: false, side: null, reason: "invalid-sharp-quote" };
    if (sharpTs === null) return { available: true, fresh: false, flagged: false, side: null, reason: "unverified-sharp-timestamp", sharpBook, sharpQuoteAt: null, sharpProbs: { home: sharpFair.home, away: sharpFair.away } };
    if (sharpTs > nowMs || nowMs - sharpTs > maxAgeMs) {
      return { available: true, fresh: false, flagged: false, side: null, reason: "stale-sharp-quote", sharpBook, sharpQuoteAt: sharpTs, sharpProbs: { home: sharpFair.home, away: sharpFair.away } };
    }

    let best = null;
    let sawSoftStale = false;
    let sawSoftMissingTs = false;
    for (const bk of books) {
      const name = bookName(bk);
      if (!SOFT_BOOK_RE.test(name)) continue;
      const softTs = timestamp(bk.sourceQuoteAt ?? bk.quoteTs ?? bk.receivedAt ?? game.sourceQuoteAt ?? null);
      if (softTs === null) { sawSoftMissingTs = true; continue; }
      if (softTs > nowMs || nowMs - softTs > maxAgeMs) { sawSoftStale = true; continue; }
      const soft = devigPair(bk.homeMl, bk.awayMl);
      if (!soft) continue;
      const rawHome = oddsProbability(bk.homeMl), rawAway = oddsProbability(bk.awayMl);
      const threshold = Math.max(0, (rawHome + rawAway - 1)) + slippage;
      const homeLag = sharpFair.home - rawHome;
      const awayLag = sharpFair.away - rawAway;
      const flagHome = homeLag > threshold + 1e-12;
      const flagAway = awayLag > threshold + 1e-12;
      const side = flagHome && homeLag >= awayLag ? "HOME" : (flagAway ? "AWAY" : null);
      const lag = side === "HOME" ? homeLag : (side === "AWAY" ? awayLag : Math.max(homeLag, awayLag));
      const candidate = {
        available: true, fresh: true, flagged: Boolean(flagHome || flagAway), side,
        sharpBook, sharpQuoteAt: sharpTs,
        sharpProbs: { home: sharpFair.home, away: sharpFair.away },
        softBook: name,
        softQuoteAt: timestamp(bk.sourceQuoteAt ?? bk.quoteTs ?? null),
        softProbs: { home: rawHome, away: rawAway, fairHome: soft.home, fairAway: soft.away },
        vigPct: Number(((rawHome + rawAway - 1) * 100).toFixed(2)),
        thresholdPct: Number((threshold * 100).toFixed(2)),
        homeLagPct: Number((homeLag * 100).toFixed(2)),
        awayLagPct: Number((awayLag * 100).toFixed(2)),
        flagHome, flagAway,
        lagPct: Number((lag * 100).toFixed(2)),
        reason: flagHome || flagAway ? "soft-book-lag" : "within-vig-plus-slippage"
      };
      if (!best || (candidate.flagged && !best.flagged) || (candidate.flagged === best.flagged && candidate.lagPct > best.lagPct)) best = candidate;
    }
    if (!best) {
      const reason = sawSoftStale ? "stale-soft-book-quote" : (sawSoftMissingTs ? "unverified-soft-book-timestamp" : "no-soft-book-quote");
      return { available: true, fresh: true, flagged: false, side: null, reason, sharpBook, sharpQuoteAt: sharpTs, sharpProbs: { home: sharpFair.home, away: sharpFair.away }, softBook: null, thresholdPct: Number((slippage * 100).toFixed(2)) };
    }
    return best;
  }

  function isPregameGameForDiscrepancy(game, nowMs) {
    if (!game || typeof game !== "object") return false;
    const st = String(game.statusState || game.status || "").toLowerCase();
    if (game.completed === true || game.isLive === true || game.live === true) return false;
    if (/\b(in|post|final|completed|live|in progress|halftime)\b/.test(st)) return false;
    const start = timestamp(game.startTimestamp ?? game.startMs ?? game.dateMs);
    if (start !== null && start <= nowMs) return false;
    return true;
  }

  /**
   * Read-only "Market Discrepancy / Soft Line" check. It needs a confirmed
   * Pinnacle move (opening fair vs latest fair) and a fresh pregame retail
   * quote on the moved side that still lags by more than vig + 0.50% slippage.
   */
  function findMarketDiscrepancyForGame(game, opts = {}) {
    const o = opts && typeof opts === "object" ? opts : {};
    const nowMs = Number.isFinite(Number(o.nowMs)) ? Number(o.nowMs) : Date.now();
    const maxAgeMs = Number.isFinite(Number(o.maxAgeMs)) ? Math.max(0, Number(o.maxAgeMs)) : 120000;
    const slippage = Number.isFinite(Number(o.slippage)) ? Math.max(0, Number(o.slippage)) : 0.005;
    const minMove = Number.isFinite(Number(o.minMovePct)) ? Math.max(0, Number(o.minMovePct)) : 0.01;
    if (!isPregameGameForDiscrepancy(game, nowMs)) return null;
    const sb = game.sharpBenchmark && typeof game.sharpBenchmark === "object" ? game.sharpBenchmark : null;
    if (!sb) return null;
    const latestLine = sb.latest && typeof sb.latest === "object" ? sb.latest : sb;
    const openingLine = sb.opening && typeof sb.opening === "object" ? sb.opening : null;
    if (!openingLine) return null;
    const openFair = devigPair(openingLine.homeMl, openingLine.awayMl);
    const latestFair = devigPair(latestLine.homeMl ?? sb.homeMl, latestLine.awayMl ?? sb.awayMl);
    if (!openFair || !latestFair) return null;
    const sharpTs = timestamp(sb.sourceQuoteAt ?? latestLine.sourceQuoteAt ?? sb.capturedAt);
    if (sharpTs === null || sharpTs > nowMs || nowMs - sharpTs > maxAgeMs) return null;
    const homeMove = latestFair.home - openFair.home;
    const awayMove = latestFair.away - openFair.away;
    const moveSide = homeMove > minMove ? "HOME" : (awayMove > minMove ? "AWAY" : null);
    if (!moveSide || sb.fresh === false) return null;
    const sharpBook = String(sb.provider || "Pinnacle");
    const books = Array.isArray(game.allOdds) ? game.allOdds : [];
    let best = null;
    for (const bk of books) {
      if (!bk || typeof bk !== "object") continue;
      const name = bookName(bk);
      if (!name || SHARP_BOOK_RE.test(name) || bk.sharp === true) continue;
      if (bk.isLive === true || bk.live === true || /\blive\b/i.test(name)) continue;
      const softTs = timestamp(bk.sourceQuoteAt ?? bk.quoteTs ?? bk.receivedAt ?? null);
      if (softTs === null || softTs > nowMs || nowMs - softTs > maxAgeMs) continue;
      const rawHome = oddsProbability(bk.homeMl), rawAway = oddsProbability(bk.awayMl);
      if (rawHome === null || rawAway === null) continue;
      const softFair = devigPair(bk.homeMl, bk.awayMl);
      if (!softFair) continue;
      const threshold = Math.max(0, rawHome + rawAway - 1) + slippage;
      const side = moveSide;
      const rawSide = side === "HOME" ? rawHome : rawAway;
      const fairSide = side === "HOME" ? latestFair.home : latestFair.away;
      const lag = fairSide - rawSide;
      if (!(lag > threshold + 1e-12)) continue;
      const candidate = {
        id: `${game.id ?? game.espnEventId ?? sb.eventKey ?? "game"}|${side}|${name.toLowerCase()}`,
        tag: "Market Discrepancy / Soft Line",
        readOnly: true,
        gameId: game.id ?? null,
        eventId: game.espnEventId ?? game.id ?? null,
        eventKey: sb.eventKey ?? null,
        sport: game.sport ?? null,
        league: game.league ?? game.espnLeague ?? null,
        matchup: `${game.away || ""} @ ${game.home || ""}`.trim(),
        startTimestamp: timestamp(game.startTimestamp ?? game.startMs ?? game.dateMs),
        book: name,
        side,
        takenOdds: side === "HOME" ? bk.homeMl : bk.awayMl,
        takenProb: Number(rawSide.toFixed(6)),
        softFair: { home: Number(softFair.home.toFixed(6)), away: Number(softFair.away.toFixed(6)) },
        sharpBook,
        sharpOpen: { home: Number(openFair.home.toFixed(6)), away: Number(openFair.away.toFixed(6)) },
        sharpLatest: { home: Number(latestFair.home.toFixed(6)), away: Number(latestFair.away.toFixed(6)) },
        sharpFairProb: Number(fairSide.toFixed(6)),
        movePct: Number(((side === "HOME" ? homeMove : awayMove) * 100).toFixed(2)),
        vigPct: Number(((rawHome + rawAway - 1) * 100).toFixed(2)),
        thresholdPct: Number((threshold * 100).toFixed(2)),
        lagPct: Number((lag * 100).toFixed(2)),
        detectedAt: nowMs,
        sharpQuoteAt: sharpTs,
        softQuoteAt: softTs,
        closing: sb.closing && typeof sb.closing === "object" ? { homeMl: sb.closing.homeMl ?? null, awayMl: sb.closing.awayMl ?? null } : null
      };
      if (!best || candidate.lagPct > best.lagPct) best = candidate;
    }
    return best;
  }

  function scanMarketDiscrepancies(games, opts = {}) {
    const o = opts && typeof opts === "object" ? opts : {};
    const nowMs = Number.isFinite(Number(o.nowMs)) ? Number(o.nowMs) : Date.now();
    const opportunities = [];
    for (const game of (Array.isArray(games) ? games : [])) {
      const hit = findMarketDiscrepancyForGame(game, { ...o, nowMs });
      if (hit) opportunities.push(hit);
    }
    return { schema: "market-discrepancy-v1", generatedAt: nowMs, readOnly: true, opportunities };
  }

  /** Score logged soft-line opportunities against Pinnacle closing lines only. */
  function scoreDiscrepancyClv(opportunities, games, opts = {}) {
    const list = Array.isArray(opportunities) ? opportunities : [];
    const gameList = Array.isArray(games) ? games : [];
    const rows = [];
    for (const opp of list) {
      if (!opp || !opp.side || !Number.isFinite(Number(opp.takenProb))) continue;
      const game = gameList.find(g => g && (String(g.id) === String(opp.gameId) || String(g.espnEventId) === String(opp.eventId) || (opp.eventKey && g.sharpBenchmark && String(g.sharpBenchmark.eventKey) === String(opp.eventKey))));
      const sb = game && game.sharpBenchmark && typeof game.sharpBenchmark === "object" ? game.sharpBenchmark : null;
      const closeLine = (sb && sb.closing && typeof sb.closing === "object") ? sb.closing : (opp.closing && (opp.closing.homeMl !== null || opp.closing.awayMl !== null) ? opp.closing : null);
      const fallbackClose = game ? { homeMl: game.closeHomeMl ?? game.closingHomeMl ?? null, awayMl: game.closeAwayMl ?? game.closingAwayMl ?? null } : null;
      const line = closeLine || (fallbackClose && (fallbackClose.homeMl !== null || fallbackClose.awayMl !== null) ? fallbackClose : null);
      if (!line) continue;
      const closeFair = devigPair(line.homeMl, line.awayMl);
      if (!closeFair) continue;
      const closeProb = opp.side === "HOME" ? closeFair.home : closeFair.away;
      const clvPct = (closeProb - Number(opp.takenProb)) * 100;
      rows.push({
        id: opp.id, book: opp.book, side: opp.side, league: opp.league,
        takenProb: Number(opp.takenProb), closeProb: Number(closeProb.toFixed(6)),
        clvPct: Number(clvPct.toFixed(4)), beatClose: clvPct > 0,
        detectedAt: opp.detectedAt, lagPct: opp.lagPct
      });
    }
    const n = rows.length;
    const mean = n ? rows.reduce((s, r) => s + r.clvPct, 0) / n : null;
    const beats = rows.filter(r => r.beatClose).length;
    return {
      schema: "market-discrepancy-clv-v1", topDown: true, readOnly: true, separateFromRatingModel: true,
      n, meanPct: mean === null ? null : Number(mean.toFixed(4)),
      beatClosePct: n ? Number(((beats / n) * 100).toFixed(2)) : null,
      rows
    };
  }

  function recordMarketDiscrepancies(games, previous, opts = {}) {
    const found = scanMarketDiscrepancies(games, opts);
    const prev = Array.isArray(previous) ? previous : [];
    const seen = new Set(prev.map(x => x && x.id));
    const added = (found.opportunities || []).filter(x => x && x.id && !seen.has(x.id));
    const opportunities = [...prev, ...added].slice(-500);
    return { opportunities, added: added.length, summary: scoreDiscrepancyClv(opportunities, games) };
  }

  function applyMarketDiscrepancies(state, games, opts = {}) {
    if (!state || typeof state !== "object") return null;
    const out = recordMarketDiscrepancies(games, state.marketDiscrepancies, opts);
    state.marketDiscrepancies = out.opportunities;
    state.marketDiscrepancyClv = out.summary;
    try {
      const ls = typeof localStorage !== "undefined" ? localStorage : (typeof globalThis !== "undefined" ? globalThis.localStorage : null);
      if (ls) ls.setItem("sa_market_discrepancies_v1", JSON.stringify({ opportunities: out.opportunities, summary: out.summary, savedAt: Date.now() }));
    } catch (_) {}
    return out;
  }

  function normTeam(v) {
    return String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "").trim();
  }
  function teamMatches(a, b) {
    const na = normTeam(a), nb = normTeam(b);
    if (!na || !nb) return false;
    return na === nb || (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na)));
  }
  // Completed-game index keyed by normalized team name; rebuilt only when the
  // scores array changes size. Turns per-game recent-game scans into lookups.
  const _completedIndexCache = new WeakMap();
  function completedGameIndex(gameList) {
    const cached = _completedIndexCache.get(gameList);
    if (cached && cached.len === gameList.length) return cached.map;
    const map = new Map();
    for (const g of gameList) {
      if (!g || !(g.completed === true || /^(post|final|completed)$/i.test(String(g.statusState || g.status || "")))) continue;
      const ts = firstFinite(g.startTimestamp, g.dateMs);
      if (ts === null) continue;
      for (const nm of [g.homeFull, g.home, g.homeTeam?.displayName, g.homeTeam?.name, g.awayFull, g.away, g.awayTeam?.displayName, g.awayTeam?.name]) {
        const k = normTeam(nm);
        if (!k) continue;
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(ts);
      }
    }
    _completedIndexCache.set(gameList, { len: gameList.length, map });
    return map;
  }
  function firstFinite(...values) {
    for (const v of values) {
      if (v === null || v === undefined || v === "" || typeof v === "boolean") continue;
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
    return null;
  }

  /**
   * Faster-input context exposed on evaluations: rest/back-to-back fatigue,
   * travel spots, confirmed starters/goalies/QBs and timestamped scratches.
   * Unavailable inputs stay explicitly null instead of being invented.
   */
  // Cache lineup/injury team summaries per Map size so each evaluation pass
  // does not rescan every athlete for every game.
  let _ctxTeamCache = null;
  function _ctxSummaryForTeam(rs, teamName) {
    const lineups = rs && rs.lineups, injuries = rs && rs.injuries;
    const ls = lineups && typeof lineups.size === "number" ? lineups.size : 0;
    const is = injuries && typeof injuries.size === "number" ? injuries.size : 0;
    const key = `${ls}|${is}`;
    if (!_ctxTeamCache || _ctxTeamCache.key !== key || _ctxTeamCache.lineups !== lineups || _ctxTeamCache.injuries !== injuries) {
      const lineupsByTeam = new Map(), injuriesByTeam = new Map();
      try {
        for (const [pk, entry] of (lineups && typeof lineups.entries === "function" ? lineups.entries() : [])) {
          if (!entry) continue;
          const status = String(entry.status || "").toLowerCase();
          const role = String(entry.role || "").toLowerCase();
          if (!(status === "confirmed" || status === "starting" || role.includes("starter") || role.includes("goalie") || role.includes("qb"))) continue;
          const pStat = rs.playerStats && typeof rs.playerStats.get === "function" ? rs.playerStats.get(pk) : null;
          const pos = String(entry.position || pStat?.position || "").toUpperCase();
          const teamKey = normTeam(entry.team);
          if (!teamKey) continue;
          let rec = lineupsByTeam.get(teamKey);
          if (!rec) { rec = { starters: 0, goalies: 0, qb: 0 }; lineupsByTeam.set(teamKey, rec); }
          rec.starters++; if (/GOALIE|GOALTENDER|^G$|^G\b/.test(pos) || role.includes("goalie")) rec.goalies++; if (/^QB\b/.test(pos) || role.includes("qb")) rec.qb++;
        }
        for (const [, inj] of (injuries && typeof injuries.entries === "function" ? injuries.entries() : [])) {
          if (!inj) continue;
          const sc = String(inj.statusCode || inj.status || "").toLowerCase();
          if (!/^(out|out_first_half|injured_list|suspended|doubtful|questionable)$/.test(sc)) continue;
          const teamKey = normTeam(inj.team);
          if (!teamKey) continue;
          let rec = injuriesByTeam.get(teamKey);
          if (!rec) { rec = { out: 0, scratchTs: 0, lateScratches: [] }; injuriesByTeam.set(teamKey, rec); }
          rec.out++;
          const ts = timestamp(inj.updatedAt ?? inj.timestamp ?? inj.observedAt ?? inj.reportedAt);
          if (ts) rec.scratchTs = Math.max(rec.scratchTs, ts);
          rec.lateScratches.push({ player: inj.player || "", team: inj.team || "", status: sc, timestamp: ts });
        }
      } catch (_) {}
      _ctxTeamCache = { key, lineups, injuries, lineupsByTeam, injuriesByTeam, lookup: new Map() };
    }
    const cache = _ctxTeamCache;
    const target = normTeam(teamName);
    if (!target) return { lineups: { starters: 0, goalies: 0, qb: 0 }, injuries: { out: 0, scratchTs: 0, lateScratches: [] } };
    let hit = cache.lookup.get(target);
    if (hit) return hit;
    const lb = { starters: 0, goalies: 0, qb: 0 }, ib = { out: 0, scratchTs: 0, lateScratches: [] };
    for (const [tk, rec] of cache.lineupsByTeam) {
      if (teamMatches(tk, target)) { lb.starters += rec.starters; lb.goalies += rec.goalies; lb.qb += rec.qb; }
    }
    for (const [tk, rec] of cache.injuriesByTeam) {
      if (teamMatches(tk, target)) {
        ib.out += rec.out; ib.scratchTs = Math.max(ib.scratchTs, rec.scratchTs);
        for (const s of rec.lateScratches) ib.lateScratches.push({ ...s, team: teamName });
      }
    }
    hit = { lineups: lb, injuries: ib };
    cache.lookup.set(target, hit);
    return hit;
  }
  function resetContextIndexCache() { _ctxTeamCache = null; }
  function contextSignalsForGame(game, opts = {}) {
    const o = opts && typeof opts === "object" ? opts : {};
    const restHomeRaw = firstFinite(o.restH, game && (game.homeRestHours ?? game.restH));
    const restAwayRaw = firstFinite(o.restA, game && (game.awayRestHours ?? game.restA));
    const rest = {
      homeHours: restHomeRaw, awayHours: restAwayRaw,
      edgeHours: restHomeRaw !== null && restAwayRaw !== null ? Number((restHomeRaw - restAwayRaw).toFixed(2)) : null,
      homeBackToBack: restHomeRaw !== null ? restHomeRaw <= 30 : Boolean(game && game.homeBackToBack),
      awayBackToBack: restAwayRaw !== null ? restAwayRaw <= 30 : Boolean(game && game.awayBackToBack)
    };
    const awayMiles = firstFinite(game && (game.awayTravelMiles ?? game.travelMiles ?? game.awayTravelDistanceMiles));
    const homeMiles = firstFinite(game && (game.homeTravelMiles ?? game.homeTravelDistanceMiles));
    const tzShift = firstFinite(game && (game.awayTimezoneShift ?? game.timezoneShift ?? game.timeZoneShift));
    const travel = {
      awayMiles, homeMiles,
      milesEdge: awayMiles !== null && homeMiles !== null ? Number((homeMiles - awayMiles).toFixed(1)) : null,
      awayTimezoneShift: tzShift,
      available: awayMiles !== null || homeMiles !== null || tzShift !== null
    };
    const rs = o.ratingStore && typeof o.ratingStore === "object" ? o.ratingStore : {};
    const homeName = (game && (game.homeFull || game.home || game.homeTeam || game.homeName)) || "";
    const awayName = (game && (game.awayFull || game.away || game.awayTeam || game.awayName)) || "";
    const sport = String((game && game.sport) || "").toLowerCase();
    const startMs = firstFinite(game && (game.startTimestamp ?? game.dateMs), o.startMs);
    const gameList = Array.isArray(o.scores) ? o.scores : [];
    const countRecentGames = (teamName) => {
      if (startMs === null || startMs <= 0 || !teamName || !gameList.length) return null;
      const idx = completedGameIndex(gameList);
      const nt = normTeam(teamName);
      if (!nt) return 0;
      let keys = idx.has(nt) ? [nt] : [];
      if (!keys.length) for (const tk of idx.keys()) if (teamMatches(tk, nt)) keys.push(tk);
      let count = 0;
      for (const k of keys) {
        for (const ts of idx.get(k) || []) {
          if (ts >= startMs - 6 * 3600000) continue;
          if (startMs - ts <= 96 * 3600000) count++;
        }
      }
      return count;
    };
    const homeRecent = countRecentGames(homeName);
    const awayRecent = countRecentGames(awayName);
    rest.homeGamesLast4Days = homeRecent;
    rest.awayGamesLast4Days = awayRecent;
    rest.homeThreeInFour = homeRecent !== null ? homeRecent >= 2 : Boolean(game && game.homeThreeInFour);
    rest.awayThreeInFour = awayRecent !== null ? awayRecent >= 2 : Boolean(game && game.awayThreeInFour);
    const homeCtx = _ctxSummaryForTeam(rs, homeName), awayCtx = _ctxSummaryForTeam(rs, awayName);
    const homeStarters = homeCtx.lineups.starters, awayStarters = awayCtx.lineups.starters, homeGoalies = homeCtx.lineups.goalies, awayGoalies = awayCtx.lineups.goalies, homeQb = homeCtx.lineups.qb, awayQb = awayCtx.lineups.qb;
    const homeOut = homeCtx.injuries.out, awayOut = awayCtx.injuries.out, homeScratchTs = homeCtx.injuries.scratchTs, awayScratchTs = awayCtx.injuries.scratchTs;
    const lateScratches = [...homeCtx.injuries.lateScratches, ...awayCtx.injuries.lateScratches];
    const lineups = {
      homeConfirmedStarters: homeStarters, awayConfirmedStarters: awayStarters,
      confirmed: homeStarters > 0 || awayStarters > 0,
      edge: homeStarters - awayStarters,
      homeConfirmedGoalie: sport === "hockey" ? homeGoalies > 0 : null,
      awayConfirmedGoalie: sport === "hockey" ? awayGoalies > 0 : null,
      homeQbStatus: sport === "football" ? (homeQb > 0 ? "confirmed" : (homeStarters > 0 ? "not_confirmed" : "unknown")) : null,
      awayQbStatus: sport === "football" ? (awayQb > 0 ? "confirmed" : (awayStarters > 0 ? "not_confirmed" : "unknown")) : null
    };
    const injuries = {
      homeOut, awayOut, edge: awayOut - homeOut,
      lateScratches,
      homeScratchAt: homeScratchTs || null, awayScratchAt: awayScratchTs || null,
      timestampsAvailable: lateScratches.some(s => s.timestamp !== null)
    };
    const flags = [];
    if (rest.homeBackToBack) flags.push("HOME_B2B");
    if (rest.awayBackToBack) flags.push("AWAY_B2B");
    if (rest.homeThreeInFour) flags.push("HOME_3IN4");
    if (rest.awayThreeInFour) flags.push("AWAY_3IN4");
    if (travel.awayTimezoneShift !== null && Math.abs(travel.awayTimezoneShift) >= 2) flags.push("AWAY_TZ_SHIFT");
    if (travel.awayMiles !== null && travel.awayMiles >= 2000) flags.push("AWAY_LONG_TRAVEL");
    if (lineups.confirmed) flags.push("LINEUPS_CONFIRMED");
    if (lateScratches.some(s => s.timestamp !== null)) flags.push("TIMESTAMPED_SCRATCH");
    return { rest, travel, lineups, injuries, flags, sources: { rest: "pregame schedule", travel: travel.available ? "game feed" : "unavailable", lineups: lineups.confirmed ? "confirmed feed" : "unavailable", injuries: lateScratches.length ? "injury feed" : "unavailable" } };
  }

  return Object.freeze({
    timestamp, probability, sourceAgeMinutes, sanitizeMarketLines,
    calculateLatencyHaircut, observedConsensus, priorHistory,
    selectBestExecutableLine, validateMarketCoherence,
    devigPair, softBookLagForGame, contextSignalsForGame, resetContextIndexCache,
    findMarketDiscrepancyForGame, scanMarketDiscrepancies, scoreDiscrepancyClv,
    recordMarketDiscrepancies, applyMarketDiscrepancies
  });
});
