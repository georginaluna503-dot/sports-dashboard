// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/sbr-proxy.mjs — SBR GraphQL proxy for the combined Worker
 *
 * Contract:
 *   POST JSON { query, endpoint, fallbacks, timeoutMs } to /sbr (or /)
 *   Required headers: Origin, x-proxy-token
 *   -> forwards { query } to endpoint, then each fallback in order
 *   -> returns the upstream JSON with CORS headers
 *
 * Security configuration (Cloudflare Worker environment / secrets):
 *   SBR_PROXY_TOKEN  shared secret required in the x-proxy-token header
 *   ALLOWED_ORIGINS  comma-separated dashboard origins allowed to call POST
 * The proxy fails closed (503) when either setting is missing, rejects
 * disallowed/missing origins (403), and rejects bad tokens (401). CORS echoes
 * only the allowed request origin and never uses a wildcard.
 *
 * Only https endpoints on BookmakersReview / OddsTrader hosts are accepted
 * so the Worker cannot be used as a general-purpose proxy. Invalid endpoints
 * are skipped when a valid fallback remains.
 *
 * This shared module is used by both the combined sportsdata-worker (routes
 * POST /sbr and POST /) and the legacy standalone sbr-proxy-worker entry.
 * ═══════════════════════════════════════════════════════════════════════ */

export const DEFAULT_ENDPOINT = "https://ms.virginia.us-east-1.bookmakersreview.com/ms-odds-v2/odds-v2-service";
export const DEFAULT_FALLBACKS = Object.freeze([
  "https://ms.virginia.us-east-1.oddstrader.com/odds-v2/odds-v2-service"
]);
export const SBR_PROXY_PATH = "/sbr";
export const ALLOWED_HOST_SUFFIXES = Object.freeze([".bookmakersreview.com", ".oddstrader.com"]);
export const MAX_BODY_CHARS = 64 * 1024;
// Keep the whole worker call below the browser's default 6.5s request timeout.
export const UPSTREAM_TIMEOUT_MS = 3000;
export const WORKER_TOTAL_TIMEOUT_MS = 5000;
const UPSTREAM_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

const CORS_ALLOW_METHODS = "POST, OPTIONS";
const CORS_ALLOW_HEADERS = "content-type, x-proxy-token";
const CORS_MAX_AGE = "86400";

/**
 * Build CORS headers that echo only a validated request origin.
 * @param {string} origin
 */
function corsHeaders(origin) {
  /** @type {Record<string, string>} */
  const headers = {
    "access-control-allow-methods": CORS_ALLOW_METHODS,
    "access-control-allow-headers": CORS_ALLOW_HEADERS,
    "access-control-max-age": CORS_MAX_AGE,
    vary: "Origin"
  };
  if (origin) headers["access-control-allow-origin"] = origin;
  return headers;
}

/**
 * @param {any} raw
 * @returns {string | null}
 */
function normalizeOrigin(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value === "*") return null;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    if (url.username || url.password) return null;
    return url.origin;
  } catch (_) {
    return null;
  }
}

/**
 * @param {any} env
 * @param {any} options
 */
function resolveConfig(env, options) {
  const safeEnv = env && typeof env === "object" ? env : {};
  const safeOptions = options && typeof options === "object" ? options : {};
  const tokenRaw = safeOptions.token !== undefined ? safeOptions.token : safeEnv.SBR_PROXY_TOKEN;
  const originsRaw = safeOptions.allowedOrigins !== undefined ? safeOptions.allowedOrigins : safeEnv.ALLOWED_ORIGINS;
  const token = typeof tokenRaw === "string" ? tokenRaw.trim() : "";
  const rawList = Array.isArray(originsRaw) ? originsRaw : (typeof originsRaw === "string" ? originsRaw.split(",") : []);
  const origins = new Set();
  for (const raw of rawList) {
    const origin = normalizeOrigin(raw);
    if (origin) origins.add(origin);
  }
  return {
    token,
    origins,
    configured: Boolean(token && origins.size > 0),
    allowMissingOrigin: safeOptions.allowMissingOrigin === true
  };
}

