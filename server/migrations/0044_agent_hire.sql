-- Hiring an agent into a role. `role`: the role it is to be offered once it has joined, either one
-- that exists ({"roleId": …}) or one to make ({"circleId": …, "name": …, …}). Null once it is offered.
ALTER TABLE app.agent_hosting ADD COLUMN role jsonb;
-- Why it could not be offered, in words for whoever hired it.
ALTER TABLE app.agent_hosting ADD COLUMN role_error text NOT NULL DEFAULT '';
