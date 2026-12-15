-- Landing-page polish: drop the vestigial free-text join URL (the page now uses the
-- built-in /join and /apply pages), add a logo (uploaded or linked) and a member count.

ALTER TABLE app.instance DROP COLUMN landing_join_url;

ALTER TABLE app.instance ADD COLUMN landing_show_members boolean NOT NULL DEFAULT true;
ALTER TABLE app.instance ADD COLUMN landing_logo_url    text;
ALTER TABLE app.instance ADD COLUMN landing_logo_data   bytea;
ALTER TABLE app.instance ADD COLUMN landing_logo_mime   text;