/**
 * Service: VTC/VTN creation (Scenario 4 — "Create a Verified Trust
 * Community"). See mockup/vtc-create.html.
 *
 * A VTC/VTN is itself an `identities` row (role='vtc'|'vtn',
 * subject_kind=NULL — it's a governance construct, not a subject),
 * governed by a set of founding admins under an M-of-N co-signing
 * threshold recorded in `governance`. Founding admins become
 * `memberships` rows (role='founding_admin', status='active') rather
 * than a flat array on the community itself — no VMC credential is
 * required at creation time (mirrors the mockup's simplicity; the
 * existing join/approve flow already handles VMC issuance for later
 * joiners). A `status_lists` row (purpose='revocation') is minted
 * alongside it, with reserved decoy indices 0-3 pre-flipped so a new
 * community's first real member isn't identifiable by slot position.
 *
 * VTC creation allows a single founding admin (1-of-1 governance), or
 * multiple founding admins who have mutual bidirectional VRCs. VTN
 * creation permits single-operator bootstrap; VTNs follow a separate
 * genesis ceremony disconnected from the VTC ceremony.
 *
 * Scenario 9 — "VTNs & Nested Communities" (see mockup/vtn-network.html
 * and docs/cross-layer-integration-plan.md Decision 2.8) extends this
 * module with affiliate/unaffiliate, hierarchy view, and effective-policy
 * resolution: a VTN is the same identities-row shape as a VTC (role='vtn'
 * instead of 'vtc'), and a VTC affiliates with a VTN simply by setting its
 * own governance.parent_community_id to the VTN's identity id. A VTN can
 * also admit unaligned individual members directly (a memberships row
 * with community_identity_id pointing at the VTN, exactly like a VTC
 * membership).
 */

import type { DataSource } from '../db/data-source.js';

import * as identitiesRepo from '../db/repositories/identities-repo.js';
import type { Identity, IdentityRole } from '../db/repositories/identities-repo.js';
import * as governanceRepo from '../db/repositories/governance-repo.js';
import type { GovernanceRow } from '../db/repositories/governance-repo.js';
import * as membershipsRepo from '../db/repositories/memberships-repo.js';
import type { MembershipRow } from '../db/repositories/memberships-repo.js';
import * as statusListsRepo from '../db/repositories/status-lists-repo.js';
import type { StatusListRow } from '../db/repositories/status-lists-repo.js';
import * as relationshipsRepo from '../db/repositories/relationships-repo.js';
import { DidPeer4Method } from '../did/did-peer4-method.js';
import { generateUuid } from '../db/uuid-helpers.js';
import { DidManager } from './did-manager.js';

export class CreateVtcValidationError extends Error {}
export class CreateVtcNotFoundError extends Error {}
export class CreateVtcConflictError extends Error {}

/** Reserved decoy slot indices, pre-flipped at mint so a community's first real member isn't identifiable by slot position. */
const RESERVED_DECOY_INDICES = [0, 1, 2, 3];

export type VtcKind = 'vtc' | 'vtn';

/** Known DTG credential types for VTC governance. RCards are excluded —
 *  they are a data format derived from profile claims, not a credential type. */
export const CREDENTIAL_TYPES = [
  { code: 'VRC', label: 'Verified Relationship Credential' },
  { code: 'VMC', label: 'Verified Membership Credential' },
  { code: 'VWC', label: 'Verified Witness Credential' },
  { code: 'VIC', label: 'Verified Invitation Credential' },
  { code: 'VPC', label: 'Verified Persona Credential' },
  { code: 'VEC', label: 'Verified Endorsement Credential' },
] as const;

export type CredentialTypeCode = typeof CREDENTIAL_TYPES[number]['code'];

/** Validate that a credential type is known or a custom x-prefixed type. */
export function validateCredentialType(credType: string): boolean {
  const knownCodes: Set<string> = new Set(CREDENTIAL_TYPES.map((t) => t.code));
  return knownCodes.has(credType) || credType.startsWith('x-');
}

