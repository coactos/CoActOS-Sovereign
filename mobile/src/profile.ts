/**
 * Profile client for the device shell (P4).
 *
 * Wraps the embedded agent's `names.*` and `profiles.*` ops
 * (`device-shell/www/nodejs/index.js`) — the stack's profile and name domains:
 * your identity's profiles, their claims, the default public profile, and the
 * human-readable names registered for you on a utility server. Device only.
 */
import { request } from './agent';

/** The active identity (the VTA). */
export interface IdentitySummary { did?: string; name?: string | null }

export interface ProfileRow {
  uuid: string; label: string; purpose: string | null; visibility: string;
  isDefault: boolean; createdAt: number | null; updatedAt: number | null;
}
export interface ProfileClaim {
  uuid: string; profileUuid: string; claimKey: string; claimValue: string | null;
  valueType: string; disclosure: string; commitment: string | null; displayOrder: number;
}
export interface RegisteredName { name: string; namespace: string; did?: string }
/** What a resolved agent name points at (the identity behind it). */
export interface ResolvedName { did?: string; identityUuid?: string }
export interface ProfileSyncStatus { pending: boolean; lastError: string | null }

export const profile = {
  identity: () => request<IdentitySummary | null>('identityCurrent', {}),
  listProfiles: () => request<ProfileRow[]>('profilesList', {}),
  createProfile: (input: { label: string; purpose?: string; visibility?: string }) =>
    request<ProfileRow>('profilesCreate', input),
  updateProfile: (uuid: string, input: { label?: string; purpose?: string | null; visibility?: string; setDefault?: boolean }) =>
    request<ProfileRow>('profilesUpdate', { uuid, ...input }),
  removeProfile: (uuid: string) => request<{ ok: true }>('profilesRemove', { uuid }),
  claims: (profileUuid: string) => request<ProfileClaim[]>('profilesClaims', { profileUuid }),
  addClaim: (input: { profileUuid: string; claimKey: string; claimValue?: string | null; disclosure?: string }) =>
    request<ProfileClaim>('profilesAddClaim', input),
  removeClaim: (claimUuid: string) => request<{ ok: true }>('profilesRemoveClaim', { claimUuid }),
  syncStatus: () => request<ProfileSyncStatus>('profilesSyncStatus', {}),
  listNames: () => request<RegisteredName[]>('namesList', {}),
  registerName: (input: { name: string; namespace: string; profileUuid?: string }) =>
    request<unknown>('namesRegister', input),
  revokeName: (input: { name: string; namespace: string }) => request<unknown>('namesRevoke', input),
  /** Resolve an agent name (`name@namespace`) to the identity it belongs to. */
  resolveName: (nameUri: string) => request<ResolvedName | null>('namesResolve', { nameUri }),
};
