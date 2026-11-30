-- Phase 6b: signing ceremonies and Verified Signature Credentials (plan §5.3).
-- A ceremony is one artifact to be signed by a list of people, in order when
-- `ordered`; each signature is a VSC made on the signer's phone. The VSCs
-- themselves live in the instance trust DB (custom_endorsement rows); this is
-- the app's index of who must sign what, and where each signature can be
-- revoked (a slot on the signer's community status list).

CREATE TABLE app.signature_ceremonies (
  id              text        PRIMARY KEY,
  artifact_type   text        NOT NULL,              -- role-assignment | (agreement | decision-record, later)
  artifact_id     text        NOT NULL,                -- urn:coactos:<org VTN>:<type>:<id>
  artifact        jsonb       NOT NULL,              -- exactly what signers see and sign
  artifact_digest text        NOT NULL,
  subject_id      text        NOT NULL,              -- the app record it belongs to (e.g. role_assignments.id)
  ordered         boolean     NOT NULL DEFAULT true,
  status          text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'complete', 'cancelled')),
  created_by      text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);
CREATE INDEX signature_ceremonies_subject_idx ON app.signature_ceremonies (artifact_type, subject_id);

CREATE TABLE app.ceremony_signers (
  ceremony_id        text        NOT NULL REFERENCES app.signature_ceremonies (id),
  position           integer     NOT NULL,
  identity_uuid      text        NOT NULL REFERENCES app.members (identity_uuid),
  intent             text        NOT NULL CHECK (intent IN ('assent', 'attest-outcome', 'assign', 'accept')),
  community_did      text        NOT NULL,              -- whose membership the signature is made under
  status_list_uuid   text,                              -- allocated when the signer first asks to sign
  status_list_index  integer,
  credential_uuid    text,                              -- trust-DB credential once signed
  vc                 jsonb,
  signed_at          timestamptz,
  revoked_at         timestamptz,
  revoke_reason      text,
  PRIMARY KEY (ceremony_id, position)
);
CREATE INDEX ceremony_signers_pending_idx ON app.ceremony_signers (identity_uuid) WHERE signed_at IS NULL;

-- Role offers are drafts until the person offering signs them.
ALTER TABLE app.role_assignments DROP CONSTRAINT IF EXISTS role_assignments_status_check;
ALTER TABLE app.role_assignments ADD CONSTRAINT role_assignments_status_check
  CHECK (status IN ('draft', 'offered', 'accepted', 'declined', 'ended', 'withdrawn'));
ALTER TABLE app.role_assignments ADD COLUMN ceremony_id text REFERENCES app.signature_ceremonies (id);
DROP INDEX app.role_assignments_open_idx;
CREATE UNIQUE INDEX role_assignments_open_idx ON app.role_assignments (role_id, identity_uuid)
  WHERE status IN ('draft', 'offered', 'accepted');
