/**
 * Service: Profiles (Scenario 3 — "Manage Multiple Profiles").
 */

import type { DataSource } from '../db/data-source.js';
import { createHash, randomBytes } from 'node:crypto';

import * as profilesRepo from '../db/repositories/profiles-repo.js';
import type { ProfileVisibility } from '../db/repositories/profiles-repo.js';
import * as profileClaimsRepo from '../db/repositories/profile-claims-repo.js';
import type { ProfileClaimValueType, ProfileClaimDisclosure } from '../db/repositories/profile-claims-repo.js';
import * as identitiesRepo from '../db/repositories/identities-repo.js';
export type { ProfileRow, ProfileVisibility } from '../db/repositories/profiles-repo.js';

export class ProfileValidationError extends Error {}
export class ProfileNotFoundError extends Error {}

export function computeCommitment(claimValue: string, salt: string): string {
  return createHash('sha256').update(salt, 'utf8').update(claimValue, 'utf8').digest('hex');
}
export function generateSalt(): string {
  return randomBytes(16).toString('hex');
}
export function verifyCommitment(claimValue: string, salt: string, commitment: string): boolean {
  return computeCommitment(claimValue, salt) === commitment;
}

export interface CreateProfileInput { identityId: number; label: string; purpose?: string; visibility?: ProfileVisibility; }

export async function createProfile(db: DataSource, input: CreateProfileInput): Promise<profilesRepo.ProfileRow> {
  if (!input.identityId || !Number.isInteger(input.identityId)) throw new ProfileValidationError('identityId is required and must be an integer');
  if (!input.label || !input.label.trim()) throw new ProfileValidationError('label is required');
  const identity = await identitiesRepo.findById(db, input.identityId);
  if (!identity) throw new ProfileNotFoundError(`identity ${input.identityId} not found`);
  const existingCount = await profilesRepo.countForIdentity(db, input.identityId);
  const isDefault = existingCount === 0;
  const id = await profilesRepo.create(db, { identityId: input.identityId, identityUuid: identity.uuid, label: input.label.trim(), purpose: input.purpose, visibility: input.visibility, isDefault });
  return (await profilesRepo.findById(db, id))!;
}

export async function listProfiles(db: DataSource, identityId: number): Promise<profilesRepo.ProfileRow[]> {
  return profilesRepo.findForIdentity(db, identityId);
}

export async function getProfile(db: DataSource, id: number): Promise<profilesRepo.ProfileRow> {
  const profile = await profilesRepo.findById(db, id);
  if (!profile) throw new ProfileNotFoundError(`profile ${id} not found`);
  return profile;
}

export interface UpdateProfileInput { label?: string; purpose?: string | null; visibility?: ProfileVisibility; setDefault?: boolean; }

export async function updateProfile(db: DataSource, id: number, input: UpdateProfileInput): Promise<profilesRepo.ProfileRow> {
  const profile = await profilesRepo.findById(db, id);
  if (!profile) throw new ProfileNotFoundError(`profile ${id} not found`);
  if (input.label !== undefined && !input.label.trim()) throw new ProfileValidationError('label cannot be empty');
  await profilesRepo.update(db, id, { label: input.label?.trim(), purpose: input.purpose, visibility: input.visibility });
  if (input.setDefault) await profilesRepo.setDefault(db, id, profile.identityId);
  return (await profilesRepo.findById(db, id))!;
}

export async function removeProfile(db: DataSource, id: number): Promise<void> {
  const profile = await profilesRepo.findById(db, id);
  if (!profile) throw new ProfileNotFoundError(`profile ${id} not found`);
  const siblings = await profilesRepo.findForIdentity(db, profile.identityId);
  if (siblings.length <= 1) throw new ProfileValidationError('cannot remove the last profile for an identity');
  await profilesRepo.remove(db, id);
  if (profile.isDefault) {
    const remaining = await profilesRepo.findForIdentity(db, profile.identityId);
    if (remaining.length > 0) await profilesRepo.setDefault(db, remaining[0].id, profile.identityId);
  }
}

export interface AddClaimInput { profileId: number; claimKey: string; claimValue?: string | null; valueType?: ProfileClaimValueType; disclosure?: ProfileClaimDisclosure; displayOrder?: number; }

