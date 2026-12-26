-- An AI tool (Claude, ChatGPT, …) signs in to work as an agent, on this server's own page and
-- with a code its sponsor gets in the app. No program has to hold the agent's keys for that.

-- For an agent whose keys come from its sponsor's own identity: what they were made with. No secret.
ALTER TABLE app.agents ADD COLUMN key_label text;

-- The code a sponsor types on that page. One at a time for an agent, used once.
CREATE TABLE app.agent_connect_codes (
  identity_uuid text        PRIMARY KEY REFERENCES app.agents (identity_uuid) ON DELETE CASCADE,
  sponsor       text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  code_hash     text        NOT NULL UNIQUE,
  expires_at    timestamptz NOT NULL
);

-- One row for each tool. It works only while the person who connected it answers for the agent.
CREATE TABLE app.agent_connections (
  id             text        PRIMARY KEY,
  identity_uuid  text        NOT NULL REFERENCES app.agents (identity_uuid) ON DELETE CASCADE,
  sponsor        text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  client_hash    text        NOT NULL,
  client_name    text        NOT NULL,  -- what it calls itself
  client_where   text        NOT NULL,  -- where its sign-in was sent
  redirect_uri   text        NOT NULL,
  challenge      text        NOT NULL,  -- PKCE, S256
  grant_hash     text        NOT NULL UNIQUE,  -- the authorization code, used once
  grant_until    timestamptz NOT NULL,
  opened_at      timestamptz,           -- when the tool came for its sign-in; until then it is not connected
  refresh_n      integer     NOT NULL DEFAULT 0,  -- the refresh token that is good now; each one works once
  refreshed_at   timestamptz,
  last_used_at   timestamptz,
  closed_at      timestamptz,
  close_reason   text        NOT NULL DEFAULT '',
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_connections_agent_idx ON app.agent_connections (identity_uuid);
