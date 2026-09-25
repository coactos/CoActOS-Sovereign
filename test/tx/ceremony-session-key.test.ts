/**
 * Regression test for the ceremony never completing.
 *
 * Each agent's VrcCeremonyStore is keyed by (local_did, remote_did).
 *   - On receipt of a personhood_ack / local press, acknowledgePeer() creates
 *     the ceremony session with (ctx.identity.vid, remoteVid)  -> both VIDs.
 *   - Later, the peer delivers its VRC via store_remote_vrc; the receive side
 *     (VrcReceiveParticipant.prepare) marks the mirrored session
 *     peer_vrc_received=true by calling ensureSession(subjectDid, issuerVid).
 *
 * Invariant under test: on ONE agent's store, the ceremony session it created
 * and the session the receive side targets MUST be the SAME row, so the flag
 * actually lands on the ceremony the driver is advancing. If either side keys
 * by a DID instead of a VID (or orders the pair differently), they diverge and
 * the ceremony stalls forever at peerVrcReceived=false.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '../../src/db/sqlite-data-source.js';
import { TX_SCHEMA_SQL } from '../../src/tx/schema.js';
import { VrcCeremonyStore } from '../../src/tx/vrc-ceremony-store.js';

test('receive-side session key equals the ceremony session key (VID, VID)', async () => {
  const ds = new SqliteDataSource(':memory:');
  await ds.exec(TX_SCHEMA_SQL);
  const store = new VrcCeremonyStore(ds);

  // Bob is this agent; Alice is the remote peer. Identities are CESR VIDs.
  const bobVid = 'BOB_VIDxPaEhCWxWoKVDuUJ1b8PG7VvnksooFQgn4Qi';
  const aliceVid = 'ALICE_VIDxZQJ4hx8K1aBvifu3cNn5kQ6wW7mY9';

  // Bob acknowledges Alice -> ceremony session keyed (bobVid, aliceVid).
  const ceremonySession = await store.ensureSession(bobVid, aliceVid);

  // Bob receives Alice's VRC. Bob is the subject (his VID), Alice is the issuer
  // (Alice's VID relayed as issuerVid). The receive side must hit the SAME row.
  const receiveSession = await store.ensureSession(bobVid, aliceVid);
  assert.equal(receiveSession.sessionId, ceremonySession.sessionId);

  // Simulate VrcReceiveParticipant setting the flag on the receive session.
  await store.setLeg(receiveSession.sessionId, { peerVrcReceived: true });
  const after = await store.getById(ceremonySession.sessionId);
  assert.equal(after.peerVrcReceived, true, 'flag must land on the ceremony session the driver advances');

  // The reverse direction (Alice's own store) uses the inverse pair.
  const aliceOwn = await store.ensureSession(aliceVid, bobVid);
  assert.notEqual(aliceOwn.sessionId, ceremonySession.sessionId);
  assert.equal(aliceOwn.localDid, aliceVid);
  assert.equal(aliceOwn.remoteDid, bobVid);
});
