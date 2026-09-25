-- Phase 6: governance rules (plan §6). One condition tree per action, set for
-- the organization (circle_id NULL) or overridden for a group. Actions without
-- a row use the built-in defaults in @coactos/client-core/governance.

CREATE TABLE app.governance_rules (
  circle_id    text        REFERENCES app.circles (id),   -- NULL = the organization
  action       text        NOT NULL,
  condition    jsonb       NOT NULL,
  updated_by   text        NOT NULL REFERENCES app.members (identity_uuid),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX governance_rules_scope_action ON app.governance_rules (coalesce(circle_id, ''), action);

-- Every change, including going back to the inherited rule (new_condition NULL).
CREATE TABLE app.governance_changes (
  id              bigserial   PRIMARY KEY,
  circle_id       text        REFERENCES app.circles (id),
  action          text        NOT NULL,
  old_condition   jsonb,
  new_condition   jsonb,
  actor           text        NOT NULL REFERENCES app.members (identity_uuid),
  at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX governance_changes_scope_idx ON app.governance_changes (circle_id, at DESC);
