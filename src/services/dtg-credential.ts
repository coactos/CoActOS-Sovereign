/**
 * DTG Credential — P2P credential minting + W3C VC formatting.
 *
 * ## Two layers
 *
 * 1. **mintDtgCredential()** — store a raw credential row (existing, unchanged).
 * 2. **buildDtgCredential() / serializeDtgCredential() / deserializeDtgCredential()** —
 *    build a W3C VC JSON-LD envelope with DataIntegrityProof (eddsa-jcs-2022).
 *    Used by the verified-channel ceremony to issue DTG RelationshipCredentials.
 *
 * ## DataIntegrityProof (eddsa-jcs-2022)
 *
 * Per DTG spec WD01:
 *   1. JCS-canonicalize the unsigned VC (RFC 8785)
 *   2. SHA-256 the canonical bytes
 *   3. Ed25519-sign the digest
 *   4. Encode as multibase base58btc
 */
import type { DataSource } from '../db/data-source.js';
import { sha256, signEd25519, verifyEd25519 } from '../crypto/primitives.js';

// ── Types ──────────────────────────────────────────────────────────────────

export interface DtgCredentialInput {
  issuerIdentityId: number;
  issuerIdentityUuid: string;
  subjectIdentityId: number;
  subjectIdentityUuid: string;
  claim: Record<string, unknown>;
  credentialDigest: string;
}

export interface DtgCredentialVc {
  '@context': string[];
  type: string[];
  issuer: string;
  validFrom: string;
  validUntil?: string;
  credentialSubject: Record<string, unknown>;
  proof: {
    type: 'DataIntegrityProof';
    cryptosuite: 'eddsa-jcs-2022';
    created: string;
    verificationMethod: string;
    proofPurpose: 'assertionMethod';
    proofValue: string;
  };
}

export interface DtgBuildParams {
  subtype: string;                        // e.g. 'RelationshipCredential'
  id: string;                             // credential ID (urn:uuid or similar)
  issuerDid: string;
  subjectDid: string;
  claim: Record<string, unknown>;
  validFrom: number;                      // unix seconds
  validUntil?: number;                    // unix seconds (optional)
  verificationMethod: string;             // DID URL for the signing key
  signerSecretKey: Uint8Array;            // Ed25519 secret key
}


export async function mintDtgCredential(db: DataSource, input: DtgCredentialInput): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const result = await db.run(
    `INSERT INTO credentials (vc_type, issuer_identity_id, issuer_identity_uuid, subject_identity_id, subject_identity_uuid, claim, credential_digest, status, valid_from, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'issued', ?, ?)`,
    'custom_endorsement', input.issuerIdentityId, input.issuerIdentityUuid,
    input.subjectIdentityId, input.subjectIdentityUuid,
    JSON.stringify(input.claim), input.credentialDigest, now, now,
  );
  return Number(result.lastInsertRowid);
}

// ── JCS Canonicalization (RFC 8785, minimal subset) ────────────────────────

function jcsCanonicalize(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return 'null';
    if (Number.isInteger(value)) return value.toString();
    return value.toString();
  }
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map(v => jcsCanonicalize(v)).join(',') + ']';
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + jcsCanonicalize((value as Record<string, unknown>)[k])).join(',') + '}';
  }
  return 'null';
}

// ── Multibase base58btc (minimal) ──────────────────────────────────────────

const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function toBase58btc(bytes: Uint8Array): string {
  let leadingZeros = 0;
  for (const b of bytes) { if (b === 0) leadingZeros++; else break; }
  let num = 0n;
  for (const b of bytes) { num = (num << 8n) | BigInt(b); }
  if (num === 0n) return 'z' + B58[0].repeat(leadingZeros || 1);
  let enc = '';
  while (num > 0n) { enc = B58[Number(num % 58n)] + enc; num = num / 58n; }
  return 'z' + B58[0].repeat(leadingZeros) + enc;
}

