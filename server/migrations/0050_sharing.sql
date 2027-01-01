-- Links and documents a person shares from their own Personal Space. What is here is a copy; the original is on their
-- phone. share_id is the phone's own id for this one act of sharing, so that sending it twice adds it once, and only
-- that phone's changes reach the copy. NULL: made here, in the Space.
ALTER TABLE app.space_assets ADD COLUMN share_id text;
ALTER TABLE app.documents ADD COLUMN share_id text;
CREATE UNIQUE INDEX space_assets_share_idx ON app.space_assets (created_by, share_id) WHERE share_id IS NOT NULL;
CREATE UNIQUE INDEX documents_share_idx ON app.documents (created_by, share_id) WHERE share_id IS NOT NULL;
