-- 0009_credentials_and_signatures.sql
-- The VC layer: vmc/vec/vrc/custom_endorsement mirror OpenVTC's four VC
-- types for interop; 'delegation' is a fifth, FPN-specific extension.

CREATE TABLE IF NOT EXISTS credentials (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  vc_type               TEXT NOT NULL CHECK(vc_type IN ('vmc', 'vec', 'vrc', 'custom_endorsement', 'delegation')),
  issuer_identity_id    INTEGER NOT NULL REFERENCES identities(id),
  issuer_identity_uuid  TEXT NOT NULL,                   -- identities.uuid FK target
  subject_identity_id   INTEGER NOT NULL REFERENCES identities(id),
  subject_identity_uuid TEXT NOT NULL,                   -- identities.uuid FK target
  w3c_vc_json           TEXT,
  claim                 TEXT,
  status                TEXT NOT NULL DEFAULT 'issued' CHECK(status IN ('pending_signatures', 'issued', 'revoked', 'expired')),
  threshold_required    INTEGER,
  valid_from            INTEGER NOT NULL,
  valid_until           INTEGER,
  status_list_id        INTEGER REFERENCES status_lists(id),
  status_list_index     INTEGER,
  superseded_by         INTEGER REFERENCES credentials(id),
  credential_digest     TEXT,                            -- SHA2-256 dedup key
  uuid                  TEXT UNIQUE NOT NULL,            -- UUIDv7 for cross-node dedup
  recorded_by_node      TEXT,
  replicated_at         INTEGER,
  created_at            INTEGER
);

CREATE INDEX IF NOT EXISTS idx_credentials_issuer ON credentials(issuer_identity_id);
CREATE INDEX IF NOT EXISTS idx_credentials_subject ON credentials(subject_identity_id);
CREATE INDEX IF NOT EXISTS idx_credentials_vc_type ON credentials(vc_type);
CREATE INDEX IF NOT EXISTS idx_credentials_status ON credentials(status);
CREATE INDEX IF NOT EXISTS idx_credentials_digest ON credentials(credential_digest) WHERE credential_digest IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_credentials_uuid ON credentials(uuid);

CREATE TABLE IF NOT EXISTS credential_signatures (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  credential_id            INTEGER NOT NULL REFERENCES credentials(id),
  credential_uuid          TEXT NOT NULL,                 -- credentials.uuid FK target
  signer_identity_id       INTEGER NOT NULL REFERENCES identities(id),
  signer_identity_uuid     TEXT NOT NULL,                 -- identities.uuid FK target
  signer_did_document_id   INTEGER REFERENCES did_documents(id),
  signer_did_document_uuid TEXT,                          -- did_documents.uuid FK target
  signature                BLOB NOT NULL,
  uuid                     TEXT UNIQUE NOT NULL,          -- UUIDv7 for cross-node dedup
  recorded_by_node         TEXT,
  replicated_at            INTEGER,
  signed_at                INTEGER,
  UNIQUE(credential_id, signer_identity_id)
);

CREATE INDEX IF NOT EXISTS idx_credential_signatures_credential ON credential_signatures(credential_id);
CREATE INDEX IF NOT EXISTS idx_credential_signatures_uuid ON credential_signatures(uuid);