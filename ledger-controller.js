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
    module.exports = factory();
  } else {
    root.LedgerController = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";
  // observed-market-integrity-v1

  let _host = null;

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
    return {
      generatedAtMs: Date.now(),
      buckets: adjustments,
      getHaircutFor(sport, market) {
        const k = `${String(sport || "all").toLowerCase()}::${String(market || "all").toLowerCase()}`;
        return adjustments[k] || { edgeHaircutProb: 0, kellyMultiplierDampener: 1, status: "default" };
      }
    };
  }

  function configure(host) {
    _host = host;
  }

  function autoGradeBetLedger() {
    if (!_host) return 0;
    const {
      getState, ratingStore, isGameConcluded, impliedProb,
      canonicalPlayerKey, canonicalPropMarketKey, saveDataCache, renderAll, logTerminal
    } = _host;
    const state = getState();
    if (!Array.isArray(state.betLedger) || !state.betLedger.length) return 0;
    const scoreById = new Map((state.scores || []).map(g => [String(g.id), g]));
    let graded = 0;
    for (const b of state.betLedger) {
      if (!b || String(b.status || "OPEN").toUpperCase() !== "OPEN") continue;
      if (b.odds === null || b.odds === undefined || b.odds === "" ||
          !Number.isFinite(Number(b.odds)) || Math.abs(Number(b.odds)) < 100 ||
          !Number.isFinite(Number(b.stakeUnits)) || Number(b.stakeUnits) <= 0)
        continue;
      if (b.type === "MARKET" && b.gameId) {
        const g = scoreById.get(String(b.gameId));
        if (!g || !isGameConcluded(g) || !Number.isFinite(Number(g.homeScore)) || !Number.isFinite(Number(g.awayScore))) continue;
        const hs = Number(g.homeScore), as = Number(g.awayScore);
        const side = String(b.side || "").toUpperCase();
        // Soccer moneyline is a 3-way market: a draw is a LOSS, not a PUSH.
        const threeWay = String(b.sport || g.sport || "").toLowerCase() === "soccer";
        let outcome = null;
        if (side === "HOME") outcome = hs > as ? "WIN" : (hs < as ? "LOSS" : (threeWay ? "LOSS" : "PUSH"));
        else if (side === "AWAY") outcome = as > hs ? "WIN" : (as < hs ? "LOSS" : (threeWay ? "LOSS" : "PUSH"));
        else if (side === "DRAW") outcome = hs === as ? "WIN" : "LOSS";
        if (outcome) {
          const stake = Number.isFinite(Number(b.stakeUnits)) ? Number(b.stakeUnits) : 1;
          const dec = Number(b.odds) > 0 ? 1 + Number(b.odds) / 100 : (Number(b.odds) < 0 ? 1 + 100 / Math.abs(Number(b.odds)) : 1.91);
          b.status = outcome;
          b.outcome = outcome === "WIN" ? 1 : (outcome === "LOSS" ? 0 : null);
          b.outcomeAvailableAt = Date.now();
          b.pnlUnits = outcome === "WIN" ? Number((stake * (dec - 1)).toFixed(2)) : (outcome === "LOSS" ? Number((-stake).toFixed(2)) : 0);
          const snap = state.pregameSnapshots?.[g.id];
          if (snap && (side === "HOME" || side === "AWAY") && typeof impliedProb === "function") {
            const cOdds = side === "HOME" ? snap.closeHomeMl : snap.closeAwayMl;
            const betP = impliedProb(Number(b.odds));
            const closeP = impliedProb(cOdds);
            if (Number.isFinite(betP) && Number.isFinite(closeP)) {
              b.closingOdds = Number(cOdds);
              // Positive CLV = the closing price is better than the price taken.
              b.clvPct = Number(((closeP - betP) * 100).toFixed(2));
            }
          }
          graded++;
        }
      } else if (b.type === "PROP" && b.player && b.market && Number.isFinite(Number(b.line))) {
        const g = b.gameId ? scoreById.get(String(b.gameId)) : null;
        if (g && !isGameConcluded(g)) continue;
        const pkBare = canonicalPlayerKey(b.player);
        const pKey = `${String(b.sport || "basketball").toLowerCase()}|${pkBare}`;
        const pStat = ratingStore.playerStats.get(pKey) || ratingStore.playerStats.get(pkBare);
        const mktNorm = canonicalPropMarketKey(b.market);
        const evId = String(g?.espnEventId || b.gameId || "");
        const stObj = pStat?.stats?.[mktNorm] || Object.entries(pStat?.stats || {}).find(([k]) => canonicalPropMarketKey(k) === mktNorm)?.[1];
        const kvVal = (evId && stObj?.keyedVals && Object.prototype.hasOwnProperty.call(stObj.keyedVals, evId)) ? stObj.keyedVals[evId] : undefined;
        const samples = pStat?.samples?.[mktNorm] || pStat?.history?.[mktNorm] || [];
        const matched = Array.isArray(samples) ? samples.find(s => evId && String(s?.sampleKey || "").startsWith(`${evId}|`)) : null;
        const actual = Number(kvVal !== undefined ? kvVal : (matched?.value ?? matched?.v));
        if (Number.isFinite(actual)) {
          const line = Number(b.line);
          const side = String(b.side || "OVER").toUpperCase();
          const outcome = actual === line ? "PUSH" : (side === "OVER" ? (actual > line ? "WIN" : "LOSS") : (actual < line ? "WIN" : "LOSS"));
          const stake = Number.isFinite(Number(b.stakeUnits)) ? Number(b.stakeUnits) : 1;
          const dec = Number(b.odds) > 0 ? 1 + Number(b.odds) / 100 : (Number(b.odds) < 0 ? 1 + 100 / Math.abs(Number(b.odds)) : 1.91);
          b.status = outcome;
          b.outcome = outcome === "WIN" ? 1 : (outcome === "LOSS" ? 0 : null);
          b.outcomeAvailableAt = Date.now();
          b.actualValue = actual;
          b.pnlUnits = outcome === "WIN" ? Number((stake * (dec - 1)).toFixed(2)) : (outcome === "LOSS" ? Number((-stake).toFixed(2)) : 0);
          graded++;
        }
      }
    }
    if (graded > 0) {
      saveDataCache();
      renderAll();
      logTerminal("LEDGER", `Auto-graded ${graded} completed picks against ESPN final scores.`);
    }
    return graded;
  }

  function init() {
    if (!_host || typeof document === "undefined") return;
    const {
      getState, evaluateAllMatchups, findPropByIdAnyStore, impliedProb,
      saveDataCache, renderAll, renderBetLedger, downloadJsonFile, logTerminal
    } = _host;

    document.getElementById("marketsTableBody")?.addEventListener("click", (e) => {
      const logBtn = e.target.closest(".btn-log-market");
      if (!logBtn) return;
      e.stopPropagation();
      const state = getState();
      const gid = logBtn.dataset.logMarketId;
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
      const stake = Number.isFinite(kellyPct) && kellyPct > 0 ? kellyPct : 0;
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
      state.betLedger.push({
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
      });
      saveDataCache();
      renderAll();
      logTerminal("LEDGER", `Logged ${teamName} ML (${odds}) · ${stake.toFixed(2)}u.`);
    });

    document.getElementById("propsTableBody")?.addEventListener("click", (e) => {
      const logBtn = e.target.closest(".btn-log-prop");
      if (!logBtn) return;
      e.stopPropagation();
      const state = getState();
      const pid = logBtn.dataset.logPropId;
      const p = findPropByIdAnyStore(pid);
      if (!p) return;
      const side = p.sideLean || "OVER";
      const rawSideOdds = side === "UNDER" ? p.underOdds : p.overOdds;
      const odds = (rawSideOdds !== null && rawSideOdds !== undefined && rawSideOdds !== "" && Number.isFinite(Number(rawSideOdds)) && Number(rawSideOdds) !== 0) ? Number(rawSideOdds) : null;
      if (odds === null) {
        logTerminal("WARN", `Cannot log ${p.player} ${side} ${p.line} ${p.market}: missing book price.`, "warn");
        return;
      }
      if (Math.abs(odds) < 100) {
        logTerminal("WARN", `Cannot log ${p.player} ${side} ${p.line} ${p.market}: invalid book price.`, "warn");
        return;
      }
      const stake = Number(p.propKelly);
      if (p.missingModelData || !Number.isFinite(stake) || stake <= 0 ||
          !Number.isFinite(Number(p.evPct)) || Number(p.evPct) <= 0 ||
          p.sourceQuoteAt === null || p.sourceQuoteAt === undefined ||
          !Number.isFinite(Number(p.sourceQuoteAt)) ||
          Number(p.sourceQuoteAt) > Date.now() ||
          Date.now() - Number(p.sourceQuoteAt) > 120000) {
        logTerminal("WARN", "Cannot log an unverified or zero-size prop signal.", "warn");
        return;
      }
      state.betLedger = state.betLedger || [];
      state.betLedger.push({
        id: `led-prop-${pid}-${Date.now()}`,
        createdAt: new Date().toISOString(),
        type: "PROP",
        sport: p.sport,
        league: p.league,
        gameId: p.gameId || "",
        player: p.player || "",
        market: p.market || "",
        matchup: p.matchup || "",
        selection: `${p.player} ${side} ${p.line} ${p.market}`,
        side,
        line: p.line,
        odds,
        sourceQuoteAt: Number(p.sourceQuoteAt),
        fairOdds: p.fairOdds ?? null,
        modelProb: Number((p.chosenProb ?? 0.5).toFixed(4)),
        evPct: (p.evPct !== null && p.evPct !== undefined && p.evPct !== "" && Number.isFinite(Number(p.evPct))) ? Number(Number(p.evPct).toFixed(2)) : null,
        stakeUnits: Number(stake.toFixed(2)),
        sportsbook: p.sportsbook || "ESPN BET",
        status: "OPEN",
        pnlUnits: null,
        closingOdds: null,
        clvPct: null
      });
      saveDataCache();
      renderAll();
      logTerminal("LEDGER", `Logged ${p.player} ${side} ${p.line} ${p.market} (${odds}) · ${stake.toFixed(2)}u.`);
    });

    document.getElementById("ledgerTableBody")?.addEventListener("click", (e) => {
      const delBtn = e.target.closest(".btn-del-ledger");
      if (!delBtn) return;
      const state = getState();
      const id = delBtn.dataset.delLedgerId;
      state.betLedger = (state.betLedger || []).filter(b => String(b.id) !== String(id));
      saveDataCache();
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
        const byId = new Map((state.betLedger || []).map(b => [String(b.id), b]));
        for (const item of imported) if (item?.id) byId.set(String(item.id), item);
        state.betLedger = Array.from(byId.values());
        saveDataCache();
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
      state.betLedger = [];
      saveDataCache();
      renderBetLedger();
      logTerminal("LEDGER", "Cleared local bet ledger.");
    });
  }

  if (typeof globalThis !== "undefined") {
    globalThis.LedgerExecutionFeedback = { computeLedgerExecutionFeedback };
  }
  return { configure, autoGradeBetLedger, init, computeLedgerExecutionFeedback };
});
