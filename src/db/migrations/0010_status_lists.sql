-- 0010_status_lists.sql
-- Bitstring Status List mechanics (OpenVTC-compatible). Reserved indices
-- 0-3 are decoys, pre-flipped at mint.

CREATE TABLE IF NOT EXISTS status_lists (
  id                     INTEGER PRIMARY KEY AUTOINCREMENT,
  community_identity_id  INTEGER NOT NULL REFERENCES identities(id),
  community_identity_uuid TEXT NOT NULL,               -- identities.uuid FK target
  purpose                TEXT NOT NULL CHECK(purpose IN ('revocation', 'suspension')),
  public_url             TEXT,
  next_free_index        INTEGER NOT NULL DEFAULT 4,
  uuid                   TEXT UNIQUE NOT NULL,         -- UUIDv7 for cross-node dedup
  recorded_by_node       TEXT,
  replicated_at          INTEGER
);

CREATE INDEX IF NOT EXISTS idx_status_lists_uuid ON status_lists(uuid);

CREATE TABLE IF NOT EXISTS status_list_flips (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  status_list_id   INTEGER NOT NULL REFERENCES status_lists(id) ON DELETE CASCADE,
  status_list_uuid TEXT NOT NULL,                      -- status_lists.uuid FK target
  slot_index       INTEGER NOT NULL,
  value            INTEGER NOT NULL,
  flipped_at       INTEGER,
  reason           TEXT,
  uuid             TEXT UNIQUE NOT NULL,               -- UUIDv7 for cross-node dedup
  recorded_by_node TEXT,
  replicated_at    INTEGER
);

CREATE INDEX IF NOT EXISTS idx_status_list_flips_list ON status_list_flips(status_list_id);
CREATE INDEX IF NOT EXISTS idx_status_list_flips_uuid ON status_list_flips(uuid);