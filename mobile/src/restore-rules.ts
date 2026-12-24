/** Restoring an identity: finding it at an organization, and what to ask before that organization is sent anything. */
import { challengeIsFrom, skillKey, type InstanceClient, type MyOrgProfile, type MySkills, type RestoreProof, type SharedProfile, type SharedSkill } from '@coactos/client-core';
import type { RestoreState } from './personal-space';

/** An organization's address as a person types it: `acme.example.com`, or any page on it. Some browsers accept a space in it, as %20. */
export function orgAddress(typed: string): string {
  const t = typed.trim();
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(t) ? t : `https://${t}`);
    if (!/^https?:$/.test(u.protocol) || !u.hostname || u.hostname.includes('%')) throw new Error();
    return u.origin;
  } catch { throw new Error('That does not look like an address. It should be like https://acme.example.com.'); }
}

const statusOf = (e: unknown) => (e as { status?: number }).status;

/** Turns "could not connect" and "that is some other site" into something a person can act on. */
export async function organizationAt(api: Pick<InstanceClient, 'info'>, address: string): Promise<{ orgName: string }> {
  const host = new URL(address).host;
  let info: Awaited<ReturnType<InstanceClient['info']>> | null = null;
  try { info = await api.info(); } catch (e) {
    if (statusOf(e) === 0 || (statusOf(e) ?? 0) >= 500) throw new Error(`${host} could not be reached. Check the address and your connection, then try again. Nothing was changed.`);
  }
  if (!info || typeof info !== 'object' || !('domain' in info)) throw new Error(`There is no CoActOS organization at ${host}. Check the address.`);
  return { orgName: info.orgName || host };
}

/** The identity these words belong to, with its log, as one organization has them. `prove` signs with the words' keys. */
export async function findIdentity(
  api: Pick<InstanceClient, 'restoreChallenge' | 'restoreIdentity'>,
  prove: (challenge: { domain: string; nonce: string }) => Promise<{ proofs: RestoreProof[] }>, address: string, orgName: string,
): Promise<{ did: string; log: string[] }> {
  try {
    const { nonce, domain } = await api.restoreChallenge().catch((e) => {
      if (statusOf(e) !== 404) throw e;
      throw new Error(`${orgName} needs a newer version of CoActOS on its server before your words can be used there. Ask its admins to update it, try another of your organizations, or use a backup file.`);
    });
    // What is signed is good at this organization only.
    if (!challengeIsFrom(address, domain)) throw new Error(`${new URL(address).host} answers for another address, ${domain}. Check which one is your organization's.`);
    const { proofs } = await prove({ nonce, domain });
    try {
      const { did, rotationLog } = await api.restoreIdentity({ nonce, proofs });
      return { did, log: rotationLog };
    } catch (e) { if (statusOf(e) !== 404) throw e; }
  } catch (e) {
    if (statusOf(e) === 429) throw new Error(`${orgName} has had too many tries. Wait a minute, then try again.`);
    if (statusOf(e) === 0) throw new Error(`${orgName} stopped answering. Check your connection, then try again. Nothing was changed.`);
    throw e;
  }
  throw new Error(`${orgName} does not know an identity with these words. The words are valid, but they may be for another identity, or you may not have joined ${orgName} with it. Try the address of an organization you did join.`);
}

const skillsText = (list: readonly SharedSkill[]) => JSON.stringify(list.map((s) => [skillKey(s.name), s.mastery, s.category.trim(), s.description.trim()]).sort());
/** The same to anyone who sees it; the id is only the phone's own. */
export const sameProfile = (a: SharedProfile | null, b: SharedProfile | null): boolean => {
  const text = (p: SharedProfile | null) => p && JSON.stringify([p.label, p.purpose, p.details.map((d) => [d.key, d.value]).sort()]);
  return text(a) === text(b);
};

export interface OnThisPhone {
  /** What this organization would be sent now. */
  skills: readonly SharedSkill[]; profile: SharedProfile | null;
  /** The last profile revision this phone knows it was sent. */
  profileRevision: number;
}

/** What an organization has that is newer than what was restored, and would be replaced by the next send. */
export function toSettle(state: Pick<RestoreState, 'skillRevision'>, held: { skills: MySkills; profile: MyOrgProfile }, here: OnThisPhone): { skills: boolean; profile: boolean } {
  return {
    skills: held.skills.revision > state.skillRevision && skillsText(held.skills.skills) !== skillsText(here.skills),
    profile: held.profile.profile !== null && held.profile.revision > here.profileRevision && !sameProfile(held.profile.profile, here.profile),
  };
}
