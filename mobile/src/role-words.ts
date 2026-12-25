/** Words and amounts for a role's limits, shared by the screens that show them. */
import type { FinancePeriod, RoleRequest, RoleSpending } from '@coactos/client-core';

export const PERIOD_LABEL: Record<FinancePeriod, string> = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', annually: 'Annually', one_time: 'One-time' };
const LEFT_FOR: Record<FinancePeriod, string> = { daily: 'today', weekly: 'this week', monthly: 'this month', quarterly: 'this quarter', annually: 'this year', one_time: 'in total' };

/** "1,234.56" → minor units; null if it is not a plain amount of zero or more. */
export function toMinor(v: string): number | null {
  const s = v.trim().replace(/^[^\d.,-]+/, '').replace(/,(?=\d{3}(\D|$))/g, '');
  return /^(\d+(\.\d{1,2})?|\.\d{1,2})$/.test(s) ? Math.round(Number(s) * 100) : null;
}

export const money = (minor: number, currency: string): string => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(minor / 100);

/** "$40.00 of $100.00 left this month", or how far over it is after an approved expense. */
export function spendingLeft(s: RoleSpending, period: FinancePeriod): string {
  return s.remainingMinor < 0
    ? `${money(-s.remainingMinor, s.currency)} over its limit of ${money(s.capMinor, s.currency)} ${LEFT_FOR[period]}`
    : `${money(s.remainingMinor, s.currency)} of ${money(s.capMinor, s.currency)} left ${LEFT_FOR[period]}`;
}

/** What someone asks to do, in one line. */
export function requestWords(r: RoleRequest): string {
  if (r.expense) return `Record an expense of ${money(r.expense.amountMinor, r.expense.currency)}${r.expense.description ? ` for ${r.expense.description}` : ''}`;
  return `Finish the task “${r.task?.name ?? ''}”`;
}
export const requestReason = (r: RoleRequest): string => (r.reason === 'over_limit' ? 'Above the role’s spending limit'
  : r.requestedBy.agent && r.expense ? 'A person approves every expense of an AI agent' : 'This role always asks first');
