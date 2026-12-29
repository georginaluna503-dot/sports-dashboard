# sportsdataverse-py

Cloudflare Python Worker (`sportsdataverse-py`) that gathers public ESPN scoreboard and odds data for modeling and calculates edge from a model probability and the stored market lines.

- Runs on Cloudflare Workers with the `python_workers` flag. No Python packages are needed.
- Scheduled cron `*/5 * * * *` collects three ESPN leagues per run and rotates through `ESPN_LEAGUES`. Each scoreboard fetch gives teams, records, status, scores, start time, venue, moneyline/spread/total odds (open and close), implied probabilities, and no-vig probabilities.
- Snapshots are stored in D1 as one JSON row per league in `sdv_model_snapshots` (newest run replaces the old league snapshot, but keeps the last pregame market as a frozen closing line once a game moves to `in` or `post`; the row then has `marketFrozen: true` and `marketCapturedAt`). Only changed markets append ticks to `sdv_odds_tick_batches` (one row per collection run with changes, kept for 14 days). Collector runs are logged in `sdv_collector_runs`. Run `migrations/0002_odds_ticks.sql` on an existing D1 database (or let `CREATE TABLE IF NOT EXISTS` create it on first use). The Worker uses its own D1 database, `sportsdataverse_py`, and creates its tables on first use. The `sdv_` prefix keeps the table names distinct if the database is shared again later.
- `GET /snapshot.json` returns one compact payload with trimmed games, compact market odds, recent tick trails, and cache headers (`public, max-age=30, stale-while-revalidate=300`) so the GitHub Pages UI loads in under two seconds. `GET /v1/modeling-data` stays the full-detail fallback.
- The Worker does not have a model. You pass `modelProbability` to `/v1/edge`. A positive result compares your model with the market line; it does not prove an edge.

## Endpoints

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/` or `/v1/health` | Service status, storage kind, configured leagues, snapshot metadata, last run, and whether `COLLECTOR_TOKEN` is set. |
| GET | `/snapshot.json` or `/v1/snapshot.json` | Compact browser payload: trimmed games, compact market odds, recent changed-line ticks, and cache headers. |
| GET | `/v1/ticks?gameId=&league=&limit=` | Recent changed-odds ticks, oldest first. `limit` defaults to 500, max 5000. |
| GET | `/v1/modeling-data?league=&sport=&status=&gameId=&limit=` | Latest stored modeling rows. `status` is `pre`, `in`, or `post`. `limit` defaults to `MODELING_DATA_LIMIT` (500), max 5000. |
| GET or POST | `/v1/edge` | Calculate edge. Direct mode takes `modelProbability` and `americanOdds`, plus optional `oppositeOdds` for a no-vig fair line. Game mode takes `gameId`, `side`, `modelProbability`, and optional `market` (`moneyline` default, `spread`, or `total`) and `league`. GET takes the same fields as query parameters. |
| POST | `/v1/collect` | Run a collection now. Requires header `x-collector-token: <COLLECTOR_TOKEN>`. Returns 503 when the token is not set, 401 when wrong. |
| POST | `/v1/clear` | Delete all rows from `sdv_model_snapshots`, `sdv_collector_runs` and `sdv_odds_tick_batches`. Uses the same `x-collector-token` check as `/v1/collect`. Returns `{ "ok": true, "cleared": true, "snapshots": n, "runs": n }`. |

All reads are public with `access-control-allow-origin: *`. `OPTIONS` returns 204 with CORS headers. Request bodies are JSON.

Modeling row shape (one item in `games`):

```json
{
  "gameId": "espn:401873139",
  "source": "espn",
  "sport": "football",
  "league": "nfl",
  "leagueLabel": "NFL",
  "name": "NE @ KC",
  "startMs": 1797902100000,
  "status": "pre",
  "statusDetail": "Pre",
  "completed": false,
  "neutralSite": false,
  "venue": "GEHA Field at Arrowhead Stadium",
  "homeTeam": {"id": "12", "name": "Kansas City Chiefs", "shortName": "Chiefs", "abbreviation": "KC", "record": "10-4"},
  "awayTeam": {"id": "17", "name": "New England Patriots", "shortName": "Patriots", "abbreviation": "NE", "record": "6-8"},
  "score": {"home": null, "away": null},
  "market": {
    "provider": "DraftKings",
    "details": "KC -10.5",
    "moneyline": {"home": -620, "away": 455, "draw": null, "openHome": -142, "openAway": 120, "openDraw": null},
    "spread": {"line": -10.5, "homeOdds": -110, "awayOdds": -109, "openLine": -2.5, "openHomeOdds": -110, "openAwayOdds": -110},
    "total": {"line": 36.5, "overOdds": -116, "underOdds": -103, "openLine": 45.5, "openOverOdds": -110, "openUnderOdds": -110},
    "implied": {"home": 0.861, "away": 0.18, "draw": null, "spreadHome": 0.524, "spreadAway": 0.522, "over": 0.537, "under": 0.507},
    "noVig": {"home": 0.827, "away": 0.173, "draw": null, "spreadHome": 0.5, "spreadAway": 0.5, "over": 0.514, "under": 0.486}
  },
  "capturedAt": 1797900000000
}
```

`market` is `null` when ESPN has no usable odds for the event. `close` values are the current ESPN market prices at capture time; `open` values are ESPN's open prices. `noVig` normalizes two or three sides; it is `null` for a side when fewer than two prices exist.

Edge response shape:

```json
{
  "schema": "sportsdataverse-edge-v1",
  "mode": "game",
  "market": "moneyline",
  "side": "home",
  "gameId": "espn:1",
  "league": "nba",
  "sport": "basketball",
  "line": null,
  "gameLabel": "NYK @ BOS",
  "modelProbability": 0.62,
  "americanOdds": -150,
  "impliedProbability": 0.6,
  "fairProbability": 0.579832,
  "fairAmericanOdds": -138,
  "decimalOdds": 1.6667,
  "edgePct": 4.0168,
  "expectedValuePct": 3.3333,
  "kellyFraction": 0.0500,
  "kellyPct": 5.0,
  "positiveEdge": true,
  "positiveEv": true,
  "noVigUsed": true
}
```

`edgePct` is model probability minus the no-vig market probability, in percentage points. `expectedValuePct` is expected profit per 100 units staked. `kellyFraction` is full Kelly, floored at 0.

Direct mode examples:

```bash
curl -s "https://sportsdataverse-py.georginaluna503.workers.dev/v1/edge?probability=0.55&odds=-110&oppositeOdds=-110"
curl -s -X POST "https://sportsdataverse-py.georginaluna503.workers.dev/v1/edge" \
  -H "content-type: application/json" \
  -d '{"gameId":"espn:401873139","side":"home","market":"moneyline","modelProbability":0.62}'
