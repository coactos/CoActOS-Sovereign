/** Typed HTTP client for one CoActOS instance. Pure fetch; runs on devices and in Node. */
import type { GovernedAction, RuleCondition, RuleSource } from './governance.js';

/** What the governance rules let the signed-in member do in a scope. */
export type Permissions = Record<GovernedAction, boolean>;

export interface GovernanceView {
  group: { id: string; name: string } | null;
  canEdit: boolean;
  rules: Array<{
    action: GovernedAction; label: string; description: string; orgOnly: boolean; inGroup: boolean;
    condition: RuleCondition; summary: string; source: RuleSource; setHere: boolean; allowedForYou: boolean;
  }>;
  roles: Array<{ id: string; name: string; groupName: string | null }>;
  history: Array<{ at: string; action: GovernedAction; label: string; actor: string; from: string | null; to: string | null }>;
}

export class InstanceError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export interface InstanceInfo {
  service: 'coactos-instance';
  apiVersion: number;
  domain: string;
  publicUrl: string;
  configured: boolean;
  orgName: string | null;
  vtnDid: string | null;
}

export interface Me {
  did: string;
  displayName: string;
  isOrgAdmin: boolean;
  joinedAt: string;
  org: { name: string; vtnDid: string; domain: string };
  signedInWith: 'coactos-key' | 'linked-browser';
  can: Permissions;
}

export interface CircleSummary {
  id: string;
  name: string;
  description: string;
  kind: 'team' | 'project';
  teamType: 'functional' | 'project' | null;
  status: 'planning' | 'active' | 'on_hold' | 'completed' | 'cancelled';
  startDate: string | null;
  endDate: string | null;
  parentId: string | null;
  formality: 'informal' | 'formal';
  vtcDid: string | null;
  formalizedAt: string | null;
  memberCount: number;
  youAreMember: boolean;
  youAreAdmin: boolean;
  archived: boolean;
}

export interface CircleDetail {
  circle: CircleSummary;
  members: Array<{ did: string; displayName: string; isAdmin: boolean; joinedAt: string }>;
  children: Array<{ id: string; name: string; kind: 'team' | 'project'; formality: 'informal' | 'formal' }>;
  history: Array<{ at: string; kind: string; actor: string | null; detail: Record<string, unknown> }>;
  can: Permissions;
}

export interface NewCircle {
  name: string;
  description?: string;
  kind: 'team' | 'project';
  teamType?: 'functional' | 'project';
  parentId?: string;
  status?: CircleSummary['status'];
  startDate?: string;
  endDate?: string;
}

export interface RoleSummary {
  id: string;
  circleId: string | null;
  circleName: string | null;
  name: string;
  purpose: string;
  responsibilities: string[];
  accountabilities: string[];
  decisionRights: string;
  holders: Array<{ did: string; displayName: string; since: string }>;
  archived: boolean;
}

export type SignatureIntent = 'assent' | 'attest-outcome' | 'assign' | 'accept';

export interface SignatureRequestSummary {
  ceremonyId: string;
  artifactType: string;
  intent: SignatureIntent;
  artifact: Record<string, any>;
  createdAt: string;
}

/** Exactly what the member is to sign now (from the instance; the phone recomputes the digest). */
export interface SigningRequest {
  ceremonyId: string;
  artifactId: string;
  artifactType: string;
  artifact: Record<string, any>;
  signedDigest: string;
  intent: SignatureIntent;
  community: string;
  credentialStatus: { statusPurpose: 'revocation'; statusList: string; statusListIndex: number };
  taskContext: string;
}

export interface CeremonyView {
  id: string;
  artifactType: string;
  artifactId: string;
  artifact: Record<string, any>;
  artifactDigest: string;
  status: 'open' | 'complete' | 'cancelled';
  ordered: boolean;
  createdAt: string;
  signers: Array<{
    position: number; did: string; displayName: string; intent: SignatureIntent; community: string;
    signedAt: string | null; revokedAt: string | null; revokeReason: string | null; vc: Record<string, any> | null;
  }>;
  waitingFor: { did: string; displayName: string; intent: SignatureIntent } | null;
}

