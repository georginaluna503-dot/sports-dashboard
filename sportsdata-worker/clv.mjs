// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/clv.mjs — Server-side CLV lifecycle
 *
 * Sharp CLV scope: moneyline, spread and total from the Pinnacle sharp feed.
 * Player props use a separate consensus CLV bucket and never count as missing
 * sharp quotes. Game Props are not priced by the current feed parser, so they
 * are not claimed as a sharp CLV market.
 *
 * A signal records:
 *   open   = first valid quote of the event (opening line)
 *   taken  = timestamped model signal (first POST wins; never overwritten)
 *   close  = last pre-kickoff tick frozen at start_time (event.closing)
 * ═══════════════════════════════════════════════════════════════════════ */

import { buildSharpFeedFromRows } from "./providers.mjs";
import { summarizePropClvPositions } from "./prop-clv.mjs";

export const CLV_TARGET_GAMES = 7500;
export const SHARP_CLV_MARKETS = Object.freeze(["moneyline", "spread", "total"]);
export const PLAYER_PROP_CLV_NOTE = "Player props use a separate consensus CLV; sharp CLV covers moneylines, spreads, and totals.";

const SIDES = new Set(["home", "away", "draw", "over", "under"]);
const FIELD_ALIASES = {
  ml: "moneyline", moneyline: "moneyline", money_line: "moneyline",
  spread: "spread", handicap: "spread", runline: "spread",
  total: "total", totals: "total", overunder: "total", "over/under": "total",
  game_prop: "game_prop", "game prop": "game_prop", "game props": "game_prop", gameprop: "game_prop",
  player_prop: "player_prop", "player prop": "player_prop", "player props": "player_prop", playerprop: "player_prop"
};

export function normalizeClvMarket(market) {
  const key = String(market || "moneyline").trim().toLowerCase().replace(/\s+/g, " ");
  return FIELD_ALIASES[key] || key.replace(/\s+/g, "_");
}

function implied(odds) {
  const n = Number(odds);
  if (!Number.isFinite(n) || n === 0) return null;
  return n > 0 ? 100 / (n + 100) : (-n) / (-n + 100);
}

/** Probability of a side from one line snapshot (no-vig within that market). */
export function sideProbability(line, market, side) {
  if (!line) return null;
  const mk = normalizeClvMarket(market);
  const sd = String(side || "").toLowerCase();
  const pair = (a, b) => {
    const pa = implied(a), pb = implied(b);
    if (pa === null || pb === null || pa + pb <= 0) return null;
    return { a: pa / (pa + pb), b: pb / (pa + pb), sum: pa + pb };
  };
  if (mk === "moneyline") {
    const pH = implied(line.homeMl), pA = implied(line.awayMl), pD = implied(line.drawMl);
    if (pH === null || pA === null) return null;
    const sum = pH + pA + (pD === null ? 0 : pD);
    if (!(sum > 0)) return null;
    if (sd === "draw") return pD === null ? null : pD / sum;
    if (sd === "home") return pH / sum;
    if (sd === "away") return pA / sum;
    return null;
  }
  if (mk === "spread") {
    const p = pair(line.spreadOdds ?? line.homeSpreadOdds, line.awaySpreadOdds);
    if (!p) return null;
    return sd === "home" ? p.a : (sd === "away" ? p.b : null);
  }
  if (mk === "total") {
    const p = pair(line.overOdds, line.underOdds);
    if (!p) return null;
    return sd === "over" ? p.a : (sd === "under" ? p.b : null);
  }
  return null;
}

function normalCdf(z) {
  // Abramowitz and Stegun 7.1.26 erf approximation.
  const x = Number(z);
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * ax);
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-ax * ax);
  return 0.5 * (1 + sign * y);
}

