import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { openDb } from '../src/db.ts';
import { buildApp } from '../src/app.ts';

const ORIGIN = 'https://control.example.com';
const HOST = 'control.example.com';
const start = () => { const db = openDb(':memory:'); return { db, app: buildApp(db, { adminToken: 'secret-token', publicUrl: ORIGIN }) }; };
type App = ReturnType<typeof start>['app'];
const send = (app: App, method: 'POST' | 'DELETE' | 'GET', url: string, payload?: object, cookie = '', origin = ORIGIN) =>
  app.inject({ method, url, headers: { host: HOST, origin, ...(cookie ? { cookie } : {}) }, ...(payload ? { payload } : {}) });
const cookieOf = (r: { headers: Record<string, unknown> }) => String(r.headers['set-cookie']).split(';')[0];
const signIn = async (app: App) => cookieOf(await send(app, 'POST', '/admin/login', { token: 'secret-token' }));

/** A device with a passkey, doing what a browser does. */
function device() {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = randomBytes(20).toString('base64url');
  const client = (type: string, challenge: string, origin = ORIGIN) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  return {
    id,
    add: (challenge: string, origin?: string) => ({ id, name: 'Mac', publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'), clientData: client('webauthn.create', challenge, origin).toString('base64url') }),
    answer(challenge: string, o: { origin?: string; site?: string; flags?: number; type?: string } = {}) {
      const c = client(o.type ?? 'webauthn.get', challenge, o.origin);
      const data = Buffer.concat([createHash('sha256').update(o.site ?? HOST).digest(), Buffer.from([o.flags ?? 5, 0, 0, 0, 0])]);
      const signature = sign('sha256', Buffer.concat([data, createHash('sha256').update(c).digest()]), privateKey);
      return { id, clientData: c.toString('base64url'), authData: data.toString('base64url'), signature: signature.toString('base64url') };
    },
  };
}

test('the token opens a session, which is not the token and can be ended', async () => {
  const { app, db } = start();
  assert.equal((await send(app, 'POST', '/admin/login', { token: 'wrong' })).statusCode, 401);
  const r = await send(app, 'POST', '/admin/login', { token: 'secret-token' });
  assert.match(String(r.headers['set-cookie']), /^__Host-control=[\w-]{43}; HttpOnly; SameSite=Strict; Path=\/; Max-Age=\d+; Secure$/);
  const cookie = cookieOf(r);
  assert.match((await send(app, 'GET', '/admin', undefined, cookie)).body, /Add a passkey/);
  assert.equal((await send(app, 'GET', '/', undefined, cookie)).headers.location, '/admin');
  assert.equal((await send(app, 'POST', '/admin/logout', undefined, cookie)).statusCode, 200);
  assert.equal((await send(app, 'GET', '/api/v1/tenants', undefined, cookie)).statusCode, 401);
  assert.equal((await send(app, 'GET', '/api/v1/tenants', undefined, '__Host-control=secret-token')).statusCode, 401);
  await app.close(); db.close();
});

test('a page at another address cannot use the session', async () => {
  const { app, db } = start();
  const cookie = await signIn(app);
  assert.equal((await send(app, 'POST', '/api/v1/edge/sync', undefined, cookie)).statusCode, 200);
  assert.equal((await send(app, 'POST', '/api/v1/edge/sync', undefined, cookie, 'https://org.example.com')).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/edge/sync', headers: { host: HOST, cookie } })).statusCode, 401);
  await app.close(); db.close();
});

test('a passkey is added by someone signed in, and then signs in alone', async () => {
  const { app, db } = start();
  const mac = device();
  const begin = async () => (await send(app, 'POST', '/admin/passkey/start')).json().challenge as string;
  const login = (body: object) => send(app, 'POST', '/admin/passkey/login', body);
  assert.equal((await send(app, 'POST', '/admin/passkeys/start')).statusCode, 401);
  assert.equal((await send(app, 'POST', '/admin/passkeys', mac.add(await begin()))).statusCode, 401);
  assert.equal((await login(mac.answer(await begin()))).statusCode, 401); // not known yet

  const cookie = await signIn(app);
  const adding = async () => (await send(app, 'POST', '/admin/passkeys/start', undefined, cookie)).json().challenge as string;
  assert.equal((await send(app, 'POST', '/admin/passkeys', mac.add(await begin()), cookie)).statusCode, 401); // a challenge for signing in
  assert.equal((await send(app, 'POST', '/admin/passkeys', mac.add(await adding(), 'https://evil.example'), cookie)).statusCode, 401);
  assert.equal((await send(app, 'POST', '/admin/passkeys', { ...mac.add(await adding()), publicKey: 'AAAA' }, cookie)).statusCode, 400);
  assert.equal((await send(app, 'POST', '/admin/passkeys', mac.add(await adding()), cookie)).statusCode, 200);

  const challenge = await begin();
  const good = mac.answer(challenge);
  const r = await login(good);
  assert.equal(r.statusCode, 200, r.body);
  assert.equal((await login(good)).statusCode, 401); // once only
  assert.equal((await login(mac.answer('made-up'))).statusCode, 401);
  for (const o of [{ origin: 'https://evil.example' }, { site: 'evil.example' }, { flags: 1 }, { type: 'webauthn.create' }]) assert.equal((await login(mac.answer(await begin(), o))).statusCode, 401, JSON.stringify(o));
  assert.equal((await login({ ...device().answer(await begin()), id: mac.id })).statusCode, 401); // someone else's signature
  assert.equal((await login({})).statusCode, 400);

  // Removing it ends what it opened.
  const mine = cookieOf(r);
  assert.equal((await send(app, 'GET', '/api/v1/tenants', undefined, mine)).statusCode, 200);
  assert.equal((await send(app, 'DELETE', `/admin/passkeys/${mac.id}`, undefined, cookie)).statusCode, 200);
  assert.equal((await send(app, 'GET', '/api/v1/tenants', undefined, mine)).statusCode, 401);
  await app.close(); db.close();
});

test('guessing the token is slowed down', async () => {
  const { app, db } = start();
  for (let i = 0; i < 10; i++) assert.equal((await send(app, 'POST', '/admin/login', { token: `guess ${i}` })).statusCode, 401);
  assert.equal((await send(app, 'POST', '/admin/login', { token: 'secret-token' })).statusCode, 429);
  await app.close(); db.close();
});

test('strangers see a sign-in page that offers nothing', async () => {
  const { app, db } = start();
  for (const url of ['/', '/admin']) {
    const r = await app.inject({ method: 'GET', url });
    assert.match(r.body, /Sign in with a passkey/);
    assert.ok(!/launch|start your organization/i.test(r.body));
    assert.match(String(r.headers['x-robots-tag']), /noindex/);
    assert.match(String(r.headers['content-security-policy']), /frame-ancestors 'none'/);
  }
  await app.close(); db.close();
});
