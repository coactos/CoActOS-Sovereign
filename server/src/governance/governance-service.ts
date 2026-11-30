/**
 * Governance rules on the instance: resolves who may do what (organization
 * rules, overridden per group, inherited by the groups inside), enforces them
 * on the endpoints, and lets people change them within the rules.
 *
 * Fixed guarantees that are not rules (so nobody can be locked out or trapped):
 *   - organization admins can always change rules
 *   - anyone may leave a group or step down from a role
 *   - a group keeps at least one admin
 * These live in the services that own them; this file only answers "may they".
 */
import {
  ACTION_INFO, GOVERNED_ACTIONS, RuleValidationError, describeRule, evaluateRule, isGovernedAction, resolveRule, validateRule,
  type GovernedAction, type RuleCondition, type RuleFacts, type RuleScope, type RuleSource,
} from '@coactos/client-core/governance';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';

export type Permissions = Record<GovernedAction, boolean>;

export interface RuleView {
  action: GovernedAction;
  label: string;
  description: string;
  orgOnly: boolean;
  inGroup: boolean;
  condition: RuleCondition;
  summary: string;
  source: RuleSource;
  /** This scope sets the rule itself (rather than inheriting it). */
  setHere: boolean;
  /** Whether the viewer may do this here. */
  allowedForYou: boolean;
}

export interface GovernanceView {
  group: { id: string; name: string } | null;
  canEdit: boolean;
  rules: RuleView[];
  /** Roles a rule here can refer to: organization-wide ones and those of this group and the groups above it. */
  roles: Array<{ id: string; name: string; groupName: string | null }>;
  history: Array<{ at: Date; action: GovernedAction; label: string; actor: string; from: string | null; to: string | null }>;
}

export class GovernanceService {
  readonly #db: Db;

  constructor(deps: { db: Db }) {
    this.#db = deps.db;
  }

  // ── checking ────────────────────────────────────────────────────────────

