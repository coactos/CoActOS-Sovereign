/**
 * Organization admins update their server through its host (control/src/updates.ts), which is asked with
 * this server's own token. Nothing here can change the server itself.
 */
import type { ServerUpdate } from '@coactos/client-core/server-update';
import { VERSION } from '@coactos/client-core/version';
import { isTimeZone } from '@coactos/client-core/meetings';
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';
import type { NotificationService } from '../notifications/notification-service.js';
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

  /** At night by itself or not, and whose night. */
  async set(m: AuthedMember, body: { nightly?: unknown; timeZone?: unknown } | null): Promise<ServerUpdate> {
    this.#adminsOnly(m);
    const { nightly, timeZone } = body ?? {};
    if ((nightly !== undefined && typeof nightly !== 'boolean') || (timeZone !== undefined && !isTimeZone(timeZone))) throw new IdentityError('That is not a setting for updates.', 400);
    const res = await this.#ask('PUT', { nightly, timeZone });
    if (!res || res.status === 401 || res.status === 404) throw new IdentityError('This can’t be set from here.', 409);
    return this.#read(res);
  }

  /** At the start of this server: if it was updated by itself just now, or put back, its admins find a notice in the morning. */
  async announce(db: Db, notifications: NotificationService): Promise<void> {
    try {
      const res = await this.#ask('GET');
      const job = res?.ok ? (await this.#read(res)).job : null;
      if (!job?.automatic || Date.now() / 1000 - job.startedAt > 3 * 3600) return;
      const back = job.from === VERSION && (job.step === 'back' || job.state === 'failed');
      if (!back && job.to !== VERSION) return;
      if ((await db.query("SELECT 1 FROM app.notifications WHERE kind = 'org.updated' AND created_at >= to_timestamp($1) LIMIT 1", [job.startedAt])).rowCount) return;
      const admins = (await db.query('SELECT identity_uuid FROM app.members WHERE is_org_admin')).rows.map((r) => r.identity_uuid as string);
      await notifications.notify(admins, back
        ? { kind: 'org.updated', quiet: true, link: 'update', title: 'The nightly update did not work', body: `Version ${job.to} did not start, so version ${job.from} was put back with all its data.` }
        : { kind: 'org.updated', quiet: true, link: 'update', title: `The server updated itself to version ${job.to}`, body: `It was on version ${job.from}. Everything is where it was.` });
    } catch (e) { console.warn('[control] could not ask about the last update:', (e as Error).message); }
  }

  #adminsOnly(m: AuthedMember) {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can update the server.', 403);
  }

  async #ask(method: 'GET' | 'POST' | 'PUT', body?: unknown): Promise<Response | null> {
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
    return { hosted: true, version: j.version, newest: j.newest ?? null, security: j.security === true, releases: j.releases ?? [], job: j.job ?? null, nightly: j.nightly ?? null };
  }
}
