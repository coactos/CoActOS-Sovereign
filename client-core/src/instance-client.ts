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

  async #call<T>(method: 'GET' | 'POST', path: string, opts: { body?: unknown; token?: string } = {}): Promise<T> {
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
      'GET', `/setup/challenge?token=${encodeURIComponent(token)}`,
    );
  }

  setupEnroll(body: IdentityPresentation & { token: string; name: string; signature: string }) {
    return this.#call<{ orgName: string; vtnDid: string; adminDid: string; instance: string }>('POST', '/setup/enroll', { body });
  }

  // ── invites & joining ─────────────────────────────────────────────────
  inviteInfo(token: string) {
    return this.#call<{ orgName: string; domain: string; expiresAt: string }>(
      'GET', `/invites/info?token=${encodeURIComponent(token)}`,
    );
  }

  join(body: IdentityPresentation & { token: string; name: string; nonce: string; signature: string }) {
    return this.#call<{ orgName: string; did: string }>('POST', '/join', { body });
  }

  // ── sign-in ───────────────────────────────────────────────────────────
  challenge(did: string) {
    return this.#call<{ nonce: string; domain: string; expiresAt: string }>('POST', '/auth/challenge', { body: { did } });
  }

  login(body: { did: string; nonce: string; signature: string; delegation?: unknown }) {
    return this.#call<{ accessToken: string; expiresAt: string }>('POST', '/auth/login', { body });
  }

  // ── authenticated ─────────────────────────────────────────────────────
  me(token: string) {
    return this.#call<Me>('GET', '/me', { token });
  }

  members(token: string) {
    return this.#call<{ members: MemberSummary[] }>('GET', '/org/members', { token });
  }

  createInvite(token: string, opts: { maxUses?: number; expiresInDays?: number } = {}) {
    return this.#call<InviteCreated>('POST', '/invites', { token, body: opts });
  }

  // ── identity resolution (the instance as a did:scid:vh anchor) ─────────
  didLog(did: string) {
    return this.#call<{ did: string; rotationLog: string[] }>('GET', `/did/${encodeURIComponent(did)}/log`);
  }

  lookupByKey(publicKeyB64: string) {
    return this.#call<{ did: string }>('GET', `/did/lookup?publicKey=${encodeURIComponent(publicKeyB64)}`);
  }
}
