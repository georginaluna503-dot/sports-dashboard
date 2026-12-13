#!/usr/bin/env python3
"""Sports Dashboard conservative audit installer v3.
Python 3.9+ and Node.js required. No network/dependencies needed.
Usage: python patch_sports_dashboard_v3.py /path/to/repo [--apply]
Default stages and tests without changing the repository. --apply commits tested
files with timestamped backups. This targets the inspected unpatched main source;
unrecognized/v2 sources FAIL CLOSED instead of stacking uncertain patches.
Developer notes and audit summary are written into the staged/repository tree.
"""
import argparse
import hashlib
import json
import pathlib
import shutil
import subprocess
import tempfile
import datetime

MARK = '// sports-dashboard conservative audit patch v3'
AUDIT = '''# Sports Dashboard audit v3

## Scope and verification
Static inspection: quant-engine.js, kelly-optimizer.js, backtest-harness.js, sw.js.
The source fetched from main lacks the earlier v2 marker. An uploaded v2 engine
is a different artifact: do not apply this installer over it. This installer
stages changes and runs Node syntax checks plus targeted regressions locally.
These tests were supplied, not executed in the assistant's environment.
No accuracy, profitability, browser compatibility or deployment verification
is claimed. No remote GitHub changes are made.

## Sequential corrections
1. Missing prices: remove invented spread -110 prices; require both prices;
   preserve absent totals and reject placeholder teams from actionable rows.
2. Numerics/sizing: uncapped count CDFs, exact zero-mean Poisson, reject
   invalid probabilities/weights and honor zero Kelly. Cap multiplier at one.
3. Training: rebuild rating-derived state from deterministic history;
   build each training feature vector using only earlier available outcomes.
   Conservative missing end-time policy: outcome available 24 hours after start.
   Current standings/props cannot enter historical features. Replay remains
   quadratic; use event-sourced incremental state for large datasets.
4. Props: include lognormal likelihood normalization; disable inconsistent
   Poisson-binomial MCMC; exclude failed convergence from ensemble weight;
   mark no-profile fallback rows PASS with no EV/edge/stake.
5. Copula: replace t-latent/normal-CDF mismatch with a Gaussian copula;
   use actual marginal CDF event thresholds, preserve count pushes, and
   use unconditional all-win probability. Dependence remains heuristic.
6. Sport corrections: baseball MC uses negative-binomial scoring consistent
   with analytic marginals; explicit tennis/esports best-of metadata replaces
   event-name guessing; neutral basketball/DC home advantage is removed.
7. Calibration: remove in-sample reliability-bin adjustment from predictions;
   label calibration metrics as in-sample. Separate held-out evaluation needed.
8. Backtest: remove closing-as-opening substitution, modern standings leakage,
   and same-start overlap; require two valid opening prices; exclude ties and
   lower-score sports from this binary settlement harness; skip prop pushes.
9. Deployment: versioned shell cache, owned-cache cleanup, network-first
   document/script updates and safe offline failure response.

## Findings and sport development notes
Critical: historical aggregate features included the target/future games;
missing totals passed hasGameOu; absent spread prices became -110; no-profile
props could receive actionable output. Existing two-way calibration excludes
soccer draws and is not a trained three-way calibrator.

Basketball: possession mean needs matching to the shot/turnover/rebound
mechanism, opponent-adjusted efficiency, minutes and league-specific overtime.
Football: drive probabilities do not guarantee the requested mean; fit outcome
frequencies and explicit NFL/college overtime/tie rules. Key-number adjustment
is heuristic, not an estimated discrete margin distribution.
Soccer: keep 1X2, draw-no-bet and Asian lines separate; fit constrained
Dixon-Coles parameters by league, as-of date and venue. A positive fallback
for invalid tau is not equivalent to a constrained fit.
Hockey: regulation scoring and final OT/shootout settlement currently differ
across analytic and MC paths. Must reconcile market-specific rules before use.
Baseball: NB marginals now agree; extra innings, pitcher/lineup selection,
park/weather direction and bullpen workload still need data-backed modeling.
Tennis: explicit format prevents women's Grand Slam Bo5 guessing. The point
chain still assumes iid point probability: implement alternating serve/return,
surface, tiebreak rules and retirement settlement before claiming realism.
Esports: explicit Bo1/3/5 supports format correctness; title/map/veto strength
and correlated maps remain unmodeled.
MMA/boxing: logistic winner heuristics are not finish-time/round models;
require scheduled rounds, weight class, decision/draw/NC settlement.
Golf: exclude WD/DQ/cut entrants, represent remaining holes and shared weather,
split dead heats and completed ties. Current cut proxy is not a real cut model.
Racing: pairwise logistic is not a field Plackett-Luce model; require full field,
DNF hazards and series-specific position/settlement rules.
Other: keep non-actionable until its outcome/market semantics are implemented.
No automatic coefficient tuning is justified without timestamped held-out data.

## Release gates still open
UI ranking/trade-entry gates, ledger/import validation, feed schemas/odds
provenance, frontend security, CORS and mobile rendering are not patched because
those implementations were not inspected. Engine metadata alone cannot enforce
UI safety. Run existing Vitest/Playwright suites; inspect test/ versus tests/
configuration. Test missing-data displays, trade refusal, refresh/offline update,
all settlement rules, extreme CDF tails, push economics and copula marginal
frequencies. Archive odds observedAt and results availableAt timestamps.
Calibration needs separate fit/validation/test blocks with the actual production
predictor, per sport/league/market. Existing metrics cannot establish lift.

## Running and rollback
Run this installer without --apply first. Review printed patch manifest and
staged audit. Then run with --apply. Backups live in .audit-backup-TIMESTAMP;
copy their files back to roll back. Commit and deploy the changed files and
service worker together. Existing project test commands are NOT auto-run.
'''
TESTS = r'''const fs=require('fs'),vm=require('vm'),assert=require('assert');
const context={console,module:{exports:{}},require}; context.globalThis=context;
vm.runInNewContext(fs.readFileSync('quant-engine.js','utf8'),context);
const q=context.module.exports;
const s={scores:[],props:[],standings:[],betBetterProps:[],settings:{bbWeight:.65,kellyMult:0},dataSettings:{mcTrials:150},filters:{sportsbook:'PRIMARY'},pregameSnapshots:{}};
q.configure({getState:()=>s});
assert.equal(q.kellyFraction(.7,100,0),0);
assert.equal(q.kellyFraction(NaN,100,.25),0);
assert.equal(q.expectedValue(NaN,100),null);
assert.equal(q.poissonPMF(0,0),1);
assert.equal(q.poissonCDF(0,0),1);
assert(q.poissonCDF(650,600)>.97);
assert(q.negBinomialCDF(2000,600,1200)>.999);
assert.equal(q.blendLogitProbability(.4,.7,0),.4);
assert(Number.isFinite(q.blendLogitProbability(.4,.7,NaN)));
const p=q.pickSportsbookLineForGame({home:'A',away:'B'});
assert(p.homeSpreadOdds==null);
const rows=q.evaluateAllMatchups([{id:'x',sport:'basketball',home:'TBD',away:'TBD'}]);
assert.equal(rows[0].bestKelly,0); assert.equal(rows[0].mlSignal,'PASS');
assert.equal(rows[0].dataQuality,'missing-team');
const props=q.buildEvaluatedProps([{id:'p',player:'Unknown',sport:'basketball',market:'points',line:20,overOdds:-110,underOdds:-110}]);
assert.equal(props[0].propKelly,0);assert.equal(props[0].signal,'PASS');
const cop=q.simulateCorrelatedPropsCopula([{line:2.5,projection:2,sd:1.5,dist:'POISSON',market:'goals',side:'OVER'}],{trials:20000});
assert(Math.abs(cop.legWinProbs[0]-(1-q.poissonCDF(2,2)))<.025);
console.log('Targeted regressions passed (not full browser/model validation).');
'''

