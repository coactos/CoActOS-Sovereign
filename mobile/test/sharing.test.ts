import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDue, settleShare, type ShareApi } from '../src/share-engine.js';
import { sharePlaces } from '../src/share-places.js';
import type { ItemShare, ShareContent } from '../src/personal-space.js';

const share = (over: Partial<ItemShare> = {}): ItemShare => ({ id: 's1', kind: 'link', itemUuid: 'i', org: 'https://o', groupId: 'g', groupName: 'G', remoteId: null, status: 'waiting', error: null, sharedAt: 0, ...over });
const content = async (): Promise<ShareContent> => ({ kind: 'link', mark: 'm', link: { name: 'N', kind: 'external', contentRef: 'https://x', contentDigest: null, mime: null } });
const fail = (status: number) => async () => { throw Object.assign(new Error(`no ${status}`), { status }); };
const api = (over: Record<string, unknown>) => over as unknown as ShareApi;

test('only links change there by themselves', () => {
  assert.equal(isDue(share({ status: 'changed' })), true);
  assert.equal(isDue(share({ status: 'changed', kind: 'document' })), false);
  assert.equal(isDue(share({ status: 'removing', kind: 'document' })), true);
  assert.equal(isDue(share({ status: 'removed' })), false);
});

test('what the answers mean', async () => {
  assert.deepEqual(await settleShare(share(), api({ createSpaceAsset: async () => ({ id: 'r', assets: [] }) }), 't', content), { remoteId: 'r', mark: 'm' });
  assert.deepEqual(await settleShare(share(), api({ createSpaceAsset: fail(403) }), 't', content), { error: 'no 403' });
  assert.equal(await settleShare(share({ status: 'changed', remoteId: 'r' }), api({ updateSpaceAsset: fail(404) }), 't', content), 'removed');
  assert.equal(await settleShare(share({ status: 'removing', remoteId: 'r' }), api({ removeSpaceAsset: fail(404) }), 't', content), 'gone');
  for (const s of [0, 401, 429, 500]) await assert.rejects(settleShare(share(), api({ createSpaceAsset: fail(s) }), 't', content), `tried again after ${s}`);
});

test('taking back something whose arrival was never confirmed looks for it first', async () => {
  const gone: string[] = [];
  const there = api({ spaceAssets: async () => ({ assets: [{ id: 'other' }, { id: 'r9', shareId: 's1' }] }), removeSpaceAsset: async (_t: string, _g: string, id: string) => { gone.push(id); } });
  assert.equal(await settleShare(share({ status: 'removing' }), there, 't', content), 'gone');
  assert.deepEqual(gone, ['r9']);
  assert.equal(await settleShare(share({ status: 'removing' }), api({ spaceAssets: async () => ({ assets: [] }) }), 't', content), 'gone');
});

test('the places to share in: yours only, each with what it is inside of', () => {
  const c = (id: string, parentId: string | null, youAreMember = true, archived = false) => ({ id, name: id, parentId, youAreMember, archived, kind: 'team', memberCount: 2 }) as never;
  assert.deepEqual(sharePlaces([c('Tools', null), c('Seeds', 'Garden'), c('Garden', null), c('Rare', 'Hidden'), c('Hidden', null, false), c('Old', null, true, true)]).map((p) => [...p.inside, p.name].join('/')),
    ['Garden', 'Garden/Seeds', 'Hidden/Rare', 'Tools']);
});
