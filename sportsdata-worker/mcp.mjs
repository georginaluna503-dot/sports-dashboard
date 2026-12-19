// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
 * sportsdata-worker/mcp.mjs — Remote MCP endpoint (Streamable HTTP)
 *
 * Serves sportsdata-mcp-style tools from the Cloudflare Worker. The Python
 * sportsdata-mcp server cannot run directly in Workers, so this module runs
 * the same public provider HTTP endpoints and exposes them over MCP.
 *
 * Transport:
 *   POST   /mcp (or /v1/mcp)  JSON-RPC 2.0 request/notification
 *   GET    /mcp              405 (no server-initiated SSE stream)
 *   DELETE /mcp              204 (stateless; no sessions to terminate)
 *   OPTIONS                  204 with MCP CORS headers
 *
 * Tools:
 *   - Provider tools derived from sportsdata-mcp v0.33.0 specs:
 *     Pinnacle, ESPN (site/core/web/CDN), NHL, MLB, NBA CDN.
 *   - Worker data tools: sharp_feed, sharp_history, odds_snapshots,
 *     collector_health.
 *   - Meta tools: list_available_groups, list_tools_by_capability.
 * ═══════════════════════════════════════════════════════════════════════ */

import {
  MCP_PROVIDERS,
  MCP_TOOL_DEFINITIONS,
  MCP_TOOL_SOURCE
} from "./mcp-tools.mjs";
import {
  buildOddsFeed,
  buildOddsFeedFromRows,
  buildSharpFeed,
  buildSharpFeedFromRows,
  clampInt,
  fetchJson,
  parseEspnLeagues
} from "./providers.mjs";
import { isSbrProxyConfigured, SBR_PROXY_PATH } from "./sbr-proxy.mjs";
import { SERVICE_NAME, SERVICE_VERSION } from "./version.mjs";

export const MCP_SERVER_INFO = Object.freeze({
  name: "sportsdata-mcp",
  version: "0.33.0-worker"
});
export const MCP_SUPPORTED_PROTOCOL_VERSIONS = Object.freeze([
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05"
]);
export const MCP_DEFAULT_PROTOCOL_VERSION = "2025-06-18";
export const MCP_ENDPOINT = "/mcp";
export const MCP_MAX_BODY_CHARS = 256 * 1024;
export const DEFAULT_FEED_LOOKBACK_DAYS = 14;

const MCP_INSTRUCTIONS =
  "sportsdata-mcp ported to a Cloudflare Worker. Read-only tools cover Pinnacle, " +
  "ESPN (site/core/web/CDN), NHL, MLB, the NBA CDN, plus this Worker's sharp-feed " +
  "and ESPN odds snapshots. Provider tools call the same public endpoints as " +
  "sportsdata-mcp v0.33.0. This Worker also hosts the SBR GraphQL proxy at " +
  "POST " + SBR_PROXY_PATH + ". Start with list_available_groups or " +
  "list_tools_by_capability when you need to find a tool.";

export const MCP_CORS_HEADERS = Object.freeze({
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, mcp-session-id, mcp-protocol-version, last-event-id, authorization, x-api-key",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
  "access-control-max-age": "86400"
});

const BASE_ENV_OVERRIDES = Object.freeze({
  pinnacle: { default: "PINNACLE_BASE_URL" },
  espn: {
    site: "MCP_ESPN_SITE_BASE_URL",
    core: "MCP_ESPN_CORE_BASE_URL",
    web: "MCP_ESPN_WEB_BASE_URL",
    cdn: "MCP_ESPN_CDN_BASE_URL"
  },
  nhl: { default: "MCP_NHL_BASE_URL" },
  mlb: { default: "MCP_MLB_BASE_URL", live: "MCP_MLB_LIVE_BASE_URL" },
  nba: { default: "MCP_NBA_STATS_BASE_URL", cdn: "MCP_NBA_CDN_BASE_URL" }
});

class McpError extends Error {
  /** @param {number} code @param {string} message */
  constructor(code, message) {
    super(message);
    this.name = "McpError";
    this.code = code;
  }
}

function invalidParams(message) {
  return new McpError(-32602, message);
}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseSinceArg(raw, fallback) {
  if (raw === null || raw === undefined || String(raw).trim() === "") return fallback;
  const s = String(raw).trim();
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n < 1e12 ? n * 1000 : n;
  }
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? ms : fallback;
}

function resolveNow(deps) {
  return Number.isFinite(Number(deps?.nowMs)) ? Number(deps.nowMs) : Date.now();
}

