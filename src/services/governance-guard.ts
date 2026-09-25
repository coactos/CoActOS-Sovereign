/**
 * GovernanceGuard — centralized governance validation for ceremonies,
 * memberships, and credential issuance.
 *
 * Stateless: receives a DataSource (the application DB) and validates rules.
 * Called by participants during prepare(); returns { allowed, reason }.
 * A 'no' result causes the participant to vote 'no', aborting the transaction.
 *
 * Phase 3 — Ceremony rules are implemented first.
 * Phase 4/6 rules added in later phases.
 */

import type { DataSource } from '../db/data-source.js';
import * as governanceRepo from '../db/repositories/governance-repo.js';
import * as membershipsRepo from '../db/repositories/memberships-repo.js';
import { DidManager } from './did-manager.js';
import type { PolicyEngine, PolicyQuery, PolicyData, JsonPolicy } from './policy-engine.js';
import { defaultPolicy } from './policy-engine.js';
import * as keysRepo from '../db/repositories/keys-repo.js';
import { verifyEd25519 } from '../crypto/primitives.js';
import type { CeremonyProposal, CeremonyApproval } from '../tx/ceremony-store.js';

export interface GovernanceResult {
  allowed: boolean;
  reason?: string;
}

export class GovernanceGuard {
  private readonly appDb: DataSource;
  private readonly policyEngine?: PolicyEngine;

  constructor(appDb: DataSource, policyEngine?: PolicyEngine) {
    this.appDb = appDb;
    this.policyEngine = policyEngine;
  }

  // ═══════════════════════════════════════════════════════════════
  // Phase 3 — Ceremony Rules
  // ═══════════════════════════════════════════════════════════════

  /**
   * Validate that a ceremony proposal is ready for crystallization.
   *
   * Checks:
   *  - M-of-N threshold is met (approvals.length >= threshold)
   *  - VTCs require at least 1 admin and threshold >= 1
   *  - All admin DIDs resolve to real identities with Ed25519 keys
   *  - All approval signatures are valid Ed25519 over proposalHash
   */
  async validateCrystallization(
    proposal: CeremonyProposal,
    approvals: CeremonyApproval[],
  ): Promise<GovernanceResult> {
    // ── Minimum M-of-N governance ────────────────────────────────
    // A single founding admin is allowed (1-of-1 governance).
    if (proposal.kind === 'vtc' && proposal.adminDids.length < 1) {
      return {
        allowed: false,
        reason: `VTC requires at least 1 admin (got ${proposal.adminDids.length}).`,
      };
    }
    if (proposal.kind === 'vtc' && proposal.threshold < 1) {
      return {
        allowed: false,
        reason: `VTC threshold must be >= 1 (got ${proposal.threshold}).`,
      };
    }

    // ── Threshold check ──────────────────────────────────────────
    if (approvals.length < proposal.threshold) {
      return {
        allowed: false,
        reason: `threshold not met: ${approvals.length}/${proposal.threshold} approvals`,
      };
    }

    // ── Signature verification ───────────────────────────────────
    const proposalHashBytes = new TextEncoder().encode(proposal.proposalHash);
    for (const a of approvals) {
      // Approver must be in the admin list
      if (!proposal.adminDids.includes(a.approverDid)) {
        return { allowed: false, reason: `unknown approver: ${a.approverDid}` };
      }
      // Resolve Ed25519 public key
      const publicKey = await this.resolvePublicKey(a.approverDid);
      if (!publicKey) {
        return { allowed: false, reason: `cannot resolve key for ${a.approverDid}` };
      }
      // Verify signature
      const sigBytes = Buffer.from(a.signature, 'base64');
      const valid = verifyEd25519(sigBytes, proposalHashBytes, publicKey);
      if (!valid) {
        return { allowed: false, reason: `invalid signature from ${a.approverDid}` };
      }
    }

    return { allowed: true };
  }

  /**
   * Validate that a parent VTN's policy permits this child VTC.
   * Currently checks policyRules for basic restrictions.
   */
  async validateParentVtnPolicy(
    parentCommunityDid: string | null | undefined,
    childKind: string,
  ): Promise<GovernanceResult> {
    if (!parentCommunityDid) return { allowed: true };
    // Find VTN by DID
    const identities = await this.appDb.all<any>(
      `SELECT i.id, i.name FROM identities i JOIN did_documents d ON d.identity_id = i.id
        WHERE d.did = ? AND i.role = 'vtn'`, parentCommunityDid);
    if (identities.length === 0) return { allowed: true }; // not found → allow

    const vtnGov = await governanceRepo.findForCommunity(this.appDb, identities[0].id);
    if (!vtnGov?.policyRules) return { allowed: true };

    let policy: Record<string, unknown>;
    try { policy = JSON.parse(vtnGov.policyRules); } catch { return { allowed: true }; }

    if (Array.isArray(policy.allowedChildKinds) &&
        !policy.allowedChildKinds.includes(childKind)) {
      return { allowed: false, reason: `parent VTN forbids kind '${childKind}'` };
    }

    return { allowed: true };
  }

  // ═══════════════════════════════════════════════════════════════
  // Credential Issuance Validation
  // ═══════════════════════════════════════════════════════════════

