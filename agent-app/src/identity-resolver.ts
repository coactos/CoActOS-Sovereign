/**
 * IdentityResolver — maps the agent's VID/DID string world to the shared
 * migration tables (`identities` + `did_documents`) so that all agent stores
 * can participate in the full FPN data model via integer FK relationships.
 *
 * Every VTA controlled by this agent is a `role='vta', custody='local'` row
 * in `identities`. Remote VTAs (peers) are `custody='remote'`. The resolver
 * creates these rows idempotently and returns the integer `identity_id` and
 * `did_document_id` that the downstream stores use as FKs.
 *
 * ## Deterministic UUIDs for replication
 *
 * The schema uses UUIDv5 for identity keys so that any node independently
 * computing the same DID arrives at the same UUID:
 *
 *   identities.uuid = UUIDv5(DID_NAMESPACE, real_did) — deterministic identity key
 *   did_documents.did = the real DID string (identity resolved via FK)
 *
 * Non-identity tables (did_documents, relationships, etc.) use UUIDv7 for
 * their `uuid` column (time-ordered, unique across instances).
 */

import type { DatabaseSync } from 'node:sqlite';
import { didToUuid, generateUuid } from '../../src/db/uuid-helpers.js';
import {
  extractEd25519PublicKey,
  extractX25519PublicKey,
} from '../../src/relationship/key-extract.js';
import type { DidDocument } from '../../src/did/types.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ResolvedIdentity {
  identityId: number;
  /** Deterministic UUIDv5 derived from the real DID. */
  identityUuid: string;
  didDocumentId: number | null;
}

/**
 * A full copy of a peer's `identities` row, as shared with us during VRC
 * copying. `uuid` is the canonical selection key (UUIDv5 of the real DID) and
 * must be preserved verbatim. On the receiving side everything is written as
 * provided EXCEPT custody, which is forced to 'remote' because the receiver is
 * not the creator of the record and must not control its contents.
 */
export interface RemoteIdentityRecord {
  /** Canonical identity UUID (UUIDv5 of the real DID) — the selection key. */
  uuid: string;
  /** The real DID string (also stored in did_documents.did). */
  realDid: string;
  /** Alias of `realDid` for payloads that use `did` as the field name. */
  did: string;
  method: string;
  name: string | null;
  role: string;
  subjectKind: string;
  /** Sender's custody value (informational) — the receiver overrides to 'remote'. */
  custody: string;
  peerId: string | null;
  metadata: string | null;
  vid: string;
  didDocument: DidDocument;
  publicKeys: {
    ed25519: string;   // base64
    x25519: string;    // base64
  };
  dtgSubtype?: string | null;
  bootstrapPeerId?: string | null;
  bootstrapUrl?: string | null;
  recordedByNode?: string | null;
  replicatedAt?: number | null;
  createdAt?: number | null;
}

// ---------------------------------------------------------------------------
// IdentityResolver
// ---------------------------------------------------------------------------

export class IdentityResolver {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  /**
   * Ensure a local VTA identity row exists and return its IDs.
   *
   * Idempotent — if the identity already exists (matched via deterministic
   * UUIDv5), returns the existing IDs without changing anything.
   */
  resolveLocalIdentity(params: {
    did: string;
    name: string;
    method: string;
    peerId: string;
    /** CESR-encoded VID (Ed25519 public key), used for keystore lookups. */
    cesrVid?: string;
    didDocumentJson?: string;
  }): ResolvedIdentity {
    const existing = this.db.prepare(
      `SELECT i.id, i.uuid, i.metadata FROM identities i
        JOIN did_documents d ON d.identity_id = i.id WHERE d.did = ?`,
    ).get(params.did) as { id: number; uuid: string; metadata: string | null } | undefined;
    const identityUuid = existing?.uuid ?? didToUuid(params.did);

    // Build metadata JSON blob with CESR VID for agent listing.
    const metaObj: Record<string, unknown> = existing?.metadata
      ? JSON.parse(existing.metadata)
      : {};
    if (params.cesrVid) metaObj.cesrVid = params.cesrVid;
    if (params.method) metaObj.method = params.method;
    const metadataJson = JSON.stringify(metaObj);

    let identityId: number;
    if (existing) {
      identityId = existing.id;
      // Update metadata if CESR VID was provided and wasn't previously stored.
      if (params.cesrVid && !metaObj.cesrVid) {
        this.db.prepare(
          'UPDATE identities SET metadata = ?, updated_at = unixepoch() WHERE id = ?',
        ).run(metadataJson, identityId);
      }
    } else {
      const result = this.db.prepare(`
        INSERT INTO identities (uuid, role, subject_kind, custody, name, peer_id, metadata, created_at, updated_at)
        VALUES (?, 'vta', 'human', 'local', ?, ?, ?, unixepoch(), unixepoch())
      `).run(identityUuid, params.name, params.peerId, metadataJson);
      identityId = Number(result.lastInsertRowid);
    }

    const didDocId = this.upsertDidDocument({
      identityId,
      identityUuid,
      realDid: params.did,
      method: params.method,
      documentJson: params.didDocumentJson,
      isPrimary: 1,
    });

    return { identityId, identityUuid, didDocumentId: didDocId };
  }

