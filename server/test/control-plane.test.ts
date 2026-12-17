/** The instance reports its claim and usage digest to the hosting control plane. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';
import { computeUsageDigest } from '../src/control/control-plane.ts';

let inst: RunningInstance;
const claimed: Array<{ domain: string; vtnDid: string }> = [];

before(async () => {
  inst = await startInstance('org.example.com', {
    onClaimed: (info) => { claimed.push(info); },
  });
  const ada = await deviceWithVta('Ada Lovelace');
  const link = await inst.setupLink('Acme Co-op');
  await ada.client.useLink(link, 'Ada Lovelace');
});

after(async () => { await inst.close(); });

test('the claim hook fires with the org DID', () => {
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0].domain, 'org.example.com');
  assert.ok(claimed[0].vtnDid.startsWith('did:peer:4'));
});

test('usage digest reports members and admins', async () => {
  const digest = await computeUsageDigest(inst.env.db);
  assert.deepEqual(digest, { memberCount: 1, adminCount: 1 });
});