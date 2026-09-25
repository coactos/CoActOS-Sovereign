/**
 * Instance trust DB: SQLite on the `appdata` volume (schema 15) until the
 * lp2ptoip sync moves it into the bundled Postgres (`trust` schema).
 *
 * Holds the org VTN and formal-group VTCs (with their keys, encrypted), member
 * VTAs as custody='remote' (public keys + rotation logs only), memberships,
 * governance, and credentials. Never anyone's private VTA keys.
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { SqliteDataSource } from '../../../src/db/sqlite-data-source.js';
import { IdentityResolver } from '../../../agent-app/src/identity-resolver.js';
import { RotationLogStore } from '../../../src/did/rotation-log-store.js';
import { runBundledTrustMigrations } from '@coactos/vta-core';

export interface TrustDb {
  ds: SqliteDataSource;
  rotationLogs: RotationLogStore;
  close(): Promise<void>;
}

export async function openTrustDb(path: string): Promise<TrustDb> {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const ds = new SqliteDataSource(path);
  // Same migrations (and schema) the agent-app and devices use; see vta-core.
  await runBundledTrustMigrations(ds);
  const raw = ds.getRawDb();
  const rotationLogs = new RotationLogStore(raw, new IdentityResolver(raw));
  return { ds, rotationLogs, close: () => ds.close() };
}
