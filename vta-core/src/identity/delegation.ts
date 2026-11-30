/**
 * Context delegation: a self-issued Verified Delegation Credential (VDC).
 *
 * The VTA's root key signs "these context keys may act for me in context X,
 * for these purposes, until T". Apps then use only their context keys; any
 * verifier who can resolve the VTA can check the delegation. Revocable without
 * a rotation. Divergence D2: upstream registers DelegationCredential as
 * community-governed; here it is self-issued and signed on the device.
 *
 * Shared by devices (issue) and instances (verify).
 */
import {
  buildDtgCredential,
  verifyDtgProof,
  type DtgCredentialVc,
} from '@p2p-trust-stack/core/services/dtg-credential.js';
import {
  decodeEd25519Multikey,
  decodeX25519Multikey,
  encodeEd25519Multikey,
  encodeX25519Multikey,
} from './multikey.js';

export type DelegationPurpose = 'authentication' | 'assertionMethod' | 'keyAgreement';
export const DEFAULT_PURPOSES: DelegationPurpose[] = ['authentication', 'assertionMethod', 'keyAgreement'];
const MAX_CLOCK_SKEW_S = 300;

export class DelegationError extends Error {}

export interface ContextDelegationParams {
  vtaDid: string;
  rootSecretKey: Uint8Array;
  /** Rotation-log version of the root key that signs (the current one). */
  rootKeyVersion: number;
  contextId: string;
  contextSigningPublicKey: Uint8Array;
  contextAgreementPublicKey: Uint8Array;
  purposes?: DelegationPurpose[];
  validFrom?: number;
  validUntil: number;
  id?: string;
}

export function buildContextDelegation(p: ContextDelegationParams): DtgCredentialVc {
  return buildDtgCredential({
    subtype: 'DelegationCredential',
    id: p.id ?? `urn:uuid:${globalThis.crypto.randomUUID()}`,
    issuerDid: p.vtaDid,
    subjectDid: p.vtaDid,
    claim: {
      delegate: {
        signingKey: encodeEd25519Multikey(p.contextSigningPublicKey),
        agreementKey: encodeX25519Multikey(p.contextAgreementPublicKey),
      },
      context: p.contextId,
      purposes: p.purposes ?? DEFAULT_PURPOSES,
      rootKeyVersion: p.rootKeyVersion,
    },
    validFrom: p.validFrom ?? Math.floor(Date.now() / 1000),
    validUntil: p.validUntil,
    verificationMethod: `${p.vtaDid}#key-1`,
    signerSecretKey: p.rootSecretKey,
  });
}

export interface VerifiedDelegation {
  vtaDid: string;
  contextId: string;
  signingPublicKey: Uint8Array;
  agreementPublicKey: Uint8Array;
  purposes: DelegationPurpose[];
  rootKeyVersion: number;
  validFrom: number;
  validUntil: number;
}

/** Structure-only parse (no signature check): which root key version signed it? */
export function delegationRootKeyVersion(vc: unknown): number {
  const v = (vc as { credentialSubject?: { rootKeyVersion?: unknown } })?.credentialSubject?.rootKeyVersion;
  if (!Number.isInteger(v) || (v as number) < 0) throw new DelegationError('delegation is missing rootKeyVersion');
  return v as number;
}

/**
 * Verify a context delegation against the VTA's root public key for the
 * version it claims. Throws DelegationError on any problem.
 */
export function verifyContextDelegation(
  vc: unknown,
  expected: { vtaDid: string; rootPublicKey: Uint8Array; contextId?: string; now?: number; requirePurposes?: DelegationPurpose[] },
): VerifiedDelegation {
  if (!vc || typeof vc !== 'object') throw new DelegationError('delegation must be a credential object');
  const cred = vc as DtgCredentialVc & { credentialSubject: Record<string, unknown> };
  if (!Array.isArray(cred.type) || !cred.type.includes('DelegationCredential')) {
    throw new DelegationError('not a DelegationCredential');
  }
  if (cred.issuer !== expected.vtaDid || cred.credentialSubject?.id !== expected.vtaDid) {
    throw new DelegationError('delegation must be issued by and about the VTA itself');
  }
  if (typeof cred.proof?.verificationMethod !== 'string' || !cred.proof.verificationMethod.startsWith(`${expected.vtaDid}#`)) {
    throw new DelegationError('delegation proof must reference the VTA');
  }
  if (!verifyDtgProof(cred, expected.rootPublicKey)) {
    throw new DelegationError('delegation signature does not verify against the VTA root key');
  }

  const s = cred.credentialSubject;
  const contextId = s.context;
  if (typeof contextId !== 'string' || !contextId) throw new DelegationError('delegation has no context');
  if (expected.contextId && contextId !== expected.contextId) {
    throw new DelegationError(`delegation is for context "${contextId}", expected "${expected.contextId}"`);
  }
  const purposes = s.purposes;
  if (!Array.isArray(purposes) || purposes.some((p) => typeof p !== 'string')) {
    throw new DelegationError('delegation purposes are malformed');
  }
  for (const need of expected.requirePurposes ?? []) {
    if (!purposes.includes(need)) throw new DelegationError(`delegation does not allow ${need}`);
  }
  const delegate = s.delegate as { signingKey?: unknown; agreementKey?: unknown } | undefined;
  let signingPublicKey: Uint8Array;
  let agreementPublicKey: Uint8Array;
  try {
    signingPublicKey = decodeEd25519Multikey(delegate?.signingKey, 'delegate.signingKey');
    agreementPublicKey = decodeX25519Multikey(delegate?.agreementKey, 'delegate.agreementKey');
  } catch (err) {
    throw new DelegationError((err as Error).message);
  }

  const now = expected.now ?? Math.floor(Date.now() / 1000);
  const validFrom = Math.floor(Date.parse(cred.validFrom) / 1000);
  const validUntil = cred.validUntil ? Math.floor(Date.parse(cred.validUntil) / 1000) : NaN;
  if (!Number.isFinite(validFrom) || validFrom > now + MAX_CLOCK_SKEW_S) throw new DelegationError('delegation is not yet valid');
  if (!Number.isFinite(validUntil)) throw new DelegationError('delegation must have an expiry');
  if (validUntil <= now) throw new DelegationError('delegation has expired');

  return {
    vtaDid: expected.vtaDid,
    contextId,
    signingPublicKey,
    agreementPublicKey,
    purposes: purposes as DelegationPurpose[],
    rootKeyVersion: delegationRootKeyVersion(cred),
    validFrom,
    validUntil,
  };
}
