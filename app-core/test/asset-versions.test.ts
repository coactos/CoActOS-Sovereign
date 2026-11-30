/**
 * How an asset's content is bound, and its version chain (open item 1 / D-21).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { AppStore } from '../src/index.ts';

const open = () => AppStore.open(new SqliteDataSource(':memory:'));

test('an asset is a reference by default, pinned on request, and starts at version 1', async () => {
  const store = await open();
  const loose = await store.createAsset({ kind: 'external', name: 'Budget', contentRef: 'https://docs.example/b' });
  assert.equal(loose.binding, 'reference');
  assert.equal(loose.version, 1);
  assert.equal((await store.listAssetVersions(loose.uuid)).length, 1);

  const pinned = await store.createAsset({
    kind: 'file', name: 'Charter.pdf', contentRef: '/docs/charter.pdf', contentDigest: 'sha256:v1', binding: 'pinned',
  });
  assert.equal(pinned.binding, 'pinned');
  assert.equal(pinned.contentDigest, 'sha256:v1');
});

test('a new version supersedes the old; the chain keeps both and an attestation follows its version', async () => {
  const store = await open();
  const a = await store.createAsset({
    kind: 'file', name: 'Charter.pdf', contentRef: '/docs/charter.pdf', contentDigest: 'sha256:v1', binding: 'pinned',
  });
  await store.setAssetAttestation(a.uuid, 'cred-v1', 'sha256:v1');

  const v2 = await store.addAssetVersion(a.uuid, {
    contentRef: '/docs/charter-v2.pdf', contentDigest: 'sha256:v2', note: 'Board revision',
  });
  assert.equal(v2.version, 2);
  assert.equal(v2.binding, 'pinned');
  assert.equal(v2.note, 'Board revision');

  const after = (await store.getAsset(a.uuid))!;
  assert.equal(after.version, 2);
  assert.equal(after.contentRef, '/docs/charter-v2.pdf');
  assert.equal(after.contentDigest, 'sha256:v2');
  assert.equal(after.attestationUuid, null, 'the old attestation does not cover the new version');

  const chain = await store.listAssetVersions(a.uuid);
  assert.deepEqual(chain.map((v) => v.version), [1, 2]);
  assert.equal(chain[0].attestationUuid, 'cred-v1', 'v1 keeps the attestation made against it');
  assert.equal(chain[0].contentDigest, 'sha256:v1');

  await store.setAssetAttestation(a.uuid, 'cred-v2', 'sha256:v2');
  assert.deepEqual((await store.listAssetVersions(a.uuid)).map((v) => v.attestationUuid), ['cred-v1', 'cred-v2']);
});

test('binding can change with a version, and a reference version needs no digest', async () => {
  const store = await open();
  const a = await store.createAsset({ kind: 'file', name: 'Notes.md', contentRef: '/docs/notes.md' });
  assert.equal(a.binding, 'reference');
  const v2 = await store.addAssetVersion(a.uuid, { contentDigest: 'sha256:abc', binding: 'pinned' });
  assert.equal(v2.binding, 'pinned');
  assert.equal(v2.contentRef, '/docs/notes.md', 'the reference is carried forward when not given');
  assert.equal(v2.contentDigest, 'sha256:abc');
});