  /**
   * Ensure a remote VTA identity row exists and return its IDs.
   */
  resolveRemoteIdentity(params: {
    did: string;
    method: string;
    name?: string;
    peerId?: string;
    role?: string;
    didDocumentJson?: string;
    /** Whether this DID document is primary (default true). Handshake identities use false. */
    isPrimary?: boolean;
    /** Node ID that recorded this row (for replication tracking). */
    recordedByNode?: string;
    /** Subject kind for the remote identity ('human' | 'organization'). Defaults to 'human'. */
    subjectKind?: string;
  }): ResolvedIdentity {
    const subjectKind = params.subjectKind ?? 'human';
    const role = params.role ?? 'vta';

    const existing = this.db.prepare(
      `SELECT i.id, i.uuid FROM identities i
        JOIN did_documents d ON d.identity_id = i.id WHERE d.did = ?`,
    ).get(params.did) as { id: number; uuid: string } | undefined;
    const identityUuid = existing?.uuid ?? didToUuid(params.did);

    let identityId: number;
    if (existing) {
      identityId = existing.id;
      // Only update subject_kind when the caller explicitly provides one.
      // This preserves e.g. 'organization' for a utility server when a later
      // call (like storeRemoteDidDocument during the RFA path) does not
      // specify a subject kind — otherwise it would be reset to 'human'.
      if (params.subjectKind !== undefined) {
        this.db.prepare(
          'UPDATE identities SET subject_kind = ?, updated_at = unixepoch() WHERE id = ? AND subject_kind != ?',
        ).run(subjectKind, identityId, subjectKind);
      }
      // Only update name when the caller explicitly provides a non-empty
      // one (e.g. extracted from alsoKnownAs during the handshake). Never
      // overwrite an existing name with null/undefined.
      if (params.name) {
        this.db.prepare(
          'UPDATE identities SET name = ?, updated_at = unixepoch() WHERE id = ? AND (name IS NULL OR name != ?)',
        ).run(params.name, identityId, params.name);
      }
    } else {
      const result = this.db.prepare(`
        INSERT INTO identities (uuid, role, subject_kind, custody, name, peer_id, created_at, updated_at)
        VALUES (?, ?, ?, 'remote', ?, ?, unixepoch(), unixepoch())
      `).run(identityUuid, role, subjectKind, params.name ?? null, params.peerId ?? null);
      identityId = Number(result.lastInsertRowid);
    }

    const didDocId = this.upsertDidDocument({
      identityId,
      identityUuid,
      realDid: params.did,
      method: params.method,
      documentJson: params.didDocumentJson,
      isPrimary: params.isPrimary !== false ? 1 : 0,
      recordedByNode: params.recordedByNode,
    });

    // Extract and store the remote peer's public keys in the keys table.
    // Secret material is null (custody=remote). Keys are extracted from the
    // DID document's verificationMethod Multikey fields.
    if (params.didDocumentJson && didDocId) {
      this.upsertRemotePublicKeys(identityId, identityUuid, didDocId, params.didDocumentJson);
    }

    return { identityId, identityUuid, didDocumentId: didDocId };
  }

