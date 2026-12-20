# Model Card — Quant Sports Analytics Dashboard

## Scope

This dashboard is a **client-side analytics and paper-trading tool**. It is not a
production betting signal service, a licensed sportsbook, or investment advice.
All grading and claims must stay inside that scope. No backend server is
required: the dashboard calls public ESPN endpoints directly from the browser,
and the seed refresh script runs locally in Node.

## Resources (data inputs only)

No paid feeds, servers, or third-party APIs are used beyond the public resources
the dashboard already reads:

- ESPN public Site v2, Core v2, and Common v3 endpoints (scores, odds, props,
  stats, standings, injuries, lineups).
- Optional SBR adapter (`sbr-odds.js`, off by default): when `enableSbr` is
  turned on, it reads the undocumented BookmakersReview / OddsTrader
  `odds-v2-service` GraphQL multi-book `currentLines` feed, matches events to
  dashboard games by league and team names, appends the book rows to
  `game.allOdds` beside ESPN rows, and recomputes the synthetic consensus.
  Direct browser POSTs need CORS, so an optional Worker or CORS proxy URL
  (`sbrProxyUrl`) is supported. `sportsdata-worker/sbr-proxy.mjs` implements
  this contract with strict Origin allowlist and shared-token checks (see
  Security notes below) and forwards only to BookmakersReview / OddsTrader
  https hosts; the legacy `sbr-proxy-worker/` entry re-exports its default
  handler. Failures are skipped without touching ESPN data.
- BetBetter public feeds or manually imported BetBetter JSON.
- PrizePicks projections imported by the user as JSON (file or paste).
- User-entered bet ledger, local pregame odds snapshots, and IndexedDB cache.

## Models and methods

- Elo, Glicko-2, Pythagorean/Log5, LightGBM/XGBoost-style trees, SRS blend.
- Dixon-Coles goal model for soccer and hockey; negative-binomial for baseball.
- Dedicated football drive simulator, basketball pace/efficiency simulator,
  ZenGM engine, tennis Markov chain, and golf antithetic Monte Carlo.
- Split modules: `engine-math.js` (shared RNG, samplers, and probability math),
  `engine-soccer.js` (single owner of soccer team lambdas, draw/win
  probabilities, and expected points share from team features, `mktTotal`, and
  `rho`), `sim-tennis.js` (tennis Markov math, major detection, format
  inference), `engine-golf.js` (golf Monte Carlo evaluation), and
  `engine-props.js` (prop evaluation). `sim-models.js` reuses `engine-math.js`
  random/sampling helpers and `engine-soccer.js` soccer rates instead of
  keeping duplicate implementations. Soccer outputs use one name for expected
  points share (`pointsShareHome`/`pointsShareAway`) and keep win probability
  (`pHome`/`mcWinProbHome`) separate; the duplicate `winShareHome` field is
  removed.
- Market consensus: `computeSyntheticPinnacleConsensus` builds a **synthetic**
  sharp-weighted consensus from the public ESPN book quotes. An optional
  Cloudflare Worker (`sportsdata-worker/`) can collect live Pinnacle quotes and
  serve a sharp benchmark feed; without a configured Worker there is no live
  Pinnacle feed, and labels say "synthetic consensus" or "single book".
- Steam detection: `detectMarketSteamMove` runs on the stored market-implied
  probability history (de-vigged book quotes, not model probabilities) of each
  game during live refresh, and counts books whose quote changed.
- Quarter lines: `expectedValueAsianQuarterLine` prices basketball and football
  quarter spreads with half-win and half-loss settlement.
- Props: Bayesian shrinkage, teammate usage redistribution after injuries
  (applied once; role-specific QB effects are separate), Monte Carlo, adaptive
  posterior-grid quadrature, Student-t copula for correlated legs, and asymmetric
  Kelly haircuts for stale or illiquid quotes. Normal-Normal props use a
  closed-form conjugate posterior (posterior and predictive SD); discrete and
  lognormal props use a deterministic adaptive Simpson grid in log(theta) that
  starts at the posterior mode and scales to the posterior width.
  `bayesianPropShrinkage` exposes the same posterior mean plus `posteriorSd`
  and `predictiveSd`.
- De-vigging: `noVigMultiWay` fits a power-probability model with Newton-Raphson;
  `noVigTwoWay` uses the same method. Asymmetric odds keep the overround without
  the equal-margin shortcut.
- Antithetic Monte Carlo: game simulators pair each independent normal stream
  z with -z across consecutive trials; home and away shocks stay separate
  streams. Prop Monte Carlo also uses antithetic pairs for normal and lognormal
  outcomes.
