/**
 * End-to-end Direct Mode test — Step 6.
 *
 * Two real libp2p nodes, two real did:peer:4 identities, two real
 * RelationshipManagers. Drives through the full Step 6 scenario:
 *
 *   6.1 — Two Node.js instances, each with a did:peer:4 VID
 *   6.2 — Exchange OOBI out of band (in-memory string pass)
 *   6.3 — Complete RFI/RFA handshake over real libp2p transport
 *   6.4 — Exchange signed, non-confidential application messages (TSP_GEN)
 *   6.5 — Confirm relationship-table state matches on both sides
 *
 * Run with:
 *   node --experimental-strip-types --loader ./test-loader.mjs --test \
 *     test/relationship/e2e-direct-mode.test.ts
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createLibp2p, type Libp2p } from 'libp2p';
import { tcp } from '@libp2p/tcp';
import { noise } from '@chainsafe/libp2p-noise';
import { yamux } from '@chainsafe/libp2p-yamux';
import { identify } from '@libp2p/identify';

import { createDidPeer4 } from '../../src/did/create.js';
import { resolveDidPeer4 } from '../../src/did/resolve.js';
import { cesrEncode, CESR_CODES } from '../../src/crypto/cesr.js';
import { Libp2pTransport } from '../../src/transport/index.js';
import { RelationshipStore } from '../../src/relationship/store.js';
import { RelationshipManager } from '../../src/relationship/manager.js';
import { encodeOobi } from '../../src/relationship/oobi.js';
import { tspSeal } from '../../src/tsp/message.js';
import { generateEd25519KeyPair } from '../../src/crypto/primitives.js';
import type { LocalIdentity } from '../../src/relationship/types.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function makeLibp2pNode(): Promise<Libp2p> {
  return createLibp2p({
    addresses: { listen: ['/ip4/127.0.0.1/tcp/0'] },
    transports: [tcp()],
    streamMuxers: [yamux()],
    connectionEncrypters: [noise()],
    services: { identify: identify() },
  });
}

function firstMultiaddr(node: Libp2p): string {
  const addrs = node.getMultiaddrs();
  if (addrs.length === 0) throw new Error('Node has no multiaddrs');
  return addrs[0].toString();
}

/**
 * Build a LocalIdentity from a createDidPeer4 result.
 * The VID is the CESR-encoded Ed25519 public key (used in TSP envelopes).
 * The didDocument has its `id` field populated with the long-form DID.
 */
async function makeLocalIdentity(node: Libp2p): Promise<LocalIdentity> {
  const peerId = node.peerId.toString();
  const multiaddrs = node.getMultiaddrs().map(a => a.toString());

  const result = await createDidPeer4({ peerId, multiaddrs });

  // Resolve the DID to get the document with the `id` field populated.
  const resolvedDoc = await resolveDidPeer4(result.did);

  const vid = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, result.signingKeyPair.publicKey);

  return {
    vid,
    did: result.did,
    didDocument: resolvedDoc,
    signingKeyPair: result.signingKeyPair,
    agreementKeyPair: result.agreementKeyPair,
  };
}

/**
 * Poll until the relationship record for (localVid, remoteVid) is bidirectional,
 * or throw after a timeout.
 */
async function waitForBidirectional(
  store: RelationshipStore,
  localVid: string,
  remoteVid: string,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const record = store.get(localVid, remoteVid);
    if (record?.direction === 'bidirectional') return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`waitForBidirectional: timed out after ${timeoutMs}ms`);
}

/**
 * Wait for a TSP_GEN message to arrive via onGenMessage, or throw after timeout.
 */
