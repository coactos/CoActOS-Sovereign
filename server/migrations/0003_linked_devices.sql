-- Phase 4: linked browsers ("sign in on the web by scanning with your phone").
--
-- A browser makes its own non-extractable Ed25519 key and opens a short link
-- session. A signed-in phone approves it with a signature by the member's
-- CoActOS context key. The browser key then signs in on its own, until the
-- link expires or the member revokes it.

CREATE TABLE app.link_sessions (
  id             text        PRIMARY KEY,
  public_key     bytea       NOT NULL,
  label          text        NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  approved_at    timestamptz,
  device_id      text
);
CREATE INDEX link_sessions_expires_idx ON app.link_sessions (expires_at);

CREATE TABLE app.linked_devices (
  id              text        PRIMARY KEY,
  identity_uuid   text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  public_key      bytea       NOT NULL UNIQUE,
  label           text        NOT NULL,
  -- The phone's approval: the exact statement and its context-key signature.
  approval        jsonb       NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  last_used_at    timestamptz,
  revoked_at      timestamptz
);
CREATE INDEX linked_devices_member_idx ON app.linked_devices (identity_uuid);
