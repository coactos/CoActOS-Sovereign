/**
 * DidManager — creates and manages context-scoped DIDs.
 *
 * Each context-scoped DID is a did:peer:4 with is_primary=0, linked to the
 * caller's root identity. The root identity (did:scid:vh) remains is_primary=1.
 *
 * Context types:
 *   C-DID — community (one per VTC/VTN)
 *   M-DID — member (one per identity+community pair)
 *   R-DID — relationship (one per relationship edge)
 *   P-DID — persona (one per profile)
 */

import type { DataSource } from '../db/data-source.js';
import { createDidPeer4 } from '../did/create.js';
import { generateUuid } from '../db/uuid-helpers.js';
import * as identitiesRepo from '../db/repositories/identities-repo.js';
import * as didDocumentsRepo from '../db/repositories/did-documents-repo.js';
import * as keysRepo from '../db/repositories/keys-repo.js';

export type DidContext =
  | { type: 'community'; communityIdentityId: number }
  | { type: 'relationship'; relationshipId: number }
  | { type: 'persona'; profileId: number };

export interface CreateContextDidResult {
  did: string;
  didDocumentId: number;
  identityUuid: string;
  signingKeyPair: { secretKey: Uint8Array; publicKey: Uint8Array };
}

export class DidManager {
  private readonly db: DataSource;

  constructor(db: DataSource) {
    this.db = db;
  }

  /** Create a C-DID for a newly founded VTC/VTN. */
  async createCommunityDid(communityIdentityId: number): Promise<CreateContextDidResult> {
    const peer4 = await createDidPeer4();
    const identity = await identitiesRepo.findById(this.db, communityIdentityId);
    const identityUuid = identity?.uuid ?? generateUuid();

    const didDocumentId = await didDocumentsRepo.create(this.db, {
      identityId: communityIdentityId,
      identityUuid,
      did: peer4.did,
      method: 'did:peer:4',
      documentJson: JSON.stringify(peer4.document),
      isPrimary: false,
      contextType: 'community',
      contextRefId: communityIdentityId,
    });

    await keysRepo.create(this.db, {
      identityId: communityIdentityId,
      identityUuid,
      didDocumentId,
      keyType: 'ed25519',
      publicKey: Buffer.from(peer4.signingKeyPair.publicKey),
    });

    return { did: peer4.did, didDocumentId, identityUuid, signingKeyPair: peer4.signingKeyPair };
  }

  /** Create an M-DID for a member joining a community. */
  async createMemberDid(
    memberIdentityId: number,
    communityIdentityId: number,
  ): Promise<CreateContextDidResult> {
    const peer4 = await createDidPeer4();
    const member = await identitiesRepo.findById(this.db, memberIdentityId);
    const identityUuid = member?.uuid ?? generateUuid();

    const didDocumentId = await didDocumentsRepo.create(this.db, {
      identityId: memberIdentityId,
      identityUuid,
      did: peer4.did,
      method: 'did:peer:4',
      documentJson: JSON.stringify(peer4.document),
      isPrimary: false,
      contextType: 'community',
      contextRefId: communityIdentityId,
    });

    await keysRepo.create(this.db, {
      identityId: memberIdentityId,
      identityUuid,
      didDocumentId,
      keyType: 'ed25519',
      publicKey: Buffer.from(peer4.signingKeyPair.publicKey),
    });

    return { did: peer4.did, didDocumentId, identityUuid, signingKeyPair: peer4.signingKeyPair };
  }

  /** Create an R-DID for a pairwise relationship. */
  async createRelationshipDid(
    identityId: number,
    relationshipId: number,
  ): Promise<CreateContextDidResult> {
    const peer4 = await createDidPeer4();
    const identity = await identitiesRepo.findById(this.db, identityId);
    const identityUuid = identity?.uuid ?? generateUuid();

    const didDocumentId = await didDocumentsRepo.create(this.db, {
      identityId,
      identityUuid,
      did: peer4.did,
      method: 'did:peer:4',
      documentJson: JSON.stringify(peer4.document),
      isPrimary: false,
      contextType: 'relationship',
      contextRefId: relationshipId,
    });

    await keysRepo.create(this.db, {
      identityId,
      identityUuid,
      didDocumentId,
      keyType: 'ed25519',
      publicKey: Buffer.from(peer4.signingKeyPair.publicKey),
    });

    return { did: peer4.did, didDocumentId, identityUuid, signingKeyPair: peer4.signingKeyPair };
  }

