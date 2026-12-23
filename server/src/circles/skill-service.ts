/**
 * A Space's skills (D-34): what its current members can do, and which skills it
 * needs. Members' skills are their own, sent by their phones
 * (personal/member-skill-service.ts); the Space only lists what it needs. Part of
 * the per-Space module enable-set (D-32), gated by the `skills` module.
 */
import { randomUUID } from 'node:crypto';
import { skillKey, type SkillLevel } from '@coactos/client-core/skills';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { requireCircleAccess } from './circle-access.js';
import type { Db } from '../db/sqlite.js';
import type { GovernanceService } from '../governance/governance-service.js';

interface Holder { identityUuid: string; displayName: string; mastery: SkillLevel; description: string }
interface SkillGroup {
  key: string; name: string; description: string; category: string;
  /** The Space lists it as one it needs. */
  needed: boolean;
  members: Holder[];
}

export class SkillService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  constructor(deps: { db: Db; governance: GovernanceService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
  }

  /** The skills the Space needs and those its current members have, grouped by name ignoring case. */
  async list(m: AuthedMember, circleId: string) {
    await requireCircleAccess(this.#db, m, circleId);
    const [needed, held, canEdit] = await Promise.all([
      this.#db.query('SELECT name, description, category FROM app.space_skills WHERE circle_id = $1 ORDER BY created_at, id', [circleId]),
      // A member who has never sent their skills still shows the levels recorded in this Space before.
      this.#db.query(
        `SELECT m.identity_uuid, m.display_name, k.name, k.category, k.description, k.mastery
           FROM app.circle_members cm JOIN app.members m USING (identity_uuid) JOIN app.member_skills k USING (identity_uuid)
          WHERE cm.circle_id = $1
         UNION ALL
         SELECT m.identity_uuid, m.display_name, s.name, s.category, '' AS description, sm.mastery
           FROM app.circle_members cm JOIN app.members m USING (identity_uuid)
           JOIN app.space_skill_members sm ON sm.identity_uuid = cm.identity_uuid AND sm.circle_id = cm.circle_id
           JOIN app.space_skills s ON s.id = sm.skill_id
          WHERE cm.circle_id = $1 AND NOT EXISTS (SELECT 1 FROM app.member_skill_syncs y WHERE y.identity_uuid = cm.identity_uuid)`, [circleId]),
      this.#gov.can(m, 'group.edit', circleId),
    ]);
    const groups = new Map<string, SkillGroup>();
    const group = (s: { name: string; category: string }): SkillGroup => {
      const key = skillKey(s.name);
      let g = groups.get(key);
      if (!g) groups.set(key, g = { key, name: s.name, description: '', category: s.category, needed: false, members: [] });
      g.category ||= s.category;
      return g;
    };
    for (const s of needed.rows) {
      const g = group(s as { name: string; category: string });
      g.needed = true;
      g.description ||= s.description;
    }
    const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
    for (const h of held.rows.sort((a, b) => byName(a.display_name, b.display_name))) {
      group(h as { name: string; category: string }).members.push({
        identityUuid: h.identity_uuid, displayName: h.display_name, mastery: h.mastery, description: h.description,
      });
    }
    return { skills: [...groups.values()].sort((a, b) => byName(a.name, b.name)), canEdit };
  }

  /** List a skill the Space needs. */
  async create(m: AuthedMember, circleId: string, body: { name?: unknown; description?: unknown; category?: unknown }) {
    await requireCircleAccess(this.#db, m, circleId);
    await this.#gov.require(m, 'group.edit', circleId);
    const name = text(body.name, 'name', 1, 120);
    const description = body.description === undefined ? '' : text(body.description, 'description', 0, 4000);
    const category = body.category === undefined ? '' : text(body.category, 'category', 0, 80);
    const listed = (await this.#db.query('SELECT name FROM app.space_skills WHERE circle_id = $1', [circleId])).rows;
    if (listed.some((s) => skillKey(s.name) === skillKey(name))) throw new IdentityError('That skill is already in this Space.', 409);
    await this.#db.query(
      `INSERT INTO app.space_skills (id, circle_id, name, description, category, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), circleId, name, description, category, m.identityUuid],
    );
    return this.list(m, circleId);
  }
}

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}
