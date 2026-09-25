/**
 * RelationshipManager — stateful RFI/RFA orchestrator — Step 4, Tasks 4.2–4.5.
 * Extended in Step 6 with TSP_GEN application-message send/receive.
 *
 * Owns a TspTransport, RelationshipStore, and local identity. Registers the
 * single onMessage handler on the transport and dispatches by payload type:
 *   - TSP_RFI → processRfi() (verify, store, send RFA)
 *   - TSP_RFA → processRfa() (verify, confirm bidirectional)
 *   - TSP_GEN → processGen() (verify against relationship table, invoke onGenMessage handler)
 *
 * ## Usage
 *
 * ```typescript
 * const manager = new RelationshipManager({ transport, store, identity });
 * manager.start();  // registers onMessage handler
 *
 * // Initiate a relationship with a remote peer:
 * await manager.sendRfi(encodedOobi);
 *
 * // After the handshake completes:
 * const record = manager.getRelationship(remoteVid);
 * // record.direction === 'bidirectional'
 *
 * // Register a handler for incoming application messages:
 * manager.onGenMessage((remoteVid, body) => {
 *   console.log('Received from', remoteVid, ':', new TextDecoder().decode(body));
 * });
 *
 * // Send an application message to an established peer:
 * await manager.sendMessage(remoteVid, new TextEncoder().encode('Hello!'));
 * ```
 *
 * Reference: docs/implementation-plan-step4.md, docs/implementation-plan-step6.md
 */

import {
  cesrEncode,
  cesrDecodeGroup,
  CESR_CODES,
} from '../crypto/cesr.js';
import {
  tspSeal,
  tspOpen,
  tspDigestSha256,
} from '../tsp/message.js';
import {
  sha256,
  hpkeAuthSeal,
  hpkeAuthOpen,
  importHpkeKeyPair,
  importHpkePublicKey,
} from '../crypto/primitives.js';
import { DidPeer4Method } from '../did/did-peer4-method.js';
import type { VidMethod } from '../did/vid-method.js';

import type { TspTransport, TransportAddress } from '../transport/types.js';
import type { DidDocument } from '../did/types.js';
import type { TspRfiPayload, TspRfaPayload, Vid } from '../tsp/types.js';
import { ceremonyTrace } from './ceremony-trace.js';
import { decodeOobi } from './oobi.js';
import { RelationshipStore } from './store.js';
import type { LocalIdentity, RelationshipRecord } from './types.js';
import { extractEd25519PublicKey } from './key-extract.js';


// ---------------------------------------------------------------------------
// RelationshipManager
// ---------------------------------------------------------------------------

export class RelationshipManager {
  private readonly transport: TspTransport;
  private readonly store: RelationshipStore;
  private readonly identity: LocalIdentity;
  private readonly vidMethod: VidMethod;
  private genMessageHandler?: (remoteVid: Vid, body: Uint8Array, confidential: boolean) => void;
  private readonly onBidirectional?: (remoteVid: Vid) => void;

  constructor(params: {
    transport: TspTransport;
    store: RelationshipStore;
    identity: LocalIdentity;
    /**
     * Optional VidMethod override (Step 9 — DID-method abstraction layer).
     * Defaults to DidPeer4Method (did:peer:4) when omitted. Used to verify
     * inbound RFI/RFA DID documents in a method-agnostic way.
     */
    vidMethod?: VidMethod;
    /** Callback invoked after a bidirectional relationship is confirmed (for VRC minting). */
    onBidirectional?: (remoteVid: Vid) => void;
  }) {
    this.transport = params.transport;
    this.store = params.store;
    this.identity = params.identity;
    this.vidMethod = params.vidMethod ?? new DidPeer4Method();
    this.onBidirectional = params.onBidirectional;
  }


  // ---------------------------------------------------------------------------
  // Start — register the onMessage handler
  // ---------------------------------------------------------------------------

  /**
   * Register the onMessage handler on the transport.
   *
   * Dispatches by payload.type:
   *   TSP_RFI → processRfi()
   *   TSP_RFA → processRfa()
   *   TSP_GEN → processGen() (Step 6)
   *
   * Must be called before any messages can be received.
   */
  start(): void {
    this.transport.onMessage((message, fromAddr) => {
      // Fire-and-forget: errors are logged but not propagated to the transport.
      this.handleMessage(message, fromAddr).catch((err: unknown) => {
        console.error('[RelationshipManager] handleMessage error:', err);
      });
    });
  }

