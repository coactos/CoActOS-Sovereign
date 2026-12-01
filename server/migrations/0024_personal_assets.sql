-- A member's Personal Space assets mirrored to their instance (P3), so a linked
-- browser can see and manage them. The device holds the canonical app DB on the agent;
-- this is the server-side mirror of the current state of each asset.
CREATE TABLE app.personal_assets (
  id             text        PRIMARY KEY,
  identity_uuid  text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  kind           text        NOT NULL CHECK (kind IN ('file', 'external', 'native')),
  name           text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  content_ref    text        NOT NULL,
  content_digest text,
  mime           text,
  binding        text        NOT NULL DEFAULT 'reference' CHECK (binding IN ('reference', 'pinned')),
  status         text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'deleted')),
  version        integer     NOT NULL DEFAULT 1,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX personal_assets_member_idx ON app.personal_assets (identity_uuid);
