#!/usr/bin/env node
"use strict";

/* ═══════════════════════════════════════════════════════════════════════
 * scripts/fetch-espn-archive-seed.js — Reproducible ESPN Archive Seed Builder
 *
 * Developer Notes:
 * - Fetches completed-game odds from public ESPN scoreboards and ESPN Core v2
 *   with the same odds-archive.js pipeline the browser uses. No backend and no
 *   API keys are required.
 * - Keeps only real Core v2 records (source "ESPN Core v2 Archive"), validates
 *   them, and rewrites espn-archive-seed.js in a compact format with one JSON
 *   record per line so refreshes are easy to diff and review.
 * - Usage: npm run seed:espn
 *          node scripts/fetch-espn-archive-seed.js [--days 7] [--max-odds-games 500]
 *               [--category all] [--out espn-archive-seed.js] [--allow-partial]
 * - Requires Node 22.5+ (built-in fetch). The output is written atomically and
 *   is left untouched when no Core records are returned or when a fetch error
 *   or --max-odds-games cap makes the snapshot incomplete (use --allow-partial
 *   to override that fail-closed check intentionally). Dates use UTC.
 * ═══════════════════════════════════════════════════════════════════════ */

const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const SOURCE_CORE = "ESPN Core v2 Archive";
const ARCHIVE_KIND_CORE = "espn-core-open-close";
const DEFAULT_OUT = path.join(ROOT, "espn-archive-seed.js");
const ESPN_USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36 sports-dashboard-seed/1.0";

function usage() {
  return [
    "Usage: node scripts/fetch-espn-archive-seed.js [options]",
    "",
    "Fetches public ESPN scoreboards and Core v2 odds, then rewrites espn-archive-seed.js.",
    "Options:",
    "  --days <n>             Days of completed games to scan (1-365, default 7)",
    "  --max-odds-games <n>   Cap Core v2 odds lookups per run (default 500)",
    "  --category <cat>       ESPN sport category or \"all\" (default all)",
    "  --out <path>           Output file (default espn-archive-seed.js)",
    "  --allow-partial        Write even when fetch errors or the odds lookup cap make the snapshot partial",
    "  --help                 Show this help",
    "",
    "No backend server is required. The browser loads the generated seed file directly."
  ].join("\n");
}