  // ---------------------------------------------------------------------------
  // sendRfi — initiate a relationship
  // ---------------------------------------------------------------------------

  /**
   * Initiate a relationship with a remote peer.
   *
   * Decodes the OOBI, builds and sends a TSP_RFI, and stores the
   * outbound-pending record in the relationship table.
   *
   * @param encodedOobi  CESR-encoded OOBI string (as produced by encodeOobi)
   * @param subjectKind  Optional subject kind for the remote identity
   *                     ('human' | 'organization'). Defaults to 'human'.
   */
  async sendRfi(encodedOobi: string, subjectKind?: string): Promise<void> {
    const oobi = decodeOobi(encodedOobi);
    const remoteTransport: TransportAddress = {
      peerId: oobi.peerId,
      multiaddrs: oobi.multiaddrs,
    };

    const { sealed, digest } = buildRfi({
      localVid: this.identity.vid,
      remoteVid: oobi.vid,
      localDidDocument: this.identity.didDocument,
      signingSecretKey: this.identity.signingKeyPair.secretKey,
    });

    // Store the outbound-pending record before sending (so we can match the RFA).
    // The initiator does NOT have the remote peer's DID document yet —
    // only the OOBI's VID and transport info. The responder's DID document
    // arrives in the RFA payload and is stored by processRfa().
    this.store.insertOutbound({
      localDid: this.identity.did,
      localMethod: 'did:peer:4',
      remoteDid: oobi.vid,
      remoteMethod: 'did:peer:4',
      remoteTransport,
      rfiDigest: digest,
      subjectKind,
    });

    ceremonyTrace.rfiSent({ remoteVid: oobi.vid, localDid: this.identity.did });
    await this.transport.send(sealed, remoteTransport);
  }

  // ---------------------------------------------------------------------------
  // Relationship queries
  // ---------------------------------------------------------------------------

  /**
   * Look up a relationship record by remote VID.
   * Returns undefined if no relationship exists.
   */
  getRelationship(remoteVid: Vid): RelationshipRecord | undefined {
    return this.store.get(this.identity.did, remoteVid);
  }

  /**
   * List all relationship records for the local identity.
   */
  listRelationships(): RelationshipRecord[] {
    return this.store.list(this.identity.did);
  }

  /**
   * Update the transport address for a relationship.
   * Used when a remote peer's libp2p peer ID changes (e.g., server restart
   * without a persistent seed) and the agent discovers the new peer ID via
   * bootstrap.
   */
  updateTransport(remoteVid: Vid, transport: TransportAddress): void {
    this.store.updateTransport(this.identity.did, remoteVid, transport);
  }

  /**
   * Update the remote identity's subject_kind for a relationship.
   *
   * Used to self-heal a relationship that was previously stored with the
   * wrong subject kind (e.g., a utility server stored as 'human' before the
   * subject-kind tagging was introduced).
   */
  updateRemoteSubjectKind(remoteVid: Vid, subjectKind: string): void {
    this.store.updateRemoteSubjectKind(this.identity.did, remoteVid, subjectKind);
  }

  // ---------------------------------------------------------------------------
  // Internal: message dispatch
  // ---------------------------------------------------------------------------

