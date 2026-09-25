/**
 * Test support. Tests that need Postgres get a fresh database per call from
 * TEST_DATABASE_URL (default: the disposable container started by
 * `npm run test:pg-up`), dropped again on cleanup.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { createPool, migrate, type Db } from '../src/db/pg.ts';
import { openTrustDb, type TrustDb } from '../src/trust/trust-db.ts';
import { initSecrets } from '../src/secrets.ts';

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres:test@127.0.0.1:55432/postgres';

export interface TestEnv {
  db: Db;
  trust: TrustDb;
  secretsDir: string;
  cleanup(): Promise<void>;
}

export async function createTestEnv(): Promise<TestEnv> {
  const dbName = `coactos_test_${randomBytes(6).toString('hex')}`;
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${dbName}`);
  await admin.end();

  const url = new URL(TEST_DATABASE_URL);
  url.pathname = `/${dbName}`;
  const db = createPool(url.toString());
  await migrate(db);

  const secretsDir = mkdtempSync(join(tmpdir(), 'coactos-secrets-'));
  initSecrets(secretsDir);
  const trust = await openTrustDb(':memory:');

  return {
    db,
    trust,
    secretsDir,
    async cleanup() {
      await db.end();
      await trust.close();
      rmSync(secretsDir, { recursive: true, force: true });
      const a = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
      await a.end();
    },
  };
}
