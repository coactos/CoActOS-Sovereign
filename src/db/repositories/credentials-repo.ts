/**
 * Repository: credentials table.
 *
 * The VC layer — vmc/vec/vrc/custom_endorsement mirror OpenVTC's four VC
 * types for interop; 'delegation' is a fifth, FPN-specific extension.
 */

import type { DataSource } from '../data-source.js';
import { generateUuid } from '../uuid-helpers.js';

export type VcType = 'vmc' | 'vec' | 'vrc' | 'custom_endorsement' | 'delegation';
export type CredentialStatus = 'pending_signatures' | 'issued' | 'revoked' | 'expired';

export interface CredentialRow {
  id: number;
  vcType: VcType;
  issuerIdentityId: number;
  issuerIdentityUuid: string;
  subjectIdentityId: number;
  subjectIdentityUuid: string;
  w3cVcJson: string | null;
  claim: string | null;
  status: CredentialStatus;
  thresholdRequired: number | null;
  validFrom: number;
  validUntil: number | null;
  statusListId: number | null;
  statusListIndex: number | null;
  supersededBy: number | null;
  credentialDigest: string | null;
  uuid: string;
  recordedByNode: string | null;
  replicatedAt: number | null;
  createdAt: number | null;
}

export interface CreateCredentialInput {
  vcType: VcType;
  issuerIdentityId: number;
  issuerIdentityUuid: string;
  subjectIdentityId: number;
  subjectIdentityUuid: string;
  w3cVcJson?: string;
  claim?: string;
  status?: CredentialStatus;
  thresholdRequired?: number;
  validFrom: number;
  validUntil?: number;
  credentialDigest?: string;
  recordedByNode?: string;
  replicatedAt?: number;
}

interface RawRow {
  id: number;
  vc_type: VcType;
  issuer_identity_id: number;
  issuer_identity_uuid: string;
  subject_identity_id: number;
  subject_identity_uuid: string;
  w3c_vc_json: string | null;
  claim: string | null;
  status: CredentialStatus;
  threshold_required: number | null;
  valid_from: number;
  valid_until: number | null;
  status_list_id: number | null;
  status_list_index: number | null;
  superseded_by: number | null;
  credential_digest: string | null;
  uuid: string;
  recorded_by_node: string | null;
  replicated_at: number | null;
  created_at: number | null;
}

function rowToCredential(row: RawRow): CredentialRow {
  return {
    id: row.id, vcType: row.vc_type, issuerIdentityId: row.issuer_identity_id,
    issuerIdentityUuid: row.issuer_identity_uuid, subjectIdentityId: row.subject_identity_id,
    subjectIdentityUuid: row.subject_identity_uuid, w3cVcJson: row.w3c_vc_json,
    claim: row.claim, status: row.status, thresholdRequired: row.threshold_required,
    validFrom: row.valid_from, validUntil: row.valid_until, statusListId: row.status_list_id,
    statusListIndex: row.status_list_index, supersededBy: row.superseded_by,
    credentialDigest: row.credential_digest, uuid: row.uuid,
    recordedByNode: row.recorded_by_node, replicatedAt: row.replicated_at,
    createdAt: row.created_at,
  };
}

export async function create(db: DataSource, input: CreateCredentialInput): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const rowUuid = generateUuid();
  const result = await db.run(
    `INSERT INTO credentials
      (vc_type, issuer_identity_id, issuer_identity_uuid, subject_identity_id, subject_identity_uuid,
       w3c_vc_json, claim, status, threshold_required, valid_from, valid_until,
       uuid, credential_digest, recorded_by_node, replicated_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.vcType, input.issuerIdentityId, input.issuerIdentityUuid,
    input.subjectIdentityId, input.subjectIdentityUuid,
    input.w3cVcJson ?? null, input.claim ?? null,
    input.status ?? 'issued', input.thresholdRequired ?? null,
    input.validFrom, input.validUntil ?? null, rowUuid,
    input.credentialDigest ?? null, input.recordedByNode ?? null,
    input.replicatedAt ?? null, now,
  );
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<CredentialRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM credentials WHERE id = ?', id);
  return row ? rowToCredential(row) : null;
}

export async function findByUuid(db: DataSource, uuid: string): Promise<CredentialRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM credentials WHERE uuid = ?', uuid);
  return row ? rowToCredential(row) : null;
}

export async function findByDigest(db: DataSource, digest: string): Promise<CredentialRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM credentials WHERE credential_digest = ?', digest);
  return row ? rowToCredential(row) : null;
}

export async function list(db: DataSource, filters: { subjectId?: number; issuerId?: number; vcType?: VcType } = {}): Promise<CredentialRow[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.subjectId !== undefined) { clauses.push('subject_identity_id = ?'); params.push(filters.subjectId); }
  if (filters.issuerId !== undefined) { clauses.push('issuer_identity_id = ?'); params.push(filters.issuerId); }
  if (filters.vcType) { clauses.push('vc_type = ?'); params.push(filters.vcType); }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<RawRow>(`SELECT * FROM credentials ${where} ORDER BY id`, ...params);
  return rows.map(rowToCredential);
}

export async function updateStatus(db: DataSource, id: number, status: CredentialStatus): Promise<void> {
  await db.run('UPDATE credentials SET status = ? WHERE id = ?', status, id);
}

export async function setStatusListSlot(db: DataSource, id: number, statusListId: number, statusListIndex: number): Promise<void> {
  await db.run('UPDATE credentials SET status_list_id = ?, status_list_index = ? WHERE id = ?', statusListId, statusListIndex, id);
}

export async function setSupersededBy(db: DataSource, id: number, supersededById: number): Promise<void> {
  await db.run('UPDATE credentials SET superseded_by = ? WHERE id = ?', supersededById, id);
}

export async function upsertFromReplication(
  db: DataSource,
  input: CreateCredentialInput & { recordedByNode: string; replicatedAt: number },
): Promise<number> {
  if (input.credentialDigest) {
    const existing = await findByDigest(db, input.credentialDigest);
    if (existing) {
      await db.run('UPDATE credentials SET status = ?, replicated_at = ? WHERE id = ?', input.status ?? 'issued', input.replicatedAt, existing.id);
      return existing.id;
    }
  }
  return create(db, input);
}