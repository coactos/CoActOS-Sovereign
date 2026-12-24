/** Workboards and tasks (D-34): boards scoped to a circle, tasks with assignees and movement. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, WORKBOARD_TEMPLATES } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev;
let grace: Dev;
let eve: Dev;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const status = (e: unknown) => (e as { status?: number }).status;

before(async () => {
  inst = await startInstance('boards.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Boards Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  eve = await deviceWithVta('Eve');
  await eve.client.useLink(inv.joinUrl, 'Eve');
});
after(async () => { await inst.close(); });

test('a board lives on a circle; admins edit structure, members move tasks', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Launch', kind: 'project' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);

  await assert.rejects(
    api().createWorkboard(await tok(grace), circle.id, { name: 'X', columns: WORKBOARD_TEMPLATES[0].columns }),
    (e) => status(e) === 403, 'a member cannot create a board',
  );
  await assert.rejects(api().workboards(await tok(eve), circle.id), (e) => status(e) === 403, 'a non-member cannot read boards');

  const { workboard } = await api().createWorkboard(await tok(ada), circle.id, {
    name: 'Main', columns: WORKBOARD_TEMPLATES.find((t) => t.id === 'default')!.columns, isDefault: true,
  });
  assert.equal(workboard.doneColumnId, 'done');
  assert.equal(workboard.circleId, circle.id);

  const { task } = await api().createTask(await tok(grace), circle.id, {
    name: 'Write the charter', goals: 'A clear charter', assignees: [grace.did], priority: 'high',
  });
  assert.equal(task.status, 'To Do');
  assert.equal(task.assignees[0].did, grace.did);
  assert.match(task.assignees[0].identityUuid, /^[0-9a-f-]{36}$/);

  const { workboards } = await api().workboards(await tok(grace), circle.id);
  const board = workboards[0];
  assert.equal(board.taskPositions.length, 1);
  assert.equal(board.taskPositions[0].task.assignees[0].displayName, 'Grace'); // a board names its people too
  assert.equal(board.taskPositions[0].columnId, 'todo');
  assert.equal(board.taskPositions[0].task.id, task.id, 'the board carries each task’s id');

  await api().moveTaskOnBoard(await tok(grace), circle.id, board.id, task.id, 'done', 0);
  const moved = (await api().task(await tok(grace), circle.id, task.id)).task;
  assert.equal(moved.status, 'Done');
  assert.equal(moved.isCompleted, true);
  assert.ok(moved.completedAt);

  const renamed = [...board.columns.filter((c) => c.id !== 'done'), { id: 'done', name: 'Shipped', order: 4 }];
  const { workboard: updated } = await api().updateWorkboard(await tok(ada), circle.id, board.id, { columns: renamed });
  assert.equal(updated.columns.find((c) => c.id === 'done')!.name, 'Shipped');
  assert.equal((await api().task(await tok(grace), circle.id, task.id)).task.status, 'Shipped');
});

test('assignees must be circle members; priorities and templates are validated', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Team', kind: 'team' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);
  const { workboard } = await api().createWorkboard(await tok(ada), circle.id, { name: 'B', columns: WORKBOARD_TEMPLATES[1].columns });

  assert.equal(workboard.doneColumnId, 'done');
  await assert.rejects(
    api().createTask(await tok(ada), circle.id, { name: 'T', assignees: [eve.did] }),
    (e) => status(e) === 404,
  );
  await assert.rejects(
    api().createTask(await tok(grace), circle.id, { name: 'T', priority: 'extreme' as never }),
    (e) => status(e) === 400,
  );
});

test('task fields and the assignee history survive an edit', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Round', kind: 'project' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);
  const { workboard } = await api().createWorkboard(await tok(ada), circle.id, { name: 'Board', columns: WORKBOARD_TEMPLATES[0].columns });

  const { task } = await api().createTask(await tok(ada), circle.id, {
    name: 'Draft', description: 'first', goals: 'g', definitionOfDone: 'dod',
    priority: 'medium', estimatedHours: 2, tags: ['a', 'b'], assignees: [grace.did], workboardId: workboard.id,
  });
  const got = (await api().task(await tok(ada), circle.id, task.id)).task;
  assert.equal(got.description, 'first');
  assert.equal(got.goals, 'g');
  assert.equal(got.definitionOfDone, 'dod');
  assert.equal(got.estimatedHours, 2);
  assert.deepEqual(got.tags, ['a', 'b']);
  assert.equal(got.assignees.length, 1);

  const updated = (await api().updateTask(await tok(ada), circle.id, task.id, { assignees: [], actualHours: 3 })).task;
  assert.equal(updated.assignees.length, 0);
  const db = inst.env.db;
  const history = (await db.query('SELECT status, unassigned_at FROM app.task_assignees WHERE task_id = $1', [task.id])).rows;
  assert.equal(history.length, 1);
  assert.equal(history[0].status, 'inactive');
  assert.ok(history[0].unassigned_at);
});
