/**
 * Keep a verified Signature Credential in a trust DB (device or instance).
 *
 * The stack has no dedicated vc_type for it yet, so it is stored as 'custom_endorsement'
 * (the factory's catch-all, as VIC/VPC already are) with claim.kind =
 * 'SignatureCredential'; issuer and subject are both the signer (first-person
 * assent, like a self-issued delegation). The proof is also recorded in
 * credential_signatures. Plan §5.6; re-tagged when upstream adds the kind.
 */
import type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
import * as credentialsRepo from '@p2p-trust-stack/core/db/repositories/credentials-repo.js';
import type { DtgCredentialVc } from '@p2p-trust-stack/core/services/dtg-credential.js';
import { SIGNATURE_CREDENTIAL, credentialDigest, type VerifiedSignature } from './signature-credential.js';

export interface StoredSignature {
  credentialUuid: string;
}

export async function recordSignatureCredential(
  tx: DataSource,
  input: { vc: DtgCredentialVc; verified: VerifiedSignature; signer: { uuid: string }; statusListUuid?: string | null },
): Promise<StoredSignature> {
  const digest = credentialDigest(input.vc);
  const existing = await credentialsRepo.findByDigest(tx, digest);
  if (existing) return { credentialUuid: existing.uuid };
  const v = input.verified;
  const credentialUuid = await credentialsRepo.create(tx, {
    vcType: 'custom_endorsement',
    issuerIdentityUuid: input.signer.uuid,
    subjectIdentityUuid: input.signer.uuid,
    w3cVcJson: JSON.stringify(input.vc),
    claim: JSON.stringify({
      kind: SIGNATURE_CREDENTIAL, artifactId: v.artifactId, artifactType: v.artifactType, intent: v.intent,
      signedDigest: v.signedDigest, community: v.community, taskContext: v.taskContext ?? null,
    }),
    validFrom: v.signedAt,
    credentialDigest: digest,
  });
  if (input.statusListUuid != null && v.credentialStatus) {
    await credentialsRepo.setStatusListSlot(tx, credentialUuid, input.statusListUuid, v.credentialStatus.statusListIndex);
  }
  await tx.run(
    `INSERT INTO credential_signatures (uuid, credential_uuid, signer_identity_uuid, signature, signed_at)
     VALUES (?, ?, ?, ?, ?)`,
    globalThis.crypto.randomUUID(), credentialUuid, input.signer.uuid,
    new TextEncoder().encode(input.vc.proof.proofValue), v.signedAt,
  );
  return { credentialUuid };
}

/** Signature credentials in this trust DB, optionally for one artifact. */
export async function listSignatureCredentials(db: DataSource, artifactId?: string): Promise<Array<{ uuid: string; status: string; vc: DtgCredentialVc }>> {
  const rows = await db.all<{ uuid: string; status: string; w3c_vc_json: string; claim: string }>(
    "SELECT uuid, status, w3c_vc_json, claim FROM credentials WHERE vc_type = 'custom_endorsement' ORDER BY created_at",
  );
  return rows
    .filter((r) => {
      const c = JSON.parse(r.claim ?? '{}') as { kind?: string; artifactId?: string };
      return c.kind === SIGNATURE_CREDENTIAL && (!artifactId || c.artifactId === artifactId);
    })
    .map((r) => ({ uuid: r.uuid, status: r.status, vc: JSON.parse(r.w3c_vc_json) as DtgCredentialVc }));
}
