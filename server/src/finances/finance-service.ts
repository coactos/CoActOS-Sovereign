/**
 * Finances: budgets, revenues, expenses and entered bank balances.
 *
 * A simple, scoped ledger — not double-entry accounting. Money is integer minor
 * units (cents) with a 3-letter currency code. Figures are scoped to a circle
 * (team/project) or the organization (circle_id NULL), and roll up: a circle's
 * figures include its descendant circles and their roles; the organization's
 * figures include everything. Either way, circles the viewer may not open
 * (circle-access.ts) are left out of what they are shown. A role's spending cap is a budgeted amount that
 * counts against the circle the role belongs to.
 *
 * An expense recorded under a role must fit what is left of its limit in that
 * period. One that does not, or any expense the role holds back, is not recorded:
 * it waits for approval (roles/role-approval-service.ts). Whoever holds a role with
 * spending authority may record expenses under it, whatever finance.enter says.
 *
 * Who may do what is configured through the governance rules:
 *   finance.view    — see figures (default: group members),
 *   finance.enter   — record expenses and balances (default: group members),
 *   finance.revenue — record revenue (default: admins / a finance role),
 *   finance.manage  — create, change and close budgets (default: group members).
 */
import { randomUUID } from 'node:crypto';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { openCircleSql } from '../circles/circle-access.js';
import type { Db } from '../db/sqlite.js';
import type { GovernanceService } from '../governance/governance-service.js';
import { roleSpending, spentSql, today, type SpendingRole } from '../roles/role-spending.js';
import type { ApprovedAct, RoleApprovalService } from '../roles/role-approval-service.js';
import { isFinancePeriod, type FinancePeriod, type TransactionKind } from '@coactos/client-core/finances';

const DEFAULT_CURRENCY = 'USD';

/** SQL: this transaction is the Finances side of a member's payment. */
const FROM_PAYMENT = 'EXISTS (SELECT 1 FROM app.payments p WHERE p.transaction_id = t.id)';

/** Whose view, and of which circles (null: the whole organization). */
type Scope = { m: AuthedMember; ids: string[] | null };

/** SQL: rows of `alias` within the scope that its viewer may open. Adds the parameters it needs. */
function inScope(alias: string, scope: Scope, params: unknown[]): string {
  params.push(scope.m.identityUuid, scope.m.isOrgAdmin);
  const open = openCircleSql(`${alias}.circle_id`, `$${params.length - 1}`, `$${params.length}`);
  if (!scope.ids) return open;
  params.push(scope.ids);
  return `${open} AND ${alias}.circle_id = ANY($${params.length})`;
}

export class FinanceService {
  readonly #db: Db;
  readonly #gov: GovernanceService;

  readonly #approvals: RoleApprovalService;

