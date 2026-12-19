// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sbr-proxy-worker/index.mjs — legacy standalone SBR proxy entry
 *
 * The SBR proxy implementation lives in sportsdata-worker/sbr-proxy.mjs so
 * one Worker serves both the SBR proxy (POST /sbr or POST /) and the
 * sportsdata-mcp endpoint (POST /mcp). Cloudflare treats named exports of
 * the entry module as extra entrypoints, so this entry exports only the
 * default handler.
 * ═══════════════════════════════════════════════════════════════════════ */

import sbrProxyWorker from "../sportsdata-worker/sbr-proxy.mjs";

export default sbrProxyWorker;
