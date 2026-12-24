-- The Decision Log and people's icons, on the tables that already hold boards,
-- tasks, decisions and members.
--
-- 1. A Decision Log is a workboard of kind 'decision_log': one per Space, and one
--    for the organization itself (circle_id NULL). Boards and tasks could only
--    belong to a Space until now, so their circle_id becomes optional. SQLite
--    cannot relax a column in place: the four board tables are copied into new
--    ones. The old child tables go first, so dropping the old parents cascades
--    into nothing.
CREATE TABLE app.workboards_new (
  id             text        PRIMARY KEY,
  circle_id      text        REFERENCES app.circles (id) ON DELETE CASCADE,  -- NULL: the organization's
  kind           text        NOT NULL DEFAULT 'board' CHECK (kind IN ('board', 'decision_log')),
  name           text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description    text        NOT NULL DEFAULT '',
  columns        jsonb       NOT NULL,
  done_column_id text,
  is_default     boolean     NOT NULL DEFAULT false,
  created_by     text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app.tasks_new (
  id                 text        PRIMARY KEY,
  circle_id          text        REFERENCES app.circles (id) ON DELETE CASCADE,  -- NULL: the organization's
  decision_id        text        REFERENCES app.decisions (id) ON DELETE SET NULL,  -- the decision it follows from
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
CREATE TABLE app.task_assignees_new (
  id            text        PRIMARY KEY,
  task_id       text        NOT NULL REFERENCES app.tasks_new (id) ON DELETE CASCADE,
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  status        text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  assigned_at   timestamptz NOT NULL DEFAULT now(),
  unassigned_at timestamptz
);
CREATE TABLE app.task_board_positions_new (
  id           text        PRIMARY KEY,
  task_id      text        NOT NULL REFERENCES app.tasks_new (id) ON DELETE CASCADE,
  workboard_id text        NOT NULL REFERENCES app.workboards_new (id) ON DELETE CASCADE,
  column_id    text        NOT NULL,
  position     integer     NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (task_id, workboard_id)
);

INSERT INTO app.workboards_new (id, circle_id, name, description, columns, done_column_id, is_default, created_by, created_at, updated_at)
  SELECT id, circle_id, name, description, columns, done_column_id, is_default, created_by, created_at, updated_at FROM app.workboards;
INSERT INTO app.tasks_new (id, circle_id, name, description, goals, definition_of_done, status, priority, is_archived, is_completed,
                           estimated_hours, actual_hours, due_date, completed_at, tags, created_by, created_at, updated_at)
  SELECT id, circle_id, name, description, goals, definition_of_done, status, priority, is_archived, is_completed,
         estimated_hours, actual_hours, due_date, completed_at, tags, created_by, created_at, updated_at FROM app.tasks;
INSERT INTO app.task_assignees_new (id, task_id, identity_uuid, status, assigned_at, unassigned_at)
  SELECT id, task_id, identity_uuid, status, assigned_at, unassigned_at FROM app.task_assignees;
INSERT INTO app.task_board_positions_new (id, task_id, workboard_id, column_id, position, created_at, updated_at)
  SELECT id, task_id, workboard_id, column_id, position, created_at, updated_at FROM app.task_board_positions;

DROP TABLE app.task_board_positions;
DROP TABLE app.task_assignees;
DROP TABLE app.tasks;
DROP TABLE app.workboards;
ALTER TABLE app.workboards_new RENAME TO workboards;
ALTER TABLE app.tasks_new RENAME TO tasks;
ALTER TABLE app.task_assignees_new RENAME TO task_assignees;
ALTER TABLE app.task_board_positions_new RENAME TO task_board_positions;

CREATE INDEX workboards_circle_idx ON app.workboards (circle_id);
CREATE UNIQUE INDEX workboards_circle_log_idx ON app.workboards (circle_id) WHERE kind = 'decision_log' AND circle_id IS NOT NULL;
CREATE UNIQUE INDEX workboards_org_log_idx ON app.workboards (kind) WHERE kind = 'decision_log' AND circle_id IS NULL;
CREATE INDEX tasks_circle_idx ON app.tasks (circle_id);
CREATE INDEX tasks_decision_idx ON app.tasks (decision_id) WHERE decision_id IS NOT NULL;
CREATE INDEX task_assignees_task_idx ON app.task_assignees (task_id);
CREATE INDEX task_assignees_member_idx ON app.task_assignees (identity_uuid);
CREATE INDEX task_board_positions_board_idx ON app.task_board_positions (workboard_id, position);

-- 2. A decision remembers the chat it was proposed in and the quick vote it settles.
ALTER TABLE app.decisions ADD COLUMN conversation_id text REFERENCES app.conversations (id);
ALTER TABLE app.decisions ADD COLUMN vote_id text REFERENCES app.votes (id);
-- The tasks agreed when finalizing; they are created when the record is signed.
ALTER TABLE app.decision_records ADD COLUMN tasks jsonb;

-- 3. How a member appears in this organization: a picture (uploaded, or a link to
--    one), else their initials on the colour they chose. picture_id is the random
--    name the uploaded picture is served under; it changes with every upload.
ALTER TABLE app.members ADD COLUMN icon_color text;
ALTER TABLE app.members ADD COLUMN picture_id text;
ALTER TABLE app.members ADD COLUMN picture_data bytea;
ALTER TABLE app.members ADD COLUMN picture_mime text;
ALTER TABLE app.members ADD COLUMN picture_url text;
CREATE UNIQUE INDEX members_picture_idx ON app.members (picture_id) WHERE picture_id IS NOT NULL;
