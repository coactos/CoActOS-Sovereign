/**
 * DTG MembershipCredential adapter.
 *
 * Converts a VTC-issued membership Vrc (claim type like 'witness-member')
 * to a DTG MembershipCredential W3C VC.
 *
 * Per DTG spec v0.3:
 *   type: ["VerifiableCredential", "DTGCredential", "MembershipCredential"]
 *   credentialSubject: { id, memberOf, membershipRole, membershipSince }
 *
 * A PersonhoodCredential (PHC) is a VMC from a personhood-enforcing VTC.
 * Pass `assertPersonhood: true` to add "PersonhoodCredential" to the type array.
 */
import { buildDtgCredential, serializeDtgCredential } from '../dtg-credential.js';
import type { DtgCredentialVc } from '../dtg-credential.js';
import type { Vrc } from '../../vtc/types.js';

export interface VmcAdapterParams {
  vrc: Vrc;
  issuerDid: string;        // the VTC's DID
  subjectDid: string;       // the member's DID
  membershipRole: string;   // e.g. 'member', 'admin', 'witness'
  verificationMethod: string;
  signerSecretKey: Uint8Array;
  assertPersonhood?: boolean;
}

export function toDtgVmc(params: VmcAdapterParams): DtgCredentialVc {
  const {
    vrc, issuerDid, subjectDid, membershipRole,
    verificationMethod, signerSecretKey, assertPersonhood,
  } = params;

  // Build with the baseline MembershipCredential type; if personhood is
  // asserted the type array is expanded below.
  const vc = buildDtgCredential({
    subtype: 'MembershipCredential',
    id: `urn:uuid:vmc-${Date.now()}`,
    issuerDid,
    subjectDid,
    claim: {
      memberOf: issuerDid,
      membershipRole,
      membershipSince: new Date(vrc.issuedAt * 1000).toISOString(),
      claimType: vrc.claim.type,
    },
    validFrom: vrc.issuedAt,
    validUntil: vrc.expiresAt,
    verificationMethod,
    signerSecretKey,
  });

  // Override type array if personhood asserted
  if (assertPersonhood) {
    vc.type = ['VerifiableCredential', 'DTGCredential', 'MembershipCredential', 'PersonhoodCredential'];
  }

  return vc;
}

/** Serialize a VMC to JSON string for storage. */
export function serializeVmc(vc: DtgCredentialVc): string {
  return serializeDtgCredential(vc);
}
