/**
 * A Space's replicated governance and membership, as a device mirrors them (P11 / D-31).
 *
 * The crypto is `vta-core`'s (`verifySpaceRecords` checks the Space's own proof, so the
 * carrier is not trusted). What is tested here is the device's half: the declared subset,
 * and that the mirror only ever moves forward.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore, type SpaceMirrorInput } from '../src/index.ts';

const open = () => AppStore.open(new SqliteDataSource(':memory:'));
const SPACE = 'did:scid:vh:1:space';
const OTHER = 'did:scid:vh:1:other';
const ADA = 'did:scid:vh:1:ada';
const BOB = 'did:scid:vh:1:bob';
const JOIN_RULE = 'task:coactos:rule:join-request-endorsed:0.1';

/** An envelope as it reaches the store: already verified by `vta-core`. */
const records = (seq: number, over: Partial<SpaceMirrorInput> & Record<string, unknown> = {}): SpaceMirrorInput => ({
  v: 'coactos-space-records/v1',
  did: SPACE,
  seq,
  updatedAt: 1_700_000_000 + seq,
  thresholds: { adminThresholdM: 2, adminThresholdN: 3, parentCommunityDid: 'did:scid:vh:1:org' },
  bindings: [{ ruleType: JOIN_RULE, enabled: true, params: { min_approvals: 2 } }],
  members: [{ did: ADA, role: 'admin', status: 'active' }, { did: BOB, role: 'member', status: 'active' }],
  proof: { signerDid: 'did:peer:4zSpace' },
  ...over,
} as SpaceMirrorInput);

test('a Space’s records land in the mirror: thresholds, bindings and the roster', async () => {
  const store = await open();
  assert.equal(await store.spaceMirror(SPACE), null, 'nothing before the first snapshot');
  const out = await store.applySpaceMirror(records(3));
  assert.deepEqual([out.applied, out.seq, out.dropped], [true, 3, []]);

  const m = (await store.spaceMirror(SPACE))!;
  assert.deepEqual([m.seq, m.signerDid, m.source], [3, 'did:peer:4zSpace', 'exchange']);
  assert.deepEqual(m.thresholds, { adminThresholdM: 2, adminThresholdN: 3, parentCommunityDid: 'did:scid:vh:1:org' });
  assert.deepEqual(m.bindings, [{ ruleType: JOIN_RULE, enabled: true, params: { min_approvals: 2 } }]);
  assert.deepEqual(m.members.map((x) => [x.did, x.role]), [[ADA, 'admin'], [BOB, 'member']]);
});

test('only ever newer: a replayed or out-of-order snapshot is refused', async () => {
  const store = await open();
  await store.applySpaceMirror(records(5));
  assert.deepEqual(await store.applySpaceMirror(records(4)), { applied: false, reason: 'older-or-equal', seq: 5, dropped: [] });
  assert.deepEqual(await store.applySpaceMirror(records(5)), { applied: false, reason: 'older-or-equal', seq: 5, dropped: [] }, 'a replay changes nothing');

  // A stale snapshot that weakens a rule cannot take effect: it is never applied.
  const weaker = await store.applySpaceMirror(records(4, { thresholds: { adminThresholdM: 1, adminThresholdN: 3, parentCommunityDid: null } }));
  assert.equal(weaker.applied, false);
  assert.equal((await store.spaceMirror(SPACE))!.thresholds.adminThresholdM, 2, 'the Space’s threshold survives a replay');

  assert.equal((await store.applySpaceMirror(records(6))).applied, true, 'a genuinely newer snapshot applies');
});

test('the roster is the snapshot: someone who left is gone, not stale', async () => {
  const store = await open();
  await store.applySpaceMirror(records(1));
  await store.applySpaceMirror(records(2, { members: [{ did: ADA, role: 'admin', status: 'active' }] }));
  assert.deepEqual((await store.spaceMirror(SPACE))!.members.map((x) => x.did), [ADA]);
});

test('what a device does not keep is reported, and not stored', async () => {
  const store = await open();
  const out = await store.applySpaceMirror(records(1, { hubInternals: { queues: 3 }, salt: 'x' }));
  assert.deepEqual(out.dropped, ['hubInternals', 'salt']);
  const m = (await store.spaceMirror(SPACE))!;
  assert.deepEqual(
    Object.keys(m).sort(),
    ['appliedAt', 'bindings', 'members', 'seq', 'signerDid', 'source', 'spaceDid', 'thresholds', 'updatedAt'],
  );
});

test('two Spaces keep their own mirrors', async () => {
  const store = await open();
  await store.applySpaceMirror(records(1));
  await store.applySpaceMirror(records(1, { did: OTHER, members: [{ did: BOB, role: 'member', status: 'active' }] }));
  assert.deepEqual((await store.spaceMirror(OTHER))!.members.map((x) => x.did), [BOB]);
  assert.equal((await store.spaceMirror(SPACE))!.members.length, 2);
});
