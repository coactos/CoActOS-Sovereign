-- A member's held relationships mirrored to their instance (P2), so a linked browser
-- can see their connections. The VRC credential itself stays on the device; only the
-- graph metadata (peer + name + status) is mirrored here.
CREATE TABLE app.member_relationships (
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  peer_did      text        NOT NULL,
  peer_name     text        NOT NULL DEFAULT '',
  status        text        NOT NULL DEFAULT 'active',
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (identity_uuid, peer_did)
);
CREATE INDEX member_relationships_member_idx ON app.member_relationships (identity_uuid);
