/**
 * Keep a verified Signature Credential in a trust DB (device or instance).
 *
 * Schema 15 has no vc_type for it, so it is stored as 'custom_endorsement'
 * (the factory's catch-all, as VIC/VPC already are) with claim.kind =
 * 'SignatureCredential'; issuer and subject are both the signer (first-person
 * assent, like a self-issued delegation). The proof is also recorded in
 * credential_signatures. Plan §5.6; re-tagged when upstream adds the kind.
 */
import type { DataSource } from '../../../src/db/data-source.js';
import * as credentialsRepo from '../../../src/db/repositories/credentials-repo.js';
import type { DtgCredentialVc } from '../../../src/services/dtg-credential.js';
import { SIGNATURE_CREDENTIAL, credentialDigest, type VerifiedSignature } from './signature-credential.js';

export interface StoredSignature {
  credentialId: number;
  credentialUuid: string;
}

export async function recordSignatureCredential(
  tx: DataSource,
  input: { vc: DtgCredentialVc; verified: VerifiedSignature; signer: { id: number; uuid: string }; statusListId?: number | null },
): Promise<StoredSignature> {
  const digest = credentialDigest(input.vc);
  const existing = await credentialsRepo.findByDigest(tx, digest);
  if (existing) return { credentialId: existing.id, credentialUuid: existing.uuid };
  const v = input.verified;
  const credentialId = await credentialsRepo.create(tx, {
    vcType: 'custom_endorsement',
    issuerIdentityId: input.signer.id,
    issuerIdentityUuid: input.signer.uuid,
    subjectIdentityId: input.signer.id,
    subjectIdentityUuid: input.signer.uuid,
    w3cVcJson: JSON.stringify(input.vc),
    claim: JSON.stringify({
      kind: SIGNATURE_CREDENTIAL, artifactId: v.artifactId, artifactType: v.artifactType, intent: v.intent,
      signedDigest: v.signedDigest, community: v.community, taskContext: v.taskContext ?? null,
    }),
    validFrom: v.signedAt,
    credentialDigest: digest,
  });
  if (input.statusListId != null && v.credentialStatus) {
    await credentialsRepo.setStatusListSlot(tx, credentialId, input.statusListId, v.credentialStatus.statusListIndex);
  }
  const row = (await credentialsRepo.findById(tx, credentialId))!;
  await tx.run(
    `INSERT INTO credential_signatures (credential_id, credential_uuid, signer_identity_id, signer_identity_uuid, signature, uuid, signed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    credentialId, row.uuid, input.signer.id, input.signer.uuid,
    new TextEncoder().encode(input.vc.proof.proofValue), globalThis.crypto.randomUUID(), v.signedAt,
  );
  return { credentialId, credentialUuid: row.uuid };
}

/** Signature credentials in this trust DB, optionally for one artifact. */
export async function listSignatureCredentials(db: DataSource, artifactId?: string): Promise<Array<{ uuid: string; status: string; vc: DtgCredentialVc }>> {
  const rows = await db.all<{ uuid: string; status: string; w3c_vc_json: string; claim: string }>(
    "SELECT uuid, status, w3c_vc_json, claim FROM credentials WHERE vc_type = 'custom_endorsement' ORDER BY id",
  );
  return rows
    .filter((r) => {
      const c = JSON.parse(r.claim ?? '{}') as { kind?: string; artifactId?: string };
      return c.kind === SIGNATURE_CREDENTIAL && (!artifactId || c.artifactId === artifactId);
    })
    .map((r) => ({ uuid: r.uuid, status: r.status, vc: JSON.parse(r.w3c_vc_json) as DtgCredentialVc }));
}