export interface RoleDetail {
  role: RoleSummary;
  assignments: Array<{
    id: string; status: 'draft' | 'offered' | 'accepted' | 'declined' | 'ended' | 'withdrawn'; did: string; displayName: string;
    offeredBy: string; offeredAt: string; respondedAt: string | null; endedAt: string | null; note: string;
    ceremonyId: string | null;
    signatures: Array<{ displayName: string; intent: SignatureIntent; signedAt: string | null; revokedAt: string | null }>;
    waitingFor: { did: string; displayName: string; intent: SignatureIntent } | null;
  }>;
  interests: Array<{ id: string; status: 'open' | 'offered' | 'declined' | 'withdrawn'; did: string; displayName: string; message: string; response: string; createdAt: string }>;
  can: { define: boolean; assign: boolean };
}

export interface NewRole {
  circleId?: string;
  name: string;
  purpose?: string;
  responsibilities?: string[];
  accountabilities?: string[];
  decisionRights?: string;
}

export interface LinkSessionStatus {
  status: 'pending' | 'approved' | 'expired';
  label: string;
  fingerprint: string;
  orgName: string;
  expiresAt: string;
  deviceId?: string;
  did?: string;
}

export interface LinkedDevice {
  id: string;
  label: string;
  fingerprint: string;
  createdAt: string;
  expiresAt: string;
  lastUsedAt: string | null;
  active: boolean;
  current: boolean;
}

export interface MemberSummary {
  did: string;
  displayName: string;
  isOrgAdmin: boolean;
  joinedAt: string;
}

export interface InviteCreated {
  token: string;
  joinUrl: string;
  expiresAt: string;
  maxUses: number;
}

/** A VTA's identity as sent to instances: DID, encoded rotation log, context delegation. */
export interface IdentityPresentation {
  did: string;
  rotationLog: string[];
  delegation: unknown;
}

type Fetch = typeof globalThis.fetch;

export class InstanceClient {
  readonly baseUrl: string;
  readonly #fetch: Fetch;

