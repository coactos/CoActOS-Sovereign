-- Phase 5: teams and projects ("circles"), informal or formal.
-- Formal circles are VTCs affiliated with the org VTN; informal ones exist only here.

CREATE TABLE app.circles (
  id                  text        PRIMARY KEY,
  name                text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description         text        NOT NULL DEFAULT '',
  kind                text        NOT NULL CHECK (kind IN ('team', 'project')),
  team_type           text        CHECK (team_type IN ('functional', 'project')),
  status              text        NOT NULL DEFAULT 'active'
                                  CHECK (status IN ('planning', 'active', 'on_hold', 'completed', 'cancelled')),
  start_date          date,
  end_date            date,
  parent_circle_id    text        REFERENCES app.circles (id),
  formality           text        NOT NULL DEFAULT 'informal' CHECK (formality IN ('informal', 'formal')),
  vtc_identity_uuid   text,
  vtc_did             text,
  formalized_at       timestamptz,
  created_by          text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  archived_at         timestamptz,
  CHECK ((formality = 'formal') = (vtc_identity_uuid IS NOT NULL))
);
CREATE INDEX circles_parent_idx ON app.circles (parent_circle_id);

CREATE TABLE app.circle_members (
  circle_id      text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  identity_uuid  text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  is_admin       boolean     NOT NULL DEFAULT false,
  joined_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (circle_id, identity_uuid)
);
CREATE INDEX circle_members_member_idx ON app.circle_members (identity_uuid);

-- History: created, formalized, member added/removed, archived, ...
CREATE TABLE app.circle_events (
  id          bigserial   PRIMARY KEY,
  circle_id   text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  at          timestamptz NOT NULL DEFAULT now(),
  actor       text        REFERENCES app.members (identity_uuid),
  kind        text        NOT NULL,
  detail      jsonb       NOT NULL DEFAULT '{}'
);
CREATE INDEX circle_events_circle_idx ON app.circle_events (circle_id, at);
