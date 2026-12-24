/** Decisions from chats and votes, and the Decision Log their tasks land in. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InstanceClient, ORG_SCOPE, WORKBOARD_TEMPLATES, type NewDecision } from '@coactos/client-core';
import { createSqliteDb, migrateSqlite } from '../src/db/sqlite.ts';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; let grace: Dev; let alan: Dev;
let kitchen: string;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const rejectsWith = (p: Promise<unknown>, code: number, msg?: RegExp) =>
  assert.rejects(p, (e) => (e as { status?: number }).status === code && (!msg || msg.test((e as Error).message)));
const inbox = async (d: Dev) => (await api().notifications(await tok(d))).notifications;

/** Take a decision by `d` all the way to a signed record. */
async function decide(d: Dev, body: Partial<NewDecision>, tasks: Parameters<InstanceClient['finalizeDecision']>[4] = []) {
  const t = await tok(d);
  const { decision: { id } } = await api().createDecision(t, { title: 'Open earlier', proposal: 'Open at 7', decisionType: 'consent', ...body });
  await api().decisionAction(t, id, 'start', { askNow: true });
  await api().decisionAction(t, id, 'advance');
  const f = await api().finalizeDecision(t, id, 'We open at 7.', '', tasks);
  await d.client.signRequest(inst.url, f.record!.ceremony.id);
  return id;
}

before(async () => {
  inst = await startInstance('log.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Acme Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace'); await grace.client.useLink(inv.joinUrl, 'Grace');
  alan = await deviceWithVta('Alan'); await alan.client.useLink(inv.joinUrl, 'Alan');
  kitchen = (await api().createCircle(await tok(ada), { name: 'Kitchen', kind: 'team' })).circle.id;
  await api().addCircleMember(await tok(ada), kitchen, grace.did);
});
after(async () => { await inst.close(); });

test('a proposal made in a group chat asks its members at once, and leads back to the chat', async () => {
  const conv = (await api().conversations(await tok(ada))).conversations.find((c) => c.circleId === kitchen)!;
  const t = await tok(ada);
  let d = await api().createDecision(t, { conversationId: conv.id, title: 'New knives', proposal: 'Buy two', decisionType: 'consent' });
  assert.equal(d.decision.circleId, kitchen);
  assert.equal(d.decision.conversationId, conv.id);
  assert.deepEqual(d.participants.map((p) => p.displayName).sort(), ['Ada', 'Grace']);
  d = await api().decisionAction(t, d.decision.id, 'start', { askNow: true });
  assert.deepEqual(d.steps.map((s) => s.status), ['complete', 'skipped', 'in_progress', 'pending']);
  const n = (await inbox(grace))[0];
  assert.equal(n.title, 'Your answer is wanted on “New knives”');
  assert.equal(n.link, `decision/${d.decision.id}`);
  const wanted = async () => (await api().decisions(await tok(grace))).decisions.find((x) => x.id === d.decision.id)!.answerWanted;
  assert.equal(await wanted(), true);
  assert.equal((await api().setPosition(await tok(grace), d.decision.id, 'no_objection')).you.position, 'no_objection');
  assert.equal(await wanted(), false);

  await rejectsWith(api().createDecision(await tok(alan), { conversationId: conv.id, title: 'x', proposal: 'x', decisionType: 'consent' }), 403);
  const direct = await api().startConversation(t, { kind: 'direct', did: alan.did });
  await rejectsWith(api().createDecision(t, { conversationId: direct.id, title: 'x', proposal: 'x', decisionType: 'consent' }), 409, /quick vote/);
  const advice = await api().createDecision(t, { circleId: kitchen, title: 'Mine', proposal: 'x', decisionType: 'advice' });
  await rejectsWith(api().decisionAction(t, advice.decision.id, 'start', { askNow: true }), 400);
});

