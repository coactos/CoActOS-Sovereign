/**
 * How an instance recognizes a person: their VTA (did:scid:vh, verified from
 * its rotation log) plus a delegation credential in which the VTA's CURRENT
 * root key authorizes CoActOS context keys. Everything the person signs here
 * is signed with the context key.
 */
import {
  verifyContextDelegation,
  delegationRootKeyVersion,
  DelegationError,
  extractEd25519PublicKey,
  primitives,
  type VerifiedDelegation,
} from '@coactos/vta-core';
import { persistPushedRotationLog } from '@p2p-trust-stack/core/services/rotation-log-sync.js';
import { findForDidDocument } from '@p2p-trust-stack/core/db/repositories/rotation-repo.js';
import { rotationEntryToJson, unpackRotationEntry, parseNextKeyCommitments } from '@p2p-trust-stack/core/did/rotation-entry-codec.js';
import type { RotationLogEntry } from '@coactos/vta-core';
import { CONTEXT_ID } from '@coactos/client-core/protocol';
import type { DataSource } from '@p2p-trust-stack/core/db/data-source.js';
import * as identitiesRepo from '@p2p-trust-stack/core/db/repositories/identities-repo.js';
import * as didDocumentsRepo from '@p2p-trust-stack/core/db/repositories/did-documents-repo.js';
import * as credentialsRepo from '@p2p-trust-stack/core/db/repositories/credentials-repo.js';
import { createRemoteVta } from '@p2p-trust-stack/core/services/vta.js';
import { didToUuid } from '@p2p-trust-stack/core/db/uuid-helpers.js';
import { verifyVtaLog, VtaVerificationError, type VerifiedVta } from '../trust/verify-vta.js';

export class IdentityError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export interface VerifiedPresentation {
  vta: VerifiedVta;
  delegation: VerifiedDelegation;
  delegationVc: unknown;
}

/** Verify the log, then the delegation against the root key of the log's latest entry. */
export function verifyPresentation(input: { did?: unknown; rotationLog?: unknown; delegation?: unknown }): VerifiedPresentation {
  try {
    const vta = verifyVtaLog(input.did as string, input.rotationLog);
    return { vta, delegation: verifyDelegationFor(vta.did, vta.log.at(-1)!, input.delegation), delegationVc: input.delegation };
  } catch (err) {
    if (err instanceof VtaVerificationError || err instanceof DelegationError) throw new IdentityError(err.message);
    throw err;
  }
}

/** Verify just the VTA (did:scid:vh from its rotation log) — no CoActOS delegation. */
export function verifyVta(did: unknown, rotationLog: unknown): VerifiedVta {
  try {
    return verifyVtaLog(did as string, rotationLog);
  } catch (err) {
    if (err instanceof VtaVerificationError) throw new IdentityError(err.message);
    throw err;
  }
}

/** A delegation is only accepted from the VTA's current root key. */
export function verifyDelegationFor(
  did: string,
  latestEntry: { version: number; didDocument: Parameters<typeof extractEd25519PublicKey>[0] },
  delegation: unknown,
): VerifiedDelegation {
  if (delegationRootKeyVersion(delegation) !== latestEntry.version) {
    throw new DelegationError('delegation was not signed by the current root key; re-provision the app context');
  }
  return verifyContextDelegation(delegation, {
    vtaDid: did,
    rootPublicKey: extractEd25519PublicKey(latestEntry.didDocument),
    contextId: CONTEXT_ID,
    requirePurposes: ['authentication'],
  });
}

export function verifyContextSignature(publicKey: Uint8Array, statement: string, signatureB64: unknown): void {
  if (typeof signatureB64 !== 'string') throw new IdentityError('signature is required');
  if (!signatureVerifies(publicKey, statement, signatureB64)) {
    throw new IdentityError('signature does not verify against the CoActOS context key', 401);
  }
}