- Rating seeding: chronological seeding builds prior team features from
  same-sport past games in one pass, instead of rescanning all past games for
  each game.
- Meta-learning: `fitEnsembleWeights` fits regularized log-loss/Brier-optimal
  ensemble weights (softmax logit weights, L2 toward the prior). `fitMetaModel`
  uses a chronological 60/40 split, fits weights plus temperature/bias on the
  training slice, scores the holdout against the de-vigged market, and records a
  rolling market skill score. When a sport underperforms the market, its active
  record stores a `marketShrinkWeight` that increases the market weight in game
  totals, analytic/Monte-Carlo blends, and outer matchup blends. Inactive or
  in-sample records never change production weights.
- Domain box-score features: basketball team box scores derive pace/possessions,
  ORtg/DRtg, eFG%, TOV%, ORB%, and FTR. Football, soccer, and hockey derive
  regression-to-the-mean proxies (yards per play/point, expected turnovers and
  turnover luck, shot and shot-attempt shares, shooting/save percentages, PDO,
  possession, faceoffs, pass accuracy). Player box scores derive two-stage
  volume and rate stats (points per minute/per 36, usage proxy, yards per target,
  catch rate, yards per carry/attempt, opportunity rate, goals per shot, per-90
  rates). `getTeamEfficiencyAdj` applies bounded adjustments from these fields.
- Kelly sizing: fractional Kelly with portfolio correlation and exposure cap.
  Quote age haircuts reduce expected edge; prop book count scales liquidity and
  the position cap. Both fields are passed from live matchup and prop rows.
  Parameter-risk Kelly derives posterior SD from out-of-sample sample size and
  calibration error for thin-sample leagues; numeric SD inputs stay compatible.
  Cross-market correlation extends keyedVals shrinkage to spreads, totals, team
  totals, and props with a structural-prior fallback. Matchup backtests include
  deterministic moving-block bootstrap 95% CIs for ROI, CLV, and Sharpe.
- Durable CLV archive: IndexedDB schema v2 adds an append-only `clv_archive`
  store keyed by event/provider/capture time/kind with frozen closing lines and
  no 1,500-row truncation. JSON and NDJSON export/import are available from the
  Local Odds Archive panel.
- Web Worker: `quant-worker.js` runs Dixon-Coles fits, Student-t copula trials,
  portfolio Kelly, and walk-forward backtests off the main thread through
  `quant-worker-client.js`, with a local fallback when Workers are unavailable.
- Rate limits: ESPN fetches use per-endpoint throttling, exponential backoff
  with jitter, `Retry-After`, and a 429/503 circuit breaker. Changed JavaScript
  modules use `// @ts-check` and JSDoc; `jsconfig.json` enables editor/CI
  checking for the worker modules with no build step.
- Simulators: footballsim applies Dixon-Coles low-score weights with fixed model
  goal rates and late-game possession urgency; fbsimcore, basket-simulation,
  ZenGM (basketball, football, baseball, hockey, soccer), and the game Monte
  Carlo run 1,000-1,500 trials by default. Hockey and baseball ties resolve in
  OT/extra innings. The game Monte Carlo also returns team-total, first-half,
  and draw-no-bet derivatives; first-half margin uses mean M/2 and SD sigma/2
  from the regulation score, and team-total probabilities use the reported
  rounded line. Soccer and hockey game Monte Carlo reuses Dixon-Coles
  low-score weights. FootballSim anchors total team xG to the match total and
  applies opponent defense once, so weak defenses raise xG without quadratic
  growth. Soccer game Monte Carlo returns win probabilities (`mcWinProbHome`,
  `mcWinProbAway`, `mcDrawProb`) separately from expected points share
  (`mcPointsShareHome`, `mcPointsShareAway`); the ensemble blends and soccer
  metadata use expected points share, while win/draw UI uses win probability.
  Tennis uses two-server set probabilities, a 10-point super tiebreak in tour
  deciding sets (advantage in Grand Slams), and exposes set, deciding-set
  tiebreak, and match probabilities in the simulation output and odds modal.
  Tennis priors are stratified by tour/gender/surface in `SPORT_MODELS.tennis`.
  `classifyTennisContext` infers tour, gender, surface, and pre-match best-of-5
  format; `inferTennisFormat` uses the active calibrated edge once 12+ matches
  exist, otherwise the tour/surface prior edge (bounds 0.02-0.14).
  `runTennisCalibration` fits the serve edge from stored local match odds,
  winners, and set scores using expanding walk-forward folds over the final
  chronological window. It inverts the same two-server point-to-match chain the
  engine uses, scores the OOF holdout with a strict log-loss improvement gate,
  keeps post-start odds out of the fit, and records paired Brier uncertainty
  diagnostics (SE, 95% CI, t-stat, 80%-power MDE). `inferTennisFormat` uses
  Grand Slam format overrides before the pre-match heuristics; women's and
  doubles matches stay Best of 3.
  Tennis match probabilities are shrunk toward the de-vigged moneyline in logit
  space (market weight ~0.58, capped divergence 0.62) when pregame odds exist.