  private async handleMessage(
    message: Uint8Array,
    fromAddr: TransportAddress,
  ): Promise<void> {
    // Peek at the payload type without full verification first.
    // We need to extract the didDocument from the payload to get the sender's
    // public key before we can call tspOpen(). So we do a two-pass approach:
    //   1. Decode the outer frame to extract the inner payload group.
    //   2. Parse the inner payload to get the type and didDocument.
    //   3. Extract the sender's Ed25519 public key from the didDocument.
    //   4. Call tspOpen() with the extracted public key to verify the signature.

    let payloadType: string;
    let senderPublicKey: Uint8Array;
    let senderDidDocument: DidDocument | undefined;
    let vidSenderFromPeek: Vid | undefined;

    try {
      const peek = peekPayloadType(message);
      payloadType = peek.type;
      senderDidDocument = peek.didDocument;
      vidSenderFromPeek = peek.vidSender;
      console.log(`[RM:handleMessage] ← type=${payloadType} fromPeerId=${fromAddr.peerId?.slice(0,12) ?? 'none'} msgLen=${message.length}`);

      if (payloadType === 'TSP_GEN' || payloadType === 'TSP_GEN_CONFIDENTIAL') {
        // Step 6/7: dispatch TSP_GEN and TSP_GEN_CONFIDENTIAL to processGen() using the relationship table.
        // Pass fromAddr so processGen() can update the stored transport if the peer's address changed.
        await this.processGen(message, vidSenderFromPeek, fromAddr);
        return;
      }

      if (!senderDidDocument) {
        console.warn('[RelationshipManager] received RFI/RFA without didDocument, ignoring');
        return;
      }

      // Extract the sender's Ed25519 public key from the inlined didDocument.
      senderPublicKey = extractEd25519PublicKey(senderDidDocument);
    } catch (err) {
      console.warn('[RelationshipManager] failed to peek payload type:', err);
      return;
    }

    // Now call tspOpen() with the extracted public key to verify the signature.
    let envelope: ReturnType<typeof tspOpen>;
    try {
      envelope = tspOpen({ message, senderPublicKey });
    } catch (err) {
      console.warn('[RelationshipManager] tspOpen failed:', err);
      return;
    }

    // Verify the DID document is self-consistent (for did:peer:4 long-form DIDs).
    // A long-form did:peer:4 contains a colon after the hash component (e.g., did:peer:4<hash>:<suffix>).
    // Short-form DIDs (no second colon) and non-did:peer:4 DIDs are not verified here.
    // verifyDidPeer4 is async (uses multiformats sha256.digest), so we await it.
    const isLongFormPeer4 = senderDidDocument.id &&
      senderDidDocument.id.startsWith('did:peer:4') &&
      senderDidDocument.id.slice('did:peer:4'.length).includes(':');
    if (isLongFormPeer4) {
      try {
        const isValid = await this.vidMethod.verify(senderDidDocument.id!);
        if (!isValid) {
          console.warn('[RelationshipManager] vidMethod.verify returned false, ignoring message');
          return;
        }
      } catch (err) {
        console.warn('[RelationshipManager] vidMethod.verify failed:', err);

        return;
      }
    }

    // Dispatch by payload type.
    if (envelope.payload.type === 'TSP_RFI') {
      ceremonyTrace.rfiReceived({ vidSender: envelope.vidSender, fromPeerId: fromAddr.peerId });
      await this.processRfi(envelope.vidSender, envelope.payload, fromAddr, senderDidDocument);
    } else if (envelope.payload.type === 'TSP_RFA') {
      ceremonyTrace.rfaReceived({ vidSender: envelope.vidSender, digestMatch: true });
      await this.processRfa(envelope.vidSender, envelope.payload, fromAddr, senderDidDocument);
    }
  }

  // ---------------------------------------------------------------------------
  // Internal: processRfi
  // ---------------------------------------------------------------------------

