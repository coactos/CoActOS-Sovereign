/**
 * Governance rules: who may do what in the organization and in each group.
 *
 * App-layer rules (plan §6). Conditions use the same tree shape as the trust
 * stack's `JsonPolicyEngine` (`src/services/policy-engine.ts`): `all` / `any`
 * / `not` over leaf facts about the person acting. Rules are set for the
 * organization and may be overridden per group; a group's rule applies to
 * that group and the groups inside it unless they set their own.
 *
 * Pure and portable: the instance enforces rules with it, and the app uses it
 * to describe them in plain words.
 */

/** A condition tree. Each node has exactly one key. */
export interface RuleCondition {
  all?: RuleCondition[];
  any?: RuleCondition[];
  not?: RuleCondition;
  /** Any verified member of the organization (everyone who can sign in). */
  actor_is_verified_member?: true;
  actor_is_group_member?: true;
  actor_is_group_admin?: true;
  actor_is_org_admin?: true;
  /** Holds (has accepted) the role with this id. */
  actor_holds_role?: string;
}

/** What is known about the person acting, relative to the group in question. */
export interface RuleFacts {
  verifiedMember: boolean;
  groupMember: boolean;
  groupAdmin: boolean;
  orgAdmin: boolean;
  roleIds: ReadonlySet<string>;
}

export type GovernedAction =
  | 'org.invite'
  | 'group.create'
  | 'group.edit'
  | 'group.members'
  | 'group.admins'
  | 'group.formalize'
  | 'role.define'
  | 'role.assign'
  | 'decision.start'
  | 'vote.start'
  | 'tension.raise'
  | 'agreement.manage'
  | 'meeting.schedule'
  | 'purpose.edit'
  | 'ai.assist'
  | 'rules.edit'
  | 'finance.view'
  | 'finance.enter'
  | 'finance.revenue'
  | 'finance.manage';

export interface ActionInfo {
  action: GovernedAction;
  label: string;
  description: string;
  /** Only the organization sets this rule; groups cannot override it. */
  orgOnly: boolean;
  /** Whether it happens in a group, so group facts (member, admin) mean something. */
  inGroup: boolean;
}

export const GOVERNED_ACTIONS: readonly ActionInfo[] = [
  { action: 'org.invite', label: 'Invite people', description: 'Create invitations to join the organization.', orgOnly: true, inGroup: false },
  { action: 'group.create', label: 'Start a team or project', description: 'Create a new group (inside a group: a group within it).', orgOnly: false, inGroup: true },
  { action: 'group.edit', label: 'Edit or archive a group', description: 'Change a group’s name, purpose, status and dates, or archive it.', orgOnly: false, inGroup: true },
  { action: 'group.members', label: 'Add and remove members', description: 'Add people to a group or remove them. Anyone may leave on their own.', orgOnly: false, inGroup: true },
  { action: 'group.admins', label: 'Choose group admins', description: 'Make members admins of a group, or stop them being admins.', orgOnly: false, inGroup: true },
  { action: 'group.formalize', label: 'Make a group formal', description: 'Turn a group into its own verified community. Signed on the phone.', orgOnly: true, inGroup: true },
  { action: 'role.define', label: 'Define roles', description: 'Create, edit and archive roles.', orgOnly: false, inGroup: true },
  { action: 'role.assign', label: 'Assign roles', description: 'Offer roles to people, end others’ roles, and answer requests for a role.', orgOnly: false, inGroup: true },
  { action: 'decision.start', label: 'Start a decision', description: 'Propose something and open a decision process (consent, advice, …).', orgOnly: false, inGroup: true },
  { action: 'vote.start', label: 'Start a quick vote', description: 'Open a quick vote (yes/no, choice, ranking).', orgOnly: false, inGroup: true },
  { action: 'tension.raise', label: 'Raise a tension', description: 'Name a gap between how things are and how they could be.', orgOnly: false, inGroup: true },
  { action: 'agreement.manage', label: 'Manage agreements', description: 'Draft, publish, revise and retire agreements (charters, norms, codes of conduct).', orgOnly: false, inGroup: true },
  { action: 'meeting.schedule', label: 'Schedule meetings', description: 'Schedule governance and other meetings, and run them.', orgOnly: false, inGroup: true },
  { action: 'purpose.edit', label: 'Change the purpose', description: 'Change the organization’s mission, vision and values (each change is kept in its history).', orgOnly: true, inGroup: false },
  { action: 'ai.assist', label: 'Use the AI assistant', description: 'Ask the AI assistant to review proposals and discussions (when an AI provider is set up).', orgOnly: false, inGroup: true },
  { action: 'rules.edit', label: 'Change these rules', description: 'Change who may do each of these things. Organization admins always can.', orgOnly: false, inGroup: true },
  { action: 'finance.view', label: 'See finances', description: 'See the organization’s revenues, expenses, balances and budgets.', orgOnly: false, inGroup: true },
  { action: 'finance.enter', label: 'Log expenses and balances', description: 'Record expenses and the bank balance.', orgOnly: false, inGroup: true },
  { action: 'finance.revenue', label: 'Log revenue', description: 'Record money coming in.', orgOnly: false, inGroup: true },
  { action: 'finance.manage', label: 'Manage budgets', description: 'Create, change and close budget allocations.', orgOnly: false, inGroup: true },
];