- Dixon-Coles fits anchor recency decay to the latest valid game timestamp (or
  an explicit `asOfTimestamp` cutoff) instead of wall-clock time. Historical
  cutoff fits never overwrite the live `dcParams` cache. Soccer fits add
  per-league `mu0`, home advantage, and low-score `rho` entries in `byLeague`,
  and the calibration soccer draw estimate applies the low-score Dixon-Coles
  tau weights.

## Evaluation protocol and gates

- Matchup calibration: chronological 60/40 split when at least 20 fit games and
  10 holdout games exist (minimum 30 total). Records are labelled `out-of-sample-chronological-holdout`
  or `in-sample-not-held-out`. Production uses the holdout weights, temperature,
  bias, and market shrink only when the gate passes. Recency weights use the sample's latest timestamp (or
  `asOfTimestamp`) so historical runs are deterministic and leak-free. Paired
  holdout Brier error uncertainty (SE, 95% CI, t-stat, 80%-power MDE) is
  attached to `sampleGate.uncertainty` as a diagnostic and does not relax or
  tighten the existing sample-count gate.
- Prop calibration: chronological 60/40 split per player stat; minimum 30 held-out
  props (20 per sport for sport-specific weights). The temperature is fit on the
  first 70% of each player's held-out predictions and scored on the last 30%
  (minimum 10 evaluations). Below that it is labelled `in-sample-not-held-out`.
- Matchup backtest: strictly walk-forward. Prior games must be available before
  kickoff (`availableAt`/`endTimestamp`), and a missing open price is never
  replaced with the close price. `backtest-harness.js` accepts local stored
  games, `pregameSnapshots`, and `betLedger` history. It attaches only
  synchronized, timestamped pregame snapshot moneyline pairs; separate ledger
  prices are summarized but never used as a market. It enriches ESPN scoreboard
  days with Core v2 open/close odds. It falls back from `site.api.espn.com` to
  `site.web.api.espn.com` when the primary host is unavailable and fetches
  scoreboards one day per request.
- Prop backtest: `history` must contain `{value, availableAt}` observations
  timestamped before `predictionAt`. Untimestamped or future observations are
  excluded.
- Sample gates: matchup backtests flag samples under 200 games or 30 bets.
  Matchup calibration needs 30 games plus 10 holdout games; prop calibration
  needs 30 held-out props plus 10 holdout evaluations; tennis calibration needs
  12 matches plus 5 holdout matches. Records that fail a gate are labelled
  `in-sample-not-held-out` and are not applied: the active temperature stays
  1.0, bias stays 0.0, and the tennis serve edge stays at the prior 0.07.
- Calibration metrics recorded: Brier score, log-loss, and ECE for the fitted
  window and the holdout window. Local snapshot, ledger, and backtest fixtures
  cover Brier, log-loss, ECE, market baseline, and calibration gating without
  network access.
- Backtest metrics recorded: Brier score, log-loss, and ECE for the model over
  all evaluated games; the de-vigged ESPN closing market baseline is computed
  over games with valid closing odds, and BSS uses only games present in both.
- CLV: ESPN snapshot records are measured against ESPN closing odds (a closing-price proxy). When the optional Worker sharp feed is configured, Pinnacle sharp CLV is shown separately and labelled by provider. For both feeds, opening and closing are the first and last pregame snapshots captured by this app or Worker, not official book opening/closing lines. A closing snapshot is used only when it was captured at or before kickoff.

## Data quality labels

- Every matchup line shows book count, source book, provider quote age, and
  consensus label. Only real, complete, source-timestamped book tuples can form
  consensus; otherwise the label reads "Consensus unavailable: unverified or
  insufficient book quotes". Quotes older than 2 minutes or without a provider
  timestamp are `WEAK`, cannot be sized, and are marked `WEAK EV`.
- Every prop line shows its source (`public feed`, `imported JSON`), book count
  across books for the same player/market/line, quote age, and injury/usage
  adjustments. Provider quote time (`sourceQuoteAt`) is kept separate from local
  receipt and parse time; props without a recent provider timestamp cannot be
  logged. Single-book or stale prop lines are marked `WEAK EV`; OUT players show
  `OUT` instead of a WEAK badge.
