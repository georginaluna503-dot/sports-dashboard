# Sports Analytics — QuantEngine Dashboard

Client-side sports analytics, walk-forward backtesting, and paper-trading dashboard.

Current backtest status: **NO PROVEN EDGE**. See the [one-page performance summary](performance.html) and the committed [calibration report](reports/calibration-report.json).

## Scope

- This is a research and paper-trading tool. It does not place bets and does not give betting advice.
- Core reports run in the browser. No backend is required for scores, odds, props, models, or the local ledger.
- The dashboard shows model probabilities, edges, Kelly stakes, risk flags, and CLV for review. Positive edge is not a guarantee.
- The committed backtest uses real completed ESPN games. It claims a proven edge only when the frozen evidence gate passes. The current report does not pass that gate.

## Data sources

- **ESPN public feeds:** Site v2 and Core v2 scoreboards, odds, and props; Common v3 player stats, standings, injuries, and lineups.
- **Backtest seed:** `espn-archive-seed.js` contains real completed ESPN games with open and close Core v2 odds. `reports/calibration-report.json` is reproducible from that seed. No synthetic odds are used.
- **Pinnacle sharp feed on Neon:** the Neon Function `sharpfeed` stores the Pinnacle sharp feed, boot snapshot, CLV and player baselines in Neon Postgres and serves `/v1/sharp-feed`, `/v1/snapshot/boot`, `/v1/clv/summary`, `/v1/prop-clv/positions`, `/v1/player-baselines` and `POST /v1/props/evaluate`. A one-minute Neon cron mirrors payloads from the Render sharp collector (`sportsdata-sharp-render-worker`). Cloudflare D1 is no longer used for sharp data; the Cloudflare Worker only proxies SBR odds and `/mcp`.
- **Optional SBR odds:** off by default. When enabled with a stored passphrase, it reads multi-book prices through the SBR Worker proxy. SBR is an undocumented source with no service guarantee.
- **Sportsdataverse on Neon:** the Neon Function `sportsdataverse` collects ESPN retail open/close snapshots and changed-line ticks into Neon Postgres and Object Storage on a 5-minute trigger. It also returns model enrichment at `/v1/enrichment` (implied/no-vig probabilities, hold, line movement, team ratings/form, model home/away probabilities, model edge) and stores it in `sportsdataverse.model_enrichments`; the compact snapshot includes the enrichment summary and per-game model fields. Neon Functions run TypeScript, not Python. The Cloudflare Python Worker (`sportsdataverse-py`) is the fallback, keeps its D1 store, and offers the same `/v1/enrichment` contract with Python enrichment; both sides use an `x-sdv-fallback-hop` guard to prevent fallback loops.
- **Client data sync on Neon:** the Neon Function `clientsync` stores client dashboard snapshots (sanitized state, all non-secret IndexedDB databases and stores, safe localStorage and sessionStorage) as private Object Storage JSON blobs plus query metadata in Neon Postgres. Browser sync is debounced, runs on idle time after refreshes, every 5 minutes while visible, and when the page hides or returns online. Repeated identical payloads refresh metadata and skip a new blob write.
- **Architecture and worker audit:** see [docs/neon-architecture.md](docs/neon-architecture.md).
- **BetBetter and PrizePicks:** BetBetter public data or imported JSON; PrizePicks projections imported by the user.
- **Local browser data:** IndexedDB and localStorage hold the ledger, odds archive, CLV archive, snapshots, and settings. Backups can be exported with a passphrase.

## Setup

Requirements: Node.js 22.5 or newer for scripts and tests. Python 3 is optional for a local static server.

```bash
npm ci
npm run build
python3 -m http.server 8000
```

Open `http://localhost:8000/` for the dashboard and `http://localhost:8000/performance.html` for the summary. Opening `index.html` from `file://` blocks report and feed fetches.

Useful commands:

```bash
npm test                  # full Node test suite
npm run typecheck         # TypeScript check on JSDoc modules
npm run build             # generate Neon config and build bundle
npm run bundle:check      # verify app and worker bundles are current
npm run report:generate   # rebuild reports/calibration-report.json from the seed
npm run report:check      # calibration regression and evidence gate check
npm run performance:build # rebuild performance.html from the report
npm run performance:check # verify performance.html matches the report
```

