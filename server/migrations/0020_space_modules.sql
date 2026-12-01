-- A Space's modules: the app-level, per-Space enable-set (D-32). Rows are overrides — a
-- module with no row is ON, so Spaces created before the toggle keep showing everything.
-- Gates visibility only; membership and the Space's governance are unchanged.
CREATE TABLE app.space_modules (
  circle_id  text        NOT NULL REFERENCES app.circles (id) ON DELETE CASCADE,
  module     text        NOT NULL CHECK (module <> ''),
  enabled    boolean     NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (circle_id, module)
);
