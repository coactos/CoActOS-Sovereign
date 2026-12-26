/**
 * Signing in to the control plane: a passkey (Touch ID, a phone, a security key), or the admin token.
 *
 * The token is for scripts, for the first sign-in, and for when every passkey is lost. A browser
 * never keeps it: it gets a session of its own, which can be ended. A passkey is checked with
 * Node's own crypto. Only someone already signed in can add one, so what it says about the device
 * is not asked for or looked at.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from 'node:crypto';
import type { ControlDb } from './db.js';
import { CtlError } from './types.js';

const SESSION_S = 30 * 86_400;
const CHALLENGE_MS = 5 * 60_000;
const MOST_CHALLENGES = 1000;
const sha256 = (s: string | Buffer) => createHash('sha256').update(s).digest();
const hashOf = (s: string) => sha256(s).toString('hex');
export const same = (a: string, b: string): boolean => timingSafeEqual(sha256(a), sha256(b));

/** At most `most` in `ms` for each address. */
export function limiter(most: number, ms: number): (ip: string) => boolean {
  const hits = new Map<string, number[]>();
  return (ip) => {
    const now = Date.now();
    if (hits.size > 10_000) for (const [k, v] of hits) if (now - v[v.length - 1] > ms) hits.delete(k);
    const recent = (hits.get(ip) ?? []).filter((t) => now - t < ms);
    if (recent.length >= most) return false;
    hits.set(ip, [...recent, now]);
    return true;
  };
}

export interface PasskeyView { id: string; name: string; createdAt: number; usedAt: number | null }
export interface Auth {
  authed(req: FastifyRequest): boolean;
  guard(req: FastifyRequest): Promise<void>;
  passkeys(): PasskeyView[];
}

