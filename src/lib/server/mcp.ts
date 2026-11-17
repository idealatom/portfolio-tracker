import { readBoundedText } from './http.ts';

/**
 * A minimal Model Context Protocol server over Streamable HTTP, serving tools only.
 *
 * It speaks both eras of the protocol on one endpoint: modern requests (2026-07-28) carry their version in `_meta` and
 * are served statelessly; legacy clients (2025-03-26 through 2025-11-25) open with `initialize`. No sessions are kept
 * in either era, and every response is a single JSON body, so the endpoint keeps no state between requests.
 */

export const MODERN_VERSIONS = ['2026-07-28'];
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];
const SUPPORTED_VERSIONS = [...MODERN_VERSIONS, ...LEGACY_VERSIONS];
const MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean };
  run: (args: Record<string, unknown>) => Promise<Record<string, unknown>>;
}

export interface McpServer {
  info: { name: string; title?: string; version: string };
  instructions: string;
  tools: McpTool[];
  /** Turns a failure thrown by a tool into the message the agent reads. */
  describeError: (error: unknown) => string;
  /** Why a tool that is not listed cannot be called, when there is a better reason than that it does not exist. */
  unavailable?: (name: string) => string | undefined;
}

type Message = { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
type Reply = { status: number; body?: unknown };

const corsHeaders = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-method, mcp-name, mcp-session-id, last-event-id',
  'access-control-expose-headers': 'www-authenticate'
};

export function mcpResponse(status: number, body?: unknown, extra: Record<string, string> = {}) {
  const headers = { 'cache-control': 'no-store', ...corsHeaders, ...extra };
  return body === undefined ? new Response(null, { status, headers }) : Response.json(body, { status, headers });
}

export function mcpPreflight(request: Request): Response | null {
  if (request.method === 'OPTIONS') return mcpResponse(204);
  // There is no standalone stream (GET) and no session to close (DELETE): both eras accept 405 for these.
  if (request.method !== 'POST') return mcpResponse(405, { jsonrpc: '2.0', error: { code: -32600, message: 'Use POST for MCP requests.' } }, { allow: 'POST, OPTIONS' });
  return null;
}

const error = (id: unknown, code: number, message: string, data?: unknown) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data === undefined ? {} : { data }) } });

/** Decodes the `=?base64?…?=` sentinel form that clients use for header values that are not plain ASCII. */
function headerValue(value: string | null): string | null {
  if (value === null) return null;
  const encoded = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(value);
  if (!encoded) return value;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(encoded[1]), char => char.charCodeAt(0))); }
  catch { return null; }
}

export async function handleMcp(request: Request, server: McpServer): Promise<Response> {
  let parsed: unknown;
  try { parsed = JSON.parse(await readBoundedText(request, MAX_BODY_BYTES)); }
  catch { return mcpResponse(400, error(null, -32700, 'Send a JSON-RPC message smaller than 4 MB.')); }
  // Batches existed only in 2025-03-26; they are answered with legacy semantics.
  if (Array.isArray(parsed)) {
    if (!parsed.length) return mcpResponse(400, error(null, -32600, 'An empty batch is not a valid request.'));
    const replies = await Promise.all(parsed.map(message => legacy(message as Message, server, request)));
    const bodies = replies.filter(reply => reply.body !== undefined).map(reply => reply.body);
    return bodies.length ? mcpResponse(200, bodies) : mcpResponse(202);
  }
  const message = parsed as Message;
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return mcpResponse(400, error(null, -32600, 'Invalid JSON-RPC message.'));
  const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params as Record<string, unknown> : {};
  const meta = params._meta && typeof params._meta === 'object' ? params._meta as Record<string, unknown> : {};
  const version = meta['io.modelcontextprotocol/protocolVersion'];
  const reply = typeof version === 'string' ? await modern(message, params, version, server, request) : await legacy(message, server, request);
  return mcpResponse(reply.status, reply.body);
}

