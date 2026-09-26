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
import { createServer } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { initSecrets, readSecret } from '../src/secrets.ts';
import { buildApp } from '../src/app.ts';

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

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

export interface RunningInstance {
  env: TestEnv;
  app: FastifyInstance;
  url: string;
  domain: string;
  /** Operator step: enter the setup code, get the coactos://setup link the QR shows. */
  setupLink(orgName: string): Promise<string>;
  close(): Promise<void>;
}

/** A real instance listening on 127.0.0.1 (so device code talks to it over HTTP). */
export async function startInstance(domain = 'org.example.com', opts: { authRequestsPerMinute?: number; requestsPerMinute?: number; writesPerMinute?: number; webDir?: string; push?: import('../src/chat/chat-service.ts').PushSender } = {}): Promise<RunningInstance> {
  const env = await createTestEnv();
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  // Tests make many calls quickly from one address; the per-IP and per-member limits have their own test.
  const app = await buildApp({ db: env.db, trust: env.trust, secretsDir: env.secretsDir, domain, publicUrl: url, requestsPerMinute: 100_000, writesPerMinute: 100_000, ...opts });
  await app.listen({ host: '127.0.0.1', port });
  return {
    env, app, url, domain,
    async setupLink(orgName) {
      const res = await fetch(`${url}/setup/start`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ setupCode: readSecret(env.secretsDir, 'setup_code'), orgName }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error);
      return j.enrollUrl as string;
    },
    async close() {
      await app.close();
      await env.cleanup();
    },
  };
}
