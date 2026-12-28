/** Recognizing what someone did for finished work: who may, what it takes to count, and who sees it. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { AgentClient, InstanceClient, badgesFrom } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let inst: RunningInstance;
let ada: Dev, grace: Dev, alan: Dev, eve: Dev, bot: Dev;
let garden: string;
const uuid = new Map<Dev, string>();
const NOTE = 'Built the beds and kept everyone going.';
const DAY = 86_400_000;
const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const db = () => inst.env.db;
const OLD = new Date('2020-01-01');
const desk = async (d: Dev) => api().recognition(await tok(d));
const card = async (d: Dev, of: Dev) => api().memberRecognition(await tok(d), of.did);
const feed = async (d: Dev, kind: string) => (await api().notifications(await tok(d))).notifications.filter((n) => n.kind === kind);
const waitingOf = async (d: Dev) => (await api().me(await tok(d))).recognition!.waiting;
const forGarden = async (d: Dev, who: Dev, more = {}) => api().recognize(await tok(d), { kind: 'project', workId: garden, did: who.did, note: NOTE, ...more });
/** A task or a role that is finished, as the database keeps it. */
async function doneTask(id: string, circle: string | null, by: Dev, did: Dev) {
  await db().query("INSERT INTO app.tasks (id, circle_id, name, is_completed, completed_at, created_by) VALUES ($1, $2, $3, true, now(), $4)", [id, circle, `Task ${id}`, uuid.get(by)]);
  await db().query('INSERT INTO app.task_assignees (id, task_id, identity_uuid) VALUES ($1, $1, $2)', [id, uuid.get(did)]);
}
async function heldRole(id: string, circle: string, who: Dev, days: number) {
  await db().query('INSERT INTO app.roles (id, circle_id, name, created_by) VALUES ($1, $2, $3, $4)', [id, circle, `Role ${id}`, uuid.get(ada)]);
  await db().query("INSERT INTO app.role_assignments (id, role_id, identity_uuid, status, offered_by, responded_at) VALUES ($1, $1, $2, 'accepted', $3, $4)", [id, uuid.get(who), uuid.get(ada), new Date(Date.now() - days * DAY)]);
}

before(async () => {
  inst = await startInstance('recognition.example.com');
  [ada, grace, alan, eve] = [await deviceWithVta('Ada'), await deviceWithVta('Grace'), await deviceWithVta('Alan'), await deviceWithVta('Eve')];
  await ada.client.useLink(await inst.setupLink('Thanks Co-op'), 'Ada');
  const url = (await api().createInvite(await tok(ada), { maxUses: 5 })).joinUrl;
  for (const [d, n] of [[grace, 'Grace'], [alan, 'Alan'], [eve, 'Eve']] as const) await d.client.useLink(url, n);
  bot = await deviceWithVta('Scribe');
  await new AgentClient(bot.vta).connect((await api().createAgentLink(await tok(ada))).link, 'Scribe', 'Writes');
  await ada.client.signRequest(inst.url, (await api().agents(await tok(ada))).agents.find((a) => a.did === bot.did)!.toSign!);
  for (const d of [ada, grace, alan, eve, bot]) uuid.set(d, (await db().query('SELECT identity_uuid FROM app.members WHERE did = $1', [d.did])).rows[0].identity_uuid);
  garden = (await api().createCircle(await tok(ada), { name: 'Garden', kind: 'project' })).circle.id;
  for (const d of [grace, alan]) await api().addCircleMember(await tok(ada), garden, d.did);
  await db().query('INSERT INTO app.circle_members (circle_id, identity_uuid) VALUES ($1, $2)', [garden, uuid.get(bot)]);
});
after(async () => { await inst.close(); });

