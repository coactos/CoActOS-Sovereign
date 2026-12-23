-- A member's own skills, as their phone last sent them. The phone's Personal Space is
-- the original; it sends the whole set this organization may see (a skill hidden from
-- it is never sent), and each send replaces the one before. Levels recorded inside a
-- Space before this (space_skill_members) stay as they are: they are shown for a member
-- until that member's first send, and offered to them for import.
CREATE TABLE app.member_skills (
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  skill_uuid    text        NOT NULL,
  name          text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  name_key      text        NOT NULL,
  description   text        NOT NULL DEFAULT '',
  category      text        NOT NULL DEFAULT '',
  mastery       text        NOT NULL CHECK (mastery IN ('learning', 'beginner', 'mid', 'expert')),
  PRIMARY KEY (identity_uuid, skill_uuid),
  UNIQUE (identity_uuid, name_key)
);

-- One row per member who has sent their skills, even an empty set. `revision` is the
-- phone's own counter, so a late, older send cannot undo a newer one.
CREATE TABLE app.member_skill_syncs (
  identity_uuid text        PRIMARY KEY REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  revision      bigint      NOT NULL,
  synced_at     timestamptz NOT NULL DEFAULT now()
);
