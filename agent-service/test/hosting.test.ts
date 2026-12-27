/** Getting an agent in the app: a member asks, the service makes it, the member signs, and it works. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Anthropic from '@anthropic-ai/sdk';
import { InstanceClient } from '@coactos/client-core';
import type { HostingSettings } from '@coactos/client-core/agent-hosting';
import { startInstance, type RunningInstance } from '../../server/test/helpers.ts';
import { deviceWithVta } from '../../server/scripts/device-sim.ts';
import { AgentStore, DEFAULTS } from '../src/agent-store.ts';
import { ClaudeRunner } from '../src/claude-runner.ts';
import { openDb } from '../src/db.ts';
import { Hosting } from '../src/hosting.ts';
import { fileMasterKey } from '../src/keys.ts';
import { Service } from '../src/service.ts';
import { FakeAnthropic } from './fake-anthropic.ts';

type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
const dir = mkdtempSync(join(tmpdir(), 'coactos-hosting-'));
const db = openDb(join(dir, 'agents.db'));
const log: string[] = [];
const kept = new Map<string, string>();
let clock = Date.now();
let inst: RunningInstance;
let ai: FakeAnthropic;
let ada: Dev; // admin
let ben: Dev; // member
let store: AgentStore;
let hosting: Hosting;
let service: Service;
const api = () => new InstanceClient(inst.url);
const tok = (d = ada) => d.client.accessToken(inst.url);
const settings: HostingSettings = { instructions: 'Be brief.', web: 'none', runCents: 50, monthCents: 500, schedule: null };
const info = async (d = ada) => (await api().agents(await tok(d))).hosting!;
const agents = async () => (await api().agents(await tok())).agents;
const sync = async () => { clock += 61_000; await hosting.tick(); };
const says = (re: RegExp, status?: number) => (e: any) => { assert.match(e.message, re); if (status) assert.equal(e.status, status); return true; };

before(async () => {
  store = new AgentStore(db, join(dir, 'identities'), fileMasterKey(join(dir, 'master.key'), true));
  hosting = new Hosting(db, store, async (a) => { log.push(`forgot ${a.name}`); }, { now: () => clock, log: (l) => log.push(l) });
  // The token is made before the server starts, so its address is a stand-in that is put right below.
  const { token } = await hosting.serve('http://127.0.0.1:1', { slots: 2, mostRunCents: 100, mostMonthCents: 1000 });
  [inst, ai] = [await startInstance('hosted.example.com', { agentsToken: token! }), await new FakeAnthropic().start()];
  db.prepare('DELETE FROM hosts').run();
  db.prepare('INSERT INTO hosts (instance, slots, most_run_cents, most_month_cents, sealed_token) VALUES (?, 2, 100, 1000, ?)')
    .run(inst.url, await store.sealFor(`host:${inst.url}`, Buffer.from(token!, 'base64url')));
  service = new Service(db, store, new ClaudeRunner({ get: (k) => kept.get(k) ?? null, set: (k, v) => { kept.set(k, v); } }, new Anthropic({ apiKey: 'test', baseURL: ai.url, maxRetries: 0 })), { now: () => clock, log: (l) => log.push(l) });
  [ada, ben] = [await deviceWithVta('Ada'), await deviceWithVta('Ben')];
  await ada.client.useLink(await inst.setupLink('Hosted Co-op'), 'Ada');
  await ben.client.useLink((await api().createInvite(await tok(), { maxUses: 1 })).joinUrl, 'Ben');
});
after(async () => { await inst.close(); await ai.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });

test('nothing is offered until the service has been heard from, and only it may ask', async () => {
  assert.equal(await info(), null);
  await assert.rejects(api().orderAgent(await tok(), { name: 'Iris', about: '', settings }), says(/no agent service/, 409));
  await assert.rejects(api().agentHostSync('x'.repeat(43), { limits: { slots: 9, mostRunCents: 1, mostMonthCents: 1 }, has: [], failed: [] }), says(/Sign in/, 401));
  await assert.rejects(api().agentHostSync(await tok(), { limits: { slots: 9, mostRunCents: 1, mostMonthCents: 1 }, has: [], failed: [] }), says(/Sign in/, 401));
  await sync();
  assert.deepEqual(await info(), { slots: 2, mostRunCents: 100, mostMonthCents: 1000, answering: true, used: 0, orders: [] });
  assert.equal((await api().agents(await tok(ben))).hosting, null);
  await assert.rejects(api().orderAgent(await tok(ben), { name: 'Iris', about: '', settings }), says(/./, 403));
  // Bringing one's own agent and hiring one are two rules.
  await api().setRule(await tok(), null, 'agent.sponsor', { actor_is_verified_member: true });
  const all = await api().agents(await tok(ben));
  assert.deepEqual([all.canAdd, all.canHire, all.hosting], [true, false, null]);
  await assert.rejects(api().orderAgent(await tok(ben), { name: 'Iris', about: '', settings }), says(/./, 403));
  await api().setRule(await tok(), null, 'agent.sponsor', { actor_is_org_admin: true });
});

test('what is asked for has to be within the limits', async () => {
  const order = async (s: Partial<HostingSettings>) => api().orderAgent(await tok(), { name: 'Iris', about: '', settings: { ...settings, ...s } });
  await assert.rejects(order({ runCents: 101 }), says(/at most \$1\.00/, 400));
  await assert.rejects(order({ monthCents: 1001 }), says(/at most \$10\.00 a month/));
  await assert.rejects(order({ monthCents: 20 }), says(/cannot be lower/));
  await assert.rejects(order({ web: 'not a site' }), says(/websites/));
  await assert.rejects(order({ schedule: 'daily 25:00 Europe/Oslo' }), says(/09:00/));
  await assert.rejects(order({ runCents: 1.5 }), says(/amounts/));
});

test('a member asks, the service makes it, the member signs, and it works within its limits', async () => {
  await api().orderAgent(await tok(), { name: 'Iris', about: 'Writes', settings: { ...settings, web: 'Example.com, example.org' } });
  await assert.rejects(api().orderAgent(await tok(), { name: 'iris', about: '', settings }), says(/already an agent/, 409));
  assert.deepEqual((await info()).orders.map((o) => [o.name, o.state, o.askedBy]), [['Iris', 'making', 'Ada']]);
  await sync();
  assert.equal((await info()).orders.length, 0);
  const [a] = await agents();
  assert.equal(a.state, 'waiting');
  assert.ok((await api().notifications(await tok())).notifications.some((n) => n.kind === 'agent.to_sponsor' && /Sign for it/.test(n.body)));
  await ada.client.signRequest(inst.url, a.toSign!);
  await sync();
  const view = (await api().agent(await tok(), a.id)).agent;
  assert.equal(view.state, 'active');
  assert.deepEqual(view.hosting, { settings: { ...settings, web: 'example.com,example.org' }, limits: { slots: 2, mostRunCents: 100, mostMonthCents: 1000 }, pending: false, error: '' });
  assert.equal((await api().agent(await tok(ben), a.id)).agent.hosting, null); // how it works is between its sponsor and the admins
  store.set(store.named('Iris').id, { wake: 1 });
  await service.tick();
  await ai.settled();
  await service.tick();
  const s = [...ai.sessions.values()].at(-1).asked;
  assert.equal(s.agent.system, 'Be brief.');
  assert.equal(s.budget.max_list_cost.amount, '50');
  assert.deepEqual(s.agent.tools[1].configs[0].allowed_domains, ['example.com', 'example.org']);
});

test('settings can be changed in the app and at the service, and both know', async () => {
  const [a] = await agents();
  await assert.rejects(api().changeAgentHosting(await tok(ben), a.id, settings), says(/./, 403));
  const changed = await api().changeAgentHosting(await tok(), a.id, { ...settings, instructions: 'Be kind.', schedule: 'weekdays 09:00 Europe/Oslo' });
  assert.equal(changed.agent.hosting!.pending, true);
  await sync();
  assert.equal(store.named('Iris').instructions, 'Be kind.');
  assert.ok(store.named('Iris').next_at! > clock);
  await sync();
  assert.equal((await api().agent(await tok(), a.id)).agent.hosting!.pending, false);
  store.set(store.named('Iris').id, { month_cents: 700, edited: 1 }); // what `set` does
  await sync();
  assert.equal((await api().agent(await tok(), a.id)).agent.hosting!.settings.monthCents, 700);
  assert.equal(store.named('Iris').edited, 0);
});

test('an agent made at the service itself appears in the app too, and takes a place', async () => {
  await store.create({ ...DEFAULTS, name: 'Gina', month_cents: 200, run_cents: 25 }, (await api().createAgentLink(await tok())).link);
  await sync();
  assert.equal((await info()).used, 1); // nobody answers for it yet
  const g = (await agents()).find((x) => x.name === 'Gina')!;
  await ada.client.signRequest(inst.url, g.toSign!);
  await sync();
  await sync();
  assert.equal((await api().agent(await tok(), g.id)).agent.hosting!.settings.monthCents, 200);
  assert.equal((await info()).used, 2);
  assert.ok(store.named('Gina').order_id);
  await assert.rejects(api().orderAgent(await tok(), { name: 'Third', about: '', settings }), says(/can have 2 hosted agents/, 409));
});

test('ending an agent deletes its keys and makes room; what it spent still counts for the organization', async () => {
  const g = (await agents()).find((x) => x.name === 'Gina')!;
  await api().changeAgent(await tok(), g.id, 'end');
  await sync();
  assert.throws(() => store.named('Gina'), /no agent called/);
  await sync();
  assert.equal((await inst.env.db.query('SELECT status FROM app.agent_hosting WHERE identity_uuid = $1', [g.id])).rows[0].status, 'gone');
  assert.equal((await info()).used, 1);
  const iris = store.named('Iris');
  db.prepare("INSERT INTO runs (id, agent_id, agent_name, state, why, started_at, ended_at, limit_cents, cost_cents, seen, signed_in_at, instance, cleared) VALUES ('old', 'gone', 'Gina', 'done', '', ?, ?, 1990, 1990, '[]', 0, ?, 1)").run(clock, clock, inst.url);
  const before = ai.sessions.size;
  store.set(iris.id, { wake: 1, look_at: 0 });
  await service.tick();
  assert.equal(ai.sessions.size, before); // under $0.05 is left of the organization's $20
  assert.equal((await agents()).find((x) => x.name === 'Iris')!.use!.state, 'resting');
  db.prepare("DELETE FROM runs WHERE id = 'old'").run();
});

test('the service holds to its own limits, whatever the server says', async () => {
  const { id } = await api().orderAgent(await tok(), { name: 'Greedy', about: '', settings });
  await inst.env.db.query('UPDATE app.agent_hosting SET settings = $2 WHERE id = $1', [id, JSON.stringify({ ...settings, runCents: 9999, monthCents: 99999 })]);
  await sync();
  await sync();
  assert.deepEqual((await info()).orders.map((o) => [o.name, o.state, o.error]), [['Greedy', 'failed', 'One run can cost at most $1.00 here.']]);
  assert.ok(!store.all().some((a) => a.name === 'Greedy'));
  await inst.env.db.query('UPDATE app.agent_hosting SET settings = $2 WHERE id = $1', [id, JSON.stringify(settings)]);
  await api().retryAgentOrder(await tok(), id);
  await api().cancelAgentOrder(await tok(), id);
  await sync();
  assert.ok(!store.all().some((a) => a.name === 'Greedy'));
});

test('when the answer to joining is lost, it is turned away and can be asked for again', async () => {
  const { id } = await api().orderAgent(await tok(), { name: 'Lost', about: '', settings });
  await sync();
  await store.remove(store.named('Lost').id); // as after a failure right after it had asked to join
  await sync();
  await sync();
  assert.match((await info()).orders[0].error, /keys are not at the agent service/);
  assert.equal((await agents()).find((x) => x.name === 'Lost')!.state, 'ended');
  await api().retryAgentOrder(await tok(), id);
  await sync();
  assert.equal((await agents()).filter((x) => x.name === 'Lost' && x.state === 'waiting').length, 1);
  // Interrupted before it was on record where it had joined: the server knows.
  db.prepare("UPDATE agents SET instance = NULL WHERE name = 'Lost'").run();
  await sync();
  assert.equal(store.named('Lost').instance, inst.url);
});

test('hired into a new role: it joins the group, and one more signature gives it the role', async () => {
  for (const x of (await agents()).filter((a) => a.state !== 'ended')) await api().changeAgent(await tok(), x.id, 'end');
  await sync(); await sync();
  const shop = (await api().createCircle(await tok(), { name: 'Shop', kind: 'team' })).circle.id;
  const role = { circleId: shop, name: 'Assistant', purpose: 'Help out', responsibilities: ['Notes'], accountabilities: [], decisionRights: '', approvals: ['task.complete'] };
  const hire = async (name: string, r: any, d = ada) => api().orderAgent(await tok(d), { name, about: '', settings, role: r });
  await assert.rejects(hire('Vera', { ...role, name: '' }), says(/name must be/, 400));
  await assert.rejects(hire('Vera', { ...role, approvals: ['nothing'] }), says(/./, 400));
  await assert.rejects(hire('Vera', { roleId: 'none' }), says(/No such role/, 404));
  await hire('Vera', role);
  assert.equal((await info()).orders[0].role, 'Assistant');
  await sync();
  const v = (await agents()).find((x) => x.name === 'Vera')!;
  assert.deepEqual(v.hire, { role: 'Assistant', ceremonyId: null, error: '' });
  assert.equal((await api().roles(await tok(), { circleId: shop })).roles.length, 0, 'nothing is made before someone answers for it');
  await ada.client.signRequest(inst.url, v.toSign!);
  const after = (await api().agent(await tok(), v.id)).agent;
  assert.equal(after.hire!.role, 'Assistant');
  await ada.client.signRequest(inst.url, after.hire!.ceremonyId!);
  assert.deepEqual((await api().agent(await tok(), v.id)).agent.hire, { role: 'Assistant', ceremonyId: null, error: '' });
  await service.tick(); // it accepts by itself
  const now = (await api().agent(await tok(), v.id)).agent;
  assert.deepEqual([now.hire, now.roles.map((r) => r.name)], [null, ['Assistant']]);
  assert.equal((await api().agent(await tok(ben), v.id)).agent.hire, null);
});

test('hired into a role that exists; when that has gone, it says so and can be tried again', async () => {
  const { role } = await api().createRole(await tok(), { name: 'Treasurer' } as never);
  await api().orderAgent(await tok(), { name: 'Cleo', about: '', settings, role: { roleId: role.id } });
  await sync();
  const c = (await agents()).find((x) => x.name === 'Cleo')!;
  await inst.env.db.query('UPDATE app.roles SET archived_at = now() WHERE id = $1', [role.id]);
  await ada.client.signRequest(inst.url, c.toSign!);
  const stuck = (await api().agent(await tok(), c.id)).agent;
  assert.deepEqual([stuck.state, stuck.hire], ['active', { role: 'Treasurer', ceremonyId: null, error: 'This role is archived.' }]);
  await inst.env.db.query('UPDATE app.roles SET archived_at = NULL WHERE id = $1', [role.id]);
  const again = (await api().retryAgentHire(await tok(), c.id)).agent;
  assert.ok(again.hire!.ceremonyId);
  await assert.rejects(api().retryAgentHire(await tok(), c.id), says(/no role waiting/, 409));
});

test('a wrong token is said once, and an earlier database gets the new columns', async () => {
  const row = hosting.all()[0];
  await hosting.serve(inst.url, { slots: 2, mostRunCents: 100, mostMonthCents: 1000 }, true);
  const n = log.length;
  await sync();
  await sync();
  assert.deepEqual(log.slice(n).map((l) => /does not accept the token/.test(l)), [true]);
  db.prepare('UPDATE hosts SET sealed_token = ?').run(row.sealed_token);
  const path = join(dir, 'old.db');
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, instance TEXT); CREATE UNIQUE INDEX agents_name ON agents (lower(name)); CREATE TABLE runs (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, started_at INTEGER, ended_at INTEGER); INSERT INTO agents VALUES ('a', 'Gina', 'https://x'); INSERT INTO runs VALUES ('r', 'a', 1, 2)");
  old.close();
  const now = openDb(path);
  assert.deepEqual({ ...now.prepare('SELECT edited, version, order_id FROM agents').get() }, { edited: 0, version: 0, order_id: null });
  assert.equal((now.prepare('SELECT instance FROM runs').get() as any).instance, 'https://x');
  now.exec("INSERT INTO agents (id, name) VALUES ('b', 'gina')");
  now.close();
});