function resolveStore(deps) {
  return deps?.store || null;
}

/* ── Built-in Worker and meta tools ─────────────────────────────────── */

const BUILTIN_TOOLS = Object.freeze([
  {
    name: "list_available_groups",
    description:
      "List every sportsdata-mcp tool group ported into this Worker, its provider, tool count and a short description.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: "meta"
  },
  {
    name: "list_tools_by_capability",
    description:
      "Discover tools by sportsdata-mcp capability slug (for example sport.event_markets or sport.fixtures_by_date). Pass capability to filter; omit it for the full capability to tools map.",
    inputSchema: {
      type: "object",
      properties: {
        capability: {
          type: "string",
          description: "Capability slug, for example sport.event_markets. Omit for every capability."
        }
      }
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: "meta"
  },
  {
    name: "collector_health",
    description:
      "Health of the sportsdata-worker collector: storage kind, last cron/collect run, errors, warnings and provider configuration.",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: "worker"
  },
  {
    name: "sharp_feed",
    description:
      "Latest Pinnacle sharp snapshot per event from the Worker D1 store, with opening, latest and pre-start closing lines plus CLV.",
    inputSchema: {
      type: "object",
      properties: {
        since: { type: "string", description: "ISO date/time or epoch milliseconds. Defaults to 14 days ago." },
        sport: { type: "string", description: "Sport filter, for example basketball or hockey." },
        provider: { type: "string", description: "Provider filter, for example Pinnacle." },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Maximum events to return. Default 200." }
      }
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: "worker"
  },
  {
    name: "sharp_history",
    description: "Raw Pinnacle sharp snapshots captured by this Worker for one eventKey.",
    inputSchema: {
      type: "object",
      properties: {
        eventKey: { type: "string", description: "Event key such as pinnacle:77." },
        provider: { type: "string", description: "Provider filter, for example Pinnacle." },
        since: { type: "string", description: "ISO date/time or epoch milliseconds. Defaults to 14 days ago." },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Maximum snapshots to return. Default 200." }
      },
      required: ["eventKey"]
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: "worker"
  },
  {
    name: "odds_snapshots",
    description:
      "Latest ESPN odds snapshot per event from the Worker D1 store, with opening, latest and pre-start closing lines.",
    inputSchema: {
      type: "object",
      properties: {
        since: { type: "string", description: "ISO date/time or epoch milliseconds. Defaults to 14 days ago." },
        eventKey: { type: "string", description: "Event key such as espn:401900001." },
        sport: { type: "string", description: "Sport filter, for example basketball or hockey." },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "Maximum events to return. Default 200." }
      }
    },
    annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false },
    handler: "worker"
  }
]);

const BUILTIN_TOOL_NAMES = new Set(BUILTIN_TOOLS.map(t => t.name));

function selectProtocolVersion(requested) {
  const value = String(requested || "").trim();
  if (MCP_SUPPORTED_PROTOCOL_VERSIONS.includes(value)) return value;
  return MCP_DEFAULT_PROTOCOL_VERSION;
}

function paramTypeToJsonType(type) {
  if (type === "integer") return "integer";
  if (type === "number") return "number";
  if (type === "boolean") return "boolean";
  if (type === "object") return "object";
  return "string";
}

function paramToSchema(param) {
  const schema = { type: paramTypeToJsonType(param.type) };
  if (param.description) schema.description = param.description;
  if (param.default !== undefined) schema.default = param.default;
  if (Array.isArray(param.enum) && param.enum.length) schema.enum = param.enum.slice();
  return schema;
}

function schemaForGeneratedTool(def) {
  if (def.dispatcher) {
    const operations = Array.isArray(def.operations) ? def.operations : [];
    return {
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: operations.map(op => op.name),
          description: `Operation name. One of: ${operations.map(op => op.name).join(", ")}.`
        },
        path_params: {
          type: "object",
          description: "Values for path placeholders in the selected operation, for example {league: 'nfl'}.",
          additionalProperties: true
        },
        query_params: {
          type: "object",
          description: "Optional query-string overrides for the selected operation.",
          additionalProperties: true
        }
      },
      required: ["operation"]
    };
  }
  const properties = {};
  const required = [];
  for (const param of Array.isArray(def.params) ? def.params : []) {
    properties[param.name] = paramToSchema(param);
    if (param.required) required.push(param.name);
  }
  const schema = { type: "object", properties };
  if (required.length) schema.required = required;
  return schema;
}

