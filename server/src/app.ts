/** Build the Fastify app. Separate from index.ts so tests can inject requests. */
import Fastify, { type FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import type { Db } from './db/pg.js';
import type { TrustDb } from './trust/trust-db.js';
import { SetupError, SetupService } from './setup/setup-service.js';
import { configuredPage, setupPage } from './setup/setup-page.js';
import { MemberService, type AuthedMember } from './identity/member-service.js';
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

export interface AppDeps {
  db: Db;
  trust: TrustDb;
  secretsDir: string;
  domain: string;
  publicUrl: string;
  logger?: boolean;
  /** Per-IP limit on unauthenticated auth endpoints (many members may share one office IP). */
  authRequestsPerMinute?: number;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // trustProxy: the instance always sits behind the stack's Caddy.
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: true, bodyLimit: 256 * 1024 });
  const setup = new SetupService(deps);
  const members = new MemberService({
    db: deps.db,
    trust: deps.trust,
    domain: deps.domain,
    publicUrl: deps.publicUrl,
    sessionSecret: readSecret(deps.secretsDir, 'session_secret'),
  });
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

  app.get('/', async (_req, reply) => {
    const info = await setup.instance();
    if (!info) return reply.redirect('/setup');
    return reply.type('text/html').send(configuredPage(info.orgName));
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
  app.get<{ Querystring: { token?: string } }>('/setup/challenge', async (req) => setup.challenge(req.query.token));
  app.post<{ Body: Record<string, unknown> }>('/setup/enroll', async (req) => setup.enroll(req.body ?? {}));

  // ── joining & sign-in ───────────────────────────────────────────────────
  app.post<{ Body: { did?: string } }>('/auth/challenge', { preHandler: limit(authLimiter) }, async (req) =>
    members.challenge(req.body?.did));
  app.post<{ Body: Record<string, unknown> }>('/auth/login', { preHandler: limit(authLimiter) }, async (req) =>
    members.login(req.body ?? {}));
  app.get<{ Querystring: { token?: string } }>('/invites/info', { preHandler: limit(authLimiter) }, async (req) =>
    members.inviteInfo(req.query.token));
  app.post<{ Body: Record<string, unknown> }>('/join', { preHandler: limit(authLimiter) }, async (req) =>
    members.join(req.body ?? {}));

  // ── members (signed in) ─────────────────────────────────────────────────
  app.get('/me', { preHandler: requireMember }, async (req) => members.me(req.member!));
  app.get('/org/members', { preHandler: requireMember }, async () => members.members());
  app.post<{ Body: { maxUses?: number; expiresInDays?: number } }>('/invites', { preHandler: requireMember }, async (req) =>
    members.createInvite(req.member!, req.body ?? {}));

  // ── identity resolution: this instance is a did:scid:vh anchor for its members ──
  app.get<{ Params: { did: string } }>('/did/:did/log', async (req, reply) => {
    const log = await storedLog(deps.trust.ds, req.params.did);
    if (!log.length) return reply.status(404).send({ error: 'Unknown DID' });
    return { did: req.params.did, rotationLog: log.map((e) => Buffer.from(encodeRotationLogEntry(e)).toString('base64')) };
  });

  /** Restore helper: which member DID currently uses this signing key? */
  app.get<{ Querystring: { publicKey?: string } }>('/did/lookup', { preHandler: limit(lookupLimiter) }, async (req, reply) => {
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
