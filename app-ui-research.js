/* app-ui-research.js — Research Panel Controller (Committed Report, Separate Backtests,
 * Soccer RPS, Per-League Reliability, Frozen Pregame Forward Log) (UMD)
 * Loads before app-ui.js; initialised from app-ui.js with a small host object. */
(function(root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./forward-test.js"), require("./research-audit.js"));
  else root.AppUiResearch = factory(root.ForwardTest, root.ResearchAudit);
})(typeof globalThis !== "undefined" ? globalThis : this, function(FT, RA) {
  "use strict";
  const _rc = () => (typeof globalThis !== "undefined" && globalThis.RendererCore) || (typeof require === "function" ? require("./renderer-core.js") : null);
  const esc = (s) => _rc().escapeHtmlStrict(s);
  const num = (v, d = 4) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : Number(v).toFixed(d));
  const pct = (v, d = 1, signed = false) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? "—" : `${signed && Number(v) >= 0 ? "+" : ""}${Number(v).toFixed(d)}%`);
  const el = (id) => _rc().getEl(id);
  const setHtml = (id, html) => { const e = el(id); if (e && "innerHTML" in e) e.innerHTML = html; };
  const setTxt = (id, t) => { const e = el(id); if (e) e.textContent = t; };
  let deps = { renderAll: () => {}, logTerminal: () => {}, downloadJsonFile: null, saveDataCache: () => {} };
  let _report = null, _lastCapture = 0;
  const _signalsPosted = new Set();
  const _forwardPosted = new Set();
  const FORWARD_LOG_URL = (typeof window !== "undefined" && window.__NEON_CONFIG__ && window.__NEON_CONFIG__.sharpfeedUrl) || "https://br-damp-sun-bngcps21-sharpfeed.compute.c-10.us-east-2.aws.neon.tech";
  const getState = () => (typeof window !== "undefined" && window.__QUANT_STATE__) || {};
  const EVIDENCE_FLOOR = Number.isFinite(Number(FT && FT.EVIDENCE_MIN_GAMES)) ? Number(FT.EVIDENCE_MIN_GAMES) : 500;
  const getSharpFeed = () => (typeof window !== "undefined" && window.SharpFeed) || (typeof globalThis !== "undefined" ? globalThis.SharpFeed : null);

  function gameForRecord(state, record) {
    const id = String(record && record.eventId !== undefined ? record.eventId : "");
    const hit = (Array.isArray(state.scores) ? state.scores : []).find(g => g && (String(g.id) === id || String(g.espnEventId) === id));
    if (hit) return hit;
    const parts = String(record && record.matchup || "").split(" @ ");
    return { id, sport: record.sport, league: record.league, away: parts[0] || "", home: parts[1] || "", startTimestamp: record.kickoffAt };
  }

  function pinnacleCloseMap(state, log) {
    const SF = getSharpFeed();
    const events = Array.isArray(state.sharpFeed && state.sharpFeed.events) ? state.sharpFeed.events : [];
    const records = log && Array.isArray(log.records) ? log.records : [];
    if (!SF || typeof SF.findSharpEventForGame !== "function" || !events.length || !records.length) return null;
    const out = {};
    for (const r of records) {
      const ev = SF.findSharpEventForGame(events, gameForRecord(state, r));
      const c = ev && ev.closing;
      if (!c) continue;
      const homeMl = c.homeMl, awayMl = c.awayMl;
      if (!Number.isFinite(Number(homeMl)) || !Number.isFinite(Number(awayMl))) continue;
      out[String(r.eventId)] = { homeMl, awayMl, drawMl: c.drawMl, capturedAt: c.capturedAt || null };
    }
    return out;
  }

  function mergeSharpClv(state, clv) {
    if (!state || !state.sharpFeed || !clv || typeof clv !== "object") return;
    const prev = state.sharpFeed.clv && typeof state.sharpFeed.clv === "object" ? state.sharpFeed.clv : null;
    if (!prev) { state.sharpFeed.clv = clv; return; }
    const nextSharp = clv.sharp && typeof clv.sharp === "object" ? clv.sharp : null;
    const prevSharp = prev.sharp && typeof prev.sharp === "object" ? prev.sharp : null;
    if (nextSharp && prevSharp && (Number(prevSharp.n) || 0) > (Number(nextSharp.n) || 0)) return;
    state.sharpFeed.clv = { ...prev, ...clv };
  }

  function forwardLogEndpoint(state) {
    const ds = state && state.dataSettings ? state.dataSettings : {};
    const explicit = String(ds.forwardLogUrl || "").trim();
    if (explicit) return explicit.replace(/\/+$/, "").replace(/\/v1\/forward\/picks$/i, "") + "/v1/forward/picks";
    const raw = String(ds.sharpFeedUrl || (state && state.settings && state.settings.sharpFeedUrl) || "").trim();
    const base = raw || FORWARD_LOG_URL;
    return base.replace(/\/+$/, "").replace(/\/v1\/sharp-feed$/i, "") + "/v1/forward/picks";
  }

  function syncForwardPicks(state, log, nowMs) {
    const records = log && Array.isArray(log.records) ? log.records : [];
    if (!records.length || typeof fetch !== "function") return 0;
    const SF = getSharpFeed();
    const events = Array.isArray(state.sharpFeed && state.sharpFeed.events) ? state.sharpFeed.events : [];
    const picks = []; const keys = [];
    for (const r of records) {
      const key = `${r.eventId}|${r.market || "moneyline-two-way"}|${r.predictionAt}`;
      if (_forwardPosted.has(key) || !(Number(r.kickoffAt) > nowMs)) continue;
      const sharpEv = SF && typeof SF.findSharpEventForGame === "function" && events.length
        ? SF.findSharpEventForGame(events, gameForRecord(state, r)) : null;
      const sharpLine = sharpEv && (sharpEv.closing || sharpEv.latest) ? (sharpEv.closing || sharpEv.latest) : null;
      picks.push({
        eventId: r.eventId, eventKey: r.eventId,
        league: r.league, sport: r.sport, matchup: r.matchup, side: r.side, market: r.market,
        predictionAt: r.predictionAt, kickoffAt: r.kickoffAt,
        paramsHash: r.paramsHash, params: r.params || {}, quote: r.quote || null,
        modelProbability: r.modelProbability, marketProbability: r.marketProbability,
        sharpEventKey: sharpEv && sharpEv.eventKey ? sharpEv.eventKey : "",
        sharpHomeMl: sharpLine ? sharpLine.homeMl : null,
        sharpAwayMl: sharpLine ? sharpLine.awayMl : null,
        sharpCapturedAt: sharpLine ? sharpLine.capturedAt : null
      });
      keys.push(key);
    }
    if (!picks.length) return 0;
    keys.forEach(k => _forwardPosted.add(k));
    try {
      Promise.resolve(fetch(forwardLogEndpoint(state), {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ picks })
      })).then(res => {
        if (!res || !res.ok) keys.forEach(k => _forwardPosted.delete(k));
      }).catch(() => { keys.forEach(k => _forwardPosted.delete(k)); });
    } catch (_) { keys.forEach(k => _forwardPosted.delete(k)); }
    return picks.length;
  }

  function syncForwardClvSignals(state, log, nowMs) {
    const SF = getSharpFeed();
    const url = (state.dataSettings && state.dataSettings.sharpFeedUrl) || (state.settings && state.settings.sharpFeedUrl);
    const events = Array.isArray(state.sharpFeed && state.sharpFeed.events) ? state.sharpFeed.events : [];
    const records = log && Array.isArray(log.records) ? log.records : [];
    if (!SF || !url || typeof SF.findSharpEventForGame !== "function" || typeof SF.postClvSignals !== "function" || !events.length) return 0;
    const signals = []; const keys = [];
    for (const r of records) {
      const key = `${r.eventId}|${r.predictionAt}|${r.side || "HOME"}`;
      if (_signalsPosted.has(key) || r.quoteTimeVerified !== true || !(Number(r.kickoffAt) > nowMs)) continue;
      const ev = SF.findSharpEventForGame(events, gameForRecord(state, r));
      if (!ev || !ev.eventKey || !(Number(ev.startMs) > nowMs)) continue;
      const side = String(r.side || "HOME").toLowerCase();
      if (side !== "home" && side !== "away") continue;
      signals.push({ kind: "sharp", eventKey: ev.eventKey, market: "moneyline", side, source: "forward-test", takenAt: r.predictionAt });
      keys.push(key);
    }
    if (!signals.length) return 0;
    keys.forEach(k => _signalsPosted.add(k));
    try {
      Promise.resolve(SF.postClvSignals(url, signals, {
        fetchImpl: typeof fetch === "function" ? fetch : null,
        onClv: (clv) => { mergeSharpClv(state, clv); }
      })).then((clv) => { if (!clv) keys.forEach(k => _signalsPosted.delete(k)); }).catch(() => { keys.forEach(k => _signalsPosted.delete(k)); });
    } catch (_) { keys.forEach(k => _signalsPosted.delete(k)); }
    return signals.length;
  }

  function ciText(ci) {
    if (!ci || typeof ci !== "object" || ci.low === null || ci.high === null || ci.low === undefined) return "95% CI —";
    return `95% CI ${num(ci.low)} to ${num(ci.high)}${ci.mean !== null && ci.mean !== undefined ? ` (mean ${num(ci.mean)})` : ""}`;
  }

  function reliabilitySvg(reliability) {
    const leagues = Array.isArray(reliability && reliability.leagues) ? reliability.leagues.slice(0, 8) : [];
    if (!leagues.length) return '<div class="rounded-lg border border-dashed border-slate-700 px-3 py-4 text-center text-xs text-slate-400">No per-league binary reliability data yet. Run the ESPN backtest or view the committed report.</div>';
    const cards = leagues.map(lg => {
      const W = 150, H = 92, pad = 10;
      const bins = (Array.isArray(lg.bins) ? lg.bins : []).filter(b => b && b.n > 0 && b.predicted !== null && b.observed !== null);
      const x = (p) => pad + p * (W - 2 * pad), y = (p) => H - pad - p * (H - 2 * pad);
      let marks = "";
      for (const b of bins) {
        const cx = x(Number(b.predicted)), cy = y(Number(b.observed));
        const lo = b.ciLow !== null && b.ciLow !== undefined ? y(Number(b.ciLow)) : cy;
        const hi = b.ciHigh !== null && b.ciHigh !== undefined ? y(Number(b.ciHigh)) : cy;
        marks += `<line x1="${cx.toFixed(1)}" y1="${lo.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${hi.toFixed(1)}" stroke="#38bdf8" stroke-width="1.5" opacity="0.8"/><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${Math.min(5, 2 + Math.sqrt(b.n)).toFixed(1)}" fill="${lg.reliable ? "#34d399" : "#fbbf24"}" stroke="#0f172a" stroke-width="1"><title>${esc(b.bin)} n=${b.n} pred ${num(b.predicted, 3)} obs ${num(b.observed, 3)} Wilson ${num(b.ciLow, 3)}–${num(b.ciHigh, 3)}</title></circle>`;
      }
      const badge = lg.reliable ? '<span class="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">OK</span>' : '<span class="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">THIN</span>';
      return `<div class="rounded-xl border border-[#2F3139] bg-slate-950/50 p-2">
        <div class="flex items-center justify-between gap-1 text-[11px]"><span class="truncate font-semibold text-white">${esc(lg.league)} <span class="text-[10px] font-normal uppercase text-slate-500">${esc(lg.sport || "")}</span></span>${badge}</div>
        <svg viewBox="0 0 ${W} ${H}" class="mt-1 h-24 w-full" role="img" aria-label="Reliability plot for ${esc(lg.league)}">
          <line x1="${x(0)}" y1="${y(0)}" x2="${x(1)}" y2="${y(1)}" stroke="#475569" stroke-dasharray="3 3" stroke-width="1"/>
          <rect x="${x(0)}" y="${y(1)}" width="${x(1) - x(0)}" height="${y(0) - y(1)}" fill="none" stroke="#334155" stroke-width="1"/>
          ${marks}
        </svg>
        <div class="mt-0.5 flex justify-between text-[10px] text-slate-400 tabular-nums"><span>n=${lg.n}${lg.ece !== null && lg.ece !== undefined ? ` · ECE ${(Number(lg.ece) * 100).toFixed(1)}%` : ""}</span><span>${lg.powerGate ? esc(lg.powerGate.text || "") : ""}</span></div>
      </div>`;
    }).join("");
    const minG = Number(reliability && reliability.minGames) || 30;
    const effPp = Number(reliability && reliability.targetBrierEffect);
    const effTxt = Number.isFinite(effPp) && effPp > 0 ? ` or below 80% power for a ${(effPp * 100).toFixed(1)}pp Brier effect` : " or below 80% power";
    return `<div class="mb-1.5 text-[11px] text-slate-400">Bins show predicted vs observed (diagonal = perfect). Bars are 95% Wilson intervals. THIN = fewer than ${minG} games${effTxt}; do not trust thin-league probabilities.</div><div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">${cards}</div>`;
  }

  function renderSeparate(sep, fit) {
    if (!sep || typeof sep !== "object") return '<div class="text-xs text-slate-400">Run a backtest to see separate no-market and market-informed scores against the closing line.</div>';
    const row = (label, s, ci) => `<tr class="hover:bg-slate-800/30"><td class="px-2 py-1.5 font-semibold text-white">${esc(label)}</td><td class="px-2 py-1.5 text-right text-slate-300">${s && s.n ? s.n : 0}</td><td class="px-2 py-1.5 text-right text-sky-300">${s ? num(s.brier) : "—"}</td><td class="px-2 py-1.5 text-right text-indigo-300">${s ? num(s.logLoss) : "—"}</td><td class="px-2 py-1.5 text-right text-[10px] text-slate-400">${esc(ci || "")}</td></tr>`;
    const mo = sep.modelOnly || {}, mi = sep.marketInformed || {}, mk = sep.marketOnly || {}, vm = sep.modelOnlyVsMarket || {}, im = sep.informedVsMarket || {};
    const fitRows = fit && fit.byLeague ? Object.values(fit.byLeague).filter(r => r.reliable).slice(0, 8).map(r => `<tr><td class="px-2 py-1 text-slate-300">${esc(r.league || "")}</td><td class="px-2 py-1 text-right text-slate-400">${r.holdoutSamples || 0}</td><td class="px-2 py-1 text-right text-sky-300">${num(r.holdoutLogLoss)}</td><td class="px-2 py-1 text-right text-emerald-300">${r.recommendedWeight === 0 ? "0 (market only)" : num(r.recommendedWeight, 2)}</td></tr>`).join("") : "";
    return `<div class="overflow-x-auto"><table class="w-full text-left text-xs tabular-nums"><thead class="text-[10px] uppercase text-slate-400"><tr><th class="px-2 py-1">Test</th><th class="px-2 py-1 text-right">N</th><th class="px-2 py-1 text-right">Brier</th><th class="px-2 py-1 text-right">LogLoss</th><th class="px-2 py-1 text-right">Paired vs closing</th></tr></thead><tbody>
      ${row("Model only (no market)", mo, `Δ Brier ${ciText(vm.brierImprovement)} · Δ LL ${ciText(vm.logLossImprovement)}`)}
      ${row(`Market-informed (w=${num(sep.blendWeight, 2)})`, mi, `Δ Brier ${ciText(im.brierImprovement)} · Δ LL ${ciText(im.logLossImprovement)}`)}
      ${row("Closing line baseline", mk, "")}
      </tbody></table></div>
      <div class="mt-2 text-[11px] text-slate-400">Head-to-head (market-informed minus model-only) Brier: ${esc(ciText((sep.informedVsModelOnly || {}).brierImprovement))} · LogLoss: ${esc(ciText((sep.informedVsModelOnly || {}).logLossImprovement))}. Paired CIs below zero mean the market-informed blend scores worse than the pure model; positive mean improvement means the model beats the closing line. ${sep.powerGate ? esc(sep.powerGate.text || "") : ""}</div>
      ${fitRows ? `<details class="mt-2 text-[11px] text-slate-400"><summary class="cursor-pointer text-sky-300">Per-league fitted weights (chosen on 70% train log loss, scored once on untouched 30% holdout; never auto-applied)</summary><table class="mt-1.5 w-full text-left text-[11px] tabular-nums"><thead class="text-[10px] uppercase text-slate-500"><tr><th class="px-2 py-1">League</th><th class="px-2 py-1 text-right">Holdout</th><th class="px-2 py-1 text-right">LL</th><th class="px-2 py-1 text-right">Recommended w</th></tr></thead><tbody>${fitRows}</tbody></table></details>` : ""}`;
  }

  function renderSoccer(sb) {
    if (!sb || typeof sb !== "object") return '<div class="text-xs text-slate-400">No soccer three-way RPS backtest yet.</div>';
    const byLg = (Array.isArray(sb.byLeague) ? sb.byLeague : []).slice(0, 6).map(r => `<tr><td class="px-2 py-1 text-slate-300">${esc(r.league)}</td><td class="px-2 py-1 text-right text-slate-400">${r.games}</td><td class="px-2 py-1 text-right text-sky-300">${num(r.meanRps)}</td><td class="px-2 py-1 text-right text-emerald-300">${num(r.rpsSkill)}</td></tr>`).join("");
    return `<div class="grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4">
      <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Games scored</div><div class="font-bold text-white">${sb.games ?? 0}</div></div>
      <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Mean RPS (lower is better)</div><div class="font-bold text-sky-300">${num(sb.meanRps)}</div></div>
      <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Baseline RPS</div><div class="font-bold text-slate-300">${num(sb.baselineMeanRps)}</div></div>
      <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Skill vs league base</div><div class="font-bold text-emerald-300">${num(sb.rpsSkillVsBaseline)} (${pct(sb.rpsSkillPct, 1, true)})</div></div>
    </div><div class="mt-2 text-[11px] text-slate-400">95% CI ${num((sb.meanRpsCi95 || [])[0])} to ${num((sb.meanRpsCi95 || [])[1])} · Paired skill ${esc(ciText(sb.pairedSkillCi))}${sb.sampleGate ? ` · ${esc(sb.sampleGate.text || "")}` : ""}</div>
    ${byLg ? `<table class="mt-2 w-full text-left text-[11px] tabular-nums"><thead class="text-[10px] uppercase text-slate-500"><tr><th class="px-2 py-1">League</th><th class="px-2 py-1 text-right">Games</th><th class="px-2 py-1 text-right">RPS</th><th class="px-2 py-1 text-right">Skill</th></tr></thead><tbody>${byLg}</tbody></table>` : ""}`;
  }

  function paintBacktestExtras(bt) {
    bt = bt && typeof bt === "object" ? bt : {};
    const rep = _report && typeof _report === "object" ? _report : {};
    const hasBinary = Boolean(bt.separateBacktests && Number(bt.separateBacktests.pairedN) > 0);
    const useReport = !hasBinary && Boolean(rep.separateBacktests && Number(rep.separateBacktests.pairedN) > 0);
    const sep = useReport ? rep.separateBacktests : (bt.separateBacktests || rep.separateBacktests);
    const fit = useReport ? rep.leagueWeightFit : (bt.leagueWeightFit || rep.leagueWeightFit);
    const hasSoccer = Boolean(bt.soccerBacktest && Number(bt.soccerBacktest.games) > 0);
    const soccer = useReport ? rep.soccerThreeWayRps : (hasSoccer ? bt.soccerBacktest : rep.soccerThreeWayRps);
    const hasRel = Boolean(bt.leagueReliability && Array.isArray(bt.leagueReliability.leagues) && bt.leagueReliability.leagues.length);
    const rel = useReport ? rep.leagueReliability : (hasRel ? bt.leagueReliability : rep.leagueReliability);
    setHtml("separateBacktestBox", renderSeparate(sep, fit));
    setHtml("soccerBacktestBox", renderSoccer(soccer));
    setHtml("leagueReliabilityBox", reliabilitySvg(rel));
  }

  function renderReport(report) {
    _report = report || _report;
    const host = el("calibrationReportBox");
    if (!host) return;
    if (!_report || typeof _report !== "object") {
      host.innerHTML = '<div class="text-xs text-amber-300">Committed calibration report could not be loaded. Serve the folder over HTTP (python3 -m http.server) so ./reports/calibration-report.json is reachable.</div>';
      return;
    }
    const r = _report, d = r.defaults || {}, b = r.baseline || {}, sep = r.separateBacktests || {}, sb = r.soccerThreeWayRps || {}, mc = r.bankrollMonteCarlo || {};
    const evd = r.evidence || {};
    const evLabel = evd.status || "NO PROVEN EDGE";
    const evProven = evd.proven === true && evLabel === "PROVEN EDGE";
    const evReasons = Array.isArray(evd.reasons) && evd.reasons.length ? evd.reasons.join("; ") : "Sample floor and positive paired confidence gate are satisfied.";
    const st = getState();
    const sc = st && st.sharpClvSample && typeof st.sharpClvSample === "object" ? st.sharpClvSample : null;
    const scTarget = sc && Number(sc.targetGames) > 0 ? Number(sc.targetGames) : 7500;
    const scN = sc ? Number(sc.n) || 0 : 0;
    const scText = sc
      ? `n ${scN}/${scTarget} games · mean CLV ${num(sc.meanPct, 2)}% · 95% CI ${num(sc.ciLowPct, 2)}% to ${num(sc.ciHighPct, 2)}% · ${esc(String(sc.gate || "SAMPLE_INCOMPLETE"))}`
      : `0/${scTarget} games · sync the sharp feed after closing lines exist`;
    host.innerHTML = `<div class="grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4">
        <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Report date</div><div class="font-bold text-white">${esc(r.generatedAt || "—")}</div></div>
        <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Defaults</div><div class="font-bold text-sky-300">w=${num(d.modelWeight, 2)} · edge ≥ ${num(d.minEdgePct, 1)}% · bets ≥ ${d.minBets ?? 100}</div></div>
        <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Brier / LogLoss (model-informed)</div><div class="font-bold text-indigo-300">${num(b.modelInformedBrier)} / ${num(b.modelInformedLogLoss)}</div></div>
        <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Soccer 3-way RPS</div><div class="font-bold text-emerald-300">${num(sb.meanRps)} <span class="font-normal text-slate-400">vs base ${num(sb.baselineMeanRps)}</span></div></div>
      </div>
      <div class="mt-2 rounded-xl border ${evProven ? "border-emerald-500/30 bg-emerald-500/10" : "border-amber-500/30 bg-amber-500/10"} px-3 py-2 text-[11px] tabular-nums">
        <div class="flex flex-wrap items-center justify-between gap-2"><span class="font-bold ${evProven ? "text-emerald-300" : "text-amber-300"}">EVIDENCE: ${esc(evLabel)}</span><span class="text-slate-300">${esc(evd.pairedGames ?? (r.dataset || {}).pairedGames ?? "—")}/${esc(evd.minGames ?? EVIDENCE_FLOOR)} paired games · Brier improvement CI ${num(evd.brierImprovementCiLow ?? null, 4)} to ${num(evd.brierImprovementCiHigh ?? null, 4)} (mean ${num(evd.brierImprovementMean ?? null, 4)}) · CLV CI ${num(evd.clvCiLow ?? null, 4)} to ${num(evd.clvCiHigh ?? null, 4)}</span></div>
        <div class="mt-1 text-slate-400">${evProven ? `The ${EVIDENCE_FLOOR}-game floor and the paired Brier and CLV confidence intervals all pass.` : esc(evReasons)} No proven edge is claimed until the sample floor and both positive confidence gates pass.</div>
      </div>
      <div class="mt-2 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] tabular-nums text-sky-100"><strong>SHARP CLV SAMPLE</strong> · sportsdata-sharp-feed · ${scText}</div>
      <div class="mt-2 text-[11px] text-slate-400">Reproducible from committed ESPN archive seed (${esc((r.dataset || {}).games ?? "—")} games, ${esc((r.dataset || {}).pairedGames ?? "—")} paired with closing odds, ${esc((r.dataset || {}).soccerGames ?? "—")} soccer). CI check fails if calibration regresses past tolerance.${mc.medianMaxDrawdownPct !== undefined ? ` Bankroll MC median max drawdown ${num(mc.medianMaxDrawdownPct, 1)}% / p95 ${num(mc.p95MaxDrawdownPct, 1)}%.` : ""}</div>
      <div class="mt-2 space-y-1">
        <details class="text-[11px] text-slate-300"><summary class="cursor-pointer text-sky-300">Separate backtests (model-only vs market-informed)</summary><div class="mt-1.5">${renderSeparate(sep, r.leagueWeightFit)}</div></details>
        <details class="text-[11px] text-slate-300"><summary class="cursor-pointer text-emerald-300">Soccer three-way Dixon-Coles RPS</summary><div class="mt-1.5">${renderSoccer(sb)}</div></details>
      </div>`;
    try {
      if (typeof window !== "undefined" && window.AppUiSimple && typeof window.AppUiSimple.render === "function") window.AppUiSimple.render();
    } catch (_) {}
  }

  function getReport() {
    return _report && typeof _report === "object" ? _report : null;
  }

  async function loadReport() {
    if (typeof fetch !== "function") { renderReport(null); return; }
    try {
      const res = await fetch("./reports/calibration-report.json", { cache: "no-store" });
      if (!res || !res.ok) throw new Error("report fetch failed");
      const report = await res.json();
      renderReport(report);
      if (report && report.separateBacktests) {
        paintBacktestExtras({
          separateBacktests: report.separateBacktests,
          leagueWeightFit: report.leagueWeightFit,
          soccerBacktest: report.soccerThreeWayRps,
          leagueReliability: report.leagueReliability
        });
      }
    } catch (_) { renderReport(_report); }
  }

  function renderForwardBox() {
    const state = getState();
    const log = state.forwardLog || null;
    const host = el("intelForwardBox");
    const setStatus = (t) => setTxt("intelForwardStatus", t);
    // Actions live once in the Forward Test section outside this card.
    const footer = "";
    const growthHint = `<div class="mt-1 text-[10px] text-slate-500">Sample target: ${EVIDENCE_FLOOR} paired games. Run Sync ESPN Archive in Intelligence → Archive to add completed point-in-time games and grow this forward sample.</div>`;
    const noEdge = { status: "NO PROVEN EDGE", proven: false, pairedGames: 0, minGames: EVIDENCE_FLOOR, remainingGames: EVIDENCE_FLOOR, brierImprovementMean: null, brierImprovementCiLow: null, brierImprovementCiHigh: null, clvCiLow: null, clvCiHigh: null, clvPositive: false, reasons: ["no settled forward predictions yet"] };
    const badgeHtml = (evidence) => {
      const label = evidence && evidence.status === "PROVEN EDGE" && evidence.proven === true ? "PROVEN EDGE" : "NO PROVEN EDGE";
      const proven = label === "PROVEN EDGE";
      return `<span class="rounded px-2 py-0.5 text-[10px] font-semibold ${proven ? "bg-emerald-500/15 text-emerald-300" : "bg-amber-500/15 text-amber-300"}">${esc(label)}</span>`;
    };
    if (!host) return;
    if (!log || !Array.isArray(log.records) || !log.records.length) {
      host.innerHTML = `<div class="rounded-2xl border border-[#2F3139] bg-[#1E1F25] p-4"><div class="flex flex-wrap items-center justify-between gap-2"><h3 class="text-sm font-semibold text-white">Forward Test — Frozen Pregame Log</h3>${badgeHtml(noEdge)}</div><p class="mt-1 text-xs text-slate-400">Model parameters are frozen on first capture. Every prediction is timestamped before kickoff and hash-chained with SHA-256. No forward predictions captured yet; keep the dashboard open before games start or tap capture.</p><p class="mt-1 text-[11px] text-amber-300">Evidence: NO PROVEN EDGE · 0/${EVIDENCE_FLOOR} paired games. ${esc(noEdge.reasons.join("; "))}.</p>${growthHint}${footer}</div>`;
      return;
    }
    const verify = FT && FT.verifyLog ? FT.verifyLog(log) : { valid: false, errors: ["forward-test.js not loaded"] };
    const ev = FT && FT.evaluateLog ? FT.evaluateLog(log, state.scores || [], { pinnacleCloses: pinnacleCloseMap(state, log) }) : null;
    const evidence = (ev && ev.evidence) || noEdge;
    const gateView = ev && ev.gates ? { status: ev.gates.status, proven: ev.gates.proven } : evidence;
    const gateHtml = ev && ev.gates && window.ForwardGatesUi ? window.ForwardGatesUi.render(ev.gates, ev.slices || []) : "";
    const flat = (ev && ev.flatStake) || { wins: 0, losses: 0, pushes: 0, pricedBets: 0, profitUnits: null, roiPct: null };
    // Sync the header KPIs with the ordered gates: use the sharp Pinnacle CLV
    // when available and the ROI after slippage that Gate 3 and the slices score.
    const espnClv = (ev && ev.clv) || { n: 0, meanPct: null, ciLow: null, ciHigh: null };
    const sharpClv = (ev && ev.sharpClv) || { n: 0, meanPct: null, ciLow: null, ciHigh: null };
    const clv = sharpClv.n > 0 ? sharpClv : espnClv;
    const fwdDiag = ev && ev.diagnostics;
    const useSharpClv = sharpClv.n > 0;
    const roiAfterSlip = ev && ev.roiAfterSlippage && ev.roiAfterSlippage.n > 0 ? ev.roiAfterSlippage : null;
    const slipPct = Number.isFinite(Number(ev && ev.gates && ev.gates.slippagePct)) ? Number(ev.gates.slippagePct) : 0.5;
    const sample = (ev && ev.sampleProgress) || { pairedGames: 0, minGames: EVIDENCE_FLOOR, remaining: EVIDENCE_FLOOR };
    const params = log.paramsFrozen || {};
    const currentParams = FT && FT.hashParams ? currentFreezeParams(state, FT) : null;
    const paramsMismatch = Boolean(currentParams && log.paramsHash && !paramsCompatible(log, currentParams, FT));
    const mismatchNote = paramsMismatch
      ? '<div class="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">Frozen parameters or engine code differ from the current build. New picks still append to this frozen log so settled games accumulate. You can archive it and start a new log at any time.</div>'
      : '';
    const archiveAction = paramsMismatch
      ? '<button type="button" id="btnForwardStartNew" onclick="window.AppUiResearch.startNewLog()" class="rounded-full border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200">Archive log and start new log</button>'
      : '';
    const fmtUtc = (value) => {
      const ms = Number(value);
      if (!Number.isFinite(ms)) return "invalid time";
      const d = new Date(ms);
      if (!Number.isFinite(d.getTime())) return "invalid time";
      try { return d.toISOString().slice(0, 16).replace("T", " "); } catch (_) { return "invalid time"; }
    };
    const rows = log.records.slice(-6).reverse().map(r => `<tr><td class="px-2 py-1 text-slate-400">${esc(fmtUtc(r.predictionAt))}</td><td class="px-2 py-1 text-slate-300">${esc(r.matchup || r.eventId)}</td><td class="px-2 py-1 text-right text-sky-300">${num(r.modelProbability, 3)}</td><td class="px-2 py-1 text-right text-amber-300">${num(r.marketProbability, 3)}</td><td class="px-2 py-1 text-right text-slate-400">${esc(fmtUtc(r.kickoffAt))}</td></tr>`).join("");
    const flatRoiTxt = flat.roiPct === null || flat.roiPct === undefined ? "—" : `${flat.roiPct >= 0 ? "+" : ""}${num(flat.roiPct, 2)}%`;
    const slipNetUnits = roiAfterSlip && roiAfterSlip.meanPct !== null && roiAfterSlip.meanPct !== undefined && flat.pricedBets
      ? (Number(roiAfterSlip.meanPct) / 100) * Number(flat.pricedBets) : null;
    const flatProfitTxt = flat.profitUnits === null || flat.profitUnits === undefined ? "—" : `${flat.profitUnits >= 0 ? "+" : ""}${num(flat.profitUnits, 2)}u`;
    const roiTxt = flatRoiTxt;
    const netRoiTxt = roiAfterSlip && roiAfterSlip.meanPct !== null && roiAfterSlip.meanPct !== undefined
      ? `${roiAfterSlip.meanPct >= 0 ? "+" : ""}${num(roiAfterSlip.meanPct, 2)}%` : null;
    const netUnitsTxt = slipNetUnits !== null ? `${slipNetUnits >= 0 ? "+" : ""}${num(slipNetUnits, 2)}u` : null;
    const _diagClvN = fwdDiag ? (fwdDiag.byTimeToKickoff || []).reduce((s, d) => s + (Number(d.n) || 0), 0) : 0;
    const _diagClvPaired = fwdDiag ? (fwdDiag.byTimeToKickoff || []).reduce((s, d) => s + (Number(d.clvN) || 0), 0) : 0;
    const _diagClvMean = _diagClvN > 0 && fwdDiag
      ? (fwdDiag.byTimeToKickoff || []).reduce((s, d) => s + (Number(d.meanSharpClvPct) || 0) * (Number(d.n) || 0), 0) / _diagClvN
      : null;
    const clvTxt = clv.n > 0
      ? `${clv.meanPct >= 0 ? "+" : ""}${num(clv.meanPct, 2)}% (n=${clv.n}${clv.ciLow !== null && clv.ciHigh !== null ? `, 95% CI ${num(clv.ciLow, 2)} to ${num(clv.ciHigh, 2)}` : ""})`
      : (_diagClvN > 0 && _diagClvMean !== null
        ? `${_diagClvMean >= 0 ? "+" : ""}${num(_diagClvMean, 2)}% (n=${_diagClvPaired} paired / ${_diagClvN} settled)`
        : "No game-level closing odds matched yet (player-prop closes are tracked separately)");
    const sharpClvCi = Boolean(sharpClv && sharpClv.ciLow !== null && sharpClv.ciLow !== undefined && sharpClv.ciHigh !== null && sharpClv.ciHigh !== undefined);
    const clvCi = Boolean(sharpClvCi || (clv && clv.ciLow !== null && clv.ciLow !== undefined && clv.ciHigh !== null && clv.ciHigh !== undefined));
    const clvReasons = (Array.isArray(evidence.reasons) ? evidence.reasons : []).filter(r => !(clvCi && /^CLV 95% CI unavailable/.test(String(r))));
    const propClosesInfo = (state.syncHealth?.worker && state.syncHealth.worker.propCloses) || null;
    const propClosesFamilies = Array.isArray(propClosesInfo?.byMarketFamily) ? propClosesInfo.byMarketFamily.slice(0, 5).map(f => `${f.market}: ${Number(f.count) || 0}`).join(", ") : "";
    const propClosesHtml = propClosesInfo
      ? `<div class="mt-2 rounded-xl border border-indigo-500/30 bg-indigo-500/10 px-3 py-2 text-[11px] tabular-nums text-indigo-100"><strong>PLAYER PROP CLOSES</strong> · frozen pregame closes ${Number(propClosesInfo.count) || 0}${propClosesFamilies ? ` · ${esc(propClosesFamilies)}` : ""}</div>`
      : "";
    const evReasons = clvReasons.length ? clvReasons.join("; ") : "Sample floor and positive Brier and CLV confidence gates are satisfied.";
    const diagRow = (d) => `<tr><td class="px-2 py-1 text-slate-300">${esc(d.key)}</td><td class="px-2 py-1 text-right">${d.n}</td><td class="px-2 py-1 text-right ${d.meanSharpClvPct > 0 ? "text-emerald-300" : "text-slate-300"}">${d.meanSharpClvPct !== null ? `${d.meanSharpClvPct >= 0 ? "+" : ""}${num(d.meanSharpClvPct, 2)}%` : "—"}</td><td class="px-2 py-1 text-right ${d.meanLogLossEdge > 0 ? "text-emerald-300" : "text-slate-300"}">${d.meanLogLossEdge !== null ? `${d.meanLogLossEdge >= 0 ? "+" : ""}${num(d.meanLogLossEdge, 4)}` : "—"}</td><td class="px-2 py-1 text-right">${d.beatClosePct !== null ? `${num(d.beatClosePct, 1)}%` : "—"}</td></tr>`;
    const fwdDiagHtml = fwdDiag
      ? `<div class="mt-2 rounded-lg border border-[#2F3139] bg-slate-950/50 p-2" data-forward-diagnostics="1"><div class="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">Read-only forward diagnostics · edge by time to kickoff and league</div><div class="overflow-x-auto"><table class="w-full text-left text-[11px] tabular-nums"><thead class="text-[10px] uppercase text-slate-500"><tr><th class="px-2 py-1">Bucket / League</th><th class="px-2 py-1 text-right">Settled</th><th class="px-2 py-1 text-right">Sharp CLV</th><th class="px-2 py-1 text-right">LL edge vs close</th><th class="px-2 py-1 text-right">Beat close</th></tr></thead><tbody>${(fwdDiag.byTimeToKickoff || []).slice(0, 4).map(diagRow).join("")}${(fwdDiag.byLeague || []).slice(0, 8).map(diagRow).join("")}</tbody></table></div></div>`
      : "";
    host.innerHTML = `<div class="rounded-2xl border border-[#2F3139] bg-[#1E1F25] p-4">
      <div class="flex flex-wrap items-center justify-between gap-2"><h3 class="text-sm font-semibold text-white">Forward Test — Frozen Pregame Log</h3><div class="flex flex-wrap items-center gap-1.5">${badgeHtml(gateView)}<span class="rounded px-2 py-0.5 text-[10px] font-semibold ${verify.valid ? "bg-emerald-500/15 text-emerald-300" : "bg-rose-500/15 text-rose-300"}">${verify.valid ? "CHAIN VALID" : "CHAIN INVALID"}</span></div></div>
      <p class="mt-1 text-xs text-slate-400">Frozen params: w=${num(params.bbWeight, 2)} (frozen at capture; current blend ${Math.round((Number(state.settings?.bbWeight) || 0) * 100)}%), minEdge ≥ ${num(params.minEdge, 1)}%, kelly=${num(params.kellyMult, 2)}x, cal temp/bias ${num(params.calibrationTemp, 2)}/${num(params.calibrationBias, 2)} (rounded to 2 decimals)${params.engineFingerprint ? ` · engine code ${esc(String(params.engineFingerprint).slice(0, 12))}…` : ""} · paramsHash ${esc(String(log.paramsHash || "").slice(0, 16))}… · records ${log.records.length} · chain head ${esc(String((log.hashChain || {}).headHash || "").slice(0, 16))}…</p>
      ${ev && ev.settled ? `<div class="mt-2 grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4"><div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Settled / pending</div><div class="font-bold text-white">${ev.settled} / ${ev.pending || 0}</div></div><div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Model / Mkt Brier</div><div class="font-bold text-sky-300">${num(ev.modelBrier)} / ${num(ev.marketBrier)}</div></div><div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Paired Brier improvement</div><div class="font-bold text-emerald-300">${num(ev.pairedBrierImprovement && ev.pairedBrierImprovement.mean)} <span class="text-[10px] font-normal text-slate-400">${esc(ciText(ev.pairedBrierImprovement))}</span></div></div><div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Power gate</div><div class="text-[11px] font-semibold text-amber-300">${esc((ev.powerGate || {}).text || "—")}</div></div></div>
      <div class="mt-2 grid grid-cols-2 gap-2 text-xs tabular-nums sm:grid-cols-4">
        <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Flat 1u record (W-L-P)</div><div class="font-bold text-white">${flat.wins}-${flat.losses}-${flat.pushes}</div><div class="text-[10px] text-slate-400">Win rate ${flat.wins + flat.losses > 0 ? (flat.wins / (flat.wins + flat.losses) * 100).toFixed(1) + "%" : "—"}</div></div>
        <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Flat ROI / profit (${num(slipPct, 1)}% slippage)</div><div class="font-bold ${(roiAfterSlip ? roiAfterSlip.meanPct : flat.roiPct) !== null && (roiAfterSlip ? roiAfterSlip.meanPct : flat.roiPct) > 0 ? "text-emerald-300" : "text-slate-200"}">${roiTxt} <span class="font-normal text-slate-400">${flatProfitTxt}</span></div><div class="text-[10px] text-slate-400">${flat.pricedBets ?? 0} priced bet(s) · raw ROI / units above${netRoiTxt ? ` · net ${netRoiTxt} / ${netUnitsTxt || "—"} after ${num(slipPct, 1)}% slippage` : ` · ${num(slipPct, 1)}% slippage`}</div></div>
        <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">${useSharpClv ? "Sharp CLV vs Pinnacle close" : "CLV vs closing"}</div><div class="font-bold text-sky-300">${esc(clvTxt)}</div></div>
        <div class="rounded-lg bg-slate-950/60 p-2"><div class="text-[10px] uppercase text-slate-400">Sample progress</div><div class="font-bold text-white">${sample.pairedGames}/${sample.minGames} paired games</div><div class="text-[10px] text-slate-400">${sample.remaining > 0 ? `${sample.remaining} more needed` : "Sample floor met"}</div></div>
      </div>
      <div class="mt-2 rounded-lg border ${evidence.proven ? "border-emerald-500/30 bg-emerald-500/10" : "border-amber-500/30 bg-amber-500/10"} px-3 py-2 text-[11px] ${evidence.proven ? "text-emerald-200" : "text-amber-200"} tabular-nums"><strong>${esc(evidence.status || "NO PROVEN EDGE")}</strong> · Brier improvement ${num(evidence.brierImprovementMean)} (95% CI ${num(evidence.brierImprovementCiLow)} to ${num(evidence.brierImprovementCiHigh)}) · ${useSharpClv ? "Sharp CLV" : "CLV"} 95% CI ${num(clv.ciLow)} to ${num(clv.ciHigh)} · ${esc(evReasons)}. No proven edge is claimed until the ${EVIDENCE_FLOOR}-game floor and positive Brier and CLV confidence gates all pass.</div>` : `<p class="mt-2 text-xs text-slate-400">No settled forward predictions yet (${log.records.length} logged). Pregame entries stay frozen; outcomes join automatically when the game finishes.</p><div class="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200 tabular-nums"><strong>NO PROVEN EDGE</strong> · 0/${sample.minGames} paired games. ${esc(evReasons)}</div>`}
      ${propClosesHtml}
      ${fwdDiagHtml}
      ${gateHtml}
      ${growthHint}
      <div class="mt-2 overflow-x-auto"><table class="w-full text-left text-[11px] tabular-nums"><thead class="text-[10px] uppercase text-slate-500"><tr><th class="px-2 py-1">Logged (UTC)</th><th class="px-2 py-1">Game</th><th class="px-2 py-1 text-right">Model P</th><th class="px-2 py-1 text-right">Market P</th><th class="px-2 py-1 text-right">Kickoff (UTC)</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="mt-1 text-[10px] text-slate-500">${verify.valid ? "Every record timestamp is before kickoff and the hash chain matches." : esc((verify.errors || []).slice(0, 3).join("; "))}</div>
      ${mismatchNote}
      <div class="mt-2 flex flex-wrap gap-2">${mismatchNote ? archiveAction : ""}</div>
      ${footer}</div>`;
    if (setStatus) setStatus(`Forward log: ${log.records.length} records · ${verify.valid ? "chain valid" : "CHAIN INVALID"} · ${gateView.status || evidence.status || "NO PROVEN EDGE"}`);
  }

  function currentFreezeParams(state, FTmod) {
    const QE = (typeof window !== "undefined" && window.QuantEngine) || {};
    const cal = typeof QE.getActiveCalibrationParams === "function" ? (QE.getActiveCalibrationParams() || {}) : {};
    const calibrationBySport = {};
    const bySport = QE.ratingStore && QE.ratingStore.calibration && QE.ratingStore.calibration.bySport;
    if (bySport && typeof bySport === "object" && typeof QE.getActiveCalibrationParams === "function") {
      for (const sportKey of Object.keys(bySport).sort()) {
        const p = QE.getActiveCalibrationParams(sportKey) || {};
        if (Number.isFinite(Number(p.temp)) && Number.isFinite(Number(p.bias))) {
          calibrationBySport[sportKey] = { temp: Number(p.temp), bias: Number(p.bias) };
        }
      }
    }
    const params = FTmod.freezeParams({
      ...(state.settings || {}),
      sportsbook: (state.filters && state.filters.sportsbook) || "ALL",
      mcTrials: state.dataSettings && state.dataSettings.mcTrials,
      engineVersion: QE.version || "1.0",
      calibrationTemp: cal.temp,
      calibrationBias: cal.bias,
      calibrationBySport
    });
    try {
      const fns = ["evaluateAllMatchups", "evaluateSingleMatchup", "quantKellySizing"].map(k => typeof QE[k] === "function" ? QE[k].toString() : "");
      const scripts = typeof document !== "undefined" && document.scripts ? Array.from(document.scripts).map(s => s.getAttribute("src") || "").filter(Boolean) : [];
      if (RA && typeof RA.sha256Hex === "function") {
        params.engineFingerprint = RA.sha256Hex([params.engineVersion || "unknown", ...fns, ...scripts].join("|"));
      }
    } catch (_) {}
    return params;
  }

  function paramsCompatible(log, currentParams, FTmod) {
    if (!log || !log.paramsHash || !FTmod || typeof FTmod.hashParams !== "function") return true;
    if (FTmod.hashParams(currentParams) === log.paramsHash) return true;
    const stripFingerprint = (p) => { const copy = { ...(p || {}) }; delete copy.engineFingerprint; return copy; };
    return FTmod.hashParams(stripFingerprint(log.paramsFrozen)) === FTmod.hashParams(stripFingerprint(currentParams));
  }

  function archiveAndResetLog(state, FTmod, nowMs, store, oldLog) {
    const key = FTmod.STORAGE_KEY || "sa_forward_predictions_v1";
    try {
      if (store && oldLog && Array.isArray(oldLog.records) && oldLog.records.length) {
        store.setItem(`${key}_archive_${nowMs}`, JSON.stringify(oldLog));
      }
      if (store) store.removeItem(key);
    } catch (_) {}
    const params = currentFreezeParams(state, FTmod);
    const freshLog = FTmod.createLog({ params, now: nowMs });
    state.forwardLog = freshLog;
    try { FTmod.saveLog && FTmod.saveLog(store, freshLog); } catch (_) {}
    return freshLog;
  }

  function capture(nowMs = Date.now()) {
    const state = getState();
    const FTmod = FT || (typeof window !== "undefined" ? window.ForwardTest : null);
    if (!FTmod) return 0;
    const store = typeof window !== "undefined" ? window.localStorage : (typeof localStorage !== "undefined" ? localStorage : null);
    let log = state.forwardLog;
    // Tampered or incomplete logs are never auto-repaired or replaced.
    if (log && FTmod.verifyLog && !FTmod.verifyLog(log).valid) { renderForwardBox(); return 0; }
    const currentParams = currentFreezeParams(state, FTmod);
    // The frozen build hash is never replaced automatically. Build or parameter
    // changes keep appending to the existing log with its frozen parameters so
    // settled games can accumulate toward the sample floor.
    const candidates = FTmod.candidatesFromEvaluated(state._lastEvaluatedMarkets || [], nowMs);
    const marketKey = FTmod.MARKET || "moneyline-two-way";
    // Filter out games already frozen and same-batch duplicate decisions before
    // validation so routine refreshes never warn about expected duplicates.
    const existingKeys = new Set((log && Array.isArray(log.records) ? log.records : []).map(r => `${r.eventId}|${r.market || marketKey}|${r.side || "HOME"}`));
    const fresh = [];
    const seenFresh = new Set();
    for (const c of candidates) {
      const key = `${c.eventId}|${c.market || marketKey}|${c.side || "HOME"}`;
      if (existingKeys.has(key) || seenFresh.has(key)) continue;
      seenFresh.add(key);
      fresh.push(c);
    }
    const avail = fresh.filter(c => !c.sourceQuoteAt || c.sourceQuoteAt <= nowMs);
    if (!avail.length) { try { syncForwardPicks(state, log, nowMs); } catch (_) {} try { syncForwardClvSignals(state, log, nowMs); } catch (_) {} renderForwardBox(); return 0; }
    if (!log) {
      log = FTmod.createLog({ params: currentParams, now: nowMs });
    }
    let added = 0;
    const appendParams = log && log.paramsFrozen ? log.paramsFrozen : currentParams;
    try {
      const out = FTmod.appendCandidates ? FTmod.appendCandidates(log, avail, { now: nowMs, params: appendParams }) : null;
      added = out && typeof out.added === "number" ? out.added : (out && Array.isArray(out) ? out.length : 0);
      if (out && Array.isArray(out.skipped) && out.skipped.length && deps.logTerminal) {
        const reasons = Array.from(new Set(out.skipped.map(s => s.reason))).join(", ");
        deps.logTerminal("ForwardTest", `Skipped ${out.skipped.length} new forward capture(s): ${reasons}`, "warn");
      }
    } catch (err) {
      deps.logTerminal && deps.logTerminal("ForwardTest", `Capture rejected: ${err && err.message ? err.message : err}`, "warn");
      renderForwardBox(); return 0;
    }
    state.forwardLog = log;
    try { FTmod.saveLog && FTmod.saveLog(store, log); } catch (_) {}
    try { syncForwardPicks(state, log, nowMs); } catch (_) {}
    try { syncForwardClvSignals(state, log, nowMs); } catch (_) {}
    renderForwardBox();
    return added;
  }

  function startNewLog(nowMs = Date.now()) {
    const state = getState();
    const FTmod = FT || (typeof window !== "undefined" ? window.ForwardTest : null);
    if (!FTmod || typeof FTmod.createLog !== "function") return false;
    const store = typeof window !== "undefined" ? window.localStorage : (typeof localStorage !== "undefined" ? localStorage : null);
    archiveAndResetLog(state, FTmod, nowMs, store, state.forwardLog || null);
    renderForwardBox();
    if (deps.logTerminal) deps.logTerminal("ForwardTest", "Archived previous forward log and started a new frozen log.", "ok");
    return true;
  }

  function exportBundle() {
    const state = getState();
    const FTmod = FT || (typeof window !== "undefined" ? window.ForwardTest : null);
    if (!FTmod || !state.forwardLog) { deps.logTerminal && deps.logTerminal("ForwardTest", "No forward log to export.", "warn"); return; }
    try {
      const ev = FTmod.evaluateLog(state.forwardLog, state.scores || [], { pinnacleCloses: pinnacleCloseMap(state, state.forwardLog) });
      const bundle = FTmod.buildAuditBundle(state.forwardLog, state.scores || [], { engineVersion: (typeof window !== "undefined" && window.QuantEngine?.version) || "1.0" }, { forwardSummary: ev });
      if (typeof deps.downloadJsonFile === "function") deps.downloadJsonFile("forward-test-audit-bundle.json", bundle);
      const evInfo = bundle && bundle.evaluation ? bundle.evaluation : {};
      deps.logTerminal && deps.logTerminal("ForwardTest", `Exported hash-chained forward-test audit bundle: ${evInfo.accepted ?? 0} accepted / ${evInfo.supplied ?? state.forwardLog.records.length} supplied; unverified provider timestamps are rejected.`, "ok");
    } catch (err) {
      deps.logTerminal && deps.logTerminal("ForwardTest", `Export failed: ${err && err.message ? err.message : err}`, "error");
    }
  }

  function onRender(evaluatedMarkets, stateArg) {
    const now = Date.now();
    if (now - _lastCapture < 3000) return;
    _lastCapture = now;
    const state = stateArg || getState();
    if (state && !state.forwardLog) {
      try {
        const store = typeof window !== "undefined" ? window.localStorage : null;
        state.forwardLog = FT && FT.loadLog ? FT.loadLog(store) : null;
      } catch (_) {}
    }
    try { capture(now); } catch (_) {}
  }

  function init(host = {}) {
    deps = Object.assign({}, deps, host || {});
    try {
      const store = typeof window !== "undefined" ? window.localStorage : null;
      const state = getState();
      if (state && !state.forwardLog && FT && FT.loadLog) state.forwardLog = FT.loadLog(store);
    } catch (_) {}
    try {
      const rBtn = el("btnReloadCalibrationReport");
      if (rBtn && rBtn.addEventListener) rBtn.addEventListener("click", () => { loadReport(); });
      const capBtn = el("btnForwardCapture");
      if (capBtn && capBtn.addEventListener) capBtn.addEventListener("click", () => { capture(Date.now()); });
      const expBtn = el("btnForwardExport");
      if (expBtn && expBtn.addEventListener) expBtn.addEventListener("click", exportBundle);
      const verBtn = el("btnForwardVerify");
      if (verBtn && verBtn.addEventListener) verBtn.addEventListener("click", renderForwardBox);
    } catch (_) {}
    loadReport();
    renderForwardBox();
    return api;
  }

  const api = { init, onRender, capture, exportBundle, renderForwardBox, renderReport, getReport, loadReport, paintBacktestExtras, reliabilitySvg, renderSeparate, renderSoccer, currentFreezeParams, startNewLog };
  if (typeof window !== "undefined") window.AppUiResearch = api;
  return api;
});
