/**
 * Relationship module types — Step 4.
 *
 * Defines the types for OOBI payloads, relationship records, and the local
 * identity structure used by RelationshipManager.
 *
 * Reference: docs/implementation-plan-step4.md
 */

import type { DidDocument } from '../did/types.js';
import type { TransportAddress } from '../transport/types.js';
import type { Vid } from '../tsp/types.js';

// ---------------------------------------------------------------------------
// OOBI (Out-of-Band Introduction)
// ---------------------------------------------------------------------------

/**
 * An OOBI (Out-of-Band Introduction) payload.
 *
 * Shared out-of-band (QR code, link, copy-paste) to let one endpoint learn
 * another's VID and transport address before any TSP message is sent.
 *
 * Wire format: CESR group frame with 3 items:
 *   -TAC<vid (ED25519_PUBLIC_KEY)><peerId (VARIABLE_BYTES)><multiaddrsJson (VARIABLE_BYTES)>
 */
export interface OobiPayload {
  /** CESR-encoded Ed25519 public key (the sender's signing VID). */
  vid: Vid;
  /** libp2p PeerID string. */
  peerId: string;
  /** libp2p multiaddrs (may be empty). */
  multiaddrs: string[];
}

// ---------------------------------------------------------------------------
// Relationship record
// ---------------------------------------------------------------------------

/** Direction of a relationship from the local endpoint's perspective. */
export type RelationshipDirection = 'outbound' | 'inbound' | 'bidirectional';

/** Status of a relationship. */
export type RelationshipStatus = 'pending' | 'established' | 'rejected';

/**
 * A relationship record stored in the relationship table.
 *
 * Represents the state of a relationship between the local VID and a remote VID.
 * Created when an RFI is sent (outbound) or received (inbound), and updated
 * to 'bidirectional' when the RFA completes the handshake.
 */
export interface RelationshipRecord {
  /** DID string from did_documents.did (e.g., \"did:peer:4:...\"). */
  localDid: Vid;
  /** DID string from did_documents.did (e.g., \"did:peer:4:...\"). */
  remoteDid: Vid;
  /** Direction of the relationship from the local endpoint's perspective. */
  direction: RelationshipDirection;
  /** Status of the relationship. */
  status: RelationshipStatus;
  /** Self-addressing digest of the winning RFI payload. */
  rfiDigest?: Uint8Array;
  /** Self-addressing digest of the RFA payload (set when bidirectional). */
  rfaReplyDigest?: Uint8Array;
  /** Remote endpoint's Ed25519 signing key (32 bytes, from inlined didDocument). */
  remoteEd25519Key?: Uint8Array;
  /** Remote endpoint's X25519 agreement key (32 bytes, from inlined didDocument). */
  remoteX25519Key?: Uint8Array;
  /** Remote endpoint's transport address (PeerID + multiaddrs). */
  remoteTransport?: TransportAddress;
  /** Full inlined DID document from the remote endpoint's RFI or RFA. */
  remoteDidDocument?: DidDocument;
  /** Remote endpoint's subject kind ('human' | 'organization' | null). */
  remoteSubjectKind?: string | null;
  /** Unix timestamp (seconds) when the record was created. */
  createdAt: number;
  /** Unix timestamp (seconds) when the record was last updated. */
  updatedAt: number;
  /** Personhood ceremony status: 'acknowledged' (local ack'd) | 'verified' (mutual) | undefined (not started). */
  personhoodStatus?: 'acknowledged' | 'verified';
}

// ---------------------------------------------------------------------------
// Local identity
// ---------------------------------------------------------------------------

/**
 * The local identity used by RelationshipManager.
 *
 * Holds all the keys and DID information needed to build and sign RFI/RFA
 * messages and to verify incoming messages.
 */
export interface LocalIdentity {
  /**
   * CESR-encoded Ed25519 public key — the Vid used in TSP envelopes.
   * i.e., cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, signingKeyPair.publicKey)
   */
  vid: Vid;
  /**
   * Full did:peer:4 DID string (used for verifyDidPeer4 and stored in
   * relationship records). e.g., "did:peer:4:z..."
   */
  did: string;
  /**
   * Full DID document (inlined in RFI/RFA payloads per task 4.7).
   * This is the resolved document (with the `id` field populated).
   */
  didDocument: DidDocument;
  /** Ed25519 signing key pair. */
  signingKeyPair: { secretKey: Uint8Array; publicKey: Uint8Array };
  /** X25519 key agreement key pair. */
  agreementKeyPair: { secretKey: Uint8Array; publicKey: Uint8Array };
}
