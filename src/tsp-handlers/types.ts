/**
 * TSP Protocol Handler Types — shared between agent and utility server.
 *
 * Defines the interface for protocol-specific TSP message handlers.
 * Protocol messages are carried as TSP_GEN payloads with a structured
 * JSON body that includes a `protocol` discriminator field.
 *
 * ## Protocol message format (TSP_GEN body)
 *
 * All protocol messages are JSON-encoded Uint8Array within TSP_GEN:
 * ```json
 * {
 *   "protocol": "identity_push",
 *   "correlation_id": "uuid-for-req-res-pairing",
 *   "payload": { ... protocol-specific ... }
 * }
 * ```
 *
 * ## Request/Response pattern
 *
 * For protocols that require a response (name_register, name_resolve, etc.),
 * the sender includes a `correlation_id`. The receiver extracts it and sends
 * a TSP_GEN response with the same `correlation_id`. Fire-and-forget
 * protocols (identity_push, network_health) omit the correlation_id.
 *
 * ## Two-phase commit (Phase 2)
 *
 * Stateful actions (name registration, VTC creation, VRC issuance) use a
 * prepare/commit/abort pattern:
 *   1. PREPARE  — check availability, reserve if needed
 *   2. COMMIT   — finalize after caller has done local work
 *   3. ABORT    — cancel a prepared reservation
 *
 * The generic TspRequestStateMachine (state-machine.ts) implements this
 * lifecycle for any action type.
 */

// ---------------------------------------------------------------------------
// Protocol message envelope
// ---------------------------------------------------------------------------

export interface ProtocolMessage {
  /** Protocol identifier string. */
  protocol: string;
  /** Optional correlation ID for request/response pairing. */
  correlationId?: string;
  /** Protocol-specific payload (JSON-serializable). */
  payload: unknown;
}

// ---------------------------------------------------------------------------
// Well-known protocol names
// ---------------------------------------------------------------------------

export const PROTOCOLS = {
  IDENTITY_PUSH: 'identity_push',
  IDENTITY_LOOKUP: 'identity_lookup',
  IDENTITY_LOOKUP_RESULT: 'identity_lookup_result',

  // ── Name registration (two-phase commit) ─────────────────────────────
  NAME_REGISTER_PREPARE: 'name_register_prepare',
  NAME_REGISTER_PREPARE_RESULT: 'name_register_prepare_result',
  NAME_REGISTER_COMMIT: 'name_register_commit',
  NAME_REGISTER_COMMIT_RESULT: 'name_register_commit_result',
  NAME_REGISTER_ABORT: 'name_register_abort',

  // ── Name resolution / revocation (simple request/response) ────────────
  NAME_RESOLVE: 'name_resolve',
  NAME_RESOLVE_RESULT: 'name_resolve_result',
  NAME_REVOKE: 'name_revoke',
  NAME_REVOKE_RESULT: 'name_revoke_result',

  NETWORK_HEALTH: 'network_health',

  // ── VTC/VTN lifecycle ────────────────────────────────────────────────
  VTC_CREATED: 'vtc_created',
  VTC_LIST: 'vtc_list',
  VTC_LIST_RESULT: 'vtc_list_result',

  // ── Membership sync ──────────────────────────────────────────────────
  MEMBERSHIP_SYNC: 'membership_sync',
  MEMBERSHIP_SYNC_RESULT: 'membership_sync_result',

  // ── VRC replication (peer-to-peer VRC sharing after ceremony) ────────
  VRC_SHARED: 'vrc_shared',
} as const;

export type ProtocolName = (typeof PROTOCOLS)[keyof typeof PROTOCOLS];

// ---------------------------------------------------------------------------
// Protocol handler interface
// ---------------------------------------------------------------------------

/**
 * A TSP protocol handler — implements a specific protocol on either the
 * client (agent) side or server (utility server) side.
 */
export interface TspProtocolHandler {
  /** The protocol this handler services. */
  protocol: ProtocolName;

  /**
   * Handle an incoming protocol message.
   * @returns A response ProtocolMessage to send back, or null if no response is needed.
   */
  handle(message: ProtocolMessage): Promise<ProtocolMessage | null>;
}

// ---------------------------------------------------------------------------
// Protocol-specific payload types
// ---------------------------------------------------------------------------

