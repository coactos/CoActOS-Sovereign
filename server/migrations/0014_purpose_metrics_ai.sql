-- Phase 10: the organization's purpose (with every version kept), governance
-- metric snapshots, and the optional AI assistant (providers, usage, results).

-- Every saved version of the purpose; the highest version is the current one.
CREATE TABLE app.purpose_versions (
  version        integer     PRIMARY KEY CHECK (version >= 1),
  mission        text        NOT NULL DEFAULT '',
  vision         text        NOT NULL DEFAULT '',
  purpose_values jsonb       NOT NULL DEFAULT '[]',  -- [{ name, description }]
  keywords           jsonb       NOT NULL DEFAULT '[]',
  changed_by     text        NOT NULL REFERENCES app.members (identity_uuid),
  change_reason  text        NOT NULL DEFAULT '',
  decision_id    text        REFERENCES app.decisions (id),
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Metrics of closed periods, computed once and kept (history survives later edits).
CREATE TABLE app.metric_snapshots (
  scope          text        NOT NULL,              -- 'org' or a circle id
  period         text        NOT NULL CHECK (period IN ('month', 'quarter', 'year')),
  period_start   date        NOT NULL,
  data           jsonb       NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (scope, period, period_start)
);

-- AI providers in the order they are tried. API keys are encrypted at rest.
CREATE TABLE app.ai_providers (
  id             text        PRIMARY KEY,
  position       integer     NOT NULL,
  kind           text        NOT NULL CHECK (kind IN ('anthropic', 'openai', 'openai-compatible')),
  label          text        NOT NULL DEFAULT '',
  model          text        NOT NULL,
  base_url       text,
  api_key_enc    text,
  enabled        boolean     NOT NULL DEFAULT true,
  created_by     text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.ai_usage (
  id             bigserial   PRIMARY KEY,
  identity_uuid  text        REFERENCES app.members (identity_uuid),
  feature        text        NOT NULL,
  subject_id     text,
  provider_id    text,
  provider_kind  text        NOT NULL,
  model          text        NOT NULL,
  input_tokens   integer     NOT NULL DEFAULT 0,
  output_tokens  integer     NOT NULL DEFAULT 0,
  ok             boolean     NOT NULL,
  error          text,
  duration_ms    integer     NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_usage_time_idx ON app.ai_usage (created_at);
CREATE INDEX ai_usage_person_idx ON app.ai_usage (identity_uuid, created_at);

-- The assistant's latest result per decision and kind, visible to everyone in the decision.
CREATE TABLE app.ai_analyses (
  id             text        PRIMARY KEY,
  decision_id    text        NOT NULL REFERENCES app.decisions (id) ON DELETE CASCADE,
  kind           text        NOT NULL CHECK (kind IN ('proposal', 'suggestions', 'finalize')),
  result         jsonb       NOT NULL,
  provider_kind  text        NOT NULL,
  model          text        NOT NULL,
  created_by     text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_analyses_decision_idx ON app.ai_analyses (decision_id, kind, created_at DESC);