Optional feeds are configured in **Data Providers**. Do not commit tokens or secrets. Worker deployments use deployment secrets such as `DASHBOARD_CLOUDFLARE` (Cloudflare). Apply SQL migrations in `sportsdata-worker/migrations/` before deploying schema changes.

GitHub Pages deploys the staged site through `.github/workflows/pages.yml`. `scripts/stage-pages-site.js` stages `index.html`, `performance.html`, the service worker, runtime scripts, and the calibration report.

## Backtest and performance summary

The summary page shows sample size, a calibration plot, Brier score against the closing line, and realized CLV:

- Paired sample: 500 games against the 500-game evidence floor.
- Brier score: market-informed 0.1885 vs closing line 0.1873. Paired Brier improvement 95% CI is -0.0040 to +0.0016. The interval includes zero.
- Realized CLV: +0.39% mean over 236 bets, 95% CI -0.52% to +1.30%. The source is the ESPN closing odds proxy, not sharp-book CLV.
- Evidence status: **NO PROVEN EDGE**.

The evaluation protocol is frozen in `reports/evidence-preregistration.json`. Do not tune a model on the evaluation games. Brier and CLV are the headline evidence; ROI is noisier and needs more bets.

## Fallback when SBR or Pinnacle feeds fail

- **SBR fails or is unavailable:** the dashboard skips the SBR merge, logs a warning, keeps existing ESPN odds and rows, and marks the source as needing attention. A missing token, locked token, CORS block, proxy error, daily quota limit, or upstream error does not delete ESPN data and does not create book quotes. The sync prompt can be skipped.
- **Pinnacle sharp feed fails:** the sync is a no-op for game odds. There is no separate Cloudflare Worker fallback because the Worker is the only sharp source. The dashboard keeps ESPN polling, the local IndexedDB CLV archive, and any stored props. Labels stay synthetic consensus or single book. Stale Pinnacle quotes stay metadata only and never invent a source timestamp.
- **Props:** failed, empty, or unparsed prop fetches never delete stored props. Only a non-empty valid prop list replaces stored rows.
- **No fabricated data:** no fallback invents odds, pairs, signals, or edge. A feed failure lowers coverage and is shown in Data Providers and Sync Health.

## Known limitations

- The backtest sample is not large enough to claim an edge. The paired Brier power gate needs about 7,437 games for a 0.50 percentage point effect at 80% power.
- Realized CLV in the committed report uses ESPN closing odds as a proxy. It is not sharp-book CLV. Sharp-book CLV depends on the Neon `sharpfeed` Function, the Render sharp collector, and Pinnacle staying reachable.
- Opening and closing prices come from the first and last pregame snapshots captured by this app or Worker. They are not official book opening or closing lines.
- Public ESPN data can be late, stale, incomplete, or blocked. SBR is undocumented and can block CORS or change without notice. Pinnacle can return challenge pages or rate limits.
- Thin leagues and small prop samples stay visible but are labelled THIN or underpowered. They can have wide confidence intervals.
- Browser storage is local to the device. Clearing site data removes the ledger, archives, and snapshots unless a backup was exported.
- The dashboard is not a production betting signal service, sportsbook, or investment adviser.

## View modes and shortcuts

- Three view modes: Simple, Analyst, Quant. Switch with the segmented control or `m`. Default is Analyst for new users; first-time users see an onboarding tour with a one-click switch to Simple.
- URL params: `?mode=simple|analyst|quant`, `?tab=`, `?sport=`, `?league=`, `?q=`, and Player Props params `?propEvent=`, `?propTeam=`, `?propOdds=`, `?propGroup=match`.
- Keyboard: `/` focuses global search, `g` opens the glossary, `m` toggles Simple/Quant, Esc closes dialogs.
- Glossary panel defines core terms (edge, EV, CLV, Kelly, fair odds, etc.).
- Source health and Start-here panels are shown in Simple view.

## More detail

- [MODEL_CARD.md](MODEL_CARD.md): model methods, evaluation gates, data quality labels, and hard limits.
- [sportsdata-worker/README.md](sportsdata-worker/README.md): Worker routes, SBR proxy and Neon sharpfeed proxy notes.
- [docs/model-history-v1.25.md](docs/model-history-v1.25.md): earlier research and security changes.