  private async processRfi(
    vidSender: Vid,
    payload: TspRfiPayload,
    fromAddr: TransportAddress,
    senderDidDocument: DidDocument,
  ): Promise<void> {
    // Upsert the inbound record (applies lower-digest-wins if there's a race).
    // The remote peer's keys are stored in did_documents via
    // resolveRemoteIdentity() during upsert, and resolved at query time
    // via FK join on remote_did_document_id → did_documents.document_json.
    const result = this.store.upsertInbound({
      localDid: this.identity.did,
      localMethod: 'did:peer:4',
      remoteDid: vidSender,
      remoteMethod: 'did:peer:4',
      didDocument: senderDidDocument,
      remoteTransport: fromAddr,
      rfiDigest: payload.digest,
    });

    ceremonyTrace.relationshipUpdated({
      localDid: this.identity.did, remoteDid: vidSender,
      direction: result === 'rejected-lower-digest' ? 'outbound' : 'inbound',
      status: result === 'rejected-lower-digest' ? 'pending' : 'established',
    });

    if (result === 'rejected-lower-digest') {
      // Our outbound RFI has a lower digest — we win, they should accept ours.
      // Do not send an RFA; wait for their RFA to arrive.
      return;
    }

    // Send TSP_RFA in response.
    const { sealed, replyDigest } = buildRfa({
      localVid: this.identity.vid,
      remoteVid: vidSender,
      localDidDocument: this.identity.didDocument,
      rfiDigest: payload.digest,
      signingSecretKey: this.identity.signingKeyPair.secretKey,
    });

    await this.transport.send(sealed, fromAddr);

    // Store the RFA reply digest on the relationship record (proof that we responded).
    this.store.setRfaReplyDigest(this.identity.did, vidSender, replyDigest);

    // Once the RFA is sent, the responder considers the relationship bidirectional.
    // (The initiator will confirm bidirectional when it receives this RFA.)
    this.store.confirmBidirectional({
      localDid: this.identity.did,
      remoteDid: vidSender,
      remoteTransport: fromAddr,
      rfaReplyDigest: replyDigest,
    });

    // Notify upper layer (BaseAgent) that a bidirectional relationship was formed.
    ceremonyTrace.bidirectional({ remoteVid: vidSender });
    this.onBidirectional?.(vidSender);
  }

  // ---------------------------------------------------------------------------
  // sendMessage — send a TSP_GEN application message (Step 6)
  // ---------------------------------------------------------------------------

  /**
   * Send a signed non-confidential application message (TSP_GEN) to an established peer.
   *
   * The relationship must be bidirectional before sending. The message is signed
   * with the local identity's Ed25519 key and sent via the transport to the
   * remote peer's stored transport address.
   *
   * @param remoteVid  CESR-encoded Ed25519 public key of the remote peer
   * @param body       Application-level message body (arbitrary bytes)
   * @throws Error if no bidirectional relationship exists for remoteVid
   * @throws Error if the relationship record has no stored remoteTransport
   */
  /**
   * Send a confidential application message (TSP_GEN_CONFIDENTIAL) to an established peer.
   *
   * The body is HPKE-Auth encrypted using the local X25519 agreement key (sender)
   * and the remote peer's X25519 key (recipient), then signed with the local Ed25519
   * signing key via tspSeal().
   *
   * @param remoteVid  CESR-encoded Ed25519 public key of the remote peer
   * @param body       Application-level message body (arbitrary bytes)
   * @throws Error if no bidirectional relationship exists for remoteVid
   * @throws Error if the relationship record has no stored remoteX25519Key
   */
   async sendConfidentialMessage(
     remoteVid: Vid,
     body: Uint8Array,
     _onStatus?: (message: string) => void,
   ): Promise<void> {
     const vidShort = remoteVid.slice(0, 12);

     const record = this.store.get(this.identity.did, remoteVid);
     if (!record || record.direction !== 'bidirectional') {
       console.warn(`[RM:sendConfidential] FAIL: no bidirectional relationship with ${vidShort}...`);
       throw new Error(
         `RelationshipManager.sendConfidentialMessage: no bidirectional relationship with ${vidShort}...`,
       );
     }
     if (!record.remoteX25519Key) {
       console.warn(`[RM:sendConfidential] FAIL: no remoteX25519Key for ${vidShort}...`);
       throw new Error(
         `RelationshipManager.sendConfidentialMessage: no remoteX25519Key stored for ${vidShort}...`,
       );
     }

     // HPKE-Auth encrypt the body.
     const senderHpkeKp = await importHpkeKeyPair(this.identity.agreementKeyPair);
     const recipientHpkePublicKey = await importHpkePublicKey(record.remoteX25519Key);
     const { enc, ciphertext } = await hpkeAuthSeal(recipientHpkePublicKey, senderHpkeKp, body);

     const sealed = tspSeal({
       vidSender: this.identity.vid,
       vidReceiver: remoteVid,
       payload: { type: 'TSP_GEN_CONFIDENTIAL', enc, ciphertext },
       signingSecretKey: this.identity.signingKeyPair.secretKey,
     });

     await this.sendDirect(record, sealed);
   }

