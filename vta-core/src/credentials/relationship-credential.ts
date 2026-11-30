/**
 * Peer relationships between two people's VTAs (divergence D17).
 *
 * Upstream (`src/relationship/`) runs an RFI/RFA handshake over TSP, then a
 * "personhood" acknowledgement on both sides, then each agent mints a
 * self-signed peer VRC and sends it to the other. CoActOS devices reach each
 * other only through their instance, so the same steps are relayed by it:
 *
 *   request (RFI)  — the initiator's signed statement "I know <responder>",
 *   accept  (RFA)  — the responder's signed reply over the request's digest,
 *
 * both signed with each person's current VTA key (the "I know this person"
 * acknowledgement is the act of signing), each verified against the other's
 * did:scid:vh rotation log. Each side then mints its VRC — issuer itself,
 * subject the other — carrying the same claim fields as upstream's
 * `mintPeerVrc` (relationshipType, rfiDigest, rfaReplyDigest, establishedAt).
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { buildDtgCredential, verifyDtgProof, type DtgCredentialVc } from '@p2p-trust-stack/core/services/dtg-credential.js';
import { extractEd25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import { artifactDigest } from './signature-credential.js';

export const RELATIONSHIP_CREDENTIAL = 'RelationshipCredential';
export type RelationshipMethod = 'in_person' | 'relayed';

export interface HandshakeMessage {
  type: 'coactos-relationship-request' | 'coactos-relationship-accept';
  /** The instance relaying it and its ceremony session. */
  instance: string;
  session: string;
  nonce: string;
  from: string;
  to: string;
  method: RelationshipMethod;
  /** Accept only: the digest of the request being answered. */
  requestDigest?: string;
  rootKeyVersion: number;
  at: string;
}

export interface SignedHandshake {
  message: HandshakeMessage;
  /** Ed25519 over the UTF-8 of the message digest, base64url. */
  signature: string;
}

export class RelationshipError extends Error {}

export const handshakeDigest = (m: HandshakeMessage) => artifactDigest(m);

export function signHandshake(message: HandshakeMessage, rootSecretKey: Uint8Array): SignedHandshake {
  const sig = ed25519.sign(new TextEncoder().encode(handshakeDigest(message)), rootSecretKey);
  return { message, signature: b64url(sig) };
}

/** The key a VTA used at a given version of its (already verified) rotation log. */
function keyAt(log: RotationLogEntry[], version: number): Uint8Array {
  const entry = log.find((e) => e.version === version);
  if (!entry) throw new RelationshipError(`the signer's rotation log has no version ${version}`);
  return extractEd25519PublicKey(entry.didDocument);
}

/**
 * Check a handshake message against its signer's verified rotation log and
 * what this ceremony expects. Returns its digest (the rfiDigest / rfaReplyDigest).
 */
export function verifyHandshake(
  signed: SignedHandshake,
  signerLog: RotationLogEntry[],
  expect: { type: HandshakeMessage['type']; instance: string; session: string; nonce: string; from: string; to: string; requestDigest?: string },
): string {
  const m = signed?.message;
  if (!m || typeof signed.signature !== 'string') throw new RelationshipError('malformed handshake');
  for (const k of ['type', 'instance', 'session', 'nonce', 'from', 'to'] as const) {
    if (m[k] !== expect[k]) throw new RelationshipError(`handshake ${k} does not match this ceremony`);
  }
  if (expect.requestDigest !== undefined && m.requestDigest !== expect.requestDigest) {
    throw new RelationshipError('the acceptance answers a different request');
  }
  if (!Number.isInteger(m.rootKeyVersion)) throw new RelationshipError('handshake has no key version');
  const digest = handshakeDigest(m);
  const ok = ed25519.verify(fromB64url(signed.signature), new TextEncoder().encode(digest), keyAt(signerLog, m.rootKeyVersion));
  if (!ok) throw new RelationshipError('handshake signature does not verify');
  return digest;
}

export interface PeerRelationshipClaim {
  relationshipType: 'peer-relationship';
  rfiDigest: string;
  rfaReplyDigest: string;
  establishedAt: string;
  method: RelationshipMethod;
  rootKeyVersion: number;
}

