/** Finances: budgets, revenue, expenses, balances, and role spending authority. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { InstanceClient } from '@coactos/client-core';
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
  inst = await startInstance('finances.example.com');
  ada = await deviceWithVta('Ada');
  await ada.client.useLink(await inst.setupLink('Finance Co-op'), 'Ada');
  const inv = await api().createInvite(await tok(ada), { maxUses: 5 });
  grace = await deviceWithVta('Grace');
  await grace.client.useLink(inv.joinUrl, 'Grace');
  eve = await deviceWithVta('Eve');
  await eve.client.useLink(inv.joinUrl, 'Eve');
});
after(async () => { await inst.close(); });

test('the org dashboard rolls up balances, revenue, expenses and budgets', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Launch', kind: 'project' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);

  await api().createBalance(await tok(ada), { amountMinor: 100000, asOf: '2026-01-01' });
  await api().createTransaction(await tok(ada), { kind: 'revenue', amountMinor: 50000, description: 'Grant', occurredOn: '2026-01-05' });
  // A project member logs their own expense; it rolls up to the organization.
  await api().createTransaction(await tok(grace), { circleId: circle.id, kind: 'expense', amountMinor: 2500, description: 'Hosting', occurredOn: '2026-01-06' });

  // The project's creator (a member, not an org admin) can set its budget.
  const { budget } = await api().createBudget(await tok(grace), { circleId: circle.id, name: 'Software', amountMinor: 30000, period: 'one_time' });

  const dash = await api().finances(await tok(ada));
  assert.equal(dash.balanceMinor, 100000, 'money in the bank');
  assert.equal(dash.revenueMinor, 50000);
  assert.equal(dash.expenseMinor, 2500);
  assert.equal(dash.netMinor, 47500);
  assert.equal(dash.allocatedMinor, 30000);
  assert.equal(dash.budgets.length, 1);
  assert.equal(dash.budgets[0].id, budget.id);
  assert.equal(dash.budgets[0].spentMinor, 0);
  assert.equal(dash.budgets[0].remainingMinor, 30000);

  const scoped = await api().finances(await tok(ada), { circleId: circle.id });
  assert.equal(scoped.scope?.name, 'Launch');
  assert.equal(scoped.revenueMinor, 0);
  assert.equal(scoped.expenseMinor, 2500);
  assert.equal(scoped.allocatedMinor, 30000);
});

test('a role cap counts against its project; expenses are member-open, revenue is admins-only', async () => {
  const { circle } = await api().createCircle(await tok(ada), { name: 'Outreach', kind: 'project' });
  await api().addCircleMember(await tok(ada), circle.id, grace.did);

  const { role } = await api().createRole(await tok(ada), {
    circleId: circle.id, name: 'Buyer', purpose: 'Buys materials',
    spendingAuthority: true, spendingCapMinor: 20000, spendingCapPeriod: 'monthly',
  });
  assert.equal(role.spendingAuthority, true);
  assert.equal(role.spendingCapMinor, 20000);
  assert.equal(role.spendingCapPeriod, 'monthly');

  // A member spends under the role's authority; it counts against the role and the project.
  await api().createTransaction(await tok(grace), { circleId: circle.id, roleId: role.id, kind: 'expense', amountMinor: 6000, description: 'Materials', occurredOn: new Date().toISOString().slice(0, 10) });

  const dash = await api().finances(await tok(ada), { circleId: circle.id });
  assert.equal(dash.allocatedMinor, 20000);
  assert.equal(dash.roles.length, 1);
  assert.equal(dash.roles[0].capMinor, 20000);
  assert.equal(dash.roles[0].spentMinor, 6000);
  assert.equal(dash.roles[0].remainingMinor, 14000);

  // Revenue needs admins; a plain member cannot log it.
  await assert.rejects(
    api().createTransaction(await tok(grace), { circleId: circle.id, kind: 'revenue', amountMinor: 1000, occurredOn: '2026-01-11' }),
    (e) => status(e) === 403,
  );
  // Any member of the group can see its figures…
  const view = await api().finances(await tok(grace), { circleId: circle.id });
  assert.equal(view.you.canView, true);
  // …but someone outside it can neither see nor enter them.
  await assert.rejects(api().finances(await tok(eve), { circleId: circle.id }), (e) => status(e) === 403);
  await assert.rejects(
    api().createTransaction(await tok(eve), { circleId: circle.id, kind: 'expense', amountMinor: 1000, occurredOn: '2026-01-11' }),
    (e) => status(e) === 403,
  );
});

test('voiding removes figures from totals; the newest balance wins', async () => {
  await api().createBalance(await tok(ada), { amountMinor: 90000, asOf: '2026-02-01' });
  const { balance } = await api().createBalance(await tok(ada), { amountMinor: 7500, asOf: '2026-03-01' });
  await api().createTransaction(await tok(ada), { kind: 'expense', amountMinor: 3000, description: 'Kept', occurredOn: '2026-02-05' });
  const { transaction } = await api().createTransaction(await tok(ada), { kind: 'expense', amountMinor: 7000, description: 'Void me', occurredOn: '2026-02-06' });
  await api().voidTransaction(await tok(ada), transaction!.id);

  const tx = await api().financeTransactions(await tok(ada));
  assert.equal(tx.transactions.find((x) => x.description === 'Kept')!.voided, false);
  assert.equal(tx.transactions.find((x) => x.description === 'Void me')!.voided, true);

  const dash = await api().finances(await tok(ada));
  assert.equal(dash.balanceMinor, 7500, 'the latest balance is shown');
  const expectedExpense = tx.transactions.filter((x) => x.kind === 'expense' && !x.voided).reduce((n, x) => n + x.amountMinor, 0);
  assert.equal(dash.expenseMinor, expectedExpense, 'void transactions are excluded');

  await api().voidBalance(await tok(ada), balance.id);
  const dash2 = await api().finances(await tok(ada));
  assert.equal(dash2.balanceMinor, 90000, 'voiding falls back to the previous balance');
});