-- Documents (D-34, ported from the SaaS Document/DocumentEntry schemas, re-keyed to
-- Sovereign). A document is rich, co-editable text that lives on the instance:
--   * circle_id set   → a Space/group document, shared and co-edited by that circle's
--                       members (the `documents` Space module).
--   * circle_id NULL  → a personal document, private to its creator (member-scoped).
-- Every change is appended to document_events, so a document carries an activity log
-- (who, when, what) for verifiability. Content is markdown (rendered by the app's
-- formatting bar + preview).

CREATE TABLE app.documents (
  id          text        PRIMARY KEY,
  circle_id   text        REFERENCES app.circles (id) ON DELETE CASCADE,
  title       text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description text        NOT NULL DEFAULT '',
  content     text        NOT NULL DEFAULT '',
  doc_type    text        NOT NULL DEFAULT 'note'
                          CHECK (doc_type IN ('note', 'meeting_notes', 'specification', 'report', 'guideline', 'reference', 'plan', 'other')),
  tags        jsonb       NOT NULL DEFAULT '[]',
  version     integer     NOT NULL DEFAULT 1,
  created_by  text        NOT NULL REFERENCES app.members (identity_uuid),
  updated_by  text        REFERENCES app.members (identity_uuid),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_circle_idx ON app.documents (circle_id);
CREATE INDEX documents_created_by_idx ON app.documents (created_by);

CREATE TABLE app.document_events (
  id          bigserial   PRIMARY KEY,
  document_id text        NOT NULL REFERENCES app.documents (id) ON DELETE CASCADE,
  actor       text        REFERENCES app.members (identity_uuid),
  kind        text        NOT NULL CHECK (kind IN ('created', 'updated')),
  at          timestamptz NOT NULL DEFAULT now(),
  note        text        NOT NULL DEFAULT ''
);
CREATE INDEX document_events_doc_idx ON app.document_events (document_id, at);