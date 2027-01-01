/**
 * The modules a Space can turn on or off, in display order — the Space's workspace
 * sections (P8/D-11) plus a thin app-level enable-set (D-32). Per-Space, per-instance
 * configuration: an admin toggles which sections a Space shows. It gates visibility only —
 * a hidden section is hidden, never ungoverned; membership and credentials still follow the
 * Space's own governance.
 */
export const SPACE_MODULES = [
  { key: 'purpose',   label: 'Purpose',    description: 'What this Space exists to do and become.' },
  { key: 'chats',     label: 'Chat',       description: 'End-to-end encrypted group chat.' },
  { key: 'meetings',  label: 'Meetings',   description: 'Schedule and run meetings, keep minutes.' },
  { key: 'decisions', label: 'Decisions',  description: 'Structured decision processes and records.' },
  { key: 'votes',     label: 'Quick votes', description: 'Quick polls on any question.' },
  { key: 'tensions',  label: 'Tensions',   description: 'Raise and resolve the tensions that arise.' },
  { key: 'agreements', label: 'Agreements', description: 'Ratified agreements among members.' },
  { key: 'groups',    label: 'Teams & projects', description: 'Teams and projects inside this Space.' },
  { key: 'roles',     label: 'Roles',      description: 'Roles people hold and fill here.' },
  { key: 'members',   label: 'Members',    description: 'Who is in this Space.' },
  { key: 'metrics',   label: 'Metrics',    description: 'Activity and outcomes over time.' },
  // Ported from the SaaS schemas (D-34), re-keyed to circle_id + identity_uuid (VTA uuid).
  { key: 'skills',    label: 'Skills',     description: 'The Space’s vocabulary and who holds each.' },
  { key: 'assets',    label: 'Links',      description: 'Links its members share, to websites, folders and files.' },
  { key: 'documents', label: 'Documents',  description: 'Co-edited documents with an activity log.' },
  { key: 'workboards', label: 'Workboards', description: 'Kanban boards with tasks and columns.' },
  { key: 'finances', label: 'Finances', description: 'Budgets, revenues, expenses and the bank balance for this Space.' },
] as const;

export type SpaceModule = (typeof SPACE_MODULES)[number]['key'];
export const SPACE_MODULE_KEYS = SPACE_MODULES.map((m) => m.key);

/** The modules a brand-new Space starts with: all of them. Whoever founds it unchecks what it does not need. */
export const DEFAULT_SPACE_MODULES: readonly SpaceModule[] = SPACE_MODULE_KEYS;

/** Type guard so the server can reject unknown module keys from a client. */
export function isSpaceModule(v: unknown): v is SpaceModule {
  return typeof v === 'string' && (SPACE_MODULE_KEYS as readonly string[]).includes(v);
}

/** One module's state: `enabled` is filled in by the server (a missing row means on). */
export interface SpaceModuleState { module: SpaceModule; enabled: boolean }
