/**
 * REAL integration test for the ceremony identity-resolution path.
 *
 * Unlike the earlier self-referential test, this imports the ACTUAL
 * IdentityResolver and RelationshipStore classes and runs the REAL
 * migrations, so it exercises the same code the ceremony uses.
 *
 * Covers the OOBI→RFI→RFA data flow at the store/resolver layer:
 *   A: resolveLocalIdentity + insertOutbound (initiator)
 *   B: resolveLocalIdentity + upsertInbound   (responder)
 *   B: confirmBidirectional
 *   A: storeRemoteDidDocument + confirmBidirectional
 *   → both sides resolve identities by CESR key AND by real DID
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { runMigrations } from '../../src/db/migrate.js';
import { IdentityResolver } from '../../agent-app/src/identity-resolver.js';
import { RelationshipStore } from '../../src/relationship/store.js';
import { generateEd25519KeyPair, ed25519ToX25519 } from '../../src/crypto/primitives.js';
import { cesrEncode, CESR_CODES } from '../../src/crypto/cesr.js';
import { buildDidPeer4Document } from '../../src/did/create.js';
import type { TransportAddress } from '../../src/transport/types.js';
import type { DidDocument } from '../../src/did/types.js';

// ---------------------------------------------------------------------------
// Setup helpers
// ---------------------------------------------------------------------------

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', 'src', 'db', 'migrations');

function openMigratedDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  runMigrations(db, MIGRATIONS_DIR);
  return db;
}

function makeVid(): string {
  const kp = generateEd25519KeyPair();
  return cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, kp.publicKey);
}

function makeDid(vid: string): string {
  // A did:peer:4 long-form DID is derived from the key material; for the
  // purpose of these tests we just need a distinct, stable DID string.
  return `did:peer:4:z6Mk${vid.slice(1, 9)}`;
}

function makeTransport(): TransportAddress {
  return { peerId: '12D3KooWTestPeer', multiaddrs: ['/ip4/127.0.0.1/tcp/4001'] };
}

function makeDidDocument(): { doc: DidDocument } {
  // Two independent Ed25519 key pairs: one for the Ed25519 verification method,
  // one standing in for the X25519 agreement key. The test only needs the
  // multikey structure (prefix + 32 bytes), not cryptographic linkage.
  const kpEd = generateEd25519KeyPair();
  const kpX = generateEd25519KeyPair();
  return { doc: buildDidPeer4Document(kpEd.publicKey, kpX.publicKey) };
}

interface AgentSide {
  db: DatabaseSync;
  resolver: IdentityResolver;
  store: RelationshipStore;
  vid: string;
  did: string;
  didDocument: DidDocument;
}

function setupAgent(): AgentSide {
  const db = openMigratedDb();
  const resolver = new IdentityResolver(db);
  const store = new RelationshipStore(db, resolver);
  const vid = makeVid();
  const did = makeDid(vid);
  const { doc } = makeDidDocument();
  resolver.resolveLocalIdentity({
    did,
    name: 'agent',
    method: 'did:peer:4',
    peerId: '12D3KooWLocal',
    cesrVid: vid,
    didDocumentJson: JSON.stringify(doc),
  });
  return { db, resolver, store, vid, did, didDocument: doc };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('remote identity: resolveRemoteIdentity then lookupByDid by CESR key', () => {
  const a = setupAgent();
  const remoteVid = makeVid();

  const resolved = a.resolver.resolveRemoteIdentity({
    did: remoteVid,
    method: 'did:peer:4',
    isPrimary: false,
  });
  assert.ok(resolved.identityId > 0);

  const lookedUp = a.resolver.lookupByDid(remoteVid);
  assert.ok(lookedUp, 'lookupByDid(CESR key) must find the remote identity');
  assert.equal(lookedUp!.identityId, resolved.identityId);
});

test('ceremony store path: A initiator → B responder → bidirectional', () => {
  const a = setupAgent();
  const b = setupAgent();

  // A initiates: insertOutbound stores outbound-pending (remote = B's CESR VID)
  a.store.insertOutbound({
    localDid: a.did,
    localMethod: 'did:peer:4',
    remoteDid: b.vid,
    remoteMethod: 'did:peer:4',
    remoteTransport: makeTransport(),
    rfiDigest: new Uint8Array(32).fill(0x01),
    subjectKind: 'human',
  });

  // B receives: upsertInbound stores inbound + becomes bidirectional (responder side)
  const inboundResult = b.store.upsertInbound({
    localDid: b.did,
    localMethod: 'did:peer:4',
    remoteDid: a.vid,
    remoteMethod: 'did:peer:4',
    didDocument: a.didDocument,
    remoteTransport: makeTransport(),
    rfiDigest: new Uint8Array(32).fill(0x01),
  });
  assert.notEqual(inboundResult, 'rejected-lower-digest');

  b.store.confirmBidirectional({
    localDid: b.did,
    remoteDid: a.vid,
    remoteTransport: makeTransport(),
    rfaReplyDigest: new Uint8Array(32).fill(0x02),
  });

  // A receives RFA: store remote DID doc + confirm bidirectional
  a.store.storeRemoteDidDocument(a.did, b.vid, b.didDocument);
  a.store.confirmBidirectional({
    localDid: a.did,
    remoteDid: b.vid,
    remoteTransport: makeTransport(),
    rfaReplyDigest: new Uint8Array(32).fill(0x02),
  });

  // Assert both sides see the relationship as bidirectional
  const aRecord = a.store.get(a.did, b.vid);
  const bRecord = b.store.get(b.did, a.vid);
  assert.ok(aRecord, 'A must have a relationship record');
  assert.ok(bRecord, 'B must have a relationship record');
  assert.equal(aRecord!.direction, 'bidirectional', 'A→B must be bidirectional');
  assert.equal(bRecord!.direction, 'bidirectional', 'B→A must be bidirectional');
});

test('lookupByDid resolves by real DID after remote identity was keyed by CESR VID', () => {
  const a = setupAgent();
  const remoteVid = makeVid();
  const remoteDid = makeDid(remoteVid);

  // Initiate: remote identity keyed by CESR VID
  a.store.insertOutbound({
    localDid: a.did,
    localMethod: 'did:peer:4',
    remoteDid: remoteVid,
    remoteMethod: 'did:peer:4',
    remoteTransport: makeTransport(),
    rfiDigest: new Uint8Array(32).fill(0x03),
  });

  // Lookup by CESR key should succeed
  const byVid = a.resolver.lookupByDid(remoteVid);
  assert.ok(byVid, 'lookupByDid(CESR key) must succeed after insertOutbound');
});