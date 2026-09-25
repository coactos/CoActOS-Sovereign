/**
 * TSP message types — Step 3 (updated in Step 4 for RFI/RFA inline DID document).
 *
 * Defines the TypeScript types for TSP envelope, payload, and signature
 * structures used in non-confidential (signed-but-unencrypted) messages.
 *
 * Reference: tsp-direct-mode-next-steps.md, Step 3 (Task 3.1) + Step 4 (Task 4.7)
 *
 * Wire format (non-confidential):
 *   CESR group frame containing:
 *     1. VID_SENDER  — CESR-encoded Ed25519 public key of sender
 *     2. VID_RECEIVER — CESR-encoded Ed25519 public key of receiver
 *     3. PAYLOAD_GROUP — nested CESR group: [type_byte, ...payload_fields]
 *     4. SIGNATURE — CESR-encoded Ed25519 signature over the canonical bytes
 *
 * The signed bytes are: TextEncoder(vidSender + vidReceiver + payloadGroup)
 * i.e., the CESR-encoded sender VID + receiver VID + payload group concatenated
 * as a UTF-8 string, then signed as raw bytes.
 */

import type { DidDocument } from '../did/types.js';

// ---------------------------------------------------------------------------
// VID type
// ---------------------------------------------------------------------------

/**
 * A VID (Verifiable Identifier) string.
 *
 * For this phase (Steps 3–4), a VID is the CESR-encoded Ed25519 public key of
 * the identity — i.e., cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, publicKey).
 *
 * The full DID document is carried separately in RFI/RFA payloads (task 4.7)
 * to support offline verification regardless of DID method. The envelope VID
 * remains the raw key for signing/verification consistency.
 */
export type Vid = string;

// ---------------------------------------------------------------------------
// Payload types
// ---------------------------------------------------------------------------

/**
 * TSP message type codes.
 *
 * TSP_GEN is the general application message type (non-relationship-forming).
 * TSP_RFI and TSP_RFA are relationship-forming messages (Step 4).
 * TSP_GEN_CONFIDENTIAL is the HPKE-Auth encrypted application message type (Step 7).
 */
export type TspMessageType = 'TSP_GEN' | 'TSP_RFI' | 'TSP_RFA' | 'TSP_GEN_CONFIDENTIAL' | 'TSP_CRED_ISSUED' | 'TSP_CRED_SIGNED' | 'TSP_CRED_REVOKED';

/**
 * A general application message payload (TSP_GEN).
 *
 * The `body` is arbitrary application data — a Uint8Array for binary payloads
 * or a string for text. In the non-confidential path (Step 3), this is
 * transmitted in the clear inside the signed envelope.
 */
export interface TspGenPayload {
  type: 'TSP_GEN';
  /** Application-level message body. */
  body: Uint8Array;
}

/**
 * A relationship-request payload (TSP_RFI — Request For Introduction).
 *
 * Step 4 implementation. The `didDocument` field carries the sender's full
 * DID document inline, enabling the receiver to verify the sender's VID
 * without a network call regardless of DID method (did:peer:4 today;
 * did:webvh later — only the verification function changes, not this shape).
 */
export interface TspRfiPayload {
  type: 'TSP_RFI';
  /** Random nonce (24 bytes) to prevent replay. */
  nonce: Uint8Array;
  /** Self-addressing digest of this payload (SHA2-256 or Blake2b-256). */
  digest: Uint8Array;
  /**
   * Sender's full DID document, inlined for offline verification (task 4.7).
   *
   * Allows the receiver to:
   *   1. Extract the sender's Ed25519 public key for tspOpen() signature verification.
   *   2. Extract the sender's X25519 key for future HPKE-Auth encryption (Step 7).
   *   3. Verify the DID document is self-consistent (verifyDidPeer4 for did:peer:4).
   *
   * This field is generic: when did:webvh is added, only the verification
   * function changes — the payload shape remains the same.
   */
  didDocument: DidDocument;
}

/**
 * A relationship-acceptance payload (TSP_RFA — Request For Acceptance).
 *
 * Step 4 implementation. The `didDocument` field carries the responder's full
 * DID document inline, symmetric with TSP_RFI (task 4.7).
 */
export interface TspRfaPayload {
  type: 'TSP_RFA';
  /** Digest of the corresponding TSP_RFI. */
  digest: Uint8Array;
  /** Self-addressing digest of this RFA payload. */
  replyDigest: Uint8Array;
  /**
   * Responder's full DID document, inlined for offline verification (task 4.7).
   *
   * Symmetric with TspRfiPayload.didDocument — allows the initiator to:
   *   1. Extract the responder's Ed25519 public key for tspOpen() verification.
   *   2. Extract the responder's X25519 key for future HPKE-Auth encryption.
   *   3. Verify the DID document is self-consistent.
   */
  didDocument: DidDocument;
}

