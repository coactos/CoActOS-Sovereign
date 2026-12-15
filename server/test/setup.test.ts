/** Setup: setup code → enrollment → verified founding admin (VTA + CoActOS delegation) → org VTN. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { initSecrets } from '../src/secrets.ts';
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import { parseCoactosLink, signedStatement, encodeLog, InstanceClient } from '@coactos/client-core';
import { primitives } from '@coactos/vta-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
before(async () => { inst = await startInstance(); });
after(async () => { await inst.close(); });

const get = (path: string) => fetch(`${inst.url}${path}`, { redirect: 'manual' });

test('an unconfigured instance says so and redirects to /setup', async () => {
  const wk = await (await get('/.well-known/coactos')).json();
  assert.equal(wk.configured, false);
  assert.equal(wk.domain, inst.domain);
  const home = await get('/');
  assert.equal(home.status, 302);
  assert.equal(home.headers.get('location'), '/setup');
  assert.equal((await get('/setup')).status, 200);
});

test('a wrong setup code is refused', async () => {
  const res = await fetch(`${inst.url}/setup/start`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupCode: 'AAAAA-AAAAA-AAAAA-AAAAA', orgName: 'Evil' }),
  });
  assert.equal(res.status, 403);
});

test('the QR link carries the instance URL and a token', async () => {
  const link = parseCoactosLink(await inst.setupLink('Acme'));
  assert.equal(link.kind, 'setup');
  assert.equal(link.instance, inst.url);
});

test('enrollment is refused when the signature, delegation or log does not belong to the VTA', async () => {
  const ada = await deviceWithVta('Ada');
  const eve = await deviceWithVta('Eve');
  const adaCtx = await ada.vta.provisionContext('coactos');
  const eveCtx = await eve.vta.provisionContext('coactos');
  const api = new InstanceClient(inst.url);

  const attempt = async (tamper: 'signature' | 'delegation' | 'log') => {
    const { token } = parseCoactosLink(await inst.setupLink('Acme'));
    const ch = await api.setupChallenge(token);
    const statement = signedStatement('setup', ch.domain, ch.nonce, ada.did);
    const signer = tamper === 'signature' ? eveCtx : adaCtx;
    return api.setupEnroll({
      token, name: 'Ada', did: ada.did,
      rotationLog: encodeLog(await (tamper === 'log' ? eve : ada).vta.rotationLog()),
      delegation: tamper === 'delegation' ? eveCtx.delegation : adaCtx.delegation,
      signature: Buffer.from(primitives.signEd25519(new TextEncoder().encode(statement), signer.signingKeyPair.secretKey)).toString('base64'),
    }).then(() => 'accepted', (e) => e.status);
  };
  assert.equal(await attempt('signature'), 400);
  assert.equal(await attempt('delegation'), 400);
  assert.equal(await attempt('log'), 400);
  assert.equal((await (await get('/.well-known/coactos')).json()).configured, false);
});

test('a verified founding admin creates the organization and can sign in', async () => {
  const ada = await deviceWithVta('Ada Lovelace');
  const link = await inst.setupLink('Acme Co-op');
  const joined = await ada.client.useLink(link, 'Ada Lovelace');
  assert.deepEqual(joined, { instance: inst.url, orgName: 'Acme Co-op', role: 'founding_admin' });

  const wk = await (await get('/.well-known/coactos')).json();
  assert.equal(wk.configured, true);
  assert.ok(wk.vtnDid.startsWith('did:peer:4'), 'org VTN uses did:peer:4');

  // Trust DB: remote human VTA with its log and delegation; founding admin of the VTN; no private keys.
  const { ds } = inst.env.trust;
  const admin = await identitiesRepo.findByRealDid(ds, ada.did);
  assert.equal(admin?.custody, 'remote');
  assert.equal(admin?.subjectKind, 'human');
  assert.equal(inst.env.trust.rotationLogs.getLog(ada.did).length, 1);
  const vtn = await identitiesRepo.findByRealDid(ds, wk.vtnDid);
  const memberships = await ds.all<{ role: string; status: string }>(
    'SELECT role, status FROM memberships WHERE member_identity_uuid = ? AND community_identity_uuid = ?', admin!.uuid, vtn!.uuid);
  assert.deepEqual(memberships.map((m) => ({ ...m })), [{ role: 'founding_admin', status: 'active' }]);
  assert.equal((await ds.get<{ n: number }>('SELECT count(*) AS n FROM keys WHERE identity_uuid = ? AND encrypted_secret_key IS NOT NULL', admin!.uuid))!.n, 0);
  assert.equal((await ds.get<{ n: number }>("SELECT count(*) AS n FROM credentials WHERE vc_type = 'delegation' AND subject_identity_uuid = ?", admin!.uuid))!.n, 1);

  // Signs in with the context key; is the org admin.
  const me = await ada.client.client(inst.url).me(await ada.client.accessToken(inst.url));
  assert.deepEqual([me.displayName, me.isOrgAdmin, me.org.name], ['Ada Lovelace', true, 'Acme Co-op']);

  // One-time: code destroyed and never regenerated; further setup refused.
  assert.equal(existsSync(join(inst.env.secretsDir, 'setup_code')), false);
  assert.deepEqual(initSecrets(inst.env.secretsDir), []);
  assert.equal((await fetch(`${inst.url}/setup/start`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"setupCode":"x","orgName":"Again"}' })).status, 409);
  assert.equal((await get('/setup')).status, 302);
});

test('health check reports both databases and the build version', async () => {
  const health = await (await get('/healthz')).json();
  assert.equal(health.ok, true);
  assert.equal(typeof health.version, 'string');
});