  constructor(baseUrl: string, fetchImpl: Fetch = globalThis.fetch.bind(globalThis)) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.#fetch = fetchImpl;
  }

  async #call<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', path: string, opts: { body?: unknown; token?: string } = {}): Promise<T> {
    let res: Response;
    try {
      res = await this.#fetch(`${this.baseUrl}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      });
    } catch (err) {
      throw new InstanceError(`Could not reach ${this.baseUrl}: ${(err as Error).message}`, 0);
    }
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON error page */ }
    if (!res.ok) {
      const msg = (json as { error?: string } | null)?.error ?? `Request failed (${res.status})`;
      throw new InstanceError(msg, res.status);
    }
    return json as T;
  }

  info() {
    return this.#call<InstanceInfo>('GET', '/.well-known/coactos');
  }

  // ── setup (founding admin) ────────────────────────────────────────────
  setupChallenge(token: string) {
    return this.#call<{ domain: string; orgName: string; nonce: string; expiresAt: string }>(
      'GET', `/api/v1/setup/challenge?token=${encodeURIComponent(token)}`,
    );
  }

  setupEnroll(body: IdentityPresentation & { token: string; name: string; signature: string }) {
    return this.#call<{ orgName: string; vtnDid: string; adminDid: string; instance: string }>('POST', '/api/v1/setup/enroll', { body });
  }

  // ── invites & joining ─────────────────────────────────────────────────
  inviteInfo(token: string) {
    return this.#call<{ orgName: string; domain: string; expiresAt: string }>(
      'GET', `/api/v1/invites/info?token=${encodeURIComponent(token)}`,
    );
  }

  join(body: IdentityPresentation & { token: string; name: string; nonce: string; signature: string }) {
    return this.#call<{ orgName: string; did: string }>('POST', '/api/v1/join', { body });
  }

  // ── sign-in ───────────────────────────────────────────────────────────
  challenge(did: string) {
    return this.#call<{ nonce: string; domain: string; expiresAt: string }>('POST', '/api/v1/auth/challenge', { body: { did } });
  }

  login(body: { did: string; nonce: string; signature: string; delegation?: unknown; deviceId?: string }) {
    return this.#call<{ accessToken: string; expiresAt: string }>('POST', '/api/v1/auth/login', { body });
  }

  // ── authenticated ─────────────────────────────────────────────────────
  me(token: string) {
    return this.#call<Me>('GET', '/api/v1/me', { token });
  }

  members(token: string) {
    return this.#call<{ members: MemberSummary[] }>('GET', '/api/v1/org/members', { token });
  }

  member(token: string, did: string) {
    return this.#call<MemberSummary>('GET', `/api/v1/org/members/${encodeURIComponent(did)}`, { token });
  }

  updateProfile(token: string, body: { displayName: string }) {
    return this.#call<Me>('PATCH', '/api/v1/me', { token, body });
  }

  // ── teams & projects ──────────────────────────────────────────────────
  circles(token: string, opts: { archived?: boolean } = {}) {
    return this.#call<{ circles: CircleSummary[] }>('GET', `/api/v1/circles${opts.archived ? '?archived=1' : ''}`, { token });
  }

  circle(token: string, id: string) {
    return this.#call<CircleDetail>('GET', `/api/v1/circles/${encodeURIComponent(id)}`, { token });
  }

  createCircle(token: string, body: NewCircle) {
    return this.#call<CircleDetail>('POST', '/api/v1/circles', { token, body });
  }

  updateCircle(token: string, id: string, body: Partial<Pick<NewCircle, 'name' | 'description' | 'status' | 'startDate' | 'endDate'>>) {
    return this.#call<CircleDetail>('PATCH', `/api/v1/circles/${encodeURIComponent(id)}`, { token, body });
  }

  archiveCircle(token: string, id: string) {
    return this.#call<CircleDetail>('POST', `/api/v1/circles/${encodeURIComponent(id)}/archive`, { token, body: {} });
  }

  addCircleMember(token: string, id: string, did: string, isAdmin = false) {
    return this.#call<CircleDetail>('POST', `/api/v1/circles/${encodeURIComponent(id)}/members`, { token, body: { did, isAdmin } });
  }

  removeCircleMember(token: string, id: string, did: string) {
    return this.#call<{ removed: true }>('POST', `/api/v1/circles/${encodeURIComponent(id)}/members/remove`, { token, body: { did } });
  }

  setCircleAdmin(token: string, id: string, did: string, isAdmin: boolean) {
    return this.#call<CircleDetail>('POST', `/api/v1/circles/${encodeURIComponent(id)}/admins`, { token, body: { did, isAdmin } });
  }

  formalizeCircle(token: string, id: string, body: { nonce: string; signature: string }) {
    return this.#call<CircleDetail>('POST', `/api/v1/circles/${encodeURIComponent(id)}/formalize`, { token, body });
  }

  // ── roles ─────────────────────────────────────────────────────────────
  /** `circleId`: a group's roles; 'org' for organization-wide roles; omitted for all. */
  roles(token: string, opts: { circleId?: string; archived?: boolean } = {}) {
    const q = new URLSearchParams();
    if (opts.circleId) q.set('circleId', opts.circleId);
    if (opts.archived) q.set('archived', '1');
    return this.#call<{ roles: RoleSummary[] }>('GET', `/api/v1/roles${q.size ? `?${q}` : ''}`, { token });
  }

  role(token: string, id: string) {
    return this.#call<RoleDetail>('GET', `/api/v1/roles/${encodeURIComponent(id)}`, { token });
  }

  createRole(token: string, body: NewRole) {
    return this.#call<RoleDetail>('POST', '/api/v1/roles', { token, body });
  }

  updateRole(token: string, id: string, body: Partial<Omit<NewRole, 'circleId'>>) {
    return this.#call<RoleDetail>('PATCH', `/api/v1/roles/${encodeURIComponent(id)}`, { token, body });
  }

  archiveRole(token: string, id: string) {
    return this.#call<RoleDetail>('POST', `/api/v1/roles/${encodeURIComponent(id)}/archive`, { token, body: {} });
  }

  /** Prepare an offer; it is sent once the person offering signs it (see signatureRequest/sign). */
  offerRole(token: string, id: string, did: string, note = '') {
    return this.#call<RoleDetail & { offer: { assignmentId: string; ceremonyId: string } }>('POST', `/api/v1/roles/${encodeURIComponent(id)}/offers`, { token, body: { did, note } });
  }

  expressRoleInterest(token: string, id: string, message = '') {
    return this.#call<RoleDetail>('POST', `/api/v1/roles/${encodeURIComponent(id)}/interest`, { token, body: { message } });
  }

  respondToRoleOffer(token: string, assignmentId: string, accept: boolean) {
    return this.#call<RoleDetail>('POST', `/api/v1/role-assignments/${encodeURIComponent(assignmentId)}/${accept ? 'accept' : 'decline'}`, { token, body: {} });
  }

  endRoleAssignment(token: string, assignmentId: string) {
    return this.#call<RoleDetail>('POST', `/api/v1/role-assignments/${encodeURIComponent(assignmentId)}/end`, { token, body: {} });
  }

  withdrawRoleInterest(token: string, interestId: string) {
    return this.#call<RoleDetail>('POST', `/api/v1/role-interests/${encodeURIComponent(interestId)}/withdraw`, { token, body: {} });
  }

  declineRoleInterest(token: string, interestId: string, response = '') {
    return this.#call<RoleDetail>('POST', `/api/v1/role-interests/${encodeURIComponent(interestId)}/decline`, { token, body: { response } });
  }

  myRoles(token: string) {
    return this.#call<{ roles: Array<{ assignmentId: string; status: 'offered' | 'accepted'; roleId: string; name: string; circleId: string | null; circleName: string | null; offeredAt: string; respondedAt: string | null }> }>(
      'GET', '/api/v1/me/roles', { token });
  }

  myCredentials(token: string) {
    return this.#call<{ credentials: Array<{ uuid: string; communityIdentityUuid: string; revoked: boolean; vc: Record<string, any> }> }>(
      'GET', '/api/v1/me/credentials', { token });
  }

  // ── linked browsers ───────────────────────────────────────────────────
  createLinkSession(body: { publicKey: string; label: string }) {
    return this.#call<{ sessionId: string; linkUrl: string; fingerprint: string; expiresAt: string }>('POST', '/api/v1/link/sessions', { body });
  }

  linkSession(sessionId: string) {
    return this.#call<LinkSessionStatus>('GET', `/api/v1/link/sessions/${encodeURIComponent(sessionId)}`);
  }

  approveLink(token: string, sessionId: string, signature: string) {
    return this.#call<{ deviceId: string; label: string; expiresAt: string }>(
      'POST', `/api/v1/link/sessions/${encodeURIComponent(sessionId)}/approve`, { token, body: { signature } });
  }

  devices(token: string) {
    return this.#call<{ devices: LinkedDevice[] }>('GET', '/api/v1/devices', { token });
  }

  revokeDevice(token: string, deviceId: string) {
    return this.#call<{ revoked: true }>('POST', `/api/v1/devices/${encodeURIComponent(deviceId)}/revoke`, { token, body: {} });
  }

  createInvite(token: string, opts: { maxUses?: number; expiresInDays?: number } = {}) {
    return this.#call<InviteCreated>('POST', '/api/v1/invites', { token, body: opts });
  }

  // ── signatures ──────────────────────────────────────────────────────────

  signatureRequests(token: string) {
    return this.#call<{ requests: SignatureRequestSummary[] }>('GET', '/api/v1/me/signature-requests', { token });
  }

  ceremony(token: string, id: string) {
    return this.#call<CeremonyView>('GET', `/api/v1/signature-ceremonies/${encodeURIComponent(id)}`, { token });
  }

  signingRequest(token: string, id: string) {
    return this.#call<SigningRequest>('POST', `/api/v1/signature-ceremonies/${encodeURIComponent(id)}/request`, { token, body: {} });
  }

  submitSignature(token: string, id: string, vc: unknown) {
    return this.#call<CeremonyView>('POST', `/api/v1/signature-ceremonies/${encodeURIComponent(id)}/sign`, { token, body: { vc } });
  }

  // ── governance rules (groupId null = the organization) ──────────────────

  governance(token: string, groupId: string | null = null) {
    return this.#call<GovernanceView>('GET', groupId ? `/api/v1/circles/${encodeURIComponent(groupId)}/governance` : '/api/v1/governance', { token });
  }

  /** Set this scope's rule, or pass `null` to go back to the inherited one. */
  setRule(token: string, groupId: string | null, action: GovernedAction, condition: RuleCondition | null) {
    const path = `${groupId ? `/api/v1/circles/${encodeURIComponent(groupId)}` : '/api/v1'}/governance/rules/${encodeURIComponent(action)}`;
    return condition
      ? this.#call<GovernanceView>('PUT', path, { token, body: { condition } })
      : this.#call<GovernanceView>('DELETE', path, { token });
  }

  // ── identity resolution (the instance as a did:scid:vh anchor) ─────────
  didLog(did: string) {
    return this.#call<{ did: string; rotationLog: string[] }>('GET', `/api/v1/did/${encodeURIComponent(did)}/log`);
  }

  lookupByKey(publicKeyB64: string) {
    return this.#call<{ did: string }>('GET', `/api/v1/did/lookup?publicKey=${encodeURIComponent(publicKeyB64)}`);
  }
}