/**
 * A confidential application message payload (TSP_GEN_CONFIDENTIAL).
 *
 * The plaintext body has been HPKE-Auth encrypted (DHKEM(X25519, HKDF-SHA256) +
 * ChaCha20/Poly1305) before being placed in this payload. The outer envelope is
 * still Ed25519-signed by tspSeal() as usual.
 *
 * Wire format (inner payload group):
 *   -TAD<typeTag><enc><ciphertext>
 *   - typeTag    = cesrEncode(SHA2_256_DIGEST, sha256(UTF-8("TSP_GEN_CONFIDENTIAL")))
 *   - enc        = cesrEncode(VARIABLE_BYTES, encBytes)        [32 bytes for X25519]
 *   - ciphertext = cesrEncode(VARIABLE_BYTES, ciphertextBytes) [variable]
 *
 * Step 7 implementation.
 */
export interface TspGenConfidentialPayload {
  type: 'TSP_GEN_CONFIDENTIAL';
  /** HPKE encapsulated key (32 bytes for DHKEM(X25519)). */
  enc: Uint8Array;
  /** HPKE-Auth ciphertext (plaintext body + 16-byte Poly1305 tag). */
  ciphertext: Uint8Array;
}

// ---------------------------------------------------------------------------
// Credential notification payload types (Scenario 8 — cross-node)
// ---------------------------------------------------------------------------

/**
 * TSP_CRED_ISSUED — notification that a credential was issued.
 *
 * Sent by agent nodes to the utility server after issuing a credential.
 * The credentialDigest is SHA2-256(issuerVid || '::' || subjectVid || '::' || claimHash)
 * and serves as the natural deduplication key.
 */
export interface TspCredIssuedPayload {
  type: 'TSP_CRED_ISSUED';
  /** Content-hash-based dedup key: SHA2-256(issuerVid || '::' || subjectVid || '::' || claimHash). */
  credentialDigest: Uint8Array;
  /** JSON payload: { vcType, issuerVid, subjectVid, claim, thresholdRequired, validFrom, validUntil }. */
  payload: Uint8Array;
}

/**
 * TSP_CRED_SIGNED — notification that a co-signer added a signature.
 *
 * Sent by co-signer agent nodes after signing a multi-signer credential.
 */
export interface TspCredSignedPayload {
  type: 'TSP_CRED_SIGNED';
  /** Content-hash-based dedup key matching the credential being signed. */
  credentialDigest: Uint8Array;
  /** JSON payload: { signerVid, signature (base64), signerDidDocumentId }. */
  payload: Uint8Array;
}

/**
 * TSP_CRED_REVOKED — notification that a credential was revoked.
 *
 * Sent by the credential issuer or key-holding agent after revocation.
 */
export interface TspCredRevokedPayload {
  type: 'TSP_CRED_REVOKED';
  /** Content-hash-based dedup key matching the credential being revoked. */
  credentialDigest: Uint8Array;
  /** JSON payload: { statusListId, statusListIndex, reason }. */
  payload: Uint8Array;
}

/** Union of all TSP payload types. */
export type TspPayload = TspGenPayload | TspRfiPayload | TspRfaPayload | TspGenConfidentialPayload | TspCredIssuedPayload | TspCredSignedPayload | TspCredRevokedPayload;

// ---------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------

/**
 * A decoded TSP envelope — the result of calling tspOpen().
 *
 * Contains the sender VID, receiver VID, and the decoded payload.
 * The signature has already been verified by tspOpen() before this is returned.
 */
export interface TspEnvelope {
  /** CESR-encoded sender VID (Ed25519 public key). */
  vidSender: Vid;
  /** CESR-encoded receiver VID (Ed25519 public key). */
  vidReceiver: Vid;
  /** Decoded and verified payload. */
  payload: TspPayload;
}

// ---------------------------------------------------------------------------
// Seal / Open parameters
// ---------------------------------------------------------------------------

/**
 * Parameters for tspSeal() — construct and sign a non-confidential TSP message.
 */
export interface TspSealParams {
  /** CESR-encoded sender VID (Ed25519 public key). */
  vidSender: Vid;
  /** CESR-encoded receiver VID (Ed25519 public key). */
  vidReceiver: Vid;
  /** Payload to include in the message. */
  payload: TspPayload;
  /** Ed25519 secret key (32 bytes) used to sign the message. */
  signingSecretKey: Uint8Array;
}

/**
 * Parameters for tspOpen() — decode and verify a non-confidential TSP message.
 *
 * The caller must supply the sender's Ed25519 public key for signature
 * verification. In Step 4+, this is resolved from the inlined didDocument
 * in the RFI/RFA payload; for TSP_GEN the caller provides it directly.
 */
export interface TspOpenParams {
  /** Raw CESR-encoded TSP message bytes (as produced by tspSeal()). */
  message: Uint8Array;
  /**
   * Ed25519 public key (32 bytes) of the expected sender.
   *
   * Must match the VID embedded in the message. tspOpen() verifies both that
   * the signature is valid for this key AND that the key matches the sender VID
   * in the envelope.
   */
  senderPublicKey: Uint8Array;
}

// ---------------------------------------------------------------------------
// Digest algorithm selector
// ---------------------------------------------------------------------------

/**
 * Digest algorithm for TSP_DIGEST (used in relationship-forming messages).
 * Both SHA2-256 and Blake2b-256 are required by the TSP spec.
 */
export type TspDigestAlgorithm = 'sha2-256' | 'blake2b-256';
