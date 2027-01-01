/** Links and documents shared into a Space: who may add, change and remove them, and the rule that decides it. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { InstanceClient } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let grace: Dev;
let lin: Dev;
let space: string;
let inner: string;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const refused = (code: number, words?: RegExp) => (e: unknown) => (e as { status?: number }).status === code && (!words || words.test((e as Error).message));

before(async () => {
  inst = await startInstance('sharing.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Bookmarkers'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  lin = await deviceWithVta('Lin');
  await lin.client.useLink(inv.joinUrl, 'Lin');
  space = (await api().createCircle(await tok(ada), { name: 'Gardening', kind: 'team' })).circle.id;
  await api().addCircleMember(await tok(ada), space, grace.did);
  await api().addCircleMember(await tok(ada), space, lin.did);
  inner = (await api().createCircle(await tok(grace), { name: 'Seeds', kind: 'project', parentId: space })).circle.id;
});
after(async () => { await inst.close(); });

test('any member shares a link; everyone there sees it and by whom; only its owner’s phone changes it', async () => {
  const shareId = randomUUID();
  const body = { name: 'Seed swap', contentRef: 'https://example.org/swap', shareId };
  const made = await api().createSpaceAsset(await tok(grace), space, body);
  const again = await api().createSpaceAsset(await tok(grace), space, body);
  assert.equal(again.id, made.id, 'sent twice, added once');

  const seen = await api().spaceAssets(await tok(lin), space);
  assert.equal(seen.canAdd, true);
  assert.equal(seen.assets.length, 1);
  const a = seen.assets[0];
  assert.deepEqual([a.addedBy?.displayName, a.shared, a.mine, a.shareId, a.canChange, a.canRemove], ['Grace', true, false, undefined, false, false]);

  await assert.rejects(async () => api().updateSpaceAsset(await tok(lin), space, a.id, { name: 'Mine now' }), refused(403));
  await assert.rejects(async () => api().updateSpaceAsset(await tok(ada), space, a.id, { name: 'Admin’s', shareId }), refused(403));
  await assert.rejects(async () => api().updateSpaceAsset(await tok(grace), space, a.id, { name: 'Without the phone' }), refused(403, /Personal Space/));
  await api().updateSpaceAsset(await tok(grace), space, a.id, { name: 'Seed swap 2027', contentRef: 'https://example.org/2027', contentDigest: null, shareId });
  const after1 = (await api().spaceAssets(await tok(lin), space)).assets[0];
  assert.deepEqual([after1.name, after1.contentRef, after1.version], ['Seed swap 2027', 'https://example.org/2027', 2]);

  await assert.rejects(async () => api().removeSpaceAsset(await tok(lin), space, a.id), refused(403));
  await api().removeSpaceAsset(await tok(ada), space, a.id);
  await assert.rejects(async () => api().updateSpaceAsset(await tok(grace), space, a.id, { name: 'Again', shareId }), refused(404));
  await assert.rejects(async () => api().createSpaceAsset(await tok(grace), space, body), refused(410), 'what an admin removed does not come back by itself');
});

test('a group inside a Space has its own audience', async () => {
  await api().createSpaceAsset(await tok(grace), inner, { name: 'Catalogue', contentRef: 'https://example.org/c', shareId: randomUUID() });
  await assert.rejects(async () => api().spaceAssets(await tok(lin), inner), refused(403));
  await assert.rejects(async () => api().createSpaceAsset(await tok(lin), inner, { name: 'X', contentRef: 'https://example.org', shareId: randomUUID() }), refused(403));
});

test('a shared document is read there and changed only from its owner’s phone', async () => {
  const shareId = randomUUID();
  const { document } = await api().createDocument(await tok(grace), space, { title: 'Watering plan', content: 'Mondays.', shareId });
  assert.equal((await api().createDocument(await tok(grace), space, { title: 'Watering plan', shareId })).document.id, document.id);
  const d = (await api().document(await tok(lin), document.id, space)).document;
  assert.deepEqual([d.shared, d.sharedBy, d.mine, d.canChange, d.canRemove, d.content], [true, 'Grace', false, false, false, 'Mondays.']);
  await assert.rejects(async () => api().updateDocument(await tok(lin), document.id, { content: 'x' }, space), refused(403));
  await assert.rejects(async () => api().updateDocument(await tok(grace), document.id, { content: 'x' }, space), refused(403, /Personal Space/));
  await api().updateDocument(await tok(grace), document.id, { content: 'Tuesdays.', shareId }, space);
  assert.equal((await api().document(await tok(lin), document.id, space)).document.content, 'Tuesdays.');
  // One written in the Space stays everyone's.
  const ours = (await api().createDocument(await tok(lin), space, { title: 'Ours', content: 'a' })).document;
  assert.equal(ours.canChange, true);
  await api().updateDocument(await tok(grace), ours.id, { content: 'b' }, space);
  await assert.rejects(async () => api().deleteDocument(await tok(lin), document.id, space), refused(403));
  await api().deleteDocument(await tok(grace), document.id, space);
});

test('a Space can keep adding to its admins; reading and taking back stay open', async () => {
  const shareId = randomUUID();
  const { id } = await api().createSpaceAsset(await tok(grace), space, { name: 'Before', contentRef: 'https://example.org/b', shareId });
  const ours = (await api().createDocument(await tok(lin), space, { title: 'Before', content: 'a' })).document;
  await api().setRule(await tok(ada), space, 'content.share', { actor_is_group_admin: true });
  await assert.rejects(async () => api().createSpaceAsset(await tok(grace), space, { name: 'N', contentRef: 'https://example.org' }), refused(403, /share links and documents/i));
  await assert.rejects(async () => api().createDocument(await tok(grace), space, { title: 'N' }), refused(403));
  await assert.rejects(async () => api().updateDocument(await tok(lin), ours.id, { content: 'b' }, space), refused(403));
  const list = await api().spaceAssets(await tok(grace), space);
  assert.equal(list.canAdd, false);
  assert.ok(list.assets.some((a) => a.id === id && a.canRemove));
  await api().removeSpaceAsset(await tok(grace), space, id!);
  // What is inside follows, until it sets its own.
  await assert.rejects(async () => api().createDocument(await tok(ada), inner, { title: 'N' }), refused(403));
  await api().createDocument(await tok(grace), inner, { title: 'Its admin may' });
  await api().setRule(await tok(ada), space, 'content.share', null);
});

test('nothing is shared into a part that is switched off', async () => {
  await api().setSpaceModules(await tok(ada), space, [{ module: 'assets', enabled: false }]);
  await assert.rejects(async () => api().createSpaceAsset(await tok(grace), space, { name: 'N', contentRef: 'https://example.org', shareId: randomUUID() }), refused(409));
  await api().setSpaceModules(await tok(ada), space, [{ module: 'assets', enabled: true }]);
});
