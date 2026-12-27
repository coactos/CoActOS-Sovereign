/**
 * Verified Membership Credentials (VMCs) for the org VTN and formal groups (VTCs).
 *
 * Schema 24 (UUID-first). The VMC is signed by the community's credential-issuer
 * (C-DID) key, which the instance keeps encrypted (divergence D13; option (a): an
 * instance-held, stack-authorized issuer key). Stored in the instance trust DB
 * and delivered to the member's own device.
 */
import type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import type { Identity } from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import * as membershipsRepo from '@p2p-trust-stack/core/db/repositories/memberships-repo.js';
import * as credentialsRepo from '@p2p-trust-stack/core/db/repositories/credentials-repo.js';
import * as statusListsRepo from '@p2p-trust-stack/core/db/repositories/status-lists-repo.js';
import { buildDtgCredential, extractEd25519PublicKey, resolveDidPeer4, verifyDtgProof, type DtgCredentialVc } from '@coactos/vta-core';
import { decryptSecretKey } from '@p2p-trust-stack/core/keystore/sqlite-keystore.js';

export interface CommunitySigner {
  issuerDid: string;
  communityDid: string;
  secretKey: Uint8Array;
}

// Decrypting a community key runs Argon2id; keep the result for the process lifetime.
const signerCache = new Map<string, Promise<CommunitySigner>>();

/** The community's credential-issuer (C-DID) key, decrypted with the instance's community-key secret. */
export function communitySigner(db: DataSource, communityIdentityUuid: string, passphrase: string): Promise<CommunitySigner> {
  let p = signerCache.get(communityIdentityUuid);
  if (!p) {
    p = (async () => {
      const primary = await db.get<{ did: string }>(
        'SELECT did FROM did_documents WHERE identity_uuid = ? AND is_primary = 1', communityIdentityUuid,
      );
      const row = await db.get<{ did: string; encrypted_secret_key: Uint8Array; salt: Uint8Array; nonce: Uint8Array; auth_tag: Uint8Array }>(
        `SELECT d.did, k.encrypted_secret_key, k.salt, k.nonce, k.auth_tag
           FROM did_documents d JOIN keys k ON k.did_document_uuid = d.uuid
          WHERE d.identity_uuid = ? AND d.context_type = 'community' AND k.key_type = 'ed25519'
            AND k.encrypted_secret_key IS NOT NULL
          ORDER BY d.created_at LIMIT 1`, communityIdentityUuid,
      );
      if (!primary || !row) throw new Error(`community ${communityIdentityUuid} has no credential-issuer key`);
      const secretKey = await decryptSecretKey(
        { ciphertext: row.encrypted_secret_key, salt: row.salt, nonce: row.nonce, authTag: row.auth_tag }, passphrase,
      );
      return { issuerDid: row.did, communityDid: primary.did, secretKey };
    })();
    p.catch(() => signerCache.delete(communityIdentityUuid));
    signerCache.set(communityIdentityUuid, p);
  }
  return p;
}

export interface IssuedVmc {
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
  let membership = await membershipsRepo.findByPair(tx, member.uuid, community.uuid);
  if (membership?.status === 'active' && membership.membershipCredentialUuid) {
    const existing = await credentialsRepo.findByUuid(tx, membership.membershipCredentialUuid);
    if (existing?.status === 'issued' && existing.w3cVcJson) {
      return { credentialUuid: existing.uuid, vc: JSON.parse(existing.w3cVcJson) };
    }
  }
  if (!membership) {
    const uuid = await membershipsRepo.create(tx, {
      memberIdentityUuid: member.uuid,
      communityIdentityUuid: community.uuid,
      role: input.role, status: 'pending',
    });
    membership = (await membershipsRepo.findByUuid(tx, uuid))!;
  } else if (membership.status === 'revoked') {
    await tx.run("UPDATE memberships SET status = 'pending', role = ?, revoked_at = NULL WHERE uuid = ?", input.role, membership.uuid);
  }
  return issue(tx, input, membership.uuid);
}

/** Issue and store the credential for a membership row. `since`: when they became a member, if not now. */
async function issue(
  tx: DataSource,
  input: { community: Identity; member: Identity; memberDid: string; role: string; passphrase: string },
  membershipUuid: string, since?: string,
): Promise<IssuedVmc> {
  const { community, member } = input;
  const signer = await communitySigner(tx, community.uuid, input.passphrase);
  const statusList = await statusListsRepo.findForCommunity(tx, community.uuid, 'revocation');
  if (!statusList) throw new Error(`community ${community.uuid} has no revocation status list`);
  const slot = await statusListsRepo.allocateNextIndex(tx, statusList.uuid);
  const now = Math.floor(Date.now() / 1000);

  const vc = buildDtgCredential({
    subtype: 'MembershipCredential',
    id: `urn:uuid:${globalThis.crypto.randomUUID()}`,
    issuerDid: signer.issuerDid,
    subjectDid: input.memberDid,
    claim: {
      memberOf: signer.communityDid,
      membershipRole: input.role,
      membershipSince: since ?? new Date(now * 1000).toISOString(),
      // Absent for people, as in every credential issued before agents.
      ...(member.subjectKind === 'ai_agent' ? { subjectKind: 'ai_agent' } : {}),
      credentialStatus: { statusPurpose: 'revocation', statusList: statusList.uuid, statusListIndex: slot },
    },
    validFrom: now,
    verificationMethod: `${signer.issuerDid}#key-1`,
    signerSecretKey: signer.secretKey,
  });

  const credentialUuid = await credentialsRepo.create(tx, {
    vcType: 'vmc',
    issuerIdentityUuid: community.uuid,
    subjectIdentityUuid: member.uuid,
    w3cVcJson: JSON.stringify(vc),
    claim: JSON.stringify({ memberOf: signer.communityDid, membershipRole: input.role }),
    validFrom: now,
  });
  await credentialsRepo.setStatusListSlot(tx, credentialUuid, statusList.uuid, slot);
  await membershipsRepo.approve(tx, membershipUuid, credentialUuid);
  return { credentialUuid, vc };
}