- The visible multi-book label reads "Observed multi-book consensus".
- Missing odds stay null. Missing model data sets `missingModelData=true` and
  forces `PASS` and zero stake. Ineligible or stale quotes also force `PASS` and
  zero stake.
- The Lab can evaluate saved moneyline ledger picks with `research-audit.js`
  and export a replayable `sports-research-audit-v1` bundle. Export does not
  imply research release readiness; release gates stay fail-closed.

## Local odds archive, validation, risk view, and audit chain

- `odds-archive.js` stores timestamped multi-book snapshots in IndexedDB
  (`sports_dashboard_odds_archive_v1`, object store `quote_records`) with an
  in-memory fallback and a localStorage summary. Live polls feed the archive
  through `DataFeeds.recordClientOddsSnapshots`. `fetchEspnArchive()` backfills
  completed games from ESPN scoreboards (`site.web.api.espn.com`) and Core v2
  event odds (`sports.core.api.espn.com`). Core-sourced records use source
  `ESPN Core v2 Archive` (`espn-core-open-close`); scoreboard-only games use
  `ESPN Scoreboard Archive` (`espn-scoreboard-snapshot`) with no fabricated
  closing price. Missing prices and timestamps stay null. The bundled
  `espn-archive-seed.js` contains real completed-game Core v2 records fetched
  on 2026-12-16 across 16 ESPN leagues (NBA, NCAAB, NCAAW, NFL, NCAAF, NHL,
  UFC, EPL, UEL, UECL, Ligue 1, La Liga, Serie A, Bundesliga, MLS, and Liga MX);
  it loads only when the local archive is empty. Missing games are never
  invented, and missing open spread/total stay null (the closing line is never
  copied into the opener). The seed is stored in compact one-record-per-line
  format. Refresh it with `npm run seed:espn` (or
  `node scripts/fetch-espn-archive-seed.js --days=7`); the script uses Node 18+
  built-in `fetch`, rewrites the blocked `site.api.espn.com` host to
  `site.web.api.espn.com`, keeps only validated Core v2 records, and writes the
  file atomically. It needs no backend, API key, or browser. Dates use UTC.
  The script fails closed when fetch errors, the odds lookup cap, or zero Core
  records make the snapshot incomplete; `--allow-partial` overrides that check.
  ESPN has no scoreboard feed for esports (HTTP 400), so archive sync skips that
  league to keep sync error counts truthful.
- `computeDataHealth()` grades current odds coverage (ML/spread/total), multi-book
  depth, quote freshness, provider errors, and archive coverage (0-100, grades
  A-F) and lists concrete flags. The Lab panel shows the grade, counts, last
  sync, and per-league archive rows.
- Per-league walk-forward validation reports chronological ROI, CLV, Brier,
  market Brier, BSS, t-statistics, and sample gates per league. The wider
  Benjamini-Hochberg FDR family covers overall ROI, CLV, Brier skill vs market,
  and per-league ROI/CLV/Brier-skill hypotheses. Leagues below the sample gate
  (30 games, 10 bets) remain visible with `SMALL` but do not enter the BH family.
- The Ledger risk view reports OPEN exposure buckets by sport, league, game,
  book, and market using the same stake normalization as portfolio exposure
  (`stakeFraction`, `portfolioKellyPct`, `stakeUnits`, 1u = 1% default). Advisory
  caps: single bet 3%, same game 5%, league 10%, book 15%. Drawdown throttles
  Kelly: 5% CAUTION 0.75x, 10% REDUCE 0.5x, 20% or gross-cap halt 0x. Caps are
  advisory warnings, not automatic bet rejection.
- Research audit bundles are SHA-256 hash chained over canonical JSON
  (genesis hash, per-record links, head hash, bundle hash). `verifyBundle()`
  recomputes the chain and offline evaluation; exported bundles link records,
  settings, evaluation, and chain metadata. UIs mark a saved chain as stale
  when the current ledger no longer matches the saved bundle.

## Institutional sizing and durability

- Portfolio Kelly deducts gross exposure from OPEN `state.betLedger` rows
  before sizing new bets. Ledger `stakeUnits` are percentage points of bankroll
  (1u = 1%) in both ledger-derived and explicit open-position paths. Residual
  gross capacity at or below 0.1% halts new allocations with
  `allocationHaltedReason`; `qpMeta` reports `openExposurePct` and
  `effectiveMaxGrossExposurePct`. The UI marks this state as `HALTED` and marks
  a saved backtest as `STALE` when its dataset signature no longer matches
  current ESPN scores, moneylines, pregame snapshots, or blend/min-edge
  settings.
