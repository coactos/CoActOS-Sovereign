/**
 * Instance trust DB: the **stack's** database for this instance — SQLite on the
 * `appdata` volume, opened through `@p2p-trust-stack/core`'s `SqliteDataSource`
 * (the stack's trust schema, 24 as of the pinned 0.2.0).
 *
 * Holds the org VTN and formal-group VTCs (with their keys, encrypted), member
 * VTAs as custody='remote' (public keys + rotation logs only), memberships,
 * governance, and credentials. Never anyone's private VTA keys.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SqliteDataSource } from '@p2p-trust-stack/core/db/sqlite-data-source.js';
import { IdentityResolver } from '@p2p-trust-stack/core/services/identity-resolver.js';
import { RotationLogStore } from '@p2p-trust-stack/core/did/rotation-log-store.js';
import { runMigrations } from '@p2p-trust-stack/core/db/migrate.js';
import { getMigrationsDir } from '@p2p-trust-stack/core/db/migrations-dir.js';
import { applyCoactosRuleCatalog } from './coactos-rule-catalog.js';

export interface TrustDb {
  ds: SqliteDataSource;
  rotationLogs: RotationLogStore;
  close(): Promise<void>;
}

export async function openTrustDb(path: string): Promise<TrustDb> {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const ds = new SqliteDataSource(path);
  const raw = ds.getRawDb();
  raw.exec('PRAGMA foreign_keys = ON');
  raw.exec('PRAGMA journal_mode = WAL');
  // The stack's own migrations (schema 24): the instance trust layer runs on it.
  runMigrations(raw, getMigrationsDir());
  // …and CoActOS's own rule definitions, on this node's policy catalog (D-23).
  applyCoactosRuleCatalog(raw);
  const rotationLogs = new RotationLogStore(raw, new IdentityResolver(raw));
  return { ds, rotationLogs, close: () => ds.close() };
}
