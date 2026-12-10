-- A member's profile mirror (P4 parity): the person's profiles, claims and registered
-- agent names, pushed by their device so a linked browser shows the same Profile as the
-- phone. The DID and display name come from the member row; only the device-held stack
-- data (profiles.* / names.*) is mirrored. Reads are identical across surfaces; the
-- key-bound writes (create a profile/claim/name) still happen on the device.
CREATE TABLE app.profile_mirrors (
  identity_uuid text        PRIMARY KEY REFERENCES app.members (identity_uuid) ON DELETE CASCADE,
  profiles      jsonb       NOT NULL DEFAULT '[]',
  names         jsonb       NOT NULL DEFAULT '[]',
  updated_at    timestamptz NOT NULL DEFAULT now()
);