test('tasks agreed with a decision appear in the Space’s log only once the record is signed', async () => {
  const t = await tok(ada);
  const { decision: { id } } = await api().createDecision(t, { circleId: kitchen, title: 'Deep clean', proposal: 'Every Friday', decisionType: 'consent' });
  await api().decisionAction(t, id, 'start', { askNow: true });
  await api().decisionAction(t, id, 'advance');
  await rejectsWith(api().finalizeDecision(t, id, 'Yes', '', [{ name: 'Buy mops', assignees: [alan.did] }]), 404, /members of this group/);
  const f = await api().finalizeDecision(t, id, 'Yes', '', [{ name: 'Buy mops', assignees: [grace.did], dueDate: '2030-01-05' }, { name: 'Write a rota' }]);
  assert.equal(f.record!.plannedTasks!.length, 2);
  assert.equal((await api().decisionLog(t, kitchen)).workboard.taskPositions.length, 0, 'nothing before it is signed');
  await rejectsWith(api().createTask(t, kitchen, { name: 'Too soon', decisionId: id }), 409);

  await ada.client.signRequest(inst.url, f.record!.ceremony.id);
  const log = await api().decisionLog(await tok(grace), kitchen);
  assert.equal(log.workboard.kind, 'decision_log');
  assert.deepEqual(log.workboard.taskPositions.map((p) => [p.task.name, p.task.decisionId, p.task.status]), [['Buy mops', id, 'To Do'], ['Write a rota', id, 'To Do']]);
  assert.deepEqual(log.decisions.map((x) => [x.title, x.outcome, x.tasks, x.tasksDone]), [['Deep clean', 'Yes', 2, 0]]);
  const told = (await inbox(grace)).find((n) => n.kind === 'task.assigned')!;
  assert.equal(told.title, 'You have a task: Buy mops');
  assert.equal(told.link, `task/${log.workboard.taskPositions[0].task.id}?circleId=${kitchen}`);

  // One more, added afterwards on the decision itself.
  await api().createTask(await tok(grace), kitchen, { name: 'Order soap', decisionId: id });
  const d = await api().decision(t, id);
  assert.deepEqual(d.tasks!.map((x) => [x.name, x.onLog]), [['Buy mops', true], ['Write a rota', true], ['Order soap', true]]);
});

test('the log is not one of the Space’s boards, cannot be changed, and its tasks move to a real one', async () => {
  const t = await tok(ada);
  const log = await api().decisionLog(t, kitchen);
  assert.deepEqual((await api().workboards(t, kitchen)).workboards, []);
  assert.deepEqual((await api().myWorkboards(t)).workboards, []);
  await rejectsWith(api().createTask(t, kitchen, { name: 'Ordinary task' }), 409, /no workboard yet/);
  await rejectsWith(api().updateWorkboard(t, kitchen, log.workboard.id, { name: 'Mine' }), 409);
  await rejectsWith(api().deleteWorkboard(t, kitchen, log.workboard.id), 409);
  await rejectsWith(api().decisionLog(await tok(alan), kitchen), 403);

  const { workboard } = await api().createWorkboard(t, kitchen, { name: 'Chores', columns: WORKBOARD_TEMPLATES[1].columns });
  assert.deepEqual((await api().myWorkboards(await tok(grace))).workboards, [{ id: workboard.id, name: 'Chores', circleId: kitchen, circleName: 'Kitchen' }]);
  const mops = log.workboard.taskPositions[0].task;
  await api().moveTaskToBoard(await tok(grace), kitchen, mops.id, { circleId: kitchen, workboardId: workboard.id });
  assert.deepEqual((await api().workboard(t, kitchen, workboard.id)).workboard.taskPositions.map((p) => p.task.name), ['Buy mops']);
  const after = await api().decisionLog(t, kitchen);
  assert.deepEqual(after.workboard.taskPositions.map((p) => [p.task.name, p.position]), [['Write a rota', 0], ['Order soap', 1]]);
  assert.equal(after.decisions[0].tasks, 3, 'the decision still counts it');
  assert.equal((await api().decision(t, mops.decisionId!)).tasks!.find((x) => x.id === mops.id)!.board, 'Chores');
  await rejectsWith(api().moveTaskToBoard(t, kitchen, mops.id, { circleId: kitchen, workboardId: log.workboard.id }), 404);
});

test('the organization has its own log, open to every member, and its tasks can go to a Space', async () => {
  const id = await decide(ada, { title: 'Join the network' }, [{ name: 'Send the letter', assignees: [alan.did] }, { name: 'Tell the kitchen', assignees: [grace.did] }]);
  const log = await api().decisionLog(await tok(alan), ORG_SCOPE);
  assert.equal(log.workboard.circleId, null);
  assert.deepEqual(log.decisions.map((d) => d.id), [id], 'a Space’s decisions are not in it');
  const [letter, tell] = log.workboard.taskPositions.map((p) => p.task);
  assert.equal((await api().moveTaskOnBoard(await tok(alan), ORG_SCOPE, log.workboard.id, letter.id, 'done', 0)).task.isCompleted, true);
  assert.equal((await api().task(await tok(grace), ORG_SCOPE, tell.id)).task.name, 'Tell the kitchen');
  await rejectsWith(api().createWorkboard(await tok(ada), ORG_SCOPE, { name: 'x', columns: WORKBOARD_TEMPLATES[1].columns }), 400);

  const board = (await api().workboards(await tok(ada), kitchen)).workboards[0];
  const to = { circleId: kitchen, workboardId: board.id };
  await rejectsWith(api().moveTaskToBoard(await tok(alan), ORG_SCOPE, tell.id, to), 403);
  await rejectsWith(api().moveTaskToBoard(await tok(ada), ORG_SCOPE, letter.id, to), 409, /Alan has this task/);
  assert.equal((await api().moveTaskToBoard(await tok(grace), ORG_SCOPE, tell.id, to)).task.circleId, kitchen);
  // Alan, outside the kitchen, no longer sees it on the decision.
  assert.deepEqual((await api().decision(await tok(alan), id)).tasks!.map((x) => x.name), ['Send the letter']);
  assert.equal((await api().decision(await tok(grace), id)).tasks!.length, 2);
});

