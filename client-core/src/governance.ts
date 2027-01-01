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
  | 'org.remove'
  | 'agent.hire'
  | 'agent.sponsor'
  | 'group.create'
  | 'group.edit'
  | 'group.members'
  | 'group.admins'
  | 'group.formalize'
  | 'role.define'
  | 'role.assign'
  | 'content.share'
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
  | 'finance.manage'
  | 'payments.manage';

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
  { action: 'org.remove', label: 'Remove members', description: 'Remove someone from the organization. Their access, roles and membership end; what they did stays on record. An admin has to stop being one first. Anyone may leave on their own, except the last admin.', orgOnly: true, inGroup: false },
  { action: 'agent.hire', label: 'Hire an AI agent', description: 'Hire an AI agent that belongs to the organization and runs on its agent service, and answer for it.', orgOnly: true, inGroup: false },
  { action: 'agent.sponsor', label: 'Bring your own AI agent', description: 'Add an AI agent of one’s own as a member and answer for it. It runs outside the organization, in its owner’s own AI tool, and may work for other organizations too.', orgOnly: true, inGroup: false },
  { action: 'group.create', label: 'Start a team or project', description: 'Create a new group (inside a group: a group within it).', orgOnly: false, inGroup: true },
  { action: 'group.edit', label: 'Edit or archive a group', description: 'Change a group’s name, purpose, status and dates, or archive it.', orgOnly: false, inGroup: true },
  { action: 'group.members', label: 'Add and remove members', description: 'Add people to a Space, team or project, or remove them. Only people already in it can, organization admins included. Anyone may leave on their own.', orgOnly: false, inGroup: true },
  { action: 'group.admins', label: 'Choose admins', description: 'Make members admins of a Space, team or project, or stop them being admins. Only people already in it can, organization admins included.', orgOnly: false, inGroup: true },
  { action: 'group.formalize', label: 'Make a group formal', description: 'Turn a group into its own verified community. Signed on the phone.', orgOnly: true, inGroup: true },
  { action: 'role.define', label: 'Define roles', description: 'Create, edit and archive roles. In a Space, team or project, only people in it can, organization admins included.', orgOnly: false, inGroup: true },
  { action: 'role.assign', label: 'Assign roles', description: 'Offer roles to people, end others’ roles, and answer requests for a role. In a Space, team or project, only people in it can, organization admins included.', orgOnly: false, inGroup: true },
  { action: 'content.share', label: 'Share links and documents', description: 'Add links and documents to a Space, team or project, and write in its documents. All its members can open them either way.', orgOnly: false, inGroup: true },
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
  { action: 'payments.manage', label: 'Manage payments', description: 'Choose how the organization takes payments, and see who paid. Everyone else sees only their own payments.', orgOnly: true, inGroup: false },
];

export const ACTION_INFO: Readonly<Record<GovernedAction, ActionInfo>> =
  Object.fromEntries(GOVERNED_ACTIONS.map((a) => [a.action, a])) as Record<GovernedAction, ActionInfo>;

export const isGovernedAction = (a: unknown): a is GovernedAction => typeof a === 'string' && a in ACTION_INFO;

/** Who is in a group, its admins and its roles are up to its own admins; being an organization admin does not count. */
const OWN_ADMINS: RuleCondition = { actor_is_group_admin: true };
const ADMINS: RuleCondition = { any: [{ actor_is_group_admin: true }, { actor_is_org_admin: true }] };
/** Members act inside their own group; at organization level this means organization admins. */
const MEMBERS: RuleCondition = { any: [{ actor_is_group_member: true }, { actor_is_org_admin: true }] };

/**
 * Built-in defaults: being in the organization alone gives no privileges; people
 * act in the groups they belong to. Group facts are false at organization level,
 * so "group members (or admins) or organization admins" means organization
 * admins for org-wide things, until they change these rules.
 */
export const DEFAULT_RULES: Readonly<Record<GovernedAction, RuleCondition>> = {
  'org.invite': { actor_is_org_admin: true },
  'org.remove': { actor_is_org_admin: true },
  'agent.hire': { actor_is_org_admin: true },
  'agent.sponsor': { actor_is_org_admin: true },
  'group.create': MEMBERS,
  'group.edit': ADMINS,
  'group.members': OWN_ADMINS,
  'group.admins': OWN_ADMINS,
  'group.formalize': { all: [{ actor_is_group_admin: true }, { actor_is_org_admin: true }] },
  'role.define': ADMINS,
  'role.assign': ADMINS,
  'content.share': MEMBERS,
  'decision.start': MEMBERS,
  'vote.start': MEMBERS,
  'tension.raise': MEMBERS,
  'agreement.manage': ADMINS,
  'meeting.schedule': MEMBERS,
  'purpose.edit': { actor_is_org_admin: true },
  'ai.assist': { actor_is_verified_member: true },
  'rules.edit': ADMINS,
  'finance.view': MEMBERS,
  'finance.enter': MEMBERS,
  'finance.revenue': ADMINS,
  'finance.manage': MEMBERS,
  'payments.manage': { actor_is_org_admin: true },
};

