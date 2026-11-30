/**
 * CoActOS app-DB schema (SQLite) — a device's Spaces and its asset registry.
 *
 * This is CoActOS-owned **app data** (docs/plan.md §6–§7): it references the P2P
 * Trust Stack by UUID/DID only and never duplicates stack facts (identity,
 * credentials, relationships, governance live in the stack trust DB).
 *
 * The SQL is stored inline (not read from disk) because the agent bundles it and
 * the device has no filesystem access to migration files at runtime.
 */
export const APP_SCHEMA_VERSION = 1;

export const APP_MIGRATIONS: ReadonlyArray<{ filename: string; sql: string }> = [
  {
    filename: '0001_spaces_and_assets.sql',
    sql: `
-- A Space. Today a device has exactly one: the person's PersonalSpace. Group
-- Spaces (kind='group') are added when the person joins a CoActOS server; the
-- group's app DB is authoritative on that server, with a replica here.
CREATE TABLE IF NOT EXISTS space (
  uuid        TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('personal','group')),
  name        TEXT NOT NULL,
  instance    TEXT,                 -- CoActOS server URL (group Spaces only)
  vtc_did     TEXT,                 -- the stack VTC this Space shadows (group Spaces only)
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
-- At most one PersonalSpace per device.
CREATE UNIQUE INDEX IF NOT EXISTS idx_space_one_personal ON space(kind) WHERE kind = 'personal';

-- An asset: content + an identity attestation + sharing metadata. The content
-- itself lives elsewhere (a local file, an external URL, or an app-native object
-- like an agreement); this row is the CoActOS record. attestation_uuid references
-- the stack Signature Credential (VSC) that proves origin/ownership.
CREATE TABLE IF NOT EXISTS asset (
  uuid              TEXT PRIMARY KEY,
  space_uuid        TEXT NOT NULL REFERENCES space(uuid) ON DELETE CASCADE,
  kind              TEXT NOT NULL CHECK (kind IN ('file','external','native')),
  name              TEXT NOT NULL,
  content_ref       TEXT NOT NULL,  -- local path, external URL, or app-object ref
  content_digest    TEXT,           -- 'sha256:…' when known
  mime              TEXT,
  size              INTEGER,
  attestation_uuid  TEXT,           -- the stack VSC that attests this asset, by uuid
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived','deleted')),
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_asset_space ON asset(space_uuid);
CREATE INDEX IF NOT EXISTS idx_asset_status ON asset(status);

-- Sharing: who an asset is shared with — a connection (a peer DID) or a Space —
-- and whether that grant is still live (revoked_at NULL).
CREATE TABLE IF NOT EXISTS asset_permission (
  uuid          TEXT PRIMARY KEY,
  asset_uuid    TEXT NOT NULL REFERENCES asset(uuid) ON DELETE CASCADE,
  subject_kind  TEXT NOT NULL CHECK (subject_kind IN ('connection','space')),
  subject_ref   TEXT NOT NULL,      -- a peer DID, or a space uuid
  granted_at    INTEGER NOT NULL,
  revoked_at    INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_permission_unique
  ON asset_permission(asset_uuid, subject_kind, subject_ref);
CREATE INDEX IF NOT EXISTS idx_asset_permission_asset ON asset_permission(asset_uuid);
`,
  },
];
