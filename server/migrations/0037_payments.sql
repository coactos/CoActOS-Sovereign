-- Payments. Nothing here holds money or card details: members pay each other through
-- links in their own profiles, and organizations receive money in their own Stripe
-- account (or through a link of their own).
--
-- A way to pay: 'members' (members may pay each other), 'stripe', or 'link' (the
-- organization's own payment link). No row, or enabled = false: it is off.
CREATE TABLE app.payment_providers (
  kind               text        PRIMARY KEY CHECK (kind IN ('members', 'stripe', 'link')),
  enabled            boolean     NOT NULL DEFAULT false,
  api_key_enc        text,
  webhook_id         text,
  webhook_secret_enc text,
  livemode           boolean     NOT NULL DEFAULT true,   -- false: a Stripe test key
  url                text,
  -- The admin who confirmed that the organization may collect this money.
  confirmed_by       text        REFERENCES app.members (identity_uuid),
  confirmed_at       timestamptz,
  updated_by         text        NOT NULL REFERENCES app.members (identity_uuid),
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- What an organization collects money for. amount_minor NULL: a donation of any amount.
CREATE TABLE app.payment_items (
  id           text        PRIMARY KEY,
  kind         text        NOT NULL CHECK (kind IN ('donation', 'fee')),
  name         text        NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  description  text        NOT NULL DEFAULT '',
  amount_minor integer     CHECK (amount_minor > 0),
  currency     text        NOT NULL,
  period       text        NOT NULL DEFAULT 'one_time' CHECK (period IN ('one_time', 'monthly', 'annually')),
  archived_at  timestamptz,
  created_by   text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'donation' OR amount_minor IS NOT NULL),
  CHECK (amount_minor IS NOT NULL OR period = 'one_time')
);

-- One payment, or one request for a reimbursement. Its payer, its payee (NULL: the
-- organization) and those who manage payments may see it; nobody else.
CREATE TABLE app.payments (
  id                text        PRIMARY KEY,
  kind              text        NOT NULL CHECK (kind IN ('reimbursement', 'donation', 'fee')),
  item_id           text        REFERENCES app.payment_items (id),
  payer             text        NOT NULL REFERENCES app.members (identity_uuid),
  payee             text        REFERENCES app.members (identity_uuid),
  amount_minor      integer     NOT NULL CHECK (amount_minor > 0),
  refunded_minor    integer     NOT NULL DEFAULT 0,
  currency          text        NOT NULL,
  reason            text        NOT NULL DEFAULT '',
  state             text        NOT NULL CHECK (state IN (
                      'requested', 'sent', 'received', 'declined',                     -- between members
                      'pending', 'processing', 'paid', 'failed', 'expired', 'refunded', -- to the organization
                      'cancelled')),
  provider          text        CHECK (provider IN ('stripe', 'link', 'manual')),
  livemode          boolean     NOT NULL DEFAULT true,
  stripe_session    text        UNIQUE,
  stripe_intent     text        UNIQUE,
  stripe_invoice    text        UNIQUE,
  subscription      text,
  renewal           text        CHECK (renewal IN ('on', 'ending', 'ended')),
  paid_at           timestamptz,
  covers_until      timestamptz,
  transaction_id    text        REFERENCES app.transactions (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'reimbursement') = (payee IS NOT NULL)),
  CHECK ((kind = 'reimbursement') = (item_id IS NULL))
);
CREATE INDEX payments_payer_idx ON app.payments (payer, created_at);
CREATE INDEX payments_payee_idx ON app.payments (payee, created_at);
CREATE INDEX payments_item_idx ON app.payments (item_id, payer);
CREATE INDEX payments_subscription_idx ON app.payments (subscription);
CREATE INDEX payments_transaction_idx ON app.payments (transaction_id);
-- One open payment page per person and item, however often the button is pressed.
CREATE UNIQUE INDEX payments_open_idx ON app.payments (item_id, payer) WHERE state = 'pending';