```

## Failover Worker and row-usage reductions

- **Fallback Worker:** `wrangler.fallback.jsonc` deploys a second Worker named `sportsdataverse-py-fallback` on its own D1 database `sportsdataverse_py_fallback`. Create the database, paste its id into the config, apply migrations and deploy:

```bash
cd sportsdataverse-py
npx wrangler d1 create sportsdataverse_py_fallback
# Paste the id into wrangler.fallback.jsonc, then:
npx wrangler d1 migrations apply sportsdataverse_py_fallback --remote
printf '%s' "<your-token>" | npx wrangler secret put COLLECTOR_TOKEN --config wrangler.fallback.jsonc
npx wrangler deploy --config wrangler.fallback.jsonc
```

- **Neon primary service:** the Neon Function `sportsdataverse` runs the same collector and routes with Neon Postgres and Object Storage. It collects every 5 minutes and serves `/api/snapshot`, `/v1/modeling-data`, `/v1/enrichment`, `/v1/ticks`, `/v1/edge`, `/v1/collect`, `/v1/clear` and `/v1/health`. Neon Functions run TypeScript (Node.js 24), not Python. When a local read is empty, it proxies GET reads to the Cloudflare Worker (`https://sportsdataverse-py.georginaluna503.workers.dev`) and returns `fallback: true` with `fallbackSource`.

- **Cloudflare fallback Worker:** the Cloudflare Worker `sportsdataverse-py` keeps D1 as its fallback store and runs the Python enrichment module at `/v1/enrichment` (implied/no-vig probabilities, hold, movement, team ratings/form, model probabilities). When a D1 read fails or returns no games, it proxies GET reads to `NEON_FALLBACK_URL` (`https://br-damp-sun-bngcps21-sportsdataverse.compute.c-10.us-east-2.aws.neon.tech`) and returns `fallback: true`. A shared `x-sdv-fallback-hop` header stops a fallback loop.

The dashboard defaults are **Sportsdataverse Service URL** = `https://br-damp-sun-bngcps21-sportsdataverse.compute.c-10.us-east-2.aws.neon.tech` and **Sportsdataverse Fallback Worker URL** = `https://sportsdataverse-py.georginaluna503.workers.dev`. The browser uses the compact `/snapshot.json` first and retries the fallback URL when the primary URL fails. The old Render Python service was removed; see [docs/neon-architecture.md](../docs/neon-architecture.md).

- **Failover D1 database:** create `sportsdataverse_py_fallback`, apply migrations, then uncomment the `DB_FALLBACK` entry in `wrangler.jsonc`. The primary Worker reads and writes the fallback only after a primary D1 error.
- **Fewer rows read:** `collect_all` loads only the selected leagues, `/v1/modeling-data` filters by league/sport in SQL, and `/v1/edge` game mode filters by league when supplied. Schema setup runs once per binding object.
- **Fewer rows written:** unchanged snapshots (same games, ignoring per-run `capturedAt`) are not rewritten. Snapshot upserts and the run insert share one D1 batch when the binding supports it.

