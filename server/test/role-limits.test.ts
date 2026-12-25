/** What a role holds back: its spending limit, acts that wait for approval, required skills, and tasks given to a role. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient, WORKBOARD_TEMPLATES, financePeriodRange, type NewRole } from '@coactos/client-core';
import { deviceWithVta } from '../scripts/device-sim.ts';
import { startInstance, type RunningInstance } from './helpers.ts';

let inst: RunningInstance;
type Dev = Awaited<ReturnType<typeof deviceWithVta>>;
let ada: Dev; // org admin, admin of the kitchen
let grace: Dev; // member of the kitchen, holds the roles
let alan: Dev; // member of the kitchen
let eve: Dev; // in the organization only
let kitchen: string;

const api = () => new InstanceClient(inst.url);
const tok = (d: Dev) => d.client.accessToken(inst.url);
const fails = (status: number, words?: RegExp) => (e: unknown) => (e as { status?: number }).status === status && (!words || words.test((e as Error).message));
const day = new Date().toISOString().slice(0, 10);

async function role(body: Omit<NewRole, 'name'> & { name: string }, holder: Dev | null, by = ada) {
  const { role } = await api().createRole(await tok(by), body);
  if (holder) {
    const { offer } = await api().offerRole(await tok(by), role.id, holder.did);
    await by.client.signRequest(inst.url, offer.ceremonyId);
    await holder.client.signRequest(inst.url, offer.ceremonyId);
  }
  return role;
}
const spend = async (d: Dev, roleId: string, amountMinor: number, circleId: string | null = kitchen, occurredOn = day) =>
  api().createTransaction(await tok(d), { circleId, roleId, kind: 'expense', amountMinor, description: 'Flour', occurredOn });
const spent = async (roleId: string) => (await api().role(await tok(ada), roleId)).spending!.spentMinor;

before(async () => {
  inst = await startInstance('limits.example.com');
  [ada, grace, alan, eve] = [await deviceWithVta('Ada'), await deviceWithVta('Grace'), await deviceWithVta('Alan'), await deviceWithVta('Eve')];
  await ada.client.useLink(await inst.setupLink('Limits Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  for (const [d, n] of [[grace, 'Grace'], [alan, 'Alan'], [eve, 'Eve']] as const) await d.client.useLink(inv.joinUrl, n);
  kitchen = (await api().createCircle(await tok(ada), { name: 'Kitchen', kind: 'team' })).circle.id;
  for (const d of [grace, alan]) await api().addCircleMember(await tok(ada), kitchen, d.did);
});
after(async () => { await inst.close(); });

test('calendar periods', () => {
  assert.deepEqual(financePeriodRange('weekly', '2026-12-27'), { from: '2026-12-21', to: '2026-12-27' }, 'a Sunday ends its week');
  assert.deepEqual(financePeriodRange('weekly', '2027-01-01'), { from: '2026-12-28', to: '2027-01-03' });
  assert.deepEqual(financePeriodRange('monthly', '2028-02-10'), { from: '2028-02-01', to: '2028-02-29' });
  assert.deepEqual(financePeriodRange('quarterly', '2026-12-31'), { from: '2026-10-01', to: '2026-12-31' });
  assert.deepEqual(financePeriodRange('annually', '2026-05-05'), { from: '2026-01-01', to: '2026-12-31' });
  assert.equal(financePeriodRange('one_time', '2026-05-05'), null);
});

test('an expense above the limit is not recorded until someone else approves it, once', async () => {
  const buyer = await role({ circleId: kitchen, name: 'Buyer', spendingAuthority: true, spendingCapMinor: 10000 }, grace);
  assert.ok((await spend(grace, buyer.id, 6000)).transaction);
  const over = await spend(grace, buyer.id, 5000);
  assert.equal(over.transaction, null);
  assert.equal(over.request!.reason, 'over_limit');
  assert.equal(await spent(buyer.id), 6000, 'nothing is recorded yet');
  assert.ok((await spend(grace, buyer.id, 4000)).transaction, 'exactly up to the limit fits');

  // The holder cannot answer; a member cannot; the group's admin can, and hears about it.
  const id = over.request!.id;
  await assert.rejects(api().answerRoleRequest(await tok(grace), id, true), fails(403));
  await assert.rejects(api().answerRoleRequest(await tok(alan), id, true), fails(403));
  assert.deepEqual((await api().roleRequests(await tok(alan))).requests, []);
  assert.deepEqual((await api().roleRequests(await tok(ada))).requests.map((r) => [r.id, r.canDecide]), [[id, true]]);
  const answers = await Promise.allSettled([api().answerRoleRequest(await tok(ada), id, true, 'Fine'), api().answerRoleRequest(await tok(ada), id, true)]);
  assert.equal(answers.filter((a) => a.status === 'fulfilled').length, 1, 'carried out once');
  assert.equal(await spent(buyer.id), 15000);
  const tx = (await api().financeTransactions(await tok(ada), { circleId: kitchen })).transactions.find((t) => t.amountMinor === 5000)!;
  assert.equal(tx.recordedByName, 'Grace', 'recorded as the person who asked');

  // The next period starts at zero.
  assert.ok((await spend(grace, buyer.id, 9000, kitchen, '2025-03-03')).transaction);
});

test('two expenses at once cannot both use what is left', async () => {
  const r = await role({ circleId: kitchen, name: 'Baker', spendingAuthority: true, spendingCapMinor: 1000 }, grace);
  const both = await Promise.all([spend(grace, r.id, 700), spend(grace, r.id, 700)]);
  assert.equal(both.filter((x) => x.transaction).length, 1);
  assert.equal(await spent(r.id), 700);
});

test('editing a recorded expense does not get around the limit', async () => {
  const r = await role({ circleId: kitchen, name: 'Driver', spendingAuthority: true, spendingCapMinor: 1000 }, grace);
  const { transaction: tx } = await spend(grace, r.id, 900);
  const edit = async (d: Dev, body: object) => api().updateTransaction(await tok(d), tx!.id, body);
  await assert.rejects(edit(grace, { amountMinor: 1100 }), fails(409, /spending limit/));
  await assert.rejects(edit(grace, { roleId: null }), fails(409));
  await assert.rejects(edit(grace, { currency: 'EUR' }), fails(409));
  await edit(grace, { amountMinor: 1000, description: 'Fuel' });
  const plain = (await api().createTransaction(await tok(grace), { circleId: kitchen, kind: 'expense', amountMinor: 50, occurredOn: day })).transaction!;
  await assert.rejects(api().updateTransaction(await tok(grace), plain.id, { roleId: r.id }), fails(409), 'no room for it');
});

test('a role without spending authority, or in another currency, cannot be spent under', async () => {
  const none = await role({ circleId: kitchen, name: 'Greeter' }, grace);
  await assert.rejects(spend(grace, none.id, 100), fails(409, /no spending authority/));
  const eur = await role({ circleId: kitchen, name: 'Importer', spendingAuthority: true, spendingCapMinor: 1000, spendingCapCurrency: 'EUR' }, grace);
  assert.equal((await spend(grace, eur.id, 100)).transaction!.currency, 'EUR');
  await assert.rejects(api().createTransaction(await tok(grace), { circleId: kitchen, roleId: eur.id, kind: 'expense', amountMinor: 1, currency: 'USD', occurredOn: day } as never), fails(409));
});

test('holding an organization-wide role is enough to spend under it, and only under it', async () => {
  const r = await role({ name: 'Host', spendingAuthority: true, spendingCapMinor: 1000 }, eve);
  assert.ok((await spend(eve, r.id, 500, null)).transaction);
  await assert.rejects(api().createTransaction(await tok(eve), { kind: 'expense', amountMinor: 500, occurredOn: day }), fails(403));
  await assert.rejects(spend(alan, r.id, 100, null), fails(403), 'someone who does not hold it');
});

test('a holder cannot loosen their own limits while someone else could; a sole admin can', async () => {
  const r = await role({ circleId: kitchen, name: 'Steward', spendingAuthority: true, spendingCapMinor: 1000 }, ada);
  // Ada is the kitchen's only admin: she changes the limit herself, but the limit still holds.
  await assert.rejects(spend(ada, r.id, 2000), fails(409, /Raise the limit/));
  await api().updateRole(await tok(ada), r.id, { spendingCapMinor: 2000 });
  await api().setCircleAdmin(await tok(ada), kitchen, alan.did, true);
  await assert.rejects(api().updateRole(await tok(ada), r.id, { spendingCapMinor: 9000 }), fails(409, /someone else/));
  await assert.rejects(api().updateRole(await tok(ada), r.id, { spendingAuthority: true, spendingCapMinor: 9000, purpose: 'x' }), fails(409));
  assert.equal((await api().updateRole(await tok(ada), r.id, { spendingAuthority: true, spendingCapMinor: 2000, purpose: 'Looks after the kitchen' })).role.purpose, 'Looks after the kitchen', 'unchanged limits do not get in the way');
  const { request } = await spend(ada, r.id, 5000);
  await assert.rejects(api().answerRoleRequest(await tok(ada), request!.id, true), fails(403, /Someone else/));
  await api().answerRoleRequest(await tok(alan), request!.id, false, 'Too much');
  assert.equal(await spent(r.id), 0);
  await api().setCircleAdmin(await tok(ada), kitchen, alan.did, false);
});

test('limits do not change under an open offer', async () => {
  const r = await role({ circleId: kitchen, name: 'Courier', spendingAuthority: true, spendingCapMinor: 1000 }, null);
  const { offer } = await api().offerRole(await tok(ada), r.id, grace.did);
  await assert.rejects(api().updateRole(await tok(ada), r.id, { spendingCapMinor: 5000 }), fails(409, /offer/i));
  await api().endRoleAssignment(await tok(ada), offer.assignmentId);
  assert.equal((await api().updateRole(await tok(ada), r.id, { spendingCapMinor: 5000 })).role.spendingCapMinor, 5000);
});

test('an expense the role holds back waits even within the limit, and lapses when the holder steps down', async () => {
  const r = await role({ circleId: kitchen, name: 'Caterer', spendingAuthority: true, spendingCapMinor: 10000, approvals: ['expense'] }, grace);
  const { request } = await spend(grace, r.id, 100);
  assert.equal(request!.reason, 'always');
  await api().withdrawRoleRequest(await tok(grace), request!.id);
  await assert.rejects(api().answerRoleRequest(await tok(ada), request!.id, true), fails(409));
  assert.ok((await spend(ada, r.id, 100)).transaction, 'the admin, who does not hold it, records directly');
  const { request: second } = await spend(grace, r.id, 100);
  const held = (await api().role(await tok(grace), r.id)).assignments.find((a) => a.status === 'accepted')!;
  await api().endRoleAssignment(await tok(grace), held.id);
  await assert.rejects(api().answerRoleRequest(await tok(ada), second!.id, true), fails(409));
  assert.equal(await spent(r.id), 100);
  await assert.rejects(api().createRole(await tok(ada), { name: 'X', approvals: ['everything' as never] }), fails(400));
});

test('a task given to a role: holders hear of it, and finishing it can need approval', async () => {
  const r = await role({ circleId: kitchen, name: 'Cook', approvals: ['task.complete'] }, grace);
  const orgWide = await role({ name: 'Speaker' }, null);
  const { workboard } = await api().createWorkboard(await tok(ada), kitchen, { name: 'Menu', columns: [...WORKBOARD_TEMPLATES[1].columns] });
  const other = (await api().createWorkboard(await tok(ada), kitchen, { name: 'Other', columns: [...WORKBOARD_TEMPLATES[1].columns] })).workboard;
  await assert.rejects(api().createTask(await tok(ada), kitchen, { name: 'Talk', roleId: orgWide.id }), fails(409));
  const { task } = await api().createTask(await tok(ada), kitchen, { name: 'Soup', roleId: r.id, workboardId: workboard.id });
  assert.equal(task.roleName, 'Cook');
  assert.ok((await api().notifications(await tok(grace))).notifications.some((n) => n.title === 'You have a task: Soup'));
  assert.deepEqual((await api().role(await tok(grace), r.id)).tasks.map((t) => t.name), ['Soup']);

  const move = async (d: Dev, column: string) => api().moveTaskOnBoard(await tok(d), kitchen, workboard.id, task.id, column, 0);
  assert.equal((await move(grace, 'doing')).request, undefined);
  const asked = await move(grace, 'done');
  assert.equal(asked.task.isCompleted, false);
  assert.equal(asked.task.status, 'Doing');
  assert.equal((await move(grace, 'done')).request!.id, asked.request!.id, 'asked once');
  // The other ways to finish it, or to take it out of the role, are closed too.
  await assert.rejects(api().updateTask(await tok(grace), kitchen, task.id, { roleId: null }), fails(409));
  const direct = await fetch(`${inst.url}/api/v1/circles/${kitchen}/workboards/${other.id}/tasks`, {
    method: 'POST', headers: { authorization: `Bearer ${await tok(grace)}`, 'content-type': 'application/json' }, body: JSON.stringify({ taskId: task.id, columnId: 'done' }),
  });
  assert.equal(direct.status, 409);
  await assert.rejects(api().createTask(await tok(grace), kitchen, { name: 'Stew', roleId: r.id, workboardId: workboard.id, columnId: 'done' }), fails(409));

  await api().answerRoleRequest(await tok(ada), asked.request!.id, true);
  const done = (await api().task(await tok(ada), kitchen, task.id)).task;
  assert.equal(done.isCompleted, true);
  assert.equal(done.status, 'Done');
  assert.deepEqual((await api().role(await tok(grace), r.id)).tasks, []);
});

test('required skills: who has them, and what people sign', async () => {
  await api().setMySkills(await tok(alan), { revision: 1, skills: [{ uuid: 'a', name: 'Food  safety', description: '', category: '', mastery: 'beginner' }] });
  const d = await api().createRole(await tok(ada), { circleId: kitchen, name: 'Inspector', requiredSkills: [{ name: 'food safety', level: 'mid' }, { name: 'French', level: null }] });
  assert.deepEqual(d.skillHolders.map((s) => [s.displayName, s.skill, s.level, s.enough]), [['Alan', 'food safety', 'beginner', false]]);
  await assert.rejects(api().updateRole(await tok(ada), d.role.id, { requiredSkills: [{ name: 'French', level: null }, { name: 'french ', level: 'mid' }] }), fails(400));
  const { offer } = await api().offerRole(await tok(ada), d.role.id, alan.did);
  const signed = (await api().ceremony(await tok(alan), offer.ceremonyId)).artifact as { role: { requiredSkills: unknown[]; approvals: unknown[] } };
  assert.equal(signed.role.requiredSkills.length, 2);
  assert.deepEqual(signed.role.approvals, []);
});
