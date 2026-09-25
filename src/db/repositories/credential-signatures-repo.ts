/**
 * Repository: credential_signatures table.
 *
 * One row per collected signature. For a single-issuer credential this is
 * exactly one row. For an M-of-N credential, rows accumulate until
 * credentials.threshold_required is met and status flips
 * 'pending_signatures' -> 'issued'.
 */

import type { DataSource } from '../data-source.js';

export interface CredentialSignatureRow {
  id: number;
  credentialId: number;
  signerIdentityId: number;
  signerDidDocumentId: number | null;
  signature: Uint8Array;
  signedAt: number | null;
}

export interface CreateCredentialSignatureInput {
  credentialId: number;
  signerIdentityId: number;
  signerDidDocumentId?: number;
  signature: Uint8Array;
}

interface RawRow {
  id: number;
  credential_id: number;
  signer_identity_id: number;
  signer_did_document_id: number | null;
  signature: Uint8Array;
  signed_at: number | null;
}

function rowToSignature(row: RawRow): CredentialSignatureRow {
  return {
    id: row.id, credentialId: row.credential_id, signerIdentityId: row.signer_identity_id,
    signerDidDocumentId: row.signer_did_document_id, signature: row.signature, signedAt: row.signed_at,
  };
}

export async function create(db: DataSource, input: CreateCredentialSignatureInput): Promise<number> {
  const result = await db.run(
    `INSERT INTO credential_signatures (credential_id, signer_identity_id, signer_did_document_id, signature, signed_at)
     VALUES (?, ?, ?, ?, ?)`,
    input.credentialId, input.signerIdentityId, input.signerDidDocumentId ?? null, input.signature,
    Math.floor(Date.now() / 1000),
  );
  return Number(result.lastInsertRowid);
}

export async function findForCredential(db: DataSource, credentialId: number): Promise<CredentialSignatureRow[]> {
  const rows = await db.all<RawRow>('SELECT * FROM credential_signatures WHERE credential_id = ? ORDER BY id', credentialId);
  return rows.map(rowToSignature);
}

export async function countForCredential(db: DataSource, credentialId: number): Promise<number> {
  const row = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM credential_signatures WHERE credential_id = ?', credentialId);
  return row?.n ?? 0;
}

export async function findBySignerForCredential(
  db: DataSource, credentialId: number, signerIdentityId: number,
): Promise<CredentialSignatureRow | null> {
  const row = await db.get<RawRow>(
    'SELECT * FROM credential_signatures WHERE credential_id = ? AND signer_identity_id = ?',
    credentialId, signerIdentityId,
  );
  return row ? rowToSignature(row) : null;
}