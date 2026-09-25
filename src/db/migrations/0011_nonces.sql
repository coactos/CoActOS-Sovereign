-- 0011_nonces.sql
-- Replay protection — local only, never replicated.
-- identity_uuid added for distributed reference consistency.

CREATE TABLE IF NOT EXISTS nonces (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id     INTEGER NOT NULL REFERENCES identities(id),
  identity_uuid   TEXT NOT NULL,            -- identities.uuid FK target
  nonce           TEXT NOT NULL,
  purpose         TEXT,
  seen_at         INTEGER NOT NULL,
  expires_at      INTEGER,
  UNIQUE(identity_id, nonce)
);