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
 *     not an invitation): the Space's rules decide, and approval leads the Space
 *     to invite;
 *   - accepting an invitation creates the membership — a **VMC** — on the
 *     organization's utility server, then consumes the VIC.
 * Device only.
 */
import { request } from './agent';

/** A Space the person belongs to (their membership role included). */
export interface Space { uuid: string; name: string; role?: string; did?: string; myRole?: string | null }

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
  approvals: number;
}

export type JoinRequestStatus = 'pending' | 'approved' | 'declined' | 'withdrawn';

/** A Space's join policy — whether it takes petitions, and how many members must approve (default 3). */
export interface JoinPolicy { spaceUuid: string; publicJoin: boolean; approvalsNeeded: number; updatedAt: number }

export const spaces = {
  list: () => request<Space[]>('communitiesList', {}),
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
};

/**
 * Petitions (join requests) — the app-only data layer in the embedded agent. A
 * petition is **not** an invitation: an unknown person asks to join a public Space,
 * and the Space's rules decide. Membership is still issued by the Space (a VMC).
 */
export const petitions = {
  policy: (spaceUuid: string) => request<JoinPolicy>('app.join.policy', { spaceUuid }),
  setPolicy: (spaceUuid: string, patch: { publicJoin?: boolean; approvalsNeeded?: number }) =>
    request<JoinPolicy>('app.join.setPolicy', { spaceUuid, ...patch }),
  request: (spaceUuid: string, body: { requesterDid: string; requesterName?: string; message?: string }) =>
    request<JoinRequest>('app.join.request', { spaceUuid, ...body }),
  list: (spaceUuid: string, status: JoinRequestStatus = 'pending') =>
    request<JoinRequest[]>('app.join.list', { spaceUuid, status }),
  approve: (uuid: string, memberDid: string) => request<JoinRequest>('app.join.approve', { uuid, memberDid }),
  decline: (uuid: string) => request<void>('app.join.decline', { uuid }),
  withdraw: (uuid: string) => request<void>('app.join.withdraw', { uuid }),
};
