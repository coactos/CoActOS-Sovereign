/**
 * DTG WitnessCredential adapter.
 *
 * Converts a VTC-issued witness Vrc to a DTG WitnessCredential W3C VC.
 * Generalized beyond just 'rotation-witness' — supports any edge-agnostic
 * attestation claim type.
 *
 * Per DTG spec v0.3:
 *   type: ["VerifiableCredential", "DTGCredential", "WitnessCredential"]
 *   credentialSubject: { id, digest: "sha256:<hex>", witnessContext: { event, method, ... } }
 */
import { sha256 } from '../../crypto/primitives.js';
import { buildDtgCredential, serializeDtgCredential } from '../dtg-credential.js';
import type { DtgCredentialVc } from '../dtg-credential.js';
import type { Vrc } from '../../vtc/types.js';

export interface VwcAdapterParams {
  vrc: Vrc;
  issuerDid: string;        // the Witness VTC's DID
  subjectDid: string;       // the party whose event is witnessed
  verificationMethod: string;
  signerSecretKey: Uint8Array;
  /** The threadId of the originating trust task. REQUIRED per DTG spec WD01. */
  taskContext?: string;
}

export function toDtgVwc(params: VwcAdapterParams): DtgCredentialVc {
  const { vrc, issuerDid, subjectDid, verificationMethod, signerSecretKey } = params;

  // Compute digest of the claim for the witnessContext
  const claimJson = JSON.stringify(vrc.claim);
  const claimDigest = sha256(new TextEncoder().encode(claimJson));
  const digestHex = 'sha256:' + Array.from(claimDigest)
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');

  // Build witnessContext from the claim
  const witnessContext: Record<string, unknown> = {
    event: vrc.claim.type,
    observedAt: new Date(vrc.issuedAt * 1000).toISOString(),
  };
  // Copy claim-specific fields (excluding 'type' which is already in 'event')
  for (const [key, value] of Object.entries(vrc.claim)) {
    if (key !== 'type') witnessContext[key] = value;
  }

  return buildDtgCredential({
    subtype: 'WitnessCredential',
    id: `urn:uuid:vwc-${Date.now()}`,
    issuerDid,
    subjectDid,
    claim: {
      digest: digestHex,
      witnessContext,
      taskContext: params.taskContext,
    },
    validFrom: vrc.issuedAt,
    validUntil: vrc.expiresAt,
    verificationMethod,
    signerSecretKey,
  });
}

export function serializeVwc(vc: DtgCredentialVc): string {
  return serializeDtgCredential(vc);
}
