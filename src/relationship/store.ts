/**
 * RelationshipStore — SQLite-backed relationship records backed by the shared
 * FPN migration table `relationships` (migration 0005).
 *
 * Uses integer FK relationships (`local_identity_id` → identities.id,
 * `remote_identity_id` → identities.id, `did_document_id` → did_documents.id)
 * instead of raw VID/DID strings. An {@link IdentityResolver} bridges the
 * agent's string-based DID/VID world to the integer FK model.
 *
 * ## Key resolution via FK joins
 *
 * The remote peer's Ed25519 / X25519 public keys are resolved at query time
 * by joining `remote_identity_id` → `keys.identity_id` (populated by
 * IdentityResolver when the remote identity's DID document is first stored).
 * No denormalized BLOB columns on `relationships`; no per-read JSON parsing.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { DidDocument } from '../did/types.js';
import type { TransportAddress } from '../transport/types.js';
import type { IdentityResolver } from '../../agent-app/src/identity-resolver.js';
import type {
  RelationshipRecord,
  RelationshipDirection,
  RelationshipStatus,
} from './types.js';
import { buildCleanPeer4FromDocument, extractDisplayNameFromDocument } from './key-extract.js';
import { ceremonyTrace } from './ceremony-trace.js';

// ---------------------------------------------------------------------------
// Row type (raw migration-table row + JOINed columns)
// ---------------------------------------------------------------------------

interface RelationshipRow {
  id: number;
  local_identity_id: number;
  remote_identity_id: number;
  local_did_document_id: number | null;
  remote_did_document_id: number | null;
  direction: string;
  status: string;
  remote_transport: string | null;
  rfi_digest: Buffer | null;
  rfa_reply_digest: Buffer | null;
  created_at: number;
  updated_at: number;
  /** Real DID string from did_documents.did. */
  localDid: string;
  /** Real DID string from did_documents.did. */
  remoteDid: string;
  /** FK-joined keys.public_key for Ed25519 (NULL if not yet extracted). */
  remoteEd25519Key: Buffer | null;
  /** FK-joined keys.public_key for X25519 (NULL if not yet extracted). */
  remoteX25519Key: Buffer | null;
  /** FK-joined identities.subject_kind for the remote identity. */
  remoteSubjectKind: string | null;
  /** Personhood ceremony status. */
  personhood_status: string | null;
}

// ---------------------------------------------------------------------------
// RelationshipStore
// ---------------------------------------------------------------------------

export class RelationshipStore {
  private readonly db: DatabaseSync;
  private readonly resolver: IdentityResolver;

  constructor(db: DatabaseSync, resolver: IdentityResolver) {
    this.db = db;
    this.resolver = resolver;
  }

  // ---------------------------------------------------------------------------
  // Insert outbound (when we send an RFI)
  // ---------------------------------------------------------------------------

