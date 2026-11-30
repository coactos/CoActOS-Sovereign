/**
 * Join requests (petitions) — decided by a Space's own rules; a petition is *not*
 * an invitation (P6c). Default: a Space takes no petitions and three members must
 * approve one; both are configurable.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore } from '../src/index.ts';

const open = () => AppStore.open(new SqliteDataSource(':memory:'));
const group = (store: AppStore) =>
  store.addGroupSpace({ name: 'Riverside Coop', instance: 'rs.example.org', vtcDid: 'did:scid:vh:1:rs' });

test('a Space defaults to no public join and three approvals', async () => {
  const store = await open();
  const space = await group(store);
  const policy = await store.joinPolicy(space.uuid);
  assert.equal(policy.publicJoin, false);
  assert.equal(policy.approvalsNeeded, 3);

  // Changing it is persisted.
  const updated = await store.setJoinPolicy(space.uuid, { publicJoin: true, approvalsNeeded: 2 });
  assert.equal(updated.publicJoin, true);
  assert.equal(updated.approvalsNeeded, 2);
  assert.equal((await store.joinPolicy(space.uuid)).approvalsNeeded, 2);
});

test('a public Space takes a petition; three distinct members approving admits it', async () => {
  const store = await open();
  const space = await group(store);
  await store.setJoinPolicy(space.uuid, { publicJoin: true });

  const req = await store.requestToJoin({ spaceUuid: space.uuid, requesterDid: 'did:scid:vh:1:ada', requesterName: 'Ada', message: 'May I join?' });
  assert.equal(req.status, 'pending');
  assert.equal(req.approvals, 0);

  // A second, identical petition is the same open request (idempotent).
  assert.equal((await store.requestToJoin({ spaceUuid: space.uuid, requesterDid: 'did:scid:vh:1:ada' })).uuid, req.uuid);

  // Two approvals are not enough…
  let r = await store.approveJoin(req.uuid, 'did:scid:vh:1:m1');
  r = await store.approveJoin(req.uuid, 'did:scid:vh:1:m2');
  assert.equal(r.approvals, 2);
  assert.equal(r.status, 'pending');

  // …a second approval from the same member does not count twice…
  r = await store.approveJoin(req.uuid, 'did:scid:vh:1:m1');
  assert.equal(r.approvals, 2);
  assert.equal(r.status, 'pending');

  // …and a third distinct member approves it.
  r = await store.approveJoin(req.uuid, 'did:scid:vh:1:m3');
  assert.equal(r.status, 'approved');
  assert.equal(r.approvals, 3);
  assert.ok(r.decidedAt, 'a decision is timestamped');

  assert.equal((await store.listJoinRequests(space.uuid)).length, 0, 'no longer pending');
  assert.equal((await store.listJoinRequests(space.uuid, 'approved')).length, 1);
});

test('the number of approvals a petition needs is configurable', async () => {
  const store = await open();
  const space = await group(store);
  await store.setJoinPolicy(space.uuid, { publicJoin: true, approvalsNeeded: 1 });
  const req = await store.requestToJoin({ spaceUuid: space.uuid, requesterDid: 'did:scid:vh:1:bo' });
  const r = await store.approveJoin(req.uuid, 'did:scid:vh:1:m1');
  assert.equal(r.status, 'approved');
});

test('a petition can be declined by a member, or withdrawn by its author', async () => {
  const store = await open();
  const space = await group(store);
  await store.setJoinPolicy(space.uuid, { publicJoin: true });

  const a = await store.requestToJoin({ spaceUuid: space.uuid, requesterDid: 'did:scid:vh:1:cy' });
  await store.declineJoin(a.uuid);
  assert.equal((await store.joinRequest(a.uuid))!.status, 'declined');

  const b = await store.requestToJoin({ spaceUuid: space.uuid, requesterDid: 'did:scid:vh:1:di' });
  await store.withdrawJoin(b.uuid);
  assert.equal((await store.joinRequest(b.uuid))!.status, 'withdrawn');

  // Closing a petition frees the person to petition again (a fresh request).
  const again = await store.requestToJoin({ spaceUuid: space.uuid, requesterDid: 'did:scid:vh:1:di' });
  assert.equal(again.status, 'pending');
  assert.notEqual(again.uuid, b.uuid);
});
