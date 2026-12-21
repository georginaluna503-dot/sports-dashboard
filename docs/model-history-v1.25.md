## Model blend and sharp-feed CLV (2026-12-21)

- One market blend everywhere: the moneyline model probability now blends the
  no-vig market price with the pure model at the configured model weight
  (`bbWeight`, default 0.25) in the engine evaluation and the matchup backtest.
  The engine previously blended market into `sim.probHome` at 0.34 and then
  blended market again, while the harness used `sim.probHome` (about 66% model).
  The report's Brier numbers did not change; the CLV sample now covers the 236
  bets the 25% model blend selects (95% CI -0.0052 to +0.0130).
- Sharp-feed CLV sample worker: `sharp-clv-evaluator.js` runs in `quant-worker.js`
  (task `sharp-clv`) and scores up to 7,500 games from `sportsdata-sharp-feed`
  opening and closing lines. It takes one row shape: event key, chosen side,
  opening line and closing line. A sharp-feed sync builds rows from
  `/v1/sharp-feed` events plus each matched game's chosen side from the live
  evaluated matchups, calls `QuantWorker.sharpClv`, and shows the sample
  progress in the calibration report box and Data Providers card. No real 7,500-game sharp-feed sample
  exists yet, so the committed report keeps the ESPN closing price proxy.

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
  Brier improvement with a 95% confidence interval, CLV with a 95% confidence interval, and
  sample progress toward 500 paired games. `PROVEN EDGE` is shown only when the 500-game
  floor, a positive Brier confidence interval, and a positive CLV confidence interval all
  pass. The committed report currently says `NO PROVEN EDGE` (500/500 paired games, Brier CI
  -0.0040 to 0.0016, CLV CI -0.0052 to 0.0130 on 236 bets), and the report check rejects a false or stale status. The
  protocol is frozen in `reports/evidence-preregistration.json`: do not tune a model on the
  evaluation games; fit on the chronological training split and score once on a later holdout.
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
