-- Phase 9: notifications (what CoActOS's notification feed did, for the
-- features in CoActOS-Sovereign). One row per person per event; the app shows
-- them in a feed with unread counts. Push notifications carry no details.

CREATE TABLE app.notifications (
  id            bigserial   PRIMARY KEY,
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  kind          text        NOT NULL,          -- e.g. role.offered, agreement.to_sign, decision.completed
  title         text        NOT NULL,
  body          text        NOT NULL DEFAULT '',
  link          text,                          -- app path within the organization, e.g. decision/<id>
  actor         text        REFERENCES app.members (identity_uuid),
  created_at    timestamptz NOT NULL DEFAULT now(),
  read_at       timestamptz
);
CREATE INDEX notifications_member_idx ON app.notifications (identity_uuid, id DESC);
CREATE INDEX notifications_unread_idx ON app.notifications (identity_uuid) WHERE read_at IS NULL;
