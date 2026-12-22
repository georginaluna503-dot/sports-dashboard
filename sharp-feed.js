// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sharp-feed.js — Cloudflare sharp benchmark client (UMD)
 *
 * Fetches /v1/sharp-feed from sportsdata-worker (Pinnacle via the
 * sportsdata-mcp Arcadia flow), matches events to dashboard games, attaches
 * game.sharpBenchmark for CLV, and adds a real Pinnacle book row only when
 * the quote is fresh. Browser polling/local CLV archive stays the fallback.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.SharpFeed = factory();
  }
})(/** @type {any} */ (typeof globalThis !== "undefined" ? globalThis : this), function() {
  "use strict";

  const DEFAULT_SHARP_QUOTE_MAX_AGE_MS = 2 * 60 * 1000;
  const START_TOLERANCE_MS = 48 * 3600 * 1000;
  const TEAM_ALIASES = {
    la: "losangeles", ny: "newyork", gs: "goldenstate", okc: "oklahomacity",
    sa: "sanantonio", no: "neworleans", phx: "phoenix", phi: "philadelphia",
    utah: "utah", mem: "memphis", mil: "milwaukee", cle: "cleveland",
    bos: "boston", chi: "chicago", dal: "dallas", den: "denver", det: "detroit",
    hou: "houston", ind: "indiana", mia: "miami", min: "minnesota", bkn: "brooklyn",
    atl: "atlanta", cha: "charlotte", orl: "orlando", tor: "toronto", wsh: "washington"
  };

  function finiteNum(v) {
    if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function oddsNum(v) {
    const n = finiteNum(v);
    return n !== null && Math.abs(n) >= 100 && Math.abs(n) <= 1_000_000 ? n : null;
  }
  function normText(v) {
    return String(v || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  }
  function canonicalTeamKey(name) {
    const tokens = normText(name).split(/\s+/).filter(Boolean);
    const expanded = [];
    for (const tok of tokens) {
      if (TEAM_ALIASES[tok]) expanded.push(TEAM_ALIASES[tok]);
      else expanded.push(tok);
    }
    return expanded.join("");
  }
  function teamTokens(name) {
    return normText(name).split(/\s+/).filter(Boolean).flatMap(tok => TEAM_ALIASES[tok] ? [TEAM_ALIASES[tok]] : [tok]);
  }
  function teamNamesMatch(a, b) {
    const ca = canonicalTeamKey(a), cb = canonicalTeamKey(b);
    if (!ca || !cb) return false;
    if (ca === cb) return true;
    if (ca.length >= 4 && cb.length >= 4 && (ca.includes(cb) || cb.includes(ca))) return true;
    const ta = teamTokens(a), tb = teamTokens(b);
    if (!ta.length || !tb.length) return false;
    const lastA = ta[ta.length - 1], lastB = tb[tb.length - 1];
    if (lastA.length >= 3 && lastA === lastB) {
      if (ta[0] === tb[0]) return true;
      if (ta.length === 2 && tb.length === 2 && ta[0][0] === tb[0][0]) return true;
    }
    return false;
  }
  function normalizeSport(name) {
    const s = String(name || "").toLowerCase();
    if (/basketball/.test(s)) return "basketball";
    if (/baseball/.test(s)) return "baseball";
    if (/hockey/.test(s)) return "hockey";
    if (/soccer/.test(s)) return "soccer";
    if (/football/.test(s)) return "football";
    if (/tennis/.test(s)) return "tennis";
    if (/mma|mixed martial|ufc/.test(s)) return "mma";
    if (/boxing/.test(s)) return "boxing";
    if (/golf/.test(s)) return "golf";
    if (/racing|formula|nascar|motor/.test(s)) return "racing";
    if (/esport|e-sport/.test(s)) return "esports";
    return s;
  }

  function lineOf(raw) {
    if (!raw || typeof raw !== "object") return null;
    const homeMl = oddsNum(raw.homeMl ?? raw.homeOdds);
    const awayMl = oddsNum(raw.awayMl ?? raw.awayOdds);
    const drawMl = oddsNum(raw.drawMl ?? raw.drawOdds);
    const spread = finiteNum(raw.spread ?? raw.homeSpread);
    const total = finiteNum(raw.total ?? raw.overUnder);
    if (homeMl === null && awayMl === null && drawMl === null && spread === null && total === null) return null;
    return {
      homeMl, awayMl, drawMl, spread,
      spreadOdds: oddsNum(raw.spreadOdds ?? raw.homeSpreadOdds),
      awaySpreadOdds: oddsNum(raw.awaySpreadOdds),
      total,
      overOdds: oddsNum(raw.overOdds),
      underOdds: oddsNum(raw.underOdds),
      capturedAt: finiteNum(raw.capturedAt)
    };
  }

  function normalizeSharpProps(rawProps) {
    const list = Array.isArray(rawProps) ? rawProps : [];
    const out = [];
    const seen = new Set();
    for (const raw of list) {
      if (!raw || typeof raw !== "object") continue;
      const player = String(raw.player || "").trim();
      const market = String(raw.market || "").trim();
      const line = finiteNum(raw.line);
      const overOdds = oddsNum(raw.overOdds);
      const underOdds = oddsNum(raw.underOdds);
      if (!player || !market || line === null || overOdds === null || underOdds === null) continue;
      const key = `${player.toLowerCase()}|${market.toLowerCase()}|${line}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ player, market, line, overOdds, underOdds, capturedAt: finiteNum(raw.capturedAt) });
    }
    return out;
  }

  function normalizeSharpEvent(raw) {
    if (!raw || typeof raw !== "object") return null;
    const home = String(raw.home || raw.homeTeam || raw.homeName || "").trim();
    const away = String(raw.away || raw.awayTeam || raw.awayName || "").trim();
    const sport = normalizeSport(raw.sport || raw.sportName || "");
    if (!home || !away || !sport) return null;
    const latest = lineOf(raw.latest && typeof raw.latest === "object" ? raw.latest : raw);
    if (!latest) return null;
    const opening = lineOf(raw.opening);
    const closing = lineOf(raw.closing);
    const startRaw = finiteNum(raw.startMs ?? raw.startTimestamp);
    const startMs = startRaw !== null ? (startRaw < 1e12 ? startRaw * 1000 : startRaw) : (Number.isFinite(Date.parse(String(raw.startTime || raw.start || ""))) ? Date.parse(String(raw.startTime || raw.start || "")) : null);
    const capturedAt = finiteNum(raw.capturedAt) ?? latest.capturedAt ?? opening?.capturedAt ?? closing?.capturedAt ?? null;
    return {
      eventKey: String(raw.eventKey || raw.id || `${raw.provider || "Pinnacle"}:${sport}:${away}@${home}`),
      provider: String(raw.provider || "Pinnacle"),
      source: String(raw.source || "sportsdata-worker"),
      sport, league: String(raw.league || ""),
      away, home, startMs, capturedAt,
      latest, opening, closing,
      props: normalizeSharpProps(raw.props),
      homeClvPct: finiteNum(raw.homeClvPct),
      awayClvPct: finiteNum(raw.awayClvPct),
      spreadMove: finiteNum(raw.spreadMove),
      totalMove: finiteNum(raw.totalMove)
    };
  }

  function gameStartMs(game) {
    const n = finiteNum(game && game.startTimestamp);
    if (n !== null && n > 0) return n < 1e12 ? n * 1000 : n;
    for (const key of ["date", "dateIso", "startTime", "commence_time", "start_time"]) {
      const ms = Date.parse(String(game?.[key] || ""));
      if (Number.isFinite(ms)) return ms;
    }
    return null;
  }

  function matchSharpEventToGame(event, game) {
    if (!event || !game) return false;
    if (normalizeSport(game.sport || game.sportCat || "") !== event.sport) return false;
    const homeCandidates = [game.homeFull, game.home, game.homeTeam, game.homeName].filter(Boolean);
    const awayCandidates = [game.awayFull, game.away, game.awayTeam, game.awayName].filter(Boolean);
    if (!homeCandidates.length || !awayCandidates.length) return false;
    if (!homeCandidates.some(n => teamNamesMatch(event.home, n))) return false;
    if (!awayCandidates.some(n => teamNamesMatch(event.away, n))) return false;
    const gs = gameStartMs(game);
    if (event.startMs !== null && gs !== null && Math.abs(event.startMs - gs) > START_TOLERANCE_MS) return false;
    return true;
  }

  function applySharpBenchmarkToGames(games, feed, options = {}) {
    const list = Array.isArray(games) ? games : [];
    const rawEvents = Array.isArray(feed) ? feed : (feed && Array.isArray(feed.events) ? feed.events : []);
    const events = rawEvents.map(normalizeSharpEvent).filter(Boolean);
    const nowMs = finiteNum(options.nowMs) ?? Date.now();
    const maxQuoteAgeMs = finiteNum(options.maxQuoteAgeMs) ?? DEFAULT_SHARP_QUOTE_MAX_AGE_MS;
    const isConcluded = typeof options.isGameConcluded === "function"
      ? options.isGameConcluded
      : (g) => Boolean(g && (g.completed || /post|final|completed/i.test(String(g.statusState || g.status || ""))));
    let matched = 0, applied = 0;

    for (const game of list) {
      if (!game) continue;
      const candidates = events.filter(ev => matchSharpEventToGame(ev, game));
      if (!candidates.length) continue;
      const gs = gameStartMs(game);
      candidates.sort((a, b) => {
        const da = a.startMs !== null && gs !== null ? Math.abs(a.startMs - gs) : 0;
        const db = b.startMs !== null && gs !== null ? Math.abs(b.startMs - gs) : 0;
        return da - db;
      });
      const ev = candidates[0];
      matched++;
      const status = String(game.statusState || game.status || "").toLowerCase();
      const live = status === "in" || /\b(live|in progress|halftime|1st half|2nd half|ot)\b/.test(status);
      const concluded = Boolean(isConcluded(game));
      const start = gs;
      const quoteTs = ev.latest.capturedAt ?? ev.capturedAt;
      const fresh = !concluded && !live && (start === null || start > nowMs) &&
        quoteTs !== null && quoteTs <= nowMs && (nowMs - quoteTs) <= maxQuoteAgeMs;

      const benchmark = {
        provider: ev.provider,
        source: ev.source,
        eventKey: ev.eventKey,
        capturedAt: quoteTs,
        startMs: ev.startMs,
        homeMl: ev.latest.homeMl,
        awayMl: ev.latest.awayMl,
        drawMl: ev.latest.drawMl,
        spread: ev.latest.spread,
        spreadOdds: ev.latest.spreadOdds,
        total: ev.latest.total,
        overOdds: ev.latest.overOdds,
        underOdds: ev.latest.underOdds,
        opening: ev.opening,
        closing: ev.closing,
        latest: ev.latest,
        homeClvPct: ev.homeClvPct,
        awayClvPct: ev.awayClvPct,
        spreadMove: ev.spreadMove,
        totalMove: ev.totalMove,
        fresh,
        receivedAt: nowMs
      };
      game.sharpBenchmark = benchmark;
      game.sharpUpdatedAt = nowMs;

      const prior = Array.isArray(game.allOdds) ? game.allOdds : [];
      if (!fresh) {
        // A matched stale feed event must not keep an older worker Pinnacle
        // row executable. Remove only rows this sharp client added.
        const withoutWorkerSharp = prior.filter(b => !(b && b.sharpSource === "sportsdata-worker"));
        if (withoutWorkerSharp.length !== prior.length) {
          game.allOdds = withoutWorkerSharp;
          if (typeof options.aggregateMultiBookProviders === "function") {
            try {
              const cons = withoutWorkerSharp.length ? options.aggregateMultiBookProviders(withoutWorkerSharp) : null;
              if (cons) game.oddsConsensus = { ...cons, isSynthetic: true };
              else if (game.oddsConsensus && game.oddsConsensus.sharpIncluded) {
                const { sharpIncluded, ...rest } = game.oddsConsensus;
                game.oddsConsensus = rest;
              }
            } catch (_) {}
          }
        }
        continue;
      }
      const isPinnacleName = (b) => /^pinnacle$/i.test(String(b?.providerName || b?.book || b?.name || ""));
      const existingPinnacle = prior.find(b => b && isPinnacleName(b));
      const base = prior.filter(b => b && !(b.sharp === true || b.sharpSource === "sportsdata-worker" || isPinnacleName(b)));
      const sharpRow = {
        providerId: "pinnacle",
        providerName: ev.provider || "Pinnacle",
        book: ev.provider || "Pinnacle",
        source: ev.source || "sportsdata-worker",
        sharp: true,
        sharpSource: "sportsdata-worker",
        sourceQuoteAt: quoteTs,
        receivedAt: nowMs,
        homeMl: ev.latest.homeMl ?? existingPinnacle?.homeMl ?? null,
        awayMl: ev.latest.awayMl ?? existingPinnacle?.awayMl ?? null,
        drawMl: ev.latest.drawMl ?? existingPinnacle?.drawMl ?? null,
        spread: ev.latest.spread ?? existingPinnacle?.spread ?? null,
        homeSpreadOdds: ev.latest.spreadOdds ?? existingPinnacle?.homeSpreadOdds ?? null,
        awaySpreadOdds: ev.latest.awaySpreadOdds ?? existingPinnacle?.awaySpreadOdds ?? null,
        overUnder: ev.latest.total ?? existingPinnacle?.overUnder ?? null,
        overOdds: ev.latest.overOdds ?? existingPinnacle?.overOdds ?? null,
        underOdds: ev.latest.underOdds ?? existingPinnacle?.underOdds ?? null
      };
      game.allOdds = [sharpRow, ...base];
      if (typeof options.aggregateMultiBookProviders === "function") {
        try {
          const cons = options.aggregateMultiBookProviders(game.allOdds);
          if (cons) game.oddsConsensus = { ...cons, isSynthetic: true, sharpIncluded: true };
        } catch (_) {}
      }
      applied++;
    }
    return {
      matched, applied, events: events.length,
      feedGeneratedAt: feed && typeof feed === "object" && !Array.isArray(feed) ? feed.generatedAt || null : null,
      provider: events[0]?.provider || "Pinnacle"
    };
  }

  function chosenSideOfGame(game) {
    if (!game || typeof game !== "object") return null;
    const rec = String(game.mlRecSide || game.recommendedSide || game.pickSide || "").trim().toUpperCase();
    if (rec === "HOME" || rec === "AWAY" || rec === "DRAW") return rec.toLowerCase();
    const candidates = [];
    const add = (side, value) => { const n = finiteNum(value); if (n !== null) candidates.push([side, n]); };
    add("home", game.mlHomeProb ?? game.modelHomeProb);
    add("away", game.mlAwayProb ?? game.modelAwayProb);
    add("draw", game.mlDrawProb ?? game.modelDrawProb);
    if (!candidates.length) return null;
    candidates.sort((a, b) => b[1] - a[1]);
    return candidates[0][0];
  }

  // Build evaluator rows from /v1/sharp-feed events plus the chosen side of
  // each matched game. `picks` is the evaluated matchup list (or a Map of
  // game id to side) from the live app, so raw scoreboard games need no pick
  // fields. Only events with both opening and closing lines count.
  function buildSharpClvRows(feed, games, picks) {
    const rawEvents = Array.isArray(feed) ? feed : (feed && Array.isArray(feed.events) ? feed.events : []);
    const list = Array.isArray(games) ? games : [];
    const sideById = new Map();
    const keepSide = (id, rawSide) => {
      const s = String(rawSide || "").trim().toLowerCase();
      if (id !== undefined && id !== null && (s === "home" || s === "away" || s === "draw")) sideById.set(String(id), s);
    };
    if (Array.isArray(picks)) {
      for (const m of picks) if (m && typeof m === "object") keepSide(m.id, chosenSideOfGame(m));
    } else if (picks && typeof picks.get === "function") {
      for (const [id, side] of picks) keepSide(id, side);
    }
    const rows = [];
    for (const raw of rawEvents) {
      const ev = normalizeSharpEvent(raw);
      if (!ev || !ev.opening || !ev.closing) continue;
      const game = list.find(g => g && matchSharpEventToGame(ev, g));
      if (!game) continue;
      const side = sideById.get(String(game.id)) || chosenSideOfGame(game);
      if (!side) continue;
      const line = (l) => ({ homeMl: l.homeMl, awayMl: l.awayMl, drawMl: l.drawMl });
      rows.push({
        eventKey: ev.eventKey,
        startMs: ev.startMs,
        side,
        opening: line(ev.opening),
        closing: line(ev.closing)
      });
    }
    return rows;
  }

  function buildSharpFeedUrl(base) {
    const raw = String(base || "").trim();
    if (!raw) return "";
    const cleaned = raw.replace(/\/+$/, "");
    if (!/^https?:\/\//i.test(cleaned) && !cleaned.startsWith("/") && !cleaned.startsWith("./")) {
      throw new Error("Sharp feed URL must start with http(s)://");
    }
    if (/\/v1\/sharp-feed$/i.test(cleaned)) return cleaned;
    if (/\/v1$/i.test(cleaned)) return `${cleaned}/sharp-feed`;
    return `${cleaned}/v1/sharp-feed`;
  }

  async function fetchSharpFeed(options = {}) {
    const url = buildSharpFeedUrl(options.url || options.baseUrl);
    if (!url) throw new Error("Sharp feed URL is empty");
    if (/^https?:\/\//i.test(url)) {
      const parsed = new URL(url);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Sharp feed URL must use http or https");
    }
    const fetchImpl = options.fetchImpl || (typeof fetch === "function" ? fetch : null);
    if (typeof fetchImpl !== "function") throw new Error("fetch is unavailable");
    let requestUrl = url;
    const limitRaw = finiteNum(options.limit);
    if (limitRaw !== null) {
      const limit = Math.max(1, Math.min(500, Math.round(limitRaw)));
      requestUrl += `${requestUrl.includes("?") ? "&" : "?"}limit=${limit}`;
    }
    const timeoutMs = Math.max(1000, Math.min(15000, finiteNum(options.timeoutMs) ?? 6000));
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      const init = { method: "GET", headers: { accept: "application/json" }, cache: "no-store" };
      if (ctrl) init.signal = ctrl.signal;
      const res = await fetchImpl(requestUrl, init);
      if (!res || !res.ok) throw new Error(`Sharp feed HTTP ${res ? res.status : "error"}`);
      let json;
      try { json = await res.json(); } catch (_) { throw new Error("Sharp feed returned non-JSON"); }
      if (Array.isArray(json)) return { events: json, fetchedAt: Date.now() };
      if (!json || !Array.isArray(json.events)) throw new Error("Sharp feed returned an invalid payload");
      return { ...json, fetchedAt: Date.now() };
    } catch (err) {
      if (err && err.name === "AbortError") throw new Error(`Sharp feed timeout after ${timeoutMs}ms`);
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function sharpLeagueLabel(ev) {
    const lg = String(ev?.league || "").trim();
    const sport = normalizeSport(ev?.sport || "");
    if (/premier league/i.test(lg)) return "EPL";
    if (/la liga/i.test(lg)) return "LA LIGA";
    if (/^ncaa$/i.test(lg)) return sport === "football" ? "NCAAF" : (sport === "basketball" ? "NCAAB" : lg.toUpperCase());
    return lg ? lg.toUpperCase() : (sport ? sport.toUpperCase() : "—");
  }

  function normalizedEvents(feed) {
    const rawEvents = Array.isArray(feed) ? feed : (feed && Array.isArray(feed.events) ? feed.events : []);
    return rawEvents.map(raw => (raw && raw.eventKey && raw.latest ? raw : normalizeSharpEvent(raw))).filter(Boolean);
  }

  function findSharpEventForGame(feed, game) {
    if (!game) return null;
    for (const ev of normalizedEvents(feed)) {
      if (matchSharpEventToGame(ev, game)) return ev;
    }
    return null;
  }

  // Turn Pinnacle player props returned inside sharp feed events into Player
  // Props rows. Rows share the matched game id and matchup with ESPN props so
  // the props engine groups them for line shopping and book counts.
  function buildPinnaclePropRows(feed, games, options = {}) {
    const list = Array.isArray(games) ? games : [];
    const events = normalizedEvents(feed);
    const feedState = feed && !Array.isArray(feed) && typeof feed === "object" ? feed : null;
    const sourceLabel = (feedState?.fallback || /fly/i.test(String(feedState?.source || "")))
      ? "Pinnacle sharp feed (Fly mirror)" : "Pinnacle sharp feed";
    const maxRows = Math.max(1, Math.min(5000, Number(options.limit) || 2500));
    const rows = [];
    const seen = new Set();
    for (const ev of events) {
      if (!Array.isArray(ev.props) || !ev.props.length) continue;
      const game = list.find(g => g && matchSharpEventToGame(ev, g)) || null;
      const league = game?.league ? String(game.league) : sharpLeagueLabel(ev);
      const matchup = game ? `${game.away || ev.away} @ ${game.home || ev.home}` : `${ev.away} @ ${ev.home}`;
      const startMs = ev.startMs ?? (game && gameStartMs(game)) ?? null;
      for (const prop of ev.props) {
        const key = `${game?.id || ev.eventKey}|${prop.player.toLowerCase()}|${prop.market.toLowerCase()}|${prop.line}|pinnacle`;
        if (seen.has(key)) continue;
        seen.add(key);
        const idPart = `${ev.eventKey}:${prop.player}:${prop.market}:${prop.line}`.toLowerCase().replace(/[^a-z0-9:_-]+/g, "_");
        rows.push({
          id: `pinnacle:${idPart}`, player: prop.player, team: "", sport: ev.sport, league,
          market: prop.market, line: prop.line, lineDisplay: String(prop.line),
          overOdds: prop.overOdds, underOdds: prop.underOdds,
          sportsbook: "Pinnacle Odds", source: "Pinnacle", book: "Pinnacle Odds",
          dataSourceLabel: sourceLabel, quoteTs: prop.capturedAt || ev.capturedAt || ev.latest?.capturedAt || null,
          propBookCount: 1, hasBookOdds: true, sharpFeed: true, importedBb: false, importedPp: false,
          gameId: game?.id || "", matchup,
          startTimestamp: startMs || null,
          dateIso: startMs ? new Date(startMs).toISOString() : "",
          gameDateTime: game?.date || (startMs ? new Date(startMs).toISOString().slice(0, 16).replace("T", " ") : "")
        });
        if (rows.length >= maxRows) return rows;
      }
    }
    return rows;
  }

  return Object.freeze({
    DEFAULT_SHARP_QUOTE_MAX_AGE_MS, buildSharpFeedUrl, fetchSharpFeed, applySharpBenchmarkToGames,
    buildSharpClvRows, chosenSideOfGame,
    normalizeSharpEvent, matchSharpEventToGame, teamNamesMatch, canonicalTeamKey, normalizeSport,
    findSharpEventForGame, buildPinnaclePropRows, sharpLeagueLabel
  });
});