/**
 * Build the MCP tools/list payload. The list is static and deterministic.
 */
export function listMcpTools() {
  const tools = [];
  for (const def of BUILTIN_TOOLS) {
    tools.push({
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema,
      annotations: def.annotations
    });
  }
  for (const def of MCP_TOOL_DEFINITIONS) {
    tools.push({
      name: def.name,
      description: def.description,
      inputSchema: schemaForGeneratedTool(def),
      annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true }
    });
  }
  return tools;
}

const TOOL_BY_NAME = new Map(MCP_TOOL_DEFINITIONS.map(def => [def.name, def]));

function requiredArgsFor(def) {
  if (def.dispatcher) return ["operation"];
  return (Array.isArray(def.params) ? def.params : []).filter(p => p.required).map(p => p.name);
}

function summaryLine(text) {
  const s = String(text || "").replace(/\s+/g, " ").trim();
  const idx = s.indexOf(". ");
  return (idx > 0 ? s.slice(0, idx + 1) : s).slice(0, 240);
}

function listAvailableGroups() {
  const groups = new Map();
  for (const def of MCP_TOOL_DEFINITIONS) {
    let entry = groups.get(def.group);
    if (!entry) {
      entry = {
        id: def.group,
        provider: def.provider,
        tools: 0,
        description: summaryLine(def.description)
      };
      groups.set(def.group, entry);
    }
    entry.tools += 1;
  }
  const workerTools = BUILTIN_TOOLS.filter(t => t.handler === "worker");
  groups.set("worker.data", {
    id: "worker.data",
    provider: "sportsdata-worker",
    tools: workerTools.length,
    description: "Scheduled Pinnacle sharp snapshots and ESPN odds snapshots stored in D1."
  });
  return {
    source: MCP_TOOL_SOURCE,
    groups: Array.from(groups.values()).sort((a, b) => a.id.localeCompare(b.id)),
    toolCount: MCP_TOOL_DEFINITIONS.length + BUILTIN_TOOLS.length
  };
}

function listToolsByCapability(capability) {
  const index = {};
  for (const def of MCP_TOOL_DEFINITIONS) {
    for (const cap of Array.isArray(def.capabilities) ? def.capabilities : []) {
      if (!index[cap]) index[cap] = [];
      index[cap].push({
        provider: def.provider,
        tool: def.name,
        group: def.group,
        summary: summaryLine(def.description),
        args_required: requiredArgsFor(def)
      });
    }
  }
  if (capability !== undefined && capability !== null && String(capability).trim() !== "") {
    const slug = String(capability).trim();
    return { capability: slug, tools: index[slug] || [] };
  }
  const sorted = {};
  for (const key of Object.keys(index).sort()) sorted[key] = index[key];
  return { capabilities: sorted };
}

/* ── Argument + URL helpers for provider tools ──────────────────────── */

function checkEnum(param, value) {
  if (Array.isArray(param.enum) && param.enum.length) {
    const text = String(value);
    if (!param.enum.map(String).includes(text)) {
      throw invalidParams(`Parameter ${param.name} must be one of: ${param.enum.join(", ")}`);
    }
  }
}

function hasValue(value) {
  return value !== undefined && value !== null && String(value).trim() !== "";
}

function encodeQueryValue(value, type) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value)) {
    return value.map(v => String(v)).join(",");
  }
  if (type === "string_csv" && typeof value === "string") {
    return value.split(",").map(v => v.trim()).filter(Boolean).join(",");
  }
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function substitutePath(template, values) {
  return String(template).replace(/\{([^}]+)\}/g, (_, name) => {
    const value = values[name];
    if (!hasValue(value)) throw invalidParams(`Missing required path parameter: ${name}`);
    return encodeURIComponent(String(value));
  });
}

function resolveBaseUrl(def, env) {
  const provider = MCP_PROVIDERS[def.provider];
  const baseKey = def.base || "default";
  let url = provider?.baseUrls?.[baseKey];
  const envKey = BASE_ENV_OVERRIDES[def.provider]?.[baseKey];
  if (envKey && env?.[envKey]) url = String(env[envKey]);
  if (!url) throw new Error(`No base URL configured for ${def.provider}/${baseKey}`);
  return url.replace(/\/+$/, "");
}

