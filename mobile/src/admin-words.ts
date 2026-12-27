/** Admins, changes to who they are, and the membership record, said plainly. */
import { describeAdminRule, type AdminChangeStatement, type AdminChangeView, type MembershipLogEntry } from '@coactos/client-core/admins';

/** The change in one line, as a title. */
export function changeTitle(s: Pick<AdminChangeStatement, 'change' | 'person'>): string {
  switch (s.change) {
    case 'add': return `${s.person?.name} becomes an admin`;
    case 'remove': return `${s.person?.name} stops being an admin`;
    case 'step_down': return `${s.person?.name} steps down as admin`;
    case 'rule': return 'A new rule for admins';
  }
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Where a change stands. */
export function changeState(c: Pick<AdminChangeView, 'status' | 'statement' | 'missing' | 'waitingForPerson' | 'approvals'>): string {
  switch (c.status) {
    case 'done': return 'Done';
    case 'declined': return `${c.statement.person?.name} said no`;
    case 'withdrawn': return 'Withdrawn';
    case 'expired': return 'Not everyone answered in time';
    case 'replaced': return 'Dropped, because the rule for admins changed';
    case 'open': break;
  }
  if (c.waitingForPerson) return `Waiting for ${c.statement.person?.name} to accept`;
  const { admins, members } = c.missing;
  const who = [...(admins ? [count(admins, 'admin', 'admins')] : []), ...(members ? [count(members, 'other member', 'other members')] : [])];
  if (who.length) return `Waiting for ${who.join(' and ')} to agree`;
  return c.approvals.length ? 'Being carried out' : `Waiting for ${c.statement.proposedBy.name} to sign`;
}

/** What happens once this is signed by everyone who has to. */
export function changeMeans(s: AdminChangeStatement): string {
  const org = s.organization.name;
  switch (s.change) {
    case 'add': return `${s.person?.name} gets a new membership credential that says admin, in place of the one they have. Admins can change the settings and rules of ${org}, and propose other admins.`;
    case 'remove':
    case 'step_down': return `${s.person?.name}’s admin credential is revoked and they get one that says member. They stay in ${org}.`;
    case 'rule': return 'From then on, changes of admins and of this rule go by the new rule. Other proposals that are still waiting are dropped.';
  }
}

/** One entry of the membership record. */
export function recordTitle(e: Pick<MembershipLogEntry, 'kind' | 'subject' | 'role'>): string {
  const who = e.subject?.name ?? 'Someone';
  switch (e.kind) {
    case 'founded': return `${who} founded it, as its first admin`;
    case 'joined': return `${who} became ${e.role === 'admin' ? 'an admin member' : 'a member'}`;
    case 'left': return `${who} left`;
    case 'removed': return `${who} was removed`;
    case 'admin_added': return `${who} became an admin`;
    case 'admin_removed': return `${who} stopped being an admin`;
    case 'admin_stepped_down': return `${who} stepped down as admin`;
    case 'admin_rule': return 'The rule for admins changed';
    case 'recorded': return `${who} holds a membership as ${e.role === 'admin' ? 'admin' : 'member'}`;
    case 'ended': return `${who}’s membership had ended`;
  }
}

/** The lines under it: who did it, who signed, and what else is known. */
export function recordLines(e: Pick<MembershipLogEntry, 'by' | 'subject' | 'note' | 'rule' | 'knownBy' | 'signatures'>): string[] {
  const out: string[] = [];
  if (e.rule) out.push(describeAdminRule(e.rule));
  if (e.by && e.by.did !== e.subject?.did) out.push(`By ${e.by.name}`);
  if (e.signatures.length) out.push(`Signed by ${e.signatures.map((s) => s.name).join(', ')}`);
  if (e.knownBy) out.push(`Connected with ${e.knownBy.name}`);
  if (e.note) out.push(e.note);
  return out;
}
