-- Phase 5: roles, role assignments (offer → accept), and interest in roles.
-- Assignment/acceptance signatures (Verified Signature Credentials) arrive in Phase 6b.

CREATE TABLE app.roles (
  id                 text        PRIMARY KEY,
  circle_id          text        REFERENCES app.circles (id),   -- NULL = an organization-wide role
  name               text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  purpose            text        NOT NULL DEFAULT '',
  responsibilities   jsonb       NOT NULL DEFAULT '[]',
  accountabilities   jsonb       NOT NULL DEFAULT '[]',
  decision_rights    text        NOT NULL DEFAULT '',
  created_by         text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  archived_at        timestamptz
);
CREATE INDEX roles_circle_idx ON app.roles (circle_id);

CREATE TABLE app.role_assignments (
  id             text        PRIMARY KEY,
  role_id        text        NOT NULL REFERENCES app.roles (id) ON DELETE CASCADE,
  identity_uuid  text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  status         text        NOT NULL CHECK (status IN ('draft', 'offered', 'accepted', 'declined', 'ended', 'withdrawn')),
  offered_by     text        NOT NULL REFERENCES app.members (identity_uuid),
  offered_at     timestamptz NOT NULL DEFAULT now(),
  responded_at   timestamptz,
  ended_at       timestamptz,
  ended_by       text        REFERENCES app.members (identity_uuid),
  note           text        NOT NULL DEFAULT ''
);
-- One open (offered or held) assignment per person per role.
CREATE UNIQUE INDEX role_assignments_open_idx ON app.role_assignments (role_id, identity_uuid)
  WHERE status IN ('offered', 'accepted');

CREATE TABLE app.role_interests (
  id             text        PRIMARY KEY,
  role_id        text        NOT NULL REFERENCES app.roles (id) ON DELETE CASCADE,
  identity_uuid  text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  message        text        NOT NULL DEFAULT '',
  status         text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'offered', 'declined', 'withdrawn')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  responded_at   timestamptz,
  response       text        NOT NULL DEFAULT ''
);
CREATE UNIQUE INDEX role_interests_open_idx ON app.role_interests (role_id, identity_uuid) WHERE status = 'open';