- Cross-book consensus rejects dislocated quotes when the best executable line
  per outcome implies a synthetic overround below 0.985. The check covers
  2-way and 3-way markets. `selectBestExecutableLine` returns the best fresh,
  non-synthetic line for HOME, AWAY, or DRAW.
- Matchup and ESPN walk-forward backtests apply `slippageHaircutPct`
  (default 0.5%) to decimal payouts on both sides and report `dsrMetrics`:
  per-bet Sharpe, PSR, DSR, skewness, kurtosis, and the trial-adjusted
  benchmark SR. The Lab and portfolio views show DSR, slippage, and OPEN
  ledger exposure with the residual 25% gross cap.
- Ledger mutations are journaled to `sports_ledger_wal_v1` before memory
  changes and cleared only after the durable ledger mirror save succeeds.
  Pending entries replay at startup through `recoverLedgerWal`.

## Institutional engine facade and hardening

- `institutional-engine.js` composes the existing modules as `window.InstitutionalEngine`
  (also exposed by `QuantEngine.InstitutionalEngine`): `assessPortfolio`,
  `evaluateMarket`, `runShadowChallenge`, `verifyForwardLog`, `buildForwardAudit`
  and `verifyBundle`. It is loaded by `index.html` and listed in the service-worker
  shell. It does not copy pricing math or change production blend weights.
- Same-game Kelly caps now subtract open positions in the same sport and game
  before sizing new bets. `getPortfolioRiskPolicy()` publishes the solver caps
  (25% gross, 12% game, 8% single, 4.5% illiquid prop) and advisory Ledger caps
  (3% single, 5% game, 10% league, 15% book) together.
- Backtests restore the live QuantEngine host and rating-store state after
  running, keep situational calibration as a shadow recommendation only, and
  compute walk-forward CLV from the snapshot open price taken versus the
  snapshot close. Backtest output now carries `evaluatedGames` rows for
  governance.
- Ledger auto-grade leaves missing statistics open, treats a missing stake as 1u,
  clears recovered WAL entries after a successful persist, and matches UI MARKET
  rows through shared market aliases. Market-integrity guards reject incomplete
  tuples, implausible high-hold quotes and incoherent single-book sets. Shadow
  governance requires paired model and market probabilities, enforces `eceMax`
  directly and returns null p-values for degenerate samples. Forward logs allow
  one decision per event and market.
- Slow-feed cache freshness is tracked per league (`providers`, `futures`,
  `standings`, `leagueStats`, `injuries`) and per team (`teamHistory`), with a
  scalar stamp for `news`. Successful empty results are cached; failed fetches
  keep old data and old stamps. Slow HTTP cache TTL is clamped to
  `cacheTtlMin`, and `useCache=false` refreshes the cached copy.

## Intelligence, governance and data-pipeline upgrades (v1.24.0)

- Book leadership scoring (`archive-analytics.js`) uses observed archive
  snapshot transitions (who moves first, co-moves, moves within the follow
  window) plus multi-book open→close agreement toward the median move. Scores
  are shrunk toward neutral 0.5, weight = 2×shrunk clamped to 0.50–2.00, and
  require ≥8 events, ≥10 quotes and ≥3 observed transitions. A single book’s
  move is never compared with itself, and the bundled seed (DraftKings
  snapshots with zero observed transitions) reports all books `UNRATED` at
  1.00× instead of inventing leaders. Weights feed ML/spread multi-book
  consensus only; unweighted books stay at 1.00×.
- Empirical power de-vig (`fitDevigProfile`, `empiricalNoVig`) is fitted by
  bisection per book+league, league, book and global with a 20-quote reliability
  gate. Lookup order is book+league → league → book → global → standard
  multi-way no-vig fallback. The engine records `devigInfo` (source, power k,
  samples, group) on evaluated markets and attribution.
- Cross-market conflict detector flags ML↔spread mismatch, implausible/negative
  totals, team-total impossibility, high/negative hold, multi-book spread/total
  splits, ML disagreement, prop line splits, duplicate book lines and prop
  hold anomalies. Findings are heuristic review cues, not proof of error or
  arbitrage.
- Champion/challenger shadow testing (`model-governance.js`) uses a
  chronological 70/30 train/holdout split, Platt calibration fitted on train
  only, Brier/log-loss/ECE, paired log-loss tests, and Benjamini-Hochberg FDR.
  Gates default to ≥200 rows, ≥60 holdout rows, q ≤ 0.10 and ECE ≤ 0.06.
  Promotion is suggestion-only: production blend weights never change
  automatically.
