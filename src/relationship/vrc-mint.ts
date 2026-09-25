/**
 * Peer VRC minting — Step 12 extension.
 *
 * After a successful RFI/RFA handshake, each peer independently mints a
 * self-signed Verifiable Relationship Credential (VRC) and stores it in the
 * shared `credentials` table with `vc_type = 'vrc'`.
 *
 * Credential creation and DTG VC building are delegated to CredentialFactory.mint().
 * The claim-based digest is preserved for cross-node dedup in credential_digest.
 * The local agent's Ed25519 signature over the claim digest is stored in credential_signatures.
 */

import { sha256, signEd25519 } from '../crypto/primitives.js';
import { generateUuid } from '../db/uuid-helpers.js';
import type { DataSource } from '../db/data-source.js';
import type { IdentityResolver } from '../../agent-app/src/identity-resolver.js';
import type { RelationshipRecord, LocalIdentity } from './types.js';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PeerVrcClaim {
  type: 'peer-relationship';
  rfiDigest: string;
  rfaReplyDigest: string;
  localDid: string;
  remoteDid: string;
  establishedAt: number;
}

// ---------------------------------------------------------------------------
// mintPeerVrc
// ---------------------------------------------------------------------------

/**
 * Mint a self-signed peer-relationship VRC and store it in the credentials table.
 *
 * Only called after a bidirectional relationship is confirmed. The VRC proves
 * that the local agent participated in a successful RFI/RFA handshake with the
 * remote peer.
 *
 * Credential creation + DTG VC building is delegated to CredentialFactory.mint().
 *
 * @param dataSource  DataSource for the agent's SQLite database
 * @param resolver    IdentityResolver for mapping DIDs → integer FK IDs
 * @param identity    Local agent identity (for signing and issuer/subject FKs)
 * @param record      The relationship record with both rfiDigest and rfaReplyDigest
 */
export async function mintPeerVrc(params: {
  dataSource: DataSource;
  resolver: IdentityResolver;
  identity: LocalIdentity;
  record: RelationshipRecord;
}): Promise<{ success: boolean; w3cVcJson?: string; remoteDid?: string }> {
  const { dataSource, resolver, identity, record } = params;

  if (!record.rfiDigest || !record.rfaReplyDigest) {
    console.warn('[mintPeerVrc] Cannot mint VRC: missing rfiDigest or rfaReplyDigest.');
    return { success: false };
  }

  const local = resolver.lookupByDid(identity.did);
  const remote = resolver.lookupByDid(record.remoteDid);
  if (!local || !remote) {
    console.warn('[mintPeerVrc] Cannot mint VRC: identity not resolved for local or remote.');
    return { success: false };
  }

  const claim: PeerVrcClaim = {
    type: 'peer-relationship',
    rfiDigest: uint8ArrayToHex(record.rfiDigest),
    rfaReplyDigest: uint8ArrayToHex(record.rfaReplyDigest),
    localDid: identity.did,
    remoteDid: record.remoteDid,
    establishedAt: record.createdAt ?? Math.floor(Date.now() / 1000),
  };
  const claimJson = JSON.stringify(claim);
  const digest = sha256(new TextEncoder().encode(claimJson));
  const digestHex = uint8ArrayToHex(digest);

  const existing = await dataSource.get<{ id: number }>(
    `SELECT id FROM credentials WHERE issuer_identity_id = ? AND subject_identity_id = ? AND vc_type = 'vrc' AND credential_digest = ? LIMIT 1`,
    local.identityId, remote.identityId, digestHex,
  );
  if (existing) {
    console.log(`[mintPeerVrc] VRC already exists for ${record.remoteDid.slice(0, 12)}... (id=${existing.id})`);
    return { success: true, remoteDid: record.remoteDid };
  }

  const verificationMethod =
    identity.didDocument?.verificationMethod?.[0]?.id ?? `${identity.did}#key-1`;

  const { CredentialFactoryImpl } = await import('../services/credential-factory/credential-factory-impl.js');
  const factory = new CredentialFactoryImpl(dataSource);

  let credentialId: number;
  let w3cJson: string | null;
  try {
    const mintResult = await factory.mint({
      kind: 'RelationshipCredential',
      scenario: 'peer-verification',
      issuerDid: identity.did,
      subjectDid: record.remoteDid,
      claim: {
        relationshipType: 'peer-relationship',
        rfiDigest: claim.rfiDigest,
        rfaReplyDigest: claim.rfaReplyDigest,
        establishedAt: new Date(claim.establishedAt * 1000).toISOString(),
      },
      signerSecretKey: identity.signingKeyPair.secretKey,
      verificationMethod,
      extension: {
        issuerIdentityId: local.identityId,
        issuerIdentityUuid: local.identityUuid,
        subjectIdentityId: remote.identityId,
        subjectIdentityUuid: remote.identityUuid,
      },
    });
    credentialId = mintResult.credentialId;
    w3cJson = mintResult.w3cVcJson;

    await dataSource.run('UPDATE credentials SET credential_digest = ? WHERE id = ?', digestHex, credentialId);
    console.log(`[mintPeerVrc] DTG RelationshipCredential stored for ${record.remoteDid.slice(0, 12)}...`);
  } catch (err) {
    console.warn('[mintPeerVrc] Failed to mint via factory (non-fatal):', (err as Error)?.message ?? err);
    return { success: false };
  }

  const signature = signEd25519(digest, identity.signingKeyPair.secretKey);
  const didDocRow = await dataSource.get<{ id: number; uuid: string }>(
    'SELECT id, uuid FROM did_documents WHERE identity_id = ? AND is_primary = 1', local.identityId);
  const sigUuid = generateUuid();
  const sigNow = Math.floor(Date.now() / 1000);
  const credRow = await dataSource.get<{ uuid: string }>('SELECT uuid FROM credentials WHERE id = ?', credentialId);

  await dataSource.run(
    `INSERT INTO credential_signatures (credential_id, credential_uuid, signer_identity_id, signer_identity_uuid, signer_did_document_id, signer_did_document_uuid, signature, uuid, signed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    credentialId, credRow?.uuid ?? '', local.identityId, local.identityUuid,
    didDocRow?.id ?? null, didDocRow?.uuid ?? null, signature, sigUuid, sigNow);

  console.log(`[mintPeerVrc] Stored relationship handshake record for remote ${record.remoteDid.slice(0, 12)}... (credential_id=${credentialId})`);
  return { success: true, w3cVcJson: w3cJson ?? undefined, remoteDid: record.remoteDid };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function uint8ArrayToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
}
