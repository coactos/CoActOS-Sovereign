/**
 * Verify a person's VTA from the rotation log their device presents.
 *
 * VTAs are did:scid:vh: the DID is self-certifying (SCID = hash of the genesis
 * entry) and every entry is hash-chained and signed, so the instance can verify
 * the identity from the log alone, without trusting where the log came from.
 *
 * Wire format: rotationLog = base64(encodeRotationLogEntry(entry)) per entry,
 * i.e. the trust stack's own CESR codec.
 */
import { ScidVhMethod } from '../../../src/did/scid-vh-method.js';
import { decodeRotationLogEntry } from '../../../src/did/rotation-codec.js';
import { extractEd25519PublicKey, extractX25519PublicKey } from '../../../src/relationship/key-extract.js';
import { verifyEd25519 } from '../../../src/crypto/primitives.js';
import type { RotationLogEntry } from '../../../src/did/rotation-types.js';
import type { DidDocument } from '../../../src/did/types.js';

export class VtaVerificationError extends Error {}

export interface VerifiedVta {
  did: string;
  document: DidDocument;
  log: RotationLogEntry[];
  signingPublicKey: Uint8Array;
  agreementPublicKey: Uint8Array;
}

const MAX_LOG_ENTRIES = 256;

export function verifyVtaLog(did: string, rotationLog: unknown): VerifiedVta {
  if (typeof did !== 'string' || !did.startsWith('did:scid:vh:')) {
    throw new VtaVerificationError('VTAs must be did:scid:vh identifiers');
  }
  if (!Array.isArray(rotationLog) || rotationLog.length === 0 || rotationLog.length > MAX_LOG_ENTRIES) {
    throw new VtaVerificationError('rotationLog must be a non-empty array of encoded entries');
  }
  let log: RotationLogEntry[];
  try {
    log = rotationLog.map((e) => {
      if (typeof e !== 'string') throw new Error('entry is not a string');
      return decodeRotationLogEntry(new Uint8Array(Buffer.from(e, 'base64')));
    });
  } catch (err) {
    throw new VtaVerificationError(`rotationLog could not be decoded: ${(err as Error).message}`);
  }

  const method = new ScidVhMethod({
    store: { getLog: () => log, getLatestEntry: () => log.at(-1) } as never,
  });
  let document: DidDocument;
  try {
    document = method.resolve(did);
  } catch (err) {
    throw new VtaVerificationError(`rotation log does not verify for ${did}: ${(err as Error).message}`);
  }
  if (document.id !== did) throw new VtaVerificationError('resolved DID document does not match the DID');

  return {
    did,
    document,
    log,
    signingPublicKey: extractEd25519PublicKey(document),
    agreementPublicKey: extractX25519PublicKey(document),
  };
}

/** Verify a detached Ed25519 signature (base64) over `statement` by the VTA's current signing key. */
export function verifyVtaSignature(vta: VerifiedVta, statement: string, signatureB64: unknown): void {
  if (typeof signatureB64 !== 'string') throw new VtaVerificationError('signature is required');
  const sig = new Uint8Array(Buffer.from(signatureB64, 'base64'));
  if (sig.length !== 64 || !verifyEd25519(sig, new TextEncoder().encode(statement), vta.signingPublicKey)) {
    throw new VtaVerificationError('signature does not verify against the VTA signing key');
  }
}
