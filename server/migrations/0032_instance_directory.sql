-- An org can opt in to the public instance directory; state lives on the single
-- instance row (the listing itself is built + signed when published).
ALTER TABLE app.instance ADD COLUMN directory_listed boolean NOT NULL DEFAULT false;
ALTER TABLE app.instance ADD COLUMN directory_listed_at timestamptz;