  /** Create a P-DID for a persona profile. */
  async createPersonaDid(
    identityId: number,
    profileId: number,
  ): Promise<CreateContextDidResult> {
    const peer4 = await createDidPeer4();
    const identity = await identitiesRepo.findById(this.db, identityId);
    const identityUuid = identity?.uuid ?? generateUuid();

    const didDocumentId = await didDocumentsRepo.create(this.db, {
      identityId,
      identityUuid,
      did: peer4.did,
      method: 'did:peer:4',
      documentJson: JSON.stringify(peer4.document),
      isPrimary: false,
      contextType: 'persona',
      contextRefId: profileId,
    });

    await keysRepo.create(this.db, {
      identityId,
      identityUuid,
      didDocumentId,
      keyType: 'ed25519',
      publicKey: Buffer.from(peer4.signingKeyPair.publicKey),
    });

    return { did: peer4.did, didDocumentId, identityUuid, signingKeyPair: peer4.signingKeyPair };
  }

  /** Resolve which DID to use for a given (identity, context) pair. */
  async resolveDid(identityId: number, context?: DidContext): Promise<string> {
    if (!context) {
      const doc = await didDocumentsRepo.findPrimaryForIdentity(this.db, identityId);
      if (!doc) throw new Error(`No primary DID for identity ${identityId}`);
      return doc.did;
    }

    const rows = await this.db.all<import('../db/repositories/did-documents-repo.js').DidDocumentRow>(
      `SELECT * FROM did_documents WHERE identity_id = ? AND context_type = ? AND context_ref_id = ? AND status = 'active' LIMIT 1`,
      identityId, context.type, this.contextRefId(context),
    );
    if (rows.length > 0) return rows[0].did;

    const doc = await didDocumentsRepo.findPrimaryForIdentity(this.db, identityId);
    if (!doc) throw new Error(`No primary DID for identity ${identityId}`);
    return doc.did;
  }

  /** Resolve a context-scoped DID back to its root identity. */
  async resolveRootIdentity(contextDid: string): Promise<{
    identityId: number;
    rootDid: string;
    context?: DidContext;
  } | null> {
    const doc = await didDocumentsRepo.findByRealDid(this.db, contextDid);
    if (!doc) return null;

    const primary = await didDocumentsRepo.findPrimaryForIdentity(this.db, doc.identityId);
    if (!primary) return null;

    let context: DidContext | undefined;
    if (doc.contextType && doc.contextRefId != null) {
      context = { type: doc.contextType as DidContext['type'], [this.contextRefKey(doc.contextType)]: doc.contextRefId } as DidContext;
    }

    return { identityId: doc.identityId, rootDid: primary.did, context };
  }

  /** List all context DIDs for an identity. */
  async listContextDids(identityId: number): Promise<Array<{ did: string; context: DidContext }>> {
    const rows = await this.db.all<import('../db/repositories/did-documents-repo.js').DidDocumentRow>(
      `SELECT * FROM did_documents WHERE identity_id = ? AND context_type IS NOT NULL AND status = 'active' ORDER BY id`,
      identityId,
    );
    return rows
      .filter(r => r.contextType && r.contextRefId != null)
      .map(r => ({
        did: r.did,
        context: { type: r.contextType as DidContext['type'], [this.contextRefKey(r.contextType!)]: r.contextRefId } as DidContext,
      }));
  }

  /** Check if a DID belongs to a specific community context. */
  async isCommunityMember(did: string, communityDid: string): Promise<boolean> {
    const community = await didDocumentsRepo.findByRealDid(this.db, communityDid);
    if (!community) return false;

    const rows = await this.db.all<{ id: number }>(
      `SELECT id FROM did_documents WHERE did = ? AND context_type = 'community' AND context_ref_id = ? AND status = 'active'`,
      did, community.identityId,
    );
    return rows.length > 0;
  }

  private contextRefId(context: DidContext): number {
    switch (context.type) {
      case 'community': return context.communityIdentityId;
      case 'relationship': return context.relationshipId;
      case 'persona': return context.profileId;
    }
  }

  private contextRefKey(contextType: string): string {
    switch (contextType) {
      case 'community': return 'communityIdentityId';
      case 'relationship': return 'relationshipId';
      case 'persona': return 'profileId';
      default: return 'communityIdentityId';
    }
  }
}
