/** Whether an AI agent may act now, and who answers for it. */
import type { AgentCard, AgentState } from '@coactos/client-core/agents';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';

/** SQL: `column` (an identity_uuid, named with its table) belongs to a person, not an AI agent. */
export const isPerson = (column: string) => `EXISTS (SELECT 1 FROM app.members person WHERE person.identity_uuid = ${column} AND person.kind = 'human')`;

/** SQL: the same for what was done: someone who has since left counts too. */
export const byPerson = (column: string) => `EXISTS (SELECT 1 FROM app.members person WHERE person.identity_uuid = ${column} AND person.kind <> 'ai_agent')`;

/** SQL: agents `g` with the sponsorship in force, if any, `s`, and its sponsor `p`. */
export const AGENT_SQL = `SELECT g.*, EXISTS (SELECT 1 FROM app.agent_hosting h WHERE h.identity_uuid = g.identity_uuid) AS hosted, s.id AS sponsorship_id, s.sponsor, s.valid_until, s.ceremony_id, p.did AS sponsor_did, p.display_name AS sponsor_name
    FROM app.agents g LEFT JOIN app.agent_sponsorships s ON s.identity_uuid = g.identity_uuid AND s.status = 'active'
    LEFT JOIN app.members p ON p.identity_uuid = s.sponsor`;

/** An agent that has ended (or was ended and asks to join again) stays on record, but is given nothing new. */
export async function requireNotEnded(db: Db, identityUuid: string) {
  const r = await db.query("SELECT name FROM app.agents WHERE identity_uuid = $1 AND status <> 'admitted'", [identityUuid]);
  if (r.rowCount) throw new IdentityError(`${r.rows[0].name} is no longer a member.`, 409);
}

export function agentState(r: Record<string, any>, now = Date.now()): AgentState {
  if (r.status !== 'admitted') return r.status;
  if (!r.sponsor_did || new Date(r.valid_until).getTime() <= now) return 'unsponsored';
  return r.paused_at ? 'paused' : 'active';
}

/** What a member's card says of each agent that has been a member, by identity_uuid. */
export async function agentCards(db: Db): Promise<Map<string, AgentCard>> {
  const rows = (await db.query(`${AGENT_SQL} WHERE g.admitted_at IS NOT NULL`)).rows;
  return new Map(rows.map((r) => [r.identity_uuid as string, {
    id: r.identity_uuid as string, about: r.about as string, state: agentState(r), outside: !r.hosted,
    sponsor: r.sponsor_did ? { did: r.sponsor_did as string, displayName: r.sponsor_name as string } : null,
  }]));
}
