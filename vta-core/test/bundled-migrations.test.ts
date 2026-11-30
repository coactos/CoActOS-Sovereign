/**
 * The bundled migrations must produce exactly the schema the stack's SQLite
 * migrator (@p2p-trust-stack/core/db/migrate.js) produces, and the repositories
 * must run through a DataSource on top of it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { runMigrations } from '@p2p-trust-stack/core/db/migrate.js';
import { getMigrationsDir } from '@p2p-trust-stack/core/db/migrations-dir.js';
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import { runBundledTrustMigrations } from '../src/db/run-bundled-migrations.ts';
import { TRUST_MIGRATIONS, TRUST_SCHEMA_VERSION } from '../src/db/trust-migrations.generated.ts';

const migrationsDir = getMigrationsDir();

const SCHEMA_SQL =
  "SELECT type || ':' || name || ':' || sql AS s FROM sqlite_master WHERE sql IS NOT NULL AND name != 'schema_migrations' ORDER BY type, name";

function newDataSource(): { ds: SqliteDataSource } {
  return { ds: new SqliteDataSource(':memory:') };
}

test('bundle contains every vendored migration', () => {
  assert.equal(TRUST_MIGRATIONS.length, 20);
  assert.equal(TRUST_SCHEMA_VERSION, 24);
});

test('bundled migrations produce the same schema as src/db/migrate.ts', async () => {
  const reference = new DatabaseSync(':memory:');
  runMigrations(reference, migrationsDir);

  const { ds } = newDataSource();
  const applied = await runBundledTrustMigrations(ds);

  assert.equal(applied.length, 20);
  const ours = (await ds.all<{ s: string }>(SCHEMA_SQL)).map((r) => r.s);
  const theirs = (reference.prepare(SCHEMA_SQL).all() as { s: string }[]).map((r) => r.s);
  assert.ok(theirs.length > 20, `reference schema unexpectedly small (${theirs.length})`);
  assert.deepEqual(ours, theirs);
});

test('second run is a no-op and the schema version is recorded once', async () => {
  const { ds } = newDataSource();
  await runBundledTrustMigrations(ds);
  assert.deepEqual(await runBundledTrustMigrations(ds), []);
  const rows = await ds.all<{ filename: string }>(
    "SELECT filename FROM schema_migrations WHERE filename LIKE '__schema_version__:%'",
  );
  assert.deepEqual(rows.map((r) => r.filename), [`__schema_version__:${TRUST_SCHEMA_VERSION}`]);
});

test('refuses a trust DB written by a newer schema', async () => {
  const { ds } = newDataSource();
  await runBundledTrustMigrations(ds);
  await ds.run("UPDATE schema_migrations SET filename = '__schema_version__:99' WHERE filename LIKE '__schema_version__:%'");
  await assert.rejects(runBundledTrustMigrations(ds), /newer than this app/);
});

test('identities repository round-trips through the DataSource', async () => {
  const { ds } = newDataSource();
  await runBundledTrustMigrations(ds);
  const uuid = await identitiesRepo.create(ds, {
    role: 'vta',
    custody: 'local',
    name: 'alice',
    realDid: 'did:scid:vh:1:TestScid',
  } as never);
  const row = await identitiesRepo.findByUuid(ds, uuid);
  assert.equal(row?.name, 'alice');
  assert.equal(row?.custody, 'local');
});
