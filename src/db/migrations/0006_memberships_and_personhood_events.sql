-- 0006_memberships_and_personhood_events.sql
-- VTA -> VTC, VTC -> VTN membership rows, plus the personhood ceremony
-- audit trail (challenged / asserted / revoked events).

CREATE TABLE IF NOT EXISTS memberships (
  id                       INTEGER PRIMARY KEY AUTOINCREMENT,
  member_identity_id       INTEGER NOT NULL REFERENCES identities(id),
  member_identity_uuid     TEXT NOT NULL,               -- identities.uuid FK target
  community_identity_id    INTEGER NOT NULL REFERENCES identities(id),
  community_identity_uuid  TEXT NOT NULL,               -- identities.uuid FK target
  role                     TEXT NOT NULL DEFAULT 'member',
  status                   TEXT NOT NULL CHECK(status IN ('pending', 'active', 'revoked')),
  membership_credential_id INTEGER REFERENCES credentials(id),
  membership_credential_uuid TEXT,                      -- credentials.uuid FK target
  personhood_asserted      INTEGER NOT NULL DEFAULT 0,
  personhood_asserted_at   INTEGER,
  uuid                     TEXT UNIQUE NOT NULL,        -- UUIDv7 for cross-node dedup
  recorded_by_node         TEXT,
  replicated_at            INTEGER,
  issued_at                INTEGER,
  revoked_at               INTEGER,
  UNIQUE(member_identity_id, community_identity_id)
);

CREATE INDEX IF NOT EXISTS idx_memberships_member ON memberships(member_identity_id);
CREATE INDEX IF NOT EXISTS idx_memberships_community ON memberships(community_identity_id);
CREATE INDEX IF NOT EXISTS idx_memberships_uuid ON memberships(uuid);

CREATE TABLE IF NOT EXISTS personhood_events (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  membership_id      INTEGER NOT NULL REFERENCES memberships(id),
  membership_uuid    TEXT NOT NULL,                     -- memberships.uuid FK target
  event              TEXT NOT NULL CHECK(event IN ('challenged', 'asserted', 'revoked')),
  reason             TEXT,
  actor_identity_id  INTEGER REFERENCES identities(id),
  actor_identity_uuid TEXT,                            -- identities.uuid FK target
  uuid               TEXT UNIQUE NOT NULL,             -- UUIDv7 for cross-node dedup
  recorded_by_node   TEXT,
  replicated_at      INTEGER,
  occurred_at        INTEGER
);

CREATE INDEX IF NOT EXISTS idx_personhood_events_membership ON personhood_events(membership_id);
CREATE INDEX IF NOT EXISTS idx_personhood_events_uuid ON personhood_events(uuid);