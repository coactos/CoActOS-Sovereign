/**
 * The Model Context Protocol over HTTP, as far as a server that only offers tools needs it.
 * Each request stands alone: there are no sessions and nothing is streamed. It speaks the
 * 2026-07-28 edition, and the editions before it that open with `initialize`, which most
 * clients still use. This file knows the protocol only; what the tools are and who may use
 * them is in agent-tools.ts.
 */
import { VERSION } from '@coactos/client-core/version';

export const MCP_VERSION = '2026-07-28';
/** Editions that begin with `initialize`, newest first. */
const EARLIER = ['2025-11-25', '2025-06-18', '2025-03-26'];
const META = 'io.modelcontextprotocol/';
const SERVER = { name: 'coactos', title: 'CoActOS', version: VERSION };
const LIST_TTL_MS = 300_000;

export interface ToolInfo {
  name: string; title: string; description: string; inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}
export interface ToolOutcome { result: Record<string, unknown>; isError: boolean }
export interface McpTools {
  instructions: string;
  list(): ToolInfo[];
  /** Null: there is no such tool. */
  call(name: string, args: unknown): Promise<ToolOutcome | null>;
}
type Headers = Record<string, string | string[] | undefined>;
/** `body` undefined: an empty answer. */
export interface McpAnswer { status: number; body?: Record<string, unknown> }

export const mcpError = (id: unknown, code: number, message: string, data?: unknown): Record<string, unknown> =>
  ({ jsonrpc: '2.0', ...(isId(id) ? { id } : {}), error: { code, message, ...(data === undefined ? {} : { data }) } });

const isId = (v: unknown): v is string | number => typeof v === 'string' || typeof v === 'number';
const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A header value, which clients encode when it is not plain ASCII. */
function header(headers: Headers, name: string): string | undefined {
  const v = headers[name];
  if (typeof v !== 'string') return undefined;
  const coded = /^=\?base64\?(.*)\?=$/.exec(v);
  return coded ? Buffer.from(coded[1], 'base64').toString('utf8') : v;
}

export async function answerMcp(body: unknown, headers: Headers, tools: McpTools): Promise<McpAnswer> {
  if (!isObject(body) || body.jsonrpc !== '2.0' || typeof body.method !== 'string') return { status: 400, body: mcpError(null, -32600, 'Send one JSON-RPC 2.0 request.') };
  const { id, method } = body;
  if (id === undefined) return { status: 202 }; // a notification: there is nothing here to tell
  if (!isId(id)) return { status: 400, body: mcpError(null, -32600, 'The request id must be a string or a number.') };
  const params = isObject(body.params) ? body.params : {};
  const meta = isObject(params._meta) ? params._meta : {};
  const inHeader = header(headers, 'mcp-protocol-version');
  const asked = meta[`${META}protocolVersion`];
  const refuse = (code: number, message: string, data?: unknown): McpAnswer => ({ status: 400, body: mcpError(id, code, message, data) });

  const modern = asked !== undefined || inHeader === MCP_VERSION;
  if (modern) {
    if (typeof asked !== 'string') return refuse(-32602, `params._meta must hold ${META}protocolVersion.`);
    const mismatch = (name: string, got: string | undefined, want: unknown) => (got === want ? null
      : `Header mismatch: ${name} header value '${got ?? ''}' does not match body value '${String(want)}'`);
    const wrong = mismatch('MCP-Protocol-Version', inHeader, asked) ?? mismatch('Mcp-Method', header(headers, 'mcp-method'), method)
      ?? (method === 'tools/call' ? mismatch('Mcp-Name', header(headers, 'mcp-name'), params.name) : null);
    if (wrong) return refuse(-32020, wrong);
    if (asked !== MCP_VERSION) return unsupported(asked);
    if (!isObject(meta[`${META}clientCapabilities`])) return refuse(-32602, `params._meta must hold ${META}clientCapabilities.`);
  } else if (method !== 'initialize' && inHeader !== undefined && !EARLIER.includes(inHeader)) {
    return unsupported(inHeader);
  }
  function unsupported(requested: string): McpAnswer {
    return refuse(-32022, 'Unsupported protocol version', { supported: [MCP_VERSION, ...EARLIER], requested });
  }

  const ok = (result: Record<string, unknown>): McpAnswer => ({
    status: 200, body: { jsonrpc: '2.0', id, result: modern ? { resultType: 'complete', ...result, _meta: { [`${META}serverInfo`]: SERVER } } : result },
  });
  const cached = (scope: string) => (modern ? { ttlMs: LIST_TTL_MS, cacheScope: scope } : {});

  if (modern && method === 'server/discover') {
    return ok({ supportedVersions: [MCP_VERSION, ...EARLIER], capabilities: { tools: {} }, instructions: tools.instructions, ...cached('private') });
  }
  if (!modern && method === 'initialize') {
    const version = EARLIER.includes(params.protocolVersion) ? params.protocolVersion : EARLIER[0];
    return ok({ protocolVersion: version, capabilities: { tools: {} }, serverInfo: SERVER, instructions: tools.instructions });
  }
  if (!modern && method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: tools.list(), ...cached('private') });
  if (method === 'tools/call') {
    const out = typeof params.name === 'string' ? await tools.call(params.name, params.arguments) : null;
    if (!out) return { status: 200, body: mcpError(id, -32602, `Unknown tool: ${String(params.name)}`) };
    return ok({ content: [{ type: 'text', text: JSON.stringify(out.result) }], structuredContent: out.result, isError: out.isError });
  }
  return { status: modern ? 404 : 200, body: mcpError(id, -32601, 'Method not found') };
}
