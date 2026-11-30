/**
 * Verified Signature Credential (VSC): a person's first-person assent to an
 * exact artifact ("I agree to this", "I assign this role", "I accept it").
 * Plan §5.
 *
 * - Issued by the signer's VTA DID and signed on their device with an app
 *   context key. The VTA's delegation of that key (a self-issued
 *   DelegationCredential, D2) travels inside the credential, so anyone with
 *   the signer's rotation log can verify it offline, without trusting the app
 *   or the instance that stored it.
 * - The proof's verificationMethod is the context key as a did:key.
 * - One VSC per signer and act; aggregation (who must sign) lives elsewhere.
 * - App-neutral: the claim fields are generic; the subject id only names the
 *   artifact.
 *
 * Portable (devices and instances). Not yet an upstream CredentialFactory kind.
 */
import {
  buildDtgCredential,
  verifyDtgProof,
  type DtgCredentialVc,
} from '@p2p-trust-stack/core/services/dtg-credential.js';
import { sha256 } from '@p2p-trust-stack/core/crypto/primitives.js';
import { extractEd25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import { DelegationError, delegationRootKeyVersion, verifyContextDelegation } from '../identity/delegation.js';
import { decodeEd25519Multikey, encodeEd25519Multikey } from '../identity/multikey.js';

export const SIGNATURE_CREDENTIAL = 'SignatureCredential';

export type SignatureIntent = 'assent' | 'attest-outcome' | 'assign' | 'accept' | 'self-attest';
const INTENTS: readonly string[] = ['assent', 'attest-outcome', 'assign', 'accept', 'self-attest'];
const MAX_CLOCK_SKEW_S = 300;

export class SignatureCredentialError extends Error {}

/** What is being signed, and in what capacity. */
export interface SignatureClaim {
  /** Names the signed artifact, e.g. urn:coactos:<org>:role-assignment:<id>. Becomes credentialSubject.id. */
  artifactId: string;
  /** `artifactDigest(artifact)` of the exact artifact shown to the signer. */
  signedDigest: string;
  artifactType: string;
  intent: SignatureIntent;
  /** The community (VTC or VTN DID) whose membership the signer signs under.
   *
   * For a **self-attestation** (`intent: 'self-attest'`, the signer's own artifact)
   * there is no community behind it: this is the signer's own VTA DID, and a
   * verifier tells the two apart by `community === signerDid`. */
  community: string;
  /** `credentialDigest(vmc)` of the signer's membership credential from `community`.
   *
   * For a self-attestation, the digest of the VTA's own context delegation — the
   * credential the person issued to themselves. */
  membershipDigest: string;
  signerCapacity?: { roleId: string };
  /** The signing ceremony this signature belongs to. */
  taskContext?: string;
  /** Where the instance can record withdrawal or supersession. */
  credentialStatus?: { statusPurpose: 'revocation'; statusList: string; statusListIndex: number };
}

export interface VerifiedSignature extends SignatureClaim {
  signerDid: string;
  signingPublicKey: Uint8Array;
  /** Unix seconds, from validFrom. */
  signedAt: number;
  rootKeyVersion: number;
}

// ── digests ────────────────────────────────────────────────────────────────

/** JCS (RFC 8785 subset, as src/services/dtg-credential.ts) after dropping undefined values. */
export function canonicalJson(value: unknown): string {
  const walk = (v: unknown): string => {
    if (v === null) return 'null';
    if (typeof v === 'boolean') return v ? 'true' : 'false';
    if (typeof v === 'number') return Number.isFinite(v) ? v.toString() : 'null';
    if (typeof v === 'string') return JSON.stringify(v);
    if (Array.isArray(v)) return `[${v.map(walk).join(',')}]`;
    if (typeof v === 'object') {
      const o = v as Record<string, unknown>;
      return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${walk(o[k])}`).join(',')}}`;
    }
    return 'null';
  };
  return walk(JSON.parse(JSON.stringify(value)));
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** "sha256:<hex>" over the canonical JSON of an artifact. */
export function artifactDigest(artifact: unknown): string {
  return `sha256:${hex(sha256(new TextEncoder().encode(canonicalJson(artifact))))}`;
}

/** Digest of a whole credential (e.g. the signer's VMC), for membershipDigest. */
export const credentialDigest = artifactDigest;

// ── build (device) ─────────────────────────────────────────────────────────

export function buildSignatureCredential(p: {
  vtaDid: string;
  /** The VTA's delegation of the context key (from provisionContext). */
  delegation: DtgCredentialVc;
  contextSigningPublicKey: Uint8Array;
  contextSigningSecretKey: Uint8Array;
  claim: SignatureClaim;
  validFrom?: number;
  id?: string;
}): DtgCredentialVc {
  if (!INTENTS.includes(p.claim.intent)) throw new SignatureCredentialError(`unknown intent ${p.claim.intent}`);
  const { artifactId, ...rest } = p.claim;
  const key = encodeEd25519Multikey(p.contextSigningPublicKey);
  return buildDtgCredential({
    subtype: SIGNATURE_CREDENTIAL,
    id: p.id ?? `urn:uuid:${globalThis.crypto.randomUUID()}`,
    issuerDid: p.vtaDid,
    subjectDid: artifactId,
    claim: { ...stripUndefined(rest), signerDelegation: p.delegation },
    validFrom: p.validFrom ?? Math.floor(Date.now() / 1000),
    verificationMethod: `did:key:${key}#${key}`,
    signerSecretKey: p.contextSigningSecretKey,
  });
}

// ── verify (anyone holding the signer's verified rotation log) ─────────────

/**
 * Verify a VSC against the signer's rotation log (already verified for the
 * issuer DID by the caller). Checks: shape; the embedded delegation was signed
 * by the root key that was current when the VSC was made, and covered that
 * moment; the proof is by the delegated context key; optional expectations.
 * Status (withdrawal) and membership-at-time are the holder's checks.
 */
export function verifySignatureCredential(
  vc: unknown,
  opts: { log: readonly RotationLogEntry[]; contextId?: string; expect?: Partial<Pick<SignatureClaim, 'artifactId' | 'signedDigest' | 'artifactType' | 'intent'>> },
): VerifiedSignature {
  if (!vc || typeof vc !== 'object') throw new SignatureCredentialError('signature must be a credential object');
  const cred = vc as DtgCredentialVc & { credentialSubject: Record<string, unknown> };
  if (!Array.isArray(cred.type) || !cred.type.includes(SIGNATURE_CREDENTIAL)) throw new SignatureCredentialError('not a SignatureCredential');
  const s = cred.credentialSubject ?? {};
  const signerDid = cred.issuer;
  const signedAt = Math.floor(Date.parse(cred.validFrom) / 1000);
  if (typeof signerDid !== 'string' || !Number.isFinite(signedAt)) throw new SignatureCredentialError('signature is missing issuer or validFrom');
  if (signedAt > Math.floor(Date.now() / 1000) + MAX_CLOCK_SKEW_S) throw new SignatureCredentialError('signature is dated in the future');

  // The root key current at signing time.
  let rootKeyVersion: number;
  try {
    rootKeyVersion = delegationRootKeyVersion(s.signerDelegation);
  } catch (err) {
    throw new SignatureCredentialError((err as Error).message);
  }
  const idx = opts.log.findIndex((e) => e.version === rootKeyVersion);
  if (idx < 0) throw new SignatureCredentialError(`the signer's log has no key version ${rootKeyVersion}`);
  const next = opts.log[idx + 1];
  if (next && next.createdAt <= signedAt) throw new SignatureCredentialError('signed with a root key that had already been rotated away');

  let delegation;
  try {
    delegation = verifyContextDelegation(s.signerDelegation, {
      vtaDid: signerDid,
      rootPublicKey: extractEd25519PublicKey(opts.log[idx].didDocument),
      contextId: opts.contextId,
      now: signedAt,
      requirePurposes: ['assertionMethod'],
    });
  } catch (err) {
    if (err instanceof DelegationError) throw new SignatureCredentialError(`delegation: ${err.message}`);
    throw err;
  }

  const vm = cred.proof?.verificationMethod ?? '';
  const m = /^did:key:(z[1-9A-HJ-NP-Za-km-z]+)#\1$/.exec(vm);
  let proofKey: Uint8Array;
  try {
    proofKey = decodeEd25519Multikey(m?.[1], 'verificationMethod');
  } catch {
    throw new SignatureCredentialError('proof must name the context key as a did:key');
  }
  if (!equalBytes(proofKey, delegation.signingPublicKey)) throw new SignatureCredentialError('proof key is not the delegated context key');
  if (!verifyDtgProof(cred, proofKey)) throw new SignatureCredentialError('signature does not verify');

  const claim = readClaim(s);
  for (const [k, v] of Object.entries(opts.expect ?? {})) {
    if (v !== undefined && claim[k as keyof SignatureClaim] !== v) throw new SignatureCredentialError(`${k} does not match what was to be signed`);
  }
  return { ...claim, signerDid, signingPublicKey: proofKey, signedAt, rootKeyVersion };
}

function readClaim(s: Record<string, unknown>): SignatureClaim {
  const str = (k: string) => {
    if (typeof s[k] !== 'string' || !s[k]) throw new SignatureCredentialError(`credentialSubject.${k} is required`);
    return s[k] as string;
  };
  const intent = str('intent');
  if (!INTENTS.includes(intent)) throw new SignatureCredentialError(`unknown intent ${intent}`);
  const claim: SignatureClaim = {
    artifactId: str('id'),
    signedDigest: str('signedDigest'),
    artifactType: str('artifactType'),
    intent: intent as SignatureIntent,
    community: str('community'),
    membershipDigest: str('membershipDigest'),
  };
  const cap = s.signerCapacity as { roleId?: unknown } | undefined;
  if (cap && typeof cap.roleId === 'string') claim.signerCapacity = { roleId: cap.roleId };
  if (typeof s.taskContext === 'string') claim.taskContext = s.taskContext;
  const st = s.credentialStatus as SignatureClaim['credentialStatus'] | undefined;
  if (st && typeof st.statusList === 'string' && Number.isInteger(st.statusListIndex)) claim.credentialStatus = st;
  return claim;
}

function stripUndefined<T extends object>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

function equalBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
