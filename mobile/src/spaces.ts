/**
 * Spaces client for the device shell (P6).
 *
 * Wraps the embedded agent's `communities.*` and `credentials.*` ops
 * (`device-shell/www/nodejs/index.js`). A **Space is a VTC**, hidden behind the
 * UI. Invitations and joins issue **verifiable credentials in the background**:
 *   - inviting someone mints a **VIC** (invitation credential) for them;
 *   - accepting an invitation creates the membership — a **VMC** — on the
 *     organization's utility server, then consumes the VIC.
 * Device only.
 */
import { request } from './agent';

/** A Space the person belongs to (their membership role included). */
export interface Space { uuid: string; did?: string; name: string; kind?: string; role?: string | null }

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
  /** Invite a person (by DID) to a Space — mints a VIC for them. */
  invite: (communityDid: string, body: { subjectDid?: string; subjectName?: string }) =>
    request<unknown>('communitiesInvite', { did: communityDid, ...body }),
};