    async sendMessage(
      remoteVid: Vid,
      body: Uint8Array,
      onStatus?: (message: string) => void,
    ): Promise<void> {
      const vidShort = remoteVid.slice(0, 12);

      const record = this.store.get(this.identity.did, remoteVid);
      if (!record || record.direction !== 'bidirectional') {
        const err = `RelationshipManager.sendMessage: no bidirectional relationship with ${vidShort}...`;
        console.warn(`[RM:sendMessage] FAIL: ${err}`);
        throw new Error(err);
      }

      const sealed = tspSeal({
        vidSender: this.identity.vid,
        vidReceiver: remoteVid,
        payload: { type: 'TSP_GEN', body },
        signingSecretKey: this.identity.signingKeyPair.secretKey,
      });

      onStatus?.(`Sending to ${vidShort}... (${body.length} bytes)`);
      try {
        await this.sendDirect(record, sealed);
        onStatus?.(`Sent to ${vidShort}...`);
      } catch (sendErr: unknown) {

        // Refresh the record and the transport after the failure
        const freshRecord = this.store.get(this.identity.did, remoteVid);
        if (!freshRecord || freshRecord.direction !== 'bidirectional') {
          throw new Error(`RelationshipManager.sendMessage: relationship lost during retry for ${vidShort}...`);
        }

        // Re-resolve live addresses from libp2p and re-dial.
        // This covers the NAT relay case where the circuit reservation lapsed.
        const stored = freshRecord.remoteTransport;
        if (stored) {
          const liveAddrs = this.transport.getPeerMultiaddrs?.(stored.peerId);
          if (liveAddrs && liveAddrs.length > 0) {
            const storedAddrs = stored.multiaddrs ?? [];
            if (JSON.stringify(liveAddrs.sort()) !== JSON.stringify(storedAddrs.sort())) {
              freshRecord.remoteTransport = { peerId: stored.peerId, multiaddrs: liveAddrs };
              this.store.updateTransport(this.identity.did, remoteVid, freshRecord.remoteTransport);
            }
          }
        }

        onStatus?.(`Retrying send to ${vidShort}...`);
        await this.sendDirect(freshRecord, sealed);
        onStatus?.(`Sent to ${vidShort}...`);
      }
    }

   // ---------------------------------------------------------------------------
   // Internal: direct send (no automatic reconnection)
   // ---------------------------------------------------------------------------

   /**
    * Send a sealed message to a peer's stored transport address.
    *
    * Reconnection is handled at the Agent layer via ConnectivityModule,
    * which uses bootstrap-discovered addresses and circuit relay.
    * The RelationshipManager does NOT perform automatic reconnection here,
    * keeping the transport interface clean (no concrete-type casts).
    */
   private async sendDirect(
     record: RelationshipRecord,
     sealed: Uint8Array,
   ): Promise<void> {
     const stored = record.remoteTransport;
     if (!stored) {
       throw new Error(
         `RelationshipManager: no remoteTransport stored for ${record.remoteDid.slice(0, 12)}...`,
       );
     }

     const vidShort = record.remoteDid.slice(0, 12);

     // Refresh transport addresses from libp2p's live connection state.
     // The stored multiaddrs from the RFI/RFA handshake may be stale.
     let transportAddr = stored;
     const liveAddrs = this.transport.getPeerMultiaddrs?.(stored.peerId);
     if (liveAddrs && liveAddrs.length > 0) {
       const storedAddrs = stored.multiaddrs ?? [];
       const addrsChanged = JSON.stringify(liveAddrs.sort()) !== JSON.stringify(storedAddrs.sort());
       if (addrsChanged) {
         transportAddr = { peerId: stored.peerId, multiaddrs: liveAddrs };
         // Persist the refreshed address so future sends don't need the refresh
         this.store.updateTransport(this.identity.did, record.remoteDid, transportAddr);
       }
     }

     const addrs = transportAddr.multiaddrs?.join(', ') ?? 'none';
     const isConn = this.transport.isConnected?.(stored.peerId) ?? true; // default true if method absent
     console.log(`[RM:sendDirect] → ${vidShort}... peerId=${stored.peerId.slice(0,12)}... addrs=[${addrs}] isConnected=${isConn} sealedBytes=${sealed.length}`);

     await this.transport.send(sealed, transportAddr);
   }


