/**
 * Async read/write of `rotation_log` rows through any DataSource.
 *
 * Upstream's RotationLogStore (@p2p-trust-stack/core/did/rotation-log-store.js) is synchronous
 * and node:sqlite-only (UPSTREAM.md U5), so devices cannot use it. This writes
 * and reads byte-identical rows (same packing of signed_entry, same JSON for
 * new_public_key), so an agent reading this trust DB with RotationLogStore sees
 * the same log. test/rotation-log-rows.test.ts checks both directions.
 */
import type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
import type { DidDocument, DidParameters } from '@p2p-trust-stack/core/did/types.js';
import type { RotationLogEntry } from '@p2p-trust-stack/core/did/rotation-types.js';
import { generateUuid } from '@p2p-trust-stack/core/db/uuid-helpers.js';

function pack(didDocument: DidDocument, parameters: DidParameters | undefined, digest: Uint8Array, signature: Uint8Array): Uint8Array {
  const docJson = new TextEncoder().encode(JSON.stringify(didDocument));
  const paramsJson = new TextEncoder().encode(JSON.stringify(parameters ?? null));
  const packed = new Uint8Array(4 + docJson.length + 4 + paramsJson.length + digest.length + signature.length);
  const view = new DataView(packed.buffer);
  view.setUint32(0, docJson.length, false);
  packed.set(docJson, 4);
  view.setUint32(4 + docJson.length, paramsJson.length, false);
  packed.set(paramsJson, 4 + docJson.length + 4);
  const offset = 4 + docJson.length + 4 + paramsJson.length;
  packed.set(digest, offset);
  packed.set(signature, offset + digest.length);
  return packed;
}

function unpack(packed: Uint8Array) {
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const docLen = view.getUint32(0, false);
  const didDocument = JSON.parse(new TextDecoder().decode(packed.slice(4, 4 + docLen))) as DidDocument;
  const paramsLen = view.getUint32(4 + docLen, false);
  const paramsJson = new TextDecoder().decode(packed.slice(8 + docLen, 8 + docLen + paramsLen));
  const offset = 8 + docLen + paramsLen;
  let parameters: DidParameters | undefined;
  try { parameters = JSON.parse(paramsJson) ?? undefined; } catch { /* legacy rows */ }
  const digest = packed.slice(offset, offset + 32);
  const signature = packed.slice(offset + 32, offset + 96);
  // Optional ML-DSA-65 tail (see the stack's rotation-log-store): [flags][len BE][sig].
  let mlDsa65Signature: Uint8Array | undefined;
  const tail = offset + 32 + 64;
  if (packed.length >= tail + 5 && (packed[tail] & 0x01)) {
    const sigLen = view.getUint32(tail + 1, false);
    mlDsa65Signature = packed.slice(tail + 5, tail + 5 + sigLen);
  }
  return { didDocument, parameters, digest, signature, mlDsa65Signature };
}

const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const toBytes = (v: unknown): Uint8Array => (v instanceof Uint8Array ? v : new Uint8Array(v as ArrayBuffer));

/** Append entries not already stored for this DID document (idempotent by version). */
export async function appendRotationEntries(
  db: DataSource,
  didDocument: { didDocumentUuid: string },
  entries: RotationLogEntry[],
): Promise<number> {
  let added = 0;
  for (const entry of entries) {
    const exists = await db.get(
      'SELECT 1 FROM rotation_log WHERE did_document_uuid = ? AND version = ?', didDocument.didDocumentUuid, entry.version,
    );
    if (exists) continue;
    await db.run(
      `INSERT INTO rotation_log
         (did_document_uuid, version, previous_hash, new_public_key, signed_entry, uuid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      didDocument.didDocumentUuid,
      entry.version,
      entry.prevHash ? Buffer.from(entry.prevHash) : null,
      Buffer.from(new TextEncoder().encode(JSON.stringify(entry.nextKeyCommitments.map(b64)))),
      Buffer.from(pack(entry.didDocument, entry.parameters, entry.digest, entry.signature)),
      generateUuid(),
      entry.createdAt,
    );
    added++;
  }
  return added;
}

export async function readRotationLog(db: DataSource, didDocumentUuid: string): Promise<RotationLogEntry[]> {
  const rows = await db.all<{
    version: number; previous_hash: unknown; new_public_key: unknown; signed_entry: unknown; created_at: number | null;
  }>('SELECT version, previous_hash, new_public_key, signed_entry, created_at FROM rotation_log WHERE did_document_uuid = ? ORDER BY version ASC', didDocumentUuid);
  return rows.map((row) => {
    const u = unpack(toBytes(row.signed_entry));
    let nextKeyCommitments: Uint8Array[];
    try {
      nextKeyCommitments = (JSON.parse(new TextDecoder().decode(toBytes(row.new_public_key))) as string[])
        .map((s) => new Uint8Array(Buffer.from(s, 'base64')));
    } catch {
      nextKeyCommitments = [toBytes(row.new_public_key)];
    }
    return {
      version: row.version,
      parameters: u.parameters,
      didDocument: u.didDocument,
      prevHash: row.previous_hash ? toBytes(row.previous_hash) : null,
      nextKeyCommitments,
      createdAt: row.created_at ?? 0,
      digest: u.digest,
      signature: u.signature,
      mlDsa65Signature: u.mlDsa65Signature,
      witnessAttestations: [],
    };
  });
}
