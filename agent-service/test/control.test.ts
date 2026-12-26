/** The agent service and the control plane: limits come from there, costs are shown there. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../../control/src/app.ts';
import { openDb as openControlDb } from '../../control/src/db.ts';
import type { AgentsView } from '../../control/src/agents.ts';
import { AgentStore } from '../src/agent-store.ts';
import { Control } from '../src/control.ts';
import { openDb } from '../src/db.ts';
import { Hosting } from '../src/hosting.ts';
import { fileMasterKey } from '../src/keys.ts';
import { Service } from '../src/service.ts';

const dir = mkdtempSync(join(tmpdir(), 'coactos-control-'));
const db = openDb(join(dir, 'agents.db'));
const controlDb = openControlDb(':memory:');
const log: string[] = [];
const restarts: string[] = [];
let broken = false;
let clock = Date.now();
const store = new AgentStore(db, join(dir, 'identities'), fileMasterKey(join(dir, 'master.key'), true));
const hosting = new Hosting(db, store, async () => {}, { now: () => clock, log: (l) => log.push(l) });
const service = new Service(db, store, null as never, { now: () => clock });
const kept = new Map<string, string>();
const notes = { get: (k: string) => kept.get(k) ?? null, set: (k: string, v: string) => { kept.set(k, v); } };
const control = new Control(db, store, hosting, service, notes, { now: () => clock, log: (l) => log.push(l) });
const app = buildApp(controlDb, {
  adminToken: 'admin', publicUrl: 'https://control.example.com', provisioner: async (t) => ({ domain: t.domain }),
  upgrader: async (t, version) => { if (broken) throw new Error('docker is down'); restarts.push(`${t.domain} ${version}`); },
});
let url: string;
const ask = async (method: 'GET' | 'PUT' | 'POST' | 'DELETE', path: string, payload?: object) => {
  const r = await app.inject({ method, url: path, headers: { authorization: 'Bearer admin' }, ...(payload ? { payload } : {}) });
  return { status: r.statusCode, ...r.json() };
};
const view = async () => (await ask('GET', '/api/v1/agents')) as unknown as AgentsView;
const sync = async () => { clock += 61_000; await control.tick(); };
const host = (address: string) => hosting.all().find((h) => h.instance === address);
const limits = { slots: 2, mostRunCents: 100, mostMonthCents: 1000 };
const FAR = 'https://org.example.org';
const NEAR = 'https://co-op.coactos.com';

before(async () => { url = await app.listen({ host: '127.0.0.1', port: 0 }); });
after(async () => { await app.close(); controlDb.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });

test('it is connected with a code that works once', async () => {
  assert.equal((await view()).server, 'none');
  await assert.rejects(control.link(url, 'nonsense'), /not valid/);
  const { code, command } = await ask('POST', '/api/v1/agent-host/code');
  assert.match(command, /agents link https:\/\/control\.example\.com [\w-]+$/);
  assert.equal(await control.link(url, code), url);
  await assert.rejects(control.link(url, code), /not valid/);
  assert.ok(!kept.get('control')!.includes('"token"'));
  assert.equal((await view()).server, 'silent');
  await sync();
  assert.equal((await view()).server, 'working');
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/agent-host/sync', headers: { authorization: 'Bearer admin' }, payload: {} })).statusCode, 401);
});

test('an organization hosted there gets its token by itself, one elsewhere is shown a line once', async () => {
  await ask('POST', '/api/v1/tenants', { orgName: 'Co-op', email: 'a@example.org' });
  assert.equal((await ask('PUT', '/api/v1/agent-orgs', { address: 'co-op.coactos.com', ...limits })).line, null);
  assert.deepEqual(restarts, ['co-op.coactos.com 1.0.0']);
  const { line } = await ask('PUT', '/api/v1/agent-orgs', { address: FAR, ...limits, slots: 1 });
  assert.match(line, /^COACTOS_AGENTS_TOKEN=[\w-]{43}$/);
  assert.equal((await view()).orgs[0].now, null);
  await sync();
  assert.equal(host(NEAR)!.slots, 2);
  assert.equal(host(NEAR)!.managed, 1);
  assert.equal(`COACTOS_AGENTS_TOKEN=${await hosting.token(host(FAR)!)}`, line);
  await assert.rejects(hosting.serve(FAR, limits), /control plane/);

  // A change of limits needs no new token and no restart.
  assert.equal((await ask('PUT', '/api/v1/agent-orgs', { address: FAR, ...limits, slots: 3 })).line, null);
  await ask('PUT', '/api/v1/agent-orgs', { address: NEAR, ...limits, slots: 1 });
  await sync();
  assert.deepEqual([host(FAR)!.slots, host(NEAR)!.slots, restarts.length], [3, 1, 1]);
  await sync();
  assert.deepEqual((await view()).orgs.map((o) => [o.address, o.now!.slots, o.now!.managed]), [[NEAR, 1, true], [FAR, 3, true]]);

  const next = await ask('POST', '/api/v1/agent-orgs/token', { address: FAR });
  assert.notEqual(next.line, line);
  await sync();
  assert.equal(`COACTOS_AGENTS_TOKEN=${await hosting.token(host(FAR)!)}`, next.line);
});

test('limits that make no sense are refused', async () => {
  for (const bad of [{ slots: -1 }, { slots: 1.5 }, { slots: '2' }, { mostRunCents: 1 }, { mostMonthCents: 50 }, { address: 'http://org.example.org' }, { address: 'localhost' }]) {
    assert.equal((await ask('PUT', '/api/v1/agent-orgs', { address: FAR, ...limits, ...bad })).status, 400, JSON.stringify(bad));
  }
});

test('a server that cannot be restarted is said so, and tried again on the next save', async () => {
  await ask('POST', '/api/v1/tenants', { orgName: 'Late', email: 'a@example.org' });
  broken = true;
  assert.equal((await ask('PUT', '/api/v1/agent-orgs', { address: 'late.coactos.com', ...limits })).status, 502);
  assert.equal((await view()).orgs.find((o) => o.address === 'https://late.coactos.com')!.unplaced, true);
  broken = false;
  assert.equal((await ask('PUT', '/api/v1/agent-orgs', { address: 'late.coactos.com', ...limits })).status, 200);
  assert.equal((await view()).orgs.find((o) => o.address === 'https://late.coactos.com')!.unplaced, false);
});

test('a suspended or deleted organization has no agents that work', async () => {
  await sync();
  await ask('POST', '/api/v1/tenants/co-op.coactos.com/suspend');
  await sync();
  assert.equal(host(NEAR)!.slots, 0);
  await ask('POST', '/api/v1/tenants/co-op.coactos.com/resume');
  await sync();
  assert.equal(host(NEAR)!.slots, 1);
  await ask('DELETE', '/api/v1/tenants/co-op.coactos.com');
  await sync();
  assert.equal(host(NEAR)!.slots, 0);
});

test('one that was set at the agent server is shown, and can be taken over', async () => {
  await hosting.serve('https://own.example.org', limits);
  await sync();
  assert.deepEqual((await view()).orgs.filter((o) => !o.wanted).map((o) => [o.address, o.now!.managed]), [['https://own.example.org', false]]);
  assert.equal(host('https://own.example.org')!.managed, 0);
  await ask('PUT', '/api/v1/agent-orgs', { address: 'https://own.example.org', ...limits, slots: 1 });
  await sync();
  assert.deepEqual([host('https://own.example.org')!.slots, host('https://own.example.org')!.managed], [1, 1]);
});

test('what everything together costs is shown, with the ceiling that only the agent server sets', async () => {
  db.prepare("INSERT INTO notes (key, value) VALUES ('ceiling', '5000')").run();
  db.prepare(`INSERT INTO runs (id, agent_id, agent_name, state, why, started_at, ended_at, limit_cents, cost_cents, seen, signed_in_at, instance) VALUES ('r', 'gone', 'Gone', 'done', '', ?, ?, 50, 13, '[]', 0, ?)`).run(clock, clock, FAR);
  await sync();
  const v = await view();
  assert.deepEqual([v.spentCents, v.ceilingCents, v.orgs.find((o) => o.address === FAR)!.now!.spentCents], [13, 5000, 13]);
  const page = (await app.inject({ method: 'GET', url: '/admin', headers: { authorization: 'Bearer admin' } })).body;
  assert.match(page, /\$0\.13<\/strong> of \$50\.00/);
  for (const o of controlDb.raw.prepare('SELECT token FROM agent_orgs').all() as Array<{ token: string }>) assert.ok(!page.includes(o.token));
});

test('disconnected, it goes on with the limits it has', async () => {
  const before = hosting.all().map((h) => [h.instance, h.slots]);
  await ask('DELETE', '/api/v1/agent-host');
  await sync();
  assert.match(control.linked()!.note, /Connect it again/);
  assert.deepEqual(hosting.all().map((h) => [h.instance, h.slots]), before);
  control.unlink();
  assert.equal(control.linked(), null);
  assert.ok(hosting.all().every((h) => !h.managed));
});
