-- 0003_keys.sql
-- Key material — only ever populated for identities with custody='local';
-- encrypted_secret_key is NULL for remotely-pushed identities (public_key only).
--
-- identity_uuid / did_document_uuid = distributed references

CREATE TABLE IF NOT EXISTS keys (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id           INTEGER NOT NULL REFERENCES identities(id),
  identity_uuid         TEXT NOT NULL,            -- identities.uuid FK target
  did_document_id       INTEGER REFERENCES did_documents(id),
  did_document_uuid     TEXT,                     -- did_documents.uuid FK target
  key_type              TEXT NOT NULL CHECK(key_type IN ('ed25519', 'x25519')),
  public_key            BLOB NOT NULL,
  encrypted_secret_key  BLOB,                     -- NULL when custody='remote'
  salt                  BLOB,
  nonce                 BLOB,
  auth_tag              BLOB,
  rotation_version      INTEGER NOT NULL DEFAULT 0,
  uuid                  TEXT UNIQUE NOT NULL,     -- UUIDv7 for cross-node dedup
  recorded_by_node      TEXT,
  replicated_at         INTEGER,
  created_at            INTEGER,
  UNIQUE(identity_id, did_document_id, key_type, rotation_version)
);

CREATE INDEX IF NOT EXISTS idx_keys_identity ON keys(identity_id);
CREATE INDEX IF NOT EXISTS idx_keys_identity_uuid ON keys(identity_uuid);
CREATE INDEX IF NOT EXISTS idx_keys_uuid ON keys(uuid);