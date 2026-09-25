/**
 * Repository: keys table.
 *
 * Public key material for identities. encrypted_secret_key is NULL when
 * custody='remote' (keys pushed from agent-app without secret material).
 * identity_uuid and did_document_uuid are the distributed FK targets.
 */

import type { DataSource } from '../data-source.js';
import { generateUuid } from '../uuid-helpers.js';

export type KeyType = 'ed25519' | 'x25519';

export interface KeyRow {
  id: number;
  identityId: number;
  identityUuid: string;
  didDocumentId: number | null;
  didDocumentUuid: string | null;
  keyType: KeyType;
  publicKey: Buffer;
  encryptedSecretKey: Buffer | null;
  salt: Buffer | null;
  nonce: Buffer | null;
  authTag: Buffer | null;
  rotationVersion: number;
  uuid: string;
  recordedByNode: string | null;
  replicatedAt: number | null;
  createdAt: number | null;
}

export interface CreateKeyInput {
  identityId: number;
  identityUuid: string;
  didDocumentId?: number;
  didDocumentUuid?: string;
  keyType: KeyType;
  publicKey: Buffer;
  encryptedSecretKey?: Buffer;
  salt?: Buffer;
  nonce?: Buffer;
  authTag?: Buffer;
  rotationVersion?: number;
  recordedByNode?: string;
  replicatedAt?: number;
}

export interface CreateKeyWithSecretInput {
  identityId: number;
  identityUuid: string;
  didDocumentId?: number;
  didDocumentUuid?: string;
  keyType: KeyType;
  publicKey: Uint8Array;
  encryptedSecretKey: Uint8Array;
  salt: Uint8Array;
  nonce: Uint8Array;
  authTag: Uint8Array;
}

interface KeyDbRow {
  id: number;
  identity_id: number;
  identity_uuid: string;
  did_document_id: number | null;
  did_document_uuid: string | null;
  key_type: string;
  public_key: Buffer;
  encrypted_secret_key: Buffer | null;
  salt: Buffer | null;
  nonce: Buffer | null;
  auth_tag: Buffer | null;
  rotation_version: number;
  uuid: string;
  recorded_by_node: string | null;
  replicated_at: number | null;
  created_at: number | null;
}

function rowToKey(row: KeyDbRow): KeyRow {
  return {
    id: row.id,
    identityId: row.identity_id,
    identityUuid: row.identity_uuid,
    didDocumentId: row.did_document_id,
    didDocumentUuid: row.did_document_uuid,
    keyType: row.key_type as KeyType,
    publicKey: row.public_key,
    encryptedSecretKey: row.encrypted_secret_key,
    salt: row.salt,
    nonce: row.nonce,
    authTag: row.auth_tag,
    rotationVersion: row.rotation_version,
    uuid: row.uuid,
    recordedByNode: row.recorded_by_node,
    replicatedAt: row.replicated_at,
    createdAt: row.created_at,
  };
}

export async function create(db: DataSource, input: CreateKeyInput): Promise<number> {
  const now = Math.floor(Date.now() / 1000);
  const rowUuid = generateUuid();

  const result = await db.run(
    `INSERT INTO keys (identity_id, identity_uuid, did_document_id, did_document_uuid, key_type, public_key, encrypted_secret_key, salt, nonce, auth_tag, rotation_version, uuid, recorded_by_node, replicated_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    input.identityId,
    input.identityUuid,
    input.didDocumentId ?? null,
    input.didDocumentUuid ?? null,
    input.keyType,
    input.publicKey,
    input.encryptedSecretKey ?? null,
    input.salt ?? null,
    input.nonce ?? null,
    input.authTag ?? null,
    input.rotationVersion ?? 0,
    rowUuid,
    input.recordedByNode ?? null,
    input.replicatedAt ?? null,
    now,
  );
  return Number(result.lastInsertRowid);
}

/**
 * Create key row with pre-encrypted secret material.
 * Encryption (Argon2id + AES-256-GCM) is handled by the caller using
 * the exported encryptSecretKey() from src/keystore/sqlite-keystore.ts.
 */
export function createWithSecret(
  db: DataSource,
  input: CreateKeyWithSecretInput,
): Promise<number> {
  return create(db, {
    identityId: input.identityId,
    identityUuid: input.identityUuid,
    didDocumentId: input.didDocumentId,
    didDocumentUuid: input.didDocumentUuid,
    keyType: input.keyType,
    publicKey: Buffer.from(input.publicKey),
    encryptedSecretKey: Buffer.from(input.encryptedSecretKey),
    salt: Buffer.from(input.salt),
    nonce: Buffer.from(input.nonce),
    authTag: Buffer.from(input.authTag),
  });
}

export async function findById(db: DataSource, id: number): Promise<KeyRow | null> {
  const row = await db.get<KeyDbRow>('SELECT * FROM keys WHERE id = ?', id);
  return row ? rowToKey(row) : null;
}

export async function findByUuid(db: DataSource, uuid: string): Promise<KeyRow | null> {
  const row = await db.get<KeyDbRow>('SELECT * FROM keys WHERE uuid = ?', uuid);
  return row ? rowToKey(row) : null;
}

export async function findByIdentity(db: DataSource, identityId: number): Promise<KeyRow[]> {
  const rows = await db.all<KeyDbRow>('SELECT * FROM keys WHERE identity_id = ? ORDER BY key_type, rotation_version', identityId);
  return rows.map(rowToKey);
}

export async function findByIdentityUuid(db: DataSource, identityUuid: string): Promise<KeyRow[]> {
  const rows = await db.all<KeyDbRow>('SELECT * FROM keys WHERE identity_uuid = ? ORDER BY key_type, rotation_version', identityUuid);
  return rows.map(rowToKey);
}

export async function findCurrentKeys(
  db: DataSource,
  identityId: number,
): Promise<KeyRow[]> {
  const rows = await db.all<KeyDbRow>(`
    SELECT k.* FROM keys k
    INNER JOIN (
      SELECT key_type, MAX(rotation_version) as max_version
      FROM keys WHERE identity_id = ?
      GROUP BY key_type
    ) latest ON k.key_type = latest.key_type AND k.rotation_version = latest.max_version
    WHERE k.identity_id = ?
  `, identityId, identityId);
  return rows.map(rowToKey);
}

/**
 * Upsert public-only key from replication (no secret material).
 */
export async function upsertPublicKeyFromReplication(
  db: DataSource,
  input: CreateKeyInput & { recordedByNode: string; replicatedAt: number },
): Promise<number> {
  const existing = await db.get<{ id: number }>(
    'SELECT id FROM keys WHERE identity_id = ? AND key_type = ? AND rotation_version = ?',
    input.identityId, input.keyType, input.rotationVersion ?? 0,
  );

  if (existing) {
    return existing.id;
  }

  // Replication: only store public_key, never encrypted_secret_key
  return create(db, {
    ...input,
    encryptedSecretKey: undefined,
    salt: undefined,
    nonce: undefined,
    authTag: undefined,
  });
}

/**
 * Find the current (latest rotation version) key of a given type for a DID document.
 */
export async function findCurrentForDidDocument(
  db: DataSource,
  didDocumentId: number,
  keyType: KeyType,
): Promise<KeyRow | null> {
  const row = await db.get<KeyDbRow>(`
    SELECT * FROM keys
    WHERE did_document_id = ? AND key_type = ?
    ORDER BY rotation_version DESC
    LIMIT 1
  `, didDocumentId, keyType);
  return row ? rowToKey(row) : null;
}