test('only finished work, and only by those who were there', async () => {
  await assert.rejects(forGarden(grace, alan), { status: 403 });
  assert.deepEqual((await desk(grace)).finished, []);
  await api().updateCircle(await tok(ada), garden, { status: 'completed' });
  assert.equal((await feed(grace, 'work.finished')).length, 1);
  assert.equal((await feed(ada, 'work.finished')).length, 0);
  // Times are kept in whole seconds: put the end of it, and everyone's joining, a little earlier.
  await db().query('UPDATE app.circle_members SET joined_at = $1', [OLD]);
  await db().query('UPDATE app.circles SET completed_at = $1', [new Date(Date.now() - 10_000)]);
  // Someone who joins once it is finished was not part of it.
  await api().addCircleMember(await tok(ada), garden, eve.did);
  await assert.rejects(forGarden(eve, alan), { status: 403 });
  await assert.rejects(forGarden(grace, eve), { status: 409 });
  await assert.rejects(forGarden(grace, grace), /yourself/);
  await assert.rejects(forGarden(grace, alan, { note: 'Nice' }), /sentence/);
  const seen = (await desk(grace)).finished;
  assert.deepEqual(seen.map((w) => [w.kind, w.name, w.people.map((p) => p.displayName)]), [['project', 'Garden', ['Ada', 'Alan']]]);
});

test('it counts once someone else who was there agrees, and more people add to it', async () => {
  const mine = await forGarden(grace, alan);
  assert.equal(mine.yours.length, 1);
  assert.deepEqual(mine.finished[0].people.map((p) => p.displayName), ['Ada']);
  await assert.rejects(forGarden(ada, alan), /already/);
  // Alan hears nothing yet, and nobody sees it on Alan's card.
  assert.deepEqual([await waitingOf(alan), await waitingOf(eve), await waitingOf(ada), await waitingOf(grace)], [0, 0, 1, 0]);
  assert.equal((await feed(alan, 'recognition.received')).length + (await feed(alan, 'recognition.asked')).length, 0);
  assert.deepEqual((await card(alan, alan)).recognitions, []);
  const { id, note, by } = (await desk(ada)).waiting[0];
  assert.deepEqual([note, by], [NOTE, 'Grace']);
  for (const d of [alan, eve, grace]) await assert.rejects(api().agreeWithRecognition(await tok(d), id), { status: 403 });
  await api().agreeWithRecognition(await tok(ada), id);
  await api().agreeWithRecognition(await tok(ada), id).catch(() => {});
  assert.equal((await feed(alan, 'recognition.received')).length, 1);
  const c = await card(ada, alan);
  assert.deepEqual(c.badges.map((b) => [b.label, b.why]), [['Recognized', 'Recognized for 1 piece of work by 2 people']]);
  assert.deepEqual([c.recognitions[0].people, c.recognitions[0].open?.by, c.yours], [2, ['Grace', 'Ada'], false]);
  await assert.rejects(api().removeRecognition(await tok(grace), id), { status: 403 });
});

test('work in a group the viewer is not in stays private, and the person can hide what is said of them', async () => {
  await api().removeCircleMember(await tok(ada), garden, eve.did);
  const c = await card(eve, alan);
  assert.equal(c.badges.length, 1);
  assert.deepEqual([c.recognitions[0].open, c.recognitions[0].people], [null, 2]);
  assert.ok(!JSON.stringify(c).includes('Garden'));
  const { id } = c.recognitions[0];
  await assert.rejects(api().hideRecognition(await tok(ada), id, true), { status: 404 });
  await api().hideRecognition(await tok(alan), id, true);
  assert.deepEqual(await card(eve, alan), { badges: [], recognitions: [], yours: false });
  assert.deepEqual([(await card(alan, alan)).recognitions[0].hidden, (await card(alan, alan)).badges.length], [true, 0]);
  await api().hideRecognition(await tok(alan), id, false);
  assert.equal((await card(eve, alan)).badges.length, 1);
});

test('for an AI agent its sponsor goes first and a person who is not the sponsor agrees', async () => {
  await assert.rejects(forGarden(grace, bot), /answers for it/);
  await forGarden(ada, bot);
  const { id } = (await desk(grace)).waiting.find((w) => w.person.agent)!;
  await assert.rejects(api().agreeWithRecognition(await tok(ada), id), { status: 403 });
  await api().agreeWithRecognition(await tok(grace), id);
  assert.equal((await card(eve, bot)).badges.length, 1);
  assert.equal((await feed(ada, 'recognition.received')).length, 1);
});

