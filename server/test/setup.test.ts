/** End-to-end setup: setup code → enrollment session → verified founding admin → org VTN. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { initSecrets, readSecret } from '../src/secrets.ts';
import { setupStatement } from '../src/setup/setup-service.ts';
import * as identitiesRepo from '../../src/db/repositories/identities-repo.ts';
import { createSimulatedVta, encodeLog, parseEnrollUrl, signStatement } from '../scripts/device-sim.ts';
import { createTestEnv, type TestEnv } from './helpers.ts';

const DOMAIN = 'org.example.com';
let env: TestEnv;
let app: FastifyInstance;

before(async () => {
  env = await createTestEnv();
  app = await buildApp({ db: env.db, trust: env.trust, secretsDir: env.secretsDir, domain: DOMAIN, publicUrl: `https://${DOMAIN}` });
});
after(async () => {
  await app.close();
  await env.cleanup();
});

async function startSession(orgName = 'Acme Co-op') {
  const res = await app.inject({
    method: 'POST', url: '/setup/start',
    payload: { setupCode: readSecret(env.secretsDir, 'setup_code'), orgName },
  });
  assert.equal(res.statusCode, 200, res.body);
  return res.json() as { token: string; enrollUrl: string; qrSvg: string };
}

async function deviceEnroll(token: string, opts: { tamper?: 'signature' | 'log' | 'did' } = {}) {
  const challenge = (await app.inject({ method: 'GET', url: `/setup/challenge?token=${encodeURIComponent(token)}` })).json();
  const vta = await createSimulatedVta();
  const other = await createSimulatedVta();
  const statement = setupStatement(challenge.domain, challenge.nonce, vta.did);
  const body = {
    token,
    did: opts.tamper === 'did' ? other.did : vta.did,
    name: 'Ada Lovelace',
    rotationLog: encodeLog(opts.tamper === 'log' ? other : vta),
    signature: signStatement(opts.tamper === 'signature' ? other : vta, statement),
  };
  return { vta, res: await app.inject({ method: 'POST', url: '/setup/enroll', payload: body }) };
}

test('an unconfigured instance says so and redirects to /setup', async () => {
  const wk = (await app.inject({ method: 'GET', url: '/.well-known/coactos' })).json();
  assert.equal(wk.configured, false);
  assert.equal(wk.domain, DOMAIN);
  const home = await app.inject({ method: 'GET', url: '/' });
  assert.equal(home.statusCode, 302);
  assert.equal(home.headers.location, '/setup');
  assert.equal((await app.inject({ method: 'GET', url: '/setup' })).statusCode, 200);
});

test('a wrong setup code is refused', async () => {
  const res = await app.inject({ method: 'POST', url: '/setup/start', payload: { setupCode: 'AAAAA-AAAAA-AAAAA-AAAAA', orgName: 'Evil' } });
  assert.equal(res.statusCode, 403);
});

test('the QR link carries the instance URL and a token', async () => {
  const s = await startSession();
  const { instance, token } = parseEnrollUrl(s.enrollUrl);
  assert.equal(instance, `https://${DOMAIN}`);
  assert.equal(token, s.token);
  assert.match(s.qrSvg, /^<svg/);
});

for (const tamper of ['signature', 'log', 'did'] as const) {
  test(`enrollment is rejected when the ${tamper} does not match the VTA`, async () => {
    const s = await startSession();
    const { res } = await deviceEnroll(s.token, { tamper });
    assert.equal(res.statusCode, 400, res.body);
    assert.equal((await app.inject({ method: 'GET', url: '/.well-known/coactos' })).json().configured, false);
  });
}

test('a verified founding admin creates the organization', async () => {
  const s = await startSession('Acme Co-op');
  const { vta, res } = await deviceEnroll(s.token);
  assert.equal(res.statusCode, 200, res.body);
  const out = res.json();
  assert.equal(out.orgName, 'Acme Co-op');
  assert.ok(out.vtnDid.startsWith('did:peer:4'), 'org VTN uses did:peer:4');

  // Trust DB: the admin is a remote (public-key-only) human VTA with its rotation log,
  // and the founding admin of the org VTN.
  const admin = await identitiesRepo.findByRealDid(env.trust.ds, vta.did);
  assert.equal(admin?.custody, 'remote');
  assert.equal(admin?.subjectKind, 'human');
  assert.equal(env.trust.rotationLogs.getLog(vta.did).length, vta.log.length);
  const secretRows = await env.trust.ds.get<{ n: number }>(
    'SELECT count(*) AS n FROM keys WHERE identity_uuid = ? AND encrypted_secret_key IS NOT NULL', admin!.uuid,
  );
  assert.equal(secretRows!.n, 0, 'the instance must never hold a member VTA secret key');
  const vtn = await identitiesRepo.findByRealDid(env.trust.ds, out.vtnDid);
  assert.equal(vtn?.role, 'vtn');
  const memberships = await env.trust.ds.all<{ role: string; status: string }>(
    'SELECT role, status FROM memberships WHERE member_identity_id = ? AND community_identity_id = ?', admin!.id, vtn!.id,
  );
  assert.deepEqual(memberships.map((m) => ({ ...m })), [{ role: 'founding_admin', status: 'active' }]);

  // App DB + discovery + status.
  const wk = (await app.inject({ method: 'GET', url: '/.well-known/coactos' })).json();
  assert.deepEqual([wk.configured, wk.orgName, wk.vtnDid], [true, 'Acme Co-op', out.vtnDid]);
  const status = (await app.inject({ method: 'GET', url: `/setup/status?token=${encodeURIComponent(s.token)}` })).json();
  assert.equal(status.completed, true);
  const member = (await env.db.query('SELECT display_name, is_org_admin FROM app.members WHERE did = $1', [vta.did])).rows[0];
  assert.deepEqual(member, { display_name: 'Ada Lovelace', is_org_admin: true });

  // Setup is one-time: code destroyed and never regenerated, further setup refused.
  assert.equal(existsSync(join(env.secretsDir, 'setup_code')), false);
  assert.deepEqual(initSecrets(env.secretsDir), [], 'init must not mint a new setup code after setup');
  assert.equal(existsSync(join(env.secretsDir, 'setup_code')), false);
  assert.equal((await app.inject({ method: 'POST', url: '/setup/start', payload: { setupCode: 'x', orgName: 'Again' } })).statusCode, 409);
  assert.equal((await app.inject({ method: 'GET', url: '/setup' })).statusCode, 302);
  const reuse = await deviceEnroll(s.token);
  assert.equal(reuse.res.statusCode, 409);
});

test('health check reports both databases', async () => {
  const res = await app.inject({ method: 'GET', url: '/healthz' });
  assert.deepEqual(res.json(), { ok: true });
});
