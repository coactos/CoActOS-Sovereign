-- 0007_governance.sql
-- Governance parameters per VTC/VTN. admin_threshold_m/n back the M-of-N
-- signature model seen in the VRC/VMC issuance flow.

CREATE TABLE IF NOT EXISTS governance (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  community_identity_id    INTEGER NOT NULL UNIQUE REFERENCES identities(id),
  community_identity_uuid  TEXT NOT NULL,               -- identities.uuid FK target
  admin_threshold_m        INTEGER,
  admin_threshold_n        INTEGER,
  policy_rules             TEXT,
  parent_community_id      INTEGER REFERENCES identities(id),
  parent_community_uuid    TEXT,                        -- identities.uuid FK target
  admin_did_document_ids   TEXT,
  uuid                     TEXT UNIQUE NOT NULL,        -- UUIDv7 for cross-node dedup
  recorded_by_node         TEXT,
  replicated_at            INTEGER,
  updated_at               INTEGER
);

CREATE INDEX IF NOT EXISTS idx_governance_uuid ON governance(uuid);