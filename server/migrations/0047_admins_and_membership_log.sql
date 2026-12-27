-- How many people must agree to a change of the organization's admins, and whether a new admin has to be
-- connected with a current one. No row: one admin agrees (client-core/admins.ts).
CREATE TABLE app.org_admin_rule (
  id                 integer     PRIMARY KEY CHECK (id = 1),
  need_admins        integer     NOT NULL,
  need_members       integer     NOT NULL,
  need_connection    boolean     NOT NULL,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- A proposed change: a new admin, one who stops being one, or the rule itself. `artifact` is what everyone signs.
CREATE TABLE app.admin_changes (
  id                 text        PRIMARY KEY,
  change             text        NOT NULL CHECK (change IN ('add', 'remove', 'step_down', 'rule')),
  target             text        REFERENCES app.members (identity_uuid),
  artifact           jsonb       NOT NULL,
  change_status      text        NOT NULL DEFAULT 'open' CHECK (change_status IN ('open', 'done', 'declined', 'withdrawn', 'expired', 'replaced')),
  created_by         text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at         timestamptz NOT NULL DEFAULT now(),
  expires_at         timestamptz NOT NULL,
  closed_at          timestamptz,
  -- When the others were asked to agree, and when the new admin was asked to accept.
  others_asked_at    timestamptz,
  target_asked_at    timestamptz,
  -- The admin whose connection the new admin showed, and the digest of that credential. The credential itself is not kept.
  known_by           text,
  known_digest       text
);

CREATE TABLE app.admin_change_signatures (
  change_id          text        NOT NULL REFERENCES app.admin_changes (id),
  identity_uuid      text        NOT NULL REFERENCES app.members (identity_uuid),
  ceremony_id        text        NOT NULL REFERENCES app.signature_ceremonies (id),
  PRIMARY KEY (change_id, identity_uuid)
);

-- Who became a member or an admin, who stopped, and on whose word. Each entry names the one before it by
-- its digest and is signed with the organization's own key. Entries are only ever added.
CREATE TABLE app.membership_log (
  seq                 integer     PRIMARY KEY,
  circle_id           text,                         -- NULL = the organization
  entry_kind          text        NOT NULL,
  subject_did         text,
  credential_id       text        UNIQUE,           -- the membership credential issued
  ended_credential_id text        UNIQUE,           -- the one revoked
  entry_body          jsonb       NOT NULL,         -- exactly what is digested and signed
  entry_hash          text        NOT NULL,
  entry_signature     text        NOT NULL
);
CREATE INDEX membership_log_circle_idx ON app.membership_log (circle_id, seq);
CREATE TRIGGER membership_log_no_update BEFORE UPDATE ON app.membership_log BEGIN SELECT RAISE(ABORT, 'the membership record cannot be changed'); END;
CREATE TRIGGER membership_log_no_delete BEFORE DELETE ON app.membership_log BEGIN SELECT RAISE(ABORT, 'the membership record cannot be changed'); END;
