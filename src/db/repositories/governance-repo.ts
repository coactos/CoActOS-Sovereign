/**
 * Repository: governance table.
 *
 * Governance parameters per VTC/VTN. admin_threshold_m/n back the M-of-N
 * signature model seen in the mockup's VRC issuance flow.
 */

import type { DataSource } from '../data-source.js';
import { generateUuid } from '../uuid-helpers.js';

export interface GovernanceRow {
  id: number;
  communityIdentityId: number;
  communityIdentityUuid: string;
  adminThresholdM: number | null;
  adminThresholdN: number | null;
  policyRules: string | null;
  parentCommunityId: number | null;
  parentCommunityUuid: string | null;
  adminDidDocumentIds: string | null;
  uuid: string;
  recordedByNode: string | null;
  replicatedAt: number | null;
  updatedAt: number | null;
}

export interface CreateGovernanceInput {
  communityIdentityId: number;
  communityIdentityUuid: string;
  adminThresholdM?: number;
  adminThresholdN?: number;
  policyRules?: string;
  parentCommunityId?: number;
  parentCommunityUuid?: string;
  adminDidDocumentIds?: string;
  recordedByNode?: string;
  replicatedAt?: number;
}

export interface UpdateGovernanceInput {
  adminThresholdM?: number;
  adminThresholdN?: number;
  policyRules?: string;
  parentCommunityId?: number;
  parentCommunityUuid?: string;
  adminDidDocumentIds?: string;
}

interface RawRow {
  id: number;
  community_identity_id: number;
  community_identity_uuid: string;
  admin_threshold_m: number | null;
  admin_threshold_n: number | null;
  policy_rules: string | null;
  parent_community_id: number | null;
  parent_community_uuid: string | null;
  admin_did_document_ids: string | null;
  uuid: string;
  recorded_by_node: string | null;
  replicated_at: number | null;
  updated_at: number | null;
}

function rowToGovernance(row: RawRow): GovernanceRow {
  return {
    id: row.id,
    communityIdentityId: row.community_identity_id,
    communityIdentityUuid: row.community_identity_uuid,
    adminThresholdM: row.admin_threshold_m,
    adminThresholdN: row.admin_threshold_n,
    policyRules: row.policy_rules,
    parentCommunityId: row.parent_community_id,
    parentCommunityUuid: row.parent_community_uuid,
    adminDidDocumentIds: row.admin_did_document_ids,
    uuid: row.uuid,
    recordedByNode: row.recorded_by_node,
    replicatedAt: row.replicated_at,
    updatedAt: row.updated_at,
  };
}

export async function create(db: DataSource, input: CreateGovernanceInput): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const rowUuid = generateUuid();
  const result = await db.run(
    `INSERT INTO governance
      (community_identity_id, community_identity_uuid, admin_threshold_m, admin_threshold_n,
       policy_rules, parent_community_id, parent_community_uuid, admin_did_document_ids,
       uuid, recorded_by_node, replicated_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.communityIdentityId,
    input.communityIdentityUuid,
    input.adminThresholdM ?? null,
    input.adminThresholdN ?? null,
    input.policyRules ?? null,
    input.parentCommunityId ?? null,
    input.parentCommunityUuid ?? null,
    input.adminDidDocumentIds ?? null,
    rowUuid,
    input.recordedByNode ?? null,
    input.replicatedAt ?? null,
    now,
  );
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<GovernanceRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM governance WHERE id = ?', id);
  return row ? rowToGovernance(row) : null;
}

export async function findByUuid(db: DataSource, uuid: string): Promise<GovernanceRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM governance WHERE uuid = ?', uuid);
  return row ? rowToGovernance(row) : null;
}

export async function findForCommunity(
  db: DataSource,
  communityIdentityId: number,
): Promise<GovernanceRow | null> {
  const row = await db.get<RawRow>(
    'SELECT * FROM governance WHERE community_identity_id = ?',
    communityIdentityId,
  );
  return row ? rowToGovernance(row) : null;
}

export async function update(
  db: DataSource,
  communityIdentityId: number,
  input: UpdateGovernanceInput,
): Promise<GovernanceRow | null> {
  const existing = await findForCommunity(db, communityIdentityId);
  if (!existing) return null;

  await db.run(
    `UPDATE governance
       SET admin_threshold_m = ?,
           admin_threshold_n = ?,
           policy_rules = ?,
           parent_community_id = ?,
           parent_community_uuid = ?,
           admin_did_document_ids = ?,
           updated_at = ?
     WHERE community_identity_id = ?`,
    input.adminThresholdM !== undefined ? input.adminThresholdM : existing.adminThresholdM,
    input.adminThresholdN !== undefined ? input.adminThresholdN : existing.adminThresholdN,
    input.policyRules !== undefined ? input.policyRules : existing.policyRules,
    input.parentCommunityId !== undefined ? input.parentCommunityId : existing.parentCommunityId,
    input.parentCommunityUuid !== undefined ? input.parentCommunityUuid : existing.parentCommunityUuid,
    input.adminDidDocumentIds !== undefined ? input.adminDidDocumentIds : existing.adminDidDocumentIds,
    Math.floor(Date.now() / 1000),
    communityIdentityId,
  );

  return findForCommunity(db, communityIdentityId);
}

export async function findOrCreateForCommunity(
  db: DataSource,
  communityIdentityId: number,
): Promise<GovernanceRow> {
  const existing = await findForCommunity(db, communityIdentityId);
  if (existing) return existing;
  const id = await create(db, { communityIdentityId, communityIdentityUuid: '' });
  return (await findById(db, id))!;
}