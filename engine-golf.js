/* ═══════════════════════════════════════════════════════════════════════
 * engine-golf.js — Golf Tournament Antithetic Monte Carlo Evaluation (UMD)
 *
 * Extracted from engine-evaluation.js so matchup evaluation and golf field
 * simulation stay in separate modules.
 * ═══════════════════════════════════════════════════════════════════════ */
(function(root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.EngineGolf = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function() {
  "use strict";

  function createGolfEvaluation(ctx) {
    const {
      ratingStore,
      canonicalTeamKey,
      clamp,
      clampProb,
      mulberry32,
      seededHash,
      sampleStandardNormal,
      probToAmerican
    } = ctx;

    function evaluateGolfTournament(tournament, { trials = 1600 } = {}) {
      if (!tournament || !Array.isArray(tournament.players) || !tournament.players.length) {
        return { ...(tournament || {}), evaluatedPlayers: [] };
      }
      const players = tournament.players.slice(0, 160);
      const n = players.length;
      const isDone = Boolean(tournament.completed);
      const curRnd = Math.max(1, Number(tournament.currentRound) || 1);
      const remRounds = isDone ? 0 : Math.max(0.5, 4 - (curRnd - 1) * 0.85);
      const sigmaTotal = isDone ? 0.01 : Math.sqrt(remRounds) * 2.85;
      const cutRank = Math.min(n, 65);

      const baseMean = new Float64Array(n);
      const sgRound = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const pl = players[i];
        const pKey = `golf:${canonicalTeamKey(pl.name)}`;
        const elo = ratingStore.elo.get(pKey) ?? (1540 - Math.min(120, (pl.order || i + 1) * 1.4));
        const sgPerRnd = clamp((elo - 1500) / 140, -1.8, 2.2);
        sgRound[i] = sgPerRnd;
        const curPar = Number.isFinite(Number(pl.toPar)) ? Number(pl.toPar) : 0;
        baseMean[i] = curPar - sgPerRnd * remRounds;
      }

      const winHits = new Float64Array(n);
      const top5Hits = new Int32Array(n);
      const top10Hits = new Int32Array(n);
      const cutHits = new Int32Array(n);
      const sumProj = new Float64Array(n);

      if (isDone) {
        const idxOrder = Array.from({ length: n }, (_, i) => i).sort((a, b) => (players[a].toPar - players[b].toPar) || (players[a].order - players[b].order));
        for (let r = 0; r < n; r++) {
          const idx = idxOrder[r];
          if (r === 0) winHits[idx] = trials;
          if (r < 5) top5Hits[idx] = trials;
          if (r < 10) top10Hits[idx] = trials;
          if (r < cutRank) cutHits[idx] = trials;
          sumProj[idx] = (Number(players[idx].toPar) || 0) * trials;
        }
      } else {
        const rng = mulberry32(seededHash(`golf|${tournament.id}|${curRnd}|${n}`));
        const simScores = new Float64Array(n);
        const prevZ = new Float64Array(n);
        const orderArr = Array.from({ length: n }, (_, i) => i);
        for (let tr = 0; tr < trials; tr++) {
          const anti = (tr % 2 === 1);
          for (let i = 0; i < n; i++) {
            if (!anti) prevZ[i] = sampleStandardNormal(rng);
            const z = anti ? -prevZ[i] : prevZ[i];
            const sc = baseMean[i] + z * sigmaTotal;
            simScores[i] = sc;
            sumProj[i] += sc;
          }
          orderArr.sort((a, b) => simScores[a] - simScores[b]);
          winHits[orderArr[0]] += 1;
          for (let r = 0; r < n; r++) {
            const idx = orderArr[r];
            if (r < 5) top5Hits[idx]++;
            if (r < 10) top10Hits[idx]++;
            if (r < cutRank) cutHits[idx]++;
          }
        }
      }

      const evaluatedPlayers = players.map((pl, i) => {
        const hitProb = (hits) => {
          const p = hits / trials;
          return p > 0 ? clampProb(p) : 0;
        };
        const winProb = hitProb(winHits[i]);
        const top5Prob = hitProb(top5Hits[i]);
        const top10Prob = hitProb(top10Hits[i]);
        const makeCutProb = curRnd >= 3 && !/CUT|WD|DQ/i.test(String(pl.pos || pl.statusText || "")) ? 0.995 : hitProb(cutHits[i]);
        const projToPar = Number((sumProj[i] / trials).toFixed(1));
        return {
          ...pl,
          winProbPct: Number((winProb * 100).toFixed(1)),
          top5ProbPct: Number((top5Prob * 100).toFixed(1)),
          top10ProbPct: Number((top10Prob * 100).toFixed(1)),
          makeCutProbPct: Number((makeCutProb * 100).toFixed(1)),
          projToPar,
          projToParDisplay: projToPar === 0 ? "E" : (projToPar > 0 ? `+${projToPar}` : `${projToPar}`),
          projSgRound: Number(sgRound[i].toFixed(2)),
          fairWinOdds: winHits[i] > 0 ? probToAmerican(winProb) : null
        };
      }).sort((a, b) => (b.winProbPct - a.winProbPct) || (a.projToPar - b.projToPar));

      return { ...tournament, evaluatedPlayers };
    }

    return Object.freeze({ evaluateGolfTournament });
  }

  return Object.freeze({ createGolfEvaluation });
});
