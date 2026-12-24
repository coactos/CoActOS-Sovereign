/**
 * The profile a member shows in this organization: the one their phone sends. Everyone
 * in the organization sees it (identity/member-service.ts). Copies from before profiles
 * were chosen per organization (app.profile_mirrors) also hold private details, so only
 * their owner can read those, until the phone says it has the originals.
 */
import { isPayDetail } from '@coactos/client-core/payments';
import type { NotificationService } from '../notifications/notification-service.js';
import type { EarlierProfile, SharedProfile, SharedProfileDetail } from '@coactos/client-core/profiles';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';

const MAX_DETAILS = 200;

/** A profile as earlier apps sent it. */
interface MirroredProfile { uuid?: string; label?: string; purpose?: string | null; claims?: Array<{ claimKey?: string; claimValue?: string | null }> }

export class MemberProfileService {
  readonly #db: Db;
  readonly #notify: NotificationService;
  constructor(deps: { db: Db; notifications: NotificationService }) { this.#db = deps.db; this.#notify = deps.notifications; }

  async mine(m: AuthedMember) {
    const row = (await this.#db.query('SELECT * FROM app.member_profiles WHERE identity_uuid = $1', [m.identityUuid])).rows[0];
    const mirror = (await this.#db.query('SELECT profiles FROM app.profile_mirrors WHERE identity_uuid = $1', [m.identityUuid])).rows[0];
    const profile: SharedProfile | null = row ? { uuid: row.profile_uuid, label: row.label, purpose: row.purpose, details: row.details } : null;
    const earlier: EarlierProfile[] = ((mirror?.profiles ?? []) as MirroredProfile[]).map((p) => ({
      uuid: p.uuid ?? '', label: p.label ?? '', purpose: p.purpose ?? '',
      details: (p.claims ?? []).map((c) => ({ key: c.claimKey ?? '', value: c.claimValue ?? '' })),
    }));
    return {
      did: m.did, displayName: m.displayName,
      revision: (row?.revision ?? 0) as number, syncedAt: (row?.synced_at ?? null) as Date | null, profile, earlier,
    };
  }

  /**
   * Take the profile the phone sent, unless a newer one is already here. `held` names the
   * copies here that the phone has the originals of; those go. A copy it does not name is
   * kept for its owner, since it may be the only one left.
   */
  async replace(m: AuthedMember, body: { revision?: unknown; profile?: unknown; held?: unknown }): Promise<{ applied: boolean; revision: number }> {
    if (m.deviceId) throw new IdentityError('Change your profile on your phone.', 403);
    const revision = body.revision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) throw new IdentityError('revision must be a positive whole number.');
    if (!Array.isArray(body.held) || !body.held.every((u) => typeof u === 'string')) throw new IdentityError('held must be a list of profile ids.');
    const held = new Set(body.held as string[]);
    const p = (body.profile ?? {}) as Record<string, unknown>;
    if (!Array.isArray(p.details) || p.details.length > MAX_DETAILS) throw new IdentityError(`details must be a list of up to ${MAX_DETAILS}.`);
    const uuid = text(p.uuid, 'uuid', 1, 100);
    const label = text(p.label, 'label', 1, 200);
    const purpose = text(p.purpose ?? '', 'purpose', 0, 1000);
    const details: SharedProfileDetail[] = p.details.map((raw) => {
      const d = (raw ?? {}) as Record<string, unknown>;
      return { key: text(d.key, 'key', 1, 200), value: text(d.value, 'value', 1, 4000) };
    });

    const links = (list: SharedProfileDetail[]) => JSON.stringify(list.filter(isPayDetail).map((d) => [d.key, d.value]).sort());
    let linksBefore = '[]';
    const c = await this.#db.connect();
    try {
      await c.query('BEGIN');
      const row = (await c.query('SELECT * FROM app.member_profiles WHERE identity_uuid = $1', [m.identityUuid])).rows[0];
      if (row && row.revision > revision) {
        await c.query('ROLLBACK');
        return { applied: false, revision: row.revision as number };
      }
      if (row) linksBefore = links(row.details as SharedProfileDetail[]);
      const before = ((await c.query('SELECT profiles FROM app.profile_mirrors WHERE identity_uuid = $1', [m.identityUuid])).rows[0]?.profiles ?? []) as MirroredProfile[];
      const keep = before.filter((e) => !e.uuid || !held.has(e.uuid));
      if (row && row.profile_uuid !== uuid && !held.has(row.profile_uuid)) {
        keep.push({ uuid: row.profile_uuid, label: row.label, purpose: row.purpose, claims: (row.details as SharedProfileDetail[]).map((d) => ({ claimKey: d.key, claimValue: d.value })) });
      }
      await c.query(
        `INSERT INTO app.profile_mirrors (identity_uuid, profiles, names) VALUES ($1, $2, '[]')
         ON CONFLICT (identity_uuid) DO UPDATE SET profiles = excluded.profiles, updated_at = now()`, [m.identityUuid, JSON.stringify(keep)],
      );
      await c.query(
        `INSERT INTO app.member_profiles (identity_uuid, profile_uuid, label, purpose, details, revision) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (identity_uuid) DO UPDATE SET profile_uuid = excluded.profile_uuid, label = excluded.label, purpose = excluded.purpose,
           details = excluded.details, revision = excluded.revision, synced_at = now()`,
        [m.identityUuid, uuid, label, purpose, JSON.stringify(details), revision],
      );
      await c.query('COMMIT');
    } catch (err) {
      await c.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    // Money sent to a link nobody noticed changing is gone, so its owner always hears of it.
    if (links(details) !== linksBefore) {
      await this.#notify.notify([m.identityUuid], { kind: 'payment.link_changed', title: 'Your payment links changed', body: 'If this was not you, tell an admin at once.', link: 'my-profile' });
    }
    return { applied: true, revision };
  }
}

function text(v: unknown, field: string, min: number, max: number): string {
  const s = typeof v === 'string' ? v.trim() : null;
  if (s === null || s.length < min || s.length > max) throw new IdentityError(`${field} must be ${min}–${max} characters.`);
  return s;
}
