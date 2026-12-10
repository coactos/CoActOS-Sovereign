-- Phase 10 (continued): the AI check built into finalizing a decision (as in
-- CoActOS), the AI decision summary kept with the decision record, a final
-- review round when the proposal gained content nobody discussed, and the
-- guided drafting conversations (purpose, roles, agreements, projects).

-- What the analysis was based on (proposal, discussion, objections), so a result is reused until something changes.
ALTER TABLE app.ai_analyses ADD COLUMN basis text;

-- The AI summary of the decision, saved when it was finalized (not part of the signed record).
ALTER TABLE app.decision_records ADD COLUMN ai_summary jsonb;

-- Final review: participants confirm a proposal that gained undiscussed content.
CREATE TABLE app.decision_final_reviews (
  decision_id       text        NOT NULL REFERENCES app.decisions (id) ON DELETE CASCADE,
  round             integer     NOT NULL,
  proposal_version  integer     NOT NULL,
  flagged           jsonb       NOT NULL DEFAULT '[]',
  requested_by      text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (decision_id, round)
);

CREATE TABLE app.decision_final_review_responses (
  decision_id    text        NOT NULL,
  round          integer     NOT NULL,
  identity_uuid  text        NOT NULL REFERENCES app.members (identity_uuid),
  approved       boolean,
  feedback       text        NOT NULL DEFAULT '',
  responded_at   timestamptz,
  PRIMARY KEY (decision_id, round, identity_uuid),
  FOREIGN KEY (decision_id, round) REFERENCES app.decision_final_reviews (decision_id, round) ON DELETE CASCADE
);

-- A person's guided drafting conversations with the assistant (private to them).
CREATE TABLE app.ai_conversations (
  id             text        PRIMARY KEY,
  identity_uuid  text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  kind           text        NOT NULL CHECK (kind IN ('purpose', 'role', 'agreement', 'project', 'general')),
  context        jsonb       NOT NULL DEFAULT '{}',
  messages       jsonb       NOT NULL DEFAULT '[]',  -- [{ role: 'user' | 'assistant', content }]
  status         text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
  output         jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_conversations_person_idx ON app.ai_conversations (identity_uuid, updated_at DESC);
