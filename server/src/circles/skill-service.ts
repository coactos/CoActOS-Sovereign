/**
 * A Space's skills (D-34): its own vocabulary, and who in the Space holds each to what
 * mastery. Part of the per-Space module enable-set (D-32), gated by the `skills` module.
 */
import { randomUUID } from 'node:crypto';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';
import type { GovernanceService } from '../governance/governance-service.js';

const MASTERY = ['learning', 'beginner', 'mid', 'expert'] as const;

export class SkillService {
  readonly #db: Db;
  readonly #gov: GovernanceService;
  constructor(deps: { db: Db; governance: GovernanceService }) {
    this.#db = deps.db;
    this.#gov = deps.governance;
  }

  async #assertCircle(circleId: string): Promise<void> {
    const row = (await this.#db.query('SELECT 1 FROM app.circles WHERE id = $1', [circleId])).rows[0];
    if (!row) throw new IdentityError('No such group.', 404);
  }

  /** Every skill in the Space, each with who holds it and at what mastery. */
  async list(m: AuthedMember, circleId: string) {
    await this.#assertCircle(circleId);
    const skills = (await this.#db.query(
      `SELECT id, circle_id, name, description, category, created_by, created_at
         FROM app.space_skills WHERE circle_id = $1 ORDER BY lower(name)`, [circleId],
    )).rows;
    const holders = (await this.#db.query(
      `SELECT sm.skill_id, sm.identity_uuid, sm.mastery, m.display_name
         FROM app.space_skill_members sm JOIN app.members m USING (identity_uuid)
        WHERE sm.circle_id = $1 ORDER BY lower(m.display_name)`, [circleId],
    )).rows as Array<{ skill_id: string; identity_uuid: string; mastery: string; display_name: string }>;
    const bySkill = new Map<string, Array<{ identityUuid: string; displayName: string; mastery: string }>>();
    for (const h of holders) {
      const arr = bySkill.get(h.skill_id) ?? [];
      arr.push({ identityUuid: h.identity_uuid, displayName: h.display_name, mastery: h.mastery });
      bySkill.set(h.skill_id, arr);
    }
    return {
      skills: skills.map((s) => ({
        id: s.id, circleId: s.circle_id, name: s.name, description: s.description, category: s.category,
        createdBy: s.created_by, createdAt: s.created_at, members: bySkill.get(s.id) ?? [],
      })),
    };
  }

  /** Define a skill (admin). */
  async create(m: AuthedMember, circleId: string, body: { name?: unknown; description?: unknown; category?: unknown }) {
    await this.#assertCircle(circleId);
    await this.#gov.require(m, 'group.edit', circleId);
    const name = text(body.name, 'name', 1, 120);
    const description = body.description === undefined ? '' : text(body.description, 'description', 0, 4000);
    const category = body.category === undefined ? '' : text(body.category, 'category', 0, 80);
    const dup = (await this.#db.query('SELECT 1 FROM app.space_skills WHERE circle_id = $1 AND lower(name) = lower($2)', [circleId, name])).rows[0];
    if (dup) throw new IdentityError('That skill is already in this Space.', 409);
    await this.#db.query(
      `INSERT INTO app.space_skills (id, circle_id, name, description, category, created_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [randomUUID(), circleId, name, description, category, m.identityUuid],
    );
    return this.list(m, circleId);
  }

  /** Record who holds a skill at what mastery: self-service, or an admin for anyone. */
  async setMastery(m: AuthedMember, circleId: string, skillId: string, memberUuid: string, body: { mastery?: unknown }) {
    await this.#assertCircle(circleId);
    const skill = (await this.#db.query('SELECT id FROM app.space_skills WHERE id = $1 AND circle_id = $2', [skillId, circleId])).rows[0];
    if (!skill) throw new IdentityError('No such skill in this Space.', 404);
    if (m.identityUuid !== memberUuid) await this.#gov.require(m, 'group.edit', circleId);
    const mastery = String(body.mastery ?? '');
    if (!(MASTERY as readonly string[]).includes(mastery)) throw new IdentityError('mastery must be learning, beginner, mid or expert', 400);
    const member = (await this.#db.query('SELECT identity_uuid FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [circleId, memberUuid])).rows[0];
    if (!member) throw new IdentityError('That person is not a member of this Space.', 404);
    await this.#db.query(
      `INSERT INTO app.space_skill_members (id, circle_id, skill_id, identity_uuid, mastery) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (skill_id, identity_uuid) DO UPDATE SET mastery = excluded.mastery, updated_at = now()`,
      [randomUUID(), circleId, skillId, memberUuid, mastery],
    );
    return this.list(m, circleId);
  }
}

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}
