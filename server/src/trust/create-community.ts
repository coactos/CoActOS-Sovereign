/**
 * createCommunity — creates a community (VTN/VTC) on the stack (schema 24,
 * UUID-first): the community DID, its did_documents + keys (the C-DID's secret
 * kept encrypted at rest = divergence D13, option (a) instance-held issuer key),
 * governance, founding-admin memberships, and the revocation status list.
 *
 * Uses the stack's repos/services throughout; the community signing key is kept
 * encrypted with the instance's `community_key_secret`, so the instance can
 * issue VMCs to members who join later.
 */
import type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import type { Identity, IdentityRole } from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import * as didDocumentsRepo from '@p2p-trust-stack/core/db/repositories/did-documents-repo.js';
import * as governanceRepo from '@p2p-trust-stack/core/db/repositories/governance-repo.js';
import type { GovernanceRow } from '@p2p-trust-stack/core/db/repositories/governance-repo.js';
import * as membershipsRepo from '@p2p-trust-stack/core/db/repositories/memberships-repo.js';
import type { MembershipRow } from '@p2p-trust-stack/core/db/repositories/memberships-repo.js';
import * as statusListsRepo from '@p2p-trust-stack/core/db/repositories/status-lists-repo.js';
import type { StatusListRow } from '@p2p-trust-stack/core/db/repositories/status-lists-repo.js';
import * as relationshipsRepo from '@p2p-trust-stack/core/db/repositories/relationships-repo.js';
import * as keysRepo from '@p2p-trust-stack/core/db/repositories/keys-repo.js';
import { DidPeer4Method } from '@p2p-trust-stack/core/did/did-peer4-method.js';
import { DidManager } from '@p2p-trust-stack/core/services/did-manager.js';
import { encryptSecretKey } from '@p2p-trust-stack/core/keystore/sqlite-keystore.js';
import {
  checkCommunityNameAvailable,
  CreateVtcConflictError,
  CreateVtcNotFoundError,
  CreateVtcValidationError,
  type VtcKind,
} from '@p2p-trust-stack/core/services/vtc.js';

/** Same as src/services/vtc.ts (not exported there). */
const RESERVED_DECOY_INDICES = [0, 1, 2, 3];

export interface CreateCommunityInput {
  name: string;
  kind?: VtcKind;
  adminIdentityUuids: string[];
  threshold?: number;
  parentCommunityUuid?: string;
  /** Passphrase that encrypts the community's secret keys (instance `community_key_secret`). */
  keyPassphrase: string;
}

export interface CreateCommunityResult {
  identity: Identity;
  did: string;
  credentialIssuerDid: string | null;
  governance: GovernanceRow;
  foundingAdmins: MembershipRow[];
  statusList: StatusListRow;
}

