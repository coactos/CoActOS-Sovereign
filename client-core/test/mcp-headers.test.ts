import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mcpHeaders } from '../src/agent-client.ts';

test('the headers repeat what the message says', () => {
  const h = mcpHeaders({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'my_roles', _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } });
  assert.deepEqual([h['mcp-protocol-version'], h['mcp-method'], h['mcp-name']], ['2026-07-28', 'tools/call', 'my_roles']);
});

test('earlier editions: the version agreed on, and none before that', () => {
  assert.equal(mcpHeaders({ method: 'tools/list' }, '2025-06-18')['mcp-protocol-version'], '2025-06-18');
  assert.equal('mcp-protocol-version' in mcpHeaders({ method: 'initialize' }), false);
});

test('a name that is not plain text is encoded, and cannot add a header', () => {
  const h = mcpHeaders({ method: 'tools/call', params: { name: 'né\r\nx: y' } });
  assert.match(h['mcp-name'], /^=\?base64\?[\w+/=]+\?=$/);
});
