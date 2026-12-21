# Sports Analytics

A client-side sports analytics dashboard. It pulls public ESPN scores and odds, plus optional BetBetter, SBR, PrizePicks, Pinnacle sharp feed (`sportsdata-worker/`) and imported feeds. It shows model probabilities, edges, Kelly sizing, a paper-trading ledger, CLV tracking and calibration evidence in one browser app.

## Current Calibration Status

**EVIDENCE: NO PROVEN EDGE**

From `reports/calibration-report.json` (generated `2026-12-21`):

- Paired sample: **500 / 500 games** across 17 leagues. The sample floor is met.
- Paired Brier improvement: **-0.0012**, 95% CI **-0.0040 to +0.0016**. The interval includes zero.
- CLV: 236 bets on the market-informed 25% model blend, 95% CI **-0.0052 to +0.0130**. The interval includes zero.
- Model-only is worse than the closing line by **0.0424 Brier** and **0.1076 log-loss** on 500 paired games.
- Soccer three-way RPS: **0.2274** on 224 scored games.
- No league has passed its own reliability gate yet. Treat every league as **THIN** until it clears out-of-sample log-loss and confidence gates.

The app keeps model weight at 0.25 by default and does not claim a proven edge. The evaluation protocol is frozen in `reports/evidence-preregistration.json`. Do not treat picks as betting advice.

## 30-Second Quickstart

Requires Node 22.5 or newer. No build step is needed.

```bash
python3 -m http.server 8787
```

Open <http://127.0.0.1:8787/>. The default **Simple** view shows playable picks, quote freshness, suggested unit size and sample-gate progress. Open the header **Menu** to switch to **Pro**, change theme, open Help or manage data settings.

Run the checks:

```bash
npm install
npm test
npm run typecheck
npm run report:check
npm run test:e2e
```

## Screenshots

![Market attribution modal](intel-why-attribution.png)

![Copula prop insight](intel-why-copula.png)

![Prop modal copula view](prop-modal-copula.png)

## How It Works

- **Simple view** answers: What can I play now? Is the quote fresh? What is the suggested unit size? It blocks missing or stale quotes and hides dense diagnostics.
- **Pro view** exposes all tabs, model internals, backtests, the Data Retrieval Terminal, the Bet Ledger, archive tools and research panels.
- **Calibration report**: `reports/calibration-report.json` is committed and checked by `npm run report:check`. The sharp-feed CLV worker task (`sharp-clv` in `quant-worker.js`) scores up to 7,500 games from `sportsdata-sharp-feed` opening/closing lines. A sharp-feed sync builds one row per event plus the chosen side from the evaluated matchups, calls `QuantWorker.sharpClv`, and shows the sample progress in the calibration report box. The committed report still uses the ESPN closing price proxy. The checker fails on calibration regression, evidence drift, a false `PROVEN EDGE` claim, or a missing preregistration.
- **Backups**: plain JSON exports carry a SHA-256 integrity block. Encrypted backups use PBKDF2-SHA256 and AES-GCM-256 in the browser. Passphrases never leave the device.
- **Storage**: cache, snapshots and the ledger live in browser IndexedDB/localStorage. Data settings use a dedicated local key so they survive reloads, Clear Cache and Reset Defaults. Worker tokens (SBR and Sportsdataverse) are stored only as separate AES-GCM-256 PBKDF2-SHA256 envelopes under a local app passphrase (`Sportsbook_Review`), never as plaintext in settings or cache payloads. Legacy plaintext tokens are migrated and scrubbed on load. The token field has Show and Copy controls. Backups strip the tokens. Export a backup to move other data between browsers.

## Optional Cloudflare Worker

`sportsdata-worker/` combines the SBR GraphQL proxy, a minute-by-minute Pinnacle sharp feed, optional scheduled ESPN collection, player props evaluation and a remote MCP endpoint. Leave the Worker URL fields empty for browser-only mode. To deploy it, set `COLLECTOR_TOKEN`, `SBR_PROXY_TOKEN` and `ALLOWED_ORIGINS`, apply the D1 migrations, then paste the Worker URL in **Data Providers**. Full setup, limits and endpoints are in [sportsdata-worker/README.md](sportsdata-worker/README.md).

`sportsdataverse-py/` is a separate Cloudflare Python Worker named `sportsdataverse-py`. Its cron gathers public ESPN scoreboard and odds snapshots into its own D1 database, `sportsdataverse_py`, and its `/v1/modeling-data`, `/v1/edge`, and `/v1/clear` endpoints serve those rows, calculate edge, and clear the tables. In **Data Providers**, paste the Worker URL and, for clearing, the `COLLECTOR_TOKEN` value. When a stored game moves from pregame to live or final, the Worker freezes its last pregame market as the closing line. The dashboard uses these frozen closes for retail CLV and fills missing dashboard odds from the stored retail line so the engine can calculate edge. The evidence gate stays `NO PROVEN EDGE`. The collector token and Worker URLs are left out of backup imports, and the collector token is left out of backups. Run its tests with `npm run test:python`. Setup is in [sportsdataverse-py/README.md](sportsdataverse-py/README.md).

## License

MIT. See [LICENSE](LICENSE). The MIT license covers the repository code. Bundled font files in `fonts/` are third-party assets and are not covered by this license.

## Known Limits

- Odds archive collection runs in the browser while a tab is open. The optional Worker adds scheduled snapshots stored in D1. Browser polling and the local IndexedDB CLV archive stay active when the Worker URL is empty or the feed fails.
- Without a configured and reachable sharp feed, there is no live Pinnacle or exchange benchmark. Multi-book consensus uses observed public quotes and a synthetic sharp-weighted estimate. Single-book or stale quotes are marked weak.
- Pinnacle can block automated requests with a Cloudflare challenge. The Worker detects non-JSON challenge pages, reports the provider error, and keeps older snapshots. ESPN 403 blocks are non-fatal warnings.
- `app-ui-research.js` keeps the committed calibration report in memory. The report covers 17 leagues, mostly with small samples. League-specific tuning, lineup/starter features and a server ledger are later work.
- Input feeds are public and can change shape or rate-limit requests. Use the Data Providers tab to configure optional proxies and Worker settings.

See [MODEL_CARD.md](MODEL_CARD.md) for model assumptions, evidence gates and limitations. Detailed v1.25 upgrade notes are in [docs/model-history-v1.25.md](docs/model-history-v1.25.md).
