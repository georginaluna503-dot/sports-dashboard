# sportsdata-worker

Cloudflare Worker that combines the SBR GraphQL proxy (`POST /sbr` and `POST /`), a Pinnacle sharp benchmark feed for CLV, a player props evaluation endpoint (`POST /v1/props/evaluate`), and a remote MCP endpoint (`/mcp`) that ports `sportsdata-mcp` tools to Workers JavaScript. It ports the Pinnacle Arcadia guest API flow and other public provider specs from `sportsdata-mcp`.

All ESPN data is fetched directly by the browser and stored in IndexedDB. The Worker does not need to collect ESPN data: scheduled ESPN collection is off by default (`ESPN_COLLECTION_ENABLED=false`). Paste the Worker base URL in **Data Providers → Sharp Feed Worker URL** to use the Pinnacle sharp feed, optional player props evaluation, and the SBR proxy. To enable SBR, paste the same Worker base URL (or `<worker-url>/sbr`) in **SBR Worker / Proxy URL**, enable **Sportsbook Review (SBR) Odds**, and paste the `SBR_PROXY_TOKEN` value in **SBR Worker Shared Token**. The SBR token is sent only to the configured SBR Worker URL. Leave the URLs empty to use browser-only ESPN, IndexedDB, and local prop math.

## What it does

- Hosts the hardened SBR GraphQL proxy (`POST /sbr`, plus `POST /` and `/sbr-proxy` aliases) in the same Worker. The existing `sbr-proxy-worker/` entry re-exports the shared handler from `sportsdata-worker/sbr-proxy.mjs` for old standalone deploys.
- Cron `* * * * *` collects Pinnacle straight markets (moneyline, spread, total; period 0 only) every minute. The minute cadence keeps sharp quotes inside the browser's 2-minute freshness window. ESPN scoreboard collection is opt-in with `ESPN_COLLECTION_ENABLED=true`; when enabled it runs every fifth minute.
- Each run caps provider fetches so it stays inside Workers Free subrequest limits. `MAX_FETCH_REQUESTS` defaults to 20 external fetches per run. When opt-in ESPN collection is on, it fetches up to `ESPN_MAX_LEAGUES_PER_RUN` (default 3) leagues per run and rotates the window so all configured leagues are covered over consecutive fifth-minute runs. Pinnacle uses the rest of the budget (default caps: 5 sports, 14 matchups), fetches each sport's highlighted matchups, and prioritizes major leagues (NBA, NFL, NHL, MLB, NCAA, Premier League, Champions League, and top European soccer) so snapshots match the dashboard games.
- Evaluates player props in `POST /v1/props/evaluate` with the same `quant-engine.js` used by the dashboard. The browser sends a sanitized state snapshot (no secrets) and falls back to local evaluation when this endpoint fails or is not configured.
- Stores snapshots in D1 with 14-day retention by default (`RETENTION_DAYS`).
- Serves read-only feeds plus a token-protected manual collect endpoint. Feeds return compact per-event rows (first, last and last pre-start snapshot) so older events stay visible across the full retention window instead of a global raw-row cap. Feeds order upcoming events first (soonest start), then recent past events, so a small `limit` does not drop upcoming games or recent closing lines.
- Partial results are kept when a provider fails. ESPN HTTP 403 blocks and HTML challenge pages are recorded as non-fatal `warnings`; the run can still be `ok` when Pinnacle rows are saved. Pinnacle errors and other failures are recorded in `errors`, and rows from the other provider are still saved. The feed does not claim failed data is current.

