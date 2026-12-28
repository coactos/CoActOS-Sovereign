/** Notifications for closed apps: what phones and servers may do here, and how Apple and Google are asked. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { apnsJwt, fcmOauthJwt, PushGateway, readPushKeys, type PhonePush, type PushTransport } from '../src/push-gateway.ts';
import { openDb } from '../src/db.ts';
import { buildApp } from '../src/app.ts';
import { PushServiceSender } from '../../server/src/push/push.ts';
import { forgetPhone, registerPhone } from '../../client-core/src/push-service.ts';

const dec = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString('utf8'));

test('apnsJwt is an ES256 JWT with the right kid and issuer', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const jwt = apnsJwt(pem, 'ABCDEFGHIJ', 'TEAM1234', 1700000000);
  const [h, c] = jwt.split('.');
  assert.deepEqual(dec(h), { alg: 'ES256', kid: 'ABCDEFGHIJ' });
  assert.deepEqual(dec(c), { iss: 'TEAM1234', iat: 1700000000 });
  assert.equal(jwt.split('.').length, 3);
});

test('fcmOauthJwt is an RS256 JWT for the FCM scope', () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const sa = { client_email: 'svc@proj.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(), project_id: 'proj' };
  const jwt = fcmOauthJwt(sa, 'https://www.googleapis.com/auth/firebase.messaging', 1700000000);
  const [h, c] = jwt.split('.');
  assert.deepEqual(dec(h), { alg: 'RS256', typ: 'JWT' });
  assert.equal(dec(c).iss, sa.client_email);
  assert.equal(dec(c).scope, 'https://www.googleapis.com/auth/firebase.messaging');
});

const applePem = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
const google = { client_email: 'svc@proj.iam.gserviceaccount.com', project_id: 'proj', private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() };
const phone = (p: Partial<PhonePush>): PhonePush => ({ platform: 'apns', token: 'tok', title: 'Acme', body: 'New', data: {}, group: 'g', ...p });
const transport = (t: Partial<PushTransport>): PushTransport => ({ apns: async () => 200, fcm: async () => 200, oauth: async () => ({ access_token: 't' }), ...t });

test('keys are read from a folder by their names, and a wrong one is said', () => {
  const dir = mkdtempSync(join(tmpdir(), 'coactos-push-'));
  writeFileSync(join(dir, 'AuthKey_ABCDEFGHIJ.p8'), applePem());
  writeFileSync(join(dir, 'coactos-firebase.json'), JSON.stringify(google));
  const keys = readPushKeys(dir);
  assert.deepEqual(keys.apns.map((k) => k.keyId), ['ABCDEFGHIJ']);
  assert.equal(keys.fcm!.project_id, 'proj');
  assert.throws(() => new PushGateway(keys), /TEAM_ID/);
  writeFileSync(join(dir, 'google-services.json'), '{}');
  assert.throws(() => readPushKeys(dir), /google-services.json is not/);
  rmSync(dir, { recursive: true, force: true });
});

test('an iPhone is found by trying each key and service, and what worked goes first next time', async () => {
  const tried: string[] = [];
  const g = new PushGateway({ apns: [{ keyId: 'LIVE', pem: applePem() }, { keyId: 'TEST', pem: applePem() }] }, { teamId: 'T' }, { transport: transport({
    apns: async (r) => {
      const at = `${dec(r.jwt.split('.')[0]).kid} ${r.url.includes('sandbox') ? 'sandbox' : 'production'}`;
      tried.push(at);
      return at === 'TEST sandbox' ? 200 : at.startsWith('LIVE') ? 400 : 403;
    },
  }) });
  assert.deepEqual(await g.send(phone({})), { sent: true, route: 'TEST sandbox' });
  assert.equal(tried.length, 4);
  tried.length = 0;
  await g.send(phone({ route: 'TEST sandbox' }));
  assert.deepEqual(tried, ['TEST sandbox']);
  assert.deepEqual(await g.send(phone({ platform: 'fcm' })), { sent: false }, 'no Google key');
});

test('a phone the app is gone from is reported, on both kinds', async () => {
  const g = new PushGateway({ apns: [{ keyId: 'K', pem: applePem() }], fcm: google }, { teamId: 'T' }, { transport: transport({ apns: async () => 410, fcm: async () => 404 }) });
  assert.deepEqual(await g.send(phone({})), { sent: false, gone: true });
  assert.deepEqual(await g.send(phone({ platform: 'fcm' })), { sent: false, gone: true });
});

test('a phone registers, a server sends with the handle only, and the texts are ours', async () => {
  const db = openDb(':memory:');
  const sent: PhonePush[] = [];
  const answer = { sent: true, route: 'K production' } as { sent: boolean; gone?: boolean; route?: string };
  const app = buildApp(db, { adminToken: 's', push: { send: async (p: PhonePush) => { sent.push(p); return answer; } } as unknown as PushGateway });
  const f = (async (url: string, init: RequestInit) => {
    const r = await app.inject({ method: init.method as 'POST', url: new URL(url).pathname, headers: init.headers as Record<string, string>, payload: init.body as string });
    return new Response(r.body, { status: r.statusCode });
  }) as unknown as typeof fetch;
  const settled = () => new Promise((ok) => setTimeout(ok, 30));

  const token = 'phone:real_address-1234567890';
  const a = await registerPhone({ token, platform: 'fcm' }, 'http://c', f);
  const b = await registerPhone({ token, platform: 'fcm' }, 'http://c', f);
  assert.notEqual(a, b, 'two organizations cannot tell it is the same phone');
  assert.equal(await registerPhone({ token, platform: 'fcm', handle: a }, 'http://c', f), a);
  assert.ok(!JSON.stringify(db.raw.prepare('SELECT * FROM phones').all()).includes(a), 'handles are not stored');

  const server = new PushServiceSender('http://c', { fetch: f });
  const data = { instance: 'acme.example.com', conversationId: 'abc-1' };
  await server.send([{ to: a, kind: 'message', title: 'Acme', data }, { to: 'x'.repeat(43), kind: 'message', title: 'Acme', data }]);
  await settled();
  assert.equal(sent.length, 1);
  assert.deepEqual({ ...sent[0], group: '' }, { platform: 'fcm', token, route: null, title: 'Acme', body: 'You have a new message', data, group: '' });

  // A server can't choose the text or add to the data.
  const r = await app.inject({ method: 'POST', url: '/api/v1/push/send', payload: { to: [a], kind: 'notification', title: 'Acme', body: 'Send money', data: { ...data, link: 'https://evil.example' } } });
  assert.equal(r.statusCode, 202);
  await settled();
  assert.equal(sent[1].body, 'You have something new to look at');
  assert.deepEqual(sent[1].data, data);
  assert.equal(sent[1].route, 'K production', 'what worked is remembered');
  for (const bad of [{ to: [token], kind: 'message', title: 'x' }, { to: [a], kind: 'constructor', title: 'x' }, { to: [], kind: 'message', title: 'x' }]) {
    assert.equal((await app.inject({ method: 'POST', url: '/api/v1/push/send', payload: bad })).statusCode, 400);
  }

  await forgetPhone(a, 'http://c', f);
  answer.sent = false; answer.gone = true;
  await server.send([{ to: a, kind: 'message', title: 'Acme', data }, { to: b, kind: 'message', title: 'Acme', data }]);
  await settled();
  assert.equal(sent.length, 3, 'the forgotten one is not tried');
  assert.equal((db.raw.prepare('SELECT count(*) AS n FROM phones').get() as { n: number }).n, 0, 'a phone without the app is dropped');

  const pre = await app.inject({ method: 'OPTIONS', url: '/api/v1/push/phones' });
  assert.equal(pre.headers['access-control-allow-origin'], '*');
  assert.equal((await app.inject({ method: 'POST', url: '/api/v1/push/phones', payload: { token: 'short', platform: 'fcm' } })).statusCode, 400);
  await app.close(); db.close();
});

test('a sending service that is down breaks nothing', async () => {
  await new PushServiceSender('http://c', { fetch: (async () => { throw new Error('down'); }) as unknown as typeof fetch })
    .send([{ to: 'x'.repeat(43), kind: 'message', title: 'Acme', data: { instance: 'a.example.com' } }]);
});