test('tasks and roles: a role after thirty days, and the organization’s own work', async () => {
  await doneTask('t1', garden, ada, grace);
  await heldRole('long', garden, grace, 40);
  await heldRole('short', garden, grace, 5);
  // Only Ada, who made it, and Grace, who did it, were part of this one: nobody is left to agree.
  await doneTask('t2', null, ada, grace);
  assert.deepEqual((await desk(alan)).finished.filter((w) => w.kind !== 'project').map((w) => w.id).sort(), ['long', 't1']);
  assert.ok(!(await desk(ada)).finished.some((w) => w.id === 't2'));
  await db().query("INSERT INTO app.task_comments (id, task_id, author, content, created_at) VALUES ('c', 't2', $1, 'Looks good', $2)", [uuid.get(eve), OLD]);
  assert.ok((await desk(eve)).finished.some((w) => w.id === 't2'));
  await db().query("INSERT INTO app.member_skills (identity_uuid, skill_uuid, name, name_key, mastery) VALUES ($1, 's', 'Carpentry', 'carpentry', 'mid')", [uuid.get(grace)]);
  await assert.rejects(api().recognize(await tok(eve), { kind: 'task', workId: 't2', did: grace.did, note: NOTE, skill: 'Cooking' }), /skill/);
  await api().recognize(await tok(eve), { kind: 'task', workId: 't2', did: grace.did, note: NOTE, skill: 'Carpentry' });
  assert.equal((await desk(ada)).waiting[0].skill, 'Carpentry');
});

test('what nobody agrees with runs out, and can be taken back or said again', async () => {
  const { id } = (await desk(eve)).yours[0];
  await db().query("UPDATE app.recognitions SET created_at = $2 WHERE id = $1", [id, OLD]);
  assert.deepEqual([(await desk(eve)).yours.length, await waitingOf(ada)], [0, 0]);
  await assert.rejects(api().agreeWithRecognition(await tok(ada), id), { status: 403 });
  const again = await api().recognize(await tok(eve), { kind: 'task', workId: 't2', did: grace.did, note: NOTE });
  await assert.rejects(api().removeRecognition(await tok(alan), again.yours[0].id), { status: 403 });
  await api().removeRecognition(await tok(eve), again.yours[0].id);
  assert.equal(await waitingOf(ada), 0);
});

test('deleting an identity takes along what was said about them and what they wrote', async () => {
  await api().leaveOrganization(await tok(grace), true);
  const c = await card(ada, alan);
  assert.deepEqual([c.recognitions[0].open?.note, c.recognitions[0].open?.by], ['', ['Deleted member', 'Ada']]);
  await api().leaveOrganization(await tok(alan), true);
  assert.equal((await db().query('SELECT 1 FROM app.recognitions WHERE subject = $1', [uuid.get(alan)])).rowCount, 0);
});

test('badges ask for different work and different people', () => {
  const r = (n: number, by: string[], kind: 'task' | 'project' | 'role' = 'task', skill = '') => Array.from({ length: n }, () => ({ kind, skill, by }));
  const keys = (x: Parameters<typeof badgesFrom>[0]) => badgesFrom(x).map((b) => b.key);
  assert.deepEqual(keys([]), []);
  assert.deepEqual(keys(r(50, ['a', 'b'])), ['recognized'], 'two friends stay at the first');
  assert.deepEqual(keys([...r(4, ['a', 'b']), ...r(1, ['c', 'd'])]), ['recognized', 'steady']);
  assert.deepEqual(keys([...r(2, ['a', 'b'], 'project', 'Cooking'), ...r(1, ['c', 'd'], 'project', 'cooking')]), ['recognized', 'projects', 'skill:cooking']);
  assert.deepEqual(keys(r(1, ['a', 'b', 'c'], 'role')), ['recognized', 'role']);
});