- Live win-probability and in-game edge (`live-edge.js`) parse ESPN
  `winprobability` plays, sort them chronologically, and compare the latest
  probability with the de-vigged live moneyline. Missing curves or prices stay
  empty and are reported; stale quotes are labelled `STALE`.
- Pick attribution (`pick-attribution.js`) explains market and prop picks by
  listing probability edge, EV, price, consensus/dispersion, quote age, prop
  projection/recent-form context and data-quality caveats. Missing inputs are
  reported as missing and never invented.
- Watchlist and local alerts (`watchlist-alerts.js`) store baseline snapshots
  in `localStorage` and trigger on line moves (spread/total ≥0.5, prop line
  ≥0.5), odds moves (≥8), model EV ≥3% (from engine `bestEv`/`mlEv`/`spEv`),
  stale quotes (>10 min), live games, or entries missing from the feed. Browser
  notifications are opt-in, warn-only, deduped for 15 minutes, and the enabled
  preference persists locally; alerts dispatch on refresh while enabled.
- Empirical same-player prop correlations (`prop-correlations.js`) use
  `keyedVals` game logs first and `recentVals` fallback, shrunk with
  n/(n+10) where n is the total number of overlapping game observations (and
  `samples` reports how many player segments contributed), clamped to ±0.95
  and PSD-projected for the copula. Pairs need ≥5 overlapping games and are
  marked `SMALL` when total overlap<10 or mean overlap<5.
  `prop-calibration.js` also falls back to `recentVals` when shared
  `keyedVals` are too short.
- Uncertainty bands (`uncertainty.js`) expose Wilson/normal proportion bands,
  t-based mean/ROI confidence intervals and sample gates across the Ledger,
  Lab and Intelligence views. Small samples remain visible and labelled, not
  hidden.
- Odds archive storage was split into pure helpers (`odds-archive-utils.js`)
  and an IndexedDB + memory store (`odds-archive-store.js`); the orchestrator
  (`odds-archive.js`) adds `pruneArchive`, `getQuota`, `getLastImportResult`
  and `getMemoryRecords`. Default archive sync cap is 500 odds games. Import
  validates schema/archive id/timestamps, caps books per record at 16 and
  reports rejected rows. Retention policy (default 180 days / 5000 records)
  can auto-prune after sync. Pruning deletes by age first, then oldest above
  the record cap, and rebuilds the summary from what remains.

## Scheduled collector and sharp feed (v1.26.0)

- `sportsdata-worker/` is an optional Cloudflare Worker. It combines the
  hardened SBR GraphQL proxy (`POST /sbr`, plus `POST /` and `/sbr-proxy`
  aliases), the sportsdata-mcp port (`POST /mcp`), and the scheduled collector
  in one Worker. It ports the Pinnacle Arcadia guest API flow from
  `sportsdata-mcp` (same `/sports` → matchups → straight markets path and
  headers) to Workers JavaScript, adds an every-minute cron that collects
  pregame ESPN odds every fifth minute, and stores snapshots in D1 with 14-day
  retention by default. `POST /v1/collect` requires `COLLECTOR_TOKEN`.
- Each Worker run caps provider fetches to stay inside Workers Free subrequest
  limits: `MAX_FETCH_REQUESTS` defaults to 20 external fetches, ESPN fetches up
  to `ESPN_MAX_LEAGUES_PER_RUN` (default 3) leagues per run and rotates through
  the configured list, and Pinnacle uses the remaining budget. Partial rows are
  kept when a provider fails. ESPN HTTP 403 blocks are recorded as non-fatal
  `warnings`; Pinnacle challenge pages and other failures are recorded in
  `errors`, and rows from the other provider are still saved. The feed does not
  pretend a failed feed is current.
- Pinnacle prices are normalized to American odds. Only period 0 moneyline,
  spread and total markets are used; alternate lines and team totals are
  ignored.
- The browser adds `game.sharpBenchmark` metadata from `/v1/sharp-feed` and
  records Pinnacle opening/latest/closing lines in the local CLV snapshot and
  archive. A Pinnacle row is added to `game.allOdds` only when the quote is
  pregame, not live, and fresh (2-minute max age, matching engine freshness).
  Stale sharp quotes stay metadata only and never invent `sourceQuoteAt`.
- If the Worker URL is empty, the feature is disabled, or the fetch fails, the
  browser sync is a no-op for game odds; browser polling, SBR handling and the
  local IndexedDB CLV archive remain active. The Worker still needs a real
  Cloudflare deployment and a reachable Pinnacle endpoint to prove live CLV; no
  sharp edge is claimed from collected snapshots alone.
