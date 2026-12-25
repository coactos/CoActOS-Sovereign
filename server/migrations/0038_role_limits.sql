-- Roles that hold: required skills, tasks given to a role, and the acts that wait
-- for someone's approval. A role's spending limit was only shown until now; the
-- server enforces it from here on (roles/role-spending.ts).
ALTER TABLE app.roles ADD COLUMN required_skills jsonb NOT NULL DEFAULT '[]';  -- [{ name, level | null }]
ALTER TABLE app.roles ADD COLUMN approvals       jsonb NOT NULL DEFAULT '[]';  -- acts under this role that always wait for approval

-- A task may belong to a role: whoever holds it does the task.
ALTER TABLE app.tasks ADD COLUMN role_id text REFERENCES app.roles (id) ON DELETE SET NULL;
CREATE INDEX tasks_role_idx ON app.tasks (role_id) WHERE role_id IS NOT NULL;

-- An act that waits. It is carried out once, when someone who defines roles there approves it.
CREATE TABLE app.role_requests (
  id             text        PRIMARY KEY,
  role_id        text        NOT NULL REFERENCES app.roles (id) ON DELETE CASCADE,
  action         text        NOT NULL,
  reason         text        NOT NULL CHECK (reason IN ('always', 'over_limit')),
  proposed       jsonb       NOT NULL,
  task_id        text        REFERENCES app.tasks (id) ON DELETE CASCADE,
  status         text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'approved', 'refused', 'withdrawn')),
  requested_by   text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  requested_at   timestamptz NOT NULL DEFAULT now(),
  decided_by     text        REFERENCES app.members (identity_uuid),
  decided_at     timestamptz,
  answer         text        NOT NULL DEFAULT '',
  transaction_id text        REFERENCES app.transactions (id) ON DELETE SET NULL
);
CREATE INDEX role_requests_role_idx ON app.role_requests (role_id, status);
CREATE INDEX role_requests_by_idx ON app.role_requests (requested_by, status);
CREATE UNIQUE INDEX role_requests_task_idx ON app.role_requests (task_id) WHERE status = 'open' AND task_id IS NOT NULL;