function normalInv(p) {
  const prob = Math.min(0.9995, Math.max(0.0005, Number(p)));
  if (!(prob > 0)) return 0;
  if (prob < 0.5) return -normalInv(1 - prob);
  let lo = 0, hi = 5;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (normalCdf(mid) < prob) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

function sideSpread(line, side) {
  if (!line) return null;
  const home = Number(line.spread);
  if (!Number.isFinite(home)) return null;
  if (side === "home") return home;
  if (side === "away") return -home;
  return null;
}

function spreadSigma(closeLine, sport) {
  const sp = String(sport || "").toLowerCase();
  let def = 11.5;
  if (/football/.test(sp)) def = 13.5;
  else if (/baseball/.test(sp)) def = 4.0;
  else if (/hockey/.test(sp)) def = 3.0;
  else if (/soccer/.test(sp)) def = 2.6;
  else if (/basketball/.test(sp)) def = 11.5;
  else if (/tennis/.test(sp)) def = 3.5;
  const spread = Number(closeLine?.spread);
  if (!Number.isFinite(spread) || Math.abs(spread) < 0.5) return def;
  const homeWin = sideProbability(closeLine, "moneyline", "home");
  const awayWin = sideProbability(closeLine, "moneyline", "away");
  const favWin = spread < 0 ? homeWin : awayWin;
  if (favWin !== null && favWin > 0.51 && favWin < 0.98) {
    const z = normalInv(favWin);
    const est = Math.abs(spread) / z;
    if (Number.isFinite(est) && est >= 1 && est <= 40) return est;
  }
  return def;
}

/**
 * Closing cover probability for a spread taken at takenSpread. The close price
 * sets the baseline side probability at the closing handicap; the change from
 * the taken handicap to the closing handicap moves that probability by the
 * normal margin distribution (sigma from the close spread and moneyline).
 */
function spreadCloseProb(closeLine, side, takenSpread, sport) {
  const base = sideProbability(closeLine, "spread", side);
  if (base === null) return null;
  const closeSpread = sideSpread(closeLine, side);
  const taken = Number(takenSpread);
  if (closeSpread === null || !Number.isFinite(taken) || Math.abs(taken - closeSpread) < 1e-9) return base;
  const sigma = spreadSigma(closeLine, sport);
  const z = normalInv(base);
  return Math.min(0.999, Math.max(0.001, normalCdf(z + (taken - closeSpread) / sigma)));
}

function lineForMarket(event, which, market) {
  if (!event) return null;
  const line = event[which] || (which === "latest" ? event.latest : null);
  return line || null;
}

export function eventSideProb(event, which, market, side) {
  const line = lineForMarket(event, which, market);
  if (!line) return null;
  return sideProbability(line, market, side);
}

function eventFromRows(rows, opts) {
  const events = buildSharpFeedFromRows(rows, {
    sinceMs: 0, nowMs: opts.nowMs, limit: 20, eventKey: opts.eventKey, provider: opts.provider
  });
  return events[0] || null;
}

async function fetchEvent(store, eventKey, nowMs) {
  if (typeof store.getSharpFeedRows !== "function") return null;
  const rows = await store.getSharpFeedRows({ sinceMs: 0, eventKey, limit: 20, nowMs });
  return eventFromRows(rows, { nowMs, eventKey });
}

function round2(v) { return Number.isFinite(v) ? Number(v.toFixed(2)) : null; }

export async function recordClvSignal(store, raw, nowMs = Date.now()) {
  if (!raw || typeof raw !== "object") return { recorded: false, reason: "invalid signal" };
  const kind = String(raw.kind || "sharp").toLowerCase() === "player_consensus" ? "player_consensus" : "sharp";
  const eventKey = String(raw.eventKey || raw.event_key || "").trim();
  const market = normalizeClvMarket(raw.market);
  const side = String(raw.side || "").trim().toLowerCase();
  const provider = String(raw.provider || "Pinnacle");
  const source = String(raw.source || "").slice(0, 80);
  if (!eventKey) return { recorded: false, reason: "eventKey is required" };
  if (!SIDES.has(side)) return { recorded: false, reason: "unknown side" };
  if (!raw.source) return { recorded: false, reason: "signal source is required" };

  if (kind === "sharp") {
    if (!SHARP_CLV_MARKETS.includes(market)) return { recorded: false, reason: "market is outside sharp CLV scope (ML/Spread/Total)" };
    const event = await fetchEvent(store, eventKey, nowMs);
    if (!event) return { recorded: false, reason: "event not found in sharp feed" };
    if (!event.startMs) return { recorded: false, reason: "event start time is missing" };
    if (nowMs >= event.startMs) return { recorded: false, reason: "event already started; taken signal must be pregame" };
    const openProb = eventSideProb(event, "opening", market, side);
    const takenProb = eventSideProb(event, "latest", market, side);
    if (openProb === null || takenProb === null) return { recorded: false, reason: `side ${side} is not priced for ${market}` };
    const rawTakenLine = Number(raw.takenLine ?? raw.takenSpread ?? raw.handicap);
    const takenLine = market === "spread"
      ? (Number.isFinite(rawTakenLine)
        ? (side === "home" ? rawTakenLine : -rawTakenLine)
        : sideSpread(event.latest, side))
      : null;
    const closedAt = event.closing ? Number(event.closing.capturedAt) || null : null;
    const closeProb = event.closing
      ? (market === "spread" ? spreadCloseProb(event.closing, side, takenLine, event.sport) : eventSideProb(event, "closing", market, side))
      : null;
    const takenAt = Number.isFinite(Number(raw.takenAt)) && Number(raw.takenAt) > 0 ? Number(raw.takenAt) : nowMs;
    const sig = {
      kind, provider, eventKey, market, side,
      eventStartMs: event.startMs,
      openedAt: Number(event.opening?.capturedAt) || null,
      openProb: round2(openProb * 10000) / 10000,
      takenAt: Math.min(takenAt, nowMs),
      takenProb: round2(takenProb * 10000) / 10000,
      takenLine: takenLine === null ? null : round2(takenLine),
      closedAt, closeProb: closeProb === null ? null : round2(closeProb * 10000) / 10000,
      clvPct: closeProb === null ? null : round2((closeProb - takenProb) * 100),
      source, updatedAt: nowMs
    };
    if (event.closing && closedAt && closedAt <= event.startMs && closeProb !== null) {
      sig.closedAt = closedAt;
      sig.clvPct = round2((closeProb - takenProb) * 100);
    }
    const saved = await store.saveClvSignal(sig);
    return { recorded: saved > 0, duplicate: saved === 0, signal: sig };
  }

  // Separate consensus CLV for player props: requires explicit open/taken
  // probabilities from a real consensus source; never derived from Pinnacle.
  const openProb = Number(raw.openProb), takenProb = Number(raw.takenProb);
  if (!(openProb > 0 && openProb < 1) || !(takenProb > 0 && takenProb < 1)) {
    return { recorded: false, reason: "player props consensus signal needs openProb and takenProb in 0-1" };
  }
  const closeProb = Number(raw.closeProb);
  const hasClose = closeProb > 0 && closeProb < 1;
  const sig = {
    kind: "player_consensus", provider: String(raw.provider || "Consensus"), eventKey, market: "player_prop", side,
    eventStartMs: Number(raw.eventStartMs) || null, openedAt: Number(raw.openedAt) || null, openProb,
    takenAt: Number(raw.takenAt) || nowMs, takenProb, closedAt: hasClose ? (Number(raw.closedAt) || nowMs) : null,
    closeProb: hasClose ? closeProb : null, clvPct: hasClose ? round2((closeProb - takenProb) * 100) : null,
    source, updatedAt: nowMs,
    ...(raw.player ? { player: String(raw.player) } : {}),
    ...(raw.stat ? { stat: String(raw.stat) } : {})
  };
  const saved = await store.saveClvSignal(sig);
  return { recorded: saved > 0, duplicate: saved === 0, signal: sig };
}

/** Close open signals whose event has started, using the frozen pregame close. */
export async function closeOpenClvSignals(store, nowMs = Date.now()) {
  if (typeof store.getClvSignals !== "function" || typeof store.saveClvSignal !== "function") return { closed: 0 };
  const open = await store.getClvSignals({ openOnly: true });
  const byEvent = new Map();
  for (const sig of open) {
    if (sig.kind !== "sharp") continue;
    if (!byEvent.has(sig.eventKey)) byEvent.set(sig.eventKey, []);
    byEvent.get(sig.eventKey).push(sig);
  }
  let closed = 0;
  for (const [eventKey, list] of byEvent) {
    let event = null;
    try { event = await fetchEvent(store, eventKey, nowMs); } catch (_) { event = null; }
    if (!event || !event.startMs || nowMs < event.startMs || !event.closing) continue;
    const closeTs = Number(event.closing.capturedAt) || 0;
    if (!(closeTs > 0) || closeTs > event.startMs) continue;
    for (const sig of list) {
      const closeProb = sig.market === "spread"
        ? spreadCloseProb(event.closing, sig.side, sig.takenLine, event.sport)
        : eventSideProb(event, "closing", sig.market, sig.side);
      if (closeProb === null) continue;
      const saved = await store.saveClvSignal({
        ...sig, closedAt: closeTs, closeProb: round2(closeProb * 10000) / 10000,
        clvPct: round2((closeProb - Number(sig.takenProb)) * 100), updatedAt: nowMs
      });
      if (saved > 0) closed++;
    }
  }
  return { closed };
}

export function summarizeClvSignals(signals, nowMs = Date.now()) {
  const list = Array.isArray(signals) ? signals : [];
  const summarize = (rows, scope, note) => {
    const taken = rows.length;
    const opened = rows.filter(s => s.openedAt && s.openProb !== null && s.openProb !== undefined).length;
    const closed = rows.filter(s => s.closedAt && Number.isFinite(Number(s.clvPct)));
    const vals = closed.map(s => Number(s.clvPct));
    const mean = vals.length ? round2(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
    const positive = vals.length ? round2(100 * vals.filter(v => v > 0).length / vals.length) : null;
    return {
      scope, note, targetGames: CLV_TARGET_GAMES, target: CLV_TARGET_GAMES,
      opened, taken, closed: closed.length, n: closed.length, open: taken - closed.length,
      meanPct: mean, positivePct: positive
    };
  };
  const sharpRows = list.filter(s => String(s.kind || "sharp") === "sharp" && SHARP_CLV_MARKETS.includes(normalizeClvMarket(s.market)));
  const playerRows = list.filter(s => String(s.kind || "") === "player_consensus");
  return {
    schema: "sports-clv-summary-v1",
    generatedAt: new Date(nowMs).toISOString(),
    targetGames: CLV_TARGET_GAMES,
    sharpMarkets: SHARP_CLV_MARKETS,
    sharp: summarize(sharpRows, "moneyline+spread+total", "Pinnacle sharp feed; open/taken/close are written by the worker."),
    playerProps: summarize(playerRows, "player_props_consensus", PLAYER_PROP_CLV_NOTE),
    retail: summarize(list.filter(s => String(s.kind || "") === "retail_consensus"), "retail_consensus", "Retail CLV uses sportsdataverse frozen pregame closes.")
  };
}

export async function getClvSummary(store, nowMs = Date.now()) {
  if (!store || typeof store.getClvSignals !== "function") return summarizeClvSignals([], nowMs);
  let signals = [];
  try { signals = await store.getClvSignals({}); } catch (_) { signals = []; }
  const summary = summarizeClvSignals(signals, nowMs);
  // Retail player props consensus positions (Fly SQLite / D1) graded from
  // ESPN box scores take precedence over ad-hoc player_consensus signals.
  if (typeof store.getPropClvPositions === "function") {
    try {
      const positions = await store.getPropClvPositions({ limit: 100000 });
      if (Array.isArray(positions) && positions.length) {
        summary.playerProps = summarizePropClvPositions(positions, nowMs);
      }
    } catch (_) { /* prop CLV table missing must not break sharp CLV */ }
  }
  return summary;
}
