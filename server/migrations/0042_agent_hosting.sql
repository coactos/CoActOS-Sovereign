-- Agents that an agent service runs for this organization. The service asks for this list
-- with a token of its own; it is never called from here.

-- When the service was last heard from, and what it allows. One row at most.
CREATE TABLE app.agent_host (
  id               integer     PRIMARY KEY CHECK (id = 1),
  seen_at          timestamptz NOT NULL,
  slots            integer     NOT NULL,
  most_run_cents   integer     NOT NULL,
  most_month_cents integer     NOT NULL
);

-- `wanted` until the agent has asked to join, `made` from then on, `gone` once the service has deleted its keys.
CREATE TABLE app.agent_hosting (
  id            text        PRIMARY KEY,
  identity_uuid text        UNIQUE REFERENCES app.agents (identity_uuid) ON DELETE CASCADE,
  name          text        NOT NULL,
  about         text        NOT NULL DEFAULT '',
  asked_by      text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  settings      jsonb       NOT NULL,
  version       integer     NOT NULL DEFAULT 1,  -- goes up with each change made here
  applied       integer     NOT NULL DEFAULT 0,  -- the version the service works with
  tries         integer     NOT NULL DEFAULT 0,  -- each try has a link of its own
  status        text        NOT NULL DEFAULT 'wanted' CHECK (status IN ('wanted', 'failed', 'made', 'gone')),
  error         text        NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE app.agent_links ADD COLUMN hosting_id text;
