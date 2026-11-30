/**
 * Space records (P11): the device side of replication — the Space's own proof, the
 * declared subset, and the rule that an offline device never moves backwards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ed25519 } from '@noble/curves/ed25519.js';
import {
  SpaceRecordsError, buildSpaceRecords, isNewerSpaceRecords, projectSpaceSubset, verifySpaceRecords,
  type SpaceRecordsInput,
} from '../src/index.ts';

const SPACE = 'did:scid:vh:1:space';
const ADA = 'did:scid:vh:1:ada';
const BOB = 'did:scid:vh:1:bob';
const JOIN_RULE = 'task:coactos:rule:join-request-endorsed:0.1';

/** The Space's community key — what the hub holds for that VTC, and what a device checks. */
function signer() {
  const secret = ed25519.utils.randomSecretKey();
  return { signerDid: 'did:peer:4zSpace', secretKey: secret, signerPublicKey: ed25519.getPublicKey(secret) };
}

const input = (seq: number): SpaceRecordsInput => ({
  did: SPACE,
  seq,
  updatedAt: 1_700_000_000 + seq,
  thresholds: { adminThresholdM: 2, adminThresholdN: 3, parentCommunityDid: 'did:scid:vh:1:org' },
  bindings: [{ ruleType: JOIN_RULE, enabled: true, params: { min_approvals: 2 } }],
  members: [
    { did: ADA, role: 'admin', status: 'active' },
    { did: BOB, role: 'member', status: 'active' },
  ],
});

test('a Space signs its records; a device verifies them and reads the declared subset', () => {
  const s = signer();
  const records = buildSpaceRecords(input(4), s);
  const verified = verifySpaceRecords(records, { expectedSignerKey: s.signerPublicKey });
  assert.deepEqual([verified.did, verified.seq], [SPACE, 4]);

  const { subset, dropped } = projectSpaceSubset(verified);
  assert.deepEqual(subset.members.map((m) => [m.did, m.role]), [[ADA, 'admin'], [BOB, 'member']]);
  assert.deepEqual(subset.bindings, [{ ruleType: JOIN_RULE, enabled: true, params: { min_approvals: 2 } }]);
  assert.deepEqual(subset.thresholds, { adminThresholdM: 2, adminThresholdN: 3, parentCommunityDid: 'did:scid:vh:1:org' });
  assert.deepEqual(dropped, []);
});

test('one changed field breaks the proof: a carrier cannot edit what the Space signed', () => {
  const s = signer();
  const records = buildSpaceRecords(input(4), s);
  const check = (mutated: unknown, why: string) =>
    assert.throws(() => verifySpaceRecords(mutated, { expectedSignerKey: s.signerPublicKey }), /does not cover/, why);

  // A quieter threshold, an added member, and a different Space: each alone must fail.
  check({ ...records, thresholds: { ...records.thresholds, adminThresholdM: 1 } }, 'weakened threshold');
  check({ ...records, members: [...records.members, { did: 'did:scid:vh:1:eve', role: 'admin', status: 'active' }] }, 'added member');
  check({ ...records, did: 'did:scid:vh:1:elsewhere' }, 'another Space');
  check({ ...records, seq: 99 }, 'a bumped sequence');
});

test('a device that knows the Space’s key refuses another key, and refuses a forged signature', () => {
  const mine = signer();
  const other = signer();
  const records = buildSpaceRecords(input(1), mine);
  assert.throws(() => verifySpaceRecords(records, { expectedSignerKey: other.signerPublicKey }), /different key than the one this device knows/);

  const forged = {
    ...records,
    proof: { ...records.proof, signature: Buffer.from(ed25519.sign(new Uint8Array(32), ed25519.utils.randomSecretKey())).toString('base64') },
  };
  assert.throws(() => verifySpaceRecords(forged), /does not cover/);
});

test('the subset is the subset: what a device does not keep is reported, not stored', () => {
  const s = signer();
  const records = { ...buildSpaceRecords(input(2), s), hubInterals: { queues: 3 }, salt: 'x' } as never;
  const { subset, dropped } = projectSpaceSubset(records);
  assert.deepEqual(dropped, ['hubInterals', 'salt']);
  assert.deepEqual(Object.keys(subset).sort(), ['bindings', 'members', 'thresholds']);
});

test('a snapshot applies only when it is newer — equal and older are no-ops', () => {
  assert.equal(isNewerSpaceRecords({ seq: 5 }, null), true, 'nothing held yet');
  assert.equal(isNewerSpaceRecords({ seq: 5 }, undefined), true);
  assert.equal(isNewerSpaceRecords({ seq: 5 }, { seq: 4 }), true);
  assert.equal(isNewerSpaceRecords({ seq: 4 }, { seq: 4 }), false, 'a replayed answer changes nothing');
  assert.equal(isNewerSpaceRecords({ seq: 3 }, { seq: 4 }), false, 'never backwards');
});

test('a malformed envelope is refused on shape, before any crypto', () => {
  const s = signer();
  const good = buildSpaceRecords(input(1), s);
  assert.throws(() => verifySpaceRecords(null), SpaceRecordsError);
  assert.throws(() => verifySpaceRecords({ ...good, v: 'something-else/v1' }), /unknown envelope version/);
  assert.throws(() => verifySpaceRecords({ ...good, seq: 0 }), /seq must be a positive integer/);
  assert.throws(() => verifySpaceRecords({ ...good, members: undefined }), /missing the subset/);
  assert.throws(() => verifySpaceRecords({ ...good, proof: undefined }), /carries no proof/);
  assert.throws(() => verifySpaceRecords({ ...good, proof: { ...good.proof, signerKey: 'not!base64!' } }), /not valid base64/);
});