`GET /v1/health` reports `storage` (`d1`, `sqlite` or `memory`), `fallbackConfigured`, and the Render or Cloudflare fallback URL flag for the running deployment.

## Deploy

Requires Cloudflare account, Wrangler, and permission to create a D1 database and deploy Workers.

The Worker uses the dedicated D1 database `sportsdataverse_py`. Create the database in the Cloudflare dashboard (**Storage & Databases** → **D1 SQL Database**), then paste its name and id into `wrangler.jsonc`:

```bash
cd sportsdataverse-py
# Optional when running the migration yourself; the Worker also creates tables at runtime.
npx wrangler d1 migrations apply sportsdataverse_py --remote
printf '%s' "<your-token>" | npx wrangler secret put COLLECTOR_TOKEN
npx wrangler deploy
```

`wrangler.jsonc` sets `compatibility_flags: ["python_workers", "disable_python_external_sdk"]`. The second flag lets a direct `npx wrangler deploy` use the runtime-provided `workers` module. If you deploy with `pywrangler` and a `pyproject.toml` instead, remove that flag so the bundled SDK is used.

`COLLECTOR_TOKEN` protects `POST /v1/collect`. Scheduled cron runs do not need the token. `GET /v1/health` reports only `collectorTokenConfigured`, never the value.

To deploy with CI:

```bash
cd sportsdataverse-py
CLOUDFLARE_API_TOKEN="$DASHBOARD_CLOUDFLARE" npx wrangler deploy
```

## Configuration

`wrangler.jsonc` vars:

- `ESPN_LEAGUES`: comma list of `sport/league` or `sport/league:LABEL`. Default: NBA, WNBA, NCAAB, NFL, NCAAF, NHL, MLB, EPL, UCL.
- `ESPN_MAX_LEAGUES_PER_RUN`: leagues fetched per scheduled or manual run (default 3, range 1-20). Leagues rotate in order each 5-minute window.
- `ESPN_SITE_BASE_URL`: optional comma list of ESPN site API hosts. Empty uses `https://site.api.espn.com` then `https://site.web.api.espn.com`.
- `MODELING_DATA_LIMIT`: default `limit` for `/v1/modeling-data` (default 500, max 5000).
- `NEON_FALLBACK_URL` (Cloudflare Worker): Neon Function URL used when a D1 read fails or is empty. Default `https://br-damp-sun-bngcps21-sportsdataverse.compute.c-10.us-east-2.aws.neon.tech`. `RENDER_FALLBACK_URL` is still read as an older alias if set.
- `COLLECTOR_TOKEN`: secret for `POST /v1/collect` (set with `wrangler secret put`).

The Render Python service and its local SQLite adapter were removed. The Cloudflare Python Worker remains the edge fallback, and the Neon Sportsdataverse Function is the primary service.

## Limits and notes

- The ESPN public scoreboard API can return HTTP 403 or an HTML challenge page to some Worker egress addresses; the collector tries the second host and records the error if both fail. Other leagues in the same run still save.
- Each run makes at most `ESPN_MAX_LEAGUES_PER_RUN` external fetches (default 3, one host per league when it succeeds). Each run does one run insert, one D1 upsert per changed league, and at most one tick-batch insert plus one retention delete when markets changed; this stays inside Workers Free limits (50 external subrequests and 50 D1 queries per invocation).
- ESPN's odds payload has two shapes across leagues and pages: nested `moneyline`/`pointSpread`/`total` with `open` and `close`, and the older flat `homeTeamOdds`/`awayTeamOdds`/`spread`/`overUnder`. The parser accepts both. ESPN odds arrays can contain `null` or provider entries without numbers; those are skipped.
- A Worker snapshot replaces the previous league snapshot except for the frozen pregame closing market. Changed markets append compact ticks to `sdv_odds_tick_batches` (retained 14 days, max 12 recent ticks per game in `snapshot.json`); full archived history can still be exported elsewhere if needed. Collector runs are logged in `sdv_collector_runs`.
- `sportsdata-sharp-feed` and this Python Worker are separate Workers with separate D1 databases (`sportsdata_collector` and `sportsdataverse_py`).

## Tests

No dependencies are needed. From the repository root:

```bash
npm run test:python
# or
python3 -m unittest discover -s sportsdataverse-py/tests -t sportsdataverse-py -v
```

Tests cover odds math, ESPN parsing for both odds shapes, league rotation, host fallback, memory and D1 storage, fallback database failover, route status codes, edge lookup for moneyline/spread/total/three-way markets, and the Python Worker entrypoint with a stubbed `workers` module.
