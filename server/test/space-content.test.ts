/** Skills and Assets (D-34): Space-scoped, admin-write, member-read, VTA-keyed. */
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
const status = (e: unknown) => (e as { status?: number }).status;

before(async () => {
  inst = await startInstance('content.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(inv.joinUrl, 'Grace');
});
after(async () => { await inst.close(); });

test('skills: an admin defines them; a member reads and records their own mastery', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Skills', kind: 'team' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);
  const graceUuid = (await inst.env.db.query('SELECT identity_uuid FROM app.members WHERE did = $1', [grace.did])).rows[0].identity_uuid;

  await assert.rejects(api().createSpaceSkill(await tok(grace), circle.id, { name: 'Facilitation' }), (e) => status(e) === 403);

  const created = await api().createSpaceSkill(await tok(ada), circle.id, { name: 'Facilitation', category: 'governance' });
  const skillId = created.skills.find((s) => s.name === 'Facilitation')!.id;

  const after = await api().setSpaceSkillMastery(await tok(grace), circle.id, skillId, graceUuid, 'expert');
  assert.equal(after.skills.find((s) => s.id === skillId)!.members[0].mastery, 'expert');

  const adaUuid = (await inst.env.db.query('SELECT identity_uuid FROM app.members WHERE did = $1', [ada.did])).rows[0].identity_uuid;
  await assert.rejects(api().setSpaceSkillMastery(await tok(grace), circle.id, skillId, adaUuid, 'mid'), (e) => status(e) === 403);
});

test('assets: a Space holds documents as a reference or pinned, with a version chain', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Assets', kind: 'team' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);

  const r1 = await api().createSpaceAsset(await tok(ada), circle.id, { name: 'Charter', kind: 'external', contentRef: 'https://example.com/charter' });
  const a = r1.assets.find((x) => x.name === 'Charter')!;
  assert.equal(a.binding, 'reference');
  assert.equal(a.version, 1);

  const r2 = await api().addSpaceAssetVersion(await tok(ada), circle.id, a.id, { contentDigest: 'sha256:abc123' });
  const a2 = r2.assets.find((x) => x.id === a.id)!;
  assert.equal(a2.binding, 'pinned');
  assert.equal(a2.version, 2);

  await assert.rejects(api().createSpaceAsset(await tok(grace), circle.id, { name: 'x', contentRef: 'https://x' }), (e) => status(e) === 403);
});
