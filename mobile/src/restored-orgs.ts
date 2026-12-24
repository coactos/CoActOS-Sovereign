/**
 * After a restore (phone only): an organization may hold something newer than what came
 * back. Until that is settled with the person, nothing is sent there, so that a phone that
 * starts empty never replaces what they had.
 */
import { profileFor, sharedProfile, type MyOrgProfile, type MySkills } from '@coactos/client-core';
import { sameOrg } from './org-skills';
import { orgProfileOf } from './org-profile';
import { profileChoice, restoredData, skillStore, type RestoreState } from './personal-space';
import { profile } from './profile';
import { sameProfile, toSettle } from './restore-rules';
import { openOrg } from './session';
import { instances, type SavedInstance } from './shell-client';

export interface Unsettled { org: string; skills: MySkills; profile: MyOrgProfile; ask: { skills: boolean; profile: boolean } }

const isSettled = (state: RestoreState | null, org: string) => !state || state.settled.some((o) => sameOrg(o, org));

/** Of these organizations, the ones still waiting for the person. Asks nobody. */
export async function waitingForChoice(orgs: string[]): Promise<string[]> {
  const state = await restoredData.state();
  return orgs.filter((o) => !isSettled(state, o));
}

/** What the person has to decide about one organization; null when there is nothing (any more). */
export async function unsettledAt(org: string): Promise<Unsettled | null> {
  const state = await restoredData.state();
  if (isSettled(state, org)) return null;
  const s = await openOrg(org);
  const [skills, held, snapshot, profiles, choices, sent] = await Promise.all([
    s.api.mySkills(await s.token()), orgProfileOf(org), skillStore.snapshot(org), profile.listProfiles(), profileChoice.list(), profileChoice.syncState(),
  ]);
  const pick = profileFor(profiles, choices.find((c) => sameOrg(c.org, org))?.profileUuid ?? null);
  const here = {
    skills: snapshot.skills,
    profile: pick ? sharedProfile(pick.profile, await profile.claims(pick.profile.uuid)) : null,
    profileRevision: sent.find((o) => sameOrg(o.org, org))?.revision ?? 0,
  };
  const ask = toSettle(state!, { skills, profile: held }, here);
  const found = { org, skills, profile: held, ask };
  if (ask.skills || ask.profile) return found;
  await settle(found, 'mine');
  return null;
}

/** `theirs` brings what the organization has to this phone; `mine` lets this phone's replace it. */
export async function settle(u: Unsettled, choice: 'theirs' | 'mine'): Promise<void> {
  if (choice === 'theirs' && u.ask.profile && u.profile.profile) await bringBackProfile(u.org, u.profile.profile);
  await restoredData.settle(u.org, {
    skillRevision: u.skills.revision, profileRevision: u.profile.revision,
    skills: u.skills.skills.map(({ name, description, category, mastery }) => ({ name, description, category, mastery })),
  }, u.ask.skills ? choice : 'same');
}

async function bringBackProfile(org: string, shared: NonNullable<MyOrgProfile['profile']>): Promise<void> {
  // Several organizations often have the same one, and a second try must not make a second copy.
  for (const p of await profile.listProfiles()) {
    if (sameProfile(sharedProfile(p, await profile.claims(p.uuid)), shared)) return profileChoice.choose(org, p.uuid);
  }
  const made = await profile.createProfile({ label: shared.label, ...(shared.purpose ? { purpose: shared.purpose } : {}) });
  try {
    for (const d of shared.details) await profile.addClaim({ profileUuid: made.uuid, claimKey: d.key, claimValue: d.value, disclosure: 'always' });
  } catch (e) {
    await profile.removeProfile(made.uuid).catch(() => { /* the only one cannot be removed */ });
    throw e;
  }
  await profileChoice.choose(org, made.uuid);
}

const checking = new Map<string, Promise<boolean>>();

/** Whether an organization may be sent something now. One that cannot be asked yet has to wait. */
export function maySend(org: string): Promise<boolean> {
  const running = checking.get(org);
  if (running) return running;
  const run = unsettledAt(org).then((u) => u === null, () => false).finally(() => checking.delete(org));
  checking.set(org, run);
  return run;
}

export async function onlySendable(orgs: string[]): Promise<string[]> {
  const waiting = await waitingForChoice(orgs);
  const ok = await Promise.all(orgs.map((o) => (waiting.includes(o) ? maySend(o) : true)));
  return orgs.filter((_, i) => ok[i]);
}

/** Put the organization list from a backup into the app's own, once. Repeated at the next start if it was cut short. */
export async function takeRestoredOrgs(): Promise<void> {
  const state = await restoredData.state();
  if (!state?.orgs) return;
  const known = instances.list();
  for (const o of [...state.orgs].reverse() as SavedInstance[]) if (!known.some((k) => sameOrg(k.url, o.url))) instances.save(o);
  await restoredData.orgsTaken();
}
