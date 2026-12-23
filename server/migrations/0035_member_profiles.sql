-- The one profile a member chose for this organization, as their phone last sent it:
-- only the details they marked to share. Other members see it. Each send replaces the
-- one before. The earlier copies in app.profile_mirrors hold every profile and private
-- detail; they are never shown to anyone else, and go as the phone confirms it has
-- the originals.
CREATE TABLE app.member_profiles (
  identity_uuid text        PRIMARY KEY REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  profile_uuid  text        NOT NULL,
  label         text        NOT NULL CHECK (length(label) BETWEEN 1 AND 200),
  purpose       text        NOT NULL DEFAULT '',
  details       jsonb       NOT NULL DEFAULT '[]',
  revision      bigint      NOT NULL,
  synced_at     timestamptz NOT NULL DEFAULT now()
);