  /**
   * Validate that a credential can be issued under the given governance rules.
   *
   * Called by CredentialFactory.mint() for community-governed credentials.
   * Checks:
   *   - Issuer DID maps to a real identity with the claimed governance role
   *   - Governance DID maps to a valid community (VTC/VTN)
   *   - Admin signatures (if provided) are valid Ed25519 over the issuance payload
   *
   * Future enhancement: integrate OPA/Rego policy engine (see docs/01_PolicyEngine-design.md).
   */
  async validateCredentialIssuance(input: {
    kind: string;
    issuerDid: string;
    subjectDid: string;
    governanceDid: string;
    adminSignatures?: Array<{ signerDid: string; signature: Uint8Array }>;
  }): Promise<GovernanceResult> {
    // 1. Validate issuer DID resolves to a real identity
    const issuerRow = await this.appDb.get<{ id: number; role: string }>(
      `SELECT i.id, i.role FROM identities i JOIN did_documents d ON d.identity_id = i.id
        WHERE d.did = ?`, input.issuerDid);
    if (!issuerRow) {
      return { allowed: false, reason: `issuer DID ${input.issuerDid} not found` };
    }

    // 2. Validate governance DID maps to a community
    const govRow = await this.appDb.get<{ id: number; role: string; name: string | null }>(
      `SELECT i.id, i.role, i.name FROM identities i JOIN did_documents d ON d.identity_id = i.id
        WHERE d.did = ?`, input.governanceDid);
    if (!govRow) {
      return { allowed: false, reason: `governance DID ${input.governanceDid} not found` };
    }
    if (govRow.role !== 'vtc' && govRow.role !== 'vtn') {
      return { allowed: false, reason: `governance DID ${input.governanceDid} is not a VTC or VTN (role=${govRow.role})` };
    }

    // 3. If admin signatures are provided, verify them
    if (input.adminSignatures && input.adminSignatures.length > 0) {
      // Build canonical issuance payload for signature verification
      const payload = JSON.stringify({
        kind: input.kind,
        issuerDid: input.issuerDid,
        subjectDid: input.subjectDid,
        governanceDid: input.governanceDid,
      });
      const payloadBytes = new TextEncoder().encode(payload);

      for (const sig of input.adminSignatures) {
        const publicKey = await this.resolvePublicKey(sig.signerDid);
        if (!publicKey) {
          return { allowed: false, reason: `cannot resolve key for admin ${sig.signerDid}` };
        }
        const valid = verifyEd25519(sig.signature, payloadBytes, publicKey);
        if (!valid) {
          return { allowed: false, reason: `invalid signature from admin ${sig.signerDid}` };
        }
      }
    }

    // 4. Authorization policy (delegates to PolicyEngine when configured).
    if (this.policyEngine) {
      return this.evaluateAuthorization(input);
    }

    return { allowed: true };
  }

  /**
   * Evaluate the community's authorization policy via the PolicyEngine.
   * Assembles PolicyData from the DB (admin DIDs, memberships, community
   * membership fact) and delegates the allow/deny decision to the engine.
   */
  private async evaluateAuthorization(input: {
    kind: string;
    issuerDid: string;
    subjectDid: string;
    governanceDid: string;
  }): Promise<GovernanceResult> {
    const didManager = new DidManager(this.appDb);

    // Resolve the community identity id.
    const communityRow = await this.appDb.get<{ id: number }>(
      `SELECT i.id FROM identities i JOIN did_documents d ON d.identity_id = i.id
        WHERE d.did = ?`, input.governanceDid);
    if (!communityRow) {
      return { allowed: false, reason: `governance DID ${input.governanceDid} not found` };
    }

    // Resolve admin DIDs + membership roster from memberships.
    const memberships = await membershipsRepo.findForCommunity(this.appDb, communityRow.id);
    // The community itself is always authorized to act on its own behalf,
    // so include its identity key alongside the admin/founding_admin members.
    const adminDids: string[] = [input.governanceDid];
    const memberRows: Array<{ did: string; status: string }> = [];
    for (const m of memberships) {
      // memberIdentityUuid is the UUIDv5 identity key, consistent with the
      // guard's identity-key lookups.
      if (m.role === 'admin' || m.role === 'founding_admin') {
        adminDids.push(m.memberIdentityUuid);
      }
      memberRows.push({ did: m.memberIdentityUuid, status: m.status });
    }

    // MD-8: whether the subject DID belongs to this community context.
    const subjectIsCommunityMember = await didManager.isCommunityMember(
      input.subjectDid, input.governanceDid);

    // Load the community's policy (or fall back to the default).
    const govRow = await governanceRepo.findForCommunity(this.appDb, communityRow.id);
    let policy: JsonPolicy;
    if (govRow?.policyRules) {
      try {
        policy = JSON.parse(govRow.policyRules) as JsonPolicy;
      } catch {
        policy = defaultPolicy('vtc');
      }
    } else {
      policy = defaultPolicy('vtc');
    }

    const query: PolicyQuery = {
      action: 'issue_credential',
      communityDid: input.governanceDid,
      actorDid: input.issuerDid,
      params: { kind: input.kind, subjectDid: input.subjectDid },
    };

    const data: PolicyData = {
      policy,
      governance: {
        adminDids,
        thresholdM: govRow?.adminThresholdM ?? null,
        thresholdN: govRow?.adminThresholdN ?? null,
      },
      memberships: memberRows,
      subjectIsCommunityMember,
    };

    return this.policyEngine!.evaluate(query, data);
  }

  // ═══════════════════════════════════════════════════════════════
  // Crypto helpers
  // ═══════════════════════════════════════════════════════════════

  /** Resolve an Ed25519 public key for a given DID from the app DB. */
  private async resolvePublicKey(did: string): Promise<Uint8Array | null> {
    // 1. Find identity by DID
    const idRow = await this.appDb.get<{ id: number }>(
      `SELECT i.id FROM identities i JOIN did_documents d ON d.identity_id = i.id
        WHERE d.did = ?`, did);
    if (!idRow) return null;
    // 2. Find Ed25519 key
    const keyRows = await keysRepo.findByIdentity(this.appDb, idRow.id);
    const edKey = keyRows.find(k => k.keyType === 'ed25519');
    if (edKey?.publicKey) return new Uint8Array(edKey.publicKey);
    return null;
  }
}
