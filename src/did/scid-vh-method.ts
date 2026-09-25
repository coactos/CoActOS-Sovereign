/**
 * ScidVhMethod — did:scid:vh DID method implementation (spec-aligned, Phase 4).
 *
 * did:scid:vh is a Self-Certifying Identifier with Verifiable History — the
 * libp2p-native equivalent of did:webvh. Aligned with the ToIP `did:scid:vh`
 * Working Draft 03.
 *
 * Key properties:
 *   - Metamethod `scid` + variant `vh` + version `1` — clean separation
 *   - SCID: base58btc(multihash(JCS(inception_entry))) — self-certifying
 *   - JCS (RFC 8785) canonicalization for deterministic serialization
 *   - Multi-candidate pre-rotation (nextKeyCommitments array)
 *   - parameters block in DID document: alsoKnownAs, nextKeyHashes, controller
 *   - Rotation log: hash-chained, append-only, witness-attestable
 *   - `src` parameter on resolve() as a resolution hint (not part of the DID)
 *
 * ## DID Format
 *
 *   did:scid:vh:<version>:<base58btc_hash>
 *
 *   Example: did:scid:vh:1:6Mkr6cy8emkvrxxEdW2rBfGv61cPpZxHmrBmEFXJS6LyPJ2
 *
 * ## Migration from did:scidvh
 *
 * The previous did:scidvh flat format (`did:scidvh:<scid>`) is replaced by
 * the spec-aligned metamethod/variant/version format. The SCID derivation
 * math is identical; only the prefix string changes.
 *
 * Implements the VidMethod interface with supportsRotation: true.
 */

import { base58btc } from 'multiformats/bases/base58';
import { generateEd25519KeyPair, ed25519ToX25519, signEd25519, verifyEd25519, type Ed25519KeyPair } from '../crypto/primitives.js';
import { buildDidPeer4Document } from './create.js';
import { computeRotationEntryDigest, computeNextKeyCommitments, computeNextKeyCommitment } from './rotation-codec.js';
import { verifyWitnessAttestation } from './witness-attestation.js';
import type { DidDocument, DidParameters, ServiceEndpoint, VerificationMethod } from './types.js';
import type { VidMethod, VidMethodCreateResult } from './vid-method.js';
import type { RotationLogEntry } from './rotation-types.js';
import type { RotationLogStore } from './rotation-log-store.js';
import type { Vrc, VtcGovernanceDoc } from '../vtc/types.js';

// ---------------------------------------------------------------------------
// bytesEqual helper
// ---------------------------------------------------------------------------

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Extract the "current" signing public key from a DidDocument
// ---------------------------------------------------------------------------

function extractSigningPublicKey(doc: DidDocument): Uint8Array {
  const vm = doc.verificationMethod.find((m: VerificationMethod) => m.id === '#key-1');
  if (!vm) {
    throw new Error('extractSigningPublicKey: no #key-1 verification method found in DID document');
  }
  const decoded = base58btc.decode(vm.publicKeyMultibase);
  return decoded.slice(2); // Strip 2-byte multicodec prefix (0xed 0x01)
}


/**
 * Derive a SCID from a genesis entry using the did:webvh algorithm adapted
 * for JCS canonicalization: base58btc(multihash(JCS(inception_entry))).
 *
 * The inception entry is the same shape as a rotation entry but with:
 *   - version = 0
 *   - prevHash = null
 *   - The DID string replaced with "{SCID}" placeholder before hashing
 *   - After computing the SCID, the placeholder is replaced with the real value
 */
function deriveScid(entry: Pick<RotationLogEntry, 'version' | 'parameters' | 'didDocument' | 'prevHash' | 'nextKeyCommitments' | 'createdAt'>): string {
  const digest = computeRotationEntryDigest(entry);
  return base58btc.encode(digest);
}

// ---------------------------------------------------------------------------
// ScidVhMethodConfig
// ---------------------------------------------------------------------------