export function addAuth(app: FastifyInstance, db: ControlDb, secret: string, publicUrl: string): Auth {
  const site = new URL(publicUrl);
  const secure = site.protocol === 'https:';
  // `__Host-`: an organization's server, on a neighbouring address, can't set this cookie.
  const COOKIE = secure ? '__Host-control' : 'control_session';
  const cookie = (value: string, age: number) => `${COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}${secure ? '; Secure' : ''}`;

  const sessionOf = (req: FastifyRequest): string | null => {
    const pair = (req.headers.cookie ?? '').split(';').map((s) => s.trim()).find((s) => s.startsWith(`${COOKIE}=`));
    if (!pair) return null;
    const hash = hashOf(pair.slice(COOKIE.length + 1));
    return db.raw.prepare('SELECT 1 FROM sessions WHERE hash = ? AND expires_at > unixepoch()').get(hash) ? hash : null;
  };
  /** Pages at neighbouring addresses count as the same site to a browser, so the cookie alone is not proof. */
  const fromHere = (req: FastifyRequest): boolean => {
    if (req.method === 'GET' || req.method === 'HEAD') return true;
    try { return new URL(req.headers.origin ?? '').host === req.headers.host; } catch { return false; }
  };
  const authed = (req: FastifyRequest): boolean => {
    if (!secret) return true;
    const bearer = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    return bearer ? same(bearer, secret) : fromHere(req) && sessionOf(req) !== null;
  };
  const guard = async (req: FastifyRequest): Promise<void> => {
    if (!authed(req)) throw new CtlError(401, 'Sign in first.');
  };
  const begin = (passkey: string | null): string => {
    const id = randomBytes(32).toString('base64url');
    db.raw.prepare('DELETE FROM sessions WHERE expires_at <= unixepoch()').run();
    db.raw.prepare('INSERT INTO sessions (hash, passkey_id, expires_at) VALUES (?, ?, unixepoch() + ?)').run(hashOf(id), passkey, SESSION_S);
    return cookie(id, SESSION_S);
  };

  const challenges = new Map<string, { until: number; use: 'add' | 'login' }>();
  const challenge = (use: 'add' | 'login') => {
    const now = Date.now();
    for (const [k, c] of challenges) if (c.until < now || challenges.size >= MOST_CHALLENGES) challenges.delete(k);
    const value = randomBytes(32).toString('base64url');
    challenges.set(value, { until: now + CHALLENGE_MS, use });
    return { challenge: value, rpId: site.hostname };
  };
  /** The browser's word that this was done here, now, for this. Each challenge works once. */
  const checkClient = (raw: Buffer, use: 'add' | 'login'): void => {
    let c: { type?: string; challenge?: string; origin?: string; crossOrigin?: boolean };
    try { c = JSON.parse(raw.toString('utf8')); } catch { throw new CtlError(400, 'That is not a passkey answer.'); }
    const known = challenges.get(String(c?.challenge));
    challenges.delete(String(c?.challenge));
    if (!known || known.use !== use || known.until < Date.now()) throw new CtlError(401, 'That took too long. Try again.');
    if (c.type !== (use === 'add' ? 'webauthn.create' : 'webauthn.get') || c.origin !== site.origin || c.crossOrigin) throw new CtlError(401, 'That passkey answer is for another site.');
  };
  const bytes = (v: unknown): Buffer => {
    if (typeof v !== 'string' || !v || v.length > 8000) throw new CtlError(400, 'That is not a passkey answer.');
    return Buffer.from(v, 'base64url');
  };

  const allowToken = limiter(10, 15 * 60_000);
  app.post<{ Body: Record<string, unknown> }>('/admin/login', async (req, reply) => {
    if (!allowToken(req.ip)) throw new CtlError(429, 'Too many tries. Wait 15 minutes, or use a passkey.');
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!secret || !same(token, secret)) throw new CtlError(401, 'That is not the admin token.');
    reply.header('set-cookie', begin(null));
    return { ok: true };
  });

  app.post('/admin/logout', { preHandler: guard }, async (req, reply) => {
    db.raw.prepare('DELETE FROM sessions WHERE hash = ?').run(sessionOf(req) ?? '');
    reply.header('set-cookie', cookie('', 0));
    return { ok: true };
  });

  app.post('/admin/passkey/start', async () => challenge('login'));

  app.post<{ Body: Record<string, unknown> }>('/admin/passkey/login', async (req, reply) => {
    const client = bytes(req.body?.clientData);
    const data = bytes(req.body?.authData);
    checkClient(client, 'login');
    const key = db.raw.prepare('SELECT id, public_key FROM passkeys WHERE id = ?').get(String(req.body?.id)) as { id: string; public_key: Uint8Array } | undefined;
    if (!key) throw new CtlError(401, 'This passkey is not known here. Sign in with the admin token and add it.');
    // 32 bytes: the site it is for. Then flags: 1 is "a person was there", 4 is "and showed it was them".
    if (data.length < 37 || !data.subarray(0, 32).equals(sha256(site.hostname)) || (data[32] & 5) !== 5) throw new CtlError(401, 'That passkey answer was not accepted.');
    const good = verify('sha256', Buffer.concat([data, sha256(client)]), createPublicKey({ key: Buffer.from(key.public_key), format: 'der', type: 'spki' }), bytes(req.body?.signature));
    if (!good) throw new CtlError(401, 'That passkey answer was not accepted.');
    db.raw.prepare('UPDATE passkeys SET used_at = unixepoch() WHERE id = ?').run(key.id);
    reply.header('set-cookie', begin(key.id));
    return { ok: true };
  });

  app.post('/admin/passkeys/start', { preHandler: guard }, async () => ({ ...challenge('add'), known: passkeys().map((p) => p.id) }));

  app.post<{ Body: Record<string, unknown> }>('/admin/passkeys', { preHandler: guard }, async (req) => {
    checkClient(bytes(req.body?.clientData), 'add');
    const id = typeof req.body?.id === 'string' && /^[\w-]{8,1400}$/.test(req.body.id) ? req.body.id : null;
    const name = (typeof req.body?.name === 'string' ? req.body.name.trim() : '').slice(0, 60) || 'Passkey';
    const publicKey = bytes(req.body?.publicKey);
    let type: string | undefined;
    try { type = createPublicKey({ key: publicKey, format: 'der', type: 'spki' }).asymmetricKeyType; } catch { /* said below */ }
    if (!id || (type !== 'ec' && type !== 'rsa')) throw new CtlError(400, 'That kind of passkey does not work here.');
    db.raw.prepare('INSERT INTO passkeys (id, name, public_key) VALUES (?, ?, ?) ON CONFLICT DO NOTHING').run(id, name, publicKey);
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/admin/passkeys/:id', { preHandler: guard }, async (req) => {
    if (!db.raw.prepare('DELETE FROM passkeys WHERE id = ?').run(req.params.id).changes) throw new CtlError(404, 'No such passkey.');
    db.raw.prepare('DELETE FROM sessions WHERE passkey_id = ?').run(req.params.id);
    return { ok: true };
  });

  const passkeys = (): PasskeyView[] => (db.raw.prepare('SELECT id, name, created_at, used_at FROM passkeys ORDER BY created_at').all() as unknown as Array<{ id: string; name: string; created_at: number; used_at: number | null }>)
    .map((p) => ({ id: p.id, name: p.name, createdAt: p.created_at, usedAt: p.used_at }));
  return { authed, guard, passkeys };
}
