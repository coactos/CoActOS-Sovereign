/**
 * The app database. SQLite by default (docs/plan.md §6); Postgres is kept as a
 * legacy option behind `COACTOS_DB=postgres`. Services talk to the `Db` interface
 * (`server/src/db/sqlite.ts`), which the pg pool also satisfies.
 */
import type { Config } from '../config.js';
import { createSqliteDb, migrateSqlite, waitForDatabase as waitSqlite, type Db } from './sqlite.js';
import { createPool, databaseUrl, migrate as migratePg, waitForDatabase as waitPg } from './pg.js';

export type { Db, DbClient, QueryResult } from './sqlite.js';
export { toSqlite } from './sqlite.js';

export function createDatabase(config: Config): Db {
  return config.dbKind === 'postgres'
    ? createPool(databaseUrl(config))
    : createSqliteDb(config.databaseFile);
}

export async function waitForDatabase(db: Db, config: Config): Promise<void> {
  if (config.dbKind === 'postgres') return waitPg(db);
  return waitSqlite(db);
}

export async function migrate(db: Db, config: Config, migrationsDir?: string): Promise<string[]> {
  if (config.dbKind === 'postgres') return migratePg(db, migrationsDir);
  return migrateSqlite(db, migrationsDir);
}
