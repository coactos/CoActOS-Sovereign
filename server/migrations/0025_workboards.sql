-- Workboards and tasks, ported from the SaaS schemas and re-keyed to Sovereign
-- conventions (D-34): a workboard belongs to a group (circle_id = a team *or* a
-- project — both are circles here), a task belongs to a group and sits on a board,
-- and a person is their VTA's UUID (identity_uuid) throughout, never a SaaS user id.
-- Only the data comes across; none of the SaaS behaviour does (AI task conversion,
-- template rows, avatar plumbing, …). Start/from-scratch templates stay in the
-- shared registry (client-core) rather than a table.

CREATE TABLE app.workboards (
  id             text        PRIMARY KEY,
  circle_id      text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  name           text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description    text        NOT NULL DEFAULT '',
  columns        jsonb       NOT NULL,
  done_column_id text,
  is_default     boolean     NOT NULL DEFAULT false,
  created_by     text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX workboards_circle_idx ON app.workboards (circle_id);

CREATE TABLE app.tasks (
  id                 text        PRIMARY KEY,
  circle_id          text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  name               text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  description        text        NOT NULL DEFAULT '',
  goals              text        NOT NULL DEFAULT '',
  definition_of_done text        NOT NULL DEFAULT '',
  status             text        NOT NULL DEFAULT 'To Do',
  priority           text        NOT NULL DEFAULT 'medium'
                                 CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  is_archived        boolean     NOT NULL DEFAULT false,
  is_completed       boolean     NOT NULL DEFAULT false,
  estimated_hours    numeric,
  actual_hours       numeric,
  due_date           timestamptz,
  completed_at       timestamptz,
  tags               jsonb       NOT NULL DEFAULT '[]',
  created_by         text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tasks_circle_idx ON app.tasks (circle_id);

CREATE TABLE app.task_assignees (
  id            text        PRIMARY KEY,
  task_id       text        NOT NULL REFERENCES app.tasks (id) ON DELETE CASCADE,
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  status        text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  unassigned_at timestamptz
);
CREATE INDEX task_assignees_task_idx ON app.task_assignees (task_id);
CREATE INDEX task_assignees_member_idx ON app.task_assignees (identity_uuid);

CREATE TABLE app.task_board_positions (
  id           text        PRIMARY KEY,
  task_id      text        NOT NULL REFERENCES app.tasks (id) ON DELETE CASCADE,
  workboard_id text        NOT NULL REFERENCES app.workboards (id) ON DELETE CASCADE,
  column_id    text        NOT NULL,
  position     integer     NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, workboard_id)
);
CREATE INDEX task_board_positions_board_idx ON app.task_board_positions (workboard_id, position);
