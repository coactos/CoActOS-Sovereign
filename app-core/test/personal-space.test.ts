/**
 * The CoActOS app DB: the device's PersonalSpace + its asset registry (P3a).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore, APP_MIGRATIONS, APP_SCHEMA_VERSION, runAppMigrations } from '../src/index.ts';

const open = () => AppStore.open(new SqliteDataSource(':memory:'));

test('open() migrates the app DB and creates exactly one PersonalSpace', async () => {
  const store = await open();
  assert.equal(store.schemaVersion, APP_SCHEMA_VERSION);
  const personal = await store.personalSpace();
  assert.ok(personal, 'a PersonalSpace exists');
  assert.equal(personal!.kind, 'personal');
  assert.equal(personal!.name, 'Personal');
  // Idempotent: opening again must not create a second personal Space.
  const again = await store.ensurePersonalSpace();
  assert.equal(again.uuid, personal!.uuid);
  assert.equal((await store.listSpaces()).length, 1);
});

test('assets live in the PersonalSpace with a content locator and status', async () => {
  const store = await open();
  const file = await store.createAsset({ kind: 'file', name: 'Charter.pdf', contentRef: '/docs/charter.pdf', mime: 'application/pdf' });
  const doc = await store.createAsset({ kind: 'external', name: 'Budget', contentRef: 'https://docs.google.com/…' });
  assert.equal(file.spaceUuid, (await store.personalSpace())!.uuid);
  assert.equal(file.status, 'active');

  let list = await store.listAssets();
  assert.deepEqual(list.map((a) => a.name).sort(), ['Budget', 'Charter.pdf']);

  // Soft-delete drops it from the listing.
  await store.setAssetStatus(doc.uuid, 'deleted');
  list = await store.listAssets();
  assert.deepEqual(list.map((a) => a.name), ['Charter.pdf']);
  assert.equal((await store.getAsset(doc.uuid))!.status, 'deleted');
});

test('an asset can carry the stack attestation (VSC) that proves its origin', async () => {
  const store = await open();
  const a = await store.createAsset({ kind: 'file', name: 'Scan.jpg', contentRef: '/pics/scan.jpg' });
  assert.equal(a.attestationUuid, null);
  await store.setAssetAttestation(a.uuid, 'vc-uuid-123', 'sha256:abcd');
  const updated = (await store.getAsset(a.uuid))!;
  assert.equal(updated.attestationUuid, 'vc-uuid-123');
  assert.equal(updated.contentDigest, 'sha256:abcd');
});

test('sharing is per-subject, revocable, and re-grantable', async () => {
  const store = await open();
  const a = await store.createAsset({ kind: 'file', name: 'Plan.md', contentRef: '/plan.md' });

  await store.grant(a.uuid, 'connection', 'did:scid:vh:1:peer');
  await store.grant(a.uuid, 'space', 'space-uuid-9');
  assert.equal((await store.listPermissions(a.uuid)).length, 2);
  assert.deepEqual((await store.sharedAssets()).map((x) => x.uuid), [a.uuid]);
  assert.equal((await store.summary()).shared, 1);

  // Revoking one subject leaves the other; revoking all un-shares the asset.
  await store.revoke(a.uuid, 'connection', 'did:scid:vh:1:peer');
  assert.deepEqual((await store.listPermissions(a.uuid)).map((p) => p.subjectKind), ['space']);
  await store.revoke(a.uuid, 'space', 'space-uuid-9');
  assert.equal((await store.sharedAssets()).length, 0);
  assert.equal((await store.summary()).shared, 0);

  // Re-granting the same subject revives the existing row (no duplicate).
  await store.grant(a.uuid, 'connection', 'did:scid:vh:1:peer');
  const perms = await store.listPermissions(a.uuid);
  assert.equal(perms.length, 1);
  assert.equal(perms[0].revokedAt, null);
});

test('the migrations are idempotent and the summary counts what is there', async () => {
  const ds = new SqliteDataSource(':memory:');
  assert.deepEqual(await runAppMigrations(ds), APP_MIGRATIONS.map((m) => m.filename));
  assert.deepEqual(await runAppMigrations(ds), [], 'second run applies nothing');
  const store = await AppStore.open(ds);
  await store.createAsset({ kind: 'native', name: 'Purpose draft', contentRef: 'object:purpose:1' });
  assert.deepEqual(await store.summary(), { spaces: 1, assets: 1, shared: 0 });
});
