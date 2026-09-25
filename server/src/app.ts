/** Build the Fastify app. Separate from index.ts so tests can inject requests. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import QRCode from 'qrcode';
import type { Db } from './db/pg.js';
import type { TrustDb } from './trust/trust-db.js';
import { SetupError, SetupService } from './setup/setup-service.js';
import { configuredPage, setupPage } from './setup/setup-page.js';
import { MemberService, type AuthedMember } from './identity/member-service.js';
import { DeviceService } from './identity/device-service.js';
import { CircleService } from './circles/circle-service.js';
import { RoleService } from './roles/role-service.js';
import { GovernanceService } from './governance/governance-service.js';
import { SignatureService } from './signatures/signature-service.js';
import { IdentityError, storedLog } from './identity/member-identity.js';
import { RateLimiter } from './rate-limit.js';
import { readSecret } from './secrets.js';
import * as didDocumentsRepo from '../../src/db/repositories/did-documents-repo.js';
import { encodeRotationLogEntry } from '@coactos/vta-core';

declare module 'fastify' {
  interface FastifyRequest {
    member?: AuthedMember;
  }
}

export const API_VERSION = 1;
/** All JSON API routes live here, so the web app can own every other path. */
export const API = '/api/v1';

export interface AppDeps {
  db: Db;
  trust: TrustDb;
  secretsDir: string;
  domain: string;
  publicUrl: string;
  logger?: boolean;
  /** Per-IP limit on unauthenticated auth endpoints (many members may share one office IP). */
  authRequestsPerMinute?: number;
  /** Built web app (expo export --platform web). Served at the instance's own domain. */
  webDir?: string;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // trustProxy: the instance always sits behind the stack's Caddy.
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: true, bodyLimit: 256 * 1024 });
  const setup = new SetupService(deps);
  const devices = new DeviceService({ db: deps.db, domain: deps.domain, publicUrl: deps.publicUrl });
  const governance = new GovernanceService({ db: deps.db });
  const members = new MemberService({
    devices,
    governance,
    db: deps.db,
    trust: deps.trust,
    domain: deps.domain,
    publicUrl: deps.publicUrl,
    sessionSecret: readSecret(deps.secretsDir, 'session_secret'),
    communityKeySecret: readSecret(deps.secretsDir, 'community_key_secret'),
  });
  const circles = new CircleService({
    db: deps.db, trust: deps.trust, domain: deps.domain,
    communityKeySecret: readSecret(deps.secretsDir, 'community_key_secret'),
    governance,
  });
  const signatures = new SignatureService({ db: deps.db, trust: deps.trust });
  const roles = new RoleService({ db: deps.db, governance, signatures });
  circles.onMemberRemoved = (circleId, who, by) => roles.endAllInGroup(circleId, who, by);
  // Per-IP limits on unauthenticated endpoints that do crypto or DB work.
  const authLimiter = new RateLimiter(deps.authRequestsPerMinute ?? 120, 60_000);
  const lookupLimiter = new RateLimiter(20, 60_000);
  const limit = (limiter: RateLimiter) => async (req: { ip: string }) => {
    if (!limiter.take(req.ip)) throw new IdentityError('Too many requests. Wait a minute and try again.', 429);
  };
  const requireMember = async (req: { headers: { authorization?: string }; member?: AuthedMember }) => {
    req.member = await members.authenticate(req.headers.authorization);
  };

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof SetupError) return reply.status(err.status).send({ error: err.message });
    if (err instanceof IdentityError) return reply.status(err.status).send({ error: err.message });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: err.message });
    app.log.error(err);
    return reply.status(500).send({ error: 'Internal error' });
  });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
  });

  app.get('/healthz', { logLevel: 'warn' }, async () => {
    await deps.db.query('SELECT 1');
    await deps.trust.ds.get('SELECT 1');
    return { ok: true };
  });

  // Discovery document the app reads first when given an instance URL.
  app.get('/.well-known/coactos', async () => {
    const info = await setup.instance();
    return {
      service: 'coactos-instance',
      apiVersion: API_VERSION,
      domain: deps.domain,
      publicUrl: deps.publicUrl,
      configured: Boolean(info),
      orgName: info?.orgName ?? null,
      vtnDid: info?.vtnDid ?? null,
    };
  });

  // ── web app ─────────────────────────────────────────────────────────────
  const webDir = deps.webDir && existsSync(join(deps.webDir, 'index.html')) ? deps.webDir : null;
  if (webDir) {
    await app.register(fastifyStatic, {
      root: webDir,
      wildcard: false, // one route per built file; unknown paths fall through to the app shell below
      index: false,
      setHeaders: (res, path) => {
        // Hashed bundles never change; everything else is revalidated.
        res.header('cache-control', path.includes('/_expo/static/') ? 'public, max-age=31536000, immutable' : 'no-cache');
      },
    });
  }
  // index.html gets `no-cache` from setHeaders above: always revalidated, so new releases load at once.
  const sendWebApp = (reply: { sendFile: (f: string) => unknown }) => reply.sendFile('index.html');

  app.get('/', async (_req, reply) => {
    const info = await setup.instance();
    if (!info) return reply.redirect('/setup');
    if (webDir) return sendWebApp(reply);
    return reply.type('text/html').send(configuredPage(info.orgName));
  });

  // Client-side routes of the web app (e.g. /org/…, /link) get the app shell.
  app.setNotFoundHandler(async (req, reply) => {
    const wantsHtml = req.method === 'GET' && !req.url.startsWith('/api/') && (req.headers.accept ?? '').includes('text/html');
    if (wantsHtml && webDir && (await setup.instance())) return sendWebApp(reply);
    return reply.status(404).send({ error: 'Not found' });
  });

  app.get('/setup', async (_req, reply) => {
    if (await setup.instance()) return reply.redirect('/');
    return reply.type('text/html').header('cache-control', 'no-store').send(setupPage(deps.domain));
  });

  app.post<{ Body: { setupCode?: string; orgName?: string } }>('/setup/start', async (req) => {
    const { token, enrollUrl, expiresAt } = await setup.start(req.body?.setupCode, req.body?.orgName);
    const qrSvg = await QRCode.toString(enrollUrl, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
    return { token, enrollUrl, expiresAt, qrSvg };
  });

  app.get<{ Querystring: { token?: string } }>('/setup/status', async (req) => setup.status(req.query.token));

  // Device-facing endpoints.
  app.get<{ Querystring: { token?: string } }>(`${API}/setup/challenge`, async (req) => setup.challenge(req.query.token));
  app.post<{ Body: Record<string, unknown> }>(`${API}/setup/enroll`, async (req) => setup.enroll(req.body ?? {}));

  // ── joining & sign-in ───────────────────────────────────────────────────
  app.post<{ Body: { did?: string } }>(`${API}/auth/challenge`, { preHandler: limit(authLimiter) }, async (req) =>
    members.challenge(req.body?.did));
  app.post<{ Body: Record<string, unknown> }>(`${API}/auth/login`, { preHandler: limit(authLimiter) }, async (req) =>
    members.login(req.body ?? {}));
  app.get<{ Querystring: { token?: string } }>(`${API}/invites/info`, { preHandler: limit(authLimiter) }, async (req) =>
    members.inviteInfo(req.query.token));
  app.post<{ Body: Record<string, unknown> }>(`${API}/join`, { preHandler: limit(authLimiter) }, async (req) =>
    members.join(req.body ?? {}));

  // ── members (signed in) ─────────────────────────────────────────────────
  app.get(`${API}/me`, { preHandler: requireMember }, async (req) => members.me(req.member!));
  app.get(`${API}/org/members`, { preHandler: requireMember }, async () => members.members());
  app.post<{ Body: { maxUses?: number; expiresInDays?: number } }>(`${API}/invites`, { preHandler: requireMember }, async (req) =>
    members.createInvite(req.member!, req.body ?? {}));
  app.patch<{ Body: { displayName?: string } }>(`${API}/me`, { preHandler: requireMember }, async (req) =>
    members.updateProfile(req.member!, req.body ?? {}));
  app.get(`${API}/me/credentials`, { preHandler: requireMember }, async (req) => members.myCredentials(req.member!));
  app.get<{ Params: { did: string } }>(`${API}/org/members/:did`, { preHandler: requireMember }, async (req) =>
    members.member(req.params.did));

  // ── teams & projects ────────────────────────────────────────────────────
  type Id = { Params: { id: string } };
  app.get<{ Querystring: { archived?: string } }>(`${API}/circles`, { preHandler: requireMember }, async (req) =>
    circles.list(req.member!, { includeArchived: req.query.archived === '1' }));
  app.post<{ Body: Record<string, unknown> }>(`${API}/circles`, { preHandler: requireMember }, async (req) =>
    circles.create(req.member!, req.body ?? {}));
  app.get<Id>(`${API}/circles/:id`, { preHandler: requireMember }, async (req) => circles.get(req.member!, req.params.id));
  app.patch<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id`, { preHandler: requireMember }, async (req) =>
    circles.update(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/circles/:id/archive`, { preHandler: requireMember }, async (req) => circles.archive(req.member!, req.params.id));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id/members`, { preHandler: requireMember }, async (req) =>
    circles.addMember(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & { Body: { did?: string } }>(`${API}/circles/:id/members/remove`, { preHandler: requireMember }, async (req) =>
    circles.removeMember(req.member!, req.params.id, String(req.body?.did ?? '')));
  app.post<Id & { Body: { did?: string; isAdmin?: boolean } }>(`${API}/circles/:id/admins`, { preHandler: requireMember }, async (req) =>
    circles.setAdmin(req.member!, req.params.id, String(req.body?.did ?? ''), req.body?.isAdmin === true));
  app.post<Id & { Body: Record<string, unknown> }>(`${API}/circles/:id/formalize`, { preHandler: requireMember }, async (req) =>
    circles.formalize(req.member!, req.params.id, req.body ?? {}));

  // ── roles ───────────────────────────────────────────────────────────────
  app.get<{ Querystring: { circleId?: string; archived?: string } }>(`${API}/roles`, { preHandler: requireMember }, async (req) =>
    roles.list({ circleId: req.query.circleId === 'org' ? null : req.query.circleId, includeArchived: req.query.archived === '1' }));
  app.post<{ Body: Record<string, unknown> }>(`${API}/roles`, { preHandler: requireMember }, async (req) => roles.create(req.member!, req.body ?? {}));
  app.get(`${API}/me/roles`, { preHandler: requireMember }, async (req) => roles.mine(req.member!));
  app.get<Id>(`${API}/roles/:id`, { preHandler: requireMember }, async (req) => roles.get(req.member!, req.params.id));
  app.patch<Id & { Body: Record<string, unknown> }>(`${API}/roles/:id`, { preHandler: requireMember }, async (req) =>
    roles.update(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/roles/:id/archive`, { preHandler: requireMember }, async (req) => roles.archive(req.member!, req.params.id));
  app.post<Id & { Body: { did?: string; note?: string } }>(`${API}/roles/:id/offers`, { preHandler: requireMember }, async (req) =>
    roles.offer(req.member!, req.params.id, req.body ?? {}));
  app.post<Id & { Body: { message?: string } }>(`${API}/roles/:id/interest`, { preHandler: requireMember }, async (req) =>
    roles.expressInterest(req.member!, req.params.id, req.body ?? {}));
  app.post<Id>(`${API}/role-assignments/:id/accept`, { preHandler: requireMember }, async (req) => roles.respond(req.member!, req.params.id, true));
  app.post<Id>(`${API}/role-assignments/:id/decline`, { preHandler: requireMember }, async (req) => roles.respond(req.member!, req.params.id, false));
  app.post<Id>(`${API}/role-assignments/:id/end`, { preHandler: requireMember }, async (req) => roles.end(req.member!, req.params.id));
  app.post<Id>(`${API}/role-interests/:id/withdraw`, { preHandler: requireMember }, async (req) => roles.closeInterest(req.member!, req.params.id, 'withdraw'));
  app.post<Id & { Body: { response?: string } }>(`${API}/role-interests/:id/decline`, { preHandler: requireMember }, async (req) =>
    roles.closeInterest(req.member!, req.params.id, 'decline', req.body?.response ?? ''));

  // Signing ceremonies: what waits for the member's signature, and signing it (on their phone).
  app.get(`${API}/me/signature-requests`, { preHandler: requireMember }, async (req) => signatures.pendingFor(req.member!));
  app.get<Id>(`${API}/signature-ceremonies/:id`, { preHandler: requireMember }, async (req) => signatures.view(req.params.id));
  app.post<Id>(`${API}/signature-ceremonies/:id/request`, { preHandler: requireMember }, async (req) => signatures.request(req.member!, req.params.id));
  app.post<Id & { Body: { vc?: unknown } }>(`${API}/signature-ceremonies/:id/sign`, { preHandler: requireMember }, async (req) =>
    signatures.sign(req.member!, req.params.id, req.body?.vc));

  // Governance rules: the organization's, and each group's overrides.
  type RuleBody = { Body: { condition?: unknown } };
  app.get(`${API}/governance`, { preHandler: requireMember }, async (req) => governance.view(req.member!, null));
  app.put<{ Params: { action: string } } & RuleBody>(`${API}/governance/rules/:action`, { preHandler: requireMember }, async (req) =>
    governance.setRule(req.member!, null, req.params.action, req.body?.condition ?? null));
  app.delete<{ Params: { action: string } }>(`${API}/governance/rules/:action`, { preHandler: requireMember }, async (req) =>
    governance.setRule(req.member!, null, req.params.action, null));
  app.get<Id>(`${API}/circles/:id/governance`, { preHandler: requireMember }, async (req) => governance.view(req.member!, req.params.id));
  app.put<{ Params: { id: string; action: string } } & RuleBody>(`${API}/circles/:id/governance/rules/:action`, { preHandler: requireMember }, async (req) =>
    governance.setRule(req.member!, req.params.id, req.params.action, req.body?.condition ?? null));
  app.delete<{ Params: { id: string; action: string } }>(`${API}/circles/:id/governance/rules/:action`, { preHandler: requireMember }, async (req) =>
    governance.setRule(req.member!, req.params.id, req.params.action, null));

  // ── linked browsers ─────────────────────────────────────────────────────
  app.post<{ Body: { publicKey?: string; label?: string } }>(`${API}/link/sessions`, { preHandler: limit(authLimiter) }, async (req) =>
    devices.createSession(req.body?.publicKey, req.body?.label));
  app.get<{ Params: { id: string } }>(`${API}/link/sessions/:id`, { preHandler: limit(authLimiter) }, async (req) =>
    devices.sessionStatus(req.params.id));
  app.post<{ Params: { id: string }; Body: { signature?: string } }>(`${API}/link/sessions/:id/approve`, { preHandler: requireMember }, async (req) =>
    devices.approve(req.member!, req.params.id, req.body?.signature));
  app.get(`${API}/devices`, { preHandler: requireMember }, async (req) => devices.list(req.member!));
  app.post<{ Params: { id: string } }>(`${API}/devices/:id/revoke`, { preHandler: requireMember }, async (req) =>
    devices.revoke(req.member!, req.params.id));

  // ── identity resolution: this instance is a did:scid:vh anchor for its members ──
  app.get<{ Params: { did: string } }>(`${API}/did/:did/log`, async (req, reply) => {
    const log = await storedLog(deps.trust.ds, req.params.did);
    if (!log.length) return reply.status(404).send({ error: 'Unknown DID' });
    return { did: req.params.did, rotationLog: log.map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64')) };
  });

  /** Restore helper: which member DID currently uses this signing key? */
  app.get<{ Querystring: { publicKey?: string } }>(`${API}/did/lookup`, { preHandler: limit(lookupLimiter) }, async (req, reply) => {
    const key = Buffer.from(String(req.query.publicKey ?? ''), 'base64');
    if (key.length !== 32) return reply.status(400).send({ error: 'publicKey must be a base64 Ed25519 key' });
    const row = await deps.trust.ds.get<{ identity_id: number }>(
      `SELECT k.identity_id FROM keys k JOIN identities i ON i.id = k.identity_id
        WHERE k.key_type = 'ed25519' AND k.public_key = ? AND i.role = 'vta' AND i.custody = 'remote' LIMIT 1`, key,
    );
    const doc = row ? await didDocumentsRepo.findPrimaryForIdentity(deps.trust.ds, row.identity_id) : null;
    if (!doc) return reply.status(404).send({ error: 'No member uses that key here' });
    return { did: doc.did };
  });

  return app;
}

export { SetupService };
