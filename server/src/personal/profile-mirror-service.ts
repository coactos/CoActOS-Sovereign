/**
 * A member's profile mirror (P4 parity). The device holds the canonical profile in its
 * stack (profiles.* / names.*) and pushes a snapshot here, so a linked browser shows the
 * same Profile page as the phone. Reads are identical everywhere; key-bound writes stay
 * on the device.
 */
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';

export class ProfileMirrorService {
  readonly #db: Db;
  constructor(deps: { db: Db }) { this.#db = deps.db; }

  async list(m: AuthedMember): Promise<{ profile: Record<string, unknown> }> {
    const r = (await this.#db.query('SELECT profiles, names FROM app.profile_mirrors WHERE identity_uuid = $1', [m.identityUuid])).rows[0];
    return { profile: this.#shape(m, r) };
  }

  /** Replace the mirror with the snapshot the device just pushed. */
  async replace(m: AuthedMember, body: { profiles?: unknown; names?: unknown }) {
    const profiles = Array.isArray(body.profiles) ? body.profiles : [];
    const names = Array.isArray(body.names) ? body.names : [];
    await this.#db.query(
      `INSERT INTO app.profile_mirrors (identity_uuid, profiles, names)
       VALUES ($1, $2, $3)
       ON CONFLICT (identity_uuid) DO UPDATE SET profiles = excluded.profiles, names = excluded.names, updated_at = now()`,
      [m.identityUuid, JSON.stringify(profiles), JSON.stringify(names)],
    );
    return this.list(m);
  }

  #shape(m: AuthedMember, r: { profiles: unknown; names: unknown } | undefined): Record<string, unknown> {
    return {
      did: m.did,
      displayName: m.displayName,
      profiles: r?.profiles ?? [],
      names: r?.names ?? [],
    };
  }
}