export function signatureVerifies(publicKey: Uint8Array, statement: string, signatureB64: unknown): boolean {
  const sig = new Uint8Array(Buffer.from(typeof signatureB64 === 'string' ? signatureB64 : '', 'base64'));
  return sig.length === 64 && primitives.verifyEd25519(sig, new TextEncoder().encode(statement), publicKey);
}

/**
 * Record (or refresh) a person's VTA in the instance trust DB: custody='remote'
 * with public keys, the rotation log (so the instance can serve it), and the
 * delegation credential. Never any private key.
 */
/** Record a person's VTA (custody='remote': public keys + rotation log) — no delegation. */
export async function registerVta(
  tx: DataSource,
  vta: VerifiedVta,
  displayName: string,
  routingHandle: string,
  subjectKind: 'human' | 'ai_agent' = 'human',
) {
  let identity = await identitiesRepo.findByRealDid(tx, vta.did);
  if (!identity) {
    identity = (await createRemoteVta(tx, {
      realDid: vta.did,
      name: displayName,
      subjectKind,
      didDocument: vta.document,
      publicKeys: {
        ed25519: Buffer.from(vta.signingPublicKey).toString('base64'),
        x25519: Buffer.from(vta.agreementPublicKey).toString('base64'),
      },
      peerId: routingHandle, // routing handle in place of a libp2p PeerID (D6)
    })).identity;
  }
  if ((identity.subjectKind === 'ai_agent') !== (subjectKind === 'ai_agent')) {
    throw new IdentityError(subjectKind === 'human' ? 'This identity belongs to an AI agent.' : 'This identity belongs to a person.', 409);
  }
  const doc = await didDocumentsRepo.findByRealDid(tx, vta.did);
  if (!doc) throw new Error('registerVta: DID document missing after registration');
  // The stack stores the rotation log in its packed JSON form (base64 digest/signature).
  await persistPushedRotationLog(tx, doc.uuid, vta.log.map((e) => rotationEntryToJson(e as never)));
  return identity;
}

export async function registerIdentity(
  tx: DataSource,
  p: VerifiedPresentation,
  displayName: string,
  routingHandle: string,
  subjectKind: 'human' | 'ai_agent' = 'human',
) {
  const identity = await registerVta(tx, p.vta, displayName, routingHandle, subjectKind);

  const vcJson = JSON.stringify(p.delegationVc);
  const already = await tx.get('SELECT 1 FROM credentials WHERE vc_type = ? AND subject_identity_uuid = ? AND w3c_vc_json = ?',
    'delegation', identity.uuid, vcJson);
  if (!already) {
    await credentialsRepo.create(tx, {
      vcType: 'delegation',
      issuerIdentityUuid: identity.uuid,
      subjectIdentityUuid: identity.uuid,
      w3cVcJson: vcJson,
      claim: JSON.stringify({ context: p.delegation.contextId }),
      validFrom: p.delegation.validFrom,
      validUntil: p.delegation.validUntil,
    });
  }
  return identity;
}

/** The stored rotation log for a DID this instance knows (for serving and for sign-in checks). */
export async function storedLog(trust: DataSource, did: string): Promise<RotationLogEntry[]> {
  const doc = await didDocumentsRepo.findByRealDid(trust, did);
  if (!doc) return [];
  const rows = await findForDidDocument(trust, doc.uuid);
  // Rows are the stack's packed entries; reconstruct the vta-core rotation shape
  // (bridge at this one boundary — align vta-core's DID/rotation types in S2).
  return rows.map((r): RotationLogEntry => {
    const p = unpackRotationEntry(r.signedEntry);
    return {
      version: r.version, parameters: p.parameters, didDocument: p.didDocument,
      prevHash: r.previousHash ?? null, nextKeyCommitments: parseNextKeyCommitments(r.newPublicKey),
      createdAt: r.createdAt ?? 0, digest: p.digest, signature: p.signature, witnessAttestations: [],
    } as unknown as RotationLogEntry;
  });
}

export const identityUuidOf = didToUuid;
