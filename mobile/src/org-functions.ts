/** What an organization offers at its own level (not inside a Space), and which of it a member is shown. */
import type { Me } from '@coactos/client-core';

export type OrgFunctionKey =
  | 'info' | 'members' | 'agents' | 'profile' | 'skills' | 'recognition' | 'chats' | 'meetings' | 'membership' | 'devices' | 'payments'
  | 'purpose' | 'roles' | 'decisions' | 'decisionLog' | 'votes' | 'tensions' | 'agreements' | 'rules' | 'admins' | 'metrics' | 'finances'
  | 'applications' | 'landing' | 'paymentSettings' | 'ai' | 'audit' | 'safety';

export interface OrgFunction { key: OrgFunctionKey; label: string; /** Under `/org/<instance>`. */ path: string }
export type OrgFunctionGroup = 'Organization' | 'Governance' | 'Admin';

type Viewer = Pick<Me, 'isOrgAdmin' | 'can' | 'payments' | 'adminRule' | 'safety' | 'recognition'>;
type Entry = OrgFunction & { shown?: (me: Viewer) => boolean };

const admin = (me: Viewer) => me.isOrgAdmin;

const ENTRIES: Record<OrgFunctionGroup, Entry[]> = {
  Organization: [
    { key: 'info', label: 'Org info', path: 'info' },
    { key: 'members', label: 'Members', path: 'members' },
    // Absent on servers from before agents.
    { key: 'agents', label: 'AI agents', path: 'agents', shown: (me) => me.can['agent.sponsor'] !== undefined },
    { key: 'profile', label: 'My card', path: 'my-profile' },
    { key: 'skills', label: 'My skills', path: 'skills' },
    // Absent on servers from before 1.0.14.
    { key: 'recognition', label: 'Recognition', path: 'recognition', shown: (me) => me.recognition !== undefined },
    { key: 'chats', label: 'Chat', path: 'chats' },
    { key: 'meetings', label: 'Meetings', path: 'meetings' },
    { key: 'payments', label: 'Payments', path: 'payments', shown: (me) => Boolean(me.payments?.members || me.payments?.org || me.payments?.mine) },
    { key: 'membership', label: 'For you', path: '' },
    { key: 'devices', label: 'Signed-in computers', path: 'devices' },
  ],
  Governance: [
    { key: 'purpose', label: 'Purpose', path: 'purpose' },
    { key: 'roles', label: 'Roles', path: 'roles' },
    { key: 'decisions', label: 'Decisions', path: 'decisions' },
    { key: 'decisionLog', label: 'Decision Log', path: 'decision-log' },
    { key: 'votes', label: 'Quick votes', path: 'votes' },
    { key: 'tensions', label: 'Tensions', path: 'tensions' },
    { key: 'agreements', label: 'Agreements', path: 'agreements' },
    { key: 'rules', label: 'Rules', path: 'rules' },
    // Absent on servers where admins could not be changed.
    { key: 'admins', label: 'Admins', path: 'admins', shown: (me) => me.adminRule !== undefined },
    { key: 'metrics', label: 'Metrics', path: 'metrics' },
    { key: 'finances', label: 'Finances', path: 'finances', shown: (me) => me.can['finance.view'] },
  ],
  Admin: [
    { key: 'applications', label: 'Applications', path: 'join-requests', shown: (me) => me.can['org.invite'] },
    // Absent on servers from before reports.
    { key: 'safety', label: 'Reports', path: 'safety', shown: (me) => admin(me) && me.safety !== undefined },
    { key: 'landing', label: 'Landing page', path: 'landing', shown: admin },
    // Absent on servers from before payments.
    { key: 'paymentSettings', label: 'Payment settings', path: 'payment-settings', shown: (me) => me.payments !== undefined && me.can['payments.manage'] },
    { key: 'ai', label: 'AI settings', path: 'ai-settings', shown: admin },
    { key: 'audit', label: 'Audit log', path: 'audit', shown: admin },
  ],
};

/** The entries this member can use, by group; a group with none is left out. */
export function orgFunctions(me: Viewer): Array<{ group: OrgFunctionGroup; items: OrgFunction[] }> {
  return (Object.keys(ENTRIES) as OrgFunctionGroup[])
    .map((group) => ({
      group,
      items: ENTRIES[group].filter((e) => !e.shown || e.shown(me)).map(({ key, label, path }) => ({ key, label, path })),
    }))
    .filter((g) => g.items.length > 0);
}
