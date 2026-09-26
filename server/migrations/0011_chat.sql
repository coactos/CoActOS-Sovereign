-- Phase 9: end-to-end encrypted chat (plan §7), Sender Keys over the trust
-- stack's HPKE. The instance stores and relays ciphertext only; it sees who is
-- in which conversation, who sent when, and sizes.

-- Linked browsers bring an X25519 chat key; the phone's link approval covers it.
ALTER TABLE app.link_sessions ADD COLUMN chat_agreement_key bytea;
ALTER TABLE app.linked_devices ADD COLUMN chat_agreement_key bytea;

-- Devices taking part in chat: each member's phone (its CoActOS context keys)
-- and their linked browsers (their own chat keys). Push tokens live here.
CREATE TABLE app.chat_devices (
  id              text        PRIMARY KEY,           -- 'phone:<identity_uuid>' or the linked device id
  identity_uuid   text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  kind            text        NOT NULL CHECK (kind IN ('phone', 'browser')),
  push_token      text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz
);
CREATE INDEX chat_devices_member_idx ON app.chat_devices (identity_uuid) WHERE revoked_at IS NULL;

CREATE TABLE app.conversations (
  id          text        PRIMARY KEY,
  kind        text        NOT NULL CHECK (kind IN ('group', 'direct', 'adhoc')),
  circle_id   text        UNIQUE REFERENCES app.circles (id),
  title       text        NOT NULL DEFAULT '',
  -- Bumped on every change of members or of their devices: senders then make new keys.
  epoch       integer     NOT NULL DEFAULT 1,
  created_by  text        REFERENCES app.members (identity_uuid),
  created_at  timestamptz NOT NULL DEFAULT now(),
  last_message_at timestamptz
);

CREATE TABLE app.conversation_members (
  id              bigserial   PRIMARY KEY,
  conversation_id text        NOT NULL REFERENCES app.conversations (id) ON DELETE CASCADE,
  identity_uuid   text        NOT NULL REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  joined_epoch    integer     NOT NULL,
  left_epoch      integer,                            -- sees messages of epochs [joined, left)
  joined_at       timestamptz NOT NULL DEFAULT now(),
  left_at         timestamptz
);
CREATE UNIQUE INDEX conversation_members_active ON app.conversation_members (conversation_id, identity_uuid) WHERE left_epoch IS NULL;
CREATE INDEX conversation_members_member_idx ON app.conversation_members (identity_uuid);

-- A device's sender key for one conversation epoch, and its sealed copies (one per recipient device).
CREATE TABLE app.chat_sender_keys (
  id              text        PRIMARY KEY,
  conversation_id text        NOT NULL REFERENCES app.conversations (id) ON DELETE CASCADE,
  epoch           integer     NOT NULL,
  identity_uuid   text        NOT NULL REFERENCES app.members (identity_uuid),
  device_id       text        NOT NULL REFERENCES app.chat_devices (id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
-- A device normally has one key per epoch; a replacement (e.g. after losing local state) is newer.
CREATE INDEX chat_sender_keys_device_idx ON app.chat_sender_keys (conversation_id, epoch, device_id, created_at DESC);

CREATE TABLE app.chat_key_envelopes (
  id                  bigserial NOT NULL UNIQUE,          -- delivery order: devices fetch after a cursor
  sender_key_id       text   NOT NULL REFERENCES app.chat_sender_keys (id) ON DELETE CASCADE,
  recipient_device_id text   NOT NULL REFERENCES app.chat_devices (id),
  envelope            text   NOT NULL,                -- HPKE-Auth sealed, base64 JSON
  PRIMARY KEY (sender_key_id, recipient_device_id)
);
CREATE INDEX chat_key_envelopes_recipient_idx ON app.chat_key_envelopes (recipient_device_id);

CREATE TABLE app.chat_messages (
  seq             bigserial   PRIMARY KEY,
  conversation_id text        NOT NULL REFERENCES app.conversations (id) ON DELETE CASCADE,
  epoch           integer     NOT NULL,
  sender_key_id   text        NOT NULL REFERENCES app.chat_sender_keys (id),
  identity_uuid   text        NOT NULL REFERENCES app.members (identity_uuid),
  device_id       text        NOT NULL REFERENCES app.chat_devices (id),
  encoding        text        NOT NULL DEFAULT 'sk1',  -- scheme version (plan §7.6)
  payload         text        NOT NULL,                -- ciphertext, base64 JSON
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_conversation_idx ON app.chat_messages (conversation_id, seq);

-- How far each device has read: unread counts and whom to notify.
CREATE TABLE app.chat_cursors (
  device_id       text    NOT NULL REFERENCES app.chat_devices (id) ON DELETE CASCADE,
  conversation_id text    NOT NULL REFERENCES app.conversations (id) ON DELETE CASCADE,
  read_seq        bigint  NOT NULL DEFAULT 0,
  PRIMARY KEY (device_id, conversation_id)
);

-- Votes started from a conversation (voters: its members).
ALTER TABLE app.votes ADD COLUMN conversation_id text REFERENCES app.conversations (id);
