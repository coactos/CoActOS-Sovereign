/**
 * Notifications for a phone whose app is closed.
 *
 * The app registers here itself and gets a random handle, a different one for each
 * organization, which it gives to that organization's server. The server sends with
 * the handle and never learns the phone's real push address, nor can two of them tell
 * that they are writing to the same phone. The texts are fixed here: what a message
 * says never passes through, and neither does who wrote it.
 */
import type { FastifyInstance } from 'fastify';
import { createHash, randomBytes } from 'node:crypto';
import type { ControlDb } from './db.js';
import { limiter } from './auth.js';
import { CtlError } from './types.js';
import type { PushGateway, PushPlatform } from './push-gateway.js';

const TEXTS: Record<string, string> = { message: 'You have a new message', notification: 'You have something new to look at' };
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const HANDLE = /^[\w-]{43}$/;

interface PhoneRow { platform: PushPlatform; token: string; route: string | null }

export function addPush(app: FastifyInstance, db: ControlDb, gateway: PushGateway | undefined): void {
  const raw = db.raw;
  // Behind Cloudflare many people share an address here, so these only stop a flood.
  const allowRegister = limiter(3000, 3_600_000);
  const allowSend = limiter(3000, 60_000);
  const allowPhone = limiter(120, 3_600_000);

  // The app is not a page of this site, and nothing here depends on who is signed in.
  const open = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST, DELETE' };
  app.options('/api/v1/push/phones', async (_req, reply) => reply.headers(open).status(204).send());

  app.post<{ Body: Record<string, unknown> }>('/api/v1/push/phones', async (req, reply) => {
    reply.headers(open);
    if (!allowRegister(req.ip)) return reply.status(429).send({ error: 'Too many requests. Try again later.' });
    const { token, platform, handle } = req.body ?? {};
    if (typeof token !== 'string' || !/^[\w:.-]{16,1000}$/.test(token) || (platform !== 'apns' && platform !== 'fcm')) throw new CtlError(400, 'Not a push address.');
    // Nobody has opened the app there for half a year, and nothing was sent.
    raw.prepare('DELETE FROM phones WHERE used_at < unixepoch() - 15552000').run();
    if (typeof handle === 'string' && HANDLE.test(handle)) {
      const known = raw.prepare('UPDATE phones SET route = CASE WHEN token = ? THEN route END, token = ?, platform = ?, used_at = unixepoch() WHERE hash = ?').run(token, token, platform, sha256(handle));
      if (known.changes) return { handle };
    }
    const fresh = randomBytes(32).toString('base64url');
    raw.prepare('INSERT INTO phones (hash, platform, token) VALUES (?, ?, ?)').run(sha256(fresh), platform, token);
    return { handle: fresh };
  });

  app.delete<{ Body: Record<string, unknown> }>('/api/v1/push/phones', async (req, reply) => {
    reply.headers(open);
    if (!allowRegister(req.ip)) return reply.status(429).send({ error: 'Too many requests. Try again later.' });
    raw.prepare('DELETE FROM phones WHERE hash = ?').run(sha256(String(req.body?.handle ?? '')));
    return { ok: true };
  });

  const deliver = async (hash: string, title: string, body: string, data: Record<string, string>, group: string) => {
    const phone = raw.prepare('SELECT platform, token, route FROM phones WHERE hash = ?').get(hash) as unknown as PhoneRow | undefined;
    if (!phone || !gateway) return;
    const r = await gateway.send({ ...phone, title, body, data, group });
    if (r.gone) raw.prepare('DELETE FROM phones WHERE hash = ? AND token = ?').run(hash, phone.token);
    else if (r.sent) raw.prepare('UPDATE phones SET route = ?, used_at = unixepoch() WHERE hash = ? AND token = ?').run(r.route ?? null, hash, phone.token);
  };

  // Any organization's server may send, hosted here or not: the handle is what gives the right to.
  app.post<{ Body: Record<string, unknown> }>('/api/v1/push/send', async (req, reply) => {
    if (!allowSend(req.ip)) return reply.status(429).send({ error: 'Too many requests. Try again later.' });
    const { to, kind, title, data } = req.body ?? {};
    if (!Array.isArray(to) || !to.length || to.length > 500 || to.some((h) => typeof h !== 'string' || !HANDLE.test(h))) throw new CtlError(400, 'to must be a list of handles.');
    const body = Object.hasOwn(TEXTS, String(kind)) ? TEXTS[String(kind)] : undefined;
    if (!body || typeof title !== 'string' || !title.trim()) throw new CtlError(400, 'kind and title are required.');
    const given = (data ?? {}) as Record<string, unknown>;
    const pass: Record<string, string> = {};
    for (const k of ['instance', 'conversationId']) {
      const v = given[k];
      if (typeof v === 'string' && /^[\w.:-]{1,253}$/.test(v)) pass[k] = v;
    }
    const group = sha256(`${pass.instance ?? ''} ${pass.conversationId ?? ''}`).slice(0, 32);
    const hashes = [...new Set(to as string[])].map(sha256).filter((h) => allowPhone(h));
    // The answer does not wait for Apple and Google.
    void (async () => {
      for (let i = 0; i < hashes.length; i += 20) {
        await Promise.all(hashes.slice(i, i + 20).map((h) => deliver(h, title.trim().slice(0, 80), body, pass, group)
          .catch((e) => console.error('[push] not sent:', (e as Error).message))));
      }
    })();
    return reply.status(202).send({ ok: true });
  });
}
