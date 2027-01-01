/**
 * Governance rules on the instance: resolves who may do what (organization
 * rules, overridden per group, inherited by the groups inside), enforces them
 * on the endpoints, and lets people change them within the rules.
 *
 * Fixed guarantees that are not rules (so nobody can be locked out or trapped):
 *   - organization admins can always change rules, except a group's rules about its
 *     own affairs (OWN_AFFAIRS and `rules.edit`, below)
 *   - who is in a group, its admins and its roles are decided from inside it: by its
 *     own admins, or its members if the group's own rule says so; never by being an
 *     organization admin
 *   - anyone may leave a group or step down from a role
 *   - a group keeps at least one admin
 *   - a group is for its members and organization admins (circle-access.ts):
 *     no rule lets anyone else see or do things in it
 * These live in the services that own them; this file only answers "may they".
 */
import {
  ACTION_INFO, GOVERNED_ACTIONS, RuleValidationError, describeRule, evaluateRule, isGovernedAction, resolveRule, validateRule,
  type GovernedAction, type GroupNoun, type RuleCondition, type RuleFacts, type RuleScope, type RuleSource,
} from '@coactos/client-core/governance';
import type { Db } from '../db/sqlite.js';
import type { MembershipRegistry } from '../trust/membership-registry.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import { canAccessCircle, requireCircleAccess } from '../circles/circle-access.js';

/**
 * A group's own affairs: who is in it, who its admins are, and its roles. Whatever
 * the rule says, only people in the group do these.
 */
const OWN_AFFAIRS: ReadonlySet<GovernedAction> = new Set(['group.members', 'group.admins', 'group.formalize', 'role.define', 'role.assign']);

interface CheckOptions {
  /** The caller has established that the member may use this one item, so only the rule is asked. */
  namedOnItem?: boolean;
  /** Not one of the group's own affairs though it goes by the same rule (its directory listing): organization admins may too, by default. */
  orgAdminsToo?: boolean;
}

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
  /** Whether the viewer may set this rule here, and whether they may go back to the inherited one. */
  canSet: boolean;
  canReset: boolean;
}

export interface GovernanceView {
  group: { id: string; name: string } | null;
  /** What to call the group (organization level: any group). */
  noun: GroupNoun;
  canEdit: boolean;
  rules: RuleView[];
  /** Roles a rule here can refer to: organization-wide ones and those of this group and the groups above it. */
  roles: Array<{ id: string; name: string; groupName: string | null }>;
  history: Array<{ at: Date; action: GovernedAction; label: string; actor: string; from: string | null; to: string | null }>;
}

export class GovernanceService {
  readonly #db: Db;
  readonly #registry: MembershipRegistry;

  constructor(deps: { db: Db; registry: MembershipRegistry }) {
    this.#db = deps.db;
    this.#registry = deps.registry;
  }

  // ── checking ────────────────────────────────────────────────────────────