export async function addClaim(db: DataSource, input: AddClaimInput): Promise<profileClaimsRepo.ProfileClaimRow> {
  if (!input.profileId || !Number.isInteger(input.profileId)) throw new ProfileValidationError('profileId is required and must be an integer');
  if (!input.claimKey || !input.claimKey.trim()) throw new ProfileValidationError('claimKey is required');
  const profile = await profilesRepo.findById(db, input.profileId);
  if (!profile) throw new ProfileNotFoundError(`profile ${input.profileId} not found`);
  if (await profileClaimsRepo.findByKey(db, input.profileId, input.claimKey.trim())) throw new ProfileValidationError(`claim "${input.claimKey}" already exists on profile ${input.profileId}`);
  const disclosure = input.disclosure ?? 'discretionary';
  let commitment: string | null = null;
  let salt: string | null = null;
  if (disclosure === 'zkp_only' && input.claimValue) { salt = generateSalt(); commitment = computeCommitment(input.claimValue, salt); }
  const id = await profileClaimsRepo.create(db, { profileId: input.profileId, profileUuid: profile.uuid, claimKey: input.claimKey.trim(), claimValue: input.claimValue ?? null, valueType: input.valueType, disclosure, commitment, salt, displayOrder: input.displayOrder });
  return (await profileClaimsRepo.findById(db, id))!;
}

export async function listClaims(db: DataSource, profileId: number): Promise<profileClaimsRepo.ProfileClaimRow[]> {
  return profileClaimsRepo.findForProfile(db, profileId);
}

export interface UpdateClaimInput { claimValue?: string | null; valueType?: ProfileClaimValueType; disclosure?: ProfileClaimDisclosure; displayOrder?: number; }

export async function updateClaim(db: DataSource, id: number, input: UpdateClaimInput): Promise<profileClaimsRepo.ProfileClaimRow> {
  const claim = await profileClaimsRepo.findById(db, id);
  if (!claim) throw new ProfileNotFoundError(`profile_claim ${id} not found`);
  const nextDisclosure = input.disclosure ?? claim.disclosure;
  const nextValue = input.claimValue !== undefined ? input.claimValue : claim.claimValue;
  let commitment: string | null | undefined = undefined;
  let salt: string | null | undefined = undefined;
  if (nextDisclosure === 'zkp_only' && nextValue) { salt = generateSalt(); commitment = computeCommitment(nextValue, salt); } else if (nextDisclosure !== 'zkp_only') { commitment = null; salt = null; }
  await profileClaimsRepo.update(db, id, { claimValue: input.claimValue, valueType: input.valueType, disclosure: input.disclosure, displayOrder: input.displayOrder, commitment, salt });
  return (await profileClaimsRepo.findById(db, id))!;
}

export async function removeClaim(db: DataSource, id: number): Promise<void> {
  const claim = await profileClaimsRepo.findById(db, id);
  if (!claim) throw new ProfileNotFoundError(`profile_claim ${id} not found`);
  await profileClaimsRepo.remove(db, id);
}

export interface ProfileCardClaim { key: string; value: string | null; valueType: ProfileClaimValueType; disclosure: ProfileClaimDisclosure; commitment?: string; }
export interface ProfileCard { profileId: number; identityId: number; label: string; purpose: string | null; visibility: ProfileVisibility; claims: ProfileCardClaim[]; }

export async function getProfileCard(db: DataSource, profileId: number, requestedKeys: string[] = []): Promise<ProfileCard> {
  const profile = await profilesRepo.findById(db, profileId);
  if (!profile) throw new ProfileNotFoundError(`profile ${profileId} not found`);
  const requested = new Set(requestedKeys);
  const allClaims = await profileClaimsRepo.findForProfile(db, profileId);
  const claims: ProfileCardClaim[] = [];
  for (const claim of allClaims) {
    if (claim.disclosure === 'never') continue;
    if (claim.disclosure === 'zkp_only') { claims.push({ key: claim.claimKey, value: null, valueType: claim.valueType, disclosure: claim.disclosure, commitment: claim.commitment ?? undefined }); continue; }
    if (claim.disclosure === 'discretionary' && !requested.has(claim.claimKey)) continue;
    claims.push({ key: claim.claimKey, value: claim.claimValue, valueType: claim.valueType, disclosure: claim.disclosure });
  }
  return { profileId: profile.id, identityId: profile.identityId, label: profile.label, purpose: profile.purpose, visibility: profile.visibility, claims };
}

// ── DTG RCard / JCard ──────────────────────────────────────────────────────
export { profileToJCard, buildRCard } from './dtg/rcard.js';