/**
 * True when both SBR_PROXY_TOKEN and at least one valid ALLOWED_ORIGINS entry exist.
 * @param {any} env
 * @param {any} [options]
 */
export function isSbrProxyConfigured(env, options = {}) {
  return resolveConfig(env, options).configured;
}

/**
 * Constant-time string comparison for the shared proxy token.
 * @param {string} supplied
 * @param {string} expected
 */
function constantTimeEqual(supplied, expected) {
  const a = String(supplied || "");
  const b = String(expected || "");
  let diff = a.length ^ b.length;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}

/**
 * Upstream edges reject requests without browser-like fetch headers.
 * @param {string} endpoint
 */
function upstreamHeaders(endpoint) {
  const host = new URL(endpoint).hostname.toLowerCase();
  const siteOrigin = host.endsWith(".bookmakersreview.com")
    ? "https://www.bookmakersreview.com"
    : "https://www.oddstrader.com";
  return {
    "content-type": "application/json",
    accept: "application/json, text/plain, */*",
    "accept-language": "en-US,en;q=0.9",
    origin: siteOrigin,
    referer: `${siteOrigin}/`,
    "user-agent": UPSTREAM_USER_AGENT,
    "sec-ch-ua": '"Chromium";v="158", "Not.A/Brand";v="24", "Google Chrome";v="158"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
    "sec-fetch-dest": "empty",
    "sec-fetch-mode": "cors",
    "sec-fetch-site": "same-site"
  };
}

/**
 * @param {any} body
 * @param {number} [status]
 * @param {Record<string, string>} [extraHeaders]
 */
function jsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders
    }
  });
}

/**
 * @param {any} raw
 * @returns {string | null}
 */
function allowedEndpoint(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value) return null;
  let url;
  try {
    url = new URL(value);
  } catch (_) {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  if (url.port && url.port !== "443") return null;
  const host = url.hostname.toLowerCase();
  if (!ALLOWED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix))) return null;
  return url.toString();
}

/**
 * @param {any} endpointRaw
 * @param {any} fallbacksRaw
 * @returns {string[] | null}
 */
function buildEndpoints(endpointRaw, fallbacksRaw) {
  const endpoints = [];
  const add = (raw) => {
    const url = allowedEndpoint(raw);
    if (url && !endpoints.includes(url)) endpoints.push(url);
  };

  const hasEndpoint = endpointRaw !== undefined && endpointRaw !== null && endpointRaw !== "";
  if (hasEndpoint) add(endpointRaw);
  else endpoints.push(DEFAULT_ENDPOINT, ...DEFAULT_FALLBACKS);
  if (Array.isArray(fallbacksRaw)) {
    for (const raw of fallbacksRaw.slice(0, 8)) add(raw);
  }
  return endpoints.length ? endpoints : null;
}

/**
 * @param {string} url
 * @param {string} query
 * @param {typeof fetch} fetchImpl
 * @param {number} [timeoutMs]
 * @returns {Promise<{ ok: true, body: any } | { ok: false, error: string }>}
 */
