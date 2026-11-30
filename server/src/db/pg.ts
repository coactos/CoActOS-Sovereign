/**
 * App database: the bundled Postgres, via the standard `pg` driver.
 *
 * Migrations in server/migrations/*.sql are applied in filename order at
 * startup, each in its own transaction, under an advisory lock so that two
 * app processes starting together cannot both migrate.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import type { Config } from '../config.js';
import type { Db } from './sqlite.js';
import { readSecret } from '../secrets.js';

const MIGRATIONS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
const MIGRATION_LOCK_ID = 7_420_031; // arbitrary, stable

export type { Db, DbClient } from './sqlite.js';

export function databaseUrl(config: Config): string {
  if (config.databaseUrl) return config.databaseUrl;
  const password = encodeURIComponent(readSecret(config.secretsDir, 'postgres_password'));
  const { host, port, user, database } = config.pg;
  return `postgres://${encodeURIComponent(user)}:${password}@${host}:${port}/${encodeURIComponent(database)}`;
}

export function createPool(url: string): Db {
  return new pg.Pool({ connectionString: url, max: 10 }) as unknown as Db;
}

/** Wait for Postgres to accept connections (it may still be starting in the compose stack). */
export async function waitForDatabase(db: Db, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await db.query('SELECT 1');
      return;
    } catch (err) {
      if (Date.now() > deadline) throw new Error(`Postgres not reachable: ${(err as Error).message}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

export async function migrate(db: Db, migrationsDir = MIGRATIONS_DIR): Promise<string[]> {
  const client = await db.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    await client.query('CREATE SCHEMA IF NOT EXISTS app');
    await client.query(`
      CREATE TABLE IF NOT EXISTS app.schema_migrations (
        filename   text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`);
    const done = new Set(
      (await client.query<{ filename: string }>('SELECT filename FROM app.schema_migrations')).rows.map((r) => r.filename),
    );
    const applied: string[] = [];
    for (const filename of readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort()) {
      if (done.has(filename)) continue;
      await client.query('BEGIN');
      try {
        await client.query(readFileSync(join(migrationsDir, filename), 'utf8'));
        await client.query('INSERT INTO app.schema_migrations (filename) VALUES ($1)', [filename]);
        await client.query('COMMIT');
        applied.push(filename);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`App DB migration failed: ${filename}: ${(err as Error).message}`);
      }
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]).catch(() => {});
    client.release();
  }
}