function providerHeaders(def, env) {
  const provider = MCP_PROVIDERS[def.provider];
  const headers = { ...(provider?.headers || {}) };
  if (def.provider === "pinnacle" && env?.PINNACLE_API_KEY) {
    headers["x-api-key"] = String(env.PINNACLE_API_KEY);
  }
  return headers;
}

function buildProviderRequest(def, args, env) {
  const base = resolveBaseUrl(def, env);
  if (def.dispatcher) {
    const operation = String(args.operation || "").trim();
    const ops = Array.isArray(def.operations) ? def.operations : [];
    const op = ops.find(o => o.name === operation);
    if (!op) throw invalidParams(`Unknown operation "${operation}". Valid operations: ${ops.map(o => o.name).join(", ")}`);
    const pathInput = isPlainObject(args.path_params) ? args.path_params : {};
    const queryInput = isPlainObject(args.query_params) ? args.query_params : {};
    const pathValues = { ...(op.pathDefaults || {}), ...pathInput };
    const pathname = substitutePath(op.path, pathValues);
    const query = { ...(op.queryDefaults || {}), ...queryInput };
    const url = new URL(base + pathname);
    for (const [key, value] of Object.entries(query)) {
      const encoded = encodeQueryValue(value);
      if (encoded !== null && encoded !== "") url.searchParams.set(key, encoded);
    }
    return { url, op };
  }
  const pathValues = {};
  const queryValues = {};
  for (const param of Array.isArray(def.params) ? def.params : []) {
    const raw = args[param.name];
    if (param.in === "path") {
      if (hasValue(raw)) {
        checkEnum(param, raw);
        pathValues[param.name] = raw;
      } else if (param.default !== undefined) {
        pathValues[param.name] = param.default;
      } else if (param.required) {
        throw invalidParams(`Missing required parameter: ${param.name}`);
      }
    } else {
      if (hasValue(raw)) {
        checkEnum(param, raw);
        queryValues[param.name] = encodeQueryValue(raw, param.type);
      } else if (param.default !== undefined) {
        queryValues[param.name] = encodeQueryValue(param.default, param.type);
      } else if (param.required) {
        throw invalidParams(`Missing required parameter: ${param.name}`);
      }
    }
  }
  const pathname = substitutePath(def.path, pathValues);
  const url = new URL(base + pathname);
  for (const [key, value] of Object.entries(queryValues)) {
    if (value !== null && value !== undefined && value !== "") url.searchParams.set(key, value);
  }
  return { url, op: null };
}

async function callProviderTool(def, args, deps = {}) {
  const env = deps.env || {};
  const { url } = buildProviderRequest(def, args, env);
  const fetchImpl = deps.fetchImpl || (typeof fetch === "function" ? fetch : null);
  if (!fetchImpl) throw new Error("fetch is unavailable");
  const timeoutMs = clampInt(env.PROVIDER_TIMEOUT_MS, 2000, 30000, 15000);
  return fetchJson(fetchImpl, url.toString(), {
    headers: providerHeaders(def, env),
    timeoutMs
  });
}

/* ── Worker data tools ──────────────────────────────────────────────── */

function requireEventKey(args) {
  const eventKey = String(args.eventKey || "").trim();
  if (!eventKey) throw invalidParams("Missing required parameter: eventKey");
  return eventKey;
}

