-- Skills stayed from 0021. Here: the Documents port is folded into the existing
-- **Assets** model (D-20/D-21, app-core's `asset`/`asset_version`): a Space's assets,
-- where a document is an asset whose content is either created in-app (pinned to a
-- digest) or linked from another app (a live reference). The earlier experimental
-- space_documents / space_document_entries tables had no consumers, so they are dropped.
DROP TABLE IF EXISTS app.space_document_entries;
DROP TABLE IF EXISTS app.space_documents;

CREATE TABLE app.space_assets (
  id               text        PRIMARY KEY,
  circle_id        text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  kind             text        NOT NULL CHECK (kind IN ('file', 'external', 'native')),
  name             text        NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  content_ref      text        NOT NULL,
  content_digest   text,
  mime             text,
  binding          text        NOT NULL DEFAULT 'reference' CHECK (binding IN ('reference', 'pinned')),
  attestation_uuid text,
  status           text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived', 'deleted')),
  version          integer     NOT NULL DEFAULT 1,
  created_by       text        NOT NULL REFERENCES app.members (identity_uuid),
  updated_by       text        REFERENCES app.members (identity_uuid),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX space_assets_circle_idx ON app.space_assets (circle_id);

CREATE TABLE app.space_asset_versions (
  id               text        PRIMARY KEY,
  asset_id         text        NOT NULL REFERENCES app.space_assets (id) ON DELETE CASCADE,
  version          integer     NOT NULL,
  content_ref      text        NOT NULL,
  content_digest   text,
  binding          text        NOT NULL CHECK (binding IN ('reference', 'pinned')),
  attestation_uuid text,
  note             text        NOT NULL DEFAULT '',
  created_by       text        NOT NULL REFERENCES app.members (identity_uuid),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset_id, version)
);
CREATE INDEX space_asset_versions_asset_idx ON app.space_asset_versions (asset_id);
