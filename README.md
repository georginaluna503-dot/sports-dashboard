# Sports Analytics

A client-side sports analytics dashboard. It pulls public ESPN scores and odds, plus optional BetBetter, SBR, PrizePicks, Pinnacle sharp feed (`sportsdata-worker/`) and imported feeds. It shows model probabilities, edges, Kelly sizing, a paper-trading ledger, CLV tracking and calibration evidence in one browser app.

## Current Calibration Status

**EVIDENCE: NO PROVEN EDGE**

From `reports/calibration-report.json` (generated `2026-12-16`):

- Paired sample: **167 / 200 games** across 16 leagues. The sample gate needs 33 more paired games.
- Paired Brier improvement: **+0.0013**, 95% CI **-0.0033 to +0.0060**. The interval includes zero.
- Model-only trails the closing line by **-0.0400 Brier** and **-0.1054 log-loss** on 167 paired games.
- Soccer three-way RPS: **0.2452** on 79 scored games.
- No league has passed its own reliability gate yet. Treat every league as **THIN** until it clears out-of-sample log-loss and confidence gates.

The app keeps model weight at 0.25 by default and does not claim a proven edge. Do not treat picks as betting advice.

## 30-Second Quickstart

Requires Node 18 or newer. No build step is needed.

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
npx playwright test
```

## Screenshots

![Market attribution modal](intel-why-attribution.png)

![Copula prop insight](intel-why-copula.png)

![Prop modal copula view](prop-modal-copula.png)

## How It Works

- **Simple view** answers: What can I play now? Is the quote fresh? What is the suggested unit size? It blocks missing or stale quotes and hides dense diagnostics.
- **Pro view** exposes all tabs, model internals, backtests, the Data Retrieval Terminal, the Bet Ledger, archive tools and research panels.
- **Calibration report**: `reports/calibration-report.json` is committed and checked by `npm run report:check`. The checker fails if calibration metrics regress past tolerance.
- **Backups**: plain JSON exports carry a SHA-256 integrity block. Encrypted backups use PBKDF2-SHA256 and AES-GCM-256 in the browser. Passphrases never leave the device.
- **Storage**: cache, snapshots and the ledger live in browser IndexedDB/localStorage. Data settings, including the SBR Worker token, use a dedicated local key so they survive reloads, Clear Cache and Reset Defaults. The token field has Show and Copy controls. Backups strip the SBR token. Export a backup to move other data between browsers.

## Optional Cloudflare Worker

`sportsdata-worker/` combines the hardened SBR GraphQL proxy (`POST /sbr`, also `POST /`), the scheduled collector, the Pinnacle sharp benchmark feed, and a remote MCP endpoint (`POST /mcp`) with sportsdata-mcp tools in one Worker. It ports the Pinnacle Arcadia guest flow and other public provider specs from `sportsdata-mcp` to Workers JavaScript. It runs every minute (`* * * * *`): Pinnacle straight markets refresh every minute and pregame ESPN odds refresh every fifth minute. Each run caps provider fetches to stay inside Workers Free subrequest limits (`MAX_FETCH_REQUESTS=20`; ESPN rotates 3 leagues per run; Pinnacle caps sports and matchups). ESPN HTTP 403 blocks are non-fatal warnings, and partial rows from the other provider are kept. It serves `/v1/sharp-feed` for browser CLV and `POST /mcp` as a remote MCP endpoint with sportsdata-mcp tools (Pinnacle, ESPN, NHL, MLB, NBA CDN, plus Worker feed tools). To enable it, deploy the Worker, apply the D1 migrations, set `COLLECTOR_TOKEN`, `SBR_PROXY_TOKEN`, and `ALLOWED_ORIGINS`, and paste the Worker URL in **Data Providers → Sharp Feed Worker URL**. Enable SBR, paste the same Worker URL (or `<worker-url>/sbr`) in **SBR Worker / Proxy URL**, and paste the same token in **SBR Worker Shared Token**. Leave the URLs empty to keep browser-only mode. Point any MCP client at `<worker-url>/mcp`; see [sportsdata-worker/README.md](sportsdata-worker/README.md).

## Known Limits

- Odds archive collection runs in the browser while a tab is open. An optional Cloudflare Worker (`sportsdata-worker/`) adds a scheduled odds collector and a Pinnacle sharp benchmark feed stored in D1. The browser keeps its polling and IndexedDB CLV archive as the fallback when the Worker URL is empty or the feed fails.
- Without a configured and reachable sharp feed, there is no live Pinnacle or exchange benchmark. Multi-book consensus uses observed public quotes and a synthetic sharp-weighted estimate, and single-book or stale quotes are marked weak. A Pinnacle quote becomes an executable book row only when it is fresh, pregame and not live.
- Pinnacle can block automated requests with a Cloudflare challenge. The Worker detects non-JSON challenge pages, reports the provider error, and keeps ESPN collection and older snapshots. ESPN 403 blocks are recorded as non-fatal warnings. See [sportsdata-worker/README.md](sportsdata-worker/README.md) for deployment limits.
- `app-ui-research.js` keeps the committed calibration report in memory. The report covers 16 leagues, mostly with small samples. League-specific tuning, lineup/starter features and a server ledger are later work.
- Input feeds are public and can change shape or rate-limit requests. Use the Data Providers tab to configure optional proxies and SBR Worker settings.

See [MODEL_CARD.md](MODEL_CARD.md) for model assumptions, evidence gates and limitations.
