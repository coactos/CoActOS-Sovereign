/**
 * Join requests (petitions) — the device keeps a **mirror** of the Space's app data.
 * The *rule* (does the Space take petitions? how many members must endorse one?) is
 * the Space's governance and is deliberately NOT stored here (D-16).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore } from '../src/index.ts';

const open = () => AppStore.open(new SqliteDataSource(':memory:'));
const group = (store: AppStore) =>
  store.addGroupSpace({ name: 'Riverside Coop', instance: 'rs.example.org', vtcDid: 'did:scid:vh:1:rs' });

test('the device records petitions and endorsements, and stores no join policy', async () => {
  const store = await open();
  assert.equal(typeof (store as unknown as Record<string, unknown>).joinPolicy, 'undefined', 'no device-local policy');
  assert.equal(typeof (store as unknown as Record<string, unknown>).setJoinPolicy, 'undefined');

  const space = await group(store);
  const req = await store.requestToJoin({ spaceUuid: space.uuid, requesterDid: 'did:scid:vh:1:ada', requesterName: 'Ada', message: 'May I join?' });
  assert.equal(req.status, 'pending');
  assert.equal(req.endorsements, 0);

  // Idempotent while the petition is open.
  assert.equal((await store.requestToJoin({ spaceUuid: space.uuid, requesterDid: 'did:scid:vh:1:ada' })).uuid, req.uuid);

  // With no threshold supplied the app applies none of its own: it just counts, and
  // the petition stays pending — because the rule is the Space's, not ours.
  let r = await store.endorseJoin(req.uuid, 'did:scid:vh:1:m1');
  r = await store.endorseJoin(req.uuid, 'did:scid:vh:1:m2');
  r = await store.endorseJoin(req.uuid, 'did:scid:vh:1:m3');
  assert.equal(r.endorsements, 3);
  assert.equal(r.status, 'pending');
});

test('an endorsement counts once per member; the threshold comes from the Space', async () => {
  const store = await open();
  const space = await group(store);
  const req = await store.requestToJoin({ spaceUuid: space.uuid, requesterDid: 'did:scid:vh:1:bo' });

  // The Space's governance says "two members" — supplied by the caller, never stored.
  let r = await store.endorseJoin(req.uuid, 'did:scid:vh:1:m1', 2);
  assert.equal(r.endorsements, 1);
  assert.equal(r.status, 'pending');

  r = await store.endorseJoin(req.uuid, 'did:scid:vh:1:m1', 2); // same member again
  assert.equal(r.endorsements, 1, 'no double counting');
  assert.equal(r.status, 'pending');

  r = await store.endorseJoin(req.uuid, 'did:scid:vh:1:m2', 2);
  assert.equal(r.endorsements, 2);
  assert.equal(r.status, 'endorsed');
  assert.ok(r.decidedAt, 'the decision is timestamped');

  assert.equal((await store.listJoinRequests(space.uuid)).length, 0, 'no longer pending');
  assert.equal((await store.listJoinRequests(space.uuid, 'endorsed')).length, 1);
});

test('a petition can be declined by a member, or withdrawn by its author', async () => {
  const store = await open();
  const space = await group(store);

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
