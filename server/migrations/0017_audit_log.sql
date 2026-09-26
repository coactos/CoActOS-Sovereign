-- Phase 12: audit log of changes and security events. Records who did what
-- (route and ids) and the outcome, never request bodies. Kept for a year.
CREATE TABLE app.audit_log (
  id             bigserial   PRIMARY KEY,
  at             timestamptz NOT NULL DEFAULT now(),
  identity_uuid  text,                    -- NULL for sign-in attempts and other public calls
  device_id      text,                    -- set when a linked browser acted
  ip             text,
  method         text        NOT NULL,
  route          text        NOT NULL,    -- the route pattern, e.g. /api/v1/circles/:id/members
  params         jsonb       NOT NULL DEFAULT '{}',
  status         integer     NOT NULL
);
CREATE INDEX audit_log_at_idx ON app.audit_log (at DESC);
CREATE INDEX audit_log_who_idx ON app.audit_log (identity_uuid, at DESC);
