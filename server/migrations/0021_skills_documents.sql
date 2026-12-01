-- Two more Space modules (D-32/D-34): Skills and Documents, ported from the SaaS
-- product's schemas — but re-keyed to Sovereign conventions. A Space is the scope
-- (circle_id, per D-24) and a person is their VTA's UUID (identity_uuid), never a
-- SaaS user/tenant id. Only the data a module holds comes across; none of the SaaS
-- logic (matching, AI relationships, task conversion, …) does.

-- Skills: a Space's own vocabulary, and who in the Space holds each to what mastery.
CREATE TABLE app.space_skills (
  id          text        PRIMARY KEY,
  circle_id   text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  name        text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description text        NOT NULL DEFAULT '',
  category    text        NOT NULL DEFAULT '',
  created_by  text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (circle_id, name)
);
CREATE INDEX space_skills_circle_idx ON app.space_skills (circle_id);

CREATE TABLE app.space_skill_members (
  id            text        PRIMARY KEY,
  circle_id     text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  skill_id      text        NOT NULL REFERENCES app.space_skills (id) ON DELETE CASCADE,
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  mastery       text        NOT NULL DEFAULT 'learning'
                            CHECK (mastery IN ('learning', 'beginner', 'mid', 'expert')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (skill_id, identity_uuid)
);
CREATE INDEX space_skill_members_circle_idx ON app.space_skill_members (circle_id);
CREATE INDEX space_skill_members_member_idx ON app.space_skill_members (identity_uuid);

-- Documents: shared documents scoped to a Space or one of its entities, with journal-style
-- entries (section + entry type), mirroring the SaaS Document / DocumentEntry pair.
CREATE TABLE app.space_documents (
  id              text        PRIMARY KEY,
  circle_id       text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  entity_type     text        NOT NULL DEFAULT 'circle' CHECK (entity_type IN ('circle', 'project', 'team', 'role', 'person')),
  entity_id       text        NOT NULL DEFAULT '',
  title           text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description     text        NOT NULL DEFAULT '',
  content         text        NOT NULL DEFAULT '',
  document_type   text        NOT NULL DEFAULT 'other'
                              CHECK (document_type IN ('meeting_notes', 'specification', 'report', 'guideline', 'reference', 'journal', 'note', 'plan', 'other')),
  visibility      text        NOT NULL DEFAULT 'space' CHECK (visibility IN ('public', 'space', 'entity', 'private')),
  attachment_url  text        NOT NULL DEFAULT '',
  structured_data jsonb,
  tags            jsonb       NOT NULL DEFAULT '[]',
  created_by      text        NOT NULL REFERENCES app.members (identity_uuid),
  updated_by      text        REFERENCES app.members (identity_uuid),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX space_documents_circle_idx ON app.space_documents (circle_id);
CREATE INDEX space_documents_entity_idx ON app.space_documents (entity_type, entity_id);

CREATE TABLE app.space_document_entries (
  id          text        PRIMARY KEY,
  document_id text        NOT NULL REFERENCES app.space_documents (id) ON DELETE CASCADE,
  section_key text        NOT NULL DEFAULT '',
  entry_type  text        NOT NULL DEFAULT '',
  content     text        NOT NULL,
  author_id   text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX space_document_entries_doc_idx ON app.space_document_entries (document_id);
CREATE INDEX space_document_entries_author_idx ON app.space_document_entries (author_id);
