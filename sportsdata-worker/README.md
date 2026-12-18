# sportsdata-worker

Cloudflare Worker scheduled odds collector and Pinnacle sharp benchmark feed for CLV. It ports the Pinnacle Arcadia guest API flow from `sportsdata-mcp` to Workers JavaScript.

The browser dashboard keeps its own polling and local IndexedDB CLV archive. Set a Worker URL in **Data Providers → Sharp Feed Worker URL** to add the scheduled feed. Leave it empty to use browser fallback only.

## What it does

- Cron `* * * * *` collects Pinnacle straight markets (moneyline, spread, total; period 0 only) every minute and pregame ESPN scoreboard odds every fifth minute. The minute cadence keeps sharp quotes inside the browser's 2-minute freshness window.
- Each run caps provider fetches so it stays inside Workers Free subrequest limits. `MAX_FETCH_REQUESTS` defaults to 20 external fetches per run. ESPN fetches up to `ESPN_MAX_LEAGUES_PER_RUN` (default 3) leagues per run and rotates the window so all configured leagues are covered over consecutive fifth-minute runs. Pinnacle uses the rest of the budget (default caps: 5 sports, 14 matchups).
- Stores snapshots in D1 with 14-day retention by default (`RETENTION_DAYS`).
- Serves read-only feeds plus a token-protected manual collect endpoint. Feeds return compact per-event rows (first, last and last pre-start snapshot) so older events stay visible across the full retention window instead of a global raw-row cap.
- Partial results are kept when a provider fails. ESPN HTTP 403 blocks and HTML challenge pages are recorded as non-fatal `warnings`; the run can still be `ok` when Pinnacle rows are saved. Pinnacle errors and other failures are recorded in `errors`, and rows from the other provider are still saved. The feed does not claim failed data is current.

## Endpoints

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/health` | Service status, storage kind, last run (errors and non-fatal warnings), provider config. |
| GET | `/v1/sharp-feed?since=&sport=&provider=&limit=` | Latest Pinnacle sharp snapshot per event, with opening/closing lines and CLV. Opening and closing are the first and last pregame snapshots captured by this Worker; closing is set only after kickoff and uses the last snapshot captured at or before kickoff. |
| GET | `/v1/sharp-history?eventKey=&provider=&since=&limit=` | Raw sharp snapshots for one event. |
| GET | `/v1/odds-snapshots?since=&eventKey=&sport=&limit=` | Latest ESPN odds snapshot per event plus first and last pre-start lines. |
| POST | `/v1/collect` | Runs a collection now. Requires header `x-collector-token: <COLLECTOR_TOKEN>`. Returns 503 when the token is not configured, 401 when wrong. The response includes `errors` and non-fatal `warnings` arrays. |

All reads are public with `access-control-allow-origin: *`. `POST /v1/collect` uses the same CORS policy but requires the secret header.

## Deploy

Requires a Cloudflare account and Wrangler.

```bash
cd sportsdata-worker
npx wrangler d1 create sportsdata_collector
```

Paste the returned `database_id` into `wrangler.jsonc` (replace `REPLACE_WITH_D1_DATABASE_ID`).

```bash
npx wrangler d1 migrations apply sportsdata_collector --remote
npx wrangler secret put COLLECTOR_TOKEN
npx wrangler deploy
```

Then open the dashboard, go to **Data Providers**, enable **Cloudflare Sharp Feed (Pinnacle)**, paste the `https://sportsdata-sharp-feed.<subdomain>.workers.dev` URL into **Sharp Feed Worker URL**, and save. The dashboard calls `<worker-url>/v1/sharp-feed`.

To test locally with Wrangler:

```bash
npx wrangler dev
curl http://127.0.0.1:8787/v1/health
```

## Configuration

`wrangler.jsonc` sets non-secret vars:

- `MAX_FETCH_REQUESTS` (default 20, range 4-200): planned external provider fetch calls per run across ESPN and Pinnacle.
- `ESPN_MAX_LEAGUES_PER_RUN` (default 3): ESPN leagues fetched per run. Leagues rotate across fifth-minute runs.
- `ESPN_LEAGUES`: comma list of `sport/league` or `sport/league:LABEL`.
- `PINNACLE_SPORTS`: comma names to include (default: Basketball, Baseball, Soccer, Football, Hockey, Tennis, MMA, Boxing).
- `PINNACLE_MAX_SPORTS` (default 5), `PINNACLE_MAX_MATCHUPS` (default 14), `SHARP_LOOKAHEAD_HOURS` (default 168).
- `RETENTION_DAYS` (default 14), `PROVIDER_TIMEOUT_MS` (default 8000).

Optional overrides: `PINNACLE_BASE_URL`, `PINNACLE_SPORT_IDS`, `PINNACLE_SPORTS`, `ESPN_SITE_BASE_URL`. Secret: `COLLECTOR_TOKEN` (set with `wrangler secret put`, never commit it).

The Worker uses the public Pinnacle web guest key from `sportsdata-mcp` and browser-like `Origin`/`Referer` headers. You can override the key with `PINNACLE_API_KEY` if Pinnacle rotates it.

## Schema

Migration `migrations/0001_init.sql` creates:

- `odds_snapshots`: ESPN pregame odds snapshots, unique by event/provider/time.
- `sharp_snapshots`: Pinnacle straight-market snapshots with American odds, spread, total and source.
- `collector_runs`: run status, counts, errors and non-fatal warnings. Migration `0002_collector_run_warnings.sql` adds the `warnings` column. Run `npx wrangler d1 migrations apply sportsdata_collector --remote` after updating to apply it.

## Limits

- `sportsdata-mcp` is a Python MCP server and cannot run directly in Workers. This Worker ports its Pinnacle Arcadia flow; it does not run the MCP server itself.
- Workers Free allows 50 external subrequests per invocation, and each redirect in a chain also counts. It also limits D1 to 50 queries per invocation (a `db.batch()` counts as one query). The default `MAX_FETCH_REQUESTS=20` cap and batched snapshot writes keep one run inside those limits. Do not raise `MAX_FETCH_REQUESTS` above 20 on the Workers Free plan.
- Pinnacle can return a Cloudflare challenge page to Worker egress. The Worker detects non-JSON/HTML responses and records the error, while keeping rows from other providers and older snapshots. Real deployment and live Pinnacle access are not verified here.
- ESPN can return HTTP 403 block pages to Worker egress. The Worker records these as non-fatal `warnings` and keeps Pinnacle rows; it does not treat the block as a failed run.
- Sharp quotes become executable Pinnacle book rows in the browser only when pregame, not live, and at most 2 minutes old. Older quotes stay as `game.sharpBenchmark` metadata, and a matched stale event removes the older Worker Pinnacle book row.
- Opening and closing lines in feeds are snapshots captured by this Worker, not official sportsbook opening or closing lines. Closing is absent until after kickoff and requires a pre-start captured snapshot.
- Workers Free allows 5 cron triggers per account. A temporary preview account can fail to attach cron triggers with a limit of 0 cron triggers; claim the account or use a normal account for scheduled runs. Use `POST /v1/collect` to test collection when cron is not active.
- Every-minute collection writes more D1 rows than a five-minute cron. Free-tier daily write limits can be reached; lower `PINNACLE_MAX_MATCHUPS`, trim `ESPN_LEAGUES`, or slow the cron if needed.
- Scheduled collection depends on the deployment's Cloudflare plan and limits. Check `/v1/health` `lastRun.errors` and `lastRun.warnings` after deploy.
