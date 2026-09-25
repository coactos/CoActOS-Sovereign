-- 0002_did_documents.sql
-- One or more DID documents per identity. The root identity (did:scid:vh)
-- has is_primary=1. Context-scoped DIDs (C-DID, M-DID, R-DID, P-DID) are
-- did:peer:4 rows with is_primary=0 and context_type set.
--
-- context_type / context_ref_id track which context (community, relationship,
-- persona) a scoped DID belongs to. NULL on the root identity.
--
-- UNIQUE(identity_id, did) allows multiple DIDs of the same method per identity
-- (e.g., one identity can have many peer:4 DIDs in different contexts).

CREATE TABLE IF NOT EXISTS did_documents (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  identity_id       INTEGER REFERENCES identities(id),
  identity_uuid     TEXT NOT NULL,            -- identities.uuid FK target for distributed reference
  did               TEXT UNIQUE NOT NULL,     -- the actual DID string
  method            TEXT NOT NULL,
  document_json     TEXT,
  is_primary        INTEGER DEFAULT 0,
  status            TEXT DEFAULT 'active' CHECK(status IN ('active', 'deactivated', 'superseded')),
  context_type      TEXT CHECK(context_type IN ('community', 'relationship', 'persona', NULL)),
  context_ref_id    INTEGER,                 -- FK to identities.id (community) or relationships.id or profiles.id
  uuid              TEXT UNIQUE NOT NULL,     -- UUIDv7 for cross-node dedup
  recorded_by_node  TEXT,
  replicated_at     INTEGER,
  created_at        INTEGER,
  updated_at        INTEGER,
  UNIQUE(identity_id, did)
);

CREATE INDEX IF NOT EXISTS idx_did_documents_identity ON did_documents(identity_id);
CREATE INDEX IF NOT EXISTS idx_did_documents_identity_uuid ON did_documents(identity_uuid);
CREATE INDEX IF NOT EXISTS idx_did_documents_uuid ON did_documents(uuid);
