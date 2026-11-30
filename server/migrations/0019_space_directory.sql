-- P10: the directory (opt-in, Space-signed listings) and the requester side of join
-- petitions.
--
-- A listing is an INDEX entry, never an authority (D-17): it is signed by the Space
-- itself (its VTC/C-DID key) over a canonical descriptor, so any reader can check that
-- this Space really published it — but membership always remains the Space's VMC.
--
-- A petition is filed ON THE SPACE'S SERVER (D-16: the server is canonical, devices
-- keep a mirror). Whether a Space takes petitions at all, and how many of its members
-- must endorse one, comes from its STACK GOVERNANCE (an enabled `request_membership`
-- binding; `min_approvals` is the threshold) — captured on the petition when it is
-- filed, so a rule change mid-petition cannot move the bar underneath it.

CREATE TABLE app.space_listings (
  circle_id    text        PRIMARY KEY REFERENCES app.circles (id) ON DELETE CASCADE,
  did          text        NOT NULL,
  title        text        NOT NULL,
  kind         text        NOT NULL,
  purpose      text        NOT NULL DEFAULT '',
  instance_url text        NOT NULL,
  -- The exact descriptor the Space signed, kept verbatim so it can be re-verified.
  listing      jsonb       NOT NULL,
  signature    text        NOT NULL,
  signer_did   text        NOT NULL,
  signer_key   text        NOT NULL,
  statement    text        NOT NULL,
  admin_signature text     NOT NULL,
  listed_at    timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  unlisted_at  timestamptz
);
CREATE INDEX space_listings_listed_idx ON app.space_listings (unlisted_at, listed_at DESC);

CREATE TABLE app.space_petitions (
  id             text        PRIMARY KEY,
  circle_id      text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  requester_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  requester_did  text        NOT NULL,
  requester_name text        NOT NULL DEFAULT '',
  message        text        NOT NULL DEFAULT '',
  -- The exact statement the petitioner signed, and its context-key signature.
  statement      text        NOT NULL,
  signature      text        NOT NULL,
  threshold      integer     NOT NULL CHECK (threshold >= 1),
  status         text        NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending', 'accepted', 'declined', 'withdrawn')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  decided_at     timestamptz,
  decided_by     text
);
-- One open petition per person per Space: re-asking does not queue up.
CREATE UNIQUE INDEX space_petitions_open_idx ON app.space_petitions (circle_id, requester_uuid) WHERE status = 'pending';
CREATE INDEX space_petitions_circle_idx ON app.space_petitions (circle_id, status);

CREATE TABLE app.space_petition_endorsements (
  petition_id text        NOT NULL REFERENCES app.space_petitions (id) ON DELETE CASCADE,
  member_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  member_did  text        NOT NULL,
  statement   text        NOT NULL,
  signature   text        NOT NULL,
  endorsed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (petition_id, member_uuid)
);
