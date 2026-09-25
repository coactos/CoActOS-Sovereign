-- Instance identity and setup (Phase 2).
-- Trust-stack entities are referenced by UUID only (identity_uuid = UUIDv5 of the DID).

-- The organization this instance serves. Exactly one row once setup completes.
CREATE TABLE app.instance (
  id                 smallint    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  org_name           text        NOT NULL,
  domain             text        NOT NULL,
  vtn_identity_uuid  text        NOT NULL,
  vtn_did            text        NOT NULL,
  configured_at      timestamptz NOT NULL DEFAULT now()
);

-- One-time enrollment sessions opened from the setup page (token stored hashed).
CREATE TABLE app.setup_sessions (
  token_hash     text        PRIMARY KEY,
  nonce          text        NOT NULL,
  org_name       text        NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  completed_at   timestamptz,
  admin_did      text
);

-- People who belong to the organization (bridge to trust-DB identities/memberships).
CREATE TABLE app.members (
  identity_uuid  text        PRIMARY KEY,
  did            text        NOT NULL UNIQUE,
  display_name   text        NOT NULL,
  is_org_admin   boolean     NOT NULL DEFAULT false,
  joined_at      timestamptz NOT NULL DEFAULT now()
);