def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument('repository',type=pathlib.Path); ap.add_argument('--apply',action='store_true')
    args=ap.parse_args(); root=args.repository.resolve()
    if not shutil.which('node'): raise SystemExit('Node.js is required; no files changed.')
    names=['quant-engine.js','kelly-optimizer.js','backtest-harness.js','sw.js']
    src={n:(root/n).read_text(encoding='utf8') for n in names}
    if MARK in src['quant-engine.js']:
        raise SystemExit('v3 already installed; no files changed. Review prior manifest/tests.')
    if 'conservative audit patch v2' in src['quant-engine.js']:
        raise SystemExit('v2 source detected: this source-specific installer refuses to stack patches.')
    original=dict(src); manifest=[]
    def change(file,old,new,count=1):
        actual=src[file].count(old)
        if actual!=count: raise RuntimeError(f'{file}: anchor count {actual}, expected {count}: {old[:90]}')
        src[file]=src[file].replace(old,new)
        manifest.append({'file':file,'anchor':old[:100],'occurrences':actual})
    q='quant-engine.js'; b='backtest-harness.js'; k='kelly-optimizer.js'
    # DEVELOPER: source-specific anchors are intentional; never best-effort patch.
    change(q,'g.homeSpreadOdds || -110','g.homeSpreadOdds ?? null')
    change(q,'g.awaySpreadOdds || -110','g.awaySpreadOdds ?? null')
    change(q,'line.homeSpreadOdds || -110','line.homeSpreadOdds ?? null')
    change(q,'line.awaySpreadOdds || -110','line.awaySpreadOdds ?? null')
    change(q,'Number(effHomeSpOdds) || -110, aSpOdds = Number(effAwaySpOdds) || -110','effHomeSpOdds, aSpOdds = effAwaySpOdds')
    change(q,'const hasSpreadLine = effHomeSpread','const hasSpreadLine = Number.isFinite(decimalFromAmerican(hSpOdds)) && Number.isFinite(decimalFromAmerican(aSpOdds)) && effHomeSpread')
    change(q,'const hasGameOu = Number.isFinite(sim.mktTotal) && sim.mktTotal > 0;','const hasGameOu = line.overUnder != null && line.overUnder !== "" && Number.isFinite(Number(line.overUnder)) && Number(line.overUnder) > 0;')
    change(q,'overUnder: line.overUnder || g.overUnder','overUnder: line.overUnder')
    change(q,'const evaluated = (gamesList || []).filter', '// DEVELOPER: missing identities cannot produce priced recommendations.\n    const evaluated = (gamesList || []).filter')
    anchor='bestEdgePct, bestEv, singleKelly: bestKelly, bestKelly'
    change(q,anchor,anchor+''',
        ...(!g.home || !g.away || /^(TBD|Team\s*\d*|Unknown)$/i.test(g.home) || /^(TBD|Team\s*\d*|Unknown)$/i.test(g.away) ? {dataQuality:"missing-team", actionable:false, mlSignal:"PASS", bestEdgePct:null, bestEv:null, bestKelly:0, singleKelly:0} : {dataQuality:"observed-identities"})''')
    change(q,'(Number(mult) || 0.25)','auditMultiplier(mult)')
    change(q,'fullKelly * mult * penalty','fullKelly * auditMultiplier(mult) * penalty')
    # DEVELOPER: replace the specific sizing anchor first; avoid overlapping EV anchors.
    change(q,'const p = clampProb(prob), b = dec - 1;\n    if (!Number.isFinite(b)', 'if (!Number.isFinite(prob) || prob < 0 || prob > 1) return {kellyPct:0,tailLossEstimate:0};\n    const p = clampProb(prob), b = dec - 1;\n    if (!Number.isFinite(b)')
    change(q,'const p = clampProb(prob), b = dec - 1;', 'if (!Number.isFinite(prob) || prob < 0 || prob > 1) return null;\n    const p = clampProb(prob), b = dec - 1;', count=2)
    # Keep sizing's structured failure above; its additional guard is unreachable for invalid input.
    change(q,'const p = clampProb(prob); return Math.max','if (!Number.isFinite(prob) || prob < 0 || prob > 1) return 0;\n    const p = clampProb(prob); return Math.max')
    change(q,'Number(w) ?? 0.65','Number.isFinite(Number(w)) && w != null && w !== "" ? Number(w) : 0.65')
    # CDF exact log-PMF summation: bounded workload, no silent 500-count clipping.
    for fn,nextfn,pmf,args0 in [('poissonCDF','negBinPMF','poissonPMF','lambda'),('negBinomialCDF','logNormalCDF','negBinPMF','mu, variance')]:
        start=src[q].index('  function '+fn+'('); end=src[q].index('  function '+nextfn+'(',start)
        old=src[q][start:end]
        sig='k, lambda' if fn=='poissonCDF' else 'k, mu, variance'
        change(q,old,f'''  // DEVELOPER: exact finite CDF; resource limit throws rather than inventing tails.
  function {fn}({sig}) {{
    if (k === Infinity) return 1;
    if (k === -Infinity || k < 0) return 0;
    if (!Number.isFinite(k)) return NaN;
    const n = Math.floor(k); if(n>100000) throw new RangeError("CDF workload exceeds 100000");
    let sum=0, correction=0;
    for(let i=0;i<=n;i++) {{ const y={pmf}(i,{args0})-correction; const t=sum+y; correction=(t-sum)-y; sum=t; }}
    return clamp(sum,0,1);
  }}
''')
    change(q,'if (k < 0 || !Number.isInteger(k)) return 0;\n    const lam', 'if (k < 0 || !Number.isInteger(k)) return 0;\n    if (lambda === 0) return k === 0 ? 1 : 0;\n    if (!Number.isFinite(lambda) || lambda < 0) return NaN;\n    const lam')
    # Replay aggregate features before each target; reset derived state only.
    change(q,'buildTeamAndPropFeatureStore(games, state.props);','''// DEVELOPER: deterministic rebuild prevents stale/out-of-order ratings.
    ratingStore.elo.clear(); ratingStore.glicko2.clear(); ratingStore.processedGames.clear();
    ratingStore.lgbSamples=[]; ratingStore.lgbTrees=null; ratingStore.xgbTrees=null;
    for(const key of ["elo","glicko2","lightgbm"]) ratingStore.calibration[key]={logLossSum:0,correct:0,count:0};''')
    change(q,'const gameKey = g.id || `${sportTag}|${aNorm}@${hNorm}`;', 'const gameKey = `${sportTag}|${g.league || ""}|${g.id || `${aNorm}@${hNorm}|${g.startTimestamp}`}`;')
    change(q,'if (!Number.isFinite(aNum) || !Number.isFinite(hNum) || (aNum === 0 && hNum === 0)) continue;', 'if (g.awayScore == null || g.homeScore == null || !Number.isFinite(aNum) || !Number.isFinite(hNum) || aNum < 0 || hNum < 0) continue;')
    change(q,'const tFeatA = getTeamFeature(g.sport', '''const targetTs=Number(g.startTimestamp);
      if(!Number.isFinite(targetTs) || targetTs<=0) continue;
      const past=ordered.filter(pg=>pg!==g && Number(pg.startTimestamp)>0 && Number(pg.availableAt ?? pg.endTimestamp ?? (Number(pg.startTimestamp)+86400000))<targetTs);
      buildTeamAndPropFeatureStore(past, [], []);
      const tFeatA = getTeamFeature(g.sport''')
    change(q,'    rebuildSpforgeAgg();\n    if (ratingStore.lgbSamples', '    buildTeamAndPropFeatureStore(games, state.props, state.standings);\n    rebuildSpforgeAgg();\n    if (ratingStore.lgbSamples')
    change(q,'+ Math.log(yPos);','+ Math.log(yPos) + 0.5 * Math.log(sig2);')
    change(q,'if (hasProfile) {\n          const ctxRecentVals', 'if (hasProfile && probRes.dist !== "POISSON_BINOMIAL") {\n          const ctxRecentVals')
    change(q,'mcmcOverProb = mcmcRes.mcmcOverProb;', 'mcmcOverProb = mcmcRes.converged ? mcmcRes.mcmcOverProb : probRes.overProb;')
    change(q,'const displayPlayRec = p.bbVerdict || playRec;', 'const displayPlayRec = hasProfile ? (p.bbVerdict || playRec) : "MISSING DATA / SKIP";')
    change(q,'contextMeta: { oppDefMult:', '...(!hasProfile ? {actionable:false,dataQuality:"missing-profile",signal:"PASS",propKelly:0,tailLossEstimate:0,edgePct:null,evPct:null} : {}),\n        contextMeta: { oppDefMult:')
    # evPct appears later in literal: ensure fallback wins over the later property.
    change(q,'evPct: Number.isFinite(bestEv) ? Number(bestEv.toFixed(1)) : null','evPct: hasProfile && Number.isFinite(bestEv) ? Number(bestEv.toFixed(1)) : null')
    change(q,'const bins = ratingStore.calibration?.probCal?.bins || [];\n    if (bins.length)', 'const bins = []; // DEVELOPER: no in-sample bin correction in production.\n    if (bins.length)')
    change(q,'temp: fit.temp, bias: fit.bias, brierCal: metrics.brierCal','evaluationScope:"in-sample-not-held-out", temp: fit.temp, bias: fit.bias, brierCal: metrics.brierCal')
    # Gaussian marginal-threshold copula avoids normal approximations to count quantiles.
    change(q,'const useT = Number.isFinite(df) && df > 2;', 'const useT = false; // DEVELOPER: Gaussian copula; df is deprecated.')
    change(q,'r = (opp && !(pA && pB && pA === pB && mA === mB)) ? -baseR * 0.85 : baseR * 0.85;', 'r = Math.abs(baseR) * 0.85; // latent statistic dependence; side handled by thresholds')
    start=src[q].index('        const val = lm.dist === "LOGNORMAL"'); end=src[q].index('        if (hit) legHits',start)
    change(q,src[q][start:end],'''        const discrete=["POISSON","NEGBIN","POISSON_BINOMIAL"].includes(lm.dist);
        const cdf=(x)=>lm.dist==="POISSON" ? poissonCDF(Math.floor(x),lm.mean) : lm.dist==="NEGBIN" ? negBinomialCDF(Math.floor(x),lm.mean,Math.max(lm.mean*1.2,lm.sd*lm.sd)) : lm.dist==="LOGNORMAL" ? logNormalCDF(x,lm.mean,lm.sd) : lm.dist==="POISSON_BINOMIAL" ? Array.from(poissonBinomialPMF(buildPoissonBinomialTrials(lm.mean,lm.line,valid[i].sport,valid[i].market))).reduce((s,p,k)=>s+(k<=Math.floor(x)?p:0),0) : normalCDF(x,lm.mean,lm.sd);
        const lower=discrete ? Math.ceil(lm.line)-1 : lm.line;
        const hit = lm.side === "UNDER" ? u < cdf(lower) : u > cdf(lm.line);
''')
    change(q,'const h = samplePoisson(rng, lH);\n        const a = samplePoisson(rng, lA);','const h = sportCat === "baseball" ? sampleNegBin(rng,lH,lH*(1+0.14*lH)) : samplePoisson(rng,lH);\n        const a = sportCat === "baseball" ? sampleNegBin(rng,lA,lA*(1+0.14*lA)) : samplePoisson(rng,lA);')
    change(q,'+ base.homeAdv + b2bPts;', '+ (isNeutral ? 0 : base.homeAdv) + b2bPts;')
    change(q,'+ dcFit.homeAdv),', '+ (isNeutral ? 0 : dcFit.homeAdv)),')
    guess='/WIMBLEDON|US OPEN|FRENCH OPEN|ROLAND GARROS|AUSTRALIAN OPEN|GRAND SLAM/i.test(String(leagueCode || gameObj?.name || ""))'
    change(q,guess,'Number(gameObj?.bestOf) === 5',2)
    guess='/BO5|GRAND FINAL/i.test(String(leagueCode || gameObj?.name || ""))'
    change(q,guess,'Number(gameObj?.bestOf) === 5',2)
    change(q,'sportModelProbHome = isBo5\n', 'sportModelProbHome = Number(gameObj?.bestOf) === 1 ? pMapH : isBo5\n')
    helper='''\n  // DEVELOPER: invalid sizing fails closed; explicit zero means no exposure.
  function auditMultiplier(x) { return x != null && x !== "" && Number.isFinite(Number(x)) ? clamp(Number(x),0,1) : 0; }
'''
    change(q,'  function clamp(v, lo, hi)',helper+'  function clamp(v, lo, hi)')
    src[q]=MARK+'\n'+src[q]
    change(k,'const active = bets.filter', '// DEVELOPER: reject malformed controls before constructing covariance.\n      if (!Number.isFinite(mult) || mult <= 0 || !Number.isFinite(maxGrossExposure) || maxGrossExposure <= 0) return [];\n      mult=Math.min(1,mult); maxGrossExposure=Math.min(1,maxGrossExposure);\n      const active = bets.filter')
    change(b,'standings: opts.standings || []','standings: [] // DEVELOPER: current standings are future information')
    change(b,'const priorGames = sorted.slice(0, i).map', 'const priorGames = sorted.slice(0, i).filter(pg=>Number(pg.availableAt ?? pg.endTimestamp ?? (Number(pg.dateMs)+86400000)) < Number(g.dateMs)).map')
    change(b,'const g = sorted[i];','const g = sorted[i];\n      if(!Number.isFinite(g.dateMs) || !Number.isFinite(g.homeScore) || !Number.isFinite(g.awayScore) || g.homeScore===g.awayScore || ["soccer","golf","racing"].includes(g.sport) || !Number.isFinite(toDecimal(g.openHomeOdds)) || !Number.isFinite(toDecimal(g.openAwayOdds))) continue;')
    change(b,'g.openHomeOdds || g.closeHomeOdds','g.openHomeOdds',4)
    change(b,'g.openAwayOdds || g.closeAwayOdds','g.openAwayOdds',4)
    change(b,'return 2.0;', 'return NaN;')
    change(b,'for (const p of historicalProps || []) {','for (const p of historicalProps || []) {\n      if(!Number.isFinite(p.actual) || !Number.isFinite(p.line) || p.actual===p.line) continue;')
    change(b,'count: sorted.length,','count: outcomes.length,')
    change(b,'homeScore: g.homeScore,\n          homeOdds:', 'homeOdds:')
    change(b,'awayScore: g.awayScore,\n          homeOdds:', 'homeOdds:',count=0) if False else None
    # Remove target score fields without affecting settlement source.
    change(b,'          awayScore: g.awayScore,\n','')
    # Service worker patched separately; preserve assets but fix lifecycle semantics.
    change('sw.js','quant-sports-v1.6.3','quant-sports-audit-v3')
    change('sw.js','k !== CACHE_NAME','k.startsWith("quant-sports-") && k !== CACHE_NAME')
    change('sw.js','cache.addAll(SHELL_ASSETS).catch(() => {})','Promise.all(SHELL_ASSETS.map(asset=>cache.add(asset).catch(()=>{})))')
    change('sw.js','return cached || networkFetch;', 'return networkFetch.then(res=>res || cached || new Response("Offline: resource unavailable",{status:503}));')
    with tempfile.TemporaryDirectory(prefix='sports-audit-v3-') as tmp:
        stage=pathlib.Path(tmp)
        for n,text in src.items(): (stage/n).write_text(text,encoding='utf8')
        (stage/'audit-regressions.cjs').write_text(TESTS,encoding='utf8')
        for n in names: subprocess.run(['node','--check',str(stage/n)],check=True)
        subprocess.run(['node','audit-regressions.cjs'],cwd=stage,check=True)
        print(json.dumps(manifest,indent=2)); print(AUDIT)
        if not args.apply:
            print('Dry-run passed. No repository files changed. Re-run with --apply after review.'); return
        # DEVELOPER: optimistic concurrency check prevents clobbering concurrent edits.
        for n in names:
            if (root/n).read_text(encoding='utf8')!=original[n]: raise RuntimeError('Source changed during staging: '+n)
        stamp=datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        backup=root/('.audit-backup-'+stamp); backup.mkdir()
        extra={'AUDIT_V3.md':AUDIT,'audit-regressions.cjs':TESTS,'audit-patch-manifest.json':json.dumps(manifest,indent=2)}
        outputs={**src,**extra}; existed={n:(root/n).exists() for n in outputs}
        for n in outputs:
            if existed[n]: shutil.copy2(root/n,backup/n)
        try:
            for n,text in outputs.items():
                temp=root/(n+'.audit-tmp'); temp.write_text(text,encoding='utf8'); temp.replace(root/n)
        except BaseException:
            for n in outputs:
                if existed[n]: shutil.copy2(backup/n,root/n)
                else: (root/n).unlink(missing_ok=True)
                (root/(n+'.audit-tmp')).unlink(missing_ok=True)
            raise
        hashes={n:hashlib.sha256((root/n).read_bytes()).hexdigest() for n in outputs}
        (backup/'installed-sha256.json').write_text(json.dumps(hashes,indent=2))
        print('Applied tested patch. Backup:',backup)

if __name__=='__main__':
    try: main()
    except (Exception,KeyboardInterrupt) as exc: raise SystemExit('Patch aborted: '+str(exc))
