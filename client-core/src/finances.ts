/**
 * Finances: budgets, revenues, expenses and entered bank balances.
 *
 * Money amounts are integer minor units (cents) paired with a 3-letter currency
 * code. The dashboard rolls a scope up from its teams/projects and their roles,
 * so the organization can always see what is in the bank, what is coming in,
 * what is going out and what has been allocated.
 */

export type FinancePeriod = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'annually' | 'one_time';

export const FINANCE_PERIODS: readonly FinancePeriod[] = ['daily', 'weekly', 'monthly', 'quarterly', 'annually', 'one_time'];

export function isFinancePeriod(v: unknown): v is FinancePeriod {
  return typeof v === 'string' && (FINANCE_PERIODS as readonly string[]).includes(v);
}

/**
 * The calendar period around a day (`YYYY-MM-DD`), first and last day included:
 * weeks start on Monday. Null for `one_time`, which never starts again.
 */
export function financePeriodRange(period: FinancePeriod, day: string): { from: string; to: string } | null {
  const [y, m, d] = day.split('-').map(Number);
  const iso = (year: number, month: number, date: number) => new Date(Date.UTC(year, month, date)).toISOString().slice(0, 10);
  switch (period) {
    case 'daily': return { from: day, to: day };
    case 'weekly': {
      const monday = d - ((new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7);
      return { from: iso(y, m - 1, monday), to: iso(y, m - 1, monday + 6) };
    }
    case 'monthly': return { from: iso(y, m - 1, 1), to: iso(y, m, 0) };
    case 'quarterly': {
      const first = m - 1 - ((m - 1) % 3);
      return { from: iso(y, first, 1), to: iso(y, first + 3, 0) };
    }
    case 'annually': return { from: iso(y, 0, 1), to: iso(y, 12, 0) };
    case 'one_time': return null;
  }
}

export type TransactionKind = 'revenue' | 'expense';

/** An explicit budget allocation, with what has been spent against it. */
export interface FinanceBudget {
  id: string;
  circleId: string | null;
  circleName: string | null;
  roleId: string | null;
  roleName: string | null;
  name: string;
  category: string;
  amountMinor: number;
  currency: string;
  period: FinancePeriod;
  startDate: string | null;
  endDate: string | null;
  status: 'active' | 'closed' | 'archived';
  spentMinor: number;
  remainingMinor: number;
  createdBy: string;
  createdAt: string;
}

/** One revenue or expense, scoped to a body of work. */
export interface FinanceTransaction {
  id: string;
  circleId: string | null;
  circleName: string | null;
  budgetId: string | null;
  roleId: string | null;
  kind: TransactionKind;
  amountMinor: number;
  currency: string;
  category: string;
  description: string;
  occurredOn: string;
  recordedBy: string;
  recordedByName: string;
  recordedAt: string;
  voided: boolean;
}

/** An entered bank balance statement. */
export interface FinanceBalance {
  id: string;
  accountName: string;
  amountMinor: number;
  currency: string;
  asOf: string;
  note: string;
  recordedBy: string;
  recordedByName: string;
  recordedAt: string;
  voided: boolean;
}

/** A role's spending authority, as a budgeted amount (counts against its circle). */
export interface FinanceRoleBudget {
  roleId: string;
  roleName: string;
  circleId: string | null;
  circleName: string | null;
  capMinor: number;
  capPeriod: FinancePeriod;
  currency: string;
  /** In the period that is running now. */
  spentMinor: number;
  remainingMinor: number;
}

export interface FinanceDashboard {
  scope: { circleId: string; name: string } | null;
  currency: string;
  /** The latest entered balance ("money in the bank"), if any. */
  balanceMinor: number | null;
  balanceAsOf: string | null;
  /** All-time totals for the scope (revenue − expense). */
  revenueMinor: number;
  expenseMinor: number;
  netMinor: number;
  /** Active explicit budgets + role spending caps in scope. */
  allocatedMinor: number;
  budgets: FinanceBudget[];
  roles: FinanceRoleBudget[];
  you: { canView: boolean; canEnter: boolean; canRevenue: boolean; canManage: boolean };
}

export interface FinanceTransactions {
  transactions: FinanceTransaction[];
  /** Members' payments, as one total, for viewers who may not see them one by one. */
  fromPaymentsMinor?: number;
}

export interface NewTransaction {
  circleId?: string | null;
  budgetId?: string | null;
  roleId?: string | null;
  kind: TransactionKind;
  amountMinor: number;
  category?: string;
  description?: string;
  occurredOn: string;
}

export interface NewBudget {
  circleId?: string | null;
  roleId?: string | null;
  name: string;
  category?: string;
  amountMinor: number;
  period?: FinancePeriod;
  startDate?: string | null;
  endDate?: string | null;
}

export interface NewBalance {
  accountName?: string;
  amountMinor: number;
  asOf: string;
  note?: string;
}