## Endpoints

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/v1/health` | Service status, storage kind, last run (errors and non-fatal warnings), provider config. |
| GET | `/v1/forward/picks?limit=&since=&eventKey=` | Pregame forward-test picks stored before kickoff, with frozen quote, model probability and Pinnacle snapshot. |
| POST | `/v1/forward/picks` | Append-only pregame forward picks. The server rejects picks at or after kickoff and never overwrites a first write. |
| GET | `/v1/sharp-feed?since=&sport=&provider=&limit=` | Latest Pinnacle sharp snapshot per event, with opening/closing lines and CLV. Opening and closing are the first and last pregame snapshots captured by this Worker; closing is set only after kickoff and uses the last snapshot captured at or before kickoff. |
| GET | `/v1/sharp-history?eventKey=&provider=&since=&limit=` | Raw sharp snapshots for one event. |
| GET | `/v1/odds-snapshots?since=&eventKey=&sport=&limit=` | Latest ESPN odds snapshot per event plus first and last pre-start lines. The self-hosted Render mirror serves its Pinnacle sharp snapshots in this shape because ESPN collection is off there. |
| POST | `/v1/collect` | Runs a collection now. Requires header `x-collector-token: <COLLECTOR_TOKEN>`. Returns 503 when the token is not configured, 401 when wrong. The response includes `errors` and non-fatal `warnings` arrays. |
| POST | `/v1/props/evaluate` | Evaluates player props with the shared `quant-engine.js`. The Render server also serves this endpoint; its Docker build copies the root engine modules and `props.mjs` returns `source: "sportsdata-render-worker"`. Body: JSON `{ props, betBetterProps, engineState, state, options }`. Returns `{ schema: "sports-props-eval-v2", props, betBetterProps, sgpCopulaByGame, counts }`. Requests are capped at 5000 props and 4 MiB. Requires `content-type: application/json`. Basic abuse protection limits each client IP to 400 requests per minute and 2 concurrent evaluations. The dashboard splits large slates into CPU-safe chunks of at most 130 props in game order, sends full-slate line context, and runs the global same-game copula and portfolio once on the client. Measured live on 2026-12-20 with the Free plan (10 ms CPU per invocation), a cold-cache refresh of 16,435 props sent 169 requests and all returned HTTP 200 (props stage 5.4 s, refresh 14.1 s) on the Worker path with no local fallback; a second refresh after 60 s also sent 169 requests with all HTTP 200 and no local fallback. The posterior grid now finds the mode from candidate seeds over the full range, the prior mean, and the observed mean, refines it with golden-section search, then integrates with adaptive Simpson panels that start at the mode at its own width and grow outward; the panel that holds a quantile is refined with eight sub-panels. With adaptive Simpson tolerance 3e-5, narrow LOGNORMAL posteriors (observed relative sd 4.8%, 2.4%, and 0.56%), a one-observation wide LOGNORMAL posterior, and a sparse whole-line POISSON posterior match dense quadrature within 0.03% mean, 0.06% CI, and 0.001 over probability. The latest cold-cache refresh after deploying commit 5aba7b5 sent 203 Worker requests for 19,694 props (props stage 8.4 s, refresh 23.85 s) on the Worker path with no local fallback; all 19,694 props carried posteriorOverProb and none carried the old mcmcOverProb. The earlier refresh after commit 298f7e1 sent 193 requests, all HTTP 200 (18,855 props, props stage 7.1 s, refresh 24.5 s, avg request 20 ms, max 76 ms). Measured locally through the Worker payload path with cold caches at tolerance 3e-5, the heaviest planned profile chunk (17 NEGBIN props plus 7 light props, cost 160) used 2.8 ms median CPU (5.6 ms mean, 7.8 ms p90), below a 130-prop light chunk (4.9 ms median, 5.1 ms mean, 7.0 ms p90), so the chunk cost weights stayed at 8 and 160. Earlier that day a refresh sent 126 requests but spent 51 s in the props stage because 130-prop chunks with player profiles exceeded the CPU limit (40 CPU kills and 40 busy retries). The dashboard now omits client-only game-keyed residuals from the Worker snapshot, weights profile-bearing posterior props in the chunk plan, and the engine integrates the 1-D posterior on a deterministic grid instead of 640-step random-walk chains so heavy chunks stay inside the CPU budget. In a forced-failure test that made 6 and then 8 of the 130-prop chunks fail like CPU kills, two refreshes sent 269 requests in total (255 HTTP 200 replies plus 14 forced failures), every chunk was priced through the Worker, and no local fallback ran. A CPU-killed invocation frees its in-flight slot after 0.8 s, a busy response returns 429 with `retry-after: 1` and does not spend rate budget, and the client splits failed chunks, retries brief busy responses, falls back to local math at once on a rate-limit 429, and stops at a 396-request/60 s guard so retries cannot stall on the rate limit. Returns 413, 415, or 429 with `retry-after` when a guard triggers. No token is required; the client sends no secrets and falls back to local math on any failure. Leave **Sharp Feed Worker URL** empty to run props locally on purpose; local math is always the fallback. |
| POST | `/mcp` (or `/v1/mcp`) | Streamable HTTP MCP endpoint with sportsdata-mcp tools. JSON-RPC 2.0, JSON responses. |
| POST | `/sbr` (also `/` and `/sbr-proxy`) | SBR GraphQL proxy for the dashboard. Body: JSON `{ query, endpoint, fallbacks, timeoutMs }`. Requires an allowed `Origin` header and `x-proxy-token: <SBR_PROXY_TOKEN>`. Accepts only https BookmakersReview and OddsTrader endpoints, forwards `{ query }` with browser-like headers, and fails over to allowed fallbacks. `OPTIONS` returns strict origin-echo CORS. Fails closed with 503 when `SBR_PROXY_TOKEN` or `ALLOWED_ORIGINS` is missing, 403 for a missing or disallowed origin, and 401 for a bad token. |

All reads are public with `access-control-allow-origin: *`. `POST /v1/collect` uses the same CORS policy but requires the secret header. The SBR proxy path uses its own strict origin allowlist CORS and never uses a wildcard. `GET /` stays the health endpoint; `POST /` is the SBR proxy alias.

## Remote MCP endpoint (`sportsdata-mcp` port)

`POST /mcp` (also `/v1/mcp`) speaks the MCP Streamable HTTP transport with JSON responses. It exposes 110 read-only tools:

- **Provider tools derived from the `sportsdata-mcp` v0.33.0 specs:** Pinnacle (17), ESPN site/core/web/CDN (9), NHL (11), MLB (62), and NBA CDN (5). Tool names and arguments match `sportsdata-mcp`, for example `pinnacle_matchup_markets`, `espn_site_call`, `nhl_boxscore`, `mlb_schedule`, and `nba_scoreboard_today`.
- **Worker data tools:** `sharp_feed`, `sharp_history`, `odds_snapshots`, and `collector_health`.
- **Discovery tools:** `list_available_groups` and `list_tools_by_capability`.

No API key is needed because every ported upstream endpoint is public. The MCP endpoint is read-only; `POST /v1/collect` keeps its own token. The Python `sportsdata-mcp` server itself cannot run inside Workers, so this is a JavaScript port of its provider specs and HTTP flow. The NBA `/stats/` dispatcher is not ported.

Connect an MCP client to the Worker URL plus `/mcp`:

```json
{
  "mcpServers": {
    "sportsdata": { "url": "https://sportsdata-sharp-feed.<subdomain>.workers.dev/mcp" }
  }
}
```

Test with curl:

```bash
curl -s -X POST https://sportsdata-sharp-feed.<subdomain>.workers.dev/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'

