/* ═══════════════════════════════════════════════════════════════════════
 * archive-analytics.js — De-vig Calibration, Book Leadership & Cross-Market
 * Conflict Detection (UMD)
 *
 * Developer Notes:
 * - Fits empirical power de-vig curves by book, league and book+league from
 *   archived real quotes (no synthetic prices).
 * - Computes book leadership scores from archive snapshots (who moves first)
 *   and open→close agreement (who closes toward the consensus).
 * - Detects cross-market conflicts (ML vs spread, total plausibility, hold,
 *   multi-book dispersion, prop line conflicts).
 * - Active profile / leadership weights are cached in module state for the
 *   evaluation engine hooks; callers fall back to standard no-vig when absent.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./betting-math.js"), require("./stats-utils.js"));
  else root.ArchiveAnalytics = factory(root.EngineBettingMath, root.StatsUtils);
})(typeof globalThis !== "undefined" ? globalThis : this, function(_BM, _SU) {
  "use strict";
  if (!_SU || typeof _SU.finite !== "function" || !_BM) throw new Error("archive-analytics.js requires stats-utils.js and betting-math.js");

  const SCHEMA_PROFILE = "sports-devig-profile-v1";
  const SCHEMA_LEADERSHIP = "book-leadership-v1";
  const SCHEMA_CONFLICT = "cross-market-conflict-v1";

  let _activeProfile = null;
  let _activeLeadership = null;

  // Shared helpers live in stats-utils.js.
  const finite = _SU.finite;
  const validOdds = _SU.validOdds;
  const clamp = _SU.clamp;
  function normKey(v) {
    return String(v ?? "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  }
  // Unattributed quotes must never earn a book weight (e.g. "Unspecified Book").
  const UNATTRIBUTED_BOOK_RE = /^(?:unspecified(?:\s+book)?|unknown(?:\s+book)?|unattributed|null|undefined|none|n\/a|na|-|—)$/i;
  function isAttributedBook(name) {
    const s = String(name ?? "").trim();
    return Boolean(s) && !UNATTRIBUTED_BOOK_RE.test(s);
  }
  // In-play books (for example "DraftKings - Live Odds") quote live prices on
  // the same event as pregame books. Never mix them into pregame leadership,
  // de-vig profiles or cross-market checks.
  const LIVE_BOOK_RE = /\blive\b/i;
  function isLiveBookName(name) {
    return LIVE_BOOK_RE.test(String(name ?? ""));
  }
  const BOOK_CANONICAL = {
    draftkings: "DraftKings", draftkingssportsbook: "DraftKings",
    bet365: "Bet 365", bet365sportsbook: "Bet 365",
    espnbet: "ESPN BET", williamhill: "William Hill",
    caesars: "Caesars", caesarssportsbooknj: "Caesars",
    mgm: "MGM", betmgm: "BetMGM", pinnacle: "Pinnacle",
    fanatics: "Fanatics", betway: "Betway", pointsbet: "PointsBet"
  };
  // Canonical book name + optional source suffix kept separately from the name
  // (e.g. "Draft Kings (dataverse)" -> canonical "DraftKings", source "dataverse").
  function bookIdentity(name) {
    const raw = String(name ?? "").trim();
    let base = raw, source = "";
    const m = raw.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
    if (m && m[1].trim()) { base = m[1].trim(); source = m[2].trim(); }
    const stripped = base.replace(/\s*-\s*live odds\s*$/i, "").replace(/\s+/g, " ").trim() || raw;
    const compact = stripped.toLowerCase().replace(/[^a-z0-9]/g, "");
    const book = BOOK_CANONICAL[compact] || stripped;
    const key = source ? `${normKey(book)}|${normKey(source)}` : normKey(book);
    return { raw, book, source, key, label: source ? `${book} (${source})` : book };
  }
  function bookKeyOf(name) { return bookIdentity(name).key; }
  const implied = _SU.validImpliedProb;
  function standardNoVig(oddsArr) {
    if (!Array.isArray(oddsArr) || oddsArr.length < 2) return null;
    if (_BM && typeof _BM.noVigMultiWay === "function") {
      const p = _BM.noVigMultiWay(oddsArr);
      if (Array.isArray(p) && p.length === oddsArr.length && p.every(x => Number.isFinite(x))) return p;
    }
    const imp = oddsArr.map(implied);
    if (imp.some(x => x === null)) return null;
    const sum = imp.reduce((s, x) => s + x, 0);
    return sum > 0 ? imp.map(x => x / sum) : null;
  }
  function powerNoVig(oddsArr, k) {
    if (!Array.isArray(oddsArr) || oddsArr.length < 2) return null;
    const kk = finite(k);
    if (kk === null || kk <= 0) return null;
    const imp = oddsArr.map(implied);
    if (imp.some(x => x === null)) return null;
    const powered = imp.map(p => Math.pow(p, kk));
    const sum = powered.reduce((s, x) => s + x, 0);
    if (!(sum > 0) || !Number.isFinite(sum)) return null;
    return powered.map(x => x / sum);
  }
  function median(arr) {
    const a = arr.filter(v => Number.isFinite(v)).sort((x, y) => x - y);
    if (!a.length) return null;
    const mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  }

  // Solve for power k so mean(sum(implied_i^k)) = 1 across pairs.
  function solveGroupPowerK(pairs) {
    const valid = (Array.isArray(pairs) ? pairs : []).filter(p => Array.isArray(p) && p.length >= 2 && p.every(x => Number.isFinite(x) && x > 0 && x < 1));
    if (!valid.length) return 1;
    const f = (k) => {
      let acc = 0;
      for (const pair of valid) {
        let sum = 0;
        for (const p of pair) sum += Math.pow(p, k);
        acc += sum - 1;
      }
      return acc / valid.length;
    };
    if (f(1) <= 0) return 1;
    let lo = 0.5, hi = 8;
    if (f(hi) > 0) return hi;
    for (let i = 0; i < 45; i++) {
      const mid = (lo + hi) / 2;
      if (f(mid) > 0) lo = mid; else hi = mid;
    }
    return Number(((lo + hi) / 2).toFixed(4));
  }

  // ── De-vig profile ────────────────────────────────────────────────────
  function extractBookQuotes(rec) {
    const out = [];
    const src = Array.isArray(rec?.books) && rec.books.length ? rec.books
      : (Array.isArray(rec?.allOdds) && rec.allOdds.length ? rec.allOdds
        : (rec?.primary ? [{ book: rec.source || "Primary", homeMl: rec.primary.homeMl, awayMl: rec.primary.awayMl }] : []));
    for (const bk of src) {
      if (!bk || typeof bk !== "object") continue;
      const homeMl = validOdds(bk.homeMl ?? bk.homeOdds ?? bk.moneylineHome);
      const awayMl = validOdds(bk.awayMl ?? bk.awayOdds ?? bk.moneylineAway);
      const drawMl = validOdds(bk.drawMl ?? bk.drawOdds);
      const rawName = bk.book || bk.providerName || bk.bookName || bk.provider || bk.name || bk.bookId || "";
      const name = bookIdentity(rawName || "book").label;
      if (homeMl === null || awayMl === null) continue;
      if (isLiveBookName(name)) continue;
      const attributed = isAttributedBook(rawName);
      const pH = implied(homeMl), pA = implied(awayMl), pD = drawMl !== null ? implied(drawMl) : null;
      const twoWaySum = pH + pA;
      const recSoccer = /soccer/i.test(String(rec.sport || rec.espnSport || ""));
      // Soccer moneyline is 3-way: all three legs must come from the same book
      // quote and sum to at least 0.99. Never mix a draw from another book.
      if (drawMl !== null && pD !== null) {
        const threeSum = pH + pA + pD;
        if (threeSum > 1.0001 && threeSum <= 1.45) out.push({ book: name, attributed, homeMl, awayMl, drawMl, overround: threeSum - 1, probs: [pH, pD, pA] });
      } else if (!recSoccer && twoWaySum > 1.0001 && twoWaySum <= 1.35) {
        out.push({ book: name, attributed, homeMl, awayMl, drawMl: null, overround: twoWaySum - 1, probs: [pH, pA] });
      }
    }
    return out;
  }

  function emptyAcc() {
    return { pairs: [], holds: [], labels: new Map(), quotes: 0 };
  }
  function pushAcc(acc, label, probs, overround) {
    acc.pairs.push(probs);
    acc.holds.push(overround);
    acc.labels.set(label, (acc.labels.get(label) || 0) + 1);
    acc.quotes++;
  }
  function topLabel(map, fallback) {
    let best = fallback, n = 0;
    for (const [k, v] of map.entries()) if (v > n) { best = k; n = v; }
    return best;
  }
  function finalizeAcc(acc, minSamples, fallbackLabel) {
    if (!acc || !acc.quotes) return null;
    const samples = acc.quotes;
    const medianHold = median(acc.holds);
    const meanHold = acc.holds.reduce((s, v) => s + v, 0) / acc.holds.length;
    const sq = acc.holds.reduce((s, v) => s + (v - meanHold) * (v - meanHold), 0);
    const powerK = solveGroupPowerK(acc.pairs);
    return {
      label: topLabel(acc.labels, fallbackLabel),
      samples,
      minSamples,
      reliable: samples >= minSamples && meanHold > 0 && powerK > 1,
      powerK,
      meanHold: Number((meanHold * 100).toFixed(3)),
      medianHold: Number((medianHold * 100).toFixed(3)),
      holdSd: samples > 1 ? Number((Math.sqrt(sq / (samples - 1)) * 100).toFixed(3)) : null,
      holdUnit: "percent"
    };
  }

  function canonicalLeagueKey(raw, sport) {
    const s = String(sport || "").toLowerCase();
    const r = String(raw || "").trim().toUpperCase();
    if (!r) return r;
    if (/PREMIER/i.test(r)) return "EPL";
    if (/SERIE\s*A/i.test(r)) return "SERIE A";
    if (/LIGUE\s*1/i.test(r)) return "LIGUE 1";
    const isFootball = /football|nfl|ncaaf/i.test(s) || /NCAAF|NCAA.*FOOTBALL/i.test(r);
    const isBasketball = /basketball|nba|wnba|ncaab|ncaaw/i.test(s) || /NCAA.*BASKETBALL/i.test(r);
    if (isFootball && (/NCAA/i.test(r) || /NCAAF/i.test(r))) return "NCAAF";
    if (isBasketball) {
      if (/NCAAW|WOMEN|\bWBB\b/i.test(r)) return "NCAAW";
      if (/NCAA/i.test(r) || /NCAAB/i.test(r)) return "NCAAB";
    }
    return r;
  }
  function fitDevigProfile(records, opts = {}) {
    const minSamples = Math.max(5, Math.floor(finite(opts.minSamples) ?? 20));
    const list = Array.isArray(records) ? records : [];
    const globalAcc = emptyAcc();
    const bookAcc = new Map();
    const leagueAcc = new Map();
    const bookLeagueAcc = new Map();
    for (const rec of list) {
      if (!rec || typeof rec !== "object") continue;
      const sport = String(rec.sport || "").toLowerCase();
      const league = canonicalLeagueKey(rec.league, sport);
      const leagueKey = `${sport}|${league}`;
      for (const q of extractBookQuotes(rec)) {
        const bkKey = bookKeyOf(q.book);
        pushAcc(globalAcc, "Global", q.probs, q.overround);
        if (!bookAcc.has(bkKey)) bookAcc.set(bkKey, emptyAcc());
        pushAcc(bookAcc.get(bkKey), q.book, q.probs, q.overround);
        if (league) {
          if (!leagueAcc.has(leagueKey)) leagueAcc.set(leagueKey, emptyAcc());
          pushAcc(leagueAcc.get(leagueKey), league, q.probs, q.overround);
          const blKey = `${bkKey}|${leagueKey}`;
          if (!bookLeagueAcc.has(blKey)) bookLeagueAcc.set(blKey, emptyAcc());
          pushAcc(bookLeagueAcc.get(blKey), q.book, q.probs, q.overround);
        }
      }
    }
    const finalizeMap = (map) => {
      const out = {};
      for (const [key, acc] of map.entries()) {
        const f = finalizeAcc(acc, minSamples, key);
        if (f) out[key] = f;
      }
      return out;
    };
    const books = finalizeMap(bookAcc);
    const leagues = finalizeMap(leagueAcc);
    const bookLeagues = finalizeMap(bookLeagueAcc);
    const global = finalizeAcc(globalAcc, minSamples, "Global");
    return {
      schema: SCHEMA_PROFILE,
      generatedAt: Date.now(),
      method: "power-devig-bisection",
      minSamples,
      global,
      samples: globalAcc.quotes,
      reliable: Boolean(global && global.reliable),
      books,
      leagues,
      bookLeagues,
      fallbackPolicy: "no reliable group -> standard multi-way no-vig"
    };
  }

  function lookupDevigGroup(profile, ctx = {}) {
    if (!profile || typeof profile !== "object") return { entry: null, source: "fallback" };
    const minSamples = Math.max(1, finite(profile.minSamples) ?? 20);
    const bkKey = bookKeyOf(ctx.book || ctx.bookId || ctx.providerName || ctx.name);
    const league = canonicalLeagueKey(ctx.league, ctx.sport);
    const sport = String(ctx.sport || "").toLowerCase();
    const leagueKey = `${sport}|${league}`;
    const checks = [];
    if (bkKey && league) {
      const key = `${bkKey}|${leagueKey}`;
      if (profile.bookLeagues && profile.bookLeagues[key]) checks.push([profile.bookLeagues[key], "book-league"]);
    }
    if (league && profile.leagues && profile.leagues[leagueKey]) checks.push([profile.leagues[leagueKey], "league"]);
    if (bkKey && profile.books && profile.books[bkKey]) checks.push([profile.books[bkKey], "book"]);
    if (profile.global) checks.push([profile.global, "global"]);
    for (const [entry, source] of checks) {
      if (entry && entry.reliable && entry.samples >= minSamples) return { entry, source };
    }
    return { entry: null, source: "fallback" };
  }

  function empiricalNoVig(oddsArray, profile = _activeProfile, ctx = {}) {
    if (!Array.isArray(oddsArray) || oddsArray.length < 2) return null;
    const base = standardNoVig(oddsArray);
    const lookup = lookupDevigGroup(profile, ctx || {});
    if (!lookup.entry) {
      if (!base) return null;
      const imp = oddsArray.map(implied);
      const hold = imp.some(x => x === null) ? null : imp.reduce((s, x) => s + x, 0) - 1;
      return { probs: base, source: "fallback", powerK: null, samples: 0, group: null, hold, overround: hold };
    }
    const empirical = powerNoVig(oddsArray, lookup.entry.powerK);
    const probs = empirical || base;
    if (!probs) return null;
    const imp = oddsArray.map(implied);
    const hold = imp.some(x => x === null) ? null : imp.reduce((s, x) => s + x, 0) - 1;
    return {
      probs,
      source: lookup.source,
      powerK: lookup.entry.powerK,
      samples: lookup.entry.samples,
      group: lookup.entry.label || null,
      hold,
      overround: hold
    };
  }

  function refreshActiveProfile(records, opts = {}) {
    _activeProfile = fitDevigProfile(records, opts);
    _activeLeadership = computeBookLeadership(records, { minEvents: opts.minEvents, minQuotes: opts.minQuotes });
    return _activeProfile;
  }
  function setActiveProfile(profile) { _activeProfile = profile || null; return _activeProfile; }
  function getActiveProfile() { return _activeProfile; }
  function setActiveLeadership(leadership) { _activeLeadership = leadership || null; return _activeLeadership; }
  function getActiveLeadership() { return _activeLeadership; }
  function clearActive() { _activeProfile = null; _activeLeadership = null; }
  function bookWeightFor(nameOrId, leadership = _activeLeadership) {
    if (!leadership || !leadership.weights) return 1;
    const id = bookIdentity(nameOrId);
    let w = finite(leadership.weights[id.key]);
    if (w === null && id.source) w = finite(leadership.weights[normKey(id.book)]);
    if (w === null) {
      const prefix = `${normKey(id.book)}|`;
      for (const k of Object.keys(leadership.weights)) {
        if (k.startsWith(prefix)) { const v = finite(leadership.weights[k]); if (v !== null) { w = v; break; } }
      }
    }
    return w === null ? 1 : clamp(w, 0.5, 2.0);
  }

  // ── Book leadership ───────────────────────────────────────────────────
  function fairHome(homeMl, awayMl) {
    const p = standardNoVig([homeMl, awayMl]);
    return p ? p[0] : null;
  }

  function computeBookLeadership(records, opts = {}) {
    const minEvents = Math.max(2, Math.floor(finite(opts.minEvents) ?? 8));
    const minQuotes = Math.max(2, Math.floor(finite(opts.minQuotes) ?? 10));
    const moveThresholdProb = Math.max(0.0005, finite(opts.moveThresholdProb) ?? 0.004);
    const maxSnapshotGapMs = Math.max(60000, finite(opts.maxSnapshotGapMs) ?? 6 * 3600 * 1000);
    const followWindowMs = Math.max(60000, finite(opts.followWindowMs) ?? 30 * 60 * 1000);
    const list = Array.isArray(records) ? records : [];
    const stats = new Map();
    const events = new Map();
    let openCloseEvents = 0;

    const statFor = (name) => {
      const id = bookIdentity(name);
      const key = id.key;
      if (!stats.has(key)) {
        stats.set(key, {
          key, label: id.label || String(name || key), quotes: 0, events: new Set(),
          leadMoves: 0, coMoves: 0, followMoves: 0,
          closingMoves: 0, closingAgree: 0, closingDisagree: 0, closingLeader: 0, closingEvents: 0
        });
      }
      const s = stats.get(key);
      if (name) s.label = id.label;
      return s;
    };

    for (const rec of list) {
      if (!rec || typeof rec !== "object") continue;
      const eventId = String(rec.eventId ?? rec.gameId ?? rec.id ?? `${rec.matchup || ""}|${rec.startTimestamp ?? ""}`);
      if (!events.has(eventId)) events.set(eventId, { snapshots: [], closes: [] });
      const ev = events.get(eventId);
      const books = extractBookQuotes(rec).filter(q => q && !isLiveBookName(q.book) && q.attributed !== false && isAttributedBook(q.book));
      const ts = finite(rec.capturedAtMs ?? rec.observedAt ?? rec.sourceQuoteAt);
      for (const q of books) {
        const st = statFor(q.book);
        st.quotes++;
        st.events.add(eventId);
      }
      if (ts !== null && books.length) {
        const snapBooks = [];
        for (const q of books) snapBooks.push({ key: bookKeyOf(q.book), book: q.book, pHome: fairHome(q.homeMl, q.awayMl) });
        ev.snapshots.push({ ts, books: snapBooks });
      }
      // Open → close per book.
      const closeEntries = [];
      let bookList = Array.isArray(rec.books) ? rec.books : [];
      for (const bk of bookList) {
        const name = String(bk?.book || bk?.providerName || bk?.bookName || bk?.name || rec.source || "");
        if (!isAttributedBook(name) || isLiveBookName(name)) continue;
        const openH = validOdds(bk.openHomeMl), openA = validOdds(bk.openAwayMl);
        const closeH = validOdds(bk.closeHomeMl), closeA = validOdds(bk.closeAwayMl);
        if (openH === null || openA === null || closeH === null || closeA === null) continue;
        const p0 = fairHome(openH, openA), p1 = fairHome(closeH, closeA);
        if (p0 === null || p1 === null) continue;
        const identity = bookIdentity(name);
        closeEntries.push({ key: identity.key, book: identity.label, delta: p1 - p0 });
      }
      if (!closeEntries.length && rec.open && rec.close) {
        const openH = validOdds(rec.open.homeMl), openA = validOdds(rec.open.awayMl);
        const closeH = validOdds(rec.close.homeMl), closeA = validOdds(rec.close.awayMl);
        if (openH !== null && openA !== null && closeH !== null && closeA !== null) {
          const p0 = fairHome(openH, openA), p1 = fairHome(closeH, closeA);
          if (p0 !== null && p1 !== null && isAttributedBook(rec.source) && !isLiveBookName(rec.source)) { const identity = bookIdentity(rec.source); closeEntries.push({ key: identity.key, book: identity.label, delta: p1 - p0 }); }
        }
      }
      if (closeEntries.length) {
        ev.closes.push(closeEntries);
        for (const c of closeEntries) statFor(c.book).closingEvents++;
      }
    }

    let transitions = 0;
    for (const [eventId, ev] of events.entries()) {
      // Snapshot transitions.
      ev.snapshots.sort((a, b) => a.ts - b.ts);
      const unique = [];
      for (const snap of ev.snapshots) {
        if (unique.length && unique[unique.length - 1].ts === snap.ts) unique[unique.length - 1] = snap;
        else unique.push(snap);
      }
      const lastWave = { ts: null, dir: 0, moved: new Set() };
      for (let i = 1; i < unique.length; i++) {
        const prev = unique[i - 1], cur = unique[i];
        const gap = cur.ts - prev.ts;
        if (gap <= 0 || gap > maxSnapshotGapMs) continue;
        const prevMap = new Map(prev.books.map(b => [b.key, b]));
        const deltas = [];
        for (const b of cur.books) {
          const p = prevMap.get(b.key);
          if (!p || p.pHome === null || b.pHome === null) continue;
          deltas.push({ key: b.key, book: b.book, delta: b.pHome - p.pHome });
        }
        const significant = deltas.filter(d => Math.abs(d.delta) >= moveThresholdProb);
        if (!significant.length) continue;
        transitions++;
        const leader = significant.slice().sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0];
        const dir = Math.sign(leader.delta);
        const sameWave = lastWave.ts !== null && cur.ts - lastWave.ts <= followWindowMs && lastWave.dir === dir;
        const movedSet = sameWave ? new Set(lastWave.moved) : new Set();
        for (const d of significant) {
          const st = statFor(d.book);
          // Simultaneous movers: the largest move leads, every other mover follows.
          // A lone mover in a later same-direction wave within the follow window is a follower, not a new leader.
          if (significant.length === 1) {
            if (sameWave && !lastWave.moved.has(d.key)) st.followMoves++;
            else st.leadMoves++;
          } else if (d.key === leader.key) st.leadMoves++;
          else st.followMoves++;
          movedSet.add(d.key);
        }
        lastWave.ts = cur.ts; lastWave.dir = dir; lastWave.moved = movedSet;
      }
      // Open → close movement. Count an event once when any attributed pregame
      // book moved from open to close; multi-book agreement below still needs
      // at least two moving books (a single book merely agrees with itself).
      const closeEntries = ev.closes.flat();
      const significant = closeEntries.filter(e => Math.abs(e.delta) >= moveThresholdProb);
      if (!significant.length) continue;
      openCloseEvents++;
      if (significant.length >= 2) {
        const med = median(significant.map(e => e.delta));
        const sortedAbs = significant.slice().sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta));
        const leaderKey = sortedAbs[0].key;
        for (const e of significant) {
          const st = statFor(e.book);
          st.closingMoves++;
          if (med !== null && Math.sign(e.delta) === Math.sign(med)) st.closingAgree++;
          else st.closingDisagree++;
          if (e.key === leaderKey) st.closingLeader++;
        }
      }
    }

    const books = [];
    const weights = {};
    const byKey = {};
    for (const st of stats.values()) {
      const transSamples = st.leadMoves + st.coMoves + st.followMoves;
      if (st.leadMoves > transSamples) st.leadMoves = transSamples;
      const leadRate = transSamples ? st.leadMoves / transSamples : null;
      const followRate = transSamples ? st.followMoves / transSamples : null;
      const closingAgreeRate = st.closingMoves ? st.closingAgree / st.closingMoves : null;
      const closingLeadRate = st.closingMoves ? st.closingLeader / st.closingMoves : null;
      const parts = [];
      // Leadership score requires observed snapshot move transitions; open→close
      // agreement alone cannot establish who moves first.
      if (transSamples >= 3) {
        parts.push(leadRate);
        if (st.closingMoves >= 3) parts.push(closingAgreeRate);
      }
      const rawScore = parts.length ? parts.reduce((s, v) => s + v, 0) / parts.length : 0.5;
      const eventsN = st.events.size;
      const shrunk = (rawScore * eventsN + 0.5 * 4) / (eventsN + 4);
      const reliable = eventsN >= minEvents && st.quotes >= minQuotes && transSamples >= 3;
      const weight = reliable ? Number(clamp(2 * shrunk, 0.5, 2.0).toFixed(3)) : 1;
      const tier = !reliable ? "UNRATED" : (shrunk >= 0.62 ? "LEADER" : (shrunk <= 0.40 ? "FOLLOWER" : "NEUTRAL"));
      const entry = {
        book: st.label, key: st.key, quotes: st.quotes, events: eventsN,
        transitions: transSamples, leadMoves: st.leadMoves, coMoves: st.coMoves, followMoves: st.followMoves,
        leadRate: leadRate === null ? null : Number(leadRate.toFixed(3)),
        followRate: followRate === null ? null : Number(followRate.toFixed(3)),
        closingMoves: st.closingMoves, closingAgree: st.closingAgree, closingDisagree: st.closingDisagree,
        closingAgreeRate: closingAgreeRate === null ? null : Number(closingAgreeRate.toFixed(3)),
        closingLeadRate: closingLeadRate === null ? null : Number(closingLeadRate.toFixed(3)),
        rawScore: Number(rawScore.toFixed(3)), shrunkScore: Number(shrunk.toFixed(3)),
        weight, tier, reliable
      };
      books.push(entry);
      weights[st.key] = weight;
      byKey[st.key] = entry;
    }
    books.sort((a, b) => (Number(b.reliable) - Number(a.reliable)) || (b.weight - a.weight) || (b.events - a.events) || a.book.localeCompare(b.book));
    return {
      schema: SCHEMA_LEADERSHIP,
      generatedAt: Date.now(),
      method: "snapshot-first-move + open-close-agreement, shrunk to 0.5",
      thresholds: { minEvents, minQuotes, moveThresholdProb, maxSnapshotGapMs, followWindowMs },
      eventCount: events.size,
      transitionCount: Math.max(transitions, books.reduce((s, b) => s + (Number(b.leadMoves) || 0), 0)),
      openCloseEventCount: openCloseEvents,
      reliableBooks: books.filter(b => b.reliable).length,
      weights, byBook: byKey, books
    };
  }

  function leadershipWeights(records, opts = {}) {
    return computeBookLeadership(records, opts).weights;
  }

  // Read-only open→close calibration drift paired to local archive events.
  // Groups mean signed probability drift (close − open) by book and by sport.
  function computeOpenCloseDrift(records, opts = {}) {
    const list = Array.isArray(records) ? records : [];
    const minEvents = Math.max(1, Math.floor(finite(opts.minEvents) ?? 1));
    const pairs = [];
    let openCloseEvents = 0;
    for (const rec of list) {
      if (!rec || typeof rec !== "object") continue;
      const sport = String(rec.sport || "").toLowerCase() || "other";
      const entries = [];
      const bookList = Array.isArray(rec.books) ? rec.books : [];
      for (const bk of bookList) {
        const name = String(bk?.book || bk?.providerName || bk?.bookName || bk?.name || rec.source || "");
        if (!isAttributedBook(name) || isLiveBookName(name)) continue;
        const openH = validOdds(bk.openHomeMl), openA = validOdds(bk.openAwayMl);
        const closeH = validOdds(bk.closeHomeMl), closeA = validOdds(bk.closeAwayMl);
        if (openH === null || openA === null || closeH === null || closeA === null) continue;
        const p0 = fairHome(openH, openA), p1 = fairHome(closeH, closeA);
        if (p0 === null || p1 === null) continue;
        entries.push({ book: bookIdentity(name).label, delta: p1 - p0 });
      }
      if (!entries.length && rec.open && rec.close) {
        const openH = validOdds(rec.open.homeMl), openA = validOdds(rec.open.awayMl);
        const closeH = validOdds(rec.close.homeMl), closeA = validOdds(rec.close.awayMl);
        if (openH !== null && openA !== null && closeH !== null && closeA !== null) {
          const p0 = fairHome(openH, openA), p1 = fairHome(closeH, closeA);
          if (p0 !== null && p1 !== null && isAttributedBook(rec.source) && !isLiveBookName(rec.source)) entries.push({ book: bookIdentity(rec.source).label, delta: p1 - p0 });
        }
      }
      if (!entries.length) continue;
      openCloseEvents++;
      for (const e of entries) pairs.push({ book: e.book, sport, delta: e.delta });
    }
    const summarize = (keyFn) => {
      const groups = new Map();
      for (const p of pairs) {
        const key = keyFn(p);
        if (!key) continue;
        if (!groups.has(key)) groups.set(key, { key, events: 0, sum: 0, sumAbs: 0, sumSq: 0 });
        const g = groups.get(key);
        g.events++;
        g.sum += p.delta;
        g.sumAbs += Math.abs(p.delta);
        g.sumSq += p.delta * p.delta;
      }
      return Array.from(groups.values())
        .filter(g => g.events >= minEvents)
        .map(g => {
          const mean = g.sum / g.events;
          const variance = Math.max(0, g.sumSq / g.events - mean * mean);
          return {
            events: g.events,
            meanDrift: Number(mean.toFixed(5)),
            meanAbsDrift: Number((g.sumAbs / g.events).toFixed(5)),
            sdDrift: Number(Math.sqrt(variance).toFixed(5))
          };
        });
    };
    const byBook = new Map();
    for (const p of pairs) {
      const k = normKey(p.book);
      if (!byBook.has(k)) byBook.set(k, { book: p.book, rows: [] });
      byBook.get(k).rows.push(p);
    }
    const bookRows = [];
    for (const { book, rows } of byBook.values()) {
      const n = rows.length;
      const sum = rows.reduce((a, r) => a + r.delta, 0);
      const sumAbs = rows.reduce((a, r) => a + Math.abs(r.delta), 0);
      bookRows.push({ book, events: n, meanDrift: Number((sum / n).toFixed(5)), meanAbsDrift: Number((sumAbs / n).toFixed(5)) });
    }
    bookRows.sort((a, b) => b.events - a.events || a.book.localeCompare(b.book));
    const sportSummaries = summarize(p => p.sport).map(s => ({ sport: s.key, ...s }));
    const sportKeys = Array.from(new Set(pairs.map(p => p.sport))).sort();
    const bySportBook = [];
    for (const sp of sportKeys) {
      for (const b of bookRows) {
        const rows = pairs.filter(p => p.sport === sp && p.book === b.book);
        if (rows.length < minEvents) continue;
        const sum = rows.reduce((a, r) => a + r.delta, 0);
        const sumAbs = rows.reduce((a, r) => a + Math.abs(r.delta), 0);
        bySportBook.push({ sport: sp, book: b.book, events: rows.length, meanDrift: Number((sum / rows.length).toFixed(5)), meanAbsDrift: Number((sumAbs / rows.length).toFixed(5)) });
      }
    }
    bySportBook.sort((a, b) => b.events - a.events || a.book.localeCompare(b.book));
    return {
      schema: "open-close-drift-v1",
      generatedAt: Date.now(),
      openCloseEvents,
      pairCount: pairs.length,
      byBook: bookRows,
      bySport: sportSummaries.map(s => ({ sport: s.sport, events: s.events, meanDrift: s.meanDrift, meanAbsDrift: s.meanAbsDrift })),
      bySportBook
    };
  }

  // ── Cross-market conflict detection ───────────────────────────────────
  const SD_SPREAD = { basketball: 11.5, football: 13.5, hockey: 2.4, baseball: 2.9, soccer: 1.45 };
  const TOTAL_RANGE = { basketball: [120, 340], football: [25, 100], hockey: [2.5, 20], baseball: [4, 25], soccer: [0.5, 8.5], tennis: [15, 70], mma: [0.5, 8] };
  const ML_SPREAD_MAX_DIFF = { basketball: 0.16, football: 0.16, hockey: 0.16, baseball: 0.16 };
  const BOOK_SPREAD_RANGE = { basketball: 3.5, football: 3.5, hockey: 1.5, baseball: 1.5, soccer: 1.5 };
  const BOOK_TOTAL_RANGE = { basketball: 4, football: 4, hockey: 1.5, baseball: 2, soccer: 1.5 };
  function normCdf(z) { return 0.5 * (1 + erf(z / Math.SQRT2)); }
  function erf(x) {
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * ax);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
    return sign * y;
  }

  function detectCrossMarketConflicts(game, opts = {}) {
    const g = game || {};
    if (Object.keys(g).length === 0) return { ok: true, conflictCount: 0, errorCount: 0, warnCount: 0, infos: [], conflicts: [], checked: false };
    const sport = String(g.sport || g.espnSport || "").toLowerCase();
    const conflicts = [];
    const add = (code, severity, message, market, detail = "") => {
      conflicts.push({ schema: SCHEMA_CONFLICT, code, severity, message, market, detail, gameId: g.id !== undefined && g.id !== null ? String(g.id) : null, league: String(g.league || "").toUpperCase() });
    };
    const homeMl = validOdds(g.homeMl ?? g.moneylineHome ?? g.homeOdds);
    const awayMl = validOdds(g.awayMl ?? g.moneylineAway ?? g.awayOdds);
    const drawMl = validOdds(g.drawMl ?? g.drawOdds);
    let spread = finite(g.homeSpread ?? g.spread);
    let total = finite(g.overUnder ?? g.total);
    let pMarketHome = null, pHold = null;
    const allBooks = Array.isArray(g.allOdds) ? g.allOdds : (Array.isArray(g.books) ? g.books : []);
    if (sport === "soccer") {
      // Fail closed for soccer 3-way: require all three legs, each from one
      // book and one timestamp, with a positive hold (implied sum > 1.0001).
      if (homeMl !== null && awayMl !== null && drawMl === null) {
        add("INCOMPLETE_THREE_WAY", "error", "Soccer 3-way moneyline is missing the draw leg — quote rejected", "moneyline");
      }
      for (const bk of allBooks) {
        if (!bk || typeof bk !== "object") continue;
        if (isLiveBookName(bk.book || bk.providerName || bk.bookName || bk.provider || bk.name || "")) continue;
        const h = validOdds(bk.homeMl ?? bk.homeOdds), a = validOdds(bk.awayMl ?? bk.awayOdds), d = validOdds(bk.drawMl ?? bk.drawOdds);
        if (h === null || a === null) continue;
        const bkName = String(bk.book || bk.providerName || bk.name || "book");
        if (d === null) { add("INCOMPLETE_THREE_WAY", "error", `${bkName} soccer 3-way quote is missing the draw leg — rejected`, "moneyline"); continue; }
        const times = [bk.homeSourceQuoteAt, bk.awaySourceQuoteAt, bk.drawSourceQuoteAt].filter(v => v !== undefined && v !== null);
        if (times.length >= 2 && new Set(times.map(Number)).size > 1) {
          add("MIXED_QUOTE_TIMESTAMP", "error", `${bkName} soccer legs have different quote timestamps — rejected`, "moneyline"); continue;
        }
        const s = implied(h) + implied(a) + implied(d);
        if (s < 1.0001) add("NEGATIVE_HOLD", "error", `${bkName} soccer 3-way hold is negative (${((s - 1) * 100).toFixed(2)}%) — quote rejected`, "moneyline");
      }
    }
    if (homeMl !== null && awayMl !== null) {
      const pH = implied(homeMl), pA = implied(awayMl), pD = drawMl !== null ? implied(drawMl) : null;
      const isSoccer3Way = sport === "soccer";
      const sum = pH + pA + (pD || 0);
      pHold = sum - 1;
      if (isSoccer3Way && pD === null) {
        // Missing draw leg was already flagged above; do not grade this quote.
      } else if (sum < (isSoccer3Way ? 1.0001 : 0.99)) {
        add("NEGATIVE_HOLD", "error", `${isSoccer3Way ? "Soccer 3-way" : "Two-way"} hold is negative (${(pHold * 100).toFixed(1)}%) — quotes are un-synchronized or arbitrage — rejected`, "moneyline");
      } else if (pHold > 0.15) add("HIGH_HOLD", "warn", `Moneyline hold is high (${(pHold * 100).toFixed(1)}%) — wide or stale market`, "moneyline");
      if (!(isSoccer3Way && (pD === null || sum < 1.0001))) {
        const nv = (pD !== null && sport === "soccer") ? (_BM && _BM.noVigMultiWay ? _BM.noVigMultiWay([awayMl, drawMl, homeMl]) : null) : standardNoVig([homeMl, awayMl]);
        // Two-way standardNoVig returns [home, away]; soccer 3-way was ordered [away, draw, home].
        if (Array.isArray(nv) && nv.length >= 2) pMarketHome = (pD !== null && sport === "soccer") ? nv[nv.length - 1] : nv[0];
      }
    }
    if (total !== null) {
      if (total <= 0) { add("TOTAL_NONPOSITIVE", "error", `Total line ${total} is not positive`, "total"); }
      else if (TOTAL_RANGE[sport] && (total < TOTAL_RANGE[sport][0] || total > TOTAL_RANGE[sport][1])) {
        add("TOTAL_RANGE", "warn", `Total ${total} is outside the plausible ${sport} range ${TOTAL_RANGE[sport][0]}–${TOTAL_RANGE[sport][1]}`, "total");
      }
    }
    if (total !== null && total > 0 && spread !== null) {
      if (total <= Math.abs(spread)) add("TEAM_TOTAL_IMPOSSIBLE", "error", `Total ${total} cannot cover a ${Math.abs(spread)}-point spread (implied team total ≤ 0)`, "spread-total");
      else {
        const homeTotal = (total - spread) / 2;
        const awayTotal = (total + spread) / 2;
        if (homeTotal <= 0 || awayTotal <= 0) add("TEAM_TOTAL_IMPOSSIBLE", "error", `Implied team totals are invalid (home ${homeTotal.toFixed(1)}, away ${awayTotal.toFixed(1)})`, "spread-total");
      }
    }
    if (pMarketHome !== null && spread !== null && SD_SPREAD[sport] && sport !== "soccer") {
      const pSpread = normCdf((-spread) / SD_SPREAD[sport]);
      const diff = Math.abs(pSpread - pMarketHome);
      const maxDiff = ML_SPREAD_MAX_DIFF[sport] || 0.16;
      if (diff > maxDiff) {
        add("ML_SPREAD_MISMATCH", "warn", `Moneyline implies ${(pMarketHome * 100).toFixed(1)}% home win but spread ${spread > 0 ? "+" : ""}${spread} implies ${(pSpread * 100).toFixed(1)}% (gap ${(diff * 100).toFixed(1)} pts)`, "moneyline-spread");
      }
    }
    // Multi-book dispersion when per-book lines are attached.
          if (allBooks.length >= 2) {
      const spreads = [], totals = [], probs = [];
      for (const bk of allBooks) {
        if (!bk || typeof bk !== "object") continue;
        if (isLiveBookName(bk.book || bk.providerName || bk.bookName || bk.provider || bk.name || "")) continue;
        const s = finite(bk.spread ?? bk.homeSpread);
        if (s !== null) spreads.push(s);
        const t = finite(bk.total ?? bk.overUnder);
        if (t !== null && t > 0) totals.push(t);
        const hMl = validOdds(bk.homeMl ?? bk.homeOdds), aMl = validOdds(bk.awayMl ?? bk.awayOdds);
        if (hMl !== null && aMl !== null) {
          const ph = implied(hMl), pa = implied(aMl);
          if (ph + pa >= 0.95 && ph + pa <= 1.4) probs.push(ph / (ph + pa));
        }
      }
      if (spreads.length >= 2) {
        const range = Math.max(...spreads) - Math.min(...spreads);
        if (range > (BOOK_SPREAD_RANGE[sport] || 2)) add("BOOK_SPREAD_SPLIT", "warn", `Book spreads differ by ${range} points (${Math.min(...spreads)} to ${Math.max(...spreads)})`, "spread");
      }
      if (totals.length >= 2) {
        const range = Math.max(...totals) - Math.min(...totals);
        if (range > (BOOK_TOTAL_RANGE[sport] || 2)) add("BOOK_TOTAL_SPLIT", "warn", `Book totals differ by ${range} points (${Math.min(...totals)} to ${Math.max(...totals)})`, "total");
      }
      if (probs.length >= 2) {
        const range = Math.max(...probs) - Math.min(...probs);
        if (range > 0.15) add("BOOK_ML_DISAGREEMENT", "warn", `No-vig home probability spans ${(range * 100).toFixed(1)} pts across books`, "moneyline");
      }
    }
    if (opts.reportStale !== false) {
      const tsRaw = g.sourceQuoteAt ?? g.quoteTs ?? g.lastUpdated ?? null;
      const ts = typeof tsRaw === "number" ? (tsRaw < 1e12 ? tsRaw * 1000 : tsRaw) : (tsRaw ? Date.parse(String(tsRaw)) : null);
      const now = finite(opts.nowMs) ?? Date.now();
      const staleMs = Math.max(60000, finite(opts.staleMs) ?? 30 * 60 * 1000);
      if (ts !== null && Number.isFinite(ts) && now - ts > staleMs) {
        add("STALE_QUOTE", "info", `Quote age ${Math.round((now - ts) / 60000)} min exceeds ${Math.round(staleMs / 60000)} min`, "quote-freshness");
      }
    }
    const errorCount = conflicts.filter(c => c.severity === "error").length;
    const warnCount = conflicts.filter(c => c.severity === "warn").length;
    const infos = conflicts.filter(c => c.severity === "info");
    return { ok: errorCount === 0 && warnCount === 0, conflictCount: conflicts.length, errorCount, warnCount, infoCount: infos.length, conflicts, checked: true };
  }

  function normalizePropLine(p) {
    return finite(p.line ?? p.propLine ?? p.target ?? p.value);
  }
  function normalizePropOdds(p) {
    return { over: validOdds(p.overOdds ?? p.oddsOver ?? p.overPrice), under: validOdds(p.underOdds ?? p.oddsUnder ?? p.underPrice) };
  }

  function detectPropConflicts(props, opts = {}) {
    const list = Array.isArray(props) ? props : [];
    const conflicts = [];
    const byGroup = new Map();
    const maxHold = finite(opts.maxHold) ?? 0.20;
    let checked = 0;
    for (const p of list) {
      if (!p || typeof p !== "object") continue;
      const player = String(p.player || p.playerName || p.name || "").trim();
      const market = String(p.market || p.statType || p.propType || p.stat || "").trim().toUpperCase();
      const line = normalizePropLine(p);
      if (!player || !market) continue;
      const oddsPre = normalizePropOdds(p);
      const oneSided = (oddsPre.over === null) !== (oddsPre.under === null);
      const display = String(p.lineDisplay || "");
      const wager = String(p.allowedWagerTypes || "").toLowerCase();
      // One-sided alt/milestone lines are not evaluated and must not create
      // false cross-book duplicate warnings.
      if (oneSided && (/\+$/.test(display) || /milestone/i.test(market) || wager === "over")) continue;
      const sport = String(p.sport || "").toLowerCase();
      const groupKey = `${sport}|${player.toLowerCase()}|${market}|${line}`;
      if (!byGroup.has(groupKey)) byGroup.set(groupKey, { sport, player, market, entries: [] });
      const odds = normalizePropOdds(p);
      byGroup.get(groupKey).entries.push({
        player, market, sport, line, overOdds: odds.over, underOdds: odds.under,
        book: String(p.sportsbook || p.book || p.bookName || p.providerName || ""), id: p.id ?? null,
        league: String(p.league || "").toUpperCase(), gameId: p.gameId ?? null, matchup: p.matchup || ""
      });
      checked++;
    }
    for (const grp of byGroup.values()) {
      const lines = grp.entries.map(e => e.line).filter(v => v !== null);
      if (lines.length >= 2) {
        const min = Math.min(...lines), max = Math.max(...lines);
        const med = median(lines);
        const tolerance = Math.max(1, Math.abs(med || 0) * 0.12);
        if (max - min > tolerance) {
          conflicts.push({
            schema: SCHEMA_CONFLICT, code: "PROP_LINE_SPLIT", severity: "warn",
            message: `${grp.player} ${grp.market} lines differ by ${(max - min).toFixed(1)} (${min} to ${max}) across books`,
            market: grp.market, detail: playerKey(grp), player: grp.player, propMarket: grp.market, league: grp.entries[0].league || "",
            gameId: grp.entries[0].gameId !== null && grp.entries[0].gameId !== undefined ? String(grp.entries[0].gameId) : null
          });
        }
      }
      // Duplicate lines for the same book (conflicting quotes inside one book).
      const byBook = new Map();
      for (const e of grp.entries) {
        if (e.line === null || !e.book) continue;
        const k = normKey(e.book);
        if (!byBook.has(k)) byBook.set(k, []);
        byBook.get(k).push(e);
      }
      for (const [bk, entries] of byBook.entries()) {
        const ls = entries.map(e => e.line);
        if (ls.length >= 2 && Math.max(...ls) - Math.min(...ls) > 0.5) {
          conflicts.push({
            schema: SCHEMA_CONFLICT, code: "PROP_BOOK_DUPLICATE", severity: "warn",
            message: `${grp.player} ${grp.market}: ${bk} has conflicting lines ${Math.min(...ls)} and ${Math.max(...ls)}`,
            market: grp.market, detail: playerKey(grp), player: grp.player, propMarket: grp.market, league: entries[0].league || "",
            gameId: entries[0].gameId !== null && entries[0].gameId !== undefined ? String(entries[0].gameId) : null
          });
        }
      }
      // Over/under hold sanity per quote.
      for (const e of grp.entries) {
        if (e.overOdds === null || e.underOdds === null) continue;
        const sum = implied(e.overOdds) + implied(e.underOdds);
        const hold = sum - 1;
        if (sum < 0.98) {
          conflicts.push({
            schema: SCHEMA_CONFLICT, code: "PROP_NEGATIVE_HOLD", severity: "error",
            message: `${grp.player} ${grp.market} ${e.book || "quote"} has negative hold (${(hold * 100).toFixed(1)}%) — un-synchronized over/under`,
            market: "prop", detail: playerKey(grp), player: grp.player, propMarket: grp.market, league: e.league,
            gameId: e.gameId !== null && e.gameId !== undefined ? String(e.gameId) : null
          });
        } else if (hold > maxHold) {
          conflicts.push({
            schema: SCHEMA_CONFLICT, code: "PROP_HIGH_HOLD", severity: "warn",
            message: `${grp.player} ${grp.market} ${e.book || "quote"} hold is high (${(hold * 100).toFixed(1)}%)`,
            market: "prop", detail: playerKey(grp), player: grp.player, propMarket: grp.market, league: e.league,
            gameId: e.gameId !== null && e.gameId !== undefined ? String(e.gameId) : null
          });
        }
      }
    }
    const errorCount = conflicts.filter(c => c.severity === "error").length;
    const warnCount = conflicts.filter(c => c.severity === "warn").length;
    return { ok: errorCount === 0 && warnCount === 0, conflictCount: conflicts.length, errorCount, warnCount, infoCount: 0, conflicts, checked: checked > 0 };
  }
  function playerKey(grp) { return `${grp.player}|${grp.market}`; }

  function buildCrossMarketReport(games, props, opts = {}) {
    const gameList = Array.isArray(games) ? games : [];
    const propList = Array.isArray(props) ? props : [];
    const conflicts = [];
    let gamesChecked = 0;
    for (const g of gameList) {
      if (!g || typeof g !== "object") continue;
      if (opts.includeCompleted !== true && (g.completed === true || String(g.status || "").toUpperCase() === "FINAL")) continue;
      const res = detectCrossMarketConflicts(g, opts);
      if (res.checked) gamesChecked++;
      for (const c of res.conflicts) {
        conflicts.push({
          ...c,
          matchup: String(g.matchup || `${g.awayTeam || g.away || "Away"} @ ${g.homeTeam || g.home || "Home"}`),
          league: String(g.league || c.league || "").toUpperCase(),
          sport: String(g.sport || g.espnSport || "")
        });
      }
    }
    const propRes = detectPropConflicts(propList, opts);
    const propsChecked = propRes.checked ? propList.length : 0;
    for (const c of propRes.conflicts) conflicts.push(c);
    const severityRank = { error: 0, warn: 1, info: 2 };
    conflicts.sort((a, b) => (severityRank[a.severity] ?? 3) - (severityRank[b.severity] ?? 3) || String(a.code).localeCompare(String(b.code)));
    const errorCount = conflicts.filter(c => c.severity === "error").length;
    const warnCount = conflicts.filter(c => c.severity === "warn").length;
    return {
      schema: "cross-market-report-v1",
      generatedAt: Date.now(),
      gamesChecked,
      propsChecked,
      conflicts,
      conflictCount: conflicts.length,
      errorCount,
      warnCount,
      infoCount: conflicts.length - errorCount - warnCount,
      ok: errorCount === 0 && warnCount === 0,
      note: "Heuristic consistency checks; flags are review cues, not proof of error or arbitrage."
    };
  }

  // expose helper
  return Object.freeze({
    normKey,
    isAttributedBook,
    isLiveBookName,
    implied,
    standardNoVig,
    powerNoVig,
    solveGroupPowerK,
    fitDevigProfile,
    lookupDevigGroup,
    empiricalNoVig,
    refreshActiveProfile,
    setActiveProfile,
    getActiveProfile,
    setActiveLeadership,
    getActiveLeadership,
    clearActive,
    bookWeightFor,
    computeBookLeadership,
    leadershipWeights,
    computeOpenCloseDrift,
    detectCrossMarketConflicts,
    detectPropConflicts,
    canonicalLeagueKey,
    buildCrossMarketReport,
    constants: { SD_SPREAD, TOTAL_RANGE, ML_SPREAD_MAX_DIFF, BOOK_SPREAD_RANGE, BOOK_TOTAL_RANGE }
  });
});
