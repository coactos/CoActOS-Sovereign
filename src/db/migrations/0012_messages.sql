-- 0012_messages.sql
-- TSP messages, routed to specific DID service endpoints (DID-level, not
-- identity-level). Messages are TSP point-to-point — never replicated via pubsub.

CREATE TABLE IF NOT EXISTS messages (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  from_did_document_id   INTEGER REFERENCES did_documents(id),
  from_did_document_uuid TEXT,                         -- did_documents.uuid FK target
  to_did_document_id     INTEGER REFERENCES did_documents(id),
  to_did_document_uuid   TEXT,                         -- did_documents.uuid FK target
  type                   TEXT,
  payload                BLOB,
  decrypted_payload      TEXT,
  read                   INTEGER DEFAULT 0,
  created_at             INTEGER
);

CREATE INDEX IF NOT EXISTS idx_messages_to ON messages(to_did_document_id);
CREATE INDEX IF NOT EXISTS idx_messages_from ON messages(from_did_document_id);