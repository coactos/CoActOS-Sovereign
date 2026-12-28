/** Admins update their server through its host. The host here is the real control service, with a pretend computer. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';
import { InstanceClient } from '@coactos/client-core';
import { buildApp as buildControl } from '../../control/src/app.ts';
import { openDb } from '../../control/src/db.ts';

const db = openDb(':memory:');
const did: string[] = [];
const step = (name: string) => async () => { did.push(name); };
const control = buildControl(db, {
  adminToken: 'admin', currentVersion: '1.0.0', releases: async () => ({ newest: '9.0.0', list: [{ version: '9.0.0', date: '2030-01-01', security: true, notes: ['News'] }] }),
  updateHost: { current: async () => null, fetch: step('fetch'), copy: step('copy'), start: step('start'), back: step('back'), answers: async () => true },
});
let inst: RunningInstance;
let api: InstanceClient;
let ada: Awaited<ReturnType<typeof deviceWithVta>>;
let bob: Awaited<ReturnType<typeof deviceWithVta>>;
let adaToken: string;
let bobToken: string;
const cfg = { url: undefined as string | undefined, token: undefined as string | undefined };

before(async () => {
  const url = await control.listen({ host: '127.0.0.1', port: 0 });
  const made = (await control.inject({ method: 'POST', url: '/api/v1/tenants', headers: { authorization: 'Bearer admin' }, payload: { orgName: 'Acme', email: 'a@a.dev' } })).json();
  db.raw.prepare("UPDATE tenants SET version = '1.0.11', status = 'active' WHERE domain = ?").run(made.domain);
  const { token } = db.raw.prepare('SELECT token FROM tenants WHERE domain = ?').get(made.domain) as { token: string };
  inst = await startInstance(made.domain, { control: { url, token } });
  api = new InstanceClient(inst.url);
  ada = await deviceWithVta('Ada'); bob = await deviceWithVta('Bob');
  await ada.client.useLink(await inst.setupLink('Acme'), 'Ada');
  adaToken = await ada.client.accessToken(inst.url);
  const invite = await api.createInvite(adaToken);
  await bob.client.useLink(invite.joinUrl, 'Bob');
  bobToken = await bob.client.accessToken(inst.url);
  Object.assign(cfg, { url, token });
});
after(async () => { await inst.close(); await control.close(); });

test('only an admin sees and starts an update, and the log says who and which', async () => {
  await assert.rejects(api.serverUpdate(bobToken), { status: 403 });
  await assert.rejects(api.startServerUpdate(bobToken, '9.0.0'), { status: 403 });
  const seen = await api.serverUpdate(adaToken);
  assert.deepEqual([seen.hosted, seen.version, seen.newest, seen.security, seen.releases[0].notes], [true, '1.0.11', '9.0.0', true, ['News']]);
  await assert.rejects(api.startServerUpdate(adaToken, '8.0.0'), { status: 409 });
  await assert.rejects(api.startServerUpdate(adaToken, '9.0.0; reboot'), { status: 400 });
  assert.deepEqual(did, []);
  assert.equal((await api.startServerUpdate(adaToken, '9.0.0')).job?.state, 'running');
  await new Promise((ok) => setTimeout(ok, 50));
  const after = await api.serverUpdate(adaToken);
  assert.deepEqual([after.version, after.newest, after.job?.state], ['9.0.0', null, 'done']);
  assert.deepEqual(did, ['fetch', 'copy', 'start']);
  const { entries } = await api.auditLog(adaToken);
  const e = entries.filter((x) => x.route === '/api/v1/org/server-update');
  assert.ok(e.some((x) => x.status === 200 && x.who?.displayName === 'Ada' && x.params.version === '9.0.0'));
  assert.ok(e.some((x) => x.status === 403 && x.who?.displayName === 'Bob'));
});

test('a server with no host, or one its host does not know yet, just has nothing to press', async () => {
  for (const control of [undefined, { url: cfg.url, token: 'the old one for all' }]) {
    const other = await startInstance('else.example.com', { control });
    const cleo = await deviceWithVta('Cleo');
    await cleo.client.useLink(await other.setupLink('Else'), 'Cleo');
    const token = await cleo.client.accessToken(other.url);
    const client = new InstanceClient(other.url);
    assert.equal((await client.serverUpdate(token)).hosted, false);
    await assert.rejects(client.startServerUpdate(token, '9.0.0'), { status: 409 });
    await other.close();
  }
});