  // ---------------------------------------------------------------------------
  // onGenMessage — register a handler for incoming TSP_GEN messages (Step 6)
  // ---------------------------------------------------------------------------

  /**
   * Register a handler for incoming TSP_GEN application messages.
   *
   * The handler is only invoked for messages from peers with an established
   * bidirectional relationship whose signature verifies against the stored
   * remoteEd25519Key. Messages from unknown or non-bidirectional peers are
   * silently discarded.
   *
   * Replaces any previously registered handler.
   *
   * @param handler  Called with (remoteVid, body) for each verified TSP_GEN message
   */
  onGenMessage(handler: (remoteVid: Vid, body: Uint8Array, confidential: boolean) => void): void {
    this.genMessageHandler = handler;
  }

  // ---------------------------------------------------------------------------
  // Internal: processGen (Step 6)
  // ---------------------------------------------------------------------------

  /**
   * Process an incoming TSP_GEN message.
   *
   * Looks up the sender's relationship record, verifies the signature using
   * the stored remoteEd25519Key, and invokes the registered genMessageHandler.
   *
   * @param message      Raw CESR-encoded TSP message bytes
   * @param vidSender    CESR-encoded sender VID (from peekPayloadType)
   */
  private async processGen(message: Uint8Array, vidSender: Vid, fromAddr?: TransportAddress): Promise<void> {
    // Look up the relationship record for the sender.
    const record = this.store.get(this.identity.did, vidSender);
    if (!record || record.direction !== 'bidirectional') {
      console.warn(
      );
      return;
    }
    if (!record.remoteEd25519Key) {
      console.warn(
      );
      return;
    }

    // Verify the signature using the stored remoteEd25519Key.
    let envelope: ReturnType<typeof tspOpen>;
    try {
      envelope = tspOpen({ message, senderPublicKey: record.remoteEd25519Key });
    } catch (err) {
      return;
    }

    // Update the stored transport address if the sender's fromAddr has changed.
    // This handles the case where a peer restarts and gets a new port/multiaddr.
    // We only update if fromAddr has a peerId that matches the stored record.
    if (fromAddr && fromAddr.peerId && fromAddr.peerId === record.remoteTransport?.peerId) {
      const storedAddrs = record.remoteTransport?.multiaddrs ?? [];
      const newAddrs = fromAddr.multiaddrs ?? [];
      const addrsChanged = newAddrs.length > 0 &&
        JSON.stringify(newAddrs.sort()) !== JSON.stringify(storedAddrs.sort());
      if (addrsChanged) {
        this.store.updateTransport(this.identity.did, vidSender, fromAddr);
      }
    }

    if (envelope.payload.type === 'TSP_GEN') {
      this.genMessageHandler?.(vidSender, envelope.payload.body, false);
      return;
    }

    if (envelope.payload.type === 'TSP_GEN_CONFIDENTIAL') {
      // Step 7: HPKE-Auth decrypt the confidential payload.
      if (!record.remoteX25519Key) {
        console.warn(
        );
        return;
      }
      let plaintext: Uint8Array;
      try {
        const recipientHpkeKp = await importHpkeKeyPair(this.identity.agreementKeyPair);
        const senderHpkePublicKey = await importHpkePublicKey(record.remoteX25519Key);
        plaintext = await hpkeAuthOpen(
          recipientHpkeKp,
          senderHpkePublicKey,
          envelope.payload.enc,
          envelope.payload.ciphertext,
        );
      } catch (err) {
        return;
      }
      this.genMessageHandler?.(vidSender, plaintext, true);
      return;
    }

    // Should not happen — peekPayloadType already confirmed TSP_GEN.
    console.warn('[RelationshipManager] processGen: unexpected payload type after tspOpen');
  }

  // ---------------------------------------------------------------------------
  // Internal: processRfa
  // ---------------------------------------------------------------------------

