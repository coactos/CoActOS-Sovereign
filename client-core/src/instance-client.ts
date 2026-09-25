/** Typed HTTP client for one CoActOS instance. Pure fetch; runs on devices and in Node. */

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

  async #call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, opts: { body?: unknown; token?: string } = {}): Promise<T> {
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

  // ── identity resolution (the instance as a did:scid:vh anchor) ─────────
  didLog(did: string) {
    return this.#call<{ did: string; rotationLog: string[] }>('GET', `/api/v1/did/${encodeURIComponent(did)}/log`);
  }

  lookupByKey(publicKeyB64: string) {
    return this.#call<{ did: string }>('GET', `/api/v1/did/lookup?publicKey=${encodeURIComponent(publicKeyB64)}`);
  }
}
