/**
 * The modules a Space can turn on or off, in display order — the Space's workspace
 * sections (P8/D-11) plus a thin app-level enable-set (D-32). Per-Space, per-instance
 * configuration: an admin toggles which sections a Space shows. It gates visibility only —
 * a hidden section is hidden, never ungoverned; membership and credentials still follow the
 * Space's own governance.
 */
export const SPACE_MODULES = [
  { key: 'purpose',   label: 'Purpose' },
  { key: 'chats',     label: 'Chat' },
  { key: 'meetings',  label: 'Meetings' },
  { key: 'decisions', label: 'Decisions' },
  { key: 'votes',     label: 'Quick votes' },
  { key: 'tensions',  label: 'Tensions' },
  { key: 'agreements', label: 'Agreements' },
  { key: 'groups',    label: 'Teams & projects' },
  { key: 'roles',     label: 'Roles' },
  { key: 'members',   label: 'Members' },
  { key: 'rules',     label: 'Rules' },
  { key: 'metrics',   label: 'Metrics' },
  // Ported from the SaaS schemas (D-34), re-keyed to circle_id + identity_uuid (VTA uuid).
  { key: 'skills', label: 'Skills' },
  { key: 'assets', label: 'Assets' },
] as const;

export type SpaceModule = (typeof SPACE_MODULES)[number]['key'];
export const SPACE_MODULE_KEYS = SPACE_MODULES.map((m) => m.key);

/** The modules a brand-new Space starts with; the rest are off until turned on. */
export const DEFAULT_SPACE_MODULES: readonly SpaceModule[] = ['purpose', 'members', 'chats', 'rules'];


/** Type guard so the server can reject unknown module keys from a client. */
export function isSpaceModule(v: unknown): v is SpaceModule {
  return typeof v === 'string' && (SPACE_MODULE_KEYS as readonly string[]).includes(v);
}

/** One module's state: `enabled` is filled in by the server (a missing row means on). */
export interface SpaceModuleState { module: SpaceModule; enabled: boolean }
