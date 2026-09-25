/**
 * VTA creation service — composed action for POST /vtas.
 */

import type { DataSource } from '../db/data-source.js';
import { createDidPeer4 } from '../did/create.js';
import { ScidVhMethod, type ScidVhMethodCreateResult } from '../did/scid-vh-method.js';
import { encryptSecretKey } from '../keystore/sqlite-keystore.js';
import { didToUuid } from '../db/uuid-helpers.js';
import { cesrEncode, CESR_CODES } from '../crypto/cesr.js';
import * as identitiesRepo from '../db/repositories/identities-repo.js';
import type { Identity, SubjectKind } from '../db/repositories/identities-repo.js';
import * as didDocumentsRepo from '../db/repositories/did-documents-repo.js';
import type { DidDocumentRow } from '../db/repositories/did-documents-repo.js';
import * as keysRepo from '../db/repositories/keys-repo.js';

export type { Identity, SubjectKind } from '../db/repositories/identities-repo.js';

export interface CreateVtaInput {
  name: string;
  subjectKind: SubjectKind;
  method?: 'peer4' | 'scidvh';
  passphrase: string;
  peerId?: string;
  nodeId?: string;
  keystorePath?: string;
}

export interface CreateVtaResult {
  identity: Identity;
  didDocument: DidDocumentRow;
  publicKeys: { ed25519: string; x25519: string; };
}

const MIN_PASSPHRASE_LENGTH = 8;
export class CreateVtaValidationError extends Error {}

