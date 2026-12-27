/** Admins of an organization: the rule for changing who they are, proposed changes, and the membership record. */

/** What it takes to change the organization's admins. Where fewer people could agree than it asks, all of them must. */
export interface AdminRule {
  admins: number;
  /** Members who are not admins, besides the admins above. */
  members: number;
  /** A new admin must be connected with a current one ("we know each other"), and shows it when accepting. */
  connection: boolean;
}

export const DEFAULT_ADMIN_RULE: Readonly<AdminRule> = { admins: 1, members: 0, connection: false };
export const MAX_ADMIN_APPROVALS = 20;

/** The artifact type people sign. */
export const ADMIN_CHANGE = 'admin-change';
export type AdminChangeKind = 'add' | 'remove' | 'step_down' | 'rule';
export type AdminChangeStatus = 'open' | 'done' | 'declined' | 'withdrawn' | 'expired' | 'replaced';

/** Exactly what is signed, by everyone who agrees and by the new admin. */
export interface AdminChangeStatement {
  type: 'coactos-admin-change/v1';
  id: string;
  change: AdminChangeKind;
  organization: { name: string; did: string };
  person: { name: string; did: string } | null;
  /** The rule this change goes by. */
  rule: AdminRule;
  newRule: AdminRule | null;
  proposedBy: { name: string; did: string };
  proposedAt: string;
}

export interface AdminChangeView<D = string> {
  id: string;
  change: AdminChangeKind;
  status: AdminChangeStatus;
  statement: AdminChangeStatement;
  createdAt: D;
  expiresAt: D;
  approvals: Array<{ did: string; displayName: string; as: 'admin' | 'member'; at: D }>;
  /** Still needed before the change happens, or before the new admin is asked. */
  missing: { admins: number; members: number };
  /** A new admin has been agreed on and is to accept. */
  waitingForPerson: boolean;
  you: { canApprove: boolean; canAccept: boolean; canWithdraw: boolean };
}

export interface AdminsView<D = string> {
  rule: AdminRule;
  admins: Array<{ did: string; displayName: string }>;
  changes: AdminChangeView<D>[];
}

export type MembershipLogKind =
  | 'founded' | 'joined' | 'left' | 'removed' | 'admin_added' | 'admin_removed' | 'admin_stepped_down' | 'admin_rule'
  /** Written down later: from before this record, or after an interruption. */
  | 'recorded' | 'ended';

export interface MembershipLogEntry {
  seq: number;
  kind: MembershipLogKind;
  at: string;
  /** The community: the organization, or a formal group. */
  community: string;
  subject: { did: string; name: string; agent?: true } | null;
  by: { did: string; name: string } | null;
  role: 'admin' | 'member' | null;
  /** Said in words where the kind is not enough. */
  note: string | null;
  rule: AdminRule | null;
  /** Whose connection a new admin showed. */
  knownBy: { did: string; name: string; credentialDigest: string } | null;
  credential: string | null;
  endedCredential: string | null;
  signatures: Array<{ did: string; name: string; as: 'admin' | 'member' | 'person'; vc: unknown }>;
  /** Digest of the entry before. */
  previous: string | null;
}

export interface MembershipLogPage {
  entries: MembershipLogEntry[];
  /** Every entry follows from the one before it and carries the organization's signature. */
  intact: boolean;
  more: boolean;
}

const people = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "1 admin and 2 other members agree, and the new admin accepts." */
export function describeAdminRule(r: AdminRule): string {
  const who = [people(r.admins, 'admin', 'admins'), ...(r.members ? [people(r.members, 'other member', 'other members')] : [])].join(' and ');
  return `${who} ${r.admins + r.members === 1 ? 'agrees' : 'agree'}, and the new admin accepts.${r.connection ? ' The new admin must be connected with a current admin.' : ''}`;
}

export function sameAdminRule(a: AdminRule, b: AdminRule): boolean {
  return a.admins === b.admins && a.members === b.members && a.connection === b.connection;
}
