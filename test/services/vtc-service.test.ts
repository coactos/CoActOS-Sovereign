/**
 * Integration tests for the DB-backed VTC/VTN creation service
 * (src/services/vtc.ts) — verifies a real did:peer:4 DID document is
 * minted and persisted alongside the community identity.
 *
 * Run with:
 *   node --experimental-strip-types --loader ./test-loader.mjs --test test/services/vtc-service.test.ts
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { runMigrations } from '../../src/db/migrate.js';
import { SqliteDataSource } from '../../src/db/sqlite-data-source.js';
import * as identitiesRepo from '../../src/db/repositories/identities-repo.js';
import * as didDocumentsRepo from '../../src/db/repositories/did-documents-repo.js';
import * as keysRepo from '../../src/db/repositories/keys-repo.js';
import { createVtc } from '../../src/services/vtc.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = join(__dirname, '..', '..', 'src', 'db', 'migrations');

function makeDb(): SqliteDataSource {
  const ds = new SqliteDataSource(':memory:');
  runMigrations(ds.getRawDb(), MIGRATIONS_DIR);
  return ds;
}

/** Seed a human, local VTA admin (createVtc requires peerId to be present). */
async function seedAdmin(db: SqliteDataSource): Promise<number> {
  return identitiesRepo.create(db, {
    realDid: 'did:peer:4:zAdminDid',
    role: 'vta',
    subjectKind: 'human',
    custody: 'local',
    name: 'Admin',
    peerId: '12D3KooWTestAdminPeerId',
  });
}

test('createVtc: single founder mints a real did:peer:4 DID and persists a did_documents row', async () => {
  const db = makeDb();
  const adminId = await seedAdmin(db);

  const result = await createVtc(db, {
    name: 'Demo Community',
    kind: 'vtc',
    adminIdentityIds: [adminId],
    threshold: 1,
  });

  const persisted = await didDocumentsRepo.findPrimaryForIdentity(db, result.identity.id);
  assert.ok(persisted, 'primary did_documents row must exist');
  assert.ok(persisted!.did.startsWith('did:peer:4'), `expected did:peer:4, got ${persisted!.did}`);
  assert.equal(persisted!.method, 'peer4');
  assert.equal(persisted!.identityId, result.identity.id);
  assert.equal(persisted!.isPrimary, 1);

  const keys = await keysRepo.findByIdentity(db, result.identity.id);
  const types = new Set(keys.map((k) => k.keyType));
  assert.ok(types.has('ed25519'), 'ed25519 key must exist');
  assert.ok(types.has('x25519'), 'x25519 key must exist');
});

test('createVtc: kind=vtn persists a DID document for a VTN identity', async () => {
  const db = makeDb();
  const adminId = await seedAdmin(db);

  const result = await createVtc(db, {
    name: 'Demo VTN',
    kind: 'vtn',
    adminIdentityIds: [adminId],
    threshold: 1,
  });

  assert.equal(result.identity.role, 'vtn');

  const persisted = await didDocumentsRepo.findPrimaryForIdentity(db, result.identity.id);
  assert.ok(persisted, 'primary did_documents row must exist');
  assert.ok(persisted!.did.startsWith('did:peer:4'));
});