export const ACTION_INFO: Readonly<Record<GovernedAction, ActionInfo>> =
  Object.fromEntries(GOVERNED_ACTIONS.map((a) => [a.action, a])) as Record<GovernedAction, ActionInfo>;

export const isGovernedAction = (a: unknown): a is GovernedAction => typeof a === 'string' && a in ACTION_INFO;

const ADMINS: RuleCondition = { any: [{ actor_is_group_admin: true }, { actor_is_org_admin: true }] };
/** Group admins may act anywhere; ordinary members may act inside their group. */
const MEMBERS: RuleCondition = { any: [{ actor_is_group_member: true }, { actor_is_org_admin: true }] };

/**
 * Built-in defaults: the permissions CoActOS-Sovereign had before rules were
 * configurable. Group facts are false at organization level, so "group admins
 * or organization admins" means organization admins for org-wide things.
 */
export const DEFAULT_RULES: Readonly<Record<GovernedAction, RuleCondition>> = {
  'org.invite': { actor_is_org_admin: true },
  'group.create': { actor_is_verified_member: true },
  'group.edit': ADMINS,
  'group.members': ADMINS,
  'group.admins': ADMINS,
  'group.formalize': { all: [{ actor_is_group_admin: true }, { actor_is_org_admin: true }] },
  'role.define': ADMINS,
  'role.assign': ADMINS,
  'decision.start': { actor_is_verified_member: true },
  'vote.start': { actor_is_verified_member: true },
  'tension.raise': { actor_is_verified_member: true },
  'agreement.manage': ADMINS,
  'meeting.schedule': { actor_is_verified_member: true },
  'purpose.edit': { actor_is_org_admin: true },
  'ai.assist': { actor_is_verified_member: true },
  'rules.edit': ADMINS,
  'finance.view': { actor_is_verified_member: true },
  'finance.enter': MEMBERS,
  'finance.revenue': ADMINS,
  'finance.manage': MEMBERS,
};

// ── evaluation ─────────────────────────────────────────────────────────────

export function evaluateRule(c: RuleCondition, f: RuleFacts): boolean {
  if (c.all) return c.all.every((x) => evaluateRule(x, f));
  if (c.any) return c.any.some((x) => evaluateRule(x, f));
  if (c.not) return !evaluateRule(c.not, f);
  if (c.actor_is_verified_member) return f.verifiedMember;
  if (c.actor_is_group_member) return f.groupMember;
  if (c.actor_is_group_admin) return f.groupAdmin;
  if (c.actor_is_org_admin) return f.orgAdmin;
  if (c.actor_holds_role !== undefined) return f.roleIds.has(c.actor_holds_role);
  return false;
}

/** One level of the rule hierarchy: a group (nearest first) or the org (`groupId: null`). */
export interface RuleScope {
  groupId: string | null;
  groupName?: string;
  rules: Partial<Record<GovernedAction, RuleCondition>>;
}

export type RuleSource =
  | { kind: 'default' }
  | { kind: 'org' }
  | { kind: 'group'; groupId: string; groupName?: string };

/**
 * The rule in force: the nearest scope that sets it (groups skipped for
 * organization-only actions), else the built-in default.
 */
export function resolveRule(action: GovernedAction, chain: readonly RuleScope[]): { condition: RuleCondition; source: RuleSource } {
  for (const s of chain) {
    if (s.groupId !== null && ACTION_INFO[action].orgOnly) continue;
    const c = s.rules[action];
    if (c) {
      return {
        condition: c,
        source: s.groupId === null ? { kind: 'org' } : { kind: 'group', groupId: s.groupId, ...(s.groupName ? { groupName: s.groupName } : {}) },
      };
    }
  }
  return { condition: DEFAULT_RULES[action], source: { kind: 'default' } };
}

// ── validation ─────────────────────────────────────────────────────────────

const LEAVES = ['actor_is_verified_member', 'actor_is_group_member', 'actor_is_group_admin', 'actor_is_org_admin'] as const;
const MAX_DEPTH = 6;
const MAX_NODES = 60;

export class RuleValidationError extends Error {}

