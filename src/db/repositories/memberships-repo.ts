/**
 * Repository: memberships table.
 *
 * VTA -> VTC, VTC -> VTN. Entity-level membership, DID-level credentials:
 * membership is about an entity joining a community (entity-level), but the
 * VRC/VMC backing it is signed by specific DIDs (DID-level) — the row here
 * points at the backing credential via `membership_credential_id` rather
 * than storing raw credential JSON inline.
 */

import type { DataSource } from '../data-source.js';
import { generateUuid } from '../uuid-helpers.js';

export type MembershipRole = 'member' | 'admin' | 'founding_admin' | 'moderator' | 'issuer' | (string & {});
export type MembershipStatus = 'pending' | 'active' | 'revoked';

export interface MembershipRow {
  id: number;
  memberIdentityId: number;
  memberIdentityUuid: string;
  communityIdentityId: number;
  communityIdentityUuid: string;
  role: MembershipRole;
  status: MembershipStatus;
  membershipCredentialId: number | null;
  membershipCredentialUuid: string | null;
  personhoodAsserted: boolean;
  personhoodAssertedAt: number | null;
  uuid: string;
  recordedByNode: string | null;
  replicatedAt: number | null;
  issuedAt: number | null;
  revokedAt: number | null;
}

export interface CreateMembershipInput {
  memberIdentityId: number;
  memberIdentityUuid: string;
  communityIdentityId: number;
  communityIdentityUuid: string;
  role?: MembershipRole;
  status?: MembershipStatus;
  recordedByNode?: string;
}

interface RawRow {
  id: number;
  member_identity_id: number;
  member_identity_uuid: string;
  community_identity_id: number;
  community_identity_uuid: string;
  role: MembershipRole;
  status: MembershipStatus;
  membership_credential_id: number | null;
  membership_credential_uuid: string | null;
  personhood_asserted: number;
  personhood_asserted_at: number | null;
  uuid: string;
  recorded_by_node: string | null;
  replicated_at: number | null;
  issued_at: number | null;
  revoked_at: number | null;
}

function rowToMembership(row: RawRow): MembershipRow {
  return {
    id: row.id,
    memberIdentityId: row.member_identity_id,
    memberIdentityUuid: row.member_identity_uuid,
    communityIdentityId: row.community_identity_id,
    communityIdentityUuid: row.community_identity_uuid,
    role: row.role,
    status: row.status,
    membershipCredentialId: row.membership_credential_id,
    membershipCredentialUuid: row.membership_credential_uuid,
    personhoodAsserted: row.personhood_asserted === 1,
    personhoodAssertedAt: row.personhood_asserted_at,
    uuid: row.uuid,
    recordedByNode: row.recorded_by_node,
    replicatedAt: row.replicated_at,
    issuedAt: row.issued_at,
    revokedAt: row.revoked_at,
  };
}

export async function create(db: DataSource, input: CreateMembershipInput): Promise<number> {
  const rowUuid = generateUuid();
  const result = await db.run(
    `INSERT INTO memberships (member_identity_id, member_identity_uuid, community_identity_id, community_identity_uuid, role, status, uuid, recorded_by_node, issued_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.memberIdentityId,
    input.memberIdentityUuid,
    input.communityIdentityId,
    input.communityIdentityUuid,
    input.role ?? 'member',
    input.status ?? 'pending',
    rowUuid,
    input.recordedByNode ?? null,
    input.status === 'active' ? Math.floor(Date.now() / 1000) : null,
  );
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<MembershipRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM memberships WHERE id = ?', id);
  return row ? rowToMembership(row) : null;
}

export async function findByPair(
  db: DataSource,
  memberIdentityId: number,
  communityIdentityId: number,
): Promise<MembershipRow | null> {
  const row = await db.get<RawRow>(
    'SELECT * FROM memberships WHERE member_identity_id = ? AND community_identity_id = ?',
    memberIdentityId, communityIdentityId,
  );
  return row ? rowToMembership(row) : null;
}

export interface ListFilters {
  memberIdentityId?: number;
  communityIdentityId?: number;
  status?: MembershipStatus;
}

export async function list(db: DataSource, filters: ListFilters = {}): Promise<MembershipRow[]> {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.memberIdentityId !== undefined) {
    clauses.push('member_identity_id = ?');
    params.push(filters.memberIdentityId);
  }
  if (filters.communityIdentityId !== undefined) {
    clauses.push('community_identity_id = ?');
    params.push(filters.communityIdentityId);
  }
  if (filters.status) {
    clauses.push('status = ?');
    params.push(filters.status);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<RawRow>(`SELECT * FROM memberships ${where} ORDER BY id`, ...params);
  return rows.map(rowToMembership);
}

export function findForCommunity(db: DataSource, communityIdentityId: number): Promise<MembershipRow[]> {
  return list(db, { communityIdentityId });
}

export function findForMember(db: DataSource, memberIdentityId: number): Promise<MembershipRow[]> {
  return list(db, { memberIdentityId });
}

/** Find memberships by member UUID (canonical distributed identifier). */
export async function findForMemberByUuid(db: DataSource, memberUuid: string): Promise<MembershipRow[]> {
  const rows = await db.all<RawRow>(
    'SELECT * FROM memberships WHERE member_identity_uuid = ? ORDER BY id',
    memberUuid,
  );
  return rows.map(rowToMembership);
}

export async function approve(
  db: DataSource,
  id: number,
  membershipCredentialId: number | null,
): Promise<void> {
  await db.run(
    `UPDATE memberships SET status = 'active', membership_credential_id = ?, issued_at = ? WHERE id = ?`,
    membershipCredentialId, Math.floor(Date.now() / 1000), id,
  );
}

export async function revoke(db: DataSource, id: number): Promise<void> {
  await db.run(`UPDATE memberships SET status = 'revoked', revoked_at = ? WHERE id = ?`,
    Math.floor(Date.now() / 1000), id,
  );
}

export async function setPersonhoodAsserted(db: DataSource, id: number, asserted: boolean): Promise<void> {
  await db.run('UPDATE memberships SET personhood_asserted = ?, personhood_asserted_at = ? WHERE id = ?',
    asserted ? 1 : 0,
    asserted ? Math.floor(Date.now() / 1000) : null,
    id,
  );
}