// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * ledger-risk-gate.js — Pre-Trade Ledger Risk Gate (UMD)
 *
 * Developer Notes:
 * - Pure policy check for new MARKET/PROP ledger entries. No DOM or storage
 *   side effects. LedgerController reads the explicit override checkbox and
 *   calls this module before the normal WAL transaction.
 * - Hard blocks (never overridable): missing model data, invalid odds/stake,
 *   non-positive prop edge, stale/future/unverified quote timestamp, gross
 *   exposure halt/cap, and drawdown HALT (>=20%).
 * - Advisory limits (explicit override required): single bet 3%, same game
 *   5%, league 10%, book 15%, drawdown CAUTION 5% / REDUCE 10%.
 * ═══════════════════════════════════════════════════════════════════════ */
(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.LedgerRiskGate = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function () {
  "use strict";

  const DEFAULT_LIMITS = Object.freeze({
    singleBetPct: 3,
    sameGamePct: 5,
    leaguePct: 10,
    bookPct: 15,
    grossPct: 25,
    haltResidualPct: 0.1,
    drawdownCautionPct: 5,
    drawdownReducePct: 10,
    drawdownHaltPct: 20,
    maxQuoteAgeMs: 120000
  });

  function isFiniteNumber(v) {
    return typeof v === "number" ? Number.isFinite(v) : (v !== null && v !== undefined && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v)));
  }

  function numOr(v, fallback) {
    return isFiniteNumber(v) ? Number(v) : fallback;
  }

  function parseTimestampMs(raw) {
    if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") return null;
    if (typeof raw === "number") {
      if (!Number.isFinite(raw) || raw <= 0) return null;
      return raw < 1e12 ? raw * 1000 : raw;
    }
    if (typeof raw === "string") {
      const s = raw.trim();
      if (!s) return null;
      if (/^\d{10,13}$/.test(s)) {
        const n = Number(s);
        if (!Number.isFinite(n) || n <= 0) return null;
        return n < 1e12 ? n * 1000 : n;
      }
      const parsed = Date.parse(s);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
    return null;
  }

  /**
   * Resolve the provider quote timestamp without inventing one from local
   * capture time. MARKET entries carry quote.providerTimestamp; legacy/PROP
   * entries carry sourceQuoteAt (or an explicit providerTimestamp).
   */
  function resolveProviderTimestamp(entry) {
    const q = entry && entry.quote && typeof entry.quote === "object" ? entry.quote : null;
    if (q && q.providerTimeVerified === false) {
      return { ms: null, source: "quote.providerTimestamp", reason: "unverified-provider-timestamp" };
    }
    if (entry && entry.quoteTimeVerified === false) {
      return { ms: null, source: "quoteTimeVerified", reason: "unverified-provider-timestamp" };
    }
    let raw;
    let source;
    if (q) {
      raw = q.providerTimestamp;
      source = "quote.providerTimestamp";
      if (raw === null || raw === undefined || raw === "") {
        return { ms: null, source, reason: "missing-provider-timestamp" };
      }
    } else if (entry && entry.sourceQuoteAt !== undefined && entry.sourceQuoteAt !== null && entry.sourceQuoteAt !== "") {
      raw = entry.sourceQuoteAt;
      source = "sourceQuoteAt";
    } else if (entry && entry.providerTimestamp !== undefined && entry.providerTimestamp !== null && entry.providerTimestamp !== "") {
      raw = entry.providerTimestamp;
      source = "providerTimestamp";
    } else {
      return { ms: null, source: "providerTimestamp", reason: "missing-provider-timestamp" };
    }
    const ms = parseTimestampMs(raw);
    if (ms === null) {
      return { ms: null, source, reason: "missing-provider-timestamp" };
    }
    return { ms, source, reason: null };
  }

  function normalizeOpenStakePct(row) {
    if (!row || typeof row !== "object") return 0;
    const frac = row.stakeFraction;
    const pct = row.portfolioKellyPct ?? row.kellyPct;
    const units = row.stakeUnits;
    const validPositive = (v) => v !== null && v !== undefined && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v)) && Number(v) > 0;
    if (validPositive(frac)) return Number(frac) * 100;
    if (validPositive(pct)) return Number(pct);
    if (validPositive(units)) return Number(units);
    const hasAnyStake = [frac, pct, units].some((v) => v !== null && v !== undefined && v !== "");
    // Matches KellyOptimizer.normalizeOpenPosition: a missing stake renders as 1u.
    return hasAnyStake ? 0 : 1;
  }

  function normalizeBook(row) {
    const raw = row && (row.sportsbook ?? row.book ?? row.sportsbookName);
    return String(raw === null || raw === undefined || raw === "" ? "ESPN BET" : raw).trim().toLowerCase();
  }

  function normalizeLeague(row) {
    const raw = row && row.league;
    return String(raw === null || raw === undefined ? "" : raw).trim().toUpperCase();
  }

  function normalizeGameKey(row) {
    if (!row || typeof row !== "object") return "";
    const raw = row.gameId ?? row.eventId ?? row.matchup ?? row.selection ?? "";
    return String(raw).trim();
  }

  function resolveLimits(options) {
    const opts = options && typeof options === "object" ? options : {};
    const raw = opts.limits && typeof opts.limits === "object" ? opts.limits : {};
    const policy = opts.policy && typeof opts.policy === "object" ? opts.policy : (opts.riskPolicy && typeof opts.riskPolicy === "object" ? opts.riskPolicy : null);
    const advisory = policy && policy.advisoryCaps && typeof policy.advisoryCaps === "object" ? policy.advisoryCaps : {};
    const fromFrac = (v, fallback) => isFiniteNumber(v) ? Number(v) * 100 : fallback;
    return {
      singleBetPct: numOr(raw.singleBetPct, numOr(raw.singleBet, fromFrac(advisory.singleBet, DEFAULT_LIMITS.singleBetPct))),
      sameGamePct: numOr(raw.sameGamePct, numOr(raw.sameGame, fromFrac(advisory.sameGame, DEFAULT_LIMITS.sameGamePct))),
      leaguePct: numOr(raw.leaguePct, numOr(raw.league, fromFrac(advisory.league, DEFAULT_LIMITS.leaguePct))),
      bookPct: numOr(raw.bookPct, numOr(raw.book, fromFrac(advisory.book, DEFAULT_LIMITS.bookPct))),
      grossPct: numOr(raw.grossPct, fromFrac(policy && policy.maxGrossExposure, numOr(raw.gross, DEFAULT_LIMITS.grossPct))),
      haltResidualPct: numOr(raw.haltResidualPct, fromFrac(policy && policy.haltResidualThreshold, DEFAULT_LIMITS.haltResidualPct)),
      drawdownCautionPct: numOr(raw.drawdownCautionPct, DEFAULT_LIMITS.drawdownCautionPct),
      drawdownReducePct: numOr(raw.drawdownReducePct, DEFAULT_LIMITS.drawdownReducePct),
      drawdownHaltPct: numOr(raw.drawdownHaltPct, DEFAULT_LIMITS.drawdownHaltPct),
      maxQuoteAgeMs: numOr(raw.maxQuoteAgeMs, numOr(opts.maxQuoteAgeMs, DEFAULT_LIMITS.maxQuoteAgeMs))
    };
  }

  function ledgerSettlementTimeMs(row) {
    if (!row || typeof row !== "object") return null;
    for (const raw of [row.outcomeAvailableAt, row.settledAt, row.settledAtMs, row.resolvedAt, row.updatedAt, row.capturedAt, row.createdAt]) {
      const ms = parseTimestampMs(raw);
      if (ms !== null) return ms;
    }
    return null;
  }

  /** Drawdown follows the order outcomes became available, not array order. */
  function orderLedgerForDrawdown(ledger) {
    const rows = Array.isArray(ledger) ? ledger : [];
    return rows
      .map((row, index) => ({ row, index, ts: ledgerSettlementTimeMs(row) }))
      .sort((a, b) => {
        const at = a.ts === null ? Infinity : a.ts;
        const bt = b.ts === null ? Infinity : b.ts;
        return at === bt ? a.index - b.index : at - bt;
      })
      .map(x => x.row);
  }

  function summarizeLedger(ledger) {
    const rows = orderLedgerForDrawdown(ledger);
    const buckets = {
      openExposurePct: 0,
      sameGame: new Map(),
      league: new Map(),
      book: new Map(),
      currentDrawdownPct: 0,
      maxDrawdownPct: 0
    };
    let realized = 0;
    let peak = 100;
    let currentDd = 0;
    let maxDd = 0;
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const status = String(row.status || "OPEN").toUpperCase();
      if (status === "OPEN") {
        const stakePct = normalizeOpenStakePct(row);
        if (!(stakePct > 0)) continue;
        buckets.openExposurePct += stakePct;
        const gameKey = normalizeGameKey(row);
        if (gameKey) buckets.sameGame.set(gameKey, (buckets.sameGame.get(gameKey) || 0) + stakePct);
        const league = normalizeLeague(row);
        if (league) buckets.league.set(league, (buckets.league.get(league) || 0) + stakePct);
        const book = normalizeBook(row);
        if (book) buckets.book.set(book, (buckets.book.get(book) || 0) + stakePct);
      } else if (status === "WIN" || status === "LOSS" || status === "PUSH") {
        const pnl = isFiniteNumber(row.pnlUnits) ? Number(row.pnlUnits) : 0;
        realized += pnl;
        const equity = 100 + realized;
        if (equity > peak) peak = equity;
        const dd = peak > 0 ? Math.max(0, ((peak - equity) / peak) * 100) : 0;
        if (dd > maxDd) maxDd = dd;
        currentDd = dd;
      }
    }
    buckets.currentDrawdownPct = currentDd;
    buckets.maxDrawdownPct = maxDd;
    return buckets;
  }

  function formatPct(v) {
    return `${Number(v).toFixed(2)}%`;
  }

  /**
   * Evaluate one proposed ledger entry against current open exposure, drawdown,
   * and quote freshness.
   *
   * @param {any} entry Proposed ledger row (MARKET or PROP)
   * @param {any[]} ledger Existing ledger rows
   * @param {any} [options] { nowMs, allowOverride, limits, policy }
   */
  function evaluateLedgerEntryRisk(entry, ledger, options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const nowMs = isFiniteNumber(opts.nowMs) ? Number(opts.nowMs) : (isFiniteNumber(opts.now) ? Number(opts.now) : Date.now());
    const limits = resolveLimits(opts);
    const summary = summarizeLedger(ledger);
    const hardBlocks = [];
    const advisoryWarnings = [];
    const seenHard = new Set();
    const seenAdvisory = new Set();
    const addHard = (code, message, extra) => {
      if (seenHard.has(code)) return;
      seenHard.add(code);
      hardBlocks.push({ code, kind: "hard", message, ...(extra || {}) });
    };
    const addAdvisory = (code, message, extra) => {
      if (seenAdvisory.has(code)) return;
      seenAdvisory.add(code);
      advisoryWarnings.push({ code, kind: "advisory", message, ...(extra || {}) });
    };

    const isEntryObject = Boolean(entry && typeof entry === "object");
    const oddsRaw = isEntryObject ? entry.odds : null;
    const oddsValid = isFiniteNumber(oddsRaw) && Math.abs(Number(oddsRaw)) >= 100;
    if (!oddsValid) addHard("invalid-odds", "Invalid or missing book odds (American odds must be at least ±100).");

    const stakeRaw = isEntryObject ? entry.stakeUnits : null;
    const stakeValid = isFiniteNumber(stakeRaw) && Number(stakeRaw) > 0;
    const stakePct = stakeValid ? Number(stakeRaw) : 0;
    if (!stakeValid) addHard("invalid-stake", "Invalid or zero stake size; a positive stake is required.");

    if (isEntryObject && entry.missingModelData === true) {
      addHard("missing-model-data", "Model data is missing for this selection.");
    } else if (isEntryObject) {
      const probRaw = entry.modelProb ?? entry.modelProbability;
      const probValid = isFiniteNumber(probRaw) && Number(probRaw) > 0 && Number(probRaw) < 1;
      if (!probValid) addHard("missing-model-data", "Model probability is missing or invalid.");
    } else {
      addHard("missing-model-data", "Model data is missing for this selection.");
    }

    if (isEntryObject && String(entry.type || "").toUpperCase() === "PROP") {
      const evRaw = entry.evPct;
      if (!(isFiniteNumber(evRaw) && Number(evRaw) > 0)) {
        addHard("non-positive-edge", "Prop edge is missing or not positive.");
      }
    }

    let quoteTimestampMs = null;
    if (isEntryObject) {
      const ts = resolveProviderTimestamp(entry);
      quoteTimestampMs = ts.ms;
      if (ts.ms === null) {
        addHard(
          ts.reason === "unverified-provider-timestamp" ? "unverified-provider-timestamp" : "missing-provider-timestamp",
          ts.reason === "unverified-provider-timestamp"
            ? "Provider quote timestamp is marked unverified."
            : "Provider quote timestamp is missing or unreadable; capture time is not a substitute."
        );
      } else if (ts.ms > nowMs) {
        addHard("future-quote", "Provider quote timestamp is in the future.");
      } else if (nowMs - ts.ms > limits.maxQuoteAgeMs) {
        const ageMin = (nowMs - ts.ms) / 60000;
        const limitMin = limits.maxQuoteAgeMs / 60000;
        addHard("stale-quote", `Quote is stale (${ageMin.toFixed(1)} min old; limit ${limitMin.toFixed(1)} min).`);
      }
    } else {
      addHard("missing-provider-timestamp", "Provider quote timestamp is missing or unreadable; capture time is not a substitute.");
    }

    const openExposurePct = summary.openExposurePct;
    const residualPct = Math.max(0, limits.grossPct - openExposurePct);
    const grossHalt = residualPct <= limits.haltResidualPct + 1e-9;
    if (grossHalt) {
      addHard(
        "gross-exposure-halt",
        `Gross exposure cap reached: ${formatPct(openExposurePct)} open, residual ${formatPct(residualPct)} (halt threshold ${formatPct(limits.haltResidualPct)}).`
      );
    } else if (stakeValid && openExposurePct + stakePct > limits.grossPct + 1e-9) {
      addHard(
        "gross-exposure-cap",
        `New stake would exceed the ${formatPct(limits.grossPct)} gross exposure cap (${formatPct(openExposurePct + stakePct)} projected).`
      );
    }

    if (summary.currentDrawdownPct >= limits.drawdownHaltPct) {
      addHard(
        "drawdown-halt",
        `Drawdown halt: current drawdown ${formatPct(summary.currentDrawdownPct)} reaches the ${formatPct(limits.drawdownHaltPct)} halt limit.`
      );
    }

    if (stakeValid) {
      if (stakePct > limits.singleBetPct + 1e-9) {
        addAdvisory(
          "single-bet-cap",
          `Single-bet exposure ${formatPct(stakePct)} exceeds the ${formatPct(limits.singleBetPct)} safety limit.`
        );
      }
      if (isEntryObject) {
        const gameKey = normalizeGameKey(entry);
        if (gameKey) {
          const sameGameProjected = (summary.sameGame.get(gameKey) || 0) + stakePct;
          if (sameGameProjected > limits.sameGamePct + 1e-9) {
            addAdvisory(
              "same-game-cap",
              `Same-game exposure ${formatPct(sameGameProjected)} exceeds the ${formatPct(limits.sameGamePct)} concentration limit.`
            );
          }
        }
        const league = normalizeLeague(entry);
        if (league) {
          const leagueProjected = (summary.league.get(league) || 0) + stakePct;
          if (leagueProjected > limits.leaguePct + 1e-9) {
            addAdvisory(
              "league-cap",
              `League exposure ${formatPct(leagueProjected)} exceeds the ${formatPct(limits.leaguePct)} concentration limit.`
            );
          }
        }
        const book = normalizeBook(entry);
        if (book) {
          const bookProjected = (summary.book.get(book) || 0) + stakePct;
          if (bookProjected > limits.bookPct + 1e-9) {
            addAdvisory(
              "book-cap",
              `Sportsbook exposure ${formatPct(bookProjected)} exceeds the ${formatPct(limits.bookPct)} concentration limit.`
            );
          }
        }
      }
    }

    if (summary.currentDrawdownPct < limits.drawdownHaltPct) {
      if (summary.currentDrawdownPct >= limits.drawdownReducePct) {
        addAdvisory(
          "drawdown-reduce",
          `Drawdown ${formatPct(summary.currentDrawdownPct)} requires REDUCE confirmation (${formatPct(limits.drawdownReducePct)} threshold; Kelly throttled to 0.5x).`
        );
      } else if (summary.currentDrawdownPct >= limits.drawdownCautionPct) {
        addAdvisory(
          "drawdown-caution",
          `Drawdown ${formatPct(summary.currentDrawdownPct)} requires CAUTION confirmation (${formatPct(limits.drawdownCautionPct)} threshold; Kelly throttled to 0.75x).`
        );
      }
    }

    const hardBlocked = hardBlocks.length > 0;
    const requiresOverride = !hardBlocked && advisoryWarnings.length > 0;
    const overrideRequested = opts.allowOverride === true;
    const overridden = requiresOverride && overrideRequested;
    const allowed = hardBlocked ? false : (requiresOverride ? overridden : true);
    const reasons = [...hardBlocks, ...advisoryWarnings];
    const stakeProjectedPct = stakeValid ? openExposurePct + stakePct : openExposurePct;
    const throttleMultiplier = summary.currentDrawdownPct >= limits.drawdownHaltPct ? 0
      : (summary.currentDrawdownPct >= limits.drawdownReducePct ? 0.5
        : (summary.currentDrawdownPct >= limits.drawdownCautionPct ? 0.75 : 1));
    const metrics = {
      stakePct: Number(stakePct.toFixed(4)),
      openExposurePct: Number(openExposurePct.toFixed(4)),
      projectedOpenExposurePct: Number(stakeProjectedPct.toFixed(4)),
      residualPct: Number(residualPct.toFixed(4)),
      grossPct: limits.grossPct,
      currentDrawdownPct: Number(summary.currentDrawdownPct.toFixed(4)),
      maxDrawdownPct: Number(summary.maxDrawdownPct.toFixed(4)),
      quoteTimestampMs,
      quoteAgeMs: quoteTimestampMs !== null && quoteTimestampMs <= nowMs ? nowMs - quoteTimestampMs : null
    };

    return {
      allowed,
      blocked: !allowed,
      hardBlocked,
      requiresOverride,
      overrideRequested,
      overridden,
      overrideUsed: overridden,
      canOverride: !hardBlocked,
      reasons,
      hardBlocks,
      advisoryWarnings,
      riskWarnings: overridden ? advisoryWarnings.map((r) => r.message) : [],
      throttleMultiplier,
      limits,
      metrics
    };
  }

  function formatRiskGateReason(result) {
    if (!result || typeof result !== "object") return "Risk gate unavailable.";
    const hard = Array.isArray(result.hardBlocks) ? result.hardBlocks : [];
    const advisory = Array.isArray(result.advisoryWarnings) ? result.advisoryWarnings : [];
    if (result.hardBlocked || hard.length) {
      return `Blocked: ${hard.map((r) => r.message).join(" ")}`;
    }
    if (result.overridden) {
      return `Override used: ${advisory.map((r) => r.message).join(" ")}`;
    }
    if (result.requiresOverride || advisory.length) {
      return `Blocked — explicit override required: ${advisory.map((r) => r.message).join(" ")}`;
    }
    return "Risk checks passed.";
  }

  return Object.freeze({
    DEFAULT_LIMITS,
    evaluateLedgerEntryRisk,
    formatRiskGateReason,
    resolveProviderTimestamp,
    normalizeOpenStakePct
  });
});
