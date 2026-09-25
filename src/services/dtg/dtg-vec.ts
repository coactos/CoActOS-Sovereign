/**
 * DTG EndorsementCredential adapter.
 *
 * VEC is additive — wraps an existing credential digest plus a community
 * endorsement in a W3C VC. Lowest complexity of the DTG credential types.
 *
 * Per DTG spec WD01:
 *   type: ["VerifiableCredential", "DTGCredential", "EndorsementCredential"]
 *   credentialSubject: { id, endorsedCredentialDigest, endorsementType }
 */
import { buildDtgCredential, serializeDtgCredential } from '../dtg-credential.js';
import type { DtgCredentialVc } from '../dtg-credential.js';

export interface VecAdapterParams {
  issuerDid: string;                  // the endorsing community's DID
  subjectDid: string;                 // the entity being endorsed
  endorsedCredentialDigest: string;   // digest of the credential being endorsed
  endorsementType: string;            // e.g. 'skill', 'reputation', 'qualification'
  verificationMethod: string;
  signerSecretKey: Uint8Array;
  validFrom: number;                  // unix seconds
  validUntil?: number;
}

export function toDtgVec(params: VecAdapterParams): DtgCredentialVc {
  const {
    issuerDid, subjectDid, endorsedCredentialDigest, endorsementType,
    verificationMethod, signerSecretKey, validFrom, validUntil,
  } = params;

  return buildDtgCredential({
    subtype: 'EndorsementCredential',
    id: `urn:uuid:vec-${Date.now()}`,
    issuerDid,
    subjectDid,
    claim: {
      endorsedCredentialDigest,
      endorsementType,
    },
    validFrom,
    validUntil,
    verificationMethod,
    signerSecretKey,
  });
}

/** Serialize a VEC to JSON string for storage. */
export function serializeVec(vc: DtgCredentialVc): string {
  return serializeDtgCredential(vc);
}
