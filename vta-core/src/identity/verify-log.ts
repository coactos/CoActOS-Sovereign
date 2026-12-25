/**
 * Verify a person's VTA from its rotation log (shared by instances and devices).
 *
 * VTAs are did:scid:vh: the DID is self-certifying (SCID = hash of the genesis
 * entry) and every entry is hash-chained and signed, so the instance can verify
 * the identity from the log alone, without trusting where the log came from.
 *
 * Wire format: rotationLog = base64(encodeRotationLogEntry(entry)) per entry,
 * i.e. the trust stack's own CESR codec.
 */
import { base58btc } from 'multiformats/bases/base58';
import { ScidVhMethod } from '@p2p-trust-stack/core/did/scid-vh-method.js';
import { computeRotationEntryDigest, decodeRotationLogEntry } from '@p2p-trust-stack/core/did/rotation-codec.js';
import { extractEd25519PublicKey, extractX25519PublicKey } from '@p2p-trust-stack/core/relationship/key-extract.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import type { DidDocument } from '@p2p-trust-stack/core/did/types.js';

export class VtaVerificationError extends Error {}

function fromBase64(s: string): Uint8Array {
  const bin = globalThis.atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface VerifiedVta {
  did: string;
  document: DidDocument;
  log: RotationLogEntry[];
  signingPublicKey: Uint8Array;
  agreementPublicKey: Uint8Array;
}

const MAX_LOG_ENTRIES = 256;
const SCID_PREFIX = 'did:scid:vh:1:';

/** The DID a first entry makes: the hash of that entry, with a placeholder where the DID goes. */
function didMadeFrom(genesis: RotationLogEntry): string {
  const { version, parameters, didDocument, prevHash, nextKeyCommitments, createdAt } = genesis;
  return SCID_PREFIX + base58btc.encode(computeRotationEntryDigest({
    version, parameters, didDocument: { ...didDocument, id: `${SCID_PREFIX}{SCID}` }, prevHash, nextKeyCommitments, createdAt,
  }));
}

/**
 * The current document of `did`, or a VtaVerificationError unless the DID was made from the
 * log's first entry and every entry is valid. `ScidVhMethod.resolve` (stack 0.2.0) checks
 * neither: it takes the DID as given, and stops at the first invalid entry without an error.
 */
export function resolveWholeLog(did: string, log: RotationLogEntry[]): DidDocument {
  const latest = log.at(-1);
  if (!latest) throw new VtaVerificationError('the rotation log is empty');
  let document: DidDocument;
  let madeDid: string;
  try {
    document = new ScidVhMethod({ store: { getLog: () => log, getLatestEntry: () => latest } as never }).resolve(did);
    madeDid = didMadeFrom(log[0]);
  } catch (err) {
    throw new VtaVerificationError(`rotation log does not verify for ${did}: ${(err as Error).message}`);
  }
  if (madeDid !== did) throw new VtaVerificationError('the rotation log is not the one this DID was made from');
  // It returns the last valid entry's own document, so any other one means later entries were left out.
  if (document !== latest.didDocument) throw new VtaVerificationError('the rotation log has an entry that is not valid');
  if (document.id !== did) throw new VtaVerificationError('resolved DID document does not match the DID');
  return document;
}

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
      return decodeRotationLogEntry(fromBase64(e));
    });
  } catch (err) {
    throw new VtaVerificationError(`rotationLog could not be decoded: ${(err as Error).message}`);
  }

  const document = resolveWholeLog(did, log);

  return {
    did,
    document,
    log,
    signingPublicKey: extractEd25519PublicKey(document),
    agreementPublicKey: extractX25519PublicKey(document),
  };
}
