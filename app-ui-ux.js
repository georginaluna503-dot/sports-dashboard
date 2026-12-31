/* app-ui-ux.js — Header Mode Toggle, Global Search, Filter Chips, URL Sync & KPI Deep Links (UMD)
 *
 * Standalone UX layer. It reads the live dashboard state (window.__QUANT_STATE__)
 * and only calls the existing public render/refresh entry points.
 */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.AppUiUx = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  const ALL_TABS = [
    { tab: "live", label: "Live Scores", simple: true },
    { tab: "markets", label: "Moneylines & Spreads", simple: true },
    { tab: "props", label: "Player Props", simple: true },
    { tab: "calendar", label: "Calendar", simple: true },
    { tab: "recap", label: "Recap & Standings", simple: true },
    { tab: "ledger", label: "Bet Ledger", simple: true },
    { tab: "betbetter", label: "BetBetter", simple: false },
    { tab: "futures", label: "Odds & Futures", simple: false },
    { tab: "lab", label: "Modeling Lab & Cache", simple: false },
    { tab: "intel", label: "Intelligence", simple: false },
    { tab: "sources", label: "Providers", simple: false }
  ];
  const ADVANCED_TABS = new Set(ALL_TABS.filter(t => !t.simple).map(t => t.tab));
  const SPORT_LABELS = {
    basketball: "Basketball", football: "Football", hockey: "Hockey", baseball: "Baseball",
    soccer: "Soccer", tennis: "Tennis", mma: "MMA", boxing: "Boxing", golf: "Golf",
    racing: "Racing", esports: "Esports"
  };
  const LEAGUE_CATALOG = ["NBA", "WNBA", "NCAAB", "NCAAW", "NFL", "NCAAF", "NHL", "MLB", "EPL", "UCL", "UEL", "UECL", "UNL", "La Liga", "Bundesliga", "Serie A", "Ligue 1", "MLS", "Liga MX", "ATP", "WTA", "UFC", "PGA", "LPGA", "F1", "NASCAR", "Esports", "Boxing"];

  const _state = () => {
    try { return (typeof window !== "undefined" && window.__QUANT_STATE__) || {}; } catch (_) { return {}; }
  };
  const _doc = () => (typeof document !== "undefined" ? document : null);
  const _el = (id) => { const d = _doc(); try { return d && d.getElementById ? d.getElementById(id) : null; } catch (_) { return null; } };
  const _esc = (v) => String(v === null || v === undefined ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const _renderAll = () => { try { if (typeof window !== "undefined" && typeof window.renderAll === "function") window.renderAll(); } catch (_) {} };
  const _setText = (id, text) => { const n = _el(id); if (n) n.textContent = text; };

  let _initialized = false;
  let _searchRows = null;
  let _activeIndex = -1;
  let _lastQuery = "";
  let _urlTimer = null;
  let _lastUrl = "";

  /* ── Filter state helpers ─────────────────────────────── */
  function normState(state) {
    if (!state.filters) state.filters = {};
    return state;
  }

  function activeFilters() {
    const state = _state();
    const f = state.filters || {};
    const out = [];
    const add = (key, label) => out.push({ key, label });
    if (state.sportCat && state.sportCat !== "all") add("sport", `Sport: ${SPORT_LABELS[state.sportCat] || state.sportCat}`);
    if (state.leagueFilter && String(state.leagueFilter).toUpperCase() !== "ALL") add("league", `League: ${state.leagueFilter}`);
    const tab = state.activeTab || "markets";
    const onProps = tab === "props";
    const onBetBetter = tab === "betbetter";
    if (f.marketSearch && String(f.marketSearch).trim()) add("marketSearch", `Markets search: "${String(f.marketSearch).trim()}"`);
    // Tab-specific chips only show in their own tab so filters never leak visually.
    if (onProps && f.propSearch && String(f.propSearch).trim()) add("propSearch", `Props search: "${String(f.propSearch).trim()}"`);
    if (onProps && f.propSignal && f.propSignal !== "ALL") add("propSignal", `Signal: ${f.propSignal}`);
    if (onProps && f.propQueue && f.propQueue !== "PLAYABLE") add("propQueue", `Queue: ${f.propQueue === "LEANS" ? "Paper Leans (incl. blocked/one-sided)" : f.propQueue}`);
    if (onProps && f.propTier && f.propTier !== "ALL") add("propTier", `Prop tier: ${f.propTier}`);
    if (onProps && f.propBook && f.propBook !== "ALL") add("propBook", `Prop book: ${f.propBook}`);
    if (onProps && f.propMarket && f.propMarket !== "ALL") add("propMarket", `Market: ${f.propMarket}`);
    if (onProps && f.propEvent && f.propEvent !== "ALL") add("propEvent", `Matchup: ${f.propEvent}`);
    if (onProps && f.propTeam && f.propTeam !== "ALL") add("propTeam", `Team: ${f.propTeam}`);
    if (onProps && f.propOdds && f.propOdds !== "ALL") add("propOdds", `Odds preset: ${f.propOdds}`);
    if (onProps && f.propGroup && f.propGroup !== "none" && f.propGroup !== false) add("propGroup", "Group by match");
    if (f.playingSoonOnly) add("playingSoonOnly", "Playing soon (≤3h)");
    if (f.teamOu && f.teamOu !== "ALL") add("teamOu", `Total O/U: ${f.teamOu}`);
    if (Number(f.minWinProb) > 0) add("minWinProb", `Win prob ≥ ${Math.round(Number(f.minWinProb) * 100)}%`);
    if (Number(state.settings && state.settings.minEdge) > -100) add("minEdge", `Min Edge ≥ ${state.settings.minEdge}%`);
    if (state.hidePinnacleOdds) { const hiddenPins = Number(state._hiddenPinnacleQuoteCount) || 0; add("hidePinnacleOdds", hiddenPins > 0 ? `Pinnacle hidden (${hiddenPins} rows)` : "Pinnacle hidden"); }
    if (onBetBetter && f.bbSearch && String(f.bbSearch).trim()) add("bbSearch", `BetBetter search: "${String(f.bbSearch).trim()}"`);
    if (onBetBetter && f.bbSignal && f.bbSignal !== "ALL") add("bbSignal", `BetBetter signal: ${f.bbSignal}`);
    if (onBetBetter && f.bbType && f.bbType !== "ALL") add("bbType", `BetBetter type: ${f.bbType}`);
    if (tab === "calendar" && state.calendarSearch && String(state.calendarSearch).trim()) add("calendarSearch", `Calendar search: "${String(state.calendarSearch).trim()}"`);
    if (tab === "calendar" && state.calendarStatusFilter && state.calendarStatusFilter !== "ALL") add("calendarStatusFilter", `Calendar status: ${state.calendarStatusFilter}`);
    if (tab === "recap" && state.recapSearch && String(state.recapSearch).trim()) add("recapSearch", `Recap search: "${String(state.recapSearch).trim()}"`);
    if (tab === "recap" && state.standingsLeagueFilter && state.standingsLeagueFilter !== "ALL") add("standingsLeagueFilter", `Standings league: ${state.standingsLeagueFilter}`);
    if (tab === "golf" && state.golfSearch && String(state.golfSearch).trim()) add("golfSearch", `Golf search: "${String(state.golfSearch).trim()}"`);
    if (tab === "futures" && f.oddsLeague && f.oddsLeague !== "ALL") add("oddsLeague", `Odds league: ${f.oddsLeague}`);
    return out;
  }

  function setInputValue(id, value) {
    const el = _el(id);
    if (el) { try { el.value = value; } catch (_) {} }
  }

  function clearFilter(key, opts) {
    const state = normState(_state());
    const f = state.filters;
    switch (key) {
      case "sport": state.sportCat = "all"; state.leagueFilter = "ALL"; break;
      case "league": state.leagueFilter = "ALL"; break;
      case "marketSearch": f.marketSearch = ""; setInputValue("searchMarkets", ""); break;
      case "propSearch": f.propSearch = ""; setInputValue("searchProps", ""); break;
      case "propSignal": f.propSignal = "ALL"; setInputValue("filterPropSignal", "ALL"); break;
      case "propQueue": f.propQueue = "PLAYABLE"; setInputValue("filterPropQueue", "PLAYABLE"); break;
      case "propTier": f.propTier = "ALL"; break;
      case "propBook": f.propBook = "ALL"; setInputValue("filterPropBook", "ALL"); break;
      case "propMarket": f.propMarket = "ALL"; break;
      case "propEvent": f.propEvent = "ALL"; setInputValue("filterPropEvent", "ALL"); break;
      case "propTeam": f.propTeam = "ALL"; setInputValue("filterPropTeam", "ALL"); break;
      case "propOdds": f.propOdds = "ALL"; break;
      case "propGroup": f.propGroup = "none"; { const gb = _el("btnGroupByMatch"); if (gb) gb.setAttribute?.("aria-pressed", "false"); } break;
      case "playingSoonOnly": f.playingSoonOnly = false; break;
      case "teamOu": f.teamOu = "ALL"; setInputValue("filterTeamOu", "ALL"); break;
      case "minWinProb": f.minWinProb = 0; break;
      case "minEdge": state.settings.minEdge = -100; setInputValue("selectMinEdge", "-100"); break;
      case "maxEvPct": f.maxEvPct = ""; setInputValue("inputMaxEvMarkets", ""); setInputValue("inputMaxEvLab", ""); break;
      case "hidePinnacleOdds":
        state.hidePinnacleOdds = false;
        try { localStorage.setItem("sa_hide_pinnacle_odds_explicit", "1"); localStorage.setItem("sa_hide_pinnacle_odds", "0"); } catch (_) {}
        { const chk = _el("chkHidePinnacleOdds"); if (chk) chk.checked = false; }
        try { const P = window.EnginePropPricing; if (P && typeof P.priceTieredProps === "function") { const opts = { hidePinnacle: false, minEvPct: state.dataSettings?.minEvPct, nowMs: Date.now() }; P.priceTieredProps(state.props || [], opts); P.priceTieredProps(state.betBetterProps || [], opts); } } catch (_) {}
        break;
      case "bbSearch": f.bbSearch = ""; setInputValue("searchBetBetter", ""); break;
      case "bbSignal": f.bbSignal = "ALL"; setInputValue("filterBetBetterSignal", "ALL"); break;
      case "bbType": f.bbType = "ALL"; setInputValue("filterBetBetterType", "ALL"); break;
      case "calendarSearch": state.calendarSearch = ""; setInputValue("calendarSearchInput", ""); break;
      case "calendarStatusFilter": state.calendarStatusFilter = "ALL"; setInputValue("calendarStatusSelect", "ALL"); break;
      case "recapSearch": state.recapSearch = ""; setInputValue("recapSearchInput", ""); break;
      case "standingsLeagueFilter": state.standingsLeagueFilter = "ALL"; setInputValue("standingsLeagueSelect", "ALL"); break;
      case "golfSearch": state.golfSearch = ""; setInputValue("golfSearchInput", ""); break;
      case "oddsLeague": f.oddsLeague = "ALL"; setInputValue("filterOddsLeague", "ALL"); break;
      default: break;
    }
    if (opts && opts.noRender) return;
    _renderAll();
  }

  function resetFilters() {
    const keys = activeFilters().map(f => f.key);
    for (const k of keys) clearFilter(k, { noRender: true });
    // Always reset the common text/tab filters for a clean slate.
    const state = normState(_state());
    state.filters.propQueue = "PLAYABLE";
    state.filters.propTier = "ALL";
    state.filters.propSignal = "ALL";
    state.filters.propEvent = "ALL";
    state.filters.propTeam = "ALL";
    state.filters.propOdds = "ALL";
    state.filters.propGroup = "none";
    state.filters.propPaperMode = true;
    state.propsPage = 1;
    setInputValue("filterPropQueue", "PLAYABLE");
    setInputValue("filterPropSignal", "ALL");
    setInputValue("filterPropEvent", "ALL");
    setInputValue("filterPropTeam", "ALL");
    { const gb = _el("btnGroupByMatch"); if (gb) gb.setAttribute?.("aria-pressed", "false"); }
    const chk = _el("chkPropPaperMode"); if (chk) chk.checked = true;
    _renderAll();
  }

  /* ── Filter chip bar ──────────────────────────────────── */
  function renderFilterChips() {
    const host = _el("activeFilterChips");
    if (!host) return;
    const list = activeFilters();
    if (!list.length) {
      host.innerHTML = "";
      if (host.classList) host.classList.add("hidden");
      return;
    }
    if (host.classList) host.classList.remove("hidden");
    host.innerHTML = `<div class="flex flex-wrap items-center gap-1.5 rounded-xl border border-sky-500/25 bg-sky-500/5 px-3 py-2 text-[11px] text-slate-300" role="region" aria-label="Active filters">
      <span class="font-semibold uppercase tracking-wider text-sky-300">Active filters</span>
      ${list.map(f => `<button type="button" data-ux-clear="${_esc(f.key)}" class="inline-flex items-center gap-1 rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 font-medium text-slate-200 hover:border-rose-500/60 hover:text-rose-200" title="Clear this filter">${_esc(f.label)} <span aria-hidden="true">×</span></button>`).join("")}
      <button type="button" id="btnResetAllFilters" class="ml-auto rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 font-semibold text-rose-200 hover:bg-rose-500/25">Reset Filters</button>
    </div>`;
  }

  const TEAM_ABBR_ALIASES = {
    gsw: "gs", gs: "gs", nop: "no", no: "no", nyk: "ny", ny: "ny", sas: "sa", sa: "sa",
    uta: "uta", utah: "uta", was: "was", wsh: "was", lac: "lac", lal: "lal", la: "lal",
    tbl: "tbl", tb: "tbl", njd: "njd", nj: "njd", sjs: "sjs", sj: "sjs", bkn: "bkn", brk: "bkn",
    phx: "phx", pho: "phx", cha: "cha", cho: "cha", okc: "okc", gswarriors: "gs"
  };
  function teamAliasHay(name) {
    const raw = String(name || "").trim();
    const key = raw.toLowerCase().replace(/[^a-z0-9]/g, "");
    const alias = TEAM_ABBR_ALIASES[key];
    const out = [];
    if (alias && alias !== key) out.push(alias);
    // reverse: if key is canonical, include common aliases
    for (const [k, v] of Object.entries(TEAM_ABBR_ALIASES)) if (v === key && k !== key) out.push(k);
    return out.join(" ");
  }
  /* ── Global search ────────────────────────────────────── */
  function buildSearchIndex() {
    const state = _state();
    const games = [];
    const seenGame = new Set();
    const addGame = (g) => {
      if (!g) return;
      const id = String(g.id || g.espnEventId || `${g.away || ""}@${g.home || ""}`);
      if (seenGame.has(id)) return;
      seenGame.add(id);
      const away = g.awayFull || g.away || "";
      const home = g.homeFull || g.home || "";
      const label = `${away} @ ${home}`.trim();
      if (!label || label === "@") return;
      games.push({
        type: "game", id, label, sub: `${g.league || ""} · ${SPORT_LABELS[g.sport] || g.sport || ""}`,
        sport: g.sport || "", league: g.league || "", query: (g.away || away).split(/\s+/).pop() || away,
        hay: `${label} ${g.away || ""} ${g.home || ""} ${teamAliasHay(g.away || "")} ${teamAliasHay(g.home || "")} ${g.league || ""} ${g.sport || ""} ${SPORT_LABELS[g.sport] || ""}`.toLowerCase()
      });
    };
    (Array.isArray(state.scores) ? state.scores : []).forEach(addGame);
    (Array.isArray(state._lastEvaluatedMarkets) ? state._lastEvaluatedMarkets : []).forEach(addGame);

    const props = [];
    const seenProp = new Set();
    for (const p of (Array.isArray(state.props) ? state.props : [])) {
      if (!p) continue;
      const player = String(p.player || "").trim();
      if (!player) continue;
      const market = String(p.market || "").trim();
      const key = `${player}|${market}|${p.line ?? ""}|${p.sportsbook || ""}`.toLowerCase();
      if (seenProp.has(key)) continue;
      seenProp.add(key);
      if (props.length >= 4000) break;
      props.push({
        type: "prop", id: String(p.id || key), label: `${player} · ${market} ${p.lineDisplay ?? p.line ?? ""}`.trim(),
        sub: `${p.matchup || p.game || ""} · ${p.league || ""} ${p.sportsbook ? `· ${p.sportsbook}` : ""}`.trim(),
        player, market, sport: p.sport || "", league: p.league || "",
        hay: `${player} ${market} ${p.team || ""} ${teamAliasHay(p.team || "")} ${p.matchup || ""} ${p.league || ""} ${p.sport || ""} ${p.sportsbook || ""} ${p.lineDisplay ?? p.line ?? ""}`.toLowerCase()
      });
    }

    const teamsMap = new Map();
    const addTeam = (name, sport, league) => {
      const team = String(name || "").trim();
      if (!team) return;
      const key = `${team}|${league || ""}`.toLowerCase();
      if (teamsMap.has(key)) return;
      teamsMap.set(key, {
        type: "team", id: key, label: team, sub: `${league || ""} · ${SPORT_LABELS[sport] || sport || ""}`.trim(),
        team, sport: sport || "", league: league || "", hay: `${team} ${teamAliasHay(team)} ${league || ""} ${sport || ""}`.toLowerCase()
      });
    };
    for (const g of (Array.isArray(state.scores) ? state.scores : [])) {
      addTeam(g.awayFull || g.away, g.sport, g.league);
      addTeam(g.homeFull || g.home, g.sport, g.league);
    }
    for (const s of (Array.isArray(state.standings) ? state.standings : [])) addTeam(s.teamFull || s.team, s.sport, s.league);
    const teams = Array.from(teamsMap.values());

    const booksMap = new Map();
    const addBook = (name) => {
      const book = String(name || "").trim();
      if (!book) return;
      const key = book.toLowerCase();
      if (booksMap.has(key)) return;
      booksMap.set(key, { type: "book", id: key, label: book, sub: "Sportsbook line filter", book, hay: `${book} sportsbook book odds`.toLowerCase() });
    };
    for (const p of (Array.isArray(state.props) ? state.props : [])) addBook(p.sportsbook);
    for (const g of (Array.isArray(state.scores) ? state.scores : [])) {
      if (g.bookName) addBook(g.bookName);
      for (const b of (Array.isArray(g.allOdds) ? g.allOdds : [])) addBook(b && (b.providerName || b.book));
    }
    for (const pr of (Array.isArray(state.providers) ? state.providers : [])) addBook(pr && (pr.providerName || pr.book || pr.name));
    const books = Array.from(booksMap.values());

    const ledger = [];
    for (const b of (Array.isArray(state.betLedger) ? state.betLedger : [])) {
      if (!b) continue;
      const pick = b.selection || [b.player, b.market, b.team || b.pick].filter(Boolean).join(" ");
      if (!pick) continue;
      ledger.push({ type: "action", action: "ledger", id: "ledger", label: pick, sub: `Bet Ledger · ${b.status || "OPEN"} ${b.sport || ""} ${b.league || ""}`.trim(), hay: `${pick} ${b.sport || ""} ${b.league || ""} ${b.status || ""} ledger my bets`.toLowerCase() });
    }

    const actions = ALL_TABS.map(t => ({
      type: "action", action: "tab", tab: t.tab, id: `tab-${t.tab}`, label: t.label, sub: "Open tab",
      hay: `${t.label} ${t.tab} tab open go`.toLowerCase()
    }));
    actions.push(
      { type: "action", action: "refresh", id: "refresh", label: "Refresh ESPN", sub: "Sync feeds now", hay: "refresh sync reload espn data".toLowerCase() },
      { type: "action", action: "theme", id: "theme", label: "Toggle Light / Dark Mode", sub: "Theme", hay: "theme dark light mode toggle".toLowerCase() },
      { type: "action", action: "terminal", id: "terminal", label: "Toggle Data Terminal", sub: "Pro diagnostics drawer", hay: "terminal log console drawer data retrieval".toLowerCase() },
      { type: "action", action: "pinnacle", id: "pinnacle", label: "Toggle Hide Pinnacle", sub: "Global book filter", hay: "hide pinnacle odds toggle book filter".toLowerCase() },
      { type: "action", action: "mode", id: "mode", label: "Switch Simple / Pro View", sub: "Layout mode", hay: "simple pro view mode switch".toLowerCase() },
      { type: "action", action: "reset", id: "reset", label: "Reset All Filters", sub: "Clear active filters", hay: "reset clear filters".toLowerCase() }
    );

    const leagues = LEAGUE_CATALOG.map(l => ({
      type: "team", id: `league-${l}`, label: l, sub: "League", team: "", league: l, sport: "",
      hay: `${l} league`.toLowerCase(), leagueOnly: true
    }));
    return { games, props, teams: teams.concat(leagues), books, actions, ledger };
  }

  function tokenMatch(hay, tokens) {
    for (const t of tokens) if (!hay.includes(t)) return false;
    return true;
  }

  function search(query, opts) {
    const q = String(query || "").trim().toLowerCase();
    _lastQuery = q;
    if (!q) return { games: [], props: [], teams: [], books: [], actions: [], ledger: [] };
    if (!_searchRows || !_searchRows.games || (opts && opts.fresh)) _searchRows = buildSearchIndex();
    const tokens = q.split(/\s+/).filter(Boolean);
    const score = (row) => {
      const label = String(row.label || "").toLowerCase();
      let s = 0;
      if (label === q) s += 100;
      else if (label.startsWith(q)) s += 60;
      else if (new RegExp(`\\b${q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`).test(label)) s += 35;
      else s += 10;
      return s;
    };
    const pick = (rows, limit) => rows.filter(r => tokenMatch(r.hay, tokens))
      .map(r => ({ r, s: score(r) })).sort((a, b) => b.s - a.s).slice(0, limit).map(x => x.r);
    const max = opts && Number.isFinite(opts.max) ? opts.max : 4;
    return {
      games: pick(_searchRows.games, max),
      props: pick(_searchRows.props, max + 2),
      teams: pick(_searchRows.teams, max),
      books: pick(_searchRows.books, max),
      actions: pick(_searchRows.actions, max),
      ledger: pick(_searchRows.ledger, max)
    };
  }

  function _flattenResults(res) {
    return [
      ...res.games.map(r => ({ ...r, cat: "Games" })),
      ...res.props.map(r => ({ ...r, cat: "Player Props" })),
      ...res.teams.map(r => ({ ...r, cat: "Teams & Leagues" })),
      ...res.books.map(r => ({ ...r, cat: "Sportsbooks" })),
      ...res.ledger.map(r => ({ ...r, cat: "My Bets" })),
      ...res.actions.map(r => ({ ...r, cat: "Quick Actions" }))
    ];
  }

  function ensureSearchPortal() {
    const host = _el("globalSearchResults");
    const d = _doc();
    if (host && d && d.body && host.parentElement !== d.body && typeof d.body.appendChild === "function") {
      try { d.body.appendChild(host); } catch (_) {}
    }
    return host;
  }

  function positionSearchResults() {
    const host = ensureSearchPortal();
    const input = _el("globalSearchInput");
    if (!host || !input) return;
    let r = null;
    try { if (typeof input.getBoundingClientRect === "function") r = input.getBoundingClientRect(); } catch (_) { r = null; }
    if (!r || !host.style) return;
    const vw = (typeof window !== "undefined" && Number(window.innerWidth)) || 1024;
    const vh = (typeof window !== "undefined" && Number(window.innerHeight)) || 768;
    const margin = 8;
    const width = Math.max(220, Math.min(Math.max(r.width, 320), vw - margin * 2));
    const left = Math.min(Math.max(margin, r.left), Math.max(margin, vw - width - margin));
    const top = Math.round(r.bottom + 6);
    host.style.position = "fixed";
    host.style.zIndex = "9999";
    host.style.top = `${top}px`;
    host.style.left = `${Math.round(left)}px`;
    host.style.right = "auto";
    host.style.width = `${Math.round(width)}px`;
    host.style.maxHeight = "370px";
    host.style.height = "auto";
    host.style.overflowY = "auto";
  }

  function hideSearchResults() {
    const host = _el("globalSearchResults");
    if (host && host.classList) host.classList.add("hidden");
  }

  function renderSearchResults(query) {
    const host = ensureSearchPortal();
    if (!host) return [];
    const q = String(query || "").trim();
    const inputEl = _el("globalSearchInput");
    if (!q) {
      host.innerHTML = "";
      host.classList.add("hidden");
      if (inputEl) inputEl.setAttribute?.("aria-expanded", "false");
      _activeIndex = -1;
      return [];
    }
    if (inputEl) inputEl.setAttribute?.("aria-expanded", "true");
    const res = search(q, { max: 4, fresh: true });
    const flat = _flattenResults(res);
    if (!flat.length) {
      host.innerHTML = `<div class="px-3 py-4 text-xs text-slate-400">No matches for "${_esc(q)}". Try a team, player, market like PTS, league or sportsbook.</div>`;
      host.classList.remove("hidden");
      positionSearchResults();
      _activeIndex = -1;
      return [];
    }
    if (_activeIndex >= flat.length) _activeIndex = 0;
    const groups = [];
    let idx = 0;
    const order = ["Games", "Player Props", "Teams & Leagues", "Sportsbooks", "My Bets", "Quick Actions"];
    for (const cat of order) {
      const rows = flat.filter(r => r.cat === cat);
      if (!rows.length) continue;
      groups.push(`<div class="px-3 pt-2 text-[10px] font-bold uppercase tracking-wider text-slate-500">${_esc(cat)}</div>`);
      for (const r of rows) {
        const gi = flat.indexOf(r);
        groups.push(`<button type="button" role="option" data-ux-result="${gi}" aria-selected="${gi === _activeIndex ? "true" : "false"}" class="flex w-full items-start justify-between gap-3 px-3 py-1.5 text-left text-xs ${gi === _activeIndex ? "bg-sky-500/15 text-sky-100" : "text-slate-200 hover:bg-slate-800"}">
          <span class="min-w-0"><span class="block truncate font-semibold">${_esc(r.label)}</span><span class="block truncate text-[10px] text-slate-400">${_esc(r.sub || "")}</span></span>
          <span class="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[9px] font-semibold text-slate-400">${_esc(r.cat)}</span>
        </button>`);
      }
      idx++;
    }
    host.innerHTML = groups.join("");
    host.classList.remove("hidden");
    positionSearchResults();
    _flatCache = flat;
    return flat;
  }
  let _flatCache = [];

  function switchTab(tab, opts) {
    const state = _state();
    if (!tab) return;
    if (ADVANCED_TABS.has(tab)) {
      const simple = typeof window !== "undefined" && window.AppUiSimple && typeof window.AppUiSimple.getViewMode === "function" ? window.AppUiSimple.getViewMode() : "pro";
      if (simple === "simple" && window.AppUiSimple && typeof window.AppUiSimple.setViewMode === "function") {
        window.AppUiSimple.setViewMode("pro", { skipRender: true });
      }
    }
    state.activeTab = tab;
    if (tab === "props") { try { window.AppUI?.ensurePropsLoaded?.(); } catch (_) {} }
    if (tab === "calendar" || tab === "futures") { try { window.AppUI?.ensureOddsLoaded?.(); } catch (_) {} }
    if (!(opts && opts.noRender)) _renderAll();
  }

  function highlight(kind, value) {
    const d = _doc();
    if (!d || !value) return;
    const sel = kind === "prop" ? ".prop-row" : ".market-row";
    const attr = kind === "prop" ? "propId" : "gameId";
    try {
      if (typeof d.querySelectorAll !== "function") return;
      const rows = d.querySelectorAll(sel);
      for (const row of Array.from(rows || [])) {
        const key = row && row.dataset ? (kind === "prop" ? row.dataset.propId : row.dataset.gameId) : null;
        if (String(key || "") === String(value)) {
          row.classList?.add?.("ring-2", "ring-sky-400/70");
          row.scrollIntoView?.({ behavior: "smooth", block: "center" });
          setTimeout(() => { try { row.classList?.remove?.("ring-2", "ring-sky-400/70"); } catch (_) {} }, 2600);
          return;
        }
      }
    } catch (_) {}
  }

  function applyResult(item) {
    if (!item) return;
    const state = normState(_state());
    const f = state.filters;
    const close = () => {
      const res = _el("globalSearchResults"); if (res && res.classList) res.classList.add("hidden");
      const inp = _el("globalSearchInput"); if (inp) { try { inp.value = ""; } catch (_) {} inp.setAttribute?.("aria-expanded", "false"); }
      _activeIndex = -1;
    };
    if (item.type === "game") {
      if (item.sport) state.sportCat = item.sport;
      state.leagueFilter = item.league || "ALL";
      f.marketSearch = item.query || "";
      setInputValue("searchMarkets", f.marketSearch);
      f.minWinProb = 0;
      state.settings.minEdge = -100;
      setInputValue("selectMinEdge", "-100");
      state.filters.teamOu = "ALL";
      close();
      switchTab("markets");
      highlight("game", item.id);
      try { _el("tab-markets")?.scrollIntoView?.({ behavior: "smooth", block: "start" }); } catch (_) {}
      return;
    }
    if (item.type === "prop") {
      if (item.sport) state.sportCat = item.sport;
      state.leagueFilter = item.league || "ALL";
      f.propSearch = item.player || "";
      setInputValue("searchProps", f.propSearch);
      f.propQueue = "ALL";
      setInputValue("filterPropQueue", "ALL");
      f.propSignal = "ALL";
      setInputValue("filterPropSignal", "ALL");
      close();
      switchTab("props");
      highlight("prop", item.id);
      try { _el("tab-props")?.scrollIntoView?.({ behavior: "smooth", block: "start" }); } catch (_) {}
      return;
    }
    if (item.type === "team") {
      if (item.leagueOnly) {
        state.leagueFilter = item.league || "ALL";
        close();
        _renderAll();
        return;
      }
      if (item.sport) state.sportCat = item.sport;
      state.leagueFilter = item.league || "ALL";
      state.recapSearch = item.team || "";
      setInputValue("recapSearchInput", state.recapSearch);
      state.standingsLeagueFilter = "ALL";
      close();
      switchTab("recap");
      try { _el("standingsContainer")?.scrollIntoView?.({ behavior: "smooth", block: "start" }); } catch (_) {}
      return;
    }
    if (item.type === "book") {
      f.sportsbook = item.book;
      setInputValue("selectSportsbook", item.book);
      close();
      switchTab("markets");
      _renderAll();
      return;
    }
    if (item.type === "action") {
      close();
      if (item.action === "tab") { switchTab(item.tab); return; }
      if (item.action === "ledger") { switchTab("ledger"); return; }
      if (item.action === "refresh") { try { _el("btnRefreshData")?.click?.(); } catch (_) {} return; }
      if (item.action === "theme") { try { _el("btnToggleTheme")?.click?.(); } catch (_) {} return; }
      if (item.action === "terminal") {
        state.terminalVisible = !state.terminalVisible;
        _renderAll();
        return;
      }
      if (item.action === "pinnacle") {
        const chk = _el("chkHidePinnacleOdds");
        if (chk) { try { chk.click?.(); } catch (_) {} }
        return;
      }
      if (item.action === "mode") {
        try { window.AppUiSimple?.setViewMode?.(window.AppUiSimple.getViewMode() === "simple" ? "pro" : "simple"); } catch (_) {}
        return;
      }
      if (item.action === "reset") { resetFilters(); return; }
    }
  }

  /* ── KPI deep links ───────────────────────────────────── */
  function openBreakdownModal() {
    const modal = _el("kpiBreakdownModal");
    const body = _el("kpiBreakdownBody");
    if (!modal || !body) return;
    const state = _state();
    const s = state.propsSummary || {};
    const counts = s.primaryBlockReasonCounts || {};
    const labels = {
      ONE_SIDED_MILESTONE: "One-sided milestone", NO_TWO_SIDED_PRICE: "No two-sided price",
      BLOCKED_INJURED: "Injured / OUT", MISSING_MODEL_DATA: "Missing model data", LOW_SAMPLE: "Low sample",
      SINGLE_BOOK_LEAN: "Single book lean", STALE_OR_FUTURE_QUOTE: "Stale or future quote", STALE_QUOTE: "Stale quote", NO_EDGE_PASS: "No edge pass"
    };
    const total = Object.values(counts).reduce((a, b) => a + (Number(b) || 0), 0);
    const fmt = (n) => Math.max(0, Number(n) || 0).toLocaleString("en-US");
    const rows = Object.entries(counts).filter(([, v]) => Number(v) > 0)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => `<div class="flex items-center justify-between gap-3 border-b border-slate-800 py-1.5"><span>${_esc(labels[k] || k)}</span><span class="font-mono tabular-nums text-slate-200">${fmt(v)}</span></div>`).join("")
      || `<div class="py-2 text-slate-400">No blocked rows yet. Refresh data or open Player Props to evaluate.</div>`;
    body.innerHTML = `<div class="grid grid-cols-3 gap-2 text-center">
        <div class="rounded-xl border border-slate-700 bg-slate-950/60 p-2"><div class="text-lg font-bold text-white tabular-nums">${fmt(s.activeEvaluated)}</div><div class="text-[10px] uppercase text-slate-400">Evaluated</div></div>
        <div class="rounded-xl border border-slate-700 bg-slate-950/60 p-2"><div class="text-lg font-bold text-emerald-300 tabular-nums">${fmt((Number(s.playableOver) || 0) + (Number(s.playableUnder) || 0))}</div><div class="text-[10px] uppercase text-slate-400">Playable</div></div>
        <div class="rounded-xl border border-slate-700 bg-slate-950/60 p-2"><div class="text-lg font-bold text-amber-300 tabular-nums">${fmt(s.blocked ?? total)}</div><div class="text-[10px] uppercase text-slate-400">Blocked</div></div>
      </div>
      <div class="mt-3 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Blocked by reason (mutually exclusive)</div>
      <div class="mt-1 text-xs text-slate-300">${rows}</div>
      <div class="mt-2 text-[11px] text-slate-500">Blocked + playable = evaluated. Each blocked row has exactly one primary reason.</div>`;
    modal.classList.remove("hidden");
    modal.classList.add("flex");
  }

  function openKpiTarget(action) {
    const state = normState(_state());
    const f = state.filters;
    const ensureQuant = () => {
      if (typeof window !== "undefined" && window.AppUiSimple?.getViewMode?.() !== "quant") {
        window.AppUiSimple.setViewMode("quant", { skipRender: true });
      }
    };
    if (action === "games") {
      f.minWinProb = 0; f.playingSoonOnly = false; f.teamOu = "ALL"; f.marketSearch = "";
      setInputValue("searchMarkets", "");
      setInputValue("filterTeamOu", "ALL");
      state.settings.minEdge = -100;
      setInputValue("selectMinEdge", "-100");
      state.filters.sortMarkets = "TIME_ASC";
      state.tableSort.markets = { col: null, dir: "desc" };
      state.showAllMarkets = true;
      switchTab("markets");
      try { _el("tab-markets")?.scrollIntoView?.({ behavior: "smooth", block: "start" }); } catch (_) {}
      return;
    }
    if (action === "favorites") {
      f.minWinProb = 0.55; f.playingSoonOnly = false; f.teamOu = "ALL";
      state.settings.minEdge = -100;
      setInputValue("selectMinEdge", "-100");
      state.tableSort.markets = { col: "mlProb", dir: "desc" };
      switchTab("markets");
      try { _el("tab-markets")?.scrollIntoView?.({ behavior: "smooth", block: "start" }); } catch (_) {}
      return;
    }
    if (action === "props" || action === "over" || action === "under") {
      f.propQueue = action === "over" || action === "under" ? "LEANS" : "ALL";
      setInputValue("filterPropQueue", f.propQueue);
      if (action === "over" || action === "under") {
        f.propSignal = action.toUpperCase();
        setInputValue("filterPropSignal", f.propSignal);
      } else {
        f.propSignal = "ALL";
        setInputValue("filterPropSignal", "ALL");
      }
      switchTab("props");
      try { _el("tab-props")?.scrollIntoView?.({ behavior: "smooth", block: "start" }); } catch (_) {}
      return;
    }
    if (action === "blocked") { openBreakdownModal(); return; }
    if (action === "brier") {
      ensureQuant();
      switchTab("lab");
      try { (_el("leagueReliabilityBox") || _el("tab-lab"))?.scrollIntoView?.({ behavior: "smooth", block: "start" }); } catch (_) {}
      return;
    }
    if (action === "leagues") {
      switchTab("sources");
      return;
    }
  }

  /* ── URL query sync ───────────────────────────────────── */
  function syncUrlFromState() {
    try {
      if (typeof window === "undefined" || !window.history || typeof window.history.replaceState !== "function" || !window.location) return;
      const state = _state();
      const f = state.filters || {};
      const p = new URLSearchParams();
      const mode = _normMode(state.viewMode);
      if (mode !== "analyst") p.set("mode", mode === "quant" ? "quant" : mode);
      if (state.activeTab && state.activeTab !== "markets") p.set("tab", state.activeTab);
      if (state.sportCat && state.sportCat !== "all") p.set("sport", state.sportCat);
      if (state.leagueFilter && String(state.leagueFilter).toUpperCase() !== "ALL") p.set("league", state.leagueFilter);
      const onProps = state.activeTab === "props";
      const q = String((onProps ? f.propSearch : f.marketSearch) || "").trim();
      if (q) p.set("q", q);
      // Prop-only params are written only on the Player Props tab so they never leak into other tabs.
      if (onProps && f.propSignal && f.propSignal !== "ALL") p.set("propSignal", f.propSignal);
      if (onProps && f.propQueue && f.propQueue !== "PLAYABLE") p.set("propQueue", f.propQueue);
      if (onProps && f.propTier && f.propTier !== "ALL") p.set("propTier", f.propTier);
      if (onProps && f.propEvent && f.propEvent !== "ALL") p.set("propEvent", f.propEvent);
      if (onProps && f.propTeam && f.propTeam !== "ALL") p.set("propTeam", f.propTeam);
      if (onProps && f.propOdds && f.propOdds !== "ALL") p.set("propOdds", f.propOdds);
      if (onProps && f.propGroup === "match") p.set("propGroup", "match");
      if (f.propOdds && f.propOdds !== "ALL") p.set("propOdds", f.propOdds);
      if (Number(f.minWinProb) > 0) p.set("minWinProb", String(f.minWinProb));
      if (Number(state.settings && state.settings.minEdge) > -100) p.set("minEdge", String(state.settings.minEdge));
      if (state.hidePinnacleOdds) p.set("hidePinnacle", "1");
      const qs = p.toString();
      const next = `${window.location.pathname || "/"}${qs ? `?${qs}` : ""}${window.location.hash || ""}`;
      if (next === _lastUrl) return;
      _lastUrl = next;
      window.history.replaceState(null, "", next);
    } catch (_) {}
  }

  function scheduleUrlSync() {
    if (typeof setTimeout !== "function") { syncUrlFromState(); return; }
    if (_urlTimer) clearTimeout(_urlTimer);
    _urlTimer = setTimeout(() => { _urlTimer = null; syncUrlFromState(); }, 120);
  }

  function applyUrlParams() {
    try {
      if (typeof window === "undefined" || !window.location) return false;
      const sp = typeof URLSearchParams === "function" ? new URLSearchParams(window.location.search || "") : null;
      if (!sp) return false;
      const state = normState(_state());
      let changed = false;
      const mode = sp.get("mode");
      if (mode === "pro" || mode === "simple" || mode === "analyst" || mode === "quant") {
        const nm = mode === "pro" ? "quant" : mode;
        state.viewMode = nm;
        try { localStorage.setItem("sa_view_mode", nm); } catch (_) {}
        if (window.AppUiSimple?.setViewMode) window.AppUiSimple.setViewMode(nm, { skipRender: true });
        else if (document.body) document.body.classList.toggle("simple-view", mode === "simple");
        changed = true;
      }
      const tab = sp.get("tab");
      if (tab && ALL_TABS.some(t => t.tab === tab)) { state.activeTab = tab; changed = true; }
      const sport = sp.get("sport");
      if (sport && (sport === "all" || SPORT_LABELS[sport])) { state.sportCat = sport; changed = true; }
      const league = sp.get("league");
      if (league) { state.leagueFilter = league; changed = true; }
      const q = sp.get("q");
      if (q !== null && q !== "") {
        const isProps = state.activeTab === "props" || !state.activeTab;
        if (isProps) { state.filters.propSearch = q; setInputValue("searchProps", q); }
        else { state.filters.marketSearch = q; setInputValue("searchMarkets", q); }
        changed = true;
      }
      const sig = sp.get("propSignal");
      if (sig) { state.filters.propSignal = sig; setInputValue("filterPropSignal", sig); changed = true; }
      const pq = sp.get("propQueue");
      if (pq && ["ALL", "PLAYABLE", "MILESTONES", "LEANS"].includes(pq)) { state.filters.propQueue = pq; setInputValue("filterPropQueue", pq); changed = true; }
      const pt = sp.get("propTier");
      if (pt && ["ALL", "PLAYABLE", "DIRECT_2SIDED", "SYNTHETIC_2SIDED", "SHARP_ANCHORED", "LADDER_MODEL"].includes(pt)) { state.filters.propTier = pt; changed = true; }
      const pe = sp.get("propEvent");
      if (pe) { state.filters.propEvent = pe; changed = true; }
      const ptm = sp.get("propTeam");
      if (ptm) { state.filters.propTeam = ptm; changed = true; }
      const pg = sp.get("propGroup");
      if (pg === "match") { state.filters.propGroup = "match"; const gb = _el("btnGroupByMatch"); if (gb) gb.setAttribute?.("aria-pressed", "true"); changed = true; }
      const po = sp.get("propOdds");
      if (po) { state.filters.propOdds = po; changed = true; }
      const minWin = sp.get("minWinProb");
      if (minWin !== null && Number.isFinite(Number(minWin)) && Number(minWin) >= 0) { state.filters.minWinProb = Number(minWin); changed = true; }
      const minEdge = sp.get("minEdge");
      if (minEdge !== null && Number.isFinite(Number(minEdge))) { state.settings.minEdge = Number(minEdge); setInputValue("selectMinEdge", String(minEdge)); changed = true; }
      const maxEv = sp.get("maxEv");
      if (maxEv !== null && Number.isFinite(Number(maxEv)) && Number(maxEv) > 0) { state.filters.maxEvPct = String(Number(maxEv)); setInputValue("inputMaxEvMarkets", String(Number(maxEv))); setInputValue("inputMaxEvLab", String(Number(maxEv))); changed = true; }
      // Show Pinnacle by default. Legacy hidePinnacle=1 links are ignored unless the
      // user explicitly toggled Hide Pinnacle in the UI (which sets the marker key).
      let explicitHide = false;
      try { explicitHide = localStorage.getItem("sa_hide_pinnacle_odds_explicit") === "1" && localStorage.getItem("sa_hide_pinnacle_odds") === "1"; } catch (_) {}
      if (sp.has("hidePinnacle") && sp.get("hidePinnacle") === "1" && explicitHide) {
        state.hidePinnacleOdds = true;
      } else {
        state.hidePinnacleOdds = false;
        try { localStorage.removeItem("sa_hide_pinnacle_odds"); } catch (_) {}
      }
      const chk = _el("chkHidePinnacleOdds"); if (chk) chk.checked = state.hidePinnacleOdds;
      changed = true;
      return changed;
    } catch (_) { return false; }
  }

  /* ── League bar scrolling ─────────────────────────────── */
  function scrollLeagues(dir) {
    const bar = _el("leaguePillsScroll") || _el("leagueFilterBar");
    try {
      if (bar && typeof bar.scrollBy === "function") {
        const amount = Math.max(180, Math.round((bar.clientWidth || 400) * 0.6));
        bar.scrollBy({ left: dir * amount, behavior: "smooth" });
      } else if (bar && typeof bar.scrollLeft === "number") {
        bar.scrollLeft = Math.max(0, (bar.scrollLeft || 0) + dir * 240);
      }
    } catch (_) {}
  }

  function updateLeagueScrollUi() {
    const bar = _el("leagueFilterBar");
    if (!bar) return;
    const scroller = _el("leaguePillsScroll") || bar;
    const wrap = bar.classList && bar.classList.contains("league-wrap");
    const max = Number(scroller.scrollWidth || 0) - Number(scroller.clientWidth || 0);
    const canScroll = max > 4;
    const left = _el("btnLeagueScrollLeft");
    const right = _el("btnLeagueScrollRight");
    const fadeL = _el("leagueFadeLeft");
    const fadeR = _el("leagueFadeRight");
    const pos = Number(scroller.scrollLeft || 0);
    if (left) { left.disabled = wrap || !canScroll || pos <= 2; left.classList?.toggle?.("opacity-30", left.disabled); left.classList?.toggle?.("hidden", wrap); }
    if (right) { right.disabled = wrap || !canScroll || pos >= max - 2; right.classList?.toggle?.("opacity-30", right.disabled); right.classList?.toggle?.("hidden", wrap); }
    const showL = !wrap && canScroll && pos > 2;
    const showR = !wrap && canScroll && pos < max - 2;
    if (fadeL) { fadeL.classList?.toggle?.("opacity-0", !showL); fadeL.classList?.toggle?.("hidden", wrap); }
    if (fadeR) { fadeR.classList?.toggle?.("opacity-0", !showR); fadeR.classList?.toggle?.("hidden", wrap); }
  }

  function toggleLeagueWrap() {
    const bar = _el("leagueFilterBar");
    const wrap = _el("leaguePills");
    if (!bar) return;
    const next = !(bar.classList && bar.classList.contains("league-wrap"));
    bar.classList?.toggle?.("league-wrap", next);
    wrap?.classList?.toggle?.("flex-wrap", next);
    wrap?.classList?.toggle?.("overflow-visible", next);
    wrap?.classList?.toggle?.("flex-nowrap", !next);
    const scroller = _el("leaguePillsScroll");
    if (scroller) { try { scroller.scrollLeft = 0; } catch (_) {} }
    const btn = _el("btnLeagueWrap");
    if (btn) { btn.setAttribute?.("aria-pressed", next ? "true" : "false"); btn.textContent = next ? "Single row" : "Wrap"; }
    updateLeagueScrollUi();
  }

  /* ── Header mode toggle ───────────────────────────────── */
  function _normMode(m) { const v = String(m || "").toLowerCase(); if (v === "pro") return "quant"; return ["simple", "analyst", "quant"].includes(v) ? v : "analyst"; }
  function updateModeUi() {
    const state = _state();
    const mode = _normMode(state.viewMode);
    const bS = _el("btnModeSimple");
    const bA = _el("btnModeAnalyst");
    const bQ = _el("btnModeQuant");
    const bP = _el("btnModePro");
    const set = (btn, on) => {
      if (!btn) return;
      btn.setAttribute?.("aria-pressed", on ? "true" : "false");
      const base = "px-3 py-1 text-[11px] font-semibold rounded-full transition";
      btn.className = on ? `${base} bg-[#A8C7FA] text-[#062E6F] shadow-sm` : `${base} text-slate-300 hover:text-white`;
    };
    set(bS, mode === "simple");
    set(bA, mode === "analyst");
    set(bQ, mode === "quant");
    if (bP) set(bP, mode === "quant");
    const sel = _el("moreToolsSelect");
    if (sel) { try { if (!sel.value) sel.value = ""; } catch (_) {} }
  }

  /* ── Sync phase indicator ─────────────────────────────── */
  function updateSyncIndicators() {
    const state = _state();
    const pill = _el("syncEnrichPill");
    const phase = String(state.syncPhase || "IDLE");
    if (pill) {
      const enriching = phase === "ENRICHING_PROFILES";
      pill.classList?.toggle?.("hidden", !enriching);
      if (enriching) pill.textContent = "Refreshing player profiles…";
    }
    const badge = _el("terminalErrorBadge");
    if (badge) {
      const errors = typeof state.terminalWarnCount === "number" ? state.terminalWarnCount : (Array.isArray(state.terminalLogs) ? state.terminalLogs : []).filter(l => l && (l.level === "error" || l.level === "warn")).length;
      badge.textContent = errors ? String(errors) : "";
      badge.classList?.toggle?.("hidden", !errors);
    }
    const kpiGames = _el("kpiGames");
    void kpiGames;
  }

  function updateKpiSubBadges() {
    const s = _state().propsSummary || {};
    const fmt = (n) => Math.max(0, Number(n) || 0).toLocaleString("en-US");
    const over = s.paperMode ? s.paperOver : s.playableOver;
    const under = s.paperMode ? s.paperUnder : s.playableUnder;
    _setText("kpiPropOver", `${fmt(over)} OVER${s.paperMode ? " lean" : ""}`);
    _setText("kpiPropUnder", `${fmt(under)} UNDER${s.paperMode ? " lean" : ""}`);
    _setText("kpiPropBlocked", `${fmt(s.blocked)} blocked`);
  }

  let _metricsTimer = null;
  function ensureFreshMetrics() {
    try {
      if (_metricsTimer || typeof setTimeout !== "function") return;
      const rc = typeof window !== "undefined" && window.RendererCore;
      if (!rc || typeof rc.getPortfolioRiskSummary !== "function") return;
      const risk = rc.getPortfolioRiskSummary();
      if (!risk || !risk.stale) return;
      // Recompute DSR and slippage shortly after completed games or archive
      // records change, even when the Modeling Lab tab is not open.
      _metricsTimer = setTimeout(() => {
        _metricsTimer = null;
        try {
          if (window.AppRenderers && typeof window.AppRenderers.renderBacktestPanel === "function") {
            window.AppRenderers.renderBacktestPanel({ sync: false });
          }
        } catch (_) {}
      }, 600);
    } catch (_) {}
  }

  function onRender() {
    updateModeUi();
    renderFilterChips();
    updateLeagueScrollUi();
    updateSyncIndicators();
    updateKpiSubBadges();
    ensureFreshMetrics();
    scheduleUrlSync();
  }

  /* ── Event wiring ─────────────────────────────────────── */
  function bindSearchInput() {
    const input = _el("globalSearchInput");
    if (!input || input.__uxBound) return;
    input.__uxBound = true;
    let timer = null;
    const run = () => renderSearchResults(input.value);
    input.addEventListener("input", () => {
      if (timer) clearTimeout(timer);
      const val = String(input.value || "");
      if (!val.trim()) { timer = null; input.setAttribute?.("aria-expanded", "false"); renderSearchResults(""); return; }
      // Open the dropdown immediately on typing; results fill after the debounce.
      input.setAttribute?.("aria-expanded", "true");
      const host = ensureSearchPortal(); if (host && host.classList) host.classList.remove("hidden");
      positionSearchResults();
      timer = setTimeout(run, 150);
    });
    input.addEventListener("focus", () => { if (input.value && input.value.trim()) { if (timer) clearTimeout(timer); run(); } });
    input.addEventListener("keydown", (e) => {
      const flat = _flatCache;
      if (e.key === "Escape") {
        input.value = "";
        input.setAttribute?.("aria-expanded", "false");
        const res = _el("globalSearchResults"); if (res && res.classList) res.classList.add("hidden");
        _activeIndex = -1;
        return;
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!flat.length) return;
        e.preventDefault();
        _activeIndex = (_activeIndex + (e.key === "ArrowDown" ? 1 : -1) + flat.length) % flat.length;
        renderSearchResults(input.value);
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        const item = flat[_activeIndex >= 0 ? _activeIndex : 0];
        if (item) applyResult(item);
      }
    });
  }

  function bindEvents() {
    const d = _doc();
    if (d && typeof d.addEventListener === "function" && !d.__uxDelegated) {
      d.__uxDelegated = true;
      d.addEventListener("click", (e) => {
        const t = e && e.target;
        if (!t || typeof t.closest !== "function") return;
        if (t.closest("#btnModeSimple")) {
          try { window.AppUiSimple?.setViewMode?.("simple"); } catch (_) {}
          return;
        }
        if (t.closest("#btnModeAnalyst")) {
          try { window.AppUiSimple?.setViewMode?.("analyst"); } catch (_) {}
          return;
        }
        if (t.closest("#btnModeQuant") || t.closest("#btnModePro")) {
          try { window.AppUiSimple?.setViewMode?.("quant"); } catch (_) {}
          return;
        }
        if (t.closest("#btnLeagueWrap")) { toggleLeagueWrap(); return; }
        if (t.closest("#btnLeagueScrollLeft")) { scrollLeagues(-1); return; }
        if (t.closest("#btnLeagueScrollRight")) { scrollLeagues(1); return; }
        if (t.closest("#btnResetAllFilters")) { resetFilters(); return; }
        if (t.closest("#btnSaveView")) {
          const name = (typeof prompt === "function") ? prompt("Name this view:") : null;
          if (name) {
            try {
              const key = "sa_saved_views";
              const list = JSON.parse(localStorage.getItem(key) || "[]");
              list.push({ name, state: _state(), savedAt: Date.now() });
              localStorage.setItem(key, JSON.stringify(list));
              const sel = _el("savedViews");
              if (sel) { for (const o of Array.from(sel.options || [])) { if (o.value === "") { try { sel.removeChild(o); } catch (_) {} } } const opt = document.createElement("option"); opt.value = String(list.length - 1); opt.textContent = name; sel.appendChild(opt); sel.value = opt.value; }
            } catch (_) {}
          }
          return;
        }
        if (t.closest("#btnExportCsv")) {
          try {
            const rows = Array.isArray(_state().props) ? _state().props : [];
            const csv = ["player,market,line,evPct"].concat(rows.map(r => `${r.player || ""},${r.market || ""},${r.line ?? ""},${r.evPct ?? ""}`)).join("\n");
            const blob = new Blob([csv], { type: "text/csv" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a"); a.href = url; a.download = "props.csv"; a.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
          } catch (_) {}
          return;
        }
        if (t.closest("#btnOpenGlossary")) {
          const p = _el("glossaryPanel");
          if (p && p.classList) { p.classList.toggle("hidden"); p.classList.toggle("flex"); }
          const b = _el("btnOpenGlossary");
          if (b) b.setAttribute?.("aria-expanded", (p && !p.classList.contains("hidden")) ? "true" : "false");
          return;
        }
        if (t.closest("#btnCloseGlossary") || (e.target && e.target.id === "glossaryPanel")) {
          const p = _el("glossaryPanel");
          if (p && p.classList) { p.classList.add("hidden"); p.classList.remove("flex"); }
          return;
        }
        const clearBtn = t.closest("[data-ux-clear]");
        if (clearBtn) { clearFilter(clearBtn.dataset.uxClear); return; }
        if (t.closest("#btnResetPropFilters")) {
          for (const k of ["propSearch", "propSignal", "propQueue", "propBook", "propMarket", "sport", "league"]) clearFilter(k, { noRender: true });
          _renderAll();
          return;
        }
        if (t.closest("#btnClearMarketFilters")) {
          for (const k of ["marketSearch", "minEdge", "minWinProb", "maxEvPct", "playingSoonOnly", "teamOu", "sport", "league"]) clearFilter(k, { noRender: true });
          _renderAll();
          return;
        }
        const kpi = t.closest("[data-kpi-action]");
        if (kpi) { openKpiTarget(kpi.dataset.kpiAction); return; }
        const result = t.closest("[data-ux-result]");
        if (result) {
          const idx = Number(result.dataset.uxResult);
          const item = _flatCache[idx];
          if (item) applyResult(item);
          return;
        }
        if (t.closest("#btnCloseKpiBreakdown") || (e.target && e.target.id === "kpiBreakdownModal")) {
          const modal = _el("kpiBreakdownModal");
          if (modal && modal.classList) { modal.classList.add("hidden"); modal.classList.remove("flex"); }
          return;
        }
        if (t.closest("#globalSearchInput")) return;
        const res = _el("globalSearchResults");
        if (res && res.classList && !t.closest("#globalSearchResults")) {
          res.classList.add("hidden");
          const inp = _el("globalSearchInput"); if (inp) inp.setAttribute?.("aria-expanded", "false");
        }
      });
      try {
        const sel = _el("savedViews");
        if (sel && typeof sel.appendChild === "function") {
          if (!sel.options || !sel.options.length) {
            const ph = document.createElement("option"); ph.value = ""; ph.textContent = "Saved views…"; sel.appendChild(ph);
          }
          const list = JSON.parse(localStorage.getItem("sa_saved_views") || "[]");
          list.forEach((v, i) => {
            const opt = document.createElement("option"); opt.value = String(i); opt.textContent = v.name || `View ${i + 1}`; sel.appendChild(opt);
          });
        }
      } catch (_) {}
      d.addEventListener("change", (e) => {
        const t = e && e.target;
        if (!t || t.id !== "savedViews") return;
        if (t.value === "" || t.value === null || t.value === undefined) return;
        const idx = Number(t.value);
        try {
          const list = JSON.parse(localStorage.getItem("sa_saved_views") || "[]");
          const v = list[idx];
          if (v && v.state) {
            const st = normState(_state());
            Object.assign(st, v.state);
            if (window.AppUiSimple && typeof window.AppUiSimple.setViewMode === "function") window.AppUiSimple.setViewMode(st.viewMode, { skipRender: true });
            _renderAll();
          }
        } catch (_) {}
      });
      d.addEventListener("keydown", (e) => {
        if (String(e.key || "") === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const inp = _el("globalSearchInput");
          if (inp && typeof inp.focus === "function") { e.preventDefault(); inp.focus(); }
          return;
        }
        if (String(e.key || "").toLowerCase() === "m" && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const inp = _el("globalSearchInput");
          if (inp && document.activeElement === inp) return;
          const cur = (typeof window !== "undefined" && window.AppUiSimple && typeof window.AppUiSimple.getViewMode === "function") ? window.AppUiSimple.getViewMode() : "analyst";
          const next = cur === "simple" ? "quant" : "simple";
          if (window.AppUiSimple && typeof window.AppUiSimple.setViewMode === "function") window.AppUiSimple.setViewMode(next);
          return;
        }
        if (String(e.key || "").toLowerCase() === "g" && !e.metaKey && !e.ctrlKey && !e.altKey) {
          const inp = _el("globalSearchInput");
          if (inp && document.activeElement === inp) return;
          const p = _el("glossaryPanel");
          if (p && p.classList) { p.classList.toggle("hidden"); p.classList.toggle("flex"); }
          return;
        }
        if ((e.metaKey || e.ctrlKey) && String(e.key || "").toLowerCase() === "k") {
          e.preventDefault();
          const input = _el("globalSearchInput");
          if (input) { input.focus?.(); input.select?.(); if (input.value && input.value.trim()) renderSearchResults(input.value); }
          return;
        }
        const kpi = e.target && typeof e.target.closest === "function" ? e.target.closest("[data-kpi-action]") : null;
        if (kpi && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          openKpiTarget(kpi.dataset.kpiAction);
          return;
        }
        if (e.key === "Escape") {
          const res = _el("globalSearchResults"); if (res && res.classList) res.classList.add("hidden");
          const inp = _el("globalSearchInput"); if (inp) inp.setAttribute?.("aria-expanded", "false");
          const modal = _el("kpiBreakdownModal");
          if (modal && modal.classList) { modal.classList.add("hidden"); modal.classList.remove("flex"); }
        }
      });
    }
    // KPI tiles keyboard support + clickable role.
    try {
      if (d && typeof d.querySelectorAll === "function") {
        for (const node of Array.from(d.querySelectorAll("[data-kpi-action]") || [])) {
          if (!node || node.__uxKpi) continue;
          node.__uxKpi = true;
          node.setAttribute?.("role", "button");
          node.setAttribute?.("tabindex", "0");
        }
      }
    } catch (_) {}

    const more = _el("moreToolsSelect");
    if (more && !more.__uxBound) {
      more.__uxBound = true;
      more.addEventListener("change", (e) => {
        const tab = e.target.value;
        if (!tab) return;
        try { e.target.value = ""; } catch (_) {}
        switchTab(tab);
      });
    }

    const scroller = _el("leaguePillsScroll") || _el("leagueFilterBar");
    if (scroller && !scroller.__uxBound) {
      scroller.__uxBound = true;
      scroller.addEventListener("scroll", () => updateLeagueScrollUi(), { passive: true });
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function" && !window.__uxResizeBound) {
      window.__uxResizeBound = true;
      window.addEventListener("resize", () => updateLeagueScrollUi());
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function" && !window.__uxSearchViewportBound) {
      window.__uxSearchViewportBound = true;
      const keepSearchInView = () => {
        const host = _el("globalSearchResults");
        if (!host || !host.classList || host.classList.contains("hidden")) return;
        const input = _el("globalSearchInput");
        let r = null;
        try { if (input && typeof input.getBoundingClientRect === "function") r = input.getBoundingClientRect(); } catch (_) { r = null; }
        const vh = Number(window.innerHeight) || 768;
        if (r && (r.bottom < 0 || r.top > vh)) { hideSearchResults(); input?.setAttribute?.("aria-expanded", "false"); return; }
        positionSearchResults();
      };
      window.addEventListener("resize", keepSearchInView);
      window.addEventListener("scroll", keepSearchInView, true);
    }
  }

  function init() {
    if (_initialized) return api;
    _initialized = true;
    try { applyUrlParams(); } catch (_) {}
    bindSearchInput();
    bindEvents();
    onRender();
    if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
      setTimeout(() => updateLeagueScrollUi(), 200);
    }
    return api;
  }

  const api = Object.freeze({
    init, onRender, buildSearchIndex, search, applyResult, activeFilters, clearFilter, resetFilters,
    openKpiTarget, openBreakdownModal, syncUrlFromState, applyUrlParams, switchTab, ensureFreshMetrics,
    scrollLeagues, toggleLeagueWrap, updateLeagueScrollUi, updateModeUi, updateSyncIndicators
  });

  if (typeof globalThis !== "undefined" && globalThis) globalThis.AppUiUx = api;
  if (typeof document !== "undefined") {
    try {
      if (document.readyState === "loading" && typeof document.addEventListener === "function") document.addEventListener("DOMContentLoaded", init);
      else init();
    } catch (_) { try { init(); } catch (__) {} }
  }
  return api;
});
