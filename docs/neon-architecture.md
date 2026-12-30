# Dashboard architecture and worker audit (Neon integration)

Date: 2026-12-29
Neon project: `autumn-cloud-73378597` · branch `production` (`br-damp-sun-bngcps21`) · region `us-east-2`

## Dashboard structure (ASCII)

```
+----------------------------------------------------------------------+
|  GitHub Pages static site (index.html, performance.html, sw.js)      |
|  app.bundle.js = neon-config.js + app modules + neon-sync.js         |
+------------------------------+---------------------------------------+
                               | browser
        +----------------------+----------------------+
        |                      |                      |
+-------v--------+   +---------v----------+   +-------v---------+
| Main UI thread |   | Web Worker         |   | Service Worker  |
| app-ui-*.js    |   | quant-worker.js    |   | sw.js           |
| neon-sync.js   |   | quant math, props, |   | static asset    |
| fetch + render |   | backtest CPU work  |   | cache only      |
+-------+--------+   +--------------------+   +-----------------+
        |  GET /api/snapshot, /v1/modeling-data, /v1/ticks, /v1/health
        |  POST /api/sync (client dashboard data)
        v
+----------------------------------------------------------------------+
| Neon Functions + Postgres + Object Storage                           |
|  sportsdataverse Function                                            |
|    -> Postgres schema sportsdataverse                                |
|       model_snapshots / collector_runs / odds_tick_batches           |
|    -> private bucket sportsdataverse (snapshots/latest.json)         |
|    -> cron trigger */5 * * * * on /v1/collect                        |
|  clientsync Function                                                 |
|    -> Postgres public.client_sync_snapshots (metadata)               |
|    -> private bucket uploads (clients/{clientId}/{capturedAt}.json)  |
+------------------------------+---------------------------------------+
                               | empty/failed read fallback
                               | header x-sdv-fallback-hop
                               v
+----------------------------------------------------------------------+
| Cloudflare Worker sportsdataverse-py (edge fallback)                 |
|  D1 sportsdataverse_py · cron */5 * * * * · fallback -> Neon        |
+----------------------------------------------------------------------+

Other data providers:
+---------------------------------+  +---------------------------------+
| Cloudflare sportsdata-sharp-    |  | Render sportsdata-sharp-render- |
| feed (primary edge worker)      |  | worker + sportsdata-render-worker|
| sharp feed / SBR / props / MCP  |  | (Docker Node fallback mirrors)  |
| D1 sportsdata_collector         |  | sharp feed + props fallback     |
| stale fallback + D1 proxy       |  | /tmp SQLite mirror              |
+---------------------------------+  +---------------------------------+
+---------------------------------+  +---------------------------------+
| ESPN public feeds (scores, odds |  | BetBetter / PrizePicks          |
| props, stats)                   |  | (public data or user imports)   |
+---------------------------------+  +---------------------------------+
```

Public Neon Function URLs:

- Sportsdataverse: `https://br-damp-sun-bngcps21-sportsdataverse.compute.c-10.us-east-2.aws.neon.tech/`
- Client sync: `https://br-damp-sun-bngcps21-clientsync.compute.c-10.us-east-2.aws.neon.tech/`

## Worker audit and provider assignment

