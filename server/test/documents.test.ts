/** Documents (D-34): group documents co-edited by members, earlier personal ones private and read only, with an activity log. */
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

test('a personal document from an earlier app is private to its creator; the server takes no new ones and no changes', async () => {
  const me = await api().me(await tok(ada));
  await inst.env.db.query("INSERT INTO app.documents (id, title, content, created_by) VALUES ('mine', 'My notes', 'private', $1)", [me.identityUuid]);
  await inst.env.db.query("INSERT INTO app.document_events (document_id, actor, kind, note) VALUES ('mine', $1, 'created', 'Created a personal document.')", [me.identityUuid]);
  const document = { id: 'mine' };
  for (const [method, path] of [['POST', ''], ['PATCH', '/mine']]) {
    const r = await fetch(`${inst.url}/api/v1/me/documents${path}`, {
      method, headers: { authorization: `Bearer ${await tok(ada)}`, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Changed', content: 'x' }),
    });
    assert.equal(r.status, 410, method);
  }
  assert.equal((await api().document(await tok(ada), 'mine')).document.content, 'private');
  assert.equal((await api().documentEvents(await tok(ada), 'mine')).events.length, 1);
  await assert.rejects(api().documentEvents(await tok(grace), 'mine'), (e) => status(e) === 403);
  await assert.rejects(api().deleteDocument(await tok(grace), 'mine'), (e) => status(e) === 403);

  // The owner sees it; another member does not.
  const mine = await api().documents(await tok(ada));
  assert.ok(mine.documents.some((d) => d.id === document.id));
  await assert.rejects(api().document(await tok(grace), document.id), (e) => status(e) === 403);
  assert.equal((await api().documents(await tok(grace))).documents.length, 0);
  assert.equal((await fetch(`${inst.url}/api/v1/me/documents`)).status, 401);
});