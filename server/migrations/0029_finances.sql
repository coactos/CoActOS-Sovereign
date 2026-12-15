-- Finances: budgets, revenues, expenses and entered bank balances.
-- A simple, scoped ledger — money is stored in integer minor units (cents) with a
-- 3-letter currency code; there is no double-entry. Transparency is the point.

-- Roles may carry spending authority: a budgeted amount their holder may spend per period.
-- A project- or team-scoped role's cap counts against that circle's budget.
ALTER TABLE app.roles ADD COLUMN spending_authority  boolean NOT NULL DEFAULT false;
ALTER TABLE app.roles ADD COLUMN spending_cap_minor   integer;
ALTER TABLE app.roles ADD COLUMN spending_cap_currency text NOT NULL DEFAULT 'USD';
ALTER TABLE app.roles ADD COLUMN spending_cap_period   text NOT NULL DEFAULT 'monthly'
  CHECK (spending_cap_period IN ('daily', 'weekly', 'monthly', 'quarterly', 'annually', 'one_time'));

-- Explicit budget allocations: to the organization (circle_id NULL), a team/project, or a role.
CREATE TABLE app.budgets (
  id           text        PRIMARY KEY,
  circle_id    text        REFERENCES app.circles (id) ON DELETE CASCADE,
  role_id      text        REFERENCES app.roles (id) ON DELETE CASCADE,
  name         text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  category     text        NOT NULL DEFAULT '',
  amount_minor integer     NOT NULL CHECK (amount_minor >= 0),
  currency     text        NOT NULL DEFAULT 'USD',
  period       text        NOT NULL DEFAULT 'monthly'
                           CHECK (period IN ('daily', 'weekly', 'monthly', 'quarterly', 'annually', 'one_time')),
  start_date   date,
  end_date     date,
  status       text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed', 'archived')),
  created_by   text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  archived_at  timestamptz
);
CREATE INDEX budgets_circle_idx ON app.budgets (circle_id);
CREATE INDEX budgets_role_idx ON app.budgets (role_id);

-- Actuals: revenue and expenses, scoped to a body of work and optionally tracked
-- against a budget (budget_id) or spent under a role's authority (role_id).
CREATE TABLE app.transactions (
  id           text        PRIMARY KEY,
  circle_id    text        REFERENCES app.circles (id) ON DELETE SET NULL,
  budget_id    text        REFERENCES app.budgets (id) ON DELETE SET NULL,
  role_id      text        REFERENCES app.roles (id) ON DELETE SET NULL,
  kind         text        NOT NULL CHECK (kind IN ('revenue', 'expense')),
  amount_minor integer     NOT NULL CHECK (amount_minor > 0),
  currency     text        NOT NULL DEFAULT 'USD',
  category     text        NOT NULL DEFAULT '',
  description  text        NOT NULL DEFAULT '',
  occurred_on  date        NOT NULL,
  recorded_by  text        NOT NULL REFERENCES app.members (identity_uuid),
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  voided_at    timestamptz,
  voided_by    text        REFERENCES app.members (identity_uuid)
);
CREATE INDEX transactions_circle_idx ON app.transactions (circle_id, occurred_on);
CREATE INDEX transactions_budget_idx ON app.transactions (budget_id);
CREATE INDEX transactions_role_idx ON app.transactions (role_id);

-- Entered bank balances (statements). The latest non-voided one is "money in the bank".
CREATE TABLE app.balances (
  id           text        PRIMARY KEY,
  account_name text        NOT NULL DEFAULT 'Operating',
  amount_minor integer     NOT NULL,
  currency     text        NOT NULL DEFAULT 'USD',
  as_of        date        NOT NULL,
  note         text        NOT NULL DEFAULT '',
  recorded_by  text        NOT NULL REFERENCES app.members (identity_uuid),
  recorded_at  timestamptz NOT NULL DEFAULT now(),
  voided_at    timestamptz,
  voided_by    text        REFERENCES app.members (identity_uuid)
);
CREATE INDEX balances_as_of_idx ON app.balances (as_of);