/**
 * SpeculativeRotationService — computes a rotation entry with a name in
 * alsoKnownAs WITHOUT persisting it to the rotation log store.
 *
 * This is the core of the "speculative DID log roll" mechanism. The rotation
 * entry is fully computed (signed, digest computed, DID document built) but
 * NOT written to the rotation log. The entry is held in memory and passed to
 * the transaction coordinator's participants.
 *
 * If the transaction commits:
 *   → The agent-side participant finalizes the entry (writes to rotation log).
 *
 * If the transaction aborts:
 *   → The entry is simply discarded. No rollback needed — it was never
 *     persisted.
 *
 * This is shared-core DID logic — used by both agent and utility server code.
 */

import type { Ed25519KeyPair } from '../crypto/primitives.js';
import { signEd25519, ed25519ToX25519 } from '../crypto/primitives.js';
import { buildDidPeer4Document } from './create.js';
import { computeRotationEntryDigest, computeNextKeyCommitment } from './rotation-codec.js';
import type { DidDocument, DidParameters, ServiceEndpoint } from './types.js';
import type { RotationLogEntry } from './rotation-types.js';
import type { Vrc } from '../vtc/types.js';
import { buildNameUri } from './name-uri.js';

// ---------------------------------------------------------------------------
// bytesEqual helper (same as scid-vh-method.ts)
// ---------------------------------------------------------------------------

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SpeculativeRotationParams {
  /** The name being claimed. */
  name: string;
  /** The namespace for the name. */
  namespace: string;
  /** The agent's DID. */
  did: string;
  /** The current rotation log (must contain at least the genesis entry). */
  currentLog: RotationLogEntry[];
  /** The outgoing signing key pair (must match the current key in the log). */
  outgoingSigningKeyPair: Ed25519KeyPair;
  /** The new signing key pair (must match a nextKeyCommitment in the log). */
  newSigningKeyPair: Ed25519KeyPair;
  /** The next signing public key (for pre-rotation commitment). */
  nextSigningPublicKey: Uint8Array;
  /** Optional witness attestations for the rotation. */
  witnessAttestations?: Vrc[];
  /** Optional transport service endpoint to include in the DID document. */
  transport?: ServiceEndpoint;
}

