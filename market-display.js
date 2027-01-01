/* ═══════════════════════════════════════════════════════════════════════
 * market-display.js — Multi-Book Market Display Helpers (UMD)
 *
 * Pure helpers for line shopping and no-vig fair odds. They read valid
 * book rows from game.allOdds and prop rows, never invent missing quotes,
 * and do not claim a synthetic consensus is a sharp or live Pinnacle feed.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.MarketDisplay = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const EPS = 1e-9;

  function finiteNum(value) {
    if (value === null || value === undefined || value === "" || typeof value === "boolean") return null;
    if (typeof value === "object") return null;
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }

  function validAmericanOdds(value) {
    const n = finiteNum(value);
    return n !== null && Math.abs(n) >= 100 ? n : null;
  }

  function validLine(value) {
    return finiteNum(value);
  }

  function cleanText(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  const BOOK_ALIASES = {
    draftkings: "DraftKings", draftkingssportsbook: "DraftKings",
    bet365: "Bet 365", bet365sportsbook: "Bet 365",
    espnbet: "ESPN BET", williamhill: "William Hill",
    caesars: "Caesars", caesarssportsbooknj: "Caesars",
    mgm: "MGM", betmgm: "BetMGM", pinnacle: "Pinnacle", pinnacleodds: "Pinnacle", pinnacleoddsfeed: "Pinnacle",
    fanatics: "Fanatics", betway: "Betway", pointsbet: "PointsBet",
    draftkingsdataverse: "DraftKings", draftkingsdataversesportsbook: "DraftKings", dk: "DraftKings"
  };
  /** Canonical sportsbook name shared across Market, Odds & Futures, Moneylines & Spreads and Props. */
  function canonicalBookName(value) {
    const raw = cleanText(value);
    if (!raw) return "";
    const base = raw.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s*-\s*live odds\s*$/i, " ").replace(/\s+/g, " ").trim();
    const compact = base.toLowerCase().replace(/[^a-z0-9]/g, "");
    return BOOK_ALIASES[compact] || base || raw;
  }

  function firstValidOdds(...values) {
    for (const value of values) {
      const odds = validAmericanOdds(value);
      if (odds !== null) return odds;
    }
    return null;
  }

  function firstValidLine(...values) {
    for (const value of values) {
      const line = validLine(value);
      if (line !== null) return line;
    }
    return null;
  }

  function americanToImplied(odds) {
    const n = validAmericanOdds(odds);
    if (n === null) return null;
    return n > 0 ? 100 / (n + 100) : (-n) / ((-n) + 100);
  }

  function fairOddsFromProb(prob) {
    const p = finiteNum(prob);
    if (p === null || p <= 0 || p >= 1) return null;
    if (Math.abs(p - 0.5) < EPS) return 100;
    let raw = p > 0.5 ? (-100 * p) / (1 - p) : (100 * (1 - p)) / p;
    let rounded = Math.round(raw);
    if (rounded > -100 && rounded < 0) rounded = -100;
    if (rounded >= 0 && rounded < 100) rounded = 100;
    return rounded;
  }

  /**
   * Power-probability de-vig: find k > 0 such that sum(p_i^k) = 1.
   * This matches the engine's two-way power de-vig and reduces to
   * proportional normalization when there is no overround.
   */
  function powerDevig(rawProbs) {
    const probs = Array.isArray(rawProbs) ? rawProbs.map(finiteNum) : [];
    if (!probs.length || probs.some(p => p === null || p <= 0 || p >= 1)) return null;
    const sum = probs.reduce((a, b) => a + b, 0);
    if (!(sum > 0)) return null;
    if (Math.abs(sum - 1) < EPS || sum < 1) return probs.map(p => p / sum);
    let lo = 1;
    let hi = 2;
    const sumPow = (k) => probs.reduce((acc, p) => acc + Math.pow(p, k), 0);
    while (sumPow(hi) > 1 && hi < 64) hi *= 2;
    if (!(sumPow(hi) <= 1)) return probs.map(p => p / sum);
    for (let i = 0; i < 80; i++) {
      const mid = (lo + hi) / 2;
      if (sumPow(mid) > 1) lo = mid;
      else hi = mid;
    }
    const k = (lo + hi) / 2;
    const powered = probs.map(p => Math.pow(p, k));
    const poweredSum = powered.reduce((a, b) => a + b, 0);
    return powered.map(p => p / poweredSum);
  }

  function devigTwoWay(firstOdds, secondOdds) {
    const p1 = americanToImplied(firstOdds);
    const p2 = americanToImplied(secondOdds);
    const probs = powerDevig([p1, p2]);
    if (!probs) return null;
    return {
      first: probs[0],
      second: probs[1],
      overround: p1 + p2,
      method: "power"
    };
  }

  function devigMultiWay(oddsList) {
    const list = Array.isArray(oddsList) ? oddsList : [];
    const implied = list.map(americanToImplied);
    const probs = powerDevig(implied);
    if (!probs) return null;
    return {
      probs,
      overround: implied.reduce((a, b) => a + b, 0),
      method: "power"
    };
  }

  function inferSourceLabel(bookName, explicit, row) {
    const given = cleanText(explicit);
    if (given) return given;
    const name = cleanText(bookName);
    const raw = cleanText(row && (row.source || row.sportsbook || row.dataSourceLabel || row.sourceLabel));
    if (/^BetBetter$/i.test(name) || /^BetBetter$/i.test(raw)) {
      return row && row.importedBb ? "BetBetter (imported JSON)" : "BetBetter (public feed)";
    }
    if (/^PrizePicks$/i.test(name) || /^PrizePicks$/i.test(raw)) {
      return row && row.importedPp ? "PrizePicks (imported JSON)" : "PrizePicks (public/import feed)";
    }
    return name ? `${name} (public feed)` : "Unknown source";
  }

  function normalizeBookRow(row) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const provider = row.provider && typeof row.provider === "object" ? row.provider : null;
    const rawName =
      cleanText(row.providerName) ||
      cleanText(row.book) ||
      cleanText(row.bookName) ||
      cleanText(row.name) ||
      (provider ? (cleanText(provider.name) || (provider.id !== undefined && provider.id !== null ? `book_${provider.id}` : "")) : "") ||
      "";
    if (!rawName) return null;
    const name = canonicalBookName(rawName);
    const homeMl = firstValidOdds(
      row.homeMl, row.homeMoneyline, row.moneylineHome, row.homeOdds,
      row.homeTeamOdds && row.homeTeamOdds.moneyLine,
      row.moneyline && row.moneyline.home && row.moneyline.home.close && row.moneyline.home.close.odds,
      row.moneyline && row.moneyline.home && row.moneyline.home.open && row.moneyline.home.open.odds
    );
    const awayMl = firstValidOdds(
      row.awayMl, row.awayMoneyline, row.moneylineAway, row.awayOdds,
      row.awayTeamOdds && row.awayTeamOdds.moneyLine,
      row.moneyline && row.moneyline.away && row.moneyline.away.close && row.moneyline.away.close.odds,
      row.moneyline && row.moneyline.away && row.moneyline.away.open && row.moneyline.away.open.odds
    );
    const drawMl = firstValidOdds(
      row.drawMl, row.drawOdds,
      row.drawMoneyline, row.moneylineDraw,
      row.drawOdds && row.drawOdds.moneyLine,
      row.moneyline && row.moneyline.draw && row.moneyline.draw.close && row.moneyline.draw.close.odds,
      row.moneyline && row.moneyline.draw && row.moneyline.draw.open && row.moneyline.draw.open.odds
    );
    const spread = firstValidLine(
      row.spread, row.homeSpread, row.homeTeamOdds && row.homeTeamOdds.spread,
      row.homeTeamOdds && row.homeTeamOdds.pointSpread && row.homeTeamOdds.pointSpread.line,
      row.pointSpread && row.pointSpread.home && row.pointSpread.home.close && row.pointSpread.home.close.line,
      row.pointSpread && row.pointSpread.home && row.pointSpread.home.open && row.pointSpread.home.open.line
    );
    const homeSpreadOdds = firstValidOdds(
      row.homeSpreadOdds, row.homeSpreadPrice, row.homeTeamOdds && row.homeTeamOdds.spreadOdds,
      row.pointSpread && row.pointSpread.home && row.pointSpread.home.close && row.pointSpread.home.close.odds
    );
    const awaySpreadOdds = firstValidOdds(
      row.awaySpreadOdds, row.awaySpreadPrice, row.awayTeamOdds && row.awayTeamOdds.spreadOdds,
      row.pointSpread && row.pointSpread.away && row.pointSpread.away.close && row.pointSpread.away.close.odds
    );
    const totalObj = row.total && typeof row.total === "object" ? row.total : null;
    const overUnder = firstValidLine(
      row.overUnder, row.total && typeof row.total !== "object" ? row.total : null,
      totalObj && totalObj.over && totalObj.over.close && totalObj.over.close.line,
      totalObj && totalObj.over && totalObj.over.open && totalObj.over.open.line,
      totalObj && totalObj.over && totalObj.over.line,
      totalObj && totalObj.line
    );
    const overOdds = firstValidOdds(
      row.totalOverOdds, row.overOdds, totalObj && totalObj.over && totalObj.over.close && totalObj.over.close.odds,
      totalObj && totalObj.over && totalObj.over.odds
    );
    const underOdds = firstValidOdds(
      row.totalUnderOdds, row.underOdds, totalObj && totalObj.under && totalObj.under.close && totalObj.under.close.odds,
      totalObj && totalObj.under && totalObj.under.odds
    );
    if (homeMl === null && awayMl === null && drawMl === null && spread === null && overUnder === null) return null;
    const explicitSource = cleanText(row.dataSourceLabel) || cleanText(row.sourceLabel) || cleanText(row.source) || "";
    return {
      name,
      rawName,
      sourceLabel: inferSourceLabel(rawName, explicitSource, row),
      homeMl,
      awayMl,
      drawMl,
      spread,
      homeSpreadOdds,
      awaySpreadOdds,
      overUnder,
      overOdds,
      underOdds
    };
  }

  function extractBookLines(rows) {
    const list = Array.isArray(rows) ? rows : [];
    const byName = new Map();
    for (const raw of list) {
      const row = normalizeBookRow(raw);
      if (!row) continue;
      // In-play rows (e.g. "DraftKings - Live Odds") must not mix with pregame lines.
      if (/\blive\b/i.test(row.rawName || row.name)) continue;
      const key = row.name.toLowerCase();
      const existing = byName.get(key);
      if (!existing) {
        byName.set(key, row);
        continue;
      }
      // Merge missing fields from duplicate rows for the same book; keep first non-null values.
      for (const field of ["homeMl", "awayMl", "drawMl", "spread", "homeSpreadOdds", "awaySpreadOdds", "overUnder", "overOdds", "underOdds"]) {
        if (existing[field] === null && row[field] !== null) existing[field] = row[field];
      }
    }
    return [...byName.values()];
  }

  function bestOddsEntry(books, field, metaOdds, metaBook) {
    let best = null;
    for (const book of books) {
      const odds = book[field];
      if (odds === null) continue;
      if (!best || odds > best.odds) best = { odds, book: book.name };
    }
    const metaValue = validAmericanOdds(metaOdds);
    if (metaValue !== null) {
      const metaName = cleanText(metaBook);
      if (!best || metaValue > best.odds) best = { odds: metaValue, book: metaName || (best && best.book) || "Best line" };
      else if (metaValue === best.odds && metaName) best = { odds: metaValue, book: metaName };
    }
    return best;
  }

  function worstOddsEntry(books, field) {
    let worst = null;
    for (const book of books) {
      const odds = book[field];
      if (odds === null) continue;
      if (!worst || odds < worst.odds) worst = { odds, book: book.name };
    }
    return worst;
  }

  function oddsRange(entries) {
    const values = entries.map(e => e.odds).filter(v => v !== null);
    if (!values.length) return null;
    const min = Math.min(...values);
    const max = Math.max(...values);
    return { min, max, range: max - min };
  }

  function lineRange(entries) {
    const values = entries.map(e => e.line).filter(v => v !== null);
    if (!values.length) return null;
    const min = Math.min(...values);
    const max = Math.max(...values);
    return { min, max, range: max - min };
  }

  function computeDispersionBps(books) {
    const probs = [];
    for (const book of books) {
      if (book.homeMl === null || book.awayMl === null) continue;
      const devig = devigTwoWay(book.homeMl, book.awayMl);
      if (devig) probs.push(devig.first);
    }
    if (probs.length < 2) return 0;
    const mean = probs.reduce((a, b) => a + b, 0) / probs.length;
    const variance = probs.reduce((sum, p) => sum + Math.pow(p - mean, 2), 0) / (probs.length - 1);
    return Math.round(Math.sqrt(Math.max(0, variance)) * 10000);
  }

  function summarizeGameBooks(game, evaluatedRow) {
    const rows = game && Array.isArray(game.allOdds) ? game.allOdds : [];
    const books = extractBookLines(rows);
    const meta = (evaluatedRow && evaluatedRow.consensusMeta)
      || (game && game.consensusMeta)
      || (game && game.oddsConsensus)
      || null;
    const sourceBooks = books.map(b => b.name);

    const bestHomeRaw = bestOddsEntry(books, "homeMl", meta && meta.bestExecutableHomeMl, meta && meta.bestHomeBook);
    const bestAwayRaw = bestOddsEntry(books, "awayMl", meta && meta.bestExecutableAwayMl, meta && meta.bestAwayBook);
    const bestDrawRaw = bestOddsEntry(books, "drawMl", meta && meta.bestExecutableDrawMl, meta && meta.bestDrawBook);
    const worstHome = worstOddsEntry(books, "homeMl");
    const worstAway = worstOddsEntry(books, "awayMl");
    const worstDraw = worstOddsEntry(books, "drawMl");

    // Fair no-vig probabilities: prefer verified/engine consensus probs when present,
    // otherwise de-vig the best executable prices. A draw market always needs one
    // three-way de-vig for home, draw and away together — never two-way home/away
    // probabilities with a draw appended afterwards.
    let fairHome = null;
    let fairAway = null;
    let fairDraw = null;
    let fairSource = null;
    const metaMh = meta ? finiteNum(meta.consensusHomeProb) : null;
    const metaMa = meta ? finiteNum(meta.consensusAwayProb) : null;
    const metaMd = meta ? finiteNum(meta.consensusDrawProb) : null;
    const metaHomeOk = metaMh !== null && metaMh > 0 && metaMh < 1;
    const metaAwayOk = metaMa !== null && metaMa > 0 && metaMa < 1;
    const metaDrawOk = metaMd !== null && metaMd > 0 && metaMd < 1;
    const metaThreeWayOk = metaHomeOk && metaAwayOk && metaDrawOk && Math.abs(metaMh + metaMa + metaMd - 1) <= 0.02;
    const gameDrawRaw = finiteNum(game && (game.drawMl ?? game.drawMlVal ?? game.primary?.drawMl ?? game.close?.drawMl ?? game.closeDrawMl ?? game.open?.drawMl ?? game.openDrawMl));
    const drawOdds = (bestDrawRaw && bestDrawRaw.odds !== null && bestDrawRaw.odds !== undefined) ? bestDrawRaw.odds : gameDrawRaw;
    const hasDrawMarket = drawOdds !== null || metaDrawOk;
    if (metaThreeWayOk) {
      fairHome = metaMh;
      fairAway = metaMa;
      fairDraw = metaMd;
      fairSource = "consensus";
    } else if (!hasDrawMarket && metaHomeOk && metaAwayOk) {
      // Two-way consensus is still valid only when no draw leg exists; require it to sum to 1.
      if (Math.abs(metaMh + metaMa - 1) <= 0.02) {
        fairHome = metaMh;
        fairAway = metaMa;
        fairSource = "consensus";
      }
    }
    if (fairHome === null && bestHomeRaw && bestAwayRaw) {
      if (drawOdds !== null) {
        const three = devigMultiWay([bestHomeRaw.odds, bestAwayRaw.odds, drawOdds]);
        if (three) {
          fairHome = three.probs[0];
          fairAway = three.probs[1];
          fairDraw = three.probs[2];
          fairSource = "de-vig";
        }
      } else {
        const two = devigTwoWay(bestHomeRaw.odds, bestAwayRaw.odds);
        if (two) {
          fairHome = two.first;
          fairAway = two.second;
          fairSource = "de-vig";
        }
      }
    }
    const withFair = (entry, fairProb) => {
      if (!entry) return null;
      const prob = fairProb !== null && fairProb > 0 && fairProb < 1 ? fairProb : null;
      return {
        odds: entry.odds,
        book: entry.book,
        fairProb: prob,
        fairOdds: fairOddsFromProb(prob)
      };
    };
    const homeBest = withFair(bestHomeRaw, fairHome);
    const awayBest = withFair(bestAwayRaw, fairAway);
    const drawBest = withFair(bestDrawRaw, fairDraw);
    const bestMoneyline = {
      home: homeBest,
      away: awayBest,
      draw: drawBest,
      homeMl: homeBest,
      awayMl: awayBest,
      drawMl: drawBest
    };

    // Best spread lines: for home bettors the highest home spread is best; for away
    // bettors the lowest home spread (highest away spread) is best. Tie-break on price.
    let bestHomeSpread = null;
    let bestAwaySpread = null;
    for (const book of books) {
      if (book.spread === null) continue;
      const homeCand = { line: book.spread, odds: book.homeSpreadOdds, book: book.name };
      if (!bestHomeSpread || homeCand.line > bestHomeSpread.line ||
        (homeCand.line === bestHomeSpread.line && (homeCand.odds !== null && (bestHomeSpread.odds === null || homeCand.odds > bestHomeSpread.odds)))) {
        bestHomeSpread = homeCand;
      }
      const awayCand = { line: -book.spread, odds: book.awaySpreadOdds, book: book.name };
      if (!bestAwaySpread || awayCand.line > bestAwaySpread.line ||
        (awayCand.line === bestAwaySpread.line && (awayCand.odds !== null && (bestAwaySpread.odds === null || awayCand.odds > bestAwaySpread.odds)))) {
        bestAwaySpread = awayCand;
      }
    }
    let bestTotalOver = null;
    let bestTotalUnder = null;
    let totalFairOver = null;
    let totalFairUnder = null;
    for (const book of books) {
      if (book.overUnder === null) continue;
      const overCand = { line: book.overUnder, odds: book.overOdds, book: book.name };
      if (!bestTotalOver || overCand.line < bestTotalOver.line ||
        (overCand.line === bestTotalOver.line && (overCand.odds !== null && (bestTotalOver.odds === null || overCand.odds > bestTotalOver.odds)))) {
        bestTotalOver = overCand;
      }
      const underCand = { line: book.overUnder, odds: book.underOdds, book: book.name };
      if (!bestTotalUnder || underCand.line > bestTotalUnder.line ||
        (underCand.line === bestTotalUnder.line && (underCand.odds !== null && (bestTotalUnder.odds === null || underCand.odds > bestTotalUnder.odds)))) {
        bestTotalUnder = underCand;
      }
      if (totalFairOver === null && book.overOdds !== null && book.underOdds !== null) {
        const totalDevig = devigTwoWay(book.overOdds, book.underOdds);
        if (totalDevig) {
          totalFairOver = fairOddsFromProb(totalDevig.first);
          totalFairUnder = fairOddsFromProb(totalDevig.second);
        }
      }
    }
    const bestTotal = {
      over: bestTotalOver,
      under: bestTotalUnder,
      fairOverOdds: totalFairOver,
      fairUnderOdds: totalFairUnder
    };

    const homeMlRange = oddsRange(books.filter(b => b.homeMl !== null).map(b => ({ odds: b.homeMl })));
    const awayMlRange = oddsRange(books.filter(b => b.awayMl !== null).map(b => ({ odds: b.awayMl })));
    const drawMlRange = oddsRange(books.filter(b => b.drawMl !== null).map(b => ({ odds: b.drawMl })));
    const spreadRange = lineRange(books.filter(b => b.spread !== null).map(b => ({ line: b.spread })));
    const totalRange = lineRange(books.filter(b => b.overUnder !== null).map(b => ({ line: b.overUnder })));

    const impliedRange = (field) => {
      const probs = books.map(b => americanToImplied(b[field])).filter(p => p !== null);
      if (probs.length < 2) return 0;
      return Math.max(...probs) - Math.min(...probs);
    };
    const homeImpliedRange = impliedRange("homeMl");
    const awayImpliedRange = impliedRange("awayMl");
    const moneylineImpliedRange = Math.max(homeImpliedRange, awayImpliedRange);
    const computedDispersion = computeDispersionBps(books);
    const metaDispersion = finiteNum(meta && meta.dispersionBps);
    const dispersionBps = metaDispersion !== null && metaDispersion > 0
      ? Math.max(0, Math.round(metaDispersion))
      : Math.max(0, Math.round(computedDispersion));

    const validBookCount = books.length;
    const verifiedObserved = Boolean(meta && meta.verifiedObserved === true && meta.synthetic !== true &&
      (meta.source === "observed_multi_book_consensus" || /observed/i.test(String(meta.shortLabel || ""))));
    let consensusLabel;
    if (validBookCount === 0) consensusLabel = null;
    else if (validBookCount === 1) consensusLabel = "Single book";
    else if (verifiedObserved) consensusLabel = "Observed multi-book consensus";
    else consensusLabel = "Multi-book consensus (public quotes)";

    const bestLines = {
      homeMl: bestHomeRaw || null,
      awayMl: bestAwayRaw || null,
      drawMl: bestDrawRaw || null,
      homeSpread: bestHomeSpread,
      awaySpread: bestAwaySpread,
      totalOver: bestTotalOver,
      totalUnder: bestTotalUnder
    };
    const worstLines = {
      homeMl: worstHome,
      awayMl: worstAway,
      drawMl: worstDraw
    };

    return {
      ok: validBookCount > 0,
      validBookCount,
      bookCount: validBookCount,
      sourceBooks,
      books,
      bestLines,
      worstLines,
      bestMoneyline,
      bestSpread: { home: bestHomeSpread, away: bestAwaySpread },
      bestTotal,
      fairSource,
      ranges: {
        homeMl: homeMlRange,
        awayMl: awayMlRange,
        drawMl: drawMlRange,
        spread: spreadRange,
        total: totalRange
      },
      priceSpread: {
        homeMlImpliedRangePct: Number((homeImpliedRange * 100).toFixed(2)),
        awayMlImpliedRangePct: Number((awayImpliedRange * 100).toFixed(2)),
        moneylineImpliedRangePct: Number((moneylineImpliedRange * 100).toFixed(2)),
        moneylineImpliedRangeBps: Math.round(moneylineImpliedRange * 10000),
        spreadLineRange: spreadRange ? spreadRange.range : null,
        totalLineRange: totalRange ? totalRange.range : null
      },
      dispersionBps,
      consensusLabel: validBookCount > 0 ? consensusLabel : (meta && Number(meta.bookCount) > 1 ? "Multi-book consensus (public quotes)" : null),
      synthetic: Boolean(meta && meta.synthetic === true),
      verifiedObserved
    };
  }

  function propKey(value) {
    return cleanText(String(value === null || value === undefined ? "" : value)).toLowerCase().replace(/\s+/g, " ");
  }

  function samePropEvent(prop, row) {
    if (!prop || !row) return false;
    const gidA = cleanText(String(prop.gameId || ""));
    const gidB = cleanText(String(row.gameId || ""));
    if (gidA && gidB) return gidA === gidB;
    const matchA = propKey(prop.matchup || prop.game || "");
    const matchB = propKey(row.matchup || row.game || "");
    if (matchA && matchB) return matchA === matchB;
    return true;
  }

  function normalizePropBookRow(prop, row) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    if (!samePropEvent(prop, row)) return null;
    const rawBook = cleanText(row.sportsbook) || cleanText(row.book) || cleanText(row.bookName) || cleanText(row.source) || "Unknown";
    const book = canonicalBookName(rawBook) || "Unknown";
    const line = firstValidLine(row.line);
    const overOdds = firstValidOdds(row.overOdds, row.overPrice, row.over);
    const underOdds = firstValidOdds(row.underOdds, row.underPrice, row.under);
    const lineDisplay = row.lineDisplay !== null && row.lineDisplay !== undefined && String(row.lineDisplay).trim() !== ""
      ? String(row.lineDisplay).trim()
      : (line !== null ? String(line) : null);
    if (line === null && overOdds === null && underOdds === null) return null;
    return {
      book,
      sourceLabel: cleanText(row.dataSourceLabel) || cleanText(row.sourceLabel) || inferSourceLabel(rawBook, cleanText(row.source), row),
      line,
      lineDisplay,
      overOdds,
      underOdds
    };
  }

  function summarizePropBooks(prop, allProps) {
    const list = Array.isArray(allProps) ? allProps : [];
    const empty = {
      ok: false, bookCount: 0, books: [], sources: [], sourceLabels: [],
      best: null, bestOver: null, bestUnder: null, fairOverOdds: null, fairUnderOdds: null,
      fairOverProb: null, fairUnderProb: null, ranges: { line: null, overOdds: null, underOdds: null },
      priceSpread: { overImpliedRangePct: 0, underImpliedRangePct: 0, lineRange: null },
      consensusLabel: null
    };
    if (!prop || typeof prop !== "object") return empty;
    const player = propKey(prop.player || prop.selection || "");
    const market = propKey(prop.market || "");
    if (!player) return empty;
    const side = String(prop.sideLean || "OVER").toUpperCase() === "UNDER" ? "UNDER" : "OVER";
    // Best OVER / UNDER must match the exact same line (numeric line or
    // milestone display line) and period as the rendered row, never reuse a
    // different line's price (for example 0.5 (-500) on every milestone).
    const propLineKeyOf = (r) => {
      const d = propKey(r && r.lineDisplay);
      // Milestone display lines (for example "3+") are the market line key.
      if (d && !/^-?\d+(?:\.\d+)?$/.test(d)) return `D:${d}`;
      const n = firstValidLine(r && r.line);
      if (n !== null) return `L:${n}`;
      return d ? `D:${d}` : "";
    };
    const propPeriodKeyOf = (r) => cleanText(r && (r.period || r.anchorPeriod)).toUpperCase();
    const wantLineKey = propLineKeyOf(prop);
    const wantPeriod = propPeriodKeyOf(prop);
    const rows = list.filter(row => {
      if (!row || typeof row !== "object") return false;
      if (propKey(row.player || row.selection || "") !== player) return false;
      if (market && propKey(row.market || "") !== market) return false;
      if (!samePropEvent(prop, row)) return false;
      if (wantLineKey && propLineKeyOf(row) !== wantLineKey) return false;
      if (wantPeriod && propPeriodKeyOf(row) && propPeriodKeyOf(row) !== wantPeriod) return false;
      return true;
    });
    const byBook = new Map();
    for (const raw of rows) {
      const row = normalizePropBookRow(prop, raw);
      if (!row) continue;
      const key = propKey(row.book);
      const existing = byBook.get(key);
      if (!existing) { byBook.set(key, row); continue; }
      if (existing.line === null && row.line !== null) existing.line = row.line;
      if (existing.overOdds === null && row.overOdds !== null) existing.overOdds = row.overOdds;
      if (existing.underOdds === null && row.underOdds !== null) existing.underOdds = row.underOdds;
      if (!existing.lineDisplay && row.lineDisplay) existing.lineDisplay = row.lineDisplay;
    }
    const books = [...byBook.values()];
    const sources = [...new Set(books.map(b => b.sourceLabel))];

    const pickOver = () => {
      let best = null;
      for (const book of books) {
        if (book.line === null) continue;
        const cand = { line: book.line, lineDisplay: book.lineDisplay || (book.line !== null ? String(book.line) : null), odds: book.overOdds, book: book.book, sourceLabel: book.sourceLabel, side: "OVER" };
        if (!best || cand.line < best.line ||
          (cand.line === best.line && cand.odds !== null && (best.odds === null || cand.odds > best.odds))) best = cand;
      }
      if (!best) {
        for (const book of books) {
          if (book.overOdds === null) continue;
          const cand = { line: null, lineDisplay: book.lineDisplay || null, odds: book.overOdds, book: book.book, sourceLabel: book.sourceLabel, side: "OVER" };
          if (!best || (cand.odds > best.odds)) best = cand;
        }
      }
      return best;
    };
    const pickUnder = () => {
      let best = null;
      for (const book of books) {
        if (book.line === null) continue;
        const cand = { line: book.line, lineDisplay: book.lineDisplay || (book.line !== null ? String(book.line) : null), odds: book.underOdds, book: book.book, sourceLabel: book.sourceLabel, side: "UNDER" };
        if (!best || cand.line > best.line ||
          (cand.line === best.line && cand.odds !== null && (best.odds === null || cand.odds > best.odds))) best = cand;
      }
      if (!best) {
        for (const book of books) {
          if (book.underOdds === null) continue;
          const cand = { line: null, lineDisplay: book.lineDisplay || null, odds: book.underOdds, book: book.book, sourceLabel: book.sourceLabel, side: "UNDER" };
          if (!best || cand.odds > best.odds) best = cand;
        }
      }
      return best;
    };
    const bestOver = pickOver();
    const bestUnder = pickUnder();
    const best = side === "UNDER" ? bestUnder : bestOver;

    let fairPair = null;
    for (const book of books) {
      if (book.overOdds === null || book.underOdds === null) continue;
      const dv = devigTwoWay(book.overOdds, book.underOdds);
      if (dv) { fairPair = { devig: dv, book: book.book }; break; }
    }
    const fairOverProb = fairPair ? fairPair.devig.first : null;
    const fairUnderProb = fairPair ? fairPair.devig.second : null;
    const lineValues = books.map(b => b.line).filter(v => v !== null);
    const lineMin = lineValues.length ? Math.min(...lineValues) : null;
    const lineMax = lineValues.length ? Math.max(...lineValues) : null;
    const overOddsRange = oddsRange(books.filter(b => b.overOdds !== null).map(b => ({ odds: b.overOdds })));
    const underOddsRange = oddsRange(books.filter(b => b.underOdds !== null).map(b => ({ odds: b.underOdds })));
    const impliedRange = (field) => {
      const probs = books.map(b => americanToImplied(b[field])).filter(p => p !== null);
      if (probs.length < 2) return 0;
      return Math.max(...probs) - Math.min(...probs);
    };
    const overImpliedRange = impliedRange("overOdds");
    const underImpliedRange = impliedRange("underOdds");
    const validBookCount = books.length;
    return {
      ok: validBookCount > 0,
      bookCount: validBookCount,
      books,
      sources,
      sourceLabels: sources,
      best,
      bestOver,
      bestUnder,
      fairOverOdds: fairOddsFromProb(fairOverProb),
      fairUnderOdds: fairOddsFromProb(fairUnderProb),
      fairOverProb,
      fairUnderProb,
      fairBook: fairPair ? fairPair.book : null,
      ranges: {
        line: lineMin !== null ? { min: lineMin, max: lineMax, range: lineMax - lineMin } : null,
        overOdds: overOddsRange,
        underOdds: underOddsRange
      },
      priceSpread: {
        overImpliedRangePct: Number((overImpliedRange * 100).toFixed(2)),
        underImpliedRangePct: Number((underImpliedRange * 100).toFixed(2)),
        lineRange: lineMin !== null ? lineMax - lineMin : null
      },
      consensusLabel: validBookCount === 0 ? null : (validBookCount === 1 ? "Single book" : "Multi-book prop prices (public quotes)")
    };
  }

  function formatAmericanOdds(odds) {
    const n = validAmericanOdds(odds);
    if (n === null) return null;
    if (n === -100 || n === 100) return "+100";
    return n > 0 ? `+${n}` : `${n}`;
  }

  function formatSpreadLine(line) {
    const n = validLine(line);
    if (n === null) return null;
    if (Math.abs(n) < EPS) return "PK";
    return n > 0 ? `+${n}` : `${n}`;
  }

  function formatPercent(prob, digits = 1) {
    const n = finiteNum(prob);
    if (n === null) return null;
    return `${(n * 100).toFixed(digits)}%`;
  }

  function formatMarketBookSummary(summary) {
    if (!summary || !summary.ok || !(summary.validBookCount > 0)) return null;
    const parts = [];
    const ml = summary.bestMoneyline || {};
    const sideText = (label, entry) => {
      if (!entry) return null;
      const odds = formatAmericanOdds(entry.odds);
      if (!odds) return null;
      let text = `${label} ML ${odds} (${entry.book}`;
      if (entry.fairOdds !== null && entry.fairOdds !== undefined) text += `, fair ${formatAmericanOdds(entry.fairOdds)}`;
      return `${text})`;
    };
    const homeTxt = sideText("Home", ml.home);
    const awayTxt = sideText("Away", ml.away);
    const drawTxt = sideText("Draw", ml.draw);
    if (homeTxt && awayTxt) parts.push(`Best ${homeTxt} / ${awayTxt}${drawTxt ? ` / ${drawTxt}` : ""}`);
    else if (homeTxt) parts.push(`Best ${homeTxt}`);
    else if (awayTxt) parts.push(`Best ${awayTxt}`);
    else if (drawTxt) parts.push(`Best ${drawTxt}`);
    if (summary.bestSpread && summary.bestSpread.home) {
      const bs = summary.bestSpread.home;
      const ln = formatSpreadLine(bs.line);
      if (ln) parts.push(`Best home spread ${ln}${bs.odds !== null && bs.odds !== undefined ? ` (${formatAmericanOdds(bs.odds)} ${bs.book})` : ` (${bs.book})`}`);
    }
    if (summary.bestSpread && summary.bestSpread.away) {
      const bs = summary.bestSpread.away;
      const ln = formatSpreadLine(bs.line);
      if (ln) parts.push(`Best away spread ${ln}${bs.odds !== null && bs.odds !== undefined ? ` (${formatAmericanOdds(bs.odds)} ${bs.book})` : ` (${bs.book})`}`);
    }
    const sr = summary.ranges && summary.ranges.spread;
    if (sr && sr.range > 0) parts.push(`Spread range ${formatSpreadLine(sr.min)} to ${formatSpreadLine(sr.max)}`);
    const tr = summary.ranges && summary.ranges.total;
    if (tr && tr.range > 0) parts.push(`Total range ${tr.min} to ${tr.max}`);
    else if (tr) parts.push(`Total ${tr.min}`);
    if (summary.bestTotal && summary.bestTotal.over && summary.bestTotal.over.odds !== null && summary.bestTotal.over.odds !== undefined) {
      parts.push(`Best over ${summary.bestTotal.over.line} (${formatAmericanOdds(summary.bestTotal.over.odds)} ${summary.bestTotal.over.book})`);
    }
    if (summary.bestTotal && summary.bestTotal.under && summary.bestTotal.under.odds !== null && summary.bestTotal.under.odds !== undefined) {
      parts.push(`Best under ${summary.bestTotal.under.line} (${formatAmericanOdds(summary.bestTotal.under.odds)} ${summary.bestTotal.under.book})`);
    }
    if (summary.priceSpread && summary.priceSpread.moneylineImpliedRangePct > 0) {
      parts.push(`ML price range ${summary.priceSpread.moneylineImpliedRangePct.toFixed(2)}%`);
    }
    if (summary.dispersionBps > 0) parts.push(`Dispersion ${summary.dispersionBps} bps`);
    parts.push(`${summary.bookCount} book${summary.bookCount === 1 ? "" : "s"}`);
    if (summary.consensusLabel) parts.push(summary.consensusLabel);
    return parts.length ? parts.join(" · ") : null;
  }

  function formatPropBookSummary(summary) {
    if (!summary || !summary.ok || !(summary.bookCount > 0)) return null;
    const parts = [];
    if (summary.best) {
      const oddsTxt = summary.best.odds !== null && summary.best.odds !== undefined ? ` (${formatAmericanOdds(summary.best.odds)})` : "";
      const lineTxt = summary.best.line !== null && summary.best.line !== undefined ? ` ${summary.best.line}` : "";
      parts.push(`Best ${summary.best.side}${lineTxt}${oddsTxt} at ${summary.best.book}`);
    }
    if (summary.fairOverOdds !== null && summary.fairOverOdds !== undefined) {
      parts.push(`Fair O/U ${formatAmericanOdds(summary.fairOverOdds)} / ${formatAmericanOdds(summary.fairUnderOdds)}`);
    }
    if (summary.ranges && summary.ranges.line && summary.ranges.line.range > 0) {
      parts.push(`Line range ${summary.ranges.line.min} to ${summary.ranges.line.max}`);
    }
    parts.push(`${summary.bookCount} book${summary.bookCount === 1 ? "" : "s"}`);
    if (summary.sources && summary.sources.length) parts.push(`Sources: ${summary.sources.join(", ")}`);
    return parts.length ? parts.join(" · ") : null;
  }

  return Object.freeze({
    americanToImplied,
    canonicalBookName,
    impliedToAmerican: fairOddsFromProb,
    fairOddsFromProb,
    powerDevig,
    devigTwoWay,
    devigMultiWay,
    extractBookLines,
    summarizeGameBooks,
    summarizePropBooks,
    formatAmericanOdds,
    formatSpreadLine,
    formatPercent,
    formatMarketBookSummary,
    formatPropBookSummary
  });
});