export async function createVta(
  db: DataSource,
  input: CreateVtaInput,
): Promise<CreateVtaResult> {
  if (!input.name || !input.name.trim()) throw new CreateVtaValidationError('name is required');
  if (!input.subjectKind) throw new CreateVtaValidationError('subjectKind is required');
  if (!input.passphrase || input.passphrase.length < MIN_PASSPHRASE_LENGTH) throw new CreateVtaValidationError(`passphrase is required and must be at least ${MIN_PASSPHRASE_LENGTH} characters`);

  const method = input.method ?? 'scid-vh';
  let did: string; let document: object;
  let signingKeyPair: { secretKey: Uint8Array; publicKey: Uint8Array };
  let agreementKeyPair: { secretKey: Uint8Array; publicKey: Uint8Array };
  let rotationLog: Array<{ version: number; didDocument: object }> | undefined;
  let nextSigningKeyPairs: Array<{ secretKey: Uint8Array; publicKey: Uint8Array }> | undefined;

  if (method === 'scid-vh' || method === 'scidvh') {
    const scidVhMethod = new ScidVhMethod({ store: undefined });
    const result = (await scidVhMethod.create()) as ScidVhMethodCreateResult;
    did = result.did; document = result.document;
    signingKeyPair = result.signingKeyPair; agreementKeyPair = result.agreementKeyPair;
    rotationLog = result.log; nextSigningKeyPairs = result.nextSigningKeyPairs;
  } else {
    const transport = input.peerId ? { peerId: input.peerId, multiaddrs: [] } : undefined;
    const result = await createDidPeer4(transport);
    did = result.did; document = result.document;
    signingKeyPair = result.signingKeyPair; agreementKeyPair = result.agreementKeyPair;
  }

  const identityUuid = didToUuid(did);
  const cesrVid = cesrEncode(CESR_CODES.ED25519_PUBLIC_KEY, signingKeyPair.publicKey);
  const metadataJson = JSON.stringify({ cesrVid });

  const identityId = await identitiesRepo.create(db, {
    uuid: identityUuid, realDid: did, role: 'vta', subjectKind: input.subjectKind, custody: 'local',
    name: input.name.trim(), metadata: metadataJson, peerId: input.peerId, recordedByNode: input.nodeId,
  });

  const didMethodStr = (method === 'scid-vh' || method === 'scidvh') ? 'did:scid:vh' : 'did:peer:4';
  const didDocumentId = await didDocumentsRepo.create(db, {
    identityId, identityUuid, did, method: didMethodStr,
    documentJson: JSON.stringify(document), isPrimary: true, recordedByNode: input.nodeId,
  });

  const edEncrypted = await encryptSecretKey(signingKeyPair.secretKey, input.passphrase);
  await keysRepo.createWithSecret(db, {
    identityId, identityUuid, didDocumentId, keyType: 'ed25519',
    publicKey: signingKeyPair.publicKey, encryptedSecretKey: edEncrypted.ciphertext,
    salt: edEncrypted.salt, nonce: edEncrypted.nonce, authTag: edEncrypted.authTag,
  });

  const xEncrypted = await encryptSecretKey(agreementKeyPair.secretKey, input.passphrase);
  await keysRepo.createWithSecret(db, {
    identityId, identityUuid, didDocumentId, keyType: 'x25519',
    publicKey: agreementKeyPair.publicKey, encryptedSecretKey: xEncrypted.ciphertext,
    salt: xEncrypted.salt, nonce: xEncrypted.nonce, authTag: xEncrypted.authTag,
  });

  // Rotation log for did:scid:vh
  if (rotationLog && rotationLog.length > 0) {
    const { generateUuid } = await import('../db/uuid-helpers.js');
    for (const entry of rotationLog) {
      const nextKeyCommitments: Uint8Array[] = (entry as any).nextKeyCommitments ?? [];
      const nextKeyCommitmentBlob = Buffer.from(JSON.stringify(nextKeyCommitments.map((k: Uint8Array) => Buffer.from(k).toString('base64'))));
      const prevHash = (entry as any).prevHash ?? null;
      const entryDigest: Uint8Array = (entry as any).digest ?? new Uint8Array(32);
      const entrySig: Uint8Array = (entry as any).signature ?? new Uint8Array(64);

      const docJson = new TextEncoder().encode(JSON.stringify((entry as any).didDocument));
      const paramsJson = new TextEncoder().encode(JSON.stringify((entry as any).parameters ?? null));
      const packed = new Uint8Array(4 + docJson.length + 4 + paramsJson.length + 32 + 64);
      const view = new DataView(packed.buffer);
      view.setUint32(0, docJson.length, false); packed.set(docJson, 4);
      view.setUint32(4 + docJson.length, paramsJson.length, false);
      packed.set(paramsJson, 4 + docJson.length + 4);
      const offset = 4 + docJson.length + 4 + paramsJson.length;
      packed.set(entryDigest, offset); packed.set(entrySig, offset + 32);

      const rowUuid = generateUuid();
      try {
        await db.run(`INSERT INTO rotation_log (did_document_id, did_document_uuid, version, previous_hash, new_public_key, signed_entry, uuid, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          didDocumentId, identityUuid, (entry as any).version ?? 0,
          prevHash ? Buffer.from(prevHash) : null,
          nextKeyCommitmentBlob, Buffer.from(packed), rowUuid,
          (entry as any).createdAt ?? Math.floor(Date.now() / 1000));
      } catch { /* ignore duplicate */ }
    }
  }

  // Keystore backup
  if (input.keystorePath) {
    const { SqliteKeyStore } = await import('../keystore/sqlite-keystore.js');
    const keystore = new SqliteKeyStore(input.keystorePath);
    await keystore.storeKeyPairAsync(cesrVid, 'ed25519', signingKeyPair, input.passphrase);
    await keystore.storeKeyPairAsync(cesrVid, 'x25519', agreementKeyPair, input.passphrase);
    if ((method === 'scid-vh' || method === 'scidvh') && nextSigningKeyPairs && nextSigningKeyPairs.length > 0) {
      for (let i = 0; i < nextSigningKeyPairs.length; i++) {
        const label = i === 0 ? 'ed25519-next' : `ed25519-next-${i}`;
        await keystore.storeKeyPairAsync(cesrVid, label, nextSigningKeyPairs[i], input.passphrase);
      }
    }
    keystore.close();
  }

  const identity = await identitiesRepo.findById(db, identityId);
  const didDocument = await didDocumentsRepo.findById(db, didDocumentId);

  return {
    identity: identity!, didDocument: didDocument!,
    publicKeys: {
      ed25519: Buffer.from(signingKeyPair.publicKey).toString('base64'),
      x25519: Buffer.from(agreementKeyPair.publicKey).toString('base64'),
    },
  };
}

/**
 * Sync the authoritative public keys from an agent identity_push onto an
 * EXISTING utility-server identity. The agent's `publicKeys` reflect its LIVE
 * keystore keys; re-extracting from the DID document would risk storing a stale
 * (pre-rotation/next) key that breaks shared-key canonicalization downstream.
 * Updates the row in place when a rotation changed the key; inserts when the
 * row is missing.
 */
async function syncRemotePublicKeys(
  db: DataSource,
  identityId: number,
  identityUuid: string,
  didDocumentId: number,
  publicKeys: { ed25519: string; x25519: string },
  recordedByNode?: string,
): Promise<void> {
  const entries: Array<{ keyType: 'ed25519' | 'x25519'; publicKey: Buffer }> = [];
  if (publicKeys.ed25519) entries.push({ keyType: 'ed25519', publicKey: Buffer.from(publicKeys.ed25519, 'base64') });
  if (publicKeys.x25519) entries.push({ keyType: 'x25519', publicKey: Buffer.from(publicKeys.x25519, 'base64') });

  for (const entry of entries) {
    const existing = await db.get<{ id: number }>(
      'SELECT id FROM keys WHERE identity_id = ? AND key_type = ? AND rotation_version = 0',
      identityId, entry.keyType,
    );
    if (existing) {
      await db.run(
        'UPDATE keys SET public_key = ?, did_document_id = ? WHERE id = ?',
        entry.publicKey, didDocumentId, existing.id,
      );
    } else {
      await keysRepo.create(db, {
        identityId, identityUuid, didDocumentId, keyType: entry.keyType,
        publicKey: entry.publicKey, recordedByNode,
      });
    }
  }
}

export async function createRemoteVta(
  db: DataSource,
  input: { realDid: string; name?: string; subjectKind?: SubjectKind; didDocument: object; publicKeys: { ed25519: string; x25519: string; }; peerId?: string; recordedByNode?: string; uuid?: string; },
): Promise<CreateVtaResult> {
  // The identity key is deterministic (UUIDv5 of the real DID) so every node
  // that materialises this identity arrives at the same uuid. When the payload
  // carries the creator's identityUuid (agent identity_push), prefer it — this
  // is the agent's authoritative key and must be preserved verbatim so the
  // utility server's copy matches what the agent reports back in ceremonies.
  const identityUuid = input.uuid ?? didToUuid(input.realDid);
  const existing = (input.uuid ? await identitiesRepo.findByUuid(db, input.uuid) : null)
    ?? await identitiesRepo.findByRealDid(db, input.realDid);
  if (existing) {
    // Update the existing DID document with the new one (e.g., agent added
    // alsoKnownAs during name registration).  The identity_push handler
    // sends the full DID document each time, so we must overwrite the
    // stored document_json to keep it in sync.
    const existingDoc = await didDocumentsRepo.findPrimaryForIdentity(db, existing.id);
    if (existingDoc) {
      await db.run('UPDATE did_documents SET document_json = ? WHERE id = ?', JSON.stringify(input.didDocument), existingDoc.id);

      // Backfill the definitive agent fields (peer_id, name, subject_kind) onto
      // a previously-created stub/fake so the utility server's copy becomes a
      // real VTA. Prior to this, an identity that first appeared as a
      // TSP-bridge fake (peer_id NULL) was never upgraded, which broke
      // VTC founding (createVtc rejects founding admins without a peer_id).
      // The agent's identity_push is authoritative for these public fields;
      // never overwrite a non-null value with a null/absent one.
      const sets: string[] = [];
      const vals: unknown[] = [];
      if (input.peerId) { sets.push('peer_id = ?'); vals.push(input.peerId); }
      if (input.name) { sets.push('name = ?'); vals.push(input.name); }
      if (input.subjectKind) { sets.push('subject_kind = ?'); vals.push(input.subjectKind); }
      if (sets.length > 0) {
        await db.run(`UPDATE identities SET ${sets.join(', ')} WHERE id = ?`, ...vals, existing.id);
        console.log(`[vta] Backfilled identity fields for ${input.realDid}: ${sets.join(', ')}`);
      }

      // Sync the public keys from the authoritative identity_push payload. The
      // agent's `publicKeys` reflect its LIVE keystore keys; re-extracting from
      // the DID document would risk storing a stale (pre-rotation/next) key that
      // breaks shared-key canonicalization downstream. Update in place when a
      // rotation changed the key; insert when the row is missing.
      await syncRemotePublicKeys(db, existing.id, existing.uuid, existingDoc.id, input.publicKeys, input.recordedByNode);

      const refreshed = await identitiesRepo.findById(db, existing.id);
      console.log(`[vta] Updated DID document for existing identity: ${input.realDid}`);
      return {
        identity: refreshed ?? existing,
        didDocument: { ...existingDoc, documentJson: JSON.stringify(input.didDocument) },
        publicKeys: input.publicKeys,
      };
    }
    throw new Error('createRemoteVta: existing identity has no primary DID document');
  }

  const identityId = await identitiesRepo.create(db, {
    uuid: identityUuid, realDid: input.realDid, role: 'vta', subjectKind: input.subjectKind ?? 'human',
    custody: 'remote', name: input.name, peerId: input.peerId, recordedByNode: input.recordedByNode,
  });

  const didDocumentId = await didDocumentsRepo.create(db, {
    identityId, identityUuid, did: input.realDid,
    method: input.realDid.startsWith('did:scid:vh:') ? 'did:scid:vh' : 'did:peer:4',
    documentJson: JSON.stringify(input.didDocument), isPrimary: true, recordedByNode: input.recordedByNode,
  });

  if (input.publicKeys.ed25519) {
    await keysRepo.create(db, { identityId, identityUuid, didDocumentId, keyType: 'ed25519', publicKey: Buffer.from(input.publicKeys.ed25519, 'base64'), recordedByNode: input.recordedByNode });
  }
  if (input.publicKeys.x25519) {
    await keysRepo.create(db, { identityId, identityUuid, didDocumentId, keyType: 'x25519', publicKey: Buffer.from(input.publicKeys.x25519, 'base64'), recordedByNode: input.recordedByNode });
  }

  const identity = await identitiesRepo.findById(db, identityId);
  const didDocument = await didDocumentsRepo.findById(db, didDocumentId);
  return { identity: identity!, didDocument: didDocument!, publicKeys: input.publicKeys };
}