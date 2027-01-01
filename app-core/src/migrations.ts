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
export const APP_SCHEMA_VERSION = 11;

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
  {
    filename: '0002_join_requests.sql',
    sql: `
-- A Space's join policy — how new members may join, and how many members must
-- approve a petition. Configurable, alongside the Space's other governance rules.
CREATE TABLE IF NOT EXISTS space_join_policy (
  space_uuid        TEXT PRIMARY KEY REFERENCES space(uuid) ON DELETE CASCADE,
  public_join       INTEGER NOT NULL DEFAULT 0,   -- 0/1: does the Space take petitions?
  approvals_needed  INTEGER NOT NULL DEFAULT 3,   -- members who must approve a petition
  updated_at        INTEGER NOT NULL
);

-- A join request — a PETITION to join a Space, NOT an invitation. An unknown
-- person asks to join a public Space and the Space's rules decide (default: three
-- members approve). On approval the Space issues an invitation (a VIC) to the
-- requester; accepting it issues their membership (a VMC).
CREATE TABLE IF NOT EXISTS join_request (
  uuid            TEXT PRIMARY KEY,
  space_uuid      TEXT NOT NULL REFERENCES space(uuid) ON DELETE CASCADE,
  requester_did   TEXT NOT NULL,
  requester_name  TEXT,
  message         TEXT,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','declined','withdrawn')),
  created_at      INTEGER NOT NULL,
  decided_at      INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_join_request_open ON join_request(space_uuid, requester_did) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_join_request_space ON join_request(space_uuid);

-- One member's approval of a petition (N distinct members must approve).
CREATE TABLE IF NOT EXISTS join_request_approval (
  uuid         TEXT PRIMARY KEY,
  request_uuid TEXT NOT NULL REFERENCES join_request(uuid) ON DELETE CASCADE,
  member_did   TEXT NOT NULL,
  approved_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_join_approval_unique ON join_request_approval(request_uuid, member_did);
`,
  },
  {
    filename: '0003_join_policy_leaves_the_device.sql',
    sql: `
-- P6c′ (D-16): a Space's join policy is the **Space's governance** — a stack policy
-- binding evaluated by the stack's policy engine — so the device-local copy goes
-- away. Petitions stay as a device-side *mirror* of the Space's app data (canonical
-- on the Space's server).
DROP TABLE IF EXISTS space_join_policy;

-- Rebuild the petition tables: "approval" became "endorsement" (the app does not
-- approve anyone — the Space decides), and the status vocabulary follows. SQLite
-- cannot alter a CHECK constraint, and these hold a mirror of Space data, so they
-- are recreated rather than migrated in place.
DROP TABLE IF EXISTS join_request_approval;
DROP TABLE IF EXISTS join_request;

CREATE TABLE join_request (
  uuid            TEXT PRIMARY KEY,
  space_uuid      TEXT NOT NULL REFERENCES space(uuid) ON DELETE CASCADE,
  requester_did   TEXT NOT NULL,
  requester_name  TEXT,
  message         TEXT,
  status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','endorsed','declined','withdrawn')),
  created_at      INTEGER NOT NULL,
  decided_at      INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_join_request_open ON join_request(space_uuid, requester_did) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_join_request_space ON join_request(space_uuid);

-- One member's endorsement of a petition. How many are needed is the **Space's**
-- rule (its governance), not this device's.
CREATE TABLE join_request_endorsement (
  uuid         TEXT PRIMARY KEY,
  request_uuid TEXT NOT NULL REFERENCES join_request(uuid) ON DELETE CASCADE,
  member_did   TEXT NOT NULL,
  endorsed_at  INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_join_endorsement_unique ON join_request_endorsement(request_uuid, member_did);
`,
  },
  {
    filename: '0004_asset_binding_and_versions.sql',
    sql: `
-- Open item 1 (D-21): how an asset's **content** is bound, and its version chain.
--
--   reference — the content lives at content_ref and may change under it. The
--               attestation binds the *descriptor* (name, ref, digest if known):
--               weak integrity, survives edits.
--   pinned    — the asset is bound to a content digest. The bytes must hash to it;
--               a changed file is a *new version*, which supersedes the old one.
ALTER TABLE asset ADD COLUMN binding TEXT NOT NULL DEFAULT 'reference' CHECK (binding IN ('reference','pinned'));
ALTER TABLE asset ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

-- One row per version. The asset's own columns always describe its CURRENT version;
-- this table keeps the chain, so a superseded version is still auditable (and any
-- attestation made against it stays meaningful).
CREATE TABLE IF NOT EXISTS asset_version (
  uuid             TEXT PRIMARY KEY,
  asset_uuid       TEXT NOT NULL REFERENCES asset(uuid) ON DELETE CASCADE,
  version          INTEGER NOT NULL,
  content_ref      TEXT NOT NULL,
  content_digest   TEXT,
  binding          TEXT NOT NULL CHECK (binding IN ('reference','pinned')),
  attestation_uuid TEXT,
  note             TEXT,
  created_at       INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_version_unique ON asset_version(asset_uuid, version);
CREATE INDEX IF NOT EXISTS idx_asset_version_asset ON asset_version(asset_uuid);
`,
  },
  {
    filename: '0005_space_mirror.sql',
    sql: `
-- P11 (D-31): a Space's **governance** and **membership**, as this device last saw them.
--
-- The stack's CRE declares both as device pulls — \`exchange:governance\` (ACL:
-- thresholds, bindings) and \`exchange:vtc-membership\` (ACL: community, governance,
-- memberships, identities), both target 'peer' with resync 'on-connect' — and the hub
-- materializes them. This is the device's half: the declared **subset**, plus the memory
-- that makes "only ever newer" enforceable (so a replayed or out-of-order answer from an
-- untrusted carrier cannot walk a Space's rules back while the device is offline).
--
-- This is READ-ONLY state. A Space's rules live at the Space; the mirror exists so they
-- can be read with no hub reachable, never so a device can decide anything locally.
CREATE TABLE IF NOT EXISTS space_mirror (
  space_did   TEXT PRIMARY KEY,
  seq         INTEGER NOT NULL,       -- the Space's own counter; only ever increases here
  updated_at  INTEGER NOT NULL,       -- the Space's clock at the snapshot
  applied_at  INTEGER NOT NULL,       -- this device's clock when it applied it
  source      TEXT NOT NULL DEFAULT 'exchange',
  signer_did  TEXT NOT NULL,          -- the Space's signing identity (its C-DID)
  thresholds  TEXT NOT NULL,          -- json: { adminThresholdM, adminThresholdN, parentCommunityDid }
  bindings    TEXT NOT NULL,          -- json: [{ ruleType, enabled, params }]
  parent_did  TEXT
);

-- The roster the snapshot carried. Replaced wholesale on apply: the snapshot IS the
-- roster, so someone who left is gone rather than left behind as a stale row.
CREATE TABLE IF NOT EXISTS space_mirror_member (
  space_did  TEXT NOT NULL,
  member_did TEXT NOT NULL,
  role       TEXT NOT NULL,
  status     TEXT NOT NULL,
  PRIMARY KEY (space_did, member_did)
);
CREATE INDEX IF NOT EXISTS idx_space_mirror_member_space ON space_mirror_member(space_did);
`,
  },
  {
    filename: '0006_skills.sql',
    sql: `
-- The person's own skills. This is the original; each organization they joined gets a
-- copy of the ones it may see. name_key is the name ignoring case and spacing.
CREATE TABLE skill (
  uuid         TEXT PRIMARY KEY,
  name         TEXT NOT NULL,
  name_key     TEXT NOT NULL UNIQUE,
  description  TEXT NOT NULL DEFAULT '',
  category     TEXT NOT NULL DEFAULT '',
  mastery      TEXT NOT NULL CHECK (mastery IN ('learning','beginner','mid','expert')),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

-- Skills are visible to every organization unless there is a row here. org is the
-- organization's instance URL.
CREATE TABLE skill_hidden (
  skill_uuid  TEXT NOT NULL REFERENCES skill(uuid) ON DELETE CASCADE,
  org         TEXT NOT NULL,
  PRIMARY KEY (skill_uuid, org)
);

-- Grows with every change to a skill or to who may see it (milliseconds since 1970, or
-- one more than before). An organization is up to date when it has this revision.
CREATE TABLE skill_state (
  id        INTEGER PRIMARY KEY CHECK (id = 1),
  revision  INTEGER NOT NULL
);
INSERT INTO skill_state (id, revision) VALUES (1, 0);

CREATE TABLE skill_sync (
  org        TEXT PRIMARY KEY,
  revision   INTEGER NOT NULL DEFAULT 0,  -- the last one this organization accepted
  synced_at  INTEGER,
  error      TEXT                         -- why the last attempt failed, if it did
);

-- Levels an organization had recorded for the person, once they have decided whether to
-- take them over, so that they are not asked again.
CREATE TABLE skill_offer_decided (
  org       TEXT NOT NULL,
  name_key  TEXT NOT NULL,
  PRIMARY KEY (org, name_key)
);
`,
  },
  {
    filename: '0007_profile_choice.sql',
    sql: `
-- Which of the person's profiles (they live in the trust DB) each organization gets.
-- No row: it gets the default one. org is the organization's instance URL.
CREATE TABLE profile_choice (
  org           TEXT PRIMARY KEY,
  profile_uuid  TEXT NOT NULL
);

-- What each organization was last to be sent. The revision grows whenever that changes
-- (seconds since 1970, or one more than before); the organization is up to date
-- when it has accepted this revision.
CREATE TABLE profile_sync (
  org        TEXT PRIMARY KEY,
  content    TEXT NOT NULL DEFAULT '',
  revision   INTEGER NOT NULL DEFAULT 0,
  accepted   INTEGER NOT NULL DEFAULT 0,
  synced_at  INTEGER,
  error      TEXT
);
`,
  },
  {
    filename: '0008_documents.sql',
    sql: `
-- The person's own documents. They exist only here. Times are in milliseconds since 1970.
CREATE TABLE document (
  uuid         TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  content      TEXT NOT NULL DEFAULT '',
  doc_type     TEXT NOT NULL DEFAULT 'note',
  tags         TEXT NOT NULL DEFAULT '[]',
  version      INTEGER NOT NULL DEFAULT 1,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE TABLE document_event (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  document_uuid  TEXT NOT NULL REFERENCES document(uuid) ON DELETE CASCADE,
  kind           TEXT NOT NULL CHECK (kind IN ('created','updated','imported')),
  at             INTEGER NOT NULL,
  note           TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_document_event_document ON document_event(document_uuid);

-- Which documents an organization's server holds have been copied here. The row goes
-- with the copy, so a document deleted here can be copied again.
CREATE TABLE document_import (
  org            TEXT NOT NULL,
  source_id      TEXT NOT NULL,
  document_uuid  TEXT NOT NULL REFERENCES document(uuid) ON DELETE CASCADE,
  imported_at    INTEGER NOT NULL,
  PRIMARY KEY (org, source_id)
);
`,
  },
  {
    filename: '0009_backup_and_restore.sql',
    sql: `
-- The last backup file the person saved. Times are in milliseconds since 1970. mark
-- stands for what was in it, to tell whether anything has changed since.
CREATE TABLE backup_state (
  id       INTEGER PRIMARY KEY CHECK (id = 1),
  made_at  INTEGER NOT NULL,
  mark     TEXT NOT NULL
);

-- Set when this phone was restored. Until the person has settled what an organization
-- holds for them (restore_org), nothing of theirs is sent to it. skill_revision is the
-- one the restored skills had: what an organization has beyond it is newer.
CREATE TABLE restore_state (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  source          TEXT NOT NULL CHECK (source IN ('words','backup','phone')),
  restored_at     INTEGER NOT NULL,
  backup_at       INTEGER,
  skill_revision  INTEGER NOT NULL,
  orgs            TEXT              -- json: the organization list, until the app has taken it over
);

-- had_skills: the organization held a copy of the person's skills when it was settled.
CREATE TABLE restore_org (
  org         TEXT PRIMARY KEY,
  settled_at  INTEGER NOT NULL,
  had_skills  INTEGER NOT NULL
);
`,
  },
  {
    filename: '0010_own_agents.sql',
    sql: `
-- The person's own AI agents. No keys: those come from the person's own identity and the
-- label. log is the public history that goes with the DID, a JSON list.
CREATE TABLE own_agent (
  did         TEXT PRIMARY KEY,
  label       TEXT NOT NULL UNIQUE,
  log         TEXT NOT NULL,
  name        TEXT NOT NULL,
  about       TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);
`,
  },
  {
    filename: '0011_shares.sql',
    sql: `
-- Which of the person's links and documents have a copy in a Space, team or project of an
-- organization. id goes to that organization with the copy, so that it never learns the
-- item's own id and two organizations cannot tell that they have the same one. remote_id:
-- its copy, once known. sent: what the copy holds, to tell whether the original has changed.
-- removing: to be taken back as soon as the organization can be reached. removed: someone
-- there took the copy away.
CREATE TABLE share (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('link','document')),
  item_uuid   TEXT NOT NULL,
  org         TEXT NOT NULL,
  group_id    TEXT NOT NULL,
  group_name  TEXT NOT NULL,
  remote_id   TEXT,
  sent        TEXT,
  state       TEXT NOT NULL DEFAULT 'live' CHECK (state IN ('live','removing','removed')),
  error       TEXT,
  shared_at   INTEGER NOT NULL,
  UNIQUE (kind, item_uuid, org, group_id)
);
`,
  },
];
