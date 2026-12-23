/**
 * Profile client for the device shell (P4).
 *
 * Wraps the embedded agent's `profiles.*` ops (`device-shell/www/nodejs/index.js`):
 * your identity's profiles, their details and which one is the default. Device only.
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
  updateClaim: (claimUuid: string, input: { claimValue?: string | null; disclosure?: string }) =>
    request<ProfileClaim>('profilesUpdateClaim', { claimUuid, ...input }),
  removeClaim: (claimUuid: string) => request<{ ok: true }>('profilesRemoveClaim', { claimUuid }),
  syncStatus: () => request<ProfileSyncStatus>('profilesSyncStatus', {}),
};
