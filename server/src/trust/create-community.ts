/**
 * createCommunity: schema-15 `createVtc` (src/services/vtc.ts), step for step,
 * except that the community's private keys are KEPT, encrypted at rest.
 *
 * Divergence D13 (docs/lp2ptoip-divergences.md). Schema 15's createVtc discards
 * the secret keys of both the community DID and its C-DID (the credential
 * issuer), so a community it creates can never sign a VMC. lp2ptoip later fixed
 * this by encrypting them with `encryptSecretKey`; this does the same, with the
 * instance's generated `community_key_secret` as the passphrase.
 *
 * Keep in step with createVtc; test/create-community.test.ts compares the rows
 * both produce. Retire this at the lp2ptoip sync.
 */
import type { DataSource } from '../../../src/db/data-source.js';
import * as identitiesRepo from '../../../src/db/repositories/identities-repo.js';
import type { Identity, IdentityRole } from '../../../src/db/repositories/identities-repo.js';
import * as governanceRepo from '../../../src/db/repositories/governance-repo.js';
import type { GovernanceRow } from '../../../src/db/repositories/governance-repo.js';
import * as membershipsRepo from '../../../src/db/repositories/memberships-repo.js';
import type { MembershipRow } from '../../../src/db/repositories/memberships-repo.js';
import * as statusListsRepo from '../../../src/db/repositories/status-lists-repo.js';
import type { StatusListRow } from '../../../src/db/repositories/status-lists-repo.js';
import * as relationshipsRepo from '../../../src/db/repositories/relationships-repo.js';
import * as keysRepo from '../../../src/db/repositories/keys-repo.js';
import { DidPeer4Method } from '../../../src/did/did-peer4-method.js';
import { generateUuid } from '../../../src/db/uuid-helpers.js';
import { DidManager } from '../../../src/services/did-manager.js';
import { encryptSecretKey } from '../../../src/keystore/sqlite-keystore.js';
import {
  checkCommunityNameAvailable,
  CreateVtcConflictError,
  CreateVtcNotFoundError,
  CreateVtcValidationError,
  type VtcKind,
} from '../../../src/services/vtc.js';

/** Same as src/services/vtc.ts (not exported there). */
const RESERVED_DECOY_INDICES = [0, 1, 2, 3];

export interface CreateCommunityInput {
  name: string;
  kind?: VtcKind;
  adminIdentityIds: number[];
  threshold?: number;
  parentCommunityId?: number;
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
  if (!input.name || !input.name.trim()) {
    throw new CreateVtcValidationError('name is required');
  }
  const kind: VtcKind = input.kind ?? 'vtc';
  if (kind !== 'vtc' && kind !== 'vtn') {
    throw new CreateVtcValidationError('kind must be one of: vtc, vtn');
  }
  if (!Array.isArray(input.adminIdentityIds) || input.adminIdentityIds.length === 0) {
    throw new CreateVtcValidationError('adminIdentityIds is required and must contain at least one identity id');
  }

  const n = input.adminIdentityIds.length;
  const m = input.threshold ?? 1;
  if (!Number.isInteger(m) || m < 1) {
    throw new CreateVtcValidationError('threshold must be a positive integer');
  }

  const avail = await checkCommunityNameAvailable(db, input.name);
  if (!avail.available) throw new CreateVtcConflictError(avail.message);

  // Founding admins: existing human VTAs with a routing handle (createVtc's rules).
  const admins: Identity[] = [];
  for (const adminId of input.adminIdentityIds) {
    const identity = await identitiesRepo.findById(db, adminId);
    if (!identity) throw new CreateVtcNotFoundError(`admin identity ${adminId} not found`);
    if (identity.role !== 'vta') {
      throw new CreateVtcValidationError(`admin identity ${adminId} is not a VTA (role=${identity.role})`);
    }
    if (identity.subjectKind !== 'human') {
      throw new CreateVtcValidationError(
        `admin identity ${adminId} (${identity.name ?? 'unnamed'}) has subject_kind=${identity.subjectKind ?? 'null'}; only human VTAs can be founding admins`,
      );
    }
    if (identity.peerId === null) {
      throw new CreateVtcValidationError(
        `admin identity ${adminId} (${identity.name ?? 'unnamed'}) has no peer/routing handle`,
      );
    }
    admins.push(identity);
  }

  // Additional founding admins need an established VRC with the creator.
  if (n > 1) {
    const creator = admins[0];
    const missing: string[] = [];
    for (let i = 1; i < admins.length; i++) {
      if (!(await relationshipsRepo.hasEstablishedVrcBetween(db, creator.uuid, admins[i].uuid))) {
        missing.push(admins[i].name ?? `id=${admins[i].id}`);
      }
    }
    if (missing.length > 0) {
      throw new CreateVtcValidationError(`Cannot add admin(s) without an established VRC: ${missing.join(', ')}.`);
    }
  }
  if (kind === 'vtc' && n > 1 && m > n) {
    throw new CreateVtcValidationError(`threshold (${m}) cannot exceed number of admins (${n})`);
  }

  if (input.parentCommunityId !== undefined) {
    const parent = await identitiesRepo.findById(db, input.parentCommunityId);
    if (!parent) throw new CreateVtcNotFoundError(`parent community identity ${input.parentCommunityId} not found`);
    if (parent.role !== 'vtn') {
      throw new CreateVtcValidationError(`parent community identity ${input.parentCommunityId} is not a VTN (role=${parent.role})`);
    }
  }