  private async processRfa(
    vidSender: Vid,
    payload: TspRfaPayload,
    fromAddr: TransportAddress,
    senderDidDocument: DidDocument,
  ): Promise<void> {
    // Look up the outbound-pending record to verify the digest matches.
    const existing = this.store.get(this.identity.did, vidSender);
    if (!existing) {
      ceremonyTrace.error('processRfa', `no relationship record for ${vidSender.slice(0, 12)}...`);
      return;
    }
    if (!existing.rfiDigest) {
      console.warn('[RelationshipManager] received RFA but no RFI digest on record, ignoring');
      return;
    }

    // Verify that the RFA's digest matches the digest of the RFI we sent.
    if (!uint8ArrayEqual(payload.digest, existing.rfiDigest)) {
      ceremonyTrace.error('processRfa', 'digest mismatch');
      return;
    }

    // Store the responder's DID document (arrives in the RFA payload).
    // This populates the keys table with the responder's Ed25519/X25519
    // public keys so that future TSP_GEN signature verification works.
    this.store.storeRemoteDidDocument(this.identity.did, vidSender, senderDidDocument);

    // Update the record to bidirectional.
    this.store.confirmBidirectional({
      localDid: this.identity.did,
      remoteDid: vidSender,
      remoteTransport: fromAddr,
      rfaReplyDigest: payload.replyDigest,
    });

    // Notify upper layer (BaseAgent) that a bidirectional relationship was formed.
    ceremonyTrace.bidirectional({ remoteVid: vidSender });
    this.onBidirectional?.(vidSender);
  }
}

// ---------------------------------------------------------------------------
// Internal helpers: build RFI / RFA
// ---------------------------------------------------------------------------

/**
 * Build and sign a TSP_RFI message.
 *
 * @returns { sealed: Uint8Array, digest: Uint8Array }
 *   sealed = the CESR-encoded TSP message bytes
 *   digest = the self-addressing digest of the RFI payload (for storage + RFA matching)
 */
function buildRfi(params: {
  localVid: Vid;
  remoteVid: Vid;
  localDidDocument: DidDocument;
  signingSecretKey: Uint8Array;
}): { sealed: Uint8Array; digest: Uint8Array } {
  const { localVid, remoteVid, localDidDocument, signingSecretKey } = params;

  // Generate a 24-byte random nonce.
  const nonce = crypto.getRandomValues(new Uint8Array(24));

  // Compute the self-addressing digest of the RFI payload.
  // digest = SHA2-256(nonce || JSON.stringify(didDocument))
  const digestInput = new TextEncoder().encode(
    Array.from(nonce).map(b => String.fromCharCode(b)).join('') +
    JSON.stringify(localDidDocument),
  );
  const digest = tspDigestSha256(digestInput);

  const sealed = tspSeal({
    vidSender: localVid,
    vidReceiver: remoteVid,
    payload: {
      type: 'TSP_RFI',
      nonce,
      digest,
      didDocument: localDidDocument,
    },
    signingSecretKey,
  });

  return { sealed, digest };
}

/**
 * Build and sign a TSP_RFA message.
 *
 * @returns { sealed: Uint8Array, replyDigest: Uint8Array }
 */
function buildRfa(params: {
  localVid: Vid;
  remoteVid: Vid;
  localDidDocument: DidDocument;
  rfiDigest: Uint8Array;
  signingSecretKey: Uint8Array;
}): { sealed: Uint8Array; replyDigest: Uint8Array } {
  const { localVid, remoteVid, localDidDocument, rfiDigest, signingSecretKey } = params;

  // Compute the self-addressing digest of the RFA payload.
  // replyDigest = SHA2-256(rfiDigest || JSON.stringify(didDocument))
  const replyDigestInput = new TextEncoder().encode(
    Array.from(rfiDigest).map(b => String.fromCharCode(b)).join('') +
    JSON.stringify(localDidDocument),
  );
  const replyDigest = tspDigestSha256(replyDigestInput);

  const sealed = tspSeal({
    vidSender: localVid,
    vidReceiver: remoteVid,
    payload: {
      type: 'TSP_RFA',
      digest: rfiDigest,
      replyDigest,
      didDocument: localDidDocument,
    },
    signingSecretKey,
  });

  return { sealed, replyDigest };
}


// ---------------------------------------------------------------------------
// Internal helpers: peek payload type (without full verification)
// ---------------------------------------------------------------------------

/**
 * Peek at the payload type and didDocument from a raw TSP message without
 * verifying the signature. Used to extract the sender's public key before
 * calling tspOpen().
 *
 * This is a best-effort parse — if it fails, the message is discarded.
 */