  async can(m: AuthedMember, action: GovernedAction, groupId: string | null): Promise<boolean> {
    const [chain, facts] = await Promise.all([this.#chain(groupId), this.#facts(m, groupId)]);
    return evaluateRule(resolveRule(action, chain).condition, facts);
  }

  /** Throw 403 with a sentence naming who may, unless the member may do `action` here. */
  async require(m: AuthedMember, action: GovernedAction, groupId: string | null): Promise<void> {
    const [chain, facts] = await Promise.all([this.#chain(groupId), this.#facts(m, groupId)]);
    const { condition } = resolveRule(action, chain);
    if (evaluateRule(condition, facts)) return;
    const who = describeRule(condition, await this.#roleNamer()).toLowerCase();
    throw new IdentityError(`Not allowed: here, “${ACTION_INFO[action].label.toLowerCase()}” is for ${who}.`, 403);
  }

  /** Everything the member may do in this scope, for showing the right buttons. */
  async permissions(m: AuthedMember, groupId: string | null): Promise<Permissions> {
    const [chain, facts] = await Promise.all([this.#chain(groupId), this.#facts(m, groupId)]);
    const out = {} as Permissions;
    for (const { action } of GOVERNED_ACTIONS) out[action] = evaluateRule(resolveRule(action, chain).condition, facts);
    if (m.isOrgAdmin) out['rules.edit'] = true;
    return out;
  }

  // ── viewing and changing ────────────────────────────────────────────────

  async view(m: AuthedMember, groupId: string | null): Promise<GovernanceView> {
    const chain = await this.#chain(groupId);
    const facts = await this.#facts(m, groupId);
    const roleName = await this.#roleNamer();
    const here = chain[0];
    const rules = GOVERNED_ACTIONS.map((info): RuleView => {
      const { condition, source } = resolveRule(info.action, chain);
      return {
        action: info.action,
        label: info.label,
        description: info.description,
        orgOnly: info.orgOnly,
        inGroup: info.inGroup,
        condition,
        summary: describeRule(condition, roleName),
        source,
        setHere: !(groupId !== null && info.orgOnly) && Boolean(here.rules[info.action]),
        allowedForYou: evaluateRule(condition, facts),
      };
    });
    const groupIds = chain.flatMap((s) => (s.groupId ? [s.groupId] : []));
    const roles = await this.#db.query(
      `SELECT r.id, r.name, c.name AS group_name FROM app.roles r LEFT JOIN app.circles c ON c.id = r.circle_id
        WHERE r.archived_at IS NULL AND (r.circle_id IS NULL OR r.circle_id = ANY($1))
        ORDER BY c.name NULLS FIRST, lower(r.name)`, [groupIds],
    );
    const history = await this.#db.query(
      `SELECT g.at, g.action, g.old_condition, g.new_condition, m.display_name AS actor
         FROM app.governance_changes g JOIN app.members m ON m.identity_uuid = g.actor
        WHERE g.circle_id IS NOT DISTINCT FROM $1 ORDER BY g.at DESC, g.id DESC LIMIT 30`, [groupId],
    );
    return {
      group: here.groupId ? { id: here.groupId, name: here.groupName ?? '' } : null,
      canEdit: m.isOrgAdmin || evaluateRule(resolveRule('rules.edit', chain).condition, facts),
      rules,
      roles: roles.rows.map((r) => ({ id: r.id, name: r.name, groupName: r.group_name })),
      history: history.rows.map((h: { at: Date; action: string; old_condition: RuleCondition | null; new_condition: RuleCondition | null; actor: string }) => ({
        at: h.at,
        action: h.action as GovernedAction,
        label: isGovernedAction(h.action) ? ACTION_INFO[h.action].label : h.action,
        actor: h.actor,
        from: h.old_condition ? describeRule(h.old_condition, roleName) : null,
        to: h.new_condition ? describeRule(h.new_condition, roleName) : null,
      })),
    };
  }

  /** Set this scope's rule for `action`, or (condition null) go back to the inherited rule. */
  async setRule(m: AuthedMember, groupId: string | null, action: unknown, input: unknown): Promise<GovernanceView> {
    if (!isGovernedAction(action)) throw new IdentityError('Unknown action.', 404);
    if (groupId !== null && ACTION_INFO[action].orgOnly) {
      throw new IdentityError(`“${ACTION_INFO[action].label}” is set by the organization, not by each group.`, 409);
    }
    const chain = await this.#chain(groupId);
    if (!m.isOrgAdmin) await this.require(m, 'rules.edit', groupId);

    let condition: RuleCondition | null = null;
    if (input !== null && input !== undefined) {
      let roleIds: string[];
      try {
        ({ condition, roleIds } = validateRule(input));
      } catch (err) {
        if (err instanceof RuleValidationError) throw new IdentityError(err.message);
        throw err;
      }
      if (!ACTION_INFO[action].inGroup && /"actor_is_group_/.test(JSON.stringify(condition))) {
        throw new IdentityError(`“${ACTION_INFO[action].label}” doesn’t happen in a group, so it can’t depend on group membership.`);
      }
      if (roleIds.length) {
        const found = await this.#db.query('SELECT id FROM app.roles WHERE id = ANY($1) AND archived_at IS NULL', [roleIds]);
        if (found.rowCount !== roleIds.length) throw new IdentityError('That rule refers to a role that does not exist or is archived.');
      }
    }

    const old = chain[0].rules[action] ?? null;
    if (JSON.stringify(old) === JSON.stringify(condition)) return this.view(m, groupId);
    const client = await this.#db.connect();
    try {
      await client.query('BEGIN');
      await client.query('DELETE FROM app.governance_rules WHERE circle_id IS NOT DISTINCT FROM $1 AND action = $2', [groupId, action]);
      if (condition) {
        await client.query('INSERT INTO app.governance_rules (circle_id, action, condition, updated_by) VALUES ($1, $2, $3, $4)',
          [groupId, action, JSON.stringify(condition), m.identityUuid]);
      }
      await client.query(
        'INSERT INTO app.governance_changes (circle_id, action, old_condition, new_condition, actor) VALUES ($1, $2, $3, $4, $5)',
        [groupId, action, old && JSON.stringify(old), condition && JSON.stringify(condition), m.identityUuid],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    return this.view(m, groupId);
  }

  // ── helpers ─────────────────────────────────────────────────────────────

  /** The rule scopes for a group, nearest first, ending with the organization. */
  async #chain(groupId: string | null): Promise<RuleScope[]> {
    const groups = groupId === null ? [] : (await this.#db.query(
      `WITH RECURSIVE up AS (
         SELECT id, name, parent_circle_id, 0 AS depth FROM app.circles WHERE id = $1
         UNION ALL
         SELECT c.id, c.name, c.parent_circle_id, up.depth + 1 FROM app.circles c JOIN up ON c.id = up.parent_circle_id WHERE up.depth < 50
       ) SELECT id, name FROM up ORDER BY depth`, [groupId],
    )).rows as Array<{ id: string; name: string }>;
    if (groupId !== null && !groups.length) throw new IdentityError('No such group.', 404);
    const rows = (await this.#db.query(
      'SELECT circle_id, action, condition FROM app.governance_rules WHERE circle_id IS NULL OR circle_id = ANY($1)', [groups.map((g) => g.id)],
    )).rows as Array<{ circle_id: string | null; action: string; condition: RuleCondition }>;
    const rulesFor = (id: string | null) => Object.fromEntries(
      rows.filter((r) => r.circle_id === id && isGovernedAction(r.action)).map((r) => [r.action, r.condition]),
    );
    return [
      ...groups.map((g) => ({ groupId: g.id, groupName: g.name, rules: rulesFor(g.id) })),
      { groupId: null, rules: rulesFor(null) },
    ];
  }

  async #facts(m: AuthedMember, groupId: string | null): Promise<RuleFacts> {
    const [cm, roles] = await Promise.all([
      groupId === null ? null : this.#db.query('SELECT is_admin FROM app.circle_members WHERE circle_id = $1 AND identity_uuid = $2', [groupId, m.identityUuid]),
      this.#db.query(
        `SELECT a.role_id FROM app.role_assignments a JOIN app.roles r ON r.id = a.role_id
          WHERE a.identity_uuid = $1 AND a.status = 'accepted' AND r.archived_at IS NULL`, [m.identityUuid],
      ),
    ]);
    return {
      verifiedMember: true, // everyone who can sign in was verified when they joined
      groupMember: Boolean(cm?.rowCount),
      groupAdmin: Boolean(cm?.rows[0]?.is_admin),
      orgAdmin: m.isOrgAdmin,
      roleIds: new Set(roles.rows.map((r) => r.role_id as string)),
    };
  }

  async #roleNamer(): Promise<(id: string) => string> {
    const r = await this.#db.query('SELECT id, name FROM app.roles');
    const names = new Map(r.rows.map((x) => [x.id as string, x.name as string]));
    return (id) => names.get(id) ?? 'a role that no longer exists';
  }
}