  insertOutbound(params: {
    localDid: string;
    localMethod: string;
    remoteDid: string;
    remoteMethod: string;
    /** Optional — the initiator doesn't have the remote peer's DID doc at RFI time. */
    didDocument?: DidDocument;
    remoteTransport: TransportAddress;
    rfiDigest?: Uint8Array;
    /** Subject kind for the remote identity ('human' | 'organization'). Defaults to 'human'. */
    subjectKind?: string;
  }): void {
    const local = this.ensureLocalIdentity(params.localDid);
    const remote = this.resolver.resolveRemoteIdentity({
      did: params.remoteDid,
      method: params.remoteMethod,
      didDocumentJson: params.didDocument
        ? JSON.stringify(buildCleanPeer4FromDocument(params.didDocument))
        : undefined,
      name: params.didDocument ? extractDisplayNameFromDocument(params.didDocument) : undefined,
      isPrimary: false,
      recordedByNode: 'tsp-bridge',
      subjectKind: params.subjectKind,
    });

    ceremonyTrace.identityResolved({
      did: params.remoteDid,
      identityId: remote.identityId,
      newlyCreated: false,
    });

    const existing = this.db.prepare(`
      SELECT 1 FROM relationships
      WHERE local_identity_id = ? AND remote_identity_id = ?
    `).get(local.identityId, remote.identityId);
    if (existing) {
      throw new Error(`RelationshipStore.insertOutbound: relationship already exists`);
    }

    this.db.prepare(`
      INSERT INTO relationships
        (local_identity_id, local_identity_uuid, remote_identity_id, remote_identity_uuid,
         local_did_document_id, local_did_document_uuid,
         remote_did_document_id, remote_did_document_uuid,
         direction, status, remote_transport, rfi_digest, uuid, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'outbound', 'pending', ?, ?, lower(hex(randomblob(16))), unixepoch(), unixepoch())
    `).run(
      local.identityId, local.identityUuid,
      remote.identityId, remote.identityUuid,
      local.didDocumentId, local.identityUuid,
      remote.didDocumentId, remote.identityUuid,
      JSON.stringify(params.remoteTransport),
      params.rfiDigest ?? null,
    );
  }

  // ---------------------------------------------------------------------------
  // Upsert inbound (when we receive an RFI)
  // ---------------------------------------------------------------------------

