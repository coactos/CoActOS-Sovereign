/**
 * Spaces client for the device shell (P6).
 *
 * Wraps the embedded agent's `communities.*` and `credentials.*` ops
 * (`device-shell/www/nodejs/index.js`). A **Space is a VTC**, hidden behind the
 * UI. Invitations and joins issue **verifiable credentials in the background**:
 *   - inviting someone mints a **VIC** (invitation credential) for them. A member
 *     invites a person they hold a **VRC** with directly; agent-name- and
 *     DID-level invitations are subject to the Space's inviter rules;
 *   - an unknown person **petitions** to join a public Space (a *join request*,
 *     not an invitation): the Space's **governance** decides, and the Space issues
 *     the invitation. The device keeps only a mirror of the petition and its
 *     endorsements (D-16);
 *   - accepting an invitation creates the membership — a **VMC** — on the
 *     organization's utility server, then consumes the VIC.
 * Device only.
 */
import { request } from './agent';

/** A Space the person belongs to (their membership role included). */
export interface Space { uuid: string; name: string; role?: string; did?: string; myRole?: string | null }

/** A Space's governance, as the stack projects it. */
export interface SpaceGovernance {
  adminThresholdM: number | null;
  adminThresholdN: number | null;
  /** Claim types the Space permits. */
  allowedClaimTypes: string[];
  parentCommunityUuid: string | null;
}

/** A member as the Space's detail view renders them. */
export interface SpaceMember {
  name: string;
  did: string | null;
  role: string;
  status: string;
  /** True once the mutual-acknowledgment ceremony completed for this member. */
  personhoodAsserted: boolean;
}

/** One Space's roster and governance (`communities.detail`). */
export interface SpaceDetail {
  name: string;
  did: string | null;
  role: string;
  uuid: string;
  governance: SpaceGovernance;
  members: SpaceMember[];
}

/** A pending invitation (a VIC addressed to me, not yet consumed). */
export interface Invitation {
  uuid: string;
  communityDid?: string;
  communityName?: string | null;
  [k: string]: unknown;
}

/** A candidate parent organization (VTN) for a new Space. */
export interface ParentVtn { uuid: string; did?: string; name: string }
/** A founding-admin candidate (this agent first, then VRC-connected peers). */
export interface AdminCandidate { identityUuid: string; did?: string; name?: string | null }

/**
 * The result of inviting someone: the VIC's uuid and the shareable **OOBI** the
 * invitee redeems (the invitation credential's transport form).
 */
export interface InviteResult { invitationUuid?: string; oobi?: string; error?: string }

/**
 * A **petition** to join a Space — *not* an invitation. A person the Space does not
 * know asks to join; the Space's rules decide (default: **three members approve**),
 * and approval is what leads the Space to issue an invitation (a VIC) to the person.
 */
export interface JoinRequest {
  uuid: string;
  spaceUuid: string;
  requesterDid: string;
  requesterName: string | null;
  message: string | null;
  status: JoinRequestStatus;
  createdAt: number;
  decidedAt: number | null;
  /** Distinct members who have endorsed so far. */
  endorsements: number;
}

/** A petition's lifecycle on this device. The Space's own decision is separate. */
export type JoinRequestStatus = 'pending' | 'endorsed' | 'declined' | 'withdrawn';

/**
 * A pending governance-change proposal (`GovernanceChangeProposalView`). A Space's
 * rules — its join policy among them — are the **Space's governance**, not app data
 * (D-16); this is the shape a change to them takes while it gathers co-signatures.
 */
export interface GovernanceProposal {
  proposalId: string;
  communityUuid: string;
  communityDid: string;
  scope: 'admins' | 'members' | 'all_members';
  requiredApproverCount: number;
  approvalCount?: number;
  verifiedApproverCount?: number;
  proposalHash: string;
  change?: unknown;
  expiresAt: number;
}

export interface GovernanceChangeResult { success: boolean; proposalId?: string; status?: string; error?: string }

