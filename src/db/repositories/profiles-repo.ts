/**
 * Repository: profiles table.
 *
 * Display-layer personas an identity can present (Scenario 3 — "Manage
 * Multiple Profiles"). See mockup/vta-profiles.html and
 * mockup/data-schema-notes.md.
 */

import type { DataSource } from '../data-source.js';
import { generateUuid } from '../uuid-helpers.js';

export type ProfileVisibility = 'private' | 'selective' | 'public';

export interface ProfileRow {
  id: number;
  identityId: number;
  identityUuid: string;
  label: string;
  purpose: string | null;
  visibility: ProfileVisibility;
  isDefault: boolean;
  uuid: string;
  recordedByNode: string | null;
  replicatedAt: number | null;
  createdAt: number | null;
  updatedAt: number | null;
}

export interface CreateProfileInput {
  identityId: number;
  identityUuid: string;
  label: string;
  purpose?: string;
  visibility?: ProfileVisibility;
  isDefault?: boolean;
  recordedByNode?: string;
}

interface RawRow {
  id: number;
  identity_id: number;
  identity_uuid: string;
  label: string;
  purpose: string | null;
  visibility: ProfileVisibility;
  is_default: number;
  uuid: string;
  recorded_by_node: string | null;
  replicated_at: number | null;
  created_at: number | null;
  updated_at: number | null;
}

function rowToProfile(row: RawRow): ProfileRow {
  return {
    id: row.id,
    identityId: row.identity_id,
    identityUuid: row.identity_uuid,
    label: row.label,
    purpose: row.purpose,
    visibility: row.visibility,
    isDefault: row.is_default === 1,
    uuid: row.uuid,
    recordedByNode: row.recorded_by_node,
    replicatedAt: row.replicated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Create a new profile row. If isDefault, unsets any prior default for the identity. Returns the new row's id. */
export async function create(db: DataSource, input: CreateProfileInput): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const rowUuid = generateUuid();

  if (input.isDefault) {
    await db.run('UPDATE profiles SET is_default = 0 WHERE identity_id = ?', input.identityId);
  }

  const result = await db.run(
    `INSERT INTO profiles (identity_id, identity_uuid, label, purpose, visibility, is_default, uuid, recorded_by_node, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.identityId,
    input.identityUuid,
    input.label,
    input.purpose ?? null,
    input.visibility ?? 'private',
    input.isDefault ? 1 : 0,
    rowUuid,
    input.recordedByNode ?? null,
    now,
    now,
  );
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<ProfileRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM profiles WHERE id = ?', id);
  return row ? rowToProfile(row) : null;
}

export async function findForIdentity(db: DataSource, identityId: number): Promise<ProfileRow[]> {
  const rows = await db.all<RawRow>(
    'SELECT * FROM profiles WHERE identity_id = ? ORDER BY is_default DESC, id',
    identityId,
  );
  return rows.map(rowToProfile);
}

export async function findDefaultForIdentity(db: DataSource, identityId: number): Promise<ProfileRow | null> {
  const row = await db.get<RawRow>(
    'SELECT * FROM profiles WHERE identity_id = ? AND is_default = 1',
    identityId,
  );
  return row ? rowToProfile(row) : null;
}

export async function countForIdentity(db: DataSource, identityId: number): Promise<number> {
  const row = await db.get<{ count: number }>(
    'SELECT COUNT(*) as count FROM profiles WHERE identity_id = ?',
    identityId,
  );
  return (row as { count: number }).count;
}

export interface UpdateProfileInput {
  label?: string;
  purpose?: string | null;
  visibility?: ProfileVisibility;
}

export async function update(db: DataSource, id: number, input: UpdateProfileInput): Promise<void> {
  const sets: string[] = [];
  const params: unknown[] = [];

  if (input.label !== undefined) {
    sets.push('label = ?');
    params.push(input.label);
  }
  if (input.purpose !== undefined) {
    sets.push('purpose = ?');
    params.push(input.purpose);
  }
  if (input.visibility !== undefined) {
    sets.push('visibility = ?');
    params.push(input.visibility);
  }
  if (sets.length === 0) return;

  sets.push('updated_at = ?');
  params.push(Math.floor(Date.now() / 1000));
  params.push(id);

  await db.run(`UPDATE profiles SET ${sets.join(', ')} WHERE id = ?`, ...(params as never[]));
}

export async function setDefault(db: DataSource, id: number, identityId: number): Promise<void> {
  await db.run('UPDATE profiles SET is_default = 0 WHERE identity_id = ?', identityId);
  await db.run('UPDATE profiles SET is_default = 1, updated_at = ? WHERE id = ?',
    Math.floor(Date.now() / 1000),
    id,
  );
}

/** Delete a profile row. Caller is responsible for guarding against removing the last/default profile. */
export async function remove(db: DataSource, id: number): Promise<void> {
  await db.run('DELETE FROM profiles WHERE id = ?', id);
}
