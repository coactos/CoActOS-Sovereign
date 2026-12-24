/** Organization-level reach: the member directory, and Personal Space assets staying off the server. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let grace: Dev;
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);

before(async () => {
  inst = await startInstance('orglevel.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(inv.joinUrl, 'Grace');
});
after(async () => { await inst.close(); });

test('the directory is for members, and says who they are, who is an admin, and what each one chose to show', async () => {
  const { members } = await api().members(await tok(grace));
  assert.deepEqual(members.map((m) => [m.displayName, m.isOrgAdmin]), [['Ada', true], ['Grace', false]]);
  for (const m of members) assert.deepEqual(Object.keys(m).sort(), ['did', 'displayName', 'icon', 'isOrgAdmin', 'joinedAt', 'profile', 'skills']);

  for (const headers of [{}, { authorization: 'Bearer not-a-token' }] as Array<Record<string, string>>) {
    for (const path of ['/api/v1/org/members', `/api/v1/org/members/${encodeURIComponent(ada.did)}`]) {
      assert.equal((await fetch(inst.url + path, { headers })).status, 401, path);
    }
  }
});

test('the server takes no Personal Space assets, and keeps earlier copies for their owner only', async () => {
  const me = await api().me(await tok(ada));
  await inst.env.db.query(
    `INSERT INTO app.personal_assets (id, identity_uuid, kind, name, content_ref, binding, status, version) VALUES ('old', $1, 'external', 'Recipe', 'https://example.com/r', 'reference', 'active', 1)`,
    [me.identityUuid]);
  for (const method of ['PUT', 'POST']) {
    const r = await fetch(`${inst.url}/api/v1/me/assets`, {
      method, headers: { authorization: `Bearer ${await tok(ada)}`, 'content-type': 'application/json' }, body: JSON.stringify({ assets: [], name: 'x', contentRef: 'y' }),
    });
    assert.equal(r.status, 410, method);
  }
  assert.deepEqual((await api().myAssets(await tok(ada))).assets.map((a) => a.name), ['Recipe']);
  assert.deepEqual((await api().myAssets(await tok(grace))).assets, []);
});
