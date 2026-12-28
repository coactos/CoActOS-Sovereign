/** CoActOS-Sovereign hosting control plane: tenant registry + wizard/dashboard/billing API. Holds no identity. */
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import { SIGNUP_COLUMNS, TENANT_COLUMNS, type ControlDb, type SignupRow, type TenantRow, type TenantStatus } from './db.js';
import { domainFor, nextPort, projectFor, slugify, validateSlug } from './alloc.js';
import { addAgents } from './agents.js';
import { addPush } from './push.js';
import { isTimeZone } from './nightly.js';
import { addUpdates } from './updates.js';
import { isVersion } from './releases.js';
import { addAuth, limiter, same } from './auth.js';
import { esc, renderClaim, renderDashboard, renderLogin, renderVerified, renderWizard } from './render.js';
import { CtlError, toView, type ControlOpts, type Provisioner, type Upgrader } from './types.js';

export function buildApp(db: ControlDb, opts: ControlOpts = {}): FastifyInstance {
  const app = Fastify({ logger: false, trustProxy: 'loopback, linklocal, uniquelocal', bodyLimit: 256 * 1024 });
  const base = opts.baseDomain ?? 'coactos.com';
  const provisioner: Provisioner = opts.provisioner ?? (async (t) => ({ domain: t.domain }));
  const secret = opts.adminToken ?? process.env.CONTROL_ADMIN_TOKEN ?? '';
  const currentVersion = opts.currentVersion ?? process.env.CONTROL_CURRENT_VERSION ?? '1.0.0';
  const upgrader: Upgrader = opts.upgrader ?? (async () => {});
  const mailer = opts.mailer ?? (async () => {});
  const publicBaseUrl = (opts.publicUrl ?? process.env.CONTROL_PUBLIC_URL ?? 'http://localhost:8789').replace(/\/+$/, '');
  /** Tells the operator something happened. A failed notice never fails the request behind it. */
  const notifyOperator = (subject: string, html: string): void => {
    if (!opts.notifyEmail) return;
    void mailer(opts.notifyEmail, subject.replace(/[\r\n]+/g, ' '), html).catch((e) => console.error('[control] operator notice failed:', e));
  };
  const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

  const get = (domain: string): TenantRow | undefined =>
    db.raw.prepare(`SELECT ${TENANT_COLUMNS} FROM tenants WHERE domain = ?`).get(domain) as unknown as TenantRow | undefined;
  const all = () => db.raw.prepare(`SELECT ${TENANT_COLUMNS} FROM tenants ORDER BY created_at`).all() as unknown as TenantRow[];

  const auth = addAuth(app, db, secret, publicBaseUrl);
  const { authed, guard } = auth;
  const claimUrlOf = (t: TenantRow) => `${publicBaseUrl}/claim?domain=${encodeURIComponent(t.domain)}&key=${t.claim_key}`;

  const bearer = (req: FastifyRequest) => (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
  /** Is this the server of that organization itself? Each has a token of its own. */
  const isServerOf = (req: FastifyRequest, domain: string): boolean => {
    const t = get(domain);
    return Boolean(t && bearer(req) && same(bearer(req), t.token));
  };
  // Servers from before 1.0.12 report (claimed/usage) with one token for all, or the admin token when that is unset.
  const pushEffective = opts.pushToken || secret;
  const guardPush = async (req: FastifyRequest): Promise<void> => {
    const domain = (req.params as { domain?: string }).domain ?? String((req.body as { domain?: unknown } | null)?.domain ?? '');
    if (!pushEffective || isServerOf(req, domain)) return;
    if (!same(bearer(req), pushEffective)) throw new CtlError(401, 'Unauthorized');
  };
  const updates = addUpdates(app, db, {
    host: opts.updateHost, releases: opts.releases, atLeast: isVersion(currentVersion) ? currentVersion : '1.0.0', tenant: get,
    guard: async (req) => { if (!isServerOf(req, (req.params as { domain: string }).domain)) await guard(req); },
    nightly: {
      tenants: () => all(), zone: isTimeZone(opts.timeZone) ? opts.timeZone : 'America/Los_Angeles',
      failed: (t, to, error) => notifyOperator(`Nightly update failed: ${t.org_name}`, `<p>The update of ${esc(t.org_name)} (${esc(t.domain)}) to ${esc(to)} last night did not work.</p><p>${esc(error)}</p><p>If the new version did not start, no other server gets it by itself until it has worked here, or a newer version is out.</p>`),
    },
  });
  app.decorate('updates', updates); // tests say when it is night

  const liveTenants = () => all().filter((t) => t.status !== 'suspended');
  const syncEdgeNow = async () => { if (opts.edgeSync) await opts.edgeSync(liveTenants()); };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof CtlError) return reply.status(err.statusCode).send({ error: err.message });
    console.error('[control] request failed:', err);
    return reply.status(500).send({ error: err instanceof Error ? err.message : 'Internal error' });
  });

  // Nothing here is for search engines, or for showing inside another page.
  app.addHook('onSend', async (_req, reply) => {
    reply.headers({
      'x-robots-tag': 'noindex, nofollow', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin',
      'content-security-policy': "default-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      ...(publicBaseUrl.startsWith('https:') ? { 'strict-transport-security': 'max-age=31536000' } : {}),
    });
  });

  addPush(app, db, opts.push);

  app.get('/healthz', { logLevel: 'warn' }, async () => ({ ok: true, control: true }));

  const provisionTenant = async (orgName: string, email: string, subdomain?: string) => {
    const slug = (subdomain && subdomain.trim()) ? slugify(subdomain) : slugify(orgName);
    const err = validateSlug(slug);
    if (err) throw new CtlError(400, err);
    const domain = domainFor(slug, base);
    if (get(domain)) throw new CtlError(409, 'That subdomain is already taken.');
    const taken = new Set((db.raw.prepare('SELECT port FROM tenants').all() as unknown as Array<{ port: number }>).map((r) => r.port));
    db.raw.prepare('INSERT INTO tenants (domain, project, port, org_name, owner_email, status, version, claim_key, token) VALUES (?, ?, ?, ?, ?, \'provisioning\', ?, ?, ?)')
      .run(domain, projectFor(slug), nextPort(taken), orgName, email, updates.newest(), randomBytes(16).toString('hex'), randomBytes(32).toString('hex'));
    await provisioner(get(domain)!);
    // The claim link is stable (no token baked in); a fresh short-lived session is
    // opened on demand when the founding admin visits /claim.
    await syncEdgeNow();
    if (opts.dns) {
      try { await opts.dns.create(domain); } catch (e) { console.error('[control] dns create failed', e); }
    }
    const claimUrl = claimUrlOf(get(domain)!);
    void mailer(email, 'Claim your CoActOS organization',
      `<!doctype html><p>Your CoActOS organization is ready at <strong>${domain}</strong>.</p><p><a href="${esc(claimUrl)}">Claim your organization</a></p>`)
      .catch((e) => console.error('[control] mailer failed:', e));
    db.raw.prepare("UPDATE tenants SET status = 'pending_claim' WHERE domain = ?").run(domain);
    return { ...toView(get(domain)!), claimUrl };
  };

  app.post<{ Body: Record<string, unknown> }>('/api/v1/tenants', { preHandler: guard }, async (req) => {
    const orgName = typeof req.body?.orgName === 'string' ? req.body.orgName.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!orgName) throw new CtlError(400, 'orgName is required');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CtlError(400, 'A valid email is required');
    return provisionTenant(orgName, email, typeof req.body?.subdomain === 'string' ? req.body.subdomain : undefined);
  });

  app.get('/api/v1/tenants', { preHandler: guard }, async () => ({ tenants: all().map(toView) }));

  app.get<{ Params: { domain: string } }>('/api/v1/tenants/:domain', { preHandler: guard }, async (req) => {
    const r = get(req.params.domain);
    if (!r) throw new CtlError(404, 'No such tenant.');
    return toView(r);
  });

  app.post<{ Params: { domain: string }; Body: Record<string, unknown> }>('/api/v1/tenants/:domain/claimed', { preHandler: guardPush }, async (req) => {
    const vtnDid = typeof req.body?.vtnDid === 'string' ? req.body.vtnDid : null;
    const before = get(req.params.domain);
    const res = db.raw.prepare("UPDATE tenants SET status = 'active', vtn_did = ?, claimed_at = unixepoch() WHERE domain = ?").run(vtnDid, req.params.domain);
    if (res.changes === 0) throw new CtlError(404, 'No such tenant.');
    if (before && !before.claimed_at) {
      notifyOperator(`Instance claimed: ${before.org_name}`,
        `<!doctype html><p><strong>${esc(before.org_name)}</strong> has claimed its instance at <a href="https://${before.domain}">${before.domain}</a>.</p>`);
    }
    return toView(get(req.params.domain)!);
  });

  app.post<{ Params: { domain: string } }>('/api/v1/tenants/:domain/suspend', { preHandler: guard }, async (req) => {
    const res = db.raw.prepare("UPDATE tenants SET status = 'suspended' WHERE domain = ?").run(req.params.domain);
    if (res.changes === 0) throw new CtlError(404, 'No such tenant.');
    await syncEdgeNow();
    return { domain: req.params.domain, status: 'suspended' as TenantStatus };
  });

  app.post<{ Params: { domain: string } }>('/api/v1/tenants/:domain/resume', { preHandler: guard }, async (req) => {
    const r = get(req.params.domain);
    if (!r) throw new CtlError(404, 'No such tenant.');
    const status: TenantStatus = r.vtn_did ? 'active' : 'pending_claim';
    db.raw.prepare('UPDATE tenants SET status = ? WHERE domain = ?').run(status, req.params.domain);
    await syncEdgeNow();
    return { domain: req.params.domain, status };
  });

  app.delete<{ Params: { domain: string } }>('/api/v1/tenants/:domain', { preHandler: guard }, async (req) => {
    const r = get(req.params.domain);
    if (!r) throw new CtlError(404, 'No such tenant.');
    if (updates.busy(r.domain)) throw new CtlError(409, 'Its server is being updated. Wait until that is done.');
    if (opts.destroyer) {
      try { await opts.destroyer(r); } catch (e) { console.error('[control] destroy failed', e); }
    }
    if (opts.dns) {
      try { await opts.dns.remove(req.params.domain); } catch (e) { console.error('[control] dns remove failed', e); }
    }
    db.raw.prepare('DELETE FROM tenants WHERE domain = ?').run(req.params.domain);
    db.raw.prepare('DELETE FROM updates WHERE domain = ?').run(req.params.domain);
    db.raw.prepare('DELETE FROM signups WHERE tenant_domain = ?').run(req.params.domain);
    db.raw.prepare('DELETE FROM agent_orgs WHERE address = ?').run(`https://${req.params.domain}`);
    await syncEdgeNow();
    return { domain: req.params.domain, deleted: true };
  });

  // Both start updates and return at once: GET /api/v1/tenants/:domain/update says how they go.
  app.post<{ Params: { domain: string }; Body: Record<string, unknown> | null }>('/api/v1/tenants/:domain/upgrade', { preHandler: guard }, async (req) => {
    const r = get(req.params.domain);
    if (!r) throw new CtlError(404, 'No such tenant.');
    const explicit = typeof req.body?.version === 'string' && req.body.version.trim() !== '';
    const update = updates.begin(r, explicit ? (req.body!.version as string).trim() : undefined);
    // With a version of its own it stays out of the updates of all, until it is updated without one.
    db.raw.prepare('UPDATE tenants SET pinned = ? WHERE domain = ?').run(explicit ? 1 : 0, r.domain);
    return { ...toView(get(r.domain)!), update };
  });

  // Gets each release a day before the others, so that a bad one is found there.
  app.put<{ Params: { domain: string }; Body: { first?: unknown } | null }>('/api/v1/tenants/:domain/goes-first', { preHandler: guard }, async (req) => {
    if (!get(req.params.domain)) throw new CtlError(404, 'No such tenant.');
    db.raw.prepare('UPDATE tenants SET goes_first = ? WHERE domain = ?').run(req.body?.first === true ? 1 : 0, req.params.domain);
    return toView(get(req.params.domain)!);
  });

  app.post<{ Body: Record<string, unknown> | null }>('/api/v1/upgrades', { preHandler: guard }, async (req) => {
    const target = (typeof req.body?.version === 'string' && req.body.version.trim()) ? req.body.version.trim() : updates.newest();
    const started: Array<{ domain: string; ok: boolean; error?: string }> = [];
    for (const t of all().filter((x) => x.status !== 'suspended' && x.pinned === 0 && x.version !== target)) {
      try { updates.begin(t, target); started.push({ domain: t.domain, ok: true }); } catch (e) { started.push({ domain: t.domain, ok: false, error: (e as Error).message }); }
    }
    return { target, started };
  });

  app.post<{ Body: Record<string, unknown> }>('/api/v1/tenant-usage', { preHandler: guardPush }, async (req) => {
    const domain = typeof req.body?.domain === 'string' ? req.body.domain : '';
    if (!get(domain)) throw new CtlError(404, 'No such tenant.');
    db.raw.prepare('UPDATE tenants SET last_usage = ?, last_usage_at = unixepoch() WHERE domain = ?')
      .run(JSON.stringify(req.body?.digest ?? {}), domain);
    return { domain, ok: true };
  });

  app.post('/api/v1/edge/sync', { preHandler: guard }, async () => { await syncEdgeNow(); return { ok: true }; });

  // Public, on-demand claim handoff. Open a fresh session and return a scannable link.
  const allowClaim = limiter(10, 15 * 60_000);
  app.post<{ Body: Record<string, unknown> }>('/api/v1/claim', async (req, reply) => {
    if (!allowClaim(req.ip)) return reply.status(429).send({ error: 'Too many attempts. Try again shortly.' });
    const domain = typeof req.body?.domain === 'string' ? req.body.domain.trim() : '';
    const r = get(domain);
    if (!r || !same(String(req.body?.key ?? ''), r.claim_key)) throw new CtlError(404, 'This link is not complete or not valid any more. Ask for a new one.');
    if (r.status !== 'pending_claim') throw new CtlError(409, 'This organization has been claimed already. Open its own address to sign in.');
    if (!opts.setupOpener) throw new CtlError(501, 'Claim is not configured on this host.');
    const session = await opts.setupOpener(r.project, r.org_name, r.port);
    return { orgName: r.org_name, ...session };
  });

  app.get('/claim', async (_req, reply) => {
    reply.type('text/html').header('cache-control', 'no-cache');
    return renderClaim();
  });

  // Admin re-send convenience: open (or re-open) a session and hand back the link.
  app.post<{ Params: { domain: string } }>('/api/v1/tenants/:domain/setup', { preHandler: guard }, async (req) => {
    const r = get(req.params.domain);
    if (!r) throw new CtlError(404, 'No such tenant.');
    if (!opts.setupOpener) throw new CtlError(501, 'Claim is not configured on this host.');
    const session = await opts.setupOpener(r.project, r.org_name, r.port);
    return { domain: r.domain, claimUrl: claimUrlOf(r), ...session };
  });

  const allowSignup = limiter(5, 3_600_000);
  const signupById = (id: string) => db.raw.prepare(`SELECT ${SIGNUP_COLUMNS} FROM signups WHERE id = ?`).get(id) as unknown as SignupRow | undefined;
  const pendingSignups = () => db.raw.prepare(`SELECT ${SIGNUP_COLUMNS} FROM signups WHERE status = 'pending' ORDER BY requested_at`).all() as unknown as SignupRow[];

  app.post<{ Body: Record<string, unknown> }>('/api/v1/signups', async (req, reply) => {
    if (!allowSignup(req.ip)) return reply.status(429).send({ error: 'Too many requests. Try again later.' });
    const orgName = typeof req.body?.orgName === 'string' ? req.body.orgName.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    if (!orgName) throw new CtlError(400, 'orgName is required');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CtlError(400, 'A valid email is required');
    const slug = (typeof req.body?.subdomain === 'string' && req.body.subdomain.trim()) ? slugify(req.body.subdomain) : slugify(orgName);
    const verr = validateSlug(slug);
    if (verr) throw new CtlError(400, verr);
    if (get(domainFor(slug, base))) throw new CtlError(409, 'That subdomain is already taken.');
    if (db.raw.prepare("SELECT 1 FROM signups WHERE slug = ? AND status != 'rejected'").get(slug)) throw new CtlError(409, 'That subdomain is already requested.');

    const token = randomBytes(24).toString('base64url');
    const id = randomBytes(12).toString('base64url');
    db.raw.prepare('INSERT INTO signups (id, org_name, slug, email, verify_token_hash) VALUES (?, ?, ?, ?, ?)')
      .run(id, orgName, slug, email, sha256(token));
    const verifyUrl = `${publicBaseUrl}/api/v1/signups/verify?token=${token}`;
    // The link goes only to the inbox: returning it here would let anyone confirm an address
    // that isn't theirs. If it can't be sent, drop the request so the person can try again.
    try {
      await mailer(email, 'Verify your CoActOS sign-up', `<!doctype html><p>Verify your email to request a CoActOS organization:</p><p><a href="${verifyUrl}">Verify now</a></p>`);
    } catch (e) {
      console.error('[control] mailer failed:', e);
      db.raw.prepare('DELETE FROM signups WHERE id = ?').run(id);
      throw new CtlError(502, 'We could not send the confirmation email. Check the address and try again.');
    }
    return { id };
  });

  app.get<{ Querystring: { token?: string } }>('/api/v1/signups/verify', async (req, reply) => {
    const hash = sha256(String(req.query.token ?? ''));
    const r = db.raw.prepare('UPDATE signups SET email_verified = 1 WHERE verify_token_hash = ? AND email_verified = 0').run(hash);
    if (r.changes === 0) return reply.status(404).send({ error: 'Unknown or already-verified token.' });
    const s = db.raw.prepare(`SELECT ${SIGNUP_COLUMNS} FROM signups WHERE verify_token_hash = ?`).get(hash) as unknown as SignupRow;
    notifyOperator(`New CoActOS request: ${s.org_name}`,
      `<!doctype html><p><strong>${esc(s.org_name)}</strong> has asked for a hosted instance at <strong>${domainFor(s.slug, base)}</strong>.</p><p>Requested by ${esc(s.email)}, who has confirmed that address.</p><p><a href="${publicBaseUrl}/admin">Review the request</a></p>`);
    return reply.type('text/html').send(renderVerified());
  });

  app.get('/api/v1/signups', { preHandler: guard }, async () => ({
    signups: pendingSignups().map((s) => ({ id: s.id, orgName: s.org_name, slug: s.slug, email: s.email, emailVerified: s.email_verified === 1, requestedAt: s.requested_at })),
  }));

  app.post<{ Params: { id: string } }>('/api/v1/signups/:id/approve', { preHandler: guard }, async (req) => {
    const s = signupById(req.params.id);
    if (!s || s.status !== 'pending') throw new CtlError(404, 'No pending request with that id.');
    if (s.email_verified !== 1) throw new CtlError(409, 'Email not verified yet.');
    const result = await provisionTenant(s.org_name, s.email, s.slug);
    db.raw.prepare("UPDATE signups SET status = 'approved', tenant_domain = ?, decided_at = unixepoch() WHERE id = ?").run(result.domain, s.id);
    return { approved: true, domain: result.domain, claimUrl: result.claimUrl };
  });

  app.post<{ Params: { id: string } }>('/api/v1/signups/:id/reject', { preHandler: guard }, async (req) => {
    const r = db.raw.prepare("DELETE FROM signups WHERE id = ? AND status = 'pending'").run(req.params.id);
    if (r.changes === 0) throw new CtlError(404, 'No pending request with that id.');
    return { rejected: true };
  });

  // Whoever runs this signs in here. Organizations start from the landing page, which leads to /launch.
  app.get('/', async (req, reply) => {
    if (secret && authed(req)) return reply.redirect('/admin');
    reply.type('text/html').header('cache-control', 'no-store');
    return renderLogin(opts.landingUrl);
  });

  app.get('/launch', async (_req, reply) => {
    reply.type('text/html').header('cache-control', 'no-cache');
    return renderWizard();
  });

  const agents = addAgents(app, db, auth, { publicUrl: publicBaseUrl,
    // Its version may have changed while this waited for an update.
    restart: (t) => updates.exclusive(async () => { const now = get(t.domain); if (now) await upgrader(now, now.version); }), tenant: get });

  app.get('/admin', async (req, reply) => {
    reply.type('text/html').header('cache-control', 'no-store');
    if (!authed(req)) return renderLogin(opts.landingUrl);
    await updates.fresh();
    return renderDashboard({
      tenants: all().map((t) => ({ ...toView(t), update: updates.view(t), claimUrl: t.status === 'pending_claim' ? claimUrlOf(t) : null })),
      signups: pendingSignups().map((s) => ({ id: s.id, orgName: s.org_name, domain: domainFor(s.slug, base), email: s.email, emailVerified: s.email_verified === 1 })),
      agents: agents.view(), passkeys: auth.passkeys(),
    });
  });

  return app;
}