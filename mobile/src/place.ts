/**
 * What the pull-down at the top has selected: the Personal Space, or one organization.
 * The Personal Space belongs to the person and this device, so it is there with no
 * organization joined or reachable.
 */
/** Stored in place of an organization's address while the Personal Space is selected. */
export const PERSONAL_PLACE = 'personal';

export type Place<O> = { kind: 'personal' } | { kind: 'org'; org: O } | { kind: 'none' };

/** The place a saved choice stands for. An organization that is no longer joined falls back to the first one. */
export function placeFor<O extends { url: string }>(saved: string | null, orgs: readonly O[]): Place<O> {
  if (saved === PERSONAL_PLACE) return { kind: 'personal' };
  const org = orgs.find((o) => o.url === saved) ?? orgs[0];
  return org ? { kind: 'org', org } : { kind: 'none' };
}

/** Where the first tab leads: the Lobby of the organization, or the Personal Space itself. */
export const homeOf = (saved: string | null): '/personal' | '/spaces' => (saved === PERSONAL_PLACE ? '/personal' : '/spaces');