/** identity_push payload — fire and forget. */
export interface IdentityPushPayload {
  realDid: string;
  /**
   * The identity's canonical `identities.uuid` (UUIDv5 of `realDid`).
   * Carried verbatim so the utility server's copy of this identity uses the
   * SAME identity key the agent reports back in ceremonies (adminUuids /
   * ceremony_begin). Without it, the server would derive a divergent key and
   * VTC/VRC flows fail with "admin UUID ... not found".
   */
  identityUuid?: string;
  name?: string;
  subjectKind: string;
  didDocument: object;
  publicKeys: { ed25519: string; x25519: string };
  peerId?: string;
  bootstrapPeerId?: string;
  /** Profile data to sync to the utility server for R-Card resolution. */
  profiles?: Array<{
    label: string;
    purpose?: string;
    visibility: string;
    claims: Array<{ claimKey: string; claimValue: string | null; valueType: string; disclosure: string }>;
  }>;
  /** Credentials issued by or for this agent (public verifiable credentials). */
  credentials?: Array<{
    uuid: string;
    vcType: string;
    issuerIdentityUuid: string;
    subjectIdentityUuid: string;
    w3cVcJson: string | null;
    claim: string | null;
    status: string;
    thresholdRequired: number | null;
    validFrom: number;
    validUntil: number | null;
    credentialDigest: string | null;
    createdAt: number | null;
  }>;
  /** Signatures for the above credentials. */
  credentialSignatures?: Array<{
    credentialUuid: string;
    signerIdentityUuid: string;
    signature: string; // base64-encoded
    signedAt: number | null;
  }>;
  /**
   * A single established bidirectional peer relationship (VRC pair) to persist
   * in the utility server's `relationships` table. Carried by the VRC
   * ceremony's server-archive leg so YB reflects the VRC as a real relationship
   * row (not just a credential) — `createVtc`'s governance checks
   * (`hasEstablishedVrcBetween`) depend on this existing in the app DB.
   *
   * `localUuid` is the identity being pushed; `remoteUuid` is the VRC peer.
   */
  relationship?: {
    localUuid: string;
    remoteUuid: string;
    remotePeerId?: string;
    remoteTransport?: string;
  };
}

/** identity_lookup request payload. */
export interface IdentityLookupPayload {
  did: string;
}

/** Extended identity_lookup payload with full recovery state flag (Phase H). */
export interface IdentityRecoverRequest extends IdentityLookupPayload {
  /** When true, the server returns the full recovery state for the DID. */
  includeFullState: boolean;
}

/** identity_lookup result payload. */
export interface IdentityLookupResultPayload {
  found: boolean;
  did?: string;
  didDocument?: object;
  publicKeys?: { ed25519: string; x25519: string };
  profileCard?: unknown;
  /** Full recovery state returned when includeFullState was requested. */
  recoveryState?: unknown;
}

// ---------------------------------------------------------------------------
// Name registration — two-phase commit payloads
// ---------------------------------------------------------------------------

/** name_register_prepare request payload. */
export interface NameRegisterPreparePayload {
  namespace: string;
  name: string;
  did: string;
}

/** name_register_prepare_result payload. */
export interface NameRegisterPrepareResultPayload {
  /** 'available' = name is free, 'taken' = already registered, 'error' = server error. */
  status: 'available' | 'taken' | 'error';
  /** Human-readable reason when status is 'taken' or 'error'. */
  reason?: string;
  /** Opaque token the agent must echo back in the commit/abort message. */
  prepareToken?: string;
}

/** name_register_commit request payload. */
export interface NameRegisterCommitPayload {
  namespace: string;
  name: string;
  did: string;
  /** Optional profile ID for R-Card association. */
  profileId?: number;
  /** Token from the prepare_result (prevents replay). */
  prepareToken: string;
  /** Cryptographic proof that the DID authorizes this name. */
  proof: {
    /** 'alsoKnownAs' for did:scid:vh, 'vrc' for did:peer:4, 'utility_managed' for server-authoritative namespaces. */
    type: 'alsoKnownAs' | 'vrc' | 'utility_managed';
    /** VRC credential (required when type='vrc'). */
    vrc?: import('../vtc/types.js').Vrc;
  };
  /**
   * The agent's current DID document, including the claimed name in
   * `alsoKnownAs`. Included on the COMMIT so the server can verify the
   * `alsoKnownAs` proof directly from the payload — this avoids a race
   * condition with the fire-and-forget `identity_push` (which would
   * otherwise need to have updated the server's `did_documents` table
   * before the COMMIT arrives).
   */
  didDocument?: object;
}

/** name_register_commit_result payload. */
export interface NameRegisterCommitResultPayload {
  success: boolean;
  reason?: string;
  /** Unix timestamp when the name was registered. */
  registeredAt?: number;
}

/** name_register_abort request payload. */
export interface NameRegisterAbortPayload {
  namespace: string;
  name: string;
  /** Token from the prepare_result. */
  prepareToken: string;
}

/** Generic result payload with success/failure. */
export interface ResultPayload {
  success: boolean;
  reason?: string;
}

/** name_resolve request payload. */
export interface NameResolvePayload {
  namespace: string;
  name: string;
}

/** name_resolve result payload. */
export interface NameResolveResultPayload {
  found: boolean;
  did?: string;
  profileCard?: unknown;
}

/** name_revoke request payload. */
export interface NameRevokePayload {
  namespace: string;
  name: string;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Encode a ProtocolMessage into Uint8Array for TSP_GEN body. */
export function encodeProtocolMessage(msg: ProtocolMessage): Uint8Array {
  return textEncoder.encode(JSON.stringify(msg));
}

/** Decode a TSP_GEN body (Uint8Array) into a ProtocolMessage. */
export function decodeProtocolMessage(body: Uint8Array): ProtocolMessage {
  return JSON.parse(textDecoder.decode(body)) as ProtocolMessage;
}