export const spaces = {
  list: () => request<Space[]>('communitiesList', {}),
  /** One Space's roster and governance (the Space's own facts, from the stack). */
  detail: (did: string) => request<SpaceDetail>('communitiesDetail', { did }),
  invitations: () => request<Invitation[]>('credentialInvitations', {}),
  /** Accepting a VIC creates the membership (a VMC) on the utility server. */
  accept: (uuid: string) => request<unknown>('credentialAcceptInvitation', { uuid }),
  decline: (uuid: string) => request<unknown>('credentialsDeclineInvitation', { uuid }),
  parents: () => request<ParentVtn[]>('communitiesParents', {}),
  adminCandidates: () => request<AdminCandidate[]>('communitiesAdminCandidates', {}),
  create: (input: { name: string; kind?: 'vtc' | 'vtn'; adminUuids: string[]; parentCommunityUuid?: string }) =>
    request<unknown>('communitiesCreate', input),
  /** Invite someone you are **already connected to** (a VRC) — mints a VIC for them. */
  invite: (communityDid: string, body: { subjectDid?: string; subjectName?: string }) =>
    request<InviteResult>('communitiesInvite', { did: communityDid, ...body }),
  /** Pending governance-change proposals this agent may co-sign (a Space's rules). */
  proposals: () => request<GovernanceProposal[]>('communitiesGovernanceProposals', {}),
  /** Propose a change to a Space's rules — e.g. a policy binding and its params. */
  propose: (input: { communityUuid: string; change: unknown; scope?: 'admins' | 'members' | 'all_members'; minApprovals?: number }) =>
    request<GovernanceChangeResult>('communitiesPropose', input),
  /** Co-sign a pending governance-change proposal. */
  approveProposal: (proposalId: string) => request<GovernanceChangeResult>('communitiesApprove', { proposalId }),
};

/**
 * Petitions (join requests) — the app-only **mirror** in the embedded agent. A
 * petition is **not** an invitation, and the device does **not** hold the rule
 * (whether a Space takes petitions, and how many members must endorse one) — that
 * is the Space's governance (D-16). The Space issues the membership (a VMC).
 */
export const petitions = {
  /** Record a petition on this device (the Space holds the canonical one). */
  request: (spaceUuid: string, body: { requesterDid: string; requesterName?: string; message?: string }) =>
    request<JoinRequest>('app.join.request', { spaceUuid, ...body }),
  list: (spaceUuid: string, status: JoinRequestStatus = 'pending') =>
    request<JoinRequest[]>('app.join.list', { spaceUuid, status }),
  /** Endorse a petition. `threshold` is the Space's own rule, when it is known. */
  endorse: (uuid: string, memberDid: string, threshold?: number) =>
    request<JoinRequest>('app.join.endorse', { uuid, memberDid, threshold }),
  decline: (uuid: string) => request<void>('app.join.decline', { uuid }),
  withdraw: (uuid: string) => request<void>('app.join.withdraw', { uuid }),
};

/** A Space's rules and roster as this device last applied them (the P11 mirror). */
export interface SpaceMirrorView {
  spaceDid: string;
  seq: number;
  updatedAt: number;
  appliedAt: number;
  source: string;
  signerDid: string;
  thresholds: { adminThresholdM: number | null; adminThresholdN: number | null; parentCommunityDid: string | null };
  bindings: Array<{ ruleType: string; enabled: boolean; params: Record<string, unknown> | null }>;
  members: Array<{ did: string; role: string; status: string }>;
}

/**
 * A Space's **replicated records** (P11 / D-31): its governance and membership as the
 * Space itself signed them, applied to the device's mirror.
 *
 * The device does not trust the carrier (a hub, a peer, a network in between), so the
 * Space's proof is in the payload and the agent verifies it before anything is stored.
 * The mirror only ever moves forward (`seq`), so a replayed or out-of-order answer cannot
 * walk a Space's rules back — and it is read-only: a Space's rules live at the Space.
 */
export const spaceRecords = {
  /** Apply a signed snapshot. Returns whether it applied, and what the device did not keep. */
  apply: (records: unknown, opts: { expectedSignerKey?: Uint8Array; source?: string } = {}) =>
    request<{ applied: boolean; reason?: 'older-or-equal'; seq: number; appliedAt?: number; dropped: string[] }>(
      'app.space.applyRecords',
      {
        records,
        ...(opts.expectedSignerKey ? { expectedSignerKey: base64(opts.expectedSignerKey) } : {}),
        ...(opts.source ? { source: opts.source } : {}),
      },
    ),
  /** This device's mirror for one Space (null until a snapshot has been applied). */
  mirror: (did: string) => request<SpaceMirrorView | null>('app.space.mirror', { did }),
};

const base64 = (u: Uint8Array): string => {
  let s = '';
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s);
};