  constructor(deps: { db: Db; governance: GovernanceService; approvals: RoleApprovalService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
    this.#approvals = deps.approvals;
    this.#approvals.onApproved('expense', (act) => this.#recordApproved(act));
  }

  // ── the picture ────────────────────────────────────────────────────────────

  async dashboard(m: AuthedMember, opts: { circleId?: string | null } = {}): Promise<Record<string, unknown>> {
    const circleId = opts.circleId || null;
    await this.#gov.require(m, 'finance.view', circleId);
    const circle = circleId ? await this.#circle(circleId) : null;
    const scope: Scope = { m, ids: circleId ? await this.#descendants(circleId) : null };

    const [revenue, expense, balance, budgetRows, roleRows] = await Promise.all([
      this.#sum('revenue', scope),
      this.#sum('expense', scope),
      this.#balance(),
      this.#budgetRows(scope, true),
      this.#roleCapRows(scope),
    ]);

    const spentByBudget = await this.#spentByBudget(budgetRows.map((b) => b.id as string));
    const spentByRole = new Map(await Promise.all(roleRows.map(async (r) => [r.id as string, (await roleSpending(this.#db, r as SpendingRole, today())).spentMinor] as const)));

    const budgets = budgetRows.map((b) => {
      const spent = spentByBudget.get(b.id as string) ?? 0;
      const amount = Number(b.amount_minor);
      return {
        id: b.id, circleId: b.circle_id ?? null, circleName: b.circle_name ?? null,
        roleId: b.role_id ?? null, roleName: b.role_name ?? null, name: b.name,
        category: b.category ?? '', amountMinor: amount, currency: b.currency ?? DEFAULT_CURRENCY,
        period: b.period, startDate: isoDate(b.start_date), endDate: isoDate(b.end_date),
        status: b.status, spentMinor: spent, remainingMinor: amount - spent,
        createdBy: b.created_by, createdAt: iso(b.created_at),
      };
    });

    const roles = roleRows.map((r) => {
      const cap = Number(r.spending_cap_minor);
      const spent = spentByRole.get(r.id as string) ?? 0;
      return {
        roleId: r.id, roleName: r.name, circleId: r.circle_id ?? null, circleName: r.circle_name ?? null,
        capMinor: cap, capPeriod: r.spending_cap_period, currency: r.spending_cap_currency ?? DEFAULT_CURRENCY,
        spentMinor: spent, remainingMinor: cap - spent,
      };
    });

    const allocatedMinor = budgets.reduce((n, b) => n + b.amountMinor, 0) + roles.reduce((n, r) => n + r.capMinor, 0);
    const perms = await this.#gov.permissions(m, circleId);

    return {
      scope: circle ? { circleId: circle.id, name: circle.name } : null,
      currency: (balance?.currency ?? DEFAULT_CURRENCY) as string,
      balanceMinor: balance ? Number(balance.amount_minor) : null,
      balanceAsOf: balance ? isoDate(balance.as_of) : null,
      revenueMinor: revenue, expenseMinor: expense, netMinor: revenue - expense,
      allocatedMinor, budgets, roles,
      you: {
        canView: perms['finance.view'], canEnter: perms['finance.enter'],
        canRevenue: perms['finance.revenue'], canManage: perms['finance.manage'],
      },
    };
  }
  // ── transactions ───────────────────────────────────────────────────────────

  async transactions(m: AuthedMember, opts: { circleId?: string | null; kind?: unknown } = {}) {
    const circleId = opts.circleId || null;
    await this.#gov.require(m, 'finance.view', circleId);
    const scope: Scope = { m, ids: circleId ? await this.#descendants(circleId) : null };
    const kind = opts.kind === undefined || opts.kind === null ? null : kindOf(opts.kind);
    const params: unknown[] = [];
    const conds: string[] = [inScope('t', scope, params)];
    if (kind) { params.push(kind); conds.push(`t.kind = $${params.length}`); }
    // Who paid is between them and those who manage payments; others get those as one total.
    const all = await this.#gov.can(m, 'payments.manage', null);
    const fromPayments = all ? 0 : Number((await this.#db.query(
      `SELECT coalesce(sum(t.amount_minor), 0) AS n FROM app.transactions t WHERE ${conds.join(' AND ')} AND t.voided_at IS NULL AND ${FROM_PAYMENT}`, params,
    )).rows[0].n);
    if (!all) conds.push(`NOT ${FROM_PAYMENT}`);
    const rows = await this.#db.query(
      `SELECT t.*, c.name AS circle_name, m.display_name AS recorded_by_name
         FROM app.transactions t LEFT JOIN app.circles c ON c.id = t.circle_id
         JOIN app.members m ON m.identity_uuid = t.recorded_by
        WHERE ${conds.join(' AND ')}
        ORDER BY t.occurred_on DESC, t.recorded_at DESC LIMIT 300`,
      params,
    );
    return { transactions: rows.rows.map((r) => this.#txShape(r)), ...(fromPayments ? { fromPaymentsMinor: fromPayments } : {}) };
  }

  async createTransaction(m: AuthedMember, body: Record<string, unknown>) {
    const kind = kindOf(body.kind);
    if (m.agent && (kind !== 'expense' || !body.roleId)) throw new IdentityError('An AI agent can only ask for an expense under its role.', 403);
    const circleId = body.circleId ? text(body.circleId, 'circleId', 1, 200) : null;
    if (circleId) await this.#circleExists(circleId);
    const roleId = body.roleId ? text(body.roleId, 'roleId', 1, 200) : null;
    const role = roleId ? await this.#role(roleId) : null;
    const underRole = kind === 'expense' && role !== null;
    if (!(underRole && role.spending_authority && await this.#approvals.holds(m.identityUuid, role.id))) await this.#requireWrite(m, kind, circleId);

    const budgetId = body.budgetId ? text(body.budgetId, 'budgetId', 1, 200) : null;
    if (budgetId) {
      const b = await this.#budget(budgetId);
      if ((b.circle_id ?? null) !== circleId) throw new IdentityError('That budget belongs to a different group.', 409);
    }
    if (role && (role.circle_id ?? null) !== circleId) throw new IdentityError('That role belongs to a different group.', 409);

    const tx: NewTx = {
      circleId, budgetId, roleId, kind, amountMinor: money(body.amountMinor, 'amountMinor', 1),
      currency: underRole && !body.currency ? role.spending_cap_currency ?? DEFAULT_CURRENCY : currencyOf(body.currency),
      category: body.category === undefined ? '' : text(body.category, 'category', 0, 120),
      description: body.description === undefined ? '' : text(body.description, 'description', 0, 2000),
      occurredOn: dateIn(body.occurredOn, 'occurredOn'),
    };
    if (underRole) return this.#spendUnderRole(m, role, tx);
    return this.#transactionView((await this.#insert(tx, m.identityUuid))!);
  }

  /** Record an expense under a role if it fits; otherwise put it before those who can approve it. */
  async #spendUnderRole(m: AuthedMember, role: Record<string, any>, tx: NewTx) {
    this.#maySpend(role, tx.currency);
    const alone = await this.#approvals.actsAlone(m, role as never);
    // An AI agent only ever asks: a person approves each of its expenses.
    const reason = m.agent || (!alone && (role.approvals as string[]).includes('expense')) ? 'always' : 'over_limit';
    if (reason === 'over_limit') {
      const id = await this.#insert(tx, m.identityUuid, role as SpendingRole);
      if (id) return this.#transactionView(id);
      // They set the limit themselves, so there is nobody to ask: it holds until they change it.
      if (alone) throw new IdentityError(`${await this.#overLimit(role, tx.occurredOn)} Raise the limit first if this expense is right.`, 409);
    }
    const request = await this.#approvals.ask(m, role as never, {
      action: 'expense', reason, proposed: { ...tx },
      what: `${amountWords(tx.amountMinor, tx.currency)}${tx.description ? ` for ${tx.description}` : ''}${reason === 'over_limit' ? ', above the role’s spending limit' : ''}.`,
    });
    return { transaction: null, request };
  }

  /** An approved expense, recorded as the person who asked. Approval covers going over the limit. */
  async #recordApproved(act: ApprovedAct) {
    const tx = act.proposed as NewTx;
    const role = await this.#role(act.roleId);
    this.#maySpend(role, tx.currency);
    // The budget may have been removed since; the expense still happened.
    const budget = tx.budgetId ? (await this.#db.query('SELECT 1 FROM app.budgets WHERE id = $1', [tx.budgetId])).rowCount : 0;
    return { transactionId: (await this.#insert({ ...tx, budgetId: budget ? tx.budgetId : null }, act.requestedBy))! };
  }

  #maySpend(role: Record<string, any>, currency: string) {
    if (role.archived_at) throw new IdentityError('This role is archived.', 409);
    if (!role.spending_authority) throw new IdentityError(`${role.name} has no spending authority.`, 409);
    const own = role.spending_cap_currency ?? DEFAULT_CURRENCY;
    if (currency !== own) throw new IdentityError(`${role.name}’s spending limit is in ${own}, so its expenses are too.`, 409);
  }

  async #overLimit(role: Record<string, any>, day: string, exceptId: string | null = null): Promise<string> {
    const s = await roleSpending(this.#db, role as SpendingRole, day, exceptId);
    return `That is above ${role.name}’s spending limit: ${amountWords(Math.max(0, s.remainingMinor), s.currency)} of ${amountWords(s.capMinor, s.currency)} is left${s.from ? ' for that period' : ''}.`;
  }

  /** With `within`, only if it fits that role's limit, checked in the same statement so two at once cannot both pass. Null: it did not fit. */
  async #insert(tx: NewTx, by: string, within?: SpendingRole): Promise<string | null> {
    const id = randomUUID();
    const params: unknown[] = [id, tx.circleId, tx.budgetId, tx.roleId, tx.kind, tx.amountMinor, tx.currency, tx.category, tx.description, tx.occurredOn, by];
    let fits = '';
    if (within) {
      const spent = spentSql(within, tx.occurredOn, params);
      params.push(tx.amountMinor, Number(within.spending_cap_minor ?? 0));
      fits = ` WHERE ${spent} + $${params.length - 1} <= $${params.length}`;
    }
    const r = await this.#db.query(
      `INSERT INTO app.transactions (id, circle_id, budget_id, role_id, kind, amount_minor, currency, category, description, occurred_on, recorded_by)
       SELECT $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11${fits}`, params,
    );
    return r.rowCount ? id : null;
  }

  /** A change to a recorded expense may not get around its role's limit, or take it off the role. */
  async #guardRoleEdit(m: AuthedMember, row: Record<string, any>, next: { roleId: string | null; amountMinor: number; currency: string; occurredOn: string }) {
    if (row.kind !== 'expense') return;
    const was = row.role_id ? await this.#role(row.role_id) : null;
    if (was && next.roleId !== was.id && !(await this.#approvals.actsAlone(m, was as never))) {
      throw new IdentityError(`Only someone else who defines roles here can take an expense off ${was.name}.`, 409);
    }
    if (!next.roleId) return;
    const same = next.roleId === row.role_id && next.currency === row.currency && next.occurredOn === isoDate(row.occurred_on);
    if (same && next.amountMinor <= Number(row.amount_minor)) return;
    const role = await this.#role(next.roleId);
    this.#maySpend(role, next.currency);
    if ((role.approvals as string[]).includes('expense') && !(await this.#approvals.actsAlone(m, role as never))) {
      throw new IdentityError(`Expenses under ${role.name} need approval. Void this one and record it again to ask for it.`, 409);
    }
    const s = await roleSpending(this.#db, role as SpendingRole, next.occurredOn, row.id);
    if (next.amountMinor > s.remainingMinor) throw new IdentityError(`${await this.#overLimit(role, next.occurredOn, row.id)} Void this one and record it again to ask for approval.`, 409);
  }

  async updateTransaction(m: AuthedMember, id: string, body: Record<string, unknown>) {
    const row = await this.#transactionRow(id);
    await this.#notFromPayment(id);
    await this.#requireWrite(m, row.kind as TransactionKind, row.circle_id ?? null);
    const cols: Array<[string, unknown]> = [];
    if (body.amountMinor !== undefined) cols.push(['amount_minor', money(body.amountMinor, 'amountMinor', 1)]);
    if (body.currency !== undefined) cols.push(['currency', currencyOf(body.currency)]);
    if (body.category !== undefined) cols.push(['category', text(body.category, 'category', 0, 120)]);
    if (body.description !== undefined) cols.push(['description', text(body.description, 'description', 0, 2000)]);
    if (body.occurredOn !== undefined) cols.push(['occurred_on', dateIn(body.occurredOn, 'occurredOn')]);
    if (body.budgetId !== undefined) {
      const budgetId = body.budgetId === null || body.budgetId === '' ? null : text(body.budgetId, 'budgetId', 1, 200);
      if (budgetId) {
        const b = await this.#budget(budgetId);
        if ((b.circle_id ?? null) !== (row.circle_id ?? null)) throw new IdentityError('That budget belongs to a different group.', 409);
      }
      cols.push(['budget_id', budgetId]);
    }
    if (body.roleId !== undefined) {
      const roleId = body.roleId === null || body.roleId === '' ? null : text(body.roleId, 'roleId', 1, 200);
      if (roleId) {
        const r = await this.#role(roleId);
        if ((r.circle_id ?? null) !== (row.circle_id ?? null)) throw new IdentityError('That role belongs to a different group.', 409);
      }
      cols.push(['role_id', roleId]);
    }
    if (cols.length) {
      const next = new Map(cols);
      await this.#guardRoleEdit(m, row, {
        roleId: (next.has('role_id') ? next.get('role_id') : row.role_id ?? null) as string | null,
        amountMinor: Number(next.get('amount_minor') ?? row.amount_minor), currency: (next.get('currency') ?? row.currency) as string,
        occurredOn: (next.get('occurred_on') ?? isoDate(row.occurred_on)) as string,
      });
      await this.#db.query(
        `UPDATE app.transactions SET ${cols.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, recorded_at = now() WHERE id = $1 AND voided_at IS NULL`,
        [id, ...cols.map(([, v]) => v)],
      );
    }
    return this.#transactionView(id);
  }

  async voidTransaction(m: AuthedMember, id: string) {
    const row = await this.#transactionRow(id);
    await this.#notFromPayment(id);
    await this.#requireWrite(m, row.kind as TransactionKind, row.circle_id ?? null);
    await this.#db.query('UPDATE app.transactions SET voided_at = now(), voided_by = $2 WHERE id = $1 AND voided_at IS NULL', [id, m.identityUuid]);
    return this.#transactionView(id);
  }
  // ── budgets ────────────────────────────────────────────────────────────────

  async budgets(m: AuthedMember, opts: { circleId?: string | null } = {}) {
    const circleId = opts.circleId || null;
    await this.#gov.require(m, 'finance.view', circleId);
    const scope: Scope = { m, ids: circleId ? await this.#descendants(circleId) : null };
    const rows = await this.#budgetRows(scope, false);
    const spent = await this.#spentByBudget(rows.map((b) => b.id as string));
    return { budgets: rows.map((b) => this.#budgetShape(b, spent.get(b.id as string) ?? 0)) };
  }

  async createBudget(m: AuthedMember, body: Record<string, unknown>) {
    const { circleId, roleId } = await this.#resolveScope(body);
    await this.#gov.require(m, 'finance.manage', circleId);
    const id = randomUUID();
    await this.#db.query(
      `INSERT INTO app.budgets (id, circle_id, role_id, name, category, amount_minor, currency, period, start_date, end_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [id, circleId, roleId, text(body.name, 'name', 1, 120),
        body.category === undefined ? '' : text(body.category, 'category', 0, 120),
        money(body.amountMinor, 'amountMinor', 0), currencyOf(body.currency), periodOf(body.period),
        body.startDate ? dateIn(body.startDate, 'startDate') : null,
        body.endDate ? dateIn(body.endDate, 'endDate') : null,
        m.identityUuid],
    );
    return this.#budgetView(id);
  }

  async updateBudget(m: AuthedMember, id: string, body: Record<string, unknown>) {
    const row = await this.#budget(id);
    await this.#gov.require(m, 'finance.manage', row.circle_id ?? null);
    const cols: Array<[string, unknown]> = [];
    if (body.name !== undefined) cols.push(['name', text(body.name, 'name', 1, 120)]);
    if (body.category !== undefined) cols.push(['category', text(body.category, 'category', 0, 120)]);
    if (body.amountMinor !== undefined) cols.push(['amount_minor', money(body.amountMinor, 'amountMinor', 0)]);
    if (body.currency !== undefined) cols.push(['currency', currencyOf(body.currency)]);
    if (body.period !== undefined) cols.push(['period', periodOf(body.period)]);
    if (body.startDate !== undefined) cols.push(['start_date', body.startDate ? dateIn(body.startDate, 'startDate') : null]);
    if (body.endDate !== undefined) cols.push(['end_date', body.endDate ? dateIn(body.endDate, 'endDate') : null]);
    if (cols.length) {
      await this.#db.query(
        `UPDATE app.budgets SET ${cols.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`,
        [id, ...cols.map(([, v]) => v)],
      );
    }
    return this.#budgetView(id);
  }

  async closeBudget(m: AuthedMember, id: string) {
    const row = await this.#budget(id);
    await this.#gov.require(m, 'finance.manage', row.circle_id ?? null);
    await this.#db.query(`UPDATE app.budgets SET status = 'closed', updated_at = now() WHERE id = $1`, [id]);
    return this.#budgetView(id);
  }

  // ── balances ───────────────────────────────────────────────────────────────

  async balances(m: AuthedMember) {
    await this.#gov.require(m, 'finance.view', null);
    const rows = await this.#db.query(
      `SELECT b.*, m.display_name AS recorded_by_name FROM app.balances b
         JOIN app.members m ON m.identity_uuid = b.recorded_by
        ORDER BY b.as_of DESC, b.recorded_at DESC LIMIT 200`,
    );
    return { balances: rows.rows.map((r) => this.#balanceShape(r)) };
  }

  async createBalance(m: AuthedMember, body: Record<string, unknown>) {
    await this.#gov.require(m, 'finance.enter', null);
    const id = randomUUID();
    await this.#db.query(
      `INSERT INTO app.balances (id, account_name, amount_minor, currency, as_of, note, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, body.accountName === undefined ? 'Operating' : text(body.accountName, 'accountName', 1, 120),
        money(body.amountMinor, 'amountMinor', -1e15), currencyOf(body.currency), dateIn(body.asOf, 'asOf'),
        body.note === undefined ? '' : text(body.note, 'note', 0, 2000), m.identityUuid],
    );
    return this.#balanceView(id);
  }

  async updateBalance(m: AuthedMember, id: string, body: Record<string, unknown>) {
    await this.#gov.require(m, 'finance.enter', null);
    const cols: Array<[string, unknown]> = [];
    if (body.accountName !== undefined) cols.push(['account_name', text(body.accountName, 'accountName', 1, 120)]);
    if (body.amountMinor !== undefined) cols.push(['amount_minor', money(body.amountMinor, 'amountMinor', -1e15)]);
    if (body.currency !== undefined) cols.push(['currency', currencyOf(body.currency)]);
    if (body.asOf !== undefined) cols.push(['as_of', dateIn(body.asOf, 'asOf')]);
    if (body.note !== undefined) cols.push(['note', text(body.note, 'note', 0, 2000)]);
    if (cols.length) {
      await this.#db.query(
        `UPDATE app.balances SET ${cols.map(([c], i) => `${c} = $${i + 2}`).join(', ')}, recorded_at = now() WHERE id = $1 AND voided_at IS NULL`,
        [id, ...cols.map(([, v]) => v)],
      );
    }
    return this.#balanceView(id);
  }

  async voidBalance(m: AuthedMember, id: string) {
    await this.#gov.require(m, 'finance.enter', null);
    await this.#db.query('UPDATE app.balances SET voided_at = now(), voided_by = $2 WHERE id = $1 AND voided_at IS NULL', [id, m.identityUuid]);
    return this.#balanceView(id);
  }
  /** What Stripe confirmed is changed by Stripe: a refund there changes it here. */
  async #notFromPayment(id: string) {
    const p = (await this.#db.query(`SELECT 1 FROM app.payments WHERE transaction_id = $1 AND provider = 'stripe'`, [id])).rows[0];
    if (p) throw new IdentityError('This came from a payment through Stripe. Refund it there, and it changes here.', 409);
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  async #requireWrite(m: AuthedMember, kind: TransactionKind, circleId: string | null) {
    await this.#gov.require(m, kind === 'revenue' ? 'finance.revenue' : 'finance.enter', circleId);
  }

  /** A role-scoped budget lives in the role's circle; otherwise it is body.circleId or the org. */
  async #resolveScope(body: Record<string, unknown>): Promise<{ circleId: string | null; roleId: string | null }> {
    let circleId: string | null = null;
    let roleId: string | null = null;
    if (body.roleId) {
      roleId = text(body.roleId, 'roleId', 1, 200);
      const role = await this.#role(roleId);
      circleId = role.circle_id ?? null;
    } else if (body.circleId) {
      circleId = text(body.circleId, 'circleId', 1, 200);
    }
    if (circleId) await this.#circleExists(circleId);
    return { circleId, roleId };
  }

  async #sum(kind: TransactionKind, scope: Scope): Promise<number> {
    const params: unknown[] = [kind];
    const cond = inScope('t', scope, params);
    const r = await this.#db.query(
      `SELECT coalesce(sum(amount_minor), 0) AS n FROM app.transactions t WHERE t.kind = $1 AND t.voided_at IS NULL AND ${cond}`,
      params,
    );
    return Number(r.rows[0].n);
  }

  async #balance(): Promise<{ amount_minor: number; currency: string; as_of: unknown } | null> {
    const r = await this.#db.query(
      'SELECT amount_minor, currency, as_of FROM app.balances WHERE voided_at IS NULL ORDER BY as_of DESC, recorded_at DESC LIMIT 1',
    );
    return r.rows[0] ?? null;
  }

  async #budgetRows(scope: Scope, activeOnly: boolean): Promise<Record<string, any>[]> {
    const params: unknown[] = [];
    const conds: string[] = ['b.archived_at IS NULL'];
    if (activeOnly) conds.push("b.status = 'active'");
    conds.push(inScope('b', scope, params));
    const rows = await this.#db.query(
      `SELECT b.*, c.name AS circle_name, r.name AS role_name
         FROM app.budgets b LEFT JOIN app.circles c ON c.id = b.circle_id LEFT JOIN app.roles r ON r.id = b.role_id
        WHERE ${conds.join(' AND ')} ORDER BY lower(b.name)`,
      params,
    );
    return rows.rows;
  }

  async #roleCapRows(scope: Scope): Promise<Record<string, any>[]> {
    const params: unknown[] = [];
    const conds: string[] = ['r.archived_at IS NULL', 'r.spending_authority', 'r.spending_cap_minor IS NOT NULL'];
    conds.push(inScope('r', scope, params));
    const rows = await this.#db.query(
      `SELECT r.id, r.name, r.spending_cap_minor, r.spending_cap_period, r.spending_cap_currency, r.circle_id, c.name AS circle_name
         FROM app.roles r LEFT JOIN app.circles c ON c.id = r.circle_id
        WHERE ${conds.join(' AND ')} ORDER BY c.name NULLS FIRST, lower(r.name)`,
      params,
    );
    return rows.rows;
  }

  async #spentByBudget(budgetIds: string[]): Promise<Map<string, number>> {
    if (!budgetIds.length) return new Map();
    const rows = await this.#db.query(
      `SELECT budget_id, coalesce(sum(amount_minor), 0) AS n FROM app.transactions
        WHERE budget_id = ANY($1) AND kind = 'expense' AND voided_at IS NULL GROUP BY budget_id`,
      [budgetIds],
    );
    return new Map(rows.rows.map((r) => [r.budget_id as string, Number(r.n)]));
  }

  async #descendants(circleId: string): Promise<string[]> {
    const rows = await this.#db.query(
      `WITH RECURSIVE down AS (
         SELECT id FROM app.circles WHERE id = $1
         UNION ALL
         SELECT c.id FROM app.circles c JOIN down ON c.parent_circle_id = down.id
       ) SELECT id FROM down`,
      [circleId],
    );
    if (!rows.rowCount) throw new IdentityError('No such group.', 404);
    return rows.rows.map((r) => r.id as string);
  }

  async #circle(circleId: string): Promise<{ id: string; name: string }> {
    const r = await this.#db.query('SELECT id, name FROM app.circles WHERE id = $1', [circleId]);
    if (!r.rowCount) throw new IdentityError('No such group.', 404);
    return { id: r.rows[0].id, name: r.rows[0].name };
  }

  async #circleExists(circleId: string): Promise<void> {
    await this.#circle(circleId);
  }

  async #budget(id: string): Promise<Record<string, any>> {
    const r = await this.#db.query('SELECT * FROM app.budgets WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such budget.', 404);
    return r.rows[0];
  }

  async #role(id: string): Promise<Record<string, any>> {
    const r = await this.#db.query('SELECT * FROM app.roles WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such role.', 404);
    return r.rows[0];
  }

  async #transactionRow(id: string): Promise<Record<string, any>> {
    const r = await this.#db.query('SELECT * FROM app.transactions WHERE id = $1', [id]);
    if (!r.rowCount) throw new IdentityError('No such transaction.', 404);
    return r.rows[0];
  }
  async #budgetView(id: string) {
    const row = (await this.#db.query(
      `SELECT b.*, c.name AS circle_name, r.name AS role_name
         FROM app.budgets b LEFT JOIN app.circles c ON c.id = b.circle_id LEFT JOIN app.roles r ON r.id = b.role_id
        WHERE b.id = $1`, [id],
    )).rows[0];
    if (!row) throw new IdentityError('No such budget.', 404);
    const spent = (await this.#spentByBudget([id])).get(id) ?? 0;
    return { budget: this.#budgetShape(row, spent) };
  }

  #budgetShape(b: Record<string, any>, spent: number) {
    const amount = Number(b.amount_minor);
    return {
      id: b.id, circleId: b.circle_id ?? null, circleName: b.circle_name ?? null,
      roleId: b.role_id ?? null, roleName: b.role_name ?? null, name: b.name,
      category: b.category ?? '', amountMinor: amount, currency: b.currency ?? DEFAULT_CURRENCY,
      period: b.period, startDate: isoDate(b.start_date), endDate: isoDate(b.end_date),
      status: b.status, spentMinor: spent, remainingMinor: amount - spent,
      createdBy: b.created_by, createdAt: iso(b.created_at),
    };
  }

  #txShape(t: Record<string, any>) {
    return {
      id: t.id, circleId: t.circle_id ?? null, circleName: t.circle_name ?? null,
      budgetId: t.budget_id ?? null, roleId: t.role_id ?? null, kind: t.kind,
      amountMinor: Number(t.amount_minor), currency: t.currency ?? DEFAULT_CURRENCY,
      category: t.category ?? '', description: t.description ?? '',
      occurredOn: isoDate(t.occurred_on), recordedBy: t.recorded_by, recordedByName: t.recorded_by_name ?? '',
      recordedAt: iso(t.recorded_at), voided: Boolean(t.voided_at),
    };
  }

  async #transactionView(id: string) {
    const row = (await this.#db.query(
      `SELECT t.*, c.name AS circle_name, m.display_name AS recorded_by_name
         FROM app.transactions t LEFT JOIN app.circles c ON c.id = t.circle_id
         JOIN app.members m ON m.identity_uuid = t.recorded_by
        WHERE t.id = $1`, [id],
    )).rows[0];
    if (!row) throw new IdentityError('No such transaction.', 404);
    return { transaction: this.#txShape(row) };
  }

  #balanceShape(b: Record<string, any>) {
    return {
      id: b.id, accountName: b.account_name ?? 'Operating', amountMinor: Number(b.amount_minor),
      currency: b.currency ?? DEFAULT_CURRENCY, asOf: isoDate(b.as_of), note: b.note ?? '',
      recordedBy: b.recorded_by, recordedByName: b.recorded_by_name ?? '',
      recordedAt: iso(b.recorded_at), voided: Boolean(b.voided_at),
    };
  }

  async #balanceView(id: string) {
    const row = (await this.#db.query(
      `SELECT b.*, m.display_name AS recorded_by_name FROM app.balances b
         JOIN app.members m ON m.identity_uuid = b.recorded_by WHERE b.id = $1`, [id],
    )).rows[0];
    if (!row) throw new IdentityError('No such balance.', 404);
    return { balance: this.#balanceShape(row) };
  }
}