export interface SpeculativeRotationResult {
  /** The fully computed rotation entry (signed, with digest). NOT persisted. */
  rotationEntry: RotationLogEntry;
  /** The new DID document with the name in alsoKnownAs. */
  didDocument: DidDocument;
  /** The name URI (e.g., vta:fpn:alice). */
  nameUri: string;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class SpeculativeRotationService {
  /**
   * Compute a speculative rotation entry that adds a name to the DID
   * document's alsoKnownAs array.
   *
   * This performs ALL the same validation and computation as
   * ScidVhMethod.rotate() EXCEPT it does NOT call store.appendEntry().
   * The returned entry is fully valid and signed, but not yet persisted.
   *
   * @throws If validation fails (key mismatch, name already claimed, etc.)
   */
  async computeSpeculativeRotation(
    params: SpeculativeRotationParams,
  ): Promise<SpeculativeRotationResult> {
    const {
      name,
      namespace,
      currentLog,
      outgoingSigningKeyPair,
      newSigningKeyPair,
      nextSigningPublicKey,
      witnessAttestations,
      transport,
    } = params;

    if (currentLog.length === 0) {
      throw new Error(
        'SpeculativeRotation: currentLog must contain at least the genesis entry',
      );
    }

    const prevEntry = currentLog[currentLog.length - 1];
    const nameUri = buildNameUri(namespace, name);

    // ── Validation 1: outgoing key must match current key ──────────────
    const prevDocumentSigningKey = await extractSigningPublicKey(prevEntry.didDocument);
    if (!bytesEqual(outgoingSigningKeyPair.publicKey, prevDocumentSigningKey)) {
      throw new Error(
        'SpeculativeRotation: outgoingSigningKeyPair does not match the ' +
        "previous entry's current signing key",
      );
    }

    // ── Validation 2: new key must match a nextKeyCommitment ───────────
    const expectedCommitment = computeNextKeyCommitment(newSigningKeyPair.publicKey);
    const matchesAny = prevEntry.nextKeyCommitments.some(c =>
      bytesEqual(expectedCommitment, c),
    );
    if (!matchesAny) {
      throw new Error(
        'SpeculativeRotation: newSigningKeyPair does not match any of the ' +
        "previous entry's nextKeyCommitments",
      );
    }

    // ── Validation 3: name must not already be claimed ─────────────────
    const currentNames = prevEntry.didDocument.alsoKnownAs ?? [];
    if (currentNames.includes(nameUri)) {
      throw new Error(
        `SpeculativeRotation: name "${nameUri}" is already claimed`,
      );
    }

    // ── Build new DID document ─────────────────────────────────────────
    const newAlsoKnownAs = [...currentNames, nameUri];
    const prevParameters = prevEntry.parameters ?? {};
    const agreementKeyPair = ed25519ToX25519(newSigningKeyPair.secretKey);
    const newDocument = buildDidPeer4Document(
      newSigningKeyPair.publicKey,
      agreementKeyPair.publicKey,
      transport,
    );

    const nextKeyCommitment = computeNextKeyCommitment(nextSigningPublicKey);
    const newParameters: DidParameters = {
      ...prevParameters,
      nextKeyHashes: [Buffer.from(nextKeyCommitment).toString('base64')],
    };

    const documentWithId: DidDocument = {
      ...newDocument,
      id: prevEntry.didDocument.id,
      alsoKnownAs: newAlsoKnownAs,
      parameters: newParameters,
    };

    // ── Build unsigned entry ───────────────────────────────────────────
    const nextKeyCommitments = [nextKeyCommitment];
    const unsignedEntry = {
      version: prevEntry.version + 1,
      parameters: newParameters,
      didDocument: documentWithId,
      prevHash: (prevEntry.digest as Uint8Array) ?? null,
      nextKeyCommitments,
      createdAt: Math.floor(Date.now() / 1000),
    };

    const digest = computeRotationEntryDigest(unsignedEntry);

    // ── Sign with outgoing key (key-continuity proof) ──────────────────
    const signature = signEd25519(digest, outgoingSigningKeyPair.secretKey);

    const rotationEntry: RotationLogEntry = {
      ...unsignedEntry,
      digest,
      signature,
      witnessAttestations: witnessAttestations ?? [],
    };

    return {
      rotationEntry,
      didDocument: documentWithId,
      nameUri,
    };
  }
}

// ---------------------------------------------------------------------------
// Helper: extract signing public key from DID document
// (mirrors scid-vh-method.ts)
// ---------------------------------------------------------------------------

async function extractSigningPublicKey(doc: DidDocument): Promise<Uint8Array> {
  const vm = doc.verificationMethod.find((m) => m.id === '#key-1');
  if (!vm) {
    throw new Error(
      'extractSigningPublicKey: no #key-1 verification method found in DID document',
    );
  }
  // Multikey format: base58btc with 'z' multibase prefix.
  // The decoded bytes include a 2-byte multicodec prefix (0xed01 for
  // Ed25519 public key).  We strip it to get the raw 32-byte key so it
  // can be compared with Ed25519KeyPair.publicKey.
  const key = vm.publicKeyMultibase;
  if (key.startsWith('z')) {
    const { base58btc } = await import('multiformats/bases/base58');
    const decoded = base58btc.decode(key);
    if (decoded.length > 2 && decoded[0] === 0xed && decoded[1] === 0x01) {
      return decoded.slice(2);
    }
    return decoded;
  }
  throw new Error(`Cannot decode verification method key: ${key.slice(0, 20)}...`);
}