export function buildPeerVrc(p: {
  issuerDid: string;
  subjectDid: string;
  rootSecretKey: Uint8Array;
  rootKeyVersion: number;
  rfiDigest: string;
  rfaReplyDigest: string;
  method: RelationshipMethod;
  establishedAt?: Date;
}): DtgCredentialVc {
  const now = Math.floor(Date.now() / 1000);
  const claim: PeerRelationshipClaim = {
    relationshipType: 'peer-relationship',
    rfiDigest: p.rfiDigest,
    rfaReplyDigest: p.rfaReplyDigest,
    establishedAt: (p.establishedAt ?? new Date()).toISOString(),
    method: p.method,
    rootKeyVersion: p.rootKeyVersion,
  };
  return buildDtgCredential({
    subtype: RELATIONSHIP_CREDENTIAL,
    id: `urn:uuid:${globalThis.crypto.randomUUID()}`,
    issuerDid: p.issuerDid,
    subjectDid: p.subjectDid,
    claim: claim as unknown as Record<string, unknown>,
    validFrom: now,
    verificationMethod: `${p.issuerDid}#key-1`,
    signerSecretKey: p.rootSecretKey,
  });
}

export interface VerifiedPeerVrc {
  issuer: string;
  subject: string;
  claim: PeerRelationshipClaim;
}

/** Verify a peer VRC against its issuer's verified rotation log (and, optionally, the ceremony it came from). */
export function verifyPeerVrc(
  vc: unknown,
  issuerLog: RotationLogEntry[],
  expect: { issuer?: string; subject?: string; rfiDigest?: string; rfaReplyDigest?: string } = {},
): VerifiedPeerVrc {
  const cred = vc as DtgCredentialVc & { credentialSubject: Record<string, unknown> };
  if (!cred || !Array.isArray(cred.type) || !cred.type.includes(RELATIONSHIP_CREDENTIAL)) throw new RelationshipError('not a RelationshipCredential');
  const s = cred.credentialSubject;
  if (s?.relationshipType !== 'peer-relationship') throw new RelationshipError('not a peer relationship');
  if (expect.issuer && cred.issuer !== expect.issuer) throw new RelationshipError('issued by someone else');
  if (expect.subject && s.id !== expect.subject) throw new RelationshipError('about someone else');
  if (expect.rfiDigest && s.rfiDigest !== expect.rfiDigest) throw new RelationshipError('refers to a different request');
  if (expect.rfaReplyDigest && s.rfaReplyDigest !== expect.rfaReplyDigest) throw new RelationshipError('refers to a different acceptance');
  if (typeof cred.proof?.verificationMethod !== 'string' || !cred.proof.verificationMethod.startsWith(`${cred.issuer}#`)) {
    throw new RelationshipError('proof does not reference the issuer');
  }
  if (!Number.isInteger(s.rootKeyVersion)) throw new RelationshipError('credential has no key version');
  if (!verifyDtgProof(cred, keyAt(issuerLog, s.rootKeyVersion as number))) throw new RelationshipError('credential signature does not verify');
  return {
    issuer: cred.issuer, subject: s.id as string,
    claim: {
      relationshipType: 'peer-relationship', rfiDigest: s.rfiDigest as string, rfaReplyDigest: s.rfaReplyDigest as string,
      establishedAt: s.establishedAt as string, method: s.method as RelationshipMethod, rootKeyVersion: s.rootKeyVersion as number,
    },
  };
}

/**
 * The short code both people compare on their screens during an in-person
 * ceremony: derived from the session nonce and both DIDs.
 */
export function safetyCode(sha256: (b: Uint8Array) => Uint8Array, nonce: string, didA: string, didB: string): string {
  const [x, y] = [didA, didB].sort();
  const h = sha256(new TextEncoder().encode(`coactos-relationship|${nonce}|${x}|${y}`));
  const n = ((h[0] << 16) | (h[1] << 8) | h[2]) % 1_000_000;
  return String(n).padStart(6, '0').replace(/(\d{3})(\d{3})/, '$1 $2');
}

function b64url(b: Uint8Array): string {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromB64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