async function callWorkerTool(name, args, deps = {}) {
  const store = resolveStore(deps);
  if (!store) throw new Error("Worker store is unavailable");
  const nowMs = resolveNow(deps);
  const env = deps.env || {};
  if (name === "collector_health") {
    const lastRun = await store.getLatestRun();
    return {
      ok: true,
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      generatedAt: new Date(nowMs).toISOString(),
      storage: store.kind,
      durable: store.kind === "d1",
      lastRun,
      providers: {
        pinnacle: {
          source: "sportsdata-mcp Pinnacle Arcadia port",
          baseUrl: env.PINNACLE_BASE_URL || MCP_PROVIDERS.pinnacle.baseUrls.default
        },
        espn: {
          leagues: parseEspnLeagues(env.ESPN_LEAGUES).map(l => `${l.sport}/${l.league}`)
        }
      },
      mcp: {
        endpoint: MCP_ENDPOINT,
        transport: "streamable-http",
        server: MCP_SERVER_INFO,
        tools: MCP_TOOL_DEFINITIONS.length + BUILTIN_TOOLS.length,
        source: MCP_TOOL_SOURCE
      },
      sbrProxy: {
        endpoints: ["POST /", `POST ${SBR_PROXY_PATH}`],
        configured: isSbrProxyConfigured(env),
        requires: ["SBR_PROXY_TOKEN", "ALLOWED_ORIGINS"]
      }
    };
  }
  if (name === "sharp_feed") {
    const sinceMs = parseSinceArg(args.since, nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
    const limit = clampInt(args.limit, 1, 500, 200);
    const sport = String(args.sport || "").trim().toLowerCase();
    const provider = String(args.provider || "").trim();
    const rows = typeof store.getSharpFeedRows === "function"
      ? await store.getSharpFeedRows({ sinceMs, sport, provider, limit, nowMs })
      : null;
    const events = rows
      ? buildSharpFeedFromRows(rows, { nowMs, sinceMs, sport, provider, limit })
      : buildSharpFeed(await store.getSharpSnapshots({ sinceMs, provider: provider || undefined, limit: 5000 }), { nowMs, sinceMs, sport, provider, limit });
    return {
      schema: "sports-sharp-feed-v1",
      generatedAt: new Date(nowMs).toISOString(),
      source: "sportsdata-worker (sportsdata-mcp Pinnacle Arcadia port)",
      fallback: false,
      count: events.length,
      events
    };
  }
  if (name === "sharp_history") {
    const eventKey = requireEventKey(args);
    const sinceMs = parseSinceArg(args.since, nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
    const limit = clampInt(args.limit, 1, 500, 200);
    const provider = String(args.provider || "").trim();
    const snapshots = await store.getSharpSnapshots({ sinceMs, eventKey, provider: provider || undefined, limit });
    return {
      schema: "sports-sharp-history-v1",
      generatedAt: new Date(nowMs).toISOString(),
      eventKey,
      count: snapshots.length,
      snapshots
    };
  }
  if (name === "odds_snapshots") {
    const sinceMs = parseSinceArg(args.since, nowMs - DEFAULT_FEED_LOOKBACK_DAYS * 86400000);
    const limit = clampInt(args.limit, 1, 500, 200);
    const sport = String(args.sport || "").trim().toLowerCase();
    const eventKey = String(args.eventKey || "").trim();
    const rows = typeof store.getOddsFeedRows === "function"
      ? await store.getOddsFeedRows({ sinceMs, eventKey: eventKey || undefined, sport, limit, nowMs })
      : null;
    const events = rows
      ? buildOddsFeedFromRows(rows, { nowMs, sinceMs, sport, eventKey, limit })
      : buildOddsFeed(await store.getOddsSnapshots({ sinceMs, eventKey: eventKey || undefined, limit: 5000 }), { nowMs, sinceMs, sport, eventKey, limit });
    return {
      schema: "sports-odds-collector-v1",
      generatedAt: new Date(nowMs).toISOString(),
      source: "sportsdata-worker scheduled ESPN odds collector",
      count: events.length,
      events
    };
  }
  throw invalidParams(`Unknown tool: ${name}`);
}

/**
 * Execute one MCP tool. Throws McpError(-32602) for invalid params/unknown tool.
 */
export async function callMcpTool(name, args = {}, deps = {}) {
  const toolName = String(name || "").trim();
  if (!toolName) throw invalidParams("Tool name is required");
  const toolArgs = args === undefined || args === null ? {} : args;
  if (!isPlainObject(toolArgs)) throw invalidParams("Tool arguments must be an object");

  if (toolName === "list_available_groups") return listAvailableGroups();
  if (toolName === "list_tools_by_capability") return listToolsByCapability(toolArgs.capability);
  if (toolName === "collector_health" || toolName === "sharp_feed" || toolName === "sharp_history" || toolName === "odds_snapshots") {
    return callWorkerTool(toolName, toolArgs, deps);
  }
  const def = TOOL_BY_NAME.get(toolName);
  if (!def) throw invalidParams(`Unknown tool: ${toolName}`);
  return callProviderTool(def, toolArgs, deps);
}

/* ── JSON-RPC / MCP transport ───────────────────────────────────────── */

function mcpJsonResponse(body, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...MCP_CORS_HEADERS,
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders
    }
  });
}

function jsonRpcError(id, code, message) {
  return {
    jsonrpc: "2.0",
    id: id === undefined ? null : id,
    error: { code, message: String(message || "Error") }
  };
}

function jsonRpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function toolContent(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  const result = { content: [{ type: "text", text }] };
  if (isPlainObject(value)) result.structuredContent = value;
  return result;
}

function toolFailure(message) {
  return { content: [{ type: "text", text: String(message) }], isError: true };
}

