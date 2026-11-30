-- Phase 9b: meetings (plan §7a). A meeting is a one-off or a series; each
-- concrete occurrence becomes a session when someone opens it (agenda, notes,
-- attendance, action items, minutes), and moving or cancelling one occurrence
-- is recorded on its session.

CREATE TABLE app.meetings (
  id                text        PRIMARY KEY,
  circle_id         text        REFERENCES app.circles (id),
  audience          text        NOT NULL CHECK (audience IN ('group', 'org', 'people')),
  tension_id        text        REFERENCES app.tensions (id),
  decision_id       text        REFERENCES app.decisions (id),
  kind              text        NOT NULL CHECK (kind IN ('governance', 'tactical', 'retrospective', 'other')),
  title             text        NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  description       text        NOT NULL DEFAULT '',
  starts_at         timestamptz NOT NULL,
  duration_minutes  integer     CHECK (duration_minutes BETWEEN 5 AND 1440),
  timezone          text        NOT NULL,
  recurrence        jsonb,
  location          text        NOT NULL DEFAULT '',
  video_link        text        NOT NULL DEFAULT '',
  facilitator       text        REFERENCES app.members (identity_uuid),
  reminder_minutes  integer     NOT NULL DEFAULT 30 CHECK (reminder_minutes BETWEEN 0 AND 10080),
  status            text        NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled')),
  created_by        text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX meetings_circle_idx ON app.meetings (circle_id);

-- Series-level RSVP (and who is invited).
CREATE TABLE app.meeting_participants (
  meeting_id    text        NOT NULL REFERENCES app.meetings (id) ON DELETE CASCADE,
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  rsvp          text        NOT NULL DEFAULT 'invited' CHECK (rsvp IN ('invited', 'yes', 'maybe', 'no')),
  responded_at  timestamptz,
  PRIMARY KEY (meeting_id, identity_uuid)
);

CREATE TABLE app.meeting_sessions (
  id                text        PRIMARY KEY,
  meeting_id        text        NOT NULL REFERENCES app.meetings (id) ON DELETE CASCADE,
  occurrence_start  timestamptz NOT NULL,              -- original start: the occurrence's key
  starts_at         timestamptz,                       -- set if moved
  ends_at           timestamptz,
  status            text        NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'in_progress', 'completed', 'cancelled')),
  notes             text        NOT NULL DEFAULT '',
  action_items      jsonb       NOT NULL DEFAULT '[]',
  attendance         jsonb       NOT NULL DEFAULT '[]',
  started_at        timestamptz,
  ended_at          timestamptz,
  minutes           jsonb,                             -- set when the meeting is closed
  ceremony_id       text        REFERENCES app.signature_ceremonies (id),
  UNIQUE (meeting_id, occurrence_start)
);

-- Per-occurrence RSVP (overrides the series answer).
CREATE TABLE app.meeting_session_rsvps (
  session_id    text        NOT NULL REFERENCES app.meeting_sessions (id) ON DELETE CASCADE,
  identity_uuid text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  rsvp          text        NOT NULL CHECK (rsvp IN ('yes', 'maybe', 'no')),
  PRIMARY KEY (session_id, identity_uuid)
);

CREATE TABLE app.meeting_agenda_items (
  id            text        PRIMARY KEY,
  session_id    text        NOT NULL REFERENCES app.meeting_sessions (id) ON DELETE CASCADE,
  position      integer     NOT NULL,
  kind          text        NOT NULL CHECK (kind IN ('tension', 'proposal', 'review', 'check_in', 'other')),
  title         text        NOT NULL,
  description   text        NOT NULL DEFAULT '',
  minutes       integer,
  status        text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'done', 'deferred')),
  outcome       text        NOT NULL DEFAULT '',
  tension_id    text        REFERENCES app.tensions (id),
  decision_id   text        REFERENCES app.decisions (id),
  proposed_by   text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX meeting_agenda_session_idx ON app.meeting_agenda_items (session_id, position);

-- Reminders already sent (one per occurrence).
CREATE TABLE app.meeting_reminders (
  meeting_id        text        NOT NULL REFERENCES app.meetings (id) ON DELETE CASCADE,
  occurrence_start  timestamptz NOT NULL,
  sent_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (meeting_id, occurrence_start)
);

-- Private calendar subscription (iCalendar feed) per person; the token is stored hashed.
CREATE TABLE app.calendar_feeds (
  identity_uuid text        PRIMARY KEY REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  token_hash    text        NOT NULL UNIQUE,
  created_at    timestamptz NOT NULL DEFAULT now()
);
