-- Recognition: people say what someone did for finished work they shared, and someone else who was there agrees.

-- When a project was finished, so that only people who were in it by then can speak for it.
ALTER TABLE app.circles ADD COLUMN completed_at timestamptz;
UPDATE app.circles SET completed_at = updated_at WHERE status = 'completed';

CREATE TABLE app.recognitions (
  id             text        PRIMARY KEY,
  subject        text        NOT NULL REFERENCES app.members (identity_uuid),
  work_kind      text        NOT NULL CHECK (work_kind IN ('project', 'task', 'role')),
  -- A circle, a task or a role assignment. Its name is kept as it was, and stays if the work is deleted.
  work_id        text        NOT NULL,
  work_name      text        NOT NULL,
  circle_id      text        REFERENCES app.circles (id),
  note           text        NOT NULL,
  skill          text        NOT NULL DEFAULT '',
  nominated_by   text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Set when the first other person agrees. Until then only those who may agree see it.
  recognized_at  timestamptz,
  -- The person it is about does not want it shown. It then counts for nothing.
  hidden_at      timestamptz,
  UNIQUE (subject, work_kind, work_id),
  CHECK (subject <> nominated_by)
);
CREATE INDEX recognitions_waiting_idx ON app.recognitions (created_at) WHERE recognized_at IS NULL;

CREATE TABLE app.recognition_endorsements (
  recognition_id text        NOT NULL REFERENCES app.recognitions (id) ON DELETE CASCADE,
  identity_uuid  text        NOT NULL REFERENCES app.members (identity_uuid),
  at             timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (recognition_id, identity_uuid)
);
