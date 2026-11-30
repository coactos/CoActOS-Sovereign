/**
 * The app database: SQLite (docs/plan.md §6). Services talk to the `Db` interface
 * in `server/src/db/sqlite.ts`; there is no external database.
 */
import type { Config } from '../config.js';
import { createSqliteDb, migrateSqlite, waitForDatabase as waitSqlite, type Db } from './sqlite.js';

export type { Db, DbClient, QueryResult } from './sqlite.js';
export { toSqlite } from './sqlite.js';

export function createDatabase(config: Config): Db {
  return createSqliteDb(config.databaseFile);
}

export async function waitForDatabase(db: Db): Promise<void> {
  return waitSqlite(db);
}

export async function migrate(db: Db, migrationsDir?: string): Promise<string[]> {
  return migrateSqlite(db, migrationsDir);
}