export interface ScidVhMethodConfig {
  /** Optional Witness VTC governance doc for attestation requirements. */
  witnessVtc?: VtcGovernanceDoc;
  /** Minimum number of valid attestation VRCs required (default: 1). */
  minAttestations?: number;
  /** Rotation log store for persistence. */
  store?: RotationLogStore;
}

/** Result of ScidVhMethod.create() — includes pre-committed next key pairs. */
export interface ScidVhMethodCreateResult extends VidMethodCreateResult {
  /** The version-0 rotation log entry. */
  log: RotationLogEntry[];
  /** Pre-committed NEXT signing key pairs (pair for each nextKeyCommitment). */
  nextSigningKeyPairs: Ed25519KeyPair[];
}

// ---------------------------------------------------------------------------
// ScidVhMethod
// ---------------------------------------------------------------------------

export class ScidVhMethod implements VidMethod {
  readonly methodName = 'did:scid:vh';
  readonly supportsRotation = true;

  /** ScidVhMethod supports alsoKnownAs via parameters block. */
  readonly supportsAlsoKnownAs = true;

  private config: ScidVhMethodConfig;

  constructor(config: ScidVhMethodConfig = {}) {
    this.config = config;
  }

  /** Inject/replace the RotationLogStore. */
  setStore(store: RotationLogStore): void {
    this.config = { ...this.config, store };
  }

  /**
   * Return the name binding type supported by this method.
   * did:scid:vh uses alsoKnownAs in the DID document's parameters block.
   */
  getNameBindingType(): 'alsoKnownAs' | 'vrc' | 'none' {
    return 'alsoKnownAs';
  }

  /**
   * Read the current alsoKnownAs names from the latest rotation entry's
   * DID document. Returns empty array if none are set.
   */
  getAlsoKnownAs(did: string): string[] {
    if (!this.config.store) return [];
    const latest = this.config.store.getLatestEntry(did);
    if (!latest) return [];
    return latest.didDocument.alsoKnownAs ?? [];
  }

  // ---------------------------------------------------------------------------
  // create()
  // ---------------------------------------------------------------------------

  async create(transport?: ServiceEndpoint): Promise<ScidVhMethodCreateResult> {
    // 1. Generate signing keypair 0 (current) + next keypairs (pre-committed).
    const signingKeyPair = generateEd25519KeyPair();
    const agreementKeyPair = ed25519ToX25519(signingKeyPair.secretKey);
    const nextSigningKeyPairs = [generateEd25519KeyPair()];

    // 2. Build DID document with alsoKnownAs + parameters stub.
    const document = buildDidPeer4Document(signingKeyPair.publicKey, agreementKeyPair.publicKey, transport);
    const parameters: DidParameters = {
      nextKeyHashes: computeNextKeyCommitments(nextSigningKeyPairs.map(kp => kp.publicKey)).map(h => Buffer.from(h).toString('base64')),
    };
    const documentWithParams: DidDocument = { ...document, parameters, alsoKnownAs: [] };

    // 3. Compute the SCID: first compute the digest with a placeholder DID,
    //    then substitute the real SCID into the document.
    const placeholderDid = 'did:scid:vh:1:{SCID}';
    const docWithPlaceholder: DidDocument = { ...documentWithParams, id: placeholderDid };

    const nextKeyCommitments = computeNextKeyCommitments(nextSigningKeyPairs.map(kp => kp.publicKey));
    const unsignedEntry = {
      version: 0,
      parameters,
      didDocument: docWithPlaceholder,
      prevHash: null as Uint8Array | null,
      nextKeyCommitments,
      createdAt: Math.floor(Date.now() / 1000),
    };

    const scid = deriveScid(unsignedEntry);
    const did = `did:scid:vh:1:${scid}`;
    const documentWithId: DidDocument = { ...documentWithParams, id: did };

    const finalUnsigned = { ...unsignedEntry, didDocument: documentWithId };
    const digest = computeRotationEntryDigest(finalUnsigned);
    const signature = signEd25519(digest, signingKeyPair.secretKey);

    const entry0: RotationLogEntry = {
      ...finalUnsigned,
      digest,
      signature,
      witnessAttestations: [],
    };

    this.config.store?.appendEntry(did, entry0);

    return {
      did,
      document: documentWithId,
      signingKeyPair,
      agreementKeyPair,
      log: [entry0],
      nextSigningKeyPairs,
    };
  }