/** Revoke a credential: its status, and its slot on the community's status list. */
async function revokeCredential(tx: DataSource, uuid: string, reason: string): Promise<void> {
  const cred = await credentialsRepo.findByUuid(tx, uuid);
  if (!cred || cred.status === 'revoked') return;
  await credentialsRepo.updateStatus(tx, cred.uuid, 'revoked');
  if (cred.statusListUuid !== null && cred.statusListIndex !== null) {
    await statusListsRepo.flip(tx, { statusListUuid: cred.statusListUuid, slotIndex: cred.statusListIndex, value: 1, reason });
  }
}

/** End a membership: revoke its VMC and the membership row. Null when there was none in force. */
export async function removeWithRevocation(tx: DataSource, input: { community: Identity; member: Identity; reason: string }): Promise<{ credentialUuid: string | null } | null> {
  const membership = await membershipsRepo.findByPair(tx, input.member.uuid, input.community.uuid);
  if (!membership || membership.status === 'revoked') return null;
  if (membership.membershipCredentialUuid) await revokeCredential(tx, membership.membershipCredentialUuid, input.reason);
  await membershipsRepo.revoke(tx, membership.uuid);
  return { credentialUuid: membership.membershipCredentialUuid ?? null };
}

/**
 * Give a member another role: a credential cannot be changed, so the one they hold is revoked
 * and one with the new role issued. Null when they already hold that role.
 */
export async function reissueWithRole(
  tx: DataSource,
  input: { community: Identity; member: Identity; memberDid: string; role: 'admin' | 'member'; passphrase: string; reason: string },
): Promise<{ ended: string; issued: IssuedVmc } | null> {
  const now = await membershipStanding(tx, input.community.uuid, input.member.uuid);
  if (!now) throw new Error('no membership credential in force to replace');
  if (now.admin === (input.role === 'admin')) return null;
  const membership = (await membershipsRepo.findByPair(tx, input.member.uuid, input.community.uuid))!;
  await revokeCredential(tx, now.credentialUuid, input.reason);
  await tx.run('UPDATE memberships SET role = ? WHERE uuid = ?', input.role, membership.uuid);
  return { ended: now.credentialUuid, issued: await issue(tx, input, membership.uuid, now.since) };
}

export interface Standing { credentialUuid: string; admin: boolean; since?: string }

/** Credentials whose signature has been checked, and the text it was checked on. */
const checked = new Map<string, string>();

/**
 * What a person's membership credential says they are, or null without one in force: signed by the
 * community's own key, about them, and not revoked on its status list. This is what lets people in
 * and makes them admins; the app's own tables only repeat it.
 */
export async function membershipStanding(db: DataSource, communityUuid: string, memberUuid: string): Promise<Standing | null> {
  const row = await db.get<{ uuid: string; w3c_vc_json: string; member_did: string; issuer_did: string }>(
    `SELECT c.uuid, c.w3c_vc_json, d.did AS member_did,
            (SELECT i.did FROM did_documents i WHERE i.identity_uuid = m.community_identity_uuid AND i.context_type = 'community' ORDER BY i.created_at LIMIT 1) AS issuer_did
       FROM memberships m JOIN credentials c ON c.uuid = m.membership_credential_uuid
       JOIN did_documents d ON d.identity_uuid = m.member_identity_uuid AND d.is_primary = 1
      WHERE m.community_identity_uuid = ? AND m.member_identity_uuid = ? AND m.status = 'active' AND c.status = 'issued'`, communityUuid, memberUuid,
  );
  if (!row?.w3c_vc_json || await isRevoked(db, row.uuid)) return null;
  const vc = JSON.parse(row.w3c_vc_json) as DtgCredentialVc;
  const s = vc.credentialSubject as { id?: string; membershipRole?: string; membershipSince?: string };
  if (vc.issuer !== row.issuer_did || s.id !== row.member_did) return null;
  if (checked.get(row.uuid) !== row.w3c_vc_json) {
    if (!verifyDtgProof(vc, extractEd25519PublicKey(resolveDidPeer4(vc.issuer)))) return null;
    checked.set(row.uuid, row.w3c_vc_json);
  }
  return { credentialUuid: row.uuid, admin: s.membershipRole === 'admin' || s.membershipRole === 'founding_admin', since: s.membershipSince };
}

/** Is this credential revoked according to its community's status list? */
export async function isRevoked(tx: DataSource, credentialUuid: string): Promise<boolean> {
  const cred = await credentialsRepo.findByUuid(tx, credentialUuid);
  if (!cred) return true;
  if (cred.statusListUuid === null || cred.statusListIndex === null) return cred.status === 'revoked';
  const bits = await statusListsRepo.getBitstring(tx, cred.statusListUuid);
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
      WHERE community_identity_uuid = ? AND status = 'active' AND membership_credential_uuid IS NULL`, vtn.uuid,
  );
  for (const r of rows) {
    const member = await identityByUuid(tx, r.member_identity_uuid);
    const doc = await tx.get<{ did: string }>('SELECT did FROM did_documents WHERE identity_uuid = ? AND is_primary = 1', member.uuid);
    await admitWithCredential(tx, { community: vtn, member, memberDid: doc!.did, role: r.role, passphrase });
  }
  return rows.length;
}