async function handleToolCall(msg, env, deps) {
  const id = msg.id;
  const params = isPlainObject(msg.params) ? msg.params : {};
  const name = typeof params.name === "string" ? params.name.trim() : "";
  if (!name) return jsonRpcError(id, -32602, "Invalid params: tools/call requires a tool name.");
  if (params.arguments !== undefined && params.arguments !== null && !isPlainObject(params.arguments)) {
    return jsonRpcError(id, -32602, "Invalid params: tools/call arguments must be an object.");
  }
  try {
    const value = await callMcpTool(name, params.arguments || {}, { ...deps, env });
    return jsonRpcResult(id, toolContent(value));
  } catch (err) {
    if (err && err.code === -32602) {
      return jsonRpcError(id, -32602, `Invalid params: ${err.message}`);
    }
    const message = err && err.message ? err.message : String(err);
    return jsonRpcResult(id, toolFailure(`Tool ${name} failed: ${message}`));
  }
}

async function processMcpMessage(msg, env, deps) {
  if (!isPlainObject(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    const id = isPlainObject(msg) && msg.id !== undefined ? msg.id : null;
    return jsonRpcError(id, -32600, "Invalid Request");
  }
  const hasId = msg.id !== undefined && msg.id !== null;
  // Notifications (for example notifications/initialized) get no JSON-RPC response.
  if (!hasId) return null;
  const id = msg.id;
  const params = isPlainObject(msg.params) ? msg.params : {};

  if (msg.method === "initialize") {
    return jsonRpcResult(id, {
      protocolVersion: selectProtocolVersion(params.protocolVersion),
      capabilities: { tools: { listChanged: false } },
      serverInfo: { ...MCP_SERVER_INFO },
      instructions: MCP_INSTRUCTIONS
    });
  }
  if (msg.method === "ping") return jsonRpcResult(id, {});
  if (msg.method === "tools/list") return jsonRpcResult(id, { tools: listMcpTools() });
  if (msg.method === "tools/call") return handleToolCall(msg, env, deps);
  if (msg.method === "resources/list") return jsonRpcResult(id, { resources: [] });
  if (msg.method === "prompts/list") return jsonRpcResult(id, { prompts: [] });
  return jsonRpcError(id, -32601, `Method not found: ${msg.method}`);
}

/**
 * Handle a Streamable HTTP MCP request.
 * @param {Request} request
 * @param {any} env
 * @param {any} deps
 */
export async function handleMcpRequest(request, env = {}, deps = {}) {
  const method = String(request.method || "GET").toUpperCase();
  if (method === "OPTIONS") {
    return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
  }
  if (method === "GET") {
    return mcpJsonResponse(
      jsonRpcError(null, -32000, "Method not allowed. Use POST for Streamable HTTP MCP."),
      405,
      { allow: "POST, DELETE, OPTIONS" }
    );
  }
  if (method === "DELETE") {
    return new Response(null, { status: 204, headers: MCP_CORS_HEADERS });
  }
  if (method !== "POST") {
    return mcpJsonResponse(
      jsonRpcError(null, -32000, "Method not allowed. Use POST for Streamable HTTP MCP."),
      405,
      { allow: "POST, DELETE, OPTIONS" }
    );
  }

  let text;
  try {
    text = await request.text();
  } catch (_) {
    return mcpJsonResponse(jsonRpcError(null, -32700, "Parse error: could not read request body."), 400);
  }
  if (text.length > MCP_MAX_BODY_CHARS) {
    return mcpJsonResponse(jsonRpcError(null, -32600, "Request body is too large."), 413);
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch (_) {
    return mcpJsonResponse(jsonRpcError(null, -32700, "Parse error: request body must be valid JSON."), 400);
  }

  const runDeps = { ...deps, env };
  if (Array.isArray(payload)) {
    if (!payload.length) {
      return mcpJsonResponse(jsonRpcError(null, -32600, "Invalid Request: empty batch."), 400);
    }
    const responses = [];
    for (const msg of payload) {
      const response = await processMcpMessage(msg, env, runDeps);
      if (response) responses.push(response);
    }
    if (!responses.length) return new Response(null, { status: 202, headers: MCP_CORS_HEADERS });
    return mcpJsonResponse(responses, 200);
  }

  const response = await processMcpMessage(payload, env, runDeps);
  if (!response) return new Response(null, { status: 202, headers: MCP_CORS_HEADERS });
  return mcpJsonResponse(response, 200);
}

export { McpError };
