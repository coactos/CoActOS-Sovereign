/** What an organization offers at its own level (not inside a Space), and which of it a member is shown. */
import type { Me } from '@coactos/client-core';

export type OrgFunctionKey =
  | 'members' | 'profile' | 'skills' | 'chats' | 'meetings' | 'notifications' | 'membership' | 'devices'
  | 'purpose' | 'roles' | 'decisions' | 'votes' | 'tensions' | 'agreements' | 'rules' | 'metrics' | 'finances'
  | 'applications' | 'landing' | 'ai' | 'audit';

export interface OrgFunction { key: OrgFunctionKey; label: string; /** Under `/org/<instance>`. */ path: string }
export type OrgFunctionGroup = 'Organization' | 'Governance' | 'Admin';

type Viewer = Pick<Me, 'isOrgAdmin' | 'can'>;
type Entry = OrgFunction & { shown?: (me: Viewer) => boolean };

const admin = (me: Viewer) => me.isOrgAdmin;

const ENTRIES: Record<OrgFunctionGroup, Entry[]> = {
  Organization: [
    { key: 'members', label: 'Members', path: 'members' },
    { key: 'profile', label: 'My profile', path: 'my-profile' },
    { key: 'skills', label: 'My skills', path: 'skills' },
    { key: 'chats', label: 'Chat', path: 'chats' },
    { key: 'meetings', label: 'Meetings', path: 'meetings' },
    { key: 'notifications', label: 'Notifications', path: 'notifications' },
    { key: 'membership', label: 'My membership', path: '' },
    { key: 'devices', label: 'Signed-in computers', path: 'devices' },
  ],
  Governance: [
    { key: 'purpose', label: 'Purpose', path: 'purpose' },
    { key: 'roles', label: 'Roles', path: 'roles' },
    { key: 'decisions', label: 'Decisions', path: 'decisions' },
    { key: 'votes', label: 'Quick votes', path: 'votes' },
    { key: 'tensions', label: 'Tensions', path: 'tensions' },
    { key: 'agreements', label: 'Agreements', path: 'agreements' },
    { key: 'rules', label: 'Rules', path: 'rules' },
    { key: 'metrics', label: 'Metrics', path: 'metrics' },
    { key: 'finances', label: 'Finances', path: 'finances', shown: (me) => me.can['finance.view'] },
  ],
  Admin: [
    { key: 'applications', label: 'Applications', path: 'join-requests', shown: (me) => me.can['org.invite'] },
    { key: 'landing', label: 'Landing page', path: 'landing', shown: admin },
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