function fromBase58btc(encoded: string): Uint8Array {
  if (encoded[0] !== 'z') throw new Error('Expected multibase "z" prefix');
  const b58 = encoded.slice(1);
  let num = 0n;
  let leadingZeros = 0;
  for (const ch of b58) {
    if (ch === '1') { leadingZeros++; continue; }
    break;
  }
  for (const ch of b58.slice(leadingZeros)) {
    const idx = B58.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid base58 char: ${ch}`);
    num = num * 58n + BigInt(idx);
  }
  if (num === 0n) return new Uint8Array(leadingZeros || 1);
  const bytes: number[] = [];
  while (num > 0n) { bytes.unshift(Number(num & 0xffn)); num = num >> 8n; }
  const result = new Uint8Array(leadingZeros + bytes.length);
  result.set(bytes, leadingZeros);
  return result;
}
// ── W3C VC Build / Serialize / Deserialize / Verify ─────────────────────────

/**
 * Build a DTG W3C VC with DataIntegrityProof (eddsa-jcs-2022).
 * Algorithm: build unsigned VC → JCS-canonicalize → SHA-256 → Ed25519-sign → multibase encode
 */
export function buildDtgCredential(params: DtgBuildParams): DtgCredentialVc {
  const {
    subtype, issuerDid, subjectDid, claim,
    validFrom, validUntil, verificationMethod, signerSecretKey,
  } = params;

  const createdAt = new Date();
  const credentialSubject: Record<string, unknown> = { id: subjectDid, ...claim };

  const typeArray = subtype === 'RelationshipCard'
    ? ['VerifiableCredential', 'RelationshipCard']
    : ['VerifiableCredential', 'DTGCredential', subtype];

  const unsignedVc: Record<string, unknown> = {
    '@context': [
      'https://www.w3.org/ns/credentials/v2',
      'https://trustoverip.org/dtg/credentials/v1',
      'https://w3id.org/security/data-integrity/v1',
    ],
    type: typeArray,
    issuer: issuerDid,
    validFrom: new Date(validFrom * 1000).toISOString(),
    ...(validUntil ? { validUntil: new Date(validUntil * 1000).toISOString() } : {}),
    credentialSubject,
  };

  const canonical = jcsCanonicalize(unsignedVc);
  const digest = sha256(new TextEncoder().encode(canonical));
  const sigBytes = signEd25519(digest, signerSecretKey);
  const proofValue = toBase58btc(sigBytes);

  return {
    ...unsignedVc,
    proof: {
      type: 'DataIntegrityProof',
      cryptosuite: 'eddsa-jcs-2022',
      created: createdAt.toISOString(),
      verificationMethod,
      proofPurpose: 'assertionMethod',
      proofValue,
    },
  } as DtgCredentialVc;
}

export function serializeDtgCredential(vc: DtgCredentialVc): string {
  return JSON.stringify(vc);
}

export function deserializeDtgCredential(json: string): DtgCredentialVc {
  const obj = JSON.parse(json);
  if (!obj.proof || obj.proof.type !== 'DataIntegrityProof') {
    throw new Error('deserializeDtgCredential: missing or invalid proof');
  }
  return obj as DtgCredentialVc;
}

/**
 * Verify a DataIntegrityProof (eddsa-jcs-2022).
 * Strip proof → JCS-canonicalize → SHA-256 → decode multibase → Ed25519-verify.
 */
export function verifyDtgProof(
  vc: DtgCredentialVc,
  signerPublicKey: Uint8Array,
): boolean {
  try {
    const { proof, ...unsigned } = vc as DtgCredentialVc & { proof: { type: string; proofValue?: string } };
    if (!proof || proof.type !== 'DataIntegrityProof' || !proof.proofValue) return false;
    const canonical = jcsCanonicalize(unsigned);
    const digest = sha256(new TextEncoder().encode(canonical));
    const sig = fromBase58btc(proof.proofValue);
    if (sig.length !== 64) return false;
    return verifyEd25519(sig, digest, signerPublicKey);
  } catch { return false; }
}