// Pre-compute type tags once at module load (deterministic, no side effects).
const TAG_GEN = cesrEncode(CESR_CODES.SHA2_256_DIGEST, sha256(new TextEncoder().encode('TSP_GEN')));
const TAG_RFI = cesrEncode(CESR_CODES.SHA2_256_DIGEST, sha256(new TextEncoder().encode('TSP_RFI')));
const TAG_RFA = cesrEncode(CESR_CODES.SHA2_256_DIGEST, sha256(new TextEncoder().encode('TSP_RFA')));
const TAG_GEN_CONFIDENTIAL = cesrEncode(CESR_CODES.SHA2_256_DIGEST, sha256(new TextEncoder().encode('TSP_GEN_CONFIDENTIAL')));

function peekPayloadType(message: Uint8Array): {
  type: string;
  vidSender: Vid;
  didDocument?: DidDocument;
} {
  const frameStr = new TextDecoder().decode(message);

  // Parse the outer frame: -TAE<vid><vid><payload><sig>
  const outerItems = cesrDecodeGroup(frameStr);
  if (outerItems.length !== 4) {
    throw new SyntaxError(`peekPayloadType: expected 4 outer items, got ${outerItems.length}`);
  }

  // Item 0 is the sender VID (ED25519_PUBLIC_KEY).
  const vidSenderItem = outerItems[0];
  if (vidSenderItem.code !== CESR_CODES.ED25519_PUBLIC_KEY) {
    throw new SyntaxError(`peekPayloadType: expected ED25519_PUBLIC_KEY for vidSender, got "${vidSenderItem.code}"`);
  }
  const vidSender = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, vidSenderItem.bytes);

  // Item 2 (index 2) is the payload VARIABLE_BYTES item.
  const payloadItem = outerItems[2];
  if (payloadItem.code !== CESR_CODES.VARIABLE_BYTES) {
    throw new SyntaxError(`peekPayloadType: expected VARIABLE_BYTES payload, got "${payloadItem.code}"`);
  }

  // Decode the inner payload group string.
  const innerStr = new TextDecoder().decode(payloadItem.bytes);
  const innerItems = cesrDecodeGroup(innerStr);
  if (innerItems.length === 0) {
    throw new SyntaxError('peekPayloadType: empty inner payload group');
  }

  // Item 0 is the type tag (SHA2_256_DIGEST).
  const typeTagItem = innerItems[0];
  const typeTagCesr = cesrEncode(CESR_CODES.SHA2_256_DIGEST, typeTagItem.bytes);

  if (typeTagCesr === TAG_GEN) {
    return { type: 'TSP_GEN', vidSender };
  }

  if (typeTagCesr === TAG_GEN_CONFIDENTIAL) {
    return { type: 'TSP_GEN_CONFIDENTIAL', vidSender };
  }


  if (typeTagCesr === TAG_RFI) {
    // TSP_RFI wire format: [typeTag, nonce, digest, didDocument] — 4 items total
    // Item 3 is the didDocument VARIABLE_BYTES.
    if (innerItems.length < 4) {
      throw new SyntaxError('peekPayloadType: TSP_RFI missing didDocument item');
    }
    const didDocBytes = innerItems[3].bytes;
    const didDocument = JSON.parse(new TextDecoder().decode(didDocBytes)) as DidDocument;
    return { type: 'TSP_RFI', vidSender, didDocument };
  }

  if (typeTagCesr === TAG_RFA) {
    // Item 3 is the didDocument VARIABLE_BYTES.
    if (innerItems.length < 4) {
      throw new SyntaxError('peekPayloadType: TSP_RFA missing didDocument item');
    }
    const didDocBytes = innerItems[3].bytes;
    const didDocument = JSON.parse(new TextDecoder().decode(didDocBytes)) as DidDocument;
    return { type: 'TSP_RFA', vidSender, didDocument };
  }

  throw new SyntaxError(`peekPayloadType: unknown type tag`);
}

// ---------------------------------------------------------------------------
// Internal helpers: Uint8Array equality
// ---------------------------------------------------------------------------

function uint8ArrayEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}
