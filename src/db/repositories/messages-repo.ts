/**
 * Repository: messages table.
 *
 * TSP messages, routed to specific DID service endpoints (DID-document
 * level, not identity-level) — schema per migrations/0012_messages.sql.
 */

import type { DataSource } from '../data-source.js';

export interface MessageRow {
  id: number;
  fromDidDocumentId: number | null;
  toDidDocumentId: number | null;
  type: string | null;
  payload: Uint8Array | null;
  decryptedPayload: string | null;
  read: boolean;
  createdAt: number | null;
}

export interface CreateMessageInput {
  fromDidDocumentId?: number | null;
  toDidDocumentId?: number | null;
  type?: string;
  payload?: Uint8Array;
  decryptedPayload?: string;
}

interface RawRow {
  id: number;
  from_did_document_id: number | null;
  to_did_document_id: number | null;
  type: string | null;
  payload: Uint8Array | null;
  decrypted_payload: string | null;
  read: number;
  created_at: number | null;
}

function rowToMessage(row: RawRow): MessageRow {
  return {
    id: row.id,
    fromDidDocumentId: row.from_did_document_id,
    toDidDocumentId: row.to_did_document_id,
    type: row.type,
    payload: row.payload,
    decryptedPayload: row.decrypted_payload,
    read: !!row.read,
    createdAt: row.created_at,
  };
}

export async function create(db: DataSource, input: CreateMessageInput): Promise<number> {
  const result = await db.run(
    `INSERT INTO messages (from_did_document_id, to_did_document_id, type, payload, decrypted_payload, read, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    input.fromDidDocumentId ?? null,
    input.toDidDocumentId ?? null,
    input.type ?? null,
    input.payload ?? null,
    input.decryptedPayload ?? null,
    0,
    Math.floor(Date.now() / 1000),
  );
  return Number(result.lastInsertRowid);
}

export async function findById(db: DataSource, id: number): Promise<MessageRow | null> {
  const row = await db.get<RawRow>('SELECT * FROM messages WHERE id = ?', id);
  return row ? rowToMessage(row) : null;
}

export interface ListMessagesFilter {
  didDocumentId?: number;
  unreadOnly?: boolean;
}

export async function findForDidDocument(
  db: DataSource,
  filter: ListMessagesFilter,
): Promise<MessageRow[]> {
  const clauses: string[] = [];
  const params: (number | string)[] = [];

  if (filter.didDocumentId !== undefined) {
    clauses.push('(to_did_document_id = ? OR from_did_document_id = ?)');
    params.push(filter.didDocumentId, filter.didDocumentId);
  }
  if (filter.unreadOnly) {
    clauses.push('read = 0');
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = await db.all<RawRow>(`SELECT * FROM messages ${where} ORDER BY id`, ...params);
  return rows.map(rowToMessage);
}

export async function markRead(db: DataSource, id: number): Promise<void> {
  await db.run('UPDATE messages SET read = 1 WHERE id = ?', id);
}