/**
 * Keeps each organization's copy of the profile chosen for it up to date (phone only).
 * Runs when an organization is opened and after every change; one that could not be
 * reached is tried again every minute while the app is open.
 */
import { ProfileSync, profileFor, sharedProfile, type MyOrgProfile } from '@coactos/client-core';
import { sameOrg } from './org-skills';
import { profileChoice } from './personal-space';
import { profile } from './profile';
import { IS_WEB, knownOrgs, openOrg } from './session';

const RETRY_MS = 60_000;

/** Organizations to send to even if they confirmed the latest: the one just opened may have lost its copy. */
const always = new Set<string>();

export async function orgProfileOf(org: string): Promise<MyOrgProfile> {
  const s = await openOrg(org);
  try { return await s.api.myProfile(await s.token()); } catch (e) {
    if ((e as { status?: number }).status === 404) throw new Error('This organization’s server needs an update before it can take your profile.');
    throw e;
  }
}

const engine = new ProfileSync({
  snapshot: async (org) => {
    const force = always.delete(org);
    const [profiles, choices] = await Promise.all([profile.listProfiles(), profileChoice.list()]);
    const pick = profileFor(profiles, choices.find((c) => sameOrg(c.org, org))?.profileUuid ?? null);
    if (!pick) return null;
    const shared = sharedProfile(pick.profile, await profile.claims(pick.profile.uuid));
    const at = await profileChoice.prepare(org, JSON.stringify(shared));
    if (!force && at.accepted >= at.revision && !at.error) return null;
    return { revision: at.revision, profile: shared, onDevice: profiles.map((p) => p.uuid) };
  },
  current: orgProfileOf,
  send: async (org, body) => {
    const s = await openOrg(org);
    return s.api.setMyProfile(await s.token(), body);
  },
  record: (org, outcome) => profileChoice.recordSync(org, outcome),
});

let retry: ReturnType<typeof setTimeout> | null = null;

/** Send to every joined organization whose copy is out of date, and to `opened` in any case. Never throws. */
export async function syncProfiles(opened?: string): Promise<void> {
  if (IS_WEB) return;
  try {
    const orgs = (await knownOrgs()).map((o) => o.url).filter((url) => !(opened && sameOrg(url, opened)));
    if (opened) always.add(opened);
    const outcomes = await engine.sync(opened ? [opened, ...orgs] : orgs);
    if (retry) clearTimeout(retry);
    retry = [...outcomes.values()].includes('pending') ? setTimeout(() => { retry = null; void syncProfiles(); }, RETRY_MS) : null;
  } catch (err) {
    console.warn('Your profile could not be sent', err);
  }
}
