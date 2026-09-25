/**
 * Verified Membership Credentials (VMCs) for the org VTN and formal groups (VTCs).
 *
 * Issued by the community's credential-issuer DID (its C-DID, whose key the
 * instance keeps encrypted; divergence D13), in the DTG MembershipCredential
 * shape (memberOf / membershipRole / membershipSince, as src/services/dtg/dtg-vmc.ts)
 * plus a status-list entry so the credential can be revoked. Stored in the
 * instance trust DB and delivered to the member's own device.
 */
import type { DataSource } from '../../../src/db/data-source.js';
import * as identitiesRepo from '../../../src/db/repositories/identities-repo.js';
import type { Identity } from '../../../src/db/repositories/identities-repo.js';
import * as membershipsRepo from '../../../src/db/repositories/memberships-repo.js';
import * as credentialsRepo from '../../../src/db/repositories/credentials-repo.js';
import * as statusListsRepo from '../../../src/db/repositories/status-lists-repo.js';
import { buildDtgCredential, type DtgCredentialVc } from '../../../src/services/dtg-credential.js';
import { decryptSecretKey } from '../../../src/keystore/sqlite-keystore.js';

export interface CommunitySigner {
  issuerDid: string;
  communityDid: string;
  secretKey: Uint8Array;
}

// Decrypting a community key runs Argon2id; keep the result for the process lifetime.
const signerCache = new Map<number, Promise<CommunitySigner>>();

/** The community's credential-issuer (C-DID) key, decrypted with the instance's community-key secret. */
export function communitySigner(db: DataSource, communityIdentityId: number, passphrase: string): Promise<CommunitySigner> {
  let p = signerCache.get(communityIdentityId);
  if (!p) {
    p = (async () => {
      const primary = await db.get<{ did: string }>(
        'SELECT did FROM did_documents WHERE identity_id = ? AND is_primary = 1', communityIdentityId,
      );
      const row = await db.get<{ did: string; encrypted_secret_key: Uint8Array; salt: Uint8Array; nonce: Uint8Array; auth_tag: Uint8Array }>(
        `SELECT d.did, k.encrypted_secret_key, k.salt, k.nonce, k.auth_tag
           FROM did_documents d JOIN keys k ON k.did_document_id = d.id
          WHERE d.identity_id = ? AND d.context_type = 'community' AND k.key_type = 'ed25519'
            AND k.encrypted_secret_key IS NOT NULL
          ORDER BY d.id LIMIT 1`, communityIdentityId,
      );
      if (!primary || !row) throw new Error(`community ${communityIdentityId} has no credential-issuer key`);
      const secretKey = await decryptSecretKey(
        { ciphertext: row.encrypted_secret_key, salt: row.salt, nonce: row.nonce, authTag: row.auth_tag }, passphrase,
      );
      return { issuerDid: row.did, communityDid: primary.did, secretKey };
    })();
    p.catch(() => signerCache.delete(communityIdentityId));
    signerCache.set(communityIdentityId, p);
  }
  return p;
}

export interface IssuedVmc {
  credentialId: number;
  credentialUuid: string;
  vc: DtgCredentialVc;
}

/**
 * Admit `member` to `community` (creating the membership if needed) and issue
 * its VMC. Idempotent for an already-active membership that already has one.
 */
