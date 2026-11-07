/**
 * The device agent (S3): prove that opening the embedded-Node agent yields a
 * VTA and the `TrustStack` domains the CoActOS device needs. Runs in Node (the
 * same code the phone's embedded Node runtime executes).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDeviceAgent } from '../src/index.js';

const DOMAINS = ['identity', 'relationships', 'credentials', 'communities', 'profiles', 'contexts', 'delegations'];

test('the device agent creates a VTA and exposes the TrustStack domains', async () => {
  const home = mkdtempSync(join(tmpdir(), 'coactos-agent-'));
  const stack = await openDeviceAgent({ home, name: 'device', passphrase: 'correct horse battery staple' });
  try {
    const me = await stack.identity.current();
    assert.ok(me?.did?.startsWith('did:scid:vh'), `expected a did:scid:vh VTA, got ${me?.did}`);

    const oobi = await stack.relationships.oobi();
    assert.equal(typeof oobi.oobi, 'string', 'agent returns an OOBI for in-person connection');

    for (const d of DOMAINS) assert.ok(d in stack, `missing TrustStack domain: ${d}`);
  } finally {
    await stack.stop();
    rmSync(home, { recursive: true, force: true });
  }
});