curl -s -X POST https://sportsdata-sharp-feed.<subdomain>.workers.dev/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"nhl_scores","arguments":{}}}'
```

Supported protocol versions: `2025-11-25`, `2025-06-18`, `2025-03-26`, and `2024-11-05`. `GET /mcp` returns 405 because the Worker does not open a server-initiated SSE stream. `DELETE /mcp` returns 204 (stateless, no session id). Request bodies are capped at 256 KiB.

Provider base URLs can be overridden for tests: `PINNACLE_BASE_URL`, `MCP_ESPN_SITE_BASE_URL`, `MCP_ESPN_CORE_BASE_URL`, `MCP_ESPN_WEB_BASE_URL`, `MCP_ESPN_CDN_BASE_URL`, `MCP_NHL_BASE_URL`, `MCP_MLB_BASE_URL`, `MCP_MLB_LIVE_BASE_URL`, `MCP_NBA_STATS_BASE_URL`, and `MCP_NBA_CDN_BASE_URL`.

## Failover and row-usage reductions

- **Snapshot dedupe:** the collector stores a quote signature per provider/event in `quote_state`. It writes a snapshot row only when the price, line, start time or closing flag changes. Unchanged quotes no longer write a row every minute. Apply migration `0004_quote_state.sql` to enable this; before the migration, the store falls back to writing every snapshot as before.
- **Feed response cache:** `/v1/sharp-feed` and `/v1/odds-snapshots` use the Workers Cache API with `FEED_CACHE_TTL_SECONDS` (default 30, set 0 to turn it off). Repeat polls inside the TTL do not read D1.
- **Hourly prune:** retention deletes run once per `PRUNE_INTERVAL_MINUTES` (default 60) instead of every minute. Set it to 1 to prune every run.
- **Neon sharp backend:** Cloudflare D1 is retired. `NEON_SHARP_URL` points at the Neon `sharpfeed` Function (`https://br-damp-sun-bngcps21-sharpfeed.compute.c-10.us-east-2.aws.neon.tech`). Every `/v1/*` route except `/mcp` and `POST /v1/props/evaluate` proxies to Neon and gets the `x-sharp-proxy: cloudflare-to-neon` header. The props evaluation route runs in this Worker with the shared `quant-engine.js` and returns `schema: "sports-props-eval-v2"`. The Worker keeps no D1 binding and no cron. The Worker has no local sharp store anymore; its old Render fallback notes below are historical:
- **Render sharp mirror fallback (historical):** `SHARP_FALLBACK_URL` pointed at `https://sportsdata-sharp-render-worker.onrender.com`. D1 was primary. When a D1 read fails or returns no rows, the feed, history, odds, boot and prop-CLV paths proxy to the Render mirror and return `fallback: true` with `fallbackSource`. Cached sharp rows from the last-good D1 state keep serving with `stale: true`, `ageMs` and the `x-feed-stale` / `x-feed-age-ms` headers when the newest quote is older than 5 minutes (for example during a Pinnacle 503). Without `SHARP_FALLBACK_URL`, D1 errors return HTTP 503 JSON with `retryAt` and `retry-after`. The Render server can also fall back to the Cloudflare sharp Worker through `SHARP_WORKER_FALLBACK_URL` (default `https://sportsdata-sharp-feed.georginaluna503.workers.dev`).
- **Failover database:** create a second D1 database (`sportsdata_collector_fallback`), apply the migrations, then uncomment the `DB_FALLBACK` entry in `wrangler.jsonc`. The Worker reads the fallback only after a primary read error. It writes the fallback only after a primary write error. Normal runs do not double-read or double-write.

