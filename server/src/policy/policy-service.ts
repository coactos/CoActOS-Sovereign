/**
 * A community's **policy** on this instance: read a Space's rules, and set one.
 *
 * The stack separates the two halves (docs/plan.md §14):
 *   - the rule **definition** is a catalog row — `trust_task_templates`, family
 *     `'rule'` — whose `template` column holds the rule body as JSON, evaluated at
 *     decision time by the stack's engine. Those definitions ship with the stack;
 *   - the per-community **application** is a `community_policy_bindings` row: which
 *     rules apply here, with which `params` (e.g. `min_approvals`), and the approval
 *     scope for changing each.
 *
 * So this service reads through the stack's own resolver (`resolveCommunityRules`)
 * rather than re-implementing policy, and writes the application half — refusing a
 * rule type that this node's catalog does not define, because the stack ignores a
 * dangling binding *silently* (fail-closed), which would look like "the rule didn't
 * apply" instead of "the rule was never defined".
 */
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import { generateUuid } from '@p2p-trust-stack/core/db/uuid-helpers.js';
import { resolveCommunityClaimTypes, resolveCommunityRules } from '@p2p-trust-stack/core/services/policy-bindings.js';
import type { Db } from '../db/sqlite.js';
import type { TrustDb } from '../trust/trust-db.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { GovernanceService } from '../governance/governance-service.js';

export interface PolicyBindingView {
  ruleType: string;
  enabled: boolean;
  params: Record<string, unknown> | null;
  /** Who must approve a change to this binding: 'admins' | 'members' | 'all_members' | null. */
  changeApproval: string | null;
}

export interface CommunityPolicyView {
  did: string;
  communityUuid: string;
  name: string;
  /** The rules that currently apply here, as the stack's engine resolves them. */
  rules: Array<{ id: string; when?: unknown; require?: unknown; decision: unknown }>;
  /** Parameter facts the rules resolve against (a binding's `params`, e.g. `min_approvals`). */
  facts: Record<string, unknown>;
  /** The applications recorded on this node. */
  bindings: PolicyBindingView[];
  /** Claim types this community may issue, from its claim-type bindings. */
  claimTypes: string[];
  /** Rule types this node's catalog defines — the only ones a binding may name. */
  catalog: string[];
}

export interface SetPolicyBindingInput {
  ruleType: string;
  enabled?: boolean;
  params?: Record<string, unknown> | null;
  /** Scope the permission check at (a Space/circle), or null for the organization. */
  circleId?: string | null;
}

function parseParams(json: string | null): Record<string, unknown> | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

export class PolicyService {
  readonly #db: Db;
  readonly #trust: TrustDb;
  readonly #gov: GovernanceService;

  constructor(deps: { db: Db; trust: TrustDb; governance: GovernanceService }) {
    this.#db = deps.db;
    this.#trust = deps.trust;
    this.#gov = deps.governance;
  }

  /** Resolve a community that lives in this instance's trust DB. */
  async #community(did: string) {
    if (!did.trim()) throw new IdentityError('A community DID is required.');
    const identity = await identitiesRepo.findByRealDid(this.#trust.ds, did.trim());
    if (!identity) throw new IdentityError('No such community on this instance.', 404);
    return identity;
  }

  /** A Space's rules as the stack resolves them, plus what this node has recorded. */
  async view(did: string): Promise<CommunityPolicyView> {
    const community = await this.#community(did);
    const [resolved, claimTypes, rows, catalog] = await Promise.all([
      resolveCommunityRules(this.#trust.ds, community.uuid),
      resolveCommunityClaimTypes(this.#trust.ds, community.uuid),
      this.#trust.ds.all<{ rule_type: string; enabled: number; params: string | null; change_approval: string | null }>(
        `SELECT rule_type, enabled, params, change_approval FROM community_policy_bindings
          WHERE community_identity_uuid = ? ORDER BY rule_type`,
        community.uuid,
      ),
      this.#trust.ds.all<{ type: string }>(
        "SELECT type FROM trust_task_templates WHERE family = 'rule' ORDER BY type",
      ),
    ]);
    return {
      did: community.did ?? did,
      communityUuid: community.uuid,
      name: community.name ?? '',
      rules: resolved.rules.map((r) => ({ id: r.id, when: r.when, require: r.require, decision: r.decision })),
      facts: resolved.facts,
      bindings: rows.map((r) => ({
        ruleType: r.rule_type,
        enabled: r.enabled === 1,
        params: parseParams(r.params),
        changeApproval: r.change_approval,
      })),
      claimTypes,
      catalog: catalog.map((c) => c.type),
    };
  }

  /**
   * Set (or disable) one binding for a community.
   *
   * Governed by the instance's own `rules.edit` action (D-12/D-16: changing the rules
   * is a governed act), and refused outright when the rule type is not in this node's
   * catalog. A disabled binding contributes nothing — that is how a rule is turned
   * off without erasing the record of it.
   */
  async setBinding(m: AuthedMember, did: string, input: SetPolicyBindingInput): Promise<CommunityPolicyView> {
    const community = await this.#community(did);
    const ruleType = String(input.ruleType ?? '').trim();
    if (!ruleType) throw new IdentityError('A rule type is required.');
    const circleId = input.circleId ?? null;
    await this.#gov.require(m, 'rules.edit', circleId);

    // A claim-type binding is suffixed `#<claimType>` so the UNIQUE(community,
    // rule_type) key can hold one row per type; the catalog lookup uses the base type.
    const base = ruleType.split('#')[0];
    const known = await this.#trust.ds.get<{ type: string }>(
      "SELECT type FROM trust_task_templates WHERE family = 'rule' AND type = ?", base,
    );
    if (!known) {
      throw new IdentityError(
        `“${base}” is not in this instance's rule catalog, and the stack ignores a rule it cannot find `
        + '(fail-closed) — so binding it would look like the rule simply did not apply. '
        + 'Add the rule to the catalog first (docs/plan.md §14).',
        409,
      );
    }

    const enabled = input.enabled !== false;
    const params = input.params ? JSON.stringify(input.params) : null;
    await this.#trust.ds.run(
      `INSERT INTO community_policy_bindings (uuid, community_identity_uuid, rule_type, enabled, params, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (community_identity_uuid, rule_type)
         DO UPDATE SET enabled = excluded.enabled, params = excluded.params, updated_at = excluded.updated_at`,
      generateUuid(), community.uuid, ruleType, enabled ? 1 : 0, params, Math.floor(Date.now() / 1000),
    );

    // The Space's own history, so a rule change is visible where the Space lives.
    if (circleId) {
      await this.#db.query(
        `INSERT INTO app.circle_events (circle_id, actor, kind, detail) VALUES ($1, $2, 'policy_changed', $3)`,
        [circleId, m.identityUuid, JSON.stringify({ ruleType, enabled, params: input.params ?? null })],
      );
    }
    return this.view(did);
  }
}
