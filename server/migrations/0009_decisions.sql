-- Phase 7: decision processes, quick votes, tensions (ported from CoActOS).
-- Decisions and votes belong to a group (circle) or to the organization
-- (circle_id NULL). A finalized decision is recorded and its record signed
-- (Verified Signature Credential, intent attest-outcome) through a ceremony.

CREATE TABLE app.tensions (
  id            text        PRIMARY KEY,
  circle_id     text        REFERENCES app.circles (id),
  raised_by     text        NOT NULL REFERENCES app.members (identity_uuid),
  about         text        REFERENCES app.members (identity_uuid),
  title         text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description   text        NOT NULL DEFAULT '',
  kind          text        NOT NULL CHECK (kind IN ('process', 'role', 'accountability', 'resource', 'other')),
  visibility    text        NOT NULL DEFAULT 'group' CHECK (visibility IN ('private', 'group')),
  status        text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'processing', 'resolved', 'archived')),
  decision_id   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz
);
CREATE INDEX tensions_circle_idx ON app.tensions (circle_id, status);

CREATE TABLE app.decisions (
  id                text        PRIMARY KEY,
  circle_id         text        REFERENCES app.circles (id),
  title             text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  proposal          text        NOT NULL,                 -- as first proposed
  current_proposal  text        NOT NULL,                 -- as amended by the proposer
  decision_type     text        NOT NULL CHECK (decision_type IN ('consent', 'consensus', 'integrative', 'advice', 'consultative', 'individual_action')),
  mode              text        NOT NULL DEFAULT 'async' CHECK (mode IN ('async', 'realtime')),
  status            text        NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'paused', 'finalizing', 'completed', 'cancelled')),
  proposed_by       text        NOT NULL REFERENCES app.members (identity_uuid),
  facilitator       text        REFERENCES app.members (identity_uuid),
  tension_id        text        REFERENCES app.tensions (id),
  deadline          timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  completed_at      timestamptz
);
CREATE INDEX decisions_circle_idx ON app.decisions (circle_id, status);
ALTER TABLE app.tensions ADD CONSTRAINT tensions_decision_fk FOREIGN KEY (decision_id) REFERENCES app.decisions (id);

CREATE TABLE app.decision_steps (
  id            text        PRIMARY KEY,
  decision_id   text        NOT NULL REFERENCES app.decisions (id) ON DELETE CASCADE,
  position      integer     NOT NULL,
  step_type     text        NOT NULL,
  title         text        NOT NULL,
  description   text        NOT NULL DEFAULT '',
  guidance      text        NOT NULL DEFAULT '',
  participation text        NOT NULL DEFAULT 'all',
  positions     text        CHECK (positions IN ('consent', 'consensus')),
  status        text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'complete', 'skipped')),
  started_at    timestamptz,
  completed_at  timestamptz,
  reopened_at   timestamptz,
  reopened_by   text        REFERENCES app.members (identity_uuid),
  reopen_reason text,
  UNIQUE (decision_id, position)
);

CREATE TABLE app.decision_participants (
  decision_id   text        NOT NULL REFERENCES app.decisions (id) ON DELETE CASCADE,
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid),
  role          text        NOT NULL DEFAULT 'participant' CHECK (role IN ('proposer', 'facilitator', 'participant')),
  position      text        CHECK (position IN ('no_objection', 'agree', 'stand_aside', 'block')),
  position_at   timestamptz,
  added_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (decision_id, identity_uuid)
);

CREATE TABLE app.decision_objections (
  id            text        PRIMARY KEY,
  decision_id   text        NOT NULL REFERENCES app.decisions (id) ON DELETE CASCADE,
  step_id       text        NOT NULL REFERENCES app.decision_steps (id),
  raised_by     text        NOT NULL REFERENCES app.members (identity_uuid),
  text          text        NOT NULL,
  status        text        NOT NULL DEFAULT 'raised' CHECK (status IN ('raised', 'resolving', 'resolved', 'withdrawn')),
  resolution    text,
  resolved_by   text        REFERENCES app.members (identity_uuid),
  resolved_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.decision_comments (
  id                text        PRIMARY KEY,
  decision_id       text        NOT NULL REFERENCES app.decisions (id) ON DELETE CASCADE,
  step_id           text        REFERENCES app.decision_steps (id),
  parent_id         text        REFERENCES app.decision_comments (id),
  author            text        NOT NULL REFERENCES app.members (identity_uuid),
  kind              text        NOT NULL DEFAULT 'discussion' CHECK (kind IN ('discussion', 'clarification', 'suggestion', 'advice', 'objection_rationale')),
  content           text        NOT NULL,
  suggestion_status text        CHECK (suggestion_status IN ('pending', 'integrated', 'declined')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  edited_at         timestamptz
);
CREATE INDEX decision_comments_idx ON app.decision_comments (decision_id, created_at);

CREATE TABLE app.decision_proposal_versions (
  decision_id text        NOT NULL REFERENCES app.decisions (id) ON DELETE CASCADE,
  version     integer     NOT NULL,
  text        text        NOT NULL,
  note        text        NOT NULL DEFAULT '',
  edited_by   text        NOT NULL REFERENCES app.members (identity_uuid),
  edited_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (decision_id, version)
);

-- The decision record: what was decided, attested by a signature (plan §5.4).
CREATE TABLE app.decision_records (
  decision_id     text        PRIMARY KEY REFERENCES app.decisions (id),
  outcome         text        NOT NULL,
  rationale       text        NOT NULL DEFAULT '',
  decided_by      text        NOT NULL REFERENCES app.members (identity_uuid),
  record          jsonb       NOT NULL,              -- the signed artifact
  records_digest  text        NOT NULL,              -- digest over positions, objections and proposal versions
  ceremony_id     text        NOT NULL REFERENCES app.signature_ceremonies (id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.votes (
  id              text        PRIMARY KEY,
  circle_id       text        REFERENCES app.circles (id),
  title           text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description     text        NOT NULL DEFAULT '',
  vote_type       text        NOT NULL CHECK (vote_type IN ('yes_no', 'multiple_choice', 'multi_select', 'ranked_choice')),
  options         jsonb       NOT NULL DEFAULT '[]',
  allow_abstain   boolean     NOT NULL DEFAULT true,
  anonymous       boolean     NOT NULL DEFAULT false,
  deadline        timestamptz,
  status          text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'passed', 'failed', 'completed', 'cancelled')),
  results         jsonb,
  created_by      text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at      timestamptz NOT NULL DEFAULT now(),
  closed_at       timestamptz
);
CREATE INDEX votes_circle_idx ON app.votes (circle_id, status);

-- Who may vote: a snapshot of the group (or org) when the vote opened.
CREATE TABLE app.vote_voters (
  vote_id       text        NOT NULL REFERENCES app.votes (id) ON DELETE CASCADE,
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid),
  PRIMARY KEY (vote_id, identity_uuid)
);

CREATE TABLE app.vote_responses (
  vote_id       text        NOT NULL REFERENCES app.votes (id) ON DELETE CASCADE,
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid),
  response      jsonb       NOT NULL,
  submitted_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (vote_id, identity_uuid)
);