/**
 * Check whether a community name is available.
 *
 * Case-insensitive lookup over VTC + VTN identities.  The UNIQUE partial
 * index on identities(name) WHERE role IN ('vtc','vtn') is the ultimate
 * guard (23505 / SQLITE_CONSTRAINT on collision) — this function provides
 * a clean pre-flight check for the UI.
 */
export async function checkCommunityNameAvailable(
  db: DataSource,
  candidate: string,
): Promise<{ available: boolean; message: string; existingName?: string }> {
  if (!candidate || !candidate.trim()) {
    return { available: false, message: 'Name is required.' };
  }
  const normalized = candidate.trim();
  const row = await db.get<{ name: string }>(
    `SELECT name FROM identities
     WHERE role IN ('vtc','vtn') AND name IS NOT NULL AND LOWER(name) = LOWER(?)`,
    normalized,
  );
  if (row) {
    return {
      available: false,
      message: `A community named "${row.name}" already exists.`,
      existingName: row.name,
    };
  }
  return { available: true, message: 'Name is available.' };
}

export interface CreateVtcInput {
  name: string;
  kind?: VtcKind;
  adminIdentityIds: number[];
  threshold?: number;
  parentCommunityId?: number;
}

export interface CreateVtcResult {
  identity: Identity;
  governance: GovernanceRow;
  foundingAdmins: MembershipRow[];
  statusList: StatusListRow;
  /** Governance bootstrap status for the UI. */
  governanceBootstrap: {
    /** Whether the VTC meets minimal governance (a single founder, or all admin pairs have mutual VRCs). */
    meetsMinimalGovernance: boolean;
    /** Whether the VTC is partially formed — not all admin pairs have established VRCs. */
    isBootstrapping: boolean;
    /** Human-readable guidance message. */
    message: string;
  };
}