test('a finished vote becomes one decision in the same table, taken by the same people', async () => {
  const t = await tok(ada);
  const { vote } = await api().createVote(t, { circleId: kitchen, title: 'Paint it green?', voteType: 'yes_no' });
  const make = () => api().createDecision(t, { voteId: vote.id, title: 'Paint it green', proposal: 'Green walls', decisionType: 'consent' });
  await rejectsWith(make(), 409, /finished vote/);
  await api().castVote(t, vote.id, 'yes');
  assert.equal((await api().castVote(await tok(grace), vote.id, 'yes')).canBecomeDecision, true);
  const d = await make();
  assert.deepEqual([d.decision.circleId, d.decision.voteId, d.decision.voteTitle], [kitchen, vote.id, 'Paint it green?']);
  assert.deepEqual(d.participants.map((p) => p.displayName).sort(), ['Ada', 'Grace']);
  const v = await api().vote(t, vote.id);
  assert.deepEqual([v.decision!.id, v.canBecomeDecision], [d.decision.id, false]);
  await rejectsWith(make(), 409, /already has a decision/);
  await rejectsWith(api().createDecision(await tok(alan), { voteId: vote.id, title: 'x', proposal: 'x', decisionType: 'consent' }), 404);
});

test('boards and tasks from before the Decision Log survive the update', async () => {
  const all = join(import.meta.dirname, '../migrations');
  const dir = mkdtempSync(join(tmpdir(), 'coactos-migrations-'));
  const db = createSqliteDb(':memory:');
  try {
    for (const f of readdirSync(all).filter((f) => f < '0036')) cpSync(join(all, f), join(dir, f));
    migrateSqlite(db, dir);
    db.raw.exec(`
      INSERT INTO members (identity_uuid, did, display_name) VALUES ('u1', 'did:a', 'Ada');
      INSERT INTO circles (id, name, kind, created_by) VALUES ('c1', 'Kitchen', 'team', 'u1');
      INSERT INTO workboards (id, circle_id, name, columns, done_column_id, is_default, created_by) VALUES ('w1', 'c1', 'Main', '[{"id":"todo","name":"To Do","order":0}]', 'done', 1, 'u1');
      INSERT INTO tasks (id, circle_id, name, tags, created_by, due_date) VALUES ('t1', 'c1', 'Mop', '["a"]', 'u1', 1900000000);
      INSERT INTO task_assignees (id, task_id, identity_uuid) VALUES ('a1', 't1', 'u1');
      INSERT INTO task_board_positions (id, task_id, workboard_id, column_id, position) VALUES ('p1', 't1', 'w1', 'todo', 3);`);
    assert.deepEqual(migrateSqlite(db, all), readdirSync(all).filter((f) => f >= '0036' && f.endsWith('.sql')).sort());
    const row = (await db.query(`SELECT t.name, t.tags, t.decision_id, w.name AS board, w.kind, w.is_default, p.position, a.identity_uuid
      FROM app.tasks t JOIN app.task_board_positions p ON p.task_id = t.id JOIN app.workboards w ON w.id = p.workboard_id JOIN app.task_assignees a ON a.task_id = t.id`)).rows;
    assert.deepEqual(row, [{ name: 'Mop', tags: ['a'], decision_id: null, board: 'Main', kind: 'board', is_default: true, position: 3, identity_uuid: 'u1' }]);
    assert.deepEqual(db.raw.prepare('PRAGMA foreign_key_check').all(), []);
    // The links between them still work: deleting the group takes everything with it.
    db.raw.exec("DELETE FROM circles WHERE id = 'c1'");
    for (const t of ['workboards', 'tasks', 'task_assignees', 'task_board_positions']) assert.equal((db.raw.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n, 0, t);
  } finally {
    await db.end();
    rmSync(dir, { recursive: true, force: true });
  }
});
