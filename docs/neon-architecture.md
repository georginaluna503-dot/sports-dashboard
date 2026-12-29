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
| Cloudflare sportsdata-sharp-    |  | Render sportsdata-render-worker |
| feed (primary edge worker)      |  | (Docker Node fallback mirror)   |
| sharp feed / SBR / props / MCP  |  | sharp feed + props fallback     |
| D1 sportsdata_collector         |  | /tmp SQLite mirror              |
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
| Sportsdataverse read fallback | Cloudflare Worker `sportsdataverse-py` (D1 + cron) | Cheap edge read path; keeps D1 and its existing Python code as a safety net. It points back to Neon when D1 is empty or fails. | Yes, fallback only |
| Client dashboard data sync (state, IndexedDB, safe localStorage) | Neon Function `clientsync` + Postgres metadata + private `uploads` bucket | Static GitHub Pages cannot write to a server. Postgres holds query metadata; Object Storage holds full JSON snapshots. Private bucket avoids public exposure. | Yes, new |
| Sharp feed, SBR proxy, props evaluation, MCP | Cloudflare Worker `sportsdata-sharp-feed` (edge primary) | Existing D1 + cron edge worker works well near users and already holds the sharp feed pipeline. | Yes, primary |
| Sharp/props fallback mirror | Render service `sportsdata-render-worker` (Docker, node:sqlite in `/tmp`) | Node runtime runs the shared `engine-*.js` and `quant-engine.js` modules without porting. Render supports long-running processes and Docker. | Yes, fallback mirror |
| Heavy model, prop pricing, backtest math | Browser Web Worker `quant-worker.js` | Keeps private browser data local, avoids server compute cost, and keeps UI responsive. | Yes, browser worker |
| Static site caching | Service Worker `sw.js` | Caches dashboard assets for offline/static load. No cross-origin API caching. | Yes |
| Sportsdataverse on Render Python (`sportsdataverse-render-worker`) | Removed | Duplicate collector; free Render instance uses ephemeral `/tmp` SQLite, so data can be lost on restart/sleep. Neon gives durable storage and a real schedule. | Removed |
| Neon `hello` example function | Removed | Unused after the two real functions were deployed. | Removed |

## Client sync behavior

- `scripts/build-neon-config.js` writes public function URLs into `neon-config.js` from env or `.env.local`. It never writes secrets.
- `neon-sync.js` gathers `AppUiBackup.buildBackupPayload()`, all rows from the known IndexedDB databases (`SportsAnalyticsDB`, `sports_dashboard_pit_v1`, `sports_dashboard_odds_archive_v1`), and non-sensitive localStorage keys. It drops keys that look like secrets, tokens, passphrases, passwords, API keys or collector tokens.
- Sync runs after a full ESPN refresh, after an odds refresh, and once after startup. It is debounced and uses idle time (`requestIdleCallback` with timeout) so it does not compete with data fetches or prop evaluation.
- Each sync sends `POST /api/sync` with `{ clientId, capturedAt, payload }`. The Function writes `clients/{clientId}/{capturedAt}.json` to the private `uploads` bucket and inserts metadata into `public.client_sync_snapshots`.
- Read routes: `GET /api/sync?clientId=...&limit=20`, `GET /api/sync/latest?clientId=...`, `GET /api/sync/object?clientId=...&key=...`.

## Verification

- Live Neon Functions tested: `/v1/health`, `/v1/collect`, `/api/snapshot`, `/v1/modeling-data`, `/v1/edge`, `/health`, `POST /api/sync`, `GET /api/sync`, `GET /api/sync/latest`.
- Cloudflare `sportsdataverse-py` redeployed with `NEON_FALLBACK_URL` pointing to the Neon Sportsdataverse Function.
- Neon `hello` Function deleted; Render `sportsdataverse-render-worker` service deleted.
- Node tests and Python tests run after the changes; see the final report.