async function modern(message: Message, params: Record<string, unknown>, version: string, server: McpServer, request: Request): Promise<Reply> {
  const { id, method } = message;
  if (typeof method !== 'string') return { status: 400, body: error(id, -32600, 'A request needs a method.') };
  // A notification is acknowledged without a body; this revision defines none for clients to send over HTTP.
  if (id === undefined) return { status: 202 };
  const mismatch = (detail: string): Reply => ({ status: 400, body: error(id, -32020, `Header mismatch: ${detail}`) });
  if (request.headers.get('mcp-protocol-version') !== version) return mismatch('MCP-Protocol-Version must match the protocol version in _meta.');
  if (!MODERN_VERSIONS.includes(version)) return { status: 400, body: error(id, -32022, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested: version }) };
  if (request.headers.get('mcp-method') !== method) return mismatch('Mcp-Method must match the request method.');
  const serverMeta = { 'io.modelcontextprotocol/serverInfo': server.info };
  const result = (value: Record<string, unknown>): Reply => ({ status: 200, body: { jsonrpc: '2.0', id, result: { resultType: 'complete', ...value, _meta: serverMeta } } });
  if (method === 'server/discover') return result({ supportedVersions: SUPPORTED_VERSIONS, capabilities: { tools: {} }, instructions: server.instructions, ttlMs: 300_000, cacheScope: 'private' });
  if (method === 'tools/list') return result({ tools: server.tools.map(describeTool), ttlMs: 300_000, cacheScope: 'private' });
  if (method === 'tools/call') {
    if (headerValue(request.headers.get('mcp-name')) !== params.name) return mismatch('Mcp-Name must match the tool name.');
    const outcome = await callTool(params, server);
    return 'error' in outcome ? { status: 200, body: error(id, -32602, outcome.error) } : result(outcome.result);
  }
  return { status: 404, body: error(id, -32601, `Method not found: ${method}`) };
}

async function legacy(message: Message, server: McpServer, request: Request): Promise<Reply> {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0') return { status: 400, body: error(null, -32600, 'Invalid JSON-RPC message.') };
  const { id, method } = message;
  // Notifications such as notifications/initialized, and responses, need no answer.
  if (id === undefined || typeof method !== 'string') return { status: 202 };
  const header = request.headers.get('mcp-protocol-version');
  if (header !== null && MODERN_VERSIONS.includes(header)) return { status: 400, body: error(id, -32020, 'Header mismatch: requests for this protocol version carry it in params._meta.') };
  if (header !== null && !LEGACY_VERSIONS.includes(header)) return { status: 400, body: error(id, -32600, `Unsupported protocol version ${header}. Supported: ${SUPPORTED_VERSIONS.join(', ')}.`) };
  const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params as Record<string, unknown> : {};
  const result = (value: Record<string, unknown>): Reply => ({ status: 200, body: { jsonrpc: '2.0', id, result: value } });
  if (method === 'initialize') {
    const requested = typeof params.protocolVersion === 'string' ? params.protocolVersion : '';
    return result({ protocolVersion: LEGACY_VERSIONS.includes(requested) ? requested : LEGACY_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: server.info, instructions: server.instructions });
  }
  if (method === 'ping') return result({});
  if (method === 'tools/list') return result({ tools: server.tools.map(describeTool) });
  if (method === 'tools/call') {
    const outcome = await callTool(params, server);
    return 'error' in outcome ? { status: 200, body: error(id, -32602, outcome.error) } : result(outcome.result);
  }
  return { status: 200, body: error(id, -32601, `Method not found: ${method}`) };
}

function describeTool(tool: McpTool) {
  return { name: tool.name, title: tool.title, description: tool.description, inputSchema: tool.inputSchema, annotations: { title: tool.title, ...tool.annotations } };
}

async function callTool(params: Record<string, unknown>, server: McpServer): Promise<{ result: Record<string, unknown> } | { error: string }> {
  const tool = server.tools.find(item => item.name === params.name);
  if (!tool) return { error: server.unavailable?.(String(params.name)) ?? `Unknown tool: ${String(params.name)}. Available tools: ${server.tools.map(item => item.name).join(', ')}.` };
  const args = params.arguments ?? {};
  if (!args || typeof args !== 'object' || Array.isArray(args)) return { error: 'Tool arguments must be a JSON object.' };
  // A misspelled argument would otherwise be ignored and the call would succeed without the intended change.
  const schema = tool.inputSchema as { properties?: Record<string, unknown>; required?: string[]; additionalProperties?: boolean };
  const accepted = Object.keys(schema.properties ?? {});
  const unknown = Object.keys(args).filter(key => !accepted.includes(key));
  const missing = (schema.required ?? []).filter(key => (args as Record<string, unknown>)[key] === undefined);
  const quoted = (keys: string[]) => keys.map(key => `"${key}"`).join(', ');
  const invalid = schema.additionalProperties === false && unknown.length
    ? `${tool.name} does not take ${quoted(unknown)}. Its arguments are: ${accepted.join(', ') || 'none'}.`
    : missing.length ? `${tool.name} needs ${quoted(missing)}.` : null;
  if (invalid) return { result: { content: [{ type: 'text', text: invalid }], isError: true } };
  try {
    const output = await tool.run(args as Record<string, unknown>);
    return { result: { content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output, isError: false } };
  } catch (cause) {
    // Tool failures are results the agent can read and correct, not protocol errors.
    return { result: { content: [{ type: 'text', text: server.describeError(cause) }], isError: true } };
  }
}