- `POST /mcp` (also `/v1/mcp`) is a stateless Streamable HTTP MCP endpoint
  (JSON-RPC 2.0, JSON responses) that exposes read-only `sportsdata-mcp`-style
  tools ported to Workers JavaScript: Pinnacle (17), ESPN site/core/web/CDN (9),
  NHL (11), MLB (62), NBA CDN (5), Worker data tools (`sharp_feed`,
  `sharp_history`, `odds_snapshots`, `collector_health`), and discovery tools
  (`list_available_groups`, `list_tools_by_capability`). Provider tools call the
  same public GET endpoints, headers, and parameters as `sportsdata-mcp` v0.33.0.
  Provider failures return MCP tool errors (`isError`) and never write to D1.
  The Python MCP server itself does not run in Workers, and the NBA `/stats/`
  dispatcher is not ported.

## Hard limits

With public ESPN, BetBetter, PrizePicks, and the optional SBR data only, the
dashboard cannot prove sharp-book CLV or true market consensus. With the
optional sharp Worker, CLV evidence depends on the Worker staying scheduled,
D1 retention, and Pinnacle not blocking requests. The dashboard does not claim
a proven edge from either source. SBR is an undocumented internal endpoint with no SLA: it may
block browser CORS requests or change without notice, and only mapped leagues
(NBA, NFL, MLB, NHL) are queried. Any institutional approval is limited to the
client-side analytics and paper-trading scope above.

## Versioning and compliance

- Engine version: `1.7.0-quant`.
- Cache version: `quant-sports-v1.26.0`.
- Cache TTLs are URL-tiered: 30 min for injuries/standings/teams, 10 min for
  gamelog/athlete/roster, 90 s for odds/feeds, 25 s for scoreboard/summary.
  IndexedDB writes skip unchanged JSON payloads. The Kelly multiplier supports
  0x (no stake).
- Informational-only disclaimer and responsible-gambling resources are shown in
  the footer and compliance panel.
- This file is the model card for audit reviews.

## Research upgrades (v1.25.0) — defaults and new evidence

- Default model-vs-market weight is 0.25 (was 0.65). A simulated efficient market with a noisy
  model and no real edge flagged 14-45% of games as positive EV at 0.65 while realized ROI was
  about -4%. Raise the weight only if a model-only backtest earns it.
- Default minimum-edge filter is +2% (was -100% / all matchups).
- Lab runs separate backtests: model-only (no market input) and market-informed (closing no-vig
  blend at weight 0.25), reporting Brier and log loss against the closing line with paired 95% CIs.
  Per-league blend weights are fitted by log loss on the chronological 70% training split only,
  then scored once on the untouched 30% holdout (minimum 20 train + 30 holdout games); they are
  never auto-applied.
- Soccer uses a walk-forward three-way Dixon-Coles backtest scored with ranked probability score
  (RPS), against smoothed league base rates.
- ROI sample gates require 200 games, a 100-bet floor and 80% statistical power for a 2% ROI edge
  (typically thousands of bets); Brier and CLV are the headline evidence. Post-hoc power is removed.
- Kelly sizing shrinks probability toward the chosen side's market probability by posterior
  uncertainty and sizes on a half-SD lower-bound probability; the QuantEngine wrapper forwards
  `marketProb`, and matchups pass simulator model dispersion (clamped 2–20%). The duplicated
  tail-loss field is removed; bankroll Monte Carlo reports drawdown (median/p95 max drawdown,
  ruin probability, seeded).
- Forward test: pregame predictions are timestamped before kickoff, frozen to the initial model
  parameters (SHA-256 params hash including active calibration temperature/bias and a SHA-256
  engine-code fingerprint) and hash-chained with the research-audit bundle schema. Repeated
  refreshes silently skip already-frozen games. Unverified ESPN scoreboard quotes keep
  `providerTimestamp=null` and `providerTimeVerified=false`; the capture observation time is used
  only for input provenance, and the audit evaluator rejects the record as
  `unknown-or-invalid-provider-time` rather than treating capture time as provider time.
- Richer inputs: only prior completed games feed the model. Rolling soccer expected goals and
  basketball pace come from completed games that started before the target kickoff, read from
  Point-in-Time summary features (hydrated back by event id via `hydrateSummaryMetrics`). The
  target game's own summary is never used, and missing inputs are never invented.
- Committed report: `reports/calibration-report.json` is generated from the real ESPN archive seed
  by `scripts/generate-calibration-report.js`; `npm run report:check` fails CI on calibration regression.
