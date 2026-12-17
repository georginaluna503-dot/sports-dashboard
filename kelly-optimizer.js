// @ts-check
(function (root) {
  "use strict";
  // observed-market-integrity-v1

  const LW_SHRINK = 0.85;
  const MACRO_SP_CORR = Number((0.04 * LW_SHRINK).toFixed(4));
  const DEFAULT_MAX_GROSS_EXPOSURE = 0.25;
  const HALT_RESIDUAL_THRESHOLD = 0.001;
  const DEFAULT_MAX_GAME_EXPOSURE = 0.12;
  const DEFAULT_MAX_SINGLE_BET = 0.08;
  const DEFAULT_MAX_ILLIQUID_PROP_EXPOSURE = 0.045;
  const ADVISORY_CAPS = Object.freeze({ singleBet: 0.03, sameGame: 0.05, league: 0.10, book: 0.15 });
  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }
  function normalizeOpenPosition(op) {
    if (!op || typeof op !== "object") return null;
    let stake = 0;
    const fracRaw = op.stakeFraction;
    const pctRaw = op.portfolioKellyPct;
    const unitsRaw = op.stakeUnits;
    if (fracRaw !== null && fracRaw !== undefined && fracRaw !== "" && Number.isFinite(Number(fracRaw)) && Number(fracRaw) > 0) {
      stake = Number(fracRaw);
    } else if (pctRaw !== null && pctRaw !== undefined && pctRaw !== "" && Number.isFinite(Number(pctRaw)) && Number(pctRaw) > 0) {
      stake = Number(pctRaw) / 100;
    } else if (unitsRaw !== null && unitsRaw !== undefined && unitsRaw !== "" && Number.isFinite(Number(unitsRaw)) && Number(unitsRaw) > 0) {
      // Dashboard ledger units are percentage points of bankroll (1u = 1%).
      stake = Number(unitsRaw) / 100;
    }
    const hasAnyStake = [fracRaw, pctRaw, unitsRaw].some(v => v !== null && v !== undefined && v !== "");
    // The Ledger renders a missing stake as 1.00u; keep sizing consistent.
    if (!hasAnyStake) stake = 0.01;
    if (!(Number.isFinite(stake) && stake > 0)) return null;
    const out = { stakeFraction: stake };
    if (op.gameId !== undefined && op.gameId !== null && op.gameId !== "") out.gameId = String(op.gameId);
    if (op.sport !== undefined && op.sport !== null && op.sport !== "") out.sport = String(op.sport).toLowerCase();
    return out;
  }
  function sumOpenExposure(openPositions) {
    let total = 0;
    for (const op of (Array.isArray(openPositions) ? openPositions : [])) {
      const normalized = normalizeOpenPosition(op);
      if (normalized) total += normalized.stakeFraction;
    }
    return total;
  }
  function clampProb(p) { return clamp(p, 0.01, 0.99); }
  /** @param {any} [posteriorSd] */
  function resolvePosteriorSd(posteriorSd = 0.04) {
    if (posteriorSd && typeof posteriorSd === "object" && !Array.isArray(posteriorSd)) {
      const baseRaw = Number(posteriorSd.baseSd);
      const base = Number.isFinite(baseRaw) ? clamp(baseRaw, 0, 0.35) : 0.04;
      const nRaw = Number(posteriorSd.sampleSize);
      const n = Number.isFinite(nRaw) && nRaw > 0 ? nRaw : 0;
      const calRaw = Number(posteriorSd.calibrationError);
      const cal = Number.isFinite(calRaw) && calRaw >= 0 ? clamp(calRaw, 0, 0.25) : 0;
      const sampleFactor = n > 0 ? Math.sqrt(1 + 20 / n) : 2.5;
      const calFactor = 1 + cal * 4;
      return clamp(base * sampleFactor * calFactor, 0, 0.35);
    }
    const sdRaw = Number(posteriorSd);
    return Number.isFinite(sdRaw) ? clamp(sdRaw, 0, 0.35) : 0.04;
  }
  function isValidPosteriorSd(v) {
    if (v === undefined) return true;
    if (typeof v === "number") return Number.isFinite(v) && v >= 0;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      return ["baseSd", "sampleSize", "calibrationError"].some(k =>
        v[k] !== undefined && v[k] !== null && v[k] !== "" && Number.isFinite(Number(v[k])) && Number(v[k]) >= 0);
    }
    return false;
  }
  function decimalFromAmerican(odds) {
    if (odds === null || odds === undefined || odds === "") return null;
    const o = Number(odds);
    if (!Number.isFinite(o) || o === 0) return null;
    return o > 0 ? 1 + o / 100 : 1 + 100 / Math.abs(o);
  }
  function defaultPlayerKey(name) {
    return String(name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]/g, "");
  }
  function defaultTeamKey(name) {
    return String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  function createKellyOptimizer(deps = {}) {
    const canonicalPlayerKey = typeof deps.canonicalPlayerKey === "function" ? deps.canonicalPlayerKey : defaultPlayerKey;
    const canonicalTeamKey = typeof deps.canonicalTeamKey === "function" ? deps.canonicalTeamKey : defaultTeamKey;
    const projectCorrelationToPSD = deps.projectCorrelationToPSD;
    const projectCappedSimplex = deps.projectCappedSimplex;
    const empiricalCorrelation = typeof deps.empiricalCorrelation === "function"
      ? deps.empiricalCorrelation
      : (typeof deps.getEmpiricalCorrelation === "function" ? deps.getEmpiricalCorrelation : null);

    function estimateBetCorrelation(a, b) {
      if (!a || !b) return 0.0;
      if (a === b) return 1.0;
      const spA = String(a.sport || "other").toLowerCase();
      const spB = String(b.sport || "other").toLowerCase();
      const sp = spA !== "other" ? spA : spB;
      if (!a.gameId || !b.gameId || a.gameId !== b.gameId) {
        return (spA !== "other" && spA === spB) ? MACRO_SP_CORR : 0.0;
      }
      const pKeyA = a.player ? canonicalPlayerKey(a.player) : "";
      const pKeyB = b.player ? canonicalPlayerKey(b.player) : "";
      const tKeyA = a.team ? canonicalTeamKey(a.team) : "";
      const tKeyB = b.team ? canonicalTeamKey(b.team) : "";
      const mA = String(a.market || a.stat || "").toUpperCase();
      const mB = String(b.market || b.stat || "").toUpperCase();
      const sA = String(a.side || "").toUpperCase();
      const sB = String(b.side || "").toUpperCase();
      const samePlayer = Boolean(pKeyA && pKeyB && pKeyA === pKeyB);
      const sameTeam = Boolean(tKeyA && tKeyB && tKeyA === tKeyB);
      const oppSide = Boolean(sA && sB && sA !== sB &&
        ((sA === "OVER" && sB === "UNDER") || (sA === "UNDER" && sB === "OVER") ||
         (sA === "HOME" && sB === "AWAY") || (sA === "AWAY" && sB === "HOME")));
      let baseR = 0.12;
      if (samePlayer) {
        if (mA && mB && mA === mB && oppSide) return -0.95;
        baseR = (sp === "basketball" || sp === "football") ? 0.62 : 0.52;
      } else if (sp === "football") {
        const qbWr = (/PASS/.test(mA) && /REC|YDS/.test(mB)) || (/PASS/.test(mB) && /REC|YDS/.test(mA));
        if (sameTeam && qbWr) baseR = 0.48;
        else if (sameTeam && ((/RUSH/.test(mA) && /PASS/.test(mB)) || (/RUSH/.test(mB) && /PASS/.test(mA)))) baseR = -0.12;
        else if (/TOTAL|OU/.test(mA) || /TOTAL|OU/.test(mB)) baseR = sameTeam ? 0.28 : 0.16;
        else if (sameTeam) baseR = 0.22;
      } else if (sp === "basketball") {
        if (sameTeam && /REB/.test(mA) && /REB/.test(mB)) baseR = -0.08;
        else if (sameTeam && pKeyA && pKeyB) baseR = 0.20;
        else if (/TOTAL|OU/.test(mA) || /TOTAL|OU/.test(mB)) baseR = 0.18;
        else if (sameTeam) baseR = 0.22;
      } else if (sp === "baseball") {
        if (sameTeam && !(/K|SO|OUT/.test(mA) || /K|SO|OUT/.test(mB))) baseR = 0.24;
        else if (!sameTeam && ((/K|SO/.test(mA) && /HIT|TB|HR/.test(mB)) || (/K|SO/.test(mB) && /HIT|TB|HR/.test(mA)))) baseR = -0.28;
        else if (/K|SO/.test(mA) && /TOTAL|OU/.test(mB)) baseR = 0.30;
        else if (sameTeam) baseR = 0.22;
      } else if (sp === "soccer" || sp === "hockey") {
        if (sameTeam && ((/GOAL|SHOT|AST/.test(mA) && /ML|SPREAD/.test(mB)) || (/GOAL|SHOT|AST/.test(mB) && /ML|SPREAD/.test(mA)))) baseR = 0.34;
        else if (/SAVE/.test(mA) && /TOTAL|SHOT/.test(mB)) baseR = 0.26;
        else if (sameTeam) baseR = 0.22;
      } else if (sameTeam) {
        baseR = 0.22;
      }
      let rho = (oppSide ? -baseR : baseR) * LW_SHRINK;
      if (empiricalCorrelation) {
        try {
          const emp = empiricalCorrelation(a, b, { structuralPrior: rho, sport: sp });
          const empRho = emp && Number.isFinite(Number(emp.rho)) ? Number(emp.rho) : null;
          if (empRho !== null && (emp.empirical === true || Number(emp.nShared) >= 5)) {
            rho = clamp(empRho, -0.95, 0.95);
          }
        } catch (_) {}
      }
      return Number(rho.toFixed(4));
    }

    const LEDGER_MARKET_ALIASES = Object.freeze({
      moneyline: ["market", "ml", "moneyline-two-way", "moneyline-three-way"],
      ml: ["market", "moneyline", "moneyline-two-way", "moneyline-three-way"],
      spread: ["market", "spread"],
      total: ["market", "total"],
      market: ["moneyline", "ml", "spread", "total"],
      "moneyline-two-way": ["market", "moneyline", "ml"],
      "moneyline-three-way": ["market", "moneyline", "ml"]
    });
    function makeLedgerLookup(feedback) {
      if (!feedback || typeof feedback !== "object") return null;
      if (typeof feedback.getHaircutFor === "function") return (sport, market) => feedback.getHaircutFor(sport, market);
      const adjustments = feedback.buckets;
      if (!adjustments || typeof adjustments !== "object") return null;
      return function(sport, market) {
        const sp = String(sport || "all").toLowerCase();
        const m = String(market || "all").toLowerCase();
        const direct = adjustments[`${sp}::${m}`];
        if (direct) return direct;
        const candidates = LEDGER_MARKET_ALIASES[m] || [];
        for (const alias of candidates) {
          const hit = adjustments[`${sp}::${alias}`];
          if (hit) return hit;
        }
        for (const key of [m, ...candidates]) {
          const hit = adjustments[`all::${key}`];
          if (hit) return hit;
        }
        return { edgeHaircutProb: 0, kellyMultiplierDampener: 1, status: "default" };
      };
    }
    function resolveLedgerAdjustment(bet, feedbackOrLookup) {
      const lookup = typeof feedbackOrLookup === "function" ? feedbackOrLookup : makeLedgerLookup(feedbackOrLookup);
      if (!lookup || !bet) return null;
      const sport = String(bet.sport || "all").toLowerCase();
      const isProp = Boolean(bet.player);
      const candidates = isProp
        ? [bet.market, bet.betType, bet.type, "prop"]
        : [bet.market, bet.betType, bet.type, "moneyline", "ml", "spread", "market"];
      const seen = new Set();
      for (const raw of candidates) {
        if (raw === null || raw === undefined || raw === "") continue;
        const key = String(raw).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const adj = lookup(sport, key);
        if (adj && adj.status && adj.status !== "default") return adj;
      }
      return null;
    }

    function solvePortfolioKelly(bets = [], maxGrossExposure = DEFAULT_MAX_GROSS_EXPOSURE, mult = 0.25, options = {}) {
      // DEVELOPER: reject malformed controls before constructing covariance.
      if (!Number.isFinite(mult) || mult <= 0 || !Number.isFinite(maxGrossExposure) || maxGrossExposure <= 0) return [];
      mult = Math.min(1, mult); maxGrossExposure = Math.min(1, maxGrossExposure);
      const active = (Array.isArray(bets) ? bets : []).filter(b =>
        b && b.missingModelData !== true && b.missingMarketData !== true &&
        b.sizingEligible !== false &&
        Number.isFinite(b.ev) && b.ev > 0 &&
        Number.isFinite(b.prob) && b.prob > 0.01 && b.prob < 0.99 &&
        Number.isFinite(b.odds) && Math.abs(b.odds) >= 100 &&
        isValidPosteriorSd(b.posteriorSd)
      );
      if (!active.length) return [];

      // INSTITUTIONAL: Open-position-aware gross exposure adjustment.
      // Existing open positions consume the gross cap before new bets are sized.
      const openPositions = Array.isArray(options?.openPositions) ? options.openPositions : [];
      const openEntries = [];
      let openExposure = 0;
      for (const raw of openPositions) {
        const norm = normalizeOpenPosition(raw);
        if (!norm) continue;
        openEntries.push({ raw, norm });
        openExposure += norm.stakeFraction;
      }
      const effectiveMaxGrossExposure = Math.max(0, maxGrossExposure - openExposure);
      if (effectiveMaxGrossExposure <= HALT_RESIDUAL_THRESHOLD) {
        const halted = active.map(b => ({
          ...b,
          portfolioKellyPct: 0,
          allocationHaltedReason: "Global portfolio gross exposure limit reached by open positions",
          ledgerEdgeHaircutProb: 0,
          ledgerKellyDampener: 0,
          ledgerFeedbackStatus: "capped-open-exposure"
        }));
        Object.defineProperty(halted, "qpMeta", {
          enumerable: false,
          value: {
            solver: "FISTA-ConvexQP-PSD",
            allocationHalted: true,
            openExposurePct: Number((openExposure * 100).toFixed(4)),
            effectiveMaxGrossExposurePct: 0
          }
        });
        return halted;
      }
      const n = active.length;
      const ledgerFeedback = options && options.ledgerFeedback
        && (typeof options.ledgerFeedback.getHaircutFor === "function"
          || (options.ledgerFeedback.buckets && typeof options.ledgerFeedback.buckets === "object"))
        ? options.ledgerFeedback : null;
      const ledgerLookup = makeLedgerLookup(ledgerFeedback);
      const mu = new Float64Array(n);
      const varArr = new Float64Array(n);
      const sdArr = new Float64Array(n);
      const fMax = new Float64Array(n);
      const ledgerHaircut = new Float64Array(n);
      const ledgerDampener = new Float64Array(n);
      const ledgerStatus = new Array(n).fill("default");
      let ledgerHaircutCount = 0, ledgerDampenedCount = 0;
      for (let i = 0; i < n; i++) {
        const p = clampProb(active[i].prob);
        const decVal = decimalFromAmerican(active[i].odds);
        const decB = Number.isFinite(decVal) ? Math.max(0.05, decVal - 1) : 0.05;
        const age = active[i].quoteAgeMin;
        const knownAge = typeof age === "number" &&
          Number.isFinite(age) && age >= 0;
        const quoteAgeMin = knownAge ? age : null;
        const stalenessHaircut = knownAge
          ? Math.min(0.025, quoteAgeMin * 0.0004)
          : 0.025;
        const isPropBet = Boolean(active[i].player);
        const hasLiquidityScale = active[i].liquidityScale !== undefined && active[i].liquidityScale !== null && active[i].liquidityScale !== "";
        const liquidityScale = hasLiquidityScale && Number.isFinite(Number(active[i].liquidityScale))
          ? clamp(Number(active[i].liquidityScale), 0.25, 1.0) : 1.0;
        const rawMu = p * decB - (1 - p);
        const ledgerAdj = resolveLedgerAdjustment(active[i], ledgerLookup);
        const edgeHaircut = ledgerAdj ? Math.max(0, Number(ledgerAdj.edgeHaircutProb) || 0) : 0;
        const dampRaw = ledgerAdj ? Number(ledgerAdj.kellyMultiplierDampener) : 1;
        const dampener = Number.isFinite(dampRaw) ? clamp(dampRaw, 0, 1) : 1;
        ledgerHaircut[i] = edgeHaircut;
        ledgerDampener[i] = dampener;
        ledgerStatus[i] = ledgerAdj && ledgerAdj.status ? ledgerAdj.status : "default";
        if (edgeHaircut > 0) ledgerHaircutCount++;
        if (dampener < 1) ledgerDampenedCount++;
        // Do not floor negative post-haircut edge to a positive number: stale
        // quotes or adverse ledger feedback must remove a bet.
        mu[i] = rawMu - stalenessHaircut - edgeHaircut;
        const impactPenalty = (1 / liquidityScale - 1) * 0.15;
        const postSpec = active[i].posteriorSd !== undefined
          ? active[i].posteriorSd
          : ((active[i].sampleSize !== undefined || active[i].calibrationError !== undefined)
            ? { sampleSize: active[i].sampleSize, calibrationError: active[i].calibrationError, baseSd: active[i].baseSd }
            : undefined);
        const postSd = resolvePosteriorSd(postSpec === undefined ? 0.04 : postSpec);
        varArr[i] = (p * (1 - p) * Math.pow(decB + 1, 2) + Math.pow(postSd, 2) * decB * decB) * (1 + impactPenalty);
        sdArr[i] = Math.sqrt(varArr[i]);
        const capLimit = isPropBet && hasLiquidityScale ? DEFAULT_MAX_ILLIQUID_PROP_EXPOSURE * liquidityScale : DEFAULT_MAX_SINGLE_BET;
        fMax[i] = clamp(((mu[i] / Math.max(1e-6, varArr[i])) * mult * dampener), 0, capLimit);
      }
      const corr = (i, j) => (i === j ? 1.0 : estimateBetCorrelation(active[i], active[j]));

      const riskScale = 1 / Math.max(0.05, Number(mult) || 0.25);
      const maxGameExposure = Math.min(effectiveMaxGrossExposure, DEFAULT_MAX_GAME_EXPOSURE);
      const sportKey = (b) => String(b.sport || "other").toLowerCase();
      const gameKey = (b) => JSON.stringify([sportKey(b), String(b.gameId)]);
      const gameBuckets = new Map();
      const singletonIndices = [];
      for (let i = 0; i < n; i++) {
        const gid = active[i].gameId;
        if (!gid) { singletonIndices.push(i); continue; }
        const gk = gameKey(active[i]);
        if (!gameBuckets.has(gk)) gameBuckets.set(gk, []);
        gameBuckets.get(gk).push(i);
      }
      // Open positions in the same game consume that game's cap before new sizing.
      const gameCaps = new Map();
      const openGameExposurePct = {};
      for (const [gk, bucket] of gameBuckets) {
        const sample = active[bucket[0]];
        let openGame = 0;
        for (const { raw, norm } of openEntries) {
          const gid = raw.gameId ?? norm.gameId;
          if (gid === undefined || gid === null || gid === "") continue;
          if (String(gid) !== String(sample.gameId)) continue;
          const opSport = raw.sport ?? norm.sport;
          if (opSport && sample.sport && String(opSport).toLowerCase() !== sportKey(sample)) continue;
          openGame += norm.stakeFraction;
        }
        const cap = Math.max(0, Math.min(effectiveMaxGrossExposure, DEFAULT_MAX_GAME_EXPOSURE - openGame));
        gameCaps.set(gk, cap);
        if (openGame > 0) openGameExposurePct[String(sample.gameId)] = Number((openGame * 100).toFixed(4));
        for (const i of bucket) if (cap <= 0) fMax[i] = 0;
      }

      const psdBlocks = [];
      let blocksProjected = 0, minEigGlobal = 1.0, globalL = 0;
      for (const i of singletonIndices) {
        const lVal = riskScale * varArr[i];
        if (lVal > globalL) globalL = lVal;
      }
      for (const bucket of gameBuckets.values()) {
        const m = bucket.length;
        if (m === 1) {
          singletonIndices.push(bucket[0]);
          const lVal = riskScale * varArr[bucket[0]];
          if (lVal > globalL) globalL = lVal;
          continue;
        }
        const R = new Float64Array(m * m);
        for (let r = 0; r < m; r++) {
          R[r * m + r] = 1.0;
          for (let c = r + 1; c < m; c++) {
            const cv = corr(bucket[r], bucket[c]);
            R[r * m + c] = cv;
            R[c * m + r] = cv;
          }
        }
        const proj = projectCorrelationToPSD(R, m, 1e-4);
        if (proj.projected) blocksProjected++;
        if (proj.minEigBefore < minEigGlobal) minEigGlobal = proj.minEigBefore;
        const Sigma = new Float64Array(m * m);
        for (let r = 0; r < m; r++) {
          let rowAbsSum = 0;
          for (let c = 0; c < m; c++) {
            const sVal = proj.matrix[r * m + c] * sdArr[bucket[r]] * sdArr[bucket[c]];
            Sigma[r * m + c] = sVal;
            rowAbsSum += Math.abs(sVal);
          }
          const blockL = riskScale * rowAbsSum;
          if (blockL > globalL) globalL = blockL;
        }
        psdBlocks.push({ bucket, m, Sigma });
      }

      // Bound the additional cross-game covariance row sums.
      const sportSd = new Map();
      const gameSd = new Map();
      for (let i = 0; i < n; i++) {
        const sp = sportKey(active[i]);
        if (sp === "other") continue;
        sportSd.set(sp, (sportSd.get(sp) || 0) + sdArr[i]);
        if (active[i].gameId) {
          const key = gameKey(active[i]);
          gameSd.set(key, (gameSd.get(key) || 0) + sdArr[i]);
        }
      }
      let macroRowBound = 0;
      for (let i = 0; i < n; i++) {
        const sp = sportKey(active[i]);
        if (sp === "other") continue;
        const excluded = active[i].gameId
          ? (gameSd.get(gameKey(active[i])) || 0) : sdArr[i];
        const otherSd = Math.max(0, (sportSd.get(sp) || 0) - excluded);
        macroRowBound = Math.max(
          macroRowBound, riskScale * MACRO_SP_CORR * sdArr[i] * otherSd
        );
      }
      globalL += macroRowBound;
      const stepSize = 1 / Math.max(1e-6, globalL);
      const allIndices = Array.from({ length: n }, (_, i) => i);
      const f = new Float64Array(n);
      const fPrev = new Float64Array(n);
      const y = new Float64Array(n);
      const z = new Float64Array(n);
      const grad = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const init = clamp((mu[i] / Math.max(1e-6, riskScale * varArr[i])) * 0.5, 0, fMax[i]);
        f[i] = init; fPrev[i] = init; y[i] = init;
      }

      let tMom = 1.0;
      for (let iter = 0; iter < 45; iter++) {
        const spRiskSum = new Map();
        const gmRiskSum = new Map();
        for (let i = 0; i < n; i++) {
          const sp = sportKey(active[i]);
          const wy = y[i] * sdArr[i];
          if (sp !== "other") spRiskSum.set(sp, (spRiskSum.get(sp) || 0) + wy);
          if (active[i].gameId) {
            const key = gameKey(active[i]);
            gmRiskSum.set(key, (gmRiskSum.get(key) || 0) + wy);
          }
        }
        for (let k = 0; k < singletonIndices.length; k++) {
          const i = singletonIndices[k];
          const sp = sportKey(active[i]);
          const gid = active[i].gameId;
          const crossSum = sp !== "other"
            ? ((spRiskSum.get(sp) || 0) - (gid ? (gmRiskSum.get(gameKey(active[i])) || 0) : y[i] * sdArr[i]))
            : 0;
          grad[i] = riskScale * (varArr[i] * y[i] + MACRO_SP_CORR * sdArr[i] * crossSum) - mu[i];
        }
        for (let b = 0; b < psdBlocks.length; b++) {
          const { bucket, m, Sigma } = psdBlocks[b];
          for (let r = 0; r < m; r++) {
            const i = bucket[r];
            const sp = sportKey(active[i]);
            const gid = active[i].gameId;
            const crossSum = sp !== "other"
              ? ((spRiskSum.get(sp) || 0) - (gid ? (gmRiskSum.get(gameKey(active[i])) || 0) : 0))
              : 0;
            let sProd = MACRO_SP_CORR * sdArr[i] * crossSum;
            for (let c = 0; c < m; c++) sProd += Sigma[r * m + c] * y[bucket[c]];
            grad[i] = riskScale * sProd - mu[i];
          }
        }
        for (let i = 0; i < n; i++) z[i] = y[i] - stepSize * grad[i];

        for (let k = 0; k < singletonIndices.length; k++) {
          const i = singletonIndices[k];
          f[i] = clamp(z[i], 0, fMax[i]);
        }
        for (let b = 0; b < psdBlocks.length; b++) {
          const bucketCap = gameCaps.get(gameKey(active[psdBlocks[b].bucket[0]])) ?? maxGameExposure;
          projectCappedSimplex(z, psdBlocks[b].bucket, fMax, bucketCap, f);
        }
        const clamped = new Array(n).fill(0);
        projectCappedSimplex(f, allIndices, fMax, effectiveMaxGrossExposure, clamped);
        for (let i = 0; i < n; i++) f[i] = clamped[i];

        let restartDot = 0, maxDelta = 0;
        for (let i = 0; i < n; i++) {
          const df = f[i] - fPrev[i];
          restartDot += (y[i] - f[i]) * df;
          if (Math.abs(df) > maxDelta) maxDelta = Math.abs(df);
        }
        if (maxDelta < 1e-7) break;
        if (restartDot > 0) {
          tMom = 1.0;
          for (let i = 0; i < n; i++) { y[i] = f[i]; fPrev[i] = f[i]; }
        } else {
          const tNext = 0.5 * (1 + Math.sqrt(1 + 4 * tMom * tMom));
          const beta = (tMom - 1) / tNext;
          for (let i = 0; i < n; i++) {
            y[i] = f[i] + beta * (f[i] - fPrev[i]);
            fPrev[i] = f[i];
          }
          tMom = tNext;
        }
      }

      // Final invariant: never let a game cluster exceed its cap after the
      // global capped-simplex projection. Scaling down preserves the gross cap.
      let gameCapScaled = 0;
      for (const [gk, bucket] of gameBuckets) {
        const bucketCap = gameCaps.get(gk) ?? maxGameExposure;
        let gameTotal = 0;
        for (const i of bucket) gameTotal += f[i];
        if (gameTotal > bucketCap && gameTotal > 0) {
          const scale = bucketCap / gameTotal;
          for (const i of bucket) f[i] *= scale;
          gameCapScaled++;
        }
      }

      let portExpRet = 0, portVar = 0;
      for (let i = 0; i < n; i++) portExpRet += f[i] * mu[i];
      for (let k = 0; k < singletonIndices.length; k++) {
        const i = singletonIndices[k];
        portVar += f[i] * f[i] * varArr[i];
      }
      for (let b = 0; b < psdBlocks.length; b++) {
        const { bucket, m, Sigma } = psdBlocks[b];
        for (let r = 0; r < m; r++) {
          const fr = f[bucket[r]];
          if (fr <= 0) continue;
          for (let c = 0; c < m; c++) portVar += fr * Sigma[r * m + c] * f[bucket[c]];
        }
      }
      // Include the same cross-game covariance used by the gradient.
      const sportRisk = new Map();
      const groupedRisk = new Map();
      for (let i = 0; i < n; i++) {
        const sp = sportKey(active[i]);
        if (sp === "other") continue;
        const risk = f[i] * sdArr[i];
        sportRisk.set(sp, (sportRisk.get(sp) || 0) + risk);
        const key = active[i].gameId
          ? gameKey(active[i]) : JSON.stringify([sp, "singleton", i]);
        groupedRisk.set(key, (groupedRisk.get(key) || 0) + risk);
      }
      let crossGameVariance = 0;
      for (const risk of sportRisk.values()) crossGameVariance += risk * risk;
      for (const risk of groupedRisk.values()) crossGameVariance -= risk * risk;
      crossGameVariance = MACRO_SP_CORR * Math.max(0, crossGameVariance);
      portVar += crossGameVariance;
      const portVol = Math.sqrt(Math.max(0, portVar));
      const portSharpe = portVol > 1e-9 ? Number((portExpRet / portVol).toFixed(2)) : 0;

      // Round down so the displayed sum can never exceed the gross-exposure cap.
      const out = active.map((b, i) => ({
        ...b,
        portfolioKellyPct: Math.floor(f[i] * 10000 + 1e-9) / 100,
        ledgerEdgeHaircutProb: Number(ledgerHaircut[i].toFixed(6)),
        ledgerKellyDampener: Number(ledgerDampener[i].toFixed(4)),
        ledgerFeedbackStatus: ledgerStatus[i]
      }));
      Object.defineProperty(out, "qpMeta", {
        enumerable: false,
        value: {
          solver: "FISTA-ConvexQP-PSD",
          blocksProjected,
          minEigBefore: Number(minEigGlobal.toFixed(4)),
          portfolioExpectedReturnPct: Number((portExpRet * 100).toFixed(2)),
          portfolioVolPct: Number((portVol * 100).toFixed(2)),
          portfolioSharpe: portSharpe,
          riskMetricScope: "model-implied; not realized historical Sharpe",
          crossGameVariance,
          openExposurePct: Number((openExposure * 100).toFixed(4)),
          effectiveMaxGrossExposurePct: Number((effectiveMaxGrossExposure * 100).toFixed(4)),
          maxGameExposurePct: Number((maxGameExposure * 100).toFixed(4)),
          openGameExposurePct,
          gameCapScaled,
          allocationHalted: false,
          unknownQuoteAgePolicy: "maximum-existing-haircut",
          ledgerFeedbackApplied: Boolean(ledgerFeedback),
          ledgerHaircutCount,
          ledgerDampenedCount
        }
      });
      return out;
    }

    return {
      estimateBetCorrelation,
      solvePortfolioKelly,
      normalizeOpenPosition,
      sumOpenExposure,
      DEFAULT_MAX_GROSS_EXPOSURE,
      HALT_RESIDUAL_THRESHOLD,
      DEFAULT_MAX_GAME_EXPOSURE,
      DEFAULT_MAX_SINGLE_BET,
      DEFAULT_MAX_ILLIQUID_PROP_EXPOSURE,
      ADVISORY_CAPS,
      resolvePosteriorSd
    };
  }

  /**
   * Bankroll Monte Carlo with max-drawdown distribution. Replaces the old
   * single-number tail-loss heuristic with an explicit simulated path risk.
   * bets: [{prob|modelProb, odds|americanOdds|decimalOdds, stakeFraction|kellyPct|stakeUnits}]
   */
  function simulateBankrollMonteCarlo(bets = [], options = {}) {
    const list = (Array.isArray(bets) ? bets : []).map(b => {
      if (!b || typeof b !== "object") return null;
      const p = Number(b.prob ?? b.modelProb ?? b.modelProbability);
      if (!Number.isFinite(p) || p <= 0 || p >= 1) return null;
      let d = null;
      for (const key of ["decimalOdds", "decimal", "odds", "americanOdds"]) {
        if (b[key] === undefined || b[key] === null || b[key] === "") continue;
        const raw = Number(b[key]);
        if (!Number.isFinite(raw) || raw === 0) continue;
        if (key === "americanOdds" || Math.abs(raw) >= 100) d = raw > 0 ? 1 + raw / 100 : 1 + 100 / Math.abs(raw);
        else if (raw > 1) d = raw;
        if (d !== null) break;
      }
      if (d === null || !(d > 1)) return null;
      let f = null;
      for (const key of ["stakeFraction", "portfolioKellyPct", "kellyPct", "stakeUnits"]) {
        const raw = Number(b[key]);
        if (!Number.isFinite(raw) || raw <= 0) continue;
        f = key === "stakeFraction" ? raw : raw / 100;
        break;
      }
      if (f === null) f = 0.01;
      f = clamp(f, 0, 0.5);
      return { p, b: d - 1, f };
    }).filter(Boolean);
    const startingBankroll = Number.isFinite(Number(options.startingBankroll)) && Number(options.startingBankroll) > 0 ? Number(options.startingBankroll) : 100;
    const trials = Math.round(clamp(Number.isFinite(Number(options.trials)) ? Number(options.trials) : 2000, 200, 20000));
    const seed = (Number(options.seed) || 20261216) >>> 0;
    if (!list.length) {
      return {
        method: "bankroll-monte-carlo", bets: 0, trials, startingBankroll, seed,
        medianEndingBankroll: startingBankroll, p5EndingBankroll: startingBankroll, p95EndingBankroll: startingBankroll,
        medianReturnPct: 0, p5ReturnPct: 0, p95ReturnPct: 0,
        medianMaxDrawdownPct: 0, p95MaxDrawdownPct: 0, ruinProbability: 0, available: false
      };
    }
    let s = seed;
    const rand = () => {
      s += 0x6D2B79F5;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const endings = [], drawdowns = [];
    let ruined = 0;
    for (let trial = 0; trial < trials; trial++) {
      let bankroll = startingBankroll, peak = startingBankroll, maxDd = 0;
      for (const bet of list) {
        if (bankroll <= 0) break;
        const stake = bankroll * bet.f;
        bankroll = rand() < bet.p ? bankroll + stake * bet.b : bankroll - stake;
        if (bankroll > peak) peak = bankroll;
        const dd = peak > 0 ? (peak - bankroll) / peak : 1;
        if (dd > maxDd) maxDd = dd;
      }
      if (bankroll <= startingBankroll * 0.05) ruined++;
      endings.push(bankroll); drawdowns.push(maxDd * 100);
    }
    endings.sort((a, b) => a - b); drawdowns.sort((a, b) => a - b);
    const q = (arr, p) => { const x = (arr.length - 1) * p; const lo = Math.floor(x), hi = Math.ceil(x); return arr[lo] + (arr[hi] - arr[lo]) * (x - lo); };
    const medEnd = q(endings, 0.5), p5End = q(endings, 0.05), p95End = q(endings, 0.95);
    const pct = (v) => Number((((v - startingBankroll) / startingBankroll) * 100).toFixed(2));
    return {
      method: "bankroll-monte-carlo", bets: list.length, trials, startingBankroll, seed,
      medianEndingBankroll: Number(medEnd.toFixed(2)), p5EndingBankroll: Number(p5End.toFixed(2)), p95EndingBankroll: Number(p95End.toFixed(2)),
      medianReturnPct: pct(medEnd), p5ReturnPct: pct(p5End), p95ReturnPct: pct(p95End),
      medianMaxDrawdownPct: Number(q(drawdowns, 0.5).toFixed(2)),
      p95MaxDrawdownPct: Number(q(drawdowns, 0.95).toFixed(2)),
      maxSimulatedDrawdownPct: Number(q(drawdowns, 1).toFixed(2)),
      ruinProbability: Number((ruined / trials).toFixed(4)),
      available: true
    };
  }

  const api = {
    createKellyOptimizer,
    simulateBankrollMonteCarlo,
    DEFAULT_MAX_GROSS_EXPOSURE,
    HALT_RESIDUAL_THRESHOLD,
    DEFAULT_MAX_GAME_EXPOSURE,
    DEFAULT_MAX_SINGLE_BET,
    DEFAULT_MAX_ILLIQUID_PROP_EXPOSURE,
    ADVISORY_CAPS,
    normalizeOpenPosition,
    sumOpenExposure,
    resolvePosteriorSd
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.KellyOptimizer = api;
})(/** @type {any} */ (typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : null)));
