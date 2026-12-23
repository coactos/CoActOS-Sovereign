/**
 * The profile a person shows in an organization. The phone holds all their profiles and
 * sends each organization the one chosen for it, with only the details marked to share.
 */
import { OrgSync, type OrgSyncPorts } from './org-sync.js';

export interface SharedProfileDetail { key: string; value: string }
/** Exactly what an organization is sent, and what its members see. */
export interface SharedProfile { uuid: string; label: string; purpose: string; details: SharedProfileDetail[] }
/** A copy sent by an app from before profiles were chosen per organization. Only its owner can read it. */
export interface EarlierProfile { uuid: string; label: string; purpose: string; details: SharedProfileDetail[] }
export interface MyOrgProfile {
  did: string; displayName: string;
  revision: number; syncedAt: string | null; profile: SharedProfile | null;
  earlier: EarlierProfile[];
}

/** The parts of the phone's own records this needs. */
export interface DeviceProfile { uuid: string; label: string; purpose: string | null; isDefault: boolean }
export interface DeviceProfileDetail { claimKey: string; claimValue: string | null; disclosure: string }

/** `always` is the one marking that means "show this to whoever sees the profile"; every other one is private. */
export const isShared = (d: Pick<DeviceProfileDetail, 'disclosure'>): boolean => d.disclosure === 'always';

export function sharedProfile(p: DeviceProfile, details: readonly DeviceProfileDetail[]): SharedProfile {
  return {
    uuid: p.uuid, label: p.label, purpose: p.purpose ?? '',
    details: details.filter((d) => isShared(d) && d.claimValue).map((d) => ({ key: d.claimKey, value: d.claimValue! })),
  };
}

/**
 * The profile an organization gets: the chosen one, or the default when none was chosen
 * (or the chosen one is gone). Null when there is no clear default: then nothing is sent
 * and the person is asked.
 */
export function profileFor<P extends DeviceProfile>(profiles: readonly P[], chosenUuid: string | null): { profile: P; chosen: boolean } | null {
  const chosen = profiles.find((p) => p.uuid === chosenUuid);
  if (chosen) return { profile: chosen, chosen: true };
  const defaults = profiles.filter((p) => p.isDefault);
  return defaults.length === 1 ? { profile: defaults[0], chosen: false } : null;
}

export interface ProfileSnapshot { revision: number; profile: SharedProfile; /** Every profile on this phone. Never sent as it is. */ onDevice: string[] }
export interface ProfileSend { revision: number; profile: SharedProfile; /** Copies already there whose original is on the phone, so they can go. */ held: string[] }

export class ProfileSync extends OrgSync<ProfileSnapshot> {
  constructor(ports: Omit<OrgSyncPorts<ProfileSnapshot>, 'send' | 'newerThere'> & {
    /** What the organization has of this person now. */
    current(org: string): Promise<Pick<MyOrgProfile, 'profile' | 'earlier'>>;
    send(org: string, body: ProfileSend): Promise<{ applied: boolean; revision: number }>;
  }) {
    super({
      ...ports,
      newerThere: 'This organization already has a newer copy of your profile.',
      send: async (org, { revision, profile: p, onDevice }) => {
        const there = await ports.current(org);
        // Only ids the organization already has are mentioned, so it never learns of the other profiles.
        const held = [...there.earlier.map((e) => e.uuid), ...(there.profile ? [there.profile.uuid] : [])].filter((u) => onDevice.includes(u));
        const profile = { uuid: p.uuid, label: p.label, purpose: p.purpose, details: p.details.map(({ key, value }) => ({ key, value })) };
        return ports.send(org, { revision, profile, held: [...new Set(held)] });
      },
    });
  }
}
