// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * forward-picks.mjs — immutable server-side pregame forward log
 *
 * The self-hosted service accepts picks only before kickoff on the server clock.
 * First write wins; a later request can never overwrite or backdate a pick.
 * ═══════════════════════════════════════════════════════════════════════ */

const MAX_PICKS = 250;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MARKETS = new Set(["moneyline-two-way", "moneyline", "spread", "total"]);

function roundProb(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0 || n >= 1) return null;
  return Number(n.toFixed(6));
}

function oddsOrNull(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return null;
  return Math.trunc(n);
}

export function normalizeForwardPick(raw, nowMs) {
  if (!raw || typeof raw !== "object") return { ok: false, reason: "pick is not an object" };
  const eventKey = String(raw.eventKey ?? raw.eventId ?? "").trim();
  const predictionAt = Number(raw.predictionAt);
  const kickoffAt = Number(raw.kickoffAt);
  const side = String(raw.side || "HOME").toUpperCase();
  const market = String(raw.market || "moneyline-two-way").trim().toLowerCase();
  const modelProbability = roundProb(raw.modelProbability);
  const marketProbability = roundProb(raw.marketProbability);
  if (!eventKey) return { ok: false, reason: "eventKey is required" };
  if (!Number.isFinite(predictionAt) || predictionAt <= 0) return { ok: false, reason: "predictionAt is required" };
  if (!Number.isFinite(kickoffAt) || kickoffAt <= 0) return { ok: false, reason: "kickoffAt is required" };
  if (predictionAt >= kickoffAt) return { ok: false, reason: "not-pregame" };
  if (nowMs >= kickoffAt) return { ok: false, reason: "post-kickoff-retroactive-rejected" };
  if (predictionAt > nowMs + MAX_FUTURE_SKEW_MS) return { ok: false, reason: "predictionAt-in-future" };
  if (side !== "HOME" && side !== "AWAY") return { ok: false, reason: "invalid side" };
  if (!MARKETS.has(market)) return { ok: false, reason: "unsupported market" };
  if (modelProbability === null) return { ok: false, reason: "invalid modelProbability" };
  if (marketProbability === null) return { ok: false, reason: "invalid marketProbability" };
  const paramsHash = String(raw.paramsHash || "").trim();
  if (!paramsHash) return { ok: false, reason: "paramsHash is required" };
  const quote = raw.quote && typeof raw.quote === "object" ? raw.quote : null;
  const params = raw.params && typeof raw.params === "object" ? raw.params : {};
  const sharp = raw.sharp && typeof raw.sharp === "object" ? raw.sharp : null;
  const sharpHomeMl = oddsOrNull(raw.sharpHomeMl ?? sharp?.homeMl ?? sharp?.closing?.homeMl);
  const sharpAwayMl = oddsOrNull(raw.sharpAwayMl ?? sharp?.awayMl ?? sharp?.closing?.awayMl);
  const sharpCapturedAtRaw = Number(raw.sharpCapturedAt ?? sharp?.capturedAt ?? sharp?.closing?.capturedAt);
  const sharpCapturedAt = Number.isFinite(sharpCapturedAtRaw) && sharpCapturedAtRaw > 0 ? sharpCapturedAtRaw : null;
  if (sharpCapturedAt !== null && sharpCapturedAt > kickoffAt) {
    return { ok: false, reason: "sharp-quote-after-kickoff-rejected" };
  }
  const normalized = {
    eventKey,
    league: String(raw.league || "").toUpperCase().slice(0, 32),
    sport: String(raw.sport || "").toLowerCase().slice(0, 32),
    matchup: String(raw.matchup || "").slice(0, 160),
    side,
    market,
    predictionAt: Math.trunc(predictionAt),
    kickoffAt: Math.trunc(kickoffAt),
    receivedAt: Math.trunc(nowMs),
    paramsHash: paramsHash.slice(0, 128),
    modelProbability,
    marketProbability,
    sharpEventKey: String(raw.sharpEventKey || "").slice(0, 160),
    sharpHomeMl,
    sharpAwayMl,
    sharpCapturedAt: sharpCapturedAt === null ? null : Math.trunc(sharpCapturedAt),
    quoteJson: quote ? JSON.stringify(quote) : "",
    paramsJson: JSON.stringify(params),
    recordJson: JSON.stringify({ ...raw, eventId: eventKey, eventKey, paramsHash, market, side, predictionAt, kickoffAt, receivedAt: Math.trunc(nowMs), serverLogged: true })
  };
  return { ok: true, pick: normalized };
}

export async function recordForwardPicks(store, rawPicks, nowMs) {
  const list = Array.isArray(rawPicks) ? rawPicks : (rawPicks && typeof rawPicks === "object" ? [rawPicks] : []);
  if (!list.length) return { status: 400, body: { error: "picks array is required" } };
  if (list.length > MAX_PICKS) return { status: 400, body: { error: `at most ${MAX_PICKS} picks per request` } };
  if (!store || typeof store.saveForwardPick !== "function") return { status: 503, body: { error: "Forward pick store is unavailable" } };
  let recorded = 0;
  const skipped = [];
  for (const raw of list) {
    const normalized = normalizeForwardPick(raw, nowMs);
    if (!normalized.ok) {
      skipped.push({ eventId: raw && (raw.eventId ?? raw.eventKey), reason: normalized.reason });
      continue;
    }
    try {
      const saved = await store.saveForwardPick(normalized.pick);
      if (saved) recorded++;
      else skipped.push({ eventId: normalized.pick.eventKey, reason: "duplicate-game-decision" });
    } catch (err) {
      skipped.push({ eventId: normalized.pick.eventKey, reason: String(err?.message || err) });
    }
  }
  return {
    status: 200,
    body: {
      ok: true,
      schema: "sports-forward-picks-v1",
      recorded,
      skipped: skipped.length,
      results: skipped.slice(0, 12),
      generatedAt: new Date(nowMs).toISOString()
    }
  };
}

export async function getForwardPicks(store, filter = {}) {
  if (!store || typeof store.getForwardPicks !== "function") return { status: 503, body: { error: "Forward pick store is unavailable" } };
  const picks = await store.getForwardPicks(filter);
  return {
    status: 200,
    body: {
      schema: "sports-forward-picks-v1",
      generatedAt: new Date(Number(filter.nowMs) || Date.now()).toISOString(),
      count: picks.length,
      picks
    }
  };
}
