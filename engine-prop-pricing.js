/* ═══════════════════════════════════════════════════════════════════════
 * engine-prop-pricing.js — Canonical Prop Keys & 4-Tier Pricing (UMD)
 *
 * Tiers: DIRECT_2SIDED, SYNTHETIC_2SIDED, SHARP_ANCHORED, LADDER_MODEL.
 * Missing model rows fall back to a devigged market consensus benchmark.
 * v1.8.2: strict milestone anchors (event|athlete|baseMarket, TWO_SIDED
 * only) and ANCHOR_CHECK_REQUIRED EV sanity quarantine.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.EnginePropPricing = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const MARKET_ALIASES = {
    pts: "PTS", points: "PTS", point: "PTS", player_points: "PTS",
    reb: "REB", rebs: "REB", rebounds: "REB", rebound: "REB", total_rebounds: "REB",
    ast: "AST", assists: "AST", assist: "AST",
    "3ptm": "3PM", "3pm": "3PM", threes_made: "3PM", threepointersmade: "3PM", threes: "3PM", three_pointers: "3PM", "3pt": "3PM", threesmade: "3PM", made_threes: "3PM",
    pra: "PRA", pts_reb_ast: "PRA", points_rebounds_assists: "PRA",
    pr: "PR", pts_reb: "PR", points_rebounds: "PR",
    pa: "PA", pts_ast: "PA", points_assists: "PA",
    ra: "RA", reb_ast: "RA", rebounds_assists: "RA",
    blk: "BLK", blocks: "BLK", block: "BLK", stl: "STL", steals: "STL", steal: "STL",
    to: "TO", tov: "TO", turnovers: "TO", turnover: "TO",
    dd: "DD", double_double: "DD", td: "TD", triple_double: "TD",
    pass_yds: "PASS_YDS", passing_yards: "PASS_YDS", pass_yards: "PASS_YDS", passing_yds: "PASS_YDS",
    pass_td: "PASS_TD", passing_td: "PASS_TD", passing_touchdowns: "PASS_TD", passing_tds: "PASS_TD",
    rush_yds: "RUSH_YDS", rushing_yards: "RUSH_YDS", rush_yards: "RUSH_YDS", rushing_yds: "RUSH_YDS",
    rec_yds: "REC_YDS", receiving_yards: "REC_YDS", rec_yards: "REC_YDS", receiving_yds: "REC_YDS",
    rec: "REC", recs: "REC", receptions: "REC", reception: "REC",
    anytime_td: "ATD", atd: "ATD", anytime_touchdown: "ATD", anytime_touchdowns: "ATD", anytime_td_scorer: "ATD", anytime_touchdown_scorer: "ATD",
    sog: "SOG", shots_on_goal: "SOG", player_shots_on_goal: "SOG", player_shot_on_goal: "SOG",
    player_points: "PTS", player_point: "PTS", player_pts: "PTS",
    player_rebounds: "REB", player_reb: "REB", player_rebound: "REB",
    player_assists: "AST", player_ast: "AST", player_assist: "AST",
    player_threes: "3PM", player_threes_made: "3PM", player_3pm: "3PM", player_three_pointers: "3PM", player_made_threes: "3PM",
    player_total_bases: "TB", player_tb: "TB",
    player_goals: "GOALS", player_goal: "GOALS",
    player_points_rebounds_assists: "PRA", player_pra: "PRA",
    player_points_rebounds: "PR", player_pr: "PR",
    player_points_assists: "PA", player_pa: "PA",
    player_rebounds_assists: "RA", player_ra: "RA",
    so: "SO", strikeouts: "SO", strikeout: "SO", pitching_strikeouts: "SO",
    tb: "TB", total_bases: "TB",
    hits: "HITS", hit: "HITS", hr: "HR", home_runs: "HR", home_run: "HR", homers: "HR",
    rbi: "RBI", rbis: "RBI", runs_batted_in: "RBI",
    saves: "SAVES", save: "SAVES", goalie_saves: "SAVES", total_saves: "SAVES"
  };

  const DISCRETE = new Set(["3PM", "AST", "TD", "ATD", "SO", "SOG", "BLK", "STL", "HR", "HITS", "REC", "PTS", "GOALS", "REB", "TO"]);
  const HIGH_COUNT = new Set(["PTS", "REB", "PRA", "PR", "PA", "PASS_YDS", "RUSH_YDS", "REC_YDS", "TB"]);
  const CV_PRIOR = { PTS: 0.36, REB: 0.38, AST: 0.45, PRA: 0.32, PR: 0.35, PA: 0.35, PASS_YDS: 0.30, RUSH_YDS: 0.42, REC_YDS: 0.40, TB: 0.40, HR: 0.9, HITS: 0.5, REC: 0.5 };
  const ANCHOR_STALE_MS = 24 * 60 * 60000;
  const ANCHOR_FUTURE_SKEW_MS = 5 * 60000;
  const QUARANTINE_MAX_ABS_EV = 0.25;
  const QUARANTINE_MAX_IMPLIED_GAP = 0.20;

  const TEAM_ALIASES = {
    // Common abbreviation / variant -> canonical full team name.
    lal: "los angeles lakers", la: "los angeles lakers", "la lakers": "los angeles lakers", "los angeles lakers": "los angeles lakers",
    bos: "boston celtics", "boston celtics": "boston celtics",
    gsw: "golden state warriors", gs: "golden state warriors", "golden state warriors": "golden state warriors",
    nyr: "new york rangers", nyk: "new york knicks", nyg: "new york giants", nyj: "new york jets", nym: "new york mets", nyy: "new york yankees",
    vgk: "vegas golden knights", "vegas golden knights": "vegas golden knights", "las vegas golden knights": "vegas golden knights",
    tb: "tampa bay lightning", tbl: "tampa bay lightning", tbb: "tampa bay buccaneers", "tampa bay lightning": "tampa bay lightning", "tampa bay rays": "tampa bay rays",
    wsh: "washington capitals", wsh2: "washington wizards", "washington capitals": "washington capitals", "washington wizards": "washington wizards", "washington commanders": "washington commanders",
    laa: "los angeles angels", lad: "los angeles dodgers", lac: "los angeles clippers", lak: "los angeles kings",
    chi: "chicago bulls", chit: "chicago blackhawks", "chicago bulls": "chicago bulls", "chicago blackhawks": "chicago blackhawks", "chicago cubs": "chicago cubs", "chicago white sox": "chicago white sox", "chicago bears": "chicago bears",
    phi: "philadelphia 76ers", phl: "philadelphia flyers", "philadelphia 76ers": "philadelphia 76ers", "philadelphia flyers": "philadelphia flyers", "philadelphia eagles": "philadelphia eagles", "philadelphia phillies": "philadelphia phillies",
    dal: "dallas mavericks", "dallas mavericks": "dallas mavericks", "dallas stars": "dallas stars", "dallas cowboys": "dallas cowboys", "dallas rangers": "texas rangers",
    hou: "houston rockets", "houston rockets": "houston rockets", "houston astros": "houston astros", "houston texans": "houston texans",
    mia: "miami heat", "miami heat": "miami heat", "miami marlins": "miami marlins", "miami dolphins": "miami dolphins",
    okc: "oklahoma city thunder", "oklahoma city thunder": "oklahoma city thunder",
    min: "minnesota timberwolves", minn: "minnesota wild", "minnesota timberwolves": "minnesota timberwolves", "minnesota wild": "minnesota wild", "minnesota twins": "minnesota twins", "minnesota vikings": "minnesota vikings",
    den: "denver nuggets", "denver nuggets": "denver nuggets", "denver broncos": "denver broncos", "colorado avalanche": "colorado avalanche", "colorado rockies": "colorado rockies",
    phx: "phoenix suns", "phoenix suns": "phoenix suns", "arizona cardinals": "arizona cardinals", "arizona diamondbacks": "arizona diamondbacks",
    sac: "sacramento kings", "sacramento kings": "sacramento kings",
    por: "portland trail blazers", "portland trail blazers": "portland trail blazers",
    uta: "utah jazz", "utah jazz": "utah jazz",
    mem: "memphis grizzlies", "memphis grizzlies": "memphis grizzlies",
    nor: "new orleans pelicans", no: "new orleans pelicans", "new orleans pelicans": "new orleans pelicans", "new orleans saints": "new orleans saints",
    orl: "orlando magic", "orlando magic": "orlando magic",
    atl: "atlanta hawks", "atlanta hawks": "atlanta hawks", "atlanta braves": "atlanta braves", "atlanta falcons": "atlanta falcons",
    cha: "charlotte hornets", "charlotte hornets": "charlotte hornets", "carolina hurricanes": "carolina hurricanes", "carolina panthers": "carolina panthers",
    det: "detroit pistons", "detroit pistons": "detroit pistons", "detroit red wings": "detroit red wings", "detroit tigers": "detroit tigers", "detroit lions": "detroit lions",
    cle: "cleveland cavaliers", "cleveland cavaliers": "cleveland cavaliers", "cleveland guardians": "cleveland guardians", "cleveland browns": "cleveland browns",
    ind: "indiana pacers", "indiana pacers": "indiana pacers", "indianapolis colts": "indianapolis colts",
    mil: "milwaukee bucks", "milwaukee bucks": "milwaukee bucks", "milwaukee brewers": "milwaukee brewers",
    tor: "toronto raptors", "toronto raptors": "toronto raptors", "toronto maple leafs": "toronto maple leafs", "toronto blue jays": "toronto blue jays",
    bro: "brooklyn nets", bkn: "brooklyn nets", "brooklyn nets": "brooklyn nets",
    san: "san antonio spurs", sas: "san antonio spurs", "san antonio spurs": "san antonio spurs",
    sea: "seattle kraken", "seattle kraken": "seattle kraken", "seattle mariners": "seattle mariners", "seattle seahawks": "seattle seahawks",
    edm: "edmonton oilers", "edmonton oilers": "edmonton oilers",
    cgy: "calgary flames", "calgary flames": "calgary flames",
    van: "vancouver canucks", "vancouver canucks": "vancouver canucks",
    wpg: "winnipeg jets", "winnipeg jets": "winnipeg jets",
    ott: "ottawa senators", "ottawa senators": "ottawa senators",
    mtl: "montreal canadiens", "montreal canadiens": "montreal canadiens",
    buf: "buffalo sabres", "buffalo sabres": "buffalo sabres", "buffalo bills": "buffalo bills",
    boston: "boston bruins", "boston bruins": "boston bruins", "boston red sox": "boston red sox"
  };

  function canonicalTeamName(raw) {
    const base = String(raw || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^a-z0-9\s]+/g, " ").replace(/\s+/g, " ").trim();
    if (!base) return "";
    if (TEAM_ALIASES[base]) return TEAM_ALIASES[base];
    // abbreviation fallback (e.g. "LAL" -> already in map, but handle case)
    const compact = base.replace(/\s+/g, "");
    if (TEAM_ALIASES[compact]) return TEAM_ALIASES[compact];
    return base;
  }

  function normalizeAthleteName(str) {
    let s = String(str || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    s = s.replace(/[^a-z0-9\s]+/g, " ");
    s = s.replace(/(?:\s+(?:jr|sr|ii|iii|iv|v))+\s*$/i, "");
    s = s.replace(/\s+/g, " ").trim();
    return s;
  }
  function normalizeAthlete(name) {
    return normalizeAthleteName(name).replace(/\s+/g, "-");
  }

  // Normalize milestone labels ("Rebounds Milestones", "To Record 3+ Assists",
  // "Points + Rebounds + Assists") to one exact base stat key. Combination
  // markets (PRA/PR/PA/RA) are resolved before single-stat regexes so they never
  // alias into PTS or REB.
  // Canonical period token for a market label/quote. Partial-game markets
  // (1Q/1H/1P, etc.) must never anchor to a FULL_GAME line or vice versa.
  function canonicalPeriod(raw) {
    const m = String(raw || "").toLowerCase();
    if (!m) return "FULL_GAME";
    const ord = "(?:1st|first|1)";
    const ord2 = "(?:2nd|second|2)";
    const ord3 = "(?:3rd|third|3)";
    const ord4 = "(?:4th|fourth|4)";
    const has = (re) => re.test(m);
    if (has(new RegExp(`${ord}\\s*(?:quarter|qtr|q)(?![a-z])|(?:^|[^a-z0-9])q\\s*1(?![a-z0-9])|(?:^|[^a-z0-9])1q(?![a-z0-9])`))) return "1Q";
    if (has(new RegExp(`${ord2}\\s*(?:quarter|qtr|q)(?![a-z])|(?:^|[^a-z0-9])q\\s*2(?![a-z0-9])|(?:^|[^a-z0-9])2q(?![a-z0-9])`))) return "2Q";
    if (has(new RegExp(`${ord3}\\s*(?:quarter|qtr|q)(?![a-z])|(?:^|[^a-z0-9])q\\s*3(?![a-z0-9])|(?:^|[^a-z0-9])3q(?![a-z0-9])`))) return "3Q";
    if (has(new RegExp(`${ord4}\\s*(?:quarter|qtr|q)(?![a-z])|(?:^|[^a-z0-9])q\\s*4(?![a-z0-9])|(?:^|[^a-z0-9])4q(?![a-z0-9])`))) return "4Q";
    if (has(new RegExp(`${ord}\\s*(?:half|h)(?![a-z])|(?:^|[^a-z0-9])1h(?![a-z0-9])`))) return "1H";
    if (has(new RegExp(`${ord2}\\s*(?:half|h)(?![a-z])|(?:^|[^a-z0-9])2h(?![a-z0-9])`))) return "2H";
    if (has(new RegExp(`${ord}\\s*period(?![a-z])|(?:^|[^a-z0-9])1p(?![a-z0-9])`))) return "1P";
    if (has(new RegExp(`${ord2}\\s*period(?![a-z])|(?:^|[^a-z0-9])2p(?![a-z0-9])`))) return "2P";
    if (has(new RegExp(`${ord3}\\s*period(?![a-z])|(?:^|[^a-z0-9])3p(?![a-z0-9])`))) return "3P";
    return "FULL_GAME";
  }

  function canonicalMarket(raw) {
    let m = String(raw || "").toLowerCase().trim();
    // Strip period/quarter/half qualifiers so Pinnacle period-specific market
    // strings (e.g. "player_points_1st_quarter") resolve to the base market.
    m = m.replace(/\b(?:1st|2nd|3rd|4th|first|second|third|fourth)\s+(?:quarter|half|period)\b/g, " ")
      .replace(/\b(?:1q|2q|3q|4q|1h|2h|1p|2p|3p)\b/g, " ");
    m = m.replace(/\b(?:to\s+(?:score|record|get|make|have))\b/g, " ")
      .replace(/\b(?:milestones?|alternate|alts?)\b/g, " ")
      .replace(/\b(?:x|\d+(?:\.\d+)?)\s*\+/g, " ").trim();
    m = m.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!m) return "";
    if (MARKET_ALIASES[m]) return MARKET_ALIASES[m];
    const compact = m.replace(/_/g, "");
    if (MARKET_ALIASES[compact]) return MARKET_ALIASES[compact];
    if (/(?:points|pts).*(?:rebounds|reb).*(?:assists|ast)/.test(m)) return "PRA";
    if (/(?:points|pts).*(?:rebounds|reb)/.test(m)) return "PR";
    if (/(?:points|pts).*(?:assists|ast)/.test(m)) return "PA";
    if (/(?:rebounds|reb).*(?:assists|ast)/.test(m)) return "RA";
    if (/anytime.*(?:td|touchdown)|(?:atd)/.test(m)) return "ATD";
    if (/3.*(?:pt|pointer|three).*(?:made)?|threes/.test(m)) return "3PM";
    if (/passing.*(?:yard|yds)|pass_yds/.test(m)) return "PASS_YDS";
    if (/passing.*(?:td|touchdown)|pass_td/.test(m)) return "PASS_TD";
    if (/rushing.*(?:yard|yds)|rush_yds/.test(m)) return "RUSH_YDS";
    if (/receiving.*(?:yard|yds)|rec_yds/.test(m)) return "REC_YDS";
    if (/receptions?|^rec$/.test(m)) return "REC";
    if (/strikeouts?|^so$|^k$/.test(m)) return "SO";
    if (/shots?.*goal|^sog$/.test(m)) return "SOG";
    if (/total.*bases|^tb$/.test(m)) return "TB";
    if (/home.*runs?|^hr$/.test(m)) return "HR";
    if (/runs.*batted|^rbi/.test(m)) return "RBI";
    if (/points|pts/.test(m)) return "PTS";
    if (/rebounds?|rebs?|reb/.test(m)) return "REB";
    if (/assists?|ast/.test(m)) return "AST";
    if (/blocks?|blk/.test(m)) return "BLK";
    if (/steals?|stl/.test(m)) return "STL";
    if (/turnovers?|tov|^to$/.test(m)) return "TO";
    if (/saves?/.test(m)) return "SAVES";
    if (/hits?/.test(m)) return "HITS";
    return m.toUpperCase();
  }

  function lineKey(line) {
    const n = Number(line);
    if (!Number.isFinite(n)) return "0.5";
    return (Math.round(n * 2) / 2).toFixed(1);
  }

  function parseMilestoneLine(row) {
    // Prefer the displayed threshold ("15+" -> 15) over the half-line (14.5).
    const m = String((row && (row.lineDisplay || row.market)) || "").match(/(\d+(?:\.\d+)?)\s*\+/);
    if (m) return Number(m[1]);
    const raw = Number(row && row.line);
    if (Number.isFinite(raw) && raw > 0) return raw;
    return null;
  }

  const ONE_SIDED_SCORER_RE = /\b(?:first|last|anytime)\s+(?:goal\s*scor(?:er)?|goalscorer|td|touchdown(?:\s+scorer)?)\b/i;
  function isOneSidedScorerRow(row) {
    if (!row || typeof row !== "object") return false;
    const label = `${row.market || ""} ${row.lineDisplay || ""} ${row.selection || ""}`;
    if (!ONE_SIDED_SCORER_RE.test(label)) return false;
    return validPrice(row.overOdds) !== validPrice(row.underOdds);
  }
  function isMilestoneRow(row) {
    if (!row || typeof row !== "object") return false;
    const label = String(row.lineDisplay || row.market || "");
    const oddsType = String(row.oddsType || "").toLowerCase();
    return /\+\s*$/.test(String(row.lineDisplay || "").trim()) || /milestone/i.test(String(row.market || "")) || /^[A-Za-z].*\d+\+/.test(label) || oddsType === "goblin" || oddsType === "demon" || isOneSidedScorerRow(row);
  }
  function rowQuotedAtMs(row) {
    if (!row || typeof row !== "object") return null;
    const raw = row.quoteTs ?? row.sourceQuoteAt ?? row.oddsUpdatedAt ?? row.quotedAt;
    if (raw === null || raw === undefined || raw === "") return null;
    if (typeof raw === "number" && Number.isFinite(raw)) return raw <= 0 ? null : (raw < 1e12 ? raw * 1000 : raw);
    const s = String(raw).trim();
    if (!s) return null;
    if (/^\d{10,13}$/.test(s)) { const n = Number(s); return n < 1e12 ? n * 1000 : n; }
    const ms = Date.parse(s);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  function rowInjuryState(row) {
    if (!row || typeof row !== "object") return { out: false, doubtful: false, questionable: false };
    const s = String(row.injuryStatus || row.injury || row.playerStatus || "").toUpperCase();
    const out = row.isOut === true || /\b(OUT|IR|INJUR|SUSP|DNP|INACTIVE|SUSPENDED)\b/.test(s);
    const doubtful = !out && (row.isDoubtful === true || /DOUBT/.test(s));
    const questionable = !out && !doubtful && (row.isQuestionable === true || /\b(Q|GTD|QUEST|GAME[\s_-]*TIME|DAY[\s_-]*TO[\s_-]*DAY)\b/.test(s));
    return { out, doubtful, questionable };
  }

  function validPrice(v) {
    return v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v)) && Number(v) !== 0;
  }
  function implied(american) {
    const n = Number(american);
    if (!Number.isFinite(n) || n === 0) return null;
    return n > 0 ? 100 / (n + 100) : (-n) / (-n + 100);
  }
  function decimal(american) {
    const n = Number(american);
    if (!Number.isFinite(n) || n === 0) return null;
    return n > 0 ? 1 + n / 100 : 1 + 100 / Math.abs(n);
  }
  function isSharpBook(book) { return /pinnacle|sharp/i.test(String(book || "")); }
  function isPinnacleBook(book) { return /pinnacle/i.test(String(book || "")); }
  function shortBook(book) { const b = String(book || ""); if (/pinnacle/i.test(b)) return "Pin"; if (/draftkings/i.test(b)) return "DK"; if (/fanduel/i.test(b)) return "FD"; if (/caesars/i.test(b)) return "CZR"; if (/espn/i.test(b)) return "ESPN"; return b.slice(0, 8); }
  function rowBook(row) { return String(row && (row.sportsbook || row.book || row.source) || "ESPN BET"); }
  function rowQuotedAt(row) {
    const raw = Number(row && (row.quoteTs ?? row.sourceQuoteAt ?? row.oddsUpdatedAt ?? row.quotedAt ?? 0));
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw < 1e12 ? raw * 1000 : raw;
  }
  const PERIOD_TOKENS = ["FULL_GAME", "1Q", "2Q", "3Q", "4Q", "1H", "2H", "1P", "2P", "3P"];
  function parsePeriodToken(input) {
    let text = "";
    if (input && typeof input === "object") {
      text = [input.periodToken, input.period, input.market, input.marketName, input.lineDisplay, input.duration].filter(v => v !== null && v !== undefined).join(" ");
    } else {
      text = String(input === null || input === undefined ? "" : input);
    }
    const lower = String(text || "").toLowerCase();
    const direct = String(text || "").toUpperCase().match(/\b(FULL_GAME|1Q|2Q|3Q|4Q|1H|2H|1P|2P|3P)\b/);
    if (direct) return direct[1];
    // Quarters
    if (/\b(?:1st|first)\s+quarter\b|\b1q\b|\bq1\b/.test(lower)) return "1Q";
    if (/\b(?:2nd|second)\s+quarter\b|\b2q\b|\bq2\b/.test(lower)) return "2Q";
    if (/\b(?:3rd|third)\s+quarter\b|\b3q\b|\bq3\b/.test(lower)) return "3Q";
    if (/\b(?:4th|fourth)\s+quarter\b|\b4q\b|\bq4\b/.test(lower)) return "4Q";
    // Halves
    if (/\b(?:1st|first)\s+half\b|\b1h\b/.test(lower)) return "1H";
    if (/\b(?:2nd|second)\s+half\b|\b2h\b/.test(lower)) return "2H";
    // Periods (hockey)
    if (/\b(?:1st|first)\s+period\b|\b1p\b/.test(lower)) return "1P";
    if (/\b(?:2nd|second)\s+period\b|\b2p\b/.test(lower)) return "2P";
    if (/\b(?:3rd|third)\s+period\b|\b3p\b/.test(lower)) return "3P";
    return "FULL_GAME";
  }
  function eventIdOf(row) {
    return String(row && (row.eventId || row.espnEventId || row.gameId || row.eventKey || row.game || "") || "").trim();
  }
  function canonicalKeyOf(row, opts = {}) {
    let eventId = eventIdOf(row);
    if (opts.eventIdMap && eventIdMapHas(opts.eventIdMap, eventId)) eventId = opts.eventIdMap.get(eventId);
    const athleteId = row && (row.espnAthleteId || row.athleteId);
    const slug = normalizeAthlete(row && row.player);
    let athleteKey = athleteId ? `id:${athleteId}` : `name:${slug}`;
    if (!athleteId && opts.athleteAlias && slug) {
      const aliased = opts.athleteAlias.get(`${eventId}|${slug}`);
      if (aliased) athleteKey = aliased;
    }
    const market = canonicalMarket(row && row.market);
    const period = parsePeriodToken(row);
    const line = isMilestoneRow(row) ? parseMilestoneLine(row) : Number(row && row.line);
    return { canonicalKey: `${eventId}|${athleteKey}|${market}|${lineKey(line)}`, eventId, athleteKey, canonicalMarket: market, lineKey: lineKey(line), line: Number.isFinite(Number(line)) ? Number(line) : null, period };
  }
  function eventIdMapHas(map, key) { return map && typeof map.get === "function" && map.has(key); }

  function poissonCdf(k, mu) {
    if (k < 0) return 0;
    let term = Math.exp(-mu), sum = term;
    for (let i = 1; i <= k; i++) { term *= mu / i; sum += term; }
    return Math.min(1, sum);
  }
  function negBinCdf(k, mu, variance) {
    if (k < 0) return 0;
    const r = Math.max(0.05, (mu * mu) / Math.max(1e-9, variance - mu));
    const p = r / (r + mu), q = 1 - p;
    let logTerm = r * Math.log(p), sum = Math.exp(logTerm);
    for (let i = 1; i <= k; i++) { logTerm += Math.log(i + r - 1) - Math.log(i) + Math.log(q); sum += Math.exp(logTerm); }
    return Math.min(1, sum);
  }
  function normalCdf(z) {
    const x = Math.abs(z) / Math.SQRT2, t = 1 / (1 + 0.3275911 * x);
    const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    const erf = 1 - poly * Math.exp(-x * x);
    return z >= 0 ? 0.5 * (1 + erf) : 0.5 * (1 - erf);
  }
  function clampProb(p) { return Math.max(0.005, Math.min(0.995, Number.isFinite(p) ? p : 0.5)); }

  function ladderProbability(row, anchor, L) {
    const market = anchor.canonicalMarket || canonicalMarket(row.market);
    let mu = anchor.mu, n = anchor.n || 0, source = anchor.source || "consensus";
    let empirical = anchor.sd || null;
    if (!Number.isFinite(mu) || mu <= 0) {
      const vals = (Array.isArray(row.recentVals) ? row.recentVals : []).map(Number).filter(Number.isFinite);
      const season = Number(row.seasonAvg);
      const gp = Number(row.gamesPlayed || row.profile?.gamesPlayed || vals.length || 0);
      if (vals.length >= 5) {
        mu = vals.reduce((a, b) => a + b, 0) / vals.length; n = vals.length;
        const v = vals.reduce((s, x) => s + (x - mu) * (x - mu), 0) / Math.max(1, n - 1);
        empirical = Math.sqrt(Math.max(0, v)); source = `L${vals.length}`;
      } else if (Number.isFinite(season) && season > 0 && gp >= 5) {
        mu = season; n = gp; empirical = Number(row.sd) > 0 ? Number(row.sd) : null; source = `season avg ${season.toFixed(1)}`;
      }
    }
    if (!Number.isFinite(mu) || mu <= 0) return null;
    const cv = CV_PRIOR[market] || 0.42;
    const priorSd = Math.max(0.25, cv * mu);
    let sigma = priorSd;
    if (empirical && empirical > 0) {
      const w = Math.min(15, Math.max(0, n)) / 15;
      sigma = Math.sqrt(w * empirical * empirical + (1 - w) * priorSd * priorSd);
    }
    let prob, distribution;
    if (DISCRETE.has(market)) {
      const threshold = Math.ceil(L);
      const variance = empirical && n >= 3 ? Math.max(mu * 1.000001, empirical * empirical) : mu;
      const useNegBin = variance > mu * 1.15;
      distribution = useNegBin ? "NegBin" : "Poisson";
      prob = useNegBin ? 1 - negBinCdf(threshold - 1, mu, variance) : 1 - poissonCdf(threshold - 1, mu);
    } else {
      distribution = "Normal";
      const z = (L - 0.5 - mu) / Math.max(0.25, sigma);
      prob = 1 - normalCdf(z);
    }
    return { prob: clampProb(prob), mu, sigma, n, source, distribution, exchange: `Ladder (${source} avg ${mu.toFixed(1)}, n=${n || (empirical ? "—" : 0)})` };
  }

  function devig(pOver, pUnder) {
    const sum = pOver + pUnder;
    if (!(sum > 0)) return null;
    return { hold: sum, fairOver: pOver / sum, fairUnder: pUnder / sum };
  }

  function priceTieredProps(rows, options = {}) {
    const list = Array.isArray(rows) ? rows : [];
    const hidePinnacle = options.hidePinnacle === true || options.hidePinnacleOdds === true;
    const nowMs = Number(options.nowMs) || Date.now();
    const minEv = Number.isFinite(Number(options.minEvPct)) ? Number(options.minEvPct) : 1.5;
    const diag = options.diagnostics && typeof options.diagnostics === "object" ? options.diagnostics : null;
    const stats = { normalized: 0, eventMatched: 0, priced: 0, blocked: 0, hiddenPinnacle: 0, quarantined: 0, quarantineReasons: {}, tierCounts: { DIRECT_2SIDED: 0, SYNTHETIC_2SIDED: 0, SHARP_ANCHORED: 0, LADDER_MODEL: 0 }, blockedByReason: {}, playableOver: 0, playableUnder: 0, leansOver: 0, leansUnder: 0, pinnacleFunnel: { pinPropsTotal: 0, pinEventMatched: 0, pinAthleteMatched: 0, pinMarketMatched: 0, anchoredCount: 0, syntheticCount: 0 } };
    const pin = stats.pinnacleFunnel;

    // Helper: extract canonical team pair + league + start time from a row.
    function _rowTeams(r) {
      let home = r.homeTeam || r.home || r.homeTeamName || r.home_name;
      let away = r.awayTeam || r.away || r.awayTeamName || r.away_name;
      const matchup = String(r.matchup || r.game || r.eventName || r.event || "");
      if ((!home || !away) && matchup) {
        const m = matchup.match(/^(.+?)\s*(?:@|vs\.?|at|v\.?)\s*(.+)$/i);
        if (m) { if (!away) away = m[1].trim(); if (!home) home = m[2].trim(); }
      }
      return { home: canonicalTeamName(home), away: canonicalTeamName(away) };
    }
    function _rowLeague(r) { return String(r.league || r.sport || "").toLowerCase().trim(); }
    function _rowStartMs(r) {
      const v = r.startTimestamp || r.startMs || r.gameTime || r.dateIso || r.date || r.startTimeUTC || r.startTime;
      const n = Number(v);
      if (Number.isFinite(n)) return n < 1e12 ? n * 1000 : n;
      const parsed = Date.parse(v);
      return Number.isFinite(parsed) ? parsed : 0;
    }

    // Alias maps so Pinnacle (no ESPN athlete id) rows match Worker/ESPN rows
    // on eventId + athlete name slug + base market.
    const eventIdMap = new Map();
    const athleteAlias = new Map();
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      const direct = String(row.eventId || row.espnEventId || "").trim();
      const gid = String(row.gameId || row.eventKey || row.game || "").trim();
      if (direct && gid && direct !== gid) eventIdMap.set(gid, direct);
    }
    // Team/time-based event join: map Pinnacle event ids to the matching
    // non-Pinnacle (ESPN/Worker) event id within a +/-18h UTC window.
    const poolEventRecords = [];
    for (const row of list) {
      if (!row || typeof row !== "object" || isPinnacleBook(rowBook(row))) continue;
      const { home, away } = _rowTeams(row);
      if (!home || !away) continue;
      const league = _rowLeague(row);
      const startMs = _rowStartMs(row);
      const eid = String(row.eventId || row.espnEventId || row.gameId || row.eventKey || row.game || "").trim();
      poolEventRecords.push({ eventId: eid, league, teamsKey: [home, away].sort().join("|"), startMs });
    }
    for (const row of list) {
      if (!row || typeof row !== "object" || !isPinnacleBook(rowBook(row))) continue;
      const pinEid = String(row.eventId || row.espnEventId || row.gameId || row.eventKey || row.game || "").trim();
      if (!pinEid) continue;
      const { home, away } = _rowTeams(row);
      if (!home || !away) continue;
      const league = _rowLeague(row);
      const startMs = _rowStartMs(row);
      const teamsKey = [home, away].sort().join("|");
      const WINDOW = 18 * 60 * 60 * 1000;
      let best = null, bestDiff = Infinity;
      for (const pe of poolEventRecords) {
        if (pe.teamsKey !== teamsKey) continue;
        if (league && pe.league && league !== pe.league) continue;
        const diff = Math.abs((pe.startMs || 0) - (startMs || 0));
        if (diff <= WINDOW && diff < bestDiff) { bestDiff = diff; best = pe; }
      }
      if (best && best.eventId && best.eventId !== pinEid) eventIdMap.set(pinEid, best.eventId);
    }
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      const aid = row.espnAthleteId || row.athleteId;
      const slug = normalizeAthlete(row.player);
      if (!aid || !slug) continue;
      let ev = eventIdOf(row);
      if (eventIdMap.has(ev)) ev = eventIdMap.get(ev);
      athleteAlias.set(`${ev}|${slug}`, `id:${aid}`);
    }
    // First-initial + last-name fallback when unique on that event's roster.
    const byEventLast = new Map();
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      const aid = row.espnAthleteId || row.athleteId;
      const slug = normalizeAthlete(row.player);
      if (!aid || !slug) continue;
      let ev = eventIdOf(row);
      if (eventIdMap.has(ev)) ev = eventIdMap.get(ev);
      const parts = slug.split("-");
      const last = parts.length ? parts[parts.length - 1] : slug;
      const firstInitial = slug.charAt(0);
      const key = `${ev}|${last}`;
      if (!byEventLast.has(key)) byEventLast.set(key, new Map());
      const m = byEventLast.get(key);
      if (!m.has(slug)) m.set(slug, `id:${aid}`);
    }
    for (const [key, m] of byEventLast.entries()) {
      if (m.size !== 1) continue;
      const [slug, aid] = [...m.entries()][0];
      const ev = key.split("|")[0];
      const last = key.split("|").slice(1).join("|");
      const firstInitial = slug.charAt(0);
      // map first-initial + last-name variant (same slug already mapped; add initial form)
      athleteAlias.set(`${ev}|${firstInitial}-${last}`, aid);
    }
    const keyOpts = { eventIdMap, athleteAlias };

    // Pinnacle match funnel against the non-Pinnacle prop pool.
    const poolEvents = new Set(), poolAthletes = new Set(), poolMarkets = new Set();
    for (const row of list) {
      if (!row || typeof row !== "object" || isPinnacleBook(rowBook(row))) continue;
      const k = canonicalKeyOf(row, keyOpts);
      poolEvents.add(k.eventId);
      poolAthletes.add(`${k.eventId}|${k.athleteKey}`);
      poolMarkets.add(`${k.eventId}|${k.athleteKey}|${k.canonicalMarket}`);
    }
    for (const row of list) {
      if (!row || typeof row !== "object" || !isPinnacleBook(rowBook(row))) continue;
      const k = canonicalKeyOf(row, keyOpts);
      pin.pinPropsTotal++;
      if (poolEvents.has(k.eventId)) pin.pinEventMatched++;
      if (poolAthletes.has(`${k.eventId}|${k.athleteKey}`)) pin.pinAthleteMatched++;
      if (poolMarkets.has(`${k.eventId}|${k.athleteKey}|${k.canonicalMarket}`)) pin.pinMarketMatched++;
    }

    // Build canonical groups from every row quote.
    const groups = new Map();
    const addQuote = (key, side, quote) => {
      if (!groups.has(key)) groups.set(key, { key, rows: [], over: [], under: [], meta: quote.meta });
      const g = groups.get(key);
      g[side].push(quote);
    };
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      stats.normalized++;
      if (eventIdOf(row)) stats.eventMatched++;
      const book = rowBook(row);
      // Hide Pinnacle removes only Pinnacle legs/quotes. Other books stay priced from retail quotes.
      if (hidePinnacle && isPinnacleBook(book)) continue;
      const k = canonicalKeyOf(row, keyOpts);
      if (!k.canonicalKey.startsWith("|") && !k.eventId && !normalizeAthlete(row.player)) continue;
      if (!groups.has(k.canonicalKey)) groups.set(k.canonicalKey, { key: k.canonicalKey, rows: [], over: [], under: [], meta: k });
      const g = groups.get(k.canonicalKey);
      g.rows.push(row);
      const quotedAt = rowQuotedAt(row);
      const meta = { ...k, league: row.league || "", athleteId: row.espnAthleteId || row.athleteId || null, athleteName: row.player || "", market: row.market || "", rawLine: k.line, period: k.period || "FULL_GAME", isMilestone: isMilestoneRow(row) };
      if (k.athleteKey.startsWith("id:") && !meta.athleteId) meta.athleteId = k.athleteKey.slice(3);
      if (validPrice(row.overOdds)) {
        const imp = implied(row.overOdds);
        if (imp !== null) addQuote(k.canonicalKey, "over", { row, book, isSharp: isSharpBook(book), odds: Number(row.overOdds), decimal: decimal(row.overOdds), implied: imp, quotedAt, isFresh: quotedAt !== null && nowMs - quotedAt <= 30 * 60000, meta, side: "OVER" });
      }
      if (validPrice(row.underOdds)) {
        const imp = implied(row.underOdds);
        if (imp !== null) addQuote(k.canonicalKey, "under", { row, book, isSharp: isSharpBook(book), odds: Number(row.underOdds), decimal: decimal(row.underOdds), implied: imp, quotedAt, isFresh: quotedAt !== null && nowMs - quotedAt <= 30 * 60000, meta, side: "UNDER" });
      }
    }

    const byFreshSharp = (a, b) => ((b.isSharp ? 1 : 0) - (a.isSharp ? 1 : 0)) || ((b.isFresh ? 1 : 0) - (a.isFresh ? 1 : 0)) || ((b.quotedAt || 0) - (a.quotedAt || 0));
    const latestPerBook = (quotes) => {
      const m = new Map();
      for (const q of quotes) {
        const prev = m.get(q.book);
        if (!prev || (q.quotedAt || 0) >= (prev.quotedAt || 0)) m.set(q.book, q);
      }
      return Array.from(m.values());
    };

    // First pass: two-sided groups (direct + synthetic + sharp anchor) and anchor map for ladder.
    const anchorByPlayerMarket = new Map();
    const groupPlans = new Map();
    // Price two-sided groups first so milestone ladder anchors exist regardless of row order.
    const orderedGroups = Array.from(groups.values()).sort((a, b) => Number(a.rows.some(isMilestoneRow)) - Number(b.rows.some(isMilestoneRow)));
    for (const g of orderedGroups) {
      const overs = latestPerBook(g.over), unders = latestPerBook(g.under);
      let tier = null, plan = {};
      const hasRetailQuote = overs.concat(unders).some(q => !q.isSharp);
      // SHARP_ANCHORED: Pinnacle two-sided fair prices one-sided retail quotes.
      let sharp = null;
      if (!hidePinnacle && hasRetailQuote) {
        const pinO = latestPerBook(g.over.filter(q => isSharpBook(q.book)));
        const pinU = latestPerBook(g.under.filter(q => isSharpBook(q.book)));
        for (const o of pinO) {
          const u = pinU.find(x => x.book === o.book);
          if (!u) continue;
          const dv = devig(o.implied, u.implied);
          if (dv && dv.hold >= 0.95 && dv.hold <= 1.15) { sharp = { o, u, ...dv }; break; }
        }
      }
      const retailBothAtKey = overs.some(o => !o.isSharp && unders.some(u => u.book === o.book));
      // DIRECT_2SIDED: a retail (or sole) book posts both sides. Pinnacle two-sided + retail one-sided is SHARP_ANCHORED.
      let bestDirect = null;
      for (const o of overs) {
        if (o.isSharp && hasRetailQuote && !retailBothAtKey) continue;
        const u = unders.find(x => x.book === o.book);
        if (!u) continue;
        const dv = devig(o.implied, u.implied);
        if (!dv || dv.hold < 0.95 || dv.hold > 1.15) continue;
        const cand = { book: o.book, o, u, ...dv };
        if (!bestDirect || (!isSharpBook(cand.book) && isSharpBook(bestDirect.book)) || ((cand.o.quotedAt || 0) > (bestDirect.o.quotedAt || 0))) bestDirect = cand;
      }
      if (bestDirect) {
        tier = "DIRECT_2SIDED";
        plan = { fairOver: bestDirect.fairOver, fairUnder: bestDirect.fairUnder, hold: bestDirect.hold, legs: `DIRECT: ${bestDirect.book} O/U`, sourceBooks: [bestDirect.book], anchorQuotedAt: bestDirect.o.quotedAt ?? null };
      } else if (sharp) {
        tier = "SHARP_ANCHORED";
        plan = { fairOver: sharp.fairOver, fairUnder: sharp.fairUnder, hold: sharp.hold, legs: `SHARP: ${sharp.o.book} ${sharp.fairOver.toFixed(3)} fair`, anchorBook: sharp.o.book, sourceBooks: [sharp.o.book], anchorQuotedAt: sharp.o.quotedAt ?? null };
      } else {
        // SYNTHETIC_2SIDED: different books for OVER and UNDER, freshest sharp then retail.
        let bestSyn = null;
        const oList = overs.slice().sort(byFreshSharp), uList = unders.slice().sort(byFreshSharp);
        for (const o of oList) {
          for (const u of uList) {
            if (o.book === u.book) continue;
            const dv = devig(o.implied, u.implied);
            if (!dv || dv.hold < 0.95 || dv.hold > 1.15) continue;
            const cand = { o, u, ...dv };
            if (!bestSyn) bestSyn = cand;
            if (o.isSharp && u.isSharp) { bestSyn = cand; break; }
          }
          if (bestSyn && bestSyn.o.isSharp && bestSyn.u.isSharp) break;
        }
        if (bestSyn) {
          tier = "SYNTHETIC_2SIDED";
          plan = { fairOver: bestSyn.fairOver, fairUnder: bestSyn.fairUnder, hold: bestSyn.hold, legs: `SYNTHETIC: ${bestSyn.o.book} O / ${bestSyn.u.book} U`, sourceBooks: [bestSyn.o.book, bestSyn.u.book], anchorQuotedAt: Math.max(bestSyn.o.quotedAt || 0, bestSyn.u.quotedAt || 0) || null };
        }
      }
      if (!tier) {
        const isMilestone = g.rows.some(isMilestoneRow);
        if (isMilestone) {
          const milestoneRow = g.rows.find(isMilestoneRow);
          const L = parseMilestoneLine(milestoneRow) || g.meta.line;
          const baseMarket = g.meta.canonicalMarket;
          const period = parsePeriodToken(milestoneRow);
          const pmKey = `${g.meta.eventId}|${g.meta.athleteKey}|${baseMarket}|${period}`;
          const anchors = (anchorByPlayerMarket.get(pmKey) || []).filter(a => a.side === "TWO_SIDED" && a.market === baseMarket && a.period === period && Number.isFinite(a.line));
          const anchor = anchors.length ? anchors.slice().sort((a, b) => Math.abs(a.line - L) - Math.abs(b.line - L))[0] : null;
          if (anchor && anchor.market === baseMarket && anchor.period === period) {
            const lp = ladderProbability(milestoneRow, { ...anchor, mu: anchor.mu ?? anchor.line, canonicalMarket: baseMarket }, L);
            if (lp) {
              const anchorLeg = Number.isFinite(anchor.line) ? `Ladder (${shortBook(anchor.book)} ${anchor.line} O/U)` : lp.exchange;
              tier = "LADDER_MODEL";
              plan = { fairOver: lp.prob, fairUnder: 1 - lp.prob, mu: lp.mu, sigma: lp.sigma, n: lp.n, legs: anchorLeg, anchorSource: anchor.book, sampleN: lp.n, distribution: lp.distribution, anchorKey: pmKey, anchorLine: anchor.line, anchorMarket: anchor.market, anchorBook: anchor.book, anchorSide: "TWO_SIDED", anchorPeriod: period, period, anchorQuotedAt: anchor.quotedAt ?? null, milestoneLine: L, milestoneBaseMarket: baseMarket };
            }
          } else if (period !== "FULL_GAME") {
            // No same-period anchor or period-specific game-log stat: quarantine.
            tier = "LADDER_MODEL";
            plan = { fairOver: null, fairUnder: null, mu: null, sigma: null, n: 0, legs: `No same-period anchor (${period})`, anchorSource: "none", sampleN: 0, distribution: null, anchorKey: pmKey, anchorLine: null, anchorMarket: baseMarket, anchorBook: null, anchorSide: "NO_SAME_PERIOD_ANCHOR", anchorPeriod: period, anchorQuotedAt: null, milestoneLine: L, milestoneBaseMarket: baseMarket, period };
          } else {
            const lp = ladderProbability(milestoneRow, { canonicalMarket: baseMarket }, L);
            if (lp) {
              tier = "LADDER_MODEL";
              plan = { fairOver: lp.prob, fairUnder: 1 - lp.prob, mu: lp.mu, sigma: lp.sigma, n: lp.n, legs: lp.exchange, anchorSource: "game-log", sampleN: lp.n, distribution: lp.distribution, anchorKey: pmKey, anchorLine: null, anchorMarket: baseMarket, anchorBook: "game-log", anchorSide: "MODEL_ONLY", anchorPeriod: period, period, anchorQuotedAt: null, milestoneLine: L, milestoneBaseMarket: baseMarket };
            }
          }
        }
      }
      groupPlans.set(g.key, { tier, plan, meta: g.meta });
      // Record two-sided consensus anchors for milestone ladder groups.
      if (plan.fairOver !== undefined && (tier === "DIRECT_2SIDED" || tier === "SYNTHETIC_2SIDED" || tier === "SHARP_ANCHORED")) {
        const meta = g.meta;
        const __anchorRow = (Array.isArray(g.rows) ? g.rows.find(r => validPrice(r && r.overOdds) && validPrice(r && r.underOdds)) : null) || (g.rows && g.rows[0]) || meta;
        const anchorPeriod = parsePeriodToken(__anchorRow);
        const pmKey = `${meta.eventId}|${meta.athleteKey}|${meta.canonicalMarket}|${anchorPeriod}`;
        if (!anchorByPlayerMarket.has(pmKey)) anchorByPlayerMarket.set(pmKey, []);
        anchorByPlayerMarket.get(pmKey).push({ market: meta.canonicalMarket, line: meta.line, side: "TWO_SIDED", period: anchorPeriod, fairOver: plan.fairOver, fairUnder: plan.fairUnder, hold: plan.hold, mu: null, sd: null, n: 0, quotedAt: plan.anchorQuotedAt ?? null, source: plan.sourceBooks && plan.sourceBooks[0] ? plan.sourceBooks[0] : "consensus", book: plan.sourceBooks && plan.sourceBooks[0] ? plan.sourceBooks[0] : "consensus" });
      }
    }

    // Second pass: annotate rows.
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      const book = rowBook(row);
      const k = canonicalKeyOf(row, keyOpts);
      const g = groups.get(k.canonicalKey);
      const gp = groupPlans.get(k.canonicalKey);
      Object.assign(row, {
        canonicalKey: k.canonicalKey, eventId: k.eventId, athleteKey: k.athleteKey, athleteName: row.player || "",
        canonicalMarket: k.canonicalMarket, lineKey: k.lineKey, period: k.period, isMilestone: isMilestoneRow(row),
        anchorKey: `${k.eventId}|${k.athleteKey}|${k.canonicalMarket}|${k.period || "FULL_GAME"}`,
        isSharp: isSharpBook(book), quotedAt: rowQuotedAt(row), book
      });
      if (!row.quotedAt) row.quoteTimestampMissing = true;
      if (hidePinnacle && isPinnacleBook(book)) {
        row.propTier = null; row.tierHidden = true; row.tierPlayable = false; row.tierBlocked = false; row.tierBlockReason = null;
        stats.hiddenPinnacle++;
        continue;
      }
      row.tierHidden = false;
      const _injState = rowInjuryState(row);
      if (_injState.out || _injState.doubtful) {
        row.propTier = null; row.tierPlayable = false; row.tierBlocked = true; row.tierBlockReason = "BLOCKED_INJURED";
        row.primaryBlockReason = "BLOCKED_INJURED"; row.signal = "PASS"; row.sideLean = null; row.paperLean = null; row.paperBlocked = true; row.propKelly = 0;
        row.playRec = _injState.out ? "OUT / SKIP" : "WATCH (doubtful)";
        stats.blocked++;
        stats.blockedByReason.BLOCKED_INJURED = (stats.blockedByReason.BLOCKED_INJURED || 0) + 1;
        continue;
      }

      if (!gp || !gp.tier) {
        row.propTier = null;
        row.tierPlayable = false;
        row.tierBlocked = true;
        if (row.isMilestone) { row.tierBlockReason = "ONE_SIDED_MILESTONE"; row.playRec = "SKIP (one-sided alt)"; row.signal = "PASS"; row.sideLean = null; row.paperLean = null; row.paperBlocked = true; row.propKelly = 0; row.primaryBlockReason = "ONE_SIDED_MILESTONE"; }
        else if (row.missingComboComponent === true) { row.tierBlockReason = "MISSING_COMBO_COMPONENT"; row.primaryBlockReason = "MISSING_COMBO_COMPONENT"; row.signal = "PASS"; row.paperLean = null; row.paperBlocked = true; row.propKelly = 0; row.playRec = "MISSING MODEL DATA"; }
        else if (!validPrice(row.overOdds) || !validPrice(row.underOdds)) row.tierBlockReason = "NO_TWO_SIDED_PRICE";
        else row.tierBlockReason = row.missingModelData ? "MISSING_MODEL_DATA" : "NO_EDGE_PASS";
        stats.blocked++;
        stats.blockedByReason[row.tierBlockReason] = (stats.blockedByReason[row.tierBlockReason] || 0) + 1;
        continue;
      }
      const plan = gp.plan;
      const tier = gp.tier;
      // Milestone ladder EV must use the exact milestone row's own retail odds.
      let decOver, decUnder;
      if (tier === "LADDER_MODEL") {
        decOver = validPrice(row.overOdds) ? decimal(row.overOdds) : null;
        decUnder = validPrice(row.underOdds) ? decimal(row.underOdds) : null;
      } else {
        const overQ = g && g.over.find(q => q.book === book);
        const underQ = g && g.under.find(q => q.book === book);
        decOver = overQ ? overQ.decimal : (validPrice(row.overOdds) ? decimal(row.overOdds) : null);
        decUnder = underQ ? underQ.decimal : (validPrice(row.underOdds) ? decimal(row.underOdds) : null);
      }
      const evOver = decOver && plan.fairOver !== undefined ? (plan.fairOver * decOver - 1) * 100 : null;
      const evUnder = decUnder && plan.fairUnder !== undefined ? (plan.fairUnder * decUnder - 1) * 100 : null;
      const hasO = validPrice(row.overOdds), hasU = validPrice(row.underOdds);
      let side = null;
      if (hasO && hasU) side = (evOver ?? -999) >= (evUnder ?? -999) ? "OVER" : "UNDER";
      else if (hasO) side = "OVER";
      else if (hasU) side = "UNDER";
      const sideFair = side === "UNDER" ? plan.fairUnder : plan.fairOver;
      const sideEv = side === "OVER" ? evOver : (side === "UNDER" ? evUnder : null);
      const impSideProb = side === "UNDER" ? implied(row.underOdds) : implied(row.overOdds);
      row.impliedProb = Number.isFinite(impSideProb) ? Number(impSideProb.toFixed(4)) : null;
      row.period = k.period || "FULL_GAME";
      if (!row.anchorPeriod) row.anchorPeriod = row.period;

      if (tier === "LADDER_MODEL") {
        const baseMarket = k.canonicalMarket;
        const mLine = Number.isFinite(Number(plan.milestoneLine)) ? Number(plan.milestoneLine) : parseMilestoneLine(row);
        const anchorMarket = plan.anchorMarket || baseMarket;
                  Object.assign(row, {
            anchorKey: `${k.eventId}|${k.athleteKey}|${anchorMarket}|${k.period || "FULL_GAME"}`, anchorMarket,
          anchorLine: plan.anchorLine ?? null, anchorBook: plan.anchorBook || plan.anchorSource || null,
          anchorSide: plan.anchorSide || "MODEL_ONLY", milestoneLine: mLine, milestoneBaseMarket: baseMarket,
          milestoneOdds: side === "UNDER" ? row.underOdds : row.overOdds, distribution: plan.distribution || null,
          fairProb: Number.isFinite(sideFair) ? Number(sideFair.toFixed(4)) : null
        });
        const qReasons = [];
        const rowPeriod = k.period || plan.period || parsePeriodToken(row);
        if (String(anchorMarket) !== baseMarket) qReasons.push("anchor_market_mismatch");
        if (rowPeriod !== "FULL_GAME" && (plan.anchorLine === null || plan.anchorLine === undefined || plan.anchorSide !== "TWO_SIDED")) qReasons.push("no_same_period_anchor");
        const evFrac = Number.isFinite(sideEv) ? sideEv / 100 : null;
        if (evFrac === null || Math.abs(evFrac) > QUARANTINE_MAX_ABS_EV) qReasons.push("ev_out_of_range");
        const impSide = side === "UNDER" ? implied(row.underOdds) : implied(row.overOdds);
        if (impSide === null || !Number.isFinite(sideFair) || Math.abs(impSide - sideFair) > QUARANTINE_MAX_IMPLIED_GAP) qReasons.push("implied_tail_gap");
        const qAt = rowQuotedAt(row);
        if (qAt === null) qReasons.push("quote_ts_missing");
        else if (qAt - nowMs > ANCHOR_FUTURE_SKEW_MS) qReasons.push("quote_ts_future");
        else if (nowMs - qAt > ANCHOR_STALE_MS) qReasons.push("quote_ts_stale");
        if (plan.anchorQuotedAt) {
          const aq = Number(plan.anchorQuotedAt);
          if (aq - nowMs > ANCHOR_FUTURE_SKEW_MS) qReasons.push("anchor_quote_ts_future");
          else if (nowMs - aq > ANCHOR_STALE_MS) qReasons.push("anchor_quote_ts_stale");
        }
        if (qReasons.length) {
          stats.quarantined++;
          stats.blocked++;
          stats.blockedByReason.ANCHOR_CHECK_REQUIRED = (stats.blockedByReason.ANCHOR_CHECK_REQUIRED || 0) + 1;
          for (const reason of qReasons) stats.quarantineReasons[reason] = (stats.quarantineReasons[reason] || 0) + 1;
          Object.assign(row, {
            propTier: "LADDER_MODEL", tierPlayable: false, tierBlocked: true, tierHidden: false, tierBlockReason: "ANCHOR_CHECK_REQUIRED",
            tierLegs: plan.legs, tierAnchorSource: plan.anchorSource || null, tierSampleN: plan.sampleN || 0,
            tierFairOverProb: plan.fairOver, tierFairUnderProb: plan.fairUnder, tierFairProb: sideFair, tierSide: side,
            tierEvPct: null, tierAuditEvPct: Number.isFinite(sideEv) ? Number(sideEv.toFixed(2)) : null,
            tierMu: plan.mu ?? null, tierSigma: plan.sigma ?? null, fairOverProb: plan.fairOver, fairUnderProb: plan.fairUnder,
            tierAnchorCheck: { ok: false, reasons: qReasons, checkedAt: nowMs },
            signal: "PASS", sideLean: null, paperLean: null, paperBlocked: true, playRec: null,
            primaryBlockReason: "ANCHOR_CHECK_REQUIRED", blockReasons: plan.anchorSide === "NO_SAME_PERIOD_ANCHOR" ? ["Anchor check required", "No same-period anchor"] : ["Anchor check required"], blockReason: "Anchor check required",
            evPct: null, propKelly: 0, playable: false
          });
          continue;
        }
        row.tierAnchorCheck = { ok: true, reasons: [], checkedAt: nowMs };
      }

      stats.priced++;
      if (stats.tierCounts[tier] !== undefined) stats.tierCounts[tier]++;
      Object.assign(row, {
        propTier: tier, tierPlayable: true, tierBlocked: false, tierHidden: false, tierBlockReason: null,
        tierFairOverProb: plan.fairOver, tierFairUnderProb: plan.fairUnder, tierHoldPct: Number(((Number(plan.hold) || 1) * 100).toFixed(1)),
        tierLegs: plan.legs, tierAnchorSource: plan.anchorSource || (plan.sourceBooks && plan.sourceBooks[0]) || null,
        tierSampleN: plan.sampleN || 0, tierSide: side, tierFairProb: sideFair, tierEvPct: Number.isFinite(sideEv) ? Number(sideEv.toFixed(2)) : null,
        tierMu: plan.mu ?? null, tierSigma: plan.sigma ?? null, fairOverProb: plan.fairOver, fairUnderProb: plan.fairUnder,
        anchorSide: tier === "LADDER_MODEL" ? (row.anchorSide || plan.anchorSide || "MODEL_ONLY") : "TWO_SIDED",
        anchorPeriod: row.anchorPeriod || row.period || "FULL_GAME"
      });
      if (plan.hold !== undefined) row.tierHoldPct = Number((plan.hold * 100).toFixed(1));
      if (tier === "LADDER_MODEL") {
        if (!row.benchmarkTag) row.benchmarkTag = `LADDER: ${plan.legs}`;
        if (Number.isFinite(sideEv)) row.evPct = Number(sideEv.toFixed(1));
        if (Number.isFinite(sideFair)) { row.chosenProb = Number(sideFair.toFixed(4)); }
        // Mkt Fair must reflect the actual vig-removed market implied probability
        // (the milestone's own retail odds), not a copy of the model probability.
        if (Number.isFinite(row.impliedProb)) { row.marketFairProb = Number(row.impliedProb.toFixed(4)); }
        else if (Number.isFinite(sideFair)) { row.marketFairProb = Number(sideFair.toFixed(4)); }
        if (plan.mu !== undefined) { row.projection = Number(plan.mu.toFixed(2)); row.dist = "LADDER_MODEL"; row.pricingMethod = "LADDER_MODEL"; }
        if (row.signal !== "OVER" && row.signal !== "UNDER") { if (side && Number.isFinite(sideEv) && sideEv >= minEv) { row.signal = side; row.playRec = `PLAY ${side}`; row.primaryBlockReason = null; row.blockReasons = []; row.paperBlocked = false; } else { row.sideLean = side; row.paperLean = side; if (!row.signal) row.signal = "PASS"; } }
      }
      // Market-consensus fallback for props with no separate model projection.
      const needsBenchmark = row.missingComboComponent !== true && (row.missingModelData === true || row.marketPrior === true || row.modelSource === "NONE" || row.modelSource === "MARKET_PRIOR" || row.baselineSource === "MARKET_PRIOR" || row.hasModelProjection === false);
      if (needsBenchmark && side && Number.isFinite(sideFair)) {
        row.missingModelData = false;
        row.hasModelProjection = true;
        row.benchmarkTag = tier === "LADDER_MODEL" ? `LADDER: ${plan.legs}` : "BENCHMARK: market-consensus";
        row.chosenProb = Number(sideFair.toFixed(4));
        row.blendedOver = Number(plan.fairOver.toFixed(4));
        row.blendedUnder = Number(plan.fairUnder.toFixed(4));
        row.marketFairProb = Number(sideFair.toFixed(4));
        row.evPct = Number.isFinite(sideEv) ? Number(sideEv.toFixed(1)) : null;
        row.blockReasons = (Array.isArray(row.blockReasons) ? row.blockReasons : []).filter(r => !/missing model|no two-sided|one-sided/i.test(String(r)));
        row.blockReason = row.blockReasons[0] || null;
        if (tier === "LADDER_MODEL" && plan.mu !== undefined) {
          row.projection = Number(plan.mu.toFixed(2)); row.dist = "LADDER_MODEL"; row.pricingMethod = "LADDER_MODEL";
        }
        if (Number.isFinite(sideEv) && sideEv >= minEv) {
          row.signal = side; row.sideLean = side; row.paperLean = side; row.paperBlocked = false;
          row.playRec = `PLAY ${side}`; row.primaryBlockReason = null; row.evPct = Number(sideEv.toFixed(1));
        } else {
          row.sideLean = side; row.paperLean = side; row.signal = "PASS"; row.primaryBlockReason = tier === "LADDER_MODEL" ? "NO_EDGE_PASS" : "NO_EDGE_PASS";
        }
      } else if (row.signal !== "OVER" && row.signal !== "UNDER" && (tier === "SYNTHETIC_2SIDED" || tier === "SHARP_ANCHORED" || tier === "LADDER_MODEL")) {
        if (side && Number.isFinite(sideEv) && sideEv >= minEv) {
          row.signal = side; row.sideLean = side; row.paperLean = side; row.paperBlocked = false;
          row.playRec = `PLAY ${side}`; row.primaryBlockReason = null; row.evPct = Number(sideEv.toFixed(1));
          row.chosenProb = Number(sideFair.toFixed(4)); row.blockReasons = [];
        } else if (side && !row.sideLean) { row.sideLean = side; row.paperLean = side; }
      }
      if (tier === "DIRECT_2SIDED" && row.signal !== "OVER" && row.signal !== "UNDER") {
        if (!row.sideLean) row.sideLean = side;
        if (!row.paperLean) row.paperLean = side;
      }
      // Worker responses can omit modelRawProb; restore the Model probability for
      // the chosen side from the raw over/under probabilities, or use the
      // benchmark market-consensus probability when no model side exists.
      if (row.modelRawProb === undefined || row.modelRawProb === null) {
        const modelSide = row.signal === "OVER" || row.signal === "UNDER" ? row.signal : (row.sideLean === "OVER" || row.sideLean === "UNDER" ? row.sideLean : null);
        let modelRaw = null;
        if (modelSide === "OVER" && Number.isFinite(Number(row.pOverRaw))) modelRaw = Number(row.pOverRaw);
        else if (modelSide === "UNDER" && Number.isFinite(Number(row.pUnderRaw))) modelRaw = Number(row.pUnderRaw);
        if (modelRaw === null && Number.isFinite(Number(row.chosenProb))) modelRaw = Number(row.chosenProb);
        if (modelRaw !== null) row.modelRawProb = Number(Math.max(0, Math.min(1, modelRaw)).toFixed(6));
      }
      row.playable = Boolean(row.tierPlayable || row.signal === "OVER" || row.signal === "UNDER");
      if (side === "OVER") stats.playableOver++; else if (side === "UNDER") stats.playableUnder++;
      if (side === "OVER" && row.signal !== "OVER") stats.leansOver++; else if (side === "UNDER" && row.signal !== "UNDER") stats.leansUnder++;
    }
    // Final fail-closed guard: pricing promotion must never revive rows that are
    // injured, missing a combo component, stale/future quoted, one-sided
    // milestone/scorer, or only QUESTIONABLE/GTD. Keep this cutoff in sync with
    // PROP_STALE_QUOTE_MAX_MIN in engine-props.js and stats-utils.js.
    const STALE_QUOTE_MAX_MIN = 120;
    const _blockFinal = (row, reason, playRec) => {
      row.tierPlayable = false; row.tierBlocked = true; row.tierBlockReason = reason; row.primaryBlockReason = reason;
      row.signal = "PASS"; row.sideLean = null; row.paperLean = null; row.paperBlocked = true; row.propKelly = 0; row.playable = false;
      if (playRec !== undefined) row.playRec = playRec;
      if (reason !== "NO_EDGE_PASS") row.evPct = null;
    };
    for (const row of list) {
      if (!row || typeof row !== "object" || row.tierHidden === true) continue;
      const ins = rowInjuryState(row);
      const qAt = rowQuotedAtMs(row);
      const futureQuote = qAt !== null && (qAt - nowMs) > 60 * 1000;
      const quoteAgeMin = qAt !== null ? (nowMs - qAt) / 60000 : null;
      const staleQuote = row.staleQuoteBlocked === true || (quoteAgeMin !== null && quoteAgeMin > STALE_QUOTE_MAX_MIN);
      const scorer = isOneSidedScorerRow(row);
      const weakOneSidedMilestone = (row.isMilestone === true || isMilestoneRow(row)) && (scorer || row.weakSingleBook === true || row.weakStaleQuote === true || futureQuote || row.hasSharpAnchor === false || (row.propBookCount !== undefined && Number(row.propBookCount) < 2));
      if (row.skippedOneSided === true || scorer || weakOneSidedMilestone) {
        _blockFinal(row, "ONE_SIDED_MILESTONE", "SKIP (one-sided alt)");
        row.skippedOneSided = true;
        continue;
      }
      if (ins.out || ins.doubtful) { _blockFinal(row, "BLOCKED_INJURED", ins.out ? "OUT / SKIP" : "WATCH (doubtful)"); continue; }
      if (row.missingComboComponent === true) { _blockFinal(row, "MISSING_COMBO_COMPONENT", "MISSING MODEL DATA"); row.missingModelData = true; continue; }
      if (futureQuote) { _blockFinal(row, "STALE_OR_FUTURE_QUOTE", "STALE (future quote)"); continue; }
      if (staleQuote) { _blockFinal(row, "STALE_OR_FUTURE_QUOTE", "STALE QUOTE"); continue; }
      if (ins.questionable) { _blockFinal(row, "NO_EDGE_PASS", "WATCH (Q)"); continue; }
    }
    // Recompute final priced/blocked counters from the guarded row states.
    stats.priced = 0; stats.blocked = 0; stats.blockedByReason = {}; stats.playableOver = 0; stats.playableUnder = 0; stats.leansOver = 0; stats.leansUnder = 0;
    stats.tierCounts = { DIRECT_2SIDED: 0, SYNTHETIC_2SIDED: 0, SHARP_ANCHORED: 0, LADDER_MODEL: 0 };
    for (const row of list) {
      if (!row || typeof row !== "object" || row.tierHidden === true) continue;
      if (row.tierBlocked === true || row.skippedOneSided === true) {
        const reason = row.tierBlockReason || row.primaryBlockReason || (row.skippedOneSided ? "ONE_SIDED_MILESTONE" : "NO_TWO_SIDED_PRICE");
        stats.blocked++;
        stats.blockedByReason[reason] = (stats.blockedByReason[reason] || 0) + 1;
        continue;
      }
      if (row.tierPlayable === true && row.propTier) {
        stats.priced++;
        if (stats.tierCounts[row.propTier] !== undefined) stats.tierCounts[row.propTier]++;
        const sd = (row.signal === "OVER" || row.signal === "UNDER") ? row.signal : row.tierSide;
        if (sd === "OVER") stats.playableOver++; else if (sd === "UNDER") stats.playableUnder++;
        if (sd === "OVER" && row.signal !== "OVER") stats.leansOver++; else if (sd === "UNDER" && row.signal !== "UNDER") stats.leansUnder++;
      }
    }
    stats.pinnacleFunnel.anchoredCount = Number(stats.tierCounts.SHARP_ANCHORED) || 0;
    stats.pinnacleFunnel.syntheticCount = Number(stats.tierCounts.SYNTHETIC_2SIDED) || 0;
    if (diag) Object.assign(diag, stats);
    return list;
  }

  const PROP_DEDUP_SIDES = Object.freeze({ TWO_SIDED: 1, OVER: 1, UNDER: 1, NONE: 1 });
  function propDedupKey(row) {
    const k = canonicalKeyOf(row);
    const book = String(rowBook(row) || "").trim().toLowerCase();
    const hasO = validPrice(row.overOdds), hasU = validPrice(row.underOdds);
    const side = hasO && hasU ? "TWO_SIDED" : (hasO ? "OVER" : (hasU ? "UNDER" : "NONE"));
    if (!PROP_DEDUP_SIDES[side]) throw new Error("invalid prop dedup side");
    return `${k.eventId}|${k.athleteKey}|${k.canonicalMarket}|${k.period || "FULL_GAME"}|${k.lineKey}|${book}|${side}`;
  }
  function propDedupFreshness(row) {
    const q = rowQuotedAt(row);
    return Number.isFinite(Number(q)) ? Number(q) : 0;
  }
  function propDedupOverround(row) {
    const o = validPrice(row.overOdds) ? implied(row.overOdds) : null;
    const u = validPrice(row.underOdds) ? implied(row.underOdds) : null;
    if (o === null && u === null) return Infinity;
    if (o === null) return Number(u);
    if (u === null) return Number(o);
    return Number(o) + Number(u);
  }
  function dedupePropPool(rows) {
    const list = Array.isArray(rows) ? rows.filter(Boolean) : [];
    const map = new Map();
    for (const row of list) {
      const key = propDedupKey(row);
      const prev = map.get(key);
      if (!prev) { map.set(key, row); continue; }
      const fNew = propDedupFreshness(row), fPrev = propDedupFreshness(prev);
      let keepNew;
      if (fNew !== fPrev) keepNew = fNew > fPrev;
      else {
        const twoNew = validPrice(row.overOdds) && validPrice(row.underOdds);
        const twoPrev = validPrice(prev.overOdds) && validPrice(prev.underOdds);
        if (twoNew !== twoPrev) keepNew = twoNew;
        else keepNew = propDedupOverround(row) < propDedupOverround(prev);
      }
      if (keepNew) map.set(key, row);
    }
    const out = Array.from(map.values());
    return { rows: out, rawCount: list.length, dedupedCount: out.length, duplicatesRemoved: Math.max(0, list.length - out.length) };
  }
  return Object.freeze({ normalizeAthlete, normalizeAthleteName, canonicalMarket, lineKey, parseMilestoneLine, isMilestoneRow, canonicalKeyOf, priceTieredProps, devig, implied, decimal, ladderProbability, parsePeriodToken, parsePeriod: parsePeriodToken, periodOf: parsePeriodToken, canonicalPeriod: parsePeriodToken, propDedupKey, dedupePropPool, MARKET_ALIASES, ANCHOR_STALE_MS, ANCHOR_FUTURE_SKEW_MS });
});
