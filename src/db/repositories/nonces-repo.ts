/**
 * Repository: nonces table.
 *
 * Replay protection — e.g. 'vp_challenge', 'personhood_challenge'.
 */

import type { DataSource } from '../data-source.js';

export interface NonceRow {
  id: number;
  identityId: number;
  nonce: string;
  purpose: string | null;
  seenAt: number;
  expiresAt: number | null;
}

export interface CreateNonceInput {
  identityId: number;
  nonce: string;
  purpose?: string;
  expiresAt?: number;
}

export async function create(db: DataSource, input: CreateNonceInput): Promise<number> {
  const identRow = await db.get<{ uuid: string }>('SELECT uuid FROM identities WHERE id = ?', input.identityId);
  const identityUuid = identRow?.uuid ?? '00000000-0000-0000-0000-000000000000';

  const result = await db.run(
    `INSERT INTO nonces (identity_id, identity_uuid, nonce, purpose, seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
    input.identityId, identityUuid, input.nonce, input.purpose ?? null, Math.floor(Date.now() / 1000), input.expiresAt ?? null,
  );
  return Number(result.lastInsertRowid);
}

export async function findByIdentityAndNonce(
  db: DataSource, identityId: number, nonce: string,
): Promise<NonceRow | null> {
  const row = await db.get<any>('SELECT * FROM nonces WHERE identity_id = ? AND nonce = ?', identityId, nonce);
  if (!row) return null;
  return { id: row.id, identityId: row.identity_id, nonce: row.nonce, purpose: row.purpose, seenAt: row.seen_at, expiresAt: row.expires_at };
}

export async function findByNonce(db: DataSource, nonce: string): Promise<NonceRow | null> {
  const row = await db.get<any>('SELECT * FROM nonces WHERE nonce = ?', nonce);
  if (!row) return null;
  return { id: row.id, identityId: row.identity_id, nonce: row.nonce, purpose: row.purpose, seenAt: row.seen_at, expiresAt: row.expires_at };
}

export async function consume(db: DataSource, id: number): Promise<void> {
  await db.run('DELETE FROM nonces WHERE id = ?', id);
}