/**
 * VRC ceremony saga + DTG mint tests.
 *
 * Verifies:
 *   1. The VrcCeremonyStore drives a ceremony through personhood → mint →
 *      sharing → complete, and marks it failed(step) when a leg exhausts its
 *      retries.
 *   2. mintPeerVrc persists the VRC in the credentials table WITH a DTG
 *      w3c_vc_json (the regression this suite guards against) and is idempotent
 *      on re-mint.
 *
 * Run with:
 *   node --experimental-strip-types --loader ./test-loader.mjs --test test/tx/vrc-ceremony.test.ts
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { SqliteDataSource } from '../../src/db/sqlite-data-source.js';
import { TX_SCHEMA_SQL } from '../../src/tx/schema.js';
import { VrcCeremonyStore } from '../../src/tx/vrc-ceremony-store.js';
import { runMigrations } from '../../src/db/migrate.js';
import { didToUuid } from '../../src/db/uuid-helpers.js';
import { IdentityResolver } from '../../agent-app/src/identity-resolver.js';
import { generateEd25519KeyPair } from '../../src/crypto/primitives.js';
import { mintPeerVrc } from '../../src/relationship/vrc-mint.js';
import type { LocalIdentity } from '../../src/relationship/types.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', 'src', 'db', 'migrations');

// ---------------------------------------------------------------------------
// 1. VrcCeremonyStore saga transitions
// ---------------------------------------------------------------------------

test('VrcCeremonyStore drives a ceremony through its phases and marks failed(step)', async () => {
  const ds = new SqliteDataSource(':memory:');
  await ds.exec(TX_SCHEMA_SQL);
  const store = new VrcCeremonyStore(ds);

  const localDid = 'did:peer:4:zAlice';
  const remoteDid = 'did:peer:4:zBob';

  const session = await store.ensureSession(localDid, remoteDid);
  assert.equal(session.phase, 'personhood');
  assert.equal(session.localMinted, false);

  // Same pair → same session (idempotent).
  const again = await store.ensureSession(localDid, remoteDid);
  assert.equal(again.sessionId, session.sessionId);

  // Local + remote ack.
  await store.setLocalAcked(session.sessionId);
  await store.setRemoteAcked(session.sessionId);

  // Mint leg.
  let s = await store.setLeg(session.sessionId, { localMinted: true });
  assert.equal(s.localMinted, true);
  assert.equal(s.phase, 'sharing'); // mint done, peer/server still pending

  // Peer + server legs done; but peer_vrc not yet received → still sharing.
  s = await store.setLeg(session.sessionId, { sentToPeer: true, sentToServer: true });
  assert.equal(s.phase, 'sharing');

  // Peer VRC arrives → complete.
  s = await store.setLeg(session.sessionId, { peerVrcReceived: true });
  assert.equal(s.phase, 'complete');

  // A separate session that exhausts its retries → failed with the step.
  const fail = await store.ensureSession(localDid, 'did:peer:4:zCarol');
  let f = fail;
  for (let i = 0; i < 6; i++) {
    f = await store.recordFailure(f.sessionId, 'peer_delivery', 'peer unreachable', 2_000, 6);
  }
  assert.equal(f.phase, 'failed');
  assert.equal(f.failedStep, 'peer_delivery');
  assert.equal(f.lastError, 'peer unreachable');

  await ds.close();
});

// ---------------------------------------------------------------------------
// 2. mintPeerVrc persists a DTG VRC and is idempotent
// ---------------------------------------------------------------------------

function makeIdentityDb(): SqliteDataSource {
  const ds = new SqliteDataSource(':memory:');
  ds.getRawDb().exec('PRAGMA foreign_keys = OFF');
  runMigrations(ds.getRawDb(), MIGRATIONS_DIR);
  return ds;
}

async function makeResolvableIdentity(
  db: DatabaseSync,
  realDid: string,
  role: 'vta',
  custody: 'local' | 'remote',
): Promise<number> {
  const keyDid = didToUuid(realDid);
  const now = Math.floor(Date.now() / 1000);
  const docUuid = custody === 'local'
    ? 'aaaaaaaa-bbbb-cccc-dddd-000000000001'
    : 'aaaaaaaa-bbbb-cccc-dddd-000000000002';
  // identities table no longer has a `did` column — the identity key is
  // `uuid` = didToUuid(realDid), and the real DID string lives in
  // did_documents.did (inserted below). This matches the post-refactor schema.
  db.prepare(
    `INSERT INTO identities (uuid, role, subject_kind, custody, name, created_at, updated_at)
     VALUES (?, ?, 'human', ?, ?, ?, ?)`,
  ).run(keyDid, role, custody, custody === 'local' ? 'Alice' : 'Bob', now, now);
  const id = (db.prepare('SELECT id FROM identities WHERE uuid = ?').get(keyDid) as { id: number }).id;
  db.prepare(
    `INSERT INTO did_documents (identity_id, identity_uuid, did, method, document_json, is_primary, status, uuid, created_at)
     VALUES (?, ?, ?, 'peer4', ?, 1, 'active', ?, ?)`,
  ).run(id, keyDid, realDid, JSON.stringify({ id: realDid }), docUuid, now);
  return id;
}

test('mintPeerVrc stores VRC with DTG w3c_vc_json and is idempotent', async () => {
  const ds = makeIdentityDb();
  const db = ds.getRawDb();
  const localDid = 'did:peer:4:zAlice';
  const remoteDid = 'did:peer:4:zBob';
  await makeResolvableIdentity(db, localDid, 'vta', 'local');
  await makeResolvableIdentity(db, remoteDid, 'vta', 'remote');

  const resolver = new IdentityResolver(db);
  const keys = generateEd25519KeyPair();
  const identity: LocalIdentity = {
    vid: 'zFakeVid',
    did: localDid,
    didDocument: {
      id: localDid,
      verificationMethod: [{ id: `${localDid}#key-1` }],
    } as any,
    signingKeyPair: keys,
    agreementKeyPair: generateEd25519KeyPair(),
  };

  const record = {
    localDid: localDid,
    remoteDid: remoteDid,
    direction: 'bidirectional',
    status: 'established',
    rfiDigest: new Uint8Array([1, 2, 3]),
    rfaReplyDigest: new Uint8Array([4, 5, 6]),
    createdAt: Date.now() / 1000,
    updatedAt: Date.now() / 1000,
  } as any;

  const first = await mintPeerVrc({ dataSource: ds, resolver, identity, record });
  assert.equal(first.success, true, 'first mint should succeed');
  assert.ok(first.w3cVcJson, 'mint should produce a DTG w3c_vc_json');
  assert.ok(first.w3cVcJson!.includes('RelationshipCredential'), 'DTG should be a RelationshipCredential');

  const row = db.prepare(
    "SELECT credential_digest FROM credentials WHERE vc_type = 'vrc' AND w3c_vc_json IS NOT NULL",
  ).get() as { credential_digest: string } | undefined;
  assert.ok(row, 'VRC must be persisted in the credentials table with DTG JSON');

  // Idempotent re-mint (same digest → hit the early-return path): the
  // function's idempotent branch returns { success: true } WITHOUT a fresh
  // w3cVcJson — it does not re-mint. The contract we assert is idempotency:
  // success + the persisted row count stays 1 (no duplicate credential row).
  // This is the DTG-output-preservation guarantee: the first mint's JSON
  // remains on the single persisted row, matched by `SELECT ... LIMIT 1`
  // inside mintPeerVrc.
  const second = await mintPeerVrc({ dataSource: ds, resolver, identity, record });
  assert.equal(second.success, true, 're-mint should be an idempotent success');

  const count = db.prepare("SELECT COUNT(*) AS c FROM credentials WHERE vc_type = 'vrc'")
    .get() as { c: number };
  assert.equal(count.c, 1, 're-mint must not duplicate the credential row');

  ds.close(); // closes the underlying DatabaseSync (raw `db` handle shares it)
});
