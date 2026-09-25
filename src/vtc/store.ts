/**
 * VtcStore — VTC governance + VRC credential persistence using the shared
 * FPN migration tables `governance` (0007) and `credentials` (0009).
 *
 * ## Mapping
 *
 * | Old agent table       | Shared migration table | Key FK                        |
 * |-----------------------|------------------------|-------------------------------|
 * | vtc_governance_docs   | governance             | community_identity_id → VTC   |
 * | vrcs                  | credentials            | issuer_identity_id → VTC,     |
 * |                       |                        | subject_identity_id → subject |
 *
 * VID/DID strings are resolved to identity_id integers via IdentityResolver.
 * Agent-specific payloads (admin VIDs, allowed claim types, JSON claims,
 * digests, signatures) are stored in TEXT columns (policy_rules, claim,
 * credential_digest) and credential_signatures.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { IdentityResolver } from '../../agent-app/src/identity-resolver.js';
import type { Vrc, VrcClaim, VrcSignature, VtcGovernanceDoc } from './types.js';
import { generateUuid } from '../db/uuid-helpers.js';
import { sha256 } from '../crypto/primitives.js';

// ---------------------------------------------------------------------------
// Row types (raw migration-table rows)
// ---------------------------------------------------------------------------

interface GovernanceRow {
  id: number;
  community_identity_id: number;
  community_identity_uuid: string;
  admin_threshold_m: number | null;
  admin_threshold_n: number | null;
  policy_rules: string | null;
  uuid: string;
  updated_at: number | null;
}

interface CredentialRow {
  id: number;
  vc_type: string;
  issuer_identity_id: number;
  subject_identity_id: number;
  claim: string | null;
  status: string;
  threshold_required: number | null;
  valid_from: number;
  valid_until: number | null;
  credential_digest: string | null;
  uuid: string;
  created_at: number | null;
}

interface SignatureRow {
  id: number;
  credential_id: number;
  credential_uuid: string;
  signer_identity_id: number;
  signer_identity_uuid: string;
  signature: Buffer | Uint8Array;
  uuid: string;
  signed_at: number | null;
}

// ---------------------------------------------------------------------------
// Serialization
// ---------------------------------------------------------------------------

function deserializeSignatures(rows: SignatureRow[]): VrcSignature[] {
  return rows.map(r => ({
    signerVid: r.signer_identity_uuid,
    signature: new Uint8Array(r.signature),
  }));
}

function serializeGovernancePolicy(doc: VtcGovernanceDoc): string {
  return JSON.stringify({
    name: doc.name,
    adminVids: doc.adminVids,
    threshold: doc.threshold,
    allowedClaimTypes: doc.allowedClaimTypes,
    digest: Buffer.from(doc.digest).toString('base64'),
  });
}

function governanceRowToDoc(row: GovernanceRow, vtcDid: string): VtcGovernanceDoc {
  const policy = JSON.parse(row.policy_rules ?? '{}');
  return {
    vtcVid: vtcDid,
    vtcDid,
    name: policy.name ?? '',
    // Use admin names for display, falling back to adminVids (UUIDs) then adminUuids
    adminVids: policy.adminNames ?? policy.adminVids ?? [],
    threshold: policy.threshold ?? 0,
    allowedClaimTypes: policy.allowedClaimTypes ?? [],
    digest: policy.digest ? new Uint8Array(Buffer.from(policy.digest, 'base64')) : new Uint8Array(0),
    signatures: [],
    createdAt: row.updated_at ?? 0,
  };
}

function credentialRowToVrc(
  row: CredentialRow,
  issuerDid: string,
  subjectDid: string,
  sigRows: SignatureRow[],
): Vrc {
  return {
    subjectVid: subjectDid,
    issuerVid: issuerDid,
    claim: JSON.parse(row.claim ?? '{}') as VrcClaim,
    issuedAt: row.valid_from,
    expiresAt: row.valid_until ?? undefined,
    digest: row.credential_digest
      ? new Uint8Array(Buffer.from(row.credential_digest, 'base64'))
      : new Uint8Array(0),
    signatures: deserializeSignatures(sigRows),
  };
}

// ---------------------------------------------------------------------------
// VtcStore
// ---------------------------------------------------------------------------

export class VtcStore {
  private readonly db: DatabaseSync;
  private readonly resolver: IdentityResolver;

  constructor(db: DatabaseSync, resolver: IdentityResolver) {
    this.db = db;
    this.resolver = resolver;
  }

  // ---------------------------------------------------------------------------
  // Governance docs (→ governance table)
  // ---------------------------------------------------------------------------

  saveGovernanceDoc(doc: VtcGovernanceDoc, kind: 'vtc' | 'vtn' = 'vtc'): void {
    const vtc = this.resolver.resolveRemoteIdentity({
      did: doc.vtcDid,
      method: 'peer4', // VTCs use did:peer:4 by convention
      name: doc.name,
      // The community identity must be tagged 'vtc'/'vtn' (not the default
      // 'vta') so listCommunitiesFromDb() and the utility-server mirror can
      // find it. The co-admin receive path already stores role='vtc'.
      role: kind,
    });
    console.log(
      `[vtc:store] saving governance doc for ${doc.vtcDid.slice(0, 16)}... ` +
      `(identityId=${vtc.identityId}, admins=${doc.adminVids.length}, threshold=${doc.threshold})`,
    );

    this.db.prepare(`
      INSERT INTO governance
        (community_identity_id, community_identity_uuid, admin_threshold_m, admin_threshold_n,
         policy_rules, uuid, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, unixepoch())
      ON CONFLICT(community_identity_id) DO UPDATE SET
        admin_threshold_m = excluded.admin_threshold_m,
        admin_threshold_n = excluded.admin_threshold_n,
        policy_rules = excluded.policy_rules,
        updated_at = unixepoch()
    `).run(
      vtc.identityId,
      vtc.identityUuid,
      doc.threshold,
      doc.adminVids.length,
      serializeGovernancePolicy(doc),
      generateUuid(),
    );
  }

  getGovernanceDoc(vtcDid: string): VtcGovernanceDoc | undefined {
    const vtc = this.resolver.lookupByDid(vtcDid);
    if (!vtc) return undefined;

    const row = this.db.prepare(`
      SELECT * FROM governance WHERE community_identity_id = ?
    `).get(vtc.identityId) as GovernanceRow | undefined;

    return row ? governanceRowToDoc(row, vtcDid) : undefined;
  }

  listGovernanceDocs(): VtcGovernanceDoc[] {
    const rows = this.db.prepare(`
      SELECT g.*, COALESCE(dd.did, g.community_identity_uuid) AS vtcDid
      FROM governance g
      LEFT JOIN did_documents dd ON dd.identity_id = g.community_identity_id AND dd.is_primary = 1
      ORDER BY g.updated_at ASC
    `).all() as unknown as (GovernanceRow & { vtcDid: string })[];

    return rows.map(r => governanceRowToDoc(r, r.vtcDid));
  }

  /**
   * Upsert a VTC/VTN governance doc received from a remote utility server.
   * Uses the identity UUID from the payload — the canonical distributed key.
   */
  upsertRemoteVtc(params: {
    identityId: number;
    identityUuid: string;
    did: string;
    name: string;
    role: string;
    adminThresholdM: number;
    adminThresholdN: number;
    parentCommunityId: number | null;
    adminUuids: string[];
  }): void {
    // Ensure the community identity exists locally with proper role
    this.resolver.resolveRemoteIdentity({
      did: params.did,
      method: 'peer4',
      name: params.name,
      role: params.role,
    });

    const policyJson = JSON.stringify({
      name: params.name,
      role: params.role,
      adminUuids: params.adminUuids,
      threshold: params.adminThresholdM,
      parentCommunityId: params.parentCommunityId,
      source: 'remote',
    });

    this.db.prepare(`
      INSERT INTO governance
        (community_identity_id, community_identity_uuid, admin_threshold_m, admin_threshold_n,
         policy_rules, uuid, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, unixepoch())
      ON CONFLICT(community_identity_id) DO UPDATE SET
        admin_threshold_m = excluded.admin_threshold_m,
        admin_threshold_n = excluded.admin_threshold_n,
        policy_rules = excluded.policy_rules,
        updated_at = unixepoch()
    `).run(
      params.identityId,
      params.identityUuid,
      params.adminThresholdM,
      params.adminThresholdN,
      policyJson,
      generateUuid(),
    );
  }

  // ---------------------------------------------------------------------------
  // VRCs (→ credentials + credential_signatures tables)
  // ---------------------------------------------------------------------------

  saveVrc(vrc: Vrc, dtgW3cJson?: string): void {
    // Resolve issuer (VTC) and subject (VTA) identities.
    const issuer = this.resolver.resolveRemoteIdentity({
      did: vrc.issuerVid,
      method: 'peer4',
    });
    const subject = this.resolver.resolveRemoteIdentity({
      did: vrc.subjectVid,
      method: 'peer4',
    });

    const credUuid = generateUuid();
    const digestStr = Buffer.from(vrc.digest).toString('base64');

    const credResult = this.db.prepare(`
      INSERT INTO credentials
        (vc_type, issuer_identity_id, issuer_identity_uuid,
         subject_identity_id, subject_identity_uuid,
         claim, status, valid_from, valid_until, credential_digest,
         uuid, created_at)
      VALUES ('vrc', ?, ?, ?, ?, ?, 'issued', ?, ?, ?, ?, unixepoch())
    `).run(
      issuer.identityId, issuer.identityUuid,
      subject.identityId, subject.identityUuid,
      JSON.stringify(vrc.claim),
      vrc.issuedAt,
      vrc.expiresAt ?? null,
      digestStr,
      credUuid,
    );
    const credentialId = Number(credResult.lastInsertRowid);

    // Insert credential_signatures.
    for (const sig of vrc.signatures) {
      const signer = this.resolver.resolveRemoteIdentity({
        did: sig.signerVid,
        method: 'peer4',
      });
      this.db.prepare(`
        INSERT INTO credential_signatures
          (credential_id, credential_uuid, signer_identity_id, signer_identity_uuid,
           signer_did_document_id, signer_did_document_uuid,
           signature, uuid, signed_at)
        VALUES (
          ?, ?, ?, ?,
          NULL, NULL,
          ?, ?, unixepoch()
        )
      `).run(credentialId, credUuid, signer.identityId, signer.identityUuid, sig.signature, generateUuid());
    }

    // Store DTG W3C VC JSON if provided
    if (dtgW3cJson) {
      this.db.prepare('UPDATE credentials SET w3c_vc_json = ? WHERE uuid = ?')
        .run(dtgW3cJson, credUuid);
    }
  }

  getVrc(subjectDid: string, issuerDid: string, claimType: string): Vrc | undefined {
    const issuer = this.resolver.lookupByDid(issuerDid);
    const subject = this.resolver.lookupByDid(subjectDid);
    if (!issuer || !subject) return undefined;

    const row = this.db.prepare(`
      SELECT c.* FROM credentials c
      WHERE c.issuer_identity_id = ? AND c.subject_identity_id = ?
        AND json_extract(c.claim, '$.type') = ?
    `).get(issuer.identityId, subject.identityId, claimType) as CredentialRow | undefined;

    if (!row) return undefined;

    const sigRows = this.db.prepare(`
      SELECT * FROM credential_signatures WHERE credential_uuid = ?
    `).all(row.uuid) as unknown as SignatureRow[];

    return credentialRowToVrc(row, issuerDid, subjectDid, sigRows);
  }

  listVrcsForSubject(subjectDid: string): Vrc[] {
    const subject = this.resolver.lookupByDid(subjectDid);
    if (!subject) return [];

    const rows = this.db.prepare(`
      SELECT c.*, ddi.did AS issuerDid, dds.did AS subjectDid
      FROM credentials c
      JOIN did_documents ddi ON ddi.identity_id = c.issuer_identity_id AND ddi.is_primary = 1
      JOIN did_documents dds ON dds.identity_id = c.subject_identity_id AND dds.is_primary = 1
      WHERE c.subject_identity_id = ?
      ORDER BY c.valid_from ASC
    `).all(subject.identityId) as unknown as (CredentialRow & { issuerDid: string; subjectDid: string })[];

    return rows.map(r => {
      const sigRows = this.db.prepare(`
        SELECT * FROM credential_signatures WHERE credential_uuid = ?
      `).all(r.uuid) as unknown as SignatureRow[];
      return credentialRowToVrc(r, r.issuerDid, r.subjectDid, sigRows);
    });
  }

  /**
   * Find all identity UUIDs that have an established VRC with the given identity.
   * Queries BOTH the relationships table (bidirectional + established) AND the
   * credentials table (vc_type='vrc' + status='issued'), then resolves any
   * tsp-bridge UUIDs to real VTA UUIDs via the keys table Ed25519 key join.
   *
   * This mirrors the utility server's findEstablishedVrcIdentityUuids() in
   * relationships-repo.ts, adapted for the agent's synchronous SQLite.
   *
   * @param identityDid — The local agent's DID string
   * @returns Array of identity UUIDs (as UUIDv5 strings) for VTAs with established VRCs
   */
  findEstablishedVrcPeerUuids(identityDid: string): string[] {
    const identity = this.resolver.lookupByDid(identityDid);
    if (!identity) {
      console.warn(`[VtcStore] findEstablishedVrcPeerUuids: identity not found for DID ${identityDid.slice(0, 20)}...`);
      return [];
    }

    const identityUuid = identity.identityUuid;
    console.log(`[VtcStore] findEstablishedVrcPeerUuids: looking for VRC peers of uuid=${identityUuid.slice(0, 12)}...`);

    // 1. Relationships table: bidirectional, established
    const relRows = this.db.prepare(`
      SELECT
        CASE
          WHEN local_identity_uuid = ? THEN remote_identity_uuid
          ELSE local_identity_uuid
        END as remote_uuid
      FROM relationships
      WHERE (local_identity_uuid = ? OR remote_identity_uuid = ?)
        AND direction = 'bidirectional'
        AND status = 'established'
    `).all(identityUuid, identityUuid, identityUuid) as { remote_uuid: string }[];

    console.log(`[VtcStore] relationships query: ${relRows.length} results`);

    // 2. Credentials table: vrc type, issued status
    const credRows = this.db.prepare(`
      SELECT
        CASE
          WHEN issuer_identity_uuid = ? THEN subject_identity_uuid
          ELSE issuer_identity_uuid
        END as remote_uuid
      FROM credentials
      WHERE (issuer_identity_uuid = ? OR subject_identity_uuid = ?)
        AND vc_type = 'vrc'
        AND status = 'issued'
    `).all(identityUuid, identityUuid, identityUuid) as { remote_uuid: string }[];

    console.log(`[VtcStore] credentials query: ${credRows.length} results`);

    // Union dedup
    const seen = new Set<string>();
    for (const r of relRows) seen.add(r.remote_uuid);
    for (const r of credRows) seen.add(r.remote_uuid);

    // Resolve tsp-bridge UUIDs to real VTA UUIDs via shared Ed25519 key.
    // A tsp-bridge fake identity has peer_id IS NULL and no real VTA data.
    // The keys table links both the fake and real rows via their shared Ed25519 pubkey.
    const resolvedUuids = new Set<string>();
    for (const candidateUuid of seen) {
      // Check if this is a real VTA (has peer_id, role=vta)
      const vtaRow = this.db.prepare(
        'SELECT uuid FROM identities WHERE uuid = ? AND role = ? AND peer_id IS NOT NULL',
      ).get(candidateUuid, 'vta') as { uuid: string } | undefined;
      if (vtaRow) {
        resolvedUuids.add(vtaRow.uuid);
        continue;
      }
      // Not a real VTA — try to resolve via Ed25519 key match
      const real = this.db.prepare(`
        SELECT i.uuid FROM identities i
        JOIN keys k ON k.identity_id = i.id
        JOIN keys k2 ON k2.public_key = k.public_key AND k2.key_type = 'ed25519'
        JOIN identities i2 ON i2.id = k2.identity_id
        WHERE i2.uuid = ? AND i.role = 'vta' AND i.peer_id IS NOT NULL
        ORDER BY i.id
        LIMIT 1
      `).get(candidateUuid) as { uuid: string } | undefined;
      if (real) {
        resolvedUuids.add(real.uuid);
      }
    }

    const result = [...resolvedUuids];
    console.log(`[VtcStore] findEstablishedVrcPeerUuids: ${result.length} resolved UUIDs from ${seen.size} candidates`);
    return result;
  }

  /**
   * Check whether an established VRC exists between two identities (by DID).
   * Checks BOTH the relationships table AND the credentials table.
   */
  hasEstablishedVrcBetween(didA: string, didB: string): boolean {
    const a = this.resolver.lookupByDid(didA);
    const b = this.resolver.lookupByDid(didB);
    if (!a || !b) return false;

    const uuidA = a.identityUuid;
    const uuidB = b.identityUuid;

    // 1. Relationships table
    const relRow = this.db.prepare(`
      SELECT COUNT(*) as cnt FROM relationships
      WHERE ((local_identity_uuid = ? AND remote_identity_uuid = ?)
          OR (local_identity_uuid = ? AND remote_identity_uuid = ?))
        AND direction = 'bidirectional'
        AND status = 'established'
    `).get(uuidA, uuidB, uuidB, uuidA) as { cnt: number };
    if ((relRow?.cnt ?? 0) > 0) return true;

    // 2. Credentials table
    const credRow = this.db.prepare(`
      SELECT COUNT(*) as cnt FROM credentials
      WHERE ((issuer_identity_uuid = ? AND subject_identity_uuid = ?)
          OR (issuer_identity_uuid = ? AND subject_identity_uuid = ?))
        AND vc_type = 'vrc'
        AND status = 'issued'
    `).get(uuidA, uuidB, uuidB, uuidA) as { cnt: number };
    return (credRow?.cnt ?? 0) > 0;
  }

  listVrcsForIssuer(issuerDid: string): Vrc[] {
    const issuer = this.resolver.lookupByDid(issuerDid);
    if (!issuer) return [];

    const rows = this.db.prepare(`
      SELECT c.*, ddi.did AS issuerDid, dds.did AS subjectDid
      FROM credentials c
      JOIN did_documents ddi ON ddi.identity_id = c.issuer_identity_id AND ddi.is_primary = 1
      JOIN did_documents dds ON dds.identity_id = c.subject_identity_id AND dds.is_primary = 1
      WHERE c.issuer_identity_id = ?
      ORDER BY c.valid_from ASC
    `).all(issuer.identityId) as unknown as (CredentialRow & { issuerDid: string; subjectDid: string })[];

    return rows.map(r => {
      const sigRows = this.db.prepare(`
        SELECT * FROM credential_signatures WHERE credential_uuid = ?
      `).all(r.uuid) as unknown as SignatureRow[];
      return credentialRowToVrc(r, r.issuerDid, r.subjectDid, sigRows);
    });
  }

  /**
   * Store a DTG W3C VC JSON received from a remote peer (VRC replication).
   * If a credential with the same digest already exists, it is skipped (idempotent).
   *
   * @param w3cVcJson — The W3C VC JSON string (DTG RelationshipCredential envelope)
   * @param issuerDid — The issuer's DID (the remote peer who sent this VRC)
   * @param subjectDid — The subject's DID (the local agent receiving this VRC)
   */
  storeReceivedDtgVrc(
    w3cVcJson: string,
    issuerDid: string,
    subjectDid: string,
    issuerIdentity?: Record<string, unknown>,
  ): void {
    // Compute digest from the W3C VC JSON for dedup
    const digestBytes = sha256(new TextEncoder().encode(w3cVcJson));
    const digestHex = Array.from(digestBytes).map(b => b.toString(16).padStart(2, '0')).join('');

    // Check for existing credential with this digest (idempotent)
    const existing = this.db.prepare(
      'SELECT id FROM credentials WHERE credential_digest = ? AND vc_type = ?',
    ).get(digestHex, 'vrc') as { id: number } | undefined;
    if (existing) return;

    // Resolve issuer and subject identities. The issuer's record travels with
    // the VRC (issuerIdentity) so the receiver copies the sender's full
    // `identities` row into its local table. storeRemoteIdentityCopy upserts
    // by the record's own UUID (the canonical selection key), preserves every
    // field, and forces custody='remote' (the receiver does not own the record).
    const issuer = issuerIdentity
      ? this.resolver.storeRemoteIdentityCopy(issuerIdentity as never)
      : this.resolver.resolveRemoteIdentity({
          did: issuerDid,
          method: 'peer4',
        });
    const subject = this.resolver.resolveRemoteIdentity({
      did: subjectDid,
      method: 'peer4',
    });

    const now = Math.floor(Date.now() / 1000);
    const rowUuid = generateUuid();

    // Extract claim from W3C VC if possible
    let claimJson = '{}';
    try {
      const vc = JSON.parse(w3cVcJson);
      if (vc.credentialSubject && typeof vc.credentialSubject === 'object') {
        const { id, ...claimRest } = vc.credentialSubject as Record<string, unknown>;
        claimJson = JSON.stringify(claimRest);
      }
    } catch { /* non-JSON — store empty claim */ }

    this.db.prepare(`
      INSERT INTO credentials
        (vc_type, issuer_identity_id, issuer_identity_uuid,
         subject_identity_id, subject_identity_uuid,
         w3c_vc_json, claim, status, valid_from, valid_until,
         credential_digest, uuid, created_at)
      VALUES ('vrc', ?, ?, ?, ?, ?, ?, 'issued', ?, NULL, ?, ?, ?)
    `).run(
      issuer.identityId, issuer.identityUuid,
      subject.identityId, subject.identityUuid,
      w3cVcJson,
      claimJson,
      now,
      digestHex,
      rowUuid,
      now,
    );

    console.log(
      `[VtcStore] Stored received peer VRC from ${issuerDid.slice(0, 12)}... to ${subjectDid.slice(0, 12)}...`,
    );
  }
}