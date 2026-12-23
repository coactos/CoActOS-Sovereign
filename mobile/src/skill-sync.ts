/**
 * Keeps each organization's copy of the person's skills up to date (phone only).
 * Runs when an organization is opened and after every change; an organization that
 * could not be reached is tried again every minute while the app is open, and the
 * next time it or the Personal Space is opened.
 */
import { SkillSync } from '@coactos/client-core';
import { skillStore, type SkillOffer, type SkillSyncState } from './personal-space';
import { IS_WEB, knownOrgs, openOrg } from './session';

const RETRY_MS = 60_000;

const engine = new SkillSync({
  snapshot: (org) => skillStore.snapshot(org),
  send: async (org, snapshot) => {
    const s = await openOrg(org);
    return s.api.setMySkills(await s.token(), snapshot);
  },
  record: (org, outcome) => skillStore.recordSync(org, outcome),
});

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

let retry: ReturnType<typeof setTimeout> | null = null;

/** Send to every joined organization that is behind, and to `opened` in any case. Never throws. */
export async function syncSkills(opened?: string): Promise<void> {
  if (IS_WEB) return;
  try {
    const [state, orgs] = await Promise.all([skillStore.syncState(), knownOrgs()]);
    const due = orgs.map((o) => o.url).filter((url) => skillsPending(state, url).pending && !(opened && sameOrg(url, opened)));
    const outcomes = await engine.sync(opened ? [opened, ...due] : due);
    if (retry) clearTimeout(retry);
    retry = [...outcomes.values()].includes('pending') ? setTimeout(() => { retry = null; void syncSkills(); }, RETRY_MS) : null;
  } catch (err) {
    console.warn('Skills could not be sent', err);
  }
}

/**
 * Levels the joined organizations have on record for this person: those recorded in
 * Spaces before skills were the person's own, and, on a phone that was set up again,
 * what the previous one had sent. Organizations that cannot be reached are left out.
 */
export async function recordedSkills(): Promise<SkillOffer[]> {
  const { revision } = await skillStore.syncState();
  const found = await Promise.allSettled((await knownOrgs()).map(async ({ url }) => {
    const s = await openOrg(url);
    const mine = await s.api.mySkills(await s.token());
    return [...mine.earlier, ...(mine.revision > revision ? mine.skills : [])]
      .map(({ name, description, category, mastery }) => ({ org: url, name, description, category, mastery }));
  }));
  return found.flatMap((f) => (f.status === 'fulfilled' ? f.value : []));
}
