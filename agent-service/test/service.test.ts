/** The whole service against a real CoActOS server, with a stand-in for Anthropic. */
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { InstanceClient } from '@coactos/client-core';
import { startInstance, type RunningInstance } from '../../server/test/helpers.ts';
import { deviceWithVta } from '../../server/scripts/device-sim.ts';
import { AgentStore } from '../src/agent-store.ts';
import { ClaudeRunner } from '../src/claude-runner.ts';
import { openDb, type RunRow } from '../src/db.ts';
import { fileMasterKey } from '../src/keys.ts';
import { Service } from '../src/service.ts';
import { FakeAnthropic } from './fake-anthropic.ts';

const MIN = 60_000;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let inst: RunningInstance;
let ada: Dev;
let group: string;
let role: string;
let agentId: string;
let ai: FakeAnthropic;
const dir = mkdtempSync(join(tmpdir(), 'coactos-agents-'));
const db = openDb(join(dir, 'agents.db'));
let clock = Date.now();
let store: AgentStore;
let service: Service;
const log: string[] = [];
const api = () => new InstanceClient(inst.url);
const tok = () => ada.client.accessToken(inst.url);
const notes = {
  get: (k: string) => (db.prepare('SELECT value FROM notes WHERE key = ?').get(k) as { value: string } | undefined)?.value ?? null,
  set: (k: string, v: string) => { db.prepare('INSERT OR REPLACE INTO notes (key, value) VALUES (?, ?)').run(k, v); },
};
const fresh = () => {
  store = new AgentStore(db, join(dir, 'identities'), fileMasterKey(join(dir, 'master.key'), false));
  return new Service(db, store, new ClaudeRunner(notes, new Anthropic({ apiKey: 'test', baseURL: ai.url, maxRetries: 0 })), { now: () => clock, log: (l) => log.push(l) });
};
const scribe = () => store.named('Scribe');
const runs = () => db.prepare('SELECT * FROM runs ORDER BY started_at, rowid').all() as unknown as RunRow[];
const last = () => runs().at(-1)!;
/** Let time pass, and go round until nothing is under way. */
async function pass(minutes: number) {
  clock += minutes * MIN;
  await service.tick();
  await ai.settled();
  await service.tick();
}
const task = async (name: string) => (await api().createTask(await tok(), group, { name, roleId: role } as never) as any).task.id as string;
const started = () => ai.sessions.size + ai.deleted.filter((d) => d.startsWith('sesn')).length;

