/**
 * Apply the bundled trust-stack migrations through any DataSource.
 *
 * Mirrors src/db/migrate.ts (the SQLite migrator) so a device trust DB has the
 * same `schema_migrations` ledger as one created by the agent-app, but works
 * through the async DataSource interface and needs no filesystem.
 *
 * Divergence from src/db/migrate.ts: the recorded schema version is looked up
 * with a prefix match. Upstream stores `__schema_version__:<n>` but looks up
 * `filename = '__schema_version__'`, so its newer-schema guard never fires.
 */
import type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
import { TRUST_MIGRATIONS, TRUST_SCHEMA_VERSION } from './trust-migrations.generated.js';

const VERSION_PREFIX = '__schema_version__:';

export async function runBundledTrustMigrations(ds: DataSource): Promise<string[]> {
  await ds.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename    TEXT PRIMARY KEY,
      applied_at  INTEGER NOT NULL DEFAULT (unixepoch())
    )
  `);

  const recorded = await ds.get<{ filename: string }>(
    'SELECT filename FROM schema_migrations WHERE filename LIKE ?',
    `${VERSION_PREFIX}%`,
  );
  const recordedVersion = recorded ? parseInt(recorded.filename.slice(VERSION_PREFIX.length), 10) : undefined;
  if (recordedVersion !== undefined && recordedVersion > TRUST_SCHEMA_VERSION) {
    throw new Error(
      `Trust DB schema version (${recordedVersion}) is newer than this app's (${TRUST_SCHEMA_VERSION}).`,
    );
  }

  const applied: string[] = [];
  for (const { filename, sql } of TRUST_MIGRATIONS) {
    if (await ds.get('SELECT 1 FROM schema_migrations WHERE filename = ?', filename)) continue;
    await ds.transaction(async (tx) => {
      try {
        await tx.exec(sql);
        await tx.run('INSERT INTO schema_migrations (filename) VALUES (?)', filename);
      } catch (err) {
        throw new Error(`Migration failed: ${filename}: ${(err as Error).message}`);
      }
    });
    applied.push(filename);
  }

  if (recorded) await ds.run('DELETE FROM schema_migrations WHERE filename = ?', recorded.filename);
  await ds.run(
    'INSERT INTO schema_migrations (filename) VALUES (?)',
    `${VERSION_PREFIX}${TRUST_SCHEMA_VERSION}`,
  );
  return applied;
}