/**
 * Defaults that differ inside a group. Organization-wide roles are for
 * organization admins; a group's roles are for its own.
 */
const GROUP_DEFAULTS: Partial<Record<GovernedAction, RuleCondition>> = { 'role.define': OWN_ADMINS, 'role.assign': OWN_ADMINS };

// ── what members can do, asked when a group is made ────────────────────────

export interface MemberChoice { key: string; label: string; description: string; actions: readonly GovernedAction[] }
/** The rules someone making a Space, team or project is asked about. All the others are on its Rules page. */
export const MEMBER_CHOICES: readonly MemberChoice[] = [
  { key: 'share', label: 'Share links and documents', description: 'Everyone in it can open them either way.', actions: ['content.share'] },
  { key: 'propose', label: 'Start decisions and votes', description: 'And raise tensions.', actions: ['decision.start', 'vote.start', 'tension.raise'] },
  { key: 'meet', label: 'Schedule meetings', description: '', actions: ['meeting.schedule'] },
  { key: 'groups', label: 'Start teams and projects in it', description: '', actions: ['group.create'] },
  { key: 'people', label: 'Add and remove people', description: 'Anyone can leave on their own.', actions: ['group.members'] },
];
/** `other`: a rule of the organization or the group above that is neither, such as one for the holders of a role. */
export type MemberChoiceValue = 'members' | 'admins' | 'other';

/** What a new group would get from the rules above it. Null when the server does not know these rules yet. */
export function inheritedChoice(choice: MemberChoice, above: ReadonlyArray<{ action: GovernedAction; condition: RuleCondition; source: RuleSource }>): MemberChoiceValue | null {
  const values = choice.actions.map((action): MemberChoiceValue | null => {
    const rule = above.find((r) => r.action === action);
    if (!rule) return null;
    // Who is in a group is for its own admins, whatever the organization's rule says.
    if (action === 'group.members' && rule.source.kind !== 'group') return 'admins';
    const may = (groupMember: boolean, groupAdmin: boolean) => evaluateRule(rule.condition, { verifiedMember: true, groupMember, groupAdmin, orgAdmin: false, roleIds: new Set() });
    return may(true, false) ? 'members' : may(true, true) ? 'admins' : 'other';
  });
  if (values.includes(null)) return null;
  return values.every((v) => v === values[0]) ? values[0] : 'other';
}

/** The rule to set for a choice that differs from what is inherited. */
export function choiceRule(action: GovernedAction, value: 'members' | 'admins'): RuleCondition {
  if (action === 'group.members') return value === 'members' ? { actor_is_group_member: true } : OWN_ADMINS;
  return value === 'members' ? MEMBERS : ADMINS;
}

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
  const inGroup = chain.length > 0 && chain[0].groupId !== null;
  return { condition: (inGroup ? GROUP_DEFAULTS[action] : undefined) ?? DEFAULT_RULES[action], source: { kind: 'default' } };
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
  actor_is_group_member: 'members of the {group}',
  actor_is_group_admin: '{group} admins',
  actor_is_org_admin: 'organization admins',
};

/** What a rule calls the circle it is about. */
export type GroupNoun = 'group' | 'Space' | 'team' | 'project';

/** "Space admins or organization admins", "holders of Treasurer", … */
export function describeRule(c: RuleCondition, roleName: (id: string) => string = (id) => `role ${id}`, noun: GroupNoun = 'group'): string {
  const words = (x: RuleCondition, top: boolean): string => {
    if (x.any) return joinWords(x.any.map((y) => words(y, false)), 'or', top);
    if (x.all) {
      const parts = x.all.map((y) => words(y, false));
      const s = parts.join(' who are also ');
      return top || parts.length === 1 ? s : `(${s})`;
    }
    if (x.not) return `anyone except ${words(x.not, false)}`;
    if (x.actor_holds_role !== undefined) return `holders of ${roleName(x.actor_holds_role)}`;
    for (const k of LEAVES) if (x[k]) return LEAF_WORDS[k].replace('{group}', noun);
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
