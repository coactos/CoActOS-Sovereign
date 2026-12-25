-- The agent door: what AI agents did through it, and comments on tasks.

-- One row for each thing an agent did, asked approval for or was refused. What it read is not kept here.
CREATE TABLE app.agent_actions (
  id            bigserial   PRIMARY KEY,
  identity_uuid text        NOT NULL REFERENCES app.agents (identity_uuid) ON DELETE CASCADE,
  role_id       text        REFERENCES app.roles (id) ON DELETE SET NULL,
  sponsor       text        REFERENCES app.members (identity_uuid) ON DELETE SET NULL,  -- who answered for it then
  tool          text        NOT NULL,
  request_key   text,       -- the agent's own number for this act: the same one again is not done twice
  outcome       text        NOT NULL DEFAULT 'working' CHECK (outcome IN ('working', 'done', 'waiting', 'refused')),
  about         text        NOT NULL DEFAULT '',
  link          text,       -- the page in the app
  result        jsonb,
  at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_actions_agent_idx ON app.agent_actions (identity_uuid, id);
CREATE UNIQUE INDEX agent_actions_key_idx ON app.agent_actions (identity_uuid, request_key) WHERE request_key IS NOT NULL;

CREATE TABLE app.task_comments (
  id         text        PRIMARY KEY,
  task_id    text        NOT NULL REFERENCES app.tasks (id) ON DELETE CASCADE,
  author     text        NOT NULL REFERENCES app.members (identity_uuid),
  content    text        NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_comments_task_idx ON app.task_comments (task_id, created_at);
