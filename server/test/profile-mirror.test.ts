/** Profile mirror (P4 parity): the device pushes profiles/claims/names; a linked browser reads them. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);

before(async () => {
  inst = await startInstance('profile.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Profile Co-op'), 'Ada');
});
after(async () => { await inst.close(); });

test('the profile mirror round-trips and stays empty until the device pushes', async () => {
  const empty = await api().myProfile(await tok(ada));
  assert.equal(empty.profile.did, ada.did);
  assert.deepEqual(empty.profile.profiles, []);

  const profiles = [{ uuid: 'p1', label: 'Public', purpose: null, visibility: 'public', isDefault: true, claims: [{ uuid: 'c1', claimKey: 'role', claimValue: 'facilitator', disclosure: 'public' }] }];
  const names = [{ name: 'ada', namespace: 'coactos' }];
  const set = await api().setMyProfile(await tok(ada), { profiles, names });
  assert.equal(set.profile.profiles.length, 1);
  assert.equal(set.profile.profiles[0].claims[0].claimValue, 'facilitator');
  assert.equal(set.profile.names[0].name, 'ada');

  const read = await api().myProfile(await tok(ada));
  assert.equal(read.profile.displayName, 'Ada');
  assert.equal(read.profile.profiles[0].isDefault, true);
});