export async function admitWithCredential(
  tx: DataSource,
  input: { community: Identity; member: Identity; memberDid: string; role: string; passphrase: string },
): Promise<IssuedVmc> {
  const { community, member } = input;
  let membership = await membershipsRepo.findByPair(tx, member.id, community.id);
  if (membership?.status === 'active' && membership.membershipCredentialId) {
    const existing = await credentialsRepo.findById(tx, membership.membershipCredentialId);
    if (existing?.status === 'issued' && existing.w3cVcJson) {
      return { credentialId: existing.id, credentialUuid: existing.uuid, vc: JSON.parse(existing.w3cVcJson) };
    }
  }
  if (!membership) {
    const id = await membershipsRepo.create(tx, {
      memberIdentityId: member.id, memberIdentityUuid: member.uuid,
      communityIdentityId: community.id, communityIdentityUuid: community.uuid,
      role: input.role, status: 'pending',
    });
    membership = (await membershipsRepo.findById(tx, id))!;
  } else if (membership.status === 'revoked') {
    await tx.run("UPDATE memberships SET status = 'pending', role = ?, revoked_at = NULL WHERE id = ?", input.role, membership.id);
  }

  const signer = await communitySigner(tx, community.id, input.passphrase);
  const statusList = await statusListsRepo.findForCommunity(tx, community.id, 'revocation');
  if (!statusList) throw new Error(`community ${community.id} has no revocation status list`);
  const slot = await statusListsRepo.allocateNextIndex(tx, statusList.id);
  const now = Math.floor(Date.now() / 1000);

  const vc = buildDtgCredential({
    subtype: 'MembershipCredential',
    id: `urn:uuid:${globalThis.crypto.randomUUID()}`,
    issuerDid: signer.issuerDid,
    subjectDid: input.memberDid,
    claim: {
      memberOf: signer.communityDid,
      membershipRole: input.role,
      membershipSince: new Date(now * 1000).toISOString(),
      credentialStatus: { statusPurpose: 'revocation', statusList: statusList.uuid, statusListIndex: slot },
    },
    validFrom: now,
    verificationMethod: `${signer.issuerDid}#key-1`,
    signerSecretKey: signer.secretKey,
  });

  const credentialId = await credentialsRepo.create(tx, {
    vcType: 'vmc',
    issuerIdentityId: community.id,
    issuerIdentityUuid: community.uuid,
    subjectIdentityId: member.id,
    subjectIdentityUuid: member.uuid,
    w3cVcJson: JSON.stringify(vc),
    claim: JSON.stringify({ memberOf: signer.communityDid, membershipRole: input.role }),
    validFrom: now,
  });
  await credentialsRepo.setStatusListSlot(tx, credentialId, statusList.id, slot);
  await membershipsRepo.approve(tx, membership.id, credentialId);
  const row = await credentialsRepo.findById(tx, credentialId);
  await tx.run('UPDATE memberships SET membership_credential_uuid = ? WHERE id = ?', row!.uuid, membership.id);
  return { credentialId, credentialUuid: row!.uuid, vc };
}

/** End a membership: revoke its VMC (status-list flip) and the membership row. */
export async function removeWithRevocation(tx: DataSource, input: { community: Identity; member: Identity; reason: string }) {
  const membership = await membershipsRepo.findByPair(tx, input.member.id, input.community.id);
  if (!membership || membership.status === 'revoked') return false;
  if (membership.membershipCredentialId) {
    const cred = await credentialsRepo.findById(tx, membership.membershipCredentialId);
    if (cred && cred.status !== 'revoked') {
      await credentialsRepo.updateStatus(tx, cred.id, 'revoked');
      if (cred.statusListId !== null && cred.statusListIndex !== null) {
        const list = await statusListsRepo.findById(tx, cred.statusListId);
        await statusListsRepo.flip(tx, {
          statusListId: cred.statusListId, statusListUuid: list!.uuid, slotIndex: cred.statusListIndex, value: 1, reason: input.reason,
        });
      }
    }
  }
  await membershipsRepo.revoke(tx, membership.id);
  return true;
}

/** Is this credential revoked according to its community's status list? */
export async function isRevoked(tx: DataSource, credentialId: number): Promise<boolean> {
  const cred = await credentialsRepo.findById(tx, credentialId);
  if (!cred) return true;
  if (cred.statusListId === null || cred.statusListIndex === null) return cred.status === 'revoked';
  const bits = await statusListsRepo.getBitstring(tx, cred.statusListId);
  return bits[cred.statusListIndex] === 1;
}

export async function identityByUuid(tx: DataSource, uuid: string): Promise<Identity> {
  const i = await identitiesRepo.findByUuid(tx, uuid);
  if (!i) throw new Error(`identity ${uuid} not in trust DB`);
  return i;
}

/**
 * Issue org VMCs to any member who lacks one (members who joined before VMCs
 * existed). Run at startup; a no-op once everyone has one.
 */
export async function backfillOrgCredentials(tx: DataSource, vtnIdentityUuid: string, passphrase: string): Promise<number> {
  const vtn = await identityByUuid(tx, vtnIdentityUuid);
  const rows = await tx.all<{ member_identity_uuid: string; role: string }>(
    `SELECT member_identity_uuid, role FROM memberships
      WHERE community_identity_id = ? AND status = 'active' AND membership_credential_id IS NULL`, vtn.id,
  );
  for (const r of rows) {
    const member = await identityByUuid(tx, r.member_identity_uuid);
    const doc = await tx.get<{ did: string }>('SELECT did FROM did_documents WHERE identity_id = ? AND is_primary = 1', member.id);
    await admitWithCredential(tx, { community: vtn, member, memberDid: doc!.did, role: r.role, passphrase });
  }
  return rows.length;
}
