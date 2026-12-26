/**
 * The audit log (plan Phase 12): every change made through the API, and
 * sign-in / joining / setup attempts, with who, from where, which route and
 * ids, and the outcome. Request bodies are never stored (they can hold
 * private content); high-volume private traffic (sending chat messages and
 * keys, marking things read, AI conversation turns) is left out.
 */
import type { Db } from '../db/sqlite.js';
import { IdentityError } from '../identity/member-identity.js';
import type { AuthedMember } from '../identity/member-service.js';

/** Public routes that are security events even without a signed-in member. */
const PUBLIC_EVENTS = new Set([
  '/api/v1/auth/login', '/api/v1/join', '/setup/start', '/api/v1/setup/enroll', '/api/v1/link/sessions',
  '/api/v1/agent/connect', '/api/v1/agent/login', '/oauth/authorize',
]);
/** Changes too frequent or too private to log. */
const SKIP = [
  /^\/api\/v1\/chat\/conversations\/:id\/(messages|read|sender-keys)$/, /^\/api\/v1\/chat\/push-token$/, /^\/api\/v1\/notifications\/read$/,
  /^\/api\/v1\/ai\/conversations\/:id\/messages$/, /^\/api\/v1\/auth\/challenge$/,
];
const RETENTION_DAYS = 365;

export class AuditLog {
  readonly #db: Db;

  constructor(deps: { db: Db }) {
    this.#db = deps.db;
  }

  /** Should this request be recorded? */
  wants(method: string, route: string | undefined, member: boolean): route is string {
    if (!route || method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
    if (SKIP.some((r) => r.test(route))) return false;
    return member ? route.startsWith('/api/') || route === '/mcp' : PUBLIC_EVENTS.has(route);
  }

  async record(e: { identityUuid: string | null; deviceId: string | null; ip: string; method: string; route: string; params: Record<string, unknown>; status: number }) {
    await this.#db.query(
      'INSERT INTO app.audit_log (identity_uuid, device_id, ip, method, route, params, status) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [e.identityUuid, e.deviceId, e.ip, e.method, e.route, JSON.stringify(e.params ?? {}), e.status],
    );
  }

  /** Organization admins: the log, newest first. */
  async list(m: AuthedMember, opts: { before?: string; did?: string; failures?: boolean } = {}) {
    if (!m.isOrgAdmin) throw new IdentityError('Only organization admins can read the audit log.', 403);
    const where: string[] = [];
    const args: unknown[] = [];
    if (opts.before && /^\d+$/.test(opts.before)) { args.push(Number(opts.before)); where.push(`a.id < $${args.length}`); }
    if (opts.did) { args.push(opts.did); where.push(`m.did = $${args.length}`); }
    if (opts.failures) where.push('a.status >= 400');
    const rows = (await this.#db.query(
      `SELECT a.*, m.did, m.display_name,
              (SELECT p.display_name FROM app.agent_sponsorships s JOIN app.members p ON p.identity_uuid = s.sponsor
                WHERE m.kind = 'ai_agent' AND s.identity_uuid = a.identity_uuid AND s.signed_at <= a.at AND (s.closed_at IS NULL OR s.closed_at > a.at)
                ORDER BY s.signed_at DESC LIMIT 1) AS sponsor_name
         FROM app.audit_log a LEFT JOIN app.members m ON m.identity_uuid = a.identity_uuid
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY a.id DESC LIMIT 100`, args,
    )).rows;
    return {
      entries: rows.map((r) => ({
        id: Number(r.id), at: r.at as Date, who: r.did ? { did: r.did as string, displayName: r.display_name as string } : null,
        sponsor: (r.sponsor_name ?? null) as string | null, // who answered for it then, when it was an AI agent
        viaBrowser: Boolean(r.device_id), ip: r.ip as string, method: r.method as string, route: r.route as string,
        params: r.params as Record<string, string>, status: r.status as number,
      })),
    };
  }

  async prune(now = new Date()) {
    await this.#db.query(`DELETE FROM app.audit_log WHERE at < $1::timestamptz - interval '${RETENTION_DAYS} days'`, [now]);
  }
}