```bash
npx wrangler d1 create sportsdata_collector_fallback
npx wrangler d1 migrations apply sportsdata_collector_fallback --remote
npx wrangler d1 migrations apply sportsdata_collector --remote
npx wrangler deploy
```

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
npx wrangler secret put SBR_PROXY_TOKEN
npx wrangler secret put ALLOWED_ORIGINS
npx wrangler deploy
```

Set `ALLOWED_ORIGINS` to the comma-separated dashboard origins, for example `https://your-dashboard.example,http://localhost:3001`. Wildcards are rejected and the SBR proxy returns 503 until both `SBR_PROXY_TOKEN` and `ALLOWED_ORIGINS` are set. The old `sbr-proxy-worker/` Worker can stay deployed or be removed after clients use the new URL.

Then open the dashboard, go to **Data Providers**, enable **Neon Sharp Feed (Pinnacle)** and **Sportsbook Review (SBR) Odds**. The Sharp Feed Neon URL defaults to the Neon `sharpfeed` Function; paste the `https://sportsdata-sharp-feed.<subdomain>.workers.dev` URL into **SBR Worker / Proxy URL**, paste the same Worker URL (or `<worker-url>/sbr`) into **SBR Worker / Proxy URL**, paste the `SBR_PROXY_TOKEN` value as **SBR Worker Shared Token**, and save. The dashboard calls `<worker-url>/v1/sharp-feed`, uses `<worker-url>/v1/props/evaluate` for player props when the Worker is configured, and posts SBR GraphQL requests to the configured SBR Worker URL (`POST /` or `POST /sbr`). If the props endpoint is unreachable, prop evaluation runs locally in the browser. MCP clients use `<worker-url>/mcp`.

To test locally with Wrangler:

```bash
npx wrangler dev
curl http://127.0.0.1:8787/v1/health
```

## Configuration

`wrangler.jsonc` sets non-secret vars:

- `ESPN_COLLECTION_ENABLED` (default `false` in `wrangler.jsonc`): set to `true` only if you want the Worker to collect ESPN odds in the background. The browser fetches ESPN directly and stores it in IndexedDB without this flag.
- `MAX_FETCH_REQUESTS` (default 20, range 4-200): planned external provider fetch calls per run across ESPN and Pinnacle.
- `ESPN_MAX_LEAGUES_PER_RUN` (default 3): ESPN leagues fetched per run when opt-in ESPN collection is enabled. Leagues rotate across fifth-minute runs.
- `ESPN_LEAGUES`: comma list of `sport/league` or `sport/league:LABEL`.
- The ESPN collector calls `https://site.api.espn.com` with `sportsdata-mcp` user-agent/accept headers and falls back to `https://site.web.api.espn.com` on errors. `ESPN_SITE_BASE_URL` overrides the primary host.
- `PINNACLE_SPORTS`: comma names to include; the requested order is preserved and excludes zero-matchup or derivative sports (default: Basketball, Baseball, Soccer, Football, Hockey, Tennis, MMA, Boxing).
- `PINNACLE_MAX_SPORTS` (default 5), `PINNACLE_MAX_MATCHUPS` (default 14), `SHARP_LOOKAHEAD_HOURS` (default 168).
- `RETENTION_DAYS` (default 14), `PROVIDER_TIMEOUT_MS` (default 8000).

