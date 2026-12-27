-- People can leave the organization, or be removed from it. Their row stays, as 'former', so that
-- what they did keeps their name. Whatever counts, gathers or lets in people asks for kind = 'human'.
ALTER TABLE app.members ADD COLUMN kind_new text NOT NULL DEFAULT 'human' CHECK (kind_new IN ('human', 'ai_agent', 'former'));
UPDATE app.members SET kind_new = kind;
ALTER TABLE app.members DROP COLUMN kind;
ALTER TABLE app.members RENAME COLUMN kind_new TO kind;
ALTER TABLE app.members ADD COLUMN left_at timestamptz;
-- Who removed them; themselves when they left.
ALTER TABLE app.members ADD COLUMN left_by text;
-- Set once everything they held has ended. Until then the server tries again.
ALTER TABLE app.members ADD COLUMN left_done_at timestamptz;
