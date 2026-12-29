/**
 * Test support. Tests get a fresh in-memory SQLite app DB per call (the app DB
 * is SQLite — docs/plan.md §6), so no external database is needed.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSqliteDb, migrateSqlite, type Db } from '../src/db/sqlite.ts';
import { openTrustDb, type TrustDb } from '../src/trust/trust-db.ts';
import { createServer } from 'node:net';
import { InstanceClient } from '@coactos/client-core';
import { proveRestoreWords } from '../../app-core/src/device-backup.ts';
import type { FastifyInstance } from 'fastify';
import { initSecrets, readSecret } from '../src/secrets.ts';
import { buildApp } from '../src/app.ts';

export interface TestEnv {
  db: Db;
  trust: TrustDb;
  secretsDir: string;
  cleanup(): Promise<void>;
}

export async function createTestEnv(): Promise<TestEnv> {
  // The app DB is SQLite now (docs/plan.md §6): a fresh in-memory DB per env,
  // so tests need no external database.
  const db = createSqliteDb(':memory:');
  migrateSqlite(db);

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
export async function startInstance(domain = 'org.example.com', opts: { authRequestsPerMinute?: number; requestsPerMinute?: number; writesPerMinute?: number; webDir?: string; push?: import('../src/push/push.ts').PushSender; directoryUrl?: string; stripeApi?: string; agentsToken?: string; dataDir?: string; control?: { url: string | undefined; token: string | undefined }; onClaimed?: (info: { domain: string; vtnDid: string }) => void | Promise<void> } = {}): Promise<RunningInstance> {
  const env = await createTestEnv();
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  // Tests make many calls quickly from one address; the per-IP and per-member limits have their own test.
  const app = await buildApp({ db: env.db, trust: env.trust, secretsDir: env.secretsDir, domain, publicUrl: url, requestsPerMinute: 100_000, writesPerMinute: 100_000, ...opts, ...(process.env.COACTOS_TEST_LOG ? { logger: true as const } : {}) });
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

/** For tests whose groups are started by ordinary members: an admin opens group.create, which is for organization admins by default. */
export async function letMembersCreateGroups(inst: RunningInstance, adminToken: string): Promise<void> {
  await new InstanceClient(inst.url).setRule(adminToken, null, 'group.create', { actor_is_verified_member: true });
}

/** What the phone does with the 24 words: prove it holds their keys, and get the identity back. */
export async function proveAndRestore(inst: RunningInstance, mnemonic: string): Promise<{ did: string; rotationLog: string[] }> {
  const api = new InstanceClient(inst.url);
  const { nonce, domain } = await api.restoreChallenge();
  return api.restoreIdentity({ nonce, ...await proveRestoreWords({ mnemonic, domain, nonce }) });
}
