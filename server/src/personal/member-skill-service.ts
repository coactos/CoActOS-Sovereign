/**
 * A member's skills in this organization: the copy their phone sends, without the ones
 * they hide from it. Every member sees them (identity/member-service.ts). Levels recorded
 * in Spaces before that stay inside those Spaces (circles/skill-service.ts).
 */
import { isSkillLevel, skillKey, type SkillLevel } from '@coactos/client-core/skills';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';

const MAX_SKILLS = 500;

export class MemberSkillService {
  readonly #db: Db;
  constructor(deps: { db: Db }) { this.#db = deps.db; }

  /** What the member's phone last sent, and the levels recorded for them in Spaces before skills were theirs. */
  async mine(m: AuthedMember) {
    const [sync, skills, earlier] = await Promise.all([
      this.#db.query('SELECT revision, synced_at FROM app.member_skill_syncs WHERE identity_uuid = $1', [m.identityUuid]),
      this.#db.query('SELECT skill_uuid, name, description, category, mastery FROM app.member_skills WHERE identity_uuid = $1 ORDER BY name_key', [m.identityUuid]),
      this.#db.query(
        `SELECT s.name, s.description, s.category, sm.mastery, c.name AS circle_name
           FROM app.space_skill_members sm JOIN app.space_skills s ON s.id = sm.skill_id JOIN app.circles c ON c.id = sm.circle_id
          WHERE sm.identity_uuid = $1 ORDER BY lower(s.name), lower(c.name)`, [m.identityUuid]),
    ]);
    return {
      revision: (sync.rows[0]?.revision ?? 0) as number,
      syncedAt: (sync.rows[0]?.synced_at ?? null) as Date | null,
      skills: skills.rows.map((s) => ({
        uuid: s.skill_uuid as string, name: s.name as string, description: s.description as string, category: s.category as string, mastery: s.mastery as SkillLevel,
      })),
      earlier: earlier.rows.map((s) => ({
        name: s.name as string, description: s.description as string, category: s.category as string, mastery: s.mastery as SkillLevel, spaceName: s.circle_name as string,
      })),
    };
  }

  /** Replace the member's set with the one their phone sent, unless a newer one is already here. */
  async replace(m: AuthedMember, body: { revision?: unknown; skills?: unknown }): Promise<{ applied: boolean; revision: number }> {
    if (m.deviceId) throw new IdentityError('Change your skills on your phone.', 403);
    const revision = body.revision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) throw new IdentityError('revision must be a positive whole number.');
    // A missing list is a mistake, never "no skills".
    if (!Array.isArray(body.skills) || body.skills.length > MAX_SKILLS) throw new IdentityError(`skills must be a list of up to ${MAX_SKILLS}.`);
    const seen = new Set<string>();
    const skills = body.skills.map((raw) => {
      const s = (raw ?? {}) as Record<string, unknown>;
      const skill = {
        uuid: text(s.uuid, 'uuid', 1, 100), name: text(s.name, 'name', 1, 120),
        description: text(s.description ?? '', 'description', 0, 4000), category: text(s.category ?? '', 'category', 0, 80), mastery: s.mastery,
      };
      if (!isSkillLevel(skill.mastery)) throw new IdentityError('mastery must be learning, beginner, mid or expert.');
      for (const k of [`uuid ${skill.uuid}`, `name ${skillKey(skill.name)}`]) {
        if (seen.has(k)) throw new IdentityError('Each skill can be listed once.');
        seen.add(k);
      }
      return skill;
    });

    const c = await this.#db.connect();
    try {
      await c.query('BEGIN');
      const held = (await c.query('SELECT revision FROM app.member_skill_syncs WHERE identity_uuid = $1', [m.identityUuid])).rows[0]?.revision as number | undefined;
      if (held !== undefined && held > revision) {
        await c.query('ROLLBACK');
        return { applied: false, revision: held };
      }
      await c.query('DELETE FROM app.member_skills WHERE identity_uuid = $1', [m.identityUuid]);
      for (const s of skills) {
        await c.query(
          `INSERT INTO app.member_skills (identity_uuid, skill_uuid, name, name_key, description, category, mastery) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [m.identityUuid, s.uuid, s.name, skillKey(s.name), s.description, s.category, s.mastery],
        );
      }
      await c.query(
        `INSERT INTO app.member_skill_syncs (identity_uuid, revision) VALUES ($1, $2)
         ON CONFLICT (identity_uuid) DO UPDATE SET revision = excluded.revision, synced_at = now()`, [m.identityUuid, revision],
      );
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    return { applied: true, revision };
  }
}

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : null;
  if (s === null || s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}