function waitForGenMessage(
  manager: RelationshipManager,
  timeoutMs = 5000,
): Promise<{ remoteVid: string; body: Uint8Array }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`waitForGenMessage: timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    manager.onGenMessage((remoteVid, body) => {
      clearTimeout(timer);
      resolve({ remoteVid, body });
    });
  });
}

// ---------------------------------------------------------------------------
// Test 1: Full handshake + bidirectional application message exchange (6.1–6.5)
// ---------------------------------------------------------------------------

test('e2e Direct Mode: full RFI/RFA handshake + TSP_GEN message exchange', async () => {
  // 6.1 — Two Node.js instances, each with a did:peer:4 VID
  const nodeA = await makeLibp2pNode();
  const nodeB = await makeLibp2pNode();

  const identityA = await makeLocalIdentity(nodeA);
  const identityB = await makeLocalIdentity(nodeB);

  const transportA = new Libp2pTransport(nodeA);
  const transportB = new Libp2pTransport(nodeB);
  await transportA.start();
  await transportB.start();

  const storeA = new RelationshipStore(new DatabaseSync(':memory:'));
  storeA.initSchema();
  const storeB = new RelationshipStore(new DatabaseSync(':memory:'));
  storeB.initSchema();

  const managerA = new RelationshipManager({ transport: transportA, store: storeA, identity: identityA });
  const managerB = new RelationshipManager({ transport: transportB, store: storeB, identity: identityB });
  managerA.start();
  managerB.start();

  try {
    // 6.2 — B encodes OOBI; A decodes it (simulating out-of-band exchange)
    const bOobi = encodeOobi({
      vid: identityB.vid,
      peerId: nodeB.peerId.toString(),
      multiaddrs: nodeB.getMultiaddrs().map(a => a.toString()),
    });

    // 6.3 — A sends RFI; wait for both sides to reach bidirectional
    await managerA.sendRfi(bOobi);

    await waitForBidirectional(storeA, identityA.vid, identityB.vid);
    await waitForBidirectional(storeB, identityB.vid, identityA.vid);

    // 6.4 — Exchange signed, non-confidential application messages
    const bodyAtoB = new TextEncoder().encode('Hello from A!');
    const bodyBtoA = new TextEncoder().encode('Hello from B!');

    const receivedByB = waitForGenMessage(managerB);
    const receivedByA = waitForGenMessage(managerA);

    await managerA.sendMessage(identityB.vid, bodyAtoB);
    await managerB.sendMessage(identityA.vid, bodyBtoA);

    const msgAtB = await receivedByB;
    const msgAtA = await receivedByA;

    // Verify message bodies are byte-identical
    assert.deepEqual(
      msgAtB.body,
      bodyAtoB,
      'B must receive the exact bytes A sent',
    );
    assert.deepEqual(
      msgAtA.body,
      bodyBtoA,
      'A must receive the exact bytes B sent',
    );

    // Verify sender VIDs are correct
    assert.equal(msgAtB.remoteVid, identityA.vid, 'B must see A as the sender');
    assert.equal(msgAtA.remoteVid, identityB.vid, 'A must see B as the sender');

    // 6.5 — Confirm relationship-table state matches on both sides
    const recordA = storeA.get(identityA.vid, identityB.vid);
    const recordB = storeB.get(identityB.vid, identityA.vid);

    assert.ok(recordA, 'A must have a relationship record for B');
    assert.equal(recordA!.direction, 'bidirectional', 'A record must be bidirectional');
    assert.equal(recordA!.status, 'established', 'A record must be established');
    assert.ok(recordA!.remoteTransport, 'A record must have remoteTransport for B');
    assert.equal(
      recordA!.remoteTransport!.peerId,
      nodeB.peerId.toString(),
      'A record remoteTransport.peerId must be B\'s peerId',
    );

    assert.ok(recordB, 'B must have a relationship record for A');
    assert.equal(recordB!.direction, 'bidirectional', 'B record must be bidirectional');
    assert.equal(recordB!.status, 'established', 'B record must be established');
    assert.ok(recordB!.remoteTransport, 'B record must have remoteTransport for A');
    assert.equal(
      recordB!.remoteTransport!.peerId,
      nodeA.peerId.toString(),
      'B record remoteTransport.peerId must be A\'s peerId',
    );

    // Verify cross-referenced DID documents are stored
    assert.ok(recordA!.remoteDidDocument, 'A record must have B\'s DID document');
    assert.ok(recordB!.remoteDidDocument, 'B record must have A\'s DID document');

  } finally {
    await transportA.stop();
    await transportB.stop();
    await nodeA.stop();
    await nodeB.stop();
  }
});

// ---------------------------------------------------------------------------
// Test 2: TSP_GEN from unknown sender is silently discarded
// ---------------------------------------------------------------------------

test('e2e Direct Mode: TSP_GEN from unknown sender is discarded', async () => {
  const nodeA = await makeLibp2pNode();
  const nodeC = await makeLibp2pNode(); // third party — no relationship with A

  const identityA = await makeLocalIdentity(nodeA);
  const identityC = await makeLocalIdentity(nodeC);

  const transportA = new Libp2pTransport(nodeA);
  const transportC = new Libp2pTransport(nodeC);
  await transportA.start();
  await transportC.start();

  const storeA = new RelationshipStore(new DatabaseSync(':memory:'));
  storeA.initSchema();

  const managerA = new RelationshipManager({ transport: transportA, store: storeA, identity: identityA });
  managerA.start();

  let genMessageFired = false;
  managerA.onGenMessage(() => {
    genMessageFired = true;
  });

  try {
    // C sends a raw TSP_GEN directly to A without any relationship.
    const body = new TextEncoder().encode('Unauthorized message from C');
    const sealed = tspSeal({
      vidSender: identityC.vid,
      vidReceiver: identityA.vid,
      payload: { type: 'TSP_GEN', body },
      signingSecretKey: identityC.signingKeyPair.secretKey,
    });

    const aAddr = {
      peerId: nodeA.peerId.toString(),
      multiaddrs: nodeA.getMultiaddrs().map(a => a.toString()),
    };
    await transportC.send(sealed, aAddr);

    // Wait long enough for the message to be processed (fire-and-forget handler).
    await new Promise(resolve => setTimeout(resolve, 200));

    assert.equal(genMessageFired, false, 'A must NOT invoke onGenMessage for unknown sender C');
  } finally {
    await transportA.stop();
    await transportC.stop();
    await nodeA.stop();
    await nodeC.stop();
  }
});

// ---------------------------------------------------------------------------
// Test 3: sendMessage() throws if relationship not established
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Test 4: Step 7 — confidential message exchange (TSP_GEN_CONFIDENTIAL)
// ---------------------------------------------------------------------------

test('e2e Direct Mode Step 7: confidential message exchange between two did:peer:4 endpoints', async () => {
  const nodeA = await makeLibp2pNode();
  const nodeB = await makeLibp2pNode();
  await nodeA.start();
  await nodeB.start();

  const identityA = await makeLocalIdentity(nodeA);
  const identityB = await makeLocalIdentity(nodeB);

  const transportA = new Libp2pTransport(nodeA);
  const transportB = new Libp2pTransport(nodeB);
  await transportA.start();
  await transportB.start();

  const storeA = new RelationshipStore(new DatabaseSync(':memory:'));
  const storeB = new RelationshipStore(new DatabaseSync(':memory:'));
  storeA.initSchema();
  storeB.initSchema();

  const managerA = new RelationshipManager({ transport: transportA, store: storeA, identity: identityA });
  const managerB = new RelationshipManager({ transport: transportB, store: storeB, identity: identityB });
  managerA.start();
  managerB.start();

  // Track received messages on both sides.
  const receivedByA: Array<{ remoteVid: string; body: Uint8Array; confidential: boolean }> = [];
  const receivedByB: Array<{ remoteVid: string; body: Uint8Array; confidential: boolean }> = [];

  managerA.onGenMessage((remoteVid, body, confidential) => {
    receivedByA.push({ remoteVid, body, confidential });
  });
  managerB.onGenMessage((remoteVid, body, confidential) => {
    receivedByB.push({ remoteVid, body, confidential });
  });

  try {
    // 7.4.0 — Complete RFI/RFA handshake first (same as Step 6 Test 1).
    const oobiB = encodeOobi({
      vid: identityB.vid,
      peerId: nodeB.peerId.toString(),
      multiaddrs: nodeB.getMultiaddrs().map(ma => ma.toString()),
    });

    await managerA.sendRfi(oobiB);
    await new Promise(resolve => setTimeout(resolve, 500));

    const recordA = managerA.getRelationship(identityB.vid);
    const recordB = managerB.getRelationship(identityA.vid);
    assert.ok(recordA, 'A must have a relationship record for B after handshake');
    assert.ok(recordB, 'B must have a relationship record for A after handshake');
    assert.equal(recordA!.direction, 'bidirectional', 'A→B relationship must be bidirectional');
    assert.equal(recordB!.direction, 'bidirectional', 'B→A relationship must be bidirectional');

    // 7.4.1 — A sends a confidential message to B.
    const secretFromA = new TextEncoder().encode('Secret from A to B!');
    await managerA.sendConfidentialMessage(identityB.vid, secretFromA);
    await new Promise(resolve => setTimeout(resolve, 300));

    // 7.4.2 — B sends a confidential message to A.
    const secretFromB = new TextEncoder().encode('Secret from B to A!');
    await managerB.sendConfidentialMessage(identityA.vid, secretFromB);
    await new Promise(resolve => setTimeout(resolve, 300));

    // 7.4.3 — Assert both onGenMessage callbacks fired with correct body and confidential=true.
    assert.equal(receivedByB.length, 1, 'B must have received exactly 1 message from A');
    assert.deepEqual(receivedByB[0].body, secretFromA, 'B must receive the correct plaintext from A');
    assert.equal(receivedByB[0].confidential, true, 'B must see confidential=true for TSP_GEN_CONFIDENTIAL');
    assert.equal(receivedByB[0].remoteVid, identityA.vid, 'B must see A\'s VID as the sender');

    assert.equal(receivedByA.length, 1, 'A must have received exactly 1 message from B');
    assert.deepEqual(receivedByA[0].body, secretFromB, 'A must receive the correct plaintext from B');
    assert.equal(receivedByA[0].confidential, true, 'A must see confidential=true for TSP_GEN_CONFIDENTIAL');
    assert.equal(receivedByA[0].remoteVid, identityB.vid, 'A must see B\'s VID as the sender');

    // 7.4.4 — Assert non-confidential sendMessage() still works (confidential=false).
    const plainFromA = new TextEncoder().encode('Plain message from A');
    await managerA.sendMessage(identityB.vid, plainFromA);
    await new Promise(resolve => setTimeout(resolve, 300));

    assert.equal(receivedByB.length, 2, 'B must have received 2 messages total (1 confidential + 1 plain)');
    assert.deepEqual(receivedByB[1].body, plainFromA, 'B must receive the correct plaintext from A (non-confidential)');
    assert.equal(receivedByB[1].confidential, false, 'B must see confidential=false for TSP_GEN');
  } finally {
    await transportA.stop();
    await transportB.stop();
    await nodeA.stop();
    await nodeB.stop();
  }
});

test('e2e Direct Mode: sendMessage() throws before relationship is established', async () => {
  const nodeA = await makeLibp2pNode();
  const identityA = await makeLocalIdentity(nodeA);

  const transportA = new Libp2pTransport(nodeA);
  await transportA.start();

  const storeA = new RelationshipStore(new DatabaseSync(':memory:'));
  storeA.initSchema();

  const managerA = new RelationshipManager({ transport: transportA, store: storeA, identity: identityA });
  managerA.start();

  try {
    // Generate a random VID that has no relationship with A.
    const unknownKp = generateEd25519KeyPair();
    const unknownVid = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, unknownKp.publicKey);

    await assert.rejects(
      () => managerA.sendMessage(unknownVid, new TextEncoder().encode('test')),
      /no bidirectional relationship/,
      'sendMessage must throw when no bidirectional relationship exists',
    );
  } finally {
    await transportA.stop();
    await nodeA.stop();
  }
});
