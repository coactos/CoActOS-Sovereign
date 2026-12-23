/** One organization's view of the person's skills: what it has, what is kept from it, and whether it is up to date. */
import type { MySkills } from '@coactos/client-core';
import type { Skill, SkillSyncState } from './personal-space';

/** Whether two addresses are one organization; the same rule as the app DB's `orgKey`. */
export function sameOrg(a: string, b: string): boolean {
  const key = (s: string) => { const u = new URL(s); return (u.origin + u.pathname).replace(/\/+$/, ''); };
  return key(a) === key(b);
}

/** Whether an organization still has to receive the latest change, and why the last try failed. */
export function skillsPending(state: SkillSyncState, org: string): { pending: boolean; error: string | null } {
  const at = state.orgs.find((o) => sameOrg(o.org, org));
  const pending = state.revision > (at?.revision ?? 0);
  return { pending, error: pending ? at?.error ?? null : null };
}

/** `device` is what this phone holds; a linked browser has none, so it cannot say what is hidden or waiting. */
export function skillsInOrg(server: MySkills, org: string, device: { skills: readonly Skill[]; sync: SkillSyncState } | null) {
  return {
    shown: server.skills,
    hidden: device ? device.skills.filter((s) => s.hiddenFrom.some((o) => sameOrg(o, org))) : null,
    syncedAt: server.syncedAt,
    ...(device ? skillsPending(device.sync, org) : { pending: false, error: null }),
  };
}