  // ---------------------------------------------------------------------------
  // resolve() — now accepts optional `src` parameter (Phase 4 spec alignment)
  // ---------------------------------------------------------------------------

  /**
   * Resolve a did:scid:vh DID to its current DID document.
   *
   * @param did  The full DID string (e.g., "did:scid:vh:1:6Mkr...").
   * @param src  Optional resolution hint — a transport URL or peer address.
   *             Ignored by the local resolver but passed through for consumers
   *             that route resolution through a specific infrastructure path.
   *             This is the spec-defined `src` DID URL query parameter.
   */
  resolve(did: string, src?: string): DidDocument {
    if (!this.config.store) {
      throw new Error('ScidVhMethod.resolve: no RotationLogStore configured');
    }

    // Accept both current and legacy DID formats for compatibility during migration.
    const log = this.config.store.getLog(did);
    if (log.length === 0) {
      throw new Error(`ScidVhMethod.resolve: no rotation log found for ${did}`);
    }

    const { validEntries } = this.validateChain(log);
    if (validEntries.length === 0) {
      throw new Error(`ScidVhMethod.resolve: rotation log for ${did} has no valid entries`);
    }

    let trusted = validEntries[validEntries.length - 1];
    if (this.config.witnessVtc) {
      let found = false;
      for (let i = validEntries.length - 1; i >= 0; i--) {
        if (this.hasValidAttestations(validEntries[i])) {
          trusted = validEntries[i];
          found = true;
          break;
        }
      }
      if (!found) {
        throw new Error(
          `ScidVhMethod.resolve: no entry in the rotation log for ${did} has sufficient/valid witness attestations`,
        );
      }
    }

    // If src is provided, attach it to the resolved document for routing hints.
    const resolved = trusted.didDocument;
    if (src) {
      return { ...resolved, parameters: { ...resolved.parameters, src } as DidParameters };
    }
    return resolved;
  }

  // ---------------------------------------------------------------------------
  // verify()
  // ---------------------------------------------------------------------------

