/**
 * Create a did:scid:vh VTA whose keys come from a root seed.
 *
 * `ScidVhMethod.create()` (@p2p-trust-stack/core/did/scid-vh-method.js) generates random keys
 * internally and cannot be given keys, so this mirrors its genesis-entry
 * construction line for line with seed-derived keys (index 0 current, index 1
 * pre-committed). The result resolves with the upstream `ScidVhMethod`, and
 * later rotations use upstream `ScidVhMethod.rotate()` unchanged (it accepts
 * key pairs). Part of divergence D3.
 */
import { base58btc } from 'multiformats/bases/base58';
import { ed25519ToX25519, signEd25519 } from '@p2p-trust-stack/core/crypto/primitives.js';
import type { Ed25519KeyPair } from '@p2p-trust-stack/core/crypto/primitives.js';
import { buildDidPeer4Document } from '@p2p-trust-stack/core/did/create.js';
import { computeNextKeyCommitments, computeRotationEntryDigest } from '@p2p-trust-stack/core/did/rotation-codec.js';
import type { DidDocument, DidParameters, ServiceEndpoint } from '@p2p-trust-stack/core/did/types.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import { rotationKeyPair } from './seed-keys.js';

export interface SeededVtaGenesis {
  did: string;
  document: DidDocument;
  log: RotationLogEntry[];
  signingKeyPair: Ed25519KeyPair;
  agreementKeyPair: { secretKey: Uint8Array; publicKey: Uint8Array };
  nextSigningKeyPair: Ed25519KeyPair;
}

export function createScidVhFromSeed(
  rootSeed: Uint8Array,
  opts: { transport?: ServiceEndpoint; createdAt?: number } = {},
): SeededVtaGenesis {
  const signingKeyPair = rotationKeyPair(rootSeed, 0);
  const agreementKeyPair = ed25519ToX25519(signingKeyPair.secretKey);
  const nextSigningKeyPair = rotationKeyPair(rootSeed, 1);

  const document = buildDidPeer4Document(signingKeyPair.publicKey, agreementKeyPair.publicKey, opts.transport);
  const nextKeyCommitments = computeNextKeyCommitments([nextSigningKeyPair.publicKey]);
  const parameters: DidParameters = {
    nextKeyHashes: nextKeyCommitments.map((h) => Buffer.from(h).toString('base64')),
  };
  const documentWithParams: DidDocument = { ...document, parameters, alsoKnownAs: [] };

  const unsignedEntry = {
    version: 0,
    parameters,
    didDocument: { ...documentWithParams, id: 'did:scid:vh:1:{SCID}' },
    prevHash: null as Uint8Array | null,
    nextKeyCommitments,
    createdAt: opts.createdAt ?? Math.floor(Date.now() / 1000),
  };
  // Same SCID derivation as ScidVhMethod: base58btc(digest of the placeholder entry).
  const did = `did:scid:vh:1:${base58btc.encode(computeRotationEntryDigest(unsignedEntry))}`;
  const documentWithId: DidDocument = { ...documentWithParams, id: did };

  const finalUnsigned = { ...unsignedEntry, didDocument: documentWithId };
  const digest = computeRotationEntryDigest(finalUnsigned);
  const entry0: RotationLogEntry = {
    ...finalUnsigned,
    digest,
    signature: signEd25519(digest, signingKeyPair.secretKey),
    // Classical-only genesis; the field mirrors the stack's reader output (which
    // always carries the optional ML-DSA-65 slot) so entries compare equal.
    mlDsa65Signature: undefined,
    witnessAttestations: [],
  };

  return { did, document: documentWithId, log: [entry0], signingKeyPair, agreementKeyPair, nextSigningKeyPair };
}