  async can(m: AuthedMember, action: GovernedAction, groupId: string | null, opts: CheckOptions = {}): Promise<boolean> {
    if (!agentMay(m, action, groupId)) return false;
    if (groupId !== null && !opts.namedOnItem && !(await canAccessCircle(this.#db, m, groupId))) return false;
    const [chain, facts] = await Promise.all([this.#chain(groupId), this.#facts(m, groupId)]);
    return allows(action, chain, facts, opts);
  }

  /** Throw 403 with a sentence naming who may, unless the member may do `action` here. */
  async require(m: AuthedMember, action: GovernedAction, groupId: string | null, opts: CheckOptions = {}): Promise<void> {
    if (!agentMay(m, action, groupId)) throw new IdentityError(`Not allowed: “${ACTION_INFO[action].label}” is not something an AI agent may do here.`, 403);
    if (groupId !== null && !opts.namedOnItem) await requireCircleAccess(this.#db, m, groupId);
    const [chain, facts] = await Promise.all([this.#chain(groupId), this.#facts(m, groupId)]);
    if (allows(action, chain, facts, opts)) return;
    const { condition } = resolveRule(action, chain);
    const noun = await this.#noun(groupId);
    const label = lowerFirst(ACTION_INFO[action].label, noun);
    if (groupId !== null && !opts.orgAdminsToo && OWN_AFFAIRS.has(action) && evaluateRule(condition, facts)) {
      throw new IdentityError(
        `Not allowed: “${label}” is for this ${noun}’s own admins, or for its members if its own rules say so. Being an organization admin is not enough.`, 403,
      );
    }
    const who = lowerFirst(describeRule(condition, await this.#roleNamer(), noun), noun);
    throw new IdentityError(`Not allowed: here, “${label}” is for ${who}.`, 403);
  }

  /** Everything the member may do in this scope, for showing the right buttons. */
  async permissions(m: AuthedMember, groupId: string | null): Promise<Permissions> {
    const [chain, facts] = await Promise.all([this.#chain(groupId), this.#facts(m, groupId)]);
    const open = groupId === null || await canAccessCircle(this.#db, m, groupId);
    const out = {} as Permissions;
    for (const { action } of GOVERNED_ACTIONS) out[action] = open && agentMay(m, action, groupId) && allows(action, chain, facts);
    if (m.isOrgAdmin) out['rules.edit'] = true;
    return out;
  }

  // ── viewing and changing ────────────────────────────────────────────────

  async view(m: AuthedMember, groupId: string | null): Promise<GovernanceView> {
    if (groupId !== null) await requireCircleAccess(this.#db, m, groupId);
    const chain = await this.#chain(groupId);
    const facts = await this.#facts(m, groupId);
    const roleName = await this.#roleNamer();
    const noun = await this.#noun(groupId);
    const here = chain[0];
    const canEdit = m.isOrgAdmin || allows('rules.edit', chain, facts);
    const rules = GOVERNED_ACTIONS.map((info): RuleView => {
      const { condition, source } = resolveRule(info.action, chain);
      return {
        action: info.action,
        label: info.label,
        description: info.description,
        orgOnly: info.orgOnly,
        inGroup: info.inGroup,
        condition,
        summary: describeRule(condition, roleName, noun),
        source,
        setHere: !(groupId !== null && info.orgOnly) && Boolean(here.rules[info.action]),
        allowedForYou: allows(info.action, chain, facts),
        canSet: maySet(info.action, chain, facts, false),
        canReset: maySet(info.action, chain, facts, true),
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
      noun,
      canEdit,
      rules,
      roles: roles.rows.map((r) => ({ id: r.id, name: r.name, groupName: r.group_name })),
      history: history.rows.map((h: { at: Date; action: string; old_condition: RuleCondition | null; new_condition: RuleCondition | null; actor: string }) => ({
        at: h.at,
        action: h.action as GovernedAction,
        label: isGovernedAction(h.action) ? ACTION_INFO[h.action].label : h.action,
        actor: h.actor,
        from: h.old_condition ? describeRule(h.old_condition, roleName, noun) : null,
        to: h.new_condition ? describeRule(h.new_condition, roleName, noun) : null,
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
    if (!m.isOrgAdmin && groupId !== null) await requireCircleAccess(this.#db, m, groupId);
    if (!maySet(action, chain, await this.#facts(m, groupId), input === null || input === undefined)) {
      if (!m.isOrgAdmin) await this.require(m, 'rules.edit', groupId);
      throw new IdentityError(`Not allowed: this rule is about the ${await this.#noun(groupId)}’s own members, admins or roles, so only people in it can change it. Being an organization admin is not enough.`, 403);
    }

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

  /**
   * Whether the member may change what decides who gets in, beyond these rules (a
   * Space's join policy): someone in the group whom its rules let change rules.
   */
  async requireMayChangeEntry(m: AuthedMember, groupId: string): Promise<void> {
    await this.require(m, 'rules.edit', groupId);
    if (fromInside('rules.edit', await this.#chain(groupId), await this.#facts(m, groupId))) return;
    throw new IdentityError(`Not allowed: how people join is up to the ${await this.#noun(groupId)}’s own admins. Being an organization admin is not enough.`, 403);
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
    // An AI agent counts as a member only inside the role it is acting in (see agentMay), and never as an admin.
    if (m.agent) {
      // In a role for the whole organization it counts as inside there, or it could not even propose. Only an
      // organization admin gives such a role, and AGENT_MAY keeps it to proposing, raising tensions and reading.
      const here = m.actingAs?.circleId === groupId;
      return { verifiedMember: here, groupMember: here, groupAdmin: false, orgAdmin: false, roleIds: new Set(here ? [m.actingAs!.roleId] : []) };
    }
    const [cm, roles] = await Promise.all([
      groupId === null ? null : this.#db.query('SELECT cm.is_admin, c.formality FROM app.circle_members cm JOIN app.circles c ON c.id = cm.circle_id WHERE cm.circle_id = $1 AND cm.identity_uuid = $2', [groupId, m.identityUuid]),
      this.#db.query(
        `SELECT a.role_id FROM app.role_assignments a JOIN app.roles r ON r.id = a.role_id
          WHERE a.identity_uuid = $1 AND a.status = 'accepted' AND r.archived_at IS NULL`, [m.identityUuid],
      ),
    ]);
    // In a formal group the membership credential decides, as it does for the organization.
    const row = cm?.rows[0];
    const held = row?.formality === 'formal' ? await this.#registry.standing(m.identityUuid, groupId) : row && { admin: Boolean(row.is_admin) };
    return {
      verifiedMember: true, // everyone who can sign in was verified when they joined
      groupMember: Boolean(held),
      groupAdmin: Boolean(held?.admin),
      orgAdmin: m.isOrgAdmin,
      roleIds: new Set(roles.rows.map((r) => r.role_id as string)),
    };
  }

  async #noun(groupId: string | null): Promise<GroupNoun> {
    if (groupId === null) return 'Space';
    const c = (await this.#db.query('SELECT kind, parent_circle_id FROM app.circles WHERE id = $1', [groupId])).rows[0];
    return !c?.parent_circle_id ? 'Space' : c.kind === 'team' ? 'team' : 'project';
  }

  async #roleNamer(): Promise<(id: string) => string> {
    const r = await this.#db.query('SELECT id, name FROM app.roles');
    const names = new Map(r.rows.map((x) => [x.id as string, x.name as string]));
    return (id) => names.get(id) ?? 'a role that no longer exists';
  }
}

/**
 * The only governed acts open to an AI agent, and only in the group of the role it is acting in. Of finances it can only read.
 * The group's own rule for them still has to allow it. Everything else is refused whatever the rules say.
 */
const AGENT_MAY: ReadonlySet<GovernedAction> = new Set(['content.share', 'decision.start', 'tension.raise', 'finance.view']);
const agentMay = (m: AuthedMember, action: GovernedAction, groupId: string | null) =>
  !m.agent || (AGENT_MAY.has(action) && m.actingAs !== undefined && m.actingAs.circleId === groupId);

/** Whether the member may do this by belonging to the group: as its admin, or as a member its own rules (not the organization's) allow. */
function fromInside(action: GovernedAction, chain: readonly RuleScope[], facts: RuleFacts): boolean {
  const { condition, source } = resolveRule(action, chain);
  if (!evaluateRule(condition, facts)) return false;
  return facts.groupAdmin || (facts.groupMember && source.kind === 'group');
}

function allows(action: GovernedAction, chain: readonly RuleScope[], facts: RuleFacts, opts: CheckOptions = {}): boolean {
  const { condition, source } = resolveRule(action, chain);
  if (chain[0].groupId !== null && OWN_AFFAIRS.has(action)) {
    if (!opts.orgAdminsToo) return fromInside(action, chain, facts);
    if (facts.orgAdmin && source.kind === 'default') return true;
  }
  return evaluateRule(condition, facts);
}

/**
 * Who may set a rule here. For a group, the rules about its own affairs, and the
 * rule about who changes rules, are not open to organization admins from outside:
 * they could give themselves what those rules keep from them. Its own admins can
 * always change the former, so a rule nobody satisfies can be put right; an outside
 * organization admin can still put `rules.edit` back to the inherited rule.
 */
function maySet(action: GovernedAction, chain: readonly RuleScope[], facts: RuleFacts, reset: boolean): boolean {
  const mayEdit = facts.orgAdmin || evaluateRule(resolveRule('rules.edit', chain).condition, facts);
  if (chain[0].groupId === null) return mayEdit;
  if (OWN_AFFAIRS.has(action) && !ACTION_INFO[action].orgOnly) return facts.groupAdmin || fromInside('rules.edit', chain, facts);
  if (action === 'rules.edit') return (facts.groupAdmin && mayEdit) || fromInside('rules.edit', chain, facts) || (facts.orgAdmin && reset);
  return mayEdit;
}

/** Lower-case the first letter for use inside a sentence, keeping “Space” as it is. */
const lowerFirst = (s: string, noun: GroupNoun) => (noun === 'Space' && s.startsWith('Space') ? s : s.charAt(0).toLowerCase() + s.slice(1));
