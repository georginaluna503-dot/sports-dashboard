/* ═══════════════════════════════════════════════════════════════════════
 * stats-utils.js — Shared Statistics, Odds & Inference Helpers (UMD)
 *
 * Developer Notes:
 * - Single source of truth for small pure helpers duplicated across the
 *   intelligence, backtest, calibration and risk modules.
 * - No DOM, no network, no engine state.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.StatsUtils = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const Z95 = 1.959963984540054;
  const T95 = [
    12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228,
    2.201, 2.179, 2.160, 2.145, 2.131, 2.120, 2.110, 2.101, 2.093, 2.086,
    2.080, 2.074, 2.069, 2.064, 2.060, 2.056, 2.052, 2.048, 2.045, 2.042
  ];

  // EngineMath loads after StatsUtils in the browser, so resolve it lazily.
  let _engineMath = null;
  function getEngineMath() {
    if (!_engineMath) {
      _engineMath = (typeof globalThis !== "undefined" && globalThis.EngineMath)
        || (typeof window !== "undefined" && window.EngineMath)
        || (typeof require === "function" ? require("./engine-math.js") : null);
    }
    return _engineMath;
  }

  function clamp(v, lo, hi) {
    const math = getEngineMath();
    return math ? math.clamp(v, lo, hi) : (v < lo ? lo : v > hi ? hi : v);
  }

  function rotr32(x, n) { return (x >>> n) | (x << (32 - n)); }

  /** Coerce to a finite number. Null, undefined, empty string and booleans become null. */
  function finite(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function hasNum(v) {
    const math = getEngineMath();
    if (math) return math.hasNum(v);
    return v != null && v !== "" && Number.isFinite(Number(v));
  }

  function clampProb(p, lo = 0.0015, hi = 0.9985) {
    const n = finite(p);
    return n === null ? 0.5 : clamp(n, lo, hi);
  }

  function logit(p) {
    const c = clampProb(p);
    const math = getEngineMath();
    return math ? math.safeLogit(c) : Math.log(c / (1 - c));
  }
  function sigmoid(z) {
    const n = finite(z);
    if (n === null) return 0.5;
    return clampProb(1 / (1 + Math.exp(-clamp(n, -30, 30))));
  }

  function normKey(s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }

  function impliedProb(odds) {
    const n = finite(odds);
    if (n === null || n === 0) return null;
    return n > 0 ? 100 / (n + 100) : Math.abs(n) / (Math.abs(n) + 100);
  }

  function validAmericanOdds(odds) {
    const n = finite(odds);
    return n !== null && n !== 0 && Math.abs(n) >= 100;
  }

  function validOdds(v) {
    const n = finite(v);
    return n !== null && Math.abs(n) >= 100 ? n : null;
  }

  function validImpliedProb(odds) {
    const n = validOdds(odds);
    return n === null ? null : impliedProb(n);
  }

  function resolveCacheTtlForUrl(url, fallbackTtlMs, dataSettings, shortTtlMs = 30000) {
    if (Number.isFinite(fallbackTtlMs) && fallbackTtlMs !== shortTtlMs) return fallbackTtlMs;
    const u = String(url || "").toLowerCase();
    const userTtlMin = Number(dataSettings?.cacheTtlMin);
    const slowTtl = Number.isFinite(userTtlMin) && userTtlMin > 0 ? Math.min(1800000, userTtlMin * 60000) : 1800000;
    if (u.includes("/injuries") || u.includes("/standings") || u.includes("/teams")) return slowTtl;
    if (u.includes("/gamelog") || u.includes("/athlete") || u.includes("/roster")) return 600000;
    if (u.includes("/odds") || u.includes("prizepicks") || u.includes("betbetter")) return 90000;
    if (u.includes("/scoreboard") || u.includes("/summary")) return 25000;
    return fallbackTtlMs || shortTtlMs;
  }

  function decimalFromAmerican(odds) {
    const n = finite(odds);
    if (n === null || n === 0) return null;
    return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
  }

  function americanFromProb(p) {
    const c = clampProb(p);
    return c >= 0.5 ? Math.round((-100 * c) / (1 - c)) : Math.round((100 * (1 - c)) / c);
  }

  function blendLogit(marketProb, modelProb, weight = 0.15) {
    const pM = clampProb(marketProb);
    const pMod = finite(modelProb);
    if (pMod === null) return pM;
    const w = clamp(finite(weight) ?? 0.15, 0, 1);
    if (w === 0) return pM;
    if (w === 1) return clampProb(pMod);
    return clampProb(1 / (1 + Math.exp(-((1 - w) * logit(pM) + w * logit(pMod)))));
  }

  function brier(y, p) { const c = clampProb(p); return (c - y) * (c - y); }
  function logLoss(y, p) { const c = clampProb(p); return -(y * Math.log(c) + (1 - y) * Math.log(1 - c)); }

  function ece(predictions, outcomes, bins = 10) {
    const preds = Array.isArray(predictions) ? predictions : [];
    const ys = Array.isArray(outcomes) ? outcomes : [];
    if (!preds.length || preds.length !== ys.length) return null;
    const nBins = Math.max(1, Math.floor(bins) || 10);
    const acc = Array.from({ length: nBins }, () => ({ n: 0, p: 0, y: 0 }));
    for (let i = 0; i < preds.length; i++) {
      const b = acc[Math.min(nBins - 1, Math.floor(clampProb(preds[i]) * nBins))];
      b.n++; b.p += clampProb(preds[i]); b.y += ys[i];
    }
    let out = 0;
    for (const b of acc) if (b.n > 0) out += (b.n / preds.length) * Math.abs(b.p / b.n - b.y / b.n);
    return Number(out.toFixed(4));
  }

  function mean(values) {
    const arr = (Array.isArray(values) ? values : []).map(finite).filter(v => v !== null);
    return arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null;
  }

  function tCritical95(df) {
    const d = Math.floor(Number(df));
    if (!Number.isFinite(d) || d < 1) return Z95;
    return d <= 30 ? T95[d - 1] : Z95;
  }

  function wilsonInterval(successes, n, z = Z95) {
    const k = finite(successes), count = finite(n);
    if (k === null || count === null || count <= 0) return null;
    const zz = finite(z) ?? Z95;
    const kc = clamp(k, 0, count), p = kc / count, z2 = zz * zz;
    const denom = 1 + z2 / count;
    const center = (p + z2 / (2 * count)) / denom;
    const half = (zz / denom) * Math.sqrt((p * (1 - p)) / count + z2 / (4 * count * count));
    const low = clamp(center - half, 0, 1), high = clamp(center + half, 0, 1);
    return { p, low, high, halfWidth: (high - low) / 2, n: count, z: zz, method: "wilson" };
  }

  function proportionBand(p, n, z = Z95) {
    const prob = finite(p), count = finite(n);
    if (prob === null || count === null || count <= 0) return null;
    const pc = clamp(prob, 0, 1);
    const w = wilsonInterval(pc * count, count, z);
    return w ? { ...w, p: pc } : null;
  }

  function meanCi95(values, z = Z95) {
    const arr = (Array.isArray(values) ? values : []).map(finite).filter(v => v !== null);
    const n = arr.length;
    if (!n) return { mean: null, sd: null, se: null, low: null, high: null, halfWidth: null, n: 0, critical: null, method: "t" };
    const m = arr.reduce((s, v) => s + v, 0) / n;
    if (n < 2) return { mean: m, sd: null, se: null, low: null, high: null, halfWidth: null, n, critical: null, method: "t" };
    let ss = 0;
    for (const v of arr) ss += (v - m) * (v - m);
    const sd = Math.sqrt(ss / (n - 1));
    const se = sd / Math.sqrt(n);
    const crit = n <= 31 ? tCritical95(n - 1) : (finite(z) ?? Z95);
    const half = crit * se;
    return { mean: m, sd, se, low: m - half, high: m + half, halfWidth: half, n, critical: crit, method: "t" };
  }

  function normalCdf(z) {
    const x = finite(z);
    if (x === null) return 0.5;
    return 0.5 * (1 + Math.tanh(Math.sqrt(2 / Math.PI) * (x + 0.044715 * x * x * x)));
  }

  /** Abramowitz-Stegun normal CDF used by t-test p-values in backtest modules. */
  function normalCdfPrecise(z) {
    const math = getEngineMath();
    if (math && typeof math.normalCdfPrecise === "function") return math.normalCdfPrecise(z);
    const az = Math.abs(z), t = 1 / (1 + 0.2316419 * az);
    const p = 0.3989422804014327 * Math.exp(-0.5 * z * z) * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return z >= 0 ? 1 - p : p;
  }

  function normalInv(p) {
    const target = clamp(finite(p) ?? 0.5, 1e-9, 1 - 1e-9);
    let lo = -8, hi = 8;
    for (let i = 0; i < 60; i++) {
      const mid = 0.5 * (lo + hi);
      if (normalCdf(mid) < target) lo = mid; else hi = mid;
    }
    return 0.5 * (lo + hi);
  }

  function signedPct(v, digits = 1) {
    const n = finite(v);
    if (n === null) return "—";
    return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`;
  }

  /** Paired mean difference CI (t-based) for per-observation paired losses. */
  function pairedDiffCi(diffs, opts = {}) {
    const ci = meanCi95(diffs);
    const alpha = clamp(finite(opts.alpha) ?? 0.05, 0.01, 0.2);
    const crit = ci.n > 31 ? normalInv(1 - alpha / 2) : (ci.critical || Z95);
    const low = ci.mean === null || ci.se === null ? null : ci.mean - crit * ci.se;
    const high = ci.mean === null || ci.se === null ? null : ci.mean + crit * ci.se;
    const z = ci.se && ci.se > 1e-12 ? ci.mean / ci.se : null;
    const pValue = z === null ? null : Number(clamp(2 * (1 - normalCdf(Math.abs(z))), 0, 1).toFixed(5));
    return {
      n: ci.n, mean: ci.mean === null ? null : Number(ci.mean.toFixed(6)),
      se: ci.se === null ? null : Number(ci.se.toFixed(6)),
      low: low === null ? null : Number(low.toFixed(6)),
      high: high === null ? null : Number(high.toFixed(6)),
      ci95: low === null || high === null ? [null, null] : [
        Number(low.toFixed(6)),
        Number(high.toFixed(6))
      ],
      tStat: z === null ? null : Number(z.toFixed(4)),
      pValue,
      method: "paired-t"
    };
  }

  /**
   * Statistical-power sample gate. `targetEffect` is the smallest effect the
   * test must detect (same units as `sd`, e.g. ROI fraction or Brier points).
   * Returns required n for `power` (default 0.8) at two-sided `alpha`.
   */
  function powerGate({ n, sd, targetEffect, alpha = 0.05, power = 0.8, minN = 0 } = {}) {
    const count = Math.max(0, Math.floor(finite(n) ?? 0));
    const sdVal = finite(sd);
    const eff = Math.abs(finite(targetEffect) ?? 0);
    const a = clamp(finite(alpha) ?? 0.05, 0.005, 0.25);
    const pw = clamp(finite(power) ?? 0.8, 0.5, 0.99);
    const zA = normalInv(1 - a / 2), zP = normalInv(pw);
    let requiredN = null;
    if (sdVal !== null && sdVal > 1e-12 && eff > 0) {
      requiredN = Math.max(1, Math.ceil(Math.pow(((zA + zP) * sdVal) / eff, 2)));
    }
    const floorN = Math.max(0, Math.floor(finite(minN) ?? 0));
    if (requiredN !== null) requiredN = Math.max(requiredN, floorN);
    const mde = count > 0 && sdVal !== null ? (zA + zP) * sdVal / Math.sqrt(count) : null;
    const passed = requiredN === null ? (count >= floorN && floorN > 0) : (count >= requiredN);
    return {
      n: count,
      sd: sdVal,
      targetEffect: eff || null,
      alpha: a,
      power: pw,
      requiredN,
      mde: mde === null ? null : Number(mde.toFixed(6)),
      passed,
      label: passed ? "POWERED" : "UNDERPOWERED",
      text: requiredN === null
        ? `${passed ? "POWERED" : "UNDERPOWERED"} (n=${count}, variance unavailable)`
        : `${passed ? "POWERED" : "UNDERPOWERED"} (n=${count}/${requiredN} for ${(eff * 100).toFixed(2)}pp at ${Math.round(pw * 100)}% power)`
    };
  }

  /** Ranked probability score for ordered 3-way outcomes [home, draw, away]. */
  function rps3(probs, outcomeIdx) {
    if (!Array.isArray(probs) || probs.length !== 3) return null;
    const p = probs.map(v => clamp(finite(v) ?? 0, 0, 1));
    const sum = p[0] + p[1] + p[2];
    if (!(sum > 0)) return null;
    const q = p.map(v => v / sum);
    const o = [0, 0, 0];
    if (outcomeIdx === 0 || outcomeIdx === 1 || outcomeIdx === 2) o[outcomeIdx] = 1;
    else return null;
    const cumP0 = q[0], cumO0 = o[0];
    const cumP1 = q[0] + q[1], cumO1 = o[0] + o[1];
    return 0.5 * ((cumP0 - cumO0) ** 2 + (cumP1 - cumO1) ** 2);
  }

  function seededRng(seed) {
    let s = (Number(seed) >>> 0) || 1;
    return function() {
      s += 0x6D2B79F5;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function percentile(sortedValues, p) {
    const arr = Array.isArray(sortedValues) ? sortedValues : [];
    if (!arr.length) return null;
    const x = (arr.length - 1) * clamp(finite(p) ?? 0.5, 0, 1);
    const lo = Math.floor(x), hi = Math.ceil(x);
    return arr[lo] + (arr[hi] - arr[lo]) * (x - lo);
  }

  // Shared BetBetter scope + active date/status filter. The tab and the Data
  // Providers counts both call this so predictions and game rows agree.
  function betBetterPredictionsInScope(preds, state, games) {
    const list = Array.isArray(preds) ? preds : [];
    const st = state && typeof state === "object" ? state : {};
    const gameList = Array.isArray(games) ? games : (Array.isArray(st.scores) ? st.scores : []);
    const sportCat = st.sportCat || "all";
    const leagueFilter = String(st.leagueFilter || "ALL").toUpperCase();
    const now = finite(st.__nowMs) ?? Date.now();
    const key = (v) => String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "").trim();
    const sameTeam = (a, b) => { const x = key(a), y = key(b); return Boolean(x && y) && (x === y || (x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x)))); };
    // Pre-index the slate once by normalized team key so each prediction is O(1)
    // instead of scanning all games (O(preds x games)).
    const byTeam = new Map();
    for (const g of gameList) {
      if (!g) continue;
      for (const nm of [g.homeFull, g.home, g.awayFull, g.away]) {
        const k = key(nm);
        if (k && !byTeam.has(k)) byTeam.set(k, []);
        if (k) byTeam.get(k).push(g);
      }
    }
    const teamKeys = Array.from(byTeam.keys());
    const gamesForTeam = (name) => {
      const k = key(name);
      if (!k) return [];
      if (byTeam.has(k)) return byTeam.get(k);
      const hits = [];
      for (const tk of teamKeys) if (sameTeam(tk, k)) hits.push(...byTeam.get(tk));
      return hits;
    };
    return list.filter((p) => {
      if (!p || typeof p !== "object") return false;
      if (sportCat !== "all" && p.sportCat !== sportCat) return false;
      if (leagueFilter !== "ALL" && String(p.league || "").toUpperCase() !== leagueFilter) return false;
      const away = p.away || p.away_team || p.visitor || "";
      const home = p.home || p.home_team || "";
      const candidates = [...gamesForTeam(home), ...gamesForTeam(away)];
      const linked = candidates.find(g => g && (g.sport === p.sportCat || g.sportCat === p.sportCat));
      if (linked) {
        const stt = String(linked.statusState || linked.status || "").toLowerCase();
        if (linked.completed === true || stt === "post" || /\b(final|completed)\b/.test(stt)) return false;
      }
      const tsRaw = finite(p.startTimestamp ?? p.startTime ?? p.commence_time);
      const startMs = tsRaw !== null ? (tsRaw < 1e12 ? tsRaw * 1000 : tsRaw) : Date.parse(String(p.startTime || p.commence_time || p.date || p.game_time || ""));
      if (!linked && Number.isFinite(startMs) && startMs > 0 && startMs < now - 6 * 3600 * 1000) return false;
      return true;
    });
  }

  // One shared sharp health verdict for the terminal log and Data Providers.
  function computeSharpHealth(input) {
    const opts = input && typeof input === "object" ? input : {};
    const worker = opts.worker && typeof opts.worker === "object" ? opts.worker : null;
    const events = Array.isArray(opts.events) ? opts.events : [];
    const now = finite(opts.nowMs) ?? Date.now();
    const freshMs = finite(opts.freshMs) ?? 300000;
    const fresh = Number.isFinite(Number(opts.freshCount))
      ? Math.max(0, Number(opts.freshCount))
      : events.filter((e) => { const ts = Number(e?.latest?.sourceQuoteAt ?? e?.sourceQuoteAt); return Number.isFinite(ts) && ts > 0 && (now - ts) <= freshMs; }).length;
    const transitions = Number.isFinite(Number(opts.transitionCount))
      ? Math.max(0, Number(opts.transitionCount))
      : events.reduce((n, e) => n + Math.max(0, (Number(e?.snapshots) || 1) - 1), 0);
    const quoteTsList = events.map((e) => Number(e?.latest?.sourceQuoteAt ?? e?.sourceQuoteAt)).filter((ts) => Number.isFinite(ts) && ts > 0).map((ts) => (ts < 1e12 ? ts * 1000 : ts));
    const oldestQuoteTs = quoteTsList.length ? Math.min(...quoteTsList) : null;
    const newestQuoteTs = quoteTsList.length ? Math.max(...quoteTsList) : null;
    const oldestQuoteAgeMin = oldestQuoteTs === null ? null : Math.round((now - oldestQuoteTs) / 60000);
    const newestQuoteAgeMin = newestQuoteTs === null ? null : Math.round((now - newestQuoteTs) / 60000);
    const reasons = [];
    const feedStatus = String(opts.feedStatus || "").toLowerCase();
    if (feedStatus === "error" || feedStatus === "warn") reasons.push(`feed ${feedStatus}`);
    if (worker && worker.ok === false) reasons.push("Worker unavailable");
    const d1 = worker && worker.d1 && typeof worker.d1 === "object" ? worker.d1 : null;
    if (d1 && d1.ok === false) reasons.push("D1 unavailable");
    const d1Run = d1 ? d1.lastRun : (worker && worker.lastRun);
    if (d1Run && d1Run.ok === false) reasons.push("D1 last run failed");
    if (opts.checkEmpty !== false && events.length === 0) reasons.push("0 events");
    if (fresh === 0) reasons.push("0 fresh quotes");
    const status = feedStatus === "error" ? "error" : (reasons.length ? "warn" : "ok");
    // One clean degraded-mode label for the badge; keep the full list in details.
    const details = reasons.slice();
    const cleanReasons = reasons.length ? [`Sharp feed degraded${fresh === 0 ? " · no fresh quotes" : ""}`] : [];
    return { status, code: status.toUpperCase(), degraded: status !== "ok", freshCount: fresh, eventCount: events.length, transitions, reasons: cleanReasons, details, oldestQuoteTs, newestQuoteTs, oldestQuoteAgeMin, newestQuoteAgeMin };
  }

  // ── Shared player props summary ───────────────────────────────────────
  // One freshness cutoff shared by badge, blocked bucket and verdict.
  // Keep in sync with PROP_STALE_QUOTE_MAX_MIN in engine-props.js.
  const PROP_STALE_QUOTE_MAX_MIN = 120;
  function isStaleQuoteBlocked(p) {
    if (!p || typeof p !== "object") return false;
    const rawAge = p.quoteAgeExactMin !== undefined && p.quoteAgeExactMin !== null && p.quoteAgeExactMin !== ""
      ? p.quoteAgeExactMin
      : (p.quoteAgeMin !== undefined && p.quoteAgeMin !== null && p.quoteAgeMin !== "" ? p.quoteAgeMin : p.quoteAgeMinutes);
    const age = Number(rawAge);
    if (Number.isFinite(age)) return age < 0 || age > PROP_STALE_QUOTE_MAX_MIN;
    if (typeof p.staleQuoteBlocked === "boolean") return p.staleQuoteBlocked;
    return p.weakStaleQuote === true || isFutureQuote(p) || (p.weakEv === true && /stale|quote/i.test(String(p.evQualityLabel || "")));
  }
  function validPropPrice(v) {
    return v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0;
  }
  function propBlockReasons(p) {
    if (!p || typeof p !== "object") return [];
    if (p.tierPlayable === true && p.tierBlocked === false) return [];
    if (Array.isArray(p.blockReasons) && p.blockReasons.length) return p.blockReasons.map(String).filter(Boolean);
    if (p.skippedOneSided) return ["One-sided alt/milestone (no milestone model)"];
    const out = [];
    if (p.isOut) out.push("Player out");
    if (p.missingModelData) out.push("Missing model data");
    const hasO = validPropPrice(p.overOdds), hasU = validPropPrice(p.underOdds);
    if (!hasO && !hasU) out.push("No two-sided price");
    const label = String(p.evQualityLabel || "");
    const books = Number(p.propBookCount || 1);
    const weakSingle = p.weakSingleBook === true || (p.weakEv === true && books < 2 && !/stale|quote/i.test(label)) || (p.weakEv === true && /single book/i.test(label));
    if (weakSingle) out.push("Single book");
    const weakStale = isStaleQuoteBlocked(p) || (p.weakEv === true && /stale|quote/i.test(label)) || (p.weakEv === true && p.quoteAgeMin === null && !weakSingle);
    if (weakStale) out.push("Stale quote");
    if (p.hasSharpAnchor === false) out.push("No sharp anchor");
    // Edge reasons need a price to compare against. Rows with NO PRICE skip
    // the edge check (same rule as engine-props.js).
    const hasPrice = (hasO || hasU) && String(p.playRec || "") !== "NO PRICE";
    if (p.signal === "PASS" && !p.isOut && !p.missingModelData && hasPrice) {
      const ev = hasNum(p.evPct) ? Number(p.evPct) : null;
      if (ev !== null && ev < 1.5) out.push("Edge below threshold");
      else if (ev === null) out.push("No edge");
    }
    return Array.from(new Set(out));
  }
  // One signal enum drives the action pill: PAPER OVER / PAPER UNDER only when
  // the row signal IS that side, is not blocked, and shows positive EV. A SKIP
  // or negative-EV row can never also display a PAPER lean.
  function propPaperLean(p) {
    if (!p || typeof p !== "object" || p.isOut) return null;
    const _inj = String(p.injuryStatus || p.injury || "").toUpperCase();
    if (/Q|QUESTIONABLE|DOUBTFUL|GTD|DAY_TO_DAY/.test(_inj)) return null;
    if (p && p.injuryBadge && /Q|DOUBT/i.test(String(p.injuryBadge.label || ""))) return null;
    if (/WATCH\s*\(Q\)|WATCH\s*\(doubtful\)/i.test(String(p && p.playRec || ""))) return null;
    const sig = String(p.signal || "").toUpperCase();
    // A SKIP signal, missing model data, a blocked tier, a stale quote or negative EV can never show a PAPER lean.
    if (sig === "SKIP" || p.missingModelData === true) return null;
    if (isStaleQuoteBlocked(p)) return null;
    if (/^STALE\b/i.test(String(p.playRec || ""))) return null;
    if (p.tierBlocked === true || p.primaryBlockReason === "ANCHOR_CHECK_REQUIRED") return null;
    const ev = hasNum(p.evPct) ? Number(p.evPct) : null;
    if (ev !== null && ev <= 0) return null;
    const lean = p.paperLean || p.sideLean;
    if (lean !== "OVER" && lean !== "UNDER") return null;
    if (sig === "OVER" || sig === "UNDER") return lean === sig ? sig : null;
    // Research lean (PASS) is shown only when the row has a positive EV and a model probability.
    if (ev === null || ev <= 0) return null;
    if (!hasNum(p.chosenProb) && !hasNum(p.blendedOver)) return null;
    return lean;
  }
  // ── Props bias diagnostic: mean(model - market fair) and mean(projection - line) by market family ──
  function propBiasFamily(marketKey) {
    const raw = String(marketKey || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!raw) return "unknown";
    if (/^(pts|points?|player_points)$/.test(raw)) return "points";
    if (/^(reb|rebs|rebounds?|total_rebounds)$/.test(raw)) return "rebounds";
    if (/^(ast|assts|assists?)$/.test(raw)) return "assists";
    if (/^(threes?|3ptm|3pm|3pt|three_pointers?)$/.test(raw)) return "threes";
    if (/^(sog|shots_on_goal)$/.test(raw)) return "shots_on_goal";
    if (/^(shots_on_target|sot)$/.test(raw)) return "shots_on_target";
    if (/^(passing_yards?|pass_yds|passing_yds)$/.test(raw)) return "passing_yards";
    if (/^(rushing_yards?|rush_yds|rushing_yds)$/.test(raw)) return "rushing_yards";
    if (/^(receiving_yards?|rec_yds|receiving_yds|yds)$/.test(raw)) return "receiving_yards";
    if (/^(receptions?|rec)$/.test(raw)) return "receptions";
    if (/^(strikeouts?|k)$/.test(raw)) return "strikeouts";
    if (/^(saves?|sv)$/.test(raw)) return "saves";
    if (/^(goals?|g)$/.test(raw)) return "goals";
    if (/^(hits)$/.test(raw)) return "hits";
    return raw;
  }
  function computePropBiasDiagnostic(rows) {
    const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
    const round4 = (v, digits = 4) => (Number.isFinite(v) ? Number(v.toFixed(digits)) : null);
    const meanDiffOf = (bucket, digits = 4) => (bucket.n ? round4(bucket.sum / bucket.n, digits) : null);
    const newStats = () => ({ n: 0, sum: 0, over: { n: 0, sum: 0 }, under: { n: 0, sum: 0 } });
    const groups = new Map();
    const getGroup = (family) => {
      if (!groups.has(family)) groups.set(family, { family, model: newStats(), proj: newStats() });
      return groups.get(family);
    };
    const allModel = newStats(), allProj = newStats();
    const priorSeason = { n: 0, diffSum: 0, starters: { n: 0, sum: 0 }, nonStarters: { n: 0, sum: 0 }, seasonVsPriorN: 0, seasonVsPriorSum: 0 };
    for (const p of list) {
      const family = propBiasFamily(p.marketKey || p.market);
      const g = getGroup(family);
      const lean = String(p.sideLean || p.paperLean || "").toUpperCase();
      const add = (bucket, diff) => {
        bucket.n++; bucket.sum += diff;
        if (lean === "OVER") { bucket.over.n++; bucket.over.sum += diff; }
        else if (lean === "UNDER") { bucket.under.n++; bucket.under.sum += diff; }
      };
      const modelP = Number(p.modelRawProb), fairP = Number(p.marketFairProb);
      if (Number.isFinite(modelP) && Number.isFinite(fairP)) {
        const diff = modelP - fairP;
        add(g.model, diff);
        add(allModel, diff);
      }
      const projVal = Number(p.projection), lineVal = Number(p.line ?? p.offeredLine);
      if (p.projection !== null && p.projection !== undefined && p.projection !== "" && Number.isFinite(projVal)
        && p.line !== null && p.line !== undefined && p.line !== "" && Number.isFinite(lineVal)) {
        const diff = projVal - lineVal;
        add(g.proj, diff);
        add(allProj, diff);
      }
      const prior = Number(p.lastSeasonAvg);
      if (p.projection !== null && p.projection !== undefined && Number.isFinite(projVal) && Number.isFinite(prior) && prior > 0) {
        const diff = projVal - prior;
        const isStarter = (p.lineupBadge && p.lineupBadge.label === "STARTER") || (p.contextMeta && Number(p.contextMeta.starterMult) > 1) || p.isStarter === true;
        priorSeason.n++; priorSeason.diffSum += diff;
        if (isStarter) { priorSeason.starters.n++; priorSeason.starters.sum += diff; }
        else { priorSeason.nonStarters.n++; priorSeason.nonStarters.sum += diff; }
        const seasonAvg = Number(p.seasonAvg);
        if (Number.isFinite(seasonAvg)) { priorSeason.seasonVsPriorN++; priorSeason.seasonVsPriorSum += seasonAvg - prior; }
      }
    }
    const pack = (s, digits = 4) => ({
      n: s.n, meanDiff: meanDiffOf(s, digits),
      over: { n: s.over.n, meanDiff: meanDiffOf(s.over, digits) },
      under: { n: s.under.n, meanDiff: meanDiffOf(s.under, digits) }
    });
    const families = Array.from(groups.values()).map(g => {
      const model = pack(g.model), proj = pack(g.proj);
      return {
        family: g.family, n: model.n, meanDiff: model.meanDiff, over: model.over, under: model.under,
        projection: proj, meanProjLineDiff: proj.meanDiff,
        overProjLineDiff: proj.over.meanDiff, underProjLineDiff: proj.under.meanDiff
      };
    }).sort((a, b) => (b.n + b.projection.n) - (a.n + a.projection.n) || a.family.localeCompare(b.family));
    const threshold = 0.02;
    const flagged = families.filter(f => Math.abs(f.meanDiff) > threshold && f.n >= 5);
    const projectionFlagged = families.filter(f => f.projection.meanDiff !== null && Math.abs(f.projection.meanDiff) > threshold && f.projection.n >= 5);
    const priorSeasonAudit = {
      n: priorSeason.n,
      meanProjectionMinusPrior: priorSeason.n ? round4(priorSeason.diffSum / priorSeason.n, 3) : null,
      starters: { n: priorSeason.starters.n, meanProjectionMinusPrior: priorSeason.starters.n ? round4(priorSeason.starters.sum / priorSeason.starters.n, 3) : null },
      nonStarters: { n: priorSeason.nonStarters.n, meanProjectionMinusPrior: priorSeason.nonStarters.n ? round4(priorSeason.nonStarters.sum / priorSeason.nonStarters.n, 3) : null },
      meanSeasonMinusPrior: priorSeason.seasonVsPriorN ? round4(priorSeason.seasonVsPriorSum / priorSeason.seasonVsPriorN, 3) : null
    };
    return {
      rows: allModel.n, meanDiff: meanDiffOf(allModel), threshold, families, flagged,
      projection: pack(allProj), projectionFlagged, priorSeasonShrinkage: priorSeasonAudit
    };
  }

  // ── Mutually exclusive sequential props funnel ────────────────────────
  const PROP_FUNNEL_BLOCK_ORDER = Object.freeze([
    "BLOCKED_INJURED", "ONE_SIDED_MILESTONE", "NO_TWO_SIDED_PRICE", "MISSING_COMBO_COMPONENT", "MISSING_MODEL_DATA", "LOW_SAMPLE",
    "SINGLE_BOOK_LEAN", "STALE_OR_FUTURE_QUOTE", "ANCHOR_CHECK_REQUIRED", "NO_EDGE_PASS"
  ]);
  function parseQuoteTsMs(raw) {
    if (raw === null || raw === undefined || raw === "") return NaN;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
    const s = String(raw).trim();
    if (!s) return NaN;
    if (/^\d{10,13}$/.test(s)) { const n = Number(s); return n < 1e12 ? n * 1000 : n; }
    let iso = s;
    if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(iso)) iso = `${iso.replace(" ", "T")}Z`;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) && ms > 0 ? ms : NaN;
  }
  function isFutureQuote(p) {
    const raw = p && (p.quotedAt ?? p.quoteTs ?? p.sourceQuoteAt ?? p.oddsUpdatedAt);
    const ms = parseQuoteTsMs(raw);
    if (!Number.isFinite(ms) || ms <= 0) return false;
    return ms - Date.now() > 60 * 1000;
  }
  function primaryPropBlockReason(p) {
    if (!p || typeof p !== "object") return null;
    if (PROP_FUNNEL_BLOCK_ORDER.includes(p.primaryBlockReason)) return p.primaryBlockReason;
    const hasO = validPropPrice(p.overOdds), hasU = validPropPrice(p.underOdds);
    const label = String(p.lineDisplay || "").trim();
    if (p.skippedOneSided || p.skippedOneSidedAlt || hasO !== hasU || /milestone/i.test(String(p.market || "")) || /\+$/.test(label)) {
      return "ONE_SIDED_MILESTONE";
    }
    if (!hasO || !hasU) return "NO_TWO_SIDED_PRICE";
    if (p.isOut === true || p.isDoubtful === true) return "BLOCKED_INJURED";
    if (p.missingComboComponent === true) return "MISSING_COMBO_COMPONENT";
    if (p.missingModelData === true) return "MISSING_MODEL_DATA";
    if (p.lowSample === true || p.propStatusBadge === "LOW SAMPLE") return "LOW_SAMPLE";
    const books = Number(p.propBookCount || 0);
    if (p.weakSingleBook === true || (books > 0 && books < 2 && p.hasSharpAnchor !== true)) return "SINGLE_BOOK_LEAN";
    if (isStaleQuoteBlocked(p)) return "STALE_OR_FUTURE_QUOTE";
    return "NO_EDGE_PASS";
  }
  const PROP_REASON_LABELS = Object.freeze({
    BLOCKED_INJURED: "Injured / OUT", ONE_SIDED_MILESTONE: "One-sided milestone", NO_TWO_SIDED_PRICE: "No two-sided price",
    MISSING_MODEL_DATA: "Missing model data", LOW_SAMPLE: "Low sample",
    SINGLE_BOOK_LEAN: "Single book lean", STALE_OR_FUTURE_QUOTE: "Stale or future quote",
    ANCHOR_CHECK_REQUIRED: "Anchor check required", NO_EDGE_PASS: "No edge pass"
  });
  function formatPropsBlockedBreakdown(summary) {
    const s = summary || {};
    const fmt = (n) => Math.max(0, Number(n) || 0).toLocaleString("en-US");
    const counts = s.primaryBlockReasonCounts || (s.funnel && s.funnel.dropReasons) || {};
    const parts = PROP_FUNNEL_BLOCK_ORDER
      .filter(key => Number(counts[key]) > 0)
      .map(key => `${PROP_REASON_LABELS[key] || key}: ${fmt(counts[key])}`);
    return `Blocked total ${fmt(s.blocked)}${parts.length ? ` — ${parts.join(", ")}` : ""}`;
  }
  function computePropsFunnel(state, rows) {
    const st = state && typeof state === "object" ? state : {};
    const props = Array.isArray(st.props) ? st.props : [];
    const bb = Array.isArray(st.betBetterProps) ? st.betBetterProps : [];
    const pipe = st.propsPipeline && typeof st.propsPipeline === "object" ? st.propsPipeline : {};
    const visible = Array.isArray(rows) ? rows.filter(Boolean) : (Array.isArray(st._lastFilteredProps) ? st._lastFilteredProps.filter(Boolean) : props);
    const pool = ((props.length || bb.length) ? [...props, ...bb].filter(Boolean) : visible).filter(p => p && p.tierHidden !== true);
    const hiddenPinnacle = ((props.length || bb.length) ? [...props, ...bb].filter(Boolean) : []).filter(p => p && p.tierHidden === true).length;
    const toCount = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : null);
    const dropReasons = {};
    for (const reason of PROP_FUNNEL_BLOCK_ORDER) dropReasons[reason] = 0;
    let twoSided = 0, modeled = 0, multiBook = 0, playable = 0, playableOver = 0, playableUnder = 0;
    const tierCounts = { DIRECT_2SIDED: 0, SYNTHETIC_2SIDED: 0, SHARP_ANCHORED: 0, LADDER_MODEL: 0 };
    for (const p of pool) {
      if (!p || p.tierHidden === true) continue;
      if (p.isOut === true) {
        const r = "BLOCKED_INJURED";
        if (dropReasons[r] !== undefined) dropReasons[r]++;
        else dropReasons.NO_EDGE_PASS++;
        continue;
      }
      // v1.8 tier-priced rows bypass the old all-or-nothing block funnel.
      if (p.tierPlayable === true && p.propTier) {
        if (isStaleQuoteBlocked(p)) { if (dropReasons.STALE_OR_FUTURE_QUOTE !== undefined) dropReasons.STALE_OR_FUTURE_QUOTE++; else dropReasons.NO_EDGE_PASS++; continue; }
        if (p.isOut === true) { if (dropReasons.BLOCKED_INJURED !== undefined) dropReasons.BLOCKED_INJURED++; else dropReasons.NO_EDGE_PASS++; continue; }
        const _tk = getCanonicalPropTier(p);
        if (_tk && tierCounts[_tk] !== undefined) tierCounts[_tk]++;
        twoSided++; modeled++; multiBook++;
        const side = (p.signal === "OVER" || p.signal === "UNDER") ? p.signal : p.tierSide;
        if ((side === "OVER" || side === "UNDER") && p.blockedReason == null && (p.decision == null || p.decision === "PLAY") && !(Number.isFinite(Number(p.evPct)) && Number(p.evPct) < 0) && String(p.signal || "").toUpperCase() !== "SKIP") { playable++; if (side === "OVER") playableOver++; else playableUnder++; }
        else dropReasons.NO_EDGE_PASS++;
        continue;
      }
      if (p.tierBlocked === true) {
        const reason0 = String(p.tierBlockReason || "NO_TWO_SIDED_PRICE");
        const reason = reason0 === "STALE_QUOTE" ? "STALE_OR_FUTURE_QUOTE" : reason0;
        if (dropReasons[reason] !== undefined) dropReasons[reason]++;
        else dropReasons.NO_EDGE_PASS++;
        continue;
      }
      const hasO = validPropPrice(p.overOdds), hasU = validPropPrice(p.underOdds);
      const label = String(p.lineDisplay || "").trim();
      const milestone = p.skippedOneSided || p.skippedOneSidedAlt || /milestone/i.test(String(p.market || "")) || /\+$/.test(label);
      if (milestone) { dropReasons.ONE_SIDED_MILESTONE++; continue; }
      if (!hasO || !hasU) { dropReasons.NO_TWO_SIDED_PRICE++; continue; }
      twoSided++;
      if (p.missingModelData === true) { dropReasons.MISSING_MODEL_DATA++; continue; }
      modeled++;
      if (p.lowSample === true || p.propStatusBadge === "LOW SAMPLE") { dropReasons.LOW_SAMPLE++; continue; }
      const books = Number(p.propBookCount || 0);
      const singleBook = p.weakSingleBook === true || (books > 0 && books < 2 && p.hasSharpAnchor !== true);
      if (singleBook) { dropReasons.SINGLE_BOOK_LEAN++; continue; }
      multiBook++;
      const qLabel = String(p.evQualityLabel || "");
      if (isStaleQuoteBlocked(p) || (p.weakEv === true && /stale|quote/i.test(qLabel))) { dropReasons.STALE_OR_FUTURE_QUOTE++; continue; }
      if ((p.signal === "OVER" || p.signal === "UNDER") && p.isOut !== true && p.blockedReason == null && (p.decision == null || p.decision === "PLAY") && !(Number.isFinite(Number(p.evPct)) && Number(p.evPct) < 0) && String(p.signal || "").toUpperCase() !== "SKIP") {
        playable++;
        if (p.signal === "OVER") playableOver++; else playableUnder++;
        continue;
      }
      dropReasons.NO_EDGE_PASS++;
    }
    const fetchedRaw = toCount(pipe.rawCoreV2) ?? toCount(st._lastRawCoreV2Props) ?? 0;
    const activeEvaluated = pool.length || (toCount(pipe.active) ?? 0);
    return { fetchedRaw, activeEvaluated, twoSided, modeled, multiBook, playable, playableOver, playableUnder, dropReasons, tierCounts, hiddenPinnacle };
  }

  function buildPropsSummary(state, rows) {
    const st = state && typeof state === "object" ? state : {};
    const props = Array.isArray(st.props) ? st.props : [];
    const bb = Array.isArray(st.betBetterProps) ? st.betBetterProps : [];
    const pipe = st.propsPipeline && typeof st.propsPipeline === "object" ? st.propsPipeline : {};
    const visible = Array.isArray(rows)
      ? rows.filter(Boolean)
      : (Array.isArray(st._lastFilteredProps) ? st._lastFilteredProps.filter(Boolean) : props);
    // Count playable/paper/blocked from the full evaluated pool so the KPI card
    // and terminal agree even when the visible table is filtered or capped.
    // The visible table is a view; active evaluated, tier pills and blocked
    // counts always describe the whole normalized Worker prop pool.
    const rawPool = (props.length || bb.length) ? [...props, ...bb].filter(Boolean) : visible;
    const pool = rawPool.filter(p => p && p.tierHidden !== true);
    const toCount = (v) => (v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : null);
    const fromSync = (() => {
      const detail = String(st.providerSync?.espnCore?.detail || "");
      const m = detail.match(/(\d[\d,]*)P\b/);
      return m ? Number(m[1].replace(/,/g, "")) : null;
    })();
    const rawCoreV2 = toCount(pipe.rawCoreV2) ?? toCount(st._lastRawCoreV2Props) ?? fromSync ?? 0;
    const workerFetched = toCount(pipe.fetched) ?? (props.length + bb.length);
    const cachedCap = toCount(pipe.cap) || 3000;
    // One sequential, mutually exclusive blocked count: every active row that
    // leaves the funnel gets exactly one primary reason (sum = active - playable).
    const funnel = computePropsFunnel({ ...st, props: rawPool, betBetterProps: [] }, rows);
    const activeEvaluated = funnel.activeEvaluated;
    // Guarantee playable + blocked === active evaluated exactly. Any residual
    // row is assigned to NO_EDGE_PASS so the totals always reconcile.
    const __blockedSum = PROP_FUNNEL_BLOCK_ORDER.reduce((sum, key) => sum + (Number(funnel.dropReasons[key]) || 0), 0);
    const __playableSum = funnel.playableOver + funnel.playableUnder;
    if (__blockedSum + __playableSum < activeEvaluated) funnel.dropReasons.NO_EDGE_PASS += activeEvaluated - __blockedSum - __playableSum;
    // Playable counts come from the same funnel pass as blocked, so
    // blocked + playableOver + playableUnder === activeEvaluated exactly.
    const playableOver = funnel.playableOver;
    const playableUnder = funnel.playableUnder;
    const paperOver = pool.filter(p => propPaperLean(p) === "OVER").length;
    const paperUnder = pool.filter(p => propPaperLean(p) === "UNDER").length;
    const REASON_LABEL = PROP_REASON_LABELS;
    const blocked = PROP_FUNNEL_BLOCK_ORDER.reduce((sum, key) => sum + (Number(funnel.dropReasons[key]) || 0), 0);
    const topReasons = Object.entries(funnel.dropReasons)
      .filter(([, count]) => Number(count) > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([reason, count]) => ({ reason: REASON_LABEL[reason] || reason, count }));
    return {
      rawCoreV2, workerFetched, activeEvaluated: funnel.activeEvaluated, uiVisible: visible.length, cachedCap,
      totalActive: funnel.activeEvaluated, totalBlocked: blocked, totalVisibleUnfiltered: pool.length,
      playableOver, playableUnder, paperOver, paperUnder, blocked, topReasons,
      primaryBlockReasonCounts: funnel.dropReasons, funnel, tierCounts: funnel.tierCounts, hiddenPinnacle: funnel.hiddenPinnacle,
      propClvCount: Math.max(0, Number(st._frozenPropSnapshotCount) || 0, Number((typeof globalThis !== "undefined" && globalThis.AppPropClv && typeof globalThis.AppPropClv.getCount === "function") ? globalThis.AppPropClv.getCount() : 0) || 0), propClvTarget: 7500,
      paperMode: Boolean(st.filters && st.filters.propPaperMode !== false)
    };
  }
  function formatPropsKpiSplit(summary, paperMode) {
    const s = summary || {};
    const fmt = (n) => Math.max(0, Number(n) || 0).toLocaleString("en-US");
    const blocked = Number(s.blocked) || 0;
    const allReasons = Object.entries(s.primaryBlockReasonCounts || (s.funnel && s.funnel.dropReasons) || {})
      .filter(([, count]) => Number(count) > 0)
      .sort((a, b) => Number(b[1]) - Number(a[1]) || String(a[0]).localeCompare(String(b[0])))
      .map(([reason, count]) => `${(PROP_REASON_LABELS && PROP_REASON_LABELS[reason]) || reason}: ${fmt(count)}`);
    const reasons = allReasons.length ? ` (${allReasons.join(", ")})` : "";
    const usePaper = paperMode === undefined ? s.paperMode !== false : Boolean(paperMode);
    // Canonical accounting: blocked + playableOver + playableUnder = active evaluated.
    // Paper leans are a separate informational count and never replace the playable split.
    if (usePaper) return `${fmt(s.paperOver)} OVER lean / ${fmt(s.paperUnder)} UNDER lean (info) · ${fmt(s.playableOver)} OVER / ${fmt(s.playableUnder)} UNDER playable · ${fmt(blocked)} blocked${reasons}`;
    return `${fmt(s.playableOver)} OVER / ${fmt(s.playableUnder)} UNDER playable · ${fmt(blocked)} blocked${reasons}`;
  }
  function formatPropsFunnelLine(summary) {
    const f = (summary && summary.funnel) || {};
    const fmt = (n) => Math.max(0, Number(n) || 0).toLocaleString("en-US");
    return `${fmt(f.fetchedRaw)} fetched -> ${fmt(f.activeEvaluated)} evaluated -> ${fmt(f.twoSided)} two-sided -> ${fmt(f.modeled)} modeled -> ${fmt(f.multiBook)} multi-book -> ${fmt(f.playable)} playable`;
  }
  function formatPropsSummaryLine(summary) {
    const s = summary || {};
    const fmt = (n) => Math.max(0, Number(n) || 0).toLocaleString("en-US");
    return `${fmt(s.uiVisible)} visible · ${fmt(s.activeEvaluated)} active evaluated · ${fmt(s.workerFetched)} Worker fetched · ${fmt(s.rawCoreV2)} Core v2 raw · ${fmt(s.playableOver)} OVER / ${fmt(s.playableUnder)} UNDER playable · ${fmt(s.cachedCap)} cached cap`;
  }
  // One status-line formatter so the sync badge, Worker card and KPI card read
  // the same propsSummary numbers.
  function formatPropsStatusDetail(summary) {
    const s = summary || {};
    const fmt = (n) => Math.max(0, Number(n) || 0).toLocaleString("en-US");
    const lean = s.paperMode
      ? `${fmt(s.paperOver)} OVER lean / ${fmt(s.paperUnder)} UNDER lean`
      : `${fmt(s.playableOver)} OVER / ${fmt(s.playableUnder)} UNDER`;
    return `${fmt(s.uiVisible)} visible / ${fmt(s.activeEvaluated)} active · ${lean} · ${fmt(s.blocked)} blocked`;
  }

  // One ESPN Common v3 shard-completion counter for the top status banner,
  // Providers tab and Props tab. Prefer the provider sync detail written by
  // the ESPN hydration pass so every view shows the exact same number.
  function formatCommonV3Status(providerSync, playerStats) {
    const ps = providerSync && typeof providerSync === "object" ? providerSync : {};
    const st = ps.espnStats && typeof ps.espnStats === "object" ? ps.espnStats : {};
    const detail = String(st.detail || "").trim();
    if (detail) return detail;
    const vals = playerStats && typeof playerStats.values === "function" ? Array.from(playerStats.values()) : [];
    if (!vals.length) return "Idle";
    const resolved = vals.filter(p => p && p.espnResolved).length;
    return `${resolved}/${vals.length}`;
  }

  function propPlayableSide(p) {
    if (!p || typeof p !== "object") return null;
    if (p.tierPlayable === true && p.propTier) {
      const side = (p.signal === "OVER" || p.signal === "UNDER") ? p.signal : p.tierSide;
      return (side === "OVER" || side === "UNDER") ? side : null;
    }
    if (p.tierBlocked === true) return null;
    const hasO = validPropPrice(p.overOdds);
    const hasU = validPropPrice(p.underOdds);
    const label = String(p.lineDisplay || "").trim();
    const milestone = p.skippedOneSided || p.skippedOneSidedAlt || /milestone/i.test(String(p.market || "")) || /\+$/.test(label);
    if (milestone) return null;
    if (!hasO || !hasU) return null;
    if (p.missingModelData === true) return null;
    if (p.lowSample === true || p.propStatusBadge === "LOW SAMPLE") return null;
    const books = Number(p.propBookCount || 0);
    if (p.weakSingleBook === true || (books > 0 && books < 2 && p.hasSharpAnchor !== true)) return null;
    const qLabel = String(p.evQualityLabel || "");
    if (isStaleQuoteBlocked(p) || (p.weakEv === true && /stale|quote/i.test(qLabel))) return null;
    if (p.isOut === true) return null;
    if (p.blockedReason != null) return null;
    if (p.decision != null && p.decision !== "PLAY") return null;
    if (Number.isFinite(Number(p.evPct)) && Number(p.evPct) < 0) return null;
    if (String(p.signal || "").toUpperCase() === "SKIP") return null;
    if (p.signal === "OVER" || p.signal === "UNDER") return p.signal;
    return null;
  }

  function applyPropsSummaryToUi(state, rows, doc) {
    const summary = buildPropsSummary(state, rows);
    if (state) {
      state.propsSummary = summary;
      state._lastFilteredProps = Array.isArray(rows) ? rows.filter(Boolean) : (state._lastFilteredProps || []);
    }
    const paperMode = Boolean(state && state.filters && state.filters.propPaperMode !== false);
    if (doc && typeof doc.getElementById === "function") {
      const chk = doc.getElementById("chkPropPaperMode"); if (chk) chk.checked = paperMode;
      const line = doc.getElementById("propsSummaryLine"); if (line) { line.textContent = formatPropsSummaryLine(summary); line.title = formatPropsBlockedBreakdown(summary); }
      const splitEl = doc.getElementById("kpiPropSplit"); if (splitEl) splitEl.title = formatPropsBlockedBreakdown(summary);
      const blockedEl = doc.getElementById("kpiPropBlocked"); if (blockedEl) { blockedEl.textContent = `${Math.max(0, Number(summary.blocked) || 0).toLocaleString("en-US")} blocked`; blockedEl.title = formatPropsBlockedBreakdown(summary); }
    }
    return summary;
  }

  function getCanonicalPropTier(row) {
    const raw = row && (row.propTier || row.tier || row.prop_tier || row.tierKey);
    const key = String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (key === "DIRECT_2SIDED" || key === "DIRECT2SIDED" || key === "DIRECT_2_SIDED") return "DIRECT_2SIDED";
    if (key === "SYNTHETIC_2SIDED" || key === "SYNTHETIC2SIDED" || key === "SYNTHETIC_2_SIDED") return "SYNTHETIC_2SIDED";
    if (key === "SHARP_ANCHORED" || key === "SHARPANCHORED" || key === "SHARP_ANCHOR") return "SHARP_ANCHORED";
    if (key === "LADDER_MODEL" || key === "MILESTONE_LADDER" || key.includes("LADDER") || key.includes("MILESTONE")) return "LADDER_MODEL";
    return key || null;
  }

  const NON_DRAW_SPORTS = new Set(["tennis", "basketball", "football", "hockey", "golf", "racing"]);

  /** True when a name is a placeholder rather than a real competitor. */
  function isPlaceholderTeamName(name) {
    const s = String(name ?? "").trim();
    return !s || /^(TBD|TBA|TBC|Unknown|Team\s*\d*|Home|Away)$/i.test(s);
  }

  /**
   * Shared completed-final gate for Recap & Standings, Calibration (IRLS)
   * and the Walk-Forward Backtest. A game is a real final only when the
   * status is genuinely final (never inferred from missing/0 scores), the
   * start time is not in the future, both competitors are real names, and
   * non-soccer sports have a decisive non-0-0 result.
   */
  function isValidCompletedGame(game, nowMs = Date.now()) {
    if (!game || typeof game !== "object") return false;
    const statusState = String(game.statusState || "").trim().toLowerCase();
    const statusText = String(game.status || game.statusDetail || "").trim();
    // Pre-game / in-progress statuses are never completed finals, even if a
    // cached record or provider payload flagged completed=true.
    if (statusState === "pre" || statusState === "in" || statusState === "live") return false;
    if (/\b(TBD|TBA)\b/i.test(statusText)) return false;
    if (/^(scheduled|pre-?game|not started|in progress|live)$/i.test(statusText)) return false;
    const stateFinal = statusState === "post" || statusState === "final" || statusState === "completed" || statusState === "closed";
    const textFinal = /\b(FINAL|COMPLETED|FULL TIME|ENDED|FT)\b/i.test(statusText);
    if (!(game.completed === true || stateFinal) && !textFinal) return false;
    // In-progress wording is invalid unless the record is explicitly final
    // (e.g. "Final/OT" is a real completed overtime result).
    if (!stateFinal && !textFinal && /\b(LIVE|HALFTIME|Q[1-4]|OT|1ST|2ND|3RD|4TH|TOP|BOT|MID|INNING)\b/i.test(statusText)) return false;
    const startTs = Number(game.startTimestamp) > 0 ? Number(game.startTimestamp) : Date.parse(String(game.date || game.dateIso || ""));
    if (!Number.isFinite(startTs) || startTs <= 0) return false;
    if (startTs > nowMs + 5 * 60 * 1000) return false;
    const homeName = game.home || game.homeTeam || game.homeFull;
    const awayName = game.away || game.awayTeam || game.awayFull;
    const homeFullName = game.homeFull || homeName;
    const awayFullName = game.awayFull || awayName;
    if (isPlaceholderTeamName(homeName) || isPlaceholderTeamName(awayName)) return false;
    if (isPlaceholderTeamName(homeFullName) || isPlaceholderTeamName(awayFullName)) return false;
    const hs = Number(game.homeScore), as = Number(game.awayScore);
    if (game.homeScore === null || game.homeScore === undefined || game.homeScore === "" || typeof game.homeScore === "boolean") return false;
    if (game.awayScore === null || game.awayScore === undefined || game.awayScore === "" || typeof game.awayScore === "boolean") return false;
    if (!Number.isFinite(hs) || !Number.isFinite(as)) return false;
    const sport = String(game.sport || "").trim().toLowerCase();
    // Golf leaderboard scores are to-par and may be negative.
    if (sport !== "golf" && (hs < 0 || as < 0)) return false;
    // These sports cannot legitimately finish 0-0 or level as a draw.
    if (NON_DRAW_SPORTS.has(sport)) {
      if (hs === 0 && as === 0) return false;
      if (hs === as) return false;
    }
    return true;
  }

  /** Canonical key for deduplicating Recap & Standings cards. */
  function canonicalRecapKey(game) {
    if (!game || typeof game !== "object") return "";
    const sport = String(game.sport || "").trim().toLowerCase();
    if (sport === "tennis") {
      const home = normKey(game.homeFull || game.home);
      const away = normKey(game.awayFull || game.away);
      const players = [home, away].sort().join("@");
      const day = String(game.date || "").slice(0, 10) || (Number(game.startTimestamp) > 0 ? new Date(Number(game.startTimestamp)).toISOString().slice(0, 10) : "");
      return `tennis|${String(game.league || "").trim().toUpperCase()}|${day}|${players}`;
    }
    if (game.espnCompId) return `${sport}|${String(game.espnCompId)}`;
    if (game.espnEventId && sport === "soccer") return `${sport}|${String(game.espnEventId)}`;
    return String(game.id || `${sport}|${game.startTimestamp || game.date || ""}|${normKey(game.away)}@${normKey(game.home)}`);
  }

  function canonicalLeagueKey(raw, sport) { const AA = (typeof globalThis !== "undefined" && globalThis.ArchiveAnalytics) ? globalThis.ArchiveAnalytics : null; if (AA && typeof AA.canonicalLeagueKey === "function") return AA.canonicalLeagueKey(raw, sport); // fallback
    const s = String(sport || "").toLowerCase(); const r = String(raw || "").trim().toUpperCase(); if (!r) return r; if (/PREMIER/i.test(r)) return "EPL"; if (/SERIE\s*A/i.test(r)) return "SERIE A"; if (/LIGUE\s*1/i.test(r)) return "LIGUE 1"; const isFootball = /football|nfl|ncaaf/i.test(s); const isBasketball = /basketball|nba|wnba|ncaab|ncaaw/i.test(s); if (isFootball && (/NCAA/i.test(r) || /NCAAF/i.test(r))) return "NCAAF"; if (isBasketball) { if (/NCAAW|WOMEN|\bWBB\b/i.test(r)) return "NCAAW"; if (/NCAA/i.test(r) || /NCAAB/i.test(r)) return "NCAAB"; } return r; }
  return Object.freeze({
    isPlaceholderTeamName,
    isValidCompletedGame,
    canonicalRecapKey,
    getCanonicalPropTier,
    betBetterPredictionsInScope, computeSharpHealth,
    validPropPrice, propBlockReasons, propPaperLean, buildPropsSummary, applyPropsSummaryToUi, formatPropsKpiSplit, formatPropsSummaryLine, formatPropsStatusDetail, formatCommonV3Status, propPlayableSide,
    computePropBiasDiagnostic,     propBiasFamily, primaryPropBlockReason, computePropsFunnel, formatPropsFunnelLine, formatPropsBlockedBreakdown, PROP_FUNNEL_BLOCK_ORDER, PROP_REASON_LABELS, isFutureQuote, isStaleQuoteBlocked, PROP_STALE_QUOTE_MAX_MIN,
    Z95, T95, clamp, rotr32, finite, hasNum, clampProb, logit, sigmoid, normKey, canonicalLeagueKey,
    impliedProb, validAmericanOdds, validOdds, validImpliedProb, resolveCacheTtlForUrl, decimalFromAmerican, americanFromProb, blendLogit,
    brier, logLoss, ece, mean, tCritical95, wilsonInterval, proportionBand, meanCi95,
    normalCdf, normalCdfPrecise, normalInv, signedPct, pairedDiffCi, powerGate, rps3, seededRng, percentile
  });
});
