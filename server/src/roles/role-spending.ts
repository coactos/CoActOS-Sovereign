/** What a role has spent against its limit, counted in the calendar period around a day. */
import { financePeriodRange, type FinancePeriod } from '@coactos/client-core/finances';
import type { RoleSpending } from '@coactos/client-core/roles';
import type { Db } from '../db/sqlite.js';

export interface SpendingRole { id: string; spending_cap_minor: number | null; spending_cap_currency: string | null; spending_cap_period: FinancePeriod | null }

export const today = () => new Date().toISOString().slice(0, 10);

/** SQL for the sum, over `$n` parameters added to `params`. Voided expenses and `exceptId` do not count. */
export function spentSql(role: SpendingRole, day: string, params: unknown[], exceptId: string | null = null): string {
  const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
  const range = financePeriodRange(role.spending_cap_period ?? 'monthly', day);
  const conds = [`s.role_id = ${add(role.id)}`, `s.currency = ${add(role.spending_cap_currency ?? 'USD')}`, "s.kind = 'expense'", 's.voided_at IS NULL'];
  if (range) conds.push(`s.occurred_on >= ${add(range.from)}`, `s.occurred_on <= ${add(range.to)}`);
  if (exceptId) conds.push(`s.id <> ${add(exceptId)}`);
  return `(SELECT coalesce(sum(s.amount_minor), 0) FROM app.transactions s WHERE ${conds.join(' AND ')})`;
}

export async function roleSpending(db: Db, role: SpendingRole, day: string, exceptId: string | null = null): Promise<RoleSpending> {
  const params: unknown[] = [];
  const spent = Number((await db.query(`SELECT ${spentSql(role, day, params, exceptId)} AS n`, params)).rows[0].n);
  const cap = Number(role.spending_cap_minor ?? 0);
  const range = financePeriodRange(role.spending_cap_period ?? 'monthly', day);
  return { capMinor: cap, spentMinor: spent, remainingMinor: cap - spent, currency: role.spending_cap_currency ?? 'USD', from: range?.from ?? null, to: range?.to ?? null };
}