async function forwardQuery(url, query, fetchImpl, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(1, Number(timeoutMs) || UPSTREAM_TIMEOUT_MS));
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: upstreamHeaders(url),
      body: JSON.stringify({ query }),
      redirect: "manual",
      signal: controller.signal
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    let json;
    try {
      json = await res.json();
    } catch (_) {
      return { ok: false, error: "invalid JSON response" };
    }
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      return { ok: false, error: "invalid JSON response" };
    }
    if (Array.isArray(json.errors) && json.errors.length && (json.data === null || json.data === undefined)) {
      const first = json.errors[0];
      return { ok: false, error: `GraphQL error: ${String((first && first.message) || "unknown error")}` };
    }
    return { ok: true, body: json };
  } catch (err) {
    const message = err && /** @type {any} */ (err).name === "AbortError"
      ? "timeout"
      : String((err && /** @type {any} */ (err).message) || err);
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @param {Request} request
 * @param {typeof fetch} [fetchImpl]
 * @param {{ totalTimeoutMs?: number, token?: string, allowedOrigins?: string | string[], allowMissingOrigin?: boolean, env?: any }} [options]
 */
export async function handleSbrProxy(request, fetchImpl = fetch, options = {}) {
  const safeOptions = options && typeof options === "object" ? options : {};
  const config = resolveConfig(safeOptions.env, safeOptions);
  if (!config.configured) {
    return jsonResponse(
      { errors: [{ message: "SBR proxy is not configured. Set SBR_PROXY_TOKEN and ALLOWED_ORIGINS." }] },
      503
    );
  }

  const rawOrigin = request.headers.get("origin");
  const origin = normalizeOrigin(rawOrigin || "");
  if (!origin) {
    if (!config.allowMissingOrigin) {
      return jsonResponse({ errors: [{ message: "Origin header is required." }] }, 403);
    }
  } else if (!config.origins.has(origin)) {
    return jsonResponse({ errors: [{ message: "Origin not allowed." }] }, 403);
  }
  const cors = corsHeaders(origin || "");
  const respond = (/** @type {any} */ body, /** @type {number} */ status = 200, /** @type {Record<string, string>} */ extra = {}) =>
    jsonResponse(body, status, { ...cors, ...extra });

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors });
  }
  if (request.method !== "POST") {
    return respond(
      { errors: [{ message: "Method not allowed. Use POST." }] },
      405,
      { allow: "POST, OPTIONS" }
    );
  }

  const providedToken = request.headers.get("x-proxy-token") || "";
  if (!constantTimeEqual(providedToken, config.token)) {
    return respond({ errors: [{ message: "Invalid or missing proxy token." }] }, 401);
  }

  let body;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_CHARS) {
      return respond({ errors: [{ message: "Request body is too large." }] }, 413);
    }
    body = JSON.parse(text);
  } catch (_) {
    return respond({ errors: [{ message: "Request body must be valid JSON." }] }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return respond({ errors: [{ message: "Request body must be a JSON object." }] }, 400);
  }

  const query = typeof body.query === "string" ? body.query.trim() : "";
  if (!query) {
    return respond({ errors: [{ message: "query must be a non-empty string." }] }, 400);
  }

  const endpoints = buildEndpoints(body.endpoint, body.fallbacks);
  if (!endpoints) {
    return respond(
      { errors: [{ message: "No allowed endpoint. Provide an https BookmakersReview or OddsTrader URL." }] },
      400
    );
  }

  const requested = Number(body.timeoutMs);
  const override = Number(safeOptions && safeOptions.totalTimeoutMs);
  const totalTimeoutMs = Number.isFinite(override) && override > 0
    ? override
    : (Number.isFinite(requested) && requested > 0
      ? Math.max(500, Math.min(WORKER_TOTAL_TIMEOUT_MS, requested - 250))
      : WORKER_TOTAL_TIMEOUT_MS);
  const deadline = Date.now() + totalTimeoutMs;
  const attempts = [];
  for (const endpoint of endpoints) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const result = await forwardQuery(endpoint, query, fetchImpl, Math.min(UPSTREAM_TIMEOUT_MS, remaining));
    if (result.ok) return respond(result.body, 200);
    attempts.push({ endpoint, error: result.error });
  }

  return respond(
    { errors: [{ message: "SBR GraphQL request failed on all endpoints." }], attempts },
    502
  );
}

export default {
  /**
   * @param {Request} request
   * @param {any} [env]
   */
  async fetch(request, env) {
    return handleSbrProxy(request, fetch, { env: env || {} });
  }
};
