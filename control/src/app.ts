/** CoActOS-Sovereign hosting control plane: tenant registry + wizard/dashboard/billing API. Holds no identity. */
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import { TENANT_COLUMNS, type ControlDb, type TenantRow, type TenantStatus } from './db.js';
import { domainFor, nextPort, projectFor, slugify, validateSlug } from './alloc.js';
import { renderDashboard } from './render.js';
import { CtlError, toView, type ControlOpts, type Provisioner } from './types.js';

export function buildApp(db: ControlDb, opts: ControlOpts = {}): FastifyInstance {
  const app = Fastify({ logger: false, trustProxy: 'loopback, linklocal, uniquelocal', bodyLimit: 256 * 1024 });
  const base = opts.baseDomain ?? 'coactos.com';
  const provisioner: Provisioner = opts.provisioner ?? (async (t) => ({ domain: t.domain }));
  const secret = opts.adminToken ?? process.env.CONTROL_ADMIN_TOKEN ?? '';

  const get = (domain: string): TenantRow | undefined =>
    db.raw.prepare(`SELECT ${TENANT_COLUMNS} FROM tenants WHERE domain = ?`).get(domain) as unknown as TenantRow | undefined;
  const all = () => db.raw.prepare(`SELECT ${TENANT_COLUMNS} FROM tenants ORDER BY created_at`).all() as unknown as TenantRow[];

  const guard = async (req: FastifyRequest): Promise<void> => {
    if (!secret) return;
    const provided = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const a = Buffer.from(provided);
    const b = Buffer.from(secret);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new CtlError(401, 'Unauthorized');
  };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof CtlError) return reply.status(err.statusCode).send({ error: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: 'Internal error' });
  });

  app.get('/healthz', { logLevel: 'warn' }, async () => ({ ok: true, control: true }));

  app.post<{ Body: Record<string, unknown> }>('/api/v1/tenants', { preHandler: guard }, async (req) => {
    const orgName = typeof req.body?.orgName === 'string' ? req.body.orgName.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!orgName) throw new CtlError(400, 'orgName is required');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CtlError(400, 'A valid email is required');
    const slug = (typeof req.body?.subdomain === 'string' && req.body.subdomain.trim()) ? slugify(req.body.subdomain) : slugify(orgName);
    const err = validateSlug(slug);
    if (err) throw new CtlError(400, err);
    const domain = domainFor(slug, base);
    if (get(domain)) throw new CtlError(409, 'That subdomain is already taken.');

    const taken = new Set((db.raw.prepare('SELECT port FROM tenants').all() as unknown as Array<{ port: number }>).map((r) => r.port));
    db.raw.prepare('INSERT INTO tenants (domain, project, port, org_name, owner_email, status) VALUES (?, ?, ?, ?, ?, \'provisioning\')')
      .run(domain, projectFor(slug), nextPort(taken), orgName, email);

    const result = await provisioner(get(domain)!);
    db.raw.prepare("UPDATE tenants SET status = 'pending_claim' WHERE domain = ?").run(domain);
    return { ...toView(get(domain)!), setupUrl: result.setupUrl ?? null };
  });

  app.get('/api/v1/tenants', { preHandler: guard }, async () => ({ tenants: all().map(toView) }));

  app.get<{ Params: { domain: string } }>('/api/v1/tenants/:domain', { preHandler: guard }, async (req) => {
    const r = get(req.params.domain);
    if (!r) throw new CtlError(404, 'No such tenant.');
    return toView(r);
  });

  app.post<{ Params: { domain: string }; Body: Record<string, unknown> }>('/api/v1/tenants/:domain/claimed', { preHandler: guard }, async (req) => {
    const vtnDid = typeof req.body?.vtnDid === 'string' ? req.body.vtnDid : null;
    const res = db.raw.prepare("UPDATE tenants SET status = 'active', vtn_did = ?, claimed_at = unixepoch() WHERE domain = ?").run(vtnDid, req.params.domain);
    if (res.changes === 0) throw new CtlError(404, 'No such tenant.');
    return toView(get(req.params.domain)!);
  });

  app.post<{ Params: { domain: string } }>('/api/v1/tenants/:domain/suspend', { preHandler: guard }, async (req) => {
    const res = db.raw.prepare("UPDATE tenants SET status = 'suspended' WHERE domain = ?").run(req.params.domain);
    if (res.changes === 0) throw new CtlError(404, 'No such tenant.');
    return { domain: req.params.domain, status: 'suspended' as TenantStatus };
  });

  app.post<{ Params: { domain: string } }>('/api/v1/tenants/:domain/resume', { preHandler: guard }, async (req) => {
    const r = get(req.params.domain);
    if (!r) throw new CtlError(404, 'No such tenant.');
    const status: TenantStatus = r.vtn_did ? 'active' : 'pending_claim';
    db.raw.prepare('UPDATE tenants SET status = ? WHERE domain = ?').run(status, req.params.domain);
    return { domain: req.params.domain, status };
  });

  app.delete<{ Params: { domain: string } }>('/api/v1/tenants/:domain', { preHandler: guard }, async (req) => {
    const res = db.raw.prepare('DELETE FROM tenants WHERE domain = ?').run(req.params.domain);
    if (res.changes === 0) throw new CtlError(404, 'No such tenant.');
    return { domain: req.params.domain, deleted: true };
  });

  app.post<{ Body: Record<string, unknown> }>('/api/v1/tenant-usage', { preHandler: guard }, async (req) => {
    const domain = typeof req.body?.domain === 'string' ? req.body.domain : '';
    if (!get(domain)) throw new CtlError(404, 'No such tenant.');
    db.raw.prepare('UPDATE tenants SET last_usage = ?, last_usage_at = unixepoch() WHERE domain = ?')
      .run(JSON.stringify(req.body?.digest ?? {}), domain);
    return { domain, ok: true };
  });

  app.get('/', { preHandler: guard }, async (_req, reply) => {
    reply.type('text/html').header('cache-control', 'no-cache');
    return renderDashboard(all().map(toView));
  });

  return app;
}