export async function createVtc(db: DataSource, input: CreateVtcInput): Promise<CreateVtcResult> {
  if (!input.name || !input.name.trim()) {
    throw new CreateVtcValidationError('name is required');
  }
  const kind: VtcKind = input.kind ?? 'vtc';
  if (kind !== 'vtc' && kind !== 'vtn') {
    throw new CreateVtcValidationError("kind must be one of: vtc, vtn");
  }
  if (!Array.isArray(input.adminIdentityIds) || input.adminIdentityIds.length === 0) {
    throw new CreateVtcValidationError('adminIdentityIds is required and must contain at least one identity id');
  }

  const n = input.adminIdentityIds.length;
  const m = input.threshold ?? 1;
  if (!Number.isInteger(m) || m < 1) {
    throw new CreateVtcValidationError('threshold must be a positive integer');
  }

  // ── Pre-flight: community names must be unique across the network ────
  {
    const avail = await checkCommunityNameAvailable(db, input.name);
    if (!avail.available) {
      throw new CreateVtcConflictError(avail.message);
    }
  }

  // Resolve + validate each founding admin references an existing VTA identity.
  const admins: Identity[] = [];
  for (const adminId of input.adminIdentityIds) {
    const identity = await identitiesRepo.findById(db, adminId);
    if (!identity) {
      throw new CreateVtcNotFoundError(`admin identity ${adminId} not found`);
    }
    if (identity.role !== 'vta') {
      throw new CreateVtcValidationError(`admin identity ${adminId} is not a VTA (role=${identity.role})`);
    }
    // Only human VTAs can serve as founding admins (TOIP/DTG governance requirement).
    if (identity.subjectKind !== 'human') {
      throw new CreateVtcValidationError(
        `admin identity ${adminId} (${identity.name ?? 'unnamed'}) has subject_kind=${identity.subjectKind ?? 'null'}; only human VTAs can be founding admins`,
      );
    }
    // Exclude TSP-bridge fakes: real VTAs have a libp2p peerId from their Agent App;
    // fakes have peerId IS NULL, recordedByNode IS NULL, createdAt IS NULL.
    if (identity.peerId === null) {
      throw new CreateVtcValidationError(
        `admin identity ${adminId} (${identity.name ?? 'unnamed'}) has no libp2p peerId — likely a TSP-bridge fake, not a real Agent App VTA`,
      );
    }
    admins.push(identity);
  }

  // ── VRC validation: any founding admin beyond the creator must have
  // an established bidirectional VRC with the creator. The creator is
  // the first admin in the list (adminIdentityIds[0]).
  if (n > 1) {
    const creator = admins[0];
    const missingVrcNames: string[] = [];
    for (let i = 1; i < admins.length; i++) {
      const hasVrc = await relationshipsRepo.hasEstablishedVrcBetween(
        db,
        creator.uuid,
        admins[i].uuid,
      );
      if (!hasVrc) {
        missingVrcNames.push(admins[i].name ?? `id=${admins[i].id}`);
      }
    }
    if (missingVrcNames.length > 0) {
      throw new CreateVtcValidationError(
        `Cannot invite admin(s) without an established VRC: ${missingVrcNames.join(', ')}. ` +
        `Each founding admin must have a bidirectional, established relationship with the creator (${creator.name ?? 'id=' + creator.id}). ` +
        `Establish a VRC first via the Relationships page.`,
      );
    }
  }

  // VTCs allow a single founding admin when threshold = 1 (1-of-1 governance).
  if (kind === 'vtc' && n < 2) {
    // Allow single-admin creation — a single admin with threshold 1 is a
    // valid 1-of-1 governance config.
    if (m < 1) {
      throw new CreateVtcValidationError(
        `VTC threshold must be at least 1 (requested: ${m}).`,
      );
    }
  } else if (kind === 'vtc') {
    // Multi-admin: enforce threshold <= admin count (M-of-N must be achievable).
    if (m > n) {
      throw new CreateVtcValidationError(
        `threshold (${m}) cannot exceed number of admins (${n})`,
      );
    }
    // Enforce minimum M-of-N governance: VTCs require threshold ≥ 1.
    if (m < 1) {
      throw new CreateVtcValidationError(
        `VTC creation requires a threshold of at least 1 (requested: ${m} with ${n} admin(s)).`,
      );
    }
  }

  // Founding admins must have established mutual VRCs before the community
  // can be created — this is enforced in the VRC validation block above
  // (lines ~138–157). personhood verification (VRC ceremonies,
  // personhood_asserted memberships) happens within the community after
  // creation and is not a prerequisite for founding.

  if (input.parentCommunityId !== undefined) {
    const parent = await identitiesRepo.findById(db, input.parentCommunityId);
    if (!parent) {
      throw new CreateVtcNotFoundError(`parent community identity ${input.parentCommunityId} not found`);
    }
    if (parent.role !== 'vtn') {
      throw new CreateVtcValidationError(
        `parent community identity ${input.parentCommunityId} is not a VTN (role=${parent.role})`,
      );
    }
  }

  // Credential type is a governance parameter set post-creation
  // via PATCH /communities/:id/governance, not part of the founding ceremony.

  // ── 1a. Generate a proper did:peer:4 for the VTC (Decision 2.6 — VTC-as-VTA) ──
  const vidMethod = new DidPeer4Method();
  const vtcKeys = await vidMethod.create();
  const communityDid = vtcKeys.did;

  const identityId = await identitiesRepo.create(db, {
    realDid: communityDid,
    role: kind as IdentityRole,
    custody: 'local',
    name: input.name.trim(),
  });

  // 1b. Insert did_documents row with the VTC's DID document
  const community = await identitiesRepo.findById(db, identityId);
  if (!community) throw new Error('createVtc: community identity not found after creation');
  const now = Math.floor(Date.now() / 1000);
  const docUuid = generateUuid();
  await db.run(
    `INSERT INTO did_documents
       (identity_id, identity_uuid, did, method, document_json,
        is_primary, status, context_type, context_ref_id,
        uuid, recorded_by_node, created_at)
     VALUES (?, ?, ?, 'peer4', ?, 1, 'active', NULL, NULL, ?, ?, ?)`,
    identityId, community.uuid, communityDid,
    JSON.stringify(vtcKeys.document),
    docUuid,
    (db as any).nodeId ?? null,
    now,
  );

  // 1c. Insert Ed25519 and X25519 public keys for the VTC
  const docId = await db.get<{ id: number }>(
    'SELECT id FROM did_documents WHERE uuid = ?', docUuid,
  );
  const didDocId = docId?.id ?? null;
  for (const keyEntry of [
    { keyType: 'ed25519' as const, publicKey: vtcKeys.signingKeyPair.publicKey },
    { keyType: 'x25519' as const, publicKey: vtcKeys.agreementKeyPair.publicKey },
  ]) {
    await db.run(
      `INSERT INTO keys
         (identity_id, identity_uuid, did_document_id, did_document_uuid,
          key_type, public_key, rotation_version, uuid, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      identityId, community.uuid, didDocId, docUuid,
      keyEntry.keyType, Buffer.from(keyEntry.publicKey),
      generateUuid(),
      now,
    );
  }
  // ── 1d. Create a C-DID for credential issuance ──────────────────────
  // The community's primary DID is for identity/resolution. The C-DID is a
  // separate context-scoped did:peer:4 used as issuer in VMC/VWC credentials.
  const didManager = new DidManager(db);
  try {
    const cDid = await didManager.createCommunityDid(identityId);
    console.log(
      `[createVtc] C-DID created for community ${input.name.trim()}: ${cDid.did.slice(0, 32)}...`,
    );
  } catch (err) {
    console.warn(
      `[createVtc] C-DID creation failed (non-fatal):`,
      (err as Error)?.message ?? err,
    );
  }

  // ── 2. governance row ───────────────────────────────────────────────────
  const governanceId = await governanceRepo.create(db, {
    communityIdentityId: identityId,
    communityIdentityUuid: community.uuid,
    adminThresholdM: m,
    adminThresholdN: n,
    policyRules: JSON.stringify({
      name: input.name.trim(),
      role: kind,
      adminUuids: admins.map(a => a.uuid),
      adminVids: admins.map(a => a.uuid), // UUIDv5 identity keys (was misnamed 'Vids')
      adminNames: admins.map(a => a.name ?? a.uuid),
      threshold: m,
    }),
    parentCommunityId: input.parentCommunityId,
    parentCommunityUuid: input.parentCommunityId
      ? (await identitiesRepo.findById(db, input.parentCommunityId))?.uuid ?? undefined
      : undefined,
  });

  // ── 3. founding_admin membership rows, immediately active ────────────
  const foundingAdmins: MembershipRow[] = [];
  for (const admin of admins) {
    const membershipId = await membershipsRepo.create(db, {
      memberIdentityId: admin.id,
      memberIdentityUuid: admin.uuid,
      communityIdentityId: identityId,
      communityIdentityUuid: community.uuid,
      role: 'founding_admin',
      status: 'active',
    });
    await membershipsRepo.approve(db, membershipId, null);
    try { await didManager.createMemberDid(admin.id, identityId); } catch (err) { console.warn("[createVtc] M-DID skipped for admin", admin.id, ":", (err as Error).message); }
    const membership = await membershipsRepo.findById(db, membershipId);
    if (membership) foundingAdmins.push(membership);
  }

  // 4. status_lists row (revocation) with pre-flipped decoy indices
  const statusListId = await statusListsRepo.create(db, {
    communityIdentityId: identityId,
    communityIdentityUuid: community.uuid,
    purpose: 'revocation',
  });
  const statusList = await statusListsRepo.findById(db, statusListId);
  if (!statusList) throw new Error('createVtc: status list not found after creation');
  for (const decoyIndex of RESERVED_DECOY_INDICES) {
    await statusListsRepo.flip(db, {
      statusListId,
      statusListUuid: statusList.uuid,
      slotIndex: decoyIndex,
      value: 1,
      reason: 'reserved decoy — pre-flipped at mint',
    });
  }

  const finalIdentity = await identitiesRepo.findById(db, identityId);
  const finalGovernance = await governanceRepo.findById(db, governanceId);
  const finalStatusList = await statusListsRepo.findById(db, statusListId);
  if (!finalIdentity || !finalGovernance || !finalStatusList) {
    throw new Error('createVtc: failed to read back created rows');
  }

  // ── Compute governance bootstrap status ────────────────────────────
  // Check if all admin pairs have VRCs (true crystallization).
  let allAdminsHaveVrcs = true;
  for (let i = 0; i < admins.length && allAdminsHaveVrcs; i++) {
    for (let j = i + 1; j < admins.length && allAdminsHaveVrcs; j++) {
      const hasVrc = await relationshipsRepo.hasEstablishedVrcBetween(
        db,
        admins[i].uuid,
        admins[j].uuid,
      );
      if (!hasVrc) allAdminsHaveVrcs = false;
    }
  }

  // A single founding admin (1-of-1 governance) is fully formed without
  // mutual VRCs. Multi-admin VTCs require mutual VRCs between all admin pairs
  // for full governance.
  const isBootstrapping = (n === 1 && m > 1) || !allAdminsHaveVrcs;
  const meetsMinimal = !isBootstrapping;

  let bootstrapMessage: string;
  if (isBootstrapping && n === 1) {
    bootstrapMessage =
      `⚠️ Bootstrap mode: This community has only 1 founding admin (you) but requires ${m} signature(s). ` +
      `It will not crystallize until at least ${m} admins with mutual VRCs are established. ` +
      `Go to the Relationships page to establish VRCs with other VTAs, ` +
      `then add them as co-admins to complete governance requirements.`;
  } else if (isBootstrapping && n > 1) {
    bootstrapMessage =
      `⚠️ Partial bootstrap: Not all admin pairs have established VRCs. ` +
      `The community requires mutual VRCs between all founding admins to crystallize. ` +
      `Establish missing VRCs via the Relationships page.`;
  } else {
    bootstrapMessage =
      `✅ This community meets minimal governance requirements: ${n} admin(s) with mutual VRCs.`;
  }

  return {
    identity: finalIdentity,
    governance: finalGovernance,
    foundingAdmins,
    statusList: finalStatusList,
    governanceBootstrap: {
      meetsMinimalGovernance: meetsMinimal,
      isBootstrapping,
      message: bootstrapMessage,
    },
  };
}

export interface VtcListItem {
  identity: Identity;
  governance: GovernanceRow | null;
  activeMemberCount: number;
}

/** List every community (VTC + VTN) identity, enriched with governance + active member count. */
export async function listVtcs(db: DataSource): Promise<VtcListItem[]> {
  const vtcs = await identitiesRepo.findByRole(db, 'vtc');
  const vtns = await identitiesRepo.findByRole(db, 'vtn');
  const all = [...vtcs, ...vtns].sort((a, b) => a.id - b.id);

  const result: VtcListItem[] = [];
  for (const identity of all) {
    const governance = await governanceRepo.findForCommunity(db, identity.id);
    const roster = await membershipsRepo.findForCommunity(db, identity.id);
    const activeMemberCount = roster.filter((m) => m.status === 'active').length;
    result.push({ identity, governance, activeMemberCount });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Scenario 9 — VTNs & Nested Communities
// ---------------------------------------------------------------------------

export class AffiliateCycleError extends CreateVtcValidationError {}

/** ...
 * ...
 */
export async function affiliateVtc(
  db: DataSource,
  childVtcId: number,
  parentVtnId: number,
): Promise<{ child: Identity; childGovernance: GovernanceRow }> {
  const child = await identitiesRepo.findById(db, childVtcId);
  if (!child) throw new CreateVtcNotFoundError(`VTC identity ${childVtcId} not found`);
  if (child.role !== 'vtc') throw new CreateVtcValidationError(`identity ${childVtcId} is not a VTC (role=${child.role})`);
  const parent = await identitiesRepo.findById(db, parentVtnId);
  if (!parent) throw new CreateVtcNotFoundError(`VTN identity ${parentVtnId} not found`);
  if (parent.role !== 'vtn') throw new CreateVtcValidationError(`identity ${parentVtnId} is not a VTN (role=${parent.role})`);
  if (childVtcId === parentVtnId) throw new AffiliateCycleError('a community cannot be affiliated with itself');

  let cursor: number | null = parentVtnId;
  const seen = new Set<number>();
  while (cursor !== null) {
    if (seen.has(cursor)) break;
    seen.add(cursor);
    if (cursor === childVtcId) throw new AffiliateCycleError('affiliation would create a cycle');
    const gov = await governanceRepo.findForCommunity(db, cursor);
    cursor = gov?.parentCommunityId ?? null;
  }

  await governanceRepo.findOrCreateForCommunity(db, childVtcId);
  const updatedGovernance = await governanceRepo.update(db, childVtcId, { parentCommunityId: parentVtnId });
  if (!updatedGovernance) throw new Error('affiliateVtc: governance update failed');
  const finalChild = await identitiesRepo.findById(db, childVtcId);
  if (!finalChild) throw new Error('affiliateVtc: child identity not found after update');
  return { child: finalChild, childGovernance: updatedGovernance };
}

/**
 * Unaffiliate a VTC from its parent VTN: clears
 * `governance.parent_community_id`. No cascading revocation of the VTC's
 * own previously-issued member VRCs — per Decision 2.8, the VTC simply
 * loses VTN-affiliate status going forward.
 */
export async function unaffiliateVtc(
  db: DataSource,
  childVtcId: number,
): Promise<{ child: Identity; childGovernance: GovernanceRow }> {
  const child = await identitiesRepo.findById(db, childVtcId);
  if (!child) throw new CreateVtcNotFoundError(`VTC identity ${childVtcId} not found`);
  if (child.role !== 'vtc') throw new CreateVtcValidationError(`identity ${childVtcId} is not a VTC (role=${child.role})`);
  const governance = await governanceRepo.findForCommunity(db, childVtcId);
  if (!governance || governance.parentCommunityId === null) {
    throw new CreateVtcValidationError(`VTC ${childVtcId} is not currently affiliated with any VTN`);
  }
  const updatedGovernance = await governanceRepo.update(db, childVtcId, {
    parentCommunityId: null as unknown as number,
  });
  if (!updatedGovernance) throw new Error('unaffiliateVtc: governance update failed');
  const finalChild = await identitiesRepo.findById(db, childVtcId);
  if (!finalChild) throw new Error('unaffiliateVtc: child identity not found after update');
  return { child: finalChild, childGovernance: updatedGovernance };
}

export interface VtnHierarchyChildVtc {
  identity: Identity;
  activeMemberCount: number;
}

export interface VtnHierarchyResult {
  vtn: Identity;
  governance: GovernanceRow | null;
  childVtcs: VtnHierarchyChildVtc[];
  directMemberships: MembershipRow[];
}

export async function getVtnHierarchy(db: DataSource, vtnId: number): Promise<VtnHierarchyResult> {
  const vtn = await identitiesRepo.findById(db, vtnId);
  if (!vtn) throw new CreateVtcNotFoundError(`VTN identity ${vtnId} not found`);
  if (vtn.role !== 'vtn') throw new CreateVtcValidationError(`identity ${vtnId} is not a VTN (role=${vtn.role})`);

  const governance = await governanceRepo.findForCommunity(db, vtnId);

  const allVtcs = await identitiesRepo.findByRole(db, 'vtc');
  const childVtcs: VtnHierarchyChildVtc[] = [];
  const childMemberIdentityIds = new Set<number>();
  for (const vtc of allVtcs) {
    const vtcGovernance = await governanceRepo.findForCommunity(db, vtc.id);
    if (vtcGovernance?.parentCommunityId !== vtnId) continue;
    const roster = await membershipsRepo.findForCommunity(db, vtc.id);
    const activeRoster = roster.filter((m) => m.status === 'active');
    activeRoster.forEach((m) => childMemberIdentityIds.add(m.memberIdentityId));
    childVtcs.push({ identity: vtc, activeMemberCount: activeRoster.length });
  }

  const vtnRoster = await membershipsRepo.findForCommunity(db, vtnId);
  const directMemberships = vtnRoster.filter(
    (m) => m.status === 'active' && !childMemberIdentityIds.has(m.memberIdentityId),
  );

  return { vtn, governance, childVtcs, directMemberships };
}

export interface EffectivePolicyLevel {
  communityId: number;
  communityName: string | null;
  communityRole: IdentityRole;
  allowedClaimTypes: string[] | null;
  notes: string | null;
}

export interface EffectivePolicyResult {
  identityId: number;
  levels: EffectivePolicyLevel[];
  effectiveAllowedClaimTypes: string[] | null;
  notes: string[];
}

export async function resolveEffectivePolicy(
  db: DataSource,
  identityId: number,
): Promise<EffectivePolicyResult> {
  const identity = await identitiesRepo.findById(db, identityId);
  if (!identity) throw new CreateVtcNotFoundError(`identity ${identityId} not found`);

  const allMemberships = await membershipsRepo.findForMember(db, identityId);
  const memberships = allMemberships.filter((m) => m.status === 'active');

  const levels: EffectivePolicyLevel[] = [];
  const seenCommunityIds = new Set<number>();

  const pushLevel = (community: Identity, governance: GovernanceRow | null) => {
    if (seenCommunityIds.has(community.id)) return;
    seenCommunityIds.add(community.id);
    let allowedClaimTypes: string[] | null = null;
    let notes: string | null = null;
    if (governance?.policyRules) {
      try {
        const parsed = JSON.parse(governance.policyRules);
        if (Array.isArray(parsed.allowedClaimTypes)) allowedClaimTypes = parsed.allowedClaimTypes;
        if (typeof parsed.notes === 'string') notes = parsed.notes;
      } catch { /* non-JSON policy_rules — ignore */ }
    }
    levels.push({
      communityId: community.id,
      communityName: community.name,
      communityRole: community.role,
      allowedClaimTypes,
      notes,
    });
  };

  for (const membership of memberships) {
    const community = await identitiesRepo.findById(db, membership.communityIdentityId);
    if (!community) continue;
    const communityGovernance = await governanceRepo.findForCommunity(db, community.id);

    if (community.role === 'vtc' && communityGovernance?.parentCommunityId) {
      const vtn = await identitiesRepo.findById(db, communityGovernance.parentCommunityId);
      if (vtn) {
        const vtnGovernance = await governanceRepo.findForCommunity(db, vtn.id);
        pushLevel(vtn, vtnGovernance);
      }
    }

    pushLevel(community, communityGovernance);
  }

  const restrictingLists = levels.map((l) => l.allowedClaimTypes).filter((l): l is string[] => l !== null);
  let effectiveAllowedClaimTypes: string[] | null = null;
  if (restrictingLists.length > 0) {
    effectiveAllowedClaimTypes = restrictingLists.reduce((acc, list) => acc.filter((x) => list.includes(x)));
  }

  const notes = levels.map((l) => l.notes).filter((n): n is string => !!n);

  return { identityId, levels, effectiveAllowedClaimTypes, notes };
}