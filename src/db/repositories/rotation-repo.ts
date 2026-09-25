/**
 * Repository: rotation_log + witness_attestations tables.
 */

import type { DataSource } from '../data-source.js';

export interface RotationLogRow {
  id: number;
  didDocumentId: number;
  version: number;
  previousHash: Uint8Array | null;
  newPublicKey: Uint8Array;
  signedEntry: Uint8Array;
  createdAt: number | null;
}

export interface CreateRotationLogInput {
  didDocumentId: number;
  version: number;
  previousHash?: Uint8Array;
  newPublicKey: Uint8Array;
  signedEntry: Uint8Array;
}

interface RawRotationRow {
  id: number;
  did_document_id: number;
  version: number;
  previous_hash: Uint8Array | null;
  new_public_key: Uint8Array;
  signed_entry: Uint8Array;
  created_at: number | null;
}

function rowToRotationLog(row: RawRotationRow): RotationLogRow {
  return {
    id: row.id,
    didDocumentId: row.did_document_id,
    version: row.version,
    previousHash: row.previous_hash,
    newPublicKey: row.new_public_key,
    signedEntry: row.signed_entry,
    createdAt: row.created_at,
  };
}

export async function appendEntry(db: DataSource, input: CreateRotationLogInput): Promise<number> {
  const result = await db.run(
    `INSERT INTO rotation_log (did_document_id, version, previous_hash, new_public_key, signed_entry, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    input.didDocumentId,
    input.version,
    input.previousHash ?? null,
    input.newPublicKey,
    input.signedEntry,
    Math.floor(Date.now() / 1000),
  );
  return Number(result.lastInsertRowid);
}

export async function findForDidDocument(
  db: DataSource,
  didDocumentId: number,
): Promise<RotationLogRow[]> {
  const rows = await db.all<RawRotationRow>(
    'SELECT * FROM rotation_log WHERE did_document_id = ? ORDER BY version',
    didDocumentId,
  );
  return rows.map(rowToRotationLog);
}

export async function findLatestForDidDocument(
  db: DataSource,
  didDocumentId: number,
): Promise<RotationLogRow | null> {
  const row = await db.get<RawRotationRow>(
    'SELECT * FROM rotation_log WHERE did_document_id = ? ORDER BY version DESC LIMIT 1',
    didDocumentId,
  );
  return row ? rowToRotationLog(row) : null;
}

// ── witness_attestations ──────────────────────────────────────────────────

export interface WitnessAttestationRow {
  id: number;
  rotationLogId: number;
  witnessDidDocumentId: number;
  signature: Uint8Array;
  attestedAt: number | null;
}

export interface CreateWitnessAttestationInput {
  rotationLogId: number;
  witnessDidDocumentId: number;
  signature: Uint8Array;
}

interface RawAttestationRow {
  id: number;
  rotation_log_id: number;
  witness_did_document_id: number;
  signature: Uint8Array;
  attested_at: number | null;
}

function rowToAttestation(row: RawAttestationRow): WitnessAttestationRow {
  return {
    id: row.id,
    rotationLogId: row.rotation_log_id,
    witnessDidDocumentId: row.witness_did_document_id,
    signature: row.signature,
    attestedAt: row.attested_at,
  };
}

export async function addAttestation(
  db: DataSource,
  input: CreateWitnessAttestationInput,
): Promise<number> {
  const result = await db.run(
    `INSERT INTO witness_attestations (rotation_log_id, witness_did_document_id, signature, attested_at)
     VALUES (?, ?, ?, ?)`,
    input.rotationLogId, input.witnessDidDocumentId, input.signature, Math.floor(Date.now() / 1000),
  );
  return Number(result.lastInsertRowid);
}

export async function findForRotationLog(
  db: DataSource,
  rotationLogId: number,
): Promise<WitnessAttestationRow[]> {
  const rows = await db.all<RawAttestationRow>(
    'SELECT * FROM witness_attestations WHERE rotation_log_id = ? ORDER BY id',
    rotationLogId,
  );
  return rows.map(rowToAttestation);
}