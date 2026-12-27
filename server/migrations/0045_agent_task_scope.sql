-- A task given to an agent by name can be outside the group of the role it acts in. What it did there
-- is then only for those who can open that place. `scope`: a group's id, or 'org'. Null: the role's own group.
ALTER TABLE app.agent_actions ADD COLUMN scope text;
