-- Phase 8: agreements with live signer sets (plan §5.5).
-- An agreement belongs to a group or the organization. Each version is
-- drafted, then published (text frozen) and signed by the current members of
-- its signer set; it becomes active when ratified, superseding the previous
-- version. Each signature is a Verified Signature Credential (intent assent)
-- made through a one-person signing ceremony.

CREATE TABLE app.agreements (
  id            text        PRIMARY KEY,
  circle_id     text        REFERENCES app.circles (id),
  kind          text        NOT NULL CHECK (kind IN ('charter', 'communication_norms', 'working_agreement', 'code_of_conduct', 'other')),
  title         text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  signer_scope  text        NOT NULL CHECK (signer_scope IN ('group', 'org', 'people')),
  threshold     text        NOT NULL DEFAULT 'all' CHECK (threshold IN ('all', 'majority')),
  retired_at    timestamptz,
  created_by    text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agreements_circle_idx ON app.agreements (circle_id);

-- Signers named by hand (signer_scope = 'people').
CREATE TABLE app.agreement_named_signers (
  agreement_id  text NOT NULL REFERENCES app.agreements (id) ON DELETE CASCADE,
  identity_uuid text NOT NULL REFERENCES app.members (identity_uuid),
  PRIMARY KEY (agreement_id, identity_uuid)
);

CREATE TABLE app.agreement_versions (
  agreement_id   text        NOT NULL REFERENCES app.agreements (id) ON DELETE CASCADE,
  version        integer     NOT NULL,
  title          text        NOT NULL,
  content        text        NOT NULL,
  change_note    text        NOT NULL DEFAULT '',
  status         text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'active', 'superseded', 'retired')),
  artifact       jsonb,                             -- set when published: exactly what signers sign
  artifact_id    text,
  published_by   text        REFERENCES app.members (identity_uuid),
  published_at   timestamptz,
  -- Who had to ratify it: the signer set when it was published (leavers drop off).
  ratifiers          jsonb       NOT NULL DEFAULT '[]',
  ratified_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (agreement_id, version)
);

CREATE TABLE app.agreement_signatures (
  agreement_id    text        NOT NULL,
  version         integer     NOT NULL,
  identity_uuid   text        NOT NULL REFERENCES app.members (identity_uuid),
  ceremony_id     text        NOT NULL REFERENCES app.signature_ceremonies (id),
  signed_at       timestamptz,
  withdrawn_at    timestamptz,
  withdraw_reason text,
  PRIMARY KEY (agreement_id, version, identity_uuid, ceremony_id),
  FOREIGN KEY (agreement_id, version) REFERENCES app.agreement_versions (agreement_id, version) ON DELETE CASCADE
);
CREATE INDEX agreement_signatures_member_idx ON app.agreement_signatures (identity_uuid);

-- Many people sign the same agreement version, so artifact ids repeat across ceremonies.
ALTER TABLE app.signature_ceremonies DROP CONSTRAINT signature_ceremonies_artifact_id_key;
CREATE INDEX signature_ceremonies_artifact_idx ON app.signature_ceremonies (artifact_id);