interface NewTx {
  circleId: string | null; budgetId: string | null; roleId: string | null; kind: TransactionKind;
  amountMinor: number; currency: string; category: string; description: string; occurredOn: string;
}

// ── pure helpers ─────────────────────────────────────────────────────────────

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}

function money(v: unknown, field: string, min: number): number {
  if (v === null || v === undefined || v === '') throw new IdentityError(`${field} is required.`);
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > 1e15) {
    throw new IdentityError(`${field} must be a whole number of minor units (cents).`);
  }
  return n;
}

const amountWords = (minor: number, currency: string) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(minor / 100);

function currencyOf(v: unknown): string {
  if (v === undefined || v === null || v === '') return DEFAULT_CURRENCY;
  if (typeof v !== 'string') throw new IdentityError('currency must be a 3-letter code (e.g. USD).');
  const c = v.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(c)) throw new IdentityError('currency must be a 3-letter code (e.g. USD).');
  return c;
}

function periodOf(v: unknown): FinancePeriod {
  if (v === undefined || v === null) return 'monthly';
  if (!isFinancePeriod(v)) throw new IdentityError('period must be daily, weekly, monthly, quarterly, annually or one_time.');
  return v;
}

function kindOf(v: unknown): TransactionKind {
  if (v !== 'revenue' && v !== 'expense') throw new IdentityError('kind must be revenue or expense.');
  return v;
}

function dateIn(v: unknown, field: string): string {
  if (typeof v !== 'string') throw new IdentityError(`${field} must be a date (YYYY-MM-DD).`);
  const s = v.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(new Date(`${s}T00:00:00Z`).getTime())) {
    throw new IdentityError(`${field} must be a date (YYYY-MM-DD).`);
  }
  return s;
}

function iso(v: unknown): string {
  return v instanceof Date ? v.toISOString() : String(v ?? '');
}

function isoDate(v: unknown): string | null {
  if (!v || v === '') return null;
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString().slice(0, 10);
  return String(v).slice(0, 10);
}