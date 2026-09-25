/**
 * Repository: grants table.
 *
 * Authorization fast path — "does X currently hold permission Y in scope
 * Z", the cheap, indexed check.
 */

import type { DataSource } from '../data-source.js';

export interface GrantRow {
  id: number;
  granteeIdentityId: number;
  scopeIdentityId: number | null;
  permission: string;
  sourceCredentialId: number | null;
  sourceDelegationId: number | null;
  grantedAt: number | null;
  revokedAt: number | null;
}

export interface CreateGrantInput {
  granteeIdentityId: number;
  scopeIdentityId?: number;
  permission: string;
  sourceCredentialId?: number;
  sourceDelegationId?: number;
}

interface RawRow {
  id: number;
  grantee_identity_id: number;
  scope_identity_id: number | null;
  permission: string;
  source_credential_id: number | null;
  source_delegation_id: number | null;
  granted_at: number | null;
  revoked_at: number | null;
}

function rowToGrant(row: RawRow): GrantRow {
  return {
    id: row.id,
    granteeIdentityId: row.grantee_identity_id,
    scopeIdentityId: row.scope_identity_id,
    permission: row.permission,
    sourceCredentialId: row.source_credential_id,
    sourceDelegationId: row.source_delegation_id,
    grantedAt: row.granted_at,
    revokedAt: row.revoked_at,
  };
}

export async function create(db: DataSource, input: CreateGrantInput): Promise<number> {
  const result = await db.run(
    `INSERT INTO grants (grantee_identity_id, scope_identity_id, permission, source_credential_id, source_delegation_id, granted_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    input.granteeIdentityId,
    input.scopeIdentityId ?? null,
    input.permission,
    input.sourceCredentialId ?? null,
    input.sourceDelegationId ?? null,
    Math.floor(Date.now() / 1000),
  );
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<GrantRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM grants WHERE id = ?', id);
  return row ? rowToGrant(row) : null;
}

export interface ListFilters {
  granteeId?: number;
  scopeId?: number;
  permission?: string;
}

export async function list(db: DataSource, filters: ListFilters = {}): Promise<GrantRow[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.granteeId !== undefined) { clauses.push('grantee_identity_id = ?'); params.push(filters.granteeId); }
  if (filters.scopeId !== undefined) { clauses.push('scope_identity_id = ?'); params.push(filters.scopeId); }
  if (filters.permission) { clauses.push('permission = ?'); params.push(filters.permission); }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<RawRow>(`SELECT * FROM grants ${where} ORDER BY id`, ...params);
  return rows.map(rowToGrant);
}

export async function check(
  db: DataSource,
  granteeId: number,
  permission: string,
  scopeId?: number,
): Promise<GrantRow | null> {
  const clauses = ['grantee_identity_id = ?', 'permission = ?', 'revoked_at IS NULL'];
  const params: unknown[] = [granteeId, permission];

  if (scopeId !== undefined) {
    clauses.push('(scope_identity_id = ? OR scope_identity_id IS NULL)');
    params.push(scopeId);
  }

  const row = await db.get<RawRow>(
    `SELECT * FROM grants WHERE ${clauses.join(' AND ')} ORDER BY id LIMIT 1`,
    ...params,
  );
  return row ? rowToGrant(row) : null;
}

export async function revoke(db: DataSource, id: number): Promise<void> {
  await db.run('UPDATE grants SET revoked_at = ? WHERE id = ?', Math.floor(Date.now() / 1000), id);
}