/** Rotation logs that name someone else's DID, for tests: neither uses any key of theirs. */
import { ed25519ToX25519, generateEd25519KeyPair, signEd25519 } from '@p2p-trust-stack/core/crypto/primitives.js';
import { buildDidPeer4Document } from '@p2p-trust-stack/core/did/create.js';
import { computeNextKeyCommitment, computeRotationEntryDigest, encodeRotationLogEntry } from '@p2p-trust-stack/core/did/rotation-codec.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import { createScidVhFromSeed } from '../src/identity/create-from-seed.ts';

export interface ForgedLog { log: RotationLogEntry[]; root: { publicKey: Uint8Array; secretKey: Uint8Array }; version: number }

export const encodeLog = (log: RotationLogEntry[]): string[] => log.map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64'));

function seal(entry: Omit<RotationLogEntry, 'digest' | 'signature' | 'witnessAttestations'>, secretKey: Uint8Array): RotationLogEntry {
  const digest = computeRotationEntryDigest(entry);
  return { ...entry, digest, signature: signEd25519(digest, secretKey), witnessAttestations: [] };
}

/** A well-formed first entry with the forger's own keys, naming `did`. */
export function forgedGenesis(did: string): ForgedLog {
  const g = createScidVhFromSeed(globalThis.crypto.getRandomValues(new Uint8Array(32)));
  const { version, parameters, didDocument, prevHash, nextKeyCommitments, createdAt } = g.log[0];
  const entry = seal({ version, parameters, didDocument: { ...didDocument, id: did }, prevHash, nextKeyCommitments, createdAt }, g.signingKeyPair.secretKey);
  return { log: [entry], root: g.signingKeyPair, version: 0 };
}

/** The real log of `did`, followed by an entry that its keys never signed. */
export function forgedLastEntry(did: string, real: RotationLogEntry[]): ForgedLog {
  const root = generateEd25519KeyPair();
  const last = real.at(-1)!;
  const entry = seal({
    version: last.version + 1, parameters: last.parameters,
    didDocument: { ...buildDidPeer4Document(root.publicKey, ed25519ToX25519(root.secretKey).publicKey), id: did },
    prevHash: last.digest, nextKeyCommitments: [computeNextKeyCommitment(root.publicKey)], createdAt: last.createdAt,
  }, root.secretKey);
  return { log: [...real, entry], root, version: entry.version };
}