  upsertInbound(params: {
    localDid: string;
    localMethod: string;
    remoteDid: string;
    remoteMethod: string;
    didDocument: DidDocument;
    remoteTransport: TransportAddress;
    rfiDigest?: Uint8Array;
    /** Subject kind for the remote identity ('human' | 'organization'). Defaults to 'human'. */
    subjectKind?: string;
  }): 'accepted' | 'rejected-lower-digest' {
    const local = this.ensureLocalIdentity(params.localDid);
    const remote = this.resolver.resolveRemoteIdentity({
      did: params.remoteDid,
      method: params.remoteMethod,
      didDocumentJson: JSON.stringify(buildCleanPeer4FromDocument(params.didDocument)),
      name: extractDisplayNameFromDocument(params.didDocument),
      isPrimary: false,
      recordedByNode: 'tsp-bridge',
      subjectKind: params.subjectKind,
    });

    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db.prepare(`
        SELECT direction FROM relationships
        WHERE local_identity_id = ? AND remote_identity_id = ?
      `).get(local.identityId, remote.identityId) as { direction: string } | undefined;

      if (existing && existing.direction === 'outbound') {
        this.db.prepare(`
          UPDATE relationships SET direction = 'bidirectional', status = 'established',
            remote_transport = ?, rfi_digest = COALESCE(rfi_digest, ?),
            updated_at = unixepoch()
          WHERE local_identity_id = ? AND remote_identity_id = ?
        `).run(
          JSON.stringify(params.remoteTransport),
          params.rfiDigest ?? null,
          local.identityId,
          remote.identityId,
        );
      } else if (existing) {
        this.db.prepare(`
          UPDATE relationships SET direction = 'inbound', status = 'pending',
            remote_transport = ?, rfi_digest = COALESCE(rfi_digest, ?),
            updated_at = unixepoch()
          WHERE local_identity_id = ? AND remote_identity_id = ?
        `).run(
          JSON.stringify(params.remoteTransport),
          params.rfiDigest ?? null,
          local.identityId,
          remote.identityId,
        );
      } else {
        this.db.prepare(`
          INSERT INTO relationships
            (local_identity_id, local_identity_uuid, remote_identity_id, remote_identity_uuid,
             local_did_document_id, local_did_document_uuid,
             remote_did_document_id, remote_did_document_uuid,
             direction, status, remote_transport, rfi_digest, uuid, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'inbound', 'pending', ?, ?, lower(hex(randomblob(16))), unixepoch(), unixepoch())
        `).run(
          local.identityId, local.identityUuid,
          remote.identityId, remote.identityUuid,
          local.didDocumentId, local.identityUuid,
          remote.didDocumentId, remote.identityUuid,
          JSON.stringify(params.remoteTransport),
          params.rfiDigest ?? null,
        );
      }

      this.db.exec('COMMIT');
      return 'accepted';
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // ---------------------------------------------------------------------------
  // Confirm bidirectional (when we receive a valid RFA)
  // ---------------------------------------------------------------------------

  confirmBidirectional(params: {
    localDid: string;
    remoteDid: string;
    remoteTransport: TransportAddress;
    rfaReplyDigest?: Uint8Array;
  }): void {
    const local = this.resolver.lookupByDid(params.localDid);
    const remote = this.resolver.lookupByDid(params.remoteDid);
    if (!local || !remote) {
      throw new Error('RelationshipStore.confirmBidirectional: identity not resolved');
    }

    const result = this.db.prepare(`
      UPDATE relationships SET direction = 'bidirectional', status = 'established',
        remote_transport = ?,
        rfa_reply_digest = COALESCE(?, rfa_reply_digest),
        updated_at = unixepoch()
      WHERE local_identity_id = ? AND remote_identity_id = ?
    `).run(
      JSON.stringify(params.remoteTransport),
      params.rfaReplyDigest ?? null,
      local.identityId,
      remote.identityId,
    ) as { changes: number };

    if (result.changes === 0) {
      throw new Error('RelationshipStore.confirmBidirectional: no record found');
    }
  }

  // ---------------------------------------------------------------------------
  // Digest setters
  // ---------------------------------------------------------------------------

  setRfiDigest(localDid: string, remoteDid: string, rfiDigest: Uint8Array): void {
    const local = this.resolver.lookupByDid(localDid);
    const remote = this.resolver.lookupByDid(remoteDid);
    if (!local || !remote) return;

    this.db.prepare(`
      UPDATE relationships SET rfi_digest = ?, updated_at = unixepoch()
      WHERE local_identity_id = ? AND remote_identity_id = ?
    `).run(rfiDigest, local.identityId, remote.identityId);
  }

  setRfaReplyDigest(localDid: string, remoteDid: string, rfaReplyDigest: Uint8Array): void {
    const local = this.resolver.lookupByDid(localDid);
    const remote = this.resolver.lookupByDid(remoteDid);
    if (!local || !remote) return;

    this.db.prepare(`
      UPDATE relationships SET rfa_reply_digest = ?, updated_at = unixepoch()
      WHERE local_identity_id = ? AND remote_identity_id = ?
    `).run(rfaReplyDigest, local.identityId, remote.identityId);
  }

  // ---------------------------------------------------------------------------
  // Queries — public keys resolved from keys table via FK join
  // ---------------------------------------------------------------------------

  /**
   * Shared column list used by both get() and list().
   *
   * Joins the `keys` table twice — once for ed25519 (rotation_version 0)
   * and once for x25519 (rotation_version 0) — to resolve the remote peer's
   * public keys without JSON-parsing did_documents.document_json on every read.
   * Keys are populated by IdentityResolver when the remote identity is first
   * resolved (see upsertRemotePublicKeys).
   */
  private readonly SELECT_COLUMNS = `
    r.id, r.local_identity_id, r.remote_identity_id,
    r.local_did_document_id, r.remote_did_document_id,
    r.direction, r.status, r.remote_transport,
    r.rfi_digest, r.rfa_reply_digest,
    r.created_at, r.updated_at, r.personhood_status,
    lid.did AS localDid, rid.did AS remoteDid,
    ked.public_key AS remoteEd25519Key,
    kex.public_key AS remoteX25519Key,
    ri.subject_kind AS remoteSubjectKind
  `;

  private readonly FROM_JOINS = `
    FROM relationships r
    LEFT JOIN did_documents lid ON lid.id = r.local_did_document_id
    LEFT JOIN did_documents rid ON rid.id = r.remote_did_document_id
    LEFT JOIN identities ri ON ri.id = r.remote_identity_id
    LEFT JOIN keys ked ON ked.identity_id = r.remote_identity_id
                       AND ked.key_type = 'ed25519'
                       AND ked.rotation_version = 0
    LEFT JOIN keys kex ON kex.identity_id = r.remote_identity_id
                       AND kex.key_type = 'x25519'
                       AND kex.rotation_version = 0
  `;

  get(localDid: string, remoteDid: string): RelationshipRecord | undefined {
    const local = this.resolver.lookupByDid(localDid);
    const remote = this.resolver.lookupByDid(remoteDid);
    if (!local || !remote) return undefined;

    const row = this.db.prepare(`
      SELECT ${this.SELECT_COLUMNS}
      ${this.FROM_JOINS}
      WHERE r.local_identity_id = ? AND r.remote_identity_id = ?
    `).get(local.identityId, remote.identityId) as RelationshipRow | undefined;

    return row ? this.rowToRecord(row) : undefined;
  }

  list(localDid: string): RelationshipRecord[] {
    const local = this.resolver.lookupByDid(localDid);
    if (!local) return [];

    const rows = this.db.prepare(`
      SELECT ${this.SELECT_COLUMNS}
      ${this.FROM_JOINS}
      WHERE r.local_identity_id = ? ORDER BY r.created_at ASC
    `).all(local.identityId) as unknown as RelationshipRow[];

    return rows.map(r => this.rowToRecord(r));
  }

  // ---------------------------------------------------------------------------
  // Store remote peer's DID document (used by initiator when RFA arrives)
  // ---------------------------------------------------------------------------

  /**
   * Store the remote peer's DID document and extract keys into the keys table.
   * Called by processRfa() when the initiator receives the responder's DID
   * document in the RFA payload. Idempotent — safe to call multiple times.
   */
  storeRemoteDidDocument(localDid: string, remoteDid: string, didDocument: DidDocument): void {
    const local = this.resolver.lookupByDid(localDid);
    const remoteBefore = this.resolver.lookupByDid(remoteDid);
    if (!local || !remoteBefore) return;

    // Re-resolve the remote identity with the DID document. The resolver is
    // idempotent — it will update the existing did_documents row and
    // upsertRemotePublicKeys() will populate the keys table if not already done.
    const remote = this.resolver.resolveRemoteIdentity({
      did: remoteDid,
      method: 'did:peer:4',
      didDocumentJson: JSON.stringify(buildCleanPeer4FromDocument(didDocument)),
      name: extractDisplayNameFromDocument(didDocument),
      isPrimary: false,
      recordedByNode: 'tsp-bridge',
    });

    // Update the relationships FK to point to the newly-stored DID document.
    // This is necessary because the outbound record was inserted without a
    // remote DID document (initiator doesn't have it at RFI time).
    if (remote.didDocumentId) {
      this.db.prepare(`
        UPDATE relationships SET
          remote_did_document_id = ?,
          remote_did_document_uuid = ?,
          updated_at = unixepoch()
        WHERE local_identity_id = ? AND remote_identity_id = ?
      `).run(remote.didDocumentId, remote.identityUuid, local.identityId, remote.identityId);
    }
  }

  // ---------------------------------------------------------------------------
  // Simple updates
  // ---------------------------------------------------------------------------

  updateTransport(localDid: string, remoteDid: string, transport: TransportAddress): void {
    const local = this.resolver.lookupByDid(localDid);
    const remote = this.resolver.lookupByDid(remoteDid);
    if (!local || !remote) return;

    this.db.prepare(`
      UPDATE relationships SET remote_transport = ?, updated_at = unixepoch()
      WHERE local_identity_id = ? AND remote_identity_id = ?
    `).run(JSON.stringify(transport), local.identityId, remote.identityId);
  }

  /**
   * Update the remote identity's subject_kind for a relationship.
   *
   * Used to self-heal a relationship that was previously stored with the
   * wrong subject kind (e.g., a utility server stored as 'human' before the
   * subject-kind tagging was introduced). The remote identity row is updated
   * directly so the change is reflected in subsequent list()/get() reads.
   */
  updateRemoteSubjectKind(localDid: string, remoteDid: string, subjectKind: string): void {
    const local = this.resolver.lookupByDid(localDid);
    const remote = this.resolver.lookupByDid(remoteDid);
    if (!local || !remote) return;

    this.db.prepare(`
      UPDATE identities SET subject_kind = ?, updated_at = unixepoch()
      WHERE id = ? AND subject_kind != ?
    `).run(subjectKind, remote.identityId, subjectKind);
  }

  /**
   * Set the personhood ceremony status for a relationship.
   * Transitions: undefined → 'acknowledged' → 'verified'.
   */
  setPersonhoodStatus(
    localDid: string,
    remoteDid: string,
    status: 'acknowledged' | 'verified',
  ): void {
    const local = this.resolver.lookupByDid(localDid);
    const remote = this.resolver.lookupByDid(remoteDid);
    if (!local || !remote) return;
    this.db.prepare(`
      UPDATE relationships
      SET personhood_status = ?, updated_at = unixepoch()
      WHERE local_identity_id = ? AND remote_identity_id = ?
    `).run(status, local.identityId, remote.identityId);
  }

  deleteRecord(localDid: string, remoteDid: string): void {
    const local = this.resolver.lookupByDid(localDid);
    const remote = this.resolver.lookupByDid(remoteDid);
    if (!local || !remote) return;

    this.db.prepare(`
      DELETE FROM relationships WHERE local_identity_id = ? AND remote_identity_id = ?
    `).run(local.identityId, remote.identityId);
  }

  pruneStaleOutbound(localDid: string, olderThanSeconds: number): number {
    const local = this.resolver.lookupByDid(localDid);
    if (!local) return 0;

    const cutoff = Math.floor(Date.now() / 1000) - olderThanSeconds;
    const result = this.db.prepare(`
      DELETE FROM relationships
      WHERE local_identity_id = ?
        AND direction = 'outbound'
        AND status = 'pending'
        AND created_at < ?
    `).run(local.identityId, cutoff) as { changes: number };
    return result.changes;
  }

  // ---------------------------------------------------------------------------
  // Private
  // ---------------------------------------------------------------------------

  private ensureLocalIdentity(did: string) {
    const resolved = this.resolver.lookupByDid(did);
    if (!resolved) {
      throw new Error(`RelationshipStore: local identity "${did}" not resolved`);
    }
    return resolved;
  }

  /**
   * Convert a row to a RelationshipRecord. Remote peer's Ed25519 / X25519 keys
   * come from the FK-joined `keys` table columns (populated by IdentityResolver
   * when the remote identity is first resolved). No JSON parsing required —
   * the keys table is the canonical public key registry.
   */
  private rowToRecord(row: RelationshipRow): RelationshipRecord {
    return {
      localDid: row.localDid,
      remoteDid: row.remoteDid,
      direction: row.direction as RelationshipDirection,
      status: row.status as RelationshipStatus,
      rfiDigest: row.rfi_digest ? new Uint8Array(row.rfi_digest) : undefined,
      rfaReplyDigest: row.rfa_reply_digest ? new Uint8Array(row.rfa_reply_digest) : undefined,
      remoteEd25519Key: row.remoteEd25519Key ? new Uint8Array(row.remoteEd25519Key) : undefined,
      remoteX25519Key: row.remoteX25519Key ? new Uint8Array(row.remoteX25519Key) : undefined,
      remoteTransport: row.remote_transport
        ? (JSON.parse(row.remote_transport) as TransportAddress)
        : undefined,
      remoteSubjectKind: row.remoteSubjectKind,
      personhoodStatus: (row.personhood_status as 'acknowledged' | 'verified') ?? undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}