  async verify(did: string): Promise<boolean> {
    try {
      this.resolve(did);
      return true;
    } catch {
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // rotate()
  // ---------------------------------------------------------------------------

  async rotate(params: {
    currentLog: RotationLogEntry[];
    outgoingSigningKeyPair: Ed25519KeyPair;
    newSigningKeyPair: Ed25519KeyPair;
    nextSigningPublicKey: Uint8Array;
    witnessAttestations: Vrc[];
    /** Override alsoKnownAs (for name changes without full key rotation). */
    alsoKnownAs?: string[];
    transport?: ServiceEndpoint;
  }): Promise<RotationLogEntry> {
    const { currentLog, outgoingSigningKeyPair, newSigningKeyPair, nextSigningPublicKey, witnessAttestations, alsoKnownAs: overrideAlsoKnownAs } = params;

    if (currentLog.length === 0) {
      throw new Error('ScidVhMethod.rotate: currentLog must contain at least the genesis entry');
    }
    const prevEntry = currentLog[currentLog.length - 1];

    // Verify that outgoingSigningKeyPair matches the current key in prevEntry.
    const prevDocumentSigningKey = extractSigningPublicKey(prevEntry.didDocument);
    if (!bytesEqual(outgoingSigningKeyPair.publicKey, prevDocumentSigningKey)) {
      throw new Error(
        "ScidVhMethod.rotate: outgoingSigningKeyPair does not match the previous entry's current signing key",
      );
    }

    // Verify that newSigningKeyPair's public key matches one of prevEntry.nextKeyCommitments.
    const expectedCommitment = computeNextKeyCommitment(newSigningKeyPair.publicKey);
    const matchesAny = prevEntry.nextKeyCommitments.some(c => bytesEqual(expectedCommitment, c));
    if (!matchesAny) {
      throw new Error(
        "ScidVhMethod.rotate: newSigningKeyPair does not match any of the previous entry's nextKeyCommitments",
      );
    }

    // Build new DID document preserving alsoKnownAs and updating parameters.
    const prevAlsoKnownAs = overrideAlsoKnownAs !== undefined
      ? overrideAlsoKnownAs
      : (prevEntry.didDocument.alsoKnownAs ?? []);
    const prevParameters = prevEntry.parameters ?? {};
    const agreementKeyPair = ed25519ToX25519(newSigningKeyPair.secretKey);
    const newDocument = buildDidPeer4Document(newSigningKeyPair.publicKey, agreementKeyPair.publicKey, params.transport);

    const nextKeyCommitment = computeNextKeyCommitment(nextSigningPublicKey);
    const newParameters: DidParameters = {
      ...prevParameters,
      nextKeyHashes: [Buffer.from(nextKeyCommitment).toString('base64')],
    };
    const documentWithId: DidDocument = {
      ...newDocument,
      id: prevEntry.didDocument.id,
      alsoKnownAs: prevAlsoKnownAs,
      parameters: newParameters,
    };

    const nextKeyCommitments = [nextKeyCommitment];
    const unsignedEntry = {
      version: prevEntry.version + 1,
      parameters: newParameters,
      didDocument: documentWithId,
      prevHash: prevEntry.digest as Uint8Array | null,
      nextKeyCommitments,
      createdAt: Math.floor(Date.now() / 1000),
    };
    const digest = computeRotationEntryDigest(unsignedEntry);

    // Validate witness attestations.
    if (this.config.witnessVtc) {
      const minAttestations = this.config.minAttestations ?? 1;
      const validCount = witnessAttestations.filter(
        vrc => verifyWitnessAttestation(vrc, this.config.witnessVtc!, digest).valid,
      ).length;
      if (validCount < minAttestations) {
        throw new Error(
          `ScidVhMethod.rotate: insufficient valid witness attestations (${validCount}/${minAttestations} required)`,
        );
      }
    }

    // Sign with the outgoing key (key-continuity proof).
    const signature = signEd25519(digest, outgoingSigningKeyPair.secretKey);

    const newEntry: RotationLogEntry = {
      ...unsignedEntry,
      digest,
      signature,
      witnessAttestations,
    };

    this.config.store?.appendEntry(prevEntry.didDocument.id!, newEntry);

    return newEntry;
  }

  // ---------------------------------------------------------------------------
  // Name management (alsoKnownAs)
  // ---------------------------------------------------------------------------

  async claimName(params: {
    currentLog: RotationLogEntry[];
    nameUri: string;
    outgoingSigningKeyPair: Ed25519KeyPair;
    newSigningKeyPair: Ed25519KeyPair;
    nextSigningPublicKey: Uint8Array;
    witnessAttestations?: Vrc[];
    transport?: ServiceEndpoint;
  }): Promise<RotationLogEntry> {
    const prevEntry = params.currentLog[params.currentLog.length - 1];
    const currentNames = prevEntry.didDocument.alsoKnownAs ?? [];
    if (currentNames.includes(params.nameUri)) {
      throw new Error(`ScidVhMethod.claimName: name "${params.nameUri}" is already claimed`);
    }
    return this.rotateNameEntry({
      ...params,
      alsoKnownAs: [...currentNames, params.nameUri],
    });
  }

  async revokeName(params: {
    currentLog: RotationLogEntry[];
    nameUri: string;
    outgoingSigningKeyPair: Ed25519KeyPair;
    newSigningKeyPair: Ed25519KeyPair;
    nextSigningPublicKey: Uint8Array;
    witnessAttestations?: Vrc[];
    transport?: ServiceEndpoint;
  }): Promise<RotationLogEntry> {
    const prevEntry = params.currentLog[params.currentLog.length - 1];
    const currentNames = prevEntry.didDocument.alsoKnownAs ?? [];
    if (!currentNames.includes(params.nameUri)) {
      throw new Error(`ScidVhMethod.revokeName: name "${params.nameUri}" is not currently claimed`);
    }
    return this.rotateNameEntry({
      ...params,
      alsoKnownAs: currentNames.filter(n => n !== params.nameUri),
    });
  }

  private async rotateNameEntry(params: {
    currentLog: RotationLogEntry[];
    alsoKnownAs: string[];
    outgoingSigningKeyPair: Ed25519KeyPair;
    newSigningKeyPair: Ed25519KeyPair;
    nextSigningPublicKey: Uint8Array;
    witnessAttestations?: Vrc[];
    transport?: ServiceEndpoint;
  }): Promise<RotationLogEntry> {
    return this.rotate({
      currentLog: params.currentLog,
      outgoingSigningKeyPair: params.outgoingSigningKeyPair,
      newSigningKeyPair: params.newSigningKeyPair,
      nextSigningPublicKey: params.nextSigningPublicKey,
      witnessAttestations: params.witnessAttestations ?? [],
      alsoKnownAs: params.alsoKnownAs,
      transport: params.transport,
    });
  }

  // ---------------------------------------------------------------------------
  // Internal: chain validation
  // ---------------------------------------------------------------------------

  private validateChain(log: RotationLogEntry[]): { validEntries: RotationLogEntry[] } {
    const validEntries: RotationLogEntry[] = [];

    for (let i = 0; i < log.length; i++) {
      const entry = log[i];

      const expectedDigest = computeRotationEntryDigest({
        version: entry.version,
        parameters: entry.parameters,
        didDocument: entry.didDocument,
        prevHash: entry.prevHash,
        nextKeyCommitments: entry.nextKeyCommitments,
        createdAt: entry.createdAt,
      });
      if (!bytesEqual(expectedDigest, entry.digest)) {
        break;
      }

      if (i === 0) {
        const signingPublicKey = extractSigningPublicKey(entry.didDocument);
        if (!verifyEd25519(entry.signature, entry.digest, signingPublicKey)) {
          break;
        }
        if (entry.prevHash !== null) {
          break;
        }
        validEntries.push(entry);
        continue;
      }

      const prevEntry = log[i - 1];

      if (!entry.prevHash || !bytesEqual(entry.prevHash, prevEntry.digest)) {
        break;
      }

      const newSigningPublicKey = extractSigningPublicKey(entry.didDocument);
      const commitmentCheck = computeNextKeyCommitment(newSigningPublicKey);
      if (!prevEntry.nextKeyCommitments.some(c => bytesEqual(commitmentCheck, c))) {
        break;
      }

      const prevSigningPublicKey = extractSigningPublicKey(prevEntry.didDocument);
      if (!verifyEd25519(entry.signature, entry.digest, prevSigningPublicKey)) {
        break;
      }

      validEntries.push(entry);
    }

    return { validEntries };
  }

  private hasValidAttestations(entry: RotationLogEntry): boolean {
    if (!this.config.witnessVtc) return true;
    const minAttestations = this.config.minAttestations ?? 1;
    const validCount = entry.witnessAttestations.filter(
      vrc => verifyWitnessAttestation(vrc, this.config.witnessVtc!, entry.digest).valid,
    ).length;
    return validCount >= minAttestations;
  }
}

// (end of ScidVhMethod)