export async function createCommunity(db: DataSource, input: CreateCommunityInput): Promise<CreateCommunityResult> {
  if (!input.keyPassphrase) throw new CreateVtcValidationError('keyPassphrase is required');
  if (!input.name || !input.name.trim()) throw new CreateVtcValidationError('name is required');
  const kind: VtcKind = input.kind ?? 'vtc';
  if (kind !== 'vtc' && kind !== 'vtn') throw new CreateVtcValidationError('kind must be one of: vtc, vtn');
  if (!Array.isArray(input.adminIdentityUuids) || input.adminIdentityUuids.length === 0) {
    throw new CreateVtcValidationError('adminIdentityUuids is required and must contain at least one identity');
  }

  const n = input.adminIdentityUuids.length;
  const m = input.threshold ?? 1;
  if (!Number.isInteger(m) || m < 1) throw new CreateVtcValidationError('threshold must be a positive integer');

  const avail = await checkCommunityNameAvailable(db, input.name);
  if (!avail.available) throw new CreateVtcConflictError(avail.message);

  // Founding admins: existing human VTAs with a routing handle (createVtc's rules).
  const admins: Identity[] = [];
  for (const adminUuid of input.adminIdentityUuids) {
    const identity = await identitiesRepo.findByUuid(db, adminUuid);
    if (!identity) throw new CreateVtcNotFoundError(`admin identity ${adminUuid} not found`);
    if (identity.role !== 'vta') throw new CreateVtcValidationError(`admin identity ${adminUuid} is not a VTA (role=${identity.role})`);
    if (identity.subjectKind !== 'human') {
      throw new CreateVtcValidationError(
        `admin identity ${adminUuid} (${identity.name ?? 'unnamed'}) has subject_kind=${identity.subjectKind ?? 'null'}; only human VTAs can be founding admins`,
      );
    }
    if (!(await identitiesRepo.hasAnyEndpoint(db, identity.uuid))) {
      throw new CreateVtcValidationError(`admin identity ${adminUuid} (${identity.name ?? 'unnamed'}) has no peer/routing handle`);
    }
    admins.push(identity);
  }

  // Additional founding admins need an established VRC with the creator.
  if (n > 1) {
    const creator = admins[0];
    const missing: string[] = [];
    for (let i = 1; i < admins.length; i++) {
      if (!(await relationshipsRepo.hasEstablishedVrcBetween(db, creator.uuid, admins[i].uuid))) {
        missing.push(admins[i].name ?? `uuid=${admins[i].uuid}`);
      }
    }
    if (missing.length > 0) throw new CreateVtcValidationError(`Cannot add admin(s) without an established VRC: ${missing.join(', ')}.`);
  }
  if (kind === 'vtc' && n > 1 && m > n) throw new CreateVtcValidationError(`threshold (${m}) cannot exceed number of admins (${n})`);

  if (input.parentCommunityUuid !== undefined) {
    const parent = await identitiesRepo.findByUuid(db, input.parentCommunityUuid);
    if (!parent) throw new CreateVtcNotFoundError(`parent community identity ${input.parentCommunityUuid} not found`);
    if (parent.role !== 'vtn') throw new CreateVtcValidationError(`parent community identity ${input.parentCommunityUuid} is not a VTN (role=${parent.role})`);
  }

  // ── 1a. Community DID (did:peer:4) + identity row ───────────────────────
  const vtcKeys = await new DidPeer4Method().create();
  const communityDid = vtcKeys.did;
  const communityUuid = await identitiesRepo.create(db, {
    realDid: communityDid,
    role: kind as IdentityRole,
    custody: 'local',
    name: input.name.trim(),
  });
  const community = await identitiesRepo.findByUuid(db, communityUuid);
  if (!community) throw new Error('createCommunity: community identity not found after creation');

  // 1b. did_documents row
  const docUuid = await didDocumentsRepo.create(db, {
    identityUuid: community.uuid,
    did: communityDid,
    method: 'peer4',
    documentJson: JSON.stringify(vtcKeys.document),
    isPrimary: true,
  });

  // 1c. Ed25519 + X25519 keys: public AND encrypted secret (the D13 difference).
  for (const [keyType, pair] of [
    ['ed25519', vtcKeys.signingKeyPair],
    ['x25519', vtcKeys.agreementKeyPair],
  ] as const) {
    const enc = await encryptSecretKey(pair.secretKey, input.keyPassphrase);
    await keysRepo.createWithSecret(db, {
      identityUuid: community.uuid,
      didDocumentUuid: docUuid,
      keyType,
      publicKey: pair.publicKey,
      encryptedSecretKey: enc.ciphertext,
      salt: enc.salt,
      nonce: enc.nonce,
      authTag: enc.authTag,
    });
  }

  // 1d. C-DID (credential issuer): keep its signing key too.
  const didManager = new DidManager(db);
  let credentialIssuerDid: string | null = null;
  try {
    const cDid = await didManager.createCommunityDid(community.uuid);
    const enc = await encryptSecretKey(cDid.signingKeyPair.secretKey, input.keyPassphrase);
    await db.run(
      `UPDATE keys SET encrypted_secret_key = ?, salt = ?, nonce = ?, auth_tag = ?
        WHERE did_document_uuid = ? AND key_type = 'ed25519'`,
      Buffer.from(enc.ciphertext), Buffer.from(enc.salt), Buffer.from(enc.nonce), Buffer.from(enc.authTag),
      cDid.didDocumentUuid,
    );
    credentialIssuerDid = cDid.did;
  } catch (err) {
    console.warn('[createCommunity] C-DID creation failed (non-fatal):', (err as Error)?.message ?? err);
  }

  // ── 2. governance row ─────────────────────────────────────────────────
  const governanceUuid = await governanceRepo.create(db, {
    communityIdentityUuid: community.uuid,
    adminThresholdM: m,
    adminThresholdN: n,
    parentCommunityUuid: input.parentCommunityUuid,
  });

  // ── 3. founding_admin memberships, immediately active ───────────────────
  const foundingAdmins: MembershipRow[] = [];
  for (const admin of admins) {
    const membershipUuid = await membershipsRepo.create(db, {
      memberIdentityUuid: admin.uuid,
      communityIdentityUuid: community.uuid,
      role: 'founding_admin',
      status: 'active',
    });
    await membershipsRepo.approve(db, membershipUuid, null);
    try {
      await didManager.createMemberDid(admin.uuid, community.uuid);
    } catch (err) {
      console.warn('[createCommunity] M-DID skipped for admin', admin.uuid, ':', (err as Error).message);
    }
    const membership = await membershipsRepo.findByUuid(db, membershipUuid);
    if (membership) foundingAdmins.push(membership);
  }

  // ── 4. revocation status list with pre-flipped decoy indices ────────────
  const statusListUuid = await statusListsRepo.create(db, {
    communityIdentityUuid: community.uuid,
    purpose: 'revocation',
  });
  const statusList = await statusListsRepo.findByUuid(db, statusListUuid);
  if (!statusList) throw new Error('createCommunity: status list not found after creation');
  for (const slotIndex of RESERVED_DECOY_INDICES) {
    await statusListsRepo.flip(db, {
      statusListUuid: statusList.uuid,
      slotIndex,
      value: 1,
      reason: 'reserved decoy - pre-flipped at mint',
    });
  }

  const identity = await identitiesRepo.findByUuid(db, community.uuid);
  const governance = await governanceRepo.findByUuid(db, governanceUuid);
  const finalStatusList = await statusListsRepo.findByUuid(db, statusListUuid);
  if (!identity || !governance || !finalStatusList) throw new Error('createCommunity: failed to read back created rows');

  return { identity, did: communityDid, credentialIssuerDid, governance, foundingAdmins, statusList: finalStatusList };
}
