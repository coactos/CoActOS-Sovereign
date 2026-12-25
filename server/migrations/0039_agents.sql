-- AI agents as members. An agent has its own identity (a did:scid:vh VTA) and always a
-- person who answers for it, its sponsor. It is never counted, asked to vote or to sign
-- for others: whatever counts or gathers people asks for kind = 'human'.
ALTER TABLE app.members ADD COLUMN kind text NOT NULL DEFAULT 'human' CHECK (kind IN ('human', 'ai_agent'));

-- A one-time link a member gives to the program that runs their agent.
CREATE TABLE app.agent_links (
  token_hash text        PRIMARY KEY,
  sponsor    text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

-- `waiting` until its sponsor signs; only then does it get a row in app.members.
CREATE TABLE app.agents (
  identity_uuid text        PRIMARY KEY,
  did           text        NOT NULL UNIQUE,
  name          text        NOT NULL,
  about         text        NOT NULL DEFAULT '',
  status        text        NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'admitted', 'ended')),
  rotation_log  jsonb       NOT NULL,
  delegation    jsonb       NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  admitted_at   timestamptz,
  paused_at     timestamptz,
  paused_by     text        REFERENCES app.members (identity_uuid),
  paused_as     text        CHECK (paused_as IN ('sponsor', 'admin')),
  pause_reason  text        NOT NULL DEFAULT '',
  ended_at      timestamptz,
  ended_by      text        REFERENCES app.members (identity_uuid)
);

-- Who answers for an agent, and who did before: one signed sponsor credential each.
CREATE TABLE app.agent_sponsorships (
  id            text        PRIMARY KEY,
  identity_uuid text        NOT NULL REFERENCES app.agents (identity_uuid) ON DELETE CASCADE,
  sponsor       text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  ceremony_id   text        NOT NULL REFERENCES app.signature_ceremonies (id),
  status        text        NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'active', 'closed')),
  valid_until   timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  signed_at     timestamptz,
  closed_at     timestamptz,
  close_reason  text        NOT NULL DEFAULT '',
  warned_at     timestamptz,  -- told that it ends soon
  lapsed_at     timestamptz   -- told that it has ended
);
CREATE INDEX agent_sponsorships_agent_idx ON app.agent_sponsorships (identity_uuid, status);
CREATE UNIQUE INDEX agent_sponsorships_active_idx ON app.agent_sponsorships (identity_uuid) WHERE status = 'active';
