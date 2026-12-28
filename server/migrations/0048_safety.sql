-- Keeping people safe: blocking someone, reporting something to the admins, and erasing someone who deletes their identity.

CREATE TABLE app.member_blocks (
  blocker     text        NOT NULL REFERENCES app.members (identity_uuid),
  blocked     text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (blocker, blocked)
);
CREATE INDEX member_blocks_blocked_idx ON app.member_blocks (blocked);

CREATE TABLE app.reports (
  id               text        PRIMARY KEY,
  reporter         text        NOT NULL REFERENCES app.members (identity_uuid),
  -- Whose message, document or behaviour it is about. They do not see it, even as an admin.
  about            text        NOT NULL REFERENCES app.members (identity_uuid),
  subject          text        NOT NULL CHECK (subject IN ('message', 'document', 'person')),
  message_seq      bigint,
  document_id      text,
  reason           text        NOT NULL,
  -- Sealed, as notifications are. The quote is what the reporter's phone showed: the server cannot read messages.
  note             text        NOT NULL DEFAULT '',
  quote            text        NOT NULL DEFAULT '',
  created_at       timestamptz NOT NULL DEFAULT now(),
  outcome          text        CHECK (outcome IN ('removed', 'handled', 'nothing')),
  answer           text        NOT NULL DEFAULT '',
  closed_by        text        REFERENCES app.members (identity_uuid),
  closed_at        timestamptz
);
CREATE INDEX reports_open_idx ON app.reports (created_at) WHERE closed_at IS NULL;

-- A message an admin removed, or whose sender deleted their identity: its text is gone, its place stays.
ALTER TABLE app.chat_messages ADD COLUMN removed_at timestamptz;
-- They deleted their identity: their name goes too.
ALTER TABLE app.members ADD COLUMN erased_at timestamptz;
