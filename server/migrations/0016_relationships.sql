-- Phase 11: peer relationship ceremonies (divergence D17). The instance only
-- relays: the signed request and acceptance, then each person's peer VRC until
-- the other person's phone has it (then it is removed). The credentials live in
-- each person's own wallet on their phone.
CREATE TABLE app.relationship_sessions (
  id                   text        PRIMARY KEY,
  method               text        NOT NULL CHECK (method IN ('in_person', 'relayed')),
  token_hash           text        UNIQUE,              -- in person: the QR code's secret
  nonce                text        NOT NULL,
  initiator            text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  responder            text        REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  status               text        NOT NULL DEFAULT 'open'
                                   CHECK (status IN ('open', 'paired', 'requested', 'accepted', 'completed', 'declined', 'cancelled')),
  request              jsonb,
  accept               jsonb,
  initiator_vrc        jsonb,
  responder_vrc        jsonb,
  initiator_received   boolean     NOT NULL DEFAULT false,
  responder_received   boolean     NOT NULL DEFAULT false,
  created_at           timestamptz NOT NULL DEFAULT now(),
  expires_at           timestamptz NOT NULL,
  completed_at         timestamptz,
  CHECK (initiator IS DISTINCT FROM responder)
);
CREATE INDEX relationship_sessions_initiator_idx ON app.relationship_sessions (initiator, status);
CREATE INDEX relationship_sessions_responder_idx ON app.relationship_sessions (responder, status);