Optional overrides: `PINNACLE_BASE_URL`, `PINNACLE_SPORT_IDS`, `PINNACLE_SPORTS`, `ESPN_SITE_BASE_URL`. Secrets: `COLLECTOR_TOKEN`, `SBR_PROXY_TOKEN`, and `ALLOWED_ORIGINS` (set with `wrangler secret put`, never commit them). `/v1/health` reports `sbrProxy.configured` as a boolean and never exposes token values.

The Worker uses the public Pinnacle web guest key from `sportsdata-mcp` and browser-like `Origin`/`Referer` headers. You can override the key with `PINNACLE_API_KEY` if Pinnacle rotates it.

## Schema

Migration `migrations/0001_init.sql` creates:

- `odds_snapshots`: ESPN pregame odds snapshots, unique by event/provider/time.
- `sharp_snapshots`: Pinnacle straight-market snapshots with American odds, spread, total and source.
- `collector_runs`: run status, counts, errors and non-fatal warnings. Migration `0002_collector_run_warnings.sql` adds the `warnings` column. Run `npx wrangler d1 migrations apply sportsdata_collector --remote` after updating to apply it.
- Migration `migrations/0003_cleanup_pre_fix_minor_pinnacle_rows.sql` deletes Pinnacle minor/non-major league rows captured before the Pinnacle selection fix went live (`2026-12-19T18:40:13.183Z`). It keeps major-league history and all rows captured at or after the cutoff.

## Limits

- `GET /v1/health` reports `fallbackConfigured`, `feedCacheTtlSeconds` and `storage` (`memory`, `d1` or `d1-failover`).

- `sportsdata-mcp` is a Python MCP server and cannot run directly in Workers. This Worker ports its Pinnacle Arcadia flow and selected provider specs (Pinnacle, ESPN, NHL, MLB, NBA CDN) and serves them over `/mcp`; it does not run the Python server itself, and the NBA `/stats/` dispatcher is not ported.
- Provider reachability depends on the Worker egress IP. Live checks from a local Node process returned data for NHL, MLB and NBA CDN. Pinnacle and ESPN can return HTTP 403 challenge pages from some egress IPs; MCP tool calls then return an `isError` tool result with the upstream error and never touch stored data.
- Workers Free allows 50 external subrequests per invocation, and each redirect in a chain also counts. It also limits D1 to 50 queries per invocation (a `db.batch()` counts as one query). The default `MAX_FETCH_REQUESTS=20` cap and batched snapshot writes keep one run inside those limits. Do not raise `MAX_FETCH_REQUESTS` above 20 on the Workers Free plan.
- Pinnacle can return a Cloudflare challenge page to Worker egress. The Worker detects non-JSON/HTML responses and records the error, while keeping rows from other providers and older snapshots. Real deployment and live Pinnacle access are not verified here.
- ESPN can return HTTP 403 block pages to Worker egress on some hosts. The collector falls back across `site.api.espn.com` and `site.web.api.espn.com`; if every host fails it records non-fatal `warnings` and keeps Pinnacle rows.
- Sharp quotes become executable Pinnacle book rows in the browser only when pregame, not live, and at most 2 minutes old. Older quotes stay as `game.sharpBenchmark` metadata, and a matched stale event removes the older Worker Pinnacle book row.
- Opening and closing lines in feeds are snapshots captured by this Worker, not official sportsbook opening or closing lines. Closing is absent until after kickoff and requires a pre-start captured snapshot.
- Workers Free allows 5 cron triggers per account. A temporary preview account can fail to attach cron triggers with a limit of 0 cron triggers; claim the account or use a normal account for scheduled runs. Use `POST /v1/collect` to test collection when cron is not active.
- Every-minute collection writes more D1 rows than a five-minute cron. Free-tier daily write limits can be reached; lower `PINNACLE_MAX_MATCHUPS`, trim `ESPN_LEAGUES`, or slow the cron if needed. The Free plan also limits D1 rows read per day (5 million). When D1 hits that limit, feeds return HTTP 503 until the limit resets at midnight UTC.
- Scheduled collection depends on the deployment's Cloudflare plan and limits. Check `/v1/health` `lastRun.errors` and `lastRun.warnings` after deploy.
