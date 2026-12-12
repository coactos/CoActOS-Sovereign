-- The organization's public landing page (deployed servers): what anyone sees at the
-- domain before they open the app. A name and description (each optionally hidden),
-- join instructions with an optional "Apply"/"Join" button, and a "Log in" link into
-- the QR sign-in page. All owned by the organization admin (GET/PUT /api/v1/org/landing).
-- (One ADD COLUMN per statement: SQLite's ALTER TABLE takes a single action.)
ALTER TABLE app.instance ADD COLUMN org_description          text    NOT NULL DEFAULT '';
ALTER TABLE app.instance ADD COLUMN landing_hide_name        boolean NOT NULL DEFAULT false;
ALTER TABLE app.instance ADD COLUMN landing_hide_description boolean NOT NULL DEFAULT false;
ALTER TABLE app.instance ADD COLUMN landing_join_text        text    NOT NULL DEFAULT '';
ALTER TABLE app.instance ADD COLUMN landing_join_button      text    NOT NULL DEFAULT 'none';  -- 'none' | 'join' | 'apply'
ALTER TABLE app.instance ADD COLUMN landing_join_url         text    NOT NULL DEFAULT '';