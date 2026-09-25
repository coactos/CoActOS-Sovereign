/**
 * Repository: status_lists + status_list_flips tables.
 *
 * Bitstring Status List mechanics (OpenVTC-compatible).
 */

import type { DataSource } from '../data-source.js';
import { generateUuid } from '../uuid-helpers.js';

export type StatusListPurpose = 'revocation' | 'suspension';

export interface StatusListRow {
  id: number;
  communityIdentityId: number;
  communityIdentityUuid: string;
  purpose: StatusListPurpose;
  publicUrl: string | null;
  nextFreeIndex: number;
  uuid: string;
  recordedByNode: string | null;
  replicatedAt: number | null;
}

export interface CreateStatusListInput {
  communityIdentityId: number;
  communityIdentityUuid: string;
  purpose: StatusListPurpose;
  publicUrl?: string;
  recordedByNode?: string;
}

interface RawStatusListRow {
  id: number;
  community_identity_id: number; community_identity_uuid: string;
  purpose: StatusListPurpose; public_url: string | null;
  next_free_index: number; uuid: string;
  recorded_by_node: string | null; replicated_at: number | null;
}

function rowToStatusList(row: RawStatusListRow): StatusListRow {
  return { id: row.id, communityIdentityId: row.community_identity_id, communityIdentityUuid: row.community_identity_uuid, purpose: row.purpose, publicUrl: row.public_url, nextFreeIndex: row.next_free_index, uuid: row.uuid, recordedByNode: row.recorded_by_node, replicatedAt: row.replicated_at };
}

export async function create(db: DataSource, input: CreateStatusListInput): Promise<number> {
  const rowUuid = generateUuid();
  const result = await db.run(`INSERT INTO status_lists (community_identity_id, community_identity_uuid, purpose, public_url, uuid, recorded_by_node) VALUES (?, ?, ?, ?, ?, ?)`,
    input.communityIdentityId, input.communityIdentityUuid, input.purpose, input.publicUrl ?? null, rowUuid, input.recordedByNode ?? null);
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<StatusListRow | null> {
  const row = await db.get<RawStatusListRow>('SELECT * FROM status_lists WHERE id = ?', id);
  return row ? rowToStatusList(row) : null;
}

export async function findForCommunity(db: DataSource, communityIdentityId: number, purpose: StatusListPurpose): Promise<StatusListRow | null> {
  const row = await db.get<RawStatusListRow>('SELECT * FROM status_lists WHERE community_identity_id = ? AND purpose = ?', communityIdentityId, purpose);
  return row ? rowToStatusList(row) : null;
}

export async function allocateNextIndex(db: DataSource, id: number): Promise<number> {
  const row = await db.get<{ next_free_index: number }>('SELECT next_free_index FROM status_lists WHERE id = ?', id);
  if (!row) throw new Error(`status_list ${id} not found`);
  const claimed = row.next_free_index;
  await db.run('UPDATE status_lists SET next_free_index = next_free_index + 1 WHERE id = ?', id);
  return claimed;
}

// ── status_list_flips ────────────────────────────────────────────────────

export interface StatusListFlipRow { id: number; statusListId: number; statusListUuid: string; slotIndex: number; value: number; flippedAt: number | null; reason: string | null; uuid: string; recordedByNode: string | null; replicatedAt: number | null; }
export interface CreateFlipInput { statusListId: number; statusListUuid: string; slotIndex: number; value: number; reason?: string; recordedByNode?: string; }

export async function flip(db: DataSource, input: CreateFlipInput): Promise<number> {
  const rowUuid = generateUuid();
  const result = await db.run(`INSERT INTO status_list_flips (status_list_id, status_list_uuid, slot_index, value, flipped_at, reason, uuid, recorded_by_node) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    input.statusListId, input.statusListUuid, input.slotIndex, input.value, Math.floor(Date.now() / 1000), input.reason ?? null, rowUuid, input.recordedByNode ?? null);
  return Number(result.lastInsertRowid);
}

export async function findFlipsForList(db: DataSource, statusListId: number): Promise<StatusListFlipRow[]> {
  const rows = await db.all<any>('SELECT * FROM status_list_flips WHERE status_list_id = ? ORDER BY id', statusListId);
  return rows.map((r: any) => ({ id: r.id, statusListId: r.status_list_id, statusListUuid: r.status_list_uuid, slotIndex: r.slot_index, value: r.value, flippedAt: r.flipped_at, reason: r.reason, uuid: r.uuid, recordedByNode: r.recorded_by_node, replicatedAt: r.replicated_at }));
}

export async function getBitstring(db: DataSource, statusListId: number): Promise<Record<number, number>> {
  const flips = await findFlipsForList(db, statusListId);
  const bits: Record<number, number> = {};
  for (const f of flips) bits[f.slotIndex] = f.value;
  return bits;
}