/** Check an untrusted condition and return a clean copy. Role ids are returned for the caller to check. */
export function validateRule(input: unknown): { condition: RuleCondition; roleIds: string[] } {
  let nodes = 0;
  const roleIds: string[] = [];
  const walk = (v: unknown, depth: number): RuleCondition => {
    if (++nodes > MAX_NODES) throw new RuleValidationError('That rule is too large.');
    if (depth > MAX_DEPTH) throw new RuleValidationError('That rule is nested too deeply.');
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new RuleValidationError('Each part of a rule must be an object.');
    const keys = Object.keys(v);
    if (keys.length !== 1) throw new RuleValidationError('Each part of a rule must have exactly one condition.');
    const [k] = keys;
    const val = (v as Record<string, unknown>)[k];
    if (k === 'all' || k === 'any') {
      if (!Array.isArray(val) || val.length === 0) throw new RuleValidationError(`"${k}" needs at least one condition.`);
      return { [k]: val.map((x) => walk(x, depth + 1)) };
    }
    if (k === 'not') return { not: walk(val, depth + 1) };
    if ((LEAVES as readonly string[]).includes(k)) {
      if (val !== true) throw new RuleValidationError(`"${k}" must be true.`);
      return { [k]: true };
    }
    if (k === 'actor_holds_role') {
      if (typeof val !== 'string' || !val || val.length > 64) throw new RuleValidationError('actor_holds_role must be a role id.');
      roleIds.push(val);
      return { actor_holds_role: val };
    }
    throw new RuleValidationError(`Unknown condition "${k}".`);
  };
  return { condition: walk(input, 0), roleIds: [...new Set(roleIds)] };
}

// ── plain words ────────────────────────────────────────────────────────────

const LEAF_WORDS: Record<(typeof LEAVES)[number], string> = {
  actor_is_verified_member: 'any member of the organization',
  actor_is_group_member: 'members of the group',
  actor_is_group_admin: 'group admins',
  actor_is_org_admin: 'organization admins',
};

/** "Group admins or organization admins", "holders of Treasurer", … */
export function describeRule(c: RuleCondition, roleName: (id: string) => string = (id) => `role ${id}`): string {
  const words = (x: RuleCondition, top: boolean): string => {
    if (x.any) return joinWords(x.any.map((y) => words(y, false)), 'or', top);
    if (x.all) {
      const parts = x.all.map((y) => words(y, false));
      const s = parts.join(' who are also ');
      return top || parts.length === 1 ? s : `(${s})`;
    }
    if (x.not) return `anyone except ${words(x.not, false)}`;
    if (x.actor_holds_role !== undefined) return `holders of ${roleName(x.actor_holds_role)}`;
    for (const k of LEAVES) if (x[k]) return LEAF_WORDS[k];
    return 'nobody';
  };
  const s = words(c, true);
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function joinWords(parts: string[], word: string, top: boolean): string {
  const s = parts.length <= 2 ? parts.join(` ${word} `) : `${parts.slice(0, -1).join(', ')} ${word} ${parts[parts.length - 1]}`;
  return top || parts.length === 1 ? s : `(${s})`;
}

// ── the simple form the app's editor offers ────────────────────────────────

/** A rule as a flat list of who qualifies, joined by "any of" or "all of". */
export interface SimpleRule {
  mode: 'any' | 'all';
  verifiedMember: boolean;
  groupMember: boolean;
  groupAdmin: boolean;
  orgAdmin: boolean;
  roleIds: string[];
}

export function toSimpleRule(c: RuleCondition): SimpleRule | null {
  const out: SimpleRule = { mode: 'any', verifiedMember: false, groupMember: false, groupAdmin: false, orgAdmin: false, roleIds: [] };
  let parts: RuleCondition[] = [c];
  if (c.any) parts = c.any;
  else if (c.all) { parts = c.all; out.mode = 'all'; }
  for (const p of parts) {
    if (p.actor_is_verified_member) out.verifiedMember = true;
    else if (p.actor_is_group_member) out.groupMember = true;
    else if (p.actor_is_group_admin) out.groupAdmin = true;
    else if (p.actor_is_org_admin) out.orgAdmin = true;
    else if (p.actor_holds_role !== undefined) out.roleIds.push(p.actor_holds_role);
    else return null;
  }
  return out;
}

export function fromSimpleRule(s: SimpleRule): RuleCondition | null {
  const parts: RuleCondition[] = [];
  if (s.verifiedMember) parts.push({ actor_is_verified_member: true });
  if (s.groupMember) parts.push({ actor_is_group_member: true });
  if (s.groupAdmin) parts.push({ actor_is_group_admin: true });
  if (s.orgAdmin) parts.push({ actor_is_org_admin: true });
  for (const id of s.roleIds) parts.push({ actor_holds_role: id });
  if (!parts.length) return null;
  return parts.length === 1 ? parts[0] : { [s.mode]: parts };
}
