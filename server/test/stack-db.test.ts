/**
 * Proves the published P2P Trust Stack's DB layer works end-to-end in this
 * environment: open a SQLite DataSource from the package, apply the stack's own
 * migrations (schema 24), and query the result. The server trust layer ports
 * onto exactly this (plan §13/§15).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteDataSource, runMigrations, getMigrationsDir } from '../src/stack/index.js';

test('published stack: open + migrate + query a SQLite database', async () => {
  const ds = new SqliteDataSource(':memory:');
  try {
    // On SQLite the sync `runMigrations` is the correct runner; the async
    // `runDataSourceMigrations` uses Postgres-only ledger SQL (UPSTREAM U3).
    const applied = runMigrations(ds.getRawDb(), getMigrationsDir());
    assert.ok(applied.length >= 20, `expected the stack's migrations to apply, got ${applied.length}`);

    const identities = await ds.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'identities'",
    );
    assert.equal(identities?.name, 'identities', 'identities table exists after migrations');

    const creds = await ds.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'credentials'",
    );
    assert.equal(creds?.name, 'credentials', 'credentials table exists (L3)');
  } finally {
    await ds.close();
  }
});
