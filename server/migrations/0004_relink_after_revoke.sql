-- A browser keeps its key across sign-outs, so a revoked link must not block
-- linking the same browser again: keys are unique among ACTIVE links only.
ALTER TABLE app.linked_devices DROP CONSTRAINT linked_devices_public_key_key;
CREATE UNIQUE INDEX linked_devices_active_key_idx ON app.linked_devices (public_key) WHERE revoked_at IS NULL;
