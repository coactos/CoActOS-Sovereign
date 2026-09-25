-- 0008_delegations_and_grants.sql
-- Accountability/custody links for non-human subjects (delegations), plus
-- the fast-path authorization index (grants) derived from credentials and
-- delegations.

CREATE TABLE IF NOT EXISTS delegations (
  id                        INTEGER PRIMARY KEY AUTOINCREMENT,
  principal_identity_id     INTEGER NOT NULL REFERENCES identities(id),
  principal_identity_uuid   TEXT NOT NULL,               -- identities.uuid FK target
  dependent_identity_id     INTEGER NOT NULL REFERENCES identities(id),
  dependent_identity_uuid   TEXT NOT NULL,               -- identities.uuid FK target
  relationship_type         TEXT NOT NULL CHECK(relationship_type IN ('operates', 'owns', 'represents', 'employs')),
  scope                     TEXT,
  credential_id             INTEGER REFERENCES credentials(id),
  credential_uuid           TEXT,                        -- credentials.uuid FK target
  granted_at                INTEGER,
  expires_at                INTEGER,
  revoked_at                INTEGER,
  uuid                      TEXT UNIQUE NOT NULL,        -- UUIDv7 for cross-node dedup
  recorded_by_node          TEXT,
  replicated_at             INTEGER
);

CREATE INDEX IF NOT EXISTS idx_delegations_principal ON delegations(principal_identity_id);
CREATE INDEX IF NOT EXISTS idx_delegations_dependent ON delegations(dependent_identity_id);
CREATE INDEX IF NOT EXISTS idx_delegations_uuid ON delegations(uuid);

CREATE TABLE IF NOT EXISTS grants (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  grantee_identity_id    INTEGER NOT NULL REFERENCES identities(id),
  grantee_identity_uuid  TEXT NOT NULL,                 -- identities.uuid FK target
  scope_identity_id      INTEGER REFERENCES identities(id),
  scope_identity_uuid    TEXT,                          -- identities.uuid FK target
  permission             TEXT NOT NULL,
  source_credential_id   INTEGER REFERENCES credentials(id),
  source_credential_uuid TEXT,                          -- credentials.uuid FK target
  source_delegation_id   INTEGER REFERENCES delegations(id),
  source_delegation_uuid TEXT,                          -- delegations.uuid FK target
  granted_at             INTEGER,
  revoked_at             INTEGER,
  uuid                   TEXT UNIQUE NOT NULL,          -- UUIDv7 for cross-node dedup
  recorded_by_node       TEXT,
  replicated_at          INTEGER
);

CREATE INDEX IF NOT EXISTS idx_grants_grantee ON grants(grantee_identity_id);
CREATE INDEX IF NOT EXISTS idx_grants_scope ON grants(scope_identity_id);
CREATE INDEX IF NOT EXISTS idx_grants_permission ON grants(permission);
CREATE INDEX IF NOT EXISTS idx_grants_uuid ON grants(uuid);