- Per-league reliability plots show Wilson 95% intervals and label leagues `OK` only when they meet
  the count floor (default 30 games) AND pass an 80%-power gate for a 1pp Brier effect; otherwise
  they are `THIN`. Ledger and Intel bet sample gates use the same statistical-power gate (2pp ROI).
- Shared statistical helpers are consolidated in `stats-utils.js`; `model-governance.js`,
  `watchlist-alerts.js` and `prop-calibration.js` require it directly with no silent fallbacks.
  Default shadow candidates cluster around the 25% model / 75% market anchor.

## Retail usability, evidence, and security upgrades (v1.25.0)

- Simple view (`app-ui-simple.js`) is the default for new users; the choice is saved in
  browser storage under `sa_view_mode`. It shows core fields only (pick, line, odds, book,
  model probability, edge, quote age, source, method and sport), hides advanced tabs and
  dense tables, and blocks `+ Log` when a quote is WEAK, stale, missing model data, or has no
  positive stake. A Help dialog explains terms in plain words, and a status line shows the
  last good refresh, offline state, active refresh, and feed issues. Golf opens only in Pro
  view. Full and odds-only refreshes fetch only the selected sport/league and keep cached
  games from other leagues. Pro view keeps every existing table, chart, backtest and data
  setting.
- Multi-book display (`market-display.js`) adds best executable moneyline with book name,
  no-vig fair odds, price ranges, dispersion, book count and consensus labels. Prop rows show
  cross-book best lines, fair odds, ranges and source labels. Labels describe observed public
  quotes and never claim a sharp book or a live market.
- Forward evidence (`forward-test.js`, `scripts/check-calibration-report.js`) reports a flat
  1-unit W-L-P record, profit and ROI from frozen quote odds, CLV against closing odds, paired
  Brier improvement with a 95% confidence interval, and sample progress toward 200 paired
  games. `PROVEN EDGE` is shown only when the 200-game floor AND a positive confidence
  interval both pass. The committed report currently says `NO PROVEN EDGE` (167/200 paired
  games, CI -0.0033 to 0.0060), and the report check rejects a false or stale status.
- Ledger risk gate (`ledger-risk-gate.js`) hard-blocks entries with missing model data,
  invalid odds or stake, non-positive prop edge, missing/stale/future/unverified provider
  time, gross exposure cap or halt, and 20% drawdown halt. Single-bet 3%, same-game 5%,
  league 10%, book 15% and drawdown 5%/10% throttle rules are advisory and require the
  explicit `Allow risk override` checkbox; accepted overrides are marked in the ledger row,
  and the 0.75x CAUTION / 0.5x REDUCE drawdown throttle is applied to the logged stake.
- Backup privacy and integrity (`backup-crypto.js`, `app-ui-backup.js`): plain backups carry a
  canonical SHA-256 integrity block and reject tampering. Encrypted backups use PBKDF2-SHA256
  (210,000 iterations) and AES-GCM-256 with a fresh salt and IV. Backups include the local
  odds archive and restore it. Legacy plain backups still import. The SBR proxy token is
  removed from all backup exports and ignored on import. Data Providers can request
  persistent browser storage and shows whether it was granted.
- The SBR proxy (shared `sportsdata-worker/sbr-proxy.mjs`; the legacy
  `sbr-proxy-worker/index.mjs` entry re-exports it) fails closed unless
  `SBR_PROXY_TOKEN` and `ALLOWED_ORIGINS` (comma-separated origins, no wildcard)
  are set. It requires the `x-proxy-token` header with a constant-time comparison
  and checks Origin on requests and preflight. The combined `sportsdata-worker`
  serves it at `POST /sbr` (and `POST /` or `/sbr-proxy`) beside the MCP endpoint
  at `POST /mcp`. The dashboard sends the token only to the configured SBR
  Worker URL and keeps it out of backup exports.
- CI and tests: `.github/workflows/ci.yml` uses `npm ci` and runs `npm run typecheck`.
  `npm run test:vitest` now runs the Node test suite. Saved offline feed fixtures under
  `tests/fixtures/feeds/` guard ESPN scoreboard, ESPN Core odds, SBR lines and ESPN propBets
  shapes. Playwright covers Simple view, Help, plain status, multi-book fields, encrypted
  backup export/restore and the existing dense Pro workflows.
- Remaining limits: no proven model edge yet, public feeds can be delayed or incomplete,
  ESPN CLV uses closing-price snapshots and sharp CLV depends on the optional Pinnacle Worker
  feed being reachable and fresh, multi-book labels are observed consensus, and the risk gate
  is a paper-trading control rather than financial advice.
