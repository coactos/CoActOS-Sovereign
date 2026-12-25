-- What the program that runs an agent last said of its AI use this month, for its sponsor and organization admins.
ALTER TABLE app.agents ADD COLUMN ai_use jsonb;
