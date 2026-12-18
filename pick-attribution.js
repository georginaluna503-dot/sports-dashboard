// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * pick-attribution.js — "Why This Pick" Explanations (UMD)
 *
 * Developer Notes:
 * - Turns an evaluated market / prop record into a structured factor list.
 *   It never invents missing numbers: absent inputs produce neutral factors
 *   with an explicit "not provided" detail.
 * - Pure module with optional use of Uncertainty for bands.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./uncertainty.js"), require("./stats-utils.js"));
  else root.PickAttribution = factory(root.Uncertainty, root.StatsUtils);
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function(U, _SU) {
  "use strict";
  if (!_SU || typeof _SU.finite !== "function") throw new Error("pick-attribution.js requires stats-utils.js");

  const finite = _SU.finite;
  function firstFinite(...vals) { for (const v of vals) { const n = finite(v); if (n !== null) return n; } return null; }
  function firstProb(...vals) {
    for (const v of vals) {
      const n = finite(v);
      if (n !== null && n > 0 && n <= 1) return n;
      if (n !== null && n > 1 && n <= 100) return n / 100;
    }
    return null;
  }
  const clampProb = _SU.clampProb;
  const logit = _SU.logit;
  function pct(v, digits = 1) { return v === null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(digits)}%`; }
  function probPct(v, digits = 1) { return v === null ? "—" : `${(v * 100).toFixed(digits)}%`; }
  function validOdds(v) { const n = finite(v); return n !== null && Math.abs(n) >= 100 ? n : null; }
  function fmtOdds(o) { const n = finite(o); return n === null ? "—" : (n > 0 ? `+${n}` : `${n}`); }
  const implied = (o) => { const n = validOdds(o); if (n === null) return null; return _SU.impliedProb(n); };
  function evPct(prob, odds) {
    const o = validOdds(odds); if (prob === null || o === null) return null;
    const dec = _SU.decimalFromAmerican(o);
    return (prob * (dec - 1) - (1 - prob)) * 100;
  }
  function factor(label, impact, detail, value = null) { return { label, impact, detail, value }; }
  function formatCopulaSummary(copula) {
    const x = copula && typeof copula === "object" ? copula : null;
    if (!x) return "";
    const legs = finite(x.legCount);
    const joint = finite(x.jointWinProb);
    const indep = finite(x.independentProb);
    const lift = finite(x.copulaLiftPct);
    const trials = finite(x.trials);
    const family = String(x.copulaFamily || "").trim();
    const parts = [
      legs === null ? "legs not provided" : `${legs} legs`,
      `Joint ${probPct(joint)} vs indep ${probPct(indep)}`
    ];
    if (lift !== null) parts.push(`Lift ${pct(lift)}`);
    if (family) parts.push(family);
    parts.push(trials === null ? "trials not provided" : `${trials} trials`);
    return parts.join(" · ");
  }

  function explainMarketPick(m) {
    const x = m && typeof m === "object" ? m : {};
    const sideRaw = String(x.side || x.pick || x.selection || x.recommendation || "").toUpperCase();
    const side = /AWAY/.test(sideRaw) ? "AWAY" : (/DRAW/.test(sideRaw) ? "DRAW" : (/HOME/.test(sideRaw) ? "HOME" : (sideRaw || "PICK")));
    const market = String(x.market || x.marketLabel || x.marketType || "Moneyline");
    const odds = validOdds(x.odds ?? x.price ?? x.americanOdds ?? x.bestOdds);
    const modelProb = firstProb(x.modelProb, x.modelHomeProb, x.calibratedProb, x.estimatedProb, x.simProb, x.consensusModelProb, x.prob);
    const marketProb = firstProb(x.marketProb, x.noVigProb, x.fairProb, x.nvProb, x.noVigHomeProb, x.deVigProb, x.marketNoVigProb, implied(odds));
    const edgePct = firstFinite(x.edgePct, x.edge, (modelProb !== null && marketProb !== null) ? (modelProb - marketProb) * 100 : null);
    const ev = firstFinite(x.evPct, x.ev, evPct(modelProb, odds));
    const bookCount = firstFinite(x.bookCount, x.books, x.providerCount);
    const quoteAgeMin = firstFinite(x.quoteAgeMin, x.quoteAgeMinutes);
    const dispersionBps = firstFinite(x.dispersionBps, x.dispersion);
    const sampleN = firstFinite(x.sampleSize, x.modelN, x.n, x.calibrationN, x.holdoutN);
    const blendedInput = firstProb(x.blendedProb, x.combinedProb);
    const modelWeight = (blendedInput !== null && modelProb !== null && marketProb !== null) ? (() => {
      // How far the final view sits between market and model on the logit scale.
      const lm = logit(marketProb), lmod = logit(modelProb), lb = logit(blendedInput);
      const denom = lmod - lm;
      return Math.abs(denom) > 1e-6 ? Math.min(1, Math.max(0, (lb - lm) / denom)) : null;
    })() : null;
    const factors = [];
    if (marketProb !== null) {
      factors.push(factor("Market anchor (no-vig)", "neutral", `De-vigged market probability ${probPct(marketProb)}${odds !== null ? ` at ${fmtOdds(odds)}` : ""}`, Number(marketProb.toFixed(4))));
    } else factors.push(factor("Market anchor (no-vig)", "neutral", "No-vig market probability not present on this record", null));
    if (modelProb !== null) {
      const diff = marketProb !== null ? (modelProb - marketProb) * 100 : null;
      factors.push(factor("Model probability", diff === null ? "neutral" : (diff > 0 ? "positive" : (diff < 0 ? "negative" : "neutral")),
        `Model ${probPct(modelProb)}${diff === null ? "" : ` vs market ${probPct(marketProb)} (${pct(diff)})`}`, Number(modelProb.toFixed(4))));
    } else factors.push(factor("Model probability", "neutral", "No model probability on this record (market-only view)", null));
    // Only describe a blend when the caller actually supplied the blended probability;
    // never invent a 65/35 mix that disagrees with the engine settings.
    const blend = (modelProb !== null && marketProb !== null) ? blendedInput : null;
    if (blend !== null) {
      const wTxt = modelWeight !== null ? `${Math.round(modelWeight * 100)}% model / ${100 - Math.round(modelWeight * 100)}% market` : "reported blend";
      factors.push(factor(`Logit blend (${wTxt})`, (blend - marketProb) > 0 ? "positive" : "negative",
        `Blended view ${probPct(blend)} (gap to market ${pct((blend - marketProb) * 100)})`, Number(blend.toFixed(4))));
    }
    if (edgePct !== null || ev !== null) {
      const impact = ev !== null ? (ev >= 2 ? "positive" : (ev > 0 ? "neutral" : "negative")) : (edgePct > 0 ? "positive" : "negative");
      factors.push(factor("Priced edge", impact, `Edge ${pct(edgePct)} · EV ${pct(ev)}${odds !== null ? ` at ${fmtOdds(odds)}` : ""}`, ev));
    }
    if (bookCount !== null) {
      const impact = bookCount >= 3 ? "positive" : (bookCount <= 1 ? "negative" : "neutral");
      factors.push(factor("Market breadth", impact, `${bookCount} book${bookCount === 1 ? "" : "s"} in consensus${dispersionBps !== null ? ` · dispersion ${dispersionBps} bps` : ""}`, bookCount));
    } else factors.push(factor("Market breadth", "neutral", "Book count not present on this record", null));
    if (quoteAgeMin !== null) {
      const stale = quoteAgeMin > 5;
      factors.push(factor("Quote freshness", stale ? "negative" : "positive", stale ? `Quote is ${quoteAgeMin.toFixed(1)} min old (stale > 5 min)` : `Quote age ${quoteAgeMin.toFixed(1)} min`, quoteAgeMin));
    } else factors.push(factor("Quote freshness", "neutral", "Quote timestamp/age not present on this record", null));
    if (sampleN !== null) {
      const gate = U && U.sampleGate ? U.sampleGate(sampleN, 200) : null;
      factors.push(factor("Calibration sample", gate ? (gate.passed ? "positive" : "negative") : "neutral",
        `${sampleN} graded games${gate ? ` · gate ${gate.text}` : ""}`, sampleN));
    } else factors.push(factor("Calibration sample", "neutral", "Model sample size not present on this record", null));
    if (x.weakEv === true) factors.push(factor("Weak-EV flag", "negative", "Engine flagged this quote as weak EV (low edge or poor consensus)", null));
    const warnings = [];
    if (x.weakEv === true) warnings.push("Engine flagged weak EV");
    if (bookCount !== null && bookCount <= 1) warnings.push("Single-book price — no cross-book verification");
    if (quoteAgeMin !== null && quoteAgeMin > 5) warnings.push(`Stale quote (${quoteAgeMin.toFixed(1)} min)`);
    if (edgePct !== null && edgePct <= 0) warnings.push("Model does not beat the no-vig market on this side");
    if (x.sizingEligible === false) warnings.push("Not eligible for staking in the current risk settings");
    const verdict = modelProb === null ? "Market-only view: no model probability to attribute."
      : (ev !== null && ev > 0 && edgePct !== null && edgePct > 0 ? `Model edge ${pct(edgePct)} and EV ${pct(ev)} at ${fmtOdds(odds)}.`
        : (edgePct !== null && edgePct > 0 ? `Positive model edge ${pct(edgePct)} but EV ${pct(ev)} after price.` : "No positive model edge over the de-vigged market."));
    return {
      schema: "pick-attribution-v1", kind: "market",
      title: `${x.matchup || `${x.awayTeam || x.away || ""} @ ${x.homeTeam || x.home || ""}`.trim() || "Game"} — ${market}${side && side !== "PICK" ? ` · ${side.replace(/^.*?:\s*/, "")}` : ""}`.trim(),
      side, market, odds, league: x.league || "", gameId: x.gameId ?? x.id ?? null,
      probabilities: { model: modelProb, market: marketProb, blended: blend, blendWeight: modelWeight },
      edgePct, evPct: ev,
      factors, warnings, verdict,
      inputsMissing: { modelProb: modelProb === null, marketProb: marketProb === null, odds: odds === null, bookCount: bookCount === null, quoteAgeMin: quoteAgeMin === null }
    };
  }

  function meanOf(arr) {
    const a = (Array.isArray(arr) ? arr : []).map(finite).filter(v => v !== null);
    return a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
  }
  function propHitProb(x, line) {
    const direct = firstProb(x.hitProb, x.empiricalProb, x.bayesProb, x.overProb, x.prob, x.modelProb);
    if (direct !== null) return { p: direct, source: "provided" };
    const recent = (Array.isArray(x.recentVals) ? x.recentVals : []).map(finite).filter(v => v !== null);
    if (recent.length >= 3 && line !== null) {
      const wins = recent.filter(v => v > line).length;
      const rate = wins / recent.length;
      const prior = 0.5, shrink = recent.length / (recent.length + 6);
      return { p: shrink * rate + (1 - shrink) * prior, source: `shrunk recent hit rate ${wins}/${recent.length}` };
    }
    return { p: null, source: "none" };
  }

  function explainPropPick(p) {
    const x = p && typeof p === "object" ? p : {};
    const sideRaw = String(x.side || x.recommendation || x.pick || (x.direction || "")).toUpperCase();
    const side = /UNDER/.test(sideRaw) ? "UNDER" : (/OVER/.test(sideRaw) ? "OVER" : (sideRaw || "PICK"));
    const player = String(x.player || x.playerName || x.name || "Player");
    const market = String(x.market || x.statType || x.propType || x.stat || "Prop");
    const line = firstFinite(x.line, x.propLine, x.target);
    const lineDisplay = String(x.lineDisplay ?? "").trim() || (line !== null ? String(line) : "—");
    const odds = validOdds(x.odds ?? (side === "UNDER" ? (x.underOdds ?? x.oddsUnder) : (x.overOdds ?? x.oddsOver)) ?? x.price);
    const projection = firstFinite(x.projection, x.projectedLine, x.proj, x.modelLine, x.modelProjection, x.mean, x.distribution?.mean);
    const shift = (projection !== null && line !== null) ? (projection - line) * (side === "UNDER" ? -1 : 1) : null;
    const hit = propHitProb(x, line);
    const hitProb = hit.p;
    const edgePct = firstFinite(x.edgePct, x.edge, (hitProb !== null && line !== null && projection !== null) ? (side === "UNDER" ? (line - projection) : (projection - line)) : null);
    const ev = firstFinite(x.evPct, x.ev, evPct(hitProb, odds));
    const recent = (Array.isArray(x.recentVals) ? x.recentVals : []).map(finite).filter(v => v !== null);
    const contextMult = firstFinite(x.contextMult, x.contextMultiplier, x.multiplier, x.context, x.matchupMultiplier);
    const ctxObj = x.context && typeof x.context === "object" ? x.context : null;
    const books = firstFinite(x.bookCount, x.books, x.providerCount);
    const book = x.sportsbook || x.book || x.bookName || "";
    const factors = [];
    if (projection !== null && line !== null) {
      const better = side === "UNDER" ? projection < line : projection > line;
      factors.push(factor("Projection vs line", better ? "positive" : (projection === line ? "neutral" : "negative"),
        `${side === "UNDER" ? "Under" : "Over"} ${lineDisplay}: model projection ${projection}${shift !== null ? ` (${shift >= 0 ? "+" : ""}${shift.toFixed(2)} in pick direction)` : ""}`, projection));
    } else factors.push(factor("Projection vs line", "neutral", projection === null ? "Model projection not present on this record" : "Prop line not present on this record", projection));
    if (hitProb !== null) {
      const band = (U && U.proportionBand && recent.length >= 3) ? U.proportionBand(hitProb, recent.length) : null;
      factors.push(factor("Probability estimate", (ev !== null && ev > 0) ? "positive" : "neutral",
        `${probPct(hitProb)} hit probability (${hit.source})${band ? ` · ±${(band.halfWidth * 100).toFixed(1)}% at n=${recent.length}` : ""}`, Number(hitProb.toFixed(4))));
    } else factors.push(factor("Probability estimate", "neutral", "No hit probability or recent sample (n≥3) on this record", null));
    if (contextMult !== null) {
      factors.push(factor("Context multiplier", contextMult >= 1 ? "positive" : "negative", `Context adjustment ×${contextMult.toFixed(2)} applied by the prop model`, contextMult));
    } else if (ctxObj && typeof ctxObj === "object") {
      const entries = Object.entries(ctxObj).filter(([, v]) => finite(v) !== null && Number(v) !== 1).slice(0, 5);
      factors.push(factor("Context multipliers", entries.some(([, v]) => Number(v) > 1) ? "positive" : (entries.length ? "negative" : "neutral"),
        entries.length ? entries.map(([k, v]) => `${k} ×${Number(v).toFixed(2)}`).join(", ") : "All context multipliers neutral (×1.00)", null));
    } else factors.push(factor("Context multipliers", "neutral", "No player/opponent context adjustment on this record", null));
    if (odds !== null) {
      factors.push(factor("Price & expected value", ev === null ? "neutral" : (ev >= 2 ? "positive" : (ev > 0 ? "neutral" : "negative")),
        `${side} at ${fmtOdds(odds)}${ev !== null ? ` · EV ${pct(ev)}` : " · EV not computed (no probability)"}`, ev));
    } else factors.push(factor("Price & expected value", "neutral", "No American odds on this record", null));
    if (book || books !== null) {
      const n = books !== null ? books : 1;
      factors.push(factor("Book & consensus", n >= 3 ? "positive" : (n <= 1 ? "negative" : "neutral"),
        `${book || "Book"}${books !== null ? ` · ${books} book quote${books === 1 ? "" : "s"}` : ""}`, books));
    }
    if (x.empiricalCorrelation || x.correlation) {
      const corr = finite(x.empiricalCorrelation ?? x.correlation);
      factors.push(factor("Empirical leg correlation", corr === null ? "neutral" : (Math.abs(corr) >= 0.15 ? "positive" : "neutral"),
        `Correlated-leg r=${corr === null ? "—" : corr.toFixed(2)} applied by the prop distribution model`, corr));
    }
    const copula = x.sgpCopula && typeof x.sgpCopula === "object" ? x.sgpCopula : null;
    if (copula) {
      const legs = finite(copula.legCount);
      factors.push(factor("Same-game copula (group context)", "neutral",
        `Same-game group · ${formatCopulaSummary(copula)} — shared group context, not a per-pick edge`, legs));
    }
    if (recent.length) {
      factors.push(factor("Recent sample", recent.length >= 5 ? "positive" : "negative",
        `${recent.length} recent value${recent.length === 1 ? "" : "s"} · mean ${meanOf(recent).toFixed(2)} · range ${Math.min(...recent)}–${Math.max(...recent)}`, recent.length));
    } else factors.push(factor("Recent sample", "neutral", "No recent game-log values on this record", null));
    const warnings = [];
    if (ev !== null && ev <= 0) warnings.push("Non-positive EV at the quoted price");
    if (books !== null && books <= 1) warnings.push("Single-book prop price — line shopping not verified");
    if (recent.length > 0 && recent.length < 5) warnings.push(`Small recent sample (n=${recent.length})`);
    if (projection === null) warnings.push("No model projection attached");
    if (x.weakEv === true) warnings.push("Engine flagged weak EV");
    const verdict = (shift !== null && shift > 0 && ev !== null && ev > 0) ? `${side} ${lineDisplay}: projection ${projection} beats the line by ${shift.toFixed(2)} with EV ${pct(ev)}.`
      : (projection === null ? "No projection attribution available; factors show only the inputs present."
        : (ev !== null && ev > 0 ? `Positive EV ${pct(ev)} on ${side} ${lineDisplay}.` : `Model does not show positive EV at ${fmtOdds(odds)}.`));
    return {
      schema: "pick-attribution-v1", kind: "prop",
      title: `${player} — ${market} ${side}${line !== null ? ` ${lineDisplay}` : ""}`,
      side, market, line, odds, player,
      projection, shift, hitProb,
      probabilities: { hit: hitProb, marketImplied: implied(odds) },
      edgePct, evPct: ev,
      factors, warnings, verdict,
      inputsMissing: { projection: projection === null, line: line === null, odds: odds === null, hitProb: hitProb === null, recentVals: recent.length === 0 }
    };
  }

  function explainPick(item, kind) {
    const k = kind || (item && (item.player || item.playerName || item.propId) ? "prop" : "market");
    return k === "prop" ? explainPropPick(item) : explainMarketPick(item);
  }

  return Object.freeze({ explainMarketPick, explainPropPick, explainPick, formatCopulaSummary });
});
