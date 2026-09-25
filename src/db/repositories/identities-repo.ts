/**
 * Repository: identities table.
 *
 * Every VTA, VTC, and VTN is a row here, discriminated by `role`.
 *
 * ## identity key vs DID
 *
 * - `uuid` = UUIDv5(DID_NAMESPACE, root_did_string) — a DETERMINISTIC identity
 *   key derived from the real DID, so any node independently computing the same
 *   identity arrives at the same UUID. It is the single cross-node identity
 *   anchor (referenced by did_documents.identity_uuid, keys.identity_uuid, etc.).
 *   Callers may pass an explicit `uuid` (e.g. replication carrying the creator's
 *   key verbatim); otherwise it is derived deterministically from `realDid`.
 * - `did`  = the actual root DID string, resolved via a JOIN with did_documents
 *   (is_primary = 1). This is the human-facing DID, NOT the identity key.
 */

import type { DataSource } from '../data-source.js';
import { didToUuid } from '../uuid-helpers.js';

export type IdentityRole = 'vta' | 'vtc' | 'vtn';
export type SubjectKind = 'human' | 'ai_agent' | 'object' | 'organization';
export type Custody = 'local' | 'remote';

export interface Identity {
  id: number;
  did: string | null;      // the real DID string (resolved from did_documents, primary)
  uuid: string;            // UUIDv5 (deterministic identity key)
  role: IdentityRole;
  subjectKind: SubjectKind | null;
  custody: Custody;
  name: string | null;
  metadata: string | null;
  peerId: string | null;
  recordedByNode: string | null;
  replicatedAt: number | null;
  createdAt: number | null;
  updatedAt: number | null;
}

export interface CreateIdentityInput {
  /** Real DID string (stored in did_documents, not on the identity row). */
  realDid: string;
  /** Optional stable identity key — generated if not provided (replication carries it verbatim). */
  uuid?: string;
  role: IdentityRole;
  subjectKind?: SubjectKind;
  custody?: Custody;
  name?: string;
  metadata?: string;
  peerId?: string;
  recordedByNode?: string;
  replicatedAt?: number;
}

interface IdentityRow {
  id: number;
  did: string | null;
  uuid: string;
  role: IdentityRole;
  subject_kind: SubjectKind | null;
  custody: Custody;
  name: string | null;
  metadata: string | null;
  peer_id: string | null;
  recorded_by_node: string | null;
  replicated_at: number | null;
  created_at: number | null;
  updated_at: number | null;
}