function parseArgs(argv) {
  const opts = {
    days: 7,
    maxOddsGames: 500,
    category: "all",
    out: DEFAULT_OUT,
    allowPartial: false,
    help: false
  };
  const args = Array.isArray(argv) ? argv : [];
  for (let i = 0; i < args.length; i++) {
    const arg = String(args[i]);
    if (arg === "--help" || arg === "-h") { opts.help = true; continue; }
    if (arg === "--allow-partial") { opts.allowPartial = true; continue; }
    let key = null;
    let val = null;
    if (arg.startsWith("--") && arg.includes("=")) {
      const eq = arg.indexOf("=");
      key = arg.slice(2, eq);
      val = arg.slice(eq + 1);
    } else if (arg.startsWith("--")) {
      key = arg.slice(2);
      val = args[++i];
      if (val === undefined) throw new Error(`Missing value for --${key}`);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
    if (key === "days") opts.days = Number(val);
    else if (key === "max-odds-games") opts.maxOddsGames = Number(val);
    else if (key === "category") opts.category = String(val || "all");
    else if (key === "out") {
      if (!val) throw new Error("Missing value for --out");
      opts.out = path.resolve(process.cwd(), String(val));
    } else throw new Error(`Unknown option: --${key}`);
  }
  if (!Number.isFinite(opts.days) || opts.days < 1 || opts.days > 365) {
    throw new Error("--days must be a number between 1 and 365");
  }
  if (!Number.isFinite(opts.maxOddsGames) || opts.maxOddsGames < 1) {
    throw new Error("--max-odds-games must be a positive number");
  }
  opts.days = Math.floor(opts.days);
  opts.maxOddsGames = Math.floor(opts.maxOddsGames);
  opts.category = String(opts.category || "all").trim() || "all";
  return opts;
}

function utcYyyymmddOffset(daysOffset = 0, nowMs = Date.now()) {
  const d = new Date(Number(nowMs) + Number(daysOffset || 0) * 86400000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

function assertCompleteSnapshot(result, allowPartial = false) {
  const res = result && typeof result === "object" ? result : {};
  const reasons = [];
  if (Number(res.errorCount) > 0) reasons.push(`${Number(res.errorCount)} fetch error(s)`);
  if (Number(res.oddsLookupsSkipped) > 0) reasons.push(`${Number(res.oddsLookupsSkipped)} game(s) skipped by --max-odds-games`);
  if (reasons.length && !allowPartial) {
    throw new Error(`Incomplete archive snapshot (${reasons.join("; ")}); refusing to overwrite the seed without --allow-partial.`);
  }
  return reasons;
}

function rewriteEspnUrl(rawUrl) {
  let url = String(rawUrl || "");
  // site.api.espn.com blocks many data-center IPs; site.web serves the same payloads with CORS.
  if (/^https?:\/\/site\.api\.espn\.com(?=[/?#]|$)/i.test(url)) {
    url = url.replace(/^https?:\/\/site\.api\.espn\.com/i, "https://site.web.api.espn.com");
  }
  url = url.replace(/^http:\/\/(sports\.core\.api\.espn\.com|site\.web\.api\.espn\.com)(?=[/?#]|$)/i, "https://$1");
  return url;
}

function installFetchWrapper(fetchImpl = globalThis.fetch) {
  if (typeof fetchImpl !== "function") {
    throw new Error("Node 22.5+ with built-in fetch() is required");
  }
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (input, init = {}) => {
    const rawUrl = typeof input === "string"
      ? input
      : (input && typeof input.url === "string" ? input.url : String(input));
    const url = rewriteEspnUrl(rawUrl);
    const headers = new Headers(input && typeof input === "object" && input.headers ? input.headers : undefined);
    if (init && init.headers) {
      const extra = new Headers(init.headers);
      extra.forEach((value, key) => headers.set(key, value));
    }
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    if (!headers.has("User-Agent")) headers.set("User-Agent", ESPN_USER_AGENT);
    return fetchImpl(url, { ...init, headers });
  };
  return () => { globalThis.fetch = previousFetch; };
}

function isCoreRecord(record) {
  return Boolean(record && record.source === SOURCE_CORE && record.archiveKind === ARCHIVE_KIND_CORE);
}

function compareRecords(a, b) {
  const byStart = (Number(a && a.startTimestamp) || 0) - (Number(b && b.startTimestamp) || 0);
  if (byStart !== 0) return byStart;
  const byEvent = String((a && a.eventId) || "").localeCompare(String((b && b.eventId) || ""));
  if (byEvent !== 0) return byEvent;
  return String((a && a.archiveId) || "").localeCompare(String((b && b.archiveId) || ""));
}

function validAmericanOdds(value) {
  if (value === null || value === undefined || value === "") return true;
  const num = Number(value);
  return Number.isFinite(num) && num !== 0 && Math.abs(num) >= 100;
}

function validateCoreRecords(records) {
  if (!Array.isArray(records) || records.length === 0) {
    throw new Error("ESPN returned no Core v2 archive records; the existing seed was not changed.");
  }
  const seenIds = new Set();
  for (const record of records) {
    if (!record || typeof record !== "object") throw new Error("Seed record must be an object");
    const id = String(record.archiveId || record.eventId || "unknown");
    if (!record.archiveId || !record.eventId || !record.sport || !record.league) {
      throw new Error(`Seed record is missing identity fields: ${id}`);
    }
    if (seenIds.has(record.archiveId)) throw new Error(`Duplicate archiveId in seed: ${record.archiveId}`);
    seenIds.add(record.archiveId);
    if (record.source !== SOURCE_CORE || record.archiveKind !== ARCHIVE_KIND_CORE) {
      throw new Error(`Seed record must be Core v2 only: ${id}`);
    }
    if (record.completed !== true) throw new Error(`Seed record is not a completed game: ${id}`);
    if (!(Number(record.capturedAtMs) > 0)) throw new Error(`Seed record has no capture time: ${id}`);
    if (!Array.isArray(record.books) || record.books.length === 0) {
      throw new Error(`Seed record has no book quotes: ${id}`);
    }
    for (const book of record.books) {
      if (!book || !book.book || book.book === "ESPN Consensus") {
        throw new Error(`Seed record has an invalid book label: ${id}`);
      }
      for (const value of [book.homeMl, book.awayMl, book.openHomeMl, book.openAwayMl, book.closeHomeMl, book.closeAwayMl]) {
        if (!validAmericanOdds(value)) throw new Error(`Seed record has invalid odds (${value}): ${id}`);
      }
    }
  }
  return records;
}

function buildSeedPayload(records, summary, options = {}) {
  const opts = options && typeof options === "object" ? options : {};
  const coreRecords = (Array.isArray(records) ? records : [])
    .filter(isCoreRecord)
    .map(record => JSON.parse(JSON.stringify(record)))
    .sort(compareRecords);
  validateCoreRecords(coreRecords);
  const fetchedAt = typeof opts.fetchedAt === "string" && opts.fetchedAt
    ? opts.fetchedAt
    : new Date().toISOString();
  const leagues = Array.from(new Set(coreRecords.map(r => r.league)))
    .sort((a, b) => String(a).localeCompare(String(b)));
  const openCloseCount = coreRecords.filter(r => r.hasOpenClose).length;
  return {
    schema: "sports-odds-archive-v1",
    exportedAt: fetchedAt,
    provenance: {
      source: "ESPN public scoreboard (site.web.api.espn.com) and ESPN Core v2 event odds (sports.core.api.espn.com)",
      fetchedAt,
      windowDays: Number(opts.days) || null,
      leagues,
      recordCount: coreRecords.length,
      openCloseCount,
      note: "Real ESPN Core v2 prices for completed games only. Open/close fields come from ESPN Core v2; missing fields are null. Scoreboard-only records are not included. No synthetic odds."
    },
    summary: summary && typeof summary === "object" ? summary : {},
    records: coreRecords
  };
}

function serializeSeed(seed) {
  if (!seed || typeof seed !== "object") throw new Error("Seed payload must be an object");
  const records = Array.isArray(seed.records) ? seed.records : [];
  const lines = [
    "/* ESPN Archive Seed — real completed-game Core v2 odds fetched from ESPN public APIs.",
    ` * Generated ${seed.exportedAt || "unknown"} by scripts/fetch-espn-archive-seed.js. Missing fields stay null; no synthetic odds.`,
    " * Compact format: one JSON record per line so refreshes are easy to diff.",
    " */",
    "(function (root, factory) {",
    "  const seed = factory();",
    "  if (typeof module === \"object\" && module.exports) module.exports = seed;",
    "  else root.ESPN_ARCHIVE_SEED = seed;",
    "})(typeof globalThis !== \"undefined\" ? globalThis : this, function () {",
    "  \"use strict\";",
    "  return {",
    `    schema: ${JSON.stringify(seed.schema)},`,
    `    exportedAt: ${JSON.stringify(seed.exportedAt)},`,
    `    provenance: ${JSON.stringify(seed.provenance)},`,
    `    summary: ${JSON.stringify(seed.summary)},`,
    "    records: ["
  ];
  records.forEach((record, index) => {
    lines.push(`      ${JSON.stringify(record)}${index < records.length - 1 ? "," : ""}`);
  });
  lines.push("    ]");
  lines.push("  };");
  lines.push("});");
  lines.push("");
  return lines.join("\n");
}

async function fetchArchiveRecords(opts) {
  // app-ui-state.js reads window at state creation; the seed script runs headless.
  if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
  const { createStateTools } = require(path.join(ROOT, "app-ui-state.js"));
  const QE = require(path.join(ROOT, "quant-engine.js"));
  const EHO = require(path.join(ROOT, "espn-historical-odds.js"));
  const OA = require(path.join(ROOT, "odds-archive.js"));
  const stateTools = createStateTools();
  const { state, SPORT_CONFIG, ALL_ESPN_LEAGUES, ESPN_SCOREBOARD_LIMIT, parseOddsSortable } = stateTools;
  const yyyymmddOffset = (daysOffset = 0) => utcYyyymmddOffset(daysOffset);
  if (!state.dataSettings || typeof state.dataSettings !== "object") state.dataSettings = {};
  if (!(Number(state.dataSettings.requestTimeoutMs) > 0)) state.dataSettings.requestTimeoutMs = 10000;
  if (!(Number(state.dataSettings.maxConcurrency) > 0)) state.dataSettings.maxConcurrency = 8;
  state.dataSettings.corsProxyUrl = "";
  state.scores = [];
  state.pregameSnapshots = {};
  state.providerSync = {};

  const log = (tag, msg, level) => {
    if (level === "warn" || level === "error") process.stderr.write(`[${tag}] ${msg}\n`);
  };
  EHO.configure({
    getState: () => state,
    SPORT_CONFIG,
    ALL_ESPN_LEAGUES,
    log,
    setProgress: () => {},
    yyyymmddOffset,
    parseOddsSortable
  });
  OA.configure({
    getState: () => state,
    ALL_ESPN_LEAGUES,
    SPORT_CONFIG,
    ESPN_SCOREBOARD_LIMIT,
    yyyymmddOffset,
    fetchJsonWithTimeout: EHO.fetchJsonWithTimeout,
    mapWithConcurrency: EHO.mapWithConcurrency,
    parseEspnScoreboard: EHO.parseEspnScoreboard,
    fetchEspnEventOdds: EHO.fetchEspnEventOdds,
    aggregateMultiBookProviders: EHO.aggregateMultiBookProviders,
    isGameConcluded: QE.isGameConcluded,
    setProgress: (pct, label) => {
      if (label) process.stderr.write(`[seed] ${Math.round(Number(pct) || 0)}% ${label}\n`);
    },
    log
  });

  const result = await OA.fetchEspnArchive(opts.days, {
    category: opts.category,
    maxOddsGames: opts.maxOddsGames
  });
  if (result.errorCount > 0) {
    process.stderr.write(`[seed] ${result.errorCount} fetch error(s); first ${Math.min(3, result.errors.length)}: ${result.errors.slice(0, 3).join(" | ")}\n`);
  }
  const rawRecords = await OA.getRecords({ limit: 100000 });
  if (rawRecords.length >= 4000) {
    // odds-archive.js keeps at most 4000 records in memory when IndexedDB is unavailable.
    throw new Error("Fetched archive reached the 4000-record in-memory cap; use a smaller --days window.");
  }
  const coreRecords = rawRecords.filter(isCoreRecord);
  validateCoreRecords(coreRecords);

  // Rebuild the archive from Core-only records so summary counts match the generated seed.
  const fetchSummary = OA.getSummary();
  const lastSyncResult = Object.assign({}, fetchSummary.lastSyncResult || {}, {
    archivedRecords: coreRecords.length,
    note: "Bundled seed keeps Core v2 records only; scoreboard-only games are excluded."
  });
  await OA.clearArchive();
  OA.importArchive({
    records: coreRecords,
    summary: {
      lastSyncAt: fetchSummary.lastSyncAt || Date.now(),
      lastSyncResult
    }
  });
  const exported = await OA.exportArchive();
  return { result, exported, excludedScoreboardOnly: Math.max(0, rawRecords.length - coreRecords.length) };
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (opts.help) {
    console.log(usage());
    return null;
  }
  const restoreFetch = installFetchWrapper();
  try {
    const { result, exported, excludedScoreboardOnly } = await fetchArchiveRecords(opts);
    assertCompleteSnapshot(result, opts.allowPartial);
    const seed = buildSeedPayload(exported.records, exported.summary, {
      days: opts.days,
      fetchedAt: new Date().toISOString()
    });
    const text = serializeSeed(seed);
    const tmpPath = `${opts.out}.tmp-${process.pid}`;
    fs.writeFileSync(tmpPath, text);
    fs.renameSync(tmpPath, opts.out);
    const openCloseCount = seed.provenance.openCloseCount;
    const relOut = path.relative(process.cwd(), opts.out);
    const outLabel = relOut && !relOut.startsWith("..") ? relOut : opts.out;
    console.log(
      `Wrote ${outLabel}: ${seed.records.length} Core v2 records ` +
      `(${openCloseCount} with open/close, ${seed.provenance.leagues.length} leagues, ` +
      `${text.split("\n").length} lines) from ${result.fetchedGames} games / ${result.concludedGames} concluded in ${opts.days}d.`
    );
    if (excludedScoreboardOnly > 0) {
      console.log(`Scoreboard-only games excluded: ${excludedScoreboardOnly} (Core v2 filter).`);
    }
    return seed;
  } finally {
    restoreFetch();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Seed refresh failed: ${err && err.message ? err.message : err}`);
    process.exitCode = 1;
  });
}

module.exports = {
  parseArgs,
  utcYyyymmddOffset,
  assertCompleteSnapshot,
  rewriteEspnUrl,
  installFetchWrapper,
  validateCoreRecords,
  buildSeedPayload,
  serializeSeed,
  fetchArchiveRecords,
  main
};