  /**
   * Extract and upsert public keys into the keys table for a remote identity.
   * Only inserts public material — encrypted_secret_key is always NULL for
   * remote identities.
   *
   * When `explicitKeys` is provided it is AUTHORITATIVE and takes precedence:
   * it comes from the record's `publicKeys` field, which the sender derives
   * from its live keystore at identity-share time. Re-extracting from the DID
   * document is only a fallback for payloads that carry no explicit keys —
   * a did:scid:vh document can be stale (its #key-1 may still reference a
   * pre-rotation/next key after agent99 rolled), storing the stale key would
   * break the shared-key canonicalization used by the graph and VTC
   * co-admin checklist.
   */
  private upsertRemotePublicKeys(
    identityId: number,
    identityUuid: string,
    didDocumentId: number | null,
    documentJson: string | undefined,
    explicitKeys?: { ed25519?: string | Uint8Array; x25519?: string | Uint8Array },
  ): void {
    // Only keys supplied EXPLICITLY (sender's live keystore keys carried on the
    // identity record's `publicKeys` field) are authoritative enough to heal an
    // existing key row. Keys re-derived from a DID document are NOT: a
    // did:scid:vh document can legitimately carry a pre-rotation/next key in
    // #key-1 after the sender registered a name and rolled its log, while the
    // sender is still signing with the older live key. Overwriting the stored
    // live key with that doc key would break the shared-Ed25519-key
    // canonicalization used by the graph and VTC co-admin checklist.
    const authoritative = !!explicitKeys;

    const keyEntries: Array<{ keyType: 'ed25519' | 'x25519'; publicKey: Uint8Array }> = [];

    // Explicit keys from the identity record (base64 strings or raw bytes) are
    // authoritative — they reflect the sender's CURRENT keystore keys.
    if (explicitKeys) {
      if (explicitKeys.ed25519 != null && explicitKeys.ed25519.length > 0) {
        keyEntries.push({
          keyType: 'ed25519',
          publicKey: typeof explicitKeys.ed25519 === 'string'
            ? Buffer.from(explicitKeys.ed25519, 'base64')
            : Uint8Array.from(explicitKeys.ed25519),
        });
      }
      if (explicitKeys.x25519 != null && explicitKeys.x25519.length > 0) {
        keyEntries.push({
          keyType: 'x25519',
          publicKey: typeof explicitKeys.x25519 === 'string'
            ? Buffer.from(explicitKeys.x25519, 'base64')
            : Uint8Array.from(explicitKeys.x25519),
        });
      }
    }

    // Fallback: extract from the DID document when the record carried no
    // explicit publicKeys (e.g. TSP-bridge handshake materialization).
    if (keyEntries.length === 0 && documentJson) {
      let doc: DidDocument;
      try {
        doc = JSON.parse(documentJson) as DidDocument;
      } catch {
        return; // Malformed JSON — skip key extraction.
      }

      // Extract Ed25519 signing key from verificationMethod[0].
      try {
        keyEntries.push({ keyType: 'ed25519', publicKey: extractEd25519PublicKey(doc) });
      } catch {
        // Key not present or malformed — skip.
      }

      // Extract X25519 agreement key from verificationMethod[1].
      try {
        keyEntries.push({ keyType: 'x25519', publicKey: extractX25519PublicKey(doc) });
      } catch {
        // Key not present or malformed — skip.
      }
    }

    for (const entry of keyEntries) {
      const existing = this.db.prepare(
        'SELECT id, public_key FROM keys WHERE identity_id = ? AND key_type = ? AND rotation_version = 0',
      ).get(identityId, entry.keyType) as { id: number; public_key: Uint8Array } | undefined;

      if (existing) {
        // Heal a stale key row ONLY when the incoming key is authoritative
        // (explicit record.publicKeys — e.g. one populated earlier from a stale
        // DID document). Fallback doc-extraction must NEVER overwrite an
        // existing row: it runs during handshake/stub re-materialization and
        // would clobber the sender's live key with the doc's (possibly rolled)
        // #key-1, permanently unlinking the stub from the real identity row.
        if (authoritative) {
          const stored = Buffer.from(existing.public_key);
          const incoming = Buffer.from(entry.publicKey);
          if (!stored.equals(incoming)) {
            this.db.prepare(
              `UPDATE keys SET public_key = ?, did_document_id = ?, did_document_uuid = ?
               WHERE id = ?`,
            ).run(incoming, didDocumentId, identityUuid, existing.id);
          }
        }
        continue;
      }

      const keyUuid = generateUuid();
      this.db.prepare(`
        INSERT INTO keys
          (identity_id, identity_uuid, did_document_id, did_document_uuid,
           key_type, public_key, rotation_version, uuid, created_at)
        VALUES (?, ?, ?, ?, ?, ?, 0, ?, unixepoch())
      `).run(
        identityId,
        identityUuid,
        didDocumentId,
        identityUuid,          // did_document_uuid = identity_uuid (same FK target convention as relationships table)
        entry.keyType,
        Buffer.from(entry.publicKey),
        keyUuid,
      );
    }
  }

