// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/worker.mjs — Cloudflare Worker entry point
 *
 * Cloudflare treats named exports of the entry module as extra entrypoints
 * and requires them to be handlers. index.mjs also exports helpers and
 * constants for tests, so this thin entry module exports only the default
 * fetch/scheduled handler.
 * ═══════════════════════════════════════════════════════════════════════ */

import worker from "./index.mjs";

export default worker;
