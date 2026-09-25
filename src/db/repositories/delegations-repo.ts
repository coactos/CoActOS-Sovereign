/**
 * Repository: delegations table.
 *
 * Accountability/custody links for non-human subjects.
 */

import type { DataSource } from '../data-source.js';
import { generateUuid } from '../uuid-helpers.js';

export type DelegationRelationshipType = 'operates' | 'owns' | 'represents' | 'employs';

export interface DelegationRow {
  id: number;
  principalIdentityId: number;
  principalIdentityUuid: string;
  dependentIdentityId: number;
  dependentIdentityUuid: string;
  relationshipType: DelegationRelationshipType;
  scope: string | null;
  credentialId: number | null;
  credentialUuid: string | null;
  grantedAt: number | null;
  expiresAt: number | null;
  revokedAt: number | null;
  uuid: string;
  recordedByNode: string | null;
  replicatedAt: number | null;
}

export interface CreateDelegationInput {
  principalIdentityId: number;
  principalIdentityUuid: string;
  dependentIdentityId: number;
  dependentIdentityUuid: string;
  relationshipType: DelegationRelationshipType;
  scope?: string;
  credentialId?: number;
  credentialUuid?: string;
  expiresAt?: number;
  recordedByNode?: string;
  replicatedAt?: number;
}

interface RawRow {
  id: number;
  principal_identity_id: number;
  principal_identity_uuid: string;
  dependent_identity_id: number;
  dependent_identity_uuid: string;
  relationship_type: DelegationRelationshipType;
  scope: string | null;
  credential_id: number | null;
  credential_uuid: string | null;
  granted_at: number | null;
  expires_at: number | null;
  revoked_at: number | null;
  uuid: string;
  recorded_by_node: string | null;
  replicated_at: number | null;
}

function rowToDelegation(row: RawRow): DelegationRow {
  return {
    id: row.id,
    principalIdentityId: row.principal_identity_id,
    principalIdentityUuid: row.principal_identity_uuid,
    dependentIdentityId: row.dependent_identity_id,
    dependentIdentityUuid: row.dependent_identity_uuid,
    relationshipType: row.relationship_type,
    scope: row.scope,
    credentialId: row.credential_id,
    credentialUuid: row.credential_uuid,
    grantedAt: row.granted_at,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    uuid: row.uuid,
    recordedByNode: row.recorded_by_node,
    replicatedAt: row.replicated_at,
  };
}

export async function create(db: DataSource, input: CreateDelegationInput): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const rowUuid = generateUuid();
  const result = await db.run(
    `INSERT INTO delegations
      (principal_identity_id, principal_identity_uuid, dependent_identity_id, dependent_identity_uuid,
       relationship_type, scope, credential_id, credential_uuid,
       granted_at, expires_at, uuid, recorded_by_node, replicated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.principalIdentityId,
    input.principalIdentityUuid,
    input.dependentIdentityId,
    input.dependentIdentityUuid,
    input.relationshipType,
    input.scope ?? null,
    input.credentialId ?? null,
    input.credentialUuid ?? null,
    now,
    input.expiresAt ?? null,
    rowUuid,
    input.recordedByNode ?? null,
    input.replicatedAt ?? null,
  );
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<DelegationRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM delegations WHERE id = ?', id);
  return row ? rowToDelegation(row) : null;
}

export async function findByUuid(db: DataSource, uuid: string): Promise<DelegationRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM delegations WHERE uuid = ?', uuid);
  return row ? rowToDelegation(row) : null;
}

export interface ListFilters {
  principalId?: number;
  dependentId?: number;
}

export async function list(db: DataSource, filters: ListFilters = {}): Promise<DelegationRow[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.principalId !== undefined) {
    clauses.push('principal_identity_id = ?');
    params.push(filters.principalId);
  }
  if (filters.dependentId !== undefined) {
    clauses.push('dependent_identity_id = ?');
    params.push(filters.dependentId);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<RawRow>(`SELECT * FROM delegations ${where} ORDER BY id`, ...params);
  return rows.map(rowToDelegation);
}

export async function revoke(db: DataSource, id: number): Promise<void> {
  await db.run('UPDATE delegations SET revoked_at = ? WHERE id = ?', Math.floor(Date.now() / 1000), id);
}