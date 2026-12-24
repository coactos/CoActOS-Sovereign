/** What an organization has of the person's profile. */
import type { MyOrgProfile } from '@coactos/client-core';
import { openOrg } from './session';

export async function orgProfileOf(org: string): Promise<MyOrgProfile> {
  const s = await openOrg(org);
  try { return await s.api.myProfile(await s.token()); } catch (e) {
    if ((e as { status?: number }).status === 404) throw new Error('This organization’s server needs an update before it can take your profile.');
    throw e;
  }
}
