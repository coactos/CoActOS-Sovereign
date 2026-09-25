/** Build the Fastify app. Separate from index.ts so tests can inject requests. */
import Fastify, { type FastifyInstance } from 'fastify';
import QRCode from 'qrcode';
import type { Db } from './db/pg.js';
import type { TrustDb } from './trust/trust-db.js';
import { SetupError, SetupService } from './setup/setup-service.js';
import { configuredPage, setupPage } from './setup/setup-page.js';

export const API_VERSION = 1;

export interface AppDeps {
  db: Db;
  trust: TrustDb;
  secretsDir: string;
  domain: string;
  publicUrl: string;
  logger?: boolean;
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  // trustProxy: the instance always sits behind the stack's Caddy.
  const app = Fastify({ logger: deps.logger ?? false, trustProxy: true, bodyLimit: 256 * 1024 });
  const setup = new SetupService(deps);

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof SetupError) return reply.status(err.status).send({ error: err.message });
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

  return app;
}

export { SetupService };
