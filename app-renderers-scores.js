/* ═══════════════════════════════════════════════════════════════════════
 * app-renderers-scores.js — Live Scores, Calendar, Standings, Golf & Futures Renderers (UMD)
 * Domain renderer split from app-renderers.js. Host access and shared helpers
 * come from renderer-core.js; app-renderers.js composes the public API.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory(require("./renderer-core.js"));
  } else {
    root.AppRenderersScores = factory(root.RendererCore);
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function(core) {
  "use strict";
  const { getState, getQE, escapeHtml, fmtGameDateTime, fmtOdds, fmtSpread, getGameTimeMs, parseSafeDate, cmpNullableNum, cmpNullableOdds, getAllEspnLeagues, getSportConfig, getEloState, normalizeTeamKey, isGameConcluded, isValidCompletedGame, canonicalRecapKey, infoBtnGame, evaluateAllMatchups, evaluateGolfTournament, safeHref } = core;

  function isGamePlayingSoon(g, windowHours = 3) {
    if (!g || isGameConcluded(g) || isGameLive(g)) return false;
    const ts = Number(g.startTimestamp || 0);
    if (!Number.isFinite(ts) || ts <= 0) return false;
    const diff = ts - Date.now();
    return diff >= -10 * 60 * 1000 && diff <= windowHours * 3600 * 1000;
  }
  function fmtStartsIn(ts) {
    const n = Number(ts);
    if (!Number.isFinite(n) || n <= 0) return "Time TBD";
    const diffMin = Math.round((n - Date.now()) / 60000);
    if (diffMin <= 0) return "Starting now";
    if (diffMin < 60) return `In ${diffMin}m`;
    const h = Math.floor(diffMin / 60), m = diffMin % 60;
    return m ? `In ${h}h ${m}m` : `In ${h}h`;
  }
  function isGameLive(g) {
    if (!g || isGameConcluded(g)) return false;
    if (g.statusState === "in" || g.isLive) return true;
    const st = String(g.status || g.statusDetail || "");
    return /\b(LIVE|HALFTIME|HALF|Q[1-4]|OT|1ST|2ND|3RD|4TH|TOP|BOT|MID|END|INNING)\b/i.test(st);
  }
  function sharpEventLeagueLabel(ev) {
    const lg = String(ev?.league || "").trim();
    const sport = String(ev?.sport || "").toLowerCase();
    const SF = typeof globalThis !== "undefined" ? globalThis.SharpFeed : null;
    if (SF && typeof SF.canonicalLeagueLabel === "function") {
      const mapped = SF.canonicalLeagueLabel(lg, sport);
      if (mapped) return mapped;
    }
    if (/russia - kontinental hockey league|^khl$/i.test(lg)) return "RUSSIA - KONTINENTAL HOCKEY LEAGUE";
    if (/italy - super cup|supercoppa italiana/i.test(lg)) return "ITALY - SUPER CUP";
    if (/premier league/i.test(lg)) return "EPL";
    if (/la liga/i.test(lg)) return "LA LIGA";
    if (/^ncaa$/i.test(lg)) return sport === "football" ? "NCAAF" : (sport === "basketball" ? "NCAAB" : lg.toUpperCase());
    if (lg) return lg.toUpperCase();
    return sport ? sport.toUpperCase() : "—";
  }

  function parentSportLabel(g) {
    const sport = String(g?.sport || "").toLowerCase();
    const league = String(g?.league || "").toUpperCase();
    if (sport === "football" && /NCAAF|COLLEGE/.test(league)) return "FOOTBALL";
    if (sport === "basketball" && /NCAAB|NCAAW|COLLEGE/.test(league)) return "BASKETBALL";
    return (typeof SPORT_CONFIG !== "undefined" && SPORT_CONFIG && SPORT_CONFIG[g?.sport]?.label) || g?.sport || "Sport";
  }
  function renderLiveScoresTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    const allLive = (state.scores || []).filter(g => isGameLive(g));
    const badge = document.getElementById("liveTabBadge");
    if (badge) badge.textContent = String(allLive.length);
    const dot = document.getElementById("liveNavDot");
    if (dot) dot.className = allLive.length ? "h-2 w-2 rounded-full bg-emerald-400 animate-pulse" : "h-2 w-2 rounded-full bg-slate-500";

    const liveFiltered = allLive.filter(g => {
      if (state.sportCat !== "all" && g.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      return true;
    });

    const ls = state.tableSort.liveScores || { col: "time", dir: "asc" };
    const dir = ls.dir === "asc" ? 1 : -1;
    liveFiltered.sort((a, b) => {
      if (ls.col === "matchup") return dir * `${a.awayFull || a.away}@${a.homeFull || a.home}`.localeCompare(`${b.awayFull || b.away}@${b.homeFull || b.home}`);
      if (ls.col === "awayScore") return cmpNullableNum(a.awayScore, b.awayScore, dir);
      if (ls.col === "homeScore") return cmpNullableNum(a.homeScore, b.homeScore, dir);
      if (ls.col === "clock") return dir * String(a.statusDetail || a.clock || a.status || "").localeCompare(String(b.statusDetail || b.clock || b.status || ""));
      if (ls.col === "spread") return cmpNullableNum(a.homeSpread, b.homeSpread, dir);
      if (ls.col === "total") return cmpNullableNum(a.overUnder, b.overUnder, dir);
      if (ls.col === "sportLeague") {
        return dir * (
          String(SPORT_CONFIG[a.sport]?.label || a.sport || "").localeCompare(String(SPORT_CONFIG[b.sport]?.label || b.sport || ""))
          || String(a.league || "").localeCompare(String(b.league || ""))
          || (getGameTimeMs(a) - getGameTimeMs(b))
          || String(a.away || "").localeCompare(String(b.away || ""))
        );
      }
      return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || String(a.away || "").localeCompare(String(b.away || "")));
    });

    const countBadge = document.getElementById("liveGamesCountBadge");
    if (countBadge) countBadge.textContent = `${liveFiltered.length} live`;
    const syncTxt = document.getElementById("liveLastSyncText");
    if (syncTxt) syncTxt.textContent = state.liveLastUpdated ? `Last sync: ${new Date(state.liveLastUpdated).toLocaleTimeString()}` : (state.lastUpdated ? `Last sync: ${new Date(state.lastUpdated).toLocaleTimeString()}` : "Last sync: —");

    const tbody = document.getElementById("liveScoresTableBody");
    if (tbody) {
      if (!liveFiltered.length) {
        tbody.innerHTML = `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400">No live games in progress right now. Checking ESPN every 60s...</td></tr>`;
      } else {
        tbody.innerHTML = liveFiltered.map(g => {
      const sportLbl = parentSportLabel(g);
      const clockText = g.statusDetail || (g.clock ? `${g.clock}${g.period ? ` · P${g.period}` : ""}` : g.status) || "LIVE";
      return `
        <tr data-game-id="${escapeHtml(g.id)}" class="live-score-row cursor-pointer hover:bg-slate-800/40 transition">
          <td class="px-4 py-3">
            <div class="flex items-center gap-2">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">${escapeHtml(sportLbl)}</span>
              <span class="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-sky-400">${escapeHtml(g.league)}</span>
            </div>
          </td>
          <td class="px-3 py-3">
            <div class="flex items-center gap-1.5 font-semibold text-white"><span>${escapeHtml(g.awayFull || g.away)} @ ${escapeHtml(g.homeFull || g.home)}</span>${infoBtnGame(g.id)}</div>
            <div class="text-[10px] text-slate-400">${escapeHtml(g.awayRecord || "—")} vs ${escapeHtml(g.homeRecord || "—")}${g.situation ? ` · ${escapeHtml(g.situation)}` : ""}</div>
          </td>
          <td class="px-3 py-3 text-right font-bold text-base ${Number(g.awayScore) > Number(g.homeScore) ? "text-emerald-400" : "text-slate-200"}">${Number.isFinite(Number(g.awayScore)) ? Number(g.awayScore) : 0}</td>
          <td class="px-3 py-3 text-right font-bold text-base ${Number(g.homeScore) > Number(g.awayScore) ? "text-emerald-400" : "text-slate-200"}">${Number.isFinite(Number(g.homeScore)) ? Number(g.homeScore) : 0}</td>
          <td class="px-3 py-3">
            <span class="inline-flex items-center gap-1.5 rounded-md bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
              <span class="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse"></span>
              ${escapeHtml(clockText)}
            </span>
          </td>
          <td class="px-3 py-3 text-right text-indigo-300">${g.homeSpread !== null && g.homeSpread !== undefined ? fmtSpread(g.homeSpread) : "—"}</td>
          <td class="px-4 py-3 text-right text-amber-300">${g.overUnder !== null && g.overUnder !== undefined && g.overUnder !== "" ? escapeHtml(String(g.overUnder)) : "—"}</td>
        </tr>`;
    }).join("");
      }
    }
    const soonGames = (state.scores || []).filter(g => isGamePlayingSoon(g, 3)).filter(g => {
      if (state.sportCat !== "all" && g.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      return true;
    });
    const ps = state.tableSort.playingSoon || { col: "startsIn", dir: "asc" };
    const pDir = ps.dir === "asc" ? 1 : -1;
    soonGames.sort((a, b) => {
      if (ps.col === "sportLeague") {
        return pDir * (String(SPORT_CONFIG[a.sport]?.label || a.sport || "").localeCompare(String(SPORT_CONFIG[b.sport]?.label || b.sport || "")) || String(a.league || "").localeCompare(String(b.league || "")) || ((a.startTimestamp || 0) - (b.startTimestamp || 0)));
      }
      if (ps.col === "matchup") return pDir * `${a.awayFull || a.away}@${a.homeFull || a.home}`.localeCompare(`${b.awayFull || b.away}@${b.homeFull || b.home}`);
      if (ps.col === "awayMl") return cmpNullableOdds(a.awayMl, b.awayMl, pDir);
      if (ps.col === "homeMl") return cmpNullableOdds(a.homeMl, b.homeMl, pDir);
      if (ps.col === "spread") return cmpNullableNum(a.homeSpread, b.homeSpread, pDir);
      if (ps.col === "total") return cmpNullableNum(a.overUnder, b.overUnder, pDir);
      return pDir * (((a.startTimestamp || 0) - (b.startTimestamp || 0)) || String(SPORT_CONFIG[a.sport]?.label || a.sport || "").localeCompare(String(SPORT_CONFIG[b.sport]?.label || b.sport || "")) || String(a.league || "").localeCompare(String(b.league || "")));
    });
    const soonBadge = document.getElementById("playingSoonCountBadge");
    if (soonBadge) soonBadge.textContent = `${soonGames.length} soon`;
    const soonBody = document.getElementById("playingSoonTableBody");
    if (soonBody) {
      const soonEvalMap = soonGames.length ? new Map(evaluateAllMatchups(soonGames).map(m => [m.id, m])) : new Map();
      soonBody.innerHTML = soonGames.length ? soonGames.map(g => {
        const sportLbl = parentSportLabel(g);
        const evG = soonEvalMap.get(g.id);
        const pAway = evG && Number.isFinite(evG.mlAwayProb) ? `${(evG.mlAwayProb * 100).toFixed(1)}%` : "";
        const pHome = evG && Number.isFinite(evG.mlHomeProb) ? `${(evG.mlHomeProb * 100).toFixed(1)}%` : "";
        return `
          <tr data-game-id="${escapeHtml(g.id)}" class="live-score-row cursor-pointer hover:bg-slate-800/40 transition">
            <td class="px-4 py-3"><span class="rounded-md bg-amber-500/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">${escapeHtml(fmtStartsIn(g.startTimestamp))}</span></td>
            <td class="px-3 py-3"><div class="flex items-center gap-2"><span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300">${escapeHtml(sportLbl)}</span><span class="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-semibold text-sky-400">${escapeHtml(g.league)}</span></div></td>
            <td class="px-3 py-3"><div class="flex items-center gap-1.5 font-semibold text-white"><span>${escapeHtml(g.awayFull || g.away)} @ ${escapeHtml(g.homeFull || g.home)}</span>${infoBtnGame(g.id)}</div><div class="text-[10px] text-slate-400">${escapeHtml(fmtGameDateTime(g.startTimestamp, g.date, g.status))}</div></td>
            <td class="px-3 py-3 text-right text-sky-300"><div>${fmtOdds(g.awayMl)}</div>${pAway ? `<div class="text-[10px] text-slate-400">${pAway} Win</div>` : ""}</td>
            <td class="px-3 py-3 text-right text-sky-300"><div>${fmtOdds(g.homeMl)}</div>${pHome ? `<div class="text-[10px] text-slate-400">${pHome} Win</div>` : ""}</td>
            <td class="px-3 py-3 text-right text-indigo-300">${g.homeSpread !== null && g.homeSpread !== undefined ? fmtSpread(g.homeSpread) : "—"}</td>
            <td class="px-4 py-3 text-right text-amber-300">${g.overUnder !== null && g.overUnder !== undefined && g.overUnder !== "" ? escapeHtml(String(g.overUnder)) : "—"}</td>
          </tr>`;
      }).join("") : `<tr><td colspan="7" class="px-4 py-8 text-center text-slate-400">No upcoming games starting within the next 3 hours.</td></tr>`;
    }
  }

  function renderCalendarTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    const container = document.getElementById("calendarGridContainer");
    const badge = document.getElementById("calendarCountBadge");
    if (!container) return;
    const now = new Date();
    const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const tmr = new Date(now.getTime() + 86400000);
    const tomorrowKey = `${tmr.getFullYear()}-${String(tmr.getMonth() + 1).padStart(2, "0")}-${String(tmr.getDate()).padStart(2, "0")}`;
    const q = (state.calendarSearch || "").trim().toLowerCase();
    const dateFilter = state.calendarDateFilter || "ALL";
    const statusFilter = state.calendarStatusFilter || "ALL";

    const filtered = (state.scores || []).filter(g => {
      if (state.sportCat !== "all" && g.sport !== state.sportCat) return false;
      if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
      const concluded = isGameConcluded(g);
      const live = isGameLive(g);
      if (statusFilter === "UPCOMING" && (concluded || live)) return false;
      if (statusFilter === "LIVE" && !live) return false;
      if (statusFilter === "FINAL" && !concluded) return false;
      const d = parseSafeDate(g.startTimestamp, g.date || g.dateIso);
      const gKey = d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : todayKey;
      if (dateFilter === "TODAY" && gKey !== todayKey) return false;
      if (dateFilter === "TOMORROW" && gKey !== tomorrowKey) return false;
      if (dateFilter === "NEXT7" && (!d || d.getTime() < now.getTime() - 3600000 || d.getTime() > now.getTime() + 7 * 86400000)) return false;
      if (dateFilter === "PAST" && !concluded) return false;
      if (q) {
        const hay = `${g.awayFull || g.away} ${g.homeFull || g.home} ${g.league} ${g.sport} ${g.eventTitle || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => getGameTimeMs(a) - getGameTimeMs(b));

    if (badge) badge.textContent = `${filtered.length} events`;
    if (!filtered.length) {
      container.innerHTML = `<div class="rounded-xl border border-slate-800 bg-slate-900/40 p-8 text-center text-xs text-slate-400">No calendar events match the current filters.</div>`;
      return;
    }

    const groups = new Map();
    for (const g of filtered) {
      const d = parseSafeDate(g.startTimestamp, g.date || g.dateIso);
      const key = d ? d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric" }) : "Date TBD";
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(g);
    }

    container.innerHTML = Array.from(groups.entries()).map(([dateLabel, items]) => `
      <div>
        <div class="mb-2 flex items-center justify-between border-b border-slate-800 pb-1.5">
          <h3 class="text-xs font-bold uppercase tracking-wider text-sky-300">${escapeHtml(dateLabel)}</h3>
          <span class="text-[11px] text-slate-400 tabular-nums">${items.length} event${items.length === 1 ? "" : "s"}</span>
        </div>
        <div class="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
          ${items.map(g => {
            const live = isGameLive(g);
            const concluded = isGameConcluded(g);
            const badgeCls = live
              ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40"
              : (concluded ? "bg-slate-800 text-slate-400" : "bg-sky-500/15 text-sky-300");
            const d = parseSafeDate(g.startTimestamp, g.date || g.dateIso);
            const timeStr = d ? d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : (g.status || "TBD");
            const isRacing = g.sport === "racing";
            const scoreCell = (v, ml) => {
              if (!(live || concluded)) return fmtOdds(ml);
              if (isRacing) { const n = Number(v); return (n === 0 || n === 1) ? "—" : escapeHtml(String(v)); }
              return escapeHtml(String(v ?? 0));
            };
            return `
              <div data-game-id="${escapeHtml(g.id)}" class="market-row cursor-pointer rounded-xl border border-slate-800 bg-slate-900/60 p-3 hover:border-sky-500/40 hover:bg-slate-800/50 transition">
                <div class="flex items-center justify-between gap-2 text-[11px]">
                  <span class="rounded bg-slate-800 px-1.5 py-0.5 font-bold text-sky-400">${escapeHtml(g.league)}</span>
                  <span class="rounded-full px-2 py-0.5 text-[10px] font-semibold ${badgeCls}">${escapeHtml(live ? "LIVE" : (concluded ? "FINAL" : timeStr))}</span>
                </div>
                <div class="mt-2 flex items-center justify-between text-xs font-semibold text-white">
                  <span class="truncate">${escapeHtml(g.awayFull || g.away)}</span>
                  <span class="tabular-nums text-slate-300">${scoreCell(g.awayScore, g.awayMl)}</span>
                </div>
                <div class="mt-1 flex items-center justify-between text-xs font-semibold text-white">
                  <span class="truncate">${escapeHtml(g.homeFull || g.home)}</span>
                  <span class="tabular-nums text-slate-300">${scoreCell(g.homeScore, g.homeMl)}</span>
                </div>
                <div class="mt-2 flex items-center justify-between text-[10px] text-slate-400">
                  <span class="truncate">${escapeHtml(g.status || "")}</span>
                  <span>${g.overUnder ? escapeHtml(`O/U ${g.overUnder}`) : (g.homeSpread ? escapeHtml(`Spr ${g.homeSpread}`) : "")}</span>
                </div>
              </div>`;
          }).join("")}
        </div>
      </div>
    `).join("");
  }

  function renderRecapAndStandingsTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    const recapBox = document.getElementById("matchRecapContainer");
    const recapBadge = document.getElementById("recapCountBadge");
    const standingsBox = document.getElementById("standingsContainer");
    const leagueSel = document.getElementById("standingsLeagueSelect");
    const rq = (state.recapSearch || "").trim().toLowerCase();
    const hasFinalScore = (g) => {
      const hs = g && g.homeScore, as = g && g.awayScore;
      const ok = (v) => v !== null && v !== undefined && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v));
      return ok(hs) && ok(as);
    };

    // 1. Match Recaps
    if (recapBox) {
      const seenRecap = new Set();
      const finals = (state.scores || []).filter(g => {
        if (!isValidCompletedGame(g)) return false;
        if (!hasFinalScore(g)) return false;
        if (state.sportCat !== "all" && g.sport !== state.sportCat) return false;
        if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
        if (rq) {
          const hay = `${g.awayFull || g.away} ${g.homeFull || g.home} ${g.league} ${g.sport}`.toLowerCase();
          if (!hay.includes(rq)) return false;
        }
        const dedupeKey = canonicalRecapKey(g);
        if (dedupeKey) {
          if (seenRecap.has(dedupeKey)) return false;
          seenRecap.add(dedupeKey);
        }
        return true;
      }).sort((a, b) => getGameTimeMs(b, 0) - getGameTimeMs(a, 0));

      if (recapBadge) recapBadge.textContent = `${finals.length} finals`;
      const newsStrip = (state.news && state.news.length)
        ? `<div class="mb-2 rounded-xl border border-sky-500/20 bg-sky-500/5 p-2.5"><div class="mb-1 text-[10px] font-bold uppercase tracking-wider text-sky-400">ESPN Now Wire</div><div class="space-y-1">${state.news.slice(0, 4).map(n => `<div class="truncate text-[11px] text-slate-300"><span class="text-slate-500">[${escapeHtml(n.category)}]</span> ${safeHref(n.link) ? `<a href="${escapeHtml(safeHref(n.link))}" target="_blank" rel="noopener" class="hover:text-sky-300 underline decoration-slate-700">${escapeHtml(n.headline)}</a>` : escapeHtml(n.headline)}</div>`).join("")}</div></div>`
        : "";
      if (!finals.length) {
        recapBox.innerHTML = `<div class="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-400">No completed matches available for the current filter.</div>`;
      } else {
        recapBox.innerHTML = newsStrip + finals.slice(0, 80).map(g => {
          const aw = Number(g.awayScore);
          const hm = Number(g.homeScore);
          const lowerWins = g.sport === "golf" || g.sport === "racing";
          const winner = lowerWins
            ? (aw < hm ? (g.awayFull || g.away) : (hm < aw ? (g.homeFull || g.home) : "Draw"))
            : (aw > hm ? (g.awayFull || g.away) : (hm > aw ? (g.homeFull || g.home) : "Draw"));
          const totalPts = aw + hm;
          const ouRes = g.overUnder ? (totalPts > g.overUnder ? `OVER ${g.overUnder}` : (totalPts < g.overUnder ? `UNDER ${g.overUnder}` : `PUSH ${g.overUnder}`)) : "";
          // Use only frozen pregame model probability. Final Elo and market odds
          // include post-game information and must not be labeled model accuracy.
          const snap = state.pregameSnapshots?.[g.id];
          const steam = state.marketSteamHistory?.[g.id];
          const snapProb = snap && snap.modelHomeProb !== null && snap.modelHomeProb !== undefined && Number.isFinite(Number(snap.modelHomeProb)) ? Number(snap.modelHomeProb) : null;
          const steamProb = steam && steam.modelProbHome !== null && steam.modelProbHome !== undefined && Number.isFinite(Number(steam.modelProbHome)) ? Number(steam.modelProbHome) : null;
          const modelHomeProb = snapProb !== null ? snapProb : steamProb;
          const hasDecisiveModel = !lowerWins && hm !== aw && modelHomeProb !== null && Math.abs(modelHomeProb - 0.5) >= 0.02;
          const modelFavHome = hasDecisiveModel ? modelHomeProb >= 0.5 : null;
          const homeWon = lowerWins ? (hm < aw) : (hm > aw);
          const modelHit = hasDecisiveModel ? (homeWon === modelFavHome) : null;
          return `
            <div data-game-id="${escapeHtml(g.id)}" class="market-row cursor-pointer rounded-xl border border-slate-800 bg-slate-900/60 p-3 hover:border-slate-700 transition">
              <div class="flex items-center justify-between text-[11px]">
                <span class="font-bold text-sky-400">${escapeHtml(g.league)} · ${escapeHtml(fmtGameDateTime(g.startTimestamp, g.date || g.dateIso, g.status))}</span>
                ${modelHit !== null ? `<span class="rounded-full px-2 py-0.5 text-[10px] font-semibold ${modelHit ? "bg-emerald-500/20 text-emerald-300" : "bg-rose-500/20 text-rose-300"}">${modelHit ? "Model Hit" : "Model Miss"}</span>` : ""}
              </div>
              <div class="mt-2 grid grid-cols-3 items-center gap-2 text-xs">
                <div class="${aw > hm ? "font-bold text-white" : "text-slate-400"}">${escapeHtml(g.awayFull || g.away)} <span class="ml-1 tabular-nums text-sm">${aw}</span></div>
                <div class="text-center text-[10px] text-slate-500">FINAL</div>
                <div class="text-right ${hm > aw ? "font-bold text-white" : "text-slate-400"}"><span class="mr-1 tabular-nums text-sm">${hm}</span> ${escapeHtml(g.homeFull || g.home)}</div>
              </div>
              <div class="mt-1.5 flex items-center justify-between text-[10px] text-slate-400">
                <span>Winner: <strong class="text-slate-200">${escapeHtml(winner)}</strong> (Total ${totalPts})</span>
                <span>${escapeHtml(ouRes)}</span>
              </div>
            </div>`;
        }).join("");
      }
    }

    // 2. League Standings (ESPN official flat rows + derived from scores fallback)
    if (standingsBox) {
      const officialRows = (state.standings || []).filter(s => {
        if (state.sportCat !== "all" && s.sport !== state.sportCat) return false;
        if (state.leagueFilter !== "ALL" && String(s.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) return false;
        return true;
      });
      const officialByLeague = new Map();
      for (const r of officialRows) {
        const lg = r.league || r.sport;
        if (!officialByLeague.has(lg)) officialByLeague.set(lg, { league: lg, sportCat: r.sport, groupsMap: new Map() });
        const lb = officialByLeague.get(lg);
        const gName = r.group || lg;
        if (!lb.groupsMap.has(gName)) lb.groupsMap.set(gName, []);
        lb.groupsMap.get(gName).push(r);
      }

      const derivedMap = new Map();
      if (!officialByLeague.size) {
        const seenDerived = new Set();
        for (const g of (state.scores || [])) {
          if (!isValidCompletedGame(g)) continue;
          const derivedKey = canonicalRecapKey(g);
          if (derivedKey) { if (seenDerived.has(derivedKey)) continue; seenDerived.add(derivedKey); }
          if (state.sportCat !== "all" && g.sport !== state.sportCat) continue;
          if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) continue;
          if (!hasFinalScore(g)) continue;
          const lg = g.league || g.sport;
          if (!derivedMap.has(lg)) derivedMap.set(lg, { sportCat: g.sport, league: lg, teams: new Map() });
          const rec = derivedMap.get(lg);
          const aw = Number(g.awayScore), hm = Number(g.homeScore);
          const ensureT = (name) => {
            if (!rec.teams.has(name)) rec.teams.set(name, { team: name, teamFull: name, wins: 0, losses: 0, ties: 0, pf: 0, pa: 0 });
            return rec.teams.get(name);
          };
          const tA = ensureT(g.awayFull || g.away);
          const tH = ensureT(g.homeFull || g.home);
          tA.pf += aw; tA.pa += hm; tH.pf += hm; tH.pa += aw;
          if (aw > hm) { tA.wins++; tH.losses++; }
          else if (hm > aw) { tH.wins++; tA.losses++; }
          else { tA.ties++; tH.ties++; }
        }
      }
      const leagueBlocks = officialByLeague.size
        ? Array.from(officialByLeague.values()).map(lb => ({
            league: lb.league,
            sportCat: lb.sportCat,
            groups: Array.from(lb.groupsMap.entries()).map(([name, rows]) => ({
              name,
              rows: rows.slice().sort((a, b) => (b.winPct || 0) - (a.winPct || 0) || (b.diff || 0) - (a.diff || 0))
            }))
          }))
        : Array.from(derivedMap.values()).map(d => ({
            league: d.league,
            sportCat: d.sportCat,
            groups: [{
              name: `${d.league} Recent Form Standings`,
              rows: Array.from(d.teams.values()).map(t => {
                const gp = t.wins + t.losses + t.ties;
                return { ...t, winPct: gp ? Number((((t.wins + 0.5 * t.ties) / gp) * 100).toFixed(1)) : 0, diff: t.pf - t.pa };
              }).sort((a, b) => b.winPct - a.winPct || b.diff - a.diff)
            }]
          }));

      if (leagueSel) {
        const cur = state.standingsLeagueFilter || "ALL";
        const opts = ["ALL", ...Array.from(new Set(leagueBlocks.map(b => b.league)))];
        leagueSel.innerHTML = opts.map(o => `<option value="${escapeHtml(o)}"${o === cur ? " selected" : ""}>${o === "ALL" ? "All Leagues" : escapeHtml(o)}</option>`).join("");
      }

      const visibleBlocks = leagueBlocks.filter(b => (state.standingsLeagueFilter || "ALL") === "ALL" || b.league === state.standingsLeagueFilter);
      if (!visibleBlocks.length) {
        standingsBox.innerHTML = `<div class="rounded-xl border border-slate-800 bg-slate-900/40 p-6 text-center text-xs text-slate-400">Click "Refresh ESPN" to sync official league standings.</div>`;
      } else {
        standingsBox.innerHTML = visibleBlocks.map(b => b.groups.slice(0, 4).map(grp => `
          <div class="rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
            <div class="flex items-center justify-between bg-slate-900 px-3 py-2 text-xs font-semibold text-white">
              <span>${escapeHtml(b.league)}${grp.name && grp.name !== b.league ? ` · ${escapeHtml(grp.name)}` : ""}</span>
              <span class="text-[10px] text-slate-400">${grp.rows.length} teams</span>
            </div>
            <table class="w-full text-left text-xs">
              <thead class="border-b border-slate-800 text-[10px] uppercase text-slate-400">
                <tr>
                  <th class="px-3 py-1.5">#</th>
                  <th class="px-2 py-1.5">Team</th>
                  <th class="px-2 py-1.5 whitespace-nowrap text-right">${/soccer/i.test(String(b.sportCat || "")) || /soccer/i.test(String(b.league || "")) ? "W-L-D" : "W-L"}</th>
                  <th class="px-2 py-1.5 text-right">Win%</th>
                  <th class="px-2 py-1.5 text-right">Diff</th>
                  <th class="px-3 py-1.5 text-right">Elo</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-800/50">
                ${grp.rows.slice(0, 16).map((r, idx) => {
                  const elo = Math.round(Number(getEloState(`${b.sportCat}:${normalizeTeamKey(r.teamFull || r.team)}`)) || 1500);
                  const diffVal = Number(r.diff || 0);
                  const pctVal = Number(r.winPct || 0);
                  const pctDisp = pctVal <= 1 && pctVal > 0 ? (pctVal * 100).toFixed(1) : pctVal.toFixed(1);
                  return `
                    <tr class="hover:bg-slate-800/30">
                      <td class="px-3 py-1.5 text-slate-400 tabular-nums">${idx + 1}</td>
                      <td class="px-2 py-1.5 font-medium text-slate-200">${escapeHtml(r.teamFull || r.team)}</td>
                      <td class="px-2 py-1.5 whitespace-nowrap text-right tabular-nums text-slate-300">${r.wins}-${r.losses}${r.ties ? `-${r.ties}` : ""}</td>
                      <td class="px-2 py-1.5 text-right tabular-nums text-slate-300">${pctDisp}%</td>
                      <td class="px-2 py-1.5 text-right tabular-nums ${diffVal >= 0 ? "text-emerald-400" : "text-rose-400"}">${diffVal >= 0 ? `+${diffVal}` : diffVal}</td>
                      <td class="px-3 py-1.5 text-right tabular-nums font-semibold text-sky-300">${elo}</td>
                    </tr>`;
                }).join("")}
              </tbody>
            </table>
          </div>
        `).join("")).join("");
      }
    }
  }

  function renderGolfTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    const pillsEl = document.getElementById("golfTournamentPills");
    const hdrEl = document.getElementById("golfTournamentHeader");
    const tbody = document.getElementById("golfLeaderboardBody");
    if (!tbody) return;
    let tours = Array.isArray(state.golfTournaments) ? state.golfTournaments : [];
    if (state.leagueFilter && state.leagueFilter !== "ALL") {
      const lgFiltered = tours.filter(t => String(t.league || "").toUpperCase() === state.leagueFilter.toUpperCase());
      if (lgFiltered.length) tours = lgFiltered;
    }
    if (!tours.length) {
      if (pillsEl) pillsEl.innerHTML = "";
      if (hdrEl) hdrEl.textContent = "No golf tournaments loaded. Click Refresh ESPN to sync PGA/LPGA/LIV leaderboards.";
      tbody.innerHTML = `<tr><td colspan="15" class="px-4 py-8 text-center text-slate-400">No golf tournament data available.</td></tr>`;
      return;
    }
    if (!state.selectedGolfTournamentId || !tours.some(t => t.id === state.selectedGolfTournamentId)) {
      state.selectedGolfTournamentId = tours[0].id;
    }
    const activeTour = tours.find(t => t.id === state.selectedGolfTournamentId) || tours[0];
    if (pillsEl) {
      pillsEl.innerHTML = tours.map(t => {
        const active = t.id === activeTour.id;
        return `<button type="button" data-golf-id="${escapeHtml(t.id)}" class="golf-tour-pill rounded-full px-3 py-1 text-xs font-semibold transition ${active ? "bg-[#A8C7FA] text-[#062E6F]" : "bg-slate-800 text-slate-300 hover:bg-slate-700"}">${escapeHtml(t.league)}: ${escapeHtml(t.name)}</button>`;
      }).join("");
    }
    if (hdrEl) {
      hdrEl.innerHTML = `
        <div class="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span class="font-bold text-white text-sm">${escapeHtml(activeTour.name)}</span>
            <span class="ml-2 rounded bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">${escapeHtml(activeTour.league)}</span>
            <span class="ml-2 text-slate-400">${escapeHtml(activeTour.venue || "Course TBD")}</span>
          </div>
          <div class="flex flex-wrap items-center gap-3 text-[11px] tabular-nums">
            <span>Status: <strong class="text-sky-300">${escapeHtml(activeTour.status || "Scheduled")}</strong></span>
            <span>Round: <strong class="text-white">R${activeTour.currentRound || activeTour.round || 1}</strong></span>
            ${activeTour.purse ? `<span>Purse: <strong class="text-emerald-300">${escapeHtml(typeof activeTour.purse === "number" ? `$${(activeTour.purse / 1e6).toFixed(1)}M` : String(activeTour.purse))}</strong></span>` : ""}
            <span>Field: <strong class="text-white">${activeTour.players?.length || 0} players</strong></span>
          </div>
        </div>`;
    }

    const evalRes = typeof evaluateGolfTournament === "function"
      ? evaluateGolfTournament(activeTour, { trials: 1600 })
      : null;
    const evaluated = Array.isArray(evalRes)
      ? evalRes
      : (Array.isArray(evalRes?.evaluatedPlayers) && evalRes.evaluatedPlayers.length
        ? evalRes.evaluatedPlayers
        : (activeTour.players || []).map((pl, idx) => ({ ...pl, winProbPct: null, top5ProbPct: null, top10ProbPct: null, makeCutProbPct: null, projToParDisplay: pl.toParDisplay || "E", projSgRound: null, fairWinOdds: null, pos: pl.pos || String(idx + 1) })));

    const gq = (state.golfSearch || "").trim().toLowerCase();
    const sortBy = state.golfSort || "winProb";
    const rows = evaluated.filter(r => !gq || `${r.name} ${r.country || ""}`.toLowerCase().includes(gq));
    rows.sort((a, b) => {
      if (sortBy === "pos") return (Number(String(a.pos).replace(/\D/g, "")) || 999) - (Number(String(b.pos).replace(/\D/g, "")) || 999);
      if (sortBy === "projToPar") return (a.projToPar ?? 99) - (b.projToPar ?? 99);
      if (sortBy === "top10") return (b.top10ProbPct || 0) - (a.top10ProbPct || 0);
      if (sortBy === "makeCut") return (b.makeCutProbPct || 0) - (a.makeCutProbPct || 0);
      return (b.winProbPct || 0) - (a.winProbPct || 0);
    });

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="15" class="px-4 py-6 text-center text-slate-400">No golfers match your search.</td></tr>`;
      return;
    }
    tbody.innerHTML = rows.map(r => {
      const rds = Array.isArray(r.rounds) ? r.rounds : [];
      const toParCls = (r.toPar ?? 0) < 0 ? "text-emerald-400" : ((r.toPar ?? 0) > 0 ? "text-rose-400" : "text-slate-300");
      return `
        <tr class="hover:bg-slate-800/40 transition">
          <td class="px-3 py-2 font-semibold text-slate-300 tabular-nums">${escapeHtml(String(r.pos || "—"))}</td>
          <td class="px-3 py-2 font-semibold text-white">${escapeHtml(r.name)}${r.country ? ` <span class="text-[10px] font-normal text-slate-400">(${escapeHtml(r.country)})</span>` : ""}</td>
          <td class="px-2.5 py-2 text-right font-bold tabular-nums ${toParCls}">${escapeHtml(r.toParDisplay || "E")}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-400">${escapeHtml(String(r.thru || "—"))}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-300">${escapeHtml(String(rds[0] ?? "—"))}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-300">${rds[1] ?? "—"}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-300">${rds[2] ?? "—"}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-300">${rds[3] ?? "—"}</td>
          <td class="px-2.5 py-2 text-right font-semibold tabular-nums text-sky-300">${escapeHtml(r.projToParDisplay || "E")}</td>
          <td class="px-2.5 py-2 text-right tabular-nums ${(Number(r.projSgRound) || 0) >= 0 ? "text-emerald-400" : "text-rose-400"}">${r.projSgRound !== null && r.projSgRound !== undefined && r.projSgRound !== "" && Number.isFinite(Number(r.projSgRound)) ? `${Number(r.projSgRound) >= 0 ? "+" : ""}${Number(r.projSgRound).toFixed(2)}` : "—"}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-200">${r.makeCutProbPct !== null && r.makeCutProbPct !== undefined && Number.isFinite(Number(r.makeCutProbPct)) ? `${Number(r.makeCutProbPct).toFixed(1)}%` : "—"}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-slate-200">${r.top10ProbPct !== null && r.top10ProbPct !== undefined && Number.isFinite(Number(r.top10ProbPct)) ? `${Number(r.top10ProbPct).toFixed(1)}%` : "—"}</td>
          <td class="px-2.5 py-2 text-right tabular-nums text-sky-300">${r.top5ProbPct !== null && r.top5ProbPct !== undefined && Number.isFinite(Number(r.top5ProbPct)) ? `${Number(r.top5ProbPct).toFixed(1)}%` : "—"}</td>
          <td class="px-2.5 py-2 text-right font-bold tabular-nums text-emerald-400">${r.winProbPct !== null && r.winProbPct !== undefined && Number.isFinite(Number(r.winProbPct)) ? `${Number(r.winProbPct).toFixed(1)}%` : "—"}</td>
          <td class="px-3 py-2 text-right tabular-nums text-slate-300">${fmtOdds(r.fairWinOdds)}</td>
        </tr>`;
    }).join("");
  }

  function renderFuturesTab() {
    const state = getState(), ratingStore = getQE().ratingStore, ALL_ESPN_LEAGUES = getAllEspnLeagues(), SPORT_CONFIG = getSportConfig();
    // Render flat ESPN API Odds Table
    const oddsRows = [];
    const provNames = new Set();
    const hidePinnacle = state.hidePinnacleOdds === true;
    let hiddenPinnacleRows = 0;
    const isPinnacleQuote = (obj) => /pinnacle|sharp\s*feed/i.test(`${obj?.providerName || obj?.provider || obj?.book || obj?.bookLabel || obj?.sportsbook || ""}`);
    const displayedSharpEventKeys = new Set();
    const MD = (typeof MarketDisplay !== "undefined" && MarketDisplay) || (typeof window !== "undefined" && window.MarketDisplay) || (typeof globalThis !== "undefined" && globalThis.MarketDisplay) || null;
    const oddsBookLabel = (name) => { const raw = String(name || "").trim(); if (!raw) return ""; return MD && typeof MD.canonicalBookName === "function" ? (MD.canonicalBookName(raw) || raw) : (/^pinnacle$/i.test(raw) ? "Pinnacle Odds" : raw); };
    const feedState = state.sharpFeed && typeof state.sharpFeed === "object" ? state.sharpFeed : null;
    const sharpFeedSourceLabel = "Pinnacle sharp feed";
    for (const g of state.scores) {
      if (isGameConcluded(g)) continue;
      if (state.sportCat !== "all" && g.sport !== state.sportCat) continue;
      if (state.leagueFilter !== "ALL" && String(g.league || "").toUpperCase() !== state.leagueFilter.toUpperCase()) continue;
      const books = Array.isArray(g.allOdds) && g.allOdds.length ? g.allOdds : [
        { providerId: "sb", providerName: "Scoreboard Embedded", awayMl: g.awayMl, homeMl: g.homeMl, spread: g.homeSpread, homeSpreadOdds: g.homeSpreadOdds ?? null, awaySpreadOdds: g.awaySpreadOdds ?? null, overUnder: g.overUnder }
      ];
      for (const b of books) {
        const bookLabel = oddsBookLabel(b.providerName);
        const isSharpFeedBook = Boolean(b && (b.sharp === true || b.sharpSource === "sportsdata-worker"));
        // Hide Pinnacle and every Pinnacle-backed Sharp Feed quote/CLOSE row.
        if (hidePinnacle && (isSharpFeedBook || isPinnacleQuote(b) || bookLabel === "Pinnacle Odds")) { hiddenPinnacleRows++; continue; }
        provNames.add(bookLabel);
        if (b.providerName && b.providerName !== bookLabel) provNames.add(b.providerName);
        if (isSharpFeedBook && g.sharpBenchmark && g.sharpBenchmark.eventKey) {
          displayedSharpEventKeys.add(String(g.sharpBenchmark.eventKey));
        }
        oddsRows.push({
          gameId: g.id,
          startTimestamp: getGameTimeMs(g),
          league: g.league,
          matchup: `${g.awayFull || g.away} @ ${g.homeFull || g.home}`,
          gameDateTime: fmtGameDateTime(g.startTimestamp, g.date, g.status),
          away: g.away,
          home: g.home,
          providerName: b.providerName,
          bookLabel,
          awayMl: b.awayMl,
          homeMl: b.homeMl,
          spread: b.spread,
          homeSpreadOdds: b.homeSpreadOdds ?? null,
          awaySpreadOdds: b.awaySpreadOdds ?? null,
          overUnder: b.overUnder,
          apiSource: isSharpFeedBook ? sharpFeedSourceLabel : (g.source === "ESPN" ? "ESPN Core/Site v2" : "Cached ESPN"),
          sharpFeed: isSharpFeedBook
        });
      }
    }
    // Add Pinnacle sharp feed events that did not match a dashboard game.
    // Events already shown as a game Pinnacle row are skipped to avoid duplicates.
    const sharpEvents = Array.isArray(feedState?.events) ? feedState.events : [];
    const nowMs = Date.now();
    for (const ev of sharpEvents) {
      if (!ev || typeof ev !== "object") continue;
      // Standalone sharp feed events are Pinnacle-backed; hide all when Pinnacle is hidden.
      if (hidePinnacle) { hiddenPinnacleRows++; continue; }
      const eventKey = String(ev.eventKey || "");
      if (eventKey && displayedSharpEventKeys.has(eventKey)) continue;
      const sport = String(ev.sport || "").toLowerCase();
      if (state.sportCat !== "all" && sport !== String(state.sportCat).toLowerCase()) continue;
      const leagueLabel = sharpEventLeagueLabel(ev);
      if (state.leagueFilter !== "ALL" && leagueLabel !== String(state.leagueFilter).toUpperCase()) continue;
      const rawStart = Number(ev.startMs);
      const startMs = Number.isFinite(rawStart) && rawStart > 0 ? (rawStart < 1e12 ? rawStart * 1000 : rawStart) : null;
      if (startMs !== null && startMs < nowMs - 12 * 3600 * 1000) continue;
      const latest = ev.latest && typeof ev.latest === "object" ? ev.latest : ev;
      const pick = (key) => (latest[key] !== undefined && latest[key] !== null ? latest[key] : (ev[key] ?? null));
      const providerName = String(ev.provider || "Pinnacle");
      const bookLabel = oddsBookLabel(providerName);
      provNames.add(bookLabel);
      if (providerName && providerName !== bookLabel) provNames.add(providerName);
      oddsRows.push({
        gameId: "",
        startTimestamp: startMs,
        league: leagueLabel,
        matchup: `${ev.away || ""} @ ${ev.home || ""}`,
        gameDateTime: startMs !== null ? fmtGameDateTime(startMs, "", ev.started ? "Started" : "") : "Date TBD",
        away: ev.away || "",
        home: ev.home || "",
        providerName,
        bookLabel,
        awayMl: pick("awayMl"),
        homeMl: pick("homeMl"),
        spread: pick("spread"),
        homeSpreadOdds: pick("spreadOdds"),
        awaySpreadOdds: pick("awaySpreadOdds"),
        overUnder: pick("total"),
        apiSource: sharpFeedSourceLabel,
        sharpFeed: true
      });
    }
    // Futures rows can carry books (for example ESPN BET) that have no game odds row today.
    for (const f of (Array.isArray(state.futures) ? state.futures : [])) {
      for (const e of (Array.isArray(f && f.entries) ? f.entries : [])) {
        const rawSb = e && (e.sportsbook || e.book || e.provider || e.providerName);
        const sb = oddsBookLabel(rawSb);
        if (sb && !(hidePinnacle && /pinnacle/i.test(sb))) provNames.add(sb);
      }
    }
    const provSel = document.getElementById("filterOddsProvider");
    const curProv = provSel.value || "ALL";
    const sortedProvs = Array.from(provNames).filter(p => !(hidePinnacle && /pinnacle/i.test(String(p || "")))).sort();
    provSel.innerHTML = `<option value="ALL">All Providers</option>` + sortedProvs.map(p => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join("");
    provSel.value = sortedProvs.includes(curProv) ? curProv : "ALL";

    const leagueSel = document.getElementById("filterOddsLeague");
    let chosenLeague = "ALL";
    if (leagueSel) {
      const rowLeagues = oddsRows.map(r => String(r.league || "").trim().toUpperCase()).filter(Boolean);
      const knownLeagues = ALL_ESPN_LEAGUES.map(l => String(l.label || "").trim().toUpperCase()).filter(Boolean);
      const leagueOpts = Array.from(new Set([...rowLeagues, ...knownLeagues])).sort((a, b) => a.localeCompare(b));
      const curLeague = String(leagueSel.value || state.filters?.oddsLeague || "ALL").toUpperCase();
      leagueSel.innerHTML = `<option value="ALL">All Leagues</option>` + leagueOpts.map(l => `<option value="${escapeHtml(l)}">${escapeHtml(l === "LA LIGA" ? "La Liga" : l)}</option>`).join("");
      leagueSel.value = (curLeague === "ALL" || leagueOpts.includes(curLeague)) ? curLeague : "ALL";
      chosenLeague = String(leagueSel.value || "ALL").toUpperCase();
      if (state.filters) state.filters.oddsLeague = chosenLeague;
    }
    const filteredOddsRows = oddsRows.filter(r =>
      (provSel.value === "ALL" || r.bookLabel === provSel.value || r.providerName === provSel.value) &&
      (chosenLeague === "ALL" || String(r.league || "").toUpperCase() === chosenLeague)
    );
    const oSort = state.tableSort.odds;
    filteredOddsRows.sort((a, b) => {
      const dir = oSort.dir === "asc" ? 1 : -1;
      if (oSort.col === "book") return dir * String(a.bookLabel || a.providerName).localeCompare(String(b.bookLabel || b.providerName));
      if (oSort.col === "awayMl") return cmpNullableOdds(a.awayMl, b.awayMl, dir);
      if (oSort.col === "homeMl") return cmpNullableOdds(a.homeMl, b.homeMl, dir);
      if (oSort.col === "spread") return cmpNullableNum(a.spread, b.spread, dir);
      if (oSort.col === "awaySpread") return cmpNullableNum(a.spread !== null && a.spread !== undefined ? -Number(a.spread) : null, b.spread !== null && b.spread !== undefined ? -Number(b.spread) : null, dir);
      if (oSort.col === "total") return cmpNullableNum(a.overUnder, b.overUnder, dir);
      if (oSort.col === "matchup") return dir * String(a.matchup).localeCompare(String(b.matchup));
      if (oSort.col === "source") return dir * String(a.apiSource).localeCompare(String(b.apiSource));
      if (oSort.col === "time") return dir * ((getGameTimeMs(a) - getGameTimeMs(b)) || String(a.matchup).localeCompare(String(b.matchup)) || String(a.providerName).localeCompare(String(b.providerName)));
      return (getGameTimeMs(a) - getGameTimeMs(b)) || String(a.matchup).localeCompare(String(b.matchup)) || String(a.providerName).localeCompare(String(b.providerName));
    });
    if (state) state._hiddenPinnacleQuoteCount = hidePinnacle ? hiddenPinnacleRows : 0;
    document.getElementById("espnOddsCountBadge").textContent = `${filteredOddsRows.length} lines${hidePinnacle && hiddenPinnacleRows > 0 ? ` · ${hiddenPinnacleRows} Pinnacle hidden` : ""}`;
    const oddsTbody = document.getElementById("espnOddsTableBody");
    if (!filteredOddsRows.length) {
      oddsTbody.innerHTML = `<tr><td colspan="8" class="px-4 py-8 text-center text-slate-400">No odds lines match the current filter.</td></tr>`;
    } else {
      oddsTbody.innerHTML = filteredOddsRows.map(r => `
        <tr data-game-id="${escapeHtml(r.gameId || "")}" class="odds-row cursor-pointer hover:bg-slate-800/40 transition tabular-nums">
          <td class="px-4 py-2.5" data-label="Matchup">
            <div class="flex items-center gap-1.5">
              <span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400">${escapeHtml(r.league)}</span>
              <span class="font-semibold text-white">${escapeHtml(r.matchup)}</span>
              ${r.gameId ? infoBtnGame(r.gameId) : ""}
            </div>
            <div class="mt-0.5 text-[11px] text-slate-400">${escapeHtml(r.gameDateTime)}</div>
          </td>
          <td class="px-3 py-2.5 font-medium text-slate-200" data-label="Sportsbook">${escapeHtml(r.bookLabel || r.providerName)}${r.sharpFeed ? ` <span class="ml-1 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300 ring-1 ring-amber-500/30" title="Pinnacle sharp odds from the sportsdata-sharp-feed Worker">SHARP FEED</span>` : ""}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-sky-300" data-label="Away ML">${escapeHtml(r.away)} ${fmtOdds(r.awayMl)}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-sky-300" data-label="Home ML">${escapeHtml(r.home)} ${fmtOdds(r.homeMl)}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-indigo-300" data-label="Home Spread">${r.spread !== null && r.spread !== undefined ? `${escapeHtml(r.home)} ${fmtSpread(r.spread)} (${fmtOdds(r.homeSpreadOdds)})` : "—"}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-indigo-300" data-label="Away Spread">${r.spread !== null && r.spread !== undefined ? `${escapeHtml(r.away)} ${fmtSpread(-r.spread)} (${fmtOdds(r.awaySpreadOdds)})` : "—"}</td>
          <td class="px-3 py-2.5 text-right font-semibold text-emerald-300" data-label="Total O/U">${r.overUnder !== null && r.overUnder !== undefined && r.overUnder !== "" ? escapeHtml(String(r.overUnder)) : "—"}</td>
          <td class="px-4 py-2.5 text-right text-[11px] text-slate-400" data-label="API Source">${escapeHtml(r.apiSource)}</td>
        </tr>
      `).join("");
    }

    const uniqueProvs = [];
    const seenP = new Set();
    for (const p of state.providers) {
      const k = `${p.id}|${p.name}`;
      if (!seenP.has(k)) { seenP.add(k); uniqueProvs.push(p); }
    }
    document.getElementById("providersCountBadge").textContent = `${uniqueProvs.length} providers`;
    document.getElementById("providersListBox").innerHTML = uniqueProvs.map(p =>
      `<span class="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs font-medium text-slate-200"><span class="text-sky-400 font-bold">#${escapeHtml(p.id)}</span> ${escapeHtml(p.name)}</span>`
    ).join("") || `<span class="text-xs text-slate-400">No providers loaded.</span>`;

    const futs = state.futures.filter(f => (state.sportCat === "all" || f.sport === state.sportCat) && (state.leagueFilter === "ALL" || String(f.league || "").toUpperCase() === state.leagueFilter.toUpperCase()));
    const sel = document.getElementById("filterFuturesMarket");
    const cur = sel.value;
    const mktNames = Array.from(new Set(futs.map(f => f.marketName)));
    sel.innerHTML = `<option value="ALL">All Futures Markets</option>` + mktNames.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    if (mktNames.includes(cur)) sel.value = cur;

    const chosenFuts = sel.value === "ALL" ? futs : futs.filter(f => f.marketName === sel.value);
    const rows = [];
    for (const f of chosenFuts) {
      for (const e of f.entries) {
        if (hidePinnacle && isPinnacleQuote(e)) { hiddenPinnacleRows++; continue; }
        rows.push({ league: f.league, marketName: f.marketName, ...e });
      }
    }
    const fs = state.tableSort.futures, fDir = fs.dir === "asc" ? 1 : -1;
    rows.sort((a, b) => {
      if (fs.col === "market") return fDir * `${a.league} ${a.marketName}`.localeCompare(`${b.league} ${b.marketName}`);
      if (fs.col === "book") return fDir * String(a.sportsbook || "").localeCompare(String(b.sportsbook || ""));
      if (fs.col === "team") return fDir * String(a.name || "").localeCompare(String(b.name || ""));
      if (fs.col === "odds") return cmpNullableNum(a.odds, b.odds, fDir);
      if (fs.col === "rawProb") return fDir * ((a.rawProb || 0) - (b.rawProb || 0));
      return fDir * ((a.noVigProb || 0) - (b.noVigProb || 0));
    });
    const tbody = document.getElementById("futuresTableBody");
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="6" class="px-4 py-8 text-center text-slate-400">No futures markets available for this filter.</td></tr>`;
      return;
    }
    const fmtProbPct = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v))) ? `${(Number(v) * 100).toFixed(1)}%` : "—";
    tbody.innerHTML = rows.map(r => `
      <tr class="hover:bg-slate-800/40 transition">
        <td class="px-4 py-2.5"><span class="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-bold text-sky-400 mr-1.5">${escapeHtml(r.league)}</span><span class="text-slate-300">${escapeHtml(r.marketName)}</span></td>
        <td class="px-3 py-2.5 text-sky-300 font-medium">${escapeHtml(r.sportsbook || "ESPN BET")}</td>
        <td class="px-3 py-2.5 font-semibold text-white">${escapeHtml(r.name)}</td>
        <td class="px-3 py-2.5 text-right font-semibold text-indigo-300 tabular-nums">${fmtOdds(r.odds)}</td>
        <td class="px-3 py-2.5 text-right text-slate-400 tabular-nums">${fmtProbPct(r.rawProb)}</td>
        <td class="px-4 py-2.5 text-right font-bold text-emerald-400 tabular-nums">${fmtProbPct(r.noVigProb)}</td>
      </tr>
    `).join("");
  }

  return Object.freeze({ isGameLive, isGamePlayingSoon, renderLiveScoresTab, renderCalendarTab, renderRecapAndStandingsTab, renderGolfTab, renderFuturesTab });
});
