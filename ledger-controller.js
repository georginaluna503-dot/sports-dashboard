/* ═══════════════════════════════════════════════════════════════════════
 * ledger-controller.js — Bet Ledger Logging, Auto-Grading & CSV/JSON I/O
 *
 * Developer Notes:
 * - Extracted from app-ui.js. Configured via LedgerController.configure(host)
 *   and LedgerController.init(). Grades OPEN MARKET and PROP bets against
 *   concluded ESPN scores and playerStats, and handles CSV/JSON round-trips.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./ledger-risk-gate.js"));
  } else {
    root.LedgerController = factory(root.LedgerRiskGate || null);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(RiskGate) {
  "use strict";
  // observed-market-integrity-v1

  let _host = null;
  let _logMarketById = null;
  let _logPropById = null;

  // Combo prop markets are stored as component stats. Keep this map aligned
  // with getPlayerStatProfile in engine-features.js so grading sums the same parts.
  const PROP_COMBO_DEPS = Object.freeze({
    pra: ["points", "rebounds", "assists"],
    pts_rebs: ["points", "rebounds"],
    pts_asts: ["points", "assists"],
    rebs_asts: ["rebounds", "assists"],
    blks_stls: ["blocks", "steals"],
    goal_assist: ["goals", "assists"],
    rush_rec_yards: ["rushing_yards", "receiving_yards"]
  });

  function explicitFiniteNumber(raw) {
    if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") return null;
    const n = Number(raw);
    return Number.isFinite(n) ? n : null;
  }

  function timestampMs(raw) {
    if (raw === null || raw === undefined || raw === "" || typeof raw === "boolean") return null;
    if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? (raw < 1e12 ? raw * 1000 : raw) : null;
    const s = String(raw).trim();
    if (!s) return null;
    if (/^\d{10,13}$/.test(s)) {
      const n = Number(s);
      return n > 0 ? (n < 1e12 ? n * 1000 : n) : null;
    }
    const parsed = Date.parse(s);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  function gameOutcomeTimeMs(game) {
    if (!game || typeof game !== "object") return null;
    for (const raw of [game.outcomeAvailableAt, game.completedAt, game.endTimestamp, game.finalAt, game.startTimestamp]) {
      const ms = timestampMs(raw);
      if (ms !== null) return ms;
    }
    return null;
  }

  // INSTITUTIONAL: Write-ahead log for ledger mutations. Each mutation is
  // journaled before it changes memory and cleared only after the primary
  // durable ledger write reports success.
  const WAL_STORAGE_KEY = "sports_ledger_wal_v1";
  const WAL_MAX_ENTRIES = 500;

  function getWalStorage() {
    try {
      if (typeof localStorage !== "undefined" && localStorage &&
          typeof localStorage.getItem === "function" &&
          typeof localStorage.setItem === "function") return localStorage;
    } catch (_) {}
    return null;
  }
  function readWalEntries() {
    const storage = getWalStorage();
    if (!storage) return [];
    try {
      const raw = storage.getItem(WAL_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter(e => e && typeof e === "object" && typeof e.id === "string" && typeof e.type === "string")
        : [];
    } catch (_) { return []; }
  }
  function writeWalEntries(entries) {
    const storage = getWalStorage();
    if (!storage) return false;
    try {
      storage.setItem(WAL_STORAGE_KEY, JSON.stringify(entries.slice(-WAL_MAX_ENTRIES)));
      return true;
    } catch (_) { return false; }
  }
  function appendWalEntry(type, payload) {
    const entryType = typeof type === "string" ? type.trim() : "";
    if (!entryType) return null;
    const wal = readWalEntries();
    const entry = {
      id: `wal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      ts: Date.now(),
      type: entryType,
      payload: payload && typeof payload === "object" ? payload : {}
    };
    wal.push(entry);
    if (wal.length > WAL_MAX_ENTRIES) wal.splice(0, wal.length - WAL_MAX_ENTRIES);
    return writeWalEntries(wal) ? entry.id : null;
  }
  function clearWalEntry(entryId) {
    if (entryId === null || entryId === undefined || entryId === "") return false;
    const wal = readWalEntries();
    const next = wal.filter(e => e.id !== entryId);
    if (next.length === wal.length) return false;
    return writeWalEntries(next);
  }
  function listWalEntries() { return readWalEntries(); }

  function applyWalEntryToLedger(ledger, entry) {
    if (!Array.isArray(ledger) || !entry || typeof entry !== "object") return false;
    const p = entry.payload && typeof entry.payload === "object" ? entry.payload : {};
    if (entry.type === "bet:append" && p.entry && typeof p.entry === "object" && p.entry.id !== undefined) {
      const id = String(p.entry.id);
      const idx = ledger.findIndex(b => b && b.id !== undefined && String(b.id) === id);
      // A stale append must never overwrite a newer durable version of the bet.
      if (idx >= 0) return false;
      ledger.push(p.entry);
      return true;
    }
    if (entry.type === "bet:upsert" && Array.isArray(p.entries)) {
      const previous = p.previous && typeof p.previous === "object" ? p.previous : {};
      let changed = false;
      for (const item of p.entries) {
        if (!item || typeof item !== "object" || item.id === undefined || item.id === null) continue;
        const id = String(item.id);
        const idx = ledger.findIndex(b => b && b.id !== undefined && String(b.id) === id);
        if (idx < 0) { ledger.push(item); changed = true; continue; }
        const currentJson = JSON.stringify(ledger[idx]);
        if (currentJson === JSON.stringify(item)) continue;
        // Only replace a row that still matches the pre-import snapshot.
        if (Object.prototype.hasOwnProperty.call(previous, id) &&
            currentJson === JSON.stringify(previous[id])) {
          ledger[idx] = item;
          changed = true;
        }
      }
      return changed;
    }
    if (entry.type === "bet:patch" && p.id !== undefined && p.id !== null && p.patch && typeof p.patch === "object") {
      const target = ledger.find(b => b && b.id !== undefined && String(b.id) === String(p.id));
      if (!target) return false;
      if (p.fromStatus !== undefined && p.fromStatus !== null) {
        const currentStatus = String(target.status || "OPEN").toUpperCase();
        const fromStatus = String(p.fromStatus).toUpperCase();
        const patchStatus = p.patch.status !== undefined ? String(p.patch.status).toUpperCase() : null;
        if (patchStatus !== null && currentStatus === patchStatus) return false;
        if (currentStatus !== fromStatus) return false;
      }
      Object.assign(target, p.patch);
      return true;
    }
    if (entry.type === "bet:delete" && p.id !== undefined && p.id !== null) {
      const idx = ledger.findIndex(b => b && b.id !== undefined && String(b.id) === String(p.id));
      if (idx < 0) return false;
      // Only delete the exact row that was journaled.
      if (p.previous && typeof p.previous === "object" &&
          JSON.stringify(ledger[idx]) !== JSON.stringify(p.previous)) return false;
      ledger.splice(idx, 1);
      return true;
    }
    if (entry.type === "ledger:clear") {
      if (!Array.isArray(p.ids)) return false;
      const ids = new Set(p.ids.map(id => String(id)));
      const before = ledger.length;
      for (let i = ledger.length - 1; i >= 0; i--) {
        if (ledger[i] && ledger[i].id !== undefined && ids.has(String(ledger[i].id))) ledger.splice(i, 1);
      }
      return ledger.length !== before;
    }
    return false;
  }

  function recoverLedgerWal(ledgerOrOptions) {
    const explicitLedger = Array.isArray(ledgerOrOptions) ? ledgerOrOptions : null;
    const opts = explicitLedger ? {} : (ledgerOrOptions && typeof ledgerOrOptions === "object" ? ledgerOrOptions : {});
    let ledger = explicitLedger;
    if (!ledger) {
      const state = _host && typeof _host.getState === "function" ? _host.getState() : null;
      if (!state) return 0;
      if (!Array.isArray(state.betLedger)) state.betLedger = [];
      ledger = state.betLedger;
    }
    const wal = readWalEntries();
    if (!wal.length) return 0;
    let applied = 0;
    for (const entry of wal) {
      if (applyWalEntryToLedger(ledger, entry)) applied++;
    }
    if (opts.persist === true && !explicitLedger && _host && typeof _host.saveDataCache === "function") {
      let saved;
      try { saved = _host.saveDataCache(); } catch (_) { saved = false; }
      if (saved !== false) {
        const appliedIds = new Set(wal.map(e => e.id));
        writeWalEntries(readWalEntries().filter(e => !appliedIds.has(e.id)));
      }
    }
    return applied;
  }

  function persistLedgerCache() {
    if (!_host || typeof _host.saveDataCache !== "function") return false;
    let saved;
    try { saved = _host.saveDataCache(); } catch (_) { saved = false; }
    return saved !== false;
  }
  function runLedgerTransaction(type, payload, mutate) {
    const walId = appendWalEntry(type, payload);
    mutate();
    const saved = persistLedgerCache();
    if (saved) clearWalEntry(walId);
    return saved;
  }

  function impliedProbFromOddsForFeedback(odds) {
    if (odds === null || odds === undefined || odds === "" || typeof odds === "boolean") return null;
    const o = Number(odds);
    if (!Number.isFinite(o) || o === 0) return null;
    return o > 0 ? 100 / (o + 100) : Math.abs(o) / (Math.abs(o) + 100);
  }

  function finiteProbabilityForFeedback(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
  }

  function computeLedgerExecutionFeedback(ledgerEntries, minSampleSize = 8) {
    const rows = Array.isArray(ledgerEntries) ? ledgerEntries : [];
    const minN = Math.max(1, Math.round(Number(minSampleSize) || 8));
    const buckets = {};
    for (const bet of rows) {
      if (!bet || typeof bet !== "object") continue;
      const sport = String(bet.sport || "all").toLowerCase();
      const market = String(bet.market || bet.betType || bet.type || "all").toLowerCase();
      const key = `${sport}::${market}`;
      const pModel = finiteProbabilityForFeedback(bet.modelProb ?? bet.predictedProb);
      const pTaken = finiteProbabilityForFeedback(bet.takenImpliedProb ?? bet.impliedProb) ?? impliedProbFromOddsForFeedback(bet.odds);
      if (pModel === null || pTaken === null) continue;
      const directClose = finiteProbabilityForFeedback(bet.closingImpliedProb ?? bet.closingProb) ?? impliedProbFromOddsForFeedback(bet.closingOdds);
      const clvPctRaw = Number(bet.clvPct);
      const hasClvPct = bet.clvPct !== null && bet.clvPct !== undefined && bet.clvPct !== "" && Number.isFinite(clvPctRaw);
      const pClose = directClose !== null ? directClose : (hasClvPct ? Math.max(0, Math.min(1, pTaken + clvPctRaw / 100)) : null);
      if (!buckets[key]) {
        buckets[key] = { count: 0, clvCount: 0, sumPredictedEdge: 0, sumRealizedClv: 0, brierSum: 0, gradedCount: 0 };
      }
      const b = buckets[key];
      b.count += 1;
      b.sumPredictedEdge += (pModel - pTaken);
      if (pClose !== null && pClose > 0 && pClose < 1) {
        b.clvCount += 1;
        b.sumRealizedClv += (pClose - pTaken);
      }
      const status = String(bet.status || bet.result || "").toUpperCase();
      const isWin = bet.outcome === 1 || status === "WIN";
      const isLoss = bet.outcome === 0 || status === "LOSS";
      if (isWin || isLoss) {
        const y = isWin ? 1 : 0;
        b.brierSum += Math.pow(pModel - y, 2);
        b.gradedCount += 1;
      }
    }
    const adjustments = {};
    for (const [k, b] of Object.entries(buckets)) {
      if (b.clvCount < minN) {
        adjustments[k] = { edgeHaircutProb: 0, kellyMultiplierDampener: 1, sampleSize: b.clvCount, status: "insufficient_sample" };
        continue;
      }
      const avgPredEdge = b.sumPredictedEdge / b.count;
      const avgRealizedClv = b.sumRealizedClv / b.clvCount;
      const slippageGap = Math.max(0, avgPredEdge - avgRealizedClv);
      const credibility = b.clvCount / (b.clvCount + 15);
      const haircut = Math.max(0, Math.min(0.045, credibility * slippageGap));
      const kellyDampener = avgRealizedClv < 0 ? Math.max(0.35, 1 - credibility * 0.5) : 1;
      adjustments[k] = {
        edgeHaircutProb: haircut,
        kellyMultiplierDampener: kellyDampener,
        avgPredictedEdge: avgPredEdge,
        avgRealizedClv: avgRealizedClv,
        realizedBrier: b.gradedCount > 0 ? (b.brierSum / b.gradedCount) : null,
        sampleSize: b.clvCount,
        status: "active_feedback"
      };
    }
    const marketAliases = {
      moneyline: ["market", "ml", "moneyline-two-way", "moneyline-three-way"],
      ml: ["market", "moneyline", "moneyline-two-way", "moneyline-three-way"],
      spread: ["market", "spread"],
      total: ["market", "total"],
      market: ["moneyline", "ml", "spread", "total"],
      "moneyline-two-way": ["market", "moneyline", "ml"],
      "moneyline-three-way": ["market", "moneyline", "ml"]
    };
    return {
      generatedAtMs: Date.now(),
      buckets: adjustments,
      getHaircutFor(sport, market) {
        const sp = String(sport || "all").toLowerCase();
        const m = String(market || "all").toLowerCase();
        const direct = adjustments[`${sp}::${m}`];
        if (direct) return direct;
        const candidates = marketAliases[m] || [];
        for (const alias of candidates) {
          const hit = adjustments[`${sp}::${alias}`];
          if (hit) return hit;
        }
        for (const key of [m, ...candidates]) {
          const hit = adjustments[`all::${key}`];
          if (hit) return hit;
        }
        return { edgeHaircutProb: 0, kellyMultiplierDampener: 1, status: "default" };
      }
    };
  }

  function configure(host) {
    _host = host;
  }

  function isRiskOverrideChecked() {
    try {
      const el = typeof document !== "undefined" ? document.getElementById("chkRiskOverride") : null;
      return Boolean(el && el.checked === true);
    } catch (_) { return false; }
  }

  function setLedgerRiskFeedback(text) {
    try {
      const el = typeof document !== "undefined" ? document.getElementById("ledgerRiskFeedback") : null;
      if (el) el.textContent = String(text || "");
    } catch (_) {}
  }

  function runRiskGate(entry, ledger, nowMs) {
    if (!RiskGate || typeof RiskGate.evaluateLedgerEntryRisk !== "function") {
      const messages = [{ code: "risk-gate-unavailable", kind: "hard", message: "Ledger risk gate module is not loaded." }];
      return {
        allowed: false, blocked: true, hardBlocked: true, requiresOverride: false,
        overrideRequested: false, overridden: false, overrideUsed: false, canOverride: false,
        reasons: messages, hardBlocks: messages, advisoryWarnings: [], riskWarnings: []
      };
    }
    let policy = null;
    try {
      const qe = (typeof window !== "undefined" && window.QuantEngine) ||
        (typeof globalThis !== "undefined" && /** @type {any} */ (globalThis).QuantEngine) || null;
      if (qe && typeof qe.getPortfolioRiskPolicy === "function") policy = qe.getPortfolioRiskPolicy();
    } catch (_) { policy = null; }
    return RiskGate.evaluateLedgerEntryRisk(entry, ledger, {
      nowMs,
      allowOverride: isRiskOverrideChecked(),
      policy
    });
  }

  function riskGateText(gate) {
    if (RiskGate && typeof RiskGate.formatRiskGateReason === "function") return RiskGate.formatRiskGateReason(gate);
    const reasons = gate && Array.isArray(gate.reasons) ? gate.reasons : [];
    const text = reasons.map(r => r && r.message).filter(Boolean).join(" ");
    return gate && gate.blocked ? `Blocked: ${text || "risk check failed"}` : "Risk checks passed.";
  }

  const SETTLEMENT_VERSION = "espn-settlement-v2";
  const REGRADABLE_STATUSES = new Set(["WIN", "LOSS", "PUSH"]);

  function settlementStatusOf(g) {
    if (!g || typeof g !== "object") return { final: false, voided: false, postponed: false, label: "" };
    const st = String(g.statusState || "").trim().toLowerCase();
    const text = [g.status, g.statusDetail, g.statusDescription].filter(Boolean).join(" ").trim();
    const low = text.toLowerCase();
    const voided = st === "canceled" || st === "cancelled" || /\b(canceled|cancelled|abandoned|annulled|void)\b/.test(low);
    const postponed = !voided && (st === "postponed" || st === "suspended" || /\b(postponed|suspended|delayed)\b/.test(low));
    const final = !voided && !postponed && (
      g.completed === true ||
      st === "post" || st === "final" || st === "completed" ||
      (st !== "pre" && st !== "in" && /\b(final|completed|full time|ft)\b/.test(low))
    );
    return { final, voided, postponed, label: text || st };
  }

  function soccerNeedsRegulationScore(g) {
    if (!g || String(g.sport || "").toLowerCase() !== "soccer") return false;
    const text = [g.status, g.statusDetail, g.statusDescription].filter(Boolean).join(" ").toLowerCase();
    return /\b(aet|pens|penalties|penalty shootout|extra time)\b/.test(text) ||
      (/\bet\b/.test(text) && /\b(final|ft)\b/.test(text));
  }

  function autoGradeBetLedger() {
    if (!_host) return 0;
    const {
      getState, ratingStore, isGameConcluded, impliedProb,
      canonicalPlayerKey, canonicalPropMarketKey, renderAll, logTerminal
    } = _host;
    const recoveredWalIds = listWalEntries().map(e => e.id);
    recoverLedgerWal();
    const state = getState();
    if (!Array.isArray(state.betLedger) || !state.betLedger.length) return 0;
    const defaultStake = (b) => {
      const raw = b.stakeUnits;
      return raw !== null && raw !== undefined && raw !== "" && Number.isFinite(Number(raw)) && Number(raw) > 0 ? Number(raw) : 1;
    };
    const decimalOf = (b) => Number(b.odds) > 0 ? 1 + Number(b.odds) / 100 : (Number(b.odds) < 0 ? 1 + 100 / Math.abs(Number(b.odds)) : 1.91);
    const pnlOf = (outcome, stake, dec) => outcome === "WIN" ? Number((stake * (dec - 1)).toFixed(2)) : (outcome === "LOSS" ? Number((-stake).toFixed(2)) : 0);
    const outcomeValue = (outcome) => outcome === "WIN" ? 1 : (outcome === "LOSS" ? 0 : null);
    const clvPatchFor = (b, patch, g) => {
      const side = String(b.side || "").toUpperCase();
      const snap = state.pregameSnapshots?.[g.id] || (b.gameId ? state.pregameSnapshots?.[b.gameId] : null);
      if (!snap || typeof impliedProb !== "function") return;
      const rawClose = side === "HOME" ? snap.closeHomeMl : (side === "AWAY" ? snap.closeAwayMl : (side === "DRAW" ? snap.closeDrawMl : null));
      const cOdds = explicitFiniteNumber(rawClose);
      const betP = impliedProb(Number(b.odds));
      const closeP = cOdds !== null ? impliedProb(cOdds) : NaN;
      if (Number.isFinite(betP) && Number.isFinite(closeP)) {
        patch.closingOdds = cOdds;
        // Positive CLV = the closing price is better than the price taken.
        patch.clvPct = Number(((closeP - betP) * 100).toFixed(2));
      }
    };
    const settlementMeta = (g, label) => {
      const source = String(g?.source || "").trim();
      return {
        settlementSource: !source || /espn/i.test(source) ? "ESPN" : source,
        settlementGameId: g?.id ?? null,
        settlementStatus: label || "FINAL",
        gradedBy: "auto",
        gradingVersion: SETTLEMENT_VERSION,
        gradedAt: Date.now(),
        pendingReason: null
      };
    };
    const correctionHistory = (b, fromStatus, toStatus, fromPnl, toPnl, reason, extra) => {
      const at = Date.now();
      const entry = { at, fromStatus, toStatus, fromPnl, toPnl, reason, ...(extra || {}) };
      return { regradedAt: at, gradeHistory: [...(Array.isArray(b.gradeHistory) ? b.gradeHistory : []), entry].slice(-10) };
    };
    const stampOutcomeTime = (b, patch, g, isOpen) => {
      const prev = explicitFiniteNumber(b.outcomeAvailableAt);
      if (isOpen || prev === null) patch.outcomeAvailableAt = gameOutcomeTimeMs(g) ?? prev ?? Date.now();
    };
    const scoreById = new Map();
    for (const g of (state.scores || [])) {
      if (!g) continue;
      if (g.id !== undefined && g.id !== null) scoreById.set(String(g.id), g);
      if (g.espnEventId !== undefined && g.espnEventId !== null) scoreById.set(String(g.espnEventId), g);
    }
    const plans = [];
    for (const b of state.betLedger) {
      if (!b || typeof b !== "object") continue;
      const currentStatus = String(b.status || "OPEN").toUpperCase();
      const isOpen = currentStatus === "OPEN";
      if (!isOpen && !(REGRADABLE_STATUSES.has(currentStatus) && b.manual !== true && b.locked !== true)) continue;
      if (b.odds === null || b.odds === undefined || b.odds === "" ||
          !Number.isFinite(Number(b.odds)) || Math.abs(Number(b.odds)) < 100)
        continue;
      const g = (b.gameId ? scoreById.get(String(b.gameId)) : null) ||
        (b.espnEventId ? scoreById.get(String(b.espnEventId)) : null) ||
        (b.eventId ? scoreById.get(String(b.eventId)) : null);
      if (isOpen && g) {
        const ss = settlementStatusOf(g);
        if (ss.voided) {
          plans.push({ bet: b, patch: {
            status: "VOID", outcome: null, pnlUnits: 0,
            outcomeAvailableAt: b.outcomeAvailableAt ?? gameOutcomeTimeMs(g) ?? Date.now(),
            settlementReason: "canceled-or-abandoned-game",
            ...settlementMeta(g, "VOID")
          } });
          continue;
        }
        if (ss.postponed) {
          if (b.pendingReason !== "postponed") plans.push({ bet: b, patch: { pendingReason: "postponed" } });
          continue;
        }
      }
      if (b.type === "MARKET" && (b.gameId || b.espnEventId || b.eventId)) {
        if (!g) continue;
        const ss = settlementStatusOf(g);
        if (!ss.final || !isGameConcluded(g)) continue;
        const hs = explicitFiniteNumber(g.homeScore), as = explicitFiniteNumber(g.awayScore);
        if (hs === null || as === null) continue;
        const sport = String(b.sport || g.sport || "").toLowerCase();
        // Soccer 1X2 settles on 90 minutes. Without regulation scores, an
        // extra-time or shootout final cannot be graded safely.
        if (sport === "soccer" && soccerNeedsRegulationScore(g)) continue;
        const side = String(b.side || "").toUpperCase();
        // Soccer moneyline is a 3-way market: a draw is a LOSS, not a PUSH.
        let outcome = null;
        if (side === "HOME") outcome = hs > as ? "WIN" : (hs < as ? "LOSS" : (sport === "soccer" ? "LOSS" : "PUSH"));
        else if (side === "AWAY") outcome = as > hs ? "WIN" : (as < hs ? "LOSS" : (sport === "soccer" ? "LOSS" : "PUSH"));
        else if (side === "DRAW") outcome = hs === as ? "WIN" : "LOSS";
        if (!outcome) continue;
        const pnl = pnlOf(outcome, defaultStake(b), decimalOf(b));
        const prevPnl = explicitFiniteNumber(b.pnlUnits);
        if (!isOpen && currentStatus === outcome && prevPnl !== null && Math.abs(prevPnl - pnl) <= 0.005) continue;
        const patch = {
          status: outcome,
          outcome: outcomeValue(outcome),
          pnlUnits: pnl,
          ...settlementMeta(g, ss.label || "FINAL")
        };
        stampOutcomeTime(b, patch, g, isOpen);
        clvPatchFor(b, patch, g);
        if (!isOpen) Object.assign(patch, correctionHistory(b, currentStatus, outcome, prevPnl, pnl, "score-correction", { score: `${as}-${hs}` }));
        plans.push({ bet: b, patch });
      } else if (b.type === "PROP" && b.player && b.market) {
        const line = explicitFiniteNumber(b.line);
        const side = String(b.side || "").trim().toUpperCase();
        if (line === null || (side !== "OVER" && side !== "UNDER")) continue;
        const ss = g ? settlementStatusOf(g) : null;
        if (ss && (!ss.final || !isGameConcluded(g))) continue;
        const sport = String(b.sport || g?.sport || "basketball").toLowerCase();
        const marks = (k) => canonicalPropMarketKey(k, sport);
        const mktNorm = marks(b.market);
        if (!mktNorm) continue;
        const pkBare = canonicalPlayerKey(b.player);
        const pKey = `${sport}|${pkBare}`;
        const pStat = ratingStore.playerStats.get(pKey) || ratingStore.playerStats.get(pkBare);
        const evId = String(b.espnEventId || g?.espnEventId || g?.id || b.gameId || "");
        const statByKey = (key) => pStat?.stats?.[key] || Object.entries(pStat?.stats || {}).find(([k]) => marks(k) === key)?.[1];
        const actualFromStat = (key, stObj) => {
          const kvVal = (evId && stObj?.keyedVals && Object.prototype.hasOwnProperty.call(stObj.keyedVals, evId)) ? stObj.keyedVals[evId] : undefined;
          if (kvVal !== undefined) return kvVal;
          const samples = stObj?.samples?.[key] || stObj?.history?.[key] || pStat?.samples?.[key] || pStat?.history?.[key] || [];
          const matched = Array.isArray(samples) ? samples.find(s => evId && String(s?.sampleKey || "").startsWith(`${evId}|`)) : null;
          return matched?.value ?? matched?.v;
        };
        let rawActual = actualFromStat(mktNorm, statByKey(mktNorm));
        const comboDeps = PROP_COMBO_DEPS[mktNorm];
        if (comboDeps && explicitFiniteNumber(rawActual) === null) {
          let comboSum = 0;
          let comboComplete = true;
          for (const dep of comboDeps) {
            const depVal = explicitFiniteNumber(actualFromStat(dep, statByKey(dep)));
            if (depVal === null) { comboComplete = false; break; }
            comboSum += depVal;
          }
          if (comboComplete) rawActual = Number(comboSum.toFixed(4));
        }
        const actual = explicitFiniteNumber(rawActual);
        if (actual === null) continue;
        const outcome = actual === line ? "PUSH" : (side === "OVER" ? (actual > line ? "WIN" : "LOSS") : (actual < line ? "WIN" : "LOSS"));
        const pnl = pnlOf(outcome, defaultStake(b), decimalOf(b));
        const prevPnl = explicitFiniteNumber(b.pnlUnits);
        const prevActual = explicitFiniteNumber(b.actualValue);
        const sameActual = prevActual !== null && Math.abs(prevActual - actual) <= 1e-6;
        if (!isOpen && currentStatus === outcome && prevPnl !== null && Math.abs(prevPnl - pnl) <= 0.005 && sameActual) continue;
        const patch = {
          status: outcome,
          outcome: outcomeValue(outcome),
          actualValue: actual,
          actualValueSource: "espn-boxscore",
          pnlUnits: pnl,
          ...settlementMeta(g, ss ? (ss.label || "FINAL") : "STATS")
        };
        stampOutcomeTime(b, patch, g, isOpen);
        if (!isOpen) Object.assign(patch, correctionHistory(b, currentStatus, outcome, prevPnl, pnl, "stat-correction", { actualValue: actual }));
        plans.push({ bet: b, patch });
      }
    }
    if (!plans.length) {
      if (recoveredWalIds.length) {
        const saved = persistLedgerCache();
        if (saved) for (const id of recoveredWalIds) clearWalEntry(id);
      }
      return 0;
    }
    const walIds = [];
    for (const { bet, patch } of plans) {
      const fromStatus = String(bet.status || "OPEN").toUpperCase();
      if (bet.id !== undefined && bet.id !== null) {
        const walId = appendWalEntry("bet:patch", { id: bet.id, patch, fromStatus });
        if (walId) walIds.push(walId);
      }
      Object.assign(bet, patch);
    }
    const saved = persistLedgerCache();
    if (saved) for (const id of [...recoveredWalIds, ...walIds]) clearWalEntry(id);
    renderAll();
    logTerminal("LEDGER", `Auto-graded ${plans.length} completed picks against ESPN final scores.`);
    return plans.length;
  }

  function init() {
    if (!_host || typeof document === "undefined") return;
    const {
      getState, evaluateAllMatchups, findPropByIdAnyStore, impliedProb,
      saveDataCache, renderAll, renderBetLedger, downloadJsonFile, logTerminal
    } = _host;

    function logMarketById(gid) {
      const state = getState();
      const g = (state.scores || []).find(s => String(s.id) === String(gid));
      if (!g) return;
      const m = evaluateAllMatchups([g])[0];
      if (!m) return;
      if (m.missingModelData) {
        logTerminal("WARN", `Cannot log ${m.away} @ ${m.home}: missing matchup data.`, "warn");
        return;
      }
      if (m.sizingEligible !== true || m.mlSignal === "PASS") {
        logTerminal("WARN", `Cannot log ${m.away} @ ${m.home}: quote or signal is ineligible for sizing.`, "warn");
        return;
      }
      const side = String(m.mlRecSide || "").toUpperCase();
      const odds = Number(m.mlRecOdds);
      const prob = Number(m.mlRecProb);
      if (!side || !Number.isFinite(odds) || Math.abs(odds) < 100 || !Number.isFinite(prob) || prob <= 0 || prob >= 1) {
        logTerminal("WARN", `Cannot log ${m.away} @ ${m.home}: no valid moneyline price.`, "warn");
        return;
      }
      const kellyPct = Number(m.mlKelly);
      let stake = Number.isFinite(kellyPct) && kellyPct > 0 ? kellyPct : 0;
      if (stake <= 0) {
        logTerminal("WARN", `Cannot log ${m.away} @ ${m.home}: zero-size market signal.`, "warn");
        return;
      }
      const teamName = side === "HOME" ? m.home : (side === "AWAY" ? m.away : "Draw");
      const ev = Number(m.mlEv);
      const predictionAt = Date.now();
      const kickoffAt = Number.isFinite(Number(g.startTimestamp)) && Number(g.startTimestamp) > 0 ? Number(g.startTimestamp) : null;
      const eventId = String(g.id);
      const quoteBookName = side === "AWAY" ? (m.awayMlBook || m.bookName || null)
        : (side === "HOME" ? (m.homeMlBook || m.bookName || null) : (m.bookName || null));
      const bookObj = (Array.isArray(g.allOdds) ? g.allOdds : []).find(b =>
        b && String(b.providerName || b.book || "") === String(quoteBookName || "")) || null;
      const pairHome = Number(bookObj?.homeMl ?? m.effHomeMl);
      const pairAway = Number(bookObj?.awayMl ?? m.effAwayMl);
      const validPairOdds = Number.isFinite(pairHome) && Math.abs(pairHome) >= 100 &&
        Number.isFinite(pairAway) && Math.abs(pairAway) >= 100;
      const sameBookPair = !m.isLineShoppingBest ||
        (m.homeMlBook && m.awayMlBook && m.homeMlBook === m.awayMlBook);
      const isSoccerThreeWay = String(m.sport || g.sport || "").toLowerCase() === "soccer";
      const synchronizedPair = Boolean(validPairOdds && sameBookPair && side !== "DRAW" && !isSoccerThreeWay);
      const providerTimestampRaw = bookObj?.sourceQuoteAt ?? m.sourceQuoteAt ?? null;
      let providerTimestamp = null;
      if (providerTimestampRaw !== null && providerTimestampRaw !== undefined && providerTimestampRaw !== "") {
        let ms = NaN;
        if (typeof providerTimestampRaw === "number" && Number.isFinite(providerTimestampRaw)) {
          ms = providerTimestampRaw < 1e12 ? providerTimestampRaw * 1000 : providerTimestampRaw;
        } else if (typeof providerTimestampRaw === "string") {
          const s = providerTimestampRaw.trim();
          if (/^\d{10,13}$/.test(s)) {
            const n = Number(s);
            ms = n < 1e12 ? n * 1000 : n;
          } else {
            ms = Date.parse(s);
          }
        }
        if (Number.isFinite(ms) && ms > 0) providerTimestamp = ms;
      }
      const quoteCapturedAt = predictionAt;
      let marketProbability = null;
      if (synchronizedPair) {
        const directMkt = Number(m.mlNoVig);
        if (Number.isFinite(directMkt) && directMkt > 0 && directMkt < 1) {
          marketProbability = directMkt;
        } else if (typeof impliedProb === "function") {
          const pHome = impliedProb(pairHome), pAway = impliedProb(pairAway);
          const pSum = pHome + pAway;
          if (Number.isFinite(pHome) && Number.isFinite(pAway) && pSum > 0) {
            const pNormHome = pHome / pSum, pNormAway = pAway / pSum;
            marketProbability = side === "HOME" ? pNormHome : (side === "AWAY" ? pNormAway : null);
          }
        }
      }
      const quote = {
        eventId,
        book: String(bookObj?.providerName || bookObj?.book || quoteBookName || "Unknown"),
        market: (isSoccerThreeWay || side === "DRAW") ? "moneyline-three-way" : "moneyline-two-way",
        synchronizedPair,
        homeOdds: validPairOdds ? pairHome : null,
        awayOdds: validPairOdds ? pairAway : null,
        capturedAt: quoteCapturedAt,
        providerTimestamp
      };
      const engineVersion = typeof _host.getEngineVersion === "function"
        ? String(_host.getEngineVersion())
        : String(m.engineVersion ?? "unknown");
      state.betLedger = state.betLedger || [];
      const ledgerEntry = {
        id: `led-mkt-${gid}-${Date.now()}`,
        createdAt: new Date().toISOString(),
        type: "MARKET",
        sport: m.sport,
        league: m.league,
        gameId: m.id,
        eventId,
        espnEventId: g.espnEventId || m.espnEventId || null,
        engineVersion,
        predictionAt,
        kickoffAt,
        matchup: `${m.away} @ ${m.home}`,
        selection: `${teamName} ML`,
        side,
        line: null,
        odds,
        fairOdds: null,
        modelProb: Number(prob.toFixed(4)),
        marketProbability,
        evPct: Number((Number.isFinite(ev) ? ev : 0).toFixed(2)),
        stakeUnits: stake,
        sportsbook: m.bookName || "ESPN BET",
        status: "OPEN",
        pnlUnits: null,
        closingOdds: null,
        clvPct: null,
        quote,
        inputs: [{
          source: quote.book,
          availableAt: providerTimestamp,
          capturedAt: quoteCapturedAt
        }]
      };
      const marketGate = runRiskGate(ledgerEntry, state.betLedger, Date.now());
      const marketGateText = riskGateText(marketGate);
      if (!marketGate.allowed) {
        setLedgerRiskFeedback(marketGateText);
        logTerminal("WARN", `Cannot log ${teamName} ML (${odds}): ${marketGateText}`, "warn");
        return;
      }
      const marketThrottle = Number(marketGate.throttleMultiplier);
      if (Number.isFinite(marketThrottle) && marketThrottle >= 0 && marketThrottle < 1) {
        stake = Number((stake * marketThrottle).toFixed(2));
        ledgerEntry.stakeUnits = stake;
        ledgerEntry.riskThrottle = marketThrottle;
        logTerminal("WARN", `Drawdown throttle applied to ${teamName} ML: stake ${stake.toFixed(2)}u (${marketThrottle}x).`, "warn");
      }
      if (marketGate.overridden) {
        ledgerEntry.riskOverride = true;
        ledgerEntry.riskWarnings = marketGate.riskWarnings.slice();
        setLedgerRiskFeedback(marketGateText);
        logTerminal("WARN", `Risk override used for ${teamName} ML (${odds}): ${marketGateText}`, "warn");
      } else {
        setLedgerRiskFeedback("");
      }
      runLedgerTransaction("bet:append", { entry: ledgerEntry }, () => {
        state.betLedger.push(ledgerEntry);
      });
      renderAll();
      logTerminal("LEDGER", `Logged ${teamName} ML (${odds}) · ${stake.toFixed(2)}u.`);
    }
    _logMarketById = logMarketById;
    document.getElementById("marketsTableBody")?.addEventListener("click", (e) => {
      const logBtn = e.target.closest(".btn-log-market");
      if (!logBtn) return;
      e.stopPropagation();
      logMarketById(logBtn.dataset.logMarketId);
    });

    function logPropById(pid) {
      const state = getState();
      const p = findPropByIdAnyStore(pid);
      if (!p) return;
      const side = p.sideLean || "OVER";
      const lineLabel = (p.lineDisplay !== null && p.lineDisplay !== undefined && p.lineDisplay !== "") ? String(p.lineDisplay) : String(p.line);
      const rawSideOdds = side === "UNDER" ? p.underOdds : p.overOdds;
      const odds = (rawSideOdds !== null && rawSideOdds !== undefined && rawSideOdds !== "" && Number.isFinite(Number(rawSideOdds)) && Number(rawSideOdds) !== 0) ? Number(rawSideOdds) : null;
      if (odds === null) {
        logTerminal("WARN", `Cannot log ${p.player} ${side} ${lineLabel} ${p.market}: missing book price.`, "warn");
        return;
      }
      if (Math.abs(odds) < 100) {
        logTerminal("WARN", `Cannot log ${p.player} ${side} ${lineLabel} ${p.market}: invalid book price.`, "warn");
        return;
      }
      let stake = Number(p.propKelly);
      const rawQuoteAt = [p.sourceQuoteAt, p.quoteTs, p.oddsUpdatedAt]
        .find(v => v !== null && v !== undefined && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v)) && Number(v) > 0);
      const sourceQuoteAt = rawQuoteAt === undefined ? null : (Number(rawQuoteAt) < 1e12 ? Number(rawQuoteAt) * 1000 : Number(rawQuoteAt));
      state.betLedger = state.betLedger || [];
      const ledgerEntry = {
        id: `led-prop-${pid}-${Date.now()}`,
        createdAt: new Date().toISOString(),
        type: "PROP",
        sport: p.sport,
        league: p.league,
        gameId: p.resolvedGameId || p.gameId || "",
        espnEventId: p.espnEventId || p.resolvedEspnEventId || null,
        player: p.player || "",
        market: p.market || "",
        matchup: p.matchup || "",
        selection: `${p.player} ${side} ${lineLabel} ${p.market}`,
        side,
        line: p.line,
        lineDisplay: p.lineDisplay ?? null,
        odds,
        sourceQuoteAt,
        fairOdds: p.fairOdds ?? null,
        missingModelData: p.missingModelData === true,
        canonicalKey: p.canonicalKey || null,
        propTier: p.propTier || null,
        modelProb: (p.chosenProb !== null && p.chosenProb !== undefined && p.chosenProb !== "" && Number.isFinite(Number(p.chosenProb))) ? Number(Number(p.chosenProb).toFixed(4)) : null,
        evPct: (p.evPct !== null && p.evPct !== undefined && p.evPct !== "" && Number.isFinite(Number(p.evPct))) ? Number(Number(p.evPct).toFixed(2)) : null,
        stakeUnits: Number.isFinite(stake) ? Number(stake.toFixed(2)) : null,
        sportsbook: p.sportsbook || "ESPN BET",
        status: "OPEN",
        pnlUnits: null,
        closingOdds: null,
        clvPct: null
      };
      const propGate = runRiskGate(ledgerEntry, state.betLedger, Date.now());
      const propGateText = riskGateText(propGate);
      if (!propGate.allowed) {
        setLedgerRiskFeedback(propGateText);
        logTerminal("WARN", `Cannot log ${p.player} ${side} ${lineLabel} ${p.market} (${odds}): ${propGateText}`, "warn");
        return;
      }
      const propThrottle = Number(propGate.throttleMultiplier);
      if (Number.isFinite(propThrottle) && propThrottle >= 0 && propThrottle < 1 && Number.isFinite(stake)) {
        stake = Number((stake * propThrottle).toFixed(2));
        ledgerEntry.stakeUnits = stake;
        ledgerEntry.riskThrottle = propThrottle;
        logTerminal("WARN", `Drawdown throttle applied to ${p.player} ${side} ${lineLabel} ${p.market}: stake ${stake.toFixed(2)}u (${propThrottle}x).`, "warn");
      }
      if (propGate.overridden) {
        ledgerEntry.riskOverride = true;
        ledgerEntry.riskWarnings = propGate.riskWarnings.slice();
        setLedgerRiskFeedback(propGateText);
        logTerminal("WARN", `Risk override used for ${p.player} ${side} ${lineLabel} ${p.market} (${odds}): ${propGateText}`, "warn");
      } else {
        setLedgerRiskFeedback("");
      }
      try {
        const pc = (typeof globalThis !== "undefined" && globalThis.AppPropClv) || null;
        const snap = pc && typeof pc.lookupSnapshot === "function" && ledgerEntry.canonicalKey ? pc.lookupSnapshot(ledgerEntry.canonicalKey) : null;
        if (snap) {
          ledgerEntry.closeFairProb = side === "UNDER" ? snap.fairUnderProb : snap.fairOverProb;
          ledgerEntry.closeFrozenAt = snap.frozenAt;
          const clv = pc.clvFromPick(side, odds, ledgerEntry.closeFairProb);
          if (clv !== null) ledgerEntry.clvPct = Number((clv * 100).toFixed(2));
        }
      } catch (_) {}
      runLedgerTransaction("bet:append", { entry: ledgerEntry }, () => {
        state.betLedger.push(ledgerEntry);
      });
      renderAll();
      logTerminal("LEDGER", `Logged ${p.player} ${side} ${lineLabel} ${p.market} (${odds}) · ${stake.toFixed(2)}u.`);
    }
    _logPropById = logPropById;
    document.getElementById("propsTableBody")?.addEventListener("click", (e) => {
      const logBtn = e.target.closest(".btn-log-prop");
      if (!logBtn) return;
      e.stopPropagation();
      logPropById(logBtn.dataset.logPropId);
    });

    document.getElementById("ledgerTableBody")?.addEventListener("click", (e) => {
      const delBtn = e.target.closest(".btn-del-ledger");
      if (!delBtn) return;
      const state = getState();
      const id = delBtn.dataset.delLedgerId;
      const previous = (state.betLedger || []).find(b => String(b.id) === String(id)) || null;
      runLedgerTransaction("bet:delete", { id, previous }, () => {
        state.betLedger = (state.betLedger || []).filter(b => String(b.id) !== String(id));
      });
      renderBetLedger();
    });

    document.getElementById("btnAutoGradeLedger")?.addEventListener("click", () => {
      const cnt = autoGradeBetLedger();
      if (cnt === 0) logTerminal("LEDGER", "No open market picks matched newly completed ESPN games.");
    });

    document.getElementById("btnExportLedgerCsv")?.addEventListener("click", () => {
      const state = getState();
      const ie = (typeof window !== "undefined" && window.ImportExportUtils) ? window.ImportExportUtils : null;
      const csv = ie ? ie.formatLedgerCsv(state.betLedger || []) : JSON.stringify(state.betLedger || []);
      const dayTag = new Date().toISOString().slice(0, 10);
      if (ie) ie.downloadTextFile(`bet-ledger-${dayTag}.csv`, csv, "text/csv;charset=utf-8");
      logTerminal("EXPORT", `Exported ${(state.betLedger || []).length} ledger picks to CSV.`);
    });

    document.getElementById("btnExportLedgerJson")?.addEventListener("click", () => {
      const state = getState();
      const dayTag = new Date().toISOString().slice(0, 10);
      downloadJsonFile(`bet-ledger-${dayTag}.json`, state.betLedger || []);
      logTerminal("EXPORT", `Exported ${(state.betLedger || []).length} ledger picks to JSON.`);
    });

    document.getElementById("btnImportLedger")?.addEventListener("click", () => {
      document.getElementById("ledgerFileInput")?.click();
    });

    document.getElementById("ledgerFileInput")?.addEventListener("change", async (e) => {
      const state = getState();
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const txt = await file.text();
        let imported = [];
        if (file.name.toLowerCase().endsWith(".csv") || !txt.trim().startsWith("[") && !txt.trim().startsWith("{")) {
          const ie = (typeof window !== "undefined" && window.ImportExportUtils) ? window.ImportExportUtils : null;
          imported = ie ? ie.parseLedgerCsv(txt) : [];
        } else {
          const raw = JSON.parse(txt);
          imported = Array.isArray(raw) ? raw : (Array.isArray(raw?.betLedger) ? raw.betLedger : []);
        }
        if (!imported.length) {
          logTerminal("WARN", `${file.name}: no ledger entries found.`, "warn");
          return;
        }
        const existingById = new Map((state.betLedger || [])
          .filter(b => b && b.id !== undefined && b.id !== null)
          .map(b => [String(b.id), b]));
        const previous = {};
        for (const item of imported) {
          if (item && item.id !== undefined && item.id !== null && existingById.has(String(item.id))) {
            previous[String(item.id)] = existingById.get(String(item.id));
          }
        }
        runLedgerTransaction("bet:upsert", { entries: imported, previous }, () => {
          const byId = new Map((state.betLedger || []).map(b => [String(b.id), b]));
          for (const item of imported) if (item?.id) byId.set(String(item.id), item);
          state.betLedger = Array.from(byId.values());
        });
        renderBetLedger();
        logTerminal("IMPORT", `Imported ${imported.length} bet ledger entries from ${file.name}.`);
      } catch (err) {
        logTerminal("WARN", `Ledger import error: ${err?.message || err}`, "warn");
      } finally {
        e.target.value = "";
      }
    });

    document.getElementById("btnClearLedger")?.addEventListener("click", () => {
      const state = getState();
      const ids = (state.betLedger || []).map(b => b?.id).filter(id => id !== undefined && id !== null);
      runLedgerTransaction("ledger:clear", { ids }, () => {
        state.betLedger = [];
      });
      renderBetLedger();
      logTerminal("LEDGER", "Cleared local bet ledger.");
    });
  }

  if (typeof globalThis !== "undefined") {
    globalThis.LedgerExecutionFeedback = { computeLedgerExecutionFeedback };
  }
  function logMarketById(gid) { if (typeof _logMarketById === "function") return _logMarketById(gid); return false; }
  function logPropById(pid) { if (typeof _logPropById === "function") return _logPropById(pid); return false; }
  return {
    configure, autoGradeBetLedger, init, computeLedgerExecutionFeedback,
    appendWalEntry, clearWalEntry, listWalEntries, recoverLedgerWal,
    logMarketById, logPropById
  };
});