function rowToIdentity(row: IdentityRow): Identity {
  return {
    id: row.id,
    did: row.did,
    uuid: row.uuid,
    role: row.role,
    subjectKind: row.subject_kind,
    custody: row.custody,
    name: row.name,
    metadata: row.metadata,
    peerId: row.peer_id,
    recordedByNode: row.recorded_by_node,
    replicatedAt: row.replicated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Shared SELECT that resolves the real DID via the primary did_document. */
const IDENTITY_SELECT = `SELECT i.*, d.did AS did
  FROM identities i
  LEFT JOIN did_documents d ON d.identity_id = i.id AND d.is_primary = 1`;

/** Create a new identity row. Returns the new row's id. */
export async function create(db: DataSource, input: CreateIdentityInput): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const identityUuid = input.uuid ?? didToUuid(input.realDid);

  const result = await db.run(
    `INSERT INTO identities (uuid, role, subject_kind, custody, name, metadata, peer_id, recorded_by_node, replicated_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    identityUuid,
    input.role,
    input.subjectKind ?? null,
    input.custody ?? 'remote',
    input.name ?? null,
    input.metadata ?? null,
    input.peerId ?? null,
    input.recordedByNode ?? null,
    input.replicatedAt ?? null,
    now,
    now,
  );
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<Identity | null> {
  const row = await db.get<IdentityRow>(`${IDENTITY_SELECT} WHERE i.id = ?`, id);
  return row ? rowToIdentity(row) : null;
}

export async function findByUuid(db: DataSource, uuid: string): Promise<Identity | null> {
  const row = await db.get<IdentityRow>(`${IDENTITY_SELECT} WHERE i.uuid = ?`, uuid);
  return row ? rowToIdentity(row) : null;
}

/** Find an identity by its real DID string (joins did_documents). */
export async function findByRealDid(db: DataSource, realDid: string): Promise<Identity | null> {
  const row = await db.get<IdentityRow>(`
    SELECT i.*, d.did AS did
    FROM identities i
    JOIN did_documents d ON d.identity_id = i.id
    WHERE d.did = ?
  `, realDid);
  return row ? rowToIdentity(row) : null;
}

export async function findByPeerId(db: DataSource, peerId: string): Promise<Identity | null> {
  const row = await db.get<IdentityRow>(`${IDENTITY_SELECT} WHERE i.peer_id = ?`, peerId);
  return row ? rowToIdentity(row) : null;
}

export async function findByRole(db: DataSource, role: IdentityRole): Promise<Identity[]> {
  const rows = await db.all<IdentityRow>(`${IDENTITY_SELECT} WHERE i.role = ? ORDER BY i.id`, role);
  return rows.map(rowToIdentity);
}

/** List identities by both role and subject_kind, excluding TSP-bridge fakes (no peerId). */
export async function findByRoleAndSubjectKind(
  db: DataSource,
  role: IdentityRole,
  subjectKind: SubjectKind,
): Promise<Identity[]> {
  const rows = await db.all<IdentityRow>(
    `${IDENTITY_SELECT} WHERE i.role = ? AND i.subject_kind = ? AND i.peer_id IS NOT NULL ORDER BY i.id`,
    role,
    subjectKind,
  );
  return rows.map(rowToIdentity);
}

export async function findByCustody(db: DataSource, custody: Custody): Promise<Identity[]> {
  const rows = await db.all<IdentityRow>(`${IDENTITY_SELECT} WHERE i.custody = ? ORDER BY i.id`, custody);
  return rows.map(rowToIdentity);
}

export interface ListFilters {
  role?: IdentityRole;
  custody?: Custody;
}

export async function list(db: DataSource, filters: ListFilters = {}): Promise<Identity[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.role) {
    clauses.push('i.role = ?');
    params.push(filters.role);
  }
  if (filters.custody) {
    clauses.push('i.custody = ?');
    params.push(filters.custody);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<IdentityRow>(`${IDENTITY_SELECT} ${where} ORDER BY i.id`, ...params);
  return rows.map(rowToIdentity);
}

/**
 * Upsert from a pubsub replication event. Uses uuid as dedup key.
 * If row already exists, updates name/metadata/peer_id/updated_at/replicated_at.
 * Does NOT change role or custody (immutable after creation).
 */
export async function upsertFromReplication(
  db: DataSource,
  input: CreateIdentityInput & { recordedByNode: string; replicatedAt: number },
): Promise<number> {
  // Dedup by the carried uuid (the creator's identity key), then by the
  // deterministic UUIDv5 of the real DID, then by the real DID (via
  // did_documents) when the identity row exists but has no primary doc yet.
  // The deterministic key is the authoritative cross-node identity anchor, so
  // it is the reliable dedup key even before a did_documents row is written.
  let existing = input.uuid ? await findByUuid(db, input.uuid) : null;
  if (!existing) existing = await findByUuid(db, didToUuid(input.realDid));
  if (!existing) existing = await findByRealDid(db, input.realDid);
  const identityUuid = existing?.uuid ?? input.uuid ?? didToUuid(input.realDid);

  if (existing) {
    const now = Math.floor(Date.now() / 1000);
    await db.run(`
      UPDATE identities SET
        name = COALESCE(?, name),
        metadata = COALESCE(?, metadata),
        peer_id = COALESCE(?, peer_id),
        replicated_at = ?,
        updated_at = ?
      WHERE uuid = ?
    `,
      input.name ?? null,
      input.metadata ?? null,
      input.peerId ?? null,
      input.replicatedAt,
      now,
      identityUuid,
    );
    return existing.id;
  }

  return create(db, input);
}