before(async () => {
  [inst, ai] = [await startInstance('agents.example.com'), await new FakeAnthropic().start()];
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Agent Co-op'), 'Ada');
  group = (await api().createCircle(await tok(), { name: 'Studio', kind: 'team' })).circle.id;
  await api().createWorkboard(await tok(), group, { name: 'Board', columns: [{ id: 'todo', name: 'To Do', order: 0 }, { id: 'doing', name: 'Doing', order: 1 }, { id: 'done', name: 'Done', order: 2 }] } as never);
  fileMasterKey(join(dir, 'master.key'), true);
  service = fresh();
});
after(async () => { await inst.close(); await ai.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { ai.script = async () => {}; });

test('an agent made here joins once its sponsor signs, and accepts the role it is offered', async () => {
  const base = { name: 'Scribe', about: 'Writes', model: 'claude-sonnet-5-6', instructions: 'Be brief.', existing: null, run_cents: 50, month_cents: 1000, schedule: null, web: '', next_at: null };
  await assert.rejects(store.create(base, 'coactos://agent?instance=' + encodeURIComponent(inst.url) + '&token=nope'), /./);
  assert.equal(store.all().length, 0); // nothing is left of a failed start
  const asked = await store.create(base, (await api().createAgentLink(await tok())).link);
  assert.equal(asked.sponsor, 'Ada');
  await pass(0);
  assert.match(scribe().note, /sponsor has not signed/);
  const a = (await api().agents(await tok())).agents[0];
  assert.equal(a.code, asked.code);
  agentId = a.id;
  await ada.client.signRequest(inst.url, a.toSign!);
  await api().addCircleMember(await tok(), group, a.did);
  role = (await api().createRole(await tok(), { circleId: group, name: 'Writer', purpose: 'Write' } as never)).role.id;
  const offer = await api().offerRole(await tok(), role, a.did) as any;
  await ada.client.signRequest(inst.url, offer.assignments.find((x: any) => x.did === a.did).ceremonyId);
  await pass(1);
  assert.deepEqual((await api().agent(await tok(), agentId)).agent.roles.map((r) => r.name), ['Writer']);
  assert.equal(started(), 0); // nothing to do, so no AI was used
});

test('no key can be read from the files without the master key', async () => {
  const kept = db.prepare('SELECT name FROM secrets').all();
  assert.ok(kept.length > 0);
  const client = await store.client(scribe());
  const token = await client.accessToken(inst.url);
  const { sealed_key } = scribe();
  const { open } = await import('../src/keys.ts');
  const own = open(Buffer.from(readFileSync(join(dir, 'master.key'), 'utf8'), 'base64'), sealed_key, scribe().id);
  const secrets = (db.prepare('SELECT name, sealed FROM secrets').all() as Array<{ name: string; sealed: Uint8Array }>).map((s) => open(own, s.sealed, `${scribe().id}/${s.name}`).toString('utf8'));
  const files = [...readdirSync(dir).filter((f) => f.startsWith('agents.db')).map((f) => join(dir, f)), ...readdirSync(join(dir, 'identities')).map((f) => join(dir, 'identities', f))];
  for (const f of files) {
    const bytes = readFileSync(f);
    for (const s of [...secrets, token, own.toString('base64')]) {
      assert.ok(s.length > 20);
      assert.ok(!bytes.includes(s) && !bytes.includes(Buffer.from(s, 'base64')) && !bytes.includes(Buffer.from(s, 'base64').toString('hex')), `${f} holds a secret`);
    }
  }
  assert.throws(() => open(own, (db.prepare('SELECT sealed FROM secrets').get() as any).sealed, 'someone-else/root'), /cannot be opened/);
  assert.throws(() => fileMasterKey(join(dir, 'other.key'), false), /missing/);
});

test('a new task wakes it once; it works through the door, and its sponsor sees what it used', async () => {
  const id = await task('Welcome text');
  ai.script = async (use) => {
    const { tasks } = await use('list_tasks');
    await use('update_task', { task_id: tasks[0].id, status: 'Doing' });
    await use('comment_on_task', { task_id: tasks[0].id, text: 'Done: see the draft.' });
    return { cents: 13 };
  };
  await pass(3);
  assert.equal(last().state, 'done', JSON.stringify([last(), log]));
  assert.equal(last().cost_cents, 13);
  const s = [...ai.sessions.values()][0].asked;
  assert.deepEqual(s.budget, { type: 'limit', max_list_cost: { amount: '50', currency: 'USD' } });
  assert.equal(s.agent.model, 'claude-sonnet-5-6');
  assert.equal(s.agent.system, 'Be brief.');
  assert.equal(s.agent.tools.length, 1); // its CoActOS tools and nothing else
  assert.match(s.initial_events[0].content[0].text, new RegExp(id));
  assert.ok(!JSON.stringify(s).includes('Welcome text')); // what others wrote is not given to it as an instruction
  assert.ok(!JSON.stringify(s).includes(ai.tokens[0]));
  assert.deepEqual(ai.made.environments[0].config.networking, { type: 'limited', allow_mcp_servers: true });
  assert.equal((await api().taskComments(await tok(), group, id) as any).comments.length, 1);
  assert.deepEqual((await api().agent(await tok(), agentId)).agent.use, { month: new Date(clock).toISOString().slice(0, 7), spentCents: 13, limitCents: 1000, runs: 1, state: 'ok' });
  const before = started();
  await pass(3);
  await pass(3);
  assert.equal(started(), before); // its own comment and move do not wake it again
  await api().addTaskComment(await tok(), group, id, 'Shorter, please.');
  await pass(3);
  assert.equal(started(), before + 1);
  assert.equal(ai.made.agents.length, 1); // made once, used again
});

test('a task given to it by name wakes it, in the group of its role and wherever else it is a member', async () => {
  const did = (await api().agents(await tok())).agents[0].did;
  const lines = () => log.filter((l) => /starts, for 1 task/.test(l)).length;
  const before = lines();
  const give = async (circleId: string, name: string) => (await api().createTask(await tok(), circleId, { name, assignees: [did] } as never) as any).task.id as string;
  await give(group, 'By name');
  await pass(3);
  assert.equal(lines(), before + 1, 'in its role\u2019s group');
  await give('org', 'For the organization');
  await pass(3);
  assert.equal(lines(), before + 2, 'in the organization');
  const other = (await api().createCircle(await tok(), { name: 'Garden', kind: 'team' })).circle.id;
  await api().createWorkboard(await tok(), other, { name: 'Beds', columns: [{ id: 'todo', name: 'To Do', order: 0 }, { id: 'done', name: 'Done', order: 1 }] } as never);
  await api().addCircleMember(await tok(), other, did);
  await give(other, 'In another group');
  await pass(3);
  assert.equal(lines(), before + 3, 'in a group where it holds no role');
});

test('it stops at its monthly limit, tells its sponsor once, and goes on when the limit is raised', async () => {
  const used = service.spent(scribe().id).cents;
  store.set(scribe().id, { month_cents: used + 20 });
  await task('Second');
  ai.script = async () => ({ stop: 'budget_reached', cents: 21 });
  await pass(3);
  assert.equal([...ai.sessions.values()].at(-1).asked.budget.max_list_cost.amount, '20'); // no more than is left
  assert.equal(last().state, 'limit');
  const n = started();
  await task('Third');
  await pass(3);
  await pass(3);
  assert.equal(started(), n);
  assert.equal((await api().agent(await tok(), agentId)).agent.use!.state, 'resting');
  assert.equal((await api().notifications(await tok())).notifications.filter((x) => /AI allowance/.test(x.title)).length, 1);
  store.set(scribe().id, { month_cents: 5000 });
  ai.script = async () => ({ cents: 5 });
  await pass(3);
  assert.equal(started(), n + 1); // the third task, which had waited
  assert.equal((await api().agent(await tok(), agentId)).agent.use!.state, 'ok');
});

test('a run counts for all it may spend until its cost is known', async () => {
  const before = service.spent(scribe().id).cents;
  let finish = () => {};
  ai.script = () => new Promise((r) => { finish = () => r({ cents: 3 }); });
  store.set(scribe().id, { wake: 1 });
  await service.tick();
  assert.equal(service.spent(scribe().id).cents, before + 50);
  await service.tick(); // still working: no second run
  assert.equal(runs().filter((r) => r.ended_at === null).length, 1);
  const tokens = ai.tokens.length;
  clock += 6 * MIN;
  await service.tick();
  assert.equal(ai.tokens.length, tokens + 1); // the sign-in was renewed meanwhile
  service = fresh(); // the service was restarted: it picks the run up again
  finish();
  await ai.settled();
  await service.tick();
  assert.equal(last().state, 'done');
  assert.equal(service.spent(scribe().id).cents, before + 3);
});

test('all agents together stop at the ceiling, also when another one began a moment before', async () => {
  const wake = async () => { store.set(scribe().id, { wake: 1 }); await pass(3); };
  ai.script = async () => ({ cents: 5 });
  notes.set('ceiling', String(service.spentAll() + 30));
  await wake();
  assert.equal([...ai.sessions.values()].at(-1).asked.budget.max_list_cost.amount, '30');
  assert.equal(last().cost_cents, 5);

  // While it signs in, another agent takes most of what is left.
  const runner = new ClaudeRunner(notes, new Anthropic({ apiKey: 'test', baseURL: ai.url, maxRetries: 0 }));
  const signIn = runner.signIn.bind(runner);
  runner.signIn = async (...a) => {
    db.prepare("INSERT INTO runs (id, agent_id, agent_name, state, why, started_at, ended_at, limit_cents, cost_cents, seen, signed_in_at) VALUES ('other', 'other', 'Other', 'done', '', ?, ?, 50, 23, '[]', 0)").run(clock, clock);
    return signIn(...a);
  };
  const n = started();
  const mine = service;
  service = new Service(db, store, runner, { now: () => clock, log: (l) => log.push(l) });
  store.set(scribe().id, { wake: 1 });
  await service.tick();
  assert.equal(started(), n);
  service = mine;
  db.prepare("DELETE FROM runs WHERE id = 'other'").run();
  notes.set('ceiling', '');
  await wake();
  assert.equal(started(), n + 1);
});

test('an answer that got lost does not start the work twice', async () => {
  const n = started();
  ai.next = 'lose';
  store.set(scribe().id, { wake: 1 });
  await service.tick();
  assert.equal(last().state, 'starting');
  await ai.settled();
  await service.tick();
  assert.equal(last().state, 'done');
  assert.equal(started(), n + 1);
});

test('when Anthropic refuses to start, nothing is counted and it tries again later', async () => {
  const before = service.spent(scribe().id);
  await task('Fourth');
  ai.next = 400;
  await pass(3);
  assert.equal(last().state, 'failed');
  assert.deepEqual(service.spent(scribe().id), before);
  assert.match(scribe().note, /could not start.*Not today/i);
  assert.equal((await api().agent(await tok(), agentId)).agent.use!.state, 'trouble');
  await pass(31);
  assert.equal(last().state, 'done');
  assert.equal((await api().agent(await tok(), agentId)).agent.use!.state, 'ok');
});

test('pausing it in the app stops the run that is under way', async () => {
  ai.script = () => new Promise(() => {});
  store.set(scribe().id, { wake: 1 });
  await service.tick();
  const s = [...ai.sessions.values()].at(-1);
  s.work = Promise.resolve();
  await api().changeAgent(await tok(), agentId, 'pause');
  clock += 6 * MIN;
  await service.tick();
  await service.tick();
  assert.ok(s.interrupted);
  assert.equal(last().state, 'stopped');
  assert.match(last().error!, /paused/);
  const n = started();
  await pass(30);
  assert.equal(started(), n);
  await api().changeAgent(await tok(), agentId, 'resume');
});

test('after three failed runs it is held, and its sponsor hears of it', async () => {
  await task('Fifth');
  const n = started();
  ai.script = async () => ({ error: { type: 'mcp_authentication_failed_error', message: 'no' }, cents: 2 });
  for (let i = 0; i < 6; i++) await pass(100);
  assert.equal(started(), n + 3);
  assert.equal(scribe().held, 1);
  assert.match(scribe().note, /Held after 3 failed runs/);
  assert.equal((await api().agent(await tok(), agentId)).agent.use!.state, 'trouble');
  store.set(scribe().id, { held: 0, wake: 1 });
  ai.script = async () => {};
  await pass(1);
  assert.equal(last().state, 'done');
});

test('it wakes on its schedule, and what it did at Anthropic is deleted after a week', async () => {
  const { nextTime } = await import('../src/schedule.ts');
  store.set(scribe().id, { schedule: 'daily 09:00 Europe/Oslo', next_at: nextTime('daily 09:00 Europe/Oslo', new Date(clock)).getTime() });
  const n = started();
  clock = scribe().next_at! + 1000;
  await pass(0);
  assert.equal(started(), n + 1);
  assert.match(last().why, /schedule/);
  assert.equal(scribe().next_at! > clock, true);
  store.set(scribe().id, { schedule: null, next_at: null });
  await pass(8 * 24 * 60);
  assert.equal([...ai.sessions.values()].length, 0);
});

test('only one copy of the service works at a time', () => {
  const other = fresh();
  assert.equal(service.claim(), true);
  assert.equal(service.claim(), true);
  assert.equal(other.claim(), false);
  clock += 4 * MIN;
  assert.equal(other.claim(), true);
  assert.equal(service.claim(), false);
  other.release();
});

test('web access is only what was given, and never a shell', async () => {
  store.set(scribe().id, { web: 'example.com,example.org', wake: 1, existing: 'agent_mine' });
  await pass(1);
  const s = [...ai.sessions.values()].at(-1).asked;
  assert.equal(s.agent.id, 'agent_mine');
  assert.ok(!('model' in s.agent) && !('system' in s.agent));
  const web = s.agent.tools[1];
  assert.equal(web.default_config.enabled, false);
  assert.deepEqual(web.configs.map((c: any) => [c.name, c.allowed_domains]), [['web_search', ['example.com', 'example.org']], ['web_fetch', ['example.com', 'example.org']]]);
});

test('removing an agent deletes its keys but keeps the record of what it cost', async () => {
  const { id } = scribe();
  const n = runs().length;
  await store.remove(id);
  assert.equal((db.prepare('SELECT count(*) AS n FROM secrets').get() as any).n, 0);
  assert.ok(!readdirSync(join(dir, 'identities')).some((f) => f.startsWith(id)));
  assert.equal(runs().length, n);
});
