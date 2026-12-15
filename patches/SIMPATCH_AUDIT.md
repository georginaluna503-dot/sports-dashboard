# Simulator Patch Audit

## Scope
Applied the supplied `simpatch` to the sport simulators and audited the statistical and runtime behavior.

## Patch bugs found and fixed

1. **Arbitrary low-score equalizer.** The supplied patch forced 1-0 and 0-1 results to 1-1 with a fixed probability after the match. This ignored the fitted Dixon-Coles model and distorted win/draw shares. Replaced with Dixon-Coles tau weighting of low-score outcomes, using the fitted pre-match lambdas and rho.
2. **Zero rho treated as missing.** `Number(dcFit?.rho) || -0.09` replaced a valid zero correlation with `-0.09`. Replaced with explicit null/empty/finite checks for optional rho and lambda inputs.
3. **ZenGM soccer normal-margin model.** The patch added soccer to ZenGM with a normal margin and an arbitrary +/-0.25 draw band. That does not fit low-scoring soccer and was not used by the ensemble. Replaced with a Poisson/DC goal model using fitted rho/lambdas when available, and wired it into the soccer ensemble.
4. **Trial defaults were inert.** The patch raised simulator defaults and caps, but the engine still passed fixed 300/400/800 trial caps. Centralized budgets in `SportModels.resolveMcTrialBudget`: interactive default 450, basketball possession cap 300, cache key records the effective `simTrials:mcTrials` pair.
5. **Hockey shootout goals polluted totals.** The patch added a goal for every tied game and counted it in totals. OT goals now count in totals and margins; shootout-deciding goals resolve the winner and margin but are excluded from totals. Integer and alternate spreads settle on the recorded final margin.
6. **Baseball extra innings rate.** Extra-inning run rate now includes the ghost-runner effect (1.35x) before the six-inning tiebreak fallback.
7. **Duplicated and dead code.** Shared `dcLowScoreWeight` between the soccer grid and simulators, used `baseAvg` as a total fallback, removed the unreachable football tie counter, and removed the unused basketball baseline dependency.
8. **Missing regression coverage.** Added tests for rho weighting, ZenGM soccer, hockey and baseball overtime resolution, soccer draws, and the shared trial-budget helper.

## Verification
- `npm test`: 95/95 pass.
- Syntax checks pass for all root JavaScript files.
- Browser reload: 873 games, 3,351 props, 572 market rows, 450 trials, no sync or runtime errors.
- 80-game NBA benchmark at the default interactive budget: about 5.8 seconds in the Node VM, down from about 23.3 seconds at 1,000 trials.

## Remaining work
This change improves simulator correctness. It does not close the wider dashboard gaps: `data-feeds.js` is still large, refresh owners still wrap shared state, auto-refresh still mirrors state, and no full visual UX pass has been done.