  // ── 1a. Community DID (did:peer:4, as createVtc) ────────────────────────
  const vtcKeys = await new DidPeer4Method().create();
  const communityDid = vtcKeys.did;
  const identityId = await identitiesRepo.create(db, {
    realDid: communityDid,
    role: kind as IdentityRole,
    custody: 'local',
    name: input.name.trim(),
  });
  const community = await identitiesRepo.findById(db, identityId);
  if (!community) throw new Error('createCommunity: community identity not found after creation');

  // 1b. did_documents row (identical to createVtc's raw insert)
  const now = Math.floor(Date.now() / 1000);
  const docUuid = generateUuid();
  await db.run(
    `INSERT INTO did_documents
       (identity_id, identity_uuid, did, method, document_json,
        is_primary, status, context_type, context_ref_id,
        uuid, recorded_by_node, created_at)
     VALUES (?, ?, ?, 'peer4', ?, 1, 'active', NULL, NULL, ?, ?, ?)`,
    identityId, community.uuid, communityDid,
    JSON.stringify(vtcKeys.document),
    docUuid,
    (db as { nodeId?: string }).nodeId ?? null,
    now,
  );
  const didDocId = (await db.get<{ id: number }>('SELECT id FROM did_documents WHERE uuid = ?', docUuid))?.id;

  // 1c. Ed25519 + X25519 keys: public AND encrypted secret (the D13 difference).
  for (const [keyType, pair] of [
    ['ed25519', vtcKeys.signingKeyPair],
    ['x25519', vtcKeys.agreementKeyPair],
  ] as const) {
    const enc = await encryptSecretKey(pair.secretKey, input.keyPassphrase);
    await keysRepo.createWithSecret(db, {
      identityId,
      identityUuid: community.uuid,
      didDocumentId: didDocId,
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
    const cDid = await didManager.createCommunityDid(identityId);
    const enc = await encryptSecretKey(cDid.signingKeyPair.secretKey, input.keyPassphrase);
    await db.run(
      `UPDATE keys SET encrypted_secret_key = ?, salt = ?, nonce = ?, auth_tag = ?
        WHERE did_document_id = ? AND key_type = 'ed25519'`,
      Buffer.from(enc.ciphertext), Buffer.from(enc.salt), Buffer.from(enc.nonce), Buffer.from(enc.authTag),
      cDid.didDocumentId,
    );
    credentialIssuerDid = cDid.did;
  } catch (err) {
    console.warn('[createCommunity] C-DID creation failed (non-fatal):', (err as Error)?.message ?? err);
  }

  // ── 2. governance row ─────────────────────────────────────────────────
  const governanceId = await governanceRepo.create(db, {
    communityIdentityId: identityId,
    communityIdentityUuid: community.uuid,
    adminThresholdM: m,
    adminThresholdN: n,
    policyRules: JSON.stringify({
      name: input.name.trim(),
      role: kind,
      adminUuids: admins.map((a) => a.uuid),
      adminVids: admins.map((a) => a.uuid),
      adminNames: admins.map((a) => a.name ?? a.uuid),
      threshold: m,
    }),
    parentCommunityId: input.parentCommunityId,
    parentCommunityUuid: input.parentCommunityId
      ? (await identitiesRepo.findById(db, input.parentCommunityId))?.uuid ?? undefined
      : undefined,
  });

  // ── 3. founding_admin memberships, immediately active ───────────────────
  const foundingAdmins: MembershipRow[] = [];
  for (const admin of admins) {
    const membershipId = await membershipsRepo.create(db, {
      memberIdentityId: admin.id,
      memberIdentityUuid: admin.uuid,
      communityIdentityId: identityId,
      communityIdentityUuid: community.uuid,
      role: 'founding_admin',
      status: 'active',
    });
    await membershipsRepo.approve(db, membershipId, null);
    try {
      await didManager.createMemberDid(admin.id, identityId);
    } catch (err) {
      console.warn('[createCommunity] M-DID skipped for admin', admin.id, ':', (err as Error).message);
    }
    const membership = await membershipsRepo.findById(db, membershipId);
    if (membership) foundingAdmins.push(membership);
  }

  // ── 4. revocation status list with pre-flipped decoy indices ────────────
  const statusListId = await statusListsRepo.create(db, {
    communityIdentityId: identityId,
    communityIdentityUuid: community.uuid,
    purpose: 'revocation',
  });
  const statusList = await statusListsRepo.findById(db, statusListId);
  if (!statusList) throw new Error('createCommunity: status list not found after creation');
  for (const slotIndex of RESERVED_DECOY_INDICES) {
    await statusListsRepo.flip(db, {
      statusListId,
      statusListUuid: statusList.uuid,
      slotIndex,
      value: 1,
      reason: 'reserved decoy — pre-flipped at mint',
    });
  }

  const identity = await identitiesRepo.findById(db, identityId);
  const governance = await governanceRepo.findById(db, governanceId);
  const finalStatusList = await statusListsRepo.findById(db, statusListId);
  if (!identity || !governance || !finalStatusList) throw new Error('createCommunity: failed to read back created rows');

  return { identity, did: communityDid, credentialIssuerDid, governance, foundingAdmins, statusList: finalStatusList };
}
