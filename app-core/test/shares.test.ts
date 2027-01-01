/** Which Spaces have a copy of a link or document, and whether that copy is right. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore } from '../src/index.ts';

const open = () => AppStore.open(new SqliteDataSource(':memory:'));
const ORG = 'https://marks.example.com';
const at = (groupId: string, org = ORG) => ({ org, groupId, groupName: `Group ${groupId}` });
const statuses = async (s: AppStore) => (await s.listShares()).map((x) => x.status);

test('a link’s copy is waiting, then shared, then behind when its name or address changes', async () => {
  const s = await open();
  const a = await s.createAsset({ kind: 'external', name: 'Seeds', contentRef: 'https://example.org/1' });
  const before = JSON.stringify(await s.contentMark());
  const share = await s.addShare({ kind: 'link', itemUuid: a.uuid, ...at('g1', `${ORG}/`) });
  assert.notEqual(JSON.stringify(await s.contentMark()), before, 'a backup should hold it');
  assert.equal(share.status, 'waiting');
  assert.notEqual(share.id, a.uuid, 'the organization never gets the link’s own id');
  assert.equal((await s.addShare({ kind: 'link', itemUuid: a.uuid, ...at('g1') })).id, share.id, 'once per place');
  const c = await s.shareContent(share.id);
  assert.equal(c.kind === 'link' && c.link.contentRef, 'https://example.org/1');
  await s.recordShare(share.id, { remoteId: 'r1', mark: c.mark });
  assert.deepEqual(await statuses(s), ['shared']);
  await s.renameAsset(a.uuid, 'Seed swap');
  assert.deepEqual(await statuses(s), ['changed']);
  await s.recordShare(share.id, { remoteId: 'r1', mark: (await s.shareContent(share.id)).mark });
  await s.addAssetVersion(a.uuid, { contentRef: 'https://example.org/2' });
  assert.deepEqual(await statuses(s), ['changed']);
});

test('taking back waits for the organization, and removing the original takes back every copy', async () => {
  const s = await open();
  const d = await s.createDocument({ title: 'Plan', content: 'x' });
  const one = await s.addShare({ kind: 'document', itemUuid: d.uuid, ...at('g1') });
  await s.addShare({ kind: 'document', itemUuid: d.uuid, ...at('g2') });
  await s.takeBackShare(one.id);
  await assert.rejects(s.addShare({ kind: 'document', itemUuid: d.uuid, ...at('g1') }), /still being taken back/);
  await s.recordShare(one.id, 'gone');
  await s.removeDocument(d.uuid);
  assert.deepEqual(await statuses(s), ['removing']);
  await s.forgetShares(ORG);
  assert.deepEqual(await statuses(s), []);
  await assert.rejects(s.addShare({ kind: 'document', itemUuid: d.uuid, ...at('g1') }), /not on this phone/);
});

test('what someone there removed stays removed until it is shared again', async () => {
  const s = await open();
  const a = await s.createAsset({ kind: 'external', name: 'Seeds', contentRef: 'https://example.org' });
  const share = await s.addShare({ kind: 'link', itemUuid: a.uuid, ...at('g1') });
  await s.recordShare(share.id, 'removed');
  assert.deepEqual(await statuses(s), ['removed']);
  const again = await s.addShare({ kind: 'link', itemUuid: a.uuid, ...at('g1') });
  assert.notEqual(again.id, share.id);
  await s.setAssetStatus(a.uuid, 'deleted');
  assert.deepEqual(await statuses(s), ['removing']);
});
