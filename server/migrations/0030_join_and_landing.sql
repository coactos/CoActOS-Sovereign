-- Open joining (the landing page's "Join" button) and membership applications
-- (its "Apply" button), plus Spaces that admit every organization member.

-- A Space with this on admits every organization member automatically (no invite).
ALTER TABLE app.circles ADD COLUMN auto_admit_members boolean NOT NULL DEFAULT false;

-- Short-lived, single-use tickets handed out by /join and /apply (carried in the QR code).
CREATE TABLE app.join_tickets (
  id         text        PRIMARY KEY,
  mode       text        NOT NULL CHECK (mode IN ('join', 'apply')),
  token_hash text        NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  used_by    text        REFERENCES app.members (identity_uuid)
);

-- An application to join (kind 'apply'), reviewed by organization admins.
CREATE TABLE app.org_join_requests (
  id                text        PRIMARY KEY,
  requester_uuid    text        NOT NULL UNIQUE,
  requester_did     text        NOT NULL,
  requester_name    text        NOT NULL,
  rotation_log      jsonb       NOT NULL DEFAULT '[]',
  delegation        jsonb,
  vta_key           boolean     NOT NULL DEFAULT false,
  message           text        NOT NULL DEFAULT '',
  status            text        NOT NULL DEFAULT 'pending'
                                CHECK (status IN ('pending', 'accepted', 'declined', 'withdrawn')),
  meeting_requested boolean     NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  decided_at        timestamptz,
  decided_by        text        REFERENCES app.members (identity_uuid)
);