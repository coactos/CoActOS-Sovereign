/**
 * Organization admins update their server through its host (control/src/updates.ts), which is asked with
 * this server's own token. Nothing here can change the server itself.
 */
import type { ServerUpdate } from '@coactos/client-core/server-update';
import { VERSION } from '@coactos/client-core/version';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { ControlPlaneConfig } from './control-plane.js';

const NOT_HOSTED: ServerUpdate = { hosted: false, version: VERSION, newest: null, security: false, releases: [], job: null };

export class ServerUpdateService {
  readonly #host: { url: string; token: string; domain: string } | null;

  constructor(cfg: ControlPlaneConfig, domain: string) {
    this.#host = cfg.url && cfg.token ? { url: cfg.url.replace(/\/+$/, ''), token: cfg.token, domain } : null;
  }

  async view(m: AuthedMember): Promise<ServerUpdate> {
    this.#adminsOnly(m);
    const res = await this.#ask('GET');
    // A host from before updates, or one that knows this server by the old token all had: nothing to press yet.
    if (!res || res.status === 401 || res.status === 404) return NOT_HOSTED;
    return this.#read(res);
  }

  async start(m: AuthedMember, version: unknown): Promise<ServerUpdate> {
    this.#adminsOnly(m);
    if (typeof version !== 'string' || !/^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version)) throw new IdentityError('Say which version to update to.', 400);
    const res = await this.#ask('POST', { version });
    if (!res || res.status === 401 || res.status === 404) throw new IdentityError('This server can’t be updated from here.', 409);
    return this.#read(res);
  }

  #adminsOnly(m: AuthedMember) {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can update the server.', 403);
  }

  async #ask(method: 'GET' | 'POST', body?: unknown): Promise<Response | null> {
    if (!this.#host) return null;
    try {
      return await fetch(`${this.#host.url}/api/v1/tenants/${encodeURIComponent(this.#host.domain)}/update`, {
        method, signal: AbortSignal.timeout(15_000),
        headers: { accept: 'application/json', authorization: `Bearer ${this.#host.token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw new IdentityError('The host of this server can’t be reached right now. Try again later.', 502);
    }
  }

  async #read(res: Response): Promise<ServerUpdate> {
    const j = (await res.json().catch(() => null)) as (Omit<ServerUpdate, 'hosted'> & { error?: string }) | null;
    if (!res.ok || !j) throw new IdentityError(res.status === 409 && j?.error ? j.error : 'The host of this server could not answer. Try again later.', res.status === 409 ? 409 : 502);
    return { hosted: true, version: j.version, newest: j.newest ?? null, security: j.security === true, releases: j.releases ?? [], job: j.job ?? null };
  }
}
