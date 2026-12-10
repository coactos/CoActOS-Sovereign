/** Documents (D-34): group documents co-edited by members, personal ones private, with an activity log. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let grace: Dev;
let eve: Dev;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;

before(async () => {
  inst = await startInstance('docs.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Docs Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  eve = await deviceWithVta('Eve');
  await eve.client.useLink(inv.joinUrl, 'Eve');
});
after(async () => { await inst.close(); });

test('a group document is co-edited by its members and carries an activity log', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Launch', kind: 'project' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);

  await assert.rejects(api().documents(await tok(eve), circle.id), (e) => status(e) === 403, 'non-members cannot read group documents');

  const { document } = await api().createDocument(await tok(ada), circle.id, {
    title: 'Charter', content: 'Our **purpose** is clear.', docType: 'guideline', tags: ['governance', 'charter'],
  });
  assert.equal(document.circleId, circle.id);
  assert.equal(document.docType, 'guideline');
  assert.deepEqual(document.tags, ['governance', 'charter']);
  assert.equal(document.version, 1);

  // A co-member edits it: the version bumps and both events are recorded.
  const { document: updated } = await api().updateDocument(await tok(grace), document.id, { content: 'Our **purpose** is clear and shared.' }, circle.id);
  assert.equal(updated.version, 2);
  assert.match(updated.content, /clear and shared/);

  const { events } = await api().documentEvents(await tok(grace), document.id, circle.id);
  assert.equal(events.length, 2);
  assert.equal(events[0].kind, 'updated');
  assert.equal(events[1].kind, 'created');
  assert.ok(events[0].actorDisplayName);
});

test('personal documents are private to their creator and separate from groups', async () => {
  const { document } = await api().createDocument(await tok(ada), undefined, { title: 'My notes', content: 'private', docType: 'note' });
  assert.equal(document.circleId, null);

  // The owner sees it; another member does not.
  const mine = await api().documents(await tok(ada));
  assert.ok(mine.documents.some((d) => d.id === document.id));
  await assert.rejects(api().document(await tok(grace), document.id), (e) => status(e) === 403);
  assert.equal((await api().documents(await tok(grace))).documents.length, 0);
});