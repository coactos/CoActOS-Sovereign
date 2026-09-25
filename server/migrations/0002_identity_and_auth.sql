-- Phase 3: members' CoActOS context keys, invitations, sign-in challenges.

-- The context keys a member's VTA delegated to CoActOS (via a self-issued
-- DelegationCredential). All of a person's devices derive the same context
-- keys, so there is one row per member.
CREATE TABLE app.member_contexts (
  identity_uuid         text        PRIMARY KEY REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  context_id            text        NOT NULL,
  signing_public_key    bytea       NOT NULL,
  agreement_public_key  bytea       NOT NULL,
  root_key_version      integer     NOT NULL,
  delegation            jsonb       NOT NULL,
  valid_until           timestamptz NOT NULL,
  revoked_at            timestamptz,
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- Invitations to join the organization (token stored hashed).
CREATE TABLE app.invites (
  token_hash   text        PRIMARY KEY,
  created_by   text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  max_uses     integer     NOT NULL CHECK (max_uses BETWEEN 1 AND 500),
  uses         integer     NOT NULL DEFAULT 0,
  revoked_at   timestamptz
);

-- Single-use nonces for join and sign-in, bound to the DID that asked.
CREATE TABLE app.auth_challenges (
  nonce       text        PRIMARY KEY,
  did         text        NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz
);
CREATE INDEX auth_challenges_expires_idx ON app.auth_challenges (expires_at);
