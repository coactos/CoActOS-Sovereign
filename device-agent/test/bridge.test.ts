/**
 * The UI <-> device-agent bridge (S3): the typed contract the WebView UI uses.
 * Proves dispatch + error handling over the TrustStack.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDeviceAgent } from '../src/index.js';
import { handleAgentRequest } from '../src/bridge.js';

test('the bridge dispatches identity / oobi / credentials ops (and errors)', async () => {
  const home = mkdtempSync(join(tmpdir(), 'coactos-bridge-'));
  const stack = await openDeviceAgent({ home, name: 'device', passphrase: 'correct horse battery staple' });
  try {
    const id = await handleAgentRequest(stack, { id: '1', op: 'identity.current' });
    assert.ok(id.ok);
    assert.ok((id as { result: { did?: string } }).result.did?.startsWith('did:scid:vh'), 'identity.current returns the VTA');

    const oobi = await handleAgentRequest(stack, { id: '2', op: 'identity.oobi' });
    assert.ok(oobi.ok);
    assert.equal(typeof (oobi as { result: { oobi?: string } }).result.oobi, 'string');

    const creds = await handleAgentRequest(stack, { id: '3', op: 'credentials.list' });
    assert.ok(creds.ok);
    assert.ok(Array.isArray((creds as { result: unknown[] }).result));

    const rels = await handleAgentRequest(stack, { id: '5', op: 'relationships.list' });
    assert.ok(rels.ok && Array.isArray((rels as { result: unknown[] }).result), 'relationships.list returns an array');
    const graph = await handleAgentRequest(stack, { id: '6', op: 'relationships.graph' });
    assert.ok(graph.ok, 'relationships.graph returns a result');
    const communities = await handleAgentRequest(stack, { id: '7', op: 'communities.list' });
    assert.ok(communities.ok && Array.isArray((communities as { result: unknown[] }).result), 'communities.list returns an array');

    const bad = await handleAgentRequest(stack, { id: '4', op: 'nope' as never });
    assert.equal(bad.ok, false, 'unknown ops return an error, not a throw');
  } finally {
    await stack.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