  /**
   * Copy a peer's full identity record into the local `identities` table, keyed
   * by the record's own UUID (UUIDv5 of the real DID). Every field is written
   * as provided EXCEPT custody, which is forced to 'remote' — the receiver is
   * not the creator and must not control the record's contents. The DID
   * document and public keys are also materialised so the peer resolves
   * normally via lookupByDid() and community/relationship joins.
   */
  storeRemoteIdentityCopy(record: RemoteIdentityRecord): ResolvedIdentity {
    const uuid = record.uuid;
    const realDid = record.realDid || record.did;
    const method = record.method || 'peer4';
    const role = record.role || 'vta';
    const subjectKind = record.subjectKind || 'human';
    // Receiver is never the creator: force custody='remote'.
    const custody = 'remote';
    const now = Math.floor(Date.now() / 1000);

    const existing = this.db.prepare(
      'SELECT id FROM identities WHERE uuid = ?',
    ).get(uuid) as { id: number } | undefined;

    let identityId: number;
    if (existing) {
      identityId = existing.id;
      this.db.prepare(
        `UPDATE identities SET
           name = ?, role = ?, subject_kind = ?, custody = ?, peer_id = ?,
           metadata = ?, dtg_subtype = ?, bootstrap_peer_id = ?, bootstrap_url = ?,
           recorded_by_node = ?, replicated_at = ?, updated_at = ?
         WHERE uuid = ?`,
      ).run(
        record.name ?? null, role, subjectKind, custody, record.peerId ?? null,
        record.metadata ?? null, record.dtgSubtype ?? null,
        record.bootstrapPeerId ?? null, record.bootstrapUrl ?? null,
        record.recordedByNode ?? null, record.replicatedAt ?? null, now,
        uuid,
      );
    } else {
      const ins = this.db.prepare(
        `INSERT INTO identities
           (uuid, role, subject_kind, custody, name, metadata, peer_id,
            dtg_subtype, bootstrap_peer_id, bootstrap_url, recorded_by_node,
            replicated_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        uuid, role, subjectKind, custody, record.name ?? null,
        record.metadata ?? null, record.peerId ?? null, record.dtgSubtype ?? null,
        record.bootstrapPeerId ?? null, record.bootstrapUrl ?? null,
        record.recordedByNode ?? null, record.replicatedAt ?? null,
        record.createdAt ?? now, now,
      );
      identityId = Number(ins.lastInsertRowid);
    }

    // Materialise the DID document (real DID) + public keys so the peer
    // resolves via lookupByDid() and community/relationship joins.
    const documentJson = record.didDocument ? JSON.stringify(record.didDocument) : undefined;
    const didDocId = this.upsertDidDocument({
      identityId,
      identityUuid: uuid,
      realDid,
      method,
      documentJson,
      isPrimary: 1,
      recordedByNode: record.recordedByNode ?? undefined,
    });
    // The record's explicit `publicKeys` are the sender's LIVE keystore keys and
    // are authoritative over re-extraction from the DID document (which may be
    // stale — e.g. a did:scid:vh document whose #key-1 still holds a
    // pre-rotation/next key after the agent rolled). Writing the stale key here
    // would break the shared-Ed25519-key canonicalization the graph and VTC
    // co-admin checklist rely on to resolve the peer's display name.
    this.upsertRemotePublicKeys(identityId, uuid, didDocId, documentJson, record.publicKeys);

    return { identityId, identityUuid: uuid, didDocumentId: didDocId };
  }

  /**
   * Look up an identity by its real DID string.
   */
  lookupByDid(did: string): ResolvedIdentity | undefined {
    const ident = this.db.prepare(
      `SELECT i.id, i.uuid FROM identities i
        JOIN did_documents d ON d.identity_id = i.id WHERE d.did = ?`,
    ).get(did) as { id: number; uuid: string } | undefined;

    if (!ident) return undefined;

    const didDoc = this.db.prepare(
      'SELECT id FROM did_documents WHERE identity_id = ? AND is_primary = 1',
    ).get(ident.id) as { id: number } | undefined;

    return {
      identityId: ident.id,
      identityUuid: ident.uuid,
      didDocumentId: didDoc?.id ?? null,
    };
  }

  /**
   * Look up the real DID string for a given identity UUID.
   */
  getRealDid(identityUuid: string): string | undefined {
    const row = this.db.prepare(
      'SELECT did.did FROM did_documents did WHERE did.identity_uuid = ? AND did.is_primary = 1',
    ).get(identityUuid) as { did: string } | undefined;
    return row?.did;
  }

  /**
   * Update the peer_id on an identity row.
   */
  updatePeerId(did: string, peerId: string): void {
    this.db.prepare(
      `UPDATE identities SET peer_id = ?, updated_at = unixepoch()
        WHERE id = (SELECT i.id FROM identities i JOIN did_documents d ON d.identity_id = i.id WHERE d.did = ?)`,
    ).run(peerId, did);
  }

  // -----------------------------------------------------------------------
  // R-DID Registration (DTG RelationshipCredential)
  // -----------------------------------------------------------------------

  /**
   * Register an R-DID (relationship-scoped DID) via DidManager.
   *
   * R-DIDs are now context-scoped did:peer:4 documents under the caller's root
   * identity (is_primary=0, context_type='relationship'), not separate identity
   * rows. Delegates to DidManager.createRelationshipDid().
   *
   * @param dataSource   DataSource bridge to the agent's SQLite database
   * @param rootIdentityId  The caller's root identity id (the R-DID's owner)
   * @param relationshipId  The relationships.id this R-DID is scoped to
   */
  async registerRdid(
    dataSource: import('../../src/db/data-source.js').DataSource,
    rootIdentityId: number,
    relationshipId: number,
  ): Promise<ResolvedIdentity> {
    const { DidManager } = await import('../../src/services/did-manager.js');
    const result = await new DidManager(dataSource).createRelationshipDid(rootIdentityId, relationshipId);
    return {
      identityId: rootIdentityId,
      identityUuid: result.identityUuid,
      didDocumentId: result.didDocumentId,
    };
  }

  // ---------------------------------------------------------------------------
  // Internal
  // ---------------------------------------------------------------------------

  private upsertDidDocument(params: {
    identityId: number;
    identityUuid: string;
    realDid: string;     // The actual DID string (e.g., "did:peer:4:...")
    method: string;
    documentJson?: string;
    isPrimary?: number;
    recordedByNode?: string;
  }): number | null {
    // Look up by (identity_id, did) — matches UNIQUE(identity_id, did) constraint.
    // Remote identities store CESR keys here during handshake; local identities
    // store real did:peer:4:z... strings. MD-1 uses is_primary to distinguish
    // primary from context-scoped (R-DID) rows on the same identity.
    const existing = this.db.prepare(
      'SELECT id FROM did_documents WHERE identity_id = ? AND method = ?',
    ).get(params.identityId, params.method) as { id: number } | undefined;

    if (existing) {
      if (params.documentJson) {
        this.db.prepare(
          `UPDATE did_documents SET document_json = ?, updated_at = unixepoch()
           WHERE id = ?`,
        ).run(params.documentJson, existing.id);
      }
      return existing.id;
    }

    const uuid = generateUuid(); // UUIDv7 — time-ordered for replication
    const now = Math.floor(Date.now() / 1000);
    const result = this.db.prepare(`
      INSERT INTO did_documents
        (identity_id, identity_uuid, did, method, document_json, is_primary, status, uuid, recorded_by_node, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
    `).run(
      params.identityId,
      params.identityUuid,
      params.realDid,           // The actual DID string
      params.method,
      params.documentJson ?? null,
      params.isPrimary ?? 0,
      uuid,
      params.recordedByNode ?? null,
      now,
    );
    return Number(result.lastInsertRowid);
  }
}