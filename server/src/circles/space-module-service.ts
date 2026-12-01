/**
 * A Space's modules — the app-level, per-Space enable-set (D-32).
 *
 * Modules gate *visibility* only: hiding a section hides its UI, it never changes who is
 * allowed to do what — membership and the Space's governance stay the source of truth. Rows
 * are overrides; a module with no row is ON, so Spaces created before the toggle keep
 * showing everything.
 */
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { Db } from '../db/sqlite.js';
import type { GovernanceService } from '../governance/governance-service.js';
import {
  SPACE_MODULES, isSpaceModule, type SpaceModuleState,
} from '@coactos/client-core/space-modules';

export class SpaceModuleService {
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

  /** The Space's modules, with defaults filled in (a module without a row is on). */
  async view(m: AuthedMember, circleId: string): Promise<{ modules: SpaceModuleState[] }> {
    await this.#assertCircle(circleId);
    const rows = (await this.#db.query(
      'SELECT module, enabled FROM app.space_modules WHERE circle_id = $1', [circleId],
    )).rows as Array<{ module: string; enabled: boolean }>;
    const byKey = new Map(rows.map((r) => [r.module, r.enabled]));
    return { modules: SPACE_MODULES.map((def) => ({ module: def.key, enabled: byKey.get(def.key) ?? true })) };
  }

  /** Turn modules on or off. Admin only (`group.edit`); unknown keys are refused. */
  async set(m: AuthedMember, circleId: string, states: Array<{ module: unknown; enabled: unknown }>): Promise<{ modules: SpaceModuleState[] }> {
    await this.#assertCircle(circleId);
    await this.#gov.require(m, 'group.edit', circleId);
    for (const s of states) {
      if (!isSpaceModule(s.module)) throw new IdentityError(`Unknown module: ${String(s.module)}`, 400);
    }
    for (const s of states) {
      await this.#db.query(
        `INSERT INTO app.space_modules (circle_id, module, enabled) VALUES ($1, $2, $3)
         ON CONFLICT (circle_id, module) DO UPDATE SET enabled = excluded.enabled, updated_at = now()`,
        [circleId, s.module, s.enabled === true],
      );
    }
    return this.view(m, circleId);
  }
}