| Workload | Assigned provider | Why this provider fits | Kept? |
| --- | --- | --- | --- |
| ESPN retail snapshot collection, compact snapshot, modeling data, ticks, edge | Neon Function `sportsdataverse` + Neon Postgres + Object Storage, with a 5-minute schedule trigger | Durable relational store, private blob store, serverless function, no local disk loss. Fits the existing TypeScript code better than Render Python. | Yes, primary |
| Model and team enrichment (implied / no-vig probabilities, hold, line movement, team ratings and form, model home/away probabilities, model edge) | Neon Function `sportsdataverse` TypeScript enrichment (primary) + Cloudflare Python Worker `sportsdataverse-py` `/v1/enrichment` (fallback) | Neon Functions run JavaScript/TypeScript (Node.js 24), not Python. The TypeScript path stores enrichment in `sportsdataverse.model_enrichments` and includes a summary plus per-game model in the compact snapshot. The Python Worker keeps the same `sportsdataverse-enrichment-v1` contract as a fallback. | Yes, both |
| Sportsdataverse read fallback | Cloudflare Worker `sportsdataverse-py` (D1 + cron + Python enrichment) | Cheap edge read path; keeps D1 and its existing Python code as a safety net. It points back to Neon when D1 is empty or fails. | Yes, fallback only |
| Client dashboard data sync (state, IndexedDB, safe localStorage) | Neon Function `clientsync` + Postgres metadata + private `uploads` bucket | Static GitHub Pages cannot write to a server. Postgres holds query metadata; Object Storage holds full JSON snapshots. Private bucket avoids public exposure. | Yes, new |
| Sharp feed, boot snapshot, CLV, player baselines, props eval | Neon Function `sharpfeed` + Neon Postgres (`sharp` schema) | Neon Postgres is the durable sharp store. A one-minute Neon cron pulls the latest payloads from the Render sharp collector and serves them to the dashboard. No Cloudflare D1 is used. | Yes, primary |
| Sharp feed collector | Render service `sportsdata-sharp-render-worker` (Docker, node:sqlite in `/tmp`) | Collects Pinnacle sharp data. The Neon `sharpfeed` cron mirrors its `/v1/sharp-feed`, `/v1/snapshot/boot`, `/v1/odds-snapshots`, `/v1/clv/summary`, `/v1/prop-clv/positions` and `/v1/player-baselines` payloads into Neon Postgres. Props evaluation on Neon proxies to the Render props worker. | Yes, collector |
| MCP + props evaluator | Cloudflare Worker `sportsdata-sharp-feed` (stateless) | No D1 binding and no cron. All sharp/CLV/boot routes proxy to Neon `sharpfeed`. Only `/mcp` and props evaluation stay local. SBR proxy and collector live on Render. | Yes, MCP/props only |
| Props evaluation fallback mirror | Render service `sportsdata-render-worker` (Docker, node:sqlite in `/tmp`) | Node runtime runs the shared `engine-*.js` and `quant-engine.js` modules without porting. Render supports long-running processes and Docker. | Yes, fallback mirror |
| Heavy model, prop pricing, backtest math | Browser Web Worker `quant-worker.js` via `quant-worker-client.js` | Keeps private browser data local, avoids server compute cost, and keeps UI responsive. The client now lazy-spawns one worker, caps the pending queue at 128 tasks, stops an idle worker after 45 seconds, and respawns it on demand. | Yes, browser worker |
| Static site caching | Service Worker `sw.js` | Caches dashboard assets for offline/static load. No cross-origin API caching. | Yes |
| Sportsdataverse on Render Python (`sportsdataverse-render-worker`) | Removed | Duplicate collector; free Render instance uses ephemeral `/tmp` SQLite, so data can be lost on restart/sleep. Neon gives durable storage and a real schedule. | Removed |
| Neon `hello` example function | Removed | Unused after the two real functions were deployed. | Removed |

## Client sync behavior

- `scripts/build-neon-config.js` writes public function URLs into `neon-config.js` from env or `.env.local`. It never writes secrets.
- `neon-sync.js` gathers `AppUiBackup.buildBackupPayload()`, all non-secret IndexedDB databases and stores (including `SportsAnalyticsDB`, `sports_dashboard_pit_v1`, `sports_dashboard_odds_archive_v1`, `apexquant_athlete_ids`, `player_stats_bg_sync`, and any other non-secret database exposed by `indexedDB.databases()`), non-sensitive localStorage keys, and non-sensitive sessionStorage keys. It drops keys that look like secrets, tokens, passphrases, passwords, API keys or collector tokens. `SportsAnalyticsSecretsDB` is excluded.
- Sync runs after a full ESPN refresh, after an odds refresh, once after startup, every 5 minutes while the page is visible and online, when the page becomes hidden, and when the browser comes back online. It is debounced and uses idle time (`requestIdleCallback` with timeout) so it does not compete with data fetches or prop evaluation. Only one sync runs at a time.
- Each sync sends `POST /api/sync` with `{ clientId, capturedAt, payload }`. The Function writes `clients/{clientId}/{capturedAt}.json` to the private `uploads` bucket and inserts metadata into `public.client_sync_snapshots`. If the payload hash matches the latest snapshot for that client, the Function refreshes the timestamp and skips a new blob write (`deduped: true`).
- Read routes: `GET /api/sync?clientId=...&limit=20`, `GET /api/sync/latest?clientId=...`, `GET /api/sync/object?clientId=...&key=...`.

## Model enrichment

- Neon route `GET /v1/enrichment?league=&sport=&status=&gameId=&limit=` returns schema `sportsdataverse-enrichment-v1` with per-game implied and no-vig probabilities, fair odds, hold percentage, line movement, team rating/form stats, model home/away probabilities, and model edge percentage.
- Each collection run stores per-league enrichment in `sportsdataverse.model_enrichments`.
- The compact `/api/snapshot` includes an `enrichment` summary and team list, plus per-game `model` and `modelEdgePct` fields.
- Cloudflare Python Worker route `GET /v1/enrichment` computes the same schema from D1 when available and proxies to Neon when D1 is empty or fails.
- Enrichment is research information only. It does not place bets or guarantee edge.

## Verification

- Live Neon Functions tested: `/v1/health`, `/v1/collect`, `/v1/enrichment`, `/api/snapshot`, `/v1/modeling-data`, `/v1/edge`, `/health`, `POST /api/sync` (new and deduped), `GET /api/sync`, `GET /api/sync/latest`.
- Cloudflare `sportsdataverse-py` redeployed with `NEON_FALLBACK_URL` pointing to the Neon Sportsdataverse Function and `/v1/enrichment` added; live fallback returned HTTP 200 with `fallback: true`.
- Neon `hello` Function deleted; Render `sportsdataverse-render-worker` service deleted.
- Node tests and Python tests run after the changes; see the final report.
